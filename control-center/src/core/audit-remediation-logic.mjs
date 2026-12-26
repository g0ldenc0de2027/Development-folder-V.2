/**
 * Pure L1a DF Quality Combine Wave 3 engine:
 *  - CodeScene-style Hotspot Map (git churn x Code Graph blast radius x audit density)
 *  - Auto-Wave Remediation Planner (non-overlapping files + dependency edges + Dry-Run preview)
 *  - IMP <-> PR <-> AUD Traceability Links
 * Zero Node built-ins, zero chained bracket indexing (G01-CONSTRUCTOR-ESCAPE safe).
 */

import { classifyFindingTriage } from './improvement-journal-logic.mjs';

const SEV_WEIGHT = new Map([
  ['P0', 10],
  ['P1', 5],
  ['P2', 2],
  ['P3', 0.5],
]);

const CLOSED_STATUSES = new Set(['fixed', 'auto_fixed', 'rejected', 'deferred', 'resolved']);
const TASK_ID_RE = /\bT-\d{3,5}\b/g;
const IMP_ID_RE = /\bIMP-\d{4,6}\b/g;
const AUD_ID_RE = /\bAUD-\d{4,6}\b/g;

function normPath(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/{2,}/g, '/');
}

function getSevWeight(sev) {
  return SEV_WEIGHT.get(String(sev || 'P3').toUpperCase()) ?? 0.5;
}

function getSevRank(sev) {
  const s = String(sev || 'P3').toUpperCase();
  if (s === 'P0') return 0;
  if (s === 'P1') return 1;
  if (s === 'P2') return 2;
  return 3;
}

function extractFilesFromItem(item) {
  const out = new Set();
  const single = normPath(item?.filePath ?? item?.file_path ?? '');
  if (single) out.add(single);
  if (Array.isArray(item?.filePaths)) {
    for (const p of item.filePaths) {
      const n = normPath(p);
      if (n) out.add(n);
    }
  }
  return [...out].sort();
}

function buildAdjacencyMap(graphEdges = []) {
  const adj = new Map();
  const inDegree = new Map();
  const outDegree = new Map();
  for (const edge of Array.isArray(graphEdges) ? graphEdges : []) {
    const from = normPath(edge?.fromFile ?? edge?.from_file ?? edge?.source ?? '');
    const to = normPath(edge?.toFile ?? edge?.to_file ?? edge?.target ?? '');
    if (!from || !to || from === to) continue;
    let fromSet = adj.get(from);
    if (!fromSet) { fromSet = new Set(); adj.set(from, fromSet); }
    fromSet.add(to);
    let toSet = adj.get(to);
    if (!toSet) { toSet = new Set(); adj.set(to, toSet); }
    toSet.add(from);
    outDegree.set(from, (outDegree.get(from) || 0) + 1);
    inDegree.set(to, (inDegree.get(to) || 0) + 1);
  }
  return { adj, inDegree, outDegree };
}

function collectIds(text, re) {
  const s = String(text || '');
  const hits = s.match(re);
  if (!hits) return [];
  return [...new Set(hits.map((h) => h.toUpperCase()))];
}

/**
 * Computes CodeScene-style Hotspot rankings across files.
 * hotspotScore = round(churnFactor * blastFactor * auditFactor, 1)
 */
export function computeHotspotMap(files = [], { gitChurn = {}, graphEdges = [], findings = [], limit = 40 } = {}) {
  const churnMap = new Map();
  if (gitChurn instanceof Map) {
    for (const [k, v] of gitChurn.entries()) {
      const n = normPath(k);
      if (n) churnMap.set(n, Math.max(0, Number(v) || 0));
    }
  } else if (gitChurn && typeof gitChurn === 'object') {
    for (const [k, val] of Object.entries(gitChurn)) {
      if ((k.startsWith('__') && k.endsWith('__')) || k === 'constructor' || k === 'prototype') continue;
      const n = normPath(k);
      if (n) churnMap.set(n, Math.max(0, Number(val) || 0));
    }
  }

  const { inDegree, outDegree } = buildAdjacencyMap(graphEdges);
  const auditWeight = new Map();
  const auditCounts = new Map();
  const openP0P1 = new Map();

  for (const f of Array.isArray(findings) ? findings : []) {
    const state = String(f?.verificationState || '').toUpperCase();
    const st = String(f?.status || '').toLowerCase();
    if (state === 'REFUTED' || CLOSED_STATUSES.has(st)) continue;
    const sev = String(f?.severity || 'P2').toUpperCase();
    const w = getSevWeight(sev);
    for (const fp of extractFilesFromItem(f)) {
      auditWeight.set(fp, (auditWeight.get(fp) || 0) + w);
      auditCounts.set(fp, (auditCounts.get(fp) || 0) + 1);
      if (sev === 'P0' || sev === 'P1') {
        openP0P1.set(fp, (openP0P1.get(fp) || 0) + 1);
      }
    }
  }

  const universe = new Set();
  for (const f of Array.isArray(files) ? files : []) {
    const n = normPath(f);
    if (n) universe.add(n);
  }
  for (const fp of churnMap.keys()) universe.add(fp);
  for (const fp of auditCounts.keys()) universe.add(fp);
  for (const fp of inDegree.keys()) universe.add(fp);
  for (const fp of outDegree.keys()) universe.add(fp);

  const rows = [];
  for (const filePath of universe) {
    const churn = churnMap.get(filePath) || 0;
    const blastRadius = (inDegree.get(filePath) || 0) + (outDegree.get(filePath) || 0);
    const findingCount = auditCounts.get(filePath) || 0;
    const weightedDebt = auditWeight.get(filePath) || 0;
    const p0p1Count = openP0P1.get(filePath) || 0;
    if (churn === 0 && blastRadius === 0 && findingCount === 0) continue;

    // Normalized smooth factors so zero churn doesn't erase a critical verified defect.
    const churnFactor = 1 + Math.log2(1 + churn);
    const blastFactor = 1 + Math.log2(1 + blastRadius) * 0.75;
    const auditFactor = 1 + weightedDebt * 0.5;
    const rawScore = churnFactor * blastFactor * auditFactor;
    const hotspotScore = Math.round(rawScore * 10) / 10;
    const riskBand = hotspotScore >= 20 || p0p1Count >= 2 ? 'critical'
      : hotspotScore >= 10 || p0p1Count === 1 ? 'high'
        : hotspotScore >= 5 ? 'medium' : 'low';
    rows.push({
      filePath,
      churn,
      blastRadius,
      findingCount,
      openP0P1: p0p1Count,
      weightedDebt: Math.round(weightedDebt * 10) / 10,
      hotspotScore,
      riskBand,
    });
  }

  rows.sort((a, b) => (b.hotspotScore - a.hotspotScore)
    || (b.openP0P1 - a.openP0P1)
    || (b.churn - a.churn)
    || a.filePath.localeCompare(b.filePath));

  const safeCap = Number.isInteger(Number(limit)) ? Math.max(1, Math.min(100, Number(limit))) : 40;
  const maxScore = rows[0]?.hotspotScore || 0;
  return {
    totalEvaluated: universe.size,
    hotspots: rows.slice(0, safeCap),
    summary: {
      criticalCount: rows.filter((r) => r.riskBand === 'critical').length,
      highCount: rows.filter((r) => r.riskBand === 'high').length,
      maxScore,
    },
  };
}

/**
 * Groups open findings into conflict-free remediation waves (Dry-Run Preview).
 * Two findings cannot share a wave if they touch the same file OR directly linked files in graphEdges.
 */
export function planRemediationWaves(findings = [], {
  graphEdges = [],
  maxFilesPerWave = 8,
  maxItemsPerWave = 5,
} = {}) {
  const safeMaxFiles = Math.max(1, Math.min(30, Math.round(Number(maxFilesPerWave) || 8)));
  const safeMaxItems = Math.max(1, Math.min(20, Math.round(Number(maxItemsPerWave) || 5)));
  const { adj } = buildAdjacencyMap(graphEdges);

  const candidates = [];
  const skipped = [];
  for (const raw of Array.isArray(findings) ? findings : []) {
    const state = String(raw?.verificationState || '').toUpperCase();
    const st = String(raw?.status || '').toLowerCase();
    if (state === 'REFUTED' || CLOSED_STATUSES.has(st)) {
      skipped.push({ id: String(raw?.id || ''), reason: state === 'REFUTED' ? 'refuted' : 'closed' });
      continue;
    }
    const files = extractFilesFromItem(raw);
    const id = String(raw?.id || raw?.fingerprint || '').trim() || `F-${candidates.length + 1}`;
    const severity = String(raw?.severity || 'P2').toUpperCase();
    const category = String(raw?.category || 'bug');
    const triage = classifyFindingTriage({ severity, category, title: raw?.title || '', description: raw?.description || '', filePaths: files });
    const rawLevel = String(raw?.autonomyLevel || '').toUpperCase();
    const autonomyLevel = (rawLevel === 'L3' || triage.autonomyLevel === 'L3') ? 'L3' : (rawLevel || triage.autonomyLevel);
    candidates.push({
      id,
      title: String(raw?.title || '').slice(0, 180),
      severity,
      category,
      verificationState: state || 'UNVERIFIED',
      autonomyLevel,
      files,
    });
  }

  candidates.sort((a, b) => (getSevRank(a.severity) - getSevRank(b.severity))
    || (b.files.length - a.files.length)
    || a.id.localeCompare(b.id));

  const waves = [];
  const unassigned = [];
  let conflictAvoidedCount = 0;

  for (const item of candidates) {
    if (item.files.length === 0) {
      unassigned.push({ ...item, reason: 'no_file_path' });
      continue;
    }
    if (item.files.length > safeMaxFiles) {
      unassigned.push({ ...item, reason: 'exceeds_max_files' });
      continue;
    }
    let placed = false;
    for (const wave of waves) {
      if (wave.items.length >= safeMaxItems) continue;
      const newFiles = item.files.filter((f) => !wave.fileSet.has(f));
      if (wave.fileSet.size + newFiles.length > safeMaxFiles) continue;

      let hasConflict = false;
      for (const f of item.files) {
        if (wave.fileSet.has(f)) { hasConflict = true; break; }
        const neighbors = adj.get(f);
        if (neighbors) {
          for (const wf of wave.fileSet) {
            if (neighbors.has(wf)) { hasConflict = true; break; }
          }
        }
        if (hasConflict) break;
      }
      if (hasConflict) {
        conflictAvoidedCount += 1;
        continue;
      }
      wave.items.push(item);
      for (const f of item.files) wave.fileSet.add(f);
      placed = true;
      break;
    }
    if (!placed) {
      waves.push({
        waveId: `W-${String(waves.length + 1).padStart(2, '0')}`,
        items: [item],
        fileSet: new Set(item.files),
      });
    }
  }

  const normalizedWaves = waves.map((w) => {
    const files = [...w.fileSet].sort();
    const topRank = Math.min(...w.items.map((x) => getSevRank(x.severity)));
    const priority = topRank === 0 ? 'P0' : topRank === 1 ? 'P1' : topRank === 2 ? 'P2' : 'P3';
    const hasL3 = w.items.some((x) => x.autonomyLevel === 'L3');
    return {
      waveId: w.waveId,
      priority,
      requiresHumanGate: hasL3,
      itemCount: w.items.length,
      fileCount: files.length,
      files,
      items: w.items,
    };
  });

  const allScopedFiles = new Set();
  for (const w of normalizedWaves) {
    for (const f of w.files) allScopedFiles.add(f);
  }

  return {
    dryRun: true,
    waves: normalizedWaves,
    unassigned,
    skippedCount: skipped.length,
    conflictAvoidedCount,
    estimatedScopeFiles: allScopedFiles.size,
  };
}

/**
 * Builds deterministic IMP <-> PR <-> AUD traceability links from journal items, audit runs, and optional PR metadata.
 */
export function buildAuditTraceLinks({ runs = [], items = [], prs = [] } = {}) {
  const runBySha = new Map();
  const runById = new Map();
  for (const r of Array.isArray(runs) ? runs : []) {
    const id = String(r?.id || '').trim().toUpperCase();
    if (!id) continue;
    runById.set(id, r);
    const sha = String(r?.commitSha || r?.manifest?.commitSha || '').trim().toLowerCase();
    if (sha.length >= 7) runBySha.set(sha.slice(0, 7), r);
  }

  const prByTask = new Map();
  const prByImp = new Map();
  const prByAud = new Map();
  for (const pr of Array.isArray(prs) ? prs : []) {
    const num = Number(pr?.number ?? pr?.id);
    if (!Number.isInteger(num) || num <= 0) continue;
    const text = `${pr?.title || ''} ${pr?.headRefName || pr?.branch || ''} ${pr?.body || ''}`;
    const entry = {
      number: num,
      title: String(pr?.title || '').slice(0, 140),
      state: String(pr?.state || 'UNKNOWN').toUpperCase(),
      url: String(pr?.url || ''),
    };
    for (const tid of collectIds(text, TASK_ID_RE)) {
      const list = prByTask.get(tid) || [];
      list.push(entry);
      prByTask.set(tid, list);
    }
    for (const iid of collectIds(text, IMP_ID_RE)) {
      const list = prByImp.get(iid) || [];
      list.push(entry);
      prByImp.set(iid, list);
    }
    for (const aid of collectIds(text, AUD_ID_RE)) {
      const list = prByAud.get(aid) || [];
      list.push(entry);
      prByAud.set(aid, list);
    }
  }

  const links = [];
  for (const item of Array.isArray(items) ? items : []) {
    const impId = String(item?.id || '').trim().toUpperCase();
    if (!impId) continue;
    const text = `${item?.title || ''} ${item?.description || ''} ${item?.guardTest || ''}`;
    const auditIds = new Set(collectIds(text, AUD_ID_RE));
    const taskIds = collectIds(text, TASK_ID_RE);
    const linkedPrsMap = new Map();

    for (const pr of prByImp.get(impId) || []) linkedPrsMap.set(pr.number, pr);
    for (const tid of taskIds) {
      for (const pr of prByTask.get(tid) || []) linkedPrsMap.set(pr.number, pr);
    }

    // Link AUD runs matching commit SHA or file overlap in latest runs
    if (auditIds.size === 0 && Array.isArray(runs) && runs.length > 0) {
      const itemFiles = new Set(extractFilesFromItem(item));
      if (itemFiles.size > 0) {
        const itemProject = String(item?.projectId || '').trim();
        for (const r of runs.slice(0, 10)) {
          const runProject = String(r?.projectId || '').trim();
          if (itemProject && runProject && itemProject !== runProject) continue;
          const rFindings = Array.isArray(r?.findings) ? r.findings : [];
          const hit = rFindings.some((rf) => extractFilesFromItem(rf).some((fp) => itemFiles.has(fp)));
          if (hit && r?.id) auditIds.add(String(r.id).toUpperCase());
        }
      }
    }

    for (const aid of auditIds) {
      for (const pr of prByAud.get(aid) || []) linkedPrsMap.set(pr.number, pr);
    }

    if (auditIds.size === 0 && linkedPrsMap.size === 0 && taskIds.length === 0) continue;
    links.push({
      improvementId: impId,
      severity: String(item?.severity || 'P2').toUpperCase(),
      status: String(item?.status || 'new'),
      title: String(item?.title || '').slice(0, 140),
      auditIds: [...auditIds].filter((a) => runById.has(a) || /^AUD-\d+/.test(a)).sort(),
      taskIds: taskIds.sort(),
      prs: [...linkedPrsMap.values()].sort((a, b) => b.number - a.number),
    });
  }

  return {
    totalLinks: links.length,
    links: links.slice(0, 80),
    auditRunsIndexed: runById.size,
    prsIndexed: Array.isArray(prs) ? prs.length : 0,
    shaRunsIndexed: runBySha.size,
  };
}
