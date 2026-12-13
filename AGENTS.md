# anti-slop-ru

Node.js CLI-линтер (`bin/anti-slop-ru.mjs` и `src/`), подключение внешних спеллчекеров (`src/integrations/`), правила в JSON, слэш-команды, хуки и скиллы для вычитки готовых русских текстов после ИИ-агентов.

## Вычитка, правка и приёмка готовых материалов

Если пользователь просит проверить, поправить или оценить текст, а не просто настроить `anti-slop-ru`, **не ограничивайся запуском CLI с регулярками**. Команды `check` и `shape` ловят только механику, типографику и статистику фраз, а смысл, достоверность, голос и приёмку задают скиллы:

1. **Обязательно прочитай базовый цикл** [`skills/anti-slop/SKILL.md`](skills/anti-slop/SKILL.md) и профильный скилл по типу материала (включая его `references/`):
   - сайт, лендинг, тарифы, UI-строки → [`skills/review-site/SKILL.md`](skills/review-site/SKILL.md);
   - статья в блог или документация → [`skills/review-article/SKILL.md`](skills/review-article/SKILL.md);
   - внешняя статья (Habr, VC, СМИ), колонка или соцсети → [`skills/review-external/SKILL.md`](skills/review-external/SKILL.md);
   - клиентский B2B-кейс → [`skills/review-case/SKILL.md`](skills/review-case/SKILL.md);
   - приёмка глазами занятого ЛПР без правки текста → [`skills/reader-critic/SKILL.md`](skills/reader-critic/SKILL.md).
2. **Совмести оба слоя:** прогони CLI (`node bin/anti-slop-ru.mjs check --explain <путь>` и `shape` при правке) **и** пройди весь чек-лист выбранного скилла вручную.

## Подключение к проекту

Только когда пользователь просит подключить или настроить `anti-slop-ru` в своём проекте:

1. Для первого диагностического прогона запустите `node bin/anti-slop-ru.mjs check --explain <путь>` (или покажите доступные внешние модули через `connect --list`).
2. Для постоянной интеграции установите плагин/скиллы командой `node bin/anti-slop-ru.mjs install --init --target <claude|codex|cursor|opencode|antigravity|all>` (либо `npx -y github:KaterinPavlova/anti-slop-ru install --init`) и проверьте через `doctor`. Для `codex` установщик копирует основные скиллы и `/slop-*` в `.agents/skills/` (плюс `.codex/skills/` и `.codex/hooks.json`).
3. Откалибруйте `.antislop.json` по эталонам (`anti-slop-ru init --from <путь> --write`) и подключите нужные внешние спеллчекеры (`anti-slop-ru connect <tool> --apply`) после подтверждения пользователя.

## Структура

- `bin/anti-slop-ru.mjs` и `src/` — ядро на Node.js ESM (`config`, `extractors`, `engine`, `integrations`, `reporters`, `install`, `hooks`).
- `commands/` — слэш-команды (`/slop-init`, `/slop-audit`, `/slop-fix`, `/slop-critique`, `/slop-teach`).
- `skills/` — скиллы вычитки по жанрам: `anti-slop`, `review-site`, `review-article`, `review-external`, `review-case`, `reader-critic` и правила в `skills/anti-slop/rules/`.
- `.claude-plugin/`, `.cursor-plugin/`, `hooks/hooks.json` — манифесты плагинов.
- `tests/` и `evals/` — unit-тесты, golden-набор `tests/oracle/` и оценка скиллов.
- `scripts/check-repo-hygiene.mjs` — служебный скрипт проверки публичного репо перед коммитом/PR.

## Правила разработки

- `anti-slop-ru` проверяет и правит готовые черновики после ИИ-агентов, а не пишет новые статьи с нуля.
- Ядро (`core`) не зависит от конкретного бренда или закрытого проекта. Специфические правила задаются через дополнительные наборы (`packs`), `.antislop.json`, внешние модули или локальные скиллы автора.
- Перед открытием PR прогоняйте `npm run check:all`.
