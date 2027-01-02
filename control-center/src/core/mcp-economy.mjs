import { createHash } from 'node:crypto';

/**
 * Pure L1a MCP Economy engine (Wave 1 / T-586; DF-TOK-11, DF-TOK-12, DF-TOK-13).
 * - Progressive catalog loading (HOT_TOOL_NAMES first)
 * - Compact ?brief tool descriptions
 * - Digest-bound base64url cursor pagination
 * - Retained Evidence resource store (df://evidence/<id>) with TTL & LRU bounds
 * Strict pure L1a: only node:crypto allowed, injected clock (nowMs), no global IO.
 */

export const HOT_TOOL_NAMES = Object.freeze(new Set([
  'open_control_center',
  'open_token_watch',
  'get_control_center_status',
  'app_get_dashboard',
  'app_kb_action',
  'app_workspace_action',
  'app_improvement_journal_action',
  'app_todo_action',
  'app_fleet_models_action',
  'app_token_watch_action',
]));

const DEFAULT_PROGRESSIVE_PAGE_SIZE = 16;
const DEFAULT_EVIDENCE_INLINE_THRESHOLD_BYTES = 24 * 1024;
const DEFAULT_EVIDENCE_MAX_ENTRIES = 32;
const DEFAULT_EVIDENCE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_EVIDENCE_SLICE_LIMIT = 8192;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Map([...B64_CHARS].map((c, i) => [c, i]));

function utf8Bytes(text) {
  return UTF8_ENCODER.encode(typeof text === 'string' ? text : String(text ?? ''));
}

function bytesToBase64Url(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (has1) out += B64_CHARS[((b1 & 0x0f) << 2) | (b2 >> 6)];
    if (has2) out += B64_CHARS[b2 & 0x3f];
  }
  return out.replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlToBytes(input) {
  const s = String(input || '').trim();
  if (!s || !/^[A-Za-z0-9_-]+$/.test(s)) {
    throw new Error('INVALID_CURSOR_FORMAT');
  }
  const std = s.replace(/-/g, '+').replace(/_/g, '/');
  const mod = std.length % 4;
  if (mod === 1) throw new Error('INVALID_CURSOR_FORMAT');
  const out = [];
  for (let i = 0; i < std.length; i += 4) {
    const c0 = B64_LOOKUP.get(std[i]);
    const c1 = B64_LOOKUP.get(std[i + 1]);
    const c2 = i + 2 < std.length ? B64_LOOKUP.get(std[i + 2]) : -1;
    const c3 = i + 3 < std.length ? B64_LOOKUP.get(std[i + 3]) : -1;
    if (c0 === undefined || c1 === undefined || c2 === undefined || c3 === undefined) {
      throw new Error('INVALID_CURSOR_FORMAT');
    }
    out.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) out.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    if (c3 >= 0) out.push(((c2 & 0x03) << 6) | c3);
  }
  return new Uint8Array(out);
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item) => stableJson(item)).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
}

export function formatBriefDescription(description, maxLen = 160) {
  const limit = Math.max(24, Math.min(480, Math.floor(Number(maxLen) || 160)));
  const raw = String(description ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) return '';
  const lines = raw
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 2);
  let text = lines.join(' — ');
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const spaceIdx = cut.lastIndexOf(' ');
  const trimmed = spaceIdx > Math.floor(limit * 0.6) ? cut.slice(0, spaceIdx) : cut;
  return trimmed.replace(/[\s,;:\-.]+$/, '') + '…';
}

export function digestCanonicalCatalog(tools = []) {
  const canonical = (Array.isArray(tools) ? tools : [])
    .map((tool) => ({
      name: String(tool?.name || ''),
      inputSchema: tool?.inputSchema ?? null,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return createHash('sha256').update(stableJson(canonical)).digest('hex');
}

function encodeCatalogCursor({ offset, digest }) {
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const safeDigest = String(digest || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(safeDigest)) {
    throw new Error('INVALID_CATALOG_DIGEST');
  }
  const payload = JSON.stringify({ v: 1, offset: safeOffset, digest: safeDigest });
  return bytesToBase64Url(utf8Bytes(payload));
}

export function decodeCatalogCursor(cursor, expectedDigest) {
  if (typeof cursor !== 'string' || !cursor.trim()) {
    throw new Error('INVALID_CURSOR_FORMAT');
  }
  let parsed;
  try {
    const decoded = UTF8_DECODER.decode(base64UrlToBytes(cursor));
    parsed = JSON.parse(decoded);
  } catch {
    throw new Error('INVALID_CURSOR_FORMAT');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('INVALID_CURSOR_FORMAT');
  }
  if (parsed.v !== 1 || !Number.isInteger(parsed.offset) || parsed.offset < 0 || typeof parsed.digest !== 'string') {
    throw new Error('INVALID_CURSOR_FORMAT');
  }
  if (expectedDigest && parsed.digest !== String(expectedDigest).toLowerCase()) {
    throw new Error('INVALID_CURSOR_STALE_CATALOG');
  }
  return { offset: parsed.offset, digest: parsed.digest };
}

function orderToolsDeterministically(tools, progressive) {
  const list = Array.isArray(tools) ? [...tools] : [];
  if (!progressive) return list;
  const hot = [];
  const rest = [];
  for (const tool of list) {
    if (HOT_TOOL_NAMES.has(String(tool?.name || ''))) hot.push(tool);
    else rest.push(tool);
  }
  hot.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  rest.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return [...hot, ...rest];
}

export function paginateToolsCatalog(
  tools = [],
  { cursor = '', pageSize = 0, brief = false, progressive = false } = {},
) {
  const source = Array.isArray(tools) ? tools : [];
  const formatted = brief
    ? source.map((tool) => ({
        ...tool,
        description: formatBriefDescription(tool?.description),
      }))
    : source;

  const catalogDigest = digestCanonicalCatalog(source);
  const totalCount = formatted.length;
  const requestedCursor = typeof cursor === 'string' ? cursor.trim() : '';
  const safePageSize = Number.isInteger(pageSize) && pageSize > 0 ? Math.min(200, pageSize) : 0;

  if (!requestedCursor && !progressive && safePageSize === 0) {
    return {
      tools: formatted,
      nextCursor: null,
      catalogDigest,
      totalCount,
    };
  }

  const ordered = orderToolsDeterministically(formatted, progressive);
  let startOffset = 0;
  if (requestedCursor) {
    const decoded = decodeCatalogCursor(requestedCursor, catalogDigest);
    if (decoded.offset > ordered.length) {
      throw new Error('INVALID_CURSOR_FORMAT');
    }
    startOffset = decoded.offset;
  }

  let effectiveLimit;
  if (safePageSize > 0) {
    effectiveLimit = safePageSize;
  } else if (progressive && startOffset === 0) {
    const hotCount = ordered.reduce((acc, tool) => acc + (HOT_TOOL_NAMES.has(String(tool?.name || '')) ? 1 : 0), 0);
    effectiveLimit = hotCount > 0 ? hotCount : DEFAULT_PROGRESSIVE_PAGE_SIZE;
  } else {
    effectiveLimit = DEFAULT_PROGRESSIVE_PAGE_SIZE;
  }

  const slice = ordered.slice(startOffset, startOffset + effectiveLimit);
  const nextOffset = startOffset + slice.length;
  const nextCursor = nextOffset < ordered.length
    ? encodeCatalogCursor({ offset: nextOffset, digest: catalogDigest })
    : null;

  return {
    tools: slice,
    nextCursor,
    catalogDigest,
    totalCount,
  };
}

export function createRetainedEvidenceStore({
  maxEntries = DEFAULT_EVIDENCE_MAX_ENTRIES,
  inlineThresholdBytes = DEFAULT_EVIDENCE_INLINE_THRESHOLD_BYTES,
  ttlMs = DEFAULT_EVIDENCE_TTL_MS,
  defaultSliceLimit = DEFAULT_EVIDENCE_SLICE_LIMIT,
} = {}) {
  const safeMax = Math.max(1, Math.min(256, Math.floor(Number(maxEntries) || DEFAULT_EVIDENCE_MAX_ENTRIES)));
  const safeThreshold = Math.max(128, Math.floor(Number(inlineThresholdBytes) || DEFAULT_EVIDENCE_INLINE_THRESHOLD_BYTES));
  const safeTtl = Math.max(1000, Math.floor(Number(ttlMs) || DEFAULT_EVIDENCE_TTL_MS));
  const safeSliceLimit = Math.max(256, Math.min(65536, Math.floor(Number(defaultSliceLimit) || DEFAULT_EVIDENCE_SLICE_LIMIT)));

  const entries = new Map();
  let seq = 0;

  function pruneExpired(nowMs) {
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
    for (const [id, entry] of entries.entries()) {
      if (ts > entry.expiresAtMs) entries.delete(id);
    }
  }

  function evictOverflow() {
    while (entries.size > safeMax) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  function touchLru(id, entry) {
    entries.delete(id);
    entries.set(id, entry);
  }

  function normalizeVisibility(vis) {
    if (!Array.isArray(vis) || vis.length === 0) return ['model', 'app'];
    return vis.map((v) => String(v || '').trim()).filter(Boolean);
  }

  function isEntryVisibleTo(entry, viewerAudience) {
    if (viewerAudience === 'app') return true;
    return Array.isArray(entry.visibility) && entry.visibility.includes('model');
  }

  return {
    maybeRetain(payload, { toolName = 'tool', nowMs = 0, visibility = ['model', 'app'], callerAudience = 'model' } = {}) {
      pruneExpired(nowMs);
      const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? '');
      const bytes = utf8Bytes(text);
      const byteLength = bytes.byteLength;
      if (byteLength <= safeThreshold) {
        return { retained: false, byteLength, utf16Length: text.length };
      }

      const sha256 = createHash('sha256').update(bytes).digest('hex');
      seq += 1;
      const id = `${sha256.slice(0, 12)}-${seq}`;
      const uri = `df://evidence/${id}`;
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
      const safeTool = String(toolName || 'tool').replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64);
      const entry = {
        id,
        uri,
        toolName: safeTool,
        text,
        byteLength,
        utf16Length: text.length,
        sha256,
        visibility: normalizeVisibility(visibility),
        callerAudience: callerAudience === 'app' ? 'app' : 'model',
        createdAtMs: ts,
        expiresAtMs: ts + safeTtl,
      };
      entries.set(id, entry);
      evictOverflow();

      const preview = text.slice(0, Math.min(480, text.length));
      return {
        retained: true,
        id,
        uri,
        toolName: safeTool,
        byteLength,
        utf16Length: text.length,
        sha256,
        preview,
        continuation: {
          uri,
          offset: 0,
          limit: safeSliceLimit,
        },
      };
    },

    listResources(nowMs = 0, { viewerAudience = 'model' } = {}) {
      pruneExpired(nowMs);
      const out = [];
      for (const entry of entries.values()) {
        if (!isEntryVisibleTo(entry, viewerAudience)) continue;
        out.push({
          uri: entry.uri,
          name: `Retained evidence: ${entry.toolName} (${entry.id})`,
          description: `${entry.byteLength} bytes (sha256:${entry.sha256.slice(0, 12)}) retained from ${entry.toolName}.`,
          mimeType: 'text/plain; charset=utf-8',
        });
      }
      return out;
    },

    readResource(uri, { nowMs = 0, viewerAudience = 'model' } = {}) {
      pruneExpired(nowMs);
      const rawUri = String(uri || '').trim();
      if (!rawUri.startsWith('df://evidence/')) {
        throw new Error(`UNKNOWN_EVIDENCE_URI:${rawUri}`);
      }
      const rest = rawUri.slice('df://evidence/'.length);
      const qIdx = rest.indexOf('?');
      const id = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
      const queryStr = qIdx >= 0 ? rest.slice(qIdx + 1) : '';
      const entry = entries.get(id);
      if (!entry) {
        throw new Error(`UNKNOWN_EVIDENCE_URI:${id}`);
      }
      if (!isEntryVisibleTo(entry, viewerAudience)) {
        throw new Error(`EVIDENCE_VISIBILITY_DENIED:${entry.toolName}`);
      }
      touchLru(id, entry);

      const params = new URLSearchParams(queryStr);
      const rawOffset = params.has('offset') ? Number(params.get('offset')) : 0;
      const rawLimit = params.has('limit') ? Number(params.get('limit')) : safeSliceLimit;
      const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(65536, rawLimit) : safeSliceLimit;

      const sliceText = entry.text.slice(offset, offset + limit);
      const nextOffset = offset + sliceText.length;
      const hasMore = nextOffset < entry.text.length;

      return {
        uri: entry.uri,
        id: entry.id,
        toolName: entry.toolName,
        mimeType: 'text/plain; charset=utf-8',
        text: sliceText,
        offset,
        limit,
        utf16Length: entry.utf16Length,
        byteLength: entry.byteLength,
        sha256: entry.sha256,
        hasMore,
        nextContinuation: hasMore ? { uri: entry.uri, offset: nextOffset, limit } : null,
      };
    },

    size(nowMs = 0) {
      pruneExpired(nowMs);
      return entries.size;
    },
  };
}
