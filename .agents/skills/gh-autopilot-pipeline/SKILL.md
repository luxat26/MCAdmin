---
name: gh-autopilot-pipeline
description: >-
  Use this skill whenever the user provides a feature specification, architectural
  goal, or asks to develop/refactor features using the multi-agent GitHub workflow.
  Orchestrates the full autonomous pipeline (Spec -> GitHub Issues -> Specialized Dev
  Agent -> QA Agent -> Code Review Agent -> PR Merge & Release).
---

# Autonomous Multi-Agent GitHub Pipeline (`gh-autopilot-pipeline`)

This skill defines the **Variant C (Full Autopilot)** orchestration loop for `MCAdmin` (`luxat26/MCAdmin`).
The authoritative role rules live in **`.agents/charters/`** (`README.md` + `orchestrator.md` + individual role charters).

## 1. Mandatory Charter & Model Policy

1. **Follow Role Charters (SSOT)**:
   * Shared protocol, bootstrap template, labels, comment markers, 3-round loop limit, and escalation rules live in `.agents/charters/README.md`.
   * The orchestrator's exact step-by-step runbook lives in `.agents/charters/orchestrator.md`.
2. **Model Allocation (`Model: "inherit"` $\rightarrow$ Gemini 4 Hydrogen)**:
   * **Primary Orchestrator**: Runs in the main chat window (recommended **Gemini 4 Hydrogen Medium** for routine sprints; **High** for complex architecture/security).
   * **All Subagents (`spec-architect`, `backend-agent`, `frontend-agent`, `integrations-agent`, `qa-agent`, `review-agent`)**: MUST always be defined via the §3 template in `.agents/charters/README.md` and invoked with **`Model: "inherit"`** when the primary window runs **Gemini 4 Hydrogen**. **Argon Guardrail:** if the user switches the primary window to **Argon** (or any non-Hydrogen model), the orchestrator MUST NOT invoke subagents with `"inherit"` without explicit approval — fall back to **`Model: "flash"`** (or ask first).
3. **Zero-Context Isolation & Cleanup**:
   * Always launch a **fresh instance** via `invoke_subagent` so `qa-agent` and `review-agent` evaluate objectively with zero prior context.
   * Immediately terminate finished subagents with `manage_subagents` (`Action: "kill"`).

## 2. Subagent Roster & Routing

| Subagent `Name` | Charter | `Model` | Assigned Labels |
| :--- | :--- | :--- | :--- |
| `spec-architect` | `.agents/charters/spec-architect.md` | `inherit` | Spec $\rightarrow$ Issues |
| `backend-agent` | `.agents/charters/backend-agent.md` | `inherit` | `area:db-backend` (or `**Přidělený agent:**`) |
| `frontend-agent` | `.agents/charters/frontend-agent.md` | `inherit` | `area:win98-ui` (or `**Přidělený agent:**`) |
| `integrations-agent` | `.agents/charters/integrations-agent.md` | `inherit` | `area:integrations` (or `**Přidělený agent:**`) |
| `qa-agent` | `.agents/charters/qa-agent.md` | `inherit` | Every Issue (`status:qa-testing`) |
| `review-agent` | `.agents/charters/review-agent.md` | `inherit` | Every PR (`status:in-review`) |

## 3. Autopilot Loop & Limits (ADR-007, ADR-008)

1. **Bootstrap**: Ensure all 6 subagents are registered with `define_subagent` using `.agents/charters/README.md` §3.
2. **Spec Phase**: Invoke `spec-architect` (`Model: "inherit"`) $\rightarrow$ `kill`.
3. **Per-Issue Loop (in Dependency Order)**:
   * **Dev (`round = 1..N`)**: Invoke fresh Dev subagent (`Model: "inherit"`) $\rightarrow$ `kill`. Handle `scope-change` or `escalation` if returned.
   * **Server Restart (§10 README)**: Restart local Node server on port `3000` (never kill tunnel `task-1463`) before QA.
   * **QA**: Invoke fresh `qa-agent` (`Model: "inherit"`) $\rightarrow$ `kill`.
     * On `qa-env-failure`: fix environment and retry QA (does not count toward repair limit).
     * On `qa-reject`: count total `verdict=(qa|review)-reject` comments on the Issue (`R`). If `R >= 4`, label `status:blocked`, post `escalation` (`LOOP_LIMIT`), and escalate to user; else invoke Dev round `R + 1`.
   * **Review & Merge**: Ensure current server runs and invoke fresh `review-agent` (`Model: "inherit"`) $\rightarrow$ `kill`.
     * On `review-reject`: count `R`; if `R >= 4`, escalate; else invoke Dev round `R + 1` $\rightarrow$ QA $\rightarrow$ Review.
     * On `review-approve`: verify `main` is pulled and advance to next Issue or Release.
