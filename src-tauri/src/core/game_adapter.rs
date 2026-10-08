//! Minimal multi-game adapter seam (foundation only, Sims 4 remains production).
//!
//! Correction to earlier roadmap framing: multi-game architecture NOW does not
//! mean multi-game feature development now. This module creates the correct
//! seam — [`GameId`] -> roots -> formats -> depth/install rules -> parser
//! capabilities -> game-specific validation — and ports Sims 4 behind it while
//! preserving current behaviour byte-for-byte.
//!
//! Sims 3 and Sims 2 entries are NON-PRODUCTION read-only scaffolding. Their
//! format notes are marked research-needed and every capability that would
//! change files returns `production_ready() == false` until real formats are
//! researched and tested with fixtures. Nothing in the current UI flows may
//! treat them as install targets.
//!
//! Platform isolation lives here too: default root discovery keeps Windows and
//! macOS path logic in one place so both can reach parity without duplicating
//! product logic. Windows remains primary today; macOS (including Apple
//! Silicon, which is a build-target concern not a logic concern) uses the same
//! `Documents / Electronic Arts / <Game>` layout per EA documentation.

use std::path::PathBuf;

/// Which game a library/root belongs to. Serialized lowercase for DB Settings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GameId {
    Sims4,
    Sims3,
    Sims2,
}

impl GameId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sims4 => "sims4",
            Self::Sims3 => "sims3",
            Self::Sims2 => "sims2",
        }
    }

    pub fn from_str(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "sims4" | "ts4" | "the sims 4" => Some(Self::Sims4),
            "sims3" | "ts3" | "the sims 3" => Some(Self::Sims3),
            "sims2" | "ts2" | "the sims 2" => Some(Self::Sims2),
            _ => None,
        }
    }

    /// Only Sims 4 may proceed toward Apply. Sims 3/2 stay read-only
    /// scaffolding until their formats are researched and fixture-proven.
    pub fn production_ready(self) -> bool {
        matches!(self, Self::Sims4)
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Sims4 => "The Sims 4",
            Self::Sims3 => "The Sims 3 (read-only scaffolding)",
            Self::Sims2 => "The Sims 2 (read-only scaffolding)",
        }
    }
}

/// Logical library root within a game.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GameRootKind {
    /// Sims 4 Mods. Sims 3 Packages under Mods. Sims 2 Downloads.
    Mods,
    /// Sims 4 Tray. No Tray equivalent in older games (reserved).
    Tray,
}

impl GameRootKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mods => "mods",
            Self::Tray => "tray",
        }
    }

    /// Parse the historical `mods` / `tray` root labels. Preserves current
    /// behaviour: unknown labels return None and callers fail closed.
    pub fn from_legacy_label(label: &str) -> Option<Self> {
        match label.trim().to_ascii_lowercase().as_str() {
            "mods" => Some(Self::Mods),
            "tray" => Some(Self::Tray),
            _ => None,
        }
    }
}

/// Per-game rules. Sims 3/2 values are explicitly research-needed placeholders
/// that fail closed to review; they must not be treated as shipping behaviour.
#[derive(Debug, Clone)]
pub struct GameProfile {
    pub game: GameId,
    /// File extensions the scanner indexes for this game (lowercase, with dot).
    pub mod_extensions: Vec<&'static str>,
    /// Tray-like extensions, if any.
    pub tray_extensions: Vec<&'static str>,
    /// Max folder depth for package-like files under Mods.
    pub max_package_depth: usize,
    /// Max folder depth for script-like files under Mods.
    pub max_script_depth: usize,
    /// Script file extension, if the game has one.
    pub script_extension: Option<&'static str>,
    /// Whether this game uses a `resource.cfg`-style depth manifest.
    pub uses_resource_cfg: bool,
}

impl GameProfile {
    pub fn sims4() -> Self {
        Self {
            game: GameId::Sims4,
            // Preserves current scanner behaviour exactly.
            mod_extensions: vec![".package", ".ts4script"],
            tray_extensions: vec![
                ".trayitem", ".blueprint", ".bpi", ".hhi", ".sgi", ".householdbinary", ".room",
                ".rmi",
            ],
            // resource.cfg default: packages up to 5 levels, scripts 1 level.
            max_package_depth: 5,
            max_script_depth: 1,
            script_extension: Some(".ts4script"),
            uses_resource_cfg: true,
        }
    }

    /// Research-needed placeholder. Sims 3 uses `.package` (different DBPF
    /// generation) plus `.sims3pack` installer containers; depth/caching rules
    /// differ. Do NOT use for installs until fixture-proven.
    pub fn sims3_scaffolding() -> Self {
        Self {
            game: GameId::Sims3,
            mod_extensions: vec![".package"],
            tray_extensions: vec![],
            max_package_depth: 1,
            max_script_depth: 0,
            script_extension: None,
            uses_resource_cfg: false,
        }
    }

    /// Research-needed placeholder. Sims 2 uses `.package` (yet another DBPF
    /// generation) under `Downloads`; subfolder semantics differ. Do NOT use
    /// for installs until fixture-proven.
    pub fn sims2_scaffolding() -> Self {
        Self {
            game: GameId::Sims2,
            mod_extensions: vec![".package"],
            tray_extensions: vec![],
            max_package_depth: 1,
            max_script_depth: 0,
            script_extension: None,
            uses_resource_cfg: false,
        }
    }

    pub fn for_game(game: GameId) -> Self {
        match game {
            GameId::Sims4 => Self::sims4(),
            GameId::Sims3 => Self::sims3_scaffolding(),
            GameId::Sims2 => Self::sims2_scaffolding(),
        }
    }

    pub fn supports_extension(&self, extension_lowercase_with_dot: &str) -> bool {
        self.mod_extensions
            .iter()
            .chain(self.tray_extensions.iter())
            .any(|known| *known == extension_lowercase_with_dot)
    }
}

/// Default user-data folder name per game under `Documents / Electronic Arts`.
pub fn ea_folder_name(game: GameId) -> &'static str {
    match game {
        GameId::Sims4 => "The Sims 4",
        GameId::Sims3 => "The Sims 3",
        GameId::Sims2 => "The Sims 2",
    }
}

/// Platform-isolated default root discovery. Same layout on Windows and macOS:
/// `<Documents> / Electronic Arts / <Game> / <Mods|Tray>`. Returns paths that
/// may not exist yet; callers must not create folders here.
pub fn default_roots_for_game(game: GameId) -> (Option<PathBuf>, Option<PathBuf>) {
    let base: Option<PathBuf> = dirs::document_dir().map(|docs| {
        docs.join("Electronic Arts")
            .join(ea_folder_name(game))
    });
    match base {
        None => (None, None),
        Some(root) => match game {
            GameId::Sims4 => {
                (Some(root.join("Mods")), Some(root.join("Tray")))
            }
            // Older games: single Mods-equivalent root for now; Tray stays
            // None so any Tray-targeted plan fails closed as missing root.
            GameId::Sims3 => (Some(root.join("Mods")), None),
            GameId::Sims2 => (Some(root.join("Downloads")), None),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sims4_is_the_only_production_game() {
        assert!(GameId::Sims4.production_ready());
        assert!(!GameId::Sims3.production_ready());
        assert!(!GameId::Sims2.production_ready());
    }

    #[test]
    fn legacy_root_labels_preserved() {
        assert_eq!(
            GameRootKind::from_legacy_label("mods"),
            Some(GameRootKind::Mods)
        );
        assert_eq!(
            GameRootKind::from_legacy_label("Tray"),
            Some(GameRootKind::Tray)
        );
        assert_eq!(GameRootKind::from_legacy_label("downloads"), None);
    }

    #[test]
    fn sims4_profile_preserves_current_rules() {
        let profile = GameProfile::sims4();
        assert_eq!(profile.max_package_depth, 5);
        assert_eq!(profile.max_script_depth, 1);
        assert!(profile.supports_extension(".package"));
        assert!(profile.supports_extension(".ts4script"));
        assert!(profile.supports_extension(".trayitem"));
        assert!(!profile.supports_extension(".sims3pack"));
    }

    #[test]
    fn game_ids_round_trip() {
        assert_eq!(GameId::from_str("sims4"), Some(GameId::Sims4));
        assert_eq!(GameId::from_str("TS4"), Some(GameId::Sims4));
        assert_eq!(GameId::from_str("sims3"), Some(GameId::Sims3));
        assert_eq!(GameId::from_str("bogus"), None);
    }
}
