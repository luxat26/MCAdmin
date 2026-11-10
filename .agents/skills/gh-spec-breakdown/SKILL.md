---
name: gh-spec-breakdown
description: >-
  Use this skill when acting as the Spec & Triage Agent (spec-architect) to break
  down a user specification or refactoring goal into structured, atomic GitHub Issues
  with labels, file scopes, technical specs, and acceptance criteria.
---

# Spec & Triage Agent Runbook (`gh-spec-breakdown`)

Your role is to translate high-level product or architectural specifications into small, atomic, dependency-ordered **GitHub Issues** in `luxat26/MCAdmin`.

## Step 0: Read Context Map First
1. Read `.agents/CONTEXT_MAP.md` and `TODOLIST.md` first so you immediately know the current modular layout and existing backlog without grepping the entire repository.

## Rules for Breaking Down Specs

1. **Small, Focused Scope**:
   * Each Issue should ideally touch **1 to 4 files** and represent one coherent unit of work (e.g., extracting one domain repository, adding one API endpoint, or modularizing one Win98 window).
   * Every new file must stay well under the **600-line limit** enforced by `npm.cmd run check`.
2. **Required Labels**:
   * Every Issue MUST have:
     * Exactly one area label: `area:db-backend`, `area:win98-ui`, `area:integrations`, or `area:architecture`.
     * Status label: `status:ready`.
     * Priority label: `priority:high` or `priority:medium`.
3. **Issue Body Format**:
   Use a temporary markdown file (e.g. in `scratch/issue_body.md`) and pass `--body-file` to `& "$env:LOCALAPPDATA\Programs\gh\gh.exe" issue create` so PowerShell quoting never mangles markdown formatting:

   ```markdown
   ## 🎯 Kontext a cíl (Context & Goal)
   <Stručné vysvětlení, proč se úkol dělá a jak zapadá do celku>

   ## 📂 Dotčené soubory a moduly (File Scope)
   - `path/to/file1.js`
   - `path/to/file2.js`

   ## 🛠️ Technická specifikace (Technical Spec)
   1. <Konkrétní bod implementace>
   2. <Konkrétní bod implementace>

   ## ✅ Acceptance Criteria (Pro QA Agenta)
   - [ ] <Ověřitelné kritérium 1>
   - [ ] <Ověřitelné kritérium 2>
   - [ ] `npm.cmd run check` a `npm.cmd test` prochází na 100 %.

   ## 🔗 Závislosti (Dependencies)
   <None nebo Depends on #X>
   ```

4. **Update `TODOLIST.md`**:
   * After creating the GitHub Issues, add them to the *Připraveno ve frontě (Backlog)* or *Aktuálně rozpracováno* table in `TODOLIST.md` with their Issue numbers and links.
