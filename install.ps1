$ErrorActionPreference = 'Stop'
$package = $PSScriptRoot
$pi = (Get-Command pi -ErrorAction Stop).Source
$python = (Get-Command python -ErrorAction Stop).Source
$wheelhouse = Join-Path $package 'vendor/wheels'
$requiredCad = '0.11.21'
$cad = Get-Command cad -ErrorAction SilentlyContinue

if ($cad) {
    $currentCad = & $cad.Source --version
    if ($LASTEXITCODE -ne 0) { throw 'The installed CAD CLI could not report its version.' }
    Write-Host "Using installed $currentCad."
} else {
    $uv = (Get-Command uv -ErrorAction Stop).Source
    & $python -c 'import struct,sys; sys.exit(int(sys.version_info[:2] != (3,12) or struct.calcsize("P") != 8))'
    if ($LASTEXITCODE -ne 0) { throw 'The bundled CAD wheels require Windows x64 Python 3.12.' }
    $sources = if (Test-Path -LiteralPath $wheelhouse) { @('--offline', '--no-index', '--find-links', $wheelhouse) } else { @('--index-url', 'https://pypi.org/simple') }
    & $uv tool install @sources --python $python --with 'build123d==0.13.0' "cad[build123d]==$requiredCad"
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the official CAD CLI and its dependencies.' }
    $toolBin = & $uv tool dir --bin
    if ($LASTEXITCODE -ne 0) { throw 'Could not determine the uv tool directory.' }
    $env:PATH = "$toolBin;$env:PATH"
    & $uv tool update-shell
    if ($LASTEXITCODE -ne 0) { throw 'Could not add the CAD CLI to the user PATH.' }
}

$agent = if ($env:PI_CODING_AGENT_DIR) { $env:PI_CODING_AGENT_DIR } else { Join-Path $HOME '.pi/agent' }
$settingsFile = Join-Path $agent 'settings.json'
$sources = @()
if (Test-Path -LiteralPath $settingsFile) {
    $settings = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
    $sources = @($settings.packages | ForEach-Object { if ($_ -is [string]) { $_ } else { $_.source } })
}
$officialSkill = $sources | Where-Object { $_ -match '^git:github\.com/earthtojake/text-to-cad(?:@|$)' }
if (-not $officialSkill) {
    & $pi install (Join-Path $package 'vendor/text-to-cad') --no-approve
    if ($LASTEXITCODE -ne 0) { throw 'Could not register the bundled CAD skill with Pi.' }
}
& $pi install $package --no-approve
if ($LASTEXITCODE -ne 0) { throw 'Could not register the CAD package with Pi.' }
Write-Host 'AnyCAD is installed.'
