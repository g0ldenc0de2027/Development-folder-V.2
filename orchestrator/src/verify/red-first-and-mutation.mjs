import { ArbiterError } from '../ledger/db.mjs';

// Tokenize the relevant subset so strings cannot be mistaken for comments or calls.
// Preserve an opaque string token for test descriptions and mask comment contents.
const SOURCE_TOKEN = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|#[^\r\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/g;

export function scanWeakTestsAst(sourceCode = '', { throwOnViolation = false } = {}) {
  const findings = [];
  const code = sourceCode.replace(SOURCE_TOKEN, (token) => {
    if (token.startsWith('//') || token.startsWith('/*') || token.startsWith('#')) {
      if (/^(?:\/\/|\/\*|#)\s*(?:assert\b|expect\b)/.test(token)) {
        findings.push({ rule: 'COMMENTED_ASSERTION', detail: 'Assertion appears inside a comment.' });
      }
      return token.replace(/[^\r\n]/g, ' ');
    }
    return '""';
  });

  const checks = [
    ['LITERAL_TAUTOLOGY', /\b(?:assert\s*(?:\.\s*(?:ok|equal|strictEqual)\s*)?\(\s*(?:true|(\d+)\s*,\s*\1)\s*\)|assert[^\S\r\n]+True\b|expect\s*\(\s*(?:true|1)\s*\)\s*\.\s*toBe\s*\(\s*(?:true|1)\s*\))/],
    ['SKIPPED_TEST', /\.\s*skip\s*\(|\b(?:it|test|describe)\s*\.\s*skip\b|\bxit\s*\(|@pytest\s*\.\s*mark\s*\.\s*skip\b/],
    ['EMPTY_TEST_BODY', /\b(?:test|it)\s*\(\s*""\s*,\s*(?:async\s+)?(?:function\s*\([^()]*\)\s*|\([^()]*\)\s*=>)\s*\{\s*\}/]
  ];
  const commentFreeSource = sourceCode.replace(SOURCE_TOKEN, (token) => (
    token.startsWith('//') || token.startsWith('/*') || token.startsWith('#')
      ? token.replace(/[^\r\n]/g, ' ')
      : token
  ));
  if (/(?:\b(?:it|test|describe)\s*\[\s*['"`]skip['"`]\s*\])/.test(commentFreeSource)) {
    findings.push({ rule: 'SKIPPED_TEST', detail: 'computed bracket skip' });
  }
  for (const [rule, pattern] of checks) {
    const match = code.match(pattern);
    if (match) findings.push({ rule, detail: match[0] });
  }

  if (throwOnViolation && findings.length > 0) {
    throw new ArbiterError('ERR_WEAK_TEST_DETECTED', 422, 'Proposed test contains weak checks.', { findings });
  }
  return { clean: findings.length === 0, findings };
}

export function verifyRedFirstCheck({ testId, baseRunPassed, headRunPassed, baseFailedAssertion = true }) {
  if (baseRunPassed === true) {
    throw new ArbiterError('ERR_RED_FIRST_VIOLATION', 422, 'Test already passes on base_sha; Red-First failed.');
  }
  if (headRunPassed !== true) {
    throw new ArbiterError('ERR_HEAD_TEST_FAILED', 422, 'Test must pass on head_sha.');
  }
  if (baseRunPassed !== false || baseFailedAssertion !== true) {
    throw new ArbiterError('ERR_RED_FIRST_VIOLATION', 422, 'Test must demonstrably fail an assertion on base_sha.');
  }
  return { ok: true, testId };
}

export function runDiffScopedMutationCheck({ mutants = [], minKilled = 1, throwOnFail = false } = {}) {
  const touched = mutants.filter((mutant) => mutant.inDiff !== false);
  const total = touched.length;
  const killed = touched.filter((mutant) => mutant.killed === true).length;
  const survived = total - killed;
  const score = total === 0 ? 0 : killed / total;
  const passed = killed >= minKilled;
  if (throwOnFail && !passed) {
    throw new ArbiterError('ERR_MUTATION_SURVIVED', 422, 'Too few diff-scoped mutants were killed.', { killed, minKilled });
  }
  return { total, killed, survived, score, passed };
}
