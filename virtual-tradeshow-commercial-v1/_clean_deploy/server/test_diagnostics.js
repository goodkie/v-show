/**
 * Round 124 — TEST DIAGNOSTICS CENTER (server side, PRE-RELEASE TEST BUILDS ONLY)
 *
 * Fail-closed activation: ALL routes answer 404 unless BOTH
 *   1) TEST_DIAGNOSTICS_ENABLED === 'true'
 *   2) TEST_DIAGNOSTICS_ENVIRONMENT is an explicit non-production value ('ISOLATED_PREVIEW' | 'LOCAL_TEST')
 * AND the service/host is not the Production service/host.
 * Customers are never tracked: a tester must hold the out-of-band enrollment code to obtain a signed,
 * expiring session token; every read/write/delete requires that token (or the internal QA secret).
 *
 * Privacy: events are allowlisted + redacted at the client AND again here before persistence/export.
 * No bodies, headers, cookies, authorization, OTP, emails, IPs, form values, URLs/queries or raw images are stored.
 * Storage is bounded (events/session, sessions, batch size) with short retention (default 7 days).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 'vshow.testdiag.v1';
const MAX_EVENTS_PER_SESSION = 5000;
const MAX_SESSIONS = 60;
const MAX_BATCH_EVENTS = 200;
const DEFAULT_RETENTION_DAYS = 7;
const ENROLL_TOKEN_TTL_MS = 24 * 3600 * 1000;
const SESSION_TOKEN_TTL_MS = 24 * 3600 * 1000;
const PRODUCTION_HOST_PATTERNS = [
  /^v-show-commercial-v1-production\.up\.railway\.app$/i,
  /(^|\.)3dz\.site$/i
];

const SEVERITIES = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR', 'CRITICAL']);
const RESULTS = new Set(['OK', 'FAIL', 'PENDING', 'DEGRADED', 'SKIPPED', 'INFO']);
const CATEGORIES = new Set([
  'SESSION', 'ROUTE', 'CONTROL', 'UPLOAD', 'AUTH', 'PROCESS', 'HTTP', 'ASSET_FETCH', 'DECODE', 'RENDER',
  'VIEWER', 'NETWORK', 'LIFECYCLE', 'ERROR', 'ENV', 'SERVER', 'SYNC', 'REPORT'
]);

// ── Redaction ────────────────────────────────────────────────────────────────────────────────────
const SENSITIVE_KEY_RE = /(pass(word|wd|phrase)|^pwd|token|secret|otp|^code$|(verification|confirm|login|sms|mfa|auth|pin)code|cookie|authori[sz]ation|bearer|session(token|id)|^session$|email|mail|phone|^tel$|(^|_)ip$|ipaddr|location|^lat(itude)?$|^lon(gitude)?$|card(number|no)|payment|ssn|credential|apikey|api_key|signature|^sig$|(api|private|secret|access)key|inputvalue|formvalue|rawvalue|keystroke|rawimage|base64)/i;
const REDACT_PATTERNS = [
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

function redactString(s, max = 160) {
  let out = String(s == null ? '' : s);
  for (const [re, rep] of REDACT_PATTERNS) out = out.replace(re, rep);
  return out.length > max ? out.slice(0, max) + '…' : out;
}

function pseudonym(prefix, value) {
  if (!value) return null;
  const secret = process.env.TEST_DIAGNOSTICS_SECRET || 'testdiag_local_pseudonym_salt';
  return prefix + crypto.createHmac('sha256', secret).update(String(value)).digest('hex').slice(0, 10);
}

function sanitizeMeta(meta, depth = 0, allowedBuildSha = null) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || depth > 2) return undefined;
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(meta)) {
    if (n >= 40) break;
    if (!/^[A-Za-z0-9_.-]{1,48}$/.test(k)) continue;
    if (SENSITIVE_KEY_RE.test(k)) continue;
    if (typeof v === 'number') { if (Number.isFinite(v)) { out[k] = Math.round(v * 1000) / 1000; n++; } }
    else if (typeof v === 'boolean') { out[k] = v; n++; }
    else if (typeof v === 'string') {
      if (k === 'buildSha' && allowedBuildSha && /^[a-f0-9]{40}$/.test(v) && v === allowedBuildSha) {
        out[k] = v;
      } else {
        out[k] = redactString(v, 120);
      }
      n++;
    }
    else if (v === null) { out[k] = null; n++; }
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const sub = sanitizeMeta(v, depth + 1, allowedBuildSha);
      if (sub && Object.keys(sub).length) { out[k] = sub; n++; }
    }
  }
  return out;
}

function sanitizeEvent(ev, fallbackSeq, allowedBuildSha = null) {
  if (!ev || typeof ev !== 'object') return null;
  const category = CATEGORIES.has(ev.category) ? ev.category : 'ERROR';
  const name = String(ev.name || '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 64);
  if (!name) return null;
  const seq = Number.isInteger(ev.seq) && ev.seq >= 0 ? ev.seq : fallbackSeq;
  return {
    schema: SCHEMA_VERSION,
    seq,
    tUtc: typeof ev.tUtc === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(ev.tUtc) ? ev.tUtc : new Date().toISOString(),
    tMonoMs: Number.isFinite(ev.tMonoMs) ? Math.round(ev.tMonoMs) : null,
    traceId: typeof ev.traceId === 'string' ? ev.traceId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : null,
    category,
    name,
    severity: SEVERITIES.has(ev.severity) ? ev.severity : 'INFO',
    result: RESULTS.has(ev.result) ? ev.result : 'INFO',
    durationMs: Number.isFinite(ev.durationMs) ? Math.round(ev.durationMs) : null,
    // pseudonymous correlation only (never raw ids)
    projectRef: ev.projectId ? pseudonym('p_', ev.projectId) : (typeof ev.projectRef === 'string' && /^p_[a-f0-9]{10}$/.test(ev.projectRef) ? ev.projectRef : null),
    assetVersionRef: ev.assetVersionId ? pseudonym('v_', ev.assetVersionId) : (typeof ev.assetVersionRef === 'string' && /^v_[a-f0-9]{10}$/.test(ev.assetVersionRef) ? ev.assetVersionRef : null),
    http: ev.http && typeof ev.http === 'object' ? {
      method: /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(ev.http.method) ? ev.http.method : null,
      routeTemplate: redactString(normalizeRouteTemplate(ev.http.routeTemplate || ''), 96),
      status: Number.isInteger(ev.http.status) ? ev.http.status : null,
      latencyMs: Number.isFinite(ev.http.latencyMs) ? Math.round(ev.http.latencyMs) : null,
      requestId: typeof ev.http.requestId === 'string' ? ev.http.requestId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : null
    } : undefined,
    meta: sanitizeMeta(ev.meta, 0, allowedBuildSha),
    source: ev.source === 'SERVER' ? 'SERVER' : 'CLIENT'
  };
}

function normalizeRouteTemplate(p) {
  return String(p || '')
    .split('?')[0]
    .replace(/\/prj-[A-Za-z0-9-]+/g, '/:projectId')
    .replace(/\/(tour|job|sess|cand|ver|bver|vp)-[A-Za-z0-9-]+/g, '/:$1Id')
    .replace(/\/uploads\/.+$/, '/uploads/:asset')
    .replace(/\/[A-Fa-f0-9]{16,}/g, '/:hex')
    .replace(/\/\d{3,}/g, '/:n')
    .slice(0, 96);
}

function summarizeSession(session) {
  const events = session.events;
  const failed = events.find(e => e.severity === 'CRITICAL') || events.find(e => e.severity === 'ERROR') ||
    events.find(e => e.result === 'FAIL');
  const lastCritical = [...events].reverse().find(e => e.severity === 'CRITICAL' || e.severity === 'ERROR') || null;
  const httpFailures = events.filter(e => e.http && e.http.status >= 400)
    .map(e => ({ seq: e.seq, method: e.http.method, route: e.http.routeTemplate, status: e.http.status, requestId: e.http.requestId }));
  const hasFirstFrame = events.some(e => e.name === 'FIRST_FRAME' && e.result === 'OK');
  const blackFrame = events.some(e => e.name === 'BLACK_FRAME_DETECTED' || e.name === 'BLACK_OR_STALLED_FRAME');
  const fallback = events.some(e => e.name === 'FALLBACK_ACTIVATED');
  const allFailed = events.some(e => e.name === 'ALL_ASSET_CANDIDATES_FAILED');
  return {
    schema: SCHEMA_VERSION,
    testSessionId: session.id,
    build: session.build || null,
    platform: session.platform || null,
    startedAt: session.startedAt,
    eventCount: events.length,
    droppedEvents: session.dropped || 0,
    failedStep: failed ? { seq: failed.seq, category: failed.category, name: failed.name, severity: failed.severity, traceId: failed.traceId, http: failed.http || null } : null,
    lastCriticalEvent: lastCritical ? { seq: lastCritical.seq, category: lastCritical.category, name: lastCritical.name, severity: lastCritical.severity } : null,
    httpFailures,
    viewerOutcome: allFailed ? 'ALL_ASSETS_FAILED' : (hasFirstFrame ? 'FIRST_FRAME_VERIFIED' : (fallback ? 'FALLBACK_2D_VERIFIED' : (blackFrame ? 'BLACK_FRAME_DETECTED' : 'NO_VIEWER_OUTCOME_YET'))),
    traceIds: [...new Set(events.map(e => e.traceId).filter(Boolean))].slice(0, 20)
  };
}

function readableSummary(summary) {
  const lines = [
    `TEST DIAGNOSTICS REPORT (${summary.schema})`,
    `testSessionId: ${summary.testSessionId}`,
    `build: ${summary.build ? `${summary.build.gitCommit || 'unknown'} (${summary.build.environment || 'n/a'})` : 'n/a'}`,
    `platform: ${summary.platform ? `${summary.platform.os || '?'} / ${summary.platform.browser || '?'} / ${summary.platform.kind || '?'}${summary.platform.emulated ? ' [EMULATED]' : ''}` : 'n/a'}`,
    `events: ${summary.eventCount} (dropped ${summary.droppedEvents})`,
    `viewerOutcome: ${summary.viewerOutcome}`,
    `failedStep: ${summary.failedStep ? `${summary.failedStep.category}/${summary.failedStep.name} #${summary.failedStep.seq} [${summary.failedStep.severity}]` : 'none'}`
  ];
  if (summary.httpFailures.length) {
    lines.push('httpFailures:');
    for (const f of summary.httpFailures.slice(0, 12)) lines.push(`  #${f.seq} ${f.method} ${f.route} -> ${f.status} (req ${f.requestId || 'n/a'})`);
  }
  lines.push(`traceIds: ${summary.traceIds.join(', ') || 'none'}`);
  return lines.join('\n');
}

// ── Module factory ───────────────────────────────────────────────────────────────────────────────
function createTestDiagnostics(options = {}) {
  const dataDir = options.dataDir || path.join(__dirname, '..', 'data');
  const storeDir = path.join(dataDir, 'test_diagnostics');
  const sessions = new Map();
  const nonces = new Set();

  function envConfig() {
    const enabledFlag = process.env.TEST_DIAGNOSTICS_ENABLED === 'true';
    const environment = String(process.env.TEST_DIAGNOSTICS_ENVIRONMENT || '');
    const envOk = environment === 'ISOLATED_PREVIEW' || environment === 'LOCAL_TEST';
    const isProductionService = process.env.RAILWAY_SERVICE_NAME === 'v-show-commercial-v1' || process.env.PRODUCTION_RELEASE_BUILD === 'true';
    const hasSecrets = Boolean(process.env.TEST_DIAGNOSTICS_SECRET && process.env.TEST_DIAGNOSTICS_ENROLL_CODE);
    return { enabledFlag, environment, envOk, isProductionService, hasSecrets };
  }

  function isAllowed(req) {
    const c = envConfig();
    if (!c.enabledFlag || !c.envOk || c.isProductionService || !c.hasSecrets) return false;
    const host = String((req && (req.headers['x-forwarded-host'] || req.headers.host)) || '').split(',')[0].trim().replace(/:\d+$/, '');
    if (host && PRODUCTION_HOST_PATTERNS.some(re => re.test(host))) return false;
    return true;
  }

  function hmac(payload) {
    return crypto.createHmac('sha256', process.env.TEST_DIAGNOSTICS_SECRET || 'unset').update(payload).digest('hex');
  }

  function signToken(kind, subject, ttlMs) {
    const exp = Date.now() + ttlMs;
    const nonce = crypto.randomBytes(8).toString('hex');
    const body = `${kind}.${subject}.${exp}.${nonce}`;
    return Buffer.from(`${body}.${hmac(body)}`).toString('base64url');
  }

  function verifyToken(token, kind, subject) {
    try {
      const raw = Buffer.from(String(token || ''), 'base64url').toString('utf8');
      const parts = raw.split('.');
      if (parts.length !== 5) return false;
      const [k, sub, exp, nonce, sig] = parts;
      if (k !== kind) return false;
      if (subject && sub !== subject) return false;
      if (!(Number(exp) > Date.now())) return false;
      const expected = hmac(`${k}.${sub}.${exp}.${nonce}`);
      if (sig.length !== expected.length) return false;
      return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    } catch (e) { return false; }
  }

  function timingSafeStr(a, b) {
    const A = Buffer.from(String(a || '')); const B = Buffer.from(String(b || ''));
    return A.length === B.length && crypto.timingSafeEqual(A, B);
  }

  function isQa(req) {
    const supplied = req.headers['x-preview-qa-secret'];
    return Boolean(process.env.PREVIEW_QA_PROVISION_SECRET && supplied && timingSafeStr(supplied, process.env.PREVIEW_QA_PROVISION_SECRET));
  }

  function authorizeSession(req, sessionId) {
    if (isQa(req)) return { ok: true, mode: 'QA' };
    const tok = req.headers['x-test-diag-token'];
    if (!tok) return { ok: false, status: 401, error: 'Unauthorized: test diagnostics token required.' };
    if (verifyToken(tok, 'session', sessionId)) return { ok: true, mode: 'SESSION_OWNER' };
    return { ok: false, status: 403, error: 'Forbidden: invalid or expired diagnostics token for this session.' };
  }

  function retentionMs() {
    const d = Number(process.env.TEST_DIAGNOSTICS_RETENTION_DAYS || DEFAULT_RETENTION_DAYS);
    return (Number.isFinite(d) && d > 0 ? d : DEFAULT_RETENTION_DAYS) * 24 * 3600 * 1000;
  }

  function persist(session) {
    try {
      fs.mkdirSync(storeDir, { recursive: true });
      fs.writeFileSync(path.join(storeDir, `${session.id}.json`), JSON.stringify(session));
    } catch (e) {}
  }

  function purgeExpired() {
    const cutoff = Date.now() - retentionMs();
    for (const [id, s] of sessions) {
      if (new Date(s.updatedAt || s.startedAt).getTime() < cutoff) {
        sessions.delete(id);
        try { fs.rmSync(path.join(storeDir, `${id}.json`), { force: true }); } catch (e) {}
      }
    }
    try {
      for (const f of fs.readdirSync(storeDir)) {
        const fp = path.join(storeDir, f);
        if (fs.statSync(fp).mtimeMs < cutoff) fs.rmSync(fp, { force: true });
      }
    } catch (e) {}
  }

  function loadSession(id) {
    if (sessions.has(id)) return sessions.get(id);
    try {
      const raw = fs.readFileSync(path.join(storeDir, `${id}.json`), 'utf8');
      const s = JSON.parse(raw);
      sessions.set(id, s);
      return s;
    } catch (e) { return null; }
  }

  function appendEvents(session, rawEvents) {
    let accepted = 0, duplicates = 0, dropped = 0;
    const allowedSha = options.getGitCommitSha ? options.getGitCommitSha() : null;
    const seen = new Set(session.events.map(e => e.seq + ':' + e.source));
    for (const raw of rawEvents.slice(0, MAX_BATCH_EVENTS)) {
      const ev = sanitizeEvent(raw, session.events.length, allowedSha);
      if (!ev) { dropped++; continue; }
      const key = ev.seq + ':' + ev.source;
      if (seen.has(key)) { duplicates++; continue; }
      if (session.events.length >= MAX_EVENTS_PER_SESSION) { session.dropped = (session.dropped || 0) + 1; dropped++; continue; }
      session.events.push(ev);
      seen.add(key);
      accepted++;
    }
    session.updatedAt = new Date().toISOString();
    return { accepted, duplicates, dropped };
  }

  /** Server-side event recorder for sessions identified by headers (used by middleware & handlers). */
  function recordServerEvent(sessionId, partial) {
    const s = loadSession(sessionId);
    if (!s || s.deletedAt) return;
    const seq = 1000000 + (s.serverSeq = (s.serverSeq || 0) + 1);
    const ev = sanitizeEvent({ ...partial, seq, source: 'SERVER', tUtc: new Date().toISOString() }, seq);
    if (ev && s.events.length < MAX_EVENTS_PER_SESSION) { s.events.push(ev); s.updatedAt = new Date().toISOString(); persist(s); }
  }

  function middleware(req, res, next) {
    try {
      if (!isAllowed(req)) return next();
      const sid = req.headers['x-test-diag-session'];
      const tok = req.headers['x-test-diag-token'];
      if (!sid || !tok || typeof sid !== 'string' || !/^tds_[A-Za-z0-9]{12,40}$/.test(sid)) return next();
      if (!verifyToken(tok, 'session', sid)) return next();
      if (req.path && req.path.startsWith('/api/test-diag')) return next();
      const started = Date.now();
      const trace = String(req.headers['x-test-diag-trace'] || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
      res.on('finish', () => {
        const routePath = (req.route && req.route.path) ? String(req.baseUrl || '') + String(req.route.path) : normalizeRouteTemplate(req.originalUrl || req.url);
        recordServerEvent(sid, {
          category: 'SERVER', name: 'HTTP_REQUEST',
          traceId: trace || null,
          severity: res.statusCode >= 500 ? 'ERROR' : (res.statusCode >= 400 ? 'WARN' : 'INFO'),
          result: res.statusCode >= 400 ? 'FAIL' : 'OK',
          durationMs: Date.now() - started,
          http: { method: req.method, routeTemplate: normalizeRouteTemplate(routePath), status: res.statusCode, latencyMs: Date.now() - started, requestId: req.id || null }
        });
      });
    } catch (e) {}
    next();
  }

  function register(app, express) {
    const notFound = (res) => res.status(404).json({ error: 'API_ROUTE_NOT_FOUND', code: 'TEST_DIAGNOSTICS_DISABLED' });
    const guard = (handler) => (req, res) => {
      if (!isAllowed(req)) return notFound(res);
      res.setHeader('Cache-Control', 'no-store');
      return handler(req, res);
    };
    const jsonLimit = express.json({ limit: '256kb' });

    app.get('/api/test-diag/config', guard((req, res) => {
      res.json({ enabled: true, schema: SCHEMA_VERSION, environment: envConfig().environment, retentionDays: retentionMs() / 86400000, maxBatch: MAX_BATCH_EVENTS });
    }));

    app.get('/test-diagnostics.js', guard((req, res) => {
      res.type('application/javascript').sendFile(path.join(__dirname, 'test_diagnostics_client.js'));
    }));

    app.post('/api/test-diag/enroll', jsonLimit, guard((req, res) => {
      const code = req.body && req.body.code;
      if (!code || !timingSafeStr(code, process.env.TEST_DIAGNOSTICS_ENROLL_CODE)) {
        return res.status(403).json({ error: 'Forbidden: invalid enrollment code.', code: 'INVALID_ENROLL_CODE' });
      }
      res.json({ ok: true, enrollToken: signToken('enroll', 'tester', ENROLL_TOKEN_TTL_MS) });
    }));

    app.post('/api/test-diag/session/start', jsonLimit, guard((req, res) => {
      const enroll = req.headers['x-test-diag-enroll'];
      if (!enroll || !verifyToken(enroll, 'enroll', 'tester')) {
        return res.status(401).json({ error: 'Unauthorized: valid enrollment required.', code: 'ENROLLMENT_REQUIRED' });
      }
      purgeExpired();
      if (sessions.size >= MAX_SESSIONS) {
        const oldest = [...sessions.values()].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))[0];
        if (oldest) { sessions.delete(oldest.id); try { fs.rmSync(path.join(storeDir, `${oldest.id}.json`), { force: true }); } catch (e) {} }
      }
      const id = 'tds_' + crypto.randomBytes(9).toString('hex');
      const b = req.body || {};
      const session = {
        id,
        schema: SCHEMA_VERSION,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        build: {
          gitCommit: options.getGitCommitSha ? options.getGitCommitSha() : 'UNKNOWN',
          environment: envConfig().environment
        },
        platform: {
          kind: ['DESKTOP_WEB', 'MOBILE_WEB', 'ANDROID_NATIVE', 'IOS_NATIVE'].includes(b.kind) ? b.kind : 'DESKTOP_WEB',
          os: redactString(b.os || '', 24), browser: redactString(b.browser || '', 24),
          emulated: Boolean(b.emulated),
          viewport: sanitizeMeta(b.viewport)
        },
        events: [],
        dropped: 0
      };
      sessions.set(id, session);
      persist(session);
      res.json({ ok: true, testSessionId: id, sessionToken: signToken('session', id, SESSION_TOKEN_TTL_MS), schema: SCHEMA_VERSION });
    }));

    app.post('/api/test-diag/batch', jsonLimit, guard((req, res) => {
      const sid = req.body && req.body.testSessionId;
      if (!sid || typeof sid !== 'string') return res.status(400).json({ error: 'testSessionId required' });
      const auth = authorizeSession(req, sid);
      if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
      const session = loadSession(sid);
      if (!session) return res.status(404).json({ error: 'Session not found or expired' });
      const events = Array.isArray(req.body.events) ? req.body.events : [];
      const result = appendEvents(session, events);
      persist(session);
      res.json({ ok: true, ...result, totalEvents: session.events.length, ackSeqs: events.map(e => e && e.seq).filter(Number.isInteger) });
    }));

    app.get('/api/test-diag/session/:id', guard((req, res) => {
      const auth = authorizeSession(req, req.params.id);
      if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
      const s = loadSession(req.params.id);
      if (!s) return res.status(404).json({ error: 'Session not found or expired' });
      const since = Number(req.query.sinceSeq || -1);
      res.json({ ok: true, summary: summarizeSession(s), events: s.events.filter(e => e.seq > since).slice(-500) });
    }));

    app.get('/api/test-diag/session/:id/export', guard((req, res) => {
      const auth = authorizeSession(req, req.params.id);
      if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
      const s = loadSession(req.params.id);
      if (!s) return res.status(404).json({ error: 'Session not found or expired' });
      const summary = summarizeSession(s);
      if (req.query.format === 'ndjson') {
        res.type('application/x-ndjson').send(s.events.map(e => JSON.stringify(e)).join('\n') + '\n');
      } else if (req.query.format === 'text') {
        res.type('text/plain').send(readableSummary(summary));
      } else {
        res.json({ schema: SCHEMA_VERSION, summary, readable: readableSummary(summary), events: s.events });
      }
    }));

    app.delete('/api/test-diag/session/:id', guard((req, res) => {
      const auth = authorizeSession(req, req.params.id);
      if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
      const existed = sessions.delete(req.params.id);
      let fileExisted = false;
      try { const fp = path.join(storeDir, `${req.params.id}.json`); fileExisted = fs.existsSync(fp); fs.rmSync(fp, { force: true }); } catch (e) {}
      res.json({ ok: true, deleted: existed || fileExisted });
    }));

    // User-triggered, sanitized-summary-only report to Issue #4 (server-side scoped credential; never client token)
    app.post('/api/test-diag/session/:id/report', jsonLimit, guard(async (req, res) => {
      const auth = authorizeSession(req, req.params.id);
      if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
      const s = loadSession(req.params.id);
      if (!s) return res.status(404).json({ error: 'Session not found or expired' });
      const summary = summarizeSession(s);
      const body = [
        '[TEST-DIAGNOSTICS][SANITIZED-SUMMARY]',
        '```',
        readableSummary(summary),
        '```',
        '_Raw logs are NOT posted. Full sanitized export is retrievable by authorized QA using the testSessionId._'
      ].join('\n');
      const issueUrl = 'https://github.com/goodkie/v-show/issues/4';
      if (!(req.body && req.body.confirm === true)) {
        return res.json({ ok: true, mode: 'PREVIEW_ONLY', body, issueUrl, canAutoPost: Boolean(process.env.TEST_DIAGNOSTICS_GITHUB_TOKEN) });
      }
      if (!process.env.TEST_DIAGNOSTICS_GITHUB_TOKEN) {
        return res.json({ ok: true, mode: 'COPY_ONLY', reason: 'NO_SERVER_SIDE_GITHUB_CREDENTIAL_CONFIGURED', body, issueUrl });
      }
      try {
        const https = require('https');
        const payload = JSON.stringify({ body });
        const posted = await new Promise((resolve, reject) => {
          const r = https.request({
            hostname: 'api.github.com', path: '/repos/goodkie/v-show/issues/4/comments', method: 'POST',
            headers: { 'User-Agent': 'vshow-test-diagnostics', 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload), 'Authorization': `Bearer ${process.env.TEST_DIAGNOSTICS_GITHUB_TOKEN}` }
          }, (resp) => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => resolve({ status: resp.statusCode })); });
          r.on('error', reject); r.write(payload); r.end();
        });
        return res.json({ ok: posted.status >= 200 && posted.status < 300, mode: 'POSTED', githubStatus: posted.status, issueUrl });
      } catch (e) {
        return res.json({ ok: false, mode: 'COPY_ONLY', reason: 'GITHUB_POST_FAILED', body, issueUrl });
      }
    }));
  }

  return { register, middleware, isAllowed, recordServerEvent, sanitizeEvent, sanitizeMeta, redactString, summarizeSession, readableSummary, normalizeRouteTemplate, purgeExpired, _sessions: sessions, SCHEMA_VERSION };
}

module.exports = { createTestDiagnostics, sanitizeEvent, sanitizeMeta, redactString, normalizeRouteTemplate, summarizeSession, readableSummary, SCHEMA_VERSION };
