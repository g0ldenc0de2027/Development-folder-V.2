import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { ArbiterError } from './ledger/db.mjs';
import { ArbiterLedger } from './ledger/state-machine.mjs';
import { importLegacyScoreboard } from './ledger/telemetry-store.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const key = token.slice(2);
    if (key === 'json' || key === 'only-green' || key === 'fast' || key === 'no-verify-chain') {
      flags[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new ArbiterError('ERR_CLI_MISSING_VALUE', 400, `Flag --${key} requires a value.`);
    }
    flags[key] = next;
    i += 1;
  }
  return { command: positionals[0] || 'status', positionals: positionals.slice(1), flags };
}

function resolveDbPath(flags) {
  if (flags.db) {
    return path.resolve(flags.db);
  }
  const projectRoot = flags['project-root'] ? path.resolve(flags['project-root']) : process.cwd();
  return path.join(projectRoot, '.work', 'arbiter', 'runtime.sqlite');
}

export function runCli(argv = process.argv.slice(2)) {
  const { command, flags } = parseArgs(argv);
  const dbPath = resolveDbPath(flags);

  const ledger = new ArbiterLedger(dbPath);
  try {
    switch (command) {
      case 'init': {
        let imported = { importedCount: 0, skipped: true };
        if (flags['import-scoreboard']) {
          imported = importLegacyScoreboard(ledger.db, path.resolve(flags['import-scoreboard']));
        }
        const status = ledger.getStatus();
        return {
          exitCode: 0,
          data: {
            command: 'init',
            initialized: true,
            dbPath: ledger.dbPath,
            pragmas: ledger.pragmas,
            importedScoreboard: imported,
            hashChain: status.hashChain
          }
        };
      }
      case 'status': {
        const fastMode = Boolean(flags.fast || flags['no-verify-chain']);
        return {
          exitCode: 0,
          data: {
            command: 'status',
            ...ledger.getStatus({ verifyChain: !fastMode })
          }
        };
      }
      case 'events': {
        const events = ledger.listEvents({
          limit: flags.limit ? Number(flags.limit) : 50,
          taskId: flags['task-id'] || null
        });
        return {
          exitCode: 0,
          data: {
            command: 'events',
            dbPath: ledger.dbPath,
            count: events.length,
            events
          }
        };
      }
      case 'verify-chain': {
        const result = ledger.verifyChain();
        return {
          exitCode: result.valid ? 0 : 2,
          data: {
            command: 'verify-chain',
            dbPath: ledger.dbPath,
            ...result
          }
        };
      }
      case 'stats': {
        const stats = ledger.getStats({
          providerId: flags.provider || null,
          modelId: flags.model || null,
          channel: flags.channel || null,
          onlyEnabledGreen: Boolean(flags['only-green'])
        });
        return {
          exitCode: 0,
          data: {
            command: 'stats',
            dbPath: ledger.dbPath,
            ...stats
          }
        };
      }
      case 'reconcile': {
        const bootId = flags['boot-id'] || `${os.hostname()}:${Math.floor(Date.now() - os.uptime() * 1000)}`;
        const result = ledger.reconcileOnBoot({ currentBootId: bootId });
        return {
          exitCode: 0,
          data: {
            command: 'reconcile',
            dbPath: ledger.dbPath,
            bootId,
            ...result
          }
        };
      }
      case 'lease-info': {
        return {
          exitCode: 0,
          data: {
            command: 'lease-info',
            dbPath: ledger.dbPath,
            lease: ledger.getCoordinatorLease()
          }
        };
      }
      default:
        throw new ArbiterError('ERR_UNKNOWN_CLI_COMMAND', 400, `Unknown df orch command "${command}".`);
    }
  } finally {
    ledger.close();
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(fs.realpathSync(path.resolve(process.argv[1]))).href;
}

if (isMainModule()) {
  try {
    const res = runCli(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(res.data, null, 2)}\n`);
    process.exit(res.exitCode);
  } catch (err) {
    const payload = err instanceof ArbiterError
      ? err.toJSON()
      : { error: { code: 'ERR_UNHANDLED', statusCode: 500, message: err?.message || String(err) } };
    process.stderr.write(`${JSON.stringify(payload, null, 2)}\n`);
    process.exit(2);
  }
}
