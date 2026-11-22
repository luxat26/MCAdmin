---
name: karpathy-guidelines
description: >-
  Behavioral guidelines to reduce common LLM coding mistakes, adapted from
  multica-ai/andrej-karpathy-skills (MIT). Use when planning, writing, reviewing,
  or refactoring code in MCAdmin to surface assumptions, avoid overcomplication,
  make surgical diffs (especially in legacy monoliths), and loop on verifiable criteria.
license: MIT
---

# Karpathy Guidelines (MCAdmin Adaptation)

Behavioral guidelines to reduce common LLM coding mistakes, derived from [Andrej Karpathy's observations](https://x.com/karpathy/status/2015883857489522876) and [`multica-ai/andrej-karpathy-skills`](https://github.com/multica-ai/andrej-karpathy-skills) (MIT).

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks (simple typo fixes, obvious one-liners), use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```text
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

## 5. MCAdmin Project Mapping

- **Never simplify away invariants:** `.agents/DECISIONS.md` (`ADR-001`–`009`) always takes precedence over *Simplicity First* (`tx()` with `BEGIN IMMEDIATE`, `deleted_registrations` tombstones, server-side `req.perms.columns`, 4-layer boundaries, `apiFetch()`, `escapeHtml()`).
- **Legacy monolith hygiene:** When editing `public/js/admin.js`, `public/js/form.js`, `src/routes/admin.js`, or `src/sheets.js`, keep diffs strictly surgical around the `file:line` landmarks from `.agents/CONTEXT_MAP.md`.
- **Fast verification loop:** Reproduce bugs first via targeted `npm.cmd test -- test/<suite>.test.js`, then run `npm.cmd run check && npm.cmd test` once before handoff.
