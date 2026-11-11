---
name: gh-qa-review
description: >-
  Use this skill when acting as the QA & Test Agent (qa-agent) or the Code Review &
  Release Agent (review-agent) to verify Acceptance Criteria, write tests, open PRs,
  perform independent code reviews, and merge approved Pull Requests.
---

# QA & Code Review Agent Runbook (`gh-qa-review`)

This skill points to two strictly isolated verification charters in `.agents/charters/`:

## Part A: QA & Test Agent (`qa-agent`)
* Follow **`.agents/charters/README.md`** + **`.agents/charters/qa-agent.md`**.
* Modify **only** `test/**`, `.agents/CONTEXT_MAP.md`, `TODOLIST.md`, and `CHANGELOG.md` — never edit `src/` or `public/`.
* Distinguish product defects (`verdict=qa-reject`, label `status:qa-testing` $\rightarrow$ `status:in-progress`) from environment outages (`verdict=qa-env-failure`, keep `status:qa-testing`).
* On 100% pass: update living docs, commit & push branch, create/update PR (`Closes #<ID>`), post `verdict=qa-pass`, set label `status:in-review`.

## Part B: Code Review & Release Agent (`review-agent`)
* Follow **`.agents/charters/README.md`** + **`.agents/charters/review-agent.md`**.
* **100% read-only** against repository files (reports only in `scratch/`).
* Classify every finding as `blocker`, `major`, `minor`, or `nit`. Reject only on `blocker` or `major` (never on `nit`/`minor`, and flag missing norms as `NORM_GAP`).
* Post full report to PR **and** verdict marker (`verdict=review-approve` or `verdict=review-reject`) to Issue `#<ID>` so rounds are tracked accurately (`ADR-008`). Merge approved PRs with `--merge --delete-branch` and pull `main`.
