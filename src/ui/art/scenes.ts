import type { LessonActivity } from "../../core/contracts";
import { ART_STATUS, type PlatformPalette } from "./palette";
import {
  ART_VIEW_H,
  ART_VIEW_W,
  iso,
  isoArrowHead,
  isoCable,
  isoCheckBadge,
  isoCylinder,
  isoFaultMarker,
  isoHostWithVms,
  isoKey,
  isoPadlock,
  isoRack,
  isoServer,
  isoSwitch,
  isoTerminal,
  isoVmTile,
  pts,
  renderBackdrop,
  type BackdropIds,
  type BladeTone,
  type DriveBaySlot,
  type Point2D,
} from "./primitives";

export interface SceneRenderInput {
  palette: PlatformPalette;
  activity: LessonActivity;
  variant: "card" | "header";
  idPrefix: string;
}

export const ACTIVITY_ALT_DESCRIPTIONS: Record<LessonActivity, string> = {
  upgrade: "stepping through a rolling version upgrade along a rising path",
  "disaster-recovery": "with a backup snapshot cylinder, rewind arc, and replacement control-plane server",
  certificates: "linked by a certificate chain of trust with a central padlock and rotating keys",
  virtualization: "with virtual machine tiles live-migrating across a luminous beam",
  networking: "connected to top-of-rack switches and cables with active link failover",
  "self-healing": "with a failed VM being recreated while app instances move to healthy hosts",
  storage: "with drive bays full of disks, one failed, its copies rebuilding across racks",
  operations: "running calmly in steady data-center operation",
};

const makeIds = (p: string): BackdropIds => ({
  bg: `${p}-bg`,
  glow: `${p}-gl`,
  g2: `${p}-g2`,
  beam: `${p}-bm`,
  cyl: `${p}-cy`,
});

function serverStack(
  ox: number,
  oy: number,
  x: number,
  y: number,
  p: PlatformPalette,
  tones: BladeTone[],
  o?: { liftTop?: number; dimmed?: boolean },
): string {
  return `<g>${tones
    .map((tone, i) =>
      isoServer(ox, oy, x, y, i * 17 + (i === tones.length - 1 ? (o?.liftTop ?? 0) : 0), p, {
        tone,
        shadow: i === 0,
        dimmed: o?.dimmed,
      }),
    )
    .join("")}</g>`;
}

/** Scene 1: Upgrade — servers stepping old -> rolling -> new along a rising path. */
function renderUpgrade(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [252, 120]);
  const ox = 240;
  const oy = 194;
  const out: string[] = [];

  if (p.family === "cloudfoundry") {
    out.push(
      isoHostWithVms(ox, oy, 30, -76, p, { hostTone: "next", vms: [{ tone: "next" }, { tone: "next" }, { tone: "next" }, { tone: "accent" }] }),
      isoHostWithVms(ox, oy, -26, -16, p, { hostTone: "work", vms: [{ tone: "next" }, { tone: "old" }, { tone: "next" }, { tone: "work", lift: 14 }] }),
      isoHostWithVms(ox, oy, -82, 44, p, { hostTone: "old", vms: [{ tone: "old" }, { tone: "old" }, { tone: "old" }, { tone: "old" }] }),
    );
  } else if (p.family === "kubernetes") {
    out.push(
      serverStack(ox, oy, 48, -68, p, ["next", "next", "next"]),
      serverStack(ox, oy, -6, -8, p, ["next", "old", "work"], { liftTop: 8 }),
      serverStack(ox, oy, -60, 52, p, ["old", "old", "old"]),
      isoTerminal(30, 24, 126, 74, p, [
        { prompt: true, width: 78, color: p.accentSoft },
        { width: 64, color: ART_STATUS.old },
        { prompt: true, width: 86, color: ART_STATUS.next },
      ]),
      isoCable("M156 64 Q194 68 214 96", { color: p.accentSoft, width: 1.4, dashed: true, op: 0.65 }),
    );
  } else {
    out.push(
      isoRack(ox, oy, 34, -76, p, { h: 104, topAccent: ART_STATUS.next, slots: [{ tone: "next" }, { tone: "next" }, { tone: "next" }, { tone: "next" }, { tone: "next" }] }),
      isoRack(ox, oy, -20, -14, p, { h: 92, topAccent: ART_STATUS.work, slots: [{ tone: "next" }, { tone: "next" }, { tone: "work", pop: 9 }, { tone: "old" }, { tone: "old" }] }),
      isoRack(ox, oy, -74, 48, p, { h: 80, topAccent: ART_STATUS.old, slots: [{ tone: "old" }, { tone: "old" }, { tone: "old" }, { tone: "old" }] }),
    );
  }

  const isCf = p.family === "cloudfoundry";
  const isK8s = p.family === "kubernetes";
  const path = isK8s
    ? "M138 148 Q242 108 378 54"
    : isCf
      ? "M108 134 Q234 98 372 64"
      : "M108 112 Q232 76 374 44";
  const tip: Point2D = isK8s ? [384, 52] : isCf ? [380, 62] : [382, 42];
  const nodes: readonly [number, number, string][] = isK8s
    ? [[144, 145, ART_STATUS.old], [246, 107, ART_STATUS.work], [344, 67, ART_STATUS.next]]
    : isCf
      ? [[118, 131, ART_STATUS.old], [234, 100, ART_STATUS.work], [342, 72, ART_STATUS.next]]
      : [[116, 109, ART_STATUS.old], [232, 78, ART_STATUS.work], [342, 51, ART_STATUS.next]];

  out.push(
    isoCable(path, { color: ART_STATUS.next, width: 2.8, glow: true }),
    isoArrowHead(tip[0], tip[1], isK8s ? -23 : -15, 7.5, ART_STATUS.next),
    ...nodes.map(([x, y, c]) => `<circle cx="${x}" cy="${y}" r="5.5" fill="#0b111d" stroke="${c}" stroke-width="2.2"/><circle cx="${x}" cy="${y}" r="2.2" fill="${c}"/>`),
    isoCheckBadge(tip[0] + 20, tip[1] + 4, 9, ART_STATUS.next),
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 2: Disaster Recovery — backup cylinder, rewind arc, control-plane replacement. */
function renderDisasterRecovery(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [216, 136]);
  const ox = 294;
  const oy = 194;
  const out: string[] = [
    isoCylinder(92, 188, 34, 15, 62, ids.cyl, ART_STATUS.cyan, p),
    isoCheckBadge(122, 126, 8.5, ART_STATUS.next),
  ];

  // Spread 3 control-plane members cleanly along a balanced isometric line
  if (p.family === "cloudfoundry") {
    out.push(
      isoHostWithVms(ox, oy, 46, -64, p, { hostTone: "next", vms: [{ tone: "next" }, { tone: "accent" }] }),
      isoServer(ox, oy, -6, -8, 0, p, { w: 54, d: 42, h: 15, tone: "fail", shadow: true, dimmed: true }),
      isoHostWithVms(ox, oy, -64, 48, p, { hostTone: "next", vms: [{ tone: "next" }, { tone: "old" }] }),
    );
  } else if (p.family === "kubernetes") {
    out.push(
      serverStack(ox, oy, 50, -60, p, ["next", "next"]),
      serverStack(ox, oy, -2, -4, p, ["fail", "off"], { dimmed: true }),
      serverStack(ox, oy, -56, 52, p, ["next", "old"]),
      isoTerminal(354, 18, 106, 58, p, [
        { prompt: true, width: 64, color: ART_STATUS.cyan },
        { width: 52, color: ART_STATUS.work },
        { width: 68, color: ART_STATUS.next },
      ]),
    );
  } else {
    out.push(
      isoRack(ox, oy, 48, -62, p, { w: 38, d: 30, h: 86, topAccent: ART_STATUS.next, slots: [{ tone: "next" }, { tone: "next" }, { tone: "next" }, { tone: "old" }] }),
      isoRack(ox, oy, -4, -6, p, { w: 38, d: 30, h: 68, topAccent: ART_STATUS.fail, dimmed: true, slots: [{ tone: "off" }, { tone: "fail" }, { tone: "fail", empty: true }] }),
      isoRack(ox, oy, -58, 48, p, { w: 38, d: 30, h: 86, topAccent: ART_STATUS.next, slots: [{ tone: "next" }, { tone: "next" }, { tone: "old" }, { tone: "next" }] }),
    );
  }

  // Descending replacement control-plane server with clear vertical alignment guides
  const repZ = p.family === "openshift" || p.family === "generic" ? 96 : 74;
  const gBot = p.family === "openshift" || p.family === "generic" ? 66 : 36;
  const gA1 = iso(ox, oy, 0, 14, repZ);
  const gA2 = iso(ox, oy, 0, 14, gBot);
  const gB1 = iso(ox, oy, 32, 14, repZ);
  const gB2 = iso(ox, oy, 32, 14, gBot);
  const fault = iso(ox, oy, 15, 22, 26);

  out.push(
    `<line x1="${gA1[0]}" y1="${gA1[1]}" x2="${gA2[0]}" y2="${gA2[1]}" stroke="${ART_STATUS.next}" stroke-opacity="0.6" stroke-dasharray="3 3" stroke-width="1.2"/>`,
    `<line x1="${gB1[0]}" y1="${gB1[1]}" x2="${gB2[0]}" y2="${gB2[1]}" stroke="${ART_STATUS.next}" stroke-opacity="0.6" stroke-dasharray="3 3" stroke-width="1.2"/>`,
    isoServer(ox, oy, -6, -8, repZ, p, { w: 42, d: 30, h: 13, tone: "next" }),
    isoFaultMarker(fault[0], fault[1], 9.5),
    isoCable("M92 116 C106 32, 240 22, 286 70", { color: ART_STATUS.cyan, width: 2.8, glow: true }),
    isoArrowHead(290, 74, 46, 7.5, ART_STATUS.cyan),
    `<g transform="translate(184 44)"><circle r="13" fill="#0b1522" stroke="${ART_STATUS.cyan}" stroke-width="1.6"/>` +
      `<polygon points="-1,-5 -8,0 -1,5" fill="${ART_STATUS.cyan}"/><polygon points="6,-5 -1,0 6,5" fill="${ART_STATUS.cyan}"/></g>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 3: Certificates — keys, padlock, and chain of trust links between components. */
function renderCertificates(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 142]);
  const ox = 240;
  const oy = 186;
  const out: string[] = [];

  // Symmetric isometric triangle (left & right share equal x+y for balanced screen height)
  if (p.family === "cloudfoundry") {
    out.push(
      isoHostWithVms(ox, oy, -64, -64, p, { w: 54, d: 42, hostTone: "next", vms: [{ tone: "next" }, { tone: "accent" }] }),
      isoHostWithVms(ox, oy, -86, 48, p, { w: 54, d: 42, hostTone: "next", vms: [{ tone: "next" }, { tone: "old" }] }),
      isoHostWithVms(ox, oy, 38, -76, p, { w: 54, d: 42, hostTone: "work", vms: [{ tone: "work" }, { tone: "next" }] }),
    );
  } else if (p.family === "kubernetes") {
    out.push(
      serverStack(ox, oy, -58, -58, p, ["next", "next"]),
      serverStack(ox, oy, -84, 52, p, ["next", "old"]),
      serverStack(ox, oy, 42, -74, p, ["work", "next"]),
      isoTerminal(24, 18, 108, 58, p, [
        { prompt: true, width: 64, color: p.accentSoft },
        { width: 72, color: ART_STATUS.next },
        { width: 50, color: ART_STATUS.work },
      ]),
    );
  } else {
    out.push(
      isoRack(ox, oy, -54, -60, p, { w: 36, d: 28, h: 66, topAccent: ART_STATUS.next, slots: [{ tone: "next" }, { tone: "next" }, { tone: "accent" }] }),
      isoRack(ox, oy, -84, 50, p, { w: 36, d: 28, h: 72, topAccent: ART_STATUS.next, slots: [{ tone: "next" }, { tone: "old" }, { tone: "next" }] }),
      isoRack(ox, oy, 46, -80, p, { w: 36, d: 28, h: 72, topAccent: ART_STATUS.work, slots: [{ tone: "work" }, { tone: "next" }, { tone: "next" }] }),
    );
  }

  // Symmetric trust links radiating from central padlock hub
  const topA: Point2D = [240, 104];
  const leftA: Point2D = [124, 188];
  const rightA: Point2D = [356, 188];
  const hub: Point2D = [240, 166];

  const beads: readonly [number, number, string][] = [
    [158, 182, ART_STATUS.next],
    [192, 175, ART_STATUS.next],
    [240, 124, ART_STATUS.next],
    [288, 175, ART_STATUS.work],
    [322, 182, ART_STATUS.work],
  ];
  out.push(
    isoCable(`M${leftA[0]} ${leftA[1]} L${hub[0]} ${hub[1]} L${topA[0]} ${topA[1]}`, { color: ART_STATUS.next, width: 2.5, glow: true }),
    isoCable(`M${hub[0]} ${hub[1]} L${rightA[0]} ${rightA[1]}`, { color: ART_STATUS.work, width: 2.4, dashed: true, glow: true }),
    isoCable(`M${leftA[0] + 16} ${leftA[1] + 22} Q240 238 ${rightA[0] - 16} ${rightA[1] + 22}`, { color: p.accentSoft, width: 1.5, dashed: true, op: 0.65 }),
    ...beads.map(([x, y, c]) => `<circle cx="${x}" cy="${y}" r="3.2" fill="#0b111d" stroke="${c}" stroke-width="1.8"/>`),
    isoPadlock(hub[0], hub[1], 1.02, ART_STATUS.next, p),
    isoKey(146, 74, 1.05, -24, ART_STATUS.old, 0.82),
    isoKey(334, 74, 1.05, 22, ART_STATUS.work, 1),
    isoCable("M170 50 Q240 20 308 50", { color: ART_STATUS.work, width: 2.1, glow: true }),
    isoArrowHead(312, 53, 26, 6.5, ART_STATUS.work),
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 4: Virtualization — VM tiles gliding between servers along a luminous beam. */
function renderVirtualization(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 134]);
  const ox = 240;
  const oy = 198;
  const out: string[] = [];

  // Equal x+y so source (left) and target (right) sit on the exact same horizontal baseline
  if (p.family === "cloudfoundry") {
    out.push(
      isoHostWithVms(ox, oy, 58, -72, p, { w: 58, d: 44, hostTone: "next", vms: [{ tone: "next" }, { tone: "accent" }] }),
      isoHostWithVms(ox, oy, -82, 68, p, { w: 58, d: 44, hostTone: "work", vms: [{ tone: "old" }, { tone: "work", lift: 8 }] }),
    );
  } else if (p.family === "kubernetes") {
    out.push(
      serverStack(ox, oy, 64, -70, p, ["next", "next", "accent"]),
      serverStack(ox, oy, -76, 70, p, ["old", "old", "work"]),
      isoTerminal(26, 20, 108, 58, p, [
        { prompt: true, width: 68, color: p.accentSoft },
        { width: 54, color: ART_STATUS.work },
        { width: 72, color: ART_STATUS.next },
      ]),
    );
  } else {
    out.push(
      isoRack(ox, oy, 62, -70, p, { w: 44, d: 36, h: 102, topAccent: ART_STATUS.next, slots: [{ tone: "next" }, { tone: "next" }, { tone: "next", empty: true }, { tone: "old" }, { tone: "next" }] }),
      isoRack(ox, oy, -76, 68, p, { w: 44, d: 36, h: 102, topAccent: ART_STATUS.work, slots: [{ tone: "old" }, { tone: "old" }, { tone: "work", pop: 8 }, { tone: "old" }, { tone: "work" }] }),
    );
  }

  // Horizontal luminous migration beam spanning cleanly from source mid-bay to destination mid-bay
  const beamY = p.family === "openshift" || p.family === "generic" ? 132 : 148;
  out.push(
    `<polygon points="${pts([[142, beamY - 14], [336, beamY - 14], [336, beamY + 14], [142, beamY + 14]])}" fill="url(#${ids.beam})"/>`,
    isoCable(`M142 ${beamY - 14} L336 ${beamY - 14}`, { color: p.accentSoft, width: 1.3, op: 0.72 }),
    isoCable(`M142 ${beamY + 14} L336 ${beamY + 14}`, { color: ART_STATUS.next, width: 1.3, op: 0.72 }),
    isoCable(`M150 ${beamY} L326 ${beamY}`, { color: ART_STATUS.next, width: 2.2, dashed: true, glow: true }),
    isoArrowHead(330, beamY, 0, 7, ART_STATUS.next),
    // Two isometric VM tiles gliding left-to-right squarely along the beam
    isoVmTile(ox, oy, -38, 12, oy - beamY - 10, p, { size: 24, h: 11, tone: "work", op: 0.88 }),
    isoVmTile(ox, oy, 14, -40, oy - beamY - 10, p, { size: 26, h: 12, tone: "next", op: 1 }),
    `<line x1="154" y1="${beamY - 2}" x2="176" y2="${beamY - 2}" stroke="${ART_STATUS.work}" stroke-width="1.8" opacity="0.72"/>`,
    `<line x1="226" y1="${beamY - 2}" x2="250" y2="${beamY - 2}" stroke="${ART_STATUS.next}" stroke-width="2" opacity="0.88"/>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 5: Networking — top-of-rack switches, blinking ports, cables, one link failing over. */
function renderNetworking(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 128]);
  const ox = 240;
  const oy = 214;
  const out: string[] = [];

  // Symmetric left & right racks/hosts beneath ToR switches
  if (p.family === "cloudfoundry") {
    out.push(
      isoHostWithVms(ox, oy, 46, -64, p, { w: 54, d: 42, hostTone: "next", vms: [{ tone: "next" }, { tone: "cyan" }] }),
      isoHostWithVms(ox, oy, -72, 54, p, { w: 54, d: 42, hostTone: "old", vms: [{ tone: "old" }, { tone: "work" }] }),
    );
  } else if (p.family === "kubernetes") {
    out.push(
      serverStack(ox, oy, 52, -60, p, ["next", "next"]),
      serverStack(ox, oy, -66, 58, p, ["old", "work"]),
      isoTerminal(22, 16, 100, 54, p, [
        { prompt: true, width: 60, color: ART_STATUS.cyan },
        { width: 46, color: ART_STATUS.fail },
        { width: 66, color: ART_STATUS.next },
      ]),
    );
  } else {
    out.push(
      isoRack(ox, oy, 54, -62, p, { w: 44, d: 34, h: 62, topAccent: ART_STATUS.next, slots: [{ tone: "next" }, { tone: "next" }, { tone: "cyan" }] }),
      isoRack(ox, oy, -68, 60, p, { w: 44, d: 34, h: 62, topAccent: ART_STATUS.work, slots: [{ tone: "old" }, { tone: "old" }, { tone: "work" }] }),
    );
  }

  const torZ = p.family === "openshift" || p.family === "generic" ? 66 : 46;
  out.push(
    isoSwitch(ox, oy, 52, -62, torZ, p, { accent: ART_STATUS.next, ports: ["next", "cyan", "next", "next", "cyan", "next"] }),
    isoSwitch(ox, oy, -70, 60, torZ, p, { accent: ART_STATUS.work, ports: ["fail", "work", "next", "cyan", "next", "off"] }),
    isoSwitch(ox, oy, -26, -26, 120, p, { w: 52, d: 34, h: 13, accent: ART_STATUS.cyan, ports: ["fail", "cyan", "next", "cyan", "next", "next"] }),
  );

  const spL = iso(ox, oy, -14, 8, 122);
  const spR = iso(ox, oy, 16, 8, 122);
  const lTop = iso(ox, oy, -48, 72, torZ + 12);
  const lSide = iso(ox, oy, -22, 76, torZ + 6);
  const rTop = iso(ox, oy, 74, -46, torZ + 12);
  const rSide = iso(ox, oy, 52, -44, torZ + 6);
  const midY = Math.round((lSide[1] + rSide[1]) * 0.5 + 18);

  const blinkA = iso(ox, oy, 64, -28, torZ + 6);
  const blinkB = iso(ox, oy, -44, 94, torZ + 6);

  out.push(
    // Faulted primary left uplink
    isoCable(`M${lTop[0]} ${lTop[1]} C${lTop[0] + 6} ${lTop[1] - 44}, ${spL[0] - 42} ${spL[1] + 22}, ${spL[0]} ${spL[1]}`, { color: ART_STATUS.fail, width: 2.3, dashed: true, op: 0.92 }),
    isoFaultMarker(Math.round((lTop[0] + spL[0]) * 0.5), Math.round((lTop[1] + spL[1]) * 0.46), 9),
    // Active failover cross-link + right uplink
    isoCable(`M${lSide[0]} ${lSide[1]} Q240 ${midY} ${rSide[0]} ${rSide[1]}`, { color: ART_STATUS.next, width: 2.8, glow: true }),
    isoCable(`M${rTop[0]} ${rTop[1]} C${rTop[0] - 8} ${rTop[1] - 42}, ${spR[0] + 40} ${spR[1] + 20}, ${spR[0]} ${spR[1]}`, { color: ART_STATUS.cyan, width: 2.8, glow: true }),
    isoArrowHead(244, midY - 9, 0, 6.5, ART_STATUS.next),
    isoArrowHead(spR[0] + 18, spR[1] + 10, -148, 6.5, ART_STATUS.cyan),
    `<circle cx="${blinkA[0]}" cy="${blinkA[1]}" r="4.5" fill="${ART_STATUS.next}" fill-opacity="0.34"/>`,
    `<circle cx="${blinkB[0]}" cy="${blinkB[1]}" r="4.5" fill="${ART_STATUS.work}" fill-opacity="0.34"/>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 6: Storage — bare-metal drive bays, a failed disk, and data copies rebuilding across racks. */
function renderStorage(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 126]);
  const ox = 236;
  const oy = 212;
  const out: string[] = [];
  const ok: DriveBaySlot[][] = [[["next", 0.48], ["old", 0.45], ["next", 0.52]], [["next", 0.54], ["next", 0.5], ["old", 0.46]], [["old", 0.48], ["next", 0.55], ["next", 0.5]]];
  const midB: DriveBaySlot[][] = [[["next", 0.54], ["next", 0.52], ["next", 0.58]], [["fail", 0, 8], ["cyan", 0.78], ["next", 0.56]], [["next", 0.52], ["cyan", 0.68], ["next", 0.5]]];
  const okC: DriveBaySlot[][] = [ok[2]!, ok[0]!, ok[1]!];
  const isCf = p.family === "cloudfoundry";
  const isK8s = p.family === "kubernetes";
  const shardZ = isCf ? 82 : isK8s ? 80 : 118;
  const tetherZ = isCf ? 52 : isK8s ? 46 : 90;
  const pos: readonly [number, number][] = [[56, -86], [-18, -12], [-92, 62]];

  if (isCf) {
    const vms: readonly [BladeTone, BladeTone][] = [["next", "accent"], ["cyan", "next"], ["next", "old"]];
    const rows = [okC[1]!, midB[1]!, ok[1]!];
    pos.forEach(([x, y], i) => {
      out.push(
        isoRack(ox, oy, x - 2, y, p, { w: 50, d: 34, h: 24, topAccent: i === 1 ? ART_STATUS.work : ART_STATUS.next, shelves: [rows[i]!] }),
        isoVmTile(ox, oy, x + 4, y + 8, 30, p, { size: 17, h: 8, tone: vms[i]![0], tetherZ: 24 }),
        isoVmTile(ox, oy, x + 26, y + 8, 30, p, { size: 17, h: 8, tone: vms[i]![1], tetherZ: 24 }),
      );
    });
  } else if (isK8s) {
    const pairs: readonly [DriveBaySlot[], DriveBaySlot[]][] = [[okC[0]!, okC[2]!], [midB[0]!, midB[1]!], [ok[0]!, ok[2]!]];
    pos.forEach(([x, y], i) => {
      out.push(
        isoRack(ox, oy, x, y, p, { w: 48, d: 30, h: 20, topAccent: ART_STATUS.next, shelves: [pairs[i]![0]] }),
        isoRack(ox, oy, x, y, p, { w: 48, d: 30, h: 20, z: 24, shadow: false, topAccent: i === 1 ? ART_STATUS.work : ART_STATUS.next, shelves: [pairs[i]![1]] }),
      );
    });
    out.push(isoTerminal(20, 14, 102, 58, p, [{ prompt: true, width: 62, color: p.accentSoft }, { width: 48, color: ART_STATUS.fail }, { width: 66, color: ART_STATUS.cyan }]));
  } else {
    [okC, midB, ok].forEach((shelves, i) =>
      out.push(isoRack(ox, oy, pos[i]![0], pos[i]![1], p, { w: 48, d: 30, h: 90, topAccent: i === 1 ? ART_STATUS.work : ART_STATUS.next, shelves })),
    );
  }

  const arcY = isCf || isK8s ? 116 : 82;
  const peakY = isCf || isK8s ? 72 : 38;
  out.push(
    isoFaultMarker(isCf ? 189 : 191, isCf ? 210 : isK8s ? 189 : 178, 8.8),
    ...pos.map(([x, y], i) => isoVmTile(ox, oy, x + 14, y + 5, shardZ, p, { size: 20, h: 11, tone: i === 1 ? "cyan" : "next", tetherZ, striped: true, syncing: i === 1, op: i === 1 ? 0.92 : 1 })),
    isoCheckBadge(92, arcY - 12, 6.5, ART_STATUS.next),
    isoCheckBadge(385, arcY - 12, 6.5, ART_STATUS.next),
    isoCable(`M126 ${arcY} Q174 ${peakY} 218 ${arcY - 5}`, { color: ART_STATUS.cyan, width: 2.5, glow: true }),
    isoCable(`M351 ${arcY} Q303 ${peakY} 259 ${arcY - 5}`, { color: ART_STATUS.cyan, width: 2.5, glow: true }),
    isoArrowHead(220, arcY - 3, 34, 6.8, ART_STATUS.cyan),
    isoArrowHead(257, arcY - 3, 146, 6.8, ART_STATUS.cyan),
    ...[[159, peakY + 23.5], [187, peakY + 22], [318, peakY + 23.5], [290, peakY + 22], [239, arcY + 28]].map(
      ([bx, by]) => `<circle cx="${bx}" cy="${by}" r="3.1" fill="#0b111d" stroke="${ART_STATUS.cyan}" stroke-width="1.8"/>`,
    ),
    `<g transform="translate(239 34)"><rect x="-31" y="-10" width="62" height="20" rx="10" fill="#0b111d" fill-opacity="0.88" stroke="${p.rackStroke}" stroke-opacity="0.7" stroke-width="1"/><circle cx="-18" cy="0" r="4.2" fill="${ART_STATUS.next}"/><circle cx="0" cy="0" r="4.6" fill="none" stroke="${ART_STATUS.cyan}" stroke-dasharray="3 2" stroke-width="1.6"/><circle cx="0" cy="0" r="1.9" fill="${ART_STATUS.work}"/><circle cx="18" cy="0" r="4.2" fill="${ART_STATUS.next}"/></g>`,
  );
  return { defs: bg.defs, body: bg.layer + out.join("") };
}

/** Scene 7: Operations (fallback when lesson.catalog is absent) — calm steady rack scene. */
function renderOperations(p: PlatformPalette, ids: BackdropIds, variant: "card" | "header") {
  const bg = renderBackdrop(ids, p, variant, [240, 140]);
  const ox = 240;
  const oy = 196;
  const out: string[] = [];

  if (p.family === "cloudfoundry") {
    out.push(
      isoHostWithVms(ox, oy, 22, -52, p, { w: 62, d: 48, hostTone: "next", vms: [{ tone: "accent" }, { tone: "next" }, { tone: "old" }, { tone: "next" }] }),
      isoHostWithVms(ox, oy, -76, 12, p, { w: 62, d: 48, hostTone: "accent", vms: [{ tone: "next" }, { tone: "old" }, { tone: "accent" }, { tone: "next" }] }),
      isoCable("M188 188 Q240 204 292 164", { color: p.accentSoft, width: 2, glow: true, op: 0.78 }),
    );
  } else if (p.family === "kubernetes") {
    out.push(
      serverStack(ox, oy, 36, -54, p, ["next", "old", "next"]),
      serverStack(ox, oy, -26, 8, p, ["old", "next", "accent"]),
      isoTerminal(44, 42, 136, 82, p, [
        { prompt: true, width: 88, color: p.accentSoft },
        { width: 72, color: ART_STATUS.next },
        { width: 60, color: ART_STATUS.old },
        { prompt: true, width: 54, color: ART_STATUS.next },
      ]),
      isoCable("M180 94 Q218 102 238 124", { color: p.accentSoft, width: 1.6, dashed: true, op: 0.7 }),
    );
  } else if (p.family === "openshift") {
    out.push(
      isoRack(ox, oy, 38, -66, p, { h: 94, slots: [{ tone: "next" }, { tone: "old" }, { tone: "next" }, { tone: "next" }] }),
      isoRack(ox, oy, -18, -12, p, { h: 98, slots: [{ tone: "old" }, { tone: "next" }, { tone: "accent" }, { tone: "next" }] }),
      isoRack(ox, oy, -74, 42, p, { h: 94, slots: [{ tone: "next" }, { tone: "next" }, { tone: "old" }, { tone: "next" }] }),
      isoCable("M148 216 Q240 238 336 186", { color: p.accent, width: 1.8, op: 0.58 }),
    );
  } else {
    out.push(
      isoRack(ox, oy, 22, -48, p, { w: 46, d: 36, h: 96, slots: [{ tone: "old" }, { tone: "next" }, { tone: "next" }, { tone: "accent" }] }),
      isoRack(ox, oy, -62, 18, p, { w: 46, d: 36, h: 96, slots: [{ tone: "next" }, { tone: "old" }, { tone: "next" }, { tone: "next" }] }),
      isoCable("M164 212 Q240 232 316 186", { color: p.accent, width: 1.8, op: 0.58 }),
    );
  }

  return { defs: bg.defs, body: bg.layer + out.join("") };
}

export function composeSceneSvg(input: SceneRenderInput, className?: string): string {
  const ids = makeIds(input.idPrefix);
  let res: { defs: string; body: string };
  switch (input.activity) {
    case "upgrade":
      res = renderUpgrade(input.palette, ids, input.variant);
      break;
    case "disaster-recovery":
      res = renderDisasterRecovery(input.palette, ids, input.variant);
      break;
    case "certificates":
      res = renderCertificates(input.palette, ids, input.variant);
      break;
    case "virtualization":
      res = renderVirtualization(input.palette, ids, input.variant);
      break;
    case "networking":
      res = renderNetworking(input.palette, ids, input.variant);
      break;
    case "storage":
      res = renderStorage(input.palette, ids, input.variant);
      break;
    case "self-healing": // TODO(lesson 9 artist): its own motif; generic rack scene until then
    case "operations":
      res = renderOperations(input.palette, ids, input.variant);
      break;
  }
  const cls = className ? ` class="${className}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ART_VIEW_W} ${ART_VIEW_H}" preserveAspectRatio="xMidYMid slice" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"${cls}><defs>${res.defs}</defs>${res.body}</svg>`;
}
