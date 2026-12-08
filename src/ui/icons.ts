import type { StatusIconKind } from "./viewModel";

export type UiIconName =
  | StatusIconKind
  | "play"
  | "step"
  | "restart"
  | "captions"
  | "fullscreen"
  | "exit-fullscreen"
  | "camera"
  | "follow"
  | "chevron-left"
  | "chevron-right"
  | "chevron-down"
  | "chevron-up"
  | "settings"
  | "copy"
  | "search"
  | "sun"
  | "moon"
  | "grid"
  | "x"
  | "lock"
  | "book"
  | "arrow-left"
  | "layers"
  | "activity"
  | "terminal"
  | "server"
  | "database"
  | "crown"
  | "archive"
  | "rewind"
  | "shield"
  | "key"
  | "link"
  | "unlink"
  | "clock"
  | "vm"
  | "migrate"
  | "network"
  | "disk"
  | "flag"
  | "wrench";

const SVG_NS = "http://www.w3.org/2000/svg";

type SvgShapeSpec =
  | { tag: "path"; d: string }
  | { tag: "circle"; cx: string; cy: string; r: string }
  | { tag: "rect"; x: string; y: string; width: string; height: string; rx?: string }
  | { tag: "line"; x1: string; y1: string; x2: string; y2: string }
  | { tag: "polyline"; points: string }
  | { tag: "polygon"; points: string };

const ICON_SHAPES: Record<UiIconName, SvgShapeSpec[]> = {
  check: [
    { tag: "circle", cx: "12", cy: "12", r: "9" },
    { tag: "polyline", points: "8.5 12.5 11 15 15.5 9.5" },
  ],
  working: [
    { tag: "path", d: "M21 12a9 9 0 1 1-2.64-6.36" },
    { tag: "polyline", points: "21 3 21 9 15 9" },
  ],
  warning: [
    { tag: "path", d: "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" },
    { tag: "line", x1: "12", y1: "9", x2: "12", y2: "13" },
    { tag: "line", x1: "12", y1: "17", x2: "12.01", y2: "17" },
  ],
  error: [
    { tag: "circle", cx: "12", cy: "12", r: "9" },
    { tag: "line", x1: "15", y1: "9", x2: "9", y2: "15" },
    { tag: "line", x1: "9", y1: "9", x2: "15", y2: "15" },
  ],
  info: [
    { tag: "circle", cx: "12", cy: "12", r: "9" },
    { tag: "line", x1: "12", y1: "16", x2: "12", y2: "12" },
    { tag: "line", x1: "12", y1: "8", x2: "12.01", y2: "8" },
  ],
  pause: [
    { tag: "rect", x: "6", y: "5", width: "4", height: "14", rx: "1" },
    { tag: "rect", x: "14", y: "5", width: "4", height: "14", rx: "1" },
  ],
  cordon: [
    { tag: "circle", cx: "12", cy: "12", r: "9" },
    { tag: "line", x1: "6", y1: "6", x2: "18", y2: "18" },
  ],
  power: [
    { tag: "path", d: "M18.36 6.64a9 9 0 1 1-12.73 0" },
    { tag: "line", x1: "12", y1: "2", x2: "12", y2: "12" },
  ],
  evacuate: [
    { tag: "path", d: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" },
    { tag: "polyline", points: "16 17 21 12 16 7" },
    { tag: "line", x1: "21", y1: "12", x2: "9", y2: "12" },
  ],
  terminal: [
    { tag: "polyline", points: "4 17 10 11 4 5" },
    { tag: "line", x1: "12", y1: "19", x2: "20", y2: "19" },
  ],
  server: [
    { tag: "rect", x: "2", y: "3", width: "20", height: "8", rx: "2" },
    { tag: "rect", x: "2", y: "13", width: "20", height: "8", rx: "2" },
    { tag: "line", x1: "6", y1: "7", x2: "6.01", y2: "7" },
    { tag: "line", x1: "6", y1: "17", x2: "6.01", y2: "17" },
  ],
  play: [{ tag: "polygon", points: "6 4 20 12 6 20 6 4" }],
  step: [
    { tag: "polygon", points: "5 4 15 12 5 20 5 4" },
    { tag: "line", x1: "19", y1: "5", x2: "19", y2: "19" },
  ],
  restart: [
    { tag: "path", d: "M3 12a9 9 0 1 0 3-6.7L3 8" },
    { tag: "polyline", points: "3 3 3 8 8 8" },
  ],
  captions: [
    { tag: "rect", x: "2", y: "5", width: "20", height: "14", rx: "2" },
    { tag: "path", d: "M10 10a2 2 0 1 0 0 4" },
    { tag: "path", d: "M17 10a2 2 0 1 0 0 4" },
  ],
  fullscreen: [
    { tag: "polyline", points: "15 3 21 3 21 9" },
    { tag: "polyline", points: "9 21 3 21 3 15" },
    { tag: "line", x1: "21", y1: "3", x2: "14", y2: "10" },
    { tag: "line", x1: "3", y1: "21", x2: "10", y2: "14" },
  ],
  "exit-fullscreen": [
    { tag: "polyline", points: "4 14 10 14 10 20" },
    { tag: "polyline", points: "20 10 14 10 14 4" },
    { tag: "line", x1: "14", y1: "10", x2: "21", y2: "3" },
    { tag: "line", x1: "3", y1: "21", x2: "10", y2: "14" },
  ],
  camera: [
    { tag: "path", d: "M23 7l-7 5 7 5V7z" },
    { tag: "rect", x: "1", y: "5", width: "15", height: "14", rx: "2" },
  ],
  follow: [
    { tag: "circle", cx: "12", cy: "12", r: "3" },
    { tag: "path", d: "M3 12h3M18 12h3M12 3v3M12 18v3" },
    { tag: "circle", cx: "12", cy: "12", r: "8" },
  ],
  "chevron-left": [{ tag: "polyline", points: "15 18 9 12 15 6" }],
  "chevron-right": [{ tag: "polyline", points: "9 18 15 12 9 6" }],
  "chevron-down": [{ tag: "polyline", points: "6 9 12 15 18 9" }],
  "chevron-up": [{ tag: "polyline", points: "18 15 12 9 6 15" }],
  settings: [
    { tag: "circle", cx: "12", cy: "12", r: "3" },
    {
      tag: "path",
      d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
    },
  ],
  copy: [
    { tag: "rect", x: "9", y: "9", width: "13", height: "13", rx: "2" },
    { tag: "path", d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" },
  ],
  search: [
    { tag: "circle", cx: "11", cy: "11", r: "7" },
    { tag: "line", x1: "20", y1: "20", x2: "16.65", y2: "16.65" },
  ],
  sun: [
    { tag: "circle", cx: "12", cy: "12", r: "4" },
    { tag: "line", x1: "12", y1: "2", x2: "12", y2: "4" },
    { tag: "line", x1: "12", y1: "20", x2: "12", y2: "22" },
    { tag: "line", x1: "4.93", y1: "4.93", x2: "6.34", y2: "6.34" },
    { tag: "line", x1: "17.66", y1: "17.66", x2: "19.07", y2: "19.07" },
    { tag: "line", x1: "2", y1: "12", x2: "4", y2: "12" },
    { tag: "line", x1: "20", y1: "12", x2: "22", y2: "12" },
    { tag: "line", x1: "6.34", y1: "17.66", x2: "4.93", y2: "19.07" },
    { tag: "line", x1: "19.07", y1: "4.93", x2: "17.66", y2: "6.34" },
  ],
  moon: [{ tag: "path", d: "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" }],
  grid: [
    { tag: "rect", x: "3", y: "3", width: "7", height: "7", rx: "1" },
    { tag: "rect", x: "14", y: "3", width: "7", height: "7", rx: "1" },
    { tag: "rect", x: "3", y: "14", width: "7", height: "7", rx: "1" },
    { tag: "rect", x: "14", y: "14", width: "7", height: "7", rx: "1" },
  ],
  x: [
    { tag: "line", x1: "18", y1: "6", x2: "6", y2: "18" },
    { tag: "line", x1: "6", y1: "6", x2: "18", y2: "18" },
  ],
  lock: [
    { tag: "rect", x: "5", y: "11", width: "14", height: "10", rx: "2" },
    { tag: "path", d: "M8 11V7a4 4 0 0 1 8 0v4" },
  ],
  book: [
    { tag: "path", d: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20" },
    { tag: "path", d: "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" },
  ],
  "arrow-left": [
    { tag: "line", x1: "19", y1: "12", x2: "5", y2: "12" },
    { tag: "polyline", points: "12 19 5 12 12 5" },
  ],
  layers: [
    { tag: "polygon", points: "12 2 2 7 12 12 22 7 12 2" },
    { tag: "polyline", points: "2 17 12 22 22 17" },
    { tag: "polyline", points: "2 12 12 17 22 12" },
  ],
  activity: [{ tag: "polyline", points: "22 12 18 12 15 21 9 3 6 12 2 12" }],
  database: [
    { tag: "path", d: "M4 6c0 1.66 3.58 3 8 3s8-1.34 8-3-3.58-3-8-3-8 1.34-8 3Z" },
    { tag: "path", d: "M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6" },
    { tag: "path", d: "M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" },
  ],
  crown: [
    { tag: "path", d: "M3 18h18l-1.5-10-4.5 4-3-6-3 6-4.5-4L3 18Z" },
    { tag: "line", x1: "4", y1: "21", x2: "20", y2: "21" },
  ],
  archive: [
    { tag: "rect", x: "2", y: "4", width: "20", height: "5", rx: "1" },
    { tag: "path", d: "M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9" },
    { tag: "line", x1: "10", y1: "13", x2: "14", y2: "13" },
  ],
  rewind: [
    { tag: "polygon", points: "11 19 2 12 11 5 11 19" },
    { tag: "polygon", points: "22 19 13 12 22 5 22 19" },
  ],
  shield: [
    { tag: "path", d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" },
  ],
  key: [
    { tag: "circle", cx: "7.5", cy: "15.5", r: "4.5" },
    { tag: "path", d: "m21 2-9.6 9.6" },
    { tag: "path", d: "m15.5 7.5 3 3L22 7l-3-3" },
  ],
  link: [
    { tag: "path", d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" },
    { tag: "path", d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" },
  ],
  unlink: [
    { tag: "path", d: "m18.84 12.25 1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71" },
    { tag: "path", d: "m5.17 11.75-1.71 1.71a5 5 0 0 0 7.07 7.07l1.71-1.71" },
    { tag: "line", x1: "8", y1: "2", x2: "8", y2: "5" },
    { tag: "line", x1: "2", y1: "8", x2: "5", y2: "8" },
    { tag: "line", x1: "16", y1: "19", x2: "16", y2: "22" },
    { tag: "line", x1: "19", y1: "16", x2: "22", y2: "16" },
  ],
  clock: [
    { tag: "circle", cx: "12", cy: "12", r: "9" },
    { tag: "polyline", points: "12 7 12 12 15.5 14" },
  ],
  vm: [
    { tag: "rect", x: "3", y: "4", width: "18", height: "13", rx: "2" },
    { tag: "line", x1: "8", y1: "21", x2: "16", y2: "21" },
    { tag: "line", x1: "12", y1: "17", x2: "12", y2: "21" },
  ],
  migrate: [
    { tag: "polyline", points: "16 3 21 8 16 13" },
    { tag: "line", x1: "21", y1: "8", x2: "7", y2: "8" },
    { tag: "polyline", points: "8 21 3 16 8 11" },
    { tag: "line", x1: "3", y1: "16", x2: "17", y2: "16" },
  ],
  network: [
    { tag: "rect", x: "9", y: "2", width: "6", height: "5", rx: "1" },
    { tag: "rect", x: "2", y: "17", width: "6", height: "5", rx: "1" },
    { tag: "rect", x: "16", y: "17", width: "6", height: "5", rx: "1" },
    { tag: "line", x1: "12", y1: "7", x2: "12", y2: "12" },
    { tag: "path", d: "M5 17v-3a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3" },
  ],
  disk: [
    { tag: "rect", x: "3", y: "4", width: "18", height: "16", rx: "2" },
    { tag: "line", x1: "3", y1: "14", x2: "21", y2: "14" },
    { tag: "line", x1: "7", y1: "17", x2: "7.01", y2: "17" },
    { tag: "line", x1: "11", y1: "17", x2: "11.01", y2: "17" },
  ],
  flag: [
    { tag: "path", d: "M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" },
    { tag: "line", x1: "4", y1: "22", x2: "4", y2: "15" },
  ],
  wrench: [
    {
      tag: "path",
      d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
    },
  ],
};

export function createIcon(name: UiIconName, className = "ui-icon"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.1");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", name === "working" ? `${className} ui-icon-spin` : className);

  for (const spec of ICON_SHAPES[name]) {
    const node = document.createElementNS(SVG_NS, spec.tag);
    for (const [k, v] of Object.entries(spec)) {
      if (k !== "tag" && v !== undefined) {
        node.setAttribute(k, v);
      }
    }
    svg.appendChild(node);
  }
  return svg;
}
