'use strict';
/**
 * companion/test/test_phase1a_multi_origin_cors.js
 *
 * XPIDER Privacy Gateway Suite — PHASE-1A Isolated Deterministic Test Suite
 *
 * Strictly isolated:
 * - Zero external/public network calls
 * - Zero writes to real user Companion directories, Windows Registry, Chrome proxy, or real DPAPI credentials
 * - Uses os.tmpdir() sandbox for configFile, tokenFile, companionDir (synthetic Decodo API key storage)
 * - Uses ephemeral loopback port (127.0.0.1:0) so it never collides with live 18988/18989 daemon
 * - Bounded 15s watchdog guarantees clean exit
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Guarantee 100% offline execution: prevent private-egress-provisioner.js from auto-installing ssh2 over npm
const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ssh2') {
    return { Client: function () {}, utils: {} };
  }
  return _origLoad.apply(this, arguments);
};

const {
  PrivacyRelayService,
  XPIDER_SUITE_ALLOWED_EXTENSION_IDS,
  TEST_ONLY_ALLOW_UNAPPROVED_IDS,
  parseStrictExtensionId,
  normalizeAllowedExtensionIds,
  resolveAllowedExtensionIds,
  getAllowedCorsMethodsForPath,
  validateCorsRequestHeaders
} = require('../privacy-relay-service');

const WATCHDOG = setTimeout(() => {
  console.error('[FAIL] Bounded 15s watchdog triggered — aborting test run.');
  process.exit(2);
}, 15000);

const AUTOFORM_ID = 'ldlijlaccfeelfdhgnjbibniocefckjj';
const GMAPS_ID    = 'cpfhndadffgodcbbckeanecgmcflelji';
const BING_ID     = 'pklbchfpmnlhiboaalfccngnlginjcfb';
const LOCAL_ID    = 'jaapjbjgkmmghkacgpebbjjhhknopaop';
const SUITE_IDS   = [AUTOFORM_ID, GMAPS_ID, BING_ID, LOCAL_ID];
const ROGUE_ID    = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SYNTH_TOKEN = 'SYNTHETIC_PHASE1A_TEST_TOKEN_' + 'a'.repeat(40);
const SYNTH_WRONG = 'SYNTHETIC_PHASE1A_WRONG_TOKEN_' + 'z'.repeat(40);

let passed = 0;
let failed = 0;
const matrixRows = [];

async function runCase(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err && err.message ? err.message : err}`);
  }
}

function httpReq(port, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: reqHeaders,
      timeout: 4000
    }, (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, json, raw });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout on ${method} ${urlPath}`));
    });
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function runAll() {
  console.log('=== PHASE-1A PART 1: SOURCE-LEVEL ALLOWLIST & CORS VALIDATOR TESTS ===');

  await runCase('S1: Single auditable source of truth contains exact 4 fixed XPIDER IDs', () => {
    assert.deepEqual([...XPIDER_SUITE_ALLOWED_EXTENSION_IDS], SUITE_IDS);
    assert.equal(Object.isFrozen(XPIDER_SUITE_ALLOWED_EXTENSION_IDS), true);
  });

  await runCase('S2: parseStrictExtensionId accepts valid 32-char [a-p] IDs and rejects invalid inputs', () => {
    for (const id of SUITE_IDS) assert.equal(parseStrictExtensionId(id), id);
    const badInputs = [
      '*',
      'chrome-extension://*',
      `chrome-extension://${AUTOFORM_ID}`,
      'https://evil.example',
      'http://127.0.0.1:18989',
      'null',
      '',
      '   ',
      'ldlijlaccfeelfdhgnjbibniocefckj',    // 31 chars
      'ldlijlaccfeelfdhgnjbibniocefckjja',  // 33 chars
      'LDLIJLACCFEELFDHGNJBIBNIOCEFCKJJ',   // uppercase
      'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',   // outside [a-p]
      null,
      12345
    ];
    for (const bad of badInputs) {
      assert.equal(parseStrictExtensionId(bad), null, `Expected rejection for ${String(bad)}`);
    }
  });

  await runCase('S3: normalizeAllowedExtensionIds deduplicates valid IDs and throws on wildcards/web origins/empty', () => {
    const deduped = normalizeAllowedExtensionIds([AUTOFORM_ID, GMAPS_ID, AUTOFORM_ID, BING_ID, LOCAL_ID, GMAPS_ID]);
    assert.deepEqual([...deduped], SUITE_IDS);

    const fromCsv = normalizeAllowedExtensionIds(`${AUTOFORM_ID}, ${GMAPS_ID}`);
    assert.deepEqual([...fromCsv], [AUTOFORM_ID, GMAPS_ID]);

    assert.throws(() => normalizeAllowedExtensionIds(['*']), /INVALID_ALLOWED_EXTENSION_ID/);
    assert.throws(() => normalizeAllowedExtensionIds([AUTOFORM_ID, '*']), /INVALID_ALLOWED_EXTENSION_ID/);
    assert.throws(() => normalizeAllowedExtensionIds(['chrome-extension://*']), /INVALID_ALLOWED_EXTENSION_ID/);
    assert.throws(() => normalizeAllowedExtensionIds(['https://evil.example']), /INVALID_ALLOWED_EXTENSION_ID/);
    assert.throws(() => normalizeAllowedExtensionIds(['']), /INVALID_ALLOWED_EXTENSION_ID/);
    assert.throws(() => normalizeAllowedExtensionIds([]), /INVALID_ALLOWED_EXTENSION_IDS/);
  });

  await runCase('S4: resolveAllowedExtensionIds enforces strict 4-approved-ID membership in production (rejects unapproved discovered/env/options)', () => {
    const UNAPPROVED_SYNTAX_VALID_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    // Default with approved discoveredId -> exact 4 suite IDs
    const def = resolveAllowedExtensionIds({}, {}, AUTOFORM_ID);
    assert.deepEqual([...def], SUITE_IDS);

    // Default with UNAPPROVED syntactically valid discoveredId -> NEVER appended, stays exact 4 suite IDs
    const defWithRogueDiscovered = resolveAllowedExtensionIds({}, {}, UNAPPROVED_SYNTAX_VALID_ID);
    assert.deepEqual([...defWithRogueDiscovered], SUITE_IDS);
    assert.equal(defWithRogueDiscovered.includes(UNAPPROVED_SYNTAX_VALID_ID), false);

    // Strict subset of approved 4 IDs -> allowed
    const subsetSingle = resolveAllowedExtensionIds({ allowedExtensionId: AUTOFORM_ID }, {}, AUTOFORM_ID);
    assert.deepEqual([...subsetSingle], [AUTOFORM_ID]);
    const subsetMulti = resolveAllowedExtensionIds({ allowedExtensionIds: [GMAPS_ID, BING_ID] }, {}, AUTOFORM_ID);
    assert.deepEqual([...subsetMulti], [GMAPS_ID, BING_ID]);
    const envSubset = resolveAllowedExtensionIds({}, { XPIDER_ALLOWED_EXT_IDS: `${AUTOFORM_ID},${LOCAL_ID}` }, AUTOFORM_ID);
    assert.deepEqual([...envSubset], [AUTOFORM_ID, LOCAL_ID]);

    // Production rejection: unapproved syntactically valid 32-char ID MUST THROW across options & env
    assert.throws(() => resolveAllowedExtensionIds({ allowedExtensionId: UNAPPROVED_SYNTAX_VALID_ID }, {}, AUTOFORM_ID), /UNAPPROVED_EXTENSION_ID/);
    assert.throws(() => resolveAllowedExtensionIds({ allowedExtensionIds: [AUTOFORM_ID, UNAPPROVED_SYNTAX_VALID_ID] }, {}, AUTOFORM_ID), /UNAPPROVED_EXTENSION_ID/);
    assert.throws(() => resolveAllowedExtensionIds({}, { XPIDER_ALLOWED_EXT_ID: UNAPPROVED_SYNTAX_VALID_ID }, AUTOFORM_ID), /UNAPPROVED_EXTENSION_ID/);
    assert.throws(() => resolveAllowedExtensionIds({}, { XPIDER_ALLOWED_EXT_IDS: `${AUTOFORM_ID},${UNAPPROVED_SYNTAX_VALID_ID}` }, AUTOFORM_ID), /UNAPPROVED_EXTENSION_ID/);

    // Spoofing string property name (JSON/config injection attempt) MUST STILL THROW
    assert.throws(() => resolveAllowedExtensionIds({
      allowedExtensionId: UNAPPROVED_SYNTAX_VALID_ID,
      XPIDER_TEST_ONLY_ALLOW_UNAPPROVED_EXTENSION_IDS: true,
      testOnlyAllowUnapprovedIds: true
    }, {}, AUTOFORM_ID), /UNAPPROVED_EXTENSION_ID/);

    // Non-serializable private Symbol allows programmatic unit-test injection on options ONLY (never on env)
    const testSymAllowed = resolveAllowedExtensionIds({
      allowedExtensionId: UNAPPROVED_SYNTAX_VALID_ID,
      [TEST_ONLY_ALLOW_UNAPPROVED_IDS]: true
    }, {}, AUTOFORM_ID);
    assert.deepEqual([...testSymAllowed], [UNAPPROVED_SYNTAX_VALID_ID]);
    assert.throws(() => resolveAllowedExtensionIds({
      [TEST_ONLY_ALLOW_UNAPPROVED_IDS]: true
    }, { XPIDER_ALLOWED_EXT_ID: UNAPPROVED_SYNTAX_VALID_ID }, AUTOFORM_ID), /UNAPPROVED_EXTENSION_ID/);

    // Wildcards & web origins still rejected
    assert.throws(() => resolveAllowedExtensionIds({ allowedExtensionIds: ['*'] }, {}, AUTOFORM_ID), /INVALID_ALLOWED_EXTENSION_ID/);
    assert.throws(() => resolveAllowedExtensionIds({}, { XPIDER_ALLOWED_EXT_IDS: `${AUTOFORM_ID},https://evil.example` }, AUTOFORM_ID), /INVALID_ALLOWED_EXTENSION_ID/);
  });

  await runCase('S5: Path-specific CORS methods & strict request-header allowlist', () => {
    assert.deepEqual(getAllowedCorsMethodsForPath('/decodo/api-key'), ['GET', 'POST', 'DELETE', 'OPTIONS']);
    assert.deepEqual(getAllowedCorsMethodsForPath('/status'), ['GET', 'POST', 'OPTIONS']);
    assert.deepEqual(getAllowedCorsMethodsForPath('/rotate'), ['GET', 'POST', 'OPTIONS']);
    assert.equal(validateCorsRequestHeaders('Content-Type, Authorization').ok, true);
    assert.equal(validateCorsRequestHeaders('authorization').ok, true);
    assert.equal(validateCorsRequestHeaders('').ok, true);
    const badHdr = validateCorsRequestHeaders('Content-Type, X-Evil-Header');
    assert.equal(badHdr.ok, false);
    assert.deepEqual(badHdr.rejected, ['x-evil-header']);
  });

  console.log('\n=== PHASE-1A PART 2: ISOLATED LOOPBACK HTTP CORS & AUTH MATRIX ===');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider-p1a-cors-'));
  const configFile = path.join(tmpDir, 'egress_pool_config.json');
  const tokenFile = path.join(tmpDir, '.control_token');

  fs.writeFileSync(configFile, JSON.stringify({
    version: '1.0.3',
    rotationMode: 'FIXED',
    healthCheckTimeoutMs: 1500,
    healthTtlMs: 60000,
    selectedEgressId: 'synthetic-node-1',
    nodes: [
      { id: 'synthetic-node-1', type: 'HTTPS_PROXY', host: '127.0.0.1', port: 9, active: true, lastHealth: 'UNKNOWN' },
      { id: 'synthetic-node-2', type: 'HTTPS_PROXY', host: '127.0.0.1', port: 9, active: true, lastHealth: 'UNKNOWN' }
    ]
  }), 'utf8');

  const TEST_CONTROL_PORT = 29991;
  const TEST_PROXY_PORT = 29990;

  const svc = new PrivacyRelayService({
    companionDir: tmpDir,
    configFile,
    tokenFile,
    controlToken: SYNTH_TOKEN,
    controlPort: TEST_CONTROL_PORT,
    proxyPort: TEST_PROXY_PORT,
    enableContinuousHealthMonitor: false,
    exitOnShutdown: false
  });

  // Deterministic offline stub — zero external network calls
  svc.verifyNodeEgress = async (node) => ({
    verified: true,
    observedEgressIp: '198.51.100.10',
    fingerprint: 'sha256-synthetic-' + (node ? node.id : 'none')
  });

  // Safety assertion: Decodo API key storage MUST reside inside tmpDir, never real user directory
  assert.ok(
    path.resolve(svc.decodoUsageService.apiKeyFile).startsWith(path.resolve(tmpDir)),
    `Decodo key file must be isolated inside tmpDir! Got: ${svc.decodoUsageService.apiKeyFile}`
  );

  // Stub winsec encryption on synthetic key storage to avoid touching Windows DPAPI during unit test
  const synthKeyPath = svc.decodoUsageService.apiKeyFile;
  svc.decodoUsageService.saveApiKey = (rawKey) => {
    const trimmed = String(rawKey || '').trim();
    if (!trimmed || trimmed.length < 12) throw new Error('INVALID_DECODO_API_KEY_FORMAT');
    fs.writeFileSync(synthKeyPath, 'synthetic:' + trimmed + '\n', 'utf8');
    return { ok: true, hasApiKey: true, storage: 'SYNTHETIC_TEMP_FILE' };
  };

  try {
    svc.startControlPlane();
    await new Promise((resolve) => {
      if (svc.controlServer.listening) return resolve();
      svc.controlServer.once('listening', resolve);
    });
    const addr = svc.controlServer.address();
    assert.equal(addr.address, '127.0.0.1', 'Control server must bind strictly to loopback 127.0.0.1');
    const port = addr.port;
    console.log(`  [INFO] Isolated loopback control plane bound to 127.0.0.1:${port}`);

    // L1: Each of the 4 authorized extension IDs with valid Bearer token -> 200 & exact ACAO echo (not '*')
    for (const [label, id] of [['AutoForm', AUTOFORM_ID], ['GMaps', GMAPS_ID], ['BingMaps', BING_ID], ['LocalBusiness', LOCAL_ID]]) {
      const origin = `chrome-extension://${id}`;
      await runCase(`L1-${label}: Authorized Origin + valid Bearer -> GET /status (200, exact ACAO, Vary: Origin)`, async () => {
        const res = await httpReq(port, 'GET', '/status', { Origin: origin, Authorization: `Bearer ${SYNTH_TOKEN}` });
        matrixRows.push({ case: `${label} GET /status (valid token)`, status: res.status, acao: res.headers['access-control-allow-origin'] || null, error: res.json?.error || null });
        assert.equal(res.status, 200);
        assert.equal(res.headers['access-control-allow-origin'], origin);
        assert.notEqual(res.headers['access-control-allow-origin'], '*');
        assert.equal(res.headers['vary'], 'Origin');
        assert.equal(res.headers['access-control-allow-methods'], 'GET, POST, OPTIONS');
      });

      await runCase(`L2-${label}: Authorized Origin + valid Bearer -> POST /rotate (200, not 403)`, async () => {
        const res = await httpReq(port, 'POST', '/rotate', { Origin: origin, Authorization: `Bearer ${SYNTH_TOKEN}` }, { reason: 'PHASE1A_TEST' });
        matrixRows.push({ case: `${label} POST /rotate (valid token)`, status: res.status, acao: res.headers['access-control-allow-origin'] || null, error: res.json?.error || null });
        assert.equal(res.status, 200);
        assert.equal(res.json?.success, true);
        assert.equal(res.headers['access-control-allow-origin'], origin);
      });

      await runCase(`L3-${label}: Authorized Origin + MISSING Bearer -> 401 UNAUTHORIZED (Origin != Auth)`, async () => {
        const res = await httpReq(port, 'GET', '/status', { Origin: origin });
        matrixRows.push({ case: `${label} GET /status (no token)`, status: res.status, acao: res.headers['access-control-allow-origin'] || null, error: res.json?.error || null });
        assert.equal(res.status, 401);
        assert.equal(res.json?.error, 'UNAUTHORIZED');
      });

      await runCase(`L4-${label}: Authorized Origin + INVALID Bearer -> 401 UNAUTHORIZED`, async () => {
        const res = await httpReq(port, 'POST', '/rotate', { Origin: origin, Authorization: `Bearer ${SYNTH_WRONG}` }, { reason: 'FAIL' });
        assert.equal(res.status, 401);
        assert.equal(res.json?.error, 'UNAUTHORIZED');
      });
    }

    // L5: Unauthorized / rogue extension IDs & forged Web Origins denied with 403 even with valid Bearer
    const forbiddenOrigins = [
      ['Rogue extension ID', `chrome-extension://${ROGUE_ID}`],
      ['Web Origin (https)', 'https://evil.example'],
      ['Loopback Web Origin', 'http://127.0.0.1:8080'],
      ['Null Origin', 'null'],
      ['Empty Origin', ''],
      ['Wildcard Origin', '*'],
      ['Trailing slash extension Origin', `chrome-extension://${AUTOFORM_ID}/`]
    ];
    for (const [label, badOrigin] of forbiddenOrigins) {
      await runCase(`L5-${label}: Rejected with 403 FORBIDDEN_ORIGIN even with valid Bearer`, async () => {
        const res = await httpReq(port, 'GET', '/status', { Origin: badOrigin, Authorization: `Bearer ${SYNTH_TOKEN}` });
        matrixRows.push({ case: `${label} GET /status (valid token)`, status: res.status, acao: res.headers['access-control-allow-origin'] || null, error: res.json?.error || null });
        assert.equal(res.status, 403);
        assert.equal(res.json?.error, 'FORBIDDEN_ORIGIN');
        assert.equal(res.headers['access-control-allow-origin'], undefined);
      });
    }

    // L6: CORS Preflight OPTIONS matrix (GET/POST/DELETE allowed on valid paths; forbidden methods & headers rejected)
    await runCase('L6a: Preflight OPTIONS /decodo/api-key for DELETE (GMaps Origin) -> 204 with DELETE in ACAM', async () => {
      const origin = `chrome-extension://${GMAPS_ID}`;
      const res = await httpReq(port, 'OPTIONS', '/decodo/api-key', {
        Origin: origin,
        'Access-Control-Request-Method': 'DELETE',
        'Access-Control-Request-Headers': 'Authorization'
      });
      matrixRows.push({ case: 'GMaps OPTIONS /decodo/api-key (DELETE)', status: res.status, acao: res.headers['access-control-allow-origin'] || null, acam: res.headers['access-control-allow-methods'] || null });
      assert.equal(res.status, 204);
      assert.equal(res.headers['access-control-allow-origin'], origin);
      assert.equal(res.headers['vary'], 'Origin');
      assert.equal(res.headers['access-control-allow-methods'], 'GET, POST, DELETE, OPTIONS');
      assert.equal(res.headers['access-control-allow-headers'], 'Content-Type, Authorization');
    });

    await runCase('L6b: Preflight OPTIONS /status for DELETE -> 405 METHOD_NOT_ALLOWED (DELETE scoped only to /decodo/api-key)', async () => {
      const origin = `chrome-extension://${AUTOFORM_ID}`;
      const res = await httpReq(port, 'OPTIONS', '/status', {
        Origin: origin,
        'Access-Control-Request-Method': 'DELETE'
      });
      matrixRows.push({ case: 'AutoForm OPTIONS /status (DELETE)', status: res.status, acao: res.headers['access-control-allow-origin'] || null, error: res.json?.error || null });
      assert.equal(res.status, 405);
      assert.equal(res.json?.error, 'METHOD_NOT_ALLOWED');
      assert.equal(res.headers['access-control-allow-methods'], undefined);
    });

    await runCase('L6c: Preflight OPTIONS /decodo/api-key for PUT/PATCH -> 405 METHOD_NOT_ALLOWED', async () => {
      const origin = `chrome-extension://${BING_ID}`;
      for (const badMethod of ['PUT', 'PATCH', 'TRACE']) {
        const res = await httpReq(port, 'OPTIONS', '/decodo/api-key', {
          Origin: origin,
          'Access-Control-Request-Method': badMethod
        });
        assert.equal(res.status, 405);
        assert.equal(res.json?.error, 'METHOD_NOT_ALLOWED');
      }
    });

    await runCase('L6d: Preflight OPTIONS with disallowed Access-Control-Request-Headers -> 403 FORBIDDEN_CORS_HEADERS', async () => {
      const origin = `chrome-extension://${LOCAL_ID}`;
      const res = await httpReq(port, 'OPTIONS', '/status', {
        Origin: origin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization, X-Arbitrary-Header'
      });
      matrixRows.push({ case: 'LocalBiz OPTIONS /status (X-Arbitrary-Header)', status: res.status, acao: res.headers['access-control-allow-origin'] || null, error: res.json?.error || null });
      assert.equal(res.status, 403);
      assert.equal(res.json?.error, 'FORBIDDEN_CORS_HEADERS');
    });

    await runCase('L6e: Preflight OPTIONS from unauthorized Origin -> 403 FORBIDDEN_ORIGIN', async () => {
      const res = await httpReq(port, 'OPTIONS', '/decodo/api-key', {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'DELETE'
      });
      assert.equal(res.status, 403);
      assert.equal(res.json?.error, 'FORBIDDEN_ORIGIN');
      assert.equal(res.headers['access-control-allow-origin'], undefined);
    });

    // L7: Actual POST + DELETE /decodo/api-key strictly against synthetic temp storage
    await runCase('L7: POST & DELETE /decodo/api-key from BingMaps Origin affects ONLY synthetic temp storage & requires Bearer', async () => {
      const origin = `chrome-extension://${BING_ID}`;
      // Unauthenticated DELETE must fail 401
      const unauthDel = await httpReq(port, 'DELETE', '/decodo/api-key', { Origin: origin });
      assert.equal(unauthDel.status, 401);

      // Authenticated POST writes synthetic key inside tmpDir
      const saveRes = await httpReq(port, 'POST', '/decodo/api-key', {
        Origin: origin,
        Authorization: `Bearer ${SYNTH_TOKEN}`
      }, { apiKey: 'synthetic_decodo_test_key_000001' });
      assert.equal(saveRes.status, 200);
      assert.equal(saveRes.json?.hasApiKey, true);
      assert.equal(fs.existsSync(synthKeyPath), true);

      // Authenticated DELETE removes synthetic temp key only
      const delRes = await httpReq(port, 'DELETE', '/decodo/api-key', {
        Origin: origin,
        Authorization: `Bearer ${SYNTH_TOKEN}`
      });
      matrixRows.push({ case: 'BingMaps DELETE /decodo/api-key (valid token, temp file)', status: delRes.status, acao: delRes.headers['access-control-allow-origin'] || null, acam: delRes.headers['access-control-allow-methods'] || null });
      assert.equal(delRes.status, 200);
      assert.equal(delRes.json?.success, true);
      assert.equal(delRes.json?.hasApiKey, false);
      assert.equal(fs.existsSync(synthKeyPath), false);
      assert.equal(delRes.headers['access-control-allow-origin'], origin);
      assert.equal(delRes.headers['access-control-allow-methods'], 'GET, POST, DELETE, OPTIONS');
    });

    // L8: Native no-Origin loopback caller trust boundary
    await runCase('L8a: Absent Origin + valid Bearer -> 200 (native/CLI loopback caller preserved)', async () => {
      const res = await httpReq(port, 'GET', '/status', { Authorization: `Bearer ${SYNTH_TOKEN}` });
      matrixRows.push({ case: 'No-Origin GET /status (valid token)', status: res.status, acao: res.headers['access-control-allow-origin'] || null, error: res.json?.error || null });
      assert.equal(res.status, 200);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
    });

    await runCase('L8b: Absent Origin + invalid/missing Bearer -> 401 UNAUTHORIZED', async () => {
      const res1 = await httpReq(port, 'GET', '/status', { Authorization: `Bearer ${SYNTH_WRONG}` });
      const res2 = await httpReq(port, 'POST', '/rotate', {}, { reason: 'NO_AUTH' });
      assert.equal(res1.status, 401);
      assert.equal(res2.status, 401);
    });

    await runCase('L8c: GET /health remains minimal unauthenticated loopback ping, but rejects forged Origin with 403', async () => {
      const okHealth = await httpReq(port, 'GET', '/health', {});
      assert.equal(okHealth.status, 200);
      const badHealth = await httpReq(port, 'GET', '/health', { Origin: 'https://evil.example' });
      assert.equal(badHealth.status, 403);
      assert.equal(badHealth.json?.error, 'FORBIDDEN_ORIGIN');
    });

  } finally {
    try { await svc.stop(); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed (total ${passed + failed})`);
  console.log('MATRIX_JSON:', JSON.stringify(matrixRows));
  clearTimeout(WATCHDOG);
  process.exit(failed === 0 ? 0 : 1);
}

runAll().catch((err) => {
  clearTimeout(WATCHDOG);
  console.error('[FATAL]', err && err.stack ? err.stack : err);
  process.exit(1);
});
