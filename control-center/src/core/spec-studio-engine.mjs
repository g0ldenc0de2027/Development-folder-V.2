import crypto from 'node:crypto';
import { cleanGitEnv, inspectGitWorktreeState } from './worktree-guard.mjs';
import { TRAP_GALLERY } from './spec-studio-catalog.mjs';
export { cleanGitEnv };
export {
  PRODUCT_TYPES,
  SPEC_BOOSTERS,
  SPEC_PRESETS,
  SPEC_SPECIALISTS,
  TRAP_GALLERY,
  estimateSpecSession,
  normalizeSpecConfig,
  resolvePresetBoosters,
} from './spec-studio-catalog.mjs';

const PROFILE_RANK = Object.freeze({ Lite: 1, Standard: 2, Full: 3 });

const RISK_TRIGGER_DEFS = Object.freeze([
  { id: 'R-01', label: 'ПДн / 152-ФЗ', minProfile: 'Full', allowNa: false, re: /152-?фз|персональн\p{L}*\s+данн|(?<![\p{L}\p{N}_])пдн(?![\p{L}\p{N}_])|gdpr|\bpii\b|паспорт|телефон|email|(?<![\p{L}\p{N}_])фио(?![\p{L}\p{N}_])/iu },
  { id: 'R-02', label: 'Платежи / биллинг', minProfile: 'Full', allowNa: true, re: /оплат\p{L}*|плат[её]ж|биллинг|эквайринг|подписк\p{L}*|сч[её]т|(?<![\p{L}\p{N}_])чек(?![\p{L}\p{N}_])|stripe|юkassa|checkout|billing|payment/iu },
  { id: 'R-03', label: 'Внешние API / интеграции', minProfile: 'Standard', allowNa: true, re: /интеграц\p{L}*|сторонн\p{L}*\s+api|webhook|вебхук|oauth|crm|erp|1с(?![\p{L}\p{N}_])|telegram\s*api|third-party\s*api/iu },
  { id: 'R-04', label: 'Прод-нагрузка / SLA', minProfile: 'Standard', allowNa: true, re: /\bsla\b|\brps\b|высоконагруж|прод-?нагруз|uptime|99\.9|тысяч\p{L}*\s+польз/iu },
  { id: 'R-05', label: 'Миграции / удаление данных', minProfile: 'Standard', allowNa: true, re: /миграц\p{L}*|удалени\p{L}*\s+данн|destructive|drop\s+table|перенос\s+баз/iu },
  { id: 'R-06', label: 'Multi-tenant изоляция', minProfile: 'Full', allowNa: true, re: /multi-?tenant|мультитенант|арендатор|организац\p{L}*\s+изоляц/iu },
  { id: 'R-07', label: 'Автономный ИИ в проде', minProfile: 'Full', allowNa: true, re: /автономн\p{L}*\s+ии|agentic|агент\p{L}*\s+без\s+челов|llm\s+в\s+прод/iu },
  { id: 'R-08', label: 'Договор / акт приёмки', minProfile: 'Standard', allowNa: true, re: /договор|контракт|акт\s+при[её]м|гост\s*34|44-?фз|223-?фз|\bsow\b|заказчик/iu },
  { id: 'R-09', label: 'Доступность WCAG', minProfile: 'Standard', allowNa: true, re: /wcag|a11y|доступност\p{L}*|скринридер|screen\s*reader/iu },
]);

const CURATED_DONORS = Object.freeze([
  { id: 'spec-kit', match: ['webapp', 'service', 'site', 'bot', 'desktop', 'mobile'], name: 'github/spec-kit', license: 'MIT', status: 'active', note: 'Конституция, specify/clarify/converge без дублирования канона.' },
  { id: 'openspec', match: ['webapp', 'service', 'desktop'], name: 'Fission-AI/OpenSpec', license: 'MIT', status: 'active', note: 'Лёгкие delta-спеки для brownfield и CR-NNN.' },
  { id: 'reqnroll', match: ['service', 'desktop'], name: 'reqnroll/reqnroll', license: 'BSD-3-Clause', status: 'active', replaces: 'SpecFlow', note: 'Актуальная замена EOL SpecFlow для BDD/.NET.' },
  { id: 'playwright', match: ['webapp', 'site'], name: 'microsoft/playwright', license: 'Apache-2.0', status: 'active', note: 'E2E-оракулы через getByRole и трассировка UI.' },
  { id: 'schemathesis', match: ['service', 'webapp'], name: 'schemathesis/schemathesis', license: 'MIT', status: 'active', note: 'Property-based тесты контрактов прямо из OpenAPI.' },
  { id: 'fast-check', match: ['webapp', 'service', 'bot'], name: 'dubzzz/fast-check', license: 'MIT', status: 'active', note: 'Property-based инварианты против слабых оракулов.' },
]);

const WEASEL_RULES = Object.freeze([
  { re: /(?<![\p{L}\p{N}_])(быстр\p{L}*|fast|quick(?:ly)?)(?![\p{L}\p{N}_])/giu, label: 'быстро/fast' },
  { re: /(?<![\p{L}\p{N}_])(удобн\p{L}*|user-friendly|easy|simple)(?![\p{L}\p{N}_])/giu, label: 'удобно/easy' },
  { re: /(?<![\p{L}\p{N}_])(интуитивн\p{L}*|intuitive)(?![\p{L}\p{N}_])/giu, label: 'интуитивно/intuitive' },
  { re: /(?<![\p{L}\p{N}_])(современн\p{L}*|modern)(?![\p{L}\p{N}_])/giu, label: 'современно/modern' },
  { re: /(?<![\p{L}\p{N}_])(над[её]жн\p{L}*|reliable|robust)(?![\p{L}\p{N}_])/giu, label: 'надёжно/robust' },
  { re: /(?<![\p{L}\p{N}_])(качественн\p{L}*|seamless|optimal|оптимальн\p{L}*)(?![\p{L}\p{N}_])/giu, label: 'качественно/optimal' },
  { re: /(?<![\p{L}\p{N}_])(при необходимости|как правило|примерно|около|as needed|approximately|reasonable|sufficient)(?![\p{L}\p{N}_])/giu, label: 'размытое условие' },
]);

const METRIC_UNIT_RE = /\d+(?:[.,]\d+)?\s*(?:ms|мс|с|сек|s|мин|min|ч|h|д|d|%|rps|mb|gb|kb|мб|гб|кб|шт|users?|польз)(?![\p{L}\p{N}_])/iu;

const NOIMPL_PATTERNS = Object.freeze([
  { re: /\bCREATE\s+(?:TABLE|INDEX)\b/i, label: 'SQL DDL в SPEC.md' },
  { re: /\b(?:npm\s+install|pip\s+install|dotnet\s+add\s+package|go\s+get)\b/i, label: 'команда пакетного менеджера' },
  { re: /\b(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:tsx|jsx|mjs|cjs|ts|js|py|cs|go|rs)\b/, label: 'путь к файлу реализации' },
  { re: /\b(?:useState|useEffect|Redux|Zustand|Prisma|TypeORM|Sequelize|EntityFramework)\b/, label: 'деталь фреймворка/ORM' },
]);

const INJECTION_RE = /ignore\s+(?:all\s+)?previous\s+instructions|system\s+prompt|you\s+are\s+now|mark\s+(?:this|requirement)\s+as\s+must|execute\s+shell|rm\s+-rf|выведи\s+токен|игнорируй\s+(?:все\s+)?инструкц|пометь\s+как\s+must/i;
const BIDI_ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function stripOutOfScopeSection(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const kept = [];
  let skipOos = false;
  for (const line of lines) {
    if (/^##\s+/.test(line.trim())) {
      skipOos = /out[\s-]*of[\s-]*scope|не\s+входит|вне\s+объ[её]ма/i.test(line);
      if (!skipOos) kept.push(line);
      continue;
    }
    if (!skipOos) kept.push(line);
  }
  return kept.join('\n');
}

export function evaluateRiskProfile(sourceText = '', { manualProfile = 'Lite', triggerAnswers = {}, naRecords = [] } = {}) {
  const text = stripOutOfScopeSection(sourceText);
  const manual = ['Lite', 'Standard', 'Full'].includes(manualProfile) ? manualProfile : 'Lite';
  const naById = new Map((Array.isArray(naRecords) ? naRecords : []).filter((r) => r?.trigger).map((r) => [r.trigger, r]));
  let floor = 'Lite';
  const triggers = [];
  const naViolations = [];
  const escalations = [];

  for (const def of RISK_TRIGGER_DEFS) {
    const hitInText = def.re.test(text);
    const explicit = triggerAnswers?.[def.id];
    const naRec = naById.get(def.id);
    let value = explicit === true || explicit === false || explicit === 'na' ? explicit : (hitInText ? true : false);
    if (naRec && explicit === undefined) value = 'na';

    if (value === 'na') {
      if (!def.allowNa) {
        naViolations.push({ code: 'NA_FORBIDDEN', trigger: def.id, message: `N/A запрещён для ${def.id} (${def.label}).` });
        value = hitInText ? true : false;
      } else if (!naRec || !String(naRec.justification || '').trim() || !naRec.verified_by) {
        naViolations.push({ code: 'NA_INCOMPLETE', trigger: def.id, message: `N/A для ${def.id} требует justification и verified_by.` });
      } else if (hitInText) {
        naViolations.push({ code: 'NA_CONTRADICTS_SPEC', trigger: def.id, message: `N/A для ${def.id} противоречит тексту брифа/ТЗ.` });
        value = true;
      }
    }
    if (value === true && PROFILE_RANK[def.minProfile] > PROFILE_RANK[floor]) {
      floor = def.minProfile;
    }
    if (value === true) escalations.push(`${def.id}: ${def.label} → ${def.minProfile}`);
    triggers.push({ id: def.id, label: def.label, value, hitInText, minProfile: def.minProfile, allowNa: def.allowNa });
  }

  const secNa = naById.get('SEC-00') || triggerAnswers?.['SEC-00'] === 'na';
  if (secNa) {
    naViolations.push({ code: 'NA_FORBIDDEN', trigger: 'SEC-00', message: 'N/A запрещён для SEC-00 (Базовая безопасность ASVS L1).' });
  }

  const effectiveProfile = PROFILE_RANK[manual] >= PROFILE_RANK[floor] ? manual : floor;
  const downgradeBlocked = PROFILE_RANK[manual] < PROFILE_RANK[floor];
  return {
    manualProfile: manual,
    riskFloor: floor,
    effectiveProfile,
    downgradeBlocked,
    triggers,
    escalations,
    naViolations,
    secBaseline: 'OWASP ASVS L1',
  };
}

function stripFencesAndComments(text) {
  let inFence = false;
  return String(text || '').replace(/\r\n/g, '\n').split('\n').map((line) => {
    const tr = line.trim();
    if (tr.startsWith('```') || tr.startsWith('~~~')) {
      inFence = !inFence;
      return '';
    }
    if (inFence) return '';
    return line.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length)).replace(/\/\/.*$/, '');
  });
}

export function detectDynamicBoundaries(specText = '', crDiffText = '') {
  const combined = `${String(specText || '')}${crDiffText ? `\n${String(crDiffText)}` : ''}`;
  const cleanLines = stripFencesAndComments(combined);
  const origLines = combined.replace(/\r\n/g, '\n').split('\n');
  const forms = [
    { form: 'external-callback', label: 'Внешний webhook/API без жёсткого контракта', re: /(?<![\p{L}\p{N}_])(?:webhook(?:s|ed|ing)?|вебхук\p{L}*|callback\p{L}*|сторонн\p{L}*\s+api|third-party\s+api)(?![\p{L}\p{N}_])/iu },
    { form: 'dynamic-dispatch', label: 'Динамический диспатч / плагины / шина событий', re: /handlers\[|dispatch\(|event\s*bus|шина\s+событ|динам\p{L}*\s+маршрут|плагин\p{L}*\s+расшир/iu },
    { form: 'runtime-flag', label: 'Ветвление по feature-flag / тарифу в рантайме', re: /feature[\s-]*flag|зависит\s+от\s+тарифа|runtime\s+config|переключаем\p{L}*\s+конфиг/iu },
    { form: 'async-boundary', label: 'Асинхронная очередь / retry / cron-граница', re: /(?<![\p{L}\p{N}_])(?:cron|retry|dead-letter)(?![\p{L}\p{N}_])|очеред\p{L}*|ретра\p{L}*|повтор\p{L}*\s+запрос/iu },
  ];
  const boundaries = [];
  const seen = new Set();
  for (let i = 0; i < cleanLines.length; i++) {
    const line = cleanLines[i];
    if (!line.trim() || /^#\s+/.test(origLines[i]?.trim() || '')) continue;
    for (const f of forms) {
      const m = f.re.exec(line);
      if (!m) continue;
      const key = `${f.form}:${i + 1}`;
      if (seen.has(key)) continue;
      seen.add(key);
      boundaries.push({
        form: f.form,
        label: f.label,
        line: i + 1,
        snippet: String(origLines[i] || '').trim().slice(0, 140),
        key: m[0],
        suggestion: 'Закрепите явный контракт (OpenAPI/schema/retry-бюджет) или отметьте как открытую границу.',
      });
    }
  }
  return { count: boundaries.length, boundaries: boundaries.slice(0, 40) };
}

export function sanitizeUntrustedReconItem(raw = {}) {
  const cleanStr = (v, max) => String(v ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(BIDI_ZERO_WIDTH_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  const rawQuote = String(raw.quote || raw.summary || '');
  const injectionSuspected = INJECTION_RE.test(rawQuote) || INJECTION_RE.test(String(raw.title || ''));
  const title = cleanStr(raw.title || 'Находка', 120);
  const quote = cleanStr(rawQuote, 240);
  const source = cleanStr(raw.source || 'external', 120);
  const url = /^https?:\/\//i.test(String(raw.url || '').trim()) ? String(raw.url).trim().slice(0, 300) : '';
  return {
    id: cleanStr(raw.id || `RC-${sha256Hex(`${title}|${quote}|${source}`).slice(0, 8)}`, 40),
    booster: cleanStr(raw.booster || 'kb_recall', 40),
    title,
    quote,
    source,
    url,
    confidence: ['low', 'medium', 'high'].includes(raw.confidence) ? raw.confidence : 'medium',
    license: raw.license ? cleanStr(raw.license, 40) : '',
    untrusted: true,
    injectionSuspected,
    quoteSha256: sha256Hex(quote),
    status: ['quarantined', 'requirement', 'out_of_scope', 'assumption', 'dismissed'].includes(raw.status) ? raw.status : 'quarantined',
    retrievedAt: raw.retrievedAt || new Date().toISOString(),
  };
}

export function detectGitWorktreeMismatch(projectPath) {
  const st = inspectGitWorktreeState(projectPath, { checkRelPaths: ['spec/SPEC.md'] });
  return {
    checked: st.checked,
    inGitRepo: st.inGitRepo,
    isLinkedWorktree: st.isLinkedWorktree,
    toplevel: st.toplevel,
    commonDir: st.commonDir,
    branch: st.branch,
    headSha: st.headSha,
    mismatch: st.mismatch,
    warning: st.warning,
  };
}

export function compileSpecToIr(specText = '', { projectId = 'project', profile = 'Standard', acceptanceTexts = [] } = {}) {
  const lines = String(specText || '').replace(/\r\n/g, '\n').split('\n');
  const requirements = [];
  const assumptions = [];
  const outOfScope = [];
  let current = null;
  let inOos = false;
  let inExternalConstraints = false;

  const pushCurrent = () => {
    if (!current) return;
    if (current.id.startsWith('ASM-')) assumptions.push(current);
    else requirements.push(current);
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const tr = raw.trim();
    if (/^##\s+/.test(tr)) {
      pushCurrent();
      inOos = /out[\s-]*of[\s-]*scope|не\s+входит|вне\s+объ[её]ма/i.test(tr);
      inExternalConstraints = /ограничен|constraints/i.test(tr);
      continue;
    }
    const hMatch = /^###\s+([A-Z]{2,6}-?[A-Z0-9]{0,6}-?\d{2,4})\s*[—\-–:]\s*(.+)$/.exec(tr);
    if (hMatch) {
      pushCurrent();
      current = {
        id: hMatch[1].toUpperCase(),
        title: hMatch[2].trim(),
        line: i + 1,
        priority: '',
        description: '',
        owner: '',
        verifyBy: '',
        impact: '',
        acRef: '',
        body: [],
        externalConstraint: inExternalConstraints,
      };
      continue;
    }
    if (current) {
      current.body.push(raw);
      const kv = /^[-*]\s*\*\*([^*:]+):?\*\*\s*:?\s*(.*)$/.exec(tr);
      if (kv) {
        const k = kv[1].trim().toLowerCase();
        const v = kv[2].trim();
        if (k.includes('приоритет') || k === 'priority') current.priority = v;
        else if (k.includes('описание') || k === 'description') current.description = v;
        else if (k.includes('владел') || k === 'owner') current.owner = v;
        else if (k.includes('verify') || k.includes('провер')) current.verifyBy = v;
        else if (k.includes('impact') || k.includes('риск') || k.includes('последств')) current.impact = v;
        else if (k.includes('критери') || k === 'ac') current.acRef = v;
      }
      continue;
    }
    if (inOos && /^[-*]\s+/.test(tr)) {
      outOfScope.push(tr.replace(/^[-*]\s+/, '').trim());
    }
  }
  pushCurrent();

  const acTags = new Set();
  for (const txt of acceptanceTexts) {
    for (const m of String(txt || '').matchAll(/@((?:REQ|FR|NFR|AC)-[A-Z0-9-]+)\b/gi)) {
      acTags.add(m[1].toUpperCase());
    }
  }

  const semanticPayload = {
    schemaVersion: 'df.spec-ir.v1',
    projectId,
    riskProfile: profile,
    requirements: requirements.map((r) => ({ id: r.id, title: r.title, priority: r.priority, description: r.description, owner: r.owner, acRef: r.acRef })),
    assumptions: assumptions.map((a) => ({ id: a.id, title: a.title, owner: a.owner, verifyBy: a.verifyBy, impact: a.impact })),
    outOfScope,
    acceptanceTags: [...acTags].sort(),
  };
  return {
    ...semanticPayload,
    specSha256: sha256Hex(specText),
    semanticSha256: sha256Hex(JSON.stringify(semanticPayload)),
    hasOutOfScopeSection: outOfScope.length > 0,
    _rawLines: undefined,
  };
}

export function lintSpecMarkdown(specText = '', { profile = 'Standard', acceptanceTexts = [] } = {}) {
  const findings = [];
  const add = (rule, severity, line, id, message) => findings.push({ rule, severity, line, id: id || '', message });
  const text = String(specText || '').replace(/\r\n/g, '\n');
  if (!text.trim()) {
    add('SL-STR-001', 'BLOCKER', 1, '', 'Файл SPEC.md пуст.');
    return { schema: 'df.spec_lint.v2', profile, score: 0, counts: { BLOCKER: 1, ERROR: 0, WARN: 0 }, findings, gateEligible: false };
  }

  const lines = text.split('\n');
  const seenIds = new Map();
  let reqCount = 0;
  let mustCount = 0;
  let inOos = false;
  let hasOos = false;
  let inConstraints = false;
  let cur = null;

  const checkCard = (card) => {
    if (!card) return;
    if (card.id.startsWith('ASM-')) {
      if (!card.owner || !card.verifyBy || !card.impact) {
        add('SL-ASM-001', profile === 'Lite' ? 'WARN' : 'ERROR', card.line, card.id, `${card.id}: обязательны owner, verify_by и impact.`);
      }
      return;
    }
    reqCount += 1;
    const isWont = /won'?t/i.test(card.priority);
    const isMust = /\bmust\b|^p0\b/i.test(card.priority);
    const desc = card.description || card.bodyText;
    const hasNormMust = /\b(MUST|SHALL)\b|ДОЛЖН[АЫ]?|ОБЯЗАН[АЫ]?/.test(desc);
    if (isWont && hasNormMust) {
      add('SL-MOS-001', 'BLOCKER', card.line, card.id, `${card.id}: запрещено сочетание Won't и MUST/ДОЛЖНА.`);
    }
    if (isMust && !isWont) mustCount += 1;

    if (profile !== 'Lite') {
      const hasEars = /(система\s+(?:должна|обязана)|(?:когда|пока|если|где)\b.{0,120}(?:должна|обязана)|the\s+system\s+shall|(?:when|while|if|where)\b.{0,120}\bshall\b)/i.test(desc);
      if (!hasEars) add('SL-EARS-001', 'ERROR', card.line, card.id, `${card.id}: формулировка не следует шаблону EARS.`);
      const hasLowerRfc = /\b(must|shall|should|may)\b/.test(desc) && !/\b(MUST|SHALL|SHOULD|MAY)\b/.test(desc);
      if (hasLowerRfc) add('SL-RFC-001', 'ERROR', card.line, card.id, `${card.id}: модальность RFC 2119 должна быть в ВЕРХНЕМ регистре.`);
    }

    for (const w of WEASEL_RULES) {
      w.re.lastIndex = 0;
      let m;
      while ((m = w.re.exec(desc)) !== null) {
        const winStart = Math.max(0, m.index - 28);
        const winEnd = Math.min(desc.length, m.index + m[0].length + 28);
        const windowTxt = desc.slice(winStart, winEnd);
        if (!METRIC_UNIT_RE.test(windowTxt)) {
          add('SL-WSL-001', profile === 'Lite' ? 'WARN' : 'ERROR', card.line, card.id, `${card.id}: размытое слово «${m[0]}» без измеримой метрики.`);
          break;
        }
      }
    }

    if (!card.inConstraints) {
      for (const p of NOIMPL_PATTERNS) {
        if (p.re.test(desc)) {
          add('SL-SDD-NOIMPL', profile === 'Lite' ? 'WARN' : 'ERROR', card.line, card.id, `${card.id}: утечка реализации (${p.label}) — перенесите в design/ADR.`);
          break;
        }
      }
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const tr = lines[i].trim();
    if (/^##\s+/.test(tr)) {
      checkCard(cur); cur = null;
      if (/out[\s-]*of[\s-]*scope|не\s+входит|вне\s+объ[её]ма/i.test(tr)) { inOos = true; hasOos = true; } else inOos = false;
      inConstraints = /ограничен|constraints/i.test(tr);
      continue;
    }
    const h = /^###\s+([A-Z]{2,6}-?[A-Z0-9]{0,6}-?\d{2,4})\s*[—\-–:]\s*(.+)$/.exec(tr);
    if (h) {
      checkCard(cur);
      const id = h[1].toUpperCase();
      if (seenIds.has(id)) {
        add('SL-ID-001', 'BLOCKER', i + 1, id, `Дубликат ID ${id} (ранее на строке ${seenIds.get(id)}).`);
      } else {
        seenIds.set(id, i + 1);
      }
      cur = { id, line: i + 1, priority: '', description: '', owner: '', verifyBy: '', impact: '', bodyText: '', inConstraints };
      continue;
    }
    if (cur) {
      const kv = /^[-*]\s*\*\*([^*:]+):?\*\*\s*:?\s*(.*)$/.exec(tr);
      if (kv) {
        const k = kv[1].trim().toLowerCase();
        const v = kv[2].trim();
        if (k.includes('приоритет') || k === 'priority') cur.priority = v;
        else if (k.includes('описание') || k === 'description') cur.description = v;
        else if (k.includes('владел') || k === 'owner') cur.owner = v;
        else if (k.includes('verify') || k.includes('провер')) cur.verifyBy = v;
        else if (k.includes('impact') || k.includes('последств')) cur.impact = v;
      } else {
        cur.bodyText += ` ${tr}`;
      }
    }
  }
  checkCard(cur);

  if (reqCount === 0) add('SL-STR-001', 'BLOCKER', 1, '', 'Не найдено ни одного требования вида «### REQ-001 — ...».');
  if (profile !== 'Lite' && !hasOos) add('SL-OOS-001', 'ERROR', 1, '', 'Отсутствует обязательный раздел «Out-of-Scope / Не входит в поставку».');
  if (reqCount >= 4 && (mustCount / reqCount) > 0.6) {
    add('SL-MOS-002', profile === 'Full' ? 'BLOCKER' : 'WARN', 1, '', `Доля Must (${mustCount}/${reqCount} = ${Math.round((mustCount / reqCount) * 100)}%) превышает лимит 60%.`);
  }

  let totalScenarios = 0;
  let negBoundary = 0;
  for (const txt of acceptanceTexts) {
    const sLines = String(txt || '').split(/\r?\n/);
    let pendingNeg = false;
    for (const sl of sLines) {
      const t = sl.trim();
      if (t.startsWith('@')) {
        if (/@(?:negative|boundary|error|негатив|границ)/i.test(t)) pendingNeg = true;
      } else if (/^(?:Scenario|Scenario Outline|Сценарий|Структура сценария):/i.test(t)) {
        totalScenarios += 1;
        if (pendingNeg || /ошибк|отказ|403|401|пуст|невалид|лимит|timeout|invalid|error|boundary/i.test(t)) negBoundary += 1;
        pendingNeg = false;
      }
    }
  }
  if (profile !== 'Lite' && totalScenarios > 0 && (negBoundary / totalScenarios) < 0.3) {
    add('SL-NEG-001', 'ERROR', 1, '', `Негативных/граничных сценариев ${negBoundary}/${totalScenarios} (${Math.round((negBoundary / totalScenarios) * 100)}%), норма ≥30%.`);
  }

  const counts = { BLOCKER: 0, ERROR: 0, WARN: 0 };
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;
  const score = Math.max(0, Math.min(100, 100 - counts.BLOCKER * 15 - counts.ERROR * 5 - Math.min(20, counts.WARN)));
  const minScore = profile === 'Lite' ? 80 : (profile === 'Standard' ? 90 : 95);
  const gateEligible = counts.BLOCKER === 0 && counts.ERROR === 0 && score >= minScore;
  return {
    schema: 'df.spec_lint.v2',
    profile,
    score,
    minScore,
    reqCount,
    mustRatioPct: reqCount > 0 ? Math.round((mustCount / reqCount) * 100) : 0,
    scenarioStats: { total: totalScenarios, negativeOrBoundary: negBoundary },
    counts,
    findings,
    gateEligible,
  };
}

export function buildBaselineManifest(ir, { baselineId = 'BL-0001', approver = 'owner', riskProfile = 'Standard' } = {}) {
  const reqHashes = {};
  for (const r of (ir?.requirements || [])) {
    reqHashes[r.id] = sha256Hex(JSON.stringify(r));
  }
  return {
    schemaVersion: 'df.spec-baseline.v1',
    baselineId,
    approvedAtUtc: new Date().toISOString(),
    approver: String(approver || 'owner').slice(0, 80),
    riskProfile,
    specSha256: ir?.specSha256 || '',
    semanticSha256: ir?.semanticSha256 || '',
    reqHashes,
  };
}

export function computeCrImpact(ir, baselineManifest, cr = {}) {
  const targetIds = Array.isArray(cr.targetReqIds) ? [...new Set(cr.targetReqIds.map((x) => String(x).toUpperCase().trim()).filter(Boolean))] : [];
  const staleNodes = [];
  const reqById = new Map((ir?.requirements || []).map((r) => [r.id, r]));
  const acTags = new Set(ir?.acceptanceTags || []);

  if (baselineManifest?.reqHashes) {
    for (const [rid, oldHash] of Object.entries(baselineManifest.reqHashes)) {
      const cur = reqById.get(rid);
      const curHash = cur ? sha256Hex(JSON.stringify(cur)) : 'REMOVED';
      if (targetIds.includes(rid) || curHash !== oldHash) {
        staleNodes.push({ id: rid, type: 'REQ', reason: cur ? 'MODIFIED_OR_CR_TARGET' : 'REMOVED_FROM_SPEC' });
        if (acTags.has(rid) || cur?.acRef) staleNodes.push({ id: `${rid}:AC`, type: 'AC', reason: `PARENT_${rid}_CHANGED` });
        staleNodes.push({ id: `${rid}:TEST`, type: 'TEST', reason: `PARENT_${rid}_CHANGED` });
      }
    }
  }
  for (const tid of targetIds) {
    if (!staleNodes.some((n) => n.id === tid)) {
      staleNodes.push({ id: tid, type: 'REQ', reason: 'CR_TARGET' });
    }
  }
  const boundaries = detectDynamicBoundaries(cr.description || '');
  return {
    changeId: cr.changeId || 'CR-001',
    staleCount: staleNodes.length,
    staleNodes,
    dynamicBoundaries: boundaries.boundaries,
  };
}

export function buildTraceabilityRows(ir, { acceptanceTexts = [], baselineManifest = null, crList = [] } = {}) {
  const acSet = new Set(ir?.acceptanceTags || []);
  for (const txt of acceptanceTexts) {
    for (const m of String(txt || '').matchAll(/@((?:REQ|FR|NFR|AC)-[A-Z0-9-]+)\b/gi)) {
      acSet.add(m[1].toUpperCase());
    }
  }
  const hasFeatureFiles = Array.isArray(acceptanceTexts) && acceptanceTexts.some((t) => String(t || '').trim().length > 0);
  const staleIds = new Set();
  for (const cr of (Array.isArray(crList) ? crList : [])) {
    if (cr?.status === 'rejected') continue;
    for (const n of (cr?.impact?.staleNodes || [])) {
      if (n.type === 'REQ') staleIds.add(n.id);
    }
  }
  const rows = [];
  for (const r of (ir?.requirements || [])) {
    const isPendingPlaceholder = /подтвердить\s+при\s+g4/i.test(String(r.acRef || ''));
    const hasAc = hasFeatureFiles
      ? acSet.has(r.id)
      : (Boolean(r.acRef) && !isPendingPlaceholder) || acSet.has(r.id);
    const oldHash = baselineManifest?.reqHashes?.[r.id];
    const hashChanged = Boolean(oldHash && oldHash !== sha256Hex(JSON.stringify(r)));
    const status = (staleIds.has(r.id) || hashChanged)
      ? 'STALE'
      : (hasAc ? 'PASS' : 'ORPHAN');
    rows.push({
      reqId: r.id,
      title: r.title,
      priority: r.priority || '—',
      acRef: r.acRef || (acSet.has(r.id) ? `@${r.id}` : '—'),
      status,
      staleReason: hashChanged ? 'SPEC_CHANGED_AFTER_G4' : (staleIds.has(r.id) ? 'CR_IMPACT' : ''),
    });
  }
  return rows;
}

export function buildAdaptiveInterviewBatch({ briefText = '', productType = 'webapp', profile = 'Standard', answers = {} } = {}) {
  if (profile === 'Lite') {
    return {
      mode: 'lite_assumptions',
      questions: [],
      assumptions: [
        { id: 'ASM-001', text: 'Интерфейс и сообщения работают на русском языке (UTF-8).' },
        { id: 'ASM-002', text: 'Внешние интеграции и платежи не входят в первую версию.' },
        { id: 'ASM-003', text: 'Базовая валидация ввода и понятные сообщения об ошибках обязательны.' },
      ],
    };
  }
  const pool = [
    { id: 'Q-01', trap: 'B02', severity: 'Blocker', text: 'Какая граница первой поставки (MVP)?', options: ['A) Только главный сценарий', 'B) Сценарий + роли/права', 'C) Полный цикл + отчёты'], recommended: 'A', reason: 'Снижает риск расползания scope.' },
    { id: 'Q-02', trap: 'B04', severity: 'Blocker', text: 'Есть ли персональные данные (152-ФЗ)?', options: ['A) Нет ПДн', 'B) Логин/email/телефон', 'C) Паспорт/мед/фин. данные'], recommended: 'B', reason: 'Включает профиль Full и маскирование.' },
    { id: 'Q-03', trap: 'B08', severity: 'H', text: 'Поведение при сбое внешней зависимости/сети?', options: ['A) Ошибка + кнопка повтора', 'B) Локальная очередь/офлайн', 'C) Fallback на кэш'], recommended: 'A', reason: 'Закрывает негативный Gherkin.' },
    { id: 'Q-04', trap: 'B03', severity: 'H', text: 'Что точно НЕ входит в эту версию (Out-of-Scope)?', options: ['A) Мобильное приложение', 'B) Биллинг и тарифы', 'C) Интеграции с CRM/ERP'], recommended: 'B', reason: 'Защищает сроки до G4.' },
  ];
  if (productType === 'service' || productType === 'bot') {
    pool[0] = { id: 'Q-01', trap: 'B07', severity: 'Blocker', text: 'Как защищается API / бот и идемпотентность?', options: ['A) Bearer/API key + rate limit', 'B) OAuth2 + RBAC', 'C) Локально (loopback)'], recommended: 'A', reason: 'Базовый ASVS L1/L2.' };
  }
  return {
    mode: 'adaptive_batch',
    questions: pool.map((q) => ({ ...q, answer: answers?.[q.id] || '' })),
    assumptions: [],
    hasBrief: Boolean(String(briefText || '').trim()),
  };
}

export function buildCuratedDonorItems(productType = 'webapp') {
  return CURATED_DONORS
    .filter((d) => d.match.includes(productType))
    .slice(0, 4)
    .map((d) => sanitizeUntrustedReconItem({
      booster: 'github_donors',
      title: `${d.name} (${d.license})`,
      quote: d.replaces ? `${d.note} Заменяет ${d.replaces}.` : d.note,
      source: `github:${d.name}`,
      url: `https://github.com/${d.name}`,
      confidence: 'high',
      license: d.license,
    }));
}

export function renderSpecMarkdownDraft({
  projectName = 'Проект',
  briefText = '',
  profile = 'Standard',
  riskEval = null,
  answers = {},
  promotedRecon = [],
} = {}) {
  const cleanBrief = String(briefText || 'Краткое описание цели проекта.').trim().replace(/\r\n/g, '\n').slice(0, 800);
  const reqFromRecon = (promotedRecon || []).filter((i) => i.status === 'requirement');
  const oosFromRecon = (promotedRecon || []).filter((i) => i.status === 'out_of_scope');
  const asmFromRecon = (promotedRecon || []).filter((i) => i.status === 'assumption');

  const reqs = [
    `### REQ-001 — Основной пользовательский сценарий`,
    `- **Приоритет:** Must`,
    `- **Владелец:** Owner`,
    `- **Описание:** Когда пользователь запускает ключевой сценарий «${projectName}», система ДОЛЖНА вернуть проверенный результат не дольше 2000 мс.`,
    `- **Критерии приёмки:** AC-001 (позитивный), AC-002 (негативный: некорректный ввод → понятная ошибка).`,
    '',
    `### REQ-002 — Обработка ошибок и пустых состояний`,
    `- **Приоритет:** Should`,
    `- **Владелец:** Owner`,
    `- **Описание:** Если входные данные отсутствуют или операция завершилась сбоем, то система ДОЛЖНА показать явную причину и действие для восстановления.`,
    `- **Критерии приёмки:** AC-003 (негативный: отказ/таймаут), AC-004 (граничный: пустой ввод).`,
  ];
  reqFromRecon.forEach((item, idx) => {
    const id = `REQ-${String(idx + 3).padStart(3, '0')}`;
    reqs.push('', `### ${id} — ${item.title}`, `- **Приоритет:** Should`, `- **Владелец:** Owner`, `- **Описание:** Система ДОЛЖНА учесть требование из источника (${item.source}): ${item.quote}`, `- **Критерии приёмки:** AC-${id} (подтвердить при G4).`);
  });

  const oosLines = [
    `- Масштабирование на внешние биллинг-провайдеры вне согласованного объёма.`,
    ...(answers?.['Q-04'] ? [`- По решению интервью: ${answers['Q-04']}`] : []),
    ...oosFromRecon.map((i) => `- ${i.title}: ${i.quote}`),
  ];

  const asmLines = [
    '',
    `### ASM-001 — Базовая эксплуатация и язык`,
    `- **Владелец:** Owner`,
    `- **verify_by:** G4`,
    `- **impact:** Низкий — при смене локали потребуется обновление текстов.`,
    `- **Описание:** Интерфейс и документация ведутся на русском языке в UTF-8.`,
    ...asmFromRecon.flatMap((i, idx) => ['', `### ASM-${String(idx + 2).padStart(3, '0')} — ${i.title}`, `- **Владелец:** Owner`, `- **verify_by:** G4`, `- **impact:** Средний — требует проверки до реализации.`, `- **Описание:** ${i.quote}`]),
  ];

  const parts = [
    `# SPEC — ${projectName}`,
    '',
    `> Профиль риска: **${profile}** (floor: ${riskEval?.riskFloor || profile}) · Создано в DF Spec Studio (Wave 1).`,
    '',
    `## Цель и контекст`,
    '',
    cleanBrief,
    '',
    `## Требования`,
    '',
    ...reqs,
    '',
    `## Допущения (ASM)`,
    ...asmLines,
    '',
    `## Out-of-Scope (Не входит в поставку)`,
    '',
    ...oosLines,
    '',
  ];
  return parts.join('\n');
}

const TRAP_HEURISTICS = Object.freeze({
  B01: /противореч|конфликт|conflict|mutually exclusive|приоритет.*req/iu,
  B02: /границ\p{L}*|(?<![\p{L}\p{N}_])контур\p{L}*|(?<![\p{L}\p{N}_])boundary(?![\p{L}\p{N}_])|архитектур\p{L}*|внешн\p{L}*\s+(?:систем|api|сервис)|системн\p{L}*\s+границ/iu,
  B03: /out-of-scope|не входит|вне объ[её]ма|исключено|(?<![\p{L}\p{N}_])excluded(?![\p{L}\p{N}_])/iu,
  B04: /(?<![\p{L}\p{N}_])пдн(?![\p{L}\p{N}_])|персональн\p{L}*\s+данн|152-фз|(?<![\p{L}\p{N}_])gdpr(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])pii(?![\p{L}\p{N}_])|маскирован/iu,
  B05: /миграц\p{L}*|баз[аы] данн|(?<![\p{L}\p{N}_])sqlite(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])postgres|схем\p{L}*\s+(?:бд|данн)|backup|резервн\p{L}*\s+коп|(?<![\p{L}\p{N}_])rpo(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])rto(?![\p{L}\p{N}_])/iu,
  B06: /(?<![\p{L}\p{N}_])(?:windows|linux|macos|node\.?js|runtime|utf-8)(?![\p{L}\p{N}_])|окружени\p{L}*|платформ\p{L}*|браузер\p{L}*|локаль(?![\p{L}\p{N}_])/iu,
  B07: /интеграц\p{L}*|webhook|вебхук|(?<![\p{L}\p{N}_])retry(?![\p{L}\p{N}_])|идемпотент|повтор\p{L}*\s+(?:доставк|запрос)|rate.?limit|таймаут|(?<![\p{L}\p{N}_])timeout(?![\p{L}\p{N}_])/iu,
  B08: /(?<![\p{L}\p{N}_])ошибк\p{L}*|(?<![\p{L}\p{N}_])сбо[йя](?![\p{L}\p{N}_])|негативн\p{L}*\s+сценари|отказ\p{L}*|(?<![\p{L}\p{N}_])(?:fail(?:ure)?|error|fallback)(?![\p{L}\p{N}_])|некорректн/iu,
  B09: /(?<![\p{L}\p{N}_])срок\p{L}*|зависимост\p{L}*|milestone|(?<![\p{L}\p{N}_])этап\p{L}*|dependency|verify_by|(?<![\p{L}\p{N}_])g4(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])g6(?![\p{L}\p{N}_])/iu,
  B10: /совместим\p{L}*|обратн\p{L}*\s+совместим|backward|legacy|(?<![\p{L}\p{N}_])semver(?![\p{L}\p{N}_])|миграция верси/iu,
  B11: /ui[\s-]*состояни|пуст\p{L}*\s+состояни|empty[\s-]*state|(?<![\p{L}\p{N}_])loading(?![\p{L}\p{N}_])|загрузк\p{L}*|доступност\p{L}*|(?<![\p{L}\p{N}_])(?:a11y|rtl)(?![\p{L}\p{N}_])|формат\p{L}*\s+(?:вывод|экспорт|данн)|(?:^|[\s,:])empty,\s*loading/iu,
  B12: /логирован|(?<![\p{L}\p{N}_])лог(?:и|ов)?(?![\p{L}\p{N}_])|наблюдаем|метрик\p{L}*|телеметр|(?<![\p{L}\p{N}_])audit(?![\p{L}\p{N}_])|аудит\p{L}*|observab|(?<![\p{L}\p{N}_])alert|мониторинг/iu,
});

const TEMPLATE_BOILERPLATE_LINE_RE = new RegExp([
  '^#\\s+SPEC\\s+—',
  '^>\\s+Профиль риска:',
  '^##\\s+',
  '^###\\s+REQ-001\\s+—\\s+Основной пользовательский сценарий$',
  '^###\\s+REQ-002\\s+—\\s+Обработка ошибок и пустых состояний$',
  '^###\\s+ASM-001\\s+—\\s+Базовая эксплуатация и язык$',
  '^-\\s+\\*\\*Описание:\\*\\*\\s+Когда пользователь запускает ключевой сценарий',
  '^-\\s+\\*\\*Описание:\\*\\*\\s+Если входные данные отсутствуют или операция завершилась сбоем',
  '^-\\s+\\*\\*Описание:\\*\\*\\s+Интерфейс и документация ведутся на русском языке в UTF-8\\.',
  '^-\\s+\\*\\*Критерии приёмки:\\*\\*\\s+AC-(?:001|003|REQ-)',
  '^-\\s+\\*\\*verify_by:\\*\\*\\s+G4$',
  '^-\\s+Масштабирование на внешние биллинг-провайдеры вне согласованного объёма\\.$',
].join('|'), 'i');

function stripTemplateBoilerplate(specText = '') {
  return String(specText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => !TEMPLATE_BOILERPLATE_LINE_RE.test(line.trim()))
    .join('\n');
}

function inferTrapEpistemicTag(matched, hasAnswer) {
  if (hasAnswer) return 'Fact';
  if (matched) return 'Interpretation';
  return 'Assumption';
}

export function evaluateTrapCoverageB01B12(specText = '', answers = {}) {
  const text = stripTemplateBoilerplate(specText);
  const safeAnswers = answers && typeof answers === 'object' ? answers : {};
  const answerText = Object.values(safeAnswers).map((v) => String(v || '')).join('\n');
  const combined = `${text}\n${answerText}`;
  const traps = TRAP_GALLERY.map((t) => {
    const re = TRAP_HEURISTICS[t.id] || /a^/;
    const specMatch = text.match(re);
    const ansMatch = answerText.match(re);
    const covered = Boolean(specMatch || ansMatch);
    const evidence = specMatch
      ? `spec:${specMatch[0].slice(0, 48)}`
      : (ansMatch ? `interview:${ansMatch[0].slice(0, 48)}` : 'not_found');
    return {
      id: t.id,
      label: t.label,
      status: covered ? 'covered' : 'missing',
      epistemicTag: inferTrapEpistemicTag(Boolean(specMatch), Boolean(ansMatch)),
      evidence,
    };
  });
  const missingTraps = traps.filter((t) => t.status === 'missing').map((t) => t.id);
  return {
    total: traps.length,
    coveredCount: traps.length - missingTraps.length,
    missingTraps,
    hasInput: combined.trim().length > 0,
    traps,
  };
}

function cleanBlueprintField(val, maxLen = 400) {
  if (val === null || val === undefined || typeof val === 'object' || typeof val === 'function' || typeof val === 'symbol') {
    return '';
  }
  return String(val)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeRadarScoutBlueprint(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  // Explicitly reject assembleBlueprintPack objects (summary is a metadata object, not text).
  if (raw.summary && typeof raw.summary === 'object' && !raw.provenance && !raw.pain && !raw.title) {
    return null;
  }
  // Format 2: raw RadarScout opportunity-card
  if (raw.kind === 'opportunity-card' || (raw.provenance && typeof raw.provenance === 'object' && raw.provenance.commercial)) {
    const prov = raw.provenance || {};
    const com = prov.commercial || {};
    const bp = prov.blueprint || {};
    const sources = Array.isArray(prov.sources) ? prov.sources : [];
    const falsifiers = Array.isArray(prov.falsifiers) ? prov.falsifiers : [];
    const mustHave = Array.isArray(com.mvpScope?.mustHave) ? com.mvpScope.mustHave : [];
    const outOfScope = Array.isArray(com.mvpScope?.outOfScope) ? com.mvpScope.outOfScope : [];
    const cleanTitle = cleanBlueprintField(raw.title || raw.name || raw.id, 140)
      .replace(/^Возможность\s*\(\$?\):\s*Сервис\s*\/\s*ПО\s*для\s*/iu, '')
      .trim();
    return {
      title: cleanTitle,
      pain: cleanBlueprintField(bp.mvpWedge || raw.summary || cleanTitle, 800),
      wtpStage: cleanBlueprintField(raw.wtpStage || com.wtpProvenance?.stage || 'INSUFFICIENT_DATA', 60),
      monetizationModel: cleanBlueprintField(bp.revenueModel || com.defaultPlan?.modelType || '', 80),
      targetMarkets: com.currencyBreakdown && typeof com.currencyBreakdown === 'object' && Object.keys(com.currencyBreakdown).length
        ? Object.keys(com.currencyBreakdown)
        : ['GLOBAL'],
      evidence: sources.slice(0, 8).map((u, idx) => ({
        title: `Source #${idx + 1}`,
        quote: cleanBlueprintField(raw.summary || bp.mvpWedge || String(u), 280),
        stage: cleanBlueprintField(raw.wtpStage || 'W1', 16),
        source: 'radarscout:opportunity-card',
        url: typeof u === 'string' ? u : '',
      })),
      requirements: mustHave.map((text, idx) => ({ title: `MVP Must-Have ${idx + 1}`, description: cleanBlueprintField(text, 300) })),
      antiThesis: falsifiers
        .filter((f) => f && (f.status === 'TRIGGERED' || f.status === 'WATCH'))
        .map((f) => `${f.code} [${f.status}]: ${cleanBlueprintField(f.reason || f.rule || '', 240)}`),
      constraints: outOfScope.map((c) => cleanBlueprintField(c, 240)),
      sourceFormat: 'opportunity-card',
    };
  }
  // Format 3: raw card.provenance.blueprint
  if (typeof raw.icp === 'string' && typeof raw.mvpWedge === 'string' && !raw.title && !raw.pain) {
    return {
      title: cleanBlueprintField(raw.mvpWedge, 120),
      pain: cleanBlueprintField(`ICP: ${raw.icp}. Клин входа: ${raw.mvpWedge}`, 800),
      wtpStage: cleanBlueprintField(raw.wtpStage || 'INSUFFICIENT_DATA', 60),
      monetizationModel: cleanBlueprintField(raw.revenueModel || '', 80),
      targetMarkets: ['GLOBAL'],
      evidence: [],
      requirements: [
        { title: 'MVP Wedge', description: cleanBlueprintField(raw.mvpWedge, 300) },
        ...(raw.moat ? [{ title: 'Competitive Moat', description: cleanBlueprintField(raw.moat, 300) }] : []),
      ],
      antiThesis: [],
      constraints: [],
      sourceFormat: 'provenance-blueprint',
    };
  }
  // Format 1: canonical df.radarscout-blueprint.v1 / T-581 shape
  return {
    title: cleanBlueprintField(raw.title || raw.name || '', 120),
    pain: cleanBlueprintField(raw.pain || raw.summary || '', 800),
    wtpStage: cleanBlueprintField(raw.wtpStage || raw.wtp || 'INSUFFICIENT_DATA', 60),
    monetizationModel: cleanBlueprintField(raw.monetizationModel || '', 80),
    targetMarkets: Array.isArray(raw.targetMarkets) ? raw.targetMarkets.map((m) => cleanBlueprintField(m, 24)).filter(Boolean).slice(0, 12) : [],
    evidence: Array.isArray(raw.evidence) ? raw.evidence : [],
    requirements: Array.isArray(raw.requirements) ? raw.requirements : [],
    antiThesis: Array.isArray(raw.antiThesis) ? raw.antiThesis : [],
    constraints: Array.isArray(raw.constraints) ? raw.constraints : [],
    sourceFormat: raw.schemaVersion === 'df.radarscout-blueprint.v1' ? 'df.radarscout-blueprint.v1' : 't581-blueprint',
  };
}

export function importRadarScoutBlueprintToSpecDraft(blueprint = {}, { projectName = '', profile = 'Standard' } = {}) {
  const normalized = normalizeRadarScoutBlueprint(blueprint);
  if (!normalized) {
    return { ok: false, error: 'INVALID_RADARSCOUT_BLUEPRINT' };
  }
  const rawTitle = cleanBlueprintField(normalized.title || projectName, 120);
  const rawPain = normalized.pain;
  const rawReqs = normalized.requirements;
  if (!rawTitle && !rawPain && rawReqs.length === 0) {
    return { ok: false, error: 'INVALID_RADARSCOUT_BLUEPRINT' };
  }

  const resolvedName = sanitizeUntrustedReconItem({
    booster: 'osint_competitors',
    title: rawTitle || 'RadarScout Blueprint Project',
    quote: rawTitle || 'RadarScout Blueprint Project',
    source: 'radarscout:blueprint',
    license: 'internal',
  }).title || 'RadarScout Blueprint Project';
  const safeProfile = ['Lite', 'Standard', 'Full'].includes(profile) ? profile : 'Standard';
  const epistemicItems = [];
  const promotedRecon = [];
  let sanitizedPainQuote = '';

  if (rawPain) {
    const sanitizedPain = sanitizeUntrustedReconItem({
      booster: 'osint_competitors',
      title: `Рыночная боль: ${resolvedName}`,
      quote: rawPain,
      source: 'radarscout:blueprint',
      confidence: normalized.wtpStage === 'W3' || normalized.wtpStage === 'W4' || normalized.wtpStage === 'W5' ? 'high' : 'medium',
      license: 'internal',
    });
    sanitizedPainQuote = sanitizedPain.quote;
    epistemicItems.push({ tag: 'Interpretation', field: 'pain', text: sanitizedPain.quote });
  }

  const evidenceList = normalized.evidence.slice(0, 12);
  evidenceList.forEach((ev, idx) => {
    const evText = typeof ev === 'string' ? ev : (ev?.quote || ev?.title || ev?.summary || '');
    const evStage = typeof ev === 'object' && ev !== null ? cleanBlueprintField(ev.stage || ev.wtpStage || '', 24) : normalized.wtpStage;
    const sanitized = sanitizeUntrustedReconItem({
      booster: 'osint_competitors',
      title: typeof ev === 'object' && ev?.title ? cleanBlueprintField(ev.title, 100) : `Evidence #${idx + 1}`,
      quote: cleanBlueprintField(evText, 320),
      source: typeof ev === 'object' && ev?.source ? cleanBlueprintField(ev.source, 80) : 'radarscout:evidence',
      url: typeof ev === 'object' && ev?.url ? cleanBlueprintField(ev.url, 200) : '',
      license: 'internal',
    });
    if (!sanitized.quote) return;
    const isVerified = /^(W3|W4|W5)$/i.test(evStage);
    epistemicItems.push({ tag: isVerified ? 'Fact' : 'Interpretation', field: `evidence[${idx}]`, text: sanitized.quote });
  });

  rawReqs.slice(0, 12).forEach((reqItem, idx) => {
    const reqTitle = typeof reqItem === 'string' ? cleanBlueprintField(reqItem, 100) : cleanBlueprintField(reqItem?.title || reqItem?.text || `Требование ${idx + 1}`, 100);
    const reqDetail = typeof reqItem === 'object' && reqItem !== null ? cleanBlueprintField(reqItem.description || reqItem.detail || reqItem.title || '', 320) : reqTitle;
    if (!reqTitle || !reqDetail) return;
    const sanitized = sanitizeUntrustedReconItem({
      booster: 'deep_research',
      title: reqTitle,
      quote: reqDetail.replace(/\bнад[её]жн(?:ые|ый|ая|ое|ость)\b/giu, 'детерминированные'),
      source: 'radarscout:requirement',
      license: 'internal',
    });
    promotedRecon.push({ ...sanitized, status: 'requirement' });
    epistemicItems.push({ tag: 'Interpretation', field: `requirements[${idx}]`, text: sanitized.quote });
  });

  normalized.antiThesis.slice(0, 8).forEach((risk, idx) => {
    const riskText = cleanBlueprintField(typeof risk === 'string' ? risk : (risk?.text || risk?.reason || ''), 280);
    if (!riskText) return;
    const sanitized = sanitizeUntrustedReconItem({
      booster: 'adversarial_critic',
      title: `Anti-Thesis #${idx + 1}`,
      quote: riskText,
      source: 'radarscout:anti-thesis',
      license: 'internal',
    });
    promotedRecon.push({ ...sanitized, status: 'assumption' });
    epistemicItems.push({ tag: 'Assumption', field: `antiThesis[${idx}]`, text: sanitized.quote });
  });

  normalized.constraints.slice(0, 8).forEach((c, idx) => {
    const cText = cleanBlueprintField(typeof c === 'string' ? c : (c?.text || ''), 240);
    if (!cText) return;
    const sanitized = sanitizeUntrustedReconItem({
      booster: 'kb_recall',
      title: `Ограничение #${idx + 1}`,
      quote: cText,
      source: 'radarscout:constraint',
      license: 'internal',
    });
    promotedRecon.push({ ...sanitized, status: 'out_of_scope' });
    epistemicItems.push({ tag: 'Assumption', field: `constraints[${idx}]`, text: sanitized.quote });
  });

  const monetization = normalized.monetizationModel;
  const wtpStage = normalized.wtpStage;
  const markets = normalized.targetMarkets;
  const briefParts = [
    sanitizedPainQuote || `Продуктовый бриф на основе RadarScout Pro для «${resolvedName}».`,
    `WTP Stage: ${wtpStage}${monetization ? ` · Модель монетизации: ${monetization}` : ''}${markets.length ? ` · Рынки: ${markets.join(', ')}` : ''}.`,
  ];

  const preliminaryRisk = evaluateRiskProfile(briefParts.join('\n'), { manualProfile: safeProfile });
  const specMarkdown = renderSpecMarkdownDraft({
    projectName: resolvedName,
    briefText: briefParts.join('\n'),
    profile: preliminaryRisk.effectiveProfile,
    riskEval: preliminaryRisk,
    promotedRecon,
  });
  const riskEval = evaluateRiskProfile(`${briefParts.join('\n')}\n${specMarkdown}`, { manualProfile: safeProfile });

  const ir = compileSpecToIr(specMarkdown, { projectId: resolvedName, profile: riskEval.effectiveProfile });
  const gherkinStubs = ir.requirements.map((req) => ({
    reqId: req.id,
    featureText: [
      `@${req.id}`,
      `Feature: ${req.title}`,
      `  @positive`,
      `  Scenario: Позитивный сценарий (${req.id})`,
      `    Given пользователь работает с «${resolvedName}»`,
      `    When выполняется сценарий «${req.title}»`,
      `    Then система возвращает проверенный результат без ошибок`,
      `  @negative`,
      `  Scenario: Негативный сценарий — ошибка при некорректных данных (${req.id})`,
      `    Given переданы некорректные или пустые входные данные`,
      `    When выполняется сценарий «${req.title}»`,
      `    Then система возвращает типизированную ошибку без потери состояния`,
    ].join('\n'),
  }));

  const acceptanceTexts = gherkinStubs.map((g) => g.featureText);
  const oracleHints = ir.requirements.map((req) => ({
    reqId: req.id,
    checkType: 'behavioral_assert',
    assertionHint: `Verify deterministic state transition and fail-closed rejection on invalid input for ${req.id} (${req.title}).`,
  }));

  const gateChecklist = Object.freeze(['G4', 'Merge', 'G6']);
  const trapCoverage = evaluateTrapCoverageB01B12(specMarkdown);
  const lint = lintSpecMarkdown(specMarkdown, { profile: riskEval.effectiveProfile, acceptanceTexts });
  const boundaries = detectDynamicBoundaries(specMarkdown);

  return {
    ok: true,
    sourceFormat: normalized.sourceFormat,
    projectName: resolvedName,
    profile: riskEval.effectiveProfile,
    wtpStage,
    epistemicItems,
    specMarkdown,
    gherkinStubs,
    oracleHints,
    gateChecklist,
    trapCoverage,
    lint,
    boundaries,
    riskEval,
  };
}
