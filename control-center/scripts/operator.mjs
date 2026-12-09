import fs from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ControlConfigStore, resolveWorkspaceRoots } from '../src/core/config-store.mjs';
import { redactSecrets } from '../src/core/redaction.mjs';
import { createMissionControlModule } from '../src/modules/mission-control.mjs';
import { isDirectEntrypoint } from '../src/server/mcp-server.mjs';

const queueActions = new Map([['pause', 'pause_queue'], ['resume', 'resume_queue']]);
const queueTool = createMissionControlModule().tools.find((tool) => tool.name === 'app_wave_action');

export async function runQueueOperator(args, { input, output, resolveRoots = resolveWorkspaceRoots }) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { 'data-dir': { type: 'string' } },
  });
  const [group, command] = positionals;
  const action = queueActions.get(command);
  if (positionals.length !== 2 || group !== 'queue' || !action) {
    throw new Error('Usage: node scripts/operator.mjs queue <pause|resume> [--data-dir <path>]');
  }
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
  const terminal = createInterface({ input, output, terminal: true });
  try {
    output.write(`Action: queue ${command}\nConfig: ${store.controlConfigPath}\n`);
    if (await terminal.question(`Type "${command}" to confirm: `) !== command) {
      output.write('Cancelled.\n');
      return 1;
    }
  } finally {
    terminal.close();
  }

  // The process inherits the operator's OS identity. There is no MCP entry point here.
  const result = await queueTool.handler({ action }, { roots, store });
  output.write(`Queue ${result.queuePaused ? 'paused' : 'active'}.\n`);
  return 0;
}

if (isDirectEntrypoint(process.argv[1], import.meta.url)) {
  try {
    process.exitCode = await runQueueOperator(process.argv.slice(2), {
      input: process.stdin,
      output: process.stdout,
    });
  } catch (err) {
    process.stderr.write(`${redactSecrets(err?.message || String(err))}\n`);
    process.exitCode = 1;
  }
}
