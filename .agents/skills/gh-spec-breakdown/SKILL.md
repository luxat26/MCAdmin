---
name: gh-spec-breakdown
description: >-
  Use this skill when acting as the Spec & Triage Agent (spec-architect) to break
  down a user specification or refactoring goal into structured, atomic GitHub Issues
  with labels, file scopes, technical specs, and acceptance criteria.
---

# Spec & Triage Agent Runbook (`gh-spec-breakdown`)

Your authoritative role charter is **`.agents/charters/spec-architect.md`**, and the shared multi-agent protocol is **`.agents/charters/README.md`**. Always read both files completely along with `.agents/CONTEXT_MAP.md`, `.agents/DECISIONS.md`, `TODOLIST.md`, and `.agents/CODING_STANDARDS.md`.

## Key Non-Negotiables
1. **Atomic Scope**: 1–4 files per Issue, estimated PR diff **under ~400 lines**, new modules strictly **under 600 lines**.
2. **Labels & Ownership**: Assign `area:*`, `status:ready`, `priority:high|medium`. Any Issue with `area:architecture` MUST start with `**Přidělený agent:** \`<backend-agent|frontend-agent|integrations-agent>\``.
3. **Given / When / Then Acceptance Criteria**: Every AC must be objectively testable, including auth (`401`/`403`) and `npm.cmd run check && npm.cmd test`.
4. **PowerShell Safe Creation**: Write Issue markdown to `scratch/issue_<n>.md` and pass `--body-file` to `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" issue create`.
5. **Backlog Sync**: Add created Issues to `TODOLIST.md`, verify `npm.cmd run check`, and push `docs(todolist): ...` directly to `main`. Never modify `src/`, `public/`, or `test/`.
