// ─── XPIDER EXCLUSIVE SECURE LOCK (Background SW) ──────────────────────────
let isHostVerified = false;
let isExtensionLocked = false;
let hostVerificationError = null;

function _activateDeterministicSecureLock(reason) {
  isHostVerified = false;
  isExtensionLocked = true;
  hostVerificationError = reason || 'INVALID_OR_MISSING_SECURITY_TOKEN';
  console.error('[SECURITY] XPIDER SECURE LOCK ACTIVE (fail-closed, non-crashing):', hostVerificationError);
}

const hostVerificationPromise = (async function _initSecureLock() {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
      const tokenUrl = chrome.runtime.getURL('security-token.json');
      const response = await fetch(tokenUrl);
      if (!response || !response.ok) {
        _activateDeterministicSecureLock('SECURITY_TOKEN_HTTP_' + (response ? response.status : 'ERROR'));
        return false;
      }
      const data = await response.json();
      if (data && data.token === 'XPIDER_SECURE_SESSION_v4_17_5') {
        isHostVerified = true;
        isExtensionLocked = false;
        hostVerificationError = null;
        console.log('[SECURITY] XPIDER Host Verified via Internal Extension Token.');
        return true;
      }
      _activateDeterministicSecureLock('SECURITY_TOKEN_MISMATCH');
      return false;
    }
    _activateDeterministicSecureLock('CHROME_RUNTIME_UNAVAILABLE');
    return false;
  } catch (err) {
    _activateDeterministicSecureLock('SECURITY_TOKEN_LOAD_FAILED');
    return false;
  }
})();

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && message.action === 'xpider-check-security-status') {
      hostVerificationPromise
        .then((verified) => {
          sendResponse({ verified: Boolean(verified), locked: Boolean(isExtensionLocked), reason: hostVerificationError });
        })
        .catch(() => {
          sendResponse({ verified: false, locked: true, reason: 'SECURITY_VERIFICATION_ERROR' });
        });
      return true;
    }
  });
}
// ─── END XPIDER EXCLUSIVE SECURE LOCK ──────────────────────────────────────

// background.js - Bing Maps Business Finder: Stage 2 Contact-First Discovery Engine
try {
  importScripts('business_filters.js', 'captcha_solver.js');
} catch (e) {
  console.error("Worker import failed:", e);
}
try {
  importScripts('modules/privacy-gateway.js');
} catch (e) {
  console.error("PrivacyGateway import failed:", e);
}

// ─── PRIVACY GATEWAY: Proxy Auth Handler (MV3 asyncBlocking, Bounded Retries) ───
const proxyAuthAttempts = new Map();
let isProxyAuthHandlerRegistered = false;
if (typeof chrome !== 'undefined' && chrome.webRequest && chrome.webRequest.onAuthRequired) {
  try {
    chrome.webRequest.onAuthRequired.addListener(
      (details, asyncCallback) => {
        if (!details || !details.isProxy) {
          if (typeof asyncCallback === 'function') asyncCallback({});
          return {};
        }

        const reqKey = details.requestId || `${details.challenger?.host}:${details.challenger?.port}:${details.url || ''}`;
        const now = Date.now();
        const attemptEntry = proxyAuthAttempts.get(reqKey) || { count: 0, timestamp: now };
        attemptEntry.count += 1;
        attemptEntry.timestamp = now;
        proxyAuthAttempts.set(reqKey, attemptEntry);

        if (proxyAuthAttempts.size > 200) {
          for (const [k, v] of proxyAuthAttempts.entries()) {
            if (now - v.timestamp > 60000) proxyAuthAttempts.delete(k);
          }
        }

        if (attemptEntry.count > 2) {
          console.warn(`[PRIVACY_GATE] [PROXY_AUTH_REJECTED] Bounded retry limit reached (attempts=${attemptEntry.count}) for ${reqKey}, canceling request fail-closed.`);
          if (typeof asyncCallback === 'function') { asyncCallback({ cancel: true }); return; }
          return { cancel: true };
        }

        try {
          const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
          if (!pg) {
            console.warn('[PRIVACY_GATE] [PROXY_AUTH_REJECTED] PrivacyGateway instance unavailable, canceling request.');
            if (typeof asyncCallback === 'function') { asyncCallback({ cancel: true }); return; }
            return { cancel: true };
          }
          const creds = pg.getProxyAuthCredentials(details.challenger);
          if (creds && creds.username && creds.password) {
            const auth = { authCredentials: { username: creds.username, password: creds.password } };
            if (typeof asyncCallback === 'function') { asyncCallback(auth); return; }
            return auth;
          } else {
            console.warn('[PRIVACY_GATE] [PROXY_AUTH_REJECTED] No matching scoped proxy credentials, canceling request.');
            if (typeof asyncCallback === 'function') { asyncCallback({ cancel: true }); return; }
            return { cancel: true };
          }
        } catch (err) {
          console.warn('[PRIVACY_GATE] [PROXY_AUTH_REJECTED] Proxy onAuthRequired error:', err);
          if (typeof asyncCallback === 'function') { asyncCallback({ cancel: true }); return; }
          return { cancel: true };
        }
      },
      { urls: ["<all_urls>"] },
      ["asyncBlocking"]
    );
    isProxyAuthHandlerRegistered = true;
    console.log('[PRIVACY_GATE] Proxy onAuthRequired asyncBlocking listener registered with bounded retries.');
  } catch (e) {
    isProxyAuthHandlerRegistered = false;
    console.warn('[PRIVACY_GATE] Failed to register onAuthRequired listener:', e);
  }
}
if (typeof self !== 'undefined') self.isProxyAuthHandlerRegistered = isProxyAuthHandlerRegistered;
if (typeof globalThis !== 'undefined') globalThis.isProxyAuthHandlerRegistered = isProxyAuthHandlerRegistered;

let scrapedData = [];
let isFindingEmails = false;
let isCancelled = false;
let isSolvedCaptcha = false;
let isScrapingActive = false;
let runScopedDirectPrivacy = false;
let relayWatchdogInterval = null;

function getPrivacyGateway() {
  return (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
}

async function assertPhysicalGateReady(context = 'GENERAL') {
  const pg = getPrivacyGateway();
  if (!pg || !pg.config || !pg.config.physicalGateEnabled) return { ready: true };
  try {
    const res = await pg.queryPhysicalGateStatus();
    if (!res || !res.success || !res.status) {
      sendLog(`[PHYSICAL_GATE_BLOCK] context=${context} reason=PHYSICAL_GATE_UNAVAILABLE`);
      return { ready: false, reason: 'PHYSICAL_GATE_UNAVAILABLE' };
    }
    const gate = res.status;
    if (!gate.enabled) return { ready: true };
    if (!gate.ready) {
      const reasons = Array.isArray(gate.reasons) ? gate.reasons.join(', ') : 'GATE_NOT_READY';
      sendLog(`[PHYSICAL_GATE_BLOCK] context=${context} reason=PHYSICAL_GATE_FAIL_CLOSED (${reasons})`);
      return { ready: false, reason: 'PHYSICAL_GATE_FAIL_CLOSED', reasons: gate.reasons };
    }
    return { ready: true, physicalGate: gate };
  } catch (err) {
    sendLog(`[PHYSICAL_GATE_BLOCK] context=${context} reason=PHYSICAL_GATE_EXCEPTION (${err.message})`);
    return { ready: false, reason: 'PHYSICAL_GATE_EXCEPTION', error: err.message };
  }
}

async function assertPrivacyTransportReady(context = 'GENERAL') {
  const physCheck = await assertPhysicalGateReady(context);
  if (physCheck && !physCheck.ready) return physCheck;

  if (runScopedDirectPrivacy) {
    return { ready: true, mode: 'DIRECT', override: true };
  }

  const pg = getPrivacyGateway();
  if (!pg) return { ready: true };
  await pg.init();

  if (!pg.config.enabled) {
    if (pg.config.failClosed) {
      const blkReason = 'PRIVACY_GATEWAY_DISABLED_WHILE_FAIL_CLOSED';
      sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
      return { ready: false, reason: blkReason };
    }
    return { ready: true };
  }

  if (pg.config.transportMode === 'DIRECT') {
    if (pg.config.failClosed) {
      const blkReason = 'DIRECT_MODE_BLOCKED_WHILE_FAIL_CLOSED';
      sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
      return { ready: false, reason: blkReason };
    }
    return { ready: true, mode: 'DIRECT' };
  }

  if (typeof pg.verifyAuthoritativeEgressEnforcement === 'function') {
    const liveCheck = await pg.verifyAuthoritativeEgressEnforcement(context);
    if (!liveCheck.ready) {
      const blkReason = liveCheck.reason || pg.failureReason || 'PRIVACY_GATE_NOT_READY';
      sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
      return { ready: false, reason: blkReason };
    }
    return { ready: true, mode: liveCheck.mode };
  }

  if (!pg.isPrivacyGateReady()) {
    const blkReason = pg.failureReason || 'PRIVACY_GATE_NOT_READY';
    sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
    return { ready: false, reason: blkReason };
  }

  const egressCheck = await pg.checkEgressContinuity();
  if (egressCheck && !egressCheck.pass) {
    const blkReason = egressCheck.reason || 'PRIVACY_CONTINUITY_FAILED';
    sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
    return { ready: false, reason: blkReason };
  }

  return { ready: true };
}

function broadcastPrivacyBlocked(reason, context) {
  chrome.runtime.sendMessage({
    action: 'PRIVACY_GATEWAY_BLOCKED',
    reason: reason || 'PRIVACY_GATE_NOT_READY',
    context: context || 'GENERAL',
    timestamp: Date.now()
  }).catch(() => {});
}

function startPrivacyRelayWatchdog() {
  if (relayWatchdogInterval) return;
  const runProbe = async () => {
    try {
      if (!isScrapingActive && !isFindingEmails) {
        stopPrivacyRelayWatchdog();
        return;
      }
      if (runScopedDirectPrivacy) return;
      const pg = getPrivacyGateway();
      if (!pg || !pg.config || !pg.config.enabled || !pg.config.failClosed) return;
      if (pg.config.transportMode !== 'PRIVACY_RELAY') return;
      const res = await pg.probeRelayLifecycle(true);
      if (!res || !res.ok || res.lifecycleState !== 'READY') {
        const blkReason = `WATCHDOG_RELAY_DEGRADED: ${(res && (res.reason || res.lifecycleState)) || 'OFFLINE'}`;
        sendLog(`[PRIVACY_WATCHDOG] ${blkReason} — Halting active tasks fail-closed.`);
        if (isFindingEmails) {
          isCancelled = true;
          isFindingEmails = false;
          chrome.runtime.sendMessage({ action: 'emailCheckStatus', finished: true, blocked: true, reason: blkReason }).catch(() => {});
        }
        if (isScrapingActive) {
          isScrapingActive = false;
          chrome.storage.local.set({ scrapingActive: false });
        }
        broadcastPrivacyBlocked(blkReason, 'WATCHDOG');
        stopPrivacyRelayWatchdog();
      }
    } catch (e) {
      console.warn('[PRIVACY_WATCHDOG] Probe error:', e);
    }
  };
  relayWatchdogInterval = setInterval(runProbe, 4000);
}

function stopPrivacyRelayWatchdog() {
  if (relayWatchdogInterval) {
    clearInterval(relayWatchdogInterval);
    relayWatchdogInterval = null;
  }
}

// Initialize PrivacyGateway & persisted state on SW startup
(async () => {
  try {
    const pg = getPrivacyGateway();
    if (pg) await pg.init();
    const st = await chrome.storage.local.get(['xpider_run_scoped_direct_privacy', 'scrapingActive']);
    runScopedDirectPrivacy = Boolean(st.xpider_run_scoped_direct_privacy);
    isScrapingActive = Boolean(st.scrapingActive);
  } catch (e) {
    console.warn('[PRIVACY_GATE] SW startup init warning:', e);
  }
})();

// Initialize
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.storage.local.get(['scrapedData'], (result) => {
  if (result.scrapedData) scrapedData = result.scrapedData;
});

async function handlePrivacyMessage(request, sendResponse) {
  const pg = getPrivacyGateway();
  switch (request.action) {
    case 'RUN_PRIVACY_PREFLIGHT': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        const preflight = await pg.runPreflight(request.options || {});
        sendResponse({ success: true, preflight });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'GET_PRIVACY_GATEWAY_STATE': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        if (request.reconcile && (!pg.lastPreflightResult || !pg.isPrivacyGateReady())) {
          try { await pg.runPreflight({ autoStart: false }); } catch (_) {}
        }
        sendResponse({
          success: true,
          state: {
            isGateReady: pg.isPrivacyGateReady(),
            mode: pg.config ? pg.config.transportMode : 'PRIVACY_RELAY',
            enabled: pg.config ? Boolean(pg.config.enabled) : true,
            failClosed: pg.config ? Boolean(pg.config.failClosed) : true,
            runScopedDirectPrivacy,
            failureReason: pg.failureReason || (pg.lastPreflightResult ? pg.lastPreflightResult.failureReason : null),
            isGateActive: Boolean(pg.isGateActive),
            lastPreflight: pg.lastPreflightResult,
            egressMonitor: pg.lastEgressMonitor || null,
            extensionId: chrome.runtime ? chrome.runtime.id : null
          }
        });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'CHECK_LIVE_EGRESS_IP': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        const egressMonitor = await pg.checkLiveEgressIp(Boolean(request.force));
        sendResponse({ success: true, egressMonitor });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'GET_PRIVACY_CONFIG': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        if (request.reconcile && (!pg.lastPreflightResult || !pg.isPrivacyGateReady())) {
          try { await pg.runPreflight({ autoStart: false }); } catch (_) {}
        }
        sendResponse({
          success: true,
          config: pg.config,
          isGateReady: pg.isPrivacyGateReady(),
          lastPreflight: pg.lastPreflightResult,
          runScopedDirectPrivacy,
          extensionId: chrome.runtime ? chrome.runtime.id : null
        });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'SET_PRIVACY_CONFIG': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        const cfg = await pg.saveConfig(request.config || {});
        sendResponse({ success: true, config: cfg });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'SET_RUN_SCOPED_DIRECT_PRIVACY': {
      runScopedDirectPrivacy = Boolean(request.enabled);
      if (runScopedDirectPrivacy) {
        await chrome.storage.local.set({ xpider_run_scoped_direct_privacy: true }).catch(() => {});
      } else {
        await chrome.storage.local.remove(['xpider_run_scoped_direct_privacy']).catch(() => {});
      }
      sendResponse({ success: true, runScopedDirectPrivacy });
      return true;
    }

    case 'TOGGLE_RESIDENTIAL_PROXY': {
      let pausedActiveRun = false;
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();

        // Pause active Stage 2 scan before switching egress routes (no mid-flight leak)
        if (isFindingEmails) {
          isCancelled = true;
          isFindingEmails = false;
          pausedActiveRun = true;
          sendLog('[PRIVACY_GATE] Stage 2 paused safely before Residential Proxy route switch.');
          chrome.runtime.sendMessage({ action: 'emailCheckStatus', finished: true }).catch(() => {});
        }

        const targetEnabled = Boolean(request.enabled);
        const toggleRes = await pg.toggleResidentialProxy(targetEnabled, {
          verifyNow: request.verifyNow !== false
        });
        if (!toggleRes || !toggleRes.success) {
          return sendResponse({
            success: false,
            pausedActiveCampaign: pausedActiveRun,
            rolledBack: Boolean(toggleRes && toggleRes.rolledBack),
            error: (toggleRes && (toggleRes.reason || toggleRes.error)) || 'RESIDENTIAL_TOGGLE_FAILED',
            status: (toggleRes && toggleRes.status) || null
          });
        }

        try {
          await chrome.storage.local.set({
            xpiderResidentialProxyEnabled: Boolean(toggleRes.residentialProxySelected),
            xpiderResidentialDisabledByOwner: Boolean(toggleRes.residentialDisabledByOwner)
          });
        } catch (_) {}

        const egressMonitor = await pg.checkLiveEgressIp(true).catch(() => null);
        const preflight = await pg.runPreflight().catch(() => null);
        sendResponse({
          success: true,
          pausedActiveCampaign: pausedActiveRun,
          residentialProxySelected: Boolean(toggleRes.residentialProxySelected),
          residentialDisabledByOwner: Boolean(toggleRes.residentialDisabledByOwner),
          credentialsPreserved: Boolean(toggleRes.credentialsPreserved),
          verification: toggleRes.verification || null,
          status: toggleRes.status || null,
          egressMonitor,
          preflight
        });
      } catch (e) {
        sendResponse({ success: false, pausedActiveCampaign: pausedActiveRun, error: e.message });
      }
      return true;
    }

    case 'GET_DECODO_USAGE': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        const res = await pg.getDecodoUsage({ refresh: Boolean(request.refresh), fetch: Boolean(request.fetch) });
        sendResponse(res || { success: false, error: 'EMPTY_RESPONSE' });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'SAVE_DECODO_API_KEY': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        const res = await pg.saveDecodoApiKey(request.apiKey);
        sendResponse(res || { success: false, error: 'SAVE_FAILED' });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'DELETE_DECODO_API_KEY': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        const res = await pg.deleteDecodoApiKey();
        sendResponse(res || { success: false, error: 'DELETE_FAILED' });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'RESTORE_PRIVACY_SETTINGS': {
      try {
        if (pg) await pg.restoreOriginalSettings();
        sendResponse({ success: true });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'VERIFY_SYSTEM_VPN': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        await pg.saveConfig({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: true });
        const preflight = await pg.runPreflight({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: true });
        if (!preflight || preflight.ready !== true) {
          await pg.saveConfig({ systemVpnConfirmed: false });
          pg.config.systemVpnConfirmed = false;
          if (typeof pg.clearLiveReadiness === 'function') pg.clearLiveReadiness('SYSTEM_VPN_PREFLIGHT_FAILED');
          else pg.isGateReady = false;
          return sendResponse({
            success: false,
            preflight,
            error: (preflight && preflight.failureReason) || 'PREFLIGHT_VERIFICATION_FAILED'
          });
        }
        sendResponse({ success: true, preflight });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'REVOKE_SYSTEM_VPN': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        await pg.saveConfig({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: false });
        await pg.invalidateVpnConfirmation('OWNER_REVOKED');
        const preflight = await pg.runPreflight({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: false });
        sendResponse({ success: true, preflight });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'CHECK_EGRESS_CONTINUITY': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const continuity = await pg.checkEgressContinuity();
        sendResponse({ success: true, continuity });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'ROTATE_PRIVACY_RELAY': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.rotateRelayEgress(request.reason || 'MANUAL');
        sendResponse({ success: true, result: res });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'SELECT_PRIVACY_RELAY_EGRESS': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.selectRelayEgress(request.egressId);
        sendResponse({ success: true, result: res });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'SET_PRIVACY_RELAY_MODE': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.setRelayMode(request.rotationMode);
        sendResponse({ success: true, result: res });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'QUERY_PRIVACY_RELAY_STATUS': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable', failureReason: 'GATEWAY_UNAVAILABLE' });
        await pg.init();
        const res = await pg.queryRelayStatus();
        sendResponse({
          success: res.success,
          result: res,
          error: res.reason,
          failureReason: res.failureReason || res.reason
        });
      } catch (e) {
        sendResponse({ success: false, error: e.message, failureReason: 'EXCEPTION' });
      }
      return true;
    }

    case 'QUERY_PRIVACY_RELAY_DIAGNOSTICS': {
      const report = {
        extensionId: chrome.runtime ? chrome.runtime.id : null,
        nativeHost: null,
        port18989Health: null,
        hasTokenInMemory: Boolean(pg && pg.ephemeralRelayToken),
        statusAuth: null,
        tokenDesync: false,
        failureReason: null
      };
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendNativeMessage) {
        try {
          report.nativeHost = await new Promise((resolve) => {
            chrome.runtime.sendNativeMessage('com.xpider.privacy_relay', { action: 'DIAGNOSTICS' }, (res) => {
              if (chrome.runtime.lastError) {
                return resolve({ success: false, error: chrome.runtime.lastError.message });
              }
              resolve(res || { success: false, error: 'EMPTY_RESPONSE' });
            });
          });
        } catch (err) {
          report.nativeHost = { success: false, error: err.message };
        }
      }
      try {
        const healthResp = await fetch('http://127.0.0.1:18989/health', { cache: 'no-store' });
        if (healthResp.ok) {
          report.port18989Health = { ok: true, status: healthResp.status, data: await healthResp.json() };
        } else {
          report.port18989Health = { ok: false, status: healthResp.status };
        }
      } catch (e) {
        report.port18989Health = { ok: false, error: e.message };
      }

      const tokenToProbe = (pg && pg.ephemeralRelayToken) || (report.nativeHost && report.nativeHost.controlToken);
      if (tokenToProbe) {
        try {
          const statusResp = await fetch('http://127.0.0.1:18989/status', {
            cache: 'no-store',
            headers: { 'Authorization': `Bearer ${tokenToProbe}` }
          });
          report.statusAuth = { ok: statusResp.ok, status: statusResp.status };
          if (statusResp.status === 401) {
            report.tokenDesync = true;
            report.failureReason = 'TOKEN_DESYNC_401';
          }
        } catch (err) {
          report.statusAuth = { ok: false, error: err.message };
        }
      } else if (report.nativeHost && report.nativeHost.error && report.nativeHost.error.includes('forbidden')) {
        report.failureReason = 'NATIVE_HOST_ORIGIN_FORBIDDEN';
      } else if (report.port18989Health && report.port18989Health.ok) {
        report.failureReason = 'AUTH_TOKEN_MISSING';
      }
      sendResponse({ success: true, report });
      return true;
    }

    case 'START_PRIVACY_RELAY_NATIVE': {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendNativeMessage) {
        try {
          chrome.runtime.sendNativeMessage('com.xpider.privacy_relay', { action: 'START' }, (response) => {
            if (chrome.runtime.lastError) {
              const errMsg = chrome.runtime.lastError.message || 'NATIVE_HOST_NOT_REGISTERED';
              const reason = errMsg.toLowerCase().includes('forbidden') ? 'NATIVE_HOST_ORIGIN_FORBIDDEN' : 'NATIVE_HOST_NOT_REGISTERED';
              return sendResponse({ success: false, error: errMsg, failureReason: reason });
            }
            if (!response) {
              return sendResponse({ success: false, error: 'NO_RESPONSE_FROM_NATIVE_HOST', failureReason: 'NATIVE_HOST_EMPTY_RESPONSE' });
            }
            if (response.controlToken && pg) {
              pg.ephemeralRelayToken = response.controlToken;
              pg.config.relayControlToken = '';
            }
            if (response.success === false || response.isRunningNow === false) {
              return sendResponse({
                success: false,
                error: response.failureReason || (response.result && response.result.error) || 'START_FAILED',
                failureReason: response.failureReason || 'START_FAILED',
                response
              });
            }
            sendResponse({ success: true, response });
          });
          return true;
        } catch (err) {
          sendResponse({ success: false, error: err.message, failureReason: 'NATIVE_EXCEPTION' });
          return true;
        }
      }
      sendResponse({ success: false, error: 'NATIVE_MESSAGING_UNSUPPORTED', failureReason: 'NATIVE_MESSAGING_UNSUPPORTED' });
      return true;
    }

    case 'ENSURE_ENFORCED_PRIVACY_FOR_START': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        await pg.init();
        if (runScopedDirectPrivacy) {
          return sendResponse({ success: true, result: { ready: true, mode: 'DIRECT', override: true } });
        }
        const res = await pg.ensureEnforcedPrivacyForStart(request.options || {});
        sendResponse({ success: true, result: res });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'GET_PRIVACY_RELAY_TOKEN_NATIVE': {
      if (pg) {
        const token = await pg.fetchRelayControlToken();
        sendResponse({ success: !!token, hasToken: !!token });
      } else {
        sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
      }
      return true;
    }

    case 'GET_PRIVACY_RELAY_NODES': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.getRelayEgressNodes();
        sendResponse({ success: true, result: res });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'ADD_PRIVACY_RELAY_NODE': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.addRelayEgressNode(request.nodeData);
        sendResponse({ success: true, result: res });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'REMOVE_PRIVACY_RELAY_NODE': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.removeRelayEgressNode(request.nodeId);
        sendResponse({ success: true, result: res });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'GET_CHROME_PROXY_STATUS': {
      try {
        if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.get) {
          const details = await new Promise((resolve) => chrome.proxy.settings.get({}, (d) => resolve(d || null)));
          sendResponse({ success: true, details });
        } else {
          sendResponse({ success: false, error: 'PROXY_API_UNAVAILABLE' });
        }
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
      return true;
    }

    case 'CHECK_PRIVACY_TRANSPORT_READY':
    case 'ASSERT_PRIVACY_TRANSPORT_READY': {
      try {
        const res = await assertPrivacyTransportReady(request.context || 'SIDEPANEL_CHECK');
        sendResponse({ success: true, ...res });
      } catch (e) {
        sendResponse({ success: false, ready: false, reason: e.message });
      }
      return true;
    }

    case 'QUERY_PHYSICAL_GATE': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.queryPhysicalGateStatus();
        sendResponse({ success: true, result: res });
      } catch (e) { sendResponse({ success: false, error: e.message }); }
      return true;
    }

    case 'SET_PHYSICAL_GATE_ENABLED': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.setPhysicalGateEnabled(request.enabled);
        sendResponse({ success: true, result: res });
      } catch (e) { sendResponse({ success: false, error: e.message }); }
      return true;
    }

    case 'VERIFY_PHYSICAL_GATE': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.verifyPhysicalGate();
        sendResponse({ success: true, result: res });
      } catch (e) { sendResponse({ success: false, error: e.message }); }
      return true;
    }

    case 'PAIR_PHYSICAL_ROUTER': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.pairRouter(request.data || {});
        sendResponse({ success: true, result: res });
      } catch (e) { sendResponse({ success: false, error: e.message }); }
      return true;
    }

    case 'GENERATE_PHYSICAL_ROUTER_KEY': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.generatePhysicalRouterKey(request.algorithm || 'ed25519');
        sendResponse({ success: true, result: res });
      } catch (e) { sendResponse({ success: false, error: e.message }); }
      return true;
    }

    case 'GET_PHYSICAL_ROUTER_PUBLIC_KEY': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.getPhysicalRouterPublicKey();
        sendResponse({ success: true, result: res });
      } catch (e) { sendResponse({ success: false, error: e.message }); }
      return true;
    }

    case 'ENROLL_PHYSICAL_EGRESS': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.enrollPhysicalEgress(request.data || {});
        sendResponse({ success: true, result: res });
      } catch (e) { sendResponse({ success: false, error: e.message }); }
      return true;
    }

    case 'RESET_PHYSICAL_EGRESS_TRUST': {
      try {
        if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        const res = await pg.resetPhysicalEgressTrust();
        sendResponse({ success: true, result: res });
      } catch (e) { sendResponse({ success: false, error: e.message }); }
      return true;
    }

    case 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR': {
      try {
        const extId = (request.extensionId && /^[a-p]{32}$/.test(request.extensionId))
          ? request.extensionId
          : ((typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || 'pklbchfpmnlhiboaalfccngnlginjcfb');

        const psScript = [
          `$ErrorActionPreference = 'Stop'`,
          `$origin = 'chrome-extension://${extId}/'`,
          `Write-Host '============================================================' -ForegroundColor Cyan`,
          `Write-Host ' XPIDER Bing Maps Business Finder - Privacy Relay Origin Setup' -ForegroundColor Cyan`,
          `Write-Host " Extension ID: ${extId}" -ForegroundColor Cyan`,
          `Write-Host '============================================================' -ForegroundColor Cyan`,
          `$regPaths = @(`,
          `  'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
          `  'HKCU:\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
          `  'HKCU:\\Software\\Chromium\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
          `  'HKCU:\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
          `  'HKCU:\\Software\\Vivaldi\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
          `  'HKCU:\\Software\\Naver\\Naver Whale\\NativeMessagingHosts\\com.xpider.privacy_relay'`,
          `)`,
          `$manifestPaths = New-Object System.Collections.Generic.HashSet[string]`,
          `foreach ($rp in $regPaths) {`,
          `  if (Test-Path $rp) {`,
          `    $val = (Get-ItemProperty -Path $rp -ErrorAction SilentlyContinue).'(default)'`,
          `    if ($val -and (Test-Path $val)) { [void]$manifestPaths.Add($val) }`,
          `  }`,
          `}`,
          `$defaultManifest = Join-Path $env:LOCALAPPDATA 'XPIDER\\Sidecar\\native_host\\com.xpider.privacy_relay.json'`,
          `if (Test-Path $defaultManifest) { [void]$manifestPaths.Add($defaultManifest) }`,
          `if ($manifestPaths.Count -eq 0) {`,
          `  Write-Host '[ERROR] com.xpider.privacy_relay.json not found. Install/start XPIDER Companion first.' -ForegroundColor Red`,
          `  exit 1`,
          `}`,
          `$primary = $null`,
          `foreach ($mp in $manifestPaths) {`,
          `  if (-not $primary) { $primary = $mp }`,
          `  $json = Get-Content -Path $mp -Raw | ConvertFrom-Json`,
          `  $origins = @()`,
          `  if ($json.allowed_origins) { $origins = @($json.allowed_origins) }`,
          `  if ($origins -contains $origin) {`,
          `    Write-Host "[OK] Already registered in: $mp" -ForegroundColor Green`,
          `  } else {`,
          `    $origins += $origin`,
          `    $json.allowed_origins = $origins`,
          `    [System.IO.File]::WriteAllText($mp, ($json | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))`,
          `    Write-Host "[ADDED] Registered $origin into: $mp" -ForegroundColor Green`,
          `  }`,
          `}`,
          `foreach ($rp in $regPaths) {`,
          `  if (!(Test-Path $rp)) { New-Item -Path $rp -Force | Out-Null }`,
          `  Set-ItemProperty -Path $rp -Name '(default)' -Value $primary`,
          `}`,
          `Write-Host '[DONE] Registered across Chrome / Edge / Chromium / Brave / Vivaldi / Whale.' -ForegroundColor Green`,
          `Write-Host 'Now click [상태 확인] in Bing Maps Business Finder.' -ForegroundColor Cyan`
        ].join('\r\n');

        let utf16Bin = '';
        for (let i = 0; i < psScript.length; i++) {
          const c = psScript.charCodeAt(i);
          utf16Bin += String.fromCharCode(c & 0xff, (c >> 8) & 0xff);
        }
        const encodedPs = btoa(utf16Bin);
        const oneLinePsCmd = `powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encodedPs}`;
        const batContent = [
          '@echo off',
          'title XPIDER Bing Maps Privacy Relay Origin Setup',
          oneLinePsCmd,
          'echo.',
          'pause'
        ].join('\r\n') + '\r\n';

        if (request.mode === 'copy_only') {
          return sendResponse({ success: true, extensionId: extId, oneLinePsCmd, batContent });
        }

        const filename = 'XPIDER_BingMaps_Register_Privacy_Relay.bat';
        _pendingRegistrarDownloadTs = Date.now();
        sendResponse({
          success: true,
          filename,
          extensionId: extId,
          batContent,
          oneLinePsCmd
        });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
      return true;
    }

    default:
      return false;
  }
}

// ─── Enforce exact .bat filename & auto-show in Explorer on completion ────────
let _pendingRegistrarDownloadTs = 0;
let _activeRegistrarDownloadId = null;
if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    const recentTrigger = (Date.now() - _pendingRegistrarDownloadTs) < 15000;
    const isExtBlob = downloadItem.url && downloadItem.url.startsWith('blob:chrome-extension://');
    const isNamedRegistrar =
      (downloadItem.url && downloadItem.url.includes('XPIDER_BingMaps_Register_Privacy_Relay')) ||
      (downloadItem.filename && downloadItem.filename.includes('XPIDER_BingMaps_Register_Privacy_Relay'));
    if (isNamedRegistrar || (recentTrigger && isExtBlob)) {
      _activeRegistrarDownloadId = downloadItem.id;
      _pendingRegistrarDownloadTs = 0;
      suggest({ filename: 'XPIDER_BingMaps_Register_Privacy_Relay.bat', conflictAction: 'overwrite' });
    }
  });
}
if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener((delta) => {
    if (delta && delta.id === _activeRegistrarDownloadId && delta.state && delta.state.current === 'complete') {
      const doneId = _activeRegistrarDownloadId;
      _activeRegistrarDownloadId = null;
      try { if (chrome.downloads.show) chrome.downloads.show(doneId); } catch (_) {}
    }
  });
}

// ─── WebNavigation Proxy Error Fail-Closed Guard ─────────────────────────────
if (typeof chrome !== 'undefined' && chrome.webNavigation && chrome.webNavigation.onErrorOccurred) {
  chrome.webNavigation.onErrorOccurred.addListener((details) => {
    if (details && details.frameId === 0 && (isScrapingActive || isFindingEmails) && !runScopedDirectPrivacy) {
      const errStr = String(details.error || '');
      if (errStr.includes('ERR_PROXY_CONNECTION_FAILED') || errStr.includes('ERR_TUNNEL_CONNECTION_FAILED')) {
        const blkReason = `WEBNAV_PROXY_ERROR: ${errStr}`;
        sendLog(`[PRIVACY_GATE_BLOCK] ${blkReason} — Halting active tasks fail-closed.`);
        if (isFindingEmails) {
          isCancelled = true;
          isFindingEmails = false;
          chrome.runtime.sendMessage({ action: 'emailCheckStatus', finished: true, blocked: true, reason: blkReason }).catch(() => {});
        }
        if (isScrapingActive) {
          isScrapingActive = false;
          chrome.storage.local.set({ scrapingActive: false });
        }
        broadcastPrivacyBlocked(blkReason, 'WEBNAVIGATION');
      }
    }
  });
}

const PRIVACY_ACTIONS = new Set([
  'RUN_PRIVACY_PREFLIGHT', 'GET_PRIVACY_GATEWAY_STATE', 'CHECK_LIVE_EGRESS_IP',
  'GET_PRIVACY_CONFIG', 'SET_PRIVACY_CONFIG', 'SET_RUN_SCOPED_DIRECT_PRIVACY',
  'TOGGLE_RESIDENTIAL_PROXY', 'GET_DECODO_USAGE', 'SAVE_DECODO_API_KEY', 'DELETE_DECODO_API_KEY',
  'RESTORE_PRIVACY_SETTINGS', 'VERIFY_SYSTEM_VPN', 'REVOKE_SYSTEM_VPN', 'CHECK_EGRESS_CONTINUITY',
  'ROTATE_PRIVACY_RELAY', 'SELECT_PRIVACY_RELAY_EGRESS', 'SET_PRIVACY_RELAY_MODE',
  'QUERY_PRIVACY_RELAY_STATUS', 'QUERY_PRIVACY_RELAY_DIAGNOSTICS',
  'START_PRIVACY_RELAY_NATIVE', 'ENSURE_ENFORCED_PRIVACY_FOR_START', 'GET_PRIVACY_RELAY_TOKEN_NATIVE',
  'GET_PRIVACY_RELAY_NODES', 'ADD_PRIVACY_RELAY_NODE', 'REMOVE_PRIVACY_RELAY_NODE',
  'GET_CHROME_PROXY_STATUS', 'CHECK_PRIVACY_TRANSPORT_READY', 'ASSERT_PRIVACY_TRANSPORT_READY',
  'QUERY_PHYSICAL_GATE', 'SET_PHYSICAL_GATE_ENABLED', 'VERIFY_PHYSICAL_GATE',
  'PAIR_PHYSICAL_ROUTER', 'GENERATE_PHYSICAL_ROUTER_KEY', 'GET_PHYSICAL_ROUTER_PUBLIC_KEY',
  'ENROLL_PHYSICAL_EGRESS', 'RESET_PHYSICAL_EGRESS_TRUST', 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR'
]);

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  console.log(`[BACKGROUND] Action Received: ${request.action}`, request);

  if (request && PRIVACY_ACTIONS.has(request.action)) {
    handlePrivacyMessage(request, sendResponse);
    return true;
  }

  if (request.action === 'foundBusiness') {
    handleNewLead(request.data);
  }

  else if (request.action === 'startScraping') {
    isScrapingActive = true;
    chrome.storage.local.set({ scrapingActive: true });
    startPrivacyRelayWatchdog();
  }

  else if (request.action === 'stopScraping') {
    isScrapingActive = false;
    chrome.storage.local.set({ scrapingActive: false });
    if (!isFindingEmails) {
      stopPrivacyRelayWatchdog();
    }
  }

  else if (request.action === 'startEmailCheck') {
    console.log('[BACKGROUND] Starting Email Check process...');
    chrome.storage.local.get(['scrapedData', 'language'], (res) => {
      if (chrome.runtime.lastError) {
        console.error('[BACKGROUND] Storage Load Error:', chrome.runtime.lastError);
        return;
      }
      scrapedData = res.scrapedData || [];
      const hl = res.language || 'en';
      console.log(`[BACKGROUND] Loaded ${scrapedData.length} leads for Stage 2 (Lang: ${hl})`);
      startDeepSearch(hl).catch(err => {
        console.error('[BACKGROUND] startDeepSearch failed:', err);
        isFindingEmails = false;
      });
    });
  }

  else if (request.action === 'stopEmailCheck') {
    isCancelled = true;
    isFindingEmails = false;
    if (!isScrapingActive) {
      stopPrivacyRelayWatchdog();
      if (runScopedDirectPrivacy) {
        runScopedDirectPrivacy = false;
        chrome.storage.local.remove(['xpider_run_scoped_direct_privacy']).catch(() => {});
      }
    }
    sendLog('Stage 2: Stopped by user.');
  }

  else if (request.action === 'clearData') {
    scrapedData = [];
    isFindingEmails = false;
    isScrapingActive = false;
    isCancelled = true;
    stopPrivacyRelayWatchdog();
    chrome.storage.local.set({ scrapedData: [], scrapingActive: false, emailCheckActive: false }, () => {
      console.log('[BACKGROUND] clearData: storage reset to []');
    });
    sendLog('Data memory cleared. scrapedData = []');
  }

  else if (request.action === 'START_NATIVE_STT') {
    createOffscreen().then(() => {
      chrome.runtime.sendMessage({ ...request, action: 'START_NATIVE_STT' });
    });
    return true;
  }

  else if (request.action === 'PERFORM_TRANSCRIPTION') {
    handleTranscription(request.audioData, request.url, sendResponse);
    return true; // async
  }

  else if (request.action === 'CAPTCHA_LOG') {
    sendLog(request.message);
  }
  
  return true; // Keep channel open for async responses if needed
});

// ─── 업체명 블랙리스트 ───────────────────────────────────────────────────────
// Bing Maps UI 컨트롤 버튼명이 업체명으로 잘못 수집되는 것을 방지
const BUSINESS_NAME_BLACKLIST = new Set([
  // Bing Maps 한국어 UI 컨트롤
  '피치 감소', '기본 피치로 초기화', '피치 증가',
  '왼쪽으로 회전', '기본 회전으로 초기화', '오른쪽으로 회전',
  '축소', '확대', '지오체인 확장/축소',
  '내 위치 찾기', '교통', '스타일 선택',
  '카드 확장/축소', '검색',
  // Bing Maps 영어 UI 컨트롤 (혹시 언어 설정에 따라 영어로 표시될 경우 대비)
  'Decrease pitch', 'Reset pitch', 'Increase pitch',
  'Rotate left', 'Reset rotation', 'Rotate right',
  'Zoom out', 'Zoom in', 'Expand/Collapse geocode',
  'Find my location', 'Traffic', 'Select style',
  'Expand/Collapse card', 'Search',
  // 기타 흔한 잘못된 캡처
  'N/A', 'undefined', 'null', '', ' '
]);

function isBlacklisted(name) {
  if (!name || typeof name !== 'string') return true;
  const trimmed = name.trim();
  if (trimmed.length < 2) return true;
  if (BUSINESS_NAME_BLACKLIST.has(trimmed)) return true;
  // 숫자만으로 이루어진 이름 제외
  if (/^\d+$/.test(trimmed)) return true;
  return false;
}

function handleNewLead(lead) {
  // ★ 블랙리스트 필터링: UI 컨트롤 버튼명 등 잘못된 업체명 제외
  if (isBlacklisted(lead.name)) {
    console.log(`[BACKGROUND] Blacklist Filter: "${lead.name}" excluded`);
    return;
  }

  const exists = scrapedData.find(b => {
    if (lead.placeId && b.placeId === lead.placeId) return true;
    if (b.name === lead.name && (b.website === lead.website || b.address === lead.address)) return true;
    return false;
  });
  if (exists) return;

  scrapedData.push({
    ...lead,
    id: Date.now() + Math.random().toString(36).substr(2, 9),
    email: 'Pending Stage 2',
    status: 'captured'
  });

  updateStorage();
}

function updateStorage() {
  chrome.storage.local.set({ scrapedData });
  chrome.runtime.sendMessage({ action: 'dataUpdated', data: scrapedData }).catch(() => {});
}

async function sendLog(msg) {
  console.log(`[STAGE2] ${msg}`);
  chrome.runtime.sendMessage({ action: 'log', message: msg }).catch(() => {});
}

async function handleTranscription(audioData, audioUrl, sendResponse) {
  const keys = await chrome.storage.local.get(['xpider_stt_api_key', 'witKey', 'audioSttKey', 'captchaMethod']);
  const activeKey = keys.xpider_stt_api_key || keys.witKey || keys.audioSttKey || '';
  try {
    const text = await CAPTCHA_SOLVER.transcribeAudio(audioUrl, { audioSttKey: activeKey }, audioData);
    sendResponse({ text });
  } catch (err) {
    sendResponse({ error: err.message });
  }
}

async function createOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['WORKERS'],
    justification: 'OCR and Audio support'
  });
}

// ─── STAGE 2: 페이지 스캔 엔진 ────────────────────────────────────────────────
async function scanPageInBrowser(targetUrl, waitMs = 5000) {
  console.log(`[STAGE2] scanPageInBrowser starting for: ${targetUrl}`);

  // [PRIVACY GATE] Fail-Closed pre-navigation enforcement before opening any target URL
  const privGate = await assertPrivacyTransportReady('STAGE2_SCAN');
  if (privGate && !privGate.ready) {
    const blkReason = privGate.reason || 'PRIVACY_GATE_NOT_READY';
    sendLog(`⛔ [PRIVACY_GATE_BLOCK] Stage 2 scan blocked before visiting ${targetUrl} (${blkReason})`);
    isCancelled = true;
    isFindingEmails = false;
    broadcastPrivacyBlocked(blkReason, 'STAGE2_SCAN');
    return { __privacyBlocked: true, reason: blkReason };
  }

  return new Promise((resolve) => {
    chrome.storage.local.get(['isXpider'], (settings) => {
      const isXpider = settings && settings.isXpider === true;

      if (isXpider) {
        // ★ 각 요청마다 고유 requestId → 동시 요청 간섭 방지
        const requestId = 'scan_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
        const timeoutHandle = setTimeout(() => {
          chrome.runtime.onMessage.removeListener(listener);
          console.warn(`[STAGE2] PROXY_SCAN timeout for ${targetUrl}`);
          resolve({});
        }, Math.min(waitMs + 20000, 40000));

        const listener = (m) => {
          if (m.action === 'PROXY_SCAN_RESULT' && m.requestId === requestId) {
            clearTimeout(timeoutHandle);
            chrome.runtime.onMessage.removeListener(listener);
            resolve(m.result || {});
          }
        };
        chrome.runtime.onMessage.addListener(listener);
        chrome.runtime.sendMessage({ action: 'PROXY_SCAN', url: targetUrl, waitMs, requestId });
      } else {
        standardScan(targetUrl, waitMs).then(resolve);
      }
    });
  });
}

async function standardScan(targetUrl, waitMs) {
  let tab = null;
  try {
    tab = await chrome.tabs.create({ url: targetUrl, active: false });
    await new Promise(r => setTimeout(r, Math.max(waitMs, 3000)));

    // Extra wait if page not fully loaded
    try {
      const isReady = await new Promise(res => {
        chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.readyState }, (r) => res(r?.[0]?.result));
      });
      if (isReady !== 'complete') await new Promise(r => setTimeout(r, 2000));
    } catch (_) {}

    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractionScript
    });
    return result?.[0]?.result || {};
  } catch (e) {
    console.error('[STAGE2] Standard scan error:', e);
    return {};
  } finally {
    if (tab) chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// Extraction logic (Shared by background and sidepanel)
function extractionScript() {
  const text = document.body ? document.body.innerText : '';
  const html = document.body ? document.body.innerHTML : '';

  // 1. Email extraction
  const emails = new Set();
  const emailRegex = /([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/gi;
  
  (text.match(emailRegex) || []).forEach(e => {
    const email = e.toLowerCase();
    if (!email.match(/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/)) emails.add(email);
  });
  
  (html.match(emailRegex) || []).forEach(e => {
    const email = e.toLowerCase();
    if (!email.match(/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/)) emails.add(email);
  });

  document.querySelectorAll('a[href^="mailto:" i]').forEach(a => {
    try {
      const email = decodeURIComponent(a.href.replace(/^mailto:/i, '').split('?')[0].trim()).toLowerCase();
      if (email.includes('@')) emails.add(email);
    } catch(e){}
  });

  const obfuscatedRegex = /[a-zA-Z0-9._%+\-]+(?:\s*\[\s*at\s*\]\s*|\s*\(\s*at\s*\)\s*|\s*@\s*| {1,3}at {1,3})[a-zA-Z0-9.\-]+\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\.| {1,3}dot {1,3})\s*[a-zA-Z]{2,}/gi;
  (text.match(obfuscatedRegex) || []).forEach(e => {
    const clean = e.replace(/\[\s*at\s*\]|\(\s*at\s*\)| at /gi, '@').replace(/\[\s*dot\s*\]|\(\s*dot\s*\)| dot /gi, '.').replace(/\s+/g, '');
    if (clean.includes('@') && clean.includes('.')) emails.add(clean.toLowerCase());
  });

  const filteredEmails = [...emails].filter(e => 
    !e.includes('example') && !e.includes('domain') && !e.includes('yourname') && !e.includes('email@') && e.length < 80 && e.length > 5
  );

  // 2. Phone extraction
  const phoneRegex = /(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g;
  const phones = text.match(phoneRegex) || [];

  // 3. Contact page detection
  const CONTACT_SEGMENTS = ['contact', 'contact-us', 'contactus', 'about', 'about-us', 'aboutus', 'get-in-touch', 'connect', 'reach-us', 'kontakt', 'impressum', 'company', '연락처', '문의', '고객센터', '오시는길', 'support', 'help', 'team', 'legal', 'privacy', 'terms', 'info', 'service', 'location', 'find-us', 'directorio', 'contacto', 'nous-joindre', 'coordonnees', 'staff', 'meet-us', 'our-story'];
  const CONTACT_BLOCKLIST = ['contact-lens', 'contacts-app', 'contactless', 'contact-form7', 'contact-allergy', 'login', 'signup', 'cart', 'checkout'];
  const contactLinks = new Set();
  document.querySelectorAll('a[href]').forEach(a => {
    try {
      const href = (a.href || '').toLowerCase();
      const aText = (a.innerText || '').trim().toLowerCase();
      const aTitle = (a.title || '').toLowerCase();
      const aAria = (a.getAttribute('aria-label') || '').toLowerCase();
      if (!href.startsWith('http') || CONTACT_BLOCKLIST.some(bl => href.includes(bl))) return;
      const urlObj = new URL(href);
      const pathSegments = urlObj.pathname.split('/').filter(Boolean);
      if (pathSegments.some(seg => CONTACT_SEGMENTS.includes(seg)) || CONTACT_SEGMENTS.some(kw => aText.includes(kw) || aTitle.includes(kw) || aAria.includes(kw)) || a.querySelector('img[src*="contact" i], img[alt*="contact" i], svg[class*="contact" i]')) {
        contactLinks.add(a.href);
      }
    } catch (_) {}
  });

  // 4. Social media
  const SOCIAL_PLATFORMS = ['facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'linkedin.com', 'youtube.com', 'tiktok.com', 'pinterest.com', 'yelp.com', 'linktr.ee', 'wa.me', 't.me', 'discord.gg', 'snapchat.com'];
  const SOCIAL_BLOCKLIST = ['/embed/', '/share', '/intent', '/shout', 'shoutout.wix', '/like', '/pixel', '/tr?', '/login', '/signup', 'google.com/search'];
  const socialLinks = new Set();
  document.querySelectorAll('a[href]').forEach(a => {
    try {
      const href = a.href;
      if (!SOCIAL_PLATFORMS.some(p => href.toLowerCase().includes(p))) return;
      if (SOCIAL_BLOCKLIST.some(bl => href.toLowerCase().includes(bl))) return;
      
      const urlObj = new URL(href);
      if (urlObj.hostname.includes('youtube.com') && urlObj.pathname === '/watch') {
        socialLinks.add(href);
      } else {
        socialLinks.add(urlObj.origin + urlObj.pathname);
      }
    } catch(e) {}
  });

  // 5. Address extraction
  const koAddressRegex = /([가-힣]+(?:특별시|광역시|특별자치시|도|특별자치도)\s*[가-힣]+(?:시|군|구)\s*[가-힣0-9\-\s]+(?:로|길|대로|가)\s*\d+[가-힣0-9\-\s,]*)/;
  const caAddressRegex = /\d{1,5}[,\s]+[A-Za-zÀ-ÿ0-9\s.'-]+(?:Avenue|Ave|Street|St|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct|Plaza|Square|Suite|Ste|Unit|Rue|Boul|Route|Chemin|Montée|Rang)[.,\s]+[A-Za-zÀ-ÿ\s]+[.,\s]+(?:[A-Z]{2}[,\s]+)?(?:[A-Z]\d[A-Z]\s*\d[A-Z]\d|\d{5}(?:-\d{4})?)/i;
  let detectedAddress = null;
  const koMatch = text.match(koAddressRegex);
  if (koMatch) detectedAddress = koMatch[0];
  else {
    const caMatch = text.match(caAddressRegex);
    if (caMatch) detectedAddress = caMatch[0];
  }

  // 6. Homepage extraction
  let homepage = null;
  if (window.location.hostname.includes('bing.com') || window.location.hostname.includes('google.com')) {
    const resultLinks = document.querySelectorAll('h2 a, .b_algo h2 a, #search .g a');
    for (const a of resultLinks) {
      const href = a.href;
      if (!href || href.includes('bing.com') || href.includes('google.com') || href.includes('microsoft.com') || href.includes('facebook.com') || href.includes('yelp.com')) continue;
      homepage = href;
      break;
    }
  }

  return {
    emails: filteredEmails.join(', '),
    phone: phones[0] || null,
    socials: [...socialLinks].slice(0, 10),
    contactLinks: [...contactLinks].slice(0, 10),
    address: detectedAddress,
    homepage: homepage,
    pageText: text.substring(0, 3000)
  };
}

// ─── STAGE 2: Contact-First 순차 탐색 오케스트레이터 ─────────────────────────
async function startDeepSearch(hl) {
  if (isFindingEmails) return;

  // [PRIVACY GATE] Fail-Closed enforcement before starting Stage 2 discovery
  const startPrivCheck = await assertPrivacyTransportReady('STAGE2_START');
  if (startPrivCheck && !startPrivCheck.ready) {
    const blkReason = startPrivCheck.reason || 'PRIVACY_GATE_NOT_READY';
    sendLog(`⛔ [PRIVACY_GATE_BLOCK] Stage 2 start blocked (${blkReason})`);
    broadcastPrivacyBlocked(blkReason, 'STAGE2_START');
    chrome.runtime.sendMessage({ action: 'emailCheckStatus', finished: true, blocked: true, reason: blkReason }).catch(() => {});
    return;
  }

  isFindingEmails = true;
  isCancelled = false;
  startPrivacyRelayWatchdog();

  const leadsToProcess = scrapedData.filter(b =>
    b.status === 'captured' ||
    b.email === 'Pending Stage 2' ||
    b.email === 'Not Found' ||
    !b.email || b.email === 'N/A'
  );

  if (leadsToProcess.length === 0) {
    sendLog('No leads to process.');
    isFindingEmails = false;
    chrome.runtime.sendMessage({ action: 'emailCheckStatus', finished: true }).catch(() => {});
    return;
  }

  sendLog(`Starting Stage 2: Processing ${leadsToProcess.length} websites sequentially...`);
  chrome.runtime.sendMessage({ action: 'emailCheckStatus', total: leadsToProcess.length, current: 0 }).catch(() => {});

  let processedCount = 0;

  for (const lead of leadsToProcess) {
    if (isCancelled || !isFindingEmails) break;
    processedCount++;

    try {
      sendLog(`\n[${processedCount}/${leadsToProcess.length}] ▶ Processing: "${lead.name}"`);

      // ══ STEP 1: 웹사이트가 없으면 Bing 검색으로 찾기 ══
      if (!lead.website || lead.website === 'N/A') {
        sendLog(`  → [STEP 1] Searching for website (Bing Search)...`);
        chrome.runtime.sendMessage({
          action: 'emailCheckStatus',
          total: leadsToProcess.length, current: processedCount,
          statusText: `[${processedCount}/${leadsToProcess.length}] Searching website... "${lead.name}"`
        }).catch(() => {});

        const searchKw = hl === 'ko'
          ? `${lead.name} 공식 홈페이지 이메일 주소`
          : `${lead.name} official website contact email`;
        const searchUrl = `https://www.bing.com/search?q=${encodeURIComponent(searchKw)}`;
        const searchResult = await scanPageInBrowser(searchUrl, 4000);

        if (searchResult.homepage) {
          lead.website = searchResult.homepage;
          sendLog(`  → Website discovered: ${lead.website}`);
        }
        if (searchResult.emails && (!lead.email || lead.email === 'Pending Stage 2')) lead.email = searchResult.emails;
        if (searchResult.phone && (!lead.phone || lead.phone === 'N/A')) lead.phone = searchResult.phone;
        if (searchResult.address && (!lead.address || lead.address === 'N/A')) lead.address = searchResult.address;
      }

      // 데이터 누적용 Set
      const allEmails = new Set();
      const allSocials = new Set();

      const addEmails = (emailStr) => {
        if (!emailStr || ['N/A', 'Pending Stage 2', 'Not Found'].includes(emailStr)) return;
        emailStr.split(',').forEach(e => { const c = e.trim(); if (c && c.includes('@')) allEmails.add(c); });
      };
      const addSocials = (src) => {
        if (!src) return;
        if (Array.isArray(src)) src.forEach(s => { const c = s.trim(); if (c) allSocials.add(c); });
        else if (typeof src === 'string' && src !== 'N/A') src.split(',').forEach(s => { const c = s.trim(); if (c) allSocials.add(c); });
      };

      // 기존 유효 데이터 보존
      addEmails(lead.email);
      addSocials(lead.social);

      // ══ STEP 2: 홈페이지 로드 → 콘텍트 페이지 링크 탐색 ══
      let contactLinksToVisit = [];

      if (lead.website && lead.website !== 'N/A') {
        sendLog(`  → [STEP 2] Loading homepage: ${lead.website}`);
        chrome.runtime.sendMessage({
          action: 'emailCheckStatus',
          total: leadsToProcess.length, current: processedCount,
          statusText: `[${processedCount}/${leadsToProcess.length}] Scanning homepage... "${lead.name}"`
        }).catch(() => {});

        const homepageData = await scanPageInBrowser(lead.website, 5000);

        // 홈페이지에서 바로 발견된 데이터 수집
        addEmails(homepageData.emails);
        addSocials(homepageData.socials);
        if (homepageData.phone && (!lead.phone || lead.phone === 'N/A')) lead.phone = homepageData.phone;
        if (homepageData.address && (!lead.address || lead.address === 'N/A')) lead.address = homepageData.address;

        // 홈페이지에서 찾은 콘텍트 링크
        const foundLinks = (homepageData.contactLinks || []).slice(0, 5);
        sendLog(`  → Homepage results: Emails(${allEmails.size}), Contact links(${foundLinks.length}), Socials(${allSocials.size})`);

        if (foundLinks.length > 0) {
          contactLinksToVisit = foundLinks;
        } else {
          // ★ 홈페이지에서 못 찾으면 공통 콘텍트 URL 패턴으로 후보 생성
          const base = lead.website.replace(/\/+$/, '').split('?')[0];
          const candidates = ['/contact', '/contact-us', '/contactus', '/about', '/about-us', '/get-in-touch', '/info'];
          contactLinksToVisit = candidates.map(p => base + p);
          sendLog(`  → No contact link found → Probing common URL patterns: ${contactLinksToVisit.length} attempts`);
        }
      }

      // ══ STEP 3: 콘텍트 페이지 순차 방문 → 이메일/주소/소셜 수집 → 다음 웹사이트 ══
      if (contactLinksToVisit.length > 0) {
        sendLog(`  → [STEP 3] Starting sequential visit of ${contactLinksToVisit.length} contact pages`);
      }

      for (let i = 0; i < contactLinksToVisit.length; i++) {
        if (isCancelled) break;

        // 이미 이메일 발견 시 2개 이상이면 추가 방문 생략
        if (allEmails.size >= 1 && i >= 2) {
          sendLog(`  → Email collected. Skipping remaining contact pages.`);
          break;
        }

        const contactUrl = contactLinksToVisit[i];
        sendLog(`  → [STEP 3-${i + 1}/${contactLinksToVisit.length}] Visiting contact page: ${contactUrl}`);
        chrome.runtime.sendMessage({
          action: 'emailCheckStatus',
          total: leadsToProcess.length, current: processedCount,
          statusText: `[${processedCount}/${leadsToProcess.length}] Scanning contact page (${i + 1}/${contactLinksToVisit.length})... "${lead.name}"`
        }).catch(() => {});

        const contactData = await scanPageInBrowser(contactUrl, 5000);

        if (contactData) {
          const prevEmailCount = allEmails.size;
          addEmails(contactData.emails);
          addSocials(contactData.socials);
          if (contactData.phone && (!lead.phone || lead.phone === 'N/A')) lead.phone = contactData.phone;
          if (contactData.address && (!lead.address || lead.address === 'N/A')) lead.address = contactData.address;

          if (allEmails.size > prevEmailCount) {
            sendLog(`  → ✅ Email discovered on contact page! Total: ${allEmails.size}`);
          } else {
            sendLog(`  → No email found on contact page (Socials: ${allSocials.size})`);
          }
        }

        // 콘텍트 페이지 방문 간 1초 대기
        if (i < contactLinksToVisit.length - 1) {
          await new Promise(r => setTimeout(r, 1000));
        }
      }

      // ══ 최종 결과 저장 ══
      if (allEmails.size > 0) {
        lead.email = Array.from(allEmails).join(', ');
      } else if (!lead.email || lead.email === 'Pending Stage 2') {
        lead.email = 'Not Found';
      }

      if (allSocials.size > 0) lead.social = Array.from(allSocials).join(', ');
      lead.status = 'complete';

      sendLog(`  → [Finished] "${lead.name}" | Email: ${lead.email} | Socials: ${allSocials.size}`);
      updateStorage();

      chrome.runtime.sendMessage({
        action: 'emailCheckStatus',
        total: leadsToProcess.length,
        current: processedCount
      }).catch(() => {});

    } catch (err) {
      sendLog(`Error processing "${lead.name}": ${err.message}`);
    }

    // ★ 다음 웹사이트로 넘어가기 전 1.5초 대기
    await new Promise(r => setTimeout(r, 1500));
  }

  isFindingEmails = false;
  if (!isScrapingActive) {
    stopPrivacyRelayWatchdog();
    if (runScopedDirectPrivacy) {
      runScopedDirectPrivacy = false;
      chrome.storage.local.remove(['xpider_run_scoped_direct_privacy']).catch(() => {});
    }
  }
  sendLog('\n✅ Stage 2 Discovery Completed!');

  // ★ 완료 신호 전 최종 데이터를 사이드패널에 명시적으로 전송 (캐시 보장)
  // emailCheckStatus finished보다 먼저 전송하여 캐시가 준비된 후 완료 UI가 업데이트되게 함
  chrome.runtime.sendMessage({ action: 'dataUpdated', data: scrapedData }).catch(() => {});
  updateStorage();

  // 짧은 딜레이 후 완료 신호 (dataUpdated가 먼저 처리되도록)
  setTimeout(() => {
    chrome.runtime.sendMessage({ action: 'emailCheckStatus', finished: true }).catch(() => {});
  }, 300);
}
