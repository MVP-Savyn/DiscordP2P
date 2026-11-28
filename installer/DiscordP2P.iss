; DiscordP2P Windows Installer (Inno Setup 6)
; 5-Mode Self-Contained Offline Installer (GPL-3.0):
;   1. Vencord + DiscordP2P
;   2. Equicord + DiscordP2P
;   3. Solo el plugin Add-on (se añade a tu Vencord o Equicord SIN sustituirlo y sobrevive a sus updates!)
;   4. Parche mínimo en Discord (únicamente DiscordP2P, sin plugins extra)
;   5. App Independiente en 2º plano (Sin parchear Discord — System Tray Rust 3,4 MB)

#define MyAppName "DiscordP2P"
#define MyAppVersion "2.6.0"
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
DisableDirPage=auto
PrivilegesRequired=lowest
OutputDir=..\release-out
OutputBaseFilename=DiscordP2P-Installer
SetupIconFile=assets\discordp2p.ico
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#MyAppName}
UninstallDisplayIcon={app}\discordp2p.ico
CloseApplications=no
RestartIfNeededByRun=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
spanish.WelcomeLabel1=Bienvenido al instalador de DiscordP2P {#MyAppVersion}
spanish.WelcomeLabel2=Envía archivos sin límite de peso por Discord con reproductor de cine integrado, Watch Together y Rich Presence.%n%nPodrás elegir entre 5 modos de instalación:%n1. Instalar con Vencord + DiscordP2P%n2. Instalar con Equicord + DiscordP2P%n3. Solo el plugin Add-on (añade DiscordP2P a tu Vencord/Equicord SIN sustituirlo y sobrevive a sus actualizaciones)%n4. Parche mínimo en Discord (únicamente DiscordP2P)%n5. Sin parchear Discord (App en 2º plano · System Tray, 100%% ToS Safe)%n%nSoftware libre bajo licencia GNU GPL v3.0.
spanish.SelectComponentsLabel2=Elige el modo de instalación de DiscordP2P (puedes elegir un perfil arriba o marcar las opciones):

[Types]
Name: "vencord"; Description: "1. Con Vencord (instala Vencord + DiscordP2P)"
Name: "equicord"; Description: "2. Con Equicord (instala Equicord + DiscordP2P)"
Name: "existing"; Description: "3. Solo el plugin Add-on (se añade a tu Vencord o Equicord sin sustituirlo)"
Name: "minimal"; Description: "4. Parche mínimo en Discord (únicamente DiscordP2P, sin otros plugins)"
Name: "standalone"; Description: "5. Sin parchear Discord — App en 2º plano (System Tray · 100% ToS Safe)"
Name: "custom"; Description: "Personalizada (combinar parche de Discord + App en System Tray)"; Flags: iscustom

[Components]
; Mutually exclusive Discord patch group
Name: "discordpatch"; Description: "Integración dentro de Discord (elige 1 modo)"; Types: vencord equicord existing minimal
Name: "discordpatch\vencord"; Description: "Instalar Vencord + DiscordP2P"; Types: vencord; Flags: exclusive
Name: "discordpatch\equicord"; Description: "Instalar Equicord + DiscordP2P"; Types: equicord; Flags: exclusive
Name: "discordpatch\existing"; Description: "Solo el plugin Add-on (conserva tu Vencord/Equicord intacto, tus userplugins y sus updates)"; Types: existing; Flags: exclusive
Name: "discordpatch\minimal"; Description: "Parche mínimo solo con DiscordP2P (sin el catálogo de plugins extra)"; Types: minimal; Flags: exclusive

; Independent System Tray Rust app (no Discord patch)
Name: "standalone"; Description: "Sin parchear Discord: App en 2º plano (System Tray · Rust 3,4 MB · 0 terminales)"; Types: standalone

[Tasks]
Name: "contextmenu"; Description: "Añadir «Compartir con DiscordP2P» al clic derecho de Windows"; Components: standalone
Name: "autostart"; Description: "Iniciar silenciosamente en segundo plano al encender Windows"; Components: standalone
Name: "desktopicon"; Description: "Crear acceso directo en el Escritorio"; Components: standalone

[Files]
; License, Icon & Helper CLI (always installed)
Source: "..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "assets\discordp2p.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\release-out\DiscordP2P-VencordHelper.exe"; DestDir: "{app}"; Flags: ignoreversion

; Mode 5: Standalone Rust binary (Sin parchear Discord)
Source: "..\release-out\DiscordP2P-Standalone.exe"; DestDir: "{app}"; Components: standalone; Flags: ignoreversion

; Mode 1: Vencord + DiscordP2P bundle
Source: "..\release-out\bundles\vencord-dist\*"; DestDir: "{app}\bundles\vencord-dist"; Components: discordpatch\vencord; Flags: ignoreversion recursesubdirs

; Mode 2: Equicord + DiscordP2P bundle
Source: "..\release-out\bundles\equicord-dist\*"; DestDir: "{app}\bundles\equicord-dist"; Components: discordpatch\equicord; Flags: ignoreversion recursesubdirs

; Mode 3: Non-destructive Add-on Chain-Loader (loads on top of existing Vencord or Equicord!)
Source: "..\release-out\bundles\addon-dist\*"; DestDir: "{app}\bundles\addon-dist"; Components: discordpatch\existing; Flags: ignoreversion recursesubdirs

; Mode 4: Minimal DiscordP2P-only bundle
Source: "..\release-out\bundles\minimal-dist\*"; DestDir: "{app}\bundles\minimal-dist"; Components: discordpatch\minimal; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{userprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Components: standalone; Comment: "DiscordP2P — Envía archivos sin límite"
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Components: standalone; Tasks: desktopicon; Comment: "DiscordP2P — Envía archivos sin límite"

[Registry]
; Right-click context menu for any file (Standalone)
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P"; ValueType: string; ValueName: ""; ValueData: "Compartir con DiscordP2P"; Components: standalone; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\{#MyAppExeName}"; Components: standalone; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#MyAppExeName}"" ""%1"""; Components: standalone; Tasks: contextmenu; Flags: uninsdeletekey

; Autostart silently in background (Standalone)
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "DiscordP2P"; ValueData: """{app}\{#MyAppExeName}"" --silent"; Components: standalone; Tasks: autostart; Flags: uninsdeletevalue

[Run]
; 1) Apply chosen Discord integration immediately
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--inject-mode vencord ""{app}\bundles"""; Components: discordpatch\vencord; StatusMsg: "Instalando Vencord + DiscordP2P en Discord..."; Flags: runhidden waituntilterminated
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--inject-mode equicord ""{app}\bundles"""; Components: discordpatch\equicord; StatusMsg: "Instalando Equicord + DiscordP2P en Discord..."; Flags: runhidden waituntilterminated
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--inject-mode existing ""{app}\bundles"""; Components: discordpatch\existing; StatusMsg: "Encadenando Add-on DiscordP2P sobre tu Vencord/Equicord sin sustituirlo..."; Flags: runhidden waituntilterminated
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--inject-mode minimal ""{app}\bundles"""; Components: discordpatch\minimal; StatusMsg: "Aplicando parche mínimo de DiscordP2P en Discord..."; Flags: runhidden waituntilterminated

; 2) Finish page checkboxes
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--restart-discord-auto ""{app}\bundles"""; Description: "Reiniciar Discord ahora para activar DiscordP2P (si lo desmarcas, se activará en el próximo reinicio)"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal; Flags: postinstall runhidden nowait

Filename: "{app}\{#MyAppExeName}"; Description: "Iniciar DiscordP2P en segundo plano ahora (icono junto al reloj)"; Components: standalone; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--kill-standalone"; Flags: runhidden waituntilterminated; RunOnceId: "KillStandalone"
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--uninject"; Flags: runhidden waituntilterminated; RunOnceId: "UninjectVencord"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\bundles"
Type: filesandordirs; Name: "{app}\vencord-dist"
Type: files; Name: "{app}\vencord-install.log"
Type: files; Name: "{app}\active-mode.txt"
Type: files; Name: "{app}\addon-target.json"
Type: dirifempty; Name: "{app}"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  Exec('taskkill.exe', '/F /IM DiscordP2P-Standalone.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  HasPatch, HasStandalone: Boolean;
begin
  Result := True;
  if CurPageID = wpSelectComponents then
  begin
    HasPatch := WizardIsComponentSelected('discordpatch\vencord')
             or WizardIsComponentSelected('discordpatch\equicord')
             or WizardIsComponentSelected('discordpatch\existing')
             or WizardIsComponentSelected('discordpatch\minimal');
    HasStandalone := WizardIsComponentSelected('standalone');

    if (not HasPatch) and (not HasStandalone) then
    begin
      MsgBox('Debes seleccionar al menos un modo de instalación para continuar.', mbInformation, MB_OK);
      Result := False;
    end;
  end;
end;
