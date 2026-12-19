---
name: gh-qa-review
description: >-
  Use this skill when acting as the unified Verification Agent (verify-agent) to
  perform QA, test expansion, independent Code Review, and PR merge in a single pass.
---

# Unified Verification & Merge Runbook (`gh-qa-review`)

Follow **`.agents/charters/README.md`** and **`.agents/charters/verify-agent.md`** in a fresh isolated context:

1. **Strict Read-Only on Production Code:** Never edit `src/**` or `public/**`. Only modify `test/**`, `TODOLIST.md` (`<= 80` lines), `.agents/CONTEXT_MAP.md` (via `npm.cmd run map`), `CHANGELOG.md` (releases only), and `scratch/`.
2. **Single-Pass Audit + Test:** Inspect `git diff main`, verify AC + relevant ADRs (`tx()`, `deleted_registrations`, `req.perms.columns`, 4 layers, `< 600` lines, `apiFetch()`, `escapeHtml()`) + Karpathy diff hygiene (`.agents/skills/karpathy-guidelines/SKILL.md` — no drive-by refactors, no unrequested speculative bloat, no own orphaned imports), add missing tests (`try ... finally`, `401`/`403`), regenerate map, and run `npm.cmd run check && npm.cmd test` **once**.
3. **Verdict & Merge:** Classify findings (`blocker`, `major`, `minor`, `nit`; missing rules as `NORM_GAP`).
   * On any `blocker` / `major` / check failure: do NOT merge; post `<!-- mcadmin:role=verify-agent verdict=verify-reject round=<N> -->` (and move Tier 2 Issue `status:in-review` $\rightarrow$ `status:in-progress`). On environment failure, post `verify-env-failure` (`R` unchanged).
   * On pass: commit test/docs updates (`git reset -- scratch/`), push, open PR if needed (`Closes #<ID>` for Tier 2), post `verify-approve`, merge (`--merge --delete-branch --admin`; `--admin` bypasses the "Ochrana main" ruleset, owner only), and pull `main`.
   * **Contributor mode (`CLAUDE.md` §6, `gh` login ≠ `luxat26`):** after `verify-approve`, wait for green CI (`gh pr checks <PR> --watch --required`) and merge without `--admin` (`gh pr merge <PR> --merge --delete-branch --match-head-commit <SHA>`, SHA = `git rev-parse HEAD` after your own push, also stated in the `verify-approve` comment). Never merge a PR that touches files owned in `.github/CODEOWNERS` or adds an npm package — leave it to the owner.
