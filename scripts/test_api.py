#!/usr/bin/env python3
"""Runs the backend's HTTP call (main.call_anthropic) outside Decky.

Usage:
    ANTHROPIC_API_KEY=sk-ant-... python3 scripts/test_api.py ["Game"] ["Question"] [--mode speedrun|strategist] [--no-avoid-spoilers]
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
parser.add_argument("--avoid-spoilers", action=argparse.BooleanOptionalAction, default=True)
args = parser.parse_args()
key = os.environ.get("ANTHROPIC_API_KEY", "")

print(f"Mode: {args.mode} ({main.MODES[args.mode]['model']}) | Avoid spoilers: {args.avoid_spoilers}")
print(f"Game: {args.game}")
print(f"Question: {args.question}\n")
result = main.call_anthropic(key, args.game, args.question, args.mode, args.avoid_spoilers)
print(("OK" if result["ok"] else "ERROR") + f" ({result['searches']} web searches):\n" + result["text"])
sys.exit(0 if result["ok"] else 1)
