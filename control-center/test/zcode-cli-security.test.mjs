import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureCliCredentialStore, validateExistingSecretFile } from '../scripts/zcode-cli.mjs';

test('zcode-cli ensureCliCredentialStore creates valid 64-hex secret with strict OS permissions', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'df-zcode-sec-'));
  try {
    const env = { ZCODE_DATA_BASE_DIR: tmpRoot };
    ensureCliCredentialStore(env);
    const secretFile = env.ZCODE_CREDENTIAL_SECRET_FILE;
    assert.ok(secretFile && fs.existsSync(secretFile));
    const secret = fs.readFileSync(secretFile, 'utf8').trim();
    assert.match(secret, /^[0-9a-f]{64}$/);
    validateExistingSecretFile(secretFile);

    if (process.platform === 'win32') {
      const secretDir = path.dirname(secretFile);
      const checkScript = [
        '$ErrorActionPreference = "Stop"',
        `$d = '${secretDir.replace(/'/g, "''")}'`,
        `$f = '${secretFile.replace(/'/g, "''")}'`,
        '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
        '$allow = @($me, "S-1-5-18", "S-1-5-32-544")',
        '$cd = [IO.FileSystemAclExtensions]::GetAccessControl([IO.DirectoryInfo]::new($d))',
        '$cf = [IO.FileSystemAclExtensions]::GetAccessControl([IO.FileInfo]::new($f))',
        '$badD = @($cd.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.IsInherited -or $_.IdentityReference.Value -notin $allow }).Count',
        '$badF = @($cf.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.IsInherited -or $_.IdentityReference.Value -notin $allow }).Count',
        'Write-Output (ConvertTo-Json @{ dirProtected = $cd.AreAccessRulesProtected; fileProtected = $cf.AreAccessRulesProtected; badD = $badD; badF = $badF } -Compress)',
      ].join('; ');
      const proc = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-Command', checkScript], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
      assert.equal(proc.status, 0, proc.stderr || proc.stdout);
      const acl = JSON.parse(proc.stdout.trim());
      assert.equal(acl.dirProtected, true, 'secretDir DACL must disable inheritance');
      assert.equal(acl.fileProtected, true, 'secretFile DACL must disable inheritance');
      assert.equal(acl.badD, 0, 'secretDir must not grant inherited or foreign SID access');
      assert.equal(acl.badF, 0, 'secretFile must not grant inherited or foreign SID access');
    } else {
      const mode = fs.statSync(secretFile).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('zcode-cli rejects truncated or non-hex pre-existing credential-secret fail-closed', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'df-zcode-bad-'));
  try {
    const secretDir = path.join(tmpRoot, '.zcode', 'v2');
    fs.mkdirSync(secretDir, { recursive: true });
    const secretFile = path.join(secretDir, 'credential-secret');
    fs.writeFileSync(secretFile, 'not-a-valid-hex-secret', 'utf8');
    assert.throws(
      () => ensureCliCredentialStore({ ZCODE_DATA_BASE_DIR: tmpRoot }),
      /ZCODE_INVALID_CREDENTIAL_SECRET:BAD_FORMAT/,
    );
    fs.writeFileSync(secretFile, 'a', 'utf8');
    assert.throws(
      () => ensureCliCredentialStore({ ZCODE_DATA_BASE_DIR: tmpRoot }),
      /ZCODE_INVALID_CREDENTIAL_SECRET:BAD_FORMAT/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('zcode-cli rejects symlink/junction secretDir fail-closed', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'df-zcode-sym-'));
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-zcode-tgt-'));
  try {
    const parent = path.join(tmpRoot, '.zcode');
    fs.mkdirSync(parent, { recursive: true });
    const linkDir = path.join(parent, 'v2');
    fs.symlinkSync(targetDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(
      () => ensureCliCredentialStore({ ZCODE_DATA_BASE_DIR: tmpRoot }),
      /ZCODE_UNSAFE_SYMLINK:secretDir/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
});
