#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Smart Task-Packet Builder (`scripts/build-task-packet.mjs`).
 * Generates a deterministic, zero-MCP task packet for any CLI worker:
 *   - risk-tier derived from `config/audit-registry.json` + `scripts/plan.mjs`
 *   - explicit allowed / forbidden paths
 *   - <=3 relevant raw memory-pack guards (from Auto-Calibrate / KB)
 *   - required verification commands per contour
 *   - `post-task.v1` JSON submission contract (zero direct KB writes)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planContours } from './plan.mjs';
import { runFederatedSearch } from './verify-memory-kb-hygiene.mjs';
import { buildUnifiedMemoryPack } from '../orchestrator/src/context/context-compiler.mjs';

const DEFAULT_FORBIDDEN = Object.freeze([
  '0. OBSIDIAN/knowledge/records/**',
  '0. OBSIDIAN/rules/**',
  '0. OBSIDIAN/knowledge/catalog.json',
  '3. КОНТЕНТ ЗАВОД/**',
  '6. ОБЩЕЕ ДЛЯ ВСЕХ ПРОЕКТОВ/3. ВТОРАЯ ПАМЯТЬ для AI/**',
]);

const CONTOUR_CHECKS = Object.freeze({
  'quality-gate': 'pwsh -NoLogo -NoProfile -File scripts/quality-gate.ps1',
  'control-center-ci': 'cd control-center && npm test',
  'orchestrator': 'node --disable-warning=ExperimentalWarning --test orchestrator/test/*.test.mjs',
  'desktop': 'node --test desktop/test/*.test.mjs',
  'diff-mutation': 'node scripts/verify-diff-mutation.mjs --base origin/main',
});

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) continue;
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[k] = next;
      i++;
    } else {
      flags[k] = true;
    }
  }
  return flags;
}

function globToRegex(glob) {
  const norm = String(glob || '').replace(/\\/g, '/').trim();
  const escaped = norm
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DS::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DS::/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function classifyRiskFromRegistry(files, auditRegistry) {
  const riskMap = auditRegistry?.riskMap || {};
  const tier3Patterns = Array.isArray(riskMap.tier3RequiredPaths) ? riskMap.tier3RequiredPaths.map(globToRegex) : [];
  const tier1Patterns = Array.isArray(riskMap.tier1Allowlist) ? riskMap.tier1Allowlist.map(globToRegex) : [];
  const clean = files.map((f) => String(f || '').replace(/\\/g, '/').trim()).filter(Boolean);
  if (clean.length === 0) return riskMap.unclassifiedPolicy || 'tier3';
  if (clean.some((f) => tier3Patterns.some((re) => re.test(f)))) return 'tier3';
  if (clean.every((f) => tier1Patterns.some((re) => re.test(f)))) return 'tier1';
  return 'tier2';
}

function maxRiskTier(a, b) {
  const rank = { tier1: 1, tier2: 2, tier3: 3 };
  return (rank[a] || 3) >= (rank[b] || 3) ? a : b;
}

export function buildTaskPacket({
  taskId = 'T-000',
  goal = '',
  allowedPaths = [],
  forbiddenPaths = [],
  query = '',
  repoRoot,
  sharedKbRoot = '',
  acDbPath = '',
  maxTokens = 450,
} = {}) {
  const root = path.resolve(repoRoot || process.cwd());
  const regPath = path.join(root, 'config', 'audit-registry.json');
  let registry = {};
  try {
    if (fs.existsSync(regPath)) {
      registry = JSON.parse(fs.readFileSync(regPath, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {
    registry = {};
  }

  const normalizedAllowed = [...new Set(allowedPaths.map((p) => String(p || '').replace(/\\/g, '/').trim()).filter(Boolean))];
  const normalizedForbidden = [...new Set([...DEFAULT_FORBIDDEN, ...forbiddenPaths.map((p) => String(p || '').replace(/\\/g, '/').trim()).filter(Boolean)])];

  const plan = planContours(normalizedAllowed);
  const regTier = classifyRiskFromRegistry(normalizedAllowed, registry);
  const riskTier = maxRiskTier(plan.riskTier, regTier);

  const searchQuery = String(query || goal || normalizedAllowed.join(' ')).trim();
  const fed = searchQuery
    ? runFederatedSearch({ query: searchQuery, repoRoot: root, sharedKbRoot, acDbPath, limit: 3, tokenBudget: Math.min(450, maxTokens) })
    : { results: [] };

  const guards = fed.results
    .filter((r) => r.source === 'auto-calibrate')
    .slice(0, 3)
    .map((r) => ({ id: r.id, fp: r.path, shadow: r.authority !== 'active_guard', rule: r.snippet }));
  const refs = fed.results
    .filter((r) => r.source !== 'auto-calibrate')
    .slice(0, 2)
    .map((r) => ({ id: r.id, src: r.source, path: r.path || r.id, note: r.title }));

  const riskLabel = riskTier === 'tier3' ? 'L3' : (riskTier === 'tier2' ? 'L2' : 'L1');
  const memoryPack = buildUnifiedMemoryPack({
    taskId,
    riskLevel: riskLabel,
    guards,
    refs,
    maxTokens: Math.min(450, Math.max(180, Number(maxTokens) || 450)),
  });

  const requiredChecks = [
    'node scripts/ze-quick.mjs --repo-root .',
    ...plan.contours.map((c) => CONTOUR_CHECKS[c]).filter(Boolean),
  ];
  if (riskTier === 'tier3' && !requiredChecks.includes(CONTOUR_CHECKS['diff-mutation'])) {
    requiredChecks.push(CONTOUR_CHECKS['diff-mutation']);
  }

  const packet = {
    schema: 'ze-task-packet/v1',
    taskId,
    goal: String(goal || '').trim(),
    riskTier,
    contours: plan.contours,
    allowedPaths: normalizedAllowed,
    forbiddenPaths: normalizedForbidden,
    requiredChecks: [...new Set(requiredChecks)],
    reviewPolicy: {
      crossFamilyReviewRequired: riskTier === 'tier3',
      attestationSchema: 'contracts/review-attestation.v1.schema.json',
    },
    outputContract: {
      schemaId: 'post-task.v1',
      schemaPath: 'contracts/post-task.v1.schema.json',
      directKbWritesAllowed: false,
      maxLessonsProposed: 3,
    },
    memoryPack: {
      guardCount: guards.length,
      refCount: refs.length,
      tokensUsed: memoryPack.tokensUsed ?? memoryPack.totalTokens ?? null,
      contentDigest: memoryPack.contentDigest ?? null,
      markdown: memoryPack.markdown,
    },
  };
  return packet;
}

export function formatTaskPacketMarkdown(packet) {
  const lines = [
    `# Task Packet: ${packet.taskId} (${packet.riskTier.toUpperCase()})`,
    '',
    packet.goal ? `## Goal\n${packet.goal}\n` : '',
    '## Allowed Paths',
    ...(packet.allowedPaths.length > 0 ? packet.allowedPaths.map((p) => `- \`${p}\``) : ['- (specify explicit paths before execution)']),
    '',
    '## Forbidden Paths (Hard Boundary)',
    ...packet.forbiddenPaths.map((p) => `- \`${p}\``),
    '',
    '## Required Checks',
    ...packet.requiredChecks.map((c) => `- \`${c}\``),
    '',
    '## Output Contract (`post-task.v1`)',
    '- Return JSON matching `contracts/post-task.v1.schema.json` with `direct_kb_writes: false` and <=3 `lessons_proposed`.',
    packet.reviewPolicy.crossFamilyReviewRequired
      ? '- **Tier-3 PR**: independent cross-family `review-attestation.v1` required (or explicit `owner_waiver` on provider quota exhaustion).'
      : '- Tier-1/Tier-2 PR: standard Lead review.',
    '',
    '## Memory Pack (<=3 Raw Guards)',
    packet.memoryPack.markdown || '(no matching raw guards)',
  ];
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n').trimEnd() + '\n';
}

function runSelfTest() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const docsPkt = buildTaskPacket({
    taskId: 'T-901',
    goal: 'Update architecture docs',
    allowedPaths: ['docs/guide.md'],
    repoRoot,
    acDbPath: path.join(repoRoot, '__nonexistent_ac__.sqlite'),
  });
  if (docsPkt.riskTier !== 'tier1') throw new Error(`SELFTEST_FAIL:docs_tier=${docsPkt.riskTier}`);
  if (docsPkt.reviewPolicy.crossFamilyReviewRequired !== false) throw new Error('SELFTEST_FAIL:docs_review');

  const t3Pkt = buildTaskPacket({
    taskId: 'T-902',
    goal: 'Harden pre-push hook',
    allowedPaths: ['.githooks/pre-push', 'control-center/src/core/tool-auth-policy.mjs'],
    repoRoot,
    acDbPath: path.join(repoRoot, '__nonexistent_ac__.sqlite'),
  });
  if (t3Pkt.riskTier !== 'tier3') throw new Error(`SELFTEST_FAIL:tier3=${t3Pkt.riskTier}`);
  if (!t3Pkt.contours.includes('control-center-ci') || !t3Pkt.contours.includes('diff-mutation')) {
    throw new Error(`SELFTEST_FAIL:contours=${t3Pkt.contours.join(',')}`);
  }
  if (!t3Pkt.reviewPolicy.crossFamilyReviewRequired) throw new Error('SELFTEST_FAIL:tier3_review');
  if (t3Pkt.outputContract.directKbWritesAllowed !== false) throw new Error('SELFTEST_FAIL:direct_kb');
  if (t3Pkt.memoryPack.guardCount > 3) throw new Error('SELFTEST_FAIL:guard_cap');
  if (!t3Pkt.forbiddenPaths.some((p) => p.includes('OBSIDIAN'))) throw new Error('SELFTEST_FAIL:forbidden_obsidian');

  const md = formatTaskPacketMarkdown(t3Pkt);
  if (!md.includes('Task Packet: T-902 (TIER3)') || !md.includes('post-task.v1')) {
    throw new Error('SELFTEST_FAIL:markdown');
  }
  console.log('BUILD-TASK-PACKET-SELFTEST=PASS cases=2');
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags['self-test']) {
    runSelfTest();
    return;
  }
  const repoRoot = flags['repo-root']
    ? path.resolve(String(flags['repo-root']))
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const allowedPaths = flags.paths
    ? String(flags.paths).split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const packet = buildTaskPacket({
    taskId: String(flags.task || 'T-000'),
    goal: String(flags.goal || ''),
    allowedPaths,
    query: String(flags.query || ''),
    repoRoot,
    sharedKbRoot: flags['shared-kb'] ? path.resolve(String(flags['shared-kb'])) : '',
    acDbPath: flags['ac-db'] ? path.resolve(String(flags['ac-db'])) : '',
    maxTokens: Number(flags.budget || 450),
  });
  if (flags.format === 'md') {
    process.stdout.write(formatTaskPacketMarkdown(packet));
  } else {
    console.log(JSON.stringify(packet, null, 2));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
