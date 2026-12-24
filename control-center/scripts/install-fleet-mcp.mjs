#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyFleetMcpInstall, inspectFleetMcpClients } from '../src/core/mcp-client-installer.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = path.resolve(HERE, '..');
const DEFAULT_V2_ROOT = path.resolve(HERE, '../..');

function parseArgs(argv) {
  let apply = false;
  let pluginRoot = DEFAULT_PLUGIN_ROOT;
  let v2Root = DEFAULT_V2_ROOT;
  let homeDir = os.homedir();
  const targetIds = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') apply = true;
    else if (a === '--dry-run') apply = false;
    else if (a === '--plugin-root' && argv[i + 1]) pluginRoot = path.resolve(argv[++i]);
    else if (a === '--v2-root' && argv[i + 1]) v2Root = path.resolve(argv[++i]);
    else if (a === '--home-dir' && argv[i + 1]) homeDir = path.resolve(argv[++i]);
    else if (a === '--target' && argv[i + 1]) targetIds.push(argv[++i]);
  }
  return { apply, pluginRoot, v2Root, homeDir, targetIds };
}

const opts = parseArgs(process.argv.slice(2));
const report = opts.apply
  ? await applyFleetMcpInstall(opts)
  : await inspectFleetMcpClients(opts);

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exitCode = report.ok ? 0 : 1;
