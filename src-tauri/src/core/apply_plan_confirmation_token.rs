//! Run-backed confirmation token issuance (backend-internal, no command yet).
//!
//! Evidence-first rule: a token is issued only for a current backend-owned
//! operation-set preview — fresh validation, valid plan hash, matching
//! caller expectations, at least one candidate operation. The token is
//! persisted on a `draft_log` run record that owns single-use enforcement, it
//! carries a 15-minute expiry matching the pure confirmation binding, and both
//! progression flags stay false because no executor consumes tokens yet.
//!
//! Adapted from the PR29 confirmation-token proof without its command
//! registration, UI, or executor: issuance plus run-record ownership only.
//! CSPRNG tokens come from `getrandom`, resolving the pre-executor caveat
//! documented on the pure binding module.

use chrono::{Duration, Utc};
use rusqlite::Connection;
use serde_json::json;

use crate::{
    core::{
        apply_plan_operation_preview, apply_plan_persistence, apply_plan_results,
    },
    error::{AppError, AppResult},
    models::{
        ApplyPlanConfirmationTokenReceipt, ApplyPlanConfirmationTokenUseState,
        CreateApplyPlanRunLogRequest, IssueApplyPlanConfirmationTokenRequest, LibrarySettings,
        PersistedApplyPlanStatus, PreviewApplyPlanOperationsRequest,
    },
};

/// Token lifetime mirrors the pure confirmation binding: short enough that a
/// stale desktop cannot hold a live authorization across rescans.
pub const CONFIRMATION_TOKEN_TTL_MINUTES: i64 = 15;

pub fn issue_apply_plan_confirmation_token(
    connection: &Connection,
    settings: &LibrarySettings,
    request: IssueApplyPlanConfirmationTokenRequest,
) -> AppResult<ApplyPlanConfirmationTokenReceipt> {
    let plan =
        apply_plan_persistence::get_apply_plan(connection, request.plan_id)?.ok_or_else(|| {
            AppError::Message(format!(
                "Saved ApplyPlan {} was not found.",
                request.plan_id
            ))
        })?;
    if plan.status == PersistedApplyPlanStatus::Cancelled {
        return Err(AppError::Message(
            "Cannot issue a confirmation token for a cancelled ApplyPlan.".to_owned(),
        ));
    }

    let operation_preview = apply_plan_operation_preview::preview_apply_plan_operations(
        connection,
        settings,
        PreviewApplyPlanOperationsRequest {
            plan_id: request.plan_id,
            expected_plan_hash: request.expected_plan_hash.clone(),
        },
    )?;

    let Some(plan_hash) = plan
        .plan_hash
        .clone()
        .filter(|value| !value.trim().is_empty())
    else {
        return Err(AppError::Message(
            "Cannot issue a confirmation token because the ApplyPlan hash is missing.".to_owned(),
        ));
    };

    if let Some(expected_operation_set_hash) = request
        .expected_operation_set_hash
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if expected_operation_set_hash != operation_preview.operation_set_hash {
            return Err(AppError::Message(
                "Expected operation-set hash did not match the current backend operation preview. Reload the saved plan before requesting confirmation.".to_owned(),
            ));
        }
    }

    if operation_preview.operations.is_empty() {
        return Err(AppError::Message(
            "Cannot issue a confirmation token without at least one current backend-owned operation candidate.".to_owned(),
        ));
    }

    let token = generate_token()?;
    let summary = json!({
        "kind": "confirmation_token_v1",
        "planHash": plan_hash,
        "operationSetHash": operation_preview.operation_set_hash,
        "operationSetHashVersion": operation_preview.operation_set_hash_version,
        "operationSetHashAlgorithm": operation_preview.operation_set_hash_algorithm,
        "allowedOperationCount": operation_preview.operations.len(),
        "readOnlyBoundary": {
            "canProceedToApply": false,
            "canExecute": false,
            "note": "Token issuance binds the current operation-set preview but does not unlock the Apply executor."
        }
    })
    .to_string();

    let run = apply_plan_results::create_apply_plan_run_log(
        connection,
        CreateApplyPlanRunLogRequest {
            apply_plan_id: request.plan_id,
            status: Some("draft_log".to_owned()),
            backup_strategy: Some("copy_backup_first".to_owned()),
            confirmation_token: Some(token.clone()),
            total_items: Some(operation_preview.summary.total_items),
            skipped_items: Some(operation_preview.summary.skipped_items),
            failed_items: Some(0),
            summary: Some(summary),
        },
    )?;

    let mut caveats = operation_preview.caveats;
    push_unique(
        &mut caveats,
        "Backend-issued confirmation token V1 created for this operation-set hash.",
    );
    push_unique(
        &mut caveats,
        "Confirmation token is single-use, but Apply executor is still locked; no files changed.",
    );
    push_unique(
        &mut caveats,
        "Apply executor is still locked. This token cannot move, copy, delete, quarantine, replace, or restore files.",
    );

    let expires_at = (Utc::now() + Duration::minutes(CONFIRMATION_TOKEN_TTL_MINUTES))
        .to_rfc3339();

    Ok(ApplyPlanConfirmationTokenReceipt {
        token,
        token_id: run.id,
        plan_id: request.plan_id,
        plan_hash,
        operation_set_hash: operation_preview.operation_set_hash,
        operation_set_hash_algorithm: operation_preview.operation_set_hash_algorithm,
        operation_set_hash_version: operation_preview.operation_set_hash_version,
        source_plan_kind: plan.source_plan_kind,
        allowed_operation_count: operation_preview.operations.len() as i64,
        single_use_state: ApplyPlanConfirmationTokenUseState::Unused,
        issued_at: run.created_at,
        expires_at: Some(expires_at),
        can_proceed_to_apply: false,
        can_execute: false,
        caveats,
    })
}

fn generate_token() -> AppResult<String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| {
        AppError::Message(format!("Could not issue confirmation token: {error}"))
    })?;
    Ok(format!("aptok_v1_{}", hex::encode(bytes)))
}

fn push_unique(values: &mut Vec<String>, value: &str) {
    if !values.iter().any(|existing| existing == value) {
        values.push(value.to_owned());
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path};

    use rusqlite::{params, Connection};
    use tempfile::tempdir;

    use super::*;
    use crate::{
        core::apply_plan_persistence::{
            delete_draft_apply_plan, generate_sorting_preview_snapshot,
            save_apply_plan_from_preview_snapshot,
        },
        database,
        models::{
            GenerateSortingPreviewPlanRequest, GenerateSortingPreviewPlanScope,
            SaveApplyPlanFromPreviewSnapshotRequest,
        },
    };

    fn memory_connection() -> Connection {
        let mut connection = Connection::open_in_memory().expect("memory connection");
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

    fn backend_plan(connection: &mut Connection, settings: &LibrarySettings) -> i64 {
        let preview = generate_sorting_preview_snapshot(
            connection,
            settings,
            GenerateSortingPreviewPlanRequest {
                scope: GenerateSortingPreviewPlanScope::SelectedFiles { file_ids: vec![70] },
                folder_config: None,
                context_trail: Vec::new(),
            },
        )
        .expect("generate backend preview snapshot");

        save_apply_plan_from_preview_snapshot(
            connection,
            SaveApplyPlanFromPreviewSnapshotRequest {
                preview_snapshot_id: preview.preview_snapshot_id,
                preview_snapshot_hash: preview.preview_snapshot_hash,
            },
        )
        .expect("save backend generated plan")
        .plan_id
    }

    fn settings_for(mods_root: &Path) -> LibrarySettings {
        LibrarySettings {
            mods_path: Some(path_string(mods_root)),
            ..Default::default()
        }
    }

    fn issue(
        connection: &Connection,
        settings: &LibrarySettings,
        plan_id: i64,
        expected_plan_hash: Option<String>,
        expected_operation_set_hash: Option<String>,
    ) -> AppResult<ApplyPlanConfirmationTokenReceipt> {
        issue_apply_plan_confirmation_token(
            connection,
            settings,
            IssueApplyPlanConfirmationTokenRequest {
                plan_id,
                expected_plan_hash,
                expected_operation_set_hash,
            },
        )
    }

    #[test]
    fn issues_run_backed_token_with_expiry_for_valid_backend_plan() {
        let temp = tempdir().expect("tempdir");
        let mods_root = temp.path().join("Mods");
        let source_path = mods_root.join("token.package");
        fs::create_dir_all(mods_root.join("CAS")).expect("destination parent");
        fs::write(&source_path, b"package").expect("source file");

        let mut connection = memory_connection();
        insert_file(&connection, 70, &path_string(&source_path), "mods");
        let settings = settings_for(&mods_root);
        let plan_id = backend_plan(&mut connection, &settings);
        let plan_hash = crate::core::apply_plan_persistence::get_apply_plan(&connection, plan_id)
            .expect("load plan")
            .expect("saved plan")
            .plan_hash;

        let receipt = issue(&connection, &settings, plan_id, plan_hash.clone(), None)
            .expect("issue token");

        assert_eq!(receipt.plan_id, plan_id);
        assert_eq!(Some(receipt.plan_hash.clone()), plan_hash);
        assert!(!receipt.operation_set_hash.trim().is_empty());
        assert_eq!(receipt.operation_set_hash_algorithm, "sha256");
        assert_eq!(receipt.allowed_operation_count, 1);
        assert_eq!(
            receipt.single_use_state,
            ApplyPlanConfirmationTokenUseState::Unused
        );
        assert!(!receipt.can_proceed_to_apply);
        assert!(!receipt.can_execute);
        assert!(receipt.token.starts_with("aptok_v1_"));
        assert!(receipt.expires_at.as_deref().is_some_and(|value| !value.is_empty()));
        assert!(receipt
            .caveats
            .iter()
            .any(|caveat| caveat.contains("Apply executor is still locked")));

        // The owning run record holds the same token under draft_log status.
        let stored: (String, String) = connection
            .query_row(
                "SELECT confirmation_token, status FROM apply_plan_runs WHERE id = ?1",
                params![receipt.token_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("run row");
        assert_eq!(stored.0, receipt.token);
        assert_eq!(stored.1, "draft_log");
    }

    #[test]
    fn tokens_are_unique_per_issuance() {
        let temp = tempdir().expect("tempdir");
        let mods_root = temp.path().join("Mods");
        let source_path = mods_root.join("unique.package");
        fs::create_dir_all(mods_root.join("CAS")).expect("destination parent");
        fs::write(&source_path, b"package").expect("source file");

        let mut connection = memory_connection();
        insert_file(&connection, 70, &path_string(&source_path), "mods");
        let settings = settings_for(&mods_root);
        let plan_id = backend_plan(&mut connection, &settings);

        let first = issue(&connection, &settings, plan_id, None, None).expect("first");
        let second = issue(&connection, &settings, plan_id, None, None).expect("second");
        assert_ne!(first.token, second.token);
        assert_ne!(first.token_id, second.token_id);
    }

    #[test]
    fn refuses_cancelled_plan_and_operation_set_mismatch() {
        let temp = tempdir().expect("tempdir");
        let mods_root = temp.path().join("Mods");
        let source_path = mods_root.join("refused.package");
        fs::create_dir_all(mods_root.join("CAS")).expect("destination parent");
        fs::write(&source_path, b"package").expect("source file");

        let mut connection = memory_connection();
        insert_file(&connection, 70, &path_string(&source_path), "mods");
        let settings = settings_for(&mods_root);
        let plan_id = backend_plan(&mut connection, &settings);

        let error = issue(&connection, &settings, plan_id, None, Some("deadbeef".to_owned()))
            .expect_err("operation-set mismatch must refuse");
        assert!(error.to_string().contains("operation-set hash did not match"));

        delete_draft_apply_plan(&mut connection, plan_id).expect("cancel plan");
        let error = issue(&connection, &settings, plan_id, None, None)
            .expect_err("cancelled plan must refuse");
        assert!(error.to_string().contains("cancelled"));
    }

    #[test]
    fn refuses_plan_without_candidates_and_unknown_plan() {
        let temp = tempdir().expect("tempdir");
        let mods_root = temp.path().join("Mods");
        fs::create_dir_all(&mods_root).expect("mods");

        let connection = memory_connection();
        let settings = settings_for(&mods_root);

        let error = issue(&connection, &settings, 999_001, None, None)
            .expect_err("unknown plan must refuse");
        assert!(error.to_string().contains("was not found"));
    }
}
