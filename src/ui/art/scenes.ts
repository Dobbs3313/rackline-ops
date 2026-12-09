import type { LessonActivity } from "../../core/contracts";
import { ART_STATUS as S, type PlatformPalette } from "./palette";
import {
  ART_VIEW_H, ART_VIEW_W, fQuad, iso, isoArrowHead, isoBox, isoCable, isoCheckBadge, isoCylinder,
  isoFaultMarker, isoHostWithVms, isoKey, isoPadlock, isoRack, isoServer, isoShadow, isoSwitch,
  isoTerminal, isoVmTile, pts, renderBackdrop, svgLine, svgPoly,
  type BackdropIds, type BladeTone, type DriveBaySlot, type Point2D,
} from "./primitives";

export interface SceneRenderInput { palette: PlatformPalette; activity: LessonActivity; variant: "card" | "header"; idPrefix: string }

export const ACTIVITY_ALT_DESCRIPTIONS: Record<LessonActivity, string> = {
  upgrade: "stepping through a rolling version upgrade along a rising path",
  "disaster-recovery": "with a backup snapshot cylinder, rewind arc, and replacement control-plane server",
  certificates: "linked by a certificate chain of trust with a central padlock and rotating keys",
  virtualization: "with virtual machine tiles live-migrating across a luminous beam",
  networking: "connected to top-of-rack switches and cables with active link failover",
  "self-healing": "with a failed VM being recreated while app instances move to healthy hosts",
  storage: "with drive bays full of disks, one failed, its copies rebuilding across racks",
  operations: "showing requested-vs-used capacity gauges and a queue of waiting pods",
  security: "guarded by a padlocked API gateway with key cards and a certificate ribbon",
};

const makeIds = (p: string): BackdropIds => ({ bg: `${p}-bg`, glow: `${p}-gl`, g2: `${p}-g2`, beam: `${p}-bm`, cyl: `${p}-cy` });
const ts = (...a: BladeTone[]) => a.map((tone) => ({ tone }));
const isCfFam = (p: PlatformPalette) => p.family === "cloudfoundry";
const isK8sFam = (p: PlatformPalette) => p.family === "kubernetes";
const isRackFam = (p: PlatformPalette) => p.family === "openshift" || p.family === "generic";
const mkAt = (ox: number, oy: number) => (x: number, y: number, z = 0): Point2D => iso(ox, oy, x, y, z);

function serverStack(ox: number, oy: number, x: number, y: number, p: PlatformPalette, tones: BladeTone[], o?: { liftTop?: number; dimmed?: boolean }): string {
  return `<g>${tones.map((tone, i) => isoServer(ox, oy, x, y, i * 17 + (i === tones.length - 1 ? (o?.liftTop ?? 0) : 0), p, { tone, shadow: i === 0, dimmed: o?.dimmed })).join("")}</g>`;
}

/** Scene 1: Upgrade — servers stepping old -> rolling -> new along a rising path. */
function renderUpgrade(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [252, 120]), ox = 240, oy = 194, out: string[] = [];
  if (isCfFam(p)) {
    out.push(
      isoHostWithVms(ox, oy, 30, -76, p, { hostTone: "next", vms: ts("next", "next", "next", "accent") }),
      isoHostWithVms(ox, oy, -26, -16, p, { hostTone: "work", vms: [{ tone: "next" }, { tone: "old" }, { tone: "next" }, { tone: "work", lift: 14 }] }),
      isoHostWithVms(ox, oy, -82, 44, p, { hostTone: "old", vms: ts("old", "old", "old", "old") }),
    );
  } else if (isK8sFam(p)) {
    out.push(
      serverStack(ox, oy, 48, -68, p, ["next", "next", "next"]),
      serverStack(ox, oy, -6, -8, p, ["next", "old", "work"], { liftTop: 8 }),
      serverStack(ox, oy, -60, 52, p, ["old", "old", "old"]),
      isoTerminal(30, 24, 126, 74, p, [{ prompt: true, width: 78, color: p.accentSoft }, { width: 64, color: S.old }, { prompt: true, width: 86, color: S.next }]),
      isoCable("M156 64 Q194 68 214 96", { color: p.accentSoft, width: 1.4, dashed: true, op: 0.65 }),
    );
  } else {
    out.push(
      isoRack(ox, oy, 34, -76, p, { h: 104, topAccent: S.next, slots: ts("next", "next", "next", "next", "next") }),
      isoRack(ox, oy, -20, -14, p, { h: 92, topAccent: S.work, slots: [{ tone: "next" }, { tone: "next" }, { tone: "work", pop: 9 }, { tone: "old" }, { tone: "old" }] }),
      isoRack(ox, oy, -74, 48, p, { h: 80, topAccent: S.old, slots: ts("old", "old", "old", "old") }),
    );
  }
  const isCf = isCfFam(p), isK8s = isK8sFam(p);
  const path = isK8s ? "M138 148 Q242 108 378 54" : isCf ? "M108 134 Q234 98 372 64" : "M108 112 Q232 76 374 44";
  const tip: Point2D = isK8s ? [384, 52] : isCf ? [380, 62] : [382, 42];
  const nodes: readonly [number, number, string][] = isK8s ? [[144, 145, S.old], [246, 107, S.work], [344, 67, S.next]]
    : isCf ? [[118, 131, S.old], [234, 100, S.work], [342, 72, S.next]] : [[116, 109, S.old], [232, 78, S.work], [342, 51, S.next]];
  out.push(isoCable(path, { color: S.next, width: 2.8, glow: true }), isoArrowHead(tip[0], tip[1], isK8s ? -23 : -15, 7.5, S.next), ...nodes.map(([x, y, c]) => `<circle cx="${x}" cy="${y}" r="5.5" fill="#0b111d" stroke="${c}" stroke-width="2.2"/><circle cx="${x}" cy="${y}" r="2.2" fill="${c}"/>`), isoCheckBadge(tip[0] + 20, tip[1] + 4, 9, S.next));
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 2: Disaster Recovery — backup cylinder, rewind arc, control-plane replacement. */
function renderDisasterRecovery(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [216, 136]), ox = 294, oy = 194;
  const out: string[] = [isoCylinder(92, 188, 34, 15, 62, ids.cyl, S.cyan, p), isoCheckBadge(122, 126, 8.5, S.next)];
  if (isCfFam(p)) {
    out.push(isoHostWithVms(ox, oy, 46, -64, p, { hostTone: "next", vms: ts("next", "accent") }), isoServer(ox, oy, -6, -8, 0, p, { w: 54, d: 42, h: 15, tone: "fail", shadow: true, dimmed: true }), isoHostWithVms(ox, oy, -64, 48, p, { hostTone: "next", vms: ts("next", "old") }));
  } else if (isK8sFam(p)) {
    out.push(serverStack(ox, oy, 50, -60, p, ["next", "next"]), serverStack(ox, oy, -2, -4, p, ["fail", "off"], { dimmed: true }), serverStack(ox, oy, -56, 52, p, ["next", "old"]), isoTerminal(354, 18, 106, 58, p, [{ prompt: true, width: 64, color: S.cyan }, { width: 52, color: S.work }, { width: 68, color: S.next }]));
  } else {
    out.push(isoRack(ox, oy, 48, -62, p, { w: 38, d: 30, h: 86, topAccent: S.next, slots: ts("next", "next", "next", "old") }), isoRack(ox, oy, -4, -6, p, { w: 38, d: 30, h: 68, topAccent: S.fail, dimmed: true, slots: [{ tone: "off" }, { tone: "fail" }, { tone: "fail", empty: true }] }), isoRack(ox, oy, -58, 48, p, { w: 38, d: 30, h: 86, topAccent: S.next, slots: ts("next", "next", "old", "next") }));
  }
  const repZ = isRackFam(p) ? 96 : 74, gBot = isRackFam(p) ? 66 : 36, at = mkAt(ox, oy);
  const fault = at(15, 22, 26), gSt = `stroke="${S.next}" stroke-opacity="0.6" stroke-dasharray="3 3" stroke-width="1.2"`;
  out.push(svgLine(at(0, 14, repZ), at(0, 14, gBot), gSt), svgLine(at(32, 14, repZ), at(32, 14, gBot), gSt),
    isoServer(ox, oy, -6, -8, repZ, p, { w: 42, d: 30, h: 13, tone: "next" }),
    isoFaultMarker(fault[0], fault[1], 9.5),
    isoCable("M92 116 C106 32, 240 22, 286 70", { color: S.cyan, width: 2.8, glow: true }),
    isoArrowHead(290, 74, 46, 7.5, S.cyan),
    `<g transform="translate(184 44)"><circle r="13" fill="#0b1522" stroke="${S.cyan}" stroke-width="1.6"/><polygon points="-1,-5 -8,0 -1,5" fill="${S.cyan}"/><polygon points="6,-5 -1,0 6,5" fill="${S.cyan}"/></g>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 3: Certificates — keys, padlock, and chain of trust links between components. */
function renderCertificates(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 142]), ox = 240, oy = 186, out: string[] = [];
  if (isCfFam(p)) {
    out.push(isoHostWithVms(ox, oy, -64, -64, p, { w: 54, d: 42, hostTone: "next", vms: ts("next", "accent") }), isoHostWithVms(ox, oy, -86, 48, p, { w: 54, d: 42, hostTone: "next", vms: ts("next", "old") }), isoHostWithVms(ox, oy, 38, -76, p, { w: 54, d: 42, hostTone: "work", vms: ts("work", "next") }));
  } else if (isK8sFam(p)) {
    out.push(serverStack(ox, oy, -58, -58, p, ["next", "next"]), serverStack(ox, oy, -84, 52, p, ["next", "old"]), serverStack(ox, oy, 42, -74, p, ["work", "next"]), isoTerminal(24, 18, 108, 58, p, [{ prompt: true, width: 64, color: p.accentSoft }, { width: 72, color: S.next }, { width: 50, color: S.work }]));
  } else {
    out.push(isoRack(ox, oy, -54, -60, p, { w: 36, d: 28, h: 66, topAccent: S.next, slots: ts("next", "next", "accent") }), isoRack(ox, oy, -84, 50, p, { w: 36, d: 28, h: 72, topAccent: S.next, slots: ts("next", "old", "next") }), isoRack(ox, oy, 46, -80, p, { w: 36, d: 28, h: 72, topAccent: S.work, slots: ts("work", "next", "next") }));
  }
  const topA: Point2D = [240, 104], leftA: Point2D = [124, 188], rightA: Point2D = [356, 188], hub: Point2D = [240, 166];
  const beads: readonly [number, number, string][] = [[158, 182, S.next], [192, 175, S.next], [240, 124, S.next], [288, 175, S.work], [322, 182, S.work]];
  out.push(
    isoCable(`M${leftA[0]} ${leftA[1]} L${hub[0]} ${hub[1]} L${topA[0]} ${topA[1]}`, { color: S.next, width: 2.5, glow: true }),
    isoCable(`M${hub[0]} ${hub[1]} L${rightA[0]} ${rightA[1]}`, { color: S.work, width: 2.4, dashed: true, glow: true }),
    isoCable(`M${leftA[0] + 16} ${leftA[1] + 22} Q240 238 ${rightA[0] - 16} ${rightA[1] + 22}`, { color: p.accentSoft, width: 1.5, dashed: true, op: 0.65 }),
    ...beads.map(([x, y, c]) => `<circle cx="${x}" cy="${y}" r="3.2" fill="#0b111d" stroke="${c}" stroke-width="1.8"/>`),
    isoPadlock(hub[0], hub[1], 1.02, S.next, p),
    isoKey(146, 74, 1.05, -24, S.old, 0.82),
    isoKey(334, 74, 1.05, 22, S.work, 1),
    isoCable("M170 50 Q240 20 308 50", { color: S.work, width: 2.1, glow: true }),
    isoArrowHead(312, 53, 26, 6.5, S.work),
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 4: Virtualization — VM tiles gliding between servers along a luminous beam. */
function renderVirtualization(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 134]), ox = 240, oy = 198, out: string[] = [];
  if (isCfFam(p)) {
    out.push(isoHostWithVms(ox, oy, 58, -72, p, { w: 58, d: 44, hostTone: "next", vms: ts("next", "accent") }), isoHostWithVms(ox, oy, -82, 68, p, { w: 58, d: 44, hostTone: "work", vms: [{ tone: "old" }, { tone: "work", lift: 8 }] }));
  } else if (isK8sFam(p)) {
    out.push(serverStack(ox, oy, 64, -70, p, ["next", "next", "accent"]), serverStack(ox, oy, -76, 70, p, ["old", "old", "work"]), isoTerminal(26, 20, 108, 58, p, [{ prompt: true, width: 68, color: p.accentSoft }, { width: 54, color: S.work }, { width: 72, color: S.next }]));
  } else {
    out.push(isoRack(ox, oy, 62, -70, p, { w: 44, d: 36, h: 102, topAccent: S.next, slots: [{ tone: "next" }, { tone: "next" }, { tone: "next", empty: true }, { tone: "old" }, { tone: "next" }] }), isoRack(ox, oy, -76, 68, p, { w: 44, d: 36, h: 102, topAccent: S.work, slots: [{ tone: "old" }, { tone: "old" }, { tone: "work", pop: 8 }, { tone: "old" }, { tone: "work" }] }));
  }
  const beamY = isRackFam(p) ? 132 : 148;
  out.push(
    svgPoly(pts([[142, beamY - 14], [336, beamY - 14], [336, beamY + 14], [142, beamY + 14]]), `fill="url(#${ids.beam})"`),
    isoCable(`M142 ${beamY - 14} L336 ${beamY - 14}`, { color: p.accentSoft, width: 1.3, op: 0.72 }),
    isoCable(`M142 ${beamY + 14} L336 ${beamY + 14}`, { color: S.next, width: 1.3, op: 0.72 }),
    isoCable(`M150 ${beamY} L326 ${beamY}`, { color: S.next, width: 2.2, dashed: true, glow: true }),
    isoArrowHead(330, beamY, 0, 7, S.next),
    isoVmTile(ox, oy, -38, 12, oy - beamY - 10, p, { size: 24, h: 11, tone: "work", op: 0.88 }),
    isoVmTile(ox, oy, 14, -40, oy - beamY - 10, p, { size: 26, h: 12, tone: "next", op: 1 }),
    `<line x1="154" y1="${beamY - 2}" x2="176" y2="${beamY - 2}" stroke="${S.work}" stroke-width="1.8" opacity="0.72"/><line x1="226" y1="${beamY - 2}" x2="250" y2="${beamY - 2}" stroke="${S.next}" stroke-width="2" opacity="0.88"/>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 5: Networking — top-of-rack switches, blinking ports, cables, one link failing over. */
function renderNetworking(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 128]), ox = 240, oy = 214, out: string[] = [];
  if (isCfFam(p)) {
    out.push(isoHostWithVms(ox, oy, 46, -64, p, { w: 54, d: 42, hostTone: "next", vms: ts("next", "cyan") }), isoHostWithVms(ox, oy, -72, 54, p, { w: 54, d: 42, hostTone: "old", vms: ts("old", "work") }));
  } else if (isK8sFam(p)) {
    out.push(serverStack(ox, oy, 52, -60, p, ["next", "next"]), serverStack(ox, oy, -66, 58, p, ["old", "work"]), isoTerminal(22, 16, 100, 54, p, [{ prompt: true, width: 60, color: S.cyan }, { width: 46, color: S.fail }, { width: 66, color: S.next }]));
  } else {
    out.push(isoRack(ox, oy, 54, -62, p, { w: 44, d: 34, h: 62, topAccent: S.next, slots: ts("next", "next", "cyan") }), isoRack(ox, oy, -68, 60, p, { w: 44, d: 34, h: 62, topAccent: S.work, slots: ts("old", "old", "work") }));
  }
  const torZ = isRackFam(p) ? 66 : 46, at = mkAt(ox, oy);
  out.push(
    isoSwitch(ox, oy, 52, -62, torZ, p, { accent: S.next, ports: ["next", "cyan", "next", "next", "cyan", "next"] }),
    isoSwitch(ox, oy, -70, 60, torZ, p, { accent: S.work, ports: ["fail", "work", "next", "cyan", "next", "off"] }),
    isoSwitch(ox, oy, -26, -26, 120, p, { w: 52, d: 34, h: 13, accent: S.cyan, ports: ["fail", "cyan", "next", "cyan", "next", "next"] }),
  );
  const spL = at(-14, 8, 122), spR = at(16, 8, 122), lTop = at(-48, 72, torZ + 12), lSide = at(-22, 76, torZ + 6);
  const rTop = at(74, -46, torZ + 12), rSide = at(52, -44, torZ + 6), midY = Math.round((lSide[1] + rSide[1]) * 0.5 + 18);
  const blinkA = at(64, -28, torZ + 6), blinkB = at(-44, 94, torZ + 6);
  out.push(
    isoCable(`M${lTop[0]} ${lTop[1]} C${lTop[0] + 6} ${lTop[1] - 44}, ${spL[0] - 42} ${spL[1] + 22}, ${spL[0]} ${spL[1]}`, { color: S.fail, width: 2.3, dashed: true, op: 0.92 }),
    isoFaultMarker(Math.round((lTop[0] + spL[0]) * 0.5), Math.round((lTop[1] + spL[1]) * 0.46), 9),
    isoCable(`M${lSide[0]} ${lSide[1]} Q240 ${midY} ${rSide[0]} ${rSide[1]}`, { color: S.next, width: 2.8, glow: true }),
    isoCable(`M${rTop[0]} ${rTop[1]} C${rTop[0] - 8} ${rTop[1] - 42}, ${spR[0] + 40} ${spR[1] + 20}, ${spR[0]} ${spR[1]}`, { color: S.cyan, width: 2.8, glow: true }),
    isoArrowHead(244, midY - 9, 0, 6.5, S.next),
    isoArrowHead(spR[0] + 18, spR[1] + 10, -148, 6.5, S.cyan),
    `<circle cx="${blinkA[0]}" cy="${blinkA[1]}" r="4.5" fill="${S.next}" fill-opacity="0.34"/>`,
    `<circle cx="${blinkB[0]}" cy="${blinkB[1]}" r="4.5" fill="${S.work}" fill-opacity="0.34"/>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 6: Storage — bare-metal drive bays, a failed disk, and data copies rebuilding across racks. */
function renderStorage(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 126]), ox = 236, oy = 212, out: string[] = [];
  const ok: DriveBaySlot[][] = [[["next", 0.48], ["old", 0.45], ["next", 0.52]], [["next", 0.54], ["next", 0.5], ["old", 0.46]], [["old", 0.48], ["next", 0.55], ["next", 0.5]]];
  const midB: DriveBaySlot[][] = [[["next", 0.54], ["next", 0.52], ["next", 0.58]], [["fail", 0, 8], ["cyan", 0.78], ["next", 0.56]], [["next", 0.52], ["cyan", 0.68], ["next", 0.5]]];
  const okC: DriveBaySlot[][] = [ok[2]!, ok[0]!, ok[1]!];
  const isCf = p.family === "cloudfoundry", isK8s = p.family === "kubernetes";
  const shardZ = isCf ? 82 : isK8s ? 80 : 118, tetherZ = isCf ? 52 : isK8s ? 46 : 90;
  const pos: readonly [number, number][] = [[56, -86], [-18, -12], [-92, 62]];
  if (isCf) {
    const vms: readonly [BladeTone, BladeTone][] = [["next", "accent"], ["cyan", "next"], ["next", "old"]], rows = [okC[1]!, midB[1]!, ok[1]!];
    pos.forEach(([x, y], i) => out.push(
      isoRack(ox, oy, x - 2, y, p, { w: 50, d: 34, h: 24, topAccent: i === 1 ? S.work : S.next, shelves: [rows[i]!] }),
      isoVmTile(ox, oy, x + 4, y + 8, 30, p, { size: 17, h: 8, tone: vms[i]![0], tetherZ: 24 }),
      isoVmTile(ox, oy, x + 26, y + 8, 30, p, { size: 17, h: 8, tone: vms[i]![1], tetherZ: 24 }),
    ));
  } else if (isK8s) {
    const pairs: readonly [DriveBaySlot[], DriveBaySlot[]][] = [[okC[0]!, okC[2]!], [midB[0]!, midB[1]!], [ok[0]!, ok[2]!]];
    pos.forEach(([x, y], i) => out.push(
      isoRack(ox, oy, x, y, p, { w: 48, d: 30, h: 20, topAccent: S.next, shelves: [pairs[i]![0]] }),
      isoRack(ox, oy, x, y, p, { w: 48, d: 30, h: 20, z: 24, shadow: false, topAccent: i === 1 ? S.work : S.next, shelves: [pairs[i]![1]] }),
    ));
    out.push(isoTerminal(20, 14, 102, 58, p, [{ prompt: true, width: 62, color: p.accentSoft }, { width: 48, color: S.fail }, { width: 66, color: S.cyan }]));
  } else {
    [okC, midB, ok].forEach((shelves, i) => out.push(isoRack(ox, oy, pos[i]![0], pos[i]![1], p, { w: 48, d: 30, h: 90, topAccent: i === 1 ? S.work : S.next, shelves })));
  }
  const arcY = isCf || isK8s ? 116 : 82, peakY = isCf || isK8s ? 72 : 38;
  out.push(
    isoFaultMarker(isCf ? 189 : 191, isCf ? 210 : isK8s ? 189 : 178, 8.8),
    ...pos.map(([x, y], i) => isoVmTile(ox, oy, x + 14, y + 5, shardZ, p, { size: 20, h: 11, tone: i === 1 ? "cyan" : "next", tetherZ, striped: true, syncing: i === 1, op: i === 1 ? 0.92 : 1 })),
    isoCheckBadge(92, arcY - 12, 6.5, S.next), isoCheckBadge(385, arcY - 12, 6.5, S.next),
    isoCable(`M126 ${arcY} Q174 ${peakY} 218 ${arcY - 5}`, { color: S.cyan, width: 2.5, glow: true }),
    isoCable(`M351 ${arcY} Q303 ${peakY} 259 ${arcY - 5}`, { color: S.cyan, width: 2.5, glow: true }),
    isoArrowHead(220, arcY - 3, 34, 6.8, S.cyan), isoArrowHead(257, arcY - 3, 146, 6.8, S.cyan),
    ...[[159, peakY + 23.5], [187, peakY + 22], [318, peakY + 23.5], [290, peakY + 22], [239, arcY + 28]].map(([bx, by]) => `<circle cx="${bx}" cy="${by}" r="3.1" fill="#0b111d" stroke="${S.cyan}" stroke-width="1.8"/>`),
    `<g transform="translate(239 34)"><rect x="-31" y="-10" width="62" height="20" rx="10" fill="#0b111d" fill-opacity="0.88" stroke="${p.rackStroke}" stroke-opacity="0.7" stroke-width="1"/><circle cx="-18" cy="0" r="4.2" fill="${S.next}"/><circle cx="0" cy="0" r="4.6" fill="none" stroke="${S.cyan}" stroke-dasharray="3 2" stroke-width="1.6"/><circle cx="0" cy="0" r="1.9" fill="${S.work}"/><circle cx="18" cy="0" r="4.2" fill="${S.next}"/></g>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 7: Self-healing — failed cell with workloads recovering onto healthy neighbors + automatic resurrection. */
function renderSelfHealing(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 124]), ox = 240, oy = 212, out: string[] = [];
  const isRack = isRackFam(p), at = mkAt(ox, oy);
  if (isCfFam(p)) {
    out.push(isoHostWithVms(ox, oy, 64, -74, p, { w: 54, d: 42, hostH: 15, hostTone: "next", vms: [{ tone: "accent" }, { tone: "next" }, { tone: "next", lift: 5 }] }), isoServer(ox, oy, -8, -2, 0, p, { w: 54, d: 42, h: 15, tone: "fail", shadow: true, dimmed: true }), isoVmTile(ox, oy, 0, 11, 21, p, { size: 17, h: 8, tone: "work", ghost: true, tetherZ: 15 }), isoVmTile(ox, oy, 24, 11, 21, p, { size: 17, h: 8, tone: "fail", ghost: true, tetherZ: 15 }), isoHostWithVms(ox, oy, -80, 70, p, { w: 54, d: 42, hostH: 15, hostTone: "next", vms: [{ tone: "old" }, { tone: "next" }, { tone: "next", lift: 5 }] }));
  } else if (isK8sFam(p)) {
    out.push(serverStack(ox, oy, 68, -74, p, ["next", "accent"], { liftTop: 4 }), serverStack(ox, oy, -2, -4, p, ["fail", "off"], { dimmed: true }), serverStack(ox, oy, -72, 66, p, ["next", "next"], { liftTop: 4 }), isoTerminal(18, 14, 96, 58, p, [{ prompt: true, width: 58, color: p.accentSoft }, { width: 46, color: S.fail }, { width: 62, color: S.next }]));
  } else {
    out.push(isoRack(ox, oy, 70, -76, p, { w: 42, d: 32, h: 66, topAccent: S.next, slots: [{ tone: "next" }, { tone: "accent" }, { tone: "next", pop: 6 }] }), isoRack(ox, oy, -2, -4, p, { w: 42, d: 32, h: 52, topAccent: S.fail, dimmed: true, slots: [{ tone: "off" }, { tone: "fail" }, { tone: "fail", empty: true }] }), isoRack(ox, oy, -74, 68, p, { w: 42, d: 32, h: 66, topAccent: S.next, slots: [{ tone: "next" }, { tone: "old" }, { tone: "next", pop: 6 }] }));
  }
  const repZ = isRack ? 94 : 80, gBot = isRack ? 54 : 36, srcY = isRack ? 168 : 190, peakY = isRack ? 110 : 130;
  const dstY = isRack ? 148 : 172, flyZ = isRack ? 86 : 64, linkEndY = isRack ? 96 : 110;
  const fault = at(18, 36, isRack ? 26 : 12), gSt = `stroke="${S.cyan}" stroke-opacity="0.65" stroke-dasharray="3 3" stroke-width="1.3"`;
  out.push(
    isoCable(`M216 ${srcY} Q174 ${peakY} 134 ${dstY}`, { color: S.next, width: 2.5, glow: true }),
    isoCable(`M264 ${srcY} Q306 ${peakY} 346 ${dstY}`, { color: S.next, width: 2.5, glow: true }),
    isoArrowHead(130, dstY + 3, 142, 6.8, S.next),
    isoArrowHead(350, dstY + 3, 38, 6.8, S.next),
    isoVmTile(ox, oy, -44, 34, flyZ, p, { size: 14, h: 7, tone: "work" }),
    isoVmTile(ox, oy, 34, -44, flyZ, p, { size: 14, h: 7, tone: "next" }),
    isoCheckBadge(86, dstY - 12, 7.5, S.next),
    isoCheckBadge(394, dstY - 12, 7.5, S.next),
    isoFaultMarker(fault[0], fault[1], 9),
    svgLine(at(0, 20, repZ), at(0, 20, gBot), gSt),
    svgLine(at(34, 20, repZ), at(34, 20, gBot), gSt),
    isoServer(ox, oy, -4, 4, repZ, p, { w: 42, d: 30, h: 12, tone: "next" }),
    isoCable(`M240 67 L240 ${linkEndY}`, { color: S.cyan, width: 2, dashed: true, glow: true }),
    isoArrowHead(240, linkEndY + 4, 90, 5.5, S.cyan),
    `<g><circle cx="240" cy="44" r="24" fill="${S.cyan}" fill-opacity="0.1"/><circle cx="240" cy="44" r="21" fill="#0b1522" fill-opacity="0.92" stroke="${p.rackStroke}" stroke-opacity="0.6" stroke-width="1"/><path d="M227 36 A15.5 15.5 0 0 1 254 37" fill="none" stroke="${S.cyan}" stroke-width="2.1"/><path d="M253 52 A15.5 15.5 0 0 1 226 51" fill="none" stroke="${S.next}" stroke-width="2.1"/>${isoArrowHead(255, 39, 58, 4.8, S.cyan)}${isoArrowHead(225, 49, -122, 4.8, S.next)}<path d="M229 44 H234 L236.5 38 L240 50 L243 41.5 L245.5 44 H251" fill="none" stroke="${S.next}" stroke-width="1.9"/></g>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

function gaugeFace(ox: number, oy: number, x: number, yF: number, z: number, w: number, h: number, req: number, used: number): string {
  const at = mkAt(ox, oy), q = (x0: number, x1: number, z0: number, z1: number) => fQuad(ox, oy, x0, x1, yF, z0, z1);
  const led = at(x + 4.5, yF, z + h * 0.5), g0 = x + 9, g1 = x + w - 4, gw = g1 - g0, col = req >= 0.88 ? S.work : S.next;
  return `<circle cx="${led[0]}" cy="${led[1]}" r="1.9" fill="${col}"/>${svgPoly(q(g0 - 0.8, g1 + 0.8, z + h * 0.1, z + h * 0.9), `fill="#080d16"`)}${svgPoly(q(g0, g0 + gw * req, z + h * 0.55, z + h * 0.84), `fill="${col}" fill-opacity="0.92"`)}${svgPoly(q(g0, g0 + gw * used, z + h * 0.16, z + h * 0.44), `fill="${S.cyan}" fill-opacity="0.95"`)}${svgLine(at(g1, yF, z + h * 0.12), at(g1, yF, z + h * 0.88), `stroke="${S.inkLight}" stroke-opacity="0.82" stroke-width="1.15"`)}`;
}

/** Scene 8: Operations — capacity gauges (high requested vs low used) and a queue of waiting Pods. */
function renderOperations(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const isK8s = p.family === "kubernetes", isCf = p.family === "cloudfoundry", isGen = p.family === "generic";
  const bg = renderBackdrop(ids, p, variant, [isK8s ? 270 : 240, 126]), ox = isK8s ? 244 : 240, oy = isGen ? 220 : 224, at = mkAt(ox, oy), out: string[] = [];
  const box = { top: p.rackTop, left: p.rackLeft, right: p.rackRight, stroke: p.rackStroke, hi: S.work, sw: 1.2 };
  const gs: readonly [number, number][] = [[0.95, 0.24], [0.96, 0.28], [0.92, 0.22]], tg: [number, number, number, number][] = [];

  if (isCf) {
    const vms: readonly [BladeTone, BladeTone][] = [["next", "accent"], ["work", "cyan"], ["accent", "next"]];
    ([[58, -82], [-20, -4], [-98, 74]] as const).forEach(([x, y], i) => {
      const [rq, us] = gs[i]!;
      out.push(isoShadow(ox, oy, x, y, 54, 40, 4), isoBox(ox, oy, x, y, 0, 54, 40, 22, box), gaugeFace(ox, oy, x, y + 40, 1, 54, 20, rq, us), isoVmTile(ox, oy, x + 7, y + 11, 28, p, { size: 17, h: 8, tone: vms[i]![0], tetherZ: 22 }), isoVmTile(ox, oy, x + 30, y + 11, 28, p, { size: 17, h: 8, tone: vms[i]![1], tetherZ: 22 }));
      tg.push([at(x + 27, y + 20, 40)[0], 146, rq, us]);
    });
  } else if (isK8s) {
    const rows: readonly [number, number][] = [[0.94, 0.25], [0.96, 0.22], [0.91, 0.29]];
    ([[62, -78], [-12, -4], [-86, 70]] as const).forEach(([x, y], i) => {
      out.push(isoShadow(ox, oy, x, y, 48, 32, 3));
      rows.forEach(([r, u], bi) => {
        const z = bi * 18;
        out.push(isoBox(ox, oy, x, y, z, 48, 32, 15, { ...box, sw: 1.15 }), svgLine(at(x + 5, y + 5, z + 15), at(x + 43, y + 5, z + 15), `stroke="${S.work}" stroke-opacity="0.45" stroke-width="1.2"`), gaugeFace(ox, oy, x, y + 32, z, 48, 15, Math.min(0.97, r + (i === 1 ? 0.01 : 0)), u + (i === 2 ? -0.02 : 0)));
      });
      tg.push([at(x + 24, y + 16, 52)[0], 134, ...gs[i]!]);
    });
    out.push(isoTerminal(18, 16, 104, 60, p, [{ prompt: true, width: 68, color: p.accentSoft }, { width: 76, color: S.work }, { width: 24, color: S.cyan }]), isoCable("M122 46 Q156 48 192 46", { color: p.accentSoft, width: 1.5, dashed: true, op: 0.72 }));
  } else {
    const w = isGen ? 52 : 48, d = isGen ? 36 : 32, h = isGen ? 78 : 76;
    ((isGen ? [[26, -68], [-74, 32]] : [[58, -82], [-18, -6], [-94, 70]]) as readonly [number, number][]).forEach(([x, y], i) => {
      const [rq, us] = gs[i]!;
      out.push(isoShadow(ox, oy, x, y, w, d, 5), isoBox(ox, oy, x, y, 0, w, d, h, { ...box, hi: "#cbd5e1" }), svgLine(at(x + 3, y + d - 2, h + 0.5), at(x + w - 3, y + d - 2, h + 0.5), `stroke="${S.work}" stroke-width="2.2"`) + svgPoly(fQuad(ox, oy, x + 3.5, x + w - 3.5, y + d, 7, h - 7), `fill="${p.bayFill}"`));
      for (let bi = 0; bi < 4; bi++) {
        const bz = 9 + bi * 15.5;
        out.push(svgPoly(fQuad(ox, oy, x + 4.5, x + w - 4.5, y + d, bz, bz + 12.5), `fill="${p.rackLeft}" stroke="${p.rackStroke}" stroke-width="0.7"`), gaugeFace(ox, oy, x + 4.5, y + d, bz, w - 9, 12.5, Math.min(0.97, rq - (bi % 2) * 0.03), Math.max(0.18, us + (bi === 1 ? 0.05 : -0.02))));
      }
      tg.push([at(x + w * 0.5, y + d * 0.5, h)[0], 122, rq, us]);
    });
  }

  const qx = isK8s ? 296 : 240, qy = 44;
  const rc = (x: number, y: number, w: number, h: number, rx: number, a: string) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" ${a}/>`;
  const ln = (x1: number, y1: number, x2: number, y2: number, a: string) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${a}/>`;
  tg.forEach(([tx, ty, rq, us]) => {
    const sx = Math.max(qx - 76, Math.min(qx + 76, tx)), bx = tx - 15, col = rq >= 0.88 ? S.work : S.next;
    const bar = (dy: number, w: number, f: string) => rc(bx, ty + dy, w, 3.6, 1.4, `fill="${f}"`);
    out.push(
      isoCable(`M${sx} ${qy + 26} Q${Math.round((sx + tx) * 0.5)} ${Math.round((qy + ty + 12) * 0.5)} ${tx} ${ty - 15}`, { color: S.work, width: 1.9, dashed: true, glow: true, op: 0.9 }),
      ln(tx - 9, ty - 13.5, tx + 9, ty - 13.5, `stroke="${S.fail}" stroke-width="2.2"`),
      isoArrowHead(tx, ty - 16.5, 90, 4.8, S.work),
      ln(tx, ty + 8.5, tx, ty + (isCf ? 26 : 22), `stroke="${p.rackStroke}" stroke-opacity="0.65" stroke-dasharray="2.5 2.5" stroke-width="1.1"`),
      `<g>${rc(tx - 25, ty - 8.5, 50, 17, 5, `fill="#0b1522" fill-opacity="0.92" stroke="${col}" stroke-opacity="0.76" stroke-width="1.15"`)}<circle cx="${tx - 19.5}" cy="${ty}" r="2.2" fill="${col}"/>${bar(-4.8, 34, "#172033")}${bar(-4.8, Math.round(340 * rq) / 10, col)}${bar(1.2, 34, "#172033")}${bar(1.2, Math.round(340 * us) / 10, S.cyan)}${ln(bx + 34, ty - 6.2, bx + 34, ty + 6.2, `stroke="${S.inkLight}" stroke-opacity="0.88" stroke-width="1.3"`)}</g>`,
    );
  });
  const qPods: readonly [number, BladeTone, boolean][] = [[-48, "old", true], [-10, "cyan", false], [28, "accent", false], [66, "work", false]];
  out.push(`<g>${rc(qx - 106, qy - 28, 212, 56, 12, `fill="${S.work}" fill-opacity="0.08"`)}${rc(qx - 102, qy - 24, 204, 48, 9, `fill="#0b1522" fill-opacity="0.92" stroke="${S.work}" stroke-opacity="0.78" stroke-dasharray="5 3" stroke-width="1.35"`)}<circle cx="${qx - 82}" cy="${qy}" r="10.5" fill="#1b1610" stroke="${S.work}" stroke-width="1.5"/><path d="M${qx - 85} ${qy - 4.2}v8.4M${qx - 79} ${qy - 4.2}v8.4" stroke="${S.work}" stroke-width="2.2"/>${[-29, 9, 47].map((dx) => `<polyline points="${qx + dx - 2.5},${qy - 3.5} ${qx + dx + 2},${qy} ${qx + dx - 2.5},${qy + 3.5}" fill="none" stroke="${S.work}" stroke-opacity="0.72" stroke-width="1.5"/>`).join("")}${qPods.map(([dx, tone, ghost]) => isoVmTile(qx + dx, qy - 3, 0, 0, 0, p, { size: 14, h: 7.5, tone, ghost })).join("")}<polygon points="${qx + 66},${qy - 18.5} ${qx + 61.5},${qy - 12} ${qx + 70.5},${qy - 12}" fill="${S.work}"/></g>`);
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

const SCENE_RENDERERS: Record<LessonActivity, (p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") => { defs: string; body: string }> = {
  upgrade: renderUpgrade, "disaster-recovery": renderDisasterRecovery, certificates: renderCertificates, virtualization: renderVirtualization,
  networking: renderNetworking, storage: renderStorage, "self-healing": renderSelfHealing, operations: renderOperations,
  security: renderCertificates, // TODO(lesson 11 artist): its own motif; the certificates scene until then
};

export function composeSceneSvg(input: SceneRenderInput, className?: string): string {
  const res = SCENE_RENDERERS[input.activity](input.palette, makeIds(input.idPrefix), input.variant);
  const cls = className ? ` class="${className}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ART_VIEW_W} ${ART_VIEW_H}" preserveAspectRatio="xMidYMid slice" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"${cls}><defs>${res.defs}</defs>${res.body}</svg>`;
}
