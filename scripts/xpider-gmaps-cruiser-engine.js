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
  const OCEAN_HOME_EMPTY_RE = /표시할\s*교통\s*정보\s*없음|no\s+traffic\s+information|no\s+traffic\s+info|nothing\s+here\s+yet/i;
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
    const geo = (typeof globalThis !== 'undefined' && globalThis.XpiderCruiserGeoNav) ||
      (typeof window !== 'undefined' && window.XpiderCruiserGeoNav) || null;
    if (geo && typeof geo.parseGeoCoordsFromUrl === 'function') {
      const vh = (typeof window !== 'undefined' && Number(window.innerHeight)) ? Number(window.innerHeight) : 700;
      const vw = (typeof window !== 'undefined' && Number(window.innerWidth)) ? Number(window.innerWidth) : 900;
      return geo.parseGeoCoordsFromUrl(urlStr, { viewportHeightPx: vh, viewportWidthPx: vw });
    }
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
    const oceanHomeEmpty = OCEAN_HOME_EMPTY_RE.test(bodyText.slice(0, 3000));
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
    const settledNow = !isLoading && !searchBtnStillUnclicked;
    // [RC59] Over open ocean, Google Maps often unmounts div[role="feed"] and shows the home/recent card ("이 지역 / 표시할 교통 정보 없음").
    // Treat settled 0-card viewports with oceanHomeEmpty or postSettleEmpty=true as EMPTY_CONFIRMED so Empty-Sector Skip NEVER stalls!
    const oceanOrEmptySettled = Boolean(settledNow && listingCount === 0 && (oceanHomeEmpty || ctx.postSettleEmpty === true));

    return {
      moveConfirmed,
      moveError,
      captchaDetected,
      privacyBlocked: Boolean(ctx.privacyBlocked),
      authBlocked: Boolean(ctx.authBlocked),
      mapError: Boolean(ctx.mapError),
      isLoading: isLoading || searchBtnStillUnclicked,
      settled: settledNow,
      listingCount: autoZoomedOutBarren ? 0 : listingCount,
      listingContainerPresent,
      explicitNoResults: explicitNoResults || autoZoomedOutBarren,
      oceanOrEmptySettled,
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
    if (obs.explicitNoResults || obs.listingContainerPresent || obs.oceanOrEmptySettled) {
      return {
        classification: 'EMPTY_CONFIRMED',
        contributesToEmptySkip: true,
        reason: obs.autoZoomedOutBarren
          ? 'GEOGRAPHIC_BARREN_AUTO_ZOOM_OUT'
          : (obs.explicitNoResults ? 'EMPTY_SECTOR_RUN' : (obs.oceanOrEmptySettled && !obs.listingContainerPresent ? 'OCEAN_OR_EMPTY_NO_FEED' : 'GEOGRAPHIC_BARREN_UNCERTAIN'))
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
   * [RC57] Zero-Click Real-Time Business Details Cache & Preview Fallback
   * Matches leads by exact Google Maps featureId (`0x...:0x...`), placeId (`ChIJ...`), or normalized name.
   */
  const NET_MSG_PLACES = 'XPIDER_GMAPS_NET_PLACES';
  const NET_MSG_REPLAY = 'XPIDER_GMAPS_NET_REPLAY';
  const HEX_FEATURE_ID_RE = /0x[0-9a-f]+:0x[0-9a-f]+/i;
  const CHIJ_PLACE_ID_RE = /ChIJ[A-Za-z0-9_-]{15,}/;

  function normPlaceName(s) {
    return String(s || '').toLowerCase().normalize('NFKC').replace(/[^a-z0-9가-힣]+/g, '');
  }

  function extractFeatureIdFromUrl(urlStr) {
    const s = String(urlStr || '');
    const m1 = s.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i);
    if (m1) return m1[1].toLowerCase();
    const m2 = s.match(HEX_FEATURE_ID_RE);
    return m2 ? m2[0].toLowerCase() : '';
  }

  function extractChijFromUrl(urlStr) {
    const m = String(urlStr || '').match(CHIJ_PLACE_ID_RE);
    return m ? m[0] : '';
  }

  function isRealDetailValue(v) {
    if (v === null || v === undefined) return false;
    const s = String(v).trim();
    return Boolean(s && s !== 'N/A' && s !== 'Not Found' && s !== 'Pending Stage 2' && s !== 'No Website');
  }

  function createNetworkPlaceCache() {
    const byFeatureId = new Map();
    const byPlaceId = new Map();
    const byNormName = new Map();

    function upsert(p) {
      if (!p || typeof p !== 'object') return;
      const fid = p.featureId ? String(p.featureId).toLowerCase() : '';
      const pid = p.placeId ? String(p.placeId) : '';
      const nm = normPlaceName(p.name);
      if (fid) byFeatureId.set(fid, p);
      if (pid) byPlaceId.set(pid, p);
      if (nm && nm.length >= 2) byNormName.set(nm, p);
    }

    function lookup(lead) {
      if (!lead || typeof lead !== 'object') return null;
      const fidFromId = (lead.placeId && HEX_FEATURE_ID_RE.test(String(lead.placeId))) ? String(lead.placeId).match(HEX_FEATURE_ID_RE)[0].toLowerCase() : '';
      const fidFromUrl = extractFeatureIdFromUrl(lead.url);
      if (fidFromId && byFeatureId.has(fidFromId)) return byFeatureId.get(fidFromId);
      if (fidFromUrl && byFeatureId.has(fidFromUrl)) return byFeatureId.get(fidFromUrl);
      const chij = extractChijFromUrl(lead.url) || (CHIJ_PLACE_ID_RE.test(String(lead.placeId || '')) ? String(lead.placeId) : '');
      if (chij && byPlaceId.has(chij)) return byPlaceId.get(chij);
      const nm = normPlaceName(lead.name);
      if (nm && byNormName.has(nm)) return byNormName.get(nm);
      return null;
    }

    return {
      upsert,
      lookup,
      size: () => byFeatureId.size
    };
  }

  function mergeNetworkDetailsIntoLead(lead, netPlace) {
    if (!lead || !netPlace) return { lead, changed: false };
    const merged = Object.assign({}, lead);
    let changed = false;

    const upgradeField = (field, preferLonger = false) => {
      const incoming = netPlace[field];
      if (!isRealDetailValue(incoming)) return;
      const cur = merged[field];
      const curReal = isRealDetailValue(cur);
      if (!curReal || (preferLonger && String(incoming).length > String(cur).length + 6)) {
        if (String(cur || '') !== String(incoming)) {
          merged[field] = incoming;
          changed = true;
        }
      }
    };

    upgradeField('website', false);
    upgradeField('phone', false);
    upgradeField('address', true); // full "416 Boston Post Rd, Darien, CT 06820" upgrades short "416 Boston Post Rd"
    upgradeField('category', false);
    upgradeField('social', false);
    upgradeField('rating', false);
    if (isRealDetailValue(netPlace.reviews) && (!isRealDetailValue(merged.reviews) || String(merged.reviews) === '0')) {
      merged.reviews = String(netPlace.reviews);
      changed = true;
    }
    // If matched by exact featureId and DOM accidentally captured a generic category label as name, fix name!
    if (netPlace.name && netPlace.featureId) {
      const fidLead = extractFeatureIdFromUrl(lead.url) || String(lead.placeId || '').toLowerCase();
      if (fidLead && fidLead === String(netPlace.featureId).toLowerCase() &&
          (!merged.name || merged.name.trim().length < 2 || (merged.category && normPlaceName(merged.name) === normPlaceName(merged.category)))) {
        merged.name = netPlace.name;
        changed = true;
      }
    }
    return { lead: merged, changed };
  }

  function parseSinglePreviewJson(rawText) {
    if (typeof rawText !== 'string' || rawText.length < 40) return null;
    try {
      const cleaned = rawText.replace(/^\)\]\}'\s*\r?\n?/, '');
      const outer = JSON.parse(cleaned);
      const root = (outer && typeof outer === 'object' && !Array.isArray(outer) && typeof outer.d === 'string')
        ? JSON.parse(outer.d.replace(/^\)\]\}'\s*\r?\n?/, ''))
        : outer;
      let found = null;
      const walk = (node, depth) => {
        if (found || !Array.isArray(node) || depth > 10) return;
        if (typeof node[10] === 'string' && /^0x[0-9a-f]+:0x[0-9a-f]+$/i.test(node[10]) &&
            typeof node[11] === 'string' && node[11].trim().length >= 1) {
          let website = 'N/A';
          if (Array.isArray(node[7]) && typeof node[7][0] === 'string') {
            let w = node[7][0].trim();
            if (/^\/url\?/i.test(w)) w = 'https://www.google.com' + w;
            try {
              const u = new URL(w);
              if (/google\.[a-z.]+$/i.test(u.hostname) && u.pathname === '/url') {
                w = u.searchParams.get('q') || u.searchParams.get('url') || '';
              }
              const pu = new URL(w);
              if (!/(?:^|\.)(?:google\.[a-z.]+|gstatic\.com|ggpht\.com|googleusercontent\.com|goo\.gl|g\.page)$/i.test(pu.hostname)) {
                website = pu.href;
              }
            } catch (_) {}
          }
          let phone = 'N/A';
          if (Array.isArray(node[178]) && Array.isArray(node[178][0])) {
            const p = String(node[178][0][0] || node[178][0][3] || '').trim();
            const dig = p.replace(/\D/g, '');
            if (dig.length >= 7 && dig.length <= 15) phone = p;
          }
          let address = 'N/A';
          if (typeof node[39] === 'string' && node[39].trim().length >= 4) address = node[39].trim();
          else if (typeof node[18] === 'string' && node[18].trim().length >= 4) address = node[18].trim();
          const category = (Array.isArray(node[13]) && typeof node[13][0] === 'string') ? node[13][0].trim() : 'N/A';
          found = {
            featureId: node[10],
            placeId: (typeof node[78] === 'string' && node[78]) ? node[78] : node[10],
            name: node[11].trim(),
            website,
            phone,
            address,
            category,
            rating: (Array.isArray(node[4]) && typeof node[4][7] === 'number') ? String(node[4][7]) : 'N/A',
            reviews: (Array.isArray(node[4]) && typeof node[4][8] === 'number') ? String(node[4][8]) : '0',
            social: 'N/A'
          };
          return;
        }
        for (let i = 0; i < node.length; i++) {
          if (Array.isArray(node[i])) walk(node[i], depth + 1);
        }
      };
      walk(root, 0);
      return found;
    } catch (_) {
      return null;
    }
  }

  /**
   * Attaches RC55/RC57 upgrades cleanly onto the live GMaps `scraper` and `cruiser` instances in content.js.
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

    // [RC57] Real-Time Business Details Network Cache + Bi-Directional Merge + Zero-Click Preview Fallback
    const netCache = createNetworkPlaceCache();
    const capturedLeadsByKey = new Map();
    const previewFetchQueue = [];
    const previewAttempted = new Set();
    let previewDraining = false;
    let previewFetchCount = 0;
    const MAX_PREVIEW_FALLBACKS = 40;

    const leadTrackingKey = (lead) => {
      const fid = extractFeatureIdFromUrl(lead && lead.url) || String((lead && lead.placeId) || '').toLowerCase();
      return fid || normPlaceName(lead && lead.name) || '';
    };

    const reEmitIfImproved = (leadKey, netPlace) => {
      const existing = capturedLeadsByKey.get(leadKey);
      if (!existing) return false;
      const { lead: merged, changed } = mergeNetworkDetailsIntoLead(existing, netPlace);
      if (!changed) return false;
      capturedLeadsByKey.set(leadKey, merged);
      sendToXpider({ action: 'foundBusiness', data: merged });
      return true;
    };

    const handleIncomingNetPlaces = (places) => {
      if (!Array.isArray(places) || places.length === 0) return;
      let enrichedExisting = 0;
      for (let i = 0; i < places.length; i++) {
        const p = places[i];
        if (!p || !p.featureId) continue;
        netCache.upsert(p);
        const fidKey = String(p.featureId).toLowerCase();
        if (reEmitIfImproved(fidKey, p)) {
          enrichedExisting++;
        } else {
          // Also check by normalized name if key differed
          const nm = normPlaceName(p.name);
          if (nm) {
            for (const [k, existing] of capturedLeadsByKey.entries()) {
              if (normPlaceName(existing.name) === nm && reEmitIfImproved(k, p)) {
                enrichedExisting++;
                break;
              }
            }
          }
        }
      }
      if (enrichedExisting > 0) {
        diagLog('STAGE1', 'NET_TAP_ENRICHED_EXISTING', { count: enrichedExisting, cacheSize: netCache.size() });
      }
    };

    const drainPreviewFallbackQueue = async () => {
      if (previewDraining) return;
      previewDraining = true;
      try {
        while (scraper.active && previewFetchQueue.length > 0 && previewFetchCount < MAX_PREVIEW_FALLBACKS) {
          const item = previewFetchQueue.shift();
          if (!item || !item.url) continue;
          const k = leadTrackingKey(item);
          const latest = capturedLeadsByKey.get(k) || item;
          if (isRealDetailValue(latest.website) || isRealDetailValue(latest.phone)) continue;
          // Check netCache again in case MAIN-world tap populated it while queued!
          const hit = netCache.lookup(latest);
          if (hit) {
            reEmitIfImproved(k, hit);
            continue;
          }
          if (typeof fetch !== 'function') break;
          previewFetchCount++;
          try {
            const resp = await fetch(latest.url, { credentials: 'same-origin' });
            if (resp && resp.ok) {
              const html = await resp.text();
              const pm = html.match(/\/maps\/preview\/place[^"'\\]+/);
              if (pm && pm[0]) {
                const pUrl = (window.location ? window.location.origin : 'https://www.google.com') + pm[0].replace(/&amp;/g, '&');
                const pResp = await fetch(pUrl, { credentials: 'same-origin' });
                if (pResp && pResp.ok) {
                  const pText = await pResp.text();
                  const parsed = parseSinglePreviewJson(pText);
                  if (parsed) {
                    netCache.upsert(parsed);
                    reEmitIfImproved(k, parsed);
                  }
                }
              }
            }
          } catch (_) {}
          await sleep(350);
        }
      } finally {
        previewDraining = false;
      }
    };

    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('message', (e) => {
          if (!e || e.source !== window || !e.data || e.data.type !== NET_MSG_PLACES) return;
          handleIncomingNetPlaces(e.data.places);
        });
        // Immediately request any places already captured by document_start MAIN-world tap
        const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
        window.postMessage({ type: NET_MSG_REPLAY }, targetOrigin);
      }
    } catch (_) {}
    scraper.__xpiderNetCache = netCache;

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

    // 3. Upgrade _scrapeCards: wider card detection + [RC57] Zero-Click Network Tap Details Merge + Preview Fallback
    scraper._scrapeCards = function () {
      if (!this.active) return 0;
      const cards = getPlaceCardElements(document);
      let newCount = 0;

      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        let data = this._extractCardData(card);
        if (!data) continue;
        // Prefer exact aria-label on a.hfpxzc when card headline accidentally picked a generic category string
        try {
          const linkEl = card && card.querySelector ? card.querySelector('a.hfpxzc') : null;
          const linkAria = linkEl && linkEl.getAttribute ? String(linkEl.getAttribute('aria-label') || '').trim() : '';
          if (linkAria && linkAria.length >= 2 && (!data.name || (data.category && normPlaceName(data.name) === normPlaceName(data.category)))) {
            data.name = linkAria;
          }
        } catch (_) {}
        // [RC57] Instant zero-click enrichment from MAIN-world /search?tbm=map network cache!
        const netHit = netCache.lookup(data);
        if (netHit) {
          data = mergeNetworkDetailsIntoLead(data, netHit).lead;
        }
        const trackKey = leadTrackingKey(data);
        if (trackKey) capturedLeadsByKey.set(trackKey, data);

        newCount++;
        this.totalLeads++;
        sendToXpider({ action: 'foundBusiness', data });

        // [RC57] If still missing both website & phone (e.g., initial cards loaded before document_start tap),
        // schedule gentle zero-click same-origin preview fetch instead of destructive DOM card clicks!
        if (!isRealDetailValue(data.website) && !isRealDetailValue(data.phone) &&
            data.url && data.url.includes('/maps/place/') &&
            trackKey && !previewAttempted.has(trackKey) && previewFetchCount < MAX_PREVIEW_FALLBACKS) {
          previewAttempted.add(trackKey);
          previewFetchQueue.push(data);
        }
      }

      if (newCount > 0) {
        captureGmapsSessionMeta(document, window, cruiser.searchQuery);
        console.log(`[SCRAPER-RC57] +${newCount} new leads (session total: ${this.totalLeads}, netCache: ${netCache.size()})`);
        const curDirLabel = cruiser && cruiser.direction < 0 ? 'WEST' : 'EAST';
        sendToXpider({
          action: 'cruiserUpdate',
          data: {
            newLeads: this.totalLeads,
            ...(cruiser && cruiser.active ? { distance: cruiser.dist || 0, direction: curDirLabel } : {})
          }
        });
      }
      if (previewFetchQueue.length > 0 && !previewDraining) {
        setTimeout(() => {
          if (this.active && !previewDraining) drainPreviewFallbackQueue();
        }, 1200);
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

    // 6. Upgrade MapCruiser with RC59 3-Cycle Obstacle Escape (10 same-dir -> 30 next-line -> 3-cycle pause + popup)
    const getObstacleApi = () => {
      if (typeof globalThis !== 'undefined' && globalThis.XpiderObstacleEscape) return globalThis.XpiderObstacleEscape;
      if (typeof window !== 'undefined' && window.XpiderObstacleEscape) return window.XpiderObstacleEscape;
      return null;
    };

    const origCruiserStop = typeof cruiser.stop === 'function' ? cruiser.stop.bind(cruiser) : () => { cruiser.active = false; };
    cruiser.stop = function () {
      this.paused = false;
      const obsApi = getObstacleApi();
      if (obsApi && typeof obsApi.dismissObstaclePopupModal === 'function') {
        obsApi.dismissObstaclePopupModal(document);
      }
      if (typeof this._resolveObstaclePause === 'function') {
        const r = this._resolveObstaclePause;
        this._resolveObstaclePause = null;
        try { r('STOP'); } catch (_) {}
      }
      sendToXpider({ action: 'cruiserUpdate', data: { obstaclePaused: false } });
      return origCruiserStop();
    };

    cruiser.resumeFromObstacle = function () {
      if (!this.paused) return false;
      this.paused = false;
      const obsApi = getObstacleApi();
      if (obsApi && typeof obsApi.dismissObstaclePopupModal === 'function') {
        obsApi.dismissObstaclePopupModal(document);
      }
      if (this.obstacleCtrl && typeof this.obstacleCtrl.onResumedFromObstacle === 'function') {
        this.obstacleCtrl.onResumedFromObstacle();
      }
      this.noResStreak = 0;
      const freshQ = getActiveSearchQuery(document, window);
      if (freshQ) this.searchQuery = freshQ;
      sendToXpider({
        action: 'cruiserUpdate',
        data: {
          obstaclePaused: false,
          direction: this.direction > 0 ? 'EAST' : 'WEST',
          distance: this.dist || 0,
          newLeads: scraper?.totalLeads ?? 0,
          status: `▶ 탐색 재개 (${this.direction > 0 ? 'EAST' : 'WEST'})`
        }
      });
      if (typeof this._resolveObstaclePause === 'function') {
        const r = this._resolveObstaclePause;
        this._resolveObstaclePause = null;
        try { r('RESUME'); } catch (_) {}
      }
      return true;
    };

    cruiser._pauseForObstacle = async function (info = {}) {
      this.paused = true;
      const obsApi = getObstacleApi();
      const dirLabel = this.direction > 0 ? 'EAST' : 'WEST';
      const failedCycles = Number(info.failedCycles) || 3;
      const maxCycles = Number(info.maxCycles) || 3;
      const totalLeads = scraper?.totalLeads ?? 0;

      this.hud.update({
        status: `⚠️ 장애물 발견 — 일시 정지 (${failedCycles}/${maxCycles})`,
        direction: dirLabel,
        distance: this.dist,
        newLeads: totalLeads,
        streak: `장애물 ${failedCycles}/${maxCycles}`
      });
      diagLog('CRUISER', 'OBSTACLE_DETECTED_PAUSED', {
        failedCycles,
        maxCycles,
        threshold: this.emptySkipThreshold,
        totalLeads,
        dist: this.dist
      });
      sendToXpider({
        action: 'cruiserUpdate',
        data: {
          obstaclePaused: true,
          obstacleTitle: '⚠️ 장애물 발견',
          obstacleMessage: `빈 구역(${this.emptySkipThreshold}회) → 동일방향 ${this.emptySkipThreshold}회 → 남쪽+방향반전 ${this.emptySkipThreshold}회 회피 탐색을 ${failedCycles}회 연속 시도했으나 리드를 찾지 못해 일시 정지했습니다.`,
          failedCycles,
          maxCycles,
          direction: dirLabel,
          distance: this.dist,
          newLeads: totalLeads,
          status: '⚠️ 장애물 발견 — 일시 정지'
        }
      });

      const decision = await new Promise((resolve) => {
        this._resolveObstaclePause = resolve;
        if (obsApi && typeof obsApi.showObstaclePopupModal === 'function') {
          obsApi.showObstaclePopupModal(document, {
            appName: 'GMaps Business Finder',
            failedCycles,
            maxCycles,
            emptySkipThreshold: this.emptySkipThreshold,
            sameDirMoves: this.emptySkipThreshold,
            nextLineMoves: this.emptySkipThreshold,
            totalLeads,
            onResume: () => this.resumeFromObstacle(),
            onStop: () => this.stop()
          });
        }
      });
      return decision;
    };

    // Listen for Side Panel [▶ 탐색 재개] and [RC62] live slider updateCruiserConfig commands (chrome.runtime + XPIDER bridge)
    const getGeoNav = () => (typeof globalThis !== 'undefined' && globalThis.XpiderCruiserGeoNav) ||
      (typeof window !== 'undefined' && window.XpiderCruiserGeoNav) || null;

    cruiser._refreshSpeedTimings = function () {
      const geo = getGeoNav();
      this.speedTimings = (geo && typeof geo.computeSpeedTimings === 'function')
        ? geo.computeSpeedTimings(this.speedMult)
        : {
          speedMult: Math.max(0.1, Math.min(3.0, Number(this.speedMult) || 0.3)),
          sectorDelayMs: Math.round(Math.max(800, Math.min(25000, 4000 / Math.max(0.1, Number(this.speedMult) || 0.3)))),
          emptyDelayMs: Math.round(Math.max(450, Math.min(7000, 1200 / Math.max(0.1, Number(this.speedMult) || 0.3)))),
          escapeStepDelayMs: Math.round(Math.max(250, Math.min(2500, 550 / Math.max(0.1, Number(this.speedMult) || 0.3)))),
          escapeSouthDelayMs: Math.round(Math.max(350, Math.min(3000, 750 / Math.max(0.1, Number(this.speedMult) || 0.3)))),
          postMoveSettleMs: Math.round(Math.max(450, Math.min(2800, 900 / Math.max(0.1, Number(this.speedMult) || 0.3))))
        };
      return this.speedTimings;
    };

    cruiser._delay = function () {
      const t = this._refreshSpeedTimings();
      return t.sectorDelayMs;
    };

    cruiser._getLockedTargetZoom = function (lat) {
      const geo = getGeoNav();
      if (this.zoomLockEnabled && geo && typeof geo.scaleIndexToTargetZoom === 'function') {
        const refLat = Number.isFinite(Number(lat)) ? Number(lat) : ((this.lastValidCoords && this.lastValidCoords.lat) || (this.originCoords && this.originCoords.lat) || 40.7);
        this.targetZoom = geo.scaleIndexToTargetZoom(this.zoomLockScaleIndex, refLat);
      }
      return this.targetZoom;
    };

    cruiser._enforceZoomLockIfNeeded = async function (reasonLabel = 'drag') {
      const geo = getGeoNav();
      if (!this.zoomLockEnabled || !geo || typeof geo.enforceLockedZoomInPlace !== 'function') {
        return { adjusted: false, direction: 'NONE', steps: 0 };
      }
      const cur = parseMapCoordsFromUrl(window.location.href);
      if (!cur) return { adjusted: false, direction: 'NONE', steps: 0 };
      const tz = this._getLockedTargetZoom(cur.lat);
      const tol = geo.ZOOM_LOCK_TOLERANCE || 0.55;
      if (Math.abs(cur.zoom - tz) <= tol) {
        return { adjusted: false, direction: 'NONE', steps: 0, beforeZoom: cur.zoom, afterZoom: cur.zoom, targetZoom: tz, withinTolerance: true };
      }
      const preset = typeof geo.getZoomLockScalePreset === 'function' ? geo.getZoomLockScalePreset(this.zoomLockScaleIndex) : { label: `${tz.toFixed(1)}z` };
      if (this.hud && typeof this.hud.update === 'function') {
        this.hud.update({ status: `🔒 줌 유지 보정 (${preset.label})...` });
      }
      const res = await geo.enforceLockedZoomInPlace(document, window, tz, 'gmaps', sleep, () => this.active, { toleranceZ: tol });
      if (res && res.adjusted) {
        diagLog('CRUISER', 'ZOOM_LOCK_ENFORCED', {
          reason: reasonLabel,
          scaleLabel: preset.label,
          scaleIndex: this.zoomLockScaleIndex,
          direction: res.direction,
          steps: res.steps,
          beforeZoom: Number((res.beforeZoom || 0).toFixed(2)),
          afterZoom: Number((res.afterZoom || 0).toFixed(2)),
          targetZoom: Number(tz.toFixed(2))
        });
      }
      return res;
    };

    cruiser.applyLiveConfig = function (cfg = {}) {
      const geo = getGeoNav();
      if (cfg.range !== undefined && Number.isFinite(Number(cfg.range))) {
        this.range = Math.max(1, Math.min(500, Number(cfg.range)));
      }
      if (cfg.stepSize !== undefined && Number.isFinite(Number(cfg.stepSize))) {
        this.stepSize = Math.max(0.5, Math.min(30, Number(cfg.stepSize)));
      }
      if (cfg.speedMult !== undefined && Number.isFinite(Number(cfg.speedMult))) {
        this.speedMult = Math.max(0.1, Math.min(3.0, Number(cfg.speedMult)));
      }
      if (cfg.zoomLockEnabled !== undefined) {
        this.zoomLockEnabled = Boolean(cfg.zoomLockEnabled);
      }
      if (cfg.zoomLockScaleIndex !== undefined && Number.isFinite(Number(cfg.zoomLockScaleIndex))) {
        this.zoomLockScaleIndex = (geo && typeof geo.clampZoomLockIndex === 'function')
          ? geo.clampZoomLockIndex(cfg.zoomLockScaleIndex)
          : Math.max(0, Math.min(20, Math.round(Number(cfg.zoomLockScaleIndex))));
      }
      if (cfg.emptySkipThreshold !== undefined) {
        const newK = clampSkipThreshold(cfg.emptySkipThreshold);
        if (newK !== this.emptySkipThreshold) {
          this.emptySkipThreshold = newK;
          const obsApi = getObstacleApi();
          if (obsApi && typeof obsApi.createObstacleEscapeController === 'function') {
            this.obstacleCtrl = obsApi.createObstacleEscapeController({
              emptySkipThreshold: newK,
              sameDirMoves: newK,
              nextLineMoves: newK,
              maxCycles: 3
            });
          }
        }
      }
      this._refreshSpeedTimings();
      this._getLockedTargetZoom();
      if (geo && this.originCoords) {
        this.geoBounds = geo.createGeoBounds(this.originCoords, this.range, this.stepSize);
      }
      this.scanline = createScanlineController({
        emptySkipThreshold: this.emptySkipThreshold,
        stepSizeMiles: this.stepSize,
        rangeMiles: Math.max(this.stepSize, this.range)
      });
      const preset = (geo && typeof geo.getZoomLockScalePreset === 'function') ? geo.getZoomLockScalePreset(this.zoomLockScaleIndex) : { label: '1마일' };
      diagLog('CRUISER', 'CRUISER_CONFIG_LIVE_UPDATED', {
        range: this.range,
        stepSize: this.stepSize,
        speedMult: this.speedMult,
        emptySkipThreshold: this.emptySkipThreshold,
        zoomLockEnabled: Boolean(this.zoomLockEnabled),
        zoomLockScaleIndex: this.zoomLockScaleIndex,
        zoomLockLabel: preset.label,
        targetZoom: this.targetZoom ? Number(this.targetZoom.toFixed(2)) : null,
        sectorDelayMs: this.speedTimings.sectorDelayMs,
        emptyDelayMs: this.speedTimings.emptyDelayMs
      });
      return {
        range: this.range,
        stepSize: this.stepSize,
        speedMult: this.speedMult,
        emptySkipThreshold: this.emptySkipThreshold,
        zoomLockEnabled: Boolean(this.zoomLockEnabled),
        zoomLockScaleIndex: this.zoomLockScaleIndex,
        targetZoom: this.targetZoom
      };
    };

    if (!cruiser._rc59ResumeListenerBound) {
      cruiser._rc59ResumeListenerBound = true;
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
          chrome.runtime.onMessage.addListener((req) => {
            if (req && req.action === 'resumeCruiser') {
              cruiser.resumeFromObstacle();
            } else if (req && req.action === 'updateCruiserConfig') {
              cruiser.applyLiveConfig(req);
            }
          });
        }
      } catch (_) {}
      try {
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('message', (ev) => {
            if (ev && ev.data && ev.data.type === 'XPIDER_CONTENT_MSG' && ev.data.message) {
              if (ev.data.message.action === 'resumeCruiser') {
                cruiser.resumeFromObstacle();
              } else if (ev.data.message.action === 'updateCruiserConfig') {
                cruiser.applyLiveConfig(ev.data.message);
              }
            }
          });
        }
      } catch (_) {}
    }

    cruiser.start = function (config = {}) {
      if (this.active) return;
      this.active = true;
      this.paused = false;
      this._resolveObstaclePause = null;
      this.stepSize = Math.max(0.5, Math.min(30, Number(config.stepSize) || 5.0));
      this.range = Math.max(1, Math.min(500, Number(config.range) || 25));
      this.speedMult = Math.max(0.1, Math.min(3.0, Number(config.speedMult) || 0.3));
      this.emptySkipThreshold = clampSkipThreshold(config.emptySkipThreshold);
      this.dist = 0;
      this.lineSteps = 0;
      this.totalLines = 0;
      this.noResStreak = 0;
      this.targetSteps = 0;
      this.direction = 1;
      this.searchQuery = getActiveSearchQuery(document, window);

      const geo = getGeoNav();
      this.zoomLockEnabled = config.zoomLockEnabled !== undefined ? Boolean(config.zoomLockEnabled) : true;
      this.zoomLockScaleIndex = (geo && typeof geo.clampZoomLockIndex === 'function')
        ? geo.clampZoomLockIndex(config.zoomLockScaleIndex)
        : Math.max(0, Math.min(20, Math.round(Number.isFinite(Number(config.zoomLockScaleIndex)) ? Number(config.zoomLockScaleIndex) : 1)));
      this._refreshSpeedTimings();
      const startCoords = parseMapCoordsFromUrl(window.location.href);
      this.originCoords = startCoords ? Object.assign({}, startCoords) : null;
      this.lastValidCoords = startCoords ? Object.assign({}, startCoords) : null;
      const canvas = typeof this._getMapCanvas === 'function' ? this._getMapCanvas() : null;
      const cw = (canvas && canvas.getBoundingClientRect) ? (canvas.getBoundingClientRect().width || 800) : 800;
      if (geo && this.originCoords) {
        if (this.zoomLockEnabled && typeof geo.scaleIndexToTargetZoom === 'function') {
          this.targetZoom = geo.scaleIndexToTargetZoom(this.zoomLockScaleIndex, this.originCoords.lat);
        } else {
          const idealZ = geo.idealZoomForStepMiles(this.stepSize, this.originCoords.lat, cw);
          // Respect user's starting zoom unless they are zoomed way out (>1.8z wider than stepSize needs)
          this.targetZoom = (this.originCoords.zoom < idealZ - 1.8) ? idealZ : this.originCoords.zoom;
        }
        this.geoBounds = geo.createGeoBounds(this.originCoords, this.range, this.stepSize);
      } else {
        this.targetZoom = (this.zoomLockEnabled && geo && typeof geo.scaleIndexToTargetZoom === 'function')
          ? geo.scaleIndexToTargetZoom(this.zoomLockScaleIndex, 40.7)
          : (startCoords ? startCoords.zoom : 13);
        this.geoBounds = null;
      }

      this.scanline = createScanlineController({
        emptySkipThreshold: this.emptySkipThreshold,
        stepSizeMiles: this.stepSize,
        rangeMiles: Math.max(this.stepSize, this.range)
      });
      const obsApi = getObstacleApi();
      this.obstacleCtrl = (obsApi && typeof obsApi.createObstacleEscapeController === 'function')
        ? obsApi.createObstacleEscapeController({
          emptySkipThreshold: this.emptySkipThreshold,
          sameDirMoves: this.emptySkipThreshold,
          nextLineMoves: this.emptySkipThreshold,
          maxCycles: 3
        })
        : null;
      if (obsApi && typeof obsApi.dismissObstaclePopupModal === 'function') {
        obsApi.dismissObstaclePopupModal(document);
      }

      // [RC59] If searchbox was already cleared over ocean when cruiser starts, recover cached query from storage!
      if (!this.searchQuery) {
        try {
          if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function') {
            chrome.storage.local.get([SESSION_META_KEY], (res) => {
              const cached = res && res[SESSION_META_KEY];
              if (!this.searchQuery && cached && (cached.query || cached.rawQuery)) {
                this.searchQuery = String(cached.query || cached.rawQuery).trim();
              }
            });
          }
        } catch (_) {}
      }

      captureGmapsSessionMeta(document, window, this.searchQuery);
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.set({ [EMPTY_SKIP_STORAGE_KEY]: this.emptySkipThreshold }, () => { void (chrome.runtime && chrome.runtime.lastError); });
        }
      } catch (_) {}

      this.hud.create();
      this.hud.update({
        status: `ACTIVE (${this.stepSize.toFixed(1)}Mi · ${this.speedMult.toFixed(1)}x)`,
        direction: 'EAST',
        distance: 0,
        newLeads: scraper?.totalLeads ?? 0,
        streak: `0/${this.emptySkipThreshold}`
      });

      diagLog('CRUISER', 'CRUISER_START_RC62', {
        range: this.range,
        stepSize: this.stepSize,
        speedMult: this.speedMult,
        emptySkipThreshold: this.emptySkipThreshold,
        sameDirMoves: this.emptySkipThreshold,
        nextLineMoves: this.emptySkipThreshold,
        maxObstacleCycles: 3,
        originCoords: this.originCoords,
        targetZoom: this.targetZoom,
        hardFenceMiles: this.geoBounds ? Math.round(this.geoBounds.hardFenceMiles) : null,
        sectorDelayMs: this.speedTimings.sectorDelayMs,
        emptyDelayMs: this.speedTimings.emptyDelayMs,
        query: this.searchQuery || '(none)'
      });

      sendToXpider({ action: 'startHardwareCruiser', config: Object.assign({}, config, { emptySkipThreshold: this.emptySkipThreshold }) });
      this._loop();
    };

    // [RC62] Single calibrated canvas drag primitive (exact pixel vector, smooth Pointer+Mouse events)
    cruiser._dispatchCanvasDragPx = async function (canvas, dx, dy, fast = false) {
      if (!canvas) return false;
      const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 450, top: 80, width: 800, height: 600 };
      const padX = Math.max(40, Math.min(100, Math.round(rect.width * 0.12)));
      const padY = Math.max(40, Math.min(100, Math.round(rect.height * 0.14)));
      // Choose start point away from target edge so the entire drag stays strictly inside the canvas!
      let startX = Math.round(rect.left + rect.width * 0.50);
      let startY = Math.round(rect.top + rect.height * 0.50);
      if (dx < 0) startX = Math.round(Math.min(rect.right - padX, rect.left + rect.width * 0.50 + Math.abs(dx) * 0.45));
      else if (dx > 0) startX = Math.round(Math.max(rect.left + padX, rect.left + rect.width * 0.50 - Math.abs(dx) * 0.45));
      if (dy < 0) startY = Math.round(Math.min(rect.bottom - padY, rect.top + rect.height * 0.50 + Math.abs(dy) * 0.45));
      else if (dy > 0) startY = Math.round(Math.max(rect.top + padY, rect.top + rect.height * 0.50 - Math.abs(dy) * 0.45));

      const fire = (pType, mType, x, y, buttons) => {
        try {
          if (typeof PointerEvent === 'function') {
            canvas.dispatchEvent(new PointerEvent(pType, {
              bubbles: true, cancelable: true, view: window,
              clientX: x, clientY: y, button: 0, buttons,
              pointerId: 1, pointerType: 'mouse', isPrimary: true
            }));
          }
        } catch (_) {}
        try {
          canvas.dispatchEvent(new MouseEvent(mType, {
            bubbles: true, cancelable: true, view: window,
            clientX: x, clientY: y, button: 0, buttons
          }));
        } catch (_) {}
      };

      const steps = fast ? 10 : 14;
      const stepWait = fast ? 14 : 18;
      fire('pointerdown', 'mousedown', startX, startY, 1);
      for (let s = 1; s <= steps && this.active; s++) {
        const ratio = s / steps;
        fire('pointermove', 'mousemove', Math.round(startX + dx * ratio), Math.round(startY + dy * ratio), 1);
        await sleep(stepWait);
      }
      fire('pointerup', 'mouseup', Math.round(startX + dx), Math.round(startY + dy), 0);
      await sleep(fast ? 340 : 480);
      return true;
    };

    // [RC62] Recover cleanly from a Google Maps camera teleport (e.g., jumping to another city/country/continent)
    cruiser._recoverFromTeleport = async function (beforeCoords, afterCoords, anomaly) {
      const geo = getGeoNav();
      const anchor = this.lastValidCoords || beforeCoords || this.originCoords;
      diagLog('CRUISER', 'CAMERA_TELEPORT_BLOCKED', {
        reason: anomaly && anomaly.reason,
        jumpMiles: anomaly ? Number(anomaly.jumpMiles.toFixed(2)) : 0,
        distFromOriginMiles: anomaly ? Number(anomaly.distFromOriginMiles.toFixed(2)) : 0,
        before: beforeCoords,
        after: afterCoords,
        anchor
      });
      this.hud.update({ status: '🛡️ 대륙/이탈 텔레포트 차단 — 복귀 중' });
      sendToXpider({
        action: 'cruiserUpdate',
        data: {
          direction: this.direction > 0 ? 'EAST' : 'WEST',
          distance: this.dist,
          newLeads: scraper?.totalLeads ?? 0,
          status: '🛡️ 텔레포트 차단 — 원위치 복귀 중'
        }
      });

      // Tier 1: SPA history.back() (zero reload, restores exact previous camera immediately!)
      try {
        if (typeof window !== 'undefined' && window.history && typeof window.history.back === 'function') {
          window.history.back();
          await sleep(1400);
          if (!this.active) return false;
          const afterBack = parseMapCoordsFromUrl(window.location.href);
          if (afterBack && anchor && geo) {
            const backDist = geo.haversineMiles(anchor, afterBack);
            if (backDist <= Math.max(this.stepSize * 3 + 15, 25)) {
              if (this.targetZoom && (this.targetZoom - afterBack.zoom) >= 1.2) {
                await geo.restoreMapZoomInPlace(document, window, this.targetZoom, 'gmaps', sleep, () => this.active);
              }
              diagLog('CRUISER', 'TELEPORT_RECOVERED_HISTORY_BACK', { backDist: Number(backDist.toFixed(2)), afterBack });
              return true;
            }
          }
        }
      } catch (_) {}

      // Tier 2: Restore zoom in-place if still within fence, or safe recovery URL if stranded on another continent
      if (geo && anchor) {
        const cur = parseMapCoordsFromUrl(window.location.href);
        const curDist = cur ? geo.haversineMiles(anchor, cur) : 9999;
        if (this.geoBounds && curDist > this.geoBounds.hardFenceMiles) {
          const recUrl = geo.buildRecoveryUrl('gmaps', { lat: anchor.lat, lng: anchor.lng, zoom: this.targetZoom || anchor.zoom }, this.searchQuery);
          if (recUrl && typeof window !== 'undefined' && window.location) {
            diagLog('CRUISER', 'TELEPORT_HARD_RECOVERY_URL', { curDist: Number(curDist.toFixed(1)), lat: anchor.lat, lng: anchor.lng });
            try { window.location.assign(recUrl); } catch (_) {}
            await sleep(2500);
            return true;
          }
        }
      }
      return false;
    };

    // [RC62] Closed-loop Web Mercator calibrated step pan: drags EXACTLY `this.stepSize` miles!
    cruiser._panCalibratedStep = async function (mode, cruiserDir, { fast = false } = {}) {
      const geo = getGeoNav();
      const isSouth = (mode === 'SOUTH' || mode === 'REVERSE_SOUTH');
      // [RC63] Enforce locked map scale BEFORE computing drag pixels so drag calibration always matches locked zoom!
      if (this.zoomLockEnabled) {
        await this._enforceZoomLockIfNeeded('pre_drag');
        if (!this.active) return { moved: false, actualMiles: 0, method: 'stopped' };
      }
      let startCoords = parseMapCoordsFromUrl(window.location.href);
      if (startCoords && !this.originCoords && geo) {
        this.originCoords = Object.assign({}, startCoords);
        this.lastValidCoords = Object.assign({}, startCoords);
        this.geoBounds = geo.createGeoBounds(this.originCoords, this.range, this.stepSize);
      }

      const canvas = typeof this._getMapCanvas === 'function' ? this._getMapCanvas() : null;
      if (!canvas || !geo || !startCoords) {
        // Fallback to native drag if URL coords/canvas unavailable
        const fb = await this._panMapNative(mode, cruiserDir);
        const afterFb = parseMapCoordsFromUrl(window.location.href);
        const milesFb = (startCoords && afterFb && geo) ? geo.haversineMiles(startCoords, afterFb) : (fb && fb.moved ? this.stepSize : 0);
        return { moved: Boolean(fb && fb.moved), method: (fb && fb.method) || 'native_fallback', actualMiles: milesFb, beforeCoords: startCoords, afterCoords: afterFb };
      }

      const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { width: 800, height: 600 };
      let plan = geo.computeDragPlanForStepMiles({
        stepMiles: this.stepSize,
        lat: startCoords.lat,
        zoom: startCoords.zoom,
        canvasWidth: rect.width,
        canvasHeight: rect.height,
        isSouth,
        dirX: cruiserDir
      });

      // Only auto-zoom-in when Zoom Lock is OFF (when Zoom Lock is ON, strictly honor user's chosen scale!)
      if (!this.zoomLockEnabled && plan.zoomTooFarOut) {
        diagLog('CRUISER', 'AUTO_ZOOM_IN_BEFORE_STEP', { curZoom: startCoords.zoom, targetZoom: plan.recommendedZoom, stepSize: this.stepSize });
        await geo.restoreMapZoomInPlace(document, window, plan.recommendedZoom, 'gmaps', sleep, () => this.active);
        if (!this.active) return { moved: false, actualMiles: 0, method: 'stopped' };
        const zoomedCoords = parseMapCoordsFromUrl(window.location.href);
        if (zoomedCoords) {
          startCoords = zoomedCoords;
          this.targetZoom = Math.max(this.targetZoom || zoomedCoords.zoom, zoomedCoords.zoom);
          plan = geo.computeDragPlanForStepMiles({
            stepMiles: this.stepSize,
            lat: startCoords.lat,
            zoom: startCoords.zoom,
            canvasWidth: rect.width,
            canvasHeight: rect.height,
            isSouth,
            dirX: cruiserDir
          });
        }
      }

      let curCoords = startCoords;
      let totalMovedMiles = 0;
      let anyMoved = false;
      const maxSub = Math.max(1, Math.min(geo.MAX_SUB_DRAGS || 8, plan.subDragCount + 2));

      for (let sub = 0; sub < maxSub && this.active; sub++) {
        const remainingMiles = Math.max(0.05, this.stepSize - totalMovedMiles);
        const subPlan = geo.computeDragPlanForStepMiles({
          stepMiles: remainingMiles,
          lat: curCoords.lat,
          zoom: curCoords.zoom,
          canvasWidth: rect.width,
          canvasHeight: rect.height,
          isSouth,
          dirX: cruiserDir
        });

        await this._dispatchCanvasDragPx(canvas, subPlan.dx, subPlan.dy, fast);
        if (!this.active) return { moved: false, actualMiles: 0, method: 'stopped' };

        const afterSub = parseMapCoordsFromUrl(window.location.href);
        if (!afterSub) break;
        const subMiles = geo.haversineMiles(curCoords, afterSub);
        if (subMiles > 0.002 || Math.abs(curCoords.lat - afterSub.lat) > 1e-5 || Math.abs(curCoords.lng - afterSub.lng) > 1e-5) {
          anyMoved = true;
        } else {
          // Canvas drag did not move map -> try closing obstructing detail pane once and retry
          ensureSearchFeedOpen(document, window);
          await sleep(300);
          continue;
        }

        // Check teleport anomaly right away
        const anom = geo.detectCameraAnomaly({
          beforeCoords: startCoords,
          afterCoords: afterSub,
          bounds: this.geoBounds,
          targetZoom: this.targetZoom,
          expectedMoveMiles: this.stepSize
        });
        if (anom.isTeleport) {
          await this._recoverFromTeleport(startCoords, afterSub, anom);
          return { moved: false, teleported: true, actualMiles: 0, method: 'teleport_blocked' };
        }

        curCoords = afterSub;
        totalMovedMiles = geo.haversineMiles(startCoords, curCoords);
        // Stop as soon as real geographic movement reaches >= 88% of configured stepSize!
        if (totalMovedMiles >= this.stepSize * 0.88) break;
      }

      if (!anyMoved) {
        // Last-resort native/keyboard fallback
        const fb = await this._panMapNative(mode, cruiserDir);
        const afterFb = parseMapCoordsFromUrl(window.location.href);
        if (fb && fb.moved && afterFb) {
          const anomFb = geo.detectCameraAnomaly({ beforeCoords: startCoords, afterCoords: afterFb, bounds: this.geoBounds, targetZoom: this.targetZoom, expectedMoveMiles: this.stepSize });
          if (anomFb.isTeleport) {
            await this._recoverFromTeleport(startCoords, afterFb, anomFb);
            return { moved: false, teleported: true, actualMiles: 0, method: 'teleport_blocked' };
          }
          const fbMiles = geo.haversineMiles(startCoords, afterFb);
          this.lastValidCoords = Object.assign({}, afterFb);
          return { moved: true, method: fb.method, actualMiles: fbMiles, beforeCoords: startCoords, afterCoords: afterFb };
        }
        return { moved: false, actualMiles: 0, method: 'calibrated_failed' };
      }

      // [RC63] Re-verify locked zoom right after drag in case map tiles snapped zoom during drag
      if (this.zoomLockEnabled && this.active) {
        await this._enforceZoomLockIfNeeded('post_drag');
        const postLockCoords = parseMapCoordsFromUrl(window.location.href);
        if (postLockCoords) curCoords = postLockCoords;
      }

      this.lastValidCoords = Object.assign({}, curCoords);
      diagLog('CRUISER', 'CALIBRATED_STEP_OK', {
        mode,
        targetStepMi: Number(this.stepSize.toFixed(2)),
        actualMi: Number(totalMovedMiles.toFixed(2)),
        zoom: Number(curCoords.zoom.toFixed(2)),
        lat: Number(curCoords.lat.toFixed(5)),
        lng: Number(curCoords.lng.toFixed(5))
      });
      return {
        moved: true,
        method: 'calibrated_canvas_drag',
        actualMiles: totalMovedMiles,
        beforeCoords: startCoords,
        afterCoords: curCoords
      };
    };

    cruiser._panWithRetry = async function (mode, cruiserDir) {
      return await this._panCalibratedStep(mode, cruiserDir, { fast: false });
    };

    cruiser._panFastEscape = async function (mode, cruiserDir) {
      return await this._panCalibratedStep(mode, cruiserDir, { fast: true });
    };

    cruiser._searchAndObserveViewport = async function (beforeCoords, beforeSigs, moveConfirmed, moveError) {
      const geo = getGeoNav();
      this.hud.update({ status: 'SEARCHING AREA...' });
      const preSearchCoords = parseMapCoordsFromUrl(window.location.href) || beforeCoords;
      // Keep non-empty searchQuery up to date whenever search box has text
      const liveQ = getActiveSearchQuery(document, window);
      if (liveQ) this.searchQuery = liveQ;

      let searchTriggered = await scraper.forceSearchThisArea({
        allowSearchBoxFallback: false,
        fallbackQuery: this.searchQuery
      });
      if (!searchTriggered) {
        await sleep(750);
        if (!this.active) return { aborted: true };
        searchTriggered = await scraper.forceSearchThisArea({
          allowSearchBoxFallback: true,
          fallbackQuery: this.searchQuery
        });
      }

      await sleep(1700);
      if (!this.active) return { aborted: true };

      // [RC62/RC63] Post-search Camera Teleport & Bidirectional Zoom Lock Guard!
      // Prevents Google Maps from silently teleporting OR auto-zooming (200ft <-> 5mi) after search!
      if (geo && preSearchCoords) {
        const postSearchCoords = parseMapCoordsFromUrl(window.location.href);
        if (postSearchCoords) {
          const lockedZ = this._getLockedTargetZoom(postSearchCoords.lat);
          const searchAnom = geo.detectCameraAnomaly({
            beforeCoords: preSearchCoords,
            afterCoords: postSearchCoords,
            bounds: this.geoBounds,
            targetZoom: lockedZ,
            expectedMoveMiles: 0,
            zoomLockEnabled: Boolean(this.zoomLockEnabled)
          });
          if (searchAnom.isTeleport) {
            await this._recoverFromTeleport(preSearchCoords, postSearchCoords, searchAnom);
            return {
              aborted: false,
              obs: { moveConfirmed: true, settled: true, isLoading: false, listingCount: 0, explicitNoResults: true, oceanOrEmptySettled: true },
              cls: { classification: 'EMPTY_CONFIRMED', contributesToEmptySkip: true, reason: 'TELEPORT_BLOCKED_EMPTY_SECTOR' }
            };
          }
          if (searchAnom.isZoomDrift) {
            diagLog('CRUISER', 'SEARCH_ZOOM_DRIFT_RESTORE', { beforeZ: preSearchCoords.zoom, afterZ: postSearchCoords.zoom, targetZ: lockedZ, zoomLockEnabled: Boolean(this.zoomLockEnabled) });
            await geo.enforceLockedZoomInPlace(document, window, lockedZ || preSearchCoords.zoom, 'gmaps', sleep, () => this.active);
            const restored = parseMapCoordsFromUrl(window.location.href);
            if (restored) this.lastValidCoords = Object.assign({}, restored);
          } else {
            this.lastValidCoords = Object.assign({}, postSearchCoords);
          }
        }
      }

      const afterSigs = snapshotVisibleCardSignatures(document);
      if (beforeSigs.length > 0 && areCardSignaturesIdentical(beforeSigs, afterSigs)) {
        diagLog('CRUISER', 'STALE_FEED_DETECTED_RETRY', { cardCount: afterSigs.length });
        this.hud.update({ status: '🔄 REFRESHING LIST...' });
        const retryPreCoords = parseMapCoordsFromUrl(window.location.href) || preSearchCoords;
        const retryTriggered = await scraper.forceSearchThisArea({
          allowSearchBoxFallback: true,
          aggressive: true,
          fallbackQuery: this.searchQuery
        });
        if (retryTriggered) {
          searchTriggered = true;
          await sleep(2100);
          if (!this.active) return { aborted: true };
          if (geo && retryPreCoords) {
            const postRetryCoords = parseMapCoordsFromUrl(window.location.href);
            if (postRetryCoords) {
              const lockedRetryZ = this._getLockedTargetZoom(postRetryCoords.lat);
              const retryAnom = geo.detectCameraAnomaly({
                beforeCoords: retryPreCoords,
                afterCoords: postRetryCoords,
                bounds: this.geoBounds,
                targetZoom: lockedRetryZ,
                expectedMoveMiles: 0,
                zoomLockEnabled: Boolean(this.zoomLockEnabled)
              });
              if (retryAnom.isTeleport) {
                await this._recoverFromTeleport(retryPreCoords, postRetryCoords, retryAnom);
                return {
                  aborted: false,
                  obs: { moveConfirmed: true, settled: true, isLoading: false, listingCount: 0, explicitNoResults: true, oceanOrEmptySettled: true },
                  cls: { classification: 'EMPTY_CONFIRMED', contributesToEmptySkip: true, reason: 'TELEPORT_BLOCKED_EMPTY_SECTOR' }
                };
              }
              if (retryAnom.isZoomDrift) {
                await geo.enforceLockedZoomInPlace(document, window, lockedRetryZ || retryPreCoords.zoom, 'gmaps', sleep, () => this.active);
              }
            }
          }
        }
      }

      const makeObs = (postSettleEmpty) => observeGmapsViewport(document, window, {
        moveConfirmed,
        moveError,
        beforeZoom: beforeCoords ? beforeCoords.zoom : null,
        searchTriggered,
        postSettleEmpty,
        freshCardsInSector: Math.max(0, snapshotVisibleCardSignatures(document).filter((s) => !scraper.processedIds.has(s)).length)
      });

      let obs = makeObs(false);
      for (let w = 0; w < 5 && obs.isLoading && this.active; w++) {
        await sleep(750);
        obs = makeObs(w >= 3);
      }
      if (!this.active) return { aborted: true };
      // Final settled check: if 0 cards and no visible spinner after settle retries, mark postSettleEmpty=true
      if (!obs.isLoading && obs.listingCount === 0 && !obs.listingContainerPresent && !obs.explicitNoResults) {
        obs = makeObs(true);
      }
      return { aborted: false, obs, cls: classifyViewportState(obs) };
    };

    cruiser._loop = async function () {
      const geo = getGeoNav();
      console.log(`[CRUISER-RC63] Starting geo-calibrated serpentine + Zoom Lock + K/K obstacle-escape loop (Range=${this.range}Mi, Step=${this.stepSize}Mi, Speed=${this.speedMult}x, K=${this.emptySkipThreshold}, ZoomLock=${this.zoomLockEnabled ? this.zoomLockScaleIndex : 'OFF'})...`);
      let isFirstSector = true;
      let consecutiveMoveFailures = 0;

      // [RC63] Lock initial map scale immediately on start (e.g. corrects 200ft -> chosen 5000ft / 1~20mi before first drag!)
      if (this.zoomLockEnabled && this.active) {
        await this._enforceZoomLockIfNeeded('cruise_start');
        const lockedStart = parseMapCoordsFromUrl(window.location.href);
        if (lockedStart && geo) {
          this.originCoords = Object.assign({}, lockedStart);
          this.lastValidCoords = Object.assign({}, lockedStart);
          this.geoBounds = geo.createGeoBounds(this.originCoords, this.range, this.stepSize);
        }
      }

      while (this.active) {
        const timings = this._refreshSpeedTimings();
        const beforeCoords = parseMapCoordsFromUrl(window.location.href);
        if (beforeCoords && !this.originCoords && geo) {
          this.originCoords = Object.assign({}, beforeCoords);
          this.lastValidCoords = Object.assign({}, beforeCoords);
          this.geoBounds = geo.createGeoBounds(this.originCoords, this.range, this.stepSize);
        }
        const beforeSigs = snapshotVisibleCardSignatures(document);
        let moveConfirmed = true;
        let moveError = null;

        if (!isFirstSector) {
          // Ensure detail pane is closed before dragging
          const closed = ensureSearchFeedOpen(document, window);
          if (closed.closedDetail) {
            diagLog('CRUISER', 'DETAIL_PANE_CLOSED', { method: closed.method });
            await sleep(400);
            if (!this.active) break;
          }

          // [RC62] Real Geographic Exploration Range boundary check!
          const boundary = (geo && beforeCoords && this.geoBounds)
            ? geo.checkGeoBoundary(beforeCoords, this.geoBounds, this.direction)
            : { hitRowBoundary: false, hitSouthComplete: false, outOfHardFence: false };

          if (boundary.outOfHardFence && geo && this.lastValidCoords) {
            await this._recoverFromTeleport(this.lastValidCoords, beforeCoords, {
              reason: 'TELEPORT_OUTSIDE_RANGE_FENCE',
              jumpMiles: geo.haversineMiles(this.lastValidCoords, beforeCoords),
              distFromOriginMiles: boundary.distFromOriginMiles
            });
            continue;
          }

          if (boundary.hitSouthComplete) {
            this.hud.update({ status: `✅ RANGE COMPLETE (${this.range} Mi)` });
            diagLog('CRUISER', 'GEO_RANGE_COMPLETE', { range: this.range, coveredMi: Number(this.dist.toFixed(2)), totalLines: this.totalLines, totalLeads: scraper.totalLeads });
            sendToXpider({ action: 'cruiserUpdate', data: { direction: this.direction > 0 ? 'EAST' : 'WEST', distance: this.dist, newLeads: scraper.totalLeads, status: `✅ 탐색 범위 완료 (${this.range} Mi)` } });
            this.stop();
            break;
          }

          // Check if current row reached REAL geographic east/west edge (or step count fallback) -> serpentine SOUTH + flip!
          if (boundary.hitRowBoundary || this.lineSteps >= this.scanline.rowWidthSteps) {
            const cp = this.scanline.noteNormalRowAdvance();
            this.lineSteps = 0;
            this.totalLines++;
            this.direction = cp.dirX;
            const turnDir = this.direction > 0 ? 'EAST' : 'WEST';
            this.hud.update({ status: `⬇ NEXT LINE (${turnDir})`, direction: turnDir, distance: this.dist, streak: `0/${this.emptySkipThreshold}` });
            diagLog('CRUISER', 'ROW_END_TURN_SOUTH', { row: cp.rowIndex, newDirection: turnDir, viaGeoBound: Boolean(boundary.hitRowBoundary) });
            const southPan = await this._panWithRetry('REVERSE_SOUTH', this.direction);
            if (!this.active) break;
            if (southPan && southPan.moved && Number.isFinite(southPan.actualMiles)) {
              this.dist += southPan.actualMiles;
            }
            sendToXpider({ action: 'cruiserUpdate', data: { direction: turnDir, distance: this.dist, newLeads: scraper.totalLeads, status: `Next line (${turnDir})` } });
            if (cp.completed) {
              this.hud.update({ status: '✅ RANGE COMPLETE' });
              diagLog('CRUISER', 'RANGE_COMPLETE', { totalLines: this.totalLines, totalLeads: scraper.totalLeads });
              this.stop();
              break;
            }
            moveConfirmed = Boolean(southPan && southPan.moved);
            moveError = moveConfirmed ? null : 'MAP_MOVE_FAILED_SOUTH';
          } else {
            this.lineSteps++;
            const dirLabel = this.direction > 0 ? 'EAST' : 'WEST';
            this.hud.update({ status: `MOVING ${dirLabel} (${this.stepSize.toFixed(1)} Mi)...`, direction: dirLabel, distance: this.dist });
            const pan = await this._panWithRetry('HORIZONTAL', this.direction);
            if (!this.active) break;
            if (pan && pan.moved && Number.isFinite(pan.actualMiles)) {
              this.dist += pan.actualMiles;
            }
            moveConfirmed = Boolean(pan && pan.moved);
            moveError = moveConfirmed ? null : (pan && pan.teleported ? 'CAMERA_TELEPORT_BLOCKED' : 'MAP_MOVE_FAILED_HORIZONTAL');
          }

          if (!moveConfirmed) {
            consecutiveMoveFailures++;
            diagLog('ERR', 'MAP_MOVE_FAILED', { consecutive: consecutiveMoveFailures, reason: moveError });
            if (consecutiveMoveFailures >= 3) {
              this.hud.update({ status: '⚠️ MAP_MOVE_FAILED' });
              this.stop();
              break;
            }
            await sleep(timings.emptyDelayMs);
            continue;
          }
          consecutiveMoveFailures = 0;

          // Wait for Google Maps to settle tiles and render "Search this area" (scales with speedMult!)
          await sleep(timings.postMoveSettleMs);
          if (!this.active) break;

          const checked = await this._searchAndObserveViewport(beforeCoords, beforeSigs, moveConfirmed, moveError);
          if (!this.active || checked.aborted) break;

          const cls = checked.cls;

          if (cls.classification === 'BLOCKED') {
            this.hud.update({ status: `⛔ ${cls.reason}` });
            diagLog('ERR', 'CRUISER_HALT_BLOCKED', { reason: cls.reason });
            this.stop();
            break;
          }

          if (cls.classification === 'LOADING') {
            // Still loading even after settle retries — never fall through into 26s COLLECTING stall!
            const dirLabel = this.direction > 0 ? 'EAST' : 'WEST';
            this.hud.update({ status: '⏳ 지도 결과 대기 중...', direction: dirLabel, distance: this.dist });
            await sleep(timings.emptyDelayMs);
            continue;
          }

          if (cls.classification === 'EMPTY_CONFIRMED') {
            if (this.obstacleCtrl) {
              const obsStep = this.obstacleCtrl.onEmptyConfirmed();
              this.noResStreak = obsStep.consecutiveEmpty || 0;

              if (obsStep.action === 'CONTINUE_ROW') {
                const dirLabel = this.direction > 0 ? 'EAST' : 'WEST';
                this.hud.update({
                  status: `🌊 빈 구역 (${obsStep.consecutiveEmpty}/${this.emptySkipThreshold})`,
                  direction: dirLabel,
                  distance: this.dist,
                  newLeads: scraper.totalLeads,
                  streak: `${obsStep.consecutiveEmpty}/${this.emptySkipThreshold}`
                });
                diagLog('CRUISER', 'EMPTY_SECTOR_CONFIRMED', {
                  consecutive: obsStep.consecutiveEmpty,
                  threshold: this.emptySkipThreshold,
                  failedCycles: obsStep.failedCycles,
                  reason: cls.reason
                });
                sendToXpider({
                  action: 'cruiserUpdate',
                  data: {
                    direction: dirLabel,
                    distance: this.dist,
                    newLeads: scraper.totalLeads,
                    status: `빈 구역 (${obsStep.consecutiveEmpty}/${this.emptySkipThreshold}) — 이동 중`
                  }
                });
                // [RC62] Honor Scanning Speed slider even across empty sectors!
                await sleep(this._refreshSpeedTimings().emptyDelayMs);
                continue;
              }

              if (obsStep.action === 'START_OBSTACLE_ESCAPE') {
                diagLog('CRUISER', 'OBSTACLE_ESCAPE_CYCLE_START', {
                  cycleNumber: obsStep.cycleNumber,
                  maxCycles: obsStep.maxCycles,
                  sameDirMoves: obsStep.sameDirMoves,
                  nextLineMoves: obsStep.nextLineMoves,
                  direction: this.direction > 0 ? 'EAST' : 'WEST'
                });
                const curTimings = this._refreshSpeedTimings();
                const escapeRes = await this.obstacleCtrl.executeEscapeCycle({
                  isActive: () => this.active,
                  getDirection: () => this.direction,
                  flipDirection: () => {
                    this.direction *= -1;
                    this.lineSteps = 0;
                    this.totalLines++;
                    return this.direction;
                  },
                  moveHorizontal: async (dir) => {
                    this.lineSteps++;
                    const mv = await this._panFastEscape('HORIZONTAL', dir);
                    if (mv && mv.moved && Number.isFinite(mv.actualMiles)) {
                      this.dist += mv.actualMiles;
                    }
                    return mv;
                  },
                  moveSouth: async (newDir) => {
                    const mv = await this._panFastEscape('REVERSE_SOUTH', newDir);
                    if (mv && mv.moved && Number.isFinite(mv.actualMiles)) {
                      this.dist += mv.actualMiles;
                    }
                    return mv;
                  },
                  searchAndCheckLeads: async () => {
                    const preCoords = parseMapCoordsFromUrl(window.location.href);
                    const preSigs = snapshotVisibleCardSignatures(document);
                    const chk = await this._searchAndObserveViewport(preCoords, preSigs, true, null);
                    if (chk.aborted || !this.active) return { hasLeads: false, aborted: true };
                    if (chk.cls.classification === 'BLOCKED') return { hasLeads: false, blocked: true, reason: chk.cls.reason };
                    const hasLeads = chk.cls.classification === 'HAS_RESULTS';
                    return { hasLeads, count: chk.obs ? chk.obs.listingCount : 0, cls: chk.cls };
                  },
                  onProgress: (p) => {
                    this.hud.update({
                      status: p.status,
                      direction: p.direction,
                      distance: this.dist,
                      newLeads: scraper.totalLeads,
                      streak: `사이클 ${p.cycleNumber}/${p.maxCycles}`
                    });
                    sendToXpider({
                      action: 'cruiserUpdate',
                      data: {
                        direction: p.direction,
                        distance: this.dist,
                        newLeads: scraper.totalLeads,
                        status: p.status
                      }
                    });
                  },
                  sleep,
                  stepDelayMs: curTimings.escapeStepDelayMs,
                  southDelayMs: curTimings.escapeSouthDelayMs
                });

                if (!this.active || escapeRes.outcome === 'STOPPED') break;
                if (escapeRes.outcome === 'BLOCKED') {
                  this.hud.update({ status: `⛔ ${escapeRes.reason || 'BLOCKED'}` });
                  this.stop();
                  break;
                }
                if (escapeRes.outcome === 'MOVE_FAILED') {
                  this.hud.update({ status: '⚠️ MAP_MOVE_FAILED' });
                  this.stop();
                  break;
                }
                if (escapeRes.outcome === 'OBSTACLE_PAUSE_REQUIRED') {
                  const pauseDecision = await this._pauseForObstacle(escapeRes);
                  if (pauseDecision !== 'RESUME' || !this.active) break;
                  // Resumed by operator at new map position -> re-anchor origin & scan immediately!
                  const resumeCoords = parseMapCoordsFromUrl(window.location.href);
                  if (resumeCoords && geo) {
                    this.originCoords = Object.assign({}, resumeCoords);
                    this.lastValidCoords = Object.assign({}, resumeCoords);
                    this.geoBounds = geo.createGeoBounds(this.originCoords, this.range, this.stepSize);
                  }
                  isFirstSector = true;
                  continue;
                }
                if (escapeRes.outcome === 'CYCLE_FAILED_CONTINUE_SCAN') {
                  this.noResStreak = escapeRes.consecutiveEmpty || 0;
                  diagLog('CRUISER', 'OBSTACLE_ESCAPE_CYCLE_FAILED', {
                    failedCycles: escapeRes.failedCycles,
                    maxCycles: escapeRes.maxCycles,
                    direction: escapeRes.direction
                  });
                  await sleep(this._refreshSpeedTimings().emptyDelayMs);
                  continue;
                }
                // LEADS_FOUND_SAME_DIR or LEADS_FOUND_NEXT_LINE -> fall through to harvest the newly discovered leads!
                this.noResStreak = 0;
                diagLog('CRUISER', 'OBSTACLE_ESCAPE_SUCCEEDED', {
                  outcome: escapeRes.outcome,
                  cycleNumber: escapeRes.cycleNumber
                });
              }
            }
          } else if (cls.classification === 'HAS_RESULTS') {
            this.noResStreak = 0;
            if (this.obstacleCtrl) this.obstacleCtrl.onLeadsFound();
          }
        } else {
          isFirstSector = false;
          this.lineSteps = 1;
          // Refresh search query capture on start sector
          const freshQ = getActiveSearchQuery(document, window);
          if (freshQ) this.searchQuery = freshQ;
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
          if (sectorRes && sectorRes.visibleCards > 0 && this.obstacleCtrl) {
            this.obstacleCtrl.onLeadsFound();
          }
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
    extractFeatureIdFromUrl,
    createNetworkPlaceCache,
    mergeNetworkDetailsIntoLead,
    parseSinglePreviewJson,
    attachRuntime
  };
}));
