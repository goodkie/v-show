/**
 * XPIDER GMaps Business Finder — Session-Aware Default Export Filename Builder (RC55 · MV3 CSP-Safe)
 *
 * Builds default export filenames from the active Google Maps session metadata:
 *   `gmap-<keyword>-<location>-<MMDDYY>.<ext>`
 *   Example: `gmap-restaurant-new york-121726.csv`
 *
 * Resolution priority:
 *   - Keyword : Active tab URL `/maps/search/<query>` or `?q=` -> cached content.js session meta ->
 *               tab title -> dominant lead category -> 'leads'
 *   - Location: Explicit `in`/`near`/`around` or comma segment in query -> cached session meta ->
 *               dominant city parsed from collected leads' addresses (omitted cleanly if unavailable)
 *   - Date    : Local MMDDYY (e.g. Dec 17, 2026 -> `121726`)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.__XPIDER_GMAPS_SESSION_EXPORT__ = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  const SESSION_META_KEY = 'xpider_gmaps_session_meta_v1';

  function formatMmDdYy(dateObj) {
    const d = (dateObj instanceof Date && !Number.isNaN(dateObj.getTime())) ? dateObj : new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const yy = String(d.getFullYear()).slice(-2);
    return `${mm}${dd}${yy}`;
  }

  function sanitizeSegment(raw, maxLen) {
    const limit = maxLen || 40;
    return String(raw || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
      .replace(/[,;()[\]{}]+/g, ' ')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit)
      .trim();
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

  function splitQueryAndLocation(rawText) {
    const out = { query: '', location: '' };
    const t = String(rawText || '').trim();
    if (!t) return out;
    const prep = t.match(/^(.+?)\s+(?:in|near|around)\s+(.+)$/i);
    if (prep && prep[1].trim() && prep[2].trim()) {
      out.query = prep[1].trim();
      out.location = prep[2].trim();
      return out;
    }
    if (t.includes(',')) {
      const parts = t.split(',').map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        out.query = parts[0];
        out.location = parts[1];
        return out;
      }
    }
    out.query = t;
    return out;
  }

  function parseGmapsUrlSession(rawUrl) {
    const out = { query: '', location: '' };
    if (!rawUrl) return out;
    try {
      const s = String(rawUrl);
      const m = s.match(/\/maps\/search\/([^/@?#]+)/i);
      if (m && m[1]) {
        const decoded = decodeURIComponent(m[1].replace(/\+/g, ' ')).trim();
        return splitQueryAndLocation(decoded);
      }
      const u = new URL(s);
      const q = (u.searchParams.get('q') || u.searchParams.get('query') || '').trim();
      if (q) return splitQueryAndLocation(q);
    } catch (_) {}
    return out;
  }

  function parseGmapsTitleSession(rawTitle) {
    const out = { query: '', location: '' };
    const t = String(rawTitle || '')
      .replace(/\s*[-–|]\s*Google\s*(?:Maps|지도).*$/i, '')
      .trim();
    if (!t || /^google\s*(?:maps|지도)$/i.test(t)) return out;
    const split = splitQueryAndLocation(t);
    out.query = split.query;
    out.location = split.location;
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

    // 3. Generic comma-separated fallback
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
    platform = 'gmap',
    tabUrl = '',
    tabTitle = '',
    cachedMeta = null,
    leads = [],
    date = new Date()
  } = {}) {
    const fromTabUrl = parseGmapsUrlSession(tabUrl);
    const fromTabTitle = parseGmapsTitleSession(tabTitle);
    const cached = (cachedMeta && typeof cachedMeta === 'object') ? cachedMeta : {};

    const rawQuery = fromTabUrl.query || cached.query || fromTabTitle.query || extractDominantCategoryFromLeads(leads) || 'leads';
    const querySeg = sanitizeSegment(rawQuery, 36) || 'leads';

    const rawLoc = fromTabUrl.location || cached.location || fromTabTitle.location || extractDominantLocationFromLeads(leads) || '';
    let locSeg = sanitizeSegment(rawLoc, 36);
    if (locSeg && locSeg === querySeg) locSeg = '';

    const mmddyy = formatMmDdYy(date);
    const parts = [sanitizeSegment(platform, 16) || 'gmap', querySeg];
    if (locSeg) parts.push(locSeg);
    parts.push(mmddyy);
    return parts.join('-');
  }

  function buildExportFilename(kind, stem) {
    const cleanStem = sanitizeFullFilenameStem(stem) || `gmap-leads-${formatMmDdYy(new Date())}`;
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
              if (/google\.[a-z.]+\/maps/i.test(u)) {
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
        platform: 'gmap',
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
      platform: 'gmap',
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

  function injectExportFilenameUI() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('xpiderExportFilenameWrap')) return;
    const exportSection = document.querySelector('.export-section');
    const exportBtns = exportSection && exportSection.querySelector('.export-btns');
    if (!exportSection || !exportBtns) return;

    const wrap = document.createElement('div');
    wrap.id = 'xpiderExportFilenameWrap';
    wrap.style.cssText = 'margin: 0 0 10px 0; padding: 8px 10px; border-radius: 8px; background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(56, 189, 248, 0.25);';

    const hdr = document.createElement('div');
    hdr.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 5px; font-size: 10.5px; color: #94a3b8;';
    const lbl = document.createElement('span');
    lbl.textContent = '📄 파일명 (자동: gmap-검색어-지역-날짜)';
    lbl.style.cssText = 'font-weight: 700; color: #cbd5e1;';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.id = 'xpiderExportFilenameAutoBtn';
    resetBtn.textContent = '↻ 자동';
    resetBtn.title = '현재 구글맵 검색 세션 정보로 파일명 다시 생성';
    resetBtn.style.cssText = 'font-size: 10px; padding: 2px 7px; border-radius: 5px; border: 1px solid rgba(56,189,248,0.4); background: rgba(56,189,248,0.14); color: #38bdf8; cursor: pointer;';
    hdr.appendChild(lbl);
    hdr.appendChild(resetBtn);

    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'xpiderExportFilenameInput';
    input.placeholder = `gmap-leads-${formatMmDdYy(new Date())}`;
    input.autocomplete = 'off';
    input.style.cssText = 'width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 6px; border: 1px solid rgba(148,163,184,0.35); background: #020617; color: #f8fafc; font-family: Consolas, monospace; font-size: 11px;';

    input.addEventListener('input', () => {
      userEditedStem = Boolean(input.value.trim());
    });
    resetBtn.addEventListener('click', () => {
      userEditedStem = false;
      refreshExportFilenamePreview();
    });

    wrap.appendChild(hdr);
    wrap.appendChild(input);
    exportSection.insertBefore(wrap, exportBtns);
    refreshExportFilenamePreview();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', injectExportFilenameUI);
    } else {
      injectExportFilenameUI();
    }
    try {
      if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.onUpdated) {
        chrome.tabs.onUpdated.addListener(() => {
          if (!userEditedStem) refreshExportFilenamePreview();
        });
      }
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes) => {
          if (!userEditedStem && (changes[SESSION_META_KEY] || changes.scrapedData)) {
            refreshExportFilenamePreview(changes.scrapedData && changes.scrapedData.newValue);
          }
        });
      }
    } catch (_) {}
  }

  return {
    SESSION_META_KEY,
    formatMmDdYy,
    sanitizeSegment,
    sanitizeFullFilenameStem,
    splitQueryAndLocation,
    parseGmapsUrlSession,
    parseGmapsTitleSession,
    extractCityFromAddress,
    extractDominantLocationFromLeads,
    extractDominantCategoryFromLeads,
    buildSessionExportStem,
    buildExportFilename,
    refreshExportFilenamePreview,
    resolveExportFilenameSync,
    resolveExportFilenameAsync,
    injectExportFilenameUI
  };
}));
