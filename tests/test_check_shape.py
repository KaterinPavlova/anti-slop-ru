import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "skills" / "anti-slop" / "scripts"))

import check_shape  # noqa: E402


class CheckShapeTests(unittest.TestCase):
    def test_analyze_text_ignores_code_and_protects_abbreviations(self) -> None:
        sample = (
            "---\ntitle: Тест\n---\n"
            "# Заголовок\n\n"
            "Короткий факт. Но длинное объяснение, которое показывает сбой на стенде у И. И. Иванова, т. е. без кэша.\n"
            "```python\nx = 1\n```\n"
        )
        m = check_shape.analyze_text(sample, path="sample.md")
        self.assertEqual(m.sentences, 2)
        self.assertGreater(m.p90_words, m.median_words)
        self.assertGreater(m.subord_per_sent, 0.0)

        m_bom = check_shape.analyze_text("\ufeff" + sample, path="sample.md")
        self.assertEqual(m_bom.words, m.words)
        self.assertEqual(m_bom.sentences, m.sentences)

    def test_compare_detects_flattening_and_preserves_lively_edit(self) -> None:
        before_text = (
            "Честно, сначала я думал, что проблема только в одном парсере, который читал таблицы без заголовков.\n"
            "Оказалось хуже.\n"
            "Когда мы включили поток событий на настоящих документах, которые принесли редакторы после майских праздников, часть строк просто пропала.\n"
            "Бывает и так.\n"
            "Пришлось, как это обычно и выходит, отложить релиз и руками разобрать старые логи, потому что без них причина вообще не сходилась.\n"
            "Кстати, в итоге баг нашелся за десять минут.\n"
        )
        flattened_text = (
            "Сначала мы изучили работу парсера. Таблицы без заголовков вызывали ошибку. "
            "Поток событий запустили на документах. Часть строк пропала. "
            "Релиз перенесли. Инженеры проверили старые логи. Баг исправили за десять минут.\n"
        )
        preserved_text = (
            "Честно, я сперва думал, что сбоит только парсер таблиц без заголовков.\n"
            "Оказалось хуже.\n"
            "Когда мы пустили поток событий на документах редакторов после майских, часть строк просто пропала.\n"
            "Бывает.\n"
            "Пришлось, как обычно и бывает, отложить релиз и разобрать логи, потому что без них причина не сходилась.\n"
            "Кстати, баг нашелся за десять минут.\n"
        )

        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            p_before = d / "before.md"
            p_flat = d / "flat.md"
            p_ok = d / "ok.md"
            p_before.write_text(before_text, encoding="utf-8")
            p_flat.write_text(flattened_text, encoding="utf-8")
            p_ok.write_text(preserved_text, encoding="utf-8")

            bad_proc = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "check_shape.py"),
                    "--compare",
                    str(p_before),
                    str(p_flat),
                    "--format",
                    "json",
                    "--strict",
                ],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(bad_proc.returncode, 1)
            bad_json = json.loads(bad_proc.stdout)
            self.assertTrue(bad_json["verdict"]["flattened"])
            self.assertTrue(bad_json["verdict"]["reasons"])

            ok_proc = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "check_shape.py"),
                    "--compare",
                    str(p_before),
                    str(p_ok),
                    "--format",
                    "json",
                    "--strict",
                ],
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(ok_proc.returncode, 0, ok_proc.stdout)
            ok_json = json.loads(ok_proc.stdout)
            self.assertFalse(ok_json["verdict"]["flattened"])


if __name__ == "__main__":
    unittest.main()
