-- Fixture-only per-file execution outcomes for ApplyPlan result and restore rows.
-- Existing DB-only statuses are retained for backward compatibility.

BEGIN IMMEDIATE;

CREATE TABLE apply_plan_results_v9 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    apply_plan_run_id INTEGER NOT NULL REFERENCES apply_plan_runs (id) ON DELETE CASCADE,
    apply_plan_id INTEGER NOT NULL REFERENCES apply_plans (id) ON DELETE CASCADE,
    apply_plan_item_id INTEGER REFERENCES apply_plan_items (id) ON DELETE SET NULL,
    operation_kind TEXT NOT NULL,
    result_status TEXT NOT NULL CHECK (result_status IN (
        'pending_log', 'skipped', 'blocked', 'failed_before_change',
        'pending', 'applied', 'failed', 'restored', 'restore_failed'
    )),
    source_path_at_execution TEXT,
    destination_path_at_execution TEXT,
    backup_path TEXT,
    error_code TEXT,
    error_message TEXT,
    user_summary TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE apply_plan_restore_entries_v9 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    apply_plan_run_id INTEGER NOT NULL REFERENCES apply_plan_runs (id) ON DELETE CASCADE,
    apply_plan_result_id INTEGER REFERENCES apply_plan_results_v9 (id) ON DELETE SET NULL,
    apply_plan_id INTEGER NOT NULL REFERENCES apply_plans (id) ON DELETE CASCADE,
    apply_plan_item_id INTEGER REFERENCES apply_plan_items (id) ON DELETE SET NULL,
    original_source_path TEXT NOT NULL,
    destination_path_at_execution TEXT,
    backup_path TEXT,
    file_hash_before TEXT,
    file_size_before INTEGER CHECK (file_size_before IS NULL OR file_size_before >= 0),
    operation_kind TEXT NOT NULL,
    operation_result_status TEXT NOT NULL CHECK (operation_result_status IN (
        'pending_log', 'skipped', 'blocked', 'failed_before_change',
        'pending', 'applied', 'failed', 'restored', 'restore_failed'
    )),
    restore_status TEXT NOT NULL CHECK (restore_status IN (
        'not_available', 'design_only', 'not_restored', 'restoring',
        'restored', 'restore_failed'
    )),
    restore_error_code TEXT,
    restore_error_message TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    restored_at TEXT,
    failed_at TEXT
);

INSERT INTO apply_plan_results_v9 (
    id, apply_plan_run_id, apply_plan_id, apply_plan_item_id, operation_kind,
    result_status, source_path_at_execution, destination_path_at_execution, backup_path,
    error_code, error_message, user_summary, started_at, finished_at, created_at, updated_at
)
SELECT
    id, apply_plan_run_id, apply_plan_id, apply_plan_item_id, operation_kind,
    result_status, source_path_at_execution, destination_path_at_execution, backup_path,
    error_code, error_message, user_summary, started_at, finished_at, created_at, updated_at
FROM apply_plan_results;

INSERT INTO apply_plan_restore_entries_v9 (
    id, apply_plan_run_id, apply_plan_result_id, apply_plan_id, apply_plan_item_id,
    original_source_path, destination_path_at_execution, backup_path, file_hash_before,
    file_size_before, operation_kind, operation_result_status, restore_status,
    restore_error_code, restore_error_message, created_at, updated_at, restored_at, failed_at
)
SELECT
    id, apply_plan_run_id, apply_plan_result_id, apply_plan_id, apply_plan_item_id,
    original_source_path, destination_path_at_execution, backup_path, file_hash_before,
    file_size_before, operation_kind, operation_result_status, restore_status,
    restore_error_code, restore_error_message, created_at, updated_at, restored_at, failed_at
FROM apply_plan_restore_entries;

DROP TABLE apply_plan_restore_entries;
DROP TABLE apply_plan_results;

ALTER TABLE apply_plan_results_v9 RENAME TO apply_plan_results;
ALTER TABLE apply_plan_restore_entries_v9 RENAME TO apply_plan_restore_entries;

CREATE INDEX IF NOT EXISTS idx_apply_plan_results_run_id ON apply_plan_results (apply_plan_run_id);
CREATE INDEX IF NOT EXISTS idx_apply_plan_results_plan_item_id ON apply_plan_results (apply_plan_item_id);
CREATE INDEX IF NOT EXISTS idx_apply_plan_results_status ON apply_plan_results (result_status);
CREATE INDEX IF NOT EXISTS idx_apply_plan_restore_entries_run_id ON apply_plan_restore_entries (apply_plan_run_id);
CREATE INDEX IF NOT EXISTS idx_apply_plan_restore_entries_result_id ON apply_plan_restore_entries (apply_plan_result_id);
CREATE INDEX IF NOT EXISTS idx_apply_plan_restore_entries_item_id ON apply_plan_restore_entries (apply_plan_item_id);
CREATE INDEX IF NOT EXISTS idx_apply_plan_restore_entries_status ON apply_plan_restore_entries (restore_status);

COMMIT;
