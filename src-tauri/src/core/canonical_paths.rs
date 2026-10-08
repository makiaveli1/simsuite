//! Central canonical destination validation service (Canonical Destination Validation V1).
//!
//! Evidence-first safety seam: every future file-changing Apply must prove, before
//! anything else, that each destination is valid for the selected game/root.
//! All checks are fail-closed and pure except for two bounded disk reads:
//! [`destination_exists`] and ancestor symlink resolution. No file is created,
//! moved, or deleted here.
//!
//! Rejects at minimum:
//! - empty / whitespace-only paths
//! - `..` parent traversal (both separators, including encoded `%2e` evasions)
//! - absolute-path escape outside the configured root
//! - cross-root movement (destination root != source root)
//! - missing or invalid (unconfigured) roots
//! - duplicate canonical destinations within one plan
//! - Windows/macOS case collisions (`Hair.PACKAGE` vs `hair.package`)
//! - existing-destination conflicts on disk
//! - symlink escape through existing ancestor components
//! - any path that cannot be proven under the configured root
//!
//! Validation evidence is bound to the plan identity by the caller: see
//! [`CanonicalDestinationEvidence`] which carries the plan hash the checks were
//! evaluated for. A changed plan hash invalidates the evidence.

use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
};

/// Stable machine-readable reason codes for every rejection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CanonicalRejectReason {
    EmptyPath,
    EmptyRoot,
    ParentTraversal,
    EncodedTraversal,
    UnsupportedShape,
    AbsolutePathNotUnderRoot,
    NotUnderRoot,
    MissingRoot,
    MissingSource,
    InvalidRoot,
    RootIsSymlink,
    CrossRoot,
    DuplicateDestination,
    CaseCollision,
    ExistingDestination,
    SymlinkEscape,
    UnresolvableAncestor,
}

impl CanonicalRejectReason {
    pub fn code(self) -> &'static str {
        match self {
            Self::EmptyPath => "empty_destination",
            Self::EmptyRoot => "empty_root",
            Self::ParentTraversal => "parent_traversal",
            Self::EncodedTraversal => "encoded_traversal",
            Self::UnsupportedShape => "unsupported_path_shape",
            Self::AbsolutePathNotUnderRoot => "absolute_escape",
            Self::NotUnderRoot => "not_under_root",
            Self::MissingRoot => "missing_root",
            Self::MissingSource => "missing_source",
            Self::InvalidRoot => "invalid_root",
            Self::RootIsSymlink => "root_is_symlink",
            Self::CrossRoot => "cross_root",
            Self::DuplicateDestination => "duplicate_destination",
            Self::CaseCollision => "case_collision",
            Self::ExistingDestination => "existing_destination",
            Self::SymlinkEscape => "symlink_escape",
            Self::UnresolvableAncestor => "unresolvable_ancestor",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::EmptyPath => "Destination path is empty.",
            Self::EmptyRoot => "Configured root path is empty.",
            Self::ParentTraversal => "Destination contains a `..` parent component.",
            Self::EncodedTraversal => "Destination contains an encoded traversal sequence.",
            Self::UnsupportedShape => {
                "Path has an unsupported shape (null byte, UNC/device namespace, or relative path)."
            }
            Self::AbsolutePathNotUnderRoot => {
                "Absolute destination escapes the configured root."
            }
            Self::NotUnderRoot => {
                "Destination cannot be proven under the configured root."
            }
            Self::MissingRoot => "Destination root is not configured.",
            Self::MissingSource => "Source file was not found on disk.",
            Self::InvalidRoot => "Destination root value is not usable.",
            Self::RootIsSymlink => {
                "Configured root is itself a link; only direct roots are supported."
            }
            Self::CrossRoot => "Cross-root movement is not supported.",
            Self::DuplicateDestination => {
                "Another item in this plan targets the same canonical destination."
            }
            Self::CaseCollision => {
                "Another item targets the same destination under case-insensitive rules."
            }
            Self::ExistingDestination => "A file or folder already exists at the destination.",
            Self::SymlinkEscape => {
                "An existing ancestor component resolves outside the configured root."
            }
            Self::UnresolvableAncestor => {
                "Existing ancestors could not be resolved safely; failing closed."
            }
        }
    }
}

/// Evidence produced for one destination. Bind it to the plan hash at the call
/// site: if `plan_hash` differs from the hash the plan now carries, the
/// evidence must be discarded and re-evaluated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanonicalDestinationEvidence {
    pub canonical_destination: String,
    pub canonical_root: String,
    pub plan_hash: Option<String>,
    pub checks_passed: Vec<&'static str>,
}

impl CanonicalDestinationEvidence {
    /// Returns false when the evidence no longer belongs to `current_hash`.
    pub fn bound_to(&self, current_hash: Option<&str>) -> bool {
        match (&self.plan_hash, current_hash) {
            (Some(bound), Some(current)) => bound == current,
            (None, None) => true,
            _ => false,
        }
    }
}

/// Normalize separators and case for comparison only. This mirrors the
/// historical `normalized_path_key` behaviour so existing stored rows compare
/// identically; it is NOT a security canonicalization by itself.
pub fn canonical_key_for_compare(path: &str) -> String {
    path.trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

/// Detect `%`-encoded evasions that hide path structure. `%2e` decodes to `.`
/// (dot games can form `..`), while `%2f` (`/`), `%5c` (`\`), and `%c0%af`
/// (overlong UTF-8 `/`) hide separators entirely: `..%2f..` decodes to
/// `../../`. A literal filename containing these sequences is vanishingly
/// rare; fail closed and require review.
fn contains_encoded_traversal(path: &str) -> bool {
    let lowered = path.to_ascii_lowercase();
    if lowered.contains("%2f") || lowered.contains("%5c") || lowered.contains("%c0%af") {
        return true;
    }
    // Look for %2e sequences: a single %2e decodes to '.', two adjacent ones
    // plus a literal dot (or a third %2e) can form '..'.
    let mut idx = 0;
    let bytes = lowered.as_bytes();
    while idx < bytes.len() {
        if bytes[idx] == b'%' && idx + 2 < bytes.len() + 1 && lowered[idx..].starts_with("%2e") {
            // Count a run of %2e tokens and literal dots.
            let mut run = idx;
            let mut dots = 0;
            while run < lowered.len() {
                if lowered[run..].starts_with("%2e") {
                    dots += 1;
                    run += 3;
                } else if lowered.as_bytes().get(run) == Some(&b'.') {
                    dots += 1;
                    run += 1;
                } else {
                    break;
                }
            }
            if dots >= 2 {
                return true;
            }
            idx = run;
        } else {
            idx += 1;
        }
    }
    false
}

fn has_parent_component(path: &str) -> bool {
    path.replace('\\', "/")
        .split('/')
        .any(|component| component == "..")
}

/// Join a possibly-relative destination onto its root and normalize `.`
/// components lexically (without touching disk). Returns None when the
/// destination is empty or the root is empty.
fn join_and_lexically_normalize(destination: &str, root: &str) -> Option<PathBuf> {
    let dest_trimmed = destination.trim();
    let root_trimmed = root.trim();
    if dest_trimmed.is_empty() || root_trimmed.is_empty() {
        return None;
    }
    let dest_path = Path::new(dest_trimmed);
    let joined = if dest_path.is_absolute() {
        dest_path.to_path_buf()
    } else {
        Path::new(root_trimmed).join(dest_path)
    };
    // Lexically collapse `.` and `..` for the prefix check. Any surviving
    // `..` that escapes the root is rejected by the caller.
    let mut normalized = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    // Escapes above the anchor: keep the marker so the
                    // under-root check fails closed.
                    normalized.push("..");
                }
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    Some(normalized)
}

/// Resolve existing ancestor components through the filesystem to detect
/// symlink/junction escape. Non-existent tail components are fine: only
/// ancestors that actually exist on disk are resolved. Fails closed with
/// [`CanonicalRejectReason::UnresolvableAncestor`] when an existing ancestor
/// cannot be canonicalized.
fn check_no_symlink_escape(
    normalized_joined: &Path,
    canonical_root: &Path,
) -> Result<(), CanonicalRejectReason> {
    // Walk up from the full path to the root, canonicalizing the longest
    // existing prefix.
    let mut ancestor: Option<&Path> = Some(normalized_joined);
    while let Some(candidate) = ancestor {
        match candidate.canonicalize() {
            Ok(canonical) => {
                let root_key = canonical_key_for_compare(&canonical_root.to_string_lossy());
                let cand_key = canonical_key_for_compare(&canonical.to_string_lossy());
                if cand_key == root_key || cand_key.starts_with(&format!("{root_key}/")) {
                    return Ok(());
                }
                return Err(CanonicalRejectReason::SymlinkEscape);
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                ancestor = candidate.parent();
                continue;
            }
            Err(_) => return Err(CanonicalRejectReason::UnresolvableAncestor),
        }
    }
    Err(CanonicalRejectReason::UnresolvableAncestor)
}

/// True when any entry exists at `path` WITHOUT following links: catches
/// dangling symlinks that `try_exists` reports as missing. Used for
/// destination freeness so a future move can never silently replace a link.
fn entry_exists_no_follow(path: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err.to_string()),
    }
}

/// Reject path shapes the engine cannot reason about: NUL bytes,
/// UNC/device namespaces (`\\?\`, `\\.`, `//`), and drive-relative paths.
/// Generated previews always produce absolute paths, so these fire only on
/// tampered or forged inputs. Plain relative paths are allowed only when the
/// caller opts in (`allow_relative`): destinations anchor onto their root,
/// while sources must always be absolute because they are never joined.
fn reject_unsupported_shape(path: &str, allow_relative: bool) -> Option<CanonicalRejectReason> {
    let trimmed = path.trim();
    if trimmed.contains('\0') {
        return Some(CanonicalRejectReason::UnsupportedShape);
    }
    let normalized = trimmed.replace('\\', "/");
    let lower = normalized.to_ascii_lowercase();
    if lower.starts_with("//?/") || lower.starts_with("//./") || lower.starts_with("//") {
        return Some(CanonicalRejectReason::UnsupportedShape);
    }
    let bytes = normalized.as_bytes();
    let has_drive = bytes.len() >= 3
        && bytes[1] == b':'
        && bytes[2] == b'/'
        && bytes[0].is_ascii_alphabetic();
    if !has_drive {
        if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
            // Drive-relative (`C:foo`): resolves against per-drive state the
            // engine cannot observe.
            return Some(CanonicalRejectReason::UnsupportedShape);
        }
        if !allow_relative && !normalized.starts_with('/') {
            return Some(CanonicalRejectReason::UnsupportedShape);
        }
    }
    None
}

/// True only for genuine links per `std`: symlinks and junctions. Deliberate
/// OneDrive policy: cloud placeholder reparse points are NOT reported by
/// `file_type().is_symlink()`, so dehydrated libraries keep validating while
/// real escape-capable links fail closed. A raw reparse-attribute check would
/// mass-refuse OneDrive trees and is intentionally not used.
fn is_link(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
}

/// True when any DIRECTORY component of `path` under `root` is a link. The
/// final file component is excluded on purpose: a linked mod file cannot
/// escape anywhere (its bytes are its bytes, and hashes still verify), while
/// linked directories can redirect whole subtrees.
fn dir_components_have_links(path: &Path, root: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let mut components = relative.components().peekable();
    let mut current = root.to_path_buf();
    while let Some(component) = components.next() {
        // Skip the file itself; only directory redirections matter.
        if components.peek().is_none() {
            break;
        }
        current.push(component.as_os_str());
        if is_link(&current) {
            return true;
        }
    }
    false
}

/// Evidence that a saved source still exists under its configured root.
/// Sources need no plan-hash binding: they describe current truth, not a
/// future authorization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanonicalSourceEvidence {
    pub canonical_source: String,
    pub canonical_root: String,
    pub checks_passed: Vec<&'static str>,
}

/// Prove a saved source file is still eligible: configured root present,
/// safe shape, direct (non-link) root, present on disk, no linked directory
/// components, and contained under the root.
pub fn validate_source_path(
    source_path: &str,
    source_root: Option<&str>,
) -> Result<CanonicalSourceEvidence, CanonicalRejectReason> {
    if source_path.trim().is_empty() {
        return Err(CanonicalRejectReason::EmptyPath);
    }
    if let Some(reason) = reject_unsupported_shape(source_path, false) {
        return Err(reason);
    }
    let root = match source_root {
        None => return Err(CanonicalRejectReason::MissingRoot),
        Some(value) if value.trim().is_empty() => return Err(CanonicalRejectReason::InvalidRoot),
        Some(value) => value.trim(),
    };
    if let Some(reason) = reject_unsupported_shape(root, false) {
        return Err(CanonicalRejectReason::InvalidRoot);
    }
    if has_parent_component(root) {
        return Err(CanonicalRejectReason::InvalidRoot);
    }
    if is_link(Path::new(root)) {
        return Err(CanonicalRejectReason::RootIsSymlink);
    }
    match entry_exists_no_follow(Path::new(source_path.trim())) {
        Ok(true) => {}
        Ok(false) => return Err(CanonicalRejectReason::MissingSource),
        Err(_) => return Err(CanonicalRejectReason::UnresolvableAncestor),
    }

    let canonical_root_fs = Path::new(root).canonicalize().map_err(|_| {
        CanonicalRejectReason::InvalidRoot
    })?;
    let canonical_source_fs = Path::new(source_path.trim()).canonicalize().map_err(|_| {
        CanonicalRejectReason::UnresolvableAncestor
    })?;
    let root_key = canonical_key_for_compare(&canonical_root_fs.to_string_lossy());
    let source_key = canonical_key_for_compare(&canonical_source_fs.to_string_lossy());
    if source_key != root_key && !source_key.starts_with(&format!("{root_key}/")) {
        return Err(CanonicalRejectReason::NotUnderRoot);
    }
    // Link walk on the LEXICAL path: canonicalization above already resolved
    // links away, so walking the resolved form could never see them. Any
    // linked directory on the path the user actually configured fails closed,
    // even when the resolved bytes stay inside the root.
    if dir_components_have_links(Path::new(source_path.trim()), Path::new(root)) {
        return Err(CanonicalRejectReason::SymlinkEscape);
    }

    Ok(CanonicalSourceEvidence {
        canonical_source: canonical_source_fs.to_string_lossy().to_string(),
        canonical_root: canonical_root_fs.to_string_lossy().to_string(),
        checks_passed: vec![
            "non_empty",
            "supported_shape",
            "root_configured",
            "root_direct",
            "source_present",
            "under_root",
            "no_linked_directories",
        ],
    })
}

/// Validate one destination against one configured root and the source root
/// name. `source_root_name` and `destination_root_name` are the logical root
/// labels (e.g. `mods`, `tray`); cross-root movement is rejected.
///
/// `plan_hash` binds the produced evidence to the plan identity. Disk is only
/// read for ancestor symlink resolution and the existing-destination check.
pub fn validate_destination(
    destination: &str,
    configured_root: Option<&str>,
    source_root_name: &str,
    destination_root_name: &str,
    plan_hash: Option<&str>,
) -> Result<CanonicalDestinationEvidence, CanonicalRejectReason> {
    if destination.trim().is_empty() {
        return Err(CanonicalRejectReason::EmptyPath);
    }
    if let Some(reason) = reject_unsupported_shape(destination, true) {
        return Err(reason);
    }
    if has_parent_component(destination) {
        return Err(CanonicalRejectReason::ParentTraversal);
    }
    if contains_encoded_traversal(destination) {
        return Err(CanonicalRejectReason::EncodedTraversal);
    }
    let root = match configured_root {
        None => return Err(CanonicalRejectReason::MissingRoot),
        Some(value) if value.trim().is_empty() => return Err(CanonicalRejectReason::InvalidRoot),
        Some(value) => value.trim(),
    };
    if root.trim().is_empty() {
        return Err(CanonicalRejectReason::EmptyRoot);
    }
    if has_parent_component(root) {
        return Err(CanonicalRejectReason::InvalidRoot);
    }
    if reject_unsupported_shape(root, false).is_some() {
        return Err(CanonicalRejectReason::InvalidRoot);
    }
    if is_link(Path::new(root)) {
        return Err(CanonicalRejectReason::RootIsSymlink);
    }
    if !source_root_name.eq_ignore_ascii_case(destination_root_name) {
        return Err(CanonicalRejectReason::CrossRoot);
    }

    let joined = join_and_lexically_normalize(destination, root)
        .ok_or(CanonicalRejectReason::EmptyPath)?;

    // Compare lexically first: cheap fail-closed gate before disk reads.
    let root_key = canonical_key_for_compare(root);
    let joined_key = canonical_key_for_compare(&joined.to_string_lossy());
    if joined_key != root_key && !joined_key.starts_with(&format!("{root_key}/")) {
        // Absolute destinations that do not sit under the root escape.
        if Path::new(destination.trim()).is_absolute() {
            return Err(CanonicalRejectReason::AbsolutePathNotUnderRoot);
        }
        return Err(CanonicalRejectReason::NotUnderRoot);
    }

    // Resolve existing ancestors to catch symlink/junction escape. The root
    // itself must exist for this check; a missing root directory is reported
    // as invalid rather than silently accepted.
    let canonical_root_fs = Path::new(root).canonicalize().map_err(|_| {
        // Root missing on disk: the destination cannot be proven safe.
        CanonicalRejectReason::InvalidRoot
    })?;
    check_no_symlink_escape(&joined, &canonical_root_fs)?;

    // Destination freeness without following links: a dangling link at the
    // destination counts as occupied, so a future move can never silently
    // replace one. No overwrite in V1.
    match entry_exists_no_follow(&joined) {
        Ok(true) => Err(CanonicalRejectReason::ExistingDestination),
        Ok(false) => Ok(CanonicalDestinationEvidence {
            canonical_destination: joined.to_string_lossy().to_string(),
            canonical_root: canonical_root_fs.to_string_lossy().to_string(),
            plan_hash: plan_hash.map(str::to_owned),
            checks_passed: vec![
                "non_empty",
                "supported_shape",
                "no_parent_traversal",
                "no_encoded_traversal",
                "root_configured",
                "root_direct",
                "same_root",
                "under_root",
                "no_symlink_escape",
                "destination_free",
            ],
        }),
        Err(_) => Err(CanonicalRejectReason::UnresolvableAncestor),
    }
}

/// Scan one plan's destinations for duplicates and case collisions without
/// touching disk. Returns item index -> rejection for conflicting items.
/// Exact canonical-key matches are duplicates; display-form differences with
/// the same canonical key are reported as case collisions (mirrors the
/// existing validation preview distinction between SameName and CaseConflict).
pub fn find_plan_destination_conflicts(
    destinations: &[String],
) -> HashMap<usize, CanonicalRejectReason> {
    let mut by_canonical: HashMap<String, Vec<usize>> = HashMap::new();
    let mut display_by_index: HashMap<usize, String> = HashMap::new();
    for (index, destination) in destinations.iter().enumerate() {
        let trimmed = destination.trim();
        if trimmed.is_empty() {
            continue;
        }
        let display = trimmed.replace('\\', "/").trim_end_matches('/').to_owned();
        display_by_index.insert(index, display);
        by_canonical
            .entry(canonical_key_for_compare(trimmed))
            .or_default()
            .push(index);
    }
    let mut conflicts = HashMap::new();
    for indices in by_canonical.values() {
        if indices.len() < 2 {
            continue;
        }
        let first_display = &display_by_index[&indices[0]];
        // Classify per item against the first display form: byte-identical
        // destinations are exact duplicates; same canonical key with different
        // text collides only under case-insensitive filesystem rules.
        // Either way Apply V1 must not proceed.
        for idx in indices {
            let reason = if &display_by_index[idx] == first_display {
                CanonicalRejectReason::DuplicateDestination
            } else {
                CanonicalRejectReason::CaseCollision
            };
            conflicts.insert(*idx, reason);
        }
    }
    conflicts
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn validate_in(
        temp_root: &Path,
        destination: &str,
        source_root: &str,
        dest_root: &str,
    ) -> Result<CanonicalDestinationEvidence, CanonicalRejectReason> {
        validate_destination(
            destination,
            Some(&temp_root.to_string_lossy()),
            source_root,
            dest_root,
            Some("test-plan-hash"),
        )
    }

    #[test]
    fn rejects_empty_and_traversal() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path();
        assert_eq!(
            validate_in(root, "   ", "mods", "mods").unwrap_err(),
            CanonicalRejectReason::EmptyPath
        );
        assert_eq!(
            validate_in(root, "../escape.package", "mods", "mods").unwrap_err(),
            CanonicalRejectReason::ParentTraversal
        );
        assert_eq!(
            validate_in(root, "sub/..%2f..%2fescape.package", "mods", "mods").unwrap_err(),
            CanonicalRejectReason::EncodedTraversal
        );
    }

    #[test]
    fn rejects_missing_root_and_cross_root() {
        assert_eq!(
            validate_destination("CAS/hair.package", None, "mods", "mods", None).unwrap_err(),
            CanonicalRejectReason::MissingRoot
        );
        assert_eq!(
            validate_destination("CAS/hair.package", Some("  "), "mods", "mods", None).unwrap_err(),
            CanonicalRejectReason::InvalidRoot
        );
        let temp = tempdir().expect("tempdir");
        assert_eq!(
            validate_in(temp.path(), "CAS/hair.package", "mods", "tray").unwrap_err(),
            CanonicalRejectReason::CrossRoot
        );
    }

    #[test]
    fn accepts_nested_destination_and_binds_plan_hash() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path();
        let evidence = validate_in(root, "CAS/hair.package", "mods", "mods").expect("valid");
        assert!(evidence.bound_to(Some("test-plan-hash")));
        assert!(!evidence.bound_to(Some("other-hash")));
        assert!(evidence.checks_passed.contains(&"no_symlink_escape"));
    }

    #[test]
    fn rejects_existing_destination() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path();
        fs::create_dir_all(root.join("CAS")).expect("mkdir");
        fs::write(root.join("CAS/hair.package"), b"package").expect("write");
        assert_eq!(
            validate_in(root, "CAS/hair.package", "mods", "mods").unwrap_err(),
            CanonicalRejectReason::ExistingDestination
        );
    }

    #[test]
    fn rejects_absolute_escape() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path();
        let outside = temp.path().join("..").join("outside.package");
        let outside_str = outside.to_string_lossy().to_string();
        let result = validate_in(root, &outside_str, "mods", "mods");
        assert!(matches!(
            result.unwrap_err(),
            CanonicalRejectReason::AbsolutePathNotUnderRoot
                | CanonicalRejectReason::NotUnderRoot
                | CanonicalRejectReason::ParentTraversal
        ));
    }

    #[test]
    fn finds_duplicates_and_case_collisions() {
        let destinations = vec![
            "CAS/hair.package".to_owned(),
            "CAS/hair.package".to_owned(),
            "cas/HAIR.package".to_owned(),
            "CAS/other.package".to_owned(),
        ];
        let conflicts = find_plan_destination_conflicts(&destinations);
        assert_eq!(conflicts.len(), 3);
        assert_eq!(
            conflicts[&0],
            CanonicalRejectReason::DuplicateDestination
        );
        assert!(matches!(
            conflicts[&2],
            CanonicalRejectReason::CaseCollision | CanonicalRejectReason::DuplicateDestination
        ));
        assert!(!conflicts.contains_key(&3));
    }

    #[test]
    fn symlink_ancestor_escape_fails_closed() {
        // Best-effort: symlink creation may require privileges on Windows.
        let temp = tempdir().expect("tempdir");
        let root = temp.path().join("Mods");
        let outside = temp.path().join("outside");
        fs::create_dir_all(&root).expect("root");
        fs::create_dir_all(&outside).expect("outside");
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let link = root.join("link");
            if symlink(&outside, &link).is_ok() {
                let result = validate_destination(
                    "link/evil.package",
                    Some(&root.to_string_lossy()),
                    "mods",
                    "mods",
                    None,
                );
                assert_eq!(result.unwrap_err(), CanonicalRejectReason::SymlinkEscape);
                return;
            }
        }
        // If symlinks are unavailable, at least prove a normal nested path passes.
        let ok = validate_destination(
            "CAS/ok.package",
            Some(&root.to_string_lossy()),
            "mods",
            "mods",
            None,
        );
        assert!(ok.is_ok());
    }

    #[test]
    fn rejects_hostile_path_shapes() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path().join("Mods");
        fs::create_dir_all(&root).expect("root");
        let root_str = root.to_string_lossy().to_string();

        // NUL byte.
        assert_eq!(
            validate_destination(
                "CAS/hair\0.package",
                Some(&root_str),
                "mods",
                "mods",
                None
            )
            .unwrap_err(),
            CanonicalRejectReason::UnsupportedShape
        );
        // UNC and device namespaces.
        for hostile in [
            "//server/share/hair.package",
            "\\\\?\\C:\\Mods\\hair.package",
            "\\\\.\\C:\\Mods\\hair.package",
        ] {
            assert_eq!(
                validate_destination(hostile, Some(&root_str), "mods", "mods", None).unwrap_err(),
                CanonicalRejectReason::UnsupportedShape,
                "hostile shape must fail closed: {hostile}"
            );
        }
        // Relative and drive-relative destinations never validate.
        assert_eq!(
            validate_destination("C:rela/tive.package", Some(&root_str), "mods", "mods", None)
                .unwrap_err(),
            CanonicalRejectReason::UnsupportedShape
        );
        // Sources get the same shape discipline.
        assert_eq!(
            validate_source_path("CAS/hair\0.package", Some(&root_str)).unwrap_err(),
            CanonicalRejectReason::UnsupportedShape
        );
    }

    #[test]
    fn dangling_link_at_destination_counts_as_occupied() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path().join("Mods");
        fs::create_dir_all(&root).expect("root");
        let link = root.join("dangling.package");
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            if symlink("nowhere-target.package", &link).is_err() {
                return;
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::symlink_file;
            if symlink_file("nowhere-target.package", &link).is_err() {
                return;
            }
        }
        // try_exists follows the dead link and reports missing; the engine
        // must still treat the slot as occupied so no future move replaces it.
        assert!(!link.try_exists().unwrap_or(true));
        assert_eq!(
            validate_destination(
                "dangling.package",
                Some(&root.to_string_lossy()),
                "mods",
                "mods",
                None
            )
            .unwrap_err(),
            CanonicalRejectReason::ExistingDestination
        );
    }

    #[test]
    fn linked_root_and_linked_directories_fail_closed() {
        let temp = tempdir().expect("tempdir");
        let real_root = temp.path().join("RealMods");
        let link_root = temp.path().join("LinkedMods");
        fs::create_dir_all(&real_root).expect("real root");
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            if symlink(&real_root, &link_root).is_err() {
                return;
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::symlink_dir;
            if symlink_dir(&real_root, &link_root).is_err() {
                return;
            }
        }
        let link_str = link_root.to_string_lossy().to_string();
        // A linked root is refused for both sources and destinations.
        assert_eq!(
            validate_source_path(
                &link_root.join("hair.package").to_string_lossy(),
                Some(&link_str)
            )
            .unwrap_err(),
            CanonicalRejectReason::RootIsSymlink
        );
        assert_eq!(
            validate_destination("CAS/hair.package", Some(&link_str), "mods", "mods", None)
                .unwrap_err(),
            CanonicalRejectReason::RootIsSymlink
        );

        // A linked directory inside a direct root poisons sources beneath it.
        let sub = real_root.join("linked-sub");
        let outside = temp.path().join("outside");
        fs::create_dir_all(&outside).expect("outside");
        fs::write(outside.join("hair.package"), b"x").expect("outside file");
        fs::create_dir_all(&real_root.join("plain")).expect("plain");
        #[cfg(unix)]
        let linked = {
            use std::os::unix::fs::symlink;
            symlink(&outside, &sub).is_ok()
        };
        #[cfg(windows)]
        let linked = {
            use std::os::windows::fs::symlink_dir;
            symlink_dir(&outside, &sub).is_ok()
        };
        if linked {
            // Reached through the link, the file resolves outside the root.
            assert_eq!(
                validate_source_path(
                    &sub.join("hair.package").to_string_lossy(),
                    Some(&real_root.to_string_lossy())
                )
                .unwrap_err(),
                CanonicalRejectReason::NotUnderRoot
            );
        }
        // A link pointing back INSIDE the root still fails: link-laundering
        // must not confuse evidence, even when the bytes stay contained.
        // The link target holds a real file so the refusal lands on the
        // link itself rather than on a missing file.
        fs::create_dir_all(&real_root.join("plain")).expect("plain");
        fs::write(&real_root.join("plain").join("hair.package"), b"package")
            .expect("plain file");
        let inner = real_root.join("inner-link");
        #[cfg(unix)]
        let inner_linked = {
            use std::os::unix::fs::symlink;
            symlink(real_root.join("plain"), &inner).is_ok()
        };
        #[cfg(windows)]
        let inner_linked = {
            use std::os::windows::fs::symlink_dir;
            symlink_dir(&real_root.join("plain"), &inner).is_ok()
        };
        if inner_linked {
            assert_eq!(
                validate_source_path(
                    &inner.join("hair.package").to_string_lossy(),
                    Some(&real_root.to_string_lossy())
                )
                .unwrap_err(),
                CanonicalRejectReason::SymlinkEscape
            );
        }
        // Direct-root sources without links keep passing.
        let plain_file = real_root.join("plain").join("hair.package");
        fs::write(&plain_file, b"package").expect("plain file");
        let evidence = validate_source_path(
            &plain_file.to_string_lossy(),
            Some(&real_root.to_string_lossy()),
        )
        .expect("direct source validates");
        assert!(evidence
            .checks_passed
            .contains(&"no_linked_directories"));
    }

    #[test]
    fn source_outside_root_and_missing_root_are_distinct() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path().join("Mods");
        let elsewhere = temp.path().join("Elsewhere");
        fs::create_dir_all(&root).expect("root");
        fs::create_dir_all(&elsewhere).expect("elsewhere");
        let stray = elsewhere.join("stray.package");
        fs::write(&stray, b"package").expect("stray file");

        assert_eq!(
            validate_source_path(&stray.to_string_lossy(), Some(&root.to_string_lossy()))
                .unwrap_err(),
            CanonicalRejectReason::NotUnderRoot
        );
        assert_eq!(
            validate_source_path(&stray.to_string_lossy(), None).unwrap_err(),
            CanonicalRejectReason::MissingRoot
        );
        assert_eq!(
            validate_source_path(&stray.to_string_lossy(), Some("  ")).unwrap_err(),
            CanonicalRejectReason::InvalidRoot
        );
        // Missing files report as missing, not unsafe.
        assert_eq!(
            validate_source_path(
                &root.join("gone.package").to_string_lossy(),
                Some(&root.to_string_lossy())
            )
            .unwrap_err(),
            CanonicalRejectReason::MissingSource
        );
    }
}
