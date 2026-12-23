import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const { node } = JSON.parse(read('../config/runtime-support.json'));
const target = read('../.node-version').trim();
const version = value => {
  assert.match(value, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
  return value.split('.').map(Number);
};
const floor = version(node.minimumVersion);
const selected = version(target);
assert.equal(selected[0], node.recommendedMajor);
const delta = selected.map((n, i) => n - floor[i]).find(n => n !== 0) ?? 0;
assert.ok(delta >= 0, 'CI target below policy minimum');
const [mode, ...extra] = process.argv.slice(2);
assert.ok(['target', 'minimum'].includes(mode) && !extra.length, 'Expected target or minimum');
assert.equal(process.versions.node, mode === 'target' ? target : node.minimumVersion, 'CI Node version drift');

const db = new DatabaseSync(':memory:');
try {
  db.exec('CREATE TABLE probe(value TEXT NOT NULL); BEGIN');
  db.prepare('INSERT INTO probe VALUES (?)').run('проверка');
  assert.equal(db.prepare('SELECT value FROM probe').get()?.value, 'проверка');
  db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM probe').get().n, 0);
  console.log('CI_NODE_SQLITE=PASS', mode, process.version, db.prepare('SELECT sqlite_version() AS v').get().v);
} finally {
  db.close();
}
