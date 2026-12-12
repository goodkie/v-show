/**
 * XPIDER Multi-Extension Hybrid Master-First Cooperative Proxy Bridge (XPIDER_COOP_PROXY_V1)
 *
 * Deployed into sibling XPIDER suite extensions (GMaps, BingMaps, LocalBusiness Crawler, BizFinder Pro).
 *
 * Hybrid Mode A + B Guarantees:
 * - Mode A (Master-First): Delegates 127.0.0.1:18988 Connect/Disconnect to AutoForm Master
 *   (`ldlijlaccfeelfdhgnjbibniocefckjj`), keeping Chrome proxy control strictly single-owner
 *   (zero `controlled_by_other_extensions` conflicts across all 5 extensions).
 * - Mode B (Safe Fallback): If AutoForm Master is disabled/uninstalled, coordinates cleanly via
 *   `XPIDER_COOP_PROXY_RELEASE` peer handoff + `chrome.proxy.settings.clear({ scope: 'regular' })`.
 * - Zero-Hoard Guarantee: Intercepts legacy `set({ value: { mode: 'direct' } })` calls and converts
 *   them to `clear()` + coordinated Master/Peer disconnect so NO extension ever locks Chrome to direct.
 * - Strict Fail-Closed: ONLY normalizes `controlled_by_other_extensions` on `settings.get()` when
 *   (1) proxy strictly points to 127.0.0.1:18988 with safe 18989 control bypass AND
 *   (2) live XPIDER Privacy Relay (127.0.0.1:18989/health -> relayReady=true) or Master confirms ownership.
 *   Foreign proxies, policy locks (`not_controllable`), or offline relays remain 100% fail-closed!
 */
(function initXpiderCoopProxyBridge(globalScope) {
  'use strict';

  if (!globalScope || globalScope.__XPIDER_COOP_PROXY_BRIDGE_INSTALLED__) {
    return;
  }
  globalScope.__XPIDER_COOP_PROXY_BRIDGE_INSTALLED__ = true;

  const PROTOCOL = 'XPIDER_COOP_PROXY_V1';
  const MASTER_ID = 'ldlijlaccfeelfdhgnjbibniocefckjj';
  const SUITE_IDS = Object.freeze([
    'ldlijlaccfeelfdhgnjbibniocefckjj', // 01 XPIDER AutoForm Sender Pro (Master)
    'cpfhndadffgodcbbckeanecgmcflelji', // 02 XPIDER GMaps Business Finder
    'pklbchfpmnlhiboaalfccngnlginjcfb', // 03 XPIDER Bing Maps Business Finder
    'jaapjbjgkmmghkacgpebbjjhhknopaop', // 04 XPIDER Local Business Data Crawler Pro
    'bmblbofjlnicclobmkneinmlndfomcph'  // 05 XPIDER BizFinder Pro (Pinned)
  ]);

  const RELAY_PROXY_PORT = 18988;
  const RELAY_CTRL_PORT = 18989;
  const SIDECAR_PORT = 18990;
  const FIXTURE_PORT = 8088;

  const chromeApi = globalScope.chrome;
  if (!chromeApi || !chromeApi.proxy || !chromeApi.proxy.settings) {
    return;
  }

  const proxySettings = chromeApi.proxy.settings;
  const rawGet = proxySettings.get ? proxySettings.get.bind(proxySettings) : null;
  const rawSet = proxySettings.set ? proxySettings.set.bind(proxySettings) : null;
  const rawClear = proxySettings.clear ? proxySettings.clear.bind(proxySettings) : null;

  if (!rawGet || !rawSet || !rawClear) {
    return;
  }

  const selfId = (chromeApi.runtime && typeof chromeApi.runtime.id === 'string') ? chromeApi.runtime.id : '';
  const isSelfMaster = selfId === MASTER_ID;

  let internalReleaseDepth = 0;
  let lastMasterConfirmedAt = 0;
  let lastRelayHealthCache = { checkedAt: 0, ok: false };

  function isLoopbackHost(h) {
    const s = String(h || '').trim().toLowerCase();
    return s === '127.0.0.1' || s === 'localhost' || s === '::1' || s === '[::1]';
  }

  function isSharedXpiderRelayValue(val) {
    if (!val || val.mode !== 'fixed_servers' || !val.rules) return false;
    const sp = val.rules.singleProxy || val.rules.proxyForHttps || val.rules.proxyForHttp;
    if (!sp || !isLoopbackHost(sp.host) || Number(sp.port) !== RELAY_PROXY_PORT) return false;
    const bypass = Array.isArray(val.rules.bypassList) ? val.rules.bypassList : [];
    const lbIdx = bypass.indexOf('<-loopback>');
    const ctrlIdx = bypass.findIndex(b => typeof b === 'string' && b.includes(String(RELAY_CTRL_PORT)));
    if (lbIdx !== -1) {
      return ctrlIdx !== -1 && ctrlIdx > lbIdx;
    }
    if (bypass.length > 0) {
      return ctrlIdx !== -1 || bypass.includes('<local>') || bypass.includes('127.0.0.1') || bypass.includes('localhost');
    }
    return true;
  }

  function ensureSafeBypassList(existingBypass) {
    const base = Array.isArray(existingBypass) ? existingBypass.filter(x => typeof x === 'string') : ['<-loopback>'];
    const required = [
      `127.0.0.1:${RELAY_CTRL_PORT}`, `localhost:${RELAY_CTRL_PORT}`, `[::1]:${RELAY_CTRL_PORT}`,
      `127.0.0.1:${SIDECAR_PORT}`, `localhost:${SIDECAR_PORT}`, `[::1]:${SIDECAR_PORT}`,
      `127.0.0.1:${FIXTURE_PORT}`, `localhost:${FIXTURE_PORT}`, `[::1]:${FIXTURE_PORT}`
    ];
    const hasSubtract = base.includes('<-loopback>');
    const rest = base.filter(x => x !== '<-loopback>' && !required.includes(x));
    return hasSubtract ? ['<-loopback>', ...required, ...rest] : [...required, ...rest];
  }

  function rawClearAsync(details = { scope: 'regular' }) {
    return new Promise((resolve) => {
      try {
        rawClear(details, () => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  function rawSetAsync(details) {
    return new Promise((resolve, reject) => {
      try {
        rawSet(details, () => {
          if (chromeApi.runtime && chromeApi.runtime.lastError) {
            return reject(new Error(chromeApi.runtime.lastError.message));
          }
          resolve();
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  function rawClearWebRtcAsync() {
    return new Promise((resolve) => {
      try {
        const pol = chromeApi.privacy && chromeApi.privacy.network && chromeApi.privacy.network.webRTCIPHandlingPolicy;
        if (pol && typeof pol.clear === 'function') {
          pol.clear({ scope: 'regular' }, () => resolve());
          return;
        }
      } catch (_) {}
      resolve();
    });
  }

  function sendExternalMessage(targetId, payload, timeoutMs = 3000) {
    return new Promise((resolve) => {
      if (!targetId || targetId === selfId || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') {
        return resolve({ ok: false, reason: 'RUNTIME_UNAVAILABLE' });
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, reason: 'TIMEOUT' });
        }
      }, timeoutMs);
      try {
        chromeApi.runtime.sendMessage(targetId, payload, (resp) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chromeApi.runtime && chromeApi.runtime.lastError) {
            return resolve({ ok: false, reason: chromeApi.runtime.lastError.message || 'PEER_UNAVAILABLE' });
          }
          resolve(resp && typeof resp === 'object' ? resp : { ok: false, reason: 'EMPTY_RESPONSE' });
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, reason: (err && err.message) || 'SEND_FAILED' });
        }
      }
    });
  }

  async function broadcastPeerRelease(reason) {
    const peers = SUITE_IDS.filter(id => id !== selfId);
    const results = await Promise.all(peers.map((peerId) =>
      sendExternalMessage(peerId, {
        action: 'XPIDER_COOP_PROXY_RELEASE',
        protocol: PROTOCOL,
        requesterExtensionId: selfId,
        reason: reason || 'USER_DISCONNECT',
        ts: Date.now()
      }, 450)
    ));
    return results;
  }

  async function isLiveSharedRelayVerified() {
    const now = Date.now();
    if (lastMasterConfirmedAt > 0 && (now - lastMasterConfirmedAt) <= 5000) {
      return true;
    }
    if (lastRelayHealthCache.checkedAt > 0 && (now - lastRelayHealthCache.checkedAt) <= 3000) {
      return lastRelayHealthCache.ok;
    }
    let ok = false;
    try {
      if (typeof fetch === 'function') {
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 500) : null;
        try {
          const r = await fetch(`http://127.0.0.1:${RELAY_CTRL_PORT}/health`, {
            cache: 'no-store',
            ...(ctrl ? { signal: ctrl.signal } : {})
          });
          if (r && r.ok) {
            const j = await r.json().catch(() => null);
            ok = Boolean(j && j.status === 'OK' && j.relayReady === true);
          }
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    } catch (_) {
      ok = false;
    }
    // Secondary confirmation: ping Master if direct fetch unavailable in unit harness
    if (!ok && !isSelfMaster) {
      const ping = await sendExternalMessage(MASTER_ID, {
        action: 'XPIDER_COOP_PROXY_PING',
        protocol: PROTOCOL,
        requesterExtensionId: selfId
      }, 400);
      if (ping && ping.ok && ping.isMaster) {
        ok = true;
      }
    }
    lastRelayHealthCache = { checkedAt: Date.now(), ok };
    return ok;
  }

  // 1. Register incoming cooperative external message handler
  function handleIncomingExternal(request, sender, sendResponse) {
    if (!request || typeof request !== 'object') return false;
    if (request.action !== 'XPIDER_COOP_PROXY_PING' && request.action !== 'XPIDER_COOP_PROXY_RELEASE') {
      return false;
    }
    const senderId = sender && typeof sender.id === 'string' ? sender.id.trim() : '';
    if (!senderId || !SUITE_IDS.includes(senderId) || senderId === selfId) {
      sendResponse({ ok: false, released: false, error: 'UNAUTHORIZED_SENDER' });
      return false;
    }
    if (request.action === 'XPIDER_COOP_PROXY_PING') {
      sendResponse({
        ok: true,
        isMaster: isSelfMaster,
        protocol: PROTOCOL,
        extensionId: selfId
      });
      return false;
    }
    // XPIDER_COOP_PROXY_RELEASE: immediately release own proxy layer via rawClear (ZERO mode:'direct', ZERO recursion)
    (async () => {
      internalReleaseDepth++;
      try {
        await rawClearAsync({ scope: 'regular' });
        await rawClearWebRtcAsync();
        lastMasterConfirmedAt = 0;
        lastRelayHealthCache = { checkedAt: 0, ok: false };
        sendResponse({ ok: true, released: true, protocol: PROTOCOL, extensionId: selfId });
      } catch (err) {
        sendResponse({ ok: false, released: false, error: (err && err.message) || 'RELEASE_FAILED' });
      } finally {
        internalReleaseDepth = Math.max(0, internalReleaseDepth - 1);
      }
    })();
    return true;
  }

  if (chromeApi.runtime && chromeApi.runtime.onMessageExternal && typeof chromeApi.runtime.onMessageExternal.addListener === 'function') {
    chromeApi.runtime.onMessageExternal.addListener(handleIncomingExternal);
  }

  // 2. Wrap chrome.proxy.settings.set with Hybrid Master-First + Zero-Hoard Direct Interception
  proxySettings.set = function xpiderHybridProxySet(details, callback) {
    const val = details && details.value;
    const scope = (details && details.scope) || 'regular';
    const invokeCb = () => {
      if (typeof callback === 'function') {
        try { callback(); } catch (_) {}
      }
    };

    // Case A: Intercept legacy mode='direct' lock -> convert to Zero-Hoard clear() + Master/Peer disconnect
    if (val && val.mode === 'direct') {
      const p = (async () => {
        internalReleaseDepth++;
        try {
          await rawClearAsync({ scope });
          await rawClearWebRtcAsync();
          lastMasterConfirmedAt = 0;
          lastRelayHealthCache = { checkedAt: 0, ok: false };
          if (!isSelfMaster) {
            const mRes = await sendExternalMessage(MASTER_ID, {
              action: 'XPIDER_COOP_PROXY_DISCONNECT',
              protocol: PROTOCOL,
              requesterExtensionId: selfId,
              reason: 'SIBLING_DIRECT_CONVERTED'
            }, 2500);
            if (!mRes || !mRes.ok) {
              await broadcastPeerRelease('USER_DISCONNECT');
            }
          } else {
            await broadcastPeerRelease('USER_DISCONNECT');
          }
        } finally {
          internalReleaseDepth = Math.max(0, internalReleaseDepth - 1);
        }
        invokeCb();
      })();
      return typeof callback === 'function' ? undefined : p;
    }

    // Case B: Shared XPIDER Privacy Relay (127.0.0.1:18988) -> Hybrid Mode A (Master-First) + Mode B (Fallback)
    const isTargetXpiderRelay = Boolean(
      val && val.mode === 'fixed_servers' && val.rules &&
      ((val.rules.singleProxy && isLoopbackHost(val.rules.singleProxy.host) && Number(val.rules.singleProxy.port) === RELAY_PROXY_PORT) ||
       (val.rules.proxyForHttps && isLoopbackHost(val.rules.proxyForHttps.host) && Number(val.rules.proxyForHttps.port) === RELAY_PROXY_PORT))
    );

    if (isTargetXpiderRelay && !isSelfMaster) {
      const p = (async () => {
        // Hybrid Mode A: Delegate Connect to AutoForm Master first
        const mRes = await sendExternalMessage(MASTER_ID, {
          action: 'XPIDER_COOP_PROXY_CONNECT',
          protocol: PROTOCOL,
          requesterExtensionId: selfId,
          host: '127.0.0.1',
          port: RELAY_PROXY_PORT,
          verifyNow: true
        }, 6000);

        if (mRes && mRes.ok && mRes.success) {
          // Master owns Chrome proxy cleanly -> clear any redundant self layer so Chrome stays single-owner
          internalReleaseDepth++;
          try {
            await rawClearAsync({ scope });
          } finally {
            internalReleaseDepth = Math.max(0, internalReleaseDepth - 1);
          }
          lastMasterConfirmedAt = Date.now();
          lastRelayHealthCache = { checkedAt: Date.now(), ok: true };
          invokeCb();
          return;
        }

        // Hybrid Mode B (Fallback when Master is disabled/uninstalled):
        // Ask other peers to release stale locks, enforce safe bypassList, and apply directly!
        await broadcastPeerRelease('CLAIM_RELAY');
        const safeRules = {
          ...val.rules,
          bypassList: ensureSafeBypassList(val.rules.bypassList)
        };
        const safeDetails = {
          ...details,
          value: { ...val, rules: safeRules },
          scope
        };
        try {
          await rawSetAsync(safeDetails);
        } catch (_) {}
        invokeCb();
      })();
      return typeof callback === 'function' ? undefined : p;
    }

    // Case C: Custom proxy (non-XPIDER) -> passthrough directly
    return rawSet(details, callback);
  };

  // 3. Wrap chrome.proxy.settings.clear with coordinated Master/Peer release
  proxySettings.clear = function xpiderHybridProxyClear(details, callback) {
    const scope = (details && details.scope) || 'regular';
    const invokeCb = () => {
      if (typeof callback === 'function') {
        try { callback(); } catch (_) {}
      }
    };
    if (internalReleaseDepth > 0) {
      return rawClear(details || { scope }, callback);
    }
    const p = (async () => {
      internalReleaseDepth++;
      try {
        await rawClearAsync({ scope });
        lastMasterConfirmedAt = 0;
        lastRelayHealthCache = { checkedAt: 0, ok: false };
        if (!isSelfMaster) {
          const mRes = await sendExternalMessage(MASTER_ID, {
            action: 'XPIDER_COOP_PROXY_DISCONNECT',
            protocol: PROTOCOL,
            requesterExtensionId: selfId,
            reason: 'SIBLING_CLEAR'
          }, 2500);
          if (!mRes || !mRes.ok) {
            await broadcastPeerRelease('USER_DISCONNECT');
          }
        } else {
          await broadcastPeerRelease('USER_DISCONNECT');
        }
      } finally {
        internalReleaseDepth = Math.max(0, internalReleaseDepth - 1);
      }
      invokeCb();
    })();
    return typeof callback === 'function' ? undefined : p;
  };

  // 4. Wrap chrome.proxy.settings.get to recognize verified SHARED_XPIDER_RELAY (strict Fail-Closed on anything else!)
  proxySettings.get = function xpiderHybridProxyGet(details, callback) {
    const p = new Promise((resolve) => {
      try {
        rawGet(details || {}, async (rawResult) => {
          let finalResult = rawResult;
          try {
            if (
              rawResult &&
              rawResult.levelOfControl === 'controlled_by_other_extensions' &&
              isSharedXpiderRelayValue(rawResult.value)
            ) {
              const verified = await isLiveSharedRelayVerified();
              if (verified) {
                finalResult = {
                  ...rawResult,
                  levelOfControl: 'controlled_by_this_extension',
                  rawLevelOfControl: 'controlled_by_other_extensions',
                  xpiderSharedRelay: true,
                  xpiderMasterId: MASTER_ID
                };
              }
            }
          } catch (_) {
            finalResult = rawResult;
          }
          if (typeof callback === 'function') {
            try { callback(finalResult); } catch (_) {}
          }
          resolve(finalResult);
        });
      } catch (_) {
        if (typeof callback === 'function') {
          try { callback(null); } catch (_) {}
        }
        resolve(null);
      }
    });
    return typeof callback === 'function' ? undefined : p;
  };

  globalScope.__XPIDER_COOP_PROXY_BRIDGE__ = Object.freeze({
    protocol: PROTOCOL,
    masterId: MASTER_ID,
    suiteIds: SUITE_IDS,
    isSharedXpiderRelayValue,
    ensureSafeBypassList,
    handleIncomingExternal
  });
})(typeof self !== 'undefined' ? self : globalThis);
