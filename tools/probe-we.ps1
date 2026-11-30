# Probe where Wallpaper Engine lives and how it records the active wallpaper.
$ErrorActionPreference = 'SilentlyContinue'

Write-Output '--- steam libraryfolders'
$vdf = 'C:\Program Files (x86)\Steam\steamapps\libraryfolders.vdf'
if (Test-Path $vdf) {
  Get-Content $vdf | Where-Object { $_ -match '"path"' } | ForEach-Object { $_.Trim() }
}

Write-Output '--- WE install dirs'
$candidates = @(
  'E:\SteamLibrary\steamapps\common\Wallpaper Engine',
  'C:\Program Files (x86)\Steam\steamapps\common\Wallpaper Engine',
  'D:\SteamLibrary\steamapps\common\Wallpaper Engine'
)
foreach ($c in $candidates) {
  if (Test-Path $c) {
    Write-Output "FOUND $c"
    Get-ChildItem $c -Filter '*.exe' | Select-Object -First 6 | ForEach-Object { Write-Output ("  exe " + $_.Name) }
  }
}

Write-Output '--- appdata roaming'
Get-ChildItem $env:APPDATA -Directory | Where-Object { $_.Name -match 'Wallpaper' } | ForEach-Object {
  Write-Output $_.FullName
  Get-ChildItem $_.FullName | Select-Object -First 10 | ForEach-Object { Write-Output ("  " + $_.Name) }
}

Write-Output '--- localappdata'
Get-ChildItem $env:LOCALAPPDATA -Directory | Where-Object { $_.Name -match 'Wallpaper' } | ForEach-Object {
  Write-Output $_.FullName
  Get-ChildItem $_.FullName | Select-Object -First 10 | ForEach-Object { Write-Output ("  " + $_.Name) }
}

Write-Output '--- running we processes'
Get-Process | Where-Object { $_.ProcessName -match 'wallpaper' } | ForEach-Object { Write-Output ("proc " + $_.ProcessName + " " + $_.Id) }

Write-Output '--- registry'
Get-ItemProperty 'HKCU:\Software\WallpaperEngine' | Format-List | Out-String | Write-Output
