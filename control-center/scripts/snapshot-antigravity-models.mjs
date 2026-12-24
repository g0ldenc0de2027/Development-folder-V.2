import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { discoverAntigravityCatalog } from '../src/core/adapters/primary-providers.mjs';

function parseArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? String(process.argv[idx + 1] || '').trim() : '';
}

async function writeAtomic(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, filePath);
}

const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS || '';
const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN || '';
if (!lsAddress || !csrfToken) {
  console.log(JSON.stringify({ ok: false, reason: 'NO_ANTIGRAVITY_LS_ENV' }));
  process.exit(0);
}

const defaultDataDir = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'df-control-center');
const dataDir = parseArg('--data-dir') || defaultDataDir;
const pluginRoot = parseArg('--plugin-root');

const res = await discoverAntigravityCatalog({ lsAddress, csrfToken });
if (res.source !== 'antigravity_ls_live') {
  console.log(JSON.stringify({ ok: false, reason: res.source }));
  process.exit(1);
}

const subagentAliases = new Set(['', 'pro', 'flash', 'flash_lite']);
const models = (res.models || [])
  .filter((m) => m && !subagentAliases.has(m.id))
  .map((m) => ({
    id: m.id,
    ...(m.internalId ? { internalId: m.internalId } : {}),
    label: m.label,
    supportsImages: Boolean(m.supportsImages),
    quotaInfo: m.quotaInfo
      ? { remainingFraction: m.quotaInfo.remainingFraction, resetTime: m.quotaInfo.resetTime }
      : null,
  }));

const payload = {
  capturedAtUtc: new Date().toISOString(),
  accountName: res.accountName || '',
  planStatus: res.planStatus || null,
  models,
};

const targets = [path.join(dataDir, 'runtime-antigravity-models.json')];
if (pluginRoot) targets.push(path.join(pluginRoot, 'runtime-antigravity-models.json'));
for (const target of targets) {
  await writeAtomic(target, payload);
}

console.log(JSON.stringify({
  ok: true,
  accountName: payload.accountName,
  planName: payload.planStatus?.planName || '',
  modelsCount: models.length,
  targets,
}));
