; The installer of an app scripts/bundle-windows.ps1 laid out, for Inno Setup
; 6.7; scripts/installer-windows.ps1 gives it what it installs. For
; the user alone, without an administrator, in a directory of its own:
; updates replace everything in there but the uninstaller's files
; (`holds_only_the_app`, app/src/platform/win_install.rs).

#ifndef AppDir
  #error Run scripts\installer-windows.ps1
#endif
#define Exe "hatch-desktop.exe"
#define WebViewKey "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

[Setup]
AppId={#AppId}
AppName={#AppTitle}
AppVersion={#AppRelease}
AppVerName={#AppTitle} {#AppRelease}
AppPublisher=Hatch
UninstallDisplayName={#AppTitle}
UninstallDisplayIcon={app}\{#Exe}
VersionInfoVersion={#AppNumbers}
SetupIconFile=..\app\icons\Hatch.ico
WizardStyle=modern dynamic
PrivilegesRequired=lowest
DefaultDirName={userpf}\{#AppTitle}
DisableDirPage=yes
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
SetupMutex={#AppId}.setup
; Not the Restart Manager's: it closes every program that has the files open,
; also one of Windows that only looks at them (the Start menu's was seen, and
; CI lost whole machines). `CloseApp` closes the app alone.
CloseApplications=no
; Only for what [Run] starts, which is WebView2's setup: that leaves old files
; of its own to the next start of Windows, and Hatch does not wait for it.
; Files of Hatch's never wait for one (`restartreplace`).
RestartIfNeededByRun=no
ChangesAssociations=yes
Compression=lzma2/max
SolidCompression=yes
OutputDir={#SetupDir}
OutputBaseFilename={#SetupFile}

[Files]
Source: "{#AppDir}\*"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#WebView}"; DestDir: "{tmp}"; Flags: deleteafterinstall; Check: LacksWebView

[Icons]
; The app gives its windows and notifications this id too, so the taskbar
; and the Start menu know them as one.
Name: "{userprograms}\{#AppTitle}"; Filename: "{app}\{#Exe}"; AppUserModelID: "{#AppId}"; AppUserModelToastActivatorCLSID: "{#AppActivator}"

#if AppId == "app.hatch.desktop"
; As the app registers them at each start (`register_scheme`, win_links.rs):
; a link opens it before its first.
[Registry]
Root: HKCU; Subkey: "Software\Classes\hatch"; ValueType: string; ValueData: "URL:Hatch links"
Root: HKCU; Subkey: "Software\Classes\hatch"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\hatch\DefaultIcon"; ValueType: string; ValueData: """{app}\{#Exe}"",0"
Root: HKCU; Subkey: "Software\Classes\hatch\shell\open\command"; ValueType: string; ValueData: """{app}\{#Exe}"" ""%1"""
#endif

[Run]
; For the user alone, as the app. Without the network it installs nothing and
; Hatch goes on: only web Apps need it, and Hatch says where to get it.
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Installing Microsoft Edge WebView2, which shows web Apps..."; Check: LacksWebView
Filename: "{app}\{#Exe}"; Description: "Start {#AppTitle}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; What an update could not delete while the app it replaced still ran.
Type: filesandordirs; Name: "{app}\.nsh-updater-old-*"

[Code]
const
  WM_CLOSE = $0010;
  PROCESS_QUERY_LIMITED_INFORMATION = $1000;

function FindWindowEx(Parent, After: HWND; ClassName: String; Title: LongWord): HWND;
  external 'FindWindowExW@user32.dll stdcall';
function GetWindowThreadProcessId(Window: HWND; var Process: LongWord): LongWord;
  external 'GetWindowThreadProcessId@user32.dll stdcall';
function OpenProcess(Access: LongWord; Inherit: BOOL; Process: LongWord): THandle;
  external 'OpenProcess@kernel32.dll stdcall';
function QueryFullProcessImageName(Process: THandle; Flags: LongWord; Name: String; var Size: LongWord): BOOL;
  external 'QueryFullProcessImageNameW@kernel32.dll stdcall';
function CloseHandle(Handle: THandle): BOOL;
  external 'CloseHandle@kernel32.dll stdcall';

function ProgramPath: String;
begin
  Result := ExpandConstant('{app}\{#Exe}');
end;

{ Whether `Root` names a WebView2 runtime. One that is gone may leave an empty
  version or 0.0.0.0. }
function NamesWebView(Root: Integer): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(Root, '{#WebViewKey}', 'pv', Version) and
    (Version <> '') and (Version <> '0.0.0.0');
end;

{ Whether there is no WebView2 runtime, for all users or this one, as
  Microsoft says to look for it. }
function LacksWebView: Boolean;
begin
  Result := not (NamesWebView(HKLM32) or NamesWebView(HKCU));
end;

{ The program of the process `Window` is of; empty where it is not told. }
function ProgramOf(Window: HWND): String;
var
  Id, Size: LongWord;
  Process: THandle;
begin
  Result := '';
  GetWindowThreadProcessId(Window, Id);
  Process := OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, Id);
  if Process = 0 then
    Exit;
  Size := 32768;
  SetLength(Result, Size);
  if not QueryFullProcessImageName(Process, 0, Result, Size) then
    Size := 0;
  SetLength(Result, Size);
  CloseHandle(Process);
end;

{ Windows writes to no program that runs. }
function Runs: Boolean;
var
  Opened: TFileStream;
begin
  Result := False;
  if not FileExists(ProgramPath) then
    Exit;
  try
    Opened := TFileStream.Create(ProgramPath, fmOpenReadWrite or fmShareDenyNone);
    Opened.Free;
  except
    Result := True;
  end;
end;

{ Every copy's main window has the class: only this program's are closed. }
procedure AskToClose;
var
  Window: HWND;
begin
  Window := FindWindowEx(0, 0, 'HatchDesktopMain', 0);
  while Window <> 0 do
  begin
    if CompareText(ProgramOf(Window), ProgramPath) = 0 then
      PostMessage(Window, WM_CLOSE, 0, 0);
    Window := FindWindowEx(0, Window, 'HatchDesktopMain', 0);
  end;
end;

{ Closes the app, and no other program. False where it still runs. }
function CloseApp: Boolean;
var
  Tries: Integer;
begin
  while Runs do
  begin
    AskToClose;
    for Tries := 1 to 100 do
      if Runs then
        Sleep(100);
    if Runs and (SuppressibleMsgBox('{#AppTitle} is still running. Quit it, then try again.',
      mbError, MB_RETRYCANCEL, IDCANCEL) <> IDRETRY) then
      Break;
  end;
  Result := not Runs;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '{#AppTitle} is still running. Quit it, then start Setup again.';
  if Runs then
    if SuppressibleMsgBox('{#AppTitle} is running. Setup closes it to go on.',
      mbConfirmation, MB_OKCANCEL, IDOK) <> IDOK then
      Exit;
  if CloseApp then
    Result := '';
end;

{ Whether `Key` starts this program, not another copy's. }
function IsOurs(Key: String): Boolean;
var
  Command: String;
begin
  Result := RegQueryStringValue(HKCU, Key, '', Command) and
    (Pos('"' + Lowercase(ProgramPath) + '"', Lowercase(Command)) = 1);
end;

{ What the app registered itself (win_links.rs, win_notices.rs). }
procedure Unregister;
var
  Sender, Listener: String;
begin
  if IsOurs('Software\Classes\hatch\shell\open\command') then
    RegDeleteKeyIncludingSubkeys(HKCU, 'Software\Classes\hatch');
  Sender := 'Software\Classes\AppUserModelId\{#AppId}';
  Listener := 'Software\Classes\CLSID\{{#AppActivator}}';
  if IsOurs(Listener + '\LocalServer32') then
  begin
    RegDeleteKeyIncludingSubkeys(HKCU, Listener);
    RegDeleteKeyIncludingSubkeys(HKCU, Sender);
  end;
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
begin
  case Step of
    usAppMutexCheck: if not CloseApp then Abort;
    usPostUninstall: Unregister;
  end;
end;
