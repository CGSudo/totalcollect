# Builds setup\dist\TotalCollect-<version>-Setup.exe from the panel in plugin\ and the engine in engine\.
#   powershell -ExecutionPolicy Bypass -File setup\build.ps1
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = Split-Path $here
$plugin = Join-Path $root 'plugin'
$version = (Get-Content (Join-Path $plugin 'manifest.json') -Raw | ConvertFrom-Json).version
if ((Get-Content (Join-Path $here 'Cargo.toml') -Raw) -notmatch "(?m)^version = `"$([regex]::Escape($version))`"") {
    throw "plugin\manifest.json says $version, setup\Cargo.toml does not. Adobe keeps old files when the version stays the same, so both must move together."
}
$payload = Join-Path $here 'build\payload'
New-Item -ItemType Directory -Force $payload, (Join-Path $here 'dist') | Out-Null

function Invoke-Checked([string]$what, [scriptblock]$work) {
    & $work
    if ($LASTEXITCODE) { throw "$what failed ($LASTEXITCODE)" }
}

Push-Location $plugin
try { Invoke-Checked 'Panel build' { npm.cmd run build --silent } } finally { Pop-Location }

# A .ccx is a zip with forward slashes and only the files the panel needs.
Add-Type -AssemblyName System.IO.Compression
$stream = [IO.File]::Create((Join-Path $payload 'panel.ccx'))
$zip = [IO.Compression.ZipArchive]::new($stream, 'Create')
foreach ($name in @('manifest.json', 'index.html', 'panel.js', 'logo.png', 'icon@1x.png', 'icon@2x.png', 'panel@1x.png', 'panel@2x.png') + (Get-ChildItem (Join-Path $here '..\plugin\art-*.png')).Name) {
    $entry = $zip.CreateEntry($name, 'Optimal').Open()
    $bytes = [IO.File]::ReadAllBytes((Join-Path $plugin $name))
    $entry.Write($bytes, 0, $bytes.Length)
    $entry.Dispose()
}
$zip.Dispose(); $stream.Dispose()

# The engine with a static C runtime, in Setup's own target folder: the normal build needs VCRUNTIME140.dll, which a clean PC lacks.
$flags = $env:RUSTFLAGS
$env:RUSTFLAGS = '-C target-feature=+crt-static'
Push-Location (Join-Path $root 'engine')
try { Invoke-Checked 'Engine build' { cargo build --release --locked --quiet --target-dir (Join-Path $here 'build\engine') } }
finally { Pop-Location; $env:RUSTFLAGS = $flags }
Copy-Item (Join-Path $here 'build\engine\release\TotalCollect.exe') $payload -Force

Push-Location $here
try { Invoke-Checked 'Setup build' { cargo build --release --locked --quiet } } finally { Pop-Location }
$out = Join-Path $here "dist\TotalCollect-$version-Setup.exe"
Copy-Item (Join-Path $here 'target\release\TotalCollect-Setup.exe') $out -Force
Write-Host "Built $out, $([math]::Round((Get-Item $out).Length / 1MB, 2)) MB"
