import fs from 'node:fs';
import path from 'node:path';

const REQ_REGEX = /\b((?:FR|NFR|SR|DR|IR|UI)-\d{3,4})\b/g;

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

function readJsonSafe(filePath) {
  const raw = readTextSafe(filePath);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractRequirements(specText) {
  if (!specText) return [];
  const seen = new Set();
  const out = [];
  for (const line of specText.split('\n')) {
    REQ_REGEX.lastIndex = 0;
    let m;
    while ((m = REQ_REGEX.exec(line)) !== null) {
      const id = m[1].toUpperCase();
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

function collectLinkedScenarios(acceptDir) {
  const linked = new Map();
  let dirEntries = [];
  try {
    dirEntries = fs.readdirSync(acceptDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.feature'))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return linked;
  }

  for (const entry of dirEntries) {
    const content = readTextSafe(path.join(acceptDir, entry.name));
    if (!content) continue;
    let featureTags = [];
    let pendingTags = [];
    for (const rawLine of content.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('@')) {
        for (const tok of line.split(/\s+/)) {
          if (tok.startsWith('@') && tok.length > 1) pendingTags.push(tok.slice(1));
        }
        continue;
      }
      if (/^Feature\s*:/i.test(line)) {
        featureTags = [...pendingTags];
        pendingTags = [];
        continue;
      }
      const scenMatch = line.match(/^(?:Scenario Outline|Scenario)\s*:\s*(.+)$/i);
      if (scenMatch) {
        const title = scenMatch[1].trim();
        const refs = new Set();
        const tagPool = pendingTags.some((t) => /^(?:FR|NFR|SR|DR|IR|UI)-\d{3,4}$/i.test(t))
          ? pendingTags
          : featureTags;
        for (const tag of tagPool) {
          if (/^(?:FR|NFR|SR|DR|IR|UI)-\d{3,4}$/i.test(tag)) refs.add(tag.toUpperCase());
        }
        if (refs.size === 0) {
          const titleRef = title.match(/\b((?:FR|NFR|SR|DR|IR|UI)-\d{3,4})\b/i);
          if (titleRef) refs.add(titleRef[1].toUpperCase());
        }
        for (const reqId of refs) {
          if (!linked.has(reqId)) linked.set(reqId, []);
          linked.get(reqId).push({ file: entry.name, title });
        }
        pendingTags = [];
      }
    }
  }
  return linked;
}

function parseTraceabilityCsv(csvText) {
  const map = new Map();
  if (!csvText) return map;
  const lines = csvText.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return map;
  const headers = lines[0].split(',').map((h) => h.trim());
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
  if (idx.req_id === undefined) return map;

  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const reqId = (cols[idx.req_id] || '').toUpperCase();
    if (!reqId) continue;
    const row = {
      acId: cols[idx.ac_id] || null,
      testId: cols[idx.test_id] || null,
      evId: cols[idx.ev_id] || null,
      evSha: cols[idx.ev_sha] || null,
      evStatus: (cols[idx.ev_status] || 'NOT_RUN').toUpperCase(),
      status: (cols[idx.status] || 'NOT_RUN').toUpperCase(),
    };
    if (!map.has(reqId)) map.set(reqId, []);
    map.get(reqId).push(row);
  }
  return map;
}

function inspectGateEvents(decisionsObj) {
  const events = Array.isArray(decisionsObj?.events) ? decisionsObj.events : [];
  let g9Authorized = false;
  let g10Accepted = false;
  for (const ev of events) {
    if (ev?.type !== 'accepted') continue;
    if (ev.itemId === 'G9_RELEASE' || ev.itemId === 'G9') g9Authorized = true;
    if (ev.itemId === 'G10_UAT' || ev.itemId === 'G10') g10Accepted = true;
  }
  return { g9Authorized, g10Accepted };
}

/**
 * Pure read-only Evidence Read-Model computed directly from authoritative project artifacts (spec/project-evidence.md).
 */
export function buildProjectEvidenceReadModel({
  projectId = 'project',
  projectRoot,
  currentHeadSha = null,
  currentBaseSha = null,
  specRevision = '1.0.0',
  nowUtc = new Date().toISOString(),
} = {}) {
  if (!projectRoot) {
    throw new Error('EVIDENCE_PROJECT_ROOT_REQUIRED');
  }
  const specText = readTextSafe(path.join(projectRoot, 'spec/spec.md'));
  const definedReqs = extractRequirements(specText);
  const linkedMap = collectLinkedScenarios(path.join(projectRoot, 'spec/acceptance'));
  const traceMap = parseTraceabilityCsv(readTextSafe(path.join(projectRoot, 'plan/traceability.csv')));
  const handoverManifest = readJsonSafe(path.join(projectRoot, 'HANDOVER-MANIFEST.json'));
  const ownerDecisions = readJsonSafe(path.join(projectRoot, 'project-viewer-v2-owner-decisions.json'));
  const { g9Authorized, g10Accepted } = inspectGateEvents(ownerDecisions);

  const globalConflicts = [];
  if (g10Accepted && !g9Authorized) {
    globalConflicts.push('G10_WITHOUT_G9');
  }

  const allReqIds = [...new Set([...definedReqs, ...traceMap.keys()])];
  const rows = [];
  let linkedCount = 0;
  let executedPassCount = 0;
  let staleCount = 0;
  let conflictCount = globalConflicts.length;

  for (const reqId of allReqIds) {
    const scenarios = linkedMap.get(reqId) || [];
    const scenarioLinked = scenarios.length > 0;
    if (scenarioLinked) linkedCount += 1;

    const traceRows = traceMap.get(reqId) || [];
    const primary = traceRows[0] || null;
    const evStatus = primary?.evStatus || 'NOT_RUN';
    const rawSha = primary?.evSha && primary.evSha !== 'PENDING' ? primary.evSha : null;
    const staleSha = Boolean(currentHeadSha && rawSha && rawSha !== currentHeadSha);
    if (staleSha) staleCount += 1;

    const rowConflicts = [...globalConflicts];
    if (primary && (primary.status === 'DONE' || primary.status === 'PASS') && evStatus !== 'PASS') {
      rowConflicts.push('TRACE_DONE_WITHOUT_PASS_EVIDENCE');
    }
    if (!definedReqs.includes(reqId)) {
      rowConflicts.push('ORPHAN_TRACE_REQUIREMENT');
    }
    conflictCount += rowConflicts.length - globalConflicts.length;

    const execution = staleSha ? 'STALE' : evStatus;
    if (execution === 'PASS' && rowConflicts.length === 0) {
      executedPassCount += 1;
    }

    const decision = g10Accepted && g9Authorized && !staleSha && rowConflicts.length === 0
      ? 'ACCEPTED'
      : (execution === 'PASS' ? 'AWAITING_G9_G10' : 'PENDING');

    let nextAction = 'Связать требование со сценарием и выполнить проверку';
    if (rowConflicts.length > 0) nextAction = `Устранить противоречие: ${rowConflicts.join(', ')}`;
    else if (staleSha) nextAction = `Повторно проверить на текущем HEAD ${currentHeadSha.slice(0, 7)}`;
    else if (!scenarioLinked) nextAction = `Связать ${reqId} со сценарием и проверить сборку`;
    else if (execution !== 'PASS') nextAction = `Выполнить проверку ${primary?.testId || reqId}`;
    else if (!g9Authorized) nextAction = 'Зафиксировать допуск выдачи G9';
    else if (!g10Accepted) nextAction = 'Запросить клиентскую приёмку G10';
    else nextAction = 'Доказательства актуальны';

    rows.push({
      project: projectId,
      requirement: reqId,
      criterion: primary?.acId || null,
      specRevision,
      source: {
        head: currentHeadSha || rawSha || null,
        base: currentBaseSha || null,
      },
      artifact: handoverManifest?.archiveSha256 ? { sha256: handoverManifest.archiveSha256 } : null,
      observation: {
        source: primary ? 'traceability.csv' : (scenarioLinked ? 'acceptance-feature' : 'spec.md'),
        observedAt: nowUtc,
      },
      scenarioLinked,
      execution,
      decision,
      g9Authorized,
      g10Accepted,
      staleReason: staleSha ? 'HEAD_SHA_CHANGED' : null,
      conflicts: rowConflicts,
      nextAction,
    });
  }

  return {
    schemaVersion: 1,
    project: projectId,
    observedAtUtc: nowUtc,
    source: { head: currentHeadSha, base: currentBaseSha },
    counts: {
      defined: definedReqs.length,
      linked: linkedCount,
      executedPass: executedPassCount,
      staleCount,
      conflictCount,
    },
    gateStatus: {
      g9Authorized,
      g10Accepted,
      releaseEligible: definedReqs.length > 0 && executedPassCount === definedReqs.length && staleCount === 0 && conflictCount === 0 && g9Authorized,
      customerAccepted: definedReqs.length > 0 && executedPassCount === definedReqs.length && staleCount === 0 && conflictCount === 0 && g9Authorized && g10Accepted,
    },
    globalConflicts,
    rows,
  };
}
