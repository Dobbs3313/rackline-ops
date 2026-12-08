import type { RoomStyle } from "../core/contracts";

export const VIEW_PREFS_STORAGE_KEY = "rackline.view.v1";

export type CaptionMode = "off" | "compact" | "full";
export type TextSize = "small" | "medium" | "large" | "xlarge";
export type SidePanelMode = "collapsed" | "compact" | "expanded";

export const CAPTION_MODE_ORDER: readonly CaptionMode[] = ["off", "compact", "full"];
export const TEXT_SIZE_ORDER: readonly TextSize[] = ["small", "medium", "large", "xlarge"];
export const ROOM_STYLE_ORDER: readonly RoomStyle[] = ["daylight", "simple", "night"];

export const TEXT_SIZE_PX: Readonly<Record<TextSize, number>> = {
  small: 13,
  medium: 15,
  large: 18,
  xlarge: 22,
};

export const TEXT_SIZE_LABELS: Readonly<Record<TextSize, string>> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
  xlarge: "Extra large",
};

export const CAPTION_MODE_LABELS: Readonly<Record<CaptionMode, string>> = {
  off: "Off",
  compact: "Compact",
  full: "Full",
};

export const ROOM_STYLE_LABELS: Readonly<Record<RoomStyle, string>> = {
  daylight: "Daylight hall",
  simple: "Simple",
  night: "Night",
};

export const SIDE_PANEL_EXPAND_MIN_WIDTH_PX = 1600;
export const DEFAULT_TERMINAL_HEIGHT_REM = 17;
export const MIN_TERMINAL_HEIGHT_REM = 8;
export const MAX_TERMINAL_HEIGHT_REM = 34;

export interface ViewPreferences {
  captionMode: CaptionMode;
  terminalOpen: boolean;
  terminalHeightRem: number;
  textSize: TextSize;
  roomStyle: RoomStyle;
  autoFollow?: boolean;
  leftPanel?: SidePanelMode;
  rightPanel?: SidePanelMode;
}

export const DEFAULT_VIEW_PREFERENCES: Readonly<ViewPreferences> = {
  captionMode: "off",
  terminalOpen: false,
  terminalHeightRem: DEFAULT_TERMINAL_HEIGHT_REM,
  textSize: "medium",
  roomStyle: "daylight",
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis === "undefined") return null;
    const storage = (globalThis as unknown as { localStorage?: StorageLike }).localStorage;
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
      return null;
    }
    return storage;
  } catch {
    return null;
  }
}

function isCaptionMode(v: unknown): v is CaptionMode {
  return v === "off" || v === "compact" || v === "full";
}

function isTextSize(v: unknown): v is TextSize {
  return v === "small" || v === "medium" || v === "large" || v === "xlarge";
}

function isRoomStyle(v: unknown): v is RoomStyle {
  return v === "daylight" || v === "simple" || v === "night";
}

function isSidePanelMode(v: unknown): v is SidePanelMode {
  return v === "collapsed" || v === "compact" || v === "expanded";
}

export function clampTerminalHeightRem(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TERMINAL_HEIGHT_REM;
  return Math.max(MIN_TERMINAL_HEIGHT_REM, Math.min(MAX_TERMINAL_HEIGHT_REM, Math.round(value * 10) / 10));
}

export function loadViewPreferences(storage?: StorageLike | null): ViewPreferences {
  const defaults: ViewPreferences = { ...DEFAULT_VIEW_PREFERENCES };
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return defaults;

  let raw: string | null = null;
  try {
    raw = target.getItem(VIEW_PREFS_STORAGE_KEY);
  } catch {
    return defaults;
  }
  if (!raw) return defaults;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaults;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return defaults;
  }
  const obj = parsed as Record<string, unknown>;

  const result: ViewPreferences = {
    captionMode: isCaptionMode(obj["captionMode"]) ? obj["captionMode"] : defaults.captionMode,
    terminalOpen: typeof obj["terminalOpen"] === "boolean" ? obj["terminalOpen"] : defaults.terminalOpen,
    terminalHeightRem:
      typeof obj["terminalHeightRem"] === "number" && Number.isFinite(obj["terminalHeightRem"])
        ? clampTerminalHeightRem(obj["terminalHeightRem"])
        : defaults.terminalHeightRem,
    textSize: isTextSize(obj["textSize"]) ? obj["textSize"] : defaults.textSize,
    roomStyle: isRoomStyle(obj["roomStyle"]) ? obj["roomStyle"] : defaults.roomStyle,
  };

  if (typeof obj["autoFollow"] === "boolean") {
    result.autoFollow = obj["autoFollow"];
  }
  if (isSidePanelMode(obj["leftPanel"])) {
    result.leftPanel = obj["leftPanel"];
  }
  if (isSidePanelMode(obj["rightPanel"])) {
    result.rightPanel = obj["rightPanel"];
  }

  return result;
}

export function saveViewPreferences(prefs: ViewPreferences, storage?: StorageLike | null): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    const payload: ViewPreferences = {
      captionMode: isCaptionMode(prefs.captionMode) ? prefs.captionMode : DEFAULT_VIEW_PREFERENCES.captionMode,
      terminalOpen: Boolean(prefs.terminalOpen),
      terminalHeightRem: clampTerminalHeightRem(prefs.terminalHeightRem),
      textSize: isTextSize(prefs.textSize) ? prefs.textSize : DEFAULT_VIEW_PREFERENCES.textSize,
      roomStyle: isRoomStyle(prefs.roomStyle) ? prefs.roomStyle : DEFAULT_VIEW_PREFERENCES.roomStyle,
    };
    if (typeof prefs.autoFollow === "boolean") {
      payload.autoFollow = prefs.autoFollow;
    }
    if (prefs.leftPanel && isSidePanelMode(prefs.leftPanel)) {
      payload.leftPanel = prefs.leftPanel;
    }
    if (prefs.rightPanel && isSidePanelMode(prefs.rightPanel)) {
      payload.rightPanel = prefs.rightPanel;
    }
    target.setItem(VIEW_PREFS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or blocked storage errors.
  }
}

export function updateViewPreferences(
  patch: Partial<ViewPreferences>,
  storage?: StorageLike | null,
): ViewPreferences {
  const current = loadViewPreferences(storage);
  const next: ViewPreferences = { ...current, ...patch };
  saveViewPreferences(next, storage);
  return next;
}

export function cycleCaptionMode(current: CaptionMode): CaptionMode {
  const idx = CAPTION_MODE_ORDER.indexOf(current);
  return CAPTION_MODE_ORDER[(idx + 1) % CAPTION_MODE_ORDER.length] ?? "off";
}

export function cycleTextSize(current: TextSize): TextSize {
  const idx = TEXT_SIZE_ORDER.indexOf(current);
  return TEXT_SIZE_ORDER[(idx + 1) % TEXT_SIZE_ORDER.length] ?? "medium";
}

export function cycleRoomStyle(current: RoomStyle): RoomStyle {
  const idx = ROOM_STYLE_ORDER.indexOf(current);
  return ROOM_STYLE_ORDER[(idx + 1) % ROOM_STYLE_ORDER.length] ?? "daylight";
}

export function applyTextSize(size: TextSize): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  const px = TEXT_SIZE_PX[size] ?? TEXT_SIZE_PX.medium;
  document.documentElement.style.fontSize = `${px}px`;
  document.documentElement.setAttribute("data-text-size", size);
}

export function getViewportWidthPx(fallback = 1440): number {
  if (typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0) {
    return window.innerWidth;
  }
  return fallback;
}

export function getDefaultSidePanelMode(viewportWidth?: number): SidePanelMode {
  const w = viewportWidth ?? getViewportWidthPx();
  return w >= SIDE_PANEL_EXPAND_MIN_WIDTH_PX ? "compact" : "collapsed";
}
