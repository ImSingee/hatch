# Installs, starts, replaces and uninstalls the released app without asking
# anything, and checks what each step leaves. For CI: it changes what is
# installed for the user, so it stops where Hatch already is.
#
#   clients\desktop\scripts\test-installer-windows.ps1 -App <directory> -Out <dir> [-WithoutWebView]
#
# -WithoutWebView, as an administrator: takes the computer's WebView2 away
# first, which the installer then brings.
param([Parameter(Mandatory)][string]$App, [Parameter(Mandatory)][string]$Out, [switch]$WithoutWebView)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$names = Get-Content -LiteralPath (Join-Path $App 'hatch.json') -Raw | ConvertFrom-Json
$id = $names.id
$root = Join-Path $env:LOCALAPPDATA 'Programs\Hatch'
$program = Join-Path $root 'hatch-desktop.exe'
$data = Join-Path $env:LOCALAPPDATA $id
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Hatch.lnk'
$entry = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\${id}_is1"
$scheme = 'HKCU:\Software\Classes\hatch'
$sender = "HKCU:\Software\Classes\AppUserModelId\$id"

function Check([string]$what, $is) { if ($is) { "ok: $what" } else { throw "not so: $what" } }
function Await([string]$what, [scriptblock]$is, [int]$seconds = 60) {
  $end = (Get-Date).AddSeconds($seconds)
  while (-not (& $is)) {
    if ((Get-Date) -gt $end) { throw "not so after $seconds s: $what" }
    Start-Sleep -Milliseconds 200
  }
  "ok: $what"
}
function Run([string]$file, [string]$log) {
  $done = Start-Process $file -Wait -PassThru -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$log`""
  if ($done.ExitCode -ne 0) { Get-Content $log -Tail 60; throw "$file ended with $($done.ExitCode)" }
}
function Start-App {
  $running = Start-Process $program -PassThru
  Await 'its window shows' { $running.Refresh(); $running.HasExited -or $running.MainWindowHandle -ne 0 } | Out-Host
  if ($running.HasExited) { throw "the app ended with $($running.ExitCode)" }
  Await 'it registered its notifications' { (Get-ItemProperty $sender -ErrorAction Ignore).CustomActivator } | Out-Host
  $running
}

foreach ($taken in $root, $data, $entry, $scheme, $sender, $shortcut) {
  if (Test-Path -LiteralPath $taken) { throw "$taken is there already: this test is for a computer without Hatch" }
}

$runtimes = "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application"
if ($WithoutWebView) {
  Get-ChildItem $runtimes -Recurse -Filter setup.exe -ErrorAction Ignore | Select-Object -First 1 | ForEach-Object {
    Start-Process $_.FullName -Wait -ArgumentList '--uninstall', '--msedgewebview', '--system-level', '--force-uninstall'
  }
  Check 'WebView2 is gone' (-not (Get-ChildItem $runtimes -Recurse -Filter msedgewebview2.exe -ErrorAction Ignore))
}

# The same app under an older version's name, so that the second takes its place.
$older = Join-Path $Out 'older\Hatch'
New-Item -ItemType Directory -Force $older | Out-Null
Copy-Item (Join-Path $App '*') $older
[IO.File]::WriteAllText((Join-Path $older 'hatch.json'), (@{ id = $id; version = '0.0.1' } | ConvertTo-Json -Compress))
$first = & "$here\installer-windows.ps1" -App $older | Select-Object -Last 1
$second = & "$here\installer-windows.ps1" -App $App -Out $Out | Select-Object -Last 1

'== a first installation'
Run $first (Join-Path $Out 'first.log')
if ($WithoutWebView) {
  Check 'it brought WebView2' (Get-ChildItem $runtimes -Recurse -Filter msedgewebview2.exe -ErrorAction Ignore)
}
Check 'it asks for no restart' (Select-String -LiteralPath (Join-Path $Out 'first.log') -Pattern 'Need to restart Windows\? No' -Quiet)
$files = (Get-ChildItem -LiteralPath $root -Force).Name | Sort-Object
Check "only the app and its uninstaller are there: $files" (($files -join ' ') -eq 'hatch-desktop.exe hatch.json Hatch.png unins000.dat unins000.exe')
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
Check 'the Start menu has it' ((Test-Path $shortcut) -and $link.TargetPath -eq $program)
$listed = Get-ItemProperty $entry
Check 'Windows lists it, for the user' ($listed.DisplayName -eq 'Hatch' -and $listed.DisplayVersion -eq '0.0.1')
Check 'hatch: links open it before its first start' ((Get-Item "$scheme\shell\open\command").GetValue('') -eq "`"$program`" `"%1`"")

'== started'
$running = Start-App
Check 'Windows is told the version that runs' ((Get-ItemProperty $entry).DisplayVersion -eq $names.version)
$listens = (Get-ItemProperty $sender).CustomActivator
Check 'its notifications show its icon' ((Get-ItemProperty $sender).IconUri -eq (Join-Path $root 'Hatch.png'))
$bytes = [IO.File]::ReadAllBytes($shortcut)
$class = ([Guid]$listens).ToByteArray()
Check 'its shortcut names the class its notifications are pressed with' ([BitConverter]::ToString($bytes).Contains([BitConverter]::ToString($class)))
$command = "`"$program`" `"%1`""
Check 'the app registers its links as the installer does' ((Get-Item "$scheme\shell\open\command").GetValue('') -eq $command)

'== another version over the running app'
Run $second (Join-Path $Out 'second.log')
Await 'the app that ran was closed' { $running.HasExited } 5
$now = Get-Content (Join-Path $root 'hatch.json') -Raw | ConvertFrom-Json
Check 'the other version is there' ($now.version -eq $names.version)
Check 'there is one uninstaller' (@(Get-ChildItem $root -Filter 'unins*.exe').Count -eq 1)

'== uninstalled while it runs'
$running = Start-App
$uninstaller = ((Get-ItemProperty $entry).UninstallString).Trim('"')
Run $uninstaller (Join-Path $Out 'uninstall.log')
Await 'the app that ran was closed' { $running.HasExited } 5
# The uninstaller deletes itself last, from a copy.
Await 'its directory is gone' { -not (Test-Path -LiteralPath $root) } 30
foreach ($gone in $entry, $scheme, $sender, "HKCU:\Software\Classes\CLSID\$listens", $shortcut) {
  Check "gone: $gone" (-not (Test-Path -LiteralPath $gone))
}
Check 'what the app saved stays' (Test-Path -LiteralPath $data)
