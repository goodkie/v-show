param(
  [ValidateSet('menu', 'preflight', 'cleanup', 'launch')]
  [string]$Action = 'menu',
  [ValidateSet('', 'autoform', 'gmaps', 'bingmaps', 'localbusiness', 'collision', 'neg_missing_token')]
  [string]$Target = '',
  [string]$UatRootOverride = '',
  [string]$CandidateDir = 'E:\vivpr\ai\XPIDER_PRIVACY_GATEWAY_SUITE_CANDIDATES_20261202',
  [string]$ChromeForTestingPath = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

# ==============================================================================
# XPIDER Privacy Gateway Suite - P0/P1 Hardened Owner UAT Launcher
# - Honors OS PowerShell ExecutionPolicy; checks OS policy and fails closed (BLOCKED_POLICY)
# - Reparse-point / junction / symlink rejection across root, all ancestors, and targets
# - Single-writer OS exclusive file lock serializing all launch & cleanup operations
# - Fail-closed process enumeration BEFORE any ZIP extraction or cleanup
# - Unique nonce-marked session directories; cleanup deletes ONLY owned session dirs
# - Safe ZIP entry verification (path traversal, absolute path, duplicate, symlink, SHA-256)
# - Exact approved Chrome for Testing v152.0.7977.42 binary/version/SHA-256 ONLY (no fallback)
# - Option [5] unconditionally DISABLED; live Companion / SW boot isolation fail-closed (COMPANION_ISOLATION_NOT_PROVEN)
# ==============================================================================

$BuildSha            = '06d9832eb2a77524155ce228b1af6dbcaaf9cb0e'
$ApprovedBrowserVer  = '152.0.7977.42'
$ApprovedBrowserHash = 'b3b221d637b5b6a745c51cac1d22a618e7da5e67202be52695999886720c7d56'
$SessionOwnerSchema  = 'XPIDER_UAT_SESSION_V2'
$SessionMarkerFile   = '.xpider_uat_session_owner.json'

$UatRoot = if ($UatRootOverride) { $UatRootOverride } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$ChromeExe = if ($ChromeForTestingPath) {
  $ChromeForTestingPath
} else {
  Join-Path $env:USERPROFILE '.cache\puppeteer\chrome\win64-152.0.7977.42\chrome-win64\chrome.exe'
}

$Products = @{
  'autoform'          = @{ Label='XPIDER AutoForm Sender Pro';      Version='7.0.0';  Zip='XPIDER_AutoForm_Sender_Pro_v7.0.0_UNSIGNED_CANDIDATE.zip';       Id='ldlijlaccfeelfdhgnjbibniocefckjj'; StripToken=$false }
  'gmaps'             = @{ Label='GMaps Business Finder';           Version='1.1.63'; Zip='XPIDER_GMaps_Business_Finder_v1.1.63_UNSIGNED_CANDIDATE.zip';    Id='cpfhndadffgodcbbckeanecgmcflelji'; StripToken=$false }
  'bingmaps'          = @{ Label='Bing Maps Business Finder';       Version='1.2.1';  Zip='XPIDER_BingMaps_Business_Finder_v1.2.1_UNSIGNED_CANDIDATE.zip';  Id='pklbchfpmnlhiboaalfccngnlginjcfb'; StripToken=$false }
  'localbusiness'     = @{ Label='Local Business Data Crawler Pro'; Version='1.2.61'; Zip='XPIDER_LocalBusiness_Crawler_Pro_v1.2.61_UNSIGNED_CANDIDATE.zip'; Id='jaapjbjgkmmghkacgpebbjjhhknopaop'; StripToken=$false }
  'neg_missing_token' = @{ Label='GMaps Missing-Token Neg Control'; Version='1.1.63'; Zip='XPIDER_GMaps_Business_Finder_v1.1.63_UNSIGNED_CANDIDATE.zip';    Id='cpfhndadffgodcbbckeanecgmcflelji'; StripToken=$true  }
}

$ExpectedZips = @{
  'XPIDER_AutoForm_Sender_Pro_v7.0.0_UNSIGNED_CANDIDATE.zip'            = '3f44d9d0b858180d0c2e9f03c4dcb34467efa6015ebfcca45e9c17fa970bf5ec'
  'XPIDER_GMaps_Business_Finder_v1.1.63_UNSIGNED_CANDIDATE.zip'         = '856076400bb6a4bd23eb8983559ed52c4adc7b39a6c60dad605f0cf2366894b4'
  'XPIDER_BingMaps_Business_Finder_v1.2.1_UNSIGNED_CANDIDATE.zip'       = '8061f89d63fbbd848e6b6eeeab4cdd81700f274ac3c64ce52b89a6cb22a95b96'
  'XPIDER_LocalBusiness_Crawler_Pro_v1.2.61_UNSIGNED_CANDIDATE.zip'     = '16eb7a06f85a247b0631278311e9d64cba0c8c0858df81636a4ae9c25c40a096'
  'XPIDER_Privacy_Relay_Companion_PHASE1B_UNSIGNED_CANDIDATE.zip'       = '079ff8f6f584eed2be00a122be7434a3acede546625315d97ea0f2dfabd871c2'
}

function Fail-Closed([string]$Code, [string]$Message, [int]$ExitCode = 1) {
  [Console]::Error.WriteLine("FAIL_CLOSED [$Code]: $Message")
  exit $ExitCode
}

function Assert-ExecutionPolicyAllowed {
  $pol = Get-ExecutionPolicy
  if ($pol -in @('Restricted', 'AllSigned')) {
    Fail-Closed 'BLOCKED_POLICY' "Current PowerShell ExecutionPolicy ($pol) does not permit ordinary local unsigned script execution. Refusing to bypass OS policy." 40
  }
}

function Test-IsReparsePoint([string]$PathToCheck) {
  if (-not (Test-Path -LiteralPath $PathToCheck)) { return $false }
  $attrs = [System.IO.File]::GetAttributes($PathToCheck)
  return (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

function Assert-NoReparsePointInPath([string]$TargetPath, [string]$Label = 'path') {
  if ([string]::IsNullOrWhiteSpace($TargetPath)) {
    Fail-Closed 'INVALID_PATH' "Empty $Label provided." 10
  }
  $full = [System.IO.Path]::GetFullPath($TargetPath)
  $rootDrive = [System.IO.Path]::GetPathRoot($full)
  if ([string]::IsNullOrWhiteSpace($rootDrive)) {
    Fail-Closed 'INVALID_PATH' "Cannot resolve path root for $Label." 10
  }
  $rel = $full.Substring($rootDrive.Length).TrimEnd('\')
  $cur = $rootDrive.TrimEnd('\')
  if ($rel) {
    foreach ($seg in ($rel -split '\\')) {
      if (-not $seg) { continue }
      $cur = "$cur\$seg"
      if (Test-Path -LiteralPath $cur) {
        if (Test-IsReparsePoint $cur) {
          Fail-Closed 'REPARSE_POINT_REJECTED' "Refusing junction/symlink/reparse point in $Label at '$cur'." 11
        }
      }
    }
  }
  return $full
}

function Assert-NoReparsePointBelow([string]$DirPath) {
  if (-not (Test-Path -LiteralPath $DirPath)) { return }
  if (Test-IsReparsePoint $DirPath) {
    Fail-Closed 'REPARSE_POINT_REJECTED' "Refusing reparse point directory '$DirPath'." 11
  }
  $stack = New-Object System.Collections.Generic.Stack[string]
  $stack.Push($DirPath)
  while ($stack.Count -gt 0) {
    $d = $stack.Pop()
    foreach ($sub in [System.IO.Directory]::GetDirectories($d)) {
      if (Test-IsReparsePoint $sub) {
        Fail-Closed 'REPARSE_POINT_REJECTED' "Refusing nested junction/symlink '$sub' inside session tree." 11
      }
      $stack.Push($sub)
    }
    foreach ($f in [System.IO.Directory]::GetFiles($d)) {
      if (Test-IsReparsePoint $f) {
        Fail-Closed 'REPARSE_POINT_REJECTED' "Refusing symlink file '$f' inside session tree." 11
      }
    }
  }
}

function Assert-ConfinedSubpath([string]$ChildPath, [string]$AllowedParent) {
  $fullParent = Assert-NoReparsePointInPath $AllowedParent 'parent'
  $fullChild  = Assert-NoReparsePointInPath $ChildPath 'child'
  $normParent = $fullParent.TrimEnd('\')
  $normChild  = $fullChild.TrimEnd('\')
  if ($normChild -eq $normParent -or -not $normChild.StartsWith($normParent + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
    Fail-Closed 'PATH_ESCAPE_REJECTED' "Refusing path '$normChild' outside confined parent '$normParent'." 12
  }
  if ($normChild -match 'User Data|System32|\\Windows\\|Program Files|AppData\\Local\\XPIDER') {
    Fail-Closed 'PROTECTED_PATH_REJECTED' "Refusing protected OS/live path '$normChild'." 12
  }
  return $normChild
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

function Acquire-ExclusiveLock([string]$LockFilePath) {
  [void](Assert-NoReparsePointInPath $LockFilePath 'lock file')
  try {
    $fs = [System.IO.File]::Open(
      $LockFilePath,
      [System.IO.FileMode]::OpenOrCreate,
      [System.IO.FileAccess]::ReadWrite,
      [System.IO.FileShare]::None
    )
    $meta = [System.Text.Encoding]::UTF8.GetBytes("pid=$PID;at=$(Get-Date -Format 'o')`n")
    $fs.SetLength(0)
    $fs.Write($meta, 0, $meta.Length)
    $fs.Flush()
    return $fs
  } catch {
    Fail-Closed 'LOCK_CONTENTION_CONCURRENT_OPERATION' "Another UAT launch or cleanup holds the exclusive lock ($LockFilePath). Aborting fail-closed." 21
  }
}

function Release-ExclusiveLock($LockStream) {
  if ($null -ne $LockStream) {
    try { $LockStream.Close() } catch {}
    try { $LockStream.Dispose() } catch {}
  }
}

function Assert-NoRunningUatBrowser([string]$ConfinedSessionsDir) {
  $procs = $null
  try {
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" -ErrorAction Stop
  } catch {
    Fail-Closed 'PROCESS_ENUMERATION_FAILED' "Fail-closed: unable to enumerate running chrome.exe processes ($($_.Exception.Message))." 22
  }
  if ($null -eq $procs) { return }
  foreach ($p in @($procs)) {
    if ($null -eq $p.CommandLine -or [string]::IsNullOrWhiteSpace([string]$p.CommandLine)) {
      Fail-Closed 'PROCESS_ENUMERATION_UNCERTAIN' "Fail-closed: chrome.exe PID $($p.ProcessId) has unreadable CommandLine; cannot guarantee zero UAT session collision." 23
    }
    if ($p.CommandLine.IndexOf($ConfinedSessionsDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      Fail-Closed 'ACTIVE_UAT_BROWSER_COLLISION' "Active UAT browser process detected (PID $($p.ProcessId)) using confined sessions directory. Close it before launching or cleaning up." 24
    }
  }
}

function Test-LiveCompanionActive {
  try {
    $raw = netstat -ano
    $hits = $raw | Select-String ':18988\s|:18989\s' | Select-String 'LISTENING'
    return [bool]$hits
  } catch {
    # Fail closed: treat uncertain port status as active
    return $true
  }
}

function Assert-ApprovedBrowserBinary([string]$BrowserExePath) {
  $checkedPath = Assert-NoReparsePointInPath $BrowserExePath 'browser binary'
  if (-not (Test-Path -LiteralPath $checkedPath -PathType Leaf)) {
    Fail-Closed 'APPROVED_BROWSER_MISSING' "Approved Chrome for Testing v$ApprovedBrowserVer binary not found. Standard Chrome fallback is disabled." 30
  }
  $ver = (Get-Item -LiteralPath $checkedPath).VersionInfo.ProductVersion
  if ($ver -ne $ApprovedBrowserVer) {
    Fail-Closed 'APPROVED_BROWSER_VERSION_MISMATCH' "Browser version mismatch (expected $ApprovedBrowserVer, got $ver). Standard Chrome fallback is disabled." 31
  }
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $checkedPath).Hash.ToLower()
  if ($hash -ne $ApprovedBrowserHash) {
    Fail-Closed 'APPROVED_BROWSER_HASH_MISMATCH' "Browser binary SHA-256 mismatch (expected $ApprovedBrowserHash, got $hash)." 32
  }
  return @{ Path=$checkedPath; Version=$ver; Sha256=$hash }
}

function Verify-ZipHash([string]$ZipPath, [string]$ExpectedSha256) {
  $checkedZip = Assert-NoReparsePointInPath $ZipPath 'candidate ZIP'
  if (-not (Test-Path -LiteralPath $checkedZip -PathType Leaf)) {
    Fail-Closed 'CANDIDATE_ZIP_MISSING' "Candidate ZIP missing: $(Split-Path -Leaf $ZipPath)" 33
  }
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $checkedZip).Hash.ToLower()
  if ($actual -ne $ExpectedSha256.ToLower()) {
    Fail-Closed 'CANDIDATE_ZIP_TAMPERED' "SHA-256 mismatch for $(Split-Path -Leaf $ZipPath) (expected $ExpectedSha256, got $actual)." 34
  }
  return $checkedZip
}

function Expand-ZipSafely([string]$ZipPath, [string]$ExpectedSha256, [string]$DestDir) {
  # Re-verify ZIP SHA-256 IMMEDIATELY before extraction
  $checkedZip = Verify-ZipHash $ZipPath $ExpectedSha256
  $checkedDest = Assert-NoReparsePointInPath $DestDir 'extraction target'

  $archive = [System.IO.Compression.ZipFile]::OpenRead($checkedZip)
  try {
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $hasRootManifest = $false

    # Pass 1: Validate EVERY entry before writing a single byte
    foreach ($entry in $archive.Entries) {
      $rawName = $entry.FullName
      if ([string]::IsNullOrWhiteSpace($rawName) -or $rawName.IndexOf([char]0) -ge 0) {
        Fail-Closed 'ZIP_ENTRY_INVALID' "Invalid/NUL ZIP entry detected." 35
      }
      if ($rawName.StartsWith('/') -or $rawName.StartsWith('\') -or $rawName -match '^[A-Za-z]:') {
        Fail-Closed 'ZIP_PATH_TRAVERSAL_REJECTED' "Absolute path entry rejected: $rawName" 35
      }
      # Reject Unix symlink entries (mode 0120000 in upper 16 bits of ExternalAttributes)
      $unixMode = ([uint32]$entry.ExternalAttributes) -shr 16
      if (($unixMode -band 0xF000) -eq 0xA000) {
        Fail-Closed 'ZIP_SYMLINK_ENTRY_REJECTED' "Symlink entry inside ZIP rejected: $rawName" 35
      }

      $normRel = $rawName.Replace('/', '\').TrimEnd('\')
      if (-not $normRel) { continue }
      $segments = $normRel -split '\\'
      foreach ($seg in $segments) {
        if ($seg -eq '..' -or $seg -eq '.') {
          Fail-Closed 'ZIP_PATH_TRAVERSAL_REJECTED' "Traversal segment rejected in ZIP entry: $rawName" 35
        }
      }
      if (-not $seen.Add($normRel)) {
        Fail-Closed 'ZIP_DUPLICATE_ENTRY_REJECTED' "Duplicate ZIP entry rejected: $rawName" 35
      }
      if ($normRel -ieq 'manifest.json') { $hasRootManifest = $true }
    }

    if (-not $hasRootManifest) {
      Fail-Closed 'ZIP_MISSING_ROOT_MANIFEST' "ZIP archive does not contain root manifest.json." 36
    }

    # Pass 2: Extract entries safely into fresh confined destination
    foreach ($entry in $archive.Entries) {
      if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\')) { continue }
      $normRel = $entry.FullName.Replace('/', '\')
      $targetFile = [System.IO.Path]::GetFullPath((Join-Path $checkedDest $normRel))
      [void](Assert-ConfinedSubpath $targetFile $checkedDest)
      $parentDir = Split-Path -Parent $targetFile
      if (-not (Test-Path -LiteralPath $parentDir)) {
        New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
      }
      [void](Assert-NoReparsePointInPath $parentDir 'extracted directory')
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $targetFile, $false)
    }
  } finally {
    $archive.Dispose()
  }
}

function Remove-OwnedSessionDirectories([string]$ConfinedSessionsDir, [string]$LogFile) {
  if (-not (Test-Path -LiteralPath $ConfinedSessionsDir)) { return 0 }
  Assert-NoReparsePointInPath $ConfinedSessionsDir 'sessions directory' | Out-Null

  $removedCount = 0
  foreach ($dir in [System.IO.Directory]::GetDirectories($ConfinedSessionsDir)) {
    # Never follow junctions/symlinks; refuse if any reparse point exists in or under child
    if (Test-IsReparsePoint $dir) {
      Fail-Closed 'REPARSE_POINT_REJECTED' "Refusing to clean reparse point '$dir'." 11
    }
    $markerPath = Join-Path $dir $SessionMarkerFile
    if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) {
      # Untracked / user-created directory -> STRICTLY PRESERVE (never Remove-Item -Recurse!)
      Write-Host "[SKIP-PRESERVED] Untracked directory preserved (missing owner marker): $(Split-Path -Leaf $dir)" -ForegroundColor Yellow
      continue
    }
    if (Test-IsReparsePoint $markerPath) {
      Fail-Closed 'REPARSE_POINT_REJECTED' "Refusing symlink owner marker '$markerPath'." 11
    }
    $marker = $null
    try {
      $marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
    } catch {
      Write-Host "[SKIP-PRESERVED] Unreadable owner marker in $(Split-Path -Leaf $dir); preserved." -ForegroundColor Yellow
      continue
    }
    $leafName = Split-Path -Leaf $dir
    if ($marker.ownerSchema -ne $SessionOwnerSchema -or $marker.sessionId -ne $leafName -or [string]::IsNullOrWhiteSpace([string]$marker.nonce)) {
      Write-Host "[SKIP-PRESERVED] Invalid owner marker metadata in $leafName; preserved." -ForegroundColor Yellow
      continue
    }
    # Verify zero reparse points anywhere inside owned session tree before deletion
    Assert-NoReparsePointBelow $dir
    Remove-Item -LiteralPath $dir -Recurse -Force
    $removedCount++
  }
  return $removedCount
}

# ── Main Entrypoint ──────────────────────────────────────────────────────────
Assert-ExecutionPolicyAllowed

$UatRootFull  = Assert-NoReparsePointInPath $UatRoot 'UAT root'
$SessionsDir  = Assert-ConfinedSubpath (Join-Path $UatRootFull 'sessions') $UatRootFull
$LogDir       = Assert-ConfinedSubpath (Join-Path $UatRootFull 'logs') $UatRootFull
$LockFile     = Assert-ConfinedSubpath (Join-Path $UatRootFull '.uat_launcher.lock') $UatRootFull

if (-not (Test-Path -LiteralPath $LogDir))      { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
if (-not (Test-Path -LiteralPath $SessionsDir)) { New-Item -ItemType Directory -Path $SessionsDir -Force | Out-Null }
$LogFile = Assert-ConfinedSubpath (Join-Path $LogDir 'uat_sessions.log') $LogDir

function Write-UatLog([string]$Msg) {
  [void](Assert-NoReparsePointInPath $LogFile 'log file')
  $line = "$(Get-Date -Format 'yyyy-MM-ddTHH:mm:ssK') | $Msg"
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
  Write-Host $line
}

$lockStream = Acquire-ExclusiveLock $LockFile
try {
  # ALWAYS check running UAT browser collision FIRST (fail-closed on uncertain/failed process enum)
  Assert-NoRunningUatBrowser $SessionsDir

  if ($Action -eq 'cleanup') {
    $removed = Remove-OwnedSessionDirectories $SessionsDir $LogFile
    Write-UatLog "CLEANUP_OK removedOwnedSessions=$removed (untracked dirs, logs, and CSV strictly preserved)"
    exit 0
  }

  # Preflight checks: exact approved browser binary + CandidateDir + all 5 ZIP SHA-256
  $browserInfo = Assert-ApprovedBrowserBinary $ChromeExe
  $candFull    = Assert-NoReparsePointInPath $CandidateDir 'candidate ZIP directory'
  if (-not (Test-Path -LiteralPath $candFull -PathType Container)) {
    Fail-Closed 'CANDIDATE_DIR_MISSING' "Candidate directory missing: $candFull" 33
  }
  foreach ($fname in ($ExpectedZips.Keys | Sort-Object)) {
    [void](Verify-ZipHash (Join-Path $candFull $fname) $ExpectedZips[$fname])
  }
  $liveCompanion = Test-LiveCompanionActive

  Write-Host '======================================================================' -ForegroundColor Cyan
  Write-Host " XPIDER Privacy Gateway Suite - Owner UAT Kit (P0-Hardened | $($BuildSha.Substring(0,8)))" -ForegroundColor Cyan
  Write-Host ' STATUS: UNSIGNED CANDIDATE / OWNER_UAT_HOLD / RELEASE_HOLD' -ForegroundColor Yellow
  Write-Host '======================================================================' -ForegroundColor Cyan
  Write-Host "[OK] Approved Browser: Chrome for Testing v$($browserInfo.Version) (SHA-256 verified)" -ForegroundColor Green
  Write-Host '[OK] All 5 candidate ZIP SHA-256 checksums verified.' -ForegroundColor Green
  Write-Host "[INFO] Live Companion 18988/18989 listening=$liveCompanion | Option [5]=UNCONDITIONALLY_DISABLED" -ForegroundColor Yellow

  if ($Action -eq 'preflight') {
    Write-UatLog "PREFLIGHT_OK browserVer=$($browserInfo.Version) liveCompanion=$liveCompanion"
    exit 0
  }

  $selectedKey = $Target
  if ($Action -eq 'menu' -and -not $selectedKey) {
    Write-Host "`nMenu:" -ForegroundColor White
    Write-Host '  [1] AutoForm Sender Pro v7.0.0       (blocked until Companion isolation proven)'
    Write-Host '  [2] GMaps Business Finder v1.1.63    (blocked until Companion isolation proven)'
    Write-Host '  [3] Bing Maps Business Finder v1.2.1 (blocked until Companion isolation proven)'
    Write-Host '  [4] Local Business Crawler v1.2.61   (blocked until Companion isolation proven)'
    Write-Host '  [5] 2-Extension Collision Test       [PERMANENTLY DISABLED FOR UI-ONLY KIT]' -ForegroundColor Red
    Write-Host '  [6] Missing-Token Negative Control   (blocked until Companion isolation proven)'
    Write-Host '  [7] Cleanup owned UAT session dirs'
    Write-Host '  [0] Exit'
    $c = Read-Host "`nSelect (0-7)"
    switch ($c) {
      '1' { $selectedKey = 'autoform' }
      '2' { $selectedKey = 'gmaps' }
      '3' { $selectedKey = 'bingmaps' }
      '4' { $selectedKey = 'localbusiness' }
      '5' { $selectedKey = 'collision' }
      '6' { $selectedKey = 'neg_missing_token' }
      '7' {
        $removed = Remove-OwnedSessionDirectories $SessionsDir $LogFile
        Write-UatLog "CLEANUP_OK removedOwnedSessions=$removed"
        exit 0
      }
      '0' { exit 0 }
      default { Fail-Closed 'INVALID_SELECTION' "Invalid menu selection '$c'." 15 }
    }
  }

  # Unconditionally disable Option [5] regardless of live Companion port state
  if ($selectedKey -eq 'collision') {
    Write-UatLog 'BLOCKED target=collision code=OPTION_5_PERMANENTLY_DISABLED_FOR_UI_KIT'
    Fail-Closed 'OPTION_5_PERMANENTLY_DISABLED_FOR_UI_KIT' 'Option [5] (multi-extension collision) is unconditionally disabled in the UI-only Owner UAT kit.' 42
  }

  if (-not $Products.ContainsKey($selectedKey)) {
    Fail-Closed 'UNKNOWN_TARGET' "Unknown launch target '$selectedKey'." 15
  }

  # Fresh unique nonce-marked session directory (never reuses or deletes existing directories!)
  $p = $Products[$selectedKey]
  $nonceBytes = New-Object byte[] 8
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($nonceBytes)
  $nonce = ([BitConverter]::ToString($nonceBytes)).Replace('-', '').ToLower()
  $sessionId = "sess_$(Get-Date -Format 'yyyyMMdd_HHmmss')_$nonce"
  $sessionDir = Assert-ConfinedSubpath (Join-Path $SessionsDir $sessionId) $SessionsDir
  if (Test-Path -LiteralPath $sessionDir) {
    Fail-Closed 'SESSION_COLLISION' "Session directory already exists: $sessionId" 25
  }
  New-Item -ItemType Directory -Path $sessionDir -Force | Out-Null
  $markerObj = [ordered]@{
    ownerSchema = $SessionOwnerSchema
    sessionId   = $sessionId
    nonce       = $nonce
    target      = $selectedKey
    buildSha    = $BuildSha
    createdAt   = (Get-Date -Format 'o')
    launcherPid = $PID
  }
  [System.IO.File]::WriteAllText((Join-Path $sessionDir $SessionMarkerFile), ($markerObj | ConvertTo-Json), [System.Text.UTF8Encoding]::new($false))

  $profileDir  = Assert-ConfinedSubpath (Join-Path $sessionDir 'profile') $sessionDir
  $unpackedDir = Assert-ConfinedSubpath (Join-Path $sessionDir 'unpacked') $sessionDir
  New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
  New-Item -ItemType Directory -Path $unpackedDir -Force | Out-Null

  # Safe pre-extraction ZIP validation + extraction into fresh unique session dir
  Expand-ZipSafely (Join-Path $candFull $p.Zip) $ExpectedZips[$p.Zip] $unpackedDir

  # Post-extraction manifest version, fixed ID, and web_accessible_resources verification
  $mfPath = Assert-ConfinedSubpath (Join-Path $unpackedDir 'manifest.json') $unpackedDir
  $mf = Get-Content -LiteralPath $mfPath -Raw | ConvertFrom-Json
  if ($mf.version -ne $p.Version) {
    Fail-Closed 'MANIFEST_VERSION_MISMATCH' "Version mismatch in $selectedKey (expected $($p.Version), got $($mf.version))." 37
  }
  $derivedId = Derive-ChromeExtensionId $mf.key
  if ($derivedId -ne $p.Id) {
    Fail-Closed 'MANIFEST_ID_MISMATCH' "Fixed Chrome ID mismatch in $selectedKey (expected $($p.Id), got $derivedId)." 38
  }
  $warJson = ($mf.web_accessible_resources | ConvertTo-Json -Compress -Depth 5)
  if ($warJson -and $warJson -match 'security-token\.json') {
    Fail-Closed 'SECURITY_TOKEN_EXPOSED_IN_WAR' "Refusing extension exposing security-token.json in web_accessible_resources." 39
  }
  if ($p.StripToken) {
    $tok = Join-Path $unpackedDir 'security-token.json'
    if (Test-Path -LiteralPath $tok) { Remove-Item -LiteralPath $tok -Force }
  }

  # Re-check live Companion IMMEDIATELY before launch (catches service starting after preflight)
  # AND enforce P1 startup safety: SW boot in these extensions executes ensureRelayActive / runPreflight /
  # sendNativeMessage('com.xpider.privacy_relay'), which shares HKCU Native Messaging & 127.0.0.1:18988/18989.
  # Without a pre-approved isolated Companion mock/sandbox, fail closed BEFORE launching Chrome!
  $liveNow = Test-LiveCompanionActive
  $reasonDetail = if ($liveNow) {
    'Live Companion detected on 127.0.0.1:18988/18989 immediately before launch AND extension SW boot triggers Companion/Native-Messaging calls without proven sandbox isolation.'
  } else {
    'Extension SW boot triggers Companion/Native-Messaging calls (HKCU com.xpider.privacy_relay) without a pre-approved isolated mock/sandbox topology.'
  }
  Write-UatLog "BLOCKED_LAUNCH session=$sessionId target=$selectedKey liveCompanionNow=$liveNow code=COMPANION_ISOLATION_NOT_PROVEN"
  Fail-Closed 'COMPANION_ISOLATION_NOT_PROVEN' $reasonDetail 43
} finally {
  Release-ExclusiveLock $lockStream
}
