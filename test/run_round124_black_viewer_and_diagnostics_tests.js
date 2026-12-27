/**
 * Round 124 P0 — Fresh central-photo black viewer (server-side atomic onboarding) + TEST DIAGNOSTICS CENTER security/privacy suite.
 *
 * Runs against an isolated ephemeral local server + temporary DATA_DIR (zero live/customer data touched).
 *  T1  Fresh guest (cryptographic OTP) -> POST /api/free-funnel/preview: emailVerified account, HttpOnly session cookie issued,
 *      original registered in V7 ledger, owner asset GET 200 (cookie AND bearer), unauth 401, cross-tenant 403, readiness flags true.
 *  T2  OTP autoPromote (verify-code with upfront photo): same guarantees (the exact path that produced unreadable assets before).
 *  T3  Hard-coded / forged verification bypasses are closed (dev_bypass_token_*, internal_dev_pass, special developer email w/o proof,
 *      forged base64 token, mismatched email) -> 400 EMAIL_NOT_VERIFIED; poll-status requires per-tab pollSecret.
 *  T4  Diagnostics fail-closed activation: disabled / wrong env / production service / production host => 404 everywhere.
 *  T5  Diagnostics authz: enroll code, session token, wrong-session 403, unauth 401, QA-secret read, delete => gone.
 *  T6  Diagnostics privacy: synthetic sentinel secrets/PII never persisted or exported; allowlist; dedup; server HTTP trace correlation.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const PORT = 34150;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ENROLL = 'r124-enroll-' + crypto.randomBytes(6).toString('hex');
const DIAG_SECRET = 'r124-diag-secret-' + crypto.randomBytes(12).toString('hex');
const QA_SECRET = 'r124-qa-secret-' + crypto.randomBytes(12).toString('hex');

const SENTINELS = {
  email: 'sentinel.person+r124@example-sentinel.com',
  password: 'Vsh-SENT-INEL-PASS!9',
  bearer: 'Bearer sentinelBearerTokenValue1234567890',
  session: 'cust-sess-abcdef0123456789abcdef0123456789',
  otp: '918273',
  ip: '203.0.113.77',
  hex: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZW50aW5lbCJ9.c2lnbmF0dXJlc2VudGluZWw',
  query: 'https://evil.example.com/path?token=SENTINELQUERYTOKEN&code=424242'
};

// Minimal but genuinely decodable 1x1 JPEG
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function cookieOf(res) {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of list) { const m = /vshow_session=([^;]+)/.exec(c); if (m) return { cookie: `vshow_session=${m[1]}`, raw: c }; }
  return null;
}
async function api(method, urlPath, { json, headers = {}, form } = {}) {
  const init = { method, headers: { ...headers } };
  if (json !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(json); }
  if (form) init.body = form;
  const res = await fetch(ORIGIN + urlPath, init);
  const text = await res.text();
  let body = null; try { body = JSON.parse(text); } catch (e) {}
  return { status: res.status, headers: res.headers, body, text, res };
}
function photoForm(extra = {}) {
  const fd = new FormData();
  fd.append('photo', new Blob([TINY_JPEG], { type: 'image/jpeg' }), 'center.jpg');
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return fd;
}

async function run() {
  console.log('=== RUNNING ROUND 124 BLACK-VIEWER ATOMIC ONBOARDING + TEST DIAGNOSTICS SUITE ===');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'vshow_r124_'));
  const seedDb = path.resolve(__dirname, '../virtual-tradeshow-commercial-v1/app_build/data/db.json');
  fs.copyFileSync(seedDb, path.join(tmpData, 'db.json'));

  Object.assign(process.env, {
    PORT: String(PORT), DATA_DIR: tmpData, NODE_ENV: 'test', DEV_SANDBOX_ALLOW: '1',
    RESEND_API_KEY: '', SENDGRID_API_KEY: '', FREE_PREVIEW_HMAC_SECRET: 'r124_hmac_' + crypto.randomBytes(8).toString('hex'),
    FREE_BOOTH_DISABLE_LOCAL_ONNX: 'true',
    PREVIEW_QA_PROVISIONING_ENABLED: 'false', PREVIEW_QA_PROVISION_SECRET: QA_SECRET,
    // diagnostics intentionally OFF at boot (fail-closed default)
    TEST_DIAGNOSTICS_ENABLED: '', TEST_DIAGNOSTICS_ENVIRONMENT: '', TEST_DIAGNOSTICS_SECRET: '', TEST_DIAGNOSTICS_ENROLL_CODE: '',
    RAILWAY_SERVICE_NAME: ''
  });
  const mailer = require('../virtual-tradeshow-commercial-v1/app_build/server/mailer');
  const { server, db } = require('../virtual-tradeshow-commercial-v1/app_build/server/index');
  const lastCode = (email) => { const r = [...(mailer.sentEmails || [])].reverse().find(e => e.to === email); return r ? r.code : null; };

  let ok = true; const results = {};
  try {
    for (let i = 0; i < 40; i++) { try { if ((await api('GET', '/api/build-info')).status === 200) break; } catch (e) {} await sleep(150); }

    async function otpVerify(email, biz, opts = {}) {
      const fd = opts.withPhoto ? photoForm({ email, businessName: biz }) : (() => { const f = new FormData(); f.append('email', email); f.append('businessName', biz); return f; })();
      if (opts.withPhoto) { fd.set('skipAutoMastering', 'true'); }
      const send = await api('POST', '/api/free-funnel/email/send-verification', { form: fd });
      assert.strictEqual(send.status, 200, `send-verification must succeed: ${send.status} ${send.text}`);
      assert(send.body.pollSecret && send.body.pollSecret.length >= 32, 'send-verification must return per-tab pollSecret');
      const code = lastCode(email);
      assert(code, 'sandbox mailer must have the OTP');
      const ver = await api('POST', '/api/free-funnel/email/verify-code', { json: { email, code } });
      return { send, ver, code };
    }

    // ── T1: fresh guest (cryptographic OTP) -> preview ─────────────────────────────────────────
    console.log('\nT1: Fresh guest OTP -> POST /api/free-funnel/preview atomic onboarding...');
    const emailA = `r124-guest-a-${Date.now()}@vshow-qa.invalid`;
    const { ver: verA } = await otpVerify(emailA, 'R124 Guest A');
    assert.strictEqual(verA.status, 200);
    assert(verA.body.verified && verA.body.cryptographicProof && verA.body.verificationToken);
    const prevA = await api('POST', '/api/free-funnel/preview', { form: photoForm({ businessName: 'R124 Guest A', email: emailA, verificationToken: verA.body.verificationToken, skipAutoMastering: 'true' }) });
    assert.strictEqual(prevA.status, 201, `preview must be 201, got ${prevA.status} ${prevA.text.slice(0, 200)}`);
    const ckA = cookieOf(prevA);
    assert(ckA, 'preview MUST issue vshow_session cookie');
    assert(/HttpOnly/i.test(ckA.raw) && /SameSite=Lax/i.test(ckA.raw), 'session cookie must be HttpOnly + SameSite=Lax');
    assert(prevA.body.customerToken && prevA.body.customerToken.startsWith('cust-sess-'));
    const rdA = prevA.body.assetReadiness;
    assert(rdA, 'assetReadiness must be returned');
    for (const k of ['accountEmailVerified', 'sessionCookieIssued', 'ownerAccessVerified', 'originalRegistered', 'originalExistsOnDisk', 'activeAssetRegistered', 'activeAssetExistsOnDisk']) {
      assert.strictEqual(rdA[k], true, `assetReadiness.${k} must be true (got ${rdA[k]})`);
    }
    const acctA = (db.read().accounts || []).find(a => a.emailNormalized === emailA);
    assert(acctA && acctA.emailVerified === true, 'account must be emailVerified=true (cryptographic OTP proof)');
    assert.notStrictEqual(acctA.entitlement, 'INTERNAL_FULL_ACCESS', 'ordinary FREE account must NEVER be privileged');
    const origUrl = prevA.body.originalUrl;
    const ownerCookie = await api('GET', origUrl, { headers: { Cookie: ckA.cookie } });
    const ownerBearer = await api('GET', origUrl, { headers: { Authorization: `Bearer ${prevA.body.customerToken}` } });
    const unauth = await api('GET', origUrl);
    assert.strictEqual(ownerCookie.status, 200, 'owner cookie GET original must be 200');
    assert.strictEqual(ownerBearer.status, 200, 'owner bearer GET original must be 200');
    assert.strictEqual(unauth.status, 401, 'unauthenticated GET must be 401');

    // cross-tenant
    const emailB = `r124-guest-b-${Date.now()}@vshow-qa.invalid`;
    const { ver: verB } = await otpVerify(emailB, 'R124 Guest B');
    const prevB = await api('POST', '/api/free-funnel/preview', { form: photoForm({ businessName: 'R124 Guest B', email: emailB, verificationToken: verB.body.verificationToken, skipAutoMastering: 'true' }) });
    assert.strictEqual(prevB.status, 201);
    const ckB = cookieOf(prevB);
    const crossGet = await api('GET', origUrl, { headers: { Cookie: ckB.cookie } });
    assert.strictEqual(crossGet.status, 403, 'cross-tenant GET must be 403');
    results.T1 = 'PASS';
    console.log('  [PASS] T1');

    // ── T2: OTP autoPromote (verify-code with upfront photo) ─────────────────────────────────────
    console.log('\nT2: OTP autoPromote with upfront photo (previously unreadable-asset path)...');
    const emailC = `r124-guest-c-${Date.now()}@vshow-qa.invalid`;
    const { ver: verC } = await otpVerify(emailC, 'R124 Guest C', { withPhoto: true });
    assert.strictEqual(verC.status, 200);
    assert(verC.body.project && verC.body.projectId, 'autoPromote must create project');
    const ckC = cookieOf(verC);
    assert(ckC, 'autoPromote MUST issue vshow_session cookie');
    assert(verC.body.customerToken, 'autoPromote MUST return customerToken');
    for (const k of ['accountEmailVerified', 'sessionCookieIssued', 'ownerAccessVerified', 'originalRegistered', 'originalExistsOnDisk']) {
      assert.strictEqual(verC.body.assetReadiness[k], true, `autoPromote readiness.${k}`);
    }
    const origC = verC.body.originalUrl;
    assert.strictEqual((await api('GET', origC, { headers: { Cookie: ckC.cookie } })).status, 200, 'autoPromote owner GET must be 200');
    assert.strictEqual((await api('GET', origC)).status, 401, 'autoPromote unauth GET must be 401');
    assert.strictEqual((await api('GET', origC, { headers: { Cookie: ckB.cookie } })).status, 403, 'autoPromote cross-tenant GET must be 403');
    results.T2 = 'PASS';
    console.log('  [PASS] T2');

    // ── T3: bypass closure ─────────────────────────────────────────────────────────────────────
    console.log('\nT3: Hard-coded / forged verification bypasses closed; poll-status pollSecret required...');
    const forged = Buffer.from(JSON.stringify({ email: emailA, verifiedAt: new Date().toISOString(), id: 'ev-forged', sig: 'f'.repeat(64) })).toString('base64');
    const bypassTries = [
      ['dev_bypass_token_123', 'someone@example.com'],
      ['internal_dev_pass', 'someone@example.com'],
      [forged, emailA],
      [verA.body.verificationToken, 'different-email@example.com'],
      ['dev_bypass_token_9', 'goodkie.com@gmail.com'],
      [null, 'goodkie.com@gmail.com']
    ];
    for (const [tok, em] of bypassTries) {
      const form = photoForm({ businessName: 'Bypass Attempt ' + crypto.randomBytes(3).toString('hex'), email: em, skipAutoMastering: 'true' });
      if (tok) form.append('verificationToken', tok);
      const r = await api('POST', '/api/free-funnel/preview', { form });
      assert.strictEqual(r.status, 400, `bypass (${String(tok).slice(0, 18)}, ${em}) must be 400, got ${r.status}`);
      assert.strictEqual(r.body.error, 'EMAIL_NOT_VERIFIED');
    }
    const devSend = await api('POST', '/api/free-funnel/email/send-verification', { form: (() => { const f = new FormData(); f.append('email', 'goodkie.com@gmail.com'); f.append('businessName', 'x'); return f; })() });
    assert(!devSend.body.developerBypass, 'send-verification must NEVER return developerBypass');
    assert.strictEqual(devSend.body.verificationSent, true, 'special developer email must go through real OTP');
    // poll-status gating
    const emailP = `r124-poll-${Date.now()}@vshow-qa.invalid`;
    const f2 = new FormData(); f2.append('email', emailP); f2.append('businessName', 'Poll Co');
    const sendP = await api('POST', '/api/free-funnel/email/send-verification', { form: f2 });
    const mt = [...(mailer.sentEmails || [])].reverse().find(e => e.to === emailP);
    const linkRes = await api('GET', `/api/free-funnel/email/verify-link?email=${encodeURIComponent(emailP)}&token=${mt.magicToken}`);
    assert.strictEqual(linkRes.status, 200);
    const pollNoSecret = await api('GET', `/api/free-funnel/email/poll-status?email=${encodeURIComponent(emailP)}`);
    assert.strictEqual(pollNoSecret.body.verified, true);
    assert(!pollNoSecret.body.verificationToken && !pollNoSecret.body.project, 'poll without pollSecret MUST NOT release token/project');
    const pollWrong = await api('GET', `/api/free-funnel/email/poll-status?email=${encodeURIComponent(emailP)}&pollSecret=${'0'.repeat(48)}`);
    assert(!pollWrong.body.verificationToken, 'wrong pollSecret must not release token');
    const pollOk = await api('GET', `/api/free-funnel/email/poll-status?email=${encodeURIComponent(emailP)}&pollSecret=${sendP.body.pollSecret}`);
    assert(pollOk.body.verificationToken, 'correct pollSecret must release token');
    results.T3 = 'PASS';
    console.log('  [PASS] T3');

    // ── T4: diagnostics fail-closed activation ─────────────────────────────────────────────────
    console.log('\nT4: Diagnostics fail-closed (disabled / wrong env / production service / production host)...');
    const diagPaths = [['GET', '/api/test-diag/config'], ['GET', '/test-diagnostics.js'], ['POST', '/api/test-diag/enroll'], ['POST', '/api/test-diag/session/start'], ['POST', '/api/test-diag/batch'], ['GET', '/api/test-diag/session/tds_x'], ['DELETE', '/api/test-diag/session/tds_x']];
    const expect404 = async (label) => {
      for (const [m, p] of diagPaths) {
        const r = await api(m, p, m === 'POST' ? { json: { code: ENROLL } } : {});
        assert.strictEqual(r.status, 404, `${label}: ${m} ${p} must be 404, got ${r.status}`);
      }
    };
    await expect404('default-off');
    process.env.TEST_DIAGNOSTICS_ENABLED = 'true'; process.env.TEST_DIAGNOSTICS_SECRET = DIAG_SECRET; process.env.TEST_DIAGNOSTICS_ENROLL_CODE = ENROLL;
    process.env.TEST_DIAGNOSTICS_ENVIRONMENT = 'PRODUCTION';
    await expect404('environment=PRODUCTION');
    process.env.TEST_DIAGNOSTICS_ENVIRONMENT = 'LOCAL_TEST'; process.env.RAILWAY_SERVICE_NAME = 'v-show-commercial-v1';
    await expect404('production service name');
    process.env.RAILWAY_SERVICE_NAME = ''; process.env.PRODUCTION_RELEASE_BUILD = 'true';
    await expect404('PRODUCTION_RELEASE_BUILD');
    process.env.PRODUCTION_RELEASE_BUILD = '';
    const hostRes = await fetch(ORIGIN + '/api/test-diag/config', { headers: { 'x-forwarded-host': 'v-show-commercial-v1-production.up.railway.app' } });
    assert.strictEqual(hostRes.status, 404, 'production host header must be 404');
    delete process.env.PRODUCTION_RELEASE_BUILD;
    const cfg = await api('GET', '/api/test-diag/config');
    assert.strictEqual(cfg.status, 200, 'LOCAL_TEST + secrets => config 200');
    assert.strictEqual(cfg.body.enabled, true);
    results.T4 = 'PASS';
    console.log('  [PASS] T4');

    // ── T5: diagnostics authz ─────────────────────────────────────────────────────────────────
    console.log('\nT5: Diagnostics authz (enroll/session token/QA secret/unauth/cross-session/delete)...');
    const badEnroll = await api('POST', '/api/test-diag/enroll', { json: { code: 'wrong' } });
    assert.strictEqual(badEnroll.status, 403);
    const startNoEnroll = await api('POST', '/api/test-diag/session/start', { json: {} });
    assert.strictEqual(startNoEnroll.status, 401);
    const enr = await api('POST', '/api/test-diag/enroll', { json: { code: ENROLL } });
    assert.strictEqual(enr.status, 200); assert(enr.body.enrollToken);
    const startA = await api('POST', '/api/test-diag/session/start', { json: { kind: 'DESKTOP_WEB', os: 'Windows', browser: 'Chrome', emulated: true }, headers: { 'x-test-diag-enroll': enr.body.enrollToken } });
    const startB = await api('POST', '/api/test-diag/session/start', { json: { kind: 'MOBILE_WEB' }, headers: { 'x-test-diag-enroll': enr.body.enrollToken } });
    assert.strictEqual(startA.status, 200); assert.strictEqual(startB.status, 200);
    const sidA = startA.body.testSessionId, tokA = startA.body.sessionToken, sidB = startB.body.testSessionId, tokB = startB.body.sessionToken;
    assert(/^tds_[a-f0-9]{18}$/.test(sidA));
    const ev0 = [{ seq: 1, category: 'UPLOAD', name: 'UPLOAD_START', severity: 'INFO', result: 'PENDING', tUtc: new Date().toISOString(), meta: { fileBytes: 1234 } }];
    assert.strictEqual((await api('POST', '/api/test-diag/batch', { json: { testSessionId: sidA, events: ev0 } })).status, 401, 'batch without token 401');
    assert.strictEqual((await api('POST', '/api/test-diag/batch', { json: { testSessionId: sidA, events: ev0 }, headers: { 'x-test-diag-token': tokB } })).status, 403, 'batch with other-session token 403');
    assert.strictEqual((await api('POST', '/api/test-diag/batch', { json: { testSessionId: sidA, events: ev0 }, headers: { 'x-test-diag-token': 'garbage' } })).status, 403, 'garbage token 403');
    const okBatch = await api('POST', '/api/test-diag/batch', { json: { testSessionId: sidA, events: ev0 }, headers: { 'x-test-diag-token': tokA } });
    assert.strictEqual(okBatch.status, 200); assert.strictEqual(okBatch.body.accepted, 1);
    const dup = await api('POST', '/api/test-diag/batch', { json: { testSessionId: sidA, events: ev0 }, headers: { 'x-test-diag-token': tokA } });
    assert.strictEqual(dup.body.duplicates, 1, 'dedup by seq');
    assert.strictEqual((await api('GET', `/api/test-diag/session/${sidA}`)).status, 401, 'read unauth 401');
    assert.strictEqual((await api('GET', `/api/test-diag/session/${sidA}`, { headers: { 'x-test-diag-token': tokB } })).status, 403, 'read cross-session 403');
    assert.strictEqual((await api('GET', `/api/test-diag/session/${sidA}`, { headers: { 'x-test-diag-token': tokA } })).status, 200, 'read owner 200');
    process.env.PREVIEW_QA_PROVISION_SECRET = QA_SECRET;
    assert.strictEqual((await api('GET', `/api/test-diag/session/${sidA}`, { headers: { 'x-preview-qa-secret': QA_SECRET } })).status, 200, 'QA secret read 200');
    assert.strictEqual((await api('GET', `/api/test-diag/session/${sidA}`, { headers: { 'x-preview-qa-secret': 'nope' } })).status, 401, 'wrong QA secret 401 (no session token)');
    // Report: preview-only then copy-only without server credential
    const rp = await api('POST', `/api/test-diag/session/${sidA}/report`, { json: { confirm: false }, headers: { 'x-test-diag-token': tokA } });
    assert.strictEqual(rp.body.mode, 'PREVIEW_ONLY'); assert(rp.body.body.includes('TEST DIAGNOSTICS REPORT'));
    const rc = await api('POST', `/api/test-diag/session/${sidA}/report`, { json: { confirm: true }, headers: { 'x-test-diag-token': tokA } });
    assert.strictEqual(rc.body.mode, 'COPY_ONLY', 'no server credential => COPY_ONLY (never client token)');
    // delete
    const delUnauth = await api('DELETE', `/api/test-diag/session/${sidB}`);
    assert.strictEqual(delUnauth.status, 401);
    const del = await api('DELETE', `/api/test-diag/session/${sidB}`, { headers: { 'x-test-diag-token': tokB } });
    assert.strictEqual(del.status, 200); assert.strictEqual(del.body.deleted, true);
    assert.strictEqual((await api('GET', `/api/test-diag/session/${sidB}`, { headers: { 'x-test-diag-token': tokB } })).status, 404, 'deleted session gone');
    results.T5 = 'PASS';
    console.log('  [PASS] T5');

    // ── T6: privacy / redaction / correlation ──────────────────────────────────────────────────
    console.log('\nT6: Redaction (sentinels), allowlist, server HTTP trace correlation, summary failed-step...');
    const sentinelEvents = [
      { seq: 10, category: 'AUTH', name: 'OTP_VERIFIED', severity: 'INFO', result: 'OK', projectId: 'prj-free-abcdef12',
        meta: { email: SENTINELS.email, password: SENTINELS.password, authorization: SENTINELS.bearer, cookie: SENTINELS.session, otp: SENTINELS.otp,
          ip: SENTINELS.ip, verificationToken: 'SENTINELTOKEN123', note: `user ${SENTINELS.email} said ${SENTINELS.bearer} and ${SENTINELS.session} code ${SENTINELS.otp} from ${SENTINELS.ip}`,
          hex: SENTINELS.hex, jwt: SENTINELS.jwt, url: SENTINELS.query, residualPassed: true, errorCode: 'HTTP_403', fileBytes: 5555 } },
      { seq: 11, category: 'HTTP', name: 'ASSET_HTTP_RESPONSE', severity: 'WARN', result: 'FAIL', http: { method: 'GET', routeTemplate: '/uploads/booth_free_master_prj-free-abcdef12_x_4k.jpg?token=SENTINELQUERYTOKEN', status: 403, latencyMs: 12, requestId: 'req-abc123' } },
      { seq: 12, category: 'RENDER', name: 'ALL_ASSET_CANDIDATES_FAILED', severity: 'CRITICAL', result: 'FAIL', projectId: 'prj-free-abcdef12', meta: { attempts: 3, lastHttpStatus: 403 } },
      { seq: 13, category: 'NOT_A_CATEGORY', name: 'weird name!!', severity: 'WHATEVER', result: 'ZZZ', meta: { nested: { password: 'x', ok: 1 } } },
      { seq: 14, category: 'CONTROL', name: 'CLICK', meta: { 'bad key with spaces': 'x', targetId: 'btn-submit-free', inputValue: 'typed secret text' } }
    ];
    const post6 = await api('POST', '/api/test-diag/batch', { json: { testSessionId: sidA, events: sentinelEvents }, headers: { 'x-test-diag-token': tokA } });
    assert.strictEqual(post6.status, 200);
    const exp = await api('GET', `/api/test-diag/session/${sidA}/export`, { headers: { 'x-test-diag-token': tokA } });
    assert.strictEqual(exp.status, 200);
    const exportedText = JSON.stringify(exp.body) + (await api('GET', `/api/test-diag/session/${sidA}/export?format=ndjson`, { headers: { 'x-test-diag-token': tokA } })).text + (await api('GET', `/api/test-diag/session/${sidA}/export?format=text`, { headers: { 'x-test-diag-token': tokA } })).text;
    const persisted = fs.readFileSync(path.join(tmpData, 'test_diagnostics', `${sidA}.json`), 'utf8');
    for (const [name, val] of Object.entries(SENTINELS)) {
      assert(!exportedText.includes(val), `sentinel leaked in export: ${name}`);
      assert(!persisted.includes(val), `sentinel leaked in persisted store: ${name}`);
    }
    for (const frag of ['SENTINELTOKEN123', 'SENTINELQUERYTOKEN', 'typed secret text', 'prj-free-abcdef12', '424242', 'sentinel.person']) {
      assert(!exportedText.includes(frag) && !persisted.includes(frag), `fragment leaked: ${frag}`);
    }
    const evs = exp.body.events;
    const e10 = evs.find(e => e.seq === 10);
    assert(e10.projectRef && /^p_[a-f0-9]{10}$/.test(e10.projectRef), 'projectId must be pseudonymized');
    assert.strictEqual(e10.meta.residualPassed, true, 'safe boolean meta must survive');
    assert.strictEqual(e10.meta.errorCode, 'HTTP_403', 'errorCode (non-credential) must survive');
    assert.strictEqual(e10.meta.fileBytes, 5555);
    assert(!('email' in e10.meta) && !('password' in e10.meta) && !('otp' in e10.meta) && !('verificationToken' in e10.meta), 'sensitive keys dropped');
    const e13 = evs.find(e => e.seq === 13);
    assert.strictEqual(e13.category, 'ERROR', 'unknown category coerced'); assert.strictEqual(e13.severity, 'INFO');
    assert(!(e13.meta && e13.meta.nested && 'password' in e13.meta.nested), 'nested sensitive key dropped');
    const e14 = evs.find(e => e.seq === 14);
    assert(!('inputValue' in (e14.meta || {})), 'inputValue key must be dropped by allowlist/redactor');
    assert(e14.meta.targetId === 'btn-submit-free');
    assert(!(e14.meta && 'bad key with spaces' in e14.meta));
    const e11 = evs.find(e => e.seq === 11);
    assert(!e11.http.routeTemplate.includes('?') && !e11.http.routeTemplate.includes('SENTINEL'), 'query stripped from routeTemplate');
    assert.strictEqual(exp.body.summary.failedStep.name, 'ALL_ASSET_CANDIDATES_FAILED', 'failed step auto-identified');
    assert.strictEqual(exp.body.summary.viewerOutcome, 'ALL_ASSETS_FAILED');
    assert(exp.body.summary.httpFailures.some(f => f.status === 403 && f.requestId === 'req-abc123'));
    // bounded batch
    const many = Array.from({ length: 500 }, (_, i) => ({ seq: 100 + i, category: 'CONTROL', name: 'CLICK' }));
    const big = await api('POST', '/api/test-diag/batch', { json: { testSessionId: sidA, events: many }, headers: { 'x-test-diag-token': tokA } });
    assert(big.body.accepted <= 200, 'batch bounded to 200 events');
    // server HTTP trace correlation (middleware)
    const traced = await fetch(ORIGIN + '/api/build-info', { headers: { 'x-test-diag-session': sidA, 'x-test-diag-token': tokA, 'x-test-diag-trace': 'trc_abcd1234' } });
    const tracedReqId = traced.headers.get('x-request-id');
    await sleep(120);
    const after = await api('GET', `/api/test-diag/session/${sidA}`, { headers: { 'x-test-diag-token': tokA } });
    const srvEv = after.body.events.find(e => e.source === 'SERVER' && e.name === 'HTTP_REQUEST' && e.http && e.http.requestId === tracedReqId);
    assert(srvEv, 'server must record correlated HTTP_REQUEST event with requestId');
    assert.strictEqual(srvEv.http.status, 200); assert.strictEqual(srvEv.traceId, 'trc_abcd1234'); assert.strictEqual(srvEv.http.routeTemplate, '/api/build-info');
    // untokened session header must NOT be recorded
    const before = after.body.events.length;
    await fetch(ORIGIN + '/api/build-info', { headers: { 'x-test-diag-session': sidA, 'x-test-diag-token': 'forged', 'x-test-diag-trace': 'trc_forged' } });
    await sleep(100);
    const after2 = await api('GET', `/api/test-diag/session/${sidA}`, { headers: { 'x-test-diag-token': tokA } });
    assert.strictEqual(after2.body.events.length, before, 'forged diag headers must not create events');
    // client-side recorder module is served ONLY when enabled & redacts identically
    const js = await api('GET', '/test-diagnostics.js');
    assert.strictEqual(js.status, 200); assert(js.text.includes('vshow.testdiag.v1') && js.text.includes('indexedDB'));
    results.T6 = 'PASS';
    console.log('  [PASS] T6');
  } catch (err) {
    ok = false;
    console.error('\n[FAIL]', err && err.stack ? err.stack : err);
  } finally {
    console.log('\n=== ROUND 124 SUITE RESULTS ===');
    console.log(JSON.stringify(results));
    try { server.close(); } catch (e) {}
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (e) {}
    if (ok) console.log('ALL ROUND 124 P0 UNIT TESTS PASSED (' + Object.keys(results).length + '/6)');
    setTimeout(() => process.exit(ok ? 0 : 1), 300);
  }
}
run();
