'use strict';

/**
 * Static Safety & Guard Audit Test for candidates/owner-uat-kit/
 * Verifies:
 *  - Zero live Companion / Windows Registry / main Chrome profile mutation commands
 *  - Strict profile/unpacked subpath confinement & running collision guard
 *  - Option [5] auto-BLOCK when live Companion is listening on 18988/18989
 *  - Zero ZIPs, zero security-token.json, zero secrets/PII in candidates/owner-uat-kit/
 *  - PowerShell parser 0 syntax errors & exact 13-column CSV header
 */

const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const KIT_DIR = path.join(REPO_ROOT, 'candidates', 'owner-uat-kit');

const EXPECTED_FILES = [
  'BUG_REPORT_TEMPLATE.csv',
  'CLEANUP_OWNER_UAT.cmd',
  'START_OWNER_UAT.cmd',
  'UAT_README_KO.md',
  'uat_launcher.ps1'
];

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}\n    ${err && err.stack ? err.stack : err}`);
  }
}

console.log('=== OWNER UAT LAUNCHER STATIC SAFETY & GUARD AUDIT ===');

test('1. Exact 5 sanitized kit files present; zero ZIPs or security-token.json committed', () => {
  const entries = fs.readdirSync(KIT_DIR).sort();
  assert.deepStrictEqual(entries, EXPECTED_FILES);
  for (const f of entries) {
    assert.strictEqual(f.toLowerCase().endsWith('.zip'), false);
    assert.strictEqual(f.toLowerCase().includes('security-token'), false);
  }
});

test('2. Zero forbidden live-mutation commands (Registry / Live Companion / Main Chrome Profile / OS Proxy)', () => {
  const scripts = ['START_OWNER_UAT.cmd', 'CLEANUP_OWNER_UAT.cmd', 'uat_launcher.ps1'];
  const forbiddenPatterns = [
    /\breg(\.exe)?\s+(add|delete|import|copy|restore)/i,
    /\b(Set|New|Remove)-ItemProperty\b/i,
    /\b(HKCU:|HKLM:|HKEY_CURRENT_USER|HKEY_LOCAL_MACHINE)\b/i,
    /\bnetsh\b/i,
    /\bwinhttp\b/i,
    /privacy-relay-service\.js/i,
    /install_native_host/i,
    /install_companion/i,
    /Google\\Chrome\\User Data/i,
    /uninstallSelf/i
  ];
  for (const name of scripts) {
    const txt = fs.readFileSync(path.join(KIT_DIR, name), 'utf8');
    for (const rx of forbiddenPatterns) {
      assert.strictEqual(rx.test(txt), false, `Forbidden pattern ${rx} matched in ${name}`);
    }
  }
});

test('3. Zero secrets, literal session tokens, API keys, or local username leaks in kit files', () => {
  const secretPatterns = [
    /XPIDER_SECURE_SESSION/i,
    /dop_v1_[a-z0-9]{20,}/i,
    /ghp_[0-9A-Za-z]{20,}/i,
    /C:\\Users\\[^\\]+\\/i
  ];
  for (const name of EXPECTED_FILES) {
    const txt = fs.readFileSync(path.join(KIT_DIR, name), 'utf8');
    for (const rx of secretPatterns) {
      assert.strictEqual(rx.test(txt), false, `Sensitive pattern ${rx} matched in ${name}`);
    }
  }
});

test('4. uat_launcher.ps1 enforces subpath containment, collision guard, 5 ZIP SHA-256 pins, and Option [5] live-Companion BLOCK', () => {
  const ps1 = fs.readFileSync(path.join(KIT_DIR, 'uat_launcher.ps1'), 'utf8');
  assert.ok(ps1.includes('function Assert-SafeSubpath'), 'Missing Assert-SafeSubpath guard');
  assert.ok(ps1.includes('function Assert-NoActiveUatBrowserCollision'), 'Missing running collision guard');
  assert.ok(ps1.includes('function Test-LiveCompanionActive'), 'Missing live Companion port check');
  assert.ok(ps1.includes('LIVE_COMPANION_ACTIVE_ON_18988_18989'), 'Missing explicit Option [5] live Companion BLOCK');
  assert.ok(ps1.includes("if ($liveCompanionActive)"), 'Option [5] must check $liveCompanionActive');
  for (const expectedHash of [
    '3f44d9d0b858180d0c2e9f03c4dcb34467efa6015ebfcca45e9c17fa970bf5ec',
    '856076400bb6a4bd23eb8983559ed52c4adc7b39a6c60dad605f0cf2366894b4',
    '8061f89d63fbbd848e6b6eeeab4cdd81700f274ac3c64ce52b89a6cb22a95b96',
    '16eb7a06f85a247b0631278311e9d64cba0c8c0858df81636a4ae9c25c40a096',
    '079ff8f6f584eed2be00a122be7434a3acede546625315d97ea0f2dfabd871c2'
  ]) {
    assert.ok(ps1.includes(expectedHash), `Missing pinned SHA-256 ${expectedHash}`);
  }
});

test('5. PowerShell AST parser validates uat_launcher.ps1 with 0 syntax errors', () => {
  const ps1Path = path.join(KIT_DIR, 'uat_launcher.ps1');
  const cmd = `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { Write-Error $_.Message }; exit 1 }; Write-Output 'PS_AST_OK=0_ERRORS'`;
  const out = execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' });
  assert.ok(out.includes('PS_AST_OK=0_ERRORS'), `Unexpected PS AST output: ${out}`);
});

test('6. BUG_REPORT_TEMPLATE.csv contains exact 13 required columns', () => {
  const csv = fs.readFileSync(path.join(KIT_DIR, 'BUG_REPORT_TEMPLATE.csv'), 'utf8').replace(/^\uFEFF/, '').trim();
  const cols = csv.split(/\r?\n/)[0].split(',');
  assert.deepStrictEqual(cols, [
    'Bug ID',
    'Timestamp',
    'Product',
    'Version+SHA',
    'UAT Case',
    'Priority (P0-P3)',
    'Exact Steps',
    'Expected',
    'Actual',
    'Error Text',
    'Sanitized Screenshot/Log Path',
    'Reproducibility',
    'Status'
  ]);
});

console.log(`\n=== SUMMARY: ${passed}/${passed + failed} passed, ${failed} failed ===`);
process.exit(failed === 0 ? 0 : 1);
