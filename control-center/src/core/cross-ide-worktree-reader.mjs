import fs from 'node:fs/promises';
import { resolveScopedPath } from './redaction.mjs';

/**
 * Read-only Node source reader for Cross-IDE Manual Handoff M1 (CEM-001/CEM-008).
 * Reads only registered worktree paths via resolveScopedPath and explicit in-memory fragments.
 * @param {Map<string, string>} worktreePathsById
 * @param {Map<string, string>} [fragmentsByKey]
 */
export function createWorktreeSourceReader(worktreePathsById, fragmentsByKey = new Map()) {
  if (!(worktreePathsById instanceof Map)) {
    throw new Error('INVALID_WORKTREE_MAP');
  }

  return async function readRegisteredSource(binding, source) {
    if (!binding || !source || typeof source !== 'object') {
      throw new Error('SOURCE_UNAVAILABLE');
    }

    if (source.type === 'fragment') {
      const key = `${binding.projectId}:${binding.worktreeId}:${source.fragmentId}@${source.revision}`;
      if (fragmentsByKey.has(key)) {
        const content = String(fragmentsByKey.get(key));
        return { content, bytes: Buffer.from(content, 'utf8') };
      }
      if (typeof source.content === 'string') {
        return { content: source.content, bytes: Buffer.from(source.content, 'utf8') };
      }
      throw new Error('SOURCE_UNAVAILABLE');
    }

    if (source.type === 'repo_file') {
      const worktreeRoot = worktreePathsById.get(binding.worktreeId);
      if (!worktreeRoot || typeof worktreeRoot !== 'string') {
        throw new Error('SOURCE_UNAVAILABLE');
      }
      const fullPath = resolveScopedPath(worktreeRoot, source.relPath);
      const rawBytes = await fs.readFile(fullPath);
      const rawText = rawBytes.toString('utf8');

      if (source.startLine === null || source.startLine === undefined) {
        return { content: rawText, bytes: rawBytes };
      }

      const lines = rawText.split('\n');
      if (source.startLine < 1 || source.endLine > lines.length || source.endLine < source.startLine) {
        throw new Error('SOURCE_UNAVAILABLE');
      }
      const slice = lines.slice(source.startLine - 1, source.endLine).join('\n');
      return { content: slice, bytes: Buffer.from(slice, 'utf8') };
    }

    throw new Error('SOURCE_TYPE_FORBIDDEN');
  };
}
