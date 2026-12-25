#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyFleetMcpInstall, inspectFleetMcpClients } from '../src/core/mcp-client-installer.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = path.resolve(HERE, '..');
const DEFAULT_DATA_DIR = process.env.DF_CONTROL_DATA_DIR
  || path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'df-control-center');

function resolveDefaultV2Root() {
  try {
    const rr = JSON.parse(fs.readFileSync(path.join(DEFAULT_PLUGIN_ROOT, 'runtime-roots.json'), 'utf8'));
    if (rr && typeof rr.v2Root === 'string' && rr.v2Root.trim()) return path.resolve(rr.v2Root.trim());
  } catch {}
  return path.resolve(HERE, '../..');
}

function parseArgs(argv) {
  let apply = false;
  let pluginRoot = DEFAULT_PLUGIN_ROOT;
  let v2Root = resolveDefaultV2Root();
  let dataDir = DEFAULT_DATA_DIR;
  let homeDir = os.homedir();
  const targetIds = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') apply = true;
    else if (a === '--dry-run') apply = false;
    else if (a === '--plugin-root' && argv[i + 1]) pluginRoot = path.resolve(argv[++i]);
    else if (a === '--v2-root' && argv[i + 1]) v2Root = path.resolve(argv[++i]);
    else if (a === '--data-dir' && argv[i + 1]) dataDir = path.resolve(argv[++i]);
    else if (a === '--home-dir' && argv[i + 1]) homeDir = path.resolve(argv[++i]);
    else if (a === '--target' && argv[i + 1]) targetIds.push(argv[++i]);
  }
  return { apply, pluginRoot, v2Root, dataDir, homeDir, targetIds };
}

const opts = parseArgs(process.argv.slice(2));
const report = opts.apply
  ? await applyFleetMcpInstall(opts)
  : await inspectFleetMcpClients(opts);

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exitCode = report.ok ? 0 : 1;
