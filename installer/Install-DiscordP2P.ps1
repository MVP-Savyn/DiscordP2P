param(
    [string]$Mode = "",
    [string]$AppDir = (Join-Path $env:LOCALAPPDATA "DiscordP2P"),
    [switch]$Uninstall,
    [switch]$RestartDiscord
)

$ErrorActionPreference = "Stop"

$DiscordFlavors = @("Discord", "DiscordPTB", "DiscordCanary")

function Get-DiscordInstalls {
    $results = @()
    foreach ($flavor in $DiscordFlavors) {
        $root = Join-Path $env:LOCALAPPDATA $flavor
        if (-not (Test-Path $root)) { continue }
        $appDirs = Get-ChildItem -Path $root -Directory -Filter "app-*" -ErrorAction SilentlyContinue |
            Sort-Object {
                $ver = $_.Name -replace '^app-', ''
                try { [version]$ver } catch { [version]"0.0.0.0" }
            }
        if (-not $appDirs -or $appDirs.Count -eq 0) { continue }
        $latest = $appDirs[-1]
        $resDir = Join-Path $latest.FullName "resources"
        if (Test-Path $resDir) {
            $results += [PSCustomObject]@{
                Flavor       = $flavor
                RootDir      = $root
                AppDir       = $latest.FullName
                ResourcesDir = $resDir
                UpdateExe    = Join-Path $root "Update.exe"
                ExeName      = "$flavor.exe"
            }
        }
    }
    return $results
}

function Stop-DiscordP2PProcesses {
    $names = @("DiscordP2P-Standalone", "discordp2p-core", "DiscordP2P-VencordHelper", "cloudflared")
    foreach ($n in $names) {
        try {
            Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        } catch {}
    }
    Start-Sleep -Milliseconds 350
}

function Test-IsOurShimPath([string]$TargetPath) {
    if ([string]::IsNullOrWhiteSpace($TargetPath)) { return $false }
    return ($TargetPath -match 'chain-loader\.js') -or
           ($TargetPath -match 'DiscordP2P\\bundles') -or
           ($TargetPath -match 'DiscordP2P\\vencord-dist')
}

function Get-RequireTargetFromFile([string]$FilePath) {
    try {
        if (-not (Test-Path $FilePath -PathType Leaf)) { return $null }
        $fi = Get-Item $FilePath -ErrorAction SilentlyContinue
        if (-not $fi -or $fi.Length -gt 524288) { return $null }
        $bytes = [System.IO.File]::ReadAllBytes($FilePath)
        $txt = [System.Text.Encoding]::UTF8.GetString($bytes)
        if ($txt -match 'require\(\s*["'']([^"'']+)["'']\s*\)') {
            return ($Matches[1] -replace '\\\\', '\' -replace '\\"', '"')
        }
    } catch {}
    return $null
}

function Show-ErrorMessageBox([string]$Title, [string]$Message) {
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        [System.Windows.Forms.MessageBox]::Show(
            $Message,
            $Title,
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
        return
    } catch {}
    try {
        $wshell = New-Object -ComObject WScript.Shell
        $wshell.Popup($Message, 0, $Title, 16) | Out-Null
    } catch {}
}

function Read-SavedTargetPatcher([string]$Dir) {
    try {
        $cfg = Join-Path $Dir "addon-target.json"
        if (-not (Test-Path $cfg -PathType Leaf)) { return $null }
        $json = Get-Content -Path $cfg -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($json -and $json.targetPatcher) {
            return [string]$json.targetPatcher
        }
    } catch {}
    return $null
}

function Write-JsRequireShim([string]$ResourcesDir, [string]$TargetPatcher) {
    $appFolder = Join-Path $ResourcesDir "app"
    if (-not (Test-Path $appFolder)) {
        New-Item -ItemType Directory -Path $appFolder -Force | Out-Null
    }
    $escaped = $TargetPatcher.Replace('\', '\\').Replace('"', '\"')
    $indexContent = "require(`"$escaped`");`n"
    $pkgContent = "{`"name`":`"discord`",`"main`":`"index.js`"}`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText((Join-Path $appFolder "index.js"), $indexContent, $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $appFolder "package.json"), $pkgContent, $utf8NoBom)
}

function Restore-DiscordInstall([PSCustomObject]$Inst, [string]$SavedTarget) {
    $res = $Inst.ResourcesDir
    $appFolder = Join-Path $res "app"
    $appIndex = Join-Path $appFolder "index.js"
    $appAsar = Join-Path $res "app.asar"
    $origAsar = Join-Path $res "_app.asar"

    $hasValidPreviousMod = (-not [string]::IsNullOrWhiteSpace($SavedTarget)) -and
                           (-not (Test-IsOurShimPath $SavedTarget)) -and
                           (Test-Path $SavedTarget -PathType Leaf)

    if ((Test-Path $origAsar) -and $hasValidPreviousMod) {
        # Restore previous third-party mod (Vencord / Equicord)
        if ((Test-Path $appAsar -PathType Leaf) -and ((Get-Item $appAsar).Length -lt 65536)) {
            $asarTarget = Get-RequireTargetFromFile $appAsar
            if (Test-IsOurShimPath $asarTarget) {
                Remove-Item -Path $appAsar -Force -ErrorAction SilentlyContinue
            }
        }
        Write-JsRequireShim -ResourcesDir $res -TargetPatcher $SavedTarget
        return
    }

    # Otherwise remove our injector and restore original _app.asar -> app.asar
    if (Test-Path $appIndex -PathType Leaf) {
        $idxTarget = Get-RequireTargetFromFile $appIndex
        if (Test-IsOurShimPath $idxTarget) {
            Remove-Item -Path $appFolder -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    if ((Test-Path $appAsar -PathType Leaf) -and ((Get-Item $appAsar).Length -lt 65536)) {
        $asarTarget = Get-RequireTargetFromFile $appAsar
        if (Test-IsOurShimPath $asarTarget) {
            Remove-Item -Path $appAsar -Force -ErrorAction SilentlyContinue
        }
    }
    if ((Test-Path $origAsar) -and (-not (Test-Path $appAsar))) {
        Move-Item -Path $origAsar -Destination $appAsar -Force
    }
}

function Invoke-FullUninstall {
    # a) Stop any running DiscordP2P background processes first
    Stop-DiscordP2PProcesses

    # b) Restore all Discord variants (Discord, PTB, Canary)
    $savedTarget = Read-SavedTargetPatcher $AppDir
    $installs = Get-DiscordInstalls
    foreach ($inst in $installs) {
        try {
            Restore-DiscordInstall -Inst $inst -SavedTarget $savedTarget
        } catch {}
    }

    # c) Remove %LOCALAPPDATA%\DiscordP2P completely
    if (Test-Path $AppDir) {
        for ($i = 0; $i -lt 5; $i++) {
            try {
                Remove-Item -Path $AppDir -Recurse -Force -ErrorAction Stop
                break
            } catch {
                Start-Sleep -Milliseconds 300
            }
        }
    }

    # d) Clean residual Uninstall registry keys, context menu, autostart & shortcuts
    $uninstRoot = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall"
    if (Test-Path $uninstRoot) {
        Get-ChildItem -Path $uninstRoot -ErrorAction SilentlyContinue | ForEach-Object {
            try {
                $dn = (Get-ItemProperty -Path $_.PSPath -Name "DisplayName" -ErrorAction SilentlyContinue).DisplayName
                if ($dn -and ($dn -like "*DiscordP2P*")) {
                    Remove-Item -Path $_.PSPath -Recurse -Force -ErrorAction SilentlyContinue
                }
            } catch {}
        }
    }

    Remove-Item -Path "HKCU:\Software\Classes\*\shell\DiscordP2P" -Recurse -Force -ErrorAction SilentlyContinue
    try {
        Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "DiscordP2P" -ErrorAction SilentlyContinue
    } catch {}

    $shortcutDirs = @(
        [Environment]::GetFolderPath("Programs"),
        (Join-Path ([Environment]::GetFolderPath("Programs")) "DiscordP2P"),
        [Environment]::GetFolderPath("Desktop")
    )
    foreach ($d in $shortcutDirs) {
        if (-not $d) { continue }
        $lnk = Join-Path $d "DiscordP2P.lnk"
        if (Test-Path $lnk) { Remove-Item -Path $lnk -Force -ErrorAction SilentlyContinue }
    }
    $startMenuFolder = Join-Path ([Environment]::GetFolderPath("Programs")) "DiscordP2P"
    if (Test-Path $startMenuFolder) {
        Remove-Item -Path $startMenuFolder -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Test-UsableVencordPatcher([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path) -or (Test-IsOurShimPath $Path) -or (-not (Test-Path $Path -PathType Leaf))) {
        return $false
    }
    if ($Path -like "*\Vencord\dist\patcher.js") {
        try {
            $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
            if ($raw.Contains("migrateLegacyToAsar")) { return $false }
        } catch {}
    }
    return $true
}

function Get-VencordSnapshot([object[]]$DiscordInstalls) {
    $vencordRoot = Join-Path $env:APPDATA "Vencord"
    $patcherCandidates = @(
        (Join-Path $vencordRoot "dist\patcher.js"),
        (Join-Path $vencordRoot "dist\desktop\patcher.js"),
        (Join-Path $vencordRoot "vencord.asar"),
        (Join-Path $vencordRoot "desktop.asar")
    )
    $latestPatcherTick = [int64]0
    $patcherPath = $null
    foreach ($p in $patcherCandidates) {
        if (Test-UsableVencordPatcher $p) {
            $tick = (Get-Item $p -ErrorAction SilentlyContinue).LastWriteTimeUtc.Ticks
            if ($tick -gt $latestPatcherTick) {
                $latestPatcherTick = $tick
                $patcherPath = $p
            }
        }
    }

    $patchedCount = 0
    $latestDiscordTick = [int64]0
    foreach ($inst in $DiscordInstalls) {
        $res = $inst.ResourcesDir
        $appAsar = Join-Path $res "app.asar"
        $origAsar = Join-Path $res "_app.asar"
        $appIdx = Join-Path $res "app\index.js"

        $shimTarget = $null
        $shimTick = [int64]0
        if (Test-Path $appIdx -PathType Leaf) {
            $t = Get-RequireTargetFromFile $appIdx
            if ($t -and ($t -match "Vencord") -and (-not (Test-IsOurShimPath $t))) {
                $shimTarget = $t
                $shimTick = (Get-Item $appIdx -ErrorAction SilentlyContinue).LastWriteTimeUtc.Ticks
            }
        }
        if (-not $shimTarget -and (Test-Path $origAsar) -and (Test-Path $appAsar -PathType Leaf)) {
            $t = Get-RequireTargetFromFile $appAsar
            if ($t -and ($t -match "Vencord") -and (-not (Test-IsOurShimPath $t))) {
                $shimTarget = $t
                $shimTick = (Get-Item $appAsar -ErrorAction SilentlyContinue).LastWriteTimeUtc.Ticks
            }
        }
        if ($shimTarget) {
            $patchedCount++
            if ($shimTick -gt $latestDiscordTick) { $latestDiscordTick = $shimTick }
        }
    }

    return [PSCustomObject]@{
        PatcherPath       = $patcherPath
        LatestPatcherTick = $latestPatcherTick
        PatchedCount      = $patchedCount
        LatestDiscordTick = $latestDiscordTick
    }
}

function Test-VencordInstallOrRepair([PSCustomObject]$BeforeSnap, [PSCustomObject]$NowSnap) {
    if (-not $NowSnap -or (-not $NowSnap.PatcherPath) -or ($NowSnap.PatchedCount -le 0)) {
        return $false
    }
    $isFreshInstall = ($BeforeSnap.PatchedCount -eq 0) -and ($NowSnap.PatchedCount -gt 0)
    $isAdditionalInstall = ($NowSnap.PatchedCount -gt $BeforeSnap.PatchedCount)
    $isRepairOrReinstall = ($NowSnap.PatchedCount -ge $BeforeSnap.PatchedCount) -and (
        ($NowSnap.LatestDiscordTick -gt $BeforeSnap.LatestDiscordTick) -or
        ($NowSnap.LatestPatcherTick -gt $BeforeSnap.LatestPatcherTick)
    )
    return ($isFreshInstall -or $isAdditionalInstall -or $isRepairOrReinstall)
}

function Invoke-OfficialVencordFlow {
    # a) Stop Discord processes cleanly so VencordInstaller never hits locked files
    foreach ($flavor in $DiscordFlavors) {
        try {
            Get-Process -Name $flavor -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        } catch {}
    }
    Start-Sleep -Milliseconds 500

    # b) Cleanly restore Discord to vanilla state if _app.asar exists (prevents VencordInstaller "rename app.asar app.asar.tmp" error)
    $installs = Get-DiscordInstalls
    foreach ($inst in $installs) {
        $res = $inst.ResourcesDir
        $appFolder = Join-Path $res "app"
        $appIdx = Join-Path $appFolder "index.js"
        $appAsar = Join-Path $res "app.asar"
        $origAsar = Join-Path $res "_app.asar"
        if (Test-Path $origAsar) {
            if ((Test-Path $appIdx -PathType Leaf) -and ((Get-Item $appIdx).Length -lt 65536)) {
                Remove-Item -Path $appFolder -Recurse -Force -ErrorAction SilentlyContinue
            }
            if ((Test-Path $appAsar -PathType Leaf) -and ((Get-Item $appAsar).Length -lt 524288)) {
                Remove-Item -Path $appAsar -Force -ErrorAction SilentlyContinue
            }
            if (-not (Test-Path $appAsar)) {
                Move-Item -Path $origAsar -Destination $appAsar -Force
            }
        }
    }

    # b) Download latest official VencordInstaller.exe to %TEMP%
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $vcExe = Join-Path ([System.IO.Path]::GetTempPath()) ("VencordInstaller-DiscordP2P-" + [Guid]::NewGuid().ToString("N") + ".exe")
    $vcUrl = "https://github.com/Vencord/Installer/releases/latest/download/VencordInstaller.exe"
    try {
        $wc = New-Object System.Net.WebClient
        $wc.Headers.Add("User-Agent", "DiscordP2P-Installer/2.7.0")
        $wc.DownloadFile($vcUrl, $vcExe)
        if (-not (Test-Path $vcExe -PathType Leaf) -or (Get-Item $vcExe).Length -lt 100000) {
            throw "Descarga incompleta de VencordInstaller.exe."
        }
    } catch {
        Remove-Item -Path $vcExe -Force -ErrorAction SilentlyContinue
        Show-ErrorMessageBox `
            -Title "DiscordP2P - Error al descargar VencordInstaller" `
            -Message "No se pudo descargar el instalador oficial de Vencord desde GitHub.`r`n`r`nComprueba tu conexion a Internet y vuelve a abrir el instalador de DiscordP2P."
        exit 1
    }

    # c) Save pre-launch snapshot and launch VencordInstaller.exe
    $beforeSnap = Get-VencordSnapshot $installs
    $proc = $null
    $detectedInstallOrRepair = $false
    try {
        $proc = Start-Process -FilePath $vcExe -PassThru

        # d) Poll until user clicks Install or Reinstall/Repair (ignoring Uninstall and other buttons)
        while (-not $proc.HasExited) {
            Start-Sleep -Milliseconds 400
            $nowSnap = Get-VencordSnapshot $installs
            if (Test-VencordInstallOrRepair -BeforeSnap $beforeSnap -NowSnap $nowSnap) {
                # Give VencordInstaller enough time to finish all file writes and UI updates
                Start-Sleep -Milliseconds 2000
                $confirmSnap = Get-VencordSnapshot $installs
                if (Test-VencordInstallOrRepair -BeforeSnap $beforeSnap -NowSnap $confirmSnap) {
                    $detectedInstallOrRepair = $true
                    break
                }
            }
        }
        if (-not $detectedInstallOrRepair) {
            # Final check right after exit in case the user closed immediately after installing
            $afterSnap = Get-VencordSnapshot $installs
            if (Test-VencordInstallOrRepair -BeforeSnap $beforeSnap -NowSnap $afterSnap) {
                $detectedInstallOrRepair = $true
            }
        }
    } finally {
        # e) Close VencordInstaller.exe and remove temporary .exe from %TEMP%
        if ($proc -and (-not $proc.HasExited)) {
            try { $null = $proc.CloseMainWindow() } catch {}
            Start-Sleep -Milliseconds 500
            if (-not $proc.HasExited) {
                try { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue } catch {}
            }
        }
        Start-Sleep -Milliseconds 300
        Remove-Item -Path $vcExe -Force -ErrorAction SilentlyContinue
    }

    if (-not $detectedInstallOrRepair) {
        try {
            if (-not (Test-Path $AppDir)) { New-Item -ItemType Directory -Path $AppDir -Force | Out-Null }
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText((Join-Path $AppDir "active-mode.txt"), "aborted", $utf8NoBom)
        } catch {}
        Show-ErrorMessageBox `
            -Title "DiscordP2P - Instalacion de Vencord no completada" `
            -Message "No se completo la instalacion ni la reparacion de Vencord (si cerraste VencordInstaller sin instalar o pulsaste Desinstalar, Discord no ha sido modificado).`r`n`r`nVuelve a abrir el instalador de DiscordP2P e intentalo de nuevo pulsando 'Install' o 'Reinstall/Repair' en VencordInstaller."
        exit 1
    }

    # Chain DiscordP2P Add-on on top of the freshly installed official Vencord
    $helper = Join-Path $AppDir "DiscordP2P-VencordHelper.exe"
    $bundles = Join-Path $AppDir "bundles"
    & $helper --inject-mode existing $bundles
    $rc = $LASTEXITCODE
    if ($rc -eq 0) {
        Restore-OuterAddonChains -HelperPath $helper
    }
    exit $rc
}

function Restore-OuterAddonChains([string]$HelperPath) {
    $ccLoader = Join-Path $env:LOCALAPPDATA "CinemaCord\addon-dist\chain-loader.js"
    $ccCfgPath = Join-Path $env:LOCALAPPDATA "CinemaCord\addon-target.json"
    if ((Test-Path $ccLoader -PathType Leaf) -and (Test-Path $ccCfgPath -PathType Leaf)) {
        try {
            $ccCfg = Get-Content -Path $ccCfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($ccCfg.targetPatcher -and ($ccCfg.targetPatcher -like "*DiscordP2P*chain-loader.js")) {
                & $HelperPath --wrap-outer-chain $ccLoader
            }
        } catch {}
    }
}

# --- Main entry point ---
if ($Uninstall) {
    Invoke-FullUninstall
    exit 0
}

if ($RestartDiscord) {
    $helper = Join-Path $AppDir "DiscordP2P-VencordHelper.exe"
    $bundles = Join-Path $AppDir "bundles"
    if (Test-Path $helper) {
        & $helper --restart-discord-auto $bundles
    }
    exit 0
}

$cleanMode = if ($Mode) { $Mode.Trim().ToLowerInvariant() } else { "" }
if ($cleanMode -eq "vencord") {
    Invoke-OfficialVencordFlow
} elseif ($cleanMode -in @("equicord", "existing", "minimal")) {
    $helper = Join-Path $AppDir "DiscordP2P-VencordHelper.exe"
    $bundles = Join-Path $AppDir "bundles"
    & $helper --inject-mode $cleanMode $bundles
    $rc = $LASTEXITCODE
    if ($rc -eq 0 -and $cleanMode -eq "existing") {
        Restore-OuterAddonChains -HelperPath $helper
    }
    exit $rc
} else {
    exit 0
}
