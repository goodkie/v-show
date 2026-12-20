'use strict';
/**
 * XPIDER V7.1 Official GitHub Release Auto-Updater (Explicit Opt-In, Fail-Closed SHA-256 Verified).
 *
 * Security & Compliance Invariants:
 * - Strictly checks ONLY official GitHub Releases of `goodkie/v-show` over HTTPS.
 * - Strict host allowlist for API & download redirects (api.github.com, github.com,
 *   objects.githubusercontent.com, release-assets.githubusercontent.com).
 * - NEVER downloads or executes arbitrary URLs supplied by UI/client payloads.
 * - Requires BOTH matching `XPIDER_V7.1.0_SETUP_*.exe` AND `XPIDER_V7.1.0_*.sha256.txt` assets.
 * - Fail-closed SHA-256 verification before launching installer; deletes file on any mismatch.
 * - Preserves 100% of %LOCALAPPDATA%\XPIDER\Sidecar durable user data, keys, OAuth vault & suppressions.
 * - Zero automatic background checks on studio boot; triggered only on explicit operator click.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const GITHUB_OWNER = 'goodkie';
const GITHUB_REPO = 'v-show';
const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=15`;
const MAX_INSTALLER_BYTES = 120 * 1024 * 1024; // 120 MB safety ceiling
const MAX_REDIRECTS = 6;
const DEFAULT_DOWNLOAD_STALL_TIMEOUT_MS = 45000; // Abort only if 0 bytes arrive for 45s
const DEFAULT_DOWNLOAD_TOTAL_TIMEOUT_MS = 900000; // 15 min absolute ceiling for very slow links

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
]);

function isAllowedGithubHttpsUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (ALLOWED_DOWNLOAD_HOSTS.has(host)) return true;
    if (host.endsWith('.githubusercontent.com')) return true;
    return false;
  } catch (_) {
    return false;
  }
}

function readInstalledProvenance(appRoot) {
  const fallback = {
    app: 'XPIDER AutoForm Sender Pro',
    packageVersion: '7.1.0',
    rcLabel: '',
    manifestVersion: '',
    commitShort: '',
    commitFull: '',
    builtAtUtc: '',
    signingStatus: 'UNSIGNED',
    appRoot: appRoot || ''
  };
  if (!appRoot) return fallback;
  try {
    const provPath = path.join(appRoot, 'RELEASE_PROVENANCE.json');
    if (fs.existsSync(provPath)) {
      const parsed = JSON.parse(fs.readFileSync(provPath, 'utf8'));
      return {
        app: String(parsed.app || fallback.app),
        packageVersion: String(parsed.packageVersion || fallback.packageVersion),
        rcLabel: String(parsed.rcLabel || '').trim(),
        manifestVersion: String(parsed.manifestVersion || ''),
        commitShort: String(parsed.commitShort || '').trim().toLowerCase(),
        commitFull: String(parsed.commitFull || '').trim().toLowerCase(),
        builtAtUtc: String(parsed.builtAtUtc || ''),
        signingStatus: String(parsed.signingStatus || 'UNSIGNED'),
        appRoot
      };
    }
  } catch (_) {}
  // Fallback: infer short commit from portable folder name like XPIDER_V7.1.0_PORTABLE_e5bd306a
  const folderMatch = String(appRoot || '').match(/PORTABLE_([0-9a-f]{8})(?:[\\/]|$)/i);
  if (folderMatch) {
    fallback.commitShort = folderMatch[1].toLowerCase();
  }
  return fallback;
}

function parseSetupAssetCommit(name, tagName) {
  const m1 = String(name || '').match(/^XPIDER_V[0-9.]+_SETUP_([0-9a-f]{7,12})\.exe$/i);
  if (m1) return m1[1].toLowerCase().slice(0, 8);
  const m2 = String(tagName || '').match(/-([0-9a-f]{7,12})$/i);
  if (m2) return m2[1].toLowerCase().slice(0, 8);
  return '';
}

function parseExpectedSha256ForAsset(shaTxt, assetName) {
  const target = String(assetName || '').trim().toLowerCase();
  const lines = String(shaTxt || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (!m) continue;
    const hash = m[1].toLowerCase();
    const fname = path.basename(m[2].trim()).toLowerCase();
    if (fname === target) return hash;
  }
  return '';
}

async function fetchGithubChecked(urlStr, { fetchImpl = globalThis.fetch, headers = {}, accept = '*/*', timeoutMs = 12000 } = {}) {
  let currentUrl = String(urlStr || '');
  const reqTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 12000;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedGithubHttpsUrl(currentUrl)) {
      throw Object.assign(new Error(`DISALLOWED_UPDATE_HOST: ${currentUrl}`), { code: 'DISALLOWED_UPDATE_HOST' });
    }
    const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), reqTimeoutMs) : null;
    let resp;
    try {
      resp = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'XPIDER-AutoForm-Updater/7.1',
          Accept: accept,
          ...headers
        },
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
    } catch (err) {
      if (err && (err.name === 'AbortError' || /abort|timeout/i.test(String(err.message || '')))) {
        throw Object.assign(new Error(`GITHUB_FETCH_TIMEOUT (${reqTimeoutMs}ms)`), { code: 'GITHUB_FETCH_TIMEOUT' });
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('location') : null;
      if (!loc) throw Object.assign(new Error('REDIRECT_WITHOUT_LOCATION'), { code: 'REDIRECT_WITHOUT_LOCATION' });
      currentUrl = new URL(loc, currentUrl).href;
      continue;
    }
    return resp;
  }
  throw Object.assign(new Error('TOO_MANY_REDIRECTS'), { code: 'TOO_MANY_REDIRECTS' });
}

function selectReleaseFromList(releases, requestedTagName = '', includePrereleases = true) {
  const list = Array.isArray(releases) ? releases : [];
  const candidates = [];
  for (const rel of list) {
    if (!rel || rel.draft === true) continue;
    if (!includePrereleases && rel.prerelease === true) continue;
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const setupAsset = assets.find(a => a && /^XPIDER_V[0-9.]+_SETUP_[0-9a-f]{7,12}\.exe$/i.test(String(a.name || '')));
    if (!setupAsset) continue;
    const commitShort = parseSetupAssetCommit(setupAsset.name, rel.tag_name);
    const shaAsset = assets.find(a => a && /^XPIDER_V[0-9.]+_[0-9a-f]{7,12}\.sha256\.txt$/i.test(String(a.name || ''))) || null;
    candidates.push({
      tagName: String(rel.tag_name || ''),
      title: String(rel.name || rel.tag_name || ''),
      publishedAt: String(rel.published_at || rel.created_at || ''),
      prerelease: Boolean(rel.prerelease),
      commitShort,
      htmlUrl: String(rel.html_url || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tag/${encodeURIComponent(String(rel.tag_name || ''))}`),
      notesPreview: String(rel.body || '').replace(/\r\n/g, '\n').trim().slice(0, 900),
      setupAsset: {
        name: String(setupAsset.name),
        size: Number(setupAsset.size || 0),
        downloadUrl: String(setupAsset.browser_download_url || '')
      },
      shaAsset: shaAsset ? {
        name: String(shaAsset.name),
        size: Number(shaAsset.size || 0),
        downloadUrl: String(shaAsset.browser_download_url || '')
      } : null
    });
  }
  if (requestedTagName) {
    const cleanReq = String(requestedTagName).trim();
    return candidates.find(c => c.tagName === cleanReq) || null;
  }
  return candidates[0] || null;
}

async function readResponseToBufferWithProgress(resp, {
  expectedTotalBytes = 0,
  maxBytes = MAX_INSTALLER_BYTES,
  stallTimeoutMs = DEFAULT_DOWNLOAD_STALL_TIMEOUT_MS,
  totalTimeoutMs = DEFAULT_DOWNLOAD_TOTAL_TIMEOUT_MS,
  onProgress = null
} = {}) {
  const hdrLen = resp && resp.headers && typeof resp.headers.get === 'function'
    ? Number(resp.headers.get('content-length') || 0)
    : 0;
  const totalBytes = (Number.isFinite(hdrLen) && hdrLen > 0)
    ? hdrLen
    : (Number.isFinite(Number(expectedTotalBytes)) && Number(expectedTotalBytes) > 0 ? Number(expectedTotalBytes) : 0);

  if (resp && resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks = [];
    let downloadedBytes = 0;
    const startedAt = Date.now();
    let lastEmitAt = 0;
    const effStallMs = Math.max(200, Number(stallTimeoutMs) || DEFAULT_DOWNLOAD_STALL_TIMEOUT_MS);
    const effTotalMs = Math.max(effStallMs, Number(totalTimeoutMs) || DEFAULT_DOWNLOAD_TOTAL_TIMEOUT_MS);

    try {
      while (true) {
        const elapsedTotal = Date.now() - startedAt;
        const remainingTotal = effTotalMs - elapsedTotal;
        if (remainingTotal <= 0) {
          try { await reader.cancel('DOWNLOAD_TOTAL_TIMEOUT'); } catch (_) {}
          throw Object.assign(new Error(`DOWNLOAD_TOTAL_TIMEOUT (${effTotalMs}ms)`), { code: 'DOWNLOAD_TOTAL_TIMEOUT' });
        }
        const readBudget = Math.min(effStallMs, remainingTotal);
        let stallTimer = null;
        const readRes = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            stallTimer = setTimeout(() => {
              reject(Object.assign(new Error(`DOWNLOAD_STALL_TIMEOUT (${effStallMs}ms)`), { code: 'DOWNLOAD_STALL_TIMEOUT' }));
            }, readBudget);
          })
        ]).finally(() => {
          if (stallTimer) clearTimeout(stallTimer);
        });

        if (!readRes || readRes.done) break;
        const val = readRes.value;
        if (val && val.byteLength > 0) {
          const chunkBuf = Buffer.isBuffer(val) ? val : Buffer.from(val.buffer, val.byteOffset, val.byteLength);
          downloadedBytes += chunkBuf.length;
          if (downloadedBytes > maxBytes) {
            try { await reader.cancel('INSTALLER_SIZE_OUT_OF_RANGE'); } catch (_) {}
            throw Object.assign(new Error(`INSTALLER_SIZE_OUT_OF_RANGE (${downloadedBytes} > ${maxBytes})`), { code: 'INSTALLER_SIZE_OUT_OF_RANGE' });
          }
          chunks.push(chunkBuf);
          const now = Date.now();
          if (typeof onProgress === 'function' && (now - lastEmitAt >= 200 || (totalBytes > 0 && downloadedBytes >= totalBytes))) {
            lastEmitAt = now;
            const sec = Math.max(0.05, (now - startedAt) / 1000);
            const speedKBps = Math.round((downloadedBytes / 1024) / sec);
            const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
            try { onProgress({ downloadedBytes, totalBytes, percent, speedKBps }); } catch (_) {}
          }
        }
      }
    } catch (err) {
      try { await reader.cancel(err && err.code ? err.code : 'DOWNLOAD_ERROR'); } catch (_) {}
      throw err;
    }

    const buf = Buffer.concat(chunks, downloadedBytes);
    if (typeof onProgress === 'function') {
      const sec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      const speedKBps = Math.round((buf.length / 1024) / sec);
      try { onProgress({ downloadedBytes: buf.length, totalBytes: totalBytes || buf.length, percent: 100, speedKBps }); } catch (_) {}
    }
    return buf;
  }

  // Fallback for test mocks or responses without ReadableStream body
  const ab = await resp.arrayBuffer();
  const buf = Buffer.from(ab);
  if (typeof onProgress === 'function') {
    try { onProgress({ downloadedBytes: buf.length, totalBytes: totalBytes || buf.length, percent: 100, speedKBps: 0 }); } catch (_) {}
  }
  return buf;
}

class XpiderAppUpdater {
  constructor(options = {}) {
    this.appRoot = options.appRoot || path.resolve(__dirname, '..');
    this.stateDir = options.stateDir || path.join(process.env.LOCALAPPDATA || this.appRoot, 'XPIDER', 'Sidecar');
    this.trustedTestMode = Boolean(options.trustedTestMode);
    this.fetchImpl = (this.trustedTestMode && typeof options.fetchImpl === 'function')
      ? options.fetchImpl
      : globalThis.fetch;
    this.spawnImpl = (this.trustedTestMode && typeof options.spawnImpl === 'function')
      ? options.spawnImpl
      : spawn;
    this._installInFlight = false;
    this._installJob = null;
  }

  _updateInstallJob(patch) {
    if (!this._installJob) return null;
    this._installJob = {
      ...this._installJob,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    return this._installJob;
  }

  getInstallJobStatus() {
    if (!this._installJob) {
      return {
        ok: true,
        statusCode: 200,
        inProgress: false,
        phase: 'IDLE',
        status: 'IDLE',
        job: null
      };
    }
    const snap = { ...this._installJob };
    return {
      ok: snap.inProgress ? true : Boolean(snap.ok),
      statusCode: 200,
      inProgress: Boolean(snap.inProgress),
      ...snap,
      job: snap
    };
  }

  startInstallJob({
    confirmInstall = false,
    tagName = '',
    launchSilent = true,
    dryRun = false,
    fetchImpl = null,
    spawnImpl = null,
    stallTimeoutMs = null,
    totalTimeoutMs = null
  } = {}) {
    if (confirmInstall !== true) {
      return {
        ok: false,
        statusCode: 400,
        reason: 'UPDATE_CONFIRMATION_REQUIRED',
        message: '최신 버전 다운로드 및 설치를 실행하려면 확인(confirmInstall=true)이 필요합니다.'
      };
    }
    if (this._installInFlight && this._installJob) {
      const snap = { ...this._installJob };
      return {
        ok: true,
        statusCode: 202,
        asyncJob: true,
        status: 'INSTALL_JOB_IN_PROGRESS',
        jobId: snap.jobId,
        job: snap,
        message: snap.message || '업데이트 다운로드/설치가 이미 진행 중입니다.'
      };
    }

    const jobId = `upd_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const nowIso = new Date().toISOString();
    this._installJob = {
      jobId,
      inProgress: true,
      ok: true,
      phase: 'STARTING',
      status: 'INSTALL_JOB_STARTED',
      tagName: String(tagName || '').trim(),
      assetName: '',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      speedKBps: 0,
      cachedReuse: false,
      verifiedSha256: '',
      installDir: '',
      extensionDir: '',
      reason: null,
      message: '백그라운드 업데이트 다운로드를 시작합니다...',
      startedAt: nowIso,
      updatedAt: nowIso,
      finishedAt: null
    };

    // Kick off async download/verify/install in background — HTTP 202 returns immediately (< 50ms) so zero SIDECAR_TIMEOUT!
    Promise.resolve().then(() => this.downloadAndInstallUpdate({
      confirmInstall: true,
      tagName,
      launchSilent,
      dryRun,
      fetchImpl,
      spawnImpl,
      stallTimeoutMs,
      totalTimeoutMs,
      _existingJobId: jobId
    })).catch((err) => {
      this._updateInstallJob({
        inProgress: false,
        ok: false,
        phase: 'FAILED',
        status: 'FAILED',
        reason: (err && err.code) || 'UPDATE_INSTALL_EXCEPTION',
        message: `업데이트 다운로드/설치 중 예외가 발생했습니다: ${(err && err.message) || 'UNKNOWN_ERROR'}`,
        finishedAt: new Date().toISOString()
      });
    });

    const snap = { ...this._installJob };
    return {
      ok: true,
      statusCode: 202,
      asyncJob: true,
      status: 'INSTALL_JOB_STARTED',
      jobId,
      job: snap,
      message: snap.message
    };
  }

  getCurrentVersionInfo() {
    return readInstalledProvenance(this.appRoot);
  }

  async checkForUpdates({ includePrereleases = true, fetchImpl = null, timeoutMs = 10000 } = {}) {
    const doFetch = (this.trustedTestMode && typeof fetchImpl === 'function') ? fetchImpl : this.fetchImpl;
    const current = this.getCurrentVersionInfo();
    try {
      const resp = await fetchGithubChecked(GITHUB_RELEASES_API, {
        fetchImpl: doFetch,
        accept: 'application/vnd.github+json',
        timeoutMs
      });
      if (!resp.ok) {
        return {
          ok: false,
          statusCode: 502,
          reason: `GITHUB_API_HTTP_${resp.status}`,
          message: `GitHub 릴리스 조회 실패 (HTTP ${resp.status}). 잠시 후 다시 시도해 주세요.`,
          current
        };
      }
      const releases = await resp.json();
      const latest = selectReleaseFromList(releases, '', includePrereleases !== false);
      if (!latest) {
        return {
          ok: false,
          statusCode: 404,
          reason: 'NO_WINDOWS_SETUP_RELEASE_FOUND',
          message: 'GitHub에서 Windows 통합 설치기(XPIDER_V7.1.0_SETUP_*.exe)가 포함된 릴리스를 찾지 못했습니다.',
          current
        };
      }
      const alreadyUpToDate = Boolean(current.commitShort && latest.commitShort && current.commitShort === latest.commitShort);
      const updateAvailable = !alreadyUpToDate;
      return {
        ok: true,
        statusCode: 200,
        repo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
        current,
        latest,
        updateAvailable,
        alreadyUpToDate,
        checkedAt: new Date().toISOString()
      };
    } catch (err) {
      return {
        ok: false,
        statusCode: 502,
        reason: err?.code || 'GITHUB_UPDATE_CHECK_FAILED',
        message: `GitHub 업데이트 확인 중 오류가 발생했습니다: ${err?.message || 'NETWORK_ERROR'}`,
        current
      };
    }
  }

  resolveInstallTargetDir() {
    // Prefer INSTALL_RECEIPT.json if present; else standard %LOCALAPPDATA%\XPIDER\App
    try {
      const rcptPath = path.join(this.appRoot, 'INSTALL_RECEIPT.json');
      if (fs.existsSync(rcptPath)) {
        const parsed = JSON.parse(fs.readFileSync(rcptPath, 'utf8'));
        if (parsed && typeof parsed.installDir === 'string' && parsed.installDir.trim()) {
          return path.resolve(parsed.installDir.trim());
        }
      }
    } catch (_) {}
    if (process.env.LOCALAPPDATA) {
      return path.join(process.env.LOCALAPPDATA, 'XPIDER', 'App');
    }
    return this.appRoot;
  }

  async downloadAndInstallUpdate({
    confirmInstall = false,
    tagName = '',
    launchSilent = true,
    dryRun = false,
    fetchImpl = null,
    spawnImpl = null,
    stallTimeoutMs = null,
    totalTimeoutMs = null,
    _existingJobId = null
  } = {}) {
    if (confirmInstall !== true) {
      return {
        ok: false,
        statusCode: 400,
        reason: 'UPDATE_CONFIRMATION_REQUIRED',
        message: '최신 버전 다운로드 및 설치를 실행하려면 확인(confirmInstall=true)이 필요합니다.'
      };
    }
    if (this._installInFlight) {
      return {
        ok: false,
        statusCode: 409,
        reason: 'UPDATE_ALREADY_IN_PROGRESS',
        message: '이미 업데이트 다운로드/설치가 진행 중입니다.'
      };
    }
    this._installInFlight = true;
    const doFetch = (this.trustedTestMode && typeof fetchImpl === 'function') ? fetchImpl : this.fetchImpl;
    const doSpawn = (this.trustedTestMode && typeof spawnImpl === 'function') ? spawnImpl : this.spawnImpl;
    let downloadedPath = '';
    let shouldDeleteOnError = false;

    const nowIso = new Date().toISOString();
    if (!_existingJobId || !this._installJob || this._installJob.jobId !== _existingJobId) {
      this._installJob = {
        jobId: _existingJobId || `upd_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        inProgress: true,
        ok: true,
        phase: 'FETCH_RELEASE',
        status: 'IN_PROGRESS',
        tagName: String(tagName || '').trim(),
        assetName: '',
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        speedKBps: 0,
        cachedReuse: false,
        verifiedSha256: '',
        installDir: '',
        extensionDir: '',
        reason: null,
        message: 'GitHub 공식 릴리스 정보를 조회하는 중...',
        startedAt: nowIso,
        updatedAt: nowIso,
        finishedAt: null
      };
    } else {
      this._updateInstallJob({
        inProgress: true,
        phase: 'FETCH_RELEASE',
        status: 'IN_PROGRESS',
        message: 'GitHub 공식 릴리스 정보를 조회하는 중...'
      });
    }

    const failAndRecord = (statusCode, reason, message, extra = {}) => {
      const out = { ok: false, statusCode, reason, message, ...extra };
      this._updateInstallJob({
        inProgress: false,
        ok: false,
        phase: 'FAILED',
        status: 'FAILED',
        reason,
        message,
        finishedAt: new Date().toISOString()
      });
      return out;
    };

    try {
      const listResp = await fetchGithubChecked(GITHUB_RELEASES_API, {
        fetchImpl: doFetch,
        accept: 'application/vnd.github+json',
        timeoutMs: 18000
      });
      if (!listResp.ok) {
        return failAndRecord(502, `GITHUB_API_HTTP_${listResp.status}`, `GitHub 릴리스 목록 조회 실패 (HTTP ${listResp.status}).`);
      }
      const releases = await listResp.json();
      const targetRel = selectReleaseFromList(releases, tagName, true);
      if (!targetRel) {
        return failAndRecord(404, 'TARGET_RELEASE_NOT_FOUND', '요청한 GitHub 릴리스 또는 Windows 설치기 자산을 찾지 못했습니다.');
      }
      if (!targetRel.shaAsset || !targetRel.shaAsset.downloadUrl) {
        return failAndRecord(400, 'MISSING_SHA256_CHECKSUM_ASSET', '보안 검증용 .sha256.txt 체크섬 파일이 없는 릴리스는 자동 설치가 차단됩니다 (Fail-Closed).');
      }
      if (!isAllowedGithubHttpsUrl(targetRel.setupAsset.downloadUrl) || !isAllowedGithubHttpsUrl(targetRel.shaAsset.downloadUrl)) {
        return failAndRecord(400, 'DISALLOWED_ASSET_URL', '공식 GitHub HTTPS 자산 URL이 아니므로 설치를 차단했습니다.');
      }

      const safeFileName = path.basename(targetRel.setupAsset.name).replace(/[^A-Za-z0-9._-]/g, '_');
      const expectedTotalBytes = Number(targetRel.setupAsset.size || 0);
      this._updateInstallJob({
        phase: 'VERIFY_CHECKSUM',
        tagName: targetRel.tagName,
        assetName: safeFileName,
        totalBytes: expectedTotalBytes,
        message: `${targetRel.tagName} 공식 SHA-256 체크섬 파일 확인 중...`
      });

      // 1. Download & parse official SHA-256 manifest
      const shaResp = await fetchGithubChecked(targetRel.shaAsset.downloadUrl, { fetchImpl: doFetch, timeoutMs: 20000 });
      if (!shaResp.ok) {
        return failAndRecord(502, `SHA256_DOWNLOAD_HTTP_${shaResp.status}`, `체크섬 파일 다운로드 실패 (HTTP ${shaResp.status}).`);
      }
      const shaText = await shaResp.text();
      const expectedSha256 = parseExpectedSha256ForAsset(shaText, targetRel.setupAsset.name);
      if (!expectedSha256) {
        return failAndRecord(400, 'SHA256_ENTRY_NOT_FOUND', `체크섬 파일에서 ${targetRel.setupAsset.name}의 SHA-256 항목을 찾을 수 없어 설치를 차단했습니다.`);
      }

      const updatesDir = path.join(this.stateDir, 'updates');
      fs.mkdirSync(updatesDir, { recursive: true });
      downloadedPath = path.join(updatesDir, safeFileName);

      // 2. Reuse verified cached EXE if already downloaded with matching SHA-256!
      let buf = null;
      let actualSha256 = '';
      let cachedReuse = false;
      if (fs.existsSync(downloadedPath)) {
        try {
          const st = fs.statSync(downloadedPath);
          if (st.isFile() && st.size > 0 && st.size <= MAX_INSTALLER_BYTES) {
            const existingBuf = fs.readFileSync(downloadedPath);
            const existingSha = crypto.createHash('sha256').update(existingBuf).digest('hex').toLowerCase();
            if (existingSha === expectedSha256) {
              buf = existingBuf;
              actualSha256 = existingSha;
              cachedReuse = true;
              this._updateInstallJob({
                phase: 'VERIFYING_SHA256',
                downloadedBytes: buf.length,
                totalBytes: buf.length,
                percent: 100,
                cachedReuse: true,
                message: `✅ 기존 다운로드 파일(${safeFileName}) SHA-256 일치 확인 — 즉시 설치 진행 중...`
              });
            }
          }
        } catch (_) {}
      }

      // 3. Stream installer binary with per-chunk stall watchdog (no fixed 90s ceiling!) and compute SHA-256
      if (!buf) {
        this._updateInstallJob({
          phase: 'DOWNLOADING',
          downloadedBytes: 0,
          totalBytes: expectedTotalBytes,
          percent: 0,
          speedKBps: 0,
          message: `${safeFileName} 다운로드 시작...`
        });

        const binResp = await fetchGithubChecked(targetRel.setupAsset.downloadUrl, { fetchImpl: doFetch, timeoutMs: 30000 });
        if (!binResp.ok) {
          return failAndRecord(502, `INSTALLER_DOWNLOAD_HTTP_${binResp.status}`, `설치기 다운로드 실패 (HTTP ${binResp.status}).`);
        }

        buf = await readResponseToBufferWithProgress(binResp, {
          expectedTotalBytes,
          maxBytes: MAX_INSTALLER_BYTES,
          stallTimeoutMs: stallTimeoutMs || DEFAULT_DOWNLOAD_STALL_TIMEOUT_MS,
          totalTimeoutMs: totalTimeoutMs || DEFAULT_DOWNLOAD_TOTAL_TIMEOUT_MS,
          onProgress: ({ downloadedBytes, totalBytes, percent, speedKBps }) => {
            const dlMb = (downloadedBytes / (1024 * 1024)).toFixed(1);
            const totMb = totalBytes > 0 ? (totalBytes / (1024 * 1024)).toFixed(1) : '?';
            const spdTxt = speedKBps > 0 ? ` · ${speedKBps} KB/s` : '';
            this._updateInstallJob({
              phase: 'DOWNLOADING',
              downloadedBytes,
              totalBytes: totalBytes || expectedTotalBytes,
              percent,
              speedKBps,
              message: `${safeFileName} 다운로드 중... ${percent}% (${dlMb} / ${totMb} MB${spdTxt})`
            });
          }
        });

        if (buf.length === 0 || buf.length > MAX_INSTALLER_BYTES) {
          return failAndRecord(400, 'INSTALLER_SIZE_OUT_OF_RANGE', `다운로드된 설치기 크기(${buf.length} bytes)가 안전 범위를 벗어났습니다.`);
        }

        this._updateInstallJob({
          phase: 'VERIFYING_SHA256',
          downloadedBytes: buf.length,
          totalBytes: buf.length,
          percent: 100,
          message: `${safeFileName} SHA-256 무결성 검증 중...`
        });

        actualSha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
        if (actualSha256 !== expectedSha256) {
          return failAndRecord(
            400,
            'UPDATE_SHA256_MISMATCH',
            `SHA-256 무결성 검증 실패! 기대값(${expectedSha256.slice(0, 12)}...) != 실제값(${actualSha256.slice(0, 12)}...) — 안전을 위해 설치를 중단했습니다.`,
            { expectedSha256, actualSha256 }
          );
        }

        shouldDeleteOnError = true;
        fs.writeFileSync(downloadedPath, buf);
        shouldDeleteOnError = false;
      }

      const installDir = this.resolveInstallTargetDir();
      if (dryRun === true) {
        const dryOut = {
          ok: true,
          statusCode: 200,
          dryRun: true,
          status: 'VERIFIED_DRY_RUN',
          tagName: targetRel.tagName,
          commitShort: targetRel.commitShort,
          assetName: safeFileName,
          bytes: buf.length,
          verifiedSha256: actualSha256,
          cachedReuse,
          downloadedPath,
          installDir,
          stateDir: this.stateDir,
          dataPreserved: true
        };
        this._updateInstallJob({
          inProgress: false,
          ok: true,
          phase: 'VERIFIED_DRY_RUN',
          status: 'VERIFIED_DRY_RUN',
          verifiedSha256: actualSha256,
          cachedReuse,
          installDir,
          message: `✅ ${targetRel.tagName} (${safeFileName}) SHA-256 검증 완료 (Dry Run).`,
          finishedAt: new Date().toISOString()
        });
        return dryOut;
      }

      this._updateInstallJob({
        phase: 'LAUNCHING_INSTALLER',
        verifiedSha256: actualSha256,
        installDir,
        message: `✅ SHA-256 무결성 검증 통과 — 5종 스위트 설치기를 실행하는 중...`
      });

      const args = launchSilent
        ? ['--silent', '--skip-browser', '--delay-ms', '2500', '--restart-sidecar', '--install-dir', installDir, '--state-dir', this.stateDir]
        : ['--install-dir', installDir, '--state-dir', this.stateDir];

      const child = doSpawn(downloadedPath, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: Boolean(launchSilent)
      });
      if (child && typeof child.unref === 'function') child.unref();

      const okMsg = `✅ ${targetRel.tagName} (${safeFileName}) SHA-256 무결성 검증 완료 후 설치를 시작했습니다! 기존 API 키·OAuth·계정·설정은 100% 유지됩니다. 약 5초 후 chrome://extensions에서 XPIDER 새로고침(🔄)을 눌러 최신 버전을 적용하세요.`;
      const extDir = path.join(installDir, 'extension');
      this._updateInstallJob({
        inProgress: false,
        ok: true,
        phase: 'INSTALLER_LAUNCHED',
        status: 'INSTALLER_LAUNCHED',
        tagName: targetRel.tagName,
        commitShort: targetRel.commitShort,
        assetName: safeFileName,
        bytes: buf.length,
        verifiedSha256: actualSha256,
        cachedReuse,
        installDir,
        extensionDir: extDir,
        message: okMsg,
        finishedAt: new Date().toISOString()
      });

      return {
        ok: true,
        statusCode: 200,
        status: 'INSTALLER_LAUNCHED',
        tagName: targetRel.tagName,
        commitShort: targetRel.commitShort,
        assetName: safeFileName,
        bytes: buf.length,
        verifiedSha256: actualSha256,
        cachedReuse,
        downloadedPath,
        installDir,
        stateDir: this.stateDir,
        extensionDir: extDir,
        dataPreserved: true,
        message: okMsg
      };
    } catch (err) {
      if (shouldDeleteOnError && downloadedPath && fs.existsSync(downloadedPath)) {
        try { fs.unlinkSync(downloadedPath); } catch (_) {}
      }
      return failAndRecord(
        502,
        err?.code || 'UPDATE_INSTALL_FAILED',
        `업데이트 다운로드/설치 중 오류가 발생했습니다: ${err?.message || 'UNKNOWN_ERROR'}`
      );
    } finally {
      this._installInFlight = false;
    }
  }
}

module.exports = {
  XpiderAppUpdater,
  GITHUB_OWNER,
  GITHUB_REPO,
  isAllowedGithubHttpsUrl,
  readInstalledProvenance,
  parseSetupAssetCommit,
  parseExpectedSha256ForAsset,
  selectReleaseFromList
};
