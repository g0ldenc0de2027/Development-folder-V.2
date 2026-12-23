import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJsonSafe, writeJsonAtomic } from './config-store.mjs';
import { resolvePwshExecutable } from './process-supervisor.mjs';
import { redactSecrets } from './redaction.mjs';
import { readViewerCost, readViewerProgress } from './project-lifecycle.mjs';

const execFileAsync = promisify(execFile);
const VIEWER_URL_RE = /https?:\/\/127\.0\.0\.1:\d+\/[A-Fa-f0-9]{16,}\/?/;

export function extractViewerUrl(text) {
  const m = VIEWER_URL_RE.exec(String(text || ''));
  if (!m) return '';
  return m[0].endsWith('/') ? m[0] : `${m[0]}/`;
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function findFreeLoopbackPort(preferredPort = 8765) {
  const tryListen = (port) => new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(null));
    srv.listen(port, '127.0.0.1', () => {
      const addr = srv.address();
      const bound = typeof addr === 'object' && addr ? addr.port : port;
      srv.close(() => resolve(bound));
    });
  });

  return (async () => {
    const pref = Number(preferredPort);
    if (Number.isInteger(pref) && pref >= 1024 && pref <= 65535) {
      const ok = await tryListen(pref);
      if (ok) return ok;
    }
    const ephemeral = await tryListen(0);
    return ephemeral || 18765;
  })();
}

// Keep the Viewer root off public status, including object spread and JSON.
// A display label alone cannot establish that two projects share a folder.
const sourceRoots = new WeakMap();

function summarizeSource(source) {
  const root = typeof source?.path === 'string' ? source.path : '';
  const summary = {
    label: path.basename(root) || 'repo',
    error: source?.error || null,
    updated: source?.updated || null,
  };
  if (path.isAbsolute(root) && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(root))) {
    sourceRoots.set(summary, root);
  }
  return summary;
}

// Only compare paths here. Never open or return a directory supplied by Viewer.
// null = confirmed external; undefined = no trustworthy source identity.
export function localViewerSourceName(source, devFolderRoot) {
  const root = sourceRoots.get(source);
  if (!root) return undefined;
  if (!devFolderRoot || path.relative(path.join(devFolderRoot, 'Projects'), path.dirname(root))) return null;
  return path.basename(root);
}

const VIEWER_TASK_PREVIEW_LIMIT = 350;

function summarizeFullProject(p) {
  const cost = p?.cost || {};
  const timeline = p?.timeline || null;
  const rawTasks = Array.isArray(p?.tasks) ? p.tasks : [];

  const counts = {
    total: rawTasks.length,
    completed: 0,
    remaining: 0,
    inWork: 0,
    reviewAcceptance: 0,
    unknown: 0,
    blockers: 0,
    blockedByStatus: 0,
    actionsRequired: 0,
    other: 0,
  };

  // The payload cap limits details only. Risk flags can overlap a status.
  const compactTasks = [];
  for (const t of rawTasks) {
    const versions = Array.isArray(t?.versions) ? t.versions : [];
    const latest = versions[0] || {};
    const status = String(latest.status || '').trim();
    const sLow = status.toLowerCase();
    const blockedByStatus = sLow === 'blocked' || sLow === 'блокер';
    const blocker = blockedByStatus || Boolean(latest.blocker);
    if (blocker) counts.blockers += 1;
    const actionReq = Boolean(t?.action?.required);
    if (actionReq) counts.actionsRequired += 1;

    if (['done', 'merged', 'completed', 'завершено'].includes(sLow)) {
      counts.completed += 1;
    } else if (['in_progress', 'в работе', 'working'].includes(sLow)) {
      counts.inWork += 1;
      counts.remaining += 1;
    } else if (['review', 'acceptance', 'ревью', 'приёмка', 'ready_for_review'].includes(sLow)) {
      counts.reviewAcceptance += 1;
      counts.remaining += 1;
    } else if (blockedByStatus) {
      counts.blockedByStatus += 1;
      counts.remaining += 1;
    } else if (['queued', 'pending', 'open', 'todo', 'в очереди'].includes(sLow)) {
      counts.remaining += 1;
    } else if (!status || sLow === 'unknown') {
      counts.unknown += 1;
    } else {
      counts.other += 1;
    }

    if (compactTasks.length >= VIEWER_TASK_PREVIEW_LIMIT) continue;
    compactTasks.push({
      id: String(t?.id || ''),
      title: String(latest.title || t?.id || ''),
      status: status || 'unknown',
      hash: String(latest.hash || ''),
      priority: String(latest.priority || ''),
      blocker,
      actionRequired: actionReq,
      actionReason: String(t?.action?.reason || ''),
      actionText: String(t?.action?.text || ''),
      assignmentsCount: Array.isArray(t?.assignments) ? t.assignments.length : 0,
      unreadableCount: Array.isArray(t?.unreadable) ? t.unreadable.length : 0,
    });
  }

  return {
    id: String(p?.id || ''),
    name: String(p?.name || p?.id || 'Project'),
    stale: Boolean(p?.stale),
    historyConfigured: Boolean(p?.historyConfigured),
    snapshotAt: p?.snapshotAt || null,
    sources: Array.isArray(p?.sources) ? p.sources.map(summarizeSource) : [],
    queue: p?.queue ? { id: String(p.queue.id || ''), stale: Boolean(p.queue.stale), updated: p.queue.updated || null } : null,
    evidence: p?.evidence || null,
    journal: p?.journal || null,
    frame: p?.frame || null,
    ...readViewerProgress(p),
    cost: {
      state: String(cost.state || 'unknown'),
      asOf: cost.asOf || null,
      scopeVersion: cost.scopeVersion || null,
      values: cost.values || null,
      exchange: cost.exchange || null,
    },
    timeline: timeline
      ? {
          startDate: timeline.startDate || null,
          timeZone: timeline.timeZone || 'UTC',
          today: timeline.today || null,
          stages: Array.isArray(timeline.stages) ? timeline.stages : [],
        }
      : null,
    taskCounts: counts,
    tasks: compactTasks,
    unlinkedAssignmentsCount: Array.isArray(p?.unlinkedAssignments) ? p.unlinkedAssignments.length : 0,
  };
}

function summarizeViewerProjects(raw) {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? [raw] : []);
  return list.slice(0, 12).map((p) => {
    const { weightedProgress: wp, dateForecast: df } = readViewerProgress(p);
    const { confirmedTotalRub, forecastTotalRub } = readViewerCost(p?.cost);
    const tasks = Array.isArray(p?.tasks) ? p.tasks : [];
    const actionsCount = tasks.filter((t) => Boolean(t?.action?.required)).length;
    return {
      id: String(p?.id || ''),
      name: String(p?.name || p?.id || 'Project'),
      progressState: wp.state,
      percent: wp.percent,
      remainingWeight: wp.remainingWeight,
      forecastState: df.state,
      medianDate: df.medianDate,
      pessimisticDate: df.pessimisticDate,
      earliest: df.earliest,
      latest: df.latest,
      completedAt: df.completedAt,
      costState: String(p?.cost?.state || 'unknown'),
      confirmedTotalRub,
      forecastTotalRub,
      queueStale: Boolean(p?.queue?.stale),
      tasksCount: tasks.length,
      actionsCount,
    };
  });
}

export class ProjectViewerBridge {
  constructor({ roots, supervisor }) {
    this.roots = roots || {};
    this.supervisor = supervisor;
    this.viewerScriptPath = this.roots.v2Root
      ? path.join(this.roots.v2Root, 'scripts', 'project-viewer.ps1')
      : '';
    this.registryPath = this.roots.devFolderRoot
      ? path.join(this.roots.devFolderRoot, 'project-viewer-v2-registry.json')
      : '';
    this.stateFilePath = path.join(
      this.roots.dataDir || this.roots.pluginRoot || '.',
      'runtime-project-viewer.json',
    );
    this.child = null;
    this.pid = null;
    this.url = '';
    this.port = 8765;
    this.startedAtUtc = '';
    this.lastSummary = null;
    this.lastFullProjects = null;
    this.lastStudio = null;
    this.lastVelocityByKey = {};
    this.lastPeriodByKey = {};
    this.lastSddByProject = {};
    this.lastError = '';
  }

  isConfigured() {
    if (!this.viewerScriptPath || !this.registryPath) return false;
    try {
      return fsSync.existsSync(this.viewerScriptPath) && fsSync.existsSync(this.registryPath);
    } catch {
      return false;
    }
  }

  async hydrateSavedState() {
    if (this.url && isPidAlive(this.pid)) return;
    const saved = await readJsonSafe(this.stateFilePath, null);
    if (!saved || typeof saved !== 'object') return;
    const candidateUrl = extractViewerUrl(saved.url || '');
    const candidatePid = Number(saved.pid);
    if (candidateUrl && isPidAlive(candidatePid)) {
      this.url = candidateUrl;
      this.pid = candidatePid;
      this.port = Number(saved.port) || 8765;
      this.startedAtUtc = typeof saved.startedAtUtc === 'string' ? saved.startedAtUtc : '';
    } else if (!this.child) {
      this.url = '';
      this.pid = null;
    }
  }

  async persistState() {
    await writeJsonAtomic(this.stateFilePath, {
      schemaVersion: 1,
      updatedAtUtc: new Date().toISOString(),
      url: this.url || '',
      port: this.port || 8765,
      pid: this.pid || null,
      startedAtUtc: this.startedAtUtc || '',
    }).catch(() => {});
  }

  async findExternalViewerPids({ includeSelf = false } = {}) {
    if (process.platform !== 'win32') return [];
    const cmd = [
      'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match "project-viewer\\.ps1" } |',
      'Select-Object -ExpandProperty ProcessId | ConvertTo-Json -Compress',
    ].join(' ');
    try {
      const pwsh = resolvePwshExecutable();
      const { stdout } = await execFileAsync(pwsh, ['-NoLogo', '-NoProfile', '-Command', cmd], {
        timeout: 4000,
        windowsHide: true,
      });
      const txt = String(stdout || '').trim();
      if (!txt) return [];
      const parsed = JSON.parse(txt);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      return arr
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0 && (includeSelf || n !== this.pid));
    } catch {
      return [];
    }
  }

  async fetchLiveSnapshots(targetUrl = this.url) {
    if (!targetUrl || !targetUrl.startsWith('http://127.0.0.1:')) {
      return { summary: null, studio: null };
    }
    const fetchJson = async (suffix) => {
      try {
        const res = await fetch(`${targetUrl}${suffix}`, { signal: AbortSignal.timeout(2500) });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    };
    const [rawSummary, rawStudio] = await Promise.all([fetchJson('summary'), fetchJson('studio')]);
    if (rawSummary) {
      const list = Array.isArray(rawSummary) ? rawSummary : [rawSummary];
      const fetchedAtUtc = new Date().toISOString();
      this.lastSummary = {
        fetchedAtUtc,
        projects: summarizeViewerProjects(list),
      };
      this.lastFullProjects = list.slice(0, 12).map((p) => summarizeFullProject(p));
    }
    if (rawStudio && typeof rawStudio === 'object') {
      this.lastStudio = {
        fetchedAtUtc: new Date().toISOString(),
        studioVersion: rawStudio.studioVersion || null,
        localRecords: rawStudio.knowledge?.localRecords ?? rawStudio.localRecords ?? null,
        sharedRecords: rawStudio.knowledge?.sharedRecords ?? rawStudio.sharedRecords ?? null,
        sharedInboxPending: rawStudio.knowledge?.sharedInboxPending ?? rawStudio.sharedInboxPending ?? null,
        mcpToolsCount: rawStudio.releaseReadiness?.mcpToolsCount ?? rawStudio.mcpToolsCount ?? null,
        specStatus: rawStudio.releaseReadiness?.specStatus || rawStudio.specStatus || null,
      };
    }
    return { summary: this.lastSummary, studio: this.lastStudio };
  }

  async getStatus({ fetchLive = false } = {}) {
    await this.hydrateSavedState();
    const configured = this.isConfigured();
    const alive = isPidAlive(this.pid) && Boolean(this.url);
    if (!alive && !this.child) {
      this.url = '';
      this.pid = null;
    }
    const externalPids = await this.findExternalViewerPids();
    if (fetchLive && alive) {
      await this.fetchLiveSnapshots(this.url);
    }
    return {
      configured,
      running: Boolean(alive),
      externalPids,
      url: this.url || '',
      port: this.port || 8765,
      pid: this.pid || null,
      startedAtUtc: this.startedAtUtc || '',
      lastSummary: this.lastSummary,
      lastFullProjects: this.lastFullProjects,
      lastStudio: this.lastStudio,
      lastVelocityByKey: this.lastVelocityByKey,
      lastPeriodByKey: this.lastPeriodByKey,
      lastSddByProject: this.lastSddByProject,
      lastError: this.lastError || '',
    };
  }

  async ensureRunning({ port = 8765 } = {}) {
    await this.hydrateSavedState();
    if (isPidAlive(this.pid) && this.url) {
      if (!this.lastFullProjects) {
        await this.fetchLiveSnapshots(this.url);
      }
      return await this.getStatus({ fetchLive: false });
    }
    const targetPort = await findFreeLoopbackPort(port);
    return await this.start({ port: targetPort });
  }

  async refreshSnapshot() {
    await this.hydrateSavedState();
    if (!this.url || !isPidAlive(this.pid)) {
      return await this.ensureRunning({ port: this.port || 8765 });
    }
    const origin = new URL(this.url).origin;
    const res = await fetch(`${this.url}refresh`, {
      method: 'POST',
      headers: { Origin: origin },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`PROJECT_VIEWER_REFRESH_HTTP_${res.status}`);
    }
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [raw];
    const fetchedAtUtc = new Date().toISOString();
    this.lastSummary = { fetchedAtUtc, projects: summarizeViewerProjects(list) };
    this.lastFullProjects = list.slice(0, 12).map((p) => summarizeFullProject(p));
    await this.fetchLiveSnapshots(this.url);
    return await this.getStatus({ fetchLive: false });
  }

  async fetchVelocity(projectId, window = '24h') {
    if (!this.url || !this.url.startsWith('http://127.0.0.1:')) return null;
    const pid = String(projectId || '').trim();
    const win = ['1h', '3h', '12h', '24h', '48h', '3d', '7d', '30d', 'all'].includes(String(window || ''))
      ? String(window)
      : '24h';
    if (!pid) return null;
    const url = `${this.url}velocity?project=${encodeURIComponent(pid)}&window=${encodeURIComponent(win)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`PROJECT_VIEWER_VELOCITY_HTTP_${res.status}`);
    const payload = await res.json();
    this.lastVelocityByKey[`${pid}:${win}`] = payload;
    return payload;
  }

  async fetchPeriod(projectId, days = 7, frame = '') {
    if (!this.url || !this.url.startsWith('http://127.0.0.1:')) return null;
    const pid = String(projectId || '').trim();
    const d = [1, 3, 7, 30].includes(Number(days)) ? Number(days) : 7;
    const cleanFrame = String(frame || '').trim();
    if (!pid) return null;
    const frameQuery = cleanFrame ? `&frame=${encodeURIComponent(cleanFrame)}` : '';
    const url = `${this.url}period?project=${encodeURIComponent(pid)}&days=${d}${frameQuery}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`PROJECT_VIEWER_PERIOD_HTTP_${res.status}`);
    const payload = await res.json();
    this.lastPeriodByKey[cleanFrame ? `${pid}:${d}:${cleanFrame}` : `${pid}:${d}`] = payload;
    return payload;
  }

  async fetchProjectSdd(projectId) {
    if (!this.url || !this.url.startsWith('http://127.0.0.1:')) return null;
    const pid = String(projectId || '').trim();
    if (!pid) return null;
    const url = `${this.url}project-sdd?project=${encodeURIComponent(pid)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`PROJECT_VIEWER_SDD_HTTP_${res.status}`);
    const payload = await res.json();
    this.lastSddByProject[pid] = payload;
    return payload;
  }

  async fetchCard(projectId, taskId, version, frame = '') {
    if (!this.url || !this.url.startsWith('http://127.0.0.1:')) return null;
    const pid = String(projectId || '').trim();
    const tid = String(taskId || '').trim();
    const ver = String(version || '').trim();
    const cleanFrame = String(frame || '').trim();
    if (!pid || !tid || !ver) throw new Error('MISSING_CARD_PARAMS');
    const frameQuery = cleanFrame ? `&frame=${encodeURIComponent(cleanFrame)}` : '';
    const url = `${this.url}card?project=${encodeURIComponent(pid)}&task=${encodeURIComponent(tid)}&version=${encodeURIComponent(ver)}${frameQuery}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`PROJECT_VIEWER_CARD_HTTP_${res.status}`);
    return await res.json();
  }

  async start({ port = 8765 } = {}) {
    const cleanPort = Number(port);
    if (!Number.isInteger(cleanPort) || cleanPort < 1024 || cleanPort > 65535) {
      throw new Error('PROJECT_VIEWER_INVALID_PORT');
    }
    await this.hydrateSavedState();
    if (isPidAlive(this.pid) && this.port !== cleanPort) {
      await this.stop({ includeExternal: false });
    }
    if (isPidAlive(this.pid) && this.url && this.port === cleanPort) {
      return await this.getStatus({ fetchLive: true });
    }
    if (!this.isConfigured()) {
      throw new Error('PROJECT_VIEWER_FILES_MISSING');
    }

    this.lastError = '';
    const pwsh = resolvePwshExecutable();
    const child = spawn(
      pwsh,
      ['-NoLogo', '-NoProfile', '-File', this.viewerScriptPath, '-RegistryPath', this.registryPath, '-Port', String(cleanPort)],
      {
        cwd: path.dirname(this.registryPath),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1' },
      },
    );

    let outBuf = '';
    let errBuf = '';
    const startedUrl = await new Promise((resolve, reject) => {
      let settled = false;
      let onStdout;
      let onStderr;
      function detachStreams() {
        if (onStdout) child.stdout?.off('data', onStdout);
        if (onStderr) child.stderr?.off('data', onStderr);
        child.stdout?.resume();
        child.stderr?.resume();
      }
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        detachStreams();
        reject(new Error(`PROJECT_VIEWER_START_TIMEOUT:${redactSecrets(errBuf || outBuf).slice(0, 240)}`));
      }, 10000);

      const onData = (chunk, isErr) => {
        const text = chunk.toString('utf8');
        if (isErr) errBuf += text;
        else outBuf += text;
        const found = extractViewerUrl(outBuf);
        if (found && !settled) {
          settled = true;
          clearTimeout(timer);
          detachStreams();
          resolve(found);
        }
      };

      onStdout = (c) => onData(c, false);
      onStderr = (c) => onData(c, true);
      child.stdout?.on('data', onStdout);
      child.stderr?.on('data', onStderr);
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        detachStreams();
        reject(err);
      });
      child.on('exit', (code) => {
        if (this.child === child) {
          this.child = null;
          this.pid = null;
          this.url = '';
        }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        detachStreams();
        reject(new Error(`PROJECT_VIEWER_EXITED_${code}:${redactSecrets(errBuf || outBuf).slice(0, 240)}`));
      });
    }).catch(async (err) => {
      try { child.kill('SIGKILL'); } catch {}
      this.lastError = redactSecrets(err?.message || 'start failed');
      throw err;
    });

    this.child = child;
    this.pid = child.pid || null;
    this.url = startedUrl;
    this.port = cleanPort;
    this.startedAtUtc = new Date().toISOString();
    await this.persistState();
    await this.fetchLiveSnapshots(startedUrl);
    return await this.getStatus({ fetchLive: false });
  }

  async stop({ includeExternal = false } = {}) {
    await this.hydrateSavedState();
    const pidsToStop = [];
    const extViewerPids = (process.platform === 'win32' && (includeExternal || (!this.child && isPidAlive(this.pid))))
      ? await this.findExternalViewerPids({ includeSelf: true })
      : [];
    if (isPidAlive(this.pid)) {
      if ((this.child && this.child.pid === this.pid) || extViewerPids.includes(this.pid)) {
        pidsToStop.push(this.pid);
      }
    }
    if (includeExternal) {
      for (const p of extViewerPids) {
        if (!pidsToStop.includes(p)) pidsToStop.push(p);
      }
    }
    for (const p of pidsToStop) {
      await this.supervisor.killPidTree(p);
    }
    try { this.child?.kill('SIGKILL'); } catch {}
    this.child = null;
    this.pid = null;
    this.url = '';
    this.startedAtUtc = '';
    this.lastSummary = null;
    this.lastStudio = null;
    await this.persistState();
    return await this.getStatus({ fetchLive: false });
  }

  async restart({ port = 8765 } = {}) {
    await this.stop({ includeExternal: true });
    return await this.start({ port });
  }
}
