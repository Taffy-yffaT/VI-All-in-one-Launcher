# Inspect the Wallpaper Engine installation: config.json + workshop projects.
$ErrorActionPreference = 'SilentlyContinue'
$we = 'E:\SteamLibrary\steamapps\common\wallpaper_engine'
Write-Output "--- files in $we"
Get-ChildItem $we -File | Select-Object -First 25 | ForEach-Object { Write-Output ("  " + $_.Name + "  " + $_.Length) }
Write-Output '--- config.json keys'
$cfg = Join-Path $we 'config.json'
if (Test-Path $cfg) {
  $j = Get-Content $cfg -Raw | ConvertFrom-Json
  $j.PSObject.Properties.Name | ForEach-Object { Write-Output ("  top: " + $_) }
  if ($j.general) { $j.general.PSObject.Properties.Name | ForEach-Object { Write-Output ("  general: " + $_) } }
  if ($j.general.wallpaper) { $j.general.wallpaper | ConvertTo-Json -Depth 4 | Write-Output }
  if ($j.PSObject.Properties.Name -contains 'SteamUser') { $j.SteamUser | ConvertTo-Json -Depth 4 | Write-Output }
}
Write-Output '--- recent/current wallpaper hints'
if (Test-Path $cfg) {
  Select-String -Path $cfg -Pattern '431960|wallpaper|project.json' -SimpleMatch:$false | Select-Object -First 15 | ForEach-Object { Write-Output ("  " + $_.Line.Trim().Substring(0, [Math]::Min(160, $_.Line.Trim().Length))) }
}
Write-Output '--- previews dir'
Get-ChildItem (Join-Path $we 'previews') -ErrorAction SilentlyContinue | Select-Object -First 5 | ForEach-Object { Write-Output ("  " + $_.Name) }
