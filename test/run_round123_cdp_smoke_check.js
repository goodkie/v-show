/**
 * Round 123 P0 Comprehensive End-to-End CDP Browser Verification (Audit Enhanced V5 — Security Closure)
 *
 * Addresses ChatGPT Directive #8055389535 (ROUND123-VIEWER-REPAIR-V5):
 * 1. Verifies public Preview security posture: unverified public registration rejected (403),
 *    privileged pre-registration rejected (403), legacy OTP bypasses ('123456'/'internal_dev_pass') rejected (400),
 *    isolated authenticated QA provisioner strictly gated to secret + synthetic @vshow-qa.invalid domain,
 *    and full cross-tenant / cross-project / cross-session negative 401/403 isolation proofs.
 * 2. Real Customer Portal UI Sign-In flow (/portal -> trusted CDP click on Password tab -> Input.insertText
 *    -> trusted CDP click Sign In -> organic 3d2_customer_token storage & booth list load; ZERO localStorage seeding).
 * 3. Diagnostic mode (?guided=1&ri=1): ?guided=1 Step 6 routing, 1920x1080 camera dimension
 *    retention across teardown, trusted CDP click on #ri-dl-btn & #ri-toggle-btn collapse.
 * 4. Ordinary customer view (?guided=1&ri=0&projectId=<A>): RI DIAG disabled (not in DOM),
 *    8 physical Samsung Galaxy S23 Ultra frames uploaded with Tenant A Bearer auth,
 *    natural wizard completion (startPanoramaFromGuidedCapture -> Step 7 polling -> auto-mount)
 *    with ZERO direct wizard.state injection and ZERO manual renderStep7ViewpointReady call,
 *    plus trusted CDP click on Step 7 orientation controls (#step7ViewerContainer .viewer-landscape-btn).
 * 5. Natural trusted CDP Input.dispatchMouseEvent clicks through Steps 7->8->9->10->11->12->View Live Booth,
 *    exact Job ID / Candidate ID / Asset URL / Panorama Version ID identity & decoded texture + 5-region spatial RGB.
 * 6. Mobile Portrait (344x801) & Landscape (801x344) strict containment, ZERO horizontal overflow,
 *    ZERO Booth Map occlusion, hit-testable controls, trusted drag & TRUE two-touch CDP pinch (FOV delta).
 * 7. Ordinary user-driven reopen via full browser navigation (/?projectId=<A>&ri=0) restoring persisted server
 *    panorama version, actionable texture load error + trusted retry recovery, and real server-rejected generation error flow.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execSync } = require('child_process');
const http = require('http');
const https = require('https');
const WebSocket = require('ws');
const assert = require('assert');

const BASE_ORIGIN = (process.env.TARGET_ORIGIN || process.argv[2] || 'https://3d2r-dark-minimal-flow-preview-production.up.railway.app').replace(/\/+$/, '');
const CHROME_PATH = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const RUN_TIMESTAMP = Date.now();
const USER_DATA_DIR = path.resolve(__dirname, 'chrome_tmp_profile_r123v4_' + RUN_TIMESTAMP);
const DOWNLOAD_DIR = path.resolve(__dirname, 'browser_downloads_r123v4_' + RUN_TIMESTAMP);
const EVIDENCE_DIR = path.resolve(__dirname, '../virtual-tradeshow-commercial-v1/production_artifacts/c12_3_p0_evidence');
const PORT = Number(process.env.CDP_PORT || 9226);
const PREVIEW_QA_PROVISION_SECRET = process.env.PREVIEW_QA_PROVISION_SECRET || '';

let CURRENT_GIT_HEAD = 'unknown';
try {
  CURRENT_GIT_HEAD = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
} catch (e) {}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function apiRequest(method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const fullUrl = new URL(urlPath, BASE_ORIGIN);
    const mod = fullUrl.protocol === 'https:' ? https : http;
    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = mod.request(fullUrl, { method, headers: reqHeaders }, (res) => {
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

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.msgId = 1;
    this.pending = new Map();
    this.events = new Map();
  }

  async connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.on('open', () => resolve());
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw);
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve, reject } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resolve(msg.result);
          } else if (msg.method) {
            const handlers = this.events.get(msg.method) || [];
            handlers.forEach(h => h(msg.params));
          }
        } catch (e) {}
      });
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.msgId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error('Evaluation error: ' + JSON.stringify(res.exceptionDetails));
    }
    return res.result ? res.result.value : undefined;
  }

  async trustedClickSelector(selector) {
    const pt = await this.evaluate(`
      (async () => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { found: false };
        el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const r = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const cx = Math.round(r.left + r.width / 2);
        const cy = Math.round(r.top + r.height / 2);
        const topEl = document.elementFromPoint(cx, cy);
        const hitTestable = Boolean(topEl && (topEl === el || el.contains(topEl) || topEl.contains(el)));
        return {
          found: true,
          disabled: Boolean(el.disabled),
          visible: style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0,
          inViewport: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
          hitTestable,
          topHitTag: topEl ? (topEl.id || topEl.className || topEl.tagName) : null,
          cx, cy,
          rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }
        };
      })()
    `);
    assert(pt && pt.found, `Trusted click target not found: ${selector}`);
    assert(!pt.disabled, `Trusted click target is disabled: ${selector}`);
    assert(pt.visible, `Trusted click target is not visible: ${selector}`);
    assert(pt.inViewport, `Trusted click target outside viewport: ${selector} ${JSON.stringify(pt.rect)}`);
    assert(pt.hitTestable, `Trusted click target occluded at (${pt.cx},${pt.cy}) by ${pt.topHitTag}: ${selector}`);

    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.cx, y: pt.cy, button: 'none' });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.cx, y: pt.cy, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(50);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.cx, y: pt.cy, button: 'left', buttons: 0, clickCount: 1 });
    return pt;
  }

  async trustedDrag(x1, y1, x2, y2, steps = 8) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none' });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = Math.round(x1 + (x2 - x1) * t);
      const y = Math.round(y1 + (y2 - y1) * t);
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
      await sleep(25);
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
  }

  async trustedTwoTouchPinch(cx, cy, startHalfDist, endHalfDist, steps = 6) {
    const p1Start = { x: Math.round(cx - startHalfDist), y: Math.round(cy), id: 1, radiusX: 10, radiusY: 10, force: 1 };
    const p2Start = { x: Math.round(cx + startHalfDist), y: Math.round(cy), id: 2, radiusX: 10, radiusY: 10, force: 1 };
    await this.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [p1Start, p2Start]
    });
    await sleep(35);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const d = startHalfDist + (endHalfDist - startHalfDist) * t;
      await this.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          { x: Math.round(cx - d), y: Math.round(cy), id: 1, radiusX: 10, radiusY: 10, force: 1 },
          { x: Math.round(cx + d), y: Math.round(cy), id: 2, radiusX: 10, radiusY: 10, force: 1 }
        ]
      });
      await sleep(35);
    }
    await this.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: []
    });
  }

  close() {
    if (this.ws) {
      try { this.ws.close(); } catch (e) {}
    }
  }
}

async function getDebuggerUrl(port, retries = 35) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/json/version`, (r) => {
          let body = '';
          r.on('data', chunk => body += chunk);
          r.on('end', () => resolve(JSON.parse(body)));
        }).on('error', reject);
      });
      if (res && res.webSocketDebuggerUrl) return res.webSocketDebuggerUrl;
    } catch (e) {
      await sleep(300);
    }
  }
  throw new Error(`Failed to connect to Chrome remote debugging on port ${port}`);
}

const SPATIAL_RGB_SAMPLER_JS = `
  function sampleSpatialWebglRgb(canvas, viewer) {
    const gl = (viewer && viewer.renderer && viewer.renderer.getContext()) ||
               (canvas && (canvas.getContext('webgl2') || canvas.getContext('webgl')));
    if (!gl || !gl.readPixels) return { ok: false, error: 'NO_WEBGL_CONTEXT' };
    if (viewer && typeof viewer.render === 'function') viewer.render();
    const w = gl.drawingBufferWidth || canvas.width || 300;
    const h = gl.drawingBufferHeight || canvas.height || 150;
    const patch = 5;
    const regions = [
      { name: 'center', x: Math.floor(w * 0.50), y: Math.floor(h * 0.50) },
      { name: 'topLeft', x: Math.floor(w * 0.22), y: Math.floor(h * 0.72) },
      { name: 'topRight', x: Math.floor(w * 0.78), y: Math.floor(h * 0.72) },
      { name: 'bottomLeft', x: Math.floor(w * 0.22), y: Math.floor(h * 0.28) },
      { name: 'bottomRight', x: Math.floor(w * 0.78), y: Math.floor(h * 0.28) }
    ];
    let nonZeroRgbCount = 0;
    let totalSampled = 0;
    let sumR = 0, sumG = 0, sumB = 0;
    const lumValues = [];
    const regionSummary = [];
    for (const reg of regions) {
      const rx = Math.max(0, Math.min(w - patch, reg.x - Math.floor(patch / 2)));
      const ry = Math.max(0, Math.min(h - patch, reg.y - Math.floor(patch / 2)));
      const buf = new Uint8Array(4 * patch * patch);
      gl.readPixels(rx, ry, patch, patch, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let regNonZero = 0;
      for (let i = 0; i < buf.length; i += 4) {
        const r = buf[i], g = buf[i + 1], b = buf[i + 2];
        totalSampled++;
        sumR += r; sumG += g; sumB += b;
        lumValues.push(0.299 * r + 0.587 * g + 0.114 * b);
        if (r > 15 || g > 15 || b > 15) {
          nonZeroRgbCount++;
          regNonZero++;
        }
      }
      regionSummary.push({ region: reg.name, nonZero: regNonZero, sampled: patch * patch });
    }
    const meanLum = lumValues.reduce((a, b) => a + b, 0) / Math.max(1, lumValues.length);
    const variance = lumValues.reduce((a, b) => a + Math.pow(b - meanLum, 2), 0) / Math.max(1, lumValues.length);
    const regionsWithContent = regionSummary.filter(r => r.nonZero >= 5).length;
    return {
      ok: true,
      drawingBufferWidth: w,
      drawingBufferHeight: h,
      totalSampled,
      nonZeroRgbCount,
      regionsWithContent,
      lumStdDev: Number(Math.sqrt(variance).toFixed(2)),
      avgRgb: [Math.round(sumR / totalSampled), Math.round(sumG / totalSampled), Math.round(sumB / totalSampled)],
      regionSummary
    };
  }
`;

async function runCdpSmokeCheck() {
  console.log('=== RUNNING ROUND 123 P0 ENHANCED CDP BROWSER VERIFICATION (AUDIT V7) ===');
  console.log('Target Origin:', BASE_ORIGIN);
  console.log('Local HEAD:   ', CURRENT_GIT_HEAD);
  console.log('Download Dir: ', DOWNLOAD_DIR);
  console.log('Evidence Dir: ', EVIDENCE_DIR);
  assert(Boolean(PREVIEW_QA_PROVISION_SECRET), 'PREVIEW_QA_PROVISION_SECRET environment variable is required for isolated synthetic QA tenant provisioning');

  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

  // 0. Check /api/build-info parity
  const buildInfoRes = await apiRequest('GET', '/api/build-info');
  assert.strictEqual(buildInfoRes.status, 200, '/api/build-info must return 200');
  const deployedCommitSha = buildInfoRes.body?.gitCommit || 'unknown';
  console.log('Deployed /api/build-info:', JSON.stringify(buildInfoRes.body));

  // 1. Verify Public Security Closure & Provision Isolated Synthetic Preview QA Accounts (Tenant A & Tenant B)
  console.log('\nStep 1: Verifying Public Auth Hardening, Isolated QA Provisioning & Tenant Isolation...');
  const suffix = String(RUN_TIMESTAMP) + '_' + crypto.randomBytes(3).toString('hex');
  const tenantAEmail = `preview-tenant-a-${suffix}@vshow-qa.invalid`;
  const tenantBEmail = `preview-tenant-b-${suffix}@vshow-qa.invalid`;
  const tenantAPassword = 'PreviewCustA!' + crypto.randomBytes(8).toString('hex');
  const tenantBPassword = 'PreviewCustB!' + crypto.randomBytes(8).toString('hex');

  // 1A. Verify public unverified registration, privileged pre-registration, legacy OTP bypasses & unauthenticated provisioner are ALL BLOCKED!
  const negPublicUnverifiedReg = await apiRequest('POST', '/api/customer/auth/register', {
    email: `unverified-probe-${suffix}@vshow-qa.invalid`,
    password: 'ProbePassword!12345'
  });
  assert.strictEqual(negPublicUnverifiedReg.status, 403, `Public unverified register must be 403, got ${negPublicUnverifiedReg.status}`);

  const negPrivilegedReg = await apiRequest('POST', '/api/customer/auth/register', {
    email: 'goodkie.com@gmail.com',
    password: 'ProbePassword!12345'
  });
  assert.strictEqual(negPrivilegedReg.status, 403, `Privileged register must be 403, got ${negPrivilegedReg.status}`);

  const negLegacyOtp123 = await apiRequest('POST', '/api/customer/auth/verify-otp', {
    email: 'goodkie.com@gmail.com',
    code: '123456',
    verificationToken: 'internal_dev_pass'
  });
  assert.strictEqual(negLegacyOtp123.status, 400, `Legacy OTP bypass must be 400, got ${negLegacyOtp123.status}`);
  assert(!negLegacyOtp123.body?.token, 'Legacy OTP bypass must never return a token');

  const negProvisionNoSecret = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
    email: tenantAEmail,
    password: tenantAPassword
  });
  assert.strictEqual(negProvisionNoSecret.status, 403, `QA provisioner without secret must be 403, got ${negProvisionNoSecret.status}`);

  const negProvisionNonSynthetic = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
    email: 'real-user@example.com',
    password: tenantAPassword
  }, { 'x-preview-qa-secret': PREVIEW_QA_PROVISION_SECRET });
  assert.strictEqual(negProvisionNonSynthetic.status, 403, `QA provisioner for non-synthetic domain must be 403, got ${negProvisionNonSynthetic.status}`);

  // 1B. Provision isolated synthetic @vshow-qa.invalid Tenant A & Tenant B via authenticated QA provisioner (ordinary FREE_BOOTH privilege, zero token issued)
  const provA = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
    email: tenantAEmail,
    password: tenantAPassword,
    displayName: 'Preview Tenant A',
    businessName: 'Preview Tenant A Booth'
  }, { 'x-preview-qa-secret': PREVIEW_QA_PROVISION_SECRET });
  assert.strictEqual(provA.status, 201, `Tenant A provision failed (${provA.status}): ${provA.raw}`);
  assert.strictEqual(provA.body.account.entitlement, 'FREE BOOTH');
  assert(!provA.body.token, 'Provisioner must not issue a bypass token');

  const provB = await apiRequest('POST', '/api/internal-qa/preview-tenants/provision', {
    email: tenantBEmail,
    password: tenantBPassword,
    displayName: 'Preview Tenant B',
    businessName: 'Preview Tenant B Booth'
  }, { 'x-preview-qa-secret': PREVIEW_QA_PROVISION_SECRET });
  assert.strictEqual(provB.status, 201, `Tenant B provision failed (${provB.status}): ${provB.raw}`);
  assert.strictEqual(provB.body.account.entitlement, 'FREE BOOTH');
  assert(!provB.body.token, 'Provisioner must not issue a bypass token');

  // Normal login via /api/customer/auth/login (used for API setup & Tenant B cross-tenant negative probes; browser will log in through real /portal UI!)
  const loginA = await apiRequest('POST', '/api/customer/auth/login', {
    email: tenantAEmail,
    password: tenantAPassword
  });
  assert.strictEqual(loginA.status, 200, `Tenant A login failed (${loginA.status})`);
  const tokenA = loginA.body.token;
  assert(tokenA && tokenA.startsWith('cust-sess-'), 'Tenant A must receive a real customer session token');
  assert.strictEqual(loginA.body.authMethod, 'CUSTOMER_PASSWORD');
  assert.strictEqual(loginA.body.account?.entitlement, 'FREE BOOTH');

  const loginB = await apiRequest('POST', '/api/customer/auth/login', {
    email: tenantBEmail,
    password: tenantBPassword
  });
  assert.strictEqual(loginB.status, 200, `Tenant B login failed (${loginB.status})`);
  const tokenB = loginB.body.token;
  assert(tokenB && tokenB.startsWith('cust-sess-'), 'Tenant B must receive a real customer session token');

  // Create isolated booths for Tenant A and Tenant B
  const boothARes = await apiRequest('POST', '/api/customer/booths/create', {
    boothName: `Isolated R123V5 Booth A ${suffix}`,
    companyName: 'Preview QA Tenant A'
  }, { Authorization: `Bearer ${tokenA}` });
  assert.strictEqual(boothARes.status, 200, `Create Booth A failed (${boothARes.status}): ${boothARes.raw}`);
  const projectAId = boothARes.body.booth.id;

  const boothBRes = await apiRequest('POST', '/api/customer/booths/create', {
    boothName: `Isolated R123V5 Booth B ${suffix}`,
    companyName: 'Preview QA Tenant B'
  }, { Authorization: `Bearer ${tokenB}` });
  assert.strictEqual(boothBRes.status, 200, `Create Booth B failed (${boothBRes.status}): ${boothBRes.raw}`);
  const projectBId = boothBRes.body.booth.id;

  // Negative Auth & Cross-Tenant Isolation Proofs across ALL private routes (must all fail closed with 401/403!)
  const negUnauthFrame = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
    captureSessionId: 'neg_sess_unauth',
    candidateId: 'neg_c1',
    dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
  });
  assert.strictEqual(negUnauthFrame.status, 401, `Unauth candidate-frame must be 401, got ${negUnauthFrame.status}`);

  const negBypassFrame = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
    captureSessionId: 'neg_sess_bypass',
    candidateId: 'neg_c2',
    dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
  }, { 'x-booth-edit-token': 'dev_bypass_token' });
  assert.strictEqual(negBypassFrame.status, 403, `dev_bypass_token candidate-frame must be 403, got ${negBypassFrame.status}`);

  const negCrossTenantFrame = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
    captureSessionId: 'neg_sess_cross',
    candidateId: 'neg_c3',
    dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
  }, { Authorization: `Bearer ${tokenB}` });
  assert.strictEqual(negCrossTenantFrame.status, 403, `Cross-tenant B candidate-frame on Project A must be 403, got ${negCrossTenantFrame.status}`);

  const negUnauthKeyframes = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/keyframes`, {
    captureSessionId: 'neg_sess_kf',
    keyframes: []
  });
  assert.strictEqual(negUnauthKeyframes.status, 401, `Unauth keyframes must be 401, got ${negUnauthKeyframes.status}`);

  const negCrossTenantKeyframes = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/keyframes`, {
    captureSessionId: 'neg_sess_kf',
    keyframes: []
  }, { Authorization: `Bearer ${tokenB}` });
  assert.strictEqual(negCrossTenantKeyframes.status, 403, `Cross-tenant B keyframes must be 403, got ${negCrossTenantKeyframes.status}`);

  const negUnauthDraftTour = await apiRequest('GET', `/api/projects/${projectAId}/tour`);
  assert.strictEqual(negUnauthDraftTour.status, 401, `Unauth GET draft tour must be 401, got ${negUnauthDraftTour.status}`);

  const negCrossTenantDraftTour = await apiRequest('GET', `/api/projects/${projectAId}/tour`, null, { Authorization: `Bearer ${tokenB}` });
  assert.strictEqual(negCrossTenantDraftTour.status, 403, `Cross-tenant B GET draft tour must be 403, got ${negCrossTenantDraftTour.status}`);

  const negUnauthWizardState = await apiRequest('GET', `/api/projects/${projectAId}/wizard-state`);
  assert.strictEqual(negUnauthWizardState.status, 401, `Unauth GET wizard-state must be 401, got ${negUnauthWizardState.status}`);

  const negUnauthPrivateFreeFunnel = await apiRequest('GET', `/api/free-funnel/projects/${projectAId}`);
  assert.strictEqual(negUnauthPrivateFreeFunnel.status, 401, `Unauth GET private free-funnel project must be 401, got ${negUnauthPrivateFreeFunnel.status}`);

  const negCrossTenantPrivateFreeFunnel = await apiRequest('GET', `/api/free-funnel/projects/${projectAId}`, null, { Authorization: `Bearer ${tokenB}` });
  assert.strictEqual(negCrossTenantPrivateFreeFunnel.status, 403, `Cross-tenant B GET private free-funnel project must be 403, got ${negCrossTenantPrivateFreeFunnel.status}`);

  const negUnauthStorageAudit = await apiRequest('GET', '/api/internal-qa/guided-capture/storage-audit');
  assert.strictEqual(negUnauthStorageAudit.status, 401, `Unauth storage-audit must be 401, got ${negUnauthStorageAudit.status}`);

  const negUnauthStart = await apiRequest('POST', `/api/projects/${projectAId}/panorama/start`, {
    captureSessionId: 'neg_sess_unauth',
    closureConfirmed: true
  });
  assert.strictEqual(negUnauthStart.status, 401, `Unauth panorama/start must be 401, got ${negUnauthStart.status}`);

  const negBypassStart = await apiRequest('POST', `/api/projects/${projectAId}/panorama/start`, {
    captureSessionId: 'neg_sess_bypass',
    closureConfirmed: true
  }, { 'x-booth-edit-token': 'dev_bypass_token' });
  assert.strictEqual(negBypassStart.status, 403, `dev_bypass_token panorama/start must be 403, got ${negBypassStart.status}`);

  const negCrossTenantStart = await apiRequest('POST', `/api/projects/${projectAId}/panorama/start`, {
    captureSessionId: 'neg_sess_cross',
    closureConfirmed: true
  }, { Authorization: `Bearer ${tokenB}` });
  assert.strictEqual(negCrossTenantStart.status, 403, `Cross-tenant B panorama/start on Project A must be 403, got ${negCrossTenantStart.status}`);

  const negCrossTenantProjectGet = await apiRequest('GET', `/api/projects/${projectAId}`, null, {
    Authorization: `Bearer ${tokenB}`
  });
  assert.strictEqual(negCrossTenantProjectGet.status, 403, `Cross-tenant B GET Project A must be 403, got ${negCrossTenantProjectGet.status}`);

  // Round 123 V6 live boundary checks (A: malformed resource IDs, B: legacy claim, C: static root lockdown)
  const negMalformedCandId = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
    captureSessionId: `neg_sess_v6_${Date.now()}`,
    candidateId: '../outside_escape',
    dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
  }, { Authorization: `Bearer ${tokenA}` });
  assert.strictEqual(negMalformedCandId.status, 400, `Malformed candidateId must be 400, got ${negMalformedCandId.status}`);

  const negMalformedKfId = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/keyframes`, {
    captureSessionId: `neg_sess_v6_${Date.now()}`,
    keyframes: [{ keyframeId: '../escape_kf', index: 1, dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' }]
  }, { Authorization: `Bearer ${tokenA}` });
  assert.strictEqual(negMalformedKfId.status, 400, `Malformed keyframeId must be 400, got ${negMalformedKfId.status}`);

  const negUnauthLegacyClaim = await apiRequest('POST', `/api/free-funnel/projects/${projectAId}/claim-account`, {
    email: tenantBEmail,
    name: 'Unauth Claim Attempt'
  });
  assert.strictEqual(negUnauthLegacyClaim.status, 401, `Unauth legacy claim must be 401, got ${negUnauthLegacyClaim.status}`);

  const negForeignLegacyClaim = await apiRequest('POST', `/api/free-funnel/projects/${projectAId}/claim-account`, {
    email: tenantBEmail,
    name: 'Foreign Claim Attempt'
  }, { Authorization: `Bearer ${tokenB}` });
  assert.strictEqual(negForeignLegacyClaim.status, 403, `Foreign legacy claim must be 403, got ${negForeignLegacyClaim.status}`);

  const negStaticPackageJson = await apiRequest('GET', '/package.json');
  assert.notStrictEqual(negStaticPackageJson.status, 200, `Static /package.json must NOT return 200, got ${negStaticPackageJson.status}`);

  const negStaticServerJs = await apiRequest('GET', '/server/index.js');
  assert.notStrictEqual(negStaticServerJs.status, 200, `Static /server/index.js must NOT return 200, got ${negStaticServerJs.status}`);

  const negStaticDataDb = await apiRequest('GET', '/data/db.json');
  assert.notStrictEqual(negStaticDataDb.status, 200, `Static /data/db.json must NOT return 200, got ${negStaticDataDb.status}`);

  const posOwnerProjectGet = await apiRequest('GET', `/api/projects/${projectAId}`, null, {
    Authorization: `Bearer ${tokenA}`
  });
  assert.strictEqual(posOwnerProjectGet.status, 200, `Owner Tenant A GET Project A must be 200, got ${posOwnerProjectGet.status}`);

  const authIsolationEvidence = {
    authMethod: 'CUSTOMER_PASSWORD_VIA_PORTAL_UI',
    provisioningMode: 'ISOLATED_AUTHENTICATED_PREVIEW_QA_PROVISIONER',
    tenantAAccountId: loginA.body.account.id,
    tenantBAccountId: loginB.body.account.id,
    tenantAEntitlement: loginA.body.account.entitlement,
    tenantBEntitlement: loginB.body.account.entitlement,
    projectAId,
    projectBId,
    devBypassUsed: false,
    negativeChecks: {
      publicUnverifiedRegisterStatus: negPublicUnverifiedReg.status,
      privilegedIdentityRegisterStatus: negPrivilegedReg.status,
      legacyOtpBypassStatus: negLegacyOtp123.status,
      provisionerNoSecretStatus: negProvisionNoSecret.status,
      provisionerNonSyntheticEmailStatus: negProvisionNonSynthetic.status,
      unauthCandidateFrameStatus: negUnauthFrame.status,
      devBypassCandidateFrameStatus: negBypassFrame.status,
      crossTenantCandidateFrameStatus: negCrossTenantFrame.status,
      unauthKeyframesStatus: negUnauthKeyframes.status,
      crossTenantKeyframesStatus: negCrossTenantKeyframes.status,
      unauthDraftTourReadStatus: negUnauthDraftTour.status,
      crossTenantDraftTourReadStatus: negCrossTenantDraftTour.status,
      unauthWizardStateStatus: negUnauthWizardState.status,
      unauthPrivateProjectReadStatus: negUnauthPrivateFreeFunnel.status,
      crossTenantPrivateProjectReadStatus: negCrossTenantPrivateFreeFunnel.status,
      unauthInternalStorageAuditStatus: negUnauthStorageAudit.status,
      unauthPanoramaStartStatus: negUnauthStart.status,
      devBypassPanoramaStartStatus: negBypassStart.status,
      crossTenantPanoramaStartStatus: negCrossTenantStart.status,
      crossTenantProjectGetStatus: negCrossTenantProjectGet.status,
      malformedCandidateIdStatus: negMalformedCandId.status,
      malformedKeyframeIdStatus: negMalformedKfId.status,
      unauthLegacyClaimStatus: negUnauthLegacyClaim.status,
      foreignLegacyClaimStatus: negForeignLegacyClaim.status,
      staticPackageJsonStatus: negStaticPackageJson.status,
      staticServerJsStatus: negStaticServerJs.status,
      staticDataDbStatus: negStaticDataDb.status
    },
    positiveOwnerProjectGetStatus: posOwnerProjectGet.status
  };
  console.log('  [PASS] Step 1: Public auth hardening, gated synthetic QA provisioning & full 401/403 isolation verified.');

  // Load 8 retained physical Samsung Galaxy S23 Ultra candidate frames (LLST42 C001..C008)
  const candBaseDir = path.resolve(__dirname, '../virtual-tradeshow-commercial-v1/production_artifacts/mobile_runtime_inspector/LLST42/candidates');
  const physicalFrames = [];
  for (let i = 1; i <= 8; i++) {
    const id = 'C' + String(i).padStart(3, '0');
    const fp = path.join(candBaseDir, id + '.jpg');
    assert(fs.existsSync(fp), `Physical candidate frame missing: ${fp}`);
    const buf = fs.readFileSync(fp);
    physicalFrames.push({
      candidateId: 'cand_' + id.toLowerCase(),
      keyframeId: 'KF' + String(i).padStart(2, '0'),
      index: i,
      angle: (i - 1) * 9,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      dataUrl: 'data:image/jpeg;base64,' + buf.toString('base64')
    });
  }

  // Spawn isolated Chrome
  console.log('\nSpawning isolated headless Chrome for CDP verification...');
  const diagUrl = `${BASE_ORIGIN}/?guided=1&ri=1&projectId=${encodeURIComponent(projectAId)}`;
  const chromeArgs = [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${USER_DATA_DIR}`,
    '--headless=new',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--window-size=1280,800',
    'about:blank'
  ];

  const chromeProc = spawn(CHROME_PATH, chromeArgs, { stdio: 'ignore' });
  let client = null;

  try {
    const wsUrl = await getDebuggerUrl(PORT);
    const pages = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${PORT}/json/list`, r => {
        let b = '';
        r.on('data', c => b += c);
        r.on('end', () => resolve(JSON.parse(b)));
      }).on('error', reject);
    });
    const page = pages.find(p => p.type === 'page');
    assert(page, 'No Chrome target page found');

    client = new CdpClient(page.webSocketDebuggerUrl);
    await client.connect();
    client.events.set('Runtime.exceptionThrown', [(params) => {
      console.error('  [PAGE EXCEPTION]:', params?.exceptionDetails?.text, params?.exceptionDetails?.exception?.description || '');
    }]);
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('DOM.enable');
    try {
      await client.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: DOWNLOAD_DIR,
        eventsEnabled: true
      });
    } catch (e) {
      await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR });
    }
    await client.send('Page.navigate', { url: diagUrl });

    // 2. Diagnostic Mode (?guided=1&ri=1): Router + 1920x1080 retention + trusted #ri-dl-btn click + collapse
    console.log('\nStep 2: Verifying ?guided=1 Router, 1920x1080 Retention & Trusted #ri-dl-btn Download...');
    for (let i = 0; i < 60; i++) {
      const ready = await client.evaluate(`Boolean(window.setupWizard && window.setupWizard.currentStep === 6)`);
      if (ready) break;
      await sleep(300);
    }
    const routerCheck = await client.evaluate(`({ href: location.href, readyState: document.readyState, hasWizard: Boolean(window.setupWizard), currentStep: window.setupWizard?.currentStep, projectId: window.setupWizard?.getProjectId(), hudVisible: Boolean(document.getElementById('ri-live-diagnostic-hud')) })`);
    console.log('  Step 2 routerCheck:', JSON.stringify(routerCheck));
    assert.strictEqual(routerCheck.currentStep, 6, '?guided=1 must open Step 6');
    assert.strictEqual(routerCheck.projectId, projectAId, 'getProjectId must resolve URL projectId');
    assert.strictEqual(routerCheck.hudVisible, true, 'Diagnostic HUD must mount when ri=1');

    const teardownRes = await client.evaluate(`
      (() => {
        const ctrl = window.setupWizard?.guidedCaptureController || window.guidedCaptureController;
        const mockVideo = document.createElement('canvas');
        mockVideo.width = 1920; mockVideo.height = 1080;
        mockVideo.videoWidth = 1920; mockVideo.videoHeight = 1080; mockVideo.readyState = 4;
        ctrl.videoElement = mockVideo;
        ctrl.processVideoFrame();
        ctrl.riDiagnosticHelper.recordMilestone('CDP_V4_CAPTURE_ACTIVE', { width: 1920, height: 1080 });
        const activeDims = ctrl.riDiagnosticHelper.getCameraDimensions();
        ctrl.videoElement = null;
        const afterDims = ctrl.riDiagnosticHelper.getCameraDimensions();
        const dump = ctrl.riDiagnosticHelper.getFullDiagnosticDump();
        return { activeDims, afterDims, dumpDims: dump.environment.cameraDimensions, measuredDims: dump.environment.measuredCaptureDimensions };
      })()
    `);
    assert.strictEqual(teardownRes.activeDims.width, 1920);
    assert.strictEqual(teardownRes.afterDims.width, 0);
    assert.strictEqual(teardownRes.dumpDims.width, 1920);
    assert.strictEqual(teardownRes.dumpDims.height, 1080);
    assert.strictEqual(teardownRes.measuredDims.width, 1920);

    await client.trustedClickSelector('#ri-dl-btn');
    let downloadedJsonPath = null;
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      const f = fs.readdirSync(DOWNLOAD_DIR).find(x => x.startsWith('RI-DIAG') && x.endsWith('.json'));
      if (f) { downloadedJsonPath = path.join(DOWNLOAD_DIR, f); break; }
    }
    assert(downloadedJsonPath, 'RI-DIAG JSON must download via trusted click');
    const diagData = JSON.parse(fs.readFileSync(downloadedJsonPath, 'utf8'));
    assert.strictEqual(diagData.environment.cameraDimensions.width, 1920);
    assert.strictEqual(diagData.environment.cameraDimensions.height, 1080);
    assert(diagData.postCaptureMilestones.some(m => m.type === 'CDP_V4_CAPTURE_ACTIVE'));

    // Verify #ri-toggle-btn collapses HUD cleanly via trusted click
    await client.trustedClickSelector('#ri-toggle-btn');
    const hudCollapsed = await client.evaluate(`window.getComputedStyle(document.getElementById('ri-dl-btn')).display === 'none'`);
    assert.strictEqual(hudCollapsed, true, '#ri-toggle-btn trusted click must collapse RI DIAG HUD');
    console.log('  [PASS] Step 2: ?guided=1 router, 1920x1080 retention, trusted #ri-dl-btn download & HUD collapse verified.');

    // 2.5 Real Customer Portal Authentication UI Flow (/portal -> ZERO localStorage.setItem seeding!)
    console.log('\nStep 2.5: Verifying Real Customer Portal Sign-In UI End-to-End (/portal, ZERO localStorage seeding)...');
    await client.evaluate(`(() => { localStorage.removeItem('3d2_customer_token'); localStorage.removeItem('customerToken'); localStorage.removeItem('token'); })()`);
    await client.send('Page.navigate', { url: `${BASE_ORIGIN}/portal` });
    let portalAuthModalReady = false;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      portalAuthModalReady = await client.evaluate(`(() => {
        const m = document.getElementById('authModal');
        return Boolean(m && window.getComputedStyle(m).display !== 'none' && !localStorage.getItem('3d2_customer_token') && document.getElementById('btnAuthModePassword'));
      })()`);
      if (portalAuthModalReady) break;
    }
    assert.strictEqual(portalAuthModalReady, true, '/portal must display #authModal with empty localStorage before login');

    // Trusted CDP click to switch to Password Sign-In tab
    await client.trustedClickSelector('#btnAuthModePassword');
    await sleep(150);
    // Focus & type synthetic Tenant A credentials via CDP Input.insertText (credentials never logged!)
    await client.trustedClickSelector('#authPasswordEmailInput');
    await client.send('Input.insertText', { text: tenantAEmail });
    await client.trustedClickSelector('#authPasswordInput');
    await client.send('Input.insertText', { text: tenantAPassword });
    await client.trustedClickSelector('#btnPasswordLogin');

    let portalSignedInState = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      portalSignedInState = await client.evaluate(`(() => {
        const m = document.getElementById('authModal');
        const tok = localStorage.getItem('3d2_customer_token');
        const authModalHidden = !m || window.getComputedStyle(m).display === 'none';
        const bodyText = document.body ? document.body.innerText : '';
        return {
          signedIn: Boolean(tok && tok.startsWith('cust-sess-') && authModalHidden),
          authModalHidden,
          tokenPrefixValid: Boolean(tok && tok.startsWith('cust-sess-')),
          boothVisibleInPortal: bodyText.includes('Isolated R123V5 Booth A') || bodyText.includes('Preview QA Tenant A')
        };
      })()`);
      if (portalSignedInState && portalSignedInState.signedIn && portalSignedInState.boothVisibleInPortal) break;
    }
    assert(portalSignedInState && portalSignedInState.signedIn, `Real /portal UI sign-in failed: ${JSON.stringify(portalSignedInState)}`);
    assert.strictEqual(portalSignedInState.boothVisibleInPortal, true, 'Tenant A booth must load organically in /portal after UI sign-in');
    authIsolationEvidence.portalUiAuth = {
      verified: true,
      seededLocalStorageUsed: false,
      authModalHidden: portalSignedInState.authModalHidden,
      tokenPrefixValid: portalSignedInState.tokenPrefixValid,
      boothVisibleInPortal: portalSignedInState.boothVisibleInPortal
    };
    console.log('  [PASS] Step 2.5: Real /portal UI authentication completed organically (zero localStorage seeding).');

    // 3. Switch to Ordinary Customer View (?guided=1&ri=0&projectId=<A>, RI DIAG DISABLED!) on Mobile Portrait (344x801)
    console.log('\nStep 3: Ordinary Customer View (?ri=0, Mobile 344x801) -> Natural Capture-to-Step-7 Pipeline (NO wizard.state injection)...');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 344,
      height: 801,
      deviceScaleFactor: 2,
      mobile: true
    });
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

    const ordinaryUrl = `${BASE_ORIGIN}/?guided=1&ri=0&projectId=${encodeURIComponent(projectAId)}`;
    await client.send('Page.navigate', { url: ordinaryUrl });
    for (let i = 0; i < 60; i++) {
      await sleep(300);
      const ready = await client.evaluate(`Boolean(location.search.includes('ri=0') && window.setupWizard && window.setupWizard.currentStep === 6)`);
      if (ready) break;
    }

    const ordinaryCheck = await client.evaluate(`({
      currentStep: window.setupWizard?.currentStep,
      projectId: window.setupWizard?.getProjectId(),
      riHudPresent: Boolean(document.getElementById('ri-live-diagnostic-hud')),
      riHelperEnabled: Boolean(window.setupWizard?.guidedCaptureController?.riDiagnosticHelper?.isEnabled)
    })`);
    assert.strictEqual(ordinaryCheck.currentStep, 6);
    assert.strictEqual(ordinaryCheck.projectId, projectAId);
    assert.strictEqual(ordinaryCheck.riHudPresent, false, 'Ordinary user view (?ri=0) must NOT mount #ri-live-diagnostic-hud');
    assert.strictEqual(ordinaryCheck.riHelperEnabled, false, 'RI helper must be disabled when ri=0');

    // Upload 8 real physical S23 Ultra frames via Tenant A's normal Bearer auth (NO dev_bypass_token!)
    const captureSessionId = 'sess_r123v5_' + RUN_TIMESTAMP;
    const frameStatuses = [];
    for (const f of physicalFrames) {
      const r = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/candidate-frame`, {
        projectId: projectAId,
        captureSessionId,
        candidateId: f.candidateId,
        index: f.index,
        estimatedYawDeg: f.angle,
        relativeRotationDeg: f.angle,
        dataUrl: f.dataUrl
      }, { Authorization: `Bearer ${tokenA}` });
      assert.strictEqual(r.status, 200, `Upload ${f.candidateId} failed (${r.status}): ${r.raw}`);
      frameStatuses.push({ candidateId: f.candidateId, status: r.status, sha256: r.body?.sha256 });
    }

    // Cross-tenant capture-pool read on Tenant A's REAL active capture session must fail closed (403)!
    const negCrossTenantPool = await apiRequest('GET', `/api/projects/${projectAId}/guided-capture/candidate-pool/${captureSessionId}`, null, {
      Authorization: `Bearer ${tokenB}`
    });
    assert.strictEqual(negCrossTenantPool.status, 403, `Cross-tenant B candidate-pool read must be 403, got ${negCrossTenantPool.status}`);
    // Cross-project capture-pool read (Tenant B using Project B's URL with Tenant A's captureSessionId!) must fail closed (403)!
    const negCrossProjectSession = await apiRequest('GET', `/api/projects/${projectBId}/guided-capture/candidate-pool/${captureSessionId}`, null, {
      Authorization: `Bearer ${tokenB}`
    });
    assert.strictEqual(negCrossProjectSession.status, 403, `Cross-project session read via Project B must be 403, got ${negCrossProjectSession.status}`);
    authIsolationEvidence.negativeChecks.crossTenantCapturePoolReadStatus = negCrossTenantPool.status;
    authIsolationEvidence.negativeChecks.crossProjectSessionReadStatus = negCrossProjectSession.status;

    const finRes = await apiRequest('POST', `/api/projects/${projectAId}/guided-capture/finalize-capture`, {
      projectId: projectAId,
      captureSessionId,
      previewFrameCount: 90,
      candidateFrameCount: physicalFrames.length,
      acceptedCandidateCount: physicalFrames.length,
      accumulatedRotation: 63,
      closureConfirmed: true,
      captureCompletionReason: 'VISUAL_LOOP_CONFIRMED',
      guidanceMode: 'CONTINUOUS_PANO_RING'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(finRes.status, 200, `Finalize capture failed (${finRes.status}): ${finRes.raw}`);

    // Trigger NATURAL wizard completion flow (NO wizard.state injection, NO manual renderStep7ViewpointReady!)
    const keyframesPayload = physicalFrames.map(f => ({
      keyframeId: f.keyframeId,
      index: f.index,
      candidateId: f.candidateId,
      estimatedYawDeg: f.angle,
      hash: f.sha256
    }));

    const startRes = await client.evaluate(`
      (async () => {
        const w = window.setupWizard;
        await w.startPanoramaFromGuidedCapture({
          captureSessionId: ${JSON.stringify(captureSessionId)},
          canonicalKeyframeCount: ${physicalFrames.length},
          closureConfirmed: true,
          keyframes: ${JSON.stringify(keyframesPayload)}
        });
        return {
          currentStep: w.currentStep,
          jobId: w.state.currentPanoramaJobId,
          status: w.state.panoramaJobStatus
        };
      })()
    `);
    assert.strictEqual(startRes.currentStep, 7, 'Natural startPanoramaFromGuidedCapture must advance wizard to Step 7');
    assert(Boolean(startRes.jobId), 'Wizard must receive authoritative jobId from server');
    const generatedJobId = startRes.jobId;
    console.log(`  Natural wizard triggered jobId=${generatedJobId} -> waiting for wizard polling to auto-mount Step 7 viewer...`);

    // Verify Tenant B & Unauthenticated requests to Tenant A's panorama job are DENIED (403 & 401)!
    const negUnauthJob = await apiRequest('GET', `/api/panorama-jobs/${generatedJobId}`);
    assert.strictEqual(negUnauthJob.status, 401, `Unauth GET /api/panorama-jobs/${generatedJobId} must be 401, got ${negUnauthJob.status}`);
    const negCrossTenantJob = await apiRequest('GET', `/api/panorama-jobs/${generatedJobId}`, null, {
      Authorization: `Bearer ${tokenB}`
    });
    assert.strictEqual(negCrossTenantJob.status, 403, `Cross-tenant B GET /api/panorama-jobs/${generatedJobId} must be 403, got ${negCrossTenantJob.status}`);
    authIsolationEvidence.negativeChecks.unauthJobPollStatus = negUnauthJob.status;
    authIsolationEvidence.negativeChecks.crossTenantJobPollStatus = negCrossTenantJob.status;

    // Wait for wizard's OWN polling interval to reach READY and auto-render Step 7 PanoramicBoothViewer
    let step7State = null;
    for (let i = 0; i < 180; i++) {
      await sleep(1000);
      step7State = await client.evaluate(`
        (() => {
          ${SPATIAL_RGB_SAMPLER_JS}
          const w = window.setupWizard;
          if (!w || w.state.panoramaJobStatus !== 'READY' || !w.step7Viewer) {
            return { ready: false, status: w?.state?.panoramaJobStatus || null, step: w?.currentStep || null };
          }
          const v = w.step7Viewer;
          const vs = v.getViewState();
          if (!vs.textureDecoded) return { ready: false, status: 'DECODING_TEXTURE', requested: vs.requestedTextureUrl };
          const c = document.getElementById('step7ViewerContainer');
          const canvas = document.getElementById('step7ViewerCanvas');
          const rect = c.getBoundingClientRect();
          const lsBtn = c.querySelector('.viewer-landscape-btn');
          const lsRect = lsBtn ? lsBtn.getBoundingClientRect() : null;
          const lsHit = lsRect ? document.elementFromPoint(lsRect.left + lsRect.width / 2, lsRect.top + lsRect.height / 2) : null;
          const rotatePrompt = c.querySelector('.viewer-rotate-prompt');
          const rgb = sampleSpatialWebglRgb(canvas, v);
          return {
            ready: true,
            jobId: w.state.currentPanoramaJob?.jobId,
            candidateId: w.state.currentPanoramaJob?.candidate?.candidateId,
            stitchedPanoramaUrl: w.state.currentPanoramaJob?.candidate?.stitchedPanoramaUrl || w.state.currentPanoramaJob?.candidate?.masterUrl,
            versionId: window.activeProjectData?.activePanoramaVersionId,
            viewState: vs,
            rgb,
            containerRect: { left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) },
            viewport: { w: window.innerWidth, h: window.innerHeight, scrollWidth: document.documentElement.scrollWidth },
            lsBtnHitTestable: Boolean(lsHit && (lsHit === lsBtn || lsBtn.contains(lsHit))),
            rotatePromptVisible: Boolean(rotatePrompt && window.getComputedStyle(rotatePrompt).display !== 'none'),
            riHudPresent: Boolean(document.getElementById('ri-live-diagnostic-hud'))
          };
        })()
      `);
      if (step7State && step7State.ready) break;
      if (step7State && step7State.status === 'FAILED') {
        throw new Error('Panorama job failed during Step 7 polling');
      }
    }
    assert(step7State && step7State.ready, `Step 7 failed to auto-mount ready viewer: ${JSON.stringify(step7State)}`);

    const expectedJobId = step7State.jobId;
    const expectedCandidateId = step7State.candidateId;
    const expectedAssetUrl = step7State.stitchedPanoramaUrl;
    const expectedVersionId = step7State.versionId;

    assert.strictEqual(expectedJobId, generatedJobId, 'Job ID must match server-created job');
    assert(Boolean(expectedAssetUrl && expectedAssetUrl.startsWith('/uploads/')), `Expected generated /uploads/ asset, got ${expectedAssetUrl}`);

    // Round 123 V6/V7 Finding C live verification: private draft panorama bytes MUST be 401 unauth, 403 foreign, 200 owner,
    // AND foreign Tenant B attempting to reference Tenant A's private /uploads/ asset via viewpoint creation MUST fail 403!
    const privAssetUnauth = await apiRequest('GET', expectedAssetUrl);
    assert.strictEqual(privAssetUnauth.status, 401, `Unauth direct GET private draft asset ${expectedAssetUrl} must be 401, got ${privAssetUnauth.status}`);
    const privAssetForeign = await apiRequest('GET', expectedAssetUrl, null, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(privAssetForeign.status, 403, `Foreign Tenant B GET private draft asset ${expectedAssetUrl} must be 403, got ${privAssetForeign.status}`);
    const tourBCreate = await apiRequest('POST', `/api/projects/${projectBId}/tour`, { name: 'V7 Tenant B Probe Tour' }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(tourBCreate.status, 200, `Tenant B tour create failed: ${tourBCreate.status}`);
    const negForeignVpAssetRef = await apiRequest('POST', `/api/projects/${projectBId}/tour/viewpoints`, {
      tourId: tourBCreate.body.tour.id,
      name: 'Foreign Asset Ref Probe',
      panoramaUrl: expectedAssetUrl
    }, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(negForeignVpAssetRef.status, 403, `Foreign Tenant B referencing Tenant A asset in viewpoint must be 403, got ${negForeignVpAssetRef.status}`);
    const privAssetForeignAfterRef = await apiRequest('GET', expectedAssetUrl, null, { Authorization: `Bearer ${tokenB}` });
    assert.strictEqual(privAssetForeignAfterRef.status, 403, `Foreign Tenant B GET after rejected viewpoint ref must remain 403, got ${privAssetForeignAfterRef.status}`);
    const privAssetOwner = await apiRequest('GET', expectedAssetUrl, null, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(privAssetOwner.status, 200, `Authorized Owner Tenant A GET private draft asset ${expectedAssetUrl} must be 200, got ${privAssetOwner.status}`);
    authIsolationEvidence.negativeChecks.unauthPrivateAssetReadStatus = privAssetUnauth.status;
    authIsolationEvidence.negativeChecks.foreignPrivateAssetReadStatus = privAssetForeign.status;
    authIsolationEvidence.negativeChecks.foreignViewpointAssetRefStatus = negForeignVpAssetRef.status;
    authIsolationEvidence.negativeChecks.foreignPrivateAssetAfterRefStatus = privAssetForeignAfterRef.status;
    authIsolationEvidence.positiveOwnerPrivateAssetReadStatus = privAssetOwner.status;
    assert.strictEqual(step7State.viewState.jobId, expectedJobId, 'Step 7 viewer jobId identity mismatch');
    assert.strictEqual(step7State.viewState.candidateId, expectedCandidateId, 'Step 7 viewer candidateId identity mismatch');
    assert.strictEqual(step7State.viewState.loadedTextureUrl, expectedAssetUrl, 'Step 7 decoded texture URL must match generated asset');
    assert.strictEqual(step7State.viewState.textureDecoded, true);
    assert(step7State.viewState.textureNaturalWidth > 0 && step7State.viewState.textureNaturalHeight > 0);
    assert(step7State.rgb.nonZeroRgbCount >= 50 && step7State.rgb.regionsWithContent >= 3 && step7State.rgb.lumStdDev > 2.0,
      `Step 7 spatial WebGL RGB check failed: ${JSON.stringify(step7State.rgb)}`);
    assert(step7State.viewport.scrollWidth <= step7State.viewport.w, `Step 7 horizontal overflow: ${step7State.viewport.scrollWidth} > ${step7State.viewport.w}`);
    assert.strictEqual(step7State.lsBtnHitTestable, true, 'Step 7 [Landscape] button must be hit-testable');
    assert.strictEqual(step7State.rotatePromptVisible, true, 'Step 7 rotate prompt must be visible in portrait');
    assert.strictEqual(step7State.riHudPresent, false, 'RI DIAG must remain disabled in ordinary customer view');

    const ssStep7 = await client.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'preview_step7_mobile_portrait.png'), Buffer.from(ssStep7.data, 'base64'));

    // Verify Step 7 orientation controls via trusted CDP click on #step7ViewerContainer .viewer-landscape-btn!
    await client.evaluate(`window.__VIEWER_LANDSCAPE_STATE__ = null;`);
    await client.trustedClickSelector('#step7ViewerContainer .viewer-landscape-btn');
    let step7LandscapeState = null;
    for (let i = 0; i < 20; i++) {
      step7LandscapeState = await client.evaluate(`window.__VIEWER_LANDSCAPE_STATE__`);
      if (step7LandscapeState && step7LandscapeState.trigger === 'PREVIEW_STEP7') break;
      await sleep(150);
    }
    assert(step7LandscapeState && step7LandscapeState.trigger === 'PREVIEW_STEP7', `Step 7 [Landscape] button click did not trigger PREVIEW_STEP7: ${JSON.stringify(step7LandscapeState)}`);
    assert.strictEqual(step7LandscapeState.trustedActivation, true, 'Step 7 [Landscape] click must record trustedActivation=true');
    assert(
      step7LandscapeState.fullscreenResult === 'ENTERED' ||
      step7LandscapeState.orientationLockResult === 'LOCKED' ||
      step7LandscapeState.fallbackMode === 'CSS_LANDSCAPE_CONTAINED',
      `Step 7 [Landscape] click must activate fullscreen/lock or CSS_LANDSCAPE_CONTAINED fallback: ${JSON.stringify(step7LandscapeState)}`
    );
    console.log(`  [PASS] Step 3: Natural Step 7 auto-mount + trusted Step 7 [Landscape] control verified (job=${expectedJobId}, asset=${expectedAssetUrl}, RGB=${step7State.rgb.nonZeroRgbCount}/${step7State.rgb.totalSampled}, stdDev=${step7State.rgb.lumStdDev}).`);

    // 4. Natural Trusted CDP Click Progression (Steps 7 -> 8 -> 9 -> 10 -> 11 -> 12 -> View Live Booth) -> Official Viewer Portrait
    console.log('\nStep 4: Trusted CDP Click Progression (Steps 7 -> 12 -> View Live Booth) -> Official Viewer Portrait (344x801)...');
    const stepHistory = [7];
    for (let guard = 0; guard < 10; guard++) {
      const cur = await client.evaluate(`window.setupWizard?.currentStep`);
      if (cur >= 12) break;
      await client.trustedClickSelector('#wizardBtnPrimary');
      // Wait for async step transition (Step 11 applyTour calls APIs before reaching Step 12)
      for (let w = 0; w < 30; w++) {
        await sleep(250);
        const nextStep = await client.evaluate(`window.setupWizard?.currentStep`);
        const btnDisabled = await client.evaluate(`Boolean(document.getElementById('wizardBtnPrimary')?.disabled)`);
        if (nextStep !== cur && !btnDisabled) {
          stepHistory.push(nextStep);
          break;
        }
      }
    }
    assert.strictEqual(stepHistory[stepHistory.length - 1], 12, `Wizard must reach Step 12 via trusted clicks, got ${JSON.stringify(stepHistory)}`);

    // Click "View Live Booth" via trusted CDP click
    await client.trustedClickSelector('#wizardBtnPrimary');
    let officialPortrait = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      officialPortrait = await client.evaluate(`
        (() => {
          ${SPATIAL_RGB_SAMPLER_JS}
          const r = window.activeSpatialBoothRenderer;
          if (!r || !r.textureDecoded) return { ready: false };
          const studio = document.getElementById('freeStudioSection');
          const hero = document.getElementById('hero-funnel');
          const c = document.getElementById('viewer-container');
          const canvas = document.getElementById('three-canvas');
          const mapEl = document.getElementById('tourBoothMapContainer');
          const mobMapBtn = document.getElementById('btnToggleMobileMap');
          const lsBtn = c.querySelector('.viewer-landscape-btn');
          const presetBar = document.getElementById('immersiveViewPresetsBar');
          const rect = c.getBoundingClientRect();
          const lsRect = lsBtn ? lsBtn.getBoundingClientRect() : null;
          const lsHit = lsRect ? document.elementFromPoint(lsRect.left + lsRect.width / 2, lsRect.top + lsRect.height / 2) : null;
          const mapBtnRect = mobMapBtn ? mobMapBtn.getBoundingClientRect() : null;
          const mapBtnHit = mapBtnRect && mapBtnRect.width > 0 ? document.elementFromPoint(mapBtnRect.left + mapBtnRect.width / 2, mapBtnRect.top + mapBtnRect.height / 2) : null;
          const rgb = sampleSpatialWebglRgb(canvas, r);
          return {
            ready: true,
            studioVisible: studio ? window.getComputedStyle(studio).display !== 'none' : false,
            heroHidden: hero ? window.getComputedStyle(hero).display === 'none' : true,
            activeViewerMode: window.activeProjectData?.viewerMode,
            activePanoramaVersionId: window.activeProjectData?.activePanoramaVersionId,
            viewState: r.getViewState(),
            rgb,
            containerRect: { left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) },
            viewport: { w: window.innerWidth, h: window.innerHeight, scrollWidth: document.documentElement.scrollWidth },
            desktopMapDisplay: mapEl ? window.getComputedStyle(mapEl).display : 'none',
            mobileMapBtnHitTestable: Boolean(mapBtnHit && (mapBtnHit === mobMapBtn || mobMapBtn.contains(mapBtnHit))),
            lsBtnHitTestable: Boolean(lsHit && (lsHit === lsBtn || lsBtn.contains(lsHit))),
            lsBtnRect: lsRect ? { left: Math.round(lsRect.left), top: Math.round(lsRect.top), right: Math.round(lsRect.right), bottom: Math.round(lsRect.bottom), width: Math.round(lsRect.width), height: Math.round(lsRect.height) } : null,
            lsHitTag: lsHit ? (lsHit.tagName + '#' + (lsHit.id || '') + '.' + (typeof lsHit.className === 'string' ? lsHit.className : '')) : null,
            presetsWithinContainer: presetBar ? (presetBar.getBoundingClientRect().right <= rect.right + 2 && presetBar.getBoundingClientRect().left >= rect.left - 2) : false,
            riHudPresent: Boolean(document.getElementById('ri-live-diagnostic-hud'))
          };
        })()
      `);
      if (officialPortrait && officialPortrait.ready) break;
    }
    console.log('  Official Portrait Metrics:', JSON.stringify({ containerRect: officialPortrait?.containerRect, lsBtnRect: officialPortrait?.lsBtnRect, lsHitTag: officialPortrait?.lsHitTag, desktopMapDisplay: officialPortrait?.desktopMapDisplay, presetsWithinContainer: officialPortrait?.presetsWithinContainer }));
    assert(officialPortrait && officialPortrait.ready, 'Official viewer failed to decode texture after View Live Booth click');
    assert.strictEqual(officialPortrait.studioVisible, true);
    assert.strictEqual(officialPortrait.heroHidden, true);
    assert.strictEqual(officialPortrait.activeViewerMode, 'PANORAMIC_IMMERSIVE');
    assert.strictEqual(officialPortrait.activePanoramaVersionId, expectedVersionId, 'Official project activePanoramaVersionId must match generated version');
    assert.strictEqual(officialPortrait.viewState.panoramaVersionId, expectedVersionId, 'Official viewer panoramaVersionId identity mismatch');
    assert.strictEqual(officialPortrait.viewState.jobId, expectedJobId, 'Official viewer jobId identity mismatch');
    assert.strictEqual(officialPortrait.viewState.candidateId, expectedCandidateId, 'Official viewer candidateId identity mismatch');
    assert.strictEqual(officialPortrait.viewState.loadedTextureUrl, expectedAssetUrl, 'Official viewer decoded texture URL must match generated stitched asset');
    assert.strictEqual(officialPortrait.viewState.textureDecoded, true);
    assert(officialPortrait.rgb.nonZeroRgbCount >= 50 && officialPortrait.rgb.regionsWithContent >= 3 && officialPortrait.rgb.lumStdDev > 2.0,
      `Official portrait spatial RGB failed: ${JSON.stringify(officialPortrait.rgb)}`);
    assert.strictEqual(officialPortrait.desktopMapDisplay, 'none', 'Desktop Booth Map must NOT occlude mobile portrait viewer');
    assert.strictEqual(officialPortrait.lsBtnHitTestable, true, 'Official portrait [Landscape] button must be hit-testable');
    assert.strictEqual(officialPortrait.mobileMapBtnHitTestable, true, 'Official portrait mobile map toggle must be hit-testable');
    assert.strictEqual(officialPortrait.presetsWithinContainer, true, 'Bottom preset bar must fit inside viewer container');
    assert(officialPortrait.viewport.scrollWidth <= officialPortrait.viewport.w, `Portrait horizontal overflow: ${officialPortrait.viewport.scrollWidth} > ${officialPortrait.viewport.w}`);
    assert.strictEqual(officialPortrait.riHudPresent, false, 'RI DIAG must remain hidden in ordinary user portrait view');

    const ssOfficialPortrait = await client.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'official_viewer_mobile_portrait.png'), Buffer.from(ssOfficialPortrait.data, 'base64'));
    console.log(`  [PASS] Step 4: Official viewer portrait handoff verified (exact version=${expectedVersionId}, zero map occlusion, RGB=${officialPortrait.rgb.nonZeroRgbCount}/${officialPortrait.rgb.totalSampled}).`);

    // 5. Mobile Landscape (801x344): Full Viewport Containment, Trusted [Landscape] Click, Trusted Drag & True Two-Touch Pinch!
    console.log('\nStep 5: Mobile Landscape (801x344) Containment, Trusted Click/Drag & True Two-Touch Pinch...');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 801,
      height: 344,
      deviceScaleFactor: 2,
      mobile: true
    });
    await sleep(600);

    // Trusted click on [Landscape] button inside official viewer (clear prior state so we prove THIS click executes)
    await client.evaluate(`window.__VIEWER_LANDSCAPE_STATE__ = null;`);
    await client.trustedClickSelector('#viewer-container .viewer-landscape-btn');
    for (let i = 0; i < 40; i++) {
      const done = await client.evaluate(`Boolean(window.__VIEWER_LANDSCAPE_STATE__ && window.__VIEWER_LANDSCAPE_STATE__.trigger === 'OFFICIAL_ACTIVE')`);
      if (done) break;
      await sleep(150);
    }

    const landscapeBefore = await client.evaluate(`
      (() => {
        const c = document.getElementById('viewer-container');
        const canvas = document.getElementById('three-canvas');
        const r = c.getBoundingClientRect();
        const cr = canvas.getBoundingClientRect();
        const mapEl = document.getElementById('tourBoothMapContainer');
        const prompt = c.querySelector('.viewer-rotate-prompt');
        const lsBtn = c.querySelector('.viewer-landscape-btn');
        const lsRect = lsBtn.getBoundingClientRect();
        const lsHit = document.elementFromPoint(lsRect.left + lsRect.width / 2, lsRect.top + lsRect.height / 2);
        const mobMapBtn = document.getElementById('btnToggleMobileMap');
        const mbRect = mobMapBtn.getBoundingClientRect();
        const mbHit = document.elementFromPoint(mbRect.left + mbRect.width / 2, mbRect.top + mbRect.height / 2);
        const dragStartX = Math.round(cr.left + cr.width * 0.32);
        const dragStartY = Math.round(cr.top + cr.height * 0.25);
        const pinchCenterX = Math.round(cr.left + cr.width * 0.50);
        const pinchCenterY = Math.round(cr.top + cr.height * 0.26);
        const dragStartHit = document.elementFromPoint(dragStartX, dragStartY);
        const pinchCenterHit = document.elementFromPoint(pinchCenterX, pinchCenterY);
        return {
          viewport: { w: window.innerWidth, h: window.innerHeight, scrollWidth: document.documentElement.scrollWidth },
          containerRect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) },
          canvasCenter: { x: Math.round(cr.left + cr.width / 2), y: Math.round(cr.top + cr.height / 2) },
          dragStart: { x: dragStartX, y: dragStartY, hitsCanvas: dragStartHit === canvas },
          pinchCenter: { x: pinchCenterX, y: pinchCenterY, hitsCanvas: pinchCenterHit === canvas },
          desktopMapDisplay: mapEl ? window.getComputedStyle(mapEl).display : 'none',
          rotatePromptDisplay: prompt ? window.getComputedStyle(prompt).display : 'none',
          lsBtnHitTestable: Boolean(lsHit && (lsHit === lsBtn || lsBtn.contains(lsHit))),
          mobileMapBtnHitTestable: Boolean(mbHit && (mbHit === mobMapBtn || mobMapBtn.contains(mbHit))),
          landscapeState: window.__VIEWER_LANDSCAPE_STATE__ || null,
          viewBefore: window.activeSpatialBoothRenderer.getViewState(),
          riHudPresent: Boolean(document.getElementById('ri-live-diagnostic-hud'))
        };
      })()
    `);

    assert(landscapeBefore.containerRect.left >= 0 && landscapeBefore.containerRect.right <= 801,
      `Landscape container X outside viewport: ${JSON.stringify(landscapeBefore.containerRect)}`);
    assert(landscapeBefore.containerRect.top >= 0 && landscapeBefore.containerRect.bottom <= 344,
      `Landscape container Y clipped outside 344px viewport: ${JSON.stringify(landscapeBefore.containerRect)}`);
    assert(landscapeBefore.viewport.scrollWidth <= 801, `Landscape horizontal overflow: ${landscapeBefore.viewport.scrollWidth} > 801`);
    assert.strictEqual(landscapeBefore.desktopMapDisplay, 'none', 'Desktop Booth Map must NOT occlude landscape viewer');
    assert.strictEqual(landscapeBefore.rotatePromptDisplay, 'none', 'Rotate prompt must hide in landscape');
    assert.strictEqual(landscapeBefore.lsBtnHitTestable, true, 'Landscape button must be hit-testable');
    assert.strictEqual(landscapeBefore.mobileMapBtnHitTestable, true, 'Mobile map button must be hit-testable');
    assert.strictEqual(landscapeBefore.dragStart.hitsCanvas, true, 'Drag start coordinates must directly hit #three-canvas');
    assert.strictEqual(landscapeBefore.pinchCenter.hitsCanvas, true, 'Pinch coordinates must directly hit #three-canvas');
    assert.strictEqual(landscapeBefore.landscapeState?.trigger, 'OFFICIAL_ACTIVE', `Expected OFFICIAL_ACTIVE from Step 5 Landscape button click, got ${JSON.stringify(landscapeBefore.landscapeState)}`);
    assert.strictEqual(landscapeBefore.landscapeState?.trustedActivation, true, 'Landscape click must record trustedActivation=true');
    assert(
      landscapeBefore.landscapeState.fullscreenResult === 'ENTERED' ||
      landscapeBefore.landscapeState.orientationLockResult === 'LOCKED' ||
      landscapeBefore.landscapeState.fallbackMode === 'CSS_LANDSCAPE_CONTAINED',
      'Landscape click must enter fullscreen/lock OR activate intentional usable CSS_LANDSCAPE_CONTAINED fallback'
    );
    assert.strictEqual(landscapeBefore.riHudPresent, false, 'RI DIAG must remain disabled in landscape ordinary view');

    // Trusted Drag/Pan on open canvas region -> assert real camera yaw & pitch delta!
    const { x: dx0, y: dy0 } = landscapeBefore.dragStart;
    await client.trustedDrag(dx0, dy0, dx0 + 115, dy0 + 36, 8);
    await sleep(150);
    const viewAfterDrag = await client.evaluate(`window.activeSpatialBoothRenderer.getViewState()`);
    const yawDelta = Math.abs(viewAfterDrag.yaw - landscapeBefore.viewBefore.yaw);
    const pitchDelta = Math.abs(viewAfterDrag.pitch - landscapeBefore.viewBefore.pitch);
    assert(yawDelta > 0.15, `Trusted drag must change camera yaw (before=${landscapeBefore.viewBefore.yaw}, after=${viewAfterDrag.yaw})`);
    assert(pitchDelta > 0.03, `Trusted drag must change camera pitch (before=${landscapeBefore.viewBefore.pitch}, after=${viewAfterDrag.pitch})`);

    // TRUE Two-Touch Pinch on open canvas region -> assert real camera FOV delta!
    const fovBeforePinch = viewAfterDrag.fovExact;
    const { x: px, y: py } = landscapeBefore.pinchCenter;
    await client.trustedTwoTouchPinch(px, py, 35, 115, 6);
    await sleep(200);
    const landscapeAfterPinch = await client.evaluate(`
      (() => {
        ${SPATIAL_RGB_SAMPLER_JS}
        const r = window.activeSpatialBoothRenderer;
        return {
          viewAfterPinch: r.getViewState(),
          rgb: sampleSpatialWebglRgb(document.getElementById('three-canvas'), r)
        };
      })()
    `);
    const fovAfterPinch = landscapeAfterPinch.viewAfterPinch.fovExact;
    const fovDelta = Number((fovBeforePinch - fovAfterPinch).toFixed(2));
    assert(fovDelta > 5.0, `True two-touch spread pinch must decrease FOV by >5 deg (before=${fovBeforePinch}, after=${fovAfterPinch})`);
    assert(landscapeAfterPinch.rgb.nonZeroRgbCount >= 50 && landscapeAfterPinch.rgb.regionsWithContent >= 3 && landscapeAfterPinch.rgb.lumStdDev > 2.0,
      `Landscape spatial RGB failed: ${JSON.stringify(landscapeAfterPinch.rgb)}`);

    const ssOfficialLandscape = await client.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'official_viewer_mobile_landscape.png'), Buffer.from(ssOfficialLandscape.data, 'base64'));
    console.log(`  [PASS] Step 5: Landscape strictly contained (${landscapeBefore.containerRect.width}x${landscapeBefore.containerRect.height} at top=${landscapeBefore.containerRect.top}..bottom=${landscapeBefore.containerRect.bottom} <= 344), drag Δyaw=${yawDelta.toFixed(3)} Δpitch=${pitchDelta.toFixed(3)}, two-touch pinch FOV ${fovBeforePinch}->${fovAfterPinch}.`);

    // 6. Orientation Return (Portrait 344x801), Viewer Reopen & Actionable Error Recovery
    console.log('\nStep 6: Orientation Return, Viewer Reopen & Actionable Load/Generation Error Verification...');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 344,
      height: 801,
      deviceScaleFactor: 2,
      mobile: true
    });
    await sleep(400);
    const returnPortrait = await client.evaluate(`
      (() => {
        const c = document.getElementById('viewer-container');
        const r = c.getBoundingClientRect();
        return {
          width: Math.round(r.width), height: Math.round(r.height),
          left: Math.round(r.left), right: Math.round(r.right),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        };
      })()
    `);
    assert(returnPortrait.right <= 344 && returnPortrait.scrollWidth <= 344, `Portrait return overflow: ${JSON.stringify(returnPortrait)}`);

    // Ordinary User-Driven Reopen via Full Browser Navigation (/?projectId=<A>&ri=0, NO manual mountActivePanoramicBoothViewer call!)
    console.log('  Verifying ordinary user-driven booth reopen via full page reload (/?projectId=<A>&ri=0)...');
    await client.send('Page.navigate', { url: `${BASE_ORIGIN}/?projectId=${encodeURIComponent(projectAId)}&ri=0` });
    let reopenState = null;
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      reopenState = await client.evaluate(`
        (() => {
          ${SPATIAL_RGB_SAMPLER_JS}
          if (location.search.includes('guided=1')) return null;
          const r = window.activeSpatialBoothRenderer;
          if (!r || !r.textureDecoded) return null;
          const studio = document.getElementById('freeStudioSection');
          const vs = r.getViewState();
          return {
            studioVisible: Boolean(studio && window.getComputedStyle(studio).display !== 'none'),
            persistedServerVersionId: window.activeProjectData?.activePanoramaVersionId || null,
            viewState: vs,
            rgb: sampleSpatialWebglRgb(document.getElementById('three-canvas'), r)
          };
        })()
      `);
      if (reopenState && reopenState.studioVisible && reopenState.viewState.textureDecoded) break;
    }
    assert(reopenState && reopenState.studioVisible, 'Ordinary user page reload reopen must render #freeStudioSection automatically');
    assert.strictEqual(reopenState.persistedServerVersionId, expectedVersionId, `Reopen persisted server activePanoramaVersionId mismatch: ${reopenState.persistedServerVersionId} !== ${expectedVersionId}`);
    assert.strictEqual(reopenState.viewState.loadedTextureUrl, expectedAssetUrl, `Reopen loadedTextureUrl mismatch: ${reopenState.viewState.loadedTextureUrl}`);
    assert.strictEqual(reopenState.viewState.panoramaVersionId, expectedVersionId);
    assert.strictEqual(reopenState.viewState.jobId, expectedJobId);
    assert(reopenState.rgb.nonZeroRgbCount >= 50 && reopenState.rgb.regionsWithContent >= 3 && reopenState.rgb.lumStdDev > 2.0,
      `Reopen spatial WebGL RGB check failed: ${JSON.stringify(reopenState.rgb)}`);

    // Trigger actionable texture load failure -> verify alert overlay + correlated IDs -> click Retry Load -> verify recovery!
    await client.evaluate(`window.activeSpatialBoothRenderer.loadPanoTexture('/uploads/intentional-missing-r123v5-error-probe.jpg')`);
    let errOverlay = null;
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      errOverlay = await client.evaluate(`
        (() => {
          const el = document.querySelector('#viewer-container .pano-viewer-error-overlay');
          if (!el) return null;
          return {
            role: el.getAttribute('role'),
            text: el.textContent.trim(),
            hasRetryBtn: Boolean(el.querySelector('.pano-retry-load-btn')),
            lastLoadError: window.activeSpatialBoothRenderer.lastLoadError
          };
        })()
      `);
      if (errOverlay) break;
    }
    assert(errOverlay && errOverlay.role === 'alert' && errOverlay.hasRetryBtn, `Expected actionable load error overlay: ${JSON.stringify(errOverlay)}`);
    assert.strictEqual(errOverlay.lastLoadError.code, 'PANORAMA_TEXTURE_LOAD_FAILED');
    assert.strictEqual(errOverlay.lastLoadError.jobId, expectedJobId);
    assert.strictEqual(errOverlay.lastLoadError.versionId, expectedVersionId);

    // Click Retry Load button via trusted CDP click -> viewer reloads valid candidate URL & clears error overlay!
    await client.trustedClickSelector('#viewer-container .pano-retry-load-btn');
    let recoveredState = null;
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      recoveredState = await client.evaluate(`({
        viewState: window.activeSpatialBoothRenderer.getViewState(),
        overlayStillPresent: Boolean(document.querySelector('#viewer-container .pano-viewer-error-overlay'))
      })`);
      if (recoveredState.viewState.textureDecoded && !recoveredState.overlayStillPresent) break;
    }
    assert.strictEqual(recoveredState.viewState.textureDecoded, true, 'Retry Load must recover texture decode');
    assert.strictEqual(recoveredState.viewState.loadedTextureUrl, expectedAssetUrl);
    assert.strictEqual(recoveredState.overlayStillPresent, false, 'Error overlay must clear after retry recovery');

    // Real Server-Rejected Generation Error & Wizard Error UI Recovery Verification
    const serverGenErrRes = await apiRequest('POST', `/api/projects/${projectAId}/panorama/start`, {
      captureSessionId: 'sess_nonexistent_err_probe_' + RUN_TIMESTAMP,
      closureConfirmed: true
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(serverGenErrRes.status, 404, `Nonexistent capture session panorama/start must fail closed 404, got ${serverGenErrRes.status}`);

    const genErrCheck = await client.evaluate(`
      (async () => {
        const w = window.setupWizard;
        w.open(7);
        await w.startPanoramaFromGuidedCapture({
          captureSessionId: 'sess_nonexistent_err_probe_' + ${RUN_TIMESTAMP},
          canonicalKeyframeCount: 0,
          closureConfirmed: true,
          keyframes: []
        });
        return {
          status: w.state.panoramaJobStatus,
          hasErrorBadge: w.content.textContent.includes('PROCESSING ERROR'),
          hasSessionRef: w.content.textContent.includes('sess_nonexistent_err_probe_'),
          hasRetryPrimary: w.btnPrimary.textContent.includes('Retry Stitch') && !w.btnPrimary.disabled
        };
      })()
    `);
    assert.strictEqual(genErrCheck.status, 'FAILED');
    assert.strictEqual(genErrCheck.hasErrorBadge, true);
    assert.strictEqual(genErrCheck.hasSessionRef, true);
    assert.strictEqual(genErrCheck.hasRetryPrimary, true);

    // Round 123 V6 Finding D live verification: reject mismatched/spoofed panorama identity on /tour/apply without mutating persisted version!
    const currentTourResp = await apiRequest('GET', `/api/projects/${projectAId}/tour`, null, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(currentTourResp.status, 200);
    const activeTourId = currentTourResp.body?.tour?.id;
    assert(activeTourId, 'Expected active tourId on Project A');
    const negSpoofPanoApply = await apiRequest('POST', `/api/projects/${projectAId}/tour/apply`, {
      tourId: activeTourId,
      panoramaJobId: expectedJobId,
      panoramaCandidateId: expectedCandidateId,
      stitchedPanoramaUrl: '/uploads/spoofed_v6_url.jpg'
    }, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(negSpoofPanoApply.status, 409, `Spoofed panorama asset URL on /tour/apply must be 409, got ${negSpoofPanoApply.status}`);
    const afterSpoofProj = await apiRequest('GET', `/api/projects/${projectAId}`, null, { Authorization: `Bearer ${tokenA}` });
    assert.strictEqual(afterSpoofProj.body.project.activePanoramaVersionId, expectedVersionId, 'Persisted versionId must remain unchanged after rejected spoof apply');
    assert.strictEqual(afterSpoofProj.body.project.activePanoramaAssetUrl, expectedAssetUrl, 'Persisted assetUrl must remain unchanged after rejected spoof apply');
    authIsolationEvidence.negativeChecks.spoofedPanoramaApplyStatus = negSpoofPanoApply.status;
    console.log('  [PASS] Step 6: Orientation return, user-driven full-reload reopen with persisted version, actionable load error + retry recovery, real server-rejected generation error UI, and spoofed panorama identity rejection verified.');

    // Publish sanitized durable evidence JSON (ZERO credentials, ZERO session tokens!)
    const evidenceReport = {
      protocol: 'OCA-DEV-1.4',
      phase: 'ROUND123-VIEWER-REPAIR-V7',
      timestamp: new Date().toISOString(),
      targetOrigin: BASE_ORIGIN,
      localHeadAtRun: CURRENT_GIT_HEAD,
      deployedBuildInfo: buildInfoRes.body,
      authAndTenantIsolation: authIsolationEvidence,
      diagnosticMode: {
        routerStep: routerCheck.currentStep,
        cameraDimensionsRetained: diagData.environment.cameraDimensions,
        measuredCaptureDimensions: diagData.environment.measuredCaptureDimensions,
        downloadedFileName: path.basename(downloadedJsonPath),
        hudCollapsedOnTrustedClick: hudCollapsed
      },
      naturalPipelineAndIdentity: {
        captureSessionId,
        physicalFramesUploaded: frameStatuses.length,
        finalizeStatus: finRes.status,
        jobId: expectedJobId,
        candidateId: expectedCandidateId,
        stitchedPanoramaUrl: expectedAssetUrl,
        panoramaVersionId: expectedVersionId,
        wizardStepHistory: stepHistory,
        directStateInjectionUsed: false,
        manualRendererMountUsed: false
      },
      step7PreviewPortrait: {
        viewport: step7State.viewport,
        containerRect: step7State.containerRect,
        textureDecoded: step7State.viewState.textureDecoded,
        textureDimensions: [step7State.viewState.textureNaturalWidth, step7State.viewState.textureNaturalHeight],
        loadedTextureUrl: step7State.viewState.loadedTextureUrl,
        spatialRgb: step7State.rgb,
        lsBtnHitTestable: step7State.lsBtnHitTestable,
        step7LandscapeActivationState: step7LandscapeState,
        rotatePromptVisible: step7State.rotatePromptVisible,
        riHudPresent: step7State.riHudPresent
      },
      officialViewerPortrait: {
        viewport: officialPortrait.viewport,
        containerRect: officialPortrait.containerRect,
        studioVisible: officialPortrait.studioVisible,
        heroHidden: officialPortrait.heroHidden,
        activeViewerMode: officialPortrait.activeViewerMode,
        activePanoramaVersionId: officialPortrait.activePanoramaVersionId,
        viewerVersionId: officialPortrait.viewState.panoramaVersionId,
        viewerJobId: officialPortrait.viewState.jobId,
        loadedTextureUrl: officialPortrait.viewState.loadedTextureUrl,
        textureDecoded: officialPortrait.viewState.textureDecoded,
        textureDimensions: [officialPortrait.viewState.textureNaturalWidth, officialPortrait.viewState.textureNaturalHeight],
        spatialRgb: officialPortrait.rgb,
        desktopMapDisplay: officialPortrait.desktopMapDisplay,
        mobileMapBtnHitTestable: officialPortrait.mobileMapBtnHitTestable,
        lsBtnHitTestable: officialPortrait.lsBtnHitTestable,
        presetsWithinContainer: officialPortrait.presetsWithinContainer,
        riHudPresent: officialPortrait.riHudPresent
      },
      officialViewerLandscape: {
        viewport: landscapeBefore.viewport,
        containerRect: landscapeBefore.containerRect,
        strictlyWithinViewport: landscapeBefore.containerRect.top >= 0 && landscapeBefore.containerRect.bottom <= 344 && landscapeBefore.containerRect.left >= 0 && landscapeBefore.containerRect.right <= 801,
        desktopMapDisplay: landscapeBefore.desktopMapDisplay,
        rotatePromptDisplay: landscapeBefore.rotatePromptDisplay,
        lsBtnHitTestable: landscapeBefore.lsBtnHitTestable,
        mobileMapBtnHitTestable: landscapeBefore.mobileMapBtnHitTestable,
        landscapeActivationState: landscapeBefore.landscapeState,
        trustedDrag: {
          yawBefore: landscapeBefore.viewBefore.yaw,
          yawAfter: viewAfterDrag.yaw,
          yawDelta: Number(yawDelta.toFixed(4)),
          pitchBefore: landscapeBefore.viewBefore.pitch,
          pitchAfter: viewAfterDrag.pitch,
          pitchDelta: Number(pitchDelta.toFixed(4))
        },
        trustedTwoTouchPinch: {
          method: 'CDP_INPUT_DISPATCH_TOUCH_EVENT_TWO_FINGER',
          fovBefore: fovBeforePinch,
          fovAfter: fovAfterPinch,
          fovDelta
        },
        spatialRgb: landscapeAfterPinch.rgb,
        riHudPresent: landscapeBefore.riHudPresent
      },
      orientationReturnReopenAndErrors: {
        portraitReturn: returnPortrait,
        userDrivenFullReloadReopen: {
          method: 'FULL_PAGE_NAVIGATION_PERSISTED_SERVER_PROJECT',
          directRemountUsed: false,
          studioVisible: reopenState.studioVisible,
          persistedServerVersionId: reopenState.persistedServerVersionId,
          reopenDecoded: reopenState.viewState.textureDecoded,
          reopenLoadedUrl: reopenState.viewState.loadedTextureUrl,
          reopenVersionId: reopenState.viewState.panoramaVersionId,
          reopenJobId: reopenState.viewState.jobId,
          spatialRgb: reopenState.rgb
        },
        loadErrorOverlayVerified: {
          code: errOverlay.lastLoadError.code,
          correlatedJobId: errOverlay.lastLoadError.jobId,
          correlatedVersionId: errOverlay.lastLoadError.versionId,
          recoveredAfterTrustedRetryClick: recoveredState.viewState.textureDecoded && !recoveredState.overlayStillPresent
        },
        realServerGenerationErrorVerified: {
          serverRejectStatus: serverGenErrRes.status,
          serverRejectCode: serverGenErrRes.body?.code || null,
          wizardErrorUi: genErrCheck
        }
      },
      screenshots: [
        'virtual-tradeshow-commercial-v1/production_artifacts/c12_3_p0_evidence/preview_step7_mobile_portrait.png',
        'virtual-tradeshow-commercial-v1/production_artifacts/c12_3_p0_evidence/official_viewer_mobile_portrait.png',
        'virtual-tradeshow-commercial-v1/production_artifacts/c12_3_p0_evidence/official_viewer_mobile_landscape.png'
      ]
    };

    const reportPath = path.join(EVIDENCE_DIR, 'round123_preview_e2e_evidence.json');
    fs.writeFileSync(reportPath, JSON.stringify(evidenceReport, null, 2) + '\n', 'utf8');
    console.log(`\nPublished sanitized V7 evidence report: ${reportPath}`);
    console.log('\n=== ALL ROUND 123 P0 V7 ENHANCED CDP E2E CHECKS PASSED (100%) ===');
  } finally {
    if (client) client.close();
    try { chromeProc.kill(); } catch (e) {}
    await sleep(400);
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch (e) {}
    try { fs.rmSync(DOWNLOAD_DIR, { recursive: true, force: true }); } catch (e) {}
  }
}

runCdpSmokeCheck().catch(err => {
  console.error('\n[ROUND 123 V7 CDP E2E FAILED]:', err);
  process.exit(1);
});
