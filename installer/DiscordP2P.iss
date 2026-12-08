; DiscordP2P Windows Setup (Inno Setup 6)
; Zero-Trace Self-Contained Setup (Install / Update / Repair / Uninstall) - GPL-3.0:
;   - Si DiscordP2P ya esta instalado: muestra pantalla inicial para elegir Actualizar/Reparar o Desinstalar por completo.
;   - Si es instalacion nueva o el usuario elige Actualizar/Reparar:
;       1. Instalar o actualizar Vencord oficial + DiscordP2P (abre VencordInstaller oficial)
;       2. Instalar o actualizar Equicord + DiscordP2P
;       3. Solo parchear / anadir el plugin Add-on sobre Vencord o Equicord (sin sustituirlo)
;       4. Parche minimo en Discord (unicamente DiscordP2P, sin plugins extra)
;       5. App Independiente en 2o plano (Sin parchear Discord - System Tray Rust ~3,8 MB)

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
spanish.WelcomeLabel1=Bienvenido al asistente de DiscordP2P {#MyAppVersion}
spanish.WelcomeLabel2=Envia archivos sin limite de peso por Discord con reproductor de cine integrado, Watch Together y Rich Presence.%n%nEste asistente detecta automaticamente si DiscordP2P ya esta instalado para permitirte actualizarlo, reparar Vencord/Equicord o desinstalarlo por completo sin dejar rastro en Windows.%n%nSoftware libre bajo licencia GNU GPL v3.0.
spanish.SelectComponentsLabel2=Elige el modo de instalacion o actualizacion de DiscordP2P:
english.WelcomeLabel1=Welcome to DiscordP2P {#MyAppVersion} Setup
english.WelcomeLabel2=Send unlimited-size files on Discord with integrated cinema player, Watch Together, and Rich Presence.%n%nThis setup automatically detects if DiscordP2P is already installed so you can update, repair Vencord/Equicord, or completely uninstall it with zero trace in Windows.%n%nFree software under GNU GPL v3.0.
english.SelectComponentsLabel2=Choose the installation or update mode for DiscordP2P:

[Types]
Name: "vencord"; Description: "1. Instalar o actualizar Vencord oficial + DiscordP2P (abre VencordInstaller oficial)"
Name: "equicord"; Description: "2. Instalar o actualizar Equicord + DiscordP2P"
Name: "existing"; Description: "3. Solo parchear / anadir el plugin sobre tu Vencord o Equicord (sin sustituirlo)"
Name: "minimal"; Description: "4. Parche minimo en Discord (unicamente DiscordP2P, sin otros plugins)"
Name: "standalone"; Description: "5. Sin parchear Discord - App en 2o plano (System Tray - 100% ToS Safe)"
Name: "custom"; Description: "Personalizada (combinar parche de Discord + App en System Tray)"; Flags: iscustom

[Components]
; Mutually exclusive Discord patch group
Name: "discordpatch"; Description: "Integracion dentro de Discord (elige 1 modo)"; Types: vencord equicord existing minimal
Name: "discordpatch\vencord"; Description: "Instalar o actualizar Vencord oficial + DiscordP2P (abre VencordInstaller oficial)"; Types: vencord; Flags: exclusive
Name: "discordpatch\equicord"; Description: "Instalar o actualizar Equicord + DiscordP2P"; Types: equicord; Flags: exclusive
Name: "discordpatch\existing"; Description: "Solo parchear / anadir el plugin Add-on (conserva tu Vencord/Equicord intacto y sus updates)"; Types: existing; Flags: exclusive
Name: "discordpatch\minimal"; Description: "Parche minimo solo con DiscordP2P (sin el catalogo de plugins extra)"; Types: minimal; Flags: exclusive

; Independent System Tray Rust app (no Discord patch)
Name: "standalone"; Description: "Sin parchear Discord: App en 2o plano (System Tray - Rust ~3,8 MB - 0 terminales)"; Types: standalone

[Tasks]
Name: "contextmenu"; Description: "Anadir 'Compartir con DiscordP2P' al clic derecho de Windows"; Components: standalone
Name: "autostart"; Description: "Iniciar silenciosamente en segundo plano al encender Windows"; Components: standalone
Name: "desktopicon"; Description: "Crear acceso directo en el Escritorio"; Components: standalone

[Files]
; Installer/Uninstaller PowerShell orchestrator (extracted to {tmp} and deleted automatically)
Source: "Install-DiscordP2P.ps1"; DestDir: "{tmp}"; Flags: ignoreversion deleteafterinstall

; License, Icon, Helper CLI & Rust Core binary (installed ONLY in install/update modes, never in uninstall)
Source: "..\LICENSE"; DestDir: "{app}"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal standalone; Flags: ignoreversion; Check: not IsUninstallChosen
Source: "assets\discordp2p.ico"; DestDir: "{app}"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal standalone; Flags: ignoreversion; Check: not IsUninstallChosen
Source: "..\release-out\DiscordP2P-VencordHelper.exe"; DestDir: "{app}"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal standalone; Flags: ignoreversion; Check: not IsUninstallChosen
Source: "..\release-out\DiscordP2P-Standalone.exe"; DestDir: "{app}"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal standalone; Flags: ignoreversion; Check: not IsUninstallChosen

; Mode 1 & Mode 3: Non-destructive Add-on Chain-Loader (chained on top of official Vencord or existing Vencord/Equicord)
Source: "..\release-out\bundles\addon-dist\*"; DestDir: "{app}\bundles\addon-dist"; Components: discordpatch\vencord discordpatch\existing; Flags: ignoreversion recursesubdirs; Check: not IsUninstallChosen

; Mode 2: Equicord + DiscordP2P bundle
Source: "..\release-out\bundles\equicord-dist\*"; DestDir: "{app}\bundles\equicord-dist"; Components: discordpatch\equicord; Flags: ignoreversion recursesubdirs; Check: not IsUninstallChosen

; Mode 4: Minimal DiscordP2P-only bundle
Source: "..\release-out\bundles\minimal-dist\*"; DestDir: "{app}\bundles\minimal-dist"; Components: discordpatch\minimal; Flags: ignoreversion recursesubdirs; Check: not IsUninstallChosen

[Icons]
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Components: standalone; Tasks: desktopicon; Comment: "DiscordP2P - Envia archivos sin limite"; Check: not IsUninstallChosen

[Registry]
; Right-click context menu for any file (Standalone)
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P"; ValueType: string; ValueName: ""; ValueData: "Compartir con DiscordP2P"; Components: standalone; Tasks: contextmenu; Check: not IsUninstallChosen
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\{#MyAppExeName}"; Components: standalone; Tasks: contextmenu; Check: not IsUninstallChosen
Root: HKCU; Subkey: "Software\Classes\*\shell\DiscordP2P\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#MyAppExeName}"" ""%1"""; Components: standalone; Tasks: contextmenu; Check: not IsUninstallChosen

; Autostart silently in background (Standalone)
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "DiscordP2P"; ValueData: """{app}\{#MyAppExeName}"" --silent"; Components: standalone; Tasks: autostart; Check: not IsUninstallChosen

[Run]
; 1) Apply chosen Discord integration or full uninstallation via temporary PowerShell script
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Mode vencord -AppDir ""{app}"""; Components: discordpatch\vencord; StatusMsg: "Abriendo instalador oficial de Vencord y enlazando DiscordP2P..."; Flags: runhidden waituntilterminated; Check: not IsUninstallChosen
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Mode equicord -AppDir ""{app}"""; Components: discordpatch\equicord; StatusMsg: "Instalando Equicord + DiscordP2P en Discord..."; Flags: runhidden waituntilterminated; Check: not IsUninstallChosen
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Mode existing -AppDir ""{app}"""; Components: discordpatch\existing; StatusMsg: "Parcheando Add-on DiscordP2P sobre tu Vencord/Equicord sin sustituirlo..."; Flags: runhidden waituntilterminated; Check: not IsUninstallChosen
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Mode minimal -AppDir ""{app}"""; Components: discordpatch\minimal; StatusMsg: "Aplicando parche minimo de DiscordP2P en Discord..."; Flags: runhidden waituntilterminated; Check: not IsUninstallChosen
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\Install-DiscordP2P.ps1"" -Uninstall -AppDir ""{app}"""; StatusMsg: "Desinstalando DiscordP2P por completo y limpiando rastros..."; Flags: runhidden waituntilterminated; Check: IsUninstallChosen

; 2) Finish page checkboxes (NEVER shown when uninstalling)
Filename: "{app}\DiscordP2P-VencordHelper.exe"; Parameters: "--restart-discord-auto ""{app}\bundles"""; Description: "Reiniciar Discord ahora para activar DiscordP2P (si lo desmarcas, se activara en el proximo reinicio)"; Components: discordpatch\vencord discordpatch\equicord discordpatch\existing discordpatch\minimal; Flags: postinstall runhidden nowait; Check: not IsUninstallChosen

Filename: "{app}\{#MyAppExeName}"; Description: "Iniciar DiscordP2P en segundo plano ahora (icono junto al reloj)"; Components: standalone; Flags: postinstall nowait skipifsilent; Check: not IsUninstallChosen

[Code]
var
  IsAlreadyInstalled: Boolean;
  HasVencord: Boolean;
  HasEquicord: Boolean;
  ActionPage: TInputOptionWizardPage;

function IsUninstallChosen: Boolean;
begin
  Result := IsAlreadyInstalled and (ActionPage <> nil) and (ActionPage.SelectedValueIndex = 1);
end;

procedure DetectExistingInstallation;
var
  AppDir: String;
begin
  AppDir := ExpandConstant('{localappdata}\{#MyAppName}');
  IsAlreadyInstalled :=
    FileExists(AppDir + '\bundles\addon-dist\chain-loader.js') or
    FileExists(AppDir + '\DiscordP2P-Standalone.exe') or
    FileExists(AppDir + '\DiscordP2P-VencordHelper.exe') or
    FileExists(AppDir + '\active-mode.txt') or
    FileExists(AppDir + '\addon-target.json');

  HasVencord :=
    FileExists(ExpandConstant('{userappdata}\Vencord\vencord.asar')) or
    FileExists(ExpandConstant('{userappdata}\Vencord\desktop.asar')) or
    FileExists(ExpandConstant('{userappdata}\Vencord\dist\patcher.js')) or
    FileExists(ExpandConstant('{userappdata}\Vencord\dist\desktop\patcher.js'));

  HasEquicord :=
    FileExists(ExpandConstant('{userappdata}\Equicord\equicord.asar')) or
    FileExists(ExpandConstant('{userappdata}\Equicord\desktop.asar')) or
    FileExists(ExpandConstant('{userappdata}\Equicord\dist\desktop\patcher.js')) or
    FileExists(ExpandConstant('{userappdata}\Equicord\dist\patcher.js'));
end;

procedure InitializeWizard;
var
  IsEs: Boolean;
  TargetIdx: Integer;
begin
  DetectExistingInstallation;
  IsEs := (ActiveLanguage = 'spanish');

  if IsEs then
  begin
    ActionPage := CreateInputOptionPage(
      wpWelcome,
      'DiscordP2P ya esta instalado',
      'Se detecto una instalacion previa de DiscordP2P en este equipo.',
      'Elige que deseas hacer ahora:',
      True,
      False
    );
    ActionPage.Add('Actualizar o reparar DiscordP2P (elegir si actualizar Vencord oficial o solo parchear Vencord/Equicord)');
    ActionPage.Add('Desinstalar DiscordP2P por completo (restaura Discord y elimina todo rastro)');
  end
  else
  begin
    ActionPage := CreateInputOptionPage(
      wpWelcome,
      'DiscordP2P is already installed',
      'An existing DiscordP2P installation was detected on this PC.',
      'Choose what you would like to do:',
      True,
      False
    );
    ActionPage.Add('Update or repair DiscordP2P (choose whether to update official Vencord or patch Vencord/Equicord)');
    ActionPage.Add('Completely uninstall DiscordP2P (restores Discord and removes all traces)');
  end;
  ActionPage.SelectedValueIndex := 0;

  if IsAlreadyInstalled or HasVencord or HasEquicord then
    TargetIdx := 2
  else
    TargetIdx := 0;

  if WizardForm.TypesCombo.Items.Count > TargetIdx then
  begin
    WizardForm.TypesCombo.ItemIndex := TargetIdx;
    if WizardForm.TypesCombo.OnChange <> nil then
      WizardForm.TypesCombo.OnChange(WizardForm.TypesCombo);
  end;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if (ActionPage <> nil) and (PageID = ActionPage.ID) then
  begin
    Result := not IsAlreadyInstalled;
    Exit;
  end;

  if IsUninstallChosen then
  begin
    if (PageID = wpLicense) or (PageID = wpSelectComponents) or (PageID = wpSelectTasks) then
      Result := True;
  end;
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  if IsUninstallChosen then
  begin
    if ActiveLanguage = 'spanish' then
      Result := 'Accion seleccionada:' + NewLine +
                Space + 'Desinstalar DiscordP2P por completo' + NewLine + NewLine +
                'Operaciones que se realizaran:' + NewLine +
                Space + '- Detener procesos en segundo plano de DiscordP2P' + NewLine +
                Space + '- Restaurar Discord, PTB y Canary a su cliente previo u original' + NewLine +
                Space + '- Eliminar la carpeta de datos y accesos directos sin dejar rastro'
    else
      Result := 'Selected action:' + NewLine +
                Space + 'Completely uninstall DiscordP2P' + NewLine + NewLine +
                'Operations to perform:' + NewLine +
                Space + '- Stop running DiscordP2P background processes' + NewLine +
                Space + '- Restore Discord, PTB, and Canary to their previous or original client' + NewLine +
                Space + '- Remove app data folder and shortcuts with zero trace';
    Exit;
  end;

  Result := '';
  if MemoTypeInfo <> '' then Result := Result + MemoTypeInfo + NewLine + NewLine;
  if MemoComponentsInfo <> '' then Result := Result + MemoComponentsInfo + NewLine + NewLine;
  if MemoTasksInfo <> '' then Result := Result + MemoTasksInfo;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpReady then
  begin
    if IsUninstallChosen then
    begin
      if ActiveLanguage = 'spanish' then
        WizardForm.NextButton.Caption := 'Desinstalar'
      else
        WizardForm.NextButton.Caption := 'Uninstall';
    end;
  end
  else if (CurPageID = wpFinished) and IsUninstallChosen then
  begin
    if ActiveLanguage = 'spanish' then
    begin
      WizardForm.FinishedHeadingLabel.Caption := 'Desinstalacion de DiscordP2P completada';
      WizardForm.FinishedLabel.Caption := 'DiscordP2P se ha eliminado por completo de este equipo y Discord ha sido restaurado sin dejar rastro.';
    end
    else
    begin
      WizardForm.FinishedHeadingLabel.Caption := 'DiscordP2P uninstallation complete';
      WizardForm.FinishedLabel.Caption := 'DiscordP2P has been completely removed from this computer and Discord has been restored.';
    end;
  end;
end;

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
  HasPatch, HasStandalone: Boolean;
begin
  Result := True;
  if (CurPageID = wpSelectComponents) and (not IsUninstallChosen) then
  begin
    HasPatch := WizardIsComponentSelected('discordpatch\vencord')
             or WizardIsComponentSelected('discordpatch\equicord')
             or WizardIsComponentSelected('discordpatch\existing')
             or WizardIsComponentSelected('discordpatch\minimal');
    HasStandalone := WizardIsComponentSelected('standalone');

    if (not HasPatch) and (not HasStandalone) then
    begin
      if ActiveLanguage = 'spanish' then
        MsgBox('Debes seleccionar al menos un modo de instalacion o actualizacion para continuar.', mbInformation, MB_OK)
      else
        MsgBox('You must select at least one installation or update mode to continue.', mbInformation, MB_OK);
      Result := False;
    end;
  end;
end;
