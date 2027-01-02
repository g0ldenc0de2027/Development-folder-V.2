import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ArbiterError, assertSafeLedgerPath } from './ledger/db.mjs';
import {
  ArbiterLedger,
  computeCurrentBootId,
  computeLastBootUpTimeUtc,
  defaultVerifyPidStartTime,
} from './ledger/state-machine.mjs';
import { importLegacyScoreboard } from './ledger/telemetry-store.mjs';
import { runArbiterDiagnostics } from './ledger/diagnostics.mjs';
import { validateControlPlanePipePolicy } from './runtime/malfex-guard.mjs';
import {
  runGuardsCommand,
  runIsolationCommand,
  runIsolationCommandSync,
  runPlanWaveCommand,
  runVerifyVaultCommand,
} from './runtime/cli-subcommands.mjs';
import {
  runAdaptersCommand,
  runAdaptersCommandAsync,
  runContextMapCommand,
  runMergeTrainCommand,
  runMergeTrainCommandAsync,
  runSandboxProbeCommand,
  runTelemetryAuditCommand,
  runTelemetryAuditCommandAsync,
} from './runtime/cli-subcommands-extra.mjs';

import { runOrchCanaryCommand } from './runtime/canary.mjs';

const KNOWN_COMMANDS = new Set(['init', 'status', 'events', 'verify-chain', 'stats', 'reconcile', 'lease-info', 'doctor', 'guards', 'isolation', 'plan-wave', 'verify-vault', 'adapters', 'context-map', 'merge-train', 'telemetry-audit', 'sandbox-probe', 'canary']);
const READ_ONLY_COMMANDS = new Set(['status', 'events', 'verify-chain', 'stats', 'lease-info', 'doctor', 'guards', 'isolation', 'plan-wave', 'verify-vault', 'adapters', 'context-map', 'merge-train', 'telemetry-audit', 'sandbox-probe', 'canary']);

function uninitializedPayload(command, safeDbPath) {
  switch (command) {
    case 'status':
      return {
        command: 'status',
        initialized: false,
        dbPath: safeDbPath,
        hashChain: { valid: true, checkedCount: 0, headHash: 'GENESIS' },
        tasks: [],
        activeRuns: []
      };
    case 'events':
      return { command: 'events', initialized: false, dbPath: safeDbPath, count: 0, events: [] };
    case 'verify-chain':
      return {
        command: 'verify-chain',
        initialized: false,
        dbPath: safeDbPath,
        valid: true,
        checkedCount: 0,
        brokenSeq: null,
        reason: null,
        headHash: 'GENESIS'
      };
    case 'stats':
      return { command: 'stats', initialized: false, dbPath: safeDbPath, rows: [] };
    case 'lease-info':
      return { command: 'lease-info', initialized: false, dbPath: safeDbPath, lease: null };
    default:
      throw new ArbiterError('ERR_UNKNOWN_CLI_COMMAND', 400, `Unknown df orch command "${command}".`);
  }
}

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
  if (!KNOWN_COMMANDS.has(command)) {
    throw new ArbiterError('ERR_UNKNOWN_CLI_COMMAND', 400, `Unknown df orch command "${command}".`);
  }
  if (flags['pipe-name']) {
    validateControlPlanePipePolicy({
      pipeName: String(flags['pipe-name']),
      ownerSid: String(flags['owner-sid'] || ''),
      denyLowIntegrity: true,
      verifyClientPid: true,
      clientPid: Number(flags['client-pid'] || 0),
      expectedClientPid: Number(flags['expected-client-pid'] || 0),
    });
  }
  const dbPath = resolveDbPath(flags);
  const isReadOnly = READ_ONLY_COMMANDS.has(command);

  const projectRoot = flags['project-root'] ? path.resolve(flags['project-root']) : process.cwd();
  if (command === 'isolation') {
    const data = runIsolationCommandSync({ projectRoot, flags });
    return { exitCode: data.ok ? 0 : 2, data };
  }
  if (command === 'verify-vault') {
    const data = runVerifyVaultCommand({ projectRoot });
    return { exitCode: data.ok ? 0 : 2, data };
  }
  if (command === 'adapters') {
    const data = runAdaptersCommand();
    return { exitCode: data.ok ? 0 : 2, data };
  }
  if (command === 'context-map') {
    const data = runContextMapCommand({ flags });
    return { exitCode: data.ok ? 0 : 2, data };
  }
  if (command === 'merge-train') {
    const data = runMergeTrainCommand();
    return { exitCode: data.ok ? 0 : 2, data };
  }
  if (command === 'telemetry-audit') {
    const data = runTelemetryAuditCommand();
    return { exitCode: data.ok ? 0 : 2, data };
  }
  if (command === 'sandbox-probe') {
    return {
      exitCode: 0,
      data: {
        command: 'sandbox-probe',
        ok: true,
        asyncRequired: true,
        note: 'Invoke via CLI entrypoint or await runSandboxProbeCommand() to execute the live AppContainer self-probe.',
      },
    };
  }
  if (command === 'canary') {
    return {
      exitCode: 2,
      data: {
        command: 'canary',
        ok: false,
        error: 'ERR_ASYNC_REQUIRED',
        asyncRequired: true,
        note: 'Invoke via CLI entrypoint or await runOrchCanaryCommand() to execute the live ARBITER E2E canary.',
      },
    };
  }

  if (command === 'doctor') {
    const report = runArbiterDiagnostics(dbPath, {
      verifyChain: !Boolean(flags.fast || flags['no-verify-chain']),
    });
    return {
      exitCode: report.status === 'corrupt' ? 2 : 0,
      data: report,
    };
  }

  if (isReadOnly) {
    const safeDbPath = assertSafeLedgerPath(dbPath);
    if (safeDbPath !== ':memory:' && !fs.existsSync(safeDbPath)) {
      if (command === 'guards') {
        const data = runGuardsCommand({ dbPath: safeDbPath, ledgerStatus: null, flags });
        return { exitCode: data.ok ? 0 : 2, data };
      }
      if (command === 'plan-wave') {
        const data = runPlanWaveCommand({ dbPath: safeDbPath, ledgerStatus: null, flags });
        return { exitCode: 0, data };
      }
      return {
        exitCode: 0,
        data: uninitializedPayload(command, safeDbPath)
      };
    }
  }

  const ledger = new ArbiterLedger(dbPath, { readOnly: isReadOnly });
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
        const page = ledger.listEventsPage({
          limit: flags.limit ? Number(flags.limit) : 50,
          taskId: flags['task-id'] || null,
          runId: flags['run-id'] || null,
          eventType: flags['event-type'] || null,
          correlationId: flags['correlation-id'] || null,
          beforeSeq: flags['before-seq'] !== undefined ? Number(flags['before-seq']) : null,
          afterSeq: flags['after-seq'] !== undefined ? Number(flags['after-seq']) : null,
        });
        return {
          exitCode: 0,
          data: {
            command: 'events',
            dbPath: ledger.dbPath,
            count: page.items.length,
            hasMore: page.hasMore,
            nextBeforeSeq: page.nextBeforeSeq,
            events: page.items,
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
        const bootId = flags['boot-id'] || computeCurrentBootId();
        const lastBootUpTimeUtc = flags['last-boot-utc'] || computeLastBootUpTimeUtc();
        const result = ledger.reconcileOnBoot({
          currentBootId: bootId,
          lastBootUpTimeUtc,
          verifyPidStartTimeFn: defaultVerifyPidStartTime,
        });
        return {
          exitCode: 0,
          data: {
            command: 'reconcile',
            dbPath: ledger.dbPath,
            bootId,
            lastBootUpTimeUtc,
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
      case 'guards': {
        const data = runGuardsCommand({
          dbPath: ledger.dbPath,
          ledgerStatus: ledger.getStatus({ verifyChain: false }),
          flags,
        });
        return { exitCode: data.ok ? 0 : 2, data };
      }
      case 'plan-wave': {
        const queuedTasks = ledger.db
          .prepare("SELECT task_id, write_set_json, lifecycle_state FROM tasks WHERE lifecycle_state IN ('QUEUED','BACKLOG','READY','TODO') ORDER BY created_at_utc ASC")
          .all();
        const statusWithTasks = { ...ledger.getStatus({ verifyChain: false }), tasks: queuedTasks };
        const data = runPlanWaveCommand({
          dbPath: ledger.dbPath,
          ledgerStatus: statusWithTasks,
          flags,
        });
        return { exitCode: 0, data };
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
    const argv = process.argv.slice(2);
    const { command, flags } = parseArgs(argv);
    const res = command === 'isolation'
      ? await runIsolationCommand({
        projectRoot: flags['project-root'] ? path.resolve(flags['project-root']) : process.cwd(),
        flags,
      }).then((data) => ({ exitCode: data.ok ? 0 : 2, data }))
      : command === 'sandbox-probe'
        ? await runSandboxProbeCommand({ flags }).then((data) => ({ exitCode: data.ok ? 0 : 2, data }))
        : command === 'canary'
          ? await runOrchCanaryCommand({ repoRoot: flags['project-root'] ? path.resolve(flags['project-root']) : '' }).then((data) => ({ exitCode: data.ok ? 0 : 2, data }))
          : command === 'adapters'
            ? await runAdaptersCommandAsync().then((data) => ({ exitCode: data.ok ? 0 : 2, data }))
            : command === 'merge-train'
              ? await runMergeTrainCommandAsync().then((data) => ({ exitCode: data.ok ? 0 : 2, data }))
              : command === 'telemetry-audit'
                ? await runTelemetryAuditCommandAsync().then((data) => ({ exitCode: data.ok ? 0 : 2, data }))
                : runCli(argv);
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
