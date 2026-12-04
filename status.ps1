#Requires -Version 5.1
<#
  Meridian Freight - what is running right now, and what to do next.

  Written because the honest answer to "is it up?" used to be "open the link and
  see", and the honest answer to "how do I start it again?" was "read the README".
  One double-click prints both: the server, the tunnel, the links worth sending,
  and the one command that fixes whichever of them is missing.

  Usage: .\status.ps1        (or double-click status.bat)
#>

[CmdletBinding()]
param([int]$TimeoutSeconds = 12)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Continue"

$root          = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$logDir        = Join-Path $root "logs"
$serverPidFile = Join-Path $logDir "server.pid"
$tunnelPidFile = Join-Path $logDir "tunnel.pid"
$urlFile       = Join-Path $logDir "tunnel.url"

function Write-Info([string]$Message) { Write-Host $Message -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host $Message -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host $Message -ForegroundColor Yellow }
function Write-Fail([string]$Message) { Write-Host $Message -ForegroundColor Red }

# start.ps1 records "<pid> <port>"; tunnel.ps1 records the same shape.
function Read-Record([string]$Path) {
  if (-not (Test-Path $Path)) { return $null }
  $text = [string](Get-Content -Path $Path -Raw -ErrorAction SilentlyContinue)
  if ([string]::IsNullOrWhiteSpace($text)) { return $null }
  $fields = $text.Trim() -split "\s+"
  $id = 0
  if (-not [int]::TryParse($fields[0], [ref]$id)) { return $null }
  $number = 0
  if ($fields.Count -ge 2) { [void][int]::TryParse($fields[1], [ref]$number) }
  return [pscustomobject]@{ Id = $id; Number = $number }
}

function Test-Running([string]$Name, [int]$Id) {
  $process = Get-Process -Id $Id -ErrorAction SilentlyContinue
  return ($process -and $process.ProcessName -eq $Name)
}

function Get-Listener([int]$Port) {
  foreach ($line in (netstat -ano)) {
    if ($line -notmatch "LISTENING") { continue }
    if ($line -notmatch ":$Port\s") { continue }
    return $line.Trim()
  }
  return $null
}

Write-Host ""
Write-Host "Meridian Freight - status" -ForegroundColor White
Write-Host ""

# --- the server ------------------------------------------------------------
$server = Read-Record $serverPidFile
$port = if ($server -and $server.Number -gt 0) { $server.Number } else { 3000 }
$serverUp = $false
$serverDetail = "no record in logs\server.pid"

if ($server -and (Test-Running "node" $server.Id)) {
  $serverUp = $true
  $serverDetail = "pid $($server.Id)"
}
$listener = Get-Listener $port
if ($listener) {
  $serverUp = $true
  $serverDetail = "$serverDetail; $listener"
}

if ($serverUp) {
  Write-Host "  server   UP    " -NoNewline -ForegroundColor Green
  Write-Host "port $port - $serverDetail"
  try {
    $health = (Invoke-WebRequest "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec $TimeoutSeconds).Content
    Write-Host "                 health: $health"
  } catch {
    Write-Warn "                 it is listening but not answering on /api/health yet"
  }
} else {
  Write-Host "  server   DOWN  " -NoNewline -ForegroundColor Red
  Write-Host "nothing is serving port $port"
}

# --- the tunnel ------------------------------------------------------------
# The record can be stale - a tunnel that was killed, or one started before this
# script existed - so a running cloudflared counts even when the pid does not
# match what was written. The first version of this only believed the file, and
# reported DOWN while a tunnel was plainly running.
$tunnel = Read-Record $tunnelPidFile
$tunnelUp = $false
$tunnelPid = $null

if ($tunnel -and (Test-Running "cloudflared" $tunnel.Id)) {
  $tunnelUp = $true
  $tunnelPid = $tunnel.Id
} else {
  $live = @(Get-Process cloudflared -ErrorAction SilentlyContinue)
  if ($live.Count -gt 0) {
    $tunnelUp = $true
    $tunnelPid = $live[0].Id
  }
}

if ($tunnelUp) {
  Write-Host "  tunnel   UP    " -NoNewline -ForegroundColor Green
  Write-Host "cloudflared pid $tunnelPid"
  if ($tunnel -and $tunnel.Id -ne $tunnelPid) {
    Write-Warn "                 logs\tunnel.pid says $($tunnel.Id), which is not the one running - a fresh run of tunnel.bat will tidy that up"
  }
} else {
  Write-Host "  tunnel   DOWN  " -NoNewline -ForegroundColor Red
  Write-Host "no cloudflared is running (this only matters for people on other networks)"
}

$publicUrl = [string](Get-Content $urlFile -Raw -ErrorAction SilentlyContinue)
if (-not [string]::IsNullOrWhiteSpace($publicUrl)) { $publicUrl = $publicUrl.Trim() }
if ($tunnelUp -and $publicUrl) {
  # A brand-new quick tunnel name can be published worldwide while this PC's own
  # resolver still has the earlier "no such host" cached. Saying which of the two
  # problems this is beats "does not answer right now", which sends people to
  # restart a tunnel that is perfectly healthy.
  $resolved = $true
  try {
    $null = [System.Net.Dns]::GetHostAddresses(([uri]$publicUrl).Host)
  } catch {
    $resolved = $false
  }

  if (-not $resolved) {
    Write-Warn "                 $publicUrl is not resolving from this PC yet"
    Write-Info "                 (a new tunnel name can take minutes to reach this machine's cache;"
    Write-Info "                  other people's devices may already work. 'ipconfig /flushdns' helps.)"
  } else {
    try {
      $status = (Invoke-WebRequest $publicUrl -UseBasicParsing -TimeoutSec $TimeoutSeconds).StatusCode
      if ($status -eq 200) {
        Write-Host "                 $publicUrl -> $status"
      } else {
        Write-Warn "                 $publicUrl -> $status"
      }
    } catch {
      Write-Warn "                 $publicUrl does not answer right now"
      Write-Info "                 (a tunnel started seconds ago can take a minute to be reachable - run this again)"
    }
  }
}

# --- what to send, and what to do -----------------------------------------
Write-Host ""
Write-Host "  Links you can send:" -ForegroundColor White

$addresses = @()
foreach ($line in (netstat -ano)) {
  if ($line -notmatch "LISTENING") { continue }
  if ($line -notmatch ":$port\s") { continue }
  if ($line -match "\s0\.0\.0\.0:$port\s") {
    $addresses = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.IPAddress -notlike "169.254.*" -and $_.IPAddress -ne "127.0.0.1" }
  }
}
if ($addresses.Count -gt 0) {
  foreach ($address in $addresses) {
    Write-Host "    http://$($address.IPAddress):$port/    ($($address.InterfaceAlias), same network)"
  }
} else {
  Write-Host "    http://127.0.0.1:$port/    (this PC only - start it with share.bat to share on the network)" -ForegroundColor DarkGray
}
if ($tunnelUp -and $publicUrl) {
  Write-Host "    $publicUrl    (anybody, any network)"
} else {
  Write-Host "    (no internet link - double-click tunnel.bat for one)" -ForegroundColor DarkGray
}

Write-Host ""
if ($serverUp -and $tunnelUp) {
  Write-Ok "  Nothing to do. This PC has to stay awake for any of these to work."
} elseif (-not $serverUp) {
  Write-Fail "  Next: double-click start.bat"
  if (-not $tunnelUp) { Write-Info "        then tunnel.bat, if people outside your network need a link" }
} else {
  Write-Warn "  Next: double-click tunnel.bat (only needed for people on other networks)"
}
Write-Host ""
