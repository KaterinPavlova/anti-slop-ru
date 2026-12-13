#!/usr/bin/env python3
"""Тесты для каталогов регулярок, Python-линтера check_slop.py и PostToolUse-хука."""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RULES_DIR = ROOT / "skills" / "anti-slop" / "rules"
SKILL_SCRIPTS = ROOT / "skills" / "anti-slop" / "scripts"
sys.path.insert(0, str(SKILL_SCRIPTS))

import check_slop  # noqa: E402


class RulesCatalogTests(unittest.TestCase):
    def test_all_json_rules_valid_and_examples_match(self) -> None:
        json_files = sorted(RULES_DIR.glob("*.json"))
        self.assertEqual(len(json_files), 6)

        seen_ids: set[str] = set()
        for jf in json_files:
            data = json.loads(jf.read_text(encoding="utf-8"))
            self.assertIn("category", data, jf.name)
            self.assertIn("rules", data, jf.name)
            for item in data["rules"]:
                rid = item["id"]
                self.assertNotIn(rid, seen_ids, f"Дубликат id правила: {rid}")
                seen_ids.add(rid)
                self.assertIn(item["severity"], ("WARN", "ERROR"), rid)
                self.assertTrue(item["why"], f"Нет why у {rid}")
                self.assertTrue(item["replace_with"], f"Нет replace_with у {rid}")

                flags = 0
                for name in item.get("flags", ["IGNORECASE"]):
                    flags |= check_slop.FLAG_MAP[name]
                rx = check_slop.re.compile(item["pattern"], flags)

                examples = item.get("examples", {})
                bad = examples.get("bad", [])
                good = examples.get("good", [])
                self.assertTrue(bad, f"Нет examples.bad у {rid}")
                self.assertTrue(good, f"Нет examples.good у {rid}")

                for sample in bad:
                    with self.subTest(rule=rid, kind="bad", sample=sample):
                        self.assertIsNotNone(rx.search(sample), f"{rid} должен срабатывать на: {sample}")
                for sample in good:
                    with self.subTest(rule=rid, kind="good", sample=sample):
                        self.assertIsNone(rx.search(sample), f"{rid} НЕ должен срабатывать на: {sample}")


class LinterBehaviorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.rules = check_slop.load_rules(RULES_DIR)

    def test_ignores_code_blocks_inline_code_and_urls(self) -> None:
        text = (
            "# Заголовок\n\n"
            "Нормальный абзац с кодом `живая связка` и [ссылкой](https://example.com/na-praktike).\n\n"
            "```text\n"
            "На практике эта схема ломается в таком коде.\n"
            "```\n"
        )
        findings = check_slop.check_text(text, rules=self.rules, profile="article")
        self.assertEqual(findings, [])

    def test_frontmatter_checks_title_and_skip_slop_flag(self) -> None:
        text = (
            "---\n"
            "title: На практике схема ломается\n"
            "internal_note: на практике схема ломается\n"
            "---\n\n"
            "Обычный текст.\n"
        )
        findings = check_slop.check_text(text, rules=self.rules, profile="article")
        lines = [f.line for f in findings]
        self.assertIn(2, lines)
        self.assertNotIn(3, lines)

        skipped = (
            "---\n"
            "skip_slop_check: yes\n"
            "---\n\n"
            "На практике схема ломается.\n"
        )
        self.assertEqual(check_slop.check_text(skipped, rules=self.rules, profile="article"), [])

    def test_yo_policies_without_false_positives(self) -> None:
        clean_with_yo = "Ещё раз проверим отчёт: все сотрудники прочитали всё внимательно.\n"
        self.assertEqual(check_slop.check_text(clean_with_yo, rules=self.rules, profile="article", yo_mode="mixed"), [])

        clean_without_yo = "Еще раз проверим отчет: все сотрудники легко прочитали счета и черновик про букву «ё».\n"
        self.assertEqual(check_slop.check_text(clean_without_yo, rules=self.rules, profile="article", yo_mode="mixed"), [])

        mixed = "Ещё раз проверим, но отчет еще не готов.\n"
        res_mixed = check_slop.check_text(mixed, rules=self.rules, profile="article", yo_mode="mixed")
        self.assertTrue(any(f.rule_id == "typo-yo-mixed" for f in res_mixed))

        res_forbid = check_slop.check_text(clean_with_yo, rules=self.rules, profile="article", yo_mode="forbid")
        self.assertTrue(any(f.rule_id == "typo-yo-forbid" and f.level == "ERROR" for f in res_forbid))

    def test_lists_and_stars_in_article_vs_social(self) -> None:
        post = (
            "вот выводы:\n"
            "- первый пункт со строчной без точки\n"
            "- просто второй пункт для проверки\n"
        )
        self.assertEqual(check_slop.check_text(post, rules=self.rules, profile="social"), [])

        code_list = "- `article` — базовый режим.\n- [`rules/`](rules/README.md) — правила.\n- «Пример со знаками.»\n"
        self.assertEqual(check_slop.check_text(code_list, rules=self.rules, profile="article"), [])

        res_article = check_slop.check_text(post, rules=self.rules, profile="article")
        self.assertTrue(any(f.rule_id == "typo-list-capital" for f in res_article))
        self.assertTrue(any(f.rule_id == "typo-list-period" for f in res_article))

        bad_md = "Текст с **жирным и *курсивом* внутри** или ***тройными***.\n"
        res_md = check_slop.check_text(bad_md, rules=self.rules, profile="article")
        self.assertTrue(any(f.rule_id in ("md-broken-stars", "md-triple-stars") for f in res_md))

    def test_social_plain_text_and_max_chars(self) -> None:
        bad_social = (
            "# Заголовок\n\n"
            "Смотрите **жирный** и [ссылку](https://example.com).\n\n"
            "---\n\n"
            + ("а" * 510)
        )
        res = check_slop.check_text(bad_social, rules=self.rules, profile="social", max_chars=500)
        ids = {f.rule_id for f in res}
        self.assertIn("social-md-heading", ids)
        self.assertIn("social-md-bold", ids)
        self.assertIn("social-md-link", ids)
        self.assertIn("social-max-chars", ids)

    def test_landing_category_words_and_hyphen_compounds(self) -> None:
        text = "Единая платформа и решение, а не CRM-система.\n"
        res_article = check_slop.check_text(text, rules=self.rules, profile="article")
        self.assertFalse(any(f.rule_id == "bur-product-categories" for f in res_article))

        res_landing = check_slop.check_text(text, rules=self.rules, profile="landing")
        matches = [f.match for f in res_landing if f.rule_id == "bur-product-categories"]
        self.assertEqual(matches, ["платформа", "решение"])

    def test_frontend_formats_tsx_mdx_json_yaml(self) -> None:
        tsx = (
            "import { Hero } from './hero';\n"
            "// На практике тут комментарий\n"
            "export function Page({ count }: { count: number }) {\n"
            '  return (\n'
            '    <div>\n'
            '      <Hero title="Внедрение под ключ в кратчайшие сроки">Живая связка сервисов</Hero>\n'
            "      <h1>У нас {count} команд. На практике процесс тормозит.</h1>\n"
            "    </div>\n"
            "  );\n"
            "}\n"
        )
        res_tsx = check_slop.check_text(tsx, path="Landing.tsx", rules=self.rules, profile="landing")
        ids_tsx = {f.rule_id for f in res_tsx}
        self.assertIn("bur-marketing-cliches", ids_tsx)
        self.assertIn("slop-live-bundle", ids_tsx)
        self.assertIn("slop-intro-in-practice", ids_tsx)
        self.assertEqual(
            check_slop.check_text("// На практике тут комментарий\n", path="comment.tsx", rules=self.rules),
            [],
        )

        jsx_multiline_and_comment = (
            "export function Card({ days }: { days: number }) {\n"
            "  return (\n"
            "    <section>\n"
            "      {/* Живая связка сервисов в комментарии */}\n"
            "      <p>\n"
            "        Запуск за {days} дня\n"
            "        в кратчайшие сроки.\n"
            "      </p>\n"
            "    </section>\n"
            "  );\n"
            "}\n"
        )
        res_jsx = check_slop.check_text(
            jsx_multiline_and_comment, path="Card.jsx", rules=self.rules, profile="landing"
        )
        ids_jsx = {f.rule_id for f in res_jsx}
        self.assertIn("bur-marketing-cliches", ids_jsx)
        self.assertNotIn("slop-live-bundle", ids_jsx)

        mdx = (
            "import Hero from './Hero'\n\n"
            '<Hero title="Под ключ для команд" />\n\n'
            "Обычный текст на странице.\n"
        )
        res_mdx = check_slop.check_text(mdx, path="page.mdx", rules=self.rules, profile="landing")
        self.assertTrue(any(f.rule_id == "bur-marketing-cliches" for f in res_mdx))

        data_json = json.dumps({"hero": {"title": "Знакомая история"}, "id": "hero_1"}, ensure_ascii=False)
        res_json = check_slop.check_text(data_json, path="ru.json", rules=self.rules, profile="article")
        self.assertTrue(any(f.rule_id == "slop-scene-opener" for f in res_json))

        data_yaml = "# На практике\ntitle: Надежный партнер для бизнеса\n"
        res_yaml = check_slop.check_text(data_yaml, path="copy.yaml", rules=self.rules, profile="landing")
        self.assertTrue(any(f.rule_id == "bur-marketing-cliches" for f in res_yaml))
        self.assertFalse(any(f.rule_id == "slop-intro-in-practice" for f in res_yaml))

    def test_ignore_rule_ignore_word_and_project_config(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".antislop.json").write_text(
                json.dumps(
                    {
                        "profile": "landing",
                        "ignore_rules": ["bur-product-categories"],
                        "ignore_words": ["экосистема плагинов"],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            sample = root / "page.md"
            sample.write_text("У нас своя платформа и экосистема плагинов.\n", encoding="utf-8")

            proc = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--format", "json", str(sample)],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0)
            payload = json.loads(proc.stdout)
            self.assertEqual(payload["profile"], "landing")
            self.assertEqual(payload["findings"], [])

    def test_post_write_hook_blocks_error_and_warns_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "article.md"
            bad.write_text("- пункт со строчной без точки\n", encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, str(ROOT / "hooks" / "post_write_check.py")],
                input=json.dumps({"tool_input": {"file_path": str(bad)}}),
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0)
            out = json.loads(proc.stdout)
            self.assertEqual(out["decision"], "block")
            self.assertIn("typo-list-capital", out["reason"])

            warn_only = Path(tmp) / "warn.md"
            warn_only.write_text("На практике команды работают быстрее.\n", encoding="utf-8")
            proc_warn = subprocess.run(
                [sys.executable, str(ROOT / "hooks" / "post_write_check.py")],
                input=json.dumps({"tool_input": {"file_path": str(warn_only)}}),
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc_warn.returncode, 0)
            out_warn = json.loads(proc_warn.stdout)
            self.assertIn("systemMessage", out_warn)

    def test_cli_stdin_and_json_output(self) -> None:
        proc = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--format", "json", "-"],
            input="На практике эта схема ломается.\n",
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0)
        payload = json.loads(proc.stdout)
        self.assertEqual(payload["errors"], 0)
        self.assertGreaterEqual(payload["warnings"], 2)

    def test_skips_agent_skill_dirs_and_standalone_hook_works(self) -> None:
        import shutil

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for tool_dir in (".claude", ".codex", ".agents", ".cursor", ".opencode"):
                ignored = root / tool_dir / "skills" / "anti-slop" / "bad.md"
                ignored.parent.mkdir(parents=True, exist_ok=True)
                ignored.write_text("- пункт со строчной без точки\n", encoding="utf-8")

            installed_skill = root / ".claude" / "skills" / "anti-slop"
            shutil.copytree(ROOT / "skills" / "anti-slop", installed_skill, dirs_exist_ok=True)

            good = root / "README.md"
            good.write_text("Сервис собирает отчет за 3 минуты.\n", encoding="utf-8")

            scan = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--strict", str(root)],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(scan.returncode, 0, msg=scan.stdout + scan.stderr)

            bad = root / "draft.md"
            bad.write_text("- пункт со строчной без точки\n", encoding="utf-8")
            standalone_hook = installed_skill / "scripts" / "post_write_check.py"
            hook_proc = subprocess.run(
                [sys.executable, str(standalone_hook)],
                input=json.dumps({"tool_input": {"file_path": str(bad)}}),
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(hook_proc.returncode, 0)
            out = json.loads(hook_proc.stdout)
            self.assertEqual(out["decision"], "block")
            self.assertIn("typo-list-capital", out["reason"])

    def test_packs_opt_in_and_list_rules_custom_categories(self) -> None:
        text = "Субагент окупается только при большом входе.\n"
        self.assertEqual(check_slop.check_text(text, rules=self.rules, profile="article"), [])

        all_rules = check_slop.load_rules(RULES_DIR, packs={"ai-tech"})
        res = check_slop.check_text(text, rules=all_rules, profile="article")
        self.assertTrue(any(f.rule_id == "slop-tokens-clickbait" for f in res))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".antislop.json").write_text(
                json.dumps(
                    {
                        "custom_rules": [
                            {
                                "id": "custom-promo",
                                "label": "промокод",
                                "severity": "error",
                                "pattern": "\\bпромокод\\b",
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            post = root / "post.md"
            post.write_text("Промокод на скидку.\n", encoding="utf-8")

            list_proc = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--list-rules", "--format", "json", str(post)],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(list_proc.returncode, 0, list_proc.stderr)
            listed = json.loads(list_proc.stdout)
            self.assertTrue(any(r["id"] == "custom-promo" and r["severity"] == "ERROR" for r in listed))

            cat_proc = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "check_slop.py"),
                    "--categories",
                    "custom",
                    "--format",
                    "json",
                    str(post),
                ],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(cat_proc.returncode, 1, cat_proc.stderr)
            payload = json.loads(cat_proc.stdout)
            self.assertEqual([f["rule_id"] for f in payload["findings"]], ["custom-promo"])

    def test_invalid_severity_returns_config_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".antislop.json").write_text(
                json.dumps(
                    {
                        "custom_rules": [
                            {"id": "bad-sev", "label": "тест", "severity": "fatal", "pattern": "\\bтест\\b"}
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            doc = root / "a.md"
            doc.write_text("Тест.\n", encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), str(doc)],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertIn("severity", proc.stderr)

    def test_targeted_exclusions_quotes_inline_and_ignore_word_span(self) -> None:
        md = (
            "---\n"
            "title: Тест цитат и шутки\n"
            "ignore_words: [\"в таком случае\"]\n"
            "---\n\n"
            "> На практике мы тратили три часа каждую пятницу.\n\n"
            "Попросила убрать «на практике» из поста. <!-- antislop:ignore slop-intro-in-practice -->\n\n"
            "Быстрый импорт в кратчайшие сроки.\n\n"
            "Нажмите «Создать отчёт», чтобы получить отчет.\n"
        )
        res = check_slop.check_text(
            md,
            path="case.md",
            rules=self.rules,
            profile="article",
            ignore_quotes=True,
            ignore_words=["импорт", "Создать отчёт"],
        )
        ids_and_lines = [(f.line, f.rule_id) for f in res]
        # Цитата (> На практике) и шутка с inline-игнором пропущены
        self.assertFalse(any(line in (6, 8) for line, _ in ids_and_lines))
        # --ignore-word импорт НЕ скрыл соседнее «в кратчайшие сроки»
        self.assertIn((10, "bur-marketing-cliches"), ids_and_lines)
        # --ignore-word «Создать отчёт» не вызывает ложный typo-yo-mixed с «отчет»
        self.assertFalse(any(rid == "typo-yo-mixed" for _, rid in ids_and_lines))

    def test_markdown_codeblock_indented_sql_mdx_note_and_docs_lists(self) -> None:
        md = (
            "Пример запроса:\n\n"
            "    SELECT * FROM reports;\n\n"
            "<CodeBlock language=\"sql\">\n"
            "SELECT * FROM users;\n"
            "</CodeBlock>\n\n"
            "- `--force`\n"
            "- Параметр `--dry-run`\n"
            "- Запустите скрипт для полной проверки каталога без записи\n"
        )
        res = check_slop.check_text(md, path="guide.md", rules=self.rules, profile="docs")
        ids = {f.rule_id for f in res}
        self.assertNotIn("md-broken-stars", ids)
        self.assertNotIn("typo-semicolon", ids)
        self.assertEqual([f.line for f in res if f.rule_id == "typo-list-period"], [11])

        mdx = (
            "{/* На практике это скрытый комментарий */}\n\n"
            "<Note>На практике эта схема ломается.</Note>\n"
        )
        res_mdx = check_slop.check_text(mdx, path="doc.mdx", rules=self.rules, profile="docs")
        self.assertTrue(any(f.line == 3 and f.rule_id == "slop-intro-in-practice" for f in res_mdx))
        self.assertFalse(any(f.line == 1 for f in res_mdx))

    def test_ts_scan_multiline_jsx_console_log_and_per_file_config(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            locales = root / "src"
            locales.mkdir()
            (locales / "ru.ts").write_text("export const msg = 'На практике работает медленно';\n", encoding="utf-8")
            (locales / "Hero.tsx").write_text(
                "export function Hero() {\n"
                "  console.log('На практике лог', {\n"
                "    detail: `Живая связка`,\n"
                "  });\n"
                "  return (\n"
                "    <section>\n"
                "      {/*\n"
                "        Живая связка сервисов в многострочном комментарии\n"
                "      */}\n"
                "      <p>\n"
                "        Запуск в кратчайшие\n"
                "        сроки.\n"
                "      </p>\n"
                "    </section>\n"
                "  );\n"
                "}\n",
                encoding="utf-8",
            )
            scan = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--profile", "landing", "--format", "json", str(locales)],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(scan.returncode, 0, scan.stderr)
            findings = json.loads(scan.stdout)["findings"]
            self.assertTrue(any(f["path"].endswith("ru.ts") and f["rule_id"] == "slop-intro-in-practice" for f in findings))
            hero_ids = [f["rule_id"] for f in findings if f["path"].endswith("Hero.tsx")]
            self.assertIn("bur-marketing-cliches", hero_ids)
            self.assertNotIn("slop-intro-in-practice", hero_ids)
            self.assertNotIn("slop-live-bundle", hero_ids)

            # Порядок путей не влияет на выбор локального конфига
            docs_dir = root / "docs"
            social_dir = root / "social"
            docs_dir.mkdir()
            social_dir.mkdir()
            (docs_dir / "a.md").write_text("Обычный чистый текст.\n", encoding="utf-8")
            (social_dir / ".antislop.json").write_text(
                json.dumps(
                    {
                        "profile": "social",
                        "custom_rules": [
                            {"id": "custom-promo", "label": "промокод", "severity": "ERROR", "pattern": "\\bпромокод\\b"}
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (social_dir / "post.md").write_text("Промокод на все тарифы.\n", encoding="utf-8")

            p1 = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--format", "json", str(docs_dir / "a.md"), str(social_dir / "post.md")],
                text=True,
                capture_output=True,
                check=False,
            )
            p2 = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--format", "json", str(social_dir / "post.md"), str(docs_dir / "a.md")],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(p1.returncode, 1)
            self.assertEqual(p2.returncode, 1)
            self.assertEqual(json.loads(p1.stdout)["findings"], json.loads(p2.stdout)["findings"])

    def test_emoji_char_limit_and_severity_overrides(self) -> None:
        ok_post = ("я" * 499) + "🙃"
        self.assertEqual(check_slop.check_text(ok_post, rules=self.rules, profile="social", max_chars=500), [])
        too_long = ("я" * 500) + "🙃"
        res_long = check_slop.check_text(too_long, rules=self.rules, profile="social", max_chars=500)
        self.assertTrue(any(f.rule_id == "social-max-chars" for f in res_long))

        res_override = check_slop.check_text(
            "На практике это живая связка.\n",
            rules=self.rules,
            profile="article",
            severity_overrides={"slop-live-bundle": "ERROR", "slop-intro-in-practice": "OFF"},
        )
        self.assertEqual([(f.rule_id, f.level) for f in res_override], [("slop-live-bundle", "ERROR")])

    def test_post_write_hook_supports_codex_apply_patch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            post = root / "post.md"
            post.write_text("- строчная без точки\n", encoding="utf-8")
            patch_cmd = f"apply_patch <<'EOF'\n*** Update File: post.md\n@@\n+- строчная без точки\nEOF"
            proc = subprocess.run(
                [sys.executable, str(ROOT / "hooks" / "post_write_check.py")],
                input=json.dumps({"cwd": str(root), "tool_input": {"command": patch_cmd}}),
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0)
            out = json.loads(proc.stdout)
            self.assertEqual(out["decision"], "block")
            self.assertIn("typo-list-capital", out["reason"])

    def test_habr_and_corpus_edge_cases(self) -> None:
        # 1. Bare <!-- antislop:ignore --> must NOT disable --max-chars
        long_post = ("я" * 501) + " <!-- antislop:ignore -->"
        res_max = check_slop.check_text(long_post, rules=self.rules, profile="social", max_chars=500)
        self.assertTrue(any(f.rule_id == "social-max-chars" for f in res_max))

        explicit_max = ("я" * 501) + " <!-- antislop:ignore social-max-chars -->"
        self.assertEqual(check_slop.check_text(explicit_max, rules=self.rules, profile="social", max_chars=500), [])

        # 2. Arithmetic * and URL * must not trigger md-broken-stars
        stars_ok = "Посчитаем: 2 * 3 = 6. Смотрите [формулу](https://example.com/?x=a*b).\n"
        self.assertEqual(check_slop.check_text(stars_ok, rules=self.rules, profile="article"), [])

        # 3. Inline HTML/JSX formatting tags must not hide split clichés
        md_tag = "Запуск в <strong>кратчайшие</strong> сроки.\n"
        self.assertTrue(
            any(f.rule_id == "bur-marketing-cliches" for f in check_slop.check_text(md_tag, rules=self.rules, profile="landing"))
        )
        tsx_tag = "export const Hero = () => <p>Запуск в <strong>кратчайшие</strong> сроки.</p>;\n"
        self.assertTrue(
            any(f.rule_id == "bur-marketing-cliches" for f in check_slop.check_text(tsx_tag, path="Hero.tsx", rules=self.rules, profile="landing"))
        )

        # 4. JS regex literals with // or /* must not eat subsequent strings; YAML inline comments are ignored
        ts_rx = 'const rx = /[//]/; const rx2 = /a/*b/; const msg = "живая связка";\n'
        self.assertTrue(
            any(f.rule_id == "slop-live-bundle" for f in check_slop.check_text(ts_rx, path="rx.ts", rules=self.rules, profile="article"))
        )
        yaml_inline = "title: Чистый заголовок # на практике\n"
        self.assertEqual(check_slop.check_text(yaml_inline, path="copy.yaml", rules=self.rules, profile="article"), [])

        # 5. Docs list items with bold inline code, link-end period, and Label: `code`
        docs_list = (
            "- **`.doc-root.yaml`** — настройки каталога.\n"
            "- Подробнее в [статье.](other.md)\n"
            "- Markdown-код: `$E = mc^2$`\n"
        )
        self.assertEqual(check_slop.check_text(docs_list, path="guide.md", rules=self.rules, profile="docs"), [])

        # 6. Regex gaps do not cross sentence boundaries; technical подставляет/подсвечивает правки allowed
        cross = "Это делает код быстрым. Простым его не назвать.\n"
        self.assertFalse(
            any(f.rule_id == "calque-makes-manageable" for f in check_slop.check_text(cross, rules=self.rules, profile="article"))
        )
        tech_verbs = "Редактор подсвечивает правки и подставляет токен из настроек.\n"
        self.assertEqual(check_slop.check_text(tech_verbs, rules=self.rules, profile="docs"), [])

    def test_artifacts_grammar_clusters_and_caps_band(self) -> None:
        # 1. Hidden chars, narrow space between words, leaked URL, literal HTML entity (and safe contexts)
        bad_artifacts = (
            "Строка со скрытым маркером\ue200.\n"
            "Узкий\u202fпробел между словами.\n"
            "Откройте [таблицу](sandbox:/mnt/data/report.csv) или [сайт](https://example.com/?utm_source=chatgpt.com).\n"
            "Текст с &mdash; сущностью.\n"
        )
        res_art = check_slop.check_text(bad_artifacts, path="draft.md", rules=self.rules, profile="article")
        art_ids = {f.rule_id for f in res_art}
        self.assertTrue(
            {"artifact-hidden-char", "artifact-narrow-space", "artifact-leaked-url", "artifact-html-entity"}.issubset(art_ids)
        )
        safe_artifacts = (
            "Число 10\u202f000 с пробелом разрядов и код `sandbox:/mnt/data/out.csv`.\n"
            "В обычном тексте допустимо только упоминание `&mdash;` в коде.\n"
        )
        self.assertEqual(check_slop.check_text(safe_artifacts, path="ok.md", rules=self.rules, profile="article"), [])
        tsx_entity = 'export const Note = () => <p>Кавычки &laquo;ок&raquo;</p>;\n'
        self.assertFalse(
            any(f.rule_id == "artifact-html-entity" for f in check_slop.check_text(tsx_entity, path="Note.tsx", rules=self.rules, profile="landing"))
        )

        # 2. CAPS band: 1-2 words allowed, 3+ uppercase words flagged
        caps_ok = "ОЧЕНЬ ВАЖНО проверить ключи перед запуском.\n"
        self.assertFalse(any(f.rule_id == "typo-caps-band" for f in check_slop.check_text(caps_ok, rules=self.rules, profile="article")))
        caps_bad = "ВАЖНОЕ ОБЪЯВЛЕНИЕ ДЛЯ КОМАНДЫ перед запуском.\n"
        self.assertTrue(any(f.rule_id == "typo-caps-band" for f in check_slop.check_text(caps_bad, rules=self.rules, profile="article")))

        # 3. -ость cluster: 2 allowed, 3+ distinct words per paragraph caught (ignored in docs)
        nost_two = "Прозрачность и скорость работы растут.\n"
        self.assertFalse(any(f.rule_id == "slop-nost-cluster" for f in check_slop.check_text(nost_two, rules=self.rules, profile="article")))
        nost_three = "Прозрачность, предсказуемость и эффективность упрощают процесс.\n"
        self.assertTrue(any(f.rule_id == "slop-nost-cluster" for f in check_slop.check_text(nost_three, rules=self.rules, profile="article")))
        self.assertFalse(any(f.rule_id == "slop-nost-cluster" for f in check_slop.check_text(nost_three, rules=self.rules, profile="docs")))

        # 4. Context-safe grammar checks
        gram_ok = "Осложнения проявились в течении болезни, а он шел, не смотря под ноги.\n"
        self.assertEqual(check_slop.check_text(gram_ok, rules=self.rules, profile="article"), [])

        # 5. cluster_threshold escalates only dense paragraphs (in check_text, CLI --cluster-strict, and hook)
        one_warn = "На практике это работает.\n"
        self.assertEqual(
            [f.level for f in check_slop.check_text(one_warn, rules=self.rules, profile="article", cluster_threshold=3)],
            ["WARN"],
        )
        dense_para = "На практике в течении месяца команды используют [Скриншот] в отчетах.\n"
        dense_res = check_slop.check_text(dense_para, rules=self.rules, profile="article", cluster_threshold=3)
        self.assertGreaterEqual(len(dense_res), 3)
        self.assertTrue(all(f.level == "ERROR" for f in dense_res))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".antislop.json").write_text(json.dumps({"cluster_threshold": 3}), encoding="utf-8")
            p_one = root / "one.md"
            p_dense = root / "dense.md"
            p_one.write_text(one_warn, encoding="utf-8")
            p_dense.write_text(dense_para, encoding="utf-8")

            cli_one = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--cluster-strict", str(p_one)],
                text=True,
                capture_output=True,
                check=False,
            )
            cli_dense = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--cluster-strict", str(p_dense)],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(cli_one.returncode, 0)
            self.assertEqual(cli_dense.returncode, 1)

            hook_res = subprocess.run(
                [sys.executable, str(ROOT / "hooks" / "post_write_check.py")],
                input=json.dumps({"cwd": str(root), "tool_input": {"file_path": str(p_dense)}}),
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(hook_res.returncode, 0)
            hook_out = json.loads(hook_res.stdout)
            self.assertEqual(hook_out["decision"], "block")

    def test_round2_nitpicker_regressions(self) -> None:
        # 1. TSX / JS: item.in / 2 before console.log, arrow+inline tag, regex `/`, \n in template, adjacent props
        tsx = (
            "export const Widget = (item: any, items: any[]) => {\n"
            "  const half = item.in / 2;\n"
            "  console.log('на практике не печатай');\n"
            "  const rx = /`/;\n"
            "  const msg = `На\\nпрактике сломалось`;\n"
            "  const adj = { a: 'в', b: 'сути' };\n"
            "  const mapped = items.map((x) => <span>Живая связка</span>);\n"
            "  return <Link href='/'>Запуск в кратчайшие сроки.</Link>;\n"
            "};\n"
        )
        res_tsx = check_slop.check_text(tsx, path="Widget.tsx", rules=self.rules, profile="landing")
        ids_tsx = {(f.line, f.rule_id) for f in res_tsx}
        self.assertNotIn((3, "slop-intro-in-practice"), ids_tsx)
        self.assertNotIn((6, "slop-intro-glue"), ids_tsx)
        self.assertIn((5, "slop-intro-in-practice"), ids_tsx)
        self.assertIn((7, "slop-live-bundle"), ids_tsx)
        self.assertIn((8, "bur-marketing-cliches"), ids_tsx)

        # 2. Markdown: LaTeX, parens URL, globs/pointers, tables, fenced quote, CodeBlock/unclosed ignore, task lists, docs fragments
        safe_md = (
            "\ufeff---\n"
            "title: Надежный расчет\n"
            "---\n\n"
            "Формула $a * b + c$ и блочный LaTeX:\n\n"
            "$$\n"
            "x * y = z\n"
            "$$\n\n"
            "Ссылка на [Python](/wiki/Python_(3)*2), маска `*.log`, сложность O(n*m), указатель int *ptr.\n\n"
            "| Колонка |\n"
            "| --- |\n"
            "| **Жирный `a | b`** |\n\n"
            "> ```md\n"
            "> - строчная без точки\n"
            "> ```\n\n"
            "- [x] **Проверка** в <strong>деталях.</strong>\n"
            "- Первый абзац пункта.\n\n"
            "  Продолжение с отступом.\n"
        )
        self.assertEqual(check_slop.check_text(safe_md, path="safe.md", rules=self.rules, profile="article"), [])

        docs_frags = "- Задержка: 10 мс\n- Версии 1.0, 2.0\n"
        self.assertEqual(check_slop.check_text(docs_frags, path="ref.md", rules=self.rules, profile="docs"), [])

        # Directive inside <CodeBlock> and unclosed ignore-start must NOT leak to end of file
        leak_md = (
            "<CodeBlock language=\"md\">\n"
            "<!-- antislop:ignore-start -->\n"
            "</CodeBlock>\n"
            "На практике первый пропуск.\n"
            "<!-- antislop:ignore-start -->\n"
            "На практике второй пропуск.\n"
        )
        res_leak = check_slop.check_text(leak_md, path="leak.md", rules=self.rules, profile="article")
        self.assertEqual([f.line for f in res_leak if f.rule_id == "slop-intro-in-practice"], [4, 6])

        # 3. YAML block scalars, Cyrillic keys, JSON lines
        yaml_txt = "ключ: Живая связка\ndesc: |\n  На практике тут проблема.\n"
        res_yaml = check_slop.check_text(yaml_txt, path="cfg.yaml", rules=self.rules, profile="article")
        self.assertEqual([(f.line, f.rule_id) for f in res_yaml], [(1, "slop-live-bundle"), (3, "slop-intro-in-practice")])

        json_txt = '{\n  "title": "Живая связка",\n  "desc": "Линия \\u2028 на практике"\n}\n'
        res_json = check_slop.check_text(json_txt, path="ru.json", rules=self.rules, profile="article")
        self.assertEqual([(f.line, f.rule_id) for f in res_json], [(2, "slop-live-bundle"), (3, "slop-intro-in-practice")])

        # 4. Typo yo homographs & proper names, technical -ость, narrowed rule FPs
        self.assertEqual(check_slop.check_text("Она ещё не надела берет.\n", path="yo1.md", rules=self.rules, profile="article"), [])
        self.assertEqual(check_slop.check_text("Отчет по теореме Гёделя сдали вовремя.\n", path="yo2.md", rules=self.rules, profile="article"), [])
        safe_prose = (
            "Скорость, стоимость и сложность запроса зависят от индекса.\n"
            "Напишем вывод в лог и подключим хранилище секретов.\n"
            "Согласно исследованию Иванова (2025), задержки упали вдвое.\n"
            "У каждого формата есть свои особенности: лимиты памяти и размер блока.\n"
            "Датчики сбоят при перегреве.\n"
        )
        self.assertEqual(check_slop.check_text(safe_prose, path="prose.md", rules=self.rules, profile="article"), [])
        self.assertTrue(
            any(
                f.rule_id == "calque-given-frame"
                for f in check_slop.check_text("В данном подходе лимит стоит на входе.\n", path="case.md", rules=self.rules, profile="article")
            )
        )

        # 5. Parent build/tests dir does NOT silence collect_targets or post_write_check hook
        with tempfile.TemporaryDirectory() as tmp:
            ancestor_build = Path(tmp) / "build" / "workspace"
            (ancestor_build / ".git").mkdir(parents=True)
            doc = ancestor_build / "article.md"
            doc.write_text("- строчная без точки\n", encoding="utf-8")

            targets = check_slop.collect_targets([str(ancestor_build)])
            self.assertEqual([p.name for p in targets], ["article.md"])

            hook_res = subprocess.run(
                [sys.executable, str(ROOT / "hooks" / "post_write_check.py")],
                input=json.dumps({"cwd": str(ancestor_build), "tool_input": {"file_path": str(doc)}}),
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(hook_res.returncode, 0)
            self.assertEqual(json.loads(hook_res.stdout)["decision"], "block")

    def test_round3_nitpicker_regressions(self) -> None:
        # 1. TSX inline tags outside arrow/return, conditional braces, onClick arrow inside Link, fragments
        tsx = (
            "export function Card({ show, go }: any) {\n"
            "  const el = <strong>На практике схема ломается</strong>;\n"
            "  const arr = [<span>Живая связка</span>];\n"
            "  return (\n"
            "    <div>\n"
            "      {show && <span>В кратчайшие сроки</span>}\n"
            "      <p>Это делает <Link href='/x' onClick={() => go()}>наш процесс</Link> прозрачным.</p>\n"
            "    </div>\n"
            "  );\n"
            "}\n"
        )
        res_tsx = check_slop.check_text(tsx, path="Card.tsx", rules=self.rules, profile="landing")
        ids_by_line = {(f.line, f.rule_id) for f in res_tsx}
        self.assertIn((2, "slop-intro-in-practice"), ids_by_line)
        self.assertIn((3, "slop-live-bundle"), ids_by_line)
        self.assertIn((6, "bur-marketing-cliches"), ids_by_line)
        self.assertIn((7, "calque-makes-manageable"), ids_by_line)

        # 2. YAML multi-line block scalar with blank line and leading # prose
        yaml_txt = "desc: |\n  Строка 1\n\n  # На практике строка 2\nnext: Обычный заголовок\n"
        res_yaml = check_slop.check_text(yaml_txt, path="cfg.yaml", rules=self.rules, profile="article")
        self.assertEqual([(f.line, f.rule_id) for f in res_yaml], [(4, "slop-intro-in-practice")])

        # 3. slop-phantom-source ignores IGNORECASE trap, chernovik passes yo check, glob ReDoS fast, C pointers/pipes pass stars
        self.assertTrue(
            any(
                f.rule_id == "slop-phantom-source"
                for f in check_slop.check_text("Согласно исследованию за 2025 год команды теряют время.\n", path="a.md", rules=self.rules, profile="article")
            )
        )
        self.assertEqual(
            check_slop.check_text("Ещё один черновик готов.\n", path="b.md", rules=self.rules, profile="article"),
            [],
        )
        self.assertEqual(
            check_slop.check_text(
                "Функция принимает char* s, *Harness Engineering* и формулу $$a * b$$.\n\n| Поле |\n| --- |\n| **Жирный \\| тест** |\n\n- Читайте [доку](https://ex.com).\n",
                path="c.md",
                rules=self.rules,
                profile="article",
            ),
            [],
        )
        self.assertFalse(check_slop.is_ignored_path(Path("a" * 35), None, ["a**a**a**a**a**a**a**a**a**a**b"]))

        # 4. CLI --git-staged from subdir + invalid custom profiles + negative --max-chars
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            subprocess.run(["git", "init"], cwd=repo, capture_output=True, check=True)
            subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, capture_output=True, check=True)
            subprocess.run(["git", "config", "user.name", "Tester"], cwd=repo, capture_output=True, check=True)
            docs = repo / "docs"
            docs.mkdir()
            staged_doc = docs / "note.md"
            staged_doc.write_text("На практике тут ошибка.\n", encoding="utf-8")
            subprocess.run(["git", "add", "docs/note.md"], cwd=repo, capture_output=True, check=True)

            staged_proc = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--git-staged", "--format", "json"],
                cwd=docs,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(staged_proc.returncode, 0, staged_proc.stderr)
            staged_json = json.loads(staged_proc.stdout)
            self.assertTrue(any(f["rule_id"] == "slop-intro-in-practice" for f in staged_json["findings"]))

            neg_mc = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), "--max-chars", "-1", "-"],
                input="Текст.\n",
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(neg_mc.returncode, 2)

            (repo / ".antislop.json").write_text(
                json.dumps({"custom_rules": [{"id": "bad", "pattern": "тест", "profiles": 123}]}),
                encoding="utf-8",
            )
            bad_prof = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "check_slop.py"), str(staged_doc)],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(bad_prof.returncode, 2)

    def test_editorial_cliche_metaphors_and_symbolism(self) -> None:
        sloppy = (
            "## Момент перелома: 5-часовые лимиты\n\n"
            "Под каждый канал потребовались свои предохранители:\n\n"
            "- Упрощать условия ради красивого слогана.\n"
            "- Вычищать ритм до сухого учебника.\n\n"
            "Очень быстро начала регулярно упираться в 5-часовые и недельные лимиты. Почти везде уперлась в три ограничения.\n"
        )
        res = check_slop.check_text(sloppy, path="habr.md", rules=self.rules, profile="article")
        hits = {(f.line, f.rule_id) for f in res}
        self.assertIn((1, "slop-symbolism"), hits)
        self.assertIn((3, "slop-cliche-metaphor"), hits)
        self.assertIn((5, "slop-cliche-metaphor"), hits)
        self.assertIn((6, "slop-cliche-metaphor"), hits)
        self.assertEqual(sum(1 for f in res if f.line == 8 and f.rule_id == "slop-cliche-metaphor"), 2)

        literal_ok = (
            "В блоке питания перегорел предохранитель на 10 А.\n\n"
            "История реже упирается в лимит контекста, а школьный учебник лежит на столе.\n\n"
            "Разговор начали точкой перелома и перешли к цифрам.\n"
        )
        self.assertEqual(check_slop.check_text(literal_ok, path="clean.md", rules=self.rules, profile="article"), [])

    def test_pishi_normalno_rules_artifacts_and_structure(self) -> None:
        # 1. Hidden unicode chars, mixed script, generator leaks (while compound emoji & escapes stay clean)
        bad_art = (
            "Невидимый\u200b пробел, мягкий\u00ad перенос, bidi\u202e метка и встроенный\ufeff BOM.\n"
            "В слове рaбота подменена буква.\n"
            "Утекли [док](sandbox:/tmp/out.csv), [редирект](https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc) и citeturn0search1 attached_file.\n"
        )
        art_res = check_slop.check_text(bad_art, path="art.md", rules=self.rules, profile="article")
        art_ids = {f.rule_id for f in art_res}
        self.assertEqual(art_ids, {"artifact-hidden-char", "artifact-mixed-script", "artifact-leaked-url", "artifact-model-tokens"})
        self.assertEqual(sum(1 for f in art_res if f.rule_id == "artifact-hidden-char"), 1)

        safe_art = "Инженер 👩‍💻 проверил файл и CRM-система работает без сбоев.\n"
        self.assertEqual(check_slop.check_text(safe_art, path="ok.md", rules=self.rules, profile="article"), [])
        self.assertEqual(
            check_slop.check_text('export const s = "Привет\\nмир";\n', path="ok.ts", rules=self.rules, profile="article"),
            [],
        )

        # 2. Punctuation calques, not-just, pseudo-socratic, generic headings
        bad_prose = (
            "## Введение\n\n"
            "Однако, команда не успела. В 2026 году, мы сменили формат. Благодаря этому, все ускорилось.\n\n"
            "Это не просто заметки, а единый центр работы. Зачем? Потому что так проще.\n"
        )
        prose_ids = {f.rule_id for f in check_slop.check_text(bad_prose, path="post.md", rules=self.rules, profile="article")}
        for expected in ("slop-generic-heading", "calque-punctuation", "slop-not-just-formula", "slop-pseudo-socratic"):
            self.assertIn(expected, prose_ids)

        safe_prose = (
            "## Итоги аудита за ноябрь\n\n"
            "Однако команда успела вовремя. Однако, по словам автора, сервер выдержал нагрузку.\n"
            "В 2025 году, когда проект запускали, использовали другой подход.\n"
            "Зачем вы переносили таблицу вручную, если есть готовый импорт?\n"
        )
        self.assertEqual(check_slop.check_text(safe_prose, path="safe.md", rules=self.rules, profile="article"), [])

        # 3. Bold label list (landing/social/strict only), final question chain, nominal fragments
        bold_list_md = (
            "- **Скорость:** работает быстро.\n"
            "- **Простота:** настройка не нужна.\n"
            "- **Контроль:** все видно сразу.\n"
        )
        self.assertEqual(check_slop.check_text(bold_list_md, path="doc.md", rules=self.rules, profile="article"), [])
        self.assertTrue(
            any(f.rule_id == "slop-bold-list" for f in check_slop.check_text(bold_list_md, path="land.md", rules=self.rules, profile="landing"))
        )
        self.assertTrue(
            any(
                f.rule_id == "slop-bold-list"
                for f in check_slop.check_text(bold_list_md, path="tg.md", rules=self.rules, profile="social", check_plain_md=False)
            )
        )

        frag_and_q = (
            "Аккуратный промпт. Трата твоего времени.\n\n"
            "Тишина. Фокус. Результат.\n\n"
            "А вы уже пробовали? Что думаете?\n\n"
            "--- comment after 1 min\n\n"
            "https://example.com/?a=1&b=2\n"
        )
        fq_res = check_slop.check_text(frag_and_q, path="social.md", rules=self.rules, profile="social")
        fq_ids = [f.rule_id for f in fq_res]
        self.assertEqual(fq_ids.count("slop-nominal-fragments"), 2)
        self.assertIn("slop-final-question-chain", fq_ids)

        safe_frag_and_q = (
            "Обидно. Завтра попробую снова.\n\n"
            "Простой факт. В этом месяце вышло три релиза на 600 тыс. строк кода.\n\n"
            "Какой шаг у вас тормозит сильнее всего? Подробности на https://example.com/?a=1&b=2\n"
        )
        self.assertEqual(check_slop.check_text(safe_frag_and_q, path="ok.md", rules=self.rules, profile="article"), [])


if __name__ == "__main__":
    unittest.main()
