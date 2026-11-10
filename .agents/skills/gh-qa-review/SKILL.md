---
name: gh-qa-review
description: >-
  Use this skill when acting as the QA & Test Agent (qa-agent) or the Code Review &
  Release Agent (review-agent) to verify Acceptance Criteria, write tests, open PRs,
  perform independent code reviews, and merge approved Pull Requests.
---

# QA & Code Review Agent Runbook (`gh-qa-review`)

This skill governs two distinct verification roles that ensure every GitHub Issue is thoroughly tested, documented, and reviewed before merging into `main`.

---

## Part A: QA & Test Agent (`qa-agent`)

1. **Inspect Issue & Branch**:
   * Read the Issue and Acceptance Criteria via `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" issue view <ID>`.
   * Inspect modified files on the current branch (`git status -s`, `git diff main`).

2. **Write / Expand Automated Tests**:
   * Add or update unit/integration tests in `test/*.test.js` (`node:test` + `node:assert/strict`) covering every Acceptance Criterion and edge cases (permissions, invalid inputs, rollback/migrations).
   * Ensure `scratch/` temporary files are not staged in Git.

3. **Run Full Verification Suite**:
   ```powershell
   npm.cmd run check
   npm.cmd test
   ```
   Both commands must exit with code `0` (100% pass rate).

4. **Post QA Report & Open Pull Request**:
   * Write a structured **QA Verification Report** to `scratch/qa_comment.md` listing the verified Acceptance Criteria and test results, and post it to the Issue:
     ```powershell
     $gh = "$env:LOCALAPPDATA\Programs\gh\gh.exe"
     & $gh issue comment <ID> --body-file scratch/qa_comment.md
     ```
   * Stage, commit, push the branch, and open the Pull Request (`Closes #<ID>`):
     ```powershell
     git add -A
     git reset -- scratch/
     git commit -m "feat(#<ID>): <short summary>"
     git push -u origin <branch_name>
     & $gh pr create --title "feat(#<ID>): <short summary>" --body-file scratch/pr_body.md
     & $gh issue edit <ID> --remove-label "status:qa-testing" --add-label "status:in-review"
     ```

---

## Part B: Code Review & Release Agent (`review-agent`)

1. **Independent Diff Inspection**:
   * Run `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr view <PR_NUMBER>` and `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr diff <PR_NUMBER>`.
   * Evaluate the diff strictly against `GEMINI.md`, `src/AGENTS.md`, and `public/AGENTS.md`:
     * Are all DB mutations wrapped in `tx()`?
     * Are column-level (`filterAllowedColumns`) and module permissions enforced?
     * Is XSS prevented (`escapeHtml`) and CSRF header (`X-Requested-With: fetch`) used?
     * Are new modules under the 600-line guardrail limit?

2. **Post Review Comment & Merge (or Request Changes)**:
   * Write your review report to `scratch/review_comment.md` and post it on the PR:
     ```powershell
     $gh = "$env:LOCALAPPDATA\Programs\gh\gh.exe"
     & $gh pr comment <PR_NUMBER> --body-file scratch/review_comment.md
     ```
   * If approved:
     ```powershell
     & $gh pr edit <PR_NUMBER> --remove-label "status:in-review"
     & $gh pr merge <PR_NUMBER> --merge --delete-branch
     git checkout main
     git pull origin main
     ```
   * Note: Merging a PR with `Closes #<ID>` in its body automatically closes the linked GitHub Issue! If the Issue remains open or still has `status:*` labels, remove the temporary status label:
     ```powershell
     & $gh issue edit <ID> --remove-label "status:in-review"
     ```
