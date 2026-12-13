#!/usr/bin/env python3
"""Корневая обертка над skills/anti-slop/scripts/post_write_check.py."""
import sys
from pathlib import Path

SKILL_SCRIPTS = Path(__file__).resolve().parent.parent / "skills" / "anti-slop" / "scripts"
sys.path.insert(0, str(SKILL_SCRIPTS))

from post_write_check import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
