import { createHash } from 'node:crypto';
import { scanSkillBundle } from './skill-scanner.mjs';

export const SKILL_STAGES = Object.freeze(['QUARANTINE', 'CANDIDATE', 'ACTIVE', 'DEPRECATED', 'TOMBSTONED']);
export const SKILL_TIERS = Object.freeze(['TIER_3_PROJECT', 'TIER_2_STACK', 'TIER_1_GENERAL']);

const MIN_REUSE = 3;
const MAX_SKILLS = 3;
const MAX_TOKENS = 1500;
const DAY_MS = 86_400_000;

function computeBundleSha256(bundle) {
  return createHash('sha256').update(JSON.stringify(bundle), 'utf8').digest('hex');
}

function measureBundleTokens(bundle, declaredCost) {
  const serializedLen = JSON.stringify(bundle).length;
  const measured = Math.max(1, Math.ceil(serializedLen / 4));
  return Math.max(Number(declaredCost || 0), measured);
}

function requireCount(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(name + ' must be a non-negative safe integer');
  }
}

function requireDate(iso, name) {
  const timestamp = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(timestamp)) {
    throw new RangeError(name + ' must be a valid date string');
  }
  return timestamp;
}

function requireTier(tier) {
  if (!SKILL_TIERS.includes(tier)) throw new RangeError('Unknown skill tier');
}

function isSuccessRate(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

export function distillFailureToSkillSpec({
  taskId, failureType, rootCause, guardRule, domain = 'general', tier = 'TIER_3_PROJECT',
}) {
  requireTier(tier);
  if (typeof guardRule !== 'string' || !guardRule.trim()) {
    throw new TypeError('guardRule must be a non-empty string');
  }

  const rule = guardRule.trim();
  const negativeConstraint = /^(NEVER|ALWAYS):\s*\S/u.test(rule) ? rule : 'NEVER: ' + rule;
  const bundle = {
    skillMd: [
      '---',
      'name: failure-guard',
      'description: Apply a guard distilled from a verified task failure.',
      '---',
      '',
      '# Failure guard',
      '',
      'Task: ' + taskId,
      'Failure type: ' + failureType,
      '',
      '## Root cause',
      '',
      rootCause,
      '',
      '## Constraint',
      '',
      negativeConstraint,
      '',
    ].join('\n'),
    scripts: [],
    references: [],
    evals: [],
  };

  return {
    taskId, failureType, rootCause, guardRule, negativeConstraint, domain, tier,
    bundle, initialStage: 'QUARANTINE', stage: 'QUARANTINE', autoLoad: false,
  };
}

export class SkillLifecycleRegistry {
  #skills = new Map();

  #getSkill(id) {
    const skill = this.#skills.get(id);
    if (!skill) throw new RangeError('Unknown skill: ' + id);
    return skill;
  }

  registerSkillBundle({
    id, tier = 'TIER_3_PROJECT', domain = 'general', bundle, tokenCost = 200,
    createdAtIso = new Date().toISOString(),
  }) {
    if (typeof id !== 'string' || !id.trim()) throw new TypeError('id must be a non-empty string');
    if (this.#skills.has(id)) throw new RangeError('Skill already registered: ' + id);
    if (!bundle || typeof bundle !== 'object') throw new TypeError('bundle must be an object');
    requireTier(tier);
    requireCount(tokenCost, 'tokenCost');
    requireDate(createdAtIso, 'createdAtIso');

    const storedBundle = structuredClone({
      skillMd: bundle.skillMd ?? '',
      scripts: Array.isArray(bundle.scripts) ? bundle.scripts : [],
      references: Array.isArray(bundle.references) ? bundle.references : [],
      evals: Array.isArray(bundle.evals) ? bundle.evals : [],
    });
    const scan = scanSkillBundle(storedBundle);
    const bundleSha256 = computeBundleSha256(storedBundle);
    const effectiveTokens = measureBundleTokens(storedBundle, tokenCost);
    const skill = {
      id, tier, domain, bundle: storedBundle, bundleSha256,
      tokenCost: effectiveTokens, createdAtIso, lastActivityIso: createdAtIso, scan,
      blocked: scan.blocked, stage: scan.initialStage, autoLoad: false,
      reuseCount: 0, tombstoned: false, history: [],
    };
    this.#skills.set(id, skill);
    return structuredClone(skill);
  }

  runSandboxReplay(id, { passed, bundleSha256 = null, nowIso = null } = {}) {
    const skill = this.#getSkill(id);
    if (skill.blocked) {
      return { ok: false, reason: 'SECURITY_QUARANTINE_LOCKED', stage: 'QUARANTINE' };
    }
    if (bundleSha256 !== null && bundleSha256 !== skill.bundleSha256) {
      return { ok: false, reason: 'BUNDLE_SHA_MISMATCH', stage: skill.stage };
    }
    if (skill.stage !== 'QUARANTINE') {
      return { ok: false, reason: 'INVALID_STAGE_FOR_REPLAY', stage: skill.stage };
    }
    if (passed !== true) {
      return { ok: false, reason: 'SANDBOX_REPLAY_FAILED', stage: skill.stage };
    }
    skill.stage = 'CANDIDATE';
    if (nowIso) skill.lastActivityIso = new Date(requireDate(nowIso, 'nowIso')).toISOString();
    return { ok: true, stage: skill.stage, autoLoad: skill.autoLoad, bundleSha256: skill.bundleSha256 };
  }

  recordReuse(id, count = 1, nowIso = null) {
    const skill = this.#getSkill(id);
    requireCount(count, 'count');
    const nextCount = skill.reuseCount + count;
    requireCount(nextCount, 'reuseCount');
    skill.reuseCount = nextCount;
    if (nowIso) skill.lastActivityIso = new Date(requireDate(nowIso, 'nowIso')).toISOString();
    return nextCount;
  }

  deprecateSkill(id, reason = 'superseded', nowIso = null) {
    const skill = this.#getSkill(id);
    if (skill.blocked) {
      return { ok: false, reason: 'SECURITY_QUARANTINE_LOCKED', stage: skill.stage };
    }
    skill.stage = 'DEPRECATED';
    skill.autoLoad = false;
    skill.deprecationReason = String(reason || 'superseded');
    if (nowIso) skill.lastActivityIso = new Date(requireDate(nowIso, 'nowIso')).toISOString();
    return { ok: true, stage: skill.stage };
  }

  evaluateOfflineSkillsBench(id, { baselineSuccessRate, withSkillSuccessRate, sampleCount, bundleSha256 = null, nowIso = null } = {}) {
    const skill = this.#getSkill(id);
    if (skill.reuseCount < MIN_REUSE) {
      return { ok: false, reason: 'REUSE_THRESHOLD_NOT_MET' };
    }
    if (skill.stage !== 'CANDIDATE' || skill.blocked) {
      return { ok: false, reason: 'INVALID_STAGE_FOR_BENCH' };
    }
    if (bundleSha256 !== null && bundleSha256 !== skill.bundleSha256) {
      return { ok: false, reason: 'BUNDLE_SHA_MISMATCH' };
    }
    if (!isSuccessRate(baselineSuccessRate) || !isSuccessRate(withSkillSuccessRate) ||
        !Number.isSafeInteger(sampleCount) || sampleCount < MIN_REUSE) {
      return { ok: false, reason: 'INVALID_BENCH_METRICS' };
    }
    const delta = withSkillSuccessRate - baselineSuccessRate;
    if (delta <= 0) return { ok: false, reason: 'NO_POSITIVE_DELTA' };

    skill.stage = 'ACTIVE';
    skill.autoLoad = true;
    if (nowIso) skill.lastActivityIso = new Date(requireDate(nowIso, 'nowIso')).toISOString();
    return { ok: true, stage: skill.stage, autoLoad: skill.autoLoad, delta, bundleSha256: skill.bundleSha256 };
  }

  selectForCtxPack({ maxSkills = MAX_SKILLS, maxTokens = MAX_TOKENS, domain = null } = {}) {
    requireCount(maxSkills, 'maxSkills');
    requireCount(maxTokens, 'maxTokens');
    const countLimit = Math.min(maxSkills, MAX_SKILLS);
    const tokenLimit = Math.min(maxTokens, MAX_TOKENS);
    const selected = [];
    let tokens = 0;

    for (const skill of this.#skills.values()) {
      if (selected.length >= countLimit) break;
      if (skill.stage !== 'ACTIVE' || skill.blocked || skill.tombstoned) continue;
      if (domain !== null && skill.domain !== domain) continue;
      if (skill.tokenCost > tokenLimit - tokens) continue;

      selected.push(structuredClone(skill));
      tokens += skill.tokenCost;
    }
    return selected;
  }

  runConsolidation({ nowIso = new Date().toISOString(), maxAgeDays = 14 } = {}) {
    const now = requireDate(nowIso, 'nowIso');
    requireCount(maxAgeDays, 'maxAgeDays');
    const changes = [];

    for (const skill of this.#skills.values()) {
      if (skill.blocked || skill.tombstoned) continue;
      const lastChange = skill.history.at(-1)?.atIso ?? skill.lastActivityIso ?? skill.createdAtIso;
      if (now - Date.parse(lastChange) < maxAgeDays * DAY_MS) continue;
      if (skill.history.at(-1)?.atIso === new Date(now).toISOString()) continue;

      const previous = { tier: skill.tier, stage: skill.stage };
      const nextTier = SKILL_TIERS[SKILL_TIERS.indexOf(skill.tier) + 1];
      if (skill.stage === 'DEPRECATED' || skill.reuseCount === 0) {
        skill.stage = 'TOMBSTONED';
        skill.tombstoned = true;
        skill.autoLoad = false;
      } else if (skill.stage === 'ACTIVE' && skill.reuseCount >= MIN_REUSE && nextTier) {
        skill.tier = nextTier;
      } else {
        continue;
      }

      skill.history.push({ atIso: new Date(now).toISOString(), ...previous });
      changes.push(structuredClone(skill));
    }
    return changes;
  }
}
