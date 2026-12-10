import fs from 'node:fs/promises';
import path from 'node:path';
import { discoverDeclarativeProvider } from './declarative.mjs';

export async function discoverZedCatalog(spec, { zedProgramsOverride } = {}) {
  const adapter = await discoverDeclarativeProvider(spec);
  if (adapter.installed) return adapter;

  const localAppData = process.env.LOCALAPPDATA || '';
  const programs = zedProgramsOverride ?? (
    process.platform === 'win32' && /^[a-z]:[\\/]/i.test(localAppData)
      ? path.join(localAppData, 'Programs')
      : ''
  );
  if (!path.isAbsolute(programs)) return adapter;

  // The Windows installer puts the CLI shim under bin even without the PATH task.
  const binary = 'zed.exe';
  const stat = await fs.lstat(path.join(programs, 'Zed', 'bin', binary)).catch(() => null);
  if (!stat?.isFile()) return adapter;

  return {
    ...adapter,
    installed: true,
    cliVersion: 'Installed (outside PATH)',
    detectedBinary: binary,
  };
}
