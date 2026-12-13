# Наборы правил (`rules/*.json`)

Встроенные наборы правил лежат в [`skills/anti-slop/rules/`](../skills/anti-slop/rules/) рядом со скиллом `anti-slop` и проверяются схемой [`rules.schema.json`](../skills/anti-slop/rules/rules.schema.json).

## Базовое ядро (`pack: "core"`, включено всегда)

Правила с минимумом ложных срабатываний на прозе и документации:

- [`artifacts.json`](../skills/anti-slop/rules/artifacts.json) — следы чат-ботов (`<think>`, `oaicite`), дежурные реплики диалога (`Отличный вопрос!`) и заглушки (`[TODO]`, `[Скриншот]`). Движок дополнительно ищет невидимые управляющие символы, смешение алфавитов внутри слова, утекшие ссылки с UTM-метками, HTML-сущности, полосы КАПСа, скопления слов на `-ость`, битые `*` / `**` и сбои в структуре Markdown (`md-heading-jump`, `md-empty-parent-heading`, `md-broken-local-anchor`, `md-duplicate-url` — отключаются флагом `--no-md-structure` или модулем `markdownlint`).
- [`grammar.json`](../skills/anti-slop/rules/grammar.json) — явные ошибки управления, предлогов и контекстные омофоны (`в течении года`, `иметь ввиду`, `не смотря на то`, `согласно приказа`, `вследствии`, `оплатить за подписку`, `преимущество над`, `по приезду`).
- [`calques.json`](../skills/anti-slop/rules/calques.json) — буквальные кальки с английского (`silent failure` в техтекстах, `silently truncates`, `makes X manageable`, `touches files`), бизнес-идиомы и пунктуационные кальки с защитой вводных оборотов по Розенталю § 99.
- [`neuroslop.json`](../skills/anti-slop/rules/neuroslop.json) — частые штампы ИИ (`живая связка`, `на практике`), пустые зачины и отписки, заголовки вроде `## Введение` и безглагольные обломки.
- [`bureaucracy.json`](../skills/anti-slop/rules/bureaucracy.json) — расщеплённые сказуемые (`осуществлять контроль`), тяжёлые оценки (`является ключевым`) и рекламные клише (`под ключ в кратчайшие сроки`).

## Дополнительные наборы (`--packs <имя>` или `"packs"` в `.antislop.json`)

- [`infostyle.json`](../skills/anti-slop/rules/infostyle.json) (`pack: "infostyle"`) — строгий инфостиль (Главред-подход): `данный подход`, лишнее `является` / `в рамках`, `решил использовать`, частицы `просто / такой / этот`, вводные `важно понимать`.
- [`marketing.json`](../skills/anti-slop/rules/marketing.json) (`pack: "marketing"`) — фильтр пустых слов-категорий на лендингах (`платформа`, `решение`, `система`, `инструмент`) и штамп `в одном месте`.
- [`taste.json`](../skills/anti-slop/rules/taste.json) (`pack: "taste"`) — строгий фильтр против стёртых метафор (`под капотом`, `кладбище версий`), олицетворения программ, менторских концовок и оценочных наклеек.
- [`ai_tech.json`](../skills/anti-slop/rules/ai_tech.json) (`pack: "ai-tech"`) — кальки машинного перевода про ИИ-агентов и разработку.
