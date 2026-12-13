---
description: Настройка проверки текстов под проект: установка плагина и хуков, калибровка init --from по эталонам и подключение внешних линтеров (connect).
argument-hint: "[путь_к_эталонам]"
---

# Команда `/slop-init`

Аргументы: `$ARGUMENTS`

Настраивает `.antislop.json`, хуки редактора и внешние модули под готовые эталонные тексты проекта.

## Порядок

1. Выполни установку и диагностику среды:
   `npx anti-slop-ru install --init-config --target <среда>` и `npx anti-slop-ru doctor`.
2. Если путь к `5–15` одобренным текстам еще не передан в `$ARGUMENTS`, запроси его вместе с основным профилем (`article`, `landing`, `social`, `docs`).
3. Собери стартовый `.antislop.json` из корпуса:
   `npx anti-slop-ru init --from <путь_к_эталонам> --profile <профиль> --write`.
4. Прогони `npx anti-slop-ru check --packs all --format json <путь>` и подключи нужные опциональные пакеты или исключения (`ignore_words`, `ignore_rules`, `ignore_quotes`, `yo`).
5. Проверь доступные бесплатные модули (`npx anti-slop-ru connect --list`). Если `doctor` или `check` рекомендуют `yaspeller`, `languagetool`, `hunspell`, `vale` или `markdownlint` — предложи пользователю подключить их одной командой (`npx anti-slop-ru connect <tool>`).
6. Проверь готовые настройки повторным `check` + `doctor`.
