#!/usr/bin/env node
/**
 * RC28 Regression Suite — Multi-Extension Cooperative Privacy Proxy Protocol (XPIDER_COOP_PROXY_V1)
 *
 * Verifies:
 * 1. Canonical 7-state Chrome proxy ownership classification (OWNED_RELAY, SHARED_XPIDER_RELAY,
 *    OTHER_EXTENSION_DIRECT_LOCK, CONFLICT_FOREIGN_PROXY, NOT_CONTROLLABLE, FREE_DIRECT_OR_SYSTEM, unsafe bypass).
 * 2. Zero-Hoard Disconnect: BOTH PrivacyGateway.restoreOriginalSettings() and background DISCONNECT_RESIDENTIAL_PROXY
 *    call chrome.proxy.settings.clear({ scope: 'regular' }) and NEVER set({ value: { mode: 'direct' } }).
 * 3. Shared Relay Coexistence: sibling XPIDER extension holding 127.0.0.1:18988 + valid 18989 bypass
 *    works seamlessly without red conflict error across PrivacyGateway & background CONNECT / GET_STATE.
 * 4. Fail-Closed Security & Cooperative Release Handoff:
 *    - Foreign proxy (e.g. 10.0.0.9:3128) strictly fails closed.
 *    - Stale direct lock (mode='direct') triggers XPIDER_COOP_PROXY_RELEASE ('CLAIM_RELAY'); when sibling
 *      clears its lock, XPIDER connects cleanly; if legacy peer does not release, fails closed with exact reason.
 *    - Disconnect when legacy peer holds mode='direct' reports browserIsDirect=true & blockingConflict=false.
 * 5. Incoming chrome.runtime.onMessageExternal (XPIDER_COOP_PROXY_V1):
 *    - Rejects malformed/web/self senders, answers PING, protects active campaign on CLAIM_RELAY,
 *      releases proxy cleanly via clear() on idle CLAIM_RELAY and pauses+clears on USER_DISCONNECT.
 * 6. Real Companion PrivacyRelayService (ephemeral loopback ports):
 *    - Multi-origin CORS allows all 4 official suite IDs + custom XPIDER_ALLOWED_EXT_IDS 5th extension,
 *      rejects rogue extensions & web origins with 403 FORBIDDEN_ORIGIN.
 *    - GET /proxy-coordination/state, POST /proxy-coordination/intent (401 w/o Bearer, 200 w/ Bearer,
 *      registers knownPeerIds WITHOUT expanding static CORS allowedOrigins), and GET /health coordination block.
 * 7. Source & Guide integrity: popup.js multi-state UI wiring, zero set({ mode: 'direct' }) in background/gateway,
 *    and docs/XPIDER_MULTI_EXTENSION_PROXY_COOP_GUIDE.md present.
 *
 * Zero external dependencies, zero live sends, zero modification to live host relay (18988/18989).
 */
'use strict';

// Isolate tests from host %LOCALAPPDATA%\XPIDER_Privacy_Relay\.local_credentials.json
process.env.XPIDER_DISABLE_GLOBAL_CRED_STORE = '1';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension');
const PRIVACY_GATEWAY_PATH = path.join(EXT_DIR, 'modules', 'privacy-gateway.js');
const BACKGROUND_PATH = path.join(EXT_DIR, 'background.js');
const POPUP_PATH = path.join(EXT_DIR, 'popup.js');
const COOP_GUIDE_PATH = path.join(ROOT, 'docs', 'XPIDER_MULTI_EXTENSION_PROXY_COOP_GUIDE.md');

const PrivacyGateway = require(PRIVACY_GATEWAY_PATH);
const { PrivacyRelayService } = require(path.join(ROOT, 'companion', 'privacy-relay-service.js'));

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    results.push({ name, pass: false, error: err.message });
    console.error(`❌ FAIL: ${name}\n   ${err && err.stack ? err.stack : err}`);
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function httpReq({ port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, raw: data, json });
      });
    });
    req.on('error', reject);
    if (body !== null) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function loadRealBackgroundHarness(opts = {}) {
  const storageDb = { ...(opts.initialStorage || {}) };
  let proxyStack = {
    levelOfControl: opts.initialLevelOfControl || 'controllable_by_this_extension',
    value: opts.initialProxyValue || { mode: 'system' }
  };
  const proxySetCalls = [];
  const proxyClearCalls = [];
  const webrtcClearCalls = [];
  const netPredClearCalls = [];
  const externalMessagesSent = [];
  const externalListeners = [];
  const internalListeners = [];

  const selfId = 'ldlijlaccfeelfdhgnjbibniocefckjj';
  const siblingPeerBehavior = opts.siblingPeerBehavior || null;

  const mockStorage = {
    get(keys, cb) {
      let out = {};
      if (keys == null) out = { ...storageDb };
      else if (typeof keys === 'string') { if (keys in storageDb) out[keys] = storageDb[keys]; }
      else if (Array.isArray(keys)) { for (const k of keys) if (k in storageDb) out[k] = storageDb[k]; }
      else { for (const [k, def] of Object.entries(keys)) out[k] = k in storageDb ? storageDb[k] : def; }
      if (typeof cb === 'function') cb(out);
      return Promise.resolve(out);
    },
    set(obj, cb) {
      Object.assign(storageDb, obj || {});
      if (typeof cb === 'function') cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete storageDb[k];
      if (typeof cb === 'function') cb();
      return Promise.resolve();
    }
  };

  const chromeMock = {
    storage: { local: mockStorage, onChanged: { addListener: () => {} } },
    privacy: {
      network: {
        webRTCIPHandlingPolicy: {
          get: (_d, cb) => { if (cb) cb({ value: 'default' }); },
          set: (_d, cb) => { if (cb) cb(); },
          clear: (d, cb) => { webrtcClearCalls.push(d); if (cb) cb(); }
        },
        networkPredictionEnabled: {
          get: (_d, cb) => { if (cb) cb({ value: true }); },
          set: (_d, cb) => { if (cb) cb(); },
          clear: (d, cb) => { netPredClearCalls.push(d); if (cb) cb(); }
        }
      }
    },
    proxy: {
      settings: {
        onChange: { addListener: () => {} },
        get: (_d, cb) => {
          if (cb) cb(JSON.parse(JSON.stringify(proxyStack)));
        },
        set: (details, cb) => {
          proxySetCalls.push(JSON.parse(JSON.stringify(details)));
          // Real Chrome behavior: if another higher-precedence extension owns proxy, set() stores our layer
          // underneath without overriding effective levelOfControl / value!
          if (proxyStack.levelOfControl !== 'controlled_by_other_extensions' && proxyStack.levelOfControl !== 'not_controllable') {
            proxyStack = { levelOfControl: 'controlled_by_this_extension', value: JSON.parse(JSON.stringify(details.value)) };
          }
          if (cb) cb();
        },
        clear: (details, cb) => {
          proxyClearCalls.push(details);
          if (proxyStack.levelOfControl === 'controlled_by_this_extension') {
            proxyStack = { levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } };
          }
          if (cb) cb();
        }
      }
    },
    runtime: {
      id: selfId,
      lastError: null,
      getManifest: () => ({ version: '7.1.0', manifest_version: 3 }),
      getURL: (p) => `chrome-extension://${selfId}/${p}`,
      onMessage: { addListener: (fn) => internalListeners.push(fn) },
      onMessageExternal: { addListener: (fn) => externalListeners.push(fn) },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      sendMessage: (arg1, arg2, arg3) => {
        // Cross-extension sendMessage(peerExtId, msg, cb)
        if (typeof arg1 === 'string' && arg2 && typeof arg2 === 'object') {
          const peerId = arg1;
          const msg = arg2;
          const cb = typeof arg3 === 'function' ? arg3 : null;
          externalMessagesSent.push({ peerId, msg });
          if (siblingPeerBehavior) {
            const resp = siblingPeerBehavior(peerId, msg, {
              releaseSiblingLock: () => {
                proxyStack = { levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } };
              }
            });
            if (cb) setTimeout(() => cb(resp), 5);
            return Promise.resolve(resp);
          }
          if (cb) setTimeout(() => cb({ ok: false, released: false }), 5);
          return Promise.resolve({ ok: false, released: false });
        }
        // Regular internal runtime.sendMessage(msg, cb)
        if (typeof arg2 === 'function') arg2({ ok: true });
        return Promise.resolve({ ok: true });
      }
    },
    tabs: {
      query: async () => [],
      create: async (o) => ({ id: 1, url: o?.url || '' }),
      remove: async () => {},
      get: async (id) => ({ id, url: 'about:blank' }),
      update: async (id, o) => ({ id, ...o }),
      sendMessage: async () => ({ ok: true }),
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: () => {} }
    },
    windows: { getAll: async () => [], update: async () => {} },
    alarms: { create: () => {}, clear: () => {}, clearAll: () => {}, onAlarm: { addListener: () => {} } },
    sidePanel: { setPanelBehavior: async () => {} },
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
    scripting: { executeScript: async () => [] }
  };

  const sandbox = {
    chrome: chromeMock,
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    URL, URLSearchParams, Set, Map, Promise, Date, Math, JSON, RegExp, Error, TypeError,
    Object, Array, String, Number, Boolean, AbortController, setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    importScripts: (...scripts) => {
      for (const s of scripts) {
        const rel = String(s).replace(/^\.?\//, '');
        const fullPath = path.join(EXT_DIR, rel);
        if (fs.existsSync(fullPath)) {
          vm.runInContext(fs.readFileSync(fullPath, 'utf8'), ctx, { filename: fullPath });
        }
      }
    }
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(BACKGROUND_PATH, 'utf8'), ctx, { filename: BACKGROUND_PATH });

  // Stub companion calls on live PrivacyGateway instance inside sandbox for deterministic offline testing
  const pg = ctx.PrivacyGateway.getInstance();
  pg.ensureRelayActive = async () => ({ active: true });
  pg.toggleResidentialProxy = async (enabled) => ({
    success: true,
    residentialProxySelected: Boolean(enabled),
    residentialDisabledByOwner: !enabled,
    credentialsPreserved: true,
    verification: { verified: Boolean(enabled), status: enabled ? 'EGRESS_VERIFIED' : 'OFF_BY_OWNER' }
  });
  pg.queryRelayStatus = async () => ({
    success: true,
    status: {
      relayReady: true,
      health: 'HEALTHY',
      selectedEgressId: 'do-egress-tor1',
      egressFingerprint: 'fp_test_ok',
      residentialProxySelected: false
    }
  });
  pg.probeProxyCanary = async () => ({ success: true, status: 200, observedIp: '203.0.113.42', endpoint: 'mock-canary' });
  pg.checkLiveEgressIp = async () => ({ activeRoute: { route: 'DECODO', status: 'VERIFIED' }, browserExit: { status: 'BROWSER_VERIFIED' } });
  pg.runPreflight = async () => ({ ready: pg.config.enabled !== false, mode: pg.config.transportMode });

  const dispatchInternal = (msg) => new Promise((resolve) => {
    const listener = ctx.__dispatchBackgroundMessage || internalListeners[0];
    let done = false;
    const sendResponse = (res) => { if (!done) { done = true; resolve(res); } };
    const ret = listener(msg, { tab: { id: 1 } }, sendResponse);
    if (ret !== true && !done) resolve(undefined);
  });

  const dispatchExternal = (msg, sender) => new Promise((resolve) => {
    const listener = externalListeners[0] || ctx.handleExternalCooperativeProxyMessage;
    let done = false;
    const sendResponse = (res) => { if (!done) { done = true; resolve(res); } };
    const ret = listener(msg, sender, sendResponse);
    if (ret !== true && !done) resolve(undefined);
  });

  return {
    ctx, pg, storageDb, proxySetCalls, proxyClearCalls, webrtcClearCalls, netPredClearCalls,
    externalMessagesSent, dispatchInternal, dispatchExternal,
    getProxyStack: () => proxyStack,
    setProxyStack: (next) => { proxyStack = next; }
  };
}

(async () => {
  // ── TEST 1: Canonical 7-state classifier ──
  await runTest('1. PrivacyGateway.classifyBrowserProxyDetails accurately classifies all 7 Chrome proxy ownership states', () => {
    const goodRelayVal = {
      mode: 'fixed_servers',
      rules: {
        singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 },
        bypassList: ['<-loopback>', '127.0.0.1:18989', '127.0.0.1:18990']
      }
    };

    const owned = PrivacyGateway.classifyBrowserProxyDetails({ levelOfControl: 'controlled_by_this_extension', value: goodRelayVal });
    assert.strictEqual(owned.ownershipStatus, 'OWNED_RELAY');
    assert.strictEqual(owned.blockingConflict, false);
    assert.strictEqual(owned.sharedRelayBySibling, false);

    const shared = PrivacyGateway.classifyBrowserProxyDetails({ levelOfControl: 'controlled_by_other_extensions', value: goodRelayVal });
    assert.strictEqual(shared.ownershipStatus, 'SHARED_XPIDER_RELAY');
    assert.strictEqual(shared.sharedRelayBySibling, true);
    assert.strictEqual(shared.blockingConflict, false);
    assert.strictEqual(shared.pointsToXpiderRelay, true);
    assert.strictEqual(shared.hasSafeControlBypass, true);

    const directLock = PrivacyGateway.classifyBrowserProxyDetails({ levelOfControl: 'controlled_by_other_extensions', value: { mode: 'direct' } });
    assert.strictEqual(directLock.ownershipStatus, 'OTHER_EXTENSION_DIRECT_LOCK');
    assert.strictEqual(directLock.blockingConflict, true);
    assert.strictEqual(directLock.browserIsDirect, true);

    const foreign = PrivacyGateway.classifyBrowserProxyDetails({
      levelOfControl: 'controlled_by_other_extensions',
      value: { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '10.99.0.5', port: 8080 } } }
    });
    assert.strictEqual(foreign.ownershipStatus, 'CONFLICT_FOREIGN_PROXY');
    assert.strictEqual(foreign.blockingConflict, true);
    assert.strictEqual(foreign.foreignProxySummary, 'fixed_servers 10.99.0.5:8080');

    const policyLocked = PrivacyGateway.classifyBrowserProxyDetails({ levelOfControl: 'not_controllable', value: { mode: 'pac_script' } });
    assert.strictEqual(policyLocked.ownershipStatus, 'NOT_CONTROLLABLE');
    assert.strictEqual(policyLocked.blockingConflict, true);

    const freeSys = PrivacyGateway.classifyBrowserProxyDetails({ levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } });
    assert.strictEqual(freeSys.ownershipStatus, 'FREE_DIRECT_OR_SYSTEM');
    assert.strictEqual(freeSys.blockingConflict, false);
    assert.strictEqual(freeSys.browserIsDirect, true);

    // Unsafe bypass ordering (18989 before <-loopback>) MUST NOT be accepted as safe SHARED_XPIDER_RELAY
    const badBypass = PrivacyGateway.classifyBrowserProxyDetails({
      levelOfControl: 'controlled_by_other_extensions',
      value: {
        mode: 'fixed_servers',
        rules: {
          singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 },
          bypassList: ['127.0.0.1:18989', '<-loopback>']
        }
      }
    });
    assert.strictEqual(badBypass.hasSafeControlBypass, false);
    assert.strictEqual(badBypass.ownershipStatus, 'CONFLICT_FOREIGN_PROXY');
  });

  // ── TEST 2: Zero-Hoard Disconnect (clear() ONLY, ZERO set({ mode: 'direct' })) ──
  await runTest('2. DISCONNECT_RESIDENTIAL_PROXY & restoreOriginalSettings call clear() and NEVER hoard Chrome proxy with set({ mode: direct })', async () => {
    const h = loadRealBackgroundHarness({
      initialLevelOfControl: 'controlled_by_this_extension',
      initialProxyValue: {
        mode: 'fixed_servers',
        rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] }
      }
    });
    h.pg.hasCapturedOriginals = true;
    h.pg.originalSettings.proxy = { mode: 'direct' };

    const res = await h.dispatchInternal({ action: 'DISCONNECT_RESIDENTIAL_PROXY' });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.disconnected, true);
    assert.strictEqual(res.browserIsDirect, true);
    assert.strictEqual(res.blockingConflict, false);
    assert.strictEqual(res.controlledByOtherExtension, false);
    assert.strictEqual(res.levelOfControl, 'controllable_by_this_extension');
    assert.ok(h.proxyClearCalls.length >= 1, 'Must call chrome.proxy.settings.clear({ scope: regular })');
    const directSetCalls = h.proxySetCalls.filter(c => c && c.value && (c.value.mode === 'direct' || c.value.mode === 'system'));
    assert.strictEqual(directSetCalls.length, 0, 'Must NEVER call chrome.proxy.settings.set({ value: { mode: direct|system } })');
    assert.ok(h.webrtcClearCalls.length >= 1, 'Must release webRTCIPHandlingPolicy via clear()');
    assert.ok(h.netPredClearCalls.length >= 1, 'Must release networkPredictionEnabled via clear()');
    // Must also have broadcast cooperative release to sibling extensions
    assert.ok(h.externalMessagesSent.some(m => m.msg && m.msg.action === 'XPIDER_COOP_PROXY_RELEASE' && m.msg.reason === 'USER_DISCONNECT'));
  });

  // ── TEST 3: Sibling XPIDER Extension Holding 127.0.0.1:18988 Coexistence ──
  await runTest('3. Sibling extension holding 127.0.0.1:18988 coexists seamlessly as SHARED_XPIDER_RELAY (zero false conflict)', async () => {
    const siblingRelay = {
      mode: 'fixed_servers',
      rules: {
        singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 },
        bypassList: ['<-loopback>', '127.0.0.1:18989', '127.0.0.1:18990']
      }
    };
    const h = loadRealBackgroundHarness({
      initialLevelOfControl: 'controlled_by_other_extensions',
      initialProxyValue: siblingRelay
    });

    const connRes = await h.dispatchInternal({ action: 'CONNECT_RESIDENTIAL_PROXY', enabled: true, verifyNow: true });
    assert.strictEqual(connRes.success, true);
    assert.strictEqual(connRes.connected, true);
    assert.strictEqual(connRes.ownershipStatus, 'SHARED_XPIDER_RELAY');
    assert.strictEqual(connRes.sharedRelayBySibling, true);
    assert.strictEqual(connRes.blockingConflict, false);
    assert.strictEqual(connRes.controlledByOtherExtension, false, 'Non-blocking shared relay must NOT trigger red conflict banner');

    // Authoritative egress enforcement must ALSO pass with sibling holding exact 127.0.0.1:18988 + live companion + canary
    const enfRes = await h.pg.verifyAuthoritativeEgressEnforcement('CAMPAIGN_TEST');
    assert.strictEqual(enfRes.ready, true, `Expected authoritative egress ready=true under SHARED_XPIDER_RELAY, got ${JSON.stringify(enfRes)}`);

    const stateRes = await h.dispatchInternal({ action: 'GET_PROXY_CONTROL_STATE' });
    assert.strictEqual(stateRes.connected, true);
    assert.strictEqual(stateRes.sharedRelayBySibling, true);
    assert.strictEqual(stateRes.blockingConflict, false);
  });

  // ── TEST 4: Cooperative Handoff Releases Stale Direct Lock + Foreign Proxy Still Fails Closed ──
  await runTest('4. Cooperative release unlocks stale sibling direct lock on Connect while foreign proxies strictly fail closed', async () => {
    // 4a: Cooperative sibling holding stale mode='direct' releases immediately on CLAIM_RELAY -> XPIDER connects!
    const hCoop = loadRealBackgroundHarness({
      initialLevelOfControl: 'controlled_by_other_extensions',
      initialProxyValue: { mode: 'direct' },
      siblingPeerBehavior: (peerId, msg, ctrl) => {
        if (msg.action === 'XPIDER_COOP_PROXY_RELEASE' && peerId === 'cpfhndadffgodcbbckeanecgmcflelji') {
          ctrl.releaseSiblingLock();
          return { ok: true, released: true, protocol: 'XPIDER_COOP_PROXY_V1' };
        }
        return { ok: false, released: false };
      }
    });
    const connOk = await hCoop.dispatchInternal({ action: 'CONNECT_RESIDENTIAL_PROXY', enabled: true, verifyNow: true });
    assert.strictEqual(connOk.success, true);
    assert.strictEqual(connOk.connected, true);
    assert.strictEqual(connOk.ownershipStatus, 'OWNED_RELAY');
    assert.strictEqual(connOk.blockingConflict, false);

    // 4b: Un-updated legacy sibling refuses to release mode='direct'
    const hLegacy = loadRealBackgroundHarness({
      initialLevelOfControl: 'controlled_by_other_extensions',
      initialProxyValue: { mode: 'direct' }
    });
    // On Disconnect -> browser IS already direct (blockingConflict=false, browserIsDirect=true!)
    const disLegacy = await hLegacy.dispatchInternal({ action: 'DISCONNECT_RESIDENTIAL_PROXY' });
    assert.strictEqual(disLegacy.success, true);
    assert.strictEqual(disLegacy.browserIsDirect, true);
    assert.strictEqual(disLegacy.blockingConflict, false);
    assert.strictEqual(disLegacy.ownershipStatus, 'OTHER_EXTENSION_DIRECT_LOCK');
    // On Connect -> fails closed with exact OTHER_EXTENSION_DIRECT_LOCK diagnosis
    const connLegacy = await hLegacy.dispatchInternal({ action: 'CONNECT_RESIDENTIAL_PROXY', enabled: true, verifyNow: true });
    assert.strictEqual(connLegacy.connected, false);
    assert.strictEqual(connLegacy.blockingConflict, true);
    assert.strictEqual(connLegacy.ownershipStatus, 'OTHER_EXTENSION_DIRECT_LOCK');

    // 4c: Foreign third-party proxy strictly fails closed
    const hForeign = loadRealBackgroundHarness({
      initialLevelOfControl: 'controlled_by_other_extensions',
      initialProxyValue: { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '10.0.0.9', port: 3128 } } }
    });
    const connForeign = await hForeign.dispatchInternal({ action: 'CONNECT_RESIDENTIAL_PROXY', enabled: true, verifyNow: true });
    assert.strictEqual(connForeign.connected, false);
    assert.strictEqual(connForeign.blockingConflict, true);
    assert.strictEqual(connForeign.ownershipStatus, 'CONFLICT_FOREIGN_PROXY');
    assert.strictEqual(connForeign.foreignProxySummary, 'fixed_servers 10.0.0.9:3128');
    const enfForeign = await hForeign.pg.verifyAuthoritativeEgressEnforcement('CAMPAIGN_TEST');
    assert.strictEqual(enfForeign.ready, false);
    assert.strictEqual(enfForeign.reason, 'PROXY_OWNED_BY_OTHER_EXTENSION_FOREIGN');
  });

  // ── TEST 5: Incoming onMessageExternal Cooperative Release Protocol ──
  await runTest('5. Incoming XPIDER_COOP_PROXY_V1 external messages authenticate sender, protect active campaign on CLAIM_RELAY, and clear() cleanly', async () => {
    const h = loadRealBackgroundHarness({
      initialLevelOfControl: 'controlled_by_this_extension',
      initialProxyValue: {
        mode: 'fixed_servers',
        rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] }
      }
    });

    // Reject web/malformed sender
    const badSender = await h.dispatchExternal({ action: 'XPIDER_COOP_PROXY_RELEASE', reason: 'USER_DISCONNECT' }, { url: 'https://evil.example' });
    assert.strictEqual(badSender.ok, false);
    assert.strictEqual(badSender.error, 'UNAUTHORIZED_SENDER');

    // Valid sibling PING
    const pingRes = await h.dispatchExternal({ action: 'XPIDER_COOP_PROXY_PING' }, { id: 'cpfhndadffgodcbbckeanecgmcflelji' });
    assert.strictEqual(pingRes.ok, true);
    assert.strictEqual(pingRes.protocol, 'XPIDER_COOP_PROXY_V1');

    // Protect running campaign on CLAIM_RELAY
    h.ctx.campaignState.isActive = true;
    const busyRes = await h.dispatchExternal({ action: 'XPIDER_COOP_PROXY_RELEASE', reason: 'CLAIM_RELAY' }, { id: 'cpfhndadffgodcbbckeanecgmcflelji' });
    assert.strictEqual(busyRes.released, false);
    assert.strictEqual(busyRes.reason, 'ACTIVE_CAMPAIGN_IN_PROGRESS');
    assert.strictEqual(h.proxyClearCalls.length, 0);

    // Idle CLAIM_RELAY releases Chrome proxy cleanly via clear()
    h.ctx.campaignState.isActive = false;
    const relRes = await h.dispatchExternal({ action: 'XPIDER_COOP_PROXY_RELEASE', reason: 'CLAIM_RELAY' }, { id: 'cpfhndadffgodcbbckeanecgmcflelji' });
    assert.strictEqual(relRes.ok, true);
    assert.strictEqual(relRes.released, true);
    assert.strictEqual(h.proxyClearCalls.length, 1);
    assert.strictEqual(h.getProxyStack().levelOfControl, 'controllable_by_this_extension');

    // USER_DISCONNECT clears proxy AND marks xpider_proxy_disconnected_by_owner=true so watchdog won't re-apply
    const disRes = await h.dispatchExternal({ action: 'XPIDER_COOP_PROXY_RELEASE', reason: 'USER_DISCONNECT' }, { id: 'pklbchfpmnlhiboaalfccngnlginjcfb' });
    assert.strictEqual(disRes.ok, true);
    assert.strictEqual(disRes.released, true);
    assert.strictEqual(h.storageDb.xpider_proxy_disconnected_by_owner, true);
    assert.strictEqual(h.pg.config.enabled, false);
  });

  // ── TEST 6: Real Companion PrivacyRelayService Multi-Origin CORS & /proxy-coordination/* ──
  await runTest('6. Companion PrivacyRelayService supports 5-extension CORS allowlist + authenticated /proxy-coordination/* without dynamic CORS expansion', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider-rc28-coop-'));
    const ctrlPort = await getFreePort();
    const proxyPort = await getFreePort();
    const fifthExtId = 'abcdefghijklmnopabcdefghijklmnop'; // valid 32-char [a-p] 5th extension
    const rogueExtId = 'pppppppppppppppppppppppppppppppp';
    const token = 'rc28_test_bearer_token_0123456789abcdef';

    const prevEnvIds = process.env.XPIDER_ALLOWED_EXT_IDS;
    process.env.XPIDER_ALLOWED_EXT_IDS = fifthExtId;

    const svc = new PrivacyRelayService({
      companionDir: tmpDir,
      configFile: path.join(tmpDir, 'egress_pool_config.json'),
      tokenFile: path.join(tmpDir, '.control_token'),
      controlPort: ctrlPort,
      proxyPort: proxyPort,
      controlToken: token,
      enableContinuousHealthMonitor: false
    });
    try {
      svc.startControlPlane();
      await new Promise((r) => setTimeout(r, 80));

      // All 4 default suite IDs + 5th configured ID get 200 OK & exact reflected CORS
      for (const okId of [
        'ldlijlaccfeelfdhgnjbibniocefckjj',
        'cpfhndadffgodcbbckeanecgmcflelji',
        'pklbchfpmnlhiboaalfccngnlginjcfb',
        'jaapjbjgkmmghkacgpebbjjhhknopaop',
        fifthExtId
      ]) {
        const origin = `chrome-extension://${okId}`;
        const r = await httpReq({ port: ctrlPort, path: '/health', headers: { Origin: origin } });
        assert.strictEqual(r.status, 200, `Expected 200 for allowed origin ${origin}, got ${r.status}`);
        assert.strictEqual(r.headers['access-control-allow-origin'], origin);
        assert.ok(r.json && r.json.proxyCoordination && r.json.proxyCoordination.protocol === 'XPIDER_COOP_PROXY_V1');
      }

      // Rogue extension & web origin rejected 403 FORBIDDEN_ORIGIN
      const rRogue = await httpReq({ port: ctrlPort, path: '/health', headers: { Origin: `chrome-extension://${rogueExtId}` } });
      assert.strictEqual(rRogue.status, 403);
      assert.strictEqual(rRogue.json.error, 'FORBIDDEN_ORIGIN');

      const rWeb = await httpReq({ port: ctrlPort, path: '/health', headers: { Origin: 'https://evil.example' } });
      assert.strictEqual(rWeb.status, 403);

      // GET /proxy-coordination/state is public loopback read-only
      const st0 = await httpReq({ port: ctrlPort, path: '/proxy-coordination/state' });
      assert.strictEqual(st0.status, 200);
      assert.strictEqual(st0.json.protocol, 'XPIDER_COOP_PROXY_V1');
      assert.ok(st0.json.knownPeerIds.includes(fifthExtId));

      // POST /proxy-coordination/intent requires Bearer token (401 without)
      const unauth = await httpReq({ port: ctrlPort, method: 'POST', path: '/proxy-coordination/intent', body: { desiredState: 'DIRECT_RELEASED' } });
      assert.strictEqual(unauth.status, 401);

      // Authenticated POST updates state & generation, does NOT expand allowedOrigins
      const authed = await httpReq({
        port: ctrlPort,
        method: 'POST',
        path: '/proxy-coordination/intent',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: { desiredState: 'DIRECT_RELEASED', requesterExtensionId: rogueExtId, reason: 'USER_DISCONNECT' }
      });
      assert.strictEqual(authed.status, 200);
      assert.strictEqual(authed.json.desiredState, 'DIRECT_RELEASED');
      assert.strictEqual(authed.json.generation, 1);

      // Confirm CORS was NEVER dynamically expanded to rogueExtId!
      const rStillBlocked = await httpReq({ port: ctrlPort, path: '/health', headers: { Origin: `chrome-extension://${rogueExtId}` } });
      assert.strictEqual(rStillBlocked.status, 403, 'POST /proxy-coordination/intent must NEVER dynamically expand CORS allowlist');
    } finally {
      if (prevEnvIds === undefined) delete process.env.XPIDER_ALLOWED_EXT_IDS;
      else process.env.XPIDER_ALLOWED_EXT_IDS = prevEnvIds;
      try { if (svc.controlServer) svc.controlServer.close(); } catch (_) {}
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  });

  // ── TEST 7: Source Hygiene & Cross-Extension Reference Guide Verification ──
  await runTest('7. Zero set({ mode: direct }) remains in background/privacy-gateway, popup.js renders all states & reference guide exists', () => {
    const bgSrc = fs.readFileSync(BACKGROUND_PATH, 'utf8');
    const pgSrc = fs.readFileSync(PRIVACY_GATEWAY_PATH, 'utf8');
    const popupSrc = fs.readFileSync(POPUP_PATH, 'utf8');
    const guideSrc = fs.readFileSync(COOP_GUIDE_PATH, 'utf8');

    assert.ok(!/chrome\.proxy\.settings\.set\(\s*\{\s*value\s*:\s*\{\s*mode\s*:\s*['"]direct['"]/.test(bgSrc), 'background.js must NOT call chrome.proxy.settings.set({ value: { mode: direct } })');
    assert.ok(!/chrome\.proxy\.settings\.set\(\s*\{\s*value\s*:\s*\{\s*mode\s*:\s*['"]direct['"]/.test(pgSrc), 'privacy-gateway.js must NOT call chrome.proxy.settings.set({ value: { mode: direct } })');
    assert.ok(popupSrc.includes('SHARED_XPIDER_RELAY') && popupSrc.includes('🔗 공유 프록시 연결됨'));
    assert.ok(popupSrc.includes('OTHER_EXTENSION_DIRECT_LOCK') && popupSrc.includes('CONFLICT_FOREIGN_PROXY'));
    assert.ok(guideSrc.includes('XPIDER_COOP_PROXY_V1') && guideSrc.includes("chrome.proxy.settings.clear({ scope: 'regular' }"));
  });

  const passed = results.filter(r => r.pass).length;
  console.log(`\n════════════════════════════════════════════════════════════`);
  console.log(`RC28 Multi-Extension Cooperative Proxy Summary: ${passed}/${results.length} PASS`);
  console.log(`════════════════════════════════════════════════════════════`);
  if (passed !== results.length) process.exit(1);
})();
