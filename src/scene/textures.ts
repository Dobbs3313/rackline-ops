import * as THREE from "three";
import {
  STATUS_COLORS,
  type FormFactor,
  type NodeLifecycle,
  type NodePressureCondition,
  type PowerState,
  type QosClass,
} from "../core/contracts";
import type { DatastoreMemberBadgeInfo } from "./layout";
import {
  TRUST_COLORS,
  type NodeTrustBadgeInfo,
  type TrustReasonLabelPlacement,
} from "./trust";
import {
  VIRT_COLORS,
  classifyMigrationPhase,
  formatDowntimeDuration,
  formatMigrationPhaseShort,
  type GuestVmTileVisualState,
} from "./virt";
import {
  NETWORK_COLORS,
  type ResolvedNetworkDevice,
  type TimerStripTone,
  type ZoneModeBannerInfo,
} from "./network";
import {
  STORAGE_COLORS,
  type DrainBlockLockInfo,
  type RackStorageSummary,
  type ResolvedDiskBay,
  type StorageCopyHealth,
} from "./storage";
import {
  HEADROOM_USED_THRESHOLD,
  SELF_HEAL_COLORS,
  formatSimDuration,
  type CrashedPodBadgeInfo,
  type LayerStripTone,
  type RackAzCapacitySummary,
  type ResolvedHostVisualState,
  type SelfHealBannerVisual,
  type TwoLayerStripState,
  type VmSelfHealPlateInfo,
} from "./selfHeal";
import {
  CAPACITY_COLORS,
  type EvictedPileBadgeInfo,
  type HpaGaugeInfo,
  type OomPodBadgeInfo,
  type PendingPodChipInfo,
  type ResourceBarMetric,
  type ServerCapacityBarsInfo,
} from "./capacity";

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  anisotropy: number,
  repeat = false,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.max(1, anisotropy);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  tex.needsUpdate = true;
  return tex;
}

export function createFloorTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(512, 512);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#090e16";
  ctx.fillRect(0, 0, 512, 512);

  const tiles = 4;
  const tileSize = 512 / tiles;
  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      const x = tx * tileSize;
      const y = ty * tileSize;

      ctx.fillStyle = (tx + ty) % 2 === 0 ? "#0e1522" : "#0c121d";
      ctx.fillRect(x + 2, y + 2, tileSize - 4, tileSize - 4);

      ctx.strokeStyle = "#1b2638";
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, tileSize - 2, tileSize - 2);

      if ((tx + ty) % 2 === 0) {
        ctx.fillStyle = "#162133";
        for (let py = 24; py <= tileSize - 24; py += 16) {
          for (let px = 24; px <= tileSize - 24; px += 16) {
            ctx.fillRect(x + px - 1, y + py - 1, 3, 3);
          }
        }
      }

      ctx.fillStyle = "#243248";
      const inset = 9;
      ctx.fillRect(x + inset, y + inset, 3, 3);
      ctx.fillRect(x + tileSize - inset - 3, y + inset, 3, 3);
      ctx.fillRect(x + inset, y + tileSize - inset - 3, 3, 3);
      ctx.fillRect(x + tileSize - inset - 3, y + tileSize - inset - 3, 3, 3);
    }
  }

  const tex = finalizeTexture(canvas, anisotropy, true);
  tex.repeat.set(14, 10);
  return tex;
}

export function createRackRailTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(64, 512);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#151b26";
  ctx.fillRect(0, 0, 64, 512);

  ctx.fillStyle = "#222b3a";
  ctx.fillRect(46, 0, 12, 512);

  const step = 512 / 42;
  for (let i = 0; i < 42; i++) {
    const y = i * step;
    ctx.fillStyle = i % 5 === 0 ? "#475569" : "#2b3648";
    ctx.fillRect(8, y + 2, 22, 2);
    ctx.fillStyle = "#0b0f17";
    ctx.fillRect(49, y + 2, 5, 3);
  }

  return finalizeTexture(canvas, anisotropy);
}

export function createBlankingPanelTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(512, 128);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#111824";
  ctx.fillRect(0, 0, 512, 128);

  // Top & bottom subtle panel edges
  ctx.fillStyle = "#1d2738";
  ctx.fillRect(0, 0, 512, 4);
  ctx.fillStyle = "#0a0e15";
  ctx.fillRect(0, 124, 512, 4);

  // Subtle horizontal ventilated blanking louver channels
  ctx.fillStyle = "#0b1019";
  for (let y = 18; y <= 106; y += 22) {
    roundRect(ctx, 36, y, 440, 10, 4);
    ctx.fill();
  }

  // Left and right rack-ear fastener rivets
  ctx.fillStyle = "#293548";
  for (const x of [16, 496]) {
    for (const y of [24, 64, 104]) {
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return finalizeTexture(canvas, anisotropy);
}

export function createRackHeaderTexture(
  label: string,
  accentHex: string,
  anisotropy: number,
  zone?: string,
): THREE.CanvasTexture {
  const canvas = makeCanvas(512, 112);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#0f1520";
  ctx.fillRect(0, 0, 512, 112);

  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, 512, 12);

  ctx.strokeStyle = "#2b3950";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 12, 508, 98);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "800 60px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textBaseline = "middle";

  if (zone && zone.trim()) {
    ctx.textAlign = "left";
    ctx.fillText(label.toUpperCase(), 24, 64, 310);

    // High-contrast availability zone pill on the right (keeps exact zone casing like "z1")
    const pillX = 352;
    const pillY = 22;
    const pillW = 140;
    const pillH = 74;
    ctx.fillStyle = "#16263b";
    roundRect(ctx, pillX, pillY, pillW, pillH, 14);
    ctx.fill();
    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = "#e0f2fe";
    ctx.font = "800 50px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(zone.trim(), pillX + pillW * 0.5, pillY + pillH * 0.5 + 2, pillW - 20);
  } else {
    ctx.textAlign = "center";
    ctx.fillText(label.toUpperCase(), 256, 64, 470);
  }

  return finalizeTexture(canvas, anisotropy);
}

export function createServerFrontTexture(
  formFactor: FormFactor,
  anisotropy: number,
): THREE.CanvasTexture {
  const is2U = formFactor === "2U";
  const width = 1024;
  const height = is2U ? 256 : 128;
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext("2d")!;

  // Base gunmetal face
  ctx.fillStyle = "#18202d";
  ctx.fillRect(0, 0, width, height);

  // Top and bottom bevel lines
  ctx.fillStyle = "#334155";
  ctx.fillRect(0, 0, width, 4);
  ctx.fillStyle = "#0b0f17";
  ctx.fillRect(0, height - 4, width, 4);

  // Left section (16..370): SFF Hot-swap Drive Bays (3 cols x 1 or 2 rows)
  const bayCols = 3;
  const bayRows = is2U ? 2 : 1;
  const startX = 16;
  const endX = 368;
  const gapX = 10;
  const gapY = 12;
  const padY = 14;
  const bayW = (endX - startX - gapX * (bayCols - 1)) / bayCols;
  const bayH = (height - padY * 2 - gapY * (bayRows - 1)) / bayRows;

  for (let row = 0; row < bayRows; row++) {
    for (let col = 0; col < bayCols; col++) {
      const bx = startX + col * (bayW + gapX);
      const by = padY + row * (bayH + gapY);

      ctx.fillStyle = "#202b3c";
      roundRect(ctx, bx, by, bayW, bayH, 6);
      ctx.fill();

      ctx.strokeStyle = "#3b4c63";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Drive vent grille lines
      ctx.fillStyle = "#0d121c";
      const ventX = bx + 10;
      const ventW = bayW - 34;
      for (let vy = by + 16; vy < by + bayH - 14; vy += 11) {
        ctx.fillRect(ventX, vy, ventW, 5);
      }

      // Metallic release latch on right side of bay
      ctx.fillStyle = "#52637a";
      roundRect(ctx, bx + bayW - 18, by + 10, 10, bayH - 20, 3);
      ctx.fill();
    }
  }

  // Center-right section (382..958): Recessed bay for enlarged nameplate & version badge
  ctx.fillStyle = "#0c111a";
  roundRect(ctx, 382, 8, 576, height - 16, 8);
  ctx.fill();
  ctx.strokeStyle = "#29364a";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Right ear (968..1014): Recessed housing for Health + Identify LEDs
  ctx.fillStyle = "#101622";
  roundRect(ctx, 968, 10, 44, height - 20, 6);
  ctx.fill();
  ctx.strokeStyle = "#2f3d52";
  ctx.lineWidth = 2;
  ctx.stroke();

  return finalizeTexture(canvas, anisotropy);
}

export interface DynamicCanvasTexture {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
}

export function createNodePlateTexture(
  formFactor: FormFactor,
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = formFactor === "1U" ? makeCanvas(1024, 144) : makeCanvas(768, 216);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawNodePlate(
  target: DynamicCanvasTexture,
  name: string,
  version: string,
  isNewVersion: boolean,
  lifecycle: NodeLifecycle,
  power: PowerState = "on",
  readyCondition?: "True" | "False" | "Unknown",
  joined?: boolean,
  joiningNotReadyAmber = false,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;
  const is1U = h <= 160;

  ctx.clearRect(0, 0, w, h);

  // Spare unjoined server (e.g. worker-6 before `kubeadm join`): dark "not joined" nameplate
  if (joined === false) {
    ctx.fillStyle = CAPACITY_COLORS.unjoinedBg;
    roundRect(ctx, 2, 2, w - 4, h - 4, is1U ? 14 : 18);
    ctx.fill();

    ctx.strokeStyle = CAPACITY_COLORS.unjoinedBorder;
    ctx.lineWidth = 4;
    ctx.stroke();

    const splitX = is1U ? Math.round(w * 0.43) : Math.round(w * 0.455);
    const nameFontPx = is1U ? 84 : 104;
    ctx.fillStyle = CAPACITY_COLORS.unjoinedText;
    ctx.font = `800 ${nameFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(name, is1U ? 18 : 16, h * 0.52, splitX - 24);

    const badgeX = splitX + 4;
    const badgeY = is1U ? 10 : 12;
    const badgeW = w - badgeX - (is1U ? 10 : 12);
    const badgeH = h - badgeY * 2;

    ctx.fillStyle = "#161d29";
    roundRect(ctx, badgeX, badgeY, badgeW, badgeH, is1U ? 12 : 16);
    ctx.fill();
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cx = badgeX + badgeW * 0.5;
    if (is1U) {
      ctx.font = "800 58px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText("not joined", cx, h * 0.52, badgeW - 20);
    } else {
      ctx.font = "800 72px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText("not joined", cx, badgeY + badgeH * 0.38, badgeW - 20);
      ctx.fillStyle = "#64748b";
      ctx.font = "700 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText("SPARE SERVER", cx, badgeY + badgeH * 0.78, badgeW - 20);
    }

    texture.needsUpdate = true;
    return;
  }

  // Newly-joined server waiting for CNI -> amber NotReady nameplate
  if (joiningNotReadyAmber && lifecycle === "not-ready") {
    ctx.fillStyle = "#261805";
    roundRect(ctx, 2, 2, w - 4, h - 4, is1U ? 14 : 18);
    ctx.fill();

    ctx.strokeStyle = STATUS_COLORS.working;
    ctx.lineWidth = 5;
    ctx.stroke();

    const splitX = is1U ? Math.round(w * 0.43) : Math.round(w * 0.455);
    const nameFontPx = is1U ? 86 : 108;
    ctx.fillStyle = "#fef3c7";
    ctx.font = `800 ${nameFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(name, is1U ? 18 : 16, h * 0.52, splitX - 24);

    const badgeX = splitX + 4;
    const badgeY = is1U ? 10 : 12;
    const badgeW = w - badgeX - (is1U ? 10 : 12);
    const badgeH = h - badgeY * 2;

    ctx.fillStyle = "#78350f";
    roundRect(ctx, badgeX, badgeY, badgeW, badgeH, is1U ? 12 : 16);
    ctx.fill();
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = "#fef3c7";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cx = badgeX + badgeW * 0.5;
    if (is1U) {
      ctx.font = "900 62px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText("NotReady", cx, h * 0.52, badgeW - 20);
    } else {
      ctx.font = "900 76px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText("NotReady", cx, badgeY + badgeH * 0.36, badgeW - 20);
      ctx.fillStyle = "#fde68a";
      ctx.font = "800 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText("waiting for CNI", cx, badgeY + badgeH * 0.77, badgeW - 20);
    }

    texture.needsUpdate = true;
    return;
  }

  const isFailed = lifecycle === "failed" || power === "faulted";
  const isOff = lifecycle === "rebooting" || power === "off";
  const isUnhealthyReady = readyCondition === "Unknown" || readyCondition === "False";

  // Plate background
  ctx.fillStyle = isFailed
    ? "#290b0f"
    : isUnhealthyReady
      ? "#24110b"
      : isOff
        ? "#090c12"
        : "#0e1624";
  roundRect(ctx, 2, 2, w - 4, h - 4, is1U ? 14 : 18);
  ctx.fill();

  ctx.strokeStyle = isFailed
    ? STATUS_COLORS.failed
    : isUnhealthyReady
      ? "#f97316"
      : isNewVersion
        ? STATUS_COLORS.newVersion
        : "#475569";
  ctx.lineWidth = 4;
  ctx.stroke();

  // Node name on left half
  const splitX = is1U ? Math.round(w * 0.43) : Math.round(w * 0.455);
  const nameFontPx = is1U ? 86 : 108;
  ctx.fillStyle = isOff ? "#94a3b8" : "#ffffff";
  ctx.font = `800 ${nameFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(name, is1U ? 18 : 16, h * 0.52, splitX - 24);

  // Version / Ready-condition badge pill on right half
  const badgeX = splitX + 4;
  const badgeY = is1U ? 10 : 12;
  const badgeW = w - badgeX - (is1U ? 10 : 12);
  const badgeH = h - badgeY * 2;

  if (isUnhealthyReady) {
    ctx.fillStyle = readyCondition === "Unknown" ? "#7c2d12" : "#7f1d1d";
    roundRect(ctx, badgeX, badgeY, badgeW, badgeH, is1U ? 12 : 16);
    ctx.fill();
    ctx.strokeStyle = readyCondition === "Unknown" ? "#fb923c" : STATUS_COLORS.failed;
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = "#fff7ed";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cx = badgeX + badgeW * 0.5;
    if (is1U) {
      ctx.font = "800 50px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText(`NotReady · Ready=${readyCondition}`, cx, h * 0.52, badgeW - 20);
    } else {
      ctx.font = "900 72px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText("NotReady", cx, badgeY + badgeH * 0.34, badgeW - 20);
      ctx.fillStyle = "#fed7aa";
      ctx.font = "800 50px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillText(`Ready=${readyCondition}`, cx, badgeY + badgeH * 0.76, badgeW - 20);
    }

    texture.needsUpdate = true;
    return;
  }

  const badgeColor = isNewVersion
    ? STATUS_COLORS.newVersion
    : STATUS_COLORS.oldVersion;

  ctx.fillStyle = isOff ? "#1f2937" : badgeColor;
  roundRect(ctx, badgeX, badgeY, badgeW, badgeH, is1U ? 12 : 16);
  ctx.fill();

  // Draw crisp checkmark badge on the left edge of the pill when on new version
  const checkReserve = isNewVersion ? (is1U ? 42 : 52) : 0;
  if (isNewVersion) {
    const cx = badgeX + (is1U ? 24 : 26);
    const cy = h * 0.5;
    const s = is1U ? 14 : 14;
    ctx.strokeStyle = isOff ? "#94a3b8" : "#04110b";
    ctx.lineWidth = is1U ? 8 : 8.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(cx - s, cy + 1);
    ctx.lineTo(cx - s * 0.2, cy + s * 0.78);
    ctx.lineTo(cx + s * 0.95, cy - s * 0.78);
    ctx.stroke();
  }

  const verFontPx = is1U ? 82 : 96;
  ctx.fillStyle = isOff ? "#cbd5e1" : "#040a14";
  ctx.font = `800 ${verFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const textCenterX = badgeX + checkReserve + (badgeW - checkReserve) * 0.5;
  ctx.fillText(version, textCenterX, h * 0.52, badgeW - checkReserve - 16);

  texture.needsUpdate = true;
}

export function createCordonTagTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(512, 96);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#1c1506";
  roundRect(ctx, 3, 3, 506, 90, 14);
  ctx.fill();

  ctx.strokeStyle = STATUS_COLORS.cordoned;
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.fillStyle = STATUS_COLORS.cordoned;
  ctx.beginPath();
  ctx.moveTo(46, 20);
  ctx.lineTo(74, 72);
  ctx.lineTo(18, 72);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#1c1506";
  ctx.font = "900 36px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("!", 46, 53);

  ctx.fillStyle = "#fde68a";
  ctx.font = "800 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("SchedulingDisabled", 92, 50, 404);

  return finalizeTexture(canvas, anisotropy);
}

export function createHazardStripeTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(256, 64);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#1c1506";
  ctx.fillRect(0, 0, 256, 64);

  ctx.fillStyle = STATUS_COLORS.cordoned;
  for (let x = -64; x < 320; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 64);
    ctx.lineTo(x + 16, 64);
    ctx.lineTo(x + 48, 0);
    ctx.lineTo(x + 32, 0);
    ctx.closePath();
    ctx.fill();
  }

  const tex = finalizeTexture(canvas, anisotropy, true);
  tex.repeat.set(6, 1);
  return tex;
}

export function createFaultBadgeTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(320, 112);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#29090d";
  roundRect(ctx, 4, 4, 312, 104, 16);
  ctx.fill();

  ctx.strokeStyle = STATUS_COLORS.failed;
  ctx.lineWidth = 7;
  ctx.stroke();

  ctx.fillStyle = STATUS_COLORS.failed;
  ctx.beginPath();
  const cx = 56;
  const cy = 56;
  const r = 34;
  for (let i = 0; i < 8; i++) {
    const angle = (Math.PI / 8) + (i * Math.PI) / 4;
    const px = cx + Math.cos(angle) * r;
    const py = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.font = "900 46px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("!", cx, cy + 2);

  ctx.fillStyle = "#fecaca";
  ctx.font = "900 48px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("FAULT", 106, 58, 196);

  return finalizeTexture(canvas, anisotropy);
}

export function createStatusTagTexture(
  label: string,
  bgColor: string,
  borderColor: string,
  textColor: string,
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = makeCanvas(320, 80);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = bgColor;
  roundRect(ctx, 3, 3, 314, 74, 12);
  ctx.fill();

  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 5;
  ctx.stroke();

  ctx.fillStyle = textColor;
  ctx.font = "800 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, 160, 42, 286);

  return finalizeTexture(canvas, anisotropy);
}

export function drawHostPlate(
  target: DynamicCanvasTexture,
  name: string,
  zone?: string,
  vmCount = 0,
  isFaulted = false,
  hostVisual?: ResolvedHostVisualState | null,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;
  const is1U = h <= 160;

  ctx.clearRect(0, 0, w, h);

  const effectiveDead = hostVisual ? hostVisual.isDead : isFaulted;
  const effectiveHa = Boolean(hostVisual?.isHaRestarting);
  const effectiveRemoved = Boolean(hostVisual?.isRemoved);

  ctx.fillStyle = effectiveRemoved
    ? "#111622"
    : effectiveDead
      ? hostVisual?.power === "off"
        ? "#0c0f16"
        : "#290b0f"
      : effectiveHa
        ? "#082032"
        : "#0e1624";
  roundRect(ctx, 2, 2, w - 4, h - 4, is1U ? 14 : 18);
  ctx.fill();

  ctx.strokeStyle = effectiveRemoved
    ? "#64748b"
    : effectiveDead
      ? STATUS_COLORS.failed
      : effectiveHa
        ? SELF_HEAL_COLORS.haHopBeam
        : "#38bdf8";
  ctx.lineWidth = effectiveDead || effectiveHa ? 5 : 4;
  ctx.stroke();

  const splitX = is1U ? Math.round(w * 0.48) : Math.round(w * 0.50);
  const nameFontPx = is1U ? 86 : 108;
  ctx.fillStyle = effectiveDead || effectiveRemoved ? "#cbd5e1" : "#ffffff";
  ctx.font = `800 ${nameFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(name, is1U ? 18 : 16, h * 0.52, splitX - 24);

  const badgeX = splitX + 4;
  const badgeY = is1U ? 10 : 12;
  const badgeW = w - badgeX - (is1U ? 10 : 12);
  const badgeH = h - badgeY * 2;

  ctx.fillStyle = effectiveRemoved
    ? "#1e293b"
    : effectiveDead
      ? "#450a0a"
      : effectiveHa
        ? "#0c4a6e"
        : "#15263d";
  roundRect(ctx, badgeX, badgeY, badgeW, badgeH, is1U ? 12 : 16);
  ctx.fill();

  ctx.strokeStyle = effectiveRemoved
    ? "#64748b"
    : effectiveDead
      ? STATUS_COLORS.failed
      : effectiveHa
        ? "#7dd3fc"
        : "#38bdf8";
  ctx.lineWidth = 3;
  ctx.stroke();

  const label =
    hostVisual && hostVisual.statusTag
      ? effectiveDead && !effectiveRemoved
        ? `✕ ${hostVisual.statusTag}`
        : hostVisual.statusTag
      : zone
        ? `HOST · ${zone}`
        : vmCount > 0
          ? `HOST · ${vmCount} VMs`
          : "HOST";
  const tagFontPx = is1U ? 66 : 74;
  ctx.fillStyle = effectiveRemoved
    ? "#cbd5e1"
    : effectiveDead
      ? "#fecaca"
      : effectiveHa
        ? "#e0f2fe"
        : "#bae6fd";
  ctx.font = `800 ${tagFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, badgeX + badgeW * 0.5, h * 0.52, badgeW - 20);

  texture.needsUpdate = true;
}

export function createVmBlockTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(768, 256);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawVmBlockPlate(
  target: DynamicCanvasTexture,
  name: string,
  version: string,
  isNewVersion: boolean,
  lifecycle: NodeLifecycle,
  isFailed = false,
  compactForTrust = false,
  selfHealInfo?: VmSelfHealPlateInfo | null,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  if (selfHealInfo && !compactForTrust) {
    drawSelfHealVmBlockPlate(
      ctx,
      w,
      h,
      name,
      version,
      isNewVersion,
      lifecycle,
      selfHealInfo,
    );
    texture.needsUpdate = true;
    return;
  }

  const isDimmed = lifecycle === "stopping" || lifecycle === "recreating";
  const isWorking =
    !isFailed &&
    lifecycle !== "ready" &&
    lifecycle !== "failed";

  ctx.fillStyle = isFailed ? "#2c0b10" : isDimmed ? "#0b111c" : "#101929";
  roundRect(ctx, 4, 4, w - 8, h - 8, 20);
  ctx.fill();

  ctx.strokeStyle = isFailed
    ? STATUS_COLORS.failed
    : isWorking
      ? STATUS_COLORS.working
      : isNewVersion
        ? STATUS_COLORS.newVersion
        : "#475569";
  ctx.lineWidth = 10;
  ctx.stroke();

  // Top band: full VM instance name sized for >= 14px tall glyphs in 1080p room view
  const nameFontPx = compactForTrust
    ? name.length > 24
      ? 112
      : name.length > 16
        ? 122
        : 132
    : name.length > 26
      ? 142
      : name.length > 18
        ? 150
        : 158;
  ctx.fillStyle = isFailed ? "#fee2e2" : isDimmed ? "#cbd5e1" : "#ffffff";
  ctx.font = `800 ${nameFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(name, w * 0.5, compactForTrust ? 68 : 78, w - 28);

  if (compactForTrust) {
    // Bottom band reserved for the dedicated 3D Trust Badge overlay mesh so
    // VM trust state and leaf signer stay crisp without overlapping version text.
    texture.needsUpdate = true;
    return;
  }

  // Bottom band: high-contrast version badge pill (old/new colors)
  const pillX = 20;
  const pillY = 154;
  const pillW = w - 40;
  const pillH = 86;
  const badgeColor = isFailed
    ? "#7f1d1d"
    : isDimmed
      ? "#1e293b"
      : isNewVersion
        ? STATUS_COLORS.newVersion
        : STATUS_COLORS.oldVersion;

  ctx.fillStyle = badgeColor;
  roundRect(ctx, pillX, pillY, pillW, pillH, 14);
  ctx.fill();

  const checkReserve = isNewVersion && !isFailed && !isDimmed ? 64 : 0;
  if (checkReserve > 0) {
    const cx = pillX + 38;
    const cy = pillY + pillH * 0.5;
    const s = 15;
    ctx.strokeStyle = "#04110b";
    ctx.lineWidth = 10;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(cx - s, cy + 1);
    ctx.lineTo(cx - s * 0.2, cy + s * 0.78);
    ctx.lineTo(cx + s * 0.95, cy - s * 0.78);
    ctx.stroke();
  }

  const verFontPx = version.length > 10 ? 74 : 84;
  ctx.fillStyle = isFailed ? "#fecaca" : isDimmed ? "#cbd5e1" : "#040a14";
  ctx.font = `800 ${verFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const textCenterX = pillX + checkReserve + (pillW - checkReserve) * 0.5;
  ctx.fillText(version, textCenterX, pillY + pillH * 0.53, pillW - checkReserve - 24);

  texture.needsUpdate = true;
}

export function createFollowMarkerTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(600, 128);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawFollowMarkerTag(
  target: DynamicCanvasTexture,
  stepText: string,
  tone: "working" | "failed" | "info" | "focus",
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const isFocus = tone === "focus";
  const bg =
    tone === "failed"
      ? "#380a11"
      : isFocus
        ? "#061a2b"
        : tone === "info"
          ? "#0c1f38"
          : "#241904";
  const border =
    tone === "failed"
      ? STATUS_COLORS.failed
      : isFocus
        ? "#38bdf8"
        : tone === "info"
          ? "#38bdf8"
          : STATUS_COLORS.working;
  const fg =
    tone === "failed"
      ? "#fee2e2"
      : isFocus
        ? "#f0f9ff"
        : tone === "info"
          ? "#e0f2fe"
          : "#fef08a";

  const boxH = 98;
  ctx.fillStyle = bg;
  roundRect(ctx, 6, 4, w - 12, boxH, 18);
  ctx.fill();

  ctx.strokeStyle = border;
  ctx.lineWidth = isFocus ? 8 : 7;
  ctx.stroke();

  // Downward pointer arrow so the floating step label clearly points to the active host/VM
  ctx.fillStyle = border;
  ctx.beginPath();
  ctx.moveTo(w * 0.5 - 18, boxH + 4);
  ctx.lineTo(w * 0.5 + 18, boxH + 4);
  ctx.lineTo(w * 0.5, h - 2);
  ctx.closePath();
  ctx.fill();

  if (isFocus) {
    // Crisp terminal prompt pill ">_" on the left for active-focus host sessions
    ctx.fillStyle = "#0c4a6e";
    roundRect(ctx, 20, 16, 74, 74, 12);
    ctx.fill();
    ctx.strokeStyle = "#7dd3fc";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#7dd3fc";
    ctx.font = "900 40px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(">_", 57, 55);

    ctx.fillStyle = fg;
    ctx.font = "800 46px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(stepText, 104 + (w - 124) * 0.5, 4 + boxH * 0.52, w - 128);
  } else {
    // Bright beacon dot on the left
    ctx.fillStyle = border;
    ctx.beginPath();
    ctx.arc(40, 4 + boxH * 0.5, 13, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = fg;
    ctx.font = "800 50px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(stepText, w * 0.5 + 14, 4 + boxH * 0.52, w - 96);
  }

  texture.needsUpdate = true;
}

export function createVmActivityTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(512, 88);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawVmActivityTag(
  target: DynamicCanvasTexture,
  text: string,
  tone: "working" | "failed" | "info" | "steady",
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const bg =
    tone === "failed"
      ? "#2d090e"
      : tone === "info"
        ? "#0f1c2e"
        : tone === "steady"
          ? "#0b111c"
          : "#1f1706";
  const border =
    tone === "failed"
      ? STATUS_COLORS.failed
      : tone === "info"
        ? "#60a5fa"
        : tone === "steady"
          ? "#334155"
          : STATUS_COLORS.working;
  const fg =
    tone === "failed"
      ? "#fecaca"
      : tone === "info"
        ? "#dbeafe"
        : tone === "steady"
          ? "#94a3b8"
          : "#fef08a";

  ctx.fillStyle = bg;
  roundRect(ctx, 3, 3, w - 6, h - 6, 14);
  ctx.fill();

  ctx.strokeStyle = border;
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.fillStyle = fg;
  ctx.font = "800 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w * 0.5, h * 0.52, w - 28);

  texture.needsUpdate = true;
}

export function createPendingSignTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(512, 192);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawPendingSign(
  target: DynamicCanvasTexture,
  pendingCount: number,
  reason?: string,
  unitLabel?: string,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;
  const active = pendingCount > 0;
  const hasReason = Boolean(active && reason && reason.trim());

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = active ? "#1a1408" : "#0e1522";
  roundRect(ctx, 4, 4, w - 8, h - 8, 18);
  ctx.fill();

  ctx.strokeStyle = hasReason
    ? STATUS_COLORS.failed
    : active
      ? STATUS_COLORS.cordoned
      : "#334155";
  ctx.lineWidth = 6;
  ctx.stroke();

  const headerY = hasReason ? 52 : 72;
  ctx.strokeStyle = active ? STATUS_COLORS.cordoned : "#64748b";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(68, headerY, 24, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(68, headerY - 14);
  ctx.lineTo(68, headerY + 2);
  ctx.lineTo(80, headerY + 10);
  ctx.stroke();

  ctx.fillStyle = active ? "#fef3c7" : "#cbd5e1";
  ctx.font = `800 ${hasReason ? 52 : 62}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("PENDING", 110, headerY, 372);

  const unitWord = unitLabel?.trim()
    ? unitLabel.trim().toUpperCase()
    : "POD";
  const pluralUnit = pendingCount === 1 ? unitWord : `${unitWord}S`;
  const subtitle = unitLabel?.trim()
    ? `${pendingCount} ${pluralUnit} PENDING`
    : pendingCount === 1
      ? "1 POD UNSCHEDULED"
      : `${pendingCount} PODS UNSCHEDULED`;

  if (hasReason && reason) {
    ctx.fillStyle = STATUS_COLORS.cordoned;
    roundRect(ctx, 24, 88, w - 48, 42, 10);
    ctx.fill();

    ctx.fillStyle = "#0d0902";
    ctx.font = "800 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(subtitle, w * 0.5, 110, w - 70);

    ctx.fillStyle = "#450a0a";
    roundRect(ctx, 24, 138, w - 48, 40, 8);
    ctx.fill();
    ctx.strokeStyle = STATUS_COLORS.failed;
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#fecaca";
    ctx.font = "700 24px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(reason.trim(), w * 0.5, 159, w - 68);
  } else {
    const pillColor = active ? STATUS_COLORS.cordoned : "#1e293b";
    const textColor = active ? "#0d0902" : "#cbd5e1";
    ctx.fillStyle = pillColor;
    roundRect(ctx, 26, 120, w - 52, 50, 10);
    ctx.fill();

    ctx.fillStyle = textColor;
    ctx.font = "800 34px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(subtitle, w * 0.5, 146, w - 76);
  }

  texture.needsUpdate = true;
}

export function createPodTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#f4f7fb";
  ctx.fillRect(0, 0, 128, 128);

  // Crisp slate outer border keeps pale workload colors (yellow/sky) sharp on bright rooms too
  ctx.strokeStyle = "#3b4b60";
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 118, 118);

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, 100, 100);

  return finalizeTexture(canvas, anisotropy);
}

export function createDatastoreBadgeTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(768, 96);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawDatastoreBadge(
  target: DynamicCanvasTexture,
  info: DatastoreMemberBadgeInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const isLeader = info.status === "leader";
  const isHealthy = info.status === "healthy";
  const isUnhealthy = info.status === "unhealthy";
  const isRemoved = info.status === "removed";

  // Background fill
  ctx.fillStyle = isLeader
    ? "#1d1404"
    : isHealthy
      ? "#071c15"
      : isUnhealthy
        ? "#2a090e"
        : "#0d121b";
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();

  // Outer border (dashed when removed)
  ctx.save();
  ctx.strokeStyle = info.accentHex;
  ctx.lineWidth = isLeader || isUnhealthy ? 7 : 6;
  if (isRemoved) {
    ctx.setLineDash([14, 10]);
  }
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.stroke();
  ctx.restore();

  // Left emblem (always paired with text for color-blind safety)
  const iconCx = 48;
  const iconCy = h * 0.5;
  if (isLeader) {
    // Crisp 5-point gold crown/star emblem + active green dot
    drawStar(ctx, iconCx, iconCy, 5, 28, 13, "#fbbf24", "#fef08a");
    ctx.fillStyle = STATUS_COLORS.newVersion;
    ctx.beginPath();
    ctx.arc(iconCx + 24, iconCy + 20, 8, 0, Math.PI * 2);
    ctx.fill();
  } else if (isHealthy) {
    ctx.fillStyle = STATUS_COLORS.newVersion;
    ctx.beginPath();
    ctx.arc(iconCx, iconCy, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#04110b";
    ctx.lineWidth = 7;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(iconCx - 11, iconCy + 1);
    ctx.lineTo(iconCx - 3, iconCy + 9);
    ctx.lineTo(iconCx + 12, iconCy - 9);
    ctx.stroke();
  } else if (isUnhealthy) {
    ctx.fillStyle = STATUS_COLORS.failed;
    ctx.beginPath();
    ctx.moveTo(iconCx, iconCy - 25);
    ctx.lineTo(iconCx + 26, iconCy + 21);
    ctx.lineTo(iconCx - 26, iconCy + 21);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", iconCx, iconCy + 6);
  } else {
    ctx.strokeStyle = "#64748b";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(iconCx, iconCy, 22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(iconCx - 12, iconCy - 12);
    ctx.lineTo(iconCx + 12, iconCy + 12);
    ctx.moveTo(iconCx + 12, iconCy - 12);
    ctx.lineTo(iconCx - 12, iconCy + 12);
    ctx.stroke();
  }

  // Datastore kind text (e.g. "ETCD")
  const kindLabel = info.kind.toUpperCase();
  ctx.fillStyle = isRemoved ? "#94a3b8" : isUnhealthy ? "#fee2e2" : "#f8fafc";
  ctx.font = "800 50px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(kindLabel, 92, h * 0.52, 230);

  if (isRemoved) {
    // Subtle strikethrough across datastore kind text
    const metrics = ctx.measureText(kindLabel);
    const strikeW = Math.min(metrics.width, 230);
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(90, h * 0.5);
    ctx.lineTo(94 + strikeW, h * 0.5);
    ctx.stroke();
  }

  // Right status pill
  const pillX = 342;
  const pillY = 12;
  const pillW = w - pillX - 14;
  const pillH = h - 24;

  ctx.fillStyle = isLeader
    ? "#f59e0b"
    : isHealthy
      ? "#113b2c"
      : isUnhealthy
        ? STATUS_COLORS.failed
        : "#1e293b";
  roundRect(ctx, pillX, pillY, pillW, pillH, 12);
  ctx.fill();

  if (isHealthy) {
    ctx.strokeStyle = STATUS_COLORS.newVersion;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  const pillText = isLeader
    ? "★ LEADER"
    : isHealthy
      ? "HEALTHY"
      : isUnhealthy
        ? "UNHEALTHY"
        : "REMOVED";

  ctx.fillStyle = isLeader
    ? "#140b01"
    : isHealthy
      ? "#a7f3d0"
      : isUnhealthy
        ? "#ffffff"
        : "#94a3b8";
  ctx.font = `900 ${isLeader ? 48 : 44}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(pillText, pillX + pillW * 0.5, h * 0.52, pillW - 24);

  texture.needsUpdate = true;
}

export function createDissolveLabelTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(640, 160);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawDissolveLabel(
  target: DynamicCanvasTexture,
  workloadName: string,
  colorHex: string,
  subtitle = "created after the backup — gone",
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  // Dark violet-indigo translucent card
  ctx.fillStyle = "rgba(17, 11, 34, 0.94)";
  roundRect(ctx, 5, 5, w - 10, h - 10, 20);
  ctx.fill();

  ctx.strokeStyle = "#c084fc";
  ctx.lineWidth = 6;
  ctx.stroke();

  // Left vector rewind glyph (<<)
  drawRewindGlyph(ctx, 44, 52, 16, "#c084fc");

  // Workload color dot
  ctx.fillStyle = colorHex;
  ctx.beginPath();
  ctx.arc(96, 52, 14, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3;
  ctx.stroke();

  // Workload name (bold, crossed out gently to reinforce removal)
  ctx.fillStyle = "#f8fafc";
  ctx.font = "800 46px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(workloadName, 124, 54, w - 150);

  // Bottom pill: "created after the backup — gone"
  ctx.fillStyle = "#3b1749";
  roundRect(ctx, 20, 92, w - 40, 50, 12);
  ctx.fill();
  ctx.strokeStyle = "#f472b6";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = "#fef08a";
  ctx.font = "800 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(subtitle, w * 0.5, 118, w - 64);

  texture.needsUpdate = true;
}

export function createRewindBannerTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(768, 144);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawRewindBanner(
  target: DynamicCanvasTexture,
  backupLabel?: string,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "rgba(18, 12, 38, 0.95)";
  roundRect(ctx, 6, 6, w - 12, h - 12, 22);
  ctx.fill();

  ctx.strokeStyle = "#a78bfa";
  ctx.lineWidth = 8;
  ctx.stroke();

  // Left vector rewind icon (<<)
  drawRewindGlyph(ctx, 64, h * 0.5, 24, "#38bdf8");

  ctx.fillStyle = "#f5f3ff";
  ctx.font = "900 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("REWINDING TO BACKUP", 118, 52, w - 144);

  const sub = backupLabel?.trim()
    ? backupLabel.trim()
    : "Restoring earlier cluster state";
  ctx.fillStyle = "#c4b5fd";
  ctx.font = "700 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(sub, 118, 102, w - 144);

  texture.needsUpdate = true;
}

export function createTrustBadgeTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(768, 128);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

/**
 * Draw a crisp, color-blind-friendly VM/node trust badge showing:
 * - Left chip: which CA version(s) the node trusts (CA1 old / 1+2 both / CA2 new / ! EXP / NO CA)
 * - Right chip (when `leafSignedBy` is present): which CA signed its leaf (L1 / L2 / !L1)
 */
export function drawTrustBadge(
  target: DynamicCanvasTexture,
  info: NodeTrustBadgeInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  // Badge container backing
  ctx.fillStyle = info.hasExpiredCa || info.leafExpired ? "#29090e" : "#0b1220";
  roundRect(ctx, 3, 3, w - 6, h - 6, 18);
  ctx.fill();

  ctx.save();
  ctx.strokeStyle = info.accentHex;
  ctx.lineWidth = 6;
  if (info.trustMode === "none") {
    ctx.setLineDash([14, 10]);
  }
  roundRect(ctx, 3, 3, w - 6, h - 6, 18);
  ctx.stroke();
  ctx.restore();

  const hasLeaf = info.leafGeneration !== "none";
  const padX = 12;
  const padY = 12;
  const chipH = h - padY * 2;
  const gap = 12;
  const trustW = hasLeaf ? Math.round((w - padX * 2 - gap) * 0.60) : w - padX * 2;
  const leafX = padX + trustW + gap;
  const leafW = w - padX - leafX;

  // --- Left chip: Trusted CA(s) ---
  if (info.hasExpiredCa) {
    ctx.fillStyle = TRUST_COLORS.expired;
    roundRect(ctx, padX, padY, trustW, chipH, 12);
    ctx.fill();

    // Crisp warning triangle glyph on left
    const gx = padX + 40;
    const gy = h * 0.5;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(gx, gy - 24);
    ctx.lineTo(gx + 24, gy + 20);
    ctx.lineTo(gx - 24, gy + 20);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#7f1d1d";
    ctx.font = "900 32px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", gx, gy + 6);

    ctx.fillStyle = "#ffffff";
    ctx.font = "900 72px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(info.trustLabel, padX + 54 + (trustW - 58) * 0.5, h * 0.53, trustW - 76);
  } else if (info.trustMode === "both") {
    // Split Blue (CA1) + Green (CA2) background with amber rim & high-contrast center pill
    ctx.save();
    roundRect(ctx, padX, padY, trustW, chipH, 12);
    ctx.clip();
    ctx.fillStyle = TRUST_COLORS.oldCa;
    ctx.fillRect(padX, padY, trustW * 0.5, chipH);
    ctx.fillStyle = TRUST_COLORS.newCa;
    ctx.fillRect(padX + trustW * 0.5, padY, trustW * 0.5 + 1, chipH);
    ctx.restore();

    ctx.strokeStyle = TRUST_COLORS.bothCa;
    ctx.lineWidth = 6;
    roundRect(ctx, padX, padY, trustW, chipH, 12);
    ctx.stroke();

    // Dark central label plate so "1+2" stays ultra-legible at distance
    const innerPadX = 34;
    const innerPadY = 8;
    ctx.fillStyle = "rgba(8, 13, 24, 0.88)";
    roundRect(
      ctx,
      padX + innerPadX,
      padY + innerPadY,
      trustW - innerPadX * 2,
      chipH - innerPadY * 2,
      10,
    );
    ctx.fill();

    ctx.fillStyle = "#fef08a";
    ctx.font = "900 76px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(info.trustLabel, padX + trustW * 0.5, h * 0.53, trustW - innerPadX * 2 - 12);
  } else if (info.trustMode === "new") {
    ctx.fillStyle = TRUST_COLORS.newCa;
    roundRect(ctx, padX, padY, trustW, chipH, 12);
    ctx.fill();

    // Solid diamond glyph (distinct shape from old CA's circle)
    const gx = padX + 42;
    const gy = h * 0.5;
    ctx.fillStyle = "#04110b";
    ctx.beginPath();
    ctx.moveTo(gx, gy - 22);
    ctx.lineTo(gx + 22, gy);
    ctx.lineTo(gx, gy + 22);
    ctx.lineTo(gx - 22, gy);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#04110b";
    ctx.font = "900 76px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(info.trustLabel, padX + 54 + (trustW - 58) * 0.5, h * 0.53, trustW - 76);
  } else if (info.trustMode === "old") {
    ctx.fillStyle = TRUST_COLORS.oldCa;
    roundRect(ctx, padX, padY, trustW, chipH, 12);
    ctx.fill();

    // Crisp hollow ring glyph (distinct shape from new CA's diamond)
    const gx = padX + 42;
    const gy = h * 0.5;
    ctx.strokeStyle = "#040a14";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(gx, gy, 17, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = "#040a14";
    ctx.font = "900 76px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(info.trustLabel, padX + 54 + (trustW - 58) * 0.5, h * 0.53, trustW - 76);
  } else {
    ctx.fillStyle = "#1e293b";
    roundRect(ctx, padX, padY, trustW, chipH, 12);
    ctx.fill();
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "900 68px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(info.trustLabel, padX + trustW * 0.5, h * 0.53, trustW - 24);
  }

  // --- Right chip: Leaf signer (`leafSignedBy`) ---
  if (hasLeaf) {
    if (info.leafExpired) {
      ctx.fillStyle = "#7f1d1d";
      roundRect(ctx, leafX, padY, leafW, chipH, 12);
      ctx.fill();
      ctx.strokeStyle = TRUST_COLORS.expired;
      ctx.lineWidth = 6;
      ctx.stroke();

      ctx.fillStyle = "#fee2e2";
      ctx.font = "900 72px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(info.leafLabel, leafX + leafW * 0.5, h * 0.53, leafW - 18);
    } else if (info.leafGeneration === "new") {
      // Bright green solid chip so leaf rollover L1 -> L2 pops unmistakably
      ctx.fillStyle = "#10b981";
      roundRect(ctx, leafX, padY, leafW, chipH, 12);
      ctx.fill();
      ctx.strokeStyle = "#a7f3d0";
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.fillStyle = "#03120c";
      ctx.font = "900 76px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(info.leafLabel, leafX + leafW * 0.5, h * 0.53, leafW - 18);
    } else {
      // Deep blue framed chip for L1 (old CA leaf)
      ctx.fillStyle = "#122645";
      roundRect(ctx, leafX, padY, leafW, chipH, 12);
      ctx.fill();
      ctx.strokeStyle = TRUST_COLORS.oldCa;
      ctx.lineWidth = 6;
      ctx.stroke();

      ctx.fillStyle = "#dbeafe";
      ctx.font = "900 76px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(info.leafLabel, leafX + leafW * 0.5, h * 0.53, leafW - 18);
    }
  }

  texture.needsUpdate = true;
}

export function createTrustLinkReasonTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(768, 136);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawTrustLinkReasonLabel(
  target: DynamicCanvasTexture,
  placement: TrustReasonLabelPlacement,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const isBroken = placement.status === "broken";
  const bg = isBroken ? "rgba(44, 9, 15, 0.96)" : "rgba(38, 25, 4, 0.95)";
  const border = isBroken ? TRUST_COLORS.linkBroken : TRUST_COLORS.linkTransition;
  const titleCol = isBroken ? "#fecaca" : "#fef08a";
  const subCol = isBroken ? "#fca5a5" : "#fde68a";

  ctx.fillStyle = bg;
  roundRect(ctx, 5, 5, w - 10, h - 10, 20);
  ctx.fill();

  ctx.strokeStyle = border;
  ctx.lineWidth = 7;
  ctx.stroke();

  // Left icon (broken = red circle with X; transition = amber triangle with !)
  const iconCx = 56;
  const iconCy = h * 0.5;
  if (isBroken) {
    ctx.fillStyle = border;
    ctx.beginPath();
    ctx.arc(iconCx, iconCy, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 8;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(iconCx - 12, iconCy - 12);
    ctx.lineTo(iconCx + 12, iconCy + 12);
    ctx.moveTo(iconCx + 12, iconCy - 12);
    ctx.lineTo(iconCx - 12, iconCy + 12);
    ctx.stroke();
  } else {
    ctx.fillStyle = border;
    ctx.beginPath();
    ctx.moveTo(iconCx, iconCy - 28);
    ctx.lineTo(iconCx + 30, iconCy + 24);
    ctx.lineTo(iconCx - 30, iconCy + 24);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#1c1303";
    ctx.font = "900 38px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", iconCx, iconCy + 8);
  }

  const textX = 104;
  const maxTextW = w - textX - 24;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  const eyebrow =
    placement.count > 1
      ? isBroken
        ? "TRUST BROKEN"
        : "TRUST TRANSITION"
      : placement.linkLabel
        ? placement.linkLabel
        : isBroken
          ? "TRUST BROKEN"
          : "TRUST TRANSITION";

  ctx.fillStyle = subCol;
  ctx.font = "800 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(eyebrow, textX, 42, maxTextW);

  ctx.fillStyle = titleCol;
  ctx.font = "800 40px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(placement.text, textX, 92, maxTextW);

  texture.needsUpdate = true;
}

export function createGuestVmTileTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(512, 256);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

/**
 * Draw a high-contrast, color-blind-safe Guest VM tile inside a subtle
 * `virt-launcher` pod border: workload color stripe, VM name, OS & memory badges,
 * padlock (non-migratable), outdated-launcher badge, queued clock icon,
 * shutdown/booting downtime state, and live-migration memory-copy progress bar.
 */
export function drawGuestVmTile(
  target: DynamicCanvasTexture,
  tile: GuestVmTileVisualState,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const isTarget = tile.kind === "migration-target";
  const isSourceFade = tile.kind === "source-fade";
  const isAlert = tile.blockingDrain || tile.failedFlash > 0.05;
  const isStopped =
    !isTarget &&
    !isSourceFade &&
    (tile.shutdownState === "stopped" || tile.shutdownState === "stopping");
  const isBooting = !isTarget && !isSourceFade && tile.shutdownState === "booting";
  const isPending = !isTarget && !isSourceFade && tile.shutdownState === "pending";

  // 1. Outer `virt-launcher` pod wrapper frame
  ctx.fillStyle = isTarget
    ? "rgba(8, 28, 42, 0.86)"
    : isStopped
      ? "rgba(9, 13, 21, 0.92)"
      : "rgba(12, 18, 30, 0.96)";
  roundRect(ctx, 4, 4, w - 8, h - 8, 22);
  ctx.fill();

  ctx.save();
  const outerBorderColor = isAlert
    ? STATUS_COLORS.failed
    : isTarget
      ? VIRT_COLORS.migrationBeam
      : tile.migratingOut
        ? VIRT_COLORS.migrationBeam
        : tile.launcherOutdated
          ? VIRT_COLORS.launcherOutdatedBorder
          : isBooting
            ? VIRT_COLORS.bootSpinner
            : isPending
              ? STATUS_COLORS.cordoned
              : isStopped
                ? "#334155"
                : VIRT_COLORS.launcherBorder;
  ctx.strokeStyle = outerBorderColor;
  ctx.lineWidth = isAlert ? 10 : isTarget || tile.launcherOutdated ? 7 : 6;
  if (isTarget || tile.launcherOutdated || isSourceFade) {
    ctx.setLineDash([16, 10]);
  }
  roundRect(ctx, 4, 4, w - 8, h - 8, 22);
  ctx.stroke();
  ctx.restore();

  // 2. Inner Guest VM body + left workload color stripe
  const innerX = 16;
  const innerY = 16;
  const innerW = w - 32;
  const innerH = h - 32;

  ctx.save();
  roundRect(ctx, innerX, innerY, innerW, innerH, 14);
  ctx.fillStyle = isAlert
    ? "#2f0b11"
    : isTarget
      ? "#0b2236"
      : isStopped
        ? "#0c111a"
        : isBooting
          ? "#0d1f38"
          : "#131e31";
  ctx.fill();
  ctx.clip();

  // Workload color stripe along the left edge
  ctx.fillStyle = isStopped ? "#334155" : tile.colorHex;
  ctx.fillRect(innerX, innerY, 22, innerH);
  ctx.restore();

  // Subtle inner VM frame separating guest OS from outer virt-launcher pod border
  ctx.strokeStyle = isAlert
    ? "#f87171"
    : isTarget
      ? "#38bdf8"
      : isStopped
        ? "#1e293b"
        : "#2b3b54";
  ctx.lineWidth = 3;
  roundRect(ctx, innerX, innerY, innerW, innerH, 14);
  ctx.stroke();

  // 3. Top row: VM Name + top-right icon badge (Padlock or Queued Clock)
  const showPadlock = !isTarget && !isSourceFade && !tile.liveMigratable;
  const showTopClock = !isTarget && !isSourceFade && !showPadlock && tile.queued;
  const rightReserve = showPadlock || showTopClock ? 96 : 16;

  ctx.fillStyle = isStopped ? "#94a3b8" : isAlert ? "#fee2e2" : "#f8fafc";
  const nameFontPx = tile.name.length > 16 ? 40 : tile.name.length > 12 ? 46 : 52;
  ctx.font = `800 ${nameFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(tile.name, 50, 62, w - 50 - rightReserve - 16);

  if (showPadlock) {
    const bx = w - 102;
    const by = 24;
    const bw = 76;
    const bh = 74;
    ctx.fillStyle = tile.blockingDrain ? "#7f1d1d" : "#2e1b05";
    roundRect(ctx, bx, by, bw, bh, 14);
    ctx.fill();
    ctx.strokeStyle = tile.blockingDrain
      ? VIRT_COLORS.padlockBlocked
      : VIRT_COLORS.padlockIdle;
    ctx.lineWidth = 5;
    ctx.stroke();
    drawPadlockGlyph(
      ctx,
      bx + bw * 0.5,
      by + bh * 0.52,
      tile.blockingDrain ? "#fca5a5" : "#fbbf24",
    );
  } else if (showTopClock) {
    const bx = w - 102;
    const by = 24;
    const bw = 76;
    const bh = 74;
    ctx.fillStyle = "#0a2540";
    roundRect(ctx, bx, by, bw, bh, 14);
    ctx.fill();
    ctx.strokeStyle = VIRT_COLORS.queuedClock;
    ctx.lineWidth = 5;
    ctx.stroke();
    drawClockGlyph(ctx, bx + bw * 0.5, by + bh * 0.5, 22, "#7dd3fc");
  }

  // 4. Middle row: OS Badge + Memory Size + Outdated Launcher marker (distinct from padlock)
  const midY = 112;
  const pillH = 52;
  let cursorX = 50;

  // OS badge chip
  const osW = 112;
  ctx.fillStyle = isStopped ? "#1e293b" : tile.osBadge.bgHex;
  roundRect(ctx, cursorX, midY, osW, pillH, 10);
  ctx.fill();
  ctx.fillStyle = isStopped ? "#94a3b8" : tile.osBadge.fgHex;
  ctx.font = "900 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(tile.osBadge.label, cursorX + osW * 0.5, midY + pillH * 0.52, osW - 14);
  cursorX += osW + 12;

  // Memory size chip (e.g. "64G")
  if (tile.memoryLabel) {
    const memW = 104;
    ctx.fillStyle = isStopped ? "#131b26" : "#1e293b";
    roundRect(ctx, cursorX, midY, memW, pillH, 10);
    ctx.fill();
    ctx.strokeStyle = isStopped ? "#334155" : "#475569";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = isStopped ? "#94a3b8" : "#e2e8f0";
    ctx.font = "800 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tile.memoryLabel, cursorX + memW * 0.5, midY + pillH * 0.52, memW - 12);
    cursorX += memW + 12;
  }

  // Outdated virt-launcher badge (distinct amber-orange refresh icon + "OLD")
  if (!isTarget && !isSourceFade && tile.launcherOutdated) {
    const outW = Math.max(132, w - 28 - cursorX);
    ctx.fillStyle = "#5c2706";
    roundRect(ctx, cursorX, midY, outW, pillH, 10);
    ctx.fill();
    ctx.strokeStyle = VIRT_COLORS.launcherOutdatedBorder;
    ctx.lineWidth = 4;
    ctx.stroke();

    drawRefreshGlyph(ctx, cursorX + 28, midY + pillH * 0.5, 13, "#fbbf24");

    ctx.fillStyle = "#fef3c7";
    ctx.font = "900 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("OLD", cursorX + 46 + (outW - 50) * 0.5, midY + pillH * 0.52, outW - 56);
  }

  // 5. Bottom row: Operational status / migration progress bar / downtime / virt-launcher caption
  const botX = 50;
  const botY = 176;
  const botW = w - 76;
  const botH = 54;

  const migCat = tile.migrationPhase ? classifyMigrationPhase(tile.migrationPhase) : null;

  if (isTarget) {
    if (migCat === "running") {
      // Filling memory-copy progress bar
      ctx.fillStyle = "#081421";
      roundRect(ctx, botX, botY, botW, botH, 10);
      ctx.fill();

      const fillW = Math.max(12, Math.round(botW * Math.max(0.03, tile.migrationProgress)));
      ctx.save();
      roundRect(ctx, botX, botY, botW, botH, 10);
      ctx.clip();
      const grad = ctx.createLinearGradient(botX, botY, botX + botW, botY);
      grad.addColorStop(0, "#0284c7");
      grad.addColorStop(0.6, "#22d3ee");
      grad.addColorStop(1, "#34d399");
      ctx.fillStyle = grad;
      ctx.fillRect(botX, botY, fillW, botH);
      ctx.restore();

      ctx.strokeStyle = VIRT_COLORS.migrationBeam;
      ctx.lineWidth = 3;
      roundRect(ctx, botX, botY, botW, botH, 10);
      ctx.stroke();

      const pct = Math.round(tile.migrationProgress * 100);
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`COPYING ${pct}%`, botX + botW * 0.5, botY + botH * 0.52, botW - 18);
    } else {
      ctx.fillStyle = "#0b2e47";
      roundRect(ctx, botX, botY, botW, botH, 10);
      ctx.fill();
      ctx.strokeStyle = VIRT_COLORS.migrationPrepBeam;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = "#bae6fd";
      ctx.font = "900 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        tile.migrationPhase ? formatMigrationPhaseShort(tile.migrationPhase) : "TARGET",
        botX + botW * 0.5,
        botY + botH * 0.52,
        botW - 20,
      );
    }
  } else if (isSourceFade) {
    ctx.fillStyle = "#064e3b";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    ctx.fillStyle = "#a7f3d0";
    ctx.font = "900 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("MIGRATED →", botX + botW * 0.5, botY + botH * 0.52, botW - 20);
  } else if (tile.blockingDrain) {
    ctx.fillStyle = "#dc2626";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("DRAIN BLOCKED", botX + botW * 0.5, botY + botH * 0.52, botW - 20);
  } else if (tile.failedFlash > 0.05) {
    ctx.fillStyle = "#b91c1c";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    ctx.fillStyle = "#fee2e2";
    ctx.font = "900 28px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("MIGRATION FAILED", botX + botW * 0.5, botY + botH * 0.52, botW - 20);
  } else if (tile.migratingOut) {
    ctx.fillStyle = "#08273d";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    if (migCat === "running") {
      const fillW = Math.max(10, Math.round(botW * tile.migrationProgress));
      ctx.save();
      roundRect(ctx, botX, botY, botW, botH, 10);
      ctx.clip();
      ctx.fillStyle = "rgba(34, 211, 238, 0.36)";
      ctx.fillRect(botX, botY, fillW, botH);
      ctx.restore();
    }
    ctx.strokeStyle = VIRT_COLORS.migrationBeam;
    ctx.lineWidth = 3;
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.stroke();

    const label =
      migCat === "running"
        ? `LIVE MIGRATING ${Math.round(tile.migrationProgress * 100)}%`
        : `MIGRATING · ${tile.migrationPhase ? formatMigrationPhaseShort(tile.migrationPhase) : ""}`;
    ctx.fillStyle = "#cffafe";
    ctx.font = "800 28px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, botX + botW * 0.5, botY + botH * 0.52, botW - 18);
  } else if (tile.queued) {
    ctx.fillStyle = "#0b2239";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    ctx.strokeStyle = VIRT_COLORS.queuedClock;
    ctx.lineWidth = 3;
    ctx.stroke();
    const qLabel =
      tile.migrationPhase && tile.migrationPhase.toLowerCase() === "scheduling"
        ? "WAITING · SCHEDULING"
        : "QUEUED FOR MIGRATION";
    ctx.fillStyle = "#bae6fd";
    ctx.font = "800 28px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(qLabel, botX + botW * 0.5, botY + botH * 0.52, botW - 20);
  } else if (isBooting) {
    ctx.fillStyle = "#0f294a";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    ctx.strokeStyle = VIRT_COLORS.bootSpinner;
    ctx.lineWidth = 3;
    ctx.stroke();
    const downSuffix =
      tile.downtimeSeconds > 0 ? ` · DOWN ${formatDowntimeDuration(tile.downtimeSeconds)}` : "";
    ctx.fillStyle = "#dbeafe";
    ctx.font = "900 28px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // Leave left space for the animated 3D boot spinner ring
    ctx.fillText(
      `BOOTING${downSuffix}`,
      botX + 42 + (botW - 46) * 0.5,
      botY + botH * 0.52,
      botW - 56,
    );
  } else if (isStopped) {
    ctx.fillStyle = "#1a1f2b";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 3;
    ctx.stroke();
    drawPowerGlyph(ctx, botX + 28, botY + botH * 0.5, 13, "#94a3b8");
    const stopWord = tile.shutdownState === "stopping" ? "STOPPING" : "STOPPED";
    const downSuffix =
      tile.downtimeSeconds > 0 ? ` · DOWN ${formatDowntimeDuration(tile.downtimeSeconds)}` : "";
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "800 28px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `${stopWord}${downSuffix}`,
      botX + 44 + (botW - 48) * 0.5,
      botY + botH * 0.52,
      botW - 56,
    );
  } else if (isPending) {
    ctx.fillStyle = "#291b06";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    ctx.strokeStyle = STATUS_COLORS.cordoned;
    ctx.lineWidth = 3;
    ctx.stroke();
    const downSuffix =
      tile.downtimeSeconds > 0 ? ` · DOWN ${formatDowntimeDuration(tile.downtimeSeconds)}` : "";
    ctx.fillStyle = "#fef08a";
    ctx.font = "800 28px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`PENDING${downSuffix}`, botX + botW * 0.5, botY + botH * 0.52, botW - 20);
  } else {
    // Steady running: subtle virt-launcher pod strip at bottom
    ctx.fillStyle = "#0e1726";
    roundRect(ctx, botX, botY, botW, botH, 10);
    ctx.fill();
    ctx.fillStyle = "#94a3b8";
    ctx.font = "700 26px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("virt-launcher", botX + botW * 0.5, botY + botH * 0.52, botW - 20);
  }

  texture.needsUpdate = true;
}

function drawPadlockGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string,
): void {
  ctx.save();
  // Shackle arch
  ctx.strokeStyle = color;
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy - 10, 12, Math.PI, 0, false);
  ctx.lineTo(cx + 12, cy - 2);
  ctx.moveTo(cx - 12, cy - 10);
  ctx.lineTo(cx - 12, cy - 2);
  ctx.stroke();

  // Solid lock body
  ctx.fillStyle = color;
  roundRect(ctx, cx - 19, cy - 3, 38, 28, 6);
  ctx.fill();

  // Keyhole cutout
  ctx.fillStyle = "#1a1106";
  ctx.beginPath();
  ctx.arc(cx, cy + 8, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(cx - 2.2, cy + 10, 4.4, 9);
  ctx.restore();
}

function drawClockGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx, cy - r * 0.58);
  ctx.lineTo(cx, cy);
  ctx.lineTo(cx + r * 0.48, cy + r * 0.25);
  ctx.stroke();
  ctx.restore();
}

function drawRefreshGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 4.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI * 0.2, Math.PI * 1.45, false);
  ctx.stroke();

  // Arrowhead at end of arc
  const ax = cx + Math.cos(Math.PI * 1.45) * r;
  const ay = cy + Math.sin(Math.PI * 1.45) * r;
  ctx.beginPath();
  ctx.moveTo(ax + 7, ay - 2);
  ctx.lineTo(ax - 4, ay - 8);
  ctx.lineTo(ax - 3, ay + 6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawPowerGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 4.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI * 0.25, Math.PI * 1.25, false);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - r - 2);
  ctx.lineTo(cx, cy - 1);
  ctx.stroke();
  ctx.restore();
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outerRadius: number,
  innerRadius: number,
  fillStyle: string,
  strokeStyle: string,
): void {
  let rot = (Math.PI / 2) * 3;
  const step = Math.PI / spikes;
  ctx.beginPath();
  ctx.moveTo(cx, cy - outerRadius);
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(
      cx + Math.cos(rot) * outerRadius,
      cy + Math.sin(rot) * outerRadius,
    );
    rot += step;
    ctx.lineTo(
      cx + Math.cos(rot) * innerRadius,
      cy + Math.sin(rot) * innerRadius,
    );
    rot += step;
  }
  ctx.closePath();
  ctx.fillStyle = fillStyle;
  ctx.fill();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

function drawRewindGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  color: string,
): void {
  ctx.fillStyle = color;
  // Right triangle
  ctx.beginPath();
  ctx.moveTo(cx + size, cy - size * 0.72);
  ctx.lineTo(cx + size, cy + size * 0.72);
  ctx.lineTo(cx, cy);
  ctx.closePath();
  ctx.fill();
  // Left triangle
  ctx.beginPath();
  ctx.moveTo(cx, cy - size * 0.72);
  ctx.lineTo(cx, cy + size * 0.72);
  ctx.lineTo(cx - size, cy);
  ctx.closePath();
  ctx.fill();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// Network gear, cable markers, cut-off server & VIP textures
// ---------------------------------------------------------------------------

export function createNetworkDeviceFrontTexture(
  heightU: 1 | 2,
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(1024, heightU === 2 ? 256 : 128);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawNetworkDeviceFront(
  target: DynamicCanvasTexture,
  resolved: ResolvedNetworkDevice,
  blinkStep: number,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;
  const d = resolved.placement.device;
  const isRouter = d.kind === "router" || d.heightU === 2;
  const isDown = resolved.status === "down";
  const isRebooting = resolved.status === "rebooting";
  const isUpgrading = resolved.status === "upgrading";

  ctx.clearRect(0, 0, w, h);

  // Darker charcoal faceplate than servers (#18202d) so switches/routers read immediately
  ctx.fillStyle = isDown ? "#07090f" : isRebooting ? "#0b0e15" : "#0e131d";
  ctx.fillRect(0, 0, w, h);

  // Top & bottom metallic bevel edge
  ctx.fillStyle = isDown
    ? "#3f1419"
    : isRebooting
      ? "#4a330a"
      : isUpgrading
        ? "#0e4d6c"
        : "#2a3548";
  ctx.fillRect(0, 0, w, 4);
  ctx.fillStyle = "#06080d";
  ctx.fillRect(0, h - 4, w, 4);

  // Left port bay (x: 16..592)
  const bayX = 16;
  const bayY = isRouter ? 18 : 12;
  const bayW = 576;
  const bayH = h - bayY * 2;

  ctx.fillStyle = "#070b12";
  roundRect(ctx, bayX, bayY, bayW, bayH, 7);
  ctx.fill();
  ctx.strokeStyle = "#222d3e";
  ctx.lineWidth = 2;
  ctx.stroke();

  const portCount = resolved.portStates.length;
  if (isRouter) {
    // 2U Edge Router: fewer, larger ports (2 rows x 8 ports) + cooling louver accent
    const cols = Math.max(4, Math.ceil(portCount / 2));
    const rows = 2;
    const padX = 16;
    const padY = 20;
    const gapX = 10;
    const gapY = 20;
    const cellW = (bayW - padX * 2 - gapX * (cols - 1)) / cols;
    const cellH = (bayH - padY * 2 - gapY * (rows - 1)) / rows;

    for (let i = 0; i < portCount; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      if (row >= rows) break;
      const px = bayX + padX + col * (cellW + gapX);
      const py = bayY + padY + row * (cellH + gapY);

      // Large QSFP/SFP+ router cage
      ctx.fillStyle = "#111927";
      roundRect(ctx, px, py, cellW, cellH, 6);
      ctx.fill();
      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Inner dark connector slot
      ctx.fillStyle = "#05070c";
      ctx.fillRect(px + 8, py + 16, cellW - 16, cellH - 24);

      // Port LED bar at top of cage
      const pState = resolved.portStates[i] ?? "off";
      let ledColor: string = NETWORK_COLORS.portOff;
      if (pState === "up") {
        const activeBlink = ((i * 7 + blinkStep) % 5) !== 0;
        ledColor = activeBlink ? NETWORK_COLORS.portUp : NETWORK_COLORS.portUpSoft;
      } else if (pState === "flapping") {
        ledColor = (blinkStep + i) % 2 === 0 ? NETWORK_COLORS.portFlapping : "#451a03";
      }
      ctx.fillStyle = ledColor;
      ctx.fillRect(px + 8, py + 5, cellW - 16, 7);
    }
  } else {
    // 1U Switch: dense 2-row port matrix with small port LEDs
    const isLeafWithUplinks = d.kind === "leaf-switch" && portCount > 48;
    const mainCount = isLeafWithUplinks ? 48 : portCount;
    const uplinkCount = isLeafWithUplinks ? portCount - 48 : 0;
    const mainCols = Math.max(8, Math.ceil(mainCount / 2));
    const uplinkCols = uplinkCount > 0 ? Math.ceil(uplinkCount / 2) : 0;

    const padX = 10;
    const padY = 12;
    const uplinkAreaW = uplinkCols > 0 ? 112 : 0;
    const mainW = bayW - padX * 2 - (uplinkAreaW > 0 ? uplinkAreaW + 12 : 0);
    const cellW = mainW / mainCols;
    const rowH = (bayH - padY * 2 - 8) / 2;

    for (let i = 0; i < mainCount; i++) {
      const col = Math.floor(i / 2);
      const row = i % 2;
      const groupGap = Math.floor(col / 6) * 2;
      const px = bayX + padX + col * cellW + groupGap * 0.25;
      const py = bayY + padY + row * (rowH + 8);
      const pw = Math.max(4, cellW - 3.2);

      // Small port socket
      ctx.fillStyle = "#121a28";
      ctx.fillRect(px, py + 10, pw, rowH - 12);
      ctx.strokeStyle = "#263348";
      ctx.lineWidth = 1;
      ctx.strokeRect(px, py + 10, pw, rowH - 12);

      // Port LED dot above socket
      const pState = resolved.portStates[i] ?? "off";
      let ledColor: string = NETWORK_COLORS.portOff;
      if (pState === "up") {
        const blinkOn = ((i * 5 + blinkStep) % 4) !== 0;
        ledColor = blinkOn ? NETWORK_COLORS.portUp : NETWORK_COLORS.portUpSoft;
      } else if (pState === "flapping") {
        ledColor = (blinkStep + i) % 2 === 0 ? NETWORK_COLORS.portFlapping : "#451a03";
      }
      ctx.fillStyle = ledColor;
      ctx.fillRect(px + 1, py + 1, Math.max(3, pw - 2), 7);
    }

    // Dedicated right-hand QSFP uplink ports on 1U leaf switches
    if (uplinkCount > 0 && uplinkCols > 0) {
      const ux0 = bayX + bayW - padX - uplinkAreaW;
      ctx.fillStyle = "#162133";
      ctx.fillRect(ux0 - 6, bayY + 8, 2, bayH - 16);
      const uCellW = uplinkAreaW / uplinkCols;
      for (let j = 0; j < uplinkCount; j++) {
        const portIdx = mainCount + j;
        const col = Math.floor(j / 2);
        const row = j % 2;
        const px = ux0 + col * uCellW;
        const py = bayY + padY + row * (rowH + 8);
        const pw = Math.max(8, uCellW - 5);

        ctx.fillStyle = "#162235";
        ctx.fillRect(px, py + 11, pw, rowH - 13);
        ctx.strokeStyle = "#384b68";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px, py + 11, pw, rowH - 13);

        const pState = resolved.portStates[portIdx] ?? "off";
        let ledColor: string = NETWORK_COLORS.portOff;
        if (pState === "up") {
          const blinkOn = ((portIdx * 3 + blinkStep) % 4) !== 0;
          ledColor = blinkOn ? "#34d399" : NETWORK_COLORS.portUpSoft;
        } else if (pState === "flapping") {
          ledColor = (blinkStep + j) % 2 === 0 ? NETWORK_COLORS.portFlapping : "#451a03";
        }
        ctx.fillStyle = ledColor;
        ctx.fillRect(px + 2, py + 1, Math.max(5, pw - 4), 8);
      }
    }
  }

  // Device status overlay on port bay (upgrading / rebooting / down)
  if (isUpgrading) {
    ctx.fillStyle = "rgba(7, 17, 30, 0.86)";
    roundRect(ctx, bayX + 10, bayY + 8, bayW - 20, bayH - 16, 8);
    ctx.fill();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 3;
    ctx.stroke();

    const label = resolved.activity || "installing new image";
    ctx.fillStyle = "#bae6fd";
    ctx.font = `800 ${isRouter ? 44 : 30}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bayX + bayW * 0.5, bayY + bayH * 0.34, bayW - 44);

    // Progress bar track + fill
    const barX = bayX + 34;
    const barW = bayW - 68;
    const barH = isRouter ? 28 : 18;
    const barY = bayY + bayH * 0.64;
    ctx.fillStyle = "#0f172a";
    roundRect(ctx, barX, barY, barW, barH, 6);
    ctx.fill();
    ctx.fillStyle = "#38bdf8";
    roundRect(ctx, barX, barY, Math.max(18, barW * Math.max(0.05, resolved.progress)), barH, 6);
    ctx.fill();
  } else if (isRebooting) {
    ctx.fillStyle = "rgba(28, 19, 4, 0.88)";
    roundRect(ctx, bayX + 14, bayY + 10, bayW - 28, bayH - 20, 8);
    ctx.fill();
    ctx.strokeStyle = NETWORK_COLORS.statusRebooting;
    ctx.lineWidth = 4;
    ctx.stroke();

    const label = resolved.activity || "reloading";
    ctx.fillStyle = "#fde68a";
    ctx.font = `800 ${isRouter ? 54 : 38}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label.toUpperCase(), bayX + bayW * 0.5, bayY + bayH * 0.52, bayW - 48);
  } else if (isDown) {
    ctx.fillStyle = "rgba(38, 8, 12, 0.90)";
    roundRect(ctx, bayX + 14, bayY + 10, bayW - 28, bayH - 20, 8);
    ctx.fill();
    ctx.strokeStyle = NETWORK_COLORS.statusDown;
    ctx.lineWidth = 4;
    ctx.stroke();

    // Red X icon on left + DOWN text
    const cx = bayX + 76;
    const cy = bayY + bayH * 0.5;
    const xr = isRouter ? 28 : 18;
    ctx.strokeStyle = NETWORK_COLORS.statusDown;
    ctx.lineWidth = isRouter ? 10 : 7;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx - xr, cy - xr);
    ctx.lineTo(cx + xr, cy + xr);
    ctx.moveTo(cx + xr, cy - xr);
    ctx.lineTo(cx - xr, cy + xr);
    ctx.stroke();

    ctx.fillStyle = "#fecaca";
    ctx.font = `900 ${isRouter ? 58 : 42}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      resolved.activity ? resolved.activity.toUpperCase() : "DOWN",
      bayX + bayW * 0.56,
      bayY + bayH * 0.52,
      bayW - 140,
    );
  }

  // Name plate section (x: 604..958)
  const plateX = 604;
  const plateY = isRouter ? 18 : 10;
  const plateW = 354;
  const plateH = h - plateY * 2;

  ctx.fillStyle = isDown ? "#22090d" : "#090f19";
  roundRect(ctx, plateX, plateY, plateW, plateH, 10);
  ctx.fill();
  ctx.strokeStyle = isDown
    ? NETWORK_COLORS.statusDown
    : isRebooting
      ? NETWORK_COLORS.statusRebooting
      : isUpgrading
        ? NETWORK_COLORS.statusUpgrading
        : d.kind === "spine-switch" || d.kind === "router"
          ? NETWORK_COLORS.rackNetAccent
          : "#3b4c66";
  ctx.lineWidth = 3;
  ctx.stroke();

  const kindTag =
    d.kind === "leaf-switch"
      ? "LEAF"
      : d.kind === "spine-switch"
        ? "SPINE"
        : d.kind === "mgmt-switch"
          ? "MGMT"
          : "ROUTER";

  if (isRouter) {
    ctx.fillStyle = isDown ? "#fca5a5" : "#ffffff";
    ctx.font = "900 84px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.name, plateX + plateW * 0.5, plateY + plateH * 0.36, plateW - 24);

    const sub = resolved.firmware ? `${kindTag} · ${resolved.firmware}` : kindTag;
    ctx.fillStyle = "#162436";
    roundRect(ctx, plateX + 22, plateY + plateH * 0.62, plateW - 44, plateH * 0.28, 10);
    ctx.fill();
    ctx.fillStyle = "#94e2d5";
    ctx.font = "800 40px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(sub, plateX + plateW * 0.5, plateY + plateH * 0.77, plateW - 56);
  } else {
    ctx.fillStyle = isDown ? "#fca5a5" : "#ffffff";
    ctx.font = "900 66px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const hasSub = Boolean(resolved.firmware);
    ctx.fillText(
      d.name,
      plateX + 16,
      h * 0.52,
      hasSub ? plateW - 128 : plateW - 96,
    );

    // Compact right pill inside nameplate for firmware or role tag
    const pillW = hasSub ? 104 : 78;
    const pillH = plateH - 18;
    const pillX = plateX + plateW - pillW - 10;
    const pillY = plateY + 9;
    ctx.fillStyle = "#142032";
    roundRect(ctx, pillX, pillY, pillW, pillH, 8);
    ctx.fill();
    ctx.fillStyle = d.kind === "spine-switch" ? "#99f6e4" : "#93c5fd";
    ctx.font = `800 ${hasSub ? 30 : 28}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(
      resolved.firmware || kindTag,
      pillX + pillW * 0.5,
      h * 0.52,
      pillW - 8,
    );
  }

  // Right ear status LED (x: 968..1012)
  ctx.fillStyle = "#0b1019";
  roundRect(ctx, 968, 12, 44, h - 24, 6);
  ctx.fill();
  ctx.strokeStyle = "#2b384d";
  ctx.lineWidth = 2;
  ctx.stroke();

  let statusColor: string = NETWORK_COLORS.statusUp;
  if (isDown) {
    statusColor = blinkStep % 2 === 0 ? NETWORK_COLORS.statusDown : "#450a0a";
  } else if (isRebooting) {
    statusColor = blinkStep % 2 === 0 ? NETWORK_COLORS.statusRebooting : "#451a03";
  } else if (isUpgrading) {
    statusColor = blinkStep % 2 === 0 ? NETWORK_COLORS.statusUpgrading : "#0c4a6e";
  }
  ctx.fillStyle = statusColor;
  const ledR = isRouter ? 14 : 11;
  ctx.beginPath();
  ctx.arc(990, h * 0.5, ledR, 0, Math.PI * 2);
  ctx.fill();

  texture.needsUpdate = true;
}

export function createUpstreamWallTexture(
  label: string,
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = makeCanvas(512, 192);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#091722";
  roundRect(ctx, 4, 4, 504, 184, 18);
  ctx.fill();

  ctx.strokeStyle = NETWORK_COLORS.wanCable;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Simple clean globe glyph on left (no vendor logos)
  const gx = 68;
  const gy = 96;
  const gr = 34;
  ctx.strokeStyle = NETWORK_COLORS.wanCable;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(gx, gy, gr, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(gx, gy, gr * 0.48, gr, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(gx - gr, gy);
  ctx.lineTo(gx + gr, gy);
  ctx.stroke();

  ctx.fillStyle = "#d1fae5";
  ctx.font = "800 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(label || "Upstream network", 118, 76, 376);

  ctx.fillStyle = "#6ee7b7";
  ctx.font = "700 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("EDGE WAN", 118, 128, 376);

  return finalizeTexture(canvas, anisotropy);
}

export function createDownLinkMarkerTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#3b0a10";
  ctx.beginPath();
  ctx.arc(64, 64, 54, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = NETWORK_COLORS.downCable;
  ctx.lineWidth = 9;
  ctx.stroke();

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 14;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(38, 38);
  ctx.lineTo(90, 90);
  ctx.moveTo(90, 38);
  ctx.lineTo(38, 90);
  ctx.stroke();

  return finalizeTexture(canvas, anisotropy);
}

export function createNoNetworkBadgeTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(448, 112);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#340a10";
  roundRect(ctx, 4, 4, 440, 104, 16);
  ctx.fill();

  ctx.strokeStyle = STATUS_COLORS.failed;
  ctx.lineWidth = 7;
  ctx.stroke();

  // Crossed circle icon
  const cx = 54;
  const cy = 56;
  ctx.strokeStyle = "#fca5a5";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, 26, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 18, cy - 18);
  ctx.lineTo(cx + 18, cy + 18);
  ctx.stroke();

  ctx.fillStyle = "#fee2e2";
  ctx.font = "900 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("NO NETWORK", 98, 58, 332);

  return finalizeTexture(canvas, anisotropy);
}

export function createUnreachablePodTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  // Semi-desaturated hatched base
  ctx.fillStyle = "#cbd5e1";
  ctx.fillRect(0, 0, 128, 128);

  // Bold diagonal hatching so unreachable pods stand out without relying on color
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 9;
  for (let i = -128; i < 256; i += 22) {
    ctx.beginPath();
    ctx.moveTo(i, 128);
    ctx.lineTo(i + 128, 0);
    ctx.stroke();
  }

  // Crisp outer frame
  ctx.strokeStyle = "#f8fafc";
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 120, 120);

  // Dark center circle with high-contrast "?" marker
  ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
  ctx.beginPath();
  ctx.arc(64, 64, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#fde68a";
  ctx.lineWidth = 5;
  ctx.stroke();

  ctx.fillStyle = "#fef08a";
  ctx.font = "900 54px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("?", 64, 67);

  return finalizeTexture(canvas, anisotropy);
}

export function createNodeTimerStripTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(640, 112);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawNodeTimerStrip(
  target: DynamicCanvasTexture,
  text: string,
  tone: TimerStripTone,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const bg =
    tone === "alert"
      ? "#330a0f"
      : tone === "paused"
        ? "#1e1036"
        : tone === "delete"
          ? "#2c1206"
          : "#241804";
  const border =
    tone === "alert"
      ? NETWORK_COLORS.timerAlert
      : tone === "paused"
        ? NETWORK_COLORS.timerPaused
        : tone === "delete"
          ? NETWORK_COLORS.timerDelete
          : NETWORK_COLORS.timerGrace;
  const fg =
    tone === "alert"
      ? "#fee2e2"
      : tone === "paused"
        ? "#ede9fe"
        : tone === "delete"
          ? "#ffedd5"
          : "#fef3c7";

  ctx.fillStyle = bg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 7;
  ctx.stroke();

  // Clock glyph on the left
  drawClockGlyph(ctx, 50, h * 0.5, 24, border);

  ctx.fillStyle = fg;
  ctx.font = "800 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 92, h * 0.52, w - 114);

  texture.needsUpdate = true;
}

export function createTaintBadgeTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(560, 88);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawTaintBadge(
  target: DynamicCanvasTexture,
  taintSummary: string,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "#261205";
  roundRect(ctx, 3, 3, w - 6, h - 6, 12);
  ctx.fill();
  ctx.strokeStyle = "#f97316";
  ctx.lineWidth = 5;
  ctx.stroke();

  // Small "TAINT" pill on the left
  ctx.fillStyle = "#f97316";
  roundRect(ctx, 12, 14, 124, h - 28, 8);
  ctx.fill();
  ctx.fillStyle = "#1a0a02";
  ctx.font = "900 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("TAINT", 74, h * 0.52);

  ctx.fillStyle = "#ffedd5";
  ctx.font = "800 36px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(taintSummary, 150, h * 0.52, w - 166);

  texture.needsUpdate = true;
}

export function createVipFlagTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(384, 128);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawVipFlag(
  target: DynamicCanvasTexture,
  name: string,
  accentHex: string,
  offline: boolean,
  offlineLabel: string,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  // Flag pennant shape (pointed right notch)
  const bg = offline ? "#161c26" : "#0b1a2e";
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.moveTo(8, 8);
  ctx.lineTo(w - 30, 8);
  ctx.lineTo(w - 8, h * 0.5);
  ctx.lineTo(w - 30, h - 8);
  ctx.lineTo(8, h - 8);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = offline ? "#64748b" : accentHex;
  ctx.lineWidth = 7;
  ctx.stroke();

  // Left indicator dot
  ctx.fillStyle = offline ? "#475569" : accentHex;
  ctx.beginPath();
  ctx.arc(38, h * 0.5, 13, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = offline ? "#94a3b8" : "#f8fafc";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (offline) {
    ctx.font = "800 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(name, 64, h * 0.36, w - 104);
    ctx.fillStyle = "#fca5a5";
    ctx.font = "800 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(offlineLabel, 64, h * 0.74, w - 104);
  } else {
    ctx.font = "900 50px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(name, 64, h * 0.52, w - 104);
  }

  texture.needsUpdate = true;
}

export function createZoneModeBannerTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(896, 152);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawZoneModeBanner(
  target: DynamicCanvasTexture,
  info: ZoneModeBannerInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const isFull = info.severity === "full";
  ctx.fillStyle = isFull ? "#230c34" : "#1c1230";
  roundRect(ctx, 5, 5, w - 10, h - 10, 20);
  ctx.fill();

  ctx.strokeStyle = isFull ? "#c084fc" : "#a78bfa";
  ctx.lineWidth = 8;
  ctx.stroke();

  // Pause icon badge on left
  ctx.fillStyle = isFull ? "#c084fc" : "#a78bfa";
  roundRect(ctx, 26, 30, 82, 92, 14);
  ctx.fill();
  ctx.fillStyle = "#140722";
  ctx.fillRect(46, 48, 16, 56);
  ctx.fillRect(72, 48, 16, 56);

  ctx.fillStyle = "#f5f3ff";
  ctx.font = "900 52px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(info.title, 130, 56, w - 154);

  ctx.fillStyle = "#ddd6fe";
  ctx.font = "700 34px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(info.detail, 130, 108, w - 154);

  texture.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Lesson 8: Storage (drive bays, frozen pods, copy count, noout, drain lock)
// ---------------------------------------------------------------------------

export function createDiskBayTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(256, 208);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawDiskBay(
  target: DynamicCanvasTexture,
  bay: ResolvedDiskBay,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  if (bay.health === "removed") {
    // Deep empty bay recess with subtle backplane connector pins and EMPTY tag
    ctx.fillStyle = "#06090f";
    roundRect(ctx, 4, 4, w - 8, h - 8, 12);
    ctx.fill();

    ctx.strokeStyle = "#263245";
    ctx.lineWidth = 6;
    ctx.stroke();

    // Inner recessed rail bevels
    ctx.fillStyle = "#0c121e";
    ctx.fillRect(14, 14, w - 28, 14);
    ctx.fillRect(14, h - 28, w - 28, 14);

    // Subtle backplane connector silhouette
    ctx.fillStyle = "#182234";
    roundRect(ctx, 44, h * 0.42, w - 88, 22, 4);
    ctx.fill();
    ctx.fillStyle = "#334155";
    for (let px = 56; px < w - 58; px += 16) {
      ctx.fillRect(px, h * 0.42 + 6, 8, 10);
    }

    ctx.fillStyle = "#64748b";
    ctx.font = "900 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("EMPTY", w * 0.5, h * 0.27, w - 32);

    ctx.fillStyle = "#475569";
    ctx.font = "800 28px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(`bay ${bay.disk.bay}`, w * 0.5, h * 0.78, w - 32);

    texture.needsUpdate = true;
    return;
  }

  const isFailed = bay.health === "failed";
  const isNew = bay.health === "new";
  const isDegradedOk = bay.health === "ok" && (!bay.osdUp || !bay.osdIn);

  // Carrier face background
  const bg = isFailed
    ? "#2a0c10"
    : isNew
      ? "#0b2236"
      : isDegradedOk
        ? "#221a0b"
        : "#1d2738";
  const border = isFailed
    ? STORAGE_COLORS.diskFailedAlert
    : isNew
      ? STORAGE_COLORS.diskNew
      : isDegradedOk
        ? STORAGE_COLORS.diskOkDegraded
        : bay.fillLevel === "full"
          ? STORAGE_COLORS.fillFull
          : bay.fillLevel === "backfillfull"
            ? STORAGE_COLORS.fillBackfillfull
            : bay.fillLevel === "nearfull"
              ? STORAGE_COLORS.fillNearfull
              : "#475569";

  ctx.fillStyle = bg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 12);
  ctx.fill();

  ctx.strokeStyle = border;
  ctx.lineWidth = isFailed || isNew ? 8 : 5;
  ctx.stroke();

  // Metallic hot-swap latch bar on right edge
  ctx.fillStyle = isFailed
    ? "#7f1d1d"
    : isNew
      ? "#0284c7"
      : "#475569";
  roundRect(ctx, w - 30, 18, 16, h - 76, 6);
  ctx.fill();

  // Subtle top vent perforation dots
  ctx.fillStyle = "rgba(7, 11, 18, 0.55)";
  for (let vx = 62; vx <= w - 48; vx += 22) {
    ctx.fillRect(vx, 18, 12, 8);
  }

  // Reserve top-left socket (14..52, 16..52) for the 3D animated status LED bead
  ctx.fillStyle = "#080d16";
  roundRect(ctx, 14, 14, 38, 38, 8);
  ctx.fill();
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 3;
  ctx.stroke();

  // Primary OSD / Bay label
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = isFailed ? "#fecaca" : isNew ? "#e0f2fe" : "#f8fafc";
  ctx.font = "900 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(bay.label, 60, 56, w - 98);

  // Secondary state / % line (never color alone!)
  const pct = Math.round(bay.usedFraction * 100);
  let statusLine = `${pct}%`;
  let statusColor = "#cbd5e1";
  if (isFailed) {
    statusLine = "✕ FAIL";
    statusColor = "#fde047";
  } else if (isNew) {
    statusLine = "+ NEW";
    statusColor = "#7dd3fc";
  } else if (!bay.osdUp && !bay.osdIn) {
    statusLine = `OUT · ${pct}%`;
    statusColor = "#fbbf24";
  } else if (!bay.osdUp) {
    statusLine = `DOWN · ${pct}%`;
    statusColor = "#fbbf24";
  } else if (!bay.osdIn) {
    statusLine = `OUT · ${pct}%`;
    statusColor = "#fbbf24";
  } else if (bay.fillLevel === "full") {
    statusLine = `FULL ${pct}%`;
    statusColor = "#fecaca";
  } else if (bay.fillLevel === "backfillfull") {
    statusLine = `HI ${pct}%`;
    statusColor = "#fed7aa";
  } else if (bay.fillLevel === "nearfull") {
    statusLine = `WARN ${pct}%`;
    statusColor = "#fde68a";
  }

  ctx.fillStyle = statusColor;
  ctx.font = "800 36px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(statusLine, 18, 108, w - 54);

  // Fill bar at bottom with 75 / 80 / 85% threshold ticks
  const barX = 16;
  const barY = h - 54;
  const barW = w - 32;
  const barH = 36;

  ctx.fillStyle = "#070b13";
  roundRect(ctx, barX, barY, barW, barH, 8);
  ctx.fill();

  const clampedFill = Math.max(0, Math.min(1, bay.usedFraction));
  if (clampedFill > 0.005 && !isNew) {
    const fillW = Math.max(8, Math.round((barW - 6) * clampedFill));
    ctx.fillStyle = bay.fillColorHex;
    roundRect(ctx, barX + 3, barY + 3, fillW, barH - 6, 5);
    ctx.fill();
  }

  // Threshold ticks (nearfull / backfillfull / full)
  const ticks: { frac: number; color: string }[] = [
    { frac: bay.ratios.nearfull, color: "#fde68a" },
    { frac: bay.ratios.backfillfull, color: "#fdba74" },
    { frac: bay.ratios.full, color: "#fca5a5" },
  ];
  for (const tick of ticks) {
    const tx = barX + 3 + Math.round((barW - 6) * Math.max(0.05, Math.min(0.98, tick.frac)));
    ctx.fillStyle = tick.color;
    ctx.fillRect(tx - 1, barY + 1, 3, barH - 2);
  }

  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 3;
  roundRect(ctx, barX, barY, barW, barH, 8);
  ctx.stroke();

  texture.needsUpdate = true;
}

export function createFrozenPodTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  // Frosted pale icy base
  ctx.fillStyle = "#dbeafe";
  ctx.fillRect(0, 0, 128, 128);

  // Subtle crystalline diagonal frost lines
  ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
  ctx.lineWidth = 6;
  for (let i = -128; i < 256; i += 28) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 128, 128);
    ctx.stroke();
  }

  // Crisp icy outer border
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 118, 118);

  // Dark center circle with high-contrast pause glyph "||"
  ctx.fillStyle = "rgba(8, 22, 42, 0.94)";
  ctx.beginPath();
  ctx.arc(64, 64, 36, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#7dd3fc";
  ctx.lineWidth = 5;
  ctx.stroke();

  ctx.fillStyle = "#f0f9ff";
  roundRect(ctx, 47, 44, 12, 40, 3);
  ctx.fill();
  roundRect(ctx, 69, 44, 12, 40, 3);
  ctx.fill();

  return finalizeTexture(canvas, anisotropy);
}

export function createIoBlockedBadgeTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(560, 96);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawIoBlockedBadge(
  target: DynamicCanvasTexture,
  workloadNames: readonly string[],
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = STORAGE_COLORS.frozenBadgeBg;
  roundRect(ctx, 3, 3, w - 6, h - 6, 14);
  ctx.fill();

  ctx.strokeStyle = STORAGE_COLORS.frozenBorder;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Pause badge icon on left
  ctx.fillStyle = STORAGE_COLORS.copyBlocked;
  roundRect(ctx, 14, 14, 68, h - 28, 10);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(32, 28, 11, h - 56);
  ctx.fillRect(52, 28, 11, h - 56);

  const names = workloadNames.join(", ");
  const text = names ? `I/O BLOCKED · ${names}` : "I/O BLOCKED";
  ctx.fillStyle = "#e0f2fe";
  ctx.font = "900 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 96, h * 0.52, w - 114);

  texture.needsUpdate = true;
}

export function createDrainLockBadgeTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(560, 128);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawDrainLockBadge(
  target: DynamicCanvasTexture,
  lock: DrainBlockLockInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = STORAGE_COLORS.lockBg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 18);
  ctx.fill();

  ctx.strokeStyle = STORAGE_COLORS.lockBorder;
  ctx.lineWidth = 7;
  ctx.stroke();

  // Crisp padlock icon on left
  const lx = 58;
  const ly = 68;
  ctx.strokeStyle = "#fde047";
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.arc(lx, ly - 18, 18, Math.PI, 0, false);
  ctx.stroke();
  ctx.fillStyle = "#f59e0b";
  roundRect(ctx, lx - 26, ly - 16, 52, 42, 8);
  ctx.fill();
  ctx.fillStyle = "#2e0d14";
  ctx.beginPath();
  ctx.arc(lx, ly + 1, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(lx - 3, ly + 4, 6, 14);

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = STORAGE_COLORS.lockText;
  ctx.font = "900 42px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("DRAIN BLOCKED", 104, 44, w - 124);

  ctx.fillStyle = "#fed7aa";
  ctx.font = "800 32px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  ctx.fillText(lock.pdbLabel, 104, 92, w - 124);

  texture.needsUpdate = true;
}

export function createNooutBannerTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(560, 112);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawNooutBanner(
  target: DynamicCanvasTexture,
  flags: readonly string[],
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = STORAGE_COLORS.nooutBg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();

  ctx.strokeStyle = STORAGE_COLORS.nooutBorder;
  ctx.lineWidth = 7;
  ctx.stroke();

  // Tag / pin badge on left
  ctx.fillStyle = STORAGE_COLORS.nooutBorder;
  roundRect(ctx, 18, 22, 136, h - 44, 10);
  ctx.fill();
  ctx.fillStyle = "#1c1203";
  ctx.font = "900 36px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("NOOUT", 86, h * 0.52);

  const extra = flags.filter((f) => f.toLowerCase() !== "noout");
  const subtitle =
    extra.length > 0
      ? `cluster · ${extra.join(", ")}`
      : "auto-out paused (cluster)";

  ctx.fillStyle = STORAGE_COLORS.nooutText;
  ctx.font = "800 36px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(subtitle, 172, h * 0.52, w - 190);

  texture.needsUpdate = true;
}

export function createCopyCountBannerTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(960, 160);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawCopyCountBanner(
  target: DynamicCanvasTexture,
  info: StorageCopyHealth,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const bg =
    info.severity === "blocked"
      ? "#310a10"
      : info.severity === "degraded"
        ? "#241906"
        : "#0a2018";

  ctx.fillStyle = bg;
  roundRect(ctx, 5, 5, w - 10, h - 10, 22);
  ctx.fill();

  ctx.strokeStyle = info.accentHex;
  ctx.lineWidth = 8;
  ctx.stroke();

  // Replica copy rings/chips on the left (one per configured copy, e.g. 3 rings)
  const slots = Math.max(1, Math.min(4, info.size));
  const ringR = 28;
  const ringSpacing = 68;
  const startX = 56;
  const cy = h * 0.5;

  for (let i = 0; i < slots; i++) {
    const cx = startX + i * ringSpacing;
    const isPresent = i < info.healthyCopies;
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    if (isPresent) {
      ctx.fillStyle =
        info.severity === "blocked"
          ? "#991b1b"
          : info.severity === "degraded"
            ? "#92400e"
            : "#14532d";
      ctx.fill();
      ctx.strokeStyle = info.accentHex;
      ctx.lineWidth = 6;
      ctx.stroke();

      // Checkmark or warning inside present copy
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 34px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(info.severity === "blocked" ? "!" : "✓", cx, cy + 2);
    } else {
      ctx.fillStyle = "#0b111c";
      ctx.fill();
      ctx.strokeStyle = "#64748b";
      ctx.lineWidth = 5;
      ctx.stroke();

      ctx.fillStyle = "#f87171";
      ctx.font = "900 32px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("✕", cx, cy + 2);
    }
  }

  const textX = startX + slots * ringSpacing + 8;
  const maxTextW = w - textX - 24;

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle =
    info.severity === "blocked"
      ? "#fee2e2"
      : info.severity === "degraded"
        ? "#fef3c7"
        : "#dcfce7";
  ctx.font = "900 48px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(info.headline, textX, 58, maxTextW);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "700 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(info.detail, textX, 114, maxTextW);

  texture.needsUpdate = true;
}

export function createRackStoragePillTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(560, 88);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawRackStoragePill(
  target: DynamicCanvasTexture,
  summary: RackStorageSummary,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const bg =
    summary.status === "offline"
      ? "#310a10"
      : summary.hasNoout
        ? "#261804"
        : summary.status === "degraded"
          ? "#211807"
          : "#0c1f1a";

  ctx.fillStyle = bg;
  roundRect(ctx, 3, 3, w - 6, h - 6, 14);
  ctx.fill();

  ctx.strokeStyle = summary.accentHex;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Status glyph on left (● healthy / ◐ degraded / ✕ offline)
  const glyph =
    summary.status === "offline"
      ? "✕"
      : summary.status === "degraded"
        ? "!"
        : "✓";

  ctx.fillStyle = summary.accentHex;
  ctx.beginPath();
  ctx.arc(38, h * 0.5, 22, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#080d16";
  ctx.font = "900 32px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(glyph, 38, h * 0.52);

  const osdText = `${summary.upOsds}/${summary.totalOsds} OSDs`;
  ctx.fillStyle = "#f8fafc";
  ctx.font = "900 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(osdText, 76, h * 0.52, summary.hasNoout ? 245 : w - 96);

  if (summary.hasNoout) {
    // High-contrast NOOUT tag pill on right side of rack badge
    const pillW = 196;
    const pillX = w - pillW - 14;
    ctx.fillStyle = STORAGE_COLORS.nooutBorder;
    roundRect(ctx, pillX, 14, pillW, h - 28, 10);
    ctx.fill();

    ctx.fillStyle = "#1c1203";
    ctx.font = "900 34px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("NOOUT", pillX + pillW * 0.5, h * 0.52, pillW - 12);
  } else if (
    summary.maxFillLevel === "nearfull" ||
    summary.maxFillLevel === "backfillfull" ||
    summary.maxFillLevel === "full"
  ) {
    const pct = Math.round(summary.maxUsedFraction * 100);
    ctx.fillStyle =
      summary.maxFillLevel === "full"
        ? "#fca5a5"
        : summary.maxFillLevel === "backfillfull"
          ? "#fdba74"
          : "#fde68a";
    ctx.font = "800 34px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`max ${pct}%`, w - 20, h * 0.52, 180);
  }

  texture.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Self-healing scene textures (Lesson 9+, gated on selfHealing / hostStates / suspect / crashed)
// ---------------------------------------------------------------------------

function drawSelfHealVmBlockPlate(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  name: string,
  version: string,
  isNewVersion: boolean,
  lifecycle: NodeLifecycle,
  info: VmSelfHealPlateInfo,
): void {
  const isDead = info.mode === "dead";
  const isEmptyRecreated = info.mode === "empty-recreated";
  const isWorking = info.mode === "working";
  const isDimmed = lifecycle === "stopping" || lifecycle === "recreating";

  ctx.fillStyle = isDead
    ? "#181a22"
    : isEmptyRecreated
      ? "#0a1e1c"
      : isDimmed
        ? "#0b111c"
        : "#101929";
  roundRect(ctx, 4, 4, w - 8, h - 8, 20);
  ctx.fill();

  ctx.save();
  if (isEmptyRecreated) {
    ctx.setLineDash([22, 12]);
  }
  ctx.strokeStyle = isDead
    ? STATUS_COLORS.failed
    : isEmptyRecreated
      ? SELF_HEAL_COLORS.capEmptyRecreated
      : isWorking
        ? STATUS_COLORS.working
        : info.capacity && info.capacity.tone === "critical"
          ? STATUS_COLORS.failed
          : info.capacity && info.capacity.tone === "tight"
            ? SELF_HEAL_COLORS.capTight
            : isNewVersion
              ? STATUS_COLORS.newVersion
              : "#475569";
  ctx.lineWidth = isDead || isEmptyRecreated ? 12 : 10;
  ctx.stroke();
  ctx.restore();

  // Status LED dot in top-right corner
  const ledX = w - 42;
  const ledY = 48;
  ctx.beginPath();
  ctx.arc(ledX, ledY, 17, 0, Math.PI * 2);
  ctx.fillStyle = info.ledOff ? "#0f172a" : info.ledColorHex;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = info.ledOff ? "#475569" : "#ffffff";
  ctx.stroke();

  // Top band: VM name
  const nameFontPx =
    name.length > 24 ? 116 : name.length > 16 ? 128 : 140;
  ctx.fillStyle = isDead ? "#cbd5e1" : isDimmed ? "#94a3b8" : "#ffffff";
  ctx.font = `800 ${nameFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(name, 26, 68, w - 102);

  // Bottom band: dead badge, working badge, empty-recreated indicator, or per-cell capacity bar
  const pillX = 20;
  const pillY = 142;
  const pillW = w - 40;
  const pillH = 96;

  if (isDead) {
    ctx.fillStyle = "#5c1118";
    roundRect(ctx, pillX, pillY, pillW, pillH, 14);
    ctx.fill();
    ctx.strokeStyle = STATUS_COLORS.failed;
    ctx.lineWidth = 4;
    ctx.stroke();

    // Crisp red-white X glyph on left
    const cx = pillX + 42;
    const cy = pillY + pillH * 0.5;
    ctx.fillStyle = STATUS_COLORS.failed;
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 7;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx - 10, cy - 10);
    ctx.lineTo(cx + 10, cy + 10);
    ctx.moveTo(cx + 10, cy - 10);
    ctx.lineTo(cx - 10, cy + 10);
    ctx.stroke();

    ctx.fillStyle = "#fee2e2";
    ctx.font = "900 58px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(info.statusBadge, pillX + 76 + (pillW - 86) * 0.5, cy + 2, pillW - 96);
    return;
  }

  if (isWorking) {
    ctx.fillStyle = lifecycle === "recreating" ? "#0b253c" : "#251a05";
    roundRect(ctx, pillX, pillY, pillW, pillH, 14);
    ctx.fill();
    ctx.strokeStyle = info.ledColorHex;
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = lifecycle === "recreating" ? "#bae6fd" : "#fef08a";
    ctx.font = "900 54px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(info.statusBadge, pillX + pillW * 0.5, pillY + pillH * 0.52, pillW - 24);
    return;
  }

  if (info.capacity) {
    const cap = info.capacity;
    // Capacity bar container
    ctx.fillStyle = isEmptyRecreated ? "#082420" : "#0b1220";
    roundRect(ctx, pillX, pillY, pillW, pillH, 14);
    ctx.fill();
    ctx.strokeStyle = isEmptyRecreated ? SELF_HEAL_COLORS.capEmptyRecreated : "#334155";
    ctx.lineWidth = 4;
    ctx.stroke();

    // Inner fill bar
    const barX = pillX + 12;
    const barY = pillY + 12;
    const barW = pillW - 24;
    const barH = 34;
    ctx.fillStyle = "#162033";
    roundRect(ctx, barX, barY, barW, barH, 8);
    ctx.fill();

    if (cap.usedFraction > 0.005) {
      const fillW = Math.max(12, Math.round(barW * cap.usedFraction));
      ctx.fillStyle = cap.accentHex;
      roundRect(ctx, barX, barY, fillW, barH, 8);
      ctx.fill();
    }

    // 65% used (= 35% free headroom guideline) vertical tick
    const tickX = barX + Math.round(barW * HEADROOM_USED_THRESHOLD);
    ctx.strokeStyle = SELF_HEAL_COLORS.headroomMark;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(tickX, barY - 3);
    ctx.lineTo(tickX, barY + barH + 3);
    ctx.stroke();

    // Numeric / status readout below bar
    ctx.fillStyle = isEmptyRecreated
      ? "#a7f3d0"
      : cap.tone === "critical"
        ? "#fecaca"
        : cap.tone === "tight"
          ? "#fde68a"
          : "#e2e8f0";
    ctx.font = "800 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(cap.barLabel, pillX + pillW * 0.5, pillY + 72, pillW - 24);
    return;
  }

  // Non-worker VM: clean version badge pill
  ctx.fillStyle = isNewVersion ? STATUS_COLORS.newVersion : STATUS_COLORS.oldVersion;
  roundRect(ctx, pillX, pillY, pillW, pillH, 14);
  ctx.fill();
  ctx.fillStyle = "#040a14";
  const verFontPx = version.length > 10 ? 68 : 78;
  ctx.font = `800 ${verFontPx}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(version, pillX + pillW * 0.5, pillY + pillH * 0.52, pillW - 24);
}

export function createSuspectPodTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "rgba(30, 41, 59, 0.52)";
  ctx.fillRect(0, 0, 128, 128);

  // Dark backing rim + dashed yellow ghost border for high contrast on bright and dark rooms
  ctx.strokeStyle = "rgba(15, 23, 42, 0.82)";
  ctx.lineWidth = 14;
  ctx.strokeRect(8, 8, 112, 112);

  ctx.save();
  ctx.setLineDash([16, 10]);
  ctx.strokeStyle = "#fde68a";
  ctx.lineWidth = 9;
  ctx.strokeRect(8, 8, 112, 112);
  ctx.restore();

  // Subtle ghost badge center
  ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
  ctx.beginPath();
  ctx.arc(64, 64, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = "#fef08a";
  ctx.font = "900 46px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("?", 64, 66);

  return finalizeTexture(canvas, anisotropy);
}

export function createCrashedPodTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#7f1d1d";
  ctx.fillRect(0, 0, 128, 128);

  // Diagonal hazard stripes
  ctx.strokeStyle = "rgba(239, 68, 68, 0.45)";
  ctx.lineWidth = 10;
  for (let i = -128; i < 256; i += 28) {
    ctx.beginPath();
    ctx.moveTo(i, 128);
    ctx.lineTo(i + 128, 0);
    ctx.stroke();
  }

  // Crisp bright crimson outer border
  ctx.strokeStyle = "#fca5a5";
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 118, 118);

  // Dark center disc with crisp white X crash glyph
  ctx.fillStyle = "rgba(28, 6, 10, 0.94)";
  ctx.beginPath();
  ctx.arc(64, 64, 38, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = STATUS_COLORS.failed;
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 12;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(46, 46);
  ctx.lineTo(82, 82);
  ctx.moveTo(82, 46);
  ctx.lineTo(46, 82);
  ctx.stroke();

  return finalizeTexture(canvas, anisotropy);
}

export function createCrashBadgeTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(448, 128);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawCrashBadge(
  target: DynamicCanvasTexture,
  badge: CrashedPodBadgeInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "#31090e";
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();

  ctx.strokeStyle = STATUS_COLORS.failed;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Left red crash disc
  ctx.fillStyle = STATUS_COLORS.failed;
  ctx.beginPath();
  ctx.arc(42, 46, 22, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(33, 37);
  ctx.lineTo(51, 55);
  ctx.moveTo(51, 37);
  ctx.lineTo(33, 55);
  ctx.stroke();

  // Primary crash counter label
  ctx.fillStyle = "#fee2e2";
  ctx.font = "900 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(badge.label, 76, 40, w - 94);

  // Backoff countdown sublabel
  ctx.fillStyle = "#fde68a";
  ctx.font = "800 32px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  ctx.fillText(badge.sublabel, 76, 80, w - 94);

  // Backoff progress bar along bottom edge
  const barX = 18;
  const barY = h - 22;
  const barW = w - 36;
  const barH = 10;
  ctx.fillStyle = "#1c0a0d";
  roundRect(ctx, barX, barY, barW, barH, 5);
  ctx.fill();

  if (badge.restartInSeconds !== null) {
    const fillW = Math.max(8, Math.round(barW * Math.max(0, Math.min(1, badge.backoffProgress))));
    ctx.fillStyle = "#fbbf24";
    roundRect(ctx, barX, barY, fillW, barH, 5);
    ctx.fill();
  }

  texture.needsUpdate = true;
}

function getLayerToneColor(tone: LayerStripTone): { dot: string; fg: string } {
  switch (tone) {
    case "healthy":
      return { dot: "#22c55e", fg: "#bbf7d0" };
    case "working":
      return { dot: "#38bdf8", fg: "#e0f2fe" };
    case "failed":
      return { dot: STATUS_COLORS.failed, fg: "#fecaca" };
    case "muted":
      return { dot: "#94a3b8", fg: "#cbd5e1" };
    case "warning":
    default:
      return { dot: "#f59e0b", fg: "#fef08a" };
  }
}

export function createTwoLayerStripTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(768, 152);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawTwoLayerStrip(
  target: DynamicCanvasTexture,
  strip: TwoLayerStripState,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;
  const boxH = 128;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "rgba(8, 14, 26, 0.96)";
  roundRect(ctx, 4, 4, w - 8, boxH, 16);
  ctx.fill();

  const borderHex =
    strip.layer2Tone === "failed" || strip.layer1Tone === "failed"
      ? STATUS_COLORS.failed
      : strip.layer2Tone === "working" || strip.layer1Tone === "working"
        ? "#38bdf8"
        : "#f59e0b";
  ctx.strokeStyle = borderHex;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Pointer triangle toward the cell below
  ctx.fillStyle = borderHex;
  ctx.beginPath();
  ctx.moveTo(w * 0.5 - 16, boxH + 4);
  ctx.lineTo(w * 0.5 + 16, boxH + 4);
  ctx.lineTo(w * 0.5, h - 2);
  ctx.closePath();
  ctx.fill();

  // Subtle divider between Layer 1 and Layer 2
  ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(18, 4 + boxH * 0.5);
  ctx.lineTo(w - 18, 4 + boxH * 0.5);
  ctx.stroke();

  // Row 1: Workload / Instance layer
  const t1 = getLayerToneColor(strip.layer1Tone);
  ctx.fillStyle = t1.dot;
  ctx.beginPath();
  ctx.arc(32, 38, 11, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = t1.fg;
  ctx.font = "800 36px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(strip.layer1Text, 56, 39, w - 76);

  // Row 2: VM / Repairer layer
  const t2 = getLayerToneColor(strip.layer2Tone);
  ctx.fillStyle = t2.dot;
  ctx.beginPath();
  ctx.arc(32, 98, 11, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = t2.fg;
  ctx.font = "800 36px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(strip.layer2Text, 56, 99, w - 76);

  texture.needsUpdate = true;
}

export function createSelfHealBannerTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(1024, 152);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawSelfHealBanner(
  target: DynamicCanvasTexture,
  banner: SelfHealBannerVisual,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = banner.bgHex;
  roundRect(ctx, 4, 4, w - 8, h - 8, 22);
  ctx.fill();

  ctx.strokeStyle = banner.borderHex;
  ctx.lineWidth = banner.urgent ? 8 : 6;
  ctx.stroke();

  // Left status light circle
  const cx = 64;
  const cy = h * 0.5;
  ctx.fillStyle = banner.accentHex;
  ctx.beginPath();
  ctx.arc(cx, cy, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 4;
  ctx.stroke();

  const glyph =
    banner.state === "meltdown"
      ? "!"
      : banner.state === "disabled"
        ? "—"
        : banner.state === "blocked"
          ? "||"
          : banner.state === "scanning" || banner.state === "repairing"
            ? "↻"
            : "✓";
  ctx.fillStyle = banner.state === "meltdown" ? "#ffffff" : "#07111a";
  ctx.font = "900 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(glyph, cx, cy + 2);

  // Top row: Name + State pill + optional meltdown ratio pill
  const hasDetail = Boolean(banner.detail);
  const topY = hasDetail ? 48 : h * 0.52;

  ctx.fillStyle = "#f8fafc";
  ctx.font = "900 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(banner.name, 114, topY, 440);

  // State badge pill on right
  const ratioW = banner.ratioLabel ? 196 : 0;
  const statePillW = 228;
  const statePillX = w - statePillW - ratioW - (ratioW > 0 ? 32 : 20);
  const statePillY = hasDetail ? 18 : 34;
  const statePillH = hasDetail ? 56 : 84;

  ctx.fillStyle = banner.accentHex;
  roundRect(ctx, statePillX, statePillY, statePillW, statePillH, 12);
  ctx.fill();

  ctx.fillStyle = banner.state === "meltdown" ? "#ffffff" : "#061018";
  ctx.font = "900 34px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(
    banner.stateLabel,
    statePillX + statePillW * 0.5,
    statePillY + statePillH * 0.53,
    statePillW - 14,
  );

  if (banner.ratioLabel) {
    const rx = w - ratioW - 20;
    ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
    roundRect(ctx, rx, statePillY, ratioW, statePillH, 12);
    ctx.fill();
    ctx.strokeStyle = banner.borderHex;
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#f8fafc";
    ctx.font = "800 32px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText(
      banner.ratioLabel,
      rx + ratioW * 0.5,
      statePillY + statePillH * 0.53,
      ratioW - 12,
    );
  }

  // Subtitle detail (last alert / status)
  if (hasDetail) {
    ctx.fillStyle = banner.urgent ? "#fecaca" : "#cbd5e1";
    ctx.font = "700 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(banner.detail, 114, 108, w - 140);
  }

  texture.needsUpdate = true;
}

export function createRackAzCapacityPillTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(640, 128);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawRackAzCapacityPill(
  target: DynamicCanvasTexture,
  summary: RackAzCapacitySummary,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const bg =
    summary.tone === "offline"
      ? "#310a10"
      : summary.tone === "critical"
        ? "#2a0c11"
        : summary.tone === "tight"
          ? "#231906"
          : "#091c1a";
  ctx.fillStyle = bg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();

  ctx.strokeStyle = summary.accentHex;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Top line: AZ headline left + detail right
  ctx.fillStyle = "#f8fafc";
  ctx.font = "900 36px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(summary.headline, 22, 36, 300);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "700 28px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  ctx.textAlign = "right";
  ctx.fillText(summary.detail, w - 22, 36, 290);

  // Bottom horizontal capacity bar with 65% used (= 35% free) guideline tick
  const barX = 22;
  const barY = 66;
  const barW = w - 44;
  const barH = 34;

  ctx.fillStyle = "#111b2c";
  roundRect(ctx, barX, barY, barW, barH, 8);
  ctx.fill();

  if (summary.healthyCells > 0 && summary.usedFraction > 0.005) {
    const fillW = Math.max(12, Math.round(barW * summary.usedFraction));
    ctx.fillStyle = summary.accentHex;
    roundRect(ctx, barX, barY, fillW, barH, 8);
    ctx.fill();
  } else if (summary.healthyCells === 0) {
    // Hatched offline pattern
    ctx.save();
    ctx.beginPath();
    roundRect(ctx, barX, barY, barW, barH, 8);
    ctx.clip();
    ctx.strokeStyle = "rgba(239, 68, 68, 0.55)";
    ctx.lineWidth = 8;
    for (let x = barX - barH; x < barX + barW + barH; x += 24) {
      ctx.beginPath();
      ctx.moveTo(x, barY + barH);
      ctx.lineTo(x + barH, barY);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 65% used / 35% free guideline tick + tiny crisp "35% free" mark
  const tickX = barX + Math.round(barW * HEADROOM_USED_THRESHOLD);
  ctx.strokeStyle = SELF_HEAL_COLORS.headroomMark;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(tickX, barY - 4);
  ctx.lineTo(tickX, barY + barH + 4);
  ctx.stroke();

  ctx.fillStyle = "#e2e8f0";
  ctx.font = "800 20px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("35% free", tickX + 8, barY + barH * 0.52, barW - (tickX - barX) - 12);

  texture.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Lesson 10: Kubernetes capacity & scheduling procedural canvas textures
// ---------------------------------------------------------------------------

export function createCapacityBarsTexture(
  formFactor: FormFactor,
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = formFactor === "1U" ? makeCanvas(512, 128) : makeCanvas(512, 224);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

function drawDualResourceBarRow(
  ctx: CanvasRenderingContext2D,
  metric: ResourceBarMetric,
  x: number,
  y: number,
  w: number,
  rowH: number,
  compact: boolean,
): void {
  const labelW = compact ? 62 : 76;
  const readoutW = compact ? 136 : 162;
  const barX = x + labelW;
  const barW = Math.max(80, w - labelW - readoutW - 14);
  const barH = compact ? Math.max(24, rowH - 12) : Math.max(40, rowH - 22);
  const barY = y + (rowH - barH) * 0.5;

  // Resource label on left ("CPU" / "MEM")
  ctx.fillStyle = "#f8fafc";
  ctx.font = `900 ${compact ? 26 : 34}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(metric.label, x + 2, y + rowH * 0.52, labelW - 6);

  // Bar track background
  ctx.fillStyle = CAPACITY_COLORS.barTrack;
  roundRect(ctx, barX, barY, barW, barH, compact ? 5 : 8);
  ctx.fill();

  // Solid "requested" bar (spans full bar height so the requested footprint is unmistakable)
  const reqW = Math.round(barW * metric.requestedFraction);
  if (reqW > 2) {
    ctx.fillStyle = metric.reqColorHex;
    roundRect(ctx, barX, barY, Math.max(6, reqW), barH, compact ? 5 : 8);
    ctx.fill();
  }

  // Subtle diagonal hatch across the idle-but-requested gap [used .. requested]
  const usedW = Math.round(barW * metric.usedFraction);
  if (reqW - usedW >= 18) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(barX + usedW, barY, reqW - usedW, barH);
    ctx.clip();
    ctx.strokeStyle = "rgba(9, 14, 24, 0.42)";
    ctx.lineWidth = compact ? 4 : 6;
    const step = compact ? 14 : 18;
    for (let sx = barX + usedW - barH; sx < barX + reqW + barH; sx += step) {
      ctx.beginPath();
      ctx.moveTo(sx, barY + barH);
      ctx.lineTo(sx + barH, barY);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Lighter "used" bar: crisp bright bar spanning lower/inner band with high-contrast cap tick
  if (usedW > 1) {
    const useH = Math.max(10, Math.round(barH * 0.52));
    const useY = barY + barH - useH - (compact ? 2 : 3);
    ctx.fillStyle = metric.useColorHex;
    roundRect(ctx, barX + 2, useY, Math.max(6, usedW - 2), useH, compact ? 3 : 5);
    ctx.fill();

    // Bright vertical cap line marking real usage edge
    const capX = Math.min(barX + barW - 2, barX + Math.max(4, usedW));
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(capX - 2, barY + 2, 4, barH - 4);
  }

  // Crisp subtle 50% reference notch
  ctx.strokeStyle = "rgba(226, 232, 240, 0.28)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(barX + barW * 0.5, barY + 2);
  ctx.lineTo(barX + barW * 0.5, barY + barH - 2);
  ctx.stroke();

  // Crisp outer track border
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 2;
  roundRect(ctx, barX, barY, barW, barH, compact ? 5 : 8);
  ctx.stroke();

  // Prominent vertical white Allocatable (100%) boundary line at right end of bar
  const allocX = barX + barW;
  ctx.strokeStyle = CAPACITY_COLORS.allocLine;
  ctx.lineWidth = compact ? 4 : 5;
  ctx.beginPath();
  ctx.moveTo(allocX, barY - (compact ? 3 : 5));
  ctx.lineTo(allocX, barY + barH + (compact ? 3 : 5));
  ctx.stroke();

  // Numeric readout on right: req% / use%
  const rx = barX + barW + 10;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (compact) {
    ctx.fillStyle = metric.reqColorHex;
    ctx.font = "900 22px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    ctx.fillText(`${metric.requestedPct}%`, rx, y + rowH * 0.34, readoutW);
    ctx.fillStyle = metric.useColorHex;
    ctx.font = "800 20px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    ctx.fillText(`${metric.usedPct}%u`, rx, y + rowH * 0.72, readoutW);
  } else {
    ctx.fillStyle = metric.reqColorHex;
    ctx.font = "900 28px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    ctx.fillText(`req ${metric.requestedPct}%`, rx, y + rowH * 0.32, readoutW);
    ctx.fillStyle = metric.useColorHex;
    ctx.font = "800 26px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    ctx.fillText(`use ${metric.usedPct}%`, rx, y + rowH * 0.72, readoutW);
  }
}

export function drawCapacityBars(
  target: DynamicCanvasTexture,
  info: ServerCapacityBarsInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;
  const compact = h <= 140;

  ctx.clearRect(0, 0, w, h);

  // Dark high-contrast backing plate (reads sharply in Daylight, Simple, and Night)
  ctx.fillStyle = info.hasMemoryPressure ? "#221504" : CAPACITY_COLORS.barPlateBg;
  roundRect(ctx, 2, 2, w - 4, h - 4, compact ? 10 : 14);
  ctx.fill();

  const borderColor = info.hasMemoryPressure
    ? CAPACITY_COLORS.pressureAmber
    : info.cpu.isIdleButFull
      ? CAPACITY_COLORS.reqHigh
      : CAPACITY_COLORS.barPlateBorder;
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = info.hasMemoryPressure ? 5 : 3;
  ctx.stroke();

  if (compact) {
    if (info.memory) {
      drawDualResourceBarRow(ctx, info.cpu, 12, 8, w - 24, 54, true);
      drawDualResourceBarRow(ctx, info.memory, 12, 64, w - 24, 54, true);
    } else {
      drawDualResourceBarRow(ctx, info.cpu, 12, 24, w - 24, 80, true);
    }
    texture.needsUpdate = true;
    return;
  }

  // Compact top legend strip on 2U server faces: solid REQ | lighter USE | white ALLOC
  ctx.fillStyle = CAPACITY_COLORS.reqNormal;
  roundRect(ctx, 14, 12, 16, 14, 3);
  ctx.fill();
  ctx.fillStyle = "#cbd5e1";
  ctx.font = "800 18px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("REQ", 36, 20);

  ctx.fillStyle = CAPACITY_COLORS.useBar;
  roundRect(ctx, 92, 12, 16, 14, 3);
  ctx.fill();
  ctx.fillStyle = "#cbd5e1";
  ctx.fillText("USE", 114, 20);

  ctx.fillStyle = CAPACITY_COLORS.allocLine;
  ctx.fillRect(172, 10, 4, 18);
  ctx.fillStyle = "#cbd5e1";
  ctx.fillText("ALLOC", 184, 20);

  if (info.cpu.isIdleButFull) {
    ctx.fillStyle = "#fef08a";
    ctx.font = "900 18px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText("IDLE GAP", w - 16, 20);
  }

  if (info.memory) {
    drawDualResourceBarRow(ctx, info.cpu, 12, 36, w - 24, 86, false);
    drawDualResourceBarRow(ctx, info.memory, 12, 126, w - 24, 86, false);
  } else {
    drawDualResourceBarRow(ctx, info.cpu, 12, 68, w - 24, 104, false);
  }

  texture.needsUpdate = true;
}

export function createMemoryPressureBadgeTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(560, 104);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawMemoryPressureBadge(
  target: DynamicCanvasTexture,
  conditions: readonly NodePressureCondition[],
  hasNoScheduleTaint: boolean,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = CAPACITY_COLORS.pressureBg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();

  ctx.strokeStyle = CAPACITY_COLORS.pressureAmber;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Left no-entry taint circle-slash icon (⊘)
  const cx = 50;
  const cy = h * 0.5;
  const r = 28;
  ctx.fillStyle = "#450a0a";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = CAPACITY_COLORS.pressureTaintRed;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  // Horizontal/diagonal no-entry slash bar
  ctx.strokeStyle = "#fecaca";
  ctx.lineWidth = 8;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - 17, cy - 17);
  ctx.lineTo(cx + 17, cy + 17);
  ctx.stroke();

  const headline = conditions.length > 0 ? conditions.join(" · ") : "MemoryPressure";
  ctx.fillStyle = "#fef3c7";
  ctx.font = "900 40px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const rightPad = hasNoScheduleTaint ? 168 : 22;
  ctx.fillText(headline, 94, h * 0.52, w - 94 - rightPad);

  if (hasNoScheduleTaint) {
    const pillW = 148;
    const pillX = w - pillW - 14;
    ctx.fillStyle = "#78350f";
    roundRect(ctx, pillX, 20, pillW, h - 40, 10);
    ctx.fill();
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#fef08a";
    ctx.font = "800 24px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("NoSchedule", pillX + pillW * 0.5, h * 0.52, pillW - 12);
  }

  texture.needsUpdate = true;
}

export function createCapacityPendingHeaderTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(768, 96);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawCapacityPendingHeader(
  target: DynamicCanvasTexture,
  pendingCount: number,
  primaryReason?: string,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;
  const active = pendingCount > 0;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = active ? "#1e1406" : "#0e1522";
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();

  ctx.strokeStyle =
    active && primaryReason
      ? STATUS_COLORS.failed
      : active
        ? CAPACITY_COLORS.pendingTrayRimActive
        : CAPACITY_COLORS.pendingTrayRimIdle;
  ctx.lineWidth = 5;
  ctx.stroke();

  // Clock icon on left
  ctx.strokeStyle = active ? CAPACITY_COLORS.pendingTrayRimActive : "#64748b";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(46, h * 0.5, 20, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(46, h * 0.5 - 11);
  ctx.lineTo(46, h * 0.5 + 1);
  ctx.lineTo(56, h * 0.5 + 8);
  ctx.stroke();

  ctx.fillStyle = active ? "#fef3c7" : "#cbd5e1";
  ctx.font = "900 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("PENDING TRAY", 80, h * 0.52, 300);

  // Count pill on right
  const countText =
    pendingCount === 0
      ? "0 WAITING"
      : pendingCount === 1
        ? "1 POD WAITING"
        : `${pendingCount} PODS WAITING`;
  const pillW = 290;
  const pillX = w - pillW - 16;
  ctx.fillStyle = active ? CAPACITY_COLORS.pendingTrayRimActive : "#1e293b";
  roundRect(ctx, pillX, 16, pillW, h - 32, 10);
  ctx.fill();

  ctx.fillStyle = active ? "#0d0902" : "#94a3b8";
  ctx.font = "900 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(countText, pillX + pillW * 0.5, h * 0.52, pillW - 18);

  texture.needsUpdate = true;
}

export function createPendingReasonChipTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(384, 88);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawPendingReasonChip(
  target: DynamicCanvasTexture,
  chip: PendingPodChipInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = chip.isNominated ? "#0b1e33" : "#1f0d10";
  roundRect(ctx, 3, 3, w - 6, h - 6, 14);
  ctx.fill();

  ctx.strokeStyle = chip.isNominated ? "#38bdf8" : STATUS_COLORS.failed;
  ctx.lineWidth = 5;
  ctx.stroke();

  // Workload color dot
  ctx.fillStyle = chip.colorHex;
  ctx.beginPath();
  ctx.arc(28, h * 0.5, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top line: concise reason chip
  ctx.fillStyle = chip.isNominated ? "#e0f2fe" : "#fecaca";
  ctx.font = "900 30px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(chip.reasonChip, 50, h * 0.36, w - 62);

  // Subtle workload name below
  ctx.fillStyle = "#cbd5e1";
  ctx.font = "700 22px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(chip.workloadName, 50, h * 0.74, w - 62);

  texture.needsUpdate = true;
}

export function createPodQosTexture(
  qos: QosClass,
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#f4f7fb";
  ctx.fillRect(0, 0, 128, 128);

  if (qos === "Guaranteed") {
    // Solid bold double border
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 14;
    ctx.strokeRect(7, 7, 114, 114);

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 5;
    ctx.strokeRect(17, 17, 94, 94);
  } else if (qos === "Burstable") {
    // Bold dashed border with dark backing for crisp contrast in both bright & dark rooms
    ctx.strokeStyle = "rgba(15, 23, 42, 0.25)";
    ctx.lineWidth = 12;
    ctx.strokeRect(8, 8, 112, 112);

    ctx.save();
    ctx.setLineDash([22, 14]);
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 13;
    ctx.strokeRect(8, 8, 112, 112);

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 4;
    ctx.strokeRect(18, 18, 92, 92);
    ctx.restore();
  } else {
    // BestEffort: bold dotted border around all 4 edges
    ctx.strokeStyle = "rgba(15, 23, 42, 0.16)";
    ctx.lineWidth = 10;
    ctx.strokeRect(9, 9, 110, 110);

    const drawDot = (dx: number, dy: number) => {
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.arc(dx, dy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(dx, dy, 2.5, 0, Math.PI * 2);
      ctx.fill();
    };
    const steps = 6;
    for (let i = 0; i <= steps; i++) {
      const p = 10 + (i / steps) * 108;
      drawDot(p, 10);
      drawDot(p, 118);
      if (i > 0 && i < steps) {
        drawDot(10, p);
        drawDot(118, p);
      }
    }
  }

  return finalizeTexture(canvas, anisotropy);
}

export function createPriorityChevronTexture(
  tier: "high" | "critical",
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 72);
  const ctx = canvas.getContext("2d")!;

  ctx.clearRect(0, 0, 128, 72);
  ctx.fillStyle = tier === "critical" ? "#3b0d06" : "#0f172a";
  roundRect(ctx, 4, 4, 120, 64, 14);
  ctx.fill();

  ctx.strokeStyle =
    tier === "critical"
      ? CAPACITY_COLORS.priorityCritical
      : CAPACITY_COLORS.priorityHigh;
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.fillStyle =
    tier === "critical" ? "#fef08a" : CAPACITY_COLORS.priorityHigh;
  ctx.font = "900 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(tier === "critical" ? "▲▲" : "▲", 64, 38, 108);

  return finalizeTexture(canvas, anisotropy);
}

export function createQosLegendTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(960, 88);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawQosLegend(
  target: DynamicCanvasTexture,
  showPriority: boolean,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "rgba(10, 16, 27, 0.94)";
  roundRect(ctx, 3, 3, w - 6, h - 6, 14);
  ctx.fill();
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 4;
  ctx.stroke();

  const cy = h * 0.5;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  // QoS prefix
  ctx.fillStyle = "#94a3b8";
  ctx.font = "800 26px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("QoS", 20, cy + 1);

  const drawSampleBox = (bx: number, qos: QosClass) => {
    const sz = 36;
    const by = cy - sz * 0.5;
    ctx.fillStyle = "#56B4E9";
    ctx.fillRect(bx, by, sz, sz);
    ctx.save();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 5;
    if (qos === "Burstable") {
      ctx.setLineDash([9, 5]);
      ctx.strokeRect(bx, by, sz, sz);
    } else if (qos === "BestEffort") {
      ctx.setLineDash([4, 5]);
      ctx.strokeRect(bx, by, sz, sz);
    } else {
      ctx.strokeRect(bx, by, sz, sz);
    }
    ctx.restore();
  };

  // Guaranteed (solid)
  drawSampleBox(86, "Guaranteed");
  ctx.fillStyle = "#f8fafc";
  ctx.font = "800 26px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("Guaranteed", 132, cy + 1);

  // Burstable (dashed)
  drawSampleBox(294, "Burstable");
  ctx.fillText("Burstable", 340, cy + 1);

  // BestEffort (dotted)
  drawSampleBox(486, "BestEffort");
  ctx.fillText("BestEffort", 532, cy + 1);

  if (showPriority) {
    // Divider
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(680, 18);
    ctx.lineTo(680, h - 18);
    ctx.stroke();

    ctx.fillStyle = CAPACITY_COLORS.priorityHigh;
    ctx.font = "900 26px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText("▲ High", 700, cy + 1);

    ctx.fillStyle = CAPACITY_COLORS.priorityCritical;
    ctx.fillText("▲▲ System", 808, cy + 1);
  }

  texture.needsUpdate = true;
}

export function createEvictedHuskTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#475569";
  ctx.fillRect(0, 0, 128, 128);

  // Subtle muted diagonal stripes
  ctx.strokeStyle = "rgba(15, 23, 42, 0.42)";
  ctx.lineWidth = 10;
  for (let i = -128; i < 256; i += 28) {
    ctx.beginPath();
    ctx.moveTo(i, 128);
    ctx.lineTo(i + 128, 0);
    ctx.stroke();
  }

  // Desaturated dashed border
  ctx.save();
  ctx.setLineDash([14, 10]);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 8;
  ctx.strokeRect(6, 6, 116, 116);
  ctx.restore();

  // Muted X husk glyph
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 10;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(42, 42);
  ctx.lineTo(86, 86);
  ctx.moveTo(86, 42);
  ctx.lineTo(42, 86);
  ctx.stroke();

  return finalizeTexture(canvas, anisotropy);
}

export function createEvictedPileBadgeTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(320, 76);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawEvictedPileBadge(
  target: DynamicCanvasTexture,
  badge: EvictedPileBadgeInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = CAPACITY_COLORS.evictedBg;
  roundRect(ctx, 3, 3, w - 6, h - 6, 12);
  ctx.fill();

  ctx.strokeStyle = CAPACITY_COLORS.evictedEdge;
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = "#e2e8f0";
  ctx.font = "800 34px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(badge.label, w * 0.5, h * 0.52, w - 20);

  texture.needsUpdate = true;
}

export function createOomBadgeTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(480, 136);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawOomBadge(
  target: DynamicCanvasTexture,
  badge: OomPodBadgeInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = badge.flashStrength > 0.35 ? "#5a0b12" : CAPACITY_COLORS.oomBg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();

  ctx.strokeStyle =
    badge.flashStrength > 0.35 ? CAPACITY_COLORS.oomFlash : CAPACITY_COLORS.oomRed;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Left red OOM/crash emblem
  ctx.fillStyle = CAPACITY_COLORS.oomRed;
  ctx.beginPath();
  ctx.arc(42, 48, 23, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.font = "900 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("!", 42, 50);

  // Status label (OOMKilled / CrashLoopBackOff)
  ctx.fillStyle = "#fee2e2";
  ctx.font = "900 36px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(badge.statusLabel, 78, 38, w - 94);

  // Restart counter + back-off countdown
  const countdownText =
    badge.restartInSeconds === null
      ? `Restarts: ${badge.crashCount}`
      : badge.restartInSeconds <= 0.5
        ? `Restarts: ${badge.crashCount} · ↻ restarting`
        : `Restarts: ${badge.crashCount} · ↻ ${formatSimDuration(badge.restartInSeconds)}`;
  ctx.fillStyle = "#fde68a";
  ctx.font = "800 28px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  ctx.fillText(countdownText, 78, 82, w - 94);

  // Backoff countdown bar along bottom
  const barX = 18;
  const barY = h - 22;
  const barW = w - 36;
  const barH = 10;
  ctx.fillStyle = "#1c0a0d";
  roundRect(ctx, barX, barY, barW, barH, 5);
  ctx.fill();

  if (badge.restartInSeconds !== null) {
    const fillW = Math.max(8, Math.round(barW * Math.max(0, Math.min(1, badge.backoffProgress))));
    ctx.fillStyle = "#fbbf24";
    roundRect(ctx, barX, barY, fillW, barH, 5);
    ctx.fill();
  }

  texture.needsUpdate = true;
}

export function createPreemptedLabelTexture(
  anisotropy: number,
): DynamicCanvasTexture {
  const canvas = makeCanvas(448, 108);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawPreemptedLabel(
  target: DynamicCanvasTexture,
  workloadName: string,
  colorHex: string,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = CAPACITY_COLORS.preemptBg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 16);
  ctx.fill();

  ctx.strokeStyle = CAPACITY_COLORS.preemptAccent;
  ctx.lineWidth = 6;
  ctx.stroke();

  // Workload color dot
  ctx.fillStyle = colorHex;
  ctx.beginPath();
  ctx.arc(38, h * 0.5, 14, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = "#fef08a";
  ctx.font = "900 38px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Preempted", 68, h * 0.36, w - 86);

  ctx.fillStyle = "#fed7aa";
  ctx.font = "700 26px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(workloadName, 68, h * 0.75, w - 86);

  texture.needsUpdate = true;
}

export function createHpaGaugeTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(576, 152);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawHpaGauge(
  target: DynamicCanvasTexture,
  gauge: HpaGaugeInfo,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const accent = gauge.isLimited
    ? CAPACITY_COLORS.hpaLimited
    : CAPACITY_COLORS.hpaNormal;
  ctx.fillStyle = gauge.isLimited
    ? CAPACITY_COLORS.hpaLimitedBg
    : CAPACITY_COLORS.hpaNormalBg;
  roundRect(ctx, 4, 4, w - 8, h - 8, 18);
  ctx.fill();

  ctx.strokeStyle = accent;
  ctx.lineWidth = gauge.isLimited ? 7 : 5;
  ctx.stroke();

  // Top row: workload color dot + "HPA · <name>" + CPU target pill
  ctx.fillStyle = gauge.colorHex;
  ctx.beginPath();
  ctx.arc(32, 38, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#f8fafc";
  ctx.font = "900 32px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`HPA · ${gauge.workloadName}`, 54, 39, 320);

  const cpuText =
    gauge.currentCpuPercent !== null
      ? `CPU ${Math.round(gauge.currentCpuPercent)}%/${gauge.targetCpuPercent}%`
      : `CPU <unknown>/${gauge.targetCpuPercent}%`;
  const pillW = 180;
  const pillX = w - pillW - 16;
  ctx.fillStyle = gauge.isLimited ? "#78350f" : "#112e36";
  roundRect(ctx, pillX, 16, pillW, 42, 10);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = gauge.isLimited ? "#fef08a" : "#ccfbf1";
  ctx.font = "800 22px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  ctx.textAlign = "center";
  ctx.fillText(cpuText, pillX + pillW * 0.5, 38, pillW - 12);

  // Middle row: replica bar (current / min / max) with min tick and ceiling cap
  const barX = 20;
  const barY = 72;
  const barW = w - 40;
  const barH = 26;
  ctx.fillStyle = "#0f172a";
  roundRect(ctx, barX, barY, barW, barH, 7);
  ctx.fill();

  const maxRep = Math.max(1, gauge.maxReplicas);
  const curFrac = Math.max(0, Math.min(1, gauge.currentReplicas / maxRep));
  const minFrac = Math.max(0, Math.min(1, gauge.minReplicas / maxRep));

  if (curFrac > 0) {
    ctx.fillStyle = accent;
    roundRect(ctx, barX, barY, Math.max(10, Math.round(barW * curFrac)), barH, 7);
    ctx.fill();
  }

  // Min replicas tick mark
  const minX = barX + Math.round(barW * minFrac);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(minX, barY - 4);
  ctx.lineTo(minX, barY + barH + 4);
  ctx.stroke();

  // Max ceiling wall line
  const maxX = barX + barW;
  ctx.strokeStyle = gauge.isLimited ? "#fef08a" : "#94a3b8";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(maxX, barY - 5);
  ctx.lineTo(maxX, barY + barH + 5);
  ctx.stroke();

  // Bottom row: "cur / min / max" readout + ceiling warning if limitedReason is set
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "800 26px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  ctx.textAlign = "left";
  const pendingTag =
    gauge.pendingReplicas > 0 ? ` (${gauge.pendingReplicas} pending)` : "";
  ctx.fillText(
    `${gauge.currentReplicas} / min ${gauge.minReplicas} / max ${gauge.maxReplicas}${pendingTag}`,
    20,
    124,
    gauge.isLimited ? 340 : w - 40,
  );

  if (gauge.isLimited && gauge.limitedReason) {
    ctx.fillStyle = "#fde68a";
    ctx.font = "900 24px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`⚠ ${gauge.limitedReason}`, w - 18, 124, 210);
  }

  texture.needsUpdate = true;
}
