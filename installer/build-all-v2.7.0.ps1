$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "=== 1. Verifying PowerShell syntax of Install-DiscordP2P.ps1 ==="
$tokens = $null
$parseErrors = $null
[System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $Root "installer\Install-DiscordP2P.ps1"),
    [ref]$tokens,
    [ref]$parseErrors
) | Out-Null
if ($parseErrors -and $parseErrors.Count -gt 0) {
    foreach ($e in $parseErrors) { Write-Error "Syntax error: $($e.Message) (Line $($e.Extent.StartLineNumber))" }
    exit 1
}
Write-Host "PowerShell syntax OK (0 errors)."

Write-Host "=== 2. Syncing plugin to Vencord & Equicord ==="
Copy-Item -Path "plugin\*" -Destination "Vencord\src\userplugins\discordP2P\" -Recurse -Force
Copy-Item -Path "plugin\*" -Destination "Equicord\src\userplugins\discordP2P\" -Recurse -Force

Write-Host "=== 3. Building Addon, Vencord & Equicord Bundles ==="
node addon/build-addon.mjs
$localAddon = Join-Path $env:LOCALAPPDATA "DiscordP2P\bundles\addon-dist"
if (Test-Path $localAddon) { Copy-Item -Path "release-out\bundles\addon-dist\*" -Destination $localAddon -Recurse -Force }
if (Test-Path "release-out\DiscordP2P-Addon.zip") { Remove-Item "release-out\DiscordP2P-Addon.zip" -Force }
Compress-Archive -Path "release-out\bundles\addon-dist\*" -DestinationPath "release-out\DiscordP2P-Addon.zip" -Force

Push-Location Vencord; pnpm build; Pop-Location
Copy-Item -Path "Vencord\dist\*" -Destination "release-out\bundles\vencord-dist\" -Recurse -Force
Copy-Item -Path "Vencord\dist\*" -Destination "release-out\bundles\minimal-dist\" -Recurse -Force
if (Test-Path "release-out\DiscordP2P-Vencord-Bundle.zip") { Remove-Item "release-out\DiscordP2P-Vencord-Bundle.zip" -Force }
Compress-Archive -Path "release-out\bundles\vencord-dist\*" -DestinationPath "release-out\DiscordP2P-Vencord-Bundle.zip" -Force

Push-Location Equicord; pnpm build; Pop-Location
Copy-Item -Path "Equicord\dist\*" -Destination "release-out\bundles\equicord-dist\" -Recurse -Force
if (Test-Path "release-out\DiscordP2P-Equicord-Bundle.zip") { Remove-Item "release-out\DiscordP2P-Equicord-Bundle.zip" -Force }
Compress-Archive -Path "release-out\bundles\equicord-dist\*" -DestinationPath "release-out\DiscordP2P-Equicord-Bundle.zip" -Force

Write-Host "=== 4. Building Rust Core / Standalone ==="
$env:PATH = "C:\Users\T0xic\scoop\apps\mingw\current\bin;" + $env:PATH
Push-Location rust-standalone
cargo build --release
Pop-Location
Copy-Item -Path "rust-standalone\target\release\DiscordP2P-Standalone.exe" -Destination "release-out\DiscordP2P-Standalone.exe" -Force

Write-Host "=== 5. Compiling Inno Setup Installer ==="
& "C:\Users\T0xic\AppData\Local\Programs\Inno Setup 6\ISCC.exe" "installer\DiscordP2P.iss"
if ($LASTEXITCODE -ne 0) {
    Write-Error "ISCC.exe failed with exit code $LASTEXITCODE"
    exit $LASTEXITCODE
}

Write-Host "=== BUILD COMPLETE ==="
Get-ChildItem release-out\DiscordP2P-*.exe, release-out\DiscordP2P-*.zip | Select-Object Name, Length, LastWriteTime
