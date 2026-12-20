#!/usr/bin/env node
/**
 * RC30 All-5 XPIDER Suite Hybrid Cooperative Proxy Regression Suite
 *
 * Verifies Hybrid Mode A (AutoForm Master-First Delegation) + Mode B (Safe Fallback)
 * across all 5 XPIDER extensions:
 *   01 AutoForm Sender Pro       (ldlijlaccfeelfdhgnjbibniocefckjj) [MASTER]
 *   02 GMaps Business Finder     (cpfhndadffgodcbbckeanecgmcflelji)
 *   03 Bing Maps Business Finder (pklbchfpmnlhiboaalfccngnlginjcfb)
 *   04 LocalBusiness Crawler Pro (jaapjbjgkmmghkacgpebbjjhhknopaop)
 *   05 BizFinder Pro             (bmblbofjlnicclobmkneinmlndfomcph)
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
const BRIDGE_PATH = path.join(ROOT, 'scripts', 'xpider-coop-proxy-bridge.js');
const PATCHER_PATH = path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js');
const BACKGROUND_PATH = path.join(ROOT, 'extension', 'background.js');
const MANIFEST_PATH = path.join(ROOT, 'extension', 'manifest.json');
const SETUP_CS_PATH = path.join(ROOT, 'installer', 'XpiderSetup.cs');
const { PrivacyRelayService } = require(path.join(ROOT, 'companion', 'privacy-relay-service.js'));
const { SUITE_IDS, ALL_SUITE_ID_LIST, computeExtensionIdFromKey, patchStagedSiblingExtension } = require(PATCHER_PATH);

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    results.push({ name, pass: false, error: err && err.message ? err.message : String(err) });
    console.error(`❌ FAIL: ${name}\n   ${err && err.stack ? err.stack : err}`);
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

function httpReq({ port, method = 'GET', path: reqPath = '/', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, json, raw: data });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Simulated Chrome Browser Proxy Preference Stack supporting multiple concurrent extensions.
 * Models Chrome's real per-extension precedence stack (highest-precedence non-cleared layer wins).
 */
function createMultiExtensionChromeBus({ relayHealthy = true } = {}) {
  const precedenceOrder = []; // later-registered extension has higher Chrome precedence
  const layers = new Map();   // extId -> proxy value object
  const externalListeners = new Map(); // extId -> fn(req, sender, sendResponse)
  const rawSetLog = [];
  const rawClearLog = [];
  let relayHealthOk = relayHealthy;
  let policyLock = null;

  function computeEffective(viewerId) {
    if (policyLock) {
      return { levelOfControl: 'not_controllable', value: JSON.parse(JSON.stringify(policyLock)) };
    }
    let winnerId = null;
    for (let i = precedenceOrder.length - 1; i >= 0; i--) {
      const id = precedenceOrder[i];
      if (layers.has(id)) {
        winnerId = id;
        break;
      }
    }
    if (!winnerId) {
      return { levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } };
    }
    return {
      levelOfControl: winnerId === viewerId ? 'controlled_by_this_extension' : 'controlled_by_other_extensions',
      value: JSON.parse(JSON.stringify(layers.get(winnerId)))
    };
  }

  function registerExtension(extId, { enabled = true } = {}) {
    if (!precedenceOrder.includes(extId)) precedenceOrder.push(extId);
    const extState = { extId, enabled };

    const chromeMock = {
      runtime: {
        id: extId,
        lastError: null,
        onMessageExternal: {
          addListener(fn) { externalListeners.set(extId, fn); }
        },
        sendMessage(targetId, payload, cb) {
          const targetListener = externalListeners.get(targetId);
          if (!targetListener || !extStates.get(targetId)?.enabled) {
            chromeMock.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
            if (typeof cb === 'function') cb(undefined);
            chromeMock.runtime.lastError = null;
            return;
          }
          let responded = false;
          const sendResp = (resp) => {
            if (responded) return;
            responded = true;
            chromeMock.runtime.lastError = null;
            if (typeof cb === 'function') cb(resp);
          };
          try {
            targetListener(payload, { id: extId }, sendResp);
          } catch (err) {
            chromeMock.runtime.lastError = { message: err.message };
            if (typeof cb === 'function') cb(undefined);
            chromeMock.runtime.lastError = null;
          }
        }
      },
      proxy: {
        settings: {
          get(_details, cb) {
            const eff = computeEffective(extId);
            if (typeof cb === 'function') cb(eff);
          },
          set(details, cb) {
            rawSetLog.push({ extId, value: JSON.parse(JSON.stringify(details.value)) });
            layers.set(extId, JSON.parse(JSON.stringify(details.value)));
            if (typeof cb === 'function') cb();
          },
          clear(_details, cb) {
            rawClearLog.push({ extId });
            layers.delete(extId);
            if (typeof cb === 'function') cb();
          }
        }
      },
      privacy: {
        network: {
          webRTCIPHandlingPolicy: {
            set: (_d, cb) => { if (cb) cb(); },
            clear: (_d, cb) => { if (cb) cb(); }
          }
        }
      }
    };

    const fetchMock = async (url) => {
      if (String(url).includes(':18989/health')) {
        if (!relayHealthOk) throw new Error('ECONNREFUSED');
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'OK', relayReady: true, residentialAuthMode: 'USERNAME_PASSWORD' })
        };
      }
      throw new Error('UNEXPECTED_FETCH: ' + url);
    };

    extStates.set(extId, extState);
    return { chromeMock, fetchMock, extState };
  }

  const extStates = new Map();

  function loadBridgeForSibling(extId) {
    const { chromeMock, fetchMock, extState } = registerExtension(extId);
    const bridgeCode = fs.readFileSync(BRIDGE_PATH, 'utf8');
    const sandbox = {
      chrome: chromeMock,
      fetch: fetchMock,
      AbortController,
      setTimeout,
      clearTimeout,
      console,
      Date,
      Promise,
      Object,
      Array,
      Number,
      String,
      Boolean,
      Math,
      Error
    };
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(bridgeCode, sandbox, { filename: `bridge-${extId}.js` });
    return { chrome: chromeMock, sandbox, extState };
  }

  function registerMockMaster({ enabled = true } = {}) {
    const { chromeMock, extState } = registerExtension(SUITE_IDS.autoform, { enabled });
    const masterCalls = [];
    chromeMock.runtime.onMessageExternal.addListener((req, sender, sendResponse) => {
      masterCalls.push({ action: req.action, senderId: sender.id });
      if (req.action === 'XPIDER_COOP_PROXY_PING') {
        sendResponse({ ok: true, isMaster: true, protocol: 'XPIDER_COOP_PROXY_V1', extensionId: SUITE_IDS.autoform });
        return false;
      }
      if (req.action === 'XPIDER_COOP_PROXY_CONNECT') {
        layers.set(SUITE_IDS.autoform, {
          mode: 'fixed_servers',
          rules: {
            singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 },
            bypassList: ['<-loopback>', '127.0.0.1:18989', 'localhost:18989', '[::1]:18989', '127.0.0.1:18990']
          }
        });
        sendResponse({ ok: true, success: true, connected: true, handledByMaster: true, masterId: SUITE_IDS.autoform });
        return false;
      }
      if (req.action === 'XPIDER_COOP_PROXY_DISCONNECT') {
        layers.delete(SUITE_IDS.autoform);
        // Broadcast release to all sibling peers
        const peers = ALL_SUITE_ID_LIST.filter(id => id !== SUITE_IDS.autoform);
        Promise.all(peers.map(pid => new Promise((r) => {
          chromeMock.runtime.sendMessage(pid, { action: 'XPIDER_COOP_PROXY_RELEASE', reason: 'USER_DISCONNECT' }, () => r());
        }))).then(() => {
          sendResponse({ ok: true, success: true, disconnected: true, handledByMaster: true, masterId: SUITE_IDS.autoform });
        });
        return true;
      }
      if (req.action === 'XPIDER_COOP_PROXY_RELEASE') {
        layers.delete(SUITE_IDS.autoform);
        sendResponse({ ok: true, released: true });
        return false;
      }
      return false;
    });
    return { chrome: chromeMock, extState, masterCalls };
  }

  return {
    layers,
    rawSetLog,
    rawClearLog,
    computeEffective,
    loadBridgeForSibling,
    registerMockMaster,
    setRelayHealthy(v) { relayHealthOk = v; },
    setPolicyLock(v) { policyLock = v; },
    setForeignLayer(extId, val) {
      if (!precedenceOrder.includes(extId)) precedenceOrder.push(extId);
      layers.set(extId, val);
    },
    clearForeignLayer(extId) { layers.delete(extId); }
  };
}

async function main() {
  // TEST 1: Hybrid Mode A — Master-First Delegation & Zero Conflict across BizFinder + GMaps
  await runTest('1. Hybrid Mode A: Sibling Connect delegates to AutoForm Master & readback has ZERO conflict', async () => {
    const bus = createMultiExtensionChromeBus({ relayHealthy: true });
    const master = bus.registerMockMaster({ enabled: true });
    const biz = bus.loadBridgeForSibling(SUITE_IDS.bizfinder);
    const gmaps = bus.loadBridgeForSibling(SUITE_IDS.gmaps);

    await biz.chrome.proxy.settings.set({
      value: {
        mode: 'fixed_servers',
        rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>'] }
      },
      scope: 'regular'
    });

    assert.strictEqual(master.masterCalls.some(c => c.action === 'XPIDER_COOP_PROXY_CONNECT' && c.senderId === SUITE_IDS.bizfinder), true);
    assert.strictEqual(bus.layers.has(SUITE_IDS.autoform), true, 'AutoForm Master must hold the single Chrome proxy layer');
    assert.strictEqual(bus.layers.has(SUITE_IDS.bizfinder), false, 'Sibling must NOT stack redundant proxy layer when Master owns');

    // Both BizFinder and GMaps readback should normalize shared verified 127.0.0.1:18988 seamlessly
    const bizRead = await biz.chrome.proxy.settings.get({ incognito: false });
    assert.strictEqual(bizRead.levelOfControl, 'controlled_by_this_extension');
    assert.strictEqual(bizRead.xpiderSharedRelay, true);
    assert.strictEqual(bizRead.value.rules.singleProxy.port, 18988);

    const gmapsRead = await gmaps.chrome.proxy.settings.get({ incognito: false });
    assert.strictEqual(gmapsRead.levelOfControl, 'controlled_by_this_extension');
    assert.strictEqual(gmapsRead.xpiderSharedRelay, true);
  });

  // TEST 2: Zero-Hoard Direct Lock Interception (GMaps L1704 & BizFinder L672 neutralized!)
  await runTest('2. Zero-Hoard Interception: legacy set({ mode: direct }) in GMaps/BizFinder converts to clear() + Master Disconnect', async () => {
    const bus = createMultiExtensionChromeBus({ relayHealthy: true });
    const master = bus.registerMockMaster({ enabled: true });
    const gmaps = bus.loadBridgeForSibling(SUITE_IDS.gmaps);
    const biz = bus.loadBridgeForSibling(SUITE_IDS.bizfinder);

    await gmaps.chrome.proxy.settings.set({
      value: { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>'] } },
      scope: 'regular'
    });
    assert.strictEqual(bus.layers.has(SUITE_IDS.autoform), true);

    // Simulate legacy BizFinder L672 calling mode: 'direct'
    await biz.chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' });

    const rawDirectCalls = bus.rawSetLog.filter(x => x.value && x.value.mode === 'direct');
    assert.strictEqual(rawDirectCalls.length, 0, 'Bridge must NEVER let mode:direct hit raw Chrome proxy.settings.set');
    assert.strictEqual(master.masterCalls.some(c => c.action === 'XPIDER_COOP_PROXY_DISCONNECT'), true);
    assert.strictEqual(bus.layers.size, 0, 'All proxy layers must be cleanly cleared');

    const after = await gmaps.chrome.proxy.settings.get({ incognito: false });
    assert.strictEqual(after.levelOfControl, 'controllable_by_this_extension');
    assert.strictEqual(after.value.mode, 'system');
  });

  // TEST 3: Cross-Extension clear() without infinite recursion
  await runTest('3. Cross-Extension clear() delegates Disconnect cleanly with ZERO infinite recursion', async () => {
    const bus = createMultiExtensionChromeBus({ relayHealthy: true });
    const master = bus.registerMockMaster({ enabled: true });
    const bing = bus.loadBridgeForSibling(SUITE_IDS.bingmaps);
    const crawler = bus.loadBridgeForSibling(SUITE_IDS.crawler);

    await bing.chrome.proxy.settings.set({
      value: { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>'] } },
      scope: 'regular'
    });
    assert.strictEqual(bus.layers.size, 1);

    await crawler.chrome.proxy.settings.clear({ scope: 'regular' });
    assert.strictEqual(master.masterCalls.filter(c => c.action === 'XPIDER_COOP_PROXY_DISCONNECT').length, 1, 'Exactly one Master disconnect');
    assert.strictEqual(bus.layers.size, 0, 'Proxy cleanly released across all extensions');
  });

  // TEST 4: Hybrid Mode B — Safe Fallback when AutoForm Master is disabled/uninstalled
  await runTest('4. Hybrid Mode B Fallback: works seamlessly across siblings even when AutoForm Master is OFF', async () => {
    const bus = createMultiExtensionChromeBus({ relayHealthy: true });
    bus.registerMockMaster({ enabled: false }); // Master OFF!
    const gmaps = bus.loadBridgeForSibling(SUITE_IDS.gmaps);
    const crawler = bus.loadBridgeForSibling(SUITE_IDS.crawler);

    await gmaps.chrome.proxy.settings.set({
      value: { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>'] } },
      scope: 'regular'
    });

    assert.strictEqual(bus.layers.has(SUITE_IDS.gmaps), true, 'GMaps fallback must hold proxy when Master is OFF');
    const gLayer = bus.layers.get(SUITE_IDS.gmaps);
    assert.strictEqual(gLayer.rules.bypassList.includes('127.0.0.1:18989'), true, 'Fallback must inject 18989 control bypass');
    assert.strictEqual(gLayer.rules.bypassList.indexOf('<-loopback>') < gLayer.rules.bypassList.indexOf('127.0.0.1:18989'), true);

    // Crawler coexists cleanly with GMaps shared relay
    const crawlerRead = await crawler.chrome.proxy.settings.get({ incognito: false });
    assert.strictEqual(crawlerRead.levelOfControl, 'controlled_by_this_extension');
    assert.strictEqual(crawlerRead.xpiderSharedRelay, true);

    // Crawler disconnects -> broadcasts XPIDER_COOP_PROXY_RELEASE -> GMaps releases!
    await crawler.chrome.proxy.settings.clear({ scope: 'regular' });
    assert.strictEqual(bus.layers.size, 0, 'Fallback peer release must clear GMaps layer cleanly');
  });

  // TEST 5: Strict Fail-Closed Security (Foreign proxy, Direct lock, Policy lock, Offline relay, Rogue sender)
  await runTest('5. Strict Fail-Closed: foreign proxy, direct lock, policy lock, offline relay, and rogue senders stay blocked', async () => {
    const bus = createMultiExtensionChromeBus({ relayHealthy: true });
    const bing = bus.loadBridgeForSibling(SUITE_IDS.bingmaps);

    // 5a. Foreign proxy (NOT 127.0.0.1:18988)
    bus.setForeignLayer('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', {
      mode: 'fixed_servers',
      rules: { singleProxy: { scheme: 'http', host: '10.9.8.7', port: 3128 }, bypassList: [] }
    });
    const rForeign = await bing.chrome.proxy.settings.get({ incognito: false });
    assert.strictEqual(rForeign.levelOfControl, 'controlled_by_other_extensions', 'Foreign proxy MUST fail closed');
    assert.strictEqual(Boolean(rForeign.xpiderSharedRelay), false);

    // 5b. Unpatched foreign extension holding mode: 'direct' lock
    bus.setForeignLayer('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', { mode: 'direct' });
    const rDirectLock = await bing.chrome.proxy.settings.get({ incognito: false });
    assert.strictEqual(rDirectLock.levelOfControl, 'controlled_by_other_extensions', 'Direct lock MUST fail closed');

    // 5c. Shared 127.0.0.1:18988 BUT Relay is OFFLINE
    bus.setRelayHealthy(false);
    bus.setForeignLayer('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', {
      mode: 'fixed_servers',
      rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 }, bypassList: ['<-loopback>', '127.0.0.1:18989'] }
    });
    const rOffline = await bing.chrome.proxy.settings.get({ incognito: false });
    assert.strictEqual(rOffline.levelOfControl, 'controlled_by_other_extensions', 'Offline relay MUST fail closed');

    // 5d. Enterprise policy lock
    bus.clearForeignLayer('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz');
    bus.setPolicyLock({ mode: 'pac_script' });
    const rPolicy = await bing.chrome.proxy.settings.get({ incognito: false });
    assert.strictEqual(rPolicy.levelOfControl, 'not_controllable');
    bus.setPolicyLock(null);

    // 5e. Rogue sender attempting XPIDER_COOP_PROXY_RELEASE rejected
    let rogueResp = null;
    bing.sandbox.__XPIDER_COOP_PROXY_BRIDGE__.handleIncomingExternal(
      { action: 'XPIDER_COOP_PROXY_RELEASE' },
      { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      (r) => { rogueResp = r; }
    );
    assert.strictEqual(rogueResp.ok, false);
    assert.strictEqual(rogueResp.error, 'UNAUTHORIZED_SENDER');
  });

  // TEST 6: Real AutoForm background.js Master Hub handles XPIDER_COOP_PROXY_CONNECT / DISCONNECT / STATUS
  await runTest('6. Real AutoForm Master Hub (background.js) handles CONNECT / STATUS / DISCONNECT from BizFinder Pro', async () => {
    const bgCode = fs.readFileSync(BACKGROUND_PATH, 'utf8');
    let proxyStack = { levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } };
    const extListeners = [];
    const setCalls = [];
    const clearCalls = [];
    const sentPeerReleases = [];
    const storageDb = {};

    const chromeMock = {
      storage: {
        local: {
          get: (k, cb) => { if (cb) cb(storageDb); return Promise.resolve(storageDb); },
          set: (o, cb) => { Object.assign(storageDb, o || {}); if (cb) cb(); return Promise.resolve(); },
          remove: (k, cb) => { if (cb) cb(); return Promise.resolve(); }
        },
        onChanged: { addListener: () => {} }
      },
      proxy: {
        settings: {
          onChange: { addListener: () => {} },
          get: (_d, cb) => cb(JSON.parse(JSON.stringify(proxyStack))),
          set: (d, cb) => {
            setCalls.push(JSON.parse(JSON.stringify(d.value)));
            proxyStack = { levelOfControl: 'controlled_by_this_extension', value: JSON.parse(JSON.stringify(d.value)) };
            if (cb) cb();
          },
          clear: (_d, cb) => {
            clearCalls.push(true);
            proxyStack = { levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } };
            if (cb) cb();
          }
        }
      },
      privacy: {
        network: {
          webRTCIPHandlingPolicy: { set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() },
          networkPredictionEnabled: { set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() }
        }
      },
      runtime: {
        id: SUITE_IDS.autoform,
        lastError: null,
        getManifest: () => ({ version: '7.0.0' }),
        onMessage: { addListener: () => {} },
        onMessageExternal: { addListener: (fn) => extListeners.push(fn) },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        sendMessage: (id, msg, cb) => {
          if (typeof id === 'string' && msg && msg.action === 'XPIDER_COOP_PROXY_RELEASE') {
            sentPeerReleases.push(id);
            if (cb) cb({ ok: true, released: true });
          } else if (typeof cb === 'function') {
            cb({});
          }
        }
      },
      tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, query: (_q, cb) => cb && cb([]) },
      windows: { onRemoved: { addListener: () => {} } },
      alarms: { onAlarm: { addListener: () => {} }, create: () => {}, clear: () => {} },
      webRequest: { onAuthRequired: { addListener: () => {} } },
      action: { onClicked: { addListener: () => {} } },
      sidePanel: { setPanelBehavior: () => Promise.resolve() },
      declarativeNetRequest: { updateDynamicRules: () => Promise.resolve(), getDynamicRules: () => Promise.resolve([]) }
    };

    const sandbox = {
      chrome: chromeMock,
      importScripts: () => {},
      fetch: async (url) => {
        if (String(url).includes('/health')) {
          return { ok: true, status: 200, json: async () => ({ status: 'OK', relayReady: true, residentialAuthMode: 'USERNAME_PASSWORD', observedEgressIpMasked: '203.0.*.*' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, knownPeerIds: ALL_SUITE_ID_LIST }) };
      },
      AbortController, setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
      console: { log: () => {}, info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
      URL, URLSearchParams, Date, Math, JSON, Object, Array, Set, Map, RegExp, Error, Promise, Number, String, Boolean
    };
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(bgCode, sandbox, { filename: 'background.js' });

    assert.ok(extListeners.length >= 1, 'External listener registered on AutoForm Master');
    const listener = extListeners[extListeners.length - 1];

    // Delegated CONNECT from BizFinder Pro
    const connResp = await new Promise((resolve) => {
      listener({ action: 'XPIDER_COOP_PROXY_CONNECT', protocol: 'XPIDER_COOP_PROXY_V1' }, { id: SUITE_IDS.bizfinder }, resolve);
    });
    assert.strictEqual(connResp.ok, true);
    assert.strictEqual(connResp.success, true);
    assert.strictEqual(connResp.handledByMaster, true);
    assert.strictEqual(connResp.ownershipStatus, 'OWNED_RELAY');
    assert.strictEqual(proxyStack.value.rules.singleProxy.port, 18988);

    // Delegated STATUS from BizFinder Pro
    const stResp = await new Promise((resolve) => {
      listener({ action: 'XPIDER_COOP_PROXY_STATUS' }, { id: SUITE_IDS.bizfinder }, resolve);
    });
    assert.strictEqual(stResp.ok, true);
    assert.strictEqual(stResp.proxyActive, true);
    assert.strictEqual(stResp.relayReady, true);

    // Delegated DISCONNECT from GMaps
    const discResp = await new Promise((resolve) => {
      listener({ action: 'XPIDER_COOP_PROXY_DISCONNECT' }, { id: SUITE_IDS.gmaps }, resolve);
    });
    assert.strictEqual(discResp.ok, true);
    assert.strictEqual(discResp.disconnected, true);
    assert.strictEqual(discResp.handledByMaster, true);
    assert.strictEqual(clearCalls.length >= 1, true);
    assert.strictEqual(setCalls.some(v => v.mode === 'direct'), false, 'Master must NEVER set mode:direct');
    assert.strictEqual(sentPeerReleases.includes(SUITE_IDS.bizfinder), true, 'Master release broadcast must include BizFinder Pro');
    assert.strictEqual(sentPeerReleases.includes(SUITE_IDS.bingmaps), true, 'Master release broadcast must include BingMaps');
  });

  // TEST 7: Real Companion PrivacyRelayService 5-Extension CORS Allowlist
  await runTest('7. Real Companion PrivacyRelayService allows all 5 Suite Extension IDs and blocks rogue origins', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc30_cors_'));
    const ctrlPort = await getFreePort();
    const proxyPort = await getFreePort();
    const svc = new PrivacyRelayService({
      companionDir: tmpDir,
      configFile: path.join(tmpDir, 'egress_pool_config.json'),
      tokenFile: path.join(tmpDir, '.control_token'),
      controlPort: ctrlPort,
      proxyPort,
      disableAutoMigration: true,
      enableContinuousHealthMonitor: false
    });
    try {
      await svc.start();
      for (const extId of ALL_SUITE_ID_LIST) {
        const res = await httpReq({
          port: ctrlPort,
          path: '/health',
          headers: { Origin: `chrome-extension://${extId}` }
        });
        assert.strictEqual(res.status, 200, `Suite ID ${extId} must be allowed`);
        assert.strictEqual(res.headers['access-control-allow-origin'], `chrome-extension://${extId}`);
      }
      const rogueRes = await httpReq({
        port: ctrlPort,
        path: '/health',
        headers: { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }
      });
      assert.strictEqual(rogueRes.status, 403, 'Unknown 6th extension must be rejected 403');
    } finally {
      await svc.stop().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // TEST 8: Manifest, XpiderSetup.cs 5-ID Allowlist, and Non-Destructive Sibling Patcher E2E
  await runTest('8. AutoForm manifest, XpiderSetup.cs 5-ID host, and Non-Destructive Sibling Patcher E2E', async () => {
    const mf = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    assert.strictEqual(computeExtensionIdFromKey(mf.key), SUITE_IDS.autoform);
    for (const peerId of ALL_SUITE_ID_LIST.filter(id => id !== SUITE_IDS.autoform)) {
      assert.strictEqual(mf.externally_connectable.ids.includes(peerId), true, `AutoForm externally_connectable missing ${peerId}`);
    }

    const cs = fs.readFileSync(SETUP_CS_PATH, 'utf8');
    for (const id of ALL_SUITE_ID_LIST) {
      assert.strictEqual(cs.includes(id), true, `XpiderSetup.cs missing suite ID ${id}`);
    }
    assert.strictEqual(cs.includes('extensions_suite'), true, 'XpiderSetup.cs must support bundled 5-extension suite deployment');

    // Run non-destructive patcher into temp dir using self-contained synthetic sibling fixtures
    // (or owner-provided env dirs when running locally, keeping test strictly portable & CI-clean)
    const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc30_patcher_'));
    try {
      const envMap = {
        gmaps: process.env.XPIDER_TEST_GMAPS_EXT_DIR || '',
        bingmaps: process.env.XPIDER_TEST_BINGMAPS_EXT_DIR || '',
        crawler: process.env.XPIDER_TEST_CRAWLER_EXT_DIR || '',
        bizfinder: process.env.XPIDER_TEST_BIZFINDER_EXT_DIR || ''
      };
      // Build synthetic BizFinder fixture without key (verifies deterministic key pinning)
      const synBizSrc = path.join(tmpStage, '_syn_bizfinder_src');
      fs.mkdirSync(synBizSrc, { recursive: true });
      fs.writeFileSync(path.join(synBizSrc, 'manifest.json'), JSON.stringify({
        manifest_version: 3,
        name: 'Synthetic BizFinder Pro',
        version: '3.2.0',
        permissions: ['proxy', 'privacy', 'storage'],
        background: { service_worker: 'background.js' }
      }, null, 2), 'utf8');
      fs.writeFileSync(path.join(synBizSrc, 'background.js'), "chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' }, () => {});\n", 'utf8');

      const bizSrc = (envMap.bizfinder && fs.existsSync(envMap.bizfinder)) ? envMap.bizfinder : synBizSrc;
      const bizRes = patchStagedSiblingExtension({ role: 'bizfinder', sourceExtDir: bizSrc, targetExtDir: path.join(tmpStage, 'bizfinder_out') });
      assert.strictEqual(bizRes.ok, true);
      assert.strictEqual(bizRes.extensionId, SUITE_IDS.bizfinder);
      assert.strictEqual(bizRes.peerCount >= 4, true);
      assert.strictEqual(fs.existsSync(path.join(tmpStage, 'bizfinder_out', 'modules', 'xpider-coop-proxy-bridge.js')), true);

      for (const role of ['gmaps', 'bingmaps', 'crawler']) {
        const srcDir = envMap[role];
        if (!srcDir || !fs.existsSync(srcDir)) continue;
        const dstDir = path.join(tmpStage, `${role}_out`);
        const res = patchStagedSiblingExtension({ role, sourceExtDir: srcDir, targetExtDir: dstDir });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.extensionId, SUITE_IDS[role]);
        assert.strictEqual(res.peerCount >= 4, true);
        assert.strictEqual(fs.existsSync(path.join(dstDir, 'modules', 'xpider-coop-proxy-bridge.js')), true);
        const patchedBg = fs.readFileSync(path.join(dstDir, res.serviceWorker), 'utf8');
        assert.strictEqual(patchedBg.startsWith('// [XPIDER Suite All-5 Hybrid'), true);
      }
    } finally {
      fs.rmSync(tmpStage, { recursive: true, force: true });
    }
  });

  // TEST 9: RC31 Build-ID Parity Lock & New-PC Auto-Start Verification
  await runTest('9. RC31 Build-ID Parity: ensure_companion_service, xpider_native_host, watchdog & XpiderSetup stay 100% synced', async () => {
    const { COMPANION_BUILD_ID } = require(path.join(ROOT, 'companion', 'privacy-relay-service.js'));
    const ensureSrc = fs.readFileSync(path.join(ROOT, 'companion', 'ensure_companion_service.js'), 'utf8');
    const nhSrc = fs.readFileSync(path.join(ROOT, 'companion', 'native_host', 'xpider_native_host.js'), 'utf8');
    const wdSrc = fs.readFileSync(path.join(ROOT, 'companion', 'companion-watchdog.js'), 'utf8');
    const csSrc = fs.readFileSync(SETUP_CS_PATH, 'utf8');

    assert.strictEqual(Boolean(COMPANION_BUILD_ID && COMPANION_BUILD_ID.startsWith('V7.')), true);
    assert.strictEqual(ensureSrc.includes('RC16-20261031'), false, 'ensure_companion_service must NOT hardcode stale RC16 build ID');
    assert.strictEqual(nhSrc.includes('RC16-20261031'), false, 'xpider_native_host must NOT hardcode stale RC16 build ID');
    assert.strictEqual(ensureSrc.includes("require('./privacy-relay-service')"), true);
    assert.strictEqual(nhSrc.includes("require(path.join(RELAY_DIR, 'privacy-relay-service'))"), true);
    assert.strictEqual(ensureSrc.includes("'runtime', 'node.exe'"), true);
    assert.strictEqual(wdSrc.includes("'runtime', 'node.exe'"), true);
    assert.strictEqual(csSrc.includes('ensure_companion_service.js'), true, 'XpiderSetup.cs must auto-start Privacy Relay on GUI install');
  });

  // TEST 10: RC31 Fast Independent Layer-2 Startup without blocking on dead/firewalled DO node
  await runTest('10. RC31 Fast Startup: independent Decodo boots READY immediately without blocking on dead DO node', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc31_faststart_'));
    const ctrlPort = await getFreePort();
    const proxyPort = await getFreePort();
    const cfgPath = path.join(tmpDir, 'egress_pool_config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      version: '1.0.3',
      healthCheckTimeoutMs: 4000,
      nodes: [{ id: 'dead-do-node', host: '192.0.2.1', port: 9999, type: 'HTTP_PROXY', active: true }],
      selectedEgressId: 'dead-do-node',
      residentialProxySelected: true,
      residentialProxyConfig: { id: 'residential-upstream-primary', host: '127.0.0.1', port: 19999, type: 'HTTP_PROXY', username: 'user-test' },
      physicalGate: { enabled: false }
    }, null, 2));

    const svc = new PrivacyRelayService({
      companionDir: tmpDir,
      configFile: cfgPath,
      tokenFile: path.join(tmpDir, '.control_token'),
      controlPort: ctrlPort,
      proxyPort,
      disableAutoMigration: true,
      enableContinuousHealthMonitor: false
    });
    let doProbeCalled = false;
    svc.verifyNodeEgress = async () => {
      doProbeCalled = true;
      await new Promise(r => setTimeout(r, 3500));
      return { verified: false, reason: 'TIMEOUT' };
    };
    svc.probeResidentialUpstream = async () => {
      svc.residentialProxyState = {
        status: 'EGRESS_VERIFIED',
        detail: 'OK',
        observedIp: '97.113.90.41',
        observedIpMasked: '97.113.*.*',
        residentialVerified: true,
        sendAllowed: true,
        checkedAt: new Date().toISOString()
      };
      return svc.residentialProxyState;
    };
    try {
      const t0 = Date.now();
      await svc.start();
      const elapsed = Date.now() - t0;
      assert.strictEqual(doProbeCalled, false, 'Must NOT block startup probing dead DO node when residentialProxySelected=true');
      assert.strictEqual(elapsed < 1500, true, `Expected fast startup <1500ms, got ${elapsed}ms`);
      assert.strictEqual(svc.relayReady, true);
      assert.strictEqual(svc.lifecycleState, 'READY');
    } finally {
      await svc.stop().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // TEST 11: RC31 Inline Fast Recovery on PROXY_UNREACHABLE vs Strict Fail-Closed on AUTH_FAILED (407)
  await runTest('11. RC31 Network-Switch Inline Recovery: heals PROXY_UNREACHABLE on first CONNECT while AUTH_FAILED 407 stays Fail-Closed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc31_recover_'));
    const ctrlPort = await getFreePort();
    const proxyPort = await getFreePort();
    const mockUpPort = await getFreePort();

    // Local mock residential proxy accepting HTTP CONNECT
    const mockUpstream = net.createServer((sock) => {
      sock.once('data', () => {
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        sock.end();
      });
    });
    await new Promise(r => mockUpstream.listen(mockUpPort, '127.0.0.1', r));

    const cfgPath = path.join(tmpDir, 'egress_pool_config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      version: '1.0.3',
      nodes: [],
      residentialProxySelected: true,
      residentialProxyConfig: { id: 'residential-upstream-primary', host: '127.0.0.1', port: mockUpPort, type: 'HTTP_PROXY', username: 'user-test' },
      physicalGate: { enabled: false }
    }, null, 2));

    const svc = new PrivacyRelayService({
      companionDir: tmpDir,
      configFile: cfgPath,
      tokenFile: path.join(tmpDir, '.control_token'),
      controlPort: ctrlPort,
      proxyPort,
      disableAutoMigration: true,
      enableContinuousHealthMonitor: false,
      skipStartupResidentialProbe: true
    });
    let reverifyCalls = 0;
    svc.probeResidentialUpstream = async () => {
      reverifyCalls++;
      svc.residentialProxyState = {
        status: 'EGRESS_VERIFIED',
        detail: 'OK',
        observedIp: '97.113.90.41',
        observedIpMasked: '97.113.*.*',
        residentialVerified: true,
        sendAllowed: true,
        checkedAt: new Date().toISOString()
      };
      return svc.residentialProxyState;
    };

    const sendRawConnect = () => new Promise((resolve, reject) => {
      const s = net.connect(proxyPort, '127.0.0.1', () => {
        s.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
      });
      let buf = '';
      s.on('data', (c) => { buf += c.toString('utf8'); });
      s.on('end', () => resolve(buf.split('\r\n')[0] || ''));
      s.on('error', reject);
      s.setTimeout(3000, () => { s.destroy(); reject(new Error('CONNECT_TIMEOUT')); });
    });

    try {
      await svc.start();
      // Simulate router unplug leaving PROXY_UNREACHABLE
      svc.residentialProxyState = { status: 'PROXY_UNREACHABLE', detail: 'ENETUNREACH', sendAllowed: false };
      const firstLineOk = await sendRawConnect();
      assert.strictEqual(firstLineOk.includes('200 Connection Established'), true, `Expected inline recovery 200, got: ${firstLineOk}`);
      assert.strictEqual(reverifyCalls >= 1, true, 'Inline recovery probe must have executed');

      // Now verify AUTH_FAILED (HTTP 407) NEVER auto-bypasses (strict Fail-Closed!)
      const callsBefore407 = reverifyCalls;
      svc.residentialProxyState = { status: 'AUTH_FAILED', detail: 'HTTP_407', sendAllowed: false };
      const firstLine407 = await sendRawConnect();
      assert.strictEqual(firstLine407.includes('502 Bad Gateway'), true, `Expected strict fail-closed 502 on 407, got: ${firstLine407}`);
      assert.strictEqual(reverifyCalls, callsBefore407, 'Must NEVER auto-reprobe inline on AUTH_FAILED 407');
    } finally {
      await svc.stop().catch(() => {});
      await new Promise(r => mockUpstream.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // TEST 12: RC32 Existing-PC Upgrade Fix (overwriting old blank-username IP-whitelist Decodo config even when overwriteExisting=false!)
  await runTest('12. RC32 Personal Seed Upgrade: overwrites old IP-whitelist/blank-username Decodo config on existing PC even with overwriteExisting=false', async () => {
    const { packPersonalSeed, applyPersonalSeed } = require(path.join(ROOT, 'companion', 'xpider-personal-migration.js'));
    const fakeBox = {
      encrypt: (p) => 'testbox:' + Buffer.from(String(p), 'utf8').toString('base64'),
      decrypt: (c) => Buffer.from(String(c).replace(/^testbox:/, ''), 'base64').toString('utf8')
    };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc32_seed_upg_'));
    try {
      // Source main PC (has authenticated Decodo USERNAME_PASSWORD + 1 DO node)
      const srcState = path.join(tmp, 'srcState');
      const srcPriv = path.join(tmp, 'srcPriv');
      fs.mkdirSync(srcState, { recursive: true });
      fs.mkdirSync(srcPriv, { recursive: true });
      fs.writeFileSync(path.join(srcPriv, 'egress_pool_config.json'), JSON.stringify({
        nodes: [{ id: 'do-old-node', host: '1.2.3.4', port: 443, type: 'HTTPS_PROXY' }],
        residentialProxySelected: true,
        residentialProxyConfig: { id: 'residential-upstream-primary', host: 'us.decodo.com', port: 10001, type: 'HTTP_PROXY', username: 'user-decodo-auth' },
        physicalGate: { enabled: false }
      }, null, 2));
      fs.writeFileSync(path.join(srcPriv, '.local_credentials.json'), JSON.stringify({
        'do-old-node': fakeBox.encrypt('do-secret'),
        'residential-upstream-primary': fakeBox.encrypt('decodo-new-pass'),
        nodes: {
          'do-old-node': { credentialRef: fakeBox.encrypt('do-secret') },
          'residential-upstream-primary': { credentialRef: fakeBox.encrypt('decodo-new-pass') }
        }
      }, null, 2));

      const seedFile = path.join(tmp, 'seed.bin');
      packPersonalSeed({ sourceStateDir: srcState, sourcePrivacyDir: srcPriv, outSeedPath: seedFile, cryptoBox: fakeBox });

      // Existing OTHER PC (already had OLD RC28/RC29 config with DO node + BLANK Decodo username + residentialProxySelected=false!)
      const dstState = path.join(tmp, 'dstState');
      const dstPriv = path.join(tmp, 'dstPriv');
      const dstComp = path.join(tmp, 'dstComp');
      fs.mkdirSync(dstState, { recursive: true });
      fs.mkdirSync(dstPriv, { recursive: true });
      fs.mkdirSync(dstComp, { recursive: true });
      const oldPool = JSON.stringify({
        nodes: [{ id: 'do-old-node', host: '1.2.3.4', port: 443, type: 'HTTPS_PROXY' }],
        residentialProxySelected: false,
        residentialProxyConfig: { id: 'residential-upstream-primary', host: 'us.decodo.com', port: 10001, type: 'HTTP_PROXY', username: '' },
        physicalGate: { enabled: false }
      }, null, 2);
      fs.writeFileSync(path.join(dstPriv, 'egress_pool_config.json'), oldPool);
      fs.writeFileSync(path.join(dstComp, 'egress_pool_config.json'), oldPool);

      // Apply seed with overwriteExisting: false (exact GUI Install behavior!)
      applyPersonalSeed({
        seedPath: seedFile,
        targetStateDir: dstState,
        targetPrivacyDir: dstPriv,
        targetCompanionDir: dstComp,
        overwriteExisting: false,
        trustedTestMode: true,
        cryptoBox: fakeBox
      });

      for (const dir of [dstPriv, dstComp]) {
        const upgPool = JSON.parse(fs.readFileSync(path.join(dir, 'egress_pool_config.json'), 'utf8'));
        assert.strictEqual(upgPool.residentialProxySelected, true, `residentialProxySelected must be upgraded in ${dir}`);
        assert.strictEqual(upgPool.residentialProxyConfig.username, 'user-decodo-auth', `Decodo username must be upgraded in ${dir}`);
        const upgCreds = JSON.parse(fs.readFileSync(path.join(dir, '.local_credentials.json'), 'utf8'));
        assert.strictEqual(fakeBox.decrypt(upgCreds['residential-upstream-primary']), 'decodo-new-pass', `Decodo password must be resealed in ${dir}`);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  // TEST 13: RC33 Independent Decodo /probe (no DO node) & DPAPI decryptability check
  await runTest('13. RC33 /probe succeeds on independent Decodo with 0 DO nodes & /health detects DPAPI_DECRYPT_FAILED', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc33_probe_'));
    const ctrlPort = await getFreePort();
    const proxyPort = await getFreePort();
    const cfgPath = path.join(tmpDir, 'egress_pool_config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      version: '1.0.3',
      nodes: [],
      residentialProxySelected: true,
      residentialProxyConfig: { id: 'residential-upstream-primary', host: '127.0.0.1', port: 19999, type: 'HTTP_PROXY', username: 'user-test' },
      physicalGate: { enabled: false }
    }, null, 2));
    // Inject undecryptable DPAPI ciphertext first
    fs.writeFileSync(path.join(tmpDir, '.local_credentials.json'), JSON.stringify({
      'residential-upstream-primary': 'dpapi:CORRUPTED_OR_OTHER_USER_BLOB',
      nodes: { 'residential-upstream-primary': { credentialRef: 'dpapi:CORRUPTED_OR_OTHER_USER_BLOB' } }
    }, null, 2));

    const svc = new PrivacyRelayService({
      companionDir: tmpDir,
      configFile: cfgPath,
      tokenFile: path.join(tmpDir, '.control_token'),
      controlPort: ctrlPort,
      proxyPort,
      disableAutoMigration: true,
      enableContinuousHealthMonitor: false,
      skipStartupResidentialProbe: true
    });
    svc.probeResidentialUpstream = async () => {
      svc.residentialProxyState = {
        status: 'EGRESS_VERIFIED',
        detail: 'OK',
        observedIp: '97.113.90.41',
        observedIpMasked: '97.113.*.*',
        residentialVerified: true,
        sendAllowed: true,
        checkedAt: new Date().toISOString()
      };
      return svc.residentialProxyState;
    };
    try {
      await svc.start();
      // Force undecryptable DPAPI ciphertext directly on service instance (independent of host %LOCALAPPDATA%)
      svc.residentialProxyPassword = 'dpapi:CORRUPTED_OR_OTHER_USER_BLOB';
      if (svc.residentialProxyConfig) svc.residentialProxyConfig.credentialRef = 'dpapi:CORRUPTED_OR_OTHER_USER_BLOB';
      const hBad = await httpReq({ port: ctrlPort, path: '/health' });
      assert.strictEqual(hBad.status, 200);
      assert.strictEqual(hBad.json.residentialAuthMode, 'USERNAME_PASSWORD');
      assert.strictEqual(hBad.json.residentialCredentialDecryptable, false);

      // Now supply valid ENV: secret and run POST /probe with zero DO nodes
      process.env.XPIDER_RC33_TEST_PASS = 'test-pass-ok';
      svc.residentialProxyPassword = 'ENV:XPIDER_RC33_TEST_PASS';
      const hGood = await httpReq({ port: ctrlPort, path: '/health' });
      assert.strictEqual(hGood.json.residentialAuthMode, 'USERNAME_PASSWORD');
      assert.strictEqual(hGood.json.residentialCredentialDecryptable, true);

      const pRes = await httpReq({
        port: ctrlPort,
        method: 'POST',
        path: '/probe',
        headers: { Authorization: `Bearer ${svc.controlToken}`, 'Content-Type': 'application/json' }
      });
      assert.strictEqual(pRes.status, 200, `Expected /probe 200 on independent Decodo without DO node, got ${pRes.status}`);
      assert.strictEqual(pRes.json.verified, true);
      assert.strictEqual(pRes.json.independentResidentialMode, true);
      assert.strictEqual(svc.relayReady, true);
    } finally {
      delete process.env.XPIDER_RC33_TEST_PASS;
      await svc.stop().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // TEST 14: RC33 Extension HUD race guard, exact failure reason display, and 7.5s canary timeout
  await runTest('14. RC33 Extension checks: HUD awaits GET_PRIVACY_GATEWAY_STATE, surfaces [원인: ...], and uses >=7000ms canary timeout', async () => {
    const popupSrc = fs.readFileSync(path.join(ROOT, 'extension', 'popup.js'), 'utf8');
    const pgSrc = fs.readFileSync(path.join(ROOT, 'extension', 'modules', 'privacy-gateway.js'), 'utf8');
    assert.strictEqual(popupSrc.includes('await new Promise((resolveHud) =>'), true, 'checkAndRefreshPrivacyReadinessHUD must await message callback');
    assert.strictEqual(popupSrc.includes('[원인: ${verDetailRaw}]'), true, 'popup.js must surface exact diagnostic reason instead of hiding failure');
    assert.strictEqual(/probeProxyCanary\(canaryUrl,\s*7[05]00\)/.test(pgSrc), true, 'runPreflight must allow >=7000ms for residential canary');
  });

  // TEST 15: RC37 Side Panel Clear Version Display + AutoForm Master Updater Hub (Trusted Sibling vs Rogue Fail-Closed)
  await runTest('15. RC37 AutoForm side panel version bar, GET /app/update/current, & Master Updater Hub fail-closed checks', async () => {
    const popupHtml = fs.readFileSync(path.join(ROOT, 'extension', 'popup.html'), 'utf8');
    const popupJs = fs.readFileSync(path.join(ROOT, 'extension', 'popup.js'), 'utf8');
    const bgCode = fs.readFileSync(path.join(ROOT, 'extension', 'background.js'), 'utf8');
    const buildMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'build-meta.json'), 'utf8'));
    const studioHtml = fs.readFileSync(path.join(ROOT, 'extension', 'email-studio', 'index.html'), 'utf8');

    assert.strictEqual(popupHtml.includes('id="sidepanel-version-update-bar"'), true, 'popup.html missing top version/update bar');
    assert.strictEqual(popupHtml.includes('id="sidepanel-version-pill"'), true, 'popup.html missing version pill');
    assert.strictEqual(popupHtml.includes('id="btn-sidepanel-check-update"'), true, 'popup.html missing check-update button');
    assert.strictEqual(popupHtml.includes('id="btn-sidepanel-install-update"'), true, 'popup.html missing install-update button');
    assert.strictEqual(popupHtml.includes('id="build-provenance-badge"'), true, 'popup.html must preserve legacy provenance badge');
    assert.strictEqual(studioHtml.includes('id="studioVersionLabel"'), true, 'email-studio/index.html missing dynamic version label');
    assert.strictEqual(buildMeta.packageVersion, '7.1.0');
    assert.strictEqual(popupJs.includes('initSidePanelVersionAndUpdater'), true);
    assert.strictEqual(bgCode.includes("GET_APP_VERSION_INFO: '/app/update/current'"), true);

    // VM runtime check of Master external updater endpoints
    const extListeners = [];
    const fetchedUrls = [];
    const chromeMock = {
      storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
      proxy: { settings: { get: (_o, cb) => cb && cb({ levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } }), set: (_o, cb) => cb && cb(), clear: (_o, cb) => cb && cb() } },
      privacy: { network: { webRTCIPHandlingPolicy: { set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() }, networkPredictionEnabled: { set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() } } },
      runtime: {
        id: SUITE_IDS.autoform,
        lastError: null,
        getManifest: () => ({ version: '7.0.0' }),
        onMessage: { addListener: () => {} },
        onMessageExternal: { addListener: (fn) => extListeners.push(fn) },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        sendMessage: (_id, _msg, cb) => cb && cb({}),
        sendNativeMessage: (_host, _msg, cb) => cb && cb({ ok: true, token: 'mock_sidecar_token_1234567890abcdef' })
      },
      tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, query: (_q, cb) => cb && cb([]) },
      windows: { onRemoved: { addListener: () => {} } },
      alarms: { onAlarm: { addListener: () => {} }, create: () => {}, clear: () => {} },
      webRequest: { onAuthRequired: { addListener: () => {} } },
      action: { onClicked: { addListener: () => {} } },
      sidePanel: { setPanelBehavior: () => Promise.resolve() },
      declarativeNetRequest: { updateDynamicRules: () => Promise.resolve(), getDynamicRules: () => Promise.resolve([]) }
    };
    const sandbox = {
      chrome: chromeMock,
      importScripts: () => {},
      fetch: async (url, opts) => {
        const u = String(url);
        fetchedUrls.push({ url: u, method: (opts && opts.method) || 'GET' });
        if (u.endsWith('/app/update/current')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, current: { packageVersion: '7.1.0', commitShort: 'rc37test' } }) };
        }
        if (u.endsWith('/app/update/check')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, current: { packageVersion: '7.1.0', commitShort: 'old00001' }, latest: { tagName: 'v7.1.0-rc37-new99999', commitShort: 'new99999' }, updateAvailable: true, alreadyUpToDate: false }) };
        }
        if (u.endsWith('/app/update/install')) {
          const parsedBody = JSON.parse(opts.body || '{}');
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: Boolean(parsedBody.confirmInstall), verifiedSha256: 'a'.repeat(64), message: '설치 시작' }) };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
      },
      AbortController, setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
      console: { log: () => {}, info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
      URL, URLSearchParams, Date, Math, JSON, Object, Array, Set, Map, RegExp, Error, Promise, Number, String, Boolean
    };
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(bgCode, sandbox, { filename: 'background.js' });
    const listener = extListeners[extListeners.length - 1];

    // Trusted sibling GET_VERSION_INFO
    const vResp = await new Promise((resolve) => {
      listener({ action: 'XPIDER_COOP_GET_VERSION_INFO', protocol: 'XPIDER_COOP_PROXY_V1' }, { id: SUITE_IDS.gmaps }, resolve);
    });
    assert.strictEqual(vResp.ok, true);
    assert.strictEqual(vResp.current.commitShort, 'rc37test');
    assert.strictEqual(vResp.handledByMaster, true);

    // Trusted sibling CHECK_UPDATE
    const cResp = await new Promise((resolve) => {
      listener({ action: 'XPIDER_COOP_CHECK_UPDATE', protocol: 'XPIDER_COOP_PROXY_V1' }, { id: SUITE_IDS.bizfinder }, resolve);
    });
    assert.strictEqual(cResp.ok, true);
    assert.strictEqual(cResp.updateAvailable, true);
    assert.strictEqual(cResp.latest.tagName, 'v7.1.0-rc37-new99999');

    // Trusted sibling INSTALL_UPDATE without confirmInstall === true MUST fail-closed
    const noConfirmResp = await new Promise((resolve) => {
      listener({ action: 'XPIDER_COOP_INSTALL_UPDATE', protocol: 'XPIDER_COOP_PROXY_V1' }, { id: SUITE_IDS.crawler }, resolve);
    });
    assert.strictEqual(noConfirmResp.ok, false);
    assert.strictEqual(noConfirmResp.reason, 'UPDATE_CONFIRMATION_REQUIRED');

    // Trusted sibling INSTALL_UPDATE WITH confirmInstall === true succeeds
    const instResp = await new Promise((resolve) => {
      listener({ action: 'XPIDER_COOP_INSTALL_UPDATE', protocol: 'XPIDER_COOP_PROXY_V1', confirmInstall: true, tagName: 'v7.1.0-rc37-new99999' }, { id: SUITE_IDS.bingmaps }, resolve);
    });
    assert.strictEqual(instResp.ok, true);
    assert.strictEqual(instResp.verifiedSha256.length, 64);

    // Rogue unknown 6th extension MUST be blocked on updater actions
    const rogueResp = await new Promise((resolve) => {
      listener({ action: 'XPIDER_COOP_CHECK_UPDATE', protocol: 'XPIDER_COOP_PROXY_V1' }, { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, resolve);
    });
    assert.strictEqual(rogueResp.ok, false);
    assert.strictEqual(rogueResp.error, 'UNAUTHORIZED_SENDER');

    // Real EmailTestSidecar GET /app/update/current local-only endpoint check
    const { EmailTestSidecar } = require(path.join(ROOT, 'companion', 'email-test-sidecar.js'));
    const tmpSidecar = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc37_sidecar_'));
    const scPort = await getFreePort();
    fs.writeFileSync(path.join(tmpSidecar, 'RELEASE_PROVENANCE.json'), JSON.stringify({ packageVersion: '7.1.0', commitShort: 'beef1234' }), 'utf8');
    const sidecar = new EmailTestSidecar({
      trustedTestMode: true,
      port: scPort,
      stateDir: tmpSidecar,
      token: 'test_rc37_sidecar_tok_1234567890'
    });
    sidecar.appUpdater.appRoot = tmpSidecar;
    try {
      await sidecar.start();
      const curRes = await httpReq({
        port: scPort,
        path: '/app/update/current',
        headers: { Authorization: 'Bearer test_rc37_sidecar_tok_1234567890' }
      });
      assert.strictEqual(curRes.status, 200);
      assert.strictEqual(curRes.json.ok, true);
      assert.strictEqual(curRes.json.current.commitShort, 'beef1234');
    } finally {
      await sidecar.stop().catch(() => {});
      fs.rmSync(tmpSidecar, { recursive: true, force: true });
    }
  });

  // TEST 16: RC37 Non-Destructive Sibling Version Bar Injection (Root + Subdir HTML) & XpiderSetup.cs AutoForm Sync
  await runTest('16. RC37 Sibling patcher injects CSP-safe version bar into root & subdir HTML without mutating source', async () => {
    const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc37_vbar_'));
    try {
      // Synthetic BizFinder fixture with sidePanel/panel.html (subdirectory) + UTF-8 BOM
      const synBizSrc = path.join(tmpStage, 'syn_biz_src');
      fs.mkdirSync(path.join(synBizSrc, 'sidePanel'), { recursive: true });
      const origBizHtml = '\uFEFF<!doctype html><html><body><div>BizFinder</div></body></html>\n';
      fs.writeFileSync(path.join(synBizSrc, 'manifest.json'), '\uFEFF' + JSON.stringify({
        manifest_version: 3,
        name: 'BizFinder Pro',
        version: '3.2.0',
        side_panel: { default_path: 'sidePanel/panel.html' },
        background: { service_worker: 'background.js' }
      }, null, 2), 'utf8');
      fs.writeFileSync(path.join(synBizSrc, 'background.js'), 'console.log("biz");\n', 'utf8');
      fs.writeFileSync(path.join(synBizSrc, 'sidePanel', 'panel.html'), origBizHtml, 'utf8');

      const bizOut = path.join(tmpStage, 'biz_out');
      const bizRes = patchStagedSiblingExtension({
        role: 'bizfinder',
        sourceExtDir: synBizSrc,
        targetExtDir: bizOut,
        suiteVersion: 'v7.1.0-rc37',
        rcLabel: 'RC37',
        commitShort: 'abcd1234'
      });
      assert.strictEqual(bizRes.ok, true);
      assert.strictEqual(bizRes.versionBarInjected, true);
      assert.strictEqual(bizRes.versionBarScriptSrc, '../modules/xpider-suite-version-bar.js');

      const patchedBizHtml = fs.readFileSync(path.join(bizOut, 'sidePanel', 'panel.html'), 'utf8');
      assert.strictEqual(patchedBizHtml.includes('<script src="../modules/xpider-suite-version-bar.js"></script>'), true);
      const bizMeta = JSON.parse(fs.readFileSync(path.join(bizOut, 'suite-meta.json'), 'utf8'));
      assert.strictEqual(bizMeta.commitShort, 'abcd1234');
      assert.strictEqual(bizMeta.masterExtensionId, SUITE_IDS.autoform);
      assert.strictEqual(bizMeta.appShortName, 'BizFinder');

      const barSrc = fs.readFileSync(path.join(bizOut, 'modules', 'xpider-suite-version-bar.js'), 'utf8');
      assert.strictEqual(/onclick\s*=|eval\s*\(/i.test(barSrc), false, 'Version bar must be 100% MV3 CSP-safe');
      new vm.Script(barSrc, { filename: 'xpider-suite-version-bar.js' });

      // Confirm source fixture remained 100% untouched
      assert.strictEqual(fs.readFileSync(path.join(synBizSrc, 'sidePanel', 'panel.html'), 'utf8'), origBizHtml);

      // Verify XpiderSetup.cs syncs Extensions\01_XPIDER_AutoForm_Sender_Pro on standalone update
      const cs = fs.readFileSync(SETUP_CS_PATH, 'utf8');
      assert.strictEqual(cs.includes('01_XPIDER_AutoForm_Sender_Pro'), true);
      assert.strictEqual(cs.includes('SUITE_AUTOFORM_SYNCED'), true);
    } finally {
      fs.rmSync(tmpStage, { recursive: true, force: true });
    }
  });

  // TEST 17: RC38 Decodo Dead-Sticky-Port Failover (HTTP 522 -> Fallback Port) + Strict HTTP 407 Fail-Closed
  await runTest('17. RC38 Decodo dead sticky port (HTTP 522) auto-fails over to live port while HTTP 407 stays strict Fail-Closed', async () => {
    const net = require('node:net');
    const residentialAdapter = require(path.join(ROOT, 'companion', 'residential-proxy-adapter.js'));

    const fbList = residentialAdapter.buildDecodoFallbackPorts({ host: 'us.decodo.com', port: 10001 });
    assert.deepStrictEqual(fbList, [10002, 10003, 10004, 10005, 10000]);

    let healthyHits = 0;
    const startMockProxy = (responseHead) => new Promise((resolve) => {
      const srv = net.createServer((sock) => {
        sock.once('data', () => {
          if (responseHead.includes('200')) healthyHits++;
          sock.write(responseHead);
        });
      });
      srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
    });

    const dead522 = await startMockProxy('HTTP/1.1 522 Origin Connection Time-out\r\n\r\n');
    const live200 = await startMockProxy('HTTP/1.1 200 Connection Established\r\n\r\n');
    const auth407 = await startMockProxy('HTTP/1.1 407 Proxy Authentication Required\r\nX-Error-Message: Invalid credentials\r\n\r\n');

    try {
      // 1. Dead sticky port (522) automatically fails over to healthy fallback port
      const okRes = await residentialAdapter.probe(
        { host: '127.0.0.1', port: dead522.port, type: 'HTTP_PROXY', username: 'user-test' },
        {
          password: 'pass-test',
          fallbackPorts: [live200.port],
          timeoutMs: 3000,
          verifyProtectionAndProvenance: false,
          observe: async (sock) => { try { sock.destroy(); } catch (_) {} return '98.45.12.34'; }
        }
      );
      assert.strictEqual(okRes.status, 'EGRESS_VERIFIED');
      assert.strictEqual(okRes.sendAllowed, true);
      assert.strictEqual(okRes.activePort, live200.port);

      // 2. HTTP 407 AUTH_FAILED must NEVER hop to fallback port (strict Fail-Closed!)
      const hitsBefore407 = healthyHits;
      const fail407 = await residentialAdapter.probe(
        { host: '127.0.0.1', port: auth407.port, type: 'HTTP_PROXY', username: 'user-test' },
        {
          password: 'wrong-pass',
          fallbackPorts: [live200.port],
          timeoutMs: 3000,
          verifyProtectionAndProvenance: false,
          observe: async (sock) => { try { sock.destroy(); } catch (_) {} return '98.45.12.34'; }
        }
      );
      assert.strictEqual(fail407.status, 'AUTH_FAILED');
      assert.strictEqual(fail407.sendAllowed, false);
      assert.strictEqual(healthyHits, hitsBefore407, 'HTTP 407 MUST NEVER try fallback ports');
    } finally {
      dead522.srv.close();
      live200.srv.close();
      auth407.srv.close();
    }
  });

  // TEST 18: RC38 REMOTE_EGRESS_REPAIR_REQUIRED Decodo Recovery (Zero Death Spiral), Single-Blip Grace, Seed Hygiene & Check IP Probe
  await runTest('18. RC38 Eliminates REMOTE_EGRESS_REPAIR_REQUIRED death spiral, adds single-blip grace, cleans installer seed & wires Check IP probe', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc38_heal_'));
    const ctrlPort = await getFreePort();
    const proxyPort = await getFreePort();
    const cfgPath = path.join(tmpDir, 'egress_pool_config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      version: '1.0.3',
      nodes: [{ id: 'dead-do', host: '198.51.100.1', port: 8443, type: 'HTTPS_PROXY', active: true }],
      residentialProxySelected: true,
      residentialProxyConfig: { id: 'residential-upstream-primary', host: 'us.decodo.com', port: 10001, type: 'HTTP_PROXY', username: 'user-rc38' },
      physicalGate: { enabled: false }
    }, null, 2));

    const svc = new PrivacyRelayService({
      companionDir: tmpDir,
      configFile: cfgPath,
      tokenFile: path.join(tmpDir, '.control_token'),
      controlPort: ctrlPort,
      proxyPort,
      disableAutoMigration: true,
      enableContinuousHealthMonitor: false,
      skipStartupResidentialProbe: true,
      maxReconnectAttempts: 1,
      reconnectBaseBackoffMs: 30,
      reconnectMaxBackoffMs: 50
    });
    let shouldSucceed = false;
    let probeCalls = 0;
    svc.probeResidentialUpstream = async (opts = {}) => {
      probeCalls++;
      if (shouldSucceed) {
        svc.residentialConsecutiveFailures = 0;
        svc.activeResidentialPort = 10002;
        svc.residentialProxyState = {
          status: 'EGRESS_VERIFIED',
          detail: 'OK',
          activePort: 10002,
          observedIp: '73.112.44.91',
          observedIpMasked: '73.112.*.*',
          residentialVerified: true,
          sendAllowed: true,
          checkedAt: new Date().toISOString()
        };
        return svc.residentialProxyState;
      }
      if (opts.preserveFreshOnSingleTransient && svc.isResidentialReadyNow() && svc.residentialConsecutiveFailures < 1) {
        svc.residentialConsecutiveFailures++;
        return { status: 'PROXY_UNREACHABLE', detail: 'HTTP_522', sendAllowed: false, transientGracePreserved: true };
      }
      svc.residentialConsecutiveFailures++;
      svc.residentialProxyState = { status: 'PROXY_UNREACHABLE', detail: 'HTTP_522', sendAllowed: false, checkedAt: new Date().toISOString() };
      return svc.residentialProxyState;
    };

    try {
      await svc.start();
      // Force service into REMOTE_EGRESS_REPAIR_REQUIRED (where old code got trapped probing dead DO node forever!)
      svc.reconnectAttempt = 1;
      shouldSucceed = true;
      svc.scheduleSelfHealingReconnect('RESIDENTIAL_UPSTREAM_PROXY_UNREACHABLE');
      assert.strictEqual(svc.lifecycleState, 'REMOTE_EGRESS_REPAIR_REQUIRED');
      await new Promise(r => setTimeout(r, 140));
      assert.strictEqual(svc.relayReady, true, 'Must recover from REMOTE_EGRESS_REPAIR_REQUIRED via Decodo keepalive');
      assert.strictEqual(svc.lifecycleState, 'READY');
      assert.strictEqual(svc.getEffectiveResidentialConfig().port, 10002);

      // Single-blip grace window: strike 1 preserves relayReady=true; strike 2 fails closed
      shouldSucceed = false;
      const g1 = await svc.refreshActiveNodeHealth();
      assert.strictEqual(g1.verified, true);
      assert.strictEqual(g1.transientGrace, true);
      assert.strictEqual(svc.relayReady, true, 'Strike 1 transient HTTP_522 must preserve fresh READY state');

      const g2 = await svc.refreshActiveNodeHealth();
      assert.strictEqual(g2.verified, false);
      assert.strictEqual(svc.relayReady, false, 'Strike 2 consecutive failure MUST enforce Fail-Closed');

      // Static contract checks for RC38 installer hygiene, migration sync, Check IP live probe & boot auto-connect
      const ps1 = fs.readFileSync(path.join(ROOT, 'scripts', 'build_xpider_all5_suite_installer.ps1'), 'utf8');
      assert.strictEqual(ps1.includes('"egress_pool_config.json"'), true, 'All-5 builder must exclude stale repo egress_pool_config.json');
      assert.strictEqual(ps1.includes('".control_token"'), true, 'All-5 builder must exclude stale repo .control_token');
      const pgJs = fs.readFileSync(path.join(ROOT, 'extension', 'modules', 'privacy-gateway.js'), 'utf8');
      assert.strictEqual(pgJs.includes('async triggerRelayLiveProbe('), true, 'PrivacyGateway must expose triggerRelayLiveProbe for Check IP recovery');
      const bgJs = fs.readFileSync(path.join(ROOT, 'extension', 'background.js'), 'utf8');
      assert.strictEqual(bgJs.includes('Auto-connected fresh Chrome profile to verified Privacy Relay'), true, 'background.js must auto-connect fresh Chrome on boot when Relay is READY');
    } finally {
      await svc.stop().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // TEST 19: RC39 GitHub Public Updater Zero-Clobber & Blank-Username Self-Heal from Global Backup + Top Version Bar Order
  await runTest('19. RC39 Public updater never clobbers egress_pool_config.json, self-heals blank username from global backup, & keeps version bar at top', async () => {
    const pubPs1 = fs.readFileSync(path.join(ROOT, 'scripts', 'build_windows_installer.ps1'), 'utf8');
    assert.strictEqual(pubPs1.includes('"egress_pool_config.json"'), true, 'Public builder must exclude egress_pool_config.json');
    assert.strictEqual(pubPs1.includes('".control_token"'), true, 'Public builder must exclude .control_token');
    assert.strictEqual(pubPs1.includes('".private_egress_transaction.json"'), true, 'Public builder must exclude .private_egress_transaction.json');

    const cs = fs.readFileSync(SETUP_CS_PATH, 'utf8');
    assert.strictEqual(cs.includes('PRESERVED_RUNTIME_STATE'), true, 'XpiderSetup.cs must preserve existing companion runtime state on extract');

    const popupHtml = fs.readFileSync(path.join(ROOT, 'extension', 'popup.html'), 'utf8');
    assert.strictEqual(popupHtml.indexOf('id="sidepanel-version-update-bar"') < popupHtml.indexOf('<header class="premium-header">'), true, 'Top version bar must appear above premium-header');

    // Simulate clobbered App/companion/egress_pool_config.json (blank username) + intact %LOCALAPPDATA%\XPIDER_Privacy_Relay backup
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc39_heal_'));
    const compDir = path.join(tmpRoot, 'App', 'companion');
    const globalDir = path.join(tmpRoot, 'XPIDER_Privacy_Relay');
    fs.mkdirSync(compDir, { recursive: true });
    fs.mkdirSync(globalDir, { recursive: true });

    const clobberedPoolPath = path.join(compDir, 'egress_pool_config.json');
    fs.writeFileSync(clobberedPoolPath, JSON.stringify({
      version: '1.0.3',
      nodes: [],
      residentialProxySelected: true,
      residentialProxyConfig: { id: 'residential-upstream-primary', host: 'us.decodo.com', port: 10001, type: 'HTTP_PROXY', username: '' }
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(globalDir, 'egress_pool_config.json'), JSON.stringify({
      version: '1.0.3',
      nodes: [],
      residentialProxySelected: true,
      residentialProxyConfig: { id: 'residential-upstream-primary', host: 'us.decodo.com', port: 10001, type: 'HTTP_PROXY', username: 'sp_healed_user' }
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(compDir, '.local_credentials.json'), JSON.stringify({
      'residential-upstream-primary': 'ENV:XPIDER_RC39_MOCK_PASS',
      nodes: { 'residential-upstream-primary': { credentialRef: 'ENV:XPIDER_RC39_MOCK_PASS' } }
    }, null, 2), 'utf8');

    const svc = new PrivacyRelayService({
      companionDir: compDir,
      configFile: clobberedPoolPath,
      tokenFile: path.join(compDir, '.control_token'),
      globalBackupDir: globalDir,
      disableAutoMigration: true,
      enableContinuousHealthMonitor: false,
      skipStartupResidentialProbe: true
    });
    try {
      assert.strictEqual(svc.residentialProxyConfig.username, 'sp_healed_user', 'loadConfig must self-heal blank username from global backup');
      assert.strictEqual(svc.getResidentialAuthMode(), 'USERNAME_PASSWORD');
      const healedOnDisk = JSON.parse(fs.readFileSync(clobberedPoolPath, 'utf8'));
      assert.strictEqual(healedOnDisk.residentialProxyConfig.username, 'sp_healed_user', 'Healed config must be persisted back to App/companion');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  // TEST 20: RC40 payloadHasSuite Updater Fix, winsec Multi-Store Decrypt Fallback + Alias, Credential Merge Guard & 407 UI Diagnostics
  await runTest('20. RC40 payloadHasSuite updater gate, winsec decryptable fallback/alias, global cred merge guard & 407 diagnostics', async () => {
    const cs = fs.readFileSync(SETUP_CS_PATH, 'utf8');
    assert.strictEqual(cs.includes('bool payloadHasSuite = false;'), true, 'XpiderSetup.cs must track payloadHasSuite from actual zip entries');
    assert.strictEqual(cs.includes('if (payloadHasSuite && Directory.Exists(bundledSuiteSrc))'), true, 'XpiderSetup.cs must gate suite deploy on payloadHasSuite');
    assert.strictEqual(cs.includes('SUITE_CACHE_AUTOFORM_SYNCED'), true, 'XpiderSetup.cs must refresh cached App\\extensions_suite\\01_XPIDER_AutoForm_Sender_Pro on standalone updates');

    const pgJs = fs.readFileSync(path.join(ROOT, 'extension', 'modules', 'privacy-gateway.js'), 'utf8');
    assert.strictEqual(pgJs.includes('CRED_UNDECRYPTABLE'), true, 'privacy-gateway.js must surface CRED_UNDECRYPTABLE on 407');
    assert.strictEqual(pgJs.includes('residentialCredentialDecryptable'), true, 'privacy-gateway.js must forward residentialCredentialDecryptable');
    const popJs = fs.readFileSync(path.join(ROOT, 'extension', 'popup.js'), 'utf8');
    assert.strictEqual(popJs.includes('DPAPI 복호화 실패'), true, 'popup.js must surface DPAPI decryption failure in 407 UI');

    // Test winsec multi-store fallback (undecryptable global store -> decryptable package store) + decodo-ip-auth alias + mirror merge
    const winsec = require(path.join(ROOT, 'companion', 'winsec.js'));
    const stateMigrator = require(path.join(ROOT, 'companion', 'state-migrator.js'));
    const updater = require(path.join(ROOT, 'companion', 'xpider-app-updater.js'));
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc40_resil_'));
    const fakeLocalAppData = path.join(tmpRoot, 'LocalAppData');
    const globalPrivDir = path.join(fakeLocalAppData, 'XPIDER_Privacy_Relay');
    const pkgCompDir = path.join(tmpRoot, 'App', 'companion');
    fs.mkdirSync(globalPrivDir, { recursive: true });
    fs.mkdirSync(pkgCompDir, { recursive: true });
    const origLocal = process.env.LOCALAPPDATA;
    const origDisableGlobal = process.env.XPIDER_DISABLE_GLOBAL_CRED_STORE;
    const origEnvPass = process.env.XPIDER_RC40_TEST_PASS;
    try {
      process.env.LOCALAPPDATA = fakeLocalAppData;
      delete process.env.XPIDER_DISABLE_GLOBAL_CRED_STORE;
      process.env.XPIDER_RC40_TEST_PASS = 'rc40-valid-pass';

      // Global store has undecryptable DPAPI blob for residential-upstream-primary + valid do-node
      fs.writeFileSync(path.join(globalPrivDir, '.local_credentials.json'), JSON.stringify({
        'do-node-1': 'ENV:XPIDER_RC40_TEST_PASS',
        'residential-upstream-primary': 'dpapi:CORRUPTED_OTHER_PC_BLOB',
        nodes: {
          'do-node-1': { credentialRef: 'ENV:XPIDER_RC40_TEST_PASS' },
          'residential-upstream-primary': { credentialRef: 'dpapi:CORRUPTED_OTHER_PC_BLOB' }
        }
      }, null, 2));
      // Package companion store has decryptable credential for residential-upstream-primary (and lacks do-node-1)
      fs.writeFileSync(path.join(pkgCompDir, '.local_credentials.json'), JSON.stringify({
        'residential-upstream-primary': 'ENV:XPIDER_RC40_TEST_PASS',
        nodes: { 'residential-upstream-primary': { credentialRef: 'ENV:XPIDER_RC40_TEST_PASS' } }
      }, null, 2));

      // 1. Hydrate with mismatched id 'decodo-ip-auth': must alias to residential-upstream-primary AND skip undecryptable global blob to pick decryptable pkgCompDir ref!
      const hyd = winsec.hydrateNode({ id: 'decodo-ip-auth', host: 'us.decodo.com', port: 10001 }, pkgCompDir);
      assert.strictEqual(hyd.credentialRef, 'ENV:XPIDER_RC40_TEST_PASS', 'hydrateNode must skip undecryptable blob and alias decodo-ip-auth -> residential-upstream-primary');

      // 2. mirrorStateToGlobalBackup must MERGE .local_credentials.json (keeping global do-node-1 while updating residential-upstream-primary)
      stateMigrator.mirrorStateToGlobalBackup(pkgCompDir);
      const mergedGlobal = JSON.parse(fs.readFileSync(path.join(globalPrivDir, '.local_credentials.json'), 'utf8'));
      assert.strictEqual(mergedGlobal['do-node-1'], 'ENV:XPIDER_RC40_TEST_PASS', 'mirror must preserve existing global node credentials');
      assert.strictEqual(mergedGlobal['residential-upstream-primary'], 'ENV:XPIDER_RC40_TEST_PASS', 'mirror must merge updated package credential');

      // 3. readInstalledProvenance must expose rcLabel
      const provRoot = path.join(tmpRoot, 'ProvRoot');
      fs.mkdirSync(provRoot, { recursive: true });
      fs.writeFileSync(path.join(provRoot, 'RELEASE_PROVENANCE.json'), JSON.stringify({
        app: 'XPIDER AutoForm Sender Pro',
        packageVersion: '7.1.0',
        rcLabel: 'RC40',
        commitShort: 'abcdef12'
      }));
      const prov = updater.readInstalledProvenance(provRoot);
      assert.strictEqual(prov.rcLabel, 'RC40');
      assert.strictEqual(prov.commitShort, 'abcdef12');
    } finally {
      if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
      if (origDisableGlobal === undefined) delete process.env.XPIDER_DISABLE_GLOBAL_CRED_STORE; else process.env.XPIDER_DISABLE_GLOBAL_CRED_STORE = origDisableGlobal;
      if (origEnvPass === undefined) delete process.env.XPIDER_RC40_TEST_PASS; else process.env.XPIDER_RC40_TEST_PASS = origEnvPass;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  // TEST 21: RC41 All-5 Genuine PNG Icons + ICO, Accurate PENDING=0/Already-Sent UI Message & Grand Reset Endpoint
  await runTest('21. RC41 All-5 true PNG icons & ICO, accurate ALREADY_SENT_IN_CAMPAIGN UI message & Grand Reset fail-closed + preservation E2E', async () => {
    const isPng = (fp) => {
      if (!fs.existsSync(fp)) return false;
      const b = fs.readFileSync(fp);
      return b.length > 16 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47;
    };
    // 1. Verify AutoForm + all 4 sibling suite icons are true PNGs (16/32/48/128) & ICO is valid
    for (const sz of [16, 32, 48, 128]) {
      assert.strictEqual(isPng(path.join(ROOT, 'extension', 'icons', `icon${sz}.png`)), true, `AutoForm icon${sz}.png must be genuine PNG`);
      for (const role of ['gmaps', 'bingmaps', 'crawler', 'bizfinder']) {
        assert.strictEqual(isPng(path.join(ROOT, 'scripts', 'suite-icons', role, `icon${sz}.png`)), true, `${role} icon${sz}.png must be genuine PNG`);
      }
    }
    const icoBuf = fs.readFileSync(path.join(ROOT, 'installer', 'xpider.ico'));
    assert.strictEqual(icoBuf.length > 1000 && icoBuf[0] === 0 && icoBuf[1] === 0 && icoBuf[2] === 1 && icoBuf[3] === 0, true, 'installer/xpider.ico must be a valid Windows ICO');

    const afMf = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
    for (const sz of ['16', '32', '48', '128']) {
      assert.strictEqual(afMf.icons[sz], `icons/icon${sz}.png`);
      assert.strictEqual(afMf.action.default_icon[sz], `icons/icon${sz}.png`);
    }

    // 2. Verify patchStagedSiblingExtension fixes missing action.default_icon & fake JPEG-as-PNG on BizFinder sibling
    const tmpSib = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc41_icon_'));
    try {
      const fakeSrc = path.join(tmpSib, 'src');
      const patchedDst = path.join(tmpSib, 'dst');
      fs.mkdirSync(path.join(fakeSrc, 'icons'), { recursive: true });
      fs.writeFileSync(path.join(fakeSrc, 'manifest.json'), JSON.stringify({
        manifest_version: 3,
        name: 'BizFinder Pro Synthetic',
        version: '3.2.0',
        background: { service_worker: 'background.js' },
        side_panel: { default_path: 'sidepanel.html' },
        icons: { '16': 'icons/icon16.png' }
      }, null, 2));
      fs.writeFileSync(path.join(fakeSrc, 'icons', 'icon16.png'), Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])); // fake JPEG!
      fs.writeFileSync(path.join(fakeSrc, 'icon.png'), Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x11])); // stale root icon.png!
      fs.writeFileSync(path.join(fakeSrc, 'background.js'), 'console.log("ok");\n');
      fs.writeFileSync(path.join(fakeSrc, 'sidepanel.html'), '<html><body>ok</body></html>\n');

      const pr = patchStagedSiblingExtension({ role: 'bizfinder', sourceExtDir: fakeSrc, targetExtDir: patchedDst });
      assert.strictEqual(pr.iconsInstalled, true);
      const patchedMf = JSON.parse(fs.readFileSync(path.join(patchedDst, 'manifest.json'), 'utf8'));
      for (const sz of ['16', '32', '48', '128']) {
        assert.strictEqual(patchedMf.icons[sz], `icons/icon${sz}.png`);
        assert.strictEqual(patchedMf.action.default_icon[sz], `icons/icon${sz}.png`);
        assert.strictEqual(isPng(path.join(patchedDst, 'icons', `icon${sz}.png`)), true);
      }
      assert.strictEqual(isPng(path.join(patchedDst, 'icon.png')), true, 'RC54: root icon.png must be mirrored from suite icon128.png');
      assert.strictEqual(
        fs.readFileSync(path.join(patchedDst, 'icon.png')).equals(fs.readFileSync(path.join(ROOT, 'scripts', 'suite-icons', 'bizfinder', 'icon128.png'))),
        true,
        'RC54: root icon.png bytes must match suite icon128.png'
      );
    } finally {
      fs.rmSync(tmpSib, { recursive: true, force: true });
    }

    // 3. Verify Email Studio UI contracts (favicon, ALREADY_SENT_IN_CAMPAIGN message, Grand Reset buttons + bg bridge)
    const studioHtml = fs.readFileSync(path.join(ROOT, 'extension', 'email-studio', 'index.html'), 'utf8');
    assert.strictEqual(studioHtml.includes('<link rel="icon" type="image/png" href="../icons/icon32.png">'), true);
    assert.strictEqual(studioHtml.includes('id="btnGrandResetHeader"'), true);
    assert.strictEqual(studioHtml.includes('id="btnGrandResetProd"'), true);
    const studioJs = fs.readFileSync(path.join(ROOT, 'extension', 'email-studio', 'email-template-studio.js'), 'utf8');
    assert.strictEqual(studioJs.includes('ALREADY_SENT_IN_CAMPAIGN'), true);
    assert.strictEqual(studioJs.includes('GRAND_RESET_EMAIL_STUDIO'), true);
    const bgJs = fs.readFileSync(path.join(ROOT, 'extension', 'background.js'), 'utf8');
    assert.strictEqual(bgJs.includes("GRAND_RESET_EMAIL_STUDIO: '/email/grand-reset'"), true);

    // 4. Live EmailTestSidecar POST /email/grand-reset E2E (fail-closed + active-run block + backup + selective wipe + preservation)
    const { EmailTestSidecar } = require(path.join(ROOT, 'companion', 'email-test-sidecar.js'));
    const tmpSidecar = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc41_grandreset_'));
    const scPort = await getFreePort();
    const scTok = 'rc41_grand_reset_test_token_1234567890';
    fs.writeFileSync(path.join(tmpSidecar, '.resend_api_key'), 're_test_preserved_key_12345678\n');
    fs.writeFileSync(path.join(tmpSidecar, '.image_host_config.json'), JSON.stringify({ provider: 'GITHUB_PUBLIC_REPO', owner: 'demo', repo: 'demo' }));
    fs.writeFileSync(path.join(tmpSidecar, '.suppressed_recipient_hashes.json'), JSON.stringify({ hashes: ['abc123suppressed'] }));
    fs.writeFileSync(path.join(tmpSidecar, '.email_draft_outbox.json'), JSON.stringify({
      version: 1,
      jobs: [{ idempotencyKey: 'default:old1', campaignId: 'default', status: 'DRAFT', recipientHash: 'h1' }],
      suppressed: [{ emailHash: 'optout_keep_1', reason: 'UNSUBSCRIBED' }]
    }));
    fs.writeFileSync(path.join(tmpSidecar, '.email_consent_ledger.json'), JSON.stringify({ records: [{ emailHash: 'h1' }] }));
    fs.writeFileSync(path.join(tmpSidecar, '.email_production_queue.json'), JSON.stringify({
      version: 1,
      items: [{ id: 'q1', campaignId: 'default', status: 'ACCEPTED' }]
    }));
    fs.writeFileSync(path.join(tmpSidecar, '.email_master_list.json'), JSON.stringify({ contacts: { a: 1 } }));
    fs.writeFileSync(path.join(tmpSidecar, '.email_campaign_waves.json'), JSON.stringify({ waves: ['default_wave2'] }));
    fs.writeFileSync(path.join(tmpSidecar, '.email_saved_campaigns.json'), JSON.stringify({ campaigns: [{ id: 'c1', name: 'Old Campaign' }] }));
    fs.writeFileSync(path.join(tmpSidecar, '.gmail_web_compose_state.json'), JSON.stringify({
      schemaVersion: 'xpider-gmail-web-compose-v1',
      accounts: [{ id: 'acct1', email: 'owner@example.com', active: true }],
      quotaEvents: [{ tsMs: Date.now(), accountId: 'acct1' }],
      sentHistoryKeys: ['default:hash1', 'default:hash2'],
      queue: { campaignId: 'old_camp', entries: [{ id: 'e1', email: 'lead@example.com' }] }
    }));

    const sidecar = new EmailTestSidecar({
      port: scPort,
      stateDir: tmpSidecar,
      trustedTestMode: true,
      token: scTok
    });
    const postSc = (p, bodyObj) => new Promise((resolve, reject) => {
      const payload = JSON.stringify(bodyObj || {});
      const req = http.request({
        hostname: '127.0.0.1',
        port: scPort,
        path: p,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${scTok}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      }, (res) => {
        let b = '';
        res.on('data', d => { b += d; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b) }));
      });
      req.on('error', reject);
      req.end(payload);
    });
    try {
      await sidecar.start();
      // 4a. Unconfirmed call MUST fail closed (400)
      const rUnconf = await postSc('/email/grand-reset', {});
      assert.strictEqual(rUnconf.status, 400);
      assert.strictEqual(rUnconf.json.reason, 'GRAND_RESET_CONFIRMATION_REQUIRED');
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.email_draft_outbox.json')), true);

      // 4b. Active send run MUST block reset (409)
      sidecar.pipeline._activeBgPromise = Promise.resolve();
      const rBusy = await postSc('/email/grand-reset', { confirmGrandReset: true });
      assert.strictEqual(rBusy.status, 409);
      assert.strictEqual(rBusy.json.reason, 'GRAND_RESET_BLOCKED_ACTIVE_RUN');
      sidecar.pipeline._activeBgPromise = null;

      // 4c. Confirmed Grand Reset succeeds, backs up, wipes history, preserves keys/unsubscribes/web-compose accounts
      const rOk = await postSc('/email/grand-reset', { confirmGrandReset: true, clearSavedCampaigns: true, preserveUnsubscribes: true });
      assert.strictEqual(rOk.status, 200);
      assert.strictEqual(rOk.json.ok, true);
      assert.strictEqual(rOk.json.status, 'GRAND_RESET_COMPLETE');
      assert.strictEqual(rOk.json.wipedCount >= 6, true);
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '_grand_reset_backups', rOk.json.backupFolder, '.email_draft_outbox.json')), true, 'Backup snapshot must contain prior outbox');
      // Outbox jobs wiped to 0 while legal opt-outs in suppressed are preserved!
      assert.strictEqual(sidecar.pipeline.outbox.data.jobs.length, 0, 'Outbox jobs must be wiped to 0');
      assert.strictEqual(sidecar.pipeline.outbox.data.suppressed.length, 1, 'Legal opt-outs in outbox.suppressed must be preserved');
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.email_consent_ledger.json')), false);
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.email_production_queue.json')), false);
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.email_master_list.json')), false);
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.email_campaign_waves.json')), false);
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.email_saved_campaigns.json')), false);
      // Preserved items
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.resend_api_key')), true, 'Resend API key MUST be preserved');
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.image_host_config.json')), true, 'Image host config MUST be preserved');
      assert.strictEqual(fs.existsSync(path.join(tmpSidecar, '.suppressed_recipient_hashes.json')), true, 'Legal unsubscribe suppression list MUST be preserved');
      // Gmail Web Compose preserved account but wiped queue + sentHistoryKeys
      assert.strictEqual(sidecar.gmailWebCompose.state.accounts.length, 1);
      assert.strictEqual(sidecar.gmailWebCompose.state.sentHistoryKeys.length, 0);
      assert.strictEqual(sidecar.gmailWebCompose.state.queue.entries.length, 0);
      assert.strictEqual(sidecar.campaignStore.listCampaigns().campaigns.length, 0);
    } finally {
      await sidecar.stop().catch(() => {});
      fs.rmSync(tmpSidecar, { recursive: true, force: true });
    }
  });

  // TEST 22: RC42 Email Studio Image Removal + Remote Hosted Image Listing & Fail-Closed Deletion
  await runTest('22. RC42 Remote image list & fail-closed delete (GitHub + Custom HTTPS PUT), cache invalidation, and Studio UI/bridge wiring', async () => {
    const studioHtml = fs.readFileSync(path.join(ROOT, 'extension', 'email-studio', 'index.html'), 'utf8');
    const studioJs = fs.readFileSync(path.join(ROOT, 'extension', 'email-studio', 'email-template-studio.js'), 'utf8');
    const bgJs = fs.readFileSync(path.join(ROOT, 'extension', 'background.js'), 'utf8');
    assert.strictEqual(studioHtml.includes('id="btnClearInsertedImage"'), true, 'Missing btnClearInsertedImage');
    assert.strictEqual(studioHtml.includes('id="btnDeleteCurrentRemoteImage"'), true, 'Missing btnDeleteCurrentRemoteImage');
    assert.strictEqual(studioHtml.includes('id="remoteImagesManagerPanel"'), true, 'Missing remoteImagesManagerPanel');
    assert.strictEqual(studioHtml.includes('id="btnRefreshRemoteImages"'), true, 'Missing btnRefreshRemoteImages');
    assert.strictEqual(studioHtml.includes('id="remoteImagesList"'), true, 'Missing remoteImagesList');
    assert.strictEqual(/<script(?![^>]*\bsrc=)[^>]*>/i.test(studioHtml), false, 'Studio HTML must not contain inline scripts');
    assert.strictEqual(studioJs.includes('LIST_UPLOADED_EMAIL_IMAGES'), true, 'Missing LIST_UPLOADED_EMAIL_IMAGES in studio');
    assert.strictEqual(studioJs.includes('DELETE_UPLOADED_EMAIL_IMAGE'), true, 'Missing DELETE_UPLOADED_EMAIL_IMAGE in studio');
    assert.strictEqual(studioJs.includes('clearInsertedImageFromTemplate'), true, 'Missing clearInsertedImageFromTemplate');
    assert.strictEqual(studioJs.includes('executeRemoteImageDelete'), true, 'Missing executeRemoteImageDelete');
    assert.strictEqual(/\bfetch\s*\(/.test(studioJs), false, 'MV3 Studio JS must not call fetch() directly');
    assert.strictEqual(bgJs.includes("LIST_UPLOADED_EMAIL_IMAGES: '/email/images/list'"), true, 'Background missing list route');
    assert.strictEqual(bgJs.includes("DELETE_UPLOADED_EMAIL_IMAGE: '/email/images/delete'"), true, 'Background missing delete route');

    const { EmailTestSidecar } = require(path.join(ROOT, 'companion', 'email-test-sidecar.js'));
    const tmpSidecar = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc42_imgdel_'));
    const scPort = await getFreePort();
    const scTok = 'rc42_img_delete_test_token_1234567890';
    // Valid 1x1 PNG buffer
    const png1x1 = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082',
      'hex'
    );
    const ghFiles = new Map();
    const mockCalls = [];
    const sha40 = (seed) => require('node:crypto').createHash('sha1').update(seed).digest('hex');

    const sidecar = new EmailTestSidecar({
      port: scPort,
      stateDir: tmpSidecar,
      trustedTestMode: true,
      token: scTok
    });
    sidecar.imageHost.httpRequest = async ({ url, method = 'GET', body = null }) => {
      mockCalls.push({ method, url });
      // GitHub repo check
      if (url === 'https://api.github.com/repos/demo-owner/demo-images' && method === 'GET') {
        return { statusCode: 200, headers: {}, bodyBuffer: Buffer.alloc(0), json: { private: false, default_branch: 'main', size: 10 }, error: null };
      }
      // GitHub Contents API
      const ghPrefix = 'https://api.github.com/repos/demo-owner/demo-images/contents/';
      if (url.startsWith(ghPrefix)) {
        const cleanUrl = url.split('?')[0];
        const relPath = cleanUrl.slice(ghPrefix.length).split('/').map(decodeURIComponent).join('/');
        if (method === 'PUT') {
          const contentBuf = Buffer.from(String(body && body.content || ''), 'base64');
          const fileSha = sha40(relPath + ':' + contentBuf.length + ':' + mockCalls.length);
          ghFiles.set(relPath, { buf: contentBuf, sha: fileSha });
          return { statusCode: 201, headers: {}, bodyBuffer: Buffer.alloc(0), json: { content: { path: relPath, sha: fileSha }, commit: { sha: sha40('c_' + fileSha) } }, error: null };
        }
        if (method === 'GET') {
          if (ghFiles.has(relPath)) {
            const f = ghFiles.get(relPath);
            return { statusCode: 200, headers: {}, bodyBuffer: Buffer.alloc(0), json: { type: 'file', path: relPath, name: path.posix.basename(relPath), sha: f.sha, size: f.buf.length }, error: null };
          }
          // Directory listing
          const dirPrefix = relPath ? relPath + '/' : '';
          const entries = [];
          const seenDirs = new Set();
          for (const [k, v] of ghFiles.entries()) {
            if (!k.startsWith(dirPrefix)) continue;
            const rest = k.slice(dirPrefix.length);
            const slashIdx = rest.indexOf('/');
            if (slashIdx === -1) {
              entries.push({ type: 'file', name: rest, path: k, sha: v.sha, size: v.buf.length });
            } else {
              const sub = rest.slice(0, slashIdx);
              if (!seenDirs.has(sub)) {
                seenDirs.add(sub);
                entries.push({ type: 'dir', name: sub, path: dirPrefix + sub });
              }
            }
          }
          if (entries.length === 0) return { statusCode: 404, headers: {}, bodyBuffer: Buffer.alloc(0), json: { message: 'Not Found' }, error: null };
          return { statusCode: 200, headers: {}, bodyBuffer: Buffer.alloc(0), json: entries, error: null };
        }
        if (method === 'DELETE') {
          const f = ghFiles.get(relPath);
          if (!f) return { statusCode: 404, headers: {}, bodyBuffer: Buffer.alloc(0), json: { message: 'Not Found' }, error: null };
          if (!body || body.sha !== f.sha) return { statusCode: 409, headers: {}, bodyBuffer: Buffer.alloc(0), json: { message: 'SHA mismatch' }, error: null };
          ghFiles.delete(relPath);
          return { statusCode: 200, headers: {}, bodyBuffer: Buffer.alloc(0), json: { commit: { sha: sha40('del_' + f.sha) } }, error: null };
        }
      }
      // GitHub raw anonymous public GET verification
      const rawPrefix = 'https://raw.githubusercontent.com/demo-owner/demo-images/main/';
      if (url.startsWith(rawPrefix) && method === 'GET') {
        const relPath = url.slice(rawPrefix.length);
        const f = ghFiles.get(relPath);
        if (!f) return { statusCode: 404, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: null };
        return { statusCode: 200, headers: { 'content-type': 'image/png' }, bodyBuffer: f.buf, json: null, error: null };
      }
      // Custom HTTPS PUT/DELETE
      if (url.startsWith('https://upload.example-cdn.test/')) {
        const key = url.slice('https://upload.example-cdn.test/'.length);
        if (method === 'PUT') { ghFiles.set('custom:' + key, { buf: body, sha: 'custom' }); return { statusCode: 200, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: null }; }
        if (method === 'DELETE') {
          if (!ghFiles.has('custom:' + key)) return { statusCode: 404, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: null };
          ghFiles.delete('custom:' + key);
          return { statusCode: 204, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: null };
        }
      }
      if (url.startsWith('https://cdn.example-cdn.test/') && method === 'GET') {
        const key = url.slice('https://cdn.example-cdn.test/'.length);
        const f = ghFiles.get('custom:' + key);
        if (!f) return { statusCode: 404, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: null };
        return { statusCode: 200, headers: { 'content-type': 'image/png' }, bodyBuffer: f.buf, json: null, error: null };
      }
      return { statusCode: 404, headers: {}, bodyBuffer: Buffer.alloc(0), json: null, error: null };
    };

    const reqSc = (method, p, bodyObj = null) => new Promise((resolve, reject) => {
      const payload = bodyObj !== null ? JSON.stringify(bodyObj) : null;
      const headers = { Authorization: `Bearer ${scTok}` };
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = http.request({ hostname: '127.0.0.1', port: scPort, path: p, method, headers }, (res) => {
        let b = '';
        res.on('data', d => { b += d; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b) }));
      });
      req.on('error', reject);
      if (payload !== null) req.end(payload);
      else req.end();
    });

    try {
      await sidecar.start();
      // Configure GitHub Public Repo
      const cfgRes = await reqSc('POST', '/email/images/host/config', {
        provider: 'GITHUB_PUBLIC_REPO',
        owner: 'demo-owner',
        repo: 'demo-images',
        branch: 'main',
        pathPrefix: 'images',
        token: 'ghp_test_rc42_synthetic_token_00001',
        userConsentConfirmed: true
      });
      assert.strictEqual(cfgRes.status, 200);

      // Empty listing initially
      const listEmpty = await reqSc('GET', '/email/images/list');
      assert.strictEqual(listEmpty.status, 200);
      assert.strictEqual(listEmpty.json.ok, true);
      assert.strictEqual(listEmpty.json.items.length, 0);

      // Upload image #1
      const up1 = await reqSc('POST', '/email/images/upload', {
        filename: 'banner.png',
        base64Data: png1x1.toString('base64'),
        publicUploadConsentConfirmed: true
      });
      assert.strictEqual(up1.status, 200);
      assert.strictEqual(up1.json.status, 'REMOTE_READY');
      assert.strictEqual(typeof up1.json.publicUrl, 'string');

      // Second upload of identical bytes hits idempotent cache
      const up1Replay = await reqSc('POST', '/email/images/upload', {
        filename: 'banner.png',
        base64Data: png1x1.toString('base64'),
        publicUploadConsentConfirmed: true
      });
      assert.strictEqual(up1Replay.json.idempotentReplay, true);

      // List returns 1 image with sha + publicUrl
      const list1 = await reqSc('GET', '/email/images/list');
      assert.strictEqual(list1.status, 200);
      assert.strictEqual(list1.json.items.length, 1);
      assert.strictEqual(list1.json.items[0].publicUrl, up1.json.publicUrl);
      assert.strictEqual(list1.json.items[0].sha.length, 40);

      // Fail-closed: unconfirmed delete -> 400
      const delNoConfirm = await reqSc('POST', '/email/images/delete', { publicUrl: up1.json.publicUrl });
      assert.strictEqual(delNoConfirm.status, 400);
      assert.strictEqual(delNoConfirm.json.reason, 'REMOTE_IMAGE_DELETE_CONFIRMATION_REQUIRED');

      // Fail-closed: path traversal / non-image / outside pathPrefix / foreign repo -> 400
      for (const badPayload of [
        { confirmRemoteDelete: true, relPath: 'images/../README.png' },
        { confirmRemoteDelete: true, relPath: 'images/20261209/secret.txt' },
        { confirmRemoteDelete: true, relPath: 'other-folder/20261209/pic.png' },
        { confirmRemoteDelete: true, publicUrl: 'https://raw.githubusercontent.com/other-owner/demo-images/main/images/20261209/pic.png' }
      ]) {
        const badRes = await reqSc('POST', '/email/images/delete', badPayload);
        assert.strictEqual(badRes.status, 400);
        assert.strictEqual(badRes.json.reason, 'INVALID_REMOTE_IMAGE_TARGET');
      }

      // Valid delete by publicUrl ONLY (auto-fetches SHA, deletes file, invalidates uploadCache)
      const del1 = await reqSc('POST', '/email/images/delete', {
        publicUrl: up1.json.publicUrl,
        confirmRemoteDelete: true
      });
      assert.strictEqual(del1.status, 200);
      assert.strictEqual(del1.json.ok, true);
      assert.strictEqual(del1.json.status, 'DELETED');
      assert.strictEqual(del1.json.cacheCleared, 1);

      // Listing is now empty again
      const listAfterDel = await reqSc('GET', '/email/images/list');
      assert.strictEqual(listAfterDel.status, 200);
      assert.strictEqual(listAfterDel.json.items.length, 0);

      // Re-uploading the exact same PNG performs a fresh upload (NOT stale cached replay!)
      const up2 = await reqSc('POST', '/email/images/upload', {
        filename: 'banner.png',
        base64Data: png1x1.toString('base64'),
        publicUploadConsentConfirmed: true
      });
      assert.strictEqual(up2.status, 200);
      assert.strictEqual(Boolean(up2.json.idempotentReplay), false, 'Cache must be invalidated after remote delete');

      // Valid delete by explicit relPath + sha from list
      const list2 = await reqSc('GET', '/email/images/list');
      assert.strictEqual(list2.json.items.length, 1);
      const del2 = await reqSc('POST', '/email/images/delete', {
        relPath: list2.json.items[0].path,
        sha: list2.json.items[0].sha,
        confirmRemoteDelete: true
      });
      assert.strictEqual(del2.status, 200);
      assert.strictEqual(del2.json.status, 'DELETED');

      // Custom HTTPS PUT host: listSupported=false, direct delete works, foreign host rejected
      const customCfg = await reqSc('POST', '/email/images/host/config', {
        provider: 'CUSTOM_HTTPS_PUT',
        uploadEndpoint: 'https://upload.example-cdn.test',
        publicBaseUrl: 'https://cdn.example-cdn.test',
        token: 'r2_test_rc42_synthetic_token_00002',
        userConsentConfirmed: true
      });
      assert.strictEqual(customCfg.status, 200);
      const customList = await reqSc('GET', '/email/images/list');
      assert.strictEqual(customList.status, 200);
      assert.strictEqual(customList.json.listSupported, false);
      const customUp = await reqSc('POST', '/email/images/upload', {
        filename: 'hero.png',
        base64Data: png1x1.toString('base64'),
        publicUploadConsentConfirmed: true
      });
      assert.strictEqual(customUp.status, 200);
      const customBad = await reqSc('POST', '/email/images/delete', {
        publicUrl: 'https://evil.example-cdn.test/email-assets/20261209/a.png',
        confirmRemoteDelete: true
      });
      assert.strictEqual(customBad.status, 400);
      assert.strictEqual(customBad.json.reason, 'INVALID_REMOTE_IMAGE_TARGET');
      const customDel = await reqSc('POST', '/email/images/delete', {
        publicUrl: customUp.json.publicUrl,
        confirmRemoteDelete: true
      });
      assert.strictEqual(customDel.status, 200);
      assert.strictEqual(customDel.json.status, 'DELETED');
    } finally {
      await sidecar.stop().catch(() => {});
      fs.rmSync(tmpSidecar, { recursive: true, force: true });
    }
  });

  // TEST 23: RC43 Personal Seed NTFS ACL Completeness & Self-Heal, DACL Cache Tamper Invalidation, and Single-Flight Native Pairing
  await runTest('23. RC43 All portable seed files hardened with NTFS ACLs, existing inherited ACLs self-heal, DACL cache invalidates on tamper, and 7x boot pairing collapses to 1', async () => {
    const { PORTABLE_TEXT_FILES, SENSITIVE_ACL_FILES, repairSidecarFileAcls, packPersonalSeed, applyPersonalSeed } =
      require(path.join(ROOT, 'companion', 'xpider-personal-migration.js'));
    const { verifyWindowsDacl, writeProtectedSecretFile } =
      require(path.join(ROOT, 'companion', 'email-test-sidecar-set-key.js'));
    const { EmailProductionPipeline } =
      require(path.join(ROOT, 'companion', 'email-production-pipeline.js'));
    const { execFileSync } = require('node:child_process');

    // 1. Every single PORTABLE_TEXT_FILES item MUST be in SENSITIVE_ACL_FILES
    for (const f of PORTABLE_TEXT_FILES) {
      assert.strictEqual(SENSITIVE_ACL_FILES.has(f), true, `Missing from SENSITIVE_ACL_FILES: ${f}`);
    }
    const setupCs = fs.readFileSync(SETUP_CS_PATH, 'utf8');
    assert.strictEqual(setupCs.includes('--repair-acls'), true, 'XpiderSetup.cs must run --repair-acls on Public updates too');

    // 2. Real Windows NTFS ACL self-heal & cache tamper invalidation
    if (process.platform === 'win32' && process.env.USERNAME) {
      const tmpAcl = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc43_acl_'));
      const srcDir = path.join(tmpAcl, 'src');
      const dstDir = path.join(tmpAcl, 'dst');
      const seedBin = path.join(tmpAcl, 'seed.bin');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(dstDir, { recursive: true });
      try {
        const unsubJson = JSON.stringify({ publicBaseUrl: 'https://unsubscribe.vivpr.pro', updatedAt: new Date().toISOString() }, null, 2) + '\n';
        const savedJson = JSON.stringify({ schemaVersion: 'xpider-full-campaign-store-v1', updatedAt: new Date().toISOString(), campaigns: [] }, null, 2) + '\n';
        fs.writeFileSync(path.join(srcDir, '.unsubscribe_config.json'), unsubJson, 'utf8');
        fs.writeFileSync(path.join(srcDir, '.email_saved_campaigns.json'), savedJson, 'utf8');

        // Reproduce exact RC41/RC42 bug on dstDir: pre-existing .unsubscribe_config.json with inherited/broad NTFS ACLs
        const brokenUnsub = path.join(dstDir, '.unsubscribe_config.json');
        fs.writeFileSync(brokenUnsub, unsubJson, 'utf8');
        execFileSync('icacls', [brokenUnsub, '/inheritance:e', '/grant', 'Users:(R)'], { stdio: 'pipe' });
        const pipePre = new EmailProductionPipeline({ stateDir: dstDir, trustedTestMode: false });
        const cfgPre = pipePre.getUnsubscribePublicConfig();
        assert.strictEqual(cfgPre.configured, false, 'Inherited NTFS ACL must fail closed before repair');
        assert.strictEqual(cfgPre.reason, 'UNSUBSCRIBE_CONFIG_ACL_INVALID');

        // Apply personal seed with overwriteExisting=false: MUST repair broken ACL in place AND write new saved campaigns securely!
        packPersonalSeed({ sourceStateDir: srcDir, outSeedPath: seedBin });
        const applied = applyPersonalSeed({
          seedPath: seedBin,
          targetStateDir: dstDir,
          overwriteExisting: false,
          trustedTestMode: false
        });
        assert.strictEqual(applied.applied.includes('.unsubscribe_config.json(acl-repaired)'), true, `Expected acl-repaired, got: ${applied.applied.join(', ')}`);
        assert.strictEqual(applied.applied.includes('.email_saved_campaigns.json'), true);

        const cfgPost = pipePre.getUnsubscribePublicConfig();
        assert.strictEqual(cfgPost.configured, true, 'Repaired .unsubscribe_config.json must immediately pass verifyWindowsDacl');
        assert.strictEqual(cfgPost.publicBaseUrl, 'https://unsubscribe.vivpr.pro');
        assert.strictEqual(verifyWindowsDacl(path.join(dstDir, '.email_saved_campaigns.json'), process.env.USERNAME), true);

        // Standalone repairSidecarFileAcls (used by Public GitHub updater)
        const brokenStandalone = path.join(dstDir, '.gmail_domain_config.json');
        fs.writeFileSync(brokenStandalone, '{"domain":"vivpr.pro"}\n', 'utf8');
        execFileSync('icacls', [brokenStandalone, '/inheritance:e', '/grant', 'Users:(R)'], { stdio: 'pipe' });
        const rep = repairSidecarFileAcls({ targetStateDir: dstDir, trustedTestMode: false });
        assert.strictEqual(rep.ok, true);
        assert.strictEqual(rep.repaired.includes('.gmail_domain_config.json'), true);
        assert.strictEqual(verifyWindowsDacl(brokenStandalone, process.env.USERNAME), true);

        // DACL positive cache MUST immediately invalidate if NTFS ACL is tampered with!
        const tamperFile = path.join(tmpAcl, 'tamper_test.json');
        writeProtectedSecretFile(tamperFile, '{"ok":true}\n');
        assert.strictEqual(verifyWindowsDacl(tamperFile, process.env.USERNAME), true);
        assert.strictEqual(verifyWindowsDacl(tamperFile, process.env.USERNAME), true); // cache hit
        await new Promise(r => setTimeout(r, 40));
        execFileSync('icacls', [tamperFile, '/grant', 'Users:(R)'], { stdio: 'pipe' });
        assert.throws(() => verifyWindowsDacl(tamperFile, process.env.USERNAME), /DACL_VERIFICATION_FAILED/);
      } finally {
        fs.rmSync(tmpAcl, { recursive: true, force: true });
      }
    }

    // 3. Single-flight Native Messaging pairing: 7 concurrent callers MUST spawn exactly 1 sendNativeMessage!
    const bgSrc = fs.readFileSync(path.join(ROOT, 'extension', 'background.js'), 'utf8');
    assert.strictEqual(bgSrc.includes('function pairEmailSidecarTokenSingleFlight'), true);
    const fnStart = bgSrc.indexOf('function pairEmailSidecarTokenSingleFlight');
    const fnEnd = bgSrc.indexOf('globalThis.pairEmailSidecarTokenSingleFlight = pairEmailSidecarTokenSingleFlight;');
    assert.ok(fnStart > 0 && fnEnd > fnStart, 'Unable to isolate pairEmailSidecarTokenSingleFlight');
    let nativeCalls = 0;
    const sb = {
      globalThis: null,
      Map,
      Promise,
      Number,
      Boolean,
      setTimeout,
      clearTimeout,
      chrome: {
        runtime: {
          lastError: null,
          sendNativeMessage: (host, msg, cb) => {
            nativeCalls++;
            setTimeout(() => cb({ ok: true, token: 'rc43_single_flight_paired_token_123456' }), 35);
          }
        }
      }
    };
    sb.globalThis = sb;
    vm.runInNewContext(bgSrc.slice(fnStart, fnEnd + 82), sb, { filename: 'rc43_single_flight.js' });
    const results7 = await Promise.all(
      Array.from({ length: 7 }, () => sb.pairEmailSidecarTokenSingleFlight(18990, { forceRefresh: false, ensureRunning: true }))
    );
    assert.strictEqual(nativeCalls, 1, `Expected exactly 1 native host spawn for 7 concurrent calls, got ${nativeCalls}`);
    for (const r of results7) {
      assert.strictEqual(r.token, 'rc43_single_flight_paired_token_123456');
    }
    // 8th call hits memory_cache with 0 additional native calls
    const r8 = await sb.pairEmailSidecarTokenSingleFlight(18990, { forceRefresh: false });
    assert.strictEqual(nativeCalls, 1);
    assert.strictEqual(r8.source, 'memory_cache');
  });

  // TEST 24: RC44 Fail-Closed Sibling Minimum Version Guard (prevents stale BingMaps v1.2.1 / BizFinder v3.2.0 packaging)
  await runTest('24. RC44 Sibling patcher & All-5 builder enforce minimum verified versions (BingMaps >= 1.2.5.1, GMaps >= 1.1.74, Crawler >= 1.2.68, BizFinder >= 3.3.0)', async () => {
    const patcherMod = require(path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js'));
    assert.strictEqual(patcherMod.MIN_SIBLING_VERSIONS.bingmaps, '1.2.5.1');
    assert.strictEqual(patcherMod.MIN_SIBLING_VERSIONS.gmaps, '1.1.74');
    assert.strictEqual(patcherMod.MIN_SIBLING_VERSIONS.crawler, '1.2.68');
    assert.strictEqual(patcherMod.MIN_SIBLING_VERSIONS.bizfinder, '3.3.0');
    assert.strictEqual(patcherMod.compareDottedVersion('1.2.1', '1.2.5.1') < 0, true);
    assert.strictEqual(patcherMod.compareDottedVersion('1.2.5', '1.2.5.1') < 0, true);
    assert.strictEqual(patcherMod.compareDottedVersion('1.2.5.1', '1.2.5.1'), 0);
    assert.strictEqual(patcherMod.compareDottedVersion('1.2.6', '1.2.5.1') > 0, true);

    const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc44_minver_'));
    try {
      const staleSrc = path.join(tmpStage, 'stale_bm');
      const goodSrc = path.join(tmpStage, 'good_bm');
      fs.mkdirSync(staleSrc, { recursive: true });
      fs.mkdirSync(goodSrc, { recursive: true });
      const mkManifest = (ver) => JSON.stringify({
        manifest_version: 3,
        name: 'Bing Maps Business Finder',
        version: ver,
        key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuL1nGFotcWpP8tkSV3xCPOt7yPEDipESCjnT1h0zKsIxSmy4YDFsoRFxsxwFN9dFnWLGagUpA9AeNvl0NCKzYhuLunVJF6BUX4cd1zIQsQ5DKLbCg5tv9sye4U30wAMht+huC9pgKX939yRbpt1FCEQth1Ron2UcJaxdRLghHJU1PhGiWnTHIMB7fG32uiW60HYmJ2fPREJgZPVdUIlrq/utEJENpLYrb+n4S/ATN/pdYXEztEmTJRMcwilbhf/lsDEYVoTWXsZd9W+JER1dnIq5ZHJwKq42l0pCORCnoCuSC1EZ6yUCY1dCP0myIhPx4wkCp27piEskamKsKLCiIQIDAQAB',
        side_panel: { default_path: 'sidepanel.html' },
        background: { service_worker: 'background.js' }
      }, null, 2);
      for (const [d, v] of [[staleSrc, '1.2.1'], [goodSrc, '1.2.5.1']]) {
        fs.writeFileSync(path.join(d, 'manifest.json'), mkManifest(v), 'utf8');
        fs.writeFileSync(path.join(d, 'background.js'), 'console.log("bm");\n', 'utf8');
        fs.writeFileSync(path.join(d, 'sidepanel.html'), '<!doctype html><html><body>bm</body></html>\n', 'utf8');
      }
      assert.throws(() => patcherMod.patchStagedSiblingExtension({
        role: 'bingmaps',
        sourceExtDir: staleSrc,
        targetExtDir: path.join(tmpStage, 'out_stale'),
        enforceMinVersion: true
      }), /SIBLING_VERSION_TOO_OLD/);

      const okRes = patcherMod.patchStagedSiblingExtension({
        role: 'bingmaps',
        sourceExtDir: goodSrc,
        targetExtDir: path.join(tmpStage, 'out_good'),
        enforceMinVersion: true
      });
      assert.strictEqual(okRes.ok, true);
      assert.strictEqual(okRes.version, '1.2.5.1');
    } finally {
      fs.rmSync(tmpStage, { recursive: true, force: true });
    }

    const ps1 = fs.readFileSync(path.join(ROOT, 'scripts', 'build_xpider_all5_suite_installer.ps1'), 'utf8');
    assert.strictEqual(ps1.includes('SIBLING_VERSION_TOO_OLD'), true);
    assert.strictEqual(ps1.includes('--enforce-min-version'), true);
    assert.strictEqual(ps1.includes('1.2.5.1'), true);
  });

  // TEST 25: RC45 AutoCruiser Pro Accidental-Tab Auto-Close Guard (BingMaps & GMaps)
  await runTest('25. RC45 AutoCruiser Tab Guard closes accidental tabs (opener, webNavigation, noopener) & refocuses Maps while preserving Ctrl+T, Stage 2, and non-cruiser tabs', async () => {
    const guardCode = fs.readFileSync(path.join(ROOT, 'scripts', 'xpider-autocruiser-tab-guard.js'), 'utf8');
    const listeners = {
      onCreated: [],
      onUpdated: [],
      onActivated: [],
      onRemoved: [],
      onNavTarget: [],
      onMessage: []
    };
    const removedTabs = [];
    const updatedTabs = [];
    const focusedWins = [];
    let nextCreatedId = 206;

    const sb = {
      console,
      Date,
      Map,
      Set,
      Number,
      Boolean,
      String,
      RegExp,
      Math,
      setTimeout,
      clearTimeout,
      Promise,
      chrome: {
        runtime: {
          lastError: null,
          sendMessage: () => Promise.resolve(),
          onMessage: { addListener: (fn) => listeners.onMessage.push(fn) }
        },
        storage: {
          session: {
            get: (_k, cb) => { if (cb) cb({}); },
            set: () => Promise.resolve()
          }
        },
        windows: {
          update: (winId, opts, cb) => { focusedWins.push({ winId, opts }); if (cb) cb(); return Promise.resolve(); }
        },
        tabs: {
          create: (props, cb) => {
            const tab = { id: nextCreatedId++, windowId: 1, active: Boolean(props.active), url: props.url || '' };
            for (const fn of listeners.onCreated) fn(tab);
            if (cb) { cb(tab); return; }
            return Promise.resolve(tab);
          },
          get: (id, cb) => {
            const tab = { id, windowId: 1, active: true };
            if (cb) { cb(tab); return; }
            return Promise.resolve(tab);
          },
          remove: (id, cb) => { removedTabs.push(id); if (cb) cb(); return Promise.resolve(); },
          update: (id, opts, cb) => { updatedTabs.push({ id, opts }); if (cb) cb(); return Promise.resolve(); },
          sendMessage: () => Promise.resolve(),
          onCreated: { addListener: (fn) => listeners.onCreated.push(fn) },
          onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
          onActivated: { addListener: (fn) => listeners.onActivated.push(fn) },
          onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) }
        },
        webNavigation: {
          onCreatedNavigationTarget: { addListener: (fn) => listeners.onNavTarget.push(fn) }
        }
      }
    };
    sb.globalThis = sb;
    vm.runInNewContext(guardCode, sb, { filename: 'xpider-autocruiser-tab-guard.js' });
    const api = sb.__XPIDER_AUTOCRUISER_TAB_GUARD__;
    assert.ok(api, 'Guard inspection API missing');

    // 1. AutoCruiser OFF -> must NOT close tab opened from tab #10
    listeners.onCreated.forEach(fn => fn({ id: 200, openerTabId: 10, windowId: 1, active: true, pendingUrl: 'https://example.com' }));
    assert.strictEqual(removedTabs.length, 0, 'Must never close tabs when AutoCruiser is inactive');

    // 2. Arm AutoCruiser on Maps tab #10 (window #1)
    listeners.onMessage.forEach(fn => fn({ action: 'XPIDER_CRUISER_TAB_GUARD_STATE', active: true, tabId: 10, windowId: 1 }, {}, () => {}));
    assert.strictEqual(api.getState().active, true);
    assert.strictEqual(api.getState().cruiserTabId, 10);

    // 2a. Trigger 1: OPENER_MATCH (target=_blank business link)
    listeners.onCreated.forEach(fn => fn({ id: 201, openerTabId: 10, windowId: 1, active: true, pendingUrl: 'https://dubrovnikny.com' }));
    assert.strictEqual(removedTabs.includes(201), true, 'Opener-matched accidental tab must be closed');
    assert.strictEqual(updatedTabs.some(u => u.id === 10 && u.opts.active === true), true, 'Maps tab #10 must be refocused');

    // 2b. Trigger 2: WEB_NAV_TARGET (window.open popup)
    listeners.onNavTarget.forEach(fn => fn({ sourceTabId: 10, tabId: 202, url: 'https://yelp.com/biz/test' }));
    assert.strictEqual(removedTabs.includes(202), true, 'webNavigation popup target must be closed');

    // 2c. Trigger 3: NOOPENER_ACTIVE_STEAL (rel=noopener external link)
    listeners.onCreated.forEach(fn => fn({ id: 203, windowId: 1, active: true, pendingUrl: 'https://opentable.com/r/test' }));
    assert.strictEqual(removedTabs.includes(203), true, 'noopener active external tab stealing focus from Maps must be closed');

    // 2d. Trigger 3b: NOOPENER_DEFERRED_URL (created blank, URL arrives via onUpdated)
    listeners.onCreated.forEach(fn => fn({ id: 204, windowId: 1, active: true, url: '', pendingUrl: '' }));
    assert.strictEqual(removedTabs.includes(204), false, 'Blank tab must wait for URL before closing');
    listeners.onUpdated.forEach(fn => fn(204, { url: 'https://doordash.com/store/1' }, { id: 204, url: 'https://doordash.com/store/1' }));
    assert.strictEqual(removedTabs.includes(204), true, 'Deferred external URL tab must be closed');
    assert.strictEqual(api.getState().closedCount, 4);

    // 3. ZERO False Positives
    // 3a. User Ctrl+T (chrome://newtab/) -> KEPT OPEN
    listeners.onCreated.forEach(fn => fn({ id: 205, windowId: 1, active: true, pendingUrl: 'chrome://newtab/' }));
    assert.strictEqual(removedTabs.includes(205), false, 'User Ctrl+T chrome://newtab must NEVER be closed');

    // 3b. Extension Stage 2 enrichment tab via wrapped chrome.tabs.create({ active: false }) -> KEPT OPEN
    const stage2Tab = await sb.chrome.tabs.create({ url: 'https://business-site.com', active: false });
    assert.strictEqual(removedTabs.includes(stage2Tab.id), false, 'Stage 2 extension-created tab must NEVER be closed');

    // 3c. Exempt GitHub releases link -> KEPT OPEN
    listeners.onCreated.forEach(fn => fn({ id: 207, openerTabId: 10, windowId: 1, active: true, pendingUrl: 'https://github.com/goodkie/v-show/releases' }));
    assert.strictEqual(removedTabs.includes(207), false, 'Exempt GitHub releases link must NEVER be closed');

    // 3d. User manually switches to another tab (#99) and opens a link from #99 -> KEPT OPEN
    listeners.onActivated.forEach(fn => fn({ tabId: 99, windowId: 1 }));
    listeners.onCreated.forEach(fn => fn({ id: 208, openerTabId: 99, windowId: 1, active: true, pendingUrl: 'https://news.ycombinator.com' }));
    assert.strictEqual(removedTabs.includes(208), false, 'Tab opened from another user tab must NEVER be closed');
    listeners.onActivated.forEach(fn => fn({ tabId: 10, windowId: 1 }));

    // 3e. Operator disables guard via pill toggle -> KEPT OPEN
    listeners.onMessage.forEach(fn => fn({ action: 'XPIDER_CRUISER_TAB_GUARD_SET_ENABLED', enabled: false }, {}, () => {}));
    listeners.onCreated.forEach(fn => fn({ id: 209, openerTabId: 10, windowId: 1, active: true, pendingUrl: 'https://yelp.com/biz/allowed' }));
    assert.strictEqual(removedTabs.includes(209), false, 'Disabled guard must NOT close tabs');
    listeners.onMessage.forEach(fn => fn({ action: 'XPIDER_CRUISER_TAB_GUARD_SET_ENABLED', enabled: true }, {}, () => {}));

    // 3f. AutoCruiser finishes via cruiserUpdate { finished: true } -> disarms cleanly
    listeners.onMessage.forEach(fn => fn({ action: 'cruiserUpdate', data: { finished: true, status: 'Mission Complete' } }, { tab: { id: 10, windowId: 1 } }, () => {}));
    assert.strictEqual(api.getState().active, false);
    listeners.onCreated.forEach(fn => fn({ id: 210, openerTabId: 10, windowId: 1, active: true, pendingUrl: 'https://yelp.com/biz/after' }));
    assert.strictEqual(removedTabs.includes(210), false, 'Disarmed guard must NOT close tabs after cruise completes');

    // 4. Patcher injects tab guard into GMaps & BingMaps ONLY (not BizFinder)
    const patcherMod = require(path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js'));
    const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc45_guard_'));
    try {
      const bmSrc = path.join(tmpStage, 'bm_src');
      const bfSrc = path.join(tmpStage, 'bf_src');
      fs.mkdirSync(bmSrc, { recursive: true });
      fs.mkdirSync(bfSrc, { recursive: true });
      fs.writeFileSync(path.join(bmSrc, 'manifest.json'), JSON.stringify({
        manifest_version: 3, name: 'Bing Maps Business Finder', version: '1.2.5.1',
        key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuL1nGFotcWpP8tkSV3xCPOt7yPEDipESCjnT1h0zKsIxSmy4YDFsoRFxsxwFN9dFnWLGagUpA9AeNvl0NCKzYhuLunVJF6BUX4cd1zIQsQ5DKLbCg5tv9sye4U30wAMht+huC9pgKX939yRbpt1FCEQth1Ron2UcJaxdRLghHJU1PhGiWnTHIMB7fG32uiW60HYmJ2fPREJgZPVdUIlrq/utEJENpLYrb+n4S/ATN/pdYXEztEmTJRMcwilbhf/lsDEYVoTWXsZd9W+JER1dnIq5ZHJwKq42l0pCORCnoCuSC1EZ6yUCY1dCP0myIhPx4wkCp27piEskamKsKLCiIQIDAQAB',
        side_panel: { default_path: 'sidepanel.html' }, background: { service_worker: 'background.js' }
      }));
      fs.writeFileSync(path.join(bmSrc, 'background.js'), '\uFEFFconsole.log("bm");\n');
      fs.writeFileSync(path.join(bmSrc, 'sidepanel.html'), '<!doctype html><html><body>bm</body></html>\n');
      fs.writeFileSync(path.join(bfSrc, 'manifest.json'), JSON.stringify({
        manifest_version: 3, name: 'BizFinder Pro', version: '3.3.0',
        side_panel: { default_path: 'panel.html' }, background: { service_worker: 'background.js' }
      }));
      fs.writeFileSync(path.join(bfSrc, 'background.js'), 'console.log("bf");\n');
      fs.writeFileSync(path.join(bfSrc, 'panel.html'), '<!doctype html><html><body>bf</body></html>\n');

      const bmOut = path.join(tmpStage, 'bm_out');
      const bfOut = path.join(tmpStage, 'bf_out');
      const bmRes = patcherMod.patchStagedSiblingExtension({ role: 'bingmaps', sourceExtDir: bmSrc, targetExtDir: bmOut, enforceMinVersion: true });
      const bfRes = patcherMod.patchStagedSiblingExtension({ role: 'bizfinder', sourceExtDir: bfSrc, targetExtDir: bfOut, enforceMinVersion: true });
      assert.strictEqual(bmRes.cruiserTabGuardInstalled, true);
      assert.strictEqual(fs.existsSync(path.join(bmOut, 'modules', 'xpider-autocruiser-tab-guard.js')), true);
      assert.strictEqual(fs.readFileSync(path.join(bmOut, 'background.js'), 'utf8').includes("importScripts('modules/xpider-autocruiser-tab-guard.js');"), true);
      assert.strictEqual(bfRes.cruiserTabGuardInstalled, false);
      assert.strictEqual(fs.existsSync(path.join(bfOut, 'modules', 'xpider-autocruiser-tab-guard.js')), false);
    } finally {
      fs.rmSync(tmpStage, { recursive: true, force: true });
    }
  });

  // TEST 26: RC51 Bing Maps Business Finder Manual MAP_MOVE_TIMEOUT (UI + Persistence + Live Update + Fail-Closed Semantics)
  await runTest('26. RC51 BingMaps manual MAP_MOVE_TIMEOUT UI, storage persistence, live update, clamping [3s-300s], mid-wait drag retry, and non-destructive patching', async () => {
    const crypto = require('crypto');
    const patcherMod = require(path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js'));
    const uiSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'xpider-bingmaps-move-timeout-ui.js'), 'utf8');

    // 1. Unit-test xpider-bingmaps-move-timeout-ui.js in a realistic DOM + chrome.storage.local + chrome.tabs sandbox
    const storedMap = {};
    const sentTabMessages = [];
    const mkEl = (id, init = {}) => {
      const listeners = {};
      return {
        id,
        value: init.value !== undefined ? String(init.value) : '',
        textContent: init.textContent || '',
        style: {},
        dataset: {},
        attrs: Object.assign({}, init.attrs || {}),
        getAttribute(k) { return this.attrs[k] !== undefined ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        emit(ev) { (listeners[ev] || []).forEach(fn => fn({ target: this })); }
      };
    };
    const elBadge = mkEl('cruiserMoveTimeoutVal', { textContent: '15s' });
    const elSlider = mkEl('cruiserMoveTimeout', { value: '15' });
    const elInput = mkEl('cruiserMoveTimeoutInput', { value: '15' });
    const elSaved = mkEl('cruiserMoveTimeoutSaved', { textContent: '' });
    const elSkipK = mkEl('cruiserSkipK', { value: '3' });
    const elSkipKVal = mkEl('cruiserSkipKVal', { textContent: '3' });
    const presetBtns = [7, 15, 30, 60, 120].map(sec => mkEl(`preset_${sec}`, { attrs: { 'data-timeout-sec': String(sec) } }));
    const elById = {
      cruiserMoveTimeoutVal: elBadge,
      cruiserMoveTimeout: elSlider,
      cruiserMoveTimeoutInput: elInput,
      cruiserMoveTimeoutSaved: elSaved,
      cruiserSkipK: elSkipK,
      cruiserSkipKVal: elSkipKVal
    };
    const uiSb = {
      console, Date, Number, Math, String, Boolean, Object, parseInt, setTimeout, clearTimeout,
      window: { postMessage: () => {} },
      document: {
        readyState: 'complete',
        getElementById: (id) => elById[id] || null,
        querySelectorAll: (sel) => (sel === '.xpider-move-timeout-preset' ? presetBtns : []),
        addEventListener: () => {}
      },
      chrome: {
        runtime: { lastError: null },
        storage: {
          local: {
            get: (keys, cb) => cb(Object.assign({}, storedMap)),
            set: (obj, cb) => { Object.assign(storedMap, obj); if (cb) cb(); }
          }
        },
        tabs: {
          query: (_q, cb) => cb([{ id: 77 }]),
          sendMessage: (tabId, msg, cb) => { sentTabMessages.push({ tabId, msg }); if (cb) cb(); }
        }
      }
    };
    uiSb.globalThis = uiSb;
    vm.runInNewContext(uiSrc, uiSb, { filename: 'xpider-bingmaps-move-timeout-ui.js' });

    assert.strictEqual(uiSb.getXpiderBingMapMoveTimeoutSec(), 15);
    assert.strictEqual(uiSb.getXpiderBingMapMoveTimeoutMs(), 15000);
    // Clamping checks
    assert.strictEqual(uiSb.__XPIDER_BING_MOVE_TIMEOUT_UI__.clampTimeoutSec(1), 3);
    assert.strictEqual(uiSb.__XPIDER_BING_MOVE_TIMEOUT_UI__.clampTimeoutSec(999), 300);
    assert.strictEqual(uiSb.__XPIDER_BING_MOVE_TIMEOUT_UI__.clampTimeoutSec('not-a-num'), 15);

    // Preset click 60s -> updates badge, slider, input, storage, and pushes live update to active tab #77
    presetBtns.find(b => b.getAttribute('data-timeout-sec') === '60').emit('click');
    assert.strictEqual(uiSb.getXpiderBingMapMoveTimeoutSec(), 60);
    assert.strictEqual(uiSb.getXpiderBingMapMoveTimeoutMs(), 60000);
    assert.strictEqual(elBadge.textContent, '60s');
    assert.strictEqual(elSlider.value, '60');
    assert.strictEqual(elInput.value, '60');
    assert.strictEqual(storedMap.xpider_bing_map_move_timeout_sec, 60);
    assert.strictEqual(sentTabMessages.some(m => m.tabId === 77 && m.msg.action === 'setCruiserMoveTimeout' && m.msg.moveTimeoutMs === 60000), true);

    // Manual numeric entry beyond slider max (180s) -> slider caps visually at 120 while exact timeout is 180s (180000ms)
    elInput.value = '180';
    elInput.emit('change');
    assert.strictEqual(uiSb.getXpiderBingMapMoveTimeoutSec(), 180);
    assert.strictEqual(uiSb.getXpiderBingMapMoveTimeoutMs(), 180000);
    assert.strictEqual(elBadge.textContent, '180s');
    assert.strictEqual(elSlider.value, '120');
    assert.strictEqual(storedMap.xpider_bing_map_move_timeout_sec, 180);

    // 2. Patch realistic full BingMaps fixture non-destructively & verify sidepanel + content.js runtime
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc51_bing_timeout_'));
    try {
      const srcDir = path.join(tmpDir, 'src_bm');
      const dstDir = path.join(tmpDir, 'dst_bm');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'manifest.json'), JSON.stringify({
        manifest_version: 3, name: 'Bing Maps Business Finder', version: '1.2.5.1',
        key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuL1nGFotcWpP8tkSV3xCPOt7yPEDipESCjnT1h0zKsIxSmy4YDFsoRFxsxwFN9dFnWLGagUpA9AeNvl0NCKzYhuLunVJF6BUX4cd1zIQsQ5DKLbCg5tv9sye4U30wAMht+huC9pgKX939yRbpt1FCEQth1Ron2UcJaxdRLghHJU1PhGiWnTHIMB7fG32uiW60HYmJ2fPREJgZPVdUIlrq/utEJENpLYrb+n4S/ATN/pdYXEztEmTJRMcwilbhf/lsDEYVoTWXsZd9W+JER1dnIq5ZHJwKq42l0pCORCnoCuSC1EZ6yUCY1dCP0myIhPx4wkCp27piEskamKsKLCiIQIDAQAB',
        side_panel: { default_path: 'sidepanel.html' }, background: { service_worker: 'background.js' }
      }, null, 2));
      fs.writeFileSync(path.join(srcDir, 'background.js'), 'console.log("bm");\n');
      fs.writeFileSync(path.join(srcDir, 'sidepanel.html'), [
        '<!doctype html><html><body>',
        '<input type="range" id="cruiserSkipK" min="2" max="5" step="1" value="3" class="modern-slider" oninput="document.getElementById(\'cruiserSkipKVal\').textContent=this.value">',
        '<button id="startCruiserBtn" class="btn-cruiser">Initialize Auto-Cruiser</button>',
        '<script src="sidepanel.js"></script>',
        '</body></html>'
      ].join('\n'));
      fs.writeFileSync(path.join(srcDir, 'sidepanel.js'), [
        'function startDemo(tabId, range, stepSize, speedMult, emptySkipThreshold, runId) {',
        '  xpiderSendMessage(tabId, {',
        '    action: \'startCruiser\',',
        '    range: range,',
        '    stepSize: stepSize,',
        '    speedMult: speedMult,',
        '    emptySkipThreshold: emptySkipThreshold,',
        '    runId: runId',
        '  });',
        '  const hw = { config: { stepSize, range, speedMult } };',
        '  return hw;',
        '}',
        'function formatCruiserStopReason(rawCode) {',
        '  const code = String(rawCode || \'\').trim().toUpperCase();',
        '  switch (code) {',
        '    case \'MAP_MOVE_TIMEOUT\':',
        '      return { code, severity: \'error\', text: \'⚠️ MAP_MOVE_TIMEOUT — Map center did not move within timeout; stopped fail-closed\' };',
        '    default: return { code, severity: \'neutral\', text: code };',
        '  }',
        '}',
        'function persistCruiserStopReason(rawCode) {',
        '  const info = Object.assign(formatCruiserStopReason(rawCode), { updatedAt: new Date().toISOString() });',
        '  return info;',
        '}',
        'function updateCruiserMonitor(data) {',
        '  if (data.finished) {',
        '    const stopCode = data.status;',
        '    persistCruiserStopReason(stopCode);',
        '  }',
        '}'
      ].join('\n'));
      fs.writeFileSync(path.join(srcDir, 'content.js'), [
        'chrome.runtime.onMessage.addListener((req) => {',
        '  if (req.action === \'start\') {}',
        '  else if (req.action === \'startCruiser\') cruiser.start(req.range, req.stepSize || 9.0, req.speedMult || 1.0, req.emptySkipThreshold, req.runId);',
        '});',
        'window.addEventListener(\'message\', (e) => {',
        '  const req = e.data && e.data.message;',
        '  if (!req) return;',
        '  if (req.action === \'start\') {}',
        '  else if (req.action === \'startCruiser\') cruiser.start(req.range, req.stepSize || 9.0, req.speedMult || 1.0, req.emptySkipThreshold, req.runId);',
        '});',
        'class MapCruiser {',
        '  constructor() { this.active = false; this.centerSeenEver = false; this._sleepResolvers = new Set(); this.hud = { create() {}, update() {}, destroy() {} }; }',
        '  async start(range, stepSize, speedMult, emptySkipThreshold, externalRunId) {',
        '    this.active = true;',
        '    this.speedMult = speedMult || 1.0;',
        '    this.baseDelay = 2000 / this.speedMult;',
        '  }',
        '  stop(reason = \'STOPPED_BY_USER\') {',
        '    const wasActive = this.active; this.active = false;',
        '    if (wasActive) sendMessageSafe({ action: \'cruiserUpdate\', data: { finished: true, cancelled: reason === \'STOPPED_BY_USER\', stalled: reason === \'STALLED_NO_PROGRESS\', status: reason } });',
        '  }',
        '  _mapCenterSig() { return this._mockSig || null; }',
        '  async _performInPageCanvasDrag(isSouth, dirX) { this._dragRetries = (this._dragRetries || 0) + 1; return true; }',
        '  async sleep(ms) { return new Promise(r => setTimeout(r, Math.min(ms, 10))); }',
        '  async _confirmMapMoved(beforeSig, timeoutMs = 7000) {',
        '    timeoutMs = this.moveAckTimeoutMs || timeoutMs;',
        '    const t0 = Date.now();',
        '    while (this.active && Date.now() - t0 < timeoutMs) {',
        '      const now = this._mapCenterSig();',
        '      if (now) this.centerSeenEver = true;',
        '      if (now && ((beforeSig && now !== beforeSig) || (!beforeSig && this.centerSeenEver))) {',
        '        return { confirmed: true, elapsedMs: Date.now() - t0 };',
        '      }',
        '      await this.sleep(400);',
        '    }',
        '    if (!this.active) return { confirmed: false, aborted: true, elapsedMs: Date.now() - t0 };',
        '    return {',
        '      confirmed: false,',
        '      elapsedMs: Date.now() - t0,',
        '      error: (!beforeSig && !this.centerSeenEver) ? \'MAP_MOVE_UNSUPPORTED\' : \'MAP_MOVE_TIMEOUT\'',
        '    };',
        '  }',
        '  async dummyCalls(moveBeforeSig, isSouth, southBefore) {',
        '    const ack = await this._confirmMapMoved(moveBeforeSig, 7000);',
        '    const southAck = await this._confirmMapMoved(southBefore, 8000);',
        '    return { ack, southAck };',
        '  }',
        '}',
        'const cruiser = new MapCruiser();',
        'globalThis.__TEST_CRUISER__ = cruiser;'
      ].join('\n'));

      const patchRes = patcherMod.patchStagedSiblingExtension({
        role: 'bingmaps',
        sourceExtDir: srcDir,
        targetExtDir: dstDir,
        enforceMinVersion: true
      });
      assert.strictEqual(patchRes.bingMoveTimeoutInstalled, true);
      assert.strictEqual(fs.existsSync(path.join(dstDir, 'modules', 'xpider-bingmaps-move-timeout-ui.js')), true);

      const patchedHtml = fs.readFileSync(path.join(dstDir, 'sidepanel.html'), 'utf8');
      assert.strictEqual(patchedHtml.includes('id="xpiderMoveTimeoutControl"'), true);
      assert.strictEqual(patchedHtml.includes('id="cruiserMoveTimeout"'), true);
      assert.strictEqual(patchedHtml.includes('id="cruiserMoveTimeoutInput"'), true);
      assert.strictEqual(patchedHtml.includes('modules/xpider-bingmaps-move-timeout-ui.js'), true);
      assert.strictEqual(patchedHtml.includes('oninput="document.getElementById'), false, 'Legacy inline oninput must be removed for MV3 CSP hygiene');

      // Execute patched sidepanel.js to verify startCruiser payload + formatted MAP_MOVE_TIMEOUT banner
      const patchedSpJs = fs.readFileSync(path.join(dstDir, 'sidepanel.js'), 'utf8');
      let capturedStartMsg = null;
      const spSb = {
        Date, Number, Math, String, Object,
        getXpiderBingMapMoveTimeoutMs: () => 45000,
        xpiderSendMessage: (_tabId, msg) => { capturedStartMsg = msg; }
      };
      spSb.globalThis = spSb;
      vm.runInNewContext(patchedSpJs, spSb, { filename: 'patched_sidepanel.js' });
      spSb.startDemo(1, 20, 6, 3, 3, 'run_test');
      assert.strictEqual(capturedStartMsg.moveTimeoutMs, 45000);
      const formatted = spSb.formatCruiserStopReason('MAP_MOVE_TIMEOUT', { moveTimeoutMs: 45000 });
      assert.strictEqual(formatted.code, 'MAP_MOVE_TIMEOUT');
      assert.strictEqual(formatted.text.includes('45s'), true, `Expected 45s in banner, got: ${formatted.text}`);

      // Execute patched content.js to verify message handling, clamping, live updates, and fail-closed timeout
      const patchedContentJs = fs.readFileSync(path.join(dstDir, 'content.js'), 'utf8');
      let runtimeListener = null;
      let lastSentSafe = null;
      const cSb = {
        console, Date, Number, Math, String, Boolean, Object, Set, Promise, setTimeout, clearTimeout,
        sendMessageSafe: (m) => { lastSentSafe = m; },
        window: { addEventListener: () => {} },
        chrome: {
          runtime: { lastError: null, onMessage: { addListener: (fn) => { runtimeListener = fn; } } },
          storage: { local: { get: (_k, cb) => cb({}) } }
        }
      };
      cSb.globalThis = cSb;
      vm.runInNewContext(patchedContentJs, cSb, { filename: 'patched_content.js' });
      const cr = cSb.__TEST_CRUISER__;

      // Start with manual 25000ms -> applied cleanly
      runtimeListener({ action: 'startCruiser', range: 10, stepSize: 6, speedMult: 3, emptySkipThreshold: 3, runId: 'r1', moveTimeoutMs: 25000 });
      assert.strictEqual(cr.moveAckTimeoutMs, 25000);
      // Clamping: 500 -> 3000ms; 999999 -> 300000ms
      runtimeListener({ action: 'setCruiserMoveTimeout', moveTimeoutMs: 500 });
      assert.strictEqual(cr.moveAckTimeoutMs, 3000);
      runtimeListener({ action: 'setCruiserMoveTimeout', moveTimeoutMs: 999999 });
      assert.strictEqual(cr.moveAckTimeoutMs, 300000);
      // Live update back to 45000ms + stop includes moveTimeoutMs
      runtimeListener({ action: 'setCruiserMoveTimeout', moveTimeoutMs: 45000 });
      cr.stop('MAP_MOVE_TIMEOUT');
      assert.strictEqual(lastSentSafe.data.moveTimeoutMs, 45000);

      // Fail-closed check with short deterministic override (40ms): never fakes movement
      cr.active = true;
      cr.moveAckTimeoutMs = 40;
      cr._mockSig = '40.7128|-74.0060';
      const timedOutAck = await cr._confirmMapMoved('40.7128|-74.0060', 7000, { isSouth: false, dirX: 1 });
      assert.strictEqual(timedOutAck.confirmed, false);
      assert.strictEqual(timedOutAck.error, 'MAP_MOVE_TIMEOUT');
      assert.strictEqual(timedOutAck.timeoutMs, 40);

      // Confirmed movement check
      cr._mockSig = '40.7200|-74.0060';
      const movedAck = await cr._confirmMapMoved('40.7128|-74.0060', 7000, { isSouth: false, dirX: 1 });
      assert.strictEqual(movedAck.confirmed, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 3. When local real read-only BingMaps v1.2.5.1 dev folder is present, verify live non-destructive patch + unchanged source SHA-256
    const realBingSrc = 'E:\\vivpr\\ai\\XPIDER_BingMapsBusinessFinder_Dev_v1.1.60\\candidates\\v1.2.5.1_audit_delta\\extension';
    if (fs.existsSync(realBingSrc)) {
      const hashFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      const tracked = ['sidepanel.html', 'sidepanel.js', 'content.js', 'manifest.json'];
      const beforeHashes = Object.fromEntries(tracked.map(f => [f, hashFile(path.join(realBingSrc, f))]));
      const tmpRealOut = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc51_real_bm_'));
      try {
        const realRes = patcherMod.patchStagedSiblingExtension({
          role: 'bingmaps',
          sourceExtDir: realBingSrc,
          targetExtDir: tmpRealOut,
          suiteVersion: 'v7.1.0-rc51',
          rcLabel: 'RC51',
          enforceMinVersion: true
        });
        assert.strictEqual(realRes.ok, true);
        assert.strictEqual(realRes.bingMoveTimeoutInstalled, true);
        assert.strictEqual(realRes.cruiserTabGuardInstalled, true);
        assert.strictEqual(fs.readFileSync(path.join(tmpRealOut, 'sidepanel.html'), 'utf8').includes('xpiderMoveTimeoutControl'), true);
        assert.strictEqual(fs.readFileSync(path.join(tmpRealOut, 'sidepanel.js'), 'utf8').includes('getXpiderBingMapMoveTimeoutMs'), true);
        assert.strictEqual(fs.readFileSync(path.join(tmpRealOut, 'content.js'), 'utf8').includes('setMoveTimeoutMs('), true);
        for (const f of tracked) {
          assert.strictEqual(hashFile(path.join(realBingSrc, f)), beforeHashes[f], `Original BingMaps source file was mutated: ${f}`);
        }
      } finally {
        fs.rmSync(tmpRealOut, { recursive: true, force: true });
      }
    }
  });

  // TEST 27: RC52 Bing Maps Long-Cruise Stability, Skeleton-Stall Self-Heal & Session-Aware Default Export Filenames
  await runTest('27. RC52 BingMaps stability (anti-race, HUD observer filter, skeleton self-heal + bounded auto-resume) & session export naming (bingmap-restaurant-new york-121226)', async () => {
    const crypto = require('crypto');
    const patcherMod = require(path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js'));
    const stabSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'xpider-bingmaps-cruiser-stability.js'), 'utf8');
    const expSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'xpider-bingmaps-session-export.js'), 'utf8');

    // 1. Verify Session-Aware Default Export Filename Builder (`bingmap-restaurant-new york-121226.csv/.txt/-sheet.csv`)
    const expSb = { console, Date, Number, Math, String, Boolean, Object, Array, Map, URL, Promise, setTimeout, clearTimeout };
    expSb.globalThis = expSb;
    vm.runInNewContext(expSrc, expSb, { filename: 'xpider-bingmaps-session-export.js' });
    const expApi = expSb.__XPIDER_BING_SESSION_EXPORT__;
    assert.ok(expApi, 'Session export API missing');

    const dec12 = new Date(2026, 11, 12, 10, 0, 0); // Local Dec 12, 2026 -> 121226
    const stemFromLeads = expApi.buildSessionExportStem({
      platform: 'bingmap',
      tabUrl: 'https://www.bing.com/maps/search?style=r&q=restaurant&mb=41.038~-74.033~41.030~-74.023',
      leads: [
        { name: 'A', address: '123 Broadway, New York, NY 10001' },
        { name: 'B', address: '456 5th Ave, New York, NY 10018' },
        { name: 'C', address: '10 Main St, Paramus, NJ 07652' }
      ],
      date: dec12
    });
    assert.strictEqual(stemFromLeads, 'bingmap-restaurant-new york-121226', `Unexpected stem: ${stemFromLeads}`);
    assert.strictEqual(expApi.buildExportFilename('csv', stemFromLeads), 'bingmap-restaurant-new york-121226.csv');
    assert.strictEqual(expApi.buildExportFilename('txt', stemFromLeads), 'bingmap-restaurant-new york-121226.txt');
    assert.strictEqual(expApi.buildExportFilename('sheet', stemFromLeads), 'bingmap-restaurant-new york-121226-sheet.csv');

    // Query with embedded "in <location>" avoids duplicate location tokens
    const stemInQuery = expApi.buildSessionExportStem({
      platform: 'bingmap',
      tabUrl: 'https://www.bing.com/maps/search?q=dentist+in+Los+Angeles',
      leads: [],
      date: dec12
    });
    assert.strictEqual(stemInQuery, 'bingmap-dentist-los angeles-121226');

    // Korean address & unsafe character sanitization
    const stemKr = expApi.buildSessionExportStem({
      platform: 'bingmap',
      tabUrl: 'https://www.bing.com/maps/search?q=cafe%2Fbakery',
      leads: [{ name: 'K', address: '서울특별시 강남구 테헤란로 123' }],
      date: dec12
    });
    assert.strictEqual(stemKr, 'bingmap-cafe bakery-서울특별시 강남구-121226');
    assert.strictEqual(/[<>:"/\\|?*]/.test(expApi.buildExportFilename('csv', stemKr)), false);

    // 2. Verify Long-Cruise Stability & Skeleton-Stall Self-Heal State Machine
    const storageMem = {};
    const stabSb = {
      console, Date, Number, Math, String, Boolean, Object, Array, URL, Promise, setTimeout, clearTimeout,
      chrome: {
        runtime: { lastError: null },
        storage: {
          local: {
            get: (keys, cb) => {
              const out = {};
              for (const k of keys) if (k in storageMem) out[k] = storageMem[k];
              cb(out);
            },
            set: (obj, cb) => { Object.assign(storageMem, obj); if (cb) cb(); },
            remove: (keys, cb) => { for (const k of keys) delete storageMem[k]; if (cb) cb(); }
          }
        }
      }
    };
    stabSb.globalThis = stabSb;
    vm.runInNewContext(stabSrc, stabSb, { filename: 'xpider-bingmaps-cruiser-stability.js' });
    const stab = stabSb.XpiderBingStability;
    assert.ok(stab, 'XpiderBingStability API missing');

    // AutoSearch deferral when AutoCruiser is active
    assert.strictEqual(stab.shouldDeferAutoSearchToCruiser({ active: true }), true);
    assert.strictEqual(stab.shouldDeferAutoSearchToCruiser({ active: false }), false);
    assert.strictEqual(stab.shouldDeferAutoSearchToCruiser(null), false);

    // MutationObserver filter ignores #autocruiser-hud self-updates, passes listing DOM changes
    const hudRoot = { nodeType: 1, id: 'autocruiser-hud', parentNode: null };
    const hudChild = { nodeType: 1, id: 'hud-status', parentNode: hudRoot };
    const listCard = { nodeType: 1, id: 'b_results', parentNode: null };
    assert.strictEqual(stab.isInternalXpiderMutation([{ target: hudChild }]), true);
    assert.strictEqual(stab.isInternalXpiderMutation([{ target: hudChild }, { target: listCard }]), false);

    // Dynamic "Search this area" / "이 지역 검색" text matching + submit fallback
    let clickedArea = false;
    const mockDocArea = {
      querySelector: () => null,
      querySelectorAll: () => [{
        offsetParent: {},
        innerText: '이 지역에서 검색',
        getAttribute: () => '',
        getBoundingClientRect: () => ({ left: 10, top: 10, width: 100, height: 30 }),
        click: () => { clickedArea = true; }
      }]
    };
    const areaRes = stab.triggerBingAreaRefresh(mockDocArea, null, { allowSearchSubmit: true });
    assert.strictEqual(areaRes.triggered, true);
    assert.strictEqual(clickedArea, true);

    // WAIT_LOADING recovery progression
    const t0 = 1797523000000;
    assert.strictEqual(stab.decideWaitLoadingRecovery({ consecutiveWaitLoading: 1, reloadRecoveryCount: 0, lastReloadRecoveryAt: 0, nowMs: t0 }).action, 'SOFT_REFRESH');
    assert.strictEqual(stab.decideWaitLoadingRecovery({ consecutiveWaitLoading: 2, reloadRecoveryCount: 0, lastReloadRecoveryAt: 0, nowMs: t0 }).action, 'AGGRESSIVE_REFRESH');
    const r3 = stab.decideWaitLoadingRecovery({ consecutiveWaitLoading: 3, reloadRecoveryCount: 0, lastReloadRecoveryAt: 0, nowMs: t0 });
    assert.strictEqual(r3.action, 'RELOAD_AND_RESUME');
    assert.strictEqual(r3.nextReloadCount, 1);
    assert.strictEqual(stab.decideWaitLoadingRecovery({ consecutiveWaitLoading: 3, reloadRecoveryCount: 1, lastReloadRecoveryAt: t0 - 10000, nowMs: t0 }).action, 'AGGRESSIVE_REFRESH');
    assert.strictEqual(stab.decideWaitLoadingRecovery({ consecutiveWaitLoading: 3, reloadRecoveryCount: 5, lastReloadRecoveryAt: t0 - 90000, nowMs: t0 }).action, 'HALT_STALLED_LOADING');

    // Auto-resume checkpoint: atomic single-consume + TTL expiry
    await stab.saveAutoResumeCheckpoint({ autoResume: true, range: 50, stepSize: 6, currentXSteps: 4, currentYSteps: 2, dirX: -1, totalDistance: 120, reloadRecoveryCount: 1 });
    const cp1 = await stab.consumeAutoResumeCheckpoint(Date.now());
    assert.strictEqual(cp1.totalDistance, 120);
    assert.strictEqual(cp1.dirX, -1);
    const cp2 = await stab.consumeAutoResumeCheckpoint(Date.now());
    assert.strictEqual(cp2, null, 'Auto-resume checkpoint must be consumed atomically once');
    await stab.saveAutoResumeCheckpoint({ autoResume: true, totalDistance: 50 });
    const cpExpired = await stab.consumeAutoResumeCheckpoint(Date.now() + 300000);
    assert.strictEqual(cpExpired, null, 'Expired auto-resume checkpoint must never surprise-start');

    // 3. Real read-only BingMaps v1.2.5.1 E2E non-destructive patch verification
    const realBingSrc = 'E:\\vivpr\\ai\\XPIDER_BingMapsBusinessFinder_Dev_v1.1.60\\candidates\\v1.2.5.1_audit_delta\\extension';
    if (fs.existsSync(realBingSrc)) {
      const hashFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      const tracked = ['sidepanel.html', 'sidepanel.js', 'content.js', 'manifest.json'];
      const beforeHashes = Object.fromEntries(tracked.map(f => [f, hashFile(path.join(realBingSrc, f))]));
      const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc52_real_bm_'));
      try {
        const res = patcherMod.patchStagedSiblingExtension({
          role: 'bingmaps',
          sourceExtDir: realBingSrc,
          targetExtDir: tmpOut,
          suiteVersion: 'v7.1.0-rc52',
          rcLabel: 'RC52',
          enforceMinVersion: true
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.bingMoveTimeoutInstalled, true);
        assert.strictEqual(res.bingStabilityInstalled, true);
        assert.strictEqual(res.bingSessionExportInstalled, true);

        const mf = JSON.parse(fs.readFileSync(path.join(tmpOut, 'manifest.json'), 'utf8'));
        const csJs = mf.content_scripts[0].js;
        assert.strictEqual(csJs.includes('modules/xpider-bingmaps-cruiser-stability.js'), true);
        assert.strictEqual(csJs.indexOf('modules/xpider-bingmaps-cruiser-stability.js') < csJs.indexOf('content.js'), true);

        const spHtml = fs.readFileSync(path.join(tmpOut, 'sidepanel.html'), 'utf8');
        const spJs = fs.readFileSync(path.join(tmpOut, 'sidepanel.js'), 'utf8');
        const cJs = fs.readFileSync(path.join(tmpOut, 'content.js'), 'utf8');
        assert.strictEqual(spHtml.includes('id="xpiderExportFilenameInput"'), true);
        assert.strictEqual(spHtml.includes('modules/xpider-bingmaps-session-export.js'), true);
        assert.strictEqual(spJs.includes('buildXpiderBingExportFilenameAsync'), true);
        assert.strictEqual(spJs.includes('LIST_PANEL_STALLED_LOADING'), true);
        assert.strictEqual(cJs.includes('isInternalXpiderMutation'), true);
        assert.strictEqual(cJs.includes('_scrapeVisibleCardsInner'), true);
        assert.strictEqual(cJs.includes('_MAX_SECTOR_MS'), true);
        assert.strictEqual(cJs.includes('shouldDeferAutoSearchToCruiser'), true);
        assert.strictEqual(cJs.includes('WAIT_LOADING_RECOVERY'), true);
        assert.strictEqual(cJs.includes('RC52_STABILITY_PATCHED'), true);

        // Verify original source remains 100% untouched
        for (const f of tracked) {
          assert.strictEqual(hashFile(path.join(realBingSrc, f)), beforeHashes[f], `Original BingMaps source file was mutated: ${f}`);
        }
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    }
  });

  // TEST 28: RC55 GMaps Empty-Sector Skip (Ocean/River/Mountain), Auto-Lead Capture Fix & gmap-query-location-date Export
  await runTest('28. RC55 GMaps Empty-Sector Skip (Ocean/River/Mountain next scanline), Auto-Lead Capture reliability & gmap-query-location-date export', async () => {
    const gEngine = require(path.join(ROOT, 'scripts', 'xpider-gmaps-cruiser-engine.js'));
    const gExport = require(path.join(ROOT, 'scripts', 'xpider-gmaps-session-export.js'));
    const patcherMod = require(path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js'));

    // 1. ScanlineController: Ocean / River / Mountain K-consecutive empty skip + serpentine flip + fail-closed guards
    assert.strictEqual(gEngine.clampSkipThreshold(1), 2);
    assert.strictEqual(gEngine.clampSkipThreshold(3), 3);
    assert.strictEqual(gEngine.clampSkipThreshold(9), 5);
    assert.strictEqual(gEngine.clampSkipThreshold('bad'), 3);

    const ctrl = gEngine.createScanlineController({ emptySkipThreshold: 3, stepSizeMiles: 5, rangeMiles: 25 });
    // Transient LOADING never increments empty count
    const dLoad = ctrl.evaluateStep({ moveConfirmed: true, settled: false, isLoading: true, listingCount: 0 });
    assert.strictEqual(dLoad.action, 'WAIT_LOADING');
    assert.strictEqual(dLoad.consecutiveEmptyConfirmed, 0);

    // CAPTCHA / Block halts fail-closed, never skips
    const dBlock = ctrl.evaluateStep({ moveConfirmed: true, settled: true, captchaDetected: true, listingCount: 0 });
    assert.strictEqual(dBlock.action, 'HALT_BLOCKED');
    assert.strictEqual(dBlock.reason, 'CAPTCHA_BLOCKED');

    // Empty 1/3 -> CONTINUE_ROW, Empty 2/3 -> CONTINUE_ROW, HAS_RESULTS resets to 0!
    assert.strictEqual(ctrl.evaluateStep({ moveConfirmed: true, settled: true, listingCount: 0, explicitNoResults: true }).consecutiveEmptyConfirmed, 1);
    assert.strictEqual(ctrl.evaluateStep({ moveConfirmed: true, settled: true, listingCount: 0, explicitNoResults: true }).consecutiveEmptyConfirmed, 2);
    const dHit = ctrl.evaluateStep({ moveConfirmed: true, settled: true, listingCount: 12, explicitNoResults: false });
    assert.strictEqual(dHit.action, 'PROCESS_RESULTS');
    assert.strictEqual(dHit.consecutiveEmptyConfirmed, 0);

    // 3 consecutive EMPTY_CONFIRMED (ocean / mountain / river) -> ADVANCE_NEXT_SCANLINE + serpentine flip EAST (+1) -> WEST (-1)!
    assert.strictEqual(ctrl.evaluateStep({ moveConfirmed: true, settled: true, listingCount: 0, explicitNoResults: true }).action, 'CONTINUE_ROW');
    assert.strictEqual(ctrl.evaluateStep({ moveConfirmed: true, settled: true, listingCount: 0, listingContainerPresent: true }).action, 'CONTINUE_ROW');
    const dSkip = ctrl.evaluateStep({ moveConfirmed: true, settled: true, listingCount: 0, explicitNoResults: true, autoZoomedOutBarren: true });
    assert.strictEqual(dSkip.action, 'ADVANCE_NEXT_SCANLINE');
    assert.strictEqual(dSkip.fromRowIndex, 0);
    assert.strictEqual(dSkip.toRowIndex, 1);
    assert.strictEqual(dSkip.newDirection, -1);
    assert.strictEqual(dSkip.reason, 'GEOGRAPHIC_BARREN_AUTO_ZOOM_OUT');

    // Normal range-end row advance ALSO flips direction (-1 -> +1) — fixes diagonal ocean drift bug!
    const cpNext = ctrl.noteNormalRowAdvance();
    assert.strictEqual(cpNext.rowIndex, 2);
    assert.strictEqual(cpNext.dirX, 1);

    // 2. 4-Tier Google Maps area search trigger (rotated classes / text button / auto-update checkbox / searchbox fallback)
    let clickedLabels = [];
    const mkBtn = (label, opts = {}) => ({
      innerText: opts.text !== undefined ? opts.text : label,
      textContent: opts.text !== undefined ? opts.text : label,
      offsetParent: {},
      offsetWidth: 120,
      offsetHeight: 36,
      getBoundingClientRect: () => ({ top: opts.top ?? 80, width: 120, height: 36 }),
      getAttribute: (k) => (k === 'aria-label' ? (opts.aria || '') : k === 'jsaction' ? (opts.jsaction || '') : null),
      dispatchEvent: () => true,
      click: () => clickedLabels.push(label),
      closest: () => null
    });

    // Case A: Text-only "이 지역 검색" button (no NlVald class, no aria-label!)
    const krBtn = mkBtn('이 지역 검색', { aria: '', jsaction: 'pane.wfvdle123' });
    const mockDocKr = {
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes('button') ? [krBtn] : [])
    };
    const rKr = gEngine.triggerGmapsAreaRefresh(mockDocKr, {});
    assert.strictEqual(rKr.triggered, true);
    assert.strictEqual(rKr.method, 'button_text_scan');
    assert.strictEqual(clickedLabels.includes('이 지역 검색'), true);

    // Case B: Auto-update checkbox already checked -> returns auto_update_already_enabled (no false WAIT_LOADING)
    const autoCb = {
      checked: true,
      offsetParent: {},
      getBoundingClientRect: () => ({ top: 100, width: 20, height: 20 }),
      getAttribute: (k) => (k === 'aria-label' ? 'Update results when map moves' : null),
      click: () => clickedLabels.push('cb_should_not_click')
    };
    const mockDocAuto = {
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes('checkbox') ? [autoCb] : [])
    };
    const rAuto = gEngine.triggerGmapsAreaRefresh(mockDocAuto, {});
    assert.strictEqual(rAuto.triggered, true);
    assert.strictEqual(rAuto.method, 'auto_update_already_enabled');
    assert.strictEqual(clickedLabels.includes('cb_should_not_click'), false);

    // Case C: Place Detail pane blocking search feed -> ensureSearchFeedOpen clicks Back-to-results
    let closedDetailClicked = false;
    const backBtn = {
      innerText: '결과로 돌아가기',
      textContent: '결과로 돌아가기',
      offsetParent: {},
      getBoundingClientRect: () => ({ top: 60, width: 110, height: 32 }),
      getAttribute: (k) => (k === 'aria-label' ? 'Back to results' : ''),
      dispatchEvent: () => true,
      click: () => { closedDetailClicked = true; },
      closest: () => null
    };
    const mockDocDetail = {
      querySelector: (sel) => (sel === 'h1.DUwDvf' ? { offsetParent: {}, getBoundingClientRect: () => ({ width: 200, height: 30 }) } : null),
      querySelectorAll: (sel) => (sel.includes('button') ? [backBtn] : [])
    };
    const closeRes = gEngine.ensureSearchFeedOpen(mockDocDetail, { location: { href: 'https://www.google.com/maps/place/Outback/@40.7,-74.2,14z' } });
    assert.strictEqual(closeRes.closedDetail, true);
    assert.strictEqual(closedDetailClicked, true);

    // Case D: #xpider-hud self-mutation filter
    assert.strictEqual(gEngine.isInternalXpiderMutation([{ target: { id: 'xpider-hud' } }]), true);
    assert.strictEqual(gEngine.isInternalXpiderMutation([{ target: { id: 'feed-div', closest: () => null } }]), false);

    // Case E: Live attachRuntime verification (no detail-pane clicks while cruising + 1-4 card non-scrollable feed scraped!)
    const prevDoc = global.document;
    const prevWin = global.window;
    try {
      const mockCardLink = { href: 'https://www.google.com/maps/place/Test+Bistro/data=!1s0x89c259a9b3!2m2' };
      const mockCard = {
        querySelector: (s) => (s.includes('hfpxzc') ? mockCardLink : null),
        getAttribute: () => 'Test Bistro',
        innerText: 'Test Bistro\n4.5(99)\nItalian · 123 Main St'
      };
      const mockFeed = { scrollHeight: 500, clientHeight: 500, innerText: 'Test Bistro', focus: () => {} };
      global.document = {
        title: 'restaurant in New York - Google Maps',
        body: { innerText: 'Test Bistro' },
        querySelector: (s) => (s.includes('feed') ? mockFeed : null),
        querySelectorAll: (s) => (s.includes('article') || s.includes('hfpxzc') ? [mockCard] : [])
      };
      global.window = { location: { href: 'https://www.google.com/maps/search/restaurant+in+New+York/@40.71,-74.00,14z' } };
      const sentMsgs = [];
      const mockScraper = {
        active: true,
        collecting: false,
        processedIds: new Set(),
        enrichedIds: new Set(),
        _detailQueue: [],
        _drainingDetails: false,
        totalLeads: 0,
        _extractCardData: () => {
          const id = 'place_bistro_1';
          if (mockScraper.processedIds.has(id)) return null;
          mockScraper.processedIds.add(id);
          return { name: 'Test Bistro', url: mockCardLink.href, placeId: id, website: 'N/A', phone: 'N/A', address: '123 Main St, New York, NY 10001' };
        },
        _getScrollContainer: () => null, // simulates 1-4 items with no scrollbar!
        _getFeed: () => mockFeed,
        _isEndOfList: () => false,
        _drainDetailQueue: async () => { throw new Error('MUST_NOT_DRAIN_DETAIL_QUEUE_WHILE_CRUISING'); }
      };
      const mockCruiser = {
        active: true,
        hud: { create: () => {}, update: () => {}, destroy: () => {} },
        _delay: () => 10,
        _panMapNative: async () => ({ moved: true, method: 'canvas_drag' }),
        stop: () => { mockCruiser.active = false; }
      };
      gEngine.attachRuntime({
        scraper: mockScraper,
        cruiser: mockCruiser,
        sendToXpider: (m) => sentMsgs.push(m),
        sleep: async () => {}
      });
      const sectorRes = await mockScraper.waitUntilFinished();
      assert.strictEqual(mockScraper.totalLeads, 1, 'Non-scrollable 1-card sector MUST still scrape lead');
      assert.strictEqual(sectorRes.scrapedThisSector, 1);
      assert.strictEqual(mockScraper._detailQueue.length, 0, 'Active cruiser must NEVER enqueue Place Detail clicks');
      assert.strictEqual(sentMsgs.some((m) => m.action === 'foundBusiness' && m.data && m.data.name === 'Test Bistro'), true);
    } finally {
      if (prevDoc === undefined) delete global.document; else global.document = prevDoc;
      if (prevWin === undefined) delete global.window; else global.window = prevWin;
    }

    // 3. Session-Aware Default Export Filenames (`gmap-<query>-<location>-<MMDDYY>.csv/.txt/-sheet.csv`)
    const fixedDate = new Date(2026, 11, 17); // Dec 17, 2026 -> 121726
    const stem1 = gExport.buildSessionExportStem({
      platform: 'gmap',
      tabUrl: 'https://www.google.com/maps/search/restaurant+in+New+York/@40.7128,-74.0060,14z',
      date: fixedDate
    });
    assert.strictEqual(stem1, 'gmap-restaurant-new york-121726');
    assert.strictEqual(gExport.buildExportFilename('csv', stem1), 'gmap-restaurant-new york-121726.csv');
    assert.strictEqual(gExport.buildExportFilename('txt', stem1), 'gmap-restaurant-new york-121726.txt');
    assert.strictEqual(gExport.buildExportFilename('sheet', stem1), 'gmap-restaurant-new york-121726-sheet.csv');

    // Query from URL + dominant location inferred from collected leads
    const stem2 = gExport.buildSessionExportStem({
      platform: 'gmap',
      tabUrl: 'https://www.google.com/maps/search/taekwondo/@40.72,-74.25,14z',
      leads: [
        { name: 'A', address: '123 Main St, Newark, NJ 07102' },
        { name: 'B', address: '456 Broad St, Newark, NJ 07104' },
        { name: 'C', address: '789 Oak Ave, Jersey City, NJ 07302' }
      ],
      date: fixedDate
    });
    assert.strictEqual(stem2, 'gmap-taekwondo-newark-121726');

    // Korean query + Korean address
    const stem3 = gExport.buildSessionExportStem({
      platform: 'gmap',
      tabUrl: 'https://www.google.co.kr/maps/search/%EC%8B%9D%EB%8B%B9/@37.4979,127.0276,15z',
      leads: [{ name: '한식당', address: '서울특별시 강남구 테헤란로 123' }],
      date: fixedDate
    });
    assert.strictEqual(stem3, 'gmap-식당-서울특별시 강남구-121726');

    // 4. Real read-only GMaps v1.1.74 E2E non-destructive patch verification (when available on host)
    const realGmapsSrc = 'E:\\vivpr\\ai\\XPIDER_GMapsBusinessFinder_Dev_v1.1.61\\candidates\\v1.1.74_gmaps_candidate\\extension';
    if (fs.existsSync(realGmapsSrc)) {
      const nodeCrypto = require('node:crypto');
      const hashFile = (p) => nodeCrypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      const tracked = ['sidepanel.html', 'sidepanel.js', 'content.js', 'manifest.json'];
      const beforeHashes = Object.fromEntries(tracked.map(f => [f, hashFile(path.join(realGmapsSrc, f))]));
      const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc55_real_gm_'));
      try {
        const res = patcherMod.patchStagedSiblingExtension({
          role: 'gmaps',
          sourceExtDir: realGmapsSrc,
          targetExtDir: tmpOut,
          suiteVersion: 'v7.1.0-rc55',
          rcLabel: 'RC55',
          enforceMinVersion: true
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.gmapsEngineInstalled, true);
        assert.strictEqual(res.gmapsSessionExportInstalled, true);

        const mf = JSON.parse(fs.readFileSync(path.join(tmpOut, 'manifest.json'), 'utf8'));
        const csJs = mf.content_scripts[0].js;
        assert.strictEqual(csJs.includes('modules/xpider-gmaps-cruiser-engine.js'), true);
        assert.strictEqual(csJs.indexOf('modules/xpider-gmaps-cruiser-engine.js') < csJs.indexOf('content.js'), true);

        const spHtml = fs.readFileSync(path.join(tmpOut, 'sidepanel.html'), 'utf8');
        const spJs = fs.readFileSync(path.join(tmpOut, 'sidepanel.js'), 'utf8');
        const cJs = fs.readFileSync(path.join(tmpOut, 'content.js'), 'utf8');
        assert.strictEqual(spHtml.includes('id="cruiserEmptySkip"'), true);
        assert.strictEqual(spHtml.includes('modules/xpider-gmaps-session-export.js'), true);
        assert.strictEqual(spJs.includes('RC55_GMAPS_SIDEPANEL_PATCHED'), true);
        assert.strictEqual(spJs.includes('__XPIDER_GMAPS_SESSION_EXPORT__'), true);
        assert.strictEqual(spJs.includes("if (currentLang === 'en') safeSendMessage({ action: 'startEmailCheck' })"), false, 'Premature 0-lead Stage 2 trigger must be removed from startCruiser');
        assert.strictEqual(cJs.includes('RC55_GMAPS_ENGINE_ATTACHED'), true);
        assert.strictEqual(cJs.includes('emptySkipThreshold: req.emptySkipThreshold'), true);

        // Verify original GMaps dev repo remains 100% untouched
        for (const f of tracked) {
          assert.strictEqual(hashFile(path.join(realGmapsSrc, f)), beforeHashes[f], `Original GMaps source file was mutated: ${f}`);
        }
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    }
  });

  // TEST 29: RC56 Public Clean All-5 Suite Real-Time GitHub Auto-Update Contract & .sha256.txt Fail-Closed Verification
  await runTest('29. RC56 Clean Public All-5 Suite builder (zero secrets + SHA256_FILE), version-bar reload hint & XpiderAppUpdater .sha256.txt contract', async () => {
    const buildWinPs1 = fs.readFileSync(path.join(ROOT, 'scripts', 'build_windows_installer.ps1'), 'utf8');
    for (const needle of [
      '[string]$GMapsExtDir = ""',
      '[string]$BingMapsExtDir = ""',
      '[string]$CrawlerExtDir = ""',
      '[string]$BizFinderExtDir = ""',
      'personalSeedBundled = $false',
      'PERSONAL_SEED_FORBIDDEN_IN_PUBLIC_BUILD',
      'SECRET_DETECTED_IN_PAYLOAD',
      'SHA256_FILE=$shaFile',
      'SUITE_BUNDLED=$suiteBundled'
    ]) {
      assert.strictEqual(buildWinPs1.includes(needle), true, `build_windows_installer.ps1 missing RC56 contract: ${needle}`);
    }

    const vBarJs = fs.readFileSync(path.join(ROOT, 'scripts', 'xpider-suite-version-bar.js'), 'utf8');
    new vm.Script(vBarJs, { filename: 'xpider-suite-version-bar.js' });
    assert.strictEqual(vBarJs.includes('needsChromeReloadOnly'), true);
    assert.strictEqual(vBarJs.includes('5종 전체 안전 설치'), true);

    const popupJs = fs.readFileSync(path.join(ROOT, 'extension', 'popup.js'), 'utf8');
    new vm.Script(popupJs, { filename: 'extension/popup.js' });
    assert.strictEqual(popupJs.includes('needsReloadOnly'), true);
    assert.strictEqual(popupJs.includes('5종 전체 안전 설치'), true);

    // Verify XpiderAppUpdater fail-closed on missing .sha256.txt AND passes VERIFIED_DRY_RUN when .sha256.txt matches
    const { XpiderAppUpdater } = require(path.join(ROOT, 'companion', 'xpider-app-updater.js'));
    const nodeCrypto = require('node:crypto');
    const fakeExe = Buffer.from('MZ_RC56_ALL5_PUBLIC_CLEAN_TEST_BINARY');
    const fakeSha = nodeCrypto.createHash('sha256').update(fakeExe).digest('hex');
    const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc56_upd_'));
    try {
      const updaterNoSha = new XpiderAppUpdater({
        appRoot: tmpApp,
        stateDir: tmpApp,
        trustedTestMode: true,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ([{
            tag_name: 'v7.1.0-rc56-aabbccdd',
            name: 'RC56',
            prerelease: true,
            draft: false,
            assets: [{
              name: 'XPIDER_V7.1.0_SETUP_aabbccdd.exe',
              size: fakeExe.length,
              browser_download_url: 'https://github.com/goodkie/v-show/releases/download/v7.1.0-rc56-aabbccdd/XPIDER_V7.1.0_SETUP_aabbccdd.exe'
            }]
          }])
        })
      });
      const blocked = await updaterNoSha.downloadAndInstallUpdate({ confirmInstall: true, tagName: 'v7.1.0-rc56-aabbccdd', dryRun: true });
      assert.strictEqual(blocked.ok, false);
      assert.strictEqual(blocked.reason, 'MISSING_SHA256_CHECKSUM_ASSET');

      const updaterWithSha = new XpiderAppUpdater({
        appRoot: tmpApp,
        stateDir: tmpApp,
        trustedTestMode: true,
        fetchImpl: async (u) => {
          const s = String(u);
          if (s.includes('api.github.com/repos/')) {
            return {
              ok: true,
              status: 200,
              json: async () => ([{
                tag_name: 'v7.1.0-rc56-aabbccdd',
                name: 'RC56',
                prerelease: true,
                draft: false,
                assets: [
                  {
                    name: 'XPIDER_V7.1.0_SETUP_aabbccdd.exe',
                    size: fakeExe.length,
                    browser_download_url: 'https://github.com/goodkie/v-show/releases/download/v7.1.0-rc56-aabbccdd/XPIDER_V7.1.0_SETUP_aabbccdd.exe'
                  },
                  {
                    name: 'XPIDER_V7.1.0_aabbccdd.sha256.txt',
                    size: 128,
                    browser_download_url: 'https://github.com/goodkie/v-show/releases/download/v7.1.0-rc56-aabbccdd/XPIDER_V7.1.0_aabbccdd.sha256.txt'
                  }
                ]
              }])
            };
          }
          if (s.endsWith('.sha256.txt')) {
            return { ok: true, status: 200, text: async () => `${fakeSha}  XPIDER_V7.1.0_SETUP_aabbccdd.exe\n` };
          }
          return { ok: true, status: 200, arrayBuffer: async () => fakeExe.buffer.slice(fakeExe.byteOffset, fakeExe.byteOffset + fakeExe.byteLength) };
        }
      });
      const okDry = await updaterWithSha.downloadAndInstallUpdate({ confirmInstall: true, tagName: 'v7.1.0-rc56-aabbccdd', dryRun: true });
      assert.strictEqual(okDry.ok, true);
      assert.strictEqual(okDry.status, 'VERIFIED_DRY_RUN');
      assert.strictEqual(okDry.verifiedSha256, fakeSha);
    } finally {
      fs.rmSync(tmpApp, { recursive: true, force: true });
    }
  });

  // TEST 30: RC57 Zero-Click Real-Time GMaps Business Details Network Tap (Website/Phone/Full Address/Social)
  await runTest('30. RC57 GMaps Zero-Click MAIN-world Network Tap parses /search?tbm=map JSON, bi-directionally enriches leads & patches GMaps cleanly', async () => {
    const netTap = require(path.join(ROOT, 'scripts', 'xpider-gmaps-network-tap.js'));
    const gEngine = require(path.join(ROOT, 'scripts', 'xpider-gmaps-cruiser-engine.js'));
    const patcherMod = require(path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js'));

    // 1. Construct realistic 2026 Google Maps /search?tbm=map `)]}'\n{"d":")]}'\n[...]"}` response
    const mkPlaceArr = ({ fid, name, pid, web, phone, addr, cat, rating, reviews, social }) => {
      const a = new Array(180).fill(null);
      a[4] = [null, null, null, null, null, null, null, rating, reviews];
      a[7] = web ? [web, 'domain.com'] : null;
      a[10] = fid;
      a[11] = name;
      a[13] = cat ? [cat] : null;
      a[18] = `${name}, ${addr}`;
      a[39] = addr;
      a[57] = social ? [[social]] : null;
      a[78] = pid;
      a[178] = phone ? [[phone, [[phone, 1]], null, '+12036559453']] : null;
      return a;
    };
    const rorysNode = mkPlaceArr({
      fid: '0x89e81e264d993a83:0x6dce4e74ea776fcb',
      name: "Rory's Restaurant",
      pid: 'ChIJgzqZTSYe6IkRy2936nROzm0',
      web: 'https://www.google.com/url?q=http://rorys.net/',
      phone: '(203) 655-9453',
      addr: '416 Boston Post Rd, Darien, CT 06820',
      cat: 'American restaurant',
      rating: 4.6,
      reviews: 273,
      social: 'https://www.instagram.com/rorysrestaurant/'
    });
    const besitoNode = mkPlaceArr({
      fid: '0x89e8287c11112222:0xabcd1234567890ef',
      name: 'Besito Mexican Restaurant - Huntington NY',
      pid: 'ChIJbesito123456789012345',
      web: 'https://www.besitomexican.com/',
      phone: '(631) 549-0100',
      addr: '402 New York Ave, Huntington, NY 11743',
      cat: 'Mexican restaurant',
      rating: 4.5,
      reviews: 910
    });
    const innerPayload = ")]}'\n" + JSON.stringify([null, [[null, rorysNode], [null, besitoNode]]]);
    const rawTbmResp = ")]}'\n" + JSON.stringify({ d: innerPayload });

    const parsed = netTap.parseMapsResponseText(rawTbmResp);
    assert.strictEqual(parsed.length, 2, 'Must parse both places from /search?tbm=map wrapper');
    assert.strictEqual(parsed[0].name, "Rory's Restaurant");
    assert.strictEqual(parsed[0].website, 'http://rorys.net/', 'Must unwrap /url?q= website cleanly');
    assert.strictEqual(parsed[0].phone, '(203) 655-9453');
    assert.strictEqual(parsed[0].address, '416 Boston Post Rd, Darien, CT 06820');
    assert.strictEqual(parsed[0].social, 'https://www.instagram.com/rorysrestaurant/');
    assert.strictEqual(parsed[1].website, 'https://www.besitomexican.com/');
    assert.strictEqual(parsed[1].phone, '(631) 549-0100');

    // 2. Verify mergeNetworkDetailsIntoLead upgrades N/A website/phone, full address & fixes category-as-name
    const mergedRes = gEngine.mergeNetworkDetailsIntoLead({
      name: 'American restaurant',
      category: 'American restaurant',
      url: 'https://www.google.com/maps/place/Rory/data=!1s0x89e81e264d993a83:0x6dce4e74ea776fcb!8m2',
      placeId: '0x89e81e264d993a83:0x6dce4e74ea776fcb',
      website: 'N/A',
      phone: 'N/A',
      address: '416 Boston Post Rd',
      social: 'N/A'
    }, parsed[0]);
    assert.strictEqual(mergedRes.changed, true);
    assert.strictEqual(mergedRes.lead.name, "Rory's Restaurant", 'Must repair generic category-as-name when exact featureId matches');
    assert.strictEqual(mergedRes.lead.website, 'http://rorys.net/');
    assert.strictEqual(mergedRes.lead.phone, '(203) 655-9453');
    assert.strictEqual(mergedRes.lead.address, '416 Boston Post Rd, Darien, CT 06820');
    assert.strictEqual(mergedRes.lead.social, 'https://www.instagram.com/rorysrestaurant/');

    // 3. Bi-directional live enrichment in attachRuntime (reverse path: DOM card scraped FIRST, XHR arrives AFTER!)
    const prevDoc = global.document;
    const prevWin = global.window;
    try {
      const msgHandlers = [];
      const mockLink = { href: 'https://www.google.com/maps/place/Besito/data=!1s0x89e8287c11112222:0xabcd1234567890ef!8m2', getAttribute: () => 'Besito Mexican Restaurant - Huntington NY' };
      const mockCard = { querySelector: (s) => (s.includes('hfpxzc') ? mockLink : null), getAttribute: () => 'Besito Mexican Restaurant - Huntington NY' };
      global.document = {
        title: 'restaurant - Google Maps',
        body: { innerText: 'Besito' },
        querySelector: () => null,
        querySelectorAll: (s) => (s.includes('article') || s.includes('hfpxzc') ? [mockCard] : [])
      };
      global.window = {
        location: { href: 'https://www.google.com/maps/search/restaurant/@40.86,-73.42,14z', origin: 'https://www.google.com' },
        addEventListener: (ev, fn) => { if (ev === 'message') msgHandlers.push(fn); },
        postMessage: () => {}
      };
      const emitted = [];
      const mockScraper = {
        active: true, collecting: false, processedIds: new Set(), enrichedIds: new Set(), _detailQueue: [], _drainingDetails: false, totalLeads: 0,
        _extractCardData: () => {
          const id = '0x89e8287c11112222:0xabcd1234567890ef';
          if (mockScraper.processedIds.has(id)) return null;
          mockScraper.processedIds.add(id);
          return { name: 'Besito Mexican Restaurant - Huntington NY', url: mockLink.href, placeId: id, website: 'N/A', phone: 'N/A', address: '402 New York Ave', category: 'Mexican restaurant', social: 'N/A' };
        },
        _getScrollContainer: () => null, _getFeed: () => null, _isEndOfList: () => false
      };
      const mockCruiser = { active: true, hud: { create: () => {}, update: () => {}, destroy: () => {} }, _delay: () => 10, _panMapNative: async () => ({ moved: true }), stop: () => {} };
      gEngine.attachRuntime({ scraper: mockScraper, cruiser: mockCruiser, sendToXpider: (m) => emitted.push(m), sleep: async () => {} });

      // Step A: DOM card scraped before XHR -> initial emit has website N/A
      mockScraper._scrapeCards();
      const firstLead = emitted.find((m) => m.action === 'foundBusiness');
      assert.strictEqual(firstLead.data.website, 'N/A');

      // Step B: MAIN-world network tap posts XPIDER_GMAPS_NET_PLACES -> reverse bi-directional enrichment re-emits full details!
      msgHandlers.forEach((fn) => fn({ source: global.window, data: { type: 'XPIDER_GMAPS_NET_PLACES', places: [parsed[1]] } }));
      const enrichedLead = emitted.filter((m) => m.action === 'foundBusiness').pop();
      assert.strictEqual(enrichedLead.data.website, 'https://www.besitomexican.com/');
      assert.strictEqual(enrichedLead.data.phone, '(631) 549-0100');
      assert.strictEqual(enrichedLead.data.address, '402 New York Ave, Huntington, NY 11743');
    } finally {
      if (prevDoc === undefined) delete global.document; else global.document = prevDoc;
      if (prevWin === undefined) delete global.window; else global.window = prevWin;
    }

    // 4. Real read-only GMaps v1.1.74 patcher E2E check for MAIN-world document_start tap + bg dynamic injection
    const realGmapsSrc = 'E:\\vivpr\\ai\\XPIDER_GMapsBusinessFinder_Dev_v1.1.61\\candidates\\v1.1.74_gmaps_candidate\\extension';
    if (fs.existsSync(realGmapsSrc)) {
      const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc57_gmaps_tap_'));
      try {
        const res = patcherMod.patchStagedSiblingExtension({ role: 'gmaps', sourceExtDir: realGmapsSrc, targetExtDir: tmpOut, suiteVersion: 'v7.1.0-rc57', rcLabel: 'RC57', enforceMinVersion: true });
        assert.strictEqual(res.gmapsNetTapInstalled, true);
        const mf = JSON.parse(fs.readFileSync(path.join(tmpOut, 'manifest.json'), 'utf8'));
        const mainTapEntry = mf.content_scripts.find((cs) => cs && cs.world === 'MAIN' && Array.isArray(cs.js) && cs.js.includes('modules/xpider-gmaps-network-tap.js'));
        assert.ok(mainTapEntry, 'manifest.json must register MAIN-world document_start network tap');
        assert.strictEqual(mainTapEntry.run_at, 'document_start');
        const bgJs = fs.readFileSync(path.join(tmpOut, 'background.js'), 'utf8');
        assert.strictEqual(bgJs.includes("files: ['modules/xpider-gmaps-network-tap.js']"), true, 'background.js must dynamically inject MAIN tap on startScraping');
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    }
  });

  await runTest('31. RC58: Always-On 18989 Updater + 4-Tier Zero-Timeout Fallback + Fetch Abort + Sibling Direct Fallback', async () => {
    const { XpiderAppUpdater } = require('../companion/xpider-app-updater');
    const bgCode = fs.readFileSync(BACKGROUND_PATH, 'utf8');
    const bgMod = { exports: {} };
    const bgSandbox = {
      module: bgMod,
      exports: bgMod.exports,
      chrome: {
        storage: { local: { get: (_k, cb) => { if (cb) cb({}); return Promise.resolve({}); }, set: (_o, cb) => { if (cb) cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (cb) cb(); return Promise.resolve(); } }, onChanged: { addListener: () => {} } },
        proxy: { settings: { onChange: { addListener: () => {} }, get: (_d, cb) => cb && cb({ levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } }), set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() } },
        privacy: { network: { webRTCIPHandlingPolicy: { set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() }, networkPredictionEnabled: { set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() } } },
        runtime: { id: SUITE_IDS.autoform, lastError: null, getManifest: () => ({ version: '7.0.0' }), onMessage: { addListener: () => {} }, onMessageExternal: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} }, sendMessage: (_a, _b, cb) => { if (typeof cb === 'function') cb({}); } },
        tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, query: (_q, cb) => cb && cb([]) },
        windows: { onRemoved: { addListener: () => {} } },
        alarms: { onAlarm: { addListener: () => {} }, create: () => {}, clear: () => {} },
        webRequest: { onAuthRequired: { addListener: () => {} } },
        action: { onClicked: { addListener: () => {} } },
        sidePanel: { setPanelBehavior: () => Promise.resolve() },
        declarativeNetRequest: { updateDynamicRules: () => Promise.resolve(), getDynamicRules: () => Promise.resolve([]) }
      },
      importScripts: () => {},
      fetch: globalThis.fetch,
      AbortController, setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
      console: { log: () => {}, info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
      URL, URLSearchParams, Date, Math, JSON, Object, Array, Set, Map, RegExp, Error, Promise, Number, String, Boolean
    };
    bgSandbox.self = bgSandbox;
    bgSandbox.globalThis = bgSandbox;
    vm.runInNewContext(bgCode, bgSandbox, { filename: 'background.js' });
    const bgExports = bgMod.exports;

    // 1. XpiderAppUpdater fetchGithubChecked enforces per-request abort timeout (never hangs!)
    const slowUpdater = new XpiderAppUpdater({
      appRoot: path.resolve(__dirname, '..'),
      trustedTestMode: true,
      fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        }
      })
    });
    const t0 = Date.now();
    const timeoutRes = await slowUpdater.checkForUpdates({ timeoutMs: 250 });
    assert.strictEqual(timeoutRes.ok, false);
    assert.strictEqual(timeoutRes.reason, 'GITHUB_FETCH_TIMEOUT');
    assert.ok(Date.now() - t0 < 2500, 'checkForUpdates must abort promptly on stalled GitHub fetch');

    // 2. PrivacyRelayService (18989) mounts Bearer-authenticated /app/update/{current,check,install} (Fail-Closed!)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc58_relay_upd_'));
    const cfgPath = path.join(tmpDir, 'egress_pool_config.json');
    const tokPath = path.join(tmpDir, '.control_token');
    fs.writeFileSync(cfgPath, JSON.stringify({ version: '1.0.3', nodes: [] }), 'utf8');
    fs.writeFileSync(tokPath, 'rc58_test_relay_token_0123456789abcdef', 'utf8');
    const mockReleases = [{
      draft: false,
      prerelease: true,
      tag_name: 'v7.1.0-rc58-deadbeef',
      name: 'XPIDER v7.1.0 RC58',
      published_at: '2026-12-17T23:30:00Z',
      html_url: 'https://github.com/goodkie/v-show/releases/tag/v7.1.0-rc58-deadbeef',
      body: 'RC58 test release',
      assets: [
        { name: 'XPIDER_V7.1.0_SETUP_deadbeef.exe', size: 53000000, browser_download_url: 'https://github.com/goodkie/v-show/releases/download/v7.1.0-rc58-deadbeef/XPIDER_V7.1.0_SETUP_deadbeef.exe' },
        { name: 'XPIDER_V7.1.0_deadbeef.sha256.txt', size: 311, browser_download_url: 'https://github.com/goodkie/v-show/releases/download/v7.1.0-rc58-deadbeef/XPIDER_V7.1.0_deadbeef.sha256.txt' }
      ]
    }];
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => mockReleases,
      text: async () => JSON.stringify(mockReleases)
    });
    const relayPort = 19958;
    const proxyPort = 19957;
    const relay = new PrivacyRelayService({
      controlPort: relayPort,
      proxyPort,
      configFile: cfgPath,
      tokenFile: tokPath,
      controlToken: 'rc58_test_relay_token_0123456789abcdef',
      appRoot: tmpDir,
      updaterStateDir: tmpDir,
      trustedTestMode: true,
      updaterFetchImpl: mockFetch
    });
    fs.writeFileSync(path.join(tmpDir, 'RELEASE_PROVENANCE.json'), JSON.stringify({
      packageVersion: '7.1.0-all5',
      rcLabel: 'RC56',
      commitShort: 'a5d0a6f3'
    }), 'utf8');

    const httpJson = (port, method, reqPath, tok, bodyObj) => new Promise((resolve, reject) => {
      const payload = bodyObj ? JSON.stringify(bodyObj) : null;
      const headers = {};
      if (tok) headers.Authorization = `Bearer ${tok}`;
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
        let b = '';
        res.on('data', d => { b += d; });
        res.on('end', () => {
          let j = {};
          try { j = JSON.parse(b); } catch (_) {}
          resolve({ status: res.statusCode, json: j });
        });
      });
      req.on('error', reject);
      if (payload) req.end(payload); else req.end();
    });

    try {
      await relay.start();
      // Unauthenticated -> 401
      const unauth = await httpJson(relayPort, 'GET', '/app/update/check', null, null);
      assert.strictEqual(unauth.status, 401);
      // Authenticated /app/update/current -> 200
      const cur = await httpJson(relayPort, 'GET', '/app/update/current', 'rc58_test_relay_token_0123456789abcdef', null);
      assert.strictEqual(cur.status, 200);
      assert.strictEqual(cur.json.ok, true);
      assert.strictEqual(cur.json.current.commitShort, 'a5d0a6f3');
      // Authenticated /app/update/check -> 200 with updateAvailable=true
      const chk = await httpJson(relayPort, 'GET', '/app/update/check', 'rc58_test_relay_token_0123456789abcdef', null);
      assert.strictEqual(chk.status, 200);
      assert.strictEqual(chk.json.ok, true);
      assert.strictEqual(chk.json.hostService, 'privacy_relay_18989');
      assert.strictEqual(chk.json.updateAvailable, true);
      assert.strictEqual(chk.json.latest.tagName, 'v7.1.0-rc58-deadbeef');
      // Fail-closed install without confirmInstall=true -> 400
      const noConfirm = await httpJson(relayPort, 'POST', '/app/update/install', 'rc58_test_relay_token_0123456789abcdef', { confirmInstall: false });
      assert.strictEqual(noConfirm.status, 400);
      assert.strictEqual(noConfirm.json.reason, 'UPDATE_CONFIRMATION_REQUIRED');

      // 3. callLocalEmailSidecarForUpdater Tier-2 fallback: when 18990 is dead, 18989 responds immediately (< 2s)!
      assert.strictEqual(typeof bgExports.callLocalEmailSidecarForUpdater, 'function');
      const tTier2 = Date.now();
      const resTier2 = await bgExports.callLocalEmailSidecarForUpdater('CHECK_APP_UPDATE', {
        port: 19959, // dead sidecar port
        relayControlPort: relayPort,
        relayTokenOverride: 'rc58_test_relay_token_0123456789abcdef',
        timeoutMs: 12000
      });
      assert.strictEqual(resTier2.ok, true);
      assert.strictEqual(resTier2.updaterTier, 'privacy_relay_18989');
      assert.strictEqual(resTier2.data.latest.tagName, 'v7.1.0-rc58-deadbeef');
      assert.ok(Date.now() - tTier2 < 3500, 'Tier-2 18989 fallback must complete fast without MASTER_TIMEOUT');

      // 4. callLocalEmailSidecarForUpdater Tier-4 direct GitHub fallback: when BOTH 18990 & 18989 are dead!
      const resTier4 = await bgExports.callLocalEmailSidecarForUpdater('CHECK_APP_UPDATE', {
        port: 19959,
        relayControlPort: 19960,
        loadedCommitShort: 'a5d0a6f3',
        timeoutMs: 8000,
        fetchImpl: async (u) => {
          if (String(u).startsWith('https://api.github.com/repos/goodkie/v-show/releases')) {
            return mockFetch();
          }
          throw new Error('ECONNREFUSED');
        }
      });
      assert.strictEqual(resTier4.ok, true);
      assert.strictEqual(resTier4.updaterTier, 'master_github_direct_fallback');
      assert.strictEqual(resTier4.data.latest.tagName, 'v7.1.0-rc58-deadbeef');
      assert.strictEqual(resTier4.data.updateAvailable, true);
    } finally {
      await relay.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 5. Sibling version bar has raised 32s timeout + direct GitHub read-only fallback
    const barSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'xpider-suite-version-bar.js'), 'utf8');
    assert.strictEqual(barSrc.includes('checkGithubDirectReadOnlyFallback'), true);
    assert.strictEqual(barSrc.includes('}, 32000);'), true);
    assert.strictEqual(barSrc.includes('loadedCommitShort'), true);
  });

  await runTest('32. RC60: K-Same-Dir -> K-Next-Line -> 3-Cycle Obstacle Escape + Popup Pause + Ocean Stall Fix (GMaps & BingMaps)', async () => {
    const obsMod = require('../scripts/xpider-cruiser-obstacle-escape');
    const gEngine = require('../scripts/xpider-gmaps-cruiser-engine');
    require('../scripts/xpider-bingmaps-cruiser-stability');
    const bStab = globalThis.XpiderBingStability;
    const patcherMod = require('../scripts/patch_sibling_coop_proxy');

    // 1. K=5 threshold -> 4 consecutive empty = CONTINUE_ROW, 5th = START_OBSTACLE_ESCAPE (sameDirMoves=5, nextLineMoves=5, cycle 1/3)
    const ctrl1 = obsMod.createObstacleEscapeController({ emptySkipThreshold: 5 });
    for (let i = 1; i <= 4; i++) {
      const r = ctrl1.onEmptyConfirmed();
      assert.strictEqual(r.action, 'CONTINUE_ROW');
      assert.strictEqual(r.consecutiveEmpty, i);
    }
    const trig1 = ctrl1.onEmptyConfirmed();
    assert.strictEqual(trig1.action, 'START_OBSTACLE_ESCAPE');
    assert.strictEqual(trig1.cycleNumber, 1);
    assert.strictEqual(trig1.sameDirMoves, 5, 'RC60: sameDirMoves must default to K (5)');
    assert.strictEqual(trig1.nextLineMoves, 5, 'RC60: nextLineMoves must default to K (5)');

    // 2. Phase A success (K=5): 5 consecutive moves in SAME direction -> leads found -> 0 south/next-line moves & failedCycles=0
    let dir1 = 1;
    let sameMoves1 = 0;
    let southMoves1 = 0;
    let nextLineMoves1 = 0;
    const resA = await ctrl1.executeEscapeCycle({
      isActive: () => true,
      getDirection: () => dir1,
      flipDirection: () => { dir1 *= -1; return dir1; },
      moveHorizontal: async (_d, meta) => {
        if (meta.phase === 'SAME_DIR_K') sameMoves1++;
        if (meta.phase === 'NEXT_LINE_K') nextLineMoves1++;
        return { moved: true };
      },
      moveSouth: async () => { southMoves1++; return { moved: true }; },
      searchAndCheckLeads: async (meta) => ({ hasLeads: meta.phase === 'POST_SAME_DIR_K', count: 5 }),
      stepDelayMs: 0,
      southDelayMs: 0
    });
    assert.strictEqual(resA.outcome, 'LEADS_FOUND_SAME_DIR');
    assert.strictEqual(sameMoves1, 5, 'Phase A (K=5) must execute exactly K=5 same-direction moves');
    assert.strictEqual(southMoves1, 0, 'Phase A success must NOT perform south move');
    assert.strictEqual(nextLineMoves1, 0, 'Phase A success must NOT perform K next-line moves');
    assert.strictEqual(ctrl1.getState().failedCycles, 0);

    // 3. Phase B success (K=5): 5 same-dir fails -> 1 SOUTH + direction flip + 5 flipped moves -> leads found!
    const ctrl2 = obsMod.createObstacleEscapeController({ emptySkipThreshold: 5 });
    for (let i = 0; i < 5; i++) ctrl2.onEmptyConfirmed();
    let dir2 = 1;
    const moveDirs2 = [];
    let south2 = 0;
    const resB = await ctrl2.executeEscapeCycle({
      isActive: () => true,
      getDirection: () => dir2,
      flipDirection: () => { dir2 *= -1; return dir2; },
      moveHorizontal: async (d, meta) => { moveDirs2.push({ phase: meta.phase, d }); return { moved: true }; },
      moveSouth: async (newD) => { south2++; assert.strictEqual(newD, -1); return { moved: true }; },
      searchAndCheckLeads: async (meta) => ({ hasLeads: meta.phase === 'POST_NEXT_LINE_K', count: 8 }),
      stepDelayMs: 0,
      southDelayMs: 0
    });
    assert.strictEqual(resB.outcome, 'LEADS_FOUND_NEXT_LINE');
    assert.strictEqual(south2, 1, 'Phase B must perform 1 south move');
    assert.strictEqual(moveDirs2.filter(m => m.phase === 'SAME_DIR_K' && m.d === 1).length, 5);
    assert.strictEqual(moveDirs2.filter(m => m.phase === 'NEXT_LINE_K' && m.d === -1).length, 5);
    assert.strictEqual(ctrl2.getState().failedCycles, 0);

    // 3b. Dynamic K=3 verification: K=3 -> 3 same-dir + 1 SOUTH + 3 flipped-dir moves!
    const ctrlK3 = obsMod.createObstacleEscapeController({ emptySkipThreshold: 3 });
    for (let i = 0; i < 2; i++) assert.strictEqual(ctrlK3.onEmptyConfirmed().action, 'CONTINUE_ROW');
    const trigK3 = ctrlK3.onEmptyConfirmed();
    assert.strictEqual(trigK3.action, 'START_OBSTACLE_ESCAPE');
    assert.strictEqual(trigK3.sameDirMoves, 3);
    assert.strictEqual(trigK3.nextLineMoves, 3);
    let dirK3 = 1;
    const moveDirsK3 = [];
    let southK3 = 0;
    const resK3 = await ctrlK3.executeEscapeCycle({
      isActive: () => true,
      getDirection: () => dirK3,
      flipDirection: () => { dirK3 *= -1; return dirK3; },
      moveHorizontal: async (d, meta) => { moveDirsK3.push({ phase: meta.phase, d }); return { moved: true }; },
      moveSouth: async (newD) => { southK3++; assert.strictEqual(newD, -1); return { moved: true }; },
      searchAndCheckLeads: async (meta) => ({ hasLeads: meta.phase === 'POST_NEXT_LINE_K', count: 4 }),
      stepDelayMs: 0,
      southDelayMs: 0
    });
    assert.strictEqual(resK3.outcome, 'LEADS_FOUND_NEXT_LINE');
    assert.strictEqual(southK3, 1);
    assert.strictEqual(moveDirsK3.filter(m => m.phase === 'SAME_DIR_K' && m.d === 1).length, 3);
    assert.strictEqual(moveDirsK3.filter(m => m.phase === 'NEXT_LINE_K' && m.d === -1).length, 3);

    // 3c. BingMaps ensureBingObstacleController dynamically binds sameDirMoves=K & nextLineMoves=K
    const prevObsGlobal = globalThis.XpiderObstacleEscape;
    globalThis.XpiderObstacleEscape = obsMod;
    try {
      const mockBingCruiser = { scanline: { emptySkipThreshold: 4 } };
      const bCtrl4 = bStab.ensureBingObstacleController(mockBingCruiser);
      assert.strictEqual(bCtrl4.emptySkipThreshold, 4);
      assert.strictEqual(bCtrl4.sameDirMoves, 4);
      assert.strictEqual(bCtrl4.nextLineMoves, 4);
      // Changing K re-syncs controller
      mockBingCruiser.scanline.emptySkipThreshold = 2;
      const bCtrl2 = bStab.ensureBingObstacleController(mockBingCruiser);
      assert.strictEqual(bCtrl2.emptySkipThreshold, 2);
      assert.strictEqual(bCtrl2.sameDirMoves, 2);
      assert.strictEqual(bCtrl2.nextLineMoves, 2);
    } finally {
      if (prevObsGlobal === undefined) delete globalThis.XpiderObstacleEscape;
      else globalThis.XpiderObstacleEscape = prevObsGlobal;
    }

    // 4. 3 consecutive failed cycles -> Cycle 1 & 2 continue scan; Cycle 3 returns OBSTACLE_PAUSE_REQUIRED!
    const ctrl3 = obsMod.createObstacleEscapeController({ emptySkipThreshold: 5 });
    let dir3 = 1;
    const runFailCycle = () => ctrl3.executeEscapeCycle({
      isActive: () => true,
      getDirection: () => dir3,
      flipDirection: () => { dir3 *= -1; return dir3; },
      moveHorizontal: async () => ({ moved: true }),
      moveSouth: async () => ({ moved: true }),
      searchAndCheckLeads: async () => ({ hasLeads: false, count: 0 }),
      stepDelayMs: 0,
      southDelayMs: 0
    });
    for (let i = 0; i < 5; i++) ctrl3.onEmptyConfirmed();
    const c1 = await runFailCycle();
    assert.strictEqual(c1.outcome, 'CYCLE_FAILED_CONTINUE_SCAN');
    assert.strictEqual(c1.failedCycles, 1);
    assert.strictEqual(c1.consecutiveEmpty, 1, 'Empty landing spot counts as 1/5');

    // Verify 4 more empty hits trigger Cycle 2
    for (let i = 0; i < 3; i++) assert.strictEqual(ctrl3.onEmptyConfirmed().action, 'CONTINUE_ROW');
    assert.strictEqual(ctrl3.onEmptyConfirmed().action, 'START_OBSTACLE_ESCAPE');
    const c2 = await runFailCycle();
    assert.strictEqual(c2.outcome, 'CYCLE_FAILED_CONTINUE_SCAN');
    assert.strictEqual(c2.failedCycles, 2);

    // Verify finding a lead after 2 failed cycles resets failedCycles back to 0!
    ctrl3.onLeadsFound();
    assert.strictEqual(ctrl3.getState().failedCycles, 0);

    // Now run 3 consecutive uninterrupted failed cycles -> must hit OBSTACLE_PAUSE_REQUIRED on #3
    for (let cyc = 1; cyc <= 3; cyc++) {
      let trig = null;
      while (!trig || trig.action !== 'START_OBSTACLE_ESCAPE') {
        trig = ctrl3.onEmptyConfirmed();
      }
      assert.strictEqual(trig.cycleNumber, cyc);
      const out = await runFailCycle();
      if (cyc < 3) {
        assert.strictEqual(out.outcome, 'CYCLE_FAILED_CONTINUE_SCAN');
        assert.strictEqual(out.failedCycles, cyc);
      } else {
        assert.strictEqual(out.outcome, 'OBSTACLE_PAUSE_REQUIRED');
        assert.strictEqual(out.failedCycles, 3);
        assert.strictEqual(ctrl3.getState().pausedForObstacle, true);
      }
    }
    // Resume resets state cleanly
    ctrl3.onResumedFromObstacle();
    assert.strictEqual(ctrl3.getState().pausedForObstacle, false);
    assert.strictEqual(ctrl3.getState().failedCycles, 0);

    // 5. GMaps Ocean Empty-Feed Fix ("이 지역 / 표시할 교통 정보 없음", no div[role="feed"], 0 cards) -> EMPTY_CONFIRMED (not LOADING!)
    const oceanDoc = {
      body: { innerText: 'Google 지도 검색\n이 지역\n표시할 교통 정보 없음' },
      querySelector: () => null,
      querySelectorAll: () => []
    };
    const oceanWin = { location: { href: 'https://www.google.com/maps/@41.10,-70.50,11z' } };
    const oceanObs = gEngine.observeGmapsViewport(oceanDoc, oceanWin, { moveConfirmed: true, searchTriggered: true, postSettleEmpty: false });
    assert.strictEqual(oceanObs.oceanOrEmptySettled, true);
    const oceanCls = gEngine.classifyViewportState(oceanObs);
    assert.strictEqual(oceanCls.classification, 'EMPTY_CONFIRMED');
    assert.strictEqual(oceanCls.reason, 'OCEAN_OR_EMPTY_NO_FEED');

    // 6. Real read-only GMaps v1.1.74 AND BingMaps v1.2.5.1 E2E patching verifies K-move obstacle escape + Side Panel hint & popup wiring
    const realGmaps = 'E:\\vivpr\\ai\\XPIDER_GMapsBusinessFinder_Dev_v1.1.61\\candidates\\v1.1.74_gmaps_candidate\\extension';
    const realBing = 'E:\\vivpr\\ai\\XPIDER_BingMapsBusinessFinder_Dev_v1.1.60\\candidates\\v1.2.5.1_audit_delta\\extension';
    if (fs.existsSync(realGmaps)) {
      const tmpG = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc60_gmaps_'));
      try {
        const resG = patcherMod.patchStagedSiblingExtension({ role: 'gmaps', sourceExtDir: realGmaps, targetExtDir: tmpG, suiteVersion: 'v7.1.0-rc60', rcLabel: 'RC60', enforceMinVersion: true });
        assert.strictEqual(resG.obstacleEscapeInstalled, true);
        const mfG = JSON.parse(fs.readFileSync(path.join(tmpG, 'manifest.json'), 'utf8'));
        assert.strictEqual(mfG.content_scripts[0].js.includes('modules/xpider-cruiser-obstacle-escape.js'), true);
        const barG = fs.readFileSync(path.join(tmpG, 'modules', 'xpider-suite-version-bar.js'), 'utf8');
        assert.strictEqual(barG.includes('xpider-sidepanel-obstacle-popup'), true);
        const spG = fs.readFileSync(path.join(tmpG, 'sidepanel.js'), 'utf8');
        assert.strictEqual(spG.includes('data.distance !== undefined'), true, 'GMaps sidepanel must preserve COVERED distance on partial cruiserUpdate');
        const htmlG = fs.readFileSync(path.join(tmpG, 'sidepanel.html'), 'utf8');
        assert.strictEqual(htmlG.includes('동일방향 K회 이동'), true, 'GMaps sidepanel hint must reflect K moves');
        assert.strictEqual(htmlG.includes('남쪽+방향반전 K회 이동'), true, 'GMaps sidepanel hint must reflect K next-line moves');
        assert.strictEqual(htmlG.includes('10회') || htmlG.includes('30회'), false, 'GMaps sidepanel must not contain stale 10/30 wording');
      } finally {
        fs.rmSync(tmpG, { recursive: true, force: true });
      }
    }
    if (fs.existsSync(realBing)) {
      const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc60_bing_'));
      try {
        const resB = patcherMod.patchStagedSiblingExtension({ role: 'bingmaps', sourceExtDir: realBing, targetExtDir: tmpB, suiteVersion: 'v7.1.0-rc60', rcLabel: 'RC60', enforceMinVersion: true });
        assert.strictEqual(resB.obstacleEscapeInstalled, true);
        const mfB = JSON.parse(fs.readFileSync(path.join(tmpB, 'manifest.json'), 'utf8'));
        assert.strictEqual(mfB.content_scripts[0].js.includes('modules/xpider-cruiser-obstacle-escape.js'), true);
        const cntB = fs.readFileSync(path.join(tmpB, 'content.js'), 'utf8');
        assert.strictEqual(cntB.includes('handleBingEmptySector'), true);
        assert.strictEqual(cntB.includes('resumeBingCruiserFromObstacle'), true);
        const htmlB = fs.readFileSync(path.join(tmpB, 'sidepanel.html'), 'utf8');
        assert.strictEqual(htmlB.includes('xpiderBingObstacleHint'), true);
        assert.strictEqual(htmlB.includes('동일방향 K회 이동'), true, 'BingMaps sidepanel hint must reflect K moves');
        assert.strictEqual(htmlB.includes('남쪽+방향반전 K회 이동'), true, 'BingMaps sidepanel hint must reflect K next-line moves');
        assert.strictEqual(htmlB.includes('10회') || htmlB.includes('30회'), false, 'BingMaps sidepanel must not contain stale 10/30 wording');
      } finally {
        fs.rmSync(tmpB, { recursive: true, force: true });
      }
    }
  });

  await runTest('33. RC61: Zero-SIDECAR_TIMEOUT Async Streaming Updater + Live Progress Polling + SHA-256 Cache Reuse + 18989/18990 Endpoints', async () => {
    const crypto = require('node:crypto');
    const { XpiderAppUpdater } = require('../companion/xpider-app-updater');
    const { PrivacyRelayService } = require('../companion/privacy-relay-service');
    const { EmailTestSidecar } = require('../companion/email-test-sidecar');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc61_async_upd_'));
    const binPayload = Buffer.concat([Buffer.from('MZ_FAKE_XPIDER_INSTALLER_RC61_'), Buffer.alloc(64 * 1024, 0x41)]);
    const binSha256 = crypto.createHash('sha256').update(binPayload).digest('hex');
    const shaManifestText = `${binSha256}  XPIDER_V7.1.0_SETUP_abcdef12.exe\n`;
    const mockReleases = [{
      draft: false,
      prerelease: true,
      tag_name: 'v7.1.0-rc61-abcdef12',
      name: 'XPIDER v7.1.0 RC61',
      published_at: '2026-12-19T22:50:00Z',
      html_url: 'https://github.com/goodkie/v-show/releases/tag/v7.1.0-rc61-abcdef12',
      body: 'RC61 async updater test',
      assets: [
        { name: 'XPIDER_V7.1.0_SETUP_abcdef12.exe', size: binPayload.length, browser_download_url: 'https://github.com/goodkie/v-show/releases/download/v7.1.0-rc61-abcdef12/XPIDER_V7.1.0_SETUP_abcdef12.exe' },
        { name: 'XPIDER_V7.1.0_abcdef12.sha256.txt', size: shaManifestText.length, browser_download_url: 'https://github.com/goodkie/v-show/releases/download/v7.1.0-rc61-abcdef12/XPIDER_V7.1.0_abcdef12.sha256.txt' }
      ]
    }];

    let binFetchCount = 0;
    const makeStreamFetch = (chunkDelayMs = 35, stallAfterChunk = -1) => async (u) => {
      const s = String(u);
      if (s.startsWith('https://api.github.com/repos/goodkie/v-show/releases')) {
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => mockReleases };
      }
      if (s.endsWith('.sha256.txt')) {
        return { ok: true, status: 200, headers: { get: () => 'text/plain' }, text: async () => shaManifestText };
      }
      if (s.endsWith('.exe')) {
        binFetchCount++;
        const chunks = [
          binPayload.subarray(0, 16384),
          binPayload.subarray(16384, 32768),
          binPayload.subarray(32768, 49152),
          binPayload.subarray(49152)
        ];
        let idx = 0;
        return {
          ok: true,
          status: 200,
          headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? String(binPayload.length) : null) },
          body: {
            getReader: () => ({
              read: async () => {
                if (stallAfterChunk >= 0 && idx >= stallAfterChunk) {
                  await new Promise(() => {}); // deliberate stall
                }
                if (idx >= chunks.length) return { done: true, value: undefined };
                await new Promise((r) => setTimeout(r, chunkDelayMs));
                const v = chunks[idx++];
                return { done: false, value: v };
              },
              cancel: async () => {}
            })
          }
        };
      }
      return { ok: false, status: 404, headers: { get: () => null } };
    };

    const httpJson = (port, method, reqPath, tok, bodyObj) => new Promise((resolve, reject) => {
      const payload = bodyObj ? JSON.stringify(bodyObj) : null;
      const headers = {};
      if (tok) headers.Authorization = `Bearer ${tok}`;
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
        let b = '';
        res.on('data', d => { b += d; });
        res.on('end', () => {
          let j = {};
          try { j = JSON.parse(b); } catch (_) {}
          resolve({ status: res.statusCode, json: j });
        });
      });
      req.on('error', reject);
      if (payload) req.end(payload); else req.end();
    });

    try {
      // 1. Unit test: fail-closed confirmInstall=false + async 202 immediate return + live progress + idempotent duplicate click
      let spawnArgsCaptured = null;
      const upd = new XpiderAppUpdater({
        appRoot: path.join(tmpDir, 'App'),
        stateDir: path.join(tmpDir, 'Sidecar'),
        trustedTestMode: true,
        fetchImpl: makeStreamFetch(45),
        spawnImpl: (exe, args) => { spawnArgsCaptured = { exe, args }; return { unref() {} }; }
      });

      const unconf = upd.startInstallJob({ confirmInstall: false });
      assert.strictEqual(unconf.ok, false);
      assert.strictEqual(unconf.statusCode, 400);
      assert.strictEqual(unconf.reason, 'UPDATE_CONFIRMATION_REQUIRED');

      const tStart = Date.now();
      const started = upd.startInstallJob({ confirmInstall: true, tagName: 'v7.1.0-rc61-abcdef12', launchSilent: true });
      assert.strictEqual(started.ok, true);
      assert.strictEqual(started.statusCode, 202);
      assert.strictEqual(started.asyncJob, true);
      assert.strictEqual(started.status, 'INSTALL_JOB_STARTED');
      assert.ok(Date.now() - tStart < 250, 'startInstallJob MUST return 202 immediately without blocking on download!');

      // Wait briefly so download is in-flight, verify duplicate startInstallJob attaches idempotently (202 INSTALL_JOB_IN_PROGRESS)
      await new Promise((r) => setTimeout(r, 40));
      const dup = upd.startInstallJob({ confirmInstall: true, tagName: 'v7.1.0-rc61-abcdef12', launchSilent: true });
      assert.strictEqual(dup.ok, true);
      assert.strictEqual(dup.statusCode, 202);
      assert.strictEqual(dup.status, 'INSTALL_JOB_IN_PROGRESS');

      let sawProgress = false;
      let finalSt = null;
      for (let i = 0; i < 60; i++) {
        const st = upd.getInstallJobStatus();
        if (st.phase === 'DOWNLOADING' && st.downloadedBytes > 0) sawProgress = true;
        if (!st.inProgress && st.phase !== 'IDLE') {
          finalSt = st;
          break;
        }
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.ok(finalSt, 'Async install job must complete cleanly');
      assert.strictEqual(finalSt.ok, true);
      assert.strictEqual(finalSt.phase, 'INSTALLER_LAUNCHED');
      assert.strictEqual(finalSt.verifiedSha256, binSha256);
      assert.strictEqual(finalSt.cachedReuse, false);
      assert.strictEqual(binFetchCount, 1);
      assert.ok(spawnArgsCaptured && spawnArgsCaptured.args.includes('--delay-ms') && spawnArgsCaptured.args.includes('2500'), 'Silent installer must use 2500ms delay so poller reads INSTALLER_LAUNCHED cleanly');
      assert.strictEqual(sawProgress || finalSt.downloadedBytes === binPayload.length, true);

      // 2. SHA-256 Cache Reuse: second install of same tag skips binary network download (binFetchCount stays 1!)
      const reuse = await upd.downloadAndInstallUpdate({ confirmInstall: true, tagName: 'v7.1.0-rc61-abcdef12', dryRun: true });
      assert.strictEqual(reuse.ok, true);
      assert.strictEqual(reuse.cachedReuse, true);
      assert.strictEqual(binFetchCount, 1, 'Verified cached EXE must be reused without re-downloading!');

      // 3. Per-chunk Stall Watchdog test: stalled stream aborts with DOWNLOAD_STALL_TIMEOUT (not hung forever)
      const updStall = new XpiderAppUpdater({
        appRoot: path.join(tmpDir, 'AppStall'),
        stateDir: path.join(tmpDir, 'SidecarStall'),
        trustedTestMode: true,
        fetchImpl: makeStreamFetch(10, 1)
      });
      const stallRes = await updStall.downloadAndInstallUpdate({
        confirmInstall: true,
        tagName: 'v7.1.0-rc61-abcdef12',
        dryRun: true,
        stallTimeoutMs: 250
      });
      assert.strictEqual(stallRes.ok, false);
      assert.strictEqual(stallRes.reason, 'DOWNLOAD_STALL_TIMEOUT');

      // 4. Live PrivacyRelayService (18989) & EmailTestSidecar (18990) async endpoints + auth + background.js preferredTier
      const relayPort = 19968;
      const proxyPort = 19967;
      const scPort = 19969;
      const relayTok = 'rc61_relay_token_0123456789abcdef';
      const scTok = 'rc61_sidecar_token_0123456789abcdef';
      const cfgPath = path.join(tmpDir, 'egress_pool_config.json');
      const tokPath = path.join(tmpDir, '.control_token');
      fs.writeFileSync(cfgPath, JSON.stringify({ schemaVersion: 1, nodes: [] }), 'utf8');
      fs.writeFileSync(tokPath, relayTok, 'utf8');

      const relay = new PrivacyRelayService({
        controlPort: relayPort,
        proxyPort,
        configFile: cfgPath,
        tokenFile: tokPath,
        controlToken: relayTok,
        appRoot: path.join(tmpDir, 'RelayApp'),
        updaterStateDir: path.join(tmpDir, 'RelayState'),
        trustedTestMode: true,
        updaterFetchImpl: makeStreamFetch(20)
      });
      const sidecar = new EmailTestSidecar({
        port: scPort,
        stateDir: path.join(tmpDir, 'SidecarState'),
        appRoot: path.join(tmpDir, 'SidecarApp'),
        trustedTestMode: true,
        token: scTok
      });
      sidecar.appUpdater.fetchImpl = makeStreamFetch(20);

      try {
        await relay.start();
        await sidecar.start();

        // Unauthenticated status -> 401 on BOTH 18989 and 18990
        assert.strictEqual((await httpJson(relayPort, 'GET', '/app/update/install/status', null, null)).status, 401);
        assert.strictEqual((await httpJson(scPort, 'GET', '/app/update/install/status', null, null)).status, 401);

        // Start async job on 18989 -> immediate 202 -> poll status until VERIFIED_DRY_RUN
        const rStart = await httpJson(relayPort, 'POST', '/app/update/install', relayTok, {
          confirmInstall: true,
          tagName: 'v7.1.0-rc61-abcdef12',
          asyncMode: true,
          dryRun: true
        });
        assert.strictEqual(rStart.status, 202);
        assert.strictEqual(rStart.json.asyncJob, true);
        assert.strictEqual(rStart.json.hostService, 'privacy_relay_18989');

        let rFinal = null;
        for (let i = 0; i < 40; i++) {
          const rPol = await httpJson(relayPort, 'GET', '/app/update/install/status', relayTok, null);
          assert.strictEqual(rPol.status, 200);
          if (!rPol.json.inProgress && rPol.json.phase !== 'IDLE') { rFinal = rPol.json; break; }
          await new Promise((r) => setTimeout(r, 30));
        }
        assert.ok(rFinal && rFinal.ok && rFinal.phase === 'VERIFIED_DRY_RUN');

        // Start async job on 18990 -> immediate 202 -> poll status until VERIFIED_DRY_RUN
        const sStart = await httpJson(scPort, 'POST', '/app/update/install', scTok, {
          confirmInstall: true,
          tagName: 'v7.1.0-rc61-abcdef12',
          asyncMode: true,
          dryRun: true
        });
        assert.strictEqual(sStart.status, 202);
        assert.strictEqual(sStart.json.asyncJob, true);
        assert.strictEqual(sStart.json.hostService, 'sidecar_18990');

        let sFinal = null;
        for (let i = 0; i < 40; i++) {
          const sPol = await httpJson(scPort, 'GET', '/app/update/install/status', scTok, null);
          assert.strictEqual(sPol.status, 200);
          if (!sPol.json.inProgress && sPol.json.phase !== 'IDLE') { sFinal = sPol.json; break; }
          await new Promise((r) => setTimeout(r, 30));
        }
        assert.ok(sFinal && sFinal.ok && sFinal.phase === 'VERIFIED_DRY_RUN');

        // Verify background.js callLocalEmailSidecarForUpdater preferredTier routing to 18989!
        const bgSrc = fs.readFileSync(BACKGROUND_PATH, 'utf8');
        const bgMod = { exports: {} };
        const sandbox = {
          module: bgMod,
          exports: bgMod.exports,
          chrome: {
            storage: { local: { get: (_k, cb) => { if (cb) cb({}); return Promise.resolve({}); }, set: (_o, cb) => { if (cb) cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (cb) cb(); return Promise.resolve(); } }, onChanged: { addListener: () => {} } },
            proxy: { settings: { onChange: { addListener: () => {} }, get: (_d, cb) => cb && cb({ levelOfControl: 'controllable_by_this_extension', value: { mode: 'system' } }), set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() } },
            privacy: { network: { webRTCIPHandlingPolicy: { set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() }, networkPredictionEnabled: { set: (_d, cb) => cb && cb(), clear: (_d, cb) => cb && cb() } } },
            runtime: { id: SUITE_IDS.autoform, lastError: null, getManifest: () => ({ version: '7.0.0' }), onMessage: { addListener: () => {} }, onMessageExternal: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} }, sendMessage: (_a, _b, cb) => { if (typeof cb === 'function') cb({}); } },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, query: (_q, cb) => cb && cb([]) },
            windows: { onRemoved: { addListener: () => {} } },
            alarms: { onAlarm: { addListener: () => {} }, create: () => {}, clear: () => {} },
            webRequest: { onAuthRequired: { addListener: () => {} } },
            action: { onClicked: { addListener: () => {} } },
            sidePanel: { setPanelBehavior: () => Promise.resolve() },
            declarativeNetRequest: { updateDynamicRules: () => Promise.resolve(), getDynamicRules: () => Promise.resolve([]) }
          },
          importScripts: () => {},
          fetch: globalThis.fetch,
          AbortController, setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
          console: { log: () => {}, info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
          URL, URLSearchParams, Date, Math, JSON, Object, Array, Set, Map, RegExp, Error, Promise, Number, String, Boolean
        };
        sandbox.self = sandbox;
        sandbox.globalThis = sandbox;
        vm.runInNewContext(bgSrc, sandbox, { filename: 'background.js' });
        const bgExports = bgMod.exports;
        const bgStat = await bgExports.callLocalEmailSidecarForUpdater('GET_APP_UPDATE_INSTALL_STATUS', {
          port: scPort,
          relayControlPort: relayPort,
          relayTokenOverride: relayTok,
          preferredTier: 'privacy_relay_18989',
          timeoutMs: 8000
        });
        assert.strictEqual(bgStat.ok, true);
        assert.strictEqual(bgStat.updaterTier, 'privacy_relay_18989');
        assert.strictEqual(bgStat.data.phase, 'VERIFIED_DRY_RUN');
      } finally {
        await relay.stop().catch(() => {});
        await sidecar.stop().catch(() => {});
      }

      // 5. Static wiring check across all 3 UI surfaces
      const barSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'xpider-suite-version-bar.js'), 'utf8');
      const popupSrc = fs.readFileSync(path.join(__dirname, '..', 'extension', 'popup.js'), 'utf8');
      const studioSrc = fs.readFileSync(path.join(__dirname, '..', 'extension', 'email-studio', 'email-template-studio.js'), 'utf8');
      assert.strictEqual(barSrc.includes('asyncMode: true') && barSrc.includes('XPIDER_COOP_GET_INSTALL_STATUS'), true);
      assert.strictEqual(popupSrc.includes('asyncMode: true') && popupSrc.includes('GET_APP_UPDATE_INSTALL_STATUS'), true);
      assert.strictEqual(studioSrc.includes('asyncMode: true') && studioSrc.includes('GET_APP_UPDATE_INSTALL_STATUS'), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // TEST 34: RC62 Precision Geo-Navigation Engine (GMaps & BingMaps: Web Mercator Step Calibration, Haversine Distance, Real Geo Range Bounds, Teleport/Zoom Guard, Unified Speed Timings & Live Config)
  await runTest('34. RC62 Precision Geo-Navigation Engine (GMaps & BingMaps step calibration, Haversine distance, real range bounds, teleport/zoom guard, speed timings & real E2E patching)', async () => {
    const crypto = require('crypto');
    const geoNav = require(path.join(ROOT, 'scripts', 'xpider-cruiser-geo-nav.js'));
    const patcherMod = require(path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js'));

    // 1. URL coordinate parsing: GMaps @Zz, GMaps @Mm altitude, Bing cp+lvl, Bing mb box
    const gZ = geoNav.parseGeoCoordsFromUrl('https://www.google.com/maps/search/restaurant/@40.7128,-74.0060,13.5z');
    assert.ok(gZ && Math.abs(gZ.lat - 40.7128) < 1e-4 && Math.abs(gZ.lng - (-74.0060)) < 1e-4 && Math.abs(gZ.zoom - 13.5) < 0.01 && gZ.source === 'gmaps_z');

    const gM = geoNav.parseGeoCoordsFromUrl('https://www.google.com/maps/search/restaurant/@40.7128,-74.0060,15000m/data=!3m1!1e3');
    assert.ok(gM && Math.abs(gM.lat - 40.7128) < 1e-4 && Math.abs(gM.lng - (-74.0060)) < 1e-4 && gM.source === 'gmaps_m');
    assert.ok(gM.zoom >= 11.5 && gM.zoom <= 14.5, `Expected realistic globe zoom from 15000m altitude, got ${gM.zoom}`);

    const bCp = geoNav.parseGeoCoordsFromUrl('https://www.bing.com/maps?q=restaurant&cp=41.0342~-74.0285&lvl=14');
    assert.ok(bCp && Math.abs(bCp.lat - 41.0342) < 1e-4 && Math.abs(bCp.lng - (-74.0285)) < 1e-4 && bCp.zoom === 14 && bCp.source === 'bing_cp');

    const bMb = geoNav.parseGeoCoordsFromUrl('https://www.bing.com/maps/search?style=r&q=restaurant&mb=41.038281~-74.033153~41.030124~-74.023926');
    assert.ok(bMb && Math.abs(bMb.lat - 41.0342) < 1e-3 && Math.abs(bMb.lng - (-74.0285)) < 1e-3 && bMb.zoom >= 12 && bMb.source === 'bing_box');

    // 2. Haversine accuracy (NYC -> Newark ~8.5-9.5 Mi, NYC -> London ~3450+ Mi)
    const nyc = { lat: 40.7128, lng: -74.0060, zoom: 13 };
    const newark = { lat: 40.7357, lng: -74.1724, zoom: 13 };
    const london = { lat: 51.5074, lng: -0.1278, zoom: 13 };
    const nycNewarkMi = geoNav.haversineMiles(nyc, newark);
    const nycLondonMi = geoNav.haversineMiles(nyc, london);
    assert.ok(nycNewarkMi > 8.0 && nycNewarkMi < 10.0, `Expected NYC->Newark ~8.8 Mi, got ${nycNewarkMi}`);
    assert.ok(nycLondonMi > 3400 && nycLondonMi < 3550, `Expected NYC->London ~3460 Mi, got ${nycLondonMi}`);

    // 3. Web Mercator step->px calibration (never blind 420px!)
    const planZ13 = geoNav.computeDragPlanForStepMiles({ stepMiles: 3.5, lat: 40.7128, zoom: 13, canvasWidth: 900, canvasHeight: 700, isSouth: false, dirX: 1 });
    assert.strictEqual(planZ13.zoomTooFarOut, false);
    assert.strictEqual(planZ13.subDragCount, 1);
    assert.ok(planZ13.subDragPx >= 320 && planZ13.subDragPx <= 440, `Expected ~390px for 3.5 Mi at z=13, got ${planZ13.subDragPx}`);
    assert.strictEqual(planZ13.dx, -planZ13.subDragPx); // EAST pans pointer LEFT

    const planZ8 = geoNav.computeDragPlanForStepMiles({ stepMiles: 3.5, lat: 40.7128, zoom: 8, canvasWidth: 900, canvasHeight: 700, isSouth: false, dirX: 1 });
    assert.strictEqual(planZ8.zoomTooFarOut, true, 'Zoom 8 must flag zoomTooFarOut instead of blindly dragging 420px (120+ Mi)!');
    assert.ok(planZ8.neededPx < 28 && planZ8.subDragPx <= 28, `Zoom 8 subDragPx must NEVER be 420px, got ${planZ8.subDragPx}`);

    const planMulti = geoNav.computeDragPlanForStepMiles({ stepMiles: 15.0, lat: 40.7128, zoom: 15, canvasWidth: 900, canvasHeight: 700, isSouth: false, dirX: 1 });
    assert.ok(planMulti.subDragCount >= 2 && planMulti.subDragCount <= geoNav.MAX_SUB_DRAGS, `Expected bounded multi-drag for 15 Mi at z=15, got ${planMulti.subDragCount}`);

    // 4. Real Geographic Exploration Range Bounds
    const bounds = geoNav.createGeoBounds(nyc, 25, 3.5);
    assert.ok(bounds && bounds.eastBoundLng > nyc.lng && bounds.southBoundLat < nyc.lat);
    const inBox = geoNav.checkGeoBoundary({ lat: 40.71, lng: -73.85 }, bounds, 1);
    assert.strictEqual(inBox.hitRowBoundary, false);
    assert.strictEqual(inBox.hitSouthComplete, false);
    assert.strictEqual(inBox.outOfHardFence, false);

    const eastEdge = geoNav.checkGeoBoundary({ lat: 40.71, lng: bounds.eastBoundLng + 0.01 }, bounds, 1);
    assert.strictEqual(eastEdge.hitEastEdge, true);
    assert.strictEqual(eastEdge.hitRowBoundary, true);

    const westEdge = geoNav.checkGeoBoundary({ lat: 40.71, lng: bounds.westTurnLng - 0.01 }, bounds, -1);
    assert.strictEqual(westEdge.hitWestEdge, true);
    assert.strictEqual(westEdge.hitRowBoundary, true);

    const southEnd = geoNav.checkGeoBoundary({ lat: bounds.southBoundLat - 0.01, lng: -73.9 }, bounds, 1);
    assert.strictEqual(southEnd.hitSouthComplete, true);

    const continentCheck = geoNav.checkGeoBoundary(london, bounds, 1);
    assert.strictEqual(continentCheck.outOfHardFence, true);

    // 5. Camera Teleport & Auto-Zoom-Out Anomaly Detection
    const anomContinent = geoNav.detectCameraAnomaly({ beforeCoords: nyc, afterCoords: london, bounds, targetZoom: 13, expectedMoveMiles: 3.5 });
    assert.strictEqual(anomContinent.isTeleport, true);
    assert.strictEqual(anomContinent.reason, 'TELEPORT_OUTSIDE_RANGE_FENCE');

    const anomSearchJump = geoNav.detectCameraAnomaly({ beforeCoords: nyc, afterCoords: { lat: 41.35, lng: -74.006, zoom: 13 }, bounds, targetZoom: 13, expectedMoveMiles: 0 });
    assert.strictEqual(anomSearchJump.isTeleport, true);
    assert.strictEqual(anomSearchJump.reason, 'TELEPORT_SUDDEN_CAMERA_JUMP');

    const anomZoomDrop = geoNav.detectCameraAnomaly({ beforeCoords: nyc, afterCoords: { lat: 40.713, lng: -74.005, zoom: 10.0 }, bounds, targetZoom: 13, expectedMoveMiles: 0 });
    assert.strictEqual(anomZoomDrop.isTeleport, false);
    assert.strictEqual(anomZoomDrop.isZoomDrift, true);
    assert.strictEqual(anomZoomDrop.reason, 'AUTO_ZOOM_OUT_DRIFT');

    const anomNormal = geoNav.detectCameraAnomaly({ beforeCoords: nyc, afterCoords: { lat: 40.7128, lng: -73.94, zoom: 13.0 }, bounds, targetZoom: 13, expectedMoveMiles: 3.5 });
    assert.strictEqual(anomNormal.isTeleport, false);
    assert.strictEqual(anomNormal.isZoomDrift, false);

    // 6. Unified Scanning Speed Timings (strictly monotonic faster across 0.1x -> 0.3x -> 1.0x -> 3.0x, NO 2000ms floor!)
    const t01 = geoNav.computeSpeedTimings(0.1);
    const t03 = geoNav.computeSpeedTimings(0.3);
    const t10 = geoNav.computeSpeedTimings(1.0);
    const t30 = geoNav.computeSpeedTimings(3.0);
    for (const k of ['sectorDelayMs', 'emptyDelayMs', 'escapeStepDelayMs', 'postMoveSettleMs', 'bingMoveWaitMs']) {
      assert.ok(t01[k] > t03[k] && t03[k] > t10[k] && t10[k] > t30[k], `Speed field ${k} must strictly decrease from 0.1x to 3.0x: ${t01[k]}, ${t03[k]}, ${t10[k]}, ${t30[k]}`);
    }
    assert.ok(t30.bingMoveWaitMs < 1000 && t10.bingMoveWaitMs < 2000, `Bing move wait must NOT have broken 2000ms floor (1.0x=${t10.bingMoveWaitMs}, 3.0x=${t30.bingMoveWaitMs})`);

    // 7. BingStability live config & speed timing integration
    const bingStabSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'xpider-bingmaps-cruiser-stability.js'), 'utf8');
    const bsSb = {
      console, Date, Number, Math, String, Boolean, Object, Array, URL, URLSearchParams, Promise, setTimeout, clearTimeout,
      XpiderCruiserGeoNav: geoNav,
      window: { location: { href: 'https://www.bing.com/maps?q=restaurant&cp=40.7128~-74.0060&lvl=13' } },
      document: { querySelector: () => null, querySelectorAll: () => [] },
      chrome: { runtime: { lastError: null }, storage: { local: { get: (_k, cb) => cb({}), set: (_o, cb) => cb && cb(), remove: (_k, cb) => cb && cb() } } }
    };
    bsSb.globalThis = bsSb;
    vm.runInNewContext(bingStabSrc, bsSb, { filename: 'xpider-bingmaps-cruiser-stability.js' });
    const bingStab = bsSb.XpiderBingStability;
    const mockBingCruiser = { active: true, rangeMiles: 25, stepSize: 3.5, speedMult: 0.3, totalDistance: 0 };
    bingStab.initBingGeoNavState(mockBingCruiser);
    assert.ok(mockBingCruiser.originCoords && mockBingCruiser.geoBounds, 'Bing geo-nav state must anchor originCoords & geoBounds');
    const waitSlow = bingStab.getBingMoveWaitMs(mockBingCruiser);
    bingStab.applyBingLiveConfig(mockBingCruiser, { range: 100, stepSize: 6.0, speedMult: 3.0 });
    assert.strictEqual(mockBingCruiser.rangeMiles, 100);
    assert.strictEqual(mockBingCruiser.stepSize, 6.0);
    assert.strictEqual(mockBingCruiser.speedMult, 3.0);
    assert.strictEqual(mockBingCruiser.geoBounds.rangeMiles, 100);
    const waitFast = bingStab.getBingMoveWaitMs(mockBingCruiser);
    assert.ok(waitFast < 1000 && waitFast < waitSlow, `Live Bing speed update must drop wait from ${waitSlow}ms to ${waitFast}ms`);

    // Real Haversine accumulation (teleport jump rejected!)
    bsSb.window.location.href = 'https://www.bing.com/maps?q=restaurant&cp=40.7128~-73.9300&lvl=13';
    const goodRec = bingStab.recordBingActualMoveDistance(mockBingCruiser, nyc, false);
    assert.strictEqual(goodRec.teleported, false);
    assert.ok(goodRec.actualMiles > 3.0 && goodRec.actualMiles < 5.0 && Math.abs(mockBingCruiser.totalDistance - goodRec.actualMiles) < 1e-6);
    const prevTotal = mockBingCruiser.totalDistance;
    bsSb.window.location.href = 'https://www.bing.com/maps?q=restaurant&cp=51.5074~-0.1278&lvl=13';
    const bogusRec = bingStab.recordBingActualMoveDistance(mockBingCruiser, nyc, false);
    assert.strictEqual(bogusRec.teleported, true, 'Teleport to London must be detected and rejected!');
    assert.strictEqual(bogusRec.actualMiles, 0, 'Teleport distance must NEVER be added to COVERED totalDistance!');
    assert.strictEqual(mockBingCruiser.totalDistance, prevTotal);

    // 8. Real read-only GMaps v1.1.74 AND BingMaps v1.2.5.1 E2E patching checks (source SHA-256 unchanged!)
    const realGmapsSrc = 'E:\\vivpr\\ai\\XPIDER_GMapsBusinessFinder_Dev_v1.1.61\\candidates\\v1.1.74_gmaps_candidate\\extension';
    const realBingSrc = 'E:\\vivpr\\ai\\XPIDER_BingMapsBusinessFinder_Dev_v1.1.60\\candidates\\v1.2.5.1_audit_delta\\extension';
    const hashFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

    if (fs.existsSync(realGmapsSrc)) {
      const tracked = ['manifest.json', 'sidepanel.js', 'content.js'];
      const before = Object.fromEntries(tracked.map(f => [f, hashFile(path.join(realGmapsSrc, f))]));
      const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc62_gmaps_'));
      try {
        const res = patcherMod.patchStagedSiblingExtension({
          role: 'gmaps',
          sourceExtDir: realGmapsSrc,
          targetExtDir: tmpOut,
          suiteVersion: 'v7.1.0-rc62',
          rcLabel: 'RC62',
          enforceMinVersion: true
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.geoNavInstalled, true);
        assert.strictEqual(fs.existsSync(path.join(tmpOut, 'modules', 'xpider-cruiser-geo-nav.js')), true);
        const mf = JSON.parse(fs.readFileSync(path.join(tmpOut, 'manifest.json'), 'utf8'));
        const csJs = mf.content_scripts[0].js;
        assert.ok(csJs.indexOf('modules/xpider-cruiser-geo-nav.js') >= 0 && csJs.indexOf('modules/xpider-cruiser-geo-nav.js') < csJs.indexOf('content.js'), `GMaps manifest must load geo-nav before content.js: ${JSON.stringify(csJs)}`);
        const spJs = fs.readFileSync(path.join(tmpOut, 'sidepanel.js'), 'utf8');
        assert.strictEqual(spJs.includes('xpider_gmaps_cruiser_cfg_v1'), true);
        assert.strictEqual(spJs.includes('updateCruiserConfig'), true);
        assert.strictEqual(spJs.includes('엕스트리임'), false, 'Typo 엕스트리임 must be fixed to 최고속');
        for (const f of tracked) assert.strictEqual(hashFile(path.join(realGmapsSrc, f)), before[f], `GMaps read-only source mutated: ${f}`);
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    }

    if (fs.existsSync(realBingSrc)) {
      const tracked = ['manifest.json', 'sidepanel.js', 'content.js'];
      const before = Object.fromEntries(tracked.map(f => [f, hashFile(path.join(realBingSrc, f))]));
      const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc62_bing_'));
      try {
        const res = patcherMod.patchStagedSiblingExtension({
          role: 'bingmaps',
          sourceExtDir: realBingSrc,
          targetExtDir: tmpOut,
          suiteVersion: 'v7.1.0-rc62',
          rcLabel: 'RC62',
          enforceMinVersion: true
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.geoNavInstalled, true);
        assert.strictEqual(fs.existsSync(path.join(tmpOut, 'modules', 'xpider-cruiser-geo-nav.js')), true);
        const mf = JSON.parse(fs.readFileSync(path.join(tmpOut, 'manifest.json'), 'utf8'));
        const csJs = mf.content_scripts[0].js;
        assert.ok(csJs.indexOf('modules/xpider-cruiser-geo-nav.js') >= 0 && csJs.indexOf('modules/xpider-cruiser-geo-nav.js') < csJs.indexOf('content.js'), `BingMaps manifest must load geo-nav before content.js: ${JSON.stringify(csJs)}`);
        const spJs = fs.readFileSync(path.join(tmpOut, 'sidepanel.js'), 'utf8');
        assert.strictEqual(spJs.includes('xpider_bing_cruiser_cfg_v1'), true);
        assert.strictEqual(spJs.includes('updateCruiserConfig'), true);
        const cJs = fs.readFileSync(path.join(tmpOut, 'content.js'), 'utf8');
        assert.strictEqual(cJs.includes('RC62_BING_GEONAV_PATCHED'), true);
        assert.strictEqual(cJs.includes('performBingCalibratedDrag'), true);
        assert.strictEqual(cJs.includes('getBingMoveWaitMs'), true);
        assert.strictEqual(cJs.includes('recordBingActualMoveDistance'), true);
        assert.strictEqual(cJs.includes('guardBingPostSearchCamera'), true);
        for (const f of tracked) assert.strictEqual(hashFile(path.join(realBingSrc, f)), before[f], `BingMaps read-only source mutated: ${f}`);
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    }
  });

  // TEST 35: RC63 Drag-Time Map Scale / Zoom Lock (5000피트, 1마일, 2마일 ~ 20마일) across GMaps & BingMaps
  await runTest('35. RC63 Drag-Time Scale/Zoom Lock (5000ft & 1-20mi slider, bidirectional zoom enforcement, anti-oscillation, live update & real GMaps/BingMaps E2E)', async () => {
    const crypto = require('crypto');
    const geoNav = require(path.join(ROOT, 'scripts', 'xpider-cruiser-geo-nav.js'));
    const patcherMod = require(path.join(ROOT, 'scripts', 'patch_sibling_coop_proxy.js'));

    // 1. Scale presets table & clamping (0=5000피트, 1=1마일, 2..20=2마일..20마일)
    assert.strictEqual(geoNav.ZOOM_LOCK_SCALES.length, 21);
    assert.strictEqual(geoNav.getZoomLockScalePreset(0).label, '5000피트');
    assert.strictEqual(geoNav.getZoomLockScalePreset(1).label, '1마일');
    assert.strictEqual(geoNav.getZoomLockScalePreset(2).label, '2마일');
    assert.strictEqual(geoNav.getZoomLockScalePreset(20).label, '20마일');
    assert.strictEqual(geoNav.clampZoomLockIndex(null), 1);
    assert.strictEqual(geoNav.clampZoomLockIndex(undefined), 1);
    assert.strictEqual(geoNav.clampZoomLockIndex(''), 1);
    assert.strictEqual(geoNav.clampZoomLockIndex(0), 0);
    assert.strictEqual(geoNav.clampZoomLockIndex(-5), 0);
    assert.strictEqual(geoNav.clampZoomLockIndex(99), 20);

    // Strictly monotonic decreasing Web Mercator zoom as scale bar grows (5000ft -> 1mi -> ... -> 20mi)
    const zooms = [];
    for (let idx = 0; idx <= 20; idx++) {
      zooms.push(geoNav.scaleIndexToTargetZoom(idx, 40.7128));
    }
    for (let i = 1; i < zooms.length; i++) {
      assert.ok(zooms[i] < zooms[i - 1], `Zoom must decrease monotonically from idx ${i - 1} (${zooms[i - 1]}) to ${i} (${zooms[i]})`);
    }
    assert.ok(zooms[0] >= 12.7 && zooms[0] <= 13.3, `5000피트 target zoom expected ~13.0z, got ${zooms[0]}`);
    assert.ok(zooms[1] >= 12.2 && zooms[1] <= 12.8, `1마일 target zoom expected ~12.5z, got ${zooms[1]}`);
    assert.ok(zooms[5] >= 9.9 && zooms[5] <= 10.6, `5마일 target zoom expected ~10.2z, got ${zooms[5]}`);
    assert.ok(zooms[20] >= 7.9 && zooms[20] <= 8.6, `20마일 target zoom expected ~8.2z, got ${zooms[20]}`);

    // 2. Bidirectional enforceLockedZoomInPlace: (a) 200ft (z=17.5) -> 1mi (Zoom OUT), (b) 5mi (z=10.2) -> 5000ft (Zoom IN), (c) already locked (0 clicks)
    const mkMockMapEnv = (startZoom, platform) => {
      let curZ = startZoom;
      let inClicks = 0, outClicks = 0, wheelEvents = 0;
      const win = {
        location: {
          get href() {
            return platform === 'bing'
              ? `https://www.bing.com/maps?q=restaurant&cp=40.7128~-74.0060&lvl=${curZ.toFixed(2)}`
              : `https://www.google.com/maps/search/restaurant/@40.7128,-74.0060,${curZ.toFixed(2)}z`;
          }
        }
      };
      const mkBtn = (delta) => ({
        disabled: false,
        offsetParent: {},
        click() {
          if (delta > 0) inClicks++; else outClicks++;
          curZ = Math.max(2, Math.min(21, curZ + delta));
        }
      });
      const inBtn = mkBtn(+1.0);
      const outBtn = mkBtn(-1.0);
      const canvas = {
        getBoundingClientRect: () => ({ left: 300, top: 80, width: 800, height: 600 }),
        dispatchEvent: (ev) => {
          wheelEvents++;
          curZ = Math.max(2, Math.min(21, curZ + (ev.deltaY < 0 ? 1.0 : -1.0)));
        }
      };
      return {
        win,
        docWithBtns: {
          querySelector: (sel) => {
            if (/zoom-in|Zoom in|zoomIn|확대/i.test(sel)) return inBtn;
            if (/zoom-out|Zoom out|zoomOut|축소/i.test(sel)) return outBtn;
            return null;
          },
          querySelectorAll: (sel) => (sel === 'canvas' ? [canvas] : [])
        },
        docNoBtns: {
          querySelector: () => null,
          querySelectorAll: (sel) => (sel === 'canvas' ? [canvas] : [])
        },
        stats: () => ({ curZ, inClicks, outClicks, wheelEvents })
      };
    };

    const fastSleep = () => Promise.resolve();
    // 2a. GMaps zoomed WAY IN (200ft, z=17.5) -> locked 1마일 (z≈12.53) => zooms OUT cleanly
    const envOut = mkMockMapEnv(17.5, 'gmaps');
    const resOut = await geoNav.enforceLockedZoomInPlace(envOut.docWithBtns, envOut.win, zooms[1], 'gmaps', fastSleep, () => true);
    assert.strictEqual(resOut.adjusted, true);
    assert.strictEqual(resOut.direction, 'OUT');
    assert.strictEqual(resOut.withinTolerance, true);
    assert.ok(envOut.stats().outClicks >= 4 && envOut.stats().inClicks === 0, `Expected only Zoom Out clicks, got ${JSON.stringify(envOut.stats())}`);

    // 2b. GMaps drifted OUT (5mi, z=10.2) -> locked 5000피트 (z≈12.96) => zooms IN cleanly
    const envIn = mkMockMapEnv(10.2, 'gmaps');
    const resIn = await geoNav.enforceLockedZoomInPlace(envIn.docWithBtns, envIn.win, zooms[0], 'gmaps', fastSleep, () => true);
    assert.strictEqual(resIn.adjusted, true);
    assert.strictEqual(resIn.direction, 'IN');
    assert.strictEqual(resIn.withinTolerance, true);
    assert.ok(envIn.stats().inClicks >= 2 && envIn.stats().outClicks === 0, `Expected only Zoom In clicks, got ${JSON.stringify(envIn.stats())}`);

    // 2c. Already locked -> 0 clicks (anti-oscillation)
    const resNoop = await geoNav.enforceLockedZoomInPlace(envIn.docWithBtns, envIn.win, zooms[0], 'gmaps', fastSleep, () => true);
    assert.strictEqual(resNoop.adjusted, false);
    assert.strictEqual(resNoop.direction, 'NONE');
    assert.strictEqual(resNoop.steps, 0);

    // 2d. BingMaps wheel fallback when zoom buttons absent
    const envBingWheel = mkMockMapEnv(16.5, 'bing');
    const origWheelEvent = globalThis.WheelEvent;
    globalThis.WheelEvent = function (type, init) { this.type = type; Object.assign(this, init || {}); };
    try {
      const resWheel = await geoNav.enforceLockedZoomInPlace(envBingWheel.docNoBtns, envBingWheel.win, zooms[2], 'bing', fastSleep, () => true);
      assert.strictEqual(resWheel.adjusted, true);
      assert.strictEqual(resWheel.direction, 'OUT');
      assert.strictEqual(resWheel.withinTolerance, true);
      assert.ok(envBingWheel.stats().wheelEvents >= 4);
    } finally {
      if (origWheelEvent === undefined) delete globalThis.WheelEvent; else globalThis.WheelEvent = origWheelEvent;
    }

    // 3. Bidirectional detectCameraAnomaly when zoomLockEnabled=true (catches BOTH 200ft zoom-in AND 5mi zoom-out!)
    const nyc = { lat: 40.7128, lng: -74.0060, zoom: zooms[1] };
    const driftInLocked = geoNav.detectCameraAnomaly({ beforeCoords: nyc, afterCoords: { lat: 40.713, lng: -74.005, zoom: 17.5 }, targetZoom: zooms[1], zoomLockEnabled: true });
    assert.strictEqual(driftInLocked.isZoomDrift, true);
    assert.strictEqual(driftInLocked.reason, 'LOCKED_ZOOM_DRIFT');
    const driftOutLocked = geoNav.detectCameraAnomaly({ beforeCoords: nyc, afterCoords: { lat: 40.713, lng: -74.005, zoom: 10.2 }, targetZoom: zooms[1], zoomLockEnabled: true });
    assert.strictEqual(driftOutLocked.isZoomDrift, true);
    assert.strictEqual(driftOutLocked.reason, 'LOCKED_ZOOM_DRIFT');
    const driftInUnlocked = geoNav.detectCameraAnomaly({ beforeCoords: nyc, afterCoords: { lat: 40.713, lng: -74.005, zoom: 17.5 }, targetZoom: zooms[1], zoomLockEnabled: false });
    assert.strictEqual(driftInUnlocked.isZoomDrift, false);

    // 4. BingStability Zoom Lock init, live config update & bidirectional post-search restoration
    const bingStabSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'xpider-bingmaps-cruiser-stability.js'), 'utf8');
    const envBing = mkMockMapEnv(17.5, 'bing');
    const bsSb = {
      console, Date, Number, Math, String, Boolean, Object, Array, URL, URLSearchParams, Promise, setTimeout, clearTimeout,
      XpiderCruiserGeoNav: geoNav,
      window: envBing.win,
      document: envBing.docWithBtns,
      chrome: { runtime: { lastError: null }, storage: { local: { get: (_k, cb) => cb({}), set: (_o, cb) => cb && cb(), remove: (_k, cb) => cb && cb() } } }
    };
    bsSb.globalThis = bsSb;
    vm.runInNewContext(bingStabSrc, bsSb, { filename: 'xpider-bingmaps-cruiser-stability.js' });
    const bingStab = bsSb.XpiderBingStability;
    const mockBing = { active: true, rangeMiles: 25, stepSize: 3.5, speedMult: 1.0, totalDistance: 0, sleep: fastSleep };
    bingStab.initBingGeoNavState(mockBing, { zoomLockEnabled: true, zoomLockScaleIndex: 0 });
    assert.strictEqual(mockBing.zoomLockEnabled, true);
    assert.strictEqual(mockBing.zoomLockScaleIndex, 0);
    assert.ok(Math.abs(mockBing.targetZoom - zooms[0]) < 0.05, `Expected 5000ft locked targetZoom, got ${mockBing.targetZoom}`);
    const bingLockRes = await bingStab.enforceBingZoomLock(mockBing, 'cruise_start');
    assert.strictEqual(bingLockRes.adjusted, true);
    assert.strictEqual(bingLockRes.direction, 'OUT');
    assert.strictEqual(bingLockRes.withinTolerance, true);

    // Live slider switch to 5마일 (index=5) -> recalculates targetZoom immediately
    bingStab.applyBingLiveConfig(mockBing, { zoomLockEnabled: true, zoomLockScaleIndex: 5 });
    assert.strictEqual(mockBing.zoomLockScaleIndex, 5);
    assert.ok(Math.abs(mockBing.targetZoom - zooms[5]) < 0.05);
    const bingPost = await bingStab.guardBingPostSearchCamera(mockBing, { lat: 40.7128, lng: -74.0060, zoom: zooms[5] });
    assert.strictEqual(bingPost.zoomRestored, true);

    // 5. Real read-only GMaps v1.1.74 AND BingMaps v1.2.5.1 E2E patching (zoomLockInstalled === true + zero source mutation)
    const realGmapsSrc = 'E:\\vivpr\\ai\\XPIDER_GMapsBusinessFinder_Dev_v1.1.61\\candidates\\v1.1.74_gmaps_candidate\\extension';
    const realBingSrc = 'E:\\vivpr\\ai\\XPIDER_BingMapsBusinessFinder_Dev_v1.1.60\\candidates\\v1.2.5.1_audit_delta\\extension';
    const hashFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

    if (fs.existsSync(realGmapsSrc)) {
      const tracked = ['sidepanel.html', 'sidepanel.js', 'content.js'];
      const before = Object.fromEntries(tracked.map(f => [f, hashFile(path.join(realGmapsSrc, f))]));
      const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc63_gmaps_'));
      try {
        const res = patcherMod.patchStagedSiblingExtension({ role: 'gmaps', sourceExtDir: realGmapsSrc, targetExtDir: tmpOut, suiteVersion: 'v7.1.0-rc63', rcLabel: 'RC63', enforceMinVersion: true });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.zoomLockInstalled, true);
        const spHtml = fs.readFileSync(path.join(tmpOut, 'sidepanel.html'), 'utf8');
        assert.strictEqual(spHtml.includes('id="cruiserZoomLockToggle"') && spHtml.includes('id="cruiserZoomLockScale"') && spHtml.includes('5000피트') && spHtml.includes('20마일'), true);
        const spJs = fs.readFileSync(path.join(tmpOut, 'sidepanel.js'), 'utf8');
        assert.strictEqual(spJs.includes('RC63_GMAPS_ZOOM_LOCK_UI_PATCHED') && spJs.includes('zoomLockScaleIndex'), true);
        const cJs = fs.readFileSync(path.join(tmpOut, 'content.js'), 'utf8');
        assert.strictEqual(cJs.includes('zoomLockEnabled: req.zoomLockEnabled') && cJs.includes('zoomLockScaleIndex: req.zoomLockScaleIndex'), true);
        for (const f of tracked) assert.strictEqual(hashFile(path.join(realGmapsSrc, f)), before[f], `GMaps read-only source mutated: ${f}`);
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    }

    if (fs.existsSync(realBingSrc)) {
      const tracked = ['sidepanel.html', 'sidepanel.js', 'content.js'];
      const before = Object.fromEntries(tracked.map(f => [f, hashFile(path.join(realBingSrc, f))]));
      const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc63_bing_'));
      try {
        const res = patcherMod.patchStagedSiblingExtension({ role: 'bingmaps', sourceExtDir: realBingSrc, targetExtDir: tmpOut, suiteVersion: 'v7.1.0-rc63', rcLabel: 'RC63', enforceMinVersion: true });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.zoomLockInstalled, true);
        const spHtml = fs.readFileSync(path.join(tmpOut, 'sidepanel.html'), 'utf8');
        assert.strictEqual(spHtml.includes('id="cruiserZoomLockToggle"') && spHtml.includes('id="cruiserZoomLockScale"') && spHtml.includes('5000피트') && spHtml.includes('20마일'), true);
        const spJs = fs.readFileSync(path.join(tmpOut, 'sidepanel.js'), 'utf8');
        assert.strictEqual(spJs.includes('RC63_BING_ZOOM_LOCK_UI_PATCHED') && spJs.includes('zoomLockScaleIndex'), true);
        const cJs = fs.readFileSync(path.join(tmpOut, 'content.js'), 'utf8');
        assert.strictEqual(cJs.includes('enforceBingZoomLock') && cJs.includes('zoomLockScaleIndex'), true);
        for (const f of tracked) assert.strictEqual(hashFile(path.join(realBingSrc, f)), before[f], `BingMaps read-only source mutated: ${f}`);
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    }
  });

  const passed = results.filter(r => r.pass).length;
  const failed = results.length - passed;
  console.log(`\nALL-5 SUITE HYBRID PROXY VERIFICATION: ${passed}/${results.length} PASS`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
