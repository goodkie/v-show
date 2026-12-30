/**
 * Round 124 Targeted Closure — Deterministic Client Race-Condition & UI Consistency Tests
 * Extracts the REAL production functions from client/index.html and executes them in a Node VM sandbox:
 *   C1  Cross-project rapid switch (initPhotoImmersiveThree):
 *       Delay Project A (no fast frame) -> switch to Project B -> B renders READY -> release A with SUCCESS
 *       AND repeat releasing A with FAILURE. Assert B retains image, READY state, banner, no A overlay/toast/error report.
 *   C2  Same-project rapid Original <-> Cleaned switch (toggleFreeBoothOriginalCleaned):
 *       Fire switch #1 (ORIGINAL, delayed) then switch #2 (CLEANED, fast) -> #2 commits -> release #1 once with SUCCESS
 *       and once with FAILURE. Assert #1 is stale and NEVER overwrites #2's activeProjectData, badge, or toast.
 *       Also assert a single failed version switch rolls back server pointer, does NOT commit new activeProjectData,
 *       and does NOT emit a success toast.
 *   C3  UI consistency: duplicate HTTP suffix removed, and renderFreeBoothQualityBar distinguishes
 *       generated-quality record vs current DISPLAY FAILED / ORIGINAL FALLBACK state.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const INDEX_HTML = path.resolve(__dirname, '../virtual-tradeshow-commercial-v1/app_build/client/index.html');
const html = fs.readFileSync(INDEX_HTML, 'utf8');

function extractFunc(name) {
  const markers = [`async function ${name}(`, `function ${name}(`];
  let start = -1;
  for (const m of markers) {
    const idx = html.indexOf(m);
    if (idx !== -1 && (start === -1 || idx < start)) start = idx;
  }
  if (start === -1) throw new Error(`Function not found in index.html: ${name}`);
  // Find closing ')' of parameter list first (skips default params like `opts = {}`)
  let p = html.indexOf('(', start);
  let pDepth = 0;
  while (p < html.length) {
    if (html[p] === '(') pDepth++;
    else if (html[p] === ')') {
      pDepth--;
      if (pDepth === 0) { p++; break; }
    }
    p++;
  }
  // Walk braces respecting strings/comments
  let i = html.indexOf('{', p);
  let depth = 0;
  while (i < html.length) {
    const ch = html[i];
    const next = html[i + 1];
    if (ch === '/' && next === '/') {
      while (i < html.length && html[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i = html.indexOf('*/', i + 2);
      if (i === -1) throw new Error(`Unterminated block comment in ${name}`);
      i += 2;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const q = ch;
      i++;
      while (i < html.length) {
        if (html[i] === '\\') { i += 2; continue; }
        if (html[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
    i++;
  }
  throw new Error(`Unterminated function body: ${name}`);
}

function makeDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeSandbox(overrides = {}) {
  const diagEvents = [];
  const toasts = [];
  const overlays = [];
  const bannerHistory = [];
  const serverCalls = [];
  const elMap = new Map();
  const getEl = (id) => {
    if (!elMap.has(id)) {
      elMap.set(id, {
        id,
        style: {},
        textContent: '',
        innerHTML: '',
        disabled: false,
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        getBoundingClientRect: () => ({ width: 966, height: 543 }),
        clientWidth: 966,
        clientHeight: 543,
        querySelector: () => null,
        remove() {}
      });
    }
    return elMap.get(id);
  };

  const sandbox = {
    console,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Promise,
    RegExp,
    Error,
    JSON,
    URL,
    isThreeInitialized: true,
    activeProjectId: null,
    activeProjectData: null,
    renderer: { capabilities: { maxTextureSize: 8192 }, setSize() {} },
    camera: { aspect: 1, updateProjectionMatrix() {} },
    VIEWER_MODE: 'OWNER_EDITOR',
    p3dGetAuthToken: () => 'tok_test',
    localStorage: { getItem: () => 'tok_test' },
    document: { getElementById: getEl },
    __BOOTH_TEX_LOAD_TOKEN__: 0,
    __FREE_BOOTH_SWITCH_TOKEN__: 0,
    __BOOTH_VIEWER_READY_STATE__: null,
    __FREE_BOOTH_VIEWER_STATE__: null,
    __LAST_VALID_BOOTH_TEXTURE__: null,
    __VSHOW_TEST_DIAG__: {
      record: (cat, name, opts) => diagEvents.push({ cat, name, opts })
    },
    showToast: (msg, type) => toasts.push({ msg, type }),
    setBoothBannerReadyState: (state, detail) => {
      sandbox.__BOOTH_VIEWER_READY_STATE__ = state;
      bannerHistory.push({ state, detail: detail || '' });
    },
    showBoothViewerRecoveryOverlay: (opts) => overlays.push(opts),
    getActiveBoothBackground: (p) => {
      if (!p) return null;
      if (p.activeBackground) return p.activeBackground;
      return { url: p.sourceAsset?.previewUrl || p.sourceAsset?.originalUrl, type: 'FREE_BOOTH_MASTER', versionId: 'bver-clean' };
    },
    selectProgressiveTextureUrls: (url, p, opts = {}) => {
      if (opts.preferOriginal) return { fastList: [p.sourceAsset.originalUrl], highList: [p.sourceAsset.originalUrl] };
      return { fastList: [], highList: [url] };
    },
    fetch: async (url, init) => {
      serverCalls.push({ url, method: init?.method || 'GET', body: init?.body || null });
      if (overrides.fetchImpl) return overrides.fetchImpl(url, init);
      throw new Error('unexpected fetch: ' + url);
    },
    loadBoothImageElement: async (url, opts) => {
      if (overrides.loadImgImpl) return overrides.loadImgImpl(url, opts);
      return { naturalWidth: 3840, naturalHeight: 2160, src: url, __vshowMeta: { url } };
    },
    applyDecodedBoothTexture: (img, url, proj, opts) => {
      if (overrides.applyImpl) return overrides.applyImpl(img, url, proj, opts);
      const disp = sandbox.resolveDisplayedBoothVersion(url, proj);
      const res = {
        ok: true, url, urlClass: disp.urlClass, urlHash: sandbox.shortUrlHash(url),
        versionId: disp.versionId, isOriginal: disp.isOriginal, isOriginalFallback: false,
        width: img.naturalWidth, height: img.naturalHeight, renderEngine: 'WEBGL'
      };
      sandbox.__BOOTH_VIEWER_READY_STATE__ = 'READY';
      sandbox.__LAST_VALID_BOOTH_TEXTURE__ = { projectId: proj.id, url, isOriginal: disp.isOriginal, versionId: disp.versionId, width: img.naturalWidth, height: img.naturalHeight };
      sandbox.__FREE_BOOTH_VIEWER_STATE__ = { firstFrameVerified: true, displayedIsOriginal: disp.isOriginal, displayedVersionId: disp.versionId, displayedUrlClass: disp.urlClass, natWidth: img.naturalWidth, natHeight: img.naturalHeight };
      sandbox.renderFreeBoothQualityBar(proj);
      return res;
    },
    ...overrides
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const fns = [
    'formatBoothLoadErrorMessage',
    'classifyBoothAssetUrl',
    'resolveDisplayedBoothVersion',
    'shortUrlHash',
    'renderFreeBoothQualityBar',
    'switchActiveBoothTexture',
    'toggleFreeBoothOriginalCleaned',
    'initPhotoImmersiveThree'
  ];
  for (const fn of fns) {
    vm.runInContext(extractFunc(fn), sandbox, { filename: `index.html#${fn}` });
  }
  return { sandbox, diagEvents, toasts, overlays, bannerHistory, serverCalls, getEl };
}

async function run() {
  console.log('=== RUNNING ROUND 124 DETERMINISTIC CLIENT RACE & UI TESTS ===');
  const results = {};

  // ── C1: Cross-project rapid switch (delayed A -> B renders READY -> A resolves SUCCESS / A rejects FAIL) ──
  for (const releaseMode of ['SUCCESS', 'FAILURE']) {
    const defA = makeDeferred();
    const projA = { id: 'prj-free-projA', sourceAsset: { originalUrl: '/uploads/capture-A.jpg' }, activeBackground: { url: '/uploads/booth_free_master_A_4k.jpg', versionId: 'bver-a', type: 'FREE_BOOTH_MASTER' } };
    const projB = { id: 'prj-free-projB', sourceAsset: { originalUrl: '/uploads/capture-B.jpg' }, activeBackground: { url: '/uploads/booth_free_master_B_4k.jpg', versionId: 'bver-b', type: 'FREE_BOOTH_MASTER' } };

    const ctx = makeSandbox({
      setupStudioProducts: () => {},
      loadImgImpl: (url) => {
        if (url.includes('_A_')) return defA.promise;
        if (url.includes('capture-A')) return defA.promise;
        return Promise.resolve({ naturalWidth: 3840, naturalHeight: 2160, src: url, __vshowMeta: { url } });
      }
    });
    const { sandbox, diagEvents, toasts, overlays, bannerHistory } = ctx;

    // Start Project A (no fast frame, blocked on defA)
    sandbox.activeProjectId = projA.id;
    sandbox.activeProjectData = projA;
    const pA = sandbox.initPhotoImmersiveThree(projA.activeBackground.url, projA);

    // Navigate to Project B before A finishes
    sandbox.activeProjectId = projB.id;
    sandbox.activeProjectData = projB;
    const resB = await sandbox.initPhotoImmersiveThree(projB.activeBackground.url, projB);
    assert.strictEqual(resB.ok, true, `C1(${releaseMode}): B must render ok`);
    assert.strictEqual(sandbox.__BOOTH_VIEWER_READY_STATE__, 'READY');
    assert.strictEqual(sandbox.__LAST_VALID_BOOTH_TEXTURE__.projectId, projB.id);
    const bannersBefore = bannerHistory.length;

    // Now release Project A
    if (releaseMode === 'SUCCESS') {
      defA.resolve({ naturalWidth: 3840, naturalHeight: 2160, src: projA.activeBackground.url, __vshowMeta: { url: projA.activeBackground.url } });
    } else {
      const err = new Error('Asset fetch failed (HTTP 403)');
      err.code = 'HTTP_403'; err.httpStatus = 403;
      defA.reject(err);
    }
    const resA = await pA;
    assert.strictEqual(resA.ok, false, `C1(${releaseMode}): stale A must not report ok`);
    assert.strictEqual(resA.stale, true, `C1(${releaseMode}): stale A must propagate stale:true`);
    assert.strictEqual(sandbox.__BOOTH_VIEWER_READY_STATE__, 'READY', `C1(${releaseMode}): B READY state must remain intact`);
    assert.strictEqual(sandbox.__LAST_VALID_BOOTH_TEXTURE__.projectId, projB.id, `C1(${releaseMode}): B texture must remain active`);
    assert.strictEqual(overlays.length, 0, `C1(${releaseMode}): A must NOT open recovery overlay over B`);
    assert.strictEqual(toasts.length, 0, `C1(${releaseMode}): A must NOT emit toast over B`);
    assert.strictEqual(bannerHistory.length, bannersBefore, `C1(${releaseMode}): A must NOT change banner after B rendered`);
    assert(!diagEvents.some(e => e.name === 'ALL_ASSET_CANDIDATES_FAILED' || e.name === 'ASSET_CANDIDATE_FAILED'), `C1(${releaseMode}): stale A must NOT report erroneous failure`);
  }
  results.C1 = 'PASS';
  console.log('  [PASS] C1 Cross-project rapid switch (delayed A -> B, A succeeds & A fails)');

  // ── C2: Same-project rapid Original <-> Cleaned switches + failed switch rollback ──
  for (const staleMode of ['SUCCESS', 'FAILURE']) {
    const defOrig = makeDeferred();
    const origUrl = '/uploads/capture-same-1.jpg';
    const cleanUrl = '/uploads/booth_free_master_same_4k.jpg';
    const bgOrig = { versionId: 'bver-orig-init', type: 'ORIGINAL', url: origUrl };
    const bgClean = { versionId: 'bver-clean-1', type: 'FREE_BOOTH_MASTER', url: cleanUrl, width: 3840, height: 2160 };
    const makeProj = (activeBg) => ({
      id: 'prj-free-same1',
      sourceAsset: { originalUrl: origUrl, originalWidth: 4000, originalHeight: 2250 },
      activeBackground: activeBg,
      backgroundVersions: [bgOrig, bgClean],
      freeBoothQualityReport: { status: 'COMPLETED_CLEAN', peopleRemoval: { removedCount: 5 }, original: { width: 4000, height: 2250 }, master: { width: 3840, height: 2160 } }
    });

    const ctx = makeSandbox({
      fetchImpl: async (url) => {
        if (url.includes('/revert-original')) {
          return { ok: true, json: async () => ({ success: true, activeBackground: bgOrig, project: makeProj(bgOrig) }) };
        }
        if (url.includes('/select-version')) {
          return { ok: true, json: async () => ({ success: true, activeBackground: bgClean, project: makeProj(bgClean) }) };
        }
        throw new Error('unexpected ' + url);
      },
      loadImgImpl: (url) => {
        if (url === origUrl) return defOrig.promise;
        return Promise.resolve({ naturalWidth: 3840, naturalHeight: 2160, src: url, __vshowMeta: { url } });
      }
    });
    const { sandbox, toasts, getEl } = ctx;
    sandbox.activeProjectId = 'prj-free-same1';
    sandbox.activeProjectData = makeProj(bgClean);
    sandbox.__FREE_BOOTH_VIEWER_STATE__ = { firstFrameVerified: true, displayedIsOriginal: false, displayedVersionId: bgClean.versionId };

    // Fire switch #1 (to ORIGINAL, blocked on defOrig)
    const sw1 = sandbox.toggleFreeBoothOriginalCleaned();
    await new Promise(r => setImmediate(r));
    // Rapidly fire switch #2 (back to CLEANED, resolves fast)
    sandbox.__FREE_BOOTH_VIEWER_STATE__ = { firstFrameVerified: true, displayedIsOriginal: true, displayedVersionId: bgOrig.versionId };
    const sw2 = await sandbox.toggleFreeBoothOriginalCleaned();
    assert.strictEqual(sw2.ok, true, `C2(${staleMode}): newer switch #2 must commit`);
    assert.strictEqual(sandbox.__LAST_VALID_BOOTH_TEXTURE__.url, cleanUrl);
    const toastCountAfterSw2 = toasts.length;

    // Release delayed switch #1
    if (staleMode === 'SUCCESS') {
      defOrig.resolve({ naturalWidth: 4000, naturalHeight: 2250, src: origUrl, __vshowMeta: { url: origUrl } });
    } else {
      defOrig.reject(Object.assign(new Error('Asset fetch failed (HTTP 500)'), { code: 'HTTP_500', httpStatus: 500 }));
    }
    const r1 = await sw1;
    assert.strictEqual(r1.stale, true, `C2(${staleMode}): stale switch #1 must return stale:true`);
    assert.strictEqual(sandbox.__LAST_VALID_BOOTH_TEXTURE__.url, cleanUrl, `C2(${staleMode}): #1 must NOT overwrite #2 texture`);
    assert.strictEqual(sandbox.activeProjectData.activeBackground.versionId, bgClean.versionId, `C2(${staleMode}): #1 must NOT overwrite #2 activeProjectData`);
    assert.strictEqual(toasts.length, toastCountAfterSw2, `C2(${staleMode}): #1 must NOT emit stale toast`);
    assert(getEl('fbqStatusBadge').innerHTML.includes('3840×2160'), `C2(${staleMode}): badge must still reflect CLEANED master`);
  }

  // Single failed switch rollback check
  {
    const origUrl = '/uploads/capture-rb.jpg';
    const cleanUrl = '/uploads/booth_free_master_rb_4k.jpg';
    const bgOrig = { versionId: 'bver-orig-init', type: 'ORIGINAL', url: origUrl };
    const bgClean = { versionId: 'bver-clean-rb', type: 'FREE_BOOTH_MASTER', url: cleanUrl, width: 3840, height: 2160 };
    const projClean = { id: 'prj-free-rb', sourceAsset: { originalUrl: origUrl }, activeBackground: bgClean, backgroundVersions: [bgOrig, bgClean], freeBoothQualityReport: { status: 'COMPLETED_CLEAN' } };
    const projOrig = { ...projClean, activeBackground: bgOrig };
    const ctx = makeSandbox({
      fetchImpl: async (url) => {
        if (url.includes('/revert-original')) return { ok: true, json: async () => ({ success: true, activeBackground: bgOrig, project: projOrig }) };
        if (url.includes('/select-version')) return { ok: true, json: async () => ({ success: true, activeBackground: bgClean, project: projClean }) };
        throw new Error('unexpected ' + url);
      },
      loadImgImpl: async () => { throw Object.assign(new Error('Asset fetch failed (HTTP 404)'), { code: 'HTTP_404', httpStatus: 404 }); }
    });
    const { sandbox, serverCalls, toasts } = ctx;
    sandbox.activeProjectId = projClean.id;
    sandbox.activeProjectData = projClean;
    sandbox.__LAST_VALID_BOOTH_TEXTURE__ = { projectId: projClean.id, url: cleanUrl, isOriginal: false, versionId: bgClean.versionId };
    sandbox.__FREE_BOOTH_VIEWER_STATE__ = { firstFrameVerified: true, displayedIsOriginal: false, displayedVersionId: bgClean.versionId };

    const res = await sandbox.toggleFreeBoothOriginalCleaned();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.rolledBack, true, 'failed switch must report rolledBack:true');
    assert.strictEqual(sandbox.activeProjectData.activeBackground.versionId, bgClean.versionId, 'must NOT commit failed target version');
    assert(serverCalls.some(c => c.url.includes('/select-version')), 'must best-effort roll back server pointer to previous cleaned version');
    assert(!toasts.some(t => t.type === 'info' && /Reverted|Switched/.test(t.msg)), 'must NEVER emit false success toast on failed switch');
  }
  results.C2 = 'PASS';
  console.log('  [PASS] C2 Same-project rapid Original<->Cleaned switches + failed-switch rollback');

  // ── C3: Duplicate HTTP suffix + Display-failure badge separation ──
  {
    const { sandbox, getEl } = makeSandbox();
    const m1 = sandbox.formatBoothLoadErrorMessage({ message: 'Asset fetch failed (HTTP 403)', httpStatus: 403 }, 'Retry or verify your session.');
    assert.strictEqual(m1, 'Asset fetch failed (HTTP 403). Retry or verify your session.', `No duplicate HTTP suffix: got "${m1}"`);
    const m2 = sandbox.formatBoothLoadErrorMessage({ message: 'Permission denied', httpStatus: 403 }, 'Retry.');
    assert.strictEqual(m2, 'Permission denied (HTTP 403). Retry.');

    // Generated quality COMPLETED_CLEAN, but current viewer DISPLAY FAILED -> MUST NOT show green Clean Master!
    sandbox.__BOOTH_VIEWER_READY_STATE__ = 'FAILED';
    sandbox.__FREE_BOOTH_VIEWER_STATE__ = { firstFrameVerified: false };
    sandbox.renderFreeBoothQualityBar({
      id: 'prj-free-ui',
      sourceAsset: { originalUrl: '/uploads/capture-ui.jpg', originalWidth: 4000, originalHeight: 2250 },
      activeBackground: { versionId: 'bver-1', type: 'FREE_BOOTH_MASTER', url: '/uploads/booth_free_master_ui_4k.jpg', width: 3840, height: 2160 },
      freeBoothQualityReport: { status: 'COMPLETED_CLEAN', peopleRemoval: { removedCount: 12 } }
    });
    const badgeHtml = getEl('fbqStatusBadge').innerHTML;
    const metaTxt = getEl('fbqMetaText').textContent;
    assert(badgeHtml.includes('DISPLAY FAILED'), `Must show DISPLAY FAILED badge, got: ${badgeHtml}`);
    assert(!badgeHtml.includes('Bystander(s) Removed'), `Must NOT show green Clean Master badge when display failed, got: ${badgeHtml}`);
    assert(metaTxt.includes('Display failed'), `Meta text must note display failure, got: ${metaTxt}`);

    // Fallback to original when master failed -> MUST show amber ORIGINAL FALLBACK
    sandbox.__BOOTH_VIEWER_READY_STATE__ = 'READY';
    sandbox.__FREE_BOOTH_VIEWER_STATE__ = { firstFrameVerified: true, isOriginalFallback: true, displayedIsOriginal: true, natWidth: 4000, natHeight: 2250 };
    sandbox.renderFreeBoothQualityBar({
      id: 'prj-free-ui',
      sourceAsset: { originalUrl: '/uploads/capture-ui.jpg', originalWidth: 4000, originalHeight: 2250 },
      activeBackground: { versionId: 'bver-1', type: 'FREE_BOOTH_MASTER', url: '/uploads/booth_free_master_ui_4k.jpg', width: 3840, height: 2160 },
      freeBoothQualityReport: { status: 'COMPLETED_CLEAN', peopleRemoval: { removedCount: 12 } }
    });
    assert(getEl('fbqStatusBadge').innerHTML.includes('ORIGINAL FALLBACK'), 'Must label ORIGINAL FALLBACK');
  }
  results.C3 = 'PASS';
  console.log('  [PASS] C3 No duplicate HTTP suffix + display-failure & original-fallback badge accuracy');

  console.log('\n=== CLIENT RACE & UI SUITE RESULTS ===');
  console.log(JSON.stringify(results));
  console.log('ALL ROUND 124 CLIENT RACE & UI TESTS PASSED (3/3)');
}

run().catch(err => {
  console.error('[FAIL]', err && err.stack ? err.stack : err);
  process.exit(1);
});
