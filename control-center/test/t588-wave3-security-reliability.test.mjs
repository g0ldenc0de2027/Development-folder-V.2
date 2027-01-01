import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildAcpActionKey,
  buildAgyAcpSpawnSpec,
  evaluateAcpPermissionRequest,
  isPathInsideRoot,
  isStrictReadOnlyCommand,
  MAX_ACP_DENIAL_ROUNDS,
} from '../src/core/agy-acp-policy.mjs';
import {
  buildKeyedDenylistHashes,
  diffRotatedSecrets,
  evaluateCoverageClosureGate,
  lintStrictSkillYamlFrontmatter,
  scanTextWithKeyedDenylist,
} from '../src/core/leak-guard-policy.mjs';
import { planJsonMcpUpdate } from '../src/core/mcp-installer-plan.mjs';
import {
  buildOrphanWatchdogSpec,
  killPidTreeVerified,
  selectVerifiedDescendants,
} from '../src/core/process-supervisor.mjs';
import {
  redactSecrets,
  sanitizeGitRemote,
  scanZeroEchoPrivacy,
  validateTelemetryPayloadTier,
} from '../src/core/redaction.mjs';
import {
  acquireTwoLayerWriterLockAsync,
  computeProjectStateKey,
  hardenNtfsDaclSync,
  inspectNtfsDaclSync,
  matchSubagentPatternSafe,
  RETIRED_MTIME_SEC,
  writeFileAtomicAclSafe,
} from '../src/core/win-safe-io.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createSpecGateSecurityModule } from '../src/modules/spec-gate-security.mjs';

test('T-588 redaction: escaped PEM, data URI, raw base64 >=600c, sanitizeGitRemote & zero-echo privacy', () => {
  const beginHeader = ['-----BEGIN', 'ED25519', 'PRIVATE KEY-----'].join(' ');
  const endFooter = ['-----END', 'ED25519', 'PRIVATE KEY-----'].join(' ');
  const escapedPem = `{"key":"${beginHeader}\\nAAAABBBBCCCCDDDDEEEE\\n${endFooter}"}`;
  const redactedPem = redactSecrets(escapedPem);
  assert.ok(redactedPem.includes('[REDACTED_PRIVATE_KEY]'));
  assert.ok(!redactedPem.includes('AAAABBBBCCCCDDDDEEEE'));

  const longB64 = 'A'.repeat(620);
  const redB64 = redactSecrets(`blob=${longB64}`);
  assert.ok(redB64.includes('[REDACTED_BASE64_BLOB]'), `expected base64 redaction, got: ${redB64.slice(0, 80)}`);

  const dataUri = `img="data:image/png;base64,${'B'.repeat(80)}"`;
  assert.ok(redactSecrets(dataUri).includes('[REDACTED_DATA_URI]'));

  assert.equal(
    sanitizeGitRemote('https://user:pass123@github.com/org/repo.git'),
    'https://[REDACTED]@github.com/org/repo.git',
  );

  // Zero-echo privacy scanner catches glued IP, ignores timestamp & dotted code calls
  const glued = scanZeroEchoPrivacy({ host: 'ESXI10.10.0.95', ts: '21:35:00', call: 'json.load() os.uname()' });
  assert.equal(glued.ok, false);
  assert.ok(glued.findings.some((f) => f.klass === 'IP_ADDRESS' && f.path === '$.host'));
  assert.equal(glued.findings.some((f) => f.klass === 'IPV6_ADDRESS'), false);
  assert.equal(glued.findings.some((f) => f.klass === 'DOMAIN_NAME'), false);
  assert.ok(!JSON.stringify(glued).includes('10.10.0.95'));

  // Fatal UTF-8 & byte cap
  const badUtf8 = scanZeroEchoPrivacy(Buffer.from([0xff, 0xfe, 0xfd]));
  assert.equal(badUtf8.ok, false);
  assert.equal(badUtf8.findings[0].klass, 'INVALID_UTF8');

  const tooBig = scanZeroEchoPrivacy('x'.repeat(300), { maxBytes: 128 });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.truncated, true);
  assert.equal(tooBig.findings[0].klass, 'PAYLOAD_TOO_LARGE');

  // Tier A vs Tier R separation
  assert.equal(validateTelemetryPayloadTier({ payload: { event: 'ok', count: 1 }, tier: 'A' }).ok, true);
  assert.equal(validateTelemetryPayloadTier({ payload: { event: 'ok', extra: 'no' }, tier: 'A' }).ok, false);
  assert.equal(validateTelemetryPayloadTier({ payload: { note: 'clean' }, tier: 'R', consentGranted: false }).ok, false);
  assert.equal(validateTelemetryPayloadTier({ payload: { rawText: 'nope' }, tier: 'R', consentGranted: true }).ok, false);
  assert.equal(validateTelemetryPayloadTier({ payload: { note: 'clean metric' }, tier: 'R', consentGranted: true }).ok, true);
});

test('T-588 leak-guard-policy: fail-closed keyed-HMAC Cyrillic shingles, rotated diff, closure gate & strict YAML', () => {
  assert.equal(buildKeyedDenylistHashes([], 'k1').exitCode, 2);
  assert.equal(buildKeyedDenylistHashes(['secret'], '').exitCode, 2);

  const key = 'unit-test-hmac-key-not-a-secret';
  const built = buildKeyedDenylistHashes(['Секретный Проект Альфа', 'Acme Corp'], key);
  assert.equal(built.ok, true);

  const hit = scanTextWithKeyedDenylist('строка 1\nупомянут секретный\nпроект альфа тут', {
    hashedDenylist: built.hashes,
    key,
    maxShingleWords: 3,
  });
  assert.equal(hit.ok, false);
  assert.equal(hit.exitCode, 1);
  assert.equal(hit.matches.length, 1);
  assert.equal(hit.matches[0].shingleWords, 3);
  assert.ok(!JSON.stringify(hit).includes('секретный'));

  const diff = diffRotatedSecrets({
    prevEntries: [{ path: 'a.env', value: 'old-v1' }, { path: 'same.env', value: 'keep' }],
    nextEntries: [{ path: 'a.env', value: 'new-v2' }, { path: 'same.env', value: 'keep' }, { path: 'b.env', value: 'added' }],
    hmacKey: key,
  });
  assert.equal(diff.rotated.length, 1);
  assert.equal(diff.rotated[0].path, 'a.env');
  assert.equal(diff.unchanged.length, 1);
  assert.equal(diff.added.length, 1);
  assert.ok(!JSON.stringify(diff).includes('new-v2'));

  const closed = evaluateCoverageClosureGate([{ id: 'c1', status: 'passed' }, { id: 'c2', status: 'blocked' }]);
  assert.equal(closed.cleanCloseAllowed, false);
  assert.equal(closed.caveatBanner, 'Not tested — do not read as passing');

  assert.equal(lintStrictSkillYamlFrontmatter('---\nname: ok\ndescription: "foo: bar"\n---\n').ok, true);
  assert.equal(lintStrictSkillYamlFrontmatter('---\nname: bad\ndescription: foo: bar\n---\n').ok, false);
  assert.equal(lintStrictSkillYamlFrontmatter('---\nname: bad\x07\n---\n').ok, false);
});

test('T-588 agy-acp-policy: closes readOnlyCommand holes, checks root boundary, pauses idle & caps denials', () => {
  assert.equal(isStrictReadOnlyCommand('git status'), true);
  assert.equal(isStrictReadOnlyCommand('git diff --stat'), true);
  assert.equal(isStrictReadOnlyCommand('find . -name "*.mjs"'), true);

  // Donor bypass traps MUST be blocked
  assert.equal(isStrictReadOnlyCommand('find . -fprintf /tmp/pwn %p'), false);
  assert.equal(isStrictReadOnlyCommand('find . -fls /tmp/pwn'), false);
  assert.equal(isStrictReadOnlyCommand('env'), false);
  assert.equal(isStrictReadOnlyCommand('printenv'), false);
  assert.equal(isStrictReadOnlyCommand('git diff --output=/tmp/pwn'), false);
  assert.equal(isStrictReadOnlyCommand('git -c core.pager=sh log'), false);
  assert.equal(isStrictReadOnlyCommand("awk 'BEGIN{system(\"id\")}'"), false);
  assert.equal(isStrictReadOnlyCommand('ls && rm -rf /'), false);

  assert.equal(isPathInsideRoot('/repo/sub/file.js', '/repo'), true);
  assert.equal(isPathInsideRoot('/repo2/file.js', '/repo'), false);
  assert.equal(isPathInsideRoot('/repo/../etc/passwd', '/repo'), false);

  assert.equal(buildAcpActionKey({ command: 'git status' }), 'command:git status');
  assert.equal(evaluateAcpPermissionRequest({ mode: 'readOnly', kind: 'exec', command: 'env' }).decision, 'deny');
  const limited = evaluateAcpPermissionRequest({ mode: 'limited', kind: 'exec', command: 'npm test', allowedRoot: '/repo' });
  assert.equal(limited.decision, 'prompt');
  assert.equal(limited.pauseIdleTimer, true);
  const aborted = evaluateAcpPermissionRequest({ mode: 'readOnly', kind: 'exec', command: 'env', denialRounds: MAX_ACP_DENIAL_ROUNDS });
  assert.equal(aborted.decision, 'abort');

  const spec = buildAgyAcpSpawnSpec({ appDataDir: '/isolated', disableTelemetry: true });
  assert.deepEqual(spec.args, ['acp', '--disable-telemetry', '--app-data-dir', '/isolated']);
});

test('T-588 win-safe-io, BOM-tolerant mcp_config merger & PID-reuse-safe process-tree kill', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 't588-win-safe-'));
  try {
    // 1. Project state key defeats /work/a/b vs /work/a_b aliasing
    assert.notEqual(computeProjectStateKey('/work/a/b'), computeProjectStateKey('/work/a_b'));

    // 1b. Run hardenNtfsDaclSync BEFORE any prior SID lookup so cachedCurrentUserSid is still null
    // while Git usr/bin is prepended and SystemRoot is unset (kills resolveSystem32Binary mutants).
    if (process.platform === 'win32') {
      const preCfg = path.join(tmpDir, 'pre-sid-pin.json');
      await fs.writeFile(preCfg, '{"pin":true}\n', 'utf8');
      const prevSysRoot = process.env.SystemRoot;
      const prevWinDir = process.env.WINDIR;
      const prevPath = process.env.PATH;
      try {
        delete process.env.SystemRoot;
        process.env.WINDIR = 'C:\\Windows';
        process.env.PATH = `C:\\Program Files\\Git\\usr\\bin;${prevPath || ''}`;
        const hRes = hardenNtfsDaclSync(preCfg, { isDir: false, strict: true, fresh: true });
        assert.equal(hRes.ok, true);
        const dacl = inspectNtfsDaclSync(preCfg);
        assert.equal(dacl.ok, true);
        assert.ok(dacl.entries.length >= 2, `expected >=2 ACL entries, got ${dacl.raw}`);
        assert.equal(dacl.entries.some((e) => e.raw.toLowerCase().startsWith(preCfg.toLowerCase())), false);

        // Regression guard: empty/blank paths MUST throw NTFS_ACL_EMPTY_PATH and never touch process.cwd()
        assert.throws(() => hardenNtfsDaclSync(''), /NTFS_ACL_EMPTY_PATH/);
        assert.throws(() => hardenNtfsDaclSync('   '), /NTFS_ACL_EMPTY_PATH/);
        assert.throws(() => inspectNtfsDaclSync(''), /NTFS_ACL_EMPTY_PATH/);

        // Directories MUST always receive (OI)(CI) even when caller omits isDir=true
        const autoDir = path.join(tmpDir, 'auto-dir-acl');
        await fs.mkdir(autoDir, { recursive: true });
        hardenNtfsDaclSync(autoDir, { isDir: false, strict: true, fresh: true });
        const dirDacl = inspectNtfsDaclSync(autoDir);
        assert.match(dirDacl.raw, /\(OI\)\(CI\)/i);
      } finally {
        if (prevSysRoot !== undefined) process.env.SystemRoot = prevSysRoot;
        if (prevWinDir !== undefined) process.env.WINDIR = prevWinDir;
        if (prevPath !== undefined) process.env.PATH = prevPath;
      }
    }

    // 2. Two-layer writer lock acquire/release (async) + live PID never reaped + RETIRED_MTIME_SEC
    const lockBase = path.join(tmpDir, 'state.json');
    assert.equal(RETIRED_MTIME_SEC, 315532800);
    const lock = await acquireTwoLayerWriterLockAsync(lockBase, { staleMs: 5000, timeoutMs: 2000 });
    await assert.rejects(
      () => acquireTwoLayerWriterLockAsync(lockBase, { staleMs: 1, timeoutMs: 120 }),
      /WRITER_LOCK_TIMEOUT/,
    );
    lock.release();

    // Dead PID stale lock MUST be reclaimed
    const deadDir = `${lockBase}.wlock`;
    await fs.mkdir(deadDir, { recursive: true });
    await fs.writeFile(
      path.join(deadDir, 'owner.json'),
      JSON.stringify({ pid: 99999999, startTime: '', token: 'dead', createdAtMs: Date.now() - 60_000 }),
      'utf8',
    );
    const reclaimed = await acquireTwoLayerWriterLockAsync(lockBase, { staleMs: 1000, timeoutMs: 2000 });
    reclaimed.release();

    // Corrupt pid=0 lock MUST be treated as dead and reclaimed immediately (kills isPidAlive <= 0 mutants)
    await fs.mkdir(deadDir, { recursive: true });
    await fs.writeFile(
      path.join(deadDir, 'owner.json'),
      JSON.stringify({ pid: 0, startTime: '', token: 'zero', createdAtMs: Date.now() }),
      'utf8',
    );
    const reclaimedZero = await acquireTwoLayerWriterLockAsync(lockBase, { staleMs: 60_000, timeoutMs: 500 });
    reclaimedZero.release();

    // Malformed owner.json older than recovery age MUST be reclaimed cleanly under ownership-checked .reap
    await fs.mkdir(deadDir, { recursive: true });
    const badOwner = path.join(deadDir, 'owner.json');
    await fs.writeFile(badOwner, '{truncated', 'utf8');
    const oldSec = Math.floor((Date.now() - 10_000) / 1000);
    await fs.utimes(badOwner, oldSec, oldSec);
    const reclaimedMalformed = await acquireTwoLayerWriterLockAsync(lockBase, { staleMs: 60_000, timeoutMs: 500 });
    reclaimedMalformed.release();

    // 3. Atomic write with displaced-writer race detection + backup + hardlink refusal on .df-bak
    const cfgFile = path.join(tmpDir, 'cfg.json');
    await fs.writeFile(cfgFile, '{"a":1}\n', 'utf8');
    const prevHash = crypto.createHash('sha256').update(Buffer.from('{"a":1}\n', 'utf8')).digest('hex');
    await assert.rejects(
      () => writeFileAtomicAclSafe(cfgFile, '{"a":2}\n', { expectedPrevHash: '0'.repeat(64) }),
      /DISPLACED_WRITER_RACE/,
    );
    const okWrite = await writeFileAtomicAclSafe(cfgFile, '{"a":2}\n', { expectedPrevHash: prevHash, createBackup: true });
    assert.equal(okWrite.ok, true);
    assert.ok(okWrite.backupPath.endsWith('.df-bak'));
    const hlTarget = path.join(tmpDir, 'hl-victim.json');
    await fs.link(okWrite.backupPath, hlTarget);
    await assert.rejects(
      () => writeFileAtomicAclSafe(cfgFile, '{"a":3}\n', { createBackup: true }),
      /HARDLINK_REFUSED/,
    );
    await fs.rm(hlTarget, { force: true });

    // 4. ReDoS-safe vm timeout matcher
    assert.equal(matchSubagentPatternSafe('^hello', 'hello world').matched, true);
    const redos = matchSubagentPatternSafe('(a+)+$', `${'a'.repeat(35)}!`, { timeoutMs: 50 });
    assert.equal(redos.ok, false);
    assert.equal(redos.reason, 'REGEX_TIMEOUT');

    // 5. BOM-tolerant mcp_config.json merger preserves disabled & custom fields
    const bomCfg = `\uFEFF${JSON.stringify({ mcpServers: { 'df-control-center': { command: 'old', args: [], disabled: true, customNote: 'keep-me' }, other: { command: 'x', args: [] } } })}`;
    const plan = planJsonMcpUpdate(bomCfg, { 'df-control-center': { command: 'node', args: ['srv.mjs'] } });
    assert.equal(plan.status, 'would_update');
    const parsed = JSON.parse(plan.nextContent);
    assert.equal(parsed.mcpServers['df-control-center'].disabled, true);
    assert.equal(parsed.mcpServers['df-control-center'].customNote, 'keep-me');
    assert.equal(parsed.mcpServers['df-control-center'].command, 'node');
    assert.ok(parsed.mcpServers.other);

    // 6. PID-reuse-safe bottom-up descendant selection (no /T)
    const snap = [
      { pid: 100, parentPid: 1, creationMs: 1000 },
      { pid: 200, parentPid: 100, creationMs: 1500 },
      { pid: 300, parentPid: 200, creationMs: 2000 },
      { pid: 400, parentPid: 100, creationMs: 500 }, // PID-reused orphan started BEFORE parent!
    ];
    assert.deepEqual(selectVerifiedDescendants(snap, 100, 1000), [300, 200, 100]);
    assert.deepEqual(selectVerifiedDescendants([{ pid: 100, parentPid: 1, creationMs: 5000 }], 100, 1000), []);

    const killed = [];
    const res = await killPidTreeVerified(100, {
      bornMs: 1000,
      snapshotFn: async () => snap,
      killSinglePidFn: async (p) => { killed.push(p); },
    });
    assert.equal(res.killed, true);
    assert.deepEqual(killed, [300, 200, 100]);
    assert.equal(buildOrphanWatchdogSpec({ parentPid: 1, targetPid: 100, bornMs: 1000 }).token, '100@1000');

    // 7. Live wiring check on spec-gate-security.mjs via registry.invokeTool (IMM-08 entry-point parity)
    const mod = createSpecGateSecurityModule();
    const registry = createModuleRegistry([mod]);
    const out = await registry.invokeTool('app_engineering_check', {
      _appToken: 't588-session-token',
      check: 'security_wave3_audit',
      payload: { event: 'ping', count: 1 },
      tier: 'A',
      gitRemoteUrl: 'https://tok:x@github.com/org/repo.git',
      frontmatter: '---\nname: ok\n---\n',
      coverageChecks: [{ id: 't1', status: 'passed' }],
      acpRequest: { mode: 'readOnly', kind: 'exec', command: 'env' },
      pattern: '^ok$',
      sampleText: 'ok',
    }, {
      sessionToken: 't588-session-token',
      roots: { v2Root: tmpDir, devFolderRoot: tmpDir },
      store: { appendOperatorAudit: async () => {} },
      supervisor: {},
    });
    assert.equal(out.ok, true);
    assert.equal(out.privacy.ok, true);
    assert.equal(out.telemetry.ok, true);
    assert.equal(out.sanitizedRemote, 'https://[REDACTED]@github.com/org/repo.git');
    assert.equal(out.acpDecision.decision, 'deny');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
