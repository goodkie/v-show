/**
 * Round 125 — Single-Photo Real 3D Depth-Parallax, Horizon Leveling & Optimal 3D Distance Tests
 *   D1  Horizon leveling on synthetic tilted (+4.2°) 4000x2250 architectural booth image (zero black corners)
 *   D2  3D depth map generation & optimal distance framing (AI Depth Anything V2 if cached or honest STRUCTURAL_ESTIMATED)
 *   D3  Client 3D ShaderMaterial, depth-anchored pin Z projection, orbit/toggle/strength helpers & 360° untouched
 *   D4  Server V7 ownership registration of _depth.png + spatial3d metadata persistence
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { execFileSync } = require('child_process');

const APP_ROOT = path.resolve(__dirname, '../virtual-tradeshow-commercial-v1/app_build');
const WORKER_PY = path.join(APP_ROOT, 'server', 'free_booth_mastering_worker.py');
const INDEX_HTML = path.join(APP_ROOT, 'client', 'index.html');
const PIPELINE_JS = path.join(APP_ROOT, 'server', 'free_booth_quality_pipeline.js');
const INDEX_JS = path.join(APP_ROOT, 'server', 'index.js');

function runPy(code) {
  return execFileSync('python', ['-c', code], { encoding: 'utf8', timeout: 120000 }).trim();
}

async function main() {
  console.log('=== RUNNING ROUND 125 SINGLE-PHOTO 3D DEPTH & HORIZON LEVELING TESTS ===');
  const results = {};

  // ── D1: Horizon leveling (+4.2° tilted synthetic architectural booth) & zero black corners ──
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vshow_r125_'));
  try {
    const pyOut = runPy(`
import sys, json, math, os, cv2, numpy as np
sys.path.insert(0, r'${path.join(APP_ROOT, 'server').replace(/\\/g, '\\\\')}')
import free_booth_mastering_worker as w

# Build crisp architectural booth image (strong vertical columns + horizontal fascia/floor lines)
img = np.full((900, 1600, 3), 220, dtype=np.uint8)
cv2.rectangle(img, (0, 650), (1600, 900), (150, 155, 160), -1)
cv2.rectangle(img, (220, 180), (1380, 650), (245, 245, 245), -1)
cv2.rectangle(img, (220, 140), (1380, 220), (35, 45, 65), -1)
for x in [220, 500, 800, 1100, 1380]:
    cv2.line(img, (x, 140), (x, 680), (25, 25, 25), 8)
for y in [140, 220, 420, 650]:
    cv2.line(img, (200, y), (1400, y), (25, 25, 25), 6)

# Tilt by +4.2 deg CW (OpenCV -4.2)
M = cv2.getRotationMatrix2D((800.0, 450.0), -4.2, 1.0)
tilted = cv2.warpAffine(img, M, (1600, 900), flags=cv2.INTER_LANCZOS4, borderValue=(0, 0, 0))

tilt_det, lines = w.detect_conservative_tilt_deg(tilted)
leveled, tr = w.apply_geometry_straighten(tilted, enabled=True)
residual, _ = w.detect_conservative_tilt_deg(leveled)
# Check corners are strictly non-black (no black triangle leakage!)
h, wd = leveled.shape[:2]
corners = [int(leveled[0,0].mean()), int(leveled[0,wd-1].mean()), int(leveled[h-1,0].mean()), int(leveled[h-1,wd-1].mean())]
# Also generate honest structural depth fallback (offline deterministic)
d_path = os.path.join(r'${tmpDir.replace(/\\/g, '\\\\')}', 'test_depth.png')
d_res = w.generate_spatial_3d_depth_and_framing(leveled, d_path, allow_ai=False, tilt_deg_applied=tr['tiltDeg'])
print(json.dumps({
  'detectedTilt': tilt_det,
  'applied': tr['applied'],
  'residualTilt': residual,
  'corners': corners,
  'leveledShape': [int(wd), int(h)],
  'spatial3d': d_res['spatial3d'],
  'depthExists': os.path.exists(d_path),
  'depthBytes': os.path.getsize(d_path)
}))
`);
    const d1 = JSON.parse(pyOut.split(/\r?\n/).pop());
    assert.strictEqual(d1.applied, true, `Horizon leveling must apply on +4.2° tilt (got ${JSON.stringify(d1)})`);
    assert(Math.abs(d1.detectedTilt - 4.2) < 0.8, `Detected tilt should be ~4.2°, got ${d1.detectedTilt}`);
    assert(Math.abs(d1.residualTilt) < 0.6, `Residual tilt after leveling should be <0.6°, got ${d1.residualTilt}`);
    assert(d1.corners.every(c => c > 20), `Zero black corners allowed after leveling, got ${JSON.stringify(d1.corners)}`);
    results.D1 = 'PASS';
    console.log(`  [PASS] D1 Horizon leveling (+4.2° -> detected ${d1.detectedTilt}°, residual ${d1.residualTilt}°, corners=${JSON.stringify(d1.corners)})`);

    // ── D2: Structural depth fallback honesty + optimal 3D framing bounds ──
    assert.strictEqual(d1.depthExists, true);
    assert(d1.depthBytes > 1000, 'Depth PNG must be non-trivial');
    assert.strictEqual(d1.spatial3d.source, 'STRUCTURAL_ESTIMATED', 'Fallback must be labeled honestly');
    assert(d1.spatial3d.depthDynamicRange > 0.25, `Dynamic range too flat: ${d1.spatial3d.depthDynamicRange}`);
    assert(d1.spatial3d.optimalCameraZFactor >= 0.84 && d1.spatial3d.optimalCameraZFactor <= 0.95);
    assert(d1.spatial3d.optimalDepthScale >= 0.12 && d1.spatial3d.optimalDepthScale <= 0.28);
    // Verify pinned Depth Anything V2 Small manifest entry
    const mf = JSON.parse(runPy(`import sys, json; sys.path.insert(0, r'${path.join(APP_ROOT, 'server').replace(/\\/g, '\\\\')}'); import free_booth_mastering_worker as w; print(json.dumps(w.LOCAL_ONNX_MODELS['depth_anything_v2_small']))`));
    assert.strictEqual(mf.license, 'Apache-2.0');
    assert.strictEqual(mf.revision, '4472b7362082ad9968fee890ca0f1e5aca36b93d');
    assert.strictEqual(mf.sha256.length, 64);
    results.D2 = 'PASS';
    console.log(`  [PASS] D2 Depth map & optimal 3D distance framing (dynRange=${d1.spatial3d.depthDynamicRange}, zFactor=${d1.spatial3d.optimalCameraZFactor}, depthScale=${d1.spatial3d.optimalDepthScale})`);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  // ── D3: Client 3D Depth-Parallax Viewer & Pin Z Anchoring ──
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  for (const sym of [
    'function sampleSpatial3dZAtUV(',
    'function buildEstimatedDepthDataFromImage(',
    'function createSpatial3dShaderMaterial(',
    'function ensureSpatial3dControls(',
    'window.setSpatial3dEnabled = function(',
    'window.setSpatial3dStrength = function(',
    'window.setSpatial3dCameraOrbit = function(',
    'async function applySpatial3dDepthForBooth('
  ]) {
    assert(html.includes(sym), `Missing 3D viewer symbol: ${sym}`);
  }
  // Extract sampleSpatial3dZAtUV and verify near depth produces strictly higher Z than far depth
  const sIdx = html.indexOf('function sampleSpatial3dZAtUV(');
  const eIdx = html.indexOf('function buildEstimatedDepthDataFromImage(');
  const fnCode = html.slice(sIdx, eIdx);
  const depthData = new Float32Array([
    0.1, 0.1, 0.1, 0.1,
    0.1, 0.9, 0.9, 0.1,
    0.1, 0.9, 0.9, 0.1,
    0.1, 0.1, 0.1, 0.1
  ]);
  const sb = {
    Math, Number,
    window: {
      __RECTILINEAR_VIEWER_STATE__: {
        depthEnabled: true, depthScale: 0.22, depthStrength: 1.0, planeH: 100,
        depthW: 4, depthH: 4, depthData
      }
    }
  };
  vm.createContext(sb);
  vm.runInContext(fnCode, sb);
  const zNear = sb.sampleSpatial3dZAtUV(0.5, 0.5);
  const zFar = sb.sampleSpatial3dZAtUV(0.05, 0.05);
  assert(zNear > zFar + 10, `Near pin Z (${zNear}) must protrude substantially ahead of far Z (${zFar})`);
  sb.window.__RECTILINEAR_VIEWER_STATE__.depthEnabled = false;
  assert.strictEqual(sb.sampleSpatial3dZAtUV(0.5, 0.5), 0.25, '2D Flat mode must return flat z=0.25');
  // Verify 360° panorama path untouched
  assert(html.includes('function isTrueEquirectangular360Texture('));
  assert(html.includes('PANORAMIC_IMMERSIVE'));
  results.D3 = 'PASS';
  console.log(`  [PASS] D3 Client 3D depth-parallax & pin Z anchoring (zNear=${zNear.toFixed(2)}, zFar=${zFar.toFixed(2)})`);

  // ── D4: Server V7 ledger registration & persistence ──
  const pipeSrc = fs.readFileSync(PIPELINE_JS, 'utf8');
  const srvSrc = fs.readFileSync(INDEX_JS, 'utf8');
  assert(pipeSrc.includes('depthMap: depthMapInfo') && pipeSrc.includes('registeredUploadUrls.push(depthUrl)'));
  assert((srvSrc.match(/depthMapUrl: report\.depthMap\?\.url/g) || []).length >= 3, 'All 3 background save sites must persist depthMapUrl');
  results.D4 = 'PASS';
  console.log('  [PASS] D4 Server V7 ownership registration & metadata persistence');

  console.log('\n=== ROUND 125 SUITE RESULTS ===');
  console.log(JSON.stringify(results));
  console.log('ALL ROUND 125 3D DEPTH & LEVELING TESTS PASSED (4/4)');
}

main().catch(err => { console.error('[FAIL]', err && err.stack ? err.stack : err); process.exit(1); });
