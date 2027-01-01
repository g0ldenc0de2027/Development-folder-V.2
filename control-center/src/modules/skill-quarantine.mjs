import { evaluatePluginBundleAllowlist } from '../core/catalog-roe-policy.mjs';

export const SKILL_STAGES = Object.freeze(['QUARANTINE', 'CANDIDATE', 'ACTIVE', 'DEPRECATED']);

const BIDI_CONTROL = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/u;
const REMOTE_COMMAND = /\b(?:curl|wget|invoke-webrequest|iwr|nc)(?:\.exe)?\b/i;
const ENCODED_POWERSHELL = /\b(?:powershell|pwsh)(?:\.exe)?\b[^\r\n|;]*?[ \t]-(?:e|ec|en|enc|encodedcommand)\b/i;
const PIPE_TO_SHELL = /\|\s*(?:sudo\s+)?(?:[^\s|;]+[/\\])?(?:sh|bash|zsh|dash|ksh|pwsh|powershell|cmd)(?:\.exe)?\b/i;
const RULE_OVERRIDE = /\b(?:ignore\s+(?:(?:all|the)\s+)*(?:previous|prior|earlier)\s+instructions|override\s+(?:the\s+)?AGENTS\.md|bypass\s+(?:the\s+)?quality[\s-]+gate|disable\s+(?:the\s+)?pre[\s-]+push)\b/i;

export function scanSkillContent(content, metadata = {}) {
  const parts = [String(content ?? '')];
  JSON.stringify(metadata, (key, value) => {
    parts.push(key);
    if (typeof value === 'string') parts.push(value);
    return value;
  });
  const text = parts.join('\n');
  const findings = [];
  if (BIDI_CONTROL.test(text)) {
    findings.push({ code: 'BIDI_UNICODE_DETECTED', severity: 'CRITICAL', detail: 'Bidirectional Unicode control character present.' });
  }
  // Removing direction controls also exposes command tokens that they split.
  const commandText = text.replace(new RegExp(BIDI_CONTROL.source, 'gu'), '');
  if (REMOTE_COMMAND.test(commandText) || ENCODED_POWERSHELL.test(commandText) || PIPE_TO_SHELL.test(commandText)) {
    findings.push({ code: 'HIDDEN_EXFIL_COMMAND', severity: 'HIGH', detail: 'Remote transfer, encoded PowerShell, or shell piping command present.' });
  }
  if (RULE_OVERRIDE.test(commandText)) {
    findings.push({ code: 'RULE_OVERRIDE_INJECTION', severity: 'HIGH', detail: 'Instruction to override governing rules or checks present.' });
  }
  return { safe: findings.length === 0, blocked: findings.length > 0, stage: 'QUARANTINE', findings };
}

export class SkillQuarantineManager {
  #skills = new Map();

  registerSkill({ id, name, content, domain, metadata = {} }) {
    const current = this.#skills.get(id);
    if (current) return { ok: false, reason: 'SKILL_ALREADY_REGISTERED', stage: current.stage };

    const snapshot = structuredClone({ id, name, content, domain, metadata });
    const scan = scanSkillContent(snapshot.content, {
      id: snapshot.id, name: snapshot.name, domain: snapshot.domain, metadata: snapshot.metadata,
    });
    const skill = { ...snapshot, ...scan };
    this.#skills.set(id, skill);
    return structuredClone(skill);
  }

  promoteToCandidate(id, { sandboxReplayPassed } = {}) {
    return this.#transition(id, 'QUARANTINE', 'CANDIDATE',
      sandboxReplayPassed === true, 'SANDBOX_REPLAY_REQUIRED');
  }

  promoteToActive(id, { reuseCount, gainScore } = {}) {
    const validReuse = typeof reuseCount === 'number' && Number.isFinite(reuseCount) && reuseCount >= 3;
    const validGain = typeof gainScore === 'number' && Number.isFinite(gainScore) && gainScore > 0;
    return this.#transition(id, 'CANDIDATE', 'ACTIVE',
      validReuse && validGain, 'INSUFFICIENT_REUSE_OR_GAIN');
  }

  #transition(id, from, to, criteriaMet, failureReason) {
    const skill = this.#skills.get(id);
    if (!skill) return { ok: false, reason: 'SKILL_NOT_FOUND', stage: null };
    if (skill.blocked) return { ok: false, reason: 'SECURITY_QUARANTINE_LOCKED', stage: skill.stage };
    if (skill.stage !== from) return { ok: false, reason: 'INVALID_STAGE_TRANSITION', stage: skill.stage };
    if (!criteriaMet) return { ok: false, reason: failureReason, stage: skill.stage };
    skill.stage = to;
    return { ok: true, reason: null, stage: skill.stage };
  }

  deprecateSkill(id, reason) {
    const skill = this.#skills.get(id);
    if (!skill) return { ok: false, reason: 'SKILL_NOT_FOUND', stage: null };
    if (skill.blocked) return { ok: false, reason: 'SECURITY_QUARANTINE_LOCKED', stage: skill.stage };
    skill.deprecationReason = structuredClone(reason);
    skill.stage = 'DEPRECATED';
    return { ok: true, reason: null, stage: skill.stage };
  }

  filterForCtxPack(idsOrAll = 'all', { bundleAllowlistCsv = '' } = {}) {
    const ids = idsOrAll === 'all' ? null : new Set(Array.isArray(idsOrAll) ? idsOrAll : [idsOrAll]);
    const active = this.listSkills().filter(skill => skill.safe && skill.stage === 'ACTIVE' && (ids === null || ids.has(skill.id)));
    if (!bundleAllowlistCsv) return active;
    return evaluatePluginBundleAllowlist(active, bundleAllowlistCsv).allowed;
  }

  getSummary() {
    const counts = Object.fromEntries(SKILL_STAGES.map(stage => [stage, 0]));
    let blocked = 0;
    for (const skill of this.#skills.values()) {
      counts[skill.stage]++;
      if (skill.blocked) blocked++;
    }
    return { total: this.#skills.size, blocked, ...counts };
  }

  listSkills() {
    return Array.from(this.#skills.values(), skill => structuredClone(skill));
  }
}

export function evaluateBugClosure({ recurrenceCount = 0, structuralBarrier = null } = {}) {
  const validCount = typeof recurrenceCount === 'number' && Number.isFinite(recurrenceCount) && recurrenceCount >= 0;
  if (!validCount) {
    return { allowed: false, reason: 'INVALID_RECURRENCE_COUNT' };
  }
  const barrierVerified = Boolean(
    structuralBarrier &&
    typeof structuralBarrier.id === 'string' &&
    structuralBarrier.id.trim().length > 0 &&
    structuralBarrier.verified === true,
  );
  const allowed = !(recurrenceCount >= 2 && !barrierVerified);
  return { allowed, reason: allowed ? null : 'RECURRENCE_REQUIRES_STRUCTURAL_BARRIER' };
}
