/**
 * 3D2 / 3DZ — Commercial FREE BOOTH Baseline Quality Pipeline (Round 123 P0)
 *
 * Delivers authentic, verifiable commercial quality for ordinary FREE BOOTH photos
 * with ZERO separate 25-token paywall for baseline quality:
 *  1. Python/OpenCV Source Forensics (EXIF-aware decoded dims, sharpness, noise, quality warnings)
 *  2. Automatic Bystander Detection & Pixel Segmentation (Replicate Grounding-DINO + Grounded-SAM)
 *     with automatic protection of mannequins and printed persons on signage/posters/screens
 *  3. Context-Aware Background Inpainting (Replicate Bria Eraser -> LaMa fallback)
 *     composited strictly inside the feathered person mask (100% original pixels preserved outside mask)
 *  4. Post-Removal Verification Pass (+ 1 targeted refinement retry; NEVER silently claims success if people remain or provider unavailable)
 *  5. Detail-Preserving Neural Super-Resolution (Replicate Real-ESRGAN) + OpenCV geometry/horizon straightening,
 *     realistic white-balance/exposure/denoise/clarity, and honest Lanczos4 multi-resolution derivatives
 *  6. Exact normalized Pin Coordinate Transform so existing pins remain aligned & reversible on revert-to-original.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { execFileSync, execFile } = require('child_process');
const { v4: uuidv4 } = require('uuid');

const REPLICATE_MODELS = {
  groundingDino: {
    name: 'adirik/grounding-dino',
    version: 'efd10a8ddc57ea28773327e881ce95e20cc1d734c589f7dd01d2036921ed78aa'
  },
  groundedSam: {
    name: 'schananas/grounded_sam',
    version: 'ee871c19efb1941f55f66a3d7d960428c8a5afcb77449547fe8e5a3ab9ebc21c'
  },
  briaEraser: {
    name: 'bria/eraser',
    version: '259114128562df42439c02e08507321ce087019f05fd87797d2210618cfea6ff'
  },
  lama: {
    name: 'allenhooo/lama',
    version: 'cdac78a1bec5b23c07fd29692fb70baa513ea403a39e643c48ec5edadb15fe72'
  },
  realEsrgan: {
    name: 'nightmareai/real-esrgan',
    version: 'b3ef194191d13140337468c916c2c5b96dd0cb06dffc032a022a31807f6a5ea8'
  }
};

function findPythonExecutable() {
  if (process.env.PYTHON_PATH && fs.existsSync(process.env.PYTHON_PATH)) return process.env.PYTHON_PATH;
  if (process.env.PYTHON_BIN && fs.existsSync(process.env.PYTHON_BIN)) return process.env.PYTHON_BIN;
  const candidates = [
    '/opt/venv/bin/python3',
    '/opt/venv/bin/python',
    'python3',
    'python',
    '/usr/bin/python3',
    '/usr/local/bin/python3'
  ];
  for (const c of candidates) {
    try {
      execFileSync(c, ['-c', 'import cv2, numpy'], { stdio: 'ignore', timeout: 8000 });
      return c;
    } catch (e) {}
  }
  return 'python3';
}

function getPythonWorkerEnv() {
  const env = { ...process.env };
  const sep = process.platform === 'win32' ? ';' : ':';
  const pyLibs = [];
  if (fs.existsSync('/app/.pylibs')) pyLibs.push('/app/.pylibs');
  if (process.env.FREE_BOOTH_PYLIBS_DIR && fs.existsSync(process.env.FREE_BOOTH_PYLIBS_DIR)) {
    pyLibs.push(process.env.FREE_BOOTH_PYLIBS_DIR);
  }
  if (pyLibs.length > 0) {
    env.PYTHONPATH = env.PYTHONPATH ? `${pyLibs.join(sep)}${sep}${env.PYTHONPATH}` : pyLibs.join(sep);
  }
  if (process.platform === 'linux' && fs.existsSync('/root/.nix-profile/lib')) {
    const ldExtra = '/root/.nix-profile/lib';
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${ldExtra}:${env.LD_LIBRARY_PATH}` : ldExtra;
  }
  return env;
}

function getDefaultModelCacheDir() {
  if (process.env.FREE_BOOTH_MODEL_CACHE_DIR) return process.env.FREE_BOOTH_MODEL_CACHE_DIR;
  const dataRoot = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  return path.join(dataRoot, 'free_booth_models');
}

function runPythonWorker(args, timeoutMs = 120000) {
  const pyExe = findPythonExecutable();
  const scriptPath = path.join(__dirname, 'free_booth_mastering_worker.py');
  const stdout = execFileSync(pyExe, [scriptPath, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
    env: getPythonWorkerEnv()
  });
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  const lastJson = lines[lines.length - 1];
  const parsed = JSON.parse(lastJson);
  if (!parsed || parsed.ok !== true) {
    throw new Error(parsed?.error || 'Python mastering worker returned failure');
  }
  return parsed;
}

function runPythonWorkerAsync(args, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const pyExe = findPythonExecutable();
    const scriptPath = path.join(__dirname, 'free_booth_mastering_worker.py');
    execFile(pyExe, [scriptPath, ...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 25 * 1024 * 1024,
      env: getPythonWorkerEnv()
    }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message || 'Python worker async error').trim().slice(-400);
        return reject(new Error(msg));
      }
      try {
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        const lastJson = lines[lines.length - 1];
        const parsed = JSON.parse(lastJson);
        if (!parsed || parsed.ok !== true) {
          return reject(new Error(parsed?.error || 'Python mastering worker returned failure'));
        }
        resolve(parsed);
      } catch (parseErr) {
        reject(new Error(`Python worker JSON parse error: ${parseErr.message}`));
      }
    });
  });
}

let _cachedLocalOnnxAvailable = null;
function isLocalOnnxAvailable() {
  if (_cachedLocalOnnxAvailable !== null) return _cachedLocalOnnxAvailable;
  try {
    const res = runPythonWorker(['--mode', 'local-onnx-health', '--model-cache-dir', getDefaultModelCacheDir()], 15000);
    _cachedLocalOnnxAvailable = Boolean(res && res.available === true);
  } catch (e) {
    _cachedLocalOnnxAvailable = false;
  }
  return _cachedLocalOnnxAvailable;
}

async function warmLocalOnnxModelCache() {
  if (process.env.FREE_BOOTH_DISABLE_LOCAL_ONNX === 'true') return { ok: false, skipped: true };
  if (!isLocalOnnxAvailable()) return { ok: false, available: false };
  try {
    return await runPythonWorkerAsync([
      '--mode', 'local-onnx-health',
      '--model-cache-dir', getDefaultModelCacheDir(),
      '--warm-models', 'true'
    ], 300000);
  } catch (err) {
    console.warn('[FreeBoothQuality] Background ONNX model warmup warning:', err.message);
    return { ok: false, error: err.message };
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function httpsJson(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 90000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const payload = body ? JSON.stringify(body) : null;
    const reqHeaders = { 'User-Agent': '3d2-free-booth-pipeline/1.0', ...headers };
    if (payload) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = mod.request(u, { method, headers: reqHeaders, timeout: timeoutMs }, (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: parsed, raw });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error(`HTTP timeout (${timeoutMs}ms) on ${method} ${u.pathname}`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function downloadFile(urlStr, destPath, redirects = 5) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { headers: { 'User-Agent': '3d2-free-booth-pipeline/1.0' }, timeout: 90000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        return downloadFile(nextUrl, destPath, redirects - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed HTTP ${res.statusCode} for ${u.hostname}${u.pathname}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        fs.writeFileSync(destPath, buf);
        resolve({ path: destPath, bytes: buf.length });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Download timeout')));
    req.on('error', reject);
  });
}

function fileToDataUri(filePath, mimeFallback = 'image/jpeg') {
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : (ext === '.webp' ? 'image/webp' : mimeFallback);
  const buf = fs.readFileSync(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

async function runReplicatePrediction(token, modelSpec, input, { maxWaitMs = 120000, maxRateLimitRetries = 5 } = {}) {
  const t0 = Date.now();
  let createRes = null;
  for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
    createRes = await httpsJson('https://api.replicate.com/v1/predictions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Prefer: 'wait=55'
      },
      body: {
        version: modelSpec.version,
        input
      },
      timeoutMs: 70000
    });
    if (createRes.status === 429 && attempt < maxRateLimitRetries) {
      const retryAfterSec = Number(createRes.body?.retry_after || createRes.headers?.['retry-after'] || 10);
      const waitMs = Math.min(20000, Math.max(3000, Math.ceil((retryAfterSec + 1.2) * 1000)));
      console.log(`[FreeBoothQuality] Replicate 429 throttle on ${modelSpec.name}; waiting ${waitMs}ms before retry ${attempt + 1}/${maxRateLimitRetries}...`);
      await sleep(waitMs);
      continue;
    }
    break;
  }

  if (!createRes || createRes.status < 200 || createRes.status >= 300 || !createRes.body) {
    const detail = createRes?.body?.detail || createRes?.raw?.slice(0, 240) || `HTTP ${createRes?.status}`;
    const err = new Error(`Replicate ${modelSpec.name} failed (${createRes?.status}): ${detail}`);
    err.status = createRes?.status;
    err.code = createRes?.status === 402 ? 'PROVIDER_BILLING_REQUIRED' : (createRes?.status === 429 ? 'PROVIDER_RATE_LIMITED' : 'PROVIDER_REQUEST_FAILED');
    throw err;
  }

  let pred = createRes.body;
  const pollUrl = pred.urls?.get || `https://api.replicate.com/v1/predictions/${pred.id}`;
  while (pred.status === 'starting' || pred.status === 'processing') {
    if (Date.now() - t0 > maxWaitMs) {
      const err = new Error(`Replicate ${modelSpec.name} timed out after ${maxWaitMs}ms`);
      err.code = 'PROVIDER_TIMEOUT';
      throw err;
    }
    await sleep(1200);
    const pollRes = await httpsJson(pollUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 30000
    });
    if (pollRes.status >= 200 && pollRes.status < 300 && pollRes.body) {
      pred = pollRes.body;
    }
  }

  if (pred.status !== 'succeeded') {
    const err = new Error(`Replicate ${modelSpec.name} ended with status=${pred.status}: ${pred.error || 'unknown error'}`);
    err.code = 'PROVIDER_EXECUTION_FAILED';
    throw err;
  }

  return {
    id: pred.id,
    model: modelSpec.name,
    output: pred.output,
    latencyMs: Date.now() - t0
  };
}

function boxArea(b) {
  return Math.max(1e-6, Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1));
}

function boxIou(a, b) {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  if (inter <= 0) return 0;
  return inter / (boxArea(a) + boxArea(b) - inter);
}

function containmentRatio(inner, outer) {
  const ix1 = Math.max(inner.x1, outer.x1);
  const iy1 = Math.max(inner.y1, outer.y1);
  const ix2 = Math.min(inner.x2, outer.x2);
  const iy2 = Math.min(inner.y2, outer.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  return inter / boxArea(inner);
}

/**
 * Separate real standing/walking bystanders from printed persons on posters/banners/screens & mannequins.
 */
function classifyDetections(rawDetections, imgW, imgH, inheritedPreserveBoxes = [], opts = {}) {
  const minPersonConfidence = Number(opts && opts.minPersonConfidence !== undefined ? opts.minPersonConfidence : 0.25);
  const normalized = [];
  for (const d of (Array.isArray(rawDetections) ? rawDetections : [])) {
    const box = d.bbox || d.box || null;
    if (!Array.isArray(box) || box.length < 4) continue;
    let [x1, y1, x2, y2] = box.map(Number);
    // Support either pixel coordinates or [0..1] normalized coordinates
    if (x2 <= 1.05 && y2 <= 1.05 && x1 >= 0 && y1 >= 0) {
      x1 *= imgW; x2 *= imgW; y1 *= imgH; y2 *= imgH;
    }
    x1 = Math.max(0, Math.min(imgW, x1));
    y1 = Math.max(0, Math.min(imgH, y1));
    x2 = Math.max(x1 + 1, Math.min(imgW, x2));
    y2 = Math.max(y1 + 1, Math.min(imgH, y2));
    const label = String(d.label || '').toLowerCase().trim();
    const confidence = Number(d.confidence ?? d.score ?? 0);
    if (confidence < 0.24) continue;
    normalized.push({ x1, y1, x2, y2, label, confidence });
  }

  const preserveKeywords = ['mannequin', 'poster', 'banner', 'screen', 'monitor', 'billboard', 'painting', 'portrait', 'photo frame', 'signboard'];
  const personKeywords = ['person', 'visitor', 'bystander', 'human', 'man', 'woman', 'people', 'staff', 'pedestrian'];
  const carriedKeywords = ['bag', 'tote', 'backpack', 'handbag', 'purse', 'briefcase', 'luggage', 'suitcase'];

  const preserveBoxes = Array.isArray(inheritedPreserveBoxes) ? [...inheritedPreserveBoxes] : [];
  const rawPersonBoxes = [];
  const rawCarriedBoxes = [];

  for (const det of normalized) {
    const isMedia = preserveKeywords.some(k => det.label.includes(k));
    const isPerson = personKeywords.some(k => det.label.includes(k));
    const isCarried = carriedKeywords.some(k => det.label.includes(k));
    if (isMedia && !isPerson) {
      preserveBoxes.push(det);
    } else if (isMedia && isPerson) {
      // e.g. "poster person" or "mannequin person" -> preserve
      preserveBoxes.push(det);
    } else if (isPerson) {
      // Reject degenerate full-frame detections (> 68% of image area); include small background aisle bystanders (>= 0.04%)
      const areaRatio = boxArea(det) / (imgW * imgH);
      if (det.confidence >= minPersonConfidence && areaRatio <= 0.68 && areaRatio >= 0.0004) {
        rawPersonBoxes.push(det);
      }
    } else if (isCarried) {
      const areaRatio = boxArea(det) / (imgW * imgH);
      if (areaRatio <= 0.12 && areaRatio >= 0.0003) {
        rawCarriedBoxes.push(det);
      }
    }
  }

  // NMS deduplication across overlapping person detections (e.g. "person" + "visitor")
  rawPersonBoxes.sort((a, b) => b.confidence - a.confidence);
  const dedupedPeople = [];
  for (const p of rawPersonBoxes) {
    if (!dedupedPeople.some(kept => boxIou(p, kept) > 0.55 || containmentRatio(p, kept) > 0.85)) {
      dedupedPeople.push(p);
    }
  }

  const removeBoxes = [];
  const preservedPeople = [];

  for (const p of dedupedPeople) {
    let isPrintedOrMannequin = false;
    let preserveReason = null;

    for (const pb of preserveBoxes) {
      const contain = containmentRatio(p, pb);
      const iou = boxIou(p, pb);
      const isMannequin = pb.label.includes('mannequin');
      // If person box is substantially inside a poster/banner/screen/monitor box -> printed signage person!
      // Also guard: a real bystander standing on the aisle floor usually reaches lower half (y2 > 0.62*H) and extends below the wall poster.
      const reachesFloorBelowPoster = p.y2 > pb.y2 + Math.max(12, imgH * 0.03);
      if (isMannequin && (iou >= 0.40 || contain >= 0.55)) {
        isPrintedOrMannequin = true;
        preserveReason = `Overlaps detected mannequin (${pb.label})`;
        break;
      }
      if (!isMannequin && contain >= 0.58 && !reachesFloorBelowPoster) {
        isPrintedOrMannequin = true;
        preserveReason = `Contained inside signage/poster/screen (${pb.label}, containment ${(contain * 100).toFixed(0)}%)`;
        break;
      }
    }

    if (isPrintedOrMannequin) {
      preservedPeople.push({ ...p, classification: 'PRESERVED_MEDIA_OR_MANNEQUIN', reason: preserveReason });
    } else {
      removeBoxes.push({ ...p, classification: 'REAL_BYSTANDER' });
    }
  }

  // Attach carried bags/backpacks ONLY if directly touching/overlapping a confirmed real bystander (never booth displays)
  const carriedRemoveBoxes = [];
  const padTouch = Math.max(18, Math.round(Math.min(imgW, imgH) * 0.025));
  for (const bag of rawCarriedBoxes) {
    const expandedBag = {
      x1: Math.max(0, bag.x1 - padTouch),
      y1: Math.max(0, bag.y1 - padTouch),
      x2: Math.min(imgW, bag.x2 + padTouch),
      y2: Math.min(imgH, bag.y2 + padTouch)
    };
    const touchesBystander = removeBoxes.some(rb => boxIou(expandedBag, rb) > 0.001 || containmentRatio(bag, {
      x1: rb.x1 - padTouch, y1: rb.y1 - padTouch, x2: rb.x2 + padTouch, y2: rb.y2 + padTouch
    }) > 0.15);
    if (touchesBystander) {
      carriedRemoveBoxes.push({ ...bag, classification: 'CARRIED_BYSTANDER_ITEM' });
    }
  }

  return { removeBoxes, carriedRemoveBoxes, preserveBoxes, preservedPeople };
}

/**
 * Transform normalized pin (u, v) consistently when conservative geometry straightening applies.
 */
function transformPinpointUv(u, v, pinTransform) {
  if (!pinTransform || !pinTransform.applied || !Array.isArray(pinTransform.affine2x3)) {
    return { u: Number(u), v: Number(v) };
  }
  const x = Number(u) * pinTransform.origW;
  const y = Number(v) * pinTransform.origH;
  const [[a00, a01, a02], [a10, a11, a12]] = pinTransform.affine2x3;
  const nx = a00 * x + a01 * y + a02;
  const ny = a10 * x + a11 * y + a12;
  const nu = Math.max(0.01, Math.min(0.99, nx / Math.max(1, pinTransform.cropW)));
  const nv = Math.max(0.01, Math.min(0.99, ny / Math.max(1, pinTransform.cropH)));
  return {
    u: Number(nu.toFixed(4)),
    v: Number(nv.toFixed(4))
  };
}

class FreeBoothQualityPipeline {
  constructor(options = {}) {
    this.uploadsDir = options.uploadsDir || path.join(__dirname, '..', 'uploads');
    if (!fs.existsSync(this.uploadsDir)) fs.mkdirSync(this.uploadsDir, { recursive: true });
  }

  async detectPeople(token, imagePath, imgW, imgH, providerHook = null, inheritedPreserveBoxes = [], opts = {}) {
    if (providerHook && typeof providerHook.detectPeople === 'function') {
      return providerHook.detectPeople(imagePath, imgW, imgH);
    }
    const dataUri = fileToDataUri(imagePath);
    const pred = await runReplicatePrediction(token, REPLICATE_MODELS.groundingDino, {
      image: dataUri,
      query: 'person, visitor, bystander, tote bag, backpack, handbag, mannequin, poster, banner, screen, monitor',
      box_threshold: 0.24,
      text_threshold: 0.22,
      show_visualisation: false
    }, { maxWaitMs: 90000 });

    const rawDetections = pred.output?.detections || (Array.isArray(pred.output) ? pred.output : []);
    const classified = classifyDetections(rawDetections, imgW, imgH, inheritedPreserveBoxes, opts);
    return {
      ...classified,
      rawCount: rawDetections.length,
      provider: 'REPLICATE',
      model: REPLICATE_MODELS.groundingDino.name,
      predictionId: pred.id,
      latencyMs: pred.latencyMs
    };
  }

  async generateSamMask(token, imagePath, destPath, providerHook = null) {
    if (providerHook && typeof providerHook.generateSamMask === 'function') {
      return providerHook.generateSamMask(imagePath, destPath);
    }
    const dataUri = fileToDataUri(imagePath);
    const pred = await runReplicatePrediction(token, REPLICATE_MODELS.groundedSam, {
      image: dataUri,
      mask_prompt: 'person',
      negative_mask_prompt: 'mannequin, poster, banner, screen, monitor, logo, sign',
      adjustment_factor: 8
    }, { maxWaitMs: 100000 });

    // schananas/grounded_sam returns [annotated_picture_mask.jpg, neg_annotated_picture_mask.jpg, mask.jpg, inverted_mask.jpg]
    const uris = Array.isArray(pred.output) ? pred.output : (typeof pred.output === 'string' ? [pred.output] : []);
    const maskUri =
      uris.find(u => /\/mask\.(jpg|jpeg|png|webp)(\?|$)/i.test(String(u))) ||
      (uris.length >= 3 ? uris[2] : uris[0]);
    if (!maskUri) {
      return { ok: false, maskPath: null, latencyMs: pred.latencyMs, model: REPLICATE_MODELS.groundedSam.name };
    }
    await downloadFile(maskUri, destPath);
    return {
      ok: true,
      maskPath: destPath,
      model: REPLICATE_MODELS.groundedSam.name,
      predictionId: pred.id,
      latencyMs: pred.latencyMs
    };
  }

  async runInpainting(token, imagePath, maskPath, destPath, providerHook = null, options = {}) {
    if (providerHook && typeof providerHook.runInpainting === 'function') {
      return providerHook.runInpainting(imagePath, maskPath, destPath, options);
    }
    const preferLama = Boolean(options && options.preferLama);
    const imageUri = fileToDataUri(imagePath);
    const maskUri = fileToDataUri(maskPath, 'image/png');

    const tryBria = async () => {
      const pred = await runReplicatePrediction(token, REPLICATE_MODELS.briaEraser, {
        image: imageUri,
        mask: maskUri,
        sync: true,
        preserve_alpha: false,
        content_moderation: false
      }, { maxWaitMs: 120000 });
      const outUri = Array.isArray(pred.output) ? pred.output[0] : pred.output;
      if (!outUri || typeof outUri !== 'string') {
        throw new Error('Bria Eraser returned empty output URI');
      }
      await downloadFile(outUri, destPath);
      return {
        ok: true,
        path: destPath,
        provider: 'REPLICATE',
        model: REPLICATE_MODELS.briaEraser.name,
        predictionId: pred.id,
        latencyMs: pred.latencyMs
      };
    };

    const tryLama = async () => {
      const lamaPred = await runReplicatePrediction(token, REPLICATE_MODELS.lama, {
        image: imageUri,
        mask: maskUri
      }, { maxWaitMs: 120000 });
      const lamaUri = Array.isArray(lamaPred.output) ? lamaPred.output[0] : lamaPred.output;
      if (!lamaUri || typeof lamaUri !== 'string') {
        throw new Error('LaMa returned empty output URI');
      }
      await downloadFile(lamaUri, destPath);
      return {
        ok: true,
        path: destPath,
        provider: 'REPLICATE',
        model: REPLICATE_MODELS.lama.name,
        predictionId: lamaPred.id,
        latencyMs: lamaPred.latencyMs
      };
    };

    if (preferLama) {
      // Deterministic Fourier inpainting for Pass 2 residual/edge refinement (never hallucinates figures)
      try {
        return await tryLama();
      } catch (lamaErr) {
        console.warn('[FreeBoothQuality] allenhooo/lama fallback to bria/eraser:', lamaErr.message);
        return await tryBria();
      }
    }

    // Primary Pass 1: Bria Eraser (photorealistic architectural wall/slat/carpet reconstruction) -> LaMa fallback
    try {
      return await tryBria();
    } catch (briaErr) {
      console.warn('[FreeBoothQuality] bria/eraser fallback to allenhooo/lama:', briaErr.message);
      return await tryLama();
    }
  }

  async runSuperResolution(token, imagePath, longestEdge, destPath, providerHook = null) {
    if (providerHook && typeof providerHook.runSuperResolution === 'function') {
      return providerHook.runSuperResolution(imagePath, longestEdge, destPath);
    }
    // Scale 2x for 1600..3839px sources (produces 3200..7678px native SR); scale 4x for 640..1599px (produces 2560..6396px)
    const scale = longestEdge < 1600 ? 4 : 2;
    const imageUri = fileToDataUri(imagePath);
    const pred = await runReplicatePrediction(token, REPLICATE_MODELS.realEsrgan, {
      image: imageUri,
      scale,
      face_enhance: false
    }, { maxWaitMs: 120000 });
    const outUri = Array.isArray(pred.output) ? pred.output[0] : pred.output;
    if (!outUri || typeof outUri !== 'string') {
      throw new Error('Super-resolution provider returned empty output URI');
    }
    await downloadFile(outUri, destPath);
    return {
      ok: true,
      path: destPath,
      scale,
      provider: 'REPLICATE',
      model: REPLICATE_MODELS.realEsrgan.name,
      predictionId: pred.id,
      latencyMs: pred.latencyMs
    };
  }

  /**
   * Execute complete commercial FREE BOOTH baseline quality mastering pipeline.
   * Original file at sourcePath is NEVER mutated.
   */
  async processFreeBoothPhoto(sourcePath, options = {}) {
    const tStart = Date.now();
    const projectId = options.projectId || 'prj-free';
    const removePeople = options.removePeople !== false;
    const enableSuperResolution = options.enableSuperResolution !== false;
    const applyGeometry = options.applyGeometry !== false;
    const replicateToken = options.replicateToken !== undefined
      ? options.replicateToken
      : (process.env.REPLICATE_API_TOKEN || '');
    const providerHook = options.providerHook || null;
    const explicitUnavailable = options.disableLocalOnnx === true || (options.replicateToken === '' && !providerHook);
    const preferCloudAi = process.env.FREE_BOOTH_PREFER_CLOUD_AI === 'true';
    const allowLocalOnnx = !explicitUnavailable && !providerHook && process.env.FREE_BOOTH_DISABLE_LOCAL_ONNX !== 'true' && isLocalOnnxAvailable();
    const hasAiProvider = !explicitUnavailable && Boolean(replicateToken || providerHook || allowLocalOnnx);

    const ts = Date.now();
    const tag = uuidv4().substring(0, 6);
    const baseName = `booth_free_master_${projectId}_${ts}_${tag}`;
    const tmpDir = path.join(this.uploadsDir, '_tmp_fbq_' + ts + '_' + tag);
    fs.mkdirSync(tmpDir, { recursive: true });

    // ── FAST ZERO-COST PATH: Built-In Permissive Open-Weight Local ONNX Engine (MaskRCNN-10 + LaMa FP32 + RealESRGAN-x4v3) ──
    if (allowLocalOnnx && !preferCloudAi) {
      try {
        const localRes = await runPythonWorkerAsync([
          '--mode', 'local-onnx-pipeline',
          '--original', sourcePath,
          '--output-dir', this.uploadsDir,
          '--base-name', baseName,
          '--remove-people', removePeople ? 'true' : 'false',
          '--enable-sr', enableSuperResolution ? 'true' : 'false',
          '--apply-geometry', applyGeometry ? 'true' : 'false',
          '--model-cache-dir', options.modelCacheDir || getDefaultModelCacheDir()
        ], 300000);

        const forensics = localRes.forensics;
        const pr = {
          ...localRes.peopleRemoval,
          maskUrl: localRes.peopleRemoval?.maskFilename ? `/uploads/${localRes.peopleRemoval.maskFilename}` : null,
          overlayUrl: localRes.peopleRemoval?.overlayFilename ? `/uploads/${localRes.peopleRemoval.overlayFilename}` : null
        };
        delete pr.maskFilename;
        delete pr.overlayFilename;

        const derivMap = {};
        const registeredUploadUrls = [];
        for (const key of ['master', 'desktop4k', 'standard2k', 'mobile1080p']) {
          const d = localRes.derivatives[key];
          if (!d) continue;
          const url = `/uploads/${d.filename}`;
          derivMap[key] = {
            url,
            filename: d.filename,
            width: d.width,
            height: d.height,
            bytes: d.bytes,
            sha256: d.sha256
          };
          if (!registeredUploadUrls.includes(url)) registeredUploadUrls.push(url);
        }
        if (pr.maskUrl && !registeredUploadUrls.includes(pr.maskUrl)) registeredUploadUrls.push(pr.maskUrl);
        if (pr.overlayUrl && !registeredUploadUrls.includes(pr.overlayUrl)) registeredUploadUrls.push(pr.overlayUrl);

        let depthMapInfo = null;
        let spatial3d = localRes.spatial3d || null;
        if (localRes.depthMap && localRes.depthMap.filename) {
          const depthUrl = `/uploads/${localRes.depthMap.filename}`;
          depthMapInfo = {
            url: depthUrl,
            filename: localRes.depthMap.filename,
            width: localRes.depthMap.width,
            height: localRes.depthMap.height,
            bytes: localRes.depthMap.bytes,
            sha256: localRes.depthMap.sha256
          };
          if (spatial3d) spatial3d = { ...spatial3d, depthUrl };
          if (!registeredUploadUrls.includes(depthUrl)) registeredUploadUrls.push(depthUrl);
        }

        const rq = localRes.reconstructionQuality || {
          overallVerdict: 'NOT_APPLICABLE',
          regionCount: 0,
          flaggedRegionCount: 0,
          regions: [],
          flaggedRegions: []
        };
        const residualCheck = localRes.finalMasterResidualCheck || null;
        let overallStatus = 'COMPLETED_CLEAN';
        if (pr.status === 'PROVIDER_UNAVAILABLE') overallStatus = 'DEGRADED_PROVIDER_UNAVAILABLE';
        else if (pr.status === 'FAILED') overallStatus = 'DEGRADED_CLEANUP_FAILED';
        else if (pr.status === 'PARTIAL_REMOVAL_RETRY_AVAILABLE' || (residualCheck && residualCheck.passed === false)) overallStatus = 'PARTIAL_REMOVAL_REVIEW_NEEDED';
        else if (pr.status === 'PEOPLE_REMOVED_REVIEW_RECOMMENDED' || (rq.overallVerdict && rq.overallVerdict !== 'COMMERCIAL_CLEAN' && rq.overallVerdict !== 'NOT_APPLICABLE')) {
          overallStatus = 'COMPLETED_REVIEW_RECOMMENDED';
        } else if (forensics.isLowResolution || forensics.isBlurry) overallStatus = 'COMPLETED_WITH_SOURCE_QUALITY_WARNING';

        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
        return {
          ok: true,
          status: overallStatus,
          versionId: `bver-free-${ts}-${tag}`,
          assetId: `asset-free-${ts}-${tag}`,
          includedInFreeBooth: true,
          commercialTokensCharged: 0,
          totalLatencyMs: Date.now() - tStart,
          modelManifest: localRes.modelManifest || null,
          original: {
            url: options.originalUrl || `/uploads/${path.basename(sourcePath)}`,
            width: forensics.width,
            height: forensics.height,
            aspectRatio: forensics.aspectRatio,
            bytes: forensics.fileBytes,
            sha256: forensics.sha256,
            qualityTier: forensics.qualityTier,
            isLowResolution: forensics.isLowResolution,
            isBlurry: forensics.isBlurry
          },
          master: derivMap.master,
          derivatives: derivMap,
          activeAssetUrl: derivMap.desktop4k?.url || derivMap.master.url,
          peopleRemoval: pr,
          reconstructionQuality: rq,
          finalMasterResidualCheck: residualCheck,
          superResolution: localRes.superResolution,
          geometryCorrection: localRes.pinTransform,
          colorCorrection: localRes.colorCorrection,
          depthMap: depthMapInfo,
          spatial3d,
          sharpnessBefore: localRes.sharpnessBefore,
          sharpnessAfter: localRes.sharpnessAfter,
          qualityWarnings: localRes.warnings || [],
          registeredUploadUrls,
          stages: localRes.stages || [],
          createdAt: new Date().toISOString()
        };
      } catch (localErr) {
        console.warn('[FreeBoothQuality] Local ONNX engine error, checking cloud fallback:', localErr.message);
        if (!replicateToken) {
          // Proceed below with hasAiProvider=false so we fail closed honestly instead of faking success!
          options = { ...options, disableLocalOnnx: true };
        }
      }
    }

    const stages = [];
    const recordStage = (stage, status, detail = {}) => {
      stages.push({ stage, status, timestamp: new Date().toISOString(), ...detail });
    };

    try {
      // ── STAGE 1: Honest Source Forensics (EXIF-aware actual decoded dimensions) ──
      const forensics = runPythonWorker(['--mode', 'forensics', '--image', sourcePath]);
      recordStage('SOURCE_FORENSICS', 'COMPLETED', {
        width: forensics.width,
        height: forensics.height,
        aspectRatio: forensics.aspectRatio,
        sharpness: forensics.laplacianSharpness,
        noiseFloorSigma: forensics.noiseFloorSigma,
        qualityTier: forensics.qualityTier,
        warnings: forensics.warnings
      });

      const warnings = [...(forensics.warnings || [])];
      let peopleRemoval = {
        requested: removePeople,
        providerConfigured: hasAiProvider,
        provider: hasAiProvider ? 'REPLICATE' : 'NONE',
        modelsUsed: [],
        initialDetectedCount: 0,
        preservedMediaCount: 0,
        removedCount: 0,
        remainingCount: 0,
        verificationPassed: false,
        refinementPasses: 0,
        status: removePeople ? (hasAiProvider ? 'PENDING' : 'PROVIDER_UNAVAILABLE') : 'DISABLED_BY_USER',
        error: null,
        maskUrl: null,
        overlayUrl: null,
        maskCoveragePercent: 0
      };

      let cleanedWorkingPath = sourcePath;
      let finalMaskPathForMaster = null;
      let savedMaskFilename = null;
      let savedOverlayFilename = null;

      // ── STAGE 2: Automatic Bystander Detection, Pixel Segmentation, Inpainting & Post-Removal Verification ──
      if (removePeople) {
        if (!hasAiProvider) {
          peopleRemoval.status = 'PROVIDER_UNAVAILABLE';
          peopleRemoval.error = 'AI bystander removal provider is currently unavailable. Original photo preserved with local lighting/geometry optimization; retry when provider is available.';
          warnings.push(peopleRemoval.error);
          recordStage('BYSTANDER_REMOVAL', 'PROVIDER_UNAVAILABLE', { reason: 'REPLICATE_API_TOKEN_NOT_CONFIGURED' });
        } else {
          try {
            const det1 = await this.detectPeople(replicateToken, sourcePath, forensics.width, forensics.height, providerHook);
            peopleRemoval.modelsUsed.push(det1.model);
            peopleRemoval.initialDetectedCount = det1.removeBoxes.length;
            peopleRemoval.preservedMediaCount = det1.preservedPeople.length;
            recordStage('PERSON_DETECTION', 'COMPLETED', {
              model: det1.model,
              bystandersDetected: det1.removeBoxes.length,
              preservedMediaPeople: det1.preservedPeople.length,
              latencyMs: det1.latencyMs
            });

            if (det1.removeBoxes.length === 0) {
              peopleRemoval.status = 'NO_PEOPLE_DETECTED';
              peopleRemoval.verificationPassed = true;
              peopleRemoval.removedCount = 0;
              peopleRemoval.remainingCount = 0;
              recordStage('BYSTANDER_REMOVAL', 'NO_PEOPLE_DETECTED', { preservedMediaCount: det1.preservedPeople.length });
            } else {
              // Run pixel-accurate Grounded-SAM segmentation
              let samMaskPath = null;
              try {
                const samDest = path.join(tmpDir, 'sam_raw_mask.png');
                const samRes = await this.generateSamMask(replicateToken, sourcePath, samDest, providerHook);
                if (samRes.ok && samRes.maskPath) {
                  samMaskPath = samRes.maskPath;
                  peopleRemoval.modelsUsed.push(samRes.model);
                  recordStage('PERSON_SEGMENTATION', 'COMPLETED', { model: samRes.model, latencyMs: samRes.latencyMs });
                }
              } catch (samErr) {
                recordStage('PERSON_SEGMENTATION', 'FALLBACK_TO_BOX_MASK', { warning: samErr.message });
              }

              // Refine mask with OpenCV (intersect SAM with verified real-person boxes, protect posters/mannequins, add floor shadows)
              const boxesJsonPath = path.join(tmpDir, 'boxes_pass1.json');
              fs.writeFileSync(boxesJsonPath, JSON.stringify({
                removeBoxes: [...det1.removeBoxes, ...(det1.carriedRemoveBoxes || [])],
                preserveBoxes: [...det1.preserveBoxes, ...det1.preservedPeople]
              }));
              savedMaskFilename = `${baseName}_mask.png`;
              savedOverlayFilename = `${baseName}_overlay.jpg`;
              const refinedMaskPath = path.join(this.uploadsDir, savedMaskFilename);
              const overlayPath = path.join(this.uploadsDir, savedOverlayFilename);

              const refineArgs = [
                '--mode', 'refine-mask',
                '--image', sourcePath,
                '--boxes-json', boxesJsonPath,
                '--output-mask', refinedMaskPath,
                '--output-overlay', overlayPath
              ];
              if (samMaskPath) refineArgs.push('--sam-mask', samMaskPath);
              const maskRes = runPythonWorker(refineArgs);
              peopleRemoval.maskUrl = `/uploads/${savedMaskFilename}`;
              peopleRemoval.overlayUrl = `/uploads/${savedOverlayFilename}`;
              peopleRemoval.maskCoveragePercent = maskRes.coveragePercent;
              finalMaskPathForMaster = refinedMaskPath;

              // Context-aware inpainting (Bria Eraser -> LaMa fallback)
              const inpaint1Path = path.join(tmpDir, 'inpainted_pass1.png');
              const inp1 = await this.runInpainting(replicateToken, sourcePath, refinedMaskPath, inpaint1Path, providerHook);
              peopleRemoval.modelsUsed.push(inp1.model);
              recordStage('BYSTANDER_INPAINTING', 'COMPLETED', { model: inp1.model, latencyMs: inp1.latencyMs, coveragePercent: maskRes.coveragePercent });

              // Composite inpainted regions STRICTLY inside feathered person mask (100% original pixels outside!)
              const comp1Path = path.join(tmpDir, 'composited_pass1.jpg');
              runPythonWorker([
                '--mode', 'composite-only',
                '--original', sourcePath,
                '--inpainted', inpaint1Path,
                '--mask', refinedMaskPath,
                '--output', comp1Path
              ]);
              cleanedWorkingPath = comp1Path;

              // Post-Removal Verification Pass (inherit confirmed poster/mannequin protect boxes from Pass 1!)
              const inheritedPreserve = [...det1.preserveBoxes, ...det1.preservedPeople];
              const ver1 = await this.detectPeople(replicateToken, comp1Path, forensics.width, forensics.height, providerHook, inheritedPreserve, { minPersonConfidence: 0.28 });
              peopleRemoval.remainingCount = ver1.removeBoxes.length;
              recordStage('POST_REMOVAL_VERIFICATION', ver1.removeBoxes.length === 0 ? 'PASSED' : 'RESIDUAL_DETECTED', {
                remainingBystanders: ver1.removeBoxes.length,
                latencyMs: ver1.latencyMs
              });

              // Targeted 2nd-pass deterministic LaMa refinement if any residual or newly-exposed edge bystander remains
              if (ver1.removeBoxes.length > 0) {
                peopleRemoval.refinementPasses = 1;
                const boxes2Path = path.join(tmpDir, 'boxes_pass2.json');
                fs.writeFileSync(boxes2Path, JSON.stringify({
                  removeBoxes: [...ver1.removeBoxes, ...(ver1.carriedRemoveBoxes || [])],
                  preserveBoxes: inheritedPreserve
                }));
                const mask2Path = path.join(tmpDir, 'mask_pass2.png');
                runPythonWorker([
                  '--mode', 'refine-mask',
                  '--image', comp1Path,
                  '--boxes-json', boxes2Path,
                  '--full-box-mask',
                  '--output-mask', mask2Path
                ]);
                const inpaint2Path = path.join(tmpDir, 'inpainted_pass2.png');
                const inp2 = await this.runInpainting(replicateToken, comp1Path, mask2Path, inpaint2Path, providerHook, { preferLama: true });
                if (!peopleRemoval.modelsUsed.includes(inp2.model)) peopleRemoval.modelsUsed.push(inp2.model);
                const comp2Path = path.join(tmpDir, 'composited_pass2.jpg');
                runPythonWorker([
                  '--mode', 'composite-only',
                  '--original', comp1Path,
                  '--inpainted', inpaint2Path,
                  '--mask', mask2Path,
                  '--output', comp2Path
                ]);
                cleanedWorkingPath = comp2Path;

                const ver2 = await this.detectPeople(replicateToken, comp2Path, forensics.width, forensics.height, providerHook, inheritedPreserve, { minPersonConfidence: 0.30 });
                peopleRemoval.remainingCount = ver2.removeBoxes.length;
                recordStage('REFINEMENT_PASS_VERIFICATION', ver2.removeBoxes.length === 0 ? 'PASSED' : 'PARTIAL', {
                  model: inp2.model,
                  remainingBystanders: ver2.removeBoxes.length,
                  latencyMs: inp2.latencyMs + ver2.latencyMs
                });
              }

              peopleRemoval.removedCount = Math.max(0, peopleRemoval.initialDetectedCount - peopleRemoval.remainingCount);
              if (peopleRemoval.remainingCount === 0) {
                peopleRemoval.status = 'PEOPLE_REMOVED_VERIFIED';
                peopleRemoval.verificationPassed = true;
              } else {
                peopleRemoval.status = 'PARTIAL_REMOVAL_RETRY_AVAILABLE';
                peopleRemoval.verificationPassed = false;
                const partialMsg = `${peopleRemoval.remainingCount} bystander(s) may still be partially visible after cleanup; review before/after or retry cleanup.`;
                peopleRemoval.error = partialMsg;
                warnings.push(partialMsg);
              }
            }
          } catch (aiErr) {
            peopleRemoval.status = 'FAILED';
            peopleRemoval.verificationPassed = false;
            peopleRemoval.error = `AI bystander removal failed: ${aiErr.message}`;
            warnings.push(peopleRemoval.error);
            recordStage('BYSTANDER_REMOVAL', 'FAILED', { error: aiErr.message, code: aiErr.code || 'AI_ERROR' });
          }
        }
      }

      // ── STAGE 3: Detail-Preserving Neural Super-Resolution (when source < 3840 and >= 640px) ──
      let srInfo = {
        requested: enableSuperResolution,
        executed: false,
        provider: hasAiProvider ? 'REPLICATE' : 'NONE',
        model: null,
        scaleFactor: 1,
        nativeOutputDimensions: null,
        latencyMs: 0,
        skippedReason: null
      };
      let upscaledPath = null;

      if (enableSuperResolution) {
        if (!hasAiProvider) {
          srInfo.skippedReason = 'PROVIDER_UNAVAILABLE';
          recordStage('NEURAL_SUPER_RESOLUTION', 'SKIPPED_PROVIDER_UNAVAILABLE', {});
        } else if (forensics.longestEdge >= 3840) {
          srInfo.skippedReason = 'SOURCE_ALREADY_4K_PLUS';
          recordStage('NEURAL_SUPER_RESOLUTION', 'SKIPPED_NATIVE_4K_PLUS', { longestEdge: forensics.longestEdge });
        } else if (forensics.longestEdge < 640) {
          srInfo.skippedReason = 'SOURCE_TOO_SMALL_FOR_HONEST_SR';
          warnings.push('Source resolution is too small (<640px) for reliable optical detail recovery; please upload a higher-resolution booth photo.');
          recordStage('NEURAL_SUPER_RESOLUTION', 'SKIPPED_LOW_RES_SOURCE', { longestEdge: forensics.longestEdge });
        } else {
          try {
            const srDest = path.join(tmpDir, 'esrgan_out.png');
            const srRes = await this.runSuperResolution(replicateToken, cleanedWorkingPath, forensics.longestEdge, srDest, providerHook);
            if (srRes.ok && fs.existsSync(srRes.path)) {
              upscaledPath = srRes.path;
              srInfo.executed = true;
              srInfo.model = srRes.model;
              srInfo.scaleFactor = srRes.scale;
              srInfo.latencyMs = srRes.latencyMs;
              recordStage('NEURAL_SUPER_RESOLUTION', 'COMPLETED', { model: srRes.model, scale: srRes.scale, latencyMs: srRes.latencyMs });
            }
          } catch (srErr) {
            srInfo.skippedReason = 'SR_PROVIDER_FAILED';
            warnings.push(`Neural super-resolution unavailable (${srErr.message}); using native resolution with OpenCV clarity mastering.`);
            recordStage('NEURAL_SUPER_RESOLUTION', 'FAILED_SAFE_FALLBACK', { error: srErr.message });
          }
        }
      }

      // ── STAGE 4: OpenCV Geometry/Horizon Correction, Studio Color/Clarity & Honest Lanczos4 Derivatives ──
      const masterArgs = [
        '--mode', 'composite-and-master',
        '--original', cleanedWorkingPath,
        '--output-dir', this.uploadsDir,
        '--base-name', baseName,
        '--apply-geometry', applyGeometry ? 'true' : 'false'
      ];
      if (upscaledPath) masterArgs.push('--upscaled', upscaledPath);

      const masterOut = runPythonWorker(masterArgs);
      if (masterOut.neuralSrNativeDimensions) {
        srInfo.nativeOutputDimensions = masterOut.neuralSrNativeDimensions;
      }
      recordStage('OPENCV_MASTERING_AND_DERIVATIVES', 'COMPLETED', {
        masterDimensions: masterOut.masterDimensions,
        geometryApplied: masterOut.pinTransform?.applied || false,
        tiltDeg: masterOut.pinTransform?.tiltDeg || 0,
        sharpnessBefore: masterOut.sharpnessBefore,
        sharpnessAfter: masterOut.sharpnessAfter
      });

      const derivMap = {};
      const registeredUploadUrls = [];
      for (const key of ['master', 'desktop4k', 'standard2k', 'mobile1080p']) {
        const d = masterOut.derivatives[key];
        if (!d) continue;
        const url = `/uploads/${d.filename}`;
        derivMap[key] = {
          url,
          filename: d.filename,
          width: d.width,
          height: d.height,
          bytes: d.bytes,
          sha256: d.sha256
        };
        if (!registeredUploadUrls.includes(url)) registeredUploadUrls.push(url);
      }
      if (peopleRemoval.maskUrl && !registeredUploadUrls.includes(peopleRemoval.maskUrl)) {
        registeredUploadUrls.push(peopleRemoval.maskUrl);
      }
      if (peopleRemoval.overlayUrl && !registeredUploadUrls.includes(peopleRemoval.overlayUrl)) {
        registeredUploadUrls.push(peopleRemoval.overlayUrl);
      }

      let depthMapInfo = null;
      let spatial3d = masterOut.spatial3d || null;
      if (masterOut.depthMap && masterOut.depthMap.filename) {
        const depthUrl = `/uploads/${masterOut.depthMap.filename}`;
        depthMapInfo = {
          url: depthUrl,
          filename: masterOut.depthMap.filename,
          width: masterOut.depthMap.width,
          height: masterOut.depthMap.height,
          bytes: masterOut.depthMap.bytes,
          sha256: masterOut.depthMap.sha256
        };
        if (spatial3d) spatial3d = { ...spatial3d, depthUrl };
        if (!registeredUploadUrls.includes(depthUrl)) registeredUploadUrls.push(depthUrl);
      }

      // ── STAGE 5: Final-Deliverable Visual & Product-Preservation Audit (Cloud Fallback Parity) ──
      let reconstructionQuality = {
        overallVerdict: 'NOT_APPLICABLE',
        auditedOnFinalMaster: true,
        regionCount: 0,
        flaggedRegionCount: 0,
        regions: [],
        flaggedRegions: []
      };
      if (finalMaskPathForMaster && fs.existsSync(finalMaskPathForMaster) && masterOut.master?.path && fs.existsSync(masterOut.master.path)) {
        try {
          const pinJsonPath = path.join(tmpDir, 'pin_transform.json');
          fs.writeFileSync(pinJsonPath, JSON.stringify(masterOut.pinTransform || {}));
          const audRes = runPythonWorker([
            '--mode', 'audit-final-master',
            '--original', sourcePath,
            '--master', masterOut.master.path,
            '--mask', finalMaskPathForMaster,
            '--pin-transform-json', pinJsonPath
          ]);
          const { ok: _ok, ...audBody } = audRes;
          reconstructionQuality = audBody;
          recordStage('FINAL_MASTER_VISUAL_QUALITY_AUDIT', reconstructionQuality.overallVerdict, {
            auditedOnFinalMaster: true,
            regionCount: reconstructionQuality.regionCount,
            flaggedRegionCount: reconstructionQuality.flaggedRegionCount
          });
          if (peopleRemoval.status === 'PEOPLE_REMOVED_VERIFIED' && reconstructionQuality.overallVerdict !== 'COMMERCIAL_CLEAN' && reconstructionQuality.overallVerdict !== 'NOT_APPLICABLE') {
            peopleRemoval.status = 'PEOPLE_REMOVED_REVIEW_RECOMMENDED';
            warnings.push(`Final delivered master flagged ${reconstructionQuality.flaggedRegionCount} region(s) for visual review (${reconstructionQuality.overallVerdict}); inspect before/after or keep original.`);
          }
        } catch (audErr) {
          recordStage('FINAL_MASTER_VISUAL_QUALITY_AUDIT', 'AUDIT_ERROR', { error: audErr.message });
        }
      }

      const versionId = `bver-free-${ts}-${tag}`;
      const assetId = `asset-free-${ts}-${tag}`;
      const totalLatencyMs = Date.now() - tStart;

      // Determine overall honest status
      let overallStatus = 'COMPLETED_CLEAN';
      if (peopleRemoval.status === 'PROVIDER_UNAVAILABLE') overallStatus = 'DEGRADED_PROVIDER_UNAVAILABLE';
      else if (peopleRemoval.status === 'FAILED') overallStatus = 'DEGRADED_CLEANUP_FAILED';
      else if (peopleRemoval.status === 'PARTIAL_REMOVAL_RETRY_AVAILABLE') overallStatus = 'PARTIAL_REMOVAL_REVIEW_NEEDED';
      else if (
        peopleRemoval.status === 'PEOPLE_REMOVED_REVIEW_RECOMMENDED' ||
        (reconstructionQuality.overallVerdict && reconstructionQuality.overallVerdict !== 'COMMERCIAL_CLEAN' && reconstructionQuality.overallVerdict !== 'NOT_APPLICABLE')
      ) {
        overallStatus = 'COMPLETED_REVIEW_RECOMMENDED';
      } else if (forensics.isLowResolution || forensics.isBlurry) overallStatus = 'COMPLETED_WITH_SOURCE_QUALITY_WARNING';

      return {
        ok: true,
        status: overallStatus,
        versionId,
        assetId,
        includedInFreeBooth: true,
        commercialTokensCharged: 0,
        totalLatencyMs,
        original: {
          url: options.originalUrl || `/uploads/${path.basename(sourcePath)}`,
          width: forensics.width,
          height: forensics.height,
          aspectRatio: forensics.aspectRatio,
          bytes: forensics.fileBytes,
          sha256: forensics.sha256,
          qualityTier: forensics.qualityTier,
          isLowResolution: forensics.isLowResolution,
          isBlurry: forensics.isBlurry
        },
        master: derivMap.master,
        derivatives: derivMap,
        activeAssetUrl: derivMap.desktop4k?.url || derivMap.master.url,
        peopleRemoval,
        reconstructionQuality,
        superResolution: srInfo,
        geometryCorrection: masterOut.pinTransform,
        colorCorrection: masterOut.colorCorrection,
        depthMap: depthMapInfo,
        spatial3d,
        sharpnessBefore: masterOut.sharpnessBefore,
        sharpnessAfter: masterOut.sharpnessAfter,
        qualityWarnings: warnings,
        registeredUploadUrls,
        stages,
        createdAt: new Date().toISOString()
      };
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    }
  }
}

const defaultFreeBoothQualityPipeline = new FreeBoothQualityPipeline();
module.exports = {
  FreeBoothQualityPipeline,
  defaultFreeBoothQualityPipeline,
  classifyDetections,
  transformPinpointUv,
  isLocalOnnxAvailable,
  warmLocalOnnxModelCache,
  REPLICATE_MODELS
};
