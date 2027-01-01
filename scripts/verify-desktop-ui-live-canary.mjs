#!/usr/bin/env node
/**
 * DF Zero-Recurrence v4 — Desktop + UI Live Canary (`scripts/verify-desktop-ui-live-canary.mjs`).
 *
 * Boots a real `desktop/src/main.mjs` HTTP server on `127.0.0.1:0` with the built UI bundle and runs:
 *   1. unauth_rejected (GET / without auth -> 401)
 *   2. host_header_rejected (evil Host header -> 403 INVALID_HOST_HEADER)
 *   3. auth_launch_handshake (single-use /auth/launch -> 303 + HttpOnly/SameSite=Strict cookie; replay -> 401)
 *   4. csrf_enforcement (cookie POST without X-DF-CSRF -> 403; with X-DF-CSRF -> 200)
 *   5. csp_no_unsafe_inline_script (GET / Content-Security-Policy has script-src 'nonce-...' and no 'unsafe-inline')
 *   6. df_studio_mcp_action_with_params (real registry.invokeTool call — catches IMP-0339!)
 *   7. desktop_ui_tools_zero_not_allowed (live /api/ui/tool — catches IMP-0358!)
 *
 * Known Phase 2 defects (`IMP-0339`, `IMP-0358`) are waived ONLY when `--debt-register` contains matching entries.
 * In `--strict` mode, ANY reproduced defect exits non-zero (Red proof).
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const opts = {
    repoRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
    debtRegister: '',
    strict: false,
    json: false,
    selfTest: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--self-test') opts.selfTest = true;
    else if (a === '--strict') opts.strict = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--repo-root' && argv[i + 1]) { opts.repoRoot = path.resolve(argv[i + 1]); i += 1; }
    else if (a === '--debt-register' && argv[i + 1]) { opts.debtRegister = path.resolve(argv[i + 1]); i += 1; }
    else throw new Error(`UNKNOWN_ARG:${a}`);
  }
  return opts;
}

function loadCanaryDebt(debtRegisterPath) {
  const map = new Map();
  if (!debtRegisterPath || !fs.existsSync(debtRegisterPath)) return map;
  try {
    const raw = JSON.parse(fs.readFileSync(debtRegisterPath, 'utf8'));
    for (const e of (Array.isArray(raw?.entries) ? raw.entries : [])) {
      if (e?.ruleId === 'CANARY-DESKTOP' && e?.code) {
        map.set(e.code, e);
      }
    }
  } catch {
    return map;
  }
  return map;
}

function rawHostRequest(port, hostHeader) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/',
      method: 'GET',
      headers: { Host: hostHeader },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function extractCsrfToken(html) {
  const m = String(html || '').match(/<meta\s+name="df-desktop-csrf"\s+content="([^"]+)"/i)
    || String(html || '').match(/window\.__DF_DESKTOP_CSRF__\s*=\s*"([^"]+)"/)
    || String(html || '').match(/data-df-csrf="([^"]+)"/);
  return m ? m[1] : '';
}

export async function runDesktopUiLiveCanary({
  repoRoot,
  debtRegisterPath = '',
  strict = false,
} = {}) {
  const tmpParent = fs.realpathSync(os.tmpdir());
  const tmpDir = fs.mkdtempSync(path.join(tmpParent, 'df-desk-canary-'));
  const dataRoot = path.join(tmpDir, 'data');
  const wsRoot = path.join(tmpDir, 'workspace');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(wsRoot, { recursive: true });

  const uiBundlePath = path.join(repoRoot, 'control-center', 'dist', 'app.html');
  if (!fs.existsSync(uiBundlePath)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return {
      schema: 'desktop-ui-live-canary/v1',
      status: 'fail',
      error: `UI_BUNDLE_MISSING: ${uiBundlePath}`,
      checks: [],
    };
  }

  const debtMap = strict ? new Map() : loadCanaryDebt(debtRegisterPath);
  const { createDesktopServer } = await import(pathToFileURL(path.join(repoRoot, 'desktop', 'src', 'main.mjs')).href);
  const { createControlCenterContext } = await import(pathToFileURL(path.join(repoRoot, 'control-center', 'src', 'server', 'engine-factory.mjs')).href);

  const checks = [];
  const record = (name, ok, detail = '', debtCode = '') => {
    if (ok) {
      checks.push({ name, status: 'PASS', detail });
      return;
    }
    if (debtCode && debtMap.has(debtCode)) {
      const debt = debtMap.get(debtCode);
      checks.push({ name, status: 'KNOWN_DEBT_REPRODUCED', debtId: debt.id, impId: debt.impId, code: debtCode, detail });
      return;
    }
    checks.push({ name, status: 'FAIL', ...(debtCode ? { code: debtCode } : {}), detail });
  };

  let srv = null;
  try {
    srv = createDesktopServer({ dataRoot, uiBundlePath });
    await srv.listen();
    const base = `http://${srv.host}:${srv.port}`;

    // 1. unauth_rejected
    const unauth = await fetch(`${base}/`);
    record('unauth_rejected', unauth.status === 401, `status=${unauth.status}`);

    // 2. host_header_rejected
    const evilHost = await rawHostRequest(srv.port, 'evil.example:1337');
    let evilErr = '';
    try { evilErr = JSON.parse(evilHost.body)?.error || ''; } catch { evilErr = ''; }
    record('host_header_rejected', evilHost.status === 403 && evilErr === 'INVALID_HOST_HEADER', `status=${evilHost.status} error=${evilErr}`);

    // 3. auth_launch_handshake (single-use code + HttpOnly; SameSite=Strict cookie)
    const launchRes = await fetch(`${base}/auth/launch?code=${encodeURIComponent(srv.launchCode)}`, { redirect: 'manual' });
    const setCookie = launchRes.headers.get('set-cookie') || '';
    const cookiePair = setCookie.split(';')[0] || '';
    const cookieAttrsOk = /HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie);
    const replayRes = await fetch(`${base}/auth/launch?code=${encodeURIComponent(srv.launchCode)}`, { redirect: 'manual' });
    record(
      'auth_launch_handshake',
      launchRes.status === 303 && Boolean(cookiePair) && cookieAttrsOk && replayRes.status === 401,
      `launch=${launchRes.status} replay=${replayRes.status} cookieAttrsOk=${cookieAttrsOk}`,
    );

    // 4. csrf_enforcement & 5. csp_no_unsafe_inline_script
    const uiRes = await fetch(`${base}/`, { headers: { Cookie: cookiePair } });
    const uiHtml = await uiRes.text();
    const csp = uiRes.headers.get('content-security-policy') || '';
    const csrfToken = extractCsrfToken(uiHtml);
    const noCsrf = await fetch(`${base}/api/bridge`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'control:ping' }),
    });
    const withCsrf = await fetch(`${base}/api/bridge`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-DF-CSRF': csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'control:ping' }),
    });
    const pingJson = await withCsrf.json().catch(() => ({}));
    record(
      'csrf_enforcement',
      noCsrf.status === 403 && withCsrf.status === 200 && pingJson?.payload?.pong === true,
      `noCsrf=${noCsrf.status} withCsrf=${withCsrf.status} pong=${pingJson?.payload?.pong}`,
    );

    const scriptSrcMatch = csp.match(/script-src\s+([^;]+)/i);
    const scriptSrc = scriptSrcMatch ? scriptSrcMatch[1] : '';
    const cspOk = uiRes.status === 200 && /'nonce-[^']+'/.test(scriptSrc) && !/'unsafe-inline'/i.test(scriptSrc);
    record('csp_no_unsafe_inline_script', cspOk, `script-src=${scriptSrc || 'MISSING'}`);

    // 6. df_studio_mcp_action_with_params via REAL registry.invokeTool (catches IMP-0339!)
    const ccCtx = createControlCenterContext({
      v2Root: repoRoot,
      devFolderRoot: path.dirname(repoRoot),
      kbRoot: '',
      hubRoot: '',
      dataDir: dataRoot,
    });
    let mcpRes = null;
    let mcpErr = '';
    try {
      mcpRes = await ccCtx.registry.invokeTool(
        'app_df_studio_mcp_action',
        { action: 'invoke_tool', tool: 'project_brief', params: { projectRoot: wsRoot } },
        ccCtx,
      );
    } catch (err) {
      mcpErr = String(err?.message || err);
    }
    const mcpPassed = !mcpErr && Boolean(mcpRes) && mcpRes.ok === true;
    const mcpExactSchemaDebt = /INVALID_TOOL_ARGS:app_df_studio_mcp_action:UNKNOWN_PROPERTY:params\./.test(mcpErr);
    record(
      'df_studio_mcp_action_with_params',
      mcpPassed,
      mcpPassed ? 'ok' : (mcpErr || `unexpected_result:${JSON.stringify(mcpRes).slice(0, 100)}`),
      mcpExactSchemaDebt ? 'CANARY_MCP_PARAMS_ADDITIONAL_PROPS' : '',
    );

    // 7a. desktop_allowed_dashboard_ok (NO waiver!)
    const dashRes = await fetch(`${base}/api/ui/tool`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'app_get_dashboard', arguments: {} }),
    });
    const dashJson = await dashRes.json().catch(() => null);
    const dashOk = dashRes.status === 200 && dashJson?.ok === true;
    record('desktop_allowed_dashboard_ok', dashOk, `status=${dashRes.status} ok=${dashJson?.ok}`);

    // 7b. desktop_factory_tool_parity (waives ONLY exact 403 DESKTOP_TOOL_NOT_ALLOWED:app_factory_action)
    const factoryRes = await fetch(`${base}/api/ui/tool`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'app_factory_action', arguments: { action: 'list_profiles' } }),
    });
    const factoryJson = await factoryRes.json().catch(() => null);
    const factoryOk = factoryRes.status === 200 && factoryJson?.ok === true;
    const factoryExactDebt = factoryRes.status === 403 && /DESKTOP_TOOL_NOT_ALLOWED:app_factory_action/.test(String(factoryJson?.error || ''));
    record(
      'desktop_factory_tool_parity',
      factoryOk,
      `status=${factoryRes.status} error=${factoryJson?.error || 'none'}`,
      factoryExactDebt ? 'CANARY_DESKTOP_TOOL_NOT_ALLOWED:app_factory_action' : '',
    );

    const failed = checks.filter((c) => c.status === 'FAIL');
    const debtHits = checks.filter((c) => c.status === 'KNOWN_DEBT_REPRODUCED');
    return {
      schema: 'desktop-ui-live-canary/v1',
      status: failed.length === 0 ? 'pass' : 'fail',
      strict,
      passedCount: checks.filter((c) => c.status === 'PASS').length,
      knownDebtCount: debtHits.length,
      failedCount: failed.length,
      checks,
    };
  } finally {
    try { await srv?.close(); } catch { /* ignore */ }
    const resolvedTmp = path.resolve(tmpDir);
    if (resolvedTmp.startsWith(tmpParent + path.sep) && path.basename(resolvedTmp).startsWith('df-desk-canary-')) {
      fs.rmSync(resolvedTmp, { recursive: true, force: true });
    }
  }
}

async function runSelfTest() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const strictRes = await runDesktopUiLiveCanary({ repoRoot, strict: true });
  if (strictRes.status === 'pass' && strictRes.failedCount === 0) {
    // Post-Phase 2 state: all probes genuinely pass in strict mode.
    console.log('DESKTOP-UI-LIVE-CANARY-SELFTEST=PASS mode=all_green');
    return;
  }
  const hasHostPass = strictRes.checks.some((c) => c.name === 'host_header_rejected' && c.status === 'PASS');
  const hasCsrfPass = strictRes.checks.some((c) => c.name === 'csrf_enforcement' && c.status === 'PASS');
  const hasAuthPass = strictRes.checks.some((c) => c.name === 'auth_launch_handshake' && c.status === 'PASS');
  const hasCspPass = strictRes.checks.some((c) => c.name === 'csp_no_unsafe_inline_script' && c.status === 'PASS');
  if (!hasHostPass || !hasCsrfPass || !hasAuthPass || !hasCspPass) {
    throw new Error(`DESKTOP_CANARY_SELFTEST_FAIL: core security probes failed: ${JSON.stringify(strictRes.checks)}`);
  }
  console.log(`DESKTOP-UI-LIVE-CANARY-SELFTEST=PASS strictCaught=${strictRes.failedCount} securityProbes=4/4`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.selfTest) {
    await runSelfTest();
    process.exit(0);
  }
  const rep = await runDesktopUiLiveCanary({
    repoRoot: opts.repoRoot,
    debtRegisterPath: opts.debtRegister,
    strict: opts.strict,
  });
  if (opts.json) {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    console.log(`DESKTOP-UI-LIVE-CANARY=${rep.status.toUpperCase()} (strict=${opts.strict}; pass=${rep.passedCount}; knownDebt=${rep.knownDebtCount}; fail=${rep.failedCount})`);
    for (const c of rep.checks) {
      console.log(`  [${c.status}] ${c.name}: ${c.detail}`);
    }
  }
  if (rep.status !== 'pass') {
    process.exit(1);
  }
}
