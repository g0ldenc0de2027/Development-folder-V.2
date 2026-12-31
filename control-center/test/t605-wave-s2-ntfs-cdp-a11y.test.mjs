import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hardenNtfsDaclSync,
  inspectNtfsDaclSync,
  writeFileAtomicAclSafe,
} from '../src/core/win-safe-io.mjs';
import { writeTokenCraftGuardConfig } from '../src/core/token-craft-telemetry.mjs';
import {
  createIdeExtAppsTransport,
  isSafeExternalHttpUrl,
} from '../src/ui/transport.mjs';
import {
  discoverLocalCdpBrowser,
  runCdpVisualGate,
} from '../design-system/cdp-visual-gate.mjs';
import {
  aggregateVisualGateV2Report,
  scoreDomGeometrySnapshot,
} from '../design-system/visual-gate-v2-logic.mjs';
import {
  describeFocusTarget,
  hasOpenFormModal,
  renderToasts,
  resolveFocusTarget,
} from '../src/ui/app-helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function makeTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('T-605 NTFS DACL: hardenNtfsDaclSync, writeFileAtomicAclSafe, and writeTokenCraftGuardConfig strip inherited ACEs on Windows', async (t) => {
  const tmp = await makeTempDir('df-t605-acl-');
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const target = path.join(tmp, 'secret.json');
  const writeRes = await writeFileAtomicAclSafe(target, '{"ok":true}\n', { mode: 0o600 });
  assert.equal(writeRes.ok, true);

  const guardPath = path.join(tmp, 'guard-settings.json');
  const guardRes = writeTokenCraftGuardConfig({ mode: 'observe' }, { configPath: guardPath });
  assert.equal(guardRes.ok, true);

  if (process.platform === 'win32') {
    const dacl1 = inspectNtfsDaclSync(target);
    assert.equal(dacl1.ok, true);
    assert.equal(dacl1.inheritedCount, 0, `expected 0 inherited ACEs, got: ${dacl1.raw}`);
    assert.ok(dacl1.entries.length >= 1 && dacl1.entries.length <= 3, `unexpected ACE count: ${dacl1.raw}`);

    const dacl2 = inspectNtfsDaclSync(guardPath);
    assert.equal(dacl2.ok, true);
    assert.equal(dacl2.inheritedCount, 0, `guard file must not inherit ACEs: ${dacl2.raw}`);

    const directDir = path.join(tmp, 'priv-dir');
    await fs.mkdir(directDir, { recursive: true });
    const dirRes = hardenNtfsDaclSync(directDir, { isDir: true, strict: true });
    assert.equal(dirRes.ok, true);
    const dirDacl = inspectNtfsDaclSync(directDir);
    assert.equal(dirDacl.inheritedCount, 0, `hardened dir must not inherit ACEs: ${dirDacl.raw}`);

    // Codex P1 regression: pre-existing explicit Everyone grant MUST be removed by hardenNtfsDaclSync
    const explicitFile = path.join(tmp, 'explicit-everyone.json');
    await fs.writeFile(explicitFile, '{"secret":1}\n', 'utf8');
    const icaclsExe = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'icacls.exe');
    execFileSync(icaclsExe, [explicitFile, '/grant', '*S-1-1-0:R'], { stdio: 'ignore', windowsHide: true });
    hardenNtfsDaclSync(explicitFile, { isDir: false, strict: true });
    const afterExplicit = inspectNtfsDaclSync(explicitFile);
    assert.equal(afterExplicit.inheritedCount, 0);
    assert.equal(afterExplicit.entries.length <= 3, true, `explicit Everyone ACE must be stripped: ${afterExplicit.raw}`);
    const aceText = afterExplicit.entries.map((e) => e.raw).join('\n');
    assert.equal(/\bEveryone\b/i.test(aceText), false, `Everyone must not remain in DACL: ${aceText}`);
    assert.equal(afterExplicit.entries.every((e) => !e.inherited), true);
  } else {
    const res = hardenNtfsDaclSync(target);
    assert.equal(res.skipped, true);
  }
});

test('T-605 URL Guard: isSafeExternalHttpUrl and IDE openExternalLink reject unsafe schemes', async () => {
  assert.equal(isSafeExternalHttpUrl('https://github.com/org/repo'), true);
  assert.equal(isSafeExternalHttpUrl('http://127.0.0.1:4799/health'), true);
  assert.equal(isSafeExternalHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeExternalHttpUrl('file:///C:/Windows/System32/cmd.exe'), false);
  assert.equal(isSafeExternalHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeExternalHttpUrl('not a url'), false);

  const opened = [];
  const fakeApp = {
    getHostCapabilities: () => ({ openLinks: true }),
    openLink: async ({ url }) => { opened.push(url); },
  };
  const ideTransport = createIdeExtAppsTransport(fakeApp);
  assert.equal(await ideTransport.openExternalLink('javascript:alert(1)'), false);
  assert.equal(await ideTransport.openExternalLink('file:///etc/passwd'), false);
  assert.equal(await ideTransport.openExternalLink('data:text/plain,hi'), false);
  assert.equal(opened.length, 0);
  assert.equal(await ideTransport.openExternalLink('https://example.com/path'), true);
  assert.deepEqual(opened, ['https://example.com/path']);
});

test('T-605 CDP VG2: honest L0_tokens, missing focus NOT_COVERED, 401 guard, and >64KB dist/app.html support', async () => {
  // Missing focusReached/focusVisible MUST NOT silently pass
  const unmeasuredFocus = scoreDomGeometrySnapshot({
    scrollWidth: 1440,
    clientWidth: 1440,
    h1FontSizePx: 40,
    h1WordCount: 3,
    bodyFontSizePx: 16,
    primaryCtaCount: 1,
  }, { viewport: { width: 1440, height: 900 } });
  assert.equal(unmeasuredFocus.focusStatus, 'NOT_COVERED');
  assert.ok(unmeasuredFocus.warnings.some((w) => w.id === 'VG2-FOCUS-NOT-MEASURED'));

  // L0_tokens reflects real tokenAudit execution
  const noAudit = aggregateVisualGateV2Report({ widthReports: [unmeasuredFocus] });
  assert.equal(noAudit.layers.L0_tokens, 'not_measured');
  assert.equal(noAudit.tokenAudit.executed, false);
  assert.equal(noAudit.layers.L2_hierarchy_a11y, 'warn');

  const withPassAudit = aggregateVisualGateV2Report({
    widthReports: [unmeasuredFocus],
    tokenAudit: { executed: true, score: 10, blockerCount: 0, findingCount: 0 },
  });
  assert.equal(withPassAudit.layers.L0_tokens, 'pass');
  assert.equal(withPassAudit.tokenAudit.executed, true);

  const withFailAudit = aggregateVisualGateV2Report({
    widthReports: [unmeasuredFocus],
    tokenAudit: { executed: true, score: 3, blockerCount: 1, findingCount: 2 },
  });
  assert.equal(withFailAudit.layers.L0_tokens, 'fail');

  // >64KB HTML snippet is accepted (not rejected by legacy 65536 limit)
  const bigHtml = `<!doctype html><html lang="ru"><head><title>Big</title></head><body><h1>Заголовок</h1><button type="button">OK</button><!-- ${'x'.repeat(80000)} --></body></html>`;
  const bigMock = await runCdpVisualGate({
    html: bigHtml,
    matrixMode: 'quick',
    cdpExecutor: async ({ viewports }) => ({
      snapshots: viewports.map((viewport) => ({
        viewport,
        snapshot: {
          scrollWidth: viewport.width,
          clientWidth: viewport.width,
          h1FontSizePx: 36,
          h1WordCount: 1,
          bodyFontSizePx: 16,
          primaryCtaCount: 1,
          focusReached: true,
          focusVisible: true,
        },
      })),
      screenshots: [],
    }),
  });
  assert.equal(bigMock.ok, true);
  assert.equal(bigMock.tokenAudit.executed, true);

  // If a real local Chromium/Edge binary exists, verify 401 rejection & dist/app.html under nonce-CSP
  const browser = discoverLocalCdpBrowser();
  if (browser.found) {
    const server401 = http.createServer((_req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    });
    await new Promise((resolve) => server401.listen(0, '127.0.0.1', resolve));
    try {
      const port = server401.address().port;
      const unauthRes = await runCdpVisualGate({
        url: `http://127.0.0.1:${port}/`,
        matrixMode: 'quick',
        timeoutMs: 15000,
      });
      assert.equal(unauthRes.ok, false);
      assert.equal(unauthRes.status, 'FAIL');
      assert.match(String(unauthRes.error || ''), /CDP_TARGET_UNAUTHORIZED/);
    } finally {
      server401.closeAllConnections?.();
      server401.closeIdleConnections?.();
      await new Promise((resolve) => server401.close(resolve));
    }

    const distAppPath = path.join(REPO_ROOT, 'control-center', 'dist', 'app.html');
    const distHtml = await fs.readFile(distAppPath, 'utf8');
    const appGate = await runCdpVisualGate({
      html: distHtml,
      matrixMode: 'quick',
      surfaceMode: 'operate',
      allowScripts: true,
      timeoutMs: 20000,
    });
    assert.notEqual(appGate.error, 'HTML_SNIPPET_TOO_LARGE', 'dist/app.html must not hit HTML_SNIPPET_TOO_LARGE');
    assert.ok(Array.isArray(appGate.widthReports) && appGate.widthReports.length > 0, `expected widthReports from real CDP run, got: ${JSON.stringify(appGate)}`);
    assert.equal(appGate.tokenAudit.executed, true);

    // Codex P1 regression: default allowScripts=false must NOT execute <script> in untrusted HTML snippets
    const xssSnippet = '<!doctype html><html lang="ru"><head><style>body{margin:0}</style></head><body><h1>Safe</h1><button type="button">OK</button><div style="width:40px;height:40px"></div><script>document.body.innerHTML="<h1>lorem ipsum</h1>";</script></body></html>';
    const safeCheck = await runCdpVisualGate({
      html: xssSnippet,
      matrixMode: 'quick',
      timeoutMs: 15000,
    });
    assert.equal(safeCheck.tokenAudit.executed, true);
    assert.ok(Array.isArray(safeCheck.widthReports) && safeCheck.widthReports.length > 0);
    assert.equal(safeCheck.blockers.some((b) => b.id === 'VG2-PLACEHOLDER'), false, 'default allowScripts=false must block inline script execution');

    // Explicitly opting into allowScripts=true runs the script under nonce-CSP
    const activeCheck = await runCdpVisualGate({
      html: xssSnippet,
      matrixMode: 'quick',
      allowScripts: true,
      timeoutMs: 15000,
    });
    assert.equal(activeCheck.blockers.some((b) => b.id === 'VG2-PLACEHOLDER'), true, 'explicit allowScripts=true must execute nonce-stamped script');
  }
});

test('T-605 A11y: incremental renderToasts, focus target descriptor, modal guards, and native button cards', async () => {
  // Minimal DOM mock for incremental toast rendering
  const children = [];
  const stackEl = {
    get children() { return children; },
    appendChild(node) { children.push(node); },
    replaceChildren() { throw new Error('renderToasts must not call replaceChildren'); },
  };
  const prevDocument = globalThis.document;
  globalThis.document = {
    body: { tagName: 'BODY' },
    getElementById: (id) => (id === 'toast-stack' ? stackEl : null),
    createElement: (tag) => {
      const attrs = new Map();
      const node = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        dataset: {},
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) || ''; },
        remove() {
          const idx = children.indexOf(node);
          if (idx >= 0) children.splice(idx, 1);
        },
      };
      return node;
    },
  };
  try {
    renderToasts({ toasts: [{ id: 't1', message: 'First', kind: 'ok' }] });
    assert.equal(children.length, 1);
    const firstRef = children[0];

    renderToasts({ toasts: [{ id: 't1', message: 'First', kind: 'ok' }, { id: 't2', message: 'Second', kind: 'warn' }] });
    assert.equal(children.length, 2);
    assert.equal(children[0], firstRef, 'existing toast DOM node must be preserved');
    assert.equal(children[1].textContent, 'Second');

    renderToasts({ toasts: [{ id: 't2', message: 'Second', kind: 'warn' }] });
    assert.equal(children.length, 1);
    assert.equal(children[0].textContent, 'Second');
  } finally {
    globalThis.document = prevDocument;
  }

  // describeFocusTarget skips data-action (not 'action') and preserves other data-* attrs
  const fakeBtn = {
    id: '',
    tagName: 'BUTTON',
    dataset: { action: 'switch-tab', tab: 'usage-economics' },
    attributes: [
      { name: 'data-action', value: 'switch-tab' },
      { name: 'data-tab', value: 'usage-economics' },
    ],
    getAttribute(name) {
      if (name === 'data-action') return 'switch-tab';
      if (name === 'data-tab') return 'usage-economics';
      return '';
    },
    closest() { return null; },
  };
  const desc = describeFocusTarget(fakeBtn);
  assert.equal(desc.action, 'switch-tab');
  assert.equal(desc.attrs['data-action'], undefined, 'data-action must not duplicate into attrs');
  assert.equal(desc.attrs['data-tab'], 'usage-economics');

  const otherBtn = {
    tagName: 'BUTTON',
    getAttribute: (n) => (n === 'data-tab' ? 'fleet-models' : ''),
  };
  const prevDoc2 = globalThis.document;
  globalThis.document = {
    body: {},
    getElementById: () => null,
    querySelectorAll: (sel) => (sel.includes('switch-tab') ? [otherBtn, fakeBtn] : []),
  };
  try {
    assert.equal(resolveFocusTarget(desc), fakeBtn);
  } finally {
    globalThis.document = prevDoc2;
  }

  // hasOpenFormModal includes confirmModal & artifactModal
  assert.equal(hasOpenFormModal({ confirmModal: { title: 'x' } }), true);
  assert.equal(hasOpenFormModal({ artifactModal: { title: 'y' } }), true);
  assert.equal(hasOpenFormModal({}), false);

  // Source assertions for native button cards, stepper ARIA, and app.mjs modal/focus/inert guards
  const opsSrc = await fs.readFile(path.join(REPO_ROOT, 'control-center', 'src', 'ui', 'views', 'operations-views.mjs'), 'utf8');
  const delSrc = await fs.readFile(path.join(REPO_ROOT, 'control-center', 'src', 'ui', 'views', 'delivery-views.mjs'), 'utf8');
  const cpSrc = await fs.readFile(path.join(REPO_ROOT, 'control-center', 'src', 'ui', 'views', 'create-project-view.mjs'), 'utf8');
  const appSrc = await fs.readFile(path.join(REPO_ROOT, 'control-center', 'src', 'ui', 'app.mjs'), 'utf8');

  assert.equal(opsSrc.includes('<div class="kpi-card interactive"'), false, 'operations-views must not use clickable div KPI cards');
  assert.equal(opsSrc.includes('<div class="kpi-card interactive '), false, 'operations-views must not use clickable div period KPI cards');
  assert.equal(opsSrc.includes('<button type="button" class="kpi-card interactive"'), true);
  assert.equal(delSrc.includes('<div class="kanban-card"'), false, 'delivery-views must not use clickable div kanban cards');
  assert.equal(delSrc.includes('<button type="button" class="kanban-card"'), true);
  assert.equal(cpSrc.includes('class="df-wiz-stepper" role="tablist"'), false, 'wizard stepper must not use role="tablist"');
  assert.equal(cpSrc.includes('aria-current="step"'), true);
  assert.equal(appSrc.includes('hasOpenFormModal()'), false, 'app.mjs background guards must use hasOpenModal()');
  assert.equal(appSrc.includes('close-drawer-backdrop'), true);
});

test('T-605 regression: System32 whoami/icacls pinning survives MSYS PATH prefix and design-system stays standalone', async (t) => {
  const dsFiles = [
    'creative-studio-runner.mjs',
    'dna-compiler.mjs',
    'portfolio-registry.mjs',
    'registry-templates.mjs',
    'video-shotcraft-runner.mjs',
  ];
  for (const name of dsFiles) {
    const src = await fs.readFile(path.join(REPO_ROOT, 'control-center', 'design-system', name), 'utf8');
    assert.equal(src.includes("from './ntfs-acl.mjs'"), true, `${name} must import standalone ./ntfs-acl.mjs`);
    assert.equal(src.includes('../src/core/win-safe-io.mjs'), false, `${name} must not depend on ../src/core/win-safe-io.mjs`);
  }

  if (process.platform === 'win32') {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t605-path-'));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));
    const target = path.join(tmp, 'acl-check.json');
    await fs.writeFile(target, '{"ok":true}\n', 'utf8');
    const gitUsrBin = 'C:\\Program Files\\Git\\usr\\bin';
    const env = { ...process.env, PATH: `${gitUsrBin};${process.env.PATH || ''}` };
    const winSafeModUrl = new URL('../src/core/win-safe-io.mjs', import.meta.url).href;
    const dsAclModUrl = new URL('../design-system/ntfs-acl.mjs', import.meta.url).href;
    const script = [
      `import { hardenNtfsDaclSync as h1 } from ${JSON.stringify(winSafeModUrl)};`,
      `import { hardenNtfsDaclSync as h2 } from ${JSON.stringify(dsAclModUrl)};`,
      `const r1 = h1(${JSON.stringify(target)});`,
      `const r2 = h2(${JSON.stringify(target)});`,
      'if (!r1.ok || !r2.ok) process.exit(2);',
    ].join(' ');
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, windowsHide: true, stdio: 'pipe' });
  }
});
