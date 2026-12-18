/**
 * XPIDER AutoCruiser Pro Accidental-Tab Auto-Close Guard (RC45 · MV3 Service Worker Module)
 *
 * Non-destructively injected into staged Bing Maps Business Finder & GMaps Business Finder.
 * - While AutoCruiser Pro is actively running on a Maps tab, automatically closes accidental
 *   tabs/popups opened from that Maps tab (e.g. website/Yelp/ad/target=_blank/window.open/
 *   noopener clicks) and immediately refocuses the Maps tab so AutoCruiser never stalls.
 * - Strictly preserves:
 *   1. Extension-owned tabs (Stage 2 enrichment tabs via chrome.tabs.create({ active: false }),
 *      OAuth/settings tabs)
 *   2. User manual new tabs (Ctrl+T -> chrome://newtab / edge://newtab) & browser/extension UI
 *   3. Tabs opened when AutoCruiser Pro is NOT active, or when user switched away to another tab
 *   4. Operator ON/OFF toggle from the Side Panel top bar
 */
(function () {
  'use strict';
  if (typeof globalThis === 'undefined' || globalThis.__XPIDER_AUTOCRUISER_TAB_GUARD_INSTALLED__) return;
  globalThis.__XPIDER_AUTOCRUISER_TAB_GUARD_INSTALLED__ = true;

  const STORAGE_KEY = 'xpider_autocruiser_tab_guard_v1';
  const PROTECTED_URL_RE = /^(?:chrome|chrome-extension|chrome-search|edge|devtools|brave|opera|vivaldi|view-source):|^about:newtab$|^https:\/\/github\.com\/goodkie\/v-show(?:\/|$)/i;
  const EXTERNAL_HTTP_RE = /^https?:\/\//i;

  const state = {
    active: false,
    enabled: true,
    cruiserTabId: null,
    cruiserWindowId: null,
    closedCount: 0,
    lastClosedUrl: '',
    lastClosedAt: 0,
    updatedAt: 0
  };

  const ownCreatedTabIds = new Set();
  const closingTabIds = new Set();
  const recentNoOpenerCandidates = new Map(); // tabId -> { createdAt, windowId }
  const curActiveTabByWindow = new Map();
  const prevActiveTabByWindow = new Map();
  let ownCreateInFlightCount = 0;

  function isProtectedUrl(u) {
    const s = String(u || '').trim();
    if (!s) return false;
    return PROTECTED_URL_RE.test(s);
  }

  function getPublicState() {
    return {
      active: Boolean(state.active),
      enabled: Boolean(state.enabled),
      cruiserTabId: state.cruiserTabId,
      cruiserWindowId: state.cruiserWindowId,
      closedCount: state.closedCount,
      lastClosedUrl: state.lastClosedUrl,
      lastClosedAt: state.lastClosedAt
    };
  }

  function persistState() {
    state.updatedAt = Date.now();
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session && typeof chrome.storage.session.set === 'function') {
        const res = chrome.storage.session.set({ [STORAGE_KEY]: getPublicState() });
        if (res && typeof res.catch === 'function') res.catch(() => {});
      }
    } catch (_) {}
  }

  function broadcastState() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        const res = chrome.runtime.sendMessage({
          action: 'XPIDER_CRUISER_TAB_GUARD_UPDATE',
          state: getPublicState()
        });
        if (res && typeof res.catch === 'function') res.catch(() => {});
      }
    } catch (_) {}
  }

  function hydrateFromSession() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session && typeof chrome.storage.session.get === 'function') {
        chrome.storage.session.get([STORAGE_KEY], (res) => {
          const saved = res && res[STORAGE_KEY];
          if (!saved || typeof saved !== 'object') return;
          if (typeof saved.enabled === 'boolean') state.enabled = saved.enabled;
          if (saved.active && typeof saved.cruiserTabId === 'number') {
            state.active = true;
            state.cruiserTabId = saved.cruiserTabId;
            state.cruiserWindowId = typeof saved.cruiserWindowId === 'number' ? saved.cruiserWindowId : state.cruiserWindowId;
            state.closedCount = Number(saved.closedCount) || 0;
            state.lastClosedUrl = String(saved.lastClosedUrl || '');
            state.lastClosedAt = Number(saved.lastClosedAt) || 0;
          }
        });
      }
    } catch (_) {}
  }

  function resolveTabWindow(tabId) {
    if (typeof tabId !== 'number' || typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.get !== 'function') return;
    try {
      const maybe = chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime && chrome.runtime.lastError) return;
        if (tab && typeof tab.windowId === 'number' && state.cruiserTabId === tabId) {
          state.cruiserWindowId = tab.windowId;
          if (tab.active) curActiveTabByWindow.set(tab.windowId, tabId);
          persistState();
        }
      });
      if (maybe && typeof maybe.then === 'function') {
        maybe.then((tab) => {
          if (tab && typeof tab.windowId === 'number' && state.cruiserTabId === tabId) {
            state.cruiserWindowId = tab.windowId;
            if (tab.active) curActiveTabByWindow.set(tab.windowId, tabId);
            persistState();
          }
        }).catch(() => {});
      }
    } catch (_) {}
  }

  function activateGuard(tabId, windowId, source) {
    const validTabId = typeof tabId === 'number' && tabId > 0 && tabId !== 999999 ? tabId : state.cruiserTabId;
    if (typeof validTabId !== 'number') return;
    const changed = !state.active || state.cruiserTabId !== validTabId;
    state.active = true;
    state.cruiserTabId = validTabId;
    if (typeof windowId === 'number') {
      state.cruiserWindowId = windowId;
      curActiveTabByWindow.set(windowId, validTabId);
    } else {
      resolveTabWindow(validTabId);
    }
    if (changed) {
      console.log(`[XPIDER_CRUISER_TAB_GUARD] Armed (${source}) on tab #${validTabId} (enabled=${state.enabled})`);
    }
    persistState();
    broadcastState();
  }

  function deactivateGuard(source) {
    const wasActive = state.active;
    state.active = false;
    recentNoOpenerCandidates.clear();
    if (wasActive) {
      console.log(`[XPIDER_CRUISER_TAB_GUARD] Disarmed (${source}; closed=${state.closedCount})`);
    }
    persistState();
    broadcastState();
  }

  function refocusCruiserTab() {
    if (typeof state.cruiserTabId !== 'number') return;
    try {
      if (chrome.tabs && typeof chrome.tabs.update === 'function') {
        const res = chrome.tabs.update(state.cruiserTabId, { active: true }, () => {
          if (chrome.runtime) void chrome.runtime.lastError;
        });
        if (res && typeof res.catch === 'function') res.catch(() => {});
      }
      if (typeof state.cruiserWindowId === 'number' && chrome.windows && typeof chrome.windows.update === 'function') {
        const wres = chrome.windows.update(state.cruiserWindowId, { focused: true }, () => {
          if (chrome.runtime) void chrome.runtime.lastError;
        });
        if (wres && typeof wres.catch === 'function') wres.catch(() => {});
      }
    } catch (_) {}
  }

  function closeAccidentalTab(tabId, reason, urlStr) {
    if (typeof tabId !== 'number' || tabId === state.cruiserTabId) return false;
    if (ownCreatedTabIds.has(tabId) || closingTabIds.has(tabId)) return false;
    if (isProtectedUrl(urlStr)) return false;

    closingTabIds.add(tabId);
    recentNoOpenerCandidates.delete(tabId);
    try {
      const done = () => {
        closingTabIds.delete(tabId);
        if (chrome.runtime && chrome.runtime.lastError) return;
        state.closedCount += 1;
        state.lastClosedUrl = String(urlStr || '').slice(0, 200);
        state.lastClosedAt = Date.now();
        console.log(`[XPIDER_CRUISER_TAB_GUARD] Auto-closed accidental tab #${tabId} (${reason}${urlStr ? ` · ${String(urlStr).slice(0, 90)}` : ''}) -> refocused Maps tab #${state.cruiserTabId}`);
        refocusCruiserTab();
        persistState();
        broadcastState();
      };
      if (chrome.tabs && typeof chrome.tabs.remove === 'function') {
        const ret = chrome.tabs.remove(tabId, done);
        if (ret && typeof ret.then === 'function') {
          ret.then(() => {
            if (closingTabIds.has(tabId)) done();
          }).catch(() => {
            closingTabIds.delete(tabId);
          });
        }
        return true;
      }
    } catch (_) {
      closingTabIds.delete(tabId);
    }
    return false;
  }

  function wasCruiserActiveInWindow(windowId, newTabId) {
    if (typeof windowId !== 'number' || windowId !== state.cruiserWindowId) return false;
    const cur = curActiveTabByWindow.get(windowId);
    if (cur === state.cruiserTabId) return true;
    if (cur === newTabId && prevActiveTabByWindow.get(windowId) === state.cruiserTabId) return true;
    return false;
  }

  function handleTabCreated(tab) {
    if (!tab || typeof tab.id !== 'number') return;
    if (!state.active || !state.enabled || typeof state.cruiserTabId !== 'number') return;
    if (tab.id === state.cruiserTabId) return;
    if (ownCreatedTabIds.has(tab.id)) return;
    // Extension's own background Stage 2 tabs use chrome.tabs.create({ active: false })
    if (ownCreateInFlightCount > 0 && tab.active === false) {
      ownCreatedTabIds.add(tab.id);
      return;
    }

    const candidateUrl = String(tab.pendingUrl || tab.url || '').trim();
    if (isProtectedUrl(candidateUrl)) return;

    // Trigger 1: Direct opener from the active AutoCruiser Maps tab (target=_blank / window.open / link click)
    if (typeof tab.openerTabId === 'number' && tab.openerTabId === state.cruiserTabId) {
      closeAccidentalTab(tab.id, 'OPENER_MATCH', candidateUrl);
      return;
    }

    // Trigger 2: rel="noopener noreferrer" active tab stealing focus from the active Maps tab in the same window
    if (tab.openerTabId === undefined && tab.active === true && wasCruiserActiveInWindow(tab.windowId, tab.id)) {
      if (EXTERNAL_HTTP_RE.test(candidateUrl)) {
        closeAccidentalTab(tab.id, 'NOOPENER_ACTIVE_STEAL', candidateUrl);
        return;
      }
      if (!candidateUrl || candidateUrl === 'about:blank') {
        recentNoOpenerCandidates.set(tab.id, { createdAt: Date.now(), windowId: tab.windowId });
      }
    }
  }

  function handleTabUpdated(tabId, changeInfo, tab) {
    const rec = recentNoOpenerCandidates.get(tabId);
    if (!rec) return;
    if ((Date.now() - rec.createdAt) > 2500 || !state.active || !state.enabled) {
      recentNoOpenerCandidates.delete(tabId);
      return;
    }
    const nextUrl = String((changeInfo && changeInfo.url) || (tab && (tab.pendingUrl || tab.url)) || '').trim();
    if (!nextUrl || nextUrl === 'about:blank') return;
    recentNoOpenerCandidates.delete(tabId);
    if (isProtectedUrl(nextUrl)) return;
    if (EXTERNAL_HTTP_RE.test(nextUrl)) {
      closeAccidentalTab(tabId, 'NOOPENER_DEFERRED_URL', nextUrl);
    }
  }

  function handleCreatedNavTarget(details) {
    if (!details || typeof details.tabId !== 'number') return;
    if (!state.active || !state.enabled || typeof state.cruiserTabId !== 'number') return;
    if (details.sourceTabId !== state.cruiserTabId || details.tabId === state.cruiserTabId) return;
    if (ownCreatedTabIds.has(details.tabId)) return;
    if (isProtectedUrl(details.url)) return;
    closeAccidentalTab(details.tabId, 'WEB_NAV_TARGET', details.url || '');
  }

  // 1. Wrap chrome.tabs.create so extension-owned Stage 2 / OAuth / Settings tabs are NEVER closed
  if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
    const origCreate = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = function xpiderGuardedTabsCreate(createProperties, callback) {
      ownCreateInFlightCount++;
      let released = false;
      const release = (createdTab) => {
        if (createdTab && typeof createdTab.id === 'number') {
          ownCreatedTabIds.add(createdTab.id);
        }
        if (!released) {
          released = true;
          ownCreateInFlightCount = Math.max(0, ownCreateInFlightCount - 1);
        }
      };
      setTimeout(() => release(null), 1500);
      if (typeof callback === 'function') {
        return origCreate(createProperties, (tab) => {
          release(tab);
          callback(tab);
        });
      }
      const res = origCreate(createProperties);
      if (res && typeof res.then === 'function') {
        return res.then((tab) => {
          release(tab);
          return tab;
        }, (err) => {
          release(null);
          throw err;
        });
      }
      return res;
    };
  }

  // 2. Wrap chrome.tabs.sendMessage inside background SW (catches background-initiated startCruiser/stopCruiser)
  if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
    const origSendMsg = chrome.tabs.sendMessage.bind(chrome.tabs);
    chrome.tabs.sendMessage = function xpiderGuardedTabsSendMessage(tabId, message, ...rest) {
      try {
        const act = message && message.action;
        if (act === 'startCruiser') activateGuard(tabId, null, 'bg_sendMessage');
        else if (act === 'stopCruiser' || act === 'stopScraping' || act === 'stop' || act === 'clearData') {
          deactivateGuard(`bg_${act}`);
        }
      } catch (_) {}
      return origSendMsg(tabId, message, ...rest);
    };
  }

  // 3. Register tab & webNavigation listeners
  if (typeof chrome !== 'undefined' && chrome.tabs) {
    if (chrome.tabs.onActivated && typeof chrome.tabs.onActivated.addListener === 'function') {
      chrome.tabs.onActivated.addListener((info) => {
        if (!info || typeof info.windowId !== 'number' || typeof info.tabId !== 'number') return;
        const prev = curActiveTabByWindow.get(info.windowId);
        if (prev !== undefined && prev !== info.tabId) {
          prevActiveTabByWindow.set(info.windowId, prev);
        }
        curActiveTabByWindow.set(info.windowId, info.tabId);
      });
    }
    if (chrome.tabs.onCreated && typeof chrome.tabs.onCreated.addListener === 'function') {
      chrome.tabs.onCreated.addListener(handleTabCreated);
    }
    if (chrome.tabs.onUpdated && typeof chrome.tabs.onUpdated.addListener === 'function') {
      chrome.tabs.onUpdated.addListener(handleTabUpdated);
    }
    if (chrome.tabs.onRemoved && typeof chrome.tabs.onRemoved.addListener === 'function') {
      chrome.tabs.onRemoved.addListener((tabId) => {
        ownCreatedTabIds.delete(tabId);
        closingTabIds.delete(tabId);
        recentNoOpenerCandidates.delete(tabId);
        if (state.cruiserTabId === tabId) {
          state.cruiserTabId = null;
          deactivateGuard('cruiser_tab_removed');
        }
      });
    }
  }

  if (typeof chrome !== 'undefined' && chrome.webNavigation && chrome.webNavigation.onCreatedNavigationTarget && typeof chrome.webNavigation.onCreatedNavigationTarget.addListener === 'function') {
    chrome.webNavigation.onCreatedNavigationTarget.addListener(handleCreatedNavTarget);
  }

  // 4. Listen to runtime messages from Side Panel (version-bar bridge) & content.js (cruiserUpdate)
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.action === 'XPIDER_CRUISER_TAB_GUARD_STATE') {
        if (msg.active) {
          activateGuard(msg.tabId, msg.windowId, msg.source || 'sidepanel');
        } else {
          deactivateGuard(msg.source || 'sidepanel_stop');
        }
        try { sendResponse({ ok: true, state: getPublicState() }); } catch (_) {}
        return;
      }
      if (msg.action === 'XPIDER_CRUISER_TAB_GUARD_SET_ENABLED') {
        state.enabled = Boolean(msg.enabled);
        persistState();
        broadcastState();
        try { sendResponse({ ok: true, state: getPublicState() }); } catch (_) {}
        return;
      }
      if (msg.action === 'XPIDER_CRUISER_TAB_GUARD_GET_STATUS') {
        try { sendResponse({ ok: true, state: getPublicState() }); } catch (_) {}
        return;
      }
      if (msg.action === 'cruiserUpdate' && msg.data && typeof msg.data === 'object') {
        const d = msg.data;
        if (d.finished === true || d.cancelled === true || d.stalled === true) {
          deactivateGuard('cruiserUpdate_finished');
          return;
        }
        // Only activate from genuine cruiser motion/status heartbeats (ignores GMaps Stage-1-only { newLeads } ticks)
        const isCruiserHeartbeat =
          d.direction !== undefined ||
          d.distance !== undefined ||
          (typeof d.status === 'string' && /scan|mov|cruis|search|collect|wait|turn/i.test(d.status));
        if (isCruiserHeartbeat && sender && sender.tab && typeof sender.tab.id === 'number') {
          activateGuard(sender.tab.id, sender.tab.windowId, 'cruiserUpdate');
        }
      }
    });
  }

  hydrateFromSession();

  // Export clean inspection hook for automated regression tests
  globalThis.__XPIDER_AUTOCRUISER_TAB_GUARD__ = {
    getState: getPublicState,
    activateGuard,
    deactivateGuard,
    isProtectedUrl
  };
})();
