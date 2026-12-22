---
name: gh-autopilot-pipeline
description: >-
  Use this skill whenever the user provides a feature specification, architectural
  goal, or asks to develop/refactor features using the Lean Autopilot v3 workflow
  (Tier 1 Fast Track or Tier 2 Full Pipeline with unified verify-agent & Handover Gate).
---

# Lean Autopilot v3 Pipeline (`gh-autopilot-pipeline`)

Authoritative rules live in `.agents/charters/README.md` and `.agents/charters/orchestrator.md`.

## 1. Adaptive 2-Tier Routing
* **Think Before Coding (`karpathy-guidelines`):** Before routing/coding, surface assumptions, ambiguities, and simpler alternatives rather than guessing silently.
* **Tier 1 (`Fast Track`):** 1–3 files, UI/CSS tweak, text/copy fix, clear bugfix without DB migrations or Auth/RBAC risk.
  * No GitHub Issue → branch (`fix/<slug>`, `ui/<slug>`) → direct implementation → PR with checklist → 1 fresh **`verify-agent`** (`Model: "flash"`).
* **Tier 2 (`Full Pipeline`):** new features, DB migrations, Auth/RBAC, multi-file epics.
  * GitHub Issue (`spec-architect` for multi-issue epics only; 1 clear Issue created directly by Orchestrator) → Dev subagent → 1 fresh **`verify-agent`** → Merge (`ADR-008`, max 3 repair rounds).

* **Contributor mode (`CLAUDE.md` §6, `gh` login ≠ `luxat26`):** work comes from `status:ready` Issues, the `TODOLIST.md` queue or production tickets; new features only as `proposal` Issues; the dev agent never merges — a fresh `verify-agent` merges after `verify-approve` and green CI, except PRs touching files owned in `.github/CODEOWNERS` or adding an npm package, which the owner merges (`TODOLIST.md` updated in that PR).

## 2. Lazy Bootstrap, Model Policy & Surgical Task Packet
* **Lazy Bootstrap:** Register via `define_subagent` (`.agents/charters/README.md` §3) **only** the 1–2 roles needed for the current task.
* **Tier-Based Models:** Routine Dev & Tier 1 `verify-agent` run on `Model: "flash"`. DB/Auth/Security `verify-agent` & complex architecture Dev run on `Model: "inherit"` / `"pro"`.
* **Argon Guardrail:** If the main chat window runs on **Argon** (or a non-Hydrogen model), NEVER invoke subagents with `"inherit"` without explicit user approval — fall back to `Model: "flash"`.
* **Surgical Task Packet:** Pass exact goal, `file:line` landmarks from `.agents/CONTEXT_MAP.md`, AC checklist, and only 2–3 relevant ADRs in the prompt; `kill` subagents immediately after each step.

## 3. Isolated Tests, Worktrees & Handover Gate (`Merge -> New Chat`)
* `npm test` runs isolated on a dynamic free OS port (`listen(0)` / `TEST_PORT` override) with PID-isolated `data/test-runner-<pid>.db` and compact output (`--verbose` for full spec). Use `npm run find -- <query>` to locate definitions/references and targeted `npm test -- test/<file>.test.js` during dev (Windows PowerShell: `npm.cmd`).
* **Worktree Rule:** Port `3000` belongs exclusively to the primary `MC` workspace on `main` (subagents/worktrees must NEVER start or restart it); remove temporary worktrees and merged local branches immediately after merge/`kill`.
* **Handover Gate:** After merge, ensure clean `main` and `git worktree list`, up-to-date `TODOLIST.md` (`<= 80` lines) + `CONTEXT_MAP.md` (`npm run map`), `npm run check`, 1× port-3000 restart only if `src/`/`public/` changed (never kill tunnel `task-1463`), empty `manage_subagents` list, and end with `🟢 Handover hotov – můžeš bezpečně otevřít nový chat`.
