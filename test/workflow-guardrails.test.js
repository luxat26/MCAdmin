import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();

describe('Multi-Agent GitHub Workflow & Guardrails Infrastructure', () => {
  it('verifies hierarchical AGENTS.md and GEMINI.md exist and are within size budget', () => {
    const ruleFiles = ['GEMINI.md', 'src/AGENTS.md', 'public/AGENTS.md'];
    for (const rel of ruleFiles) {
      const fullPath = path.join(ROOT, rel);
      assert.ok(fs.existsSync(fullPath), `Missing rule file: ${rel}`);
      const stat = fs.statSync(fullPath);
      assert.ok(stat.size > 100 && stat.size < 24000, `${rel} size (${stat.size}B) must be within 24KB cap`);
    }
  });

  it('verifies workspace agent skills (.agents/skills/*/SKILL.md) have valid frontmatter', () => {
    const expectedSkills = [
      'gh-autopilot-pipeline',
      'gh-spec-breakdown',
      'gh-issue-worker',
      'gh-qa-review'
    ];
    for (const skill of expectedSkills) {
      const skillPath = path.join(ROOT, '.agents', 'skills', skill, 'SKILL.md');
      assert.ok(fs.existsSync(skillPath), `Missing skill: ${skillPath}`);
      const content = fs.readFileSync(skillPath, 'utf8');
      assert.match(content, /^---\r?\nname:\s*\S+/m, `${skill}/SKILL.md missing frontmatter name`);
      assert.match(content, /description:/m, `${skill}/SKILL.md missing frontmatter description`);
    }
  });

  it('verifies GitHub CI workflow and Issue/PR templates exist', () => {
    const ghFiles = [
      '.github/workflows/ci.yml',
      '.github/ISSUE_TEMPLATE/agent_task.md',
      '.github/pull_request_template.md'
    ];
    for (const rel of ghFiles) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing GitHub workflow/template file: ${rel}`);
    }
  });

  it('runs scripts/check-codebase.js without errors', () => {
    const output = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'check-codebase.js')], {
      encoding: 'utf8'
    });
    assert.match(output, /passed syntax, version, and architectural guardrails/);
  });
});
