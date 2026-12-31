import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function runShelfwareAudit(roots = {}) {
  const v2Root = String(roots?.v2Root || '').trim();
  if (!v2Root) {
    return {
      ok: false,
      recoverable: true,
      code: 'V2_ROOT_NOT_CONFIGURED',
      guidance: 'Корень репозитория v2Root не настроен.',
    };
  }
  const scriptPath = path.join(v2Root, 'scripts', 'verify-no-shelfware.mjs');
  try {
    if (fsSync.lstatSync(v2Root).isSymbolicLink()) {
      return { ok: false, recoverable: true, code: 'SHELFWARE_SYMLINK_BLOCKED', guidance: 'v2Root не должен быть symlink/junction.' };
    }
    if (!fsSync.existsSync(scriptPath) || fsSync.lstatSync(scriptPath).isSymbolicLink()) {
      return {
        ok: false,
        recoverable: true,
        code: 'SHELFWARE_SCANNER_MISSING',
        guidance: 'Скрипт scripts/verify-no-shelfware.mjs не найден в активном репозитории.',
      };
    }
  } catch {
    return {
      ok: false,
      recoverable: true,
      code: 'SHELFWARE_SCANNER_MISSING',
      guidance: 'Не удалось проверить scripts/verify-no-shelfware.mjs.',
    };
  }
  const baselinePath = path.join(v2Root, 'config', 'shelfware-baseline.json');
  const args = [scriptPath, '--repo-root', v2Root, '--mode', 'shadow', '--json'];
  if (fsSync.existsSync(baselinePath)) {
    args.push('--baseline', baselinePath);
  }
  try {
    const { stdout } = await execFileAsync(process.execPath, args, {
      cwd: v2Root,
      timeout: 15000,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1' },
    });
    const report = JSON.parse(String(stdout || '{}'));
    return { ok: true, ...report, repoRoot: undefined };
  } catch (err) {
    return {
      ok: false,
      recoverable: true,
      code: 'SHELFWARE_AUDIT_FAILED',
      guidance: String(err?.message || 'Ошибка запуска сканера No-Shelfware.').slice(0, 300),
    };
  }
}
