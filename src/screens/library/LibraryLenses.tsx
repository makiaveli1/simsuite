import { Copy, Fingerprint, Shapes, ShieldAlert } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Screen } from "../../lib/types";
import { screenLabel } from "../../lib/uiLanguage";

// UX Consolidation Plan U4: Creators, Types, Duplicates, and Needs review are
// lenses inside My Mods, not sidebar rooms. The screens stay routable and
// keep their own focused layouts; this strip is the always-visible entry.

const LENSES: Array<{ id: Screen; icon: LucideIcon }> = [
  { id: "creatorAudit", icon: Fingerprint },
  { id: "categoryAudit", icon: Shapes },
  { id: "duplicates", icon: Copy },
  { id: "review", icon: ShieldAlert },
];

interface LibraryLensesProps {
  onNavigate: (screen: Screen) => void;
}

export function LibraryLenses({ onNavigate }: LibraryLensesProps) {
  return (
    <div className="library-lenses" aria-label="Library lenses">
      <span className="library-lenses-label">Lenses</span>
      {/* UX plan U6b: the lens strip uses the app's segmented-control language
          so My Mods reads as one system with Home and Tidy Up. */}
      <div className="segmented-control library-lens-segment" role="group" aria-label="Open a lens">
        {LENSES.map((lens) => (
          <button
            key={lens.id}
            type="button"
            className="segment-button library-lens-button"
            onClick={() => onNavigate(lens.id)}
          >
            <lens.icon size={12} strokeWidth={2} />
            {screenLabel(lens.id, "standard")}
          </button>
        ))}
      </div>
    </div>
  );
}
