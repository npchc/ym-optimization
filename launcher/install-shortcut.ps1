<#
.SYNOPSIS
    Creates a Desktop shortcut "Яндекс Музыка (Optimized).lnk" that launches
    Yandex Music using the Level 2 settings configured in PulseSync UI.
#>
$ErrorActionPreference = "Stop"

$desktop = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktop "Yandex Music (Optimized).lnk"
$vbsPath = Join-Path $PSScriptRoot "launch-silent.vbs"
$ymDir = Join-Path $env:LOCALAPPDATA "Programs\YandexMusic"
$ymExeItem = if (Test-Path $ymDir) {
    Get-ChildItem -Path $ymDir -Filter "*.exe" -File | Where-Object { $_.Name -notlike "Uninstall*" } | Select-Object -First 1
} else { $null }

if (-not (Test-Path $vbsPath)) {
    Write-Error "Missing launcher script: $vbsPath"
    exit 1
}

$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($shortcutPath)
$sc.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$sc.Arguments = "`"$vbsPath`""
$sc.WorkingDirectory = $PSScriptRoot
$sc.Description = "Yandex Music Desktop with YM Optimization Level 2 Electron flags (synced with PulseSync settings)"
if ($ymExeItem) {
    $sc.IconLocation = "$($ymExeItem.FullName),0"
}
$sc.Save()

Write-Output "Created shortcut -> $shortcutPath"
