/**
 * Round 125-LOCAL-OTP — Deterministic Regression Suite (Standalone Node, Zero Outbound Calls)
 * Tests server/mailer.js, server/index.js, and extracted client/index.html handlers:
 *  O1: Local loopback sandbox initial & resend -> challengeIssued:true, emailDispatched:false,
 *      explicit sandbox UI ("LOCAL SANDBOX VERIFICATION", #otp-sandbox-notice visible, no-email copy),
 *      zero OTP/link/email leakage in API response or diagnostics events.
 *  O2: Live provider acceptance via Resend stub (zero network) -> emailDispatched:true,
 *      deliveryMode:"LIVE_PROVIDER", deliveryStatus:"PROVIDER_ACCEPTED", real-inbox UI (#otp-sandbox-notice hidden).
 *  O3: Failed-send handling (stubbed provider rejection & hosted/prod fail-closed) -> HTTP 503,
 *      challengeIssued:false, emailDispatched:false, client displays error & does not claim email sent.
 *  O4: Local-only tooling (/api/free-funnel/email/latest-link) returns 404 on hosted Railway env,
 *      non-loopback Host header, and NODE_ENV=production (even with DEV_SANDBOX_ALLOW=1).
 *  O5: Verification, resend rotation (old code rejected), and expiry preserved cleanly.
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const http = require('node:http');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '../virtual-tradeshow-commercial-v1/app_build');
const html = fs.readFileSync(path.join(root, 'client/index.html'), 'utf8').replace(/\r\n/g, '\n');

function extractFn(name) {
  const re = new RegExp('^    (?:async )?function ' + name + '\\(', 'm');
  const start = html.search(re);
  if (start < 0) throw new Error('Missing function ' + name);
  const end = html.indexOf('\n    }\n', start);
  if (end < 0) throw new Error('Missing closing brace for ' + name);
  return html.slice(start, end + 6);
}

const clientCode = ['initiateCleanEmailVerification', 'handleResendOtp'].map(extractFn).join('\n\n');

function makeClientHarness(fetchImpl) {
  const els = {};
  const makeEl = (id) => {
    if (!els[id]) {
      els[id] = {
        id,
        value: id === 'business-name-input' ? 'Local OTP Booth' : '',
        disabled: false,
        checked: true,
        innerHTML: '',
        textContent: '',
        style: {},
        scrollIntoView() {},
        focus() {}
      };
    }
    return els[id];
  };
  const diagEvents = [];
  const formErrors = [];
  const otpErrors = [];
  const otpStatusMsgs = [];

  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    FormData: class FormData {
      constructor() { this._m = new Map(); }
      append(k, v) { this._m.set(k, v); }
      get(k) { return this._m.get(k); }
    },
    window: {
      __VSHOW_OTP_CHALLENGE_STATE__: { epoch: 1, phase: 'IDLE', inFlight: false },
      __VSHOW_TEST_DIAG__: {
        record: (cat, evt, payload) => diagEvents.push({ cat, evt, payload })
      }
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    document: { getElementById: (id) => makeEl(id) },
    selectedFile: { size: 4096, type: 'image/jpeg' },
    currentPendingEmail: null,
    currentPollSecret: null,
    verifiedEmailToken: null,
    statusPollInterval: null,
    clearOtpInputs: () => {},
    hideOtpInlineError: () => {},
    startOtpCountdown: () => {},
    startResendCooldown: () => {},
    startVerificationStatusPolling: () => {},
    showFormInlineError: (m) => formErrors.push(String(m)),
    showOtpInlineError: (m) => otpErrors.push(String(m)),
    showOtpStatusMsg: (m) => otpStatusMsgs.push(String(m)),
    fetch: fetchImpl
  };
  vm.createContext(ctx);
  vm.runInContext(clientCode, ctx);
  return { ctx, els, diagEvents, formErrors, otpErrors, otpStatusMsgs };
}

function httpReq(port, method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers
    }, (res) => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function postJsonOrForm(port, reqPath, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  return httpReq(port, 'POST', reqPath, {
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders
    },
    body
  });
}

async function run() {
  console.log('=== RUNNING ROUND 125-LOCAL-OTP DELIVERY TRUTH & SANDBOX SUITE (O1-O5) ===');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vshow-r125-otp-'));
  const port = 34287;
  const savedEnv = { ...process.env };
  let serverMod = null;

  try {
    process.env.PORT = String(port);
    process.env.DATA_DIR = tmpDir;
    process.env.NODE_ENV = 'test';
    process.env.DEV_SANDBOX_ALLOW = '1';
    process.env.FREE_PREVIEW_HMAC_SECRET = 'r125-local-otp-hmac-secret-0001';
    process.env.JWT_SECRET = 'r125-local-otp-jwt-secret-0001';
    for (const k of ['RESEND_API_KEY', 'SENDGRID_API_KEY', 'RAILWAY_PUBLIC_DOMAIN', 'RAILWAY_SERVICE_ID', 'RAILWAY_DEPLOYMENT_ID', 'RAILWAY_ENVIRONMENT_ID', 'RAILWAY_SERVICE_NAME', 'VERCEL', 'RENDER', 'FLY_APP_NAME']) {
      delete process.env[k];
    }

    const mailer = require(path.join(root, 'server/mailer.js'));
    const db = require(path.join(root, 'server/db.js'));
    serverMod = require(path.join(root, 'server/index.js'));

    // Wait briefly for server listen
    for (let i = 0; i < 30; i++) {
      try {
        const h = await httpReq(port, 'GET', '/health');
        if (h.status === 200) break;
      } catch (e) {}
      await new Promise(r => setTimeout(r, 150));
    }

    // -------------------------------------------------------------------------
    // O1: Local sandbox initial & resend — server truth + client sandbox UI + zero secret leak in diagnostics
    // -------------------------------------------------------------------------
    {
      const email = 'sandbox-qa@example.test';
      const send1 = await postJsonOrForm(port, '/api/free-funnel/email/send-verification', {
        email, businessName: 'Sandbox Booth', freshBoothVerification: '1'
      });
      assert.equal(send1.status, 200);
      assert.equal(send1.json.challengeIssued, true);
      assert.equal(send1.json.emailDispatched, false, 'LOCAL_SANDBOX MUST return emailDispatched:false!');
      assert.equal(send1.json.deliveryMode, 'LOCAL_SANDBOX');
      assert.equal(send1.json.deliveryStatus, 'LOCAL_SANDBOX_ONLY');
      assert.equal(send1.json.sandboxOnly, true);
      assert.equal(send1.json.provider, 'DEV_SANDBOX');

      const latest1 = await httpReq(port, 'GET', '/api/free-funnel/email/latest-link?email=' + encodeURIComponent(email));
      assert.equal(latest1.status, 200);
      assert(/^\d{6}$/.test(latest1.json.code));
      assert(latest1.json.verifyUrl.startsWith('http://127.0.0.1:' + port + '/verify-email'), 'Local sandbox verifyUrl must use local loopback, not Production domain!');
      assert(!send1.raw.includes(latest1.json.code), 'send-verification response MUST NEVER expose raw OTP code!');
      assert(!send1.raw.includes('verify-email'), 'send-verification response MUST NEVER expose magic verify link!');

      // Drive real extracted client handlers against real sandbox JSON payload
      const h = makeClientHarness(async (url) => {
        if (url === '/api/free-funnel/email/send-verification') {
          return { ok: true, status: 200, json: async () => send1.json };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      });
      await h.ctx.initiateCleanEmailVerification(email, 'Sandbox Booth');
      assert.equal(h.els['inline-verify-panel'].style.display, 'block');
      assert.equal(h.els['verify-panel-title'].textContent, 'LOCAL SANDBOX VERIFICATION');
      assert(h.els['verify-panel-subtitle-lead'].textContent.includes('No external email was sent'));
      assert.equal(h.els['otp-sandbox-notice'].style.display, 'block');
      assert(h.otpStatusMsgs.some(m => /no email was sent/i.test(m)));

      // Diagnostics redaction check: ZERO OTP, link, email, or pollSecret
      const diagJson = JSON.stringify(h.diagEvents);
      assert(diagJson.includes('"emailDispatched":false'));
      assert(diagJson.includes('"deliveryMode":"LOCAL_SANDBOX"'));
      assert(!diagJson.includes(latest1.json.code), 'Diagnostics MUST NEVER include OTP code!');
      assert(!diagJson.includes(send1.json.pollSecret), 'Diagnostics MUST NEVER include pollSecret!');
      assert(!diagJson.includes(email), 'Diagnostics MUST NEVER include raw email!');
      assert(!diagJson.includes('verify-email'), 'Diagnostics MUST NEVER include magic link!');

      // Client resend copy in sandbox mode
      const sendResendPayload = { ...send1.json, pollSecret: 'poll-secret-rotated-sandbox' };
      h.ctx.fetch = async () => ({ ok: true, status: 200, json: async () => sendResendPayload });
      await h.ctx.handleResendOtp();
      assert.equal(h.els['verify-panel-title'].textContent, 'LOCAL SANDBOX VERIFICATION');
      assert.equal(h.els['otp-sandbox-notice'].style.display, 'block');
      assert(h.otpStatusMsgs.some(m => /no external email was sent/i.test(m)), 'Resend copy in sandbox MUST state no external email was sent!');
      console.log('  [PASS] O1 Local sandbox initial & resend -> emailDispatched:false, explicit sandbox UI, zero OTP/link/email in response or diagnostics');
    }

    // -------------------------------------------------------------------------
    // O2: Live provider acceptance via Resend stub (ZERO network calls!)
    // -------------------------------------------------------------------------
    {
      const origResend = mailer.sendViaResend;
      const email = 'live-stub@example.test';
      let stubCalled = 0;
      process.env.RESEND_API_KEY = 're_stub_no_network_test_key';
      mailer.sendViaResend = async ({ to, code }) => {
        stubCalled++;
        assert.equal(to, email);
        assert(/^\d{6}$/.test(code));
        return { id: 're_stub_msg_001' };
      };
      try {
        const sendLive = await postJsonOrForm(port, '/api/free-funnel/email/send-verification', {
          email, businessName: 'Live Provider Booth', freshBoothVerification: '1'
        });
        assert.equal(sendLive.status, 200);
        assert.equal(stubCalled, 1);
        assert.equal(sendLive.json.challengeIssued, true);
        assert.equal(sendLive.json.emailDispatched, true, 'Live provider acceptance MUST return emailDispatched:true!');
        assert.equal(sendLive.json.deliveryMode, 'LIVE_PROVIDER');
        assert.equal(sendLive.json.deliveryStatus, 'PROVIDER_ACCEPTED');
        assert.equal(sendLive.json.sandboxOnly, false);
        assert.equal(sendLive.json.provider, 'RESEND');

        const h = makeClientHarness(async () => ({ ok: true, status: 200, json: async () => sendLive.json }));
        await h.ctx.initiateCleanEmailVerification(email, 'Live Provider Booth');
        assert.equal(h.els['verify-panel-title'].textContent, 'CHECK YOUR EMAIL');
        assert(h.els['verify-panel-subtitle-lead'].textContent.includes('We sent a 6-digit confirmation code'));
        assert.equal(h.els['otp-sandbox-notice'].style.display, 'none', 'Sandbox notice MUST stay hidden when real provider accepted!');

        await h.ctx.handleResendOtp();
        assert.equal(h.els['otp-sandbox-notice'].style.display, 'none');
        assert(h.otpStatusMsgs.includes('New confirmation code sent to your email.'));
        const diagJson = JSON.stringify(h.diagEvents);
        assert(diagJson.includes('"emailDispatched":true'));
        assert(diagJson.includes('"deliveryMode":"LIVE_PROVIDER"'));
      } finally {
        mailer.sendViaResend = origResend;
        delete process.env.RESEND_API_KEY;
      }
      console.log('  [PASS] O2 Live provider stub acceptance -> emailDispatched:true, CHECK YOUR EMAIL UI, sandbox notice hidden');
    }

    // -------------------------------------------------------------------------
    // O3: Failed-send handling (stubbed provider rejection + hosted/prod fail-closed)
    // -------------------------------------------------------------------------
    {
      const origResend = mailer.sendViaResend;
      const email = 'fail-send@example.test';
      process.env.RESEND_API_KEY = 're_stub_reject_key';
      mailer.sendViaResend = async () => { throw new Error('Resend HTTP 422: Domain not verified'); };
      try {
        const failRes = await postJsonOrForm(port, '/api/free-funnel/email/send-verification', {
          email, businessName: 'Fail Send Booth', freshBoothVerification: '1'
        });
        assert.equal(failRes.status, 503, 'Provider rejection MUST return 503 (never silently downgrade to DEV_SANDBOX!)');
        assert.equal(failRes.json.success, false);
        assert.equal(failRes.json.challengeIssued, false);
        assert.equal(failRes.json.emailDispatched, false);
        assert.equal(failRes.json.deliveryStatus, 'DELIVERY_FAILED');
        assert.equal(failRes.json.error, 'EMAIL_DELIVERY_REJECTED');

        const h = makeClientHarness(async () => ({ ok: false, status: 503, json: async () => failRes.json }));
        await h.ctx.initiateCleanEmailVerification(email, 'Fail Send Booth');
        assert.notEqual(h.els['inline-verify-panel']?.style?.display, 'block', 'Failed initial send MUST NOT open verify panel!');
        assert.equal(h.formErrors.length, 1);

        // Resend failed send
        h.ctx.currentPendingEmail = email;
        await h.ctx.handleResendOtp();
        assert.equal(h.els['btn-resend-otp'].disabled, false);
        assert.equal(h.otpErrors.length, 1);
      } finally {
        mailer.sendViaResend = origResend;
        delete process.env.RESEND_API_KEY;
      }

      // Hosted Railway without live provider MUST fail closed with 503
      process.env.RAILWAY_PUBLIC_DOMAIN = 'preview-host.up.railway.app';
      try {
        const hostedNoProv = await postJsonOrForm(port, '/api/free-funnel/email/send-verification', {
          email: 'hosted-noprov@example.test', businessName: 'Hosted Booth', freshBoothVerification: '1'
        });
        assert.equal(hostedNoProv.status, 503);
        assert.equal(hostedNoProv.json.emailDispatched, false);
      } finally {
        delete process.env.RAILWAY_PUBLIC_DOMAIN;
      }
      console.log('  [PASS] O3 Failed-send rejection (503) & hosted no-provider fail-closed -> honest error, no false sent copy');
    }

    // -------------------------------------------------------------------------
    // O4: Local-only tooling (/latest-link) strictly unavailable on hosted services & production
    // -------------------------------------------------------------------------
    {
      // 4a: Hosted Railway env var set (even when DEV_SANDBOX_ALLOW=1!) -> 404
      process.env.RAILWAY_PUBLIC_DOMAIN = '3d2r-preview.up.railway.app';
      process.env.DEV_SANDBOX_ALLOW = '1';
      try {
        const rHosted = await httpReq(port, 'GET', '/api/free-funnel/email/latest-link?email=sandbox-qa@example.test');
        assert.equal(rHosted.status, 404, 'Hosted Railway env MUST return 404 on /latest-link even if DEV_SANDBOX_ALLOW=1!');
      } finally {
        delete process.env.RAILWAY_PUBLIC_DOMAIN;
      }

      // 4b: Non-loopback Host header -> 404
      const rNonLoopHost = await httpReq(port, 'GET', '/api/free-funnel/email/latest-link?email=sandbox-qa@example.test', {
        headers: { Host: 'preview.3dz.site' }
      });
      assert.equal(rNonLoopHost.status, 404, 'Non-loopback Host header MUST return 404 on /latest-link!');

      // 4c: NODE_ENV=production -> 404 (even if DEV_SANDBOX_ALLOW=1!)
      process.env.NODE_ENV = 'production';
      try {
        const rProd = await httpReq(port, 'GET', '/api/free-funnel/email/latest-link?email=sandbox-qa@example.test');
        assert.equal(rProd.status, 404, 'NODE_ENV=production MUST return 404 on /latest-link!');
      } finally {
        process.env.NODE_ENV = 'test';
      }

      // 4d: Pure local loopback dev sandbox -> 200
      const rLocal = await httpReq(port, 'GET', '/api/free-funnel/email/latest-link?email=sandbox-qa@example.test');
      assert.equal(rLocal.status, 200);
      console.log('  [PASS] O4 /latest-link blocked (404) on hosted Railway, non-loopback Host, and production; allowed only on local loopback');
    }

    // -------------------------------------------------------------------------
    // O5: Verification, resend rotation (invalidates old code), and expiry preserved
    // -------------------------------------------------------------------------
    {
      const email = 'rotate-expiry@example.test';
      const s1 = await postJsonOrForm(port, '/api/free-funnel/email/send-verification', {
        email, businessName: 'Rotate Booth', freshBoothVerification: '1'
      });
      assert.equal(s1.status, 200);
      const code1 = (await httpReq(port, 'GET', '/api/free-funnel/email/latest-link?email=' + encodeURIComponent(email))).json.code;

      // Force backdate entry 1 createdAt by 10s so resend rotates cleanly outside 5s double-click window
      await db.mutate((d) => {
        const e = (d.emailVerifications || []).find(v => v.normalizedEmail === email && v.status === 'VERIFICATION_SENT');
        if (e) e.createdAt = new Date(Date.now() - 10000).toISOString();
      });

      const s2 = await postJsonOrForm(port, '/api/free-funnel/email/send-verification', {
        email, businessName: 'Rotate Booth', freshBoothVerification: '1'
      });
      assert.equal(s2.status, 200);
      assert.notEqual(s2.json.pollSecret, s1.json.pollSecret, 'Resend must rotate pollSecret');
      const code2 = (await httpReq(port, 'GET', '/api/free-funnel/email/latest-link?email=' + encodeURIComponent(email))).json.code;

      // Old invalidated code MUST fail (400)
      if (code1 !== code2) {
        const badOld = await postJsonOrForm(port, '/api/free-funnel/email/verify-code', { email, code: code1 });
        assert.equal(badOld.status, 400);
      }

      // Expired challenge MUST fail with VERIFICATION_EXPIRED
      await db.mutate((d) => {
        const e = (d.emailVerifications || []).slice().reverse().find(v => v.normalizedEmail === email && v.status === 'VERIFICATION_SENT');
        if (e) e.expiresAt = new Date(Date.now() - 5000).toISOString();
      });
      const expRes = await postJsonOrForm(port, '/api/free-funnel/email/verify-code', { email, code: code2 });
      assert.equal(expRes.status, 400);
      assert.equal(expRes.json.error, 'VERIFICATION_EXPIRED');

      // Re-issue fresh code after expiry -> verifies cleanly (200)
      const s3 = await postJsonOrForm(port, '/api/free-funnel/email/send-verification', {
        email, businessName: 'Rotate Booth', freshBoothVerification: '1'
      });
      assert.equal(s3.status, 200);
      const code3 = (await httpReq(port, 'GET', '/api/free-funnel/email/latest-link?email=' + encodeURIComponent(email))).json.code;
      const okRes = await postJsonOrForm(port, '/api/free-funnel/email/verify-code', { email, code: code3 });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.json.verified, true);
      console.log('  [PASS] O5 Verification, resend pollSecret rotation, old-code rejection, and expiry preserved');
    }

    console.log('\n=== ROUND 125-LOCAL-OTP SUITE RESULTS ===');
    console.log(JSON.stringify({ O1: 'PASS', O2: 'PASS', O3: 'PASS', O4: 'PASS', O5: 'PASS' }));
    console.log('ALL ROUND 125-LOCAL-OTP TESTS PASSED (5/5)');
  } catch (err) {
    process.exitCode = 1;
    console.error('[FAIL]', err && err.stack ? err.stack : err);
  } finally {
    if (serverMod && serverMod.server && typeof serverMod.server.close === 'function') {
      try { serverMod.server.close(); } catch (e) {}
    }
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    process.exit(process.exitCode || 0);
  }
}

run();
