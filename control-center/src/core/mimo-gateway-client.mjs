import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

export function resolveMimoGatewayCmd({ gatewayCmdOverride = '' } = {}) {
  if (gatewayCmdOverride) return gatewayCmdOverride;
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Xiaomi MiMo AI', 'bin', 'mimo-agent-gateway.cmd');
}

function extractTextAndData(result) {
  const parts = Array.isArray(result?.content) ? result.content : [];
  const textParts = parts
    .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text);
  const rawText = textParts.join('\n').trim();
  let data = null;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = null;
    }
  }
  return { rawText, data };
}

export async function callMimoGatewayTool({
  toolName,
  args = {},
  timeoutMs = 15000,
  gatewayCmdOverride = '',
  nodeScriptOverride = '',
} = {}) {
  if (!toolName || typeof toolName !== 'string') {
    return { ok: false, error: 'toolName is required' };
  }

  const gatewayCmd = resolveMimoGatewayCmd({ gatewayCmdOverride });
  const command = nodeScriptOverride
    ? process.execPath
    : (process.platform === 'win32' ? 'cmd.exe' : gatewayCmd);
  const spawnArgs = nodeScriptOverride
    ? [nodeScriptOverride]
    : (process.platform === 'win32' ? ['/c', gatewayCmd] : []);

  const child = spawn(command, spawnArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  let nextId = 1;
  const pending = new Map();

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => {
    stderrBuf += chunk;
  });

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk) => {
    stdoutBuf += chunk;
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        entry.resolve(msg);
      }
    }
  });

  const rpc = (method, params = {}, stepTimeoutMs = timeoutMs) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout after ${stepTimeoutMs}ms waiting for ${method}`));
    }, Math.max(500, Number(stepTimeoutMs) || 15000));
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(err);
    }
  });

  child.on('error', (err) => {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id);
      entry.reject(err);
    }
  });

  child.on('close', (code) => {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id);
      entry.reject(new Error(`Gateway closed prematurely (exit=${code})${stderrBuf ? `: ${stderrBuf.trim().slice(0, 300)}` : ''}`));
    }
  });

  try {
    const initTimeout = Math.min(Math.max(5000, Number(timeoutMs) || 15000), 15000);
    const initResp = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'df-control-center-mimo-gateway', version: '1.0.0' },
    }, initTimeout);
    if (initResp?.error) {
      return { ok: false, tool: toolName, error: initResp.error.message || JSON.stringify(initResp.error) };
    }
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const callResp = await rpc('tools/call', { name: toolName, arguments: args }, timeoutMs);
    if (callResp?.error) {
      return { ok: false, tool: toolName, error: callResp.error.message || JSON.stringify(callResp.error) };
    }
    const result = callResp?.result || {};
    const { rawText, data } = extractTextAndData(result);
    if (result.isError) {
      return {
        ok: false,
        tool: toolName,
        error: data?.error || rawText || 'Gateway returned isError=true',
        data,
        rawText,
      };
    }
    if (data && data.ok === false) {
      return {
        ok: false,
        tool: toolName,
        error: data.error || data.message || 'Gateway tool returned ok=false',
        data,
        rawText,
      };
    }
    return {
      ok: true,
      tool: toolName,
      data,
      rawText,
    };
  } catch (err) {
    return {
      ok: false,
      tool: toolName,
      error: err?.message || String(err),
      stderr: stderrBuf ? stderrBuf.trim().slice(0, 300) : '',
    };
  } finally {
    try { child.stdin?.end(); } catch {}
    try { child.kill(); } catch {}
  }
}

export async function listMimoDesktopContacts(opts = {}) {
  return callMimoGatewayTool({
    toolName: 'contacts',
    args: {},
    timeoutMs: opts.timeoutMs ?? 15000,
    gatewayCmdOverride: opts.gatewayCmdOverride || '',
    nodeScriptOverride: opts.nodeScriptOverride || '',
  });
}

export async function talkToMimoDesktopSession({
  message,
  contact = '',
  contactId = '',
  mode = 'sync',
  requestId = '',
  timeoutMs = 135000,
  gatewayCmdOverride = '',
  nodeScriptOverride = '',
} = {}) {
  const args = {
    message: String(message || ''),
    mode: mode === 'async' ? 'async' : 'sync',
  };
  if (contact) args.contact = String(contact);
  if (contactId) args.contact_id = String(contactId);
  if (requestId) args.request_id = String(requestId);
  return callMimoGatewayTool({
    toolName: 'talk_to_session',
    args,
    timeoutMs,
    gatewayCmdOverride,
    nodeScriptOverride,
  });
}

export async function getMimoDesktopSessionReply({
  requestId,
  timeoutMs = 15000,
  gatewayCmdOverride = '',
  nodeScriptOverride = '',
} = {}) {
  return callMimoGatewayTool({
    toolName: 'get_session_reply',
    args: { request_id: String(requestId || '') },
    timeoutMs,
    gatewayCmdOverride,
    nodeScriptOverride,
  });
}

export async function reportMimoDesktopEvent({
  source = 'df-control-center',
  type,
  subject,
  summary,
  timeoutMs = 15000,
  gatewayCmdOverride = '',
  nodeScriptOverride = '',
} = {}) {
  return callMimoGatewayTool({
    toolName: 'report_event',
    args: {
      source: String(source || 'df-control-center'),
      type: String(type || ''),
      subject: String(subject || ''),
      summary: String(summary || ''),
    },
    timeoutMs,
    gatewayCmdOverride,
    nodeScriptOverride,
  });
}
