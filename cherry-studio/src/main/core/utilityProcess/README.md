# Utility Process

Runs trusted but crash-prone work in an Electron utility process — a crash and native-library isolation boundary, not a security sandbox: registration, typed clients, wire protocol, and the child-side runtime. Cached clients share one live process per definition. `createInstance(definition)` returns an independently owned process client with `dispose()`; both spawn on the first request.

For bounded input/output, declare contract `streams` and call `openStream`. `StreamChannel` is per-request shared host/child state, not a lifecycle service.

Host capabilities are request-scoped: a trusted child handler calls `context.callHost(method, input)`, and the caller supplies `request(..., { onHostCall })`. Without that callback, host calls fail closed. Core validates identity and request/call IDs, aborts host calls on cancellation or stop, and drops late replies. Consumers must validate payloads and enforce their own capability allow-list; the transport does not grant filesystem or application access.

This directory has **no barrel**: main-side and child-side code are bundled into different processes, so a root `index.ts` would seal `runtime/` behind a boundary the child build has to cross. Import the sanctioned paths directly:

| From | Import |
| --- | --- |
| A consumer service | `./types`, `./defineUtilityProcess`, `./UtilityProcessError` |
| An entry (`utilityEntries/**`) | `./runtime/serveUtilityProcess` |

`host/` and `UtilityProcessManager.ts` are internal — `UtilityProcessManager` is reached through `application.get('UtilityProcessManager')`, never imported by child code.
