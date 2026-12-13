# Хуки после записи файла

Хук запускает `anti-slop-ru hook post-write` сразу после того, как пишущий агент создал или изменил файл. Он учитывает подключённые внешние модули (при включённом `markdownlint` с `avoidOverlap` отключает дублирующие правила `md-*`) и возвращает точные номера строк с ошибками.

> [!NOTE]
> В Claude Code, Codex и Cursor событие `PostToolUse` / `afterFileEdit` срабатывает уже после записи файла на диск. При статусе `decision: "block"` агент получает список проблемных строк и исправляет их до следующего шага. Для обязательной проверки перед коммитом или слиянием используйте `anti-slop-ru check --git-staged --strict` в pre-commit или CI.

Проще всего подключить хуки командой `npx anti-slop-ru install` (она безопасно разбирает JSON/JSONC и обновляет существующие записи без локальных путей). При установке в виде плагина Claude Code подхватывает [`hooks/hooks.json`](hooks.json) через `${CLAUDE_PLUGIN_ROOT}` автоматически.

## Claude Code (`.claude/settings.json`)

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "npx --no-install anti-slop-ru hook post-write"
          }
        ]
      }
    ]
  }
}
```

## Codex (`.codex/hooks.json`)

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write|Edit|apply_patch",
        "hooks": [
          {
            "type": "command",
            "command": "npx --no-install anti-slop-ru hook post-write"
          }
        ]
      }
    ]
  }
}
```

## Cursor (`.cursor/hooks.json`)

```json
{
  "version": 1,
  "hooks": {
    "afterFileEdit": [
      {
        "command": "npx --no-install anti-slop-ru hook post-write"
      }
    ]
  }
}
```

## Antigravity (VS Code / Antigravity 2.0)

Команда `install --target antigravity` (или `--global` в `~/.gemini/config/`) раскладывает основные скиллы и слэш-команды (`/slop-audit`, `/slop-fix`, `/slop-critique`, `/slop-init`, `/slop-teach`) в `.agents/skills/*/SKILL.md` и прописывает хук `PostToolUse` в `.agents/hooks.json` с выводом в формате `overwriteResult`.

```json
{
  "anti-slop-ru": {
    "PostToolUse": [
      {
        "matcher": "write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content",
        "hooks": [
          {
            "type": "command",
            "command": "npx --no-install anti-slop-ru hook post-write"
          }
        ]
      }
    ]
  }
}
```

Если `anti-slop-ru` не поставлен в локальный `node_modules`, используйте `"npx -y github:KaterinPavlova/anti-slop-ru hook post-write"`. Для блокировки и на `WARN` добавьте `--strict`, а чтобы хук реагировал только на `ERROR` — `--errors-only`.
