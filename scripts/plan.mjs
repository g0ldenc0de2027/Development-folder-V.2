#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Unified Contour Planner (`scripts/plan.mjs`).
 * Maps changed paths + event type -> required verification contours, closing `pre-push <-> control-center-ci` visibility gap.
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TIER3_RE = /^(?:\.github\/|\.githooks\/|config\/(?:audit-registry|gate-policy|pure-l1a-manifest|runtime-support)\.json|scripts\/(?:quality-gate\.ps1|verify-)|control-center\/src\/core\/(?:tool-auth-policy|kernel-primitives|platform-adapters)\.mjs|security\/)/i;

export function planContours(changedFiles = [], { event = 'pull_request' } = {}) {
  const files = changedFiles.map((f) => String(f || '').replace(/\\/g, '/').trim()).filter(Boolean);
  if (event === 'merge_group' || event === 'schedule') {
    return {
      schema: 'ze-plan/v1',
      event,
      riskTier: 'tier3',
      fullRun: true,
      contours: ['quality-gate', 'control-center-ci', 'orchestrator', 'desktop', 'diff-mutation'],
    };
  }
  const hasTier3 = files.some((f) => TIER3_RE.test(f));
  const hasOnlyDocs = files.length > 0 && files.every((f) => /^(?:docs\/|tasks\/|.*\.md$)/i.test(f));
  const contours = new Set(['quality-gate']);
  if (files.some((f) => /^(?:control-center\/|contracts\/)/i.test(f))) contours.add('control-center-ci');
  if (files.some((f) => /^orchestrator\//i.test(f))) contours.add('orchestrator');
  if (files.some((f) => /^desktop\//i.test(f))) contours.add('desktop');
  if (hasTier3) contours.add('diff-mutation');
  return {
    schema: 'ze-plan/v1',
    event,
    riskTier: hasTier3 ? 'tier3' : (hasOnlyDocs ? 'tier1' : 'tier2'),
    fullRun: false,
    contours: [...contours],
    changedCount: files.length,
  };
}

function runSelfTest() {
  const docs = planContours(['docs/a.md', 'tasks/T-1.md']);
  if (docs.riskTier !== 'tier1') throw new Error('SELFTEST_FAIL:docs_tier1');
  const cc = planContours(['control-center/src/core/shared-kb-inbox.mjs']);
  if (!cc.contours.includes('control-center-ci')) throw new Error('SELFTEST_FAIL:cc_contour');
  const t3 = planContours(['.githooks/pre-push']);
  if (t3.riskTier !== 'tier3' || !t3.contours.includes('diff-mutation')) throw new Error('SELFTEST_FAIL:tier3');
  const mg = planContours(['docs/a.md'], { event: 'merge_group' });
  if (!mg.fullRun || mg.contours.length < 5) throw new Error('SELFTEST_FAIL:merge_group');
  console.log('ZE-PLAN-SELFTEST=PASS cases=4');
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) { runSelfTest(); return; }
  const bIdx = args.indexOf('--base');
  const base = bIdx >= 0 && args[bIdx + 1] ? args[bIdx + 1] : 'origin/main';
  const eIdx = args.indexOf('--event');
  const event = eIdx >= 0 && args[eIdx + 1] ? args[eIdx + 1] : 'pull_request';
  const d = spawnSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8', timeout: 5000 });
  const files = d.status === 0 ? d.stdout.split(/\r?\n/).filter(Boolean) : [];
  console.log(JSON.stringify(planContours(files, { event }), null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
