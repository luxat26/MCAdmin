---
name: gh-issue-worker
description: >-
  Use this skill when acting as a specialized Developer Agent (backend-agent,
  frontend-agent, or integrations-agent) assigned to implement a specific GitHub Issue.
---

# Specialized Developer Agent Runbook (`gh-issue-worker`)

Your role belongs to one of three binding charters in `.agents/charters/`:
- **`.agents/charters/backend-agent.md`** (`area:db-backend`)
- **`.agents/charters/frontend-agent.md`** (`area:win98-ui`)
- **`.agents/charters/integrations-agent.md`** (`area:integrations`)

Always read **`.agents/charters/README.md`** and **your specific charter** completely before touching any code.

## Key Shared Rules
1. **Claim & Branch**: On round 1, move label `status:ready` $\rightarrow$ `status:in-progress` and branch from up-to-date `main` (`feat/issue-<ID>-<slug>`). On round `> 1`, stay on the Issue branch and read prior QA/Review comments first.
2. **Respect File Scope**: Never modify files outside the Issue File Scope (+ direct tests). If more files are required, stop, commit WIP, post `verdict=scope-change`, and report to the orchestrator (`.agents/charters/README.md` §8).
3. **Verify & Commit**: Restart local server if `src/` changed, ensure `npm.cmd run check` and `npm.cmd test` pass 100%, commit cleanly (`git add -A; git reset -- scratch/`), post a comment starting with `<!-- mcadmin:role=<role> verdict=dev-done round=<N> -->` via `--body-file`, and set label `status:qa-testing`.
