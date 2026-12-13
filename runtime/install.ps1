$ErrorActionPreference = 'Stop'
$kit = Split-Path -Parent $PSScriptRoot
$releaseLock = Join-Path $PSScriptRoot 'release-lock.json'
if (!(Test-Path -LiteralPath $releaseLock -PathType Leaf)) {
    throw 'Extract a packaged release before running this installer.'
}

Push-Location -LiteralPath $kit
try {
    Copy-Item -LiteralPath $releaseLock -Destination 'package-lock.json' -Force
    & npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund --engine-strict
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE." }

    $bin = Join-Path $kit 'bin'
    New-Item -ItemType Directory -Path $bin -Force | Out-Null
    @('@echo off', 'node "%~dp0..\src\app\cli.mjs" %*') |
        Set-Content -LiteralPath (Join-Path $bin 'contentkit.cmd') -Encoding Ascii
    Write-Output "Installed $bin\contentkit.cmd"
} finally {
    Pop-Location
}
