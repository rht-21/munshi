#!/usr/bin/env bash
# Munshi installer for macOS and Linux. Everything it installs is free.
set -euo pipefail
cd "$(dirname "$0")"

# Find a Python that is 3.10 or newer (macOS's built-in python3 is often older).
PY=""
for cand in python3.13 python3.12 python3.11 python3.10 python3 /opt/homebrew/bin/python3 /usr/local/bin/python3; do
  if command -v "$cand" >/dev/null 2>&1 && "$cand" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
    PY=$(command -v "$cand"); break
  fi
done
if [ -z "$PY" ]; then
  echo "Python 3.10 or newer is needed."
  if [ "$(uname)" = "Darwin" ]; then
    echo "  On a Mac:  brew install python@3.12   (or download it from https://www.python.org/downloads/)"
  else
    echo "  Install it with your package manager, or from https://www.python.org/downloads/"
  fi
  echo "Then run:  bash install.sh"
  exit 1
fi
echo "Using $("$PY" --version) at $PY"

echo "1/4  Creating a private Python environment (.venv)…"
"$PY" -m venv .venv
.venv/bin/pip install --quiet --upgrade pip
.venv/bin/pip install --quiet -e .

echo "2/4  Downloading a browser for the experimental meeting bot (Chromium)…"
.venv/bin/python -m playwright install chromium

echo "3/4  Checking Ollama (the local AI that writes summaries)…"
if ! command -v ollama >/dev/null 2>&1; then
  if [ "$(uname)" = "Linux" ]; then
    read -r -p "     Ollama isn't installed. Install it now with Ollama's official script? [Y/n] " a
    if [ "${a:-Y}" != "n" ] && [ "${a:-Y}" != "N" ]; then curl -fsSL https://ollama.com/install.sh | sh; fi
  else
    echo "     Ollama isn't installed. Download it (free) from https://ollama.com/download, open it once, then run:"
    echo "       ollama pull llama3.1:8b"
  fi
fi
if command -v ollama >/dev/null 2>&1; then
  echo "4/4  Downloading the summary model (about 5 GB, one time)…"
  ollama pull llama3.1:8b || echo "     Couldn't download the model now. Start Ollama and run: ollama pull llama3.1:8b"
else
  echo "4/4  Skipped the model download (no Ollama yet). Transcripts work without it; summaries need it."
fi

cat > run.sh <<'RUN'
#!/usr/bin/env bash
cd "$(dirname "$0")" && exec .venv/bin/python -m munshi "$@"
RUN
chmod +x run.sh
echo
echo "Done. Next:"
echo "  1. Load the browser extension: open brave://extensions (or chrome://extensions), turn on"
echo "     Developer mode, click Load unpacked, and choose: $(pwd)/extension"
echo "  2. Start Munshi and leave it running:  bash run.sh listen"
echo
echo "Shortcut: add this line to your ~/.zshrc (or ~/.bashrc) to type just 'munshi':"
echo "  alias munshi=\"$(pwd)/.venv/bin/munshi\""
