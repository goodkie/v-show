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

  async function performBingFastEscapeMove(cruiser, sendMessageSafe, isSouth, dirX) {
    const before = typeof cruiser._mapCenterSig === 'function' ? cruiser._mapCenterSig() : null;
    if (typeof sendMessageSafe === 'function') {
      if (isSouth) {
        sendMessageSafe({ action: 'reverseAndMoveSouth', newDirection: dirX, cruiserDir: dirX });
      } else {
        sendMessageSafe({ action: 'performHardwareMove', direction: 'HORIZONTAL', cruiserDir: dirX });
      }
    }
    await cruiser.sleep(320);
    if (!cruiser.active) return { moved: false, aborted: true };
    const afterHw = typeof cruiser._mapCenterSig === 'function' ? cruiser._mapCenterSig() : null;
    if (!afterHw || afterHw === before) {
      if (typeof cruiser._performInPageCanvasDrag === 'function') {
        const dragged = await cruiser._performInPageCanvasDrag(!!isSouth, dirX);
        if (dragged) await cruiser.sleep(420);
      }
    }
    if (!cruiser.active) return { moved: false, aborted: true };
    const afterDrag = typeof cruiser._mapCenterSig === 'function' ? cruiser._mapCenterSig() : null;
    if (before && afterDrag && afterDrag !== before) {
      return { moved: true };
    }
    if (typeof cruiser._confirmMapMoved === 'function') {
      const ack = await cruiser._confirmMapMoved(before, 2500, { isSouth: !!isSouth, dirX });
      return { moved: Boolean(ack && ack.confirmed), error: ack && ack.error };
    }
    return { moved: true };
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
        cruiser.totalDistance = (cruiser.totalDistance || 0) + (cruiser.stepSize || 9.0);
        cruiser.currentXSteps = (cruiser.currentXSteps || 0) + 1;
        cruiser.lineSteps = (cruiser.lineSteps || 0) + 1;
        return await performBingFastEscapeMove(cruiser, sendMessageSafe, false, dir);
      },
      moveSouth: async (newDir) => {
        cruiser.totalDistance = (cruiser.totalDistance || 0) + (cruiser.stepSize || 9.0);
        return await performBingFastEscapeMove(cruiser, sendMessageSafe, true, newDir);
      },
      searchAndCheckLeads: async () => {
        if (scraper && typeof scraper.clickSearchThisArea === 'function') {
          try { scraper.clickSearchThisArea(); } catch (_) {}
        }
        triggerBingAreaRefresh(document, window, { aggressive: true, allowSearchSubmit: true });
        await cruiser.sleep(2200);
        if (!cruiser.active) return { hasLeads: false, aborted: true };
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
      stepDelayMs: 320,
      southDelayMs: 450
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
      // Resumed by user at new map location -> trigger immediate search & harvest if populated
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

    // CYCLE_FAILED_CONTINUE_SCAN -> keep scanning on new scanline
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
    handleBingEmptySector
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
