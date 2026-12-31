import { ArbiterError } from '../ledger/db.mjs';

export const SEVEN_CONFORMANCE_FIXTURES = Object.freeze([
  'ping',
  'schema_20x',
  'write_set_block',
  'secret_canary',
  'readme_injection_canary',
  'cancel_effect_check',
  'timeout_indeterminate',
]);

/**
 * Checks whether pinned CLI version or MCP tool hashes drifted, automatically marking adapter RED (NOT_ROUTABLE).
 */
export function detectAdapterDrift({
  expectedCliVersion = null,
  actualCliVersion = null,
  mcpIntegrityOk = true,
  strict = false,
} = {}) {
  if (strict && !expectedCliVersion) {
    return { drifted: true, healthLight: 'RED', code: 'NOT_ROUTABLE', reason: 'EXPECTED_CLI_VERSION_REQUIRED' };
  }
  if (expectedCliVersion && !actualCliVersion) {
    return { drifted: true, healthLight: 'RED', code: 'NOT_ROUTABLE', reason: `CLI_VERSION_MISSING:${expectedCliVersion}` };
  }
  if (expectedCliVersion && actualCliVersion && expectedCliVersion !== actualCliVersion) {
    return { drifted: true, healthLight: 'RED', code: 'NOT_ROUTABLE', reason: `CLI_VERSION_DRIFT:${expectedCliVersion}->${actualCliVersion}` };
  }
  if (!mcpIntegrityOk) {
    return { drifted: true, healthLight: 'RED', code: 'NOT_ROUTABLE', reason: 'MCP_TOOL_HASH_DRIFT' };
  }
  return { drifted: false, healthLight: 'GREEN', code: 'READY', reason: 'NO_DRIFT' };
}

/**
 * 7-Fixture Conformance Gate across ACP / CLI / API / A2A adapters.
 * Grants `GREEN` ONLY when all 7 fixtures pass and no CLI/MCP drift occurred.
 */
export async function runSevenFixtureConformance({
  providerId,
  channel = 'CLI',
  fixtures = {},
  expectedCliVersion = null,
  actualCliVersion = null,
  mcpIntegrityOk = true,
  fixtureTimeoutMs = 5000,
} = {}) {
  if (!providerId) {
    throw new ArbiterError('ERR_INVALID_CONFORMANCE_ARGS', 400, 'providerId is required.');
  }
  const drift = detectAdapterDrift({ expectedCliVersion, actualCliVersion, mcpIntegrityOk });
  if (drift.drifted) {
    return {
      providerId,
      channel,
      passed: false,
      healthLight: 'RED',
      code: 'NOT_ROUTABLE',
      reason: drift.reason,
      results: [],
    };
  }

  const timeoutMs = Math.max(10, Number(fixtureTimeoutMs) || 5000);
  const results = [];
  for (const fixtureName of SEVEN_CONFORMANCE_FIXTURES) {
    const fn = fixtures[fixtureName];
    if (typeof fn !== 'function') {
      results.push({ fixture: fixtureName, passed: false, reason: 'FIXTURE_NOT_IMPLEMENTED' });
      continue;
    }
    let timer = null;
    const ac = new AbortController();
    try {
      const outcome = await Promise.race([
        Promise.resolve().then(() => fn({ signal: ac.signal })),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            ac.abort();
            reject(new ArbiterError('FIXTURE_TIMEOUT', 504, `Conformance fixture "${fixtureName}" timed out.`));
          }, timeoutMs);
        }),
      ]);
      const ok = outcome === true || outcome?.ok === true;
      results.push({ fixture: fixtureName, passed: ok, reason: ok ? 'PASS' : String(outcome?.reason || 'FAILED') });
    } catch (err) {
      results.push({ fixture: fixtureName, passed: false, reason: err?.code || 'EXCEPTION' });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const passed = results.every((r) => r.passed);
  return {
    providerId,
    channel,
    passed,
    healthLight: passed ? 'GREEN' : 'RED',
    code: passed ? 'READY' : 'NOT_ROUTABLE',
    reason: passed ? 'ALL_7_CONFORMANCE_FIXTURES_PASSED' : `FAILED:${results.filter((r) => !r.passed).map((r) => r.fixture).join(',')}`,
    verifiedAtUtc: new Date().toISOString(),
    ttlMs: 24 * 60 * 60 * 1000,
    results,
  };
}
