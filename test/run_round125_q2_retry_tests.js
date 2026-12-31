/**
 * Round 125-Q2-IDENTITY — Deterministic Regression Suite (Standalone Node, No Outbound Calls)
 * Extracts ACTUAL handlers from virtual-tradeshow-commercial-v1/app_build/client/index.html
 * and exercises real db.js challenge/operation-to-project binding to prove:
 *  R1:  Simultaneous manual + poll onVerificationSuccess -> strictly 1 creation & 1 completion
 *  R2:  Definite pre-create failure (HTTP 500 with projectCreated:false, HTTP 422, & thrown rejection) -> safe retry succeeds
 *  R3:  Lost response AFTER creation -> immediate authenticated challenge/operation reconciliation -> 1 project
 *  R4:  First-frame render failure (PROJECT_CREATED_RENDER_FAILED) -> viewer-only retry recovers without recreating
 *  R5:  Expired challenge -> visible REQUEST FRESH CODE option enabled, token cleared, completedKey null
 *  R6:  Late manual verify & check-status responses after resend / change-email -> cleanly ignored (STALE)
 *  R7:  Skipped bystander removal labels ("MASTER (PEOPLE KEPT)") & dynamic zero-clip overscan (1.0 -> 1.075)
 *  R8:  Signed-in lost /preview response + unrelated same-name booth in /customer/booths -> AMBIGUOUS_PENDING, never renders unrelated-old, never sets completedKey, never blindly re-POSTs
 *  R9:  Signed-in 409 conflict with existingProjectId:"requested-42" + unrelated same-name booth -> duplicate/open-existing choice, never renders unrelated-old, rejects mismatched open-existing payload, opens exact requested-42 when valid
 *  R10: Ambiguous 5xx without pre-create proof + delayed reconciliation + two identically named booths -> recovers ONLY exact bound ID ("prj-correct-99") + viewer-only retry after first-frame fail, strictly 1 POST /preview
 *  R11: Strict project ID validation across top-level AND nested `data` objects (mismatches rejected before viewer mutation)
 *  R12: Minimal-subset extraction resilience (without validateAuthorizedBoothPayload) + real db.js two-same-name-booth authenticated challenge/operation binding
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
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

const FULL_FN_LIST = [
  'handleFreeBoothSubmit',
  'validateAuthorizedBoothPayload',
  'completeBoothTransitionAndVerifyFirstFrame',
  'reconcileExistingBoothAfterAmbiguousError',
  'onVerificationSuccess',
  'handleResendOtp',
  'handleCheckVerificationStatus',
  'handleChangeEmail',
  'handleVerifyOtpClick',
  'executeBoothGeneration',
  'openDuplicateModal',
  'closeDuplicateModal',
  'handleDuplicateContinue',
  'isPeopleRemovalSkipped',
  'resolveDisplayedBoothVersion',
  'computeDynamic3dOverscan'
];

const extracted = FULL_FN_LIST.map(extractFn).join('\n\n');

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
  let renderedProjectIds = [];
  let completedTransitions = 0;
  let inlineErrors = [];
  let statusMsgs = [];
  let alerts = [];
  let duplicateModalCalls = [];
  let otpDigits = '123456';
  let store = overrides.signedIn ? { '3d2_customer_token': 'signed-in-customer-tok' } : {};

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
    Blob: class Blob { constructor() { this.size = 100; this.type = 'image/jpeg'; } },
    window: {
      activeProjectId: overrides.initialActiveProjectId || null,
      activeProjectData: overrides.initialActiveProjectData || null
    },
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
    existingDuplicateProjectId: null,
    statusPollInterval: null,
    otpTimerInterval: null,
    resendCooldownInterval: null,
    activeProjectId: overrides.initialActiveProjectId || null,
    activeProjectData: overrides.initialActiveProjectData || null,
    showProgress: () => {},
    hideProgress: () => {},
    updateProgressDisplay: () => {},
    logAnalyticsEvent: () => {},
    checkProjectOwnership: () => {},
    checkViewerAuth: async () => ({ authenticated: true }),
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
      renderedProjectIds.push(proj && proj.id ? proj.id : null);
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

  const codeToRun = overrides.fnList ? overrides.fnList.map(extractFn).join('\n\n') : extracted;
  vm.createContext(ctx);
  vm.runInContext(codeToRun, ctx);

  // Wrap openDuplicateModal so we record calls AND still execute real modal state updates
  const origOpenDup = ctx.openDuplicateModal;
  ctx.openDuplicateModal = (title, desc, existingProjectId) => {
    duplicateModalCalls.push({ title, desc, existingProjectId });
    if (typeof origOpenDup === 'function') origOpenDup(title, desc, existingProjectId);
  };

  return {
    ctx,
    els,
    stats: () => ({
      createdCount,
      renderCalls,
      renderedProjectIds,
      completedTransitions,
      inlineErrors,
      statusMsgs,
      alerts,
      duplicateModalCalls,
      state: ctx.window.__VSHOW_OTP_CHALLENGE_STATE__
    })
  };
}

async function run() {
  console.log('=== RUNNING ROUND 125-Q2 IDENTITY & RETRY DETERMINISTIC SUITE (R1-R12) ===');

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

  // R2: Definite pre-create failure (HTTP 500 with server pre-create proof, HTTP 422, & thrown rejection) -> safe retry succeeds!
  {
    let attempt = 0;
    const h = makeHarness({
      fetch: async (url, init, { incCreated }) => {
        if (url === '/api/free-funnel/preview') {
          attempt++;
          if (attempt === 1) {
            return {
              ok: false, status: 500,
              json: async () => ({ error: 'TEMP_OVERLOAD', message: 'Temporary error before create', projectCreated: false, commitStage: 'PRE_CREATE' })
            };
          }
          if (attempt === 2) {
            return { ok: false, status: 422, json: async () => ({ error: 'BAD_IMAGE_QUALITY', message: 'Retryable validation error' }) };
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
    const outFail1 = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r2' });
    assert.equal(outFail1.status, 'PRE_CREATE_FAILED');
    assert.equal(h.stats().state.completedKey, null);
    assert.equal(h.stats().state.phase, 'PENDING');
    const outFail2 = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r2' });
    assert.equal(outFail2.status, 'PRE_CREATE_FAILED');
    assert.equal(h.stats().createdCount, 0);

    // Retry SAME challenge -> must succeed!
    const outOk = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r2' });
    assert.equal(outOk.status, 'COMPLETED');
    assert.equal(h.stats().createdCount, 1);
    assert.equal(h.stats().completedTransitions, 1);
    assert.equal(h.stats().state.completedKey, 'poll-secret-1');

    // ChatGPT exact repro: executeBoothGeneration rejects on first call, succeeds on second!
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
    console.log('  [PASS] R2 Definite pre-create failure (proved 500, 422 & thrown rejection) -> safe retry succeeds with 1 project');
  }

  // R3: Lost response AFTER creation -> immediate authenticated reconciliation via poll-status -> 1 project
  {
    let postCalls = 0;
    let seenOpId = null;
    const h = makeHarness({
      fetch: async (url, init, { incCreated }) => {
        if (url === '/api/free-funnel/preview') {
          postCalls++;
          seenOpId = init?.headers?.['X-Idempotency-Key'] || init?.body?.get('clientOperationId') || null;
          incCreated();
          throw new Error('ECONNRESET lost response after server creation');
        }
        if (url.startsWith('/api/free-funnel/email/poll-status')) {
          assert(url.includes('pollSecret=poll-secret-1'), 'Reconciliation must pass authenticated pollSecret');
          assert(seenOpId && url.includes('operationId=' + encodeURIComponent(seenOpId)), 'Reconciliation must pass operationId');
          return {
            ok: true, status: 200,
            json: async () => ({
              verified: true,
              clientOperationId: seenOpId,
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
    assert.equal(postCalls, 1);
    assert.equal(h.stats().createdCount, 1);
    assert.equal(h.stats().completedTransitions, 1);
    console.log('  [PASS] R3 Lost response after creation -> authenticated poll-status+operationId reconciled 1 project');
  }

  // R4: Project created, first frame FAILS -> viewer-only retry recovers without recreating!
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
    assert.equal(h.stats().state.completedKey, null);
    assert.equal(postCalls, 1);

    const out2 = await h.ctx.handleVerifyOtpClick();
    assert.equal(out2.status, 'COMPLETED');
    assert.equal(out2.projectId, 'prj-r4');
    assert.equal(postCalls, 1);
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

  // R6: Late manual verify & check-status responses after resend / change-email -> cleanly ignored!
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
    await h.ctx.handleResendOtp();
    resolveVerify();
    resolveCheck();
    const rV = await pVerify;
    const rC = await pCheck;
    assert.equal(rV.status, 'STALE');
    assert.equal(rC.status, 'STALE');
    assert.equal(successCalls, 0);

    let resolveAfterChange;
    h.ctx.fetch = () => new Promise(res => { resolveAfterChange = () => res({ ok: true, status: 200, json: async () => ({ verified: true, verificationToken: 'late-after-change' }) }); });
    const pCheck2 = h.ctx.handleCheckVerificationStatus();
    h.ctx.handleChangeEmail();
    resolveAfterChange();
    const rC2 = await pCheck2;
    assert.equal(rC2.status, 'STALE');
    assert.equal(successCalls, 0);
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
    assert.equal(h.ctx.computeDynamic3dOverscan({ depthEnabled: true, orbitYawDeg: 7.5, orbitPitchDeg: 0, maxParallaxDeg: 7.5, overscanScale: 1.075 }), 1.075);
    console.log('  [PASS] R7 Skipped removal -> "MASTER (PEOPLE KEPT)"; dynamic overscan 1.000 at 0° -> 1.075 at ±7.5°');
  }

  // R8: ChatGPT exact P0 repro #1 — Signed-in lost /preview response with unrelated same-name booth in /customer/booths
  {
    let postCalls = 0;
    let customerBoothsCalls = 0;
    const oldBooth = { id: 'unrelated-old', businessName: 'Retry Booth' };
    const currentBooth = { id: 'current-viewer-booth', businessName: 'Active Studio Booth' };
    const h = makeHarness({
      signedIn: true,
      initialActiveProjectId: currentBooth.id,
      initialActiveProjectData: currentBooth,
      fetch: async (url) => {
        if (url === '/api/free-funnel/preview') {
          postCalls++;
          throw new Error('Network dropped before response');
        }
        if (url.startsWith('/api/free-funnel/email/poll-status')) {
          return { ok: true, status: 200, json: async () => ({ verified: true }) };
        }
        if (url === '/api/customer/booths') {
          customerBoothsCalls++;
          return { ok: true, status: 200, json: async () => ({ booths: [oldBooth] }) };
        }
        if (url.includes('/projects/unrelated-old')) {
          return { ok: true, status: 200, json: async () => ({ project: oldBooth }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });

    const out = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r8' });
    assert.equal(out.status, 'AMBIGUOUS_PENDING');
    assert.equal(out.ok, false);
    assert.equal(out.pendingReconciliation, true);
    assert.equal(customerBoothsCalls, 0, 'MUST NEVER call /api/customer/booths for name-only recovery!');
    assert.equal(h.stats().renderCalls, 0, 'MUST NEVER render unrelated-old!');
    assert.equal(h.stats().state.completedKey, null, 'MUST NOT set completedKey on unconfirmed ambiguous outcome!');
    assert.equal(h.stats().state.phase, 'AMBIGUOUS_PENDING');
    assert.equal(h.ctx.activeProjectId, 'current-viewer-booth', 'Current viewer MUST NOT be replaced by unrelated-old!');
    assert.equal(h.els['inline-verify-panel'].style.display, 'block');
    assert.equal(h.els['btn-check-verify-status'].disabled, false);
    assert(h.els['btn-check-verify-status'].innerHTML.includes('CHECK CREATION STATUS'));

    // Subsequent Verify / Check Status while still unconfirmed MUST NOT blindly re-POST /preview!
    const retryCheck1 = await h.ctx.handleVerifyOtpClick();
    assert.equal(retryCheck1.status, 'AMBIGUOUS_PENDING');
    const retryCheck2 = await h.ctx.handleCheckVerificationStatus();
    assert.equal(retryCheck2.status, 'AMBIGUOUS_PENDING');
    assert.equal(postCalls, 1, 'MUST NOT blindly resubmit POST /preview while commit status is uncertain!');
    assert.equal(h.stats().renderCalls, 0);
    assert.equal(h.ctx.activeProjectId, 'current-viewer-booth');
    console.log('  [PASS] R8 Lost /preview with same-name old booth -> AMBIGUOUS_PENDING, 0 wrong renders, 0 /customer/booths calls, 0 blind resubmits');
  }

  // R9: ChatGPT exact P0 repro #2 — Signed-in 409 conflict with existingProjectId:"requested-42" + unrelated same-name booth
  {
    let customerBoothsCalls = 0;
    let projectFetchMode = 'WRONG_ID';
    const oldBooth = { id: 'unrelated-old', businessName: 'Retry Booth' };
    const reqBooth = { id: 'requested-42', businessName: 'Retry Booth' };
    const currentBooth = { id: 'current-viewer-booth', businessName: 'Active Studio Booth' };
    const h = makeHarness({
      signedIn: true,
      initialActiveProjectId: currentBooth.id,
      initialActiveProjectData: currentBooth,
      fetch: async (url) => {
        if (url === '/api/free-funnel/preview') {
          return {
            ok: false, status: 409,
            json: async () => ({
              error: 'BUSINESS_ALREADY_EXISTS',
              message: 'A free booth already exists for this business.',
              existingProjectId: 'requested-42',
              projectCreated: false,
              commitStage: 'CONFLICT'
            })
          };
        }
        if (url.startsWith('/api/free-funnel/email/poll-status')) {
          return { ok: true, status: 200, json: async () => ({ verified: true }) };
        }
        if (url === '/api/customer/booths') {
          customerBoothsCalls++;
          return { ok: true, status: 200, json: async () => ({ booths: [oldBooth] }) };
        }
        if (url.includes('/projects/requested-42')) {
          if (projectFetchMode === 'WRONG_ID') {
            return { ok: true, status: 200, json: async () => ({ project: oldBooth }) };
          }
          return { ok: true, status: 200, json: async () => ({ projectId: 'requested-42', project: reqBooth }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });

    const out = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r9' });
    assert.equal(out.status, 'PROJECT_EXISTS_CONFLICT');
    assert.equal(out.ok, false);
    assert.equal(out.existingProjectId, 'requested-42');
    assert.equal(out.choicePresented, true);
    assert.equal(customerBoothsCalls, 0, '409 MUST NEVER fall back to /api/customer/booths!');
    assert.equal(h.stats().renderCalls, 0, '409 MUST NOT silently auto-render any booth!');
    assert.equal(h.stats().state.completedKey, null);
    assert.equal(h.stats().state.phase, 'CONFLICT');
    assert.equal(h.ctx.activeProjectId, 'current-viewer-booth', '409 MUST preserve current viewer!');
    assert.equal(h.stats().duplicateModalCalls.length, 1);
    assert.equal(h.stats().duplicateModalCalls[0].existingProjectId, 'requested-42');

    // User clicks "Open Existing Booth", server erroneously returns unrelated-old -> REJECTED!
    const badOpen = await h.ctx.handleDuplicateContinue();
    assert.equal(badOpen.status, 'PROJECT_ID_MISMATCH');
    assert.equal(badOpen.ok, false);
    assert.equal(h.stats().renderCalls, 0);
    assert.equal(h.ctx.activeProjectId, 'current-viewer-booth');

    // Server returns valid requested-42 -> explicit user choice opens requested-42!
    projectFetchMode = 'VALID';
    const goodOpen = await h.ctx.handleDuplicateContinue();
    assert.equal(goodOpen.status, 'EXISTING_OPENED');
    assert.equal(goodOpen.ok, true);
    assert.equal(goodOpen.projectId, 'requested-42');
    assert.equal(h.ctx.activeProjectId, 'requested-42');
    assert.equal(h.stats().renderCalls, 1);
    assert.deepEqual(h.stats().renderedProjectIds, ['requested-42']);
    console.log('  [PASS] R9 409 conflict -> explicit choice UI (requested-42), 0 unrelated-old renders, mismatched open rejected, valid open works');
  }

  // R10: Ambiguous 5xx without pre-create proof + delayed reconciliation + two identically named booths + viewer-only retry
  {
    let postCalls = 0;
    let pollStep = 0;
    let seenOpId = null;
    const oldBooth = { id: 'unrelated-old', businessName: 'Retry Booth' };
    const correctBooth = { id: 'prj-correct-99', businessName: 'Retry Booth' };
    const h = makeHarness({
      signedIn: true,
      initialActiveProjectId: 'current-viewer-booth',
      initialActiveProjectData: { id: 'current-viewer-booth', businessName: 'Previous Booth' },
      fetch: async (url, init, { incCreated }) => {
        if (url === '/api/free-funnel/preview') {
          postCalls++;
          seenOpId = init?.headers?.['X-Idempotency-Key'] || init?.body?.get('clientOperationId') || null;
          incCreated(); // Server actually committed right before gateway returned ambiguous 502!
          return { ok: false, status: 502, json: async () => ({ error: 'BAD_GATEWAY' }) };
        }
        if (url.startsWith('/api/free-funnel/email/poll-status')) {
          pollStep++;
          // Immediate poll (1) & first delayed check (2): still committing -> no project bound yet
          if (pollStep <= 2) {
            return { ok: true, status: 200, json: async () => ({ verified: true }) };
          }
          // Third poll (delayed reconciliation): server exposes exact bound projectId for this operation!
          return {
            ok: true, status: 200,
            json: async () => ({ verified: true, clientOperationId: seenOpId, projectId: 'prj-correct-99' })
          };
        }
        if (url === '/api/customer/booths') {
          // Account has TWO identically named booths! Must NEVER use this endpoint!
          return { ok: true, status: 200, json: async () => ({ booths: [oldBooth, correctBooth] }) };
        }
        if (url === '/api/free-funnel/projects/prj-correct-99') {
          return { ok: true, status: 200, json: async () => ({ projectId: 'prj-correct-99', project: correctBooth }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
      renderStudioBooth: async (proj, callNum) => {
        if (callNum === 1) return { ok: false, error: 'FIRST_FRAME_TRANSIENT', message: 'GPU busy' };
        return { ok: true, renderEngine: 'WEBGL', width: 3840, height: 1985 };
      }
    });

    // Step 1: Ambiguous 502 without projectCreated:false -> AMBIGUOUS_PENDING, viewer untouched
    const out1 = await h.ctx.onVerificationSuccess({ verificationToken: 'vt-r10' });
    assert.equal(out1.status, 'AMBIGUOUS_PENDING');
    assert.equal(postCalls, 1);
    assert.equal(h.stats().renderCalls, 0);
    assert.equal(h.ctx.activeProjectId, 'current-viewer-booth');

    // Step 2: Delayed Check Status #1 -> still pending, 0 duplicate POSTs
    const out2 = await h.ctx.handleCheckVerificationStatus();
    assert.equal(out2.status, 'AMBIGUOUS_PENDING');
    assert.equal(postCalls, 1);
    assert.equal(h.stats().renderCalls, 0);

    // Step 3: Delayed Check Status #2 -> reconciles ONLY prj-correct-99 (ignores unrelated-old), first frame fails -> RENDER_FAILED
    const out3 = await h.ctx.handleCheckVerificationStatus();
    assert.equal(out3.status, 'PROJECT_CREATED_RENDER_FAILED');
    assert.equal(out3.projectId, 'prj-correct-99');
    assert.equal(h.stats().state.phase, 'RENDER_FAILED');
    assert.equal(h.stats().state.completedKey, null);
    assert.equal(postCalls, 1);

    // Step 4: Viewer-only retry recovers prj-correct-99 with 0 extra POST /preview calls!
    const out4 = await h.ctx.handleCheckVerificationStatus();
    assert.equal(out4.status, 'COMPLETED');
    assert.equal(out4.projectId, 'prj-correct-99');
    assert.equal(h.ctx.activeProjectId, 'prj-correct-99');
    assert.equal(postCalls, 1, 'Strictly 1 POST /preview across entire delayed recovery + viewer retry!');
    assert.equal(h.stats().createdCount, 1);
    assert.deepEqual(h.stats().renderedProjectIds, ['prj-correct-99', 'prj-correct-99']);
    assert.equal(h.stats().state.completedKey, 'poll-secret-1');
    console.log('  [PASS] R10 Ambiguous 502 + delayed reconciliation + two same-name booths -> recovered ONLY prj-correct-99 + viewer-only retry (1 POST total)');
  }

  // R11: Strict project ID validation across top-level AND nested `data` objects
  {
    // 11a: poll-status returns mismatched project.id vs projectId
    const hA = makeHarness({
      initialActiveProjectId: 'safe-current',
      fetch: async (url) => {
        if (url === '/api/free-funnel/preview') throw new Error('dropped');
        if (url.startsWith('/api/free-funnel/email/poll-status')) {
          return { ok: true, status: 200, json: async () => ({ verified: true, projectId: 'prj-expected', project: { id: 'unrelated-old' } }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });
    const rA = await hA.ctx.onVerificationSuccess({ verificationToken: 'vt-11a' });
    assert.equal(rA.status, 'AMBIGUOUS_PENDING');
    assert.equal(hA.stats().renderCalls, 0);
    assert.equal(hA.ctx.activeProjectId, 'safe-current');

    // 11b: /projects/:id returns project with mismatched nested project.data.projectId
    const hB = makeHarness({
      initialActiveProjectId: 'safe-current',
      fetch: async (url) => {
        if (url === '/api/free-funnel/preview') throw new Error('dropped');
        if (url.startsWith('/api/free-funnel/email/poll-status')) {
          return { ok: true, status: 200, json: async () => ({ verified: true, projectId: 'prj-expected' }) };
        }
        if (url === '/api/free-funnel/projects/prj-expected') {
          return { ok: true, status: 200, json: async () => ({ project: { id: 'prj-expected', data: { projectId: 'unrelated-old' } } }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });
    const rB = await hB.ctx.onVerificationSuccess({ verificationToken: 'vt-11b' });
    assert.equal(rB.status, 'AMBIGUOUS_PENDING');
    assert.equal(hB.stats().renderCalls, 0);
    assert.equal(hB.ctx.activeProjectId, 'safe-current');

    // 11c: /preview returns mismatched nested data.id
    const hC = makeHarness({
      initialActiveProjectId: 'safe-current',
      fetch: async (url) => {
        if (url === '/api/free-funnel/preview') {
          return {
            ok: true, status: 201,
            json: async () => ({ projectId: 'prj-expected', data: { id: 'unrelated-old' }, project: { id: 'prj-expected' } })
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });
    const rC = await hC.ctx.onVerificationSuccess({ verificationToken: 'vt-11c' });
    assert.equal(rC.status, 'PROJECT_ID_MISMATCH');
    assert.equal(hC.stats().renderCalls, 0);
    assert.equal(hC.stats().state.completedKey, null);
    assert.equal(hC.ctx.activeProjectId, 'safe-current');

    // 11d: completeBoothTransitionAndVerifyFirstFrame rejects mismatched nested data directly
    const rD = await hC.ctx.completeBoothTransitionAndVerifyFirstFrame({
      projectId: 'prj-expected',
      project: { id: 'prj-expected', data: { id: 'unrelated-old' } }
    });
    assert.equal(rD.status, 'PROJECT_ID_MISMATCH');
    assert.equal(hC.stats().renderCalls, 0);
    assert.equal(hC.ctx.activeProjectId, 'safe-current');
    console.log('  [PASS] R11 Top-level & nested `data` project ID mismatches rejected before viewer mutation (4/4 subcases)');
  }

  // R12: Minimal-subset extraction resilience + real db.js two-identically-named-booths binding
  {
    // 12a: Extract WITHOUT validateAuthorizedBoothPayload (proves inline fallback works in independent harnesses)
    const minFns = [
      'completeBoothTransitionAndVerifyFirstFrame',
      'reconcileExistingBoothAfterAmbiguousError',
      'onVerificationSuccess',
      'executeBoothGeneration',
      'openDuplicateModal',
      'closeDuplicateModal',
      'handleDuplicateContinue'
    ];
    const hMin = makeHarness({
      fnList: minFns,
      signedIn: true,
      initialActiveProjectId: 'safe-min',
      fetch: async (url) => {
        if (url === '/api/free-funnel/preview') return { ok: false, status: 409, json: async () => ({ existingProjectId: 'requested-42' }) };
        if (url.startsWith('/api/free-funnel/email/poll-status')) return { ok: true, status: 200, json: async () => ({ verified: true }) };
        if (url === '/api/customer/booths') return { ok: true, status: 200, json: async () => ({ booths: [{ id: 'unrelated-old', businessName: 'Retry Booth' }] }) };
        return { ok: false, status: 404, json: async () => ({}) };
      }
    });
    const outMin = await hMin.ctx.onVerificationSuccess({ verificationToken: 'vt-min' });
    assert.equal(outMin.status, 'PROJECT_EXISTS_CONFLICT');
    assert.equal(hMin.stats().renderCalls, 0);
    assert.equal(hMin.ctx.activeProjectId, 'safe-min');

    // 12b: Real db.js binding with TWO identically named booths under one account
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vshow-r125-id-'));
    const prevDataDir = process.env.DATA_DIR;
    const prevHmac = process.env.FREE_PREVIEW_HMAC_SECRET;
    try {
      process.env.DATA_DIR = tmpDir;
      process.env.FREE_PREVIEW_HMAC_SECRET = 'local-test-hmac-secret-r125-identity-0001';
      delete require.cache[require.resolve(path.join(root, 'server/db.js'))];
      const dbMod = require(path.join(root, 'server/db.js'));

      // Create two identically named booths ("Retry Booth") for same email
      const ev1 = await dbMod.issueEmailVerificationCode('same-biz@example.test', 'Retry Booth', '127.0.0.1');
      const v1 = await dbMod.verifyEmailCode('same-biz@example.test', ev1._rawCode);
      const p1 = await dbMod.createFreePreviewProject({
        businessName: 'Retry Booth', email: 'same-biz@example.test', photoUrl: '/uploads/a.jpg', ip: '127.0.0.1',
        verificationToken: v1.verificationToken, bypass: true
      });
      await dbMod.bindProjectToChallengeOrOperation({
        email: 'same-biz@example.test', verificationToken: v1.verificationToken,
        pollSecret: ev1.pollSecret, challengeId: v1.challengeId, clientOperationId: 'op-booth-1', projectId: p1.id
      });

      // Second challenge (force bypass 5s idempotency by marking old entry VERIFIED already -> new code issued)
      const ev2 = await dbMod.issueEmailVerificationCode('same-biz@example.test', 'Retry Booth', '127.0.0.1');
      const v2 = await dbMod.verifyEmailCode('same-biz@example.test', ev2._rawCode);
      const p2 = await dbMod.createFreePreviewProject({
        businessName: 'Retry Booth', email: 'same-biz@example.test', photoUrl: '/uploads/b.jpg', ip: '127.0.0.1',
        verificationToken: v2.verificationToken, bypass: true
      });
      await dbMod.bindProjectToChallengeOrOperation({
        email: 'same-biz@example.test', verificationToken: v2.verificationToken,
        pollSecret: ev2.pollSecret, challengeId: v2.challengeId, clientOperationId: 'op-booth-2', projectId: p2.id
      });
      assert.notEqual(p1.id, p2.id);

      // Polling with ev1's pollSecret+op returns strictly p1; ev2's pollSecret+op returns strictly p2!
      const poll1 = dbMod.checkEmailVerificationStatus('same-biz@example.test', ev1.pollSecret, 'op-booth-1');
      const poll2 = dbMod.checkEmailVerificationStatus('same-biz@example.test', ev2.pollSecret, 'op-booth-2');
      assert.equal(poll1.projectId, p1.id);
      assert.equal(poll2.projectId, p2.id);

      // Lookup by operationId returns exact bound project even with identical businessName
      const look1 = dbMod.lookupProjectByChallengeOrOperation({ email: 'same-biz@example.test', pollSecret: ev1.pollSecret, clientOperationId: 'op-booth-1' });
      const look2 = dbMod.lookupProjectByChallengeOrOperation({ email: 'same-biz@example.test', pollSecret: ev2.pollSecret, clientOperationId: 'op-booth-2' });
      assert.equal(look1.projectId, p1.id);
      assert.equal(look2.projectId, p2.id);

      // Wrong operationId on unbound challenge returns null (NEVER falls back to p1 by name!)
      const ev3 = await dbMod.issueEmailVerificationCode('same-biz@example.test', 'Retry Booth', '127.0.0.1');
      await dbMod.verifyEmailCode('same-biz@example.test', ev3._rawCode);
      const poll3 = dbMod.checkEmailVerificationStatus('same-biz@example.test', ev3.pollSecret, 'op-booth-3-unbound');
      assert.equal(poll3.verified, true);
      assert.equal(poll3.projectId, null, 'Unbound verified challenge MUST return projectId:null, NEVER older same-name booth!');
    } finally {
      if (prevDataDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevDataDir;
      if (prevHmac === undefined) delete process.env.FREE_PREVIEW_HMAC_SECRET; else process.env.FREE_PREVIEW_HMAC_SECRET = prevHmac;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  [PASS] R12 Minimal-subset extract safety + real db.js two-same-name-booth authenticated challenge/operation binding');
  }

  console.log('\n=== ROUND 125-Q2 IDENTITY & RETRY SUITE RESULTS ===');
  console.log(JSON.stringify({
    R1: 'PASS', R2: 'PASS', R3: 'PASS', R4: 'PASS', R5: 'PASS', R6: 'PASS',
    R7: 'PASS', R8: 'PASS', R9: 'PASS', R10: 'PASS', R11: 'PASS', R12: 'PASS'
  }));
  console.log('ALL ROUND 125-Q2 IDENTITY & RETRY TESTS PASSED (12/12)');
}

run().catch((err) => {
  console.error('[FAIL]', err && err.stack ? err.stack : err);
  process.exit(1);
});
