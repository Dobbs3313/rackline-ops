import * as THREE from "three";
import { STATUS_COLORS, type FormFactor, type NodeLifecycle } from "../core/contracts";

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

      // Subtle perforated floor pattern in center of alternate tiles
      if ((tx + ty) % 2 === 0) {
        ctx.fillStyle = "#162133";
        for (let py = 24; py <= tileSize - 24; py += 16) {
          for (let px = 24; px <= tileSize - 24; px += 16) {
            ctx.fillRect(x + px - 1, y + py - 1, 3, 3);
          }
        }
      }

      // Corner fastener dots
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

  // Inner metallic rail edge
  ctx.fillStyle = "#222b3a";
  ctx.fillRect(46, 0, 12, 512);

  // Subtle U-slot notches (42 intervals across height)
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

export function createRackHeaderTexture(
  label: string,
  accentHex: string,
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = makeCanvas(512, 112);
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#0f1520";
  ctx.fillRect(0, 0, 512, 112);

  // Top glowing accent rule
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, 512, 10);

  // Subtle border
  ctx.strokeStyle = "#243044";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 10, 508, 100);

  // Label text
  ctx.fillStyle = "#f1f5f9";
  ctx.font = "700 54px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label.toUpperCase(), 256, 62, 470);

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
  ctx.fillStyle = "#161d28";
  ctx.fillRect(0, 0, width, height);

  // Top and bottom bevel lines
  ctx.fillStyle = "#2b3547";
  ctx.fillRect(0, 0, width, 4);
  ctx.fillStyle = "#0b0f17";
  ctx.fillRect(0, height - 4, width, 4);

  // Left section (0..410): SFF Hot-swap Drive Bays (4 cols x 1 or 2 rows)
  const bayCols = 4;
  const bayRows = is2U ? 2 : 1;
  const startX = 18;
  const endX = 418;
  const gapX = 10;
  const gapY = 12;
  const padY = 14;
  const bayW = (endX - startX - gapX * (bayCols - 1)) / bayCols;
  const bayH = (height - padY * 2 - gapY * (bayRows - 1)) / bayRows;

  for (let row = 0; row < bayRows; row++) {
    for (let col = 0; col < bayCols; col++) {
      const bx = startX + col * (bayW + gapX);
      const by = padY + row * (bayH + gapY);

      ctx.fillStyle = "#1d2635";
      roundRect(ctx, bx, by, bayW, bayH, 6);
      ctx.fill();

      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Drive vent grille lines
      ctx.fillStyle = "#0c111a";
      const ventX = bx + 10;
      const ventW = bayW - 34;
      for (let vy = by + 16; vy < by + bayH - 14; vy += 11) {
        ctx.fillRect(ventX, vy, ventW, 5);
      }

      // Metallic release latch on right side of bay
      ctx.fillStyle = "#475569";
      roundRect(ctx, bx + bayW - 18, by + 10, 10, bayH - 20, 3);
      ctx.fill();
    }
  }

  // Center section (432..676): Clean geometric cooling bezel (no vendor logo)
  const bezelX = 432;
  const bezelW = 244;
  ctx.fillStyle = "#111722";
  roundRect(ctx, bezelX, 12, bezelW, height - 24, 8);
  ctx.fill();
  ctx.strokeStyle = "#293548";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Honeycomb / slot perforation pattern
  ctx.fillStyle = "#080c13";
  const slotCols = 11;
  const slotRows = is2U ? 7 : 3;
  const slotGapX = 20;
  const slotGapY = is2U ? 26 : 26;
  const slotStartX = bezelX + 18;
  const slotStartY = is2U ? 30 : 28;
  for (let r = 0; r < slotRows; r++) {
    for (let c = 0; c < slotCols; c++) {
      const sx = slotStartX + c * slotGapX + (r % 2 === 1 ? 6 : 0);
      const sy = slotStartY + r * slotGapY;
      if (sx + 10 < bezelX + bezelW - 12) {
        roundRect(ctx, sx, sy, 10, 12, 3);
        ctx.fill();
      }
    }
  }

  // Right section (690..958): Recessed bay for nameplate & version badge
  ctx.fillStyle = "#0d121b";
  roundRect(ctx, 690, 10, 270, height - 20, 6);
  ctx.fill();
  ctx.strokeStyle = "#263244";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Right ear (968..1012): Recessed housing for Health + Identify LEDs
  ctx.fillStyle = "#101622";
  roundRect(ctx, 968, 12, 42, height - 24, 6);
  ctx.fill();
  ctx.strokeStyle = "#2b374b";
  ctx.lineWidth = 2;
  ctx.stroke();

  return finalizeTexture(canvas, anisotropy);
}

export interface DynamicCanvasTexture {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
}

export function createNodePlateTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(512, 128);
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
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  const isFailed = lifecycle === "failed";
  const isOff = lifecycle === "rebooting";

  // Plate background
  ctx.fillStyle = isFailed ? "#260b0e" : isOff ? "#090c12" : "#0d1420";
  roundRect(ctx, 2, 2, w - 4, h - 4, 12);
  ctx.fill();

  ctx.strokeStyle = isFailed
    ? STATUS_COLORS.failed
    : isNewVersion
      ? STATUS_COLORS.newVersion
      : "#334155";
  ctx.lineWidth = 4;
  ctx.stroke();

  // Node name on left half
  ctx.fillStyle = isOff ? "#64748b" : "#f8fafc";
  ctx.font = "700 50px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(name, 18, h * 0.52, 224);

  // Version badge pill on right half
  const badgeX = 252;
  const badgeY = 18;
  const badgeW = w - badgeX - 16;
  const badgeH = h - 36;

  const badgeColor = isNewVersion
    ? STATUS_COLORS.newVersion
    : STATUS_COLORS.oldVersion;

  ctx.fillStyle = isOff ? "#1f2937" : badgeColor;
  roundRect(ctx, badgeX, badgeY, badgeW, badgeH, 14);
  ctx.fill();

  const label = isNewVersion ? `✓ ${version}` : version;
  ctx.fillStyle = isOff ? "#94a3b8" : "#06101d";
  ctx.font = "800 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, badgeX + badgeW * 0.5, h * 0.52, badgeW - 18);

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

  // Warning triangle icon on left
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

  // Text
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

  // Octagon warning icon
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

export function createPendingSignTexture(anisotropy: number): DynamicCanvasTexture {
  const canvas = makeCanvas(512, 192);
  const ctx = canvas.getContext("2d")!;
  const texture = finalizeTexture(canvas, anisotropy);
  return { canvas, ctx, texture };
}

export function drawPendingSign(
  target: DynamicCanvasTexture,
  pendingCount: number,
): void {
  const { ctx, canvas, texture } = target;
  const w = canvas.width;
  const h = canvas.height;
  const active = pendingCount > 0;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = active ? "#1a1408" : "#0e1522";
  roundRect(ctx, 4, 4, w - 8, h - 8, 18);
  ctx.fill();

  ctx.strokeStyle = active ? STATUS_COLORS.cordoned : "#334155";
  ctx.lineWidth = 6;
  ctx.stroke();

  // Queue / clock icon on left
  ctx.strokeStyle = active ? STATUS_COLORS.cordoned : "#64748b";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(68, 72, 28, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(68, 56);
  ctx.lineTo(68, 74);
  ctx.lineTo(82, 82);
  ctx.stroke();

  // Main "PENDING" title
  ctx.fillStyle = active ? "#fef3c7" : "#cbd5e1";
  ctx.font = "800 54px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("PENDING", 118, 74, 360);

  // Count subtitle pill
  const pillColor = active ? STATUS_COLORS.cordoned : "#1e293b";
  const textColor = active ? "#0d0902" : "#94a3b8";
  ctx.fillStyle = pillColor;
  roundRect(ctx, 36, 122, w - 72, 46, 10);
  ctx.fill();

  const subtitle =
    pendingCount === 1 ? "1 POD UNSCHEDULED" : `${pendingCount} PODS UNSCHEDULED`;
  ctx.fillStyle = textColor;
  ctx.font = "800 28px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(subtitle, w * 0.5, 146, w - 96);

  texture.needsUpdate = true;
}

export function createPodTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext("2d")!;

  // White/bright center multiplied by WORKLOAD_PALETTE instanceColor
  ctx.fillStyle = "#f4f7fb";
  ctx.fillRect(0, 0, 128, 128);

  // Crisp subtle edge bevel so adjacent pods read as distinct cubes
  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 118, 118);

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, 100, 100);

  return finalizeTexture(canvas, anisotropy);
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
