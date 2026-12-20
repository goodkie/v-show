/**
 * XPIDER Shared AutoCruiser Pro Precision Geo-Navigation Engine (RC62 · GMaps & BingMaps · MV3 CSP-Safe)
 *
 * Permanently eliminates all 6 AutoCruiser Pro navigation defects in BOTH GMaps & BingMaps:
 *  1. Exact Map Drag Step Size (Mi -> px via Web Mercator milesPerPixel(lat, zoom)) with
 *     closed-loop multi-drag verification so 3.5 Mi moves ~3.5 Mi (never 60 Mi or 480 Mi!).
 *  2. Real Haversine Geographic Distance for COVERED (never fake `dist += stepSize` arithmetic).
 *  3. Real Geographic Bounding Box for Exploration Range (origin lat/lng + rangeMiles east/south),
 *     never stepping out into other states/countries/continents.
 *  4. Camera Teleport & Auto-Zoom-Out Guard: detects sudden continent jumps or zoom drops (>=1.5z),
 *     rejects foreign results, skips bogus distance accumulation, and restores camera/zoom cleanly.
 *  5. Unified Scanning Speed (Delay) timings across ALL phases (populated sectors, empty sectors,
 *     obstacle-escape moves, post-move settle, and BingMaps wait — removing the broken 2000ms floor).
 *  6. Supports BOTH Google Maps `@lat,lng,Zz` AND `@lat,lng,Mm` altitude URLs, plus Bing Maps
 *     `cp=lat~lng&lvl=Z` and `mb=`/`bb=` bounding-box URLs.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.XpiderCruiserGeoNav = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  const EARTH_RADIUS_MILES = 3958.7613;
  const METERS_PER_MILE = 1609.344;
  const MERCATOR_BASE_MPP = 156543.03392; // meters/pixel at equator, zoom 0 (256px tile)
  const MILES_PER_DEG_LAT = 69.0548;
  const MILES_PER_DEG_LNG_EQ = 69.172;
  const MIN_STEP_MILES = 0.5;
  const MAX_STEP_MILES = 30.0;
  const MIN_RANGE_MILES = 1.0;
  const MAX_RANGE_MILES = 500.0;
  const MIN_SPEED_MULT = 0.1;
  const MAX_SPEED_MULT = 3.0;
  const MAX_SUB_DRAGS = 8;

  function clampNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function degToRad(d) {
    return (Number(d) || 0) * Math.PI / 180;
  }

  /**
   * Exact great-circle distance in statute miles between two `{ lat, lng }` points.
   */
  function haversineMiles(a, b) {
    if (!a || !b) return 0;
    const lat1 = Number(a.lat);
    const lng1 = Number(a.lng);
    const lat2 = Number(b.lat);
    const lng2 = Number(b.lng);
    if (!Number.isFinite(lat1) || !Number.isFinite(lng1) || !Number.isFinite(lat2) || !Number.isFinite(lng2)) {
      return 0;
    }
    const dLat = degToRad(lat2 - lat1);
    const dLng = degToRad(lng2 - lng1);
    const sLat = Math.sin(dLat / 2);
    const sLng = Math.sin(dLng / 2);
    const h = sLat * sLat + Math.cos(degToRad(lat1)) * Math.cos(degToRad(lat2)) * sLng * sLng;
    const c = 2 * Math.atan2(Math.sqrt(Math.min(1, h)), Math.sqrt(Math.max(0, 1 - h)));
    return EARTH_RADIUS_MILES * c;
  }

  /**
   * Web Mercator ground resolution in statute miles per CSS pixel at `(lat, zoom)`.
   */
  function milesPerPixel(lat, zoom) {
    const clampedLat = clampNumber(lat, -85, 85, 40);
    const z = clampNumber(zoom, 2, 21, 13);
    const metersPerPx = (MERCATOR_BASE_MPP * Math.cos(degToRad(clampedLat))) / Math.pow(2, z);
    return Math.max(1e-7, metersPerPx / METERS_PER_MILE);
  }

  /**
   * Converts Google Maps 3D/globe altitude (`@lat,lng,12500m`) to equivalent Web Mercator zoom.
   */
  function altitudeMetersToZoom(altMeters, lat, viewportHeightPx) {
    const alt = Math.max(50, Number(altMeters) || 10000);
    const vh = Math.max(360, Number(viewportHeightPx) || 700);
    // Google Maps globe vertical FOV ~35 deg -> visible ground span ~ 2 * alt * tan(17.5 deg) = 0.6306 * alt
    const visibleMeters = alt * 0.6306;
    const mpp = visibleMeters / vh;
    const clampedLat = clampNumber(lat, -85, 85, 40);
    const rawZ = Math.log2((MERCATOR_BASE_MPP * Math.cos(degToRad(clampedLat))) / Math.max(1e-4, mpp));
    return clampNumber(rawZ, 2, 21, 13);
  }

  /**
   * Recommends a sensible Web Mercator zoom level where `stepMiles` spans ~42% of the map canvas
   * (so 1 clean drag = 1 exact step and business pins remain clearly loaded).
   */
  function idealZoomForStepMiles(stepMiles, lat, canvasWidthPx) {
    const step = clampNumber(stepMiles, MIN_STEP_MILES, MAX_STEP_MILES, 3.5);
    const w = Math.max(360, Number(canvasWidthPx) || 800);
    const targetPx = Math.max(200, Math.min(400, w * 0.42));
    const targetMppMeters = (step * METERS_PER_MILE) / targetPx;
    const clampedLat = clampNumber(lat, -85, 85, 40);
    const rawZ = Math.log2((MERCATOR_BASE_MPP * Math.cos(degToRad(clampedLat))) / Math.max(1e-4, targetMppMeters));
    return clampNumber(rawZ, 9.5, 16.5, 13);
  }

  /**
   * Parses `{ lat, lng, zoom, source }` from either Google Maps or Bing Maps URLs.
   */
  function parseGeoCoordsFromUrl(urlStr, opts = {}) {
    const s = String(urlStr || '');
    if (!s) return null;
    const vh = Number(opts.viewportHeightPx) || 700;
    const vw = Number(opts.viewportWidthPx) || 900;

    // 1. Google Maps @lat,lng,Zz (standard 2D zoom)
    const gZoom = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)z/);
    if (gZoom) {
      const lat = parseFloat(gZoom[1]);
      const lng = parseFloat(gZoom[2]);
      const zoom = parseFloat(gZoom[3]);
      if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(zoom)) {
        return { lat, lng, zoom: clampNumber(zoom, 2, 21, 13), source: 'gmaps_z' };
      }
    }

    // 2. Google Maps @lat,lng,Mm (3D/globe altitude meters)
    const gAlt = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)m/);
    if (gAlt) {
      const lat = parseFloat(gAlt[1]);
      const lng = parseFloat(gAlt[2]);
      const altM = parseFloat(gAlt[3]);
      if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(altM)) {
        return {
          lat,
          lng,
          zoom: altitudeMetersToZoom(altM, lat, vh),
          altitudeMeters: altM,
          source: 'gmaps_m'
        };
      }
    }

    // 3. Bing Maps cp=lat~lng & lvl=Z & mb=/bb=
    try {
      const u = new URL(s);
      const cpRaw = u.searchParams.get('cp') || u.searchParams.get('center') || '';
      const lvlRaw = u.searchParams.get('lvl') || u.searchParams.get('z') || '';
      const boxRaw = u.searchParams.get('mb') || u.searchParams.get('bb') || '';

      let boxCenter = null;
      let boxZoom = null;
      if (boxRaw) {
        const nums = boxRaw.match(/-?\d+(?:\.\d+)?/g);
        if (nums && nums.length >= 4) {
          const a = parseFloat(nums[0]);
          const b = parseFloat(nums[1]);
          const c = parseFloat(nums[2]);
          const d = parseFloat(nums[3]);
          if ([a, b, c, d].every(Number.isFinite)) {
            const latSpan = Math.abs(a - c);
            const lngSpan = Math.abs(b - d);
            boxCenter = { lat: (a + c) / 2, lng: (b + d) / 2 };
            if (lngSpan > 1e-5) {
              boxZoom = clampNumber(Math.log2((360 * vw) / (256 * lngSpan)), 2, 21, 13);
            } else if (latSpan > 1e-5) {
              boxZoom = clampNumber(Math.log2((180 * vh) / (256 * latSpan)), 2, 21, 13);
            }
          }
        }
      }

      if (cpRaw) {
        const m = cpRaw.match(/(-?\d+(?:\.\d+)?)[~,_\s]+(-?\d+(?:\.\d+)?)/);
        if (m) {
          const lat = parseFloat(m[1]);
          const lng = parseFloat(m[2]);
          const lvlNum = parseFloat(lvlRaw);
          const zoom = Number.isFinite(lvlNum) ? clampNumber(lvlNum, 2, 21, 13) : (boxZoom || 13);
          return { lat, lng, zoom, source: 'bing_cp' };
        }
      }
      if (boxCenter) {
        const lvlNum = parseFloat(lvlRaw);
        return {
          lat: boxCenter.lat,
          lng: boxCenter.lng,
          zoom: Number.isFinite(lvlNum) ? clampNumber(lvlNum, 2, 21, 13) : (boxZoom || 13),
          source: 'bing_box'
        };
      }
    } catch (_) {}

    // Regex fallback for non-standard/encoded Bing URLs
    const bm = s.match(/[?&#](?:cp|center)=(-?\d+(?:\.\d+)?)(?:[~,]|%7[eE]|%2[cC])(-?\d+(?:\.\d+)?)/);
    if (bm) {
      const lm = s.match(/[?&#]lvl=(\d+(?:\.\d+)?)/);
      return {
        lat: parseFloat(bm[1]),
        lng: parseFloat(bm[2]),
        zoom: lm ? clampNumber(parseFloat(lm[1]), 2, 21, 13) : 13,
        source: 'bing_regex'
      };
    }

    return null;
  }

  /**
   * Computes real geographic Exploration Range bounds anchored at `origin` (`{ lat, lng, zoom }`).
   * Serpentine starts at `origin`, sweeps EAST up to `origin + rangeMiles`, reverses WEST back to
   * `origin.lng` (with a small tolerance), and steps SOUTH down to `origin - rangeMiles`.
   */
  function createGeoBounds(origin, rangeMiles, stepMiles) {
    const safeOrigin = (origin && Number.isFinite(Number(origin.lat)) && Number.isFinite(Number(origin.lng)))
      ? {
        lat: Number(origin.lat),
        lng: Number(origin.lng),
        zoom: clampNumber(origin.zoom, 2, 21, 13)
      }
      : null;
    const range = clampNumber(rangeMiles, MIN_RANGE_MILES, MAX_RANGE_MILES, 25);
    const step = clampNumber(stepMiles, MIN_STEP_MILES, MAX_STEP_MILES, 3.5);
    if (!safeOrigin) return null;

    const cosLat = Math.max(0.15, Math.cos(degToRad(safeOrigin.lat)));
    const degLngPerMile = 1 / (MILES_PER_DEG_LNG_EQ * cosLat);
    const degLatPerMile = 1 / MILES_PER_DEG_LAT;

    // Primary sweep box: [origin.lng .. origin.lng + range], [origin.lat - range .. origin.lat]
    // Plus a slight west margin so obstacle-escape WEST moves don't bounce immediately at start.
    const eastBoundLng = safeOrigin.lng + range * degLngPerMile;
    const westTurnLng = safeOrigin.lng;
    const westHardLng = safeOrigin.lng - Math.min(range, Math.max(step * 2, range * 0.25)) * degLngPerMile;
    const southBoundLat = safeOrigin.lat - range * degLatPerMile;
    const northHardLat = safeOrigin.lat + Math.max(step * 2, range * 0.15) * degLatPerMile;
    // Hard teleport fence (rejects cross-state/cross-continent jumps unconditionally!)
    const hardFenceMiles = Math.max(range * 1.45 + 15, step * 6 + 20);

    return {
      origin: safeOrigin,
      rangeMiles: range,
      stepMiles: step,
      eastBoundLng,
      westTurnLng,
      westHardLng,
      southBoundLat,
      northHardLat,
      hardFenceMiles
    };
  }

  /**
   * Evaluates whether current coordinates hit the real geographic Exploration Range boundary.
   */
  function checkGeoBoundary(coords, bounds, dirX) {
    if (!coords || !bounds) {
      return { hitRowBoundary: false, hitSouthComplete: false, outOfHardFence: false, distFromOriginMiles: 0 };
    }
    const distFromOriginMiles = haversineMiles(bounds.origin, coords);
    const outOfHardFence = distFromOriginMiles > bounds.hardFenceMiles ||
      coords.lng > bounds.eastBoundLng + (bounds.hardFenceMiles / MILES_PER_DEG_LNG_EQ) ||
      coords.lat > bounds.northHardLat + 1.0;

    // Small tolerance (15% of a step) so floating-point precision doesn't force an extra step
    const cosLat = Math.max(0.15, Math.cos(degToRad(bounds.origin.lat)));
    const tolLng = (bounds.stepMiles * 0.15) / (MILES_PER_DEG_LNG_EQ * cosLat);
    const tolLat = (bounds.stepMiles * 0.15) / MILES_PER_DEG_LAT;

    const hitEastEdge = Number(dirX) >= 0 && coords.lng >= (bounds.eastBoundLng - tolLng);
    const hitWestEdge = Number(dirX) < 0 && coords.lng <= (bounds.westTurnLng + tolLng);
    const hitSouthComplete = coords.lat <= (bounds.southBoundLat + tolLat);

    return {
      hitRowBoundary: hitEastEdge || hitWestEdge,
      hitEastEdge,
      hitWestEdge,
      hitSouthComplete,
      outOfHardFence,
      distFromOriginMiles
    };
  }

  /**
   * Computes exact pixel drag plan for a desired `stepMiles` at current `(lat, zoom)` and canvas size.
   * Never uses a blind hardcoded 420px drag!
   */
  function computeDragPlanForStepMiles({
    stepMiles = 3.5,
    lat = 40.7,
    zoom = 13,
    canvasWidth = 800,
    canvasHeight = 600,
    isSouth = false,
    dirX = 1
  } = {}) {
    const step = clampNumber(stepMiles, MIN_STEP_MILES, MAX_STEP_MILES, 3.5);
    const w = Math.max(240, Number(canvasWidth) || 800);
    const h = Math.max(200, Number(canvasHeight) || 600);
    const mpp = milesPerPixel(lat, zoom);
    const rawNeededPx = step / mpp;

    const maxSinglePx = isSouth
      ? Math.max(120, Math.min(Math.round(h * 0.55), 360))
      : Math.max(140, Math.min(Math.round(w * 0.58), 460));

    // If map is zoomed out so far that stepMiles < 28px, recommend zooming in first!
    const zoomTooFarOut = rawNeededPx < 28;
    const recommendedZoom = idealZoomForStepMiles(step, lat, w);

    // Direction sign: to pan map EAST (reveal area to the right), drag pointer LEFT (negative dx);
    // to pan SOUTH (reveal area below), drag pointer UP (negative dy).
    const signX = isSouth ? 0 : (Number(dirX) >= 0 ? -1 : 1);
    const signY = isSouth ? -1 : 0;

    if (rawNeededPx <= maxSinglePx) {
      const px = Math.max(16, Math.round(rawNeededPx));
      return {
        stepMiles: step,
        milesPerPixel: mpp,
        neededPx: rawNeededPx,
        maxSinglePx,
        zoomTooFarOut,
        recommendedZoom,
        subDragCount: 1,
        subDragPx: px,
        dx: signX * px,
        dy: signY * px
      };
    }

    // Large step at high zoom: split into bounded sub-drags (closed-loop caller stops as soon as actual Haversine >= 88% of stepMiles)
    const count = Math.max(2, Math.min(MAX_SUB_DRAGS, Math.ceil(rawNeededPx / maxSinglePx)));
    const perDragPx = Math.max(60, Math.min(maxSinglePx, Math.round(rawNeededPx / count)));
    return {
      stepMiles: step,
      milesPerPixel: mpp,
      neededPx: rawNeededPx,
      maxSinglePx,
      zoomTooFarOut: false,
      recommendedZoom,
      subDragCount: count,
      subDragPx: perDragPx,
      dx: signX * perDragPx,
      dy: signY * perDragPx
    };
  }

  /**
   * Detects camera teleports (e.g., jumping to proxy country / another continent) and auto-zoom-out drift.
   */
  function detectCameraAnomaly({
    beforeCoords = null,
    afterCoords = null,
    bounds = null,
    targetZoom = null,
    expectedMoveMiles = 0
  } = {}) {
    if (!afterCoords) {
      return { isTeleport: false, isZoomDrift: false, jumpMiles: 0, distFromOriginMiles: 0, zoomDrop: 0, reason: null };
    }
    const jumpMiles = beforeCoords ? haversineMiles(beforeCoords, afterCoords) : 0;
    const distFromOriginMiles = (bounds && bounds.origin) ? haversineMiles(bounds.origin, afterCoords) : 0;
    const refZoom = Number.isFinite(Number(targetZoom))
      ? Number(targetZoom)
      : (beforeCoords && Number.isFinite(Number(beforeCoords.zoom)) ? Number(beforeCoords.zoom) : null);
    const zoomDrop = (refZoom !== null && Number.isFinite(Number(afterCoords.zoom)))
      ? (refZoom - Number(afterCoords.zoom))
      : 0;

    // Teleport threshold: sudden jump > max(expected * 3.5 + 15, 25) miles OR outside hard geographic fence
    const maxAllowedJump = Math.max(Math.max(0, Number(expectedMoveMiles) || 0) * 3.5 + 15, 25);
    const exceededJump = beforeCoords !== null && jumpMiles > maxAllowedJump;
    const exceededFence = Boolean(bounds && distFromOriginMiles > bounds.hardFenceMiles);
    const isTeleport = exceededJump || exceededFence;
    const isZoomDrift = zoomDrop >= 1.5;

    let reason = null;
    if (exceededFence) reason = 'TELEPORT_OUTSIDE_RANGE_FENCE';
    else if (exceededJump) reason = 'TELEPORT_SUDDEN_CAMERA_JUMP';
    else if (isZoomDrift) reason = 'AUTO_ZOOM_OUT_DRIFT';

    return {
      isTeleport,
      isZoomDrift,
      exceededJump,
      exceededFence,
      jumpMiles,
      distFromOriginMiles,
      zoomDrop,
      maxAllowedJump,
      reason
    };
  }

  /**
   * Unified Scanning Speed (Delay) timing schedule shared by GMaps & BingMaps.
   * Ensures 0.1x (very slow) .. 1.0x (normal) .. 3.0x (fast) scales EVERY phase consistently.
   */
  function computeSpeedTimings(rawSpeedMult) {
    const speedMult = clampNumber(rawSpeedMult, MIN_SPEED_MULT, MAX_SPEED_MULT, 0.3);
    return {
      speedMult,
      // Delay after harvesting a populated sector: 0.1x=25s, 0.3x=13.3s, 1.0x=4.0s, 2.0x=2.0s, 3.0x=1.33s
      sectorDelayMs: Math.round(Math.max(800, Math.min(25000, 4000 / speedMult))),
      // Delay after confirming an empty sector: 0.1x=7.0s, 0.3x=4.0s, 1.0x=1.2s, 2.0x=0.6s, 3.0x=0.45s
      emptyDelayMs: Math.round(Math.max(450, Math.min(7000, 1200 / speedMult))),
      // Delay between consecutive obstacle-escape moves: 0.1x=2.5s, 0.3x=1.5s, 1.0x=0.55s, 3.0x=0.25s
      escapeStepDelayMs: Math.round(Math.max(250, Math.min(2500, 550 / speedMult))),
      // Delay after SOUTH step during obstacle escape
      escapeSouthDelayMs: Math.round(Math.max(350, Math.min(3000, 750 / speedMult))),
      // Settle delay after map drag before triggering area search: 0.1x=4.0s, 0.3x=3.0s, 1.0x=0.9s, 3.0x=0.45s
      postMoveSettleMs: Math.round(Math.max(450, Math.min(4000, 900 / speedMult))),
      // BingMaps move settle delay (replaces broken 2000ms hard floor so 1.0x..3.0x actually speeds up!)
      bingMoveWaitMs: Math.round(Math.max(600, Math.min(12000, 1800 / speedMult)))
    };
  }

  /**
   * Attempts to restore map zoom in-place by clicking the visible Zoom-In button (no page reload!).
   */
  async function restoreMapZoomInPlace(doc, win, targetZoom, platform, sleepFn, isActiveFn) {
    if (!doc || typeof doc.querySelector !== 'function') return false;
    const sleep = typeof sleepFn === 'function' ? sleepFn : (ms) => new Promise((r) => setTimeout(r, ms));
    const isActive = typeof isActiveFn === 'function' ? isActiveFn : () => true;
    const selectors = platform === 'bing'
      ? ['button[aria-label*="Zoom in" i]', 'button[title*="Zoom in" i]', 'button[aria-label*="확대"]', '.zoomIn', '[data-tag="zoomIn"]']
      : ['#widget-zoom-in', 'button[aria-label*="Zoom in" i]', 'button[aria-label*="확대"]', 'button[jsaction*="zoom.in" i]'];

    const findZoomInBtn = () => {
      for (let i = 0; i < selectors.length; i++) {
        try {
          const el = doc.querySelector(selectors[i]);
          if (el && !el.disabled && (el.offsetParent !== null || (el.getBoundingClientRect && el.getBoundingClientRect().width > 0))) {
            return el;
          }
        } catch (_) {}
      }
      return null;
    };

    let adjusted = false;
    for (let attempt = 0; attempt < 5 && isActive(); attempt++) {
      const cur = parseGeoCoordsFromUrl(win && win.location ? win.location.href : '');
      if (!cur || cur.zoom >= (targetZoom - 0.6)) break;
      const btn = findZoomInBtn();
      if (!btn) break;
      try { btn.click(); adjusted = true; } catch (_) { break; }
      await sleep(420);
    }
    return adjusted;
  }

  /**
   * Builds a safe recovery URL anchored at the last valid coordinates (used ONLY if history.back()
   * fails to undo a continent/city teleport).
   */
  function buildRecoveryUrl(platform, coords, query) {
    if (!coords || !Number.isFinite(Number(coords.lat)) || !Number.isFinite(Number(coords.lng))) return '';
    const lat = Number(coords.lat).toFixed(6);
    const lng = Number(coords.lng).toFixed(6);
    const z = clampNumber(coords.zoom, 9, 17, 13);
    const q = String(query || '').trim();
    if (platform === 'bing') {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      params.set('cp', `${lat}~${lng}`);
      params.set('lvl', String(Math.round(z)));
      return `https://www.bing.com/maps?${params.toString()}`;
    }
    if (q) {
      return `https://www.google.com/maps/search/${encodeURIComponent(q)}/@${lat},${lng},${z.toFixed(1)}z`;
    }
    return `https://www.google.com/maps/@${lat},${lng},${z.toFixed(1)}z`;
  }

  return {
    EARTH_RADIUS_MILES,
    METERS_PER_MILE,
    MIN_STEP_MILES,
    MAX_STEP_MILES,
    MIN_RANGE_MILES,
    MAX_RANGE_MILES,
    MIN_SPEED_MULT,
    MAX_SPEED_MULT,
    MAX_SUB_DRAGS,
    clampNumber,
    haversineMiles,
    milesPerPixel,
    altitudeMetersToZoom,
    idealZoomForStepMiles,
    parseGeoCoordsFromUrl,
    createGeoBounds,
    checkGeoBoundary,
    computeDragPlanForStepMiles,
    detectCameraAnomaly,
    computeSpeedTimings,
    restoreMapZoomInPlace,
    buildRecoveryUrl
  };
}));
