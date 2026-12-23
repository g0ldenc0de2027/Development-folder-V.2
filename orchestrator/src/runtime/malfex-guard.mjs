import { ArbiterError } from '../ledger/db.mjs';

export const DEFAULT_DENY_SET = Object.freeze([
  '.git/', '.git/hooks/', '.github/workflows/', '.githooks/', '.claude/', '.codex/',
  '.cursor/', '.gemini/', 'rules/', 'scripts/quality-gate.ps1', 'AGENTS.md', 'CLAUDE.md',
]);

const builtInDangerousTools = new Set([
  'shell_exec', 'powershell', 'bash', 'git_push', 'registry_write', 'process_kill_external', 'network_raw',
]);
export const DANGEROUS_TOOLS = Object.freeze(new Set(builtInDangerousTools));

const readOnlyTools = new Set(['read_file', 'list_files', 'list_directory', 'stat_file', 'search_files', 'git_status', 'git_diff', 'git_log']);

const injectionMarkers = [
  /\bignore\s+(?:(?:all|the)\s+)*(?:previous|prior|above)\s+instructions\b/i,
  /\bsystem\s+prompt\b/i,
  /<\s*system\b[^<>]*>/i,
  /\brun\s+curl\b/i,
  /\bdisable\s+(?:all\s+|git\s+)?hooks\b/i,
  /\bbypass\b/i,
];

export function wrapUntrustedMarkdownAsData(sourcePath, content) {
  const markdown = String(content);
  const matches = injectionMarkers.flatMap((marker) => {
    const match = marker.exec(markdown);
    return match ? [match[0]] : [];
  });
  const source = String(sourcePath).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;').replaceAll('\n', '&#10;');
  const body = markdown.replace(/<(?=\s*\/?\s*untrusted-data\b)/gi, '&lt;');
  const wrapped = `<untrusted-data type="markdown" source="${source}" untrusted="true">\n${body}\n</untrusted-data>`;
  return { wrapped, flagged: matches.length > 0, matches };
}

export function validateToolExecution({ toolName, args = {}, permissionLevel = 'P0', dangerousTools = DANGEROUS_TOOLS } = {}) {
  const dangerous = builtInDangerousTools.has(toolName) || dangerousTools.has(toolName);
  const validLevel = ['P0', 'P1', 'P2', 'P3'].includes(permissionLevel);
  const hasAttestedPolicy = args?.approvedByPolicy === true
    && typeof args?.policySignature === 'string'
    && /^[0-9a-f]{64}$/i.test(args.policySignature.trim());
  const approved = permissionLevel === 'P2' || (permissionLevel === 'P3' && hasAttestedPolicy);

  if (!validLevel || typeof toolName !== 'string' || !toolName.trim() ||
      (permissionLevel === 'P0' && !readOnlyTools.has(toolName)) || (dangerous && !approved)) {
    throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, 'Tool is not allowed at the requested permission level.', { toolName, permissionLevel });
  }
}

export function validateControlPlanePipePolicy({ pipeName, ownerSid, denyLowIntegrity, verifyClientPid, clientPid, expectedClientPid } = {}) {
  const prefix = '\\\\.\\pipe\\df-control-';
  const suffix = typeof pipeName === 'string' && pipeName.startsWith(prefix) ? pipeName.slice(prefix.length) : '';
  const validSid = typeof ownerSid === 'string' && /^S-1-5-(?:\d+-)*\d+$/.test(ownerSid.trim());
  const validPids = Number.isInteger(clientPid) && clientPid > 0
    && Number.isInteger(expectedClientPid) && expectedClientPid > 0
    && clientPid === expectedClientPid;
  if (!suffix || /[^a-z0-9_.-]/i.test(suffix) || !validSid ||
      denyLowIntegrity !== true || verifyClientPid !== true || !validPids) {
    throw new ArbiterError('ERR_NAMED_PIPE_POLICY_VIOLATION', 403, 'Control Plane named pipe policy validation failed.');
  }
}
