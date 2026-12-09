import fs from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { ControlConfigStore, resolveWorkspaceRoots } from '../src/core/config-store.mjs';
import { redactSecrets } from '../src/core/redaction.mjs';
import { createMissionControlModule } from '../src/modules/mission-control.mjs';
import { isDirectEntrypoint } from '../src/server/mcp-server.mjs';

const queueActions = new Map([['pause', 'pause_queue'], ['resume', 'resume_queue']]);
const queueTool = createMissionControlModule().tools.find((tool) => tool.name === 'app_wave_action');

export async function runQueueOperator(args, { input, output, resolveRoots = resolveWorkspaceRoots }) {
  const [group, command] = args;
  const action = queueActions.get(command);
  if (args.length !== 2 || group !== 'queue' || !action) {
    throw new Error('Usage: node scripts/operator.mjs queue <pause|resume>');
  }
  if (!input.isTTY || !output.isTTY) {
    throw new Error('INTERACTIVE_TERMINAL_REQUIRED');
  }
  const roots = await resolveRoots();
  if (!roots.hubRoot) throw new Error('HUB_ROOT_NOT_CONFIGURED');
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
