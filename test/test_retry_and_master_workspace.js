'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const root = path.resolve(__dirname, '..');
const { HistoryStore } = require(path.join(root, 'extension', 'modules', 'history-store.js'));
const {
  MasterWorkspaceStore,
  MASTER_SCHEMA_VERSION,
  SNAPSHOT_FILE_EXT,
  sanitizeSnapshotPayload,
  computePayloadSha256
} = require(path.join(root, 'companion', 'master-workspace-store.js'));
const { EmailTestSidecar } = require(path.join(root, 'companion', 'email-test-sidecar.js'));
const { packPersonalSeed, applyPersonalSeed } = require(path.join(root, 'companion', 'xpider-personal-migration.js'));

function makeMemoryChromeStorage() {
  const store = {};
  return {
    get(keys, cb) {
      const out = {};
      if (Array.isArray(keys)) {
        for (const k of keys) if (store[k] !== undefined) out[k] = store[k];
      } else if (typeof keys === 'string') {
        if (store[keys] !== undefined) out[keys] = store[keys];
      } else {
        Object.assign(out, store);
      }
      if (cb) cb(out);
      return Promise.resolve(out);
    },
    set(obj, cb) {
      Object.assign(store, obj);
      if (cb) cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k];
      if (cb) cb();
      return Promise.resolve();
    }
  };
}

function makeTestCryptoBox(tag = 'boxA') {
  return {
    encrypt(plain) {
      return `testbox:${tag}:${Buffer.from(String(plain), 'utf8').toString('base64')}`;
    },
    decrypt(cipher) {
      const prefix = `testbox:${tag}:`;
      if (!String(cipher).startsWith(prefix)) throw new Error('WRONG_CRYPTO_BOX');
      return Buffer.from(String(cipher).slice(prefix.length), 'base64').toString('utf8');
    }
  };
}

function httpJson({ port, method = 'GET', reqPath, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: {
        'Origin': 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) {}
        resolve({ statusCode: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

(async () => {
  let passed = 0;
  const runTest = async (label, fn) => {
    await fn();
    passed++;
    console.log(`PASS [${passed}] ${label}`);
  };

  // ------------------------------------------------------------------
  // 1. Retry Excluding Success (HistoryStore)
  // ------------------------------------------------------------------
  await runTest('HistoryStore buildRetryQueueExcludingSuccess excludes ONLY CONFIRMED_SUCCESS (exact + same-site) and retries all non-success buckets', async () => {
    const storage = makeMemoryChromeStorage();
    const hs = new HistoryStore(storage);
    await hs.load();
    const run1 = 'normal_run_round1';
    hs.activeCampaignRunId = run1;

    await hs.ingestImportRows([
      'https://ok-site.com/contact',
      'https://fail-site.com/contact',
      'https://slow-site.com/contact',
      'https://unknown-site.com/contact',
      'https://skip-site.com/contact',
      'https://pending-site.com/'
    ], run1);

    const a1 = await hs.recordAttempt('https://ok-site.com/contact', { campaignRunId: run1 });
    await hs.settleCanonicalAttempt(a1.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: run1 });

    const a2 = await hs.recordAttempt('https://fail-site.com/contact', { campaignRunId: run1 });
    await hs.settleCanonicalAttempt(a2.attemptId, 'FAILURE', 'NO_ACCESSIBLE_INQUIRY_FORM', {}, { campaignRunId: run1 });

    const a3 = await hs.recordAttempt('https://slow-site.com/contact', { campaignRunId: run1 });
    await hs.settleCanonicalAttempt(a3.attemptId, 'TIMEOUT_LOCAL', 'TIMEOUT_LOCAL', {}, { campaignRunId: run1 });

    const a4 = await hs.recordAttempt('https://unknown-site.com/contact', { campaignRunId: run1 });
    await hs.settleCanonicalAttempt(a4.attemptId, 'DELIVERY_UNKNOWN', 'DELIVERY_UNKNOWN', {}, { campaignRunId: run1 });

    const a5 = await hs.recordAttempt('https://skip-site.com/contact', { campaignRunId: run1 });
    await hs.settleCanonicalAttempt(a5.attemptId, 'SKIPPED', 'MANUAL_OPERATOR_SKIP', {}, { campaignRunId: run1 });

    // Legacy checkDuplicateOrSuppressed still blocks DELIVERY_UNKNOWN and FAILURE when skipPreviouslyAttempted=true
    assert.equal(hs.checkDuplicateOrSuppressed('https://unknown-site.com/contact').blocked, true);
    assert.equal(hs.checkDuplicateOrSuppressed('https://fail-site.com/contact').blocked, true);

    // retryExcludingSuccess=true blocks ONLY CONFIRMED_SUCCESS (exact AND same-site host)
    assert.equal(hs.checkDuplicateOrSuppressed('https://ok-site.com/contact', { retryExcludingSuccess: true }).blocked, true);
    assert.equal(hs.checkDuplicateOrSuppressed('https://ok-site.com/about-us', { retryExcludingSuccess: true }).blocked, true);
    assert.equal(hs.checkDuplicateOrSuppressed('https://fail-site.com/contact', { retryExcludingSuccess: true }).blocked, false);
    assert.equal(hs.checkDuplicateOrSuppressed('https://slow-site.com/contact', { retryExcludingSuccess: true }).blocked, false);
    assert.equal(hs.checkDuplicateOrSuppressed('https://unknown-site.com/contact', { retryExcludingSuccess: true }).blocked, false);
    assert.equal(hs.checkDuplicateOrSuppressed('https://skip-site.com/contact', { retryExcludingSuccess: true }).blocked, false);
    assert.equal(hs.checkDuplicateOrSuppressed('https://pending-site.com/', { retryExcludingSuccess: true }).blocked, false);

    // Build retry queue passing a same-site duplicate of the succeeded URL in extraUrls
    const preview = hs.buildRetryQueueExcludingSuccess(['https://ok-site.com/other-page', 'https://extra-new.com/'], {
      campaignRunId: run1
    });
    assert.equal(preview.scope, 'currentRun');
    assert.equal(preview.excludedSuccessCount >= 1, true);
    assert.equal(preview.breakdown.failure, 1);
    assert.equal(preview.breakdown.timeout, 1);
    assert.equal(preview.breakdown.unknown, 1);
    assert.equal(preview.breakdown.skipped, 1);
    assert.equal(preview.breakdown.remaining, 2); // pending-site.com + extra-new.com
    assert.equal(preview.retryCount, 6);
    assert.equal(preview.retryUrls.some(u => u.includes('ok-site.com')), false, 'Succeeded site must NEVER appear in retryUrls');
    assert.equal(preview.retryUrls.some(u => u.includes('fail-site.com')), true);
    assert.equal(preview.retryUrls.some(u => u.includes('slow-site.com')), true);
    assert.equal(preview.retryUrls.some(u => u.includes('unknown-site.com')), true);
    assert.equal(preview.retryUrls.some(u => u.includes('skip-site.com')), true);

    // Bucket filtering
    const failTimeoutOnly = hs.buildRetryQueueExcludingSuccess([], {
      campaignRunId: run1,
      includeBuckets: { failure: true, timeout: true, unknown: false, skipped: false, remaining: false }
    });
    assert.equal(failTimeoutOnly.retryCount, 2);

    // Round 2 succeeds on fail-site.com -> Round 3 excludes BOTH ok-site.com AND fail-site.com
    const run2 = 'retry_run_round2';
    hs.activeCampaignRunId = run2;
    const r2a1 = await hs.recordAttempt('https://fail-site.com/contact', { campaignRunId: run2 });
    await hs.settleCanonicalAttempt(r2a1.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: run2 });
    const r2a2 = await hs.recordAttempt('https://slow-site.com/contact', { campaignRunId: run2 });
    await hs.settleCanonicalAttempt(r2a2.attemptId, 'FAILURE', 'SUBMIT_FAILED', {}, { campaignRunId: run2 });

    const round3Preview = hs.buildRetryQueueExcludingSuccess(['https://ok-site.com/contact', 'https://fail-site.com/contact'], {
      campaignRunId: run2
    });
    assert.equal(round3Preview.retryUrls.some(u => u.includes('ok-site.com')), false);
    assert.equal(round3Preview.retryUrls.some(u => u.includes('fail-site.com')), false);
    assert.equal(round3Preview.retryUrls.some(u => u.includes('slow-site.com')), true);
  });

  // ------------------------------------------------------------------
  // 2. MasterWorkspaceStore Local Vault + Secret Stripping + SHA-256 Tamper Guard
  // ------------------------------------------------------------------
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider-master-test-'));
  try {
    await runTest('MasterWorkspaceStore Local Vault saves, strips ALL secrets, verifies SHA-256, rejects tamper & path traversal', async () => {
      const store = new MasterWorkspaceStore({
        stateDir: tmpDir,
        trustedTestMode: true,
        cryptoBox: makeTestCryptoBox('local1')
      });

      const poisonedSnapshot = {
        schemaVersion: MASTER_SCHEMA_VERSION,
        name: 'Sprint Campaign Backup',
        appVersion: '7.1.0-rc49',
        payload: {
          campaign: {
            xpider_queue: ['https://alpha.example.com', 'https://beta.example.com'],
            xpider_campaign_mode: 'SEMI_AUTO',
            xpider_saved_lists: [{ name: 'List A', urls: ['https://alpha.example.com'] }]
          },
          settings: {
            xpider_lang: 'ko',
            xpider_delay_collect: '6',
            xpider_captcha_api_key: 'SECRET_NOPECHA_KEY_12345',
            xpider_privacy_config: { proxyPassword: 'SECRET_PROXY_PASS_999' },
            witKey: 'SECRET_WIT_KEY_777',
            nested: { apiKey: 'SECRET_NESTED_API', token: 'SECRET_TOKEN', keepSafe: 'hello' }
          },
          templates: {
            templates_v2: { version: 2, defaultId: 'default', templates: { default: { id: 'default', message: 'Hello world' } } }
          },
          history: {
            xpider_history_attempts: [{ attemptId: 'att_1', targetIdentity: 'alpha.example.com', status: 'FAILURE' }]
          },
          emailCollector: {
            xpider_email_records: [{ email: 'info@alpha.example.com' }]
          }
        }
      };

      const saved = store.saveLocal({ name: 'Sprint Campaign Backup', snapshot: poisonedSnapshot });
      assert.equal(saved.ok, true);
      assert.equal(saved.storage, 'LOCAL_VAULT');
      assert.ok(saved.id && saved.sha256);

      // Verify zero secrets exist on disk
      const rawDisk = fs.readFileSync(saved.filePath, 'utf8');
      for (const forbidden of ['SECRET_NOPECHA_KEY_12345', 'SECRET_PROXY_PASS_999', 'SECRET_WIT_KEY_777', 'SECRET_NESTED_API', 'SECRET_TOKEN', 'xpider_privacy_config']) {
        assert.equal(rawDisk.includes(forbidden), false, `Secret leaked into Master Snapshot: ${forbidden}`);
      }
      assert.equal(rawDisk.includes('keepSafe'), true);

      // List & Load
      const listed = store.listLocal();
      assert.equal(listed.ok, true);
      assert.equal(listed.count, 1);
      assert.equal(listed.items[0].id, saved.id);
      assert.equal(listed.items[0].summary.queueCount, 2);
      assert.equal(listed.items[0].summary.templateCount, 1);
      assert.equal(listed.items[0].summary.emailCount, 1);

      const loaded = store.loadLocal(saved.id);
      assert.equal(loaded.ok, true);
      assert.equal(loaded.sha256, saved.sha256);
      assert.equal(loaded.snapshot.payload.templates.templates_v2.templates.default.message, 'Hello world');

      // Tamper detection (fail-closed)
      const tampered = JSON.parse(rawDisk);
      tampered.payload.campaign.xpider_queue.push('https://evil-injected.example.com');
      fs.writeFileSync(saved.filePath, JSON.stringify(tampered), 'utf8');
      const tamperLoad = store.loadLocal(saved.id);
      assert.equal(tamperLoad.ok, false);
      assert.equal(tamperLoad.reason, 'SNAPSHOT_SHA256_MISMATCH');

      // Path traversal rejection
      assert.throws(() => store.loadLocal('../../etc/passwd'), /INVALID_SNAPSHOT_ID/);

      // Delete
      const del = store.deleteLocal(saved.id);
      assert.equal(del.ok, true);
      assert.equal(store.listLocal().count, 0);
    });

    // ------------------------------------------------------------------
    // 3. Private Cloud Guards (Gist / Private Repo Fail-Closed / Custom HTTPS)
    // ------------------------------------------------------------------
    await runTest('MasterWorkspaceStore Private Cloud enforces public:false Gist, blocks PUBLIC GitHub repos fail-closed, and blocks http://', async () => {
      const cloudState = {
        gists: new Map(),
        repoPrivate: false,
        repoFiles: new Map(),
        putCalls: 0,
        customItems: new Map()
      };

      const mockHttp = async ({ method, url, body }) => {
        if (url === 'https://api.github.com/user') {
          return { statusCode: 200, json: { login: 'owner-private' }, text: '{}' };
        }
        if (url === 'https://api.github.com/gists' && method === 'POST') {
          const parsed = JSON.parse(body);
          assert.equal(parsed.public, false, 'Gist MUST always be created with public: false');
          const id = 'gist_priv_001';
          cloudState.gists.set(id, { id, public: false, description: parsed.description, files: parsed.files, updated_at: new Date().toISOString(), html_url: `https://gist.github.com/${id}` });
          return { statusCode: 201, json: cloudState.gists.get(id), text: '{}' };
        }
        if (url.startsWith('https://api.github.com/gists?')) {
          return {
            statusCode: 200,
            json: [
              { id: 'gist_public_ignore', public: true, description: '[XPIDER_MASTER_WORKSPACE] Leak', files: {} },
              ...Array.from(cloudState.gists.values()).map(g => ({
                ...g,
                files: Object.fromEntries(Object.entries(g.files).map(([fn, v]) => [fn, { filename: fn, size: v.content.length }]))
              }))
            ],
            text: '[]'
          };
        }
        if (url.startsWith('https://api.github.com/gists/')) {
          const id = decodeURIComponent(url.split('/').pop());
          if (method === 'GET') {
            const g = cloudState.gists.get(id);
            if (!g) return { statusCode: 404, json: { message: 'Not Found' }, text: '' };
            return {
              statusCode: 200,
              json: {
                ...g,
                files: Object.fromEntries(Object.entries(g.files).map(([fn, v]) => [fn, { filename: fn, content: v.content, truncated: false }]))
              },
              text: '{}'
            };
          }
          if (method === 'DELETE') {
            cloudState.gists.delete(id);
            return { statusCode: 204, json: null, text: '' };
          }
        }
        if (url === 'https://api.github.com/repos/owner/test-vault') {
          return { statusCode: 200, json: { full_name: 'owner/test-vault', private: cloudState.repoPrivate }, text: '{}' };
        }
        if (url.startsWith('https://api.github.com/repos/owner/test-vault/contents/')) {
          const cleanUrl = url.split('?')[0];
          const rel = cleanUrl.slice('https://api.github.com/repos/owner/test-vault/contents/'.length);
          if (method === 'PUT') {
            cloudState.putCalls++;
            const parsed = JSON.parse(body);
            cloudState.repoFiles.set(rel, { name: path.basename(rel), content: parsed.content, encoding: 'base64', sha: 'sha_abc123', size: parsed.content.length, type: 'file' });
            return { statusCode: 201, json: { content: { path: rel } }, text: '{}' };
          }
          if (method === 'GET') {
            if (cloudState.repoFiles.has(rel)) {
              return { statusCode: 200, json: cloudState.repoFiles.get(rel), text: '{}' };
            }
            return { statusCode: 200, json: Array.from(cloudState.repoFiles.values()), text: '[]' };
          }
          if (method === 'DELETE') {
            cloudState.repoFiles.delete(rel);
            return { statusCode: 200, json: { commit: {} }, text: '{}' };
          }
        }
        if (url.startsWith('https://vault.private.example/api')) {
          if (method === 'POST') {
            const parsed = JSON.parse(body);
            if (parsed.action === 'save') {
              cloudState.customItems.set(parsed.id, parsed.snapshot);
              return { statusCode: 200, json: { ok: true, id: parsed.id }, text: '{}' };
            }
            if (parsed.action === 'delete') {
              cloudState.customItems.delete(parsed.id);
              return { statusCode: 200, json: { ok: true }, text: '{}' };
            }
          }
          if (method === 'GET' && url.includes('action=list')) {
            return { statusCode: 200, json: { items: Array.from(cloudState.customItems.values()).map(s => ({ id: s.id, name: s.name, savedAt: s.savedAt })) }, text: '{}' };
          }
          if (method === 'GET' && url.includes('action=load')) {
            const id = new URL(url).searchParams.get('id');
            return { statusCode: 200, json: { snapshot: cloudState.customItems.get(id) }, text: '{}' };
          }
        }
        return { statusCode: 404, json: { message: 'unhandled ' + method + ' ' + url }, text: '' };
      };

      const cloudDir = path.join(tmpDir, 'cloud_case');
      const store = new MasterWorkspaceStore({
        stateDir: cloudDir,
        trustedTestMode: true,
        httpRequest: mockHttp,
        cryptoBox: makeTestCryptoBox('cloud1')
      });

      const sampleSnap = {
        schemaVersion: MASTER_SCHEMA_VERSION,
        name: 'Cloud Backup 1',
        payload: { campaign: { xpider_queue: ['https://target1.example.com'] }, templates: {}, history: {}, emailCollector: {} }
      };

      // A. GITHUB_PRIVATE_GIST
      const cfg1 = store.saveCloudConfig({ provider: 'GITHUB_PRIVATE_GIST', token: 'ghp_SUPERSECRETTOKEN9999' });
      assert.equal(cfg1.ok, true);
      assert.equal(cfg1.status.configured, true);
      assert.equal(cfg1.status.tokenHint, 'ghp_****9999');
      const cfgRawOnDisk = fs.readFileSync(store.cloudConfigFile, 'utf8');
      assert.equal(cfgRawOnDisk.includes('ghp_SUPERSECRETTOKEN9999'), false, 'Raw cloud token must NEVER be saved in plaintext');

      const test1 = await store.testCloudConnection();
      assert.equal(test1.ok, true);
      const savedGist = await store.saveCloud({ name: 'Cloud Backup 1', snapshot: sampleSnap });
      assert.equal(savedGist.ok, true);
      assert.equal(savedGist.isPrivate, true);
      const listGist = await store.listCloud();
      assert.equal(listGist.ok, true);
      assert.equal(listGist.count, 1, 'Public gists must be ignored');
      const loadedGist = await store.loadCloud(savedGist.id);
      assert.equal(loadedGist.ok, true);
      assert.deepEqual(loadedGist.snapshot.payload.campaign.xpider_queue, ['https://target1.example.com']);
      assert.equal((await store.deleteCloud(savedGist.id)).ok, true);

      // B. GITHUB_PRIVATE_REPO fail-closed when repo.private === false
      const cfg2 = store.saveCloudConfig({ provider: 'GITHUB_PRIVATE_REPO', repoSlug: 'owner/test-vault', branch: 'main' });
      assert.equal(cfg2.ok, true); // kept existing token automatically!
      cloudState.repoPrivate = false;
      const blockedTest = await store.testCloudConnection();
      assert.equal(blockedTest.ok, false);
      assert.equal(blockedTest.reason, 'CLOUD_REPO_NOT_PRIVATE');
      const blockedSave = await store.saveCloud({ name: 'Should Block', snapshot: sampleSnap });
      assert.equal(blockedSave.ok, false);
      assert.equal(blockedSave.reason, 'CLOUD_REPO_NOT_PRIVATE');
      assert.equal(cloudState.putCalls, 0, 'Must NEVER PUT to a public repo!');

      // Now flip repo to private: true -> works cleanly
      cloudState.repoPrivate = true;
      assert.equal((await store.testCloudConnection()).ok, true);
      const savedRepo = await store.saveCloud({ name: 'Private Repo Snap', snapshot: sampleSnap });
      assert.equal(savedRepo.ok, true);
      assert.equal((await store.listCloud()).count, 1);
      assert.equal((await store.loadCloud(savedRepo.id)).ok, true);
      assert.equal((await store.deleteCloud(savedRepo.id)).ok, true);

      // C. CUSTOM_HTTPS rejects http:// fail-closed, allows https://
      const badHttp = store.saveCloudConfig({ provider: 'CUSTOM_HTTPS', endpointUrl: 'http://insecure.example/api' });
      assert.equal(badHttp.ok, false);
      assert.equal(badHttp.reason, 'CLOUD_HTTPS_REQUIRED');

      const goodHttps = store.saveCloudConfig({ provider: 'CUSTOM_HTTPS', endpointUrl: 'https://vault.private.example/api' });
      assert.equal(goodHttps.ok, true);
      const savedCustom = await store.saveCloud({ name: 'Custom Snap', snapshot: sampleSnap });
      assert.equal(savedCustom.ok, true);
      assert.equal((await store.loadCloud(savedCustom.id)).ok, true);
      assert.equal((await store.deleteCloud(savedCustom.id)).ok, true);

      // D. Personal Seed Cross-PC DPAPI Re-Sealing for .master_cloud_config.dpapi.json
      const seedPath = path.join(tmpDir, 'seed_test.bin');
      const packed = packPersonalSeed({
        sourceStateDir: cloudDir,
        outSeedPath: seedPath,
        cryptoBox: makeTestCryptoBox('cloud1')
      });
      assert.equal(packed.ok, true);
      assert.equal(packed.includedNames.includes('.master_cloud_config.dpapi.json(re-sealable)'), true);

      const newPcDir = path.join(tmpDir, 'new_pc_state');
      const applied = applyPersonalSeed({
        seedPath,
        targetStateDir: newPcDir,
        trustedTestMode: true,
        cryptoBox: makeTestCryptoBox('newPcBox2')
      });
      assert.equal(applied.ok, true);
      assert.equal(applied.applied.includes('.master_cloud_config.dpapi.json(resealed)'), true);
      const newPcStore = new MasterWorkspaceStore({
        stateDir: newPcDir,
        trustedTestMode: true,
        cryptoBox: makeTestCryptoBox('newPcBox2')
      });
      const migratedStatus = newPcStore.getCloudStatus();
      assert.equal(migratedStatus.configured, true);
      assert.equal(migratedStatus.provider, 'CUSTOM_HTTPS');
      assert.equal(migratedStatus.hasToken, true);
    });

    // ------------------------------------------------------------------
    // 4. Live Loopback EmailTestSidecar E2E on /master-workspace/*
    // ------------------------------------------------------------------
    await runTest('Live loopback EmailTestSidecar enforces auth and handles /master-workspace/* save/list/load/delete E2E', async () => {
      const net = require('node:net');
      const freePort = await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
          const p = srv.address().port;
          srv.close(() => resolve(p));
        });
        srv.on('error', reject);
      });
      const sidecarDir = path.join(tmpDir, 'sidecar_e2e');
      const sidecar = new EmailTestSidecar({
        port: freePort,
        stateDir: sidecarDir,
        trustedTestMode: true,
        disableAutoResumeOnStart: true,
        masterWorkspaceCryptoBox: makeTestCryptoBox('sidecar1'),
        masterWorkspaceHttpRequest: async ({ url }) => {
          if (url === 'https://api.github.com/user') return { statusCode: 200, json: { login: 'e2e-user' }, text: '{}' };
          return { statusCode: 200, json: [], text: '[]' };
        }
      });
      await sidecar.start();
      try {
        const port = sidecar.server.address().port;
        const auth = { 'Authorization': `Bearer ${sidecar.token}` };

        // Unauthenticated rejected 401
        const unauth = await httpJson({ port, method: 'GET', reqPath: '/master-workspace/list' });
        assert.equal(unauth.statusCode, 401);

        // Save to local vault via HTTP
        const saveRes = await httpJson({
          port,
          method: 'POST',
          reqPath: '/master-workspace/save',
          headers: auth,
          body: {
            target: 'local',
            name: 'Sidecar E2E Master',
            snapshot: {
              schemaVersion: MASTER_SCHEMA_VERSION,
              name: 'Sidecar E2E Master',
              payload: {
                campaign: { xpider_queue: ['https://e2e.example.com'], xpider_campaign_mode: 'MANUAL' },
                templates: { xpider_tpl: { message: 'Hi E2E' } },
                history: { xpider_history_attempts: [] },
                emailCollector: { xpider_email_records: [{ email: 'sales@e2e.example.com' }] }
              }
            }
          }
        });
        assert.equal(saveRes.statusCode, 200);
        assert.equal(saveRes.json.ok, true);
        const snapId = saveRes.json.local.id;

        // List via HTTP
        const listRes = await httpJson({ port, method: 'GET', reqPath: '/master-workspace/list?source=local', headers: auth });
        assert.equal(listRes.statusCode, 200);
        assert.equal(listRes.json.local.length, 1);
        assert.equal(listRes.json.local[0].id, snapId);

        // Load via HTTP
        const loadRes = await httpJson({
          port,
          method: 'POST',
          reqPath: '/master-workspace/load',
          headers: auth,
          body: { source: 'local', id: snapId }
        });
        assert.equal(loadRes.statusCode, 200);
        assert.equal(loadRes.json.ok, true);
        assert.equal(loadRes.json.snapshot.payload.templates.xpider_tpl.message, 'Hi E2E');

        // Configure cloud & verify token redacted in status + test connection
        const cfgRes = await httpJson({
          port,
          method: 'POST',
          reqPath: '/master-workspace/cloud/config',
          headers: auth,
          body: { provider: 'GITHUB_PRIVATE_GIST', token: 'ghp_E2ESECRETTOKEN1234' }
        });
        assert.equal(cfgRes.statusCode, 200);
        assert.equal(cfgRes.json.ok, true);
        assert.equal(JSON.stringify(cfgRes.json).includes('ghp_E2ESECRETTOKEN1234'), false);

        const testRes = await httpJson({ port, method: 'POST', reqPath: '/master-workspace/cloud/test', headers: auth, body: {} });
        assert.equal(testRes.statusCode, 200);
        assert.equal(testRes.json.ok, true);

        // Delete via HTTP
        const delRes = await httpJson({
          port,
          method: 'POST',
          reqPath: '/master-workspace/delete',
          headers: auth,
          body: { source: 'local', id: snapId }
        });
        assert.equal(delRes.statusCode, 200);
        assert.equal(delRes.json.ok, true);
      } finally {
        await sidecar.stop();
      }
    });

    // ------------------------------------------------------------------
    // 5. Extension UI & Background Wiring Static Parity Audit
    // ------------------------------------------------------------------
    await runTest('Extension popup.html, popup.js, and background.js wire all Retry-Excluding-Success modes and Master Workspace actions', async () => {
      const popupHtml = fs.readFileSync(path.join(root, 'extension', 'popup.html'), 'utf8');
      const popupJs = fs.readFileSync(path.join(root, 'extension', 'popup.js'), 'utf8');
      const bgJs = fs.readFileSync(path.join(root, 'extension', 'background.js'), 'utf8');

      for (const id of [
        'id="retry-excluding-success-panel"',
        'id="retry-excl-auto-btn"',
        'id="retry-excl-semi-btn"',
        'id="retry-excl-manual-btn"',
        'id="master-workspace-panel"',
        'id="master-save-file-btn"',
        'id="master-open-file-btn"',
        'id="master-save-vault-btn"',
        'id="master-save-cloud-btn"',
        'id="master-vault-drawer"',
        'id="master-cloud-provider"'
      ]) {
        assert.ok(popupHtml.includes(id), `popup.html missing ${id}`);
      }

      for (const token of [
        'PREVIEW_RETRY_EXCLUDING_SUCCESS',
        'USER_RETRY_EXCLUDING_SUCCESS',
        'EXPORT_MASTER_WORKSPACE_SNAPSHOT',
        'RESTORE_MASTER_WORKSPACE_SNAPSHOT',
        'SAVE_MASTER_SNAPSHOT',
        'LOAD_MASTER_SNAPSHOT',
        'LIST_MASTER_SNAPSHOTS',
        'DELETE_MASTER_SNAPSHOT',
        'SAVE_MASTER_CLOUD_CONFIG',
        'TEST_MASTER_CLOUD_CONNECTION'
      ]) {
        assert.ok(popupJs.includes(token), `popup.js missing ${token}`);
      }

      for (const token of [
        "case 'PREVIEW_RETRY_EXCLUDING_SUCCESS':",
        "case 'RETRY_EXCLUDING_SUCCESS':",
        "case 'EXPORT_MASTER_WORKSPACE_SNAPSHOT':",
        "case 'RESTORE_MASTER_WORKSPACE_SNAPSHOT':",
        "case 'GET_MASTER_CLOUD_STATUS':",
        "case 'SAVE_MASTER_CLOUD_CONFIG':",
        "case 'TEST_MASTER_CLOUD_CONNECTION':",
        "case 'LIST_MASTER_SNAPSHOTS':",
        "case 'SAVE_MASTER_SNAPSHOT':",
        "case 'LOAD_MASTER_SNAPSHOT':",
        "case 'DELETE_MASTER_SNAPSHOT':",
        'retryExcludingSuccess: Boolean(campaignState.retryExcludingSuccess)'
      ]) {
        assert.ok(bgJs.includes(token), `background.js missing ${token}`);
      }
    });

    // ------------------------------------------------------------------
    // 6. [RC50] Semi-Auto Mass-Timeout Root Cause Regression Guards
    // ------------------------------------------------------------------
    await runTest('RC50 FormDiscoveryEngineR2.dynamicFormReveal never clicks navigation anchors (preventing same-URL reload hangs) and F8/timeout guards are wired', async () => {
      const { FormDiscoveryEngineR2 } = require(path.join(root, 'extension', 'modules', 'form-discovery-engine-r2.js'));
      const engine = new FormDiscoveryEngineR2({ pass2WaitMs: 0, pass3WaitMs: 0 });
      const clicked = [];
      const makeEl = ({ tagName, href = null, text = 'Contact Us', target = null, inNav = false, download = false }) => ({
        tagName,
        disabled: false,
        textContent: text,
        offsetWidth: 100,
        offsetHeight: 30,
        getBoundingClientRect: () => ({ width: 100, height: 30, top: 10, left: 10 }),
        hasAttribute: (k) => (k === 'download' ? download : (k === 'href' ? href !== null : false)),
        getAttribute: (k) => {
          if (k === 'href') return href;
          if (k === 'target') return target;
          return null;
        },
        closest: (sel) => {
          if (sel === 'a[href]') return (tagName === 'A' && href !== null) ? { tagName: 'A', hasAttribute: (k) => k === 'download' && download, getAttribute: (k) => (k === 'href' ? href : (k === 'target' ? target : null)), closest: (s2) => (inNav && s2.includes('nav') ? {} : null) } : null;
          if (inNav && sel.includes('nav')) return {};
          return null;
        },
        click: () => { clicked.push(`${tagName}:${href || text}`); }
      });

      // All page-nav links MUST be rejected by _isNavigationAnchor
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: '/contact/' })), true);
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: '/contact-us/' })), true);
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: 'contact.html' })), true);
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: '?page_id=348' })), true);
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: 'https://example.com/contact' })), true);
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: '#contact', inNav: true })), true);
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: '#modal', target: '_blank' })), true);

      // Genuine in-page reveal buttons / modal triggers MUST be allowed
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'BUTTON', text: 'Contact Us' })), false);
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: '#contact-modal', inNav: false })), false);
      assert.equal(engine._isNavigationAnchor(makeEl({ tagName: 'A', href: '#', inNav: false })), false);

      // Verify dynamicFormReveal skips navbar links and only clicks genuine <button>
      const fakeRoot = {
        querySelectorAll: (sel) => {
          if (sel.includes('button')) {
            return [
              makeEl({ tagName: 'A', href: '/contact-us/', text: 'Contact Us', inNav: true }),
              makeEl({ tagName: 'A', href: 'contact.html', text: 'Contact Us' }),
              makeEl({ tagName: 'BUTTON', text: 'Send Us a Message' })
            ];
          }
          return [];
        }
      };
      const origWin = global.window;
      global.window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };
      try {
        const revealed = await engine.dynamicFormReveal(fakeRoot);
        assert.equal(revealed, true);
        assert.deepEqual(clicked, ['BUTTON:Send Us a Message']);
      } finally {
        if (origWin === undefined) delete global.window;
        else global.window = origWin;
      }

      // Verify content-script.js, background.js, and build-meta.js RC50 fixes are in place
      const csJs = fs.readFileSync(path.join(root, 'extension', 'content-script.js'), 'utf8');
      const bgJs = fs.readFileSync(path.join(root, 'extension', 'background.js'), 'utf8');
      const bmJs = fs.readFileSync(path.join(root, 'extension', 'build-meta.js'), 'utf8');
      assert.ok(csJs.includes('[Safety Guard + RC50 P0 Fix]'), 'content-script.js missing RC50 trigger guard');
      assert.ok(bgJs.includes('sameUrlReloadCount'), 'background.js missing RC50 same-URL reload recovery');
      assert.ok(bgJs.includes('failsafeMinutes = Math.max(4, Math.ceil(targetTimeoutMs / 60000) + 1)'), 'background.js missing RC50 global timeout offset');
      assert.ok(bgJs.includes("abort('Global Session Timeout')"), 'background.js missing RC50 global timeout abort guard');
      const f8Block = bgJs.slice(bgJs.indexOf('[F8 + RC27]'), bgJs.indexOf('[F8] Step 2:'));
      assert.ok(f8Block.includes('retryExcludingSuccess: Boolean(campaignState.retryExcludingSuccess)'), 'background.js F8-AntiDoubleRegister missing retryExcludingSuccess');
      assert.ok(bmJs.includes('globalThis.XPIDER_BUILD_META'), 'build-meta.js must export globalThis.XPIDER_BUILD_META');
    });

    console.log(`\nALL ${passed}/${passed} RETRY-EXCLUDING-SUCCESS & MASTER WORKSPACE TESTS PASSED!`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
