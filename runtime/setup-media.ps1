param([Parameter(Mandatory=$true)][string]$Venv)

$ErrorActionPreference = 'Stop'
if (!$env:HF_HOME -or $env:HF_HOME -notmatch '^(?:[a-zA-Z]:[\\/]|[\\/]{2})' -or $env:HF_HUB_CACHE) {
    throw 'Set HF_HOME to an absolute Windows path and unset HF_HUB_CACHE.'
}

& uv.exe venv --allow-existing --python 3.12.11 $Venv
if ($LASTEXITCODE -ne 0) { throw "uv venv failed with exit code $LASTEXITCODE." }

$python = Join-Path $Venv 'Scripts\python.exe'
& uv.exe pip install --python $python --requirements (Join-Path $PSScriptRoot 'media-requirements.txt')
if ($LASTEXITCODE -ne 0) { throw "uv pip install failed with exit code $LASTEXITCODE." }

& $python (Join-Path $PSScriptRoot 'cache-media.py')
if ($LASTEXITCODE -ne 0) { throw "Model cache setup failed with exit code $LASTEXITCODE." }
