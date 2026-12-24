/**
 * Zero-Escape v4.0 — Compact zero-dependency JSON Schema Draft 2020-12 subset validator.
 * Used inside zero-node_modules `quality-gate.ps1` and verified for parity against AJV in `control-center-ci`.
 */

function matchesType(val, type) {
  if (type === 'null') return val === null;
  if (type === 'boolean') return typeof val === 'boolean';
  if (type === 'string') return typeof val === 'string';
  if (type === 'number') return typeof val === 'number' && Number.isFinite(val);
  if (type === 'integer') return typeof val === 'number' && Number.isInteger(val);
  if (type === 'array') return Array.isArray(val);
  if (type === 'object') return val !== null && typeof val === 'object' && !Array.isArray(val);
  return true;
}

export function validateSchemaLite(schema, data, at = '$') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return { ok: true, errors };

  if (Object.hasOwn(schema, 'const') && data !== schema.const) {
    errors.push({ path: at, code: 'CONST', expected: schema.const, got: data });
    return { ok: false, errors };
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(data)) {
    errors.push({ path: at, code: 'ENUM', expected: schema.enum, got: data });
    return { ok: false, errors };
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(data, t))) {
      errors.push({ path: at, code: 'TYPE', expected: schema.type, got: typeof data });
      return { ok: false, errors };
    }
  }
  if (typeof data === 'string') {
    if (schema.minLength !== undefined && data.length < schema.minLength) errors.push({ path: at, code: 'MIN_LENGTH' });
    if (schema.maxLength !== undefined && data.length > schema.maxLength) errors.push({ path: at, code: 'MAX_LENGTH' });
    if (schema.pattern && !new RegExp(schema.pattern).test(data)) errors.push({ path: at, code: 'PATTERN' });
  }
  if (typeof data === 'number') {
    if (schema.minimum !== undefined && data < schema.minimum) errors.push({ path: at, code: 'MINIMUM' });
    if (schema.maximum !== undefined && data > schema.maximum) errors.push({ path: at, code: 'MAXIMUM' });
  }
  if (Array.isArray(data)) {
    if (schema.minItems !== undefined && data.length < schema.minItems) errors.push({ path: at, code: 'MIN_ITEMS' });
    if (schema.maxItems !== undefined && data.length > schema.maxItems) errors.push({ path: at, code: 'MAX_ITEMS' });
    if (schema.items && typeof schema.items === 'object') {
      data.forEach((item, idx) => {
        errors.push(...validateSchemaLite(schema.items, item, `${at}[${idx}]`).errors);
      });
    }
  }
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    const props = schema.properties || {};
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!Object.hasOwn(data, req)) errors.push({ path: `${at}.${req}`, code: 'REQUIRED' });
      }
    }
    for (const [k, v] of Object.entries(data)) {
      if (Object.hasOwn(props, k)) {
        errors.push(...validateSchemaLite(props[k], v, `${at}.${k}`).errors);
      } else if (schema.additionalProperties === false) {
        errors.push({ path: `${at}.${k}`, code: 'ADDITIONAL_PROPERTY' });
      }
    }
  }
  return { ok: errors.length === 0, errors };
}
