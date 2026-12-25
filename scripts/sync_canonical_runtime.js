const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function syncGroup(label, relPaths) {
  const src = path.join(root, relPaths[0]);
  const srcBuf = fs.readFileSync(src);
  const srcHash = crypto.createHash('sha256').update(srcBuf).digest('hex');
  console.log(`[SYNC] ${label} source: ${relPaths[0]} (${srcBuf.length} B, SHA256=${srcHash.slice(0, 16)}...)`);
  for (let i = 1; i < relPaths.length; i++) {
    const dst = path.join(root, relPaths[i]);
    if (fs.existsSync(dst)) {
      fs.writeFileSync(dst, srcBuf);
      const dstHash = sha256(dst);
      if (dstHash !== srcHash) {
        throw new Error(`Hash mismatch after syncing ${relPaths[i]}`);
      }
      console.log(`  [OK] ${relPaths[i]} (SHA256=${dstHash.slice(0, 16)}...)`);
    } else {
      throw new Error(`Expected canonical copy missing: ${relPaths[i]}`);
    }
  }
  return srcHash;
}

const htmlHash = syncGroup('index.html (8 canonical copies)', [
  'virtual-tradeshow-commercial-v1\\client\\index.html',
  'virtual-tradeshow-commercial-v1\\index.html',
  'virtual-tradeshow-commercial-v1\\app_build\\index.html',
  'virtual-tradeshow-commercial-v1\\app_build\\client\\index.html',
  'virtual-tradeshow-commercial-v1\\_railway_deploy\\index.html',
  'virtual-tradeshow-commercial-v1\\_railway_deploy\\client\\index.html',
  'virtual-tradeshow-commercial-v1\\_clean_deploy\\index.html',
  'virtual-tradeshow-commercial-v1\\_clean_deploy\\client\\index.html'
]);

const portalHash = syncGroup('portal.html (3 deploy copies)', [
  'virtual-tradeshow-commercial-v1\\app_build\\client\\portal.html',
  'virtual-tradeshow-commercial-v1\\_railway_deploy\\client\\portal.html',
  'virtual-tradeshow-commercial-v1\\_clean_deploy\\client\\portal.html'
]);

const serverHash = syncGroup('server/index.js (3 deploy copies)', [
  'virtual-tradeshow-commercial-v1\\app_build\\server\\index.js',
  'virtual-tradeshow-commercial-v1\\_railway_deploy\\server\\index.js',
  'virtual-tradeshow-commercial-v1\\_clean_deploy\\server\\index.js'
]);

const dbHash = syncGroup('server/db.js (3 deploy copies)', [
  'virtual-tradeshow-commercial-v1\\app_build\\server\\db.js',
  'virtual-tradeshow-commercial-v1\\_railway_deploy\\server\\db.js',
  'virtual-tradeshow-commercial-v1\\_clean_deploy\\server\\db.js'
]);

console.log(`\n[SYNC COMPLETE] htmlSha256=${htmlHash} | portalSha256=${portalHash} | serverSha256=${serverHash} | dbSha256=${dbHash}`);
