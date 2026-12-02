param(
  [ValidateSet('menu', 'preflight', 'cleanup')]
  [string]$Action = 'menu',
  [string]$CandidateDir = 'E:\vivpr\ai\XPIDER_PRIVACY_GATEWAY_SUITE_CANDIDATES_20261202'
)

$ErrorActionPreference = 'Stop'

# ==============================================================================
# XPIDER Privacy Gateway Suite - Isolated Owner UAT Launcher (CANDIDATE ONLY)
# - Zero Windows Registry mutations
# - Zero live Companion replacement or competing daemon on 127.0.0.1:18988/18989
# - Zero main Chrome profile writes (strictly confined disposable --user-data-dir)
# - Option [5] (2-extension collision) auto-BLOCKED while live Companion is active
# - Live real protected egress E2E remains RELEASE HOLD / COMPANION_LIVE_UAT_BLOCKED
# ==============================================================================

$UatRoot          = [System.IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))
$ChromeForTesting = Join-Path $env:USERPROFILE '.cache\puppeteer\chrome\win64-152.0.7977.42\chrome-win64\chrome.exe'
$StandardChrome   = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$ChromeExe        = if (Test-Path $ChromeForTesting) { $ChromeForTesting } else { $StandardChrome }
$SupportsCliLoad  = ($ChromeExe -eq $ChromeForTesting)
$BuildSha         = '06d9832eb2a77524155ce228b1af6dbcaaf9cb0e'
$LogDir           = Join-Path $UatRoot 'logs'
$UnpackedDir      = Join-Path $UatRoot 'unpacked_candidates'
$ProfilesDir      = Join-Path $UatRoot 'profiles'

function Assert-SafeSubpath([string]$ChildPath, [string]$AllowedParent) {
  $fullChild  = [System.IO.Path]::GetFullPath($ChildPath).TrimEnd('\')
  $fullParent = [System.IO.Path]::GetFullPath($AllowedParent).TrimEnd('\')
  if ($fullChild -eq $fullParent -or -not $fullChild.StartsWith($fullParent + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "FAIL-LOUD SAFETY GUARD: Refusing unsafe path '$fullChild' outside '$fullParent'"
  }
  if ($fullChild -match 'User Data|System32|Windows|Program Files|AppData\\Local\\XPIDER') {
    throw "FAIL-LOUD SAFETY GUARD: Refusing protected OS/live path '$fullChild'"
  }
}

Assert-SafeSubpath $LogDir      $UatRoot
Assert-SafeSubpath $UnpackedDir $UatRoot
Assert-SafeSubpath $ProfilesDir $UatRoot

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$LogFile = Join-Path $LogDir 'uat_sessions.log'

function Write-UatLog([string]$Msg) {
  $line = "$(Get-Date -Format 'yyyy-MM-ddTHH:mm:ssK') | $Msg"
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
  Write-Host $line
}

function Derive-ChromeExtensionId([string]$Base64Key) {
  $der   = [Convert]::FromBase64String($Base64Key)
  $sha   = [System.Security.Cryptography.SHA256]::Create()
  $bytes = $sha.ComputeHash($der)
  $hex   = ([BitConverter]::ToString($bytes).Replace('-', '').ToLower()).Substring(0, 32)
  $sb    = New-Object System.Text.StringBuilder
  foreach ($ch in $hex.ToCharArray()) {
    $val = [Convert]::ToInt32([string]$ch, 16)
    [void]$sb.Append([char]([int][char]'a' + $val))
  }
  return $sb.ToString()
}

function Test-LiveCompanionActive {
  $hits = netstat -ano | Select-String ':18988\s|:18989\s' | Select-String 'LISTENING'
  return [bool]$hits
}

function Assert-NoActiveUatBrowserCollision {
  $procs = Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" -ErrorAction SilentlyContinue
  foreach ($p in $procs) {
    if ($p.CommandLine -and $p.CommandLine.IndexOf($ProfilesDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      throw "FAIL-LOUD COLLISION GUARD: Another isolated UAT browser session (PID $($p.ProcessId)) is still running under '$ProfilesDir'. Close it first."
    }
  }
}

$Products = @{
  'autoform'      = @{ Label='XPIDER AutoForm Sender Pro';      Version='7.0.0';  Zip='XPIDER_AutoForm_Sender_Pro_v7.0.0_UNSIGNED_CANDIDATE.zip';       Id='ldlijlaccfeelfdhgnjbibniocefckjj' }
  'gmaps'         = @{ Label='GMaps Business Finder';           Version='1.1.63'; Zip='XPIDER_GMaps_Business_Finder_v1.1.63_UNSIGNED_CANDIDATE.zip';    Id='cpfhndadffgodcbbckeanecgmcflelji' }
  'bingmaps'      = @{ Label='Bing Maps Business Finder';       Version='1.2.1';  Zip='XPIDER_BingMaps_Business_Finder_v1.2.1_UNSIGNED_CANDIDATE.zip';  Id='pklbchfpmnlhiboaalfccngnlginjcfb' }
  'localbusiness' = @{ Label='Local Business Data Crawler Pro'; Version='1.2.61'; Zip='XPIDER_LocalBusiness_Crawler_Pro_v1.2.61_UNSIGNED_CANDIDATE.zip'; Id='jaapjbjgkmmghkacgpebbjjhhknopaop' }
}

$ExpectedZips = @{
  'XPIDER_AutoForm_Sender_Pro_v7.0.0_UNSIGNED_CANDIDATE.zip'            = '3f44d9d0b858180d0c2e9f03c4dcb34467efa6015ebfcca45e9c17fa970bf5ec'
  'XPIDER_GMaps_Business_Finder_v1.1.63_UNSIGNED_CANDIDATE.zip'         = '856076400bb6a4bd23eb8983559ed52c4adc7b39a6c60dad605f0cf2366894b4'
  'XPIDER_BingMaps_Business_Finder_v1.2.1_UNSIGNED_CANDIDATE.zip'       = '8061f89d63fbbd848e6b6eeeab4cdd81700f274ac3c64ce52b89a6cb22a95b96'
  'XPIDER_LocalBusiness_Crawler_Pro_v1.2.61_UNSIGNED_CANDIDATE.zip'     = '16eb7a06f85a247b0631278311e9d64cba0c8c0858df81636a4ae9c25c40a096'
  'XPIDER_Privacy_Relay_Companion_PHASE1B_UNSIGNED_CANDIDATE.zip'       = '079ff8f6f584eed2be00a122be7434a3acede546625315d97ea0f2dfabd871c2'
}

function Check-Preflight {
  Write-Host '======================================================================' -ForegroundColor Cyan
  Write-Host " XPIDER Privacy Gateway Suite - Owner UAT Kit (Build: $($BuildSha.Substring(0,8)))" -ForegroundColor Cyan
  Write-Host ' STATUS: UNSIGNED CANDIDATE / RELEASE HOLD (ISOLATED UI-ONLY UAT)' -ForegroundColor Yellow
  Write-Host '======================================================================' -ForegroundColor Cyan

  if (-not (Test-Path $ChromeExe)) {
    throw 'FAIL-LOUD: Supported Chromium browser not found (checked Chrome for Testing and Standard Chrome).'
  }
  $chromeVer = (Get-Item $ChromeExe).VersionInfo.ProductVersion
  if ($SupportsCliLoad) {
    Write-Host "[OK] Browser: Chrome for Testing (v$chromeVer) - one-click --load-extension enabled" -ForegroundColor Green
  } else {
    Write-Host "[WARN] Browser: Standard Chrome (v$chromeVer) - Chrome 137+ disables --load-extension; manual Load Unpacked required." -ForegroundColor Yellow
  }

  if (-not (Test-Path $CandidateDir)) {
    throw "FAIL-LOUD: Candidate ZIP directory missing: $CandidateDir"
  }
  $shaFile = Join-Path $CandidateDir 'SHA256SUMS.txt'
  if (-not (Test-Path $shaFile)) {
    throw "FAIL-LOUD: SHA256SUMS.txt missing in $CandidateDir"
  }

  foreach ($fname in ($ExpectedZips.Keys | Sort-Object)) {
    $fpath = Join-Path $CandidateDir $fname
    if (-not (Test-Path $fpath)) { throw "FAIL-LOUD: Missing candidate ZIP $fname" }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $fpath).Hash.ToLower()
    $expected = $ExpectedZips[$fname]
    if ($actual -ne $expected) {
      throw "FAIL-LOUD: SHA-256 mismatch for $fname (expected $expected, got $actual)"
    }
    Write-Host "[OK] ZIP SHA-256 verified: $fname" -ForegroundColor Green
  }

  $liveActive = Test-LiveCompanionActive
  if ($liveActive) {
    Write-Host '[INFO] Live Companion detected on 127.0.0.1:18988/18989 (UNMODIFIED).' -ForegroundColor Yellow
    Write-Host '       -> NEVER launching a second Companion on 18988/18989.' -ForegroundColor Yellow
    Write-Host '       -> Live multi-origin Companion & real egress E2E = COMPANION_LIVE_UAT_BLOCKED.' -ForegroundColor Yellow
    Write-Host '       -> Option [5] (2-extension collision) auto-BLOCKED while live Companion is active.' -ForegroundColor Yellow
  } else {
    Write-Host '[INFO] No Companion currently listening on 18988/18989.' -ForegroundColor Yellow
  }
  return $liveActive
}

function Prepare-Unpacked([string]$Key, [switch]$StripSecurityToken) {
  $p      = $Products[$Key]
  $suffix = if ($StripSecurityToken) { "${Key}_NO_TOKEN_NEG_TEST" } else { $Key }
  $dst    = Join-Path $UnpackedDir $suffix
  Assert-SafeSubpath $dst $UnpackedDir

  if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
  New-Item -ItemType Directory -Path $dst -Force | Out-Null
  Expand-Archive -Path (Join-Path $CandidateDir $p.Zip) -DestinationPath $dst -Force

  $mfPath = Join-Path $dst 'manifest.json'
  if (-not (Test-Path $mfPath)) { throw "FAIL-LOUD: manifest.json missing at root of $($p.Zip)" }
  $mf = Get-Content $mfPath -Raw | ConvertFrom-Json
  if ($mf.version -ne $p.Version) { throw "FAIL-LOUD: Version mismatch in $Key (expected $($p.Version), got $($mf.version))" }
  $derivedId = Derive-ChromeExtensionId $mf.key
  if ($derivedId -ne $p.Id) { throw "FAIL-LOUD: Fixed ID mismatch in $Key (expected $($p.Id), got $derivedId)" }

  $warJson = ($mf.web_accessible_resources | ConvertTo-Json -Compress -Depth 5)
  if ($warJson -and $warJson -match 'security-token\.json') {
    throw "FAIL-LOUD: security-token.json exposed in web_accessible_resources for $Key"
  }

  if ($StripSecurityToken) {
    $tok = Join-Path $dst 'security-token.json'
    if (Test-Path $tok) { Remove-Item -Force $tok }
  }
  return $dst
}

function Launch-IsolatedChrome([string]$SessionLabel, [string[]]$ExtDirs, [string]$StartUrl = 'chrome://extensions/') {
  Assert-NoActiveUatBrowserCollision
  $ts      = Get-Date -Format 'yyyyMMdd_HHmmss'
  $profDir = Join-Path $ProfilesDir "${SessionLabel}_${ts}"
  Assert-SafeSubpath $profDir $ProfilesDir
  New-Item -ItemType Directory -Path $profDir -Force | Out-Null

  $argsList = @(
    "--user-data-dir=`"$profDir`"",
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync'
  )
  if ($SupportsCliLoad) {
    $argsList += ('--load-extension=' + ($ExtDirs -join ','))
  } else {
    try { Set-Clipboard -Value $ExtDirs[0] } catch {}
    Write-Host '[NOTE] Standard Chrome 137+ ignores --load-extension. Unpacked path copied to clipboard:' -ForegroundColor Yellow
    Write-Host "       $($ExtDirs -join ' ; ')" -ForegroundColor Yellow
    Write-Host "       In chrome://extensions/, enable Developer Mode -> 'Load unpacked' and paste path." -ForegroundColor Yellow
  }
  $argsList += $StartUrl

  Write-UatLog "START session=$SessionLabel build=$BuildSha profileName=${SessionLabel}_${ts}"
  Write-Host "`nLaunching isolated disposable browser session ($SessionLabel)..." -ForegroundColor Cyan
  Write-Host '  Main Chrome profile, Windows Registry, and live Companion are UNTOUCHED.' -ForegroundColor Gray
  Write-Host '  Close the test browser window when finished to log session end.' -ForegroundColor Yellow

  $proc = Start-Process -FilePath $ChromeExe -ArgumentList $argsList -PassThru
  $proc.WaitForExit()
  Write-UatLog "STOP  session=$SessionLabel exitCode=$($proc.ExitCode)"
}

function Run-Cleanup {
  Assert-NoActiveUatBrowserCollision
  Write-Host 'Cleaning disposable UAT profiles and unpacked extension temp folders ONLY...' -ForegroundColor Yellow
  if (Test-Path $ProfilesDir) {
    Assert-SafeSubpath $ProfilesDir $UatRoot
    Remove-Item -Recurse -Force $ProfilesDir
  }
  if (Test-Path $UnpackedDir) {
    Assert-SafeSubpath $UnpackedDir $UatRoot
    Remove-Item -Recurse -Force $UnpackedDir
  }
  Write-UatLog 'CLEANUP completed (disposable profiles + unpacked_candidates removed; logs and CSV preserved)'
  Write-Host '[OK] Cleanup complete. Live Chrome profile, Registry, and live Companion were never modified.' -ForegroundColor Green
}

if ($Action -eq 'cleanup') {
  Run-Cleanup
  exit 0
}
if ($Action -eq 'preflight') {
  [void](Check-Preflight)
  exit 0
}

$liveCompanionActive = Check-Preflight

Write-Host "`nSelect Owner UAT Scenario (UI-only, ONE extension at a time):" -ForegroundColor White
Write-Host '  [1] AutoForm Sender Pro v7.0.0              [SAFE UI-ONLY: inspect UI/version only; do NOT click Connect/Send while live Companion active]'
Write-Host '  [2] GMaps Business Finder v1.1.63           [SAFE UI-ONLY: inspect UI/version/403 state; no submissions]'
Write-Host '  [3] Bing Maps Business Finder v1.2.1        [SAFE UI-ONLY: inspect UI/version/403 state; no submissions]'
Write-Host '  [4] Local Business Data Crawler Pro v1.2.61 [SAFE UI-ONLY: inspect UI/version/403 state; no submissions]'
if ($liveCompanionActive) {
  Write-Host '  [5] 2-Extension Collision Test              [BLOCKED_WHILE_LIVE_COMPANION_ACTIVE - requires isolated Companion gate]' -ForegroundColor Red
} else {
  Write-Host '  [5] 2-Extension Collision Test              [AutoForm + GMaps in disposable profile; no live Companion running]'
}
Write-Host '  [6] Negative Security Lock Test             [SAFE: GMaps WITHOUT security-token.json -> clean fail-closed, 0 crash loop]'
Write-Host '  [7] Cleanup disposable UAT profiles & temp unpacked folders'
Write-Host '  [0] Exit'

$choice = Read-Host "`nEnter number (0-7)"
switch ($choice) {
  '1' { $d = Prepare-Unpacked 'autoform';      Launch-IsolatedChrome 'UAT_AutoForm'      @($d) }
  '2' { $d = Prepare-Unpacked 'gmaps';         Launch-IsolatedChrome 'UAT_GMaps'         @($d) }
  '3' { $d = Prepare-Unpacked 'bingmaps';      Launch-IsolatedChrome 'UAT_BingMaps'      @($d) }
  '4' { $d = Prepare-Unpacked 'localbusiness'; Launch-IsolatedChrome 'UAT_LocalBusiness' @($d) }
  '5' {
    if ($liveCompanionActive) {
      Write-UatLog 'BLOCKED session=UAT_2Ext_Collision reason=LIVE_COMPANION_ACTIVE_ON_18988_18989'
      throw 'FAIL-LOUD BLOCK: Option [5] (2-extension collision test) is BLOCKED while live Companion is active on 127.0.0.1:18988/18989.'
    }
    $d1 = Prepare-Unpacked 'autoform'
    $d2 = Prepare-Unpacked 'gmaps'
    Launch-IsolatedChrome 'UAT_2Ext_Collision' @($d1, $d2)
  }
  '6' {
    $dNeg = Prepare-Unpacked 'gmaps' -StripSecurityToken
    Launch-IsolatedChrome 'UAT_Neg_MissingToken' @($dNeg)
  }
  '7' { Run-Cleanup }
  '0' { Write-Host 'Exited without launching browser.' }
  default { Write-Host 'Invalid selection.' -ForegroundColor Red }
}
