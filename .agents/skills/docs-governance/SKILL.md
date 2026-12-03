---
name: docs-governance
description: Use when writing, restructuring, auditing, or reviewing Cherry Studio repository READMEs, JSDoc, comments, Agent instructions, or paired English/Chinese docs.
---

# Documentation Governance

Require an explicit scope. Read the applicable `AGENTS.md`, then the owning source or module README before judging prose.

## Place the fact

- Module-private behavior belongs beside the module.
- Durable rationale and rejected alternatives belong in Agent Notes.
- Standing agent orders belong in the narrowest applicable `AGENTS.md` and link their rationale.

Keep one home per fact. A module README owns its subject and does not copy the implementation detail of the code it describes.

## Inspect code impact

Run `pnpm change:scope --base <verified-ref>` and inspect the READMEs and comments beside the changed code against the changed behavior.

READMEs describe current reality. Preserve behavior, failure, timing, ownership, modality, exceptions, and consequences. Remove implementation narration, reasoning transcripts, review history, duplicated rationale, status inventories, and catalogs whose source or generator already owns them.

## Paired docs

For an in-scope pair, update the counterpart minimally and re-record only after semantic review. Use `translate-docs` for new pairs or batch translation.

## Validation

Documentation-only work runs `pnpm docs:check`. Script, hook, code-comment, or skill changes also run focused tests, `pnpm lint`, `pnpm test:lint`, and `git diff --check` as applicable.
