import { describe, expect, it } from "vitest";
import {
  DEFAULT_VIEW_PREFERENCES,
  VIEW_PREFS_STORAGE_KEY,
  cycleCaptionMode,
  cycleRoomStyle,
  cycleTextSize,
  getDefaultSidePanelMode,
  loadViewPreferences,
  saveViewPreferences,
  updateViewPreferences,
  type StorageLike,
} from "./viewPreferences";

function makeMemoryStorage(): { storage: StorageLike; map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
    },
  };
}

describe("viewPreferences", () => {
  it("returns clean defaults on first start (captions Off, collapsed terminal, Medium text, Daylight room)", () => {
    const { storage } = makeMemoryStorage();
    const prefs = loadViewPreferences(storage);
    expect(prefs).toEqual({
      captionMode: "off",
      terminalOpen: false,
      terminalHeightRem: DEFAULT_VIEW_PREFERENCES.terminalHeightRem,
      textSize: "medium",
      roomStyle: "daylight",
    });
  });

  it("round-trips all preferences under rackline.view.v1", () => {
    const { storage, map } = makeMemoryStorage();
    saveViewPreferences(
      {
        captionMode: "full",
        terminalOpen: true,
        terminalHeightRem: 22.5,
        textSize: "xlarge",
        roomStyle: "night",
        autoFollow: false,
        leftPanel: "expanded",
        rightPanel: "collapsed",
      },
      storage,
    );

    expect(map.has(VIEW_PREFS_STORAGE_KEY)).toBe(true);
    expect(loadViewPreferences(storage)).toEqual({
      captionMode: "full",
      terminalOpen: true,
      terminalHeightRem: 22.5,
      textSize: "xlarge",
      roomStyle: "night",
      autoFollow: false,
      leftPanel: "expanded",
      rightPanel: "collapsed",
    });

    const patched = updateViewPreferences({ captionMode: "compact", roomStyle: "simple" }, storage);
    expect(patched.captionMode).toBe("compact");
    expect(patched.roomStyle).toBe("simple");
    expect(patched.textSize).toBe("xlarge");
    expect(patched.autoFollow).toBe(false);
  });

  it("falls back safely on corrupt JSON, bad types, out-of-range values, and blocked storage", () => {
    const { storage, map } = makeMemoryStorage();

    // Corrupt JSON
    map.set(VIEW_PREFS_STORAGE_KEY, "{not valid json!!!");
    expect(loadViewPreferences(storage)).toEqual(DEFAULT_VIEW_PREFERENCES);

    // Wrong root shape
    map.set(VIEW_PREFS_STORAGE_KEY, JSON.stringify(["unexpected", "array"]));
    expect(loadViewPreferences(storage)).toEqual(DEFAULT_VIEW_PREFERENCES);

    // Invalid field values + out-of-range terminal height
    map.set(
      VIEW_PREFS_STORAGE_KEY,
      JSON.stringify({
        captionMode: "gigantic",
        terminalOpen: "yes",
        terminalHeightRem: 9999,
        textSize: "huge",
        roomStyle: "mars",
        autoFollow: 123,
        leftPanel: "floating",
      }),
    );
    const loaded = loadViewPreferences(storage);
    expect(loaded.captionMode).toBe("off");
    expect(loaded.terminalOpen).toBe(false);
    expect(loaded.terminalHeightRem).toBe(34);
    expect(loaded.textSize).toBe("medium");
    expect(loaded.roomStyle).toBe("daylight");
    expect(loaded.autoFollow).toBeUndefined();
    expect(loaded.leftPanel).toBeUndefined();

    // Blocked storage throwing on getItem/setItem
    const blocked: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError: storage blocked");
      },
      setItem: () => {
        throw new Error("QuotaExceededError: storage blocked");
      },
    };
    expect(() => loadViewPreferences(blocked)).not.toThrow();
    expect(loadViewPreferences(blocked)).toEqual(DEFAULT_VIEW_PREFERENCES);
    expect(() => saveViewPreferences(DEFAULT_VIEW_PREFERENCES, blocked)).not.toThrow();
    expect(() => loadViewPreferences(null)).not.toThrow();
  });

  it("cycles caption mode (Off -> Compact -> Full -> Off), text size, and room style cleanly", () => {
    expect(cycleCaptionMode("off")).toBe("compact");
    expect(cycleCaptionMode("compact")).toBe("full");
    expect(cycleCaptionMode("full")).toBe("off");

    expect(cycleTextSize("small")).toBe("medium");
    expect(cycleTextSize("medium")).toBe("large");
    expect(cycleTextSize("large")).toBe("xlarge");
    expect(cycleTextSize("xlarge")).toBe("small");

    expect(cycleRoomStyle("daylight")).toBe("simple");
    expect(cycleRoomStyle("simple")).toBe("night");
    expect(cycleRoomStyle("night")).toBe("daylight");
  });

  it("collapses side panels below 1600px and opens them compactly at >=1600px", () => {
    expect(getDefaultSidePanelMode(1366)).toBe("collapsed");
    expect(getDefaultSidePanelMode(1440)).toBe("collapsed");
    expect(getDefaultSidePanelMode(1599)).toBe("collapsed");
    expect(getDefaultSidePanelMode(1600)).toBe("compact");
    expect(getDefaultSidePanelMode(1920)).toBe("compact");
  });
});
