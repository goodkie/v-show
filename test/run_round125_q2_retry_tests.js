/**
 * Round 125-Q2-RETRY — Deterministic Regression Suite (Standalone Node, No Outbound Calls)
 * Extracts ACTUAL handlers from virtual-tradeshow-commercial-v1/app_build/client/index.html and proves:
 *  R1: Simultaneous manual + poll onVerificationSuccess -> strictly 1 creation & 1 completion
 *  R2: Definite pre-create failure (500 & thrown rejection) -> completedKey stays null -> safe retry succeeds
 *  R3: Ambiguous network timeout / lost response AFTER creation -> reconciles existing project without recreating
 *  R4: First-frame render failure (PROJECT_CREATED_RENDER_FAILED) -> retry recovers viewer without recreating
 *  R5: Expired challenge -> visible fresh-code option enabled, token cleared, completedKey null
 *  R6: Late manual verify & check-status responses arriving after resend / change-email -> cleanly ignored (STALE)
 *  R7: Skipped bystander removal labels ("MASTER (PEOPLE KEPT)") & dynamic zero-clip overscan (1.0 at 0° -> 1.075 at ±7.5°)
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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

const extracted = [
  'handleFreeBoothSubmit',
  'completeBoothTransitionAndVerifyFirstFrame',
  'reconcileExistingBoothAfterAmbiguousError',
  'onVerificationSuccess',
  'handleResendOtp',
  'handleCheckVerificationStatus',
  'handleChangeEmail',
  'handleVerifyOtpClick',
  'executeBoothGeneration',
  'isPeopleRemovalSkipped',
  'resolveDisplayedBoothVersion',
  'computeDynamic3dOverscan'
].map(extractFn).join('\n\n');

function makeHarness(overrides = {}) {
  const els = {};
  const makeEl = (id) => {
    if (!els[id]) {
      els[id] = {
        id,
        value: id === 'work-email-input' ? 'retry-qa@example.test' : (id === 'business-name-input' ? 'Retry Booth' : ''),
        disabled: false,
        checked: false,
        innerHTML: '',
        textContent: '',
        style: {},
        scrollIntoView() {},
        focus() {}
      };
    }
    return els[id];
  };

  let createdCount = 0;
  let renderCalls = 0;
  let completedTransitions = 0;
  let inlineErrors = [];
  let statusMsgs = [];
  let alerts = [];
  let otpDigits = '123456';
  let store = {};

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
    Blob: class Blob { constructor(p) { this.size = 100; this.type = 'image/jpeg'; } },
    window: { activeProjectId: null, activeProjectData: null },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    document: {
      getElementById: (id) => makeEl(id),
      querySelectorAll: () => []
    },
    alert: (m) => alerts.push(String(m)),
    selectedFile: { size: 12345, type: 'image/jpeg' },
    verifiedEmailToken: 'vtok-initial',
    verifiedEmailAddress: null,
    currentPendingEmail: 'retry-qa@example.test',
    currentPollSecret: 'poll-secret-1',
    statusPollInterval: null,
    otpTimerInterval: null,
    resendCooldownInterval: null,
    activeProjectId: null,
    activeProjectData: null,
    showProgress: () => {},
    hideProgress: () => {},
    updateProgressDisplay: () => {},
    logAnalyticsEvent: () => {},
    checkProjectOwnership: () => {},
    checkViewerAuth: async () => ({ authenticated: true }),
    openDuplicateModal: () => {},
    hideFormInlineError: () => {},
    showFormInlineError: (m) => inlineErrors.push(String(m)),
    hideOtpInlineError: () => {},
    showOtpInlineError: (m) => inlineErrors.push(String(m)),
    showOtpStatusMsg: (m) => statusMsgs.push(String(m)),
    clearOtpInputs: () => {},
    startOtpCountdown: () => {},
    startResendCooldown: () => {},
    startVerificationStatusPolling: () => {},
    getEnteredOtp: () => otpDigits,
    initiateCleanEmailVerification: async () => {},
    classifyBoothAssetUrl: () => 'MASTER',
    getActiveBoothBackground: (p) => p?.activeBackground || null,
    renderStudioBooth: async (proj) => {
      renderCalls++;
      if (overrides.renderStudioBooth) return overrides.renderStudioBooth(proj, renderCalls);
      completedTransitions++;
      return { ok: true, renderEngine: 'WEBGL', width: 3840, height: 1985 };
    },
    fetch: async (url, init) => {
      if (overrides.fetch) return overrides.fetch(url, init, { incCreated: () => ++createdCount });
      if (url === '/api/free-funnel/preview') {
        createdCount++;
        return {
          ok: true,
          status: 201,
          json: async () => ({
            projectId: 'prj-retry-' + createdCount,
            project: { id: 'prj-retry-' + createdCount, businessName: 'Retry Booth' }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  };

  vm.createContext(ctx);
  vm.runInContext(extracted, ctx);
  return {
    ctx,
    els,
    stats: () => ({
      createdCount,
      renderCalls,
      completedTransitions,
      inlineErrors,
      statusMsgs,
      alerts,
      state: ctx.window.__VSHOW_OTP_CHALLENGE_STATE__
    })
  };
}

async function run() {
  console.log('=== RUNNING ROUND 125-Q2 RETRY & LABELING DETERMINISTIC SUITE ===');

  // R1: Simultaneous manual + poll onVerificationSuccess -> strictly 1 creation & 1 completion
  {
    let resolveFetch;
    const h = makeHarness({
      fetch: (url, init, { incCreated }) => new Promise((res) => {
        incCreated();
        resolveFetch = () => res({
          ok: true, status: 201,
          json: async () => ({ projectId: 'prj-r1', project: { id: 'prj-r1', businessName: 'Retry Booth' } })
        });
      })
    });
    const p1 = h.ctx.onVerificationSuccess({ verificationToken: 'vt-r1' });
    const p2 = h.ctx.onVerificationSuccess({ verificationToken: 'vt-r1' });
    const out2 = await p2;
    assert.equal(out2.status, 'IN_FLIGHT');
    resolveFetch();
    const out1 = await p1;
    assert.equal(out1.status, 'COMPLETED');
    const out3 = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r1' });
    assert.equal(out3.status, 'ALREADY_COMPLETED');
    assert.equal(h.stats().createdCount, 1);
    assert.equal(h.stats().completedTransitions, 1);
    assert.equal(h.stats().state.phase, 'COMPLETED');
    console.log('  [PASS] R1 Simultaneous manual/poll -> 1 project, 1 completion, 2nd skipped IN_FLIGHT, 3rd ALREADY_COMPLETED');
  }

  // R2: Definite pre-create failure (HTTP 500 & thrown rejection) -> completedKey null -> safe retry succeeds!
  {
    let attempt = 0;
    const h = makeHarness({
      fetch: async (url, init, { incCreated }) => {
        if (url === '/api/free-funnel/preview') {
          attempt++;
          if (attempt === 1) {
            return { ok: false, status: 500, json: async () => ({ error: 'TEMP_OVERLOAD', message: 'Temporary error' }) };
          }
          incCreated();
          return {
            ok: true, status: 201,
            json: async () => ({ projectId: 'prj-r2', project: { id: 'prj-r2', businessName: 'Retry Booth' } })
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });
    const outFail = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r2' });
    assert.equal(outFail.status, 'PRE_CREATE_FAILED');
    assert.equal(h.stats().state.completedKey, null, 'completedKey MUST stay null on pre-create failure!');
    assert.equal(h.stats().state.phase, 'PENDING');
    assert.equal(h.stats().createdCount, 0);

    // Retry SAME challenge -> must succeed!
    const outOk = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r2' });
    assert.equal(outOk.status, 'COMPLETED');
    assert.equal(h.stats().createdCount, 1);
    assert.equal(h.stats().completedTransitions, 1);
    assert.equal(h.stats().state.completedKey, 'poll-secret-1');

    // Also test ChatGPT's exact repro: executeBoothGeneration rejects on first call, succeeds on second!
    const hThrow = makeHarness();
    let genCalls = 0;
    hThrow.ctx.executeBoothGeneration = async () => {
      genCalls++;
      if (genCalls === 1) throw new Error('Simulated rejected executeBoothGeneration');
      return { status: 'COMPLETED', ok: true, projectId: 'prj-r2-throw', project: { id: 'prj-r2-throw' } };
    };
    const tFail = await hThrow.ctx.onVerificationSuccess({ verificationToken: 'vt-throw' });
    assert.equal(tFail.status, 'PRE_CREATE_FAILED');
    assert.equal(hThrow.stats().state.completedKey, null);
    const tOk = await hThrow.ctx.onVerificationSuccess({ verificationToken: 'vt-throw' });
    assert.equal(tOk.status, 'COMPLETED');
    assert.equal(genCalls, 2);
    assert.equal(hThrow.stats().state.completedKey, 'poll-secret-1');
    console.log('  [PASS] R2 Definite pre-create failure (HTTP 500 & thrown rejection) -> safe retry succeeds with 1 project');
  }

  // R3: Ambiguous network timeout / lost response AFTER creation -> reconciles existing project WITHOUT recreating!
  {
    let postCalls = 0;
    const h = makeHarness({
      fetch: async (url, init, { incCreated }) => {
        if (url === '/api/free-funnel/preview') {
          postCalls++;
          incCreated(); // Server actually created the project before connection dropped!
          throw new Error('ECONNRESET lost response after server creation');
        }
        if (url.startsWith('/api/free-funnel/email/poll-status')) {
          return {
            ok: true, status: 200,
            json: async () => ({
              verified: true,
              projectId: 'prj-r3-existing',
              project: { id: 'prj-r3-existing', businessName: 'Retry Booth' }
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });
    const out = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r3' });
    assert.equal(out.status, 'COMPLETED');
    assert.equal(out.projectId, 'prj-r3-existing');
    assert.equal(postCalls, 1, 'Must NOT call POST /preview a second time after reconciling existing project!');
    assert.equal(h.stats().createdCount, 1);
    assert.equal(h.stats().completedTransitions, 1);
    console.log('  [PASS] R3 Lost response after creation -> reconciled via poll-status -> viewer transitioned with 1 project');
  }

  // R4: Project created, first frame FAILS -> retry recovers viewer directly WITHOUT recreating!
  {
    let postCalls = 0;
    const h = makeHarness({
      fetch: async (url, init, { incCreated }) => {
        if (url === '/api/free-funnel/preview') {
          postCalls++;
          incCreated();
          return {
            ok: true, status: 201,
            json: async () => ({ projectId: 'prj-r4', project: { id: 'prj-r4', businessName: 'Retry Booth' } })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
      renderStudioBooth: async (proj, callNum) => {
        if (callNum === 1) return { ok: false, error: 'WEBGL_FIRST_FRAME_FAILED', message: 'Transient GPU decode error' };
        return { ok: true, renderEngine: 'WEBGL', width: 3840, height: 1985 };
      }
    });
    const out1 = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r4' });
    assert.equal(out1.status, 'PROJECT_CREATED_RENDER_FAILED');
    assert.equal(h.stats().state.phase, 'RENDER_FAILED');
    assert.equal(h.stats().state.completedKey, null, 'completedKey must stay null while render failed!');
    assert.equal(postCalls, 1);

    // Retry via handleVerifyOtpClick (user clicks Verify/Retry) -> must recover viewer WITHOUT recreating!
    const out2 = await h.ctx.handleVerifyOtpClick();
    assert.equal(out2.status, 'COMPLETED');
    assert.equal(out2.projectId, 'prj-r4');
    assert.equal(postCalls, 1, 'Viewer recovery MUST NOT re-POST /api/free-funnel/preview!');
    assert.equal(h.stats().renderCalls, 2);
    assert.equal(h.stats().state.phase, 'COMPLETED');
    console.log('  [PASS] R4 First-frame failure -> viewer-only retry recovered prj-r4 with 0 extra creations');
  }

  // R5: Expired challenge -> visible fresh-code option enabled, token cleared, completedKey null
  {
    const h = makeHarness({
      fetch: async (url) => {
        if (url === '/api/free-funnel/preview') {
          return { ok: false, status: 401, json: async () => ({ error: 'VERIFICATION_EXPIRED', message: 'Verification token expired.' }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });
    h.els['btn-resend-otp'] = { id: 'btn-resend-otp', disabled: true, innerHTML: 'RESEND (40s)', style: {} };
    const out = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-expired' });
    assert.equal(out.status, 'EXPIRED_CHALLENGE');
    assert.equal(h.ctx.verifiedEmailToken, null);
    assert.equal(h.stats().state.completedKey, null);
    assert.equal(h.els['btn-resend-otp'].disabled, false);
    assert(h.els['btn-resend-otp'].innerHTML.includes('REQUEST FRESH CODE'));
    assert.equal(h.els['inline-verify-panel'].style.display, 'block');
    console.log('  [PASS] R5 Expired challenge -> visible fresh-code button enabled & token cleared');
  }

  // R6: Late manual verify & check-status responses arriving after resend / change-email -> cleanly ignored!
  {
    let resolveVerify, resolveCheck;
    let successCalls = 0;
    const h = makeHarness({
      fetch: (url) => {
        if (url === '/api/free-funnel/email/verify-code') {
          return new Promise(res => { resolveVerify = () => res({ ok: true, status: 200, json: async () => ({ verified: true, verificationToken: 'late-vt' }) }); });
        }
        if (url.startsWith('/api/free-funnel/email/poll-status')) {
          return new Promise(res => { resolveCheck = () => res({ ok: true, status: 200, json: async () => ({ verified: true, verificationToken: 'late-poll-vt' }) }); });
        }
        if (url === '/api/free-funnel/email/send-verification') {
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ verificationSent: true, pollSecret: 'poll-secret-2' }) });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      }
    });
    const origSuccess = h.ctx.onVerificationSuccess;
    h.ctx.onVerificationSuccess = async (d) => { successCalls++; return origSuccess(d); };

    const pVerify = h.ctx.handleVerifyOtpClick();
    const pCheck = h.ctx.handleCheckVerificationStatus();
    // User clicks Resend before old responses arrive
    await h.ctx.handleResendOtp();
    resolveVerify();
    resolveCheck();
    const rV = await pVerify;
    const rC = await pCheck;
    assert.equal(rV.status, 'STALE');
    assert.equal(rC.status, 'STALE');
    assert.equal(successCalls, 0, 'Late verify/check responses after resend MUST NOT invoke onVerificationSuccess!');

    // Also test late response after handleChangeEmail
    let resolveAfterChange;
    h.ctx.fetch = () => new Promise(res => { resolveAfterChange = () => res({ ok: true, status: 200, json: async () => ({ verified: true, verificationToken: 'late-after-change' }) }); });
    const pCheck2 = h.ctx.handleCheckVerificationStatus();
    h.ctx.handleChangeEmail();
    resolveAfterChange();
    const rC2 = await pCheck2;
    assert.equal(rC2.status, 'STALE');
    assert.equal(successCalls, 0, 'Late response after change-email MUST NOT invoke onVerificationSuccess!');
    console.log('  [PASS] R6 Late manual verify & check-status responses after resend/change-email ignored (STALE, 0 completions)');
  }

  // R7: Skipped-removal truthful label & dynamic zero-clip overscan (1.0 at center -> 1.075 at ±7.5° orbit)
  {
    const h = makeHarness();
    const skippedProj = {
      sourceAsset: { originalUrl: '/uploads/orig.jpg' },
      backgroundVersions: [{
        versionId: 'bver-m1',
        type: 'FREE_BOOTH_MASTER',
        url: '/uploads/master.jpg',
        peopleRemoval: { requested: false, status: 'DISABLED_BY_USER', removedCount: 0 }
      }],
      freeBoothQualityReport: { peopleRemoval: { requested: false, status: 'DISABLED_BY_USER', removedCount: 0 } }
    };
    const dispSkipped = h.ctx.resolveDisplayedBoothVersion('/uploads/master.jpg', skippedProj);
    assert.equal(dispSkipped.label, 'MASTER (PEOPLE KEPT)');

    const cleanedProj = {
      sourceAsset: { originalUrl: '/uploads/orig.jpg' },
      backgroundVersions: [{
        versionId: 'bver-c1',
        type: 'FREE_BOOTH_MASTER',
        url: '/uploads/cleaned.jpg',
        peopleRemoval: { requested: true, status: 'PEOPLE_REMOVED_VERIFIED', removedCount: 3 }
      }]
    };
    const dispCleaned = h.ctx.resolveDisplayedBoothVersion('/uploads/cleaned.jpg', cleanedProj);
    assert.equal(dispCleaned.label, 'CLEANED MASTER');

    assert.equal(h.ctx.computeDynamic3dOverscan({ depthEnabled: true, orbitYawDeg: 0, orbitPitchDeg: 0, maxParallaxDeg: 7.5, overscanScale: 1.075 }), 1.0);
    assert.equal(h.ctx.computeDynamic3dOverscan({ depthEnabled: false, orbitYawDeg: 7.5, orbitPitchDeg: 0, maxParallaxDeg: 7.5, overscanScale: 1.075 }), 1.0);
    const orbitOverscan = h.ctx.computeDynamic3dOverscan({ depthEnabled: true, orbitYawDeg: 7.5, orbitPitchDeg: 0, maxParallaxDeg: 7.5, overscanScale: 1.075 });
    assert.equal(orbitOverscan, 1.075);
    console.log('  [PASS] R7 Skipped removal -> "MASTER (PEOPLE KEPT)"; dynamic overscan 1.000 at 0° -> 1.075 at ±7.5°');
  }

  console.log('\n=== ROUND 125-Q2 RETRY SUITE RESULTS ===');
  console.log(JSON.stringify({ R1: 'PASS', R2: 'PASS', R3: 'PASS', R4: 'PASS', R5: 'PASS', R6: 'PASS', R7: 'PASS' }));
  console.log('ALL ROUND 125-Q2 RETRY & LABELING TESTS PASSED (7/7)');
}

run().catch((err) => {
  console.error('[FAIL]', err && err.stack ? err.stack : err);
  process.exit(1);
});
