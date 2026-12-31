import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { lintSource } from '../design-system/validate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');

test('T-600 capabilities: logs-scoreboard binds app_read_log/app_read_artifact and avoids ≣', () => {
  const caps = JSON.parse(fs.readFileSync(path.join(CC_ROOT, 'capabilities.json'), 'utf8'));
  const logsMod = caps.modules.find((m) => m.id === 'logs-scoreboard');
  assert.ok(logsMod, 'logs-scoreboard module must exist');
  assert.deepEqual(logsMod.tools, ['app_read_log', 'app_read_artifact']);
  assert.notEqual(logsMod.icon, '≣');
  assert.equal(logsMod.icon, '≡');
});

test('T-600 operations-views: escapes numeric/rate interpolations and shows fallback tariff pill', () => {
  const src = fs.readFileSync(path.join(CC_ROOT, 'src/ui/views/operations-views.mjs'), 'utf8');
  assert.ok(src.includes('esc(String(m.rate.inputPer1M))'));
  assert.ok(src.includes('esc(String(m.rate.cachedInputPer1M))'));
  assert.ok(src.includes('esc(String(m.rate.outputPer1M))'));
  assert.ok(src.includes('esc(String(fmtResetCountdown(rl.resetsAtIso)))'));
  assert.ok(src.includes("m.rate?.rateSource === 'provider_fallback'"));
  assert.ok(src.includes('Тариф: fallback'));
});

test('T-600 app-click-handler: defers revokeObjectURL, guards tool errors, resets overlays on close-modal', () => {
  const src = fs.readFileSync(path.join(CC_ROOT, 'src/ui/views/app-click-handler.mjs'), 'utf8');
  assert.ok(src.includes('setTimeout(() => URL.revokeObjectURL(url), 1000)'));
  assert.ok(src.includes("s?.skipped === true || res?.isError === true"));
  assert.ok(src.includes('state.signalsDrawerOpen = false; state.sharedKbModalOpen = false;'));
});

test('T-600 styles.css: eliminates DS-SLOP-09, DS-SLOP-10, and .cc-logo purple gradient/shadow', () => {
  const css = fs.readFileSync(path.join(CC_ROOT, 'src/ui/styles.css'), 'utf8');
  const report = lintSource(css, 'src/ui/styles.css');
  const rules = new Set(report.findings.map((f) => f.rule));
  assert.equal(rules.has('DS-SLOP-09'), false, 'backdrop-filter reduced-transparency fallback required');
  assert.equal(rules.has('DS-SLOP-10'), false, 'Physical left/right properties must be replaced with logical ones');
  assert.equal(css.includes('linear-gradient(135deg, #38bdf8'), false, '.cc-logo purple gradient must be removed');
  assert.equal(css.includes('prefers-reduced-transparency: reduce'), true, 'reduced-transparency media fallback must exist');
});
