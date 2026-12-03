---
name: gh-create-issue
description: Use when user wants to create a GitHub issue for the current repository. Use the Engineering Task reference for internal engineering work.
---

# GitHub Create Issue

Use this skill when the user requests to create an issue.

## Workflow

### Step 1: Determine Issue Type

Analyze the user's request to determine the issue type:
- If the user describes a problem, error, crash, or something not working -> Bug Report
- If the user requests a new feature, enhancement, or additional support -> Feature Request
- If the user is asking a question or needs help with something -> Questions & Discussion
- If the user describes engineering work with no user-facing behavior change (a follow-up deferred from a pull request, technical debt, refactoring, tooling or CI work) -> Engineering Task
- Otherwise -> Others

Engineering Task is a format kept inside this skill and is not offered to regular users. Only select it when the request clearly describes internal engineering work.

**If unclear**, ask the user which type to use. Do not default to "Others" on your own.

#### Eligibility Check (Engineering Task only)

Engineering Task is meant for maintainers and collaborators with write access. This is a request,
not an access control — nothing prevents anyone from calling `gh issue create` directly, and this
skill does not try to. The check below is here so that a contributor without write access learns
that early and gets pointed somewhere more useful.

Before collecting any information, read the authenticated user's permission level:

```bash
repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
user="$(gh api user --jq .login)"
permission="$(gh api "repos/$repo/collaborators/$user/permission" --jq .permission 2>/dev/null)"
case "$permission" in
  admin | write) echo "eligible" ;;
  *) echo "not eligible" ;;
esac
```

Only `admin` and `write` are eligible (`maintain` reports as `write`). Always compare the returned
value: on a public repository this endpoint answers `read` for any user, including one who is not a
collaborator at all, so a successful call proves nothing on its own. Do not use
`repos/{owner}/{repo}/collaborators/{user}` here — it answers `204` for `read`- and `triage`-only
collaborators, who are not the intended audience for this template.

If the result is anything else, do not use this format. Explain that it is meant for maintainers
with write access, politely ask the contributor to use a public issue type instead, and
offer to help them file it there — their report is welcome, just not under this format. Do not
quietly switch types while keeping the Engineering Task labels or issue type.

### Step 2: Read the Engineering Task Reference

For Engineering Task, read [references/engineering-task.md](references/engineering-task.md) — it carries the title prefix, labels, issue type, and body structure. The other types have no prescribed format.

### Step 3: Collect Information

Based on the selected type, ask the user for the information needed to act on the issue only. For Engineering Task, follow the reference's required sections.

### Step 4: Build and Preview Issue Content

Create a temp file and write the issue content:
- Use `issue_body_file="$(mktemp /tmp/gh-issue-body-XXXXXX).md"`
- Write a clear title; for Engineering Task, use the exact title prefix from the reference.
- Fill content with the collected information; for Engineering Task, follow the reference's body structure and section order.
- For Engineering Task, apply labels exactly as defined by the reference, and keep all labels when there are multiple labels.
- For Engineering Task, apply the issue type exactly as defined by the reference.
- For the other types, do not add labels or an issue type on your own.

Preview the temp file content. **Show the file path** (e.g., `/tmp/gh-issue-body-XXXXXX.md`) and ask for confirmation before creating. **Skip this step if the user explicitly indicates no preview/confirmation is needed** (for example, automation workflows).

### Step 5: Create Issue

Use `gh issue create` command to create the issue.

Use a unique temp file for the body:

```bash
issue_body_file="$(mktemp /tmp/gh-issue-body-XXXXXX).md"
cat > "$issue_body_file" <<'EOF'
...issue body built from the collected information...
EOF
```

Create the issue:

```bash
gh issue create --title "<title>" --body-file "$issue_body_file"
```

For Engineering Task, pass the metadata from the reference. `--body-file` does not carry the issue type over on its own, so omitting `--type` leaves the issue untyped:

```bash
gh issue create --title "<title_with_reference_prefix>" --body-file "$issue_body_file" --label "<label_1_from_reference>" --label "<label_2_from_reference>" --type "<type_from_reference>"
```

Use the `--web` flag to open the creation page in browser when complex formatting is needed:

```bash
gh issue create --web
```

Clean up the temp file after creation:

```bash
rm -f "$issue_body_file"
```

## Notes

- Must read `references/engineering-task.md` for Engineering Task to ensure following the correct format.
- Treat the reference file as the only source of truth. Do not hardcode its title prefix, labels, or issue type in this skill.
- Title must be clear and concise, avoid vague terms like "a suggestion" or "stuck".
- Provide as much detail as possible to help developers understand and resolve the issue.
- If user doesn't specify an issue type, ask them to choose one first.
