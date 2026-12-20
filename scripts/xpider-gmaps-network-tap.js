/**
 * XPIDER GMaps Business Finder — Zero-Click Real-Time Business Details Network Tap (RC57 · MAIN World · MV3 CSP-Safe)
 *
 * Runs read-only in Google Maps MAIN world (`run_at: "document_start"`) to parse the official
 * `/search?tbm=map` & `/maps/preview/place` responses that Google Maps ALREADY fetches for the feed.
 *
 * Extracts full Business Details that Google Maps 2026 hides from list-card DOM:
 *   - Official Website URL (`node[7][0]`)
 *   - Phone Number (`node[178][0][0]`)
 *   - Full Formatted Address incl. City/State/ZIP (`node[39]` / `node[18]`)
 *   - Category (`node[13][0]`), Rating (`node[4][7]`), Reviews (`node[4][8]`), Social URLs
 *
 * Strictly READ-ONLY: never alters requests/responses, never opens tabs, never clicks cards, never moves camera.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    factory(root);
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (win) {
  'use strict';

  const MSG_PLACES = 'XPIDER_GMAPS_NET_PLACES';
  const MSG_REPLAY = 'XPIDER_GMAPS_NET_REPLAY';
  const MAP_URL_RE = /\/search\?[^#]*tbm=map|\/maps\/preview\/place|\/maps\/rpc\//i;
  const FEATURE_ID_RE = /^0x[0-9a-f]+:0x[0-9a-f]+$/i;
  const GOOGLE_HOST_RE = /(?:^|\.)(?:google\.[a-z.]+|gstatic\.com|ggpht\.com|googleusercontent\.com|goo\.gl|g\.page|schema\.org|w3\.org)$/i;
  const SOCIAL_URL_RE = /^https?:\/\/(?:www\.)?(?:facebook\.com|instagram\.com|twitter\.com|x\.com|linkedin\.com|youtube\.com|tiktok\.com)\//i;
  const MAX_CACHE_ENTRIES = 3000;

  function stripXssiPrefix(text) {
    return String(text || '').replace(/^\)\]\}'\s*\r?\n?/, '');
  }

  function unwrapWebsiteUrl(raw) {
    if (typeof raw !== 'string') return '';
    let s = raw.trim();
    if (!s) return '';
    if (/^\/url\?/i.test(s)) {
      s = 'https://www.google.com' + s;
    }
    try {
      const u = new URL(s);
      if (/google\.[a-z.]+$/i.test(u.hostname) && u.pathname === '/url') {
        const q = u.searchParams.get('q') || u.searchParams.get('url') || '';
        if (/^https?:\/\//i.test(q)) s = q.trim();
      }
    } catch (_) {}
    if (!/^https?:\/\//i.test(s)) return '';
    try {
      const parsed = new URL(s);
      if (GOOGLE_HOST_RE.test(parsed.hostname)) return '';
      if (SOCIAL_URL_RE.test(parsed.href)) return '';
      return parsed.href;
    } catch (_) {
      return '';
    }
  }

  function cleanPhone(raw) {
    if (typeof raw !== 'string') return '';
    let s = raw.replace(/^tel:/i, '').trim();
    if (!s || /[\r\n]/.test(s)) return '';
    const digits = s.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return '';
    return s;
  }

  function extractWebsiteFromNode(node) {
    if (!Array.isArray(node)) return '';
    const w7 = node[7];
    if (Array.isArray(w7)) {
      const primary = unwrapWebsiteUrl(w7[0]);
      if (primary) return primary;
      for (let i = 0; i < Math.min(w7.length, 6); i++) {
        const cand = unwrapWebsiteUrl(w7[i]);
        if (cand) return cand;
      }
    } else if (typeof w7 === 'string') {
      const primary = unwrapWebsiteUrl(w7);
      if (primary) return primary;
    }
    return '';
  }

  function extractPhoneFromNode(node) {
    if (!Array.isArray(node)) return '';
    const p178 = node[178];
    if (Array.isArray(p178) && Array.isArray(p178[0])) {
      const direct = cleanPhone(p178[0][0]);
      if (direct) return direct;
      const e164 = cleanPhone(p178[0][3]);
      if (e164) return e164;
      if (Array.isArray(p178[0][1]) && Array.isArray(p178[0][1][0])) {
        const nested = cleanPhone(p178[0][1][0][0]);
        if (nested) return nested;
      }
    }
    return '';
  }

  function extractAddressFromNode(node, name) {
    if (!Array.isArray(node)) return '';
    if (typeof node[39] === 'string' && node[39].trim().length >= 4) {
      return node[39].trim();
    }
    if (typeof node[18] === 'string' && node[18].trim().length >= 4) {
      let a = node[18].trim();
      if (name && a.toLowerCase().startsWith(name.toLowerCase() + ',')) {
        a = a.slice(name.length + 1).trim();
      }
      if (a.length >= 4) return a;
    }
    if (Array.isArray(node[2]) && node[2].length > 0 && node[2].every((x) => typeof x === 'string')) {
      const joined = node[2].join(', ').trim();
      if (joined.length >= 4) return joined;
    }
    return '';
  }

  function extractSocialsFromNode(node) {
    const out = new Set();
    const scan = (val, depth) => {
      if (depth > 4 || out.size >= 6) return;
      if (typeof val === 'string') {
        if (SOCIAL_URL_RE.test(val.trim())) out.add(val.trim());
        return;
      }
      if (Array.isArray(val)) {
        for (let i = 0; i < Math.min(val.length, 25); i++) {
          scan(val[i], depth + 1);
        }
      }
    };
    if (Array.isArray(node)) {
      // Targeted indices where Google Maps places links/actions without walking huge review arrays
      for (const idx of [7, 51, 57, 75, 100, 150, 175]) {
        if (node[idx]) scan(node[idx], 0);
      }
    }
    return out.size > 0 ? Array.from(out).join(', ') : '';
  }

  function extractPlacesFromJsonRoot(rootNode) {
    const places = [];
    const seenFeatureIds = new Set();

    function walk(node, depth) {
      if (!Array.isArray(node) || depth > 12) return;
      if (typeof node[10] === 'string' && FEATURE_ID_RE.test(node[10]) &&
          typeof node[11] === 'string' && node[11].trim().length >= 1) {
        const featureId = node[10];
        if (!seenFeatureIds.has(featureId)) {
          seenFeatureIds.add(featureId);
          const name = node[11].trim();
          const placeId = (typeof node[78] === 'string' && node[78].trim()) ? node[78].trim() : featureId;
          const website = extractWebsiteFromNode(node);
          const phone = extractPhoneFromNode(node);
          const address = extractAddressFromNode(node, name);
          const category = (Array.isArray(node[13]) && typeof node[13][0] === 'string') ? node[13][0].trim() : '';
          const rating = (Array.isArray(node[4]) && typeof node[4][7] === 'number' && Number.isFinite(node[4][7])) ? String(node[4][7]) : '';
          const reviews = (Array.isArray(node[4]) && typeof node[4][8] === 'number' && Number.isFinite(node[4][8])) ? String(node[4][8]) : '';
          const social = extractSocialsFromNode(node);
          if (website || phone || address || category) {
            places.push({
              featureId,
              placeId,
              name,
              website: website || 'N/A',
              phone: phone || 'N/A',
              address: address || 'N/A',
              category: category || 'N/A',
              rating: rating || 'N/A',
              reviews: reviews || '0',
              social: social || 'N/A'
            });
          }
        }
        return;
      }
      for (let i = 0; i < node.length; i++) {
        if (Array.isArray(node[i])) walk(node[i], depth + 1);
      }
    }

    walk(rootNode, 0);
    return places;
  }

  function parseMapsResponseText(rawText) {
    if (typeof rawText !== 'string' || rawText.length < 40) return [];
    try {
      const cleaned = stripXssiPrefix(rawText);
      const outer = JSON.parse(cleaned);
      if (outer && typeof outer === 'object' && !Array.isArray(outer) && typeof outer.d === 'string') {
        const inner = JSON.parse(stripXssiPrefix(outer.d));
        return extractPlacesFromJsonRoot(inner);
      }
      if (Array.isArray(outer)) {
        return extractPlacesFromJsonRoot(outer);
      }
    } catch (_) {}
    return [];
  }

  function parseAppInitState(appInitState) {
    if (!Array.isArray(appInitState)) return [];
    const merged = [];
    const seen = new Set();
    const pushAll = (list) => {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (!p || !p.featureId || seen.has(p.featureId)) continue;
        seen.add(p.featureId);
        merged.push(p);
      }
    };
    const scanSlot = (val, depth) => {
      if (depth > 4) return;
      if (typeof val === 'string' && val.length > 100 && (val.startsWith(")]}'") || val.includes('0x'))) {
        pushAll(parseMapsResponseText(val));
      } else if (Array.isArray(val)) {
        pushAll(extractPlacesFromJsonRoot(val));
        for (let i = 0; i < Math.min(val.length, 15); i++) {
          scanSlot(val[i], depth + 1);
        }
      }
    };
    scanSlot(appInitState, 0);
    return merged;
  }

  // Runtime MAIN-world hook installation (browser only, strictly idempotent)
  if (win && typeof win.addEventListener === 'function' && !win.__XPIDER_GMAPS_NET_TAP__) {
    win.__XPIDER_GMAPS_NET_TAP__ = true;
    const cacheByFeatureId = new Map();

    const publishPlaces = (places) => {
      if (!Array.isArray(places) || places.length === 0) return;
      for (let i = 0; i < places.length; i++) {
        const p = places[i];
        if (!p || !p.featureId) continue;
        cacheByFeatureId.set(p.featureId, p);
        if (cacheByFeatureId.size > MAX_CACHE_ENTRIES) {
          const oldestKey = cacheByFeatureId.keys().next().value;
          if (oldestKey) cacheByFeatureId.delete(oldestKey);
        }
      }
      try {
        const targetOrigin = (win.location && win.location.origin && win.location.origin !== 'null') ? win.location.origin : '*';
        win.postMessage({ type: MSG_PLACES, places }, targetOrigin);
      } catch (_) {}
    };

    const inspectPayload = (urlStr, bodyText) => {
      if (!MAP_URL_RE.test(String(urlStr || ''))) return;
      const found = parseMapsResponseText(bodyText);
      if (found.length > 0) publishPlaces(found);
    };

    // 1. Hook XMLHttpRequest (Google Maps primary transport for /search?tbm=map)
    try {
      if (win.XMLHttpRequest && win.XMLHttpRequest.prototype) {
        const origOpen = win.XMLHttpRequest.prototype.open;
        const origSend = win.XMLHttpRequest.prototype.send;
        win.XMLHttpRequest.prototype.open = function (method, url) {
          try { this.__xpiderMapsUrl = String(url || ''); } catch (_) {}
          return origOpen.apply(this, arguments);
        };
        win.XMLHttpRequest.prototype.send = function () {
          try {
            const reqUrl = this.__xpiderMapsUrl || '';
            if (MAP_URL_RE.test(reqUrl)) {
              this.addEventListener('load', function () {
                try {
                  if (typeof this.responseText === 'string') {
                    inspectPayload(this.responseURL || reqUrl, this.responseText);
                  }
                } catch (_) {}
              });
            }
          } catch (_) {}
          return origSend.apply(this, arguments);
        };
      }
    } catch (_) {}

    // 2. Hook window.fetch (secondary / newer RPC transport)
    try {
      if (typeof win.fetch === 'function') {
        const origFetch = win.fetch;
        win.fetch = function (input) {
          const reqUrl = typeof input === 'string' ? input : (input && input.url ? String(input.url) : '');
          const prom = origFetch.apply(this, arguments);
          if (MAP_URL_RE.test(reqUrl) && prom && typeof prom.then === 'function') {
            prom.then((res) => {
              try {
                if (res && typeof res.clone === 'function') {
                  res.clone().text().then((txt) => inspectPayload(res.url || reqUrl, txt)).catch(() => {});
                }
              } catch (_) {}
            }).catch(() => {});
          }
          return prom;
        };
      }
    } catch (_) {}

    // 3. Parse initial APP_INITIALIZATION_STATE & respond to isolated-world replay handshakes
    const flushInitState = () => {
      try {
        if (Array.isArray(win.APP_INITIALIZATION_STATE)) {
          const initPlaces = parseAppInitState(win.APP_INITIALIZATION_STATE);
          if (initPlaces.length > 0) publishPlaces(initPlaces);
        }
      } catch (_) {}
    };

    win.addEventListener('message', (e) => {
      if (!e || e.source !== win || !e.data || e.data.type !== MSG_REPLAY) return;
      flushInitState();
      if (cacheByFeatureId.size > 0) {
        try {
          const targetOrigin = (win.location && win.location.origin && win.location.origin !== 'null') ? win.location.origin : '*';
          win.postMessage({ type: MSG_PLACES, places: Array.from(cacheByFeatureId.values()) }, targetOrigin);
        } catch (_) {}
      }
    });

    if (typeof document !== 'undefined' && document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', flushInitState, { once: true });
    } else {
      setTimeout(flushInitState, 0);
    }
  }

  return {
    MSG_PLACES,
    MSG_REPLAY,
    MAP_URL_RE,
    stripXssiPrefix,
    unwrapWebsiteUrl,
    cleanPhone,
    extractPlacesFromJsonRoot,
    parseMapsResponseText,
    parseAppInitState
  };
}));
