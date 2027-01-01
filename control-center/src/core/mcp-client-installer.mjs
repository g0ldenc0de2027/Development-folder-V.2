import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FLEET_MCP_TARGETS,
  buildDeepSeekHarnessSnippet,
  buildDesiredDfMcpEntries,
  planJsonMcpUpdate,
  planTomlMcpUpdate,
} from './mcp-installer-plan.mjs';
import { acquireTwoLayerWriterLockAsync, writeFileAtomicAclSafe } from './win-safe-io.mjs';

function assertNoReparseInChain(targetPath, stopRoot) {
  const resolvedStop = path.resolve(stopRoot || path.parse(targetPath).root).toLowerCase();
  let cur = path.resolve(targetPath);
  for (let i = 0; i < 24; i += 1) {
    if (fsSync.existsSync(cur)) {
      const lst = fsSync.lstatSync(cur);
      if (lst.isSymbolicLink()) {
        throw new Error(`MCP_INSTALL_REPARSE_POINT:${cur}`);
      }
    }
    if (cur.toLowerCase() === resolvedStop) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
}

async function readTextIfExists(filePath) {
  try {
    return { exists: true, text: await fs.readFile(filePath, 'utf8') };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false, text: '' };
    throw err;
  }
}

async function writeFileAtomicWithBackup(filePath, content, existedBefore, expectedPrevHash = null) {
  const lock = await acquireTwoLayerWriterLockAsync(filePath, { staleMs: 30_000, timeoutMs: 5_000 });
  try {
    const res = await writeFileAtomicAclSafe(filePath, content, {
      expectedPrevHash,
      createBackup: existedBefore,
      mode: 0o600,
    });
    return res.backupPath || '';
  } finally {
    lock.release();
  }
}

function selectTargets(targetIds) {
  if (!Array.isArray(targetIds) || targetIds.length === 0) return { targets: FLEET_MCP_TARGETS, unknown: [] };
  const known = new Set(FLEET_MCP_TARGETS.map((t) => t.id));
  const want = new Set();
  const unknown = [];
  for (const raw of targetIds) {
    const id = String(raw || '').trim().toLowerCase();
    if (!id) continue;
    if (!known.has(id)) unknown.push(id);
    else want.add(id);
  }
  return { targets: FLEET_MCP_TARGETS.filter((t) => want.has(t.id)), unknown };
}

export async function inspectFleetMcpClients({
  homeDir = os.homedir(),
  pluginRoot = '',
  v2Root = '',
  dataDir = '',
  targetIds = [],
} = {}) {
  const desiredEntries = buildDesiredDfMcpEntries({ pluginRoot, v2Root, dataDir });
  const { targets, unknown } = selectTargets(targetIds);
  if (unknown.length > 0) {
    return {
      ok: false,
      mode: 'dry-run',
      error: `UNKNOWN_MCP_TARGET:${unknown.join(',')}`,
      desiredServers: Object.keys(desiredEntries),
      summary: { total: 0, installed: 0, alreadyConfigured: 0, needsAction: 0, blockedOrError: unknown.length },
      clients: [],
    };
  }
  const clients = [];

  for (const target of targets) {
    const configPath = path.join(homeDir, target.relConfigPath);
    const detectPath = path.join(homeDir, target.detectDir);
    const installed = fsSync.existsSync(detectPath) || fsSync.existsSync(configPath);
    try {
      assertNoReparseInChain(configPath, homeDir);
      const { exists, text } = await readTextIfExists(configPath);
      if (!target.supportsAutoWrite) {
        clients.push({
          id: target.id,
          label: target.label,
          format: target.format,
          configPath,
          installed,
          configExists: exists,
          supportsAutoWrite: false,
          status: 'snippet_only',
          changedKeys: [],
          snippet: buildDeepSeekHarnessSnippet(desiredEntries),
          error: '',
        });
        continue;
      }
      const plan = target.format === 'toml'
        ? planTomlMcpUpdate(text, desiredEntries)
        : planJsonMcpUpdate(text, desiredEntries, { format: target.format, rootKey: target.rootKey, entryFormat: target.entryFormat });
      clients.push({
        id: target.id,
        label: target.label,
        format: target.format,
        configPath,
        installed,
        configExists: exists,
        supportsAutoWrite: true,
        status: plan.status,
        changedKeys: plan.changedKeys,
        error: plan.error || '',
      });
    } catch (err) {
      clients.push({
        id: target.id,
        label: target.label,
        format: target.format,
        configPath,
        installed,
        configExists: false,
        supportsAutoWrite: target.supportsAutoWrite,
        status: 'blocked',
        changedKeys: [],
        error: err?.message || String(err),
      });
    }
  }

  return {
    ok: true,
    mode: 'dry-run',
    desiredServers: Object.keys(desiredEntries),
    summary: {
      total: clients.length,
      installed: clients.filter((c) => c.installed).length,
      alreadyConfigured: clients.filter((c) => c.status === 'already_configured').length,
      needsAction: clients.filter((c) => c.status === 'would_install' || c.status === 'would_update').length,
      blockedOrError: clients.filter((c) => c.status === 'blocked' || c.status === 'parse_error').length,
    },
    clients,
  };
}

export async function applyFleetMcpInstall({
  homeDir = os.homedir(),
  pluginRoot = '',
  v2Root = '',
  dataDir = '',
  targetIds = [],
  allowCreateMissingDir = false,
} = {}) {
  const desiredEntries = buildDesiredDfMcpEntries({ pluginRoot, v2Root, dataDir });
  const { targets, unknown } = selectTargets(targetIds);
  if (unknown.length > 0) {
    return {
      ok: false,
      mode: 'apply',
      error: `UNKNOWN_MCP_TARGET:${unknown.join(',')}`,
      summary: { installed: 0, updated: 0, alreadyConfigured: 0, skipped: 0, failed: unknown.length },
      clients: [],
    };
  }
  const results = [];

  for (const target of targets) {
    const configPath = path.join(homeDir, target.relConfigPath);
    const detectPath = path.join(homeDir, target.detectDir);
    const installed = fsSync.existsSync(detectPath) || fsSync.existsSync(configPath);
    if (!target.supportsAutoWrite) {
      results.push({
        id: target.id,
        label: target.label,
        configPath,
        status: 'snippet_only',
        changedKeys: [],
        backupPath: '',
        snippet: buildDeepSeekHarnessSnippet(desiredEntries),
      });
      continue;
    }
    if (!installed && !allowCreateMissingDir) {
      results.push({
        id: target.id,
        label: target.label,
        configPath,
        status: 'skipped_not_installed',
        changedKeys: [],
        backupPath: '',
      });
      continue;
    }
    try {
      assertNoReparseInChain(configPath, homeDir);
      const { exists, text } = await readTextIfExists(configPath);
      const expectedPrevHash = exists
        ? crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
        : '';
      const plan = target.format === 'toml'
        ? planTomlMcpUpdate(text, desiredEntries)
        : planJsonMcpUpdate(text, desiredEntries, { format: target.format, rootKey: target.rootKey, entryFormat: target.entryFormat });
      if (plan.status === 'parse_error') {
        results.push({ id: target.id, label: target.label, configPath, status: 'parse_error', changedKeys: [], backupPath: '', error: plan.error });
        continue;
      }
      if (plan.status === 'already_configured') {
        results.push({ id: target.id, label: target.label, configPath, status: 'already_configured', changedKeys: [], backupPath: '' });
        continue;
      }
      const backupPath = await writeFileAtomicWithBackup(configPath, plan.nextContent, exists, expectedPrevHash);
      results.push({
        id: target.id,
        label: target.label,
        configPath,
        status: plan.status === 'would_update' ? 'updated' : 'installed',
        changedKeys: plan.changedKeys,
        backupPath,
      });
    } catch (err) {
      results.push({ id: target.id, label: target.label, configPath, status: 'blocked', changedKeys: [], backupPath: '', error: err?.message || String(err) });
    }
  }

  return {
    ok: results.every((r) => r.status !== 'blocked' && r.status !== 'parse_error'),
    mode: 'apply',
    summary: {
      installed: results.filter((r) => r.status === 'installed').length,
      updated: results.filter((r) => r.status === 'updated').length,
      alreadyConfigured: results.filter((r) => r.status === 'already_configured').length,
      skipped: results.filter((r) => r.status === 'skipped_not_installed' || r.status === 'snippet_only').length,
      failed: results.filter((r) => r.status === 'blocked' || r.status === 'parse_error').length,
    },
    clients: results,
  };
}
