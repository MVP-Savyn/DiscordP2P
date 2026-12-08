; DiscordP2P Windows Installer (Inno Setup 6)
; Zero-Trace Self-Contained Installer & Uninstaller (GPL-3.0):
;   1. Vencord oficial + DiscordP2P
;   2. Equicord + DiscordP2P
;   3. Solo el plugin Add-on (se añade a tu Vencord o Equicord SIN sustituirlo y sobrevive a sus updates!)
;   4. Parche mínimo en Discord (únicamente DiscordP2P, sin plugins extra)
;   5. App Independiente en 2º plano (Sin parchear Discord — System Tray Rust ~3,8 MB)
;   6. Desinstalar DiscordP2P por completo (restaura Discord y elimina todo rastro)

#define MyAppName "DiscordP2P"
#define MyAppVersion "2.7.0"
#define MyAppPublisher "MVP-Savyn"
#define MyAppURL "https://mvp-savyn.github.io/DiscordP2P/"
#define MyAppExeName "DiscordP2P-Standalone.exe"

[Setup]
AppId={{B48C7E2D-9C41-4F7E-9A72-5E1A8D3C2091}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL=https://github.com/MVP-Savyn/DiscordP2P/issues
AppUpdatesURL=https://github.com/MVP-Savyn/DiscordP2P/releases
LicenseFile=..\LICENSE
DefaultDirName={localappdata}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
DisableDirPage=yes
CreateUninstallRegKey=no
Uninstallable=no
PrivilegesRequired=lowest
OutputDir=..\release-out
OutputBaseFilename=DiscordP2P-Installer
SetupIconFile=assets\discordp2p.ico
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
RestartIfNeededByRun=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#ifdef UseSignTool
SignTool=discordp2p
#endif

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
spanish.WelcomeLabel1=Bienvenido al instalador de DiscordP2P {#MyAppVersion}
spanish.WelcomeLabel2=Envía archivos sin límite de peso por Discord con reproductor de cine integrado, Watch Together y Rich Presence.%n%nPodrás elegir entre:%n1. Instalar Vencord oficial + DiscordP2P%n2. Instalar Equicord + DiscordP2P%n3. Solo el plugin Add-on (añade DiscordP2P a tu Vencord/Equicord SIN sustituirlo)%n4. Parche mínimo en Discord (únicamente DiscordP2P)%n5. Sin parchear Discord (App en 2º plano · System Tray, 100%% ToS Safe)%n6. Desinstalar DiscordP2P por completo (cero rastro en Windows)%n%nSoftware libre bajo licencia GNU GPL v3.0.
spanish.SelectComponentsLabel2=Elige el modo de instalación o desinstalación de DiscordP2P:

[Types]
Name: "vencord"; Description: "1. Con Vencord oficial (instala Vencord + DiscordP2P)"
Name: "equicord"; Description: "2. Con Equicord (instala Equicord + DiscordP2P)"
Name: "existing"; Description: "3. Solo el plugin Add-on (se añade a tu Vencord o Equicord sin sustituirlo)"
Name: "minimal"; Description: "4. Parche mínimo en Discord (únicamente DiscordP2P, sin otros plugins)"
Name: "standalone"; Description: "5. Sin parchear Discord — App en 2º plano (System Tray · 100% ToS Safe)"
Name: "uninstall"; Description: "6. Desinstalar DiscordP2P por completo (restaura Discord y elimina todo rastro)"
Name: "custom"; Description: "Personalizada (combinar parche de Discord + App en System Tray)"; Flags: iscustom

[Components]
; Mutually exclusive Discord patch group
Name: "discordpatch"; Description: "Integración dentro de Discord (elige 1 modo)"; Types: vencord equicord existing minimal
Name: "discordpatch\vencord"; Description: "Instalar Vencord oficial + DiscordP2P"; Types: vencord; Flags: exclusive
Name: "discordpatch\equicord"; Description: "Instalar Equicord + DiscordP2P"; Types: equicord; Flags: exclusive
Name: "discordpatch\existing"; Description: "Solo el plugin Add-on (conserva tu Vencord/Equicord intacto, tus userplugins y sus updates)"; Types: existing; Flags: exclusive
Name: "discordpatch\minimal"; Description: "Parche mínimo solo con DiscordP2P (sin el catálogo de plugins extra)"; Types: minimal; Flags: exclusive

; Independent System Tray Rust app (no Discord patch)
Name: "standalone"; Description: "Sin parchear Discord: App en 2º plano (System Tray · Rust ~3,8 MB · 0 terminales)"; Types: standalone

; Exclusive complete uninstallation mode
Name: "uninstall"; Description: "Desinstalar DiscordP2P por completo (restaura Discord y elimina todo rastro)"; Types: uninstall; Flags: exclusive

[Tasks]
Name: "contextmenu"; Description: "Añadir «Compartir con DiscordP2P» al clic derecho de Windows"; Components: standalone
Name: "autostart"; Description: "Iniciar silenciosamente en segundo plano al encender Windows"; Components: standalone
Name: "desktopicon"; Description: "Crear acceso directo en el Escritorio"; Components: standalone

[Files]
; Installer/Uninstaller PowerShell orchestrator (extracted to {tmp} and deleted automatically)
Source: "Install-DiscordP2P.ps1"; DestDir: "{tmp}"; Flags: ignoreversion deleteafterinstall

; License, Icon, Helper CLI & Rust Core binary (installed ONLY in install modes, never in uninstall)
Source: "..\LICENSE"; DestDir: "{app}"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal standalone; Flags: ignoreversion
Source: "assets\discordp2p.ico"; DestDir: "{app}"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal standalone; Flags: ignoreversion
Source: "..\release-out\DiscordP2P-VencordHelper.exe"; DestDir: "{app}"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal standalone; Flags: ignoreversion
Source: "..\release-out\DiscordP2P-Standalone.exe"; DestDir: "{app}"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal standalone; Flags: ignoreversion

; Mode 1 & Mode 3: Non-destructive Add-on Chain-Loader (chained on top of official Vencord or existing Vencord/Equicord)
Source: "..\release-out\bundles\addon-dist\*"; DestDir: "{app}\bundles\addon-dist"; Components: discordpatch\vencord discordpatch\existing; Flags: ignoreversion recursesubdirs

; Mode 2: Equicord + DiscordP2P bundle
Source: "..\release-out\bundles\equicord-dist\*"; DestDir: "{app}\bundles\equicord-dist"; Components: discordpatch\equicord; Flags: ignoreversion recursesubdirs

; Mode 4: Minimal DiscordP2P-only bundle
Source: "..\release-out\bundles\minimal-dist\*"; DestDir: "{app}\bundles\minimal-dist"; Components: discordpatch\minimal; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Components: standalone; Tasks: desktopicon; Comment: "DiscordP2P — Envía archivos sin límite"

[Registry]
; Right-click context menu for any file (Standalone)
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P"; ValueType: string; ValueName: ""; ValueData: "Compartir con DiscordP2P"; Components: standalone; Tasks: contextmenu
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\{#MyAppExeName}"; Components: standalone; Tasks: contextmenu
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#MyAppExeName}"" ""%1"""; Components: standalone; Tasks: contextmenu

; Autostart silently in background (Standalone)
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "DiscordP2P"; ValueData: """{app}\{#MyAppExeName}"" --silent"; Components: standalone; Tasks: autostart

[Run]
; 1) Apply chosen Discord integration or full uninstallation via temporary PowerShell script
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Mode vencord -AppDir ""{app}"""; Components: discordpatch\vencord; StatusMsg: "Abriendo instalador oficial de Vencord y enlazando DiscordP2P..."; Flags: runhidden waituntilterminated
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Mode equicord -AppDir ""{app}"""; Components: discordpatch\equicord; StatusMsg: "Instalando Equicord + DiscordP2P en Discord..."; Flags: runhidden waituntilterminated
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Mode existing -AppDir ""{app}"""; Components: discordpatch\existing; StatusMsg: "Encadenando Add-on DiscordP2P sobre tu Vencord/Equicord sin sustituirlo..."; Flags: runhidden waituntilterminated
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Mode minimal -AppDir ""{app}"""; Components: discordpatch\minimal; StatusMsg: "Aplicando parche mínimo de DiscordP2P en Discord..."; Flags: runhidden waituntilterminated
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Uninstall -AppDir ""{app}"""; Components: uninstall; StatusMsg: "Desinstalando DiscordP2P por completo y limpiando rastros..."; Flags: runhidden waituntilterminated

; 2) Finish page checkboxes (NEVER shown when uninstalling)
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--restart-discord-auto ""{app}\bundles"""; Description: "Reiniciar Discord ahora para activar DiscordP2P (si lo desmarcas, se activará en el próximo reinicio)"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal; Flags: postinstall runhidden nowait

Filename: "{app}\{#MyAppExeName}"; Description: "Iniciar DiscordP2P en segundo plano ahora (icono junto al reloj)"; Components: standalone; Flags: postinstall nowait skipifsilent

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  Exec('taskkill.exe', '/F /IM DiscordP2P-Standalone.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM cloudflared.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  HasPatch, HasStandalone, HasUninstall: Boolean;
begin
  Result := True;
  if CurPageID = wpSelectComponents then
  begin
    HasPatch := WizardIsComponentSelected('discordpatch\vencord')
             or WizardIsComponentSelected('discordpatch\equicord')
             or WizardIsComponentSelected('discordpatch\existing')
             or WizardIsComponentSelected('discordpatch\minimal');
    HasStandalone := WizardIsComponentSelected('standalone');
    HasUninstall := WizardIsComponentSelected('uninstall');

    if HasUninstall and (HasPatch or HasStandalone) then
    begin
      MsgBox('La opción «Desinstalar DiscordP2P por completo» es exclusiva y no se puede combinar con opciones de instalación.', mbInformation, MB_OK);
      Result := False;
    end
    else if (not HasPatch) and (not HasStandalone) and (not HasUninstall) then
    begin
      MsgBox('Debes seleccionar al menos un modo de instalación o desinstalación para continuar.', mbInformation, MB_OK);
      Result := False;
    end;
  end;
end;
