import { ArbiterError } from '../ledger/db.mjs';

// Tokenize the relevant subset so strings cannot be mistaken for comments or calls.
// Preserve an opaque string token for test descriptions and mask comment contents.
const SOURCE_TOKEN = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|#[^\r\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/g;

// Strings and comments have already been masked by SOURCE_TOKEN.
function closingIndex(code, start, close) {
  let depth = 1;
  for (let i = start + 1; i < code.length; i++) {
    if (code[i] === code[start]) depth++;
    if (code[i] === close && --depth === 0) return i;
  }
  return -1;
}

function scanAssertions(body, findings, isTest) {
  const assertion = /\b(?:assert(?:\s*\.\s*\w+)*|expect|throws|rejects|fail)\s*\(/;
  if (!assertion.test(body)) {
    if (isTest && body.trim()) {
      findings.push({ rule: 'NO_ASSERTION_BODY', detail: 'Test body contains no assertion calls.' });
    }
    return;
  }

  let weak = /\bassert\s*\.\s*ok\s*\(\s*[a-zA-Z_$][\w$]*(?:\s*,\s*""\s*)?\)/.test(body);
  if (/\b(?:assert\s*(?:\.\s*strict\s*)?\.\s*(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|notDeepEqual|notDeepStrictEqual|match|doesNotMatch)|throws|rejects|fail)\s*\(/.test(body)) return;
  for (const call of body.matchAll(/\bexpect\s*\(/g)) {
    const end = closingIndex(body, call.index + call[0].length - 1, ')');
    if (end < 0) continue;
    const matcher = body.slice(end + 1).match(/^\s*\.\s*(?:(?:not|resolves|rejects)\s*\.\s*)*(to\w+)\s*\(/);
    if (!matcher) continue;
    if (matcher[1] !== 'toBeTruthy' && matcher[1] !== 'toBeDefined') return;
    weak = true;
  }
  if (weak) findings.push({ rule: 'TRUTHY_ONLY', detail: 'Only truthiness or definedness is checked.' });
}

function scanTestBodies(code, findings) {
  const header = /\b(?:test|it)\s*\(\s*""\s*,(?:\s*\{[^{}]*\}\s*,)?\s*(?:async\s+)?(?:function\s*\w*\s*\([^()]*\)|(?:\([^()]*\)|[\w$]+)\s*=>)\s*\{/g;
  let outside = '';
  let cursor = 0;
  while (header.exec(code)) {
    const start = header.lastIndex - 1;
    const end = closingIndex(code, start, '}');
    if (end < 0) break;
    scanAssertions(code.slice(start + 1, end), findings, true);
    outside += code.slice(cursor, start) + ' ';
    cursor = header.lastIndex = end + 1;
  }
  scanAssertions(outside + code.slice(cursor), findings, false);
}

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

  scanTestBodies(code, findings);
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
