/**
 * Round 124 — TEST DIAGNOSTICS CENTER (client recorder + live monitor)
 * Served ONLY by guarded route /test-diagnostics.js on isolated Preview/local test builds (404 elsewhere).
 * Records stable control IDs, route templates, status codes, timings, decode/render outcomes — never values.
 * Durable IndexedDB queue + authenticated batched sync (offline-safe, dedup by seq, retry with backoff).
 */
(function () {
  'use strict';
  if (window.__VSHOW_TEST_DIAG__ && window.__VSHOW_TEST_DIAG__.__loaded) return;

  var SCHEMA = 'vshow.testdiag.v1';
  var LS_ENROLL = 'vshow_testdiag_enroll';
  var LS_SESSION = 'vshow_testdiag_session';
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (!origFetch) return;

  var SENSITIVE_KEY_RE = /(pass(word|wd|phrase)|^pwd|token|secret|otp|^code$|(verification|confirm|login|sms|mfa|auth|pin)code|cookie|authori[sz]ation|bearer|session(token|id)|^session$|email|mail|phone|^tel$|(^|_)ip$|ipaddr|location|^lat(itude)?$|^lon(gitude)?$|card(number|no)|payment|ssn|credential|apikey|api_key|signature|^sig$|(api|private|secret|access)key|inputvalue|formvalue|rawvalue|keystroke|rawimage|base64)/i;
  var REDACT = [
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]'],
    [/Bearer\s+[A-Za-z0-9._~+\/=-]{6,}/gi, 'Bearer [REDACTED]'],
    [/cust-sess-[A-Za-z0-9]{8,}/g, '[REDACTED_SESSION]'],
    [/Vsh-[A-Za-z0-9-]{4,}!?\d*/g, '[REDACTED_PASSWORD]'],
    [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[REDACTED_JWT]'],
    [/\b[A-Fa-f0-9]{32,}\b/g, '[REDACTED_HEX]'],
    [/\b[A-Za-z0-9+\/]{40,}={0,2}\b/g, '[REDACTED_B64]'],
    [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[REDACTED_IP]'],
    [/\b\d{6}\b/g, '[REDACTED_6DIGIT]'],
    [/(https?:\/\/[^\s?#"']+)\?[^\s"']*/gi, '$1?[REDACTED_QUERY]'],
    [/([?&](token|code|key|secret|sig|auth|pollSecret|customerToken)=)[^&\s"']+/gi, '$1[REDACTED]'],
    [/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/=]{16,}/gi, '[REDACTED_DATA_URL]']
  ];
  function redact(s, max) {
    var out = String(s == null ? '' : s);
    for (var i = 0; i < REDACT.length; i++) out = out.replace(REDACT[i][0], REDACT[i][1]);
    max = max || 160;
    return out.length > max ? out.slice(0, max) + '…' : out;
  }
  function cleanMeta(meta, depth) {
    depth = depth || 0;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || depth > 2) return undefined;
    var out = {}, n = 0;
    Object.keys(meta).forEach(function (k) {
      if (n >= 40 || !/^[A-Za-z0-9_.-]{1,48}$/.test(k) || SENSITIVE_KEY_RE.test(k)) return;
      var v = meta[k];
      if (typeof v === 'number') { if (isFinite(v)) { out[k] = Math.round(v * 1000) / 1000; n++; } }
      else if (typeof v === 'boolean') { out[k] = v; n++; }
      else if (typeof v === 'string') { out[k] = redact(v, 120); n++; }
      else if (v === null) { out[k] = null; n++; }
      else if (v && typeof v === 'object' && !Array.isArray(v)) { var sub = cleanMeta(v, depth + 1); if (sub && Object.keys(sub).length) { out[k] = sub; n++; } }
    });
    return out;
  }
  function normRoute(p) {
    return String(p || '').split('?')[0]
      .replace(/\/prj-[A-Za-z0-9-]+/g, '/:projectId')
      .replace(/\/(tour|job|sess|cand|ver|bver|vp)-[A-Za-z0-9-]+/g, '/:$1Id')
      .replace(/\/uploads\/.+$/, '/uploads/:asset')
      .replace(/\/[A-Fa-f0-9]{16,}/g, '/:hex').replace(/\/\d{3,}/g, '/:n').slice(0, 96);
  }
  function rnd(n) { var a = new Uint8Array(n); (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach(function (_, i) { a[i] = Math.floor(Math.random() * 256); }); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function pad(n) { return ('0' + n).slice(-2); }

  // ── state ──────────────────────────────────────────────────────────────────────────────────────
  var S = {
    recording: false, sessionId: null, sessionToken: null, enrollToken: null,
    traceId: 'trc_' + rnd(4), flowOpen: false, flowStartedAt: 0, seq: 0, mono0: performance.now(),
    ring: [], pendingMem: [], sync: 'IDLE', synced: 0, queued: 0, backoff: 0, flushing: false, flushTimer: null,
    lastCritical: null, failedStep: null, ui: null, panelOpen: false, dedup: {}, consoleErrCount: 0, consoleErrWindow: 0
  };
  var DB = null;

  // ── IndexedDB durable queue (falls back to memory) ───────────────────────────────────────────────
  function idbOpen() {
    return new Promise(function (resolve) {
      try {
        var req = indexedDB.open('vshow_test_diag', 1);
        req.onupgradeneeded = function () { req.result.createObjectStore('events', { keyPath: 'key' }); };
        req.onsuccess = function () { DB = req.result; resolve(true); };
        req.onerror = function () { resolve(false); };
      } catch (e) { resolve(false); }
    });
  }
  function idbPut(ev) {
    if (!DB) { S.pendingMem.push(ev); return Promise.resolve(); }
    return new Promise(function (resolve) {
      try { var tx = DB.transaction('events', 'readwrite'); tx.objectStore('events').put({ key: S.sessionId + ':' + ev.seq, sid: S.sessionId, ev: ev }); tx.oncomplete = resolve; tx.onerror = resolve; }
      catch (e) { S.pendingMem.push(ev); resolve(); }
    });
  }
  function idbTake(limit) {
    if (!DB) return Promise.resolve(S.pendingMem.slice(0, limit));
    return new Promise(function (resolve) {
      var out = [];
      try {
        var tx = DB.transaction('events', 'readonly'); var st = tx.objectStore('events');
        var cur = st.openCursor();
        cur.onsuccess = function () {
          var c = cur.result;
          if (c && out.length < limit) { if (c.value.sid === S.sessionId) out.push(c.value.ev); c.continue(); } else resolve(out);
        };
        cur.onerror = function () { resolve(out); };
      } catch (e) { resolve(out); }
    });
  }
  function idbDelete(seqs) {
    if (!DB) { S.pendingMem = S.pendingMem.filter(function (e) { return seqs.indexOf(e.seq) < 0; }); return Promise.resolve(); }
    return new Promise(function (resolve) {
      try { var tx = DB.transaction('events', 'readwrite'); var st = tx.objectStore('events'); seqs.forEach(function (q) { st.delete(S.sessionId + ':' + q); }); tx.oncomplete = resolve; tx.onerror = resolve; }
      catch (e) { resolve(); }
    });
  }
  function idbCount() {
    if (!DB) return Promise.resolve(S.pendingMem.length);
    return new Promise(function (resolve) {
      try { var tx = DB.transaction('events', 'readonly'); var n = 0; var cur = tx.objectStore('events').openCursor(); cur.onsuccess = function () { var c = cur.result; if (c) { if (c.value.sid === S.sessionId) n++; c.continue(); } else resolve(n); }; cur.onerror = function () { resolve(n); }; }
      catch (e) { resolve(0); }
    });
  }
  function idbClearSession() {
    if (!DB) { S.pendingMem = []; return Promise.resolve(); }
    return new Promise(function (resolve) {
      try {
        var tx = DB.transaction('events', 'readwrite'); var st = tx.objectStore('events'); var cur = st.openCursor();
        cur.onsuccess = function () { var c = cur.result; if (c) { if (c.value.sid === S.sessionId) c.delete(); c.continue(); } };
        tx.oncomplete = resolve; tx.onerror = resolve;
      } catch (e) { resolve(); }
    });
  }

  // ── recording ───────────────────────────────────────────────────────────────────────────────────
  function newTrace(reason) { S.traceId = 'trc_' + rnd(4); S.flowStartedAt = Date.now(); if (S.recording) record('SESSION', 'TRACE_STARTED', { meta: { reason: reason || 'MANUAL' } }); updateUi(); return S.traceId; }

  function record(category, name, opts) {
    opts = opts || {};
    if (!S.recording && category !== 'SESSION') return null;
    if (name === 'OTP_DISPATCH_START') { S.traceId = 'trc_' + rnd(4); S.flowOpen = true; S.flowStartedAt = Date.now(); }
    else if (name === 'UPLOAD_START' && (!S.flowOpen || Date.now() - S.flowStartedAt > 120000)) { S.traceId = 'trc_' + rnd(4); S.flowOpen = true; S.flowStartedAt = Date.now(); }
    var ev = {
      schema: SCHEMA, seq: ++S.seq, tUtc: new Date().toISOString(), tMonoMs: Math.round(performance.now() - S.mono0),
      traceId: S.traceId, category: category, name: String(name || '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 64),
      severity: opts.severity || 'INFO', result: opts.result || 'INFO',
      durationMs: typeof opts.durationMs === 'number' ? Math.round(opts.durationMs) : null,
      projectId: opts.projectId || null, assetVersionId: opts.assetVersionId || null, source: 'CLIENT'
    };
    if (opts.http) ev.http = { method: opts.http.method, routeTemplate: normRoute(opts.http.routeTemplate), status: opts.http.status, latencyMs: opts.http.latencyMs, requestId: opts.http.requestId || null };
    var m = cleanMeta(opts.meta); if (m) ev.meta = m;
    // client-side projectId/assetVersionId never leave in raw form for UI; server pseudonymizes. Keep raw only in the in-flight payload.
    var uiEv = Object.assign({}, ev, { projectId: ev.projectId ? 'p_' + ev.projectId.slice(-4) : null, assetVersionId: undefined });
    S.ring.push(uiEv); if (S.ring.length > 300) S.ring.shift();
    if (ev.severity === 'CRITICAL' || ev.severity === 'ERROR') { S.lastCritical = uiEv; if (!S.failedStep) S.failedStep = uiEv; }
    if (ev.name === 'FIRST_FRAME' || ev.name === 'FALLBACK_ACTIVATED' || ev.name === 'ALL_ASSET_CANDIDATES_FAILED') S.flowOpen = false;
    if (S.sessionId) {
      var persistEv = Object.assign({}, ev);
      idbPut(persistEv).then(function () { S.queued++; scheduleFlush(); });
      try { sessionStorage.setItem(LS_SESSION, JSON.stringify({ id: S.sessionId, token: S.sessionToken, seq: S.seq, recording: S.recording, trace: S.traceId })); } catch (e) {}
    }
    updateUi();
    return ev;
  }

  // ── sync ────────────────────────────────────────────────────────────────────────────────────────
  function scheduleFlush(delay) {
    if (S.flushTimer) return;
    S.flushTimer = setTimeout(function () { S.flushTimer = null; flush(); }, typeof delay === 'number' ? delay : 700);
  }
  function flush() {
    if (!S.sessionId || S.flushing) return Promise.resolve();
    if (!navigator.onLine) { S.sync = 'OFFLINE'; updateUi(); return Promise.resolve(); }
    S.flushing = true;
    return idbTake(50).then(function (batch) {
      if (!batch.length) { S.sync = 'SYNCED'; S.flushing = false; updateUi(); return; }
      return origFetch('/api/test-diag/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-diag-token': S.sessionToken },
        body: JSON.stringify({ testSessionId: S.sessionId, events: batch })
      }).then(function (res) {
        if (!res.ok) throw new Error('HTTP_' + res.status);
        return res.json();
      }).then(function (ack) {
        var seqs = (ack && ack.ackSeqs) || batch.map(function (e) { return e.seq; });
        return idbDelete(seqs).then(function () { S.synced += seqs.length; S.backoff = 0; S.sync = 'SYNCED'; return idbCount(); }).then(function (n) { S.queued = n; if (n > 0) scheduleFlush(50); });
      }).catch(function () {
        S.backoff = Math.min(30000, (S.backoff || 500) * 2); S.sync = navigator.onLine ? 'RETRYING' : 'OFFLINE';
        return idbCount().then(function (n) { S.queued = n; scheduleFlush(S.backoff); });
      }).then(function () { S.flushing = false; updateUi(); });
    }).catch(function () { S.flushing = false; });
  }

  // ── session control ─────────────────────────────────────────────────────────────────────────────
  function detectPlatform() {
    var ua = navigator.userAgent || '';
    var os = /Android/i.test(ua) ? 'Android' : (/iPhone|iPad|iPod/i.test(ua) ? 'iOS' : (/Windows/i.test(ua) ? 'Windows' : (/Mac OS X/i.test(ua) ? 'macOS' : (/Linux/i.test(ua) ? 'Linux' : 'Other'))));
    var browser = /Edg\//.test(ua) ? 'Edge' : (/Chrome\//.test(ua) ? 'Chrome' : (/Safari\//.test(ua) ? 'Safari' : (/Firefox\//.test(ua) ? 'Firefox' : 'Other')));
    var mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (window.matchMedia && matchMedia('(pointer:coarse)').matches && window.innerWidth < 900);
    var emulated = Boolean(navigator.webdriver) || /HeadlessChrome/i.test(ua);
    return { kind: mobile ? 'MOBILE_WEB' : 'DESKTOP_WEB', os: os, browser: browser, emulated: emulated };
  }
  function webglInfo() {
    try {
      var c = document.createElement('canvas'); var gl = c.getContext('webgl2') || c.getContext('webgl');
      if (!gl) return { supported: false };
      return { supported: true, version: gl instanceof WebGL2RenderingContext ? 2 : 1, maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
    } catch (e) { return { supported: false }; }
  }
  function envSnapshot() {
    var p = detectPlatform(); var gl = webglInfo(); var build = window.__3DZ_BUILD_INFO__ || {};
    record('ENV', 'ENV_SNAPSHOT', { severity: 'INFO', result: 'OK', meta: {
      kind: p.kind, os: p.os, browser: p.browser, emulated: p.emulated,
      viewportW: window.innerWidth, viewportH: window.innerHeight, dpr: window.devicePixelRatio || 1,
      orientation: (screen.orientation && screen.orientation.type) || (window.innerWidth > window.innerHeight ? 'landscape' : 'portrait'),
      touch: 'ontouchstart' in window, deviceMemoryGb: navigator.deviceMemory || null, cpuCores: navigator.hardwareConcurrency || null,
      webglSupported: gl.supported, webglVersion: gl.version || null, maxTextureSize: gl.maxTextureSize || null,
      online: navigator.onLine, buildSha: build.gitCommit || null
    } });
  }

  function authHeaders(extra) { return Object.assign({ 'Content-Type': 'application/json' }, extra || {}); }

  function enrollFromUrl() {
    var p = new URLSearchParams(location.search); var code = p.get('testDiag');
    if (!code) return Promise.resolve(Boolean(sessionStorage.getItem(LS_ENROLL)));
    return origFetch('/api/test-diag/enroll', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ code: code }) })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        try { p.delete('testDiag'); var q = p.toString(); history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash); } catch (e) {}
        if (d && d.enrollToken) { sessionStorage.setItem(LS_ENROLL, d.enrollToken); return true; }
        return false;
      }).catch(function () { return false; });
  }

  function start() {
    if (S.recording) return Promise.resolve(true);
    var enroll = sessionStorage.getItem(LS_ENROLL);
    if (!enroll) return Promise.resolve(false);
    var p = detectPlatform();
    return origFetch('/api/test-diag/session/start', {
      method: 'POST', headers: authHeaders({ 'x-test-diag-enroll': enroll }),
      body: JSON.stringify({ kind: p.kind, os: p.os, browser: p.browser, emulated: p.emulated, viewport: { w: window.innerWidth, h: window.innerHeight } })
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || !d.testSessionId) return false;
      S.sessionId = d.testSessionId; S.sessionToken = d.sessionToken; S.seq = 0; S.synced = 0; S.queued = 0; S.failedStep = null; S.lastCritical = null; S.ring = [];
      S.recording = true; S.mono0 = performance.now();
      record('SESSION', 'RECORDING_STARTED', { severity: 'INFO', result: 'OK', meta: { schema: SCHEMA } });
      envSnapshot();
      startViewerMonitor();
      updateUi(); return true;
    }).catch(function () { return false; });
  }

  function stop() {
    if (!S.recording) return Promise.resolve();
    record('SESSION', 'RECORDING_STOPPED', { severity: 'INFO', result: 'OK', meta: { eventCount: S.seq } });
    S.recording = false;
    try { sessionStorage.setItem(LS_SESSION, JSON.stringify({ id: S.sessionId, token: S.sessionToken, seq: S.seq, recording: false, trace: S.traceId })); } catch (e) {}
    stopViewerMonitor();
    return flush().then(updateUi);
  }

  function deleteAll() {
    var sid = S.sessionId, tok = S.sessionToken;
    S.recording = false; stopViewerMonitor();
    var p = sid ? origFetch('/api/test-diag/session/' + encodeURIComponent(sid), { method: 'DELETE', headers: { 'x-test-diag-token': tok } }).catch(function () {}) : Promise.resolve();
    return p.then(idbClearSession).then(function () {
      S.sessionId = null; S.sessionToken = null; S.ring = []; S.seq = 0; S.failedStep = null; S.lastCritical = null; S.queued = 0; S.synced = 0; S.sync = 'IDLE';
      try { sessionStorage.removeItem(LS_SESSION); } catch (e) {}
      updateUi();
    });
  }

  function resumeIfAny() {
    var raw = null; try { raw = JSON.parse(sessionStorage.getItem(LS_SESSION) || 'null'); } catch (e) {}
    if (!raw || !raw.id || !raw.token) return;
    S.sessionId = raw.id; S.sessionToken = raw.token; S.seq = raw.seq || 0; S.traceId = raw.trace || S.traceId;
    if (raw.recording) { S.recording = true; S.mono0 = performance.now(); record('LIFECYCLE', 'RESUMED_AFTER_RELOAD', { severity: 'INFO', result: 'OK' }); startViewerMonitor(); }
    idbCount().then(function (n) { S.queued = n; if (n) scheduleFlush(100); updateUi(); });
  }

  // ── automatic instrumentation ───────────────────────────────────────────────────────────────────
  function installFetchWrapper() {
    window.fetch = function (input, init) {
      if (!S.recording || !S.sessionId) return origFetch(input, init);
      var urlStr = typeof input === 'string' ? input : (input && input.url) || '';
      var u; try { u = new URL(urlStr, location.href); } catch (e) { return origFetch(input, init); }
      if (u.origin !== location.origin || u.pathname.indexOf('/api/test-diag') === 0 || u.pathname === '/test-diagnostics.js') return origFetch(input, init);
      var isReqObj = (typeof Request !== 'undefined' && input instanceof Request);
      var method = ((init && init.method) || (isReqObj && input.method) || 'GET').toUpperCase();
      var t0 = performance.now(); var route = normRoute(u.pathname);
      var traceAtStart = S.traceId;
      if (!isReqObj) {
        init = Object.assign({}, init || {});
        var h = new Headers(init.headers || {});
        h.set('x-test-diag-session', S.sessionId); h.set('x-test-diag-token', S.sessionToken); h.set('x-test-diag-trace', traceAtStart);
        init.headers = h;
      }
      return origFetch(input, init).then(function (res) {
        var st = res.status;
        record('HTTP', route.indexOf('/uploads/') === 0 ? 'ASSET_HTTP_RESPONSE' : 'HTTP_RESPONSE', {
          severity: st >= 500 ? 'ERROR' : (st >= 400 ? 'WARN' : 'INFO'), result: st >= 400 ? 'FAIL' : 'OK', durationMs: performance.now() - t0,
          http: { method: method, routeTemplate: route, status: st, latencyMs: performance.now() - t0, requestId: res.headers.get('x-request-id') }
        });
        return res;
      }, function (err) {
        record('HTTP', 'HTTP_NETWORK_ERROR', { severity: 'ERROR', result: 'FAIL', durationMs: performance.now() - t0, http: { method: method, routeTemplate: route, status: 0, latencyMs: performance.now() - t0 }, meta: { errName: err && err.name } });
        throw err;
      });
    };
  }

  function stableTargetId(el) {
    if (!el || !el.closest) return null;
    if (el.closest('#vshowTestDiagRoot')) return null;
    var t = el.closest('button,a,[role=button],input,select,[data-testid],[id]');
    if (!t) return { tag: (el.tagName || '').toLowerCase(), id: null };
    var id = t.getAttribute('data-testid') || t.id || null;
    return { tag: (t.tagName || '').toLowerCase(), id: id ? String(id).slice(0, 48) : null, type: t.type || null };
  }
  function installDomListeners() {
    document.addEventListener('click', function (e) {
      if (!S.recording) return; var t = stableTargetId(e.target); if (!t) return;
      record('CONTROL', 'CLICK', { meta: { targetId: t.id, tag: t.tag, inputType: t.type } });
    }, true);
    document.addEventListener('change', function (e) {
      if (!S.recording) return; var el = e.target; if (!el || (el.closest && el.closest('#vshowTestDiagRoot'))) return;
      if (el.tagName === 'INPUT' && el.type === 'file' && el.files && el.files[0]) {
        var f = el.files[0]; var meta = { targetId: el.id || null, fileBytes: f.size, fileMime: f.type || null };
        var url = URL.createObjectURL(f); var im = new Image();
        im.onload = function () { meta.width = im.naturalWidth; meta.height = im.naturalHeight; URL.revokeObjectURL(url); record('UPLOAD', 'FILE_SELECTED', { meta: meta }); };
        im.onerror = function () { URL.revokeObjectURL(url); record('UPLOAD', 'FILE_SELECTED', { severity: 'WARN', meta: meta }); };
        im.src = url;
      } else {
        record('CONTROL', 'CHANGE', { meta: { targetId: el.id || null, tag: (el.tagName || '').toLowerCase(), inputType: el.type || null } }); // value NEVER recorded
      }
    }, true);
    window.addEventListener('online', function () { record('NETWORK', 'ONLINE', { meta: { queued: S.queued } }); scheduleFlush(50); });
    window.addEventListener('offline', function () { record('NETWORK', 'OFFLINE', { severity: 'WARN' }); S.sync = 'OFFLINE'; updateUi(); });
    document.addEventListener('visibilitychange', function () { record('LIFECYCLE', 'VISIBILITY_' + (document.hidden ? 'HIDDEN' : 'VISIBLE')); if (document.hidden) flush(); });
    window.addEventListener('pagehide', function () { record('LIFECYCLE', 'PAGE_HIDE'); });
    window.addEventListener('popstate', function () { record('ROUTE', 'POPSTATE', { meta: { path: normRoute(location.pathname) } }); });
    window.addEventListener('hashchange', function () { record('ROUTE', 'HASHCHANGE'); });
    window.addEventListener('orientationchange', function () { record('VIEWER', 'ORIENTATION_CHANGE', { meta: { w: window.innerWidth, h: window.innerHeight } }); });
    window.addEventListener('error', function (e) {
      if (!S.recording) return;
      var stack = String((e.error && e.error.stack) || '').split('\n').slice(0, 4).map(function (l) { return redact(l.replace(/https?:\/\/[^\s)]+\//g, ''), 90); }).join(' | ');
      record('ERROR', 'UNHANDLED_ERROR', { severity: 'CRITICAL', result: 'FAIL', meta: { message: redact(e.message, 120), line: e.lineno || null, col: e.colno || null, stack: stack } });
    });
    window.addEventListener('unhandledrejection', function (e) {
      if (!S.recording) return;
      var r = e.reason; record('ERROR', 'UNHANDLED_REJECTION', { severity: 'ERROR', result: 'FAIL', meta: { message: redact((r && r.message) || String(r), 120), name: r && r.name } });
    });
    var origErr = console.error;
    console.error = function () {
      try {
        if (S.recording) {
          var now = Date.now(); if (now - S.consoleErrWindow > 60000) { S.consoleErrWindow = now; S.consoleErrCount = 0; }
          if (S.consoleErrCount++ < 20) record('ERROR', 'CONSOLE_ERROR', { severity: 'WARN', result: 'FAIL', meta: { message: redact(Array.prototype.slice.call(arguments).map(function (a) { return (a && a.message) || String(a); }).join(' '), 140) } });
        }
      } catch (e) {}
      return origErr.apply(console, arguments);
    };
  }

  // viewer black/stalled frame monitor
  var viewerTimer = null, loadingSince = 0;
  function startViewerMonitor() {
    if (viewerTimer) return;
    viewerTimer = setInterval(function () {
      if (!S.recording) return;
      var studio = document.getElementById('freeStudioSection');
      if (!studio || getComputedStyle(studio).display === 'none') return;
      var state = window.__BOOTH_VIEWER_READY_STATE__ || null;
      var pid = window.activeProjectId || null;
      if (state === 'LOADING') { if (!loadingSince) loadingSince = Date.now(); if (Date.now() - loadingSince > 20000 && !S.dedup['stall:' + pid]) { S.dedup['stall:' + pid] = 1; record('RENDER', 'BLACK_OR_STALLED_FRAME', { severity: 'CRITICAL', result: 'FAIL', projectId: pid, meta: { reason: 'LOADING_OVER_20S' } }); } }
      else loadingSince = 0;
      if (state === 'READY') {
        var canvas = document.getElementById('three-canvas'); var fb = document.getElementById('booth2dFallbackImg');
        if (canvas && !fb && canvas.width > 0) {
          try {
            var t = document.createElement('canvas'); t.width = 24; t.height = 14; var ctx = t.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(canvas, 0, 0, 24, 14); var d = ctx.getImageData(0, 0, 24, 14).data; var nb = 0;
            for (var i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 18) nb++;
            if (nb === 0 && !S.dedup['black:' + pid]) { S.dedup['black:' + pid] = 1; record('RENDER', 'BLACK_OR_STALLED_FRAME', { severity: 'CRITICAL', result: 'FAIL', projectId: pid, meta: { reason: 'READY_BUT_PITCH_BLACK_CANVAS' } }); }
          } catch (e) {}
        }
      }
    }, 2500);
  }
  function stopViewerMonitor() { if (viewerTimer) clearInterval(viewerTimer); viewerTimer = null; }

  function snapshotViewer(label) {
    var v = window.__FREE_BOOTH_VIEWER_STATE__ || {};
    var rs = window.__RECTILINEAR_VIEWER_STATE__ || {};
    var s3 = v.spatial3d || {};
    var reducedMotion = false;
    try { reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
    var depthEnabled = rs.depthEnabled != null ? Boolean(rs.depthEnabled) : (s3.enabled != null ? Boolean(s3.enabled) : null);
    var depthSource = rs.depthSource || s3.source || null;
    var depthFallbackReason = rs.depthFallbackReason || s3.fallbackReason || (v.renderEngine === '2D_RECTILINEAR_FALLBACK' ? 'WEBGL_FALLBACK' : null);
    if (typeof depthFallbackReason === 'string') depthFallbackReason = redact(depthFallbackReason.replace(/[^A-Za-z0-9_.:-]/g, '_'), 64);
    record('VIEWER', 'VIEWER_SNAPSHOT', { projectId: window.activeProjectId || null, meta: {
      label: label || 'MANUAL', readyState: window.__BOOTH_VIEWER_READY_STATE__ || null, renderEngine: v.renderEngine || null, projectionMode: v.projectionMode || window.__PHOTO_VIEWER_PROJECTION_MODE__ || null,
      decodedWidth: v.decodedWidth || null, decodedHeight: v.decodedHeight || null, firstFrameVerified: Boolean(v.firstFrameVerified),
      canvasNonBlackRatio: v.canvasNonBlackRatio == null ? null : v.canvasNonBlackRatio, maxTextureSize: v.maxTextureSize || null,
      viewerMode: window.VIEWER_MODE || null, navLabel: window.NAV_ACCOUNT_ACTION_LABEL || null,
      depthEnabled: depthEnabled, depthSource: depthSource, depthStrength: rs.depthStrength == null ? null : Number(rs.depthStrength),
      depthScale: s3.depthScale == null ? (rs.depthScale == null ? null : Number(rs.depthScale)) : Number(s3.depthScale),
      cameraZFactor: s3.cameraZFactor == null ? (rs.optimalCameraZFactor == null ? null : Number(rs.optimalCameraZFactor)) : Number(s3.cameraZFactor),
      depthWidth: s3.depthWidth == null ? (rs.depthW || null) : s3.depthWidth, depthHeight: s3.depthHeight == null ? (rs.depthH || null) : s3.depthHeight,
      orbitYawDeg: rs.orbitYawDeg == null ? (s3.orbitYawDeg == null ? null : Number(s3.orbitYawDeg)) : Number(Number(rs.orbitYawDeg).toFixed(2)),
      orbitPitchDeg: rs.orbitPitchDeg == null ? (s3.orbitPitchDeg == null ? null : Number(s3.orbitPitchDeg)) : Number(Number(rs.orbitPitchDeg).toFixed(2)),
      targetYawDeg: rs.targetYawDeg == null ? null : Number(Number(rs.targetYawDeg).toFixed(2)),
      targetPitchDeg: rs.targetPitchDeg == null ? null : Number(Number(rs.targetPitchDeg).toFixed(2)),
      maxParallaxDeg: rs.maxParallaxDeg == null ? null : Number(rs.maxParallaxDeg),
      horizonTiltCorrectedDeg: rs.horizonTiltCorrectedDeg == null ? null : Number(Number(rs.horizonTiltCorrectedDeg).toFixed(3)),
      reducedMotion: reducedMotion, autoSway: rs.autoSway == null ? null : Boolean(rs.autoSway),
      depthFallbackReason: depthFallbackReason, zoom: rs.zoom == null ? null : Number(Number(rs.zoom).toFixed(3)),
      isDragging: Boolean(rs.isDragging)
    } });
  }

  // ── reports / export ────────────────────────────────────────────────────────────────────────────
  function localSummaryText() {
    var errs = S.ring.filter(function (e) { return e.severity === 'ERROR' || e.severity === 'CRITICAL' || (e.http && e.http.status >= 400); });
    var lines = ['TEST DIAGNOSTICS ERROR REPORT (' + SCHEMA + ')', 'testSessionId: ' + (S.sessionId || 'none'), 'traceId: ' + S.traceId, 'events: ' + S.seq + ' | sync: ' + S.sync + ' (queued ' + S.queued + ')',
      'build: ' + ((window.__3DZ_BUILD_INFO__ && window.__3DZ_BUILD_INFO__.gitCommit) || 'n/a'), 'failedStep: ' + (S.failedStep ? S.failedStep.category + '/' + S.failedStep.name + ' #' + S.failedStep.seq : 'none')];
    errs.slice(-15).forEach(function (e) { lines.push('  #' + e.seq + ' ' + e.category + '/' + e.name + ' [' + e.severity + ']' + (e.http ? ' ' + e.http.method + ' ' + e.http.routeTemplate + ' -> ' + e.http.status + ' req=' + (e.http.requestId || 'n/a') : '')); });
    return lines.join('\n');
  }
  function copyText(txt) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(txt).then(function () { return true; }, function () { return fallbackCopy(txt); });
    return Promise.resolve(fallbackCopy(txt));
  }
  function fallbackCopy(txt) { try { var ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy'); ta.remove(); return ok; } catch (e) { return false; } }
  function exportJson() {
    if (!S.sessionId) return Promise.resolve(null);
    return flush().then(function () {
      return origFetch('/api/test-diag/session/' + encodeURIComponent(S.sessionId) + '/export', { headers: { 'x-test-diag-token': S.sessionToken } });
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      var payload = data || { schema: SCHEMA, offlineLocalOnly: true, events: S.ring };
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'test-diagnostics-' + S.sessionId + '.json'; document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
      record('REPORT', 'EXPORT_JSON', { meta: { serverSanitized: Boolean(data), eventCount: (payload.events || []).length } });
      return payload;
    });
  }
  function reportPreview() {
    if (!S.sessionId) return Promise.resolve(null);
    return flush().then(function () {
      return origFetch('/api/test-diag/session/' + encodeURIComponent(S.sessionId) + '/report', { method: 'POST', headers: authHeaders({ 'x-test-diag-token': S.sessionToken }), body: JSON.stringify({ confirm: false }) });
    }).then(function (r) { return r.ok ? r.json() : null; });
  }
  function reportConfirm() {
    return origFetch('/api/test-diag/session/' + encodeURIComponent(S.sessionId) + '/report', { method: 'POST', headers: authHeaders({ 'x-test-diag-token': S.sessionToken }), body: JSON.stringify({ confirm: true }) }).then(function (r) { return r.ok ? r.json() : null; });
  }

  // ── UI ──────────────────────────────────────────────────────────────────────────────────────────
  function el(tag, css, html) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (html != null) e.innerHTML = html; return e; }
  function buildUi() {
    var bootPill = document.getElementById('vshowTestDiagBootPill');
    if (bootPill && bootPill.parentNode) bootPill.parentNode.removeChild(bootPill);
    if (document.getElementById('vshowTestDiagRoot')) return;
    var root = el('div', 'position:fixed; left:10px; bottom:10px; z-index:2147483000; font-family:ui-monospace,Menlo,Consolas,monospace; font-size:11px; color:#e2e8f0;');
    root.id = 'vshowTestDiagRoot'; root.setAttribute('data-testid', 'test-diag-root');
    var pill = el('button', 'display:flex; align-items:center; gap:6px; background:rgba(8,13,24,0.94); border:1px solid #38bdf8; color:#e2e8f0; padding:5px 10px; border-radius:999px; cursor:pointer; font:inherit;');
    pill.id = 'vshowTestDiagPill'; pill.type = 'button';
    var panel = el('div', 'display:none; width:min(440px,94vw); max-height:68vh; overflow:auto; margin-bottom:6px; background:rgba(8,13,24,0.97); border:1px solid #38bdf8; border-radius:10px; padding:10px; box-shadow:0 10px 30px rgba(0,0,0,.7);');
    panel.id = 'vshowTestDiagPanel';
    root.appendChild(panel); root.appendChild(pill); document.body.appendChild(root);
    pill.onclick = function () { S.panelOpen = !S.panelOpen; panel.style.display = S.panelOpen ? 'block' : 'none'; updateUi(); };
    S.ui = { root: root, pill: pill, panel: panel, filter: { sev: 'ALL', q: '' } };
    renderPanelSkeleton();
  }
  function btn(id, label, color) { return '<button type="button" id="' + id + '" style="padding:5px 8px; margin:2px; border-radius:6px; border:1px solid ' + (color || '#38bdf8') + '; background:rgba(255,255,255,.06); color:#e2e8f0; cursor:pointer; font:inherit;">' + label + '</button>'; }
  function renderPanelSkeleton() {
    var p = S.ui.panel;
    p.innerHTML = '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;"><b style="color:#38bdf8;">TEST DIAGNOSTICS CENTER</b><span style="color:#94a3b8;">TEST BUILD ONLY</span></div>' +
      '<div id="tdStatus" style="line-height:1.5; margin-bottom:6px;"></div>' +
      '<div id="tdFailed" style="margin-bottom:6px;"></div>' +
      '<div>' + btn('tdStart', '▶ Start Test Recording', '#22c55e') + btn('tdStop', '■ Stop', '#f59e0b') + btn('tdTrace', 'New Trace') + btn('tdSnap', 'Viewer State') + '</div>' +
      '<div>' + btn('tdExport', 'Export JSON') + btn('tdCopy', 'Copy Error Report') + btn('tdReport', 'Report to ChatGPT / Issue #4') + btn('tdDelete', 'Delete Logs & End Test', '#ef4444') + '</div>' +
      '<div style="margin:6px 0; display:flex; gap:6px;"><select id="tdSev" style="background:#0b1526;color:#e2e8f0;border:1px solid #334155;border-radius:4px;font:inherit;"><option>ALL</option><option>WARN+</option><option>ERROR+</option></select><input id="tdQ" placeholder="search events" style="flex:1;background:#0b1526;color:#e2e8f0;border:1px solid #334155;border-radius:4px;font:inherit;padding:2px 6px;"></div>' +
      '<div id="tdList" style="max-height:200px; overflow:auto; border-top:1px solid #1e293b; padding-top:4px;"></div>' +
      '<div id="tdReportBox" style="display:none; margin-top:8px; border-top:1px solid #1e293b; padding-top:6px;"></div>';
    var $ = function (id) { return p.querySelector('#' + id); };
    $('tdStart').onclick = function () { start().then(function (ok) { if (!ok) alert('Could not start test recording (enrollment missing/expired).'); }); };
    $('tdStop').onclick = function () { stop(); };
    $('tdTrace').onclick = function () { newTrace('MANUAL'); };
    $('tdSnap').onclick = function () { snapshotViewer('MANUAL'); };
    $('tdExport').onclick = function () { exportJson(); };
    $('tdCopy').onclick = function () { copyText(localSummaryText()).then(function (ok) { record('REPORT', 'COPY_ERROR_REPORT', { meta: { ok: ok } }); $('tdCopy').textContent = ok ? 'Copied ✔' : 'Copy failed'; setTimeout(function () { $('tdCopy').textContent = 'Copy Error Report'; }, 1400); }); };
    $('tdDelete').onclick = function () { if (confirm('Delete ALL local and server test logs for this session and end the test?')) deleteAll(); };
    $('tdSev').onchange = function () { S.ui.filter.sev = this.value; renderList(); };
    $('tdQ').oninput = function () { S.ui.filter.q = this.value.toLowerCase(); renderList(); };
    $('tdReport').onclick = function () {
      reportPreview().then(function (prev) {
        var box = $('tdReportBox'); if (!prev) { box.style.display = 'block'; box.textContent = 'Report preview unavailable (session not synced).'; return; }
        box.style.display = 'block';
        box.innerHTML = '<div style="color:#fbbf24; margin-bottom:4px;">Sanitized summary preview — only this text is shared (no raw logs/screenshots):</div><pre id="tdPrev" style="white-space:pre-wrap; max-height:140px; overflow:auto; background:#0b1526; padding:6px; border-radius:6px;"></pre>' +
          '<div>' + (prev.canAutoPost ? btn('tdSend', 'Confirm & Post to Issue #4', '#22c55e') : '') + btn('tdCopyPrev', 'Copy summary') + '<a href="' + prev.issueUrl + '" target="_blank" rel="noopener" style="color:#38bdf8; margin-left:6px;">Open Issue #4</a>' + btn('tdCancel', 'Cancel', '#94a3b8') + '</div><div id="tdSendRes" style="margin-top:4px;color:#94a3b8;"></div>';
        box.querySelector('#tdPrev').textContent = prev.body.replace(/```/g, '');
        box.querySelector('#tdCancel').onclick = function () { box.style.display = 'none'; };
        box.querySelector('#tdCopyPrev').onclick = function () { copyText(prev.body).then(function (ok) { record('REPORT', 'REPORT_COPIED', { meta: { ok: ok } }); box.querySelector('#tdSendRes').textContent = ok ? 'Summary copied — paste into Issue #4.' : 'Copy failed.'; }); };
        var send = box.querySelector('#tdSend');
        if (send) send.onclick = function () { reportConfirm().then(function (r) { record('REPORT', 'REPORT_POSTED', { result: r && r.ok ? 'OK' : 'FAIL', meta: { mode: r && r.mode } }); box.querySelector('#tdSendRes').textContent = r ? ('Result: ' + r.mode + (r.githubStatus ? ' (' + r.githubStatus + ')' : '')) : 'Failed'; }); };
      });
    };
  }
  function renderList() {
    if (!S.ui || !S.panelOpen) return;
    var list = S.ui.panel.querySelector('#tdList'); if (!list) return;
    var f = S.ui.filter; var rows = S.ring.slice(-120).filter(function (e) {
      if (f.sev === 'WARN+' && !(e.severity === 'WARN' || e.severity === 'ERROR' || e.severity === 'CRITICAL')) return false;
      if (f.sev === 'ERROR+' && !(e.severity === 'ERROR' || e.severity === 'CRITICAL')) return false;
      if (f.q && (e.category + ' ' + e.name + ' ' + JSON.stringify(e.meta || {}) + (e.http ? e.http.routeTemplate : '')).toLowerCase().indexOf(f.q) < 0) return false; return true;
    }).reverse();
    var color = { DEBUG: '#64748b', INFO: '#94a3b8', WARN: '#fbbf24', ERROR: '#f87171', CRITICAL: '#ef4444' };
    list.innerHTML = rows.map(function (e) {
      var d = new Date(e.tUtc); var t = pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
      var http = e.http ? ' ' + e.http.method + ' ' + e.http.routeTemplate + ' → ' + e.http.status : '';
      return '<div style="color:' + (color[e.severity] || '#94a3b8') + '; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">#' + e.seq + ' ' + t + ' ' + e.category + '/' + e.name + http + '</div>';
    }).join('');
  }
  function updateUi() {
    if (!S.ui) return;
    var rec = S.recording;
    S.ui.pill.innerHTML = '<span style="width:8px;height:8px;border-radius:50%;background:' + (rec ? '#ef4444' : '#64748b') + ';display:inline-block;' + (rec ? 'box-shadow:0 0 8px #ef4444;' : '') + '"></span> ' +
      (rec ? 'REC' : 'TEST DIAG') + ' · ' + S.seq + ' ev · ' + S.sync + (S.queued ? ' (' + S.queued + ' queued)' : '');
    if (!S.panelOpen) return;
    var st = S.ui.panel.querySelector('#tdStatus');
    if (st) st.innerHTML = 'status: <b style="color:' + (rec ? '#ef4444' : '#94a3b8') + '">' + (rec ? '● RECORDING' : 'idle') + '</b><br>session: <span id="tdSid">' + (S.sessionId || '—') + '</span><br>trace: ' + S.traceId + '<br>events: ' + S.seq + ' | synced: ' + S.synced + ' | queued: ' + S.queued + ' | sync: ' + S.sync +
      '<br>last critical: ' + (S.lastCritical ? S.lastCritical.category + '/' + S.lastCritical.name + ' #' + S.lastCritical.seq : 'none');
    var fs = S.ui.panel.querySelector('#tdFailed');
    if (fs) fs.innerHTML = S.failedStep ? '<div style="background:rgba(239,68,68,.14); border:1px solid #ef4444; border-radius:6px; padding:4px 6px;">⚠ FAILED STEP: <b>' + S.failedStep.category + ' / ' + S.failedStep.name + '</b> (#' + S.failedStep.seq + ')</div>' : '';
    renderList();
  }

  function enrollWithCode(code, autoStart) {
    if (!code) return Promise.resolve(false);
    return origFetch('/api/test-diag/enroll', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ code: String(code) }) })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && d.enrollToken) {
          sessionStorage.setItem(LS_ENROLL, d.enrollToken);
          return autoStart ? start() : Promise.resolve(true);
        }
        return false;
      }).catch(function () { return false; });
  }

  // ── boot ────────────────────────────────────────────────────────────────────────────────────────
  var api = {
    __loaded: true, schema: SCHEMA, record: record, start: start, stop: stop, deleteAll: deleteAll, flush: flush, newTrace: newTrace, snapshotViewer: snapshotViewer,
    enrollWithCode: enrollWithCode, exportJson: exportJson, localSummaryText: localSummaryText, isRecording: function () { return S.recording; },
    state: function () { return { recording: S.recording, sessionId: S.sessionId, traceId: S.traceId, seq: S.seq, sync: S.sync, queued: S.queued, synced: S.synced, failedStep: S.failedStep, lastCritical: S.lastCritical, events: S.ring.slice() }; },
    sanitizeMeta: cleanMeta, redact: redact,
    // test hook: lets the QA harness read the session token without UI (still test-build only)
    _sessionAuth: function () { return { id: S.sessionId, token: S.sessionToken }; }
  };
  window.__VSHOW_TEST_DIAG__ = api;

  installFetchWrapper();
  idbOpen().then(function () {
    var init = function () {
      buildUi(); installDomListeners();
      enrollFromUrl().then(function (enrolled) {
        resumeIfAny();
        if (enrolled && !S.recording && new URLSearchParams(location.search).get('testDiagAutoStart') === '1') start();
        updateUi();
      });
    };
    if (document.body) init(); else document.addEventListener('DOMContentLoaded', init);
  });
})();
