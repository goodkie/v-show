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
  bridgeSourcePath = path.join(__dirname, 'xpider-coop-proxy-bridge.js')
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
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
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

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // 3. Copy modules/xpider-coop-proxy-bridge.js into staged sibling extension
  const modulesDir = path.join(targetExtDir, 'modules');
  fs.mkdirSync(modulesDir, { recursive: true });
  const bridgeDestPath = path.join(modulesDir, 'xpider-coop-proxy-bridge.js');
  const bridgeCode = fs.readFileSync(bridgeSourcePath, 'utf8');
  fs.writeFileSync(bridgeDestPath, bridgeCode, 'utf8');

  // Validate bridge JS syntax
  new vm.Script(bridgeCode, { filename: 'xpider-coop-proxy-bridge.js' });

  // 4. Prepend importScripts('modules/xpider-coop-proxy-bridge.js') at top of background.js (idempotent)
  const swRel = (manifest.background && manifest.background.service_worker) || 'background.js';
  const bgPath = path.join(targetExtDir, swRel);
  if (!fs.existsSync(bgPath)) {
    throw new Error(`BACKGROUND_SW_MISSING: ${bgPath}`);
  }
  let bgCode = fs.readFileSync(bgPath, 'utf8');
  const importLine = "importScripts('modules/xpider-coop-proxy-bridge.js');";
  if (!bgCode.includes('xpider-coop-proxy-bridge.js')) {
    // Strip UTF-8 BOM if present so importScripts stays cleanly on line 1
    if (bgCode.charCodeAt(0) === 0xFEFF) bgCode = bgCode.slice(1);
    bgCode = `// [XPIDER Suite All-5 Hybrid Master-First + Fallback Proxy Bridge]\n${importLine}\n` + bgCode;
    fs.writeFileSync(bgPath, bgCode, 'utf8');
  }

  // Validate patched background.js syntax
  new vm.Script(bgCode, { filename: `${role}/${swRel}` });

  return {
    ok: true,
    role,
    name: manifest.name,
    version: manifest.version,
    extensionId: actualId,
    peerCount: mergedIds.length,
    targetExtDir,
    serviceWorker: swRel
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
  try {
    const res = patchStagedSiblingExtension({ role, sourceExtDir: src, targetExtDir: dst });
    console.log(`SIBLING_PATCHED role=${res.role} id=${res.extensionId} ver=${res.version} peers=${res.peerCount}`);
    process.exit(0);
  } catch (err) {
    console.error(`[SIBLING_PATCH_ERROR] ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  SUITE_IDS,
  ALL_SUITE_ID_LIST,
  BIZFINDER_PINNED_PUBLIC_KEY,
  computeExtensionIdFromKey,
  patchStagedSiblingExtension
};
