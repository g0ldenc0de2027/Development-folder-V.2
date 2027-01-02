import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { validateUiSpec } from '../design-system/uispec-validator.mjs';
import { buildDnaFromArchetype } from '../design-system/dna-compiler.mjs';
import { studyDesignSnapshot } from '../design-system/study.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
const { validateContract } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'contract-validator.mjs')).href
);
const CONTRACTS_DIR = path.join(REPO_ROOT, 'contracts');
const ARCHETYPES = JSON.parse(fs.readFileSync(path.join(HERE, '../design-system/archetypes.json'), 'utf8')).archetypes;

function createAjv() {
  // dialog.v1 uses Draft 2020-12 if/then `required` referencing parent-level properties (target_ref, target_sha256); all other strict checks stay enforced.
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  addFormats(ajv);
  return ajv;
}

test('T-522 SSOT: all 13 contracts/*.schema.json compile cleanly under AJV Draft 2020-12 strict mode', () => {
  const ajv = createAjv();
  const files = fs.readdirSync(CONTRACTS_DIR).filter((f) => f.endsWith('.schema.json')).sort();
  assert.ok(files.length >= 13, `Expected >=13 contract schemas, found ${files.length}`);
  for (const file of files) {
    const schema = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, file), 'utf8'));
    assert.doesNotThrow(() => ajv.compile(schema), `Schema failed strict AJV compile: ${file}`);
  }
});

test('T-522 SSOT: design.dna.v1 producers (study + all 18 archetypes) validate under AJV', () => {
  const ajv = createAjv();
  const schema = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, 'design.dna.v1.schema.json'), 'utf8'));
  const validate = ajv.compile(schema);

  const study = studyDesignSnapshot();
  if (study?.dnaCandidate) {
    assert.equal(validate(study.dnaCandidate), true, `study.dnaCandidate invalid: ${JSON.stringify(validate.errors)}`);
  }

  assert.equal(ARCHETYPES.length, 18);
  for (const arch of ARCHETYPES) {
    const dna = buildDnaFromArchetype(arch.id);
    assert.equal(validate(dna), true, `buildDnaFromArchetype(${arch.id}) invalid: ${JSON.stringify(validate.errors)}`);
  }
});

test('T-522 KMI-005: validateUiSpec matches AJV design.uispec.v1 on clean spec and all 8+ counterexamples', () => {
  const ajv = createAjv();
  const schema = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, 'design.uispec.v1.schema.json'), 'utf8'));
  const ajvValidate = ajv.compile(schema);

  const clean = {
    schema_id: 'design.uispec.v1',
    project_id: 'proj-alpha',
    direction_lock_id: 'dna-lock-1',
    archetype: 'industrial-precision',
    rights_status: 'cleared',
    locales: ['ru', 'en', 'ar'],
    declared_states: ['default', 'loading', 'empty', 'error'],
    routes: [{
      id: 'home',
      path: '/',
      nav_depth: 2,
      card_nesting_depth: 1,
      zones: [{
        zone_id: 'main',
        primary_cta_count: 1,
        primary_cta_label: 'Создать отчёт',
        components: ['primary-button'],
      }],
    }],
  };

  assert.equal(ajvValidate(clean), true, `clean spec should pass AJV: ${JSON.stringify(ajvValidate.errors)}`);
  assert.equal(validateUiSpec(clean).pass, true, 'clean spec should pass validateUiSpec');

  const invalidMutations = [
    ['declared_states extra-bogus', (s) => { s.declared_states.push('extra-bogus'); }],
    ['declared_states duplicate', (s) => { s.declared_states.push('default'); }],
    ['nav_depth float 1.5', (s) => { s.routes[0].nav_depth = 1.5; }],
    ['primary_cta_count float 0.5', (s) => { s.routes[0].zones[0].primary_cta_count = 0.5; }],
    ['card_nesting_depth float 1.5', (s) => { s.routes[0].card_nesting_depth = 1.5; }],
    ['missing direction_lock_id', (s) => { delete s.direction_lock_id; }],
    ['rights_status bogus', (s) => { s.rights_status = 'bogus'; }],
    ['primary_cta_label length 70', (s) => { s.routes[0].zones[0].primary_cta_label = 'x'.repeat(70); }],
    ['primary_cta_label empty', (s) => { s.routes[0].zones[0].primary_cta_label = ''; }],
    ['unknown root field', (s) => { s.unexpectedField = true; }],
    ['unknown route field', (s) => { s.routes[0].extraRoute = 1; }],
    ['unknown zone field', (s) => { s.routes[0].zones[0].extraZone = 1; }],
    ['archetype non-string', (s) => { s.archetype = 123; }],
    ['locales non-string item', (s) => { s.locales = [1]; }],
    ['locales short item', (s) => { s.locales = ['x']; }],
  ];

  for (const [label, mutate] of invalidMutations) {
    const sample = structuredClone(clean);
    mutate(sample);
    const ajvOk = ajvValidate(sample);
    const valOk = validateUiSpec(sample).pass;
    assert.equal(ajvOk, false, `AJV unexpectedly accepted: ${label}`);
    assert.equal(valOk, false, `validateUiSpec unexpectedly accepted (drift!): ${label}`);
  }
});

test('T-524 class guard: control-center tests resolving repo root must honor DF_CONTROL_V2_ROOT', () => {
  const repoRootPattern = /path\.(?:resolve|join)\([^)]*['"`]\.\.\/\.\.(?:\/[^'"`]*)?['"`]\)|path\.(?:resolve|join)\(\s*CC_ROOT\s*,\s*['"`]\.\.(?:\/[^'"`]*)?['"`]\s*\)|new\s+URL\(\s*['"`]\.\.\/\.\.(?:\/[^'"`]*)?['"`]/;
  assert.equal(repoRootPattern.test("new URL('../../contracts/dialog.v1.schema.json', import.meta.url)"), true);
  assert.equal(repoRootPattern.test("path.join(HERE, '../../contracts/x.json')"), true);
  const staticParentImport = /(?:^|\n)[ \t]*import\b[^;]*?\bfrom\s+['"]\.\.\/\.\.\//;
  const bareDynamicParentImport = /\bimport\s*\(\s*['"]\.\.\/\.\.\//;
  const testFiles = fs.readdirSync(HERE).filter((f) => f.endsWith('.test.mjs')).sort();
  assert.ok(testFiles.length >= 10, `Expected >=10 test files in ${HERE}`);
  for (const file of testFiles) {
    const src = fs.readFileSync(path.join(HERE, file), 'utf8');
    if (repoRootPattern.test(src)) {
      assert.ok(
        src.includes('process.env.DF_CONTROL_V2_ROOT'),
        `${file} resolves repo root via '../..' or CC_ROOT/.. without reading process.env.DF_CONTROL_V2_ROOT (breaks install-control-center.ps1 staging)`,
      );
    }
    assert.equal(
      staticParentImport.test(src),
      false,
      `${file} uses static ESM parent-repo import instead of DF_CONTROL_V2_ROOT-aware dynamic import (breaks install-control-center.ps1 staging)`,
    );
    assert.equal(
      bareDynamicParentImport.test(src),
      false,
      `${file} uses bare dynamic parent-repo import() instead of DF_CONTROL_V2_ROOT-aware pathToFileURL import (breaks install-control-center.ps1 staging)`,
    );
  }
});

test('T-528: standalone contract-validator matches AJV on post-task.v1.schema.json positive and invalid mutations', () => {
  const ajv = createAjv();
  const schema = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, 'post-task.v1.schema.json'), 'utf8'));
  const ajvValidate = ajv.compile(schema);

  const valid = {
    schema_id: 'post-task.v1',
    task_id: 'T-528',
    worker_agent: 'deepseek-flash',
    status: 'done',
    changed_files: ['scripts/plan.mjs'],
    direct_kb_writes: false,
    checks_run: [{ command: 'node scripts/plan.mjs --self-test', exit_code: 0 }],
    lessons_proposed: [],
  };
  assert.equal(ajvValidate(valid), true);
  assert.equal(validateContract('post-task.v1', valid).ok, true);

  const mutations = [
    ['direct_kb_writes true', (o) => { o.direct_kb_writes = true; }],
    ['bad task_id', (o) => { o.task_id = 'BAD'; }],
    ['bad task_id T-CANARY-1', (o) => { o.task_id = 'T-CANARY-1'; }],
    ['unknown root field', (o) => { o.extra = 1; }],
    ['bad status', (o) => { o.status = 'unknown'; }],
    ['exit_code > 255', (o) => { o.checks_run[0].exit_code = 999; }],
    ['string exit_code (no coercion)', (o) => { o.checks_run[0].exit_code = '0'; }],
    ['lessons_proposed > 3', (o) => { o.lessons_proposed = Array.from({ length: 4 }, (_, i) => ({ trigger: `t-${i}`, guard: `g-${i}` })); }],
  ];
  for (const [label, mut] of mutations) {
    const sample = structuredClone(valid);
    mut(sample);
    assert.equal(ajvValidate(sample), false, `AJV should reject: ${label}`);
    assert.equal(validateContract('post-task.v1', sample).ok, false, `contract-validator should reject: ${label}`);
  }
});

test('T-529: standalone contract-validator matches AJV on review-attestation.v1.schema.json positive and invalid mutations', () => {
  const ajv = createAjv();
  const schema = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, 'review-attestation.v1.schema.json'), 'utf8'));
  const ajvValidate = ajv.compile(schema);

  const valid = {
    schema_id: 'review-attestation.v1',
    task_id: 'T-529',
    risk_tier: 'tier3',
    head_sha: 'a'.repeat(40),
    base_sha: 'b'.repeat(40),
    diff_sha256: 'c'.repeat(64),
    author_model_family: 'gemini',
    reviewer_model_family: 'deepseek',
    reviewer_agent: 'dsh-deepseek-flash',
    decision: 'approve',
    findings: [
      { id: 'F-1', severity: 'pass', location: 'scripts/a.mjs:1', probe: 'node --test', note: 'Verified ok' },
    ],
    reviewed_at: '2026-12-24T12:00:00Z',
  };
  assert.equal(ajvValidate(valid), true);
  assert.equal(validateContract('review-attestation.v1', valid).ok, true);

  const mutations = [
    ['bad schema_id', (o) => { o.schema_id = 'wrong'; }],
    ['short head_sha', (o) => { o.head_sha = 'abc'; }],
    ['bad diff_sha256', (o) => { o.diff_sha256 = 'Z'.repeat(64); }],
    ['unknown decision', (o) => { o.decision = 'maybe'; }],
    ['unknown severity', (o) => { o.findings[0].severity = 'critical'; }],
    ['extra root field', (o) => { o.extra = true; }],
  ];
  for (const [label, mut] of mutations) {
    const sample = structuredClone(valid);
    mut(sample);
    assert.equal(ajvValidate(sample), false, `AJV should reject: ${label}`);
    assert.equal(validateContract('review-attestation.v1', sample).ok, false, `contract-validator should reject: ${label}`);
  }
});

test('V5-1 A3-014: standalone validators enforce uniqueItems, $ref, format, and match build-contract-validators --check', async () => {
  const { spawnSync } = await import('node:child_process');
  const checkRes = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, 'scripts', 'build-contract-validators.mjs'), '--check'],
    { encoding: 'utf8', timeout: 30000 },
  );
  assert.equal(checkRes.status, 0, `standalone validator drift: ${checkRes.stderr || checkRes.stdout}`);

  // uniqueItems enforcement on design.uispec.v1
  const dupUiSpec = {
    schema_id: 'design.uispec.v1',
    project_id: 'proj-alpha',
    direction_lock_id: 'dna-lock-1',
    archetype: 'industrial-precision',
    rights_status: 'cleared',
    locales: ['ru', 'en'],
    declared_states: ['default', 'default', 'loading', 'empty'],
    routes: [{ id: 'home', path: '/', nav_depth: 1, card_nesting_depth: 1, zones: [{ zone_id: 'main', primary_cta_count: 1, primary_cta_label: 'OK', components: ['btn'] }] }],
  };
  assert.equal(validateContract('design.uispec.v1', dupUiSpec).ok, false);

  // $ref enforcement on release-passport.v1
  const badPassport = {
    schema_id: 'df.release_passport.v1',
    productId: 'df',
    version: '1.0.0',
    commitSha: '1234567',
    generatedAt: '2027-01-01T00:00:00Z',
    gates: {
      g7_tests: { status: 'bogus', evidenceRef: 'ref' },
      g9_cleanroom: { status: 'pass', evidenceRef: 'ref' },
      g10_release_signoff: { status: 'pass', evidenceRef: 'ref' },
    },
    windowsInstallerQa: { setupVerified: true, portableVerified: true, secondPcVerified: true },
    sqliteResilience: { crashRecoveryVerified: true, diskFullRpoRtoVerified: true },
    supplyChain: { sbomSha256: 'a'.repeat(64), osvClean: true, sarifClean: true, mcpCatalogPinSha256: 'b'.repeat(64) },
    verdict: 'READY',
    blockers: [],
    warnings: [],
    passportSha256: 'c'.repeat(64),
  };
  assert.equal(validateContract('df.release_passport.v1', badPassport).ok, false);

  // date-time format enforcement on ai-roster.v1
  assert.equal(validateContract('ai-roster.v1', {
    schema_id: 'ai-roster.v1',
    updated_at_utc: 'not-a-date',
    last_lead_agent_id: null,
    agents: [],
    presets: [],
  }).ok, false);

  // unknown schema fails closed
  assert.equal(validateContract('does-not-exist.v99', {}).ok, false);
});
