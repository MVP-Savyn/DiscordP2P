; DiscordP2P Windows Installer (Inno Setup 6)
; Self-contained offline installer: Standalone (Rust, Sin Vencord) + Vencord Plugin (Con Vencord)

#define MyAppName "DiscordP2P"
#define MyAppVersion "2.1.0"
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
DefaultDirName={localappdata}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
OutputDir=..\release-out
OutputBaseFilename=DiscordP2P-Installer
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#MyAppName}
UninstallDisplayIcon={app}\{#MyAppExeName}
CloseApplications=no
RestartIfNeededByRun=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
spanish.WelcomeLabel1=Bienvenido al instalador de DiscordP2P {#MyAppVersion}
spanish.WelcomeLabel2=Envía archivos sin límite de peso por Discord con reproductor de cine integrado, Watch Together y Rich Presence.%n%nEn el siguiente paso podrás elegir entre:%n• Sin Vencord (App Independiente en 2º plano, 100%% compatible con las normas de Discord)%n• Con Vencord (Plugin integrado dentro de Discord)%n• O ambos a la vez.
spanish.SelectComponentsLabel2=Elige qué modo(s) de DiscordP2P quieres instalar:

[Types]
Name: "both"; Description: "Instalación completa (App Independiente + Plugin en Discord)"
Name: "standalone"; Description: "Sin Vencord — Solo App Independiente en 2º plano (100% ToS Safe)"
Name: "vencord"; Description: "Con Vencord — Solo Plugin integrado dentro de Discord"
Name: "custom"; Description: "Instalación personalizada"; Flags: iscustom

[Components]
Name: "standalone"; Description: "Sin Vencord: App Independiente en 2º plano (Rust 3,4 MB, sin terminales, icono junto al reloj)"; Types: both standalone custom
Name: "vencord"; Description: "Con Vencord: Plugin integrado en Discord (arrastrar archivos grandes directo al chat)"; Types: both vencord custom

[Tasks]
Name: "contextmenu"; Description: "Añadir «Compartir con DiscordP2P» al clic derecho de Windows"; Components: standalone
Name: "autostart"; Description: "Iniciar silenciosamente en segundo plano al encender Windows"; Components: standalone
Name: "desktopicon"; Description: "Crear acceso directo en el Escritorio"; Components: standalone

[Files]
; Helper CLI (always needed for Vencord injection/restart/uninstall & safe stop of Standalone)
Source: "..\release-out\DiscordP2P-VencordHelper.exe"; DestDir: "{app}"; Flags: ignoreversion

; Standalone Rust binary (Sin Vencord)
Source: "..\release-out\DiscordP2P-Standalone.exe"; DestDir: "{app}"; Components: standalone; Flags: ignoreversion

; Prebuilt Vencord + DiscordP2P bundle offline (Con Vencord)
Source: "..\Vencord\dist\patcher.js"; DestDir: "{app}\vencord-dist"; Components: vencord; Flags: ignoreversion
Source: "..\Vencord\dist\preload.js"; DestDir: "{app}\vencord-dist"; Components: vencord; Flags: ignoreversion
Source: "..\Vencord\dist\renderer.js"; DestDir: "{app}\vencord-dist"; Components: vencord; Flags: ignoreversion
Source: "..\Vencord\dist\renderer.css"; DestDir: "{app}\vencord-dist"; Components: vencord; Flags: ignoreversion

[Icons]
Name: "{userprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Components: standalone; Comment: "DiscordP2P — Envía archivos sin límite"
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Components: standalone; Tasks: desktopicon; Comment: "DiscordP2P — Envía archivos sin límite"

[Registry]
; Right-click context menu for any file
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P"; ValueType: string; ValueName: ""; ValueData: "Compartir con DiscordP2P"; Components: standalone; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\{#MyAppExeName}"; Components: standalone; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#MyAppExeName}"" ""%1"""; Components: standalone; Tasks: contextmenu; Flags: uninsdeletekey

; Autostart silently in background
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "DiscordP2P"; ValueData: """{app}\{#MyAppExeName}"" --silent"; Components: standalone; Tasks: autostart; Flags: uninsdeletevalue

[Run]
; 1) Inject Vencord + enable DiscordP2P in settings.json right away (works even if Discord is open!)
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--inject ""{app}\vencord-dist"""; Components: vencord; StatusMsg: "Inyectando DiscordP2P en Discord (Vencord)..."; Flags: runhidden waituntilterminated

; 2) Finish page optional checkboxes:
;    - If user checks "Reiniciar Discord ahora", closes Discord, upgrades to canonical app.asar + _app.asar, and reopens Discord!
;    - If user unchecks it, the live patch activates automatically on the next Discord restart!
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--restart-discord ""{app}\vencord-dist"""; Description: "Reiniciar Discord ahora para activar DiscordP2P (si lo desmarcas, se activará en el próximo reinicio)"; Components: vencord; Flags: postinstall runhidden nowait

Filename: "{app}\{#MyAppExeName}"; Description: "Iniciar DiscordP2P en segundo plano ahora (icono junto al reloj)"; Components: standalone; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--kill-standalone"; Flags: runhidden waituntilterminated; RunOnceId: "KillStandalone"
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--uninject"; Flags: runhidden waituntilterminated; RunOnceId: "UninjectVencord"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\vencord-dist"
Type: files; Name: "{app}\vencord-install.log"
Type: dirifempty; Name: "{app}"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  // Stop any running instance of DiscordP2P-Standalone.exe so the binary can be cleanly replaced on update
  Exec('taskkill.exe', '/F /IM DiscordP2P-Standalone.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = wpSelectComponents then
  begin
    if (not WizardIsComponentSelected('standalone')) and (not WizardIsComponentSelected('vencord')) then
    begin
      MsgBox('Debes seleccionar al menos un modo (Sin Vencord o Con Vencord) para continuar.', mbInformation, MB_OK);
      Result := False;
    end;
  end;
end;
