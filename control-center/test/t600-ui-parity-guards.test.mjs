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
  const helpersSrc = fs.readFileSync(path.join(CC_ROOT, 'src/ui/app-helpers.mjs'), 'utf8');
  assert.ok(src.includes('setTimeout(() => URL.revokeObjectURL(url), 1000)'));
  assert.ok(src.includes("s?.skipped === true || res?.isError === true"));
  assert.ok(src.includes('closeTransientAppModals(state);'));
  assert.ok(helpersSrc.includes('state.sharedKbModalOpen = false;'));
  assert.ok(helpersSrc.includes('state.signalsDrawerOpen = false;'));
});

test('T-601 styles.css: achieves 10.0/10 PREMIUM in validate.mjs and is enforced by ds:audit', () => {
  const css = fs.readFileSync(path.join(CC_ROOT, 'src/ui/styles.css'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(CC_ROOT, 'package.json'), 'utf8'));
  const report = lintSource(css, 'src/ui/styles.css');
  assert.equal(report.score, 10, `Expected score 10, got ${report.score}`);
  assert.equal(report.blockerCount, 0, `Expected 0 blockers, got ${report.blockerCount}`);
  assert.equal(report.verdict, 'PREMIUM', `Expected PREMIUM, got ${report.verdict}`);
  assert.equal(report.findings.length, 0, `Expected 0 findings, got ${JSON.stringify(report.findings)}`);
  assert.equal(css.includes('prefers-reduced-transparency: reduce'), true, 'reduced-transparency media fallback must exist');
  assert.equal(css.includes('[data-color="#38bdf8"]'), true, 'To-Do color preset selectors must match LIST_COLOR_PRESETS');
  assert.equal(css.includes('[data-color="var(--'), false, 'Attribute selectors must not contain var(--...)');
  const dsAuditCmd = String(pkg.scripts?.['ds:audit'] || '');
  assert.ok(dsAuditCmd.includes('src/ui/styles.css') || /--scan\s+src\/ui\b/.test(dsAuditCmd), 'ds:audit must cover src/ui/styles.css (explicitly or via --scan src/ui)');
});
