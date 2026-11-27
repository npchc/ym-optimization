<#
.SYNOPSIS
    Removes the "Яндекс Музыка (Optimized).lnk" Desktop shortcut created by install-shortcut.ps1.
#>
$desktop = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktop "Yandex Music (Optimized).lnk"

if (Test-Path $shortcutPath) {
    Remove-Item -Path $shortcutPath -Force
    Write-Output "Removed shortcut -> $shortcutPath"
} else {
    Write-Output "Shortcut not found: $shortcutPath"
}
