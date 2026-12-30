# Довідник розробника «Бізнес монополії»

Браузерна онлайн-гра для 2–6 учасників. Це репозиторій сайту. У сусідній папці лежить окремий CODEX.md про правила і макети.

**Маршрут роботи** · [Інструкція](AGENTS.md) → [Прогрес](PROGRESS.md) → [План](DEVELOPMENT_PLAN.md) → [Завдання](docs/codex/TASKS.md).

Якщо чат відкрито в основній папці Economic-Monopoly, скористайся [текстом для старту](doc/START_WORKFLOW.md). Явно прочитай AGENTS.md сайту.

## Локальні команди

Виконувати з кореня Economic-Monopoly-Web. Початкову збірку перевірено з Node.js 24.15.0 та npm 11.12.1. Версію npm фіксує package.json.

| Команда | Призначення |
| --- | --- |
| `node tools/check-workspace.mjs` | Локально перевірити обидва каталоги й доступність джерел без запису |
| `npm ci` | Відтворити залежності з package-lock.json на чистій машині. Замінює node_modules |
| `npm start` | Запуск сервера розробки Angular |
| `npm run check:boundaries` | Перевірити імпорти клієнта й спільних контрактів за [межами модулів](docs/codex/PROJECT_CONTEXT.md#межі-модулів) |
| `npm run check:server` | Перевірити типи серверних модулів і тестів без підключення до БД |
| `npm run db:migrate` | Застосувати [міграції PostgreSQL](server/README.md#локальний-запуск) до бази з `DATABASE_URL` |
| `npm run test:server` | Запустити [інтеграційні тести](docs/codex/TESTING.md#postgresql) в окремій БД з `TEST_DATABASE_URL` |
| `npm run build` | Production-збірка браузерної та серверної частин у dist/Economic-Monopoly-Web |
| `node --test tools/styles.test.mjs` | Після свіжої збірки перевірити контраст і масштабування глобальних стилів |
| `node --test tools/routes.test.mjs` | Після збірки перевірити прямі HTTP-запити до локального сервера, метадані та вміст HTML |
| `npm run serve:ssr:Economic-Monopoly-Web` | Локально відкрити зібрану серверну версію після build |
| `npm test` | Запуск модульних тестів Angular через Vitest і jsdom |
| `npm test -- --watch=false` | Одноразовий запуск без спостереження за файлами. [Протокол перевірок](docs/codex/TESTING.md) |

## Де що знаходиться

- [Клієнтські](src/app/app.routes.ts) та [серверні маршрути](src/app/app.routes.server.ts) звіряй разом за [таблицею адрес](doc/SEO_CHECKLIST.md#маршрути-та-рендеринг-dev-05). Для локального SSR дозволено `localhost` та `127.0.0.1`.
- [Оболонка](src/app/app.html) містить шапку, [меню](src/app/layout/site-menu/site-menu.ts), один `main` із виходом маршрутизатора та підвал. Сторінки додають власний `h1`. Стилі оболонки — у `src/app/app.scss`, глобальні — у `src/styles.scss`.
- [Головна](src/app/features/home/home-page.html) і [сторінка участі](src/app/features/play/play-page.html) використовують спільні [посилання на режими](src/app/features/play/play-actions.html). [Форми](docs/codex/TESTING.md#форми-участі) працюють з сервером. Для входу використай код створеної партії, з `#` або без. [Доступні партії](src/app/features/home/available-games.ts) на головній та в профілі завантажуються в браузері.
- [Правила](src/app/features/rules/rules-page.html) доступні за `/rules`. Для підказок на полі використовуй [короткі описи](src/app/shared/cell-rules.ts) за ключем типу клітинки. Нумерацію на кожному колі звіряй з E07.6 та F13.
- [Тема SCSS](src/styles/_theme.scss) експортує кольори, шрифти, відступи й розміри без повторного додавання CSS. [Специфікація](docs/design/BLOCK_SPEC.md#базові-стилі-dev-04) розмежовує затверджені та запропоновані рішення.
- `src/index.html` містить HTML-оболонку. `public/` копіюється у збірку. Не клади туди документацію, приватні дані й оригінали макетів.
- На [сторінці профілю](src/app/features/profile/profile-page.html) можна створити гостьовий профіль і змінити нікнейм. Для запису спершу задай `DATABASE_URL` і застосуй [міграції](server/README.md#локальний-запуск). Підтверджений нікнейм підставляється у форми участі.
- `src/server.ts` обслуговує Angular SSR, [API профілю](server/README.md#гостьовий-профіль) і [Socket.IO](server/README.md#синхронізація-через-socketio). [Профіль](src/contracts/profile.ts) містить ID й нікнейм. [Сервер](server/access.mts) перевіряє участь. [Клієнт гри](src/app/features/game/game-sync.ts) завантажує дозволений знімок при підключенні та пропуску версії. [Створення, вступ і відновлення](server/README.md#вхід-до-партії) потребують міграції 004. Другу вкладку тієї самої партії сервер відхиляє.
- [tsconfig.json](tsconfig.json) задає спільні перевірки для застосунку й тестів. [Протокол](docs/codex/TESTING.md) описує перевірку типів, шаблонів та імпортів.
- [Документація інтерфейсу](doc/README.md) веде до правил, перевірок і специфікації. [Журнал рішень](docs/codex/DECISIONS.md) пояснює межі проєкту.

README.md створений Angular CLI. У разі розбіжності звір команди з package.json та angular.json. Команд lint і e2e у початковому проєкті немає.
