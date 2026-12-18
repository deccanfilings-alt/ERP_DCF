# dfw: the Deccan Filings Workspace app from the terminal (0.1.14+).
#
#   dfw status   installed version, newest version, and any update waiting
#   dfw check    check for a new version now (downloads and verifies it)
#   dfw update   check, download, verify and install now; the app reopens
#
# This script downloads nothing itself. It asks the app (starting it if it
# isn't running), and the app does the work with its own signature and
# checksum checks, then writes its answer to a temp file this script prints.

param([Parameter(Position = 0)][string]$Command = "help")

$ErrorActionPreference = "Stop"
$cmd = $Command.Trim().ToLowerInvariant()

function Show-Help {
  Write-Host "Deccan Filings Workspace"
  Write-Host ""
  Write-Host "  dfw status   Installed version, newest version, and any update waiting"
  Write-Host "  dfw check    Check for a new version now"
  Write-Host "  dfw update   Download and install the newest version now (the app reopens)"
}

if (@("status", "check", "update") -notcontains $cmd) {
  Show-Help
  if ($cmd -ne "help" -and $cmd -ne "-h" -and $cmd -ne "--help" -and $cmd -ne "/?") { exit 2 }
  exit 0
}

$exe = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) "Deccan Filings Workspace.exe"
if (-not (Test-Path -LiteralPath $exe)) {
  Write-Host "Can't find the app at $exe. Reinstall it from the CRM (Workspace page)."
  exit 1
}

$reply = Join-Path ([System.IO.Path]::GetTempPath()) ("dfw-reply-" + [guid]::NewGuid().ToString() + ".json")
$running = @(Get-Process -Name "Deccan Filings Workspace" -ErrorAction SilentlyContinue).Count -gt 0

switch ($cmd) {
  "status" { Write-Host "Asking the app..." }
  "check" { Write-Host "Checking for a new version (a download can take a few minutes)..." }
  "update" { Write-Host "Getting the newest version (a download can take a few minutes)..." }
}
if (-not $running) { Write-Host "The app wasn't open, so it is starting." }

Start-Process -FilePath $exe -ArgumentList @("--dfw-cmd=$cmd", "`"--dfw-reply=$reply`"")

# Status is quick; a check or update may download the installer first.
$limit = if ($cmd -eq "status") { 90 } else { 900 }
$waited = 0
while (-not (Test-Path -LiteralPath $reply) -and $waited -lt $limit) {
  Start-Sleep -Seconds 1
  $waited++
  if ($waited % 15 -eq 0) { Write-Host "  still working ($waited s)..." }
}

if (-not (Test-Path -LiteralPath $reply)) {
  Write-Host "The app didn't answer in time. Open it from the Start menu and try again."
  exit 1
}

try {
  $r = Get-Content -LiteralPath $reply -Raw -Encoding UTF8 | ConvertFrom-Json
} finally {
  Remove-Item -LiteralPath $reply -Force -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host ("Installed: " + $r.installed)
if ($r.latest) { Write-Host ("Newest:    " + $r.latest) }
if ($r.pending) { Write-Host ("Waiting:   " + $r.pending + " (downloaded and verified)") }
if ($r.downloading) { Write-Host "Download:  under way" }
if (-not $r.paired) { Write-Host "Paired:    no (pair with the CRM to get updates)" }
if ($r.checkedAt) { Write-Host ("Checked:   " + ([datetime]$r.checkedAt).ToLocalTime().ToString("d MMM yyyy, h:mm tt")) }
Write-Host ""
Write-Host $r.message
if (-not $r.ok) { exit 1 }
exit 0
