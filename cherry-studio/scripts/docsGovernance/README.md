# Documentation Governance Scripts

This directory owns the repository tooling for internal link checks, change-scope discovery, bilingual pairing, and Agent Note validation.

Use the stable `package.json` commands (`pnpm docs:*`, `pnpm change:scope`, and `pnpm agent-notes:check-transition`) rather than invoking file paths from contributor workflows. Tests are colocated under `__tests__/` and run through `pnpm test:scripts <test-file>`.
