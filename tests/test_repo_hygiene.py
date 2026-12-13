#!/usr/bin/env python3
"""Проверяет чистоту публичного репозитория: отсутствие корпоративной специфики, приватных путей и битых скиллов."""
from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import check_private  # noqa: E402

SKIP_DIRS = {".git", ".venv", "__pycache__", ".pytest_cache", "node_modules", "dist", "build"}
SELF_PATH = Path(__file__).resolve()
PRIVATE_CHECK_PATH = (ROOT / "scripts" / "check_private.py").resolve()

VENDOR_NEUTRAL_RX = re.compile(r"(?:gramax|gram\.ax)", re.I)
VENDOR_ALLOWED_FILES = {"README.md"}
CODE_FENCE_RX = re.compile(r"```.*?```", re.S)
INLINE_CODE_RX = re.compile(r"(`+).+?\1")
LINK_RX = re.compile(r"(?<!!)\[[^\]]+\]\(([^)#?\s]+)(?:[#?][^)]*)?\)")


class RepoHygieneTests(unittest.TestCase):
    def test_no_corporate_or_private_leaks(self) -> None:
        findings = check_private.scan_repo(ROOT, check_git=True)
        self.assertEqual(findings, [], "\n".join(findings))

        for path in sorted(ROOT.rglob("*")):
            resolved = path.resolve()
            if not path.is_file() or resolved in (SELF_PATH, PRIVATE_CHECK_PATH):
                continue
            rel = path.relative_to(ROOT)
            if any(part in SKIP_DIRS for part in rel.parts):
                continue
            rel_posix = rel.as_posix()
            if rel_posix in VENDOR_ALLOWED_FILES:
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            for line_no, line in enumerate(text.splitlines(), 1):
                self.assertIsNone(
                    VENDOR_NEUTRAL_RX.search(line),
                    f"Продуктовая привязка вне README.md в {rel_posix}:{line_no}: {line}",
                )

    def test_check_private_catches_paths_tokens_emails_internal_urls_and_tracked_secrets(self) -> None:
        clean = "Пишите test@example.com или @classmethod в `@AGENTS.md`, `https://example.org/docs`.\n"
        self.assertEqual(check_private.scan_text(clean, "ok.md"), [])

        bad_text = (
            "Путь /Users/alice/work/file.md\n"
            "Токен ghp_1234567890abcdefghij\n"
            "Почта alice@acme-company.ru\n"
            "Внутренняя wiki http://192.168.10.2/docs\n"
            "Внутренний портал https://portal.internal/page\n"
        )
        hits = check_private.scan_text(bad_text, "bad.md")
        self.assertEqual(len(hits), 5, hits)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            (tmp_root / "clean.md").write_text("Синтетический пример про внутренний-проект.\n", encoding="utf-8")
            patterns = tmp_root / "private.txt"
            patterns.write_text("# комментарий\nвнутренний-проект\n", encoding="utf-8")

            subprocess.run(["git", "init", "-q"], cwd=tmp_root, check=True)
            subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=tmp_root, check=True)
            subprocess.run(["git", "config", "user.name", "Test"], cwd=tmp_root, check=True)
            (tmp_root / ".env").write_text("PORT=3000\n", encoding="utf-8")
            (tmp_root / "notes.local.md").write_text("Черновик\n", encoding="utf-8")
            subprocess.run(["git", "add", "-f", ".env", "notes.local.md", "clean.md"], cwd=tmp_root, check=True)

            repo_hits = check_private.scan_repo(tmp_root, extra_patterns_file=patterns, check_git=True)
            joined = "\n".join(repo_hits)
            self.assertIn(".env: приватный или локальный файл отслеживается git", joined)
            self.assertIn("notes.local.md: приватный или локальный файл отслеживается git", joined)
            self.assertIn("clean.md:1: совпадение с локальным стоп-паттерном", joined)

    def test_skills_frontmatter_and_relative_links(self) -> None:
        skills_dir = ROOT / "skills"
        skill_dirs = sorted(p for p in skills_dir.iterdir() if p.is_dir())
        self.assertGreaterEqual(len(skill_dirs), 4)

        for sdir in skill_dirs:
            skill_md = sdir / "SKILL.md"
            self.assertTrue(skill_md.is_file(), f"Нет SKILL.md в {sdir.name}")
            content = skill_md.read_text(encoding="utf-8")
            m = re.match(r"^---\s*\n(.*?)\n---", content, re.S)
            self.assertIsNotNone(m, f"Нет YAML frontmatter в {skill_md}")
            fm = m.group(1)
            nm = re.search(r"^name:\s*(.+)$", fm, re.M)
            dm = re.search(r"^description:\s*\S", fm, re.M)
            self.assertIsNotNone(nm, f"Нет name в {skill_md}")
            self.assertIsNotNone(dm, f"Нет description в {skill_md}")
            self.assertEqual(nm.group(1).strip().strip("'\""), sdir.name)

        for md_file in sorted(ROOT.rglob("*.md")):
            rel_md = md_file.relative_to(ROOT)
            if any(part in SKIP_DIRS for part in rel_md.parts):
                continue
            txt = md_file.read_text(encoding="utf-8")
            txt_clean = INLINE_CODE_RX.sub("", CODE_FENCE_RX.sub("", txt))
            for match in LINK_RX.finditer(txt_clean):
                target = match.group(1)
                if re.match(r"^[a-z]+://", target) or target.startswith("mailto:"):
                    continue
                resolved = (md_file.parent / target).resolve()
                self.assertTrue(resolved.is_relative_to(ROOT), f"Ссылка выходит за пределы репо в {rel_md}: {target}")
                self.assertTrue(resolved.exists(), f"Битая ссылка в {rel_md}: {target}")

    def test_rules_json_parseable_and_single_source_of_truth(self) -> None:
        self.assertEqual(list((ROOT / "rules").glob("*.json")), [])
        for jf in sorted((ROOT / "skills" / "anti-slop" / "rules").glob("*.json")):
            json.loads(jf.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
