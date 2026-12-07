import type { CSSProperties } from "react";
import type { Screen, UiTheme } from "./types";

export const easeStandard: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const panelSpring = {
  type: "spring" as const,
  stiffness: 360,
  damping: 36,
  mass: 0.82,
};

export const overlayTransition = {
  duration: 0.2,
  ease: easeStandard,
};

export const downloadsSelectionTransition = {
  duration: 0.2,
  ease: easeStandard,
};

export const downloadsSheetTransition = {
  duration: 0.22,
  ease: easeStandard,
};

export const downloadsDialogSpring = {
  type: "spring" as const,
  stiffness: 300,
  damping: 32,
  mass: 0.84,
};

const THEME_MOTION = {
  plumbob: {
    screenOffset: 12,
    screenExit: -10,
    screenDuration: 0.24,
    orbADrift: 14,
    orbBDrift: 12,
    orbVertical: 12,
    pulseDuration: 8.4,
    pulseScale: 1.055,
    bandDuration: 20,
    bandRotate: [-3, -2, -4, -3] as number[],
  },
  buildbuy: {
    screenOffset: 10,
    screenExit: -9,
    screenDuration: 0.22,
    orbADrift: 10,
    orbBDrift: 9,
    orbVertical: 9,
    pulseDuration: 9,
    pulseScale: 1.04,
    bandDuration: 18,
    bandRotate: [-4, -3, -5, -4] as number[],
  },
  cas: {
    screenOffset: 13,
    screenExit: -10,
    screenDuration: 0.25,
    orbADrift: 16,
    orbBDrift: 14,
    orbVertical: 13,
    pulseDuration: 8,
    pulseScale: 1.065,
    bandDuration: 21,
    bandRotate: [-2.4, -1.5, -3.2, -2.4] as number[],
  },
  neighborhood: {
    screenOffset: 14,
    screenExit: -11,
    screenDuration: 0.27,
    orbADrift: 18,
    orbBDrift: 16,
    orbVertical: 15,
    pulseDuration: 9.5,
    pulseScale: 1.07,
    bandDuration: 23,
    bandRotate: [-3.2, -2.3, -4.1, -3.2] as number[],
  },
  debuggrid: {
    screenOffset: 9,
    screenExit: -8,
    screenDuration: 0.2,
    orbADrift: 8,
    orbBDrift: 8,
    orbVertical: 7,
    pulseDuration: 6.6,
    pulseScale: 1.03,
    bandDuration: 16,
    bandRotate: [-2.2, -1.8, -2.8, -2.2] as number[],
  },
  sunroom: {
    screenOffset: 11,
    screenExit: -9,
    screenDuration: 0.25,
    orbADrift: 12,
    orbBDrift: 10,
    orbVertical: 9,
    pulseDuration: 10,
    pulseScale: 1.05,
    bandDuration: 24,
    bandRotate: [-2, -1.4, -2.8, -2] as number[],
  },
  patchday: {
    screenOffset: 8,
    screenExit: -8,
    screenDuration: 0.19,
    orbADrift: 8,
    orbBDrift: 9,
    orbVertical: 8,
    pulseDuration: 5.8,
    pulseScale: 1.08,
    bandDuration: 14,
    bandRotate: [-4.8, -3.6, -5.6, -4.8] as number[],
  },
  nightmarket: {
    screenOffset: 13,
    screenExit: -10,
    screenDuration: 0.26,
    orbADrift: 15,
    orbBDrift: 14,
    orbVertical: 12,
    pulseDuration: 8.8,
    pulseScale: 1.07,
    bandDuration: 22,
    bandRotate: [-3.4, -2.6, -4.2, -3.4] as number[],
  },
} satisfies Record<
  UiTheme,
  {
    screenOffset: number;
    screenExit: number;
    screenDuration: number;
    orbADrift: number;
    orbBDrift: number;
    orbVertical: number;
    pulseDuration: number;
    pulseScale: number;
    bandDuration: number;
    bandRotate: number[];
  }
>;

const SCREEN_TEMPO = {
  home: 1.08,
  downloads: 0.96,
  library: 0.94,
  updates: 0.94,
  creatorAudit: 0.98,
  categoryAudit: 0.98,
  organize: 0.9,
  review: 0.92,
  duplicates: 0.94,
  health: 0.98,
  settings: 1,
  staging: 0.94,
} satisfies Record<Screen, number>;

export const screenTransition = {
  duration: 0.26,
  ease: easeStandard,
};

export const hoverLift = {
  y: -1.5,
  transition: {
    duration: 0.18,
    ease: easeStandard,
  },
};

export const tapPress = {
  scale: 0.992,
  transition: {
    duration: 0.14,
    ease: easeStandard,
  },
};

export const rowHover = {
  y: -2,
  boxShadow: "0 4px 12px rgba(0,0,0,0.12)",  /* reduced from 0 8px 24px — less rasterization cost */
  transition: {
    duration: 0.2,
    ease: easeStandard,
  },
};

export const rowPress = {
  scale: 0.985,
  y: 0,
  transition: {
    duration: 0.1,
  },
};

export const cardHoverShadow = {
  y: -3,
  scale: 1.012,
  transition: {
    duration: 0.22,
    ease: easeStandard,
  },
};

export const cardPress = {
  scale: 0.988,
  transition: {
    duration: 0.1,
  },
};

export function stagedListItem(index: number) {
  return {
    initial: { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -4 },
    transition: {
      duration: 0.22,
      ease: easeStandard,
      delay: Math.min(index * 0.022, 0.16),
    },
  };
}

export function getScreenFrameMotion(theme: UiTheme, screen: Screen) {
  const themeProfile = THEME_MOTION[theme];
  const tempo = SCREEN_TEMPO[screen];
  const exit = Math.round(themeProfile.screenExit * tempo);

  return {
    // No y: offset on initial — prevents a visual gap at the top of the app
    // when the screen first mounts. Fade + subtle scale only.
    initial: { opacity: 0, scale: 0.998 },
    animate: { opacity: 1, scale: 1 },
    exit: { opacity: 0, y: exit, scale: 0.996 },
    transition: {
      duration: Number((themeProfile.screenDuration * tempo).toFixed(3)),
      ease: easeStandard,
    },
  };
}

export function getBackdropMotion(theme: UiTheme): CSSProperties {
  const profile = THEME_MOTION[theme];
  const pixels = (value: number) => `${value}px`;
  const seconds = (value: number) => `${Number(value.toFixed(2))}s`;

  return {
    "--backdrop-orb-a-duration": seconds(profile.bandDuration - 2),
    "--backdrop-orb-a-x-0": pixels(-Math.round(profile.orbADrift * 0.7)),
    "--backdrop-orb-a-x-1": pixels(profile.orbADrift),
    "--backdrop-orb-a-x-2": pixels(-Math.round(profile.orbADrift * 0.55)),
    "--backdrop-orb-a-y-1": pixels(profile.orbVertical),
    "--backdrop-orb-a-y-2": pixels(-Math.round(profile.orbVertical * 0.5)),
    "--backdrop-orb-b-duration": seconds(profile.bandDuration + 2),
    "--backdrop-orb-b-x-0": pixels(Math.round(profile.orbBDrift * 0.7)),
    "--backdrop-orb-b-x-1": pixels(-profile.orbBDrift),
    "--backdrop-orb-b-x-2": pixels(Math.round(profile.orbBDrift * 0.5)),
    "--backdrop-orb-b-y-1": pixels(-Math.round(profile.orbVertical * 1.1)),
    "--backdrop-orb-b-y-2": pixels(Math.round(profile.orbVertical * 0.66)),
    "--backdrop-band-duration": seconds(profile.bandDuration),
    "--backdrop-band-rotate-0": `${profile.bandRotate[0]}deg`,
    "--backdrop-band-rotate-1": `${profile.bandRotate[1]}deg`,
    "--backdrop-band-rotate-2": `${profile.bandRotate[2]}deg`,
    "--backdrop-band-rotate-3": `${profile.bandRotate[3]}deg`,
    "--backdrop-pulse-duration": seconds(profile.pulseDuration),
    "--backdrop-pulse-scale": String(profile.pulseScale),
    "--backdrop-trace-duration": seconds(profile.bandDuration * 0.72),
  } as CSSProperties;
}
