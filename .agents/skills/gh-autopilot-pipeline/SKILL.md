---
name: gh-autopilot-pipeline
description: >-
  Use this skill whenever the user provides a feature specification, architectural
  goal, or asks to develop/refactor features using the multi-agent GitHub workflow.
  Orchestrates the full autonomous pipeline (Spec -> GitHub Issues -> Specialized Dev
  Agent -> QA Agent -> Code Review Agent -> PR Merge & Release).
---

# Autonomous Multi-Agent GitHub Pipeline (`gh-autopilot-pipeline`)

This skill defines the **Variant C (Full Autopilot)** orchestration loop for `MCAdmin` (`luxat26/MCAdmin`). Both the **Primary Orchestrator** and **all Subagents** must strictly follow the engineering norms in `GEMINI.md`, `.agents/DECISIONS.md`, `.agents/CODING_STANDARDS.md`, `.agents/CONTEXT_MAP.md`, `src/AGENTS.md`, and `public/AGENTS.md`.

## 1. Mandatory Governance & Model Policy

1. **Read Living Memory First**:
   * Before planning or coding, always read `.agents/CONTEXT_MAP.md`, `.agents/DECISIONS.md`, `.agents/CODING_STANDARDS.md`, `TODOLIST.md`, and `CHANGELOG.md`.
2. **Model Allocation (`Model: "flash"` for All Workers)**:
   * **Primary Orchestrator**: Runs in the main chat window (user can toggle between Flash / Argon / Claude at any time).
   * **All Subagents (`spec-architect`, `backend-agent`, `frontend-agent`, `integrations-agent`, `qa-agent`, `review-agent`)**: MUST always be invoked with **`Model: "flash"`** (`invoke_subagent`).
3. **Zero-Context Contamination & Immediate Cleanup**:
   * **Never recycle subagents across steps or issues via `send_message`** (unless sending a follow-up fix to the same Dev agent on the same unmerged branch).
   * Always launch a **fresh instance** via `invoke_subagent` so `qa-agent` and `review-agent` evaluate the work with 100% objective, unbiased context.
   * Immediately after a subagent finishes its step, **terminate it (`manage_subagents` with `Action: "kill"`)** so no idle agents remain in memory.

## 2. Subagent Roster (`define_subagent` Definitions)

| Subagent `Name` | `Model` | Specialization & Responsibility |
| :--- | :--- | :--- |
| `spec-architect` | `flash` | Reads `.agents/CONTEXT_MAP.md`, `.agents/DECISIONS.md` & `.agents/CODING_STANDARDS.md`, breaks user Specs into atomic GitHub Issues via `gh issue create` (`area:*`, `status:ready`, `priority:*`), and adds them to `TODOLIST.md`. |
| `backend-agent` | `flash` | Handles `area:db-backend` & backend `area:architecture` issues. Enforces `src/AGENTS.md`, `.agents/CODING_STANDARDS.md`, and 4-layer architecture (ADR-004). |
| `frontend-agent` | `flash` | Handles `area:win98-ui` issues. Enforces `public/AGENTS.md`, `.agents/CODING_STANDARDS.md`, `adminState` store (ADR-005), `apiFetch`, and `escapeHtml`. |
| `integrations-agent` | `flash` | Handles `area:integrations` issues (`src/sheets.js`, `src/email.js`, `src/exporters.js`, `src/backup.js`). Enforces `src/AGENTS.md`, `.agents/CODING_STANDARDS.md` & ADR-002. |
| `qa-agent` | `flash` | Fresh context. Verifies Issue Acceptance Criteria, writes/updates `test/*.test.js` (with `try...finally` cleanup), updates `TODOLIST.md`, `.agents/CONTEXT_MAP.md` & `CHANGELOG.md`, runs `npm.cmd run check` and `npm.cmd test`, posts QA Report to the Issue, and opens the PR (`Closes #<id>`). |
| `review-agent` | `flash` | Fresh context. Inspects `gh pr diff <pr>` against `GEMINI.md`, `.agents/DECISIONS.md` & `.agents/CODING_STANDARDS.md`, posts a Code Review comment on the PR, and either returns `Changes Requested` (`status:in-progress`) to the Dev agent or merges the PR (`gh pr merge --merge --delete-branch`). |

## 3. End-to-End Autopilot Loop & Feedback Loop

1. **Spec Phase**: Invoke `spec-architect` (`Model: "flash"`) $\rightarrow$ creates GitHub Issues + updates `TODOLIST.md` $\rightarrow$ kill `spec-architect`.
2. **Per-Issue Loop (in Dependency Order)**:
   * **Step 2A (Dev)**: Invoke `backend-agent` / `frontend-agent` / `integrations-agent` (`Model: "flash"`) on branch `feat/issue-<ID>-<slug>` $\rightarrow$ implements code, runs `npm.cmd run check` & `npm.cmd test`, comments on Issue `#<ID>`, sets `status:qa-testing` $\rightarrow$ kill Dev subagent.
   * **Step 2B (QA)**: Invoke fresh `qa-agent` (`Model: "flash"`) $\rightarrow$ writes tests, updates `TODOLIST.md`, `.agents/CONTEXT_MAP.md` & `CHANGELOG.md`, runs checks/tests.
     * *If QA fails*: `qa-agent` comments failure details on Issue `#<ID>`, sets `status:in-progress` $\rightarrow$ Orchestrator invokes Dev subagent to fix $\rightarrow$ re-run fresh `qa-agent`.
     * *If QA passes*: `qa-agent` posts QA Verification Report on Issue `#<ID>`, pushes branch, creates PR (`Closes #<ID>`), sets `status:in-review` $\rightarrow$ kill `qa-agent`.
   * **Step 2C (Review & Merge)**: Invoke fresh `review-agent` (`Model: "flash"`) $\rightarrow$ inspects `gh pr diff` against `GEMINI.md`, `.agents/DECISIONS.md` & `.agents/CODING_STANDARDS.md`, posts Review Report on PR.
     * *If Review requests changes*: sets `status:in-progress` $\rightarrow$ Orchestrator invokes Dev subagent to fix $\rightarrow$ re-run QA & Review.
     * *If Review approves*: merges PR (`--merge --delete-branch`), removes `status:in-review`, pulls `main` $\rightarrow$ kill `review-agent`.
