# Install-and-run smoke test for the Flock Windows NSIS installer.
# Verifies the app starts, the bundled runtime binds loopback, and quitting
# leaves no orphaned node/dsh processes.
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerPath
)

$ErrorActionPreference = "Stop"
$logDir = Join-Path $env:RUNNER_TEMP "flock-windows-smoke"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Dump-Logs {
  Get-ChildItem $logDir -File -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host "===== $($_.Name) ====="
    Get-Content $_.FullName -ErrorAction SilentlyContinue
  }
}

$installRoot = Join-Path $env:TEMP "flock-install-smoke"
if (Test-Path $installRoot) { Remove-Item -Recurse -Force $installRoot }
New-Item -ItemType Directory -Force -Path $installRoot | Out-Null

Write-Host "==> running NSIS silent install"
$proc = Start-Process -FilePath $InstallerPath -ArgumentList "/S", "/D=$installRoot" -Wait -PassThru
if ($proc.ExitCode -ne 0) {
  Dump-Logs
  throw "NSIS install failed with exit code $($proc.ExitCode)"
}

$appDir = Get-ChildItem $installRoot -Directory | Where-Object { $_.Name -eq "Flock" } | Select-Object -First 1
if (-not $appDir) {
  $appDir = Get-ChildItem $installRoot -Directory | Select-Object -First 1
}
$appBin = Join-Path $appDir.FullName "Flock.exe"
if (-not (Test-Path $appBin)) {
  # NSIS per-user installs under the app-name subfolder.
  $candidate = Get-ChildItem $installRoot -Recurse -Filter "Flock.exe" | Select-Object -First 1
  if ($candidate) { $appBin = $candidate.FullName }
}
if (-not (Test-Path $appBin)) {
  Dump-Logs
  throw "Flock.exe not found under $installRoot"
}

Write-Host "==> launching app: $appBin"
$env:DSH_SMOKE_APP = $appBin
$appProc = Start-Process -FilePath $appBin -PassThru
Start-Sleep -Seconds 5
if ($appProc.HasExited) {
  Dump-Logs
  throw "Flock exited immediately after launch"
}

Write-Host "==> waiting for bundled runtime on loopback"
$runtimeReady = $false
for ($i = 0; $i -lt 60; $i++) {
  if ($appProc.HasExited) { break }
  # The app writes runtime.json once the sidecar is Ready.
  $appData = Join-Path $env:APPDATA "Flock"
  $runtimeJson = Join-Path $appData "runtime.json"
  if (Test-Path $runtimeJson) {
    $json = Get-Content $runtimeJson -Raw | ConvertFrom-Json
    try {
      $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$($json.dsh_port)/" -TimeoutSec 3
      if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500) {
        $runtimeReady = $true
        break
      }
    } catch {
      # not ready yet
    }
  }
  Start-Sleep -Seconds 1
}
if (-not $runtimeReady) {
  Dump-Logs
  throw "bundled runtime never became ready on loopback"
}

# Soak then quit; verify no orphaned node/dsh processes remain.
Start-Sleep -Seconds 5
Get-Process -Name "Flock" -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3
$orphans = Get-CimInstance Win32_Process |
  Where-Object { ($_.Name -eq "node.exe" -or $_.Name -eq "dsh.exe") -and $_.CommandLine -match "Flock" }
if ($orphans) {
  $orphans | Format-Table -AutoSize | Out-String | Write-Host
  throw "orphaned Flock child processes found after quit"
}

Write-Host "Smoke test passed: installed, ran, runtime healthy, clean shutdown."
