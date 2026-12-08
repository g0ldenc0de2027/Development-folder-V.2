#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveZCodePaths() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const defaultResources = path.join(localAppData, 'Programs', 'ZCode', 'resources');
  const scriptPath = process.env.ZCODE_CLI_SCRIPT || path.join(defaultResources, 'glm', 'zcode.cjs');
  const builtinCfg = process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE || path.join(defaultResources, 'config', 'provider', 'zcode-builtin.json');
  return { scriptPath, builtinCfg };
}

function stripUnsupportedFlags(args) {
  const cleaned = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--model' || arg === '--reasoning-effort' || arg === '--effort') {
      if (i + 1 < args.length && !String(args[i + 1]).startsWith('-')) {
        i += 1;
      }
      continue;
    }
    if (/^--(?:model|reasoning-effort|effort)=/.test(arg)) {
      continue;
    }
    cleaned.push(arg);
  }
  return cleaned;
}

const { scriptPath, builtinCfg } = resolveZCodePaths();
if (!fs.existsSync(scriptPath)) {
  console.error(`ZCode CLI entrypoint not found: ${scriptPath}`);
  process.exit(1);
}

const env = { ...process.env };
if (fs.existsSync(builtinCfg)) {
  env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtinCfg;
  env.ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE = builtinCfg;
}

const forwardedArgs = stripUnsupportedFlags(process.argv.slice(2));
const result = spawnSync(process.execPath, [scriptPath, ...forwardedArgs], {
  stdio: 'inherit',
  env,
  windowsHide: true,
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(typeof result.status === 'number' ? result.status : 0);
