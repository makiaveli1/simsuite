//! Read-only operation-set preview used by the registered review command.
//!
//! Evidence-first rule: this composes validation and dry-run output into the
//! exact candidate operations a future Apply could attempt, then hashes those
//! operations together with their move-eligibility bindings. The hash never
//! authorizes file mutation, and both progression flags stay false.
//!
//! Candidates require backend-generated provenance, a valid stored plan hash,
//! a matching optional caller expectation, an eligible dry-run status, and
//! `suggest_move` with deterministic or evidence-backed support. Other action
//! kinds and weaker evidence stay excluded. No database rows are written.

use std::collections::HashMap;

use rusqlite::Connection;
use serde_json::json;
use sha2::Digest;

use crate::{
    core::{
        apply_plan_dry_run, apply_plan_persistence, apply_plan_provenance,
        apply_plan_validation,
    },
    error::AppResult,
    models::{
        ApplyPlanDryRunActionPreview, ApplyPlanDryRunItem, ApplyPlanDryRunItemStatus,
        ApplyPlanOperationPreview, ApplyPlanOperationPreviewItem,
        ApplyPlanOperationPreviewStatus, ApplyPlanOperationPreviewSummary, LibrarySettings,
        PersistedApplyPlanItem, PreviewApplyPlanDryRunRequest, PreviewApplyPlanOperationsRequest,
        PreviewApplyPlanValidationRequest,
    },
};

pub const OPERATION_SET_HASH_VERSION: &str = "apply_plan_operation_set_v2_move_eligibility";
pub const OPERATION_SET_HASH_ALGORITHM: &str = apply_plan_provenance::PLAN_HASH_ALGORITHM;
const MOVE_ELIGIBILITY_VERSION: &str = "apply_plan_move_eligibility_v1";

pub fn preview_apply_plan_operations(
    connection: &Connection,
    settings: &LibrarySettings,
    request: PreviewApplyPlanOperationsRequest,
) -> AppResult<ApplyPlanOperationPreview> {
    let plan = apply_plan_persistence::get_apply_plan(connection, request.plan_id)?.ok_or_else(|| {
        crate::error::AppError::Message(format!(
            "Saved ApplyPlan {} was not found.",
            request.plan_id
        ))
    })?;
    let plan_items_by_id: HashMap<i64, &PersistedApplyPlanItem> = plan
        .items
        .iter()
        .map(|item| (item.id, item))
        .collect();
    let validation = apply_plan_validation::preview_apply_plan_validation(
        connection,
        settings,
        PreviewApplyPlanValidationRequest {
            plan_id: request.plan_id,
        },
    )?;
    let dry_run = apply_plan_dry_run::preview_apply_plan_dry_run(
        connection,
        settings,
        PreviewApplyPlanDryRunRequest {
            plan_id: request.plan_id,
        },
    )?;

    let mut caveats = validation.caveats;
    for caveat in dry_run.caveats {
        push_unique(&mut caveats, &caveat);
    }
    push_unique(
        &mut caveats,
        "No files changed. This operation-set preview is read-only.",
    );
    push_unique(
        &mut caveats,
        "Operation-set preview is not Apply; confirmation, backup, restore map, result log, and executor proof are still required.",
    );

    let backend_generated = validation.source_plan_kind
        == apply_plan_provenance::BACKEND_GENERATED_SORTING_PREVIEW_SOURCE_KIND;
    if !backend_generated {
        push_unique(
            &mut caveats,
            "Client-supplied or legacy ApplyPlan previews are review/audit-only and cannot produce operation-set candidates.",
        );
    }

    let plan_hash_check =
        apply_plan_persistence::verify_apply_plan_hash(connection, request.plan_id)?;
    if !plan_hash_check.is_valid {
        push_unique(
            &mut caveats,
            &format!("{} ({})", plan_hash_check.message, plan_hash_check.status),
        );
    }

    let expected_plan_hash_matches = expected_plan_hash_matches(
        request.expected_plan_hash.as_deref(),
        validation.plan_hash.as_deref(),
        &mut caveats,
    );

    let mut eligibility_bindings = Vec::new();
    let mut ineligible_candidate_count = 0_i64;
    let operations = if backend_generated && plan_hash_check.is_valid && expected_plan_hash_matches
    {
        dry_run
            .items
            .iter()
            .filter_map(|item| {
                if !matches!(
                    item.dry_run_status,
                    ApplyPlanDryRunItemStatus::CandidateAfterFutureSafetyGates
                        | ApplyPlanDryRunItemStatus::WouldRequireBackup
                ) {
                    return None;
                }
                let Some(plan_item) = plan_items_by_id.get(&item.item_id).copied() else {
                    ineligible_candidate_count += 1;
                    return None;
                };
                if !is_move_operation_eligible(&plan_item.action_kind, &plan_item.evidence_level) {
                    ineligible_candidate_count += 1;
                    return None;
                }
                eligibility_bindings.push(json!({
                    "itemId": plan_item.id,
                    "actionKind": plan_item.action_kind,
                    "evidenceLevel": plan_item.evidence_level,
                }));
                Some(operation_from_dry_run_item(item))
            })
            .collect()
    } else {
        Vec::new()
    };
    if ineligible_candidate_count > 0 {
        push_unique(
            &mut caveats,
            &format!(
                "{ineligible_candidate_count} otherwise eligible dry-run item(s) were excluded because move-only eligibility requires SuggestMove and deterministic or evidence-backed support."
            ),
        );
    }

    let summary = ApplyPlanOperationPreviewSummary {
        total_items: dry_run.summary.total_items,
        candidate_operations: operations.len() as i64,
        blocked_items: dry_run.summary.blocked_items,
        skipped_items: dry_run.summary.skipped_items,
        review_only_items: dry_run.summary.review_only_items,
        conflict_items: dry_run.summary.conflict_items,
        backup_required_items: dry_run.summary.backup_required_items,
    };
    let status = if operations.is_empty() {
        ApplyPlanOperationPreviewStatus::Blocked
    } else {
        ApplyPlanOperationPreviewStatus::PreviewOnly
    };

    let operation_set_hash = operation_set_hash(
        request.plan_id,
        validation.plan_hash.as_deref(),
        &operations,
        &eligibility_bindings,
    )?;

    Ok(ApplyPlanOperationPreview {
        plan_id: request.plan_id,
        status,
        can_proceed_to_apply: false,
        can_proceed_to_confirmation: false,
        checked_at: validation.checked_at,
        operation_set_hash,
        operation_set_hash_algorithm: OPERATION_SET_HASH_ALGORITHM.to_owned(),
        operation_set_hash_version: OPERATION_SET_HASH_VERSION.to_owned(),
        summary,
        caveats,
        operations,
    })
}

fn expected_plan_hash_matches(
    expected_plan_hash: Option<&str>,
    actual_plan_hash: Option<&str>,
    caveats: &mut Vec<String>,
) -> bool {
    let Some(expected) = expected_plan_hash
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return true;
    };

    if Some(expected) == actual_plan_hash {
        true
    } else {
        push_unique(
            caveats,
            "Expected ApplyPlan hash did not match the saved plan hash. Regenerate or reload the saved plan before previewing operations.",
        );
        false
    }
}

fn operation_set_hash(
    plan_id: i64,
    plan_hash: Option<&str>,
    operations: &[ApplyPlanOperationPreviewItem],
    eligibility_bindings: &[serde_json::Value],
) -> AppResult<String> {
    let payload = json!({
        "operationSetHashVersion": OPERATION_SET_HASH_VERSION,
        "operationSetHashAlgorithm": OPERATION_SET_HASH_ALGORITHM,
        "moveEligibilityVersion": MOVE_ELIGIBILITY_VERSION,
        "planId": plan_id,
        "planHash": plan_hash,
        "moveEligibilityBindings": eligibility_bindings,
        "operations": operations,
        "readOnlyBoundary": {
            "canProceedToApply": false,
            "canProceedToConfirmation": false,
            "canExecute": false,
            "note": "Operation-set hash binds preview rows only; it does not authorize file mutation."
        }
    });
    Ok(hex::encode(sha2::Sha256::digest(serde_json::to_vec(
        &payload,
    )?)))
}

fn operation_from_dry_run_item(item: &ApplyPlanDryRunItem) -> ApplyPlanOperationPreviewItem {
    ApplyPlanOperationPreviewItem {
        item_id: item.item_id,
        file_id: item.file_id,
        file_name: item.file_name.clone(),
        source_path: item.source_path.clone(),
        destination_path: item.destination_path.clone(),
        action_preview: operation_action_preview(item),
        reasons: item.reasons.clone(),
        required_before_apply: item.required_before_apply.clone(),
        can_apply: false,
    }
}

fn operation_action_preview(item: &ApplyPlanDryRunItem) -> ApplyPlanDryRunActionPreview {
    if item.dry_run_status == ApplyPlanDryRunItemStatus::WouldRequireBackup
        && item.source_path.is_some()
        && item.destination_path.is_some()
    {
        ApplyPlanDryRunActionPreview::WouldMoveLater
    } else {
        item.action_preview.clone()
    }
}

fn is_move_operation_eligible(action_kind: &str, evidence_level: &str) -> bool {
    action_kind == "suggest_move"
        && matches!(evidence_level, "deterministic" | "evidence_backed")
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
            generate_sorting_preview_snapshot, get_apply_plan,
            save_apply_plan_from_preview_snapshot, save_apply_plan_preview,
        },
        database,
        models::{
            GenerateSortingPreviewPlanRequest, GenerateSortingPreviewPlanScope,
            SaveApplyPlanFromPreviewSnapshotRequest, SaveApplyPlanPreviewRequest, StagingPlan,
            StagingPlanActionKind, StagingPlanBucket, StagingPlanConfidenceLabel,
            StagingPlanCurrentRoot, StagingPlanEvidenceLevel, StagingPlanItem, StagingPlanSource,
            StagingPlanStatus,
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

    fn candidate_item(
        file_id: Option<i64>,
        current_path: String,
        destination_path: Option<String>,
    ) -> StagingPlanItem {
        StagingPlanItem {
            id: format!("item-{}", file_id.unwrap_or(0)),
            file_id,
            file_name: if current_path.is_empty() {
                "missing.package".to_owned()
            } else {
                file_name(&current_path)
            },
            current_path: if current_path.is_empty() {
                None
            } else {
                Some(current_path)
            },
            suggested_destination_path: destination_path,
            action_kind: StagingPlanActionKind::SuggestMove,
            evidence_level: StagingPlanEvidenceLevel::Deterministic,
            reason: "Deterministic package category evidence.".to_owned(),
            caveats: vec![],
            source_signals: vec!["kind: CAS".to_owned()],
            blocked_reasons: vec![],
            bucket: StagingPlanBucket::Cas,
            confidence_label: StagingPlanConfidenceLabel::Deterministic,
            current_root: StagingPlanCurrentRoot::Mods,
            would_touch_files: false,
        }
    }

    fn source_plan(items: Vec<StagingPlanItem>) -> StagingPlan {
        StagingPlan {
            id: "operation-preview-source-plan".to_owned(),
            created_at: "2026-05-24T00:00:00Z".to_owned(),
            source: StagingPlanSource::Organize,
            status: StagingPlanStatus::PreviewOnly,
            title: "Operation preview source plan".to_owned(),
            summary: "Preview-only operation preview source.".to_owned(),
            item_count: items.len(),
            would_touch_files: false,
            caveats: vec!["No files changed. Source plan is preview-only.".to_owned()],
            items,
        }
    }

    fn save_client_supplied_plan(connection: &mut Connection, items: Vec<StagingPlanItem>) -> i64 {
        save_apply_plan_preview(
            connection,
            SaveApplyPlanPreviewRequest {
                source_plan: source_plan(items),
                source_plan_kind: Some("ignored_client_kind".to_owned()),
                source_scope: Some(serde_json::json!({"kind": "selected_files"})),
                folder_config: None,
                context_trail: Vec::new(),
                scan_session_id: None,
            },
        )
        .expect("save client-supplied plan")
        .plan_id
    }

    fn save_backend_generated_plan(connection: &mut Connection, settings: &LibrarySettings) -> i64 {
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

    #[test]
    fn move_operation_eligibility_requires_move_action_and_supported_evidence() {
        assert!(is_move_operation_eligible("suggest_move", "deterministic"));
        assert!(is_move_operation_eligible("suggest_move", "evidence_backed"));

        for (action_kind, evidence_level) in [
            ("suggest_move", "heuristic"),
            ("suggest_move", "review_only"),
            ("suggest_group", "deterministic"),
            ("suggest_review", "evidence_backed"),
            ("leave_in_place", "deterministic"),
            ("no_action", "deterministic"),
            ("unknown_action", "deterministic"),
        ] {
            assert!(
                !is_move_operation_eligible(action_kind, evidence_level),
                "unexpectedly eligible: {action_kind}/{evidence_level}"
            );
        }
    }

    #[test]
    fn operation_set_hash_binds_move_action_and_evidence_level() {
        let operations = Vec::new();
        let move_evidence = vec![serde_json::json!({
            "itemId": 70,
            "actionKind": "suggest_move",
            "evidenceLevel": "deterministic"
        })];
        let changed_evidence = vec![serde_json::json!({
            "itemId": 70,
            "actionKind": "suggest_move",
            "evidenceLevel": "heuristic"
        })];
        let changed_action = vec![serde_json::json!({
            "itemId": 70,
            "actionKind": "suggest_group",
            "evidenceLevel": "deterministic"
        })];

        let move_hash = operation_set_hash(9, Some("plan-hash"), &operations, &move_evidence)
            .expect("move hash");
        let changed_evidence_hash =
            operation_set_hash(9, Some("plan-hash"), &operations, &changed_evidence)
                .expect("changed evidence hash");
        let changed_action_hash =
            operation_set_hash(9, Some("plan-hash"), &operations, &changed_action)
                .expect("changed action hash");

        assert_ne!(move_hash, changed_evidence_hash);
        assert_ne!(move_hash, changed_action_hash);
    }

    #[test]
    fn backend_generated_valid_preview_returns_read_only_operation_candidates() {
        let temp = tempdir().expect("tempdir");
        let mods_root = temp.path().join("Mods");
        let source_path = mods_root.join("backend-generated.package");
        let destination_parent = mods_root.join("CAS");
        fs::create_dir_all(&destination_parent).expect("destination parent");
        fs::write(&source_path, b"package").expect("source file");

        let mut connection = memory_connection();
        insert_file(&connection, 70, &path_string(&source_path), "mods");
        let settings = LibrarySettings {
            mods_path: Some(path_string(&mods_root)),
            ..Default::default()
        };
        let plan_id = save_backend_generated_plan(&mut connection, &settings);
        let plan = get_apply_plan(&connection, plan_id)
            .expect("load plan")
            .expect("saved plan");

        let preview = preview_apply_plan_operations(
            &connection,
            &settings,
            PreviewApplyPlanOperationsRequest {
                plan_id,
                expected_plan_hash: plan.plan_hash.clone(),
            },
        )
        .expect("operation preview");

        assert_eq!(preview.status, ApplyPlanOperationPreviewStatus::PreviewOnly);
        assert!(!preview.can_proceed_to_confirmation);
        assert!(!preview.can_proceed_to_apply);
        assert_eq!(preview.summary.total_items, 1);
        assert_eq!(preview.summary.candidate_operations, 1);
        assert_eq!(preview.operations.len(), 1);
        assert_eq!(preview.operations[0].file_id, Some(70));
        assert!(!preview.operations[0].can_apply);
        assert!(!preview.operation_set_hash.trim().is_empty());
        assert_eq!(preview.operation_set_hash_algorithm, "sha256");
        assert_eq!(
            preview.operation_set_hash_version,
            "apply_plan_operation_set_v2_move_eligibility"
        );
        assert!(preview
            .caveats
            .iter()
            .any(|caveat| caveat.contains("operation-set preview is read-only")));

        let result_rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM apply_plan_results", [], |row| {
                row.get(0)
            })
            .expect("count results");
        let restore_rows: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM apply_plan_restore_entries",
                [],
                |row| row.get(0),
            )
            .expect("count restore entries");
        assert_eq!(result_rows, 0);
        assert_eq!(restore_rows, 0);
    }

    #[test]
    fn operation_preview_blocks_expected_plan_hash_mismatch() {
        let temp = tempdir().expect("tempdir");
        let mods_root = temp.path().join("Mods");
        let source_path = mods_root.join("hash-mismatch.package");
        fs::create_dir_all(mods_root.join("CAS")).expect("destination parent");
        fs::write(&source_path, b"package").expect("source file");

        let mut connection = memory_connection();
        insert_file(&connection, 70, &path_string(&source_path), "mods");
        let settings = LibrarySettings {
            mods_path: Some(path_string(&mods_root)),
            ..Default::default()
        };
        let plan_id = save_backend_generated_plan(&mut connection, &settings);

        let preview = preview_apply_plan_operations(
            &connection,
            &settings,
            PreviewApplyPlanOperationsRequest {
                plan_id,
                expected_plan_hash: Some("0".repeat(64)),
            },
        )
        .expect("operation preview");

        assert_eq!(preview.status, ApplyPlanOperationPreviewStatus::Blocked);
        assert_eq!(preview.summary.candidate_operations, 0);
        assert!(preview.operations.is_empty());
        assert!(preview
            .caveats
            .iter()
            .any(|caveat| caveat.contains("Expected ApplyPlan hash did not match")));
    }

    #[test]
    fn operation_preview_blocks_tampered_plan_provenance() {
        let temp = tempdir().expect("tempdir");
        let mods_root = temp.path().join("Mods");
        let source_path = mods_root.join("tampered.package");
        fs::create_dir_all(mods_root.join("CAS")).expect("destination parent");
        fs::write(&source_path, b"package").expect("source file");

        let mut connection = memory_connection();
        insert_file(&connection, 70, &path_string(&source_path), "mods");
        let settings = LibrarySettings {
            mods_path: Some(path_string(&mods_root)),
            ..Default::default()
        };
        let plan_id = save_backend_generated_plan(&mut connection, &settings);
        let original_hash = get_apply_plan(&connection, plan_id)
            .expect("load plan")
            .expect("saved plan")
            .plan_hash;
        connection
            .execute(
                "UPDATE apply_plans SET context_trail_json = '[{\"sourceSystem\":\"test\",\"signalKind\":\"tamper\",\"label\":\"Tampered\",\"value\":null,\"strength\":\"evidence\"}]' WHERE id = ?1",
                [plan_id],
            )
            .expect("tamper context");

        let preview = preview_apply_plan_operations(
            &connection,
            &settings,
            PreviewApplyPlanOperationsRequest {
                plan_id,
                expected_plan_hash: original_hash,
            },
        )
        .expect("operation preview");

        assert_eq!(preview.status, ApplyPlanOperationPreviewStatus::Blocked);
        assert_eq!(preview.summary.candidate_operations, 0);
        assert!(preview.operations.is_empty());
        assert!(preview
            .caveats
            .iter()
            .any(|caveat| caveat.contains("hash/provenance no longer matches")));
    }

    #[test]
    fn operation_preview_rejects_client_supplied_preview_without_writing_rows() {
        let temp = tempdir().expect("tempdir");
        let mods_root = temp.path().join("Mods");
        let source_path = mods_root.join("client-supplied.package");
        let destination_path = mods_root.join("CAS").join("client-supplied.package");
        fs::create_dir_all(source_path.parent().unwrap()).expect("source parent");
        fs::create_dir_all(destination_path.parent().unwrap()).expect("destination parent");
        fs::write(&source_path, b"package").expect("source file");

        let mut connection = memory_connection();
        insert_file(&connection, 60, &path_string(&source_path), "mods");
        let plan_id = save_client_supplied_plan(
            &mut connection,
            vec![candidate_item(
                Some(60),
                path_string(&source_path),
                Some(path_string(&destination_path)),
            )],
        );

        let preview = preview_apply_plan_operations(
            &connection,
            &LibrarySettings {
                mods_path: Some(path_string(&mods_root)),
                ..Default::default()
            },
            PreviewApplyPlanOperationsRequest {
                plan_id,
                expected_plan_hash: None,
            },
        )
        .expect("operation preview");

        assert_eq!(preview.status, ApplyPlanOperationPreviewStatus::Blocked);
        assert_eq!(preview.summary.candidate_operations, 0);
        assert!(preview.operations.is_empty());
        assert!(preview
            .caveats
            .iter()
            .any(|caveat| caveat.contains("review/audit-only")));

        let result_rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM apply_plan_results", [], |row| {
                row.get(0)
            })
            .expect("count results");
        let restore_rows: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM apply_plan_restore_entries",
                [],
                |row| row.get(0),
            )
            .expect("count restore entries");
        assert_eq!(result_rows, 0);
        assert_eq!(restore_rows, 0);
    }
}
