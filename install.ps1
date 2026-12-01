# Munshi installer for Windows. Everything it installs is free.
# Run in PowerShell:  powershell -ExecutionPolicy Bypass -File install.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$py = Get-Command python -ErrorAction SilentlyContinue
if (-not $py) { Write-Host "Python 3.10+ is needed. Install it from https://www.python.org/downloads/ (tick 'Add to PATH') and run this again."; exit 1 }
python -c "import sys; sys.exit(sys.version_info < (3, 10))"
if ($LASTEXITCODE -ne 0) { Write-Host "Python 3.10 or newer is needed."; exit 1 }

Write-Host "1/4  Creating a private Python environment (.venv)..."
python -m venv .venv
.\.venv\Scripts\python -m pip install --quiet --upgrade pip
.\.venv\Scripts\python -m pip install --quiet -e .

Write-Host "2/4  Downloading the bot's browser (Chromium)..."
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
Write-Host "`nDone. Start the app by double-clicking run.bat"
