/**
 * Zero-Escape v4.0 — Structural DOM / ARIA / XSS Contract Verifier (zero dependencies).
 * Replaces brittle `html.includes(...)` assertions with structural element/attribute checks.
 */

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

export function parseDomElements(html) {
  const src = String(html || '');
  const elements = [];
  const tagRe = /<([a-z][a-z0-9-]*)(\s[^<>]*?)?\s*\/?>/gi;
  let m;
  while ((m = tagRe.exec(src))) {
    const tag = m[1].toLowerCase();
    const attrStr = m[2] || '';
    const attrs = {};
    const attrRe = /([a-z_:][a-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;
    let a;
    while ((a = attrRe.exec(attrStr))) {
      attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
    }
    elements.push({ tag, attrs, void: VOID_TAGS.has(tag) || m[0].endsWith('/>') });
  }
  return elements;
}

export function assertNoRawScriptOrHandler(html) {
  const els = parseDomElements(html);
  const violations = [];
  for (const el of els) {
    if (el.tag === 'script') violations.push({ code: 'RAW_SCRIPT_TAG', tag: el.tag });
    for (const k of Object.keys(el.attrs)) {
      if (k.startsWith('on')) violations.push({ code: 'INLINE_EVENT_HANDLER', tag: el.tag, attr: k });
    }
    for (const urlAttr of ['href', 'src', 'action']) {
      const v = String(el.attrs[urlAttr] || '').trim().toLowerCase();
      if (v.startsWith('javascript:')) violations.push({ code: 'JAVASCRIPT_URL', tag: el.tag, attr: urlAttr });
    }
  }
  return { ok: violations.length === 0, violations, elementCount: els.length };
}

export function assertHasControl(html, { tag = 'button', attrName, attrValue } = {}) {
  const els = parseDomElements(html);
  const found = els.find((el) => {
    if (tag && el.tag !== String(tag).toLowerCase()) return false;
    if (attrName && !Object.hasOwn(el.attrs, String(attrName).toLowerCase())) return false;
    if (attrValue !== undefined && el.attrs[String(attrName).toLowerCase()] !== String(attrValue)) return false;
    return true;
  });
  return { ok: Boolean(found), element: found || null };
}

export function assertAriaValid(html) {
  const els = parseDomElements(html);
  const ids = new Set(els.map((e) => e.attrs.id).filter(Boolean));
  const violations = [];
  for (const el of els) {
    for (const refAttr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
      const raw = el.attrs[refAttr];
      if (!raw) continue;
      for (const id of raw.split(/\s+/).filter(Boolean)) {
        if (!ids.has(id)) violations.push({ code: 'DANGLING_ARIA_REF', attr: refAttr, targetId: id });
      }
    }
  }
  return { ok: violations.length === 0, violations };
}
