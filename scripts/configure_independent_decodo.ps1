# Interactive Helper: Configure Independent Layer-2 Residential Proxy (Decodo / Evomi / IPRoyal / Proxy-Cheap)
# Encrypts password strictly via Windows DPAPI inside local Privacy Relay Companion (127.0.0.1:18989).
# Works independently of GL.iNet GL-SFT1200 router VPN gateway changes or DigitalOcean node status.
param(
  [int]$ControlPort = 18989
)
$ErrorActionPreference = 'Stop'

Write-Host "============================================================================" -ForegroundColor Cyan
Write-Host "  XPIDER RC29 - Independent Layer-2 Residential Proxy Setup (DPAPI)" -ForegroundColor Cyan
Write-Host "============================================================================" -ForegroundColor Cyan

$tokenPath = Join-Path $env:LOCALAPPDATA 'XPIDER_Privacy_Relay\.control_token'
if (-not (Test-Path $tokenPath)) {
  throw "Control token not found at $tokenPath. Start XPIDER Privacy Relay first."
}
$token = (Get-Content -Raw $tokenPath).Trim()

$proxyHost = Read-Host "Proxy Host (default: gate.decodo.com, or us.decodo.com / core-residential.evomi.com / geo.iproyal.com)"
if ([string]::IsNullOrWhiteSpace($proxyHost)) { $proxyHost = 'gate.decodo.com' }

$portStr = Read-Host "Proxy Port (default: 7000 for gate.decodo.com, or 10001 for us.decodo.com)"
if ([string]::IsNullOrWhiteSpace($portStr)) { $portStr = '7000' }
$proxyPort = [int]$portStr

$username = Read-Host "Proxy Username (REQUIRED so Layer-2 works even when GL-SFT1200 router IP rotates)"
$secPass = Read-Host "Proxy Password (input hidden, stored DPAPI-encrypted)" -AsSecureString
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPass)
try {
  $plainPass = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
  [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

$payload = @{
  selected = $true
  runProbe = $true
  host = $proxyHost.Trim()
  port = $proxyPort
  type = 'HTTP_PROXY'
  username = $username.Trim()
  password = $plainPass
} | ConvertTo-Json -Depth 4
$plainPass = $null

Write-Host "`nSending configuration to loopback Companion http://127.0.0.1:$ControlPort/residential-proxy/configure ..." -ForegroundColor Yellow
$resp = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$ControlPort/residential-proxy/configure" `
  -Headers @{ Authorization = "Bearer $token"; 'Content-Type' = 'application/json' } `
  -Body $payload -TimeoutSec 25

Write-Host "`n=== RESULT ===" -ForegroundColor Green
[PSCustomObject]@{
  success = $resp.success
  residentialProxySelected = $resp.residentialProxySelected
  residentialAuthMode = $resp.residentialAuthMode
  independentResidentialMode = $resp.independentResidentialMode
  relayReady = $resp.status.relayReady
  probeStatus = $resp.residentialProxy.status
  probeDetail = $resp.residentialProxy.detail
  observedIpMasked = $resp.residentialProxy.observedIpMasked
} | Format-List
