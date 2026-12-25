# Makes the installer of an app that bundle-windows.ps1 laid out.
#
#   clients\desktop\scripts\installer-windows.ps1 [-App <directory>] [-Out <dir>]
#
# Without -App it is target\bundle\Hatch. Needs Inno Setup 6.7
# (`winget install JRSoftware.InnoSetup`), and the network for Microsoft's setup
# of the WebView2 runtime, which the installer brings. Output, beside the app:
# Hatch-<version>-windows-x86_64-setup.exe, not signed.
param(
  [string]$App = (Join-Path $PSScriptRoot '..\target\bundle\Hatch'),
  [string]$Out
)
$ErrorActionPreference = 'Stop'
$App = (Resolve-Path -LiteralPath $App).ProviderPath
$Out = if ($Out) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out) }
else { Split-Path $App }
$names = Get-Content -LiteralPath (Join-Path $App 'hatch.json') -Raw | ConvertFrom-Json

$compiler = @(
  (Get-Command iscc.exe -ErrorAction Ignore).Source
  "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
  "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $compiler) { throw 'Inno Setup is not installed: winget install JRSoftware.InnoSetup' }

# Microsoft's own address for the setup that downloads the current runtime. The
# file changes with it, so it is known by its signature.
$webView = Join-Path ([IO.Path]::GetTempPath()) "$([Guid]::NewGuid())\MicrosoftEdgeWebview2Setup.exe"
New-Item -ItemType Directory (Split-Path $webView) | Out-Null
Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $webView -UseBasicParsing
$signed = Get-AuthenticodeSignature -LiteralPath $webView
if ($signed.Status -ne 'Valid' -or $signed.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
  throw "the setup of WebView2 is not Microsoft's: $($signed.Status), $($signed.SignerCertificate.Subject)"
}

# The class the app takes the presses of its notifications with (`class`,
# app/src/platform/win_notices.rs).
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash(
  [Text.Encoding]::UTF8.GetBytes("hatch notices $($names.id)"))
$hash[6] = $hash[6] -band 0x0f -bor 0x80
$hash[8] = $hash[8] -band 0x3f -bor 0x80
$hex = -join ($hash[0..15] | ForEach-Object { $_.ToString('x2') })
$activator = $hex -replace '^(.{8})(.{4})(.{4})(.{4})(.{12})$', '$1-$2-$3-$4-$5'

$file = "Hatch-$($names.version)-windows-x86_64-setup"
$given = [ordered]@{
  AppDir = $App; AppId = $names.id; AppTitle = Split-Path $App -Leaf; AppRelease = $names.version
  # Windows knows a version by its numbers alone.
  AppNumbers = $names.version -replace '[-+].*$'
  AppActivator = $activator; SetupDir = $Out; SetupFile = $file; WebView = $webView
}
$options = $given.GetEnumerator() | ForEach-Object { "/D$($_.Key)=$($_.Value)" }
& $compiler /Q @options (Join-Path $PSScriptRoot 'installer-windows.iss')
$made = $LASTEXITCODE -eq 0
Remove-Item -LiteralPath (Split-Path $webView) -Recurse
if (-not $made) { throw 'the installer was not made' }
Write-Output (Join-Path $Out "$file.exe")
