#!/usr/bin/env node
/**
 * Synchronizes all canonical runtime copies of client/index.html (8 copies)
 * and server/index.js (3 deploy copies) and verifies identical SHA-256 digests.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const VTS = path.join(ROOT, 'virtual-tradeshow-commercial-v1');

const HTML_SOURCE = path.join(VTS, 'client', 'index.html');
const HTML_TARGETS = [
  path.join(VTS, 'index.html'),
  path.join(VTS, 'app_build', 'index.html'),
  path.join(VTS, 'app_build', 'client', 'index.html'),
  path.join(VTS, '_railway_deploy', 'index.html'),
  path.join(VTS, '_railway_deploy', 'client', 'index.html'),
  path.join(VTS, '_clean_deploy', 'index.html'),
  path.join(VTS, '_clean_deploy', 'client', 'index.html')
];

const SERVER_SOURCE = path.join(VTS, 'app_build', 'server', 'index.js');
const SERVER_TARGETS = [
  path.join(VTS, '_railway_deploy', 'server', 'index.js'),
  path.join(VTS, '_clean_deploy', 'server', 'index.js')
];

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function syncGroup(label, src, targets) {
  const buf = fs.readFileSync(src);
  const expectedHash = crypto.createHash('sha256').update(buf).digest('hex');
  console.log(`[SYNC] ${label} source: ${path.relative(ROOT, src)} (${buf.length} B, SHA256=${expectedHash.slice(0, 16)}...)`);
  for (const t of targets) {
    fs.writeFileSync(t, buf);
    const actualHash = sha256(t);
    if (actualHash !== expectedHash) {
      throw new Error(`Hash mismatch after sync for ${t}`);
    }
    console.log(`  [OK] ${path.relative(ROOT, t)} (SHA256=${actualHash.slice(0, 16)}...)`);
  }
  return expectedHash;
}

const htmlHash = syncGroup('index.html (8 canonical copies)', HTML_SOURCE, HTML_TARGETS);
const srvHash = syncGroup('server/index.js (3 deploy copies)', SERVER_SOURCE, SERVER_TARGETS);
console.log(`\n[SYNC COMPLETE] htmlSha256=${htmlHash} | serverSha256=${srvHash}`);
