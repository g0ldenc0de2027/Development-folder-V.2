import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ControlConfigStore, resolveWorkspaceRoots } from '../src/core/config-store.mjs';
import { resolvePwshExecutable } from '../src/core/process-supervisor.mjs';
import { redactSecrets } from '../src/core/redaction.mjs';
import { createMissionControlModule, resolveWaveLaunch, WAVE_MANIFEST_NAME } from '../src/modules/mission-control.mjs';
import { isDirectEntrypoint } from '../src/server/mcp-server.mjs';

const queueActions = new Map([['pause', 'pause_queue'], ['resume', 'resume_queue']]);
const queueTool = createMissionControlModule().tools.find((tool) => tool.name === 'app_wave_action');

async function runOwnedWave(launch, { output, errorOutput, signals }) {
  const helper = fileURLToPath(new URL('./run-owned-wave.ps1', import.meta.url));
  const data = Buffer.from(JSON.stringify(launch), 'utf8').toString('base64');
  const child = spawn(resolvePwshExecutable(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', helper, '-LaunchData', data], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const cancel = () => child.stdin.destroy();
  child.stdin.on('error', cancel);
  child.stdout.pipe(output, { end: false });
  child.stderr.pipe(errorOutput, { end: false });
  signals.on('SIGINT', cancel);
  try {
    return await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code === null) reject(new Error(`OPERATOR_JOB_EXIT_UNVERIFIED:${signal}`));
        else resolve(code);
      });
    });
  } finally {
    signals.off('SIGINT', cancel);
    child.stdin.destroy();
  }
}

export async function runOperator(args, {
  input, output, errorOutput = output, resolveRoots = resolveWorkspaceRoots, signals = process,
}) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { 'data-dir': { type: 'string' } },
  });
  const [group, command, manifestName] = positionals;
  const queueAction = queueActions.get(command);
  const isWave = group === 'wave' && command === 'run' && positionals.length === 3;
  if (!isWave && (positionals.length !== 2 || group !== 'queue' || !queueAction)) {
    throw new Error('Usage: node scripts/operator.mjs queue <pause|resume> or wave run <tickets*.json> [--data-dir <path>]');
  }
  if (isWave && !WAVE_MANIFEST_NAME.test(manifestName)) throw new Error('INVALID_MANIFEST_NAME');
  if (!input.isTTY || !output.isTTY) {
    throw new Error('INTERACTIVE_TERMINAL_REQUIRED');
  }
  const configuredDataDir = values['data-dir']?.trim();
  if (values['data-dir'] !== undefined && !configuredDataDir) throw new Error('INVALID_DATA_DIR');
  const dataDir = configuredDataDir ? path.resolve(configuredDataDir) : '';
  const roots = await resolveRoots({ dataDir });
  if (!roots.hubRoot && !dataDir) throw new Error('DATA_DIR_REQUIRED_WITHOUT_HUB');
  const store = new ControlConfigStore({ roots });
  await fs.access(store.controlConfigPath);

  const confirmation = isWave ? `run ${manifestName}` : command;
  const terminal = createInterface({ input, output, terminal: true });
  const prompt = new AbortController();
  const abort = () => prompt.abort();
  terminal.once('SIGINT', abort);
  terminal.once('close', abort);
  try {
    output.write(`Action: ${group} ${confirmation}\nConfig: ${store.controlConfigPath}\n`);
    const answer = await terminal.question(`Type "${confirmation}" to confirm: `, { signal: prompt.signal })
      .catch((err) => {
        if (err.name !== 'AbortError') throw err;
      });
    if (answer !== confirmation) {
      output.write('Cancelled.\n');
      return 1;
    }
  } finally {
    terminal.close();
  }

  if (isWave) {
    // Resolve settings again at the point where the operator authorizes the launch.
    const wave = await resolveWaveLaunch({ manifestName }, { roots, store });
    for (const file of [wave.manifestPath, wave.scriptPath]) {
      if (!(await fs.stat(file)).isFile()) throw new Error('WAVE_INPUT_MUST_BE_A_FILE');
    }
    await store.appendOperatorAudit('run_wave_requested', manifestName, `maxParallel=${wave.maxParallel}`);
    const code = await runOwnedWave({ cwd: roots.hubRoot, scriptPath: wave.scriptPath, args: wave.jobArgs }, {
      output, errorOutput, signals,
    });
    await store.appendOperatorAudit('run_wave_finished', manifestName, `exitCode=${code}`);
    return code;
  }

  const result = await queueTool.handler({ action: queueAction }, { roots, store });
  output.write(`Queue ${result.queuePaused ? 'paused' : 'active'}.\n`);
  return 0;
}

if (isDirectEntrypoint(process.argv[1], import.meta.url)) {
  try {
    process.exitCode = await runOperator(process.argv.slice(2), {
      input: process.stdin,
      output: process.stdout,
      errorOutput: process.stderr,
    });
  } catch (err) {
    process.stderr.write(`${redactSecrets(err?.message || String(err))}\n`);
    process.exitCode = 1;
  }
}
