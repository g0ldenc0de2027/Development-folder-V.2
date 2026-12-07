import { createHash } from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';

const RISK_TRIGGERS = ['pii', 'money', 'payments', 'auth', 'delete', 'standard', 'full', 'schema_migration'];
const MIN_STRUCTURED_TOKENS = 80;

function comparePaths(a, b) {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function stripBlockCommentsPreserveLines(source) {
  return String(source ?? '').replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\r\n]/g, ' '));
}

export function extractRepoMap(files = []) {
  const exportDeclaration = /^[\t ]*export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+|abstract\s+)?(function|class|const|type|interface)(?:\s*\*\s*|\s+)([$\p{ID_Start}][$\p{ID_Continue}]*)/u;
  const exportNamedRe = /^[\t ]*export\s*(?:\*|\{([^}]+)\})\s*(?:from\s+['"][^'"]+['"])?/;
  const entries = files.slice().sort(comparePaths).map(({ path, content }) => {
    const symbols = [];
    const cleaned = stripBlockCommentsPreserveLines(content);
    for (const [index, line] of cleaned.split(/\r\n|\n|\r/).entries()) {
      const trimmed = line.trim();
      if (trimmed.startsWith('//')) continue;
      const match = exportDeclaration.exec(line);
      if (match) {
        symbols.push({ name: match[2], kind: match[1], line: index + 1 });
        continue;
      }
      const named = exportNamedRe.exec(line);
      if (named) {
        if (named[1]) {
          for (const part of named[1].split(',')) {
            const name = part.trim().split(/\s+as\s+/i).pop()?.trim();
            if (name) symbols.push({ name, kind: 'reexport', line: index + 1 });
          }
        } else {
          symbols.push({ name: '*', kind: 'reexport', line: index + 1 });
        }
      }
    }
    return { path, symbols };
  });
  const symbolsCount = entries.reduce((count, { symbols }) => count + symbols.length, 0);
  return { filesCount: entries.length, symbolsCount, entries };
}

export function evaluateAmbiguityBreaker({ structuredTokens = 0, text = '', riskTriggers = [] } = {}) {
  const effectiveTokens = structuredTokens > 0 ? structuredTokens : (text.match(/\S+/g)?.length ?? 0);
  const explicitTriggers = new Set(riskTriggers.map(trigger => String(trigger).trim().toLowerCase()));
  const triggers = RISK_TRIGGERS.filter(trigger =>
    explicitTriggers.has(trigger) || new RegExp(`\\b${trigger}\\b`, 'i').test(text)
  );
  const ambiguityScore = Math.max(0, MIN_STRUCTURED_TOKENS - effectiveTokens);
  const requiresAssumptionsCard = ambiguityScore > 0 || triggers.length > 0;
  return {
    ambiguityScore,
    structuredTokens: effectiveTokens,
    riskLevel: triggers.length > 0 ? 'Standard/Full' : 'Light',
    triggeredRules: triggers,
    requiresAssumptionsCard,
    allowSilentFreeze: !requiresAssumptionsCard
  };
}

export function buildContractsLock(contracts = []) {
  const entries = contracts.slice().sort(comparePaths).map(({ path, content }) => ({
    path,
    sha256: sha256(content),
    bytes: typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : content.byteLength
  }));
  return { createdAtUtc: new Date().toISOString(), contracts: entries, lockHash: sha256(JSON.stringify(entries)) };
}

export function verifyContractsLock(lock, currentContracts = []) {
  const current = buildContractsLock(currentContracts);
  const currentByPath = new Map(current.contracts.map(contract => [contract.path, contract]));
  for (const { path, sha256: expectedHash } of lock.contracts) {
    const actual = currentByPath.get(path);
    if (!actual) throw new ArbiterError('ERR_CONTRACT_DRIFT', 409, `Missing contract: ${path}`);
    if (actual.sha256 !== expectedHash) {
      throw new ArbiterError('ERR_CONTRACT_DRIFT', 409, `Contract hash mismatch: ${path}`);
    }
    currentByPath.delete(path);
  }
  if (currentByPath.size > 0) {
    throw new ArbiterError('ERR_CONTRACT_DRIFT', 409, `Unexpected contract: ${currentByPath.keys().next().value}`);
  }
  if (current.lockHash !== lock.lockHash) {
    throw new ArbiterError('ERR_CONTRACT_DRIFT', 409, 'Contract lock hash mismatch.');
  }
  return { ok: true, lockHash: current.lockHash };
}
