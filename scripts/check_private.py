#!/usr/bin/env python3
"""Проверяет, что в публичный репозиторий не попали локальные пути, ключи или внутренние маркеры."""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", ".venv", "__pycache__", ".pytest_cache", "node_modules", "dist", "build"}
SKIP_FILES = {Path(__file__).resolve(), ROOT / "tests" / "test_repo_hygiene.py"}

LOCAL_PATH_RX = re.compile(r"/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+|C:[\\/]Users[\\/][A-Za-z0-9._-]+")
SECRET_RX = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY|"
    r"AIza[0-9A-Za-z_-]{35}|"
    r"(?<![A-Za-z0-9_-])sk-(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{20,}|"
    r"(?<![A-Za-z0-9_])y0_[A-Za-z0-9_-]{20,}|"
    r"(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,}|"
    r"(?<![A-Za-z0-9_-])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|"
    r"(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{20,}|"
    r"(?<![A-Za-z0-9_])AKIA[0-9A-Z]{16}|"
    r"(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]{10,}|"
    r"(?<![A-Za-z0-9_-])npm_[A-Za-z0-9]{20,}"
)


def iter_files(root: Path):
    for item in sorted(root.rglob("*")):
        if not item.is_file() or item.resolve() in SKIP_FILES:
            continue
        rel = item.relative_to(root)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if rel.name == ".env" or rel.name.endswith(".local.md"):
            continue
        yield item


def main() -> int:
    findings = 0
    for path in iter_files(ROOT):
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        rel = path.relative_to(ROOT)
        for line_no, line in enumerate(text.splitlines(), 1):
            if LOCAL_PATH_RX.search(line):
                print(f"ERROR {rel}:{line_no}: локальный путь пользователя", file=sys.stderr)
                findings += 1
            if SECRET_RX.search(line):
                print(f"ERROR {rel}:{line_no}: строка похожа на ключ или токен", file=sys.stderr)
                findings += 1
    print(f"private-check: {findings} finding(s)")
    return 1 if findings else 0


if __name__ == "__main__":
    raise SystemExit(main())
