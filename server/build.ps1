param(
    [Parameter(Mandatory)][string]$EmbySystemPath,
    [string]$DotNet = 'dotnet',
    [version]$ExpectedEmbyVersion
)
$ErrorActionPreference = 'Stop'
$system = (Resolve-Path -LiteralPath $EmbySystemPath).Path
$referenceVersion = $ExpectedEmbyVersion
foreach ($assembly in 'MediaBrowser.Common.dll', 'MediaBrowser.Model.dll', 'MediaBrowser.Controller.dll') {
    $path = Join-Path $system $assembly
    if (-not (Test-Path -LiteralPath $path)) { throw "Missing $assembly in $system" }
    $actual = [Reflection.AssemblyName]::GetAssemblyName($path).Version
    if (-not $referenceVersion) { $referenceVersion = $actual }
    if ($actual -ne $referenceVersion) { throw "$assembly is $actual, expected $referenceVersion in $system" }
}
Write-Host "Building against Emby $referenceVersion"
$project = Join-Path $PSScriptRoot 'Emby.Plugins.MultiWindow.csproj'
& $DotNet build $project -c Release "-p:EmbySystemPath=$system" --nologo --no-incremental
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
