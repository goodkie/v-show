#!/usr/bin/env node
/**
 * RC26 Regression Suite — Proxy Connect / Disconnect (GMaps v1.1.73 mechanism)
 * + Side-Panel Semi-Auto / Manual Operator Assistance (Zero In-Page Webpage Obstruction)
 *
 * Strictly zero-dependency pure Node.js, offline / synthetic (0 external requests, 0 live sends, 0 emails).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'extension');

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error('  ', err && err.stack ? err.stack : err);
  }
}

function createFakeEl(tagName, attrs = {}) {
  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    id: attrs.id || '',
    name: attrs.name || '',
    type: attrs.type || '',
    value: attrs.value !== undefined ? attrs.value : '',
    required: Boolean(attrs.required),
    disabled: false,
    style: {},
    dataset: {},
    children: [],
    _attrs: { ...attrs },
    _text: attrs.textContent || '',
    _html: '',
    _listeners: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); },
    get innerText() { return this._text; },
    set innerText(v) { this._text = String(v ?? ''); },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v ?? ''); },
    setAttribute(k, v) { this._attrs[k] = String(v); if (k === 'id') this.id = String(v); },
    getAttribute(k) { return this._attrs[k] !== undefined ? this._attrs[k] : null; },
    hasAttribute(k) { return this._attrs[k] !== undefined; },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const i = this.parentNode.children.indexOf(this);
        if (i !== -1) this.parentNode.children.splice(i, 1);
      }
    },
    addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
    dispatchEvent() { return true; },
    querySelectorAll(sel) {
      if (sel.includes('input') || sel.includes('textarea') || sel.includes('select')) {
        return this.children.filter((c) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(c.tagName));
      }
      return [];
    },
    querySelector() { return null; },
    getClientRects() { return [{ width: 100, height: 24 }]; },
    scrollIntoView() {},
    offsetWidth: 100,
    offsetHeight: 24
  };
  return el;
}

function createFakeDom(url, mode = 'SEMI_AUTO') {
  const byId = new Map();
  const body = createFakeEl('BODY');
  const form = createFakeEl('FORM', { id: 'contact-form' });
  const fName = createFakeEl('INPUT', { id: 'f-name', name: 'name', type: 'text', value: 'Jane Doe', required: true });
  const fEmail = createFakeEl('INPUT', { id: 'f-email', name: 'email', type: 'email', value: 'jane@example.com', required: true });
  const fMsg = createFakeEl('TEXTAREA', { id: 'f-msg', name: 'message', value: '', required: true });
  form.appendChild(fName);
  form.appendChild(fEmail);
  form.appendChild(fMsg);
  body.appendChild(form);
  for (const el of [form, fName, fEmail, fMsg]) byId.set(el.id, el);

  const origAppend = body.appendChild.bind(body);
  body.appendChild = (child) => {
    origAppend(child);
    if (child && child.id) byId.set(child.id, child);
    return child;
  };

  const doc = {
    body,
    documentElement: body,
    location: new URL(url),
    getElementById(id) {
      const el = byId.get(id) || null;
      if (el && el.id === 'xpider-v7-manual-hold-panel' && !body.children.includes(el)) return null;
      return el;
    },
    createElement(tag) { return createFakeEl(tag); },
    querySelector(sel) {
      if (sel.includes('form')) return form;
      return null;
    },
    querySelectorAll() { return []; },
    contains(el) { return el === form || body.children.includes(el); }
  };

  const sentMessages = [];
  const runtimeListeners = [];
  const win = {
    location: new URL(url),
    document: doc,
    navigator: { userAgent: 'MockChrome/130' },
    __xpider_campaign_mode: mode,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() { return { display: 'block', visibility: 'visible', opacity: '1' }; },
    Event: function Event(type) { this.type = type; }
  };

  const prevGlobals = {
    window: global.window,
    document: global.document,
    navigator: global.navigator,
    Event: global.Event,
    chrome: global.chrome,
    getComputedStyle: global.getComputedStyle
  };

  global.window = win;
  global.document = doc;
  global.navigator = win.navigator;
  global.Event = win.Event;
  global.getComputedStyle = win.getComputedStyle;
  global.chrome = {
    runtime: {
      id: 'ldlijlaccfeelfdhgnjbibniocefckjj',
      lastError: null,
      sendMessage: (msg, cb) => {
        sentMessages.push(msg);
        if (typeof cb === 'function') cb({ success: true });
        return Promise.resolve({ success: true });
      },
      onMessage: {
        addListener: (fn) => runtimeListeners.push(fn),
        removeListener: (fn) => {
          const i = runtimeListeners.indexOf(fn);
          if (i !== -1) runtimeListeners.splice(i, 1);
        }
      }
    },
    storage: {
      local: {
        get: (keys, cb) => { const o = {}; if (cb) cb(o); return Promise.resolve(o); },
        set: (obj, cb) => { if (cb) cb(); return Promise.resolve(); }
      }
    }
  };
  win.chrome = global.chrome;

  delete require.cache[require.resolve('../extension/modules/challenge-gate.js')];
  delete require.cache[require.resolve('../extension/content-script.js')];
  const cs = require('../extension/content-script.js');

  return {
    window: win,
    document: doc,
    form,
    fName,
    fEmail,
    fMsg,
    sentMessages,
    cs,
    restoreGlobals() {
      for (const [k, v] of Object.entries(prevGlobals)) {
        if (v === undefined) delete global[k];
        else global[k] = v;
      }
    }
  };
}

function createBackgroundHarness() {
  const storageData = {};
  let currentProxyValue = {
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: 'http', host: '127.0.0.1', port: 18988 },
      bypassList: ['<-loopback>', '127.0.0.1:18989', '127.0.0.1:18990']
    }
  };
  let proxyLevelOfControl = 'controlled_by_this_extension';
  const proxySetCalls = [];
  let pauseCalledCount = 0;
  let toggleCalls = [];
  let toggleBehavior = async (enabled) => ({
    success: true,
    residentialProxySelected: enabled,
    residentialDisabledByOwner: !enabled,
    credentialsPreserved: true,
    verification: { verified: enabled, status: enabled ? 'EGRESS_VERIFIED' : 'OFF_BY_OWNER' }
  });
  let ensureBypassPorts = [];
  let restoreCalls = [];

  const mockPg = {
    config: {
      enabled: true,
      failClosed: true,
      transportMode: 'PRIVACY_RELAY',
      residentialProxyEnabled: true,
      useResidentialProxy: true,
      keepPrivacyRelayEnforcedBetweenCampaigns: true,
      relayHost: '127.0.0.1',
      relayProxyPort: 18988,
      relayControlPort: 18989,
      emailSidecarPort: 18990
    },
    isGateReady: true,
    isGateActive: true,
    failureReason: null,
    lastEgressMonitor: { activeRoute: { route: 'DECODO', status: 'VERIFIED' } },
    async init() {},
    async saveConfig(cfg) {
      this.config = { ...this.config, ...cfg };
      storageData.xpider_privacy_config = { ...this.config };
      return this.config;
    },
    async ensureRelayActive() { return { active: true }; },
    async toggleResidentialProxy(enabled, opts) {
      toggleCalls.push({ enabled, opts });
      return toggleBehavior(enabled, opts);
    },
    async applyManagedProxy(mode, host, port) {
      const resolvedBypass = [
        '<-loopback>',
        '127.0.0.1:18989', 'localhost:18989', '[::1]:18989',
        '127.0.0.1:18990', 'localhost:18990', '[::1]:18990',
        '127.0.0.1:8088', 'localhost:8088', '[::1]:8088'
      ];
      currentProxyValue = {
        mode: 'fixed_servers',
        rules: {
          singleProxy: { scheme: 'http', host, port },
          bypassList: resolvedBypass
        }
      };
      proxySetCalls.push(currentProxyValue);
      return { success: true, verified: true, bypassList: resolvedBypass };
    },
    async ensureLoopbackPortBypass(port) {
      ensureBypassPorts.push(port);
      return { patched: false, reason: 'ALREADY_BYPASSED' };
    },
    async restoreOriginalSettings(opts) {
      restoreCalls.push(opts || {});
      this.isGateReady = false;
      this.isGateActive = false;
    },
    async checkLiveEgressIp() {
      return {
        activeRoute: { route: 'DECODO', status: 'VERIFIED', egressIpMasked: '203.0.*.*' },
        browserExit: { status: 'BROWSER_VERIFIED', observedIpMasked: '203.0.*.*' },
        residentialProxySelected: Boolean(this.config.residentialProxyEnabled)
      };
    },
    async runPreflight() {
      this.isGateReady = this.config.enabled !== false;
      return { ready: this.isGateReady, mode: this.config.transportMode, failClosed: this.config.failClosed };
    },
    isPrivacyGateReady() {
      return Boolean(this.isGateReady);
    }
  };

  const bgSrc = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  const startIdx = bgSrc.indexOf("case 'TOGGLE_RESIDENTIAL_PROXY':");
  const endIdx = bgSrc.indexOf("case 'GET_DECODO_USAGE':", startIdx);
  assert(startIdx > 0 && endIdx > startIdx, 'Could not locate proxy switch block in background.js');
  const proxyCasesSnippet = bgSrc.slice(startIdx, endIdx);

  const wrappedCode = `
    (function(request, sendResponse) {
      switch (request.action) {
        ${proxyCasesSnippet}
        default:
          sendResponse({ success: false, error: 'UNHANDLED' });
          return false;
      }
    })
  `;

  const campaignState = { isActive: false, runScopedDirectPrivacy: false };
  const sandbox = {
    console, Promise, Number, Boolean, String, Array, Object, Date, setTimeout, clearTimeout,
    campaignState,
    PrivacyGateway: { getInstance: () => mockPg },
    pauseCampaignOrchestrator: async () => {
      pauseCalledCount++;
      campaignState.isActive = false;
      return { paused: true };
    },
    logBg: () => {},
    chrome: {
      runtime: { lastError: null, sendMessage: () => Promise.resolve() },
      storage: {
        local: {
          get: async (keys) => {
            if (Array.isArray(keys)) {
              const out = {};
              for (const k of keys) out[k] = storageData[k];
              return out;
            }
            return { ...storageData };
          },
          set: async (obj) => { Object.assign(storageData, obj); },
          remove: async (keys) => { for (const k of (Array.isArray(keys) ? keys : [keys])) delete storageData[k]; }
        }
      },
      proxy: {
        settings: {
          set: (details, cb) => {
            currentProxyValue = details.value;
            proxySetCalls.push(details.value);
            if (cb) cb();
          },
          clear: (_details, cb) => {
            if (proxyLevelOfControl === 'controlled_by_this_extension') {
              currentProxyValue = { mode: 'direct' };
              proxyLevelOfControl = 'controllable_by_this_extension';
            }
            if (cb) cb();
          },
          get: (_opts, cb) => {
            if (cb) cb({ value: currentProxyValue, levelOfControl: proxyLevelOfControl });
          }
        }
      }
    }
  };

  const dispatchFn = vm.runInNewContext(wrappedCode, sandbox);
  const sendMessage = (req) => new Promise((resolve) => dispatchFn(req, resolve));

  return {
    sendMessage,
    mockPg,
    storageData,
    campaignState,
    toggleCalls,
    ensureBypassPorts,
    restoreCalls,
    getPauseCount: () => pauseCalledCount,
    getProxyValue: () => currentProxyValue,
    setLevelOfControl: (lvl) => { proxyLevelOfControl = lvl; },
    setToggleBehavior: (fn) => { toggleBehavior = fn; }
  };
}

(async () => {
  await runTest('1. popup.html has top-docked single Side-Panel Semi-Auto card + Proxy Connect/Disconnect buttons', () => {
    const popupHtml = fs.readFileSync(path.join(EXT_DIR, 'popup.html'), 'utf8');
    const popupJs = fs.readFileSync(path.join(EXT_DIR, 'popup.js'), 'utf8');
    const bgJs = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');

    const assistMatches = popupHtml.match(/id="side-panel-assistance-card"/g) || [];
    assert.strictEqual(assistMatches.length, 1, 'popup.html must have exactly ONE #side-panel-assistance-card');
    const assistIdx = popupHtml.indexOf('id="side-panel-assistance-card"');
    const tabsIdx = popupHtml.indexOf('id="main-tabs"');
    assert(assistIdx > 0 && tabsIdx > assistIdx, '#side-panel-assistance-card must appear BEFORE #main-tabs');

    for (const id of [
      'sp-assist-mode-badge', 'sp-assist-host-label', 'sp-assist-stage-badge',
      'sp-assist-validation-banner', 'sp-assist-reason', 'sp-assist-field-summary',
      'sp-assist-url', 'sp-assist-focus-tab-btn', 'sp-assist-autofill-btn',
      'sp-assist-confirm-btn', 'sp-assist-retry-btn', 'sp-assist-unknown-btn',
      'sp-assist-skip-btn', 'sp-assist-stop-btn',
      'proxy-connection-control-bar', 'proxy-connection-state-pill',
      'proxy-connect-btn', 'proxy-disconnect-btn', 'proxy-quick-feedback',
      'privacy-block-action-connect-proxy', 'privacy-block-action-disconnect-proxy'
    ]) {
      assert(popupHtml.includes(`id="${id}"`), `popup.html missing #${id}`);
    }

    assert(popupJs.includes("action: 'CONNECT_RESIDENTIAL_PROXY'"));
    assert(popupJs.includes("action: 'DISCONNECT_RESIDENTIAL_PROXY'"));
    assert(popupJs.includes("action: 'GET_PROXY_CONTROL_STATE'"));
    assert(popupJs.includes("action: 'FOCUS_HOLD_TAB'"));
    assert(popupJs.includes("action: 'RESOLVE_SIDE_PANEL_MANUAL_ACTION'"));
    assert(popupJs.includes("request.action === 'MANUAL_HOLD_STATE_UPDATED'"));

    for (const action of [
      "case 'CONNECT_RESIDENTIAL_PROXY':",
      "case 'DISCONNECT_RESIDENTIAL_PROXY':",
      "case 'SET_RUN_SCOPED_DIRECT_PRIVACY':",
      "case 'GET_PROXY_CONTROL_STATE':",
      "case 'MANUAL_HOLD_STATE_UPDATE':",
      "case 'GET_ACTIVE_MANUAL_HOLD_STATE':",
      "case 'FOCUS_HOLD_TAB':",
      "case 'RESOLVE_SIDE_PANEL_MANUAL_ACTION':"
    ]) {
      assert(bgJs.includes(action), `background.js missing ${action}`);
    }
  });

  await runTest('2. DISCONNECT_RESIDENTIAL_PROXY pauses campaign, disables companion, sets DIRECT & releases Chrome proxy via clear()', async () => {
    const h = createBackgroundHarness();
    h.campaignState.isActive = true;

    const res = await h.sendMessage({ action: 'DISCONNECT_RESIDENTIAL_PROXY' });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.disconnected, true);
    assert.strictEqual(res.pausedActiveCampaign, true);
    assert.strictEqual(h.getPauseCount(), 1);
    assert.strictEqual(res.companionDisabled, true);
    assert.strictEqual(h.toggleCalls[0].enabled, false);
    assert.strictEqual(h.toggleCalls[0].opts.verifyNow, false);

    assert.strictEqual(h.mockPg.config.enabled, false);
    assert.strictEqual(h.mockPg.config.failClosed, false);
    assert.strictEqual(h.mockPg.config.transportMode, 'DIRECT');
    assert.strictEqual(h.mockPg.config.keepPrivacyRelayEnforcedBetweenCampaigns, false);
    assert.strictEqual(h.restoreCalls.length, 1);
    assert.strictEqual(h.restoreCalls[0].forceDirect, true);

    assert.strictEqual(h.getProxyValue().mode, 'direct');
    assert.strictEqual(res.proxyMode, 'direct');
    assert.strictEqual(res.levelOfControl, 'controllable_by_this_extension');
    assert.strictEqual(res.controlledByOtherExtension, false);
    assert.strictEqual(res.browserIsDirect, true);

    assert.strictEqual(h.storageData.xpider_strict_privacy, false);
    assert.strictEqual(h.storageData.xpider_proxy_disconnected_by_owner, true);
    assert.strictEqual(h.storageData.xpider_run_scoped_direct_privacy, true);
    assert.strictEqual(h.storageData.xpiderResidentialProxyEnabled, false);
    assert.strictEqual(h.storageData.xpiderResidentialDisabledByOwner, true);

    const st = await h.sendMessage({ action: 'GET_PROXY_CONTROL_STATE' });
    assert.strictEqual(st.success, true);
    assert.strictEqual(st.connected, false);
    assert.strictEqual(st.disconnectedByOwner, true);
    assert.strictEqual(st.proxyMode, 'direct');
  });

  await runTest('3. DISCONNECT_RESIDENTIAL_PROXY detects controlled_by_other_extensions', async () => {
    const h = createBackgroundHarness();
    h.setLevelOfControl('controlled_by_other_extensions');

    const res = await h.sendMessage({ action: 'DISCONNECT_RESIDENTIAL_PROXY' });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.controlledByOtherExtension, true);
  });

  await runTest('4. CONNECT_RESIDENTIAL_PROXY restores PRIVACY_RELAY, enforces 127.0.0.1:18988 & preserves 18990 Sidecar bypass', async () => {
    const h = createBackgroundHarness();
    await h.sendMessage({ action: 'DISCONNECT_RESIDENTIAL_PROXY' });
    assert.strictEqual(h.mockPg.config.transportMode, 'DIRECT');

    const res = await h.sendMessage({ action: 'CONNECT_RESIDENTIAL_PROXY', enabled: true, verifyNow: true });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.connected, true);
    assert.strictEqual(res.residentialProxySelected, true);

    assert.strictEqual(h.mockPg.config.enabled, true);
    assert.strictEqual(h.mockPg.config.failClosed, true);
    assert.strictEqual(h.mockPg.config.transportMode, 'PRIVACY_RELAY');
    assert.strictEqual(h.mockPg.config.keepPrivacyRelayEnforcedBetweenCampaigns, true);

    const pv = h.getProxyValue();
    assert.strictEqual(pv.mode, 'fixed_servers');
    assert.strictEqual(pv.rules.singleProxy.host, '127.0.0.1');
    assert.strictEqual(pv.rules.singleProxy.port, 18988);
    const lbIdx = pv.rules.bypassList.indexOf('<-loopback>');
    const scIdx = pv.rules.bypassList.indexOf('127.0.0.1:18990');
    assert(lbIdx === 0 && scIdx > lbIdx, '127.0.0.1:18990 bypass MUST come after <-loopback>');
    assert(h.ensureBypassPorts.includes(18990), 'ensureLoopbackPortBypass(18990) must be invoked');

    assert.strictEqual(h.storageData.xpider_strict_privacy, true);
    assert.strictEqual(h.storageData.xpider_proxy_disconnected_by_owner, false);
    assert.strictEqual(h.storageData.xpider_run_scoped_direct_privacy, false);

    const st = await h.sendMessage({ action: 'GET_PROXY_CONTROL_STATE' });
    assert.strictEqual(st.connected, true);
    assert.strictEqual(st.disconnectedByOwner, false);
  });

  await runTest('5. CONNECT_RESIDENTIAL_PROXY handles FORBIDDEN_ORIGIN (403) fallback just like GMaps v1.1.73', async () => {
    const h = createBackgroundHarness();
    await h.sendMessage({ action: 'DISCONNECT_RESIDENTIAL_PROXY' });
    h.setToggleBehavior(async () => ({ success: false, reason: 'FORBIDDEN_ORIGIN_403' }));

    const res = await h.sendMessage({ action: 'CONNECT_RESIDENTIAL_PROXY', enabled: true, verifyNow: true });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.reconnectedDirectToRelay, true);
    assert.strictEqual(h.getProxyValue().mode, 'fixed_servers');
    assert.strictEqual(h.getProxyValue().rules.singleProxy.port, 18988);
  });

  await runTest('6. SEMI_AUTO validation hold NEVER covers page DOM and emits complete Side-Panel metadata + live retry updates', async () => {
    const ctx = createFakeDom('http://127.0.0.1:8088/empower-contact.html', 'SEMI_AUTO');
    try {
      const snap = new Map([[ctx.fName, 'Jane Doe'], [ctx.fEmail, 'jane@example.com']]);
      const chal = { detected: false, verified: true, type: 'none' };

      const holdPromise = ctx.cs.handleV7ManualModeHold(ctx.form, {}, snap, chal, {
        mode: 'SEMI_AUTO',
        validationFailed: true,
        validationReason: 'SUBMISSION_SUBMIT_VALIDATION_BLOCKED',
        unresolvedFields: ['message']
      });
      await new Promise((r) => setTimeout(r, 20));

      assert.strictEqual(
        ctx.document.getElementById('xpider-v7-manual-hold-panel'),
        null,
        'Target page must NEVER have blocking #xpider-v7-manual-hold-panel modal by default'
      );

      const holdMsg = ctx.sentMessages.find((m) => m.action === 'MANUAL_MODE_HOLD');
      assert(holdMsg, 'Must send MANUAL_MODE_HOLD');
      assert.strictEqual(holdMsg.uiTarget, 'SIDE_PANEL');
      assert.strictEqual(holdMsg.holdMode, 'SEMI_AUTO');
      assert.strictEqual(holdMsg.hostLabel, '127.0.0.1');
      assert.strictEqual(holdMsg.validationFailed, true);
      assert.strictEqual(holdMsg.validationReason, 'SUBMISSION_SUBMIT_VALIDATION_BLOCKED');
      assert.strictEqual(holdMsg.challengeStatus, 'NONE');
      assert.strictEqual(holdMsg.retryCount, 0);
      assert.strictEqual(holdMsg.maxRetries, 3);
      assert.strictEqual(holdMsg.fieldCount, 2);

      // Trigger RETRY_EDIT -> restores cleared field & emits MANUAL_HOLD_STATE_UPDATE
      ctx.fEmail.value = '';
      const retryRes = ctx.window.__xpiderTriggerManualAction('RETRY_EDIT');
      assert.strictEqual(retryRes.retryCount, 1);
      assert.strictEqual(retryRes.maxRetries, 3);
      assert.strictEqual(ctx.fEmail.value, 'jane@example.com');
      const updateMsg = ctx.sentMessages.find((m) => m.action === 'MANUAL_HOLD_STATE_UPDATE');
      assert(updateMsg && updateMsg.retryCount === 1, 'RETRY_EDIT must emit MANUAL_HOLD_STATE_UPDATE');

      // Confirm verified receipt after page shows positive confirmation text
      ctx.document.body.textContent = 'Thank you! Your message has been submitted successfully.';
      ctx.window.__xpiderTriggerManualAction('REGISTERED_CONTINUE');
      const outcome = await holdPromise;
      assert.strictEqual(outcome.success, true);
      assert.strictEqual(outcome.status, 'SUCCESS');
    } finally {
      ctx.restoreGlobals();
    }
  });

  await runTest('7. Side-Panel renderSidePanelAssistanceCard renders SEMI_AUTO hold even before currentCampaignMode hydrates from AUTO', () => {
    const popupJs = fs.readFileSync(path.join(EXT_DIR, 'popup.js'), 'utf8');
    const startFn = popupJs.indexOf('function _escapeAssistHtml(');
    const endFn = popupJs.indexOf('function bindSidePanelAssistanceControls()', startFn);
    assert(startFn > 0 && endFn > startFn, 'Could not extract Side Panel assistance renderer');
    const rendererCode = popupJs.slice(startFn, endFn);

    const ids = [
      'side-panel-assistance-card', 'sp-assist-mode-badge', 'sp-assist-host-label',
      'sp-assist-stage-badge', 'sp-assist-validation-banner', 'sp-assist-reason',
      'sp-assist-field-summary', 'sp-assist-url', 'sp-assist-confirm-btn',
      'sp-assist-retry-btn', 'sp-assist-unknown-btn', 'sp-assist-skip-btn'
    ];
    const map = new Map(ids.map((id) => [id, createFakeEl('DIV', { id })]));
    map.get('side-panel-assistance-card').style.display = 'none';

    let hudCalls = [];
    const sandbox = {
      document: { getElementById: (id) => map.get(id) || null },
      URL, Number, Boolean, String,
      currentCampaignMode: 'AUTO',
      updatePersistentModeHud: (...args) => hudCalls.push(args)
    };
    vm.runInNewContext(rendererCode, sandbox);

    sandbox.renderSidePanelAssistanceCard({
      active: true,
      stage: 'MANUAL_HOLD',
      campaignMode: 'SEMI_AUTO',
      hostLabel: 'example-martial-arts.test',
      url: 'https://example-martial-arts.test/contact',
      fieldCount: 6,
      challengeStatus: 'NONE',
      validationFailed: true,
      validationReason: 'SUBMISSION_SUBMIT_VALIDATION_BLOCKED',
      unresolvedFields: ['message'],
      retryCount: 1,
      maxRetries: 3
    });

    const card = map.get('side-panel-assistance-card');
    assert.strictEqual(card.style.display, 'block');
    assert.strictEqual(sandbox.currentCampaignMode, 'SEMI_AUTO');
    assert(map.get('sp-assist-mode-badge').textContent.includes('SEMI-AUTO — OPERATOR ASSISTANCE'));
    assert.strictEqual(map.get('sp-assist-host-label').textContent, 'example-martial-arts.test');
    assert(map.get('sp-assist-reason').textContent.includes('SUBMISSION_SUBMIT_VALIDATION_BLOCKED'));
    assert(map.get('sp-assist-field-summary').innerHTML.includes('6 fields prepared (attention needed)'));
    assert.strictEqual(map.get('sp-assist-retry-btn').textContent, '🔄 Recheck / Retry (1/3)');
    assert.strictEqual(map.get('sp-assist-unknown-btn').style.display, 'block');
    assert.strictEqual(hudCalls.length, 1);

    // Clearing hold hides card cleanly
    sandbox.renderSidePanelAssistanceCard(null);
    assert.strictEqual(card.style.display, 'none');
  });

  await runTest('8. Korean HTML manual has ZERO <script> tags and documents RC26 Proxy Connect/Disconnect + Side-Panel Semi-Auto', () => {
    const htmlDoc = fs.readFileSync(path.join(ROOT, 'docs', 'XPIDER_V7.1.0_설치방법_및_총사용법_가이드.html'), 'utf8');
    const mdDoc = fs.readFileSync(path.join(ROOT, 'docs', 'XPIDER_V7.1.0_설치방법_및_총사용법_가이드.md'), 'utf8');
    assert(!/<script\b/i.test(htmlDoc), 'HTML manual must contain 0 <script> tags');
    assert(htmlDoc.includes('프록시 연결') && htmlDoc.includes('프록시 끊기'), 'HTML manual must document Proxy Connect/Disconnect');
    assert(htmlDoc.includes('사이드 패널 최상단'), 'HTML manual must document top-docked Side Panel Semi-Auto card');
    assert(mdDoc.includes('프록시 연결') && mdDoc.includes('프록시 끊기'), 'MD manual must document Proxy Connect/Disconnect');
    assert(mdDoc.includes('사이드 패널 최상단'), 'MD manual must document top-docked Side Panel Semi-Auto card');
  });

  console.log(`\n=== RC26 PROXY & SIDE-PANEL SEMI-AUTO SUMMARY: ${passed} passed, ${failed} failed ===`);
  process.exit(failed > 0 ? 1 : 0);
})();
