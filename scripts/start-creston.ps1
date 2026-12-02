<#
.SYNOPSIS
  Starts the Creston Labs stack locally, in order, and waits until each part answers.

    1. Reconstruction engine (PropertyAI, FastAPI)   http://127.0.0.1:8002
    2. Client portal + founder ops (WorldSmith)      http://127.0.0.1:3100   (/ops for founders)
    3. Operations workspace (studio)                 http://localhost:3000
    4. Processing worker (optional, -Worker)         polls the portal for approved jobs

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\start-creston.ps1
  powershell -ExecutionPolicy Bypass -File scripts\start-creston.ps1 -Worker
  powershell -ExecutionPolicy Bypass -File scripts\start-creston.ps1 -Stop

  Logs go to logs\engine-8002.log, logs\portal-3100.log, logs\studio-3000.log, logs\worker.log.
  No secret is printed: the script only reports whether required variables are set.
#>
param(
  [switch]$Worker,
  [switch]$Stop,
  [int]$TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Engine = Join-Path $Root 'propertyai\floor_plan_reconstruction'
$Studio = Join-Path $Root 'propertyai\frontend'
$Logs = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force $Logs | Out-Null

$Services = @(
  @{ Name = 'engine'; Port = 8002; Url = 'http://127.0.0.1:8002/health' },
  @{ Name = 'portal'; Port = 3100; Url = 'http://127.0.0.1:3100/login' },
  @{ Name = 'studio'; Port = 3000; Url = 'http://localhost:3000/' }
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
$studioEnv = Read-EnvKeys (Join-Path $Studio '.env.local')

foreach ($k in 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'PRODUCTION_BACKEND_SECRET') {
  if (-not $portalEnv[$k]) { $problems += "Portal .env.local is missing $k" }
}
if (-not $engineEnv['PRODUCTION_BACKEND_SECRET']) { $problems += 'Engine .env is missing PRODUCTION_BACKEND_SECRET' }
elseif ($portalEnv['PRODUCTION_BACKEND_SECRET'] -and $engineEnv['PRODUCTION_BACKEND_SECRET'] -ne $portalEnv['PRODUCTION_BACKEND_SECRET']) {
  $problems += 'PRODUCTION_BACKEND_SECRET differs between the portal .env.local and the engine .env: pulls and deliveries will be refused (403)'
}
if ($engineEnv['CRESTION_PORTAL_URL'] -and $engineEnv['CRESTION_PORTAL_URL'] -notmatch '127\.0\.0\.1:3100|localhost:3100') {
  Write-Host "    note: engine CRESTION_PORTAL_URL points at $($engineEnv['CRESTION_PORTAL_URL']), not the local portal" -ForegroundColor Yellow
}
if ($studioEnv['NEXT_PUBLIC_RECONSTRUCTION_URL'] -and $studioEnv['NEXT_PUBLIC_RECONSTRUCTION_URL'] -notmatch ':8002') {
  Write-Host "    note: studio NEXT_PUBLIC_RECONSTRUCTION_URL is $($studioEnv['NEXT_PUBLIC_RECONSTRUCTION_URL'])" -ForegroundColor Yellow
}
$python = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $python) { $problems += 'python is not on PATH (needed for the engine)' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $problems += 'node is not on PATH (needed for the portal and studio)' }
if (-not (Test-Path (Join-Path $Root 'node_modules\next'))) { $problems += 'Portal dependencies missing: run npm install in the repository root' }
if (-not (Test-Path (Join-Path $Studio 'node_modules\next'))) { $problems += 'Studio dependencies missing: run npm install in propertyai\frontend' }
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

$ok = Start-CrestonService $Services[1] 'node' @('node_modules\next\dist\bin\next', 'dev', '-p', '3100', '-H', '127.0.0.1') $Root
if (-not $ok) { Write-Bad 'Portal failed.'; exit 1 }

$ok = Start-CrestonService $Services[2] 'node' @('node_modules\next\dist\bin\next', 'dev', '-p', '3000') $Studio
if (-not $ok) { Write-Bad 'Studio failed.'; exit 1 }

# --- Cross-checks ----------------------------------------------------------
Write-Step 'Checking the studio can reach the engine (CORS)'
try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8002/health' -Headers @{ Origin = 'http://localhost:3000' } -UseBasicParsing -TimeoutSec 5
  if ($r.Headers['Access-Control-Allow-Origin']) { Write-Ok 'engine allows http://localhost:3000' }
  else { Write-Bad 'engine does not allow http://localhost:3000: add it to FRONTEND_URLS in the engine .env' }
} catch { Write-Bad "engine health check failed: $($_.Exception.Message)" }

if ($Worker) {
  Write-Step 'Starting processing worker (polls the portal every 10 s)'
  $venvPy = Join-Path $Engine 'gpu_venv\Scripts\python.exe'
  $wpy = if (Test-Path $venvPy) { $venvPy } else { $python }
  $wlog = Join-Path $Logs 'worker.log'
  $wp = Start-Process -FilePath $wpy -ArgumentList @('worker.py', '--poll', '--portal-url', 'http://127.0.0.1:3100') `
    -WorkingDirectory $Engine -WindowStyle Hidden -RedirectStandardOutput $wlog -RedirectStandardError "$wlog.err" -PassThru
  Start-Sleep -Seconds 4
  if (Get-Process -Id $wp.Id -ErrorAction SilentlyContinue) { Write-Ok "worker running (process $($wp.Id), log $wlog)" }
  else { Write-Bad "worker exited. See $wlog and $wlog.err"; Get-Content "$wlog.err" -Tail 10 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "      $_" } }
}

Write-Host ''
Write-Host 'Creston Labs is up:' -ForegroundColor Green
Write-Host '  Client portal         http://127.0.0.1:3100'
Write-Host '  Founder ops           http://127.0.0.1:3100/ops'
Write-Host '  Operations workspace  http://localhost:3000/requests'
Write-Host '  Engine health         http://127.0.0.1:8002/health'
Write-Host '  Stop everything       powershell -ExecutionPolicy Bypass -File scripts\start-creston.ps1 -Stop'
