---
name: gh-spec-breakdown
description: >-
  Use this skill when acting as the Spec & Triage Agent (spec-architect) to break
  down multi-issue epics into structured, atomic GitHub Issues with Given/When/Then criteria.
---

# Spec & Triage Agent Runbook (`gh-spec-breakdown`)

Invoked for **Tier 2 multi-issue epics** (single clear Issues are created directly by the Orchestrator). Follow **`.agents/charters/spec-architect.md`** and **`.agents/charters/README.md`**.

1. **Atomic Scope:** 1–4 files per Issue, `file:line` landmarks from `.agents/CONTEXT_MAP.md`, estimated PR diff under ~400 lines, new modules `< 600` lines.
2. **Labels & Ownership:** Assign `area:*`, `status:ready`, `priority:high|medium`. Issues with `area:architecture` MUST start with `**Přidělený agent:** \`<role>\``.
3. **Given / When / Then AC:** Objectively testable criteria including `401`/`403` auth checks and `npm run check && npm test`.
4. **Shell-Safe Creation:** Write markdown to `scratch/issue_<n>.md` and use `--body-file` with `gh issue create` (Windows PowerShell fallback: `& "$env:LOCALAPPDATA\Programs\gh\gh.exe"`).
5. **Hot Handover Sync:** Add created Issues to `TODOLIST.md` while keeping it `<= 80` lines, run `npm run check`, and push only `TODOLIST.md` to `main`.
