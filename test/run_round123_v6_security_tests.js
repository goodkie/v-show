/**
 * Round 123 V6 — Final Security Boundary Closure Regression Suite
 *
 * Covers ChatGPT Directive #8056684162 (ROUND123-VIEWER-REPAIR-V6):
 *   A. Resource ID validation & canonical path/symlink containment after session authorization
 *      (candidate-frame, keyframes, finalize-capture, panorama/start manifest & keyframes).
 *   B. Legacy account claim hardening (/api/free-funnel/projects/:id/claim-account):
 *      verified identity + ownership or single-use claim proof, anti-org-relink, restricted response.
 *   C. Private asset byte-level isolation (/uploads/*), allowlisted client static root,
 *      unpublish/revocation immediate re-lock, HttpOnly cookie + Bearer owner access,
 *      and explicit public-field allowlist in sanitizePublicProject.
 *   D. Server-authoritative panorama identity on /api/projects/:id/tour/apply:
 *      strict mutual job<->candidate association, zero client URL/version fallback, unchanged state on rejection.
 *
 * Runs against an isolated ephemeral local server + temporary DATA_DIR (zero live/customer data touched).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');

const PORT = 34141;
const BASE_ORIGIN = `http://127.0.0.1:${PORT}`;
const QA_SECRET = 'r123v6_local_ephemeral_secret_' + crypto.randomBytes(12).toString('hex');
const TINY_JPEG_BUF = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9
]);
const TINY_JPEG_DATA_URL = 'data:image/jpeg;base64,' + TINY_JPEG_BUF.toString('base64');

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
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const raw = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw, buf });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function extractSessionCookie(headers) {
  const sc = headers && headers['set-cookie'];
  const list = Array.isArray(sc) ? sc : (sc ? [sc] : []);
  for (const item of list) {
    const m = String(item).match(/vshow_session=([^;]+)/);
    if (m) return `vshow_session=${m[1]}`;
  }
  return null;
}

async function waitForServerReady() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await apiRequest('GET', '/api/build-info');
      if (r.status === 200) return;
    } catch (e) {}
    await sleep(150);
  }
  throw new Error('Isolated V6 security test server failed to start');
}

async function run() {
  console.log('=== RUNNING ROUND 123 V6 FINAL SECURITY BOUNDARY REGRESSION SUITE ===');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'vshow_r123v6_sec_'));
  const seedDb = path.resolve(__dirname, '../virtual-tradeshow-commercial-v1/app_build/data/db.json');
  fs.copyFileSync(seedDb, path.join(tmpData, 'db.json'));

  process.env.PORT = String(PORT);
  process.env.DATA_DIR = tmpData;
  process.env.NODE_ENV = 'test';
  process.env.DEV_SANDBOX_ALLOW = '1';
  process.env.RESEND_API_KEY = '';
  process.env.SENDGRID_API_KEY = '';
  process.env.PREVIEW_QA_PROVISIONING_ENABLED = 'true';
  process.env.PREVIEW_QA_PROVISION_SECRET = QA_SECRET;
  process.env.DNA_SPECIAL_DEVELOPER_EMAILS = 'priv-dev-allowlist@vshow-internal.invalid';

  const mailer = require('../virtual-tradeshow-commercial-v1/app_build/server/mailer');
  const { server, db } = require('../virtual-tradeshow-commercial-v1/app_build/server/index');

  const getLastSentOtp = (targetEmail) => {
    const rec = [...(mailer.sentEmails || [])].reverse().find(e => e.to === targetEmail);
    return rec ? rec.code : null;
  };

  let exitCode = 0;
  try {
    await waitForServerReady();

    // Provision two isolated ordinary synthetic tenants (A & B)
    const emailA = `v6-tenant-a-${Date.now()}@vshow-qa.invalid`;
    const emailB = `v6-tenant-b-${Date.now()}@vshow-qa.invalid`;
    const pwd = 'V6SecurityPass!2026';

    const provA = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: emailA, password: pwd, displayName: 'V6 Tenant A', businessName: 'V6 Booth A'
    }, { 'x-preview-qa-secret': QA_SECRET });
    assert.strictEqual(provA.status, 201, `Provision A failed: ${provA.status} ${provA.raw}`);

    const provB = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: emailB, password: pwd, displayName: 'V6 Tenant B', businessName: 'V6 Booth B'
    }, { 'x-preview-qa-secret': QA_SECRET });
    assert.strictEqual(provB.status, 201, `Provision B failed: ${provB.status} ${provB.raw}`);

    const loginA = await apiRequest('POST', '/api/customer/auth/login', { email: emailA, password: pwd });
    assert.strictEqual(loginA.status, 200);
    const tokenA = loginA.body.token;
    const cookieA = extractSessionCookie(loginA.headers);
    assert(cookieA && cookieA.startsWith('vshow_session='), 'Login must issue HttpOnly vshow_session cookie');
    const setCookieHeaderA = Array.isArray(loginA.headers['set-cookie']) ? loginA.headers['set-cookie'].join('; ') : String(loginA.headers['set-cookie'] || '');
    assert(/HttpOnly/i.test(setCookieHeaderA) && /SameSite=Lax/i.test(setCookieHeaderA), `Session cookie must set HttpOnly and SameSite=Lax: ${setCookieHeaderA}`);

    const loginB = await apiRequest('POST', '/api/customer/auth/login', { email: emailB, password: pwd });
    assert.strictEqual(loginB.status, 200);
    const tokenB = loginB.body.token;
    const cookieB = extractSessionCookie(loginB.headers);
    assert(cookieB && cookieB.startsWith('vshow_session='), 'Login B must issue vshow_session cookie');

    const boothA = await apiRequest('POST', '/api/customer/booths/create', { boothName: 'V6 Tenant A Booth', companyName: 'V6 Tenant A' }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(boothA.status, 200, `Booth A create failed: ${boothA.status} ${boothA.raw}`);
    const projectAId = boothA.body.booth?.id;
    assert(projectAId, `Booth A creation did not return project id: ${boothA.raw}`);

    const boothB = await apiRequest('POST', '/api/customer/booths/create', { boothName: 'V6 Tenant B Booth', companyName: 'V6 Tenant B' }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(boothB.status, 200, `Booth B create failed: ${boothB.status} ${boothB.raw}`);
    const projectBId = boothB.body.booth?.id;
    assert(projectBId, `Booth B creation did not return project id: ${boothB.raw}`);

    // ════════════════════════════════════════════════════════════════════════
    // TEST A: Resource ID Validation & Canonical Path/Symlink Containment
    // ════════════════════════════════════════════════════════════════════════
    console.log('\nTest A: Resource ID validation & canonical path/symlink containment...');
    const outsideCanaryPath = path.join(tmpData, 'outside_canary.txt');
    const canaryText = 'OUTSIDE_CANARY_UNCHANGED_V6';
    fs.writeFileSync(outsideCanaryPath, canaryText, 'utf8');

    // Create a victim session owned by Tenant B inside guided_capture
    const victimSessionId = `sess_v6_victim_${Date.now()}`;
    const victimFrame = await apiRequest('POST', `/api/projects/${projectBId}/guided-capture/candidate-frame`, {
      captureSessionId: victimSessionId,
      candidateId: 'victim_c01',
      dataUrl: TINY_JPEG_DATA_URL
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(victimFrame.status, 200);
    const victimCandFile = path.join(tmpData, 'guided_capture', victimSessionId, 'candidates', 'victim_c01.jpg');
    assert(fs.existsSync(victimCandFile), 'Victim candidate file must exist');
    const victimOriginalSha = crypto.createHash('sha256').update(fs.readFileSync(victimCandFile)).digest('hex');

    // Tenant A valid session
    const sessionAId = `sess_v6_owner_a_${Date.now()}`;

    // A1. Malformed candidateId traversal attempts on candidate-frame
    const badIds = [
      '../outside_canary',
      `../../${victimSessionId}/candidates/victim_c01`,
      'sub/dir',
      'win\\backslash',
      '.dotfile',
      'bad id space',
      'C:drive'
    ];
    for (const badId of badIds) {
      const r = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
        captureSessionId: sessionAId,
        candidateId: badId,
        dataUrl: TINY_JPEG_DATA_URL
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(r.status, 400, `candidate-frame must reject malformed candidateId "${badId}" with 400, got ${r.status} ${r.raw}`);
    }
    assert.strictEqual(fs.readFileSync(outsideCanaryPath, 'utf8'), canaryText, 'Outside canary must remain untouched after malformed candidate-frame probes');
    assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(victimCandFile)).digest('hex'), victimOriginalSha, 'Victim session file must remain untouched');

    // A2. Positive valid candidate-frame write strictly inside session A
    const goodCand1 = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
      captureSessionId: sessionAId,
      candidateId: 'cand_001',
      dataUrl: TINY_JPEG_DATA_URL
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(goodCand1.status, 200);
    const goodCand2 = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
      captureSessionId: sessionAId,
      candidateId: 'cand_002',
      dataUrl: TINY_JPEG_DATA_URL
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(goodCand2.status, 200);

    // A3. Malformed keyframeId & candidateId on keyframes endpoint (mixed with valid item -> atomic upfront reject!)
    const badKfBatch = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/keyframes`, {
      captureSessionId: sessionAId,
      keyframes: [
        { keyframeId: 'KF_SHOULD_NOT_WRITE', index: 1, dataUrl: TINY_JPEG_DATA_URL },
        { keyframeId: `../../${victimSessionId}/candidates/victim_c01`, index: 2, dataUrl: TINY_JPEG_DATA_URL }
      ]
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(badKfBatch.status, 400, `keyframes must reject traversal keyframeId with 400, got ${badKfBatch.status}`);
    const sessionACanonDir = path.join(tmpData, 'guided_capture', sessionAId, 'canonical');
    assert(!fs.existsSync(path.join(sessionACanonDir, 'KF_SHOULD_NOT_WRITE.jpg')), 'Invalid keyframes batch must reject before writing any files');
    assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(victimCandFile)).digest('hex'), victimOriginalSha, 'Victim session file untouched after bad keyframes');

    const badKfCandRef = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/keyframes`, {
      captureSessionId: sessionAId,
      keyframes: [
        { keyframeId: 'KF01', candidateId: `../../${victimSessionId}/candidates/victim_c01`, index: 1 }
      ]
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(badKfCandRef.status, 400, `keyframes must reject traversal candidateId copy with 400, got ${badKfCandRef.status}`);

    // A4. Positive valid keyframes write
    const goodKf = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/keyframes`, {
      captureSessionId: sessionAId,
      keyframes: [
        { keyframeId: 'KF01', candidateId: 'cand_001', index: 1 },
        { keyframeId: 'KF02', candidateId: 'cand_002', index: 2 }
      ]
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(goodKf.status, 200);
    assert.strictEqual(goodKf.body.verifiedCanonicalCount, 2);

    // A5. Malformed panoramaInputManifest (client arbitrary f.file outside session & traversal candidateId) on panorama/start
    const badManifestFile = await apiRequest('POST', `/api/projects/${projectAId}/panorama/start`, {
      captureSessionId: sessionAId,
      panoramaInputManifest: {
        frames: [
          { id: 'KF01', candidateId: 'cand_001', file: victimCandFile },
          { id: 'KF02', candidateId: 'cand_002', file: outsideCanaryPath }
        ]
      }
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(badManifestFile.status, 400, `panorama/start must reject outside-session manifest f.file with 400, got ${badManifestFile.status} ${badManifestFile.raw}`);
    assert(!fs.existsSync(path.join(tmpData, 'guided_capture', sessionAId, 'panorama_input_manifest.json')), 'Rejected manifest must not be written to disk');

    const badManifestId = await apiRequest('POST', `/api/projects/${projectAId}/panorama/start`, {
      captureSessionId: sessionAId,
      panoramaInputManifest: {
        frames: [
          { id: '../evil', candidateId: 'cand_001' },
          { id: 'KF02', candidateId: 'cand_002' }
        ]
      }
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(badManifestId.status, 400, `panorama/start must reject traversal manifest id with 400, got ${badManifestId.status}`);

    const badStartKf = await apiRequest('POST', `/api/projects/${projectAId}/panorama/start`, {
      captureSessionId: sessionAId,
      keyframes: [
        { keyframeId: '../escape_kf', dataUrl: TINY_JPEG_DATA_URL },
        { keyframeId: 'KF02', dataUrl: TINY_JPEG_DATA_URL }
      ]
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(badStartKf.status, 400, `panorama/start must reject traversal keyframeId with 400, got ${badStartKf.status}`);

    // A6. Safe symlink rejection test (create symlink inside isolated temp dir if OS permits; verify zero outside write)
    let symlinkTested = false;
    const symTargetPath = path.join(tmpData, 'guided_capture', sessionAId, 'candidates', 'sym_escape.jpg');
    try {
      fs.symlinkSync(outsideCanaryPath, symTargetPath);
      symlinkTested = true;
    } catch (e) {
      // Windows without Developer Mode / admin may return EPERM on file symlinks; try directory junction
      try {
        const symDir = path.join(tmpData, 'guided_capture', 'sess_v6_symdir');
        fs.symlinkSync(tmpData, symDir, 'junction');
        const symDirRes = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
          captureSessionId: 'sess_v6_symdir',
          candidateId: 'cand_sym',
          dataUrl: TINY_JPEG_DATA_URL
        }, { Authorization: `Bearer ${tokenA}` });
        assert(symDirRes.status === 400 || symDirRes.status === 403, `Symlink/junction session dir must be rejected, got ${symDirRes.status}`);
        symlinkTested = true;
      } catch (e2) {}
    }
    if (fs.existsSync(symTargetPath) || (() => { try { fs.lstatSync(symTargetPath); return true; } catch { return false; } })()) {
      const symWriteRes = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
        captureSessionId: sessionAId,
        candidateId: 'sym_escape',
        dataUrl: TINY_JPEG_DATA_URL
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(symWriteRes.status, 403, `Overwriting symlink candidate file must fail closed with 403, got ${symWriteRes.status} ${symWriteRes.raw}`);
      assert.strictEqual(fs.readFileSync(outsideCanaryPath, 'utf8'), canaryText, 'Symlink target file outside session must remain completely unchanged');
      fs.unlinkSync(symTargetPath);
    }
    assert.strictEqual(symlinkTested, true, 'Symlink/junction containment check must execute in isolated temp storage');
    console.log('  [PASS] Test A: Malformed IDs, traversal manifests, partial writes & symlinks rejected with zero outside-session mutation.');

    // ════════════════════════════════════════════════════════════════════════
    // TEST B: Legacy Account Claim Hardening (/api/free-funnel/projects/:id/claim-account)
    // ════════════════════════════════════════════════════════════════════════
    console.log('\nTest B: Legacy account claim bypass closure & single-use claim proof...');
    // Seed an unclaimed free preview project & a foreign organization
    const unclaimedProjId = `prj-free-unclaimed-${Date.now()}`;
    const foreignOrgId = `org-foreign-${Date.now()}`;
    await db.mutate((d) => {
      d.organizations = d.organizations || [];
      d.organizations.push({
        id: foreignOrgId,
        type: 'exhibitor',
        accountId: loginB.body.account.id,
        name: 'Foreign Org B',
        contactEmail: emailB,
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      d.projects.push({
        id: unclaimedProjId,
        editToken: 'tok-unclaimed-' + crypto.randomBytes(8).toString('hex'),
        publishStatus: 'DRAFT',
        name: 'Unclaimed Preview Booth',
        businessName: 'Unclaimed Preview Co',
        accountId: null,
        organizationId: null,
        customerEmail: null,
        experienceType: 'PHOTO_IMMERSIVE',
        commercialState: 'FREE_PREVIEW',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
    });
    const { claimToken } = await db.issueFreePreviewClaimProof(unclaimedProjId);
    assert(claimToken && claimToken.startsWith('clm-'), 'Server must issue single-use claim proof');

    const projBOrgBefore = db.getProject(projectBId).organizationId;
    const foreignOrgBefore = (db.read().organizations || []).find(o => o.id === foreignOrgId).contactEmail;

    // B1. Unauthenticated claim attempt -> 401
    const claimUnauth = await apiRequest('POST', `/api/free-funnel/projects/${unclaimedProjId}/claim-account`, {
      email: emailA, name: 'Hijacker', claimToken
    });
    assert.strictEqual(claimUnauth.status, 401, `Unauth claim must be 401, got ${claimUnauth.status}`);
    assert.strictEqual(db.getProject(unclaimedProjId).accountId, null, 'Unauth claim must not mutate project');

    // B2. Foreign owned project claim attempt by Tenant A -> 403, zero mutation
    const claimForeignProj = await apiRequest('POST', `/api/free-funnel/projects/${projectBId}/claim-account`, {
      email: emailA, name: 'Takeover Org', organizationId: foreignOrgId
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(claimForeignProj.status, 403, `Claiming foreign project must be 403, got ${claimForeignProj.status}`);
    assert.strictEqual(db.getProject(projectBId).accountId, loginB.body.account.id, 'Foreign project accountId must remain unchanged');
    assert.strictEqual(db.getProject(projectBId).organizationId, projBOrgBefore, 'Foreign project orgId must remain unchanged');
    assert.strictEqual((db.read().organizations || []).find(o => o.id === foreignOrgId).contactEmail, foreignOrgBefore, 'Foreign org contactEmail must remain unchanged');

    // B3. Unclaimed project claim WITHOUT proof -> 403, zero mutation
    const claimNoProof = await apiRequest('POST', `/api/free-funnel/projects/${unclaimedProjId}/claim-account`, {
      email: emailA, name: 'No Proof'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(claimNoProof.status, 403, `Claim without proof must be 403, got ${claimNoProof.status}`);
    assert.strictEqual(db.getProject(unclaimedProjId).accountId, null, 'Proof-less claim must not mutate project');

    // B4. Mismatched email (trying to claim into someone else's email) -> 403, proof stays unconsumed
    const claimWrongEmail = await apiRequest('POST', `/api/free-funnel/projects/${unclaimedProjId}/claim-account`, {
      email: emailB, name: 'Wrong Email', claimToken
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(claimWrongEmail.status, 403, `Mismatched claim email must be 403, got ${claimWrongEmail.status}`);
    assert.strictEqual(db.getProject(unclaimedProjId).accountId, null);

    // B5. Arbitrary foreign organization relinking attempt WITH valid claimToken -> 403, zero mutation to orgB or project
    const claimRelinkOrg = await apiRequest('POST', `/api/free-funnel/projects/${unclaimedProjId}/claim-account`, {
      email: emailA, name: 'Relink Attempt', organizationId: foreignOrgId, claimToken
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(claimRelinkOrg.status, 403, `Arbitrary foreign org relink must be 403, got ${claimRelinkOrg.status}`);
    assert.strictEqual(db.getProject(unclaimedProjId).accountId, null);
    assert.strictEqual((db.read().organizations || []).find(o => o.id === foreignOrgId).contactEmail, foreignOrgBefore);

    // B6. Public demo project cannot be claimed -> 403
    const claimDemo = await apiRequest('POST', '/api/free-funnel/projects/prj-free-b0c6f3ea/claim-account', {
      email: emailA, name: 'Demo Hijack'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(claimDemo.status, 403, `Claiming public demo must be 403, got ${claimDemo.status}`);

    // B7. Positive legitimate claim by verified Tenant A with single-use claimToken -> 200, sanitized response
    const claimValid = await apiRequest('POST', `/api/free-funnel/projects/${unclaimedProjId}/claim-account`, {
      email: emailA, name: 'Legitimate Exhibitor Org A', claimToken
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(claimValid.status, 200, `Legitimate claim must succeed with 200, got ${claimValid.status} ${claimValid.raw}`);
    assert.strictEqual(claimValid.body.project.id, unclaimedProjId);
    assert.strictEqual(claimValid.body.project.editToken, undefined, 'Claim response must not leak editToken');
    assert.strictEqual(claimValid.body.project.claimProofHash, undefined, 'Claim response must not leak claimProofHash');
    assert.strictEqual(db.getProject(unclaimedProjId).accountId, loginA.body.account.id);

    // B8. Single-use proof replay / already-claimed rejection -> 409 (same owner) & 403 (foreign)
    const claimReplaySelf = await apiRequest('POST', `/api/free-funnel/projects/${unclaimedProjId}/claim-account`, {
      email: emailA, claimToken
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(claimReplaySelf.status, 409, `Replaying claim on already-claimed own project must be 409, got ${claimReplaySelf.status}`);

    const claimReplayForeign = await apiRequest('POST', `/api/free-funnel/projects/${unclaimedProjId}/claim-account`, {
      email: emailB, claimToken
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(claimReplayForeign.status, 403, `Foreign claim on already-claimed project must be 403, got ${claimReplayForeign.status}`);

    // B9. Existing OTP flow still works cleanly & sets HttpOnly cookie
    const otpEmail = `v6-otp-user-${Date.now()}@example.invalid`;
    const sendOtp = await apiRequest('POST', '/api/customer/auth/send-otp', { email: otpEmail });
    assert.strictEqual(sendOtp.status, 200);
    const sentCode = getLastSentOtp(otpEmail);
    assert(sentCode, 'OTP flow must still send valid verification code');
    const verifyOtp = await apiRequest('POST', '/api/customer/auth/verify-otp', { email: otpEmail, code: sentCode });
    assert.strictEqual(verifyOtp.status, 200);
    assert(extractSessionCookie(verifyOtp.headers), 'verify-otp must set HttpOnly vshow_session cookie');
    console.log('  [PASS] Test B: Unauthorized/foreign/relink/replay claims rejected with zero mutation; legitimate claim & OTP intact.');

    // ════════════════════════════════════════════════════════════════════════
    // TEST C: Private Asset Isolation, Static Root Lockdown & Public Allowlist
    // ════════════════════════════════════════════════════════════════════════
    console.log('\nTest C: Private asset byte isolation, static allowlist, revocation & public-field allowlist...');
    const uploadsDir = path.join(tmpData, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    const privFile = 'v6_private_draft_a.jpg';
    const orphanFile = 'v6_orphan_unclassified.jpg';
    const demoFile = 'v6_public_demo_asset.jpg';
    fs.writeFileSync(path.join(uploadsDir, privFile), TINY_JPEG_BUF);
    fs.writeFileSync(path.join(uploadsDir, orphanFile), TINY_JPEG_BUF);
    fs.writeFileSync(path.join(uploadsDir, demoFile), TINY_JPEG_BUF);

    await db.registerUploadAsset(privFile, { projectId: projectAId, accountId: loginA.body.account.id, kind: 'PANORAMA_OUTPUT' });
    await db.registerUploadAsset(demoFile, { projectId: 'prj-free-b0c6f3ea', accountId: null, isPublicDemo: true, kind: 'DEMO_SANDBOX' });
    await db.mutate((d) => {
      const pA = d.projects.find(p => p.id === projectAId);
      pA.activePanoramaAssetUrl = `/uploads/${privFile}`;
      pA.photoUrl = `/uploads/${privFile}`;
      pA.internalSecretSentinel = 'MUST_NEVER_LEAK_PUBLICLY';
      pA.claimProofHash = 'should_never_leak_hash';
      const demo = d.projects.find(p => p.id === 'prj-free-b0c6f3ea');
      if (demo) demo.photoUrl = `/uploads/${demoFile}`;
    });

    // C1. Broad static root & alternate route lockdown
    const blockedStaticPaths = [
      '/package.json',
      '/server/index.js',
      '/server/db.js',
      '/data/db.json',
      `/data/uploads/${privFile}`,
      '/assets/../../server/index.js',
      '/uploads/%2e%2e/db.json'
    ];
    for (const p of blockedStaticPaths) {
      const r = await apiRequest('GET', p);
      assert(r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404,
        `Blocked static/alternate path ${p} must not return 200, got ${r.status}`);
      assert.notStrictEqual(r.status, 200, `Path ${p} must NEVER return 200`);
    }
    const debugScanUnauth = await apiRequest('GET', '/api/debug/assets-scan');
    assert.strictEqual(debugScanUnauth.status, 401, `Unauth /api/debug/assets-scan must be 401, got ${debugScanUnauth.status}`);

    // C2. Allowlisted static client files still work cleanly
    const rootHtml = await apiRequest('GET', '/');
    assert.strictEqual(rootHtml.status, 200);
    const portalHtml = await apiRequest('GET', '/portal.html');
    assert.strictEqual(portalHtml.status, 200);

    // C3. Private draft asset byte-level isolation
    const privUnauth = await apiRequest('GET', `/uploads/${privFile}`);
    assert.strictEqual(privUnauth.status, 401, `Unauth GET private draft asset must be 401, got ${privUnauth.status}`);

    const privForeignBearer = await apiRequest('GET', `/uploads/${privFile}`, null, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(privForeignBearer.status, 403, `Foreign Bearer GET private draft asset must be 403, got ${privForeignBearer.status}`);

    const privForeignCookie = await apiRequest('GET', `/uploads/${privFile}`, null, { Cookie: cookieB });
    assert.strictEqual(privForeignCookie.status, 403, `Foreign Cookie GET private draft asset must be 403, got ${privForeignCookie.status}`);

    const orphanUnauth = await apiRequest('GET', `/uploads/${orphanFile}`);
    assert.strictEqual(orphanUnauth.status, 401, `Unauth GET unclassified upload must be 401, got ${orphanUnauth.status}`);

    const orphanTenantB = await apiRequest('GET', `/uploads/${orphanFile}`, null, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(orphanTenantB.status, 403, `Ordinary tenant GET unclassified upload must be 403, got ${orphanTenantB.status}`);

    // C4. Authorized owner byte-level reads via Bearer AND via HttpOnly session cookie
    const privOwnerBearer = await apiRequest('GET', `/uploads/${privFile}`, null, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(privOwnerBearer.status, 200);
    assert(privOwnerBearer.buf.equals(TINY_JPEG_BUF), 'Owner Bearer must receive exact private JPEG bytes');
    assert(/no-store/i.test(String(privOwnerBearer.headers['cache-control'] || '')), 'Private asset must set Cache-Control: private, no-store');

    const privOwnerCookie = await apiRequest('GET', `/uploads/${privFile}`, null, { Cookie: cookieA });
    assert.strictEqual(privOwnerCookie.status, 200);
    assert(privOwnerCookie.buf.equals(TINY_JPEG_BUF), 'Owner HttpOnly cookie must receive exact private JPEG bytes');

    // C5. Public demo asset & intentionally published project read + explicit allowlist verification
    const demoAssetPub = await apiRequest('GET', `/uploads/${demoFile}`);
    assert.strictEqual(demoAssetPub.status, 200);
    assert(demoAssetPub.buf.equals(TINY_JPEG_BUF));

    await db.mutate((d) => {
      const pA = d.projects.find(p => p.id === projectAId);
      pA.publishStatus = 'PUBLISHED';
      pA.isPublished = true;
    });
    const pubAssetRead = await apiRequest('GET', `/uploads/${privFile}`);
    assert.strictEqual(pubAssetRead.status, 200, `Published project asset must be publicly readable, got ${pubAssetRead.status}`);

    const pubProjRead = await apiRequest('GET', `/api/free-funnel/projects/${projectAId}`);
    assert.strictEqual(pubProjRead.status, 200);
    assert.strictEqual(pubProjRead.body.project.id, projectAId);
    assert.strictEqual(pubProjRead.body.project.internalSecretSentinel, undefined, 'Explicit allowlist must exclude arbitrary/private fields');
    assert.strictEqual(pubProjRead.body.project.claimProofHash, undefined, 'Explicit allowlist must exclude claimProofHash');
    assert.strictEqual(pubProjRead.body.project.editToken, undefined, 'Explicit allowlist must exclude editToken');
    assert.strictEqual(pubProjRead.body.project.accountId, undefined, 'Explicit allowlist must exclude accountId');
    assert.strictEqual(pubProjRead.body.project.organizationId, undefined, 'Explicit allowlist must exclude organizationId');
    assert.strictEqual(pubProjRead.body.project.contactEmail, undefined, 'Explicit allowlist must exclude contactEmail');

    // C6. Unpublish / revocation IMMEDIATELY re-locks byte-level & project public reads!
    const unpubRes = await apiRequest('POST', `/api/projects/${projectAId}/unpublish`, {}, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(unpubRes.status, 200, `Owner unpublish must succeed, got ${unpubRes.status}`);

    const revokedAssetUnauth = await apiRequest('GET', `/uploads/${privFile}`);
    assert.strictEqual(revokedAssetUnauth.status, 401, `Unpublished/revoked asset must immediately return 401 unauth, got ${revokedAssetUnauth.status}`);

    const revokedAssetForeign = await apiRequest('GET', `/uploads/${privFile}`, null, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(revokedAssetForeign.status, 403, `Unpublished/revoked asset must immediately return 403 foreign, got ${revokedAssetForeign.status}`);

    const revokedProjUnauth = await apiRequest('GET', `/api/free-funnel/projects/${projectAId}`);
    assert.strictEqual(revokedProjUnauth.status, 401, `Unpublished project read must immediately return 401, got ${revokedProjUnauth.status}`);

    const revokedAssetOwner = await apiRequest('GET', `/uploads/${privFile}`, null, { Cookie: cookieA });
    assert.strictEqual(revokedAssetOwner.status, 200, 'Owner must still be able to view unpublished draft asset');
    console.log('  [PASS] Test C: Private assets isolated at byte level, static root allowlisted, unpublish immediately revokes, public allowlist verified.');

    // ════════════════════════════════════════════════════════════════════════
    // TEST D: Server-Authoritative Panorama Identity on /api/projects/:id/tour/apply
    // ════════════════════════════════════════════════════════════════════════
    console.log('\nTest D: Server-authoritative panorama identity & mutual job<->candidate enforcement...');
    const job1Id = `job-v6-a1-${Date.now()}`;
    const cand1Id = `cand-v6-a1-${Date.now()}`;
    const job2Id = `job-v6-a2-${Date.now()}`;
    const cand2Id = `cand-v6-a2-${Date.now()}`;
    const jobBId = `job-v6-b1-${Date.now()}`;
    const candBId = `cand-v6-b1-${Date.now()}`;

    await db.mutate((d) => {
      d.panoramaJobs = d.panoramaJobs || [];
      d.spatialCandidates = d.spatialCandidates || [];
      d.panoramaJobs.push(
        { jobId: job1Id, projectId: projectAId, status: 'READY', candidateId: cand1Id, candidate: { candidateId: cand1Id, projectId: projectAId, stitchedPanoramaUrl: '/uploads/v6_pano_1.jpg' } },
        { jobId: job2Id, projectId: projectAId, status: 'READY', candidateId: cand2Id, candidate: { candidateId: cand2Id, projectId: projectAId, stitchedPanoramaUrl: '/uploads/v6_pano_2.jpg' } },
        { jobId: jobBId, projectId: projectBId, status: 'READY', candidateId: candBId, candidate: { candidateId: candBId, projectId: projectBId, stitchedPanoramaUrl: '/uploads/v6_pano_b.jpg' } }
      );
      d.spatialCandidates.push(
        { candidateId: cand1Id, projectId: projectAId, jobId: job1Id, status: 'READY', geometryValid: true, stitchedPanoramaUrl: '/uploads/v6_pano_1.jpg' },
        { candidateId: cand2Id, projectId: projectAId, jobId: job2Id, status: 'READY', geometryValid: true, stitchedPanoramaUrl: '/uploads/v6_pano_2.jpg' },
        { candidateId: candBId, projectId: projectBId, jobId: jobBId, status: 'READY', geometryValid: true, stitchedPanoramaUrl: '/uploads/v6_pano_b.jpg' }
      );
    });

    const tourCreate = await apiRequest('POST', `/api/projects/${projectAId}/tour`, { name: 'V6 Auth Identity Tour' }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(tourCreate.status, 200);
    const tourAId = tourCreate.body.tour.id;
    const vpCreate = await apiRequest('POST', `/api/projects/${projectAId}/tour/viewpoints`, {
      tourId: tourAId, name: 'Entrance', panoramaUrl: '/uploads/v6_pano_1.jpg'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(vpCreate.status, 200);

    // Baseline positive apply with authoritative pair (job1, cand1) — NO client URL/version supplied!
    const applyBaseline = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: tourAId,
      panoramaJobId: job1Id,
      panoramaCandidateId: cand1Id
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(applyBaseline.status, 200, `Baseline authoritative apply must succeed, got ${applyBaseline.status} ${applyBaseline.raw}`);
    assert.strictEqual(applyBaseline.body.project.activePanoramaVersionId, `pano-ver-${cand1Id}`);
    assert.strictEqual(applyBaseline.body.project.activePanoramaAssetUrl, '/uploads/v6_pano_1.jpg');
    assert.strictEqual(applyBaseline.body.project.activePanoramaJobId, job1Id);
    assert.strictEqual(applyBaseline.body.project.activePanoramaCandidateId, cand1Id);

    const assertBaselineUnchanged = (label) => {
      const p = db.getProject(projectAId);
      assert.strictEqual(p.activePanoramaVersionId, `pano-ver-${cand1Id}`, `${label}: activePanoramaVersionId mutated unexpectedly`);
      assert.strictEqual(p.activePanoramaAssetUrl, '/uploads/v6_pano_1.jpg', `${label}: activePanoramaAssetUrl mutated unexpectedly`);
      assert.strictEqual(p.activePanoramaJobId, job1Id, `${label}: activePanoramaJobId mutated unexpectedly`);
      assert.strictEqual(p.activePanoramaCandidateId, cand1Id, `${label}: activePanoramaCandidateId mutated unexpectedly`);
    };

    // D1. Client-only URL/version without server job/candidate reference -> 400
    const d1 = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: tourAId,
      panoramaVersionId: 'pano-ver-spoofed',
      stitchedPanoramaUrl: '/uploads/spoofed.jpg'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(d1.status, 400, `Client-only URL/version must be 400, got ${d1.status}`);
    assertBaselineUnchanged('D1');

    // D2. Same-project mismatched job & candidate (job1 + cand2) -> 409
    const d2 = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: tourAId,
      panoramaJobId: job1Id,
      panoramaCandidateId: cand2Id
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(d2.status, 409, `Mismatched job+candidate must be 409, got ${d2.status} ${d2.raw}`);
    assertBaselineUnchanged('D2');

    // D3. Valid pair + spoofed stitchedPanoramaUrl -> 409
    const d3 = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: tourAId,
      panoramaJobId: job2Id,
      panoramaCandidateId: cand2Id,
      stitchedPanoramaUrl: '/uploads/v6_pano_b.jpg'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(d3.status, 409, `Spoofed stitchedPanoramaUrl must be 409, got ${d3.status}`);
    assertBaselineUnchanged('D3');

    // D4. Valid pair + spoofed panoramaVersionId -> 409
    const d4 = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: tourAId,
      panoramaJobId: job2Id,
      panoramaCandidateId: cand2Id,
      panoramaVersionId: 'pano-ver-spoofed'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(d4.status, 409, `Spoofed panoramaVersionId must be 409, got ${d4.status}`);
    assertBaselineUnchanged('D4');

    // D5. Foreign project job/candidate -> 403 & missing candidate -> 404
    const d5Foreign = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: tourAId,
      panoramaJobId: jobBId,
      panoramaCandidateId: candBId
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(d5Foreign.status, 403, `Foreign job/candidate must be 403, got ${d5Foreign.status}`);
    assertBaselineUnchanged('D5-foreign');

    const d5Missing = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: tourAId,
      panoramaJobId: job2Id,
      panoramaCandidateId: 'cand-does-not-exist'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(d5Missing.status, 404, `Missing candidate must be 404, got ${d5Missing.status}`);
    assertBaselineUnchanged('D5-missing');

    // D6. Positive valid server-authoritative update to (job2, cand2) -> 200
    const d6Valid = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: tourAId,
      panoramaJobId: job2Id,
      panoramaCandidateId: cand2Id
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(d6Valid.status, 200);
    assert.strictEqual(d6Valid.body.project.activePanoramaVersionId, `pano-ver-${cand2Id}`);
    assert.strictEqual(d6Valid.body.project.activePanoramaAssetUrl, '/uploads/v6_pano_2.jpg');
    assert.strictEqual(d6Valid.body.project.activePanoramaJobId, job2Id);
    assert.strictEqual(d6Valid.body.project.activePanoramaCandidateId, cand2Id);
    console.log('  [PASS] Test D: Server-authoritative panorama identity enforced; all spoof/mismatch attempts rejected with unchanged persisted state.');

    console.log('\n=== ALL 4 ROUND 123 V6 FINAL SECURITY BOUNDARY TESTS PASSED (100%) ===');
  } catch (err) {
    exitCode = 1;
    console.error('\n[ROUND 123 V6 SECURITY SUITE FAILED]:', err);
  } finally {
    try { server.close(); } catch (e) {}
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (e) {}
    process.exit(exitCode);
  }
}

run();
