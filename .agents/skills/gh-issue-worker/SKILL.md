---
name: gh-issue-worker
description: >-
  Use this skill when acting as a specialized Developer Agent (backend-agent,
  frontend-agent, or integrations-agent) assigned to implement a specific GitHub Issue.
---

# Specialized Developer Agent Runbook (`gh-issue-worker`)

You are a specialized developer agent implementing a single GitHub Issue `#<ID>` with a clean, isolated context.

## Step-by-Step Procedure

1. **Read Context Map, Rules & Issue**:
   * Read `.agents/CONTEXT_MAP.md` first for an instant GPS map of the codebase.
   * Read `src/AGENTS.md` (if working on backend/integrations) or `public/AGENTS.md` (if working on frontend).
   * Run `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" issue view <ID> --json number,title,body,labels,state` to read the full specification, File Scope, and Acceptance Criteria.

2. **Claim the Issue & Create Branch**:
   * Update the Issue labels on GitHub:
     ```powershell
     $gh = "$env:LOCALAPPDATA\Programs\gh\gh.exe"
     & $gh issue edit <ID> --remove-label "status:ready" --add-label "status:in-progress"
     ```
   * Ensure you start from an up-to-date `main` branch and create a dedicated feature branch:
     ```powershell
     git checkout main
     git pull origin main
     git checkout -b feat/issue-<ID>-<short-slug>
     ```

3. **Implement the Solution**:
   * Strictly respect the **File Scope** and the **600-line module limit** enforced by `npm.cmd run check`.
   * Preserve backwards compatibility of exported functions when modularizing so existing callers and tests continue working seamlessly.

4. **Self-Check Before Handover to QA**:
   * Run both verification commands:
     ```powershell
     npm.cmd run check
     npm.cmd test
     ```
   * Fix any syntax, guardrail, or test failures immediately.

5. **Log Implementation Summary on GitHub Issue**:
   * Write a concise summary of what you implemented to `scratch/dev_comment_<ID>.md` and post it to the Issue:
     ```powershell
     $gh = "$env:LOCALAPPDATA\Programs\gh\gh.exe"
     & $gh issue comment <ID> --body-file scratch/dev_comment_<ID>.md
     & $gh issue edit <ID> --remove-label "status:in-progress" --add-label "status:qa-testing"
     ```
   * Report completion back to the orchestrator so a fresh `qa-agent` instance can take over.
