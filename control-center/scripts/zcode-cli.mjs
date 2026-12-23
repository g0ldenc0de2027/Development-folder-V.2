#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function resolveZCodePaths() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const defaultResources = path.join(localAppData, 'Programs', 'ZCode', 'resources');
  const scriptPath = process.env.ZCODE_CLI_SCRIPT || path.join(defaultResources, 'glm', 'zcode.cjs');
  const builtinCfg = process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE || path.join(defaultResources, 'config', 'provider', 'zcode-builtin.json');
  return { scriptPath, builtinCfg };
}

function stripUnsupportedFlags(args) {
  const cleaned = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--model' || arg === '--reasoning-effort' || arg === '--effort') {
      if (i + 1 < args.length && !String(args[i + 1]).startsWith('-')) {
        i += 1;
      }
      continue;
    }
    if (/^--(?:model|reasoning-effort|effort)=/.test(arg)) {
      continue;
    }
    cleaned.push(arg);
  }
  return cleaned;
}

export function assertNotReparsePoint(targetPath, label) {
  let stat;
  try {
    stat = fs.lstatSync(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`ZCODE_UNSAFE_SYMLINK:${label}:${targetPath}`);
  }
  return stat;
}

export function hardenWindowsSecretPath(targetPath, isDir) {
  if (process.platform !== 'win32') return;
  const escapedTarget = targetPath.replace(/'/g, "''");
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    `$target = '${escapedTarget}'`,
    '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$sys = [Security.Principal.SecurityIdentifier]::new("S-1-5-18")',
    '$adm = [Security.Principal.SecurityIdentifier]::new("S-1-5-32-544")',
    isDir
      ? '$acl = [Security.AccessControl.DirectorySecurity]::new()'
      : '$acl = [Security.AccessControl.FileSecurity]::new()',
    '$acl.SetAccessRuleProtection($true, $false)',
    isDir
      ? '$inh = [Security.AccessControl.InheritanceFlags]"ContainerInherit, ObjectInherit"; $prop = [Security.AccessControl.PropagationFlags]"None"'
      : '',
    isDir
      ? 'foreach ($sid in @($me, $sys, $adm)) { $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::FullControl, $inh, $prop, [Security.AccessControl.AccessControlType]::Allow)) }'
      : 'foreach ($sid in @($me, $sys, $adm)) { $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::FullControl, [Security.AccessControl.AccessControlType]::Allow)) }',
    '$acl.SetOwner($me)',
    isDir
      ? '[IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($target), $acl)'
      : '[IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]::new($target), $acl)',
  ].filter(Boolean).join('; ');
  const proc = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-Command', psScript], {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  if (proc.status !== 0) {
    throw new Error(`ZCODE_ACL_HARDEN_FAILED:${isDir ? 'dir' : 'file'}:${(proc.stderr || proc.stdout || proc.error?.message || '').trim()}`);
  }
}

export function validateExistingSecretFile(secretFile) {
  const stat = assertNotReparsePoint(secretFile, 'credential-secret');
  if (!stat || !stat.isFile()) {
    throw new Error(`ZCODE_INVALID_CREDENTIAL_SECRET:NOT_REGULAR_FILE:${secretFile}`);
  }
  const content = fs.readFileSync(secretFile, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(content)) {
    throw new Error(`ZCODE_INVALID_CREDENTIAL_SECRET:BAD_FORMAT:${secretFile}`);
  }
}

export function ensureCliCredentialStore(env) {
  const dataBaseDir = env.ZCODE_DATA_BASE_DIR?.trim() || path.join(os.homedir(), '.zcode-cli-data');
  env.ZCODE_DATA_BASE_DIR = dataBaseDir;

  if (!env.ZCODE_CREDENTIAL_SECRET && !env.ZCODE_CREDENTIAL_SECRET_FILE) {
    assertNotReparsePoint(dataBaseDir, 'dataBaseDir');
    const secretDir = path.join(dataBaseDir, '.zcode', 'v2');
    const secretFile = path.join(secretDir, 'credential-secret');
    assertNotReparsePoint(secretDir, 'secretDir');
    if (!fs.existsSync(secretDir)) {
      fs.mkdirSync(secretDir, { recursive: true, mode: 0o700 });
    }
    hardenWindowsSecretPath(secretDir, true);
    if (process.platform !== 'win32') {
      fs.chmodSync(secretDir, 0o700);
    }

    if (!fs.existsSync(secretFile)) {
      try {
        fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
      }
    }
    validateExistingSecretFile(secretFile);
    hardenWindowsSecretPath(secretFile, false);
    if (process.platform !== 'win32') {
      fs.chmodSync(secretFile, 0o600);
    }
    env.ZCODE_CREDENTIAL_SECRET_FILE = secretFile;
  }
}

const isMainEntry = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainEntry) {
  const { scriptPath, builtinCfg } = resolveZCodePaths();
  if (!fs.existsSync(scriptPath)) {
    console.error(`ZCode CLI entrypoint not found: ${scriptPath}`);
    process.exit(1);
  }

  const env = { ...process.env };
  if (fs.existsSync(builtinCfg)) {
    env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtinCfg;
    env.ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE = builtinCfg;
  }
  ensureCliCredentialStore(env);

  const forwardedArgs = stripUnsupportedFlags(process.argv.slice(2));
  const result = spawnSync(process.execPath, [scriptPath, ...forwardedArgs], {
    stdio: 'inherit',
    env,
    windowsHide: true,
  });

  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(typeof result.status === 'number' ? result.status : 0);
}
