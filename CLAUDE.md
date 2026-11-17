# CLAUDE.md

Хакатон-шаблон: Go API + worker, React SPA, AI/RAG/MCP. Подробности — `README.md`, решения — `docs/adr/`, пошаговые рецепты — `docs/RECIPES.md`. Здесь только то, что нужно, чтобы добавлять фичи без повторных объяснений.

## Команды

```bash
make dev            # весь стек в Docker (front :5173, API :8080); make up — в фоне
make test           # backend unit + frontend (без Docker)
make test-integration   # testcontainers, нужен Docker (сам подхватывает сокет Colima)
make lint           # gofmt + golangci-lint + eslint + tsc
make gen            # sqlc generate + типы фронта из docs/openapi.yaml
make smoke          # сквозная проверка живого стека; make load — k6
cd frontend && npm run e2e   # Playwright против живого стека
```

Перед коммитом: `make test lint`; если трогал SQL или `docs/openapi.yaml` — `make gen` и закоммить результат (CI проверяет дрейф).

## Архитектура

- `backend/cmd/{api,worker,seed,mcp-demo}`. Зависимости собираются вручную в `backend/internal/app` (`app.go` — конструкторы и каталог прав, `router.go` — middleware и роуты, `ai.go` / `mcp_rag.go` — AI, tools, MCP, RAG).
- Модуль = `backend/internal/modules/<name>/{dto,repository,service,handler,routes}.go` + тесты. Эталон — `items`.
- Платформа: `backend/internal/platform/*` (config, db, redisx, cache, ratelimit, lock, pubsub, queue, middleware, sse, metrics, breaker). Интерфейсы объявляются у потребителя.
- Ошибки: только `apperr` (`{"error":{"code","message","details"}}`); хендлеры возвращают `error` и оборачиваются в `httpx.H`.
- Список: `?page&per_page` → `{items, meta}` (максимум 100), `pagination.Parse` / `NewResponse`.
- Frontend: `src/app` (providers, router), `src/features/<name>`, `src/shared/{api,ui,lib,hooks,config}`. Server state — TanStack Query, access token — только в памяти (Zustand). Типы API — `shared/api/types.ts` поверх сгенерированного `schema.d.ts`; руками форму ответа не дублировать.

## Конвенции

- **Права**: строка `ресурс:действие[:any]`. Объявляются в `Permissions` модуля (`perm.Def`), регистрируются в `app.go`. Роут: `middleware.RequirePermission`. Владелец: `p.CanAccess(perm, ownerID)` в сервисе; чужой ресурс — 404. Фронт: `useCan`, `<Can>`, `useCanAccess`, `RequirePermission` в роутере.
- **Аудит**: каждая запись пишет `audit.Record(ctx, audit.Event{Action, ResourceType, ResourceID, Metadata})`. Секреты в metadata вырезаются автоматически, но не кладите их. Запись идёт через очередь, то есть с задержкой около секунды (в тестах и UI ждите события).
- **SQL**: только sqlc (`backend/db/queries/*.sql`), миграции goose (`backend/db/migrations`, `-- +goose Up/Down`). Файлы `internal/platform/db/sqlcgen` не редактировать. Запросы к pgvector — руками на pgx (`rag/store.go`).
- **Логи**: `slog` JSON; секреты, пароли, токены не логировать.
- **Без заглушек**: нереализованное — `501` с понятным текстом; внешний сервис без настройки — `503` с именем переменной.
- **Redis опционален**: новый код, использующий Redis, обязан иметь поведение при его отсутствии (см. ADR 0006) и тест на него.
- Тесты пишутся вместе с кодом: сервис на фейковом репозитории, handler-тест (успех, валидация, 401, 403, чужой ресурс), репозиторий — в `internal/integration`.
- Комментарии объясняют **почему**, а не что; тексты UI — по-русски.

## Рецепты (сжато)

- **Модуль**: миграция → `queries/*.sql` → `make gen` → скопировать `modules/items` → зарегистрировать сервис и права в `app.go`, хендлер в `router.go` → `openapi.yaml` + `make gen` → тесты.
- **Страница**: скопировать `features/items`, маршрут (lazy + `RequirePermission`) в `app/router.tsx`, пункт меню в `layouts/app-layout.tsx`.
- **Право**: `perm.Def` в модуле → `RequirePermission` на роуте → проверка владельца в сервисе → `useCan` на фронте. Каталог синхронизируется при старте; `admin` получает всё сам.
- **Фоновая задача**: `jobsSvc.Register(type, func(ctx, *jobs.Run) (any, error), queue.MaxRetry(..))` + `jobsSvc.Enqueue(...)`; обработчик идемпотентен; `run.Progress(pct, msg)`; на фронте `useJob(id)`. Периодические — `sched.Add` в `App.RunWorker`.
- **Локальный tool**: `a.Tools.MustRegister(tools.Tool{Name, Description, Permission, Schema, Handler})` в `registerLocalTools` (`app/ai.go`). Выполняется от имени пользователя.
- **MCP-сервер**: запись в `mcp.json`; `allowedTools` — белый список (пустой = ничего не выполняется); tools доступны как `<сервер>__<tool>`; перезапуск api/worker.
- **AI-провайдер**: `AI_PROVIDER`, `AI_*` / `ANTHROPIC_*` в `.env`; новый адаптер — три метода `ai.Provider` + `case` в `ai/factory.go`. После смены модели эмбеддингов документы индексируются заново.
- **Переименование**: `frontend/src/shared/config/brand.ts`, `go mod edit -module`, `name:` в compose.

## Подводные камни

- Лимитер включён всегда: `/api/v1/auth/*` — 10 запросов/мин с IP, весь `/api/v1` — 300/мин. Многократные ручные прогоны smoke/E2E подряд дают 429; подождите минуту.
- Скользящее окно считает и предыдущую минуту: после флуда нужно ждать до двух минут.
- `make smoke` написан под bash 3.2 (macOS): не вкладывайте `\"` в `$(...)`, собирайте JSON в переменной.
- asynq переносит retry/отложенные задачи с точностью до секунды; интервал настраивается (`AsynqWorker.SetScheduleInterval`).
- Anthropic: не отправлять `temperature`/`top_p`/`top_k` и `budget_tokens`, не использовать prefill; thinking-блоки возвращаются обратно без изменений (хранятся в `Message.ProviderData`). Эмбеддингов у Anthropic нет.
- Документ в RAG виден поиску только в статусе `ready`; размерность векторов хранится в `rag_chunks.dims` и участвует в фильтре.
- Кеш прав: ключ содержит отпечаток каталога (ADR 0018); при изменении ролей инвалидация идёт по пользователям и через pub/sub.
- `/metrics` Caddy наружу не отдаёт; скрейпить напрямую контейнеры.
