#!/usr/bin/env python3
"""Предлагает (и по подтверждению --apply добавляет) новое правило анти-слопа из правки человека.

Примеры:
    python3 propose_rule.py --bad "Под капотом сервис тихо падает." --good "Внутри сервис падает без уведомления." --phrase "тихо падает" --why "Калька silent failure"
    python3 propose_rule.py --from-git article.md --corpus docs/
    python3 propose_rule.py --bad "..." --good "..." --phrase "..." --scope project --apply
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import subprocess
import sys
from pathlib import Path

SKILL_SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SKILL_SCRIPTS))

import check_slop  # noqa: E402

CYR_STOP = {"и", "в", "во", "на", "но", "а", "с", "со", "к", "по", "о", "об", "от", "до", "из", "у", "за", "для", "что", "как", "это", "не"}
INVARIABLE_WORDS = {
    "почти", "вместо", "после", "между", "очень", "вокруг", "внутри", "снаружи", "среди",
    "напротив", "вопреки", "согласно", "касательно", "относительно", "благодаря",
    "словно", "будто", "якобы", "именно", "просто", "более", "менее", "далее",
    "затем", "потом", "всегда", "никогда", "иногда", "часто", "редко", "быстро",
    "медленно", "тихо", "громко", "прямо", "точно", "явно", "ровно", "чисто",
    "строго", "полностью", "сразу", "вместе", "назад", "вперед", "вперёд",
}
ENDINGS = (
    "аться", "яться", "иться", "ться", "ать", "ять", "ить", "еть",
    "ого", "его", "ому", "ему", "ыми", "ими", "ами", "ями",
    "ою", "ею", "ую", "юю", "ая", "яя", "ое", "ее", "ые", "ие",
    "ой", "ей", "ёй", "ом", "ем", "ём", "ых", "их", "ах", "ях", "ов", "ев", "ёв",
    "ет", "ёт", "ут", "ют", "ит", "ят", "ся", "сь",
    "а", "я", "о", "е", "ё", "у", "ю", "ы", "и",
)
REGEX_META_CHARS = set("\\.^$*+?()[]{}|")
TRANSLIT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh",
    "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o",
    "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "h", "ц": "ts",
    "ч": "ch", "ш": "sh", "щ": "sch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
}


def slugify(text: str, prefix: str) -> str:
    low = text.lower()
    out = []
    for ch in low:
        if ch in TRANSLIT:
            out.append(TRANSLIT[ch])
        elif ch.isascii() and (ch.isalnum() or ch in "-_ "):
            out.append(ch if ch.isalnum() else "-")
        else:
            out.append("-")
    slug = re.sub(r"-{2,}", "-", "".join(out)).strip("-")
    slug = "-".join(slug.split("-")[:4])[:40].strip("-") or "rule"
    return f"{prefix}-{slug}"


def guess_category(phrase: str) -> str:
    low = phrase.lower()
    if re.search(r"[a-z]{3,}", low) or re.search(r"\b(?:тих\w+|молча|затрагив\w*|прозрачн\w+|управля\w+|на\s+\w+\s+основе)\b", low):
        return "calques"
    if re.search(r"\b(?:осуществл\w+|явля\w+|в\s+рамках|под\s+ключ|полн\w+\s+цикл|кратчайш\w+|партн[её]р|функционал)\b", low):
        return "bureaucracy"
    return "neuroslop"


CATEGORY_FILES = {
    "neuroslop": "neuroslop.json",
    "calques": "calques.json",
    "bureaucracy": "bureaucracy.json",
    "grammar": "grammar.json",
    "artifacts": "artifacts.json",
    "ai-tech": "ai_tech.json",
}


def cat_prefix(category: str, scope: str) -> str:
    if scope == "project":
        return "custom"
    return {
        "neuroslop": "slop",
        "calques": "calque",
        "bureaucracy": "bur",
        "grammar": "gram",
        "artifacts": "artifact",
        "ai-tech": "tech",
    }.get(category, "custom")


def tokenize_words(text: str) -> list[str]:
    return re.findall(r"[A-Za-zА-Яа-яЁё0-9]+(?:[/-][A-Za-zА-Яа-яЁё0-9]+)*", text)


def extract_pairs_from_diff(diff_text: str) -> list[tuple[str, str]]:
    """Извлекает пары (было, стало) из unified diff."""
    pairs: list[tuple[str, str]] = []
    removed: list[str] = []
    added: list[str] = []

    def flush() -> None:
        if removed and added:
            for b, g in zip(removed, added):
                if b.strip() != g.strip():
                    pairs.append((b.strip(), g.strip()))
        removed.clear()
        added.clear()

    for line in diff_text.splitlines():
        if line.startswith(("---", "+++", "@@", "diff ", "index ")):
            flush()
            continue
        if line.startswith("-"):
            txt = re.sub(r"^\s*(?:[-*+]|\d+\.)\s+", "", line[1:]).strip()
            if txt:
                removed.append(txt)
        elif line.startswith("+"):
            txt = re.sub(r"^\s*(?:[-*+]|\d+\.)\s+", "", line[1:]).strip()
            if txt:
                added.append(txt)
        else:
            flush()
    flush()
    return pairs


def extract_candidate_phrase(bad: str, good: str) -> tuple[str | None, float]:
    """Выделяет замененный фрагмент (1–4 слова) из пары предложений и коэффициент схожести."""
    b_toks = tokenize_words(bad)
    g_toks = tokenize_words(good)
    if not b_toks:
        return None, 0.0
    sm = difflib.SequenceMatcher(None, [t.lower() for t in b_toks], [t.lower() for t in g_toks])
    ratio = sm.ratio()
    candidates: list[str] = []
    for tag, i1, i2, _, _ in sm.get_opcodes():
        if tag in ("replace", "delete"):
            chunk = b_toks[i1:i2]
            meaningful = [w for w in chunk if w.lower() not in CYR_STOP]
            if meaningful and 1 <= len(chunk) <= 4:
                candidates.append(" ".join(chunk))
    if not candidates:
        return None, ratio
    # Предпочитаем самую содержательную фразу из 2–3 слов
    candidates.sort(key=lambda c: (1 if 2 <= len(c.split()) <= 3 else 0, len(c)), reverse=True)
    return candidates[0], ratio


def _escape_for_shared_regex(text: str) -> str:
    """Экранирует только метасимволы, совместимые и с Python re, и с JS RegExp(/gu)."""
    out: list[str] = []
    for ch in text:
        if ch in ("е", "ё"):
            out.append("[её]")
        elif ch in REGEX_META_CHARS:
            out.append("\\" + ch)
        else:
            out.append(ch)
    return "".join(out)


def token_to_regex(tok: str, stem: bool) -> str:
    low = tok.lower()
    if stem and re.search(r"[а-яё]", low) and len(low) >= 5 and low not in INVARIABLE_WORDS:
        for suf in ENDINGS:
            if len(suf) == 1 and len(low) < 6:
                continue
            min_root = 5 if len(suf) == 1 else 4
            if low.endswith(suf) and len(low) - len(suf) >= min_root:
                return _escape_for_shared_regex(low[: -len(suf)]) + r"\w*"
    return _escape_for_shared_regex(low)


def build_regex(phrase: str, *, stem: bool) -> str:
    toks = tokenize_words(phrase)
    if not toks:
        return _escape_for_shared_regex(phrase)
    parts: list[str] = []
    for t in toks:
        if "/" in t or "-" in t:
            sub = re.split(r"([/-])", t)
            parts.append("".join(s if s in ("/", "-") else token_to_regex(s, stem=stem) for s in sub if s))
        else:
            parts.append(token_to_regex(t, stem=stem))
    prefix = r"\b" if re.match(r"^[A-Za-zА-Яа-яЁё0-9_]", toks[0]) else ""
    suffix = r"\b" if re.search(r"[A-Za-zА-Яа-яЁё0-9_]$", toks[-1]) else ""
    return prefix + r"\s+".join(parts) + suffix


def test_pattern_on_examples(pattern: str, bad_list: list[str], good_list: list[str]) -> tuple[bool, bool]:
    rx = re.compile(pattern, re.I)
    bad_ok = all(rx.search(b) is not None for b in bad_list)
    good_ok = all(rx.search(g) is None for g in good_list)
    return bad_ok, good_ok


def scan_corpus(pattern: str, corpus_path: Path, ignore_paths: list[str]) -> list[dict[str, object]]:
    rx = re.compile(pattern, re.I)
    hits: list[dict[str, object]] = []
    targets = check_slop.collect_targets([str(corpus_path)])
    corpus_is_dir = corpus_path.is_dir()
    for target in targets:
        if corpus_is_dir:
            rel_parts = target.relative_to(corpus_path).parts
            if any(p in rel_parts[:-1] for p in ("rules", "tests")) or target.name == ".antislop.json":
                continue
        elif target.name == ".antislop.json":
            continue
        if check_slop.is_ignored_path(target, None, ignore_paths):
            continue
        raw_text = target.read_text(encoding="utf-8", errors="replace").lstrip("\ufeff")
        ext = target.suffix.lower()
        if ext in check_slop.CODE_EXTS:
            entries = check_slop.extract_code_strings(raw_text.splitlines())
        elif ext == ".json":
            entries = check_slop.extract_json_strings(raw_text)
        elif ext in (".yaml", ".yml"):
            entries = check_slop.extract_yaml_strings(raw_text.splitlines())
        else:
            lines = raw_text.splitlines()
            _, body_start, fm_lines = check_slop.parse_frontmatter(lines)
            entries = list(check_slop.iter_prose_lines(lines, body_start, fm_lines, is_mdx=(ext == ".mdx")))
        for line_no, raw in entries:
            clean = check_slop.strip_non_prose_spans(raw)
            m = rx.search(clean)
            if m:
                hits.append({"path": str(target), "line": line_no, "match": m.group(0), "line_text": clean.strip()[:100]})
                if len(hits) >= 15:
                    return hits
    return hits


def apply_rule(rule_obj: dict[str, object], *, scope: str, category: str, rules_dir: Path, config_path: Path) -> Path:
    if scope == "global":
        target = rules_dir / CATEGORY_FILES.get(category, f"{category}.json")
        if not target.is_file():
            raise FileNotFoundError(f"Файл категории не найден: {target}")
        data = json.loads(target.read_text(encoding="utf-8"))
        existing_ids = {r["id"] for r in data.get("rules", [])}
        if rule_obj["id"] in existing_ids:
            raise ValueError(f"Правило с id '{rule_obj['id']}' уже существует в {target}")
        data["rules"].append(rule_obj)
        target.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return target

    if config_path.is_file():
        cfg = json.loads(config_path.read_text(encoding="utf-8"))
    else:
        cfg = {"profile": "article", "yo": "mixed"}
    custom = cfg.setdefault("custom_rules", [])
    existing_ids = {r["id"] for r in custom if isinstance(r, dict) and "id" in r}
    if rule_obj["id"] in existing_ids:
        raise ValueError(f"Правило с id '{rule_obj['id']}' уже существует в {config_path}")
    custom.append(rule_obj)
    config_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return config_path


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Генерирует и проверяет предложение нового правила из правки человека.")
    ap.add_argument("--bad", action="append", default=[], help="исходный фрагмент с ошибкой (можно несколько)")
    ap.add_argument("--good", action="append", default=[], help="исправленный человеком фрагмент (можно несколько)")
    ap.add_argument("--from-git", help="извлечь пары «было/стало» из git diff файла")
    ap.add_argument("--diff", help="путь к unified diff (или '-' для stdin)")
    ap.add_argument("--phrase", help="точная проблемная фраза для регулярки (если не указана — выводится из diff)")
    ap.add_argument("--pattern", help="готовый regex вместо автоматического")
    ap.add_argument("--id", help="id правила")
    ap.add_argument("--category", choices=("neuroslop", "calques", "bureaucracy", "grammar", "artifacts", "ai-tech"), help="категория правила")
    ap.add_argument("--profiles", default="article,landing,social,docs,strict", help="профили через запятую")
    ap.add_argument("--why", help="почему фраза портит текст")
    ap.add_argument("--replace-with", help="чем заменять")
    ap.add_argument("--corpus", type=Path, help="файл или папка для проверки на ложные срабатывания")
    ap.add_argument("--scope", choices=("project", "global"), default="project", help="куда предлагать правило: .antislop.json (project) или skills/anti-slop/rules (global)")
    ap.add_argument("--config", type=Path, help="путь к .antislop.json (для scope=project)")
    ap.add_argument("--rules-dir", type=Path, default=check_slop.DEFAULT_RULES_DIR, help="каталог встроенных правил")
    ap.add_argument("--apply", action="store_true", help="записать правило в целевой файл (только после проверки)")
    ap.add_argument("--format", choices=("text", "json"), default="text", help="формат вывода")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    bad_list = list(args.bad)
    good_list = list(args.good)

    if args.from_git:
        git_path = Path(args.from_git)
        git_cwd = str(git_path.parent) if git_path.parent.exists() else None
        git_arg = git_path.name if git_cwd else args.from_git
        r = subprocess.run(["git", "diff", "--unified=0", "HEAD", "--", git_arg], cwd=git_cwd, capture_output=True, text=True)
        diff_txt = r.stdout if r.returncode == 0 and r.stdout.strip() else subprocess.run(["git", "diff", "--unified=0", "--", git_arg], cwd=git_cwd, capture_output=True, text=True).stdout
        for b, g in extract_pairs_from_diff(diff_txt):
            bad_list.append(b)
            good_list.append(g)
    elif args.diff:
        diff_txt = sys.stdin.read() if args.diff == "-" else Path(args.diff).read_text(encoding="utf-8")
        for b, g in extract_pairs_from_diff(diff_txt):
            bad_list.append(b)
            good_list.append(g)

    if not bad_list or not good_list:
        print("Нужна хотя бы одна пара --bad/--good либо правка в --from-git / --diff.", file=sys.stderr)
        return 2

    phrase = args.phrase
    sim_ratio = 1.0
    rep_good = good_list[0]
    if not phrase:
        for b_item, g_item in zip(bad_list, good_list):
            cand, r_ratio = extract_candidate_phrase(b_item, g_item)
            if cand:
                phrase = cand
                sim_ratio = r_ratio
                rep_good = g_item
                break
            sim_ratio = max(sim_ratio, r_ratio) if phrase else r_ratio

    # Проверяем, не ловится ли фраза уже существующими правилами
    cfg_start = Path.cwd()
    if args.from_git:
        git_path = Path(args.from_git)
        if git_path.parent.exists():
            cfg_start = git_path.resolve().parent
    if args.config is not None and not args.config.exists():
        cfg_data, cfg_root = {}, args.config.parent.resolve()
    else:
        cfg_data, cfg_root = check_slop.find_config(cfg_start, args.config)
    rules = check_slop.load_rules(args.rules_dir, packs={"all"})
    custom_items = cfg_data.get("custom_rules", [])
    if isinstance(custom_items, list) and custom_items:
        rules = rules + check_slop.compile_rule_items(custom_items, "custom")

    existing_hits = []
    for b in bad_list:
        for f in check_slop.check_text(b, rules=rules, profile="strict"):
            if f.rule_id not in ("typo-semicolon", "typo-list-capital", "typo-list-period"):
                existing_hits.append({"rule_id": f.rule_id, "match": f.match})

    if not phrase and not args.pattern:
        result = {
            "status": "prose_guideline",
            "recommendation": "Изменение затрагивает структуру или тон всей фразы (нет короткого повторяемого штампа).",
            "suggestion": "Запишите это как правило формулировок в текстовый справочник скилла, а не в регулярку.",
            "bad": bad_list,
            "good": good_list,
            "existing_hits": existing_hits,
        }
        if args.format == "json":
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            print("Рекомендация: для такой правки лучше текстовое правило в скилле, а не регулярка.")
            print(f"  Было:  {bad_list[0]}")
            print(f"  Стало: {good_list[0]}")
            if existing_hits:
                print(f"  Уже сработало: {existing_hits}")
        return 1 if args.apply else 0

    category = args.category or guess_category(phrase or bad_list[0])
    rule_id = args.id or slugify(phrase or "custom", cat_prefix(category, args.scope))
    profiles = [p.strip() for p in args.profiles.split(",") if p.strip()]

    if args.pattern:
        pattern = args.pattern
    else:
        stemmed = build_regex(phrase or "", stem=True)
        exact = build_regex(phrase or "", stem=False)
        s_bad, s_good = test_pattern_on_examples(stemmed, bad_list, good_list)
        pattern = stemmed if (s_bad and s_good) else exact

    try:
        bad_ok, good_ok = test_pattern_on_examples(pattern, bad_list, good_list)
        corpus_hits = scan_corpus(pattern, args.corpus, [str(x) for x in cfg_data.get("ignore_paths", [])]) if args.corpus else []
    except re.error as exc:
        print(f"Ошибка в regex: {exc}", file=sys.stderr)
        return 2

    already_covered = any(
        phrase and (phrase.lower() in h["match"].lower() or h["match"].lower() in phrase.lower())
        for h in existing_hits
    )

    rule_obj = {
        "id": rule_id,
        "label": phrase or rule_id,
        "severity": "WARN",
        "profiles": profiles,
        "pattern": pattern,
        "flags": ["IGNORECASE"],
        "why": args.why or f"Фразу «{phrase}» пользователь заменил на более точную формулировку.",
        "replace_with": args.replace_with or f"Например: «{rep_good}».",
        "examples": {"bad": bad_list, "good": good_list},
    }

    target_cfg = args.config or ((cfg_root / ".antislop.json") if cfg_root else (Path.cwd() / ".antislop.json"))
    target_path_preview = str((args.rules_dir / CATEGORY_FILES.get(category, f"{category}.json")) if args.scope == "global" else target_cfg)

    status = "ready"
    if already_covered:
        status = "already_covered"
    elif not (bad_ok and good_ok):
        status = "invalid_examples"
    elif sim_ratio < 0.25 and not args.phrase and not args.pattern:
        status = "needs_review"

    applied_to = None
    if args.apply:
        if status in ("invalid_examples", "already_covered"):
            print(f"Не применяю правило ({status}): проверьте примеры или дубликат.", file=sys.stderr)
            return 1
        applied_to = str(
            apply_rule(rule_obj, scope=args.scope, category=category, rules_dir=args.rules_dir, config_path=target_cfg)
        )

    payload = {
        "status": status,
        "scope": args.scope,
        "target": applied_to or target_path_preview,
        "applied": bool(applied_to),
        "validation": {"matches_bad": bad_ok, "skips_good": good_ok},
        "existing_hits": existing_hits,
        "corpus_hits": corpus_hits,
        "rule": rule_obj,
    }

    if args.format == "json":
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(f"Статус: {status} ({'записано в ' + applied_to if applied_to else 'черновик, цель: ' + target_path_preview})")
        if existing_hits:
            print(f"Пересечение с текущими правилами: {existing_hits}")
        print(f"Проверка примеров: bad={'OK' if bad_ok else 'FAIL'}, good={'OK' if good_ok else 'FAIL'}")
        if args.corpus:
            print(f"Совпадений в корпусе ({args.corpus}): {len(corpus_hits)}")
            for h in corpus_hits[:5]:
                print(f"  - {h['path']}:{h['line']} ({h['match']}): {h['line_text']}")
        print("\nПредлагаемое правило JSON:")
        print(json.dumps(rule_obj, ensure_ascii=False, indent=2))
        if not applied_to and status == "ready":
            print("\nЧтобы записать правило, повторите команду с флагом --apply.")

    return 0 if (bad_ok and good_ok) else 1


if __name__ == "__main__":
    raise SystemExit(main())
