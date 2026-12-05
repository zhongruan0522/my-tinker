# Automation REPL

A persistent standard-JavaScript interface for conversation-owned Browser control. It is available independently of Code Mode. It does not expose Node modules, filesystem access, subprocesses, network fetch or timers.

## Ownership and dependencies

- `AutomationReplService` is a WhenReady lifecycle service depending on `UtilityProcessManager` and `BrowserSessionService`. Runtime adapters call it.
- Each `(conversation, owner)` has one independent utility process and QuickJS WASM context. The service serializes cells, permits one active run, caps sessions at 16, and disposes inactive sessions after 30 minutes.
- `beginRun(owner, runId, access, signal)` binds trusted identity and a live access callback. Its `AutomationRun` exposes `execute`, `reset`, and idempotent `finish`. The model cannot supply identity or permissions.
- Browser controllers belong to a run. Terminal/idle events finish it, abort admission, drain child calls and release leases; JS bindings remain for the next turn.
- Chat uses cancellable `acquireRun()` admission: sibling model responses wait until the active response releases its run, preserving exclusive control and the original capability ceiling. Completion/abort/error hooks cancel pending admission and release acquired runs. App shutdown stops the REPL before its dependencies.

## Guest API

The REPL calls the Browser domain service directly; it does not call atomic MCP tools or parse their display text. Existing external browser MCP consumers retain their adapter.

```js
var tab = await browser.getTab()
// Read the emitted documentation and initial state before the next cell.
await tab.goto('https://example.com')
await tab.getAXState()
```

Browser proxies keep their exact page binding despite user selection. `browser.listTabs()` enumerates only the conversation’s pages; `browser.getTab({ tabId })` acquires one and `browser.newTab(url)` creates an independent page. Scope remains the conversation’s browser pages.

Browser actions do not automatically capture AX state. Explicit observations return bounded full trees, so internal snapshots cannot consume a model-facing diff baseline. Native `tree.truncated` and output pagination remain separate. The JS return retains its display outline, but model output emits only structured nodes to avoid doubling the budget. Initial binding uses a smaller page to leave room for documentation; read one page per cell. Browser usage instructions are versioned in [Browser API](../../../../resources/skills/cherry-browser/references/api.md), emitted once per surface and available again through `documentation()`.

Observation text and images share an ID. Output retains newer complete image groups within four images / 16 MB of base64, explicitly marking omitted older images. Oversized text is reported as incomplete instead of silently sliced; each explicit Browser observation is independent of prior output. Ordinary JS errors retain bindings, while cancellation/crash/reset clears them. Errors preserve code/effect and do not replay actions.

Chat exposes `automation_repl` and `automation_repl_reset`.

## Context feedback

Each execute/reset result includes `structuredContent.replContext` and an assistant-only `REPL_CONTEXT` text block for transports that forward only content. The renderer omits that block from ordinary output. Screenshot observations, their metadata and image-budget notices are assistant-only; they remain in model-facing tool results without a user-facing count, preview or standalone message block. Ordinary text and capture errors remain visible. Intermediate screenshots therefore do not split tool groups or alter collapse behavior. Execute accepts an optional `title` for the tool card; existing records fall back to the translated default label.

The kernel owns the generation ID and binding inventory; the host adds a cell ID and reports cleared state after process cancellation/failure. Feedback distinguishes cells that never started, started but failed, completed, or were interrupted. `hostCallsStarted` counts attempted bridge calls, not successful actions or rollback guarantees.

Acorn extracts top-level lexical declarations. An execution-entry callback registers them only after declaration instantiation succeeds. QuickJS then supplies readability and primitive type metadata, so a failed initializer leaves an occupied but unreadable binding. Global properties use own-property descriptors; inspection does not read accessors or serialize values. `canRedeclare` for globals means a var-style declaration, not permission to repeat a lexical declaration. Block-local bindings and built-in globals are excluded. The list is bounded to 100 names and 12,000 serialized characters, with explicit truncation.

## Failure boundaries

QuickJS provides the guest language boundary; the utility process provides crash isolation and killable execution, not an OS sandbox. Only validated, allow-listed Browser host calls cross the boundary. Each call rechecks the active run, owner and capability, intersected with the capabilities granted at run start. Native SDK ownership, snapshot validity, global control settings and sticky user-stop remain enforced by their host services.

Cells have a 60-second execution deadline, a 32 MiB QuickJS allocation limit, 64,000-character source limit, 256,000-character bridge payload limit, and bounded text/image output. A timeout, cancel or process failure clears JS state and is reported explicitly. Side effects are never replayed. Unawaited host operations are drained before returning; cancellation closes admission and fences late RPC replies. Normal script errors preserve bindings; the model must observe state before deciding whether another action is appropriate.

## Skill delivery and API revisions

The bundled `cherry-browser` skill describes task routing and recovery. Its
`references/api.md` is also imported by the REPL, so installed references and
first-binding output share one source. Common execution rules live in
`skills/repl.md`. `documentation()` re-emits both common and surface instructions;
reset or a cleared kernel causes them to be delivered again on use.
User-owned and project-local skills are not rewritten or filtered by these names.

The existing builtin installer compares content hashes as well as app versions and
refreshes the installed copy and mirror. Changed API bootstrap code clears old JS
bindings before execution; the host releases previous leases and clears its document
cache. Installing a new main-process build requires restarting Cherry.

`structuredContent.execution` and the assistant-only `EXECUTION` block preserve up
to 64 recent action receipts/errors with an explicit omitted count. Failures include
operation, known target, code and effect; an observation failure does not erase a
preceding completed action. Kernel failure clears bindings and releases run control.

## Acceptance and remaining scope

Real Claude Sonnet 4.6 runs in Cherry have completed the Browser navigation task
(four cells). These runs establish the main flow, not all lifecycle or platform
behavior. CI contract tests are added but local test suites remain disabled at the
user's request.

Remaining acceptance: revoked access, target closure and output-budget recovery.

Tab management beyond the current conversation pane is not implemented: no tab
inventory, explicit selection, creation, closing or cross-browser control. It requires
BrowserSessionService ownership/lifecycle support before new REPL methods or skills
advertise it. The current interface intentionally exposes only `browser.getTab()`. Shell tabs are separate from the conversation browser pane; future tab management must first define how tabs belong to conversations and how that ownership appears in both surfaces.

The model also completed a Wikipedia search-box submission and result screenshot in
four cells with no tool errors. Output includes a cell-local observation sequence and
the preceding completed action when available.

Browser navigation keeps caller cancellation across guest replacement and binds
subsequent navigation commands to the new guest. The completed result explicitly
invalidates the old tab handle; the model must reacquire the returned tab ID with `browser.getTab({ tabId: result.tabId })`.

Initial tab observations blocked by a dialog still return the tab handle and dialog
metadata, allowing `handleDialog()` recovery. Result-formatting errors from guest
getters or `toJSON()` retain bindings; cancellation and runtime failure still clear them.
