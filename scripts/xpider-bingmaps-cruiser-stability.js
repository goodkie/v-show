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
      if (id === 'autocruiser-hud' || id === 'xpider-onboarding-banner' || id === 'xpider-unauthorized-overlay' || id === 'xpider-obstacle-modal') {
        return true;
      }
      if (typeof cur.getAttribute === 'function' && cur.getAttribute('data-xpider-internal') === '1') {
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

  /**
   * [RC60] Shared 3-Cycle Obstacle Escape Runtime Adapter for Bing Maps Business Finder.
   * Mirrors GMaps RC60 behavior identically:
   *   K consecutive empty sectors -> K consecutive moves in same direction -> check leads ->
   *   if none: SOUTH 1 step + flip direction + K consecutive moves -> check leads ->
   *   if 3 consecutive cycles fail -> show "⚠️ 장애물 발견" modal + pause until Resume/Stop.
   */
  function ensureBingObstacleController(cruiser) {
    if (!cruiser) return null;
    const obsApi = (typeof globalThis !== 'undefined' && globalThis.XpiderObstacleEscape) || (typeof window !== 'undefined' && window.XpiderObstacleEscape) || null;
    if (!obsApi || typeof obsApi.createObstacleEscapeController !== 'function') return null;
    const k = (cruiser.scanline && cruiser.scanline.emptySkipThreshold) || 3;
    const clampedK = obsApi.clampSkipThreshold(k);
    if (
      !cruiser.obstacleCtrl ||
      cruiser.obstacleCtrl.emptySkipThreshold !== clampedK ||
      cruiser.obstacleCtrl.sameDirMoves !== clampedK ||
      cruiser.obstacleCtrl.nextLineMoves !== clampedK
    ) {
      cruiser.obstacleCtrl = obsApi.createObstacleEscapeController({
        emptySkipThreshold: clampedK,
        sameDirMoves: clampedK,
        nextLineMoves: clampedK,
        maxCycles: 3
      });
    }
    return cruiser.obstacleCtrl;
  }

  function clearBingObstaclePause(cruiser, sendMessageSafe) {
    if (!cruiser) return;
    cruiser.paused = false;
    const obsApi = (typeof globalThis !== 'undefined' && globalThis.XpiderObstacleEscape) || null;
    if (obsApi && typeof obsApi.dismissObstaclePopupModal === 'function' && typeof document !== 'undefined') {
      obsApi.dismissObstaclePopupModal(document);
    }
    if (typeof cruiser._resolveObstaclePause === 'function') {
      const r = cruiser._resolveObstaclePause;
      cruiser._resolveObstaclePause = null;
      try { r('STOP'); } catch (_) {}
    }
    if (typeof sendMessageSafe === 'function') {
      try { sendMessageSafe({ action: 'cruiserUpdate', data: { obstaclePaused: false } }); } catch (_) {}
    }
  }

  function resumeBingCruiserFromObstacle(cruiser, scraper, sendMessageSafe) {
    if (!cruiser || !cruiser.paused) return false;
    cruiser.paused = false;
    const obsApi = (typeof globalThis !== 'undefined' && globalThis.XpiderObstacleEscape) || null;
    if (obsApi && typeof obsApi.dismissObstaclePopupModal === 'function' && typeof document !== 'undefined') {
      obsApi.dismissObstaclePopupModal(document);
    }
    if (cruiser.obstacleCtrl && typeof cruiser.obstacleCtrl.onResumedFromObstacle === 'function') {
      cruiser.obstacleCtrl.onResumedFromObstacle();
    }
    cruiser.consecutiveWaitLoading = 0;
    const dirLabel = cruiser.dirX >= 0 ? 'EAST' : 'WEST';
    const newLeads = scraper && scraper.processedUrls ? Math.max(0, scraper.processedUrls.size - (cruiser.leadsAtStart || 0)) : 0;
    if (cruiser.hud && typeof cruiser.hud.update === 'function') {
      cruiser.hud.update({ status: `▶ 탐색 재개 (${dirLabel})`, direction: dirLabel });
    }
    if (typeof sendMessageSafe === 'function') {
      try {
        sendMessageSafe({
          action: 'cruiserUpdate',
          data: {
            obstaclePaused: false,
            direction: dirLabel,
            distance: cruiser.totalDistance || 0,
            newLeads,
            status: `▶ 탐색 재개 (${dirLabel})`
          }
        });
      } catch (_) {}
    }
    if (typeof cruiser._resolveObstaclePause === 'function') {
      const r = cruiser._resolveObstaclePause;
      cruiser._resolveObstaclePause = null;
      try { r('RESUME'); } catch (_) {}
    }
    return true;
  }

  // [RC62] Shared Precision Geo-Navigation helpers for Bing Maps Business Finder
  function getGeoNav() {
    return (typeof globalThis !== 'undefined' && globalThis.XpiderCruiserGeoNav) ||
      (typeof window !== 'undefined' && window.XpiderCruiserGeoNav) || null;
  }

  function readBingGeoCoords(win) {
    const geo = getGeoNav();
    const w = win || (typeof window !== 'undefined' ? window : null);
    if (!geo || !w || !w.location) return null;
    return geo.parseGeoCoordsFromUrl(w.location.href, {
      viewportHeightPx: Number(w.innerHeight) || 700,
      viewportWidthPx: Number(w.innerWidth) || 900
    });
  }

  function findBingMapCanvas(doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || typeof d.querySelectorAll !== 'function') return null;
    let best = null;
    let bestArea = 0;
    const canvases = Array.from(d.querySelectorAll('canvas'));
    for (const c of canvases) {
      if (!c || typeof c.getBoundingClientRect !== 'function') continue;
      const r = c.getBoundingClientRect();
      const area = (r.width || 0) * (r.height || 0);
      if (r.width >= 300 && r.height >= 200 && area > bestArea) {
        bestArea = area;
        best = c;
      }
    }
    return best;
  }

  function getBingSpeedTimings(cruiser) {
    const geo = getGeoNav();
    const sm = (cruiser && Number.isFinite(Number(cruiser.speedMult))) ? Number(cruiser.speedMult) : 1.0;
    if (geo && typeof geo.computeSpeedTimings === 'function') {
      return geo.computeSpeedTimings(sm);
    }
    const clamped = Math.max(0.1, Math.min(3.0, sm));
    return {
      speedMult: clamped,
      sectorDelayMs: Math.round(Math.max(800, Math.min(25000, 4000 / clamped))),
      emptyDelayMs: Math.round(Math.max(450, Math.min(7000, 1200 / clamped))),
      escapeStepDelayMs: Math.round(Math.max(250, Math.min(2500, 550 / clamped))),
      escapeSouthDelayMs: Math.round(Math.max(350, Math.min(3000, 750 / clamped))),
      postMoveSettleMs: Math.round(Math.max(450, Math.min(2800, 900 / clamped))),
      bingMoveWaitMs: Math.round(Math.max(600, Math.min(12000, 1800 / clamped)))
    };
  }

  function getBingMoveWaitMs(cruiser) {
    return getBingSpeedTimings(cruiser).bingMoveWaitMs;
  }

  function getBingLockedTargetZoom(cruiser, lat) {
    const geo = getGeoNav();
    if (!cruiser) return 12.5;
    if (cruiser.zoomLockEnabled && geo && typeof geo.scaleIndexToTargetZoom === 'function') {
      const refLat = Number.isFinite(Number(lat))
        ? Number(lat)
        : ((cruiser.lastValidCoords && cruiser.lastValidCoords.lat) || (cruiser.originCoords && cruiser.originCoords.lat) || 40.7);
      cruiser.targetZoom = geo.scaleIndexToTargetZoom(cruiser.zoomLockScaleIndex, refLat);
    }
    return cruiser.targetZoom;
  }

  async function enforceBingZoomLock(cruiser, reasonLabel = 'drag') {
    const geo = getGeoNav();
    if (!cruiser || !cruiser.zoomLockEnabled || !geo || typeof geo.enforceLockedZoomInPlace !== 'function') {
      return { adjusted: false, direction: 'NONE', steps: 0 };
    }
    const cur = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
    if (!cur) return { adjusted: false, direction: 'NONE', steps: 0 };
    const tz = getBingLockedTargetZoom(cruiser, cur.lat);
    const tol = geo.ZOOM_LOCK_TOLERANCE || 0.55;
    if (Math.abs(cur.zoom - tz) <= tol) {
      return { adjusted: false, direction: 'NONE', steps: 0, beforeZoom: cur.zoom, afterZoom: cur.zoom, targetZoom: tz, withinTolerance: true };
    }
    const preset = typeof geo.getZoomLockScalePreset === 'function' ? geo.getZoomLockScalePreset(cruiser.zoomLockScaleIndex) : { label: `${tz.toFixed(1)}z` };
    if (cruiser.hud && typeof cruiser.hud.update === 'function') {
      cruiser.hud.update({ status: `🔒 줌 유지 보정 (${preset.label})...` });
    }
    const res = await geo.enforceLockedZoomInPlace(
      typeof document !== 'undefined' ? document : null,
      typeof window !== 'undefined' ? window : null,
      tz,
      'bing',
      (ms) => (typeof cruiser.sleep === 'function' ? cruiser.sleep(ms) : new Promise((r) => setTimeout(r, ms))),
      () => Boolean(cruiser.active),
      { toleranceZ: tol }
    );
    if (res && res.adjusted && typeof cruiser._diag === 'function') {
      cruiser._diag('ZOOM_LOCK_ENFORCED', 'OK', {
        reason: reasonLabel,
        scaleLabel: preset.label,
        scaleIndex: cruiser.zoomLockScaleIndex,
        direction: res.direction,
        steps: res.steps,
        beforeZoom: Number((res.beforeZoom || 0).toFixed(2)),
        afterZoom: Number((res.afterZoom || 0).toFixed(2)),
        targetZoom: Number(tz.toFixed(2))
      });
    }
    return res;
  }

  function initBingGeoNavState(cruiser, opts = {}) {
    if (!cruiser) return null;
    const geo = getGeoNav();
    if (opts.zoomLockEnabled !== undefined) {
      cruiser.zoomLockEnabled = Boolean(opts.zoomLockEnabled);
    } else if (cruiser.zoomLockEnabled === undefined) {
      cruiser.zoomLockEnabled = true;
    }
    if (opts.zoomLockScaleIndex !== undefined && Number.isFinite(Number(opts.zoomLockScaleIndex))) {
      cruiser.zoomLockScaleIndex = (geo && typeof geo.clampZoomLockIndex === 'function')
        ? geo.clampZoomLockIndex(opts.zoomLockScaleIndex)
        : Math.max(0, Math.min(20, Math.round(Number(opts.zoomLockScaleIndex))));
    } else if (cruiser.zoomLockScaleIndex === undefined) {
      cruiser.zoomLockScaleIndex = 1; // 1마일 default
    }
    const startCoords = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
    cruiser.speedTimings = getBingSpeedTimings(cruiser);
    cruiser.baseDelay = cruiser.speedTimings.bingMoveWaitMs;
    cruiser.originCoords = startCoords ? Object.assign({}, startCoords) : null;
    cruiser.lastValidCoords = startCoords ? Object.assign({}, startCoords) : null;
    const canvas = findBingMapCanvas(typeof document !== 'undefined' ? document : null);
    const cw = (canvas && canvas.getBoundingClientRect) ? (canvas.getBoundingClientRect().width || 800) : 800;
    if (geo && cruiser.originCoords) {
      if (cruiser.zoomLockEnabled && typeof geo.scaleIndexToTargetZoom === 'function') {
        cruiser.targetZoom = geo.scaleIndexToTargetZoom(cruiser.zoomLockScaleIndex, cruiser.originCoords.lat);
      } else {
        const idealZ = geo.idealZoomForStepMiles(cruiser.stepSize || 9.0, cruiser.originCoords.lat, cw);
        cruiser.targetZoom = (cruiser.originCoords.zoom < idealZ - 1.8) ? idealZ : cruiser.originCoords.zoom;
      }
      cruiser.geoBounds = geo.createGeoBounds(cruiser.originCoords, cruiser.rangeMiles || 5, cruiser.stepSize || 9.0);
    } else {
      cruiser.targetZoom = (cruiser.zoomLockEnabled && geo && typeof geo.scaleIndexToTargetZoom === 'function')
        ? geo.scaleIndexToTargetZoom(cruiser.zoomLockScaleIndex, 40.7)
        : (startCoords ? startCoords.zoom : 13);
      cruiser.geoBounds = null;
    }
    return cruiser.geoBounds;
  }

  function applyBingLiveConfig(cruiser, cfg = {}) {
    if (!cruiser) return null;
    const geo = getGeoNav();
    if (cfg.range !== undefined && Number.isFinite(Number(cfg.range))) {
      cruiser.rangeMiles = Math.max(1, Math.min(500, Number(cfg.range)));
    }
    if (cfg.stepSize !== undefined && Number.isFinite(Number(cfg.stepSize))) {
      cruiser.stepSize = Math.max(0.5, Math.min(30, Number(cfg.stepSize)));
    }
    if (cfg.speedMult !== undefined && Number.isFinite(Number(cfg.speedMult))) {
      cruiser.speedMult = Math.max(0.1, Math.min(3.0, Number(cfg.speedMult)));
    }
    if (cfg.zoomLockEnabled !== undefined) {
      cruiser.zoomLockEnabled = Boolean(cfg.zoomLockEnabled);
    }
    if (cfg.zoomLockScaleIndex !== undefined && Number.isFinite(Number(cfg.zoomLockScaleIndex))) {
      cruiser.zoomLockScaleIndex = (geo && typeof geo.clampZoomLockIndex === 'function')
        ? geo.clampZoomLockIndex(cfg.zoomLockScaleIndex)
        : Math.max(0, Math.min(20, Math.round(Number(cfg.zoomLockScaleIndex))));
    }
    cruiser.speedTimings = getBingSpeedTimings(cruiser);
    cruiser.baseDelay = cruiser.speedTimings.bingMoveWaitMs;
    cruiser.maxSteps = Math.max(1, Math.ceil((cruiser.rangeMiles || 5) / Math.max(0.5, cruiser.stepSize || 9.0)));
    if (cfg.emptySkipThreshold !== undefined && cruiser.scanline) {
      const k = Math.max(2, Math.min(5, Math.round(Number(cfg.emptySkipThreshold) || 3)));
      cruiser.scanline.emptySkipThreshold = k;
      ensureBingObstacleController(cruiser);
    }
    getBingLockedTargetZoom(cruiser);
    if (geo && cruiser.originCoords) {
      cruiser.geoBounds = geo.createGeoBounds(cruiser.originCoords, cruiser.rangeMiles, cruiser.stepSize);
    }
    const preset = (geo && typeof geo.getZoomLockScalePreset === 'function') ? geo.getZoomLockScalePreset(cruiser.zoomLockScaleIndex) : { label: '1마일' };
    if (typeof cruiser._diag === 'function') {
      cruiser._diag('CRUISER_CONFIG_LIVE_UPDATED', 'OK', {
        range: cruiser.rangeMiles,
        stepSize: cruiser.stepSize,
        speedMult: cruiser.speedMult,
        zoomLockEnabled: Boolean(cruiser.zoomLockEnabled),
        zoomLockScaleIndex: cruiser.zoomLockScaleIndex,
        zoomLockLabel: preset.label,
        targetZoom: cruiser.targetZoom ? Number(cruiser.targetZoom.toFixed(2)) : null,
        bingMoveWaitMs: cruiser.speedTimings.bingMoveWaitMs
      });
    }
    return {
      rangeMiles: cruiser.rangeMiles,
      stepSize: cruiser.stepSize,
      speedMult: cruiser.speedMult,
      zoomLockEnabled: Boolean(cruiser.zoomLockEnabled),
      zoomLockScaleIndex: cruiser.zoomLockScaleIndex,
      targetZoom: cruiser.targetZoom,
      bingMoveWaitMs: cruiser.speedTimings.bingMoveWaitMs
    };
  }

  function checkBingGeoBoundary(cruiser) {
    const geo = getGeoNav();
    const cur = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
    if (!cruiser || !geo || !cur) {
      return { hitRowBoundary: false, hitSouthComplete: false, outOfHardFence: false, curCoords: cur };
    }
    if (!cruiser.originCoords) {
      initBingGeoNavState(cruiser);
    }
    if (!cruiser.geoBounds) {
      return { hitRowBoundary: false, hitSouthComplete: false, outOfHardFence: false, curCoords: cur };
    }
    return Object.assign(geo.checkGeoBoundary(cur, cruiser.geoBounds, cruiser.dirX), { curCoords: cur });
  }

  async function dispatchBingDragPx(cruiser, canvas, dx, dy) {
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    const padX = Math.max(40, Math.min(100, Math.round(rect.width * 0.12)));
    const padY = Math.max(40, Math.min(100, Math.round(rect.height * 0.14)));
    let startX = Math.round(rect.left + rect.width * 0.50);
    let startY = Math.round(rect.top + rect.height * 0.50);
    if (dx < 0) startX = Math.round(Math.min(rect.right - padX, rect.left + rect.width * 0.50 + Math.abs(dx) * 0.45));
    else if (dx > 0) startX = Math.round(Math.max(rect.left + padX, rect.left + rect.width * 0.50 - Math.abs(dx) * 0.45));
    if (dy < 0) startY = Math.round(Math.min(rect.bottom - padY, rect.top + rect.height * 0.50 + Math.abs(dy) * 0.45));
    else if (dy > 0) startY = Math.round(Math.max(rect.top + padY, rect.top + rect.height * 0.50 - Math.abs(dy) * 0.45));

    const dragTarget = (typeof document.elementFromPoint === 'function' && document.elementFromPoint(startX, startY)) || canvas;
    const mkMouse = (type, x, y, buttons, mx, my) => new MouseEvent(type, {
      bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, movementX: mx, movementY: my, button: 0, buttons
    });
    const mkPtr = (type, x, y, buttons, mx, my) => (typeof PointerEvent === 'function')
      ? new PointerEvent(type, { bubbles: true, cancelable: true, view: window, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y, screenX: x, screenY: y, movementX: mx, movementY: my, button: 0, buttons })
      : null;
    const fire = (pType, mType, x, y, buttons, mx = 0, my = 0) => {
      const pe = mkPtr(pType, x, y, buttons, mx, my);
      if (pe) dragTarget.dispatchEvent(pe);
      dragTarget.dispatchEvent(mkMouse(mType, x, y, buttons, mx, my));
    };

    fire('pointerdown', 'mousedown', startX, startY, 1, 0, 0);
    const steps = 10;
    let prevX = startX, prevY = startY;
    for (let s = 1; s <= steps && cruiser.active; s++) {
      const frac = s / steps;
      const curX = Math.round(startX + dx * frac);
      const curY = Math.round(startY + dy * frac);
      fire('pointermove', 'mousemove', curX, curY, 1, curX - prevX, curY - prevY);
      prevX = curX; prevY = curY;
      await cruiser.sleep(24);
    }
    fire('pointerup', 'mouseup', Math.round(startX + dx), Math.round(startY + dy), 0, 0, 0);
    return true;
  }

  async function recoverBingFromTeleport(cruiser, beforeCoords, afterCoords, anomaly) {
    const geo = getGeoNav();
    const anchor = (cruiser && (cruiser.lastValidCoords || beforeCoords || cruiser.originCoords)) || null;
    if (cruiser && typeof cruiser._diag === 'function') {
      cruiser._diag('CAMERA_TELEPORT_BLOCKED', 'RECOVERING', {
        reason: anomaly && anomaly.reason,
        jumpMiles: anomaly ? Number(anomaly.jumpMiles.toFixed(2)) : 0,
        distFromOriginMiles: anomaly ? Number(anomaly.distFromOriginMiles.toFixed(2)) : 0
      });
    }
    if (cruiser && cruiser.hud && typeof cruiser.hud.update === 'function') {
      cruiser.hud.update({ status: '🛡️ 텔레포트 차단 — 원위치 복귀 중' });
    }
    try {
      if (typeof window !== 'undefined' && window.history && typeof window.history.back === 'function') {
        window.history.back();
        await cruiser.sleep(1400);
        const afterBack = readBingGeoCoords(window);
        if (afterBack && anchor && geo && geo.haversineMiles(anchor, afterBack) <= Math.max((cruiser.stepSize || 5) * 3 + 15, 25)) {
          if (cruiser.targetZoom && (cruiser.targetZoom - afterBack.zoom) >= 1.2) {
            await geo.restoreMapZoomInPlace(document, window, cruiser.targetZoom, 'bing', (ms) => cruiser.sleep(ms), () => cruiser.active);
          }
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  async function performBingCalibratedDrag(cruiser, isSouth, dirX) {
    const geo = getGeoNav();
    const canvas = findBingMapCanvas(typeof document !== 'undefined' ? document : null);
    if (!canvas) return false;
    // [RC63] Enforce locked map scale BEFORE computing drag pixels so drag calibration always matches locked zoom!
    if (cruiser && cruiser.zoomLockEnabled) {
      await enforceBingZoomLock(cruiser, 'pre_drag');
      if (!cruiser.active) return false;
    }
    let startCoords = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
    if (startCoords && !cruiser.originCoords) initBingGeoNavState(cruiser);
    const stepMiles = Math.max(0.5, Math.min(30, Number(cruiser.stepSize) || 5.0));

    if (!geo || !startCoords) {
      const r = canvas.getBoundingClientRect();
      const dx = isSouth ? 0 : (dirX >= 0 ? -Math.round(r.width * 0.35) : Math.round(r.width * 0.35));
      const dy = isSouth ? -Math.round(r.height * 0.35) : 0;
      return await dispatchBingDragPx(cruiser, canvas, dx, dy);
    }

    const rect = canvas.getBoundingClientRect();
    let plan = geo.computeDragPlanForStepMiles({
      stepMiles,
      lat: startCoords.lat,
      zoom: startCoords.zoom,
      canvasWidth: rect.width,
      canvasHeight: rect.height,
      isSouth: Boolean(isSouth),
      dirX
    });

    // Only auto-zoom-in when Zoom Lock is OFF (when Zoom Lock is ON, honor user's chosen scale strictly!)
    if (!cruiser.zoomLockEnabled && plan.zoomTooFarOut) {
      await geo.restoreMapZoomInPlace(document, window, plan.recommendedZoom, 'bing', (ms) => cruiser.sleep(ms), () => cruiser.active);
      if (!cruiser.active) return false;
      const zc = readBingGeoCoords(window);
      if (zc) {
        startCoords = zc;
        cruiser.targetZoom = Math.max(cruiser.targetZoom || zc.zoom, zc.zoom);
        plan = geo.computeDragPlanForStepMiles({
          stepMiles,
          lat: startCoords.lat,
          zoom: startCoords.zoom,
          canvasWidth: rect.width,
          canvasHeight: rect.height,
          isSouth: Boolean(isSouth),
          dirX
        });
      }
    }

    let curCoords = startCoords;
    let totalMoved = 0;
    let moved = false;
    const maxSub = Math.max(1, Math.min(geo.MAX_SUB_DRAGS || 8, plan.subDragCount + 2));

    for (let s = 0; s < maxSub && cruiser.active; s++) {
      const rem = Math.max(0.05, stepMiles - totalMoved);
      const sp = geo.computeDragPlanForStepMiles({
        stepMiles: rem,
        lat: curCoords.lat,
        zoom: curCoords.zoom,
        canvasWidth: rect.width,
        canvasHeight: rect.height,
        isSouth: Boolean(isSouth),
        dirX
      });
      await dispatchBingDragPx(cruiser, canvas, sp.dx, sp.dy);
      await cruiser.sleep(420);
      if (!cruiser.active) return false;

      const afterSub = readBingGeoCoords(window);
      if (!afterSub) {
        moved = true;
        break;
      }
      const delta = geo.haversineMiles(curCoords, afterSub);
      if (delta > 0.002) moved = true;
      const anom = geo.detectCameraAnomaly({
        beforeCoords: startCoords,
        afterCoords: afterSub,
        bounds: cruiser.geoBounds,
        targetZoom: cruiser.targetZoom,
        expectedMoveMiles: stepMiles
      });
      if (anom.isTeleport) {
        await recoverBingFromTeleport(cruiser, startCoords, afterSub, anom);
        return false;
      }
      curCoords = afterSub;
      totalMoved = geo.haversineMiles(startCoords, curCoords);
      if (totalMoved >= stepMiles * 0.88) break;
    }

    if (moved && cruiser.zoomLockEnabled && cruiser.active) {
      await enforceBingZoomLock(cruiser, 'post_drag');
      const postLock = readBingGeoCoords(window);
      if (postLock) curCoords = postLock;
    }

    if (moved && curCoords) {
      cruiser.lastValidCoords = Object.assign({}, curCoords);
    }
    return moved;
  }

  function recordBingActualMoveDistance(cruiser, beforeCoords, fallbackIfNoCoords = false) {
    const geo = getGeoNav();
    const afterCoords = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
    if (!cruiser) return { actualMiles: 0, teleported: false, afterCoords };
    if (geo && beforeCoords && afterCoords) {
      const anom = geo.detectCameraAnomaly({
        beforeCoords,
        afterCoords,
        bounds: cruiser.geoBounds,
        targetZoom: cruiser.targetZoom,
        expectedMoveMiles: cruiser.stepSize || 5.0
      });
      if (anom.isTeleport) {
        return { actualMiles: 0, teleported: true, anomaly: anom, afterCoords };
      }
      const mi = geo.haversineMiles(beforeCoords, afterCoords);
      cruiser.totalDistance = (cruiser.totalDistance || 0) + mi;
      cruiser.lastValidCoords = Object.assign({}, afterCoords);
      return { actualMiles: mi, teleported: false, afterCoords };
    }
    if (fallbackIfNoCoords) {
      const step = Math.max(0.5, Number(cruiser.stepSize) || 5.0);
      cruiser.totalDistance = (cruiser.totalDistance || 0) + step;
      return { actualMiles: step, teleported: false, afterCoords };
    }
    return { actualMiles: 0, teleported: false, afterCoords };
  }

  async function guardBingPostSearchCamera(cruiser, beforeCoords) {
    const geo = getGeoNav();
    if (!cruiser || !geo || !beforeCoords) return { teleported: false, zoomRestored: false };
    const afterCoords = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
    if (!afterCoords) return { teleported: false, zoomRestored: false };
    const lockedZ = getBingLockedTargetZoom(cruiser, afterCoords.lat);
    const anom = geo.detectCameraAnomaly({
      beforeCoords,
      afterCoords,
      bounds: cruiser.geoBounds,
      targetZoom: lockedZ,
      expectedMoveMiles: 0,
      zoomLockEnabled: Boolean(cruiser.zoomLockEnabled)
    });
    if (anom.isTeleport) {
      await recoverBingFromTeleport(cruiser, beforeCoords, afterCoords, anom);
      return { teleported: true, zoomRestored: false, anomaly: anom };
    }
    if (anom.isZoomDrift) {
      await geo.enforceLockedZoomInPlace(document, window, lockedZ || beforeCoords.zoom, 'bing', (ms) => cruiser.sleep(ms), () => cruiser.active);
      const restored = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
      if (restored) cruiser.lastValidCoords = Object.assign({}, restored);
      return { teleported: false, zoomRestored: true };
    }
    cruiser.lastValidCoords = Object.assign({}, afterCoords);
    return { teleported: false, zoomRestored: false };
  }

  async function performBingFastEscapeMove(cruiser, sendMessageSafe, isSouth, dirX) {
    const before = typeof cruiser._mapCenterSig === 'function' ? cruiser._mapCenterSig() : null;
    const beforeCoords = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
    const dragged = await performBingCalibratedDrag(cruiser, !!isSouth, dirX);
    if (!cruiser.active) return { moved: false, aborted: true, actualMiles: 0 };
    const afterDrag = typeof cruiser._mapCenterSig === 'function' ? cruiser._mapCenterSig() : null;
    if (dragged && before && afterDrag && afterDrag !== before) {
      const rec = recordBingActualMoveDistance(cruiser, beforeCoords, false);
      return { moved: !rec.teleported, teleported: rec.teleported, actualMiles: rec.actualMiles };
    }
    if (typeof sendMessageSafe === 'function') {
      if (isSouth) {
        sendMessageSafe({ action: 'reverseAndMoveSouth', newDirection: dirX, cruiserDir: dirX });
      } else {
        sendMessageSafe({ action: 'performHardwareMove', direction: 'HORIZONTAL', cruiserDir: dirX });
      }
    }
    await cruiser.sleep(420);
    if (!cruiser.active) return { moved: false, aborted: true, actualMiles: 0 };
    if (typeof cruiser._confirmMapMoved === 'function') {
      const ack = await cruiser._confirmMapMoved(before, 3500, { isSouth: !!isSouth, dirX });
      const rec = ack && ack.confirmed ? recordBingActualMoveDistance(cruiser, beforeCoords, false) : { actualMiles: 0, teleported: false };
      return { moved: Boolean(ack && ack.confirmed && !rec.teleported), error: ack && ack.error, actualMiles: rec.actualMiles };
    }
    return { moved: true, actualMiles: 0 };
  }

  async function handleBingEmptySector({ cruiser, scraper, sendMessageSafe }) {
    const ctrl = ensureBingObstacleController(cruiser);
    if (!ctrl) return { action: 'FALLBACK_LEGACY' };
    const obsApi = (typeof globalThis !== 'undefined' && globalThis.XpiderObstacleEscape) || null;
    const stepRes = ctrl.onEmptyConfirmed();
    const curDirLabel = cruiser.dirX >= 0 ? 'EAST' : 'WEST';
    const curLeads = scraper && scraper.processedUrls ? Math.max(0, scraper.processedUrls.size - (cruiser.leadsAtStart || 0)) : 0;

    if (stepRes.action === 'CONTINUE_ROW') {
      if (cruiser.hud && typeof cruiser.hud.update === 'function') {
        cruiser.hud.update({ status: `🌊 빈 구역 (${stepRes.consecutiveEmpty}/${stepRes.threshold}) — 이동 중` });
      }
      if (typeof sendMessageSafe === 'function') {
        sendMessageSafe({
          action: 'cruiserUpdate',
          data: {
            direction: curDirLabel,
            distance: cruiser.totalDistance || 0,
            newLeads: curLeads,
            status: `빈 구역 (${stepRes.consecutiveEmpty}/${stepRes.threshold}) — 이동 중`
          }
        });
      }
      return { action: 'CONTINUE_LOOP' };
    }

    if (stepRes.action !== 'START_OBSTACLE_ESCAPE') {
      return { action: 'CONTINUE_LOOP' };
    }

    if (typeof cruiser._diag === 'function') {
      cruiser._diag('OBSTACLE_ESCAPE_START', 'OK', {
        phase: 'START',
        cycleNumber: stepRes.cycleNumber,
        maxCycles: stepRes.maxCycles,
        sameDirMoves: stepRes.sameDirMoves,
        nextLineMoves: stepRes.nextLineMoves
      });
    }

    const bTimings = getBingSpeedTimings(cruiser);
    const escRes = await ctrl.executeEscapeCycle({
      isActive: () => Boolean(cruiser.active),
      getDirection: () => cruiser.dirX,
      flipDirection: () => {
        cruiser.dirX *= -1;
        cruiser.targetSteps = 0;
        cruiser.currentXSteps = 0;
        cruiser.lineSteps = 0;
        cruiser.currentYSteps = (cruiser.currentYSteps || 0) + 1;
        return cruiser.dirX;
      },
      moveHorizontal: async (dir) => {
        cruiser.currentXSteps = (cruiser.currentXSteps || 0) + 1;
        cruiser.lineSteps = (cruiser.lineSteps || 0) + 1;
        return await performBingFastEscapeMove(cruiser, sendMessageSafe, false, dir);
      },
      moveSouth: async (newDir) => {
        return await performBingFastEscapeMove(cruiser, sendMessageSafe, true, newDir);
      },
      searchAndCheckLeads: async () => {
        const preSearchCoords = readBingGeoCoords(typeof window !== 'undefined' ? window : null);
        if (scraper && typeof scraper.clickSearchThisArea === 'function') {
          try { scraper.clickSearchThisArea(); } catch (_) {}
        }
        triggerBingAreaRefresh(document, window, { aggressive: true, allowSearchSubmit: true });
        await cruiser.sleep(2000);
        if (!cruiser.active) return { hasLeads: false, aborted: true };
        const guard = await guardBingPostSearchCamera(cruiser, preSearchCoords);
        if (guard && guard.teleported) {
          return { hasLeads: false, count: 0, teleported: true };
        }
        let found = false;
        if (typeof cruiser.checkResultsWithTimeout === 'function') {
          found = Boolean(await cruiser.checkResultsWithTimeout());
        }
        if (!cruiser.active) return { hasLeads: false, aborted: true };
        if (found) return { hasLeads: true, count: 1 };
        const o = typeof cruiser._observeViewport === 'function' ? cruiser._observeViewport(true, null) : { listingCount: 0, captchaDetected: false };
        if (o.captchaDetected) return { hasLeads: false, blocked: true, reason: 'CAPTCHA_BLOCKED' };
        return { hasLeads: Number(o.listingCount || 0) > 0, count: Number(o.listingCount || 0) };
      },
      onProgress: (p) => {
        const nl = scraper && scraper.processedUrls ? Math.max(0, scraper.processedUrls.size - (cruiser.leadsAtStart || 0)) : 0;
        if (cruiser.hud && typeof cruiser.hud.update === 'function') {
          cruiser.hud.update({ status: p.status, direction: p.direction, distance: cruiser.totalDistance || 0, newLeads: nl });
        }
        if (typeof sendMessageSafe === 'function') {
          sendMessageSafe({
            action: 'cruiserUpdate',
            data: { direction: p.direction, distance: cruiser.totalDistance || 0, newLeads: nl, status: p.status }
          });
        }
      },
      sleep: (ms) => cruiser.sleep(ms),
      stepDelayMs: bTimings.escapeStepDelayMs,
      southDelayMs: bTimings.escapeSouthDelayMs
    });

    if (!cruiser.active || escRes.outcome === 'STOPPED') {
      return { action: 'BREAK_LOOP' };
    }
    if (escRes.outcome === 'BLOCKED') {
      if (cruiser.hud) cruiser.hud.update({ status: '⛔ ' + (escRes.reason || 'BLOCKED') });
      cruiser.stop(escRes.reason || 'BLOCKED');
      return { action: 'BREAK_LOOP' };
    }
    if (escRes.outcome === 'MOVE_FAILED') {
      if (cruiser.hud) cruiser.hud.update({ status: '⚠️ MAP_MOVE_TIMEOUT' });
      cruiser.stop('MAP_MOVE_TIMEOUT');
      return { action: 'BREAK_LOOP' };
    }
    if (escRes.outcome === 'LEADS_FOUND_SAME_DIR' || escRes.outcome === 'LEADS_FOUND_NEXT_LINE') {
      cruiser.oceanCount = 0;
      cruiser.consecutiveWaitLoading = 0;
      if (typeof cruiser._diag === 'function') {
        cruiser._diag('OBSTACLE_ESCAPE_OK', 'OK', { phase: 'END', outcome: escRes.outcome, cycleNumber: escRes.cycleNumber });
      }
      return { action: 'HARVEST_NOW' };
    }
    if (escRes.outcome === 'OBSTACLE_PAUSE_REQUIRED') {
      cruiser.paused = true;
      const dirLabel = cruiser.dirX >= 0 ? 'EAST' : 'WEST';
      const totalLeads = scraper && scraper.processedUrls ? scraper.processedUrls.size : 0;
      if (cruiser.hud && typeof cruiser.hud.update === 'function') {
        cruiser.hud.update({ status: `⚠️ 장애물 발견 — 일시 정지 (${escRes.failedCycles}/${escRes.maxCycles})`, direction: dirLabel });
      }
      if (typeof cruiser._diag === 'function') {
        cruiser._diag('OBSTACLE_DETECTED_PAUSED', 'PAUSED', {
          phase: 'INFO',
          failedCycles: escRes.failedCycles,
          maxCycles: escRes.maxCycles,
          totalLeads
        });
      }
      if (typeof sendMessageSafe === 'function') {
        sendMessageSafe({
          action: 'cruiserUpdate',
          data: {
            obstaclePaused: true,
            obstacleTitle: '⚠️ 장애물 발견',
            obstacleMessage: `빈 구역(${ctrl.emptySkipThreshold}회) → 동일방향 ${ctrl.sameDirMoves}회 → 남쪽+방향반전 ${ctrl.nextLineMoves}회 회피 탐색을 ${escRes.failedCycles}회 연속 시도했으나 리드를 찾지 못해 일시 정지했습니다.`,
            failedCycles: escRes.failedCycles,
            maxCycles: escRes.maxCycles,
            direction: dirLabel,
            distance: cruiser.totalDistance || 0,
            newLeads: Math.max(0, totalLeads - (cruiser.leadsAtStart || 0)),
            status: '⚠️ 장애물 발견 — 일시 정지'
          }
        });
      }

      const pauseDecision = await new Promise((resolve) => {
        cruiser._resolveObstaclePause = resolve;
        if (obsApi && typeof obsApi.showObstaclePopupModal === 'function' && typeof document !== 'undefined') {
          obsApi.showObstaclePopupModal(document, {
            appName: 'Bing Maps Business Finder',
            failedCycles: escRes.failedCycles,
            maxCycles: escRes.maxCycles,
            emptySkipThreshold: ctrl.emptySkipThreshold,
            sameDirMoves: ctrl.sameDirMoves,
            nextLineMoves: ctrl.nextLineMoves,
            totalLeads,
            onResume: () => resumeBingCruiserFromObstacle(cruiser, scraper, sendMessageSafe),
            onStop: () => cruiser.stop('STOPPED_BY_USER')
          });
        }
      });

      if (pauseDecision !== 'RESUME' || !cruiser.active) {
        return { action: 'BREAK_LOOP' };
      }
      // Resumed by user at new map location -> re-anchor origin bounds & scan!
      initBingGeoNavState(cruiser);
      if (scraper && typeof scraper.clickSearchThisArea === 'function') {
        try { scraper.clickSearchThisArea(); } catch (_) {}
      }
      triggerBingAreaRefresh(document, window, { aggressive: true, allowSearchSubmit: true });
      await cruiser.sleep(2000);
      if (!cruiser.active) return { action: 'BREAK_LOOP' };
      if (typeof cruiser.checkResultsWithTimeout === 'function' && await cruiser.checkResultsWithTimeout()) {
        return { action: 'HARVEST_NOW' };
      }
      return { action: 'CONTINUE_LOOP' };
    }

    // CYCLE_FAILED_CONTINUE_SCAN -> keep scanning on new scanline (honoring speedMult)
    await cruiser.sleep(bTimings.emptyDelayMs);
    return { action: 'CONTINUE_LOOP' };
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
    decideWaitLoadingRecovery,
    ensureBingObstacleController,
    clearBingObstaclePause,
    resumeBingCruiserFromObstacle,
    handleBingEmptySector,
    readBingGeoCoords,
    getBingSpeedTimings,
    getBingMoveWaitMs,
    getBingLockedTargetZoom,
    enforceBingZoomLock,
    initBingGeoNavState,
    applyBingLiveConfig,
    checkBingGeoBoundary,
    performBingCalibratedDrag,
    recordBingActualMoveDistance,
    guardBingPostSearchCamera,
    recoverBingFromTeleport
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
