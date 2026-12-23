import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { validateUiSpec } from '../design-system/uispec-validator.mjs';
import { buildDnaFromArchetype } from '../design-system/dna-compiler.mjs';
import { studyDesignSnapshot } from '../design-system/study.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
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
  const repoRootPattern = /path\.resolve\([^)]*['"]\.\.\/\.\.['"]\)|new URL\(['"]\.\.\/\.\.\/['"]/;
  const testFiles = fs.readdirSync(HERE).filter((f) => f.endsWith('.test.mjs')).sort();
  assert.ok(testFiles.length >= 10, `Expected >=10 test files in ${HERE}`);
  for (const file of testFiles) {
    const src = fs.readFileSync(path.join(HERE, file), 'utf8');
    if (repoRootPattern.test(src)) {
      assert.ok(
        src.includes('DF_CONTROL_V2_ROOT'),
        `${file} resolves repo root via '../..' without honoring DF_CONTROL_V2_ROOT (breaks install-control-center.ps1 staging)`,
      );
    }
  }
});
