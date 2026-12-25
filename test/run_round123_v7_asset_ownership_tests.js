/**
 * Round 123 V7 — Asset Ownership Provenance Closure Regression Suite
 *
 * Covers ChatGPT Directive #8057588930 (ROUND123-VIEWER-REPAIR-V7 — ASSET OWNERSHIP CLOSURE ONLY):
 *   1. Conflicting foreign /uploads/* references via normal viewpoint create/update
 *      (including published foreign project!) and defense-in-depth read denial even if metadata conflicts.
 *   2. Conflicting foreign & unregistered legacy/orphan /uploads/* references via writable product,
 *      pinpoint & upgrade-experience URL fields — rejected with zero state mutation.
 *   3. Immutable viewpoint identity/tour/project association & immutable asset provenance registration
 *      (no reassignment to foreign project, foreign account, or public demo sandbox).
 *   4. Public demo sandbox isolation vs genuine demo provenance, legitimate own references,
 *      actual-owner affirmative publish (excluding unreferenced private assets), and immediate unpublish re-lock.
 *
 * Runs against an isolated ephemeral local server + temporary DATA_DIR (zero live/customer data touched).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');

const PORT = 34143;
const BASE_ORIGIN = `http://127.0.0.1:${PORT}`;
const QA_SECRET = 'r123v7_local_ephemeral_secret_' + crypto.randomBytes(12).toString('hex');
const TINY_JPEG_BUF = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9
]);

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
  throw new Error('Isolated V7 asset ownership test server failed to start');
}

async function run() {
  console.log('=== RUNNING ROUND 123 V7 ASSET OWNERSHIP PROVENANCE CLOSURE SUITE ===');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'vshow_r123v7_own_'));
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

  const { server, db } = require('../virtual-tradeshow-commercial-v1/app_build/server/index');

  let exitCode = 0;
  try {
    await waitForServerReady();

    // Provision two isolated ordinary synthetic tenants (A & B)
    const suffix = Date.now();
    const emailA = `v7-own-a-${suffix}@vshow-qa.invalid`;
    const emailB = `v7-own-b-${suffix}@vshow-qa.invalid`;
    const pwd = 'V7AssetOwnership!2026';

    const provA = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: emailA, password: pwd, displayName: 'V7 Tenant A', businessName: 'V7 Booth A'
    }, { 'x-preview-qa-secret': QA_SECRET });
    const provB = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
      email: emailB, password: pwd, displayName: 'V7 Tenant B', businessName: 'V7 Booth B'
    }, { 'x-preview-qa-secret': QA_SECRET });
    assert.strictEqual(provA.status, 201);
    assert.strictEqual(provB.status, 201);

    const loginA = await apiRequest('POST', '/api/customer/auth/login', { email: emailA, password: pwd });
    const loginB = await apiRequest('POST', '/api/customer/auth/login', { email: emailB, password: pwd });
    assert.strictEqual(loginA.status, 200);
    assert.strictEqual(loginB.status, 200);
    const tokenA = loginA.body.token;
    const tokenB = loginB.body.token;
    const cookieA = extractSessionCookie(loginA.headers);
    const cookieB = extractSessionCookie(loginB.headers);
    const accA = loginA.body.account.id;
    const accB = loginB.body.account.id;

    const boothA = await apiRequest('POST', '/api/customer/booths/create', { boothName: 'V7 Booth A', companyName: 'Tenant A' }, { Authorization: `Bearer ${tokenA}` });
    const boothB = await apiRequest('POST', '/api/customer/booths/create', { boothName: 'V7 Booth B', companyName: 'Tenant B' }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(boothA.status, 200);
    assert.strictEqual(boothB.status, 200);
    const projA = boothA.body.booth.id;
    const projB = boothB.body.booth.id;

    // Create synthetic upload files on isolated temp disk
    const uploadsDir = path.join(tmpData, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    const privFileA = 'v7_priv_owner_a.jpg';
    const privFileAUnpub = 'v7_priv_owner_a_unreferenced.jpg';
    const legacyUnregFile = 'v7_legacy_unregistered.jpg';
    const demoGenuineFile = 'v7_genuine_demo_sandbox.jpg';
    fs.writeFileSync(path.join(uploadsDir, privFileA), TINY_JPEG_BUF);
    fs.writeFileSync(path.join(uploadsDir, privFileAUnpub), TINY_JPEG_BUF);
    fs.writeFileSync(path.join(uploadsDir, legacyUnregFile), TINY_JPEG_BUF);
    fs.writeFileSync(path.join(uploadsDir, demoGenuineFile), TINY_JPEG_BUF);

    const privUrlA = `/uploads/${privFileA}`;
    const privUrlAUnpub = `/uploads/${privFileAUnpub}`;
    const legacyUrl = `/uploads/${legacyUnregFile}`;
    const demoUrl = `/uploads/${demoGenuineFile}`;

    // Register authoritative immutable server provenance
    const regA = await db.registerUploadAsset(privFileA, { projectId: projA, accountId: accA, kind: 'PANORAMA_OUTPUT' });
    assert(regA.assetId && regA.assetId.startsWith('ast-'), 'Server provenance must mint canonical assetId');
    await db.registerUploadAsset(privFileAUnpub, { projectId: projA, accountId: accA, kind: 'PANORAMA_OUTPUT' });
    await db.registerUploadAsset(demoGenuineFile, { projectId: 'prj-free-b0c6f3ea', accountId: null, isPublicDemo: true, kind: 'DEMO_SANDBOX' });

    // Create tours & baseline viewpoints for A and B
    const tourARes = await apiRequest('POST', `/api/projects/${projA}/tour`, { name: 'Tour A' }, { Authorization: `Bearer ${tokenA}` });
    const tourBRes = await apiRequest('POST', `/api/projects/${projB}/tour`, { name: 'Tour B' }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(tourARes.status, 200);
    assert.strictEqual(tourBRes.status, 200);
    const tourA = tourARes.body.tour.id;
    const tourB = tourBRes.body.tour.id;

    const vpARes = await apiRequest('POST', `/api/projects/${projA}/tour/viewpoints`, {
      tourId: tourA, name: 'Entrance A', panoramaUrl: privUrlA
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(vpARes.status, 200, `Owner referencing own asset in viewpoint must succeed: ${vpARes.status} ${vpARes.raw}`);
    const vpA = vpARes.body.viewpoint.id;

    const vpBRes = await apiRequest('POST', `/api/projects/${projB}/tour/viewpoints`, {
      tourId: tourB, name: 'Entrance B'
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(vpBRes.status, 200);
    const vpB = vpBRes.body.viewpoint.id;

    // ════════════════════════════════════════════════════════════════════════
    // TEST 1: Conflicting Foreign Asset References via Viewpoint Create/Update
    // ════════════════════════════════════════════════════════════════════════
    console.log('\nTest 1: Conflicting foreign asset references via viewpoint create/update & published foreign project...');
    // Even if Tenant B's Project B is PUBLISHED, Tenant B CANNOT attach Tenant A's private asset!
    await db.mutate((d) => {
      const pB = d.projects.find(p => p.id === projB);
      pB.publishStatus = 'PUBLISHED';
      pB.isPublished = true;
    });

    const vpCountBBefore = db.getViewpointsForTour(tourB).length;

    // 1A. Create viewpoint on B referencing A's private upload (top-level & nested panorama fields)
    const badCreate1 = await apiRequest('POST', `/api/projects/${projB}/tour/viewpoints`, {
      tourId: tourB, name: 'Steal A Top', panoramaUrl: privUrlA
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(badCreate1.status, 403, `Foreign panoramaUrl in createViewpoint must be 403, got ${badCreate1.status}`);
    assert.strictEqual(badCreate1.body.code, 'FOREIGN_ASSET_REFERENCE_FORBIDDEN');

    const badCreate2 = await apiRequest('POST', `/api/projects/${projB}/tour/viewpoints`, {
      tourId: tourB, name: 'Steal A Nested', panorama: { url: privUrlA }
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(badCreate2.status, 403, `Foreign panorama.url in createViewpoint must be 403, got ${badCreate2.status}`);

    const badCreate3 = await apiRequest('POST', `/api/projects/${projB}/tour/viewpoints`, {
      tourId: tourB, name: 'Steal A Preview', panorama: { previewUrl: privUrlA }
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(badCreate3.status, 403, `Foreign panorama.previewUrl in createViewpoint must be 403, got ${badCreate3.status}`);

    // Unregistered legacy/orphan file reference must ALSO be rejected fail-closed!
    const badCreateLegacy = await apiRequest('POST', `/api/projects/${projB}/tour/viewpoints`, {
      tourId: tourB, name: 'Grab Legacy', panoramaUrl: legacyUrl
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(badCreateLegacy.status, 403, `Unregistered legacy asset ref in createViewpoint must be 403, got ${badCreateLegacy.status}`);
    assert.strictEqual(db.getViewpointsForTour(tourB).length, vpCountBBefore, 'Rejected createViewpoint calls must leave Tour B viewpoints unchanged');

    // 1B. Update existing viewpoint B referencing A's private upload
    const badUpdate1 = await apiRequest('PUT', `/api/projects/${projB}/tour/viewpoints/${vpB}`, {
      panoramaUrl: privUrlA
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(badUpdate1.status, 403, `Foreign panoramaUrl in updateViewpoint must be 403, got ${badUpdate1.status}`);

    const badUpdate2 = await apiRequest('PUT', `/api/projects/${projB}/tour/viewpoints/${vpB}`, {
      panorama: { url: privUrlA, previewUrl: privUrlA }
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(badUpdate2.status, 403, `Foreign nested panorama URL in updateViewpoint must be 403, got ${badUpdate2.status}`);
    assert.strictEqual(db.getViewpointById(vpB).panoramaUrl, null, 'vpB.panoramaUrl must remain unchanged after rejected update');

    // 1C. Defense-in-depth: EVEN IF conflicting writable references existed in published Project B or Demo metadata,
    // /uploads delivery relies SOLELY on immutable provenance and MUST STILL DENY unauth (401) and Tenant B (403)!
    await db.mutate((d) => {
      const pB = d.projects.find(p => p.id === projB);
      pB.photoUrl = privUrlA;
      pB.activePanoramaAssetUrl = privUrlA;
      const vpObjB = d.viewpoints.find(v => v.id === vpB);
      vpObjB.panoramaUrl = privUrlA;
      const demoProj = d.projects.find(p => p.id === 'prj-free-b0c6f3ea');
      if (demoProj) demoProj.photoUrl = privUrlA;
    });

    assert.strictEqual((await apiRequest('GET', privUrlA)).status, 401, 'Conflicting published/demo metadata must NEVER make private asset A public');
    assert.strictEqual((await apiRequest('GET', privUrlA, null, { Authorization: `Bearer ${tokenB}` })).status, 403, 'Conflicting foreign metadata must NEVER grant Tenant B Bearer read');
    assert.strictEqual((await apiRequest('GET', privUrlA, null, { Cookie: cookieB })).status, 403, 'Conflicting foreign metadata must NEVER grant Tenant B Cookie read');
    // Actual owner A still reads seamlessly via both Bearer and Cookie
    assert.strictEqual((await apiRequest('GET', privUrlA, null, { Authorization: `Bearer ${tokenA}` })).status, 200);
    assert.strictEqual((await apiRequest('GET', privUrlA, null, { Cookie: cookieA })).status, 200);

    // Clean up injected defense-in-depth conflict
    await db.mutate((d) => {
      const pB = d.projects.find(p => p.id === projB);
      pB.photoUrl = null;
      pB.activePanoramaAssetUrl = null;
      const vpObjB = d.viewpoints.find(v => v.id === vpB);
      vpObjB.panoramaUrl = null;
      const demoProj = d.projects.find(p => p.id === 'prj-free-b0c6f3ea');
      if (demoProj) demoProj.photoUrl = demoUrl;
    });
    console.log('  [PASS] Test 1: Foreign viewpoint refs blocked (403) & conflicting writable metadata never expands /uploads read permissions.');

    // ════════════════════════════════════════════════════════════════════════
    // TEST 2: Conflicting Foreign & Unregistered Refs via Writable Product/Pinpoint/Upgrade Routes
    // ════════════════════════════════════════════════════════════════════════
    console.log('\nTest 2: Foreign & unregistered asset refs blocked on products, pinpoints & upgrade-experience...');
    const prodForeignPost = await apiRequest('POST', `/api/projects/${projB}/products`, {
      slotIndex: 1, name: 'Foreign Image Prod', imageUrl: privUrlA
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(prodForeignPost.status, 403, `POST /products with foreign imageUrl must be 403, got ${prodForeignPost.status}`);

    const prodLegacyPut = await apiRequest('PUT', `/api/projects/${projB}/products/1`, {
      name: 'Legacy Image Prod', imageUrl: legacyUrl
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(prodLegacyPut.status, 403, `PUT /products with unregistered legacy imageUrl must be 403, got ${prodLegacyPut.status}`);

    const pinForeign = await apiRequest('POST', `/api/free-funnel/projects/${projB}/pinpoints`, {
      slotIndex: 1, productName: 'Steal Pin', imageUrl: privUrlA
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(pinForeign.status, 403, `POST /pinpoints with foreign imageUrl must be 403, got ${pinForeign.status}`);

    const pinUnauth = await apiRequest('POST', `/api/free-funnel/projects/${projB}/pinpoints`, {
      slotIndex: 1, productName: 'Unauth Pin', imageUrl: privUrlA
    });
    assert.strictEqual(pinUnauth.status, 401, `Unauth POST /pinpoints must be 401, got ${pinUnauth.status}`);

    const upgForeign = await apiRequest('POST', `/api/projects/${projB}/upgrade-experience`, {
      targetExperience: 'PHOTO_IMMERSIVE', panoramaUrl: privUrlA
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(upgForeign.status, 403, `POST /upgrade-experience with foreign panoramaUrl must be 403, got ${upgForeign.status}`);

    const upgUnauth = await apiRequest('POST', `/api/projects/${projB}/upgrade-experience`, {
      targetExperience: 'PHOTO_IMMERSIVE', panoramaUrl: privUrlA
    });
    assert.strictEqual(upgUnauth.status, 401, `Unauth POST /upgrade-experience must be 401, got ${upgUnauth.status}`);

    // Unregistered legacy file remains fail-closed
    assert.strictEqual((await apiRequest('GET', legacyUrl)).status, 401);
    assert.strictEqual((await apiRequest('GET', legacyUrl, null, { Authorization: `Bearer ${tokenB}` })).status, 403);
    assert.strictEqual((await apiRequest('GET', legacyUrl, null, { Authorization: `Bearer ${tokenA}` })).status, 403);

    // Owner A referencing own asset on product/upgrade succeeds cleanly
    const ownUpg = await apiRequest('POST', `/api/projects/${projA}/upgrade-experience`, {
      targetExperience: 'PHOTO_IMMERSIVE', panoramaUrl: privUrlA
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(ownUpg.status, 200, `Owner referencing own asset in upgrade-experience must succeed, got ${ownUpg.status}`);
    console.log('  [PASS] Test 2: Foreign & unregistered /uploads refs blocked across products, pinpoints & upgrade-experience; legacy files fail closed.');

    // ════════════════════════════════════════════════════════════════════════
    // TEST 3: Immutable Viewpoint Identity/Tour/Project & Immutable Asset Registration
    // ════════════════════════════════════════════════════════════════════════
    console.log('\nTest 3: Immutable viewpoint identity/tour/project & immutable asset provenance registration...');
    // 3A. Attempt to overwrite viewpoint id, tourId, or projectId via PUT /viewpoints/:vpId
    const immutId = await apiRequest('PUT', `/api/projects/${projB}/tour/viewpoints/${vpB}`, {
      id: vpA, name: 'Hijack ID'
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(immutId.status, 403, `Overwriting viewpoint id must be 403, got ${immutId.status}`);
    assert.strictEqual(immutId.body.code, 'IMMUTABLE_VIEWPOINT_IDENTITY');

    const immutTour = await apiRequest('PUT', `/api/projects/${projB}/tour/viewpoints/${vpB}`, {
      tourId: tourA, name: 'Rebind Tour A'
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(immutTour.status, 403, `Rebinding viewpoint tourId must be 403, got ${immutTour.status}`);
    assert.strictEqual(immutTour.body.code, 'IMMUTABLE_VIEWPOINT_TOUR_ASSOCIATION');

    const immutProj = await apiRequest('PUT', `/api/projects/${projB}/tour/viewpoints/${vpB}`, {
      projectId: projA, name: 'Rebind Proj A'
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(immutProj.status, 403, `Rebinding viewpoint projectId must be 403, got ${immutProj.status}`);

    // Colliding viewpoint id on create must be rejected 409 without overwriting vpA
    const collideCreate = await apiRequest('POST', `/api/projects/${projB}/tour/viewpoints`, {
      id: vpA, tourId: tourB, name: 'Collide vpA'
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(collideCreate.status, 409, `Colliding viewpoint id on create must be 409, got ${collideCreate.status}`);

    // Verify arbitrary unknown fields do not persist on valid viewpoint update
    const validUpdateB = await apiRequest('PUT', `/api/projects/${projB}/tour/viewpoints/${vpB}`, {
      name: 'Entrance B Updated', injectedOwnerField: 'evil'
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(validUpdateB.status, 200);
    const vpBAfter = db.getViewpointById(vpB);
    assert.strictEqual(vpBAfter.id, vpB);
    assert.strictEqual(vpBAfter.tourId, tourB);
    assert.strictEqual(vpBAfter.name, 'Entrance B Updated');
    assert.strictEqual(vpBAfter.injectedOwnerField, undefined, 'Allowlisted updateViewpoint must drop unknown fields');
    assert.strictEqual(db.getViewpointById(vpA).tourId, tourA, 'vpA must remain untouched on Tour A');

    // 3B. Immutable asset provenance registration (cannot reassign projectId, accountId, or promote to public demo!)
    let reassignProjErr = null;
    try {
      await db.registerUploadAsset(privFileA, { projectId: projB, accountId: accB });
    } catch (e) { reassignProjErr = e; }
    assert(reassignProjErr && reassignProjErr.status === 409 && reassignProjErr.code === 'ASSET_OWNERSHIP_IMMUTABLE',
      `Reassigning asset projectId must fail 409 ASSET_OWNERSHIP_IMMUTABLE, got ${reassignProjErr}`);

    let promoteDemoErr = null;
    try {
      await db.registerUploadAsset(privFileA, { projectId: projA, isPublicDemo: true });
    } catch (e) { promoteDemoErr = e; }
    assert(promoteDemoErr && promoteDemoErr.status === 409 && promoteDemoErr.code === 'ASSET_OWNERSHIP_IMMUTABLE',
      `Promoting private asset to public demo must fail 409 ASSET_OWNERSHIP_IMMUTABLE, got ${promoteDemoErr}`);

    let fakeDemoRegErr = null;
    try {
      await db.registerUploadAsset('v7_fake_demo.jpg', { projectId: projB, isPublicDemo: true });
    } catch (e) { fakeDemoRegErr = e; }
    assert(fakeDemoRegErr && fakeDemoRegErr.status === 403 && fakeDemoRegErr.code === 'INVALID_DEMO_ASSET_ASSIGNMENT',
      `Registering non-demo project asset as public demo must fail 403, got ${fakeDemoRegErr}`);

    const metaAfter = db.getUploadAssetMeta(privFileA);
    assert.strictEqual(metaAfter.projectId, projA);
    assert.strictEqual(metaAfter.accountId, accA);
    assert.strictEqual(metaAfter.isPublicDemo, false);
    console.log('  [PASS] Test 3: Viewpoint identity/tour/project immutable; asset provenance registration strictly immutable.');

    // ════════════════════════════════════════════════════════════════════════
    // TEST 4: Demo Sandbox Isolation, Affirmative Owner Publish & Unpublish Revocation
    // ════════════════════════════════════════════════════════════════════════
    console.log('\nTest 4: Demo sandbox isolation, affirmative owner publish (excluding unreferenced private assets) & unpublish revocation...');
    // Demo sandbox attempting to reference Tenant A's private asset -> 403
    const demoTourRes = await apiRequest('POST', '/api/projects/prj-free-b0c6f3ea/tour', { name: 'Demo Tour' }, { 'x-guided-public-demo': '1' });
    assert.strictEqual(demoTourRes.status, 200);
    const demoForeignVp = await apiRequest('POST', '/api/projects/prj-free-b0c6f3ea/tour/viewpoints', {
      tourId: demoTourRes.body.tour.id, name: 'Demo Steal A', panoramaUrl: privUrlA
    }, { 'x-guided-public-demo': '1' });
    assert.strictEqual(demoForeignVp.status, 403, `Demo sandbox referencing private Tenant A asset must be 403, got ${demoForeignVp.status}`);

    // Genuine demo asset is publicly readable (200)
    const demoRead = await apiRequest('GET', demoUrl);
    assert.strictEqual(demoRead.status, 200);
    assert(demoRead.buf.equals(TINY_JPEG_BUF));

    // Affirmative publish by actual Owner A: privUrlA is referenced on A (published -> 200 public),
    // while privUrlAUnpub is owned by A but NOT affirmatively published -> MUST STAY PRIVATE (401/403)!
    await db.mutate((d) => {
      const pA = d.projects.find(p => p.id === projA);
      pA.activePanoramaAssetUrl = privUrlA;
      pA.photoUrl = privUrlA;
      pA.publishStatus = 'PUBLISHED';
      pA.isPublished = true;
    });
    const pubOwnerAssetRead = await apiRequest('GET', privUrlA);
    assert.strictEqual(pubOwnerAssetRead.status, 200, `Affirmatively published owner asset must return 200, got ${pubOwnerAssetRead.status}`);
    assert.strictEqual((await apiRequest('GET', privUrlAUnpub)).status, 401, 'Unreferenced private asset on published project must remain 401 unauth');
    assert.strictEqual((await apiRequest('GET', privUrlAUnpub, null, { Authorization: `Bearer ${tokenB}` })).status, 403, 'Unreferenced private asset on published project must remain 403 foreign');
    assert.strictEqual((await apiRequest('GET', privUrlAUnpub, null, { Cookie: cookieA })).status, 200, 'Owner must still read own unreferenced private asset');

    // Unpublish by Owner A immediately revokes public access to privUrlA
    const unpubA = await apiRequest('POST', `/api/projects/${projA}/unpublish`, {}, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(unpubA.status, 200);
    assert.strictEqual((await apiRequest('GET', privUrlA)).status, 401, 'Unpublished owner asset must immediately return 401 unauth');
    assert.strictEqual((await apiRequest('GET', privUrlA, null, { Authorization: `Bearer ${tokenB}` })).status, 403, 'Unpublished owner asset must immediately return 403 foreign');
    const ownerAfterUnpub = await apiRequest('GET', privUrlA, null, { Cookie: cookieA });
    assert.strictEqual(ownerAfterUnpub.status, 200, 'Owner must still decode own unpublished draft via HttpOnly cookie');
    assert(/no-store/i.test(String(ownerAfterUnpub.headers['cache-control'] || '')), 'Private owner response must set Cache-Control: private, no-store');
    console.log('  [PASS] Test 4: Genuine demo public, affirmative owner publish scoped strictly, unpublish immediately re-locks.');

    console.log('\n=== ALL 4 ROUND 123 V7 ASSET OWNERSHIP PROVENANCE TESTS PASSED (100%) ===');
  } catch (err) {
    exitCode = 1;
    console.error('\n[ROUND 123 V7 ASSET OWNERSHIP SUITE FAILED]:', err);
  } finally {
    try { server.close(); } catch (e) {}
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (e) {}
    process.exit(exitCode);
  }
}

run();
