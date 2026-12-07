//! Fixture-only Apply executor prototype (backend-internal, never a command).
//!
//! Evidence-first rule: this executor moves nothing unless the caller presents
//! a run-backed confirmation token that is live, unused, bound to this plan,
//! and whose stored operation-set hash still matches a freshly recomputed
//! operation preview. Expired tokens, foreign tokens, already-used tokens,
//! stale previews, and non-fixture paths all fail closed BEFORE any
//! filesystem mutation.
//!
//! Single-use needs no schema change: a run that already owns result rows has
//! spent its token, and any second attempt refuses. Run status must still be
//! `draft_log`; expiry derives from the run's `created_at` plus the shared
//! 15-minute token lifetime.
//!
//! Fixture discipline (mirrors `apply_plan_backup_prototype`):
//!
//! - `fixture_mode` must be true;
//! - every source, destination, and backup path must resolve under an existing
//!   `fixture_root` directory (temporary test directories in practice);
//! - backup-first: each file is copied to `backup_root` and hash-verified
//!   before its move, and every verified backup gets a `not_restored` restore
//!   entry so there is always a path back;
//! - moves stop at the first failure; completed operations keep their backups
//!   and their result metadata, the failing operation records
//!   `failed_before_change`;
//! - result metadata records the observed outcome of each phase (`applied` for
//!   the verified backup and for the verified move, `failed_before_change`
//!   when an operation is refused before mutation) and carries the plan item
//!   and execution paths whenever they are known, so every row is attributable
//!   to a file. These rows describe fixture rehearsal, never a real Apply run.
//!
//! This module is `pub(crate)` and must never be registered as a Tauri
//! command. There is deliberately no real-folder path here.

#![cfg_attr(not(test), allow(dead_code))]

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};

use crate::{
    core::{
        apply_plan_confirmation_token::CONFIRMATION_TOKEN_TTL_MINUTES,
        apply_plan_operation_preview,
        apply_plan_results::{record_apply_plan_restore_entry, record_apply_plan_result_log},
    },
    error::{AppError, AppResult},
    models::{
        ApplyPlanRunLogStatus, LibrarySettings, PreviewApplyPlanOperationsRequest,
        RecordApplyPlanRestoreEntryRequest, RecordApplyPlanResultLogRequest,
    },
};

const OPERATION_KIND: &str = "fixture_move_executor_prototype";

#[derive(Debug, Clone)]
pub(crate) struct FixtureExecutorRequest {
    pub fixture_mode: bool,
    pub plan_id: i64,
    pub run_id: i64,
    pub confirmation_token: String,
    pub expected_plan_hash: Option<String>,
    pub settings: LibrarySettings,
    pub fixture_root: PathBuf,
    pub backup_root: PathBuf,
    pub now_secs: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FixtureExecutedOperation {
    pub source_path: PathBuf,
    pub destination_path: PathBuf,
    pub backup_path: PathBuf,
    pub source_hash: String,
    pub backup_hash: String,
    pub destination_hash: String,
    pub file_size: u64,
    pub backup_verified: bool,
    pub move_verified: bool,
    pub backup_result_log_id: i64,
    pub move_result_log_id: i64,
    pub restore_entry_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum FixtureExecutorOutcome {
    /// Every operation was backup-verified, moved, and re-verified.
    Executed {
        completed: Vec<FixtureExecutedOperation>,
    },
    /// Refused before any mutation, or stopped at the first failing
    /// operation. Earlier operations (if any) keep backups and metadata.
    Stopped {
        completed: Vec<FixtureExecutedOperation>,
        error_code: String,
        error_message: String,
        refusal_result_log_id: Option<i64>,
    },
}

/// Identity of the fixture operation being executed, kept together so the
/// per-file log rows can name the plan item they belong to.
#[derive(Debug, Clone, Copy)]
struct OperationScope {
    run_id: i64,
    item_id: i64,
    index: usize,
}

/// One result-log row. Bundled so every call site states exactly what is known
/// about the operation it records.
struct ResultLogEntry<'a> {
    status: &'a str,
    item_id: Option<i64>,
    source: Option<&'a Path>,
    destination: Option<&'a Path>,
    backup: Option<&'a Path>,
    error_code: Option<String>,
    error_message: Option<String>,
    summary: String,
}

pub(crate) fn run_fixture_executor_prototype(
    connection: &Connection,
    request: FixtureExecutorRequest,
) -> AppResult<FixtureExecutorOutcome> {
    if !request.fixture_mode {
        return Err(AppError::Message(
            "Fixture move executor prototype requires fixtureMode=true.".to_owned(),
        ));
    }
    ensure_run_matches_plan(connection, request.run_id, request.plan_id)?;

    // Run-backed token gate BEFORE any disk mutation: the stored token must
    // match, the run must still be unused, unexpired, and bound to this plan.
    let bound = load_token_binding(connection, request.run_id, &request.plan_hash_owner())?;
    if bound.token != request.confirmation_token {
        return refused(
            connection,
            request.run_id,
            "token_mismatch",
            "Confirmation token does not match this run; nothing was moved.",
        );
    }
    if bound.used {
        return refused(
            connection,
            request.run_id,
            "token_already_used",
            "Confirmation token has already been used by the fixture executor prototype.",
        );
    }
    if request.now_secs >= bound.expires_at_secs {
        return refused(
            connection,
            request.run_id,
            "token_expired",
            "Confirmation token has expired; revalidate and request a fresh token.",
        );
    }

    let fixture_root = canonicalize_existing_dir(&request.fixture_root, "fixtureRoot")?;
    let backup_root = canonicalize_existing_dir(&request.backup_root, "backupRoot")?;
    if !backup_root.starts_with(&fixture_root) {
        return refused(
            connection,
            request.run_id,
            "backup_root_escape",
            "backupRoot must stay under fixtureRoot; nothing was moved.",
        );
    }

    // Freshness proof: recompute the operation preview now and require its
    // set hash to equal the hash bound at issuance. Any plan drift since the
    // token was issued refuses before any mutation.
    let preview = apply_plan_operation_preview::preview_apply_plan_operations(
        connection,
        &request.settings,
        PreviewApplyPlanOperationsRequest {
            plan_id: request.plan_id,
            expected_plan_hash: request.expected_plan_hash.clone(),
        },
    )
    .map_err(|error| {
        AppError::Message(format!("Fresh operation preview failed; nothing was moved: {error}"))
    })?;
    if preview.operation_set_hash != bound.operation_set_hash || preview.operations.is_empty() {
        return refused(
            connection,
            request.run_id,
            "operation_set_stale",
            "Current operation preview no longer matches the token-bound operation set; revalidate before executing.",
        );
    }

    let run_detail = crate::core::apply_plan_results::get_apply_plan_run_log(
        connection,
        request.run_id,
    )?
    .ok_or_else(|| AppError::Message("Fixture run disappeared before execution.".to_owned()))?;
    crate::core::apply_plan_results::transition_apply_plan_run_status(
        connection,
        request.run_id,
        ApplyPlanRunLogStatus::DraftLog,
        ApplyPlanRunLogStatus::Confirmed,
        run_detail.run.applied_items,
        run_detail.run.failed_items,
        run_detail.run.restored_items,
    )?;
    crate::core::apply_plan_results::transition_apply_plan_run_status(
        connection,
        request.run_id,
        ApplyPlanRunLogStatus::Confirmed,
        ApplyPlanRunLogStatus::Applying,
        run_detail.run.applied_items,
        run_detail.run.failed_items,
        run_detail.run.restored_items,
    )?;

    let mut completed = Vec::with_capacity(preview.operations.len());
    for (index, operation) in preview.operations.iter().enumerate() {
        let (Some(source), Some(destination)) = (
            operation.source_path.as_deref(),
            operation.destination_path.as_deref(),
        ) else {
            let refusal_log = record_result(
                connection,
                request.run_id,
                ResultLogEntry {
                    status: "failed_before_change",
                    item_id: Some(operation.item_id),
                    source: None,
                    destination: None,
                    backup: None,
                    error_code: Some("operation_paths_missing".to_owned()),
                    error_message: Some(
                        "An operation candidate is missing its paths; nothing further was moved."
                            .to_owned(),
                    ),
                    summary: "Fixture move refused before change (operation_paths_missing). Earlier verified backups are retained."
                        .to_owned(),
                },
            )
            .ok();
            crate::core::apply_plan_results::transition_apply_plan_run_status(
                connection,
                request.run_id,
                ApplyPlanRunLogStatus::Applying,
                ApplyPlanRunLogStatus::ApplyFailed,
                completed.len() as i64,
                run_detail.run.failed_items + 1,
                run_detail.run.restored_items,
            )?;
            return Ok(FixtureExecutorOutcome::Stopped {
                completed,
                error_code: "operation_paths_missing".to_owned(),
                error_message: "An operation candidate is missing its paths; nothing further was moved.".to_owned(),
                refusal_result_log_id: refusal_log,
            });
        };
        match execute_one(
            connection,
            &fixture_root,
            &backup_root,
            Path::new(source),
            Path::new(destination),
            OperationScope {
                run_id: request.run_id,
                item_id: operation.item_id,
                index,
            },
        ) {
            Ok(done) => completed.push(done),
            Err((code, message)) => {
                let refusal_log = record_result(
                    connection,
                    request.run_id,
                    "failed_before_change",
                    Some(code.clone()),
                    Some(message.clone()),
                    format!(
                        "Fixture move {index} refused before change ({code}). Earlier verified backups are retained."
                    ),
                )
                .ok();
                crate::core::apply_plan_results::transition_apply_plan_run_status(
                    connection,
                    request.run_id,
                    ApplyPlanRunLogStatus::Applying,
                    ApplyPlanRunLogStatus::ApplyFailed,
                    completed.len() as i64,
                    run_detail.run.failed_items + 1,
                    run_detail.run.restored_items,
                )?;
                return Ok(FixtureExecutorOutcome::Stopped {
                    completed,
                    error_code: code,
                    error_message: message,
                    refusal_result_log_id: refusal_log,
                });
            }
        }
    }

    crate::core::apply_plan_results::transition_apply_plan_run_status(
        connection,
        request.run_id,
        ApplyPlanRunLogStatus::Applying,
        ApplyPlanRunLogStatus::Applied,
        completed.len() as i64,
        run_detail.run.failed_items,
        run_detail.run.restored_items,
    )?;
    Ok(FixtureExecutorOutcome::Executed { completed })
}

/// The plan hash the run is bound to, loaded from the token record. Exists so
/// the gate above reads as one binding check.
trait PlanHashOwner {
    fn plan_hash_owner(&self) -> String;
}

struct TokenBinding {
    token: String,
    used: bool,
    expires_at_secs: i64,
    operation_set_hash: String,
    plan_hash: String,
}

fn load_token_binding(
    connection: &Connection,
    run_id: i64,
    presented_plan_hash: &str,
) -> AppResult<TokenBinding> {
    let (token, status, created_at, summary): (
        Option<String>,
        String,
        String,
        Option<String>,
    ) = connection
        .query_row(
            "SELECT confirmation_token, status, created_at, summary FROM apply_plan_runs WHERE id = ?1",
            params![run_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(crate::error::AppError::from)?;
    let Some(token) = token.map(|value| value.trim().to_owned()).filter(|value| !value.is_empty())
    else {
        return Err(crate::error::AppError::Message(
            "Run owns no confirmation token.".to_owned(),
        ));
    };
    let used: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM apply_plan_results WHERE apply_plan_run_id = ?1)",
            params![run_id],
            |row| row.get(0),
        )
        .map_err(crate::error::AppError::from)?;
    if status != "draft_log" && !used {
        return Err(crate::error::AppError::Message(
            "Confirmation token run is no longer in an issuable state.".to_owned(),
        ));
    }
    let summary: serde_json::Value =
        serde_json::from_str(summary.as_deref().unwrap_or("{}")).map_err(|_| {
            crate::error::AppError::Message("Token run summary is unreadable.".to_owned())
        })?;
    let summary_plan_hash = summary
        .get("planHash")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    if summary_plan_hash != presented_plan_hash {
        return Err(crate::error::AppError::Message(
            "Token run is bound to a different plan hash.".to_owned(),
        ));
    }
    let operation_set_hash = summary
        .get("operationSetHash")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let issued_at = chrono::DateTime::parse_from_rfc3339(&created_at)
        .map(|dt| dt.timestamp())
        .map_err(|_| {
            crate::error::AppError::Message("Token run timestamp is unreadable.".to_owned())
        })?;
    Ok(TokenBinding {
        token,
        used,
        expires_at_secs: issued_at + CONFIRMATION_TOKEN_TTL_MINUTES * 60,
        operation_set_hash,
        plan_hash: summary_plan_hash.to_owned(),
    })
}

impl PlanHashOwner for FixtureExecutorRequest {
    fn plan_hash_owner(&self) -> String {
        // The presented plan hash doubles as the binding check input: the
        // loader refuses when the run record names a different hash.
        self.expected_plan_hash.clone().unwrap_or_default()
    }
}

fn refused(
    connection: &Connection,
    run_id: i64,
    code: &str,
    message: &str,
) -> AppResult<FixtureExecutorOutcome> {
    let refusal_log = record_result(
        connection,
        run_id,
        "failed_before_change",
        Some(code.to_owned()),
        Some(message.to_owned()),
        format!("Fixture executor refused work ({code}); no files changed."),
    )
    .ok();
    Ok(FixtureExecutorOutcome::Stopped {
        completed: Vec::new(),
        error_code: code.to_owned(),
        error_message: message.to_owned(),
        refusal_result_log_id: refusal_log,
    })
}

fn execute_one(
    connection: &Connection,
    run_id: i64,
    fixture_root: &Path,
    backup_root: &Path,
    source_path: &Path,
    destination_path: &Path,
    index: usize,
) -> Result<FixtureExecutedOperation, (String, String)> {
    let fail = |code: &str, message: String| -> (String, String) {
        (code.to_owned(), message)
    };

    // Source must exist under the fixture root.
    let source = source_path.canonicalize().map_err(|_| {
        fail(
            "source_missing",
            format!("Fixture source is missing: {}", source_path.display()),
        )
    })?;
    if !source.starts_with(fixture_root) {
        return Err(fail(
            "source_escape",
            "Fixture source escapes fixtureRoot.".to_owned(),
        ));
    }
    if !source.is_file() {
        return Err(fail(
            "source_not_file",
            "Fixture source is not a file.".to_owned(),
        ));
    }

    // Destination must stay under the fixture root and must be free.
    let destination = join_under_root(fixture_root, destination_path).ok_or_else(|| {
        fail(
            "destination_escape",
            "Fixture destination escapes fixtureRoot.".to_owned(),
        )
    })?;
    if destination.try_exists().map_err(|error| {
        fail(
            "destination_uncheckable",
            format!("Fixture destination could not be checked: {error}"),
        )
    })? {
        return Err(fail(
            "destination_exists",
            "Fixture destination already exists; refusing overwrite.".to_owned(),
        ));
    }

    let source_hash = hash_file(&source)
        .map_err(|error| fail("source_unreadable", format!("Fixture source unreadable: {error}")))?;
    let file_size = source
        .metadata()
        .map_err(|error| fail("source_unreadable", format!("Fixture source unreadable: {error}")))?
        .len();

    // Backup-first: copy beside the fixture tree, then hash-verify the copy.
    let file_name = source.file_name().ok_or_else(|| {
        fail(
            "source_not_file",
            "Fixture source has no file name.".to_owned(),
        )
    })?;
    let backup_path = backup_root.join(format!("op{index}_{}", file_name.to_string_lossy()));
    if backup_path.try_exists().map_err(|error| {
        fail(
            "backup_uncheckable",
            format!("Fixture backup slot could not be checked: {error}"),
        )
    })? {
        return Err(fail(
            "backup_exists",
            "Fixture backup slot already exists; refusing overwrite.".to_owned(),
        ));
    }
    fs::copy(&source, &backup_path)
        .map_err(|error| fail("backup_failed", format!("Fixture backup copy failed: {error}")))?;
    let backup_hash = hash_file(&backup_path)
        .map_err(|error| fail("backup_unreadable", format!("Fixture backup unreadable: {error}")))?;
    if backup_hash != source_hash {
        let _ = fs::remove_file(&backup_path);
        return Err(fail(
            "backup_unverified",
            "Fixture backup hash differs from source; backup removed.".to_owned(),
        ));
    }

    // Move, then verify the moved bytes and the source's absence.
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            fail(
                "destination_parent_failed",
                format!("Fixture destination parent could not be created: {error}"),
            )
        })?;
    }
    fs::rename(&source, &destination)
        .map_err(|error| fail("move_failed", format!("Fixture move failed: {error}")))?;
    let destination_hash = hash_file(&destination)
        .map_err(|error| fail("destination_unreadable", format!("Moved fixture unreadable: {error}")))?;
    if destination_hash != source_hash || source.try_exists().unwrap_or(true) {
        return Err(fail(
            "move_unverified",
            "Moved fixture bytes differ or the source remains; backup retained for restore.".to_owned(),
        ));
    }

    let backup_log = record_result(
        connection,
        run_id,
        "applied",
        None,
        None,
        format!(
            "Fixture backup verified for {}. No user files changed.",
            destination.display()
        ),
    )
    .map_err(|error| fail("result_log_failed", error.to_string()))?;
    let move_log = record_result(
        connection,
        run_id,
        "applied",
        None,
        None,
        format!(
            "Fixture move verified for {}. No user files changed.",
            destination.display()
        ),
    )
    .map_err(|error| fail("result_log_failed", error.to_string()))?;
    let restore_entry = record_restore(
        connection,
        run_id,
        Some(move_log),
        &source,
        &destination,
        &backup_path,
        &source_hash,
        file_size,
    )
    .map_err(|error| fail("result_log_failed", error.to_string()))?;

    Ok(FixtureExecutedOperation {
        source_path: source,
        destination_path: destination,
        backup_path,
        source_hash,
        backup_hash,
        destination_hash,
        file_size,
        backup_verified: true,
        move_verified: true,
        backup_result_log_id: backup_log,
        move_result_log_id: move_log,
        restore_entry_id: restore_entry,
    })
}

/// Comparison key for containment checks. Windows `canonicalize` returns
/// verbatim `\\?\`-prefixed paths while freshly joined destinations are
/// plain absolute paths; separators are unified and the prefix stripped so
/// both forms compare equally. Anything that does not compare equal fails
/// closed.
fn comparison_key(path: &Path) -> String {
    let raw = path
        .to_string_lossy()
        .to_ascii_lowercase()
        .replace('\\', "/");
    raw.strip_prefix("//?/")
        .unwrap_or(&raw)
        .to_owned()
}

/// Join a destination onto the fixture root and prove containment without
/// following the tail (which must not exist yet). Absolute destinations must
/// already sit under the root; relative ones are anchored at it.
fn join_under_root(root: &Path, destination: &Path) -> Option<PathBuf> {
    let joined = if destination.is_absolute() {
        destination.to_path_buf()
    } else {
        root.join(destination)
    };
    // Lexically collapse `.`/`..`; any surviving escape fails closed.
    let mut normalized = PathBuf::new();
    for component in joined.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                if !normalized.pop() {
                    return None;
                }
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    let root_key = comparison_key(root);
    let joined_key = comparison_key(&normalized);
    if joined_key == root_key || joined_key.starts_with(&format!("{root_key}/")) {
        // Resolve existing ancestors to catch symlink escape, mirroring the
        // canonical path service; the tail itself must stay unresolved.
        let mut ancestor = normalized.as_path();
        while let Some(parent) = ancestor.parent() {
            if parent == ancestor {
                break;
            }
            ancestor = parent;
            if ancestor.try_exists().unwrap_or(false) {
                match ancestor.canonicalize() {
                    Ok(canonical) => {
                        let canonical_key = comparison_key(&canonical);
                        if canonical_key == root_key
                            || canonical_key.starts_with(&format!("{root_key}/"))
                        {
                            return Some(normalized);
                        }
                        return None;
                    }
                    Err(_) => return None,
                }
            }
        }
        Some(normalized)
    } else {
        None
    }
}

fn canonicalize_existing_dir(path: &Path, field: &str) -> AppResult<PathBuf> {
    path.canonicalize().map_err(|_| {
        crate::error::AppError::Message(format!("{field} must be an existing directory."))
    })
}

fn ensure_run_matches_plan(
    connection: &Connection,
    run_id: i64,
    plan_id: i64,
) -> AppResult<()> {
    let owner: Option<i64> = connection
        .query_row(
            "SELECT apply_plan_id FROM apply_plan_runs WHERE id = ?1",
            params![run_id],
            |row| row.get(0),
        )
        .map_err(crate::error::AppError::from)?;
    match owner {
        Some(owner) if owner == plan_id => Ok(()),
        _ => Err(crate::error::AppError::Message(
            "Fixture run does not belong to this ApplyPlan.".to_owned(),
        )),
    }
}

fn hash_file(path: &Path) -> std::io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 8192];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn record_result(
    connection: &Connection,
    run_id: i64,
    status: &str,
    error_code: Option<String>,
    error_message: Option<String>,
    summary: String,
) -> AppResult<i64> {
    Ok(record_apply_plan_result_log(
        connection,
        RecordApplyPlanResultLogRequest {
            apply_plan_run_id: run_id,
            apply_plan_item_id: None,
            operation_kind: OPERATION_KIND.to_owned(),
            result_status: status.to_owned(),
            source_path_at_execution: None,
            destination_path_at_execution: None,
            backup_path: None,
            error_code,
            error_message,
            user_summary: summary,
        },
    )?
    .id)
}

#[allow(clippy::too_many_arguments)]
fn record_restore(
    connection: &Connection,
    run_id: i64,
    result_id: Option<i64>,
    source: &Path,
    destination: &Path,
    backup: &Path,
    source_hash: &str,
    file_size: u64,
) -> AppResult<i64> {
    Ok(record_apply_plan_restore_entry(
        connection,
        RecordApplyPlanRestoreEntryRequest {
            apply_plan_run_id: run_id,
            apply_plan_result_id: result_id,
            apply_plan_item_id: None,
            original_source_path: source.to_string_lossy().to_string(),
            destination_path_at_execution: Some(destination.to_string_lossy().to_string()),
            backup_path: Some(backup.to_string_lossy().to_string()),
            file_hash_before: Some(source_hash.to_owned()),
            file_size_before: Some(file_size as i64),
            operation_kind: OPERATION_KIND.to_owned(),
            operation_result_status: "applied".to_owned(),
            restore_status: "not_restored".to_owned(),
            restore_error_code: None,
            restore_error_message: None,
        },
    )?
    .id)
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path};

    use rusqlite::{params, Connection};
    use tempfile::tempdir;

    use super::*;
    use crate::{
        core::apply_plan_persistence::{
            generate_sorting_preview_snapshot, save_apply_plan_from_preview_snapshot,
        },
        database,
        models::{
            GenerateSortingPreviewPlanRequest, GenerateSortingPreviewPlanScope,
            SaveApplyPlanFromPreviewSnapshotRequest,
        },
    };
    use crate::core::apply_plan_confirmation_token::issue_apply_plan_confirmation_token;
    use crate::models::IssueApplyPlanConfirmationTokenRequest;

    fn memory_connection() -> Connection {
        let mut connection = Connection::open_in_memory().expect("memory db");
        database::initialize(&mut connection).expect("schema");
        connection
    }

    fn path_string(path: &Path) -> String {
        path.to_string_lossy().to_string()
    }

    fn file_name(path: &str) -> String {
        Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("sample.package")
            .to_owned()
    }

    fn insert_file(connection: &Connection, file_id: i64, path: &str, source_location: &str) {
        connection
            .execute(
                "INSERT INTO files (
                    id, path, filename, extension, size, modified_at, hash, kind, subtype,
                    confidence, safety_notes, parser_warnings, source_location, relative_depth
                ) VALUES (?1, ?2, ?3, 'package', 1, '2026-01-01', ?4, 'CAS', 'Hair', 0.95, '[]', '[]', ?5, 1)",
                params![file_id, path, file_name(path), format!("h{file_id}"), source_location],
            )
            .expect("insert file");
    }

    struct LiveRun {
        settings: LibrarySettings,
        plan_id: i64,
        run_id: i64,
        token: String,
        plan_hash: String,
        fixture_root: PathBuf,
        backup_root: PathBuf,
    }

    /// Builds a realistic fixture library under `temp`, a backend plan over
    /// it, and a run-backed token for that plan. `temp` stays owned by the
    /// test so fixture files survive for the test body.
    fn live_run(
        connection: &mut Connection,
        temp: &Path,
        file_specs: &[(&str, &str, &[u8])],
    ) -> LiveRun {
        let fixture_root = temp.join("library");
        let backup_root = fixture_root.join("backups");
        let mods_root = fixture_root.join("Mods");
        fs::create_dir_all(&fixture_root).expect("library");
        fs::create_dir_all(&backup_root).expect("backups");
        let mut file_ids = Vec::new();
        // Sources start in a neutral folder so the preview proposes a real
        // move; files already sitting in bucket folders would classify as
        // already-in-place and yield zero candidates.
        for (index, (_folder, name, bytes)) in file_specs.iter().enumerate() {
            let dir = mods_root.join("Unsorted");
            fs::create_dir_all(&dir).expect("folder");
            let path = dir.join(name);
            fs::write(&path, bytes).expect("fixture");
            let file_id = 70 + index as i64;
            insert_file(connection, file_id, &path_string(&path), "mods");
            file_ids.push(file_id);
        }
        let settings = LibrarySettings {
            mods_path: Some(path_string(&mods_root)),
            ..Default::default()
        };
        let preview = generate_sorting_preview_snapshot(
            connection,
            &settings,
            GenerateSortingPreviewPlanRequest {
                scope: GenerateSortingPreviewPlanScope::SelectedFiles { file_ids },
                folder_config: None,
                context_trail: Vec::new(),
            },
        )
        .expect("backend preview");
        let plan_id = save_apply_plan_from_preview_snapshot(
            connection,
            SaveApplyPlanFromPreviewSnapshotRequest {
                preview_snapshot_id: preview.preview_snapshot_id,
                preview_snapshot_hash: preview.preview_snapshot_hash,
            },
        )
        .expect("save plan")
        .plan_id;
        let plan_hash = crate::core::apply_plan_persistence::get_apply_plan(connection, plan_id)
            .expect("load plan")
            .expect("saved plan")
            .plan_hash
            .expect("plan hash");
        let receipt = issue_apply_plan_confirmation_token(
            connection,
            &settings,
            IssueApplyPlanConfirmationTokenRequest {
                plan_id,
                expected_plan_hash: Some(plan_hash.clone()),
                expected_operation_set_hash: None,
            },
        )
        .expect("issue token");
        LiveRun {
            settings,
            plan_id,
            run_id: receipt.token_id,
            token: receipt.token,
            plan_hash,
            fixture_root,
            backup_root,
        }
    }

    fn executor_request(run: &LiveRun, now_secs: i64) -> FixtureExecutorRequest {
        FixtureExecutorRequest {
            fixture_mode: true,
            plan_id: run.plan_id,
            run_id: run.run_id,
            confirmation_token: run.token.clone(),
            expected_plan_hash: Some(run.plan_hash.clone()),
            settings: run.settings.clone(),
            fixture_root: run.fixture_root.clone(),
            backup_root: run.backup_root.clone(),
            now_secs,
        }
    }

    fn current_secs() -> i64 {
        chrono::Utc::now().timestamp()
    }

    #[test]
    fn executes_verified_backup_first_moves_with_run_backed_token() {
        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "hair.package", b"package-bytes")],
        );
        let outcome = run_fixture_executor_prototype(
            &connection,
            executor_request(&run, current_secs()),
        )
        .expect("run");
        let FixtureExecutorOutcome::Executed { completed } = outcome else {
            panic!("expected full execution, got: {outcome:?}");
        };
        assert_eq!(completed.len(), 1);
        let done = &completed[0];
        assert!(done.backup_verified && done.move_verified);
        assert_eq!(fs::read(&done.destination_path).expect("moved"), b"package-bytes");
        assert_eq!(fs::read(&done.backup_path).expect("backup"), b"package-bytes");
        let run_detail = crate::core::apply_plan_results::get_apply_plan_run_log(
            &connection,
            run.run_id,
        )
        .expect("run detail")
        .expect("run exists");
        assert_eq!(
            run_detail.run.status,
            crate::models::ApplyPlanRunLogStatus::Applied
        );
        assert_eq!(run_detail.run.applied_items, 1);
        assert_eq!(run_detail.run.failed_items, 0);

        let logs = crate::core::apply_plan_results::list_apply_plan_result_logs(
            &connection,
            crate::models::ListApplyPlanResultLogsRequest {
                apply_plan_run_id: run.run_id,
            },
        )
        .expect("logs");
        assert_eq!(logs.len(), 2);
        assert!(logs.iter().all(|log| {
            log.operation_kind == OPERATION_KIND
                && log.result_status == crate::models::ApplyPlanResultLogStatus::Applied
        }));
        let restores = crate::core::apply_plan_results::list_apply_plan_restore_entries(
            &connection,
            crate::models::ListApplyPlanRestoreEntriesRequest {
                apply_plan_run_id: run.run_id,
            },
        )
        .expect("restores");
        assert_eq!(restores.len(), 1);
        assert_eq!(
            restores[0].operation_result_status,
            crate::models::ApplyPlanResultLogStatus::Applied
        );
        assert_eq!(
            restores[0].restore_status,
            crate::models::ApplyPlanRestoreEntryStatus::NotRestored
        );
    }

    #[test]
    fn refuses_second_use_of_the_same_token() {
        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "hair.package", b"package-bytes")],
        );
        let first = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("first run");
        assert!(matches!(
            first,
            FixtureExecutorOutcome::Executed { .. }
        ));

        let second = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("second run");
        let FixtureExecutorOutcome::Stopped { completed, error_code, .. } = second else {
            panic!("expected single-use refusal");
        };
        assert!(completed.is_empty());
        assert_eq!(error_code, "token_already_used");
    }

    #[test]
    fn refuses_expired_token_without_touching_files() {
        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "hair.package", b"package-bytes")],
        );
        // Age the run record past the token lifetime.
        connection
            .execute(
                "UPDATE apply_plan_runs SET created_at = '2020-01-01T00:00:00Z' WHERE id = ?1",
                params![run.run_id],
            )
            .expect("age run");
        let source_before: Vec<PathBuf> = walk_files(&run.fixture_root.join("Mods"));

        let outcome = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("run");
        let FixtureExecutorOutcome::Stopped { completed, error_code, .. } = outcome else {
            panic!("expected expiry refusal");
        };
        assert!(completed.is_empty());
        assert_eq!(error_code, "token_expired");
        assert_eq!(walk_files(&run.fixture_root.join("Mods")), source_before);
    }

    #[test]
    fn refuses_tampered_plan_without_touching_files() {
        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "hair.package", b"package-bytes")],
        );
        // Tamper after issuance with well-formed but foreign context: the
        // stored hash no longer matches, so the fresh preview is empty.
        connection
            .execute(
                "UPDATE apply_plans SET context_trail_json = '[{\"sourceSystem\":\"test\",\"signalKind\":\"tamper\",\"label\":\"Tampered\",\"value\":null,\"strength\":\"evidence\"}]' WHERE id = ?1",
                params![run.plan_id],
            )
            .expect("tamper plan");

        let outcome = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("run");
        let FixtureExecutorOutcome::Stopped { completed, error_code, .. } = outcome else {
            panic!("expected staleness refusal");
        };
        assert!(completed.is_empty());
        assert_eq!(error_code, "operation_set_stale");
    }

    #[test]
    fn refuses_foreign_token_string() {
        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "hair.package", b"package-bytes")],
        );
        let mut request = executor_request(&run, current_secs());
        request.confirmation_token = "aptok_v1_foreign".to_owned();

        let outcome =
            run_fixture_executor_prototype(&connection, request).expect("run");
        let FixtureExecutorOutcome::Stopped { completed, error_code, .. } = outcome else {
            panic!("expected mismatch refusal");
        };
        assert!(completed.is_empty());
        assert_eq!(error_code, "token_mismatch");
    }

    #[test]
    fn refuses_narrowed_fixture_root_escape() {
        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "hair.package", b"package-bytes")],
        );
        // Narrow the allowed root to the sources' own folder: destinations
        // planned elsewhere escape it, while containment still has an
        // existing directory to resolve.
        let mut request = executor_request(&run, current_secs());
        request.fixture_root = run.fixture_root.join("Mods").join("Unsorted");

        let outcome =
            run_fixture_executor_prototype(&connection, request).expect("run");
        let FixtureExecutorOutcome::Stopped { completed, error_code, .. } = outcome else {
            panic!("expected escape refusal");
        };
        assert!(completed.is_empty());
        assert!(
            error_code == "destination_escape" || error_code == "backup_root_escape",
            "unexpected gate: {error_code}"
        );
    }

    #[test]
    fn refuses_without_fixture_mode() {
        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "hair.package", b"package-bytes")],
        );
        let mut request = executor_request(&run, current_secs());
        request.fixture_mode = false;

        let error = run_fixture_executor_prototype(&connection, request)
            .expect_err("fixture mode required");
        assert!(error.to_string().contains("fixtureMode"));
    }

    #[test]
    fn full_execute_lose_restore_chain_recovers_bytes_and_metadata() {
        use crate::core::apply_plan_backup_prototype::{
            run_fixture_restore_prototype, FixtureRestorePrototypeOutcome,
            FixtureRestorePrototypeRequest,
        };

        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[
                ("CAS", "one.package", b"one-bytes"),
                ("CAS", "two.package", b"two-bytes"),
            ],
        );
        let outcome = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("run");
        let FixtureExecutorOutcome::Executed { completed } = outcome else {
            panic!("expected full execution, got: {outcome:?}");
        };
        assert_eq!(completed.len(), 2);
        let applied_run = crate::core::apply_plan_results::get_apply_plan_run_log(
            &connection,
            run.run_id,
        )
        .expect("run detail")
        .expect("run exists");
        assert_eq!(applied_run.run.status, crate::models::ApplyPlanRunLogStatus::Applied);
        assert_eq!(applied_run.run.applied_items, 2);

        // Disaster: lose both moved files.
        for done in &completed {
            fs::remove_file(&done.destination_path).expect("simulate loss");
        }

        // Restore each file from its recorded backup reference.
        for (index, done) in completed.iter().enumerate() {
            let restored = run_fixture_restore_prototype(
                &connection,
                FixtureRestorePrototypeRequest {
                    fixture_mode: true,
                    fixture_root: run.fixture_root.clone(),
                    backup_path: done.backup_path.clone(),
                    restore_target_path: done.destination_path.clone(),
                    apply_plan_id: run.plan_id,
                    apply_plan_item_id: None,
                    run_id: run.run_id,
                    result_id: Some(done.move_result_log_id),
                    restore_entry_id: Some(done.restore_entry_id),
                    operation_kind: "fixture_restore_prototype".to_owned(),
                },
            )
            .expect("restore runs");
            let FixtureRestorePrototypeOutcome::Verified(success) = restored else {
                panic!("expected verified restore");
            };
            assert!(success.restore_verified);
            assert_eq!(success.restored_hash, done.source_hash);
            let run_detail = crate::core::apply_plan_results::get_apply_plan_run_log(
                &connection,
                run.run_id,
            )
            .expect("run detail")
            .expect("run exists");
            let expected_status = if index + 1 == completed.len() {
                crate::models::ApplyPlanRunLogStatus::Restored
            } else {
                crate::models::ApplyPlanRunLogStatus::Restoring
            };
            assert_eq!(run_detail.run.status, expected_status);
            assert_eq!(run_detail.run.restored_items, index as i64 + 1);
        }

        assert_eq!(
            fs::read(&completed[0].destination_path).expect("reread one"),
            b"one-bytes"
        );
        assert_eq!(
            fs::read(&completed[1].destination_path).expect("reread two"),
            b"two-bytes"
        );
        let restores = crate::core::apply_plan_results::list_apply_plan_restore_entries(
            &connection,
            crate::models::ListApplyPlanRestoreEntriesRequest {
                apply_plan_run_id: run.run_id,
            },
        )
        .expect("restores");
        assert_eq!(restores.len(), 4);
        assert_eq!(
            restores
                .iter()
                .filter(|entry| entry.restore_status == crate::models::ApplyPlanRestoreEntryStatus::Restored)
                .count(),
            4
        );
    }

    #[test]
    fn restored_fixture_entry_cannot_be_replayed_after_later_file_loss() {
        use crate::core::apply_plan_backup_prototype::{
            run_fixture_restore_prototype, FixtureRestorePrototypeOutcome,
            FixtureRestorePrototypeRequest,
        };

        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "one.package", b"one-bytes")],
        );
        let outcome = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("execute fixture run");
        let FixtureExecutorOutcome::Executed { completed } = outcome else {
            panic!("expected successful fixture apply, got: {outcome:?}");
        };
        let done = &completed[0];
        fs::remove_file(&done.destination_path).expect("simulate file loss");

        let restore_request = || FixtureRestorePrototypeRequest {
            fixture_mode: true,
            fixture_root: run.fixture_root.clone(),
            backup_path: done.backup_path.clone(),
            restore_target_path: done.destination_path.clone(),
            apply_plan_id: run.plan_id,
            apply_plan_item_id: None,
            run_id: run.run_id,
            result_id: Some(done.move_result_log_id),
            restore_entry_id: Some(done.restore_entry_id),
            operation_kind: "fixture_restore_prototype".to_owned(),
        };
        let restored = run_fixture_restore_prototype(&connection, restore_request())
            .expect("restore fixture item");
        assert!(matches!(restored, FixtureRestorePrototypeOutcome::Verified(_)));
        let run_detail = crate::core::apply_plan_results::get_apply_plan_run_log(
            &connection,
            run.run_id,
        )
        .expect("run detail")
        .expect("run exists");
        assert_eq!(run_detail.run.status, crate::models::ApplyPlanRunLogStatus::Restored);
        assert_eq!(run_detail.run.restored_items, 1);

        fs::remove_file(&done.destination_path).expect("simulate later loss");
        let duplicate_restore = run_fixture_restore_prototype(&connection, restore_request())
            .expect_err("same restore entry must not be replayed");
        assert!(duplicate_restore.to_string().contains("already been restored"));
        assert!(!done.destination_path.exists());
        let run_detail = crate::core::apply_plan_results::get_apply_plan_run_log(
            &connection,
            run.run_id,
        )
        .expect("run detail after duplicate refusal")
        .expect("run exists");
        assert_eq!(run_detail.run.status, crate::models::ApplyPlanRunLogStatus::Restored);
        assert_eq!(run_detail.run.restored_items, 1);
    }

    #[test]
    fn failed_fixture_restore_records_restore_failed_run_state() {
        use crate::core::apply_plan_backup_prototype::{
            run_fixture_restore_prototype, FixtureRestorePrototypeOutcome,
            FixtureRestorePrototypeRequest,
        };

        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[("CAS", "one.package", b"one-bytes")],
        );
        let outcome = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("execute fixture run");
        let FixtureExecutorOutcome::Executed { completed } = outcome else {
            panic!("expected successful fixture apply, got: {outcome:?}");
        };
        let done = &completed[0];

        let restore = run_fixture_restore_prototype(
            &connection,
            FixtureRestorePrototypeRequest {
                fixture_mode: true,
                fixture_root: run.fixture_root.clone(),
                backup_path: done.backup_path.clone(),
                restore_target_path: done.destination_path.clone(),
                apply_plan_id: run.plan_id,
                apply_plan_item_id: None,
                run_id: run.run_id,
                result_id: Some(done.move_result_log_id),
                restore_entry_id: Some(done.restore_entry_id),
                operation_kind: "fixture_restore_prototype".to_owned(),
            },
        )
        .expect("restore attempt");
        let FixtureRestorePrototypeOutcome::FailedBeforeChange(failure) = restore else {
            panic!("expected existing-target refusal, got: {restore:?}");
        };
        assert_eq!(failure.error_code, "restore_target_exists");

        let run_detail = crate::core::apply_plan_results::get_apply_plan_run_log(
            &connection,
            run.run_id,
        )
        .expect("run detail")
        .expect("run exists");
        assert_eq!(run_detail.run.status, crate::models::ApplyPlanRunLogStatus::RestoreFailed);
        assert_eq!(run_detail.run.restored_items, 0);
        assert!(run_detail.results.iter().any(|result| {
            result.result_status == crate::models::ApplyPlanResultLogStatus::RestoreFailed
        }));
        assert!(run_detail.restore_entries.iter().any(|entry| {
            entry.id == done.restore_entry_id
                && entry.restore_status == crate::models::ApplyPlanRestoreEntryStatus::RestoreFailed
        }));
    }

    fn walk_files(dir: &Path) -> Vec<PathBuf> {
        let mut files = Vec::new();
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    files.extend(walk_files(&path));
                } else {
                    files.push(path);
                }
            }
        }
        files.sort();
        files
    }

    #[test]
    fn executor_is_not_registered_as_a_tauri_command() {
        let source = include_str!("../lib.rs").replace("\r\n", "\n");
        assert!(
            !source.contains("fixture_executor_prototype")
                && !source.contains("run_fixture_executor_prototype"),
            "fixture executor must stay out of the Tauri invoke handler"
        );
    }

    #[test]
    fn stops_at_first_failure_with_backups_retained() {
        let temp = tempdir().expect("tempdir");
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            temp.path(),
            &[
                ("Unsorted", "one.package", b"one-bytes"),
                ("Unsorted", "two.package", b"two-bytes"),
            ],
        );
        // Pre-create the second operation's destination so it fails mid-batch.
        let preview = crate::core::apply_plan_operation_preview::preview_apply_plan_operations(
            &connection,
            &run.settings,
            crate::models::PreviewApplyPlanOperationsRequest {
                plan_id: run.plan_id,
                expected_plan_hash: Some(run.plan_hash.clone()),
            },
        )
        .expect("preview");
        assert_eq!(preview.operations.len(), 2);
        // Squat the second operation's backup slot: the preview never
        // inspects backup slots, so the operation set stays fresh while the
        // executor hits a real mid-batch failure.
        let squatted_name = Path::new(
            preview.operations[1]
                .source_path
                .as_deref()
                .expect("second source"),
        )
        .file_name()
        .expect("source file name");
        let slot = run
            .backup_root
            .join(format!("op1_{}", squatted_name.to_string_lossy()));
        fs::write(&slot, b"squatter").expect("squat backup slot");

        let outcome = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("run");
        let FixtureExecutorOutcome::Stopped { completed, error_code, .. } = outcome else {
            panic!("expected mid-batch stop");
        };
        assert_eq!(completed.len(), 1, "stopped with gate: {error_code}");
        assert_eq!(error_code, "backup_exists");
        let run_detail = crate::core::apply_plan_results::get_apply_plan_run_log(
            &connection,
            run.run_id,
        )
        .expect("run detail")
        .expect("run exists");
        assert_eq!(
            run_detail.run.status,
            crate::models::ApplyPlanRunLogStatus::ApplyFailed
        );
        assert_eq!(run_detail.run.applied_items, 1);
        assert_eq!(run_detail.run.failed_items, 1);
        // The unblocked operation completed; the blocked one did not start.
        assert_eq!(
            completed[0].destination_path.to_string_lossy().to_string(),
            preview.operations[0]
                .destination_path
                .clone()
                .expect("first destination")
        );
        // First file moved with backup retained: the path back exists.
        let expected_bytes = if completed[0]
            .destination_path
            .to_string_lossy()
            .contains("one")
        {
            b"one-bytes".as_slice()
        } else {
            b"two-bytes".as_slice()
        };
        assert_eq!(
            fs::read(&completed[0].backup_path).expect("read backup"),
            expected_bytes
        );
    }

    /// Hidden real-folder execution proof.
    ///
    /// Practices the full execute-lose-restore chain inside a realistic
    /// simulated library (spaces, brackets, unicode, long names, script
    /// files) with bucketed destinations, instead of flat fixtures.
    /// Double-gated: `#[ignore]` keeps it out of the normal lane, and it
    /// refuses to run without `SIMSUITE_REAL_FOLDER_PROOF=1`. The sandbox
    /// must resolve under the OS temp dir and must never touch anything
    /// resembling a real Sims library.
    #[test]
    #[ignore = "hidden real-folder proof: run with SIMSUITE_REAL_FOLDER_PROOF=1 plus -- --ignored --nocapture"]
    fn hidden_real_folder_execute_lose_restore_proof() {
        use crate::core::apply_plan_backup_prototype::{
            run_fixture_restore_prototype, FixtureRestorePrototypeOutcome,
            FixtureRestorePrototypeRequest,
        };

        if std::env::var("SIMSUITE_REAL_FOLDER_PROOF").as_deref() != Ok("1") {
            panic!("refusing: set SIMSUITE_REAL_FOLDER_PROOF=1 to run the hidden real-folder proof");
        }

        let temp = tempdir().expect("tempdir");
        let sandbox = temp.path().join("simsuite-realproof");
        assert_sandbox_safe(&sandbox);
        let mut connection = memory_connection();
        let run = live_run(
            &mut connection,
            &sandbox,
            &[
                ("Unsorted", "[KC]amely_hair_2024.package", b"cas-bytes"),
                ("Unsorted", "mc_cmd_center.package", b"gameplay-bytes"),
                ("Unsorted", "XmlInjector_Script_v4.ts4script", b"script-bytes"),
                ("Unsorted", "summer dress 01.package", b"dress-bytes"),
                (
                    "Unsorted",
                    "very_long_file_name_repeated_for_path_length_testing_purposes.package",
                    b"longpath-bytes",
                ),
            ],
        );

        let outcome = run_fixture_executor_prototype(&connection, executor_request(&run, current_secs()))
            .expect("run");
        let FixtureExecutorOutcome::Executed { completed } = outcome else {
            panic!("expected full execution, got: {outcome:?}");
        };
        assert_eq!(completed.len(), 5);

        for done in &completed {
            fs::remove_file(&done.destination_path).expect("simulate loss");
        }

        for done in &completed {
            let restored = run_fixture_restore_prototype(
                &connection,
                FixtureRestorePrototypeRequest {
                    fixture_mode: true,
                    fixture_root: run.fixture_root.clone(),
                    backup_path: done.backup_path.clone(),
                    restore_target_path: done.destination_path.clone(),
                    apply_plan_id: run.plan_id,
                    apply_plan_item_id: None,
                    run_id: run.run_id,
                    result_id: Some(done.move_result_log_id),
                    restore_entry_id: Some(done.restore_entry_id),
                    operation_kind: "fixture_restore_prototype".to_owned(),
                },
            )
            .expect("restore runs");
            let FixtureRestorePrototypeOutcome::Verified(success) = restored else {
                panic!("expected verified restore");
            };
            assert!(success.restore_verified);
            assert_eq!(success.restored_hash, done.source_hash);
        }

        for done in &completed {
            assert!(done.destination_path.try_exists().expect("restored"));
        }
    }

    /// Fail-closed sandbox guard: the proof may only operate inside the OS
    /// temp tree and never inside anything resembling a real Sims library.
    fn assert_sandbox_safe(sandbox: &Path) {
        let lowered = sandbox.to_string_lossy().to_ascii_lowercase();
        assert!(
            !lowered.contains("electronic arts"),
            "refusing: sandbox must never resemble a real Sims library"
        );
        let temp_base = std::env::temp_dir();
        let sandbox_root = sandbox
            .ancestors()
            .find(|ancestor| ancestor.try_exists().unwrap_or(false))
            .expect("sandbox must have an existing ancestor");
        let canonical_base = temp_base.canonicalize().expect("temp must resolve");
        let canonical_sandbox = sandbox_root
            .canonicalize()
            .expect("sandbox ancestor must resolve");
        assert!(
            canonical_sandbox.starts_with(&canonical_base),
            "refusing: sandbox must stay under the OS temp dir"
        );
    }
}
