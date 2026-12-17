/**
 * XPIDER GMaps Business Finder — AutoCruiser Pro Scanline Engine & Lead Capture Reliability (RC55 · MV3 CSP-Safe)
 *
 * Fixes & Upgrades (non-destructive companion module loaded before content.js):
 *  1. Empty-Sector Skip (Ocean / River / Mountain / Barren Terrain -> Auto Next Scanline):
 *     - Ported deterministic ScanlineController (matching BingMaps BM-002 contract):
 *       distinguishes HAS_RESULTS, EMPTY_CONFIRMED, LOADING, BLOCKED, MOVE_NOT_CONFIRMED.
 *     - Configurable threshold K (2..5, default 3) from Side Panel slider.
 *     - Removes broken GMaps `targetSteps` blind-return suppression and fixes missing `direction *= -1`
 *       serpentine flip on normal range-end row advances.
 *     - Detects explicit Google Maps "No results" / "Zoom out" / empty settled feed / dramatic
 *       auto-zoom-out barren fallback -> advances ONCE south + flips horizontal direction (EAST <-> WEST).
 *  2. Auto-Lead Capture Reliability During Map Cruising:
 *     - Prevents Place Detail pane clicks (`_detailQueue`) from hijacking map coordinates or replacing
 *       `div[role="feed"]` while AutoCruiser is active; automatically closes obstructing detail panes
 *       before dragging/searching.
 *     - 4-tier bulletproof Google Maps area-search refresh:
 *       (a) auto-enables "Update results when map moves" / "지도를 움직이면 결과 업데이트" checkbox if visible,
 *       (b) text + case-insensitive jsaction + aria-label scan for "Search this area" / "이 지역 검색",
 *       (c) post-drag settle retry,
 *       (d) search-box re-submit fallback when feed stays stale after confirmed map movement.
 *     - Fixes 1-5 result sectors being silently skipped when `feed.scrollHeight <= feed.clientHeight`.
 *     - Removes global `processedIds.size >= 500` premature stop cap (uses bounded per-sector cap instead).
 *     - Defers competing MutationObserver/autopilot timers to the active Cruiser loop and filters
 *       out `#xpider-hud` self-mutations.
 *  3. Session Metadata Caching for Default Export Filenames (`gmap-<query>-<location>-<MMDDYY>`).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.XpiderGmapsCruiserEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  const SESSION_META_KEY = 'xpider_gmaps_session_meta_v1';
  const EMPTY_SKIP_STORAGE_KEY = 'xpider_gmaps_empty_skip_k_v1';
  const DEFAULT_SKIP_THRESHOLD = 3;
  const MIN_SKIP_THRESHOLD = 2;
  const MAX_SKIP_THRESHOLD = 5;
  const MAX_SECTOR_SCRAPE_MS = 22000;
  const MAX_SECTOR_SCROLL_ROUNDS = 28;

  const SEARCH_AREA_TEXT_RE = /search\s+this\s+area|redo\s+search|이\s*지역\s*검색|현\s*지도에서\s*검색|이\s*지역에서.*검색|rechercher\s+dans\s+cette\s+zone|in\s+diesem\s+bereich\s+suchen|buscar\s+en\s+esta\s+zona|このエリアを検索/i;
  const AUTO_UPDATE_CHECKBOX_RE = /update\s+results\s+when\s+map\s+moves|지도를\s*움직이면\s*결과\s*업데이트|지도를\s*이동할\s*때\s*결과\s*업데이트|지도\s*이동\s*시\s*자동\s*검색/i;
  const NO_RESULTS_TEXT_RE = /no\s+results\s+found|google\s+maps\s+can['’]t\s+find|no\s+places\s+found|zoom\s+out\s+to\s+see|try\s+zooming\s+out|결과를\s*찾을\s*수\s*없|검색\s*결과가\s*없|검색결과가\s*없|결과가\s*없|이\s*지역에.*결과.*없|축소하여.*결과|aucun\s+r[eé]sultat|keine\s+ergebnisse|no\s+hay\s+resultados|検索結果が見つかりません/i;
  const CAPTCHA_OR_BLOCK_RE = /unusual\s+traffic|our\s+systems\s+have\s+detected|are\s+you\s+a\s+robot|verify\s+you\s+are\s+human|비정상적인\s*트래픽|로봇이\s*아닙니다/i;
  const DETAIL_BACK_OR_CLOSE_RE = /^(back|back\s+to\s+results|close|뒤로|결과로\s*돌아가기|검색결과로\s*돌아가기|닫기)$/i;
  const CARD_SELECTORS = [
    'div[role="article"]',
    '.Nv2PK',
    '.THOPZb',
    '.CpccDe',
    '.Nv2Ybe',
    '.THS69c',
    '.VkpSff',
    '.hQ9O4b'
  ];

  function clampSkipThreshold(k) {
    const n = Number(k);
    if (!Number.isFinite(n)) return DEFAULT_SKIP_THRESHOLD;
    return Math.max(MIN_SKIP_THRESHOLD, Math.min(MAX_SKIP_THRESHOLD, Math.round(n)));
  }

  function isElementVisible(el) {
    if (!el) return false;
    try {
      if (el.disabled) return false;
      if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
      if (typeof el.getBoundingClientRect === 'function') {
        const r = el.getBoundingClientRect();
        if (r && r.width > 0 && r.height > 0) return true;
      }
      if (el.offsetParent !== undefined && el.offsetParent !== null) return true;
      if (el.offsetWidth > 0 || el.offsetHeight > 0) return true;
    } catch (_) {}
    return false;
  }

  function isInternalXpiderMutation(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      const t = m && m.target;
      if (!t) return false;
      const inHud = (t.id === 'xpider-hud') ||
        (typeof t.closest === 'function' && Boolean(t.closest('#xpider-hud, #xpider-unauthorized-overlay, [data-xpider-internal="1"]')));
      if (!inHud) return false;
    }
    return true;
  }

  function parseMapCoordsFromUrl(urlStr) {
    const m = String(urlStr || '').match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)z/);
    if (!m) return null;
    return { lat: parseFloat(m[1]), lng: parseFloat(m[2]), zoom: parseFloat(m[3]) };
  }

  function parseGmapsSearchQueryFromUrl(urlStr) {
    try {
      const s = String(urlStr || '');
      const m = s.match(/\/maps\/search\/([^/@?#]+)/i);
      if (m && m[1]) {
        return decodeURIComponent(m[1].replace(/\+/g, ' ')).trim();
      }
      const u = new URL(s);
      const q = (u.searchParams.get('q') || '').trim();
      if (q) return q;
    } catch (_) {}
    return '';
  }

  function getActiveSearchQuery(doc, win) {
    try {
      if (doc && typeof doc.querySelector === 'function') {
        const inp = doc.querySelector('#searchboxinput, input[name="q"], input[role="combobox"][aria-label*="Search" i], input[role="combobox"][aria-label*="검색"]');
        if (inp && typeof inp.value === 'string' && inp.value.trim()) {
          return inp.value.trim();
        }
      }
    } catch (_) {}
    const fromUrl = parseGmapsSearchQueryFromUrl(win && win.location ? win.location.href : '');
    if (fromUrl) return fromUrl;
    try {
      const title = String((doc && doc.title) || '')
        .replace(/\s*[-–|]\s*Google\s*(?:Maps|지도).*$/i, '')
        .trim();
      if (title && !/^google\s*(?:maps|지도)$/i.test(title)) return title;
    } catch (_) {}
    return '';
  }

  function captureGmapsSessionMeta(doc, win, fallbackQuery) {
    const url = (win && win.location && win.location.href) ? String(win.location.href) : '';
    const title = (doc && doc.title) ? String(doc.title) : '';
    const rawQuery = getActiveSearchQuery(doc, win) || String(fallbackQuery || '').trim();
    let query = rawQuery;
    let location = '';
    if (rawQuery) {
      const prep = rawQuery.match(/^(.+?)\s+(?:in|near|around)\s+(.+)$/i);
      if (prep && prep[1].trim() && prep[2].trim()) {
        query = prep[1].trim();
        location = prep[2].trim();
      } else if (rawQuery.includes(',')) {
        const parts = rawQuery.split(',').map((p) => p.trim()).filter(Boolean);
        if (parts.length >= 2) {
          query = parts[0];
          location = parts[1];
        }
      }
    }
    const meta = {
      platform: 'gmap',
      query,
      location,
      rawQuery,
      url,
      title,
      updatedAt: Date.now()
    };
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
        if (meta.query || meta.location) {
          chrome.storage.local.set({ [SESSION_META_KEY]: meta }, () => { void (chrome.runtime && chrome.runtime.lastError); });
        }
      }
    } catch (_) {}
    return meta;
  }

  function getPlaceCardElements(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    const seen = new Set();
    const out = [];
    const primary = doc.querySelectorAll(CARD_SELECTORS.join(','));
    for (let i = 0; i < primary.length; i++) {
      const el = primary[i];
      if (!el || seen.has(el)) continue;
      if (el.querySelector && el.querySelector('a.hfpxzc, a[href*="/maps/place/"]')) {
        seen.add(el);
        out.push(el);
      }
    }
    if (out.length === 0) {
      const links = doc.querySelectorAll('a.hfpxzc, a[href*="/maps/place/"]');
      for (let i = 0; i < links.length; i++) {
        const a = links[i];
        const card = (a.closest && (a.closest('div[role="article"], .Nv2PK, .THOPZb, .CpccDe') || a.parentElement)) || a;
        if (card && !seen.has(card)) {
          seen.add(card);
          out.push(card);
        }
      }
    }
    return out;
  }

  function snapshotVisibleCardSignatures(doc) {
    const cards = getPlaceCardElements(doc);
    const sigs = [];
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      const a = c.querySelector ? c.querySelector('a.hfpxzc, a[href*="/maps/place/"]') : null;
      const href = (a && a.href) ? String(a.href).split('?')[0] : '';
      const name = (
        (c.querySelector && (c.querySelector('.fontHeadlineSmall')?.innerText || c.querySelector('.qBF1Pd')?.innerText)) ||
        (c.getAttribute && c.getAttribute('aria-label')) ||
        ''
      ).trim();
      const key = href || name;
      if (key) sigs.push(key);
    }
    return sigs;
  }

  function areCardSignaturesIdentical(beforeSigs, afterSigs) {
    if (!Array.isArray(beforeSigs) || !Array.isArray(afterSigs)) return false;
    if (beforeSigs.length === 0 || beforeSigs.length !== afterSigs.length) return false;
    for (let i = 0; i < beforeSigs.length; i++) {
      if (beforeSigs[i] !== afterSigs[i]) return false;
    }
    return true;
  }

  function clickElementClean(el, win) {
    if (!el) return false;
    const view = win || (typeof window !== 'undefined' ? window : undefined);
    try {
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, view, button: 0, buttons: 1, pointerType: 'mouse', isPrimary: true }));
        el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, view, button: 0, buttons: 0, pointerType: 'mouse', isPrimary: true }));
      }
    } catch (_) {}
    try {
      ['mousedown', 'mouseup', 'click'].forEach((type) => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view, button: 0 }));
      });
    } catch (_) {}
    try {
      if (typeof el.click === 'function') el.click();
    } catch (_) {}
    return true;
  }

  /**
   * Ensures a single Place Detail pane is NOT hiding the search results feed (crucial when Chrome Side Panel
   * narrows the Google Maps viewport so clicking a place card replaces div[role="feed"]).
   */
  function ensureSearchFeedOpen(doc, win) {
    if (!doc || typeof doc.querySelector !== 'function') return { closedDetail: false, method: null };
    const feed = doc.querySelector('div[role="feed"]');
    const feedVisible = Boolean(feed && isElementVisible(feed));
    const detailH1 = doc.querySelector('h1.DUwDvf');
    const detailVisible = Boolean(detailH1 && isElementVisible(detailH1));
    const url = (win && win.location && win.location.href) ? String(win.location.href) : '';
    const isPlaceUrl = /\/maps\/place\//i.test(url);

    if (!detailVisible && !isPlaceUrl) {
      return { closedDetail: false, method: null };
    }
    // If feed is already visible alongside detail pane AND not a full-replace /maps/place/ hijack, still close
    // the detail overlay cleanly so map center isn't anchored to the single place pin.
    const buttons = Array.from(doc.querySelectorAll('button, [role="button"]'));
    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i];
      if (!isElementVisible(btn)) continue;
      const aria = String((btn.getAttribute && btn.getAttribute('aria-label')) || '').trim();
      const txt = String(btn.innerText || btn.textContent || '').trim();
      const jsact = String((btn.getAttribute && btn.getAttribute('jsaction')) || '').toLowerCase();
      // Back to results button (preferred when feed is hidden!)
      if (/back\s+to\s+results|결과로\s*돌아가기|검색결과로\s*돌아가기/i.test(aria) ||
          /back\s+to\s+results|결과로\s*돌아가기|검색결과로\s*돌아가기/i.test(txt) ||
          jsact.includes('backtoresults')) {
        clickElementClean(btn, win);
        return { closedDetail: true, method: 'back_to_results' };
      }
    }
    if (!feedVisible || detailVisible) {
      for (let i = 0; i < buttons.length; i++) {
        const btn = buttons[i];
        if (!isElementVisible(btn)) continue;
        const aria = String((btn.getAttribute && btn.getAttribute('aria-label')) || '').trim();
        const jsact = String((btn.getAttribute && btn.getAttribute('jsaction')) || '').toLowerCase();
        // Close button inside detail pane (avoid closing the search box clear 'X' by checking it's not inside #searchbox)
        const inSearchBox = typeof btn.closest === 'function' && Boolean(btn.closest('#searchbox, form'));
        if (inSearchBox) continue;
        if (DETAIL_BACK_OR_CLOSE_RE.test(aria) && (jsact.includes('close') || jsact.includes('back') || !feedVisible || (detailH1 && btn.closest && btn.closest('div[role="main"]') === detailH1.closest('div[role="main"]')))) {
          clickElementClean(btn, win);
          return { closedDetail: true, method: 'detail_close_button' };
        }
      }
    }
    return { closedDetail: false, method: null };
  }

  /**
   * 4-Tier Bulletproof Google Maps Area Search Trigger:
   *  1. Auto-enable "Update results when map moves" checkbox if visible and unchecked.
   *  2. Click "Search this area" / "이 지역 검색" button via CSS selectors OR text/aria/jsaction scan.
   *  3. Optional fallback: re-submit query via search box button / Enter when map moved and no button appeared.
   */
  function triggerGmapsAreaRefresh(doc, win, opts = {}) {
    if (!doc || typeof doc.querySelector !== 'function') {
      return { triggered: false, method: 'NO_DOCUMENT' };
    }

    // Tier 0: Detect / enable "Update results when map moves" checkbox if present
    let checkboxEnabled = false;
    let autoUpdateAlreadyOn = false;
    try {
      const checkCandidates = Array.from(doc.querySelectorAll('input[type="checkbox"], button[role="checkbox"], [role="checkbox"]'));
      for (let i = 0; i < checkCandidates.length; i++) {
        const cb = checkCandidates[i];
        if (!isElementVisible(cb)) continue;
        const label = String(
          (cb.getAttribute && cb.getAttribute('aria-label')) ||
          (cb.parentElement && (cb.parentElement.innerText || cb.parentElement.textContent)) ||
          ''
        ).trim();
        if (!AUTO_UPDATE_CHECKBOX_RE.test(label)) continue;
        const isChecked = cb.checked === true || (cb.getAttribute && cb.getAttribute('aria-checked') === 'true');
        if (!isChecked) {
          clickElementClean(cb, win);
          checkboxEnabled = true;
        } else {
          autoUpdateAlreadyOn = true;
        }
        break;
      }
    } catch (_) {}

    // Tier 1: Direct selector match (case-insensitive jsaction + known classes + aria-label)
    const directSelectors = [
      'button[jsaction*="searchthisarea" i]',
      'button[jsaction*="redosearch" i]',
      'button[aria-label*="Search this area" i]',
      'button[aria-label*="이 지역 검색"]',
      'button[aria-label*="현 지도에서 검색"]',
      'button.NlVald',
      'button.X69Czc'
    ];
    for (let i = 0; i < directSelectors.length; i++) {
      let el = null;
      try { el = doc.querySelector(directSelectors[i]); } catch (_) {}
      if (!el || !isElementVisible(el)) continue;
      let rectTop = 0;
      try { rectTop = el.getBoundingClientRect ? el.getBoundingClientRect().top : 0; } catch (_) {}
      if (rectTop < 280) {
        clickElementClean(el, win);
        return { triggered: true, method: 'button_selector', label: String(el.innerText || el.getAttribute('aria-label') || directSelectors[i]).trim(), checkboxEnabled };
      }
    }

    // Tier 2: Visible text & attribute scan across all buttons in top map band (resilient to Google Maps obfuscated class rotations)
    try {
      const allButtons = Array.from(doc.querySelectorAll('button, [role="button"]'));
      for (let i = 0; i < allButtons.length; i++) {
        const btn = allButtons[i];
        if (!isElementVisible(btn)) continue;
        const txt = String(btn.innerText || btn.textContent || '').trim();
        const aria = String((btn.getAttribute && btn.getAttribute('aria-label')) || '').trim();
        const jsact = String((btn.getAttribute && btn.getAttribute('jsaction')) || '');
        const matched = SEARCH_AREA_TEXT_RE.test(txt) || SEARCH_AREA_TEXT_RE.test(aria) || /searchthisarea|redosearch/i.test(jsact);
        if (!matched) continue;
        let rectTop = 0;
        try { rectTop = btn.getBoundingClientRect ? btn.getBoundingClientRect().top : 0; } catch (_) {}
        if (rectTop >= 0 && rectTop <= 320) {
          clickElementClean(btn, win);
          return { triggered: true, method: 'button_text_scan', label: txt || aria || 'search_this_area', checkboxEnabled };
        }
      }
    } catch (_) {}

    if (checkboxEnabled) {
      return { triggered: true, method: 'auto_update_checkbox', label: 'update_results_when_map_moves', checkboxEnabled: true };
    }
    if (autoUpdateAlreadyOn && !opts.aggressive) {
      return { triggered: true, method: 'auto_update_already_enabled', label: 'auto_update_on', checkboxEnabled: false };
    }

    // Tier 3: Search-box re-submit fallback (ONLY when explicitly allowed and search query doesn't hard-pin a distant city)
    if (opts.allowSearchBoxFallback) {
      try {
        const inp = doc.querySelector('#searchboxinput, input[name="q"], input[role="combobox"]');
        const fallbackQuery = String(opts.fallbackQuery || '').trim();
        const curVal = inp && typeof inp.value === 'string' ? inp.value.trim() : '';
        const queryToUse = curVal || fallbackQuery;
        // Avoid re-submitting a city-pinned query like "restaurant in Manhattan" when aggressive=false because
        // Google Maps might snap the camera back to Manhattan; strip the " in <loc>" qualifier only if aggressive=true.
        const hasPinnedLoc = /\s+(?:in|near|around)\s+/i.test(queryToUse);
        if (inp && queryToUse && (!hasPinnedLoc || opts.aggressive)) {
          let effectiveQuery = queryToUse;
          if (hasPinnedLoc && opts.aggressive) {
            effectiveQuery = queryToUse.replace(/\s+(?:in|near|around)\s+.+$/i, '').trim() || queryToUse;
          }
          if (inp.value !== effectiveQuery) {
            inp.value = effectiveQuery;
            try { inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
          }
          const searchBtn = doc.querySelector('#searchbox-searchbutton, button[aria-label="Search" i], button[aria-label="검색"], button[jsaction*="searchbox.search" i]');
          if (searchBtn && isElementVisible(searchBtn)) {
            clickElementClean(searchBtn, win);
            return { triggered: true, method: 'searchbox_button', label: effectiveQuery, checkboxEnabled: false };
          }
          try { if (typeof inp.focus === 'function') inp.focus(); } catch (_) {}
          try {
            inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
            inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          } catch (_) {}
          return { triggered: true, method: 'searchbox_enter', label: effectiveQuery, checkboxEnabled: false };
        }
      } catch (_) {}
    }

    return { triggered: false, method: 'NONE', checkboxEnabled: false };
  }

  /**
   * Observes the current Google Maps DOM viewport cleanly into deterministic fields for classifyViewportState().
   */
  function observeGmapsViewport(doc, win, ctx = {}) {
    const moveConfirmed = ctx.moveConfirmed !== false;
    const moveError = ctx.moveError || null;
    const beforeZoom = Number.isFinite(ctx.beforeZoom) ? ctx.beforeZoom : null;
    const afterCoords = parseMapCoordsFromUrl(win && win.location ? win.location.href : '');
    const afterZoom = afterCoords ? afterCoords.zoom : null;

    if (!doc || typeof doc.querySelector !== 'function') {
      return { moveConfirmed, moveError, settled: false, isLoading: true, listingCount: 0, listingContainerPresent: false, explicitNoResults: false, captchaDetected: false };
    }

    const bodyText = String((doc.body && doc.body.innerText) || '');
    const captchaDetected = CAPTCHA_OR_BLOCK_RE.test(bodyText) || /\/sorry\//i.test(String((win && win.location && win.location.href) || ''));
    const cards = getPlaceCardElements(doc);
    const feed = doc.querySelector('div[role="feed"], .m6QErb.DxyBCb.klm67c, div[aria-label*="Results for" i], div[aria-label*="결과"]');
    const sidebarMain = doc.querySelector('div[role="main"]');
    const sidebarText = String((feed && feed.innerText) || (sidebarMain && sidebarMain.innerText) || bodyText.slice(0, 2000));

    // Check visible loading spinners/progressbars inside the sidebar/page
    const loaders = doc.querySelectorAll('.qjESne, .loading-spinner, [role="progressbar"], .Ip09S');
    let isLoading = false;
    for (let i = 0; i < loaders.length; i++) {
      if (isElementVisible(loaders[i])) {
        isLoading = true;
        break;
      }
    }

    const explicitNoResults = NO_RESULTS_TEXT_RE.test(sidebarText);
    const listingCount = cards.length;
    const listingContainerPresent = Boolean(feed || sidebarMain);

    // Detect Google Maps dramatic auto-zoom-out (happens over vast oceans/mountains when local area is empty
    // and Maps silently zooms out 2+ levels to pull distant mainland results!)
    const autoZoomedOutBarren = Boolean(
      beforeZoom !== null && afterZoom !== null &&
      (beforeZoom - afterZoom) >= 1.8 &&
      ctx.freshCardsInSector === 0
    );

    // Only treat unclicked area-search as "still loading" if the button is visibly waiting in the DOM
    let unclickedSearchBtn = false;
    try {
      const btns = Array.from(doc.querySelectorAll('button, [role="button"]'));
      for (let i = 0; i < btns.length; i++) {
        const b = btns[i];
        if (!isElementVisible(b)) continue;
        const t = String(b.innerText || b.textContent || '').trim();
        const a = String((b.getAttribute && b.getAttribute('aria-label')) || '').trim();
        const j = String((b.getAttribute && b.getAttribute('jsaction')) || '');
        if (SEARCH_AREA_TEXT_RE.test(t) || SEARCH_AREA_TEXT_RE.test(a) || /searchthisarea|redosearch/i.test(j)) {
          unclickedSearchBtn = true;
          break;
        }
      }
    } catch (_) {}

    const searchBtnStillUnclicked = Boolean(unclickedSearchBtn && ctx.searchTriggered === false && listingCount === 0 && !explicitNoResults);

    return {
      moveConfirmed,
      moveError,
      captchaDetected,
      privacyBlocked: Boolean(ctx.privacyBlocked),
      authBlocked: Boolean(ctx.authBlocked),
      mapError: Boolean(ctx.mapError),
      isLoading: isLoading || searchBtnStillUnclicked,
      settled: !isLoading && !searchBtnStillUnclicked,
      listingCount: autoZoomedOutBarren ? 0 : listingCount,
      listingContainerPresent,
      explicitNoResults: explicitNoResults || autoZoomedOutBarren,
      autoZoomedOutBarren
    };
  }

  /**
   * Pure deterministic viewport classifier (parity with BingMaps ScanlineController BM-002).
   */
  function classifyViewportState(obs = {}) {
    if (!obs.moveConfirmed) {
      return { classification: 'MOVE_NOT_CONFIRMED', contributesToEmptySkip: false, reason: obs.moveError || 'MOVE_NOT_CONFIRMED' };
    }
    if (obs.privacyBlocked || obs.captchaDetected || obs.authBlocked || obs.mapError) {
      const why = obs.privacyBlocked ? 'PRIVACY_BLOCKED'
        : obs.captchaDetected ? 'CAPTCHA_BLOCKED'
        : obs.authBlocked ? 'AUTH_BLOCKED'
        : 'MAP_ERROR_BLOCKED';
      return { classification: 'BLOCKED', contributesToEmptySkip: false, reason: why };
    }
    if (obs.isLoading || !obs.settled) {
      return { classification: 'LOADING', contributesToEmptySkip: false, reason: 'VIEWPORT_STILL_LOADING' };
    }
    const count = Math.max(0, Number(obs.listingCount) || 0);
    if (count > 0 && !obs.explicitNoResults) {
      return { classification: 'HAS_RESULTS', contributesToEmptySkip: false, reason: 'LISTINGS_FOUND' };
    }
    if (obs.explicitNoResults || obs.listingContainerPresent) {
      return {
        classification: 'EMPTY_CONFIRMED',
        contributesToEmptySkip: true,
        reason: obs.autoZoomedOutBarren
          ? 'GEOGRAPHIC_BARREN_AUTO_ZOOM_OUT'
          : (obs.explicitNoResults ? 'EMPTY_SECTOR_RUN' : 'GEOGRAPHIC_BARREN_UNCERTAIN')
      };
    }
    return { classification: 'LOADING', contributesToEmptySkip: false, reason: 'LISTING_CONTAINER_UNMOUNTED' };
  }

  /**
   * Bounded Serpentine Scanline Controller for GMaps AutoCruiser Pro.
   * Advances ONCE to the next south scanline & flips horizontal direction (EAST <-> WEST)
   * whenever K consecutive confirmed-empty views occur (ocean, river, lake, mountain, barren wilderness).
   */
  function createScanlineController(options = {}) {
    const emptySkipThreshold = clampSkipThreshold(options.emptySkipThreshold);
    const stepSizeMiles = Math.max(0.5, Number(options.stepSizeMiles) || 5.0);
    const rangeMiles = Math.max(stepSizeMiles, Number(options.rangeMiles) || 25.0);
    const rowWidthSteps = Math.max(2, Number(options.rowWidthSteps) || Math.max(2, Math.ceil(rangeMiles / stepSizeMiles)));
    const maxRows = Math.max(4, Number(options.maxRows) || Math.min(80, Math.max(12, Math.ceil(rangeMiles / stepSizeMiles) * 2)));
    const maxSkipCount = Math.max(2, Number(options.maxSkipCount) || Math.min(maxRows, 24));
    const maxSkipDistanceMiles = Math.max(stepSizeMiles * 4, Number(options.maxSkipDistanceMiles) || (maxRows * stepSizeMiles * 2));
    const maxSkipDurationMs = Math.max(60000, Number(options.maxSkipDurationMs) || 3600000);

    const state = {
      rowIndex: 0,
      stepIndex: 0,
      dirX: 1, // 1 = EAST, -1 = WEST
      consecutiveEmptyConfirmed: 0,
      totalSkips: 0,
      skippedDistanceMiles: 0,
      startedAtMs: Date.now(),
      lastSkippedRow: -1,
      skippedRows: [],
      completed: false
    };

    function getCheckpoint() {
      return Object.assign({}, state, {
        emptySkipThreshold,
        rowWidthSteps,
        maxRows,
        skippedRows: state.skippedRows.slice()
      });
    }

    function evaluateStep(obs = {}, nowMs = Date.now()) {
      const cls = classifyViewportState(obs);

      if (cls.classification === 'HAS_RESULTS') {
        state.consecutiveEmptyConfirmed = 0;
        return {
          action: 'PROCESS_RESULTS',
          classification: cls.classification,
          reason: cls.reason,
          consecutiveEmptyConfirmed: 0,
          threshold: emptySkipThreshold,
          checkpoint: getCheckpoint()
        };
      }

      if (cls.classification === 'BLOCKED') {
        return {
          action: 'HALT_BLOCKED',
          classification: cls.classification,
          reason: cls.reason,
          consecutiveEmptyConfirmed: state.consecutiveEmptyConfirmed,
          threshold: emptySkipThreshold,
          checkpoint: getCheckpoint()
        };
      }

      if (cls.classification === 'MOVE_NOT_CONFIRMED') {
        return {
          action: 'HALT_MOVE_UNCONFIRMED',
          classification: cls.classification,
          reason: cls.reason,
          consecutiveEmptyConfirmed: state.consecutiveEmptyConfirmed,
          threshold: emptySkipThreshold,
          checkpoint: getCheckpoint()
        };
      }

      if (cls.classification === 'LOADING') {
        return {
          action: 'WAIT_LOADING',
          classification: cls.classification,
          reason: cls.reason,
          consecutiveEmptyConfirmed: state.consecutiveEmptyConfirmed,
          threshold: emptySkipThreshold,
          checkpoint: getCheckpoint()
        };
      }

      // EMPTY_CONFIRMED
      state.consecutiveEmptyConfirmed++;

      if (state.consecutiveEmptyConfirmed < emptySkipThreshold) {
        return {
          action: 'CONTINUE_ROW',
          classification: 'EMPTY_CONFIRMED',
          reason: cls.reason,
          consecutiveEmptyConfirmed: state.consecutiveEmptyConfirmed,
          threshold: emptySkipThreshold,
          checkpoint: getCheckpoint()
        };
      }

      // Threshold K reached -> enforce bounds & anti-oscillation guard before advancing ONCE to next scanline
      const elapsedMs = Math.max(0, nowMs - state.startedAtMs);
      if (state.lastSkippedRow === state.rowIndex) {
        return {
          action: 'STOP_BOUND_REACHED',
          classification: 'EMPTY_CONFIRMED',
          reason: 'ANTI_OSCILLATION_ROW_ALREADY_SKIPPED',
          checkpoint: getCheckpoint()
        };
      }
      if (state.totalSkips >= maxSkipCount ||
          state.skippedDistanceMiles + stepSizeMiles > maxSkipDistanceMiles ||
          elapsedMs > maxSkipDurationMs ||
          state.rowIndex + 1 >= maxRows) {
        state.completed = true;
        return {
          action: 'STOP_BOUND_REACHED',
          classification: 'EMPTY_CONFIRMED',
          reason: state.rowIndex + 1 >= maxRows ? 'MAX_SCANLINES_REACHED' : 'SKIP_BOUND_REACHED',
          checkpoint: getCheckpoint()
        };
      }

      const skippedRow = state.rowIndex;
      const skipReason = cls.reason;
      state.skippedRows.push({
        rowIndex: skippedRow,
        stepIndex: state.stepIndex,
        consecutiveEmpty: state.consecutiveEmptyConfirmed,
        reason: skipReason,
        at: new Date(nowMs).toISOString()
      });
      state.lastSkippedRow = skippedRow;
      state.totalSkips++;
      state.skippedDistanceMiles += stepSizeMiles;
      state.rowIndex++;
      state.stepIndex = 0;
      state.dirX *= -1; // Serpentine flip for next scanline (EAST <-> WEST)
      state.consecutiveEmptyConfirmed = 0;

      return {
        action: 'ADVANCE_NEXT_SCANLINE',
        classification: 'EMPTY_CONFIRMED',
        reason: skipReason,
        fromRowIndex: skippedRow,
        toRowIndex: state.rowIndex,
        newDirection: state.dirX,
        threshold: emptySkipThreshold,
        checkpoint: getCheckpoint()
      };
    }

    function noteNormalRowAdvance() {
      state.rowIndex++;
      state.stepIndex = 0;
      state.dirX *= -1; // Serpentine flip on normal range-end south turn too!
      state.consecutiveEmptyConfirmed = 0;
      if (state.rowIndex >= maxRows) state.completed = true;
      return getCheckpoint();
    }

    return {
      emptySkipThreshold,
      rowWidthSteps,
      maxRows,
      getCheckpoint,
      evaluateStep,
      noteNormalRowAdvance
    };
  }

  /**
   * Attaches RC55 upgrades cleanly onto the live GMaps `scraper` and `cruiser` instances in content.js.
   */
  function attachRuntime({ scraper, cruiser, sendToXpider, sleep }) {
    if (!scraper || !cruiser) return false;
    if (cruiser.__xpiderRc55Attached) return true;
    cruiser.__xpiderRc55Attached = true;

    const diagLog = (scope, event, detail) => {
      try {
        if (typeof sendToXpider === 'function') {
          sendToXpider({ action: 'APPEND_PRECISION_DEBUG_LOG', scope, event, detail });
        }
      } catch (_) {}
    };

    // 1. Upgrade scraper._bindObservers to ignore #xpider-hud self-mutations
    const origBindObservers = scraper._bindObservers ? scraper._bindObservers.bind(scraper) : null;
    scraper._bindObservers = function () {
      const root =
        document.querySelector('div[role="main"]') ||
        document.querySelector('div.m6QErb.W67uab') ||
        document.body;
      if (this.rootObserver) {
        try { this.rootObserver.disconnect(); } catch (_) {}
      }
      this.rootObserver = new MutationObserver((mutations) => {
        if (isInternalXpiderMutation(mutations)) return;
        this._rebindFeedObserver();
      });
      if (root) this.rootObserver.observe(root, { childList: true, subtree: true });
      this._rebindFeedObserver();
    };

    // 2. Defer competing auto-scroll & autopilot timers while AutoCruiser owns the loop
    const origRebindFeed = scraper._rebindFeedObserver ? scraper._rebindFeedObserver.bind(scraper) : null;
    scraper._rebindFeedObserver = function () {
      if (!this.active) return;
      const feed = this._getFeed();
      if (!feed || feed === this._lastFeed) return;
      this._lastFeed = feed;
      if (this.feedObserver) {
        try { this.feedObserver.disconnect(); } catch (_) {}
      }
      this.feedObserver = new MutationObserver((mutations) => {
        if (isInternalXpiderMutation(mutations)) return;
        this._onFeedChanged();
      });
      this.feedObserver.observe(feed, { childList: true, subtree: true });
      // Scrape immediately on new feed bind; only trigger standalone waitUntilFinished if cruiser is NOT running
      this._scrapeCards();
      if (!this.collecting && !cruiser.active) {
        setTimeout(() => {
          if (this.active && !this.collecting && !cruiser.active) {
            this.waitUntilFinished();
          }
        }, 1800);
      }
    };

    scraper._onFeedChanged = function () {
      if (!this.active) return;
      this._scrapeCards();
      if (this.active && !this.collecting && !cruiser.active) {
        clearTimeout(this._scrollDebounce);
        this._scrollDebounce = setTimeout(() => {
          if (this.active && !this.collecting && !cruiser.active) {
            this.waitUntilFinished();
          }
        }, 1500);
      }
    };

    scraper._startAutopilot = function () {
      clearInterval(this._autopilotTimer);
      this._autopilotTimer = setInterval(() => {
        if (!this.active || this.collecting || cruiser.active) return;
        this.forceSearchThisArea({ allowSearchBoxFallback: false });
      }, 3000);
    };

    // 3. Upgrade _scrapeCards: wider card detection + skip destructive detail-pane clicks during active cruising
    scraper._scrapeCards = function () {
      if (!this.active) return 0;
      const cards = getPlaceCardElements(document);
      let newCount = 0;

      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        const data = this._extractCardData(card);
        if (!data) continue;
        newCount++;
        this.totalLeads++;
        sendToXpider({ action: 'foundBusiness', data });
        // CRITICAL RC55 FIX: Never click into Place Detail panes during active AutoCruiser!
        // Clicking cards mid-cruise navigates URL to /maps/place/..., pans the camera away from the
        // grid cell, and unmounts div[role="feed"] on side-panel-width viewports (causing 0 leads forever).
        if (!cruiser.active && (data.website === 'N/A' || data.phone === 'N/A') && !this.enrichedIds.has(data.placeId)) {
          this.enrichedIds.add(data.placeId);
          this._detailQueue.push({ card, data });
        }
      }

      if (newCount > 0) {
        captureGmapsSessionMeta(document, window, cruiser.searchQuery);
        console.log(`[SCRAPER-RC55] +${newCount} new leads (session total: ${this.totalLeads})`);
        sendToXpider({ action: 'cruiserUpdate', data: { newLeads: this.totalLeads } });
      }
      if (!cruiser.active && this._detailQueue.length > 0 && !this._drainingDetails && !this.collecting) {
        setTimeout(() => {
          if (this.active && !cruiser.active && !this._drainingDetails) this._drainDetailQueue();
        }, 250);
      }
      return newCount;
    };

    // 4. Upgrade forceSearchThisArea to 4-tier bulletproof refresh
    scraper.forceSearchThisArea = async function (opts = {}) {
      ensureSearchFeedOpen(document, window);
      const res = triggerGmapsAreaRefresh(document, window, opts);
      if (res && res.triggered) {
        diagLog('CRUISER', 'AREA_SEARCH_TRIGGERED', { method: res.method, label: res.label || '' });
        return true;
      }
      return false;
    };

    // 5. Upgrade waitUntilFinished: ALWAYS scrape visible cards even on 1-5 item non-scrollable feeds,
    //    remove global 500-lead cap, add bounded 22s per-sector cap, and never prematurely skip due to stale _detectEmptyZone
    scraper.waitUntilFinished = async function () {
      if (this.collecting) return { scrapedThisSector: 0, visibleCards: 0, skippedBusy: true };
      this.collecting = true;
      const startTotal = this.totalLeads;
      const sectorT0 = Date.now();

      try {
        if (cruiser.active && cruiser.hud) {
          cruiser.hud.update({ status: 'COLLECTING...' });
        }

        // ALWAYS scrape immediately visible cards FIRST (fixes 1-5 lead sectors where feed has no scrollbar!)
        this._scrapeCards();
        if (!cruiser.active && this._detailQueue.length > 0) {
          await this._drainDetailQueue();
        }

        let container = null;
        for (let i = 0; i < 6 && this.active; i++) {
          container = this._getScrollContainer() || this._getFeed();
          if (container) break;
          await sleep(400);
        }

        if (!container) {
          // Still perform one final card sweep before returning
          this._scrapeCards();
          return {
            scrapedThisSector: this.totalLeads - startTotal,
            visibleCards: getPlaceCardElements(document).length,
            noContainer: true
          };
        }

        try { if (typeof container.focus === 'function') container.focus(); } catch (_) {}

        let lastHeight = container.scrollHeight || 0;
        let lastCount = this.processedIds.size;
        let stagnant = 0;
        let round = 0;

        while (this.active && round < MAX_SECTOR_SCROLL_ROUNDS) {
          if (Date.now() - sectorT0 > MAX_SECTOR_SCRAPE_MS) {
            console.log('[SCRAPER-RC55] Per-sector time cap (22s) reached — advancing cleanly.');
            break;
          }
          round++;

          this._scrapeCards();
          if (!cruiser.active && this._detailQueue.length > 0) {
            await this._drainDetailQueue();
          }
          if (!this.active) break;

          // If container fits all cards without scrolling (e.g. 1-5 rural businesses), one extra scrape is sufficient
          const scrollable = (container.scrollHeight || 0) > (container.clientHeight || 0) + 16;
          if (!scrollable) {
            if (round >= 2) break;
            await sleep(600);
            continue;
          }

          const step = Math.max((container.clientHeight || 600) * 0.82, 550);
          try { container.dispatchEvent(new WheelEvent('wheel', { deltaY: step, bubbles: true })); } catch (_) {}
          try {
            if (typeof container.scrollBy === 'function') container.scrollBy({ top: step, behavior: 'smooth' });
            else container.scrollTop = (container.scrollTop || 0) + step;
          } catch (_) {}
          try { container.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true })); } catch (_) {}

          await sleep(900);
          if (!this.active) break;

          this._scrapeCards();
          if (!cruiser.active && this._detailQueue.length > 0) {
            await this._drainDetailQueue();
          }

          if (this._isEndOfList(container)) {
            console.log('[SCRAPER-RC55] End of sector list reached.');
            break;
          }

          const h = container.scrollHeight || 0;
          const c = this.processedIds.size;
          if (h === lastHeight && c === lastCount) {
            stagnant++;
            const thresh = (getPlaceCardElements(document).length === 0) ? 2 : 3;
            if (stagnant >= thresh) {
              if (getPlaceCardElements(document).length === 0) break;
              try { container.scrollBy({ top: -350, behavior: 'smooth' }); } catch (_) {}
              await sleep(350);
              try { container.scrollBy({ top: 550, behavior: 'smooth' }); } catch (_) {}
              await sleep(900);
              this._scrapeCards();
              if ((container.scrollHeight || 0) === h && this.processedIds.size === lastCount) {
                break;
              }
              stagnant = 0;
            }
          } else {
            stagnant = 0;
          }
          lastHeight = h;
          lastCount = c;
        }

        if (!cruiser.active && this._detailQueue.length > 0) {
          await this._drainDetailQueue();
        }
        return {
          scrapedThisSector: this.totalLeads - startTotal,
          visibleCards: getPlaceCardElements(document).length
        };
      } finally {
        this.collecting = false;
        if (!cruiser.active) {
          sendToXpider({ action: 'scrapingFinished', totalLeads: this.totalLeads });
        }
      }
    };

    // 6. Upgrade MapCruiser with ScanlineController (Empty-Sector Skip), proper serpentine flips, & guaranteed lead capture
    cruiser.start = function (config = {}) {
      if (this.active) return;
      this.active = true;
      this.stepSize = Math.max(0.5, Number(config.stepSize) || 5.0);
      this.range = Math.max(this.stepSize, Number(config.range) || 25);
      this.speedMult = Math.max(0.1, Number(config.speedMult) || 0.3);
      this.emptySkipThreshold = clampSkipThreshold(config.emptySkipThreshold);
      this.dist = 0;
      this.lineSteps = 0;
      this.totalLines = 0;
      this.noResStreak = 0;
      this.targetSteps = 0;
      this.direction = 1;
      this.searchQuery = getActiveSearchQuery(document, window);
      this.scanline = createScanlineController({
        emptySkipThreshold: this.emptySkipThreshold,
        stepSizeMiles: this.stepSize,
        rangeMiles: this.range
      });

      captureGmapsSessionMeta(document, window, this.searchQuery);
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.set({ [EMPTY_SKIP_STORAGE_KEY]: this.emptySkipThreshold }, () => { void (chrome.runtime && chrome.runtime.lastError); });
        }
      } catch (_) {}

      this.hud.create();
      this.hud.update({
        status: `ACTIVE (Skip K=${this.emptySkipThreshold})`,
        direction: 'EAST',
        distance: 0,
        newLeads: scraper?.totalLeads ?? 0,
        streak: `0/${this.emptySkipThreshold}`
      });

      diagLog('CRUISER', 'CRUISER_START_RC55', {
        range: this.range,
        stepSize: this.stepSize,
        speedMult: this.speedMult,
        emptySkipThreshold: this.emptySkipThreshold,
        rowWidthSteps: this.scanline.rowWidthSteps,
        query: this.searchQuery || '(none)'
      });

      sendToXpider({ action: 'startHardwareCruiser', config: Object.assign({}, config, { emptySkipThreshold: this.emptySkipThreshold }) });
      this._loop();
    };

    cruiser._panWithRetry = async function (mode, cruiserDir) {
      let res = await this._panMapNative(mode, cruiserDir);
      if (res && res.moved) return res;
      if (!this.active) return { moved: false, method: 'stopped' };
      // One clean retry after closing any obstructing detail pane
      ensureSearchFeedOpen(document, window);
      await sleep(500);
      if (!this.active) return { moved: false, method: 'stopped' };
      res = await this._panMapNative(mode, cruiserDir);
      return res || { moved: false, method: 'retry_failed' };
    };

    cruiser._loop = async function () {
      console.log(`[CRUISER-RC55] Starting serpentine loop (K=${this.emptySkipThreshold}, rowWidth=${this.scanline.rowWidthSteps})...`);
      let isFirstSector = true;
      let consecutiveMoveFailures = 0;

      while (this.active) {
        const beforeCoords = parseMapCoordsFromUrl(window.location.href);
        const beforeSigs = snapshotVisibleCardSignatures(document);
        let moveConfirmed = true;
        let moveError = null;

        if (!isFirstSector) {
          // Ensure detail pane is closed before dragging
          const closed = ensureSearchFeedOpen(document, window);
          if (closed.closedDetail) {
            diagLog('CRUISER', 'DETAIL_PANE_CLOSED', { method: closed.method });
            await sleep(500);
            if (!this.active) break;
          }

          // Check if current row reached configured exploration width -> serpentine SOUTH + flip!
          if (this.lineSteps >= this.scanline.rowWidthSteps) {
            const cp = this.scanline.noteNormalRowAdvance();
            this.lineSteps = 0;
            this.totalLines++;
            this.direction = cp.dirX;
            const turnDir = this.direction > 0 ? 'EAST' : 'WEST';
            this.hud.update({ status: `⬇ NEXT LINE (${turnDir})`, direction: turnDir, streak: `0/${this.emptySkipThreshold}` });
            diagLog('CRUISER', 'ROW_END_TURN_SOUTH', { row: cp.rowIndex, newDirection: turnDir });
            sendToXpider({ action: 'cruiserUpdate', data: { direction: turnDir, distance: this.dist, newLeads: scraper.totalLeads, status: `Next line (${turnDir})` } });
            const southPan = await this._panWithRetry('REVERSE_SOUTH', this.direction);
            if (!this.active) break;
            if (cp.completed) {
              this.hud.update({ status: '✅ RANGE COMPLETE' });
              diagLog('CRUISER', 'RANGE_COMPLETE', { totalLines: this.totalLines, totalLeads: scraper.totalLeads });
              this.stop();
              break;
            }
            moveConfirmed = Boolean(southPan && southPan.moved);
            moveError = moveConfirmed ? null : 'MAP_MOVE_FAILED_SOUTH';
          } else {
            this.dist += this.stepSize;
            this.lineSteps++;
            const dirLabel = this.direction > 0 ? 'EAST' : 'WEST';
            this.hud.update({ status: `MOVING ${dirLabel}...`, direction: dirLabel });
            const pan = await this._panWithRetry('HORIZONTAL', this.direction);
            if (!this.active) break;
            moveConfirmed = Boolean(pan && pan.moved);
            moveError = moveConfirmed ? null : 'MAP_MOVE_FAILED_HORIZONTAL';
          }

          if (!moveConfirmed) {
            consecutiveMoveFailures++;
            diagLog('ERR', 'MAP_MOVE_FAILED', { consecutive: consecutiveMoveFailures, reason: moveError });
            if (consecutiveMoveFailures >= 3) {
              this.hud.update({ status: '⚠️ MAP_MOVE_FAILED' });
              this.stop();
              break;
            }
            await sleep(1500);
            continue;
          }
          consecutiveMoveFailures = 0;

          // Wait for Google Maps to settle tiles and render "Search this area"
          await sleep(900);
          if (!this.active) break;

          // Trigger area search for the newly moved viewport
          this.hud.update({ status: 'SEARCHING AREA...' });
          let searchTriggered = await scraper.forceSearchThisArea({
            allowSearchBoxFallback: false,
            fallbackQuery: this.searchQuery
          });
          if (!searchTriggered) {
            await sleep(900);
            if (!this.active) break;
            searchTriggered = await scraper.forceSearchThisArea({
              allowSearchBoxFallback: true,
              fallbackQuery: this.searchQuery
            });
          }

          // Wait for search results to load & settle
          await sleep(2000);
          if (!this.active) break;

          // Anti-stale check: if feed cards are 100% identical to pre-move sector, force one aggressive refresh!
          const afterSigs = snapshotVisibleCardSignatures(document);
          if (beforeSigs.length > 0 && areCardSignaturesIdentical(beforeSigs, afterSigs)) {
            diagLog('CRUISER', 'STALE_FEED_DETECTED_RETRY', { cardCount: afterSigs.length });
            this.hud.update({ status: '🔄 REFRESHING LIST...' });
            const retryTriggered = await scraper.forceSearchThisArea({
              allowSearchBoxFallback: true,
              aggressive: true,
              fallbackQuery: this.searchQuery
            });
            if (retryTriggered) {
              searchTriggered = true;
              await sleep(2400);
              if (!this.active) break;
            }
          }

          // Wait for spinner/progressbar to settle before any empty classification
          let obs = observeGmapsViewport(document, window, {
            moveConfirmed,
            moveError,
            beforeZoom: beforeCoords ? beforeCoords.zoom : null,
            searchTriggered,
            freshCardsInSector: Math.max(0, snapshotVisibleCardSignatures(document).filter((s) => !scraper.processedIds.has(s)).length)
          });
          for (let w = 0; w < 5 && obs.isLoading && this.active; w++) {
            await sleep(750);
            obs = observeGmapsViewport(document, window, {
              moveConfirmed,
              moveError,
              beforeZoom: beforeCoords ? beforeCoords.zoom : null,
              searchTriggered,
              freshCardsInSector: Math.max(0, snapshotVisibleCardSignatures(document).filter((s) => !scraper.processedIds.has(s)).length)
            });
          }
          if (!this.active) break;

          const decision = this.scanline.evaluateStep(obs, Date.now());
          this.noResStreak = decision.consecutiveEmptyConfirmed || 0;

          if (decision.action === 'HALT_BLOCKED') {
            this.hud.update({ status: `⛔ ${decision.reason}` });
            diagLog('ERR', 'CRUISER_HALT_BLOCKED', { reason: decision.reason });
            this.stop();
            break;
          }

          if (decision.action === 'ADVANCE_NEXT_SCANLINE') {
            const newDir = decision.newDirection > 0 ? 'EAST' : 'WEST';
            this.direction = decision.newDirection;
            this.lineSteps = 0;
            this.totalLines++;
            this.noResStreak = 0;
            this.hud.update({
              status: `🌊 빈구역 ${this.emptySkipThreshold}/${this.emptySkipThreshold} → 남쪽+${newDir}`,
              direction: newDir,
              distance: this.dist,
              newLeads: scraper.totalLeads,
              streak: `0/${this.emptySkipThreshold}`
            });
            diagLog('CRUISER', 'SCANLINE_SKIP', {
              reason: decision.reason,
              fromRow: decision.fromRowIndex,
              toRow: decision.toRowIndex,
              newDirection: newDir,
              threshold: this.emptySkipThreshold
            });
            sendToXpider({
              action: 'cruiserUpdate',
              data: {
                direction: newDir,
                distance: this.dist,
                newLeads: scraper.totalLeads,
                status: `빈 구역 스킵 → 다음 라인 (${newDir})`
              }
            });
            await this._panWithRetry('REVERSE_SOUTH', this.direction);
            if (!this.active) break;
            await sleep(1600);
            continue;
          }

          if (decision.action === 'STOP_BOUND_REACHED') {
            this.hud.update({ status: `🏁 ${decision.reason}` });
            diagLog('CRUISER', 'SCANLINE_BOUND_STOP', { reason: decision.reason, totalLeads: scraper.totalLeads });
            this.stop();
            break;
          }

          if (decision.action === 'CONTINUE_ROW') {
            const dirLabel = this.direction > 0 ? 'EAST' : 'WEST';
            this.hud.update({
              status: `🌊 EMPTY (${decision.consecutiveEmptyConfirmed}/${this.emptySkipThreshold})`,
              direction: dirLabel,
              distance: this.dist,
              newLeads: scraper.totalLeads,
              streak: `${decision.consecutiveEmptyConfirmed}/${this.emptySkipThreshold}`
            });
            diagLog('CRUISER', 'EMPTY_SECTOR_CONFIRMED', {
              consecutive: decision.consecutiveEmptyConfirmed,
              threshold: this.emptySkipThreshold,
              reason: decision.reason
            });
            sendToXpider({
              action: 'cruiserUpdate',
              data: {
                direction: dirLabel,
                distance: this.dist,
                newLeads: scraper.totalLeads,
                status: `빈 구역 (${decision.consecutiveEmptyConfirmed}/${this.emptySkipThreshold}) — 이동 중`
              }
            });
            await sleep(1200);
            continue;
          }
        } else {
          isFirstSector = false;
          this.lineSteps = 1;
          // Refresh search query capture on start sector
          if (!this.searchQuery) this.searchQuery = getActiveSearchQuery(document, window);
          captureGmapsSessionMeta(document, window, this.searchQuery);
        }

        if (!this.active) break;

        // Collect ALL leads in this populated sector!
        const dirLabel = this.direction > 0 ? 'EAST' : 'WEST';
        this.hud.update({
          status: 'COLLECTING...',
          direction: dirLabel,
          distance: this.dist,
          newLeads: scraper.totalLeads,
          streak: `0/${this.emptySkipThreshold}`
        });
        sendToXpider({
          action: 'cruiserUpdate',
          data: {
            direction: dirLabel,
            distance: this.dist,
            newLeads: scraper.totalLeads,
            status: `수집 중 (${dirLabel})`
          }
        });

        if (scraper.active) {
          const sectorRes = await scraper.waitUntilFinished();
          diagLog('STAGE1', 'SECTOR_COLLECT_DONE', {
            scrapedThisSector: sectorRes ? sectorRes.scrapedThisSector : 0,
            visibleCards: sectorRes ? sectorRes.visibleCards : 0,
            totalLeads: scraper.totalLeads
          });
        }
        if (!this.active) break;

        // Update counters after sector harvest
        this.hud.update({
          status: 'WAITING...',
          direction: dirLabel,
          distance: this.dist,
          newLeads: scraper.totalLeads,
          streak: `0/${this.emptySkipThreshold}`
        });
        sendToXpider({
          action: 'cruiserUpdate',
          data: {
            direction: dirLabel,
            distance: this.dist,
            newLeads: scraper.totalLeads,
            status: `탐색 중 (${dirLabel})`
          }
        });

        const waitTime = this._delay();
        await sleep(waitTime);
      }
    };

    return true;
  }

  return {
    SESSION_META_KEY,
    EMPTY_SKIP_STORAGE_KEY,
    DEFAULT_SKIP_THRESHOLD,
    MIN_SKIP_THRESHOLD,
    MAX_SKIP_THRESHOLD,
    clampSkipThreshold,
    isInternalXpiderMutation,
    parseMapCoordsFromUrl,
    parseGmapsSearchQueryFromUrl,
    getActiveSearchQuery,
    captureGmapsSessionMeta,
    getPlaceCardElements,
    snapshotVisibleCardSignatures,
    areCardSignaturesIdentical,
    ensureSearchFeedOpen,
    triggerGmapsAreaRefresh,
    observeGmapsViewport,
    classifyViewportState,
    createScanlineController,
    attachRuntime
  };
}));
