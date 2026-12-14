# Проверка качества (`evals/`)

Оценка проверяет, что движок и скиллы ловят реальные ошибки, не портят живую речь и не теряют факты при редактуре:

- **Бенчмарк ядра (`npm run eval:bench`).** Запускает [`benchmark.mjs`](benchmark.mjs) без вызовов LLM: чистые тексты разных жанров (`0 ERROR, 0 WARN`), набор явных дефектов, проверку сохранности фактов и ритма (`shape --compare`) и автофикс типографики.
- **Корпусная оценка детектора (`npm run eval:corpus`).** Запускает [`corpus-eval.mjs`](corpus-eval.mjs) на размеченном наборе [`digital-corpus.json`](digital-corpus.json) (100 текстов с ИИ-слопом и 60 чистых текстов в 5 жанрах, срез `60/40` на `dev` и `holdout`). Проверяет `0` ложных срабатываний на чистых текстах, пороги для `core`, `dev`, `holdout` (`explicit`, `moderate`, `smooth`) и паритет форматов Markdown/JSON/TSX.
- **Быстрый тест грейдера (`npm run eval:grade`).** Проверяет `grade.mjs` локально по обоим наборам заданий: качество правок ([`tasks.json`](tasks.json), `baseline` vs `treatment`) и точность отчетов вместе с чистыми контролями ([`audit-tasks.json`](audit-tasks.json): лендинг, блог, документация, соцсети, противоречия в кейсе).
- **Слепое сравнение моделей (`node evals/run-eval.mjs`).** Сравнивает ответы модели без подсказок и с подключенными скиллами на задачах [`tasks.json`](tasks.json) (`--mode fix`) или [`audit-tasks.json`](audit-tasks.json) (`--mode audit`) через `claude` или `codex` и оценивает результаты через `grade.mjs`.
