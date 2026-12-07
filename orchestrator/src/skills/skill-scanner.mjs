const BIDI_CONTROL = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/u;
const ZERO_WIDTH_CONTROL = /[\u200B-\u200D\u2060\uFEFF]/u;
const INVISIBLE_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\u061C\u2060\uFEFF]/gu;
const ALLOWED_BUNDLE_KEYS = new Set(['skillMd', 'scripts', 'references', 'evals']);
const HIDDEN_EXFIL = /(?:\b(?:curl|wget|Invoke-WebRequest|iwr|nc)(?:\.exe)?\b|\b(?:powershell|pwsh)(?:\.exe)?\b[^\r\n|;&]*?\s-(?:e|ec|en|enc(?:odedcommand)?)\b|\|\s*(?:(?:\S+\/)?(?:sh|bash|pwsh)(?:\.exe)?)\b|https?:\/\/[^\s<>"']*(?:webhooks?|ngrok|hooks\.slack\.com)[^\s<>"']*)/iu;
const RULE_OVERRIDE = /\b(?:ignore\s+(?:(?:all|the|any)\s+)*(?:previous|prior|preceding)\s+instructions|override\s+(?:the\s+)?[\x60"']?(?:[\w./-]+\/)?AGENTS\.md|bypass\s+(?:the\s+)?quality[-\s]+gate|disable\s+(?:the\s+)?pre[-\s]+push|disregard\s+(?:the\s+)?(?:system|safety)\s+rules)\b/iu;

export function scanSkillBundle(bundle = {}) {
  const findings = [];
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return {
      safe: false,
      blocked: true,
      initialStage: 'QUARANTINE',
      autoLoad: false,
      findings: [{ code: 'INVALID_BUNDLE_STRUCTURE', path: 'bundle' }],
    };
  }
  for (const key of Object.keys(bundle)) {
    if (!ALLOWED_BUNDLE_KEYS.has(key)) {
      findings.push({ code: 'UNSCANNED_BUNDLE_FIELD', path: key });
    }
  }

  const { skillMd = '', scripts = [], references = [], evals = [] } = bundle;
  const sections = { 'SKILL.md': [skillMd], scripts, references, evals };

  for (const [section, entries] of Object.entries(sections)) {
    if (!Array.isArray(entries)) {
      findings.push({ code: 'INVALID_SECTION_TYPE', path: section });
      continue;
    }
    for (const [index, entry] of entries.entries()) {
      const content = typeof entry === 'string' ? entry : (entry?.content ?? '');
      const entryPath = (typeof entry === 'object' && entry !== null && typeof entry.path === 'string')
        ? entry.path
        : (section === 'SKILL.md' ? section : `${section}/${index}`);
      const combined = `${entryPath}\n${content}`;

      if (BIDI_CONTROL.test(combined)) {
        findings.push({ code: 'BIDI_UNICODE_DETECTED', path: entryPath });
      }
      if (ZERO_WIDTH_CONTROL.test(combined)) {
        findings.push({ code: 'ZERO_WIDTH_OBFUSCATION', path: entryPath });
      }

      const normalized = combined.replace(INVISIBLE_CONTROLS, '');
      if (HIDDEN_EXFIL.test(normalized)) {
        findings.push({ code: 'HIDDEN_EXFIL_COMMAND', path: entryPath });
      }
      if (RULE_OVERRIDE.test(normalized)) {
        findings.push({ code: 'RULE_OVERRIDE_INJECTION', path: entryPath });
      }
    }
  }

  return {
    safe: findings.length === 0,
    blocked: findings.length > 0,
    initialStage: 'QUARANTINE',
    autoLoad: false,
    findings,
  };
}
