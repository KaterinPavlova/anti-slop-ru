#!/usr/bin/env python3
"""Проверяет, что в публичный репозиторий не попали локальные пути, ключи, контакты или скрытые файлы."""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", ".venv", "__pycache__", ".pytest_cache", "node_modules", "dist", "build"}
SKIP_FILES = {Path(__file__).resolve(), (ROOT / "tests" / "test_repo_hygiene.py").resolve()}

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
EMAIL_RX = re.compile(
    r"(?<![A-Za-z0-9._%+-/])([A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}))(?![A-Za-z0-9._-])"
)
ALLOWED_EMAIL_DOMAINS = {"example.com", "example.org", "example.net", "users.noreply.github.com"}
INTERNAL_URL_RX = re.compile(
    r"https?://(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|"
    r"[A-Za-z0-9.-]+\.(?:internal|corp|lan|local))\b",
    re.I,
)
ALLOWED_ENV_TEMPLATES = {".env.example", ".env.sample", ".env.template"}
FORBIDDEN_TRACKED_RX = re.compile(
    r"(?:^|/)(?:\.env(?:\..+)?|[^/]+\.local\.md|[^/]+\.(?:pem|key|p12|pfx|token)|"
    r"\.token|\.cloud_key|\.folder_id|[^/]+\.sa\.json|credentials[^/]*\.(?:json|ya?ml)|id_(?:rsa|ed25519).*)$",
    re.I,
)


def iter_files(root: Path, *, extra_skip: set[Path] | None = None):
    skip = SKIP_FILES | (extra_skip or set())
    for item in sorted(root.rglob("*")):
        if not item.is_file() or item.resolve() in skip:
            continue
        rel = item.relative_to(root)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if rel.name == ".env" or rel.name.endswith(".local.md"):
            continue
        yield item


def load_extra_patterns(path: Path) -> list[tuple[str, re.Pattern[str]]]:
    patterns: list[tuple[str, re.Pattern[str]]] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        patterns.append((line, re.compile(line, re.I)))
    return patterns


def check_tracked_files(root: Path) -> list[str]:
    if not (root / ".git").exists():
        return []
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    proc = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z"],
        capture_output=True,
        env=env,
        check=False,
    )
    if proc.returncode != 0:
        return []
    findings: list[str] = []
    for raw in proc.stdout.split(b"\0"):
        if not raw:
            continue
        rel_path = raw.decode("utf-8", "surrogateescape")
        name = Path(rel_path).name
        if name in ALLOWED_ENV_TEMPLATES:
            continue
        if FORBIDDEN_TRACKED_RX.search(rel_path):
            findings.append(f"ERROR {rel_path}: приватный или локальный файл отслеживается git")
    return findings


def scan_text(
    text: str,
    rel_posix: str,
    *,
    extra_patterns: list[tuple[str, re.Pattern[str]]] | None = None,
) -> list[str]:
    findings: list[str] = []
    for line_no, line in enumerate(text.splitlines(), 1):
        if LOCAL_PATH_RX.search(line):
            findings.append(f"ERROR {rel_posix}:{line_no}: локальный путь пользователя")
        if SECRET_RX.search(line):
            findings.append(f"ERROR {rel_posix}:{line_no}: строка похожа на ключ или токен")
        for match in EMAIL_RX.finditer(line):
            domain = match.group(2).lower()
            if domain not in ALLOWED_EMAIL_DOMAINS:
                findings.append(f"ERROR {rel_posix}:{line_no}: нетестовый email ({domain})")
        if INTERNAL_URL_RX.search(line):
            findings.append(f"ERROR {rel_posix}:{line_no}: внутренняя или локальная ссылка")
        for pattern_label, pattern_rx in extra_patterns or ():
            if pattern_rx.search(line):
                findings.append(f"ERROR {rel_posix}:{line_no}: совпадение с локальным стоп-паттерном ({pattern_label})")
    return findings


def scan_repo(
    root: Path = ROOT,
    *,
    extra_patterns_file: Path | None = None,
    check_git: bool = True,
) -> list[str]:
    findings: list[str] = []
    extra_skip: set[Path] = set()
    extra_patterns: list[tuple[str, re.Pattern[str]]] = []
    if extra_patterns_file is not None:
        extra_skip.add(extra_patterns_file.resolve())
        extra_patterns = load_extra_patterns(extra_patterns_file)

    if check_git:
        findings.extend(check_tracked_files(root))

    for path in iter_files(root, extra_skip=extra_skip):
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        findings.extend(scan_text(text, path.relative_to(root).as_posix(), extra_patterns=extra_patterns))
    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Проверка публичного репозитория на утечки и локальные артефакты.")
    parser.add_argument("--root", type=Path, default=ROOT, help="Корень проверяемого репозитория.")
    parser.add_argument(
        "--extra-patterns",
        type=Path,
        default=None,
        help="Локальный файл с дополнительными regex-паттернами (по одному на строку, # для комментариев).",
    )
    parser.add_argument("--no-git", action="store_true", help="Пропустить проверку отслеживаемых файлов git ls-files.")
    args = parser.parse_args(argv)

    extra_path = args.extra_patterns
    if extra_path is None:
        env_path = os.environ.get("ANTISLOP_PRIVATE_PATTERNS", "").strip()
        if env_path:
            extra_path = Path(env_path)

    findings = scan_repo(args.root.resolve(), extra_patterns_file=extra_path, check_git=not args.no_git)
    for item in findings:
        print(item, file=sys.stderr)
    print(f"private-check: {len(findings)} finding(s)")
    return 1 if findings else 0


if __name__ == "__main__":
    raise SystemExit(main())
