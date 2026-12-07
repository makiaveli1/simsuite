import { getBackdropMotion } from "../lib/motion";
import type { Screen, UiTheme } from "../lib/types";
import { backdropScreenLabel } from "../lib/uiLanguage";

interface ThemeBackdropProps {
  theme: UiTheme;
  screen: Screen;
}

export function ThemeBackdrop({ theme, screen }: ThemeBackdropProps) {
  const label = backdropScreenLabel(screen);
  const motionStyle = getBackdropMotion(theme);

  return (
    <div
      className={`theme-backdrop theme-backdrop-${theme}`}
      data-screen={screen}
      aria-hidden="true"
      style={motionStyle}
    >
      <div className="theme-backdrop-orb theme-backdrop-orb-a" />
      <div className="theme-backdrop-orb theme-backdrop-orb-b" />
      <div className="theme-backdrop-band" />
      <div className="theme-backdrop-pulse" />
      <div className="theme-backdrop-trace" />
      <div className="theme-backdrop-grid" />
      <div className="theme-backdrop-screen-tag">{label}</div>
    </div>
  );
}
