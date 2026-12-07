use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::{
    error::{AppError, AppResult},
    models::{
        ApplyPlanRestoreEntryStatus, ApplyPlanResultLogStatus, ApplyPlanRunLogDetail,
        ApplyPlanRunLogStatus, CreateApplyPlanRunLogRequest, ListApplyPlanRestoreEntriesRequest,
        ListApplyPlanResultLogsRequest, ListApplyPlanRunLogsRequest,
        PersistedApplyPlanRestoreEntry, PersistedApplyPlanResult, PersistedApplyPlanRun,
        RecordApplyPlanRestoreEntryRequest, RecordApplyPlanResultLogRequest,
    },
};

const DEFAULT_BACKUP_STRATEGY: &str = "copy_backup_first";

pub fn create_apply_plan_run_log(
    connection: &Connection,
    request: CreateApplyPlanRunLogRequest,
) -> AppResult<PersistedApplyPlanRun> {
    let plan = load_plan_summary(connection, request.apply_plan_id)?;
    if plan.status == "cancelled" {
        return Err(AppError::Message(
            "Cannot create a result-log foundation row for a cancelled ApplyPlan.".to_owned(),
        ));
    }

    let status = parse_run_status(request.status.as_deref().unwrap_or("draft_log"))?;
    let backup_strategy = validate_backup_strategy(request.backup_strategy.as_deref())?;
    let total_items = non_negative_or(request.total_items, plan.total_items, "totalItems")?;
    let skipped_items = non_negative_or(request.skipped_items, 0, "skippedItems")?;
    let failed_items = non_negative_or(request.failed_items, 0, "failedItems")?;
    let summary = trim_optional(request.summary);
    let confirmation_token = trim_optional(request.confirmation_token);
    let now = Utc::now().to_rfc3339();

    connection.execute(
        "INSERT INTO apply_plan_runs (
            apply_plan_id,
            status,
            backup_strategy,
            confirmation_token,
            confirmed_at,
            started_at,
            finished_at,
            total_items,
            skipped_items,
            applied_items,
            failed_items,
            restored_items,
            summary,
            created_at,
            updated_at
        ) VALUES (?1, ?2, ?3, ?4, NULL, NULL, NULL, ?5, ?6, 0, ?7, 0, ?8, ?9, ?9)",
        params![
            request.apply_plan_id,
            run_status_value(&status),
            backup_strategy,
            confirmation_token,
            total_items,
            skipped_items,
            failed_items,
            summary,
            now,
        ],
    )?;

    let run_id = connection.last_insert_rowid();
    get_apply_plan_run(connection, run_id)?
        .ok_or_else(|| AppError::Message("ApplyPlan run log could not be reloaded.".to_owned()))
}

pub(crate) fn transition_apply_plan_run_status(
    connection: &Connection,
    run_id: i64,
    expected_status: ApplyPlanRunLogStatus,
    new_status: ApplyPlanRunLogStatus,
    applied_items: i64,
    failed_items: i64,
    restored_items: i64,
) -> AppResult<PersistedApplyPlanRun> {
    let current = get_apply_plan_run(connection, run_id)?
        .ok_or_else(|| AppError::Message(format!("ApplyPlan run log {run_id} was not found.")))?;
    if current.status != expected_status {
        return Err(AppError::Message(format!(
            "ApplyPlan run {run_id} status changed before lifecycle transition."
        )));
    }

    let allowed_transition = matches!(
        (expected_status.clone(), new_status.clone()),
        (ApplyPlanRunLogStatus::DraftLog, ApplyPlanRunLogStatus::Confirmed)
            | (ApplyPlanRunLogStatus::Confirmed, ApplyPlanRunLogStatus::Applying)
            | (ApplyPlanRunLogStatus::Confirmed, ApplyPlanRunLogStatus::ApplyFailed)
            | (ApplyPlanRunLogStatus::Applying, ApplyPlanRunLogStatus::Applied)
            | (ApplyPlanRunLogStatus::Applying, ApplyPlanRunLogStatus::ApplyFailed)
            | (ApplyPlanRunLogStatus::Applied, ApplyPlanRunLogStatus::Restoring)
            | (ApplyPlanRunLogStatus::ApplyFailed, ApplyPlanRunLogStatus::Restoring)
            | (ApplyPlanRunLogStatus::Restoring, ApplyPlanRunLogStatus::Restoring)
            | (ApplyPlanRunLogStatus::Restoring, ApplyPlanRunLogStatus::Restored)
            | (ApplyPlanRunLogStatus::Restoring, ApplyPlanRunLogStatus::RestoreFailed)
    );
    if !allowed_transition {
        return Err(AppError::Message(format!(
            "Unsupported ApplyPlan run lifecycle transition: {} -> {}.",
            run_status_value(&expected_status),
            run_status_value(&new_status)
        )));
    }

    if applied_items < current.applied_items
        || failed_items < current.failed_items
        || restored_items < current.restored_items
        || applied_items < 0
        || failed_items < 0
        || restored_items < 0
        || applied_items > current.total_items
        || failed_items > current.total_items
        || restored_items > applied_items
    {
        return Err(AppError::Message(
            "ApplyPlan run lifecycle counts must be non-negative, monotonic, and within the plan total."
                .to_owned(),
        ));
    }
    if matches!(new_status.clone(), ApplyPlanRunLogStatus::Restoring)
        && (applied_items == 0 || restored_items >= applied_items)
    {
        return Err(AppError::Message(
            "An ApplyPlan run can enter restoring only while an applied item remains."
                .to_owned(),
        ));
    }
    if matches!(new_status.clone(), ApplyPlanRunLogStatus::Restored)
        && (applied_items == 0 || restored_items != applied_items)
    {
        return Err(AppError::Message(
            "An ApplyPlan run can be marked restored only after every applied item is restored."
                .to_owned(),
        ));
    }

    let now = Utc::now().to_rfc3339();
    let confirmed_at = (new_status == ApplyPlanRunLogStatus::Confirmed).then_some(now.as_str());
    let started_at = (new_status == ApplyPlanRunLogStatus::Applying).then_some(now.as_str());
    let terminal = matches!(
        new_status.clone(),
        ApplyPlanRunLogStatus::Applied
            | ApplyPlanRunLogStatus::ApplyFailed
            | ApplyPlanRunLogStatus::Restored
            | ApplyPlanRunLogStatus::RestoreFailed
    );
    let changed = connection.execute(
        "UPDATE apply_plan_runs
         SET status = ?1,
             confirmed_at = COALESCE(?2, confirmed_at),
             started_at = COALESCE(?3, started_at),
             finished_at = CASE WHEN ?4 = 1 THEN ?5 ELSE finished_at END,
             applied_items = ?6,
             failed_items = ?7,
             restored_items = ?8,
             updated_at = ?5
         WHERE id = ?9 AND status = ?10",
        params![
            run_status_value(&new_status),
            confirmed_at,
            started_at,
            if terminal { 1_i64 } else { 0_i64 },
            now,
            applied_items,
            failed_items,
            restored_items,
            run_id,
            run_status_value(&expected_status),
        ],
    )?;
    if changed != 1 {
        return Err(AppError::Message(format!(
            "ApplyPlan run {run_id} was not updated by its lifecycle transition."
        )));
    }

    get_apply_plan_run(connection, run_id)?
        .ok_or_else(|| AppError::Message("ApplyPlan run log could not be reloaded.".to_owned()))
}

pub fn list_apply_plan_run_logs(
    connection: &Connection,
    request: ListApplyPlanRunLogsRequest,
) -> AppResult<Vec<PersistedApplyPlanRun>> {
    let limit = request.limit.unwrap_or(50).clamp(1, 200);
    let include_cancelled = request.include_cancelled.unwrap_or(false);

    match (request.apply_plan_id, include_cancelled) {
        (Some(plan_id), true) => query_run_logs(
            connection,
            "SELECT id, apply_plan_id, status, backup_strategy, confirmation_token,
                confirmed_at, started_at, finished_at, total_items, skipped_items,
                applied_items, failed_items, restored_items, summary, created_at, updated_at
             FROM apply_plan_runs
             WHERE apply_plan_id = ?1
             ORDER BY created_at DESC, id DESC
             LIMIT ?2",
            params![plan_id, limit],
        ),
        (Some(plan_id), false) => query_run_logs(
            connection,
            "SELECT id, apply_plan_id, status, backup_strategy, confirmation_token,
                confirmed_at, started_at, finished_at, total_items, skipped_items,
                applied_items, failed_items, restored_items, summary, created_at, updated_at
             FROM apply_plan_runs
             WHERE apply_plan_id = ?1 AND status != 'cancelled'
             ORDER BY created_at DESC, id DESC
             LIMIT ?2",
            params![plan_id, limit],
        ),
        (None, true) => query_run_logs(
            connection,
            "SELECT id, apply_plan_id, status, backup_strategy, confirmation_token,
                confirmed_at, started_at, finished_at, total_items, skipped_items,
                applied_items, failed_items, restored_items, summary, created_at, updated_at
             FROM apply_plan_runs
             ORDER BY created_at DESC, id DESC
             LIMIT ?1",
            params![limit],
        ),
        (None, false) => query_run_logs(
            connection,
            "SELECT id, apply_plan_id, status, backup_strategy, confirmation_token,
                confirmed_at, started_at, finished_at, total_items, skipped_items,
                applied_items, failed_items, restored_items, summary, created_at, updated_at
             FROM apply_plan_runs
             WHERE status != 'cancelled'
             ORDER BY created_at DESC, id DESC
             LIMIT ?1",
            params![limit],
        ),
    }
}

pub fn get_apply_plan_run_log(
    connection: &Connection,
    run_id: i64,
) -> AppResult<Option<ApplyPlanRunLogDetail>> {
    let Some(run) = get_apply_plan_run(connection, run_id)? else {
        return Ok(None);
    };
    let results = list_apply_plan_result_logs(
        connection,
        ListApplyPlanResultLogsRequest {
            apply_plan_run_id: run_id,
        },
    )?;
    let restore_entries = list_apply_plan_restore_entries(
        connection,
        ListApplyPlanRestoreEntriesRequest {
            apply_plan_run_id: run_id,
        },
    )?;

    Ok(Some(ApplyPlanRunLogDetail {
        run,
        results,
        restore_entries,
    }))
}

pub fn record_apply_plan_result_log(
    connection: &Connection,
    request: RecordApplyPlanResultLogRequest,
) -> AppResult<PersistedApplyPlanResult> {
    let run = load_run_reference(connection, request.apply_plan_run_id)?;
    if run.status == "cancelled" {
        return Err(AppError::Message(
            "Cannot record result-log rows for a cancelled ApplyPlan run log.".to_owned(),
        ));
    }
    if let Some(item_id) = request.apply_plan_item_id {
        ensure_item_belongs_to_plan(connection, item_id, run.apply_plan_id)?;
    }

    let result_status = parse_result_status(&request.result_status)?;
    let operation_kind = require_trimmed(request.operation_kind, "operationKind")?;
    let user_summary = require_trimmed(request.user_summary, "userSummary")?;
    let now = Utc::now().to_rfc3339();

    connection.execute(
        "INSERT INTO apply_plan_results (
            apply_plan_run_id,
            apply_plan_id,
            apply_plan_item_id,
            operation_kind,
            result_status,
            source_path_at_execution,
            destination_path_at_execution,
            backup_path,
            error_code,
            error_message,
            user_summary,
            started_at,
            finished_at,
            created_at,
            updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL, NULL, ?12, ?12)",
        params![
            request.apply_plan_run_id,
            run.apply_plan_id,
            request.apply_plan_item_id,
            operation_kind,
            result_status_value(&result_status),
            trim_optional(request.source_path_at_execution),
            trim_optional(request.destination_path_at_execution),
            trim_optional(request.backup_path),
            trim_optional(request.error_code),
            trim_optional(request.error_message),
            user_summary,
            now,
        ],
    )?;

    let result_id = connection.last_insert_rowid();
    get_apply_plan_result(connection, result_id)?
        .ok_or_else(|| AppError::Message("ApplyPlan result log could not be reloaded.".to_owned()))
}

pub fn list_apply_plan_result_logs(
    connection: &Connection,
    request: ListApplyPlanResultLogsRequest,
) -> AppResult<Vec<PersistedApplyPlanResult>> {
    let mut statement = connection.prepare(
        "SELECT id, apply_plan_run_id, apply_plan_id, apply_plan_item_id, operation_kind,
            result_status, source_path_at_execution, destination_path_at_execution, backup_path,
            error_code, error_message, user_summary, started_at, finished_at, created_at, updated_at
         FROM apply_plan_results
         WHERE apply_plan_run_id = ?1
         ORDER BY id ASC",
    )?;
    let rows = statement
        .query_map(
            params![request.apply_plan_run_id],
            apply_plan_result_from_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(rows)
}

pub fn record_apply_plan_restore_entry(
    connection: &Connection,
    request: RecordApplyPlanRestoreEntryRequest,
) -> AppResult<PersistedApplyPlanRestoreEntry> {
    let run = load_run_reference(connection, request.apply_plan_run_id)?;
    if run.status == "cancelled" {
        return Err(AppError::Message(
            "Cannot record restore-map rows for a cancelled ApplyPlan run log.".to_owned(),
        ));
    }

    let result_ref = match request.apply_plan_result_id {
        Some(result_id) => Some(load_result_reference(
            connection,
            result_id,
            request.apply_plan_run_id,
        )?),
        None => None,
    };
    if let Some(result_ref) = &result_ref {
        if result_ref.apply_plan_id != run.apply_plan_id {
            return Err(AppError::Message(
                "Result log belongs to a different ApplyPlan.".to_owned(),
            ));
        }
    }

    let apply_plan_item_id = request.apply_plan_item_id.or_else(|| {
        result_ref
            .as_ref()
            .and_then(|result| result.apply_plan_item_id)
    });
    if let (Some(request_item_id), Some(result_ref)) =
        (request.apply_plan_item_id, result_ref.as_ref())
    {
        if let Some(result_item_id) = result_ref.apply_plan_item_id {
            if request_item_id != result_item_id {
                return Err(AppError::Message(
                    "Restore entry item does not match the referenced result log.".to_owned(),
                ));
            }
        }
    }
    if let Some(item_id) = apply_plan_item_id {
        ensure_item_belongs_to_plan(connection, item_id, run.apply_plan_id)?;
    }

    let operation_result_status = parse_result_status(&request.operation_result_status)?;
    let restore_status = parse_restore_status(&request.restore_status)?;
    let original_source_path = require_trimmed(request.original_source_path, "originalSourcePath")?;
    let operation_kind = require_trimmed(request.operation_kind, "operationKind")?;
    if matches!(request.file_size_before, Some(value) if value < 0) {
        return Err(AppError::Message(
            "fileSizeBefore must be zero or greater when provided.".to_owned(),
        ));
    }
    let now = Utc::now().to_rfc3339();

    connection.execute(
        "INSERT INTO apply_plan_restore_entries (
            apply_plan_run_id,
            apply_plan_result_id,
            apply_plan_id,
            apply_plan_item_id,
            original_source_path,
            destination_path_at_execution,
            backup_path,
            file_hash_before,
            file_size_before,
            operation_kind,
            operation_result_status,
            restore_status,
            restore_error_code,
            restore_error_message,
            created_at,
            updated_at,
            restored_at,
            failed_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15, NULL, NULL)",
        params![
            request.apply_plan_run_id,
            request.apply_plan_result_id,
            run.apply_plan_id,
            apply_plan_item_id,
            original_source_path,
            trim_optional(request.destination_path_at_execution),
            trim_optional(request.backup_path),
            trim_optional(request.file_hash_before),
            request.file_size_before,
            operation_kind,
            result_status_value(&operation_result_status),
            restore_status_value(&restore_status),
            trim_optional(request.restore_error_code),
            trim_optional(request.restore_error_message),
            now,
        ],
    )?;

    let entry_id = connection.last_insert_rowid();
    get_apply_plan_restore_entry(connection, entry_id)?.ok_or_else(|| {
        AppError::Message("ApplyPlan restore entry could not be reloaded.".to_owned())
    })
}

pub(crate) fn transition_apply_plan_restore_entry_status(
    connection: &Connection,
    run_id: i64,
    entry_id: i64,
    expected_status: ApplyPlanRestoreEntryStatus,
    new_status: ApplyPlanRestoreEntryStatus,
    error_code: Option<&str>,
    error_message: Option<&str>,
) -> AppResult<PersistedApplyPlanRestoreEntry> {
    let current = get_apply_plan_restore_entry(connection, entry_id)?.ok_or_else(|| {
        AppError::Message(format!("ApplyPlan restore entry {entry_id} was not found."))
    })?;
    if current.apply_plan_run_id != run_id || current.restore_status != expected_status {
        return Err(AppError::Message(
            "ApplyPlan restore entry scope or status changed before lifecycle transition."
                .to_owned(),
        ));
    }

    let transition_allowed = matches!(
        (expected_status.clone(), new_status.clone()),
        (ApplyPlanRestoreEntryStatus::NotRestored, ApplyPlanRestoreEntryStatus::Restoring)
            | (ApplyPlanRestoreEntryStatus::Restoring, ApplyPlanRestoreEntryStatus::Restored)
            | (ApplyPlanRestoreEntryStatus::Restoring, ApplyPlanRestoreEntryStatus::RestoreFailed)
    );
    if !transition_allowed {
        return Err(AppError::Message(format!(
            "Unsupported ApplyPlan restore-entry transition: {} -> {}.",
            restore_status_value(&expected_status),
            restore_status_value(&new_status)
        )));
    }

    let now = Utc::now().to_rfc3339();
    let restored_at = (new_status == ApplyPlanRestoreEntryStatus::Restored).then_some(now.as_str());
    let failed_at =
        (new_status == ApplyPlanRestoreEntryStatus::RestoreFailed).then_some(now.as_str());
    let error_code =
        (new_status == ApplyPlanRestoreEntryStatus::RestoreFailed)
            .then_some(error_code)
            .flatten();
    let error_message =
        (new_status == ApplyPlanRestoreEntryStatus::RestoreFailed)
            .then_some(error_message)
            .flatten();
    let changed = connection.execute(
        "UPDATE apply_plan_restore_entries
         SET restore_status = ?1,
             restore_error_code = ?2,
             restore_error_message = ?3,
             restored_at = COALESCE(?4, restored_at),
             failed_at = COALESCE(?5, failed_at),
             updated_at = ?6
         WHERE id = ?7 AND apply_plan_run_id = ?8 AND restore_status = ?9",
        params![
            restore_status_value(&new_status),
            error_code,
            error_message,
            restored_at,
            failed_at,
            now,
            entry_id,
            run_id,
            restore_status_value(&expected_status),
        ],
    )?;
    if changed != 1 {
        return Err(AppError::Message(format!(
            "ApplyPlan restore entry {entry_id} was not updated by lifecycle transition."
        )));
    }

    get_apply_plan_restore_entry(connection, entry_id)?.ok_or_else(|| {
        AppError::Message("ApplyPlan restore entry could not be reloaded.".to_owned())
    })
}

pub fn list_apply_plan_restore_entries(
    connection: &Connection,
    request: ListApplyPlanRestoreEntriesRequest,
) -> AppResult<Vec<PersistedApplyPlanRestoreEntry>> {
    let mut statement = connection.prepare(
        "SELECT id, apply_plan_run_id, apply_plan_result_id, apply_plan_id, apply_plan_item_id,
            original_source_path, destination_path_at_execution, backup_path, file_hash_before,
            file_size_before, operation_kind, operation_result_status, restore_status,
            restore_error_code, restore_error_message, created_at, updated_at, restored_at, failed_at
         FROM apply_plan_restore_entries
         WHERE apply_plan_run_id = ?1
         ORDER BY id ASC",
    )?;
    let rows = statement
        .query_map(
            params![request.apply_plan_run_id],
            apply_plan_restore_entry_from_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(rows)
}

fn get_apply_plan_run(
    connection: &Connection,
    run_id: i64,
) -> AppResult<Option<PersistedApplyPlanRun>> {
    connection
        .query_row(
            "SELECT id, apply_plan_id, status, backup_strategy, confirmation_token,
                confirmed_at, started_at, finished_at, total_items, skipped_items,
                applied_items, failed_items, restored_items, summary, created_at, updated_at
             FROM apply_plan_runs
             WHERE id = ?1",
            params![run_id],
            apply_plan_run_from_row,
        )
        .optional()
        .map_err(AppError::from)
}

fn get_apply_plan_result(
    connection: &Connection,
    result_id: i64,
) -> AppResult<Option<PersistedApplyPlanResult>> {
    connection
        .query_row(
            "SELECT id, apply_plan_run_id, apply_plan_id, apply_plan_item_id, operation_kind,
                result_status, source_path_at_execution, destination_path_at_execution, backup_path,
                error_code, error_message, user_summary, started_at, finished_at, created_at, updated_at
             FROM apply_plan_results
             WHERE id = ?1",
            params![result_id],
            apply_plan_result_from_row,
        )
        .optional()
        .map_err(AppError::from)
}

fn get_apply_plan_restore_entry(
    connection: &Connection,
    entry_id: i64,
) -> AppResult<Option<PersistedApplyPlanRestoreEntry>> {
    connection
        .query_row(
            "SELECT id, apply_plan_run_id, apply_plan_result_id, apply_plan_id, apply_plan_item_id,
                original_source_path, destination_path_at_execution, backup_path, file_hash_before,
                file_size_before, operation_kind, operation_result_status, restore_status,
                restore_error_code, restore_error_message, created_at, updated_at, restored_at, failed_at
             FROM apply_plan_restore_entries
             WHERE id = ?1",
            params![entry_id],
            apply_plan_restore_entry_from_row,
        )
        .optional()
        .map_err(AppError::from)
}

fn query_run_logs<P>(
    connection: &Connection,
    sql: &str,
    params: P,
) -> AppResult<Vec<PersistedApplyPlanRun>>
where
    P: rusqlite::Params,
{
    let mut statement = connection.prepare(sql)?;
    let rows = statement
        .query_map(params, apply_plan_run_from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn apply_plan_run_from_row(row: &Row<'_>) -> rusqlite::Result<PersistedApplyPlanRun> {
    let status: String = row.get(2)?;
    Ok(PersistedApplyPlanRun {
        id: row.get(0)?,
        apply_plan_id: row.get(1)?,
        status: parse_run_status(&status).map_err(to_sql_error)?,
        backup_strategy: row.get(3)?,
        confirmation_token: row.get(4)?,
        confirmed_at: row.get(5)?,
        started_at: row.get(6)?,
        finished_at: row.get(7)?,
        total_items: row.get(8)?,
        skipped_items: row.get(9)?,
        applied_items: row.get(10)?,
        failed_items: row.get(11)?,
        restored_items: row.get(12)?,
        summary: row.get(13)?,
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
    })
}

fn apply_plan_result_from_row(row: &Row<'_>) -> rusqlite::Result<PersistedApplyPlanResult> {
    let status: String = row.get(5)?;
    Ok(PersistedApplyPlanResult {
        id: row.get(0)?,
        apply_plan_run_id: row.get(1)?,
        apply_plan_id: row.get(2)?,
        apply_plan_item_id: row.get(3)?,
        operation_kind: row.get(4)?,
        result_status: parse_result_status(&status).map_err(to_sql_error)?,
        source_path_at_execution: row.get(6)?,
        destination_path_at_execution: row.get(7)?,
        backup_path: row.get(8)?,
        error_code: row.get(9)?,
        error_message: row.get(10)?,
        user_summary: row.get(11)?,
        started_at: row.get(12)?,
        finished_at: row.get(13)?,
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
    })
}

fn apply_plan_restore_entry_from_row(
    row: &Row<'_>,
) -> rusqlite::Result<PersistedApplyPlanRestoreEntry> {
    let operation_result_status: String = row.get(11)?;
    let restore_status: String = row.get(12)?;
    Ok(PersistedApplyPlanRestoreEntry {
        id: row.get(0)?,
        apply_plan_run_id: row.get(1)?,
        apply_plan_result_id: row.get(2)?,
        apply_plan_id: row.get(3)?,
        apply_plan_item_id: row.get(4)?,
        original_source_path: row.get(5)?,
        destination_path_at_execution: row.get(6)?,
        backup_path: row.get(7)?,
        file_hash_before: row.get(8)?,
        file_size_before: row.get(9)?,
        operation_kind: row.get(10)?,
        operation_result_status: parse_result_status(&operation_result_status)
            .map_err(to_sql_error)?,
        restore_status: parse_restore_status(&restore_status).map_err(to_sql_error)?,
        restore_error_code: row.get(13)?,
        restore_error_message: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
        restored_at: row.get(17)?,
        failed_at: row.get(18)?,
    })
}

fn load_plan_summary(connection: &Connection, plan_id: i64) -> AppResult<PlanReference> {
    connection
        .query_row(
            "SELECT status, total_items FROM apply_plans WHERE id = ?1",
            params![plan_id],
            |row| {
                Ok(PlanReference {
                    status: row.get(0)?,
                    total_items: row.get(1)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::Message(format!("Saved ApplyPlan {plan_id} was not found.")))
}

fn load_run_reference(connection: &Connection, run_id: i64) -> AppResult<RunReference> {
    connection
        .query_row(
            "SELECT apply_plan_id, status FROM apply_plan_runs WHERE id = ?1",
            params![run_id],
            |row| {
                Ok(RunReference {
                    apply_plan_id: row.get(0)?,
                    status: row.get(1)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::Message(format!("ApplyPlan run log {run_id} was not found.")))
}

fn load_result_reference(
    connection: &Connection,
    result_id: i64,
    run_id: i64,
) -> AppResult<ResultReference> {
    connection
        .query_row(
            "SELECT apply_plan_run_id, apply_plan_id, apply_plan_item_id
             FROM apply_plan_results
             WHERE id = ?1",
            params![result_id],
            |row| {
                Ok(ResultReference {
                    apply_plan_run_id: row.get(0)?,
                    apply_plan_id: row.get(1)?,
                    apply_plan_item_id: row.get(2)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| {
            AppError::Message(format!("ApplyPlan result log {result_id} was not found."))
        })
        .and_then(|result| {
            if result.apply_plan_run_id != run_id {
                Err(AppError::Message(
                    "Result log belongs to a different ApplyPlan run.".to_owned(),
                ))
            } else {
                Ok(result)
            }
        })
}

fn ensure_item_belongs_to_plan(
    connection: &Connection,
    item_id: i64,
    plan_id: i64,
) -> AppResult<()> {
    let exists = connection
        .query_row(
            "SELECT 1 FROM apply_plan_items WHERE id = ?1 AND apply_plan_id = ?2",
            params![item_id, plan_id],
            |_row| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if !exists {
        return Err(AppError::Message(
            "ApplyPlan item does not belong to the referenced saved plan.".to_owned(),
        ));
    }

    Ok(())
}

fn parse_run_status(value: &str) -> AppResult<ApplyPlanRunLogStatus> {
    match value {
        "draft_log" => Ok(ApplyPlanRunLogStatus::DraftLog),
        "blocked" => Ok(ApplyPlanRunLogStatus::Blocked),
        "cancelled" => Ok(ApplyPlanRunLogStatus::Cancelled),
        "confirmed" => Ok(ApplyPlanRunLogStatus::Confirmed),
        "applying" => Ok(ApplyPlanRunLogStatus::Applying),
        "applied" => Ok(ApplyPlanRunLogStatus::Applied),
        "apply_failed" => Ok(ApplyPlanRunLogStatus::ApplyFailed),
        "restoring" => Ok(ApplyPlanRunLogStatus::Restoring),
        "restored" => Ok(ApplyPlanRunLogStatus::Restored),
        "restore_failed" => Ok(ApplyPlanRunLogStatus::RestoreFailed),
        _ => Err(AppError::Message(format!(
            "Unsupported ApplyPlan run status for v1: {value}"
        ))),
    }
}

fn parse_result_status(value: &str) -> AppResult<ApplyPlanResultLogStatus> {
    match value {
        "pending_log" => Ok(ApplyPlanResultLogStatus::PendingLog),
        "skipped" => Ok(ApplyPlanResultLogStatus::Skipped),
        "blocked" => Ok(ApplyPlanResultLogStatus::Blocked),
        "failed_before_change" => Ok(ApplyPlanResultLogStatus::FailedBeforeChange),
        "pending" => Ok(ApplyPlanResultLogStatus::Pending),
        "applied" => Ok(ApplyPlanResultLogStatus::Applied),
        "failed" => Ok(ApplyPlanResultLogStatus::Failed),
        "restored" => Ok(ApplyPlanResultLogStatus::Restored),
        "restore_failed" => Ok(ApplyPlanResultLogStatus::RestoreFailed),
        _ => Err(AppError::Message(format!(
            "Unsupported ApplyPlan result status for v1: {value}"
        ))),
    }
}

fn parse_restore_status(value: &str) -> AppResult<ApplyPlanRestoreEntryStatus> {
    match value {
        "not_available" => Ok(ApplyPlanRestoreEntryStatus::NotAvailable),
        "design_only" => Ok(ApplyPlanRestoreEntryStatus::DesignOnly),
        "not_restored" => Ok(ApplyPlanRestoreEntryStatus::NotRestored),
        "restoring" => Ok(ApplyPlanRestoreEntryStatus::Restoring),
        "restored" => Ok(ApplyPlanRestoreEntryStatus::Restored),
        "restore_failed" => Ok(ApplyPlanRestoreEntryStatus::RestoreFailed),
        _ => Err(AppError::Message(format!(
            "Unsupported ApplyPlan restore status for v1: {value}"
        ))),
    }
}

fn run_status_value(status: &ApplyPlanRunLogStatus) -> &'static str {
    match status {
        ApplyPlanRunLogStatus::DraftLog => "draft_log",
        ApplyPlanRunLogStatus::Blocked => "blocked",
        ApplyPlanRunLogStatus::Cancelled => "cancelled",
        ApplyPlanRunLogStatus::Confirmed => "confirmed",
        ApplyPlanRunLogStatus::Applying => "applying",
        ApplyPlanRunLogStatus::Applied => "applied",
        ApplyPlanRunLogStatus::ApplyFailed => "apply_failed",
        ApplyPlanRunLogStatus::Restoring => "restoring",
        ApplyPlanRunLogStatus::Restored => "restored",
        ApplyPlanRunLogStatus::RestoreFailed => "restore_failed",
    }
}

fn result_status_value(status: &ApplyPlanResultLogStatus) -> &'static str {
    match status {
        ApplyPlanResultLogStatus::PendingLog => "pending_log",
        ApplyPlanResultLogStatus::Skipped => "skipped",
        ApplyPlanResultLogStatus::Blocked => "blocked",
        ApplyPlanResultLogStatus::FailedBeforeChange => "failed_before_change",
        ApplyPlanResultLogStatus::Pending => "pending",
        ApplyPlanResultLogStatus::Applied => "applied",
        ApplyPlanResultLogStatus::Failed => "failed",
        ApplyPlanResultLogStatus::Restored => "restored",
        ApplyPlanResultLogStatus::RestoreFailed => "restore_failed",
    }
}

fn restore_status_value(status: &ApplyPlanRestoreEntryStatus) -> &'static str {
    match status {
        ApplyPlanRestoreEntryStatus::NotAvailable => "not_available",
        ApplyPlanRestoreEntryStatus::DesignOnly => "design_only",
        ApplyPlanRestoreEntryStatus::NotRestored => "not_restored",
        ApplyPlanRestoreEntryStatus::Restoring => "restoring",
        ApplyPlanRestoreEntryStatus::Restored => "restored",
        ApplyPlanRestoreEntryStatus::RestoreFailed => "restore_failed",
    }
}

fn validate_backup_strategy(value: Option<&str>) -> AppResult<String> {
    let value = value.unwrap_or(DEFAULT_BACKUP_STRATEGY).trim();
    match value {
        "copy_backup_first" | "design_only" => Ok(value.to_owned()),
        _ => Err(AppError::Message(format!(
            "Unsupported DB-only ApplyPlan backup strategy for v1: {value}"
        ))),
    }
}

fn non_negative_or(value: Option<i64>, default: i64, field_name: &str) -> AppResult<i64> {
    let value = value.unwrap_or(default);
    if value < 0 {
        Err(AppError::Message(format!(
            "{field_name} must be zero or greater."
        )))
    } else {
        Ok(value)
    }
}

fn require_trimmed(value: String, field_name: &str) -> AppResult<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        Err(AppError::Message(format!("{field_name} is required.")))
    } else {
        Ok(trimmed.to_owned())
    }
}

fn trim_optional(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let trimmed = value.trim().to_owned();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

fn to_sql_error(error: AppError) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(error))
}

struct PlanReference {
    status: String,
    total_items: i64,
}

struct RunReference {
    apply_plan_id: i64,
    status: String,
}

struct ResultReference {
    apply_plan_run_id: i64,
    apply_plan_id: i64,
    apply_plan_item_id: Option<i64>,
}

#[cfg(test)]
mod tests {
    use rusqlite::{params, Connection};

    use crate::{core::apply_plan_persistence, database};

    use super::*;

    fn memory_connection() -> Connection {
        let mut connection = Connection::open_in_memory().expect("memory db");
        database::initialize(&mut connection).expect("schema");
        connection
    }

    fn insert_saved_plan(connection: &Connection, status: &str) -> i64 {
        connection
            .execute(
                "INSERT INTO apply_plans (
                    source_plan_kind, title, summary, status, would_touch_files,
                    confirmation_required, backup_required, restore_available, total_items,
                    applyable_items, blocked_items, review_only_items, caveats_json,
                    created_at, updated_at
                ) VALUES ('test', 'Test plan', 'DB-only test plan', ?1, 0, 1, 1, 0, 2, 0, 1, 1, '[]', '2026-01-01', '2026-01-01')",
                params![status],
            )
            .expect("insert plan");
        connection.last_insert_rowid()
    }

    fn insert_plan_item(connection: &Connection, plan_id: i64) -> i64 {
        connection
            .execute(
                "INSERT INTO apply_plan_items (
                    apply_plan_id, file_name, current_path, current_root, destination_path,
                    destination_root, action_kind, evidence_level, bucket, confidence_label,
                    item_status, blocked, review_only, path_privacy_level, created_at, updated_at
                ) VALUES (?1, 'sample.package', 'C:/Sims/Mods/sample.package', 'mods',
                    'C:/Sims/Mods/CAS/sample.package', 'mods', 'suggest_move', 'strong',
                    'cas', 'high', 'draft_candidate', 0, 0, 'local_full_path_required',
                    '2026-01-01', '2026-01-01')",
                params![plan_id],
            )
            .expect("insert item");
        connection.last_insert_rowid()
    }

    fn create_run(connection: &Connection, plan_id: i64) -> PersistedApplyPlanRun {
        create_apply_plan_run_log(
            connection,
            CreateApplyPlanRunLogRequest {
                apply_plan_id: plan_id,
                status: None,
                backup_strategy: None,
                confirmation_token: None,
                total_items: None,
                skipped_items: None,
                failed_items: None,
                summary: Some("Foundation log only.".to_owned()),
            },
        )
        .expect("create run")
    }

    #[test]
    fn create_list_and_get_run_log_is_db_only() {
        let connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");

        let run = create_run(&connection, plan_id);
        assert_eq!(run.apply_plan_id, plan_id);
        assert_eq!(run.status, ApplyPlanRunLogStatus::DraftLog);
        assert_eq!(run.backup_strategy, "copy_backup_first");
        assert_eq!(run.applied_items, 0);
        assert_eq!(run.restored_items, 0);

        let runs = list_apply_plan_run_logs(
            &connection,
            ListApplyPlanRunLogsRequest {
                apply_plan_id: Some(plan_id),
                include_cancelled: None,
                limit: Some(10),
            },
        )
        .expect("list runs");
        assert_eq!(runs.len(), 1);

        let detail = get_apply_plan_run_log(&connection, run.id)
            .expect("get run")
            .expect("run detail");
        assert_eq!(detail.run.id, run.id);
        assert!(detail.results.is_empty());
        assert!(detail.restore_entries.is_empty());
    }

    #[test]
    fn run_log_rejects_cancelled_plan_and_future_strategy() {
        let connection = memory_connection();
        let cancelled_plan_id = insert_saved_plan(&connection, "cancelled");
        let error = create_apply_plan_run_log(
            &connection,
            CreateApplyPlanRunLogRequest {
                apply_plan_id: cancelled_plan_id,
                status: None,
                backup_strategy: None,
                confirmation_token: None,
                total_items: None,
                skipped_items: None,
                failed_items: None,
                summary: None,
            },
        )
        .expect_err("cancelled plan rejected");
        assert!(error.to_string().contains("cancelled ApplyPlan"));

        let active_plan_id = insert_saved_plan(&connection, "preview_only_source");
        let error = create_apply_plan_run_log(
            &connection,
            CreateApplyPlanRunLogRequest {
                apply_plan_id: active_plan_id,
                status: Some("draft_log".to_owned()),
                backup_strategy: Some("journal_only".to_owned()),
                confirmation_token: None,
                total_items: None,
                skipped_items: None,
                failed_items: None,
                summary: None,
            },
        )
        .expect_err("journal strategy rejected");
        assert!(error.to_string().contains("backup strategy"));
    }

    #[test]
    fn run_log_accepts_backend_execution_lifecycle_statuses() {
        let connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");

        for status in [
            "confirmed",
            "applying",
            "applied",
            "apply_failed",
            "restoring",
            "restored",
            "restore_failed",
        ] {
            let run = create_apply_plan_run_log(
                &connection,
                CreateApplyPlanRunLogRequest {
                    apply_plan_id: plan_id,
                    status: Some(status.to_owned()),
                    backup_strategy: None,
                    confirmation_token: None,
                    total_items: None,
                    skipped_items: None,
                    failed_items: None,
                    summary: None,
                },
            )
            .unwrap_or_else(|error| panic!("run status {status} was rejected: {error}"));
            assert_eq!(run_status_value(&run.status), status);
        }
    }

    #[test]
    fn run_log_rejects_unknown_status() {
        let connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");
        let error = create_apply_plan_run_log(
            &connection,
            CreateApplyPlanRunLogRequest {
                apply_plan_id: plan_id,
                status: Some("unknown".to_owned()),
                backup_strategy: None,
                confirmation_token: None,
                total_items: None,
                skipped_items: None,
                failed_items: None,
                summary: None,
            },
        )
        .expect_err("unknown status rejected");
        assert!(error.to_string().contains("unknown"));
    }

    #[test]
    fn result_logs_accept_legacy_and_fixture_execution_statuses() {
        let connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");
        let item_id = insert_plan_item(&connection, plan_id);
        let run = create_run(&connection, plan_id);

        for status in [
            "pending_log",
            "skipped",
            "blocked",
            "failed_before_change",
            "pending",
            "applied",
            "failed",
            "restored",
            "restore_failed",
        ] {
            let result = record_apply_plan_result_log(
                &connection,
                RecordApplyPlanResultLogRequest {
                    apply_plan_run_id: run.id,
                    apply_plan_item_id: Some(item_id),
                    operation_kind: "future_move_preview".to_owned(),
                    result_status: status.to_owned(),
                    source_path_at_execution: None,
                    destination_path_at_execution: None,
                    backup_path: None,
                    error_code: None,
                    error_message: None,
                    user_summary: format!("Recorded {status} without changing files."),
                },
            )
            .expect("record result");
            assert_eq!(result.apply_plan_run_id, run.id);
            assert_eq!(result.apply_plan_item_id, Some(item_id));
            assert_eq!(result_status_value(&result.result_status), status);
        }

        let results = list_apply_plan_result_logs(
            &connection,
            ListApplyPlanResultLogsRequest {
                apply_plan_run_id: run.id,
            },
        )
        .expect("list results");
        assert_eq!(results.len(), 9);
    }

    #[test]
    fn result_log_rejects_unknown_status_and_empty_summary() {
        let connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");
        let run = create_run(&connection, plan_id);

        let error = record_apply_plan_result_log(
            &connection,
            RecordApplyPlanResultLogRequest {
                apply_plan_run_id: run.id,
                apply_plan_item_id: None,
                operation_kind: "future_move_preview".to_owned(),
                result_status: "unknown".to_owned(),
                source_path_at_execution: None,
                destination_path_at_execution: None,
                backup_path: None,
                error_code: None,
                error_message: None,
                user_summary: "Should not save.".to_owned(),
            },
        )
        .expect_err("unknown rejected");
        assert!(error.to_string().contains("unknown"));

        let error = record_apply_plan_result_log(
            &connection,
            RecordApplyPlanResultLogRequest {
                apply_plan_run_id: run.id,
                apply_plan_item_id: None,
                operation_kind: "future_move_preview".to_owned(),
                result_status: "blocked".to_owned(),
                source_path_at_execution: None,
                destination_path_at_execution: None,
                backup_path: None,
                error_code: None,
                error_message: None,
                user_summary: " ".to_owned(),
            },
        )
        .expect_err("summary required");
        assert!(error.to_string().contains("userSummary"));
    }

    #[test]
    fn restore_entry_transitions_record_success_failure_and_reject_stale_scope() {
        let connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");
        let item_id = insert_plan_item(&connection, plan_id);
        let run = create_run(&connection, plan_id);
        let other_run = create_run(&connection, plan_id);
        let result = record_apply_plan_result_log(
            &connection,
            RecordApplyPlanResultLogRequest {
                apply_plan_run_id: run.id,
                apply_plan_item_id: Some(item_id),
                operation_kind: "fixture_move".to_owned(),
                result_status: "applied".to_owned(),
                source_path_at_execution: None,
                destination_path_at_execution: None,
                backup_path: None,
                error_code: None,
                error_message: None,
                user_summary: "Fixture operation applied.".to_owned(),
            },
        )
        .expect("record result");
        let entry = record_apply_plan_restore_entry(
            &connection,
            RecordApplyPlanRestoreEntryRequest {
                apply_plan_run_id: run.id,
                apply_plan_result_id: Some(result.id),
                apply_plan_item_id: Some(item_id),
                original_source_path: "fixture/source.package".to_owned(),
                destination_path_at_execution: Some("fixture/destination.package".to_owned()),
                backup_path: Some("fixture/backup.package".to_owned()),
                file_hash_before: Some("hash-before".to_owned()),
                file_size_before: Some(12),
                operation_kind: "fixture_move".to_owned(),
                operation_result_status: "applied".to_owned(),
                restore_status: "not_restored".to_owned(),
                restore_error_code: None,
                restore_error_message: None,
            },
        )
        .expect("record restore entry");

        let restoring = transition_apply_plan_restore_entry_status(
            &connection,
            run.id,
            entry.id,
            ApplyPlanRestoreEntryStatus::NotRestored,
            ApplyPlanRestoreEntryStatus::Restoring,
            None,
            None,
        )
        .expect("begin restore");
        assert_eq!(restoring.restore_status, ApplyPlanRestoreEntryStatus::Restoring);

        let restored = transition_apply_plan_restore_entry_status(
            &connection,
            run.id,
            entry.id,
            ApplyPlanRestoreEntryStatus::Restoring,
            ApplyPlanRestoreEntryStatus::Restored,
            None,
            None,
        )
        .expect("finish restore");
        assert!(restored.restored_at.is_some());
        assert!(restored.failed_at.is_none());
        assert_eq!(restored.restore_error_code, None);
        assert_eq!(restored.restore_status, ApplyPlanRestoreEntryStatus::Restored);

        let failed_entry = record_apply_plan_restore_entry(
            &connection,
            RecordApplyPlanRestoreEntryRequest {
                apply_plan_run_id: run.id,
                apply_plan_result_id: Some(result.id),
                apply_plan_item_id: Some(item_id),
                original_source_path: "fixture/another-source.package".to_owned(),
                destination_path_at_execution: Some("fixture/another-destination.package".to_owned()),
                backup_path: Some("fixture/another-backup.package".to_owned()),
                file_hash_before: Some("another-hash".to_owned()),
                file_size_before: Some(20),
                operation_kind: "fixture_move".to_owned(),
                operation_result_status: "applied".to_owned(),
                restore_status: "not_restored".to_owned(),
                restore_error_code: None,
                restore_error_message: None,
            },
        )
        .expect("record second restore entry");
        let invalid_transition = transition_apply_plan_restore_entry_status(
            &connection,
            run.id,
            failed_entry.id,
            ApplyPlanRestoreEntryStatus::NotRestored,
            ApplyPlanRestoreEntryStatus::Restored,
            None,
            None,
        )
        .expect_err("restore must enter restoring first");
        assert!(invalid_transition.to_string().contains("Unsupported"));

        transition_apply_plan_restore_entry_status(
            &connection,
            run.id,
            failed_entry.id,
            ApplyPlanRestoreEntryStatus::NotRestored,
            ApplyPlanRestoreEntryStatus::Restoring,
            None,
            None,
        )
        .expect("begin second restore");
        let failed = transition_apply_plan_restore_entry_status(
            &connection,
            run.id,
            failed_entry.id,
            ApplyPlanRestoreEntryStatus::Restoring,
            ApplyPlanRestoreEntryStatus::RestoreFailed,
            Some("fixture_restore_failed"),
            Some("Fixture restore verification failed."),
        )
        .expect("record failed restore");
        assert_eq!(failed.restore_status, ApplyPlanRestoreEntryStatus::RestoreFailed);
        assert!(failed.failed_at.is_some());
        assert!(failed.restored_at.is_none());
        assert_eq!(failed.restore_error_code.as_deref(), Some("fixture_restore_failed"));
        assert_eq!(failed.restore_error_message.as_deref(), Some("Fixture restore verification failed."));

        let stale_scope = transition_apply_plan_restore_entry_status(
            &connection,
            other_run.id,
            entry.id,
            ApplyPlanRestoreEntryStatus::Restored,
            ApplyPlanRestoreEntryStatus::RestoreFailed,
            Some("wrong_run"),
            Some("must not update another run"),
        )
        .expect_err("wrong run scope rejected");
        assert!(stale_scope.to_string().contains("scope or status changed"));
    }

    #[test]
    fn restore_entries_accept_legacy_and_fixture_execution_statuses() {
        let connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");
        let item_id = insert_plan_item(&connection, plan_id);
        let run = create_run(&connection, plan_id);
        let result = record_apply_plan_result_log(
            &connection,
            RecordApplyPlanResultLogRequest {
                apply_plan_run_id: run.id,
                apply_plan_item_id: Some(item_id),
                operation_kind: "future_move_preview".to_owned(),
                result_status: "blocked".to_owned(),
                source_path_at_execution: None,
                destination_path_at_execution: None,
                backup_path: None,
                error_code: None,
                error_message: None,
                user_summary: "Blocked before any file change.".to_owned(),
            },
        )
        .expect("record result");

        for (operation_result_status, status) in [
            ("blocked", "not_available"),
            ("pending", "not_restored"),
            ("applied", "restoring"),
            ("restored", "restored"),
            ("restore_failed", "restore_failed"),
        ] {
            let entry = record_apply_plan_restore_entry(
                &connection,
                RecordApplyPlanRestoreEntryRequest {
                    apply_plan_run_id: run.id,
                    apply_plan_result_id: Some(result.id),
                    apply_plan_item_id: Some(item_id),
                    original_source_path: "C:/Sims/Mods/sample.package".to_owned(),
                    destination_path_at_execution: None,
                    backup_path: None,
                    file_hash_before: None,
                    file_size_before: Some(10),
                    operation_kind: "future_move_preview".to_owned(),
                    operation_result_status: operation_result_status.to_owned(),
                    restore_status: status.to_owned(),
                    restore_error_code: None,
                    restore_error_message: None,
                },
            )
            .expect("record restore entry");
            assert_eq!(entry.apply_plan_run_id, run.id);
            assert_eq!(entry.apply_plan_result_id, Some(result.id));
        }

        let entries = list_apply_plan_restore_entries(
            &connection,
            ListApplyPlanRestoreEntriesRequest {
                apply_plan_run_id: run.id,
            },
        )
        .expect("list entries");
        assert_eq!(entries.len(), 5);
    }

    #[test]
    fn restore_entry_rejects_unknown_status_and_mismatched_result() {
        let connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");
        let item_id = insert_plan_item(&connection, plan_id);
        let run = create_run(&connection, plan_id);
        let other_plan_id = insert_saved_plan(&connection, "preview_only_source");
        let other_run = create_run(&connection, other_plan_id);
        let other_result = record_apply_plan_result_log(
            &connection,
            RecordApplyPlanResultLogRequest {
                apply_plan_run_id: other_run.id,
                apply_plan_item_id: None,
                operation_kind: "future_move_preview".to_owned(),
                result_status: "blocked".to_owned(),
                source_path_at_execution: None,
                destination_path_at_execution: None,
                backup_path: None,
                error_code: None,
                error_message: None,
                user_summary: "Other run.".to_owned(),
            },
        )
        .expect("other result");

        let error = record_apply_plan_restore_entry(
            &connection,
            RecordApplyPlanRestoreEntryRequest {
                apply_plan_run_id: run.id,
                apply_plan_result_id: None,
                apply_plan_item_id: Some(item_id),
                original_source_path: "C:/Sims/Mods/sample.package".to_owned(),
                destination_path_at_execution: None,
                backup_path: None,
                file_hash_before: None,
                file_size_before: None,
                operation_kind: "future_move_preview".to_owned(),
                operation_result_status: "blocked".to_owned(),
                restore_status: "unknown".to_owned(),
                restore_error_code: None,
                restore_error_message: None,
            },
        )
        .expect_err("unknown rejected");
        assert!(error.to_string().contains("unknown"));

        let error = record_apply_plan_restore_entry(
            &connection,
            RecordApplyPlanRestoreEntryRequest {
                apply_plan_run_id: run.id,
                apply_plan_result_id: Some(other_result.id),
                apply_plan_item_id: None,
                original_source_path: "C:/Sims/Mods/sample.package".to_owned(),
                destination_path_at_execution: None,
                backup_path: None,
                file_hash_before: None,
                file_size_before: None,
                operation_kind: "future_move_preview".to_owned(),
                operation_result_status: "blocked".to_owned(),
                restore_status: "design_only".to_owned(),
                restore_error_code: None,
                restore_error_message: None,
            },
        )
        .expect_err("mismatched result rejected");
        assert!(error.to_string().contains("different ApplyPlan run"));
    }

    #[test]
    fn cancelling_draft_plan_does_not_remove_result_restore_rows() {
        let mut connection = memory_connection();
        let plan_id = insert_saved_plan(&connection, "preview_only_source");
        let item_id = insert_plan_item(&connection, plan_id);
        let run = create_run(&connection, plan_id);
        let result = record_apply_plan_result_log(
            &connection,
            RecordApplyPlanResultLogRequest {
                apply_plan_run_id: run.id,
                apply_plan_item_id: Some(item_id),
                operation_kind: "future_move_preview".to_owned(),
                result_status: "blocked".to_owned(),
                source_path_at_execution: None,
                destination_path_at_execution: None,
                backup_path: None,
                error_code: None,
                error_message: None,
                user_summary: "Blocked before any file change.".to_owned(),
            },
        )
        .expect("record result");
        record_apply_plan_restore_entry(
            &connection,
            RecordApplyPlanRestoreEntryRequest {
                apply_plan_run_id: run.id,
                apply_plan_result_id: Some(result.id),
                apply_plan_item_id: Some(item_id),
                original_source_path: "C:/Sims/Mods/sample.package".to_owned(),
                destination_path_at_execution: None,
                backup_path: None,
                file_hash_before: None,
                file_size_before: None,
                operation_kind: "future_move_preview".to_owned(),
                operation_result_status: "blocked".to_owned(),
                restore_status: "design_only".to_owned(),
                restore_error_code: None,
                restore_error_message: None,
            },
        )
        .expect("record restore entry");

        apply_plan_persistence::delete_draft_apply_plan(&mut connection, plan_id)
            .expect("soft cancel plan");

        assert_eq!(
            list_apply_plan_result_logs(
                &connection,
                ListApplyPlanResultLogsRequest {
                    apply_plan_run_id: run.id,
                },
            )
            .expect("list results")
            .len(),
            1
        );
        assert_eq!(
            list_apply_plan_restore_entries(
                &connection,
                ListApplyPlanRestoreEntriesRequest {
                    apply_plan_run_id: run.id,
                },
            )
            .expect("list restore entries")
            .len(),
            1
        );
    }

    #[test]
    fn apply_plan_results_module_does_not_call_file_changing_helpers() {
        let source = include_str!("apply_plan_results.rs");
        let production_source = source
            .split("#[cfg(test)]")
            .next()
            .expect("production source");

        for forbidden in [
            "std::fs",
            "fs::",
            "move_engine",
            "snapshot_manager",
            "downloads_watcher",
            "apply_preview",
            "commit_staging",
            "cleanup_staging",
            "apply_download",
            "reject_download",
            "restore_rejected",
            "restore_snapshot",
            "undo_applied",
            "create_dir",
            "remove_file",
            "rename(",
            "copy(",
        ] {
            assert!(
                !production_source.contains(forbidden),
                "DB-only result/restore foundation must not call {forbidden}"
            );
        }
    }
}
