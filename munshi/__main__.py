"""Munshi: a notetaker bot for Google Meet that runs on your own computer.

  munshi listen                   receive recordings from the Munshi Recorder browser extension
  munshi join <meet link>         send a bot to a meeting (only works where Meet admits guests)
  munshi watch                    join meetings from your calendar automatically
  munshi list                     your recorded meetings
  munshi show [n] [--transcript]  print a meeting's summary (or transcript)
  munshi reprocess [n]            redo a meeting's notes (e.g. after installing Ollama)
  munshi config [name [value]]    see or change settings
  munshi process <file>           make notes from a recording you already have
  munshi dashboard                use the web dashboard instead
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
import webbrowser
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(prog="munshi", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    j = sub.add_parser("join", help="send the bot to a meeting")
    j.add_argument("link")
    j.add_argument("--title", help="name for this meeting's notes")
    sub.add_parser("watch", help="auto-join calendar meetings")
    li = sub.add_parser("listen", help="receive recordings from the browser extension")
    li.add_argument("--port", type=int, default=int(os.environ.get("MUNSHI_PORT", "8765")))
    sub.add_parser("list", help="list meetings")
    rp = sub.add_parser("reprocess", help="redo a meeting's transcript and notes")
    rp.add_argument("which", nargs="?", help="number from `munshi list`, or 'latest' (default)")
    sh = sub.add_parser("show", help="print a meeting's notes")
    sh.add_argument("which", nargs="?", help="number from `munshi list`, or 'latest' (default)")
    sh.add_argument("--transcript", action="store_true")
    c = sub.add_parser("config", help="see or change settings")
    c.add_argument("key", nargs="?")
    c.add_argument("value", nargs="?")
    p = sub.add_parser("process", help="process a local audio/video file")
    p.add_argument("file", type=Path)
    d = sub.add_parser("dashboard", help="open the web dashboard")
    d.add_argument("--port", type=int, default=int(os.environ.get("MUNSHI_PORT", "8765")))
    d.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    if not args.cmd:
        ap.print_help()
        return
    logging.basicConfig(level=logging.INFO, format="  %(message)s")
    for noisy in ("aiohttp.access", "faster_whisper", "httpx", "httpcore", "huggingface_hub", "filelock"):
        logging.getLogger(noisy).setLevel(logging.ERROR)
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    os.environ.setdefault("HF_HUB_VERBOSITY", "error")
    os.environ.setdefault("CT2_VERBOSE", "-1")
    import warnings

    warnings.filterwarnings("ignore", message=".*unauthenticated requests.*")

    from . import cli

    commands = {"reprocess": cli.cmd_reprocess, "listen": cli.cmd_listen, "join": cli.cmd_join, "watch": cli.cmd_watch, "list": cli.cmd_list,
                "show": cli.cmd_show, "config": cli.cmd_config}
    if args.cmd in commands:
        sys.exit(commands[args.cmd](args))

    from . import core
    from .config import DB, Settings

    settings = Settings()
    if args.cmd == "process":
        cfg = core.Config.from_settings(settings.data)
        ok, why = core.llm_ok(cfg)
        if not ok:
            print(f"Note: {why}. You'll get a transcript but no clean-up or summary.")
        title = args.file.stem
        out = Path(settings["output_dir"]).expanduser() / title
        res = core.process_file(args.file, title, out, cfg, core.make_whisper(cfg), core.make_llm(cfg) if ok else None)
        print(f"\nSummary:    {res.summary_md}\nTranscript: {res.transcript_md}")
        return

    from aiohttp import web

    from .manager import Manager
    from .server import make_app

    app = make_app(Manager(settings, DB()), args.port)
    url = f"http://127.0.0.1:{args.port}"
    print(f"\n  Munshi dashboard → {url}\n  Keep this window open. Press Ctrl+C to quit.\n")
    if not args.no_browser:
        webbrowser.open(url)
    web.run_app(app, host="127.0.0.1", port=args.port, print=None, access_log=None)


if __name__ == "__main__":
    main()
