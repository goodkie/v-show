param(
  [string]$OutDir = "",
  [string]$SourceStateDir = "",
  [string]$SourcePrivacyDir = "",
  [string]$NodeExePath = "",
  [Parameter(Mandatory = $true)][string]$GMapsExtDir,
  [Parameter(Mandatory = $true)][string]$BingMapsExtDir,
  [Parameter(Mandatory = $true)][string]$CrawlerExtDir,
  [Parameter(Mandatory = $true)][string]$BizFinderExtDir
)
$ErrorActionPreference = "Stop"

# ======================================================================================
# XPIDER ALL-5 SUITE LOCAL-ONLY PERSONAL UNIFIED INSTALLER BUILDER
# STRICTLY LOCAL_PRIVATE_ONLY — NEVER COMMIT OR UPLOAD OUTPUTS TO GITHUB!
# ======================================================================================
# Builds a single 1-click Windows installer (.exe) + New-PC ZIP bundling:
#   - Portable Node.js runtime + RC30 Companion Privacy Relay (5-ID CORS) + Email Sidecar
#   - Owner's personal settings + re-sealable Windows DPAPI vaults (Decodo + Gmail OAuth)
#   - Native Messaging Host `com.xpider.privacy_relay.json` authorizing ALL 5 pinned IDs
#   - All 5 extensions cleanly patched with Hybrid Mode A+B Cooperative Proxy Bridge:
#       01_XPIDER_AutoForm_Sender_Pro       (ldlijlaccfeelfdhgnjbibniocefckjj) [Master]
#       02_XPIDER_GMaps_Business_Finder     (cpfhndadffgodcbbckeanecgmcflelji)
#       03_XPIDER_BingMaps_Business_Finder  (pklbchfpmnlhiboaalfccngnlginjcfb)
#       04_XPIDER_LocalBusiness_Data_Crawler(jaapjbjgkmmghkacgpebbjjhhknopaop)
#       05_XPIDER_BizFinder_Pro             (bmblbofjlnicclobmkneinmlndfomcph)
# Original sibling dev folders are read STRICTLY READ-ONLY and never mutated.
# ======================================================================================

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $env:LOCALAPPDATA "XPIDER\LOCAL_PRIVATE_ONLY" }
if (-not $SourceStateDir) { $SourceStateDir = Join-Path $env:LOCALAPPDATA "XPIDER\Sidecar" }
if (-not $SourcePrivacyDir) { $SourcePrivacyDir = Join-Path $env:LOCALAPPDATA "XPIDER_Privacy_Relay" }
if (-not (Test-Path -LiteralPath $SourceStateDir)) { throw "SOURCE_STATE_DIR_NOT_FOUND: $SourceStateDir" }
if (-not $NodeExePath) { $NodeExePath = (Get-Command node).Source }
if (-not (Test-Path -LiteralPath $NodeExePath)) { throw "NODE_EXE_NOT_FOUND: $NodeExePath" }

function Compare-DottedVersion([string]$a, [string]$b) {
  $pa = ($a.Trim() -split '\.') | ForEach-Object { [int]($_ -replace '[^0-9]', '') }
  $pb = ($b.Trim() -split '\.') | ForEach-Object { [int]($_ -replace '[^0-9]', '') }
  $len = [Math]::Max($pa.Count, $pb.Count)
  for ($i = 0; $i -lt $len; $i++) {
    $va = if ($i -lt $pa.Count) { $pa[$i] } else { 0 }
    $vb = if ($i -lt $pb.Count) { $pb[$i] } else { 0 }
    if ($va -gt $vb) { return 1 }
    if ($va -lt $vb) { return -1 }
  }
  return 0
}

foreach ($pair in @(
  @{ Name = "GMaps";     Path = $GMapsExtDir;     MinVer = "1.1.74" },
  @{ Name = "BingMaps";  Path = $BingMapsExtDir;  MinVer = "1.2.5.1" },
  @{ Name = "Crawler";   Path = $CrawlerExtDir;   MinVer = "1.2.68" },
  @{ Name = "BizFinder"; Path = $BizFinderExtDir; MinVer = "3.3.0" }
)) {
  $mfFile = Join-Path $pair.Path "manifest.json"
  if (-not (Test-Path -LiteralPath $mfFile)) {
    throw "SIBLING_MANIFEST_NOT_FOUND ($($pair.Name)): $($pair.Path)"
  }
  $rawMf = [System.IO.File]::ReadAllText($mfFile, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF)
  $mfObj = $rawMf | ConvertFrom-Json
  $curVer = [string]$mfObj.version
  if ((Compare-DottedVersion $curVer $pair.MinVer) -lt 0) {
    throw "SIBLING_VERSION_TOO_OLD ($($pair.Name)): found v$curVer at '$($pair.Path)', minimum required v$($pair.MinVer)"
  }
}

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $csc)) { throw "DOTNET_CSC_NOT_FOUND: $csc" }

New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

$gitFull = (git -C $repoRoot rev-parse HEAD).Trim()
$gitShort = (git -C $repoRoot rev-parse --short=8 HEAD).Trim()
$uid = [guid]::NewGuid().ToString("N").Substring(0, 8)
$stageDir = Join-Path $env:TEMP ("xpider_all5_suite_stage_" + $gitShort + "_" + $uid)
$seedTmp = Join-Path $env:TEMP ("xpider_all5_personal_seed_" + $uid + ".bin")
$payloadZip = Join-Path $env:TEMP ("xpider_all5_payload_" + $uid + ".zip")
$newPcStage = Join-Path $env:TEMP ("xpider_all5_newpc_" + $uid)
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

try {
  Write-Output "[ALL5-SUITE-BUILD] Staging XPIDER All-5 Hybrid Suite from commit $gitShort..."

  # 1. Bundled portable Node.js runtime
  $rtDir = Join-Path $stageDir "runtime"
  New-Item -ItemType Directory -Path $rtDir -Force | Out-Null
  Copy-Item -LiteralPath $NodeExePath -Destination (Join-Path $rtDir "node.exe") -Force
  $nodeExe = Join-Path $rtDir "node.exe"
  $nodeVer = (& $nodeExe -v).Trim()

  # 2. Copy clean AutoForm app payload (companion, extension, owner-extension-test-site)
  foreach ($sub in @("companion", "extension", "owner-extension-test-site")) {
    $src = Join-Path $repoRoot $sub
    if (-not (Test-Path -LiteralPath $src)) { continue }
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

  # 2b. Stamp live build-meta.json into staged AutoForm extension before mirroring to extensions_suite\01
  $extManifestObj = Get-Content -Raw -Encoding UTF8 (Join-Path $stageDir "extension\manifest.json") | ConvertFrom-Json
  $builtAtIso = (Get-Date).ToUniversalTime().ToString("o")
  $buildMetaJson = @{
    app = "XPIDER AutoForm Sender Pro"
    packageVersion = "7.1.0"
    rcLabel = "RC63"
    manifestVersion = [string]$extManifestObj.version
    commitShort = $gitShort
    commitFull = $gitFull
    builtAtUtc = $builtAtIso
  } | ConvertTo-Json -Depth 3
  [System.IO.File]::WriteAllText((Join-Path $stageDir "extension\build-meta.json"), $buildMetaJson + "`n", (New-Object System.Text.UTF8Encoding $false))
  $buildMetaJs = "/* XPIDER Build Metadata — auto-stamped at build time (zero secrets) */`nglobalThis.XPIDER_BUILD_META = Object.freeze(" + $buildMetaJson + ");`n"
  [System.IO.File]::WriteAllText((Join-Path $stageDir "extension\build-meta.js"), $buildMetaJs, (New-Object System.Text.UTF8Encoding $false))

  # 3. Build extensions_suite\01..05 (AutoForm Master + 4 hybrid-patched siblings, strictly non-destructive)
  $suiteRoot = Join-Path $stageDir "extensions_suite"
  New-Item -ItemType Directory -Path $suiteRoot -Force | Out-Null

  # 01 AutoForm Master (exact mirror of stageDir\extension)
  $autoFormSuiteDir = Join-Path $suiteRoot "01_XPIDER_AutoForm_Sender_Pro"
  $rcAf = Start-Process -FilePath "robocopy.exe" -ArgumentList @(
    (Join-Path $stageDir "extension"), $autoFormSuiteDir, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS"
  ) -Wait -PassThru -NoNewWindow
  if ($rcAf.ExitCode -ge 8) { throw "robocopy failed for 01_XPIDER_AutoForm_Sender_Pro" }

  # 02..05 Patched Sibling Extensions via patch_sibling_coop_proxy.js
  $patcherJs = Join-Path $repoRoot "scripts\patch_sibling_coop_proxy.js"
  $siblings = @(
    @{ Role = "gmaps";     Folder = "02_XPIDER_GMaps_Business_Finder";      Src = $GMapsExtDir },
    @{ Role = "bingmaps";  Folder = "03_XPIDER_BingMaps_Business_Finder";   Src = $BingMapsExtDir },
    @{ Role = "crawler";   Folder = "04_XPIDER_LocalBusiness_Data_Crawler"; Src = $CrawlerExtDir },
    @{ Role = "bizfinder"; Folder = "05_XPIDER_BizFinder_Pro";              Src = $BizFinderExtDir }
  )
  foreach ($s in $siblings) {
    $dstExt = Join-Path $suiteRoot $s.Folder
    $patchOut = (& $nodeExe $patcherJs --role $s.Role --source $s.Src --target $dstExt --suite-version "v7.1.0-rc63" --rc-label "RC63" --commit-short $gitShort --enforce-min-version) | Out-String
    if ($LASTEXITCODE -ne 0) { throw "PATCH_SIBLING_FAILED role=$($s.Role) exit=$LASTEXITCODE out=$patchOut" }
    Write-Output $patchOut.Trim()
    if ($s.Role -eq "bingmaps" -and (($patchOut -notmatch "bingMoveTimeout=true") -or ($patchOut -notmatch "bingStability=true") -or ($patchOut -notmatch "bingSessionExport=true") -or ($patchOut -notmatch "obstacleEscape=true") -or ($patchOut -notmatch "geoNav=true") -or ($patchOut -notmatch "zoomLock=true"))) {
      throw "BINGMAPS_RC63_PATCH_MISSING: $patchOut"
    }
    if ($s.Role -eq "gmaps" -and (($patchOut -notmatch "gmapsEngine=true") -or ($patchOut -notmatch "gmapsSessionExport=true") -or ($patchOut -notmatch "gmapsNetTap=true") -or ($patchOut -notmatch "obstacleEscape=true") -or ($patchOut -notmatch "geoNav=true") -or ($patchOut -notmatch "zoomLock=true"))) {
      throw "GMAPS_RC63_PATCH_MISSING: $patchOut"
    }
  }

  # 4. Pack Owner's Personal Seed (Sidecar + Privacy Relay + Decodo & Gmail DPAPI vaults)
  Write-Output "[ALL5-SUITE-BUILD] Packing personal seed from $SourceStateDir & $SourcePrivacyDir..."
  $packArgs = @(
    (Join-Path $stageDir "companion\xpider-personal-migration.js"),
    "--pack-seed",
    "--source-state-dir", $SourceStateDir,
    "--out", $seedTmp
  )
  if ($SourcePrivacyDir -and (Test-Path -LiteralPath $SourcePrivacyDir)) {
    $packArgs += @("--source-privacy-dir", $SourcePrivacyDir)
  }
  & $nodeExe @packArgs
  if ($LASTEXITCODE -ne 0) { throw "PACK_PERSONAL_SEED_FAILED exit=$LASTEXITCODE" }

  # 5. Write helpers, guides & provenance
  Set-Content -Path (Join-Path $stageDir "START_EMAIL_TEST_SIDECAR.bat") -Encoding ASCII -Value "@echo off`r`n`"%~dp0runtime\node.exe`" `"%~dp0companion\email-test-sidecar-cli.js`"`r`n"
  Set-Content -Path (Join-Path $stageDir "STOP_EMAIL_TEST_SIDECAR.bat") -Encoding ASCII -Value "@echo off`r`n`"%~dp0runtime\node.exe`" `"%~dp0companion\email-test-sidecar-stop.js`"`r`n"
  Set-Content -Path (Join-Path $stageDir "CHECK_EMAIL_TEST_SIDECAR.bat") -Encoding ASCII -Value "@echo off`r`n`"%~dp0runtime\node.exe`" `"%~dp0companion\email-test-sidecar-status.js`"`r`n"
  Set-Content -Path (Join-Path $stageDir "UNINSTALL_XPIDER.bat") -Encoding ASCII -Value "@echo off`r`n`"%~dp0XPIDER_UNINSTALL.exe`" --uninstall --retain-data`r`n"

  foreach ($relDoc in @(
    "docs\XPIDER_ALL5_SUITE_통합설치_가이드.md",
    "docs\XPIDER_MULTI_EXTENSION_PROXY_COOP_GUIDE.md",
    "docs\XPIDER_V7.1.0_설치방법_및_총사용법_가이드.md",
    "docs\XPIDER_V7.1.0_설치방법_및_총사용법_가이드.html"
  )) {
    $docSrc = Join-Path $repoRoot $relDoc
    if (Test-Path -LiteralPath $docSrc) {
      Copy-Item -LiteralPath $docSrc -Destination (Join-Path $stageDir (Split-Path -Leaf $docSrc)) -Force
    }
  }

  $prov = @{
    app = "XPIDER All-5 Hybrid Proxy Suite Installer"
    packageVersion = "7.1.0-all5"
    rcLabel = "RC63"
    commitFull = $gitFull
    commitShort = $gitShort
    bundledNodeVersion = $nodeVer
    signingStatus = "UNSIGNED"
    personalSeedBundled = $true
    proxyArchitecture = "HYBRID_MASTER_FIRST_PLUS_FALLBACK_XPIDER_COOP_PROXY_V1"
    suiteExtensions = @(
      @{ folder = "01_XPIDER_AutoForm_Sender_Pro";        id = "ldlijlaccfeelfdhgnjbibniocefckjj"; role = "MASTER" },
      @{ folder = "02_XPIDER_GMaps_Business_Finder";      id = "cpfhndadffgodcbbckeanecgmcflelji"; role = "FOLLOWER_FALLBACK" },
      @{ folder = "03_XPIDER_BingMaps_Business_Finder";   id = "pklbchfpmnlhiboaalfccngnlginjcfb"; role = "FOLLOWER_FALLBACK" },
      @{ folder = "04_XPIDER_LocalBusiness_Data_Crawler"; id = "jaapjbjgkmmghkacgpebbjjhhknopaop"; role = "FOLLOWER_FALLBACK" },
      @{ folder = "05_XPIDER_BizFinder_Pro";              id = "bmblbofjlnicclobmkneinmlndfomcph"; role = "FOLLOWER_FALLBACK" }
    )
    distributionScope = "LOCAL_PRIVATE_ONLY_DO_NOT_UPLOAD_TO_GITHUB"
    builtAtUtc = (Get-Date).ToUniversalTime().ToString("o")
  } | ConvertTo-Json -Depth 5
  [System.IO.File]::WriteAllText((Join-Path $stageDir "RELEASE_PROVENANCE.json"), $prov + "`n", (New-Object System.Text.UTF8Encoding $false))

  # 6. Create payload ZIP and compile single-file All-5 Personal Installer EXE
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  if (Test-Path -LiteralPath $payloadZip) { Remove-Item -LiteralPath $payloadZip -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  $suiteExe = Join-Path $OutDir "XPIDER_SUITE_ALL5_PERSONAL_LOCAL_ONLY_${gitShort}.exe"
  if (Test-Path -LiteralPath $suiteExe) { Remove-Item -LiteralPath $suiteExe -Force }
  $csSource = Join-Path $repoRoot "installer\XpiderSetup.cs"
  $icoPath = Join-Path $repoRoot "installer\xpider.ico"
  $cscIconArgs = @()
  if (Test-Path -LiteralPath $icoPath) { $cscIconArgs += "/win32icon:$icoPath" }
  Write-Output "[COMPILE] Building All-5 Suite Personal EXE: $suiteExe ..."
  & $csc /nologo /target:winexe /platform:x64 /optimize+ @cscIconArgs `
    /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
    /res:"$payloadZip,XPIDER_PAYLOAD.zip" `
    /res:"$seedTmp,XPIDER_PERSONAL_SEED.bin" `
    /out:"$suiteExe" `
    "$csSource"
  if ($LASTEXITCODE -ne 0) { throw "CSC_ALL5_COMPILE_FAILED exit=$LASTEXITCODE" }

  $exeInfo = Get-Item -LiteralPath $suiteExe
  $exeSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $suiteExe).Hash.ToLowerInvariant()

  # 7. Build ready-to-copy New-PC 1-Click All-5 Suite ZIP
  New-Item -ItemType Directory -Path $newPcStage -Force | Out-Null
  Copy-Item -LiteralPath $suiteExe -Destination (Join-Path $newPcStage (Split-Path -Leaf $suiteExe)) -Force
  foreach ($relDoc in @(
    "docs\XPIDER_ALL5_SUITE_통합설치_가이드.md",
    "docs\XPIDER_MULTI_EXTENSION_PROXY_COOP_GUIDE.md",
    "docs\GL_SFT1200_RESIDENTIAL_ROUTER_SETUP_GUIDE.md",
    "scripts\configure_independent_decodo.ps1"
  )) {
    $docSrc = Join-Path $repoRoot $relDoc
    if (Test-Path -LiteralPath $docSrc) {
      Copy-Item -LiteralPath $docSrc -Destination (Join-Path $newPcStage (Split-Path -Leaf $docSrc)) -Force
    }
  }

  $warnTxt = @"
================================================================================
[주의 — 본인 전용 5종 통합 로컬 패키지 · GitHub / 외부 업로드 절대 금지!]
================================================================================
이 패키지에는 대표님의 개인 API 키·Gmail OAuth·Decodo 계정/비번(DPAPI 자동 재봉인)과
하이브리드 프록시 충돌 방지(Mode A+B)가 적용된 5종 익스텐션 전체가 포함되어 있습니다:
  01_XPIDER_AutoForm_Sender_Pro        (ldlijlaccfeelfdhgnjbibniocefckjj) [마스터]
  02_XPIDER_GMaps_Business_Finder      (cpfhndadffgodcbbckeanecgmcflelji)
  03_XPIDER_BingMaps_Business_Finder   (pklbchfpmnlhiboaalfccngnlginjcfb)
  04_XPIDER_LocalBusiness_Data_Crawler (jaapjbjgkmmghkacgpebbjjhhknopaop)
  05_XPIDER_BizFinder_Pro              (bmblbofjlnicclobmkneinmlndfomcph)

[새 PC / 기존 PC 설치 방법]
1. 01_INSTALL_XPIDER_ALL5_SUITE.cmd (또는 EXE) 실행 -> [Install] 클릭!
   -> 공용 Privacy Relay + Decodo 계정/비번 + 5종 401 토큰 권한 + 5종 확장 폴더 일괄 설치!
2. Chrome -> chrome://extensions (개발자 모드 ON) -> [압축해제된 확장 로드]
   -> 자동으로 열린 %LOCALAPPDATA%\XPIDER\Extensions 안의 01~05 폴더 로드!
   (기존 구버전 확장 카드가 있다면 중복 방지를 위해 먼저 제거 후 01~05 로드 권장)
"@
  [System.IO.File]::WriteAllText((Join-Path $newPcStage "DO_NOT_UPLOAD_TO_GITHUB.txt"), $warnTxt, (New-Object System.Text.UTF8Encoding $false))

  $diagPs1 = @'
$ErrorActionPreference = 'Continue'
Write-Host "============================================================================" -ForegroundColor Cyan
Write-Host "  XPIDER 5종 스위트 실시간 프록시 자가 진단 (비밀번호/키 출력 없음)" -ForegroundColor Cyan
Write-Host "============================================================================" -ForegroundColor Cyan

$appDir = Join-Path $env:LOCALAPPDATA 'XPIDER\App'
$nodeExe = Join-Path $appDir 'runtime\node.exe'
$ensureJs = Join-Path $appDir 'companion\ensure_companion_service.js'
$nhPath = Join-Path $env:LOCALAPPDATA 'XPIDER\Sidecar\native_host\com.xpider.privacy_relay.json'
$privDir = Join-Path $env:LOCALAPPDATA 'XPIDER_Privacy_Relay'
$poolPath = Join-Path $privDir 'egress_pool_config.json'
$credPath = Join-Path $privDir '.local_credentials.json'

Write-Host "`n[1/5] 로컬 설정 및 5종 Native Host 점검..." -ForegroundColor Yellow
if (Test-Path -LiteralPath $poolPath) {
  $p = Get-Content -LiteralPath $poolPath -Raw | ConvertFrom-Json
  $rc = $p.residentialProxyConfig
  $hasU = [bool]($rc -and $rc.username -and $rc.username.Trim().Length -gt 0)
  Write-Host ("  egress_pool_config: resSelected={0}, host={1}:{2}, hasUsername={3}, physGate={4}" -f $p.residentialProxySelected, $rc.host, $rc.port, $hasU, ($p.physicalGate.enabled))
} else {
  Write-Host "  [경고] egress_pool_config.json 없음!" -ForegroundColor Red
}
if (Test-Path -LiteralPath $credPath) {
  $c = Get-Content -LiteralPath $credPath -Raw | ConvertFrom-Json
  $hasResCred = [bool]($c.'residential-upstream-primary' -or ($c.nodes -and $c.nodes.'residential-upstream-primary'))
  Write-Host ("  .local_credentials: hasResidentialDpapiCred={0}" -f $hasResCred)
} else {
  Write-Host "  [경고] .local_credentials.json 없음!" -ForegroundColor Red
}
if (Test-Path -LiteralPath $nhPath) {
  $nh = Get-Content -LiteralPath $nhPath -Raw | ConvertFrom-Json
  Write-Host ("  com.xpider.privacy_relay.json: allowed_origins={0}개" -f $nh.allowed_origins.Count)
} else {
  Write-Host "  [경고] Native Host 매니페스트 없음!" -ForegroundColor Red
}

Write-Host "`n[2/5] Privacy Relay(127.0.0.1:18989) 상태 확인..." -ForegroundColor Yellow
$h = $null
try {
  $h = Invoke-RestMethod -Uri 'http://127.0.0.1:18989/health' -TimeoutSec 3
} catch {
  Write-Host "  18989 미응답 -> 자동 기동(ensure_companion_service.js --force-restart) 시도..." -ForegroundColor Magenta
  if ((Test-Path -LiteralPath $nodeExe) -and (Test-Path -LiteralPath $ensureJs)) {
    & $nodeExe $ensureJs --force-restart
    Start-Sleep -Seconds 2
    try { $h = Invoke-RestMethod -Uri 'http://127.0.0.1:18989/health' -TimeoutSec 4 } catch {
      Write-Host ("  [실패] 기동 후에도 18989 응답 없음: {0}" -f $_.Exception.Message) -ForegroundColor Red
    }
  }
}
if ($h) {
  $color = if ($h.relayReady) { 'Green' } else { 'Red' }
  Write-Host ("  status={0} | relayReady={1} | lifecycle={2} | authMode={3} | dpapiDecryptOk={4} | pid={5}" -f $h.status, $h.relayReady, $h.lifecycleState, $h.residentialAuthMode, $h.residentialCredentialDecryptable, $h.pid) -ForegroundColor $color
  Write-Host ("  residentialStatus={0} | detail={1} | ip={2} | runtimeRoot={3}" -f $h.residentialProxy.status, $h.residentialProxy.detail, $h.residentialProxy.observedIpMasked, $h.runtimeRoot) -ForegroundColor $color
}

Write-Host "`n[3/5] 이 PC 인터넷 -> Decodo(us.decodo.com:10001) TCP 연결 점검..." -ForegroundColor Yellow
$tcp = Test-NetConnection -ComputerName us.decodo.com -Port 10001 -WarningAction SilentlyContinue
if ($tcp.TcpTestSucceeded) {
  Write-Host ("  [통과] us.decodo.com:10001 TCP 연결 성공 ({0})" -f $tcp.RemoteAddress) -ForegroundColor Green
} else {
  Write-Host "  [실패] 이 PC의 인터넷/방화벽이 us.decodo.com:10001 접속을 차단 중입니다!" -ForegroundColor Red
}

Write-Host "`n[4/5] 로컬 프록시(127.0.0.1:18988) 실제 HTTPS 통과 테스트..." -ForegroundColor Yellow
$curlOut = & curl.exe -sS --max-time 10 -x http://127.0.0.1:18988 "https://api.ipify.org?format=json" 2>&1
if ($LASTEXITCODE -eq 0 -and ($curlOut -match '\d+\.\d+\.\d+\.\d+')) {
  Write-Host ("  [통과] 127.0.0.1:18988 실통신 성공 -> {0}" -f ($curlOut -join ' ')) -ForegroundColor Green
} else {
  Write-Host ("  [실패] 127.0.0.1:18988 실통신 실패 (exit={0}): {1}" -f $LASTEXITCODE, ($curlOut -join ' ')) -ForegroundColor Red
}

Write-Host "`n[5/5] 5종 확장 폴더 존재 여부..." -ForegroundColor Yellow
$extRoot = Join-Path $env:LOCALAPPDATA 'XPIDER\Extensions'
if (Test-Path -LiteralPath $extRoot) {
  Get-ChildItem -LiteralPath $extRoot -Directory | ForEach-Object { Write-Host ("  OK: {0}" -f $_.Name) -ForegroundColor Green }
} else {
  Write-Host "  [경고] %LOCALAPPDATA%\XPIDER\Extensions 폴더 없음" -ForegroundColor Red
}
Write-Host "`n진단 완료! 문제가 계속되면 이 화면을 캡처해서 보여주세요." -ForegroundColor Cyan
'@
  [System.IO.File]::WriteAllText((Join-Path $newPcStage "diagnose_proxy_this_pc.ps1"), $diagPs1, (New-Object System.Text.UTF8Encoding $false))

  $diagCmd = @"
@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0diagnose_proxy_this_pc.ps1"
pause
"@
  [System.IO.File]::WriteAllText((Join-Path $newPcStage "02_DIAGNOSE_PROXY_THIS_PC.cmd"), $diagCmd, (New-Object System.Text.UTF8Encoding $false))

  $cmdTxt = @"
@echo off
chcp 65001 >nul
setlocal
echo ============================================================================
echo   XPIDER 5종 통합 프록시 스위트 일괄 설치 런처 (RC32 / $gitShort)
echo   - AutoForm 마스터 + 4종 폴백 하이브리드(충돌 0%%)
echo   - Decodo 계정/비번 DPAPI 자동 복원/업그레이드 + 5종 401 토큰 일괄 등록
echo   - Privacy Relay 자동 재기동 + 설치 직후 실시간 프록시 자가 진단
echo ============================================================================
echo.
set "BASE_DIR=%~dp0"
set "SETUP_EXE=%BASE_DIR%XPIDER_SUITE_ALL5_PERSONAL_LOCAL_ONLY_${gitShort}.exe"
set "EXPECTED_SHA=$exeSha"
if not exist "%SETUP_EXE%" ( echo [오류] 통합 설치기 없음 & pause & exit /b 1 )
powershell -NoProfile -Command "`$h = (Get-FileHash -Algorithm SHA256 -LiteralPath '%SETUP_EXE%').Hash.ToLowerInvariant(); if (`$h -ne '%EXPECTED_SHA%') { Write-Host '[오류] SHA-256 불일치!' -ForegroundColor Red; exit 2 } else { Write-Host ('[통과] SHA-256 일치: ' + `$h) -ForegroundColor Green }"
if errorlevel 1 ( pause & exit /b 2 )
"%SETUP_EXE%"
set "SUITE_DIR=%LOCALAPPDATA%\XPIDER\Extensions"
if exist "%SUITE_DIR%\01_XPIDER_AutoForm_Sender_Pro\manifest.json" (
  powershell -NoProfile -Command "Set-Clipboard -Value '%SUITE_DIR%'" 2>nul
  echo.
  echo [완료] 5종 통합 확장 폴더가 클립보드에 복사되었습니다:
  echo   %SUITE_DIR%
  echo.
  echo Chrome -^> chrome://extensions ^(개발자 모드 ON^) -^> [압축해제된 확장 로드]
  echo 위 경로^(Ctrl+V^) 안의 01~05 폴더를 순서대로 로드하세요!
  echo.
  powershell -NoProfile -ExecutionPolicy Bypass -File "%BASE_DIR%diagnose_proxy_this_pc.ps1"
)
pause
"@
  [System.IO.File]::WriteAllText((Join-Path $newPcStage "01_INSTALL_XPIDER_ALL5_SUITE.cmd"), $cmdTxt, (New-Object System.Text.UTF8Encoding $false))

  $shaTxt = "$exeSha  XPIDER_SUITE_ALL5_PERSONAL_LOCAL_ONLY_${gitShort}.exe`r`n"
  [System.IO.File]::WriteAllText((Join-Path $newPcStage "SHA256_CHECKSUMS_ALL5_LOCAL_ONLY_${gitShort}.txt"), $shaTxt, (New-Object System.Text.UTF8Encoding $false))

  $suiteNewPcZip = Join-Path $OutDir "XPIDER_SUITE_ALL5_NEW_PC_INSTALL_LOCAL_ONLY_${gitShort}.zip"
  if (Test-Path -LiteralPath $suiteNewPcZip) { Remove-Item -LiteralPath $suiteNewPcZip -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($newPcStage, $suiteNewPcZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  $zipInfo = Get-Item -LiteralPath $suiteNewPcZip
  $zipSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $suiteNewPcZip).Hash.ToLowerInvariant()

  Write-Output "SUITE_ALL5_EXE=$suiteExe"
  Write-Output "SUITE_ALL5_EXE_BYTES=$($exeInfo.Length)"
  Write-Output "SUITE_ALL5_EXE_SHA256=$exeSha"
  Write-Output "SUITE_ALL5_NEW_PC_ZIP=$suiteNewPcZip"
  Write-Output "SUITE_ALL5_NEW_PC_ZIP_BYTES=$($zipInfo.Length)"
  Write-Output "SUITE_ALL5_NEW_PC_ZIP_SHA256=$zipSha"
} finally {
  foreach ($tmp in @($stageDir, $seedTmp, $payloadZip, $newPcStage)) {
    if ($tmp -and (Test-Path -LiteralPath $tmp)) {
      Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}
