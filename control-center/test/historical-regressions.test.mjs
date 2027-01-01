import assert from 'node:assert/strict';
import test from 'node:test';
import { readTaskCardStatus } from '../src/core/task-card-status.mjs';
import {
  canonicalJsonHash,
  createSafeClock,
  escapeCsvCell,
  formatCsvWithBom,
  isBlockedSsrfHostOrIp,
  isSubpathSafe,
  validateCmdArgv,
  validateEnvAllowlist,
  validateSafePathInput,
} from '../src/core/kernel-primitives.mjs';

/**
 * Zero-Audit-Debt v2.1 (PR-B): Executable Historical Regression Suite.
 * Each test records its historical defectId/classId and verifies BOTH
 * negative control (vulnerable input rejected) and safe behavior (valid input passes).
 */

test('HR-01 [CLS-BOUNDARY-SCHEMA] canonicalJsonHash prevents __proto__ pollution and lone-surrogate collisions', () => {
  const h1 = canonicalJsonHash({ b: 2, a: -0 });
  const h2 = canonicalJsonHash({ a: 0, b: 2 });
  assert.equal(h1, h2, 'Key order and -0 must normalize identically');
  const protoObj = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => canonicalJsonHash(protoObj), /CANONICAL_JSON_FORBIDDEN_KEY/);
  assert.throws(() => canonicalJsonHash({ bad: '\uD800' }), /CANONICAL_JSON_LONE_SURROGATE/);
  assert.throws(() => canonicalJsonHash({ n: Number.NaN }), /CANONICAL_JSON_NON_FINITE_NUMBER/);
});

test('HR-02 [CLS-BOUNDARY-SCHEMA] escapeCsvCell blocks Excel formula/DDE injection with Windows BOM support', () => {
  assert.equal(escapeCsvCell('=cmd|"/C calc"!A0'), `"'=cmd|""/C calc""!A0"`);
  const dangerous = ['=SUM(A1:A2)', '+1+1', '-1+1', '@SUM(1)', '\t=1', '\r=1'];
  for (const d of dangerous) {
    const escaped = escapeCsvCell(d, { delimiter: ';' });
    assert.ok(escaped.startsWith("'") || escaped.startsWith("\"'"), `Formula must be prefixed: ${escaped}`);
  }
  const csv = formatCsvWithBom([['Имя', 'Сумма'], ['=1+1', '100']], { delimiter: ';', bom: true });
  assert.ok(csv.startsWith('\uFEFF'), 'UTF-8 BOM required for Cyrillic in Windows Excel');
  assert.ok(csv.includes("'=1+1;100"));
});

test('HR-03 [CLS-STATE-RACE-LOCK] createSafeClock detects QPC monotonic stall during wall-clock jump', () => {
  let wall = 1000;
  let mono = 100;
  const clock = createSafeClock({ nowWallMs: () => wall, nowMonoMs: () => mono, maxStallDriftMs: 5000 });
  assert.equal(clock.elapsedSince(100), 0);
  // Simulate sleep/VM where wall advances 60s while monotonic freezes
  wall = 61_000;
  assert.throws(() => clock.nowMonoMs(), /CLOCK_MONOTONIC_STALL/);
  // Normal hybrid case: monotonic advances
  wall = 62_000;
  mono = 200;
  assert.equal(clock.isDeadlineExpired(60_000), true);
  assert.equal(clock.isDeadlineExpired(70_000), false);

  // Frequent polling with frozen monotonic clock MUST still trip stall detection
  let w2 = 1000;
  let m2 = 500;
  const c2 = createSafeClock({ nowWallMs: () => w2, nowMonoMs: () => m2, maxStallDriftMs: 5000 });
  c2.nowMonoMs();
  for (const nextWall of [2000, 3000, 4000, 5000]) {
    w2 = nextWall;
    c2.nowMonoMs();
  }
  w2 = 7000;
  assert.throws(() => c2.nowMonoMs(), /CLOCK_MONOTONIC_STALL/, 'Frequent polling must not reset stall baseline');
});

test('HR-04 [CLS-PATH-TRAVERSAL] R01/DESK-01/MCP-03 reject traversal segments in non-existent suffix', () => {
  assert.equal(validateSafePathInput('C:\\data\\newdir\\..\\..\\secret.txt').code, 'PATH_TRAVERSAL_SEGMENT');
  assert.equal(validateSafePathInput('dispatches/./bad').code, 'PATH_TRAVERSAL_SEGMENT');
  assert.equal(validateSafePathInput('dispatches/ok-id/file.json').ok, true);
  assert.equal(isSubpathSafe('C:\\Root\\Data', 'C:\\root\\data\\child\\a.json'), true);
  assert.equal(isSubpathSafe('C:\\Root\\Data', 'C:\\Root\\DataEvil\\a.json'), false);
});

test('HR-05 [CLS-PATH-TRAVERSAL] Windows reserved names with extensions and trailing dot/space rejected', () => {
  for (const bad of ['NUL.txt', 'CON.', 'AUX', 'PRN.log', 'CONIN$', 'CONOUT$', 'CLOCK$', 'COM1.json', 'COM¹', 'LPT³.txt', 'dir/file ']) {
    const res = validateSafePathInput(bad);
    assert.equal(res.ok, false, `Expected reject for ${bad}, got ok`);
  }
});

test('HR-06 [CLS-PATH-TRAVERSAL] Windows device/UNC/drive-relative/ADS/extended prefixes rejected', () => {
  for (const bad of ['C:foo', '\\\\server\\share\\x', '\\\\.\\pipe\\x', '\\Device\\Harddisk0', '\\??\\C:\\x', '\\\\?\\C:\\x', 'file.txt::$DATA', 'file.txt:Zone.Identifier', 'dir:stream/a']) {
    const res = validateSafePathInput(bad);
    assert.equal(res.ok, false, `Expected reject for ${bad}, got ok`);
  }
});

test('HR-07 [CLS-PATH-TRAVERSAL] Unicode NFC/NFD normalization & case-folding in subpath check', () => {
  const nfc = 'C:\\root\\Йогурт.txt'.normalize('NFC');
  const nfd = 'C:\\root\\Йогурт.txt'.normalize('NFD');
  assert.equal(isSubpathSafe('C:\\ROOT', nfc), true);
  assert.equal(isSubpathSafe('C:\\ROOT', nfd), true);
});

test('HR-08 [CLS-EXEC-INJECTION] Case-insensitive env allowlist blocks NODE_OPTIONS/NODE_USE_ENV_PROXY/TLS overrides', () => {
  const { env, dropped } = validateEnvAllowlist(
    {
      Path: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      node_options: '--require evil.js',
      NODE_USE_ENV_PROXY: '1',
      Node_Tls_Reject_Unauthorized: '0',
      ELECTRON_RUN_AS_NODE: '1',
      SECRET_API_KEY: 'sk-123',
    },
    ['PATH', 'SYSTEMROOT'],
  );
  assert.deepEqual(Object.keys(env).sort(), ['Path', 'SystemRoot']);
  assert.ok(dropped.includes('node_options'));
  assert.ok(dropped.includes('NODE_USE_ENV_PROXY'));
  assert.ok(dropped.includes('Node_Tls_Reject_Unauthorized'));
  assert.ok(dropped.includes('ELECTRON_RUN_AS_NODE'));
  assert.ok(dropped.includes('SECRET_API_KEY'));
});

test('HR-09 [CLS-EXEC-INJECTION] validateCmdArgv blocks cmd.exe metacharacters on .cmd/.bat shims', () => {
  assert.throws(() => validateCmdArgv(['npm', 'install', 'pkg&calc'], { isCmdShim: true }), /SAFE_EXEC_CMD_METACHAR_REJECTED/);
  assert.throws(() => validateCmdArgv(['npx', '%PATH%'], { isCmdShim: true }), /SAFE_EXEC_CMD_METACHAR_REJECTED/);
  assert.deepEqual(validateCmdArgv(['node', 'script.mjs', 'a&b'], { isCmdShim: false }), ['node', 'script.mjs', 'a&b']);
});

test('HR-10 [CLS-NETWORK-HTTP] SSRF filter blocks IPv4/IPv6/metadata/octal/hex/decimal/nip.io', () => {
  const blocked = [
    'localhost',
    'api.localhost',
    '127.0.0.1',
    '0.0.0.0',
    '169.254.169.254',
    '10.0.0.5',
    '192.168.1.1',
    '172.16.0.1',
    '::1',
    '[::1]',
    '::ffff:127.0.0.1',
    'fd00:ec2::254',
    'fe80::1',
    '0x7f000001',
    '2130706433',
    '0177.0.0.1',
    '127.1',
    '127.0.1',
    '10.1',
    '169.254.43518',
    '127.0.0.1.nip.io',
    '10.0.0.1.sslip.io',
  ];
  for (const h of blocked) {
    assert.equal(isBlockedSsrfHostOrIp(h), true, `Expected SSRF block for ${h}`);
  }
  assert.equal(isBlockedSsrfHostOrIp('api.github.com'), false);
  assert.equal(isBlockedSsrfHostOrIp('8.8.8.8'), false);
});

test('HR-11 [CLS-BOUNDARY-SCHEMA] canonicalJsonHash rejects cycles and non-serializable types', () => {
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.throws(() => canonicalJsonHash(cyclic), /CANONICAL_JSON_CYCLE/);
  assert.throws(() => canonicalJsonHash({ fn: () => {} }), /CANONICAL_JSON_UNSUPPORTED_TYPE/);
});

test('HR-12 [CLS-FAKE-GREEN-ORACLE] Negative control rejects silent null/undefined/empty path bypass', () => {
  assert.equal(validateSafePathInput('').ok, false);
  assert.equal(validateSafePathInput('a\0b').ok, false);
  assert.equal(isBlockedSsrfHostOrIp(''), true);
});

test('HR-13 [CLS-BOUNDARY-SCHEMA] readTaskCardStatus parses plain, bold, colon-outside-bold, and backticked statuses while ignoring fenced code', () => {
  assert.equal(readTaskCardStatus('# T-1\n\nСтатус: done\n'), 'done');
  assert.equal(readTaskCardStatus('# T-2\n\n**Статус:** done\n'), 'done');
  assert.equal(readTaskCardStatus('# T-3\n\n- **Статус**: done\n'), 'done');
  assert.equal(readTaskCardStatus('# T-4\n\n**Статус**: `in_progress`\n'), 'in_progress');
  assert.equal(
    readTaskCardStatus('# T-5\n\n```md\n- **Статус**: fake\n```\n\n- **Статус**: done\n'),
    'done',
  );
  assert.equal(readTaskCardStatus('# T-6\n\n```md\nСтатус: fake\n```\n'), '');
});
