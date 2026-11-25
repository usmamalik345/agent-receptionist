# Laptop runner for the LiveKit receptionist worker (Windows PowerShell).
# Loads D:\client\.env.livekit into this process only (values are never printed),
# prebuilds the worker to plain JS once, then runs it with plain node.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root 'package.json'))) { $root = $PSScriptRoot }
Set-Location $root
$envFile = Join-Path $root '.env.livekit'
if (Test-Path $envFile) {
  Get-Content $envFile | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
      [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim('"', "'"), 'Process')
    }
  }
}
# no local VAD / turn detector is used: skip loading the native local-inference model
$env:LIVEKIT_AGENTS_PRELOAD_LOCAL_INFERENCE = '0'
$log = Join-Path $root 'livekit-worker.log'
if (Test-Path $log) { Move-Item $log "$log.prev" -Force }
node scripts\build-agent.mjs *>> $log
node dist-agent\worker.mjs start *>> $log
