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
  bingStabilitySourcePath = path.join(__dirname, 'xpider-bingmaps-cruiser-stability.js'),
  bingSessionExportSourcePath = path.join(__dirname, 'xpider-bingmaps-session-export.js'),
  gmapsCruiserEngineSourcePath = path.join(__dirname, 'xpider-gmaps-cruiser-engine.js'),
  gmapsSessionExportSourcePath = path.join(__dirname, 'xpider-gmaps-session-export.js'),
  gmapsNetTapSourcePath = path.join(__dirname, 'xpider-gmaps-network-tap.js'),
  obstacleEscapeSourcePath = path.join(__dirname, 'xpider-cruiser-obstacle-escape.js'),
  geoNavSourcePath = path.join(__dirname, 'xpider-cruiser-geo-nav.js'),
  suiteVersion = 'v7.1.0-rc62',
  rcLabel = 'RC62',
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
    // [RC54] Also mirror icon128.png into root icon.png when present (used by GMaps/BingMaps favicon & popup logo)
    const rootIconPng = path.join(targetExtDir, 'icon.png');
    if (fs.existsSync(rootIconPng)) {
      fs.copyFileSync(path.join(roleIconSrcDir, 'icon128.png'), rootIconPng);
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
    suiteVersion: String(suiteVersion || 'v7.1.0-rc62'),
    rcLabel: String(rcLabel || 'RC62'),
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

  // 6. [RC51 + RC52 + RC62 + RC63] For BingMaps, install manual MAP_MOVE_TIMEOUT UI, long-cruise stability/self-heal, precision geo-nav, bidirectional Scale/Zoom Lock & session export naming (non-destructive)
  let bingMoveTimeoutInstalled = false;
  let bingStabilityInstalled = false;
  let bingSessionExportInstalled = false;
  let obstacleEscapeInstalled = false;
  let geoNavInstalled = false;
  let zoomLockInstalled = false;
  if (role === 'bingmaps') {
    const spHtmlPath = path.join(targetExtDir, 'sidepanel.html');
    const spJsPath = path.join(targetExtDir, 'sidepanel.js');
    const contentJsPath = path.join(targetExtDir, 'content.js');
    const hasFullBingMapsSources = fs.existsSync(spHtmlPath) && fs.existsSync(spJsPath) && fs.existsSync(contentJsPath);
    if (hasFullBingMapsSources) {
      if (!fs.existsSync(geoNavSourcePath)) {
        throw new Error(`GEO_NAV_SOURCE_NOT_FOUND: ${geoNavSourcePath}`);
      }
      const geoNavCode = fs.readFileSync(geoNavSourcePath, 'utf8');
      new vm.Script(geoNavCode, { filename: 'xpider-cruiser-geo-nav.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-cruiser-geo-nav.js'), geoNavCode, 'utf8');

      if (!fs.existsSync(obstacleEscapeSourcePath)) {
        throw new Error(`OBSTACLE_ESCAPE_SOURCE_NOT_FOUND: ${obstacleEscapeSourcePath}`);
      }
      const obsEscCode = fs.readFileSync(obstacleEscapeSourcePath, 'utf8');
      new vm.Script(obsEscCode, { filename: 'xpider-cruiser-obstacle-escape.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-cruiser-obstacle-escape.js'), obsEscCode, 'utf8');

      if (!fs.existsSync(bingMoveTimeoutUiSourcePath)) {
        throw new Error(`BING_MOVE_TIMEOUT_UI_SOURCE_NOT_FOUND: ${bingMoveTimeoutUiSourcePath}`);
      }
      const uiCode = fs.readFileSync(bingMoveTimeoutUiSourcePath, 'utf8');
      new vm.Script(uiCode, { filename: 'xpider-bingmaps-move-timeout-ui.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-bingmaps-move-timeout-ui.js'), uiCode, 'utf8');

      if (!fs.existsSync(bingStabilitySourcePath)) {
        throw new Error(`BING_STABILITY_SOURCE_NOT_FOUND: ${bingStabilitySourcePath}`);
      }
      const stabCode = fs.readFileSync(bingStabilitySourcePath, 'utf8');
      new vm.Script(stabCode, { filename: 'xpider-bingmaps-cruiser-stability.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-bingmaps-cruiser-stability.js'), stabCode, 'utf8');

      if (!fs.existsSync(bingSessionExportSourcePath)) {
        throw new Error(`BING_SESSION_EXPORT_SOURCE_NOT_FOUND: ${bingSessionExportSourcePath}`);
      }
      const expCode = fs.readFileSync(bingSessionExportSourcePath, 'utf8');
      new vm.Script(expCode, { filename: 'xpider-bingmaps-session-export.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-bingmaps-session-export.js'), expCode, 'utf8');

      // 6.0 Inject modules/xpider-cruiser-geo-nav.js + modules/xpider-cruiser-obstacle-escape.js + modules/xpider-bingmaps-cruiser-stability.js into manifest.json content_scripts before content.js
      if (Array.isArray(manifest.content_scripts) && manifest.content_scripts.length > 0) {
        let csChanged = false;
        for (const cs of manifest.content_scripts) {
          if (cs && Array.isArray(cs.js) && cs.js.includes('content.js')) {
            if (!cs.js.includes('modules/xpider-cruiser-geo-nav.js')) {
              const idxGeo = cs.js.indexOf('content.js');
              cs.js.splice(idxGeo, 0, 'modules/xpider-cruiser-geo-nav.js');
              csChanged = true;
            }
            if (!cs.js.includes('modules/xpider-cruiser-obstacle-escape.js')) {
              const idxObs = cs.js.indexOf('content.js');
              cs.js.splice(idxObs, 0, 'modules/xpider-cruiser-obstacle-escape.js');
              csChanged = true;
            }
            if (!cs.js.includes('modules/xpider-bingmaps-cruiser-stability.js')) {
              const idx = cs.js.indexOf('content.js');
              cs.js.splice(idx, 0, 'modules/xpider-bingmaps-cruiser-stability.js');
              csChanged = true;
            }
          }
        }
        if (csChanged) {
          fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
        }
      }

      // 6a. Patch staged sidepanel.html with Manual Map Move Timeout + RC59 Obstacle Escape hint + Session Export Filename UI
      let spHtml = fs.readFileSync(spHtmlPath, 'utf8');
      if (spHtml.charCodeAt(0) === 0xFEFF) spHtml = spHtml.slice(1);
      // Strip legacy inline oninput on cruiserSkipK (our CSP-safe module wires it)
      spHtml = spHtml.replace(/\s+oninput="document\.getElementById\('cruiserSkipKVal'\)\.textContent=this\.value"/g, '');
      if (!spHtml.includes('xpiderBingObstacleHint') && spHtml.includes('id="cruiserSkipK"')) {
        spHtml = spHtml.replace(
          /(<input[^>]*id="cruiserSkipK"[^>]*>)/,
          '$1\n          <div id="xpiderBingObstacleHint" style="font-size: 9.5px; color: #94a3b8; margin-top: 4px; line-height: 1.35;">빈 구역 K회 연속 감지 → 동일방향 K회 이동 → 리드 미감지 시 남쪽+방향반전 K회 이동 후 재탐색 (3사이클 실패 시 \'장애물 발견\' 팝업·일시정지)</div>'
        );
      }
      if (!spHtml.includes('xpiderZoomLockControl')) {
        const zStartAnchor = spHtml.includes('id="xpiderMoveTimeoutControl"') ? '<!-- [RC51]' : '<button id="startCruiserBtn"';
        const zoomLockBlock = [
          '<!-- [RC63] Map Scale / Zoom Lock Control (5000피트, 1마일, 2마일 ~ 20마일) -->',
          '        <div class="range-control" id="xpiderZoomLockControl" style="margin-top: 5px; margin-bottom: 18px;">',
          '          <div class="range-header" style="align-items: center; gap: 6px;">',
          '            <label for="cruiserZoomLockToggle" style="display: inline-flex; align-items: center; gap: 5px; cursor: pointer; margin: 0;">',
          '              <input type="checkbox" id="cruiserZoomLockToggle" checked style="cursor: pointer; accent-color: #38bdf8;">',
          '              <span>🔒 드래그 줌 유지 (Scale Lock)</span>',
          '            </label>',
          '            <span id="cruiserZoomLockVal" class="range-badge">1마일</span>',
          '          </div>',
          '          <input type="range" id="cruiserZoomLockScale" min="0" max="20" step="1" value="1" class="modern-slider">',
          '          <div style="display: flex; justify-content: space-between; font-size: 9px; color: #64748b; margin-top: 2px;">',
          '            <span>5000피트</span>',
          '            <span>1마일</span>',
          '            <span>5마일</span>',
          '            <span>10마일</span>',
          '            <span>20마일</span>',
          '          </div>',
          '          <div style="font-size: 9.5px; color: #94a3b8; margin-top: 3px; line-height: 1.35;">',
          '            맵 드래그·재검색 시 자동 확대/축소(200피트↔5마일)를 방지하고 설정한 축척(5000피트·1~20마일)을 항상 유지합니다.',
          '          </div>',
          '        </div>',
          '',
          '        '
        ].join('\n');
        if (spHtml.includes(zStartAnchor)) {
          spHtml = spHtml.replace(zStartAnchor, `${zoomLockBlock}${zStartAnchor}`);
        }
      }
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
      if (!spHtml.includes('xpiderExportFilenameRow') && spHtml.includes('<div class="export-btns">')) {
        const exportRowBlock = [
          '<!-- [RC52] Session-Aware Default Export Filename (e.g. bingmap-restaurant-new york-121226) -->',
          '      <div id="xpiderExportFilenameRow" style="display:flex;align-items:center;gap:5px;margin-bottom:8px;">',
          '        <input type="text" id="xpiderExportFilenameInput" placeholder="bingmap-restaurant-new york-121226" aria-label="Default export filename" style="flex:1;min-width:0;padding:5px 8px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:rgba(15,23,42,0.85);color:#e2e8f0;font-size:11px;font-family:ui-monospace,Consolas,monospace;">',
          '        <button type="button" id="xpiderExportFilenameAutoBtn" title="세션 정보(검색어·지역·날짜)로 파일명 자동 갱신" style="padding:5px 8px;border-radius:6px;border:1px solid rgba(56,189,248,0.45);background:rgba(14,165,233,0.18);color:#bae6fd;font-size:10.5px;font-weight:700;cursor:pointer;white-space:nowrap;">↻ 자동</button>',
          '      </div>',
          '      '
        ].join('\n');
        spHtml = spHtml.replace('<div class="export-btns">', `${exportRowBlock}<div class="export-btns">`);
      }
      if (!spHtml.includes('xpider-bingmaps-move-timeout-ui.js')) {
        const spScriptAnchor = '<script src="sidepanel.js"></script>';
        if (!spHtml.includes(spScriptAnchor)) {
          throw new Error('BING_SIDEPANEL_JS_ANCHOR_MISSING');
        }
        spHtml = spHtml.replace(
          spScriptAnchor,
          `<script src="modules/xpider-bingmaps-move-timeout-ui.js"></script>\n  <script src="modules/xpider-bingmaps-session-export.js"></script>\n  ${spScriptAnchor}`
        );
      } else if (!spHtml.includes('xpider-bingmaps-session-export.js')) {
        const spScriptAnchor = '<script src="sidepanel.js"></script>';
        if (spHtml.includes(spScriptAnchor)) {
          spHtml = spHtml.replace(
            spScriptAnchor,
            `<script src="modules/xpider-bingmaps-session-export.js"></script>\n  ${spScriptAnchor}`
          );
        }
      }
      fs.writeFileSync(spHtmlPath, spHtml, 'utf8');

      // 6b. Patch staged sidepanel.js (moveTimeoutMs + LIST_PANEL_STALLED_LOADING banner + session-aware export filenames)
      let spJs = fs.readFileSync(spJsPath, 'utf8');
      if (spJs.charCodeAt(0) === 0xFEFF) spJs = spJs.slice(1);
      let spJsModified = false;
      if (!spJs.includes('getXpiderBingMapMoveTimeoutMs')) {
        const startPayloadRe = /emptySkipThreshold:\s*emptySkipThreshold,\s*\r?\n(\s*)runId:\s*runId/;
        if (!startPayloadRe.test(spJs)) {
          throw new Error('BING_SIDEPANEL_START_PAYLOAD_ANCHOR_MISSING');
        }
        spJs = spJs.replace(
          startPayloadRe,
          'emptySkipThreshold: emptySkipThreshold,\n$1moveTimeoutMs: (typeof globalThis.getXpiderBingMapMoveTimeoutMs === \'function\' ? globalThis.getXpiderBingMapMoveTimeoutMs() : 15000),\n$1zoomLockEnabled: (function(){ const el = (typeof document !== \'undefined\' && document.getElementById) ? document.getElementById(\'cruiserZoomLockToggle\') : null; return el ? Boolean(el.checked) : true; })(),\n$1zoomLockScaleIndex: (function(){ const el = (typeof document !== \'undefined\' && document.getElementById) ? document.getElementById(\'cruiserZoomLockScale\') : null; const n = el ? parseInt(el.value, 10) : 1; return Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : 1; })(),\n$1runId: runId'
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
          "const _tMs = (meta && Number.isFinite(Number(meta.moveTimeoutMs)) && Number(meta.moveTimeoutMs) > 0) ? Number(meta.moveTimeoutMs) : ((typeof globalThis.getXpiderBingMapMoveTimeoutMs === 'function') ? globalThis.getXpiderBingMapMoveTimeoutMs() : null);\n        const _tSec = _tMs ? Math.round(_tMs / 1000) : null;\n        return { code, severity: 'error', text: _tSec ? `⚠️ MAP_MOVE_TIMEOUT (${_tSec}s) — Map center did not move within ${_tSec}s; stopped fail-closed (위 Map Move Timeout 값을 늘린 뒤 다시 시작하세요)` : '⚠️ MAP_MOVE_TIMEOUT — Map center did not move within timeout; stopped fail-closed' };\n      case 'LIST_PANEL_STALLED_LOADING':\n        return { code, severity: 'error', text: '⚠️ LIST_PANEL_STALLED_LOADING — Bing Maps 목록 로딩이 반복 멈춤(자동 복구 한도 도달); 잠시 후 재시도하거나 프록시/IP를 전환하세요' };"
        );
        spJs = spJs.replace(persistFnAnchor, 'function persistCruiserStopReason(rawCode, meta) {');
        spJs = spJs.replace(persistCallAnchor, 'const info = Object.assign(formatCruiserStopReason(rawCode, meta), { updatedAt: new Date().toISOString() });');
        spJs = spJs.replace(monitorPersistAnchor, 'persistCruiserStopReason(stopCode, { moveTimeoutMs: data.moveTimeoutMs });');
        spJsModified = true;
      }

      // RC52: Wire session-aware default export filenames (`bingmap-restaurant-new york-121226.csv/.txt/-sheet.csv`)
      if (!spJs.includes('buildXpiderBingExportFilenameAsync')) {
        const csvFnAnchor = 'function downloadCsv(data) {';
        const csvSaveAnchor = "saveViaIPC(content, `bing_leads_${new Date().toISOString().split('T')[0]}.csv`, 'text/csv');";
        const txtFnAnchor = 'function downloadTxt(data) {';
        const txtSaveAnchor = "saveViaIPC(content, `bing_leads_${new Date().toISOString().split('T')[0]}.txt`, 'text/plain');";
        const sheetFnAnchor = 'function downloadSheet(data) {';
        const sheetSaveAnchor = "saveViaIPC(content, `bing_leads_sheet_${new Date().toISOString().split('T')[0]}.csv`, 'text/csv;charset=utf-8;');";

        if (spJs.includes(csvSaveAnchor) && spJs.includes(txtSaveAnchor) && spJs.includes(sheetSaveAnchor)) {
          spJs = spJs.replace(csvFnAnchor, 'async function downloadCsv(data) {');
          spJs = spJs.replace(
            csvSaveAnchor,
            "const _csvName = (typeof globalThis.buildXpiderBingExportFilenameAsync === 'function') ? await globalThis.buildXpiderBingExportFilenameAsync('csv', rowsData) : `bing_leads_${new Date().toISOString().split('T')[0]}.csv`;\n    saveViaIPC(content, _csvName, 'text/csv');"
          );
          spJs = spJs.replace(txtFnAnchor, 'async function downloadTxt(data) {');
          spJs = spJs.replace(
            txtSaveAnchor,
            "const _txtName = (typeof globalThis.buildXpiderBingExportFilenameAsync === 'function') ? await globalThis.buildXpiderBingExportFilenameAsync('txt', rowsData) : `bing_leads_${new Date().toISOString().split('T')[0]}.txt`;\n    saveViaIPC(content, _txtName, 'text/plain');"
          );
          spJs = spJs.replace(sheetFnAnchor, 'async function downloadSheet(data) {');
          spJs = spJs.replace(
            sheetSaveAnchor,
            "const _sheetName = (typeof globalThis.buildXpiderBingExportFilenameAsync === 'function') ? await globalThis.buildXpiderBingExportFilenameAsync('sheet', rowsData) : `bing_leads_sheet_${new Date().toISOString().split('T')[0]}.csv`;\n    saveViaIPC(content, _sheetName, 'text/csv;charset=utf-8;');"
          );
          // Also clear stale auto-resume & session meta when user clears all data
          const clearDoneAnchor = "console.log('[CLEAR] ✅ All data cleared. Leads = 0.');";
          if (spJs.includes(clearDoneAnchor)) {
            spJs = spJs.replace(
              clearDoneAnchor,
              "try { chrome.storage.local.remove(['xpider_bing_session_meta_v1', 'xpider_bing_cruiser_autoresume_v1']); } catch (_) {}\n        if (typeof globalThis.refreshXpiderBingExportFilename === 'function') { try { globalThis.refreshXpiderBingExportFilename([]); } catch (_) {} }\n        " + clearDoneAnchor
            );
          }
          spJsModified = true;
          bingSessionExportInstalled = true;
        }
      } else {
        bingSessionExportInstalled = true;
      }

      // [RC62/RC63] Persist & live-sync BingMaps Range / Step Size / Speed / Skip K / Scale Zoom Lock sliders while running!
      if (!spJs.includes('RC62_BING_LIVE_SLIDERS_PATCHED')) {
        const bSliderAnchor = "  cruiserRange.addEventListener('input', (e) => {";
        if (spJs.includes(bSliderAnchor)) {
          spJs = spJs.replace(
            bSliderAnchor,
            [
              '  // [RC62/RC63] Persist & live-sync BingMaps cruiser sliders (Range / Step / Speed / Empty-Skip K / Scale Zoom Lock)',
              '  const _rc63FormatZoomScale = (idx, enabled) => {',
              '    if (!enabled) return \'OFF (자유 줌)\';',
              '    const n = Math.max(0, Math.min(20, Math.round(Number.isFinite(Number(idx)) ? Number(idx) : 1)));',
              '    return n === 0 ? \'5000피트\' : `${n}마일`;',
              '  };',
              '  const _rc63UpdateBingZoomUi = () => {',
              '    const zTog = document.getElementById(\'cruiserZoomLockToggle\');',
              '    const zSl = document.getElementById(\'cruiserZoomLockScale\');',
              '    const zBadge = document.getElementById(\'cruiserZoomLockVal\');',
              '    const enabled = zTog ? Boolean(zTog.checked) : true;',
              '    const idx = zSl ? Math.max(0, Math.min(20, parseInt(zSl.value, 10) || 0)) : 1;',
              '    if (zBadge) zBadge.textContent = _rc63FormatZoomScale(idx, enabled);',
              '    if (zSl) zSl.style.opacity = enabled ? \'1\' : \'0.45\';',
              '    return { enabled, idx };',
              '  };',
              '  const _rc62SyncBingSliders = (pushLive) => {',
              '    const rVal = cruiserRange ? Math.max(1, Math.min(500, parseInt(cruiserRange.value, 10) || 5)) : 5;',
              '    const sVal = cruiserStep ? Math.max(0.5, Math.min(30, parseFloat(cruiserStep.value) || 3.5)) : 3.5;',
              '    const spVal = cruiserSpeed ? Math.max(0.1, Math.min(3.0, parseFloat(cruiserSpeed.value) || 1.0)) : 1.0;',
              '    const kEl = document.getElementById(\'cruiserSkipK\');',
              '    const kVal = kEl ? Math.max(2, Math.min(5, parseInt(kEl.value, 10) || 3)) : 3;',
              '    const zState = _rc63UpdateBingZoomUi();',
              '    try { chrome.storage.local.set({ xpider_bing_cruiser_cfg_v1: { range: rVal, stepSize: sVal, speedMult: spVal, emptySkipThreshold: kVal, zoomLockEnabled: zState.enabled, zoomLockScaleIndex: zState.idx } }); } catch (_) {}',
              '    if (pushLive) {',
              '      try {',
              '        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {',
              '          if (tabs && tabs[0] && tabs[0].id) {',
              '            xpiderSendMessage(tabs[0].id, { action: \'updateCruiserConfig\', range: rVal, stepSize: sVal, speedMult: spVal, emptySkipThreshold: kVal, zoomLockEnabled: zState.enabled, zoomLockScaleIndex: zState.idx });',
              '          }',
              '        });',
              '      } catch (_) {}',
              '    }',
              '  };',
              '  try {',
              '    chrome.storage.local.get([\'xpider_bing_cruiser_cfg_v1\'], (res) => {',
              '      const cfg = res && res.xpider_bing_cruiser_cfg_v1;',
              '      if (!cfg) { _rc63UpdateBingZoomUi(); return; }',
              '      if (cruiserRange && Number.isFinite(Number(cfg.range))) { cruiserRange.value = String(cfg.range); cruiserRangeVal.innerText = `${cfg.range} Mi`; }',
              '      if (cruiserStep && Number.isFinite(Number(cfg.stepSize))) { cruiserStep.value = String(cfg.stepSize); cruiserStepVal.innerText = `${parseFloat(cfg.stepSize).toFixed(1)} Mi`; }',
              '      if (cruiserSpeed && Number.isFinite(Number(cfg.speedMult))) {',
              '        cruiserSpeed.value = String(cfg.speedMult);',
              '        const v = parseFloat(cfg.speedMult).toFixed(1);',
              '        cruiserSpeedVal.innerText = `${v}x (${v > 1.0 ? \'Fast\' : (v < 1.0 ? \'Slow\' : \'Normal\')})`;',
              '      }',
              '      const kEl = document.getElementById(\'cruiserSkipK\');',
              '      const kValEl = document.getElementById(\'cruiserSkipKVal\');',
              '      if (kEl && Number.isFinite(Number(cfg.emptySkipThreshold))) { kEl.value = String(cfg.emptySkipThreshold); if (kValEl) kValEl.textContent = String(cfg.emptySkipThreshold); }',
              '      const zTog = document.getElementById(\'cruiserZoomLockToggle\');',
              '      const zSl = document.getElementById(\'cruiserZoomLockScale\');',
              '      if (zTog && cfg.zoomLockEnabled !== undefined) zTog.checked = Boolean(cfg.zoomLockEnabled);',
              '      if (zSl && Number.isFinite(Number(cfg.zoomLockScaleIndex))) zSl.value = String(Math.max(0, Math.min(20, Math.round(Number(cfg.zoomLockScaleIndex)))));',
              '      _rc63UpdateBingZoomUi();',
              '    });',
              '  } catch (_) {}',
              '  if (cruiserRange) cruiserRange.addEventListener(\'input\', () => _rc62SyncBingSliders(true));',
              '  if (cruiserStep) cruiserStep.addEventListener(\'input\', () => _rc62SyncBingSliders(true));',
              '  if (cruiserSpeed) cruiserSpeed.addEventListener(\'input\', () => _rc62SyncBingSliders(true));',
              '  const _rc62BingSkipEl = document.getElementById(\'cruiserSkipK\');',
              '  if (_rc62BingSkipEl) _rc62BingSkipEl.addEventListener(\'input\', () => _rc62SyncBingSliders(true));',
              '  const _rc63BingZoomSl = document.getElementById(\'cruiserZoomLockScale\');',
              '  const _rc63BingZoomTog = document.getElementById(\'cruiserZoomLockToggle\');',
              '  if (_rc63BingZoomSl) _rc63BingZoomSl.addEventListener(\'input\', () => _rc62SyncBingSliders(true));',
              '  if (_rc63BingZoomTog) _rc63BingZoomTog.addEventListener(\'change\', () => _rc62SyncBingSliders(true));',
              '  // RC62_BING_LIVE_SLIDERS_PATCHED',
              '  // RC63_BING_ZOOM_LOCK_UI_PATCHED',
              bSliderAnchor
            ].join('\n')
          );
          spJsModified = true;
        }
      }

      if (spJsModified) {
        new vm.Script(spJs, { filename: 'bingmaps/sidepanel.js' });
        fs.writeFileSync(spJsPath, spJs, 'utf8');
      }

      // 6c. Patch staged content.js: RC51 manual moveTimeoutMs + RC52 stability/anti-stall/skeleton self-heal
      let contentJs = fs.readFileSync(contentJsPath, 'utf8');
      if (contentJs.charCodeAt(0) === 0xFEFF) contentJs = contentJs.slice(1);
      let contentJsModified = false;

      if (!contentJs.includes('setMoveTimeoutMs(')) {
        const msgStartAnchor = "else if (req.action === 'startCruiser') cruiser.start(req.range, req.stepSize || 9.0, req.speedMult || 1.0, req.emptySkipThreshold, req.runId);";
        const msgMatches = contentJs.split(msgStartAnchor).length - 1;
        if (msgMatches < 2) {
          throw new Error(`BING_CONTENT_START_MSG_ANCHOR_MISMATCH: expected >=2, found ${msgMatches}`);
        }
        contentJs = contentJs.split(msgStartAnchor).join(
          "else if (req.action === 'startCruiser') cruiser.start(req.range, req.stepSize || 9.0, req.speedMult || 1.0, req.emptySkipThreshold, req.runId, req.moveTimeoutMs, req.zoomLockEnabled, req.zoomLockScaleIndex);\n  else if (req.action === 'updateCruiserConfig' && typeof XpiderBingStability !== 'undefined') XpiderBingStability.applyBingLiveConfig(cruiser, req);\n  else if (req.action === 'resumeCruiser' && typeof XpiderBingStability !== 'undefined') XpiderBingStability.resumeBingCruiserFromObstacle(cruiser, scraper, sendMessageSafe);\n  else if (req.action === 'setCruiserMoveTimeout' && cruiser && typeof cruiser.setMoveTimeoutMs === 'function') cruiser.setMoveTimeoutMs(req.moveTimeoutMs);"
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
            '    async start(range, stepSize, speedMult, emptySkipThreshold, externalRunId, moveTimeoutMs, zoomLockEnabled, zoomLockScaleIndex) {'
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
            '        this.consecutiveWaitLoading = 0;',
            '        this.reloadRecoveryCount = 0;',
            '        this.lastReloadRecoveryAt = 0;',
            '        this.paused = false;',
            '        this.obstacleCtrl = null;',
            '        if (typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.clearBingObstaclePause === \'function\') {',
            '            try { XpiderBingStability.clearBingObstaclePause(this, sendMessageSafe); } catch (_) {}',
            '        }',
            '        if (typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.captureBingSessionMeta === \'function\') {',
            '            try { XpiderBingStability.captureBingSessionMeta(document, window); } catch (_) {}',
            '        }',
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
        contentJsModified = true;
      }

      // RC52: Long-cruise stability patches (anti-race, observer filter, single-flight scrape, bounded sector cap, skeleton self-heal + auto-resume)
      if (!contentJs.includes('RC52_STABILITY_PATCHED')) {
        // 1. Filter out HUD/banner self-mutations in watchListingContainer
        const obsAnchor = 'this.rootObserver = new MutationObserver((mutations) => {\r\n      if (!this.active) return;';
        const obsAnchorLf = 'this.rootObserver = new MutationObserver((mutations) => {\n      if (!this.active) return;';
        if (contentJs.includes(obsAnchor)) {
          contentJs = contentJs.replace(
            obsAnchor,
            'this.rootObserver = new MutationObserver((mutations) => {\r\n      if (!this.active) return;\r\n      if (typeof XpiderBingStability !== \'undefined\' && XpiderBingStability.isInternalXpiderMutation(mutations)) return;'
          );
          contentJsModified = true;
        } else if (contentJs.includes(obsAnchorLf)) {
          contentJs = contentJs.replace(
            obsAnchorLf,
            'this.rootObserver = new MutationObserver((mutations) => {\n      if (!this.active) return;\n      if (typeof XpiderBingStability !== \'undefined\' && XpiderBingStability.isInternalXpiderMutation(mutations)) return;'
          );
          contentJsModified = true;
        }

        // 2. Single-flight re-entrancy guard on BingMapsBulletproofScraper.scrapeVisibleCards
        const scrapeAnchor = '  async scrapeVisibleCards() {\r\n    if (!this.active) return;';
        const scrapeAnchorLf = '  async scrapeVisibleCards() {\n    if (!this.active) return;';
        if (contentJs.includes(scrapeAnchor)) {
          contentJs = contentJs.replace(
            scrapeAnchor,
            '  async scrapeVisibleCards() {\r\n    if (!this.active || this._scrapingCards) return;\r\n    this._scrapingCards = true;\r\n    try { return await this._scrapeVisibleCardsInner(); } finally { this._scrapingCards = false; }\r\n  }\r\n  async _scrapeVisibleCardsInner() {\r\n    if (!this.active) return;'
          );
          contentJsModified = true;
        } else if (contentJs.includes(scrapeAnchorLf)) {
          contentJs = contentJs.replace(
            scrapeAnchorLf,
            '  async scrapeVisibleCards() {\n    if (!this.active || this._scrapingCards) return;\n    this._scrapingCards = true;\n    try { return await this._scrapeVisibleCardsInner(); } finally { this._scrapingCards = false; }\n  }\n  async _scrapeVisibleCardsInner() {\n    if (!this.active) return;'
          );
          contentJsModified = true;
        }

        // 3. Bounded sector wall-clock cap inside waitUntilFinished (prevents multi-minute sector freezes)
        const waitLoopAnchor = '    for (let i = 0; i < MAX && this.active; i++) {';
        if (contentJs.includes(waitLoopAnchor)) {
          contentJs = contentJs.replace(
            waitLoopAnchor,
            '    const _sectorT0 = Date.now();\n    const _MAX_SECTOR_MS = 22000;\n    for (let i = 0; i < MAX && this.active; i++) {\n      if (Date.now() - _sectorT0 > _MAX_SECTOR_MS) {\n        console.log(\'[BING] Sector scrape cap reached (22s); advancing cleanly.\');\n        break;\n      }'
          );
          contentJsModified = true;
        }

        // 4. Prevent startAutoSearchLoop() from colliding with active MapCruiser.run()
        const autoSearchAnchor = '    const triggerSearch = async (reason) => {\r\n      if (!this.active || searchPending) return;';
        const autoSearchAnchorLf = '    const triggerSearch = async (reason) => {\n      if (!this.active || searchPending) return;';
        if (contentJs.includes(autoSearchAnchor)) {
          contentJs = contentJs.replace(
            autoSearchAnchor,
            '    const triggerSearch = async (reason) => {\r\n      if (!this.active || searchPending) return;\r\n      if (typeof XpiderBingStability !== \'undefined\' && XpiderBingStability.shouldDeferAutoSearchToCruiser(typeof cruiser !== \'undefined\' ? cruiser : null)) return;'
          );
          contentJsModified = true;
        } else if (contentJs.includes(autoSearchAnchorLf)) {
          contentJs = contentJs.replace(
            autoSearchAnchorLf,
            '    const triggerSearch = async (reason) => {\n      if (!this.active || searchPending) return;\n      if (typeof XpiderBingStability !== \'undefined\' && XpiderBingStability.shouldDeferAutoSearchToCruiser(typeof cruiser !== \'undefined\' ? cruiser : null)) return;'
          );
          contentJsModified = true;
        }

        // 5. Enhance clickSearchThisArea() via XpiderBingStability (dynamic button text + search submit fallback)
        const clickAreaAnchor = '  clickSearchThisArea() {\r\n    const SELS = [';
        const clickAreaAnchorLf = '  clickSearchThisArea() {\n    const SELS = [';
        const clickAreaPrefix = [
          '  clickSearchThisArea() {',
          '    if (typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.triggerBingAreaRefresh === \'function\') {',
          '      const _stRes = XpiderBingStability.triggerBingAreaRefresh(document, window, { allowSearchSubmit: true });',
          '      if (_stRes && _stRes.triggered) {',
          '        console.log(\'[BING] ✅ Area refresh via XpiderBingStability:\', _stRes.method);',
          '        return _stRes.method;',
          '      }',
          '    }',
          '    const SELS = ['
        ].join('\n');
        if (contentJs.includes(clickAreaAnchor)) {
          contentJs = contentJs.replace(clickAreaAnchor, clickAreaPrefix);
          contentJsModified = true;
        } else if (contentJs.includes(clickAreaAnchorLf)) {
          contentJs = contentJs.replace(clickAreaAnchorLf, clickAreaPrefix);
          contentJsModified = true;
        }

        // 6. Restore pending auto-resume checkpoint right before this.run() & clear checkpoint on user/normal stop
        const runCallAnchor = '        this.hud.update({ status: \'Engaging Precision Scan\', direction: \'Calibrating\' });\r\n        this.run();';
        const runCallAnchorLf = '        this.hud.update({ status: \'Engaging Precision Scan\', direction: \'Calibrating\' });\n        this.run();';
        const resumeInject = [
          '        if (this._pendingResumeState) {',
          '            const _rs = this._pendingResumeState;',
          '            this._pendingResumeState = null;',
          '            if (Number.isFinite(_rs.currentXSteps)) this.currentXSteps = _rs.currentXSteps;',
          '            if (Number.isFinite(_rs.currentYSteps)) this.currentYSteps = _rs.currentYSteps;',
          '            if (_rs.dirX === 1 || _rs.dirX === -1) this.dirX = _rs.dirX;',
          '            if (Number.isFinite(_rs.totalDistance)) this.totalDistance = _rs.totalDistance;',
          '            if (Number.isFinite(_rs.reloadRecoveryCount)) this.reloadRecoveryCount = _rs.reloadRecoveryCount;',
          '            if (Number.isFinite(_rs.lastReloadRecoveryAt)) this.lastReloadRecoveryAt = _rs.lastReloadRecoveryAt;',
          '            console.log(`[BINGCRUISER] ✅ Restored post-reload checkpoint: dist=${this.totalDistance}mi row=${this.currentYSteps} x=${this.currentXSteps} rec=${this.reloadRecoveryCount}`);',
          '        }',
          '        this.hud.update({ status: \'Engaging Precision Scan\', direction: \'Calibrating\' });',
          '        this.run();'
        ].join('\n');
        if (contentJs.includes(runCallAnchor)) {
          contentJs = contentJs.replace(runCallAnchor, resumeInject);
          contentJsModified = true;
        } else if (contentJs.includes(runCallAnchorLf)) {
          contentJs = contentJs.replace(runCallAnchorLf, resumeInject);
          contentJsModified = true;
        }

        const stopSigAnchor = "    stop(reason = 'STOPPED_BY_USER') {\r\n        const wasActive = this.active;";
        const stopSigAnchorLf = "    stop(reason = 'STOPPED_BY_USER') {\n        const wasActive = this.active;";
        const stopClearInject = "    stop(reason = 'STOPPED_BY_USER') {\n        if (typeof XpiderBingStability !== 'undefined' && typeof XpiderBingStability.clearBingObstaclePause === 'function') XpiderBingStability.clearBingObstaclePause(this, sendMessageSafe);\n        if (reason !== 'AUTO_RESUME_RELOAD' && typeof XpiderBingStability !== 'undefined') XpiderBingStability.clearAutoResumeCheckpoint();\n        const wasActive = this.active;";
        if (contentJs.includes(stopSigAnchor)) {
          contentJs = contentJs.replace(stopSigAnchor, stopClearInject);
          contentJsModified = true;
        } else if (contentJs.includes(stopSigAnchorLf)) {
          contentJs = contentJs.replace(stopSigAnchorLf, stopClearInject);
          contentJsModified = true;
        }

        // 7a. [RC59] Treat settled 0-card ocean/barren sectors WITHOUT gray skeleton as EMPTY_CONFIRMED and route
        //     ALL EMPTY_CONFIRMED decisions through the 10-move / 30-move / 3-cycle Obstacle Escape engine!
        const bingDecisionAnchor = "                const decision = this.scanline.evaluateStep(obs, Date.now());\r\n                this._diag(decision.action, decision.classification, { phase: 'INFO', reason: decision.reason });";
        const bingDecisionAnchorLf = "                const decision = this.scanline.evaluateStep(obs, Date.now());\n                this._diag(decision.action, decision.classification, { phase: 'INFO', reason: decision.reason });";
        const bingDecisionRc59 = [
          '                if (!obs.isLoading && obs.moveConfirmed && obs.listingCount === 0 && !obs.explicitNoResults && !obs.listingContainerPresent && !(typeof XpiderBingStability !== \'undefined\' && XpiderBingStability.detectSkeletonStall(document))) {',
          '                    obs.explicitNoResults = true;',
          '                }',
          '                const decision = this.scanline.evaluateStep(obs, Date.now());',
          '                this._diag(decision.action, decision.classification, { phase: \'INFO\', reason: decision.reason });',
          '                if (decision.classification === \'EMPTY_CONFIRMED\' && typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.handleBingEmptySector === \'function\') {',
          '                    const _rc59Act = await XpiderBingStability.handleBingEmptySector({ cruiser: this, scraper, sendMessageSafe });',
          '                    if (_rc59Act.action === \'BREAK_LOOP\') break;',
          '                    if (_rc59Act.action === \'CONTINUE_LOOP\') continue;',
          '                    if (_rc59Act.action === \'HARVEST_NOW\') { hasResults = true; }',
          '                }'
        ].join('\n');
        if (contentJs.includes(bingDecisionAnchor)) {
          contentJs = contentJs.replace(bingDecisionAnchor, bingDecisionRc59);
          contentJsModified = true;
        } else if (contentJs.includes(bingDecisionAnchorLf)) {
          contentJs = contentJs.replace(bingDecisionAnchorLf, bingDecisionRc59);
          contentJsModified = true;
        }
        // Guard the legacy ADVANCE_NEXT_SCANLINE / STOP_BOUND_REACHED blocks when RC59 already harvested leads
        const bingAdvanceAnchor = "                if (decision.action === 'ADVANCE_NEXT_SCANLINE') {";
        if (contentJs.includes(bingAdvanceAnchor)) {
          contentJs = contentJs.replace(bingAdvanceAnchor, "                if (!hasResults && decision.action === 'ADVANCE_NEXT_SCANLINE') {");
          contentJsModified = true;
        }
        const bingBoundAnchor = "                if (decision.action === 'STOP_BOUND_REACHED') {";
        if (contentJs.includes(bingBoundAnchor)) {
          contentJs = contentJs.replace(bingBoundAnchor, "                if (!hasResults && decision.action === 'STOP_BOUND_REACHED') {");
          contentJsModified = true;
        }

        // 7. Break infinite WAIT_LOADING zombie loop with staged refresh -> bounded SPA reload self-heal -> fail-closed halt
        const waitLoadingAnchor = "                // CONTINUE_ROW / WAIT_LOADING: keep scanning the current row\r\n                this.hud.update({ status: 'Empty (' + (decision.consecutiveEmptyConfirmed || 0) + '/' + (this.scanline.emptySkipThreshold) + '): Moving On' });\r\n                continue;";
        const waitLoadingAnchorLf = "                // CONTINUE_ROW / WAIT_LOADING: keep scanning the current row\n                this.hud.update({ status: 'Empty (' + (decision.consecutiveEmptyConfirmed || 0) + '/' + (this.scanline.emptySkipThreshold) + '): Moving On' });\n                continue;";
        const waitLoadingRecoveryBlock = [
          '                // [RC52/RC59] If RC59 obstacle escape just found leads (hasResults=true), fall straight through to harvest!',
          '                if (!hasResults && decision.action === \'WAIT_LOADING\' && typeof XpiderBingStability !== \'undefined\') {',
          '                    this.consecutiveWaitLoading = (this.consecutiveWaitLoading || 0) + 1;',
          '                    const _skel = XpiderBingStability.detectSkeletonStall(document);',
          '                    const _rec = XpiderBingStability.decideWaitLoadingRecovery({',
          '                        consecutiveWaitLoading: this.consecutiveWaitLoading,',
          '                        reloadRecoveryCount: this.reloadRecoveryCount || 0,',
          '                        lastReloadRecoveryAt: this.lastReloadRecoveryAt || 0,',
          '                        nowMs: Date.now()',
          '                    });',
          '                    this._diag(\'WAIT_LOADING_RECOVERY\', _rec.action, { phase: \'INFO\', reason: _rec.reason, consecutive: this.consecutiveWaitLoading, skeletonStuck: _skel });',
          '                    if (_rec.action === \'SOFT_REFRESH\' || _rec.action === \'AGGRESSIVE_REFRESH\') {',
          '                        this.hud.update({ status: \'🔄 Refreshing List (\' + this.consecutiveWaitLoading + \'/3)...\' });',
          '                        XpiderBingStability.triggerBingAreaRefresh(document, window, { aggressive: _rec.action === \'AGGRESSIVE_REFRESH\', allowSearchSubmit: true });',
          '                        await this.sleep(2500);',
          '                        if (!this.active) break;',
          '                        const _recHas = await this.checkResultsWithTimeout();',
          '                        if (_recHas) {',
          '                            this.consecutiveWaitLoading = 0;',
          '                            if (this.scanline) this.scanline.evaluateStep({ moveConfirmed: true, settled: true, listingCount: 1 }, Date.now());',
          '                            this.hud.update({ status: \'Scraping results...\' });',
          '                            await scraper.waitUntilFinished();',
          '                            this.totalDistance += this.stepSize;',
          '                            const _nl = scraper ? scraper.processedUrls.size - this.leadsAtStart : 0;',
          '                            this.hud.update({ distance: this.totalDistance, newLeads: _nl });',
          '                            sendMessageSafe({ action: \'cruiserUpdate\', data: { direction: moveName, distance: this.totalDistance, newLeads: _nl, status: \'Scanning...\' } });',
          '                            continue;',
          '                        }',
          '                        continue;',
          '                    }',
          '                    if (_rec.action === \'RELOAD_AND_RESUME\') {',
          '                        this.hud.update({ status: \'🔄 Self-Heal Reload (\' + _rec.nextReloadCount + \'/\' + XpiderBingStability.MAX_RELOAD_RECOVERIES + \')...\' });',
          '                        await XpiderBingStability.saveAutoResumeCheckpoint({',
          '                            autoResume: true,',
          '                            range: this.rangeMiles,',
          '                            stepSize: this.stepSize,',
          '                            speedMult: this.speedMult,',
          '                            emptySkipThreshold: this.scanline ? this.scanline.emptySkipThreshold : 3,',
          '                            moveTimeoutMs: this.moveAckTimeoutMs || 15000,',
          '                            zoomLockEnabled: this.zoomLockEnabled !== undefined ? Boolean(this.zoomLockEnabled) : true,',
          '                            zoomLockScaleIndex: Number.isFinite(Number(this.zoomLockScaleIndex)) ? Number(this.zoomLockScaleIndex) : 1,',
          '                            runId: this.runId,',
          '                            currentXSteps: this.currentXSteps,',
          '                            currentYSteps: this.currentYSteps,',
          '                            dirX: this.dirX,',
          '                            totalDistance: this.totalDistance,',
          '                            reloadRecoveryCount: _rec.nextReloadCount,',
          '                            lastReloadRecoveryAt: Date.now()',
          '                        });',
          '                        this.active = false;',
          '                        this._abortAllSleeps();',
          '                        try { window.location.reload(); } catch (_) {}',
          '                        break;',
          '                    }',
          '                    if (_rec.action === \'HALT_STALLED_LOADING\') {',
          '                        this.hud.update({ status: \'⚠️ LIST_PANEL_STALLED_LOADING\' });',
          '                        this.stop(\'LIST_PANEL_STALLED_LOADING\');',
          '                        break;',
          '                    }',
          '                }',
          '                // CONTINUE_ROW: keep scanning the current row (skip only when still empty)',
          '                if (!hasResults) {',
          '                    this.hud.update({ status: \'Empty (\' + (decision.consecutiveEmptyConfirmed || 0) + \'/\' + (this.scanline.emptySkipThreshold) + \'): Moving On\' });',
          '                    continue;',
          '                }'
        ].join('\n');
        if (contentJs.includes(waitLoadingAnchor)) {
          contentJs = contentJs.replace(waitLoadingAnchor, waitLoadingRecoveryBlock);
          contentJsModified = true;
        } else if (contentJs.includes(waitLoadingAnchorLf)) {
          contentJs = contentJs.replace(waitLoadingAnchorLf, waitLoadingRecoveryBlock);
          contentJsModified = true;
        }

        // 8. Reset consecutiveWaitLoading & RC59 obstacle cycle streak whenever results are found
        const oceanResetAnchor = '            this.oceanCount = 0;';
        if (contentJs.includes(oceanResetAnchor)) {
          contentJs = contentJs.replace(
            oceanResetAnchor,
            '            this.oceanCount = 0;\n            this.consecutiveWaitLoading = 0;\n            if (this.obstacleCtrl && typeof this.obstacleCtrl.onLeadsFound === \'function\') this.obstacleCtrl.onLeadsFound();\n            if (typeof XpiderBingStability !== \'undefined\') { try { XpiderBingStability.captureBingSessionMeta(document, window); } catch (_) {} }'
          );
          contentJsModified = true;
        }

        // 9. [RC62] Precision Geo-Navigation patches on BingMaps MapCruiser (Web Mercator step drag, real Haversine distance, real Range bounds, teleport guard, unclamped speed)
        if (!contentJs.includes('RC62_BING_GEONAV_PATCHED')) {
          // 9a. Init geo-nav origin, Scale Zoom Lock & speed timings on cruiser.start()
          const bingStartInitAnchor = "        this.hud.update({ status: 'Engaging Precision Scan', direction: 'Calibrating' });\n        this.run();";
          if (contentJs.includes(bingStartInitAnchor)) {
            contentJs = contentJs.replace(
              bingStartInitAnchor,
              "        if (typeof XpiderBingStability !== 'undefined' && typeof XpiderBingStability.initBingGeoNavState === 'function') XpiderBingStability.initBingGeoNavState(this, { zoomLockEnabled, zoomLockScaleIndex });\n        this._rc63InitialZoomLocked = false;\n        " + bingStartInitAnchor
            );
          }

          // 9b. Delegate _performInPageCanvasDrag to Web Mercator calibrated step drag (replaces hardcoded 40% canvas width!)
          const bingDragSigAnchor = '    async _performInPageCanvasDrag(isSouth, dirX) {\r\n        try {';
          const bingDragSigAnchorLf = '    async _performInPageCanvasDrag(isSouth, dirX) {\n        try {';
          const bingDragCalibrated = "    async _performInPageCanvasDrag(isSouth, dirX) {\n        if (typeof XpiderBingStability !== 'undefined' && typeof XpiderBingStability.performBingCalibratedDrag === 'function') {\n            return await XpiderBingStability.performBingCalibratedDrag(this, isSouth, dirX);\n        }\n        try {";
          if (contentJs.includes(bingDragSigAnchor)) contentJs = contentJs.replace(bingDragSigAnchor, bingDragCalibrated);
          else if (contentJs.includes(bingDragSigAnchorLf)) contentJs = contentJs.replace(bingDragSigAnchorLf, bingDragCalibrated);

          // 9c. Check real geographic Exploration Range bounds before each step in run()
          const bingRowAnchor = '            const rowWidth = (this.currentYSteps === 0) ? this.maxSteps : this.maxSteps * 2;';
          if (contentJs.includes(bingRowAnchor)) {
            contentJs = contentJs.replace(
              bingRowAnchor,
              [
                '            if (!this._rc63InitialZoomLocked && this.zoomLockEnabled && typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.enforceBingZoomLock === \'function\') {',
                '                this._rc63InitialZoomLocked = true;',
                '                await XpiderBingStability.enforceBingZoomLock(this, \'cruise_start\');',
                '                if (!this.active) break;',
                '                XpiderBingStability.initBingGeoNavState(this, { zoomLockEnabled: this.zoomLockEnabled, zoomLockScaleIndex: this.zoomLockScaleIndex });',
                '            }',
                '            const _rc62Bound = (typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.checkBingGeoBoundary === \'function\') ? XpiderBingStability.checkBingGeoBoundary(this) : { hitRowBoundary: false, hitSouthComplete: false, outOfHardFence: false };',
                '            if (_rc62Bound.outOfHardFence && typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.recoverBingFromTeleport === \'function\') {',
                '                await XpiderBingStability.recoverBingFromTeleport(this, this.lastValidCoords, _rc62Bound.curCoords, { reason: \'TELEPORT_OUTSIDE_RANGE_FENCE\', jumpMiles: 0, distFromOriginMiles: _rc62Bound.distFromOriginMiles || 0 });',
                '                continue;',
                '            }',
                '            if (_rc62Bound.hitSouthComplete) {',
                '                this.hud.update({ status: `Mission Complete (${this.rangeMiles} Mi) ✅` });',
                '                this.stop(\'RANGE_COMPLETE\');',
                '                break;',
                '            }',
                '            const rowWidth = _rc62Bound.hitRowBoundary ? this.currentXSteps : ((this.currentYSteps === 0) ? this.maxSteps : this.maxSteps * 2);'
              ].join('\n')
            );
          }

          // 9d. Capture pre-move geo coords & fix moveDelay (remove broken 2000ms floor clamp so 1.0x..3.0x actually speeds up!)
          const bingMoveBeforeAnchor = '            const moveBeforeSig = this._mapCenterSig();';
          if (contentJs.includes(bingMoveBeforeAnchor)) {
            contentJs = contentJs.replace(
              bingMoveBeforeAnchor,
              '            const moveBeforeSig = this._mapCenterSig();\n            const _geoBeforeMove = (typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.readBingGeoCoords === \'function\') ? XpiderBingStability.readBingGeoCoords(window) : null;'
            );
          }
          const bingMoveDelayAnchor = '            const moveDelay = Math.max(this.baseDelay, 2000);';
          if (contentJs.includes(bingMoveDelayAnchor)) {
            contentJs = contentJs.replace(
              bingMoveDelayAnchor,
              '            const moveDelay = (typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.getBingMoveWaitMs === \'function\') ? XpiderBingStability.getBingMoveWaitMs(this) : Math.max(this.baseDelay, 800);'
            );
          }

          // 9e. Record REAL Haversine distance immediately after confirmed move (instead of fake += stepSize only when hasResults!)
          const bingMoveAckLogAnchor = "                this._diag('MOVE_ACK', 'OK', { phase: 'END', elapsedMs: ack.elapsedMs, traceId: moveTraceId });";
          if (contentJs.includes(bingMoveAckLogAnchor)) {
            contentJs = contentJs.replace(
              bingMoveAckLogAnchor,
              [
                bingMoveAckLogAnchor,
                '                if (typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.recordBingActualMoveDistance === \'function\') {',
                '                    const _mvRec = XpiderBingStability.recordBingActualMoveDistance(this, _geoBeforeMove, false);',
                '                    if (_mvRec && _mvRec.teleported) {',
                '                        await XpiderBingStability.recoverBingFromTeleport(this, _geoBeforeMove, _mvRec.afterCoords, _mvRec.anomaly);',
                '                        continue;',
                '                    }',
                '                    this.hud.update({ distance: this.totalDistance });',
                '                }'
              ].join('\n')
            );
          }

          // 9f. Guard post-search camera against Bing Maps teleport / auto-zoom-out
          const bingPostSearchAnchor = '            this.hud.update({ status: \'Scanning sector...\' });';
          if (contentJs.includes(bingPostSearchAnchor)) {
            contentJs = contentJs.replace(
              bingPostSearchAnchor,
              [
                '            if (typeof XpiderBingStability !== \'undefined\' && typeof XpiderBingStability.guardBingPostSearchCamera === \'function\') {',
                '                const _postG = await XpiderBingStability.guardBingPostSearchCamera(this, this.lastValidCoords || _geoBeforeMove);',
                '                if (_postG && _postG.teleported) {',
                '                    await XpiderBingStability.handleBingEmptySector({ cruiser: this, scraper, sendMessageSafe });',
                '                    continue;',
                '                }',
                '            }',
                bingPostSearchAnchor
              ].join('\n')
            );
          }

          // 9g. Remove legacy fake `this.totalDistance += this.stepSize;` so COVERED reflects true Haversine miles!
          const bingFakeDistAnchor = '            this.totalDistance += this.stepSize;';
          if (contentJs.includes(bingFakeDistAnchor)) {
            contentJs = contentJs.replace(
              bingFakeDistAnchor,
              '            // [RC62] Real Haversine distance already accumulated on MOVE_ACK (zero fake += stepSize!)'
            );
          }
          contentJs += '\n// RC62_BING_GEONAV_PATCHED\n';
        }

        // 10. Auto-resume hook after bounded self-heal reload + marker
        contentJs += [
          '',
          '// RC52_STABILITY_PATCHED',
          '(function _xpiderRc52AutoResumeOnLoad() {',
          '  if (typeof XpiderBingStability === \'undefined\' || typeof cruiser === \'undefined\') return;',
          '  try {',
          '    XpiderBingStability.consumeAutoResumeCheckpoint().then((cp) => {',
          '      if (!cp || !cp.autoResume) return;',
          '      setTimeout(() => {',
          '        try {',
          '          if (typeof scraper !== \'undefined\' && scraper && !scraper.active) scraper.start();',
          '          cruiser._pendingResumeState = cp;',
          '          cruiser.start(cp.range || 5, cp.stepSize || 9.0, cp.speedMult || 1.0, cp.emptySkipThreshold || 3, cp.runId, cp.moveTimeoutMs, cp.zoomLockEnabled, cp.zoomLockScaleIndex);',
          '        } catch (_) {}',
          '      }, 2500);',
          '    }).catch(() => {});',
          '  } catch (_) {}',
          '})();',
          ''
        ].join('\n');
        contentJsModified = true;
      }

      if (contentJsModified) {
        new vm.Script(contentJs, { filename: 'bingmaps/content.js' });
        fs.writeFileSync(contentJsPath, contentJs, 'utf8');
      }

      bingMoveTimeoutInstalled = true;
      bingStabilityInstalled = contentJs.includes('RC52_STABILITY_PATCHED') && fs.existsSync(path.join(modulesDir, 'xpider-bingmaps-cruiser-stability.js'));
      obstacleEscapeInstalled = contentJs.includes('handleBingEmptySector') && fs.existsSync(path.join(modulesDir, 'xpider-cruiser-obstacle-escape.js'));
      geoNavInstalled = contentJs.includes('RC62_BING_GEONAV_PATCHED') && fs.existsSync(path.join(modulesDir, 'xpider-cruiser-geo-nav.js'));
      zoomLockInstalled = spHtml.includes('id="cruiserZoomLockScale"') && spJs.includes('RC63_BING_ZOOM_LOCK_UI_PATCHED') && contentJs.includes('enforceBingZoomLock');
    }
  }

  // 7. [RC55/RC57] For GMaps Business Finder, install:
  //    - Empty-Sector Skip (Ocean/River/Mountain -> next scanline SOUTH + direction flip) + Auto-Lead Capture fix
  //    - Zero-Click Real-Time Business Details Network Tap (`world: "MAIN"`, `document_start` + live bg inject)
  //    - Session-Aware Default Export Filenames (`gmap-<keyword>-<location>-<MMDDYY>.csv/.txt/-sheet.csv`)
  let gmapsEngineInstalled = false;
  let gmapsSessionExportInstalled = false;
  let gmapsNetTapInstalled = false;
  if (role === 'gmaps') {
    const gSpHtmlPath = path.join(targetExtDir, 'sidepanel.html');
    const gSpJsPath = path.join(targetExtDir, 'sidepanel.js');
    const gContentJsPath = path.join(targetExtDir, 'content.js');
    if (fs.existsSync(gSpHtmlPath) && fs.existsSync(gSpJsPath) && fs.existsSync(gContentJsPath)) {
      if (!fs.existsSync(gmapsCruiserEngineSourcePath)) {
        throw new Error(`GMAPS_CRUISER_ENGINE_SOURCE_NOT_FOUND: ${gmapsCruiserEngineSourcePath}`);
      }
      if (!fs.existsSync(gmapsSessionExportSourcePath)) {
        throw new Error(`GMAPS_SESSION_EXPORT_SOURCE_NOT_FOUND: ${gmapsSessionExportSourcePath}`);
      }
      if (!fs.existsSync(gmapsNetTapSourcePath)) {
        throw new Error(`GMAPS_NET_TAP_SOURCE_NOT_FOUND: ${gmapsNetTapSourcePath}`);
      }
      if (!fs.existsSync(obstacleEscapeSourcePath)) {
        throw new Error(`OBSTACLE_ESCAPE_SOURCE_NOT_FOUND: ${obstacleEscapeSourcePath}`);
      }
      if (!fs.existsSync(geoNavSourcePath)) {
        throw new Error(`GEO_NAV_SOURCE_NOT_FOUND: ${geoNavSourcePath}`);
      }

      const gGeoNavCode = fs.readFileSync(geoNavSourcePath, 'utf8');
      new vm.Script(gGeoNavCode, { filename: 'xpider-cruiser-geo-nav.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-cruiser-geo-nav.js'), gGeoNavCode, 'utf8');

      const gObsEscCode = fs.readFileSync(obstacleEscapeSourcePath, 'utf8');
      new vm.Script(gObsEscCode, { filename: 'xpider-cruiser-obstacle-escape.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-cruiser-obstacle-escape.js'), gObsEscCode, 'utf8');

      const engineCode = fs.readFileSync(gmapsCruiserEngineSourcePath, 'utf8');
      new vm.Script(engineCode, { filename: 'xpider-gmaps-cruiser-engine.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-gmaps-cruiser-engine.js'), engineCode, 'utf8');

      const gExportCode = fs.readFileSync(gmapsSessionExportSourcePath, 'utf8');
      new vm.Script(gExportCode, { filename: 'xpider-gmaps-session-export.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-gmaps-session-export.js'), gExportCode, 'utf8');

      const netTapCode = fs.readFileSync(gmapsNetTapSourcePath, 'utf8');
      new vm.Script(netTapCode, { filename: 'xpider-gmaps-network-tap.js' });
      fs.writeFileSync(path.join(modulesDir, 'xpider-gmaps-network-tap.js'), netTapCode, 'utf8');

      // 7a. Prepend modules/xpider-cruiser-geo-nav.js + modules/xpider-cruiser-obstacle-escape.js + modules/xpider-gmaps-cruiser-engine.js before content.js AND register MAIN-world document_start network tap
      if (Array.isArray(manifest.content_scripts)) {
        let gCsChanged = false;
        let firstMapsMatches = null;
        for (const cs of manifest.content_scripts) {
          if (cs && Array.isArray(cs.js) && cs.js.includes('content.js')) {
            if (!firstMapsMatches && Array.isArray(cs.matches)) firstMapsMatches = cs.matches.slice();
            if (!cs.js.includes('modules/xpider-cruiser-geo-nav.js')) {
              const idxGeo = cs.js.indexOf('content.js');
              cs.js.splice(idxGeo, 0, 'modules/xpider-cruiser-geo-nav.js');
              gCsChanged = true;
            }
            if (!cs.js.includes('modules/xpider-cruiser-obstacle-escape.js')) {
              const idxObs = cs.js.indexOf('content.js');
              cs.js.splice(idxObs, 0, 'modules/xpider-cruiser-obstacle-escape.js');
              gCsChanged = true;
            }
            if (!cs.js.includes('modules/xpider-gmaps-cruiser-engine.js')) {
              const idx = cs.js.indexOf('content.js');
              cs.js.splice(idx, 0, 'modules/xpider-gmaps-cruiser-engine.js');
              gCsChanged = true;
            }
          }
        }
        const hasMainTapEntry = manifest.content_scripts.some(
          (cs) => cs && Array.isArray(cs.js) && cs.js.includes('modules/xpider-gmaps-network-tap.js')
        );
        if (!hasMainTapEntry && firstMapsMatches && firstMapsMatches.length > 0) {
          manifest.content_scripts.push({
            matches: firstMapsMatches,
            js: ['modules/xpider-gmaps-network-tap.js'],
            run_at: 'document_start',
            world: 'MAIN'
          });
          gCsChanged = true;
        }
        if (gCsChanged) {
          fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
        }
        gmapsNetTapInstalled = manifest.content_scripts.some(
          (cs) => cs && cs.world === 'MAIN' && Array.isArray(cs.js) && cs.js.includes('modules/xpider-gmaps-network-tap.js')
        );
      }

      // 7a-2. [RC57] Also ensure MAIN-world tap is injected dynamically on startScraping (works even on already-open tabs without F5!)
      const gBgPath = path.join(targetExtDir, swRel);
      if (fs.existsSync(gBgPath)) {
        let gBgCode = fs.readFileSync(gBgPath, 'utf8');
        const startScrAnchor = "if (request.action === 'startScraping') {\r\n    isScrapingActive = true;";
        const startScrAnchorLf = "if (request.action === 'startScraping') {\n    isScrapingActive = true;";
        const injectSnippet = "if (request.action === 'startScraping') {\n    isScrapingActive = true;\n    try { chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => { const t = tabs && tabs[0]; if (t && t.id && /google\\.[a-z.]+\\/maps/i.test(String(t.url || ''))) { chrome.scripting.executeScript({ target: { tabId: t.id }, world: 'MAIN', files: ['modules/xpider-gmaps-network-tap.js'] }).catch(() => {}); } }); } catch (_) {}";
        if (!gBgCode.includes('xpider-gmaps-network-tap.js')) {
          if (gBgCode.includes(startScrAnchor)) {
            gBgCode = gBgCode.replace(startScrAnchor, injectSnippet);
            new vm.Script(gBgCode, { filename: 'gmaps/background.js' });
            fs.writeFileSync(gBgPath, gBgCode, 'utf8');
          } else if (gBgCode.includes(startScrAnchorLf)) {
            gBgCode = gBgCode.replace(startScrAnchorLf, injectSnippet);
            new vm.Script(gBgCode, { filename: 'gmaps/background.js' });
            fs.writeFileSync(gBgPath, gBgCode, 'utf8');
          }
        }
      }

      // 7b. Patch staged sidepanel.html with Empty-Sector Skip slider + Session Export script
      let gSpHtml = fs.readFileSync(gSpHtmlPath, 'utf8');
      if (gSpHtml.charCodeAt(0) === 0xFEFF) gSpHtml = gSpHtml.slice(1);
      if (!gSpHtml.includes('id="cruiserEmptySkip"')) {
        const gStartBtnAnchor = '<button id="startCruiserBtn"';
        if (!gSpHtml.includes(gStartBtnAnchor)) {
          throw new Error('GMAPS_SIDEPANEL_START_BTN_ANCHOR_MISSING');
        }
        const emptySkipBlock = [
          '<!-- [RC63] Map Scale / Zoom Lock Control (5000피트, 1마일, 2마일 ~ 20마일) -->',
          '        <div class="range-control" id="xpiderZoomLockControl" style="margin-top: 5px; margin-bottom: 18px;">',
          '          <div class="range-header" style="align-items: center; gap: 6px;">',
          '            <label for="cruiserZoomLockToggle" style="display: inline-flex; align-items: center; gap: 5px; cursor: pointer; margin: 0;">',
          '              <input type="checkbox" id="cruiserZoomLockToggle" checked style="cursor: pointer; accent-color: #38bdf8;">',
          '              <span>🔒 드래그 줌 유지 (Scale Lock)</span>',
          '            </label>',
          '            <span id="cruiserZoomLockVal" class="range-badge">1마일</span>',
          '          </div>',
          '          <input type="range" id="cruiserZoomLockScale" min="0" max="20" step="1" value="1" class="modern-slider">',
          '          <div style="display: flex; justify-content: space-between; font-size: 9px; color: #64748b; margin-top: 2px;">',
          '            <span>5000피트</span>',
          '            <span>1마일</span>',
          '            <span>5마일</span>',
          '            <span>10마일</span>',
          '            <span>20마일</span>',
          '          </div>',
          '          <div style="font-size: 9.5px; color: #94a3b8; margin-top: 3px; line-height: 1.35;">',
          '            맵 드래그·재검색 시 자동 확대/축소(200피트↔5마일)를 방지하고 설정한 축척(5000피트·1~20마일)을 항상 유지합니다.',
          '          </div>',
          '        </div>',
          '',
          '        <!-- [RC55] Empty-Sector Skip Control (Ocean / River / Mountain -> Next Scanline) -->',
          '        <div class="range-control" id="xpiderGmapsEmptySkipControl" style="margin-top: 5px; margin-bottom: 18px;">',
          '          <div class="range-header">',
          '            <span>🌊 Empty-Sector Skip (바다·강·산 자동 라인이동)</span>',
          '            <span id="cruiserEmptySkipVal" class="range-badge">3</span>',
          '          </div>',
          '          <input type="range" id="cruiserEmptySkip" min="2" max="5" step="1" value="3" class="modern-slider">',
          '          <div style="font-size: 9.5px; color: #94a3b8; margin-top: 4px; line-height: 1.35;">',
          '            빈 구역 K회 연속 감지 → 동일방향 K회 이동 → 리드 미감지 시 남쪽+방향반전 K회 이동 후 재탐색 (3사이클 실패 시 \'장애물 발견\' 팝업·일시정지)',
          '          </div>',
          '        </div>',
          '',
          '        '
        ].join('\n');
        gSpHtml = gSpHtml.replace(gStartBtnAnchor, `${emptySkipBlock}${gStartBtnAnchor}`);
      }
      if (!gSpHtml.includes('xpider-gmaps-session-export.js')) {
        const gScriptAnchor = '<script src="sidepanel.js"></script>';
        if (!gSpHtml.includes(gScriptAnchor)) {
          throw new Error('GMAPS_SIDEPANEL_JS_ANCHOR_MISSING');
        }
        gSpHtml = gSpHtml.replace(gScriptAnchor, `<script src="modules/xpider-gmaps-session-export.js"></script>\n  ${gScriptAnchor}`);
      }
      fs.writeFileSync(gSpHtmlPath, gSpHtml, 'utf8');

      // 7c. Patch staged sidepanel.js: wire emptySkipThreshold, remove premature 0-lead Stage 2 & duplicate start race,
      //     reflect live cruiser status, and wire session-aware `gmap-<query>-<location>-<MMDDYY>` export filenames
      let gSpJs = fs.readFileSync(gSpJsPath, 'utf8');
      if (gSpJs.charCodeAt(0) === 0xFEFF) gSpJs = gSpJs.slice(1);
      let gSpJsModified = false;

      if (!gSpJs.includes('RC55_GMAPS_SIDEPANEL_PATCHED')) {
        const cruiserSpeedAnchor = "  const cruiserSpeedVal = getEl('cruiserSpeedVal');";
        if (gSpJs.includes(cruiserSpeedAnchor)) {
          gSpJs = gSpJs.replace(
            cruiserSpeedAnchor,
            [
              cruiserSpeedAnchor,
              "  const cruiserEmptySkip = getEl('cruiserEmptySkip');",
              "  const cruiserEmptySkipVal = getEl('cruiserEmptySkipVal');",
              "  const cruiserZoomLockToggle = getEl('cruiserZoomLockToggle');",
              "  const cruiserZoomLockScale = getEl('cruiserZoomLockScale');",
              "  const cruiserZoomLockVal = getEl('cruiserZoomLockVal');",
              "  const _rc63FormatGmapsZoomScale = (idx, enabled) => {",
              "    if (!enabled) return 'OFF (자유 줌)';",
              "    const n = Math.max(0, Math.min(20, Math.round(Number.isFinite(Number(idx)) ? Number(idx) : 1)));",
              "    return n === 0 ? '5000피트' : `${n}마일`;",
              "  };",
              "  const _rc63UpdateGmapsZoomUi = () => {",
              "    const enabled = cruiserZoomLockToggle ? Boolean(cruiserZoomLockToggle.checked) : true;",
              "    const idx = cruiserZoomLockScale ? Math.max(0, Math.min(20, parseInt(cruiserZoomLockScale.value, 10) || 0)) : 1;",
              "    if (cruiserZoomLockVal) cruiserZoomLockVal.innerText = _rc63FormatGmapsZoomScale(idx, enabled);",
              "    if (cruiserZoomLockScale) cruiserZoomLockScale.style.opacity = enabled ? '1' : '0.45';",
              "    return { enabled, idx };",
              "  };",
              "  const _rc62SyncGmapsSliders = (pushLive) => {",
              "    const rVal = cruiserRange ? Math.max(1, Math.min(500, parseInt(cruiserRange.value, 10) || 5)) : 5;",
              "    const sVal = cruiserStep ? Math.max(0.5, Math.min(30, parseFloat(cruiserStep.value) || 3.5)) : 3.5;",
              "    const spVal = cruiserSpeed ? Math.max(0.1, Math.min(3.0, parseFloat(cruiserSpeed.value) || 0.3)) : 0.3;",
              "    const kVal = cruiserEmptySkip ? Math.max(2, Math.min(5, parseInt(cruiserEmptySkip.value, 10) || 3)) : 3;",
              "    const zState = _rc63UpdateGmapsZoomUi();",
              "    try { chrome.storage.local.set({ xpider_gmaps_empty_skip_k_v1: kVal, xpider_gmaps_cruiser_cfg_v1: { range: rVal, stepSize: sVal, speedMult: spVal, emptySkipThreshold: kVal, zoomLockEnabled: zState.enabled, zoomLockScaleIndex: zState.idx } }); } catch (_) {}",
              "    if (pushLive) {",
              "      try {",
              "        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {",
              "          if (tabs && tabs[0] && tabs[0].id) {",
              "            xpiderSendMessage(tabs[0].id, { action: 'updateCruiserConfig', range: rVal, stepSize: sVal, speedMult: spVal, emptySkipThreshold: kVal, zoomLockEnabled: zState.enabled, zoomLockScaleIndex: zState.idx });",
              "          }",
              "        });",
              "      } catch (_) {}",
              "    }",
              "  };",
              "  try {",
              "    chrome.storage.local.get(['xpider_gmaps_empty_skip_k_v1', 'xpider_gmaps_cruiser_cfg_v1'], (r) => {",
              "      const cfg = (r && r.xpider_gmaps_cruiser_cfg_v1) || {};",
              "      if (cruiserRange && Number.isFinite(Number(cfg.range))) { cruiserRange.value = String(cfg.range); if (cruiserRangeVal) cruiserRangeVal.innerText = `${cfg.range} Mi`; }",
              "      if (cruiserStep && Number.isFinite(Number(cfg.stepSize))) { cruiserStep.value = String(cfg.stepSize); if (cruiserStepVal) cruiserStepVal.innerText = `${parseFloat(cfg.stepSize).toFixed(1)} Mi`; }",
              "      if (cruiserSpeed && Number.isFinite(Number(cfg.speedMult))) {",
              "        cruiserSpeed.value = String(cfg.speedMult);",
              "        const sv = parseFloat(cfg.speedMult).toFixed(1);",
              "        const sl = sv <= 0.3 ? '느림' : (sv <= 0.8 ? '보통' : (sv <= 1.5 ? '빠름' : (sv <= 2.5 ? '초고속' : '최고속')));",
              "        if (cruiserSpeedVal) cruiserSpeedVal.innerText = `${sv}x (${sl})`;",
              "      }",
              "      const savedK = cfg.emptySkipThreshold || (r && r.xpider_gmaps_empty_skip_k_v1);",
              "      if (cruiserEmptySkip && savedK) {",
              "        const k = Math.max(2, Math.min(5, parseInt(savedK, 10) || 3));",
              "        cruiserEmptySkip.value = String(k);",
              "        if (cruiserEmptySkipVal) cruiserEmptySkipVal.innerText = String(k);",
              "      }",
              "      if (cruiserZoomLockToggle && cfg.zoomLockEnabled !== undefined) cruiserZoomLockToggle.checked = Boolean(cfg.zoomLockEnabled);",
              "      if (cruiserZoomLockScale && Number.isFinite(Number(cfg.zoomLockScaleIndex))) cruiserZoomLockScale.value = String(Math.max(0, Math.min(20, Math.round(Number(cfg.zoomLockScaleIndex)))));",
              "      _rc63UpdateGmapsZoomUi();",
              "    });",
              "  } catch (_) {}",
              "  if (cruiserEmptySkip) {",
              "    cruiserEmptySkip.oninput = (e) => {",
              "      const k = Math.max(2, Math.min(5, parseInt(e.target.value, 10) || 3));",
              "      if (cruiserEmptySkipVal) cruiserEmptySkipVal.innerText = String(k);",
              "      _rc62SyncGmapsSliders(true);",
              "    };",
              "  }",
              "  if (cruiserRange) cruiserRange.addEventListener('input', () => _rc62SyncGmapsSliders(true));",
              "  if (cruiserStep) cruiserStep.addEventListener('input', () => _rc62SyncGmapsSliders(true));",
              "  if (cruiserSpeed) cruiserSpeed.addEventListener('input', () => _rc62SyncGmapsSliders(true));",
              "  if (cruiserZoomLockScale) cruiserZoomLockScale.addEventListener('input', () => _rc62SyncGmapsSliders(true));",
              "  if (cruiserZoomLockToggle) cruiserZoomLockToggle.addEventListener('change', () => _rc62SyncGmapsSliders(true));",
              "  // RC63_GMAPS_ZOOM_LOCK_UI_PATCHED"
            ].join('\n')
          );
          gSpJsModified = true;
        }

        // Remove duplicate start race & premature 0-lead Stage 2 abort + pass emptySkipThreshold
        const cruiserStartRe = /\/\/ 1\. Send commands to Content Script\r?\n\s*xpiderSendMessage\(id, \{ action: 'start' \}\); \/\/ Force start scraper\r?\n\s*xpiderSendMessage\(id, \{\s*\r?\n\s*action: 'startCruiser',\s*\r?\n\s*range: parseInt\(cruiserRange \? cruiserRange\.value : 5\),\s*\r?\n\s*stepSize: parseFloat\(cruiserStep \? cruiserStep\.value : 0\.05\),\s*\r?\n\s*speedMult: parseFloat\(cruiserSpeed \? cruiserSpeed\.value : 1\.0\)\s*\r?\n\s*\}\);\s*\r?\n\s*\r?\n\s*\/\/ 2\. Notify Background Engine \(Stage 2 etc\)\r?\n\s*safeSendMessage\(\{ action: 'startScraping' \}\);\r?\n\s*if \(currentLang === 'en'\) safeSendMessage\(\{ action: 'startEmailCheck' \}\);/;
        if (cruiserStartRe.test(gSpJs)) {
          gSpJs = gSpJs.replace(
            cruiserStartRe,
            [
              '// 1. Send commands to Content Script (RC55/RC63: single startCruiser command owns scraper lifecycle; includes Zoom Lock)',
              '            const emptySkipThreshold = cruiserEmptySkip ? Math.max(2, Math.min(5, parseInt(cruiserEmptySkip.value, 10) || 3)) : 3;',
              '            const zoomLockEnabled = cruiserZoomLockToggle ? Boolean(cruiserZoomLockToggle.checked) : true;',
              '            const zoomLockScaleIndex = cruiserZoomLockScale ? Math.max(0, Math.min(20, parseInt(cruiserZoomLockScale.value, 10) || 0)) : 1;',
              '            xpiderSendMessage(id, {',
              "              action: 'startCruiser',",
              '              range: parseInt(cruiserRange ? cruiserRange.value : 5),',
              '              stepSize: parseFloat(cruiserStep ? cruiserStep.value : 9.0),',
              '              speedMult: parseFloat(cruiserSpeed ? cruiserSpeed.value : 0.3),',
              '              emptySkipThreshold,',
              '              zoomLockEnabled,',
              '              zoomLockScaleIndex',
              '            });',
              '',
              '            // 2. Notify Background Engine (Stage 1 scraping active)',
              "            safeSendMessage({ action: 'startScraping' });"
            ].join('\n')
          );
          gSpJsModified = true;
        }

        // Fix Korean speed label typo
        if (gSpJs.includes('엕스트리임')) {
          gSpJs = gSpJs.replace(/엕스트리임/g, '최고속');
          gSpJsModified = true;
        }

        // [RC59] Prevent partial cruiserUpdate payloads from overwriting COVERED with 0.00 Mi or PATTERN with Zig-Zag
        const gDirOverwriteAnchor = "if (cruiserDir) cruiserDir.innerText = data.direction || 'Zig-Zag';";
        if (gSpJs.includes(gDirOverwriteAnchor)) {
          gSpJs = gSpJs.replace(gDirOverwriteAnchor, "if (cruiserDir && data.direction) cruiserDir.innerText = data.direction;");
          gSpJsModified = true;
        }
        const gDistOverwriteAnchor = "if (cruiserDist) cruiserDist.innerText = `${(data.distance || 0).toFixed ? (data.distance || 0).toFixed(2) : 0} Mi`;";
        if (gSpJs.includes(gDistOverwriteAnchor)) {
          gSpJs = gSpJs.replace(gDistOverwriteAnchor, "if (cruiserDist && data.distance !== undefined && Number.isFinite(Number(data.distance))) cruiserDist.innerText = `${Number(data.distance).toFixed(2)} Mi`;");
          gSpJsModified = true;
        }

        // Update live cruiser status label in monitor
        const cruiserMonAnchor = "if (cruiserNewLeads && data.newLeads !== undefined) {";
        if (gSpJs.includes(cruiserMonAnchor)) {
          gSpJs = gSpJs.replace(
            cruiserMonAnchor,
            "if (cruiserState && data && data.status) cruiserState.innerText = String(data.status);\n      " + cruiserMonAnchor
          );
          gSpJsModified = true;
        }

        // Wire session-aware export filenames (`gmap-<query>-<location>-<MMDDYY>.csv/.txt/-sheet.csv`)
        const sheetBtnAnchor = "if (exportSheet) exportSheet.onclick = async () => { const d = await getLatestData(); downloadCsv(d); };";
        if (gSpJs.includes(sheetBtnAnchor)) {
          gSpJs = gSpJs.replace(
            sheetBtnAnchor,
            "if (exportSheet) exportSheet.onclick = async () => { const d = await getLatestData(); downloadSheet(d); };"
          );
          gSpJsModified = true;
        }
        const gCsvFnAnchor = 'function downloadCsv(data) {';
        const gCsvSaveAnchor = "saveViaIPC('\\uFEFF' + csvContent, `xpider_leads_${Date.now()}.csv`);";
        const gTxtFnAnchor = 'function downloadTxt(data) {';
        const gTxtSaveAnchor = "saveViaIPC(txt, `xpider_leads_${Date.now()}.txt`);";
        const gSheetFnAnchor = 'function downloadSheet(data) {\r\n    // Spreadsheet compatible CSV\r\n    downloadCsv(data);\r\n  }';
        const gSheetFnAnchorLf = 'function downloadSheet(data) {\n    // Spreadsheet compatible CSV\n    downloadCsv(data);\n  }';

        if (gSpJs.includes(gCsvFnAnchor) && gSpJs.includes(gCsvSaveAnchor) && gSpJs.includes(gTxtFnAnchor) && gSpJs.includes(gTxtSaveAnchor)) {
          gSpJs = gSpJs.replace(gCsvFnAnchor, "async function downloadCsv(data, exportKind = 'csv') {");
          gSpJs = gSpJs.replace(
            gCsvSaveAnchor,
            "const _gCsvName = (typeof window !== 'undefined' && window.__XPIDER_GMAPS_SESSION_EXPORT__ && typeof window.__XPIDER_GMAPS_SESSION_EXPORT__.resolveExportFilenameAsync === 'function') ? await window.__XPIDER_GMAPS_SESSION_EXPORT__.resolveExportFilenameAsync(exportKind, data) : `gmap-leads-${Date.now()}.csv`;\n      saveViaIPC('\\uFEFF' + csvContent, _gCsvName);"
          );
          gSpJs = gSpJs.replace(gTxtFnAnchor, 'async function downloadTxt(data) {');
          gSpJs = gSpJs.replace(
            gTxtSaveAnchor,
            "const _gTxtName = (typeof window !== 'undefined' && window.__XPIDER_GMAPS_SESSION_EXPORT__ && typeof window.__XPIDER_GMAPS_SESSION_EXPORT__.resolveExportFilenameAsync === 'function') ? await window.__XPIDER_GMAPS_SESSION_EXPORT__.resolveExportFilenameAsync('txt', data) : `gmap-leads-${Date.now()}.txt`;\n    saveViaIPC(txt, _gTxtName);"
          );
          if (gSpJs.includes(gSheetFnAnchor)) {
            gSpJs = gSpJs.replace(gSheetFnAnchor, "async function downloadSheet(data) {\n    return downloadCsv(data, 'sheet');\n  }");
          } else if (gSpJs.includes(gSheetFnAnchorLf)) {
            gSpJs = gSpJs.replace(gSheetFnAnchorLf, "async function downloadSheet(data) {\n    return downloadCsv(data, 'sheet');\n  }");
          }
          gSpJs += '\n// RC55_GMAPS_SIDEPANEL_PATCHED\n';
          gSpJsModified = true;
          gmapsSessionExportInstalled = true;
        }
      } else {
        gmapsSessionExportInstalled = true;
      }

      if (gSpJsModified) {
        new vm.Script(gSpJs, { filename: 'gmaps/sidepanel.js' });
        fs.writeFileSync(gSpJsPath, gSpJs, 'utf8');
      }

      // 7d. Patch staged content.js: forward emptySkipThreshold in dispatch + attach XpiderGmapsCruiserEngine runtime
      let gContentJs = fs.readFileSync(gContentJsPath, 'utf8');
      if (gContentJs.charCodeAt(0) === 0xFEFF) gContentJs = gContentJs.slice(1);
      let gContentJsModified = false;

      if (!gContentJs.includes('RC55_GMAPS_ENGINE_ATTACHED')) {
        const gStartAnchor = "speedMult: req.speedMult ?? 0.3,";
        if (gContentJs.includes(gStartAnchor)) {
          gContentJs = gContentJs.replace(
            gStartAnchor,
            "speedMult: req.speedMult ?? 0.3,\n        emptySkipThreshold: req.emptySkipThreshold,\n        zoomLockEnabled: req.zoomLockEnabled,\n        zoomLockScaleIndex: req.zoomLockScaleIndex,"
          );
        }
        gContentJs += [
          '',
          '// RC55_GMAPS_ENGINE_ATTACHED',
          '(function _attachXpiderGmapsRc55() {',
          '  if (typeof XpiderGmapsCruiserEngine === \'undefined\') return;',
          '  try {',
          '    XpiderGmapsCruiserEngine.attachRuntime({ scraper, cruiser, sendToXpider, sleep });',
          '    XpiderGmapsCruiserEngine.captureGmapsSessionMeta(document, window);',
          '  } catch (err) {',
          '    console.warn(\'[XPIDER-GMAPS-RC55] attachRuntime error:\', err && err.message ? err.message : err);',
          '  }',
          '})();',
          ''
        ].join('\n');
        gContentJsModified = true;
      }

      if (gContentJsModified) {
        new vm.Script(gContentJs, { filename: 'gmaps/content.js' });
        fs.writeFileSync(gContentJsPath, gContentJs, 'utf8');
      }

      gmapsEngineInstalled = gContentJs.includes('RC55_GMAPS_ENGINE_ATTACHED') && fs.existsSync(path.join(modulesDir, 'xpider-gmaps-cruiser-engine.js'));
      obstacleEscapeInstalled = fs.existsSync(path.join(modulesDir, 'xpider-cruiser-obstacle-escape.js'));
      geoNavInstalled = fs.existsSync(path.join(modulesDir, 'xpider-cruiser-geo-nav.js'));
      zoomLockInstalled = gSpHtml.includes('id="cruiserZoomLockScale"') && gSpJs.includes('RC63_GMAPS_ZOOM_LOCK_UI_PATCHED') && gContentJs.includes('zoomLockScaleIndex');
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
    bingMoveTimeoutInstalled,
    bingStabilityInstalled,
    bingSessionExportInstalled,
    gmapsEngineInstalled,
    gmapsSessionExportInstalled,
    gmapsNetTapInstalled,
    obstacleEscapeInstalled,
    geoNavInstalled,
    zoomLockInstalled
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
  const suiteVersion = getArg('--suite-version') || 'v7.1.0-rc63';
  const rcLabel = getArg('--rc-label') || 'RC63';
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
    console.log(`SIBLING_PATCHED role=${res.role} id=${res.extensionId} ver=${res.version} peers=${res.peerCount} versionBar=${res.versionBarInjected}(${res.versionBarScriptSrc}) bingMoveTimeout=${res.bingMoveTimeoutInstalled} bingStability=${res.bingStabilityInstalled} bingSessionExport=${res.bingSessionExportInstalled} gmapsEngine=${res.gmapsEngineInstalled} gmapsSessionExport=${res.gmapsSessionExportInstalled} gmapsNetTap=${res.gmapsNetTapInstalled} obstacleEscape=${res.obstacleEscapeInstalled} geoNav=${res.geoNavInstalled} zoomLock=${res.zoomLockInstalled}`);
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
