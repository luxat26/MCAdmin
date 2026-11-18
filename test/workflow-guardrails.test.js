import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { adminState, updateAdminState, resetViewSelectionState } from '../public/js/admin/core/index.js';
import { config } from '../src/config.js';

const ROOT = process.cwd();
const CHARTER_ROLES = [
  'orchestrator',
  'spec-architect',
  'backend-agent',
  'frontend-agent',
  'integrations-agent',
  'qa-agent',
  'review-agent'
];

describe('Multi-Agent GitHub Workflow, Engineering Norms & Anti-Drift Guardrails', () => {
  it('verifies governance docs, ADRs (ADR-001..ADR-008), CODING_STANDARDS.md, and Role Charters exist within size budget', () => {
    const governanceFiles = [
      'GEMINI.md',
      'TODOLIST.md',
      'CHANGELOG.md',
      '.agents/CONTEXT_MAP.md',
      '.agents/DECISIONS.md',
      '.agents/CODING_STANDARDS.md',
      '.agents/charters/README.md',
      ...CHARTER_ROLES.map((role) => `.agents/charters/${role}.md`),
      'src/AGENTS.md',
      'public/AGENTS.md'
    ];
    for (const rel of governanceFiles) {
      const fullPath = path.join(ROOT, rel);
      assert.ok(fs.existsSync(fullPath), `Missing governance/memory/charter file: ${rel}`);
      const stat = fs.statSync(fullPath);
      assert.ok(stat.size > 100 && stat.size < 24000, `${rel} size (${stat.size}B) must be within 24KB cap`);
    }

    const decisions = fs.readFileSync(path.join(ROOT, '.agents/DECISIONS.md'), 'utf8');
    for (const adr of ['ADR-001', 'ADR-002', 'ADR-003', 'ADR-004', 'ADR-005', 'ADR-006', 'ADR-007', 'ADR-008']) {
      assert.ok(decisions.includes(adr), `.agents/DECISIONS.md must document ${adr}`);
    }

    const codingStandards = fs.readFileSync(path.join(ROOT, '.agents/CODING_STANDARDS.md'), 'utf8');
    assert.ok(codingStandards.includes('Handover Runbook'), '.agents/CODING_STANDARDS.md must include Handover Runbook');
    assert.ok(codingStandards.includes('Přechodové pravidlo pro starší názvy v `src/db.js`'), '.agents/CODING_STANDARDS.md must document legacy alias rule');
  });

  it('verifies Role Charter protocol: 3-round loop limit, verdict markers, and review severity classes', () => {
    const charterReadme = fs.readFileSync(path.join(ROOT, '.agents/charters/README.md'), 'utf8');
    assert.ok(charterReadme.includes('verdict=(qa|review)-reject'), 'charters/README.md must count rejection markers on Issues');
    assert.ok(charterReadme.includes('status:blocked'), 'charters/README.md must document status:blocked escalation');
    assert.ok(charterReadme.includes('qa-env-failure'), 'charters/README.md must separate env failures from product rejects');

    const reviewCharter = fs.readFileSync(path.join(ROOT, '.agents/charters/review-agent.md'), 'utf8');
    for (const sev of ['blocker', 'major', 'minor', 'nit']) {
      assert.ok(reviewCharter.includes(sev), `review-agent.md must define finding severity "${sev}"`);
    }
  });

  it('verifies workspace agent skills (.agents/skills/*/SKILL.md) have valid frontmatter and inherit (Hydrogen) model policy', () => {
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

    const autopilotContent = fs.readFileSync(
      path.join(ROOT, '.agents/skills/gh-autopilot-pipeline/SKILL.md'),
      'utf8'
    );
    assert.ok(autopilotContent.includes('Model: "inherit"'), 'Autopilot skill must enforce Model: "inherit" for workers');
    assert.ok(autopilotContent.includes('Argon'), 'Autopilot skill must include Argon safety guardrail');

    const orchestratorCharter = fs.readFileSync(
      path.join(ROOT, '.agents/charters/orchestrator.md'),
      'utf8'
    );
    assert.ok(orchestratorCharter.includes('Argon'), 'orchestrator.md must forbid inheriting Argon without approval');
  });

  it('verifies centralized frontend adminState store (ADR-005)', () => {
    assert.equal(typeof adminState, 'object');
    assert.ok(adminState.selectedRegistrationIds instanceof Set);
    updateAdminState({ currentPage: 3, fastCellEditActive: true });
    assert.equal(adminState.currentPage, 3);
    assert.equal(adminState.fastCellEditActive, true);
    adminState.selectedRegistrationIds.add(42);
    resetViewSelectionState();
    assert.equal(adminState.currentPage, 1);
    assert.equal(adminState.selectedRegistrationIds.size, 0);
    updateAdminState({ fastCellEditActive: false });
  });

  it('verifies config supports dbPath and disableSheetsSync (ADR-006)', () => {
    assert.equal(typeof config.dbPath, 'string');
    assert.ok(config.dbPath.length > 0);
    assert.equal(typeof config.disableSheetsSync, 'boolean');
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

  it('runs scripts/check-codebase.js fitness functions (including symbol-drift & layer classification) without errors', () => {
    const output = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'check-codebase.js')], {
      encoding: 'utf8'
    });
    assert.match(output, /passed syntax, UTF-8, layer, symbol-drift, HTML ID, version, and architectural fitness checks/);
  });

  it('verifies Railway deployment config (Dockerfile, railway.json) and idempotent cloud demo NFC seed', () => {
    assert.ok(fs.existsSync(path.join(ROOT, 'Dockerfile')), 'Dockerfile must exist');
    assert.ok(fs.existsSync(path.join(ROOT, '.dockerignore')), '.dockerignore must exist');
    const railwayPath = path.join(ROOT, 'railway.json');
    assert.ok(fs.existsSync(railwayPath), 'railway.json must exist');
    const railwayCfg = JSON.parse(fs.readFileSync(railwayPath, 'utf8'));
    assert.equal(railwayCfg.build?.builder, 'DOCKERFILE');
    assert.equal(railwayCfg.deploy?.healthcheckPath, '/api/config');

    const tempDb = path.join(ROOT, 'data', `test-cloud-seed-${Date.now()}.db`);
    const script = `
      import assert from 'node:assert/strict';
      import { getForm } from './src/db.js';
      import { seedDemoParticipantsIfEmpty, findParticipantCardByUid } from './src/db/repos/kiosk.repo.js';
      import { config } from './src/config.js';
      assert.equal(config.baseUrl, 'https://mcadmin-test.up.railway.app');
      assert.equal(getForm(1).title, 'Mission Camp 2026');
      assert.equal(getForm(1).layout_mode, 'steps');
      const first = seedDemoParticipantsIfEmpty();
      assert.equal(first.seeded, true);
      assert.equal(first.count, 2);
      assert.equal(findParticipantCardByUid('MC-A1B2C3D4')?.first_name, 'Eliška');
      assert.equal(findParticipantCardByUid('MC-DEMO2026')?.first_name, 'Jakub');
      const second = seedDemoParticipantsIfEmpty();
      assert.equal(second.seeded, false);
      assert.equal(second.count, 0);
    `;
    try {
      execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], {
        cwd: ROOT,
        env: {
          ...process.env,
          DB_PATH: tempDb,
          RAILWAY_PUBLIC_DOMAIN: 'mcadmin-test.up.railway.app',
          BASE_URL: '',
          DISABLE_SHEETS_SYNC: '1'
        }
      });
    } finally {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.rmSync(`${tempDb}${suffix}`, { force: true }); } catch {}
      }
    }
  });
});
