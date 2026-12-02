<#
.SYNOPSIS
  Starts Creston Labs as two sides, in order, and waits until each part answers.

  WEBSITE (client side)
    Client website: homepage, client sign-in, client dashboard   http://127.0.0.1:3100
    Skipped with -WebsiteUrl when the website is already deployed.

  BACKEND (this machine)
    Admin dashboard: every founder step in one place             http://localhost:3000
    Engine (PropertyAI): builds the 3D models, internal          http://127.0.0.1:8002
      It also fetches new submissions and approvals from the website by itself every 20 s.
    Worker: picks up approved projects and builds them, internal (skip with -NoWorker)

.EXAMPLE
  npm run up                                   # everything, website included (local testing)
  npm run down                                 # stop everything
  powershell -ExecutionPolicy Bypass -File scripts\start-creston.ps1 -WebsiteUrl https://crestionlabs.example
  powershell -ExecutionPolicy Bypass -File scripts\start-creston.ps1 -NoWorker

  Logs go to logs\engine-8002.log, logs\website-3100.log, logs\admin-3000.log, logs\worker.log.
  No secret is printed: the script only reports whether required variables are set.
#>
param(
  [string]$WebsiteUrl = '',
  [switch]$NoWorker,
  [switch]$Worker,   # kept for old instructions; the worker now starts by default
  [switch]$Stop,
  [int]$TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Engine = Join-Path $Root 'propertyai\floor_plan_reconstruction'
$Admin = Join-Path $Root 'propertyai\frontend'
$LocalWebsite = -not $WebsiteUrl
$Website = if ($LocalWebsite) { 'http://127.0.0.1:3100' } else { $WebsiteUrl.TrimEnd('/') }
$AdminUrl = 'http://localhost:3000'
$Logs = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force $Logs | Out-Null

# The engine's / answers at once. /health is not used here: it imports torch and
# starts a separate Python to probe COLMAP, which takes longer than one check waits.
$Services = @(
  @{ Name = 'engine'; Port = 8002; Url = 'http://127.0.0.1:8002/' },
  @{ Name = 'website'; Port = 3100; Url = 'http://127.0.0.1:3100/login' },
  @{ Name = 'admin'; Port = 3000; Url = 'http://localhost:3000/ops' }
)

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "    OK  $msg" -ForegroundColor Green }
function Write-Bad($msg) { Write-Host "    ERR $msg" -ForegroundColor Red }

function Get-PortOwner([int]$Port) {
  $c = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.OwningProcess } else { return $null }
}

function Stop-Port([int]$Port) {
  $owner = Get-PortOwner $Port
  if ($owner) {
    Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
    Write-Ok "stopped process $owner on port $Port"
  }
}

function Read-EnvKeys([string]$File) {
  $keys = @{}
  if (Test-Path $File) {
    foreach ($line in Get-Content $File) {
      if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') { $keys[$Matches[1]] = $Matches[2].Trim().Trim('"') }
    }
  }
  return $keys
}

function Wait-Http([string]$Name, [string]$Url, [string]$Log, [int]$ProcId) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if ($ProcId -and -not (Get-Process -Id $ProcId -ErrorAction SilentlyContinue)) {
      Write-Bad "$Name exited during startup. Last lines of $Log`:"
      if (Test-Path $Log) { Get-Content $Log -Tail 15 | ForEach-Object { Write-Host "      $_" } }
      return $false
    }
    try {
      $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5 -MaximumRedirection 0 -ErrorAction Stop
      if ($r.StatusCode -lt 500) { return $true }
    } catch {
      $code = $_.Exception.Response.StatusCode.value__
      if ($code -and $code -lt 500) { return $true }
    }
    Start-Sleep -Seconds 2
  }
  Write-Bad "$Name did not answer at $Url within $TimeoutSeconds s. See $Log"
  if (Test-Path $Log) { Get-Content $Log -Tail 15 | ForEach-Object { Write-Host "      $_" } }
  return $false
}

if ($Stop) {
  Write-Step 'Stopping Creston Labs services'
  Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'worker\.py' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Ok "stopped worker $($_.ProcessId)" }
  foreach ($s in $Services) { Stop-Port $s.Port }
  exit 0
}

# --- Preflight -------------------------------------------------------------
Write-Step 'Checking configuration (values are never printed)'
$problems = @()
$portalEnv = Read-EnvKeys (Join-Path $Root '.env.local')
$engineEnv = Read-EnvKeys (Join-Path $Engine '.env')
$adminEnv = Read-EnvKeys (Join-Path $Admin '.env.local')

foreach ($k in 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'PRODUCTION_BACKEND_SECRET') {
  if ($LocalWebsite -and -not $portalEnv[$k]) { $problems += "Website .env.local is missing $k" }
}
if (-not $engineEnv['PRODUCTION_BACKEND_SECRET']) { $problems += 'Engine .env is missing PRODUCTION_BACKEND_SECRET' }
elseif ($portalEnv['PRODUCTION_BACKEND_SECRET'] -and $engineEnv['PRODUCTION_BACKEND_SECRET'] -ne $portalEnv['PRODUCTION_BACKEND_SECRET']) {
  $problems += 'PRODUCTION_BACKEND_SECRET differs between the website .env.local and the engine .env: the automatic sync and the worker will be refused (403)'
}
if (-not $engineEnv['CRESTION_PORTAL_URL']) {
  Write-Host "    note: engine .env has no CRESTION_PORTAL_URL, so new submissions are not copied to this machine. Set it to $Website" -ForegroundColor Yellow
} elseif ($engineEnv['CRESTION_PORTAL_URL'].TrimEnd('/') -ne $Website -and -not ($LocalWebsite -and $engineEnv['CRESTION_PORTAL_URL'] -match 'localhost:3100')) {
  Write-Host "    note: engine CRESTION_PORTAL_URL points at $($engineEnv['CRESTION_PORTAL_URL']), not $Website" -ForegroundColor Yellow
}
if ($adminEnv['NEXT_PUBLIC_RECONSTRUCTION_URL'] -and $adminEnv['NEXT_PUBLIC_RECONSTRUCTION_URL'] -notmatch ':8002') {
  Write-Host "    note: admin NEXT_PUBLIC_RECONSTRUCTION_URL is $($adminEnv['NEXT_PUBLIC_RECONSTRUCTION_URL'])" -ForegroundColor Yellow
}
# The admin dashboard signs the founder in with the website's public Supabase
# values (URL and publishable key; both are meant for browsers, neither is a secret).
$publicUrl = if ($portalEnv['NEXT_PUBLIC_SUPABASE_URL']) { $portalEnv['NEXT_PUBLIC_SUPABASE_URL'] } else { $adminEnv['NEXT_PUBLIC_SUPABASE_URL'] }
$publicKey = if ($portalEnv['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY']) { $portalEnv['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'] } else { $adminEnv['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'] }
if (-not $publicUrl -or -not $publicKey) { $problems += 'Admin sign-in needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in the website .env.local' }
$python = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $python) { $problems += 'python is not on PATH (needed for the engine)' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $problems += 'node is not on PATH (needed for the website and the admin dashboard)' }
if ($LocalWebsite -and -not (Test-Path (Join-Path $Root 'node_modules\next'))) { $problems += 'Website dependencies missing: run npm install in the repository root' }
if (-not (Test-Path (Join-Path $Admin 'node_modules\next'))) { $problems += 'Admin dashboard dependencies missing: run npm install in propertyai\frontend' }
if ($problems.Count) { $problems | ForEach-Object { Write-Bad $_ }; exit 1 }
Write-Ok 'configuration looks complete; signing secret matches on both sides'

# --- Start in order --------------------------------------------------------
function Start-CrestonService([hashtable]$S, [string]$File, [string[]]$ArgList, [string]$Cwd) {
  $log = Join-Path $Logs "$($S.Name)-$($S.Port).log"
  Write-Step "Starting $($S.Name) on port $($S.Port)"
  $owner = Get-PortOwner $S.Port
  if ($owner) {
    if (Wait-Http $S.Name $S.Url $log 0) { Write-Ok "already running (process $owner)"; return $true }
    Write-Bad "port $($S.Port) is held by process $owner but it does not answer. Stop it with -Stop and retry."
    return $false
  }
  $p = Start-Process -FilePath $File -ArgumentList $ArgList -WorkingDirectory $Cwd -WindowStyle Hidden `
    -RedirectStandardOutput $log -RedirectStandardError "$log.err" -PassThru
  if (Wait-Http $S.Name $S.Url $log $p.Id) { Write-Ok "$($S.Url) (process $($p.Id), log $log)"; return $true }
  # Next.js 16 can stop once to print an upgrade notice when it believes an
  # automated agent started it; the same command continues on a retry.
  if ((Test-Path "$log.err") -and (Select-String -Path "$log.err" -Pattern 'Retry the same command' -Quiet)) {
    Write-Host '    Next.js paused to show an upgrade notice; retrying once' -ForegroundColor Yellow
    $p = Start-Process -FilePath $File -ArgumentList $ArgList -WorkingDirectory $Cwd -WindowStyle Hidden `
      -RedirectStandardOutput $log -RedirectStandardError "$log.err" -PassThru
    if (Wait-Http $S.Name $S.Url $log $p.Id) { Write-Ok "$($S.Url) (process $($p.Id), log $log)"; return $true }
  }
  if (Test-Path "$log.err") { Get-Content "$log.err" -Tail 10 | ForEach-Object { Write-Host "      $_" } }
  return $false
}

$ok = Start-CrestonService $Services[0] $python @('-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', '8002') $Engine
if (-not $ok) { Write-Bad 'Engine failed. Check python packages (pip install -r propertyai\floor_plan_reconstruction\requirements.txt).'; exit 1 }

if ($LocalWebsite) {
  # Old /ops links on the website forward to the admin dashboard.
  $env:CRESTION_ADMIN_URL = $AdminUrl
  $ok = Start-CrestonService $Services[1] 'node' @('node_modules\next\dist\bin\next', 'dev', '-p', '3100', '-H', '127.0.0.1') $Root
  if (-not $ok) { Write-Bad 'Website failed.'; exit 1 }
} else {
  Write-Step "Using the deployed website at $Website (not starting a local one)"
}

# Settings for the admin dashboard process only. These are public values.
$env:NEXT_PUBLIC_SUPABASE_URL = $publicUrl
$env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $publicKey
$env:NEXT_PUBLIC_WEBSITE_URL = $Website
$env:CRESTION_WEBSITE_URL = $Website
if (-not $adminEnv['NEXT_PUBLIC_RECONSTRUCTION_URL']) { $env:NEXT_PUBLIC_RECONSTRUCTION_URL = 'http://127.0.0.1:8002' }
$ok = Start-CrestonService $Services[2] 'node' @('node_modules\next\dist\bin\next', 'dev', '-p', '3000') $Admin
if (-not $ok) { Write-Bad 'Admin dashboard failed.'; exit 1 }

# --- Cross-checks ----------------------------------------------------------
Write-Step 'Checking the admin dashboard can reach the engine (CORS)'
try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8002/' -Headers @{ Origin = 'http://localhost:3000' } -UseBasicParsing -TimeoutSec 5
  if ($r.Headers['Access-Control-Allow-Origin']) { Write-Ok 'engine allows http://localhost:3000' }
  else { Write-Bad 'engine does not allow http://localhost:3000: add it to FRONTEND_URLS in the engine .env' }
} catch { Write-Bad "engine health check failed: $($_.Exception.Message)" }

Write-Step 'Checking the automatic drawings sync from the website'
Start-Sleep -Seconds 3
try {
  $sync = Invoke-RestMethod -Uri 'http://127.0.0.1:8002/intake/sync' -TimeoutSec 5
  if (-not $sync.auto) { Write-Bad 'automatic sync is off: set CRESTION_PORTAL_URL and PRODUCTION_BACKEND_SECRET in the engine .env' }
  elseif ($sync.last_error) { Write-Bad "sync reached the website but failed: $($sync.last_error)" }
  elseif ($sync.last_success_at) { Write-Ok "submissions and approvals are fetched every $($sync.interval_seconds) s" }
  else { Write-Ok "sync is on (every $($sync.interval_seconds) s); first fetch still running" }
} catch { Write-Bad "could not read the sync status: $($_.Exception.Message)" }

if (-not $NoWorker) {
  Write-Step 'Starting the worker (builds approved projects; checks every 10 s)'
  $venvPy = Join-Path $Engine 'gpu_venv\Scripts\python.exe'
  $wpy = if (Test-Path $venvPy) { $venvPy } else { $python }
  $wlog = Join-Path $Logs 'worker.log'
  $wp = Start-Process -FilePath $wpy -ArgumentList @('-u', 'worker.py', '--poll', '--portal-url', $Website) `
    -WorkingDirectory $Engine -WindowStyle Hidden -RedirectStandardOutput $wlog -RedirectStandardError "$wlog.err" -PassThru
  Start-Sleep -Seconds 4
  if (Get-Process -Id $wp.Id -ErrorAction SilentlyContinue) { Write-Ok "worker running (process $($wp.Id), log $wlog)" }
  else { Write-Bad "worker exited. See $wlog and $wlog.err"; Get-Content "$wlog.err" -Tail 10 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "      $_" } }
}

Write-Host ''
Write-Host 'Creston Labs is up. Two addresses to use:' -ForegroundColor Green
Write-Host "  Website (clients)     $Website"
Write-Host "  Admin dashboard (you) $AdminUrl"
Write-Host '  Stop everything       npm run down'
Write-Host '  (internal: engine http://127.0.0.1:8002, logs in the logs folder)'
