<#
.SYNOPSIS
    YM Optimization Level 2 Companion Launcher for Yandex Music Desktop.
.DESCRIPTION
    Reads Level 2 Electron/Chromium launch settings directly from the PulseSync
    addon settings file (%APPDATA%\PulseSync\addons\ym-optimization\pulsesync.settings.json)
    and starts Yandex Music Desktop with optimized memory, cache, and process flags.
#>
param(
    [string]$OverrideProfile = "",
    [string[]]$ExtraArgs = @(),
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$ymDir = Join-Path $env:LOCALAPPDATA "Programs\YandexMusic"
$ymExeItem = if (Test-Path $ymDir) {
    Get-ChildItem -Path $ymDir -Filter "*.exe" -File | Where-Object { $_.Name -notlike "Uninstall*" } | Select-Object -First 1
} else { $null }

if (-not $ymExeItem) {
    Write-Error "Yandex Music executable not found in: $ymDir"
    exit 1
}
$ymExe = $ymExeItem.FullName

# Resolve settings written by PulseSync UI
$settingsCandidates = @(
    (Join-Path $env:APPDATA "PulseSync\addons\ym-optimization\pulsesync.settings.json"),
    (Join-Path $PSScriptRoot "..\addon\pulsesync.settings.json")
)

$cfg = [PSCustomObject]@{
    enabled                      = $true
    launcherProfile              = "balanced"
    launcherV8HeapMB             = 256
    launcherCacheMB              = 64
    launcherDisableSiteIsolation = $true
}

foreach ($candidate in $settingsCandidates) {
    if (Test-Path $candidate) {
        try {
            $parsed = Get-Content $candidate -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($null -ne $parsed.enabled) { $cfg.enabled = [bool]$parsed.enabled }
            if ($parsed.launcherProfile) { $cfg.launcherProfile = [string]$parsed.launcherProfile }
            if ($parsed.launcherV8HeapMB) { $cfg.launcherV8HeapMB = [int]$parsed.launcherV8HeapMB }
            if ($parsed.launcherCacheMB) { $cfg.launcherCacheMB = [int]$parsed.launcherCacheMB }
            if ($null -ne $parsed.launcherDisableSiteIsolation) {
                $cfg.launcherDisableSiteIsolation = [bool]$parsed.launcherDisableSiteIsolation
            }
            break
        } catch {
            Write-Warning "Failed to parse settings at $candidate : $_"
        }
    }
}

$profile = if ($OverrideProfile) { $OverrideProfile } else { $cfg.launcherProfile }
if (-not $cfg.enabled -and -not $OverrideProfile) {
    $profile = "off"
}

$v8Heap = [Math]::Max(192, [Math]::Min(512, [int]$cfg.launcherV8HeapMB))
$cacheBytes = [Math]::Max(32, [Math]::Min(256, [int]$cfg.launcherCacheMB)) * 1024 * 1024

$flags = New-Object System.Collections.Generic.List[string]

switch ($profile) {
    "off" {
        # Plain launch without extra flags
    }
    "balanced" {
        $flags.Add("`"--js-flags=--max-old-space-size=$v8Heap --optimize-for-size`"")
        $flags.Add("--disk-cache-size=$cacheBytes")
        $flags.Add("--media-cache-size=$cacheBytes")
        $flags.Add("--disable-background-networking")
        $flags.Add("--disable-component-update")
        $flags.Add("--disable-features=MediaRouter,OptimizationHints")
        if ($cfg.launcherDisableSiteIsolation) {
            $flags.Add("--disable-site-isolation-trials")
            $flags.Add("--process-per-site")
        }
    }
    "low_ram" {
        $lowHeap = [Math]::Min($v8Heap, 256)
        $lowCache = [Math]::Min($cacheBytes, 64 * 1024 * 1024)
        $flags.Add("`"--js-flags=--max-old-space-size=$lowHeap --optimize-for-size`"")
        $flags.Add("--disk-cache-size=$lowCache")
        $flags.Add("--media-cache-size=$lowCache")
        $flags.Add("--gpu-program-cache-size-kb=1024")
        $flags.Add("--disable-background-networking")
        $flags.Add("--disable-component-update")
        $flags.Add("--disable-features=MediaRouter,OptimizationHints,BackForwardCache")
        $flags.Add("--disable-site-isolation-trials")
        $flags.Add("--process-per-site")
    }
    "no_gpu" {
        $lowHeap = [Math]::Min($v8Heap, 256)
        $lowCache = [Math]::Min($cacheBytes, 64 * 1024 * 1024)
        $flags.Add("`"--js-flags=--max-old-space-size=$lowHeap --optimize-for-size`"")
        $flags.Add("--disk-cache-size=$lowCache")
        $flags.Add("--media-cache-size=$lowCache")
        $flags.Add("--disable-gpu")
        $flags.Add("--disable-gpu-compositing")
        $flags.Add("--disable-background-networking")
        $flags.Add("--disable-component-update")
        $flags.Add("--disable-features=MediaRouter,OptimizationHints,BackForwardCache")
        $flags.Add("--disable-site-isolation-trials")
        $flags.Add("--process-per-site")
    }
    default {
        Write-Warning "Unknown profile '$profile', falling back to balanced."
        $flags.Add("`"--js-flags=--max-old-space-size=$v8Heap --optimize-for-size`"")
        $flags.Add("--disk-cache-size=$cacheBytes")
        $flags.Add("--media-cache-size=$cacheBytes")
    }
}

foreach ($arg in $ExtraArgs) {
    if ($arg) { $flags.Add($arg) }
}

if ($DryRun) {
    Write-Output "Profile: $profile"
    Write-Output "Executable: $ymExe"
    Write-Output ("Arguments: " + ($flags -join " "))
    exit 0
}

if ($flags.Count -gt 0) {
    Start-Process -FilePath $ymExe -ArgumentList $flags.ToArray()
} else {
    Start-Process -FilePath $ymExe
}
