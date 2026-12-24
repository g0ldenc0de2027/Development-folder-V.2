import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeIdfBacklinks,
  detectKbContradictions,
  scanCatalogContradictions,
} from '../src/core/kb-contradiction-guard.mjs';

const CORPUS = [
  {
    id: 'adr-sqlite-wal',
    kind: 'decision',
    status: 'accepted',
    title: 'ADR: включить SQLite WAL режим для локального индекса',
    summary: 'Использовать SQLite WAL для конкурентного чтения и записи в ARBITER и To-Do.',
    tags: ['sqlite', 'wal', 'index'],
    entities: [{ id: 'stack:sqlite' }, { id: 'module:arbiter' }],
    body: 'Файл control-center/src/core/todo-store.mjs. max_wal_mb: 64\nЛимит ожидания 5000 мс.',
  },
  {
    id: 'adr-sqlite-wal-conflict',
    kind: 'decision',
    status: 'accepted',
    title: 'ADR: отключить SQLite WAL режим для локального индекса',
    summary: 'Запрещено использовать WAL режим для локального индекса.',
    tags: ['sqlite', 'wal'],
    entities: [{ id: 'stack:sqlite' }, { id: 'module:arbiter' }],
    body: 'Файл control-center/src/core/todo-store.mjs. max_wal_mb: 256\nЛимит ожидания 15000 мс.',
  },
  {
    id: 'lesson-clean-git-env',
    kind: 'lesson',
    status: 'accepted',
    title: 'Урок: очищать GIT_DIR через cleanGitEnv перед запуском git',
    summary: 'В pre-push хуке унаследованная GIT_DIR портила origin родительского репозитория.',
    tags: ['git', 'worktree', 'security'],
    entities: [{ id: 'module:worktree' }, { id: 'stack:git' }],
    body: 'Используйте control-center/src/core/worktree-guard.mjs для проверки linked worktree.',
  },
  {
    id: 'recipe-mcp-recoverable',
    kind: 'recipe',
    status: 'accepted',
    title: 'Рецепт: возвращать recoverable guidance без isError в MCP',
    summary: 'Восстановимые ошибки возвращаются как подсказка без флага isError: true.',
    tags: ['mcp', 'ux', 'spannercg'],
    entities: [{ id: 'module:mcp' }],
    body: 'Смотри control-center/src/server/mcp-server.mjs.',
  },
  {
    id: 'lesson-cyrillic-regex',
    kind: 'lesson',
    status: 'accepted',
    title: 'Урок: запретить ASCII границу слова для кириллических regex',
    summary: 'В JS \\b не работает с кириллицей — используйте Unicode lookbehind/lookahead.',
    tags: ['regex', 'cyrillic', 'linter'],
    entities: [{ id: 'module:spec-studio' }],
    body: 'Исправлено в control-center/src/core/spec-studio-engine.mjs.',
  },
  {
    id: 'ref-ds-tokens',
    kind: 'reference',
    status: 'accepted',
    title: 'Справочник: дизайн-токены --df-* и иконки df-stroke-24',
    summary: 'В UI запрещены inline style= и системные эмодзи в контролах.',
    tags: ['design', 'tokens', 'ui'],
    entities: [{ id: 'module:design-studio' }],
    body: 'Проверка через npm run ds:audit должна давать 10.0/10 PREMIUM.',
  },
  {
    id: 'lesson-worktree-mismatch',
    kind: 'lesson',
    status: 'accepted',
    title: 'Урок: предупреждать о рассинхроне индекса в linked worktree',
    summary: 'Не подмешивать молча индекс main при работе внутри .worktrees/T-NNN.',
    tags: ['git', 'worktree', 'kb'],
    entities: [{ id: 'module:worktree' }, { id: 'stack:git' }],
    derivedFrom: [{ recordId: 'lesson-clean-git-env' }],
    body: 'Смотри control-center/src/core/worktree-guard.mjs.',
  },
  {
    id: 'draft-ignore-me',
    kind: 'observation',
    status: 'draft',
    title: 'Черновик: отключить SQLite WAL режим',
    summary: 'Не должен участвовать в проверке противоречий принятых записей.',
    tags: ['sqlite', 'wal'],
    entities: [{ id: 'stack:sqlite' }],
    body: 'max_wal_mb: 1',
  },
];

function scoreRecall(records, query, topK = 3) {
  const qTokens = String(query || '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu)?.filter((w) => w.length >= 2) || [];
  return records
    .filter((r) => r.status === 'accepted')
    .map((r) => {
      const hay = `${r.title} ${r.summary} ${(r.tags || []).join(' ')} ${r.body || ''}`.toLowerCase();
      const score = qTokens.reduce((s, tok) => s + (hay.includes(tok) ? 1 : 0), 0);
      return { id: r.id, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, topK)
    .map((x) => x.id);
}

const EVAL_QUERIES = [
  { id: 'Q1', query: 'SQLite WAL индекс', expected: ['adr-sqlite-wal'] },
  { id: 'Q2', query: 'GIT_DIR cleanGitEnv pre-push', expected: ['lesson-clean-git-env'] },
  { id: 'Q3', query: 'MCP recoverable guidance isError', expected: ['recipe-mcp-recoverable'] },
  { id: 'Q4', query: 'кириллица regex граница слова', expected: ['lesson-cyrillic-regex'] },
  { id: 'Q5', query: 'дизайн токены ds:audit inline style', expected: ['ref-ds-tokens'] },
  { id: 'Q6', query: 'linked worktree рассинхрон main', expected: ['lesson-worktree-mismatch'] },
];

test('KB Eval 01–06: Recall@3 >= 0.85 across RU/EN corpus queries', () => {
  let hits = 0;
  for (const eq of EVAL_QUERIES) {
    const top3 = scoreRecall(CORPUS, eq.query, 3);
    if (eq.expected.every((id) => top3.includes(id))) hits += 1;
  }
  const recallAt3 = hits / EVAL_QUERIES.length;
  assert.ok(recallAt3 >= 0.85, `Expected Recall@3 >= 0.85, got ${recallAt3}`);
});

test('KB Eval 07: Contradiction guard detects polarity/KV conflict between accepted records', () => {
  const findings = detectKbContradictions(CORPUS, CORPUS[0]);
  assert.ok(findings.some((f) => f.id === 'adr-sqlite-wal-conflict'));
  assert.equal(findings.some((f) => f.id === 'draft-ignore-me'), false);
});

test('KB Eval 08: Catalog scan indexes accepted conflicts without false positives on unrelated lessons', () => {
  const scan = scanCatalogContradictions(CORPUS);
  assert.ok(scan.total >= 1);
  assert.ok(scan.pairs.some((p) => [p.aId, p.bId].includes('adr-sqlite-wal') && [p.aId, p.bId].includes('adr-sqlite-wal-conflict')));
  assert.equal(scan.pairs.some((p) => [p.aId, p.bId].includes('ref-ds-tokens')), false);
});

test('KB Eval 09: IDF backlinks prioritize derivedFrom & shared repo files', () => {
  const links = computeIdfBacklinks(CORPUS, CORPUS.find((r) => r.id === 'lesson-clean-git-env'));
  assert.ok(links.length >= 1);
  assert.equal(links[0].id, 'lesson-worktree-mismatch');
  assert.equal(links[0].derivedFrom, true);
  assert.ok(links[0].idfScore >= 12);
});

test('KB Eval 10: Draft records and empty/punctuation queries stay safely bounded', () => {
  assert.deepEqual(scoreRecall(CORPUS, '!!! ???', 3), []);
  assert.equal(scoreRecall(CORPUS, 'черновик WAL', 3).includes('draft-ignore-me'), false);
});
