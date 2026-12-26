const levels = ['p0', 'p1', 'p2', 'p3'];
const norm = value => String(value ?? '').trim().toLowerCase();

export function computeAuditHealthScore({ p0 = 0, p1 = 0, p2 = 0, p3 = 0 } = {}) {
  const penalty = p0 * 25 + p1 * 7 + p2 * 2 + p3 * 0.5;
  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F';
  return { score, grade, penalty };
}

export function auditFingerprint(f) {
  const title = norm(f.title).replace(/^(?:\[p[0-3]\]\s*(?:[:\-–—]\s*)?|p[0-3]\s*[:\-–—]\s*)/, '');
  return norm(f.fingerprint) || [norm(f.category), title, norm(f.filePath)].join('|');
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
const rank = f => 4 - levels.indexOf(norm(f.severity));

function byFingerprint(run) {
  const map = new Map();
  const seen = new Map();
  for (const f of run?.findings ?? []) {
    const base = auditFingerprint(f);
    const hasExplicitKey = Boolean(norm(f.fingerprint) || norm(f.category) || norm(f.title) || norm(f.filePath));
    if (hasExplicitKey) {
      if (!map.has(base) || rank(f) > rank(map.get(base))) map.set(base, f);
    } else {
      const idx = seen.get(base) ?? 0;
      seen.set(base, idx + 1);
      map.set(`${base}#${idx}`, f);
    }
  }
  return map;
}

export function computeAuditDelta(prevRun, currRun) {
  const hasBaseline = Boolean(prevRun && currRun);
  const healthDelta = hasBaseline ? scoreOf(currRun) - scoreOf(prevRun) : 0;
  const countsDelta = auditCounts(currRun);
  const before = auditCounts(prevRun);
  for (const key of Object.keys(countsDelta)) countsDelta[key] -= before[key];
  const previous = byFingerprint(prevRun);
  const newFindings = [], regressed = [], persisting = [];
  for (const [key, finding] of byFingerprint(currRun)) {
    const old = previous.get(key);
    if (!old) newFindings.push(finding);
    else if (rank(finding) > rank(old)) regressed.push(finding);
    else persisting.push(finding);
    previous.delete(key);
  }
  const trend = healthDelta > 0 ? 'improving' : healthDelta < 0 ? 'degrading' : 'stable';
  return { hasBaseline, healthDelta, countsDelta, fixed: [...previous.values()], newFindings, regressed, persisting, trend };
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
      id: run.id, commitSha: run.commitSha, createdAtUtc: run.createdAtUtc, score: scoreOf(run),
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
  return text.replace(/\b(?:Bearer\s+[\w.~+\/=-]+|(?:sk-|ghp_|AIza|AKIA)[\w-]+)/gi, '[REDACTED]');
}

export function exportAuditReport({ projectName = '', projectId = '', runs = [], delta = null,
  format = 'markdown', redactFn = null } = {}) {
  const clean = value => redactAuditText(redactFn ? redactFn(value) : value);
  const json = JSON.stringify({ projectName, projectId, runs, delta },
    (_, value) => typeof value === 'string' ? clean(value) : value, 2);
  const data = JSON.parse(json);
  const title = 'Audit — ' + (data.projectName || data.projectId || 'Project');
  const rows = data.runs.map(run => [run.id, run.commitSha, scoreOf(run), auditCounts(run).total]);
  const header = ['Run', 'Commit', 'Health', 'Findings'];
  let content, mime, ext;
  if (format === 'html') {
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
