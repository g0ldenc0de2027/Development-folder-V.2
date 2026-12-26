const levels = ['p0', 'p1', 'p2', 'p3'];
const norm = value => String(value ?? '').trim().toLowerCase();
const normPath = value => norm(value).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/{2,}/g, '/');
const gradeFromScore = score => (score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F');

const SUB_INDEX_BUCKETS = Object.freeze({
  reliability: new Set(['bug', 'performance']),
  security: new Set(['security']),
  wiring: new Set(['shelfware', 'architecture', 'incomplete', 'unwired']),
  uxDesign: new Set(['ux']),
  testsCi: new Set(['tests', 'ci', 'tech_debt', 'docs']),
});

const DEFAULT_SLA_HOURS = Object.freeze({ P0: 24, P1: 168, P2: 720, P3: 2160 });
const SARIF_LEVEL = Object.freeze({ P0: 'error', P1: 'error', P2: 'warning', P3: 'note' });
const SEVERITY_PREFIX_RE = /^(?:\[p[0-3]\]\s*(?:[:\-–—]\s*)?|p[0-3]\s*[:\-–—]\s*)/;

export function computeAuditHealthScore({ p0 = 0, p1 = 0, p2 = 0, p3 = 0 } = {}) {
  const penalty = p0 * 25 + p1 * 7 + p2 * 2 + p3 * 0.5;
  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const grade = gradeFromScore(score);
  return { score, grade, penalty };
}

export function computeAuditHealthScoreV2({ p0 = 0, p1 = 0, p2 = 0, p3 = 0, k = 120 } = {}) {
  const safeP0 = Math.max(0, Number(p0) || 0);
  const safeP1 = Math.max(0, Number(p1) || 0);
  const safeP2 = Math.max(0, Number(p2) || 0);
  const safeP3 = Math.max(0, Number(p3) || 0);
  const penalty = safeP0 * 25 + safeP1 * 7 + safeP2 * 2 + safeP3 * 0.5;
  if (penalty === 0) {
    return { score: 100, grade: 'A', penalty: 0, p0Blocked: false, formulaVersion: 'v2-exp' };
  }
  const scale = Math.max(1, Number(k) || 120);
  const rawExp = Math.max(1, Math.min(99, Math.round(100 * Math.exp(-penalty / scale))));
  const p0Blocked = safeP0 > 0;
  const score = p0Blocked ? Math.min(49, rawExp) : rawExp;
  const grade = gradeFromScore(score);
  return { score, grade, penalty, p0Blocked, formulaVersion: 'v2-exp' };
}

export function auditFingerprint(f = {}) {
  const explicit = norm(f?.fingerprint);
  if (explicit) return explicit;
  const cat = norm(f?.category);
  const title = norm(f?.title).replace(SEVERITY_PREFIX_RE, '');
  const filePath = normPath(f?.filePath ?? f?.file_path ?? '');
  if (!cat && !title && !filePath) return '';
  return JSON.stringify([cat, title, filePath]);
}

function legacyPipeFingerprint(f = {}) {
  const cat = norm(f?.category);
  const title = norm(f?.title).replace(SEVERITY_PREFIX_RE, '');
  const filePath = normPath(f?.filePath ?? f?.file_path ?? '');
  if (!cat && !title && !filePath) return '';
  return `${cat}|${title}|${filePath}`;
}

export function auditCounts(run) {
  const counts = { p0: 0, p1: 0, p2: 0, p3: 0 };
  if (run?.findings?.length) {
    for (const f of run.findings) {
      const key = norm(f.severity);
      if (!levels.includes(key)) throw new RangeError('Expected P0 through P3');
      counts[key]++;
    }
  } else {
    for (const key of levels) {
      const value = run?.counts?.[key] ?? run?.[key + 'Count'] ?? run?.[key] ?? 0;
      if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid severity count');
      counts[key] = value;
    }
  }
  counts.total = counts.p0 + counts.p1 + counts.p2 + counts.p3;
  if (!Number.isSafeInteger(counts.total)) throw new RangeError('Invalid total');
  return counts;
}

const scoreOf = run => run?.healthScore ?? run?.score ?? computeAuditHealthScore(auditCounts(run)).score;
const scoreV2Of = run => {
  const v = run?.healthScoreV2;
  if (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) return Number(v);
  return computeAuditHealthScoreV2(auditCounts(run)).score;
};
const rank = f => {
  const idx = levels.indexOf(norm(f?.severity));
  return idx < 0 ? 0 : 4 - idx;
};

function byFingerprint(run) {
  const map = new Map();
  const seen = new Map();
  for (const f of run?.findings ?? []) {
    const base = auditFingerprint(f);
    if (base) {
      if (!map.has(base) || rank(f) > rank(map.get(base))) map.set(base, f);
    } else {
      const idx = seen.get('') ?? 0;
      seen.set('', idx + 1);
      map.set(`__anon__#${idx}`, f);
    }
  }
  return map;
}

export function deduplicateAuditFindings(findings = []) {
  if (!Array.isArray(findings) || findings.length === 0) return [];
  const dedupMap = byFingerprint({ findings });
  return [...dedupMap.values()];
}

export function computeAuditSubIndices(findings = [], { k = 60 } = {}) {
  const buckets = {
    reliability: { p0: 0, p1: 0, p2: 0, p3: 0, count: 0 },
    security: { p0: 0, p1: 0, p2: 0, p3: 0, count: 0 },
    wiring: { p0: 0, p1: 0, p2: 0, p3: 0, count: 0 },
    uxDesign: { p0: 0, p1: 0, p2: 0, p3: 0, count: 0 },
    testsCi: { p0: 0, p1: 0, p2: 0, p3: 0, count: 0 },
  };
  for (const f of deduplicateAuditFindings(findings)) {
    const sev = norm(f?.severity);
    if (!levels.includes(sev)) continue;
    const cat = norm(f?.category);
    let target = 'testsCi';
    for (const [key, set] of Object.entries(SUB_INDEX_BUCKETS)) {
      if (set.has(cat)) { target = key; break; }
    }
    const bucket = Object.hasOwn(buckets, target) ? buckets[target] : buckets.testsCi;
    bucket[sev] = (bucket[sev] || 0) + 1;
    bucket.count += 1;
  }
  const out = {};
  for (const [key, c] of Object.entries(buckets)) {
    const s = computeAuditHealthScoreV2({ ...c, k });
    out[key] = { score: s.score, grade: s.grade, penalty: s.penalty, count: c.count, p0Blocked: s.p0Blocked };
  }
  return out;
}

export function computeCounterfactuals(findings = [], { k = 120 } = {}) {
  const unique = deduplicateAuditFindings(findings);
  if (unique.length === 0) return [];
  const baseCounts = auditCounts({ findings: unique });
  const baseScore = computeAuditHealthScoreV2({ ...baseCounts, k }).score;
  const scenarios = [];
  const pushScenario = (label, target, filterFn) => {
    const remaining = unique.filter(f => !filterFn(f));
    const removedCount = unique.length - remaining.length;
    if (removedCount <= 0) return;
    const remCounts = remaining.length ? auditCounts({ findings: remaining }) : { p0: 0, p1: 0, p2: 0, p3: 0 };
    const projectedScore = computeAuditHealthScoreV2({ ...remCounts, k }).score;
    const scoreGain = projectedScore - baseScore;
    if (scoreGain > 0) scenarios.push({ label, target, count: removedCount, projectedScore, scoreGain });
  };
  if (baseCounts.p0 > 0) pushScenario('Закрыть все P0', 'severity:P0', f => norm(f.severity) === 'p0');
  if (baseCounts.p0 + baseCounts.p1 > 0) {
    pushScenario('Закрыть все P0 + P1', 'severity:P0+P1', f => ['p0', 'p1'].includes(norm(f.severity)));
  }
  const weight = { p0: 25, p1: 7, p2: 2, p3: 0.5 };
  const catPenalty = new Map();
  for (const f of unique) {
    const c = norm(f.category) || 'other';
    catPenalty.set(c, (catPenalty.get(c) ?? 0) + (weight[norm(f.severity)] ?? 0));
  }
  const topCats = [...catPenalty.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  for (const [cat] of topCats) {
    pushScenario(`Закрыть категорию ${cat}`, `category:${cat}`, f => (norm(f.category) || 'other') === cat);
  }
  return scenarios;
}

export function evaluateAuditSlaMttr(findings = [], { nowUtc = '', slaHours = DEFAULT_SLA_HOURS } = {}) {
  const nowMs = nowUtc ? Date.parse(nowUtc) : NaN;
  const overdueBySeverity = { P0: 0, P1: 0, P2: 0, P3: 0 };
  let totalOverdue = 0;
  let mttrSum = 0;
  let mttrCount = 0;
  for (const f of Array.isArray(findings) ? findings : []) {
    const sev = String(f?.severity || 'P3').toUpperCase();
    const createdMs = Date.parse(String(f?.createdAtUtc || ''));
    const resolvedMs = Date.parse(String(f?.resolvedAtUtc || ''));
    const isResolved = ['fixed', 'auto_fixed', 'resolved', 'closed'].includes(norm(f?.status));
    if (isResolved && Number.isFinite(createdMs) && Number.isFinite(resolvedMs) && resolvedMs >= createdMs) {
      mttrSum += (resolvedMs - createdMs) / 3_600_000;
      mttrCount += 1;
    } else if (!isResolved && Number.isFinite(nowMs) && Number.isFinite(createdMs)) {
      const limitHrs = Number(slaHours?.[sev] ?? DEFAULT_SLA_HOURS[sev] ?? 720);
      const ageHrs = (nowMs - createdMs) / 3_600_000;
      if (ageHrs > limitHrs) {
        if (overdueBySeverity[sev] !== undefined) overdueBySeverity[sev] += 1;
        totalOverdue += 1;
      }
    }
  }
  return {
    totalOverdue,
    overdueBySeverity,
    resolvedSample: mttrCount,
    mttrHours: mttrCount > 0 ? Math.round((mttrSum / mttrCount) * 10) / 10 : null,
  };
}

export function applyActiveSuppressions(findings = [], suppressions = [], { nowUtc = '' } = {}) {
  const activeMap = new Map();
  let expiredCount = 0;
  let hashMismatchCount = 0;
  for (const s of Array.isArray(suppressions) ? suppressions : []) {
    if (!s || s.revokedAtUtc) continue;
    const fp = norm(s.fingerprint);
    if (!fp) continue;
    if (s.expiresAtUtc && nowUtc && String(s.expiresAtUtc) <= String(nowUtc)) {
      expiredCount += 1;
      continue;
    }
    const vendorKey = norm(s.vendor);
    const key = vendorKey ? `${fp}::${vendorKey}` : fp;
    // Preserve newest suppression (suppressions arrive ordered newest-first).
    if (!activeMap.has(key)) activeMap.set(key, s);
  }
  const activeFindings = [];
  const suppressedFindings = [];
  for (const f of Array.isArray(findings) ? findings : []) {
    const fp = auditFingerprint(f);
    const legFp = legacyPipeFingerprint(f);
    const fv = norm(f?.vendor);
    const supp = (fp && fv && activeMap.get(`${fp}::${fv}`))
      || (fp && activeMap.get(fp))
      || (legFp && fv && activeMap.get(`${legFp}::${fv}`))
      || (legFp && activeMap.get(legFp))
      || null;
    if (!supp) {
      activeFindings.push(f);
      continue;
    }
    const fHash = norm(f?.snippetHash);
    const sHash = norm(supp?.evidenceHash);
    // Evidence-bound invariant: if suppression specifies evidenceHash, finding MUST provide a matching snippetHash.
    if (sHash && (!fHash || sHash !== fHash)) {
      hashMismatchCount += 1;
      activeFindings.push(f);
      continue;
    }
    suppressedFindings.push({ ...f, suppression: { id: supp.id, kind: supp.kind, reason: supp.reason, expiresAtUtc: supp.expiresAtUtc || '' } });
  }
  return { activeFindings, suppressedFindings, expiredCount, hashMismatchCount };
}

function buildManifestComparable(prevRun, currRun) {
  const pm = prevRun?.manifest || {};
  const cm = currRun?.manifest || {};
  const scopeComparable = !((pm.scopeHash && cm.scopeHash && pm.scopeHash !== cm.scopeHash)
    || (pm.auditProfile && cm.auditProfile && pm.auditProfile !== cm.auditProfile));
  const scanIncomplete = Boolean(Number(cm.shardsTotal) > 0 && Number(cm.shardsCompleted || 0) < Number(cm.shardsTotal));
  return { scopeComparable, scanIncomplete };
}

export function computeAuditDelta(prevRun, currRun) {
  const hasBaseline = Boolean(prevRun && currRun);
  const currCounts = auditCounts(currRun);
  const before = auditCounts(prevRun);
  const countsDelta = { ...currCounts };
  for (const key of Object.keys(countsDelta)) countsDelta[key] -= before[key];
  const healthDelta = hasBaseline ? scoreOf(currRun) - scoreOf(prevRun) : 0;
  const healthV2Delta = hasBaseline ? scoreV2Of(currRun) - scoreV2Of(prevRun) : 0;
  const trend = healthDelta > 0 ? 'improving' : healthDelta < 0 ? 'degrading' : 'stable';
  const currHasArray = Array.isArray(currRun?.findings);
  const currCountsOnly = (!currHasArray || currRun.findings.length === 0) && currCounts.total > 0;
  const prevMap = byFingerprint(prevRun);
  const { scopeComparable, scanIncomplete } = buildManifestComparable(prevRun, currRun);

  if (!currRun || currCountsOnly) {
    const notObserved = [...prevMap.values()];
    return {
      hasBaseline, deltaMode: !currRun ? 'no_current' : 'counts_only', scopeComparable, scanIncomplete,
      healthDelta, healthV2Delta, countsDelta,
      fixed: [], newFindings: [], regressed: [], persisting: [],
      closureStates: { fixed: [], notObserved, outOfScope: [], scanFailed: scanIncomplete ? notObserved : [] },
      trend,
    };
  }

  const legacyPrev = new Map();
  for (const [k, f] of prevMap) {
    if (norm(f?.fingerprint)) continue;
    const leg = legacyPipeFingerprint(f);
    if (leg && !legacyPrev.has(leg)) legacyPrev.set(leg, k);
  }
  const newFindings = [];
  const regressed = [];
  const persisting = [];
  for (const [key, finding] of byFingerprint(currRun)) {
    let matchedKey = prevMap.has(key) ? key : '';
    if (!matchedKey && !norm(finding?.fingerprint)) {
      const leg = legacyPipeFingerprint(finding);
      if (leg && prevMap.has(leg)) matchedKey = leg;
      else if (leg && legacyPrev.has(leg) && prevMap.has(legacyPrev.get(leg))) matchedKey = legacyPrev.get(leg);
    }
    const old = matchedKey ? prevMap.get(matchedKey) : undefined;
    if (!old) newFindings.push(finding);
    else if (rank(finding) > rank(old)) regressed.push(finding);
    else persisting.push(finding);
    if (matchedKey) prevMap.delete(matchedKey);
  }

  const covered = Array.isArray(currRun?.manifest?.coveredFiles) && currRun.manifest.coveredFiles.length > 0
    ? new Set(currRun.manifest.coveredFiles.map(normPath))
    : null;
  const missing = [...prevMap.values()];
  const fixed = [];
  const outOfScope = [];
  const scanFailed = [];
  const notObserved = [];
  for (const f of missing) {
    const fp = normPath(f?.filePath ?? f?.file_path ?? '');
    if (scanIncomplete) {
      scanFailed.push(f);
    } else if (covered && fp && !covered.has(fp)) {
      outOfScope.push(f);
    } else if (!scopeComparable && !covered) {
      notObserved.push(f);
    } else {
      fixed.push(f);
    }
  }

  return {
    hasBaseline, deltaMode: 'detailed', scopeComparable, scanIncomplete,
    healthDelta, healthV2Delta, countsDelta,
    fixed, newFindings, regressed, persisting,
    closureStates: { fixed, notObserved, outOfScope, scanFailed },
    trend,
  };
}

function chronological(a, b) {
  return String(a.createdAtUtc ?? '').localeCompare(String(b.createdAtUtc ?? '')) || (a.seq ?? 0) - (b.seq ?? 0);
}

export function buildProjectAuditPortfolio(runs = []) {
  const groups = new Map();
  for (const run of runs) {
    if (!groups.has(run.projectId)) groups.set(run.projectId, []);
    groups.get(run.projectId).push(run);
  }
  return [...groups].map(([projectId, history]) => {
    history.sort(chronological);
    const latest = history.at(-1), previous = history.at(-2) ?? null;
    const delta = computeAuditDelta(previous, latest);
    const sparkline = history.map(run => ({
      id: run.id, commitSha: run.commitSha, createdAtUtc: run.createdAtUtc,
      score: scoreOf(run), scoreV2: scoreV2Of(run),
    }));
    return { projectId, projectName: latest.projectName || projectId, totalRuns: history.length,
      latest, previous, delta, trend: delta.trend, sparkline };
  }).sort((a, b) => chronological(b.latest, a.latest) || String(a.projectId).localeCompare(String(b.projectId)));
}

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escHtml = value => String(value ?? '').replace(/[&<>"']/g, c => entities[c]);
const percent = n => Math.max(0, Math.min(100, Number(n) || 0));
const svg = (label, height, body) =>
  `<svg class="audit-chart" viewBox="0 0 600 ${height}" role="img" aria-label="${escHtml(label)}">${body}</svg>`;
const labelAt = (x, y, text) => `<text class="audit-label" x="${x}" y="${y}">${escHtml(text)}</text>`;

export function renderHealthTrendSvg(runs = []) {
  const points = [...runs].sort(chronological).map((run, i) => ({
    x: 30 + i * 540 / Math.max(1, runs.length - 1), y: 130 - percent(scoreOf(run)), run,
  }));
  const line = points.length > 1 ? `<path class="audit-line" d="M${points.map(p => p.x + ' ' + p.y).join(' L')}"/>` : '';
  return svg('Audit health', 160, line + points.map(({ x, y, run }) =>
    `<circle class="audit-point" cx="${x}" cy="${y}" r="4"/>` + labelAt(x - 8, y - 9, scoreOf(run))
    + labelAt(x - 22, 151, run.commitSha || run.id)).join(''));
}

export function renderSeverityStackedSvg(runs = []) {
  const history = [...runs].sort(chronological).map(run => ({ run, counts: auditCounts(run) }));
  const max = history.reduce((n, row) => Math.max(n, row.counts.total), 1);
  const step = 580 / Math.max(1, history.length);
  return svg('Severity by run', 160, history.map(({ run, counts }, i) => {
    const x = 10 + i * step;
    let y = 130;
    return levels.map(key => {
      const height = 120 * counts[key] / max;
      y -= height;
      return `<rect class="audit-${key}" x="${x}" y="${y}" width="${step * 0.8}" height="${height}"/>`;
    }).join('') + labelAt(x, 151, run.commitSha || run.id);
  }).join(''));
}

function bars(label, rows, max) {
  return svg(label, Math.max(32, rows.length * 32), rows.map(([name, value], i) => {
    const y = i * 32;
    return labelAt(4, y + 21, name)
      + `<rect class="audit-bar" x="190" y="${y + 6}" width="${340 * value / max}" height="20"/>`
      + labelAt(540, y + 21, value);
  }).join(''));
}

export function renderCategoryBarsSvg(findings = []) {
  const categories = new Map();
  for (const { category = 'Other' } of findings) categories.set(category, (categories.get(category) ?? 0) + 1);
  const rows = [...categories].sort((a, b) => b[1] - a[1]);
  return bars('Findings by category', rows, rows[0]?.[1] ?? 1);
}

export function renderPortfolioCompareSvg(portfolio = []) {
  return bars('Project health', portfolio.map(p => [p.projectName || p.projectId, percent(scoreOf(p.latest))]), 100);
}

export function redactAuditText(text) {
  return String(text ?? '')
    .replace(/\b(?:Bearer\s+[\w.~+\/=-]+|(?:sk-proj-|sk-|github_pat_|gh[pousr]_|hf_|AIza|AKIA)[\w-]+)/gi, '[REDACTED]')
    .replace(/(\b[A-Za-z0-9_-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|API[_-]?KEY|PRIVATE[_-]?KEY)["']?\s*[:=]\s*)"(?:\\.|[^"\\\r\n])*(?:"|$)/gi, '$1"[REDACTED]"')
    .replace(/(\b[A-Za-z0-9_-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|API[_-]?KEY|PRIVATE[_-]?KEY)["']?\s*[:=]\s*)'(?:\\.|[^'\\\r\n])*(?:'|$)/gi, "$1'[REDACTED]'");
}

function toSarifUri(rawPath) {
  const cleaned = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/{2,}/g, '/');
  if (!cleaned) return 'unknown';
  return cleaned.split('/').map(seg => encodeURIComponent(seg)).join('/');
}

function fnvHex(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const s = String(str ?? '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s.charCodeAt(i);
    h1 ^= ch; h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff); h2 = Math.imul(h2, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
}

export function exportAuditSarif210({ projectName = '', projectId = '', runs = [], redactFn = null } = {}) {
  const clean = value => redactAuditText(redactFn ? redactFn(String(value ?? '')) : String(value ?? ''));
  const latest = Array.isArray(runs) && runs.length > 0 ? runs[0] : { id: 'AUD-0000', findings: [] };
  const findings = Array.isArray(latest?.findings) ? latest.findings : [];
  const rulesMap = new Map();
  const results = findings.map(f => {
    const sev = String(f?.severity || 'P3').toUpperCase();
    const cat = norm(f?.category) || 'general';
    const ruleId = `DF-${cat.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}-${sev}`;
    if (!rulesMap.has(ruleId)) {
      rulesMap.set(ruleId, {
        id: ruleId,
        name: ruleId,
        shortDescription: { text: `${cat} (${sev})` },
        defaultConfiguration: { level: SARIF_LEVEL[sev] || 'note' },
      });
    }
    const fp = auditFingerprint(f) || fnvHex(JSON.stringify([sev, cat, f?.title || '', f?.filePath || '']));
    const lineNum = Math.max(1, Number(f?.lineStart) || 1);
    const uri = toSarifUri(clean(f?.filePath ?? f?.file_path ?? ''));
    return {
      ruleId,
      level: SARIF_LEVEL[sev] || 'note',
      message: { text: clean(f?.title || 'Audit finding') },
      locations: [{
        physicalLocation: {
          artifactLocation: { uri },
          region: { startLine: lineNum },
        },
      }],
      partialFingerprints: {
        primaryLocationLineHash: f?.snippetHash ? clean(f.snippetHash) : `v2:${fnvHex(fp)}`,
      },
      properties: {
        severity: sev,
        category: cat,
        vendor: clean(f?.vendor || ''),
        verificationState: clean(f?.verificationState || 'UNVERIFIED'),
        status: clean(f?.status || 'open'),
      },
    };
  });
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: {
        driver: {
          name: 'DF Quality Combine',
          version: '2.0.0',
          rules: [...rulesMap.values()],
        },
      },
      invocations: [{
        executionSuccessful: !(latest?.manifest?.shardsTotal > 0 && (latest.manifest.shardsCompleted || 0) < latest.manifest.shardsTotal),
        properties: {
          projectId: String(projectId || ''),
          projectName: clean(projectName || projectId || ''),
          runId: String(latest?.id || ''),
          commitSha: String(latest?.commitSha || ''),
          healthScoreV2: scoreV2Of(latest),
        },
      }],
      results,
    }],
  };
}

const SAFE_ID_RE = /^[A-Za-z0-9._:/-]{1,128}$/;

function sanitizeExportValue(key, value, clean, insideEvidence = false) {
  if (typeof value !== 'string') return value;
  if (!insideEvidence && (key === 'projectId' || key === 'commitSha' || key === 'runId' || key === 'snippetHash' || key === 'scopeHash') && SAFE_ID_RE.test(value)) {
    return value;
  }
  return clean(value);
}

function deepSanitizeExport(val, clean, key = '', insideEvidence = false) {
  if (typeof val === 'string') return sanitizeExportValue(key, val, clean, insideEvidence);
  if (Array.isArray(val)) return val.map(item => deepSanitizeExport(item, clean, '', insideEvidence));
  if (val && typeof val === 'object') {
    const out = {};
    const nextEvidence = insideEvidence || key === 'evidence';
    for (const [k, v] of Object.entries(val)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[clean(k)] = deepSanitizeExport(v, clean, k, nextEvidence);
    }
    return out;
  }
  return val;
}

export function exportAuditReport({ projectName = '', projectId = '', runs = [], delta = null,
  format = 'markdown', redactFn = null } = {}) {
  const clean = value => redactAuditText(redactFn ? redactFn(String(value ?? '')) : String(value ?? ''));
  const data = deepSanitizeExport({ projectName, projectId, runs, delta }, clean);
  const json = JSON.stringify(data, null, 2);
  const title = 'Audit — ' + (data.projectName || data.projectId || 'Project');
  const rows = data.runs.map(run => [run.id, run.commitSha, scoreOf(run), scoreV2Of(run), auditCounts(run).total]);
  const header = ['Run', 'Commit', 'Health', 'Health v2', 'Findings'];
  let content, mime, ext;
  if (format === 'sarif') {
    mime = 'application/sarif+json';
    ext = 'sarif.json';
    content = JSON.stringify(exportAuditSarif210({ projectName: data.projectName, projectId: data.projectId, runs: data.runs, redactFn }), null, 2);
  } else if (format === 'html') {
    mime = 'text/html';
    ext = 'html';
    const row = (cells, tag) => '<tr>' + cells.map(c => `<${tag}>${escHtml(c)}</${tag}>`).join('') + '</tr>';
    content = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(title)}</title>
<style>body{font:16px system-ui;margin:4%}table{width:100%;text-align:left}pre{white-space:pre-wrap;overflow-wrap:anywhere}
.audit-line{fill:none;stroke:teal}.audit-point{fill:teal}@media print{tr,svg{break-inside:avoid}body{margin:0}}</style></head>
<body><h1>${escHtml(title)}</h1>${renderHealthTrendSvg(data.runs)}<table>${row(header, 'th')}
${rows.map(r => row(r, 'td')).join('')}</table><h2>Details</h2><pre>${escHtml(json)}</pre></body></html>`;
  } else if (format === 'markdown') {
    mime = 'text/markdown';
    ext = 'md';
    const md = v => escHtml(v).replace(/[\\`*_[\]()|]/g, '\\$&').replace(/\s+/g, ' ');
    const table = [header, header.map(() => '---'), ...rows].map(r => r.map(md).join(' | ')).join('\n');
    content = `# ${md(title)}\n\n${table}\n\n## Details\n\n${json.split('\n').map(s => '    ' + s).join('\n')}`;
  } else if (format === 'json') {
    mime = 'application/json';
    ext = 'json';
    content = json;
  } else throw new RangeError('Unsupported audit format');
  const slug = (data.projectId || data.projectName || 'project').replace(/[^\w-]+/g, '-').slice(0, 80);
  return { format, mime, ext, filename: `audit-${slug}.${ext}`, content };
}
