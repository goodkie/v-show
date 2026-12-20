param(
  [string]$OutDir = "",
  [string]$NodeExePath = "",
  [string]$GMapsExtDir = "",
  [string]$BingMapsExtDir = "",
  [string]$CrawlerExtDir = "",
  [string]$BizFinderExtDir = ""
)
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $repoRoot "dist_v71" }
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

$gitFull = (git -C $repoRoot rev-parse HEAD).Trim()
$gitShort = (git -C $repoRoot rev-parse --short=8 HEAD).Trim()
if (-not $NodeExePath) {
  $NodeExePath = (Get-Command node).Source
}
if (-not (Test-Path $NodeExePath)) { throw "NODE_EXE_NOT_FOUND: $NodeExePath" }

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw "DOTNET_CSC_NOT_FOUND: $csc" }

$stageDir = Join-Path $env:TEMP ("xpider_v71_stage_" + $gitShort + "_" + [guid]::NewGuid().ToString("N").Substring(0,8))
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

try {
  Write-Output "[BUILD] Staging clean XPIDER V7.1.0 payload from commit $gitShort..."

  # 1. Bundled portable x64 Node.js runtime (zero system Node dependency on clean PCs)
  $rtDir = Join-Path $stageDir "runtime"
  New-Item -ItemType Directory -Path $rtDir -Force | Out-Null
  Copy-Item -Path $NodeExePath -Destination (Join-Path $rtDir "node.exe") -Force
  $nodeVer = (& (Join-Path $rtDir "node.exe") -v).Trim()

  # 2. Copy companion, extension, and owner-extension-test-site cleanly (zero state/secrets/git/nested dirs)
  foreach ($sub in @("companion", "extension", "owner-extension-test-site")) {
    $src = Join-Path $repoRoot $sub
    if (-not (Test-Path $src)) { continue }
    $dst = Join-Path $stageDir $sub
    New-Item -ItemType Directory -Path $dst -Force | Out-Null
    $rc = Start-Process -FilePath "robocopy.exe" -ArgumentList @(
      $src, $dst, "/E",
      "/XD", ".git", "state", "logs", "tmp", "XPIDER_*", "unsubscribe-worker",
      "/XF", "COMMIT_PROVENANCE.txt", "egress_pool_config.json", ".control_token", ".private_egress_transaction.json", ".watchdog.lock", ".relay.lock", "privacy_relay.log", ".local_credentials*", ".resend_*", ".ai_copy_*", ".email_*", ".gmail_*", ".suppressed_*", ".unsubscribe_*", "*.dpapi*", "*.log", "*.tmp",
      "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS"
    ) -Wait -PassThru -NoNewWindow
    if ($rc.ExitCode -ge 8) { throw "robocopy failed for $sub (exit=$($rc.ExitCode))" }
  }

  # 3. Verify pinned Extension ID manifest key (392 chars -> ldlijlaccfeelfdhgnjbibniocefckjj)
  $mfPath = Join-Path $stageDir "extension\manifest.json"
  $mf = Get-Content $mfPath -Raw | ConvertFrom-Json
  if (-not $mf.key -or $mf.key.Length -ne 392) {
    throw "PINNED_EXTENSION_KEY_INVALID: len=$($mf.key.Length)"
  }

  # 4. Write install-relative .bat helpers using strictly %~dp0runtime\node.exe (never E:\... or system node)
  Set-Content -Path (Join-Path $stageDir "START_EMAIL_TEST_SIDECAR.bat") -Encoding ASCII -Value @"
@echo off
"%~dp0runtime\node.exe" "%~dp0companion\email-test-sidecar-cli.js"
"@
  Set-Content -Path (Join-Path $stageDir "STOP_EMAIL_TEST_SIDECAR.bat") -Encoding ASCII -Value @"
@echo off
"%~dp0runtime\node.exe" "%~dp0companion\email-test-sidecar-stop.js"
"@
  Set-Content -Path (Join-Path $stageDir "CHECK_EMAIL_TEST_SIDECAR.bat") -Encoding ASCII -Value @"
@echo off
"%~dp0runtime\node.exe" "%~dp0companion\email-test-sidecar-status.js"
"@
  Set-Content -Path (Join-Path $stageDir "UNINSTALL_XPIDER.bat") -Encoding ASCII -Value @"
@echo off
"%~dp0XPIDER_UNINSTALL.exe" --uninstall --retain-data
"@

  # 5. Write provenance & honest Windows install README (zero secrets)
  $suiteBundled = [bool]($GMapsExtDir -and $BingMapsExtDir -and $CrawlerExtDir -and $BizFinderExtDir)
  $builtAtUtcIso = (Get-Date).ToUniversalTime().ToString("o")
  $extBuildMeta = @{
    app = "XPIDER AutoForm Sender Pro"
    packageVersion = "7.1.0"
    rcLabel = "RC63"
    manifestVersion = $mf.version
    commitShort = $gitShort
    commitFull = $gitFull
    builtAtUtc = $builtAtUtcIso
  } | ConvertTo-Json -Depth 3
  [System.IO.File]::WriteAllText((Join-Path $stageDir "extension\build-meta.json"), $extBuildMeta + "`n", (New-Object System.Text.UTF8Encoding $false))
  $extBuildMetaJs = "/* XPIDER Build Metadata — auto-stamped at build time (zero secrets) */`nglobalThis.XPIDER_BUILD_META = Object.freeze(" + $extBuildMeta + ");`n"
  [System.IO.File]::WriteAllText((Join-Path $stageDir "extension\build-meta.js"), $extBuildMetaJs, (New-Object System.Text.UTF8Encoding $false))

  # 5a. [RC56] Optional Clean Public All-5 Suite bundling (ZERO personal secrets / ZERO DPAPI!)
  # Enables real-time 1-click GitHub auto-updates for ALL 5 apps (AutoForm + GMaps + BingMaps + Crawler + BizFinder)
  # while preserving 100% of every PC's local credentials/API keys/OAuth vaults.
  if ($suiteBundled) {
    Write-Output "[BUILD] Staging clean All-5 Suite extensions (01..05, ZERO secrets) for real-time GitHub updates..."
    $suiteRoot = Join-Path $stageDir "extensions_suite"
    New-Item -ItemType Directory -Path $suiteRoot -Force | Out-Null
    $autoFormSuiteDir = Join-Path $suiteRoot "01_XPIDER_AutoForm_Sender_Pro"
    $rcAf = Start-Process -FilePath "robocopy.exe" -ArgumentList @(
      (Join-Path $stageDir "extension"), $autoFormSuiteDir, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS"
    ) -Wait -PassThru -NoNewWindow
    if ($rcAf.ExitCode -ge 8) { throw "robocopy failed for 01_XPIDER_AutoForm_Sender_Pro" }

    $patcherJs = Join-Path $repoRoot "scripts\patch_sibling_coop_proxy.js"
    $nodePortable = Join-Path $rtDir "node.exe"
    $siblings = @(
      @{ Role = "gmaps";     Folder = "02_XPIDER_GMaps_Business_Finder";      Src = $GMapsExtDir },
      @{ Role = "bingmaps";  Folder = "03_XPIDER_BingMaps_Business_Finder";   Src = $BingMapsExtDir },
      @{ Role = "crawler";   Folder = "04_XPIDER_LocalBusiness_Data_Crawler"; Src = $CrawlerExtDir },
      @{ Role = "bizfinder"; Folder = "05_XPIDER_BizFinder_Pro";              Src = $BizFinderExtDir }
    )
    foreach ($s in $siblings) {
      $dstExt = Join-Path $suiteRoot $s.Folder
      $patchOut = (& $nodePortable $patcherJs --role $s.Role --source $s.Src --target $dstExt --suite-version "v7.1.0-rc63" --rc-label "RC63" --commit-short $gitShort --enforce-min-version) | Out-String
      if ($LASTEXITCODE -ne 0) { throw "PUBLIC_SUITE_PATCH_FAILED role=$($s.Role) exit=$LASTEXITCODE out=$patchOut" }
      Write-Output $patchOut.Trim()
      if ($s.Role -eq "bingmaps" -and (($patchOut -notmatch "bingMoveTimeout=true") -or ($patchOut -notmatch "bingStability=true") -or ($patchOut -notmatch "bingSessionExport=true") -or ($patchOut -notmatch "obstacleEscape=true") -or ($patchOut -notmatch "geoNav=true") -or ($patchOut -notmatch "zoomLock=true"))) {
        throw "BINGMAPS_RC63_PATCH_MISSING: $patchOut"
      }
      if ($s.Role -eq "gmaps" -and (($patchOut -notmatch "gmapsEngine=true") -or ($patchOut -notmatch "gmapsSessionExport=true") -or ($patchOut -notmatch "gmapsNetTap=true") -or ($patchOut -notmatch "obstacleEscape=true") -or ($patchOut -notmatch "geoNav=true") -or ($patchOut -notmatch "zoomLock=true"))) {
        throw "GMAPS_RC63_PATCH_MISSING: $patchOut"
      }
    }
  }

  $prov = @{
    app = if ($suiteBundled) { "XPIDER All-5 Hybrid Proxy Suite (Public Clean)" } else { "XPIDER AutoForm Sender Pro" }
    packageVersion = if ($suiteBundled) { "7.1.0-all5" } else { "7.1.0" }
    rcLabel = "RC63"
    manifestVersion = $mf.version
    pinnedExtensionId = "ldlijlaccfeelfdhgnjbibniocefckjj"
    suiteBundled = $suiteBundled
    personalSeedBundled = $false
    commitFull = $gitFull
    commitShort = $gitShort
    bundledNodeVersion = $nodeVer
    signingStatus = "UNSIGNED"
    builtAtUtc = $builtAtUtcIso
  } | ConvertTo-Json -Depth 4
  [System.IO.File]::WriteAllText((Join-Path $stageDir "RELEASE_PROVENANCE.json"), $prov + "`n", (New-Object System.Text.UTF8Encoding $false))

  $readme = @"
XPIDER AutoForm Sender Pro v7.1.0 — Windows 10/11 x64 Universal Package (UNSIGNED)
==================================================================================
Commit: $gitShort ($gitFull)
Bundled Node.js Runtime: $nodeVer (runtime\node.exe — no pre-installed Node.js required)
Pinned Extension ID: ldlijlaccfeelfdhgnjbibniocefckjj
Code Signing Status: UNSIGNED (no code-signing certificate bundled)

1. INSTALL & BROWSER ACTIVATION (NO SECURE PREFERENCES TAMPERING)
   - Run XPIDER_V7.1.0_SETUP_${gitShort}.exe (per-user install to %LOCALAPPDATA%\XPIDER\App, zero admin required).
   - Native Messaging Hosts (com.xpider.email_sidecar & com.xpider.privacy_relay) are registered in HKCU
     pointing to %LOCALAPPDATA%\XPIDER\App\runtime\node.exe.
   - Open chrome://extensions or edge://extensions -> enable Developer Mode -> click "Load unpacked" ->
     select %LOCALAPPDATA%\XPIDER\App\extension (pinned ID ldlijlaccfeelfdhgnjbibniocefckjj preserved).
   - When upgrading from V7.0, do NOT delete the existing extension; load the new folder directly to retain ID/data.

2. DURABLE DATA & NEW PC DPAPI RE-PROVISIONING
   - Durable user data (consent ledger, suppression list, outbox, campaign history, DPAPI secrets) lives in
     %LOCALAPPDATA%\XPIDER\Sidecar and is preserved across upgrades and uninstalls (--retain-data default).
   - Because secrets are encrypted with Windows DPAPI (CurrentUser scope), a new PC cannot decrypt another PC's
     DPAPI vault; re-enter Resend API key / Google OAuth Client ID and re-authorize Gmail accounts on a new PC.

3. GMAIL SENDER COMPLIANCE NOTICE
   - Uses official Google OAuth 2.0 PKCE flow with minimum mail scope (gmail.send).
   - GMAIL_API_ACCEPTED means Google API accepted the request — NOT delivered, inbox, or opened.
   - Per-account and aggregate domain rolling-24h caps + 401/403/429 errors PAUSE the entire campaign;
     XPIDER never hops accounts to bypass limits or provider restrictions.
"@
  [System.IO.File]::WriteAllText((Join-Path $stageDir "README_INSTALL_WINDOWS.txt"), $readme, (New-Object System.Text.UTF8Encoding $false))

  # 5b. Bundle comprehensive Korean Installation & Complete User Manual (.html + .md) at package root (fail-closed)
  $guideMd = Join-Path $repoRoot "docs\XPIDER_V7.1.0_설치방법_및_총사용법_가이드.md"
  $guideHtml = Join-Path $repoRoot "docs\XPIDER_V7.1.0_설치방법_및_총사용법_가이드.html"
  foreach ($gf in @($guideMd, $guideHtml)) {
    if (-not (Test-Path $gf)) { throw "Required user guide missing: $gf" }
    Copy-Item -Path $gf -Destination (Join-Path $stageDir (Split-Path -Leaf $gf)) -Force
  }

  # 6. Strict leak & path audit across all staged text files BEFORE zipping/compiling!
  Write-Output "[AUDIT] Scanning staged payload for hardcoded workspace paths and secrets..."
  if (Test-Path (Join-Path $stageDir "XPIDER_PERSONAL_SEED.bin")) {
    throw "PERSONAL_SEED_FORBIDDEN_IN_PUBLIC_BUILD"
  }
  $scanFiles = Get-ChildItem $stageDir -Recurse -File | Where-Object { $_.Extension -in @(".js",".json",".html",".css",".bat",".txt",".md") -and $_.FullName -notmatch "node_modules" }
  foreach ($f in $scanFiles) {
    $txt = Get-Content $f.FullName -Raw -ErrorAction SilentlyContinue
    if (-not $txt) { continue }
    if ($txt -match 'E:\\vivpr\\ai\\extension-form-sender|E:/vivpr/ai/extension-form-sender|C:\\Users\\oPus') {
      throw "HARDCODED_WORKSPACE_PATH_DETECTED: $($f.FullName)"
    }
    if ($txt -cmatch '\bre_[A-Za-z0-9_]{16,}|\bwhsec_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{24,}|ya29\.[A-Za-z0-9._-]{16,}|GOCSPX-[A-Za-z0-9_-]{16,}|\bghp_[A-Za-z0-9]{20,}|\bdop_v1_[A-Za-z0-9]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----') {
      throw "SECRET_DETECTED_IN_PAYLOAD: $($f.FullName)"
    }
  }
  Write-Output "[AUDIT] PAYLOAD_CLEAN (0 workspace paths, 0 secrets)"

  # 7. Create portable ZIP & embedded payload ZIP
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $portableZip = Join-Path $OutDir "XPIDER_V7.1.0_PORTABLE_${gitShort}.zip"
  $payloadZip = Join-Path $stageDir "XPIDER_PAYLOAD.zip"
  if (Test-Path $portableZip) { Remove-Item $portableZip -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $portableZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
  Copy-Item $portableZip $payloadZip -Force

  # 8. Compile native Windows self-extracting installer EXE via .NET Framework csc.exe (UNSIGNED)
  $setupExe = Join-Path $OutDir "XPIDER_V7.1.0_SETUP_${gitShort}.exe"
  if (Test-Path $setupExe) { Remove-Item $setupExe -Force }
  $csSource = Join-Path $repoRoot "installer\XpiderSetup.cs"
  $icoPath = Join-Path $repoRoot "installer\xpider.ico"
  $cscIconArgs = @()
  if (Test-Path -LiteralPath $icoPath) { $cscIconArgs += "/win32icon:$icoPath" }
  Write-Output "[COMPILE] Building $setupExe (UNSIGNED, embedding XPIDER_PAYLOAD.zip)..."
  & $csc /nologo /target:winexe /platform:x64 /optimize+ @cscIconArgs `
    /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
    /res:"$payloadZip,XPIDER_PAYLOAD.zip" `
    /out:"$setupExe" `
    "$csSource"
  if ($LASTEXITCODE -ne 0) { throw "CSC_COMPILE_FAILED (exit=$LASTEXITCODE)" }

  $exeInfo = Get-Item $setupExe
  $exeSha = (Get-FileHash $setupExe -Algorithm SHA256).Hash.ToLowerInvariant()
  $zipInfo = Get-Item $portableZip
  $zipSha = (Get-FileHash $portableZip -Algorithm SHA256).Hash.ToLowerInvariant()

  $shaTxt = @"
$exeSha  XPIDER_V7.1.0_SETUP_${gitShort}.exe
$zipSha  XPIDER_V7.1.0_PORTABLE_${gitShort}.zip
"@
  $shaFile = Join-Path $OutDir "XPIDER_V7.1.0_${gitShort}.sha256.txt"
  [System.IO.File]::WriteAllText($shaFile, $shaTxt, (New-Object System.Text.UTF8Encoding $false))

  # 9. Build Public Clean All-in-One Bundle ZIP (Setup EXE + Portable ZIP + SHA256 + Full Korean Guides .html/.md)
  $bundleStage = Join-Path $env:TEMP ("xpider_v71_allinone_" + $gitShort + "_" + [guid]::NewGuid().ToString("N").Substring(0,8))
  New-Item -ItemType Directory -Path $bundleStage -Force | Out-Null
  try {
    Copy-Item -Path $setupExe -Destination (Join-Path $bundleStage (Split-Path -Leaf $setupExe)) -Force
    Copy-Item -Path $portableZip -Destination (Join-Path $bundleStage (Split-Path -Leaf $portableZip)) -Force
    Copy-Item -Path $shaFile -Destination (Join-Path $bundleStage (Split-Path -Leaf $shaFile)) -Force
    Copy-Item -Path (Join-Path $stageDir "README_INSTALL_WINDOWS.txt") -Destination (Join-Path $bundleStage "README_INSTALL_WINDOWS.txt") -Force
    foreach ($gf in @($guideMd, $guideHtml)) {
      if (Test-Path $gf) { Copy-Item -Path $gf -Destination (Join-Path $bundleStage (Split-Path -Leaf $gf)) -Force }
    }
    $allInOneZip = Join-Path $OutDir "XPIDER_V7.1.0_ALL_IN_ONE_BUNDLE_${gitShort}.zip"
    if (Test-Path $allInOneZip) { Remove-Item $allInOneZip -Force }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($bundleStage, $allInOneZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
  } finally {
    if (Test-Path $bundleStage) { Remove-Item -Recurse -Force $bundleStage -ErrorAction SilentlyContinue }
  }
  $aioInfo = Get-Item $allInOneZip
  $aioSha = (Get-FileHash $allInOneZip -Algorithm SHA256).Hash.ToLowerInvariant()
  # Update outer SHA256 manifest to cover Setup EXE, Portable ZIP, and All-in-One Bundle ZIP
  $shaTxtAll = @"
$exeSha  XPIDER_V7.1.0_SETUP_${gitShort}.exe
$zipSha  XPIDER_V7.1.0_PORTABLE_${gitShort}.zip
$aioSha  XPIDER_V7.1.0_ALL_IN_ONE_BUNDLE_${gitShort}.zip
"@
  [System.IO.File]::WriteAllText($shaFile, $shaTxtAll, (New-Object System.Text.UTF8Encoding $false))

  Write-Output "SETUP_EXE=$setupExe"
  Write-Output "SETUP_EXE_BYTES=$($exeInfo.Length)"
  Write-Output "SETUP_EXE_SHA256=$exeSha"
  Write-Output "PORTABLE_ZIP=$portableZip"
  Write-Output "PORTABLE_ZIP_BYTES=$($zipInfo.Length)"
  Write-Output "PORTABLE_ZIP_SHA256=$zipSha"
  Write-Output "ALL_IN_ONE_ZIP=$allInOneZip"
  Write-Output "ALL_IN_ONE_ZIP_BYTES=$($aioInfo.Length)"
  Write-Output "ALL_IN_ONE_ZIP_SHA256=$aioSha"
  Write-Output "SHA256_FILE=$shaFile"
  Write-Output "SUITE_BUNDLED=$suiteBundled"
  Write-Output "SIGNING_STATUS=UNSIGNED"
  Write-Output "BUNDLED_NODE_VERSION=$nodeVer"
} finally {
  if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir -ErrorAction SilentlyContinue }
}
