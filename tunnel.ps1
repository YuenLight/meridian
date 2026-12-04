#Requires -Version 5.1
<#
  Meridian Freight - publish it on the internet with a Cloudflare quick tunnel.

  Why this exists: start.bat and share.bat serve the app on addresses this PC can
  be reached at, which is enough while everybody is on the same network. When
  they are not, the choice is a VPN client on every machine or a tunnel on this
  one. This is the tunnel: the other person needs nothing at all, only the link.

  The tunnel points at http://127.0.0.1:<port> on THIS machine, so the server has
  to be running here, and this PC has to stay awake. The link is random and new
  every start, because a quick tunnel uses no Cloudflare account: it is the right
  tool for a demonstration and the wrong one for anything permanent. Traffic goes
  through Cloudflare, and anybody holding the link reaches the sign-in page, so
  stop it (or close it) when the demonstration is over.

  Usage
    .\tunnel.ps1                start it and print the public link
    .\tunnel.ps1 -Stop          stop the tunnel; the server keeps running
    .\tunnel.ps1 -Port 8080     tunnel a server on another port
#>

[CmdletBinding()]
param(
  [switch]$Stop,
  [int]$Port = 3000,
  [int]$TimeoutSeconds = 60
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$root    = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$exe     = Join-Path $env:LOCALAPPDATA "cloudflared\cloudflared.exe"
$logDir  = Join-Path $root "logs"
$outLog  = Join-Path $logDir "tunnel.out.log"
$errLog  = Join-Path $logDir "tunnel.err.log"
$urlFile = Join-Path $logDir "tunnel.url"

function Write-Info([string]$Message) { Write-Host $Message -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host $Message -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host $Message -ForegroundColor Yellow }
function Write-Fail([string]$Message) { Write-Host $Message -ForegroundColor Red }

function Stop-Tunnel {
  $running = @(Get-Process cloudflared -ErrorAction SilentlyContinue)
  if ($running.Count -eq 0) {
    Write-Info "Nothing to stop: cloudflared is not running."
    return
  }
  foreach ($instance in $running) {
    Write-Info "Stopping cloudflared (PID $($instance.Id)) ..."
    Stop-Process -Id $instance.Id -Force -ErrorAction SilentlyContinue
  }
  Write-Ok "Tunnel stopped. The server itself is still running - stop it with stop.bat."
}

if ($Stop) {
  Stop-Tunnel
  exit 0
}

# The tunnel needs the cloudflared binary, and "go and download something" is the
# same step-where-a-demonstration-dies problem as node. GitHub publishes the
# release digest in its API, so the copy is checked before it is used. It lands in
# the user's own AppData: no installer, no administrator, nothing added to PATH.
function Install-Cloudflared {
  Write-Info "cloudflared is not here yet. Fetching it once (about 55 MB) ..."
  $ProgressPreference = "SilentlyContinue"

  $release = $null
  try {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/cloudflare/cloudflared/releases/latest" `
      -UseBasicParsing -TimeoutSec 60 -Headers @{ "User-Agent" = "meridian-standalone" }
  } catch {
    Write-Fail "Could not ask GitHub for the release: $($_.Exception.Message)"
    return $null
  }

  $asset = $release.assets | Where-Object { $_.name -eq "cloudflared-windows-amd64.exe" } | Select-Object -First 1
  if (-not $asset) {
    $asset = $release.assets | Where-Object { $_.name -like "*windows-amd64*.exe" } | Select-Object -First 1
  }
  if (-not $asset) {
    Write-Fail "Nothing for windows-amd64 in release $($release.tag_name)."
    return $null
  }

  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $exe) | Out-Null
  $download = "$exe.new"

  try {
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $download -UseBasicParsing -TimeoutSec 900
  } catch {
    Write-Fail "The download stopped part way: $($_.Exception.Message)"
    Remove-Item $download -Force -ErrorAction SilentlyContinue
    return $null
  }

  if ($asset.digest) {
    $expected = ($asset.digest -replace "^sha256:", "").ToLower()
    $actual = (Get-FileHash -Path $download -Algorithm SHA256).Hash.ToLower()
    if ($actual -ne $expected) {
      Write-Fail "The download does not match the digest GitHub publishes for it. Nothing was installed."
      Remove-Item $download -Force -ErrorAction SilentlyContinue
      return $null
    }
    Write-Info "Checksum matches the digest GitHub publishes for $($release.tag_name)."
  } else {
    Write-Warn "GitHub gave no digest for this asset, so this copy is unverified."
  }

  Move-Item -Path $download -Destination $exe -Force
  Write-Ok "Installed $($release.tag_name) to $exe"
  return $exe
}

if (-not (Test-Path $exe)) {
  $exe = Install-Cloudflared
  if (-not $exe) {
    Write-Fail "cloudflared could not be fetched. You can also get it yourself from"
    Write-Info "  https://github.com/cloudflare/cloudflared/releases/latest"
    Write-Info "  saved as $exe"
    exit 1
  }
}

# A tunnel to a server that is not running only produces a broken link, so say so
# here rather than let the other person discover it.
try {
  $null = Invoke-WebRequest "http://127.0.0.1:$Port/" -UseBasicParsing -TimeoutSec 8
  Write-Info "The server on port $Port is answering."
} catch {
  Write-Fail "Nothing is answering on http://127.0.0.1:$Port/ ."
  Write-Warn "Start the server first: start.bat (or share.bat), then run this again."
  exit 1
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Remove-Item $outLog, $errLog, $urlFile -Force -ErrorAction SilentlyContinue

# Only one tunnel at a time: a leftover process would keep serving the old, dead
# link and quietly confuse everybody including us.
Stop-Tunnel
Start-Sleep -Milliseconds 500

Write-Info "Asking Cloudflare for a quick tunnel to http://127.0.0.1:$Port ..."
$process = Start-Process -FilePath $exe `
  -ArgumentList @("tunnel", "--url", "http://127.0.0.1:$Port", "--no-autoupdate") `
  -RedirectStandardOutput $outLog -RedirectStandardError $errLog `
  -WindowStyle Hidden -PassThru

$url = $null
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while ((Get-Date) -lt $deadline -and -not $url) {
  Start-Sleep -Milliseconds 500
  foreach ($file in @($errLog, $outLog)) {
    if (-not (Test-Path $file)) { continue }
    $text = [string](Get-Content $file -Raw -ErrorAction SilentlyContinue)
    if ([string]::IsNullOrEmpty($text)) { continue }
    $match = [regex]::Match($text, "https://[a-z0-9-]+\.trycloudflare\.com")
    if ($match.Success) { $url = $match.Value; break }
  }
}

if (-not $url) {
  Write-Fail "No public address came back within $TimeoutSeconds seconds. The log says:"
  Get-Content $errLog -Tail 15 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }
  exit 1
}

$url | Out-File -Encoding ascii $urlFile
Set-Content -Path (Join-Path $logDir "tunnel.pid") -Value "$($process.Id) $Port" -Encoding ascii

Write-Ok "Public link: $url"
Write-Info "Send that to anybody, on any network. They install nothing."
Write-Warn "This link is new every time this is started, and it only works while"
Write-Warn "this PC is awake and the server on port $Port is running."
Write-Info "Stop the tunnel with: double-click tunnelStop.bat  (or .\tunnel.ps1 -Stop)"
Write-Info "Logs: logs\tunnel.out.log and logs\tunnel.err.log"
