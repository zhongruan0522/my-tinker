# Main Data Layer

This directory contains the main process data management implementation.

## Module Documentation

- [`db/README.md`](./db/README.md) — schemas, naming conventions, migrations, custom SQL
- [`db/seeding/README.md`](./db/seeding/README.md) — startup seeding
- [`services/README.md`](./services/README.md) — business-logic services and their conventions
- [`services/utils/README.md`](./services/utils/README.md) — shared data-service utilities

## Directory Structure

```
src/main/data/
├── api/                       # Data API framework
│   ├── core/                  # ApiServer, MiddlewareEngine, adapters
│   └── handlers/              # API endpoint implementations
├── services/                  # Business logic layer (see services/README.md)
│   └── utils/                 # Row → Entity mapping utilities (see utils/README.md)
├── db/                        # Database layer
│   ├── schemas/               # Drizzle table definitions
│   ├── seeding/               # Database initialization
│   └── DbService.ts           # Database connection management
├── bootConfig/                # Pre-lifecycle file-backed boot configuration
├── migration/                 # Legacy upgrade detection and historical migration status
├── CacheService.ts            # Cache management
├── DataApiService.ts          # API coordination
├── PreferenceService.ts       # User preferences
└── dataApiDataChange.ts       # DataApi data change notification (post-commit broadcast)
```

## Data Change Notification

`notifyDataApiDataChange(effects)` is the single publish point for cross-window data convergence: after a business write **successfully commits**, the owning data service states which read models changed (`DataApiDataChangeEffect[]`), and the signal is broadcast to all windows. This is a strictly fenced exception to the "no side effects in data services" rule: the notifier's own doc comment defines the fences, the publish invariants (post-commit timing, `*Tx()` never notifies, no-op writes may skip), and the delivery contract.

It deliberately lives at the `data/` top level, not in `api/`: the API framework
owns request routing and its IPC adapter, while this capability is an
Electron-specific broadcast depending on `WindowManager`.

## Quick Reference

### Adding New API Endpoints

1. Define schema in `@shared/data/api/schemas/`
2. Implement handler in `api/handlers/`
3. Create business service in `services/`

Services own their Drizzle access. Do not add a repository layer by default.

### Database Commands

```bash
# Generate migrations
pnpm db:migrations:generate
```
