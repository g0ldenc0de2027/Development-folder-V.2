import { ControlConfigStore, PLUGIN_ROOT, resolveWorkspaceRoots } from '../src/core/config-store.mjs';
import { parseTodoQuickInput } from '../src/core/todo-nlp.mjs';
import { TodoStore } from '../src/core/todo-store.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 2) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(tok);
    }
  }
  return { cmd: positionals[0] || '', positionals, flags };
}

function decodeTextArg(plainVal, b64Val) {
  if (typeof b64Val === 'string' && b64Val.length > 0) {
    return Buffer.from(b64Val, 'base64').toString('utf8');
  }
  return typeof plainVal === 'string' ? plainVal : '';
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const dataDir = typeof flags['data-dir'] === 'string'
    ? flags['data-dir']
    : (process.env.DF_CONTROL_DATA_DIR || '');

  if (cmd === 'parse') {
    const raw = decodeTextArg(flags.input, flags['input-b64']);
    console.log(JSON.stringify({ ok: true, parsed: parseTodoQuickInput(raw) }));
    return;
  }

  const roots = await resolveWorkspaceRoots({ pluginRoot: PLUGIN_ROOT, dataDir });
  const cfgStore = new ControlConfigStore({ roots });
  const store = new TodoStore({ dbPath: cfgStore.todoDbPath });

  try {
    if (cmd === 'add') {
      const rawInput = decodeTextArg(flags.input, flags['input-b64']).trim();
      const notes = decodeTextArg(flags.notes, flags['notes-b64']).trim();
      if (!rawInput) throw new Error('TODO_CLI_INPUT_REQUIRED');

      const task = store.createTask({
        rawInput,
        ...(notes ? { notes } : {}),
        ...(typeof flags['list-id'] === 'string' && flags['list-id'] ? { listId: flags['list-id'] } : {}),
        ...(flags['my-day'] ? { inMyDay: true } : {}),
        ...(flags.important ? { important: true } : {}),
      });
      console.log(JSON.stringify({ ok: true, task }));
      return;
    }

    if (cmd === 'lists') {
      const snap = store.query({ smartList: 'all', includeCompleted: false });
      console.log(JSON.stringify({ ok: true, lists: snap.lists, counts: snap.counts }));
      return;
    }

    if (cmd === 'query') {
      const smartList = typeof flags.smart === 'string' && flags.smart ? flags.smart : 'my_day';
      const search = decodeTextArg(flags.search, flags['search-b64']);
      const snap = store.query({ smartList, search, includeCompleted: !flags['open-only'] });
      console.log(JSON.stringify({ ok: true, snapshot: snap }));
      return;
    }

    throw new Error(`TODO_CLI_UNKNOWN_COMMAND:${cmd || '<empty>'}`);
  } finally {
    store.close();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
