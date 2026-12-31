import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createControlCenterContext } from '../src/server/mcp-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(CC_ROOT, '..');

async function walkMjs(dir) {
  const out = [];
  for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...await walkMjs(full));
    else if (ent.isFile() && ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

async function withDesktopLiteDashboard(fn) {
  const desktopMainUrl = pathToFileURL(path.join(REPO_ROOT, 'desktop', 'src', 'main.mjs')).href;
  const { createDesktopServer } = await import(desktopMainUrl);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t597-parity-'));
  // Keep dataRoot isolated with no valid CC repo pointer so lite dashboard contract is tested deterministically.
  const srv = createDesktopServer({ dataRoot: tmp, v2Root: path.join(tmp, 'no-cc-here') });
  try {
    await srv.listen();
    const res = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${srv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'app_get_dashboard', arguments: { skipPrFetch: true } }),
    });
    assert.equal(res.status, 200, `Desktop /api/ui/tool returned ${res.status}`);
    const payload = await res.json();
    assert.equal(payload.ok, true);
    assert.ok(payload.structuredContent && typeof payload.structuredContent === 'object');
    return await fn(payload.structuredContent, tmp);
  } finally {
    await srv.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

test('T-597 Parity 1: UI hostCapabilities keys match Desktop full-engine and lite capability types', async () => {
  const uiFiles = await walkMjs(path.join(CC_ROOT, 'src', 'ui'));
  const uiCapKeys = new Set();
  for (const uf of uiFiles) {
    const src = await fs.readFile(uf, 'utf8');
    for (const m of src.matchAll(/\bhostCapabilities\??\.([A-Za-z0-9_]+)/g)) {
      uiCapKeys.add(m[1]);
    }
  }
  assert.ok(uiCapKeys.size >= 5, `Expected >=5 hostCapabilities flags consumed by UI, got ${uiCapKeys.size}`);

  const fullSrc = await fs.readFile(path.join(REPO_ROOT, 'desktop', 'src', 'full-engine-runtime.mjs'), 'utf8');
  const hostCapBlockMatch = fullSrc.match(/hostCapabilities\s*:\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(hostCapBlockMatch, 'full-engine-runtime.mjs must declare hostCapabilities block');
  const fullKeys = new Set(
    [...hostCapBlockMatch[1].matchAll(/^\s*([A-Za-z0-9_]+)\s*(?::|,)/gm)].map((m) => m[1]),
  );
  for (const key of uiCapKeys) {
    assert.equal(
      fullKeys.has(key),
      true,
      `UI reads hostCapabilities.${key} but desktop/src/full-engine-runtime.mjs does not declare it`,
    );
  }

  await withDesktopLiteDashboard((dash) => {
    const caps = dash.hostCapabilities;
    assert.ok(caps && typeof caps === 'object');
    const boolKeys = [
      'hasWorkspacePicker',
      'hasUsageEconomics',
      'hasDesignSystem',
      'hasLocalKb',
      'hasImprovementJournal',
      'hasCommercialIdeas',
    ];
    for (const bk of boolKeys) {
      assert.equal(typeof caps[bk], 'boolean', `Desktop lite hostCapabilities.${bk} must be boolean`);
    }
    const arrayKeys = ['kbActions', 'workspaceActions', 'allowedTools', 'supportedMinimalTabs'];
    for (const ak of arrayKeys) {
      assert.equal(Array.isArray(caps[ak]), true, `Desktop lite hostCapabilities.${ak} must be an array`);
    }
  });
});

test('T-597 Parity 2: Desktop lite dashboard exposes summaries for advertised modules and non-ASCII group icons', async () => {
  await withDesktopLiteDashboard((dash) => {
    const requiredSummaries = [
      'mission-control',
      'project-analytics',
      'workspace-picker',
      'queue-workbenches',
      'logs-scoreboard',
      'knowledge-base',
      'extensions-system',
      'improvement-journal',
      'todo-planner',
    ];
    for (const id of requiredSummaries) {
      assert.ok(
        dash.summaries?.[id] && typeof dash.summaries[id] === 'object',
        `Desktop lite dashboard missing summaries['${id}']`,
      );
    }
    if (dash.hostCapabilities?.hasCommercialIdeas) {
      assert.ok(
        dash.summaries?.['todo-planner']?.commercialIdeas
          && typeof dash.summaries['todo-planner'].commercialIdeas === 'object',
        "Desktop lite advertises hasCommercialIdeas=true without summaries['todo-planner'].commercialIdeas",
      );
    }
    assert.ok(Array.isArray(dash.groups) && dash.groups.length >= 4);
    for (const g of dash.groups) {
      assert.ok(typeof g.icon === 'string' && g.icon.length > 0, `Group ${g.id} has empty icon`);
      assert.equal(
        /[^\x00-\x7F]/.test(g.icon),
        true,
        `Group ${g.id} icon '${g.icon}' must be a non-ASCII symbol (no ASCII placeholders like 'sys')`,
      );
    }
  });
});

test('T-597 Parity 3: capabilities.json modules and Desktop supportedMinimalTabs map to registered UI views', async () => {
  const uiFiles = await walkMjs(path.join(CC_ROOT, 'src', 'ui'));
  const uiCorpus = (await Promise.all(uiFiles.map((f) => fs.readFile(f, 'utf8')))).join('\n');
  const registeredViewIds = new Set(
    [...uiCorpus.matchAll(/registerView\(\s*\{\s*id\s*:\s*['"]([a-z0-9-]+)['"]/g)].map((m) => m[1]),
  );
  const caps = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'capabilities.json'), 'utf8'));
  assert.ok(Array.isArray(caps.modules) && caps.modules.length > 0);
  for (const mod of caps.modules) {
    if (mod?.id) {
      assert.equal(
        registeredViewIds.has(mod.id),
        true,
        `capabilities.json module '${mod.id}' has no registered UI view`,
      );
    }
  }

  await withDesktopLiteDashboard((dash) => {
    const minTabs = dash.hostCapabilities?.supportedMinimalTabs || [];
    assert.ok(minTabs.length >= 2, 'Desktop supportedMinimalTabs must not be empty');
    for (const tab of minTabs) {
      assert.equal(
        uiCorpus.includes(`'${tab}'`) || uiCorpus.includes(`"${tab}"`),
        true,
        `Desktop supportedMinimalTabs entry '${tab}' is not referenced in Control Center UI`,
      );
    }
  });
});

test('T-597 Parity 4: Control Center live getDashboardSnapshot populates summaries for all active modules', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t597-cc-dash-'));
  try {
    const ctx = createControlCenterContext({
      pluginRoot: CC_ROOT,
      v2Root: REPO_ROOT,
      devFolderRoot: tmp,
      dataDir: tmp,
    });
    const dash = await ctx.registry.getDashboardSnapshot(ctx, { skipExternalPrFetch: true, forceRefresh: true });
    assert.ok(dash && Array.isArray(dash.modules) && dash.modules.length > 0);
    assert.ok(dash.summaries && typeof dash.summaries === 'object');
    const sharedSummaryOwner = {
      'project-progress': 'project-analytics',
      'project-cost': 'project-analytics',
      'project-velocity': 'project-analytics',
    };
    for (const mod of dash.modules) {
      if (mod?.status === 'active' || !mod?.status) {
        const key = sharedSummaryOwner[mod.id] || mod.id;
        assert.ok(
          dash.summaries[key] && typeof dash.summaries[key] === 'object',
          `Active module '${mod.id}' (summary key '${key}') returned missing/null summary in getDashboardSnapshot()`,
        );
      }
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
