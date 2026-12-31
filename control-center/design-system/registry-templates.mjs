#!/usr/bin/env node
/**
 * DF Design Engine v3.0 — Code-Ownership Component Registry Templates & Installer.
 * Zero dependencies, Node >= 22 ESM. Every emitted template is Anti-Slop clean
 * (semantic var(--df-*) tokens only, logical CSS inline/start/end, :focus-visible,
 * prefers-reduced-motion, <bdi> isolation, no inline styles/handlers, no raw hex).
 *
 * CLI:
 *   node registry-templates.mjs --get <id> [--platform web|flutter]
 *   node registry-templates.mjs --add <id> --project <dir> [--platform web|flutter] [--dry-run] [--force]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hardenNtfsDaclSync } from './ntfs-acl.mjs';
import { fileURLToPath } from 'node:url';
import { buildIconSpriteSvg } from './icons.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY_PATH = path.join(HERE, 'registry.json');
const FSM_PATH = path.join(HERE, 'fsm.mjs');

function loadRegistry() {
  return JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8').replace(/^\uFEFF/, ''));
}

function toPascal(id) {
  return String(id || '')
    .split('-')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('');
}

function toSnake(id) {
  return String(id || '').replace(/-/g, '_');
}

function buildWebCss(comp) {
  const cls = `df-${comp.id}`;
  const isOverlay = ['native-dialog', 'drawer-sheet', 'command-palette', 'anchor-popover'].includes(comp.id);
  const isRow = ['primary-button', 'segmented-control', 'tabs', 'filter-bar', 'human-gate-bar', 'kpi-metric-strip'].includes(comp.id);
  const rules = [
    `/* DF Design Engine v3.0 — ${comp.id} (${comp.kind || 'primitive'}, ${comp.category}) */`,
    `.${cls} {`,
    `  color: var(--df-text-primary);`,
    `  background: ${comp.id === 'primary-button' ? 'var(--df-action-primary-bg-default)' : (isOverlay ? 'var(--df-surface-overlay)' : 'var(--df-surface-panel)')};`,
    `  border: 1px solid var(--df-border-subtle);`,
    `  border-radius: 8px;`,
    `  padding-block: calc(8px * var(--df-density-scale, 1));`,
    `  padding-inline: calc(12px * var(--df-density-scale, 1));`,
    `  font-size: var(--df-type-body-size);`,
    `  line-height: var(--df-type-body-lh);`,
    `  font-family: inherit;`,
    `  transition: background-color var(--df-motion-duration-fast) var(--df-motion-ease-standard), border-color var(--df-motion-duration-fast) var(--df-motion-ease-standard);`,
  ];
  if (isRow) {
    rules.push('  display: inline-flex;');
    rules.push('  align-items: center;');
    rules.push('  gap: 8px;');
  } else {
    rules.push('  display: block;');
    rules.push('  inline-size: 100%;');
  }
  if (comp.id === 'primary-button') {
    rules.push('  color: var(--df-action-primary-fg);');
    rules.push('  cursor: pointer;');
    rules.push('  min-block-size: 36px;');
  }
  if (comp.id === 'kpi-metric-strip' || comp.id === 'virtualized-table' || comp.id === 'numeric-input') {
    rules.push('  font-variant-numeric: tabular-nums;');
  }
  if (comp.id === 'drawer-sheet') {
    rules.push('  position: fixed;');
    rules.push('  inset-block: 0;');
    rules.push('  inset-inline-end: 0;');
    rules.push('  max-inline-size: min(440px, 100vw);');
    rules.push('  z-index: 500;');
  }
  if (comp.id === 'native-dialog' || comp.id === 'command-palette') {
    rules.push('  z-index: 600;');
  }
  if (comp.id === 'toast-queue') {
    rules.push('  z-index: 700;');
  }
  rules.push('}');
  rules.push(`.${cls}:hover {`);
  rules.push(`  background: ${comp.id === 'primary-button' ? 'var(--df-action-primary-bg-hover)' : 'var(--df-surface-hover)'};`);
  rules.push('}');
  rules.push(`.${cls}:focus-visible {`);
  rules.push('  outline: 2px solid var(--df-focus-ring);');
  rules.push('  outline-offset: 2px;');
  rules.push('}');
  rules.push(`.${cls}[aria-disabled="true"], .${cls}:disabled {`);
  rules.push('  opacity: 0.56;');
  rules.push('  cursor: not-allowed;');
  rules.push('}');
  rules.push(`.${cls}[data-state="error"] {`);
  rules.push('  border-color: var(--df-border-danger);');
  rules.push('}');
  rules.push('.df-icon-rtl-flip { transform: scaleX(-1); }');
  rules.push('@media (prefers-reduced-motion: reduce) {');
  rules.push(`  .${cls} { transition: none; }`);
  rules.push('}');
  rules.push('@media (prefers-contrast: more) {');
  rules.push(`  .${cls} { border-color: var(--df-border-control); }`);
  rules.push('}');
  return rules.join('\n') + '\n';
}

function buildWebTs(comp) {
  const pascal = toPascal(comp.id);
  const role = comp.a11y_roles?.[0] || 'region';
  const fsmExport = comp.fsm_spec && comp.fsm_spec !== 'none'
    ? `create${toPascal(comp.fsm_spec.replace(/-fsm$/, '').replace(/^toast$/, 'toast-queue'))}Machine`
    : '';
  const states = Array.isArray(comp.supported_states) && comp.supported_states.length ? comp.supported_states : ['default'];
  const defaultState = states.includes('default') ? 'default' : states[0];
  const stateUnion = states.map((s) => `'${s}'`).join(' | ');
  const lines = [
    `/* DF Design Engine v3.0 — Code-Ownership Template: ${comp.id} */`,
    `export type ${pascal}State = ${stateUnion};`,
    '',
    `export interface ${pascal}Options {`,
    `  state?: ${pascal}State;`,
    '  label?: string;',
    '  dir?: "ltr" | "rtl" | "auto";',
    '  disabled?: boolean;',
    '}',
    '',
    `export const ${pascal.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_META = {`,
    `  id: '${comp.id}',`,
    `  category: '${comp.category}',`,
    `  kind: '${comp.kind || 'primitive'}',`,
    `  maturity: '${comp.maturity}',`,
    `  role: '${role}',`,
    `  fsmSpec: '${comp.fsm_spec || 'none'}',`,
    `  a11yRoles: [${(comp.a11y_roles || []).map((r) => `'${r}'`).join(', ')}],`,
    '} as const;',
    '',
  ];
  if (fsmExport) {
    lines.push(`// Pair with lib/fsm/${comp.fsm_spec}.mjs -> ${fsmExport}()`);
    lines.push('');
  }
  lines.push(`export function get${pascal}Attrs(opts: ${pascal}Options = {}): Record<string, string> {`);
  lines.push(`  const state = opts.state ?? "${defaultState}";`);
  lines.push('  const attrs: Record<string, string> = {');
  lines.push(`    class: "df-${comp.id}",`);
  lines.push(`    role: "${role}",`);
  lines.push('    "data-state": state,');
  lines.push('    dir: opts.dir ?? "auto",');
  lines.push('  };');
  lines.push('  if (opts.label) attrs["aria-label"] = opts.label;');
  if (states.includes('disabled')) {
    lines.push('  if (opts.disabled || state === "disabled") attrs["aria-disabled"] = "true";');
  } else {
    lines.push('  if (opts.disabled) attrs["aria-disabled"] = "true";');
  }
  if (states.includes('loading')) {
    lines.push('  if (state === "loading") attrs["aria-busy"] = "true";');
  }
  lines.push('  return attrs;');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function buildFlutterDart(comp) {
  const pascal = toPascal(comp.id);
  const roleLabel = comp.id.replace(/-/g, ' ');
  return [
    `// DF Design Engine v3.0 — Flutter Template: ${comp.id} (RTL-safe EdgeInsetsDirectional)`,
    "import 'package:flutter/material.dart';",
    '',
    `class Df${pascal} extends StatelessWidget {`,
    '  final Widget? child;',
    '  final String semanticLabel;',
    '  final bool enabled;',
    '',
    `  const Df${pascal}({`,
    '    super.key,',
    '    this.child,',
    `    this.semanticLabel = '${roleLabel}',`,
    '    this.enabled = true,',
    '  });',
    '',
    '  @override',
    '  Widget build(BuildContext context) {',
    '    final scheme = Theme.of(context).colorScheme;',
    '    return Semantics(',
    '      label: semanticLabel,',
    '      enabled: enabled,',
    '      child: Container(',
    '        padding: const EdgeInsetsDirectional.symmetric(horizontal: 12, vertical: 8),',
    '        decoration: BoxDecoration(',
    '          color: scheme.surface,',
    '          border: Border.all(color: scheme.outlineVariant),',
    '          borderRadius: BorderRadius.circular(8),',
    '        ),',
    '        child: child ?? Text(semanticLabel),',
    '      ),',
    '    );',
    '  }',
    '}',
    '',
  ].join('\n');
}

function buildFsmStub(fsmSpec) {
  const factoryName = `create${toPascal(fsmSpec.replace(/-fsm$/, '').replace(/^toast$/, 'toast-queue'))}Machine`;
  const source = fs.readFileSync(FSM_PATH, 'utf8');
  if (!source.includes(`export function ${factoryName}`)) {
    throw new Error(`FSM_FACTORY_NOT_FOUND:${fsmSpec}:${factoryName}`);
  }
  const fnMatch = new RegExp(`export function ${factoryName}\\([\\s\\S]*?\\n\\}`).exec(source);
  if (!fnMatch) {
    throw new Error(`FSM_EXTRACTION_FAILED:${fsmSpec}`);
  }
  return `/** DF Design Engine v3.0 — Extracted FSM: ${fsmSpec} */\n${fnMatch[0]}\n`;
}

export function getComponentPackage(componentId, { platform = 'web', includeFsm = true, includeIcons = true } = {}) {
  const registry = loadRegistry();
  const comp = (registry.components || []).find((c) => c.id === componentId);
  if (!comp) throw new Error(`UNKNOWN_COMPONENT:${componentId}`);
  const normPlatform = String(platform || 'web').toLowerCase();
  if (!['web', 'webview2', 'flutter'].includes(normPlatform)) {
    throw new Error(`UNSUPPORTED_PLATFORM:${platform}`);
  }
  const files = [];
  if (normPlatform === 'flutter') {
    if (Array.isArray(comp.platforms) && !comp.platforms.includes('flutter')) {
      throw new Error(`COMPONENT_NOT_ON_PLATFORM:${componentId}:${normPlatform}`);
    }
    files.push({
      path: `lib/widgets/df_${toSnake(comp.id)}.dart`,
      kind: 'flutter-widget',
      content: buildFlutterDart(comp),
    });
  } else {
    files.push({
      path: `components/ui/${comp.id}.css`,
      kind: 'stylesheet',
      content: buildWebCss(comp),
    });
    files.push({
      path: `components/ui/${comp.id}.ts`,
      kind: 'component-ts',
      content: buildWebTs(comp),
    });
    if (includeFsm && comp.fsm_spec && comp.fsm_spec !== 'none') {
      files.push({
        path: `lib/fsm/${comp.fsm_spec}.mjs`,
        kind: 'fsm',
        content: buildFsmStub(comp.fsm_spec),
      });
    }
    if (includeIcons && Array.isArray(comp.icons) && comp.icons.length > 0) {
      files.push({
        path: `assets/icons/df-${comp.id}-icons.svg`,
        kind: 'icons-sprite',
        content: buildIconSpriteSvg(comp.icons),
      });
    }
  }
  return {
    ok: true,
    id: comp.id,
    category: comp.category,
    kind: comp.kind || 'primitive',
    maturity: comp.maturity,
    fsmSpec: comp.fsm_spec || 'none',
    platform: normPlatform,
    dependencies: comp.dependencies || [],
    files,
  };
}

function lstatIfExists(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function resolveSafeAliasDir(projectRoot, aliasValue, fallbackRel) {
  const raw = String(aliasValue || '').trim().replace(/^@\//, '').replace(/\\/g, '/');
  const candidate = raw || fallbackRel;
  if (candidate.startsWith('/') || /^[A-Za-z]:/.test(candidate) || /(^|\/)\.\.(\/|$)/.test(candidate)) {
    throw new Error(`UNSAFE_COMPONENT_ALIAS:${aliasValue}`);
  }
  const absRoot = path.resolve(projectRoot);
  const absDest = path.resolve(absRoot, candidate);
  const rel = path.relative(absRoot, absDest);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`UNSAFE_COMPONENT_ALIAS:${aliasValue}`);
  }
  return rel.replace(/\\/g, '/');
}

function mapTargetRelativePath(file, projectRoot, platform) {
  if (platform === 'flutter') return file.path;
  let uiBase = 'components/ui';
  let libBase = 'lib';
  const cfgPath = path.join(projectRoot, 'components.json');
  const cfgStat = lstatIfExists(cfgPath);
  if (cfgStat && !cfgStat.isSymbolicLink() && cfgStat.isFile() && cfgStat.size <= 65_536) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    uiBase = resolveSafeAliasDir(projectRoot, cfg?.aliases?.ui, uiBase);
    libBase = resolveSafeAliasDir(projectRoot, cfg?.aliases?.lib, libBase);
  }
  if (file.kind === 'stylesheet' || file.kind === 'component-ts') {
    return `${uiBase}/${path.basename(file.path)}`.replace(/\\/g, '/');
  }
  if (file.kind === 'fsm') {
    return `${libBase}/fsm/${path.basename(file.path)}`.replace(/\\/g, '/');
  }
  return file.path.replace(/\\/g, '/');
}

function writeAtomicStrict(filePath, content, rootDir) {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(filePath);
  const rel = path.relative(absRoot, absTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('REGISTRY_INSTALL_PATH_ESCAPE');
  }
  const dir = path.dirname(absTarget);
  // Check existing path segments inside rootDir for symlinks before mkdir
  const segments = path.dirname(rel).split(path.sep).filter(Boolean);
  let cur = absRoot;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    const st = lstatIfExists(cur);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) {
      throw new Error('REGISTRY_INSTALL_UNSAFE_DIR');
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  const targetStat = lstatIfExists(absTarget);
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
    throw new Error('REGISTRY_INSTALL_UNSAFE_TARGET');
  }
  const tmp = path.join(dir, `.${path.basename(absTarget)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeSync(fd, content, null, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    hardenNtfsDaclSync(tmp, { fresh: true });
    fs.renameSync(tmp, absTarget);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function installComponentToProject(componentId, { projectRoot, platform = 'web', force = false, dryRun = false } = {}) {
  const absRoot = path.resolve(String(projectRoot || ''));
  if (!absRoot || !fs.existsSync(absRoot)) throw new Error('PROJECT_ROOT_NOT_FOUND');
  const pkg = getComponentPackage(componentId, { platform });

  const plannedFiles = pkg.files.map((f) => {
    const relPath = mapTargetRelativePath(f, absRoot, pkg.platform);
    const absPath = path.join(absRoot, relPath);
    const exists = Boolean(lstatIfExists(absPath));
    const action = exists ? (force ? 'overwrite' : 'skip_exists') : 'create';
    return {
      relativePath: relPath,
      action,
      bytes: Buffer.byteLength(f.content, 'utf8'),
      content: f.content,
    };
  });

  if (dryRun) {
    return {
      status: 'dry_run',
      componentId: pkg.id,
      platform: pkg.platform,
      plannedFiles: plannedFiles.map(({ relativePath, action, bytes }) => ({ relativePath, action, bytes })),
    };
  }

  const created = [];
  const overwritten = [];
  const skippedExisting = [];
  for (const pf of plannedFiles) {
    if (pf.action === 'skip_exists') {
      skippedExisting.push(pf.relativePath);
      continue;
    }
    writeAtomicStrict(path.join(absRoot, pf.relativePath), pf.content, absRoot);
    if (pf.action === 'overwrite') overwritten.push(pf.relativePath);
    else created.push(pf.relativePath);
  }
  return {
    status: 'installed',
    componentId: pkg.id,
    platform: pkg.platform,
    created,
    overwritten,
    skippedExisting,
  };
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1] : '';
}

function main() {
  const args = process.argv.slice(2);
  const getId = parseFlag(args, '--get');
  const addId = parseFlag(args, '--add');
  const platform = parseFlag(args, '--platform') || 'web';
  if (getId) {
    process.stdout.write(JSON.stringify(getComponentPackage(getId, { platform })) + '\n');
    return;
  }
  if (addId) {
    const projectRoot = parseFlag(args, '--project') || process.cwd();
    const res = installComponentToProject(addId, {
      projectRoot,
      platform,
      dryRun: args.includes('--dry-run'),
      force: args.includes('--force'),
    });
    process.stdout.write(JSON.stringify(res) + '\n');
    return;
  }
  process.stderr.write('USAGE: registry-templates.mjs (--get <id> | --add <id> --project <dir> [--dry-run] [--force]) [--platform web|flutter]\n');
  process.exit(2);
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'registry-templates.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`REGISTRY_TEMPLATES_FAILED: ${err.message}\n`);
    process.exit(1);
  }
}
