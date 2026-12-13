#!/usr/bin/env python3
"""Тесты для propose_rule.py (извлечение правил из правок, проверка дублей и запись в .antislop.json)."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILL_SCRIPTS = ROOT / "skills" / "anti-slop" / "scripts"
sys.path.insert(0, str(SKILL_SCRIPTS))

import propose_rule  # noqa: E402


class ProposeRuleTests(unittest.TestCase):
    def test_auto_extracts_phrase_and_applies_to_project_config(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = root / ".antislop.json"
            corpus_doc = root / "clean.md"
            corpus_doc.write_text("Команда обновляет базу знаний каждую неделю.\n", encoding="utf-8")

            proc = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "propose_rule.py"),
                    "--bad",
                    "Отчет собирается на регулярной основе.",
                    "--good",
                    "Отчет собирается каждую пятницу.",
                    "--corpus",
                    str(corpus_doc),
                    "--scope",
                    "project",
                    "--config",
                    str(cfg),
                    "--apply",
                    "--format",
                    "json",
                ],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            res = json.loads(proc.stdout)
            self.assertEqual(res["status"], "ready")
            self.assertTrue(res["applied"])
            self.assertEqual(res["corpus_hits"], [])
            self.assertTrue(res["validation"]["matches_bad"])
            self.assertTrue(res["validation"]["skips_good"])

            # Проверяем, что созданное правило сразу работает в check_slop.py (включая склонения!)
            draft = root / "draft.md"
            draft.write_text("Скрипт запускаем на регулярной основе.\n", encoding="utf-8")
            lint_proc = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--format", "json", str(draft)],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(lint_proc.returncode, 0)
            lint_data = json.loads(lint_proc.stdout)
            self.assertTrue(any(f["rule_id"] == res["rule"]["id"] for f in lint_data["findings"]))

    def test_detects_already_covered_rule_and_blocks_apply(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / ".antislop.json"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "propose_rule.py"),
                    "--bad",
                    "На практике команды делают так.",
                    "--good",
                    "Команды делают так.",
                    "--phrase",
                    "на практике",
                    "--config",
                    str(cfg),
                    "--format",
                    "json",
                ],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0)
            res = json.loads(proc.stdout)
            self.assertEqual(res["status"], "already_covered")

            apply_proc = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "propose_rule.py"),
                    "--bad",
                    "На практике команды делают так.",
                    "--good",
                    "Команды делают так.",
                    "--phrase",
                    "на практике",
                    "--config",
                    str(cfg),
                    "--apply",
                ],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(apply_proc.returncode, 1)
            self.assertFalse(cfg.exists())

    def test_recommends_prose_guideline_for_full_sentence_rewrite(self) -> None:
        proc = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts" / "propose_rule.py"),
                "--bad",
                "Мы добавили интеграцию для ускорения работы отдела.",
                "--good",
                "Менеджеры видят заявки из формы через две секунды после отправки.",
                "--format",
                "json",
            ],
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0)
        res = json.loads(proc.stdout)
        self.assertEqual(res["status"], "prose_guideline")

    def test_extracts_from_unified_diff_and_applies_to_global_copy(self) -> None:
        diff_text = (
            "--- a/article.md\n"
            "+++ b/article.md\n"
            "@@ -1 +1 @@\n"
            "-Наша команда имеет богатый опыт внедрения.\n"
            "+Мы внедрили систему в 14 компаниях.\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            rules_copy = Path(tmp) / "rules"
            shutil.copytree(ROOT / "skills" / "anti-slop" / "rules", rules_copy)
            proc = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "propose_rule.py"),
                    "--diff",
                    "-",
                    "--phrase",
                    "богатый опыт",
                    "--category",
                    "bureaucracy",
                    "--scope",
                    "global",
                    "--rules-dir",
                    str(rules_copy),
                    "--apply",
                    "--format",
                    "json",
                ],
                input=diff_text,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            res = json.loads(proc.stdout)
            self.assertEqual(res["status"], "ready")
            self.assertTrue(res["applied"])
            updated = json.loads((rules_copy / "bureaucracy.json").read_text(encoding="utf-8"))
            self.assertEqual(updated["rules"][-1]["id"], res["rule"]["id"])

    def test_supports_grammar_category(self) -> None:
        proc = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts" / "propose_rule.py"),
                "--bad",
                "Мы обсудили вопрос касательно отчета.",
                "--good",
                "Мы обсудили отчет.",
                "--phrase",
                "касательно",
                "--category",
                "grammar",
                "--scope",
                "global",
                "--format",
                "json",
            ],
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        res = json.loads(proc.stdout)
        self.assertEqual(res["status"], "ready")
        self.assertTrue(res["target"].endswith("grammar.json"))
        self.assertTrue(res["rule"]["id"].startswith("gram-"))

    def test_round2_js_safe_regex_invariable_stemming_and_from_git_cwd(self) -> None:
        # 1. Hyphenated phrase emits JS-compatible pattern without \- invalid escape
        pat = propose_rule.build_regex("бизнес-ценность", stem=False)
        self.assertNotIn(r"\-", pat)

        # 2. Invariable short words do not over-stem onto unrelated roots
        pat_almost = propose_rule.build_regex("почти", stem=True)
        bad_ok, good_ok = propose_rule.test_pattern_on_examples(pat_almost, ["Почти готово."], ["Почта пришла."])
        self.assertTrue(bad_ok and good_ok)

        # 3. --from-git works from another cwd and --corpus handles .tsx comments cleanly
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            other = Path(tmp) / "other"
            repo.mkdir()
            other.mkdir()
            subprocess.run(["git", "init"], cwd=repo, capture_output=True, check=True)
            subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, capture_output=True, check=True)
            subprocess.run(["git", "config", "user.name", "Tester"], cwd=repo, capture_output=True, check=True)

            article = repo / "post.md"
            article.write_text("Сервис стабильно работает в штатном режиме.\n", encoding="utf-8")
            subprocess.run(["git", "add", "post.md"], cwd=repo, capture_output=True, check=True)
            subprocess.run(["git", "commit", "-m", "init"], cwd=repo, capture_output=True, check=True)
            article.write_text("Сервис работает с перебоями.\n", encoding="utf-8")

            tsx_corpus = repo / "Hero.tsx"
            tsx_corpus.write_text(
                "// в штатном режиме внутри комментария не считается\n"
                "export const Msg = 'Чистый интерфейс.';\n",
                encoding="utf-8",
            )

            proc = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "propose_rule.py"),
                    "--from-git",
                    str(article),
                    "--phrase",
                    "в штатном режиме",
                    "--corpus",
                    str(tsx_corpus),
                    "--format",
                    "json",
                ],
                cwd=other,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            res = json.loads(proc.stdout)
            self.assertEqual(res["corpus_hits"], [])
            self.assertEqual(res["rule"]["examples"]["good"], ["Сервис работает с перебоями."])

        # 4. Round 3: slash phrase, single-file corpus inside tests/, invalid --pattern exit 2
        pat_slash = propose_rule.build_regex("вопрос/ответ", stem=False)
        ok_b, ok_g = propose_rule.test_pattern_on_examples(pat_slash, ["Формат вопрос/ответ."], ["Формат интервью."])
        self.assertTrue(ok_b and ok_g)

        bad_pat = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts" / "propose_rule.py"),
                "--bad", "плохо", "--good", "хорошо", "--pattern", "[invalid",
            ],
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(bad_pat.returncode, 2)


if __name__ == "__main__":
    unittest.main()
