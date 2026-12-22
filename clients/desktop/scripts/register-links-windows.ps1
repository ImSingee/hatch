# Has Windows open `hatch-next-dev:` links with a development build of the
# host, for this user; -Remove undoes it. `hatch:` stays with the Tauri app
# until this host replaces it.
#
#   clients\desktop\scripts\register-links-windows.ps1 [-App <hatch-desktop.exe>] [-Remove]
#
# Without -App it is the debug build in target\debug, which runs the profile
# `dev` as `cargo run` does. Windows starts the program with the link as its
# argument, and that process hands it to the copy that runs already.
param(
  [string]$App = (Join-Path $PSScriptRoot '..\target\debug\hatch-desktop.exe'),
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Classes\hatch-next-dev'

if ($Remove) {
  if (Test-Path $key) { Remove-Item $key -Recurse }
  Write-Output 'hatch-next-dev: links open with no app.'
  exit 0
}

$program = (Resolve-Path -LiteralPath $App).Path
New-Item -Path "$key\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $key -Name '(default)' -Value 'URL:Hatch development links'
Set-ItemProperty -Path $key -Name 'URL Protocol' -Value ''
Set-ItemProperty -Path "$key\shell\open\command" -Name '(default)' -Value "`"$program`" `"%1`""
Write-Output "hatch-next-dev: links open with $program"
