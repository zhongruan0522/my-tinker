# Renderer Data Layer

This directory contains the renderer process data services.

## Related Documentation

- **Shared types**: [`src/shared/data/README.md`](../../shared/data/README.md)
- **Main-process data layer**: [`src/main/data/README.md`](../../main/data/README.md)

## Directory Structure

```
src/renderer/data/
├── DataApiService.ts       # User Data API service
├── InfiniteQueryCacheManager.ts # Bounded retention for inactive infinite-query groups
├── PreferenceService.ts    # Preferences management
├── CacheService.ts         # Three-tier caching system
└── hooks/
    ├── createInfiniteQueryRetentionMiddleware.ts # Configurable bounded retention for infinite-query consumers
    ├── useDataApi.ts       # useQuery, useMutation, useInfiniteQuery, useInfiniteFlatItems, usePaginatedQuery, useDataChange, useReadCache, useWriteCache, useInvalidateCache, prefetch
    ├── useReorder.ts       # optimistic drag-and-drop reordering
    ├── usePreference.ts    # usePreference, useMultiplePreferences
    └── useCache.ts         # useCache, useSharedCache, useSharedCacheValue, usePersistCache
```

## Quick Start

```typescript
// Data API
import { useQuery, useMutation } from '@data/hooks/useDataApi'
const { data } = useQuery('/topics')
const { trigger: createTopic } = useMutation('/topics', 'POST')

// Preferences
import { usePreference } from '@data/hooks/usePreference'
const [language, setLanguage] = usePreference('app.language')

// Cache (three-tier renderer cache)
import { useCache, useSharedCache, usePersistCache } from '@data/hooks/useCache'
const [isSelecting, setIsSelecting] = useCache('chat.multi_select_mode')

// Non-reactive DataApi cache control (snapshot read / overlay write / invalidate)
import { useReadCache, useWriteCache, useInvalidateCache } from '@data/hooks/useDataApi'
```

### Reordering sortable resources

For any resource that exposes drag-and-drop ordering, use `useReorder` — it
handles optimistic updates, PATCH dispatch, revalidation, and rollback on top
of `useMutation`.

```tsx
const { data } = useQuery('/mcp-servers')
const { applyReorderedList } = useReorder('/mcp-servers')
return <ReorderableList items={data?.items ?? []} getId={getId} renderItem={renderRow} onReorder={applyReorderedList} />
```

The main-side order helpers (`insertWithOrderKey` / `insertManyWithOrderKey` / `applyMoves` /
`resetOrder`) are documented in
[`src/main/data/services/utils/`](../../main/data/services/utils/README.md).
