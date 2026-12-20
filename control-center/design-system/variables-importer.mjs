#!/usr/bin/env node
/**
 * DF Design Engine v3.0 (Wave 4, T-449) — Bidirectional DTCG Variables Importer.
 * Zero dependencies, Node >= 22 ESM.
 *
 * Imports W3C DTCG 2025.10 / Penpot / Figma Variables JSON into df.tokens.json
 * with a FAIL-CLOSED T0 WCAG 2.2 AA + APCA Lc gate: if any contrast pair fails,
 * zero bytes are written to disk and exit code is 1.
 *
 * CLI:
 *   node variables-importer.mjs --in <vars.json> [--base <df.tokens.json>] [--out <merged.json>] [--dry-run] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTokensFromDoc } from './generate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BASE_TOKENS = path.join(HERE, 'tokens', 'df.tokens.json');
const HEX_RE = /^#[0-9a-f]{6}$/i;

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function setNested(root, dottedKey, value) {
  const parts = String(dottedKey || '').split('.').filter(Boolean);
  if (parts.length === 0) return;
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
}

function extractColorHex(raw) {
  if (typeof raw === 'string' && HEX_RE.test(raw.trim())) return raw.trim().toUpperCase();
  if (raw && typeof raw === 'object' && typeof raw.hex === 'string' && HEX_RE.test(raw.hex.trim())) {
    return raw.hex.trim().toUpperCase();
  }
  return null;
}

function flattenImportedSemantic(node, prefix = '', out = []) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return out;
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('$')) continue;
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, '$value')) {
      out.push([key, v]);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenImportedSemantic(v, key, out);
    }
  }
  return out;
}

export function importVariablesToTokenDoc(variablesJson, baseDoc) {
  if (!variablesJson || typeof variablesJson !== 'object') {
    throw new Error('VARIABLES_IMPORT_INVALID_JSON');
  }
  const merged = deepClone(baseDoc);
  const ext = merged.$extensions?.['com.df.design'];
  if (!ext || typeof ext !== 'object') {
    throw new Error('BASE_TOKENS_MISSING_DF_EXTENSIONS');
  }
  ext.themes = ext.themes || { light: {}, dark: {}, 'high-contrast': {} };

  const semSource = variablesJson.semantic && typeof variablesJson.semantic === 'object'
    ? variablesJson.semantic
    : variablesJson;
  const entries = flattenImportedSemantic(semSource);

  const importedKeys = [];
  const skippedKeys = [];

  for (const [key, tokenNode] of entries) {
    const type = String(tokenNode.$type || 'color').toLowerCase();
    const modes = tokenNode.$extensions?.['com.df.modes'];
    if (type === 'color') {
      let applied = false;
      if (modes && typeof modes === 'object') {
        for (const [modeName, modeVal] of Object.entries(modes)) {
          const hex = extractColorHex(modeVal);
          if (hex && ext.themes[modeName]) {
            ext.themes[modeName][key] = hex;
            applied = true;
          }
        }
      } else {
        const hex = extractColorHex(tokenNode.$value);
        if (hex) {
          for (const themeName of Object.keys(ext.themes)) {
            ext.themes[themeName][key] = hex;
          }
          applied = true;
        }
      }
      if (applied) {
        importedKeys.push(key);
        if (typeof tokenNode.$value === 'string' && HEX_RE.test(tokenNode.$value)) {
          setNested(merged.semantic, key, { $type: 'color', $value: tokenNode.$value.toUpperCase() });
        }
      } else {
        skippedKeys.push(key);
      }
    } else if (tokenNode.$value !== undefined) {
      setNested(merged.semantic, key, { $type: type, $value: tokenNode.$value });
      importedKeys.push(key);
    } else {
      skippedKeys.push(key);
    }
  }

  const built = buildTokensFromDoc(merged, { sourceLabel: 'variables-import' });
  const pass = built.errors.length === 0;
  return {
    ok: pass,
    importedCount: importedKeys.length,
    skippedCount: skippedKeys.length,
    importedKeys,
    skippedKeys,
    errors: built.errors,
    stats: built.manifest.stats,
    mergedDoc: merged,
  };
}

function writeAtomicJson(targetPath, obj) {
  const abs = path.resolve(targetPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, abs);
  return abs;
}

export function importVariablesFile({
  inputPath,
  baseTokensPath = DEFAULT_BASE_TOKENS,
  outPath = '',
  dryRun = false,
} = {}) {
  const absIn = path.resolve(inputPath);
  const inStat = fs.lstatSync(absIn);
  if (inStat.isSymbolicLink()) throw new Error(`SYMLINK_REJECTED:${absIn}`);
  const varsDoc = JSON.parse(fs.readFileSync(absIn, 'utf8').replace(/^\uFEFF/, ''));
  const baseDoc = JSON.parse(fs.readFileSync(path.resolve(baseTokensPath), 'utf8').replace(/^\uFEFF/, ''));

  const result = importVariablesToTokenDoc(varsDoc, baseDoc);
  let writtenPath = null;
  if (result.ok && !dryRun && outPath) {
    const absOut = path.resolve(outPath);
    if (fs.existsSync(absOut) && fs.lstatSync(absOut).isSymbolicLink()) {
      throw new Error(`SYMLINK_REJECTED:${absOut}`);
    }
    writtenPath = writeAtomicJson(absOut, result.mergedDoc);
  }
  return {
    schema: 'df-design-os/variables-import/v1.0',
    ok: result.ok,
    dryRun: Boolean(dryRun),
    importedCount: result.importedCount,
    skippedCount: result.skippedCount,
    errors: result.errors,
    stats: result.stats,
    writtenPath,
  };
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
  return '';
}

function main() {
  const args = process.argv.slice(2);
  const inputPath = parseFlag(args, '--in');
  const baseTokensPath = parseFlag(args, '--base') || DEFAULT_BASE_TOKENS;
  const outPath = parseFlag(args, '--out');
  const dryRun = args.includes('--dry-run');
  const jsonOut = args.includes('--json');

  if (!inputPath) {
    console.error('Usage: node variables-importer.mjs --in <vars.json> [--base <df.tokens.json>] [--out <merged.json>] [--dry-run] [--json]');
    process.exit(2);
  }
  if (!fs.existsSync(inputPath)) {
    console.error(`variables-importer: file not found: ${inputPath}`);
    process.exit(2);
  }

  const res = importVariablesFile({ inputPath, baseTokensPath, outPath, dryRun });
  if (jsonOut) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `DF Design Engine v3.0 Variables Import — ${res.ok ? 'PASS' : 'FAIL'} (imported: ${res.importedCount}, skipped: ${res.skippedCount}, errors: ${res.errors.length})`,
    );
    for (const err of res.errors) console.error(`  - ${err}`);
  }
  process.exit(res.ok ? 0 : 1);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) main();
