"""munshi – start the dashboard, or process one file.

  python -m munshi                 start the app and open the dashboard
  python -m munshi process FILE    transcribe + summarise a recording you already have
"""
from __future__ import annotations

import argparse
import logging
import os
import webbrowser
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(prog="munshi", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=int(os.environ.get("MUNSHI_PORT", "8765")))
    ap.add_argument("--no-browser", action="store_true", help="don't open the dashboard automatically")
    sub = ap.add_subparsers(dest="cmd")
    p = sub.add_parser("process", help="process a local audio/video file")
    p.add_argument("file", type=Path)
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")

    from . import core
    from .config import DB, Settings

    settings = Settings()
    if args.cmd == "process":
        cfg = core.Config.from_settings(settings.data)
        ok, why = core.ollama_ok(cfg)
        if not ok:
            print(f"Note: {why}. You'll get a transcript but no clean-up or summary.")
        title = args.file.stem
        out = Path(settings["output_dir"]).expanduser() / title
        res = core.process_file(args.file, title, out, cfg, core.make_whisper(cfg), core.make_ollama(cfg) if ok else None)
        print(f"\nSummary:    {res.summary_md}\nTranscript: {res.transcript_md}")
        return

    from aiohttp import web

    from .manager import Manager
    from .server import make_app

    app = make_app(Manager(settings, DB()), args.port)
    url = f"http://127.0.0.1:{args.port}"
    print(f"\n  Munshi is running → {url}\n  Keep this window open. Press Ctrl+C to quit.\n")
    if not args.no_browser:
        webbrowser.open(url)
    web.run_app(app, host="127.0.0.1", port=args.port, print=None)


if __name__ == "__main__":
    main()
