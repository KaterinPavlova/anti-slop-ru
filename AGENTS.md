# anti-slop-ru

Репозиторий с регулярными выражениями, CLI-линтерами (Python + Node.js), `PostToolUse`-хуками и скиллами редактуры русского текста для локальных харнесов.

## Быстрый старт (обязательный протокол при подключении или после клона)

Если пользователь открыл этот репозиторий после клона или попросил подключить `anti-slop-ru` к своему проекту, выполняй весь цикл настройки по [skills/anti-slop/references/onboarding.md](skills/anti-slop/references/onboarding.md) самостоятельно — без ручного ввода команд человеком:

1. **Проверь среду и установи сам:** определи целевой проект и харнес (Claude Code / Codex / Cursor / OpenCode), проверь `python3` / `node`, установи скиллы (`npx skills add` или копия `skills/*`) и пропиши `PostToolUse`-хук в конфиг харнеса.
2. **Обязательно запроси эталонные тексты:** до настройки `.antislop.json` спроси у пользователя, где лежат его локальные эталоны (статьи, посты, лендинги, документация — побольше примеров), основной профиль и известные запреты.
3. **Изучи эталоны и откалибруй правила:** прочитай корпус эталонов, прогони линтер, убери ложные срабатывания через `ignore_words` / `ignore_rules` / `ignore_quotes` / `lists` / `yo` / `packs`, добавь проектные правила в `custom_rules` (через `propose_rule.py --corpus`) и сохрани 3–5 лучших образцов в `.antislop/voice.md`.
4. **Проверь установку:** прогони линтер по эталонам, проверь `--list-rules` и хук, затем кратко отчитайся.

## Карта

- `skills/anti-slop/` — вычитка текста, гайд быстрого старта ([`references/onboarding.md`](skills/anti-slop/references/onboarding.md)), канонические JSON-регулярки (`rules/*.json`: базовое ядро из `neuroslop`, `bureaucracy`, `calques`, `grammar`, `artifacts` + подключаемый пак `ai_tech.json`), раннеры (`scripts/check_slop.py`, `scripts/check_slop.mjs`), проверка сохранения ритма (`scripts/check_shape.py`) и генератор правил из правок (`scripts/propose_rule.py`).
- `skills/human-voice/` — живой авторский голос без шаблонов, «я-наклеек» и выдуманных примеров (с приоритетом `.antislop/voice.md`).
- `skills/product-copy/` — тексты продуктовых страниц, лендингов (с сохранением условий тарифа) и клиентских кейсов.
- `skills/reader-critic/` — оценка текста глазами занятого читателя или покупателя без правок.
- `hooks/` — шаблон `PostToolUse`-хука (`post_write_check.py`) для Claude Code (`Write|Edit|MultiEdit`) и Codex (`Write|Edit|apply_patch`).
- `scripts/` — обертки над `check_slop.{py,mjs}`, `check_shape.py`, `propose_rule.py` и проверка чистоты `check_private.py`.

## Быстрые команды

- Проверка файла или папки (Python): `python3 scripts/check_slop.py --profile article --explain <путь>`.
- Проверка файла или папки (Node.js, включая `.ts`/`.js`/`.tsx`/`.mdx`): `node scripts/check_slop.mjs --profile landing --explain <путь>`.
- Пропуск цитат Markdown: `--ignore-quotes`, дополнительные наборы правил: `--packs ai-tech`, повышение строгости правила: `--error-rule <id>`, эскалация скоплений в одном абзаце: `--cluster-strict` (`--cluster-threshold <N>`).
- Сравнение ритма и разброса предложений до/после правки: `python3 scripts/check_shape.py --compare <было> <стало>`.
- Предложить правило из правки или `git diff`: `python3 scripts/propose_rule.py --from-git <файл>`.
- Проверка поста соцсети: `python3 scripts/check_slop.py --profile social --max-chars 500 --strict <файл>`.
- Запуск всех тестов: `python3 -m unittest discover -s tests -v && node --test tests/test_check_slop_mjs.mjs`.

## Вклад и пул-реквесты

- Проектные запреты, клиентские кейсы, закрытые черновики и внутренние пути не попадают в этот репозиторий: специфику проекта храните в локальном `.antislop.json`, а примеры `bad`/`good` и тесты переписывайте синтетически.
- Изменения в `main` вносите через ветку и PR: перед пушем прогоняйте `python3 scripts/check_private.py` и оба набора тестов.
