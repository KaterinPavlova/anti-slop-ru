#!/usr/bin/env python3
"""Проверяет чистоту публичного репозитория: отсутствие корпоративной специфики, приватных путей и битых скиллов."""
from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", ".venv", "__pycache__", ".pytest_cache", "node_modules", "dist", "build"}
SELF_PATH = Path(__file__).resolve()
PRIVATE_CHECK_PATH = (ROOT / "scripts" / "check_private.py").resolve()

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
VENDOR_NEUTRAL_RX = re.compile(r"(?:gramax|gram\.ax)", re.I)
LOCAL_PATH_RX = re.compile(r"/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+|C:[\\/]Users[\\/][A-Za-z0-9._-]+")
CODE_FENCE_RX = re.compile(r"```.*?```", re.S)
INLINE_CODE_RX = re.compile(r"(`+).+?\1")
LINK_RX = re.compile(r"(?<!!)\[[^\]]+\]\(([^)#?\s]+)(?:[#?][^)]*)?\)")


class RepoHygieneTests(unittest.TestCase):
    def test_no_corporate_or_private_leaks(self) -> None:
        for path in sorted(ROOT.rglob("*")):
            resolved = path.resolve()
            if not path.is_file() or resolved in (SELF_PATH, PRIVATE_CHECK_PATH):
                continue
            rel = path.relative_to(ROOT)
            if any(part in SKIP_DIRS for part in rel.parts):
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            rel_posix = rel.as_posix()
            for line_no, line in enumerate(text.splitlines(), 1):
                self.assertIsNone(SECRET_RX.search(line), f"Секрет или токен в {rel_posix}:{line_no}")
                if rel.parts[0] == "skills":
                    self.assertIsNone(
                        VENDOR_NEUTRAL_RX.search(line),
                        f"Продуктовая привязка внутри переносимого скилла {rel_posix}:{line_no}: {line}",
                    )
                self.assertIsNone(LOCAL_PATH_RX.search(line), f"Локальный путь в {rel_posix}:{line_no}: {line}")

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
