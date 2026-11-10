---
name: gh-autopilot-pipeline
description: >-
  Use this skill whenever the user provides a feature specification, architectural
  goal, or asks to develop/refactor features using the multi-agent GitHub workflow.
  Orchestrates the full autonomous pipeline (Spec -> GitHub Issues -> Specialized Dev
  Agent -> QA Agent -> Code Review Agent -> PR Merge & Release).
---

# Autonomous Multi-Agent GitHub Pipeline (`gh-autopilot-pipeline`)

This skill defines the **Variant C (Full Autopilot)** orchestration loop for `MCAdmin` (`luxat26/MCAdmin`). Every change leaves a clear, human-readable audit trail in GitHub Issues and Pull Requests.

## 1. Subagent Roster (`define_subagent` Definitions)

Before delegating tasks in a conversation, register the needed specialized subagent types using `define_subagent`:

| Subagent `Name` | `EnableWriteTools` | Specialization & Responsibility |
| :--- | :--- | :--- |
| `spec-architect` | `true` | Reads codebase structure, breaks user Specs into atomic GitHub Issues via `gh issue create` with labels (`area:*`, `status:ready`, `priority:*`), file scope, and Acceptance Criteria. |
| `backend-agent` | `true` | Handles `area:db-backend` & `area:architecture` issues. Works on `src/db*`, `src/routes*`, `src/auth.js`, `src/validate.js`, `src/stats.js`. Enforces `src/AGENTS.md`. |
| `frontend-agent` | `true` | Handles `area:win98-ui` issues. Works on `public/js/*`, `public/*.html`, `public/css/*`. Enforces `public/AGENTS.md`. |
| `integrations-agent` | `true` | Handles `area:integrations` issues. Works on `src/sheets.js`, `src/email.js`, `src/exporters.js`, `src/backup.js`. Enforces `src/AGENTS.md`. |
| `qa-agent` | `true` | Verifies implementation against the GitHub Issue's Acceptance Criteria, writes/updates `test/*.test.js`, runs `npm.cmd run check` and `npm.cmd test`, posts QA Report to the Issue, and opens the PR (`Closes #<id>`). |
| `review-agent` | `true` | Runs with a **clean context** to inspect `gh pr diff <pr>`, checks compliance with `GEMINI.md`, posts a structured Code Review comment on the PR, and merges it (`gh pr merge --merge --delete-branch`). |

## 2. End-to-End Autopilot Execution Flow

### Step 1: Specification & Triage (`spec-architect`)
1. Follow [.agents/skills/gh-spec-breakdown/SKILL.md](../gh-spec-breakdown/SKILL.md).
2. Create atomic GitHub Issues (`gh issue create`) in dependency order.
3. Return the ordered list of Issue numbers (`#ID`), titles, labels, and dependencies.

### Step 2: Issue Execution Loop (Per Issue in Dependency Order)
For each Issue `#ID`:
1. **Dev Phase (`backend-agent` / `frontend-agent` / `integrations-agent`)**:
   * Invoke the matching specialized Dev subagent (following [.agents/skills/gh-issue-worker/SKILL.md](../gh-issue-worker/SKILL.md)).
   * Dev agent switches Issue label to `status:in-progress`, creates branch `feat/issue-<ID>-<slug>` from up-to-date `main`, implements the changes within the allowed File Scope, posts an **Implementation Summary** comment on Issue `#ID`, and switches label to `status:qa-testing`.
2. **QA & Test Phase (`qa-agent`)**:
   * Invoke `qa-agent` (following [.agents/skills/gh-qa-review/SKILL.md](../gh-qa-review/SKILL.md)).
   * QA agent reads Issue `#ID` Acceptance Criteria, adds/updates automated tests in `test/*.test.js`, runs `npm.cmd run check` and `npm.cmd test`, posts a **QA Verification Report** comment on Issue `#ID`, pushes the branch, opens a Pull Request (`Closes #<ID>`), and sets label `status:in-review`.
3. **Code Review & Merge Phase (`review-agent`)**:
   * Invoke `review-agent` (following [.agents/skills/gh-qa-review/SKILL.md](../gh-qa-review/SKILL.md)).
   * Review agent inspects `gh pr diff <PR_NUMBER>`, verifies all security/architecture rules from `GEMINI.md`, posts a **Code Review Report** comment on the PR, and if approved, merges the PR (`gh pr merge <PR_NUMBER> --merge --delete-branch`) and pulls `main`.
   * If `review-agent` requests changes, route the feedback back to the Dev agent on the same branch until `review-agent` approves.

### Step 3: Milestone / Release Wrap-up
* Once all Issues in the batch/spec are merged into `main`, verify `npm.cmd run check` and `npm.cmd test` on `main`, restart the local Node server daemon if backend files changed, and present a clean summary table of completed Issues and PR links to the user.
