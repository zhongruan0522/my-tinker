# Job

Unified background-job system: typed handlers, DB-driven dispatch, 6-state machine, restart recovery, retry backoff, schedule registry. Built on [`SchedulerService`](../scheduler/README.md) for time triggers.

## File Structure

```
job/
├── JobManager.ts        # @Injectable lifecycle service: enqueue/enqueueTx, dispatch, schedule registry, GC
├── jobRegistry.ts       # Compile-time `interface JobRegistry` — business modules extend via declaration merging
├── types.ts             # JobHandler, JobContext, EnqueueOptions, JobHandle, cache key prefixes
├── runtime/
│   ├── DispatchQueue.ts # Per-queue mutex + concurrency cap (Layer 1)
│   ├── recovery.ts      # Per-processor declarative recovery (abandon / retry / singleton)
│   └── catchUp.ts       # Schedule miss-detection (skip-missed / after-startup policies)
└── __tests__/           # Unit + integration + smoke tests
```

## Type Registration (consumers)

```ts
// In your business module:
declare module '@main/core/job/jobRegistry' {
  interface JobRegistry {
    'my.task': { itemId: string }
  }
}

jobManager.registerHandler('my.task', {
  recovery: 'retry',
  async execute(ctx) { /* ... */ }
})

await jobManager.enqueue('my.task', { itemId: '42' })

// Atomic with a business write — inside a DbService.withWriteTx callback:
// jobManager.enqueueTx(tx, 'my.task', { itemId: '42' })
```

## Renderer Boundary

The renderer observes job state read-only via `useJob` / `useJobProgress` (shared cache + GET `/jobs/:id`). Triggering a job is decided in main by the owning business service, which calls `jobManager.enqueue(...)` directly; renderer-initiated triggering goes through a dedicated IPC route (e.g. the `knowledge.add_items` IpcApi route, whose main handler enqueues the index job).
