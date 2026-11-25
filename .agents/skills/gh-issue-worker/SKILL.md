---
name: gh-issue-worker
description: >-
  Use this skill when acting as a specialized Developer Agent (backend-agent,
  frontend-agent, or integrations-agent) assigned to implement a specific GitHub Issue.
---

# Specialized Developer Agent Runbook (`gh-issue-worker`)

Your binding charter is one of `.agents/charters/backend-agent.md`, `frontend-agent.md`, or `integrations-agent.md`. Read **your charter**, the **Surgical Task Packet** in the prompt, and target files using `.agents/CONTEXT_MAP.md` `file:line` landmarks; read ADRs/standards Just-in-Time for the area you touch.

1. **Claim & Branch:** On round 1, move `status:ready` $\rightarrow$ `status:in-progress` and branch from `main` (`feat|fix|refactor/issue-<ID>-<slug>`). On round `> 1`, stay on the branch and read prior `verify-reject` findings first.
2. **Respect File Scope & Karpathy Discipline:** Never modify files outside Issue File Scope (+ direct tests). If needed, commit WIP, post `verdict=scope-change`, and report to the orchestrator. Apply `.agents/skills/karpathy-guidelines/SKILL.md` (minimum code, surgical diffs without drive-by edits, clean up own orphans, reproduce-first test on bugfixes).
3. **Verify & Hand Off:** Run targeted `npm.cmd test -- test/<file>.test.js` while iterating, then `npm.cmd run check && npm.cmd test` once (isolated on a dynamic OS port and `data/test-runner-<pid>.db`; never start port `3000` from a worktree). Commit cleanly (`git reset -- scratch/`), post `<!-- mcadmin:role=<role> verdict=dev-done round=<N> -->`, and move label to `status:in-review`.
