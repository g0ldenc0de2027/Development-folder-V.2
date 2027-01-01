/**
 * Zero-dependency ESM equivalents of Ajv's two standalone runtime helpers:
 *   - ucs2length(str)  (UTF-16 code-point count per JSON Schema spec)
 *   - equal(a, b)      (structural deep equality for `uniqueItems`)
 */

export function ucs2length(str) {
  const len = str.length;
  let length = 0;
  let pos = 0;
  while (pos < len) {
    length += 1;
    const value = str.charCodeAt(pos++);
    if (value >= 0xd800 && value <= 0xdbff && pos < len) {
      const extra = str.charCodeAt(pos);
      if ((extra & 0xfc00) === 0xdc00) pos += 1;
    }
  }
  return length;
}

export function equal(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (a.constructor !== b.constructor) return false;
    if (Array.isArray(a)) {
      const len = a.length;
      if (len !== b.length) return false;
      for (let i = 0; i < len; i += 1) {
        if (!equal(a[i], b[i])) return false;
      }
      return true;
    }
    if (a.valueOf !== Object.prototype.valueOf) return a.valueOf() === b.valueOf();
    if (a.toString !== Object.prototype.toString) return a.toString() === b.toString();
    const keys = Object.keys(a);
    const len = keys.length;
    if (len !== Object.keys(b).length) return false;
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(b, keys[i])) return false;
    }
    for (let i = 0; i < len; i += 1) {
      const k = keys[i];
      if (!equal(a[k], b[k])) return false;
    }
    return true;
  }
  return a !== a && b !== b; // NaN === NaN
}
