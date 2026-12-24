/**
 * Zero-Escape v4.0 — Minimal zero-dependency Property-Based Testing runner.
 * Deterministic seeded PRNG (`mulberry32`) + greedy counterexample shrinking.
 * Inspired by Agentic PBT (arXiv:2510.09907) & Spec-Driven PBT (arXiv:2611.15920).
 */

export function createRng(seed = 0xC0FFEE) {
  let state = (Number(seed) >>> 0) || 0xC0FFEE;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const gen = {
  int(min, max) {
    return (rng) => min + Math.floor(rng() * (max - min + 1));
  },
  bool() {
    return (rng) => rng() >= 0.5;
  },
  pick(values) {
    return (rng) => values[Math.floor(rng() * values.length)];
  },
  string({ min = 0, max = 32, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789 _-./:<>"\'&\u0430\u0456\u0435\u200B' } = {}) {
    return (rng) => {
      const len = min + Math.floor(rng() * (max - min + 1));
      let out = '';
      for (let i = 0; i < len; i++) {
        out += alphabet[Math.floor(rng() * alphabet.length)];
      }
      return out;
    };
  },
  array(itemGen, { min = 0, max = 6 } = {}) {
    return (rng) => {
      const len = min + Math.floor(rng() * (max - min + 1));
      const out = [];
      for (let i = 0; i < len; i++) out.push(itemGen(rng));
      return out;
    };
  },
  oneOf(...gens) {
    return (rng) => gens[Math.floor(rng() * gens.length)](rng);
  },
  record(shape) {
    const entries = Object.entries(shape);
    return (rng) => {
      const obj = {};
      for (const [k, g] of entries) obj[k] = g(rng);
      return obj;
    };
  },
};

function shrinkCandidates(val) {
  if (typeof val === 'string' && val.length > 0) {
    const out = [''];
    if (val.length > 1) {
      out.push(val.slice(0, Math.floor(val.length / 2)));
      out.push(val.slice(1));
      out.push(val.slice(0, -1));
    }
    return out;
  }
  if (typeof val === 'number' && Number.isFinite(val) && val !== 0) {
    return [0, Math.trunc(val / 2)];
  }
  if (Array.isArray(val) && val.length > 0) {
    const out = [];
    if (val.length > 1) out.push(val.slice(0, Math.floor(val.length / 2)));
    for (let i = 0; i < Math.min(val.length, 4); i++) {
      out.push([...val.slice(0, i), ...val.slice(i + 1)]);
    }
    return out;
  }
  if (val && typeof val === 'object') {
    const out = [];
    for (const [k, v] of Object.entries(val)) {
      for (const sv of shrinkCandidates(v).slice(0, 2)) {
        out.push({ ...val, [k]: sv });
      }
    }
    return out;
  }
  return [];
}

function fails(invariant, input) {
  try {
    const res = invariant(input);
    return res === false ? new Error('Invariant returned false') : null;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

export function forAll(name, generator, invariant, {
  seed = Number(process.env.DF_PBT_SEED || 0xC0FFEE),
  runs = 100,
  shrink = true,
  maxShrink = 60,
} = {}) {
  const rng = createRng(seed);
  for (let i = 0; i < runs; i++) {
    const sample = generator(rng);
    const err = fails(invariant, sample);
    if (!err) continue;

    let minimal = sample;
    let minimalErr = err;
    if (shrink) {
      let attempts = 0;
      let improved = true;
      while (improved && attempts < maxShrink) {
        improved = false;
        for (const cand of shrinkCandidates(minimal)) {
          if (attempts >= maxShrink) break;
          attempts++;
          const cErr = fails(invariant, cand);
          if (cErr) {
            minimal = cand;
            minimalErr = cErr;
            improved = true;
            break;
          }
        }
      }
    }

    const wrapped = new Error(
      `PBT_FAIL [${name}] seed=${seed} run=${i} minimal=${JSON.stringify(minimal)} cause=${minimalErr.message}`,
    );
    wrapped.cause = minimalErr;
    wrapped.seed = seed;
    wrapped.counterexample = minimal;
    throw wrapped;
  }
  return { name, seed, runs, passed: true };
}
