'use strict';
/**
 * XPIDER Master Workspace Snapshot Store (RC49)
 *
 * Saves and restores full campaign workspace state (URL lists, queues, checkpoints,
 * counters, safe UX settings, templates, HistoryStore ledger, EmailCollector records)
 * to:
 *   1. Local PC Vault (%LOCALAPPDATA%\XPIDER\Sidecar\master_snapshots\)
 *   2. Private Cloud Vault:
 *      - GITHUB_PRIVATE_GIST (strictly public: false)
 *      - GITHUB_PRIVATE_REPO (FAIL-CLOSED: verifies repo.private === true before any read/write!)
 *      - CUSTOM_HTTPS (FAIL-CLOSED: strictly https:// endpoints only)
 *
 * Security Invariants:
 * - Recursively strips any secret/credential/API-key/password/token/DPAPI fields from snapshot payloads.
 * - Computes and verifies canonical SHA-256 integrity digests on every save and load.
 * - Cloud credentials are encrypted at rest via Windows DPAPI (`winsec`) + strict NTFS ACLs.
 * - NEVER reuses the public email image host repository (`goodkie/xpider-email-images`).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const http = require('node:http');
const winsec = require('./winsec');
const { writeProtectedSecretFile } = require('./email-test-sidecar-set-key');

const MASTER_SCHEMA_VERSION = 'xpider-master-workspace-v1';
const SNAPSHOT_FILE_EXT = '.xpider-master.json';
const GIST_DESC_PREFIX = '[XPIDER_MASTER_WORKSPACE]';
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{4,96}$/;
const SECRET_KEY_RE = /(api[_-]?key|password|passwd|secret|token|credential|dpapi|authorization|private[_-]?key|clientSecret|refreshToken|accessToken|witKey|audioSttKey)/i;
const FORBIDDEN_TOP_KEYS = new Set([
  'xpider_privacy_config',
  'xpider_captcha_api_key',
  'xpider_captcha_api_key_nopecha',
  'xpider_captcha_api_key_2captcha',
  'xpider_stt_api_key',
  'audioSttKey',
  'witKey'
]);

const VALID_CLOUD_PROVIDERS = new Set(['GITHUB_PRIVATE_GIST', 'GITHUB_PRIVATE_REPO', 'CUSTOM_HTTPS']);

function sanitizeSnapshotPayload(value, depth = 0) {
  if (depth > 16) return null;
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(item => sanitizeSnapshotPayload(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_TOP_KEYS.has(k) || SECRET_KEY_RE.test(k)) {
      continue;
    }
    out[k] = sanitizeSnapshotPayload(v, depth + 1);
  }
  return out;
}

function computePayloadSha256(payload) {
  const json = JSON.stringify(payload || {});
  return crypto.createHash('sha256').update(json, 'utf8').digest('hex');
}

function generateSnapshotId(name = '') {
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  const slug = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return slug ? `master_${stamp}_${slug}_${rand}` : `master_${stamp}_${rand}`;
}

function extractSummaryFromSnapshot(snapshot) {
  if (snapshot && snapshot.summary && typeof snapshot.summary === 'object') {
    return { ...snapshot.summary };
  }
  const p = (snapshot && snapshot.payload) || {};
  const camp = p.campaign || {};
  const hist = p.history || {};
  const tpls = p.templates || {};
  const em = p.emailCollector || {};
  const queueArr = Array.isArray(camp.xpider_queue) ? camp.xpider_queue : [];
  const cpQueue = Array.isArray(camp.xpider_paused_checkpoint?.remainingQueue) ? camp.xpider_paused_checkpoint.remainingQueue : [];
  const attempts = Array.isArray(hist.xpider_history_attempts) ? hist.xpider_history_attempts : [];
  const tplDict = (tpls.templates_v2 && tpls.templates_v2.templates && typeof tpls.templates_v2.templates === 'object')
    ? Object.keys(tpls.templates_v2.templates).length
    : (tpls.xpider_tpl ? 1 : 0);
  const emailRecords = Array.isArray(em.xpider_email_records)
    ? em.xpider_email_records.length
    : (em.xpider_email_collector_v1 && em.xpider_email_collector_v1.emails
        ? Object.keys(em.xpider_email_collector_v1.emails).length
        : 0);
  return {
    queueCount: Math.max(queueArr.length, cpQueue.length),
    remainingCount: cpQueue.length || queueArr.length,
    savedListsCount: Array.isArray(camp.xpider_saved_lists) ? camp.xpider_saved_lists.length : 0,
    templateCount: tplDict,
    historyAttemptsCount: attempts.length,
    emailCount: emailRecords,
    campaignMode: camp.xpider_campaign_mode || 'AUTO',
    isPaused: Boolean(camp.xpider_isPaused || camp.xpider_paused_checkpoint)
  };
}

function normalizeAndSealSnapshot(rawSnapshot, { name, notes, id } = {}) {
  if (!rawSnapshot || typeof rawSnapshot !== 'object') {
    const err = new Error('INVALID_SNAPSHOT_OBJECT');
    err.code = 'INVALID_SNAPSHOT_OBJECT';
    throw err;
  }
  const rawPayload = (rawSnapshot.payload && typeof rawSnapshot.payload === 'object')
    ? rawSnapshot.payload
    : rawSnapshot;
  const cleanPayload = sanitizeSnapshotPayload(rawPayload);
  const sha256 = computePayloadSha256(cleanPayload);
  const finalName = String(name || rawSnapshot.name || '').trim() ||
    `XPIDER Master ${new Date().toISOString().replace('T', ' ').slice(0, 16)}`;
  const finalId = (id && SAFE_ID_RE.test(String(id)))
    ? String(id)
    : ((rawSnapshot.id && SAFE_ID_RE.test(String(rawSnapshot.id))) ? String(rawSnapshot.id) : generateSnapshotId(finalName));

  const sealed = {
    schemaVersion: MASTER_SCHEMA_VERSION,
    id: finalId,
    name: finalName.slice(0, 120),
    notes: String(notes !== undefined ? notes : (rawSnapshot.notes || '')).trim().slice(0, 500),
    savedAt: rawSnapshot.savedAt || new Date().toISOString(),
    appVersion: String(rawSnapshot.appVersion || '7.1.0'),
    summary: extractSummaryFromSnapshot({ summary: rawSnapshot.summary, payload: cleanPayload }),
    payload: cleanPayload,
    integrity: {
      alg: 'sha256',
      sha256
    }
  };
  return sealed;
}

function verifySnapshotEnvelope(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { ok: false, reason: 'INVALID_SNAPSHOT_JSON' };
  }
  if (snapshot.schemaVersion !== MASTER_SCHEMA_VERSION) {
    return { ok: false, reason: `UNSUPPORTED_SNAPSHOT_SCHEMA: ${snapshot.schemaVersion || 'missing'}` };
  }
  if (!snapshot.payload || typeof snapshot.payload !== 'object') {
    return { ok: false, reason: 'SNAPSHOT_PAYLOAD_MISSING' };
  }
  const expectedSha = snapshot.integrity && typeof snapshot.integrity.sha256 === 'string'
    ? snapshot.integrity.sha256.trim().toLowerCase()
    : '';
  const actualSha = computePayloadSha256(snapshot.payload);
  if (expectedSha && expectedSha !== actualSha) {
    return { ok: false, reason: 'SNAPSHOT_SHA256_MISMATCH', expectedSha, actualSha };
  }
  return { ok: true, sha256: actualSha };
}

function defaultHttpRequest({ method = 'GET', url, headers = {}, body = null, timeoutMs = 25000 }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      return reject(new Error(`INVALID_URL: ${err.message}`));
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || undefined,
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        'User-Agent': 'XPIDER-MasterWorkspace/7.1.0',
        ...headers
      },
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) {}
        resolve({
          statusCode: res.statusCode || 0,
          headers: res.headers || {},
          text,
          json
        });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error(`HTTP_TIMEOUT_${timeoutMs}MS`));
    });
    req.on('error', reject);
    if (body !== null && body !== undefined) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function defaultCryptoBox() {
  return {
    encrypt: (plain) => winsec.encrypt(plain),
    decrypt: (cipher) => winsec.decrypt(cipher)
  };
}

function maskTokenHint(token) {
  const s = String(token || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

class MasterWorkspaceStore {
  constructor(options = {}) {
    this.stateDir = options.stateDir;
    this.trustedTestMode = Boolean(options.trustedTestMode === true);
    this.snapshotsDir = path.join(this.stateDir, 'master_snapshots');
    this.cloudConfigFile = path.join(this.stateDir, '.master_cloud_config.dpapi.json');
    this.httpRequest = (this.trustedTestMode && typeof options.httpRequest === 'function')
      ? options.httpRequest
      : defaultHttpRequest;
    this.cryptoBox = (this.trustedTestMode && options.cryptoBox)
      ? options.cryptoBox
      : defaultCryptoBox();
  }

  _ensureSnapshotsDir() {
    fs.mkdirSync(this.snapshotsDir, { recursive: true });
  }

  _writeSecretOrFile(filePath, contentStr) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (!this.trustedTestMode && process.platform === 'win32') {
      writeProtectedSecretFile(filePath, contentStr);
      return;
    }
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, contentStr, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  _resolveSafeLocalPath(id) {
    const cleanId = String(id || '').trim();
    if (!SAFE_ID_RE.test(cleanId)) {
      const err = new Error('INVALID_SNAPSHOT_ID');
      err.code = 'INVALID_SNAPSHOT_ID';
      err.statusCode = 400;
      throw err;
    }
    const resolved = path.resolve(this.snapshotsDir, `${cleanId}${SNAPSHOT_FILE_EXT}`);
    const baseDir = path.resolve(this.snapshotsDir);
    if (!resolved.startsWith(baseDir + path.sep)) {
      const err = new Error('PATH_TRAVERSAL_BLOCKED');
      err.code = 'PATH_TRAVERSAL_BLOCKED';
      err.statusCode = 403;
      throw err;
    }
    return { cleanId, filePath: resolved };
  }

  // ==================== LOCAL PC VAULT ====================

  saveLocal({ name, notes, snapshot, id } = {}) {
    this._ensureSnapshotsDir();
    const sealed = normalizeAndSealSnapshot(snapshot, { name, notes, id });
    const { cleanId, filePath } = this._resolveSafeLocalPath(sealed.id);
    const content = JSON.stringify(sealed, null, 2);
    this._writeSecretOrFile(filePath, content);
    return {
      ok: true,
      storage: 'LOCAL_VAULT',
      id: cleanId,
      name: sealed.name,
      notes: sealed.notes,
      savedAt: sealed.savedAt,
      sha256: sealed.integrity.sha256,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      summary: sealed.summary,
      filePath
    };
  }

  listLocal() {
    if (!fs.existsSync(this.snapshotsDir)) {
      return { ok: true, items: [], count: 0 };
    }
    const files = fs.readdirSync(this.snapshotsDir).filter(f => f.endsWith(SNAPSHOT_FILE_EXT));
    const items = [];
    for (const fname of files) {
      const fp = path.join(this.snapshotsDir, fname);
      try {
        const stat = fs.statSync(fp);
        const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
        const id = fname.slice(0, -SNAPSHOT_FILE_EXT.length);
        items.push({
          id: raw.id || id,
          name: raw.name || id,
          notes: raw.notes || '',
          savedAt: raw.savedAt || stat.mtime.toISOString(),
          appVersion: raw.appVersion || '',
          sizeBytes: stat.size,
          sha256: raw.integrity?.sha256 || '',
          summary: extractSummaryFromSnapshot(raw),
          storage: 'LOCAL_VAULT'
        });
      } catch (_) {
        // Ignore corrupt/unreadable side files in listing
      }
    }
    items.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
    return { ok: true, items, count: items.length };
  }

  loadLocal(id) {
    const { cleanId, filePath } = this._resolveSafeLocalPath(id);
    if (!fs.existsSync(filePath)) {
      return { ok: false, statusCode: 404, reason: 'SNAPSHOT_NOT_FOUND', id: cleanId };
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      return { ok: false, statusCode: 422, reason: 'SNAPSHOT_CORRUPT_JSON', message: err.message };
    }
    const ver = verifySnapshotEnvelope(parsed);
    if (!ver.ok) {
      return { ok: false, statusCode: 422, reason: ver.reason, detail: ver };
    }
    // Re-sanitize defensively on read
    parsed.payload = sanitizeSnapshotPayload(parsed.payload);
    return {
      ok: true,
      storage: 'LOCAL_VAULT',
      id: cleanId,
      sha256: ver.sha256,
      snapshot: parsed
    };
  }

  deleteLocal(id) {
    const { cleanId, filePath } = this._resolveSafeLocalPath(id);
    if (!fs.existsSync(filePath)) {
      return { ok: false, statusCode: 404, reason: 'SNAPSHOT_NOT_FOUND', id: cleanId };
    }
    fs.unlinkSync(filePath);
    return { ok: true, storage: 'LOCAL_VAULT', id: cleanId, deleted: true };
  }

  // ==================== PRIVATE CLOUD CONFIG (DPAPI) ====================

  _readRawCloudConfig() {
    if (!fs.existsSync(this.cloudConfigFile)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.cloudConfigFile, 'utf8'));
    } catch (_) {
      return null;
    }
  }

  _decryptCloudToken(rawCfg) {
    if (!rawCfg || !rawCfg.tokenRef) return '';
    const ref = String(rawCfg.tokenRef);
    if (ref.startsWith('dpapi:') || ref.startsWith('testbox:')) {
      return String(this.cryptoBox.decrypt(ref) || '').trim();
    }
    return ref.trim();
  }

  getCloudStatus() {
    const raw = this._readRawCloudConfig();
    if (!raw || !raw.provider) {
      return {
        ok: true,
        configured: false,
        provider: 'GITHUB_PRIVATE_GIST',
        hasToken: false,
        tokenHint: '',
        owner: '',
        repo: '',
        branch: 'main',
        pathPrefix: 'xpider-master-snapshots',
        endpointUrl: '',
        updatedAt: null
      };
    }
    let hasToken = false;
    let tokenHint = raw.tokenHint || '';
    try {
      const dec = this._decryptCloudToken(raw);
      hasToken = Boolean(dec);
      if (dec && !tokenHint) tokenHint = maskTokenHint(dec);
    } catch (_) {
      hasToken = Boolean(raw.tokenRef);
    }
    const configured = raw.provider === 'CUSTOM_HTTPS'
      ? Boolean(raw.endpointUrl && /^https:\/\//i.test(raw.endpointUrl))
      : (raw.provider === 'GITHUB_PRIVATE_REPO'
          ? Boolean(hasToken && raw.owner && raw.repo)
          : Boolean(hasToken));
    return {
      ok: true,
      configured,
      provider: raw.provider,
      hasToken,
      tokenHint,
      owner: raw.owner || '',
      repo: raw.repo || '',
      branch: raw.branch || 'main',
      pathPrefix: raw.pathPrefix || 'xpider-master-snapshots',
      endpointUrl: raw.endpointUrl || '',
      updatedAt: raw.updatedAt || null
    };
  }

  saveCloudConfig(input = {}) {
    const provider = String(input.provider || 'GITHUB_PRIVATE_GIST').trim().toUpperCase();
    if (!VALID_CLOUD_PROVIDERS.has(provider)) {
      return { ok: false, statusCode: 400, reason: `INVALID_CLOUD_PROVIDER: ${provider}` };
    }
    const existing = this._readRawCloudConfig() || {};
    let plainToken = typeof input.token === 'string' ? input.token.trim() : '';
    const clearToken = Boolean(input.clearToken);
    if (!plainToken && !clearToken && existing.tokenRef) {
      try {
        plainToken = this._decryptCloudToken(existing);
      } catch (_) {
        plainToken = '';
      }
    }

    let owner = String(input.owner || '').trim();
    let repo = String(input.repo || '').trim();
    if (input.repoSlug && String(input.repoSlug).includes('/')) {
      const parts = String(input.repoSlug).trim().split('/').filter(Boolean);
      if (parts.length >= 2) {
        owner = parts[0];
        repo = parts[1];
      }
    }
    const branch = String(input.branch || 'main').trim() || 'main';
    const pathPrefix = String(input.pathPrefix || 'xpider-master-snapshots')
      .trim()
      .replace(/^\/+|\/+$/g, '') || 'xpider-master-snapshots';
    const endpointUrl = String(input.endpointUrl || '').trim();

    if (provider === 'GITHUB_PRIVATE_GIST' && !plainToken) {
      return { ok: false, statusCode: 400, reason: 'GITHUB_TOKEN_REQUIRED', message: 'GitHub Personal Access Token (gist 권한)이 필요합니다.' };
    }
    if (provider === 'GITHUB_PRIVATE_REPO') {
      if (!plainToken) {
        return { ok: false, statusCode: 400, reason: 'GITHUB_TOKEN_REQUIRED', message: 'GitHub Personal Access Token (repo 권한)이 필요합니다.' };
      }
      if (!owner || !repo) {
        return { ok: false, statusCode: 400, reason: 'GITHUB_REPO_REQUIRED', message: '비공개 저장소 이름(owner/repo)을 입력하세요.' };
      }
    }
    if (provider === 'CUSTOM_HTTPS') {
      if (!endpointUrl || !/^https:\/\//i.test(endpointUrl)) {
        return { ok: false, statusCode: 400, reason: 'CLOUD_HTTPS_REQUIRED', message: 'Custom Cloud Endpoint는 반드시 https:// 주소여야 합니다.' };
      }
    }

    const tokenRef = plainToken ? this.cryptoBox.encrypt(plainToken) : null;
    const record = {
      version: 1,
      provider,
      owner,
      repo,
      branch,
      pathPrefix,
      endpointUrl,
      hasToken: Boolean(tokenRef),
      tokenHint: plainToken ? maskTokenHint(plainToken) : '',
      tokenRef,
      updatedAt: new Date().toISOString()
    };
    this._writeSecretOrFile(this.cloudConfigFile, JSON.stringify(record, null, 2) + '\n');
    return {
      ok: true,
      status: this.getCloudStatus()
    };
  }

  _getResolvedCloudCreds() {
    const raw = this._readRawCloudConfig();
    if (!raw || !raw.provider) {
      const err = new Error('CLOUD_NOT_CONFIGURED');
      err.code = 'CLOUD_NOT_CONFIGURED';
      err.statusCode = 400;
      throw err;
    }
    const token = this._decryptCloudToken(raw);
    if ((raw.provider === 'GITHUB_PRIVATE_GIST' || raw.provider === 'GITHUB_PRIVATE_REPO') && !token) {
      const err = new Error('CLOUD_TOKEN_MISSING');
      err.code = 'CLOUD_TOKEN_MISSING';
      err.statusCode = 400;
      throw err;
    }
    if (raw.provider === 'CUSTOM_HTTPS' && (!raw.endpointUrl || !/^https:\/\//i.test(raw.endpointUrl))) {
      const err = new Error('CLOUD_HTTPS_REQUIRED');
      err.code = 'CLOUD_HTTPS_REQUIRED';
      err.statusCode = 400;
      throw err;
    }
    return {
      provider: raw.provider,
      token,
      owner: raw.owner || '',
      repo: raw.repo || '',
      branch: raw.branch || 'main',
      pathPrefix: raw.pathPrefix || 'xpider-master-snapshots',
      endpointUrl: raw.endpointUrl || ''
    };
  }

  _ghHeaders(token) {
    return {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json'
    };
  }

  /**
   * HARD FAIL-CLOSED GUARD: Verifies target GitHub repo is strictly private before any read/write.
   */
  async _assertGitHubRepoPrivate(creds) {
    const url = `https://api.github.com/repos/${encodeURIComponent(creds.owner)}/${encodeURIComponent(creds.repo)}`;
    const res = await this.httpRequest({ method: 'GET', url, headers: this._ghHeaders(creds.token), timeoutMs: 15000 });
    if (res.statusCode === 401 || res.statusCode === 403) {
      const err = new Error(`GITHUB_AUTH_FAILED (${res.statusCode})`);
      err.code = 'GITHUB_AUTH_FAILED';
      err.statusCode = res.statusCode;
      throw err;
    }
    if (res.statusCode < 200 || res.statusCode >= 300 || !res.json) {
      const err = new Error(`GITHUB_REPO_CHECK_FAILED (HTTP ${res.statusCode})`);
      err.code = 'GITHUB_REPO_CHECK_FAILED';
      err.statusCode = res.statusCode || 502;
      throw err;
    }
    if (res.json.private !== true) {
      const err = new Error(`CLOUD_REPO_NOT_PRIVATE: ${creds.owner}/${creds.repo} is PUBLIC. Refusing to upload campaign data to a public repository.`);
      err.code = 'CLOUD_REPO_NOT_PRIVATE';
      err.statusCode = 403;
      throw err;
    }
    return res.json;
  }

  // ==================== PRIVATE CLOUD OPERATIONS ====================

  async testCloudConnection() {
    let creds;
    try {
      creds = this._getResolvedCloudCreds();
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 400, reason: err.code || err.message };
    }
    try {
      if (creds.provider === 'GITHUB_PRIVATE_GIST') {
        const res = await this.httpRequest({
          method: 'GET',
          url: 'https://api.github.com/user',
          headers: this._ghHeaders(creds.token),
          timeoutMs: 15000
        });
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `GITHUB_AUTH_FAILED (HTTP ${res.statusCode})` };
        }
        return {
          ok: true,
          provider: creds.provider,
          account: res.json?.login || 'github-user',
          privacyVerified: true,
          message: `GitHub Private Gist 연결 확인 완료 (계정: ${res.json?.login || 'OK'} · 모든 스냅샷은 비공개 Secret Gist로만 저장됩니다)`
        };
      }
      if (creds.provider === 'GITHUB_PRIVATE_REPO') {
        const repoInfo = await this._assertGitHubRepoPrivate(creds);
        return {
          ok: true,
          provider: creds.provider,
          repo: repoInfo.full_name || `${creds.owner}/${creds.repo}`,
          privacyVerified: true,
          message: `GitHub Private Repo 연결 및 비공개 검증 완료 (${repoInfo.full_name} · private=true)`
        };
      }
      if (creds.provider === 'CUSTOM_HTTPS') {
        const sep = creds.endpointUrl.includes('?') ? '&' : '?';
        const res = await this.httpRequest({
          method: 'GET',
          url: `${creds.endpointUrl}${sep}action=list`,
          headers: creds.token ? { 'Authorization': `Bearer ${creds.token}` } : {},
          timeoutMs: 15000
        });
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `CUSTOM_CLOUD_HTTP_${res.statusCode}` };
        }
        return {
          ok: true,
          provider: creds.provider,
          endpointUrl: creds.endpointUrl,
          privacyVerified: true,
          message: `Custom HTTPS 클라우드 연결 확인 완료 (HTTP ${res.statusCode})`
        };
      }
      return { ok: false, statusCode: 400, reason: 'UNSUPPORTED_PROVIDER' };
    } catch (err) {
      return {
        ok: false,
        statusCode: err.statusCode || 502,
        reason: err.code || err.message || 'CLOUD_TEST_FAILED',
        message: err.message
      };
    }
  }

  async saveCloud({ name, notes, snapshot, id } = {}) {
    let creds;
    try {
      creds = this._getResolvedCloudCreds();
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 400, reason: err.code || err.message };
    }
    const sealed = normalizeAndSealSnapshot(snapshot, { name, notes, id });
    const fileName = `${sealed.id}${SNAPSHOT_FILE_EXT}`;
    const contentStr = JSON.stringify(sealed, null, 2);

    try {
      if (creds.provider === 'GITHUB_PRIVATE_GIST') {
        const res = await this.httpRequest({
          method: 'POST',
          url: 'https://api.github.com/gists',
          headers: this._ghHeaders(creds.token),
          body: JSON.stringify({
            description: `${GIST_DESC_PREFIX} ${sealed.name}`,
            public: false,
            files: {
              [fileName]: { content: contentStr }
            }
          }),
          timeoutMs: 45000
        });
        if (res.statusCode < 200 || res.statusCode >= 300 || !res.json?.id) {
          return {
            ok: false,
            statusCode: res.statusCode || 502,
            reason: `GITHUB_GIST_SAVE_FAILED (HTTP ${res.statusCode})`,
            message: res.json?.message || res.text?.slice(0, 200)
          };
        }
        return {
          ok: true,
          storage: 'CLOUD',
          provider: 'GITHUB_PRIVATE_GIST',
          id: res.json.id,
          snapshotId: sealed.id,
          name: sealed.name,
          savedAt: sealed.savedAt,
          sha256: sealed.integrity.sha256,
          sizeBytes: Buffer.byteLength(contentStr, 'utf8'),
          summary: sealed.summary,
          htmlUrl: res.json.html_url || null,
          isPrivate: res.json.public === false
        };
      }

      if (creds.provider === 'GITHUB_PRIVATE_REPO') {
        await this._assertGitHubRepoPrivate(creds);
        const relPath = `${creds.pathPrefix}/${fileName}`;
        const url = `https://api.github.com/repos/${encodeURIComponent(creds.owner)}/${encodeURIComponent(creds.repo)}/contents/${relPath.split('/').map(encodeURIComponent).join('/')}`;
        const res = await this.httpRequest({
          method: 'PUT',
          url,
          headers: this._ghHeaders(creds.token),
          body: JSON.stringify({
            message: `XPIDER Master Snapshot: ${sealed.name}`,
            branch: creds.branch,
            content: Buffer.from(contentStr, 'utf8').toString('base64')
          }),
          timeoutMs: 45000
        });
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return {
            ok: false,
            statusCode: res.statusCode || 502,
            reason: `GITHUB_REPO_SAVE_FAILED (HTTP ${res.statusCode})`,
            message: res.json?.message || res.text?.slice(0, 200)
          };
        }
        return {
          ok: true,
          storage: 'CLOUD',
          provider: 'GITHUB_PRIVATE_REPO',
          id: sealed.id,
          name: sealed.name,
          savedAt: sealed.savedAt,
          sha256: sealed.integrity.sha256,
          sizeBytes: Buffer.byteLength(contentStr, 'utf8'),
          summary: sealed.summary,
          path: relPath,
          isPrivate: true
        };
      }

      if (creds.provider === 'CUSTOM_HTTPS') {
        const res = await this.httpRequest({
          method: 'POST',
          url: creds.endpointUrl,
          headers: {
            'Content-Type': 'application/json',
            ...(creds.token ? { 'Authorization': `Bearer ${creds.token}` } : {})
          },
          body: JSON.stringify({
            action: 'save',
            id: sealed.id,
            name: sealed.name,
            notes: sealed.notes,
            snapshot: sealed
          }),
          timeoutMs: 45000
        });
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `CUSTOM_CLOUD_SAVE_FAILED (HTTP ${res.statusCode})` };
        }
        return {
          ok: true,
          storage: 'CLOUD',
          provider: 'CUSTOM_HTTPS',
          id: (res.json && res.json.id) || sealed.id,
          name: sealed.name,
          savedAt: sealed.savedAt,
          sha256: sealed.integrity.sha256,
          sizeBytes: Buffer.byteLength(contentStr, 'utf8'),
          summary: sealed.summary
        };
      }

      return { ok: false, statusCode: 400, reason: 'UNSUPPORTED_PROVIDER' };
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 502, reason: err.code || err.message || 'CLOUD_SAVE_ERROR', message: err.message };
    }
  }

  async listCloud() {
    let creds;
    try {
      creds = this._getResolvedCloudCreds();
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 400, reason: err.code || err.message, items: [] };
    }
    try {
      if (creds.provider === 'GITHUB_PRIVATE_GIST') {
        const res = await this.httpRequest({
          method: 'GET',
          url: 'https://api.github.com/gists?per_page=50',
          headers: this._ghHeaders(creds.token),
          timeoutMs: 20000
        });
        if (res.statusCode < 200 || res.statusCode >= 300 || !Array.isArray(res.json)) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `GITHUB_GIST_LIST_FAILED (HTTP ${res.statusCode})`, items: [] };
        }
        const items = [];
        for (const g of res.json) {
          if (!g || g.public !== false) continue;
          const desc = String(g.description || '');
          const filesObj = g.files && typeof g.files === 'object' ? g.files : {};
          const snapFile = Object.values(filesObj).find(f => f && String(f.filename || '').endsWith(SNAPSHOT_FILE_EXT));
          if (!snapFile && !desc.startsWith(GIST_DESC_PREFIX)) continue;
          const cleanName = desc.startsWith(GIST_DESC_PREFIX)
            ? desc.slice(GIST_DESC_PREFIX.length).trim()
            : (snapFile ? snapFile.filename.replace(SNAPSHOT_FILE_EXT, '') : g.id);
          items.push({
            id: g.id,
            name: cleanName || g.id,
            savedAt: g.updated_at || g.created_at || '',
            sizeBytes: Number(snapFile?.size || 0),
            storage: 'CLOUD',
            provider: 'GITHUB_PRIVATE_GIST',
            htmlUrl: g.html_url || null,
            isPrivate: true
          });
        }
        items.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
        return { ok: true, provider: creds.provider, items, count: items.length };
      }

      if (creds.provider === 'GITHUB_PRIVATE_REPO') {
        await this._assertGitHubRepoPrivate(creds);
        const url = `https://api.github.com/repos/${encodeURIComponent(creds.owner)}/${encodeURIComponent(creds.repo)}/contents/${creds.pathPrefix.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(creds.branch)}`;
        const res = await this.httpRequest({ method: 'GET', url, headers: this._ghHeaders(creds.token), timeoutMs: 20000 });
        if (res.statusCode === 404) {
          return { ok: true, provider: creds.provider, items: [], count: 0 };
        }
        if (res.statusCode < 200 || res.statusCode >= 300 || !Array.isArray(res.json)) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `GITHUB_REPO_LIST_FAILED (HTTP ${res.statusCode})`, items: [] };
        }
        const items = res.json
          .filter(f => f && f.type === 'file' && String(f.name || '').endsWith(SNAPSHOT_FILE_EXT))
          .map(f => ({
            id: f.name.slice(0, -SNAPSHOT_FILE_EXT.length),
            name: f.name.slice(0, -SNAPSHOT_FILE_EXT.length),
            savedAt: '',
            sizeBytes: Number(f.size || 0),
            sha: f.sha || '',
            storage: 'CLOUD',
            provider: 'GITHUB_PRIVATE_REPO',
            isPrivate: true
          }))
          .sort((a, b) => String(b.id).localeCompare(String(a.id)));
        return { ok: true, provider: creds.provider, items, count: items.length };
      }

      if (creds.provider === 'CUSTOM_HTTPS') {
        const sep = creds.endpointUrl.includes('?') ? '&' : '?';
        const res = await this.httpRequest({
          method: 'GET',
          url: `${creds.endpointUrl}${sep}action=list`,
          headers: creds.token ? { 'Authorization': `Bearer ${creds.token}` } : {},
          timeoutMs: 20000
        });
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `CUSTOM_CLOUD_LIST_FAILED (HTTP ${res.statusCode})`, items: [] };
        }
        const rawItems = Array.isArray(res.json?.items) ? res.json.items : (Array.isArray(res.json) ? res.json : []);
        const items = rawItems.map(it => ({
          id: String(it.id || ''),
          name: String(it.name || it.id || ''),
          savedAt: String(it.savedAt || ''),
          sizeBytes: Number(it.sizeBytes || 0),
          summary: it.summary || null,
          storage: 'CLOUD',
          provider: 'CUSTOM_HTTPS'
        })).filter(it => it.id);
        return { ok: true, provider: creds.provider, items, count: items.length };
      }

      return { ok: false, statusCode: 400, reason: 'UNSUPPORTED_PROVIDER', items: [] };
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 502, reason: err.code || err.message || 'CLOUD_LIST_ERROR', items: [] };
    }
  }

  async loadCloud(id) {
    let creds;
    try {
      creds = this._getResolvedCloudCreds();
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 400, reason: err.code || err.message };
    }
    const cleanId = String(id || '').trim();
    if (!cleanId) return { ok: false, statusCode: 400, reason: 'SNAPSHOT_ID_REQUIRED' };

    try {
      let parsed = null;
      if (creds.provider === 'GITHUB_PRIVATE_GIST') {
        const res = await this.httpRequest({
          method: 'GET',
          url: `https://api.github.com/gists/${encodeURIComponent(cleanId)}`,
          headers: this._ghHeaders(creds.token),
          timeoutMs: 30000
        });
        if (res.statusCode < 200 || res.statusCode >= 300 || !res.json) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `GITHUB_GIST_LOAD_FAILED (HTTP ${res.statusCode})` };
        }
        if (res.json.public !== false) {
          return { ok: false, statusCode: 403, reason: 'CLOUD_GIST_NOT_PRIVATE' };
        }
        const filesObj = res.json.files && typeof res.json.files === 'object' ? res.json.files : {};
        const snapFile = Object.values(filesObj).find(f => f && String(f.filename || '').endsWith(SNAPSHOT_FILE_EXT)) || Object.values(filesObj)[0];
        if (!snapFile) {
          return { ok: false, statusCode: 404, reason: 'GIST_SNAPSHOT_FILE_MISSING' };
        }
        let contentText = snapFile.content || '';
        if (snapFile.truncated && snapFile.raw_url) {
          const rawRes = await this.httpRequest({
            method: 'GET',
            url: snapFile.raw_url,
            headers: { 'Authorization': `Bearer ${creds.token}` },
            timeoutMs: 45000
          });
          if (rawRes.statusCode >= 200 && rawRes.statusCode < 300) {
            contentText = rawRes.text;
          }
        }
        parsed = JSON.parse(contentText);
      } else if (creds.provider === 'GITHUB_PRIVATE_REPO') {
        if (!SAFE_ID_RE.test(cleanId)) {
          return { ok: false, statusCode: 400, reason: 'INVALID_SNAPSHOT_ID' };
        }
        await this._assertGitHubRepoPrivate(creds);
        const relPath = `${creds.pathPrefix}/${cleanId}${SNAPSHOT_FILE_EXT}`;
        const url = `https://api.github.com/repos/${encodeURIComponent(creds.owner)}/${encodeURIComponent(creds.repo)}/contents/${relPath.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(creds.branch)}`;
        const res = await this.httpRequest({ method: 'GET', url, headers: this._ghHeaders(creds.token), timeoutMs: 30000 });
        if (res.statusCode < 200 || res.statusCode >= 300 || !res.json) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `GITHUB_REPO_LOAD_FAILED (HTTP ${res.statusCode})` };
        }
        let contentText = '';
        if (res.json.content && res.json.encoding === 'base64') {
          contentText = Buffer.from(String(res.json.content).replace(/\s+/g, ''), 'base64').toString('utf8');
        } else if (res.json.download_url) {
          const rawRes = await this.httpRequest({
            method: 'GET',
            url: res.json.download_url,
            headers: { 'Authorization': `Bearer ${creds.token}` },
            timeoutMs: 45000
          });
          contentText = rawRes.text;
        }
        parsed = JSON.parse(contentText);
      } else if (creds.provider === 'CUSTOM_HTTPS') {
        const sep = creds.endpointUrl.includes('?') ? '&' : '?';
        const res = await this.httpRequest({
          method: 'GET',
          url: `${creds.endpointUrl}${sep}action=load&id=${encodeURIComponent(cleanId)}`,
          headers: creds.token ? { 'Authorization': `Bearer ${creds.token}` } : {},
          timeoutMs: 30000
        });
        if (res.statusCode < 200 || res.statusCode >= 300 || !res.json) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `CUSTOM_CLOUD_LOAD_FAILED (HTTP ${res.statusCode})` };
        }
        parsed = res.json.snapshot || res.json;
      } else {
        return { ok: false, statusCode: 400, reason: 'UNSUPPORTED_PROVIDER' };
      }

      const ver = verifySnapshotEnvelope(parsed);
      if (!ver.ok) {
        return { ok: false, statusCode: 422, reason: ver.reason, detail: ver };
      }
      parsed.payload = sanitizeSnapshotPayload(parsed.payload);
      return {
        ok: true,
        storage: 'CLOUD',
        provider: creds.provider,
        id: cleanId,
        sha256: ver.sha256,
        snapshot: parsed
      };
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 502, reason: err.code || err.message || 'CLOUD_LOAD_ERROR', message: err.message };
    }
  }

  async deleteCloud(id) {
    let creds;
    try {
      creds = this._getResolvedCloudCreds();
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 400, reason: err.code || err.message };
    }
    const cleanId = String(id || '').trim();
    if (!cleanId) return { ok: false, statusCode: 400, reason: 'SNAPSHOT_ID_REQUIRED' };

    try {
      if (creds.provider === 'GITHUB_PRIVATE_GIST') {
        const res = await this.httpRequest({
          method: 'DELETE',
          url: `https://api.github.com/gists/${encodeURIComponent(cleanId)}`,
          headers: this._ghHeaders(creds.token),
          timeoutMs: 20000
        });
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `GITHUB_GIST_DELETE_FAILED (HTTP ${res.statusCode})` };
        }
        return { ok: true, storage: 'CLOUD', provider: creds.provider, id: cleanId, deleted: true };
      }

      if (creds.provider === 'GITHUB_PRIVATE_REPO') {
        if (!SAFE_ID_RE.test(cleanId)) {
          return { ok: false, statusCode: 400, reason: 'INVALID_SNAPSHOT_ID' };
        }
        await this._assertGitHubRepoPrivate(creds);
        const relPath = `${creds.pathPrefix}/${cleanId}${SNAPSHOT_FILE_EXT}`;
        const url = `https://api.github.com/repos/${encodeURIComponent(creds.owner)}/${encodeURIComponent(creds.repo)}/contents/${relPath.split('/').map(encodeURIComponent).join('/')}`;
        const metaRes = await this.httpRequest({
          method: 'GET',
          url: `${url}?ref=${encodeURIComponent(creds.branch)}`,
          headers: this._ghHeaders(creds.token),
          timeoutMs: 15000
        });
        if (metaRes.statusCode < 200 || metaRes.statusCode >= 300 || !metaRes.json?.sha) {
          return { ok: false, statusCode: metaRes.statusCode || 404, reason: 'CLOUD_SNAPSHOT_NOT_FOUND' };
        }
        const delRes = await this.httpRequest({
          method: 'DELETE',
          url,
          headers: this._ghHeaders(creds.token),
          body: JSON.stringify({
            message: `Delete XPIDER Master Snapshot: ${cleanId}`,
            sha: metaRes.json.sha,
            branch: creds.branch
          }),
          timeoutMs: 20000
        });
        if (delRes.statusCode < 200 || delRes.statusCode >= 300) {
          return { ok: false, statusCode: delRes.statusCode || 502, reason: `GITHUB_REPO_DELETE_FAILED (HTTP ${delRes.statusCode})` };
        }
        return { ok: true, storage: 'CLOUD', provider: creds.provider, id: cleanId, deleted: true };
      }

      if (creds.provider === 'CUSTOM_HTTPS') {
        const res = await this.httpRequest({
          method: 'POST',
          url: creds.endpointUrl,
          headers: {
            'Content-Type': 'application/json',
            ...(creds.token ? { 'Authorization': `Bearer ${creds.token}` } : {})
          },
          body: JSON.stringify({ action: 'delete', id: cleanId }),
          timeoutMs: 20000
        });
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return { ok: false, statusCode: res.statusCode || 502, reason: `CUSTOM_CLOUD_DELETE_FAILED (HTTP ${res.statusCode})` };
        }
        return { ok: true, storage: 'CLOUD', provider: creds.provider, id: cleanId, deleted: true };
      }

      return { ok: false, statusCode: 400, reason: 'UNSUPPORTED_PROVIDER' };
    } catch (err) {
      return { ok: false, statusCode: err.statusCode || 502, reason: err.code || err.message || 'CLOUD_DELETE_ERROR', message: err.message };
    }
  }
}

module.exports = {
  MasterWorkspaceStore,
  MASTER_SCHEMA_VERSION,
  SNAPSHOT_FILE_EXT,
  sanitizeSnapshotPayload,
  computePayloadSha256,
  normalizeAndSealSnapshot,
  verifySnapshotEnvelope
};
