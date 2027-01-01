/**
 * Zero-Recurrence v5.1 — Single zero-dependency Contract Validator facade.
 * Backed 100% by Ajv2020 strict standalone ESM modules under `./validators/`.
 * Replaces retired `scripts/lib/json-schema-lite.mjs` (A3-014 / KIMI-06).
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import vAiRoster from './validators/ai-roster.v1.mjs';
import vAlpLutClient from './validators/alp-lut.client.v1.mjs';
import vCoverageMatrix from './validators/coverage-matrix.v1.mjs';
import vDesignAudit from './validators/design.audit.v1.mjs';
import vDesignBrief from './validators/design.brief.v1.mjs';
import vDesignDna from './validators/design.dna.v1.mjs';
import vDesignEvidence from './validators/design.evidence.v1.mjs';
import vDesignRegistry from './validators/design.registry.v1.mjs';
import vDesignTokensDtcg from './validators/design.tokens.dtcg.v2025.mjs';
import vDesignUispec from './validators/design.uispec.v1.mjs';
import vDialog from './validators/dialog.v1.mjs';
import vOrchEvidence from './validators/orch.evidence.v1.mjs';
import vOrchResult from './validators/orch.result.v1.mjs';
import vOrchReview from './validators/orch.review.v1.mjs';
import vOrchTask from './validators/orch.task.v1.mjs';
import vPostTask from './validators/post-task.v1.mjs';
import vReleasePassport from './validators/release-passport.v1.mjs';
import vReviewAttestation from './validators/review-attestation.v1.mjs';

const MANIFEST_PATH = fileURLToPath(new URL('./validators/manifest.json', import.meta.url));
const VALIDATOR_MAP = Object.freeze({
  'ai-roster.v1': vAiRoster,
  'alp-lut.client.v1': vAlpLutClient,
  'df.alp_lut.client.v1': vAlpLutClient,
  'coverage-matrix.v1': vCoverageMatrix,
  'design.audit.v1': vDesignAudit,
  'design.brief.v1': vDesignBrief,
  'design.dna.v1': vDesignDna,
  'design.evidence.v1': vDesignEvidence,
  'design.registry.v1': vDesignRegistry,
  'design.tokens.dtcg.v2025': vDesignTokensDtcg,
  'design.uispec.v1': vDesignUispec,
  'dialog.v1': vDialog,
  'orch.evidence.v1': vOrchEvidence,
  'orch.result.v1': vOrchResult,
  'orch.review.v1': vOrchReview,
  'orch.task.v1': vOrchTask,
  'post-task.v1': vPostTask,
  'df.release_passport.v1': vReleasePassport,
  'release-passport.v1': vReleasePassport,
  'review-attestation.v1': vReviewAttestation,
});

let cachedManifest = null;

export function getContractManifest() {
  if (!cachedManifest) {
    cachedManifest = Object.freeze(JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')));
  }
  return cachedManifest;
}

export function listContractSchemas() {
  return Object.keys(VALIDATOR_MAP).sort();
}

export function hasContractSchema(schemaId) {
  return typeof schemaId === 'string' && Object.hasOwn(VALIDATOR_MAP, schemaId);
}

function normalizeAjvPath(instancePath) {
  if (!instancePath) return '$';
  return `$${instancePath.replace(/\//g, '.')}`;
}

export function validateContract(schemaId, payload) {
  if (!hasContractSchema(schemaId)) {
    return {
      ok: false,
      errors: [{
        path: '$',
        code: 'UNKNOWN_SCHEMA',
        keyword: 'schemaId',
        message: `Unknown contract schema: ${String(schemaId)}`,
      }],
    };
  }
  const validate = VALIDATOR_MAP[schemaId];
  const ok = Boolean(validate(payload));
  if (ok) return { ok: true, errors: [] };

  const rawErrors = Array.isArray(validate.errors) ? validate.errors : [];
  const errors = rawErrors.map((err) => {
    const keyword = String(err?.keyword || 'unknown');
    const code = keyword.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
    const basePath = normalizeAjvPath(err?.instancePath || '');
    const propSuffix = keyword === 'required' && err?.params?.missingProperty
      ? `.${err.params.missingProperty}`
      : keyword === 'additionalProperties' && err?.params?.additionalProperty
        ? `.${err.params.additionalProperty}`
        : '';
    return {
      path: `${basePath}${propSuffix}`,
      code,
      keyword,
      message: String(err?.message || `Failed ${keyword} validation`),
    };
  });
  return { ok: false, errors };
}
