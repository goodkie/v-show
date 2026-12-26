/**
 * Round 123 P0 — FREE BOOTH Commercial Image Quality, Bystander Removal,
 * Wide Viewer, Pin Preservation, Revert & V7 Security Regression Suite
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const { spawn, execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const APP_BUILD = path.join(REPO_ROOT, 'virtual-tradeshow-commercial-v1', 'app_build');
const { classifyDetections, transformPinpointUv } = require(path.join(APP_BUILD, 'server', 'free_booth_quality_pipeline'));
const WORKER_PY = path.join(APP_BUILD, 'server', 'free_booth_mastering_worker.py');

function runPy(args) {
  const out = execFileSync('python', [WORKER_PY, ...args], { encoding: 'utf8', timeout: 60000 });
  const lines = out.trim().split(/\r?\n/).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

function httpRequest(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const isBuf = Buffer.isBuffer(body);
    const payload = isBuf ? body : (body !== null && body !== undefined ? JSON.stringify(body) : null);
    const reqHeaders = { ...headers };
    if (payload && !reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
    if (payload && !reqHeaders['Content-Length']) reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders }, (res) => {
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function buildMultipart(fields, fileField, filename, mime, fileBuf) {
  const boundary = '----vshowTestBoundary' + Date.now();
  const chunks = [];
  for (const [k, v] of Object.entries(fields || {})) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`));
  chunks.push(fileBuf);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks)
  };
}

async function main() {
  console.log('=== RUNNING ROUND 123 FREE BOOTH COMMERCIAL QUALITY TESTS ===\n');

  // ── TEST 1: Real Bystander vs Poster/Mannequin & Carried Bag Classification ──
  console.log('Test 1: Bystander classification + signage/mannequin preservation + carried bag linking');
  const classified = classifyDetections([
    // Standing foreground bystander
    { bbox: [100, 320, 230, 680], label: 'person', confidence: 0.89 },
    // Duplicate label for same bystander
    { bbox: [102, 322, 228, 678], label: 'visitor', confidence: 0.72 },
    // Tote bag held by foreground bystander (touching left leg)
    { bbox: [70, 520, 115, 620], label: 'tote bag', confidence: 0.65 },
    // Unattended display bag on booth shelf far away (MUST NOT be removed!)
    { bbox: [700, 360, 760, 420], label: 'bag', confidence: 0.70 },
    // Wall poster containing printed engineer portrait
    { bbox: [300, 260, 540, 420], label: 'poster', confidence: 0.84 },
    { bbox: [320, 275, 425, 415], label: 'person', confidence: 0.79 },
    // Display mannequin
    { bbox: [820, 300, 910, 560], label: 'mannequin', confidence: 0.88 },
    { bbox: [824, 305, 906, 555], label: 'person', confidence: 0.61 }
  ], 1344, 756);

  assert.strictEqual(classified.removeBoxes.length, 1, 'Only 1 real standing bystander should be marked for removal');
  assert.strictEqual(classified.carriedRemoveBoxes.length, 1, 'Only the bag touching the bystander should be marked for removal');
  assert.strictEqual(classified.preservedPeople.length, 2, 'Both poster portrait and mannequin must be preserved');
  console.log('  [PASS] Test 1: Real bystander + carried bag targeted; poster person, mannequin, and display merchandise preserved.\n');

  // ── TEST 2: OpenCV Worker Forensics, Commercial-Lock Mask Composite, Low-Res Warning & Pin Transform ──
  console.log('Test 2: OpenCV forensics, commercial-lock composite, low-res warning & honest Lanczos4 derivatives');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbq-test-'));
  try {
    // Synthesize a 1600x900 booth image + a 480x270 low-res image + mask + alternate inpaint via Python
    const synthScript = `
import cv2, numpy as np, os, sys
d = sys.argv[1]
# High-res 1600x900 synthetic booth with sharp vertical architectural lines & text
img = np.full((900, 1600, 3), (235, 232, 228), dtype=np.uint8)
cv2.rectangle(img, (0, 0), (1600, 180), (35, 38, 42), -1)
cv2.putText(img, "NOVA PRECISION ROBOTICS", (260, 115), cv2.FONT_HERSHEY_SIMPLEX, 2.2, (255,255,255), 5, cv2.LINE_AA)
for x in range(380, 1220, 90):
    cv2.line(img, (x, 180), (x, 760), (90, 95, 105), 3)
cv2.rectangle(img, (0, 760), (1600, 900), (140, 138, 134), -1)
cv2.imwrite(os.path.join(d, "booth_1600.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 95])

# Low-res 480x270 image
low = cv2.resize(img, (480, 270), interpolation=cv2.INTER_AREA)
cv2.imwrite(os.path.join(d, "booth_lowres.jpg"), low, [cv2.IMWRITE_JPEG_QUALITY, 75])

# Alternate inpaint (solid green tint) + binary mask on right-hand side only (x=1100..1300, y=400..750)
inp = img.copy()
inp[:, :] = (60, 190, 80)
cv2.imwrite(os.path.join(d, "inpaint.png"), inp)
mask = np.zeros((900, 1600), dtype=np.uint8)
cv2.rectangle(mask, (1100, 400), (1300, 750), 255, -1)
cv2.imwrite(os.path.join(d, "mask.png"), mask)
`;
    execFileSync('python', ['-c', synthScript, tmpDir], { stdio: 'ignore' });

    const fHi = runPy(['--mode', 'forensics', '--image', path.join(tmpDir, 'booth_1600.jpg')]);
    assert.strictEqual(fHi.width, 1600);
    assert.strictEqual(fHi.height, 900);
    assert.strictEqual(fHi.isLowResolution, false);

    const fLow = runPy(['--mode', 'forensics', '--image', path.join(tmpDir, 'booth_lowres.jpg')]);
    assert.strictEqual(fLow.width, 480);
    assert.strictEqual(fLow.height, 270);
    assert.strictEqual(fLow.isLowResolution, true, '480x270 must be flagged as low resolution');
    assert(fLow.warnings.length > 0, 'Low-res source must emit explicit honest quality warning');

    // Commercial-lock composite check: pixels outside mask (header text at y=50..150) MUST remain bit-for-bit original!
    const compPath = path.join(tmpDir, 'comp.png');
    runPy([
      '--mode', 'composite-only',
      '--original', path.join(tmpDir, 'booth_1600.jpg'),
      '--inpainted', path.join(tmpDir, 'inpaint.png'),
      '--mask', path.join(tmpDir, 'mask.png'),
      '--output', compPath
    ]);
    const lockCheck = execFileSync('python', ['-c', `
import cv2, numpy as np, json, sys
o = cv2.imread(sys.argv[1])
c = cv2.imread(sys.argv[2])
# Header signage outside mask (y=20..160, x=200..900)
diff_outside = float(np.mean(np.abs(o[20:160, 200:900].astype(float) - c[20:160, 200:900].astype(float))))
# Center of masked area (y=500..650, x=1150..1250) should match green inpaint (60, 190, 80)
mean_inside = c[500:650, 1150:1250].mean(axis=(0,1)).tolist()
print(json.dumps({"diffOutside": diff_outside, "meanInsideG": mean_inside[1]}))
`, path.join(tmpDir, 'booth_1600.jpg'), compPath], { encoding: 'utf8' });
    const lockObj = JSON.parse(lockCheck.trim());
    assert(lockObj.diffOutside < 2.5, `Header signage outside mask mutated! diff=${lockObj.diffOutside}`);
    assert(lockObj.meanInsideG > 170, `Masked region not updated by inpaint! G=${lockObj.meanInsideG}`);

    // Honest derivatives check (never upscales derivative larger than master!)
    const masterOut = runPy([
      '--mode', 'composite-and-master',
      '--original', path.join(tmpDir, 'booth_1600.jpg'),
      '--output-dir', tmpDir,
      '--base-name', 'honest_test'
    ]);
    assert.strictEqual(masterOut.masterDimensions.width, 1600);
    assert.strictEqual(masterOut.derivatives.desktop4k.width, 1600, 'Must NEVER falsely claim 3840 when master is 1600');
    assert.strictEqual(masterOut.derivatives.mobile1080p.width, 1600);

    // Pin transform check
    const identityUv = transformPinpointUv(0.35, 0.55, { applied: false });
    assert.strictEqual(identityUv.u, 0.35);
    assert.strictEqual(identityUv.v, 0.55);
    const shiftedUv = transformPinpointUv(0.5, 0.5, {
      applied: true,
      origW: 1000, origH: 500, cropW: 960, cropH: 480,
      affine2x3: [[1, 0, -20], [0, 1, -10]]
    });
    assert.strictEqual(shiftedUv.u, 0.5);
    assert.strictEqual(shiftedUv.v, 0.5);
    console.log('  [PASS] Test 2: Forensics, commercial-lock compositing, honest derivatives & pin transform verified.\n');

    // ── TEST 3: Live Local Server E2E (Ordinary FREE BOOTH, 0 tokens, AI unavailable warning, Reprocess, Revert, V7 Security) ──
    console.log('Test 3: Local Server E2E — ordinary FREE BOOTH, 0-token reprocess, revert, AI unavailable handling & V7 isolation');
    const dataDir = path.join(tmpDir, 'server_data');
    fs.mkdirSync(dataDir, { recursive: true });
    const serverPort = 43921;
    const qaSecret = 'qa-test-secret-r123-free-booth-quality-001';
    const srvProc = spawn('node', [path.join(APP_BUILD, 'server', 'index.js')], {
      cwd: APP_BUILD,
      env: {
        ...process.env,
        PORT: String(serverPort),
        DATA_DIR: dataDir,
        PREVIEW_QA_PROVISIONING_ENABLED: 'true',
        PREVIEW_QA_PROVISION_SECRET: qaSecret,
        REPLICATE_API_TOKEN: '', // Force provider unavailable path deterministically!
        FREE_BOOTH_DISABLE_LOCAL_ONNX: 'true',
        NODE_ENV: 'test'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    try {
      // Wait for server healthy (allow up to 30s on busy Windows filesystem)
      let healthy = false;
      for (let i = 0; i < 120; i++) {
        await new Promise(r => setTimeout(r, 250));
        try {
          const h = await httpRequest(serverPort, 'GET', '/api/build-info');
          if (h.status === 200) { healthy = true; break; }
        } catch (e) {}
      }
      assert.strictEqual(healthy, true, 'Local test server failed to start');

      // Provision 2 ordinary FREE BOOTH accounts (Owner A & Cross-Tenant B)
      const provA = await httpRequest(serverPort, 'POST', '/api/internal-qa/preview-tenants/provision', {
        email: 'fbq-owner-a@vshow-qa.invalid',
        password: 'StrongPassword!2026',
        displayName: 'Ordinary Owner A',
        businessName: 'Nova Precision Test'
      }, { 'x-preview-qa-secret': qaSecret });
      assert.strictEqual(provA.status, 201);
      const provB = await httpRequest(serverPort, 'POST', '/api/internal-qa/preview-tenants/provision', {
        email: 'fbq-tenant-b@vshow-qa.invalid',
        password: 'StrongPassword!2026',
        displayName: 'Foreign Tenant B',
        businessName: 'Foreign Booth B'
      }, { 'x-preview-qa-secret': qaSecret });
      assert.strictEqual(provB.status, 201);

      const loginA = await httpRequest(serverPort, 'POST', '/api/customer/auth/login', {
        email: 'fbq-owner-a@vshow-qa.invalid',
        password: 'StrongPassword!2026'
      });
      assert.strictEqual(loginA.status, 200);
      assert.strictEqual(loginA.body.account.entitlement, 'FREE BOOTH');
      const tokenA = loginA.body.token;

      const loginB = await httpRequest(serverPort, 'POST', '/api/customer/auth/login', {
        email: 'fbq-tenant-b@vshow-qa.invalid',
        password: 'StrongPassword!2026'
      });
      const tokenB = loginB.body.token;

      // Create ordinary FREE BOOTH
      const boothCreate = await httpRequest(serverPort, 'POST', '/api/customer/booths/create', {
        boothName: 'Nova Free Booth Test',
        companyName: 'Nova Precision Test'
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(boothCreate.status, 200);
      const projectId = boothCreate.body.booth.id;

      // Upload photo & run free-booth reprocess (with REPLICATE_API_TOKEN='' -> honest PROVIDER_UNAVAILABLE, 0 tokens!)
      const photoBuf = fs.readFileSync(path.join(tmpDir, 'booth_1600.jpg'));
      const mp = buildMultipart({ removePeople: 'true' }, 'photo', 'booth_1600.jpg', 'image/jpeg', photoBuf);
      const rep1 = await httpRequest(serverPort, 'POST', `/api/projects/${projectId}/free-booth/reprocess`, mp.body, {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': mp.contentType
      });
      assert.strictEqual(rep1.status, 200, `Reprocess failed: ${rep1.raw}`);
      assert.strictEqual(rep1.body.commercialTokensCharged, 0, 'FREE BOOTH baseline must charge 0 tokens');
      assert.strictEqual(rep1.body.includedInFreeBooth, true);
      assert.strictEqual(rep1.body.report.peopleRemoval.status, 'PROVIDER_UNAVAILABLE', 'Must honestly report PROVIDER_UNAVAILABLE when Replicate token missing');
      assert(rep1.body.report.qualityWarnings.length > 0, 'Must emit clear warning when AI cleanup unavailable');
      const origUrl = rep1.body.project.sourceAsset.originalUrl;
      const masterUrl = rep1.body.activeBackground.url;
      assert(origUrl && origUrl.startsWith('/uploads/'), 'Original upload must be retained');
      assert(masterUrl && masterUrl !== origUrl, 'Derived master must be separate from immutable original');

      // One-click reprocess from retained original (NO fresh upload!)
      const rep2 = await httpRequest(serverPort, 'POST', `/api/projects/${projectId}/free-booth/reprocess`, {
        removePeople: true
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(rep2.status, 200);
      assert.strictEqual(rep2.body.reprocessedFromRetainedOriginal, true);
      assert.strictEqual(rep2.body.project.sourceAsset.originalUrl, origUrl, 'Original URL must remain immutable after reprocess');

      // V7 Asset Ownership & Isolation checks on both original & derived master!
      assert.strictEqual((await httpRequest(serverPort, 'GET', masterUrl)).status, 401, 'Unauth GET master must be 401');
      assert.strictEqual((await httpRequest(serverPort, 'GET', masterUrl, null, { Authorization: `Bearer ${tokenB}` })).status, 403, 'Cross-tenant GET master must be 403');
      assert.strictEqual((await httpRequest(serverPort, 'GET', masterUrl, null, { Authorization: `Bearer ${tokenA}` })).status, 200, 'Owner GET master must be 200');

      // Cross-tenant mutation attempts MUST fail closed (403)
      assert.strictEqual((await httpRequest(serverPort, 'POST', `/api/projects/${projectId}/free-booth/reprocess`, {}, { Authorization: `Bearer ${tokenB}` })).status, 403);
      assert.strictEqual((await httpRequest(serverPort, 'POST', `/api/projects/${projectId}/free-booth/revert-original`, {}, { Authorization: `Bearer ${tokenB}` })).status, 403);
      assert.strictEqual((await httpRequest(serverPort, 'POST', `/api/projects/${projectId}/free-booth/select-version`, { versionId: 'bver-orig-init' }, { Authorization: `Bearer ${tokenB}` })).status, 403);

      // Revert to immutable original & toggle back cleanly!
      const rev = await httpRequest(serverPort, 'POST', `/api/projects/${projectId}/free-booth/revert-original`, {}, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(rev.status, 200);
      assert.strictEqual(rev.body.activeBackground.url, origUrl, 'Revert must restore exact immutable original');
      const sel = await httpRequest(serverPort, 'POST', `/api/projects/${projectId}/free-booth/select-version`, {
        versionId: rep2.body.activeBackground.versionId
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(sel.status, 200);
      assert.strictEqual(sel.body.activeBackground.url, rep2.body.activeBackground.url, 'Select-version must restore mastered version');
      console.log('  [PASS] Test 3: Server E2E free-booth reprocess, 0-token baseline, revert, AI-unavailable honesty & V7 401/403 isolation verified.\n');
    } finally {
      try { srvProc.kill(); } catch (e) {}
    }

    // ── TEST 4: Pinned ONNX Model Manifest & SHA-256 Integrity Verification ──
    console.log('Test 4: Pinned ONNX model revisions, licenses & SHA-256 checksum manifest');
    const onnxHealth = runPy(['--mode', 'local-onnx-health']);
    assert(onnxHealth.modelManifest, 'Must expose pinned modelManifest');
    for (const k of ['maskrcnn', 'mobilesam', 'lama', 'realesrgan']) {
      const m = onnxHealth.modelManifest[k];
      assert(m, `Missing modelManifest entry: ${k}`);
      assert(/^[0-9a-f]{40}$/i.test(m.revision), `Model ${k} must pin exact 40-char commit revision, got ${m.revision}`);
      assert(/^[0-9a-f]{64}$/i.test(m.sha256), `Model ${k} must pin exact 64-char SHA-256, got ${m.sha256}`);
      assert(!String(m.url).includes('/resolve/main/'), `Model ${k} URL must NOT use floating /resolve/main/`);
      assert(m.license && m.license.length > 0, `Model ${k} must declare SPDX license`);
    }
    assert(onnxHealth.modelManifest.mobilesam.extractedFiles?.encoder?.sha256?.length === 64, 'MobileSAM encoder SHA-256 must be pinned');
    assert(onnxHealth.modelManifest.mobilesam.extractedFiles?.decoder?.sha256?.length === 64, 'MobileSAM decoder SHA-256 must be pinned');
    console.log('  [PASS] Test 4: All 4 ONNX models pin exact 40-char revisions, 64-char SHA-256 checksums, and SPDX licenses.\n');

    // ── TEST 5: Client Wide Viewer, Clean Full-View Mode, Compact Non-Overlapping Pins & RI DIAG Opt-In ──
    console.log('Test 5: Client rectilinear wide viewer, Clean Full-View, compact pins, honest review badge & RI DIAG opt-in');
    const html = fs.readFileSync(path.join(APP_BUILD, 'client', 'index.html'), 'utf8');
    assert(html.includes("window.__PHOTO_VIEWER_PROJECTION_MODE__ = 'RECTILINEAR_WIDE'"), 'Must default single-photo FREE BOOTH to RECTILINEAR_WIDE');
    assert(html.includes('THREE.NoToneMapping'), 'Must use NoToneMapping for faithful commercial booth colors');
    assert(!html.includes('THREE.LinearMipMapLinearFilter'), 'Broken THREE.LinearMipMapLinearFilter typo must be completely eliminated');
    assert(html.includes('THREE.LinearMipmapLinearFilter'), 'Must use valid THREE.LinearMipmapLinearFilter');
    assert(html.includes('function loadBoothImageElement('), 'Must use cookie-safe image loader for V6/V7 private /uploads/*');
    assert(html.includes('id="freeBoothQualityBar"'), 'Must include reversible quality/reprocess bar');
    assert(html.includes('window.enterRectilinearCleanView = function'), 'Must provide Clean Full-View Mode enter controller');
    assert(html.includes('window.exitRectilinearCleanView = function'), 'Must provide Clean Full-View Mode exit controller');
    assert(html.includes('compact-pins-mode'), 'Must support compact non-overlapping mobile pin badges');
    assert(html.includes('viewer-pins-hidden'), 'Must support Hide/Reveal Pins toggle in Clean Full-View & inline mode');
    assert(html.includes('REVIEW RECOMMENDED · Occluded Fixture'), 'Must render honest occluded-fixture review badge when quality audit flags uncertain occlusion');
    assert(html.includes('this.isEnabled = !riExplicitOff && riExplicitOn;'), 'Default ordinary Preview path must NOT mount RI DIAG without explicit opt-in');
    console.log('  [PASS] Test 5: Client viewer, Clean Full-View, compact pins, honest review badge & RI DIAG opt-in verified.\n');

    // ── TEST 6: Pixel/Output-Based Small-Region Final-Master Audit & Foreground Product-Preservation Regression ──
    console.log('Test 6: Output-based small-region (<0.8%) final-master audit (catches degraded product/logo boundary; passes intact preserved boundary)');
    const auditFixtureScript = `
import cv2, numpy as np, os, sys
sys.path.insert(0, sys.argv[2])
import free_booth_mastering_worker as w

# 1. Verify asymmetric 0px-downward dilation kernel polarity directly
probe = np.zeros((32, 32), dtype=np.uint8)
probe[16, 16] = 255
dil_nd = cv2.dilate(probe, w._make_no_downward_kernel(5), iterations=1)
assert int(np.count_nonzero(dil_nd[17:, :])) == 0, "no-downward kernel leaked downward"
assert int(np.count_nonzero(dil_nd[11:16, 16])) == 5, "no-downward kernel failed upward"

d = sys.argv[1]
H, W = 900, 1600
# Crisp synthetic booth with realistic fine photographic wall grain & vertical exhibition slats behind a bright white cabinet + "DOBOT" logo + white robot arm
rng = np.random.default_rng(42)
wall_bg = np.clip(188.0 + rng.normal(0, 6.5, (H, W, 3)), 0, 255).astype(np.uint8)
for x in range(0, W, 16):
    cv2.line(wall_bg, (x, 0), (x, H), (142, 146, 152), 2)
orig = wall_bg.copy()
# Small 0.44% dark bystander standing behind the foreground cabinet & robot arm (x=180..260, y=440..520 -> 80x80 = 6400px = 0.444%!)
cv2.rectangle(orig, (180, 440), (260, 520), (25, 25, 30), -1)
# Bright foreground white cabinet directly below bystander (y=520..820) with sharp edge + logo + robot arm joint right at boundary!
cv2.rectangle(orig, (140, 520), (420, 820), (242, 244, 246), -1)
cv2.rectangle(orig, (140, 520), (420, 525), (125, 130, 138), -1)
cv2.putText(orig, "DOBOT", (175, 585), cv2.FONT_HERSHEY_SIMPLEX, 1.5, (25, 45, 95), 4, cv2.LINE_AA)
# Foreground robot arm rising directly adjacent to bystander (x=260..320, y=430..535)
cv2.rectangle(orig, (260, 430), (315, 535), (235, 238, 242), -1)
cv2.rectangle(orig, (260, 430), (315, 535), (90, 95, 105), 3)
cv2.circle(orig, (288, 475), 18, (80, 90, 110), 4)
cv2.imwrite(os.path.join(d, "prod_orig.png"), orig)

# Mask covers ONLY the small 0.44% bystander region (well below the legacy 0.8% blind spot!)
mask = np.zeros((H, W), dtype=np.uint8)
cv2.rectangle(mask, (180, 440), (260, 520), 255, -1)
cv2.imwrite(os.path.join(d, "prod_mask.png"), mask)

fg_prot = np.zeros((H, W), dtype=np.uint8)
cv2.rectangle(fg_prot, (140, 520), (420, 820), 255, -1)
cv2.rectangle(fg_prot, (260, 430), (315, 535), 255, -1)
cv2.imwrite(os.path.join(d, "prod_fg_protect.png"), fg_prot)

# CASE A: Intact clean 2x mastered output (strictly replaces inside mask with true textured wall background; zero bleed onto cabinet/robot arm!)
clean = orig.copy()
clean[440:520, 180:260] = wall_bg[440:520, 180:260]
clean_2x = cv2.resize(clean, (W * 2, H * 2), interpolation=cv2.INTER_LANCZOS4)
cv2.imwrite(os.path.join(d, "prod_master_clean_2x.jpg"), clean_2x, [cv2.IMWRITE_JPEG_QUALITY, 94])

# CASE B: Degraded 2x mastered output simulating V2 outward feathering / contact-shadow bleed onto cabinet rim & robot arm!
degraded = clean.copy()
# Smear/darken 6px band directly outside mask onto foreground cabinet top & adjacent robot arm edge
degraded[520:528, 175:266] = (165, 165, 168)
degraded[438:524, 260:268] = (150, 152, 156)
degraded[435:532, 172:274] = cv2.GaussianBlur(degraded[435:532, 172:274], (9, 9), 2.5)
degraded_2x = cv2.resize(degraded, (W * 2, H * 2), interpolation=cv2.INTER_LANCZOS4)
cv2.imwrite(os.path.join(d, "prod_master_degraded_2x.jpg"), degraded_2x, [cv2.IMWRITE_JPEG_QUALITY, 94])
`;
    execFileSync('python', ['-c', auditFixtureScript, tmpDir, path.join(APP_BUILD, 'server')], { stdio: 'inherit' });

    const audDegraded = runPy([
      '--mode', 'audit-final-master',
      '--original', path.join(tmpDir, 'prod_orig.png'),
      '--master', path.join(tmpDir, 'prod_master_degraded_2x.jpg'),
      '--mask', path.join(tmpDir, 'prod_mask.png'),
      '--fg-protect', path.join(tmpDir, 'prod_fg_protect.png')
    ]);
    assert.strictEqual(audDegraded.auditedOnFinalMaster, true, 'Audit must confirm evaluation on final delivered master');
    assert.strictEqual(audDegraded.regionCount, 1, 'Small 0.44% altered region MUST NOT be skipped by area blind spot');
    assert(audDegraded.regions[0].areaPercent < 0.8, `Expected small region <0.8%, got ${audDegraded.regions[0].areaPercent}%`);
    assert.strictEqual(audDegraded.overallVerdict, 'PRODUCT_BOUNDARY_REVIEW_RECOMMENDED', `Degraded product/robot boundary MUST flag AMBER, got ${audDegraded.overallVerdict}`);
    assert.strictEqual(audDegraded.flaggedRegionCount, 1);
    assert.strictEqual(audDegraded.regions[0].verdict, 'PRODUCT_BOUNDARY_REVIEW_NEEDED');

    const audClean = runPy([
      '--mode', 'audit-final-master',
      '--original', path.join(tmpDir, 'prod_orig.png'),
      '--master', path.join(tmpDir, 'prod_master_clean_2x.jpg'),
      '--mask', path.join(tmpDir, 'prod_mask.png'),
      '--fg-protect', path.join(tmpDir, 'prod_fg_protect.png')
    ]);
    assert.strictEqual(audClean.auditedOnFinalMaster, true);
    assert.strictEqual(audClean.regionCount, 1);
    assert.strictEqual(audClean.overallVerdict, 'COMMERCIAL_CLEAN', `Intact preserved product/robot boundary MUST pass GREEN, got ${audClean.overallVerdict}`);
    assert.strictEqual(audClean.flaggedRegionCount, 0);
    assert.strictEqual(audClean.regions[0].fgOverlapPx, 0);
    assert(audClean.regions[0].fgBoundaryCorr >= 0.990, `Expected intact fgBoundaryCorr >= 0.990, got ${audClean.regions[0].fgBoundaryCorr}`);
    console.log(`  [PASS] Test 6: Small-region (${audDegraded.regions[0].areaPercent}%) final-master audit caught degraded product edge (${audDegraded.overallVerdict}, fgRet=${audDegraded.regions[0].fgBoundaryEdgeRetention}, corr=${audDegraded.regions[0].fgBoundaryCorr}) and passed intact boundary (${audClean.overallVerdict}, fgRet=${audClean.regions[0].fgBoundaryEdgeRetention}, corr=${audClean.regions[0].fgBoundaryCorr}).\n`);

    console.log('=== ALL 6 ROUND 123 FREE BOOTH COMMERCIAL QUALITY TESTS PASSED ===');
  } finally {
    await new Promise(r => setTimeout(r, 300));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
}

main().catch(err => {
  console.error('FREE BOOTH QUALITY TEST FAILED:', err && err.stack ? err.stack : err);
  process.exit(1);
});
