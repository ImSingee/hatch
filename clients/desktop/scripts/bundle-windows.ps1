# Builds hatch-desktop and lays it out as an installed app: a directory of
# its own, and the archive an update downloads.
#
#   clients\desktop\scripts\bundle-windows.ps1 [-Release] [-Profile <name>] [-Out <dir>]
#
# -Profile gives a development or acceptance copy its own id, data,
# credentials and notifications, as in bundle-macos.sh. Built with
# HATCH_CENTRAL_SERVER_URL and HATCH_UPDATE_PUBLIC_KEY the app updates itself;
# scripts/package-update-macos.sh --with <archive> puts it in the release's
# manifest. An update replaces the whole directory: nothing else belongs in
# it. Output: clients\desktop\target\bundle.
param(
  [switch]$Release,
  [string]$Profile,
  [string]$Out = (Join-Path $PSScriptRoot '..\target\bundle')
)
$ErrorActionPreference = 'Stop'
$here = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
# .NET resolves a relative path against the process's directory, not this one.
$Out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
$id = 'app.hatch.desktop'
$name = 'Hatch'
# Only an absent -Profile builds the released identity.
if ($PSBoundParameters.ContainsKey('Profile')) {
  # The rule a profile follows (`valid_profile`, app/src/paths.rs).
  if ($Profile -cnotmatch '^[a-z0-9-]{1,32}$') { throw '-Profile takes 1 to 32 of a-z, 0-9 and -' }
  $id = "app.hatch.desktop.next.$Profile"
  $name = "Hatch Next ($Profile)"
}

$cargo = @('build', '--locked', '-p', 'hatch-desktop', '--bin', 'hatch-desktop',
  '--manifest-path', (Join-Path $here 'Cargo.toml'), '--message-format=json-render-diagnostics')
if ($Release) { $cargo += '--release' }
# The program Cargo reports, wherever CARGO_TARGET_DIR put it.
$program = & cargo @cargo | ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.reason -eq 'compiler-artifact' -and $_.executable -and $_.target.name -eq 'hatch-desktop' } |
  ForEach-Object { $_.executable } | Select-Object -Last 1
if ($LASTEXITCODE -ne 0 -or -not $program) { throw 'cargo built no hatch-desktop' }

$version = (Select-String -Path (Join-Path $here 'Cargo.toml') -Pattern '^version = "([^"]+)"$' |
  Select-Object -First 1).Matches[0].Groups[1].Value
$app = Join-Path $Out $name
if (Test-Path -LiteralPath $app) { Remove-Item -LiteralPath $app -Recurse }
New-Item -ItemType Directory -Force -Path $app | Out-Null
Copy-Item -LiteralPath $program -Destination (Join-Path $app 'hatch-desktop.exe')
# What its notifications show (win_notices.rs).
Copy-Item -LiteralPath (Join-Path $here 'app\icons\Hatch.png') -Destination $app
[IO.File]::WriteAllText((Join-Path $app 'hatch.json'),
  (@{ id = $id; version = $version } | ConvertTo-Json -Compress))

if ($env:HATCH_CENTRAL_SERVER_URL) {
  # The address and the key as the app itself reads them; this opens no window.
  $env:HATCH_DESKTOP_CHECK_UPDATES = '1'
  try { $check = Start-Process (Join-Path $app 'hatch-desktop.exe') -Wait -PassThru }
  finally { Remove-Item Env:HATCH_DESKTOP_CHECK_UPDATES }
  if ($check.ExitCode -ne 0) { throw 'the app would find no updates' }
}

$archive = Join-Path $Out "Hatch-$version-windows-x86_64.zip"
if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
& "$env:SystemRoot\System32\tar.exe" -a -c -f $archive -C $Out $name
if ($LASTEXITCODE -ne 0) { throw 'the archive was not made' }
Write-Output $app
Write-Output $archive
