'use strict';
/**
 * XPIDER Audited Public Image Hosting Adapter
 * - Validates actual file magic bytes (PNG, JPEG, WebP, GIF) + dimensions + <=3MB limit
 * - Rejects SVG/HTML/script payloads and path traversal
 * - Stores credentials strictly in NTFS-protected %LOCALAPPDATA%\XPIDER\Sidecar\.image_host_config.json
 * - Supports GITHUB_PUBLIC_REPO (verifies repo.private === false!) and CUSTOM_HTTPS_PUT (R2/Worker/CDN)
 * - Performs mandatory ANONYMOUS public GET verification before declaring REMOTE_READY
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const crypto = require('node:crypto');
const { writeProtectedSecretFile, verifyWindowsDacl } = require('./email-test-sidecar-set-key');

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_DIMENSION = 8000;

function isPrivateOrReservedIp(ip) {
  const s = String(ip || '').trim().toLowerCase();
  if (!s) return true;
  if (net.isIPv4(s)) {
    const p = s.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    if (p[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(s)) {
    if (s === '::' || s === '::1') return true;
    if (s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80') || s.startsWith('::ffff:')) {
      if (s.startsWith('::ffff:')) return isPrivateOrReservedIp(s.slice(7));
      return true;
    }
    return false;
  }
  return true;
}

async function assertPublicHttpsTarget(parsedUrl, trustedTestMode) {
  if (!parsedUrl || parsedUrl.protocol !== 'https:') {
    return { ok: false, reason: 'HTTPS_REQUIRED', message: '반드시 https:// URL이어야 합니다.' };
  }
  if (trustedTestMode) return { ok: true };
  const host = String(parsedUrl.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, reason: 'SSRF_LOCAL_HOST_BLOCKED', message: `내부/로컬 호스트(${host})는 허용되지 않습니다.` };
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      return { ok: false, reason: 'SSRF_PRIVATE_IP_BLOCKED', message: `사설/루프백 IP(${host})는 허용되지 않습니다.` };
    }
    return { ok: true };
  }
  try {
    const addrs = await dns.promises.lookup(host, { all: true });
    if (!Array.isArray(addrs) || addrs.length === 0) {
      return { ok: false, reason: 'HOST_DNS_UNRESOLVED', message: `호스트 DNS를 확인할 수 없습니다(${host}).` };
    }
    for (const a of addrs) {
      if (isPrivateOrReservedIp(a.address)) {
        return { ok: false, reason: 'SSRF_DNS_PRIVATE_IP_BLOCKED', message: `호스트(${host})가 사설/루프백 IP로 해석되어 차단되었습니다.` };
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'HOST_DNS_LOOKUP_FAILED', message: `호스트 DNS 조회 실패(${host}): ${err.message}` };
  }
}

function detectImageSignature(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // Reject SVG / HTML / XML / script payloads disguised as images
  const headText = buf.slice(0, Math.min(256, buf.length)).toString('utf8').trimStart();
  if (/^(?:<\?xml|<!doctype|<svg\b|<html\b|<script\b)/i.test(headText)) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    const width = buf.length >= 24 ? buf.readUInt32BE(16) : 0;
    const height = buf.length >= 24 ? buf.readUInt32BE(20) : 0;
    return { mimeType: 'image/png', ext: 'png', width, height };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let width = 0, height = 0;
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        height = buf.readUInt16BE(i + 5);
        width = buf.readUInt16BE(i + 7);
        break;
      }
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const segLen = buf.readUInt16BE(i + 2);
      if (segLen < 2) break;
      i += 2 + segLen;
    }
    return { mimeType: 'image/jpeg', ext: 'jpg', width, height };
  }
  // GIF: GIF87a / GIF89a
  if (buf.slice(0, 4).toString('ascii') === 'GIF8' && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return { mimeType: 'image/gif', ext: 'gif', width, height };
  }
  // WebP: RIFF....WEBP (parse VP8 / VP8L / VP8X dimensions)
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
    if (buf.length < 24) return null;
    const chunkTag = buf.slice(12, 16).toString('ascii');
    let width = 0, height = 0;
    if (chunkTag === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    } else if (chunkTag === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
    } else if (chunkTag === 'VP8X' && buf.length >= 30) {
      width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
      height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
    } else {
      return null;
    }
    if (width <= 0 || height <= 0) return null;
    return { mimeType: 'image/webp', ext: 'webp', width, height };
  }
  return null;
}

function defaultHttpsRequest({ url, method = 'GET', headers = {}, body = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let deadlineTimer = null;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      resolve(out);
    };
    let payloadBuf = null;
    const reqHeaders = { ...headers };
    if (body !== null && body !== undefined) {
      payloadBuf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      if (!reqHeaders['Content-Length']) reqHeaders['Content-Length'] = payloadBuf.length;
    }
    const req = https.request(url, { method, headers: reqHeaders, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let totalLen = 0;
      let tooLarge = false;
      res.on('data', (c) => {
        totalLen += c.length;
        if (totalLen > 4 * 1024 * 1024) { tooLarge = true; req.destroy(); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        if (tooLarge) return finish({ statusCode: 502, headers: res.headers, bodyBuffer: Buffer.alloc(0), json: null, error: 'RESPONSE_TOO_LARGE' });
        const bodyBuffer = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(bodyBuffer.toString('utf8')); } catch (_) {}
        finish({ statusCode: res.statusCode, headers: res.headers, bodyBuffer, json, error: null });
      });
    });
    deadlineTimer = setTimeout(() => {
      try { req.destroy(); } catch (_) {}
      finish({ statusCode: 0, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: 'TIMEOUT' });
    }, Math.max(1000, Number(timeoutMs) || 15000));
    req.on('timeout', () => {
      try { req.destroy(); } catch (_) {}
      finish({ statusCode: 0, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: 'TIMEOUT' });
    });
    req.on('error', (err) => finish({ statusCode: 0, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: err.code || err.message || 'NETWORK_ERROR' }));
    if (payloadBuf !== null) req.write(payloadBuf);
    req.end();
  });
}

class EmailImageHostManager {
  constructor(options = {}) {
    this.stateDir = options.stateDir;
    this.trustedTestMode = Boolean(options.trustedTestMode);
    this.configFile = path.join(this.stateDir, '.image_host_config.json');
    this.httpRequest = (this.trustedTestMode && typeof options.httpRequest === 'function') ? options.httpRequest : defaultHttpsRequest;
    this.uploadCache = new Map();
  }

  loadConfig() {
    if (!fs.existsSync(this.configFile)) return { ok: false, reason: 'IMAGE_HOST_CONFIG_REQUIRED', config: null };
    if (!this.trustedTestMode && process.platform === 'win32' && process.env.USERNAME) {
      try { verifyWindowsDacl(this.configFile, process.env.USERNAME); } catch (aclErr) {
        return { ok: false, reason: 'IMAGE_HOST_CONFIG_ACL_INVALID', message: aclErr.message, config: null };
      }
    }
    try {
      const cfg = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
      if (!cfg || typeof cfg !== 'object' || !cfg.provider) return { ok: false, reason: 'IMAGE_HOST_CONFIG_INVALID', config: null };
      return { ok: true, reason: 'CONFIG_PRESENT', config: cfg };
    } catch (err) {
      return { ok: false, reason: 'IMAGE_HOST_CONFIG_UNREADABLE', message: err.message, config: null };
    }
  }

  getStatus() {
    const loaded = this.loadConfig();
    if (!loaded.ok) {
      return {
        ok: true,
        configured: false,
        status: 'CONFIG_REQUIRED',
        provider: null,
        destinationLabel: '호스팅 미설정 (아래에서 공개 GitHub 저장소 또는 HTTPS 업로드 엔드포인트 등록)',
        reason: loaded.reason
      };
    }
    const c = loaded.config;
    const normPrefix = typeof c.pathPrefix === 'string' ? c.pathPrefix.replace(/^\/+|\/+$/g, '') : 'images';
    const dest = c.provider === 'GITHUB_PUBLIC_REPO'
      ? `GitHub Public (${c.owner}/${c.repo}@${c.branch || 'main'}${normPrefix ? '/' + normPrefix : ''})`
      : (c.provider === 'CUSTOM_HTTPS_PUT' ? `HTTPS Object Host (${c.publicBaseUrl})` : c.provider);
    return {
      ok: true,
      configured: true,
      status: 'CONFIGURED',
      provider: c.provider,
      destinationLabel: dest,
      owner: c.owner || null,
      repo: c.repo || null,
      branch: c.branch || 'main',
      pathPrefix: normPrefix,
      publicBaseUrl: c.publicBaseUrl || null
    };
  }

  saveConfig(payload = {}) {
    if (payload.userConsentConfirmed !== true) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'USER_CONSENT_REQUIRED', message: '로컬 NTFS 보안 저장소에 호스팅 인증정보를 저장하기 전에 동의가 필요합니다.' };
    }
    const provider = String(payload.provider || '').trim();
    const token = String(payload.token || '').trim();
    if (!token || token.length < 8 || /[\s\r\n]/.test(token)) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_HOST_TOKEN', message: '유효한 업로드 토큰/API 키를 입력하세요.' };
    }

    let cleanCfg;
    if (provider === 'GITHUB_PUBLIC_REPO') {
      let owner = String(payload.owner || '').trim().replace(/^@/, '');
      let repo = String(payload.repo || '').trim();
      const ownerUrlMatch = owner.match(/^https?:\/\/github\.com\/([^/\s?#]+)\/?$/i);
      if (ownerUrlMatch) owner = ownerUrlMatch[1];

      const repoUrlMatch = repo.match(/^https?:\/\/github\.com\/([^/\s?#]+)\/([^/\s?#]+?)(?:\.git|\/.*)?$/i);
      if (repoUrlMatch) {
        if (!owner) owner = repoUrlMatch[1];
        else if (owner.toLowerCase() !== repoUrlMatch[1].toLowerCase()) {
          return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_GITHUB_REPO_CONFIG', message: `GitHub Owner("${owner}")와 Repo URL의 소유자("${repoUrlMatch[1]}")가 일치하지 않습니다.` };
        }
        repo = repoUrlMatch[2];
      } else if (repo.includes('/')) {
        const parts = repo.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
        if (parts.length === 2) {
          if (!owner) owner = parts[0];
          else if (owner.toLowerCase() !== parts[0].toLowerCase()) {
            return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_GITHUB_REPO_CONFIG', message: `GitHub Owner("${owner}")와 Repo("owner/repo" 형식의 "${parts[0]}")가 일치하지 않습니다.` };
          }
          repo = parts[1];
        }
      }
      repo = repo.replace(/\.git$/i, '');

      const branch = String(payload.branch || 'main').trim() || 'main';
      const rawPrefix = payload.pathPrefix === undefined || payload.pathPrefix === null ? 'images' : String(payload.pathPrefix);
      const pathPrefix = rawPrefix.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');

      const badFields = [];
      if (!owner) badFields.push('GitHub Owner(비어 있음 — 예: goodkie)');
      else if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) && !/^[A-Za-z0-9_.-]{1,64}$/.test(owner)) badFields.push(`GitHub Owner("${owner}")`);

      if (!repo) badFields.push('Public Repo(비어 있음 — 예: xpider-email-images)');
      else if (!/^[A-Za-z0-9_.-]{1,100}$/.test(repo)) badFields.push(`Public Repo("${repo}")`);

      if (!/^[A-Za-z0-9_.-]{1,64}(?:\/[A-Za-z0-9_.-]{1,64})*$/.test(branch) || /\.\./.test(branch)) badFields.push(`Branch("${branch}")`);
      if (/\.\./.test(pathPrefix) || (pathPrefix && !/^[A-Za-z0-9_./-]{1,120}$/.test(pathPrefix))) badFields.push(`Path Prefix("${pathPrefix}")`);

      if (badFields.length > 0) {
        return {
          ok: false,
          statusCode: 400,
          status: 'BLOCKED',
          reason: 'INVALID_GITHUB_REPO_CONFIG',
          invalidFields: badFields,
          message: `GitHub 저장소 설정 오류 [${badFields.join(', ')}]. Owner는 영문/숫자/하이픈, Repo는 저장소명만 입력하세요 (예: goodkie / xpider-email-images).`
        };
      }
      cleanCfg = { provider, owner, repo, branch, pathPrefix, token, updatedAt: new Date().toISOString() };
    } else if (provider === 'CUSTOM_HTTPS_PUT') {
      let upUrl, pubUrl;
      try {
        upUrl = new URL(String(payload.uploadEndpoint || '').trim());
        pubUrl = new URL(String(payload.publicBaseUrl || '').trim());
      } catch (_) {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_HTTPS_ENDPOINT', message: '유효한 https:// 업로드 엔드포인트 및 공개 기본 URL을 입력하세요.' };
      }
      if (upUrl.protocol !== 'https:' || pubUrl.protocol !== 'https:') {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'HTTPS_REQUIRED', message: '업로드 엔드포인트와 공개 이미지 URL은 반드시 https:// 이어야 합니다.' };
      }
      if (!this.trustedTestMode) {
        for (const u of [upUrl, pubUrl]) {
          const h = String(u.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
          if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || (net.isIP(h) && isPrivateOrReservedIp(h))) {
            return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'SSRF_LOCAL_OR_PRIVATE_HOST_BLOCKED', message: `내부/사설 호스트(${h})는 이미지 호스팅으로 사용할 수 없습니다.` };
          }
        }
      }
      cleanCfg = { provider, uploadEndpoint: upUrl.href.replace(/\/+$/, ''), publicBaseUrl: pubUrl.href.replace(/\/+$/, ''), pathPrefix: 'email-assets', token, updatedAt: new Date().toISOString() };
    } else {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'UNSUPPORTED_PROVIDER', message: '지원되는 호스팅 공급자는 GITHUB_PUBLIC_REPO 또는 CUSTOM_HTTPS_PUT 입니다.' };
    }

    writeProtectedSecretFile(this.configFile, JSON.stringify(cleanCfg, null, 2) + '\n');
    this.uploadCache.clear();
    return { ok: true, statusCode: 200, status: 'CONFIGURED', ...this.getStatus(), message: '이미지 호스팅 설정이 로컬 NTFS 보안 파일에 저장되었습니다.' };
  }

  async verifyPublicAnonymousGet(publicUrl, expectedMime) {
    let parsed;
    try { parsed = new URL(publicUrl); } catch (_) { return { ok: false, reason: 'INVALID_PUBLIC_URL' }; }
    const ssrf = await assertPublicHttpsTarget(parsed, this.trustedTestMode);
    if (!ssrf.ok) return { ok: false, statusCode: 400, reason: ssrf.reason, message: ssrf.message };

    let resp = await this.httpRequest({ url: parsed.href, method: 'GET', headers: { 'Accept': 'image/*' }, timeoutMs: 15000 });
    if (!this.trustedTestMode && (resp.error === 'TIMEOUT' || resp.statusCode === 404)) {
      await new Promise(r => setTimeout(r, 1200));
      resp = await this.httpRequest({ url: parsed.href, method: 'GET', headers: { 'Accept': 'image/*' }, timeoutMs: 15000 });
    }
    if (resp.error === 'TIMEOUT') return { ok: false, statusCode: 504, reason: 'PUBLIC_FETCH_TIMEOUT', message: '업로드된 공개 URL 확인 시간이 초과되었습니다.' };
    if (resp.error || resp.statusCode < 200 || resp.statusCode >= 300) {
      return {
        ok: false,
        statusCode: resp.statusCode || 502,
        reason: resp.statusCode === 403 || resp.statusCode === 404 ? `PUBLIC_FETCH_${resp.statusCode}` : 'PUBLIC_FETCH_FAILED',
        message: `업로드된 URL 익명 공개 조회 실패 (HTTP ${resp.statusCode || resp.error}): 비공개 저장소이거나 전파 지연일 수 있습니다.`
      };
    }
    const ct = String((resp.headers && (resp.headers['content-type'] || resp.headers['Content-Type'])) || '').toLowerCase();
    const sig = detectImageSignature(resp.bodyBuffer);
    if (!sig || (ct && !ct.startsWith('image/') && ct !== 'application/octet-stream')) {
      return { ok: false, statusCode: 502, reason: 'PUBLIC_FETCH_INVALID_IMAGE_MIME', message: `공개 URL이 유효한 이미지를 반환하지 않았습니다 (Content-Type: ${ct || 'unknown'}).` };
    }
    return { ok: true, statusCode: 200, mimeType: sig.mimeType || expectedMime, width: sig.width, height: sig.height, sizeBytes: resp.bodyBuffer.length };
  }

  async uploadAndVerify(payload = {}) {
    if (payload.publicUploadConsentConfirmed !== true) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'PUBLIC_UPLOAD_CONSENT_REQUIRED', message: '공개 이미지 호스팅 업로드 전에 명시적 공개 업로드 동의가 필요합니다.' };
    }
    const loaded = this.loadConfig();
    if (!loaded.ok) {
      return {
        ok: false,
        statusCode: 503,
        status: 'CONFIG_REQUIRED',
        reason: 'CONFIG_REQUIRED',
        message: '공개 이미지 호스팅 설정이 없습니다. [🔑 이미지 호스팅 설정]에서 공개 저장소 또는 HTTPS 업로드 대상을 먼저 등록하세요.'
      };
    }

    const rawB64 = String(payload.base64Data || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
    if (!rawB64) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'EMPTY_IMAGE_DATA', message: '업로드할 이미지 데이터가 비어 있습니다.' };
    }
    const buf = Buffer.from(rawB64, 'base64');
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: buf.length > MAX_IMAGE_BYTES ? 'IMAGE_TOO_LARGE' : 'EMPTY_IMAGE_DATA', message: '이미지는 3MB 이하의 PNG/JPEG/WebP/GIF 파일만 업로드할 수 있습니다.' };
    }
    const sig = detectImageSignature(buf);
    if (!sig) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_IMAGE_SIGNATURE_OR_MIME', message: '허용되지 않는 파일 형식입니다. 실제 PNG/JPEG/WebP/GIF 시그니처만 허용됩니다 (SVG/HTML/스크립트 차단).' };
    }
    if (sig.width > MAX_DIMENSION || sig.height > MAX_DIMENSION) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'IMAGE_DIMENSIONS_TOO_LARGE', message: `이미지 해상도가 허용 한도(${MAX_DIMENSION}x${MAX_DIMENSION})를 초과했습니다.` };
    }

    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const cfg = loaded.config;
    const cacheKey = `${cfg.provider}:${cfg.owner || cfg.publicBaseUrl}:${sha256}`;
    if (this.uploadCache.has(cacheKey)) {
      return { ...this.uploadCache.get(cacheKey), idempotentReplay: true };
    }

    const dateDir = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const safeName = `${sha256.slice(0, 16)}_${crypto.randomBytes(4).toString('hex')}.${sig.ext}`;
    const cleanPrefix = typeof cfg.pathPrefix === 'string' ? cfg.pathPrefix.replace(/^\/+|\/+$/g, '') : 'images';
    const relPath = cleanPrefix ? `${cleanPrefix}/${dateDir}/${safeName}` : `${dateDir}/${safeName}`;
    let publicUrl = '';

    if (cfg.provider === 'GITHUB_PUBLIC_REPO') {
      const repoInfo = await this.httpRequest({
        url: `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`,
        method: 'GET',
        headers: { 'Authorization': `Bearer ${cfg.token}`, 'User-Agent': 'XPIDER-Email-Studio/7.0', 'Accept': 'application/vnd.github+json' },
        timeoutMs: 15000
      });
      if (repoInfo.error || repoInfo.statusCode < 200 || repoInfo.statusCode >= 300 || !repoInfo.json) {
        const statusCode = repoInfo.statusCode === 401 || repoInfo.statusCode === 403 ? repoInfo.statusCode : (repoInfo.error === 'TIMEOUT' ? 504 : 502);
        return { ok: false, statusCode, status: 'ERROR', reason: repoInfo.statusCode === 401 || repoInfo.statusCode === 403 ? 'HOST_AUTH_FAILED' : 'HOST_REPO_LOOKUP_FAILED', message: `GitHub 저장소 확인 실패 (HTTP ${repoInfo.statusCode || repoInfo.error}).` };
      }
      if (repoInfo.json.private !== false) {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'PRIVATE_REPO_NOT_PUBLICLY_REACHABLE', message: `비공개(private) GitHub 저장소(${cfg.owner}/${cfg.repo})는 이메일 수신자가 익명으로 열람할 수 없어 차단되었습니다. 공개(public) 저장소를 사용하세요.` };
      }

      const targetBranch = cfg.branch || repoInfo.json.default_branch || 'main';
      const contentsUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${relPath.split('/').map(encodeURIComponent).join('/')}`;
      const ghHeaders = { 'Authorization': `Bearer ${cfg.token}`, 'User-Agent': 'XPIDER-Email-Studio/7.0', 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json' };
      let putRes = await this.httpRequest({
        url: contentsUrl,
        method: 'PUT',
        headers: ghHeaders,
        body: { message: `chore(email-assets): upload ${safeName}`, content: buf.toString('base64'), branch: targetBranch },
        timeoutMs: 45000
      });
      // Handle empty repository (size === 0, no initial commit / branch ref yet): retry without branch so GitHub initializes default branch
      if ((putRes.statusCode === 404 || putRes.statusCode === 409) && Number(repoInfo.json.size) === 0) {
        putRes = await this.httpRequest({
          url: contentsUrl,
          method: 'PUT',
          headers: ghHeaders,
          body: { message: `chore(email-assets): initialize repo and upload ${safeName}`, content: buf.toString('base64') },
          timeoutMs: 45000
        });
      }
      if (putRes.error || putRes.statusCode < 200 || putRes.statusCode >= 300) {
        return { ok: false, statusCode: putRes.statusCode || (putRes.error === 'TIMEOUT' ? 504 : 502), status: 'ERROR', reason: putRes.statusCode === 401 || putRes.statusCode === 403 ? 'HOST_AUTH_FAILED' : (putRes.error === 'TIMEOUT' ? 'UPLOAD_TIMEOUT' : 'UPLOAD_FAILED'), message: `GitHub 업로드 실패 (HTTP ${putRes.statusCode || putRes.error}).` };
      }
      const effectiveBranch = (putRes.json && putRes.json.commit && putRes.json.content && targetBranch) || targetBranch;
      publicUrl = `https://raw.githubusercontent.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/${encodeURIComponent(effectiveBranch)}/${relPath}`;
    } else if (cfg.provider === 'CUSTOM_HTTPS_PUT') {
      const targetPutUrl = `${cfg.uploadEndpoint}/${relPath}`;
      const ssrfPut = await assertPublicHttpsTarget(new URL(targetPutUrl), this.trustedTestMode);
      if (!ssrfPut.ok) {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: ssrfPut.reason, message: ssrfPut.message };
      }
      const putRes = await this.httpRequest({
        url: targetPutUrl,
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${cfg.token}`, 'Content-Type': sig.mimeType },
        body: buf,
        timeoutMs: 45000
      });
      if (putRes.error || putRes.statusCode < 200 || putRes.statusCode >= 300) {
        return { ok: false, statusCode: putRes.statusCode || 502, status: 'ERROR', reason: putRes.statusCode === 401 || putRes.statusCode === 403 ? 'HOST_AUTH_FAILED' : 'UPLOAD_FAILED', message: `이미지 호스팅 업로드 실패 (HTTP ${putRes.statusCode || putRes.error}).` };
      }
      publicUrl = `${cfg.publicBaseUrl}/${relPath}`;
    }

    const pubCheck = await this.verifyPublicAnonymousGet(publicUrl, sig.mimeType);
    if (!pubCheck.ok) {
      return { ok: false, statusCode: pubCheck.statusCode || 502, status: 'ERROR', reason: pubCheck.reason, publicUrl, message: pubCheck.message };
    }

    const finalOut = {
      ok: true,
      statusCode: 200,
      status: 'REMOTE_READY',
      provider: cfg.provider,
      publicUrl,
      relPath,
      verifiedAnonymousGet: true,
      mimeType: pubCheck.mimeType || sig.mimeType,
      width: pubCheck.width || sig.width,
      height: pubCheck.height || sig.height,
      sizeBytes: buf.length,
      sha256
    };
    this.uploadCache.set(cacheKey, finalOut);
    return finalOut;
  }

  _invalidateCacheForPublicUrl(publicUrl, fallbackUrl = '') {
    const targets = new Set([String(publicUrl || '').trim(), String(fallbackUrl || '').trim()].filter(Boolean));
    if (targets.size === 0) return 0;
    let removed = 0;
    for (const [k, v] of this.uploadCache.entries()) {
      if (v && v.publicUrl && targets.has(String(v.publicUrl).trim())) {
        this.uploadCache.delete(k);
        removed++;
      }
    }
    return removed;
  }

  parseManagedImageTarget(payload = {}, cfg = null) {
    if (!cfg || typeof cfg !== 'object') {
      return { ok: false, statusCode: 503, status: 'CONFIG_REQUIRED', reason: 'CONFIG_REQUIRED', message: '공개 이미지 호스팅 설정이 없습니다.' };
    }
    const cleanPrefix = typeof cfg.pathPrefix === 'string'
      ? cfg.pathPrefix.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/')
      : 'images';
    const targetBranch = String(cfg.branch || 'main').trim() || 'main';
    const rawRel = typeof payload.relPath === 'string' ? payload.relPath.trim() : '';
    const rawUrl = typeof payload.publicUrl === 'string' ? payload.publicUrl.trim() : '';

    let candidateRel = '';
    if (rawRel) {
      if (rawRel.includes('\\') || rawRel.includes('..') || rawRel.startsWith('/') || /[\s?#\0]/.test(rawRel)) {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_REMOTE_IMAGE_TARGET', message: '허용되지 않는 원격 이미지 경로 형식입니다.' };
      }
      candidateRel = rawRel.replace(/\/{2,}/g, '/');
    } else if (rawUrl) {
      let u;
      try { u = new URL(rawUrl); } catch (_) {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_REMOTE_IMAGE_TARGET', message: '유효한 https:// 원격 이미지 URL이 아닙니다.' };
      }
      if (u.protocol !== 'https:' || u.search || u.hash) {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_REMOTE_IMAGE_TARGET', message: '현재 호스팅에 업로드된 순수 https:// 이미지 URL만 삭제할 수 있습니다.' };
      }
      if (cfg.provider === 'GITHUB_PUBLIC_REPO') {
        const host = u.hostname.toLowerCase();
        const segs = u.pathname.split('/').filter(Boolean).map((s) => {
          try { return decodeURIComponent(s); } catch (_) { return ''; }
        });
        if (segs.some(s => !s)) {
          return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_REMOTE_IMAGE_TARGET', message: '잘못된 GitHub 이미지 URL 경로입니다.' };
        }
        const expectedOwner = String(cfg.owner || '').toLowerCase();
        const expectedRepo = String(cfg.repo || '').toLowerCase();
        const branchSegs = targetBranch.split('/').filter(Boolean);
        let relSegs = null;
        if (host === 'raw.githubusercontent.com' && segs.length > 2 + branchSegs.length) {
          if (segs[0].toLowerCase() === expectedOwner && segs[1].toLowerCase() === expectedRepo) {
            const matchesBranch = branchSegs.every((b, idx) => segs[2 + idx] === b);
            if (matchesBranch) {
              relSegs = segs.slice(2 + branchSegs.length);
            } else if (segs[2] === 'refs' && segs[3] === 'heads' && segs.length > 4 + branchSegs.length && branchSegs.every((b, idx) => segs[4 + idx] === b)) {
              relSegs = segs.slice(4 + branchSegs.length);
            }
          }
        } else if (host === 'github.com' && segs.length > 3 + branchSegs.length && segs[2] === 'blob') {
          if (segs[0].toLowerCase() === expectedOwner && segs[1].toLowerCase() === expectedRepo && branchSegs.every((b, idx) => segs[3 + idx] === b)) {
            relSegs = segs.slice(3 + branchSegs.length);
          }
        }
        if (!relSegs || relSegs.length === 0) {
          return {
            ok: false,
            statusCode: 400,
            status: 'BLOCKED',
            reason: 'INVALID_REMOTE_IMAGE_TARGET',
            message: `현재 설정된 GitHub 저장소(${cfg.owner}/${cfg.repo}@${targetBranch})에 속한 이미지 URL만 삭제할 수 있습니다.`
          };
        }
        candidateRel = relSegs.join('/');
      } else if (cfg.provider === 'CUSTOM_HTTPS_PUT') {
        let base;
        try { base = new URL(cfg.publicBaseUrl); } catch (_) {
          return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_REMOTE_IMAGE_TARGET', message: '호스팅 공개 기본 URL 설정이 유효하지 않습니다.' };
        }
        const basePrefix = base.pathname.replace(/\/+$/, '') + '/';
        if (u.origin.toLowerCase() !== base.origin.toLowerCase() || !u.pathname.startsWith(basePrefix)) {
          return {
            ok: false,
            statusCode: 400,
            status: 'BLOCKED',
            reason: 'INVALID_REMOTE_IMAGE_TARGET',
            message: `현재 설정된 호스트(${cfg.publicBaseUrl}) 하위 이미지 URL만 삭제할 수 있습니다.`
          };
        }
        const tail = u.pathname.slice(basePrefix.length);
        try {
          candidateRel = tail.split('/').filter(Boolean).map(s => decodeURIComponent(s)).join('/');
        } catch (_) {
          return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_REMOTE_IMAGE_TARGET', message: '잘못된 원격 이미지 URL 인코딩입니다.' };
        }
      } else {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'UNSUPPORTED_PROVIDER', message: '지원되지 않는 호스팅 공급자입니다.' };
      }
    } else {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'REMOTE_IMAGE_TARGET_REQUIRED', message: '삭제할 원격 이미지 URL 또는 경로를 지정하세요.' };
    }

    const parts = candidateRel.split('/').filter(Boolean);
    if (parts.length === 0 || parts.some(p => p === '.' || p === '..' || !/^[A-Za-z0-9_.-]+$/.test(p))) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_REMOTE_IMAGE_TARGET', message: '허용되지 않는 경로 문자가 포함되어 차단되었습니다.' };
    }
    const normRel = parts.join('/');
    const basename = parts[parts.length - 1];
    if (!/\.(png|jpe?g|webp|gif)$/i.test(basename)) {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'INVALID_REMOTE_IMAGE_TARGET', message: '이미지 파일(.png, .jpg, .jpeg, .webp, .gif)만 원격 삭제할 수 있습니다.' };
    }
    if (cleanPrefix && !normRel.startsWith(`${cleanPrefix}/`)) {
      return {
        ok: false,
        statusCode: 400,
        status: 'BLOCKED',
        reason: 'INVALID_REMOTE_IMAGE_TARGET',
        message: `설정된 이미지 폴더(${cleanPrefix}/) 외부의 파일은 보호를 위해 삭제할 수 없습니다.`
      };
    }

    const canonicalPublicUrl = cfg.provider === 'GITHUB_PUBLIC_REPO'
      ? `https://raw.githubusercontent.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/${targetBranch.split('/').map(encodeURIComponent).join('/')}/${normRel}`
      : `${cfg.publicBaseUrl}/${normRel}`;

    return { ok: true, relPath: normRel, basename, publicUrl: canonicalPublicUrl };
  }

  async listUploadedImages(options = {}) {
    const loaded = this.loadConfig();
    if (!loaded.ok) {
      return {
        ok: false,
        statusCode: 503,
        status: 'CONFIG_REQUIRED',
        reason: 'CONFIG_REQUIRED',
        listSupported: false,
        items: [],
        message: '공개 이미지 호스팅 설정이 없습니다. [🔑 공개 이미지 호스팅 설정]에서 먼저 호스팅을 등록하세요.'
      };
    }
    const cfg = loaded.config;
    const statusMeta = this.getStatus();
    const limit = Math.max(1, Math.min(100, Number(options.limit) || 60));

    if (cfg.provider === 'CUSTOM_HTTPS_PUT') {
      return {
        ok: true,
        statusCode: 200,
        status: 'LIST_UNSUPPORTED',
        provider: cfg.provider,
        destinationLabel: statusMeta.destinationLabel,
        listSupported: false,
        totalCount: 0,
        items: [],
        message: '커스텀 HTTPS PUT 호스트는 원격 목록 조회를 지원하지 않습니다. 현재 삽입된 이미지 URL로 [☁️ 원격 이미지 삭제]를 직접 사용할 수 있습니다.'
      };
    }
    if (cfg.provider !== 'GITHUB_PUBLIC_REPO') {
      return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'UNSUPPORTED_PROVIDER', listSupported: false, items: [], message: '지원되지 않는 호스팅 공급자입니다.' };
    }

    const targetBranch = String(cfg.branch || 'main').trim() || 'main';
    const cleanPrefix = typeof cfg.pathPrefix === 'string'
      ? cfg.pathPrefix.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/')
      : 'images';
    const ghHeaders = {
      'Authorization': `Bearer ${cfg.token}`,
      'User-Agent': 'XPIDER-Email-Studio/7.0',
      'Accept': 'application/vnd.github+json'
    };
    const buildContentsUrl = (relDir) => {
      const enc = relDir ? '/' + relDir.split('/').map(encodeURIComponent).join('/') : '';
      return `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents${enc}?ref=${encodeURIComponent(targetBranch)}`;
    };
    const buildRawUrl = (relFilePath) =>
      `https://raw.githubusercontent.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/${targetBranch.split('/').map(encodeURIComponent).join('/')}/${relFilePath}`;

    const rootRes = await this.httpRequest({ url: buildContentsUrl(cleanPrefix), method: 'GET', headers: ghHeaders, timeoutMs: 15000 });
    if (rootRes.statusCode === 404) {
      return {
        ok: true,
        statusCode: 200,
        status: 'EMPTY',
        provider: cfg.provider,
        destinationLabel: statusMeta.destinationLabel,
        listSupported: true,
        totalCount: 0,
        scannedFolders: 0,
        items: [],
        message: '아직 원격 호스팅 폴더에 업로드된 이미지가 없습니다.'
      };
    }
    if (rootRes.error || rootRes.statusCode < 200 || rootRes.statusCode >= 300) {
      const statusCode = rootRes.statusCode === 401 || rootRes.statusCode === 403 ? rootRes.statusCode : (rootRes.error === 'TIMEOUT' ? 504 : 502);
      const reason = rootRes.statusCode === 401 || rootRes.statusCode === 403 ? 'HOST_AUTH_FAILED' : (rootRes.error === 'TIMEOUT' ? 'LIST_TIMEOUT' : 'LIST_FAILED');
      return {
        ok: false,
        statusCode,
        status: 'ERROR',
        reason,
        listSupported: true,
        items: [],
        message: `GitHub 원격 이미지 목록 조회 실패 (HTTP ${rootRes.statusCode || rootRes.error}).`
      };
    }

    const rootEntries = Array.isArray(rootRes.json) ? rootRes.json : [];
    const items = [];
    const dirs = [];
    for (const entry of rootEntries) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.type === 'file' && /\.(png|jpe?g|webp|gif)$/i.test(String(entry.name || '')) && entry.path) {
        items.push({
          name: String(entry.name),
          path: String(entry.path),
          sha: String(entry.sha || ''),
          sizeBytes: Number(entry.size) || 0,
          dateFolder: '',
          publicUrl: buildRawUrl(String(entry.path))
        });
      } else if (entry.type === 'dir' && entry.path) {
        dirs.push({ name: String(entry.name || ''), path: String(entry.path) });
      }
    }

    dirs.sort((a, b) => b.name.localeCompare(a.name));
    const maxFoldersToScan = 10;
    let scannedFolders = 0;
    for (const dir of dirs.slice(0, maxFoldersToScan)) {
      if (items.length >= limit) break;
      scannedFolders++;
      const subRes = await this.httpRequest({ url: buildContentsUrl(dir.path), method: 'GET', headers: ghHeaders, timeoutMs: 12000 });
      if (!subRes || subRes.error || subRes.statusCode < 200 || subRes.statusCode >= 300 || !Array.isArray(subRes.json)) {
        continue;
      }
      for (const entry of subRes.json) {
        if (items.length >= limit) break;
        if (!entry || entry.type !== 'file' || !entry.path) continue;
        if (!/\.(png|jpe?g|webp|gif)$/i.test(String(entry.name || ''))) continue;
        items.push({
          name: String(entry.name),
          path: String(entry.path),
          sha: String(entry.sha || ''),
          sizeBytes: Number(entry.size) || 0,
          dateFolder: dir.name,
          publicUrl: buildRawUrl(String(entry.path))
        });
      }
    }

    items.sort((a, b) => {
      const dCmp = String(b.dateFolder || '').localeCompare(String(a.dateFolder || ''));
      if (dCmp !== 0) return dCmp;
      return String(b.name || '').localeCompare(String(a.name || ''));
    });

    const trimmed = items.slice(0, limit);
    return {
      ok: true,
      statusCode: 200,
      status: trimmed.length > 0 ? 'LISTED' : 'EMPTY',
      provider: cfg.provider,
      destinationLabel: statusMeta.destinationLabel,
      listSupported: true,
      totalCount: trimmed.length,
      scannedFolders,
      items: trimmed,
      message: trimmed.length > 0
        ? `원격 호스팅에서 업로드 이미지 ${trimmed.length}건을 불러왔습니다.`
        : '업로드된 원격 이미지가 없습니다.'
    };
  }

  async deleteUploadedImage(payload = {}) {
    if (payload.confirmRemoteDelete !== true) {
      return {
        ok: false,
        statusCode: 400,
        status: 'BLOCKED',
        reason: 'REMOTE_IMAGE_DELETE_CONFIRMATION_REQUIRED',
        message: '원격 호스팅 이미지를 삭제하려면 명시적 삭제 확인(confirmRemoteDelete: true)이 필요합니다.'
      };
    }
    const loaded = this.loadConfig();
    if (!loaded.ok) {
      return {
        ok: false,
        statusCode: 503,
        status: 'CONFIG_REQUIRED',
        reason: 'CONFIG_REQUIRED',
        message: '공개 이미지 호스팅 설정이 없습니다. 먼저 호스팅 설정을 등록하세요.'
      };
    }
    const cfg = loaded.config;
    const target = this.parseManagedImageTarget(payload, cfg);
    if (!target.ok) return target;

    if (cfg.provider === 'GITHUB_PUBLIC_REPO') {
      const targetBranch = String(cfg.branch || 'main').trim() || 'main';
      const encRel = target.relPath.split('/').map(encodeURIComponent).join('/');
      const contentsUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encRel}`;
      const ghHeaders = {
        'Authorization': `Bearer ${cfg.token}`,
        'User-Agent': 'XPIDER-Email-Studio/7.0',
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      };

      let fileSha = (typeof payload.sha === 'string' && /^[a-f0-9]{40}$/i.test(payload.sha.trim())) ? payload.sha.trim() : '';
      if (!fileSha) {
        const lookupRes = await this.httpRequest({
          url: `${contentsUrl}?ref=${encodeURIComponent(targetBranch)}`,
          method: 'GET',
          headers: ghHeaders,
          timeoutMs: 15000
        });
        if (lookupRes.statusCode === 404) {
          this._invalidateCacheForPublicUrl(target.publicUrl, payload.publicUrl);
          return {
            ok: false,
            statusCode: 404,
            status: 'NOT_FOUND',
            reason: 'REMOTE_IMAGE_NOT_FOUND',
            relPath: target.relPath,
            publicUrl: target.publicUrl,
            message: `원격 저장소에서 이미지(${target.basename})를 찾을 수 없습니다 (이미 삭제되었거나 브랜치/경로가 다릅니다).`
          };
        }
        if (lookupRes.error || lookupRes.statusCode < 200 || lookupRes.statusCode >= 300 || !lookupRes.json || !lookupRes.json.sha) {
          const statusCode = lookupRes.statusCode === 401 || lookupRes.statusCode === 403 ? lookupRes.statusCode : (lookupRes.error === 'TIMEOUT' ? 504 : 502);
          const reason = lookupRes.statusCode === 401 || lookupRes.statusCode === 403 ? 'HOST_AUTH_FAILED' : (lookupRes.error === 'TIMEOUT' ? 'DELETE_TIMEOUT' : 'REMOTE_IMAGE_LOOKUP_FAILED');
          return {
            ok: false,
            statusCode,
            status: 'ERROR',
            reason,
            message: `원격 이미지 메타데이터(SHA) 확인 실패 (HTTP ${lookupRes.statusCode || lookupRes.error}).`
          };
        }
        fileSha = String(lookupRes.json.sha);
      }

      const delRes = await this.httpRequest({
        url: contentsUrl,
        method: 'DELETE',
        headers: ghHeaders,
        body: {
          message: `chore(email-assets): delete ${target.basename}`,
          sha: fileSha,
          branch: targetBranch
        },
        timeoutMs: 30000
      });
      if (delRes.statusCode === 404) {
        this._invalidateCacheForPublicUrl(target.publicUrl, payload.publicUrl);
        return {
          ok: false,
          statusCode: 404,
          status: 'NOT_FOUND',
          reason: 'REMOTE_IMAGE_NOT_FOUND',
          relPath: target.relPath,
          publicUrl: target.publicUrl,
          message: `원격 저장소에서 이미지(${target.basename})가 이미 삭제되었습니다.`
        };
      }
      if (delRes.error || delRes.statusCode < 200 || delRes.statusCode >= 300) {
        const statusCode = delRes.statusCode || (delRes.error === 'TIMEOUT' ? 504 : 502);
        const reason = delRes.statusCode === 401 || delRes.statusCode === 403
          ? 'HOST_AUTH_FAILED'
          : (delRes.statusCode === 409 ? 'REMOTE_IMAGE_CONFLICT' : (delRes.error === 'TIMEOUT' ? 'DELETE_TIMEOUT' : 'REMOTE_IMAGE_DELETE_FAILED'));
        return {
          ok: false,
          statusCode,
          status: 'ERROR',
          reason,
          message: `GitHub 원격 이미지 삭제 실패 (HTTP ${delRes.statusCode || delRes.error}).`
        };
      }

      const cacheCleared = this._invalidateCacheForPublicUrl(target.publicUrl, payload.publicUrl);
      return {
        ok: true,
        statusCode: 200,
        status: 'DELETED',
        provider: cfg.provider,
        relPath: target.relPath,
        publicUrl: target.publicUrl,
        cacheCleared,
        commitSha: (delRes.json && delRes.json.commit && delRes.json.commit.sha) || null,
        message: `원격 이미지(${target.basename})를 GitHub 저장소에서 영구 삭제했습니다. (CDN 캐시 반영까지 잠시 걸릴 수 있으며, 기존 발송 이메일에서는 이미지가 표시되지 않습니다.)`
      };
    }

    if (cfg.provider === 'CUSTOM_HTTPS_PUT') {
      const targetDelUrl = `${cfg.uploadEndpoint}/${target.relPath}`;
      const ssrfDel = await assertPublicHttpsTarget(new URL(targetDelUrl), this.trustedTestMode);
      if (!ssrfDel.ok) {
        return { ok: false, statusCode: 400, status: 'BLOCKED', reason: ssrfDel.reason, message: ssrfDel.message };
      }
      const delRes = await this.httpRequest({
        url: targetDelUrl,
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${cfg.token}` },
        timeoutMs: 30000
      });
      if (delRes.statusCode === 404) {
        this._invalidateCacheForPublicUrl(target.publicUrl, payload.publicUrl);
        return {
          ok: false,
          statusCode: 404,
          status: 'NOT_FOUND',
          reason: 'REMOTE_IMAGE_NOT_FOUND',
          relPath: target.relPath,
          publicUrl: target.publicUrl,
          message: `원격 호스트에서 이미지(${target.basename})를 찾을 수 없습니다.`
        };
      }
      if (delRes.error || delRes.statusCode < 200 || delRes.statusCode >= 300) {
        const statusCode = delRes.statusCode || (delRes.error === 'TIMEOUT' ? 504 : 502);
        const reason = delRes.statusCode === 401 || delRes.statusCode === 403 ? 'HOST_AUTH_FAILED' : (delRes.error === 'TIMEOUT' ? 'DELETE_TIMEOUT' : 'REMOTE_IMAGE_DELETE_FAILED');
        return {
          ok: false,
          statusCode,
          status: 'ERROR',
          reason,
          message: `HTTPS 호스트 원격 이미지 삭제 실패 (HTTP ${delRes.statusCode || delRes.error}).`
        };
      }
      const cacheCleared = this._invalidateCacheForPublicUrl(target.publicUrl, payload.publicUrl);
      return {
        ok: true,
        statusCode: 200,
        status: 'DELETED',
        provider: cfg.provider,
        relPath: target.relPath,
        publicUrl: target.publicUrl,
        cacheCleared,
        message: `원격 이미지(${target.basename})를 HTTPS 호스트에서 삭제했습니다.`
      };
    }

    return { ok: false, statusCode: 400, status: 'BLOCKED', reason: 'UNSUPPORTED_PROVIDER', message: '지원되지 않는 호스팅 공급자입니다.' };
  }
}

module.exports = {
  MAX_IMAGE_BYTES,
  detectImageSignature,
  assertPublicHttpsTarget,
  EmailImageHostManager
};
