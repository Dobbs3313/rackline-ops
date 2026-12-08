import { describe, expect, it } from "vitest";

const CSS_FILES: readonly { label: string; url: URL }[] = [
  { label: "ui/styles.css", url: new URL("./styles.css", import.meta.url) },
  { label: "ui/catalog/catalog.css", url: new URL("./catalog/catalog.css", import.meta.url) },
];

/**
 * Properties that must NEVER depend on viewport units (vw, vh, vmin, vmax) so browser zoom
 * (`Cmd/Ctrl -` and `+`) works cleanly and 1440x900 vs 2160x1350 CSS px sizes stay identical.
 * Note: `max-width` and `max-height` viewport caps for popovers/dialogs are explicitly allowed.
 */
const FORBIDDEN_VIEWPORT_PROPS = new Set([
  "font-size",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "gap",
  "row-gap",
  "column-gap",
  "height",
  "min-height",
  "width",
  "min-width",
]);

const VIEWPORT_UNIT_RE = /\b\d*\.?\d+(?:vw|vh|vmin|vmax)\b/i;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function findViewportUnitViolations(cssText: string, fileLabel: string): string[] {
  const violations: string[] = [];
  const cleaned = stripCssComments(cssText);
  const lines = cleaned.split("\n");

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line || line.startsWith("@") || !line.includes(":")) return;
    const colonIdx = line.indexOf(":");
    const prop = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1);

    const isForbiddenProp = FORBIDDEN_VIEWPORT_PROPS.has(prop) || prop.startsWith("--");
    if (isForbiddenProp && VIEWPORT_UNIT_RE.test(value)) {
      violations.push(`${fileLabel}:${idx + 1}: ${prop}: ${value.trim()}`);
    }
  });

  return violations;
}

async function readTextFile(url: URL): Promise<string> {
  const fsModule = "node:fs";
  const fs = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync(path: URL, encoding: "utf8"): string;
  };
  return fs.readFileSync(url, "utf8");
}

describe("HUD & catalog CSS browser-zoom guard", () => {
  it("flags viewport units in forbidden properties while allowing max-width/max-height popover caps", () => {
    const sample = `
      .bad {
        font-size: clamp(12px, 1vw, 20px);
        padding: 1vh 2rem;
        gap: 0.5vmin;
        width: 22vw;
        height: 10vh;
        --hud-size: 1.2vmax;
      }
      .ok {
        width: 44rem;
        max-width: calc(100vw - 2rem);
        max-height: calc(100vh - 6rem);
      }
    `;
    expect(findViewportUnitViolations(sample, "sample.css")).toHaveLength(6);
  });

  it("uses zero vw/vh/vmin/vmax units in font-size, padding, gap, height, width, or CSS custom properties", async () => {
    const allViolations: string[] = [];
    for (const file of CSS_FILES) {
      const content = await readTextFile(file.url);
      expect(content.length).toBeGreaterThan(5000);
      allViolations.push(...findViewportUnitViolations(content, file.label));
    }
    expect(allViolations).toEqual([]);
  });

  it("contains no viewport-height or >=1860px media queries in styles.css that break 1440x900 vs 2160x1350 parity", async () => {
    const content = stripCssComments(await readTextFile(CSS_FILES[0]!.url));
    expect(content).not.toMatch(/@media\s*\([^)]*max-height\s*:/i);
    expect(content).not.toMatch(/@media\s*\([^)]*min-width\s*:\s*18\d\dpx/i);
  });
});
