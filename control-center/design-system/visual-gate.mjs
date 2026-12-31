#!/usr/bin/env node
/**
 * DF Design Engine v3.0 (Wave 3, T-448) — Runtime Visual & A11y Gate.
 * Zero hard dependencies, Node >= 22 ESM.
 *
 * Dynamically probes optional `playwright` and `@axe-core/playwright` only when
 * requested for live browser verification. When Playwright is absent, emits an
 * honest NOT_COVERED design.evidence.v1 receipt (NEVER a fake PASS).
 *
 * CLI:
 *   node visual-gate.mjs [--url <url> | --html <file> | --fixture <file>]
 *     [--matrix quick|full] [--out <file> | --out-dir <dir>]
 *     [--source-rev <sha40>] [--brief-rev <rev>] [--require-browser] [--json]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lintSource } from './validate.mjs';

export const DEFAULT_VIEWPORTS = Object.freeze([
  Object.freeze({ width: 320, height: 640 }),
  Object.freeze({ width: 768, height: 1024 }),
  Object.freeze({ width: 1440, height: 900 }),
]);

export const DEFAULT_THEMES = Object.freeze(['light', 'dark', 'high-contrast']);
export const DEFAULT_LOCALES = Object.freeze(['ru', 'de', 'ar']);

const VALID_LOCALES = new Set(['ru', 'en', 'zh-Hans', 'hi', 'es', 'ar', 'fr', 'bn', 'pt-BR', 'de']);
const VALID_THEMES = new Set(['light', 'dark', 'high-contrast']);
const VALID_CLASSES = new Set(['fixture_test', 'browser_screenshot', 'developer_visual_review', 'user_research']);
const VALID_RIGHTS = new Set(['cleared', 'unknown', 'restricted']);
const VALID_STATUSES = new Set(['PASS', 'FAIL', 'BLOCKED', 'SKIPPED', 'NOT_COVERED', 'STALE']);
const REQUIRED_RECEIPT_KEYS = Object.freeze([
  'schema_id',
  'artifact_id',
  'evidence_class',
  'source_revision',
  'design_brief_revision',
  'viewport_css_px',
  'device_scale_factor',
  'locale',
  'theme',
  'state_fixture_id',
  'rights_status',
  'capture_status',
  'evidence_hash',
]);
const ALLOWED_RECEIPT_KEYS = new Set(['$schema', ...REQUIRED_RECEIPT_KEYS]);

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function normalizeSourceRev(rev) {
  const s = String(rev || '').trim().toLowerCase();
  if (/^[0-9a-f]{40,64}$/.test(s)) return s;
  return '0'.repeat(40);
}

export function buildMatrixCells(mode = 'quick') {
  if (mode === 'full') {
    const cells = [];
    for (const viewport of DEFAULT_VIEWPORTS) {
      for (const theme of DEFAULT_THEMES) {
        for (const locale of DEFAULT_LOCALES) {
          cells.push({ viewport, theme, locale });
        }
      }
    }
    return cells;
  }
  return [
    { viewport: DEFAULT_VIEWPORTS[0], theme: 'light', locale: 'ru' },
    { viewport: DEFAULT_VIEWPORTS[1], theme: 'dark', locale: 'de' },
    { viewport: DEFAULT_VIEWPORTS[2], theme: 'high-contrast', locale: 'ar' },
  ];
}

export function validateEvidenceReceipt(receipt) {
  const errors = [];
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { valid: false, errors: ['receipt must be a plain object'] };
  }
  for (const key of REQUIRED_RECEIPT_KEYS) {
    if (!(key in receipt)) errors.push(`missing required field: ${key}`);
  }
  for (const key of Object.keys(receipt)) {
    if (!ALLOWED_RECEIPT_KEYS.has(key)) errors.push(`unexpected property: ${key}`);
  }
  if (receipt.schema_id !== 'design.evidence.v1') errors.push('invalid schema_id');
  if (typeof receipt.artifact_id !== 'string' || receipt.artifact_id.length < 1) errors.push('invalid artifact_id');
  if (!VALID_CLASSES.has(receipt.evidence_class)) errors.push('invalid evidence_class');
  if (typeof receipt.source_revision !== 'string' || !/^[0-9a-f]{40,64}$/.test(receipt.source_revision)) {
    errors.push('invalid source_revision');
  }
  if (typeof receipt.design_brief_revision !== 'string' || receipt.design_brief_revision.length < 1) {
    errors.push('invalid design_brief_revision');
  }
  const vp = receipt.viewport_css_px;
  if (
    !vp ||
    typeof vp !== 'object' ||
    Array.isArray(vp) ||
    Object.keys(vp).some((k) => k !== 'width' && k !== 'height') ||
    !Number.isInteger(vp.width) || vp.width < 320 ||
    !Number.isInteger(vp.height) || vp.height < 240
  ) {
    errors.push('invalid viewport_css_px');
  }
  if (typeof receipt.device_scale_factor !== 'number' || receipt.device_scale_factor < 1 || receipt.device_scale_factor > 4) {
    errors.push('invalid device_scale_factor');
  }
  if (!VALID_LOCALES.has(receipt.locale)) errors.push('invalid locale');
  if (!VALID_THEMES.has(receipt.theme)) errors.push('invalid theme');
  if (typeof receipt.state_fixture_id !== 'string' || receipt.state_fixture_id.length < 1) {
    errors.push('invalid state_fixture_id');
  }
  if (!VALID_RIGHTS.has(receipt.rights_status)) errors.push('invalid rights_status');
  if (!VALID_STATUSES.has(receipt.capture_status)) errors.push('invalid capture_status');
  if (typeof receipt.evidence_hash !== 'string' || !/^[0-9a-f]{64}$/.test(receipt.evidence_hash)) {
    errors.push('invalid evidence_hash');
  }
  return { valid: errors.length === 0, errors };
}

function makeReceipt({
  artifactId,
  evidenceClass,
  sourceRevision,
  designBriefRevision,
  viewport,
  deviceScaleFactor = 1,
  locale,
  theme,
  stateFixtureId,
  rightsStatus = 'cleared',
  captureStatus,
  evidenceMaterial,
}) {
  return {
    schema_id: 'design.evidence.v1',
    artifact_id: artifactId,
    evidence_class: evidenceClass,
    source_revision: normalizeSourceRev(sourceRevision),
    design_brief_revision: String(designBriefRevision || 'brief-v1'),
    viewport_css_px: { width: viewport.width, height: viewport.height },
    device_scale_factor: deviceScaleFactor,
    locale,
    theme,
    state_fixture_id: stateFixtureId,
    rights_status: rightsStatus,
    capture_status: captureStatus,
    evidence_hash: sha256Hex(evidenceMaterial),
  };
}

function evaluateFixtureHtml(html, fileName) {
  const lint = lintSource(html, fileName);
  const issues = [];
  for (const f of lint.findings) {
    if (f.blocker) issues.push({ rule: f.rule, detail: f.title });
  }
  if (!/<(?:main|header|nav|section|article|button|form)\b/i.test(html)) {
    issues.push({ rule: 'VG-LANDMARK', detail: 'No semantic landmark or interactive element found in fixture' });
  }
  return {
    pass: issues.length === 0,
    lintScore: lint.score,
    blockerCount: lint.blockerCount,
    issues,
  };
}

async function tryImportPlaywright() {
  try {
    return await import('playwright');
  } catch {
    return null;
  }
}

async function tryImportAxe() {
  try {
    const mod = await import('@axe-core/playwright');
    return mod.default || mod.AxeBuilder || null;
  } catch {
    return null;
  }
}

async function runBrowserMatrix({
  targetUrl,
  cells,
  sourceRevision,
  designBriefRevision,
  stateFixtureId,
  deviceScaleFactor,
  browserFactory,
}) {
  let browser = null;
  let ownsBrowser = false;
  let axeBuilderCtor = null;
  if (typeof browserFactory === 'function') {
    browser = await browserFactory();
  } else {
    const pw = await tryImportPlaywright();
    if (!pw || !pw.chromium) {
      return { available: false, reason: 'PLAYWRIGHT_NOT_INSTALLED', receipts: [], checks: [] };
    }
    browser = await pw.chromium.launch({ headless: true });
    ownsBrowser = true;
    axeBuilderCtor = await tryImportAxe();
  }

  const receipts = [];
  const checks = [];
  try {
    for (const cell of cells) {
      const ctx = await browser.newContext({
        viewport: { width: cell.viewport.width, height: cell.viewport.height },
        deviceScaleFactor,
        locale: cell.locale,
        colorScheme: cell.theme === 'dark' ? 'dark' : 'light',
      });
      const page = await ctx.newPage();
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
      const dir = cell.locale === 'ar' ? 'rtl' : 'ltr';
      await page.evaluate(
        ({ theme, locale, dirValue }) => {
          const root = document.documentElement;
          root.setAttribute('data-df-theme', theme);
          root.setAttribute('lang', locale);
          root.setAttribute('dir', dirValue);
        },
        { theme: cell.theme, locale: cell.locale, dirValue: dir },
      );

      const minTouchPx = cell.viewport.width <= 360 ? 44 : 24;
      const domAudit = await page.evaluate((minPx) => {
        const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
        const smallTargets = [];
        for (const el of document.querySelectorAll('button, a[href], input, select, [role="button"]')) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.width < minPx || rect.height < minPx) {
            smallTargets.push({ tag: el.tagName.toLowerCase(), w: Math.round(rect.width), h: Math.round(rect.height) });
          }
        }
        return { overflow, smallTargets };
      }, minTouchPx);

      await page.keyboard.press('Tab');
      const focusInfo = await page.evaluate(() => {
        const active = document.activeElement;
        if (!active || active === document.body) return { reached: false };
        const cs = window.getComputedStyle(active);
        return {
          reached: true,
          tag: active.tagName.toLowerCase(),
          outlineWidth: cs.outlineWidth,
          outlineStyle: cs.outlineStyle,
          boxShadow: cs.boxShadow,
        };
      });

      let axeViolations = [];
      let axeCovered = false;
      if (axeBuilderCtor) {
        axeCovered = true;
        const axeRes = await new axeBuilderCtor({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
        axeViolations = (axeRes.violations || []).map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes?.length || 0 }));
      }

      const shotBuf = await page.screenshot({ fullPage: false });
      const hasVisibleOutline =
        focusInfo?.outlineStyle !== 'none' &&
        focusInfo?.outlineWidth !== '0px';
      const shadowRaw = String(focusInfo?.boxShadow || '').trim();
      const hasVisibleBoxShadow =
        Boolean(shadowRaw) &&
        shadowRaw !== 'none' &&
        !/^(?:transparent|rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\))/i.test(shadowRaw) &&
        /[1-9]\d*(?:\.\d+)?(?:px|em|rem)\b|\b0\.\d*[1-9]\d*(?:px|em|rem)\b/i.test(shadowRaw);
      const focusOk = Boolean(focusInfo?.reached) && (hasVisibleOutline || hasVisibleBoxShadow);
      const cellPass =
        !domAudit.overflow &&
        domAudit.smallTargets.length === 0 &&
        axeViolations.length === 0 &&
        focusOk;

      const artifactId = `vg-${cell.viewport.width}x${cell.viewport.height}-${cell.theme}-${cell.locale}`;
      const receipt = makeReceipt({
        artifactId,
        evidenceClass: 'browser_screenshot',
        sourceRevision,
        designBriefRevision,
        viewport: cell.viewport,
        deviceScaleFactor,
        locale: cell.locale,
        theme: cell.theme,
        stateFixtureId,
        captureStatus: cellPass ? 'PASS' : 'FAIL',
        evidenceMaterial: Buffer.isBuffer(shotBuf) ? shotBuf : Buffer.from(String(shotBuf || artifactId)),
      });
      receipts.push(receipt);
      checks.push({
        artifactId,
        viewport: `${cell.viewport.width}x${cell.viewport.height}`,
        theme: cell.theme,
        locale: cell.locale,
        dir,
        overflow: domAudit.overflow,
        smallTargets: domAudit.smallTargets,
        focusReached: Boolean(focusInfo?.reached),
        focusOk,
        axeCovered,
        axeViolations,
        status: receipt.capture_status,
      });
      await ctx.close();
    }
  } finally {
    if (ownsBrowser && browser && typeof browser.close === 'function') {
      await browser.close();
    }
  }
  return { available: true, reason: null, axeCovered: Boolean(axeBuilderCtor), receipts, checks };
}

function writeAtomicJson(filePath, data) {
  const abs = path.resolve(filePath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, abs);
  return abs;
}

export async function runVisualGate(options = {}) {
  const {
    url = '',
    htmlPath = '',
    fixturePath = '',
    fixtureHtml = '',
    matrix = 'quick',
    sourceRevision = '0'.repeat(40),
    designBriefRevision = 'brief-v1',
    stateFixtureId = 'default',
    deviceScaleFactor = 1,
    requireBrowser = false,
    outPath = '',
    outDir = '',
    browserFactory = null,
  } = options;

  const cells = buildMatrixCells(matrix === 'full' ? 'full' : 'quick');
  let report;

  if (fixturePath || fixtureHtml) {
    const html = fixtureHtml || fs.readFileSync(path.resolve(fixturePath), 'utf8');
    const name = fixturePath ? path.basename(fixturePath) : 'fixture.html';
    const evalRes = evaluateFixtureHtml(html, name);
    const primaryCell = cells[0] || { viewport: { width: 1440, height: 900 }, theme: 'light', locale: 'en' };
    const receipt = makeReceipt({
      artifactId: `vg-fixture-static-${name.replace(/[^A-Za-z0-9._-]+/g, '-')}`,
      evidenceClass: 'fixture_test',
      sourceRevision,
      designBriefRevision,
      viewport: primaryCell.viewport,
      deviceScaleFactor,
      locale: primaryCell.locale,
      theme: primaryCell.theme,
      stateFixtureId: stateFixtureId || name,
      captureStatus: evalRes.pass ? 'NOT_COVERED' : 'FAIL',
      evidenceMaterial: `${name}|static_lint_only|${html}`,
    });
    report = {
      schema_id: 'df-design-os/visual-gate/v1.0',
      mode: 'fixture',
      overallStatus: evalRes.pass ? 'STATIC_LINT_ONLY' : 'FAIL',
      reason: evalRes.pass ? 'STATIC_FIXTURE_ONLY_NO_BROWSER' : 'FIXTURE_GATE_FAILED',
      visualMatrixCovered: false,
      browserAvailable: false,
      axeCovered: false,
      matrix: matrix === 'full' ? 'full' : 'quick',
      fixtureEvaluation: evalRes,
      receipts: [receipt],
      checks: [{
        artifactId: receipt.artifact_id,
        viewport: 'static-only',
        theme: 'static-only',
        locale: 'static-only',
        status: receipt.capture_status,
      }],
    };
  } else {
    const targetUrl = url || (htmlPath ? pathToFileURL(path.resolve(htmlPath)).href : '');
    if (!targetUrl && !browserFactory) {
      const receipts = cells.map((cell) =>
        makeReceipt({
          artifactId: `vg-uncovered-${cell.viewport.width}x${cell.viewport.height}-${cell.theme}-${cell.locale}`,
          evidenceClass: 'browser_screenshot',
          sourceRevision,
          designBriefRevision,
          viewport: cell.viewport,
          deviceScaleFactor,
          locale: cell.locale,
          theme: cell.theme,
          stateFixtureId,
          captureStatus: 'NOT_COVERED',
          evidenceMaterial: `NOT_COVERED|NO_TARGET|${cell.viewport.width}x${cell.viewport.height}|${cell.theme}|${cell.locale}`,
        }),
      );
      report = {
        schema_id: 'df-design-os/visual-gate/v1.0',
        mode: 'browser',
        overallStatus: 'NOT_COVERED',
        reason: 'PLAYWRIGHT_OR_TARGET_NOT_CONFIGURED',
        browserAvailable: false,
        axeCovered: false,
        matrix: matrix === 'full' ? 'full' : 'quick',
        receipts,
        checks: [],
      };
    } else {
      const res = await runBrowserMatrix({
        targetUrl: targetUrl || 'about:blank',
        cells,
        sourceRevision,
        designBriefRevision,
        stateFixtureId,
        deviceScaleFactor,
        browserFactory,
      });
      if (!res.available) {
        const receipts = cells.map((cell) =>
          makeReceipt({
            artifactId: `vg-uncovered-${cell.viewport.width}x${cell.viewport.height}-${cell.theme}-${cell.locale}`,
            evidenceClass: 'browser_screenshot',
            sourceRevision,
            designBriefRevision,
            viewport: cell.viewport,
            deviceScaleFactor,
            locale: cell.locale,
            theme: cell.theme,
            stateFixtureId,
            captureStatus: 'NOT_COVERED',
            evidenceMaterial: `NOT_COVERED|${res.reason}|${targetUrl}|${cell.viewport.width}x${cell.viewport.height}|${cell.theme}|${cell.locale}`,
          }),
        );
        report = {
          schema_id: 'df-design-os/visual-gate/v1.0',
          mode: 'browser',
          overallStatus: 'NOT_COVERED',
          reason: res.reason,
          browserAvailable: false,
          axeCovered: false,
          matrix: matrix === 'full' ? 'full' : 'quick',
          receipts,
          checks: [],
        };
      } else {
        const anyFail = res.receipts.some((r) => r.capture_status === 'FAIL');
        report = {
          schema_id: 'df-design-os/visual-gate/v1.0',
          mode: 'browser',
          overallStatus: anyFail ? 'FAIL' : 'PASS',
          reason: anyFail ? 'BROWSER_ASSERTION_FAILED' : null,
          browserAvailable: true,
          axeCovered: res.axeCovered,
          matrix: matrix === 'full' ? 'full' : 'quick',
          receipts: res.receipts,
          checks: res.checks,
        };
      }
    }
  }

  for (const r of report.receipts) {
    const v = validateEvidenceReceipt(r);
    if (!v.valid) {
      throw new Error(`INVALID_EVIDENCE_RECEIPT:${r.artifact_id}:${v.errors.join(',')}`);
    }
  }

  if (outPath) {
    report.outputPath = writeAtomicJson(outPath, report);
  } else if (outDir) {
    report.outputPath = writeAtomicJson(path.join(outDir, 'visual-gate.evidence.json'), report);
  }

  report.exitCode =
    report.overallStatus === 'FAIL'
      ? 1
      : (report.overallStatus === 'NOT_COVERED' || report.overallStatus === 'STATIC_LINT_ONLY') && requireBrowser
        ? 2
        : 0;
  return report;
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
  return '';
}

async function main() {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json');
  const requireBrowser = args.includes('--require-browser');
  const url = parseFlag(args, '--url');
  const htmlPath = parseFlag(args, '--html');
  const fixturePath = parseFlag(args, '--fixture');
  const matrix = parseFlag(args, '--matrix') || 'quick';
  const outPath = parseFlag(args, '--out');
  const outDir = parseFlag(args, '--out-dir');
  const sourceRevision = parseFlag(args, '--source-rev') || '0'.repeat(40);
  const designBriefRevision = parseFlag(args, '--brief-rev') || 'brief-v1';

  if (fixturePath && !fs.existsSync(fixturePath)) {
    console.error(`visual-gate: fixture not found: ${fixturePath}`);
    process.exit(2);
  }
  if (htmlPath && !fs.existsSync(htmlPath)) {
    console.error(`visual-gate: html file not found: ${htmlPath}`);
    process.exit(2);
  }

  const report = await runVisualGate({
    url,
    htmlPath,
    fixturePath,
    matrix,
    sourceRevision,
    designBriefRevision,
    requireBrowser,
    outPath,
    outDir,
  });

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `DF Design Engine v3.0 Visual Gate — ${report.overallStatus} (mode: ${report.mode}, receipts: ${report.receipts.length}${report.reason ? `, reason: ${report.reason}` : ''})`,
    );
  }
  process.exit(report.exitCode);
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'visual-gate.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`visual-gate error: ${err?.message || err}`);
    process.exit(2);
  });
}
