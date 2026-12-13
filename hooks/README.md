# Хуки для локального харнеса (`PostToolUse`)

Текстовое требование в промпте вроде «всегда проверяй текст линтером» модель в длинной сессии может пропустить. Хук `PostToolUse` запускает `check_slop.py` автоматически сразу после записи или правки файла и возвращает модели точные строки с ошибками.

> [!NOTE]
> В Claude Code и Codex событие `PostToolUse` выполняется **после** того, как инструмент уже записал файл на диск. При статусе `decision: "block"` хук не откатывает файл с диска, а останавливает следующий шаг агента и требует исправить найденные ошибки. Как обязательный финальный гейт перед публикацией или слиянием используйте CLI (`check_slop.py --git-staged --strict` / `npx anti-slop-ru --git-staged --strict`) в pre-commit или CI. Если `npx skills add` установил скиллы в `.agents/skills/`, укажите этот путь в `command`.

Основной скрипт [`skills/anti-slop/scripts/post_write_check.py`](../skills/anti-slop/scripts/post_write_check.py) поставляется вместе со скиллом `anti-slop` (в том числе при установке через `npx skills add`). При полном клоне репозитория можно также вызывать `hooks/post_write_check.py`.

## Подключение в Claude Code (`.claude/settings.json`)

Если ставили через `npx skills add`:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "python3 .claude/skills/anti-slop/scripts/post_write_check.py"
          }
        ]
      }
    ]
  }
}
```

## Подключение в Codex (`.codex/hooks.json`)

Хук читает как `file_path` / `path` (`Write`/`Edit`), так и список файлов из патча `apply_patch` (`tool_input.command` / `tool_input.patch`):

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write|Edit|apply_patch",
        "hooks": [
          {
            "type": "command",
            "command": "python3 .codex/skills/anti-slop/scripts/post_write_check.py"
          }
        ]
      }
    ]
  }
}
```

## Режимы работы хука

- По умолчанию хук читает `.antislop.json` из папки файла и выше (учитывая `packs`, `ignore_quotes`, `rules_severity`, `error_rules`, `warn_rules`), при `ERROR` возвращает `decision: "block"` и передает модели строки для исправления, а `WARN` передает в `systemMessage` без блокировки.
- Флаг `--strict` заставляет хук возвращать `decision: "block"` и при любом `WARN` (удобно для строгих очередей постов или если нужные правила переведены в `ERROR` через `error_rules` в `.antislop.json`).
- Флаг `--errors-only` отключает подсказки по `WARN`, оставляя только реакцию на `ERROR`.
- Файлы в `.git/`, `node_modules/`, `rules/`, `tests/`, `.claude/`, `.codex/`, `.agents/`, `.cursor/` и `.opencode/` пропускаются автоматически.
