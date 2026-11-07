$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

function Require-Command([string]$Name, [string]$VersionArgument) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "$Name is required but was not found in PATH."
    }
    & $Name $VersionArgument
    if ($LASTEXITCODE -ne 0) {
        throw "$Name version check failed."
    }
}

Require-Command "python" "--version"
Require-Command "node" "--version"
Require-Command "npm" "--version"
Require-Command "pnpm" "--version"

$PythonVersion = (& python -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')").Trim()
$PythonParts = $PythonVersion.Split(".")
if ([int]$PythonParts[0] -lt 3 -or ([int]$PythonParts[0] -eq 3 -and [int]$PythonParts[1] -lt 10)) {
    throw "Python 3.10 or newer is required."
}

python -m pip install --upgrade pip
python -m pip install -e ".[test]"

if (Test-Path "package-lock.json") {
    npm ci
} else {
    npm install
}
npm run playwright:install
pnpm --dir "app/ui_automation" install --frozen-lockfile
pnpm --dir "app/ui_automation" build

New-Item -ItemType Directory -Force "requirements" | Out-Null
if (-not (Test-Path "config.yaml")) {
    Copy-Item "config.example.yaml" "config.yaml"
    Write-Host "Created config.yaml from config.example.yaml."
} else {
    Write-Host "Preserved existing config.yaml; no overwrite performed."
}

Write-Host "Installation completed."
