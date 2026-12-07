; Cortex Overlay standalone installer (Inno Setup 6).
; Written for this project. The installer was shaped by reading other projects'
; scripts, but no third-party script text was copied.
;
; Build it with build-installer.cmd, which stages the app and passes the
; version and stage directory in with /D. A bare ISCC run still works.

#define MyAppName "Cortex Overlay"
#ifndef MyAppVersion
  #define MyAppVersion "3.1.6"
#endif
#ifndef MyAppStage
  #define MyAppStage "build\app"
#endif
#define MyAppPublisher "Cortex"
#define MyAppExeName "CortexOverlay.exe"

; One AppId for the life of the product: an upgrade replaces the previous
; install instead of stacking a second copy beside it.
#define MyAppId "{{8E1F0C42-6B7A-4F3D-9A21-5C8D2E7B4A10}"

[Setup]
AppId={#MyAppId}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
AllowNoIcons=yes
OutputDir=dist
OutputBaseFilename=CortexOverlay-Setup-{#MyAppVersion}
SetupIconFile=..\electron\assets\cortex.ico
UninstallDisplayIcon={app}\resources\app\electron\assets\cortex.ico
; ultra64 makes the setup very slow to unpack on a 14k-file tree; max is a
; better trade for a user-facing install.
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; Always per-user: no elevation, no all-users mode. The app lives in
; {localappdata}\Programs and the installer never writes outside the user's
; profile.
PrivilegesRequired=lowest
; Ask the Restart Manager to close a running copy before files are replaced.
; Electron's single-instance lock is internal and has no stable name, so there
; is no AppMutex to declare; CloseApplications is what makes an upgrade safe.
CloseApplications=yes
CloseApplicationsFilter={#MyAppExeName}
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "startupicon"; Description: "Start {#MyAppName} with Windows"; GroupDescription: "Startup:"; Flags: unchecked

[InstallDelete]
; Replace the app code on upgrade so removed modules cannot linger. User data
; lives in %APPDATA% and is never touched here.
Type: filesandordirs; Name: "{app}\resources\app"
Type: files; Name: "{app}\resources\default_app.asar"

[Files]
Source: "{#MyAppStage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\resources\app\electron\assets\cortex.ico"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\resources\app\electron\assets\cortex.ico"; Tasks: desktopicon
Name: "{userstartup}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\resources\app\electron\assets\cortex.ico"; Tasks: startupicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall; Check: ShouldRelaunch

[Code]
function HasParam(const Value: String): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), Value) = 0 then
    begin
      Result := True;
      Exit;
    end;
end;

function ShouldRelaunch: Boolean;
begin
  { A silent update relaunches the app; a fully silent install stays silent. }
  Result := not HasParam('/VERYSILENT');
end;
