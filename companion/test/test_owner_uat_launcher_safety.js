'use strict';

/**
 * Real Windows Behavioral & Static Safety Test Suite for candidates/owner-uat-kit/
 *
 * Tests actual runtime behavior on Windows using disposable temp fixtures:
 *  - S1: Static hygiene (zero -ExecutionPolicy Bypass, zero Standard Chrome fallback, zero OS/registry/live mutations, PS AST 0 errors)
 *  - B1: Real NTFS junction at UAT root -> REPARSE_POINT_REJECTED (exit 11)
 *  - B2: Real NTFS junction nested inside owned session -> REPARSE_POINT_REJECTED (exit 11), external canary preserved
 *  - B3: Untracked directory & user file preservation on cleanup; owned nonce session deleted cleanly
 *  - B4: Path-traversal ZIP (../escape.txt) rejected -> ZIP_PATH_TRAVERSAL_REJECTED (exit 35)
 *  - B5: Concurrent launch-vs-cleanup exclusive lock race -> LOCK_CONTENTION_CONCURRENT_OPERATION (exit 21)
 *  - B6: Active running UAT Chrome process collision -> ACTIVE_UAT_BROWSER_COLLISION (exit 24)
 *  - B7: Get-CimInstance failure -> PROCESS_ENUMERATION_FAILED (exit 22)
 *  - B8: Missing approved Chrome for Testing binary -> APPROVED_BROWSER_MISSING (exit 30, zero fallback)
 *  - B9: Tampered candidate ZIP SHA-256 -> CANDIDATE_ZIP_TAMPERED (exit 34)
 *  - B10: Option [5] collision target -> OPTION_5_PERMANENTLY_DISABLED_FOR_UI_KIT (exit 42)
 *  - B11: Launch target gmaps -> COMPANION_ISOLATION_NOT_PROVEN (exit 43, fails closed before Chrome launch)
 *  - B12: OS ExecutionPolicy Restricted refusal -> non-zero policy block (zero bypass)
 *  - B13: Ordinary RemoteSigned preflight positive control -> exit 0
 */

const assert = require('assert');
const { execFileSync, spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const KIT_DIR = path.join(REPO_ROOT, 'candidates', 'owner-uat-kit');
const LAUNCHER_PS1 = path.join(KIT_DIR, 'uat_launcher.ps1');
const CANDIDATE_DIR = 'E:\\vivpr\\ai\\XPIDER_PRIVACY_GATEWAY_SUITE_CANDIDATES_20261202';
const CFT_EXE = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome', 'win64-152.0.7977.42', 'chrome-win64', 'chrome.exe');

const FIXTURE_ROOT = path.join(os.tmpdir(), 'xpider_uat_p0_behav_' + Date.now());
fs.mkdirSync(FIXTURE_ROOT, { recursive: true });

function sha256(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

function runPsFile(args, extraFlags = []) {
  return spawnSync('powershell.exe', ['-NoProfile', ...extraFlags, '-File', LAUNCHER_PS1, ...args], {
    encoding: 'utf8',
    timeout: 25000
  });
}

function sanitizeOutput(s) {
  return String(s || '')
    .replace(/C:\\Users\\[^\\\s]+/gi, '%USERPROFILE%')
    .replace(/\r?\n/g, ' | ')
    .trim()
    .slice(0, 260);
}

let passed = 0;
let failed = 0;
const report = [];

async function test(id, name, fn) {
  try {
    const info = await fn();
    passed++;
    report.push({ id, name, status: 'PASS', ...info });
    console.log(`  [PASS] ${id}: ${name} ${info ? JSON.stringify(info) : ''}`);
  } catch (err) {
    failed++;
    report.push({ id, name, status: 'FAIL', error: String(err && err.message || err) });
    console.error(`  [FAIL] ${id}: ${name}\n    ${err && err.stack ? err.stack : err}`);
  }
}

(async () => {
  console.log('=== OWNER UAT LAUNCHER P0/P1 REAL WINDOWS BEHAVIORAL TEST SUITE ===');
  try {
    await test('S1', 'Static hygiene: zero ExecutionPolicy Bypass, zero Standard Chrome fallback, zero OS/live mutations, PS AST 0 errors', async () => {
      const files = fs.readdirSync(KIT_DIR).sort();
      assert.deepStrictEqual(files, [
        'BUG_REPORT_TEMPLATE.csv',
        'CLEANUP_OWNER_UAT.cmd',
        'START_OWNER_UAT.cmd',
        'UAT_README_KO.md',
        'uat_launcher.ps1'
      ]);
      const scripts = ['START_OWNER_UAT.cmd', 'CLEANUP_OWNER_UAT.cmd', 'uat_launcher.ps1'];
      const forbidden = [
        /-ExecutionPolicy\s+Bypass/i,
        /StandardChrome/i,
        /Program Files\\Google\\Chrome/i,
        /Expand-Archive/i,
        /\breg(\.exe)?\s+(add|delete|import)/i,
        /\b(Set|New|Remove)-ItemProperty\b/i,
        /\b(HKCU:|HKLM:)\b/i,
        /\bnetsh\b/i,
        /privacy-relay-service\.js/i,
        /install_native_host/i,
        /Google\\Chrome\\User Data/i,
        /XPIDER_SECURE_SESSION/i,
        /C:\\Users\\[^\\]+\\/i
      ];
      for (const f of scripts) {
        const txt = fs.readFileSync(path.join(KIT_DIR, f), 'utf8');
        for (const rx of forbidden) {
          assert.strictEqual(rx.test(txt), false, `Forbidden pattern ${rx} in ${f}`);
        }
      }
      const ast = spawnSync('powershell.exe', ['-NoProfile', '-Command', `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${LAUNCHER_PS1}',[ref]$null,[ref]$e);if($e.Count -gt 0){exit 1};Write-Output 'AST_OK'`], { encoding: 'utf8' });
      assert.strictEqual(ast.status, 0);
      assert.ok(ast.stdout.includes('AST_OK'));
      return { exitCode: 0, ast: '0_ERRORS' };
    });

    await test('B1', 'Real NTFS junction at UAT root rejected fail-closed (exit 11)', async () => {
      const realDir = path.join(FIXTURE_ROOT, 'b1_real');
      const juncDir = path.join(FIXTURE_ROOT, 'b1_junction');
      fs.mkdirSync(realDir, { recursive: true });
      execFileSync('cmd.exe', ['/c', 'mklink', '/J', juncDir, realDir], { stdio: 'pipe' });
      const res = runPsFile(['-Action', 'preflight', '-UatRootOverride', juncDir]);
      assert.strictEqual(res.status, 11, `Expected 11, got ${res.status}: ${res.stderr}`);
      assert.ok((res.stderr + res.stdout).includes('REPARSE_POINT_REJECTED'));
      return { exitCode: res.status, output: sanitizeOutput(res.stderr) };
    });

    await test('B2', 'Real nested NTFS junction inside owned session rejected & external canary file untouched (exit 11)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b2_root');
      const sessDir = path.join(uatRoot, 'sessions', 'sess_owned_junc');
      const externalDir = path.join(FIXTURE_ROOT, 'b2_external_canary');
      const canaryFile = path.join(externalDir, 'do_not_delete.txt');
      fs.mkdirSync(sessDir, { recursive: true });
      fs.mkdirSync(externalDir, { recursive: true });
      fs.writeFileSync(canaryFile, 'CANARY_MUST_SURVIVE_12345', 'utf8');
      const beforeHash = sha256(canaryFile);
      fs.writeFileSync(path.join(sessDir, '.xpider_uat_session_owner.json'), JSON.stringify({
        ownerSchema: 'XPIDER_UAT_SESSION_V2',
        sessionId: 'sess_owned_junc',
        nonce: 'deadbeef12345678'
      }));
      execFileSync('cmd.exe', ['/c', 'mklink', '/J', path.join(sessDir, 'planted_link'), externalDir], { stdio: 'pipe' });

      const res = runPsFile(['-Action', 'cleanup', '-UatRootOverride', uatRoot]);
      assert.strictEqual(res.status, 11, `Expected 11, got ${res.status}: ${res.stderr}`);
      assert.ok((res.stderr + res.stdout).includes('REPARSE_POINT_REJECTED'));
      assert.strictEqual(fs.existsSync(canaryFile), true, 'External canary file MUST survive');
      assert.strictEqual(sha256(canaryFile), beforeHash, 'External canary SHA-256 unchanged');
      return { exitCode: res.status, canaryUnchanged: true };
    });

    await test('B3', 'Cleanup deletes ONLY owned nonce session dirs; preserves untracked dirs, user files, logs & CSV', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b3_root');
      const ownedDir = path.join(uatRoot, 'sessions', 'sess_20261202_aabbccdd11223344');
      const untrackedDir = path.join(uatRoot, 'sessions', 'user_untracked_dir');
      const untrackedFile = path.join(untrackedDir, 'important.txt');
      fs.mkdirSync(ownedDir, { recursive: true });
      fs.mkdirSync(untrackedDir, { recursive: true });
      fs.writeFileSync(path.join(ownedDir, '.xpider_uat_session_owner.json'), JSON.stringify({
        ownerSchema: 'XPIDER_UAT_SESSION_V2',
        sessionId: 'sess_20261202_aabbccdd11223344',
        nonce: 'aabbccdd11223344'
      }));
      fs.writeFileSync(path.join(ownedDir, 'temp.txt'), 'disposable');
      fs.writeFileSync(untrackedFile, 'KEEP_ME_SAFE');
      const beforeHash = sha256(untrackedFile);

      const res = runPsFile(['-Action', 'cleanup', '-UatRootOverride', uatRoot]);
      assert.strictEqual(res.status, 0, `Expected 0, got ${res.status}: ${res.stderr}`);
      assert.strictEqual(fs.existsSync(ownedDir), false, 'Owned session dir should be removed');
      assert.strictEqual(fs.existsSync(untrackedFile), true, 'Untracked user file MUST be preserved');
      assert.strictEqual(sha256(untrackedFile), beforeHash);
      return { exitCode: res.status, ownedRemoved: true, untrackedPreserved: true };
    });

    await test('B4', 'Path-traversal ZIP (../escape.txt) rejected before extraction (exit 35)', async () => {
      const badZip = path.join(FIXTURE_ROOT, 'evil_traversal.zip');
      const extractDest = path.join(FIXTURE_ROOT, 'b4_dest');
      const escapeTarget = path.join(FIXTURE_ROOT, 'escape.txt');
      fs.mkdirSync(extractDest, { recursive: true });
      // Build a real ZIP with a "../escape.txt" entry via .NET ZipFile
      const mkZip = spawnSync('powershell.exe', ['-NoProfile', '-Command', `
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $z = [System.IO.Compression.ZipFile]::Open('${badZip}', 'Create')
        $e1 = $z.CreateEntry('../escape.txt'); $sw1 = New-Object System.IO.StreamWriter($e1.Open()); $sw1.Write('PWN'); $sw1.Close()
        $e2 = $z.CreateEntry('manifest.json'); $sw2 = New-Object System.IO.StreamWriter($e2.Open()); $sw2.Write('{}'); $sw2.Close()
        $z.Dispose()
      `], { encoding: 'utf8' });
      assert.strictEqual(mkZip.status, 0, mkZip.stderr);
      const badHash = sha256(badZip);
      // Invoke launcher's Expand-ZipSafely by sourcing only its functions in isolated subshell
      const psSrc = fs.readFileSync(LAUNCHER_PS1, 'utf8');
      const mainIdx = psSrc.indexOf('# ── Main Entrypoint');
      const fnOnly = psSrc.slice(0, mainIdx) + `\nExpand-ZipSafely '${badZip}' '${badHash}' '${extractDest}'\n`;
      const probeScript = path.join(FIXTURE_ROOT, 'b4_probe.ps1');
      fs.writeFileSync(probeScript, fnOnly, 'utf8');
      const res = spawnSync('powershell.exe', ['-NoProfile', '-File', probeScript], { encoding: 'utf8' });
      assert.strictEqual(res.status, 35, `Expected 35, got ${res.status}: ${res.stderr}`);
      assert.ok((res.stderr + res.stdout).includes('ZIP_PATH_TRAVERSAL_REJECTED'));
      assert.strictEqual(fs.existsSync(escapeTarget), false, 'Traversal file MUST NOT be created');
      return { exitCode: res.status, escapeCreated: false };
    });

    await test('B5', 'Concurrent launch-vs-cleanup exclusive lock race fails closed (exit 21)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b5_root');
      fs.mkdirSync(uatRoot, { recursive: true });
      const lockFile = path.join(uatRoot, '.uat_launcher.lock');
      // Hold OS exclusive FileShare.None lock in a background PowerShell process
      const holder = spawn('powershell.exe', ['-NoProfile', '-Command', `
        $fs = [System.IO.File]::Open('${lockFile}', 'OpenOrCreate', 'ReadWrite', 'None')
        Write-Output 'LOCK_HELD'
        Start-Sleep -Seconds 8
        $fs.Close()
      `], { stdio: ['ignore', 'pipe', 'pipe'] });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('LOCK_HOLDER_TIMEOUT')), 5000);
        holder.stdout.on('data', (d) => { if (String(d).includes('LOCK_HELD')) { clearTimeout(timer); resolve(); } });
      });
      try {
        const res = runPsFile(['-Action', 'cleanup', '-UatRootOverride', uatRoot]);
        assert.strictEqual(res.status, 21, `Expected 21, got ${res.status}: ${res.stderr}`);
        assert.ok((res.stderr + res.stdout).includes('LOCK_CONTENTION_CONCURRENT_OPERATION'));
        return { exitCode: res.status, output: sanitizeOutput(res.stderr) };
      } finally {
        try { holder.kill(); } catch (_) {}
      }
    });

    await test('B6', 'Active running UAT Chrome process collision blocks cleanup/launch (exit 24)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b6_root');
      const profDir = path.join(uatRoot, 'sessions', 'sess_live_proc', 'profile');
      fs.mkdirSync(profDir, { recursive: true });
      const chromeProc = spawn(CFT_EXE, [
        `--user-data-dir=${profDir}`,
        '--headless=new',
        '--no-first-run',
        '--disable-sync',
        'about:blank'
      ], { stdio: 'ignore', windowsHide: true });
      await new Promise(r => setTimeout(r, 1800));
      try {
        const res = runPsFile(['-Action', 'cleanup', '-UatRootOverride', uatRoot]);
        assert.strictEqual(res.status, 24, `Expected 24, got ${res.status}: ${res.stderr}`);
        assert.ok((res.stderr + res.stdout).includes('ACTIVE_UAT_BROWSER_COLLISION'));
        return { exitCode: res.status, output: sanitizeOutput(res.stderr) };
      } finally {
        try { execFileSync('taskkill', ['/PID', String(chromeProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
        await new Promise(r => setTimeout(r, 500));
      }
    });

    await test('B7', 'Get-CimInstance failure fails closed (exit 22)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b7_root');
      fs.mkdirSync(uatRoot, { recursive: true });
      const wrapper = path.join(FIXTURE_ROOT, 'b7_cim_fail.ps1');
      fs.writeFileSync(wrapper, `function Get-CimInstance { throw 'SIMULATED_WMI_ACCESS_DENIED' }\n& '${LAUNCHER_PS1}' -Action cleanup -UatRootOverride '${uatRoot}'\nexit $LASTEXITCODE\n`, 'utf8');
      const res = spawnSync('powershell.exe', ['-NoProfile', '-File', wrapper], { encoding: 'utf8' });
      assert.strictEqual(res.status, 22, `Expected 22, got ${res.status}: ${res.stderr}`);
      assert.ok((res.stderr + res.stdout).includes('PROCESS_ENUMERATION_FAILED'));
      return { exitCode: res.status, output: sanitizeOutput(res.stderr) };
    });

    await test('B8', 'Missing approved Chrome for Testing binary aborts with zero Standard Chrome fallback (exit 30)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b8_root');
      fs.mkdirSync(uatRoot, { recursive: true });
      const missingBin = path.join(FIXTURE_ROOT, 'missing_chrome.exe');
      const res = runPsFile(['-Action', 'preflight', '-UatRootOverride', uatRoot, '-ChromeForTestingPath', missingBin]);
      assert.strictEqual(res.status, 30, `Expected 30, got ${res.status}: ${res.stderr}`);
      assert.ok((res.stderr + res.stdout).includes('APPROVED_BROWSER_MISSING'));
      return { exitCode: res.status, output: sanitizeOutput(res.stderr) };
    });

    await test('B9', 'Tampered candidate ZIP SHA-256 rejected immediately (exit 34)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b9_root');
      const badCandDir = path.join(FIXTURE_ROOT, 'b9_candidates');
      fs.mkdirSync(uatRoot, { recursive: true });
      fs.mkdirSync(badCandDir, { recursive: true });
      for (const f of fs.readdirSync(CANDIDATE_DIR)) {
        if (f.endsWith('.zip')) fs.copyFileSync(path.join(CANDIDATE_DIR, f), path.join(badCandDir, f));
      }
      // Tamper 1 byte in GMaps ZIP
      const gmZip = path.join(badCandDir, 'XPIDER_GMaps_Business_Finder_v1.1.63_UNSIGNED_CANDIDATE.zip');
      const buf = fs.readFileSync(gmZip);
      buf[buf.length - 1] = buf[buf.length - 1] ^ 0xFF;
      fs.writeFileSync(gmZip, buf);

      const res = runPsFile(['-Action', 'preflight', '-UatRootOverride', uatRoot, '-CandidateDir', badCandDir]);
      assert.strictEqual(res.status, 34, `Expected 34, got ${res.status}: ${res.stderr}`);
      assert.ok((res.stderr + res.stdout).includes('CANDIDATE_ZIP_TAMPERED'));
      return { exitCode: res.status, output: sanitizeOutput(res.stderr) };
    });

    await test('B10', 'Option [5] (collision) unconditionally disabled regardless of port state (exit 42)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b10_root');
      fs.mkdirSync(uatRoot, { recursive: true });
      const res = runPsFile(['-Action', 'launch', '-Target', 'collision', '-UatRootOverride', uatRoot]);
      assert.strictEqual(res.status, 42, `Expected 42, got ${res.status}: ${res.stderr}`);
      assert.ok((res.stderr + res.stdout).includes('OPTION_5_PERMANENTLY_DISABLED_FOR_UI_KIT'));
      return { exitCode: res.status, output: sanitizeOutput(res.stderr) };
    });

    await test('B11', 'Extension launch fails closed with COMPANION_ISOLATION_NOT_PROVEN before starting Chrome (exit 43)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b11_root');
      fs.mkdirSync(uatRoot, { recursive: true });
      const res = runPsFile(['-Action', 'launch', '-Target', 'gmaps', '-UatRootOverride', uatRoot]);
      assert.strictEqual(res.status, 43, `Expected 43, got ${res.status}: ${res.stderr}`);
      assert.ok((res.stderr + res.stdout).includes('COMPANION_ISOLATION_NOT_PROVEN'));
      // Verify unique nonce session directory was created and cleanly removable by cleanup
      const sessList = fs.readdirSync(path.join(uatRoot, 'sessions'));
      assert.strictEqual(sessList.length, 1);
      assert.ok(sessList[0].startsWith('sess_'));
      const cleanRes = runPsFile(['-Action', 'cleanup', '-UatRootOverride', uatRoot]);
      assert.strictEqual(cleanRes.status, 0, `Cleanup failed (${cleanRes.status}): ${cleanRes.stderr}`);
      assert.strictEqual(fs.readdirSync(path.join(uatRoot, 'sessions')).length, 0);
      return { exitCode: res.status, cleanupExitCode: cleanRes.status };
    });

    await test('B12', 'OS ExecutionPolicy Restricted refuses script execution without bypass (BLOCKED_POLICY)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b12_root');
      fs.mkdirSync(uatRoot, { recursive: true });
      const res = runPsFile(['-Action', 'preflight', '-UatRootOverride', uatRoot], ['-ExecutionPolicy', 'Restricted']);
      assert.notStrictEqual(res.status, 0, 'Restricted policy MUST block execution');
      assert.ok(/running scripts is disabled|ExecutionPolicy|UnauthorizedAccess|PSSecurityException/i.test(res.stderr + res.stdout));
      return { exitCode: res.status, policyBlocked: true };
    });

    await test('B13', 'Ordinary host RemoteSigned policy preflight positive control passes without Bypass (exit 0)', async () => {
      const uatRoot = path.join(FIXTURE_ROOT, 'b13_root');
      fs.mkdirSync(uatRoot, { recursive: true });
      const res = runPsFile(['-Action', 'preflight', '-UatRootOverride', uatRoot]);
      assert.strictEqual(res.status, 0, `Expected 0, got ${res.status}: ${res.stderr}`);
      assert.ok(res.stdout.includes('PREFLIGHT_OK'));
      return { exitCode: res.status };
    });
  } finally {
    try { fs.rmSync(FIXTURE_ROOT, { recursive: true, force: true }); } catch (_) {}
  }

  console.log(`\n=== SUMMARY: ${passed}/${passed + failed} passed, ${failed} failed ===`);
  process.exit(failed === 0 ? 0 : 1);
})();
