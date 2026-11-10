---
name: gh-qa-review
description: >-
  Use this skill when acting as the QA & Test Agent (qa-agent) or the Code Review &
  Release Agent (review-agent) to verify Acceptance Criteria, write tests, open PRs,
  perform independent code reviews, and merge approved Pull Requests.
---

# QA & Code Review Agent Runbook (`gh-qa-review`)

This skill governs two distinct, context-isolated verification roles (`qa-agent` and `review-agent`) that ensure every GitHub Issue is objectively tested, documented, and reviewed before merging into `main`.

---

## Part A: QA & Test Agent (`qa-agent`)

1. **Inspect Context Map, Issue & Branch**:
   * Read `.agents/CONTEXT_MAP.md` first.
   * Read the Issue and Acceptance Criteria via `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" issue view <ID> --json number,title,body,labels,state`.
   * Inspect modified files on the current branch (`git status -s`, `git diff main`).

2. **Write / Expand Automated Tests**:
   * Add or update unit/integration tests in `test/*.test.js` (`node:test` + `node:assert/strict`) covering every Acceptance Criterion and edge cases (permissions, invalid inputs, rollback/migrations).
   * Update `.agents/CONTEXT_MAP.md` and `TODOLIST.md` if new modules or completed items were added in this Issue so they are included in the PR commit.
   * Ensure `scratch/` temporary files are not staged in Git.

3. **Run Full Verification Suite**:
   ```powershell
   npm.cmd run check
   npm.cmd test
   ```
   * If any test or Acceptance Criterion fails and cannot be fixed by test setup alone, post a `❌ QA Failed` report on Issue `#<ID>`, switch label back to `status:in-progress`, and report the failure to the orchestrator so the Dev agent can fix it.
   * When both commands exit with code `0` (100% pass rate), proceed to Step 4.

4. **Post QA Report & Open Pull Request**:
   * Write a structured **QA Verification Report** to `scratch/qa_comment_<ID>.md` listing the verified Acceptance Criteria and test results, and post it to the Issue:
     ```powershell
     $gh = "$env:LOCALAPPDATA\Programs\gh\gh.exe"
     & $gh issue comment <ID> --body-file scratch/qa_comment_<ID>.md
     ```
   * Stage, commit, push the branch, and open the Pull Request (`Closes #<ID>`):
     ```powershell
     git add -A
     git reset -- scratch/
     git commit -m "feat(#<ID>): <short summary>"
     git push -u origin <branch_name>
     & $gh pr create --title "feat(#<ID>): <short summary>" --body-file scratch/pr_body_<ID>.md
     & $gh issue edit <ID> --remove-label "status:qa-testing" --add-label "status:in-review"
     ```

---

## Part B: Code Review & Release Agent (`review-agent`)

1. **Independent Diff Inspection (Zero Prior Context)**:
   * Read `GEMINI.md`, `src/AGENTS.md`, `public/AGENTS.md`, and `.agents/CONTEXT_MAP.md`.
   * Run `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr view <PR_NUMBER> --json number,title,body,state` and `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr diff <PR_NUMBER>`.
   * Evaluate the diff strictly against our engineering standards:
     * Are all DB mutations wrapped in `tx()`?
     * Are column-level (`filterAllowedColumns`) and module permissions enforced?
     * Is XSS prevented (`escapeHtml`) and CSRF header (`X-Requested-With: fetch`) used?
     * Are all new modules under the 600-line guardrail limit?

2. **Post Review Comment & Merge (or Request Changes)**:
   * Write your review report to `scratch/review_comment_<PR_NUMBER>.md` and post it on the PR:
     ```powershell
     $gh = "$env:LOCALAPPDATA\Programs\gh\gh.exe"
     & $gh pr comment <PR_NUMBER> --body-file scratch/review_comment_<PR_NUMBER>.md
     ```
   * **If issues are found (`Changes Requested`)**:
     * Switch Issue `#<ID>` label from `status:in-review` back to `status:in-progress` and return the list of required fixes to the orchestrator so the Dev agent can fix them on the branch.
   * **If approved**:
     ```powershell
     & $gh pr merge <PR_NUMBER> --merge --delete-branch
     & $gh issue edit <ID> --remove-label "status:in-review"
     git checkout main
     git pull origin main
     ```
