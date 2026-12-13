#!/usr/bin/env python3
"""PostToolUse-хук для Claude Code и Codex: проверяет измененные файлы линтером anti-slop.

Запускается сразу после записи файла (Write, Edit, MultiEdit, apply_patch), возвращает модели
найденные строки и блокирует дальнейшие шаги (decision: "block") до исправления, не откатывая
сам файл с диска. Перед публикацией рекомендуется дополнительно запускать CLI в CI / pre-commit.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

SKILL_SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SKILL_SCRIPTS))

import check_slop  # noqa: E402

AGENT_DIR_NAMES = {
    ".git", "node_modules", ".venv", "__pycache__",
    ".claude", ".codex", ".agents", ".cursor", ".opencode",
}
PROJECT_SKIP_DIRS = {".next", "dist", "build", "rules", "tests"}
APPLY_PATCH_RX = re.compile(
    r"^\*\*\*\s+(?:Update|Add)\s+File:\s+(.+?)\s*$|^\*\*\*\s+Move\s+to:\s+(.+?)\s*$",
    re.M,
)


def _find_project_anchor(target: Path, cfg_root: Path | None, base_cwd: Path | None) -> Path | None:
    if cfg_root is not None:
        return cfg_root.resolve()
    resolved = target.resolve()
    for parent in resolved.parents:
        if (parent / ".git").exists():
            return parent
    if base_cwd is not None:
        resolved_cwd = base_cwd.resolve()
        if resolved.is_relative_to(resolved_cwd):
            return resolved_cwd
    cwd_resolved = Path.cwd().resolve()
    if resolved.is_relative_to(cwd_resolved):
        return cwd_resolved
    return None


def _should_skip_target(target: Path, cfg_root: Path | None, base_cwd: Path | None) -> bool:
    resolved = target.resolve()
    dir_parts = resolved.parts[:-1]
    if any(part in AGENT_DIR_NAMES for part in dir_parts):
        return True
    anchor = _find_project_anchor(target, cfg_root, base_cwd)
    if anchor is not None and resolved.is_relative_to(anchor):
        rel_dir_parts = resolved.relative_to(anchor).parts[:-1]
        return any(part in (AGENT_DIR_NAMES | PROJECT_SKIP_DIRS) for part in rel_dir_parts)
    return resolved.parent.name in PROJECT_SKIP_DIRS


def _resolve_candidate(raw: str, base_cwd: Path | None) -> Path:
    p = Path(raw.strip())
    if not p.is_absolute() and base_cwd is not None:
        return base_cwd / p
    return p


def _extract_base_cwd(payload: dict[str, object]) -> Path | None:
    tool_input = payload.get("tool_input")
    raw_cwd = (tool_input.get("cwd") if isinstance(tool_input, dict) else None) or payload.get("cwd")
    return Path(raw_cwd) if isinstance(raw_cwd, str) and raw_cwd.strip() else None


def extract_targets(payload: dict[str, object]) -> list[Path]:
    """Извлекает пути измененных файлов из payload Claude Code или Codex (включая apply_patch)."""
    tool_input = payload.get("tool_input")
    base_cwd = _extract_base_cwd(payload)

    candidates: list[Path] = []

    if isinstance(tool_input, dict):
        for key in ("file_path", "path", "target_file"):
            val = tool_input.get(key)
            if isinstance(val, str) and val.strip():
                candidates.append(_resolve_candidate(val, base_cwd))
        for list_key in ("files", "paths"):
            vals = tool_input.get(list_key)
            if isinstance(vals, list):
                for item in vals:
                    if isinstance(item, str) and item.strip():
                        candidates.append(_resolve_candidate(item, base_cwd))
        for text_key in ("command", "patch", "input", "raw_input"):
            val = tool_input.get(text_key)
            if isinstance(val, str) and "***" in val:
                for m in APPLY_PATCH_RX.finditer(val):
                    raw_path = m.group(1) or m.group(2)
                    if raw_path:
                        candidates.append(_resolve_candidate(raw_path, base_cwd))

    for key in ("file_path", "path", "target_file"):
        val = payload.get(key)
        if isinstance(val, str) and val.strip():
            candidates.append(_resolve_candidate(val, base_cwd))
    for list_key in ("files", "paths"):
        vals = payload.get(list_key)
        if isinstance(vals, list):
            for item in vals:
                if isinstance(item, str) and item.strip():
                    candidates.append(_resolve_candidate(item, base_cwd))
    for text_key in ("command", "patch", "input"):
        val = payload.get(text_key)
        if isinstance(val, str) and "***" in val:
            for m in APPLY_PATCH_RX.finditer(val):
                raw_path = m.group(1) or m.group(2)
                if raw_path:
                    candidates.append(_resolve_candidate(raw_path, base_cwd))

    unique: list[Path] = []
    seen: set[str] = set()
    for p in candidates:
        key = str(p.resolve()) if p.exists() else str(p)
        if key not in seen:
            seen.add(key)
            unique.append(p)
    return unique


def extract_target(payload: dict[str, object]) -> Path | None:
    """Обратная совместимость: возвращает первый извлеченный путь."""
    targets = extract_targets(payload)
    return targets[0] if targets else None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", choices=tuple(check_slop.PROFILES.keys()))
    ap.add_argument("--strict", action="store_true", help="блокировать дальнейшие шаги агента и при WARN")
    ap.add_argument("--errors-only", action="store_true", help="молчать при наличии только WARN")
    args = ap.parse_args(argv)

    raw_stdin = sys.stdin.read().strip()
    if not raw_stdin:
        return 0
    try:
        payload = json.loads(raw_stdin)
    except json.JSONDecodeError:
        return 0
    if not isinstance(payload, dict):
        return 0

    base_cwd = _extract_base_cwd(payload)
    targets = extract_targets(payload)
    candidate_targets = [
        t for t in targets
        if t.is_file()
        and t.suffix.lower() in check_slop.SUPPORTED_EXTS
    ]
    if not candidate_targets:
        return 0

    rules_cache: dict[tuple[str, ...], list[check_slop.Rule]] = {}
    all_errors: list[tuple[Path, check_slop.Finding]] = []
    all_warns: list[tuple[Path, check_slop.Finding]] = []
    strict_triggered = False
    checked_names: list[str] = []

    try:
        for target in candidate_targets:
            cfg_data, cfg_root = check_slop.find_config(target.resolve().parent, None)
            if _should_skip_target(target, cfg_root, base_cwd):
                continue
            settings = check_slop.parse_config_settings(cfg_data, cli_profile=args.profile)
            if check_slop.is_ignored_path(target, cfg_root, settings["ignore_paths"]):  # type: ignore[arg-type]
                continue

            profile = str(settings["profile"])
            eff_packs = settings["packs"]  # type: ignore[assignment]
            pack_key = tuple(sorted(eff_packs or ()))
            if pack_key not in rules_cache:
                rules_cache[pack_key] = check_slop.load_rules(check_slop.DEFAULT_RULES_DIR, None, eff_packs)
            rules = list(rules_cache[pack_key])
            custom_items = cfg_data.get("custom_rules", [])
            if isinstance(custom_items, list) and custom_items:
                rules.extend(check_slop.compile_rule_items(custom_items, "custom", default_pack="project"))

            findings = check_slop.check_text(
                target.read_text(encoding="utf-8", errors="replace"),
                path=str(target),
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
            checked_names.append(target.name)
            file_errors = [f for f in findings if f.level == "ERROR"]
            file_warns = [f for f in findings if f.level == "WARN"]
            all_errors.extend((target, f) for f in file_errors)
            all_warns.extend((target, f) for f in file_warns)
            if (args.strict or bool(check_slop.PROFILES[profile]["strict_exit"])) and file_warns:
                strict_triggered = True
    except (check_slop.ConfigError, FileNotFoundError, UnicodeDecodeError, OSError, KeyError, TypeError) as exc:
        print(json.dumps({"decision": "block", "reason": f"anti-slop ошибка конфигурации: {exc}"}, ensure_ascii=False))
        return 0

    if not checked_names:
        return 0

    should_block = bool(all_errors) or strict_triggered
    multi = len(checked_names) > 1
    label = ", ".join(checked_names[:3]) + (f" (+{len(checked_names) - 3})" if len(checked_names) > 3 else "")

    def fmt(target: Path, f: check_slop.Finding, with_replace: bool) -> str:
        prefix = f"{target.name}:L{f.line}" if multi else f"L{f.line}"
        suffix = f" -> {f.replace_with}" if with_replace and f.replace_with else ""
        return f"{prefix} [{f.rule_id}] {f.message}{suffix}"

    if should_block:
        shown = (all_errors + all_warns)[:8]
        lines = [fmt(t, f, True) for t, f in shown]
        reason = f"anti-slop ({label}, {len(all_errors)} ERROR, {len(all_warns)} WARN):\n" + "\n".join(lines)
        print(json.dumps({"decision": "block", "reason": reason}, ensure_ascii=False))
        return 0

    if all_warns and not args.errors_only:
        shown = all_warns[:5]
        lines = [fmt(t, f, False) for t, f in shown]
        msg = f"anti-slop ({label}, {len(all_warns)} WARN):\n" + "\n".join(lines)
        print(json.dumps({"systemMessage": msg}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
