/**
 * XPIDER Bing Maps Business Finder — Long-Cruise Stability, Skeleton-Stall Self-Heal & Session Metadata Capture (RC52)
 *
 * Non-destructively injected into staged Bing Maps Business Finder (content script, loaded before content.js).
 * Solves two chronic long-cruise failure modes:
 *   1. Stale / blank gray-skeleton business list panel after prolonged dragging:
 *      - Stops startAutoSearchLoop() from firing duplicate concurrent search/scroll loops while AutoCruiser is active
 *      - Enhances "Search this area" clicking to match dynamic Bing Maps button text (not just hashed class names),
 *        dismisses blocking entity detail panels, and submits the search box cleanly when needed
 *      - Breaks the infinite `WAIT_LOADING` zombie loop: tracks consecutive stuck-loading ticks, performs staged
 *        soft recovery (ticks 1-2), then performs a bounded self-heal page reload + checkpoint auto-resume (tick 3,
 *        max 5 per run, >=45s cooldown), or halts strictly fail-closed with `LIST_PANEL_STALLED_LOADING`
 *   2. Frequent mid-cruise pauses / stalls:
 *      - Filters out MutationObserver noise originating from #autocruiser-hud / #xpider-onboarding-banner
 *      - Provides re-entrancy locking and bounded per-sector wait caps
 *   3. Captures live Bing Maps session metadata (query, location, url, title) into chrome.storage.local
 *      (`xpider_bing_session_meta_v1`) so CSV/TXT/Sheet exports default to `bingmap-<query>-<location>-<MMDDYY>`.
 */
(function () {
  'use strict';
  if (typeof globalThis === 'undefined') return;
  if (globalThis.XpiderBingStability) return;

  const SESSION_META_KEY = 'xpider_bing_session_meta_v1';
  const AUTORESUME_KEY = 'xpider_bing_cruiser_autoresume_v1';
  const MAX_RELOAD_RECOVERIES = 5;
  const MIN_RELOAD_COOLDOWN_MS = 45000;
  const AUTORESUME_TTL_MS = 120000;

  function isVisibleElement(el) {
    if (!el) return false;
    try {
      if (el.offsetParent !== null) return true;
      if (typeof el.getBoundingClientRect === 'function') {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }
      return (el.offsetWidth || 0) > 0 || (el.offsetHeight || 0) > 0;
    } catch (_) {
      return false;
    }
  }

  function isInternalXpiderNode(node) {
    let cur = node;
    while (cur && cur.nodeType) {
      const id = cur.id || '';
      if (id === 'autocruiser-hud' || id === 'xpider-onboarding-banner' || id === 'xpider-unauthorized-overlay') {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function isInternalXpiderMutation(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m || !isInternalXpiderNode(m.target)) return false;
    }
    return true;
  }

  function shouldDeferAutoSearchToCruiser(cruiserRef) {
    return Boolean(cruiserRef && cruiserRef.active);
  }

  function clickElementCleanly(el, win) {
    if (!el) return false;
    try {
      const w = win || (typeof window !== 'undefined' ? window : null);
      const rect = typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect()
        : { left: 0, top: 0, width: 10, height: 10 };
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      if (typeof MouseEvent === 'function') {
        ['mousedown', 'mouseup', 'click'].forEach((t) => {
          el.dispatchEvent(new MouseEvent(t, {
            bubbles: true,
            cancelable: true,
            view: w || undefined,
            clientX: cx,
            clientY: cy
          }));
        });
      } else if (typeof el.click === 'function') {
        el.click();
      }
      return true;
    } catch (_) {
      try {
        if (typeof el.click === 'function') { el.click(); return true; }
      } catch (__) {}
      return false;
    }
  }

  function dismissBlockingDetailPanel(doc, win) {
    if (!doc || typeof doc.querySelector !== 'function') return false;
    const DETAIL_BACK_SELS = [
      'button[aria-label*="Back to results" i]',
      'button[aria-label*="Back" i]',
      'button[aria-label*="결과로 돌아가기"]',
      'button[aria-label*="뒤로"]',
      '[class*="singleEntity"] button[class*="back" i]',
      '[class*="entityPanel"] button[class*="close" i]'
    ];
    for (const sel of DETAIL_BACK_SELS) {
      try {
        const btn = doc.querySelector(sel);
        if (btn && isVisibleElement(btn)) {
          clickElementCleanly(btn, win);
          return true;
        }
      } catch (_) {}
    }
    return false;
  }

  function triggerBingAreaRefresh(doc, win, opts) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    const w = win || (typeof window !== 'undefined' ? window : null);
    const options = opts || {};
    if (!d) return { triggered: false, method: 'NO_DOCUMENT' };

    // 1. Direct CSS selectors for Bing's "Search this area" pill
    const AREA_SELS = [
      'button.searchThisAreaButton_KCAj0',
      'button[class*="searchThisArea"]',
      '[class*="searchThisArea"] button',
      '[class*="SearchThisArea"]',
      'button[aria-label*="Search this area" i]',
      'button[aria-label*="Search here" i]',
      'button[aria-label*="Redo search" i]',
      'button[aria-label*="이 지역 검색"]',
      'button[aria-label*="이 지역에서 검색"]',
      'button[aria-label*="여기를 검색"]',
      'button[aria-label*="在此区域搜索"]',
      'button[title*="Search this area" i]',
      'button[title*="이 지역"]',
      '.bm_redoSearch',
      '[class*="redoSearch"]'
    ];
    for (const sel of AREA_SELS) {
      try {
        const el = d.querySelector(sel);
        if (el && isVisibleElement(el)) {
          clickElementCleanly(el, w);
          return { triggered: true, method: 'CLICKED_SELECTOR:' + sel };
        }
      } catch (_) {}
    }

    // 2. Dynamic text-content scan across visible buttons (resilient to Bing CSS hash churn)
    try {
      const btns = d.querySelectorAll ? Array.from(d.querySelectorAll('button, [role="button"]')) : [];
      const AREA_TEXT_RE = /^(?:search this area|redo search(?: in this area)?|search here|이 지역(?:에서)? 검색|현재 지도에서 검색|在此区域搜索|このエリアを検索)$/i;
      for (const b of btns) {
        if (!isVisibleElement(b)) continue;
        const txt = String(b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ');
        if (txt && AREA_TEXT_RE.test(txt)) {
          clickElementCleanly(b, w);
          return { triggered: true, method: 'CLICKED_TEXT:' + txt };
        }
      }
    } catch (_) {}

    // 3. On soft recovery retry, dismiss any entity detail panel covering the list
    if (options.aggressive) {
      dismissBlockingDetailPanel(d, w);
    }

    // 4. Click visible Search submit icon button (works reliably with React-controlled inputs)
    if (options.allowSearchSubmit !== false) {
      const SUBMIT_SELS = [
        '#sb_form_go',
        'button[type="submit"][aria-label*="Search" i]',
        'button[aria-label="Search" i]',
        'button[aria-label="검색"]',
        '[class*="searchbox" i] button[type="submit"]',
        '[class*="searchBox" i] button[aria-label*="Search" i]',
        'a.searchIcon, button[class*="searchIcon" i], button[class*="searchButton" i]'
      ];
      for (const sel of SUBMIT_SELS) {
        try {
          const btn = d.querySelector(sel);
          if (btn && isVisibleElement(btn)) {
            clickElementCleanly(btn, w);
            return { triggered: true, method: 'CLICKED_SEARCH_SUBMIT:' + sel };
          }
        } catch (_) {}
      }

      // 5. Fallback: focus search box + submit form or full Enter key sequence
      try {
        const input = d.querySelector('#sb_form_q, input[name="q"], input[type="search"]');
        if (input && String(input.value || '').trim()) {
          if (typeof input.focus === 'function') input.focus();
          if (input.form && typeof input.form.requestSubmit === 'function') {
            input.form.requestSubmit();
            return { triggered: true, method: 'FORM_REQUEST_SUBMIT' };
          }
          if (typeof KeyboardEvent === 'function') {
            ['keydown', 'keypress', 'keyup'].forEach((evType) => {
              input.dispatchEvent(new KeyboardEvent(evType, {
                key: 'Enter',
                code: 'Enter',
                keyCode: 13,
                which: 13,
                bubbles: true,
                cancelable: true
              }));
            });
          }
          return { triggered: true, method: 'FORM_ENTER_SEQ' };
        }
      } catch (_) {}
    }

    return { triggered: false, method: 'NOT_FOUND' };
  }

  function detectSkeletonStall(doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || typeof d.querySelectorAll !== 'function') return false;
    try {
      const skels = d.querySelectorAll(
        '[class*="shimmer" i], [class*="skeleton" i], [class*="placeholder" i][class*="card" i], [class*="loadingCard" i], [aria-busy="true"]'
      );
      for (const el of skels) {
        if (isVisibleElement(el)) return true;
      }
    } catch (_) {}
    return false;
  }

  function parseBingUrlSession(rawHref) {
    const out = { query: '', location: '' };
    if (!rawHref) return out;
    try {
      const u = new URL(String(rawHref));
      const rawQ = (u.searchParams.get('q') || u.searchParams.get('what') || u.searchParams.get('ss') || '').trim();
      const rawWhere = (u.searchParams.get('where') || u.searchParams.get('where1') || u.searchParams.get('loc') || '').trim();
      if (rawQ) {
        // Handle "restaurant in New York" / "restaurant near Los Angeles"
        const splitMatch = rawQ.match(/^(.+?)\s+(?:in|near|around)\s+(.+)$/i);
        if (splitMatch && splitMatch[1].trim() && splitMatch[2].trim()) {
          out.query = splitMatch[1].trim();
          out.location = rawWhere || splitMatch[2].trim();
        } else {
          out.query = rawQ;
          if (rawWhere) out.location = rawWhere;
        }
      } else if (rawWhere) {
        out.location = rawWhere;
      }
    } catch (_) {}
    return out;
  }

  function parseBingTitleSession(rawTitle) {
    const out = { query: '', location: '' };
    const t = String(rawTitle || '').replace(/\s*[-–|]\s*Bing Maps.*$/i, '').replace(/\s*[-–|]\s*Bing 지도.*$/i, '').trim();
    if (!t || /^bing maps?$/i.test(t)) return out;
    const parts = t.split(/\s*[-–|,]\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      out.query = parts[0];
      out.location = parts[1];
    } else if (parts.length === 1) {
      const m = parts[0].match(/^(.+?)\s+(?:in|near|around)\s+(.+)$/i);
      if (m) {
        out.query = m[1].trim();
        out.location = m[2].trim();
      } else {
        out.query = parts[0];
      }
    }
    return out;
  }

  function captureBingSessionMeta(doc, win) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    const w = win || (typeof window !== 'undefined' ? window : null);
    const href = (w && w.location && w.location.href) ? String(w.location.href) : '';
    const title = (d && d.title) ? String(d.title) : '';
    const fromUrl = parseBingUrlSession(href);
    const fromTitle = parseBingTitleSession(title);
    let inputVal = '';
    try {
      if (d && typeof d.querySelector === 'function') {
        const inp = d.querySelector('#sb_form_q, input[name="q"], input[type="search"], input[aria-label*="Search" i]');
        if (inp && inp.value) inputVal = String(inp.value).trim();
      }
    } catch (_) {}
    let fromInput = { query: '', location: '' };
    if (inputVal) {
      const m = inputVal.match(/^(.+?)\s+(?:in|near|around)\s+(.+)$/i);
      if (m) {
        fromInput = { query: m[1].trim(), location: m[2].trim() };
      } else {
        fromInput = { query: inputVal, location: '' };
      }
    }

    const query = fromUrl.query || fromInput.query || fromTitle.query || '';
    const location = fromUrl.location || fromInput.location || fromTitle.location || '';
    const meta = {
      platform: 'bingmap',
      query,
      location,
      url: href,
      title,
      updatedAt: new Date().toISOString()
    };

    try {
      if ((query || location) && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
        chrome.storage.local.set({ [SESSION_META_KEY]: meta }, () => {
          void (chrome.runtime && chrome.runtime.lastError);
        });
      }
    } catch (_) {}
    return meta;
  }

  function saveAutoResumeCheckpoint(payload) {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local || typeof chrome.storage.local.set !== 'function') {
          return resolve(false);
        }
        const record = Object.assign({}, payload, { savedAt: Date.now() });
        chrome.storage.local.set({ [AUTORESUME_KEY]: record }, () => {
          const err = chrome.runtime && chrome.runtime.lastError;
          resolve(!err);
        });
      } catch (_) {
        resolve(false);
      }
    });
  }

  function clearAutoResumeCheckpoint() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.remove === 'function') {
        chrome.storage.local.remove([AUTORESUME_KEY], () => {
          void (chrome.runtime && chrome.runtime.lastError);
        });
      }
    } catch (_) {}
  }

  function consumeAutoResumeCheckpoint(nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    return new Promise((resolve) => {
      try {
        if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local || typeof chrome.storage.local.get !== 'function') {
          return resolve(null);
        }
        chrome.storage.local.get([AUTORESUME_KEY], (res) => {
          if (chrome.runtime && chrome.runtime.lastError) return resolve(null);
          const cp = res && res[AUTORESUME_KEY];
          if (!cp || typeof cp !== 'object') return resolve(null);
          clearAutoResumeCheckpoint();
          const age = now - Number(cp.savedAt || 0);
          if (!cp.autoResume || age < 0 || age > AUTORESUME_TTL_MS) return resolve(null);
          resolve(cp);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  /**
   * Decides what to do when `scanline.evaluateStep()` returns `WAIT_LOADING`.
   * Breaks the infinite 15-second zombie loop when Bing Maps SPA list freezes on gray skeletons!
   */
  function decideWaitLoadingRecovery(state) {
    const s = state || {};
    const consecutive = Math.max(1, Number(s.consecutiveWaitLoading) || 1);
    const reloadCount = Math.max(0, Number(s.reloadRecoveryCount) || 0);
    const lastReloadAt = Number(s.lastReloadRecoveryAt) || 0;
    const nowMs = typeof s.nowMs === 'number' ? s.nowMs : Date.now();
    const cooldownElapsed = lastReloadAt <= 0 || (nowMs - lastReloadAt) >= MIN_RELOAD_COOLDOWN_MS;

    if (consecutive === 1) {
      return { action: 'SOFT_REFRESH', reason: 'WAIT_LOADING_SOFT_REFRESH_1' };
    }
    if (consecutive === 2) {
      return { action: 'AGGRESSIVE_REFRESH', reason: 'WAIT_LOADING_AGGRESSIVE_REFRESH_2' };
    }
    // >= 3 consecutive stuck-loading ticks (~35-45s of zero cards / dead skeleton panel)
    if (reloadCount < MAX_RELOAD_RECOVERIES && cooldownElapsed) {
      return {
        action: 'RELOAD_AND_RESUME',
        nextReloadCount: reloadCount + 1,
        reason: `SPA_SKELETON_SELF_HEAL_${reloadCount + 1}_OF_${MAX_RELOAD_RECOVERIES}`
      };
    }
    if (reloadCount >= MAX_RELOAD_RECOVERIES && consecutive >= 3) {
      return { action: 'HALT_STALLED_LOADING', reason: 'LIST_PANEL_STALLED_LOADING' };
    }
    // Inside cooldown after a recent reload: allow up to 2 more aggressive refreshes before halting fail-closed
    if (consecutive >= 5) {
      return { action: 'HALT_STALLED_LOADING', reason: 'LIST_PANEL_STALLED_LOADING' };
    }
    return { action: 'AGGRESSIVE_REFRESH', reason: 'WAIT_LOADING_COOLDOWN_RETRY' };
  }

  globalThis.XpiderBingStability = Object.freeze({
    SESSION_META_KEY,
    AUTORESUME_KEY,
    MAX_RELOAD_RECOVERIES,
    MIN_RELOAD_COOLDOWN_MS,
    AUTORESUME_TTL_MS,
    isVisibleElement,
    isInternalXpiderNode,
    isInternalXpiderMutation,
    shouldDeferAutoSearchToCruiser,
    dismissBlockingDetailPanel,
    triggerBingAreaRefresh,
    detectSkeletonStall,
    parseBingUrlSession,
    parseBingTitleSession,
    captureBingSessionMeta,
    saveAutoResumeCheckpoint,
    clearAutoResumeCheckpoint,
    consumeAutoResumeCheckpoint,
    decideWaitLoadingRecovery
  });

  // Capture session meta on initial page load & URL changes (lightweight, read-only)
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const runCapture = () => {
      try { captureBingSessionMeta(document, window); } catch (_) {}
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', runCapture, { once: true });
    } else {
      runCapture();
    }
  }
})();
