/**
 * Round 123 V5 — Deterministic Isolated Security Closure Regression Suite
 *
 * Covers ChatGPT Directive #8055389535 (ROUND123-VIEWER-REPAIR-V5):
 * 1. Legacy OTP security (zero '123456', zero 'internal_dev_pass', zero unauth privileged auto-session, lockout).
 * 2. Privilege isolation & pre-registration rejection (privileged emails blocked on register/login/provisioner).
 * 3. Existing passwordless account takeover rejection & verified email ownership proof requirement.
 * 4. Verified password enrollment, authenticated password linking, duplicate/concurrent race protection & login.
 * 5. Cross-tenant & same-tenant cross-project/cross-session read/write isolation across all private endpoints.
 * 6. Intentional published public tour read (sanitized fields only) vs private draft & capture data denial.
 * 7. Isolated public demo sandbox (prj-free-b0c6f3ea) strict server-side enforcement.
 *
 * Runs against an ephemeral isolated local server + temporary DATA_DIR (zero live/customer data touched).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');

const PORT = 34139;
const BASE_ORIGIN = `http://127.0.0.1:${PORT}`;
const QA_SECRET = 'r123v5_local_ephemeral_secret_' + crypto.randomBytes(12).toString('hex');
const TINY_JPEG_DATA_URL = 'data:image/jpeg;base64,' + Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9
]).toString('base64');

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function apiRequest(method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const fullUrl = new URL(urlPath, BASE_ORIGIN);
    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(fullUrl, { method, headers: reqHeaders }, (res) => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function waitForServerReady() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await apiRequest('GET', '/api/build-info');
      if (r.status === 200) return;
    } catch (e) {}
    await sleep(150);
  }
  throw new Error('Isolated V5 security test server failed to start');
}

async function run() {
  console.log('=== RUNNING ROUND 123 V5 SECURITY CLOSURE REGRESSION SUITE ===');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'vshow_r123v5_sec_'));
  const seedDb = path.resolve(__dirname, '../virtual-tradeshow-commercial-v1/app_build/data/db.json');
  fs.copyFileSync(seedDb, path.join(tmpData, 'db.json'));

  process.env.PORT = String(PORT);
  process.env.DATA_DIR = tmpData;
  process.env.NODE_ENV = 'test';
  process.env.DEV_SANDBOX_ALLOW = '1';
  process.env.RESEND_API_KEY = '';
  process.env.SENDGRID_API_KEY = '';
  process.env.PREVIEW_QA_PROVISIONING_ENABLED = 'false';
  process.env.PREVIEW_QA_PROVISION_SECRET = QA_SECRET;
  process.env.DNA_SPECIAL_DEVELOPER_EMAILS = 'priv-dev-allowlist@vshow-internal.invalid';

  const mailer = require('../virtual-tradeshow-commercial-v1/app_build/server/mailer');
  const { server, db } = require('../virtual-tradeshow-commercial-v1/app_build/server/index');

  const getLastSentOtp = (targetEmail) => {
    const rec = [...(mailer.sentEmails || [])].reverse().find(e => e.to === targetEmail);
    return rec ? rec.code : null;
  };

  let failed = false;
  try {
    await waitForServerReady();
    const results = {};

    // ── TEST 1: Legacy OTP Security (Zero Hardcoded/Universal Bypass) ──
    console.log('\nTest 1: Legacy OTP Security (zero 123456, zero internal_dev_pass, zero unauth privileged session)...');
    const otpPrivSend = await apiRequest('POST', '/api/customer/auth/send-otp', { email: 'goodkie.com@gmail.com' });
    assert.strictEqual(otpPrivSend.status, 200, `Expected 200 OTP dispatch, got ${otpPrivSend.status}`);
    assert.strictEqual(otpPrivSend.body.authenticated, false, 'send-otp MUST NOT auto-authenticate privileged email');
    assert.strictEqual(otpPrivSend.body.otpRequired, true, 'send-otp MUST require OTP for privileged email');
    assert(!otpPrivSend.body.token, 'send-otp MUST NOT issue any session token');

    const bypass123 = await apiRequest('POST', '/api/customer/auth/verify-otp', { email: 'goodkie.com@gmail.com', code: '123456' });
    assert.strictEqual(bypass123.status, 400, `Hardcoded code 123456 must fail (got ${bypass123.status})`);
    assert(!bypass123.body?.token);

    const bypassDevPass = await apiRequest('POST', '/api/customer/auth/verify-otp', {
      email: 'goodkie.com@gmail.com',
      verificationToken: 'internal_dev_pass',
      token: 'internal_dev_pass',
      code: 'internal_dev_pass'
    });
    assert.strictEqual(bypassDevPass.status, 400, `Hardcoded internal_dev_pass must fail (got ${bypassDevPass.status})`);
    assert(!bypassDevPass.body?.token);

    // Exhaust lockout (3 more bad guesses -> 5 total -> locked out)
    await apiRequest('POST', '/api/customer/auth/verify-otp', { email: 'goodkie.com@gmail.com', code: '000001' });
    await apiRequest('POST', '/api/customer/auth/verify-otp', { email: 'goodkie.com@gmail.com', code: '000002' });
    const fifthBad = await apiRequest('POST', '/api/customer/auth/verify-otp', { email: 'goodkie.com@gmail.com', code: '000003' });
    assert.strictEqual(fifthBad.status, 400);
    const afterLockout = await apiRequest('POST', '/api/customer/auth/verify-otp', { email: 'goodkie.com@gmail.com', code: '000004' });
    assert.strictEqual(afterLockout.status, 400);
    assert.strictEqual(afterLockout.body.code, 'OTP_NOT_FOUND', 'OTP must be invalidated after 5 failed attempts');
    results.test1_legacyOtpSecurity = 'PASS';
    console.log('  [PASS] Test 1: Zero OTP/dev bypasses; attempt lockout enforced.');

    // ── TEST 2: Privilege Isolation & QA Provisioner Gating ──
    console.log('\nTest 2: Privilege Isolation, Pre-Registration Block & QA Provisioner Gating...');
    const privReg1 = await apiRequest('POST', '/api/customer/auth/register', {
      email: 'goodkie.com@gmail.com',
      password: 'ValidStrongPassword!99'
    });
    assert.strictEqual(privReg1.status, 403);
    assert.strictEqual(privReg1.body.code, 'FORBIDDEN_PRIVILEGED_IDENTITY');

    const privReg2 = await apiRequest('POST', '/api/customer/auth/register', {
      email: 'priv-dev-allowlist@vshow-internal.invalid',
      password: 'ValidStrongPassword!99'
    });
    assert.strictEqual(privReg2.status, 403);
    assert.strictEqual(privReg2.body.code, 'FORBIDDEN_PRIVILEGED_IDENTITY');

    const privLogin = await apiRequest('POST', '/api/customer/auth/login', {
      email: 'goodkie.com@gmail.com',
      password: 'ValidStrongPassword!99'
    });
    assert.strictEqual(privLogin.status, 403);
    assert.strictEqual(privLogin.body.code, 'FORBIDDEN_PRIVILEGED_IDENTITY');

    // QA provisioner returns 404 when disabled (default/production posture)
    const provDisabled = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: 'qa-disabled@vshow-qa.invalid',
      password: 'ValidStrongPassword!99'
    }, { 'x-preview-qa-secret': QA_SECRET });
    assert.strictEqual(provDisabled.status, 404, 'Provisioner must return 404 when disabled');

    // Now enable isolated preview provisioning and verify secret + synthetic-domain enforcement
    process.env.PREVIEW_QA_PROVISIONING_ENABLED = 'true';
    const provNoSecret = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: 'qa-nosec@vshow-qa.invalid',
      password: 'ValidStrongPassword!99'
    });
    assert.strictEqual(provNoSecret.status, 403);

    const provWrongSecret = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: 'qa-wrongsec@vshow-qa.invalid',
      password: 'ValidStrongPassword!99'
    }, { 'x-preview-qa-secret': 'wrong-secret' });
    assert.strictEqual(provWrongSecret.status, 403);

    const provRealEmail = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: 'real-customer@example.com',
      password: 'ValidStrongPassword!99'
    }, { 'x-preview-qa-secret': QA_SECRET });
    assert.strictEqual(provRealEmail.status, 403);
    assert.strictEqual(provRealEmail.body.code, 'FORBIDDEN_NON_SYNTHETIC_EMAIL');

    const provPrivEmail = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: 'goodkie.com@gmail.com',
      password: 'ValidStrongPassword!99'
    }, { 'x-preview-qa-secret': QA_SECRET });
    assert.strictEqual(provPrivEmail.status, 403);
    results.test2_privilegeAndProvisionerIsolation = 'PASS';
    console.log('  [PASS] Test 2: Privileged pre-registration/login blocked; QA provisioner strictly gated to secret + @vshow-qa.invalid.');

    // ── TEST 3: Existing Passwordless Account Takeover Rejection ──
    console.log('\nTest 3: Existing Passwordless Account Takeover Rejection & Unverified Registration Block...');
    const victimEmail = 'passwordless-victim@vshow-qa.invalid';
    const sendVictimOtp = await apiRequest('POST', '/api/customer/auth/send-otp', { email: victimEmail });
    assert.strictEqual(sendVictimOtp.status, 200);
    const victimOtpCode = getLastSentOtp(victimEmail);
    assert(victimOtpCode && /^\d{6}$/.test(victimOtpCode), 'Failed to capture sandbox OTP code from in-process mailer');

    const verifyVictim = await apiRequest('POST', '/api/customer/auth/verify-otp', {
      email: victimEmail,
      code: victimOtpCode,
      displayName: 'Original OTP Owner'
    });
    assert.strictEqual(verifyVictim.status, 200);
    const victimToken = verifyVictim.body.token;
    assert(victimToken && victimToken.startsWith('cust-sess-'));
    assert.strictEqual(verifyVictim.body.account.entitlement, 'FREE BOOTH');

    // Attacker tries to enroll a password on victim's existing passwordless account WITHOUT OTP or owner session
    const takeoverAttempt = await apiRequest('POST', '/api/customer/auth/register', {
      email: victimEmail,
      password: 'AttackerPassword!999'
    });
    assert.strictEqual(takeoverAttempt.status, 409, `Takeover attempt must return 409, got ${takeoverAttempt.status}`);
    assert.strictEqual(takeoverAttempt.body.code, 'EXISTING_PASSWORDLESS_ACCOUNT_REQUIRES_VERIFICATION');
    assert(!takeoverAttempt.body.token, 'Failed takeover must NOT issue session');

    // Attacker tries to log in with the attempted password -> MUST FAIL 401
    const attackerLogin = await apiRequest('POST', '/api/customer/auth/login', {
      email: victimEmail,
      password: 'AttackerPassword!999'
    });
    assert.strictEqual(attackerLogin.status, 401);

    // Unauthenticated caller tries to register a brand-new email without OTP proof -> MUST FAIL 403
    const unverifiedNewReg = await apiRequest('POST', '/api/customer/auth/register', {
      email: 'unverified-new@vshow-qa.invalid',
      password: 'ValidStrongPassword!99'
    });
    assert.strictEqual(unverifiedNewReg.status, 403);
    assert.strictEqual(unverifiedNewReg.body.code, 'EMAIL_OWNERSHIP_VERIFICATION_REQUIRED');
    results.test3_passwordlessTakeoverBlocked = 'PASS';
    console.log('  [PASS] Test 3: Existing passwordless account takeover rejected (409) & unverified registration rejected (403).');

    // ── TEST 4: Verified Enrollment, Authenticated Linking & Duplicate/Concurrent Guard ──
    console.log('\nTest 4: Verified Password Linking, OTP-Verified Registration & Duplicate/Concurrent Protection...');
    const ownerPwd = 'OwnerVerifiedPass!99';
    const ownerLink = await apiRequest('POST', '/api/customer/auth/register', {
      email: victimEmail,
      password: ownerPwd
    }, { Authorization: `Bearer ${victimToken}` });
    assert.strictEqual(ownerLink.status, 201, `Authenticated verified owner linking must succeed, got ${ownerLink.status}: ${ownerLink.raw}`);
    assert(!ownerLink.body.account.passwordHash && !ownerLink.body.account.passwordSalt);

    // Second registration for same email -> 409 ACCOUNT_EXISTS
    const dupReg = await apiRequest('POST', '/api/customer/auth/register', {
      email: victimEmail,
      password: 'AnotherStrongPass!99'
    }, { Authorization: `Bearer ${victimToken}` });
    assert.strictEqual(dupReg.status, 409);
    assert.strictEqual(dupReg.body.code, 'ACCOUNT_EXISTS');

    // Standard password login works with ownerPwd and rejects wrong password
    const badLogin = await apiRequest('POST', '/api/customer/auth/login', { email: victimEmail, password: 'WrongPassword!123' });
    assert.strictEqual(badLogin.status, 401);
    const goodLogin = await apiRequest('POST', '/api/customer/auth/login', { email: victimEmail, password: ownerPwd });
    assert.strictEqual(goodLogin.status, 200);
    assert(goodLogin.body.token && goodLogin.body.token.startsWith('cust-sess-'));
    assert.strictEqual(goodLogin.body.account.entitlement, 'FREE BOOTH');

    // Brand-new ordinary registration WITH verified OTP proof + concurrent duplicate race test
    const freshEmail = 'otp-verified-new@vshow-qa.invalid';
    const sendFreshOtp = await apiRequest('POST', '/api/customer/auth/send-otp', { email: freshEmail });
    assert.strictEqual(sendFreshOtp.status, 200);
    const freshOtpCode = getLastSentOtp(freshEmail);
    assert(freshOtpCode && /^\d{6}$/.test(freshOtpCode));

    const [race1, race2] = await Promise.all([
      apiRequest('POST', '/api/customer/auth/register', { email: freshEmail, password: 'FreshVerifiedPass!99', verificationCode: freshOtpCode }),
      apiRequest('POST', '/api/customer/auth/register', { email: freshEmail, password: 'FreshVerifiedPass!99', verificationCode: freshOtpCode })
    ]);
    const raceStatuses = [race1.status, race2.status].sort();
    assert.strictEqual(raceStatuses[0], 201, `Exactly one concurrent verified registration must succeed: ${JSON.stringify(raceStatuses)}`);
    assert(raceStatuses[1] === 409 || raceStatuses[1] === 403, `Second concurrent registration must be rejected: ${JSON.stringify(raceStatuses)}`);
    results.test4_verifiedEnrollmentAndRaceGuard = 'PASS';
    console.log('  [PASS] Test 4: Verified owner linking, OTP-verified registration, standard login & concurrent guard verified.');

    // ── TEST 5: Cross-Tenant & Same-Tenant Cross-Project/Cross-Session Isolation ──
    console.log('\nTest 5: Cross-Tenant & Same-Tenant Cross-Project/Cross-Session Isolation...');
    const emailA = 'sec-tenant-a@vshow-qa.invalid';
    const emailB = 'sec-tenant-b@vshow-qa.invalid';
    const pwdA = 'SyntheticTenantA!2026';
    const pwdB = 'SyntheticTenantB!2026';

    const provA = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', { email: emailA, password: pwdA }, { 'x-preview-qa-secret': QA_SECRET });
    const provB = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', { email: emailB, password: pwdB }, { 'x-preview-qa-secret': QA_SECRET });
    assert.strictEqual(provA.status, 201);
    assert.strictEqual(provB.status, 201);
    assert.strictEqual(provA.body.account.entitlement, 'FREE BOOTH');
    assert(!provA.body.token, 'Provisioner must NOT issue bypass session tokens');

    const loginA = await apiRequest('POST', '/api/customer/auth/login', { email: emailA, password: pwdA });
    const loginB = await apiRequest('POST', '/api/customer/auth/login', { email: emailB, password: pwdB });
    const tokA = loginA.body.token;
    const tokB = loginB.body.token;

    // Create Booth A1 (FREE_BOOTH allows 1 booth; creating a 2nd via API returns 403 -> proves no privilege escalation!)
    const pA1Res = await apiRequest('POST', '/api/customer/booths/create', { boothName: 'Booth A1', companyName: 'Tenant A' }, { Authorization: `Bearer ${tokA}` });
    const pA2LimitCheck = await apiRequest('POST', '/api/customer/booths/create', { boothName: 'Booth A2 Over Limit', companyName: 'Tenant A' }, { Authorization: `Bearer ${tokA}` });
    const pB1Res = await apiRequest('POST', '/api/customer/booths/create', { boothName: 'Booth B1', companyName: 'Tenant B' }, { Authorization: `Bearer ${tokB}` });
    assert.strictEqual(pA1Res.status, 200);
    assert.strictEqual(pA2LimitCheck.status, 403, 'FREE_BOOTH ordinary tenant must remain bounded to 1 booth (no privilege escalation)');
    assert.strictEqual(pB1Res.status, 200);
    const pA1 = pA1Res.body.booth.id;
    const pB1 = pB1Res.body.booth.id;

    // Seed a second project owned by Tenant A in the isolated test DB to test same-tenant cross-project isolation
    const pA2 = 'prj-v5-a2-' + crypto.randomBytes(4).toString('hex');
    await db.mutate((d) => {
      d.projects = d.projects || [];
      d.projects.push({
        id: pA2,
        accountId: provA.body.account.id,
        contactEmail: emailA,
        customerEmail: emailA,
        businessName: 'Booth A2 Same Tenant',
        name: 'Booth A2 Same Tenant',
        publishStatus: 'DRAFT',
        isPublished: false,
        editToken: 'tok-edit-' + crypto.randomBytes(8).toString('hex'),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
    });

    // Seed capture session, keyframe, tour, viewpoints, connection, wizard-state on Project A1
    const sessA1 = 'sess_v5_a1_' + Date.now();
    const cfA1 = await apiRequest('POST', `/api/projects/${pA1}/guided-capture/candidate-frame`, {
      captureSessionId: sessA1, candidateId: 'cand_01', index: 1, dataUrl: TINY_JPEG_DATA_URL
    }, { Authorization: `Bearer ${tokA}` });
    assert.strictEqual(cfA1.status, 200);

    const kfA1 = await apiRequest('POST', `/api/projects/${pA1}/guided-capture/keyframes`, {
      captureSessionId: sessA1, keyframes: [{ keyframeId: 'KF01', index: 1, candidateId: 'cand_01', dataUrl: TINY_JPEG_DATA_URL }]
    }, { Authorization: `Bearer ${tokA}` });
    assert.strictEqual(kfA1.status, 200);

    const poolA1Ok = await apiRequest('GET', `/api/projects/${pA1}/guided-capture/candidate-pool/${sessA1}`, null, { Authorization: `Bearer ${tokA}` });
    assert.strictEqual(poolA1Ok.status, 200);

    const tourA1Res = await apiRequest('POST', `/api/projects/${pA1}/tour`, { name: 'Tour A1 Primary' }, { Authorization: `Bearer ${tokA}` });
    const tourA1 = tourA1Res.body.tour.id;
    const draftTourA1Res = await apiRequest('POST', `/api/projects/${pA1}/tour`, { name: 'Tour A1 Secondary Draft' }, { Authorization: `Bearer ${tokA}` });
    const draftTourA1 = draftTourA1Res.body.tour.id;

    const vp1Res = await apiRequest('POST', `/api/projects/${pA1}/tour/viewpoints`, { tourId: tourA1, name: 'Entrance', x: 20, y: 50 }, { Authorization: `Bearer ${tokA}` });
    const vp2Res = await apiRequest('POST', `/api/projects/${pA1}/tour/viewpoints`, { tourId: tourA1, name: 'Center', x: 50, y: 50 }, { Authorization: `Bearer ${tokA}` });
    const vp1 = vp1Res.body.viewpoint.id;
    const vp2 = vp2Res.body.viewpoint.id;
    const connRes = await apiRequest('POST', `/api/projects/${pA1}/tour/connections`, { tourId: tourA1, fromViewpointId: vp1, toViewpointId: vp2 }, { Authorization: `Bearer ${tokA}` });
    const conn1 = connRes.body.connection.id;

    const wsSave = await apiRequest('POST', `/api/projects/${pA1}/wizard-state`, { step: 7, boothSize: 'MEDIUM' }, { Authorization: `Bearer ${tokA}` });
    assert.strictEqual(wsSave.status, 200);

    // Cross-tenant (Tenant B) & Unauth & dev_bypass_token & internal_dev_pass negative checks on Project A1
    const badAuthHeaders = [
      { label: 'unauth', h: {}, expected: 401 },
      { label: 'dev_bypass', h: { Authorization: 'Bearer dev_bypass_token' }, expected: 403 },
      { label: 'internal_dev_pass', h: { Authorization: 'Bearer internal_dev_pass' }, expected: 403 },
      { label: 'tenantB', h: { Authorization: `Bearer ${tokB}` }, expected: 403 }
    ];
    for (const c of badAuthHeaders) {
      assert.strictEqual((await apiRequest('GET', `/api/projects/${pA1}/tour`, null, c.h)).status, c.expected, `GET draft tour (${c.label})`);
      assert.strictEqual((await apiRequest('GET', `/api/free-funnel/projects/${pA1}`, null, c.h)).status, c.expected, `GET private free-funnel project (${c.label})`);
      assert.strictEqual((await apiRequest('GET', `/api/projects/${pA1}/guided-capture/candidate-pool/${sessA1}`, null, c.h)).status, c.expected, `GET capture-pool (${c.label})`);
      assert.strictEqual((await apiRequest('POST', `/api/projects/${pA1}/guided-capture/keyframes`, { captureSessionId: sessA1, keyframes: [] }, c.h)).status, c.expected, `POST keyframes (${c.label})`);
      assert.strictEqual((await apiRequest('POST', `/api/projects/${pA1}/guided-capture/finalize-capture`, { captureSessionId: sessA1 }, c.h)).status, c.expected, `POST finalize (${c.label})`);
      assert.strictEqual((await apiRequest('POST', `/api/projects/${pA1}/guided-capture/telemetry`, { mode: 'TEST' }, c.h)).status, c.expected, `POST telemetry (${c.label})`);
      assert.strictEqual((await apiRequest('GET', `/api/projects/${pA1}/wizard-state`, null, c.h)).status, c.expected, `GET wizard-state (${c.label})`);
      assert.strictEqual((await apiRequest('POST', `/api/projects/${pA1}/wizard-state`, { step: 1 }, c.h)).status, c.expected, `POST wizard-state (${c.label})`);
      assert.strictEqual((await apiRequest('POST', `/api/projects/${pA1}/capture-session/create`, {}, c.h)).status, c.expected, `POST capture-session/create (${c.label})`);
    }

    // Internal QA endpoints must reject unauthenticated & ordinary customer tokens
    assert.strictEqual((await apiRequest('GET', '/api/internal-qa/guided-capture/storage-audit')).status, 401);
    assert.strictEqual((await apiRequest('GET', '/api/internal-qa/guided-capture/storage-audit', null, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('GET', `/api/internal-qa/guided-capture/candidate-file/${sessA1}/cand_01.jpg`, null, { Authorization: `Bearer ${tokB}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', '/api/internal/dev/free-funnel/reset', {}, { Authorization: `Bearer ${tokA}` })).status, 403);

    // SAME-TENANT CROSS-PROJECT & CROSS-SESSION ISOLATION (Tenant A trying to access Project A1's resources through Project A2!)
    assert.strictEqual((await apiRequest('GET', `/api/projects/${pA2}/guided-capture/candidate-pool/${sessA1}`, null, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', `/api/projects/${pA2}/guided-capture/candidate-frame`, { captureSessionId: sessA1, candidateId: 'cand_hijack', dataUrl: TINY_JPEG_DATA_URL }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', `/api/projects/${pA2}/guided-capture/keyframes`, { captureSessionId: sessA1, keyframes: [] }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', `/api/projects/${pA2}/guided-capture/finalize-capture`, { captureSessionId: sessA1 }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', `/api/projects/${pA2}/panorama/start`, { captureSessionId: sessA1 }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('GET', `/api/projects/${pA2}/tour?tourId=${tourA1}`, null, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', `/api/projects/${pA2}/tour`, { id: tourA1, name: 'Hijack' }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', `/api/projects/${pA2}/tour/apply`, { tourId: tourA1 }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', `/api/projects/${pA2}/tour/viewpoints`, { tourId: tourA1, name: 'Hijack VP' }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('PUT', `/api/projects/${pA2}/tour/viewpoints/${vp1}`, { x: 99, y: 99 }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('DELETE', `/api/projects/${pA2}/tour/viewpoints/${vp1}`, null, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('POST', `/api/projects/${pA2}/tour/connections`, { tourId: tourA1, fromViewpointId: vp1, toViewpointId: vp2 }, { Authorization: `Bearer ${tokA}` })).status, 403);
    assert.strictEqual((await apiRequest('DELETE', `/api/projects/${pA2}/tour/connections/${conn1}`, null, { Authorization: `Bearer ${tokA}` })).status, 403);

    // Fail-closed on missing project IDs
    assert.strictEqual((await apiRequest('PUT', `/api/projects/nonexistent-prj-id/tour/viewpoints/${vp1}`, { x: 1 }, { Authorization: `Bearer ${tokA}` })).status, 404);
    assert.strictEqual((await apiRequest('GET', '/api/projects/nonexistent-prj-id/wizard-state', null, { Authorization: `Bearer ${tokA}` })).status, 404);
    assert.strictEqual((await apiRequest('POST', '/api/projects/nonexistent-prj-id/wizard-state', { step: 2 }, { Authorization: `Bearer ${tokA}` })).status, 404);
    results.test5_crossTenantAndCrossProjectIsolation = 'PASS';
    console.log('  [PASS] Test 5: Cross-tenant, same-tenant cross-project/cross-session & missing-record boundaries strictly fail closed.');

    // ── TEST 6: Intentional Published Public Tour Read vs Private Draft/Capture Protection ──
    console.log('\nTest 6: Intentional Published Public Tour Read vs Private Draft/Capture Protection...');
    const applyTourRes = await apiRequest('POST', `/api/projects/${pA1}/tour/apply`, { tourId: tourA1 }, { Authorization: `Bearer ${tokA}` });
    assert.strictEqual(applyTourRes.status, 200);
    // FREE_BOOTH ordinary tenant cannot self-publish without upgrade (confirms zero entitlement escalation!)
    const freePubRes = await apiRequest('POST', `/api/projects/${pA1}/publish`, {}, { Authorization: `Bearer ${tokA}` });
    assert.strictEqual(freePubRes.status, 403);
    assert.strictEqual(freePubRes.body.code, 'ENTITLEMENT_UPGRADE_REQUIRED');

    // Simulate intentionally published commercial booth in isolated test DB to test public read vs private draft/capture
    await db.mutate((d) => {
      const p = (d.projects || []).find(x => x.id === pA1);
      if (p) {
        p.isPublished = true;
        p.publishStatus = 'PUBLISHED';
      }
    });

    // Public unauthenticated read of published tour succeeds with sanitized public fields ONLY
    const pubTourRead = await apiRequest('GET', `/api/projects/${pA1}/tour`);
    assert.strictEqual(pubTourRead.status, 200);
    assert.strictEqual(pubTourRead.body.publicView, true);
    assert.strictEqual(pubTourRead.body.tour.id, tourA1);
    assert.strictEqual(pubTourRead.body.viewpoints.length, 2);

    // Public unauthenticated read of unpublished secondary draft tour on the SAME published project MUST FAIL 403
    const pubDraftTourRead = await apiRequest('GET', `/api/projects/${pA1}/tour?tourId=${draftTourA1}`);
    assert.strictEqual(pubDraftTourRead.status, 403);

    // Public unauthenticated read of published project strips editToken & private email fields
    const pubProjRead = await apiRequest('GET', `/api/free-funnel/projects/${pA1}`);
    assert.strictEqual(pubProjRead.status, 200);
    assert(!pubProjRead.body.project.editToken, 'Public published project must strip editToken');
    assert(!pubProjRead.body.project.contactEmail && !pubProjRead.body.project.email, 'Public published project must strip private emails');

    // Private capture pool & wizard-state STILL fail closed even after publishing
    assert.strictEqual((await apiRequest('GET', `/api/projects/${pA1}/guided-capture/candidate-pool/${sessA1}`)).status, 401);
    assert.strictEqual((await apiRequest('GET', `/api/projects/${pA1}/wizard-state`)).status, 401);
    assert.strictEqual((await apiRequest('GET', `/api/projects/${pA1}/guided-capture/candidate-pool/${sessA1}`, null, { Authorization: `Bearer ${tokB}` })).status, 403);
    results.test6_publishedPublicVsPrivateBoundary = 'PASS';
    console.log('  [PASS] Test 6: Published public tour & project sanitized cleanly; draft tour & capture data remain private.');

    // ── TEST 7: Isolated Preview Demo Sandbox (prj-free-b0c6f3ea) Enforcement ──
    console.log('\nTest 7: Isolated Public Demo Sandbox (prj-free-b0c6f3ea) Enforcement...');
    const demoSess = 'sess_v5_demo_' + Date.now();
    // Demo header on Tenant A's project MUST FAIL 401
    const demoOnTenantA = await apiRequest('POST', `/api/projects/${pA1}/guided-capture/candidate-frame`, {
      captureSessionId: demoSess, candidateId: 'cand_01', dataUrl: TINY_JPEG_DATA_URL
    }, { 'x-guided-public-demo': '1' });
    assert.strictEqual(demoOnTenantA.status, 401);

    // Demo header on unowned prj-free-b0c6f3ea succeeds for its own session
    const demoOwnOk = await apiRequest('POST', '/api/projects/prj-free-b0c6f3ea/guided-capture/candidate-frame', {
      captureSessionId: demoSess, candidateId: 'cand_01', dataUrl: TINY_JPEG_DATA_URL
    }, { 'x-guided-public-demo': '1' });
    assert.strictEqual(demoOwnOk.status, 200);

    // Demo sandbox CANNOT read or hijack Tenant A's capture session
    const demoHijackSess = await apiRequest('GET', `/api/projects/prj-free-b0c6f3ea/guided-capture/candidate-pool/${sessA1}`, null, { 'x-guided-public-demo': '1' });
    assert.strictEqual(demoHijackSess.status, 403);

    // Invalid token + demo header MUST FAIL 403 (never fall back to demo mode when a bogus token is presented!)
    const badTokWithDemo = await apiRequest('POST', '/api/projects/prj-free-b0c6f3ea/guided-capture/candidate-frame', {
      captureSessionId: demoSess, candidateId: 'cand_02', dataUrl: TINY_JPEG_DATA_URL
    }, { Authorization: 'Bearer invalid-token', 'x-guided-public-demo': '1' });
    assert.strictEqual(badTokWithDemo.status, 403);

    // Tenant B CANNOT read demo sandbox's capture session via Project B1
    const tenantBReadDemo = await apiRequest('GET', `/api/projects/${pB1}/guided-capture/candidate-pool/${demoSess}`, null, { Authorization: `Bearer ${tokB}` });
    assert.strictEqual(tenantBReadDemo.status, 403);
    results.test7_publicDemoSandboxIsolation = 'PASS';
    console.log('  [PASS] Test 7: Public demo sandbox strictly isolated to unowned prj-free-b0c6f3ea and its own sessions.');

    console.log('\n=== ALL 7 ROUND 123 V5 SECURITY CLOSURE REGRESSION TESTS PASSED (100%) ===');
    console.log('Summary:', JSON.stringify(results));
  } catch (err) {
    failed = true;
    console.error('\n[ROUND 123 V5 SECURITY TEST FAILED]:', err);
  } finally {
    try { await new Promise(r => server.close(r)); } catch (e) {}
    await sleep(150);
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (e) {}
    process.exit(failed ? 1 : 0);
  }
}

run();
