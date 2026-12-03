# Scheduler

General-purpose stateless time scheduler: cron expressions, intervals, one-shot delays. Knows "when to fire a callback" — nothing about what the callback does.

## File Structure

```
scheduler/
└── SchedulerService.ts   # @Injectable lifecycle service: registerSchedule / pause / resume / unregister / triggerNow / getNextRun
```

## Quick Start

```ts
import { application } from '@application'

const scheduler = application.get('SchedulerService')

// Cron — backed by croner; supports pause/resume/triggerNow
const disp = scheduler.registerSchedule(
  'my.cleanup',
  { kind: 'cron', expr: '0 3 * * *', timezone: 'Asia/Shanghai' },
  () => runCleanup()
)

// Interval — chained setTimeout (handles slow callbacks without overlap)
scheduler.registerSchedule('my.poll', { kind: 'interval', ms: 30_000 }, async () => poll())

// One-shot — fires once at the given epoch ms
scheduler.registerSchedule('my.delayed', { kind: 'once', at: Date.now() + 60_000 }, () => fire())

// Cleanup
disp.dispose()                    // or
scheduler.unregister('my.cleanup')
```

**No persistence** — SchedulerService re-arms nothing on startup. [`JobManager`](../job/README.md) re-registers all `jobScheduleTable` rows during its deferred startup recovery, which is scheduled inside JobManager's `onAllReady` and runs ~60 s later. Direct consumers must re-register their schedules in their own service's `onReady`.
