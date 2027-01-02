import crypto from 'node:crypto';
import { DF_STUDIO_READ_TOOLS, DF_STUDIO_WRITE_TOOLS } from './df-studio-mcp-catalog.mjs';
import { evaluateRoePolicy, parseAllowlistCsvFailClosed } from './catalog-roe-policy.mjs';
import { EFFECT_CLASSES, evaluatePolicyKernel, policyValueDigest } from './policy-kernel.mjs';

/**
 * Default-Deny authorization policy for Control Center MCP tools.
 * Zero-Audit-Debt v2.1 (PR-A):
 *  - Every policy decision resolves on the `(tool, action)` pair.
 *  - Unknown tools and unknown sub-actions FAIL CLOSED as `authenticated-write`.
 *  - Tool names are normalized case-insensitively to prevent shadowing duplicates.
 *  - Module policies can strengthen built-in requirements.
 */

const AUTH_CLASSES = Object.freeze([
  'public-read',
  'authenticated-read',
  'authenticated-write',
  'confirmed-write',
]);

export function normalizeToolName(name) {
  return String(name ?? '').trim().toLowerCase();
}

export function normalizeCallerAudience(raw) {
  return raw === 'app' ? 'app' : 'model';
}

function normalizeVisibilityList(visibility) {
  if (!Array.isArray(visibility) || visibility.length === 0) return ['app'];
  const normalized = visibility.filter((v) => v === 'app' || v === 'model');
  return normalized.length > 0 ? normalized : ['app'];
}

export function assertToolVisibilityAllowed(toolName, visibility, callerAudience) {
  const allowed = normalizeVisibilityList(visibility);
  const audience = normalizeCallerAudience(callerAudience);
  if (!allowed.includes(audience)) {
    throw new Error(`TOOL_VISIBILITY_DENIED:${toolName}:audience=${audience}:allowed=${allowed.join(',')}`);
  }
  return true;
}

export function timingSafeTokenMatch(expectedToken, providedToken) {
  if (typeof expectedToken !== 'string' || !expectedToken || typeof providedToken !== 'string' || !providedToken) {
    return false;
  }
  const a = Buffer.from(expectedToken, 'utf8');
  const b = Buffer.from(providedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const READ_ACTIONS_BY_TOOL = Object.freeze({
  app_backup_action: Object.freeze(['verify_archive', 'backup_dryrun', 'backup_drill', 'handover_dryrun', 'get_backup_config']),
  app_design_system_action: Object.freeze([
    'get_catalog',
    'get_contrast_report',
    'get_token_listing',
    'get_themes_18',
    'get_registry',
    'search_catalog',
    'synthesize_concepts',
    'validate_uispec',
    'lint_snippet',
    'fix_snippet',
    'deal_directions',
    'steer_concept',
    'lint_copy',
    'get_context_slice',
    'get_studio_v3_status',
    'get_visual_gate_v2_status',
    'compile_photo_prompt',
    'audit_logo_svg',
    'build_social_pack',
    'compile_video_shot_plan',
    'audit_visual_dna_guard',
  ]),
  app_mimo_desktop_gateway: Object.freeze(['contacts', 'reply']),
  app_kb_action: Object.freeze(['recall', 'reflect', 'local_read', 'graph', 'radar', 'brief', 'contradiction_check', 'vault_inspect', 'vault_discover', 'inbox_list']),
  app_project_viewer_action: Object.freeze(['status', 'refresh_summary']),
  app_project_analytics_query: Object.freeze(['velocity', 'period', 'sdd', 'card']),
  app_factory_action: Object.freeze(['scaffold_preview', 'agents_sync_preview']),
  app_df_task_action: Object.freeze(['task_new_dryrun', 'task_audit', 'task_packet', 'read_task_card']),
  app_engineering_check: Object.freeze(['spec_lint', 'spec_converge', 'deps_audit', 'deps_sbom', 'task_audit']),
  app_template_action: Object.freeze(['diff', 'check_updates', 'inbox_list', 'upgrade_dryrun']),
  app_todo_action: Object.freeze(['query', 'export_json', 'export_markdown', 'format_df_draft', 'hotkey_status']),
  app_cache_engine_action: Object.freeze(['status']),
  app_token_craft_guard_config: Object.freeze(['get']),
  app_token_watch: Object.freeze(['poll', 'get_config']),
  app_fleet_accounts: Object.freeze(['list']),
  app_improvement_journal_action: Object.freeze([
    'list', 'get', 'stats', 'preview_kb_promotion', 'list_audit_runs', 'get_audit_analytics', 'export_audit_report',
    'diff_audit_runs', 'list_audit_suppressions', 'verify_audit_findings', 'get_vendor_scoreboard',
    'get_hotspot_map', 'plan_remediation_waves', 'get_audit_trace_links',
    'build_immunity_lock', 'get_pre_task_recall',
  ]),
  app_commercial_idea_action: Object.freeze(['list', 'get', 'stats', 'get_thresholds']),
  app_self_hosted_runner_action: Object.freeze(['status', 'preflight']),
  app_release_passport_action: Object.freeze(['evaluate_passport', 'build_alp_lut_envelope']),
});

const CONFIRMED_ACTIONS_BY_TOOL = Object.freeze({
  app_backup_action: Object.freeze(['backup_run', 'sync_autopilot']),
  app_df_task_action: Object.freeze(['task_new_create']),
  app_factory_action: Object.freeze(['scaffold_create']),
  app_wave_action: Object.freeze(['run_wave', 'stop_process', 'emergency_stop_all']),
  app_project_viewer_action: Object.freeze(['start', 'restart', 'stop']),
  app_template_action: Object.freeze(['upgrade_apply']),
  app_engineering_check: Object.freeze(['run_quality_gate']),
  app_mimo_desktop_gateway: Object.freeze(['talk']),
  app_cache_engine_action: Object.freeze(['clear_local_cache']),
  app_todo_action: Object.freeze(['send_to_df_kb', 'hotkey_start', 'import_json']),
  app_improvement_journal_action: Object.freeze(['promote_to_shared_kb', 'approve_l3_gate']),
  app_commercial_idea_action: Object.freeze(['launch_project_draft']),
  app_self_hosted_runner_action: Object.freeze(['drain']),
});

export function getToolConfirmedActions(toolName) {
  const key = normalizeToolName(toolName);
  return CONFIRMED_ACTIONS_BY_TOOL[key] || [];
}

const DESTRUCTIVE_POLICY_TOOLS = Object.freeze(new Set([
  'app_delete_ai_ticket',
  'app_remove_extension',
  'app_remove_provider',
  'app_rebuild_panel',
]));

const ARG_GATED_CONFIRMED_TOOLS = Object.freeze(new Set([
  'app_create_ai_ticket',
  'app_wave_action',
  'app_workspace_action',
  'app_ai_dialog_action',
  'app_spec_studio_action',
  'app_df_studio_mcp_action',
  'app_fleet_mcp_installer',
  'app_commercial_idea_action',
]));

export function isToolDestructiveByPolicy(toolName, argsOrPolicy = null, maybePolicy = null) {
  const key = normalizeToolName(toolName);
  const hasExplicitArgs = argsOrPolicy !== null && typeof argsOrPolicy === 'object' && !Array.isArray(argsOrPolicy);
  const args = hasExplicitArgs ? argsOrPolicy : {};
  const declaredPolicy = hasExplicitArgs ? maybePolicy : argsOrPolicy;
  const { authClass } = resolveToolAuthClass(key, args, declaredPolicy);
  if (authClass === 'confirmed-write') return true;
  if (DESTRUCTIVE_POLICY_TOOLS.has(key)) return true;
  if (!hasExplicitArgs && (getToolConfirmedActions(key).length > 0 || ARG_GATED_CONFIRMED_TOOLS.has(key))) {
    return true;
  }
  if (authClass === 'public-read' || authClass === 'authenticated-read') return false;
  return false;
}

export const BUILTIN_TOOL_AUTH_MANIFEST = Object.freeze({
  // Always mutating + confirmed
  app_rebuild_panel: () => 'confirmed-write',
  app_register_extension: () => 'confirmed-write',
  app_remove_extension: () => 'confirmed-write',
  app_delete_ai_ticket: () => 'confirmed-write',

  // Always mutating (conditional confirmation evaluated separately)
  app_create_ai_ticket: (args) => (args?.runImmediately ? 'confirmed-write' : 'authenticated-write'),
  app_update_agent_config: () => 'authenticated-write',
  app_register_provider: () => 'authenticated-write',
  app_remove_provider: () => 'authenticated-write',
  app_update_policies: () => 'authenticated-write',
  app_update_model_pricing: () => 'authenticated-write',
  app_ticket_action: () => 'authenticated-write',
  app_run_extension: () => 'authenticated-write',
  app_save_project_plan: () => 'authenticated-write',
  app_wave_action: (args) => (CONFIRMED_ACTIONS_BY_TOOL.app_wave_action.includes(args?.action) ? 'confirmed-write' : 'authenticated-write'),

  // Always read-only tools
  app_read_artifact: () => 'public-read',
  app_probe_fleet: () => 'public-read',
  app_scan_free_models: () => 'public-read',
  app_check_cli_freshness: () => 'public-read',
  app_run_doctor: () => 'public-read',
  app_refresh_prs: () => 'public-read',
  app_approve_pr: () => 'confirmed-write',
  app_refresh_usage: () => 'public-read',
  app_estimate_project_effort: () => 'public-read',

  // Multi-action tools (Default-Deny for ANY unknown action!)
  app_backup_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_backup_action.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_backup_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_design_system_action: (args) => {
    // CC-01: set_preferences, set_advisor_decision, and ANY unknown action require _appToken.
    if (READ_ACTIONS_BY_TOOL.app_design_system_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_kb_action: (args) => {
    const a = args?.action;
    if (['vault_rebind', 'vault_disconnect'].includes(a) || (a === 'promote' && args?.dryRun === false)) {
      return 'confirmed-write';
    }
    if (a === 'promote' && args?.dryRun === true) return 'public-read';
    if (READ_ACTIONS_BY_TOOL.app_kb_action.includes(a)) return 'public-read';
    return 'authenticated-write';
  },
  app_df_task_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_df_task_action.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_df_task_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_factory_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_factory_action.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_factory_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_project_viewer_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_project_viewer_action.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_project_viewer_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_template_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_template_action.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_template_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_project_analytics_query: (args) => {
    if (Boolean(args?.autoStart) || args?.action === 'refresh' || args?.action === 'sync') {
      return 'authenticated-write';
    }
    if (READ_ACTIONS_BY_TOOL.app_project_analytics_query.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_engineering_check: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_engineering_check.includes(args?.check)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_engineering_check.includes(args?.check)) return 'public-read';
    return 'authenticated-write';
  },
  app_mimo_desktop_gateway: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_mimo_desktop_gateway.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_mimo_desktop_gateway.includes(args?.action)) return 'authenticated-read';
    return 'authenticated-write';
  },
  app_cache_engine_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_cache_engine_action.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_cache_engine_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_todo_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_todo_action.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_todo_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_token_craft_guard_config: (args) => {
    if (READ_ACTIONS_BY_TOOL.app_token_craft_guard_config.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_token_watch: (args) => {
    if (READ_ACTIONS_BY_TOOL.app_token_watch.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_fleet_accounts: (args) => {
    if (READ_ACTIONS_BY_TOOL.app_fleet_accounts.includes(args?.action)) return 'public-read';
    if (args?.action === 'safe_export') return 'authenticated-read';
    return 'authenticated-write';
  },
  app_improvement_journal_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_improvement_journal_action.includes(args?.action)) return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_improvement_journal_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_commercial_idea_action: (args) => {
    if (CONFIRMED_ACTIONS_BY_TOOL.app_commercial_idea_action.includes(args?.action)) return 'confirmed-write';
    if (args?.action === 'save_thresholds' && typeof args?.radarScoutPath === 'string') return 'confirmed-write';
    if (READ_ACTIONS_BY_TOOL.app_commercial_idea_action.includes(args?.action)) return 'public-read';
    return 'authenticated-write';
  },
  app_self_hosted_runner_action: (args) => {
    const act = String(args?.action || '').trim();
    if (READ_ACTIONS_BY_TOOL.app_self_hosted_runner_action.includes(act)) return 'authenticated-read';
    if (CONFIRMED_ACTIONS_BY_TOOL.app_self_hosted_runner_action.includes(act)) return 'confirmed-write';
    return 'authenticated-write';
  },
  app_release_passport_action: (args) => {
    const act = String(args?.action || '').trim();
    if (READ_ACTIONS_BY_TOOL.app_release_passport_action.includes(act)) return 'authenticated-read';
    return 'authenticated-write';
  },
  app_workspace_action: (args) => {
    const a = args?.action;
    if (a === 'pick_folder' || a === 'inspect_folder' || a === 'wizard_preflight' || a === 'wizard_recommend') return 'public-read';
    if (a === 'wizard_draft_load') return 'authenticated-read';
    if (a === 'create_project' && args?.dryRun === true) return 'public-read';
    if (a === 'create_project') return 'confirmed-write';
    return 'authenticated-write';
  },
  app_ai_dialog_action: (args) => {
    if (args?.action === 'list_threads') return 'public-read';
    if (args?.action === 'delete_thread') return 'confirmed-write';
    return 'authenticated-write';
  },
  app_spec_studio_action: (args) => {
    if (args?.action === 'import_radarscout_blueprint' && args?.persist === true) return 'authenticated-write';
    if (['get_state', 'estimate_session', 'lint_spec', 'detect_boundaries', 'check_worktree', 'import_radarscout_blueprint'].includes(args?.action)) {
      return 'public-read';
    }
    if (['approve_g4', 'apply_cr'].includes(args?.action)) return 'confirmed-write';
    return 'authenticated-write';
  },
  df_import_radarscout_blueprint: () => 'public-read',
  app_df_studio_mcp_action: (args) => {
    if (args?.action === 'list_catalog') return 'public-read';
    if (args?.action === 'invoke_tool') {
      const tool = String(args?.tool || '').trim();
      if (DF_STUDIO_WRITE_TOOLS.has(tool)) return 'confirmed-write';
      if (DF_STUDIO_READ_TOOLS.has(tool)) return 'public-read';
      return 'authenticated-write';
    }
    return 'authenticated-write';
  },
  app_fleet_mcp_installer: (args) => {
    if (args?.action === 'inspect') return 'public-read';
    if (args?.action === 'apply') return 'confirmed-write';
    return 'authenticated-write';
  },
  df_code_explore: (args) => {
    const a = String(args?.action || 'explore');
    if (a === 'explore' || a === 'stats') return 'public-read';
    return 'authenticated-write';
  },
});

export function validateToolAuthPolicyDeclaration(toolName, authPolicy) {
  if (typeof authPolicy === 'function') return authPolicy;
  if (typeof authPolicy === 'string') {
    if (!AUTH_CLASSES.includes(authPolicy)) {
      throw new Error(`INVALID_TOOL_AUTH_CLASS:${toolName}:${authPolicy}`);
    }
    return () => authPolicy;
  }
  throw new Error(`INVALID_TOOL_AUTH_POLICY:${toolName}`);
}

export function resolveToolAuthClass(name, args = {}, declaredPolicy = null) {
  const norm = normalizeToolName(name);
  if (typeof declaredPolicy === 'function') {
    const cls = declaredPolicy(args);
    // Losing the legacy registry checks must not let a module weaken a built-in.
    if (Object.hasOwn(BUILTIN_TOOL_AUTH_MANIFEST, norm)) {
      const minimum = BUILTIN_TOOL_AUTH_MANIFEST[norm](args);
      const effective = AUTH_CLASSES.includes(cls) ? cls : 'authenticated-write';
      if (AUTH_CLASSES.indexOf(minimum) > AUTH_CLASSES.indexOf(effective)) {
        return { authClass: minimum, source: 'manifest', classified: AUTH_CLASSES.includes(cls) };
      }
    }
    // Default-Deny if a per-module policy returns an unknown class.
    return {
      authClass: AUTH_CLASSES.includes(cls) ? cls : 'authenticated-write',
      source: 'module',
      classified: AUTH_CLASSES.includes(cls),
    };
  }
  const manifestFn = Object.prototype.hasOwnProperty.call(BUILTIN_TOOL_AUTH_MANIFEST, norm)
    ? BUILTIN_TOOL_AUTH_MANIFEST[norm]
    : null;
  if (manifestFn) {
    const cls = manifestFn(args);
    return {
      authClass: AUTH_CLASSES.includes(cls) ? cls : 'authenticated-write',
      source: 'manifest',
      classified: AUTH_CLASSES.includes(cls),
    };
  }
  // Default-Deny: ANY unclassified tool requires authentication!
  return {
    authClass: 'authenticated-write',
    source: 'default-deny',
    classified: false,
  };
}

export async function requiresExtensionConfirmation(name, args, ctx) {
  if (normalizeToolName(name) === 'app_run_extension') {
    const extId = String(args.extensionId || '').trim();
    if (!ctx?.store) return true;
    const repoExt = await ctx.store.readRepoExtensions().catch(() => ({ extensions: [] }));
    const cfg = await ctx.store.readControlConfig().catch(() => ({ customExtensions: [] }));
    const all = [...(repoExt.extensions || []), ...(cfg.customExtensions || [])];
    const match = all.find((e) => e?.id === extId);
    return !match || match.ctrl03Safe !== true;
  }
  return false;
}

export function requiresAppToken(authClass) {
  return authClass !== 'public-read';
}

export function getAuthManifestKeys() {
  return Object.keys(BUILTIN_TOOL_AUTH_MANIFEST);
}

const AUTH_CLASS_TO_ACTION_EFFECT = Object.freeze({
  'public-read': Object.freeze({ action: 'tool:read', effectClass: 'E0_NONE' }),
  'authenticated-read': Object.freeze({ action: 'tool:read', effectClass: 'E0_NONE' }),
  'authenticated-write': Object.freeze({ action: 'tool:write', effectClass: 'E2_LOCAL_STATE' }),
  'confirmed-write': Object.freeze({ action: 'tool:confirmed_write', effectClass: 'E4_EXTERNAL_COMMITTING' }),
});

export function evaluateToolPolicyKernel({
  toolName,
  args = {},
  declaredPolicy = null,
  subject = null,
  evidence = {},
  approval = null,
  approvalStore = null,
  consumeApproval = false,
  projectId = 'v2:main',
  policy,
  nowMs = null,
  visibility = null,
  callerAudience = null,
} = {}) {
  const normalizedName = normalizeToolName(toolName);
  if (Array.isArray(visibility) && callerAudience !== null && callerAudience !== undefined) {
    const allowed = normalizeVisibilityList(visibility);
    const audience = normalizeCallerAudience(callerAudience);
    if (!allowed.includes(audience)) {
      const denyBody = {
        schemaVersion: '1.0.0',
        policyId: policy?.policyId || 'DF-CONTROL-CENTER-POLICY',
        policyVersion: policy?.policyVersion || '1.0.0',
        policyDigest: policyValueDigest(policy ?? null),
        requestDigest: policyValueDigest({ toolName: normalizedName, args, visibility: allowed, callerAudience: audience }),
        subjectDigest: policyValueDigest(subject ?? null),
        resourceDigest: policyValueDigest({ resourceType: 'TOOL', resourceId: normalizedName || 'unknown', projectId }),
        evidenceDigest: policyValueDigest(evidence ?? null),
        approvalBindingDigest: policyValueDigest({ toolName: normalizedName, audience }),
        decision: 'DENY',
        reasons: ['TOOL_VISIBILITY_DENIED'],
        obligations: [],
      };
      return {
        ...denyBody,
        decisionDigest: policyValueDigest(denyBody),
      };
    }
  }
  const { authClass } = resolveToolAuthClass(normalizedName, args, declaredPolicy);
  if (!Object.hasOwn(AUTH_CLASS_TO_ACTION_EFFECT, authClass)) {
    throw new Error(`UNKNOWN_AUTH_CLASS:${authClass}`);
  }
  const mapped = AUTH_CLASS_TO_ACTION_EFFECT[authClass];
  const effectClass = EFFECT_CLASSES.includes(mapped.effectClass) ? mapped.effectClass : 'E2_LOCAL_STATE';
  const payloadDigest = policyValueDigest({ toolName: normalizedName, args });
  if (args && typeof args.targetHost === 'string' && args.targetHost.trim()) {
    const roeCheck = evaluateToolTargetRoe({
      targetHost: args.targetHost,
      targetPath: typeof args.targetPath === 'string' ? args.targetPath : '',
      allowlistCsv: typeof args.allowlistCsv === 'string' ? args.allowlistCsv : '',
      forbiddenPatterns: Array.isArray(args.forbiddenPatterns) ? args.forbiddenPatterns : [],
      blackouts: Array.isArray(args.blackouts) ? args.blackouts : [],
      nowUtc: typeof args.nowUtc === 'string' ? args.nowUtc : '',
    });
    if (!roeCheck.allowed) {
      throw new Error(`ROE_POLICY_DENIED:${roeCheck.code}`);
    }
  }
  if (Object.hasOwn(evidence, 'payloadDigest') && evidence.payloadDigest !== payloadDigest) {
    throw new Error('PAYLOAD_DIGEST_MISMATCH');
  }
  // Never silently synthesize privileged identity or NORMAL emergency state when caller omits them (P1-04).
  const safeSubject = subject && typeof subject === 'object' ? subject : {
    subjectId: '',
    role: '',
    capabilities: [],
    projectId: '',
  };
  const authoritativeEmergencyState = typeof evidence.emergencyState === 'string' && evidence.emergencyState
    ? evidence.emergencyState
    : 'UNKNOWN';
  return evaluatePolicyKernel({
    schemaVersion: '1.0.0',
    action: mapped.action,
    effectClass,
    subject: {
      subjectId: safeSubject.subjectId || '',
      role: safeSubject.role || '',
      capabilities: Array.isArray(safeSubject.capabilities) ? safeSubject.capabilities : [],
      projectId: safeSubject.projectId || '',
    },
    resource: {
      resourceType: 'TOOL',
      resourceId: normalizedName || 'unknown',
      projectId,
      revisionDigest: evidence.revisionDigest || payloadDigest,
    },
    evidence: {
      ...evidence,
      emergencyState: authoritativeEmergencyState,
      payloadDigest,
    },
    ...(approval ? { approval } : {}),
  }, policy, { approvalStore, consumeApproval, nowMs });
}

function evaluateToolTargetRoe({ targetHost, targetPath = '', allowlistCsv = '', forbiddenPatterns = [], blackouts = [], nowUtc = '' } = {}) {
  const parsed = parseAllowlistCsvFailClosed(allowlistCsv, { allowWildcard: false });
  if (!parsed.ok) return { allowed: false, code: parsed.code };
  return evaluateRoePolicy({ targetHost, targetPath, allowlist: parsed.entries, forbiddenPatterns, blackouts, nowUtc });
}
