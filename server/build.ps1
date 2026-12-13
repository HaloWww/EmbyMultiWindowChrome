param(
    [Parameter(Mandatory)][string]$EmbySystemPath,
    [string]$DotNet = 'dotnet'
)
$ErrorActionPreference = 'Stop'
$system = (Resolve-Path -LiteralPath $EmbySystemPath).Path
foreach ($assembly in 'MediaBrowser.Common.dll', 'MediaBrowser.Model.dll', 'MediaBrowser.Controller.dll') {
    if (-not (Test-Path -LiteralPath (Join-Path $system $assembly))) { throw "Missing $assembly in $system" }
}
$project = Join-Path $PSScriptRoot 'Emby.Plugins.MultiWindow.csproj'
& $DotNet build $project -c Release "-p:EmbySystemPath=$system" --nologo
if ($LASTEXITCODE -ne 0) { throw 'Plugin build failed.' }

$version = ([xml](Get-Content -LiteralPath $project -Raw)).Project.PropertyGroup.Version -replace '\.0$', ''
$dist = Join-Path (Split-Path -Parent $PSScriptRoot) 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$package = Join-Path $dist "Emby.Plugins.MultiWindow-$version.zip"
$dll = Join-Path $PSScriptRoot 'bin/Release/net8.0/Emby.Plugins.MultiWindow.dll'
$files = @($dll, (Join-Path $PSScriptRoot 'README.md'), (Join-Path $PSScriptRoot 'install-linux.sh'),
    (Join-Path $PSScriptRoot 'patch-web.py'), (Join-Path $PSScriptRoot '../HLS-LICENSE.txt'))
Compress-Archive -LiteralPath $files -DestinationPath $package -Force
Get-FileHash -LiteralPath $dll, $package -Algorithm SHA256
