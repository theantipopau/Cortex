[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [switch]$SkipCompile,
  [switch]$Clean,
  [string]$Publish = '',
  [string]$Notes = ''
)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = Split-Path -Parent $here
$build = Join-Path $here 'build'
$stage = Join-Path $build 'app'
$electronDist = Join-Path $root 'node_modules\electron\dist'

function Step([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }

if ($Clean -and (Test-Path $build)) { Remove-Item $build -Recurse -Force }
if (-not (Test-Path $electronDist)) {
  throw "Electron is not installed at $electronDist. Run npm ci in $root first."
}

$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if (-not $version) { throw 'Could not read the app version from package.json.' }

if (-not $SkipBuild) {
  Step 'Building the client bundle'
  Push-Location $root
  try {
    & npm run build:electron
    if ($LASTEXITCODE -ne 0) { throw "Client build failed with exit code $LASTEXITCODE." }
  } finally { Pop-Location }
}
if (-not (Test-Path (Join-Path $root 'client\dist\workspace.html'))) {
  throw 'client\dist\workspace.html is missing; run the client build first.'
}

Step "Staging into $stage"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

# Electron runtime, with the executable renamed and its placeholder app removed.
Copy-Item -Path (Join-Path $electronDist '*') -Destination $stage -Recurse -Force
Rename-Item -Path (Join-Path $stage 'electron.exe') -NewName 'CortexOverlay.exe'
$placeholder = Join-Path $stage 'resources\default_app.asar'
if (Test-Path $placeholder) { Remove-Item $placeholder -Force }

$app = Join-Path $stage 'resources\app'
New-Item -ItemType Directory -Path $app -Force | Out-Null
foreach ($dir in @('electron', 'shared')) {
  Copy-Item -Path (Join-Path $root $dir) -Destination (Join-Path $app $dir) -Recurse -Force
}
# MIT requires the copyright notices to travel with the app.
foreach ($file in @('LICENSE', 'THIRD_PARTY_NOTICES.md', 'NOTICE-icons.md')) {
  Copy-Item -Path (Join-Path $root $file) -Destination (Join-Path $app $file) -Force
}
New-Item -ItemType Directory -Path (Join-Path $app 'client') -Force | Out-Null
Copy-Item -Path (Join-Path $root 'client\dist') -Destination (Join-Path $app 'client\dist') -Recurse -Force

# Tests, fixtures and source maps are not part of a shipped app.
Get-ChildItem -Path $app -Recurse -Directory -Filter '__tests__' | Remove-Item -Recurse -Force
Get-ChildItem -Path $app -Recurse -File -Filter '*.test.js' | Remove-Item -Force
# Vite writes maps under dist\assets, not dist: remove them everywhere, then refuse to ship any.
Get-ChildItem -Path $app -Recurse -File -Filter '*.map' | Remove-Item -Force
if (Get-ChildItem -Path $app -Recurse -File -Filter '*.map' | Select-Object -First 1) { throw 'Source maps are still staged; the installer must not ship them.' }

# The staged package is the app Electron runs; main points at electron/main.js.
$manifest = [ordered]@{
  name = 'cortex-overlay'
  productName = 'Cortex Overlay'
  version = $version
  private = $true
  type = 'commonjs'
  main = 'electron/main.js'
}
$manifest | ConvertTo-Json | Set-Content -Path (Join-Path $app 'package.json') -Encoding ascii

# Only production dependencies, resolved by npm in a scratch prefix so dev
# tooling (Electron itself, Vite, TypeScript) never reaches the installer.
Step 'Installing production dependencies into the stage'
$scratch = Join-Path $build 'npm'
if (Test-Path $scratch) { Remove-Item $scratch -Recurse -Force }
New-Item -ItemType Directory -Path $scratch -Force | Out-Null
Copy-Item (Join-Path $root 'package.json') (Join-Path $scratch 'package.json')
Copy-Item (Join-Path $root 'package-lock.json') (Join-Path $scratch 'package-lock.json')
Push-Location $scratch
try {
  & npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm ci --omit=dev failed with exit code $LASTEXITCODE." }
} finally { Pop-Location }
Copy-Item -Path (Join-Path $scratch 'node_modules') -Destination (Join-Path $app 'node_modules') -Recurse -Force
Remove-Item $scratch -Recurse -Force

$files = (Get-ChildItem -Path $stage -Recurse -File | Measure-Object).Count
Write-Host "Staged $files files at $stage"

if ($SkipCompile) {
  Write-Host 'Skipping ISCC compile (-SkipCompile).'
  exit 0
}

Step 'Compiling the installer'
$candidates = @(
  (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
  (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe')
) | Where-Object { $_ -and (Test-Path $_) }
$iscc = $candidates | Select-Object -First 1
if (-not $iscc) {
  $onPath = Get-Command 'iscc.exe' -ErrorAction SilentlyContinue
  if ($onPath) { $iscc = $onPath.Source }
}
if (-not $iscc) {
  throw 'Inno Setup 6 (ISCC.exe) was not found. Install it, or run with -SkipCompile.'
}

& $iscc (Join-Path $here 'Overlay.iss') "/DMyAppVersion=$version" "/DMyAppStage=$stage"
if ($LASTEXITCODE -ne 0) { throw "ISCC failed with exit code $LASTEXITCODE." }
Write-Host "Installer written to $(Join-Path $here 'dist')" -ForegroundColor Green

if ($Publish) {
  $installer = Join-Path $here "dist\CortexOverlay-Setup-$version.exe"
  if (-not (Test-Path $installer)) { throw "Installer not found at $installer" }
  $dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Publish)
  New-Item -ItemType Directory -Path $dest -Force | Out-Null
  Copy-Item $installer (Join-Path $dest (Split-Path $installer -Leaf)) -Force
  $hash = (Get-FileHash $installer -Algorithm SHA256).Hash.ToLowerInvariant()
  $latest = [ordered]@{
    version = $version
    file = (Split-Path $installer -Leaf)
    sha256 = $hash
    notes = $Notes
    date = (Get-Date).ToString('yyyy-MM-dd')
  }
  $text = $latest | ConvertTo-Json
  [System.IO.File]::WriteAllText((Join-Path $dest 'latest.json'), $text, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "Published $version to $dest" -ForegroundColor Green
}
