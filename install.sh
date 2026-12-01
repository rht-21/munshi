#!/usr/bin/env bash
# Munshi installer for macOS and Linux. Everything it installs is free.
set -euo pipefail
cd "$(dirname "$0")"

PY=$(command -v python3 || true)
if [ -z "$PY" ] || ! "$PY" -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
  echo "Python 3.10 or newer is needed. Get it from https://www.python.org/downloads/ and run this again."; exit 1
fi

echo "1/4  Creating a private Python environment (.venv)…"
"$PY" -m venv .venv
.venv/bin/pip install --quiet --upgrade pip
.venv/bin/pip install --quiet -e .

echo "2/4  Downloading the bot's browser (Chromium)…"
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
echo "Done. Start the app with:  ./run.sh"
