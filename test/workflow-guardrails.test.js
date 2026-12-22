import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { adminState, updateAdminState, resetViewSelectionState } from '../public/js/admin/core/index.js';
import { config } from '../src/config.js';
import { generateContextMap } from '../scripts/gen-context-map.js';
import { runFastGuardrailChecks, LEGACY_MONOLITHS, checkBootloaderTwins } from '../scripts/check-codebase.js';
import os from 'node:os';

const ROOT = process.cwd();
const CHARTER_ROLES = [
  'orchestrator',
  'spec-architect',
  'backend-agent',
  'frontend-agent',
  'integrations-agent',
  'verify-agent'
];

describe('CLAUDE.md a GEMINI.md jsou vždy totožné', () => {
  it('v repozitáři jsou oba soubory bajtově shodné', () => {
    assert.equal(checkBootloaderTwins(ROOT), null);
  });

  it('kontrola odhalí rozdíl i chybějící soubor', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-twins-'));
    try {
      fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'a\n');
      assert.match(checkBootloaderTwins(dir), /GEMINI\.md/);
      fs.writeFileSync(path.join(dir, 'GEMINI.md'), 'b\n');
      assert.match(checkBootloaderTwins(dir), /totožné|identical/);
      fs.writeFileSync(path.join(dir, 'GEMINI.md'), 'a\r\n');
      assert.equal(checkBootloaderTwins(dir), null, 'rozdíl jen v CRLF/LF nevadí');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Multi-Agent GitHub Workflow, Engineering Norms & Anti-Drift Guardrails', () => {
  it('verifies governance docs, ADRs (ADR-001..ADR-010), line budgets, and Role Charters exist within size budget', () => {
    const governanceFiles = [
      'GEMINI.md',
      'AGENTS.md',
      '.github/copilot-instructions.md',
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

    const todolistLines = fs.readFileSync(path.join(ROOT, 'TODOLIST.md'), 'utf8').split(/\r?\n/).length;
    assert.ok(todolistLines <= 80, `TODOLIST.md (${todolistLines} lines) must stay <= 80 lines`);
    const geminiLines = fs.readFileSync(path.join(ROOT, 'GEMINI.md'), 'utf8').split(/\r?\n/).length;
    assert.ok(geminiLines <= 90, `GEMINI.md (${geminiLines} lines) must stay <= 90 lines`);

    const decisions = fs.readFileSync(path.join(ROOT, '.agents/DECISIONS.md'), 'utf8');
    for (const adr of ['ADR-001', 'ADR-002', 'ADR-003', 'ADR-004', 'ADR-005', 'ADR-006', 'ADR-007', 'ADR-008', 'ADR-009', 'ADR-010']) {
      assert.ok(decisions.includes(adr), `.agents/DECISIONS.md must document ${adr}`);
    }

    const codingStandards = fs.readFileSync(path.join(ROOT, '.agents/CODING_STANDARDS.md'), 'utf8');
    assert.ok(codingStandards.includes('Handover Runbook'), '.agents/CODING_STANDARDS.md must include Handover Runbook');
    assert.ok(codingStandards.includes('Přechodové pravidlo pro starší názvy v `src/db.js`'), '.agents/CODING_STANDARDS.md must document legacy alias rule');
  });

  it('verifies Role Charter protocol: 3-round loop limit, verify-agent verdict markers, and finding severities', () => {
    const charterReadme = fs.readFileSync(path.join(ROOT, '.agents/charters/README.md'), 'utf8');
    assert.ok(charterReadme.includes('verdict=verify-reject'), 'charters/README.md must count verify-reject markers on Issues');
    assert.ok(charterReadme.includes('status:blocked'), 'charters/README.md must document status:blocked escalation');
    assert.ok(charterReadme.includes('verify-env-failure'), 'charters/README.md must separate env failures from product rejects');

    const verifyCharter = fs.readFileSync(path.join(ROOT, '.agents/charters/verify-agent.md'), 'utf8');
    for (const sev of ['blocker', 'major', 'minor', 'nit']) {
      assert.ok(verifyCharter.includes(sev), `verify-agent.md must define finding severity "${sev}"`);
    }
  });

  it('verifies Lean Autopilot v3 skills & orchestrator charter enforce Fast Track, Full Pipeline, model tiers, Argon guardrail, and Handover Gate', () => {
    const expectedSkills = [
      'gh-autopilot-pipeline',
      'gh-spec-breakdown',
      'gh-issue-worker',
      'gh-qa-review',
      'karpathy-guidelines'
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
    const orchestratorCharter = fs.readFileSync(
      path.join(ROOT, '.agents/charters/orchestrator.md'),
      'utf8'
    );
    for (const keyword of ['Fast Track', 'Full Pipeline', 'flash', 'inherit', 'Argon', 'Handover Gate']) {
      assert.ok(autopilotContent.includes(keyword), `gh-autopilot-pipeline/SKILL.md must document "${keyword}"`);
      assert.ok(orchestratorCharter.includes(keyword), `orchestrator.md must document "${keyword}"`);
    }
  });

  it('verifies Karpathy coding guidelines skill and Lean Autopilot integration', () => {
    const karpathySkill = fs.readFileSync(
      path.join(ROOT, '.agents/skills/karpathy-guidelines/SKILL.md'),
      'utf8'
    );
    for (const phrase of [
      'Think Before Coding',
      'Simplicity First',
      'Surgical Changes',
      'Goal-Driven Execution',
      'ADR-001'
    ]) {
      assert.ok(karpathySkill.includes(phrase), `karpathy-guidelines/SKILL.md must include "${phrase}"`);
    }

    const geminiDoc = fs.readFileSync(path.join(ROOT, 'GEMINI.md'), 'utf8');
    assert.ok(geminiDoc.includes('Karpathy Guidelines'), 'GEMINI.md must include Karpathy Guidelines section');
    assert.ok(
      geminiDoc.includes('.agents/skills/karpathy-guidelines/SKILL.md'),
      'GEMINI.md must link to .agents/skills/karpathy-guidelines/SKILL.md'
    );

    const verifyCharter = fs.readFileSync(path.join(ROOT, '.agents/charters/verify-agent.md'), 'utf8');
    assert.ok(verifyCharter.includes('drive-by'), 'verify-agent.md must check for drive-by edits');
    assert.ok(verifyCharter.includes('spekulativní'), 'verify-agent.md must check for speculative bloat');

    const prTemplate = fs.readFileSync(path.join(ROOT, '.github/pull_request_template.md'), 'utf8');
    assert.ok(prTemplate.includes('Karpathy discipline'), '.github/pull_request_template.md must include Karpathy discipline item');
  });

  it('verifies generated CONTEXT_MAP.md includes all modules, monolith landmarks, and matches disk', () => {
    const generated = generateContextMap(ROOT).replace(/\r\n/g, '\n').trim();
    assert.ok(Buffer.byteLength(generated, 'utf8') <= 11000, 'CONTEXT_MAP.md must stay <= 11000 bytes');
    assert.ok(!generated.includes('| Řádky |'), 'CONTEXT_MAP.md must not include volatile line-count table columns');
    assert.ok(generated.includes('npm run find'), 'CONTEXT_MAP.md must document npm run find');
    assert.match(generated, /`src\/db\/repos\/\{[^`]*\bkiosk-modes\.repo\.js\b/, 'CONTEXT_MAP must include kiosk-modes.repo.js (grouped by folder)');
    assert.match(generated, /`public\/js\/admin\/windows\/\{[^`]*\bnfc-scanner\.js\b/, 'CONTEXT_MAP must include nfc-scanner.js (grouped by folder)');
    assert.match(generated, /L\d+.*kioskAdminWindow/, 'CONTEXT_MAP must include L<line> landmark for kioskAdminWindow');
    assert.match(generated, /L\d+.*NFC Kiosk Mode Bar/, 'CONTEXT_MAP must include L<line> landmark for NFC Kiosk Mode Bar');

    const onDisk = fs.readFileSync(path.join(ROOT, '.agents/CONTEXT_MAP.md'), 'utf8').replace(/\r\n/g, '\n').trim();
    assert.equal(onDisk, generated, '.agents/CONTEXT_MAP.md on disk must match generateContextMap()');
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

  it('verifies cross-platform macOS/Linux and Windows PowerShell workflow support', () => {
    const verifyCharter = fs.readFileSync(path.join(ROOT, '.agents/charters/verify-agent.md'), 'utf8');
    assert.ok(verifyCharter.includes('npm run check && npm test'), 'verify-agent.md must use cross-platform npm run check && npm test');
    assert.ok(verifyCharter.includes('gh pr merge'), 'verify-agent.md must use cross-platform gh pr merge');
    assert.ok(!verifyCharter.includes('& $gh'), 'verify-agent.md must not hardcode PowerShell & $gh');

    const contributing = fs.readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf8');
    assert.ok(contributing.includes('npm install'), 'CONTRIBUTING.md must document npm install');
    assert.ok(contributing.includes('cp .env.example .env'), 'CONTRIBUTING.md must document cp .env.example .env');
    assert.ok(contributing.includes('npm test'), 'CONTRIBUTING.md must document npm test');

    const geminiDoc = fs.readFileSync(path.join(ROOT, 'GEMINI.md'), 'utf8');
    assert.ok(geminiDoc.includes('`npm`') && geminiDoc.includes('`npm.cmd`'), 'GEMINI.md must document both npm and npm.cmd');

    const claudeSettings = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude/settings.json'), 'utf8'));
    const allowed = claudeSettings.permissions?.allow || [];
    assert.ok(allowed.includes('Bash(npm test*)'), '.claude/settings.json must allow Bash(npm test*)');
    assert.ok(allowed.includes('Bash(npm.cmd test*)'), '.claude/settings.json must allow Bash(npm.cmd test*)');

    for (const rel of ['AGENTS.md', '.github/copilot-instructions.md']) {
      const doc = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const token of ['CLAUDE.md', 'CONTRIBUTING.md', 'gh api user --jq .login', 'luxat26']) {
        assert.ok(doc.includes(token), `${rel} must reference "${token}"`);
      }
    }

    const codeowners = fs.readFileSync(path.join(ROOT, '.github/CODEOWNERS'), 'utf8');
    assert.ok(codeowners.includes('/AGENTS.md @luxat26'), '.github/CODEOWNERS must protect /AGENTS.md');
    assert.ok(codeowners.includes('/.github/ @luxat26'), '.github/CODEOWNERS must protect /.github/');
  });

  it('runs scripts/check-codebase.js fitness functions (including symbol-drift & layer classification) without errors', () => {
    const res = runFastGuardrailChecks(ROOT);
    assert.deepEqual(res.errors, []);
    assert.equal(LEGACY_MONOLITHS.has('src/routes/admin.js'), false);
    assert.equal(LEGACY_MONOLITHS.has('src/sheets.js'), false);
    assert.equal(LEGACY_MONOLITHS.has('public/js/admin.js'), false);
    assert.ok(res.jsFiles.length >= 100);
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
