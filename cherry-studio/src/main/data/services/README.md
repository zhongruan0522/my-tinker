# Data Services

Business-logic layer for DataApi: one service per domain, each a **direct-import singleton** (`export const xxxService = new XxxService()`) over `DbService`. Handlers call services; each service owns its table's invariants.

## Where to Look

| Question | Where |
|---|---|
| A and B call each other → import cycle | [`dataServiceRegistry.ts`](./dataServiceRegistry.ts) |
| Row → Entity mapping, NULL handling | [`utils/`](./utils/README.md) |
| `order_key` / reorder / FTS helpers | [`utils/`](./utils/README.md) |

## Local conventions

- **Singleton, not lifecycle** — `export const xxxService = new XxxService()`; no `getInstance()`, no `new` at call sites.
- **Own your table** — writes to a table you don't own go through the owner's method (pass `tx`); cross-service reads may inline a JOIN.
- **Cross-service cycles** — **only** the services in a real cycle join the registry: they self-register *and* resolve the sibling via `getDataService('X')`. Every other service stays a plain singleton; **never** `await import` to break a cycle.
- **Transactions** — wrap multi-statement / read-then-write mutations in a transaction for atomicity; `application.get('DbService').withWriteTx(...)` is the conventional wrapper (a direct `db.transaction(...)` is equivalent under the single synchronous connection). A single autocommit write needs neither.
- **Paths & logging** — `application.getPath(...)` and `loggerService.withContext(...)`; never ad-hoc.

## Message context window

`MessageService.ts` owns the shared conversation policy used by persistent
context reads and `TemporaryChatService.listMessages(topicId, maxMessages)`. It
keeps the last N rows and extends backward to the current user turn. Temporary
reads select this window before copying message payloads; omitting the limit
continues to return an isolated full history.
