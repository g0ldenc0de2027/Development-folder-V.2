/**
 * Deterministic KB Contradiction Guard & IDF-weighted Backlink Graph.
 * Inspired by WiseYaroslav28/crossmem (MIT). Pure ES2022 (zero node:* imports).
 */

const MAX_SCAN_BODY_CHARS = 65_536;
const MAX_CANDIDATE_PAIRS = 10_000;
const ALLOWED_EXTS = new Set([
  'mjs', 'js', 'cjs', 'ts', 'tsx', 'ps1', 'psm1', 'json', 'md', 'css', 'html', 'yml', 'yaml', 'sql', 'py', 'go',
]);
const PATH_SEG_RE = /^[a-zA-Z0-9_.-]+$/;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'when', 'must', 'should', 'using',
  'для', 'или', 'при', 'как', 'что', 'это', 'все', 'всех', 'без', 'под', 'над', 'про', 'только',
  'после', 'перед', 'через', 'если', 'быть', 'есть', 'также', 'либо', 'между',
]);

const IGNORED_KV_KEYS = new Set([
  'http', 'https', 'status', 'kind', 'title', 'path', 'sha256',
  'owner', 'author', 'reviewer', 'date', 'updated', 'created', 'version', 'id', 'tag', 'note', 'summary', 'description',
]);

const ALIASES = new Map([
  ['ide', 'environment'], ['ides', 'environment'], ['сред', 'environment'], ['среды', 'environment'],
  ['средах', 'environment'], ['environments', 'environment'],
  ['единая', 'shared'], ['единой', 'shared'], ['единый', 'shared'], ['общая', 'shared'],
  ['общий', 'shared'], ['unified', 'shared'], ['common', 'shared'],
  ['решения', 'решение'], ['интеграции', 'интеграция'], ['логики', 'logic'], ['логика', 'logic'],
]);

const NEG_POLARITY_RE = /(?<![\p{L}\p{N}_])(?:нельзя|запрещ\p{L}*|запрет\p{L}*|отключ\p{L}*|выключ\p{L}*|никогда|не\s+использ\p{L}*|не\s+допуск\p{L}*|не\s+включ\p{L}*|не\s+требуется|не\s+разреш\p{L}*|forbid\p{L}*|prohibit\p{L}*|never|disabled?|deny|denied|disallow|blocked|must\s+not|do\s+not|don't|cannot)(?!\p{L})/iu;
const STRONG_NEG_RE = /(?<![\p{L}\p{N}_])(?:нельзя|запрещ\p{L}*|запрет\p{L}*|отключ\p{L}*|выключ\p{L}*|никогда|forbid\p{L}*|prohibit\p{L}*|never|disabled?|deny|denied|disallow|blocked|must\s+not|do\s+not|don't)(?!\p{L})/iu;
const POS_POLARITY_RE = /(?<![\p{L}\p{N}_])(?:разреш\p{L}*|включ\p{L}*|обязательн\p{L}*|требуется|использовать|allow(?:ed)?|enabled?|required?|permit(?:ted)?|always|must\s+(?!not\b))(?!\p{L})/iu;
const STRONG_POS_RE = /(?<![\p{L}\p{N}_])(?:разреш\p{L}*|включ\p{L}*|allow(?:ed)?|enabled?|permit(?:ted)?)(?!\p{L})/iu;
const KV_RE = /^\s*([a-zA-Z_][a-zA-Z0-9_.-]{2,48})\s*[:=]\s*([a-zA-Z0-9_.-]{1,64})\s*$/gm;
const UNIT_NUM_RE = /(?<![\p{L}\p{N}_.-])(\d{1,12}(?:[.,]\d{1,6})?)\s*(kib|mib|gib|kb|mb|gb|bytes?|байт|ms|мс|sec(?:onds?)?|сек\p{L}*|min(?:utes?)?|мин\p{L}*|hours?|час\p{L}*|days?|дн\p{L}*|сут\p{L}*|%)(?![\p{L}\p{N}_])/giu;

function stemToken(w) {
  if (ALIASES.has(w)) return ALIASES.get(w);
  if (w.length >= 7) {
    return w.replace(/(?:иями|ями|ами|ого|ему|ому|ыми|ой|ая|ых|ую|ий|ов|ам|ах|ом|ем|ии|ие|ы|а|у|я|е|о|и|ь)$/u, '');
  }
  return w;
}

function tokenizeConcepts(text) {
  const raw = String(text || '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [];
  return raw.filter((w) => w.length >= 3 && !STOP_WORDS.has(w)).map(stemToken);
}

function subjectConcepts(title) {
  return new Set(tokenizeConcepts(String(title || '').replace(/^(?:adr|rfc|тз|урок|справочник)\s*[:—-]\s*/iu, '')));
}

function classifyPolarity(title) {
  const t = String(title || '');
  const hasNeg = NEG_POLARITY_RE.test(t);
  if (hasNeg) {
    // Only treat as mixed when an unnegated strong positive cue coexists independently with a strong negative cue.
    const cleaned = t
      .replace(/(?<![\p{L}\p{N}_])(?:do\s+not|don't|must\s+not|не)\s+\p{L}+/giu, ' ')
      .replace(new RegExp(NEG_POLARITY_RE.source, 'giu'), ' ');
    if (STRONG_NEG_RE.test(t) && STRONG_POS_RE.test(cleaned)) {
      return 'mixed';
    }
    return 'neg';
  }
  if (POS_POLARITY_RE.test(t)) return 'pos';
  return 'none';
}

function extractUnitNumbers(text) {
  const map = new Map();
  const capped = String(text || '').slice(0, MAX_SCAN_BODY_CHARS);
  UNIT_NUM_RE.lastIndex = 0;
  for (const m of capped.matchAll(UNIT_NUM_RE)) {
    const val = m[1].replace(',', '.');
    const rawU = m[2].toLowerCase();
    let unit = rawU;
    if (/^(?:kib|kb)$/.test(rawU)) unit = 'kib';
    else if (/^(?:mib|mb)$/.test(rawU)) unit = 'mib';
    else if (/^(?:bytes?|байт)/.test(rawU)) unit = 'byte';
    else if (/^(?:ms|мс)/.test(rawU)) unit = 'ms';
    else if (/^(?:sec|сек)/.test(rawU)) unit = 'sec';
    else if (/^(?:min|мин)/.test(rawU)) unit = 'min';
    else if (/^(?:hour|час)/.test(rawU)) unit = 'hour';
    else if (/^(?:day|дн|сут)/.test(rawU)) unit = 'day';
    if (!map.has(unit)) map.set(unit, new Set());
    map.get(unit).add(val);
  }
  return map;
}

function extractKvAssignments(text) {
  const out = new Map();
  const capped = String(text || '').slice(0, MAX_SCAN_BODY_CHARS);
  KV_RE.lastIndex = 0;
  for (const m of capped.matchAll(KV_RE)) {
    const key = m[1].toLowerCase();
    if (IGNORED_KV_KEYS.has(key)) continue;
    out.set(key, m[2].toLowerCase());
  }
  return out;
}

function extractEntitySet(rec) {
  const ids = new Set();
  for (const e of (Array.isArray(rec?.entities) ? rec.entities : [])) {
    const id = String(e?.id || '').trim();
    if (id) ids.add(id);
  }
  for (const rel of (Array.isArray(rec?.relations) ? rec.relations : [])) {
    const f = String(rel?.from || '').trim();
    const t = String(rel?.to || '').trim();
    if (f) ids.add(f);
    if (t) ids.add(t);
  }
  return ids;
}

// Linear token scanner — immune to quadratic backtracking on adversarial "a/a/a/..." strings.
function extractRepoFiles(rec, bodyText = '') {
  const files = new Set();
  const hay = `${rec?.path || ''}\n${rec?.title || ''}\n${String(bodyText || '').slice(0, MAX_SCAN_BODY_CHARS)}`;
  const tokens = hay.split(/[\s"'`<>()[\]{},;:]+/);
  for (const rawTok of tokens) {
    if (!rawTok || rawTok.length < 5 || rawTok.length > 240) continue;
    if (!rawTok.includes('/')) continue;
    const tok = rawTok.replace(/^[./\\]+|[.]+$/g, '');
    const dot = tok.lastIndexOf('.');
    if (dot <= 0 || dot === tok.length - 1) continue;
    const ext = tok.slice(dot + 1).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) continue;
    const parts = tok.split('/');
    if (parts.length < 2 || parts.length > 16) continue;
    if (!parts.every((p) => p.length > 0 && PATH_SEG_RE.test(p))) continue;
    const fp = tok.toLowerCase();
    if (fp.startsWith('knowledge/records/')) continue;
    files.add(fp);
  }
  return files;
}

function isSupersededPair(a, b) {
  return a?.supersedes === b?.id
    || b?.supersedes === a?.id
    || a?.supersededBy === b?.id
    || b?.supersededBy === a?.id;
}

function buildRecordFeatures(rec, body = '') {
  const sub = subjectConcepts(rec?.title);
  const subKey = sub.size >= 3 ? [...sub].sort().join('|') : '';
  const text = `${rec?.title || ''}\n${String(body || '').slice(0, MAX_SCAN_BODY_CHARS)}`;
  return {
    rec,
    id: String(rec?.id || ''),
    sub,
    subKey,
    ents: extractEntitySet(rec),
    kv: extractKvAssignments(text),
    nums: extractUnitNumbers(text),
    polarity: classifyPolarity(rec?.title),
  };
}

function compareFeatures(fa, fb) {
  const a = fa.rec;
  const b = fb.rec;
  if (!fa.id || !fb.id || fa.id === fb.id || isSupersededPair(a, b)) return null;
  if (a.status !== 'accepted' || b.status !== 'accepted') return null;

  if (fa.subKey && fa.subKey === fb.subKey) {
    return {
      type: 'duplicate_subject',
      reason: `Совпадающая тема (${fa.sub.size} общих концепта)`,
    };
  }

  let sharedTitleTerms = 0;
  for (const w of fa.sub) if (fb.sub.has(w)) sharedTitleTerms += 1;
  let sharedEnts = 0;
  for (const e of fa.ents) if (fb.ents.has(e)) sharedEnts += 1;

  // Gate KV conflict checks behind topical or entity overlap so unrelated configs never false-positive.
  if (sharedTitleTerms >= 2 || (sharedTitleTerms >= 1 && sharedEnts >= 1) || sharedEnts >= 2) {
    for (const [key, valA] of fa.kv.entries()) {
      if (fb.kv.has(key) && fb.kv.get(key) !== valA) {
        return {
          type: 'numeric_or_kv_conflict',
          reason: `Параметр ${key}: ${valA} ↔ ${fb.kv.get(key)}`,
        };
      }
    }
  }

  if (sharedTitleTerms >= 2 || (sharedTitleTerms >= 1 && sharedEnts >= 2)) {
    if ((fa.polarity === 'pos' && fb.polarity === 'neg') || (fa.polarity === 'neg' && fb.polarity === 'pos')) {
      return {
        type: 'polarity_conflict',
        reason: `Противоположная полярность правил/решений (общих терминов: ${sharedTitleTerms})`,
      };
    }
  }

  if (sharedTitleTerms >= 3) {
    for (const [unit, valsA] of fa.nums.entries()) {
      if (!fb.nums.has(unit)) continue;
      const valsB = fb.nums.get(unit);
      const overlap = [...valsA].some((v) => valsB.has(v));
      if (!overlap) {
        return {
          type: 'numeric_or_kv_conflict',
          reason: `Разные числовые пороги (${unit}: ${[...valsA].join('/')} ↔ ${[...valsB].join('/')})`,
        };
      }
    }
  }
  return null;
}

export function detectKbContradictions(records, targetRecord, { maxFindings = 10, contentById = null } = {}) {
  if (!Array.isArray(records) || !targetRecord?.id) return [];
  const targetBody = targetRecord.body ?? (contentById instanceof Map ? (contentById.get(targetRecord.id) ?? '') : '');
  const fa = buildRecordFeatures(targetRecord, targetBody);
  const findings = [];
  for (const other of records) {
    if (findings.length >= maxFindings) break;
    if (!other?.id || other.id === targetRecord.id || other.status !== 'accepted') continue;
    const otherBody = (contentById instanceof Map ? contentById.get(other.id) : undefined) ?? other.body ?? '';
    const fb = buildRecordFeatures(other, otherBody);
    const hit = compareFeatures(fa, fb);
    if (!hit) continue;
    findings.push({
      id: fb.id,
      title: String(other.title || fb.id),
      kind: String(other.kind || ''),
      type: hit.type,
      reason: hit.reason,
    });
  }
  return findings;
}

export function scanCatalogContradictions(records, {
  maxPairs = 12,
  maxCandidates = MAX_CANDIDATE_PAIRS,
  contentById = null,
} = {}) {
  const accepted = (Array.isArray(records) ? records : []).filter((r) => r?.status === 'accepted' && r?.id);
  const feats = accepted.map((r) => {
    const body = (contentById instanceof Map ? contentById.get(r.id) : undefined) ?? r.body ?? '';
    return buildRecordFeatures(r, body);
  });

  // Build inverted index by subject key, concept term, and entity ID to avoid blind O(n^2) scans.
  const buckets = new Map();
  const addBucket = (key, idx) => {
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(idx);
  };
  for (let i = 0; i < feats.length; i++) {
    const f = feats[i];
    if (f.subKey) addBucket(`s:${f.subKey}`, i);
    for (const w of f.sub) addBucket(`c:${w}`, i);
    for (const e of f.ents) addBucket(`e:${e}`, i);
  }

  const dfLimit = Math.max(64, Math.floor(feats.length * 0.4));
  const seenPairs = new Set();
  const pairs = [];
  let total = 0;
  let checked = 0;
  let truncatedScan = false;

  for (const [key, idxs] of buckets.entries()) {
    if (idxs.length < 2) continue;
    if (!key.startsWith('s:') && idxs.length > dfLimit) continue;
    for (let x = 0; x < idxs.length; x++) {
      for (let y = x + 1; y < idxs.length; y++) {
        const i = idxs[x];
        const j = idxs[y];
        const pairKey = i < j ? `${i}:${j}` : `${j}:${i}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        if (checked >= maxCandidates) {
          truncatedScan = true;
          break;
        }
        checked += 1;
        const fa = feats[i];
        const fb = feats[j];
        const hit = compareFeatures(fa, fb);
        if (!hit) continue;
        total += 1;
        if (pairs.length < maxPairs) {
          pairs.push({
            aId: fa.id,
            bId: fb.id,
            aTitle: String(fa.rec.title || fa.id),
            bTitle: String(fb.rec.title || fb.id),
            type: hit.type,
            reason: hit.reason,
          });
        }
      }
      if (truncatedScan) break;
    }
    if (truncatedScan) break;
  }

  return {
    count: pairs.length,
    total,
    truncated: total > pairs.length || truncatedScan,
    pairs,
  };
}

export function computeIdfBacklinks(records, targetRecord, { contentById = null } = {}) {
  const list = Array.isArray(records) ? records : [];
  if (!targetRecord?.id || list.length === 0) return [];

  const totalDocs = Math.max(1, list.length);
  const entitySets = new Map();
  const fileSets = new Map();
  const entityDf = new Map();
  const fileDf = new Map();

  for (const r of list) {
    if (!r?.id) continue;
    const ents = extractEntitySet(r);
    entitySets.set(r.id, ents);
    for (const eid of ents) entityDf.set(eid, (entityDf.get(eid) || 0) + 1);

    const body = (contentById instanceof Map ? contentById.get(r.id) : undefined) ?? r.body ?? '';
    const files = extractRepoFiles(r, body);
    fileSets.set(r.id, files);
    for (const fp of files) fileDf.set(fp, (fileDf.get(fp) || 0) + 1);
  }

  const myEntities = entitySets.get(targetRecord.id) || extractEntitySet(targetRecord);
  const myFiles = fileSets.get(targetRecord.id) || extractRepoFiles(targetRecord, targetRecord.body || '');
  const out = [];

  for (const other of list) {
    if (!other?.id || other.id === targetRecord.id) continue;
    const otherEnts = entitySets.get(other.id) || new Set();
    const otherFiles = fileSets.get(other.id) || new Set();
    let score = 0;

    const sharedEntities = [];
    for (const eid of otherEnts) {
      if (!myEntities.has(eid)) continue;
      sharedEntities.push(eid);
      const df = entityDf.get(eid) || 1;
      score += 1.05 * Math.log(1 + totalDocs / df);
    }

    const sharedFiles = [];
    for (const fp of otherFiles) {
      if (!myFiles.has(fp)) continue;
      sharedFiles.push(fp);
      const df = fileDf.get(fp) || 1;
      score += 1.55 * Math.log(1 + totalDocs / df);
    }

    const derivedFrom = Array.isArray(other.derivedFrom)
      ? other.derivedFrom.some((d) => String(d?.recordId || d) === targetRecord.id)
      : false;
    if (derivedFrom) score += 12.0;

    if (sharedEntities.length > 0 || sharedFiles.length > 0 || derivedFrom) {
      out.push({
        id: String(other.id),
        kind: String(other.kind || ''),
        title: String(other.title || other.id),
        sharedEntities: sharedEntities.sort(),
        sharedFiles: sharedFiles.sort(),
        derivedFrom,
        idfScore: Math.round(score * 100) / 100,
      });
    }
  }

  out.sort((a, b) => (b.derivedFrom - a.derivedFrom) || (b.idfScore - a.idfScore) || a.id.localeCompare(b.id));
  return out;
}
