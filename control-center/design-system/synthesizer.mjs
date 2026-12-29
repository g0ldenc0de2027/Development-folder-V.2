/**
 * Offline BM25 Design Catalog Search + Design DNA Synthesizer + Portfolio Fingerprint Check.
 * Zero network egress (CTRL-02 compliant). Node >= 22 ESM.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { solveAccentForTheme } from './contrast-solver.mjs';
import { loadPortfolioFingerprints, registerPortfolioFingerprint } from './portfolio-registry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARCHETYPES_PATH = path.join(HERE, 'archetypes.json');

let cachedCatalog = null;
export function loadDesignCatalog() {
  if (!cachedCatalog) {
    cachedCatalog = JSON.parse(fs.readFileSync(ARCHETYPES_PATH, 'utf8'));
  }
  return cachedCatalog;
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/[\s-]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Offline BM25 ranking over archetypes & playbooks (inspired by nextlevelbuilder/ui-ux-pro-max-skill).
 */
export function searchDesignCatalog(query, limit = 5) {
  const cat = loadDesignCatalog();
  const docs = [
    ...cat.archetypes.map((a) => ({
      kind: 'archetype',
      id: a.id,
      title: a.title,
      text: [a.id, a.title, ...(a.domains || []), ...(a.domainMood || []), a.grid?.system, a.density, a.typography?.display_family].join(' '),
      item: a,
    })),
    ...cat.playbooks.map((p) => ({
      kind: 'playbook',
      id: p.id,
      title: p.title,
      text: [p.id, p.title, ...(p.recommendedArchetypes || [])].join(' '),
      item: p,
    })),
  ];

  const qTerms = tokenize(query);
  if (qTerms.length === 0) {
    return docs.slice(0, limit).map((d) => ({ kind: d.kind, id: d.id, title: d.title, score: 1, item: d.item }));
  }

  const docTokens = docs.map((d) => tokenize(d.text));
  const avgLen = docTokens.reduce((s, t) => s + t.length, 0) / Math.max(1, docTokens.length);
  const N = docs.length;
  const k1 = 1.5;
  const b = 0.75;

  const scored = docs.map((doc, idx) => {
    const terms = docTokens[idx];
    const tfMap = new Map();
    for (const t of terms) tfMap.set(t, (tfMap.get(t) || 0) + 1);
    let score = 0;
    for (const q of qTerms) {
      const df = docTokens.filter((arr) => arr.includes(q)).length;
      if (df === 0) continue;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const tf = tfMap.get(q) || 0;
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (terms.length / avgLen))));
    }
    return { kind: doc.kind, id: doc.id, title: doc.title, score: Math.round(score * 1000) / 1000, item: doc.item };
  });

  scored.sort((a, b2) => b2.score - a.score || a.id.localeCompare(b2.id));
  return scored.slice(0, limit);
}

/**
 * 6-axis Portfolio Fingerprint Similarity in [0, 1].
 * Threshold for bespoke projects: maxSimilarity < 0.35.
 */
export function computePortfolioSimilarity(dnaA, dnaB) {
  if (!dnaA || !dnaB) return 0;
  let score = 0;
  const weights = { archetype: 0.25, font: 0.2, grid: 0.15, density: 0.1, surface: 0.1, hue: 0.2 };
  if (dnaA.archetype === dnaB.archetype) score += weights.archetype;
  if (dnaA.axes?.typography?.display_family === dnaB.axes?.typography?.display_family) score += weights.font;
  if (dnaA.axes?.grid?.system === dnaB.axes?.grid?.system) score += weights.grid;
  if (dnaA.axes?.density === dnaB.axes?.density) score += weights.density;
  if (dnaA.axes?.surfaces?.elevation_model === dnaB.axes?.surfaces?.elevation_model) score += weights.surface;

  const hA = Number(dnaA.axes?.color?.accent_hue ?? 0);
  const hB = Number(dnaB.axes?.color?.accent_hue ?? 180);
  const rawDiff = Math.abs(hA - hB) % 360;
  const hueDist = rawDiff > 180 ? 360 - rawDiff : rawDiff;
  if (hueDist < 24) score += weights.hue * (1 - hueDist / 24);

  return Math.round(score * 1000) / 1000;
}

function dnaFromArchetype(projectId, arch, hueShift = 0, existingFingerprints = []) {
  const accentHue = (arch.color.accent_hue + hueShift + 360) % 360;
  const solvedLight = solveAccentForTheme({
    hue: accentHue,
    chroma: arch.color.accent_chroma,
    surfaceHex: '#FFFFFF',
    fgHex: '#FFFFFF',
    minWcagOnSurface: 3.0,
    minApcaOnSurface: 40,
    minWcagOnFg: 4.5,
    minApcaOnFg: 75,
    preferDarker: true,
  });

  const candidate = {
    schema_id: 'design.dna.v1',
    project_id: projectId,
    archetype: arch.id,
    direction_lock: true,
    axes: {
      domain_mood: arch.domainMood,
      grid: arch.grid,
      density: arch.density,
      typography: arch.typography,
      color: {
        space: 'oklch',
        neutral_hue: arch.color.neutral_hue,
        neutral_chroma: arch.color.neutral_chroma,
        accent_hue: accentHue,
        themes: ['light', 'dark', 'high-contrast'],
      },
      surfaces: arch.surfaces,
      iconography: {
        library: 'df-stroke-24',
        stroke_width_px: arch.density === 'compact' ? 1.75 : 1.5,
        allow_emoji_in_ui: false,
      },
      motion: {
        view_transitions: true,
        starting_style: true,
        anchor_positioning: true,
        reduced_motion_fallback: true,
      },
    },
    portfolio_fingerprint: {
      vector_hash: '',
      max_similarity: 0,
    },
  };

  const preview = {
    archetype: arch.id,
    title: arch.title,
    accentHexLight: solvedLight.hex,
    accentOklchLight: solvedLight.oklch,
    wcagFg: solvedLight.wcagFg,
    apcaFg: solvedLight.apcaFg,
  };

  const maxSim = existingFingerprints.reduce(
    (mx, prev) => Math.max(mx, computePortfolioSimilarity(candidate, prev)),
    0,
  );
  const canonical = JSON.stringify({ archetype: candidate.archetype, axes: candidate.axes });
  candidate.portfolio_fingerprint = {
    vector_hash: crypto.createHash('sha256').update(canonical).digest('hex'),
    max_similarity: maxSim,
  };
  return { dna: candidate, preview };
}

/**
 * Generates 3 genuinely contrasting concepts for Gate G4 (different archetypes, fonts, grids, hues).
 */
export function synthesizeConcepts(brief = {}, existingFingerprints = null, { registryPath = '', strictPortfolio = true } = {}) {
  const cat = loadDesignCatalog();
  let fingerprints = existingFingerprints;
  let portfolioWarning;
  if (!Array.isArray(fingerprints)) {
    try {
      fingerprints = loadPortfolioFingerprints(registryPath, { strict: true });
    } catch (err) {
      if (strictPortfolio !== false) throw err;
      fingerprints = [];
      portfolioWarning = { partial: true, portfolioRegistryError: String(err?.message || err) };
    }
  }
  const projectId = String(brief.project_id || 'demo-project').trim();
  const domainQuery = [brief.domain, brief.form_factor, brief.freedom_mode].filter(Boolean).join(' ');
  const identityMode = brief.identity_mode || 'bespoke';

  if (identityMode === 'utility-lite') {
    const utilArch = cat.archetypes.find((a) => a.id === 'industrial-precision') || cat.archetypes[0];
    const single = dnaFromArchetype(projectId, utilArch, 0, fingerprints);
    return {
      identityMode,
      concepts: [single.dna],
      previews: [single.preview],
      allBelowPortfolioThreshold: true,
    };
  }

  const ranked = searchDesignCatalog(domainQuery || 'saas workbench', 12)
    .filter((r) => r.kind === 'archetype')
    .map((r) => r.item);

  const selected = [];
  const fallback = [];
  const seen = new Set();
  const allArchs = [...ranked, ...cat.archetypes];

  for (const arch of allArchs) {
    if (seen.has(arch.id)) continue;
    seen.add(arch.id);

    const shifts = [selected.length * 47, 137 + selected.length * 61, 229 + selected.length * 83];
    let best = dnaFromArchetype(projectId, arch, shifts[0], fingerprints);

    if (identityMode === 'bespoke' && best.dna.portfolio_fingerprint.max_similarity >= 0.35) {
      for (let i = 1; i < shifts.length; i++) {
        const shifted = dnaFromArchetype(projectId, arch, shifts[i], fingerprints);
        if (shifted.dna.portfolio_fingerprint.max_similarity < best.dna.portfolio_fingerprint.max_similarity) {
          best = shifted;
        }
        if (best.dna.portfolio_fingerprint.max_similarity < 0.35) break;
      }
    }

    if (identityMode === 'bespoke' && best.dna.portfolio_fingerprint.max_similarity >= 0.35) {
      fallback.push(best);
      continue;
    }

    selected.push(best);
    if (selected.length === 3) break;
  }

  if (selected.length < 3 && fallback.length > 0) {
    fallback.sort((a, b) => a.dna.portfolio_fingerprint.max_similarity - b.dna.portfolio_fingerprint.max_similarity);
    for (const item of fallback) {
      selected.push(item);
      if (selected.length === 3) break;
    }
  }

  return {
    ...portfolioWarning,
    identityMode,
    concepts: selected.map((s) => s.dna),
    previews: selected.map((s) => s.preview),
    allBelowPortfolioThreshold: selected.every((s) => s.dna.portfolio_fingerprint.max_similarity < 0.35),
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--preview-stdin')) {
    if (args.length !== 1) throw new Error('PREVIEW_OPTIONS_NOT_ALLOWED');
    const { project_id, domain, identity_mode } = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (![project_id, domain, identity_mode].every(value => typeof value === 'string')) {
      throw new Error('INVALID_PREVIEW_BRIEF');
    }
    console.log(JSON.stringify(synthesizeConcepts({ project_id, domain, identity_mode }), null, 2));
    return;
  }
  const queryIdx = args.indexOf('--query');
  if (queryIdx >= 0) {
    const q = args[queryIdx + 1] || '';
    console.log(JSON.stringify({ query: q, results: searchDesignCatalog(q, 5) }, null, 2));
    return;
  }
  const domainIdx = args.indexOf('--domain');
  const domain = domainIdx >= 0 ? args[domainIdx + 1] : 'saas analytics workbench';
  const idIdx = args.indexOf('--identity');
  const identityMode = idIdx >= 0 ? args[idIdx + 1] : 'bespoke';
  const projIdx = args.indexOf('--project');
  const projectId = projIdx >= 0 ? args[projIdx + 1] : 'df-product';
  const regIdx = args.indexOf('--registry');
  const registryPath = regIdx >= 0 ? args[regIdx + 1] : '';
  const shouldRegister = args.includes('--register');
  const res = synthesizeConcepts({ project_id: projectId, domain, identity_mode: identityMode }, null, { registryPath });
  if (shouldRegister && res.concepts[0]) {
    res.registered = registerPortfolioFingerprint(res.concepts[0], registryPath);
  }
  console.log(JSON.stringify(res, null, 2));
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'synthesizer.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) main();
