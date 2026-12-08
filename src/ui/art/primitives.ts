import { ART_STATUS, type PlatformPalette } from "./palette";

export const ART_VIEW_W = 480;
export const ART_VIEW_H = 270;

export type Point2D = readonly [number, number];
export type BladeTone = "old" | "next" | "work" | "fail" | "off" | "idle" | "accent" | "cyan";

export const r1 = (n: number): number => Math.round(n * 10) / 10;

/** True isometric projection (top-left directional light across every scene). */
export function iso(ox: number, oy: number, x: number, y: number, z = 0): Point2D {
  return [r1(ox + (x - y) * 0.866), r1(oy + (x + y) * 0.5 - z)];
}

export const pts = (p: readonly Point2D[]): string => p.map(([x, y]) => `${x},${y}`).join(" ");

export function escapeAttr(v: string): string {
  return v.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function toneColor(tone: BladeTone, p: PlatformPalette): string {
  return tone === "accent" ? p.accent : ART_STATUS[tone];
}

export interface BackdropIds {
  bg: string;
  glow: string;
  g2: string;
  beam: string;
  cyl: string;
}

export function renderBackdrop(
  ids: BackdropIds,
  p: PlatformPalette,
  variant: "card" | "header",
  glowAt: Point2D = [240, 128],
): { defs: string; layer: string } {
  const gx = r1((glowAt[0] / ART_VIEW_W) * 100);
  const gy = r1((glowAt[1] / ART_VIEW_H) * 100);
  const defs =
    `<linearGradient id="${ids.bg}" x1="0" y1="0" x2="0.2" y2="1">` +
    `<stop offset="0%" stop-color="${p.bgTop}"/><stop offset="100%" stop-color="${p.bgBottom}"/></linearGradient>` +
    `<radialGradient id="${ids.glow}" cx="${gx}%" cy="${gy}%" r="58%">` +
    `<stop offset="0%" stop-color="${p.glow}" stop-opacity="${variant === "header" ? "0.34" : "0.3"}"/>` +
    `<stop offset="62%" stop-color="${p.glow}" stop-opacity="0.08"/>` +
    `<stop offset="100%" stop-color="${p.glow}" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="${ids.g2}" cx="82%" cy="22%" r="48%">` +
    `<stop offset="0%" stop-color="${p.glowSecondary}" stop-opacity="0.22"/>` +
    `<stop offset="100%" stop-color="${p.glowSecondary}" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="${ids.beam}" x1="0" y1="0" x2="1" y2="0">` +
    `<stop offset="0%" stop-color="${ART_STATUS.work}" stop-opacity="0.2"/>` +
    `<stop offset="50%" stop-color="${p.accentSoft}" stop-opacity="0.45"/>` +
    `<stop offset="100%" stop-color="${ART_STATUS.next}" stop-opacity="0.28"/></linearGradient>` +
    `<linearGradient id="${ids.cyl}" x1="0" y1="0" x2="1" y2="0">` +
    `<stop offset="0%" stop-color="${p.rackTop}"/><stop offset="40%" stop-color="${p.rackLeft}"/>` +
    `<stop offset="100%" stop-color="${p.rackRight}"/></linearGradient>`;

  const grid = isoFloorGrid(240, 184, 7, 5, 34, p.grid, variant === "header" ? 0.24 : 0.19);
  const rim =
    variant === "header"
      ? `<line x1="28" y1="20" x2="452" y2="20" stroke="${p.accent}" stroke-opacity="0.2" stroke-width="1"/>`
      : "";
  const layer =
    `<rect width="${ART_VIEW_W}" height="${ART_VIEW_H}" fill="url(#${ids.bg})"/>` +
    `<rect width="${ART_VIEW_W}" height="${ART_VIEW_H}" fill="url(#${ids.glow})"/>` +
    `<rect width="${ART_VIEW_W}" height="${ART_VIEW_H}" fill="url(#${ids.g2})"/>` +
    grid +
    rim;
  return { defs, layer };
}

export function isoFloorGrid(
  ox: number,
  oy: number,
  hc: number,
  hr: number,
  step: number,
  color: string,
  op = 0.2,
): string {
  const segs: string[] = [];
  for (let i = -hc; i <= hc; i++) {
    const a = iso(ox, oy, i * step, -hr * step);
    const b = iso(ox, oy, i * step, hr * step);
    segs.push(`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`);
  }
  for (let j = -hr; j <= hr; j++) {
    const a = iso(ox, oy, -hc * step, j * step);
    const b = iso(ox, oy, hc * step, j * step);
    segs.push(`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`);
  }
  return `<path d="${segs.join("")}" fill="none" stroke="${color}" stroke-opacity="${op}" stroke-width="0.85"/>`;
}

export interface BoxColors {
  top: string;
  left: string;
  right: string;
  stroke?: string;
  hi?: string;
  sw?: number;
  op?: number;
}

export function isoBox(
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  w: number,
  d: number,
  h: number,
  c: BoxColors,
): string {
  const b1 = iso(ox, oy, x + w, y, z);
  const b2 = iso(ox, oy, x + w, y + d, z);
  const b3 = iso(ox, oy, x, y + d, z);
  const t0 = iso(ox, oy, x, y, z + h);
  const t1 = iso(ox, oy, x + w, y, z + h);
  const t2 = iso(ox, oy, x + w, y + d, z + h);
  const t3 = iso(ox, oy, x, y + d, z + h);
  const sw = c.sw ?? 1.15;
  const st = c.stroke ?? "none";
  const op = c.op !== undefined && c.op < 1 ? ` opacity="${c.op}"` : "";
  const hi = c.hi
    ? `<polyline points="${pts([t3, t0, t1])}" fill="none" stroke="${c.hi}" stroke-width="0.9" stroke-opacity="0.45"/>`
    : "";
  return (
    `<g${op}>` +
    `<polygon points="${pts([b3, b2, t2, t3])}" fill="${c.left}" stroke="${st}" stroke-width="${sw}"/>` +
    `<polygon points="${pts([b2, b1, t1, t2])}" fill="${c.right}" stroke="${st}" stroke-width="${sw}"/>` +
    `<polygon points="${pts([t0, t1, t2, t3])}" fill="${c.top}" stroke="${st}" stroke-width="${sw}"/>` +
    hi +
    `</g>`
  );
}

export function isoShadow(ox: number, oy: number, x: number, y: number, w: number, d: number, pad = 4): string {
  return `<polygon points="${pts([
    iso(ox, oy, x - pad, y - pad),
    iso(ox, oy, x + w + pad, y - pad),
    iso(ox, oy, x + w + pad, y + d + pad),
    iso(ox, oy, x - pad, y + d + pad),
  ])}" fill="#02050a" fill-opacity="0.48"/>`;
}

export type DriveBaySlot = readonly [tone: BladeTone, fill?: number, pop?: number];

const fQuad = (ox: number, oy: number, x0: number, x1: number, y: number, z0: number, z1: number) =>
  pts([iso(ox, oy, x0, y, z0), iso(ox, oy, x1, y, z0), iso(ox, oy, x1, y, z1), iso(ox, oy, x0, y, z1)]);

export interface RackSlot {
  tone: BladeTone;
  pop?: number;
  empty?: boolean;
}

export interface RackOpts {
  w?: number;
  d?: number;
  h?: number;
  z?: number;
  slots?: RackSlot[];
  shelves?: readonly (readonly DriveBaySlot[])[];
  topAccent?: string;
  dimmed?: boolean;
  shadow?: boolean;
}

export function isoRack(ox: number, oy: number, x: number, y: number, p: PlatformPalette, o: RackOpts): string {
  const w = o.w ?? 42;
  const d = o.d ?? 34;
  const h = o.h ?? 94;
  const z = o.z ?? 0;
  const tall = h >= 50;
  const out: string[] = [
    ...(o.shadow ?? true ? [isoShadow(ox, oy, x, y, w, d, tall ? 5 : 4)] : []),
    isoBox(ox, oy, x, y, z, w, d, h, {
      top: p.rackTop,
      left: p.rackLeft,
      right: p.rackRight,
      stroke: p.rackStroke,
      hi: "#cbd5e1",
      sw: 1.2,
      op: o.dimmed ? 0.62 : 1,
    }),
  ];

  const rA = iso(ox, oy, x + 3, y + d - 2, z + h + (tall ? 0.5 : 0));
  const rB = iso(ox, oy, x + w - 3, y + d - 2, z + h + (tall ? 0.5 : 0));
  out.push(`<line x1="${rA[0]}" y1="${rA[1]}" x2="${rB[0]}" y2="${rB[1]}" stroke="${o.topAccent ?? p.accent}" stroke-width="${tall ? 2.2 : 1.5}"/>`);

  const px = 4;
  const pz = 8;
  if (tall) out.push(`<polygon points="${fQuad(ox, oy, x + px, x + w - px, y + d, z + pz, z + h - pz)}" fill="${p.bayFill}"/>`);

  if (o.shelves) {
    const pad = tall ? 10.5 : 3;
    const stepZ = (h - pad * 2) / Math.max(o.shelves.length, 1);
    const sh = tall ? Math.max(12, stepZ - 4.5) : h - 6;
    const rx = x + (tall ? 5.5 : 4.5);
    const rw = w - (tall ? 11 : 9);
    const yF = y + d;
    o.shelves.forEach((bays, si) => {
      const sz = z + pad + si * stepZ;
      const bw = (rw - 2.2 * (bays.length - 1)) / Math.max(bays.length, 1);
      let popSvg = "";
      bays.forEach(([tone, fill, pop], bi) => {
        const bx = rx + bi * (bw + 2.2);
        const col = toneColor(tone, p);
        const fail = tone === "fail";
        const sync = tone === "cyan" || tone === "work";
        if (pop) {
          const py = yF + pop;
          const led = iso(ox, oy, bx + bw * 0.5, py, sz + sh - 3.6);
          const a = iso(ox, oy, bx + 2.2, py, sz + 3);
          const b = iso(ox, oy, bx + bw - 2.2, py, sz + sh - 7);
          out.push(`<polygon points="${fQuad(ox, oy, bx, bx + bw, yF, sz, sz + sh)}" fill="#070a12" stroke="${ART_STATUS.fail}" stroke-opacity="0.55" stroke-width="0.8"/>`);
          popSvg += isoBox(ox, oy, bx, yF - 6, sz, bw, 6 + pop, sh, { top: "#3b1c26", left: "#26121a", right: "#180b10", stroke: ART_STATUS.fail, hi: ART_STATUS.work, sw: 1.15 }) +
            `<circle cx="${led[0]}" cy="${led[1]}" r="4" fill="${ART_STATUS.work}" fill-opacity="0.32"/><circle cx="${led[0]}" cy="${led[1]}" r="2.1" fill="${ART_STATUS.fail}" stroke="${ART_STATUS.work}" stroke-width="0.8"/><line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#fecaca" stroke-width="1.35"/>`;
          return;
        }
        const led = iso(ox, oy, bx + bw * 0.5, yF, sz + sh - 3.6);
        const f = Math.max(0, Math.min(1, fill ?? (fail ? 0 : 0.52)));
        const z0 = sz + 2.2;
        const z1 = sz + sh - 7.4;
        out.push(
          `<polygon points="${fQuad(ox, oy, bx, bx + bw, yF, sz, sz + sh)}" fill="${p.rackLeft}" stroke="${sync ? col : fail ? ART_STATUS.fail : p.rackStroke}" stroke-width="${sync || fail ? "1.05" : "0.75"}"/>`,
          ...(sync || fail ? [`<circle cx="${led[0]}" cy="${led[1]}" r="3.6" fill="${col}" fill-opacity="0.28"/>`] : []),
          `<circle cx="${led[0]}" cy="${led[1]}" r="1.85" fill="${col}"/>`,
        );
        if (z1 > z0 + 1.5) {
          out.push(`<polygon points="${fQuad(ox, oy, bx + 2.1, bx + bw - 2.1, yF, z0, z1)}" fill="#0a0f18"/>`);
          if (f > 0.04) out.push(`<polygon points="${fQuad(ox, oy, bx + 2.3, bx + bw - 2.3, yF, z0, z0 + (z1 - z0) * f)}" fill="${col}" fill-opacity="${sync ? "0.92" : "0.78"}"/>`);
        }
      });
      if (popSvg) out.push(popSvg);
    });
  } else {
    const slots = o.slots ?? [];
    const stepZ = (h - pz * 2 - 4) / Math.max(slots.length, 1);
    const bh = Math.max(6, Math.min(11, stepZ - 3.5));
    slots.forEach((slot, idx) => {
      const bz = z + pz + 2 + idx * stepZ;
      if (slot.empty) {
        const a = iso(ox, oy, x + px + 2, y + d, bz + bh * 0.5);
        const b = iso(ox, oy, x + w - px - 2, y + d, bz + bh * 0.5);
        out.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${p.rackStroke}" stroke-opacity="0.35" stroke-dasharray="2.5 2.5" stroke-width="0.9"/>`);
        return;
      }
      if (slot.pop) {
        out.push(isoServer(ox, oy, x + px, y + d - 16 + slot.pop, bz, p, { w: w - px * 2, d: 20, h: bh, tone: slot.tone }));
        return;
      }
      const col = toneColor(slot.tone, p);
      out.push(`<polygon points="${fQuad(ox, oy, x + px + 1.5, x + w - px - 1.5, y + d, bz, bz + bh)}" fill="${p.rackLeft}" stroke="${p.rackStroke}" stroke-width="0.75"/>`);
      const led = iso(ox, oy, x + px + 5.5, y + d, bz + bh * 0.52);
      const bA = iso(ox, oy, x + px + 10.5, y + d, bz + bh * 0.52);
      const bB = iso(ox, oy, x + w - px - 4.5, y + d, bz + bh * 0.52);
      out.push(
        `<circle cx="${led[0]}" cy="${led[1]}" r="2.1" fill="${col}"/>`,
        `<line x1="${bA[0]}" y1="${bA[1]}" x2="${bB[0]}" y2="${bB[1]}" stroke="${col}" stroke-opacity="${slot.tone === "off" ? "0.35" : "0.8"}" stroke-width="2"/>`,
      );
    });
  }

  if (tall) {
    for (let i = 0; i < 3; i++) {
      const lz = z + 18 + i * 24;
      if (lz + 8 > z + h) break;
      const sA = iso(ox, oy, x + w, y + 6, lz);
      const sB = iso(ox, oy, x + w, y + d - 6, lz);
      out.push(`<line x1="${sA[0]}" y1="${sA[1]}" x2="${sB[0]}" y2="${sB[1]}" stroke="${p.rackStroke}" stroke-opacity="0.28" stroke-width="0.9"/>`);
    }
  }
  return `<g>${out.join("")}</g>`;
}

export interface ServerOpts {
  w?: number;
  d?: number;
  h?: number;
  tone: BladeTone;
  shadow?: boolean;
  dimmed?: boolean;
}

export function isoServer(
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  p: PlatformPalette,
  o: ServerOpts,
): string {
  const w = o.w ?? 46;
  const d = o.d ?? 34;
  const h = o.h ?? 13;
  const col = toneColor(o.tone, p);
  const tA = iso(ox, oy, x + 5, y + 5, z + h);
  const tB = iso(ox, oy, x + w - 5, y + 5, z + h);
  const led = iso(ox, oy, x + 6, y + d, z + h * 0.5);
  const bA = iso(ox, oy, x + 12, y + d, z + h * 0.5);
  const bB = iso(ox, oy, x + w - 6, y + d, z + h * 0.5);
  return (
    `<g>` +
    (o.shadow ? isoShadow(ox, oy, x, y, w, d, 3) : "") +
    isoBox(ox, oy, x, y, z, w, d, h, {
      top: p.rackTop,
      left: p.rackLeft,
      right: p.rackRight,
      stroke: o.tone === "fail" ? ART_STATUS.fail : p.rackStroke,
      hi: col,
      op: o.dimmed ? 0.58 : 1,
    }) +
    `<line x1="${tA[0]}" y1="${tA[1]}" x2="${tB[0]}" y2="${tB[1]}" stroke="${col}" stroke-opacity="0.4" stroke-width="1.2"/>` +
    `<circle cx="${led[0]}" cy="${led[1]}" r="2.2" fill="${col}"/>` +
    `<line x1="${bA[0]}" y1="${bA[1]}" x2="${bB[0]}" y2="${bB[1]}" stroke="${col}" stroke-opacity="0.82" stroke-width="2.2"/>` +
    `</g>`
  );
}

export interface VmOpts {
  size?: number;
  h?: number;
  tone: BladeTone;
  op?: number;
  tetherZ?: number;
  striped?: boolean;
  syncing?: boolean;
}

export function isoVmTile(
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  p: PlatformPalette,
  o: VmOpts,
): string {
  const s = o.size ?? 19;
  const h = o.h ?? 9;
  const col = toneColor(o.tone, p);
  let tether = "";
  if (o.tetherZ !== undefined && z > o.tetherZ) {
    const a = iso(ox, oy, x + s * 0.5, y + s * 0.5, z);
    const b = iso(ox, oy, x + s * 0.5, y + s * 0.5, o.tetherZ);
    tether = `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${col}" stroke-opacity="${o.syncing ? "0.78" : "0.45"}" stroke-dasharray="${o.syncing ? "3 2.5" : "2 2"}" stroke-width="${o.syncing ? "1.6" : "1"}"/>`;
  }
  const ins = s * 0.24;
  const topMark = o.striped
    ? `<path d="${[0.25, 0.5, 0.75].map((f) => { const a = iso(ox, oy, x + 4, y + s * f, z + h); const b = iso(ox, oy, x + s - 4, y + s * f, z + h); return `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`; }).join("")}" stroke="#0a1220" stroke-opacity="0.46" stroke-width="1.5"/>`
    : `<polygon points="${pts([
      iso(ox, oy, x + ins, y + ins, z + h),
      iso(ox, oy, x + s - ins, y + ins, z + h),
      iso(ox, oy, x + s - ins, y + s - ins, z + h),
      iso(ox, oy, x + ins, y + s - ins, z + h),
    ])}" fill="#0a1220" fill-opacity="0.34" stroke="#ffffff" stroke-opacity="0.45" stroke-width="0.7"/>`;
  const ring = o.syncing
    ? `<polygon points="${pts([iso(ox, oy, x - 3, y - 3, z + h + 1), iso(ox, oy, x + s + 3, y - 3, z + h + 1), iso(ox, oy, x + s + 3, y + s + 3, z + h + 1), iso(ox, oy, x - 3, y + s + 3, z + h + 1)])}" fill="none" stroke="${ART_STATUS.work}" stroke-dasharray="3.5 2.5" stroke-width="1.35"/>`
    : "";
  return (
    `<g>` +
    tether +
    isoBox(ox, oy, x, y, z, s, s, h, {
      top: col,
      left: p.rackLeft,
      right: p.rackRight,
      stroke: o.syncing ? ART_STATUS.cyan : "#0b111d",
      hi: "#ffffff",
      sw: 1,
      op: o.op,
    }) +
    topMark +
    ring +
    `</g>`
  );
}

export interface HostOpts {
  w?: number;
  d?: number;
  hostH?: number;
  hostTone: BladeTone;
  vms: { tone: BladeTone; lift?: number; op?: number }[];
}

export function isoHostWithVms(
  ox: number,
  oy: number,
  x: number,
  y: number,
  p: PlatformPalette,
  o: HostOpts,
): string {
  const w = o.w ?? 58;
  const d = o.d ?? 46;
  const hh = o.hostH ?? 16;
  const out = [isoServer(ox, oy, x, y, 0, p, { w, d, h: hh, tone: o.hostTone, shadow: true })];
  const pos: readonly [number, number][] =
    o.vms.length <= 2
      ? [[x + 8, y + 14], [x + 32, y + 14]]
      : [[x + 7, y + 5], [x + 31, y + 5], [x + 7, y + 24], [x + 31, y + 24]];
  o.vms.slice(0, 4).forEach((vm, i) => {
    const xy = pos[i];
    if (!xy) return;
    out.push(isoVmTile(ox, oy, xy[0], xy[1], hh + 6 + (vm.lift ?? 0), p, { size: 18, h: 9, tone: vm.tone, op: vm.op, tetherZ: hh }));
  });
  return `<g>${out.join("")}</g>`;
}

export interface SwitchOpts {
  w?: number;
  d?: number;
  h?: number;
  ports: BladeTone[];
  accent?: string;
}

export function isoSwitch(
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  p: PlatformPalette,
  o: SwitchOpts,
): string {
  const w = o.w ?? 48;
  const d = o.d ?? 34;
  const h = o.h ?? 12;
  const ac = o.accent ?? p.accent;
  const c0 = iso(ox, oy, x + w * 0.28, y + d * 0.3, z + h);
  const c1 = iso(ox, oy, x + w * 0.72, y + d * 0.7, z + h);
  const c2 = iso(ox, oy, x + w * 0.72, y + d * 0.3, z + h);
  const c3 = iso(ox, oy, x + w * 0.28, y + d * 0.7, z + h);
  const out = [
    isoBox(ox, oy, x, y, z, w, d, h, { top: "#293548", left: "#192334", right: "#111827", stroke: ac, hi: "#e2e8f0" }),
    `<path d="M${c0[0]} ${c0[1]}L${c1[0]} ${c1[1]}M${c2[0]} ${c2[1]}L${c3[0]} ${c3[1]}" stroke="${ac}" stroke-opacity="0.58" stroke-width="1.2"/>`,
  ];
  const step = (w - 10) / Math.max(o.ports.length, 1);
  o.ports.forEach((pt, idx) => {
    const px = x + 5 + idx * step;
    const pw = Math.max(2.6, step - 2.4);
    out.push(`<polygon points="${fQuad(ox, oy, px, px + pw, y + d, z + 3.2, z + h - 3.2)}" fill="${toneColor(pt, p)}"/>`);
  });
  return `<g>${out.join("")}</g>`;
}

export function isoCable(
  d: string,
  o: { color: string; width?: number; dashed?: boolean; glow?: boolean; op?: number },
): string {
  const w = o.width ?? 2.2;
  const dash = o.dashed ? ` stroke-dasharray="5 4"` : "";
  const glow = o.glow
    ? `<path d="${d}" fill="none" stroke="${o.color}" stroke-opacity="0.24" stroke-width="${w + 4}"/>`
    : "";
  return `${glow}<path d="${d}" fill="none" stroke="${o.color}" stroke-opacity="${o.op ?? 0.95}" stroke-width="${w}"${dash}/>`;
}

export function isoCylinder(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  h: number,
  gradId: string,
  accent: string,
  p: PlatformPalette,
): string {
  const ty = cy - h;
  const r1y = cy - h * 0.34;
  const r2y = cy - h * 0.67;
  return (
    `<g><ellipse cx="${cx}" cy="${cy + 4}" rx="${rx + 5}" ry="${ry + 3}" fill="#02050a" fill-opacity="0.48"/>` +
    `<path d="M${cx - rx} ${ty}L${cx - rx} ${cy}A${rx} ${ry} 0 0 0 ${cx + rx} ${cy}L${cx + rx} ${ty}Z" fill="url(#${gradId})" stroke="${p.rackStroke}" stroke-width="1.2"/>` +
    `<path d="M${cx - rx} ${r1y}A${rx} ${ry} 0 0 0 ${cx + rx} ${r1y}" fill="none" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.2"/>` +
    `<path d="M${cx - rx} ${r2y}A${rx} ${ry} 0 0 0 ${cx + rx} ${r2y}" fill="none" stroke="${accent}" stroke-opacity="0.75" stroke-width="1.4"/>` +
    `<ellipse cx="${cx}" cy="${ty}" rx="${rx}" ry="${ry}" fill="${p.rackTop}" stroke="${accent}" stroke-width="1.35"/>` +
    `<ellipse cx="${cx}" cy="${ty}" rx="${r1(rx * 0.56)}" ry="${r1(ry * 0.56)}" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-opacity="0.8" stroke-width="1"/></g>`
  );
}

export function isoPadlock(cx: number, cy: number, scale: number, accent: string, p: PlatformPalette): string {
  return (
    `<g transform="translate(${r1(cx)} ${r1(cy)}) scale(${scale})">` +
    `<circle cx="0" cy="4" r="24" fill="${accent}" fill-opacity="0.14" stroke="${accent}" stroke-opacity="0.48" stroke-width="1.1"/>` +
    `<path d="M-8 -4V-12A8 8 0 0 1 8 -12V-4" fill="none" stroke="${ART_STATUS.inkLight}" stroke-width="3.2"/>` +
    `<rect x="-13" y="-4" width="26" height="21" rx="4" fill="${p.rackLeft}" stroke="${accent}" stroke-width="1.8"/>` +
    `<rect x="-13" y="-4" width="26" height="5" rx="2" fill="${accent}" fill-opacity="0.28"/>` +
    `<circle cx="0" cy="5.5" r="2.8" fill="${accent}"/><path d="M0 7.5V12.2" stroke="${accent}" stroke-width="2.2"/></g>`
  );
}

export function isoKey(cx: number, cy: number, scale: number, deg: number, color: string, op = 1): string {
  return (
    `<g transform="translate(${r1(cx)} ${r1(cy)}) rotate(${deg}) scale(${scale})" opacity="${op}">` +
    `<circle cx="-11" cy="0" r="6.5" fill="none" stroke="${color}" stroke-width="2.4"/>` +
    `<circle cx="-11" cy="0" r="2" fill="${color}"/>` +
    `<path d="M-4.5 0H15M9 0V5.5M14 0V4" fill="none" stroke="${color}" stroke-width="2.4"/></g>`
  );
}

export function isoTerminal(
  x: number,
  y: number,
  w: number,
  h: number,
  p: PlatformPalette,
  lines: { width: number; color: string; prompt?: boolean }[],
): string {
  const out = [
    `<rect x="${x + 4}" y="${y + 5}" width="${w}" height="${h}" rx="7" fill="#02050a" fill-opacity="0.5"/>`,
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="#0d1322" stroke="${p.accent}" stroke-opacity="0.75" stroke-width="1.25"/>`,
    `<path d="M${x + 1} ${y + 15}H${x + w - 1}" stroke="${p.rackStroke}" stroke-opacity="0.5" stroke-width="1"/>`,
    `<circle cx="${x + 10}" cy="${y + 8}" r="2.2" fill="${ART_STATUS.fail}" fill-opacity="0.8"/>`,
    `<circle cx="${x + 18}" cy="${y + 8}" r="2.2" fill="${ART_STATUS.work}" fill-opacity="0.8"/>`,
    `<circle cx="${x + 26}" cy="${y + 8}" r="2.2" fill="${ART_STATUS.next}" fill-opacity="0.8"/>`,
  ];
  lines.forEach((ln, i) => {
    const ly = y + 26 + i * 12;
    if (ly > y + h - 7) return;
    let lx = x + 10;
    if (ln.prompt) {
      out.push(`<polyline points="${lx},${ly - 3} ${lx + 4.2},${ly} ${lx},${ly + 3}" fill="none" stroke="${p.accentSoft}" stroke-width="1.6"/>`);
      lx += 9;
    }
    const bw = Math.max(8, Math.min(w - (lx - x) - 10, ln.width));
    out.push(`<line x1="${lx}" y1="${ly}" x2="${r1(lx + bw)}" y2="${ly}" stroke="${ln.color}" stroke-width="2.6"/>`);
  });
  const cy = y + 26 + Math.min(lines.length, 4) * 12;
  if (cy <= y + h - 7) {
    out.push(`<rect x="${x + 10}" y="${cy - 3.5}" width="5.5" height="7" rx="1" fill="${p.accentSoft}" fill-opacity="0.88"/>`);
  }
  return `<g>${out.join("")}</g>`;
}

export function isoArrowHead(x: number, y: number, deg: number, s: number, color: string): string {
  return `<polygon points="${s},0 ${r1(-s * 0.7)},${r1(-s * 0.62)} ${r1(-s * 0.4)},0 ${r1(-s * 0.7)},${r1(s * 0.62)}" fill="${color}" transform="translate(${r1(x)} ${r1(y)}) rotate(${r1(deg)})"/>`;
}

export function isoFaultMarker(cx: number, cy: number, r = 9): string {
  const d = r1(r * 0.46);
  return `<g transform="translate(${r1(cx)} ${r1(cy)})"><circle r="${r}" fill="#2b0f16" stroke="${ART_STATUS.fail}" stroke-width="1.8"/><path d="M${-d} ${-d}L${d} ${d}M${d} ${-d}L${-d} ${d}" stroke="#fecaca" stroke-width="2"/></g>`;
}

export function isoCheckBadge(cx: number, cy: number, r = 8.5, color: string = ART_STATUS.next): string {
  return `<g transform="translate(${r1(cx)} ${r1(cy)}) scale(${r1(r / 9)})"><circle r="9" fill="#0d261e" stroke="${color}" stroke-width="1.6"/><polyline points="-4,0.5 -1,3.5 4.5,-3" fill="none" stroke="${color}" stroke-width="2"/></g>`;
}
