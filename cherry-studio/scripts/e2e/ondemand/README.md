# On-demand desktop QA

The on-demand controller runs one JSON plan or reviewed code scenario on the current Windows/macOS host. It reuses the [regression controller](../regression/README.md) for ref resolution, release installation, and owned-process lifecycle; it does not run regression phases.

## Running

The controller reads its request from environment variables and runs one command at a time through `pnpm exec tsx scripts/e2e/ondemand/run.ts <command>`: `resolve`, `initialize`, `release` for a tag run, `run`, then `finalize`, on a host that provides the selected platform. `QA_PLATFORM` selects `windows` or `macos`, `QA_MODE` selects `branch` or `tag`, and `QA_REF` selects the application under test.

```sh
QA_PLATFORM=windows QA_MODE=branch QA_REF=main QA_SPEC=smoke \
  pnpm exec tsx scripts/e2e/ondemand/run.ts run

QA_PLATFORM=windows QA_MODE=branch QA_REF=main QA_SPEC=provider-setup \
  QA_PLAN="$(cat tests/e2e/ondemand/plans/example.json)" \
  pnpm exec tsx scripts/e2e/ondemand/run.ts run

QA_PLATFORM=windows QA_MODE=branch QA_REF=main QA_PROFILE=authenticated QA_SPEC=smoke \
  pnpm exec tsx scripts/e2e/ondemand/run.ts run
```

With a plan, `spec` is only the report name and needs no matching file. Without a plan, `smoke` uses the bundled JSON; other names require a reviewed code scenario. Names must match `^[a-z0-9][a-z0-9-]{0,40}$`. The plan's **10,240 UTF-8 byte** limit is a tool policy. Use a reviewed scenario for longer flows. `QA_TIMEOUT_MINUTES` defaults to 45; branch runs require 15–360 minutes, tag runs 1–360. Branch dependencies and Electron preparation can take several minutes before the test starts.

## Plans and environment

A strict JSON object contains nonempty `steps`, optional `continueOnFailure` (default false), and optional `requiredTimezone` (IANA identifier). Unknown fields and verbs are errors. Available verbs and parameters:

| Verb | Parameters |
|---|---|
| `click` | `text` (exact visible text) |
| `clickRole` | `role`, `name` (exact accessible name) |
| `fill` | `selector`, `text` |
| `key` | `key` |
| `waitFor` | `selector`, optional `timeout` in milliseconds |
| `expectText` | `text`, optional `timeout` |
| `expectVisible` | `selector`, optional `timeout` |
| `screenshot` | optional `name` (same safe-name grammar as spec) |
| `sleep` | optional `ms`, default 1,000 |

Selectors must identify a single element for actions and `waitFor`. `expectVisible` and `expectText` check the first matching element; a hidden first match fails even if a later match is visible. `clickRole` accepts the roles enumerated in `plan.ts`. Actions/assertions default to 15 seconds; startup has a separate 120-second budget in both branch and tag modes. Branch preparation builds the application once; startup uses `electron-vite preview --skipBuild` to load that build. Default execution stops at the first failure and marks remaining steps `not_run`. `continueOnFailure: true` collects more assertion failures, but never turns a failed/incomplete run into a pass; lost application connections still stop execution.

The controller enforces zh-CN through Electron and Preference, reloads, and verifies a visible Chinese UI marker: an onboarding combobox named `语言` or the shell button named `启动台`. These accessible names depend on the application's `common.language` and `title.launchpad` translations; changes to those translations require updating the controller's markers. The language control works across all onboarding steps. A structural `data-ui` selector alone cannot establish that Chinese translations are displayed. Environment inspection is fixed controller code; plans cannot supply JavaScript, shell commands, or IPC routes. A release lacking the required interfaces fails explicitly.

The controller sets `TZ=Asia/Shanghai` for itself and the inherited application environment without changing the operating-system settings. The controller defaults an unset `TZ` to `Asia/Shanghai` before creating its report or launching the application, including when Git Bash drops it on Windows. An explicitly supplied timezone is preserved. Actual main-process and renderer timezones are still recorded. Ordinary plans do not fail because of timezone differences. `requiredTimezone` makes matching application main-process and renderer timezones mandatory; it verifies a dependency rather than selecting a timezone.

`QA_PROFILE` defaults to `clean`, preserves fresh onboarding, and requires no provider credentials. `authenticated` uses a separate isolated profile and configures repository-owned test providers through the application's DataApi before completing onboarding. It sets global defaults for chat and translation. Existing assistants keep their own model choices, so scenarios using a built-in assistant must select the configured test model. The profile does not log in to CherryIN or create knowledge-base content.

## Results

Results are written to the directory selected by `QA_OUT`, by default `report` inside the run directory. They include `results.json`, `results.md`, masked screenshots, and sanitized logs. Raw plans and profiles are not included. The exit code only reports success or failure; parse `results.json` for classification.

`schemaVersion: 1` fixes these top-level fields: `schemaVersion`, `status`, `exitCode`, `failureStage`, `errors`, `metadata`, `environment`, `timings`, `steps`, `artifacts`. Within version 1 only optional fields may be added; incompatible changes require a new version. `status` is `passed`, `failed`, or `interrupted`; steps use `passed`, `failed`, or `not_run`.

| Exit code | Classification |
|---|---|
| 0 | All required steps, reporting, and cleanup passed |
| 1 | UI action/assertion not satisfied |
| 2 | Input, preparation, environment, installation, driver, report, or cleanup failed |
| 3 | Application not ready or connection unavailable |
| null | Interrupted |

The priority for execution errors is `2 > 3 > 1 > 0`. Cleanup errors remain in `errors[]` but do not override an existing execution failure; cleanup failure alone returns 2. Categories identify execution stages, not confirmed product defects. `metadata` includes both SHAs and the target ref/mode/profile. `environment` includes runner/image versions, actual application version, locale, and timezones. Unavailable observations have a reason; application version is never inferred from a tag. `timings` separates preparation, readiness, and steps. Hard termination can prevent the report from being written; missing evidence cannot be counted as a pass. A handled interruption preserves a null classification; the final verdict process uses conventional termination status 130.

## Local verification

Run only explicitly selected tests under `scripts/e2e/ondemand/__tests__/` and affected regression consumers. Reviewed scenarios follow the testing rules in [`AGENTS.md`](../../../AGENTS.md#testing). Local unit checks do not establish desktop Windows/macOS or release acceptance.
