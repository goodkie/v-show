/**
 * XPIDER Bing Maps Business Finder — Session-Aware Default Export Filename Builder (RC52 · MV3 CSP-Safe)
 *
 * Builds default export filenames from the active Bing Maps session metadata:
 *   `bingmap-<keyword>-<location>-<MMDDYY>.<ext>`
 *   Example: `bingmap-restaurant-new york-121226.csv`
 *
 * Resolution priority:
 *   - Keyword : Active tab URL `q=`/`what=` -> cached content.js session meta -> dominant lead category -> 'leads'
 *   - Location: Explicit `in`/`near` in `q=` or URL `where=` -> page title -> dominant city parsed from collected
 *               leads' addresses -> cached session meta (omitted cleanly if unavailable)
 *   - Date    : Local MMDDYY (e.g. Dec 12, 2026 -> `121226`)
 */
(function () {
  'use strict';
  if (typeof globalThis === 'undefined') return;
  if (globalThis.__XPIDER_BING_SESSION_EXPORT__) return;

  const SESSION_META_KEY = 'xpider_bing_session_meta_v1';

  function formatMmDdYy(dateObj) {
    const d = (dateObj instanceof Date && !Number.isNaN(dateObj.getTime())) ? dateObj : new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const yy = String(d.getFullYear()).slice(-2);
    return `${mm}${dd}${yy}`;
  }

  function sanitizeSegment(raw, maxLen) {
    const limit = maxLen || 40;
    const cleaned = String(raw || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
      .replace(/[,;()[\]{}]+/g, ' ')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit)
      .trim();
    return cleaned;
  }

  function sanitizeFullFilenameStem(raw) {
    return String(raw || '')
      .normalize('NFKC')
      .replace(/\.(?:csv|txt)$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
      .slice(0, 110);
  }

  function parseBingUrlSession(rawUrl) {
    const out = { query: '', location: '' };
    if (!rawUrl) return out;
    try {
      const u = new URL(String(rawUrl));
      const rawQ = (u.searchParams.get('q') || u.searchParams.get('what') || u.searchParams.get('ss') || '').trim();
      const rawWhere = (u.searchParams.get('where') || u.searchParams.get('where1') || u.searchParams.get('loc') || '').trim();
      if (rawQ) {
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

  function extractCityFromAddress(address) {
    const addr = String(address || '').trim();
    if (!addr || /^n\/a$/i.test(addr) || addr.length < 4) return '';

    // 1. US / CA standard: "... , City, ST 12345" or "... , City, ST"
    const usMatch = addr.match(/,\s*([A-Za-z][A-Za-z .'-]{1,35}?)\s*,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?|\s+[A-Z]\d[A-Z]\s?\d[A-Z]\d)?(?:\s*,\s*(?:USA|US|United States|Canada))?\s*$/i);
    if (usMatch && usMatch[1]) {
      const candidate = usMatch[1].trim();
      if (!/^\d/.test(candidate) && !/\b(?:suite|ste|apt|unit|floor|fl|bldg)\b/i.test(candidate)) {
        return candidate;
      }
    }

    // 2. Korean address: "서울특별시 강남구 ..." or "경기도 성남시 ..."
    const krMatch = addr.match(/([가-힣]{2,10}(?:특별시|광역시|특별자치시|도)?\s*[가-힣]{1,8}(?:시|군|구))/);
    if (krMatch && krMatch[1]) {
      return krMatch[1].trim();
    }

    // 3. Generic comma-separated fallback: second-to-last non-numeric token
    const parts = addr.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      for (let i = parts.length - 2; i >= 0; i--) {
        const seg = parts[i].replace(/\b\d{4,6}(?:-\d{4})?\b/g, '').trim();
        if (seg.length >= 2 && seg.length <= 35 && !/^\d+/.test(seg) && !/\b(?:st|street|ave|avenue|rd|road|blvd|dr|drive|ln|lane|hwy|rte|route|suite|ste|apt)\b\.?$/i.test(seg)) {
          return seg;
        }
      }
    }
    return '';
  }

  function extractDominantLocationFromLeads(leads) {
    if (!Array.isArray(leads) || leads.length === 0) return '';
    const counts = new Map();
    const limit = Math.min(leads.length, 400);
    for (let i = 0; i < limit; i++) {
      const rec = leads[i];
      if (!rec || !rec.address) continue;
      const city = sanitizeSegment(extractCityFromAddress(rec.address), 32);
      if (!city || city.length < 2) continue;
      counts.set(city, (counts.get(city) || 0) + 1);
    }
    let best = '';
    let bestCount = 0;
    for (const [city, c] of counts.entries()) {
      if (c > bestCount) {
        best = city;
        bestCount = c;
      }
    }
    return best;
  }

  function extractDominantCategoryFromLeads(leads) {
    if (!Array.isArray(leads) || leads.length === 0) return '';
    const counts = new Map();
    const limit = Math.min(leads.length, 200);
    for (let i = 0; i < limit; i++) {
      const rec = leads[i];
      const rawCat = rec && rec.category ? String(rec.category).trim() : '';
      if (!rawCat || /^n\/a$/i.test(rawCat)) continue;
      const cat = sanitizeSegment(rawCat.split(/[·,|/]/)[0], 28);
      if (!cat || cat.length < 2) continue;
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
    let best = '';
    let bestCount = 0;
    for (const [cat, c] of counts.entries()) {
      if (c > bestCount) {
        best = cat;
        bestCount = c;
      }
    }
    return best;
  }

  function buildSessionExportStem({
    platform = 'bingmap',
    tabUrl = '',
    tabTitle = '',
    cachedMeta = null,
    leads = [],
    date = new Date()
  } = {}) {
    const fromTabUrl = parseBingUrlSession(tabUrl);
    const fromTabTitle = parseBingTitleSession(tabTitle);
    const cached = (cachedMeta && typeof cachedMeta === 'object') ? cachedMeta : {};

    const rawQuery = fromTabUrl.query || cached.query || fromTabTitle.query || extractDominantCategoryFromLeads(leads) || 'leads';
    const querySeg = sanitizeSegment(rawQuery, 36) || 'leads';

    const rawLoc = fromTabUrl.location || cached.location || fromTabTitle.location || extractDominantLocationFromLeads(leads) || '';
    let locSeg = sanitizeSegment(rawLoc, 36);
    // Avoid duplicating identical keyword & location
    if (locSeg && locSeg === querySeg) locSeg = '';

    const mmddyy = formatMmDdYy(date);
    const parts = [sanitizeSegment(platform, 16) || 'bingmap', querySeg];
    if (locSeg) parts.push(locSeg);
    parts.push(mmddyy);
    return parts.join('-');
  }

  function buildExportFilename(kind, stem) {
    const cleanStem = sanitizeFullFilenameStem(stem) || `bingmap-leads-${formatMmDdYy(new Date())}`;
    const k = String(kind || 'csv').toLowerCase();
    if (k === 'txt') return `${cleanStem}.txt`;
    if (k === 'sheet') return `${cleanStem}-sheet.csv`;
    return `${cleanStem}.csv`;
  }

  let latestSessionCache = { tabUrl: '', tabTitle: '', cachedMeta: null };
  let userEditedStem = false;

  function queryActiveTabAndStorage() {
    return new Promise((resolve) => {
      const done = { tabUrl: '', tabTitle: '', cachedMeta: null };
      let pending = 2;
      const finishOne = () => {
        pending--;
        if (pending <= 0) {
          latestSessionCache = Object.assign({}, done);
          resolve(done);
        }
      };

      try {
        if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.query === 'function') {
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (!(chrome.runtime && chrome.runtime.lastError) && tabs && tabs[0]) {
              const u = String(tabs[0].url || '');
              if (/bing\.com\/maps/i.test(u)) {
                done.tabUrl = u;
                done.tabTitle = String(tabs[0].title || '');
              }
            }
            finishOne();
          });
        } else {
          finishOne();
        }
      } catch (_) { finishOne(); }

      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function') {
          chrome.storage.local.get([SESSION_META_KEY], (res) => {
            if (!(chrome.runtime && chrome.runtime.lastError) && res && res[SESSION_META_KEY]) {
              done.cachedMeta = res[SESSION_META_KEY];
            }
            finishOne();
          });
        } else {
          finishOne();
        }
      } catch (_) { finishOne(); }
    });
  }

  function refreshExportFilenamePreview(leadsOverride) {
    const leads = Array.isArray(leadsOverride)
      ? leadsOverride
      : (typeof window !== 'undefined' && Array.isArray(window.latestScrapedData) ? window.latestScrapedData : []);
    return queryActiveTabAndStorage().then((ctx) => {
      const stem = buildSessionExportStem({
        platform: 'bingmap',
        tabUrl: ctx.tabUrl,
        tabTitle: ctx.tabTitle,
        cachedMeta: ctx.cachedMeta,
        leads
      });
      if (typeof document !== 'undefined') {
        const input = document.getElementById('xpiderExportFilenameInput');
        if (input && !userEditedStem) {
          input.value = stem;
          input.placeholder = stem;
        }
      }
      return stem;
    });
  }

  function resolveExportFilenameSync(kind, leads) {
    if (typeof document !== 'undefined') {
      const input = document.getElementById('xpiderExportFilenameInput');
      if (input && input.value && input.value.trim()) {
        return buildExportFilename(kind, input.value.trim());
      }
    }
    const stem = buildSessionExportStem({
      platform: 'bingmap',
      tabUrl: latestSessionCache.tabUrl,
      tabTitle: latestSessionCache.tabTitle,
      cachedMeta: latestSessionCache.cachedMeta,
      leads: Array.isArray(leads) ? leads : []
    });
    return buildExportFilename(kind, stem);
  }

  async function resolveExportFilenameAsync(kind, leads) {
    if (typeof document !== 'undefined') {
      const input = document.getElementById('xpiderExportFilenameInput');
      if (input && userEditedStem && input.value && input.value.trim()) {
        return buildExportFilename(kind, input.value.trim());
      }
    }
    const stem = await refreshExportFilenamePreview(leads);
    return buildExportFilename(kind, stem);
  }

  function wireExportFilenameUi() {
    if (typeof document === 'undefined') return;
    const input = document.getElementById('xpiderExportFilenameInput');
    const resetBtn = document.getElementById('xpiderExportFilenameAutoBtn');
    if (input && !input.dataset.xpiderWired) {
      input.dataset.xpiderWired = '1';
      input.addEventListener('input', () => {
        userEditedStem = Boolean(input.value && input.value.trim());
      });
    }
    if (resetBtn && !resetBtn.dataset.xpiderWired) {
      resetBtn.dataset.xpiderWired = '1';
      resetBtn.addEventListener('click', () => {
        userEditedStem = false;
        refreshExportFilenamePreview();
      });
    }
    refreshExportFilenamePreview();
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function') {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'local' && (changes[SESSION_META_KEY] || changes.scrapedData)) {
            if (!userEditedStem) refreshExportFilenamePreview();
          }
        });
      }
    } catch (_) {}
  }

  globalThis.buildXpiderBingExportFilenameSync = resolveExportFilenameSync;
  globalThis.buildXpiderBingExportFilenameAsync = resolveExportFilenameAsync;
  globalThis.refreshXpiderBingExportFilename = refreshExportFilenamePreview;
  globalThis.__XPIDER_BING_SESSION_EXPORT__ = Object.freeze({
    SESSION_META_KEY,
    formatMmDdYy,
    sanitizeSegment,
    sanitizeFullFilenameStem,
    parseBingUrlSession,
    parseBingTitleSession,
    extractCityFromAddress,
    extractDominantLocationFromLeads,
    extractDominantCategoryFromLeads,
    buildSessionExportStem,
    buildExportFilename,
    resolveExportFilenameSync,
    resolveExportFilenameAsync,
    refreshExportFilenamePreview,
    wireExportFilenameUi
  });

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', wireExportFilenameUi);
    } else {
      wireExportFilenameUi();
    }
  }
})();
