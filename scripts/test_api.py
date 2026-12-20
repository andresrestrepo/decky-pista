#!/usr/bin/env python3
"""Runs the backend's HTTP call (main.call_anthropic) outside Decky.

Usage:
    ANTHROPIC_API_KEY=sk-ant-... python3 scripts/test_api.py ["Game"] ["Question"] [--mode speedrun|strategist]
"""
import argparse
import logging
import os
import sys
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# main.py does `import decky`; outside Decky, replace it with a minimal stub.
stub = types.ModuleType("decky")
stub.logger = logging.getLogger("decky-stub")
sys.modules["decky"] = stub
sys.path.insert(0, ROOT)

import main  # noqa: E402

parser = argparse.ArgumentParser()
parser.add_argument("game", nargs="?", default="Hollow Knight")
parser.add_argument("question", nargs="?", default="How do I get the double jump?")
parser.add_argument("--mode", choices=list(main.MODES), default=main.DEFAULT_MODE)
args = parser.parse_args()
key = os.environ.get("ANTHROPIC_API_KEY", "")

print(f"Mode: {args.mode} ({main.MODES[args.mode]['model']}) | Game: {args.game}")
print(f"Question: {args.question}\n")
result = main.call_anthropic(key, args.game, args.question, args.mode)
print(("OK" if result["ok"] else "ERROR") + ":\n" + result["text"])
sys.exit(0 if result["ok"] else 1)
