import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function readCatalogFrom(root) {
  if (!path.isAbsolute(root)) throw new Error('INVALID_CATALOG_ROOT');
  return file => readFile(path.join(root, file), 'utf8');
}

const read = readCatalogFrom(fileURLToPath(new URL('../../', import.meta.url)));

// Only the checked-in DF snapshot is part of the UI. Never crawl host skill directories.
export async function buildSkillsRules(load = read) {
  const lock = JSON.parse(await load('rules/policy-lock.json'));
  const catalog = JSON.parse(await load('skills-and-rules/skills.json'));
  const rules = [];
  const paths = new Set();
  if (lock.packageId !== 'development-folder-rules' || lock.schemaVersion !== 2 || lock.files.length !== 8) {
    throw new Error('INVALID_RULES_PACKAGE');
  }
  for (const { path, sha256 } of lock.files) {
    if (paths.has(path) || !/^rules\/(?:RULES|modules\/0[1-7]-[a-z0-9-]+)\.md$/.test(path)) throw new Error('INVALID_RULE_PATH');
    paths.add(path);
    const text = await load(path);
    if (createHash('sha256').update(text).digest('hex') !== sha256) throw new Error('RULE_DRIFT ' + path);
    if (path === 'rules/RULES.md') continue;
    for (const part of text.split(/^## Правило /m).slice(1)) {
      const [, number, title, body] = /^(\d+)\. ([^\n]+)\n([\s\S]*)$/.exec(part) || [];
      const id = Number(number);
      const draft = /^> Статус: \[ЧЕРНОВИК/m.test(body);
      if (!id || draft !== [9, 10, 11].includes(id)) throw new Error('CHECK_RULE_STATUS');
      rules.push({ id, title: title.trim(), body: body.trim(), draft, path });
    }
  }
  rules.sort((a, b) => a.id - b.id);
  if (!paths.has('rules/RULES.md') || rules.length !== 20 || rules.some((r, i) => r.id !== i + 1)) throw new Error('INCOMPLETE_RULES');
  const ids = new Set();
  if (catalog.version !== 1 || !Array.isArray(catalog.skills) || !catalog.skills.length) throw new Error('INVALID_SKILL_CATALOG');
  for (const s of catalog.skills) {
    if (!['id', 'title', 'when', 'steps', 'result'].every(k => typeof s[k] === 'string' && s[k].trim())
      || !/^[a-z][a-z0-9-]{1,63}$/.test(s.id) || ids.has(s.id)
      || !Array.isArray(s.rules) || !s.rules.length || s.rules.some(n => !Number.isInteger(n) || !rules[n - 1] || rules[n - 1].draft)) {
      throw new Error('INVALID_SKILL_ENTRY');
    }
    ids.add(s.id);
  }
  return { version: lock.version, skills: catalog.skills, rules };
}
