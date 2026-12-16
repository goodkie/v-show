'use strict';
/**
 * XPIDER All-5 Suite Sibling Patcher (Non-Destructive Staged Copy Only!)
 *
 * Copies a sibling extension into a clean staging directory (NEVER mutating original dev folders),
 * injects the Hybrid Master-First + Fallback cooperative proxy bridge (`modules/xpider-coop-proxy-bridge.js`),
 * ensures permanent pinned manifest key (for BizFinder Pro), adds `externally_connectable.ids`
 * for all 5 suite extensions, and validates syntax & manifest integrity.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const SUITE_IDS = Object.freeze({
  autoform: 'ldlijlaccfeelfdhgnjbibniocefckjj',
  gmaps: 'cpfhndadffgodcbbckeanecgmcflelji',
  bingmaps: 'pklbchfpmnlhiboaalfccngnlginjcfb',
  crawler: 'jaapjbjgkmmghkacgpebbjjhhknopaop',
  bizfinder: 'bmblbofjlnicclobmkneinmlndfomcph'
});

const SIBLING_SHORT_NAMES = Object.freeze({
  gmaps: 'GMaps',
  bingmaps: 'BingMaps',
  crawler: 'Crawler',
  bizfinder: 'BizFinder'
});

// [RC44] Minimum verified sibling versions enforced during All-5 suite builds so frozen
// older baselines (e.g. BingMaps v1.2.1 instead of v1.2.5.1) can NEVER be packaged again.
const MIN_SIBLING_VERSIONS = Object.freeze({
  gmaps: '1.1.74',
  bingmaps: '1.2.5.1',
  crawler: '1.2.68',
  bizfinder: '3.3.0'
});

function compareDottedVersion(a, b) {
  const pa = String(a || '').trim().split('.').map(x => parseInt(x, 10) || 0);
  const pb = String(b || '').trim().split('.').map(x => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

// Deterministic RSA-2048 SPKI public key (NOT a secret) pinning BizFinder Pro to bmblbofjlnicclobmkneinmlndfomcph
const BIZFINDER_PINNED_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoP9aHxRDvJbshPKpELzbfSQT+8S49uKwIOvS/8bkpNE6aS9opYbjra/aLFA7Do1pYfcK0n+Tg67WBFHKrmzqcqNLD1bNeXy1OIxNTZrwH8mPChk/8l4JSO5kSGXh1FggZuc94uChur5+5NpY+ul2HJm54DVXzCFhxdq0391fv/qLmJKbj3mnuxJ/a5EigjKUd5NKOaw4Tfzk9rnvZT+IGaUjTFBwDQ4yMDRD+6Rcga0z2dYQFNh4N3kfHvK4ltu4d/J7NH5StDpcQIaZu6TKNbGP9Dh4UIH9zeuAWi3PCOucW5S5RkIeWpNec3iPknBlWnsV87SEPCHFsC1s5PG+9QIDAQAB';

const ALL_SUITE_ID_LIST = Object.freeze(Object.values(SUITE_IDS));

function computeExtensionIdFromKey(keyB64) {
  const der = Buffer.from(String(keyB64 || ''), 'base64');
  const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  return hex.split('').map(c => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16))).join('');
}

function copyDirClean(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const skipDirs = new Set(['.git', 'node_modules', '.test_profile', 'backups', 'backup', 'evidence', 'logs', 'tmp']);
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isDirectory() && skipDirs.has(entry.name)) continue;
    if (!entry.isDirectory() && /\.(log|tmp|dpapi\.json)$/i.test(entry.name)) continue;
    const s = path.join(srcDir, entry.name);
    const d = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function patchStagedSiblingExtension({
  role,
  sourceExtDir,
  targetExtDir,
  bridgeSourcePath = path.join(__dirname, 'xpider-coop-proxy-bridge.js'),
  versionBarSourcePath = path.join(__dirname, 'xpider-suite-version-bar.js'),
  cruiserTabGuardSourcePath = path.join(__dirname, 'xpider-autocruiser-tab-guard.js'),
  bingMoveTimeoutUiSourcePath = path.join(__dirname, 'xpider-bingmaps-move-timeout-ui.js'),
  suiteVersion = 'v7.1.0-rc51',
  rcLabel = 'RC51',
  commitShort = '',
  builtAtUtc = new Date().toISOString(),
  suiteIconsRoot = path.join(__dirname, 'suite-icons'),
  enforceMinVersion = false
}) {
  if (!role || !SUITE_IDS[role] || role === 'autoform') {
    throw new Error(`INVALID_SIBLING_ROLE: ${role}`);
  }
  if (!sourceExtDir || !fs.existsSync(sourceExtDir)) {
    throw new Error(`SOURCE_EXT_DIR_NOT_FOUND: ${sourceExtDir}`);
  }
  if (!fs.existsSync(bridgeSourcePath)) {
    throw new Error(`BRIDGE_SOURCE_NOT_FOUND: ${bridgeSourcePath}`);
  }
  if (!fs.existsSync(versionBarSourcePath)) {
    throw new Error(`VERSION_BAR_SOURCE_NOT_FOUND: ${versionBarSourcePath}`);
  }

  // 1. Copy clean sibling extension into target staging directory (source remains 100% untouched!)
  if (fs.existsSync(targetExtDir)) {
    fs.rmSync(targetExtDir, { recursive: true, force: true });
  }
  copyDirClean(sourceExtDir, targetExtDir);

  // 2. Patch manifest.json (pin key if bizfinder, add externally_connectable.ids for all 4 other suite peers)
  const manifestPath = path.join(targetExtDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`MANIFEST_MISSING: ${manifestPath}`);
  }
  let manifestRaw = fs.readFileSync(manifestPath, 'utf8');
  if (manifestRaw.charCodeAt(0) === 0xFEFF) manifestRaw = manifestRaw.slice(1);
  const manifest = JSON.parse(manifestRaw);
  if (enforceMinVersion && MIN_SIBLING_VERSIONS[role]) {
    const minVer = MIN_SIBLING_VERSIONS[role];
    const curVer = String(manifest.version || '0.0.0');
    if (compareDottedVersion(curVer, minVer) < 0) {
      throw new Error(`SIBLING_VERSION_TOO_OLD (${role}): found v${curVer}, minimum required v${minVer}`);
    }
  }
  const expectedId = SUITE_IDS[role];

  if (role === 'bizfinder' && !manifest.key) {
    manifest.key = BIZFINDER_PINNED_PUBLIC_KEY;
  }
  if (!manifest.key) {
    throw new Error(`MANIFEST_KEY_MISSING for ${role}`);
  }
  const actualId = computeExtensionIdFromKey(manifest.key);
  if (actualId !== expectedId) {
    throw new Error(`PINNED_ID_MISMATCH for ${role}: expected=${expectedId}, actual=${actualId}`);
  }

  const peerIds = ALL_SUITE_ID_LIST.filter(id => id !== expectedId);
  const existingExtIds = (manifest.externally_connectable && Array.isArray(manifest.externally_connectable.ids))
    ? manifest.externally_connectable.ids
    : [];
  const mergedIds = Array.from(new Set([...existingExtIds, ...peerIds]));
  manifest.externally_connectable = {
    ...(manifest.externally_connectable || {}),
    ids: mergedIds
  };

  // 2b. [RC41 Icon Integrity] Ensure every staged sibling app has genuine PNG icons (16/32/48/128)
  // in BOTH manifest.icons AND manifest.action.default_icon (fixes fake-PNG JPEGs in Crawler & missing action icon in BizFinder Pro).
  const isTruePngFile = (fp) => {
    try {
      if (!fs.existsSync(fp)) return false;
      const fd = fs.openSync(fp, 'r');
      const sig = Buffer.alloc(8);
      const n = fs.readSync(fd, sig, 0, 8, 0);
      fs.closeSync(fd);
      return n === 8 && sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4E && sig[3] === 0x47;
    } catch (_) {
      return false;
    }
  };
  let iconsInstalled = false;
  const roleIconSrcDir = suiteIconsRoot ? path.join(suiteIconsRoot, role) : '';
  const requiredSizes = ['16', '32', '48', '128'];
  if (roleIconSrcDir && fs.existsSync(roleIconSrcDir)) {
    const targetIconsDir = path.join(targetExtDir, 'icons');
    fs.mkdirSync(targetIconsDir, { recursive: true });
    const iconMap = {};
    for (const sz of requiredSizes) {
      const srcPng = path.join(roleIconSrcDir, `icon${sz}.png`);
      if (!isTruePngFile(srcPng)) {
        throw new Error(`SUITE_ICON_INVALID_PNG (${role}/${sz}): ${srcPng}`);
      }
      const dstPng = path.join(targetIconsDir, `icon${sz}.png`);
      fs.copyFileSync(srcPng, dstPng);
      // Also mirror into root icon{sz}.png if sibling originally kept root icons (e.g. GMaps)
      const rootMirror = path.join(targetExtDir, `icon${sz}.png`);
      if (fs.existsSync(rootMirror)) {
        fs.copyFileSync(srcPng, rootMirror);
      }
      iconMap[sz] = `icons/icon${sz}.png`;
    }
    manifest.icons = { ...iconMap };
    manifest.action = {
      ...(manifest.action || {}),
      default_icon: { ...iconMap }
    };
    iconsInstalled = true;
  } else {
    // Verify existing icons are valid PNGs and action.default_icon is populated
    if (manifest.icons && typeof manifest.icons === 'object') {
      if (!manifest.action) manifest.action = {};
      if (!manifest.action.default_icon) manifest.action.default_icon = { ...manifest.icons };
    }
  }
  // Fail-closed validation: every declared manifest icon must exist and be a true PNG
  for (const [sz, relIcon] of Object.entries(manifest.icons || {})) {
    const absIcon = path.join(targetExtDir, String(relIcon));
    if (!isTruePngFile(absIcon)) {
      throw new Error(`MANIFEST_ICON_NOT_TRUE_PNG (${role}/${sz}): ${relIcon}`);
    }
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // 3. Copy modules/xpider-coop-proxy-bridge.js into staged sibling extension
  const modulesDir = path.join(targetExtDir, 'modules');
  fs.mkdirSync(modulesDir, { recursive: true });
  const bridgeDestPath = path.join(modulesDir, 'xpider-coop-proxy-bridge.js');
  const bridgeCode = fs.readFileSync(bridgeSourcePath, 'utf8');
  fs.writeFileSync(bridgeDestPath, bridgeCode, 'utf8');

  // Validate bridge JS syntax
  new vm.Script(bridgeCode, { filename: 'xpider-coop-proxy-bridge.js' });

  // 3b. [RC45] For GMaps & BingMaps, install modules/xpider-autocruiser-tab-guard.js
  let cruiserTabGuardInstalled = false;
  const shouldInstallCruiserGuard = (role === 'gmaps' || role === 'bingmaps');
  if (shouldInstallCruiserGuard) {
    if (!fs.existsSync(cruiserTabGuardSourcePath)) {
      throw new Error(`CRUISER_TAB_GUARD_SOURCE_NOT_FOUND: ${cruiserTabGuardSourcePath}`);
    }
    const guardCode = fs.readFileSync(cruiserTabGuardSourcePath, 'utf8');
    new vm.Script(guardCode, { filename: 'xpider-autocruiser-tab-guard.js' });
    fs.writeFileSync(path.join(modulesDir, 'xpider-autocruiser-tab-guard.js'), guardCode, 'utf8');
    cruiserTabGuardInstalled = true;
  }

  // 4. Prepend importScripts('modules/xpider-coop-proxy-bridge.js') (+ tab guard for GMaps/BingMaps) at top of background.js (idempotent)
  const swRel = (manifest.background && manifest.background.service_worker) || 'background.js';
  const bgPath = path.join(targetExtDir, swRel);
  if (!fs.existsSync(bgPath)) {
    throw new Error(`BACKGROUND_SW_MISSING: ${bgPath}`);
  }
  let bgCode = fs.readFileSync(bgPath, 'utf8');
  if (bgCode.charCodeAt(0) === 0xFEFF) bgCode = bgCode.slice(1);
  const importLine = "importScripts('modules/xpider-coop-proxy-bridge.js');";
  const guardImportLine = "importScripts('modules/xpider-autocruiser-tab-guard.js');";
  let bgModified = false;
  if (shouldInstallCruiserGuard && !bgCode.includes('xpider-autocruiser-tab-guard.js')) {
    bgCode = `${guardImportLine}\n${bgCode}`;
    bgModified = true;
  }
  if (!bgCode.includes('xpider-coop-proxy-bridge.js')) {
    bgCode = `// [XPIDER Suite All-5 Hybrid Master-First + Fallback Proxy Bridge]\n${importLine}\n` + bgCode;
    bgModified = true;
  }
  if (bgModified) {
    fs.writeFileSync(bgPath, bgCode, 'utf8');
  }

  // Validate patched background.js syntax
  new vm.Script(bgCode, { filename: `${role}/${swRel}` });

  // 5. [RC37] Copy modules/xpider-suite-version-bar.js + suite-meta.json & inject <script> into side panel HTML
  const suiteMeta = {
    appRole: role,
    appShortName: SIBLING_SHORT_NAMES[role] || role,
    appName: String(manifest.name || ''),
    appVersion: String(manifest.version || ''),
    suiteVersion: String(suiteVersion || 'v7.1.0-rc51'),
    rcLabel: String(rcLabel || 'RC51'),
    commitShort: String(commitShort || '').trim().toLowerCase(),
    builtAtUtc: String(builtAtUtc || new Date().toISOString()),
    masterExtensionId: SUITE_IDS.autoform,
    releasesUrl: 'https://github.com/goodkie/v-show/releases'
  };
  fs.writeFileSync(path.join(targetExtDir, 'suite-meta.json'), JSON.stringify(suiteMeta, null, 2) + '\n', 'utf8');

  const versionBarDestPath = path.join(modulesDir, 'xpider-suite-version-bar.js');
  const rawVersionBarCode = fs.readFileSync(versionBarSourcePath, 'utf8');
  const stampedVersionBarCode = `/* Auto-stamped XPIDER Suite Meta */\nglobalThis.__XPIDER_SUITE_META = Object.freeze(${JSON.stringify(suiteMeta)});\n` + rawVersionBarCode;
  fs.writeFileSync(versionBarDestPath, stampedVersionBarCode, 'utf8');
  new vm.Script(stampedVersionBarCode, { filename: 'xpider-suite-version-bar.js' });

  const panelHtmlRelRaw = (manifest.side_panel && manifest.side_panel.default_path)
    || (manifest.action && manifest.action.default_popup)
    || '';
  const panelHtmlRel = String(panelHtmlRelRaw || '').replace(/\\/g, '/').replace(/^\/+/, '');
  let versionBarInjected = false;
  let versionBarScriptSrc = '';
  if (panelHtmlRel) {
    const panelHtmlPath = path.join(targetExtDir, panelHtmlRel);
    if (!fs.existsSync(panelHtmlPath)) {
      throw new Error(`PANEL_HTML_MISSING (${role}): ${panelHtmlPath}`);
    }
    const panelDirPosix = path.posix.dirname(panelHtmlRel);
    versionBarScriptSrc = (panelDirPosix === '.' || panelDirPosix === '')
      ? 'modules/xpider-suite-version-bar.js'
      : path.posix.relative(panelDirPosix, 'modules/xpider-suite-version-bar.js');
    let html = fs.readFileSync(panelHtmlPath, 'utf8');
    if (html.charCodeAt(0) === 0xFEFF) html = html.slice(1);
    if (!html.includes('xpider-suite-version-bar.js')) {
      const scriptTag = `  <script src="${versionBarScriptSrc}"></script>\n`;
      if (/<\/body>/i.test(html)) {
        html = html.replace(/<\/body>/i, (m) => `${scriptTag}${m}`);
      } else {
        html += `\n${scriptTag}`;
      }
      fs.writeFileSync(panelHtmlPath, html, 'utf8');
    }
    versionBarInjected = true;
  }

  // 6. [RC51] For BingMaps, install manual MAP_MOVE_TIMEOUT UI + live content.js wiring (non-destructive)
  let bingMoveTimeoutInstalled = false;
  if (role === 'bingmaps') {
    const spHtmlPath = path.join(targetExtDir, 'sidepanel.html');
    const spJsPath = path.join(targetExtDir, 'sidepanel.js');
    const contentJsPath = path.join(targetExtDir, 'content.js');
    const hasFullBingMapsSources = fs.existsSync(spHtmlPath) && fs.existsSync(spJsPath) && fs.existsSync(contentJsPath);
    if (hasFullBingMapsSources) {
      if (!fs.existsSync(bingMoveTimeoutUiSourcePath)) {
        throw new Error(`BING_MOVE_TIMEOUT_UI_SOURCE_NOT_FOUND: ${bingMoveTimeoutUiSourcePath}`);
      }
      const uiCode = fs.readFileSync(bingMoveTimeoutUiSourcePath, 'utf8');
      new vm.Script(uiCode, { filename: 'xpider-bingmaps-move-timeout-ui.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-bingmaps-move-timeout-ui.js'), uiCode, 'utf8');

      // 6a. Patch staged sidepanel.html with Manual Map Move Timeout slider + exact input + presets
      let spHtml = fs.readFileSync(spHtmlPath, 'utf8');
      if (spHtml.charCodeAt(0) === 0xFEFF) spHtml = spHtml.slice(1);
      // Strip legacy inline oninput on cruiserSkipK (our CSP-safe module wires it)
      spHtml = spHtml.replace(/\s+oninput="document\.getElementById\('cruiserSkipKVal'\)\.textContent=this\.value"/g, '');
      if (!spHtml.includes('xpiderMoveTimeoutControl')) {
        const startBtnAnchor = '<button id="startCruiserBtn"';
        if (!spHtml.includes(startBtnAnchor)) {
          throw new Error('BING_SIDEPANEL_START_BTN_ANCHOR_MISSING');
        }
        const timeoutBlock = [
          '<!-- [RC51] Manual Map Move Timeout Control (3s-300s · slider + exact input + presets) -->',
          '        <div class="range-control" id="xpiderMoveTimeoutControl" style="margin-top: 5px; margin-bottom: 18px;">',
          '          <div class="range-header">',
          '            <span>⏱️ Map Move Timeout (Manual)</span>',
          '            <span id="cruiserMoveTimeoutVal" class="range-badge">15s</span>',
          '          </div>',
          '          <input type="range" id="cruiserMoveTimeout" min="5" max="120" step="1" value="15" class="modern-slider">',
          '          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:7px;flex-wrap:wrap;">',
          '            <label for="cruiserMoveTimeoutInput" style="display:inline-flex;align-items:center;gap:4px;font-size:10.5px;color:#cbd5e1;">',
          '              <span>직접 입력:</span>',
          '              <input type="number" id="cruiserMoveTimeoutInput" min="3" max="300" step="1" value="15" aria-label="Map Move Timeout seconds" style="width:54px;padding:2px 5px;border-radius:5px;border:1px solid rgba(56,189,248,0.45);background:rgba(15,23,42,0.9);color:#f8fafc;font-size:11px;font-weight:700;text-align:right;font-family:ui-monospace,Consolas,monospace;">',
          '              <span style="color:#94a3b8;">초</span>',
          '            </label>',
          '            <div style="display:inline-flex;gap:4px;flex-wrap:wrap;">',
          '              <button type="button" class="xpider-move-timeout-preset" data-timeout-sec="7" style="padding:2px 6px;border-radius:5px;border:1px solid rgba(148,163,184,0.30);background:rgba(15,23,42,0.72);color:#cbd5e1;font-size:10px;font-weight:600;cursor:pointer;">7s</button>',
          '              <button type="button" class="xpider-move-timeout-preset" data-timeout-sec="15" style="padding:2px 6px;border-radius:5px;border:1px solid rgba(56,189,248,0.85);background:rgba(56,189,248,0.25);color:#e0f2fe;font-size:10px;font-weight:700;cursor:pointer;">15s</button>',
          '              <button type="button" class="xpider-move-timeout-preset" data-timeout-sec="30" style="padding:2px 6px;border-radius:5px;border:1px solid rgba(148,163,184,0.30);background:rgba(15,23,42,0.72);color:#cbd5e1;font-size:10px;font-weight:600;cursor:pointer;">30s</button>',
          '              <button type="button" class="xpider-move-timeout-preset" data-timeout-sec="60" style="padding:2px 6px;border-radius:5px;border:1px solid rgba(148,163,184,0.30);background:rgba(15,23,42,0.72);color:#cbd5e1;font-size:10px;font-weight:600;cursor:pointer;">60s</button>',
          '              <button type="button" class="xpider-move-timeout-preset" data-timeout-sec="120" style="padding:2px 6px;border-radius:5px;border:1px solid rgba(148,163,184,0.30);background:rgba(15,23,42,0.72);color:#cbd5e1;font-size:10px;font-weight:600;cursor:pointer;">120s</button>',
          '            </div>',
          '          </div>',
          '          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:4px;font-size:9.5px;color:#94a3b8;line-height:1.3;">',
          '            <span>기본 7s · 프록시/VPN·고속(3x) 시 20~60s 권장 (3~300초)</span>',
          '            <span id="cruiserMoveTimeoutSaved" style="color:#38bdf8;white-space:nowrap;opacity:0.75;"></span>',
          '          </div>',
          '        </div>',
          '',
          '        '
        ].join('\n');
        spHtml = spHtml.replace(startBtnAnchor, `${timeoutBlock}${startBtnAnchor}`);
      }
      if (!spHtml.includes('xpider-bingmaps-move-timeout-ui.js')) {
        const spScriptAnchor = '<script src="sidepanel.js"></script>';
        if (!spHtml.includes(spScriptAnchor)) {
          throw new Error('BING_SIDEPANEL_JS_ANCHOR_MISSING');
        }
        spHtml = spHtml.replace(
          spScriptAnchor,
          `<script src="modules/xpider-bingmaps-move-timeout-ui.js"></script>\n  ${spScriptAnchor}`
        );
      }
      fs.writeFileSync(spHtmlPath, spHtml, 'utf8');

      // 6b. Patch staged sidepanel.js to pass moveTimeoutMs in startCruiser & show active seconds in MAP_MOVE_TIMEOUT banner
      let spJs = fs.readFileSync(spJsPath, 'utf8');
      if (spJs.charCodeAt(0) === 0xFEFF) spJs = spJs.slice(1);
      if (!spJs.includes('getXpiderBingMapMoveTimeoutMs')) {
        const startPayloadRe = /emptySkipThreshold:\s*emptySkipThreshold,\s*\r?\n(\s*)runId:\s*runId/;
        if (!startPayloadRe.test(spJs)) {
          throw new Error('BING_SIDEPANEL_START_PAYLOAD_ANCHOR_MISSING');
        }
        spJs = spJs.replace(
          startPayloadRe,
          'emptySkipThreshold: emptySkipThreshold,\n$1moveTimeoutMs: (typeof globalThis.getXpiderBingMapMoveTimeoutMs === \'function\' ? globalThis.getXpiderBingMapMoveTimeoutMs() : 15000),\n$1runId: runId'
        );

        const hwConfigRe = /config:\s*\{\s*stepSize,\s*range,\s*speedMult\s*\}/;
        if (hwConfigRe.test(spJs)) {
          spJs = spJs.replace(
            hwConfigRe,
            'config: { stepSize, range, speedMult, moveTimeoutMs: (typeof globalThis.getXpiderBingMapMoveTimeoutMs === \'function\' ? globalThis.getXpiderBingMapMoveTimeoutMs() : 15000) }'
          );
        }

        const formatFnAnchor = 'function formatCruiserStopReason(rawCode) {';
        const timeoutCaseAnchor = "return { code, severity: 'error', text: '⚠️ MAP_MOVE_TIMEOUT — Map center did not move within timeout; stopped fail-closed' };";
        const persistFnAnchor = 'function persistCruiserStopReason(rawCode) {';
        const persistCallAnchor = 'const info = Object.assign(formatCruiserStopReason(rawCode), { updatedAt: new Date().toISOString() });';
        const monitorPersistAnchor = 'persistCruiserStopReason(stopCode);';

        if (!spJs.includes(formatFnAnchor) || !spJs.includes(timeoutCaseAnchor) || !spJs.includes(persistFnAnchor) || !spJs.includes(persistCallAnchor) || !spJs.includes(monitorPersistAnchor)) {
          throw new Error('BING_SIDEPANEL_STOP_REASON_ANCHOR_MISSING');
        }
        spJs = spJs.replace(formatFnAnchor, 'function formatCruiserStopReason(rawCode, meta) {');
        spJs = spJs.replace(
          timeoutCaseAnchor,
          "const _tMs = (meta && Number.isFinite(Number(meta.moveTimeoutMs)) && Number(meta.moveTimeoutMs) > 0) ? Number(meta.moveTimeoutMs) : ((typeof globalThis.getXpiderBingMapMoveTimeoutMs === 'function') ? globalThis.getXpiderBingMapMoveTimeoutMs() : null);\n        const _tSec = _tMs ? Math.round(_tMs / 1000) : null;\n        return { code, severity: 'error', text: _tSec ? `⚠️ MAP_MOVE_TIMEOUT (${_tSec}s) — Map center did not move within ${_tSec}s; stopped fail-closed (위 Map Move Timeout 값을 늘린 뒤 다시 시작하세요)` : '⚠️ MAP_MOVE_TIMEOUT — Map center did not move within timeout; stopped fail-closed' };"
        );
        spJs = spJs.replace(persistFnAnchor, 'function persistCruiserStopReason(rawCode, meta) {');
        spJs = spJs.replace(persistCallAnchor, 'const info = Object.assign(formatCruiserStopReason(rawCode, meta), { updatedAt: new Date().toISOString() });');
        spJs = spJs.replace(monitorPersistAnchor, 'persistCruiserStopReason(stopCode, { moveTimeoutMs: data.moveTimeoutMs });');

        new vm.Script(spJs, { filename: 'bingmaps/sidepanel.js' });
        fs.writeFileSync(spJsPath, spJs, 'utf8');
      }

      // 6c. Patch staged content.js to accept manual moveTimeoutMs (start + live update), clamp [3s, 300s],
      //     and run 1 gentle mid-wait retry drag when timeout >= 10s while preserving strict fail-closed semantics.
      let contentJs = fs.readFileSync(contentJsPath, 'utf8');
      if (contentJs.charCodeAt(0) === 0xFEFF) contentJs = contentJs.slice(1);
      if (!contentJs.includes('setMoveTimeoutMs(')) {
        const msgStartAnchor = "else if (req.action === 'startCruiser') cruiser.start(req.range, req.stepSize || 9.0, req.speedMult || 1.0, req.emptySkipThreshold, req.runId);";
        const msgMatches = contentJs.split(msgStartAnchor).length - 1;
        if (msgMatches < 2) {
          throw new Error(`BING_CONTENT_START_MSG_ANCHOR_MISMATCH: expected >=2, found ${msgMatches}`);
        }
        contentJs = contentJs.split(msgStartAnchor).join(
          "else if (req.action === 'startCruiser') cruiser.start(req.range, req.stepSize || 9.0, req.speedMult || 1.0, req.emptySkipThreshold, req.runId, req.moveTimeoutMs);\n  else if (req.action === 'setCruiserMoveTimeout' && cruiser && typeof cruiser.setMoveTimeoutMs === 'function') cruiser.setMoveTimeoutMs(req.moveTimeoutMs);"
        );

        const startSigAnchor = 'async start(range, stepSize, speedMult, emptySkipThreshold, externalRunId) {';
        if (!contentJs.includes(startSigAnchor)) {
          throw new Error('BING_CONTENT_START_SIG_ANCHOR_MISSING');
        }
        contentJs = contentJs.replace(
          startSigAnchor,
          [
            'setMoveTimeoutMs(rawMs) {',
            '        const n = Number(rawMs);',
            '        if (!Number.isFinite(n) || n <= 0) return this.moveAckTimeoutMs || 7000;',
            '        const clamped = Math.max(3000, Math.min(300000, Math.round(n)));',
            '        this.moveAckTimeoutMs = clamped;',
            '        this._manualMoveTimeoutMs = clamped;',
            '        console.log(`[BINGCRUISER] ⏱️ Manual Map Move Timeout configured: ${Math.round(clamped / 1000)}s (${clamped}ms)`);',
            '        return clamped;',
            '    }',
            '',
            '    async start(range, stepSize, speedMult, emptySkipThreshold, externalRunId, moveTimeoutMs) {'
          ].join('\n')
        );

        const baseDelayAnchor = 'this.baseDelay = 2000 / this.speedMult;';
        if (!contentJs.includes(baseDelayAnchor)) {
          throw new Error('BING_CONTENT_BASE_DELAY_ANCHOR_MISSING');
        }
        contentJs = contentJs.replace(
          baseDelayAnchor,
          [
            baseDelayAnchor,
            '        if (moveTimeoutMs !== undefined && moveTimeoutMs !== null && Number.isFinite(Number(moveTimeoutMs)) && Number(moveTimeoutMs) > 0) {',
            '            this.setMoveTimeoutMs(Number(moveTimeoutMs));',
            '        } else if (!(Number.isFinite(this.moveAckTimeoutMs) && this.moveAckTimeoutMs > 0)) {',
            '            try {',
            '                if (typeof chrome !== \'undefined\' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === \'function\') {',
            '                    chrome.storage.local.get([\'xpider_bing_map_move_timeout_sec\'], (res) => {',
            '                        if (chrome.runtime && chrome.runtime.lastError) return;',
            '                        const sec = res && Number(res.xpider_bing_map_move_timeout_sec);',
            '                        if (Number.isFinite(sec) && sec > 0 && !(Number.isFinite(this.moveAckTimeoutMs) && this.moveAckTimeoutMs > 0)) {',
            '                            this.setMoveTimeoutMs(sec * 1000);',
            '                        }',
            '                    });',
            '                }',
            '            } catch (_) {}',
            '        }'
          ].join('\n')
        );

        const stopDataAnchor = "data: { finished: true, cancelled: reason === 'STOPPED_BY_USER', stalled: reason === 'STALLED_NO_PROGRESS', status: reason }";
        if (!contentJs.includes(stopDataAnchor)) {
          throw new Error('BING_CONTENT_STOP_DATA_ANCHOR_MISSING');
        }
        contentJs = contentJs.replace(
          stopDataAnchor,
          "data: { finished: true, cancelled: reason === 'STOPPED_BY_USER', stalled: reason === 'STALLED_NO_PROGRESS', status: reason, moveTimeoutMs: this.moveAckTimeoutMs || 7000 }"
        );

        const confirmMoveRe = /async _confirmMapMoved\(beforeSig, timeoutMs = 7000\) \{[\s\S]*?error: \(!beforeSig && !this\.centerSeenEver\) \? 'MAP_MOVE_UNSUPPORTED' : 'MAP_MOVE_TIMEOUT'\r?\n\s*\};\r?\n\s*\}/;
        if (!confirmMoveRe.test(contentJs)) {
          throw new Error('BING_CONTENT_CONFIRM_MOVE_ANCHOR_MISSING');
        }
        contentJs = contentJs.replace(
          confirmMoveRe,
          [
            'async _confirmMapMoved(beforeSig, timeoutMs = 7000, retryMove = null) {',
            '        const getEffectiveTimeoutMs = () => (Number.isFinite(this.moveAckTimeoutMs) && this.moveAckTimeoutMs > 0) ? this.moveAckTimeoutMs : timeoutMs;',
            '        const t0 = Date.now();',
            '        let midRetryDone = false;',
            '        while (this.active && Date.now() - t0 < getEffectiveTimeoutMs()) {',
            '            const curLimit = getEffectiveTimeoutMs();',
            '            const now = this._mapCenterSig();',
            '            if (now) this.centerSeenEver = true;',
            '            if (now && ((beforeSig && now !== beforeSig) || (!beforeSig && this.centerSeenEver))) {',
            '                return { confirmed: true, elapsedMs: Date.now() - t0, timeoutMs: curLimit };',
            '            }',
            '            if (!midRetryDone && retryMove && curLimit >= 10000 && (Date.now() - t0) >= Math.floor(curLimit * 0.45)) {',
            '                midRetryDone = true;',
            '                try {',
            '                    console.log(`[BINGCRUISER] ⏱️ Map center not moved yet (${Math.round((Date.now() - t0) / 1000)}s/${Math.round(curLimit / 1000)}s) — retrying canvas drag once...`);',
            '                    await this._performInPageCanvasDrag(!!retryMove.isSouth, retryMove.dirX);',
            '                } catch (_) {}',
            '            }',
            '            await this.sleep(400);',
            '        }',
            '        const finalLimit = getEffectiveTimeoutMs();',
            '        if (!this.active) return { confirmed: false, aborted: true, elapsedMs: Date.now() - t0, timeoutMs: finalLimit };',
            '        return {',
            '            confirmed: false,',
            '            elapsedMs: Date.now() - t0,',
            '            timeoutMs: finalLimit,',
            '            error: (!beforeSig && !this.centerSeenEver) ? \'MAP_MOVE_UNSUPPORTED\' : \'MAP_MOVE_TIMEOUT\'',
            '        };',
            '    }'
          ].join('\n')
        );

        const moveCallAnchor = 'const ack = await this._confirmMapMoved(moveBeforeSig, 7000);';
        const southCallAnchor = 'const southAck = await this._confirmMapMoved(southBefore, 8000);';
        if (!contentJs.includes(moveCallAnchor) || !contentJs.includes(southCallAnchor)) {
          throw new Error('BING_CONTENT_CONFIRM_CALLSITE_ANCHOR_MISSING');
        }
        contentJs = contentJs.replace(moveCallAnchor, 'const ack = await this._confirmMapMoved(moveBeforeSig, 7000, { isSouth, dirX: this.dirX });');
        contentJs = contentJs.replace(southCallAnchor, 'const southAck = await this._confirmMapMoved(southBefore, 8000, { isSouth: true, dirX: this.dirX });');

        new vm.Script(contentJs, { filename: 'bingmaps/content.js' });
        fs.writeFileSync(contentJsPath, contentJs, 'utf8');
      }

      bingMoveTimeoutInstalled = true;
    }
  }

  return {
    ok: true,
    role,
    name: manifest.name,
    version: manifest.version,
    extensionId: actualId,
    peerCount: mergedIds.length,
    targetExtDir,
    serviceWorker: swRel,
    panelHtml: panelHtmlRel,
    versionBarInjected,
    versionBarScriptSrc,
    iconsInstalled,
    cruiserTabGuardInstalled,
    bingMoveTimeoutInstalled
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return (idx >= 0 && idx + 1 < args.length) ? args[idx + 1] : '';
  };
  const role = getArg('--role');
  const src = getArg('--source');
  const dst = getArg('--target');
  const suiteVersion = getArg('--suite-version') || 'v7.1.0-rc51';
  const rcLabel = getArg('--rc-label') || 'RC51';
  const commitShort = getArg('--commit-short') || '';
  const enforceMinVersion = args.includes('--enforce-min-version');
  try {
    const res = patchStagedSiblingExtension({
      role,
      sourceExtDir: src,
      targetExtDir: dst,
      suiteVersion,
      rcLabel,
      commitShort,
      enforceMinVersion
    });
    console.log(`SIBLING_PATCHED role=${res.role} id=${res.extensionId} ver=${res.version} peers=${res.peerCount} versionBar=${res.versionBarInjected}(${res.versionBarScriptSrc}) bingMoveTimeout=${res.bingMoveTimeoutInstalled}`);
    process.exit(0);
  } catch (err) {
    console.error(`[SIBLING_PATCH_ERROR] ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  SUITE_IDS,
  ALL_SUITE_ID_LIST,
  MIN_SIBLING_VERSIONS,
  BIZFINDER_PINNED_PUBLIC_KEY,
  compareDottedVersion,
  computeExtensionIdFromKey,
  patchStagedSiblingExtension
};
