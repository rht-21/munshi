# Munshi installer for Windows. Everything it installs is free.
# Run in PowerShell:  powershell -ExecutionPolicy Bypass -File install.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# Find Python 3.10+ (tries the "py" launcher first, then "python").
$PY = $null
foreach ($cand in @(@("py", "-3.13"), @("py", "-3.12"), @("py", "-3.11"), @("py", "-3.10"), @("python"))) {
  $exe = $cand[0]; $rest = @($cand | Select-Object -Skip 1)
  if (Get-Command $exe -ErrorAction SilentlyContinue) {
    & $exe @rest -c "import sys; sys.exit(sys.version_info < (3, 10))" 2>$null
    if ($LASTEXITCODE -eq 0) { $PY = $cand; break }
  }
}
if (-not $PY) { Write-Host "Python 3.10+ is needed. Install it from https://www.python.org/downloads/ (tick 'Add to PATH') and run this again."; exit 1 }
$pyExe = $PY[0]; $pyArgs = @($PY | Select-Object -Skip 1)

Write-Host "1/4  Creating a private Python environment (.venv)..."
& $pyExe @pyArgs -m venv .venv
.\.venv\Scripts\python -m pip install --quiet --upgrade pip
.\.venv\Scripts\python -m pip install --quiet -e .

Write-Host "2/4  Downloading a browser for the experimental meeting bot (Chromium)..."
.\.venv\Scripts\python -m playwright install chromium

Write-Host "3/4  Checking Ollama (the local AI that writes summaries)..."
if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    $a = Read-Host "     Ollama isn't installed. Install it now with winget? [Y/n]"
    if ($a -ne "n" -and $a -ne "N") { winget install --id Ollama.Ollama -e; $env:Path += ";$env:LOCALAPPDATA\Programs\Ollama" }
  } else {
    Write-Host "     Ollama isn't installed. Download it (free) from https://ollama.com/download"
  }
}
if (Get-Command ollama -ErrorAction SilentlyContinue) {
  Write-Host "4/4  Downloading the summary model (about 5 GB, one time)..."
  ollama pull llama3.1:8b
} else {
  Write-Host "4/4  Skipped the model download (no Ollama yet). Transcripts work without it; summaries need it."
}

Set-Content -Path run.bat -Value "@echo off`r`ncd /d %~dp0`r`n.venv\Scripts\python -m munshi %*"
Write-Host "`nDone. Next:"
Write-Host "  1. Load the browser extension: open chrome://extensions (or edge://extensions), turn on Developer mode,"
Write-Host "     click Load unpacked, and choose: $PSScriptRoot\extension"
Write-Host "  2. Start Munshi and leave it running:  .\run.bat listen"
Write-Host "Or type 'munshi' after adding this folder's .venv\Scripts to your PATH: $PSScriptRoot\.venv\Scripts"
