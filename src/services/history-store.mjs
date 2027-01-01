import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CliError } from './cli-v1.mjs';
import { sha256 } from './files.mjs';
import { canonicalizeUrl, normalizeSourceText } from './source.mjs';

export const CURRENT_SCHEMA_VERSION = 1;

export const VALID_HISTORY_STATUSES = new Set([
  'reserved',
  'prepared',
  'dispatching',
  'dispatch_unknown',
  'failed',
  'completed',
  'cleaned',
]);

const PRE_EFFECT_FAILURE_CODES = new Set([
  'binary_missing',
  'settings_missing',
  'credential_missing',
  'start_failed',
  'prepare_failed',
  'preflight_failed',
  'account_unavailable',
  'disabled',
  'not_authenticated',
  'usage_limit_exceeded',
  'rate_limited',
]);

const BLOCKING_RERENDER_STATUSES = new Set([
  'reserved',
  'prepared',
  'dispatching',
  'dispatch_unknown',
]);

const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function isBusyError(err) {
  if (!err) return false;
  const msg = String(err.message ?? '').toLowerCase();
  return (
    err.errcode === 5
    || err.errcode === 6
    || msg.includes('database is locked')
    || msg.includes('database table is locked')
    || msg.includes('sqlite_busy')
  );
}

function isUniqueConstraintError(err) {
  if (!err) return false;
  const msg = String(err.message ?? '').toLowerCase();
  return err.errcode === 19 || err.errcode === 2067 || msg.includes('unique constraint failed');
}

function runWithBusyRetry(fn, maxAttempts = 30) {
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      attempt += 1;
      if (!isBusyError(err) || attempt >= maxAttempts) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 25);
      sleepSync(Math.min(200, 15 * attempt + jitter));
    }
  }
}

function withImmediateTransaction(db, fn) {
  return runWithBusyRetry(() => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if SQLite already aborted the transaction.
      }
      throw err;
    }
  });
}

const MIGRATIONS = Object.freeze([
  {
    version: 1,
    name: '001_dedup_history',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS run_history (
          run_id TEXT PRIMARY KEY,
          request_id TEXT,
          correlation_id TEXT,
          workflow_scope TEXT NOT NULL DEFAULT 'default',
          dedup_policy TEXT NOT NULL DEFAULT 'default' CHECK (dedup_policy IN ('default', 'source_only')),
          dedup_key TEXT NOT NULL,
          source_key TEXT NOT NULL,
          source_hash TEXT,
          template_id TEXT NOT NULL,
          template_version TEXT,
          language TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('reserved', 'prepared', 'dispatching', 'dispatch_unknown', 'failed', 'completed', 'cleaned')),
          artifact_id TEXT,
          parent_run_id TEXT,
          lineage_decision TEXT,
          lineage_reason TEXT,
          reservation_active INTEGER NOT NULL DEFAULT 1 CHECK (reservation_active IN (0, 1)),
          release_reason TEXT,
          provenance_json TEXT,
          legacy_ref TEXT,
          imported_from_request_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_run_history_active_dedup_key
          ON run_history(dedup_key)
          WHERE reservation_active = 1;

        CREATE UNIQUE INDEX IF NOT EXISTS idx_run_history_active_source_only
          ON run_history(workflow_scope, source_key)
          WHERE reservation_active = 1 AND dedup_policy = 'source_only';

        CREATE INDEX IF NOT EXISTS idx_run_history_source_key
          ON run_history(source_key);

        CREATE INDEX IF NOT EXISTS idx_run_history_template_id
          ON run_history(template_id);

        CREATE INDEX IF NOT EXISTS idx_run_history_status
          ON run_history(status);

        CREATE INDEX IF NOT EXISTS idx_run_history_created_at
          ON run_history(created_at);

        CREATE INDEX IF NOT EXISTS idx_run_history_workflow_source
          ON run_history(workflow_scope, source_key);

        CREATE INDEX IF NOT EXISTS idx_run_history_request_id
          ON run_history(request_id)
          WHERE request_id IS NOT NULL;

        CREATE TABLE IF NOT EXISTS history_imports (
          request_id TEXT PRIMARY KEY,
          manifest_digest TEXT NOT NULL,
          imported_count INTEGER NOT NULL,
          skipped_existing_count INTEGER NOT NULL,
          manual_review_count INTEGER NOT NULL,
          result_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
]);

export function normalizeDedupPolicy(raw) {
  if (raw === undefined || raw === null || raw === '') return 'default';
  if (raw === 'default' || raw === 'source_template_language') return 'default';
  if (raw === 'source_only') return 'source_only';
  throw new CliError('invalid_arguments', `Unsupported dedup policy: ${raw}. Use default or source_only`, {
    exitCode: 2,
    retryable: false,
  });
}

export function normalizeWorkflowScope(raw) {
  if (raw === undefined || raw === null || raw === '') return 'default';
  if (typeof raw !== 'string' || !/^\S{1,128}$/.test(raw)) {
    throw new CliError('invalid_arguments', '--workflow-scope must be 1-128 non-whitespace characters', {
      exitCode: 2,
      retryable: false,
    });
  }
  return raw;
}

export function computeDedupKey({ workflowScope, dedupPolicy, sourceKey, templateId, language, presentation, episodeScope }) {
  const scope = normalizeWorkflowScope(workflowScope);
  const policy = normalizeDedupPolicy(dedupPolicy);
  if (policy === 'source_only') {
    const key = ['v1', 'source_only', scope, sourceKey];
    if (episodeScope) key.push(episodeScope);
    return JSON.stringify(key);
  }
  const key = ['v1', 'default', scope, sourceKey, templateId, language];
  if (typeof presentation?.chibi === 'boolean') key.push(presentation.chibi);
  if (/^[a-f0-9]{64}$/.test(presentation?.chibiProfileHash ?? '')) key.push(presentation.chibiProfileHash);
  if (episodeScope) key.push(episodeScope);
  return JSON.stringify(key);
}

export function resolveSourceKey(snapshot, explicitSourceKey) {
  if (typeof explicitSourceKey === 'string' && explicitSourceKey.trim()) {
    return explicitSourceKey.trim();
  }
  if (typeof snapshot?.sourceKey === 'string' && snapshot.sourceKey.trim()) {
    return snapshot.sourceKey.trim();
  }
  if (snapshot?.kind === 'url') {
    const rawUrl = snapshot.provenance?.finalUrl ?? snapshot.provenance?.url ?? snapshot.provenance?.originalUrl;
    if (typeof rawUrl === 'string' && rawUrl.trim()) {
      try {
        return canonicalizeUrl(rawUrl);
      } catch {
        // Fall back to content hash below if URL cannot be parsed.
      }
    }
  }
  if (typeof snapshot?.sourceHash === 'string' && /^[0-9a-f]{64}$/.test(snapshot.sourceHash)) {
    return snapshot.sourceHash;
  }
  if (typeof snapshot?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(snapshot.sha256)) {
    return snapshot.sha256;
  }
  return sha256(normalizeSourceText(snapshot?.text ?? ''));
}

export function resolveSourceHash(snapshot) {
  if (typeof snapshot?.sourceHash === 'string' && /^[0-9a-f]{64}$/.test(snapshot.sourceHash)) {
    return snapshot.sourceHash;
  }
  if (typeof snapshot?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(snapshot.sha256)) {
    return snapshot.sha256;
  }
  return sha256(normalizeSourceText(snapshot?.text ?? ''));
}

function hasTable(db, name) {
  return Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
  );
}

function readInstalledSchemaVersion(db) {
  const userVersionRow = db.prepare('PRAGMA user_version').get();
  const userVersion = Number(userVersionRow?.user_version ?? 0);
  let maxMigration = 0;
  if (hasTable(db, 'schema_migrations')) {
    const row = db.prepare('SELECT MAX(version) AS max_version FROM schema_migrations').get();
    maxMigration = Number(row?.max_version ?? 0);
  }
  return Math.max(userVersion, maxMigration);
}

function assertSupportedSchemaVersion(db) {
  const version = readInstalledSchemaVersion(db);
  if (version > CURRENT_SCHEMA_VERSION) {
    throw new CliError(
      'unsupported_schema_version',
      `History database schema version ${version} is newer than supported version ${CURRENT_SCHEMA_VERSION}; pausing dedup-dependent operations to prevent corruption or duplicate dispatch`,
      {
        exitCode: 3,
        retryable: false,
        details: {
          dbVersion: version,
          supportedVersion: CURRENT_SCHEMA_VERSION,
        },
      },
    );
  }
  return version;
}

function applyMigrations(db) {
  withImmediateTransaction(db, () => {
    assertSupportedSchemaVersion(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at_utc TEXT NOT NULL
      );
    `);

    const appliedRows = db.prepare('SELECT version FROM schema_migrations').all();
    const appliedSet = new Set(appliedRows.map((row) => Number(row.version)));
    const insertMigration = db.prepare(
      'INSERT INTO schema_migrations (version, name, applied_at_utc) VALUES (?, ?, ?)',
    );

    const now = new Date().toISOString();
    for (const migration of MIGRATIONS) {
      if (appliedSet.has(migration.version)) continue;
      migration.up(db);
      insertMigration.run(migration.version, migration.name, now);
    }
    db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
  });
}

function withDatabase(dbPath, { readonly = false, createIfMissing = true } = {}, fn) {
  const resolved = resolve(dbPath);
  if (!existsSync(resolved) && !createIfMissing) {
    return null;
  }
  if (createIfMissing) {
    const dir = dirname(resolved);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Ignore chmod failure on restricted filesystems.
    }
  }
  let db;
  try {
    db = readonly ? new DatabaseSync(resolved, { readOnly: true }) : new DatabaseSync(resolved);
    db.exec('PRAGMA busy_timeout = 5000;');
    if (!readonly) {
      runWithBusyRetry(() => {
        db.exec('PRAGMA journal_mode = WAL;');
      });
      db.exec('PRAGMA foreign_keys = ON;');
      db.exec('PRAGMA synchronous = NORMAL;');
      const currentVersion = assertSupportedSchemaVersion(db);
      if (currentVersion < CURRENT_SCHEMA_VERSION) {
        applyMigrations(db);
      }
      if (existsSync(resolved)) {
        try {
          chmodSync(resolved, 0o600);
        } catch {
          // Ignore chmod failure on restricted filesystems.
        }
      }
    } else {
      assertSupportedSchemaVersion(db);
    }
    return fn(db);
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function sanitizeProvenance(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const FORBIDDEN_KEYS = new Set(['text', 'prompt', 'rawPrompt', 'rawContent', 'content', 'body', 'html', 'sourceText']);
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = typeof value === 'string' && value.length > 512 ? value.slice(0, 512) : value;
    } else if (Array.isArray(value)) {
      out[key] = value
        .filter((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
        .slice(0, 20);
    }
  }
  return Object.keys(out).length ? out : null;
}

function formatHistoryRow(row) {
  if (!row) return null;
  let provenance = null;
  if (row.provenance_json) {
    try {
      provenance = sanitizeProvenance(JSON.parse(row.provenance_json));
    } catch {
      provenance = null;
    }
  }
  return {
    runId: row.run_id,
    sourceKey: row.source_key,
    templateId: row.template_id,
    templateVersion: row.template_version ?? null,
    language: row.language,
    status: row.status,
    artifactId: row.artifact_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    workflowScope: row.workflow_scope,
    dedupPolicy: row.dedup_policy,
    sourceHash: row.source_hash ?? null,
    parentRunId: row.parent_run_id ?? null,
    lineageDecision: row.lineage_decision ?? null,
    lineageReason: row.lineage_reason ?? null,
    reservationActive: Boolean(row.reservation_active),
    ...(row.legacy_ref ? { legacyRef: row.legacy_ref } : {}),
    ...(provenance ? { provenance } : {}),
  };
}

function dedupReasonFor(holdingRow, requestedPolicy) {
  if (holdingRow.status === 'dispatch_unknown') return 'dedup_dispatch_unknown';
  if (holdingRow.status === 'cleaned') return 'dedup_cleaned';
  if (requestedPolicy === 'source_only' || holdingRow.dedup_policy === 'source_only') return 'dedup_source_only';
  if (holdingRow.status === 'completed') return 'dedup_completed';
  return 'dedup_reserved';
}

function isVerifiedPreEffectRun(run) {
  if (!run || run.state !== 'failed') return false;
  const attempts = Array.isArray(run.attempts) ? run.attempts : [];
  if (attempts.length === 0) return true;
  return attempts.every((attempt) => (
    attempt.state === 'failed'
    && !attempt.gatewayRunId
    && !attempt.requestId
    && typeof attempt.code === 'string'
    && PRE_EFFECT_FAILURE_CODES.has(attempt.code)
  ));
}

function canonicalizeForDigest(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalizeForDigest);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = canonicalizeForDigest(value[key]);
  }
  return out;
}

function validateImportRecord(raw, index, manifestProvenance) {
  const missingFields = [];
  const reasons = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      report: {
        index,
        runId: null,
        missingFields: ['runId', 'sourceKey', 'templateId', 'language', 'status', 'createdAt'],
        reasons: ['record_not_object'],
      },
    };
  }

  const runId = typeof raw.runId === 'string' ? raw.runId.trim() : '';
  const sourceKey = typeof raw.sourceKey === 'string' ? raw.sourceKey.trim() : '';
  const templateId = typeof raw.templateId === 'string' ? raw.templateId.trim() : '';
  const language = typeof raw.language === 'string' ? raw.language.trim() : '';
  const status = typeof raw.status === 'string' ? raw.status.trim() : '';
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt.trim() : '';

  if (!runId || !/^\S{1,128}$/.test(runId)) missingFields.push('runId');
  if (!sourceKey || sourceKey.length > 512 || /[\r\n]/.test(sourceKey)) missingFields.push('sourceKey');
  if (!templateId || !/^\S{1,128}$/.test(templateId)) missingFields.push('templateId');
  if (!language || !/^[a-zA-Z0-9_-]{2,16}$/.test(language)) missingFields.push('language');
  if (!status || !VALID_HISTORY_STATUSES.has(status)) missingFields.push('status');
  if (!createdAt || Number.isNaN(Date.parse(createdAt))) missingFields.push('createdAt');

  if (raw.verified === false) {
    reasons.push('unverified_record');
  }

  const sourceHash = raw.sourceHash ?? null;
  if (sourceHash !== null && (typeof sourceHash !== 'string' || !/^[0-9a-f]{64}$/.test(sourceHash))) {
    reasons.push('invalid_source_hash');
  }

  let dedupPolicy = 'default';
  try {
    dedupPolicy = normalizeDedupPolicy(raw.dedupPolicy);
  } catch {
    reasons.push('invalid_dedup_policy');
  }

  let workflowScope = 'default';
  try {
    workflowScope = normalizeWorkflowScope(raw.workflowScope);
  } catch {
    reasons.push('invalid_workflow_scope');
  }

  if (missingFields.length > 0 || reasons.length > 0) {
    return {
      ok: false,
      report: {
        index,
        runId: runId || null,
        sourceKey: sourceKey || null,
        missingFields,
        reasons: missingFields.length ? ['missing_critical_fields', ...reasons] : reasons,
      },
    };
  }

  const templateVersion = typeof raw.templateVersion === 'string' && raw.templateVersion.trim()
    ? raw.templateVersion.trim()
    : null;
  const artifactId = typeof raw.artifactId === 'string' && raw.artifactId.trim()
    ? raw.artifactId.trim()
    : null;
  const parentRunId = typeof raw.parentRunId === 'string' && raw.parentRunId.trim()
    ? raw.parentRunId.trim()
    : null;
  const legacyRef = typeof raw.legacyRef === 'string' && raw.legacyRef.trim()
    ? raw.legacyRef.trim()
    : (typeof raw.legacyVersion === 'string' && raw.legacyVersion.trim()
      ? raw.legacyVersion.trim()
      : (typeof raw.legacyId === 'string' && raw.legacyId.trim() ? raw.legacyId.trim() : null));

  const mergedProvenance = sanitizeProvenance({
    ...(manifestProvenance ?? {}),
    ...(raw.provenance && typeof raw.provenance === 'object' ? raw.provenance : {}),
    ...(legacyRef ? { legacyRef } : {}),
    imported: true,
  });

  const normalizedCreatedAt = new Date(createdAt).toISOString();
  const normalizedUpdatedAt = typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt))
    ? new Date(raw.updatedAt).toISOString()
    : normalizedCreatedAt;

  return {
    ok: true,
    record: {
      runId,
      requestId: typeof raw.requestId === 'string' && raw.requestId.trim() ? raw.requestId.trim() : null,
      correlationId: typeof raw.correlationId === 'string' && raw.correlationId.trim() ? raw.correlationId.trim() : null,
      workflowScope,
      dedupPolicy,
      dedupKey: computeDedupKey({ workflowScope, dedupPolicy, sourceKey, templateId, language,
        presentation: raw.video?.settings?.chibiProfile?.hash
          ? { chibi: true, chibiProfileHash: raw.video.settings.chibiProfile.hash } : raw.presentation }),
      sourceKey,
      sourceHash,
      templateId,
      templateVersion,
      language,
      status,
      artifactId,
      parentRunId,
      lineageDecision: typeof raw.lineageDecision === 'string' ? raw.lineageDecision : null,
      lineageReason: typeof raw.lineageReason === 'string' ? raw.lineageReason : null,
      provenance: mergedProvenance,
      legacyRef,
      createdAt: normalizedCreatedAt,
      updatedAt: normalizedUpdatedAt,
    },
  };
}

export function createHistoryStore(configOrDbPath) {
  const dbPath = typeof configOrDbPath === 'string'
    ? resolve(configOrDbPath)
    : resolve(configOrDbPath.paths.historyDb);
  const defaultWorkflowScope = typeof configOrDbPath === 'string'
    ? 'default'
    : normalizeWorkflowScope(configOrDbPath.dedup?.workflowScope);
  const defaultPolicy = typeof configOrDbPath === 'string'
    ? 'default'
    : normalizeDedupPolicy(configOrDbPath.dedup?.policy);
  const defaultReleaseOnPreEffect = typeof configOrDbPath === 'string'
    ? false
    : Boolean(configOrDbPath.dedup?.releaseOnVerifiedPreEffectFailure);

  function findActiveCollision(db, { workflowScope, dedupPolicy, dedupKey, sourceKey }) {
    if (dedupPolicy === 'source_only') {
      return db.prepare(`
        SELECT * FROM run_history
        WHERE reservation_active = 1 AND workflow_scope = ? AND source_key = ?
        ORDER BY created_at DESC, rowid DESC
        LIMIT 1
      `).get(workflowScope, sourceKey) ?? null;
    }
    return db.prepare(`
      SELECT * FROM run_history
      WHERE reservation_active = 1 AND (
        dedup_key = ?
        OR (workflow_scope = ? AND source_key = ? AND dedup_policy = 'source_only')
      )
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(dedupKey, workflowScope, sourceKey) ?? null;
  }

  function isReserved({ workflowScope = defaultWorkflowScope, dedupPolicy = defaultPolicy, sourceKey, templateId, language, presentation, episodeScope }) {
    const scope = normalizeWorkflowScope(workflowScope);
    const policy = normalizeDedupPolicy(dedupPolicy);
    const dedupKey = computeDedupKey({ workflowScope: scope, dedupPolicy: policy, sourceKey, templateId, language, presentation, episodeScope });
    return Boolean(withDatabase(dbPath, { readonly: true, createIfMissing: false }, (db) =>
      db && hasTable(db, 'run_history') && findActiveCollision(db, { workflowScope: scope, dedupPolicy: policy, dedupKey, sourceKey })));
  }

  function reserve({
    runId,
    requestId = null,
    correlationId = null,
    workflowScope = defaultWorkflowScope,
    dedupPolicy = defaultPolicy,
    sourceKey,
    sourceHash = null,
    templateId,
    templateVersion = null,
    language,
    presentation,
    episodeScope = null,
    rerender = false,
    rerenderReason = null,
    parentRunId = null,
    verifiedParent = false,
    passiveDraft = false,
  }) {
    const scope = normalizeWorkflowScope(workflowScope);
    const policy = normalizeDedupPolicy(dedupPolicy);
    const dedupKey = computeDedupKey({
      workflowScope: scope,
      dedupPolicy: policy,
      sourceKey,
      templateId,
      language,
      presentation,
      episodeScope,
    });

    return withDatabase(dbPath, { createIfMissing: true }, (db) => (
      withImmediateTransaction(db, () => {
        const now = new Date().toISOString();

        // 1. Crash recovery / continuation for the exact same runId.
        const byRunId = db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId);
        if (byRunId) {
          return {
            acquired: true,
            resumedReservation: true,
            reservation: formatHistoryRow(byRunId),
          };
        }

        // 2. Same requestId already holds or created a run.
        if (requestId) {
          const byRequestId = db.prepare('SELECT * FROM run_history WHERE request_id = ?').get(requestId);
          if (byRequestId) {
            return {
              acquired: false,
              sameRequest: true,
              holdingRun: formatHistoryRow(byRequestId),
            };
          }
        }

        // 3. Check active dedup collision for the workflow scope & policy.
        const collision = findActiveCollision(db, {
          workflowScope: scope,
          dedupPolicy: policy,
          dedupKey,
          sourceKey,
        });

        let effectiveParentRunId = parentRunId ?? null;
        if (effectiveParentRunId && !verifiedParent) {
          const parentRow = db.prepare('SELECT run_id FROM run_history WHERE run_id = ?').get(effectiveParentRunId);
          if (!parentRow) {
            throw new CliError('not_found', `Parent run ${effectiveParentRunId} not found in history`, {
              exitCode: 3,
              retryable: false,
            });
          }
        }

        if (collision && !passiveDraft) {
          if (!rerender) {
            return {
              acquired: false,
              skipped: true,
              reason: dedupReasonFor(collision, policy),
              holdingRun: formatHistoryRow(collision),
              workflowScope: scope,
              dedupPolicy: policy,
            };
          }

          if (BLOCKING_RERENDER_STATUSES.has(collision.status)) {
            throw new CliError(
              collision.status === 'dispatch_unknown' ? 'dispatch_unknown' : 'conflict',
              `Cannot rerender while holding run ${collision.run_id} is in state ${collision.status}`,
              {
                exitCode: 3,
                retryable: false,
                details: {
                  holdingRunId: collision.run_id,
                  holdingStatus: collision.status,
                },
              },
            );
          }

          effectiveParentRunId ??= collision.run_id;
          db.prepare(`
            UPDATE run_history
            SET reservation_active = 0,
                release_reason = 'superseded_by_rerender',
                updated_at = ?
            WHERE run_id = ?
          `).run(now, collision.run_id);

          // If source_only rerender is superseding multiple default rows in the same workflowScope, release them too.
          if (policy === 'source_only') {
            db.prepare(`
              UPDATE run_history
              SET reservation_active = 0,
                  release_reason = 'superseded_by_rerender',
                  updated_at = ?
              WHERE reservation_active = 1 AND workflow_scope = ? AND source_key = ?
            `).run(now, scope, sourceKey);
          }
        }

        const lineageDecision = rerender ? 'intentional_rerender' : null;
        const lineageReason = rerender ? (rerenderReason ?? 'manual_rerender') : null;

        try {
          db.prepare(`
            INSERT INTO run_history (
              run_id, request_id, correlation_id, workflow_scope, dedup_policy, dedup_key,
              source_key, source_hash, template_id, template_version, language,
              status, artifact_id, parent_run_id, lineage_decision, lineage_reason,
              reservation_active, release_reason, provenance_json, legacy_ref,
              imported_from_request_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)
          `).run(
            runId,
            requestId,
            correlationId,
            scope,
            policy,
            dedupKey,
            sourceKey,
            sourceHash,
            templateId,
            templateVersion,
            language,
            'reserved',
            null,
            effectiveParentRunId,
            lineageDecision,
            lineageReason,
            passiveDraft ? 0 : 1,
            now,
            now,
          );
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            const raced = findActiveCollision(db, {
              workflowScope: scope,
              dedupPolicy: policy,
              dedupKey,
              sourceKey,
            });
            if (raced) {
              return {
                acquired: false,
                skipped: true,
                reason: dedupReasonFor(raced, policy),
                holdingRun: formatHistoryRow(raced),
                workflowScope: scope,
                dedupPolicy: policy,
              };
            }
          }
          throw err;
        }

        const inserted = db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId);
        return {
          acquired: true,
          resumedReservation: false,
          reservation: formatHistoryRow(inserted),
          lineage: rerender ? {
            parentRunId: effectiveParentRunId,
            workflowScope: scope,
            decision: lineageDecision,
            reason: lineageReason,
            decidedAt: now,
          } : null,
        };
      })
    ));
  }

  function updateStatus(runId, status, {
    artifactId,
    releaseReservation = false,
    releaseReason = null,
    ignoreUnsupportedSchema = false,
  } = {}) {
    if (!VALID_HISTORY_STATUSES.has(status)) {
      throw new Error(`Invalid history status: ${status}`);
    }
    try {
      return withDatabase(dbPath, { createIfMissing: false }, (db) => {
        if (!db) return null;
        return withImmediateTransaction(db, () => {
          const existing = db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId);
          if (!existing) return null;
          const now = new Date().toISOString();
          // dispatch_unknown, completed, cleaned MUST NEVER release reservation automatically.
          const canRelease = Boolean(releaseReservation)
            && status === 'failed'
            && existing.status !== 'dispatch_unknown'
            && existing.status !== 'completed'
            && existing.status !== 'cleaned';
          const nextActive = canRelease ? 0 : existing.reservation_active;
          const nextReleaseReason = canRelease ? (releaseReason ?? 'verified_pre_effect_failure') : existing.release_reason;
          const nextArtifactId = artifactId !== undefined ? artifactId : existing.artifact_id;

          db.prepare(`
            UPDATE run_history
            SET status = ?,
                artifact_id = ?,
                reservation_active = ?,
                release_reason = ?,
                updated_at = ?
            WHERE run_id = ?
          `).run(status, nextArtifactId, nextActive, nextReleaseReason, now, runId);

          return formatHistoryRow(db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId));
        });
      });
    } catch (err) {
      if (ignoreUnsupportedSchema && err instanceof CliError && err.code === 'unsupported_schema_version') {
        return null;
      }
      throw err;
    }
  }

  function syncRun(run, {
    releaseOnVerifiedPreEffectFailure = defaultReleaseOnPreEffect,
    ignoreUnsupportedSchema = false,
  } = {}) {
    if (!run?.id || !run?.state) return null;
    const status = VALID_HISTORY_STATUSES.has(run.state) ? run.state : 'failed';
    const releaseReservation = Boolean(releaseOnVerifiedPreEffectFailure) && isVerifiedPreEffectRun(run);
    return updateStatus(run.id, status, {
      artifactId: run.artifactId,
      releaseReservation,
      releaseReason: releaseReservation ? 'verified_pre_effect_failure' : null,
      ignoreUnsupportedSchema,
    });
  }

  function recordArtifact(runId, artifactId) {
    return withDatabase(dbPath, { createIfMissing: false }, (db) => {
      if (!db) return null;
      return withImmediateTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId);
        if (!existing) return null;
        const now = new Date().toISOString();
        db.prepare(`
          UPDATE run_history
          SET artifact_id = ?, updated_at = ?
          WHERE run_id = ?
        `).run(artifactId, now, runId);
        return formatHistoryRow(db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId));
      });
    });
  }

  function markCleaned(runId, { artifactId, cleanedAt = new Date().toISOString(), ignoreMissing = false } = {}) {
    return withDatabase(dbPath, { createIfMissing: false }, (db) => {
      if (!db) return null;
      return withImmediateTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId);
        if (!existing) {
          if (ignoreMissing) return null;
          throw new CliError('not_found', `Run ${runId} not found in history`, {
            exitCode: 3,
            retryable: false,
          });
        }
        const nextArtifactId = artifactId !== undefined ? artifactId : existing.artifact_id;
        db.prepare(`
          UPDATE run_history
          SET status = 'cleaned',
              artifact_id = ?,
              updated_at = ?
          WHERE run_id = ?
        `).run(nextArtifactId, cleanedAt, runId);
        return formatHistoryRow(db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId));
      });
    });
  }

  function reconcileReservation(runId, {
    run = null,
    releaseIfPreEffect = defaultReleaseOnPreEffect,
  } = {}) {
    return withDatabase(dbPath, { createIfMissing: false }, (db) => {
      if (!db) return null;
      return withImmediateTransaction(db, () => {
        const existing = db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId);
        if (!existing) return null;
        const now = new Date().toISOString();

        // Case 1: Crash between SQLite reservation and snapshot persistence (no run.json on disk).
        if (!run && existing.status === 'reserved') {
          if (releaseIfPreEffect) {
            db.prepare(`
              UPDATE run_history
              SET status = 'failed',
                  reservation_active = 0,
                  release_reason = 'reconciled_pre_snapshot',
                  updated_at = ?
              WHERE run_id = ?
            `).run(now, runId);
            return {
              action: 'released_pre_snapshot',
              reservation: formatHistoryRow(db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId)),
            };
          }
          return {
            action: 'hold_for_continuation',
            reservation: formatHistoryRow(existing),
          };
        }

        // Case 2: Unprovable or post-dispatch state -> ALWAYS hold reservation.
        if (!run || run.state === 'dispatch_unknown' || run.state === 'dispatching' || run.state === 'completed' || run.state === 'cleaned') {
          if (run && VALID_HISTORY_STATUSES.has(run.state) && existing.status !== run.state) {
            db.prepare('UPDATE run_history SET status = ?, updated_at = ? WHERE run_id = ?').run(run.state, now, runId);
          }
          return {
            action: 'hold_reservation',
            reservation: formatHistoryRow(db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId)),
          };
        }

        // Case 3: Verified pre-effect failure -> release only when policy explicitly permits.
        if (isVerifiedPreEffectRun(run) && releaseIfPreEffect) {
          db.prepare(`
            UPDATE run_history
            SET status = 'failed',
                reservation_active = 0,
                release_reason = 'verified_pre_effect_failure',
                updated_at = ?
            WHERE run_id = ?
          `).run(now, runId);
          return {
            action: 'released_pre_effect_failure',
            reservation: formatHistoryRow(db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId)),
          };
        }

        return {
          action: 'hold_reservation',
          reservation: formatHistoryRow(existing),
        };
      });
    });
  }

  function getByRunId(runId) {
    return withDatabase(dbPath, { readonly: true, createIfMissing: false }, (db) => {
      if (!db || !hasTable(db, 'run_history')) return null;
      const row = db.prepare('SELECT * FROM run_history WHERE run_id = ?').get(runId);
      return formatHistoryRow(row);
    });
  }

  function query({
    runId,
    sourceKey,
    template,
    status,
    since,
    limit = 100,
    workflowScope,
  } = {}) {
    if (limit !== undefined) {
      const num = Number(limit);
      if (!Number.isInteger(num) || num < 1 || num > 1000) {
        throw new CliError('invalid_arguments', '--limit must be an integer between 1 and 1000', {
          exitCode: 2,
          retryable: false,
        });
      }
      limit = num;
    }
    let normalizedSince;
    if (since !== undefined) {
      if (typeof since !== 'string' || Number.isNaN(Date.parse(since))) {
        throw new CliError('invalid_arguments', '--since must be a valid ISO 8601 timestamp', {
          exitCode: 2,
          retryable: false,
        });
      }
      normalizedSince = new Date(since).toISOString();
    }
    if (status !== undefined && !VALID_HISTORY_STATUSES.has(status)) {
      throw new CliError('invalid_arguments', `Invalid --status filter: ${status}`, {
        exitCode: 2,
        retryable: false,
      });
    }

    const result = withDatabase(dbPath, { readonly: true, createIfMissing: false }, (db) => {
      if (!db || !hasTable(db, 'run_history')) return { items: [] };
      const clauses = [];
      const params = [];

      if (runId !== undefined) {
        clauses.push('run_id = ?');
        params.push(runId);
      }
      if (sourceKey !== undefined) {
        clauses.push('source_key = ?');
        params.push(sourceKey);
      }
      if (template !== undefined) {
        const atIndex = template.lastIndexOf('@');
        if (atIndex > 0) {
          clauses.push('template_id = ? AND template_version = ?');
          params.push(template.slice(0, atIndex), template.slice(atIndex + 1));
        } else {
          clauses.push('template_id = ?');
          params.push(template);
        }
      }
      if (status !== undefined) {
        clauses.push('status = ?');
        params.push(status);
      }
      if (normalizedSince !== undefined) {
        clauses.push('created_at >= ?');
        params.push(normalizedSince);
      }
      if (workflowScope !== undefined) {
        clauses.push('workflow_scope = ?');
        params.push(workflowScope);
      }

      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(limit);
      const rows = db.prepare(`
        SELECT * FROM run_history
        ${where}
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
      `).all(...params);

      return { items: rows.map(formatHistoryRow) };
    });

    return result ?? { items: [] };
  }

  function importManifest(manifest, { requestId, dryRun = false } = {}) {
    if (!requestId || typeof requestId !== 'string' || !/^\S{1,128}$/.test(requestId)) {
      throw new CliError('invalid_arguments', '--request-id is required for history import', {
        exitCode: 2,
        retryable: false,
      });
    }
    const rawRecords = Array.isArray(manifest)
      ? manifest
      : (Array.isArray(manifest?.records)
        ? manifest.records
        : (Array.isArray(manifest?.items) ? manifest.items : null));
    if (!rawRecords) {
      throw new CliError('invalid_arguments', 'Import manifest must be an array or an object with a records/items array', {
        exitCode: 2,
        retryable: false,
      });
    }
    const manifestProvenance = !Array.isArray(manifest) && manifest?.provenance && typeof manifest.provenance === 'object'
      ? manifest.provenance
      : null;

    const validRecords = [];
    const manualReview = [];
    for (let i = 0; i < rawRecords.length; i++) {
      const checked = validateImportRecord(rawRecords[i], i, manifestProvenance);
      if (checked.ok) validRecords.push(checked.record);
      else manualReview.push(checked.report);
    }

    const manifestDigest = sha256(JSON.stringify(canonicalizeForDigest(manifest)));

    if (dryRun) {
      const inspection = withDatabase(dbPath, { readonly: true, createIfMissing: false }, (db) => {
        if (!db || !hasTable(db, 'run_history')) {
          return {
            existingRequest: null,
            existingRunIds: new Set(),
          };
        }
        const existingRequest = hasTable(db, 'history_imports')
          ? (db.prepare('SELECT * FROM history_imports WHERE request_id = ?').get(requestId) ?? null)
          : null;
        const existingRunIds = new Set(
          db.prepare('SELECT run_id FROM run_history').all().map((row) => row.run_id),
        );
        return { existingRequest, existingRunIds };
      }) ?? { existingRequest: null, existingRunIds: new Set() };

      if (inspection.existingRequest && inspection.existingRequest.manifest_digest !== manifestDigest) {
        throw new CliError('conflict', 'Import request ID is already bound to a different manifest', {
          exitCode: 3,
          retryable: false,
        });
      }

      const seenInBatch = new Set();
      const plannedRunIds = [];
      const skippedExistingRunIds = [];
      for (const rec of validRecords) {
        if (inspection.existingRunIds.has(rec.runId) || seenInBatch.has(rec.runId)) {
          skippedExistingRunIds.push(rec.runId);
        } else {
          seenInBatch.add(rec.runId);
          plannedRunIds.push(rec.runId);
        }
      }

      return {
        dryRun: true,
        requestId,
        manifestDigest,
        totalRecords: rawRecords.length,
        importedCount: 0,
        wouldImportCount: plannedRunIds.length,
        plannedRunIds,
        importedRunIds: [],
        skippedExistingCount: skippedExistingRunIds.length,
        skippedExistingRunIds,
        manualReviewCount: manualReview.length,
        manualReview,
      };
    }

    return withDatabase(dbPath, { createIfMissing: true }, (db) => (
      withImmediateTransaction(db, () => {
        const existingImport = db.prepare('SELECT * FROM history_imports WHERE request_id = ?').get(requestId);
        if (existingImport) {
          if (existingImport.manifest_digest !== manifestDigest) {
            throw new CliError('conflict', 'Import request ID is already bound to a different manifest', {
              exitCode: 3,
              retryable: false,
            });
          }
          const saved = JSON.parse(existingImport.result_json);
          return { ...saved, idempotentReplay: true };
        }

        const importedRunIds = [];
        const skippedExistingRunIds = [];
        const insertStmt = db.prepare(`
          INSERT INTO run_history (
            run_id, request_id, correlation_id, workflow_scope, dedup_policy, dedup_key,
            source_key, source_hash, template_id, template_version, language,
            status, artifact_id, parent_run_id, lineage_decision, lineage_reason,
            reservation_active, release_reason, provenance_json, legacy_ref,
            imported_from_request_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const rec of validRecords) {
          const existingRun = db.prepare('SELECT run_id FROM run_history WHERE run_id = ?').get(rec.runId);
          if (existingRun) {
            skippedExistingRunIds.push(rec.runId);
            continue;
          }
          const collision = findActiveCollision(db, {
            workflowScope: rec.workflowScope,
            dedupPolicy: rec.dedupPolicy,
            dedupKey: rec.dedupKey,
            sourceKey: rec.sourceKey,
          });
          const reservationActive = collision ? 0 : 1;
          const releaseReason = collision ? 'imported_superseded_by_existing' : null;
          insertStmt.run(
            rec.runId,
            rec.requestId,
            rec.correlationId,
            rec.workflowScope,
            rec.dedupPolicy,
            rec.dedupKey,
            rec.sourceKey,
            rec.sourceHash,
            rec.templateId,
            rec.templateVersion,
            rec.language,
            rec.status,
            rec.artifactId,
            rec.parentRunId,
            rec.lineageDecision,
            rec.lineageReason,
            reservationActive,
            releaseReason,
            rec.provenance ? JSON.stringify(rec.provenance) : null,
            rec.legacyRef,
            requestId,
            rec.createdAt,
            rec.updatedAt,
          );
          importedRunIds.push(rec.runId);
        }

        const summary = {
          dryRun: false,
          idempotentReplay: false,
          requestId,
          manifestDigest,
          totalRecords: rawRecords.length,
          importedCount: importedRunIds.length,
          importedRunIds,
          skippedExistingCount: skippedExistingRunIds.length,
          skippedExistingRunIds,
          manualReviewCount: manualReview.length,
          manualReview,
        };

        db.prepare(`
          INSERT INTO history_imports (
            request_id, manifest_digest, imported_count, skipped_existing_count,
            manual_review_count, result_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          requestId,
          manifestDigest,
          summary.importedCount,
          summary.skippedExistingCount,
          summary.manualReviewCount,
          JSON.stringify(summary),
          new Date().toISOString(),
        );

        return summary;
      })
    ));
  }

  /**
   * Runs of a source created at or after `sinceMs` that have a video or may still get one, newest first. A
   * failed run or a script draft has no artifact and does not count. `updated_at` is not used: cleanup and a
   * rerender change it.
   */
  function recentRuns({ sourceKey, sinceMs, workflowScope, excludeWorkflowScope }) {
    return withDatabase(dbPath, { readonly: true, createIfMissing: false }, (db) => {
      if (!db || !hasTable(db, 'run_history')) return [];
      return db.prepare(`
        SELECT * FROM run_history
        WHERE source_key = ? AND created_at >= ?
          AND (artifact_id IS NOT NULL OR status IN ('reserved', 'prepared', 'dispatching', 'dispatch_unknown'))
          AND (? IS NULL OR workflow_scope = ?)
          AND (? IS NULL OR workflow_scope <> ?)
        ORDER BY created_at DESC, rowid DESC
      `).all(sourceKey, new Date(sinceMs).toISOString(), workflowScope ?? null, workflowScope ?? null,
        excludeWorkflowScope ?? null, excludeWorkflowScope ?? null).map(formatHistoryRow);
    }) ?? [];
  }

  /** Runs of a template recorded before `runId` (any state), for round-robin choices such as the Tour theme. */
  function countTemplateRuns(templateId, { excludeRunId } = {}) {
    return withDatabase(dbPath, { readonly: true, createIfMissing: false }, (db) => {
      if (!db || !hasTable(db, 'run_history')) return 0;
      return db.prepare('SELECT COUNT(*) AS count FROM run_history WHERE template_id = ? AND run_id <> ?')
        .get(templateId, excludeRunId ?? '').count;
    }) ?? 0;
  }

  function getSchemaVersion() {
    return withDatabase(dbPath, { readonly: true, createIfMissing: false }, (db) => (
      db ? readInstalledSchemaVersion(db) : 0
    )) ?? 0;
  }

  return {
    dbPath,
    reserve,
    isReserved,
    updateStatus,
    syncRun,
    recordArtifact,
    markCleaned,
    reconcileReservation,
    getByRunId,
    countTemplateRuns,
    recentRuns,
    query,
    importManifest,
    getSchemaVersion,
  };
}
