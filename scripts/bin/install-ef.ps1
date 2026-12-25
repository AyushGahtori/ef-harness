<#
.SYNOPSIS
  One-time setup: adds this folder (which holds `ef`) to your USER PATH, so `ef` works from any folder.

.DESCRIPTION
  Changes only the current user's PATH (HKCU\Environment). No admin rights, no system settings, no other files.
  Open a new terminal after it runs. Running it again does nothing if the folder is already on PATH.

  Run once from PowerShell:
    powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\dev\Desktop\ef harness\ef-harness\scripts\bin\install-ef.ps1"

.PARAMETER DryRun
  Print what would change, and change nothing.
#>
param([switch]$DryRun)

$ErrorActionPreference = 'Stop'
$bin = $PSScriptRoot
$shim = Join-Path $bin 'ef.cmd'
if (-not (Test-Path -LiteralPath $shim)) {
  throw "ef.cmd was not found next to this script ($shim). Run this file from the ef-harness repository."
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Warning 'node was not found on PATH. ef needs Node.js 22.15 or newer; install it, then run ef.'
}

function Get-NormalizedPath([string]$p) { return $p.Trim().TrimEnd('\').ToLowerInvariant() }

$current = [Environment]::GetEnvironmentVariable('Path', 'User')
$entries = @()
if ($current) { $entries = @($current.Split(';') | Where-Object { $_.Trim() -ne '' }) }
$target = Get-NormalizedPath $bin
if ($entries | Where-Object { (Get-NormalizedPath $_) -eq $target }) {
  Write-Output "ef is already on your user PATH: $bin"
  Write-Output 'Open a new terminal and run: ef'
  exit 0
}

$updated = (@($entries) + $bin) -join ';'
if ($DryRun) {
  Write-Output "DRY RUN: would append to the user PATH: $bin"
  Write-Output "DRY RUN: user PATH would have $($entries.Count + 1) entries (was $($entries.Count))."
  exit 0
}
[Environment]::SetEnvironmentVariable('Path', $updated, 'User')
Write-Output "Added $bin to your user PATH."
Write-Output 'Open a NEW terminal, then run from any folder:  ef'
