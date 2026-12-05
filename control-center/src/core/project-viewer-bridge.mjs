import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJsonSafe, writeJsonAtomic } from './config-store.mjs';
import { resolvePwshExecutable } from './process-supervisor.mjs';
import { redactSecrets } from './redaction.mjs';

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

function summarizeViewerProjects(raw) {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? [raw] : []);
  return list.slice(0, 12).map((p) => {
    const wp = p?.weightedProgress || {};
    const df = p?.dateForecast || {};
    const costVals = p?.cost?.values || {};
    const tasks = Array.isArray(p?.tasks) ? p.tasks : [];
    const actionsCount = tasks.filter((t) => Boolean(t?.action?.required)).length;
    return {
      id: String(p?.id || ''),
      name: String(p?.name || p?.id || 'Project'),
      progressState: String(wp.state || 'unknown'),
      percent: Number.isFinite(Number(wp.percent)) ? Math.round(Number(wp.percent) * 10) / 10 : null,
      remainingWeight: Number.isFinite(Number(wp.remainingWeight)) ? Number(wp.remainingWeight) : null,
      forecastState: String(df.state || 'unknown'),
      medianDate: df.medianDate || df.expectedDate || null,
      pessimisticDate: df.pessimisticDate || null,
      costState: String(p?.cost?.state || 'unknown'),
      confirmedTotalRub: Number.isFinite(Number(costVals.confirmedTotalRub)) ? Number(costVals.confirmedTotalRub) : null,
      forecastTotalRub: Number.isFinite(Number(costVals.forecastTotalRub)) ? Number(costVals.forecastTotalRub) : null,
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
    this.lastStudio = null;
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

  async findExternalViewerPids() {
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
        .filter((n) => Number.isInteger(n) && n > 0 && n !== this.pid);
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
      this.lastSummary = {
        fetchedAtUtc: new Date().toISOString(),
        projects: summarizeViewerProjects(rawSummary),
      };
    }
    if (rawStudio && typeof rawStudio === 'object') {
      this.lastStudio = {
        fetchedAtUtc: new Date().toISOString(),
        studioVersion: rawStudio.studioVersion || null,
        localRecords: rawStudio.localRecords ?? null,
        sharedRecords: rawStudio.sharedRecords ?? null,
        sharedInboxPending: rawStudio.sharedInboxPending ?? null,
        mcpToolsCount: rawStudio.mcpToolsCount ?? null,
        specStatus: rawStudio.specStatus || null,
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
      lastStudio: this.lastStudio,
      lastError: this.lastError || '',
    };
  }

  async start({ port = 8765 } = {}) {
    const cleanPort = Number(port);
    if (!Number.isInteger(cleanPort) || cleanPort < 1024 || cleanPort > 65535) {
      throw new Error('PROJECT_VIEWER_INVALID_PORT');
    }
    await this.hydrateSavedState();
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
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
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
          resolve(found);
        }
      };

      child.stdout?.on('data', (c) => onData(c, false));
      child.stderr?.on('data', (c) => onData(c, true));
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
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
    if (isPidAlive(this.pid)) pidsToStop.push(this.pid);
    if (includeExternal) {
      const ext = await this.findExternalViewerPids();
      for (const p of ext) {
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
