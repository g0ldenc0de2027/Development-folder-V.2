/**
 * Zero-Recurrence v5.1 — Lean ESLint flat config (~80 LOC).
 * Replaces fragile regex/custom-AST meta-gates for:
 *  - banned legacy `json-schema-lite.mjs` imports
 *  - single SQLite factory (`orchestrator/src/ledger/db.mjs`)
 *  - banned `INSERT OR REPLACE` / `REPLACE INTO` / FK-disabling PRAGMAs
 *  - banned `catch { *Ready = true }` compliance theatre
 *  - banned forged `{ status: 'PASS' }` literals inside `scripts/verify.mjs` & `base-verifier.mjs`
 *  - per-file line ceiling (`max-lines: 1500`)
 */

const BASE_RESTRICTED_SYNTAX = [
  {
    selector: 'CatchClause AssignmentExpression[right.value=true][left.name=/(?:Ready|Pass|Verified|Approved|Ok)$/i]',
    message: 'Fail-closed violation: do not assign true to status/ready flags inside a catch block.',
  },
  {
    selector: 'CatchClause AssignmentExpression[right.value=true][left.property.name=/(?:Ready|Pass|Verified|Approved|Ok)$/i]',
    message: 'Fail-closed violation: do not assign true to status/ready flags inside a catch block.',
  },
  {
    selector: 'Literal[value=/(?:INSERT|UPDATE)\\s+OR\\s+REPLACE|\\bREPLACE\\s+INTO\\b/i]',
    message: 'SQLite integrity violation: INSERT/UPDATE OR REPLACE silently breaks FK/state invariants; use ON CONFLICT DO UPDATE.',
  },
  {
    selector: 'TemplateElement[value.raw=/(?:INSERT|UPDATE)\\s+OR\\s+REPLACE|\\bREPLACE\\s+INTO\\b/i]',
    message: 'SQLite integrity violation: INSERT/UPDATE OR REPLACE silently breaks FK/state invariants; use ON CONFLICT DO UPDATE.',
  },
];

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      'scripts/lib/validators/**',
      '**/*.min.js',
      '**/*.bundle.js',
    ],
  },
  {
    files: [
      'orchestrator/src/**/*.mjs',
      'control-center/src/**/*.mjs',
      'desktop/src/**/*.mjs',
      'scripts/**/*.mjs',
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
    },
    rules: {
      'max-lines': ['error', { max: 1500, skipBlankLines: false, skipComments: false }],
      'no-restricted-imports': ['error', {
        patterns: [
          {
            group: ['**/json-schema-lite.mjs', './lib/json-schema-lite.mjs', './json-schema-lite.mjs'],
            message: 'json-schema-lite.mjs is retired (A3-014); use scripts/lib/contract-validator.mjs (Ajv2020 standalone).',
          },
        ],
      }],
      'no-restricted-syntax': ['error', ...BASE_RESTRICTED_SYNTAX],
    },
  },
  {
    files: ['orchestrator/src/**/*.mjs'],
    ignores: ['orchestrator/src/ledger/db.mjs'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          {
            name: 'node:sqlite',
            message: 'Direct node:sqlite import forbidden in orchestrator/src; use openLedgerDb/openStrictSqliteDb from orchestrator/src/ledger/db.mjs.',
          },
          {
            name: 'sqlite',
            message: 'Direct sqlite import forbidden in orchestrator/src; use orchestrator/src/ledger/db.mjs.',
          },
        ],
        patterns: [
          {
            group: ['**/json-schema-lite.mjs'],
            message: 'json-schema-lite.mjs is retired (A3-014); use scripts/lib/contract-validator.mjs.',
          },
        ],
      }],
      'no-restricted-syntax': [
        'error',
        ...BASE_RESTRICTED_SYNTAX,
        {
          selector: 'Literal[value=/PRAGMA\\s+(?:defer_foreign_keys|ignore_check_constraints|foreign_keys\\s*=\\s*(?:OFF|0|false))/i]',
          message: 'Disabling SQLite FK/check constraints outside db.mjs is forbidden.',
        },
        {
          selector: 'TemplateElement[value.raw=/PRAGMA\\s+(?:defer_foreign_keys|ignore_check_constraints|foreign_keys\\s*=\\s*(?:OFF|0|false))/i]',
          message: 'Disabling SQLite FK/check constraints outside db.mjs is forbidden.',
        },
      ],
    },
  },
  {
    files: ['scripts/verify.mjs', 'scripts/lib/base-verifier.mjs'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...BASE_RESTRICTED_SYNTAX,
        {
          selector: "ObjectExpression > Property[key.name='status'][value.value='PASS']",
          message: "Use decide('PASS', { evidenceId, subject }) from scripts/lib/decision.mjs instead of forging { status: 'PASS' }.",
        },
      ],
    },
  },
];
