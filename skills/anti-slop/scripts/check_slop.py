#!/usr/bin/env python3
"""Линтер русского текста на нейрослоп, кальки с английского, канцелярит и типографику.

Поддерживает .md, .mdx, .txt, .tsx, .jsx, .ts, .js, .json, .yaml/.yml, конфиг .antislop.json,
подключаемые наборы правил (--packs), точечные исключения (inline-комментарии, цитаты,
переопределение строгости правил) и единый вывод с Node.js-раннером.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from dataclasses import asdict, dataclass, replace
from pathlib import Path, PurePosixPath

DEFAULT_RULES_DIR = Path(__file__).resolve().parent.parent / "rules"
TEXT_FM_KEYS = ("title", "description", "desc", "subtitle", "lead")
SKIP_DIRS = {
    ".git", "node_modules", ".next", "dist", "build", "target",
    ".venv", "__pycache__", ".pytest_cache",
    ".claude", ".codex", ".agents", ".cursor", ".opencode",
}
SUPPORTED_EXTS = {
    ".md", ".markdown", ".mdx", ".txt",
    ".tsx", ".jsx", ".ts", ".mts", ".cts", ".js", ".mjs", ".cjs",
    ".json", ".yaml", ".yml",
}
CODE_EXTS = {".tsx", ".jsx", ".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"}

URL_RX = re.compile(r"\]\((?:[^()\n]|\([^()\n]*\))*\)|https?://\S+")
LINK_URL_ONLY_RX = re.compile(r"\]\((?:[^()\n]|\([^()\n]*\))*\)")
BARE_URL_RX = re.compile(r"https?://\S+")
INLINE_CODE_RX = re.compile(r"`[^`\n]+`")
INLINE_MATH_RX = re.compile(r"(?<!\$)\$(?!\s)(?:[^$\n`]|\\\$)+(?<!\s)\$(?!\$)")
MATH_FENCE_RX = re.compile(r"^\$\$")
GLOB_STAR_RX = re.compile(r"(?<![A-Za-zА-Яа-яЁё0-9_*])\*\.[A-Za-z0-9]+")
INLINE_MUL_RX = re.compile(r"(?<=[A-Za-z0-9])\*(?=[A-Za-z0-9])")
UNPAIRED_ASCII_PTR_RX = re.compile(r"(?:(?<=^)|(?<=\s))\*{1,2}[A-Za-z_][A-Za-z0-9_]*(?=$|[\s,);.])")
TASK_LIST_PREFIX_RX = re.compile(r"^\[(?: |x|X)\]\s+")
HTML_COMMENT_RX = re.compile(r"<!--.*?-->")
JSX_COMMENT_RX = re.compile(r"\{/\*.*?\*/\}")
ANTISLOP_COMMENT_RX = re.compile(
    r"<!--\s*antislop:[^>]*-->|\{/\*\s*antislop:.*?\*/\}|//\s*antislop:[^\n]*",
    re.I,
)
ANTISLOP_DIRECTIVE_RX = re.compile(
    r"(?:<!--|\{/\*|//)\s*antislop:(ignore-next-line|ignore-start|ignore-end|ignore)(?:\s+(.*?))?(?:-->|\*/\}|$)",
    re.I,
)
LIST_ITEM_RX = re.compile(r"^\s*(?:[-*+]|\d+\.)\s+(.*)$")
CHUNK_SEP_RX = re.compile(r"^[ \t]*---[ \t]*(?:comment.*)?$", re.M | re.I)
CYRILLIC_RX = re.compile(r"[А-Яа-яЁё]")
JSX_TEXT_ATTR_RX = re.compile(r'(?<![A-Za-z0-9_-])(?:title|description|desc|subtitle|question|alt|label|before|before-text)="([^"]*)"')
QUOTED_STR_RX = re.compile(r'(["\'])(?:\\.|(?!\1)[^\\\n])*\1')
CODE_SKIP_TAG_OPEN_RX = re.compile(r"^<(CodeBlock|pre|script|style)(?:\s|>|$)", re.I)
QUOTE_TAG_OPEN_RX = re.compile(r"^<(blockquote|Blockquote|Quote)(?:\s|>|$)")
JSX_TAG_STRIP_RX = re.compile(r"</?[A-Za-z][^>\n]*>")
INLINE_FORMAT_TAG_RX = re.compile(r"</?(?:strong|em|b|i|span|mark|u|s|small|sub|sup)\b[^>]*>", re.I)
INLINE_EXT_TAG_RX = re.compile(r"</?(?:strong|em|b|i|span|mark|u|s|small|sub|sup|a|Link)\b[^>]*>", re.I)
INLINE_JSX_TAG_NAMES = {
    "strong", "em", "b", "i", "span", "mark", "u", "s", "small", "sub", "sup", "a", "link",
}
JSX_ROOT_PREFIX_RX = re.compile(r"(?:^|[=({\[,?:&|;>]|=>|\breturn)\s*$")
JSX_TAG_TOKEN_RX = re.compile(r"<(/?)([A-Za-z][A-Za-z0-9]*)([^>\n]*)>")
INLINE_TYPE_PTR_RX = re.compile(r"(?:(?<=^)|(?<=\s))[A-Za-z_][A-Za-z0-9_]*\*(?=\s)")
CODE_STMT_RX = re.compile(
    r"(?:=>|===|!==|&&|\|\||\b(?:const|let|var|return|import|export|function|interface|type|throw|new)\b|[;={}()])"
)

YO_ANY_RX = re.compile(r"\w*[ёЁ]\w*")
YO_WORD_RX = re.compile(r"\b(?=\w{2,})\w*[ёЁ]\w*\b")
UNAMBIGUOUS_E_FOR_YO_RX = re.compile(
    r"\b(?:"
    r"еще|ее|причем|вперед|"
    r"придется|найдется|остается|дается|удается|"
    r"живет|идет|ведет|несет|дает|встает|"
    r"пойдет|пройдет|дойдет|найдет|придет|возьмет|начнет|поймет|приведет|вернется|"
    r"надежн\w*|серьезн\w*|жестк\w*|четк\w*|тяжел\w*|черн(?:ый|ого|ому|ым|ом|ая|ой|ую|ое|ые|ых|ыми)|"
    r"объем(?:|а|у|ом|е|ов|ам|ами|ах)|"
    r"отчет(?:|а|у|ом|е|ов|ам|ами|ах)|"
    r"учет(?:|а|у|ом|е)|"
    r"счет(?:|у|ом|е)|"
    r"расчет(?:|а|у|ом|е|ов|ам|ами|ах)|"
    r"разъем(?:|а|у|ом|е|ов|ам|ами|ах)|"
    r"прием(?:|а|у|ом|е|ов|ам|ами|ах)|"
    r"трех|четырех"
    r")\b",
    re.I,
)

PROFILES: dict[str, dict[str, object]] = {
    "article": {
        "yo": "mixed",
        "semicolon": "warn",
        "lists": "strict",
        "stars": True,
        "plain_text": False,
        "strict_exit": False,
    },
    "landing": {
        "yo": "mixed",
        "semicolon": "warn",
        "lists": "strict",
        "stars": True,
        "plain_text": False,
        "strict_exit": False,
    },
    "social": {
        "yo": "ignore",
        "semicolon": "warn",
        "lists": "ignore",
        "stars": False,
        "plain_text": True,
        "strict_exit": False,
    },
    "docs": {
        "yo": "mixed",
        "semicolon": "ignore",
        "lists": "sentences",
        "stars": True,
        "plain_text": False,
        "strict_exit": False,
    },
    "strict": {
        "yo": "mixed",
        "semicolon": "error",
        "lists": "strict",
        "stars": True,
        "plain_text": False,
        "strict_exit": True,
    },
}

HIDDEN_ARTIFACT_RX = re.compile(
    r"[\u00ad\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ue200-\ue204]"
    r"|(?<=[A-Za-zА-Яа-яЁё0-9 \t])\u200d|\u200d(?=[A-Za-zА-Яа-яЁё0-9 \t])"
)
NARROW_WORD_SPACE_RX = re.compile(r"(?<=[А-Яа-яЁёA-Za-z])\u202f(?=[А-Яа-яЁёA-Za-z])")
LEAKED_URL_RX = re.compile(
    r"sandbox:/|vertexaisearch\.cloud\.google\.com/grounding-api-redirect|utm_source=(?:openai|chatgpt(?:\.com)?)(?![A-Za-z0-9_-])",
    re.I,
)
MIXED_TOKEN_RX = re.compile(r"[A-Za-zА-Яа-яЁё]+")
LATIN_LETTER_RX = re.compile(r"[A-Za-z]")
JS_ESCAPE_RX = re.compile(r"\\(?:[nrtbfv'\"\\]|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2})")
BOLD_LIST_ITEM_RX = re.compile(r"^\s*(?:[-*+]|\d+\.)\s+\*\*[^*\n]{1,80}(?:\*\*\s*[:.—]|\s*[:.]\*\*)\s+\S")
QUOTED_SPAN_RX = re.compile(r'"[^"\n]*"|«[^»\n]*»')
COMMENT_SEP_RX = re.compile(r"^[ \t]*---[ \t]*comment\b", re.I)
FRAG_ABBREV_RX = re.compile(
    r"(?<![A-Za-zА-Яа-яЁё0-9_])(?:т\.\s*д|т\.\s*п|т\.\s*е|т\.\s*к|и\.\s*о|см|напр|стр|рис|табл|гг|вв|г|в|руб|коп|млн|млрд|тыс|проф|акад|англ|др|пр)\.",
    re.I,
)
FRAG_INITIAL_RX = re.compile(r"(?<![A-Za-zА-Яа-яЁё0-9_])([А-ЯЁA-Z])\.")
FRAG_SENT_SPLIT_RX = re.compile(r"(?<=[.!?…])(?:[«\"'\])]*)\s+")
FRAG_WORD_RX = re.compile(r"[A-Za-zА-Яа-яЁё0-9]+")
FRAG_VERB_ENDING_RX = re.compile(
    r"(?:ться|тся|[аяеиоуы]ть|[дсзй]ти|чь|чься|"
    r"ешь|[её]шь|ишь|ете|[её]те|ите|емся|[её]мся|имся|ем|[её]м|им|"
    r"утся|ются|атся|ятся|ут|ют|ется|[её]тся|ится|ет|[её]т|ит|"
    r"(?:ал|ял|ел|ил|ол|ул|ыл)(?:ся|ась|ось|ись|а|о|и)?|"
    r"(?:ш|м|в|н|с|з|р|г|б|п|д|т)(?:ла|ло|ли|лась|лось|лись)|"
    r"[аяеиоуы]ю|ую|усь|юсь|"
    r"(?:ен|ена|ено|ены|[её]н|[её]на|[её]но|[её]ны))$",
    re.I,
)
FRAG_SPECIAL_VERBS = {
    "могу", "смогу", "хочу", "пишу", "вижу", "сижу", "иду", "жду", "беру", "скажу", "напишу", "покажу",
    "шел", "шёл", "шла", "шло", "шли", "вышел", "вышла", "вышло", "вышли",
    "пришел", "пришёл", "пришла", "пришло", "пришли", "ушел", "ушёл", "ушла", "ушло", "ушли",
    "пошел", "пошёл", "пошла", "пошло", "пошли", "прошел", "прошёл", "прошла", "прошло", "прошли",
    "нашел", "нашёл", "нашла", "нашло", "нашли", "дошел", "дошёл", "дошла", "дошло", "дошли",
    "мог", "смог", "могла", "смогла", "могло", "смогло", "могли", "смогли",
    "помог", "помогла", "помогло", "помогли", "стал", "стала", "стало", "стали",
    "дал", "дала", "дало", "дали", "взял", "взяла", "взяло", "взяли",
}
FRAG_PREDICATIVES = {
    "безразлично", "больно", "будет", "буду", "будут", "был", "была", "были", "было",
    "важно", "возможно", "готово", "готов", "готова", "готовы", "достаточно", "жаль",
    "интересно", "можно", "мочь", "надо", "нельзя", "непонятно", "нужно", "нужен", "нужна", "нужны",
    "обидно", "понятно", "помочь", "пора", "приятно", "стыдно", "страшно", "трудно",
    "хватит", "ясно", "есть", "нет", "это", "проще", "лучше", "хуже", "быстрее", "верно", "точно",
}
FRAG_ABSTRACT_TERMS = {
    "будущее", "важность", "выбор", "возможность", "вопрос", "итог", "ключ", "магия",
    "подход", "проблема", "причина", "решение", "результат", "сила", "смысл", "трата",
    "уровень", "факт", "цена", "ценность", "шанс", "ошибка",
}
HTML_ENTITY_RX = re.compile(r"&(?:mdash|ndash|laquo|raquo|nbsp|ldquo|rdquo);")
CAPS_RUN_RX = re.compile(
    r"(?:^|(?<=[\s(*_«„\"'—–-]))([А-ЯЁ]{2,}(?:[\s,:-]+[А-ЯЁ]{2,}){2,})(?=$|[\s.,!?:;*_ )»\"'\n—–-])"
)
CAPS_WORD_RX = re.compile(r"[А-ЯЁ]{2,}")
NOST_WORD_RX = re.compile(
    r"(?<![А-Яа-яЁёA-Za-z0-9_])(?:"
    r"прозрачност|предсказуемост|эффективност|масштабируемост|управляемост|"
    r"гибкост|над[её]жност|стабильност|устойчивост|производительност|"
    r"отказоустойчивост|актуальност|конкурентоспособност|вовлеч[её]нност|"
    r"осмысленност|системност|экспертност|релевантност|согласованност|"
    r"целостност|автономност|доступност|бесшовност|результативност|"
    r"оперативност|инновационност|универсальност|функциональност"
    r")(?:ь|и|ью|ям|ями|ях)(?![А-Яа-яЁёA-Za-z0-9_])",
    re.I,
)

FLAG_MAP = {
    "IGNORECASE": re.IGNORECASE,
    "MULTILINE": re.MULTILINE,
    "DOTALL": re.DOTALL,
}


class ConfigError(ValueError):
    """Ошибка конфигурации или схемы правила."""


@dataclass(frozen=True)
class Rule:
    id: str
    category: str
    label: str
    severity: str
    profiles: tuple[str, ...]
    regex: re.Pattern[str]
    why: str
    replace_with: str
    pack: str = "core"


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    level: str
    rule_id: str
    message: str
    match: str = ""
    why: str = ""
    replace_with: str = ""


def normalize_severity(raw: object, context: str, *, allow_off: bool = False) -> str:
    val = str(raw).strip().upper()
    allowed = ("ERROR", "WARN", "OFF") if allow_off else ("ERROR", "WARN")
    if val not in allowed:
        opts = "ERROR, WARN или OFF" if allow_off else "ERROR или WARN"
        raise ConfigError(f"Некорректное значение severity={raw!r} ({context}): ожидается {opts}.")
    return val


def compile_rule_items(
    items: list[dict[str, object]],
    default_category: str,
    default_pack: str = "core",
) -> list[Rule]:
    loaded: list[Rule] = []
    for item in items:
        if not isinstance(item, dict):
            raise ConfigError(f"Ожидался объект правила в категории {default_category}, получено: {type(item).__name__}.")
        rid = str(item.get("id", "")).strip()
        if not rid:
            raise ConfigError(f"У правила в категории {default_category} отсутствует поле id.")
        severity = normalize_severity(item.get("severity", "WARN"), f"правило {rid}")
        raw_flags = item.get("flags", ["IGNORECASE"])
        if raw_flags is None or not isinstance(raw_flags, list):
            raise ConfigError(f"Поле flags у правила {rid} должно быть массивом.")
        flags = 0
        for flag_name in raw_flags:
            if str(flag_name) not in FLAG_MAP:
                raise ConfigError(f"Неизвестный флаг {flag_name!r} у правила {rid}.")
            flags |= FLAG_MAP[str(flag_name)]
        raw_pat = item.get("pattern")
        if not isinstance(raw_pat, str) or not raw_pat:
            raise ConfigError(f"У правила {rid} отсутствует непустое поле pattern.")
        try:
            rx = re.compile(raw_pat, flags)
        except re.error as exc:
            raise ConfigError(f"Ошибка в regex правила {rid}: {exc}") from exc
        raw_profiles = item.get("profiles", ["article", "landing", "social", "docs", "strict"])
        if raw_profiles is None or not isinstance(raw_profiles, list) or not all(isinstance(p, str) for p in raw_profiles):
            raise ConfigError(f"Поле profiles у правила {rid} должно быть массивом строк.")
        loaded.append(
            Rule(
                id=rid,
                category=str(item.get("category", default_category)),
                label=str(item.get("label", rid)),
                severity=severity,
                profiles=tuple(raw_profiles),
                regex=rx,
                why=str(item.get("why", "")),
                replace_with=str(item.get("replace_with", "")),
                pack=str(item.get("pack", default_pack)),
            )
        )
    return loaded


def discover_packs(rules_dir: Path) -> list[dict[str, object]]:
    """Возвращает метаданные доступных наборов правил в rules_dir."""
    if not rules_dir.is_dir():
        raise FileNotFoundError(f"Каталог правил не найден: {rules_dir}")
    packs: list[dict[str, object]] = []
    for json_path in sorted(rules_dir.glob("*.json")):
        data = json.loads(json_path.read_text(encoding="utf-8"))
        category = str(data.get("category", json_path.stem))
        is_default = bool(data.get("default", True))
        pack_name = str(data.get("pack", "core" if is_default else category))
        packs.append(
            {
                "file": json_path.name,
                "category": category,
                "pack": pack_name,
                "default": is_default,
                "title": str(data.get("title", pack_name)),
            }
        )
    return packs


def load_rules(
    rules_dir: Path,
    categories: set[str] | None = None,
    packs: set[str] | None = None,
) -> list[Rule]:
    """Загружает регулярные правила из *.json в каталоге rules_dir с учетом паков и категорий."""
    if not rules_dir.is_dir():
        raise FileNotFoundError(f"Каталог правил не найден: {rules_dir}")
    load_all = packs is not None and "all" in packs
    requested_packs = set(packs or ())
    loaded: list[Rule] = []
    for json_path in sorted(rules_dir.glob("*.json")):
        data = json.loads(json_path.read_text(encoding="utf-8"))
        category = str(data.get("category", json_path.stem))
        is_default = bool(data.get("default", True))
        pack_name = str(data.get("pack", "core" if is_default else category))
        explicit_cat = bool(categories and category in categories)
        if not (load_all or is_default or pack_name in requested_packs or explicit_cat):
            continue
        if categories and category not in categories:
            continue
        loaded.extend(compile_rule_items(data.get("rules", []), category, default_pack=pack_name))
    return loaded


def find_config(start_dir: Path, explicit: Path | None) -> tuple[dict[str, object], Path | None]:
    """Ищет .antislop.json вверх от start_dir (или загружает явный конфиг)."""
    if explicit is not None:
        if not explicit.is_file():
            raise FileNotFoundError(f"Конфиг не найден: {explicit}")
        try:
            data = json.loads(explicit.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            raise ConfigError(f"Ошибка JSON в конфиге {explicit}: {exc}") from exc
        if not isinstance(data, dict):
            raise ConfigError(f"Конфиг {explicit} должен быть JSON-объектом.")
        return data, explicit.parent.resolve()

    cur = start_dir.resolve()
    for parent in (cur, *cur.parents):
        cand = parent / ".antislop.json"
        if cand.is_file():
            try:
                data = json.loads(cand.read_text(encoding="utf-8-sig"))
            except json.JSONDecodeError as exc:
                raise ConfigError(f"Ошибка JSON в конфиге {cand}: {exc}") from exc
            if not isinstance(data, dict):
                raise ConfigError(f"Конфиг {cand} должен быть JSON-объектом.")
            return data, parent
        if (parent / ".git").exists():
            break
    return {}, None


def glob_match(glob: str, text: str) -> bool:
    """Матчит glob (**/*/?) детерминированным NFA за O(|glob| * |text|) без экспоненциального backtracking."""
    norm = re.sub(r"\*{2,}", "**", glob)
    while "/**/**/" in norm:
        norm = norm.replace("/**/**/", "/**/")

    toks: list[tuple[str, str]] = []
    i = 0
    n = len(norm)
    while i < n:
        if norm.startswith("/**/", i):
            toks.append(("LIT", "/"))
            toks.append(("LEAD", ""))
            i += 4
        elif norm.startswith("**/", i):
            toks.append(("LEAD", ""))
            i += 3
        elif norm.startswith("/**", i):
            toks.append(("TAIL", ""))
            i += 3
        elif norm.startswith("**", i):
            toks.append(("ANY", ""))
            i += 2
        elif norm[i] == "*":
            toks.append(("STAR", ""))
            i += 1
        elif norm[i] == "?":
            toks.append(("Q", ""))
            i += 1
        else:
            toks.append(("LIT", norm[i]))
            i += 1

    eps: list[list[int]] = []
    trans: list[tuple[str, str, int] | None] = []

    def new_node() -> int:
        idx = len(eps)
        eps.append([])
        trans.append(None)
        return idx

    start = new_node()
    cur = start
    for kind, val in toks:
        if kind == "LIT":
            nxt = new_node()
            trans[cur] = ("LIT", val, nxt)
            cur = nxt
        elif kind == "Q":
            nxt = new_node()
            trans[cur] = ("NON_SLASH", "", nxt)
            cur = nxt
        elif kind == "STAR":
            nxt = new_node()
            eps[cur].append(nxt)
            trans[cur] = ("NON_SLASH", "", cur)
            cur = nxt
        elif kind == "ANY":
            nxt = new_node()
            eps[cur].append(nxt)
            trans[cur] = ("ANY", "", cur)
            cur = nxt
        elif kind == "LEAD":
            nxt = new_node()
            any_node = new_node()
            slash_node = new_node()
            eps[cur].append(nxt)
            eps[cur].append(any_node)
            trans[any_node] = ("ANY", "", any_node)
            eps[any_node].append(slash_node)
            trans[slash_node] = ("LIT", "/", nxt)
            cur = nxt
        elif kind == "TAIL":
            nxt = new_node()
            tail_any = new_node()
            eps[cur].append(nxt)
            trans[cur] = ("LIT", "/", tail_any)
            eps[tail_any].append(nxt)
            trans[tail_any] = ("ANY", "", tail_any)
            cur = nxt

    accept = cur

    def closure(initial: set[int]) -> set[int]:
        res = set(initial)
        stack = list(initial)
        while stack:
            node = stack.pop()
            for nb in eps[node]:
                if nb not in res:
                    res.add(nb)
                    stack.append(nb)
        return res

    states = closure({start})
    for ch in text:
        nxt_set: set[int] = set()
        for s in states:
            tr = trans[s]
            if tr is None:
                continue
            t_kind, t_val, target = tr
            if (
                (t_kind == "ANY")
                or (t_kind == "NON_SLASH" and ch != "/")
                or (t_kind == "LIT" and ch == t_val)
            ):
                nxt_set.add(target)
        states = closure(nxt_set)
        if not states:
            return False
    return accept in states


def is_ignored_path(path: Path, config_root: Path | None, patterns: list[str]) -> bool:
    if path.name == ".antislop.json" or not patterns:
        return path.name == ".antislop.json"
    resolved = path.resolve()
    rel = resolved.relative_to(config_root).as_posix() if config_root and resolved.is_relative_to(config_root) else path.as_posix()
    return any(glob_match(pat, rel) or glob_match(pat, path.name) for pat in patterns)


def _parse_fm_list_value(raw: str) -> list[str]:
    val = raw.strip()
    if not val:
        return []
    if val.startswith("[") and val.endswith("]"):
        try:
            parsed = json.loads(val)
            if isinstance(parsed, list):
                return [str(x).strip() for x in parsed if str(x).strip()]
        except json.JSONDecodeError:
            inner = val[1:-1]
            return [part.strip().strip("\"'") for part in inner.split(",") if part.strip().strip("\"'")]
    return [part.strip().strip("\"'") for part in val.split(",") if part.strip().strip("\"'")]


def parse_frontmatter_with_lists(lines: list[str]) -> tuple[dict[str, str], int, list[tuple[int, str]], dict[str, list[str]]]:
    """Возвращает (словарь frontmatter, индекс первой строки тела, текстовые строки, списки настроек)."""
    front: dict[str, str] = {}
    text_lines: list[tuple[int, str]] = []
    fm_lists: dict[str, list[str]] = {}
    if not lines or lines[0].strip() != "---":
        return front, 0, text_lines, fm_lists

    end = next((i for i, line in enumerate(lines[1:], 1) if line.strip() == "---"), -1)
    if end < 0:
        return front, 0, text_lines, fm_lists

    in_text_key = False
    active_list_key: str | None = None
    for idx in range(1, end):
        raw = lines[idx]
        m = re.match(r"^([A-Za-z0-9_-]+)\s*:\s*(.*)$", raw)
        if m:
            key, val = m.group(1).strip(), m.group(2).strip()
            front[key] = val
            in_text_key = key in TEXT_FM_KEYS
            if key in ("ignore_rules", "ignore_words"):
                active_list_key = key
                if val:
                    fm_lists.setdefault(key, []).extend(_parse_fm_list_value(val))
            else:
                active_list_key = None
            if in_text_key and val and val not in ("|-", "|", ">-", ">"):
                text_lines.append((idx + 1, val))
        elif active_list_key and re.match(r"^\s*-\s+(.+)$", raw):
            item_val = re.sub(r"^\s*-\s+", "", raw).strip().strip("\"'")
            if item_val:
                fm_lists.setdefault(active_list_key, []).append(item_val)
        elif in_text_key and raw.startswith((" ", "\t")) and raw.strip():
            text_lines.append((idx + 1, raw.strip()))
        else:
            in_text_key = False
            active_list_key = None

    return front, end + 1, text_lines, fm_lists


def parse_frontmatter(lines: list[str]) -> tuple[dict[str, str], int, list[tuple[int, str]]]:
    """Возвращает (словарь frontmatter, индекс первой строки тела, текстовые строки frontmatter)."""
    front, body_start, text_lines, _ = parse_frontmatter_with_lists(lines)
    return front, body_start, text_lines


def _parse_rule_ids_arg(arg: str | None) -> set[str] | None:
    if not arg:
        return None
    parts = [p.strip() for p in re.split(r"[\s,]+", arg.strip()) if p.strip()]
    return set(parts) if parts else None


def _add_ignore(ignore_map: dict[int, set[str] | None], line_no: int, rule_ids: set[str] | None) -> None:
    if rule_ids is None:
        ignore_map[line_no] = None
        return
    if line_no in ignore_map:
        existing = ignore_map[line_no]
        if existing is None:
            return
        existing.update(rule_ids)
    else:
        ignore_map[line_no] = set(rule_ids)


def build_ignore_map(lines: list[str], *, is_markdown: bool = True) -> dict[int, set[str] | None]:
    """Собирает точечные исключения из inline-комментариев antislop:ignore*."""
    ignore_map: dict[int, set[str] | None] = {}
    fence = ""
    in_code_tag: str | None = None
    in_math_block = False
    in_indented_code = False
    prev_blank_or_start = True
    in_list = False
    open_blocks: list[tuple[int, set[str] | None]] = []
    closed_spans: list[tuple[int, int, set[str] | None]] = []

    for idx, raw in enumerate(lines):
        line_no = idx + 1
        stripped = raw.strip()
        if is_markdown:
            work_fence = re.sub(r"^(?:\s*>\s*)+", "", raw).strip()
            m_fence = re.match(r"^(`{3,}|~{3,})", work_fence)
            if m_fence:
                marker = m_fence.group(1)
                if not fence:
                    fence = marker
                elif marker[0] == fence[0] and len(marker) >= len(fence):
                    fence = ""
                in_indented_code = False
                in_list = False
                prev_blank_or_start = False
                continue
            if fence:
                continue

            if in_math_block:
                if stripped.endswith("$$"):
                    in_math_block = False
                continue
            if MATH_FENCE_RX.match(stripped):
                if len(stripped) == 2 or not stripped[2:].rstrip().endswith("$$"):
                    in_math_block = True
                prev_blank_or_start = False
                continue

            if in_code_tag:
                if re.search(rf"</{re.escape(in_code_tag)}\s*>", raw, re.I):
                    in_code_tag = None
                continue
            m_code_tag = CODE_SKIP_TAG_OPEN_RX.match(stripped)
            if m_code_tag:
                tag_name = m_code_tag.group(1)
                if "/>" not in stripped and not re.search(rf"</{re.escape(tag_name)}\s*>", stripped, re.I):
                    in_code_tag = tag_name
                in_indented_code = False
                prev_blank_or_start = False
                continue

            is_list_line = bool(LIST_ITEM_RX.match(raw))
            if not stripped:
                prev_blank_or_start = True
                continue
            if in_indented_code:
                if raw.startswith(("    ", "\t")):
                    continue
                in_indented_code = False
            if prev_blank_or_start and not in_list and not is_list_line:
                if raw.startswith(("    ", "\t")) and not stripped.startswith("<"):
                    in_indented_code = True
                    prev_blank_or_start = False
                    continue
            if is_list_line:
                in_list = True
            elif prev_blank_or_start and not raw.startswith((" ", "\t")):
                in_list = False
            prev_blank_or_start = False

        for m in ANTISLOP_DIRECTIVE_RX.finditer(raw):
            kind = m.group(1).lower()
            rids = _parse_rule_ids_arg(m.group(2))
            if kind == "ignore":
                _add_ignore(ignore_map, line_no, rids)
            elif kind == "ignore-next-line":
                _add_ignore(ignore_map, line_no + 1, rids)
            elif kind == "ignore-start":
                open_blocks.append((line_no, rids))
            elif kind == "ignore-end":
                if open_blocks:
                    start_line, block_rids = open_blocks.pop()
                    closed_spans.append((start_line, line_no, block_rids))

    for start_line, end_line, block_rids in closed_spans:
        for ln in range(start_line, end_line + 1):
            _add_ignore(ignore_map, ln, block_rids)

    return ignore_map


def is_line_suppressed(ignore_map: dict[int, set[str] | None], line_no: int, rule_id: str | None = None) -> bool:
    if line_no not in ignore_map:
        return False
    allowed = ignore_map[line_no]
    if allowed is None:
        return True
    if rule_id is None:
        return False
    return rule_id in allowed


def get_ignored_spans(text: str, ignored_phrases: list[str]) -> list[tuple[int, int]]:
    if not ignored_phrases:
        return []
    low = text.lower()
    spans: list[tuple[int, int]] = []
    for w in ignored_phrases:
        pos = 0
        while True:
            idx = low.find(w, pos)
            if idx < 0:
                break
            spans.append((idx, idx + len(w)))
            pos = idx + 1
    return spans


def mask_ignored_phrases(text: str, ignored_phrases: list[str]) -> str:
    spans = get_ignored_spans(text, ignored_phrases)
    if not spans:
        return text
    chars = list(text)
    for start, end in spans:
        for i in range(start, end):
            chars[i] = " "
    return "".join(chars)


def _extract_mdx_line_text(raw: str, in_open_tag: bool) -> tuple[str, bool]:
    """Извлекает читаемый текст и атрибуты из строки MDX, отслеживая многострочный открывающий тег."""
    attrs = [m.group(1) for m in JSX_TEXT_ATTR_RX.finditer(raw) if CYRILLIC_RX.search(m.group(1))]
    if in_open_tag:
        closed = ">" in raw
        after = raw.split(">", 1)[1] if closed else ""
        parts = list(attrs)
        if after.strip():
            cleaned = JSX_TAG_STRIP_RX.sub(" ", after).strip()
            if CYRILLIC_RX.search(cleaned):
                parts.append(cleaned)
        return (" . ".join(parts), not closed)

    stripped = raw.lstrip()
    if re.match(r"^<[A-Za-z]", stripped) and ">" not in stripped:
        return (" . ".join(attrs), True)

    cleaned = JSX_TAG_STRIP_RX.sub(" ", raw)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    parts = list(attrs)
    if cleaned and cleaned not in parts:
        parts.append(cleaned)
    return (" . ".join(parts), False)


def iter_prose_lines(
    lines: list[str],
    body_start: int,
    fm_text_lines: list[tuple[int, str]],
    *,
    is_mdx: bool = False,
    ignore_quotes: bool = False,
):
    """Итерирует (номер_строки_1based, строка) вне блоков кода, комментариев и (опционально) цитат."""
    for line_no, text in fm_text_lines:
        yield line_no, text

    fence = ""
    in_html_comment = False
    in_jsx_comment = False
    in_code_tag: str | None = None
    in_quote_tag: str | None = None
    in_math_block = False
    in_open_jsx_tag = False
    in_indented_code = False
    prev_blank_or_start = True
    in_list = False

    for idx in range(body_start, len(lines)):
        raw = lines[idx]
        stripped = raw.strip()

        work_fence = re.sub(r"^(?:\s*>\s*)+", "", raw).strip()
        m_fence = re.match(r"^(`{3,}|~{3,})", work_fence)
        if m_fence:
            marker = m_fence.group(1)
            if not fence:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = ""
            in_indented_code = False
            in_list = False
            prev_blank_or_start = False
            continue
        if fence:
            continue

        if in_math_block:
            if stripped.endswith("$$"):
                in_math_block = False
            continue
        if MATH_FENCE_RX.match(stripped):
            if len(stripped) == 2 or not stripped[2:].rstrip().endswith("$$"):
                in_math_block = True
            prev_blank_or_start = False
            continue

        # HTML-комментарии
        if in_html_comment:
            if "-->" in raw:
                in_html_comment = False
            continue
        if "<!--" in raw and "-->" not in raw:
            in_html_comment = True
            continue

        # Многострочные JSX-комментарии в MDX
        if is_mdx:
            if in_jsx_comment:
                if "*/}" in raw:
                    in_jsx_comment = False
                continue
            if "{/*" in raw and "*/}" not in raw:
                in_jsx_comment = True
                continue
            raw = JSX_COMMENT_RX.sub(" ", raw)
            stripped = raw.strip()

        # Блоки <CodeBlock>, <pre>, <script>, <style>
        if in_code_tag:
            if re.search(rf"</{re.escape(in_code_tag)}\s*>", raw, re.I):
                in_code_tag = None
            continue
        m_code_tag = CODE_SKIP_TAG_OPEN_RX.match(stripped)
        if m_code_tag:
            tag_name = m_code_tag.group(1)
            if "/>" not in stripped and not re.search(rf"</{re.escape(tag_name)}\s*>", stripped, re.I):
                in_code_tag = tag_name
            in_indented_code = False
            prev_blank_or_start = False
            continue

        # Блоки <blockquote> / <Blockquote> / <Quote> при ignore_quotes
        if in_quote_tag:
            if re.search(rf"</{re.escape(in_quote_tag)}\s*>", raw, re.I):
                in_quote_tag = None
            continue
        if ignore_quotes:
            m_q_tag = QUOTE_TAG_OPEN_RX.match(stripped)
            if m_q_tag:
                q_tag = m_q_tag.group(1)
                if "/>" not in stripped and not re.search(rf"</{re.escape(q_tag)}\s*>", stripped, re.I):
                    in_quote_tag = q_tag
                prev_blank_or_start = False
                continue
            if stripped.startswith(">"):
                in_list = False
                in_indented_code = False
                prev_blank_or_start = False
                continue

        # Отступные блоки кода (4 пробела или таб вне списка после пустой строки)
        is_list_line = bool(LIST_ITEM_RX.match(raw))
        if not stripped:
            prev_blank_or_start = True
            continue

        if in_indented_code:
            if raw.startswith(("    ", "\t")):
                continue
            in_indented_code = False

        if prev_blank_or_start and not in_list and not is_list_line and not in_open_jsx_tag:
            if raw.startswith(("    ", "\t")) and not stripped.startswith("<"):
                in_indented_code = True
                prev_blank_or_start = False
                continue

        if is_list_line:
            in_list = True
        elif prev_blank_or_start and not raw.startswith((" ", "\t")):
            in_list = False
        prev_blank_or_start = False

        if is_mdx:
            if re.match(r"^(?:import|export)\s+", stripped):
                continue
            if in_open_jsx_tag or re.match(r"^</?[A-Za-z]", stripped):
                extracted, in_open_jsx_tag = _extract_mdx_line_text(raw, in_open_jsx_tag)
                if extracted:
                    yield idx + 1, extracted
                continue

        yield idx + 1, raw


def _can_start_js_regex(text: str, slash_pos: int) -> bool:
    k = slash_pos - 1
    while k >= 0 and text[k] in " \t\r\n":
        k -= 1
    if k < 0:
        return True
    prev = text[k]
    if prev in "([={,:!&|?^~*;":
        return True
    if prev in "+-" and (k == 0 or text[k - 1] != prev):
        return True
    if prev == ">":
        return True
    if prev.isalnum() or prev in "_$":
        end = k + 1
        while k >= 0 and (text[k].isalnum() or text[k] in "_$"):
            k -= 1
        ident = text[k + 1 : end]
        if ident not in {
            "return", "throw", "case", "typeof", "void", "delete",
            "in", "instanceof", "new", "await", "yield", "else", "do", "default",
        }:
            return False
        j = k
        while j >= 0 and text[j] in " \t\r\n":
            j -= 1
        if j >= 0 and text[j] == ".":
            return False
        return True
    return False


def _skip_js_regex_literal(text: str, pos: int) -> int:
    n = len(text)
    pos += 1
    in_class = False
    while pos < n:
        ch = text[pos]
        if ch == "\\":
            pos += 2
            continue
        if ch == "\n":
            return pos
        if ch == "[":
            in_class = True
        elif ch == "]" and in_class:
            in_class = False
        elif ch == "/" and not in_class:
            pos += 1
            while pos < n and text[pos].isalpha():
                pos += 1
            return pos
        pos += 1
    return pos


def strip_js_comments_and_console(text: str) -> str:
    """Убирает //, /* */, {/* */} и console.*(...) из JS/TS/TSX/JSX, сохраняя номера строк."""
    n = len(text)
    out = list(text)
    i = 0

    def blank_slice(start: int, end: int) -> None:
        for k in range(start, end):
            if out[k] != "\n":
                out[k] = " "

    def skip_string(pos: int, quote: str) -> int:
        pos += 1
        while pos < n:
            ch = text[pos]
            if ch == "\\":
                pos += 2
                continue
            if quote != "`" and ch == "\n":
                return pos + 1
            if quote == "`" and ch == "$" and pos + 1 < n and text[pos + 1] == "{":
                pos = skip_braces(pos + 2)
                continue
            if ch == quote:
                return pos + 1
            pos += 1
        return pos

    def skip_braces(pos: int) -> int:
        depth = 1
        while pos < n and depth > 0:
            ch = text[pos]
            if ch in ("'", '"', "`"):
                pos = skip_string(pos, ch)
            elif ch == "{":
                depth += 1
                pos += 1
            elif ch == "}":
                depth -= 1
                pos += 1
            elif text.startswith("//", pos):
                nl = text.find("\n", pos)
                pos = nl if nl >= 0 else n
            elif text.startswith("/*", pos):
                end = text.find("*/", pos + 2)
                pos = end + 2 if end >= 0 else n
            elif ch == "/" and _can_start_js_regex(text, pos):
                pos = _skip_js_regex_literal(text, pos)
            else:
                pos += 1
        return pos

    console_rx = re.compile(r"(?<![A-Za-z0-9_$.])console\s*\.\s*(?:log|warn|error|info|debug|trace)\s*\(")

    while i < n:
        ch = text[i]
        if ch in ("'", '"', "`"):
            i = skip_string(i, ch)
            continue
        if text.startswith("//", i):
            nl = text.find("\n", i)
            end = nl if nl >= 0 else n
            blank_slice(i, end)
            i = end
            continue
        if text.startswith("{/*", i):
            end_idx = text.find("*/}", i + 3)
            end = end_idx + 3 if end_idx >= 0 else n
            blank_slice(i, end)
            i = end
            continue
        if text.startswith("/*", i):
            end_idx = text.find("*/", i + 2)
            end = end_idx + 2 if end_idx >= 0 else n
            blank_slice(i, end)
            i = end
            continue
        if ch == "/" and _can_start_js_regex(text, i):
            i = _skip_js_regex_literal(text, i)
            continue
        if ch == "c":
            m = console_rx.match(text, i)
            if m:
                j = m.end()
                depth = 1
                while j < n and depth > 0:
                    c2 = text[j]
                    if c2 in ("'", '"', "`"):
                        j = skip_string(j, c2)
                    elif text.startswith("//", j):
                        nl = text.find("\n", j)
                        j = nl if nl >= 0 else n
                    elif text.startswith("/*", j):
                        e2 = text.find("*/", j + 2)
                        j = e2 + 2 if e2 >= 0 else n
                    elif c2 == "(":
                        depth += 1
                        j += 1
                    elif c2 == ")":
                        depth -= 1
                        j += 1
                    else:
                        j += 1
                blank_slice(i, j)
                i = j
                continue
        i += 1
    return "".join(out)


def _extract_multiline_templates(text: str) -> tuple[str, list[tuple[int, str]]]:
    """Извлекает статический текст шаблонных строк `...` (включая многострочные), сохраняя вложенные строки в ${...}."""
    n = len(text)
    out = list(text)
    entries: list[tuple[int, str]] = []
    i = 0
    line_no = 1

    def blank_outer(start: int, end: int) -> None:
        for k in range(start, end):
            if out[k] != "\n":
                out[k] = " "

    def scan_template(start: int, start_line: int) -> tuple[int, int]:
        pos = start + 1
        cur_line = start_line
        buf: list[str] = []
        while pos < n:
            ch = text[pos]
            if ch == "\\":
                if pos + 1 < n:
                    nxt = text[pos + 1]
                    if nxt == "\n":
                        cur_line += 1
                        buf.append(" ")
                    elif nxt in ("n", "r", "t"):
                        buf.append(" ")
                    else:
                        buf.append(nxt)
                    pos += 2
                    continue
            if ch == "$" and pos + 1 < n and text[pos + 1] == "{":
                blank_outer(start, pos + 2)
                buf.append(" ")
                pos += 2
                depth = 1
                expr_start = pos
                while pos < n and depth > 0:
                    c2 = text[pos]
                    if c2 == "\n":
                        cur_line += 1
                        pos += 1
                    elif c2 in ("'", '"'):
                        pos += 1
                        while pos < n:
                            if text[pos] == "\\":
                                pos += 2
                                continue
                            if text[pos] in (c2, "\n"):
                                if text[pos] == "\n":
                                    cur_line += 1
                                pos += 1
                                break
                            pos += 1
                    elif c2 == "/" and _can_start_js_regex(text, pos):
                        old_p = pos
                        pos = _skip_js_regex_literal(text, pos)
                        cur_line += text[old_p:pos].count("\n")
                    elif c2 == "`":
                        pos, cur_line = scan_template(pos, cur_line)
                    elif c2 == "{":
                        depth += 1
                        pos += 1
                    elif c2 == "}":
                        depth -= 1
                        pos += 1
                    else:
                        pos += 1
                start = pos
                _ = expr_start
                continue
            if ch == "`":
                blank_outer(start, pos + 1)
                joined = " ".join("".join(buf).split())
                if CYRILLIC_RX.search(joined):
                    entries.append((start_line, joined))
                return pos + 1, cur_line
            if ch == "\n":
                cur_line += 1
                buf.append(" ")
            else:
                buf.append(ch)
            pos += 1
        return pos, cur_line

    while i < n:
        ch = text[i]
        if ch == "\n":
            line_no += 1
            i += 1
        elif ch in ("'", '"'):
            q = ch
            i += 1
            while i < n:
                if text[i] == "\\":
                    if i + 1 < n and text[i + 1] == "\n":
                        line_no += 1
                    i += 2
                    continue
                if text[i] == "\n":
                    line_no += 1
                    i += 1
                    break
                if text[i] == q:
                    i += 1
                    break
                i += 1
        elif ch == "/" and _can_start_js_regex(text, i):
            i = _skip_js_regex_literal(text, i)
        elif ch == "`":
            i, line_no = scan_template(i, line_no)
        else:
            i += 1

    return "".join(out), entries


def _strip_non_jsx_braces(raw: str) -> str:
    n = len(raw)
    out = list(raw)
    i = 0
    while i < n:
        if raw[i] == "{":
            depth = 1
            j = i + 1
            while j < n and depth > 0:
                if raw[j] == "{":
                    depth += 1
                elif raw[j] == "}":
                    depth -= 1
                j += 1
            if depth == 0:
                inner = raw[i + 1 : j - 1]
                if "<" not in inner and not CYRILLIC_RX.search(inner):
                    for k in range(i, j):
                        out[k] = " "
                    i = j
                    continue
        i += 1
    return "".join(out)


def _normalize_inline_jsx_tags(s: str) -> str:
    parts: list[str] = []
    last = 0
    outer_depth = 0
    root_inline_stack: list[str] = []

    for m in JSX_TAG_TOKEN_RX.finditer(s):
        is_close = bool(m.group(1))
        tag_low = m.group(2).lower()
        attrs = m.group(3)
        self_closing = not is_close and attrs.rstrip().endswith("/")
        parts.append(s[last : m.start()])

        if tag_low in INLINE_JSX_TAG_NAMES:
            if self_closing:
                parts.append(" ")
            elif not is_close:
                if outer_depth == 0:
                    prefix = "".join(parts)
                    if JSX_ROOT_PREFIX_RX.search(prefix):
                        root_inline_stack.append(tag_low)
                        outer_depth += 1
                        parts.append("<_>")
            else:
                if root_inline_stack and root_inline_stack[-1] == tag_low and outer_depth == len(root_inline_stack):
                    root_inline_stack.pop()
                    outer_depth = max(0, outer_depth - 1)
                    parts.append("</_>")
        else:
            if not self_closing:
                if is_close:
                    outer_depth = max(0, outer_depth - 1)
                else:
                    outer_depth += 1
            parts.append(m.group(0))

        last = m.end()

    parts.append(s[last:])
    return "".join(parts)


def extract_code_strings(lines: list[str]) -> list[tuple[int, str]]:
    """Извлекает русскоязычные строковые литералы и JSX-текст (включая многострочный) из .tsx/.jsx/.ts/.js."""
    cleaned_source = strip_js_comments_and_console("\n".join(lines))
    no_templates_source, template_entries = _extract_multiline_templates(cleaned_source)
    out: list[tuple[int, str]] = list(template_entries)

    jsx_buf_line = 0
    jsx_buf_parts: list[str] = []

    def flush_jsx() -> None:
        nonlocal jsx_buf_line, jsx_buf_parts
        if jsx_buf_parts:
            joined = " ".join(" ".join(jsx_buf_parts).split())
            if CYRILLIC_RX.search(joined):
                out.append((jsx_buf_line, joined))
            jsx_buf_line = 0
            jsx_buf_parts = []

    for line_no, raw in enumerate(no_templates_source.splitlines(), 1):
        stripped = raw.strip()
        if stripped.startswith(("import ", "export type ")):
            flush_jsx()
            continue

        for m in QUOTED_STR_RX.finditer(raw):
            val = m.group(0)[1:-1]
            if CYRILLIC_RX.search(val):
                out.append((line_no, val))

        no_quotes = QUOTED_STR_RX.sub(" ", raw)
        no_expr = _normalize_inline_jsx_tags(_strip_non_jsx_braces(no_quotes))

        # Замкнутые сегменты >текст< внутри строки
        for m in re.finditer(r">([^<>]+)<", no_expr):
            flush_jsx()
            val = " ".join(m.group(1).split())
            if CYRILLIC_RX.search(val) and not re.search(r"=>|===|!==|\breturn\b", val):
                out.append((line_no, val))

        # Многострочный JSX-текст: закрытие ...текст</Tag>, открытие <Tag>текст..., либо чистая строка текста
        work_bare = re.sub(r">[^<>]+<", " ", no_expr)
        if not stripped:
            flush_jsx()
            continue

        if "<" in work_bare or ">" in work_bare:
            # Хвост перед первым < (закрытие предыдущего многострочного JSX-блока)
            m_close = re.match(r"^([^<>]+)<", work_bare)
            if m_close and jsx_buf_parts:
                tail = " ".join(m_close.group(1).split())
                if tail and not CODE_STMT_RX.search(tail):
                    jsx_buf_parts.append(tail)
                flush_jsx()
            else:
                flush_jsx()

            # Хвост после последнего > (начало многострочного JSX-блока), не путая с =>
            m_open = re.search(r"(?<!=)>([^<>]+)$", work_bare)
            if m_open:
                head = " ".join(m_open.group(1).split())
                if head and CYRILLIC_RX.search(head) and not CODE_STMT_RX.search(head):
                    jsx_buf_line = line_no
                    jsx_buf_parts = [head]
        else:
            bare = " ".join(work_bare.split())
            if bare and CYRILLIC_RX.search(bare) and not CODE_STMT_RX.search(bare):
                if not jsx_buf_parts:
                    jsx_buf_line = line_no
                jsx_buf_parts.append(bare)
            else:
                flush_jsx()

    flush_jsx()
    out.sort(key=lambda item: item[0])
    return out


def extract_json_strings(text: str) -> list[tuple[int, str]]:
    """Извлекает строковые значения с кириллицей из JSON, сохраняя точные номера строк за O(N)."""
    try:
        json.loads(text)
    except json.JSONDecodeError:
        return []

    out: list[tuple[int, str]] = []
    n = len(text)
    line_no = 1
    i = 0
    while i < n:
        ch = text[i]
        if ch == "\n":
            line_no += 1
            i += 1
            continue
        if ch == '"':
            str_line = line_no
            j = i + 1
            while j < n:
                c2 = text[j]
                if c2 == "\\":
                    j += 2
                    continue
                if c2 == "\n":
                    line_no += 1
                elif c2 == '"':
                    j += 1
                    break
                j += 1
            raw_tok = text[i:j]
            k = j
            while k < n and text[k] in " \t\r\n":
                k += 1
            is_key = k < n and text[k] == ":"
            if not is_key:
                try:
                    val = json.loads(raw_tok)
                    if isinstance(val, str) and CYRILLIC_RX.search(val):
                        out.append((str_line, val))
                except json.JSONDecodeError:
                    pass
            i = j
            continue
        i += 1
    return out


def _strip_yaml_comment(line: str) -> str:
    quote: str | None = None
    i = 0
    while i < len(line):
        ch = line[i]
        if quote is not None:
            if ch == "\\" and quote == '"':
                i += 2
                continue
            if ch == quote:
                quote = None
        else:
            if ch in ("'", '"'):
                quote = ch
            elif ch == "#" and (i == 0 or line[i - 1].isspace()):
                return line[:i].rstrip()
        i += 1
    return line


def _split_yaml_key_value(line: str) -> tuple[bool, str]:
    quote: str | None = None
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if quote is not None:
            if ch == "\\" and quote == '"':
                i += 2
                continue
            if ch == quote:
                quote = None
        else:
            if ch in ("'", '"'):
                quote = ch
            elif ch == ":" and (i + 1 == n or line[i + 1].isspace()):
                return True, line[i + 1 :].strip()
        i += 1
    return False, line


def extract_yaml_strings(lines: list[str]) -> list[tuple[int, str]]:
    """Извлекает строковые значения с кириллицей из YAML-файлов, поддерживая блочные скаляры."""
    out: list[tuple[int, str]] = []
    block_indent: int | None = None
    block_start_line = 0
    block_parts: list[str] = []

    def flush_block(*, exit_block: bool = True) -> None:
        nonlocal block_indent, block_start_line, block_parts
        if block_parts:
            joined = " ".join(block_parts).strip()
            if CYRILLIC_RX.search(joined):
                out.append((block_start_line, joined))
        block_parts = []
        block_start_line = 0
        if exit_block:
            block_indent = None

    for line_no, raw in enumerate(lines, 1):
        indent = len(raw) - len(raw.lstrip(" "))
        stripped_raw = raw.strip()
        if block_indent is not None:
            if not stripped_raw:
                flush_block(exit_block=False)
                continue
            if indent >= block_indent:
                if not block_parts:
                    block_start_line = line_no
                block_parts.append(stripped_raw)
                continue
            flush_block(exit_block=True)

        stripped = _strip_yaml_comment(stripped_raw)
        if not stripped:
            continue
        work = re.sub(r"^-\s+", "", stripped)
        has_key, val = _split_yaml_key_value(work)
        if has_key and val in ("|", "|-", ">", ">-"):
            block_indent = indent + 1
            block_start_line = line_no + 1
            block_parts = []
            continue
        cleaned = (val if has_key else work).strip().strip("\"'")
        if CYRILLIC_RX.search(cleaned):
            out.append((line_no, cleaned))

    flush_block(exit_block=True)
    return out


def strip_non_prose_spans(line: str) -> str:
    """Убирает URL, markdown-ссылки (оставляя анкор), LaTeX, inline-теги, inline-код и директивы antislop."""
    cleaned = line
    if "antislop:" in cleaned.lower():
        cleaned = ANTISLOP_COMMENT_RX.sub(" ", cleaned)
    if "-->" in cleaned:
        cleaned = HTML_COMMENT_RX.sub(" ", cleaned)
    if "*/}" in cleaned:
        cleaned = JSX_COMMENT_RX.sub(" ", cleaned)
    if "`" in cleaned:
        cleaned = INLINE_CODE_RX.sub(" ", cleaned)
    if "$" in cleaned:
        cleaned = INLINE_MATH_RX.sub(" ", cleaned)
    if "](" in cleaned:
        cleaned = re.sub(r"\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)", r"\1", cleaned)
    if "http" in cleaned:
        cleaned = BARE_URL_RX.sub(" ", cleaned)
    if "<" in cleaned:
        cleaned = INLINE_FORMAT_TAG_RX.sub("", cleaned)
    return cleaned


def check_yo(
    path: str,
    prose_entries: list[tuple[int, str]],
    mode: str,
    *,
    ignored_phrases: list[str] | None = None,
    ignore_map: dict[int, set[str] | None] | None = None,
) -> list[Finding]:
    """Проверяет политику по букве «ё»: ignore, mixed (смешивание е/ё) или forbid (запрет ё)."""
    if mode == "ignore":
        return []

    findings: list[Finding] = []
    yo_hits: list[tuple[int, str]] = []
    e_hits: list[tuple[int, str]] = []
    rx_yo = YO_ANY_RX if mode == "forbid" else YO_WORD_RX
    rule_id = "typo-yo-forbid" if mode == "forbid" else "typo-yo-mixed"
    imap = ignore_map or {}

    for line_no, raw in prose_entries:
        if is_line_suppressed(imap, line_no, rule_id):
            continue
        clean = mask_ignored_phrases(strip_non_prose_spans(raw), ignored_phrases or [])
        for m in rx_yo.finditer(clean):
            tok = m.group(0)
            if mode == "mixed" and tok[0].isupper():
                prefix = clean[: m.start()].rstrip()
                if prefix and prefix[-1] not in ".!?…:—«\"(":
                    continue
            yo_hits.append((line_no, tok))
        for m in UNAMBIGUOUS_E_FOR_YO_RX.finditer(clean):
            e_hits.append((line_no, m.group(0)))

    if mode == "forbid":
        if yo_hits:
            words = sorted({w for _, w in yo_hits})[:10]
            findings.append(
                Finding(
                    path=path,
                    line=yo_hits[0][0],
                    level="ERROR",
                    rule_id="typo-yo-forbid",
                    message=f"буква «ё» запрещена профилем, замените на «е»: {', '.join(words)}",
                    match=", ".join(words),
                    why="В тексте выбран стандарт последовательного письма без «ё».",
                    replace_with="Замените «ё» на «е» во всех найденных словах.",
                )
            )
    elif mode == "mixed" and yo_hits and e_hits:
        yo_words = sorted({w for _, w in yo_hits})[:5]
        e_words = sorted({w for _, w in e_hits})[:5]
        findings.append(
            Finding(
                path=path,
                line=e_hits[0][0],
                level="WARN",
                rule_id="typo-yo-mixed",
                message=f"смешаны «ё» ({', '.join(yo_words)}) и «е» вместо «ё» ({', '.join(e_words)})",
                match=", ".join(e_words),
                why="В одном тексте лучше придерживаться одного стандарта: либо везде писать «ё», либо везде «е».",
                replace_with="Приведите слова к единому написанию.",
            )
        )
    return findings


def check_semicolon(
    path: str,
    prose_entries: list[tuple[int, str]],
    mode: str,
    *,
    ignored_phrases: list[str] | None = None,
) -> list[Finding]:
    if mode == "ignore":
        return []
    level = "ERROR" if mode == "error" else "WARN"
    findings: list[Finding] = []
    for line_no, raw in prose_entries:
        clean = mask_ignored_phrases(strip_non_prose_spans(raw), ignored_phrases or [])
        clean = re.sub(r"&[a-zA-Z0-9#]+;", "", clean)
        if ";" in clean:
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    level=level,
                    rule_id="typo-semicolon",
                    message="точка с запятой «;» утяжеляет синтаксис — разделите на два предложения или запятую",
                    match=";",
                    why="В короткой и живой прозе «;» выглядит канцелярски.",
                    replace_with="Поставьте точку и начните новое предложение, либо используйте запятую.",
                )
            )
    return findings


def _is_code_only_list_item(item: str) -> bool:
    no_links = LINK_URL_ONLY_RX.sub("", item)
    no_code = INLINE_CODE_RX.sub("", no_links)
    no_punct = re.sub(r"[\s*_`\[\]«»\"'()—–-]+", "", no_code)
    return not bool(re.search(r"[A-Za-zА-Яа-яЁё]", no_punct))


def _is_short_fragment_list_item(item: str) -> bool:
    clean = LINK_URL_ONLY_RX.sub("", item)
    no_code_clean = INLINE_CODE_RX.sub(" ", clean)
    if ";" in no_code_clean:
        return False
    words = re.findall(r"[A-Za-zА-Яа-яЁё0-9]+(?:[./_-][A-Za-zА-Яа-яЁё0-9]+)*", no_code_clean)
    return len(words) <= 4


def check_lists(
    path: str,
    lines: list[str],
    body_start: int,
    *,
    mode: str = "strict",
    ignore_quotes: bool = False,
) -> list[Finding]:
    """Проверяет пункты списков: с заглавной буквы и с точкой/:/?/! на конце, без «;»."""
    if mode == "ignore":
        return []
    findings: list[Finding] = []
    items: list[tuple[int, str]] = []
    cur_line = 0
    cur_text: str | None = None
    fence = ""
    in_code_tag: str | None = None
    in_quote_tag: str | None = None
    in_math_block = False
    in_indented_code = False
    prev_blank_or_start = True

    def flush() -> None:
        nonlocal cur_text
        if cur_text is not None:
            items.append((cur_line, cur_text))
            cur_text = None

    for idx in range(body_start, len(lines)):
        raw = lines[idx]
        line_no = idx + 1
        stripped = raw.strip()
        work_fence = re.sub(r"^(?:\s*>\s*)+", "", raw).strip()
        m_fence = re.match(r"^(`{3,}|~{3,})", work_fence)
        if m_fence:
            marker = m_fence.group(1)
            if not fence:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = ""
            flush()
            in_indented_code = False
            prev_blank_or_start = False
            continue
        if fence:
            continue

        if in_math_block:
            if stripped.endswith("$$"):
                in_math_block = False
            continue
        if MATH_FENCE_RX.match(stripped):
            flush()
            if len(stripped) == 2 or not stripped[2:].rstrip().endswith("$$"):
                in_math_block = True
            prev_blank_or_start = False
            continue

        if in_code_tag:
            if re.search(rf"</{re.escape(in_code_tag)}\s*>", raw, re.I):
                in_code_tag = None
            continue
        m_code_tag = CODE_SKIP_TAG_OPEN_RX.match(stripped)
        if m_code_tag:
            flush()
            tag_name = m_code_tag.group(1)
            if "/>" not in stripped and not re.search(rf"</{re.escape(tag_name)}\s*>", stripped, re.I):
                in_code_tag = tag_name
            in_indented_code = False
            prev_blank_or_start = False
            continue

        if in_quote_tag:
            if re.search(rf"</{re.escape(in_quote_tag)}\s*>", raw, re.I):
                in_quote_tag = None
            continue
        if ignore_quotes:
            m_q = QUOTE_TAG_OPEN_RX.match(stripped)
            if m_q:
                flush()
                qt = m_q.group(1)
                if "/>" not in stripped and not re.search(rf"</{re.escape(qt)}\s*>", stripped, re.I):
                    in_quote_tag = qt
                prev_blank_or_start = False
                continue
            if stripped.startswith(">"):
                flush()
                prev_blank_or_start = False
                continue

        if not stripped:
            keep_para_item = False
            if cur_text is not None:
                j = idx + 1
                while j < len(lines) and not lines[j].strip():
                    j += 1
                if j < len(lines):
                    nxt_raw = lines[j]
                    nxt_stripped = nxt_raw.strip()
                    if (
                        nxt_raw.startswith((" ", "\t"))
                        and not LIST_ITEM_RX.match(nxt_raw)
                        and not nxt_stripped.startswith((":::", "#", "|", "<", ">", "```", "~~~", "$$"))
                    ):
                        keep_para_item = True
            if not keep_para_item:
                flush()
            prev_blank_or_start = True
            continue

        m = None if "{%" in raw else LIST_ITEM_RX.match(raw)
        if in_indented_code:
            if raw.startswith(("    ", "\t")):
                continue
            in_indented_code = False

        if prev_blank_or_start and cur_text is None and not m and raw.startswith(("    ", "\t")) and not stripped.startswith("<"):
            in_indented_code = True
            prev_blank_or_start = False
            continue

        prev_blank_or_start = False

        if m:
            flush()
            cur_line = line_no
            cur_text = m.group(1).strip()
        elif cur_text is not None and not stripped.startswith((":::", "#", "|", "<", ">")):
            cur_text += " " + stripped
        else:
            flush()

    flush()

    for line_no, raw_item in items:
        item = ANTISLOP_COMMENT_RX.sub("", raw_item).strip()
        item_no_task = TASK_LIST_PREFIX_RX.sub("", item)
        clean_item = URL_RX.sub("", item_no_task)
        plain = re.sub(r"[*_`\[\]«»\"']", "", clean_item).strip()
        if not plain or item.startswith(("![", "[fragment:", "[snippet:")):
            continue
        first = next((c for c in plain if c.isalnum()), "")
        starts_with_code = bool(re.match(r"^(?:[*_]{1,3})?(?:`+|\[`|-{1,2}[A-Za-z0-9]|/[A-Za-z0-9_.~-])", item_no_task.lstrip()))
        if first.isalpha() and first.islower() and not starts_with_code and not re.match(r"[a-z]+[A-Z]", plain):
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    level="ERROR",
                    rule_id="typo-list-capital",
                    message=f"пункт списка со строчной буквы: «{item[:55]}»",
                    match=item[:40],
                    why="Для статей и документации пункты списка оформляются с заглавной буквы.",
                    replace_with="Начните пункт с прописной буквы.",
                )
            )
        tail_src = LINK_URL_ONLY_RX.sub("]", item)
        tail_src = INLINE_EXT_TAG_RX.sub("", tail_src)
        if "-->" in tail_src:
            tail_src = HTML_COMMENT_RX.sub("", tail_src)
        tail = re.sub(r"[*_`\s]+$", "", tail_src)
        tail_for_punct = re.sub(r"[»\"')\]\s]+$", "", tail)
        if tail.endswith(";"):
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    level="ERROR",
                    rule_id="typo-list-semicolon",
                    message=f"«;» в конце пункта списка, нужна точка: «{item[-55:]}»",
                    match=";",
                    why="Списки с точкой с запятой читаются как юридический документ.",
                    replace_with="Замените «;» на точку (или двоеточие перед вложенным списком).",
                )
            )
        elif not tail_for_punct.endswith((".", ":", "?", "!")):
            if _is_code_only_list_item(item):
                continue
            if mode == "sentences" and _is_short_fragment_list_item(item):
                continue
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    level="ERROR",
                    rule_id="typo-list-period",
                    message=f"нет знака препинания в конце пункта списка: «{item[-55:]}»",
                    match=item[-25:],
                    why="Каждый пункт развернутого списка завершается точкой (кроме заголовка перед вложенным списком).",
                    replace_with="Поставьте точку в конце пункта.",
                )
            )
    return findings


def check_stars(
    path: str,
    lines: list[str],
    body_start: int,
    *,
    is_mdx: bool = False,
    ignore_quotes: bool = False,
) -> list[Finding]:
    """Проверяет парность и вложенность * / ** в Markdown."""
    findings: list[Finding] = []
    fence = ""
    in_html_comment = False
    in_jsx_comment = False
    in_code_tag: str | None = None
    in_quote_tag: str | None = None
    in_math_block = False
    in_indented_code = False
    prev_blank_or_start = True
    in_list = False
    buf: list[tuple[int, str]] = []

    def check_block(block: list[tuple[int, str]]) -> None:
        if not block:
            return
        start_line = block[0][0]
        joined = block[0][1]
        for _, nxt in block[1:]:
            joined = f"{joined[:-1]} {nxt}" if re.search(r"(^|[^\\])(\\\\)*\\$", joined) else f"{joined} {nxt}"
        raw_head = re.sub(r"^\s*(?:[-*+]|\d+\.)\s+", "", joined).strip()
        t = re.sub(r"\{%[^%]*%\}", "", raw_head)
        t = ANTISLOP_COMMENT_RX.sub("", t)
        if "-->" in t:
            t = HTML_COMMENT_RX.sub("", t)
        if "*/}" in t:
            t = JSX_COMMENT_RX.sub("", t)
        t = re.sub(r"`[^`]+`", "CODE", t)
        if "$" in t:
            t = re.sub(r"\$\$[^$\n]+\$\$", "MATH", t)
            t = INLINE_MATH_RX.sub("MATH", t)
        if "](" in t:
            t = LINK_URL_ONLY_RX.sub("](URL)", t)
        if "http" in t:
            t = BARE_URL_RX.sub("URL", t)
        t = GLOB_STAR_RX.sub("GLOB", t)
        t = INLINE_MUL_RX.sub("MUL", t)
        t = re.sub(r"(?:(?<=^)|(?<=\s))\*(?=\s|$)", "MUL", t)
        t = re.sub(r"\\([!-/:-@\[-`{-~])", "ESC", t)
        if "***" in t:
            findings.append(
                Finding(
                    path=path,
                    line=start_line,
                    level="ERROR",
                    rule_id="md-triple-stars",
                    message=f"тройные звездочки *** ломают парсеры Markdown: «{raw_head[:65]}»",
                    match="***",
                    why="Многие парсеры Markdown (включая MDX/Markdoc) ломаются на «***» и вложенном курсиве.",
                    replace_with="Оставьте только **жирный** или *курсив* без смешивания.",
                )
            )
            return
        t2 = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", t)
        t3 = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", t2)
        t4 = UNPAIRED_ASCII_PTR_RX.sub("PTR", t3)
        t5 = INLINE_TYPE_PTR_RX.sub("PTR", t4)
        if "*" in t5:
            findings.append(
                Finding(
                    path=path,
                    line=start_line,
                    level="ERROR",
                    rule_id="md-broken-stars",
                    message=f"непарная или вложенная звездочка (* внутри **): «{raw_head[:65]}»",
                    match="*",
                    why="Вложенный курсив внутри жирного часто не парсится и остается сырой звездочкой в HTML.",
                    replace_with="Уберите вложенный курсив или закройте парную звездочку.",
                )
            )

    for idx in range(body_start, len(lines)):
        raw = lines[idx]
        line_no = idx + 1
        stripped = raw.lstrip()
        trimmed = raw.strip()

        work_fence = re.sub(r"^(?:\s*>\s*)+", "", raw).strip()
        m_fence = re.match(r"^(`{3,}|~{3,})", work_fence)
        if m_fence:
            check_block(buf)
            buf = []
            marker = m_fence.group(1)
            if not fence:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = ""
            in_indented_code = False
            in_list = False
            prev_blank_or_start = False
            continue
        if fence:
            continue

        if in_math_block:
            if trimmed.endswith("$$"):
                in_math_block = False
            continue
        if MATH_FENCE_RX.match(trimmed):
            check_block(buf)
            buf = []
            if len(trimmed) == 2 or not trimmed[2:].rstrip().endswith("$$"):
                in_math_block = True
            prev_blank_or_start = False
            continue

        if in_html_comment:
            if "-->" in raw:
                in_html_comment = False
            continue
        if "<!--" in raw and "-->" not in raw:
            check_block(buf)
            buf = []
            in_html_comment = True
            continue

        if is_mdx:
            if in_jsx_comment:
                if "*/}" in raw:
                    in_jsx_comment = False
                continue
            if "{/*" in raw and "*/}" not in raw:
                check_block(buf)
                buf = []
                in_jsx_comment = True
                continue
            raw = JSX_COMMENT_RX.sub(" ", raw)
            stripped = raw.lstrip()
            trimmed = raw.strip()

        if in_code_tag:
            if re.search(rf"</{re.escape(in_code_tag)}\s*>", raw, re.I):
                in_code_tag = None
            continue
        m_code_tag = CODE_SKIP_TAG_OPEN_RX.match(trimmed)
        if m_code_tag:
            check_block(buf)
            buf = []
            tag_name = m_code_tag.group(1)
            if "/>" not in trimmed and not re.search(rf"</{re.escape(tag_name)}\s*>", trimmed, re.I):
                in_code_tag = tag_name
            in_indented_code = False
            prev_blank_or_start = False
            continue

        if in_quote_tag:
            if re.search(rf"</{re.escape(in_quote_tag)}\s*>", raw, re.I):
                in_quote_tag = None
            continue
        if ignore_quotes:
            m_q = QUOTE_TAG_OPEN_RX.match(trimmed)
            if m_q:
                check_block(buf)
                buf = []
                qt = m_q.group(1)
                if "/>" not in trimmed and not re.search(rf"</{re.escape(qt)}\s*>", trimmed, re.I):
                    in_quote_tag = qt
                prev_blank_or_start = False
                continue
            if trimmed.startswith(">"):
                check_block(buf)
                buf = []
                in_list = False
                in_indented_code = False
                prev_blank_or_start = False
                continue

        is_list_line = bool(LIST_ITEM_RX.match(raw))
        if not trimmed:
            check_block(buf)
            buf = []
            prev_blank_or_start = True
            continue

        if in_indented_code:
            if raw.startswith(("    ", "\t")):
                continue
            in_indented_code = False

        if prev_blank_or_start and not in_list and not is_list_line:
            if raw.startswith(("    ", "\t")) and not trimmed.startswith("<"):
                check_block(buf)
                buf = []
                in_indented_code = True
                prev_blank_or_start = False
                continue

        if is_list_line:
            in_list = True
        elif prev_blank_or_start and not raw.startswith((" ", "\t")):
            in_list = False
        prev_blank_or_start = False

        if stripped.startswith((":::", "{%", "---", "|", "[fragment:", "[snippet:")):
            check_block(buf)
            buf = []
            if stripped.startswith("|"):
                row_clean = INLINE_CODE_RX.sub("CODE", raw.strip()).strip("|")
                for cell in re.split(r"(?<!\\)\|", row_clean):
                    check_block([(line_no, cell.strip())])
            continue
        if stripped.startswith("<"):
            check_block(buf)
            buf = []
            if is_mdx:
                inner = JSX_TAG_STRIP_RX.sub(" ", raw).strip()
                if inner:
                    check_block([(line_no, inner)])
            continue
        if stripped.startswith("#") or is_list_line:
            check_block(buf)
            buf = [(line_no, raw)]
        else:
            buf = [(line_no, raw)] if not buf else buf + [(line_no, raw.strip())]

    check_block(buf)
    return findings


def check_plain_text_markdown(path: str, lines: list[str], body_start: int) -> list[Finding]:
    """Ловит сырую разметку Markdown в текстах для соцсетей, где она не рендерится."""
    findings: list[Finding] = []
    for idx in range(body_start, len(lines)):
        line_no = idx + 1
        raw = ANTISLOP_COMMENT_RX.sub("", lines[idx])
        if CHUNK_SEP_RX.match(raw):
            continue
        if re.search(r"\[[^\]]+\]\(https?://[^)]+\)", raw):
            findings.append(
                Finding(path, line_no, "ERROR", "social-md-link", "markdown-ссылка [текст](url) в plain-text — ставьте обычный URL", "[...](...)")
            )
        if re.match(r"^\s*#{1,6}\s+\S", raw):
            findings.append(
                Finding(path, line_no, "ERROR", "social-md-heading", "markdown-заголовок (#) не рендерится в соцсетях", "#")
            )
        if re.search(r"\*\*[^*\n]+\*\*", raw):
            findings.append(
                Finding(path, line_no, "ERROR", "social-md-bold", "markdown-жирный (**текст**) остается звездочками в соцсетях", "**")
            )
        if re.search(r"`[^`\n]+`", raw):
            findings.append(
                Finding(path, line_no, "ERROR", "social-md-code", "бэктики (`код`) остаются символами в plain-text посте", "`")
            )
    return findings


def check_max_chars(path: str, lines: list[str], body_start: int, max_chars: int) -> list[Finding]:
    """Проверяет длину частей текста (разделенных `---`), полезно для Threads (500) или Telegram."""
    findings: list[Finding] = []
    parts: list[tuple[int, int, str]] = []
    cur_lines: list[str] = []
    cur_start = body_start + 1

    for offset, raw in enumerate(lines[body_start:]):
        if CHUNK_SEP_RX.match(raw):
            chunk = "\n".join(cur_lines).strip()
            if chunk:
                parts.append((len(parts) + 1, cur_start, chunk))
            cur_lines = []
            cur_start = body_start + offset + 2
        else:
            cleaned_line = ANTISLOP_COMMENT_RX.sub("", raw)
            if cleaned_line != raw and not cleaned_line.strip():
                continue
            cur_lines.append(cleaned_line)
    chunk = "\n".join(cur_lines).strip()
    if chunk:
        parts.append((len(parts) + 1, cur_start, chunk))

    for part_idx, part_line, text in parts:
        if len(text) > max_chars:
            findings.append(
                Finding(
                    path=path,
                    line=part_line,
                    level="ERROR",
                    rule_id="social-max-chars",
                    message=f"часть {part_idx} длиннее {max_chars} знаков ({len(text)})",
                    match=f"{len(text)}/{max_chars}",
                )
            )
    return findings


def build_para_map(lines: list[str], *, is_code_or_data: bool, body_start: int = 0) -> dict[int, int]:
    """Сопоставляет номеру строки (1-based) индекс логического абзаца для оценки плотности замечаний."""
    if is_code_or_data:
        return {}
    para_map: dict[int, int] = {}
    para_id = 0
    in_para = False
    for idx, raw in enumerate(lines, 1):
        if idx <= body_start:
            para_id += 1
            para_map[idx] = para_id
            in_para = False
            continue
        stripped = raw.strip()
        is_break = (
            not stripped
            or stripped.startswith(("#", "---", ":::", "|", "<", ">", "$$"))
            or bool(LIST_ITEM_RX.match(raw))
        )
        if not stripped:
            in_para = False
            continue
        if is_break:
            para_id += 1
            para_map[idx] = para_id
            in_para = False
        else:
            if not in_para:
                para_id += 1
                in_para = True
            para_map[idx] = para_id
    return para_map


def check_artifacts(
    path: str,
    prose_entries: list[tuple[int, str]],
    *,
    is_code_or_data: bool,
    ext: str,
    ignored_phrases: list[str] | None = None,
    ignore_map: dict[int, set[str] | None] | None = None,
) -> list[Finding]:
    """Ловит невидимые символы чат-ботов, утекшие ссылки с UTM-метками и HTML-сущности."""
    findings: list[Finding] = []
    imap = ignore_map or {}
    check_entities = not is_code_or_data and ext in {".md", ".markdown", ".txt"}

    for line_no, raw in prose_entries:
        no_code = ANTISLOP_COMMENT_RX.sub(" ", raw)
        no_code = INLINE_CODE_RX.sub(" ", no_code)
        masked_raw = mask_ignored_phrases(no_code, ignored_phrases or [])

        m_hid = HIDDEN_ARTIFACT_RX.search(masked_raw)
        if not is_line_suppressed(imap, line_no, "artifact-hidden-char") and m_hid:
            ch = m_hid.group(0)
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    level="ERROR",
                    rule_id="artifact-hidden-char",
                    message=f"скрытый служебный или управляющий символ (U+{ord(ch):04X})",
                    match=f"U+{ord(ch):04X}",
                    why="Невидимый Unicode-маркер (zero-width, bidi, мягкий перенос или метка чат-бота) остается после копипаста.",
                    replace_with="Удалите скрытые символы из строки (перенаберите пробел/текст).",
                )
            )
        if not is_line_suppressed(imap, line_no, "artifact-narrow-space") and NARROW_WORD_SPACE_RX.search(masked_raw):
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    level="WARN",
                    rule_id="artifact-narrow-space",
                    message="узкий неразрывный пробел между словами (след генерации)",
                    match="U+202F",
                    why="Некоторые модели ставят узкий неразрывный пробел U+202F вместо обычного между словами.",
                    replace_with="Замените на обычный пробел (U+202F оставьте только в разрядах чисел).",
                )
            )
        m_url = LEAKED_URL_RX.search(masked_raw)
        if not is_line_suppressed(imap, line_no, "artifact-leaked-url") and m_url:
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    level="ERROR",
                    rule_id="artifact-leaked-url",
                    message=f"служебная ссылка или UTM-метка чат-бота: «{m_url.group(0)}»",
                    match=m_url.group(0),
                    why="В тексте осталась ссылка песочницы sandbox:/, редирект поиска или метка перехода из чат-интерфейса.",
                    replace_with="Замените на реальную опубликованную ссылку и уберите служебный utm_source.",
                )
            )
        if not is_line_suppressed(imap, line_no, "artifact-mixed-script"):
            mixed_src = mask_ignored_phrases(strip_non_prose_spans(raw), ignored_phrases or [])
            if is_code_or_data:
                mixed_src = JS_ESCAPE_RX.sub(" ", mixed_src)
            for m_tok in MIXED_TOKEN_RX.finditer(mixed_src):
                tok = m_tok.group(0)
                if LATIN_LETTER_RX.search(tok) and CYRILLIC_RX.search(tok):
                    findings.append(
                        Finding(
                            path=path,
                            line=line_no,
                            level="ERROR",
                            rule_id="artifact-mixed-script",
                            message=f"в одном слове смешаны латиница и кириллица: «{tok}»",
                            match=tok,
                            why="Подмененная буква из другого алфавита ломает чтение и поиск (артефакт OCR или генерации).",
                            replace_with="Замените подмененную букву символом нужного алфавита.",
                        )
                    )
                    break
        if check_entities and not is_line_suppressed(imap, line_no, "artifact-html-entity"):
            plain = HTML_COMMENT_RX.sub(" ", masked_raw)
            plain = re.sub(r"\]\([^)]*\)", "]", plain)
            plain = BARE_URL_RX.sub(" ", plain)
            m_ent = HTML_ENTITY_RX.search(plain)
            if m_ent:
                findings.append(
                    Finding(
                        path=path,
                        line=line_no,
                        level="WARN",
                        rule_id="artifact-html-entity",
                        message=f"неотрендеренная HTML-сущность в тексте: «{m_ent.group(0)}»",
                        match=m_ent.group(0),
                        why="Буквальные сущности &mdash; / &laquo; часто остаются при переносе из веб-редактора.",
                        replace_with="Замените на обычный символ («—», ««», «»», пробел).",
                    )
                )
    return findings


def check_caps_band(
    path: str,
    prose_entries: list[tuple[int, str]],
    *,
    is_code_or_data: bool,
    ignored_phrases: list[str] | None = None,
    ignore_map: dict[int, set[str] | None] | None = None,
) -> list[Finding]:
    """Ловит сплошной верхний регистр (3+ кириллических слова подряд), оставляя акценты из 1–2 слов."""
    findings: list[Finding] = []
    imap = ignore_map or {}
    for line_no, raw in prose_entries:
        if not is_code_or_data and raw.lstrip().startswith(("#", "|")):
            continue
        if is_line_suppressed(imap, line_no, "typo-caps-band"):
            continue
        clean = mask_ignored_phrases(strip_non_prose_spans(raw), ignored_phrases or [])
        for m in CAPS_RUN_RX.finditer(clean):
            tokens = CAPS_WORD_RX.findall(m.group(1))
            if len(tokens) >= 3 and sum(1 for t in tokens if len(t) >= 4) >= 2:
                findings.append(
                    Finding(
                        path=path,
                        line=line_no,
                        level="WARN",
                        rule_id="typo-caps-band",
                        message=f"полоса верхнего регистра (3+ слова подряд): «{m.group(1)[:55]}»",
                        match=m.group(1),
                        why="Короткий акцент из 1–2 слов («СРОЧНО») помогает сканировать текст, но сплошной капс выглядит как крик.",
                        replace_with="Переведите строку в обычный регистр, оставив заглавными максимум 1–2 ключевых слова.",
                    )
                )
    return findings


def check_nost_cluster(
    path: str,
    prose_entries: list[tuple[int, str]],
    *,
    profile: str,
    para_map: dict[int, int],
    ignored_phrases: list[str] | None = None,
    ignore_map: dict[int, set[str] | None] | None = None,
) -> list[Finding]:
    """Ловит скопление 3+ разных отвлеченных существительных на «-ость» в одном абзаце."""
    if profile == "docs":
        return []
    imap = ignore_map or {}
    per_para: dict[int, list[tuple[int, str]]] = {}
    seen_words: dict[int, set[str]] = {}

    for line_no, raw in prose_entries:
        if is_line_suppressed(imap, line_no, "slop-nost-cluster"):
            continue
        pid = para_map.get(line_no, line_no)
        clean = mask_ignored_phrases(strip_non_prose_spans(raw), ignored_phrases or [])
        for m in NOST_WORD_RX.finditer(clean):
            word = m.group(0)
            low = word.lower()
            bucket = seen_words.setdefault(pid, set())
            if low not in bucket:
                bucket.add(low)
                per_para.setdefault(pid, []).append((line_no, word))

    findings: list[Finding] = []
    for pid, items in per_para.items():
        if len(items) >= 3:
            words_preview = ", ".join(w for _, w in items[:5])
            first_line = items[2][0]
            findings.append(
                Finding(
                    path=path,
                    line=first_line,
                    level="WARN",
                    rule_id="slop-nost-cluster",
                    message=f"скопление отвлеченных слов на «-ость» в абзаце: {words_preview}",
                    match=words_preview,
                    why="Три и более абстрактных свойства подряд («прозрачность, предсказуемость, эффективность») заменяют действия людей.",
                    replace_with="Назовите глаголом, кто что делает и что именно меняется.",
                )
            )
    return findings


def check_bold_list(
    path: str,
    body_entries: list[tuple[int, str]],
    *,
    profile: str,
    ignored_phrases: list[str] | None = None,
    ignore_map: dict[int, set[str] | None] | None = None,
) -> list[Finding]:
    """Ловит однотипные списки вида «- **Ярлык:** пояснение» в лендингах, соцсетях и строгом режиме."""
    if profile not in {"landing", "social", "strict"}:
        return []
    imap = ignore_map or {}
    findings: list[Finding] = []
    run: list[tuple[int, str]] = []

    def flush_run() -> None:
        nonlocal run
        if len(run) >= 3:
            first_ln, first_raw = run[0]
            findings.append(
                Finding(
                    path=path,
                    line=first_ln,
                    level="WARN",
                    rule_id="slop-bold-list",
                    message=f"однотипный список из {len(run)} пунктов с жирными ярлыками",
                    match=first_raw.strip()[:55],
                    why="Серия пунктов вида «- **Ярлык:** пояснение» часто выдает сгенерированный листикл.",
                    replace_with="Оставьте список только для реальных шагов или вариантов, а связное описание верните в прозу.",
                )
            )
        run = []

    for line_no, raw in body_entries:
        stripped = raw.strip()
        if LIST_ITEM_RX.match(raw):
            clean = mask_ignored_phrases(strip_non_prose_spans(raw), ignored_phrases or [])
            if not is_line_suppressed(imap, line_no, "slop-bold-list") and BOLD_LIST_ITEM_RX.match(clean):
                run.append((line_no, raw))
            else:
                flush_run()
        elif raw.startswith((" ", "\t")) and run and not stripped.startswith(("#", "---", ">")):
            continue
        else:
            flush_run()
    flush_run()
    return findings


def _collect_prose_paragraphs(
    body_entries: list[tuple[int, str]],
    *,
    stop_at_comment_sep: bool = False,
    skip_quotes_and_lists: bool = False,
) -> list[tuple[list[int], list[str]]]:
    paragraphs: list[tuple[list[int], list[str]]] = []
    cur_lines: list[int] = []
    cur_text: list[str] = []
    prev_ln = -10

    def flush() -> None:
        nonlocal cur_lines, cur_text
        if cur_text:
            paragraphs.append((cur_lines, cur_text))
            cur_lines = []
            cur_text = []

    for line_no, raw in body_entries:
        if stop_at_comment_sep and COMMENT_SEP_RX.match(raw):
            break
        s = raw.strip()
        is_break = (
            not s
            or s.startswith(("#", "|", ":::", "{%", "---"))
            or (skip_quotes_and_lists and (s.startswith(">") or bool(LIST_ITEM_RX.match(raw))))
        )
        if is_break:
            flush()
            prev_ln = line_no
            continue
        if cur_lines and line_no != prev_ln + 1:
            flush()
        cur_lines.append(line_no)
        cur_text.append(s)
        prev_ln = line_no
    flush()
    return paragraphs


def check_final_question_chain(
    path: str,
    body_entries: list[tuple[int, str]],
    *,
    profile: str,
    ignored_phrases: list[str] | None = None,
    ignore_map: dict[int, set[str] | None] | None = None,
) -> list[Finding]:
    """Ловит цепочку из 2+ вопросов подряд в финальном абзаце текста."""
    if profile == "docs":
        return []
    paragraphs = _collect_prose_paragraphs(
        body_entries,
        stop_at_comment_sep=True,
        skip_quotes_and_lists=True,
    )
    if not paragraphs:
        return []
    line_nos, raw_lines = paragraphs[-1]
    imap = ignore_map or {}
    if any(is_line_suppressed(imap, ln, "slop-final-question-chain") for ln in line_nos):
        return []
    cleaned_lines = [
        QUOTED_SPAN_RX.sub(" ", mask_ignored_phrases(strip_non_prose_spans(line), ignored_phrases or []))
        for line in raw_lines
    ]
    body = " ".join(cleaned_lines).strip()
    if re.match(r"^(?:faq|интервью|опрос|вопросы\s+и\s+ответы)\b", body, re.I):
        return []
    q_count = body.count("?")
    if q_count < 2:
        return []
    return [
        Finding(
            path=path,
            line=line_nos[0],
            level="WARN",
            rule_id="slop-final-question-chain",
            message=f"финальный абзац содержит {q_count} вопросов подряд",
            match=body[:55],
            why="Цепочка дежурных вопросов в конце («А вы? Что думаете?») выглядит как искусственный призыв к активности.",
            replace_with="Оставьте один конкретный вопрос к опыту читателя или закончите утверждением.",
        )
    ]


def _has_fragment_predicate(words: list[str]) -> bool:
    return any(
        w in FRAG_PREDICATIVES or w in FRAG_SPECIAL_VERBS or FRAG_VERB_ENDING_RX.search(w)
        for w in words
    )


def _split_paragraph_for_fragments(para_text: str) -> list[str]:
    guard = "\x00"
    work = FRAG_ABBREV_RX.sub(lambda m: m.group(0)[:-1] + guard, para_text)
    work = FRAG_INITIAL_RX.sub(r"\1" + guard, work)
    return [part.replace(guard, ".").strip() for part in FRAG_SENT_SPLIT_RX.split(work) if part.strip()]


def check_nominal_fragments(
    path: str,
    body_entries: list[tuple[int, str]],
    *,
    profile: str,
    ignored_phrases: list[str] | None = None,
    ignore_map: dict[int, set[str] | None] | None = None,
) -> list[Finding]:
    """Ловит цепочки коротких безглагольных обломков через точку («Аккуратный промпт. Трата времени.»)."""
    if profile == "docs":
        return []
    imap = ignore_map or {}
    findings: list[Finding] = []
    paragraphs = _collect_prose_paragraphs(body_entries, skip_quotes_and_lists=True)

    for line_nos, raw_lines in paragraphs:
        if any(is_line_suppressed(imap, ln, "slop-nominal-fragments") for ln in line_nos):
            continue
        cleaned_lines = [
            re.sub(r"[*_`]+", "", QUOTED_SPAN_RX.sub(" ", mask_ignored_phrases(strip_non_prose_spans(line), ignored_phrases or []))).strip()
            for line in raw_lines
        ]
        para_text = " ".join(x for x in cleaned_lines if x).strip()
        if not para_text:
            continue
        run: list[tuple[str, list[str]]] = []

        def flush_frag_run() -> None:
            nonlocal run
            if len(run) >= 3 or (
                len(run) == 2 and any(w in FRAG_ABSTRACT_TERMS for _, ws in run for w in ws)
            ):
                preview = " ".join(s for s, _ in run)[:65]
                findings.append(
                    Finding(
                        path=path,
                        line=line_nos[0],
                        level="WARN",
                        rule_id="slop-nominal-fragments",
                        message=f"цепочка именных фраз без глагола: «{preview}»",
                        match=preview,
                        why="Короткие обломки через точку без сказуемого рвут смысловую связь ради искусственного темпа.",
                        replace_with="Верните сказуемое или свяжите части в одно предложение (причину, определение, контраст).",
                    )
                )
            run = []

        for sent in _split_paragraph_for_fragments(para_text):
            words = [w.casefold() for w in FRAG_WORD_RX.findall(sent)]
            cyr_count = len(CYRILLIC_RX.findall(sent))
            is_cand = (
                cyr_count >= 2
                and 1 <= len(words) <= 6
                and not any(mark in sent for mark in ("?", "!", ":", ";"))
                and not _has_fragment_predicate(words)
            )
            if is_cand:
                run.append((sent, words))
            else:
                flush_frag_run()
        flush_frag_run()

    return findings


def check_text(
    text: str,
    *,
    path: str = "<stdin>",
    rules: list[Rule],
    profile: str = "article",
    yo_mode: str | None = None,
    semicolon_mode: str | None = None,
    lists_mode: str | None = None,
    check_md_stars: bool | None = None,
    check_plain_md: bool | None = None,
    max_chars: int | None = None,
    ignore_rules: set[str] | None = None,
    ignore_words: list[str] | None = None,
    ignore_quotes: bool | None = None,
    severity_overrides: dict[str, str] | None = None,
    cluster_threshold: int | None = None,
) -> list[Finding]:
    """Выполняет проверку строки текста с учетом формата файла, профиля, цитат и точечных исключений."""
    if profile not in PROFILES:
        raise ConfigError(f"Неизвестный профиль {profile!r}: выберите {', '.join(PROFILES.keys())}.")
    cfg = PROFILES[profile]
    eff_yo = yo_mode or str(cfg["yo"])
    eff_semi = semicolon_mode or str(cfg["semicolon"])
    eff_lists = lists_mode or str(cfg["lists"])
    eff_stars = bool(cfg["stars"]) if check_md_stars is None else check_md_stars
    eff_plain = bool(cfg["plain_text"]) if check_plain_md is None else check_plain_md
    eff_ignore_quotes = bool(ignore_quotes) if ignore_quotes is not None else False
    ignored_ids = set(ignore_rules or set())
    overrides = dict(severity_overrides or {})
    for rid, lvl in list(overrides.items()):
        if lvl == "OFF":
            ignored_ids.add(rid)

    text = text.lstrip("\ufeff")
    ext = Path(path).suffix.lower() if path != "<stdin>" else ".md"
    is_code_or_data = ext in CODE_EXTS or ext in {".json", ".yaml", ".yml"}
    lines = text.splitlines()
    ignore_map = build_ignore_map(lines, is_markdown=not is_code_or_data)
    ignored_phrases = [w.lower() for w in (ignore_words or []) if w.strip()]

    if ext in CODE_EXTS:
        body_start = 0
        skip_slop = False
        prose_entries = extract_code_strings(lines)
    elif ext == ".json":
        body_start = 0
        skip_slop = False
        prose_entries = extract_json_strings(text)
    elif ext in {".yaml", ".yml"}:
        body_start = 0
        skip_slop = False
        prose_entries = extract_yaml_strings(lines)
    else:
        front, body_start, fm_text_lines, fm_lists = parse_frontmatter_with_lists(lines)
        skip_slop = front.get("skip_slop_check", "").lower() in ("yes", "true", "1")
        if fm_lists.get("ignore_rules"):
            ignored_ids.update(fm_lists["ignore_rules"])
        if fm_lists.get("ignore_words"):
            ignored_phrases.extend(w.lower() for w in fm_lists["ignore_words"] if w.strip())
        prose_entries = list(
            iter_prose_lines(
                lines,
                body_start,
                fm_text_lines,
                is_mdx=(ext == ".mdx"),
                ignore_quotes=eff_ignore_quotes,
            )
        )

    findings: list[Finding] = []
    if not is_code_or_data:
        if max_chars is not None:
            findings.extend(check_max_chars(path, lines, body_start, max_chars))
        if eff_plain:
            findings.extend(check_plain_text_markdown(path, lines, body_start))
        if eff_stars:
            findings.extend(
                check_stars(path, lines, body_start, is_mdx=(ext == ".mdx"), ignore_quotes=eff_ignore_quotes)
            )
        if eff_lists != "ignore":
            findings.extend(
                check_lists(path, lines, body_start, mode=eff_lists, ignore_quotes=eff_ignore_quotes)
            )

    findings.extend(
        check_yo(path, prose_entries, eff_yo, ignored_phrases=ignored_phrases, ignore_map=ignore_map)
    )
    findings.extend(
        check_semicolon(path, prose_entries, eff_semi, ignored_phrases=ignored_phrases)
    )
    findings.extend(
        check_artifacts(
            path,
            prose_entries,
            is_code_or_data=is_code_or_data,
            ext=ext,
            ignored_phrases=ignored_phrases,
            ignore_map=ignore_map,
        )
    )

    para_map = build_para_map(lines, is_code_or_data=is_code_or_data, body_start=body_start)

    if not skip_slop:
        if not is_code_or_data:
            body_entries = [(ln, raw) for ln, raw in prose_entries if ln > body_start]
            findings.extend(
                check_bold_list(
                    path,
                    body_entries,
                    profile=profile,
                    ignored_phrases=ignored_phrases,
                    ignore_map=ignore_map,
                )
            )
            findings.extend(
                check_final_question_chain(
                    path,
                    body_entries,
                    profile=profile,
                    ignored_phrases=ignored_phrases,
                    ignore_map=ignore_map,
                )
            )
            findings.extend(
                check_nominal_fragments(
                    path,
                    body_entries,
                    profile=profile,
                    ignored_phrases=ignored_phrases,
                    ignore_map=ignore_map,
                )
            )
        findings.extend(
            check_caps_band(
                path,
                prose_entries,
                is_code_or_data=is_code_or_data,
                ignored_phrases=ignored_phrases,
                ignore_map=ignore_map,
            )
        )
        findings.extend(
            check_nost_cluster(
                path,
                prose_entries,
                profile=profile,
                para_map=para_map,
                ignored_phrases=ignored_phrases,
                ignore_map=ignore_map,
            )
        )
        active_rules = [r for r in rules if profile in r.profiles and r.id not in ignored_ids]
        for line_no, raw in prose_entries:
            if profile == "social" and CHUNK_SEP_RX.match(raw):
                continue
            clean = strip_non_prose_spans(raw)
            ignored_spans = get_ignored_spans(clean, ignored_phrases)
            for rule in active_rules:
                if is_line_suppressed(ignore_map, line_no, rule.id):
                    continue
                for m in rule.regex.finditer(clean):
                    m_start, m_end = m.start(), m.end()
                    if any(w_s < m_end and m_start < w_e for w_s, w_e in ignored_spans):
                        continue
                    findings.append(
                        Finding(
                            path=path,
                            line=line_no,
                            level=rule.severity,
                            rule_id=rule.id,
                            message=f"{rule.label}: «{m.group(0)}»",
                            match=m.group(0),
                            why=rule.why,
                            replace_with=rule.replace_with,
                        )
                    )

    filtered: list[Finding] = []
    for f in findings:
        if f.rule_id in ignored_ids:
            continue
        if f.rule_id == "social-max-chars":
            allowed = ignore_map.get(f.line)
            if isinstance(allowed, set) and f.rule_id in allowed:
                continue
        elif is_line_suppressed(ignore_map, f.line, f.rule_id):
            continue
        if f.rule_id in overrides and overrides[f.rule_id] in ("ERROR", "WARN"):
            f = replace(f, level=overrides[f.rule_id])
        filtered.append(f)

    if cluster_threshold is not None and cluster_threshold >= 2:
        para_rule_ids: dict[int, set[str]] = {}
        for f in filtered:
            if f.level == "WARN":
                pid = para_map.get(f.line, f.line)
                para_rule_ids.setdefault(pid, set()).add(f.rule_id)
        dense_paras = {pid: len(rids) for pid, rids in para_rule_ids.items() if len(rids) >= cluster_threshold}
        if dense_paras:
            escalated: list[Finding] = []
            for f in filtered:
                pid = para_map.get(f.line, f.line)
                if f.level == "WARN" and pid in dense_paras:
                    note = f" (плотный абзац: {dense_paras[pid]} разных замечания)"
                    why = f"{f.why}{note}" if f.why else note.strip()
                    f = replace(f, level="ERROR", why=why)
                escalated.append(f)
            filtered = escalated

    filtered.sort(key=lambda f: (f.line, 0 if f.level == "ERROR" else 1, f.rule_id))
    return filtered


def collect_targets(raw_paths: list[str]) -> list[Path]:
    targets: list[Path] = []
    for raw in raw_paths:
        p = Path(raw)
        if p.is_dir():
            for item in sorted(p.rglob("*")):
                if not item.is_file():
                    continue
                rel_parts = item.relative_to(p).parts
                if any(part in SKIP_DIRS for part in rel_parts):
                    continue
                if item.suffix.lower() in SUPPORTED_EXTS:
                    targets.append(item)
        else:
            targets.append(p)
    return targets


def collect_git_staged_targets() -> list[Path]:
    top_res = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    if top_res.returncode != 0 or not top_res.stdout.strip():
        raise ConfigError("Команда --git-staged должна запускаться внутри Git-репозитория.")
    repo_root = Path(top_res.stdout.strip())
    res = subprocess.run(
        ["git", "-C", str(repo_root), "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
        capture_output=True,
    )
    if res.returncode != 0:
        raise ConfigError("Команда --git-staged должна запускаться внутри Git-репозитория.")
    raw_items = [x for x in res.stdout.decode("utf-8", errors="replace").split("\0") if x]
    cwd = Path.cwd()
    targets: list[Path] = []
    for item in raw_items:
        rel_parts = PurePosixPath(item).parts
        if any(part in SKIP_DIRS for part in rel_parts):
            continue
        p = repo_root / item
        if not p.is_file() or p.suffix.lower() not in SUPPORTED_EXTS:
            continue
        try:
            disp = Path(os.path.relpath(p, cwd))
        except ValueError:
            disp = p
        targets.append(disp)
    return targets


def _require_str_list(cfg_data: dict[str, object], key: str) -> list[str]:
    val = cfg_data.get(key)
    if val is None:
        return []
    if not isinstance(val, list):
        raise ConfigError(f"Поле {key} в .antislop.json должно быть массивом.")
    return [str(x) for x in val]


def parse_config_settings(
    cfg_data: dict[str, object],
    *,
    cli_profile: str | None = None,
    cli_packs: set[str] | None = None,
    cli_yo: str | None = None,
    cli_semi: str | None = None,
    cli_lists: str | None = None,
    cli_stars: bool | None = None,
    cli_plain: bool | None = None,
    cli_max_chars: int | None = None,
    cli_ignore_rules: set[str] | None = None,
    cli_ignore_words: list[str] | None = None,
    cli_ignore_quotes: bool | None = None,
    cli_error_rules: set[str] | None = None,
    cli_warn_rules: set[str] | None = None,
    cli_cluster_threshold: int | None = None,
) -> dict[str, object]:
    """Собирает и валидирует итоговые настройки из .antislop.json и CLI-флагов."""
    profile = cli_profile or str(cfg_data.get("profile", "article"))
    if profile not in PROFILES:
        raise ConfigError(f"Неизвестный профиль {profile!r} в конфиге: выберите {', '.join(PROFILES.keys())}.")

    yo_mode = cli_yo or (str(cfg_data["yo"]) if "yo" in cfg_data else None)
    if yo_mode is not None and yo_mode not in ("ignore", "mixed", "forbid"):
        raise ConfigError(f"Некорректное значение yo={yo_mode!r}: выберите ignore, mixed или forbid.")

    semi_mode = cli_semi or (str(cfg_data["semicolon"]) if "semicolon" in cfg_data else None)
    if semi_mode is not None and semi_mode not in ("ignore", "warn", "error"):
        raise ConfigError(f"Некорректное значение semicolon={semi_mode!r}: выберите ignore, warn или error.")

    lists_mode = cli_lists or (str(cfg_data["lists"]) if "lists" in cfg_data else None)
    if lists_mode is not None and lists_mode not in ("ignore", "sentences", "strict"):
        raise ConfigError(f"Некорректное значение lists={lists_mode!r}: выберите ignore, sentences или strict.")

    stars_mode = cli_stars if cli_stars is not None else (bool(cfg_data["stars"]) if "stars" in cfg_data else None)
    plain_mode = cli_plain if cli_plain is not None else (bool(cfg_data["plain_text"]) if "plain_text" in cfg_data else None)
    if cli_max_chars is not None:
        max_chars = cli_max_chars
    elif "max_chars" in cfg_data and cfg_data["max_chars"] is not None:
        raw_mc = cfg_data["max_chars"]
        if isinstance(raw_mc, bool) or not isinstance(raw_mc, int) or raw_mc < 0:
            raise ConfigError(f"Некорректное значение max_chars={raw_mc!r}: ожидается целое число >= 0.")
        max_chars = raw_mc
    else:
        max_chars = None
    ignore_quotes = cli_ignore_quotes if cli_ignore_quotes is not None else (bool(cfg_data["ignore_quotes"]) if "ignore_quotes" in cfg_data else None)

    cfg_packs = cfg_data.get("packs")
    eff_packs: set[str] | None = None
    if cli_packs is not None:
        eff_packs = set(cli_packs)
    elif cfg_packs is not None:
        if not isinstance(cfg_packs, list):
            raise ConfigError("Поле packs в .antislop.json должно быть массивом.")
        eff_packs = {str(p).strip() for p in cfg_packs if str(p).strip()}

    ignore_rules: set[str] = set(_require_str_list(cfg_data, "ignore_rules"))
    if cli_ignore_rules:
        ignore_rules.update(cli_ignore_rules)

    ignore_words: list[str] = _require_str_list(cfg_data, "ignore_words") + list(cli_ignore_words or [])
    ignore_paths: list[str] = _require_str_list(cfg_data, "ignore_paths")

    overrides: dict[str, str] = {}
    raw_sev_map = cfg_data.get("rules_severity", {})
    if raw_sev_map:
        if not isinstance(raw_sev_map, dict):
            raise ConfigError("Поле rules_severity в .antislop.json должно быть объектом.")
        for rid, lvl in raw_sev_map.items():
            overrides[str(rid)] = normalize_severity(lvl, f"rules_severity[{rid}]", allow_off=True)
    for rid in _require_str_list(cfg_data, "error_rules"):
        overrides[rid] = "ERROR"
    for rid in _require_str_list(cfg_data, "warn_rules"):
        overrides[rid] = "WARN"
    for rid in (cli_error_rules or set()):
        overrides[rid] = "ERROR"
    for rid in (cli_warn_rules or set()):
        overrides[rid] = "WARN"

    raw_cluster = cli_cluster_threshold if cli_cluster_threshold is not None else cfg_data.get("cluster_threshold")
    cluster_threshold: int | None = None
    if raw_cluster is not None:
        if isinstance(raw_cluster, bool) or not isinstance(raw_cluster, int) or raw_cluster < 2:
            raise ConfigError(f"Некорректное значение cluster_threshold={raw_cluster!r}: ожидается целое число >= 2.")
        cluster_threshold = raw_cluster

    return {
        "profile": profile,
        "packs": eff_packs,
        "yo_mode": yo_mode,
        "semi_mode": semi_mode,
        "lists_mode": lists_mode,
        "stars_mode": stars_mode,
        "plain_mode": plain_mode,
        "max_chars": max_chars,
        "ignore_quotes": ignore_quotes,
        "ignore_rules": ignore_rules,
        "ignore_words": ignore_words,
        "ignore_paths": ignore_paths,
        "severity_overrides": overrides,
        "cluster_threshold": cluster_threshold,
    }


def _collect_csv_arg(items: list[str]) -> set[str]:
    out: set[str] = set()
    for raw in items:
        out.update(x.strip() for x in raw.split(",") if x.strip())
    return out


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Проверка русских текстов на нейрослоп, кальки с английского, канцелярит и типографику."
    )
    ap.add_argument("paths", nargs="*", help="файлы, директории или '-' для чтения из stdin")
    ap.add_argument("--config", type=Path, help="путь к .antislop.json")
    ap.add_argument("--profile", choices=tuple(PROFILES.keys()), help="профиль проверки (по умолчанию: article)")
    ap.add_argument("--rules-dir", type=Path, default=DEFAULT_RULES_DIR, help="путь к папке с *.json правилами")
    ap.add_argument("--categories", help="фильтр категорий через запятую (например: neuroslop,calques,custom)")
    ap.add_argument("--packs", action="append", default=[], help="подключить дополнительные наборы правил (например: ai-tech или all)")
    ap.add_argument("--ignore-rule", action="append", default=[], help="исключить правило по id (можно несколько раз или через запятую)")
    ap.add_argument("--ignore-word", action="append", default=[], help="исключить фразу или термин из проверки")
    ap.add_argument("--error-rule", action="append", default=[], help="сделать правило блокирующим (ERROR)")
    ap.add_argument("--warn-rule", action="append", default=[], help="понизить правило до предупреждения (WARN)")
    ap.add_argument("--ignore-quotes", dest="ignore_quotes", action="store_true", default=None, help="пропускать цитаты Markdown (> ...) и <blockquote>")
    ap.add_argument("--no-ignore-quotes", dest="ignore_quotes", action="store_false", help="проверять цитаты наравне с обычным текстом")
    ap.add_argument("--yo", choices=("ignore", "mixed", "forbid"), help="политика по букве «ё»")
    ap.add_argument("--semicolon", choices=("ignore", "warn", "error"), help="политика по точке с запятой «;»")
    ap.add_argument("--lists", choices=("ignore", "sentences", "strict"), help="проверка списков (заглавная и точка)")
    ap.add_argument("--stars", dest="stars", action="store_true", default=None, help="проверять парность * и **")
    ap.add_argument("--no-stars", dest="stars", action="store_false", help="отключить проверку * и **")
    ap.add_argument("--plain-text", dest="plain_text", action="store_true", default=None, help="запрещать сырой Markdown")
    ap.add_argument("--no-plain-text", dest="plain_text", action="store_false", help="разрешать Markdown-разметку")
    ap.add_argument("--max-chars", type=int, help="лимит символов на блок между разделителями ---")
    ap.add_argument("--cluster-threshold", type=int, help="повышать WARN в абзаце до ERROR при >= N разных замечаниях")
    ap.add_argument("--cluster-strict", action="store_true", help="сокращение для --cluster-threshold 3")
    ap.add_argument("--strict", action="store_true", help="возвращать код выхода 1 не только на ERROR, но и на WARN")
    ap.add_argument("--explain", action="store_true", help="показывать причину (why) и вариант замены")
    ap.add_argument("--format", choices=("text", "json"), default="text", help="формат вывода")
    ap.add_argument("--list-rules", action="store_true", help="вывести список всех активных правил (включая custom_rules) и выйти")
    ap.add_argument("--git-staged", action="store_true", help="проверить только staged-файлы из git diff --cached (кроссплатформенно)")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.max_chars is not None and args.max_chars < 0:
        print(f"Ошибка: некорректное значение --max-chars={args.max_chars}: ожидается целое число >= 0.", file=sys.stderr)
        return 2
    cats = _collect_csv_arg([args.categories]) if args.categories else None
    cli_packs = _collect_csv_arg(args.packs) if args.packs else None
    cli_ignore_rules = _collect_csv_arg(args.ignore_rule)
    cli_error_rules = _collect_csv_arg(args.error_rule)
    cli_warn_rules = _collect_csv_arg(args.warn_rule)
    cli_cluster = args.cluster_threshold if args.cluster_threshold is not None else (3 if args.cluster_strict else None)

    config_cache: dict[Path, tuple[dict[str, object], Path | None]] = {}
    rules_cache: dict[tuple[str, ...], list[Rule]] = {}

    def get_config(start_dir: Path) -> tuple[dict[str, object], Path | None]:
        if args.config is not None:
            return find_config(start_dir, args.config)
        key = start_dir.resolve()
        if key not in config_cache:
            config_cache[key] = find_config(key, None)
        return config_cache[key]

    def get_rules(cfg_data: dict[str, object], eff_packs: set[str] | None) -> list[Rule]:
        pack_key = tuple(sorted(eff_packs or ()))
        if pack_key not in rules_cache:
            rules_cache[pack_key] = load_rules(args.rules_dir, cats, eff_packs)
        rules = list(rules_cache[pack_key])
        custom_items = cfg_data.get("custom_rules", [])
        if isinstance(custom_items, list) and custom_items:
            custom_rules = compile_rule_items(custom_items, "custom", default_pack="project")
            if cats:
                custom_rules = [r for r in custom_rules if r.category in cats]
            rules.extend(custom_rules)
        return rules

    try:
        if args.list_rules:
            list_start = Path.cwd()
            if args.paths and args.paths != ["-"]:
                p0 = Path(args.paths[0])
                list_start = p0.resolve() if p0.is_dir() else p0.resolve().parent
            cfg_data, cfg_root = get_config(list_start)
            settings = parse_config_settings(
                cfg_data,
                cli_profile=args.profile,
                cli_packs=cli_packs,
                cli_ignore_rules=cli_ignore_rules,
                cli_error_rules=cli_error_rules,
                cli_warn_rules=cli_warn_rules,
                cli_cluster_threshold=cli_cluster,
            )
            rules = get_rules(cfg_data, settings["packs"])  # type: ignore[arg-type]
            overrides: dict[str, str] = settings["severity_overrides"]  # type: ignore[assignment]
            ignored_ids: set[str] = settings["ignore_rules"]  # type: ignore[assignment]

            listed: list[Rule] = []
            for r in rules:
                if r.id in ignored_ids or overrides.get(r.id) == "OFF":
                    continue
                if r.id in overrides and overrides[r.id] in ("ERROR", "WARN"):
                    r = replace(r, severity=overrides[r.id])
                listed.append(r)

            if args.format == "json":
                payload = [
                    {
                        "id": r.id,
                        "category": r.category,
                        "pack": r.pack,
                        "severity": r.severity,
                        "profiles": list(r.profiles),
                        "label": r.label,
                        "why": r.why,
                        "replace_with": r.replace_with,
                    }
                    for r in listed
                ]
                print(json.dumps(payload, ensure_ascii=False, indent=2))
            else:
                if cfg_root:
                    print(f"Конфиг: {cfg_root / '.antislop.json'}")
                for r in listed:
                    print(f"[{r.category}] {r.id} ({r.severity}, pack={r.pack}, profiles={','.join(r.profiles)}): {r.label}")
                active_packs = settings["packs"] or set()  # type: ignore[var-annotated]
                available_opt = [
                    p["pack"] for p in discover_packs(args.rules_dir)
                    if not p["default"] and p["pack"] not in active_packs and "all" not in active_packs
                ]
                if available_opt:
                    print(f"Дополнительные наборы (--packs): {', '.join(str(x) for x in available_opt)}")
            return 0

        if not args.paths and not args.git_staged:
            build_parser().print_help()
            return 2

        all_findings: list[Finding] = []
        used_profiles: list[str] = []
        has_blocking_warn = False

        if args.paths == ["-"]:
            cfg_data, _ = get_config(Path.cwd())
            settings = parse_config_settings(
                cfg_data,
                cli_profile=args.profile,
                cli_packs=cli_packs,
                cli_yo=args.yo,
                cli_semi=args.semicolon,
                cli_lists=args.lists,
                cli_stars=args.stars,
                cli_plain=args.plain_text,
                cli_max_chars=args.max_chars,
                cli_ignore_rules=cli_ignore_rules,
                cli_ignore_words=list(args.ignore_word),
                cli_ignore_quotes=args.ignore_quotes,
                cli_error_rules=cli_error_rules,
                cli_warn_rules=cli_warn_rules,
                cli_cluster_threshold=cli_cluster,
            )
            profile = str(settings["profile"])
            used_profiles.append(profile)
            rules = get_rules(cfg_data, settings["packs"])  # type: ignore[arg-type]
            content = sys.stdin.read()
            file_findings = check_text(
                content,
                path="<stdin>",
                rules=rules,
                profile=profile,
                yo_mode=settings["yo_mode"],  # type: ignore[arg-type]
                semicolon_mode=settings["semi_mode"],  # type: ignore[arg-type]
                lists_mode=settings["lists_mode"],  # type: ignore[arg-type]
                check_md_stars=settings["stars_mode"],  # type: ignore[arg-type]
                check_plain_md=settings["plain_mode"],  # type: ignore[arg-type]
                max_chars=settings["max_chars"],  # type: ignore[arg-type]
                ignore_rules=settings["ignore_rules"],  # type: ignore[arg-type]
                ignore_words=settings["ignore_words"],  # type: ignore[arg-type]
                ignore_quotes=settings["ignore_quotes"],  # type: ignore[arg-type]
                severity_overrides=settings["severity_overrides"],  # type: ignore[arg-type]
                cluster_threshold=settings["cluster_threshold"],  # type: ignore[arg-type]
            )
            all_findings.extend(file_findings)
            if (args.strict or bool(PROFILES[profile]["strict_exit"])) and any(f.level == "WARN" for f in file_findings):
                has_blocking_warn = True
        else:
            targets = collect_git_staged_targets() if args.git_staged else collect_targets(args.paths)
            if not targets:
                if args.git_staged:
                    if args.format == "json":
                        print(json.dumps({"profile": args.profile or "staged", "errors": 0, "warnings": 0, "findings": []}, ensure_ascii=False, indent=2))
                    else:
                        print("anti-slop-ru (staged): 0 ERROR, 0 WARN")
                    return 0
                print("Файлы для проверки не найдены.", file=sys.stderr)
                return 2
            for path in targets:
                if not path.is_file():
                    print(f"Файл не найден: {path}", file=sys.stderr)
                    return 2
                cfg_data, cfg_root = get_config(path.resolve().parent)
                settings = parse_config_settings(
                    cfg_data,
                    cli_profile=args.profile,
                    cli_packs=cli_packs,
                    cli_yo=args.yo,
                    cli_semi=args.semicolon,
                    cli_lists=args.lists,
                    cli_stars=args.stars,
                    cli_plain=args.plain_text,
                    cli_max_chars=args.max_chars,
                    cli_ignore_rules=cli_ignore_rules,
                    cli_ignore_words=list(args.ignore_word),
                    cli_ignore_quotes=args.ignore_quotes,
                    cli_error_rules=cli_error_rules,
                    cli_warn_rules=cli_warn_rules,
                    cli_cluster_threshold=cli_cluster,
                )
                if is_ignored_path(path, cfg_root, settings["ignore_paths"]):  # type: ignore[arg-type]
                    continue
                profile = str(settings["profile"])
                used_profiles.append(profile)
                rules = get_rules(cfg_data, settings["packs"])  # type: ignore[arg-type]
                content = path.read_text(encoding="utf-8", errors="replace")
                file_findings = check_text(
                    content,
                    path=str(path),
                    rules=rules,
                    profile=profile,
                    yo_mode=settings["yo_mode"],  # type: ignore[arg-type]
                    semicolon_mode=settings["semi_mode"],  # type: ignore[arg-type]
                    lists_mode=settings["lists_mode"],  # type: ignore[arg-type]
                    check_md_stars=settings["stars_mode"],  # type: ignore[arg-type]
                    check_plain_md=settings["plain_mode"],  # type: ignore[arg-type]
                    max_chars=settings["max_chars"],  # type: ignore[arg-type]
                    ignore_rules=settings["ignore_rules"],  # type: ignore[arg-type]
                    ignore_words=settings["ignore_words"],  # type: ignore[arg-type]
                    ignore_quotes=settings["ignore_quotes"],  # type: ignore[arg-type]
                    severity_overrides=settings["severity_overrides"],  # type: ignore[arg-type]
                    cluster_threshold=settings["cluster_threshold"],  # type: ignore[arg-type]
                )
                all_findings.extend(file_findings)
                if (args.strict or bool(PROFILES[profile]["strict_exit"])) and any(f.level == "WARN" for f in file_findings):
                    has_blocking_warn = True
    except (ConfigError, FileNotFoundError) as exc:
        print(f"Ошибка: {exc}", file=sys.stderr)
        return 2

    errors = sum(1 for f in all_findings if f.level == "ERROR")
    warns = sum(1 for f in all_findings if f.level == "WARN")
    if args.profile:
        summary_profile = args.profile
    elif len(set(used_profiles)) == 1:
        summary_profile = used_profiles[0]
    elif used_profiles:
        summary_profile = "mixed"
    else:
        summary_profile = "article"

    if args.format == "json":
        print(
            json.dumps(
                {
                    "profile": summary_profile,
                    "errors": errors,
                    "warnings": warns,
                    "findings": [asdict(f) for f in all_findings],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        for f in all_findings:
            print(f"{f.level} {f.path}:{f.line}: [{f.rule_id}] {f.message}")
            if args.explain:
                if f.why:
                    print(f"  Почему: {f.why}")
                if f.replace_with:
                    print(f"  Замена: {f.replace_with}")
        print(f"anti-slop-ru ({summary_profile}): {errors} ERROR, {warns} WARN")

    return 1 if (errors or has_blocking_warn) else 0


if __name__ == "__main__":
    raise SystemExit(main())
