/**
 * ARBITER Core Ledger schema definitions and deterministic task state machine tables.
 */

export const SCHEMA_VERSION = 4;

export const TASK_STATES = Object.freeze([
  'QUEUED',
  'LEASED',
  'RUNNING',
  'PAUSED',
  'VERIFYING',
  'IN_REVIEW',
  'REWORK',
  'TRAIN_QUEUED',
  'READY_FOR_OWNER',
  'MERGED',
  'RECONCILING_UNKNOWN',
  'BLOCKED',
  'NEEDS_OWNER',
  'CANCELLED'
]);

export const ACTIVE_TASK_STATES = Object.freeze([
  'LEASED',
  'RUNNING',
  'PAUSED',
  'VERIFYING',
  'IN_REVIEW',
  'REWORK',
  'TRAIN_QUEUED',
  'READY_FOR_OWNER',
  'RECONCILING_UNKNOWN'
]);

export const TERMINAL_STATES = Object.freeze(['MERGED', 'CANCELLED']);

export const ALLOWED_TRANSITIONS = Object.freeze({
  QUEUED: Object.freeze(['LEASED', 'BLOCKED', 'CANCELLED']),
  LEASED: Object.freeze(['RUNNING', 'PAUSED', 'QUEUED', 'RECONCILING_UNKNOWN', 'CANCELLED']),
  RUNNING: Object.freeze(['PAUSED', 'VERIFYING', 'RECONCILING_UNKNOWN', 'REWORK', 'NEEDS_OWNER', 'CANCELLED']),
  PAUSED: Object.freeze(['LEASED', 'RUNNING', 'QUEUED', 'REWORK', 'NEEDS_OWNER', 'CANCELLED']),
  RECONCILING_UNKNOWN: Object.freeze(['QUEUED', 'NEEDS_OWNER', 'CANCELLED']),
  VERIFYING: Object.freeze(['IN_REVIEW', 'REWORK', 'NEEDS_OWNER', 'CANCELLED']),
  IN_REVIEW: Object.freeze(['TRAIN_QUEUED', 'REWORK', 'NEEDS_OWNER', 'CANCELLED']),
  REWORK: Object.freeze(['LEASED', 'NEEDS_OWNER', 'BLOCKED', 'CANCELLED']),
  TRAIN_QUEUED: Object.freeze(['READY_FOR_OWNER', 'REWORK', 'NEEDS_OWNER', 'CANCELLED']),
  READY_FOR_OWNER: Object.freeze(['MERGED', 'REWORK', 'CANCELLED']),
  BLOCKED: Object.freeze(['QUEUED', 'NEEDS_OWNER', 'CANCELLED']),
  NEEDS_OWNER: Object.freeze(['QUEUED', 'REWORK', 'CANCELLED']),
  MERGED: Object.freeze([]),
  CANCELLED: Object.freeze([])
});

export const CHANNELS = Object.freeze(['CLI', 'API', 'IDE_RELAY', 'LOCAL']);
export const EFFECT_STATES = Object.freeze([
  'NONE',
  'POSSIBLE',
  'APPLIED',
  'INDETERMINATE',
  'UNKNOWN_PENDING',
  'DIFF_CAPTURED',
  'NO_EFFECT_PROVEN',
  'UNCONFIRMED_EFFECT'
]);
export const EFFECT_AXIS_4 = Object.freeze(['NONE', 'POSSIBLE', 'APPLIED', 'INDETERMINATE']);
export const CANCEL_INTENTS = Object.freeze([
  'NONE',
  'GRACEFUL',
  'IMMEDIATE',
  'CANCEL_REQUESTED',
  'STOP_UNCONFIRMED',
  'STOPPED'
]);
export const RUN_STATES = Object.freeze([
  'STARTING',
  'RUNNING',
  'PAUSED',
  'INTERRUPTED',
  'SUCCEEDED',
  'FAILED',
  'TIMED_OUT',
  'KILLED',
  'UNKNOWN_PROCESS'
]);
export const HEALTH_LIGHTS = Object.freeze(['GREEN', 'RED']);
export const PERMIT_STATES = Object.freeze(['ISSUED', 'CONSUMED', 'EXPIRED', 'REVOKED']);
export const RESERVATION_STATES = Object.freeze([
  'ACTIVE',
  'SETTLED',
  'RELEASED',
  'INVALIDATED_SPEC_EPOCH',
  'UNRESOLVED'
]);
export const CLI_FRESHNESS_STATES = Object.freeze([
  'UP_TO_DATE',
  'UPDATE_AVAILABLE',
  'NOT_INSTALLED',
  'CHECK_FAILED',
  'NOT_CHECKED'
]);

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS coordinator_leases (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    principal_id    TEXT NOT NULL,
    pid             INTEGER NOT NULL,
    pid_start_utc   TEXT NOT NULL,
    boot_id         TEXT NOT NULL,
    lease_epoch     INTEGER NOT NULL DEFAULT 1,
    heartbeat_utc   TEXT NOT NULL,
    expires_utc     TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS waves (
    wave_id         TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL,
    repo_root       TEXT NOT NULL,
    target_mode     TEXT NOT NULL CHECK (target_mode IN ('AUTO_WAVE','MANUAL_RELAY','HYBRID')),
    spec_epoch      TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('PLANNED','ACTIVE','PAUSED','STOPPED','COMPLETED')),
    budget_cap_usd  REAL NOT NULL,
    spent_usd       REAL NOT NULL DEFAULT 0,
    created_at_utc  TEXT NOT NULL,
    updated_at_utc  TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS tasks (
    task_id             TEXT PRIMARY KEY,
    project_id          TEXT NOT NULL,
    wave_id             TEXT REFERENCES waves(wave_id),
    title               TEXT NOT NULL,
    owner_role          TEXT NOT NULL CHECK (owner_role IN ('LEAD_HYBRID','WORKER')) DEFAULT 'WORKER',
    tier                TEXT NOT NULL CHECK (tier IN ('C1','C2','C3')),
    risk_profile        TEXT NOT NULL CHECK (risk_profile IN ('Lite','Standard','Full')),
    data_class          TEXT NOT NULL CHECK (data_class IN ('PUBLIC','INTERNAL','CONFIDENTIAL','RESTRICTED')),
    autonomy_mode       TEXT NOT NULL CHECK (autonomy_mode IN ('A0','A1','A2','A3')),
    spec_epoch          TEXT NOT NULL,
    rules_pin           TEXT NOT NULL,
    kb_pin_json         TEXT NOT NULL,
    write_set_json      TEXT NOT NULL,
    deny_set_json       TEXT NOT NULL,
    task_packet_json    TEXT NOT NULL,
    lifecycle_state     TEXT NOT NULL,
    effect_state        TEXT NOT NULL DEFAULT 'NONE',
    cancel_intent       TEXT NOT NULL DEFAULT 'NONE',
    cancel_epoch        INTEGER NOT NULL DEFAULT 0,
    base_sha            TEXT NOT NULL,
    head_sha            TEXT,
    worktree_path       TEXT,
    branch_name         TEXT,
    revision_count      INTEGER NOT NULL DEFAULT 0,
    max_revisions       INTEGER NOT NULL DEFAULT 3,
    budget_cap_usd      REAL NOT NULL,
    expected_version    INTEGER NOT NULL DEFAULT 1,
    created_at_utc      TEXT NOT NULL,
    updated_at_utc      TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS assignments (
    assignment_id       TEXT PRIMARY KEY,
    task_id             TEXT NOT NULL REFERENCES tasks(task_id),
    revision_no         INTEGER NOT NULL,
    attempt_no          INTEGER NOT NULL DEFAULT 1,
    provider_id         TEXT NOT NULL,
    model_id            TEXT NOT NULL,
    channel             TEXT NOT NULL CHECK (channel IN ('CLI','API','IDE_RELAY','LOCAL')),
    auth_mode_actual    TEXT NOT NULL,
    fencing_token       TEXT NOT NULL UNIQUE,
    lease_epoch         INTEGER NOT NULL,
    status              TEXT NOT NULL CHECK (status IN ('CREATED','ACTIVE','COMPLETED','FAILED','SUPERSEDED','RECONCILING')),
    routing_reason      TEXT NOT NULL,
    fallback_chain_json TEXT NOT NULL DEFAULT '[]',
    started_at_utc      TEXT NOT NULL,
    finished_at_utc     TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS runs (
    run_id              TEXT PRIMARY KEY,
    assignment_id       TEXT NOT NULL REFERENCES assignments(assignment_id),
    task_id             TEXT NOT NULL REFERENCES tasks(task_id),
    provider_id         TEXT NOT NULL,
    model_id            TEXT NOT NULL,
    channel             TEXT NOT NULL CHECK (channel IN ('CLI','API','IDE_RELAY','LOCAL')),
    effort_level        TEXT NOT NULL DEFAULT 'default',
    state               TEXT NOT NULL CHECK (state IN ('STARTING','RUNNING','PAUSED','INTERRUPTED','SUCCEEDED','FAILED','TIMED_OUT','KILLED','UNKNOWN_PROCESS')),
    os_pid              INTEGER,
    os_pid_start_utc    TEXT,
    boot_id             TEXT,
    external_session_id TEXT,
    stdout_log_path     TEXT NOT NULL,
    stderr_log_path     TEXT NOT NULL,
    progress_cursor     INTEGER NOT NULL DEFAULT 0,
    last_progress_utc   TEXT NOT NULL,
    last_probe_utc      TEXT NOT NULL,
    probe_fail_streak   INTEGER NOT NULL DEFAULT 0,
    tokens_in           INTEGER NOT NULL DEFAULT 0,
    tokens_cached       INTEGER NOT NULL DEFAULT 0,
    tokens_out          INTEGER NOT NULL DEFAULT 0,
    quota_units         REAL NOT NULL DEFAULT 0,
    cost_usd_actual     REAL,
    cost_usd_estimated  REAL NOT NULL DEFAULT 0,
    cache_savings_usd   REAL NOT NULL DEFAULT 0,
    duration_sec        REAL NOT NULL DEFAULT 0,
    loc_added           INTEGER NOT NULL DEFAULT 0,
    loc_deleted         INTEGER NOT NULL DEFAULT 0,
    waste_ratio         REAL NOT NULL DEFAULT 0,
    waste_signals_json  TEXT NOT NULL DEFAULT '[]',
    error_code          TEXT,
    result_json         TEXT,
    created_at_utc      TEXT NOT NULL,
    finished_at_utc     TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS model_telemetry_stats (
    provider_id          TEXT NOT NULL,
    model_id             TEXT NOT NULL,
    channel              TEXT NOT NULL CHECK (channel IN ('CLI','API','IDE_RELAY','LOCAL')),
    effort_level         TEXT NOT NULL DEFAULT 'default',
    enabled              INTEGER NOT NULL DEFAULT 1,
    health_light         TEXT NOT NULL CHECK (health_light IN ('GREEN','RED')) DEFAULT 'RED',
    health_reason        TEXT NOT NULL DEFAULT 'NOT_PROBED',
    cli_version          TEXT,
    cli_latest_version   TEXT,
    cli_freshness_status TEXT NOT NULL DEFAULT 'NOT_CHECKED' CHECK (cli_freshness_status IN ('UP_TO_DATE','UPDATE_AVAILABLE','NOT_INSTALLED','CHECK_FAILED','NOT_CHECKED')),
    cli_last_checked_utc TEXT,
    runs_total           INTEGER NOT NULL DEFAULT 0,
    runs_succeeded       INTEGER NOT NULL DEFAULT 0,
    first_pass_count     INTEGER NOT NULL DEFAULT 0,
    reworks_count        INTEGER NOT NULL DEFAULT 0,
    scope_violations     INTEGER NOT NULL DEFAULT 0,
    oracle_failures      INTEGER NOT NULL DEFAULT 0,
    timeouts_or_crashes  INTEGER NOT NULL DEFAULT 0,
    tokens_in_total      INTEGER NOT NULL DEFAULT 0,
    tokens_cached_total  INTEGER NOT NULL DEFAULT 0,
    tokens_out_total     INTEGER NOT NULL DEFAULT 0,
    cost_usd_total       REAL NOT NULL DEFAULT 0,
    cache_savings_total  REAL NOT NULL DEFAULT 0,
    avg_duration_sec     REAL NOT NULL DEFAULT 0,
    avg_tokens_per_sec   REAL NOT NULL DEFAULT 0,
    composite_score      REAL NOT NULL DEFAULT 0,
    waste_ratio_avg      REAL NOT NULL DEFAULT 0,
    domain_scores_json   TEXT NOT NULL DEFAULT '{}',
    last_run_utc         TEXT,
    updated_at_utc       TEXT NOT NULL,
    PRIMARY KEY (provider_id, model_id, channel, effort_level)
) STRICT;

CREATE TABLE IF NOT EXISTS reviews (
    review_id               TEXT PRIMARY KEY,
    task_id                 TEXT NOT NULL REFERENCES tasks(task_id),
    assignment_id           TEXT NOT NULL REFERENCES assignments(assignment_id),
    reviewer_provider_id    TEXT NOT NULL,
    reviewer_model_id       TEXT NOT NULL,
    reviewer_vendor_family  TEXT NOT NULL,
    author_vendor_family    TEXT NOT NULL,
    independence_score      REAL NOT NULL,
    head_sha                TEXT NOT NULL,
    base_sha                TEXT,
    spec_epoch              TEXT,
    diff_digest             TEXT NOT NULL,
    verdict                 TEXT NOT NULL CHECK (verdict IN ('APPROVE','CHANGES_REQUESTED','REJECT','SUPERSEDED')),
    findings_json           TEXT NOT NULL,
    disagreement_notes      TEXT,
    created_at_utc          TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS events (
    seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id            TEXT NOT NULL UNIQUE,
    correlation_id      TEXT NOT NULL,
    task_id             TEXT,
    run_id              TEXT,
    event_type          TEXT NOT NULL,
    payload_json        TEXT NOT NULL,
    prev_hash           TEXT NOT NULL,
    event_hash          TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bus_messages (
    msg_id              TEXT PRIMARY KEY,
    task_id             TEXT NOT NULL REFERENCES tasks(task_id),
    from_actor          TEXT NOT NULL,
    to_actor            TEXT NOT NULL,
    msg_type            TEXT NOT NULL CHECK (msg_type IN ('PEER_QUESTION','CONTRACT_RFC','BLOCKER','COUNCIL_VOTE')),
    hop_no              INTEGER NOT NULL CHECK (hop_no BETWEEN 1 AND 4),
    tokens_est          INTEGER NOT NULL,
    artifact_ref_json   TEXT NOT NULL DEFAULT '[]',
    body_sanitized      TEXT NOT NULL,
    binding             INTEGER NOT NULL DEFAULT 0 CHECK (binding = 0),
    created_at_utc      TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS merge_train (
    train_id            TEXT PRIMARY KEY,
    task_id             TEXT NOT NULL REFERENCES tasks(task_id),
    head_sha            TEXT NOT NULL,
    base_sha            TEXT NOT NULL,
    merge_result_sha    TEXT,
    spec_epoch          TEXT NOT NULL,
    permit_json         TEXT,
    high_trust_change   INTEGER NOT NULL DEFAULT 0,
    status              TEXT NOT NULL CHECK (status IN ('WAITING','TESTING','PASSED','FAILED_BISECTED','READY_FOR_OWNER','MERGED','SUPERSEDED')),
    position            INTEGER NOT NULL,
    created_at_utc      TEXT NOT NULL,
    updated_at_utc      TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS permits (
    permit_id             TEXT PRIMARY KEY,
    operation_key         TEXT NOT NULL UNIQUE,
    project_id            TEXT NOT NULL,
    task_id               TEXT REFERENCES tasks(task_id),
    spec_epoch            TEXT NOT NULL DEFAULT 'v1',
    target                TEXT NOT NULL DEFAULT 'DISPATCH',
    data_class            TEXT NOT NULL DEFAULT 'INTERNAL',
    write_scope_digest    TEXT,
    card_hash             TEXT NOT NULL,
    budget_reservation_id TEXT,
    nonce                 TEXT NOT NULL UNIQUE,
    state                 TEXT NOT NULL CHECK (state IN ('ISSUED','CONSUMED','EXPIRED','REVOKED')) DEFAULT 'ISSUED',
    issued_by             TEXT NOT NULL DEFAULT 'owner',
    expires_utc           TEXT NOT NULL,
    consumed_utc          TEXT,
    created_at_utc        TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS reservations (
    reservation_id        TEXT PRIMARY KEY,
    project_id            TEXT NOT NULL,
    wave_id               TEXT REFERENCES waves(wave_id),
    task_id               TEXT REFERENCES tasks(task_id),
    run_id                TEXT,
    spec_epoch            TEXT NOT NULL DEFAULT 'v1',
    cap_usd               REAL NOT NULL,
    settled_usd           REAL NOT NULL DEFAULT 0,
    unresolved_usd        REAL NOT NULL DEFAULT 0,
    usage_unknown         INTEGER NOT NULL DEFAULT 0,
    state                 TEXT NOT NULL CHECK (state IN ('ACTIVE','SETTLED','RELEASED','INVALIDATED_SPEC_EPOCH','UNRESOLVED')) DEFAULT 'ACTIVE',
    created_at_utc        TEXT NOT NULL,
    updated_at_utc        TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS project_budgets (
    project_id                  TEXT NOT NULL,
    spec_epoch                  TEXT NOT NULL,
    approved_cap_usd            REAL NOT NULL,
    settled_usd                 REAL NOT NULL DEFAULT 0,
    unresolved_liability_usd    REAL NOT NULL DEFAULT 0,
    accepted_outcomes           INTEGER NOT NULL DEFAULT 0,
    total_spend_with_rework_usd REAL NOT NULL DEFAULT 0,
    max_concurrent_runs         INTEGER NOT NULL DEFAULT 32,
    updated_at_utc              TEXT NOT NULL,
    PRIMARY KEY (project_id, spec_epoch)
) STRICT;

CREATE TABLE IF NOT EXISTS dispatch_outbox (
    outbox_id             TEXT PRIMARY KEY,
    operation_key         TEXT NOT NULL UNIQUE,
    project_id            TEXT NOT NULL,
    task_id               TEXT NOT NULL REFERENCES tasks(task_id),
    assignment_id         TEXT NOT NULL REFERENCES assignments(assignment_id),
    run_id                TEXT NOT NULL,
    permit_id             TEXT NOT NULL REFERENCES permits(permit_id),
    reservation_id        TEXT NOT NULL REFERENCES reservations(reservation_id),
    card_hash             TEXT NOT NULL,
    effect_axis           TEXT NOT NULL CHECK (effect_axis IN ('NONE','POSSIBLE','APPLIED','INDETERMINATE')) DEFAULT 'NONE',
    cancel_state          TEXT NOT NULL DEFAULT 'NONE',
    stop_epoch            INTEGER NOT NULL DEFAULT 0,
    status                TEXT NOT NULL DEFAULT 'PENDING_DISPATCH',
    recovery_reason       TEXT,
    classification_json   TEXT,
    created_at_utc        TEXT NOT NULL,
    updated_at_utc        TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS pilot_submissions (
    submission_id         TEXT PRIMARY KEY,
    task_id               TEXT NOT NULL REFERENCES tasks(task_id),
    revision_no           INTEGER NOT NULL,
    attempt_no            INTEGER NOT NULL,
    provider_id           TEXT NOT NULL,
    ack_line              TEXT NOT NULL,
    body_sha256           TEXT NOT NULL,
    claims_json           TEXT NOT NULL DEFAULT '[]',
    status                TEXT NOT NULL CHECK (status IN ('ACCEPTED','REJECTED','LATE_AUDIT','QUARANTINED_DIVERGENCE')),
    reason                TEXT,
    created_at_utc        TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_tasks_state ON tasks(project_id, lifecycle_state);
CREATE INDEX IF NOT EXISTS idx_runs_model ON runs(provider_id, model_id, created_at_utc);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id, seq);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(event_type, seq);
CREATE INDEX IF NOT EXISTS idx_assignments_task ON assignments(task_id, status);
CREATE INDEX IF NOT EXISTS idx_merge_train_status ON merge_train(status, position);
CREATE INDEX IF NOT EXISTS idx_permits_project_state ON permits(project_id, state);
CREATE INDEX IF NOT EXISTS idx_reservations_project_epoch_state ON reservations(project_id, spec_epoch, state);
CREATE INDEX IF NOT EXISTS idx_outbox_task_status ON dispatch_outbox(task_id, status);
CREATE INDEX IF NOT EXISTS idx_pilot_task_rev_att ON pilot_submissions(task_id, revision_no, attempt_no);
`;
