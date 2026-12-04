#Requires -Version 5.1
<#
  Meridian Freight - one-click start.

  `node server/server.mjs` is still the whole install. This script does not
  replace it; it wraps the four things that turn "start the server" into a
  support question:

    1. It checks that node exists, and is new enough for node:sqlite, before
       the server can fail with a module error that does not name the cause.
    2. It refuses to start a second copy on a port that already has a listener,
       which would otherwise be an EADDRINUSE in a window that closes before it
       can be read.
    3. It waits for the socket to accept before opening the browser, instead of
       racing it and handing you ERR_CONNECTION_REFUSED.
    4. With -Background it detaches the server, so closing the window that
       started the server does not take the server with it. That is the failure
       this script exists for.

  Examples
    .\start.ps1                    start in this window, open the browser
    .\start.ps1 -Background        start detached, log to logs\, return at once
    .\start.ps1 -Stop              stop whatever is serving on the port
    .\start.ps1 -Port 8080         use another port
    .\start.ps1 -Bind 0.0.0.0      also reachable from the local network
    .\start.ps1 -NoBrowser         do not open a browser

  If PowerShell refuses to run the file ("execution of scripts is disabled on
  this system"), use start.bat, which bypasses the policy for this one call.
#>

[CmdletBinding()]
param(
  # Port to serve on. Defaults to $env:PORT, then to the server's own default.
  [int]$Port,

  # The address the server binds (its HOST). Loopback by default, as in
  # server.mjs. Named -Bind rather than -Host because $Host is a read-only
  # automatic variable in PowerShell.
  [ValidateSet("127.0.0.1", "::1", "localhost", "0.0.0.0", "::")]
  [string]$Bind,

  # Hand the server to a detached process and return immediately.
  [switch]$Background,

  # Do not open a browser.
  [switch]$NoBrowser,

  # Stop the server on the port instead of starting one.
  [switch]$Stop,

  # Seconds to wait for the socket to accept before giving up.
  [int]$TimeoutSeconds = 20
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$root    = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$entry   = Join-Path $root "server\server.mjs"
$logDir  = Join-Path $root "logs"
$runtimeDir = Join-Path $root "runtime"
$outLog  = Join-Path $logDir "server.out.log"
$errLog  = Join-Path $logDir "server.err.log"
$pidFile = Join-Path $logDir "server.pid"

# A window that closes on an error takes the reason with it, so everything this
# script prints is also kept in logs\start-log.txt. Whoever is looking at a
# window with a few lines in it can send that file instead of describing it.
try {
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  Start-Transcript -Path (Join-Path $logDir "start-log.txt") -Force | Out-Null
} catch {
  # A transcript is a convenience; never let it stop the server from starting.
}

function Write-Info([string]$Message) { Write-Host $Message -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host $Message -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host $Message -ForegroundColor Yellow }
function Write-Fail([string]$Message) { Write-Host $Message -ForegroundColor Red }

# PORT and HOST are read through the API rather than as $env:PORT and
# $env:HOST, because StrictMode turns an unset environment variable into an
# error on recent versions. Both are honoured when set, as they are when the
# server is started by hand; the fallbacks match its own defaults.
function Resolve-Port([string]$Raw, [int]$Fallback) {
  if ([string]::IsNullOrWhiteSpace($Raw)) { return $Fallback }
  $Value = 0
  if (-not [int]::TryParse($Raw.Trim(), [ref]$Value)) { return $Fallback }
  if ($Value -lt 0 -or $Value -gt 65535) { return $Fallback }
  return $Value
}

if (-not $PSBoundParameters.ContainsKey("Port")) {
  $Port = Resolve-Port ([Environment]::GetEnvironmentVariable("PORT", "Process")) 3000
}

if (-not $PSBoundParameters.ContainsKey("Bind")) {
  $EnvironmentHost = [Environment]::GetEnvironmentVariable("HOST", "Process")
  $Bind = if ([string]::IsNullOrWhiteSpace($EnvironmentHost)) { "127.0.0.1" } else { $EnvironmentHost }
}

# The single listener on a port, if there is one. netstat rather than
# Get-NetTCPConnection so this runs on Windows PowerShell 5.1 as well, where
# the module is not a given.
function Get-PortOwner([int]$PortNumber) {
  $Pattern = ":{0}\s" -f $PortNumber
  foreach ($Line in (netstat -ano)) {
    if ($Line -notmatch "LISTENING") { continue }
    if ($Line -notmatch $Pattern) { continue }
    $Found = [regex]::Match($Line, "LISTENING\s+(\d+)")
    if (-not $Found.Success) { continue }
    $OwnerId = [int]$Found.Groups[1].Value
    $OwnerName = "unknown"
    try { $OwnerName = (Get-Process -Id $OwnerId -ErrorAction Stop).ProcessName } catch { }
    return [pscustomobject]@{ Id = $OwnerId; Name = $OwnerName }
  }
  return $null
}

# The pid a previous -Background run recorded, and the port it was told to
# serve on. Both, because the file names one process per project: without the
# port, a -Stop for 9999 would kill a server running happily on 3000. A file
# that cannot be read is treated as no answer rather than as a crash, and a
# file written by an older version of this script simply has no port in it.
function Get-ServerRecord {
  if (-not (Test-Path $pidFile)) { return $null }
  $Text = Get-Content -Path $pidFile -Raw -ErrorAction SilentlyContinue
  if ([string]::IsNullOrWhiteSpace($Text)) { return $null }

  $Fields = $Text.Trim() -split "\s+"
  $RecordedPid = 0
  if (-not [int]::TryParse($Fields[0], [ref]$RecordedPid)) { return $null }

  $RecordedPort = -1
  if ($Fields.Count -ge 2) { [void][int]::TryParse($Fields[1], [ref]$RecordedPort) }

  return [pscustomobject]@{ Pid = $RecordedPid; Port = $RecordedPort }
}

# A connection, not an HTTP request: accepting is the thing being waited for,
# and a 401 or a 404 both mean the server is answering.
function Wait-ForSocket([int]$PortNumber, [string]$Address, [int]$Seconds) {
  $Deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $Deadline) {
    $Client = New-Object System.Net.Sockets.TcpClient
    try {
      $Connect = $Client.ConnectAsync($Address, $PortNumber)
      if ($Connect.Wait(500) -and $Client.Connected) { return $true }
    } catch {
      # Refused, or not bound yet. Either way: keep waiting.
    } finally {
      $Client.Close()
    }
    Start-Sleep -Milliseconds 200
  }
  return $false
}

function Get-BrowserUrl([int]$PortNumber, [string]$BindName) {
  $Name = $BindName
  if ($BindName -eq "0.0.0.0") { $Name = "127.0.0.1" }
  if ($BindName -eq "::") { $Name = "[::1]" }
  return ("http://{0}:{1}/" -f $Name, $PortNumber)
}

function Open-Browser([string]$Url) {
  if ($NoBrowser) {
    Write-Info "Browser not opened (-NoBrowser). Open $Url"
    return
  }
  Start-Process $Url
  Write-Info "Opening $Url"
}

# Stops the node server serving a port. It kills only what it can identify as
# node: a stale pid file can name a recycled pid, and a helper that kills
# whatever it finds is worse than one that refuses and says why.
function Stop-Server([int]$PortNumber) {
  # Whoever is listening on the requested port is the only authority on what to
  # stop. The pid file is one per project, so on its own it cannot answer that
  # for more than one port at a time.
  $Owner = Get-PortOwner $PortNumber
  $Target = $null

  if ($Owner) {
    if ($Owner.Name -eq "node") {
      $Target = Get-Process -Id $Owner.Id -ErrorAction SilentlyContinue
    } else {
      Write-Warn "Port $PortNumber is held by $($Owner.Name) (PID $($Owner.Id)), which is not node. Leaving it alone."
    }
  }

  # Nothing is listening, so the record is the only way left to find a detached
  # server that has stopped accepting. It is used only when it was started on
  # this port - the reason it carries the port at all, after a stop aimed at an
  # unused port killed a server on a different one.
  if (-not $Target) {
    $Record = Get-ServerRecord
    if ($Record -and $Record.Port -eq $PortNumber) {
      $Process = Get-Process -Id $Record.Pid -ErrorAction SilentlyContinue
      if ($Process -and $Process.ProcessName -eq "node") {
        $Target = $Process
      } elseif ($Process) {
        Write-Warn "logs\server.pid names PID $($Record.Pid), which is $($Process.ProcessName), not node. Leaving it alone."
        Remove-Item -Path $pidFile -Force -ErrorAction SilentlyContinue
      } else {
        Write-Warn "logs\server.pid names PID $($Record.Pid), which is not running any more."
        Remove-Item -Path $pidFile -Force -ErrorAction SilentlyContinue
      }
    }
  }

  if (-not $Target) {
    Write-Info "Nothing to stop: no node server is listening on port $PortNumber."
    return $false
  }

  Write-Info "Stopping node (PID $($Target.Id)) ..."
  try {
    Stop-Process -Id $Target.Id -Force -ErrorAction Stop
  } catch {
    Write-Fail "Could not stop PID $($Target.Id): $($_.Exception.Message)"
    return $false
  }

  # Wait for the port to be released, so an immediate restart does not hit
  # EADDRINUSE against a socket that is still closing.
  $Deadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $Deadline -and (Get-PortOwner $PortNumber)) { Start-Sleep -Milliseconds 200 }

  Remove-Item -Path $pidFile -Force -ErrorAction SilentlyContinue
  Write-Ok "Stopped. Port $PortNumber is free."
  return $true
}

# A failed start has to say why, and the reason is in the log the child wrote.
function Show-LogTail([string]$Path, [int]$Lines) {
  if (-not (Test-Path $Path)) { return }
  $Tail = Get-Content -Path $Path -Tail $Lines -ErrorAction SilentlyContinue
  if (-not $Tail) { return }
  Write-Host "$(Split-Path -Leaf $Path):" -ForegroundColor DarkGray
  foreach ($Line in $Tail) { Write-Host "  $Line" -ForegroundColor DarkGray }
}

if (-not (Test-Path $entry)) {
  Write-Fail "Cannot find server\server.mjs under $root. Is this script still next to the project?"
  exit 1
}

# Stopping is handled before anything else, and before node is looked for: a
# -Stop that has to download a runtime first would be a bad joke on a machine
# with no node.
if ($Stop) {
  Stop-Server $Port | Out-Null
  exit 0
}

# ---------------------------------------------------------------------------
#   node

# The one prerequisite this project has is node, and "go and install Node" is the
# step where a demonstration dies. Three ways to be satisfied, in the order that
# respects what the machine already has:
#
#   1. a node on PATH that is new enough for node:sqlite;
#   2. a portable copy a previous run fetched into runtime\;
#   3. a portable copy fetched now - about 30 MB, no installer, no administrator,
#      with the SHA-256 nodejs.org publishes checked before anything is unpacked.
#
# A node that is present but too old is not a failure, it is a reason to use the
# portable one: a school PC with Node 18 on it and no administrator rights is
# exactly the machine this has to work on.

$MIN_MAJOR = 22
$MIN_MINOR = 5

function Get-NodeVersionOf([string]$Exe) {
  try { return (& $Exe --version).Trim() } catch { return $null }
}

function Test-NodeNewEnough([string]$Version) {
  if ([string]::IsNullOrWhiteSpace($Version)) { return $false }
  $parts = $Version.TrimStart("v").Split(".")
  if ($parts.Count -lt 2) { return $false }
  $major = 0
  $minor = 0
  [void][int]::TryParse($parts[0], [ref]$major)
  [void][int]::TryParse($parts[1], [ref]$minor)
  return ($major -gt $MIN_MAJOR) -or ($major -eq $MIN_MAJOR -and $minor -ge $MIN_MINOR)
}

function Get-BundledNode {
  $bundled = Get-ChildItem (Join-Path $runtimeDir "node-*\node.exe") -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($bundled) { return $bundled.FullName }
  return $null
}

function Install-PortableNode {
  Write-Info "Fetching a portable Node.js (about 30 MB, once) ..."

  # Progress rendering costs more than the download when the window is hidden.
  $ProgressPreference = "SilentlyContinue"
  New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null

  $listingUrl = "https://nodejs.org/dist/latest-v24.x/"
  try {
    $listing = (Invoke-WebRequest -Uri "${listingUrl}SHASUMS256.txt" -UseBasicParsing -TimeoutSec 60).Content
  } catch {
    Write-Fail "Could not reach nodejs.org to fetch one: $($_.Exception.Message)"
    Write-Warn "Give this PC an internet connection for a minute, or install Node 22.5 or newer from"
    Write-Warn "https://nodejs.org yourself, then run this again."
    return $null
  }

  $found = [regex]::Match($listing, "([0-9a-f]{64})\s+(node-v[\d.]+-win-x64\.zip)")
  if (-not $found.Success) {
    Write-Fail "No win-x64 build is listed at ${listingUrl}SHASUMS256.txt ."
    return $null
  }

  $expected = $found.Groups[1].Value
  $name = $found.Groups[2].Value
  $archive = Join-Path $runtimeDir $name

  try {
    Invoke-WebRequest -Uri "$listingUrl$name" -OutFile $archive -UseBasicParsing -TimeoutSec 900
  } catch {
    Write-Fail "The download stopped part way: $($_.Exception.Message)"
    Write-Warn "Install Node 22.5 or newer from https://nodejs.org and run this again."
    return $null
  }

  $actual = (Get-FileHash -Path $archive -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $expected) {
    Write-Fail "The download does not match the checksum nodejs.org publishes for it. Nothing was unpacked."
    Remove-Item $archive -Force -ErrorAction SilentlyContinue
    return $null
  }

  Expand-Archive -Path $archive -DestinationPath $runtimeDir -Force
  Remove-Item $archive -Force -ErrorAction SilentlyContinue
  Write-Ok "Unpacked node into $runtimeDir - no installer, nothing added to Windows."
  return (Get-BundledNode)
}

$nodeExe = $null
$onPath = Get-Command node -ErrorAction SilentlyContinue
if ($onPath -and (Test-NodeNewEnough (Get-NodeVersionOf $onPath.Source))) {
  $nodeExe = $onPath.Source
  Write-Info "Using the node on PATH: $(Get-NodeVersionOf $nodeExe)"
} else {
  if ($onPath) {
    Write-Warn "The node on PATH is $(Get-NodeVersionOf $onPath.Source), older than $MIN_MAJOR.$MIN_MINOR, so it cannot import node:sqlite."
  }
  $nodeExe = Get-BundledNode
  if (-not $nodeExe) { $nodeExe = Install-PortableNode }
}

if (-not $nodeExe) {
  Write-Fail "No usable node: neither on PATH nor fetched. Nothing was started."
  Write-Info "This run is written to logs\start-log.txt if you need to show somebody."
  exit 1
}

# Everything below - including the server this script starts - should use the node
# we found, so its folder goes first on PATH rather than one place calling it by
# path and another calling "node".
$env:PATH = "$(Split-Path -Parent $nodeExe);$env:PATH"

# node:sqlite is the only runtime requirement the server has. Checking it here
# is the difference between this message and "Cannot find module node:sqlite",
# which does not name the cause.
$NodeVersion = (& node --version).Trim()
$NodeMajor = 0
$NodeMinor = 0
$VersionParts = $NodeVersion.TrimStart("v").Split(".")
if ($VersionParts.Count -ge 2) {
  [void][int]::TryParse($VersionParts[0], [ref]$NodeMajor)
  [void][int]::TryParse($VersionParts[1], [ref]$NodeMinor)
}
if ($NodeMajor -lt 22 -or ($NodeMajor -eq 22 -and $NodeMinor -lt 5)) {
  Write-Fail "node $NodeVersion is too old: the server imports node:sqlite, added in Node 22.5. Install Node 24 or 26 and run this again."
  exit 1
}

# node:sqlite shipped in 22.5 behind --experimental-sqlite and lost the flag
# later. Passing it on 22.x keeps this script working on the older runtime
# without the server having to know about it.
$NodeArgs = @()
if ($NodeMajor -eq 22) { $NodeArgs += "--experimental-sqlite" }
$NodeArgs += "server/server.mjs"

# With -Port 0 the operating system chooses and only the server knows the
# answer, so there is no URL to open. Refusing is clearer than opening nothing.
if ($Port -eq 0 -and -not $NoBrowser) {
  Write-Fail "-Port 0 leaves the port to the operating system, so the URL is not known until the server prints it. Pass a real port, or add -NoBrowser."
  exit 1
}

$Owner = Get-PortOwner $Port
if ($Owner) {
  $Record = Get-ServerRecord
  if ($Record -and $Record.Pid -eq $Owner.Id) {
    Write-Ok "Already running: node (PID $($Owner.Id)) is serving port $Port."
    Open-Browser (Get-BrowserUrl $Port $Bind)
    Write-Info "Stop it with: .\start.ps1 -Stop -Port $Port"
    exit 0
  }
  Write-Fail "Port $Port is already in use by $($Owner.Name) (PID $($Owner.Id))."
  Write-Warn "If that is Meridian itself, just reload the page: it is already serving."
  Write-Warn "To replace it:       .\start.ps1 -Stop -Port $Port   then run this again"
  Write-Warn "To run alongside it: .\start.ps1 -Port 8080"
  exit 1
}

$env:PORT = [string]$Port
$env:HOST = $Bind
$Url = Get-BrowserUrl $Port $Bind

# Where to probe: a wildcard bind is reachable on loopback, and loopback is the
# address that exists on every machine.
$Probe = $Bind
if ($Bind -eq "0.0.0.0" -or $Bind -eq "::") { $Probe = "127.0.0.1" }

if ($Background) {
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  Write-Info "Starting node server/server.mjs on port $Port (detached) ..."

  # WindowStyle Hidden gives the child a console of its own, so closing this
  # window - the whole reason for -Background - does not close the server.
  # NoNewWindow would put it in this console, where closing it would.
  $StartArgs = @{
    FilePath               = "node"
    ArgumentList           = $NodeArgs
    WorkingDirectory       = $root
    RedirectStandardOutput = $outLog
    RedirectStandardError  = $errLog
    WindowStyle            = "Hidden"
    PassThru               = $true
  }
  $Process = Start-Process @StartArgs
  # pid and port, so that -Stop can tell which port this process is for.
  Set-Content -Path $pidFile -Value "$($Process.Id) $Port" -Encoding ascii

  if (-not (Wait-ForSocket $Port $Probe $TimeoutSeconds)) {
    Write-Fail "The server did not accept a connection on port $Port within $TimeoutSeconds seconds."
    if (-not $Process.HasExited) { Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item -Path $pidFile -Force -ErrorAction SilentlyContinue
    Show-LogTail $outLog 20
    Show-LogTail $errLog 20
    Write-Fail "See logs\server.out.log and logs\server.err.log."
    exit 1
  }

  Write-Ok "Server running: node (PID $($Process.Id)) on $Url"
  Write-Info "Logs: logs\server.out.log and logs\server.err.log"
  Write-Info "Stop it with: .\start.ps1 -Stop -Port $Port"
  Open-Browser $Url
  exit 0
}

Write-Info "Starting node server/server.mjs on port $Port ..."

# NoNewWindow, not Hidden: in this mode the server's banner, and any error it
# prints, belong in the window the user is already looking at.
$Process = Start-Process -FilePath "node" -ArgumentList $NodeArgs -WorkingDirectory $root -NoNewWindow -PassThru

try {
  if (-not (Wait-ForSocket $Port $Probe $TimeoutSeconds)) {
    Write-Fail "The server did not accept a connection on port $Port within $TimeoutSeconds seconds, so it probably exited."
    Write-Warn "Whatever it printed to explain itself is above this line."
    exit 1
  }

  Write-Ok "Server running on $Url (Ctrl+C stops it, or close this window)"
  Open-Browser $Url

  Wait-Process -Id $Process.Id -ErrorAction SilentlyContinue
  Write-Warn "The server has exited. The page will show ERR_CONNECTION_REFUSED until it is started again."
  Write-Info "Use -Background to keep the server running after this window closes."
} finally {
  # Belt as well as braces: Ctrl+C reaches the child too, but a script that
  # leaves an orphan holding the port is worse than one that checks first.
  $Process.Refresh()
  if (-not $Process.HasExited) {
    Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
  }
}
