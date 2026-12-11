export function safeText(v) {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v).trim();
  return '';
}

export function isSafeVersionSegment(v) {
  const clean = safeText(v);
  return Boolean(clean && clean !== '.' && clean !== '..' && !clean.includes('..') && /^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(clean));
}

export function compareSemverDesc(a, b) {
  const pa = a.split(/[.-]/).map((s) => (/^\d+$/.test(s) ? Number(s) : s));
  const pb = b.split(/[.-]/).map((s) => (/^\d+$/.test(s) ? Number(s) : s));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (typeof va === 'number' && typeof vb === 'number') {
      if (va !== vb) return vb - va;
    } else {
      const sa = String(va);
      const sb = String(vb);
      if (sa !== sb) return sb.localeCompare(sa);
    }
  }
  return 0;
}

export function hasNonEmptyCredentialValue(entry) {
  if (typeof entry === 'string') return entry.trim().length > 0;
  if (!entry || typeof entry !== 'object') return false;
  for (const field of ['key', 'token', 'access', 'apiKey', 'accessToken']) {
    const val = entry[field];
    if (typeof val === 'string' && val.trim().length > 0) return true;
  }
  return Object.values(entry).some((v) => typeof v === 'string' && v.trim().length > 0);
}
