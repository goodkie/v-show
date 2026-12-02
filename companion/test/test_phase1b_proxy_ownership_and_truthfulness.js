'use strict';

/**
 * PHASE-1B Offline Automated Test Suite — Proxy Ownership, 401/403/407/502 Truthfulness & 4-Extension Suite Integrity
 *
 * 100% offline, zero live host/registry/profile mutations, zero real secrets.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const AUTOFORM_GATEWAY = path.join(REPO_ROOT, 'extension', 'modules', 'privacy-gateway.js');
const CANDIDATES_ROOT = path.join(REPO_ROOT, 'candidates', 'extensions');

const EXPECTED_IDS = {
  autoform: 'ldlijlaccfeelfdhgnjbibniocefckjj',
  gmaps: 'cpfhndadffgodcbbckeanecgmcflelji',
  bingmaps: 'pklbchfpmnlhiboaalfccngnlginjcfb',
  localbusiness: 'jaapjbjgkmmghkacgpebbjjhhknopaop'
};

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function deriveChromeExtensionId(base64Key) {
  const der = Buffer.from(base64Key, 'base64');
  const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  let id = '';
  for (const ch of hex) {
    id += String.fromCharCode('a'.charCodeAt(0) + parseInt(ch, 16));
  }
  return id;
}

function loadGatewayInstance({ proxyState, mockFetch, nativeResponse = null }) {
  const code = fs.readFileSync(AUTOFORM_GATEWAY, 'utf8');
  const metrics = { proxyGetCalls: 0, proxySetCalls: 0, proxyClearCalls: 0, fetchUrls: [], nativeCalls: [] };
  const store = {};

  const chromeMock = {
    runtime: {
      lastError: null,
      sendNativeMessage: (host, msg, cb) => {
        metrics.nativeCalls.push({ host, msg });
        if (typeof cb === 'function') {
          cb(nativeResponse);
        }
      }
    },
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          if (Array.isArray(keys)) {
            for (const k of keys) out[k] = store[k];
          }
          if (typeof cb === 'function') cb(out);
          return Promise.resolve(out);
        },
        set: (obj, cb) => {
          Object.assign(store, obj);
          if (typeof cb === 'function') cb();
          return Promise.resolve();
        }
      }
    },
    proxy: {
      settings: {
        get: (_opts, cb) => {
          metrics.proxyGetCalls++;
          cb(typeof proxyState === 'function' ? proxyState() : proxyState);
        },
        set: (cfg, cb) => {
          metrics.proxySetCalls++;
          if (typeof proxyState === 'object' && proxyState && proxyState._mutable) {
            proxyState.value = cfg.value;
          }
          if (typeof cb === 'function') cb();
        },
        clear: (_opts, cb) => {
          metrics.proxyClearCalls++;
          if (typeof cb === 'function') cb();
        }
      }
    },
    privacy: {
      network: {
        webRTCIPHandlingPolicy: {
          get: (_o, cb) => cb({ value: 'default', levelOfControl: 'controllable_by_this_extension' }),
          set: (_o, cb) => cb && cb(),
          clear: (_o, cb) => cb && cb()
        },
        networkPredictionEnabled: {
          get: (_o, cb) => cb({ value: true, levelOfControl: 'controllable_by_this_extension' }),
          set: (_o, cb) => cb && cb(),
          clear: (_o, cb) => cb && cb()
        }
      }
    }
  };

  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    Date,
    URL,
    AbortController,
    crypto: {
      subtle: crypto.webcrypto && crypto.webcrypto.subtle
    },
    chrome: chromeMock,
    fetch: (url, opts) => {
      metrics.fetchUrls.push(String(url));
      return mockFetch(String(url), opts || {});
    }
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'privacy-gateway.js' });

  const pg = sandbox.PrivacyGateway.getInstance();
  pg._mockFetch = sandbox.fetch;
  pg.config.enabled = true;
  pg.config.failClosed = true;
  pg.config.transportMode = 'PRIVACY_RELAY';
  pg.config.relayHost = '127.0.0.1';
  pg.config.relayProxyPort = 18988;
  pg.config.relayControlPort = 18989;
  pg.ephemeralRelayToken = 'test-ephemeral-token-0123456789abcdef';
  return { pg, metrics, sandbox };
}

function makeHealthyCompanionStatus() {
  return {
    relayReady: true,
    localRelayReady: true,
    protectedEgressVerified: true,
    isHealthValid: true,
    lifecycleState: 'READY',
    health: 'HEALTHY',
    selectedEgressId: 'do-test-1',
    egressFingerprint: 'fp-test-001',
    totalNodes: 1,
    residentialProxySelected: false,
    egressIpMonitor: {
      digitalOcean: { configuredIp: '203.0.113.10', status: 'HEALTHY' },
      activeRoute: { route: 'DIGITALOCEAN', status: 'VERIFIED' }
    }
  };
}

function makeRes(status, body) {
  const isObj = typeof body === 'object' && body !== null;
  const textVal = isObj ? JSON.stringify(body) : String(body || '');
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => (isObj ? body : JSON.parse(textVal)),
    text: async () => textVal
  };
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}\n    ${err && err.stack ? err.stack : err}`);
  }
}

(async () => {
  console.log('=== PHASE-1B Proxy Ownership, 401/403/407/502 Truthfulness & 4-Extension Suite Tests ===');

  await test('1. All 4 extensions share byte-identical hardened modules/privacy-gateway.js', async () => {
    const baseHash = sha256File(AUTOFORM_GATEWAY);
    for (const ext of ['gmaps', 'bingmaps', 'localbusiness']) {
      const target = path.join(CANDIDATES_ROOT, ext, 'modules', 'privacy-gateway.js');
      assert.strictEqual(fs.existsSync(target), true, `Missing ${target}`);
      assert.strictEqual(sha256File(target), baseHash, `privacy-gateway.js drift in ${ext}`);
    }
  });

  await test('2. checkLiveEgressIp: controlled_by_other_extensions with matching 127.0.0.1:18988 fails closed (NOT VERIFIED)', async () => {
    const { pg, metrics } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_other_extensions',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] } }
      },
      mockFetch: async (url) => {
        if (url.includes('/status')) return makeRes(200, makeHealthyCompanionStatus());
        return makeRes(200, 'ip=203.0.113.55\n');
      }
    });
    const res = await pg.checkLiveEgressIp(true);
    assert.strictEqual(res.proxyOwnershipConflict, true);
    assert.strictEqual(res.protectedEgressVerified, false);
    assert.strictEqual(res.browserExit.status, 'PROXY_OWNED_BY_OTHER_EXTENSION');
    assert.strictEqual(res.activeRoute.status, 'OWNERSHIP_CONFLICT');
    assert.strictEqual(res.failureReason, 'PROXY_OWNED_BY_OTHER_EXTENSION');
    assert.strictEqual(pg.isPrivacyGateReady(), false);
    assert.strictEqual(metrics.proxySetCalls, 0, 'Must not try to steal proxy when owned by another extension');
    assert.strictEqual(metrics.fetchUrls.some(u => u.includes('cloudflare') || u.includes('ipify')), false, 'Canary must not run when proxy is owned by another extension');
  });

  await test('3. applyManagedProxy rejects controlled_by_other_extensions without calling chrome.proxy.settings.set', async () => {
    const { pg, metrics } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_other_extensions',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 } } }
      },
      mockFetch: async () => makeRes(200, { ok: true })
    });
    let errMsg = '';
    try {
      await pg.applyManagedProxy('HTTPS_PROXY', '127.0.0.1', 18988, ['<-loopback>']);
    } catch (e) {
      errMsg = e.message;
    }
    assert.ok(errMsg.includes('PROXY_OWNED_BY_OTHER_EXTENSION'), `Expected PROXY_OWNED_BY_OTHER_EXTENSION, got: ${errMsg}`);
    assert.strictEqual(metrics.proxySetCalls, 0);
  });

  await test('4. verifyAuthoritativeEgressEnforcement rejects controlled_by_other_extensions even on 127.0.0.1:18988', async () => {
    const { pg } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_other_extensions',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] } }
      },
      mockFetch: async (url) => url.includes('/status') ? makeRes(200, makeHealthyCompanionStatus()) : makeRes(200, 'ip=203.0.113.55\n')
    });
    const res = await pg.verifyAuthoritativeEgressEnforcement('TEST');
    assert.strictEqual(res.ready, false);
    assert.strictEqual(res.reason, 'PROXY_OWNED_BY_OTHER_EXTENSION');
    assert.strictEqual(res.levelOfControl, 'controlled_by_other_extensions');
    assert.strictEqual(pg.isPrivacyGateReady(), false);
  });

  await test('5. checkEgressContinuity rejects controlled_by_other_extensions', async () => {
    const { pg } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_other_extensions',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 } } }
      },
      mockFetch: async () => makeRes(200, makeHealthyCompanionStatus())
    });
    pg.isGateActive = true;
    pg.isGateReady = true;
    const res = await pg.checkEgressContinuity();
    assert.strictEqual(res.pass, false);
    assert.strictEqual(res.reason, 'PROXY_OWNED_BY_OTHER_EXTENSION');
  });

  await test('6. restoreOriginalSettings(keepEnforced=true) NEVER blindly sets isGateReady=true', async () => {
    const { pg, metrics } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_this_extension',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 } } }
      },
      mockFetch: async () => makeRes(200, makeHealthyCompanionStatus())
    });
    pg.config.keepPrivacyRelayEnforcedBetweenCampaigns = true;
    pg.isGateReady = true;
    pg.isGateActive = true;
    const out = await pg.restoreOriginalSettings();
    assert.strictEqual(pg.isGateReady, false, 'Must not leave isGateReady=true without fresh verification');
    assert.strictEqual(pg.isGateActive, false);
    assert.strictEqual(pg.failureReason, 'PRIVACY_GATE_REVERIFY_REQUIRED');
    assert.strictEqual(out.reverifyRequired, true);
    assert.strictEqual(metrics.proxyClearCalls, 0);
  });

  await test('7. restoreOriginalSettings({forceDirect:true}) under controlled_by_other_extensions NEVER calls clear/set', async () => {
    const { pg, metrics } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_other_extensions',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 } } }
      },
      mockFetch: async () => makeRes(200, {})
    });
    pg.hasCapturedOriginals = true;
    pg.originalSettings = { proxy: null, webrtc: null, networkPrediction: null };
    await pg.restoreOriginalSettings({ forceDirect: true });
    assert.strictEqual(metrics.proxyClearCalls, 0, 'Must NOT clear another extension proxy');
    assert.strictEqual(metrics.proxySetCalls, 0, 'Must NOT overwrite another extension proxy');
    assert.strictEqual(pg.isGateReady, false);
  });

  await test('8. restoreOriginalSettings({forceDirect:true}) under controlled_by_this_extension clears cleanly (positive control)', async () => {
    const { pg, metrics } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_this_extension',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 } } }
      },
      mockFetch: async () => makeRes(200, {})
    });
    pg.hasCapturedOriginals = true;
    pg.originalSettings = { proxy: null, webrtc: null, networkPrediction: null };
    await pg.restoreOriginalSettings({ forceDirect: true });
    assert.strictEqual(metrics.proxyClearCalls, 1);
  });

  await test('9. HTTP 401 UNAUTHORIZED distinct classification & fail-closed', async () => {
    const { pg } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_this_extension',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] } }
      },
      mockFetch: async (url) => url.includes('/status') ? makeRes(401, { error: 'UNAUTHORIZED' }) : makeRes(200, 'ip=203.0.113.55\n')
    });
    const mon = await pg.checkLiveEgressIp(true);
    assert.strictEqual(mon.relayAuthRequired, true);
    assert.strictEqual(mon.relayForbiddenOrigin, false);
    assert.strictEqual(mon.activeRoute.route, 'RELAY UNAUTH (401)');
    assert.strictEqual(mon.activeRoute.status, 'AUTH_REQUIRED');
    assert.strictEqual(mon.protectedEgressVerified, false);

    const auth = await pg.verifyAuthoritativeEgressEnforcement('TEST_401');
    assert.strictEqual(auth.ready, false);
    assert.strictEqual(auth.reason, 'PRIVACY_RELAY_UNAUTHORIZED');
  });

  await test('10. HTTP 403 FORBIDDEN_ORIGIN distinct classification (never collapsed to OFFLINE or auto-started)', async () => {
    const { pg, metrics } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_this_extension',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] } }
      },
      mockFetch: async (url) => {
        if (url.includes('/status')) return makeRes(403, { error: 'FORBIDDEN_ORIGIN' });
        if (url.includes('/health')) return makeRes(200, { ok: true, lifecycleState: 'READY' });
        return makeRes(200, 'ip=203.0.113.55\n');
      }
    });
    const mon = await pg.checkLiveEgressIp(true);
    assert.strictEqual(mon.relayForbiddenOrigin, true);
    assert.strictEqual(mon.relayAuthRequired, false);
    assert.strictEqual(mon.activeRoute.route, 'RELAY FORBIDDEN (403)');
    assert.strictEqual(mon.activeRoute.status, 'FORBIDDEN_ORIGIN');
    assert.strictEqual(mon.protectedEgressVerified, false);
    assert.strictEqual(mon.failureReason, 'PRIVACY_RELAY_FORBIDDEN_ORIGIN');

    const pre = await pg.runPreflight({ autoStart: true });
    assert.strictEqual(pre.ready, false);
    assert.strictEqual(pre.failureReason, 'PRIVACY_RELAY_FORBIDDEN_ORIGIN');
    assert.strictEqual(pre.directFallbackBlocked, 'BLOCKED');
    assert.strictEqual(metrics.nativeCalls.some(c => c.msg && c.msg.action === 'START'), false, 'Must not auto-start Companion on HTTP 403');

    const lc = await pg.probeRelayLifecycle(false);
    assert.strictEqual(lc.ok, false);
    assert.strictEqual(lc.lifecycleState, 'FORBIDDEN');
    assert.strictEqual(lc.reason, 'PRIVACY_RELAY_FORBIDDEN_ORIGIN');

    const auth = await pg.verifyAuthoritativeEgressEnforcement('TEST_403');
    assert.strictEqual(auth.ready, false);
    assert.strictEqual(auth.reason, 'PRIVACY_RELAY_FORBIDDEN_ORIGIN');
  });

  await test('11. HTTP 407 PROXY_AUTH_REQUIRED distinct classification & fail-closed', async () => {
    const { pg } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_this_extension',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] } }
      },
      mockFetch: async (url) => url.includes('/status') ? makeRes(200, makeHealthyCompanionStatus()) : makeRes(407, 'Proxy Auth Required')
    });
    const mon = await pg.checkLiveEgressIp(true);
    assert.strictEqual(mon.browserExit.status, 'BLOCKED_HTTP_407');
    assert.strictEqual(mon.activeRoute.status, 'BLOCKED_HTTP_407');
    assert.strictEqual(mon.protectedEgressVerified, false);
    assert.strictEqual(mon.failureReason, 'PROXY_AUTH_REQUIRED_407');

    const auth = await pg.verifyAuthoritativeEgressEnforcement('TEST_407');
    assert.strictEqual(auth.ready, false);
    assert.strictEqual(auth.reason, 'PROXY_AUTH_REQUIRED_407');
  });

  await test('12. HTTP 502 BAD_GATEWAY distinct classification on both control plane & canary', async () => {
    const { pg: pgCtrl } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_this_extension',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] } }
      },
      mockFetch: async (url) => url.includes('/status') ? makeRes(502, 'Bad Gateway') : makeRes(200, 'ip=203.0.113.55\n')
    });
    const monCtrl = await pgCtrl.checkLiveEgressIp(true);
    assert.strictEqual(monCtrl.relayBadGateway, true);
    assert.strictEqual(monCtrl.activeRoute.status, 'BAD_GATEWAY');
    assert.strictEqual(monCtrl.protectedEgressVerified, false);

    const { pg: pgCanary } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_this_extension',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] } }
      },
      mockFetch: async (url) => url.includes('/status') ? makeRes(200, makeHealthyCompanionStatus()) : makeRes(502, 'Bad Gateway')
    });
    const monCanary = await pgCanary.checkLiveEgressIp(true);
    assert.strictEqual(monCanary.browserExit.status, 'BLOCKED_HTTP_502');
    assert.strictEqual(monCanary.activeRoute.status, 'BLOCKED_HTTP_502');
    assert.strictEqual(monCanary.protectedEgressVerified, false);

    const auth = await pgCanary.verifyAuthoritativeEgressEnforcement('TEST_502');
    assert.strictEqual(auth.ready, false);
    assert.strictEqual(auth.reason, 'HTTP_502_BAD_GATEWAY');
  });

  await test('13. Positive Control: controlled_by_this_extension + 200 Companion + 200 Canary -> BROWSER_VERIFIED & READY', async () => {
    const { pg } = loadGatewayInstance({
      proxyState: {
        levelOfControl: 'controlled_by_this_extension',
        value: { mode: 'fixed_servers', rules: { singleProxy: { host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] } }
      },
      mockFetch: async (url) => url.includes('/status') ? makeRes(200, makeHealthyCompanionStatus()) : makeRes(200, 'ip=203.0.113.55\n')
    });
    const mon = await pg.checkLiveEgressIp(true);
    assert.strictEqual(mon.proxyOwnershipConflict, false);
    assert.strictEqual(mon.browserExit.status, 'BROWSER_VERIFIED');
    assert.strictEqual(mon.activeRoute.status, 'VERIFIED');
    assert.strictEqual(mon.protectedEgressVerified, true);

    const auth = await pg.verifyAuthoritativeEgressEnforcement('TEST_OK');
    assert.strictEqual(auth.ready, true);
    assert.strictEqual(pg.isPrivacyGateReady(), true);
  });

  await test('14. All 4 manifests match owner-approved fixed Chrome Extension IDs & required permissions', async () => {
    const manifests = {
      autoform: path.join(REPO_ROOT, 'extension', 'manifest.json'),
      gmaps: path.join(CANDIDATES_ROOT, 'gmaps', 'manifest.json'),
      bingmaps: path.join(CANDIDATES_ROOT, 'bingmaps', 'manifest.json'),
      localbusiness: path.join(CANDIDATES_ROOT, 'localbusiness', 'manifest.json')
    };
    for (const [k, mp] of Object.entries(manifests)) {
      const m = JSON.parse(fs.readFileSync(mp, 'utf8').replace(/^\uFEFF/, ''));
      assert.ok(m.key, `${k} manifest missing fixed key`);
      const derived = deriveChromeExtensionId(m.key);
      assert.strictEqual(derived, EXPECTED_IDS[k], `${k} ID mismatch: got ${derived}`);
      for (const perm of ['proxy', 'privacy', 'nativeMessaging', 'webRequest', 'webRequestAuthProvider']) {
        assert.ok((m.permissions || []).includes(perm), `${k} missing permission ${perm}`);
      }
      if (k !== 'autoform') {
        assert.ok((m.permissions || []).includes('downloads'), `${k} missing downloads permission`);
        assert.ok((m.permissions || []).includes('webNavigation'), `${k} missing webNavigation permission`);
      }
    }
    const lbM = JSON.parse(fs.readFileSync(manifests.localbusiness, 'utf8').replace(/^\uFEFF/, ''));
    assert.strictEqual(lbM.version, '1.2.61');
    assert.deepStrictEqual(lbM.content_scripts[0].js, [
      'translations.js',
      'business_dictionaries.js',
      'global_blacklist.js',
      'language_filters.js',
      'noise_dictionary.js',
      'business_filters.js',
      'content.js'
    ]);
  });

  await test('15. Zero security-token.json files anywhere in Git worktree', async () => {
    const found = [];
    function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === '.git' || e.name === 'node_modules') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.toLowerCase() === 'security-token.json') found.push(p);
      }
    }
    walk(REPO_ROOT);
    assert.deepStrictEqual(found, [], `Found forbidden security-token.json in git repo: ${found.join(', ')}`);
  });

  await test('16. HTML 0 duplicate IDs & 100% privacy-ui.js DOM coverage across GMaps/BingMaps/LocalBusiness', async () => {
    const pairs = [
      { name: 'gmaps', html: path.join(CANDIDATES_ROOT, 'gmaps', 'sidepanel.html'), ui: path.join(CANDIDATES_ROOT, 'gmaps', 'modules', 'privacy-ui.js') },
      { name: 'bingmaps', html: path.join(CANDIDATES_ROOT, 'bingmaps', 'sidepanel.html'), ui: path.join(CANDIDATES_ROOT, 'bingmaps', 'privacy-ui.js') },
      { name: 'localbusiness', html: path.join(CANDIDATES_ROOT, 'localbusiness', 'popup.html'), ui: path.join(CANDIDATES_ROOT, 'localbusiness', 'privacy-ui.js') }
    ];
    for (const { name, html, ui } of pairs) {
      const htmlText = fs.readFileSync(html, 'utf8');
      const uiText = fs.readFileSync(ui, 'utf8');
      const idCounts = new Map();
      for (const m of htmlText.matchAll(/\bid="([^"]+)"/g)) {
        idCounts.set(m[1], (idCounts.get(m[1]) || 0) + 1);
      }
      const dups = [...idCounts.entries()].filter(([, c]) => c > 1).map(([id]) => id);
      assert.deepStrictEqual(dups, [], `${name} has duplicate HTML IDs: ${dups.join(', ')}`);

      const missing = [];
      for (const m of uiText.matchAll(/(?:getElementById|\bel)\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g)) {
        const refId = m[1];
        if (!idCounts.has(refId)) missing.push(refId);
      }
      assert.deepStrictEqual([...new Set(missing)], [], `${name} privacy-ui.js references missing HTML IDs: ${missing.join(', ')}`);
      assert.ok(uiText.includes('FORBIDDEN (403)'), `${name} privacy-ui.js missing 403 UI label`);
      assert.ok(uiText.includes('PROXY CONFLICT') || uiText.includes('PROXY OWNED BY OTHER EXTENSION'), `${name} privacy-ui.js missing proxy conflict UI label`);
    }
  });

  await test('17. Regression anchors preserved across GMaps, BingMaps, LocalBusiness', async () => {
    const gmManifest = JSON.parse(fs.readFileSync(path.join(CANDIDATES_ROOT, 'gmaps', 'manifest.json'), 'utf8'));
    assert.strictEqual(gmManifest.version, '1.1.63');
    assert.ok(gmManifest.content_scripts[0].matches.length >= 190, 'GMaps domain matches unexpectedly shrunk');
    assert.ok(fs.readFileSync(path.join(CANDIDATES_ROOT, 'gmaps', 'background.js'), 'utf8').includes('startEmailCheck'));

    const bmManifest = JSON.parse(fs.readFileSync(path.join(CANDIDATES_ROOT, 'bingmaps', 'manifest.json'), 'utf8'));
    assert.strictEqual(bmManifest.version, '1.2.1');
    assert.ok(fs.existsSync(path.join(CANDIDATES_ROOT, 'bingmaps', 'global_blacklist.js')));
    assert.ok(fs.readFileSync(path.join(CANDIDATES_ROOT, 'bingmaps', 'background.js'), 'utf8').includes('startEmailCheck'));

    const lbBg = fs.readFileSync(path.join(CANDIDATES_ROOT, 'localbusiness', 'background.js'), 'utf8');
    assert.ok(lbBg.includes('chrome.webNavigation.onErrorOccurred'), 'LocalBusiness missing webNavigation.onErrorOccurred guard');
    assert.ok(lbBg.includes('startPrivacyRelayWatchdog'), 'LocalBusiness missing active-run watchdog');
  });

  await test('18. Zero security-token.json exposure in web_accessible_resources across all 4 manifests', async () => {
    const manifests = [
      path.join(REPO_ROOT, 'extension', 'manifest.json'),
      path.join(CANDIDATES_ROOT, 'gmaps', 'manifest.json'),
      path.join(CANDIDATES_ROOT, 'bingmaps', 'manifest.json'),
      path.join(CANDIDATES_ROOT, 'localbusiness', 'manifest.json')
    ];
    for (const mp of manifests) {
      const m = JSON.parse(fs.readFileSync(mp, 'utf8').replace(/^\uFEFF/, ''));
      const war = JSON.stringify(m.web_accessible_resources || []);
      assert.strictEqual(/security-token\.json/i.test(war), false, `Manifest still exposes security-token.json in web_accessible_resources: ${mp}`);
    }
  });

  await test('19. No 50ms runaway crash loop, no silent uninstallSelf, and no content-script token fetch across 3 collectors', async () => {
    for (const ext of ['gmaps', 'bingmaps', 'localbusiness']) {
      const dir = path.join(CANDIDATES_ROOT, ext);
      for (const f of ['background.js', 'content.js', 'popup.js', 'sidepanel.js']) {
        const fp = path.join(dir, f);
        if (!fs.existsSync(fp)) continue;
        const txt = fs.readFileSync(fp, 'utf8');
        assert.strictEqual(txt.includes('setInterval(blockError, 50)'), false, `${ext}/${f} still contains 50ms crash loop`);
        assert.strictEqual(txt.includes('uninstallSelf'), false, `${ext}/${f} still contains silent uninstallSelf`);
        if (f === 'content.js') {
          assert.strictEqual(txt.includes("getURL('security-token.json')"), false, `${ext}/content.js must not directly fetch security-token.json`);
        }
      }
    }
  });

  await test('20. Runtime VM: Background SW secure lock handles missing/invalid token fail-closed without crash loop or uninstallSelf', async () => {
    const bgSrc = fs.readFileSync(path.join(CANDIDATES_ROOT, 'gmaps', 'background.js'), 'utf8');
    const endIdx = bgSrc.indexOf('// ─── END XPIDER EXCLUSIVE SECURE LOCK');
    assert.ok(endIdx > 0, 'Lock block marker not found');
    const lockBlock = bgSrc.slice(0, endIdx);

    async function runLockBlock(fetchResult) {
      let intervalCalls = 0;
      let listener = null;
      const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setInterval: () => { intervalCalls++; return 1; },
        fetch: async () => fetchResult,
        chrome: {
          runtime: {
            getURL: (p) => `chrome-extension://cpfhndadffgodcbbckeanecgmcflelji/${p}`,
            onMessage: { addListener: (fn) => { listener = fn; } }
          }
        }
      };
      vm.createContext(sandbox);
      vm.runInContext(lockBlock, sandbox);
      const resp = await new Promise((resolve) => {
        const keepOpen = listener({ action: 'xpider-check-security-status' }, {}, resolve);
        assert.strictEqual(keepOpen, true);
      });
      return { resp, intervalCalls };
    }

    // Missing token (HTTP 404)
    const missing = await runLockBlock({ ok: false, status: 404, json: async () => ({}) });
    assert.strictEqual(missing.resp.verified, false);
    assert.strictEqual(missing.resp.locked, true);
    assert.strictEqual(missing.resp.reason, 'SECURITY_TOKEN_HTTP_404');
    assert.strictEqual(missing.intervalCalls, 0);

    // Invalid token payload
    const invalid = await runLockBlock({ ok: true, status: 200, json: async () => ({ token: 'WRONG_TOKEN' }) });
    assert.strictEqual(invalid.resp.verified, false);
    assert.strictEqual(invalid.resp.locked, true);
    assert.strictEqual(invalid.resp.reason, 'SECURITY_TOKEN_MISMATCH');
    assert.strictEqual(invalid.intervalCalls, 0);
  });

  await test('21. Runtime VM: Content script secure lock fails closed cleanly without crash loop when SW rejects', async () => {
    const cSrc = fs.readFileSync(path.join(CANDIDATES_ROOT, 'bingmaps', 'content.js'), 'utf8');
    const endIdx = cSrc.indexOf('// ─── END XPIDER EXCLUSIVE SECURE LOCK');
    assert.ok(endIdx > 0);
    const lockBlock = cSrc.slice(0, endIdx);

    let intervalCalls = 0;
    const winObj = {};
    const sandbox = {
      window: winObj,
      console: { log: () => {}, warn: () => {}, error: () => {} },
      setTimeout,
      clearTimeout,
      setInterval: () => { intervalCalls++; return 1; },
      chrome: {
        runtime: {
          lastError: null,
          sendMessage: (_msg, cb) => cb({ verified: false, locked: true, reason: 'SECURITY_TOKEN_MISMATCH' })
        }
      }
    };
    vm.createContext(sandbox);
    vm.runInContext(lockBlock, sandbox);
    assert.strictEqual(winObj.__XPIDER_SECURE_LOCKED__, true);
    assert.strictEqual(winObj.__XPIDER_SECURE_LOCK_REASON__, 'SECURITY_TOKEN_MISMATCH');
    assert.strictEqual(intervalCalls, 0);
  });

  console.log(`\n=== SUMMARY: ${passed}/${passed + failed} passed, ${failed} failed ===`);
  process.exit(failed === 0 ? 0 : 1);
})();
