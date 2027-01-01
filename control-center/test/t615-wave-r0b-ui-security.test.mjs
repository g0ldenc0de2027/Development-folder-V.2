import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { APP_MODAL_KEYS, closeTransientAppModals } from '../src/ui/app-helpers.mjs';
import { registerAppClickHandler } from '../src/ui/views/app-click-handler.mjs';
import { handleAppClickMiscAction } from '../src/ui/views/app-click-misc.mjs';

const CC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('T-615 DF-UI01: destructive actions require confirmModal before invoking backend tools', async () => {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const calls = [];
  const state = {
    selectedManifest: 'wave-r0b.json',
    confirmModal: null,
  };
  const fakeElMap = {
    'runner-repo-slug': { value: 'owner/repo' },
  };
  globalThis.document = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    getElementById(id) { return fakeElMap[id] || null; },
  };
  try {
    const transport = {
      async callTool(name, args) {
        calls.push({ name, args });
        return { ok: true };
      },
    };
    const noop = () => {};
    registerAppClickHandler({
      crossIdeSession: null,
      transport,
      applyThemeMode: noop,
      state,
      addToast: noop,
      getViewerPort: () => 8765,
      setActiveTab: noop,
      setActiveGroup: noop,
      ensureAnalyticsHydrated: noop,
      refreshDashboard: async () => {},
      render: noop,
      syncCardFreeModelHighlight: noop,
      readProviderForm: () => ({}),
      openCmdPalette: noop,
      todoSubmitBusy: false,
      lastNotesSave: 0,
      callTodo: async () => ({}),
      stopPomodoroInterval: noop,
      startPomodoroInterval: noop,
      addLocalIsoOffsetDays: () => '',
      closeCmdPalette: noop,
    });
    const onClick = listeners.get('click');
    assert.equal(typeof onClick, 'function');

    const makeEv = (dataset) => {
      const btn = {
        dataset,
        classList: { contains: () => false },
        closest: () => null,
      };
      return {
        target: {
          closest: (sel) => (sel === '[data-action]' ? btn : null),
        },
      };
    };

    for (const [dataset, expectedTool] of [
      [{ action: 'run-wave' }, 'app_wave_action'],
      [{ action: 'stop-job', job: 'job-123' }, 'app_wave_action'],
      [{ action: 'runner-drain' }, 'app_self_hosted_runner_action'],
    ]) {
      state.confirmModal = null;
      const before = calls.length;
      await onClick(makeEv(dataset));
      assert.ok(state.confirmModal && typeof state.confirmModal.onConfirm === 'function', `${dataset.action} must open confirmModal`);
      assert.equal(calls.length, before, `${dataset.action} must not call tool before confirmation`);
      await state.confirmModal.onConfirm();
      assert.equal(calls.length, before + 1);
      assert.equal(calls[calls.length - 1].name, expectedTool);
    }

    state.confirmModal = null;
    const beforeMisc = calls.length;
    await handleAppClickMiscAction(
      'remove-provider',
      { dataset: { provider: 'demo-prov' }, classList: { contains: () => false } },
      null,
      { state, transport, refreshDashboard: async () => {}, render: noop, addToast: noop },
    );
    assert.ok(state.confirmModal && typeof state.confirmModal.onConfirm === 'function', 'remove-provider must open confirmModal');
    assert.equal(calls.length, beforeMisc, 'remove-provider must not call tool before confirmation');
    await state.confirmModal.onConfirm();
    assert.equal(calls.length, beforeMisc + 1);
    assert.equal(calls[calls.length - 1].name, 'app_remove_provider');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('T-615 DF-UI02: closeTransientAppModals resets every APP_MODAL_KEYS entry and signalsDrawerOpen', () => {
  const state = { cmdPaletteOpen: true, signalsDrawerOpen: true };
  for (const key of APP_MODAL_KEYS) state[key] = key === 'quotaModalProviderId' ? 'codex' : true;
  closeTransientAppModals(state);
  assert.equal(state.cmdPaletteOpen, false);
  assert.equal(state.signalsDrawerOpen, false);
  for (const key of APP_MODAL_KEYS) {
    assert.equal(Boolean(state[key]), false, `Expected modal key ${key} to be closed`);
  }
});

test('T-615 DF-UI04: templates and built bundles use SHA-256 script CSP with zero unsafe-inline', () => {
  for (const tplRel of ['src/ui/template.html', 'src/ui/token-watch-template.html']) {
    const html = fs.readFileSync(path.join(CC_ROOT, tplRel), 'utf8');
    assert.doesNotMatch(html, /script-src[^;]*'unsafe-inline'/i, `${tplRel} must not allow unsafe-inline script-src`);
    assert.match(html, /script-src\s+'sha256-__INLINE_JS_SHA256__'/i, `${tplRel} must use SHA-256 placeholder`);
  }

  for (const distRel of ['dist/app.html', 'dist/token-watch.html']) {
    const abs = path.join(CC_ROOT, distRel);
    if (!fs.existsSync(abs)) continue;
    const html = fs.readFileSync(abs, 'utf8');
    assert.doesNotMatch(html, /script-src[^;]*'unsafe-inline'/i, `${distRel} must not allow unsafe-inline script-src`);
    assert.equal(html.includes('__INLINE_JS_SHA256__'), false, `${distRel} must resolve SHA-256 placeholder`);
    const hashMatch = html.match(/script-src\s+'sha256-([^']+)'/i);
    assert.ok(hashMatch, `${distRel} must declare script-src 'sha256-...'`);
    const scriptMatch = html.match(/<script type="module">([\s\S]*?)<\/script>/i);
    assert.ok(scriptMatch, `${distRel} must contain inline module script`);
    const actualHash = crypto.createHash('sha256').update(scriptMatch[1], 'utf8').digest('base64');
    assert.equal(hashMatch[1], actualHash, `${distRel} CSP SHA-256 must match exact inline script body`);
  }
});

test('T-615 DF-UI03: app.mjs gates canCreateProject on both app_workspace_action and app_factory_action', () => {
  const appSrc = fs.readFileSync(path.join(CC_ROOT, 'src/ui/app.mjs'), 'utf8');
  assert.match(appSrc, /const canCreateProject = !isLimitedDesktop \|\|.*app_workspace_action.*app_factory_action/);
});
