#!/usr/bin/env python3
"""Оценивает ритм и разнообразие синтаксиса русского текста до и после редактуры.

Помогает убедиться, что вычитка не сжала живой текст в однообразную цепочку коротких фраз
и не вырезала смысловые оговорки автора.

Примеры:
    python3 check_shape.py article.md
    python3 check_shape.py --compare draft.md edited.md
    python3 check_shape.py --compare draft.md edited.md --format json --strict
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

SKILL_SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SKILL_SCRIPTS))

import check_slop  # noqa: E402

ABBREV_WORDS = (
    "т. д", "т. п", "т. е", "т. к", "и. о", "см", "напр", "стр", "рис", "табл",
    "гг", "вв", "руб", "коп", "млн", "млрд", "тыс", "проф", "акад", "англ", "др", "пр",
)
SUBORD_WORDS = (
    "что", "чтобы", "который", "которая", "которое", "которые", "которых", "которым",
    "которого", "которой", "если", "когда", "пока", "потому", "поскольку", "так как",
    "хотя", "несмотря", "чем", "будто", "словно", "кто", "где", "куда", "откуда",
    "почему", "насколько", "пусть",
)
VOICE_MARKERS = (
    "честно", "реально", "правда", "пожалуй", "кажется", "похоже", "видимо",
    "наверное", "впрочем", "кстати", "к сожалению", "возможно", "на мой взгляд",
)

WORD_RX = re.compile(r"[А-Яа-яЁёA-Za-z0-9]+(?:-[А-Яа-яЁёA-Za-z0-9]+)*")
SUBORD_RX = re.compile(
    r"(?<![А-Яа-яЁёA-Za-z0-9_-])(?:" + "|".join(re.escape(w) for w in SUBORD_WORDS) + r")(?![А-Яа-яЁёA-Za-z0-9_-])",
    re.I,
)
VOICE_RX = re.compile(
    r"(?<![А-Яа-яЁёA-Za-z0-9_-])(?:" + "|".join(re.escape(w) for w in VOICE_MARKERS) + r")(?![А-Яа-яЁёA-Za-z0-9_-])",
    re.I,
)
INITIAL_RX = re.compile(r"(?<![А-Яа-яЁёA-Za-z0-9_])([А-ЯЁA-Z])\.")
SENT_SPLIT_RX = re.compile(r"(?<=[.!?…])\s+(?=[«\"(\[]?[А-ЯЁA-Z0-9])")


@dataclass(frozen=True)
class ShapeMetrics:
    path: str
    words: int
    sentences: int
    mean_words: float
    median_words: float
    p90_words: int
    sd_words: float
    step_words: float
    subord_per_sent: float
    commas_per_sent: float
    voice_markers: int


def extract_prose_text(raw: str, *, path: str = "<stdin>") -> str:
    """Оставляет только прозу без frontmatter, блоков кода, таблиц, заголовков и ссылок."""
    lines = raw.lstrip("\ufeff").splitlines()
    _, body_start, _ = check_slop.parse_frontmatter(lines)
    is_mdx = Path(path).suffix.lower() == ".mdx"
    kept: list[str] = []
    for _, line in check_slop.iter_prose_lines(lines, body_start, [], is_mdx=is_mdx):
        s = line.strip()
        if not s or s.startswith(("#", "|", ":::", "{%", "---")):
            continue
        cleaned = check_slop.strip_non_prose_spans(line)
        cleaned = re.sub(r"^\s*(?:[-*+]|\d+\.)\s+", "", cleaned)
        cleaned = re.sub(r"[*_`>]+", "", cleaned).strip()
        if cleaned:
            kept.append(cleaned)
    return "\n".join(kept)


def split_sentences(prose: str) -> list[str]:
    """Делит текст на предложения, защищая сокращения и инициалы от ложного разрыва."""
    guard = "\x00"
    work = prose
    for abbr in ABBREV_WORDS:
        work = work.replace(abbr + ".", abbr + guard)
    work = INITIAL_RX.sub(r"\1" + guard, work)
    out: list[str] = []
    for part in SENT_SPLIT_RX.split(work):
        restored = part.replace(guard, ".").strip()
        if len(WORD_RX.findall(restored)) >= 2:
            out.append(restored)
    return out


def _percentile(sorted_vals: list[int], frac: float) -> int:
    if not sorted_vals:
        return 0
    idx = min(len(sorted_vals) - 1, int(frac * len(sorted_vals)))
    return sorted_vals[idx]


def analyze_text(raw: str, *, path: str = "<stdin>") -> ShapeMetrics:
    prose = extract_prose_text(raw, path=path)
    sents = split_sentences(prose)
    lengths = [len(WORD_RX.findall(s)) for s in sents]
    n = len(lengths)
    if n == 0:
        return ShapeMetrics(path, 0, 0, 0.0, 0.0, 0, 0.0, 0.0, 0.0, 0.0, 0)

    total_words = sum(lengths)
    mean = total_words / n
    sorted_len = sorted(lengths)
    mid = n // 2
    median = float(sorted_len[mid]) if n % 2 == 1 else (sorted_len[mid - 1] + sorted_len[mid]) / 2.0
    p90 = _percentile(sorted_len, 0.90)
    sd = math.sqrt(sum((x - mean) ** 2 for x in lengths) / n)
    step = (sum(abs(lengths[i] - lengths[i + 1]) for i in range(n - 1)) / (n - 1)) if n > 1 else 0.0
    subords = sum(len(SUBORD_RX.findall(s)) for s in sents)
    commas = sum(s.count(",") for s in sents)
    voice_markers = len(VOICE_RX.findall(prose))

    return ShapeMetrics(
        path=path,
        words=total_words,
        sentences=n,
        mean_words=round(mean, 2),
        median_words=round(median, 2),
        p90_words=p90,
        sd_words=round(sd, 2),
        step_words=round(step, 2),
        subord_per_sent=round(subords / n, 2),
        commas_per_sent=round(commas / n, 2),
        voice_markers=voice_markers,
    )


def compare_shapes(before: ShapeMetrics, after: ShapeMetrics) -> dict[str, object]:
    """Оценивает, не привела ли правка к уплощению ритма и потере придаточных/оговорок."""
    def pct_delta(a: float, b: float) -> float | None:
        if a == 0:
            return None
        return round(((b - a) / a) * 100.0, 1)

    deltas = {
        "words_pct": pct_delta(before.words, after.words),
        "p90_pct": pct_delta(before.p90_words, after.p90_words),
        "sd_pct": pct_delta(before.sd_words, after.sd_words),
        "step_pct": pct_delta(before.step_words, after.step_words),
        "subord_pct": pct_delta(before.subord_per_sent, after.subord_per_sent),
        "voice_markers_diff": after.voice_markers - before.voice_markers,
    }

    reasons: list[str] = []
    enough = before.sentences >= 5 and after.sentences >= 5
    if enough:
        p90_d = deltas["p90_pct"] or 0.0
        sd_d = deltas["sd_pct"] or 0.0
        step_d = deltas["step_pct"] or 0.0
        sub_d = deltas["subord_pct"] or 0.0

        if p90_d <= -25.0 and (sd_d <= -25.0 or step_d <= -25.0):
            reasons.append(f"резко сжался длинный ритм (p90 {p90_d:+.1f}%, разброс {sd_d:+.1f}%)")
        if before.sd_words >= 4.5 and after.sd_words < 3.0:
            reasons.append(f"предложения стали однообразными по длине (ст.откл {before.sd_words} -> {after.sd_words})")
        if p90_d <= -20.0 and sub_d <= -40.0 and before.subord_per_sent >= 0.4:
            reasons.append(f"упала сложность фраз (придаточных {sub_d:+.1f}% при сжатии p90 {p90_d:+.1f}%)")
    if before.voice_markers >= 2 and after.voice_markers == 0:
        reasons.append("исчезли все авторские оговорки и маркеры живой речи")

    return {
        "flattened": bool(reasons),
        "enough_sentences": enough,
        "reasons": reasons,
        "deltas": deltas,
    }


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Проверка ритма и синтаксического разнообразия текста до и после редактуры.")
    ap.add_argument("paths", nargs="+", help="файлы для замера (либо два файла при --compare)")
    ap.add_argument("--compare", action="store_true", help="сравнить ритм ДО (первый файл) и ПОСЛЕ (второй файл)")
    ap.add_argument("--strict", action="store_true", help="возвращать код 1 при обнаружении уплощения в режиме --compare")
    ap.add_argument("--format", choices=("text", "json"), default="text", help="формат вывода")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.compare and len(args.paths) != 2:
        print("Режим --compare требует ровно два пути: <ДО> <ПОСЛЕ>.", file=sys.stderr)
        return 2

    metrics: list[ShapeMetrics] = []
    for raw_path in args.paths:
        p = Path(raw_path)
        if not p.is_file():
            print(f"Файл не найден: {p}", file=sys.stderr)
            return 2
        metrics.append(analyze_text(p.read_text(encoding="utf-8", errors="replace"), path=str(p)))

    if args.compare:
        verdict = compare_shapes(metrics[0], metrics[1])
        payload = {"before": asdict(metrics[0]), "after": asdict(metrics[1]), "verdict": verdict}
        if args.format == "json":
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        else:
            b, a = metrics
            print(f"ДО ({b.path}): слов {b.words}, предл. {b.sentences}, p90={b.p90_words}, ст.откл={b.sd_words}, перепад={b.step_words}, придат./предл.={b.subord_per_sent}, оговорок={b.voice_markers}")
            print(f"ПОСЛЕ ({a.path}): слов {a.words}, предл. {a.sentences}, p90={a.p90_words}, ст.откл={a.sd_words}, перепад={a.step_words}, придат./предл.={a.subord_per_sent}, оговорок={a.voice_markers}")
            d = verdict["deltas"]
            print(f"Дельта: слов {d['words_pct']}%, p90 {d['p90_pct']}%, ст.откл {d['sd_pct']}%, перепад {d['step_pct']}%, придаточные {d['subord_pct']}%")
            if verdict["flattened"]:
                print("Предупреждение: текст стал заметно более плоским — " + "; ".join(verdict["reasons"]))
            else:
                print("Ок: живой перепад длин и разнообразие фраз сохранены.")
        return 1 if (args.strict and verdict["flattened"]) else 0

    if args.format == "json":
        print(json.dumps([asdict(m) for m in metrics], ensure_ascii=False, indent=2))
    else:
        for m in metrics:
            print(f"{m.path}: слов {m.words}, предл. {m.sentences}, средн.={m.mean_words}, p90={m.p90_words}, ст.откл={m.sd_words}, перепад={m.step_words}, придат./предл.={m.subord_per_sent}, оговорок={m.voice_markers}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
