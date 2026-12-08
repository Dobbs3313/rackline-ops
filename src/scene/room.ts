import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { RoomStyle } from "../core/contracts";
import { createFloorTexture } from "./textures";

// ---------------------------------------------------------------------------
// Constants & hall geometry envelope
// ---------------------------------------------------------------------------

export const HALL_BOUNDS = {
  minX: -24,
  maxX: 24,
  minZ: -28,
  maxZ: 26,
  ceilingY: 14.0,
  // Safe interior camera bounds (keeps orbit strictly inside walls & above floor)
  cameraMinX: -21.2,
  cameraMaxX: 21.2,
  cameraMinY: 0.65,
  cameraMaxY: 12.2,
  cameraMinZ: -24.5,
  cameraMaxZ: 23.8,
  targetMinX: -14.0,
  targetMaxX: 14.0,
  targetMinY: 0.5,
  targetMaxY: 8.8,
  targetMinZ: -8.0,
  targetMaxZ: 8.0,
} as const;

export const AUTO_FALLBACK_MESSAGE =
  "Switched to the simple room for speed — change it in View settings";

export const LOW_FPS_THRESHOLD = 30;
export const LOW_FPS_DURATION_SECONDS = 5.0;
export const LOW_FPS_WARMUP_SECONDS = 1.5;

/**
 * Strictly cool white and dim pale blue LED colors for decorative background racks.
 * NEVER includes red, amber, or green so decorative racks can never be mistaken for state.
 */
export const DECORATIVE_LED_PALETTE = [
  "#c8ddf2",
  "#dbe8f6",
  "#9bc0e6",
  "#b4d0ec",
] as const;

export interface RoomRendererAdapter {
  toneMapping: THREE.ToneMapping;
  toneMappingExposure: number;
  shadowMap: {
    enabled: boolean;
    type: THREE.ShadowMapType;
    needsUpdate?: boolean;
  };
}

export interface RoomEnvMapHandle {
  texture: THREE.Texture;
  dispose: () => void;
}

export interface DataHallRoomOptions {
  anisotropy?: number;
  initialStyle?: RoomStyle;
  /** Optional override for environment map creation (used by unit tests without WebGL). */
  envMapFactory?: (renderer: RoomRendererAdapter) => RoomEnvMapHandle | null;
  /** Optional disposal observer for unit tests verifying zero GPU resource leaks. */
  onResourceCreated?: (kind: ResourceKind, resource: { dispose: () => void }) => void;
}

export type ResourceKind =
  | "geometry"
  | "material"
  | "texture"
  | "renderTarget"
  | "instancedMesh";

export interface RoomResourceCounts {
  geometries: number;
  materials: number;
  textures: number;
  renderTargets: number;
  instancedMeshes: number;
  meshDrawCalls: number;
}

// ---------------------------------------------------------------------------
// Orbit & camera hall bounds clamping
// ---------------------------------------------------------------------------

/**
 * Keep camera and orbit target strictly inside the data hall and above the floor.
 */
export function clampCameraToHall(
  cameraPos: THREE.Vector3,
  targetPos: THREE.Vector3,
): void {
  targetPos.x = Math.max(HALL_BOUNDS.targetMinX, Math.min(HALL_BOUNDS.targetMaxX, targetPos.x));
  targetPos.y = Math.max(HALL_BOUNDS.targetMinY, Math.min(HALL_BOUNDS.targetMaxY, targetPos.y));
  targetPos.z = Math.max(HALL_BOUNDS.targetMinZ, Math.min(HALL_BOUNDS.targetMaxZ, targetPos.z));

  cameraPos.x = Math.max(HALL_BOUNDS.cameraMinX, Math.min(HALL_BOUNDS.cameraMaxX, cameraPos.x));
  cameraPos.y = Math.max(HALL_BOUNDS.cameraMinY, Math.min(HALL_BOUNDS.cameraMaxY, cameraPos.y));
  cameraPos.z = Math.max(HALL_BOUNDS.cameraMinZ, Math.min(HALL_BOUNDS.cameraMaxZ, cameraPos.z));
}

// ---------------------------------------------------------------------------
// Low-FPS automatic fallback monitor
// ---------------------------------------------------------------------------

export interface LowFpsSampleResult {
  fps: number;
  shouldFallback: boolean;
  nextStyle?: RoomStyle;
  message?: string;
}

/**
 * Monitors real frame intervals and triggers a one-time automatic switch from
 * `"daylight"` to `"simple"` if sustained FPS stays below 30 fps for 5 continuous
 * seconds while the tab is visible.
 */
export class LowFpsFallbackMonitor {
  private smoothedDtSec = 1 / 60;
  private hasSample = false;
  private warmupElapsedSec = 0;
  private lowFpsStreakSec = 0;
  private hasTriggered = false;

  resetWarmup(): void {
    this.warmupElapsedSec = 0;
    this.lowFpsStreakSec = 0;
  }

  getFps(): number {
    if (!this.hasSample || this.smoothedDtSec <= 0) {
      return 60;
    }
    return Math.round(Math.max(1, Math.min(240, 1 / this.smoothedDtSec)));
  }

  hasAutoFallenBack(): boolean {
    return this.hasTriggered;
  }

  /**
   * Record one real animation frame interval in seconds.
   * Ignores huge hitch frames (> 0.5 s, e.g. tab wake) and hidden tabs.
   */
  recordFrame(
    rawDtSec: number,
    roomStyle: RoomStyle,
    isTabVisible = true,
  ): LowFpsSampleResult {
    if (!isTabVisible || !Number.isFinite(rawDtSec) || rawDtSec <= 0.001) {
      return { fps: this.getFps(), shouldFallback: false };
    }
    // Single background-resume / tab-switch hitch should not poison FPS or trigger fallback
    if (rawDtSec > 0.5) {
      return { fps: this.getFps(), shouldFallback: false };
    }

    if (!this.hasSample) {
      this.smoothedDtSec = rawDtSec;
      this.hasSample = true;
    } else {
      // Responsive exponential moving average (~0.35s time constant)
      const alpha = Math.min(1, rawDtSec / 0.35);
      this.smoothedDtSec += (rawDtSec - this.smoothedDtSec) * alpha;
    }

    const instantFps = 1 / this.smoothedDtSec;
    const roundedFps = Math.round(Math.max(1, Math.min(240, instantFps)));

    if (roomStyle !== "daylight" || this.hasTriggered) {
      this.lowFpsStreakSec = 0;
      return { fps: roundedFps, shouldFallback: false };
    }

    if (this.warmupElapsedSec < LOW_FPS_WARMUP_SECONDS) {
      this.warmupElapsedSec += rawDtSec;
      return { fps: roundedFps, shouldFallback: false };
    }

    if (instantFps < LOW_FPS_THRESHOLD) {
      this.lowFpsStreakSec += rawDtSec;
      if (this.lowFpsStreakSec >= LOW_FPS_DURATION_SECONDS) {
        this.hasTriggered = true;
        this.lowFpsStreakSec = 0;
        return {
          fps: roundedFps,
          shouldFallback: true,
          nextStyle: "simple",
          message: AUTO_FALLBACK_MESSAGE,
        };
      }
    } else {
      this.lowFpsStreakSec = 0;
    }

    return { fps: roundedFps, shouldFallback: false };
  }
}

// ---------------------------------------------------------------------------
// Procedural canvas textures (100% original, generated in code)
// ---------------------------------------------------------------------------

function makeCanvas2D(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === "undefined") {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }
  return { canvas, ctx };
}

function makeFallbackTexture(r: number, g: number, b: number, a = 255): THREE.Texture {
  const data = new Uint8Array([r, g, b, a]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function finalizeRoomTexture(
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

/**
 * Light grey 600mm raised-floor tile grid with thin architectural seams and
 * subtle pedestal corner fasteners.
 */
export function createDaylightFloorTexture(anisotropy: number): THREE.Texture {
  const surface = makeCanvas2D(512, 512);
  if (!surface) {
    return makeFallbackTexture(216, 223, 232);
  }
  const { canvas, ctx } = surface;

  ctx.fillStyle = "#b5c0ce";
  ctx.fillRect(0, 0, 512, 512);

  const tiles = 4;
  const tileSize = 512 / tiles;
  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      const x = tx * tileSize;
      const y = ty * tileSize;
      const alt = (tx + ty) % 2 === 0;

      // Clean architectural light grey tile body
      ctx.fillStyle = alt ? "#dce2ea" : "#d6dde6";
      ctx.fillRect(x + 2, y + 2, tileSize - 4, tileSize - 4);

      // Soft top-left bevel highlight for raised-floor tactile feel
      ctx.fillStyle = "#e8edf4";
      ctx.fillRect(x + 2, y + 2, tileSize - 4, 2);
      ctx.fillRect(x + 2, y + 2, 2, tileSize - 4);

      // Subtle fine stone/composite micro-speckle (deterministic, no randomness)
      ctx.fillStyle = "rgba(120, 134, 152, 0.08)";
      for (let sy = 14; sy < tileSize - 10; sy += 22) {
        for (let sx = 16; sx < tileSize - 10; sx += 24) {
          const offset = ((sx + sy + tx * 7 + ty * 13) % 5) - 2;
          ctx.fillRect(x + sx + offset, y + sy, 3, 2);
        }
      }

      // Crisp thin seam border
      ctx.strokeStyle = "#9aa7b8";
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, tileSize - 2, tileSize - 2);

      // Subtle corner leveling-screw dots
      ctx.fillStyle = "#8c99aa";
      const inset = 9;
      ctx.fillRect(x + inset, y + inset, 3, 3);
      ctx.fillRect(x + tileSize - inset - 3, y + inset, 3, 3);
      ctx.fillRect(x + inset, y + tileSize - inset - 3, 3, 3);
      ctx.fillRect(x + tileSize - inset - 3, y + tileSize - inset - 3, 3, 3);
    }
  }

  const tex = finalizeRoomTexture(canvas, anisotropy, true);
  // 48x54 floor / 4 tiles per repeat => 20x22.5 repeats = exact 0.60m (600mm) tile pitch
  tex.repeat.set(20, 22.5);
  return tex;
}

/**
 * Perforated cold-aisle raised-floor tiles directly in front of the lesson racks.
 */
export function createColdAislePerforatedTexture(anisotropy: number): THREE.Texture {
  const surface = makeCanvas2D(256, 256);
  if (!surface) {
    return makeFallbackTexture(196, 206, 218);
  }
  const { canvas, ctx } = surface;

  ctx.fillStyle = "#9aa7b8";
  ctx.fillRect(0, 0, 256, 256);

  const tiles = 2;
  const tileSize = 256 / tiles;
  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      const x = tx * tileSize;
      const y = ty * tileSize;

      ctx.fillStyle = "#cfd8e4";
      ctx.fillRect(x + 2, y + 2, tileSize - 4, tileSize - 4);

      // Inner metallic grate frame
      ctx.fillStyle = "#bcc7d6";
      ctx.fillRect(x + 12, y + 12, tileSize - 24, tileSize - 24);

      // Perforated cooling airflow holes
      ctx.fillStyle = "#5c6b7e";
      for (let py = 18; py <= tileSize - 20; py += 10) {
        for (let px = 18; px <= tileSize - 20; px += 10) {
          ctx.fillRect(x + px, y + py, 5, 5);
        }
      }

      ctx.strokeStyle = "#8a98aa";
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, tileSize - 2, tileSize - 2);
    }
  }

  const tex = finalizeRoomTexture(canvas, anisotropy, true);
  tex.repeat.set(14, 2);
  return tex;
}

/**
 * Light architectural interior wall paneling with vertical/horizontal reveal seams.
 */
export function createWallPanelTexture(anisotropy: number): THREE.Texture {
  const surface = makeCanvas2D(512, 512);
  if (!surface) {
    return makeFallbackTexture(228, 234, 242);
  }
  const { canvas, ctx } = surface;

  ctx.fillStyle = "#e6ecf3";
  ctx.fillRect(0, 0, 512, 512);

  // Subtle horizontal architectural panels
  const rows = 4;
  const cols = 2;
  const pw = 512 / cols;
  const ph = 512 / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * pw;
      const y = r * ph;
      ctx.fillStyle = (r + c) % 2 === 0 ? "#e8eef5" : "#e1e8f0";
      ctx.fillRect(x + 2, y + 2, pw - 4, ph - 4);

      ctx.strokeStyle = "#c4cfdd";
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 1.5, y + 1.5, pw - 3, ph - 3);

      // Subtle upper highlight line inside each architectural panel
      ctx.fillStyle = "#f2f6fb";
      ctx.fillRect(x + 4, y + 4, pw - 8, 2);
    }
  }

  const tex = finalizeRoomTexture(canvas, anisotropy, true);
  tex.repeat.set(6, 2);
  return tex;
}

/**
 * Clear bright daytime sky with soft cumulus clouds and a calm distant horizon line.
 * 100% original procedural canvas art.
 */
export function createDaylightSkyTexture(anisotropy: number): THREE.Texture {
  const surface = makeCanvas2D(512, 256);
  if (!surface) {
    return makeFallbackTexture(146, 198, 240);
  }
  const { canvas, ctx } = surface;
  const w = 512;
  const h = 256;

  // Sky gradient: calm cerulean zenith -> luminous pale horizon
  if (typeof ctx.createLinearGradient === "function") {
    const skyGrad = ctx.createLinearGradient(0, 0, 0, h * 0.84);
    skyGrad.addColorStop(0.0, "#4c8fd6");
    skyGrad.addColorStop(0.38, "#7ab7ec");
    skyGrad.addColorStop(0.74, "#bde0fa");
    skyGrad.addColorStop(1.0, "#eaf3fb");
    ctx.fillStyle = skyGrad;
  } else {
    ctx.fillStyle = "#8bc2f0";
  }
  ctx.fillRect(0, 0, w, h);

  // Soft sunlit glow towards left-upper sky
  if (typeof ctx.createRadialGradient === "function") {
    const sunGlow = ctx.createRadialGradient(w * 0.22, h * 0.24, 6, w * 0.22, h * 0.24, 150);
    sunGlow.addColorStop(0, "rgba(255, 252, 240, 0.55)");
    sunGlow.addColorStop(0.45, "rgba(255, 248, 228, 0.20)");
    sunGlow.addColorStop(1, "rgba(255, 248, 228, 0)");
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, 0, w, h);
  }

  // Soft procedural cumulus cloud puffs
  const drawCloud = (cx: number, cy: number, scaleX: number, scaleY: number, alpha: number) => {
    const puffs = [
      { dx: -0.55, dy: 0.14, r: 0.42 },
      { dx: -0.22, dy: -0.10, r: 0.56 },
      { dx: 0.18, dy: -0.14, r: 0.62 },
      { dx: 0.52, dy: 0.08, r: 0.44 },
      { dx: 0.0, dy: 0.16, r: 0.52 },
    ];
    for (const p of puffs) {
      const px = cx + p.dx * scaleX;
      const py = cy + p.dy * scaleY;
      const rad = p.r * scaleY;
      if (typeof ctx.createRadialGradient === "function") {
        const g = ctx.createRadialGradient(px, py - rad * 0.22, rad * 0.1, px, py, rad);
        g.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
        g.addColorStop(0.62, `rgba(244, 249, 255, ${alpha * 0.68})`);
        g.addColorStop(1, "rgba(235, 244, 252, 0)");
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
      }
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  drawCloud(105, 72, 74, 34, 0.82);
  drawCloud(280, 56, 92, 38, 0.78);
  drawCloud(430, 84, 72, 30, 0.74);
  drawCloud(188, 118, 62, 24, 0.55);
  drawCloud(368, 126, 56, 22, 0.50);

  // Distant atmospheric horizon haze band + gentle rolling far ridge
  const horizonY = h * 0.78;
  ctx.fillStyle = "#c5d8ea";
  if (typeof ctx.bezierCurveTo === "function") {
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, horizonY + 8);
    ctx.bezierCurveTo(95, horizonY - 10, 185, horizonY + 12, 275, horizonY - 4);
    ctx.bezierCurveTo(360, horizonY - 14, 440, horizonY + 6, w, horizonY - 2);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.fillRect(0, horizonY, w, h - horizonY);
  }

  // Soft foreground atmospheric horizon fade
  if (typeof ctx.createLinearGradient === "function") {
    const groundGrad = ctx.createLinearGradient(0, horizonY - 6, 0, h);
    groundGrad.addColorStop(0, "rgba(220, 232, 245, 0.15)");
    groundGrad.addColorStop(0.42, "rgba(206, 220, 234, 0.85)");
    groundGrad.addColorStop(1, "#c8d6e5");
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, horizonY - 6, w, h - horizonY + 6);
  }

  return finalizeRoomTexture(canvas, anisotropy, false);
}

/**
 * Warm feathered floor sunlight patch cast through the tall gallery windows.
 */
export function createSunPatchTexture(anisotropy: number): THREE.Texture {
  const surface = makeCanvas2D(256, 256);
  if (!surface) {
    return makeFallbackTexture(255, 247, 224, 120);
  }
  const { canvas, ctx } = surface;

  ctx.clearRect(0, 0, 256, 256);

  // Soft warm sunlit rectangle with feathered perimeter
  if (typeof ctx.createRadialGradient === "function") {
    const grad = ctx.createRadialGradient(128, 128, 18, 128, 128, 126);
    grad.addColorStop(0.0, "rgba(255, 248, 224, 0.52)");
    grad.addColorStop(0.58, "rgba(255, 245, 214, 0.30)");
    grad.addColorStop(0.84, "rgba(255, 243, 208, 0.08)");
    grad.addColorStop(1.0, "rgba(255, 243, 208, 0)");
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = "rgba(255, 248, 224, 0.40)";
  }
  ctx.fillRect(0, 0, 256, 256);

  // Subtle soft transom shadow bar across the sunlit patch
  ctx.fillStyle = "rgba(185, 202, 220, 0.10)";
  ctx.fillRect(24, 122, 208, 12);

  return finalizeRoomTexture(canvas, anisotropy, false);
}

/**
 * Low-detail, low-saturation distant rack front texture for instanced background rows.
 * No text, no logos, no bright colors.
 */
export function createDecorativeRackFrontTexture(anisotropy: number): THREE.Texture {
  const surface = makeCanvas2D(128, 256);
  if (!surface) {
    return makeFallbackTexture(36, 44, 58);
  }
  const { canvas, ctx } = surface;

  ctx.fillStyle = "#222b38";
  ctx.fillRect(0, 0, 128, 256);

  // Side vertical frame posts
  ctx.fillStyle = "#2f3a4a";
  ctx.fillRect(0, 0, 10, 256);
  ctx.fillRect(118, 0, 10, 256);

  // Horizontal server chassis bands (perforated mesh look, low detail)
  for (let y = 12; y < 246; y += 12) {
    ctx.fillStyle = y % 24 === 0 ? "#18202b" : "#1d2633";
    ctx.fillRect(12, y, 104, 9);
    ctx.fillStyle = "#111720";
    ctx.fillRect(18, y + 3, 92, 3);
  }

  return finalizeRoomTexture(canvas, anisotropy, false);
}

// ---------------------------------------------------------------------------
// Default PMREM environment map factory using Three's RoomEnvironment
// ---------------------------------------------------------------------------

function createDefaultRoomEnvMap(renderer: RoomRendererAdapter): RoomEnvMapHandle | null {
  const candidate = renderer as unknown as Partial<THREE.WebGLRenderer>;
  if (
    !(renderer instanceof THREE.WebGLRenderer) ||
    typeof candidate.getClearColor !== "function" ||
    typeof candidate.getRenderTarget !== "function" ||
    typeof candidate.compile !== "function"
  ) {
    return null;
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const renderTarget = pmrem.fromScene(roomEnv, 0.04);
  roomEnv.dispose();
  pmrem.dispose();
  return {
    texture: renderTarget.texture,
    dispose: () => {
      renderTarget.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Helper for filling InstancedMesh transforms cleanly
// ---------------------------------------------------------------------------

interface InstanceTransform {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rx?: number;
  ry?: number;
  rz?: number;
  color?: string;
}

const TEMP_OBJ = new THREE.Object3D();
const TEMP_COLOR = new THREE.Color();

function populateInstancedMesh(
  mesh: THREE.InstancedMesh,
  items: readonly InstanceTransform[],
): void {
  const maxCapacity = mesh.instanceMatrix.count;
  const count = Math.min(maxCapacity, items.length);
  mesh.count = count;
  for (let i = 0; i < count; i++) {
    const it = items[i]!;
    TEMP_OBJ.position.set(it.x, it.y, it.z);
    TEMP_OBJ.rotation.set(it.rx ?? 0, it.ry ?? 0, it.rz ?? 0);
    TEMP_OBJ.scale.set(it.sx, it.sy, it.sz);
    TEMP_OBJ.updateMatrix();
    mesh.setMatrixAt(i, TEMP_OBJ.matrix);
    if (it.color) {
      TEMP_COLOR.set(it.color);
      mesh.setColorAt(i, TEMP_COLOR);
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) {
    mesh.instanceColor.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------
// DataHallRoom: manages room geometry, lighting, env map, style switching & disposal
// ---------------------------------------------------------------------------

export class DataHallRoom {
  private readonly scene: THREE.Scene;
  private readonly renderer: RoomRendererAdapter;
  private readonly anisotropy: number;
  private readonly envMapFactory: (renderer: RoomRendererAdapter) => RoomEnvMapHandle | null;
  private readonly onResourceCreated?: (
    kind: ResourceKind,
    resource: { dispose: () => void },
  ) => void;

  private style: RoomStyle;
  private rootGroup: THREE.Group;
  private activeLights: THREE.Light[] = [];
  private envMapHandle: RoomEnvMapHandle | null = null;
  private decorativeLedMat: THREE.MeshBasicMaterial | null = null;
  private coldAisleStripMesh: THREE.Mesh | null = null;
  private dirLight: THREE.DirectionalLight | null = null;
  private flankRackMesh: THREE.InstancedMesh | null = null;
  private flankRackFrontMesh: THREE.InstancedMesh | null = null;
  private flankRackLedMesh: THREE.InstancedMesh | null = null;

  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];
  private instancedMeshes: THREE.InstancedMesh[] = [];

  private layoutMinX = -5.5;
  private layoutMaxX = 7.5;
  private textureInitMs = 0;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    renderer: RoomRendererAdapter,
    options?: DataHallRoomOptions,
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.anisotropy = Math.max(1, options?.anisotropy ?? 4);
    this.envMapFactory = options?.envMapFactory ?? createDefaultRoomEnvMap;
    this.onResourceCreated = options?.onResourceCreated;
    this.style = options?.initialStyle ?? "daylight";
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = "DataHallRoom";
    this.scene.add(this.rootGroup);

    this.buildStyle(this.style);
  }

  getStyle(): RoomStyle {
    return this.style;
  }

  getTextureInitMs(): number {
    return this.textureInitMs;
  }

  getWrapperBackground(): string {
    return this.style === "night" ? "#090d14" : "#dce6f2";
  }

  getActiveGroup(): THREE.Group {
    return this.rootGroup;
  }

  getActiveResourceCounts(): RoomResourceCounts {
    let meshDrawCalls = 0;
    this.rootGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.visible) {
        if (obj instanceof THREE.InstancedMesh) {
          if (obj.count > 0) {
            meshDrawCalls++;
          }
        } else {
          meshDrawCalls++;
        }
      }
    });
    return {
      geometries: this.geometries.length,
      materials: this.materials.length,
      textures: this.textures.length,
      renderTargets: this.envMapHandle ? 1 : 0,
      instancedMeshes: this.instancedMeshes.length,
      meshDrawCalls,
    };
  }

  setStyle(nextStyle: RoomStyle): void {
    if (this.disposed || nextStyle === this.style) {
      return;
    }
    this.clearActiveStyle();
    this.style = nextStyle;
    this.buildStyle(nextStyle);
  }

  /**
   * Align cold-aisle perforated strip, shadow frustum, and flanking decorative racks
   * to the current lesson's rack footprint so nothing ever overlaps or occludes lesson racks.
   */
  updateLayoutClearance(minX: number, maxX: number, maxY = 7.6): void {
    this.layoutMinX = minX;
    this.layoutMaxX = maxX;
    const centerX = (minX + maxX) * 0.5;
    const spanX = Math.max(8, maxX - minX + 3.2);

    if (this.coldAisleStripMesh) {
      this.coldAisleStripMesh.position.x = centerX;
      this.coldAisleStripMesh.scale.x = Math.min(2.2, Math.max(0.65, spanX / 16.8));
    }

    if (this.dirLight && this.dirLight.castShadow) {
      const halfSpan = Math.max(9.5, (maxX - minX) * 0.5 + 3.8);
      this.dirLight.shadow.camera.left = -halfSpan;
      this.dirLight.shadow.camera.right = halfSpan;
      this.dirLight.shadow.camera.top = Math.max(9.5, maxY + 3.2);
      this.dirLight.shadow.camera.bottom = -4.5;
      this.dirLight.shadow.camera.updateProjectionMatrix();
    }

    // Repopulate optional main-row flank racks cleanly outside the lesson racks + margin
    if (this.flankRackMesh && this.flankRackFrontMesh && this.flankRackLedMesh) {
      this.populateMainRowFlanks();
    }
  }

  /**
   * Gentle slow shimmer on dim white/blue decorative LEDs in Daylight mode.
   */
  step(realTimeSec: number): void {
    if (this.disposed || this.style !== "daylight" || !this.decorativeLedMat) {
      return;
    }
    const pulse = 0.58 + 0.14 * Math.sin(realTimeSec * 0.85);
    this.decorativeLedMat.opacity = pulse;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearActiveStyle();
    this.scene.remove(this.rootGroup);
  }

  // -------------------------------------------------------------------------
  // Resource tracking helpers
  // -------------------------------------------------------------------------

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    this.onResourceCreated?.("geometry", geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    this.onResourceCreated?.("material", mat);
    return mat;
  }

  private trackTex<T extends THREE.Texture>(tex: T): T {
    this.textures.push(tex);
    this.onResourceCreated?.("texture", tex);
    return tex;
  }

  private trackInstanced(mesh: THREE.InstancedMesh): THREE.InstancedMesh {
    this.instancedMeshes.push(mesh);
    this.onResourceCreated?.("instancedMesh", mesh);
    return mesh;
  }

  private clearActiveStyle(): void {
    // Release environment map first so scene never points to a disposed render target
    this.scene.environment = null;
    if (this.envMapHandle) {
      this.envMapHandle.dispose();
      this.envMapHandle = null;
    }

    for (const light of this.activeLights) {
      this.scene.remove(light);
      if (light instanceof THREE.DirectionalLight) {
        this.scene.remove(light.target);
        light.shadow.map?.dispose();
      }
      light.dispose();
    }
    this.activeLights = [];
    this.dirLight = null;
    this.decorativeLedMat = null;
    this.coldAisleStripMesh = null;
    this.flankRackMesh = null;
    this.flankRackFrontMesh = null;
    this.flankRackLedMesh = null;

    while (this.rootGroup.children.length > 0) {
      this.rootGroup.remove(this.rootGroup.children[0]!);
    }

    for (const im of this.instancedMeshes) {
      im.dispose();
    }
    this.instancedMeshes = [];

    for (const geo of this.geometries) {
      geo.dispose();
    }
    this.geometries = [];

    for (const mat of this.materials) {
      mat.dispose();
    }
    this.materials = [];

    for (const tex of this.textures) {
      tex.dispose();
    }
    this.textures = [];
  }

  // -------------------------------------------------------------------------
  // Style builders
  // -------------------------------------------------------------------------

  private buildStyle(style: RoomStyle): void {
    const texStart = typeof performance !== "undefined" ? performance.now() : 0;

    if (style === "night") {
      this.buildNightRoom();
    } else if (style === "simple") {
      this.buildSimpleRoom();
    } else {
      this.buildDaylightHall();
    }
    this.renderer.shadowMap.needsUpdate = true;

    if (typeof performance !== "undefined") {
      this.textureInitMs = Math.max(0, performance.now() - texStart);
    }
    this.updateLayoutClearance(this.layoutMinX, this.layoutMaxX);
  }

  private buildNightRoom(): void {
    this.scene.background = new THREE.Color("#090d14");
    this.scene.fog = new THREE.FogExp2("#090d14", 0.02);
    this.scene.environment = null;

    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const ambient = new THREE.AmbientLight("#d7e4f8", 1.38);
    this.scene.add(ambient);
    this.activeLights.push(ambient);

    const dir = new THREE.DirectionalLight("#f8fafc", 2.05);
    dir.position.set(5.5, 11.5, 9.5);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    dir.shadow.camera.near = 1;
    dir.shadow.camera.far = 32;
    dir.shadow.camera.left = -9;
    dir.shadow.camera.right = 9;
    dir.shadow.camera.top = 8;
    dir.shadow.camera.bottom = -4;
    dir.shadow.bias = -0.0005;
    this.scene.add(dir);
    this.scene.add(dir.target);
    this.activeLights.push(dir);
    this.dirLight = dir;

    const nightFloorTex = this.trackTex(
      typeof document !== "undefined"
        ? createFloorTexture(this.anisotropy)
        : makeFallbackTexture(12, 18, 29),
    );
    const floorGeo = this.trackGeo(new THREE.PlaneGeometry(52, 36));
    const floorMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: nightFloorTex,
        roughness: 0.82,
        metalness: 0.14,
      }),
    );
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.receiveShadow = true;
    this.rootGroup.add(floorMesh);
  }

  private buildSimpleRoom(): void {
    this.scene.background = new THREE.Color("#dce6f2");
    this.scene.fog = new THREE.Fog("#dce6f2", 24, 66);
    this.scene.environment = null;

    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = false;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    // Bright daylight hemisphere + directional key (no shadows for speed)
    const hemi = new THREE.HemisphereLight("#eef6ff", "#c8d3e0", 1.35);
    this.scene.add(hemi);
    this.activeLights.push(hemi);

    const sun = new THREE.DirectionalLight("#fff7eb", 1.95);
    sun.position.set(-9.5, 14.5, 12.0);
    sun.castShadow = false;
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.activeLights.push(sun);
    this.dirLight = sun;

    // Light raised-floor tiles (plain MeshStandardMaterial, no shadows)
    const floorTex = this.trackTex(createDaylightFloorTexture(this.anisotropy));
    const floorGeo = this.trackGeo(new THREE.PlaneGeometry(48, 54));
    const floorMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: floorTex,
        roughness: 0.48,
        metalness: 0.05,
      }),
    );
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(0, 0, -1);
    floorMesh.receiveShadow = false;
    this.rootGroup.add(floorMesh);

    // Perforated cold-aisle strip in front of lesson racks
    const perfTex = this.trackTex(createColdAislePerforatedTexture(this.anisotropy));
    const perfGeo = this.trackGeo(new THREE.PlaneGeometry(16.8, 2.4));
    const perfMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: perfTex,
        roughness: 0.56,
        metalness: 0.12,
      }),
    );
    const perfMesh = new THREE.Mesh(perfGeo, perfMat);
    perfMesh.rotation.x = -Math.PI / 2;
    perfMesh.position.set(0, 0.005, 1.75);
    perfMesh.receiveShadow = false;
    this.rootGroup.add(perfMesh);
    this.coldAisleStripMesh = perfMesh;

    // Clean light architectural shell (walls + ceiling, no decorative rows/sun patches)
    const wallTex = this.trackTex(createWallPanelTexture(this.anisotropy));
    const wallMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: wallTex,
        roughness: 0.86,
        metalness: 0.04,
      }),
    );
    const backWallGeo = this.trackGeo(new THREE.PlaneGeometry(48, HALL_BOUNDS.ceilingY));
    const backWall = new THREE.Mesh(backWallGeo, wallMat);
    backWall.position.set(0, HALL_BOUNDS.ceilingY * 0.5, HALL_BOUNDS.minZ);
    this.rootGroup.add(backWall);

    const frontWall = new THREE.Mesh(backWallGeo, wallMat);
    frontWall.rotation.y = Math.PI;
    frontWall.position.set(0, HALL_BOUNDS.ceilingY * 0.5, HALL_BOUNDS.maxZ);
    this.rootGroup.add(frontWall);

    const sideWallGeo = this.trackGeo(new THREE.PlaneGeometry(54, HALL_BOUNDS.ceilingY));
    const leftWall = new THREE.Mesh(sideWallGeo, wallMat);
    leftWall.rotation.y = Math.PI / 2;
    leftWall.position.set(HALL_BOUNDS.minX, HALL_BOUNDS.ceilingY * 0.5, -1);
    this.rootGroup.add(leftWall);

    const rightWall = new THREE.Mesh(sideWallGeo, wallMat);
    rightWall.rotation.y = -Math.PI / 2;
    rightWall.position.set(HALL_BOUNDS.maxX, HALL_BOUNDS.ceilingY * 0.5, -1);
    this.rootGroup.add(rightWall);

    const ceilingGeo = this.trackGeo(new THREE.PlaneGeometry(48, 54));
    const ceilingMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#edf2f8",
        roughness: 0.9,
        metalness: 0.02,
      }),
    );
    const ceiling = new THREE.Mesh(ceilingGeo, ceilingMat);
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(0, HALL_BOUNDS.ceilingY, -1);
    this.rootGroup.add(ceiling);

    // Simple ceiling linear LED strips (1 InstancedMesh)
    const ledStripGeo = this.trackGeo(new THREE.BoxGeometry(36, 0.08, 0.34));
    const ledStripMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: "#fbfdff",
        toneMapped: false,
      }),
    );
    const ledRows = [-20, -12, -4, 4, 12];
    const ledMesh = this.trackInstanced(
      new THREE.InstancedMesh(ledStripGeo, ledStripMat, ledRows.length),
    );
    populateInstancedMesh(
      ledMesh,
      ledRows.map((z) => ({ x: 0, y: HALL_BOUNDS.ceilingY - 0.06, z, sx: 1, sy: 1, sz: 1 })),
    );
    this.rootGroup.add(ledMesh);
  }

  private buildDaylightHall(): void {
    // Soft bright architectural haze matching the sunlit hall (linear fog keeps lesson racks 100% crisp!)
    this.scene.background = new THREE.Color("#dce6f2");
    this.scene.fog = new THREE.Fog("#dce6f2", 20, 60);

    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    // Soft RoomEnvironment IBL so black racks & server bezels catch crisp architectural highlights
    const envHandle = this.envMapFactory(this.renderer);
    if (envHandle) {
      this.envMapHandle = envHandle;
      this.onResourceCreated?.("renderTarget", envHandle);
      this.scene.environment = envHandle.texture;
      if ("environmentIntensity" in this.scene) {
        (this.scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity = 0.52;
      }
    }

    // Hemisphere sky/ground bounce + warm directional "sun" from left-front daylight windows
    const hemi = new THREE.HemisphereLight("#eaf4ff", "#c4cfdd", 1.18);
    this.scene.add(hemi);
    this.activeLights.push(hemi);

    const sun = new THREE.DirectionalLight("#fff5e6", 2.25);
    sun.position.set(-9.5, 14.5, 11.8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.radius = 2.4;
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 38;
    sun.shadow.camera.left = -11;
    sun.shadow.camera.right = 12;
    sun.shadow.camera.top = 10.5;
    sun.shadow.camera.bottom = -4.5;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.activeLights.push(sun);
    this.dirLight = sun;

    // 1. Raised-floor tiles (600mm grid) with soft architectural sheen (not a mirror)
    const floorTex = this.trackTex(createDaylightFloorTexture(this.anisotropy));
    const floorGeo = this.trackGeo(new THREE.PlaneGeometry(48, 54));
    const floorMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        map: floorTex,
        roughness: 0.36,
        metalness: 0.06,
        clearcoat: 0.34,
        clearcoatRoughness: 0.30,
      }),
    );
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(0, 0, -1);
    floorMesh.receiveShadow = true;
    this.rootGroup.add(floorMesh);

    // 2. Perforated cold-aisle raised-floor tiles in front of the lesson racks
    const perfTex = this.trackTex(createColdAislePerforatedTexture(this.anisotropy));
    const perfGeo = this.trackGeo(new THREE.PlaneGeometry(16.8, 2.4));
    const perfMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: perfTex,
        roughness: 0.46,
        metalness: 0.14,
      }),
    );
    const perfMesh = new THREE.Mesh(perfGeo, perfMat);
    perfMesh.rotation.x = -Math.PI / 2;
    perfMesh.position.set(0, 0.004, 1.75);
    perfMesh.receiveShadow = true;
    this.rootGroup.add(perfMesh);
    this.coldAisleStripMesh = perfMesh;

    // 3. Light architectural walls & high ceiling
    const wallTex = this.trackTex(createWallPanelTexture(this.anisotropy));
    const wallMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: wallTex,
        roughness: 0.84,
        metalness: 0.04,
      }),
    );
    const trimMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#b4c0cf",
        roughness: 0.5,
        metalness: 0.32,
      }),
    );

    // Right solid architectural wall (hosts CRAC/CRAH cooling units)
    const rightWallGeo = this.trackGeo(new THREE.PlaneGeometry(54, HALL_BOUNDS.ceilingY));
    const rightWall = new THREE.Mesh(rightWallGeo, wallMat);
    rightWall.rotation.y = -Math.PI / 2;
    rightWall.position.set(HALL_BOUNDS.maxX, HALL_BOUNDS.ceilingY * 0.5, -1);
    this.rootGroup.add(rightWall);

    // Front wall behind camera (for reflections and 360° orbit enclosure)
    const frontWallGeo = this.trackGeo(new THREE.PlaneGeometry(48, HALL_BOUNDS.ceilingY));
    const frontWall = new THREE.Mesh(frontWallGeo, wallMat);
    frontWall.rotation.y = Math.PI;
    frontWall.position.set(0, HALL_BOUNDS.ceilingY * 0.5, HALL_BOUNDS.maxZ);
    this.rootGroup.add(frontWall);

    // Back wall lower wainscot (0..2.2m) & top soffit (12.8..14.0m) framing the panoramic daylight gallery
    const backLowGeo = this.trackGeo(new THREE.PlaneGeometry(48, 2.2));
    const backLow = new THREE.Mesh(backLowGeo, wallMat);
    backLow.position.set(0, 1.1, HALL_BOUNDS.minZ);
    this.rootGroup.add(backLow);

    const backTopGeo = this.trackGeo(new THREE.PlaneGeometry(48, 1.2));
    const backTop = new THREE.Mesh(backTopGeo, wallMat);
    backTop.position.set(0, HALL_BOUNDS.ceilingY - 0.6, HALL_BOUNDS.minZ);
    this.rootGroup.add(backTop);

    // Left wall lower sill (0..1.4m) & top soffit (12.8..14.0m) framing the long floor-to-ceiling window wall
    const leftLowGeo = this.trackGeo(new THREE.PlaneGeometry(54, 1.4));
    const leftLow = new THREE.Mesh(leftLowGeo, wallMat);
    leftLow.rotation.y = Math.PI / 2;
    leftLow.position.set(HALL_BOUNDS.minX, 0.7, -1);
    this.rootGroup.add(leftLow);

    const leftTopGeo = this.trackGeo(new THREE.PlaneGeometry(54, 1.2));
    const leftTop = new THREE.Mesh(leftTopGeo, wallMat);
    leftTop.rotation.y = Math.PI / 2;
    leftTop.position.set(HALL_BOUNDS.minX, HALL_BOUNDS.ceilingY - 0.6, -1);
    this.rootGroup.add(leftTop);

    // High architectural ceiling
    const ceilingGeo = this.trackGeo(new THREE.PlaneGeometry(48, 54));
    const ceilingMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#eef3f8",
        roughness: 0.88,
        metalness: 0.04,
      }),
    );
    const ceiling = new THREE.Mesh(ceilingGeo, ceilingMat);
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(0, HALL_BOUNDS.ceilingY, -1);
    this.rootGroup.add(ceiling);

    // 4. Daylight windows: clear blue sky + soft clouds + distant horizon + architectural mullions
    const skyTex = this.trackTex(createDaylightSkyTexture(this.anisotropy));
    const skyMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: skyTex,
        fog: false,
        toneMapped: false,
      }),
    );

    // Left long window gallery sky backdrop
    const leftSkyGeo = this.trackGeo(new THREE.PlaneGeometry(54, 11.6));
    const leftSky = new THREE.Mesh(leftSkyGeo, skyMat);
    leftSky.rotation.y = Math.PI / 2;
    leftSky.position.set(HALL_BOUNDS.minX - 0.45, 7.1, -1);
    this.rootGroup.add(leftSky);

    // Back panoramic gallery sky backdrop
    const backSkyGeo = this.trackGeo(new THREE.PlaneGeometry(48, 10.8));
    const backSky = new THREE.Mesh(backSkyGeo, skyMat);
    backSky.position.set(0, 7.5, HALL_BOUNDS.minZ - 0.45);
    this.rootGroup.add(backSky);

    // Subtle cool-tinted window glazing planes
    const windowGlassMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        color: "#dff0ff",
        roughness: 0.14,
        metalness: 0.05,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      }),
    );
    const leftGlass = new THREE.Mesh(leftSkyGeo, windowGlassMat);
    leftGlass.rotation.y = Math.PI / 2;
    leftGlass.position.set(HALL_BOUNDS.minX + 0.04, 7.1, -1);
    this.rootGroup.add(leftGlass);

    const backGlass = new THREE.Mesh(backSkyGeo, windowGlassMat);
    backGlass.position.set(0, 7.5, HALL_BOUNDS.minZ + 0.04);
    this.rootGroup.add(backGlass);

    // Window mullions & transoms (1 InstancedMesh for both window walls)
    const unitBoxGeo = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    const mullionTransforms: InstanceTransform[] = [];
    // Left wall vertical mullions every 4.5m + horizontal transoms
    for (let z = -26; z <= 24; z += 4.5) {
      mullionTransforms.push({
        x: HALL_BOUNDS.minX + 0.10,
        y: 7.1,
        z,
        sx: 0.18,
        sy: 11.4,
        sz: 0.14,
      });
    }
    for (const ty of [1.45, 5.4, 9.2, 12.75]) {
      mullionTransforms.push({
        x: HALL_BOUNDS.minX + 0.10,
        y: ty,
        z: -1,
        sx: 0.18,
        sy: 0.14,
        sz: 54,
      });
    }
    // Back wall vertical mullions every 4.8m + horizontal transoms
    for (let x = -24; x <= 24; x += 4.8) {
      mullionTransforms.push({
        x,
        y: 7.5,
        z: HALL_BOUNDS.minZ + 0.10,
        sx: 0.16,
        sy: 10.6,
        sz: 0.18,
      });
    }
    for (const ty of [2.25, 6.2, 9.6, 12.75]) {
      mullionTransforms.push({
        x: 0,
        y: ty,
        z: HALL_BOUNDS.minZ + 0.10,
        sx: 48,
        sy: 0.14,
        sz: 0.18,
      });
    }
    const mullionMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, trimMat, mullionTransforms.length),
    );
    populateInstancedMesh(mullionMesh, mullionTransforms);
    this.rootGroup.add(mullionMesh);

    // 5. Warm sunlight patches falling from left windows onto the raised floor (1 InstancedMesh)
    const sunPatchTex = this.trackTex(createSunPatchTexture(this.anisotropy));
    const sunPatchGeo = this.trackGeo(new THREE.PlaneGeometry(7.2, 4.4));
    const sunPatchMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: sunPatchTex,
        transparent: true,
        opacity: 0.56,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    const sunPatchPositions: InstanceTransform[] = [
      { x: -16.2, y: 0.008, z: -15.5, sx: 1.15, sy: 1.0, sz: 1, rx: -Math.PI / 2, rz: -0.22 },
      { x: -15.8, y: 0.008, z: -9.5, sx: 1.15, sy: 1.0, sz: 1, rx: -Math.PI / 2, rz: -0.22 },
      { x: -14.8, y: 0.008, z: -3.2, sx: 1.25, sy: 1.05, sz: 1, rx: -Math.PI / 2, rz: -0.22 },
      { x: -12.5, y: 0.008, z: 3.4, sx: 1.35, sy: 1.15, sz: 1, rx: -Math.PI / 2, rz: -0.22 },
      { x: -4.8, y: 0.008, z: 4.8, sx: 1.15, sy: 0.95, sz: 1, rx: -Math.PI / 2, rz: -0.22 },
      { x: 3.6, y: 0.008, z: 5.2, sx: 1.05, sy: 0.90, sz: 1, rx: -Math.PI / 2, rz: -0.22 },
      { x: -13.5, y: 0.008, z: 10.5, sx: 1.3, sy: 1.1, sz: 1, rx: -Math.PI / 2, rz: -0.22 },
    ];
    const sunPatchMesh = this.trackInstanced(
      new THREE.InstancedMesh(sunPatchGeo, sunPatchMat, sunPatchPositions.length),
    );
    populateInstancedMesh(sunPatchMesh, sunPatchPositions);
    this.rootGroup.add(sunPatchMesh);

    // 6. Ceiling structural trusses & long linear LED light fixtures (3 InstancedMeshes)
    const beamMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#ccd5e0",
        roughness: 0.62,
        metalness: 0.25,
      }),
    );
    const beamTransforms: InstanceTransform[] = [];
    for (let z = -24; z <= 22; z += 6.5) {
      beamTransforms.push({ x: 0, y: HALL_BOUNDS.ceilingY - 0.24, z, sx: 48, sy: 0.42, sz: 0.28 });
    }
    const beamMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, beamMat, beamTransforms.length),
    );
    populateInstancedMesh(beamMesh, beamTransforms);
    this.rootGroup.add(beamMesh);

    const fixtureHousingMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#b8c4d4",
        roughness: 0.45,
        metalness: 0.35,
      }),
    );
    const fixtureDiffuserMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: "#fcfdff",
        toneMapped: false,
      }),
    );
    const fixtureRowsZ = [-21.5, -15.5, -9.5, -3.5, 2.8, 9.5, 16.5];
    const housingTransforms: InstanceTransform[] = [];
    const diffuserTransforms: InstanceTransform[] = [];
    for (const z of fixtureRowsZ) {
      for (const segX of [-12.5, 0, 12.5]) {
        housingTransforms.push({
          x: segX,
          y: HALL_BOUNDS.ceilingY - 0.56,
          z,
          sx: 10.6,
          sy: 0.14,
          sz: 0.36,
        });
        diffuserTransforms.push({
          x: segX,
          y: HALL_BOUNDS.ceilingY - 0.64,
          z,
          sx: 10.4,
          sy: 0.04,
          sz: 0.26,
        });
      }
    }
    const fixtureHousingMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, fixtureHousingMat, housingTransforms.length),
    );
    populateInstancedMesh(fixtureHousingMesh, housingTransforms);
    this.rootGroup.add(fixtureHousingMesh);

    const fixtureDiffuserMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, fixtureDiffuserMat, diffuserTransforms.length),
    );
    populateInstancedMesh(fixtureDiffuserMesh, diffuserTransforms);
    this.rootGroup.add(fixtureDiffuserMesh);

    // 7. Decorative background rack rows (strictly behind lesson racks, low-saturation, instanced)
    this.buildDecorativeRackRows(unitBoxGeo);

    // 8. Hot-aisle containment (frosted/clear glass roof panels & end-of-aisle doors)
    this.buildHotAisleContainment(unitBoxGeo);

    // 9. Overhead cable trays (yellow fiber raceway + grey metallic ladder rack)
    this.buildOverheadCableTrays(unitBoxGeo);

    // 10. Cooling units (CRAC/CRAH) along right architectural wall
    this.buildCoolingUnits(unitBoxGeo);
  }

  private buildDecorativeRackRows(unitBoxGeo: THREE.BoxGeometry): void {
    const rackW = 2.04;
    const rackH = 7.45;
    const rackD = 1.32;
    const pitchX = 2.28;

    const decoBodyMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#2b3544",
        roughness: 0.62,
        metalness: 0.32,
      }),
    );
    const decoFrontTex = this.trackTex(createDecorativeRackFrontTexture(this.anisotropy));
    const decoFrontMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: decoFrontTex,
        roughness: 0.68,
        metalness: 0.24,
      }),
    );
    // Dim cool white / pale blue decorative LEDs ONLY (never red, amber, or green!)
    const decoLedMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: "#ffffff",
        transparent: true,
        opacity: 0.62,
        toneMapped: false,
      }),
    );
    this.decorativeLedMat = decoLedMat;

    // 4 deep parallel rows behind lesson racks forming two contained hot-aisle pairs:
    // Pair 1: z = -7.2 (faces +Z) & z = -11.4 (faces -Z) -> hot aisle at z = -9.3
    // Pair 2: z = -17.2 (faces +Z) & z = -21.4 (faces -Z) -> hot aisle at z = -19.3
    const backRows: { z: number; faceSign: 1 | -1 }[] = [
      { z: -7.2, faceSign: 1 },
      { z: -11.4, faceSign: -1 },
      { z: -17.2, faceSign: 1 },
      { z: -21.4, faceSign: -1 },
    ];

    // Two clean bays per row with a central cross-walkway at x ≈ 0 for architectural depth
    const rowXs: number[] = [];
    for (let i = 0; i < 6; i++) {
      rowXs.push(-15.6 + i * pitchX); // -15.6 .. -4.2
    }
    for (let i = 0; i < 6; i++) {
      rowXs.push(4.2 + i * pitchX); // +4.2 .. +15.6
    }

    const bodyTransforms: InstanceTransform[] = [];
    const frontTransforms: InstanceTransform[] = [];
    const ledTransforms: InstanceTransform[] = [];
    const frontGeo = this.trackGeo(new THREE.PlaneGeometry(rackW * 0.92, rackH * 0.94));
    const ledGeo = this.trackGeo(new THREE.PlaneGeometry(0.08, 0.05));

    let ledIndex = 0;
    for (const row of backRows) {
      for (const rx of rowXs) {
        bodyTransforms.push({
          x: rx,
          y: rackH * 0.5,
          z: row.z,
          sx: rackW,
          sy: rackH,
          sz: rackD,
        });
        frontTransforms.push({
          x: rx,
          y: rackH * 0.5,
          z: row.z + row.faceSign * (rackD * 0.5 + 0.01),
          sx: 1,
          sy: 1,
          sz: 1,
          ry: row.faceSign === 1 ? 0 : Math.PI,
        });
        // Add 3 sparse dim white/blue LED dots per front-facing decorative rack
        if (row.faceSign === 1) {
          for (const ly of [2.4, 4.3, 6.0]) {
            const ledColor =
              DECORATIVE_LED_PALETTE[ledIndex % DECORATIVE_LED_PALETTE.length]!;
            ledTransforms.push({
              x: rx + rackW * 0.36,
              y: ly,
              z: row.z + rackD * 0.5 + 0.018,
              sx: 1,
              sy: 1,
              sz: 1,
              color: ledColor,
            });
            ledIndex++;
          }
        }
      }
    }

    const bodyMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, decoBodyMat, bodyTransforms.length),
    );
    populateInstancedMesh(bodyMesh, bodyTransforms);
    this.rootGroup.add(bodyMesh);

    const frontMesh = this.trackInstanced(
      new THREE.InstancedMesh(frontGeo, decoFrontMat, frontTransforms.length),
    );
    populateInstancedMesh(frontMesh, frontTransforms);
    this.rootGroup.add(frontMesh);

    const ledMesh = this.trackInstanced(
      new THREE.InstancedMesh(ledGeo, decoLedMat, ledTransforms.length),
    );
    populateInstancedMesh(ledMesh, ledTransforms);
    this.rootGroup.add(ledMesh);

    // Optional far-flank racks on the hero row (z = 0), strictly outside the lesson racks
    const maxFlanks = 8;
    const flankBody = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, decoBodyMat, maxFlanks),
    );
    const flankFront = this.trackInstanced(
      new THREE.InstancedMesh(frontGeo, decoFrontMat, maxFlanks),
    );
    const flankLed = this.trackInstanced(
      new THREE.InstancedMesh(ledGeo, decoLedMat, maxFlanks * 3),
    );
    this.flankRackMesh = flankBody;
    this.flankRackFrontMesh = flankFront;
    this.flankRackLedMesh = flankLed;
    this.rootGroup.add(flankBody, flankFront, flankLed);
    this.populateMainRowFlanks();
  }

  private populateMainRowFlanks(): void {
    if (!this.flankRackMesh || !this.flankRackFrontMesh || !this.flankRackLedMesh) {
      return;
    }
    const rackW = 2.04;
    const rackH = 7.45;
    const rackD = 1.32;
    const safeLeft = this.layoutMinX - 4.2;
    const safeRight = this.layoutMaxX + 4.4;

    const candidateXs = [-17.8, -15.5, -13.2, -10.9, 12.6, 14.9, 17.2];
    const validXs = candidateXs.filter((x) => x <= safeLeft || x >= safeRight);

    const bodies: InstanceTransform[] = [];
    const fronts: InstanceTransform[] = [];
    const leds: InstanceTransform[] = [];
    let ledIdx = 0;

    for (const rx of validXs) {
      bodies.push({ x: rx, y: rackH * 0.5, z: -0.15, sx: rackW, sy: rackH, sz: rackD });
      fronts.push({ x: rx, y: rackH * 0.5, z: -0.15 + rackD * 0.5 + 0.01, sx: 1, sy: 1, sz: 1 });
      for (const ly of [2.5, 4.4, 6.1]) {
        leds.push({
          x: rx + rackW * 0.36,
          y: ly,
          z: -0.15 + rackD * 0.5 + 0.018,
          sx: 1,
          sy: 1,
          sz: 1,
          color: DECORATIVE_LED_PALETTE[ledIdx % DECORATIVE_LED_PALETTE.length]!,
        });
        ledIdx++;
      }
    }

    this.flankRackMesh.count = bodies.length;
    this.flankRackFrontMesh.count = fronts.length;
    this.flankRackLedMesh.count = leds.length;
    if (bodies.length > 0) {
      populateInstancedMesh(this.flankRackMesh, bodies);
      populateInstancedMesh(this.flankRackFrontMesh, fronts);
      populateInstancedMesh(this.flankRackLedMesh, leds);
    }
  }

  private buildHotAisleContainment(unitBoxGeo: THREE.BoxGeometry): void {
    const frameMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#a8b4c4",
        roughness: 0.42,
        metalness: 0.45,
      }),
    );
    const glassMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        color: "#d4e7f7",
        roughness: 0.16,
        metalness: 0.05,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
    );

    const frameItems: InstanceTransform[] = [];
    const glassItems: InstanceTransform[] = [];

    // Two contained hot aisles: between z = -7.2 & -11.4 (center -9.3), and -17.2 & -21.4 (center -19.3)
    const aisleZs = [-9.3, -19.3];
    const aisleDepth = 2.88;
    const roofY = 7.55;
    // Left bay (-16.6..-3.2) and right bay (+3.2..+16.6)
    const bays: { minX: number; maxX: number }[] = [
      { minX: -16.7, maxX: -3.1 },
      { minX: 3.1, maxX: 16.7 },
    ];

    for (const az of aisleZs) {
      for (const bay of bays) {
        const bayW = bay.maxX - bay.minX;
        const bayMidX = (bay.minX + bay.maxX) * 0.5;

        // Overhead containment glass roof panel
        glassItems.push({
          x: bayMidX,
          y: roofY,
          z: az,
          sx: bayW - 0.12,
          sy: 0.06,
          sz: aisleDepth,
        });

        // Longitudinal roof frame rails
        frameItems.push(
          { x: bayMidX, y: roofY, z: az - aisleDepth * 0.5, sx: bayW, sy: 0.12, sz: 0.10 },
          { x: bayMidX, y: roofY, z: az + aisleDepth * 0.5, sx: bayW, sy: 0.12, sz: 0.10 },
        );

        // End-of-aisle sliding glass containment doors (at both ends of each bay)
        for (const endX of [bay.minX, bay.maxX]) {
          // Door outer vertical posts & top header
          frameItems.push(
            { x: endX, y: roofY * 0.5, z: az - aisleDepth * 0.5, sx: 0.12, sy: roofY, sz: 0.12 },
            { x: endX, y: roofY * 0.5, z: az + aisleDepth * 0.5, sx: 0.12, sy: roofY, sz: 0.12 },
            { x: endX, y: roofY, z: az, sx: 0.14, sy: 0.16, sz: aisleDepth + 0.12 },
            // Center vertical sliding-door meeting stile
            { x: endX, y: roofY * 0.5, z: az, sx: 0.08, sy: roofY - 0.2, sz: 0.08 },
          );
          // Glass door leaf
          glassItems.push({
            x: endX,
            y: roofY * 0.5,
            z: az,
            sx: 0.05,
            sy: roofY - 0.24,
            sz: aisleDepth - 0.2,
          });
        }
      }
    }

    const frameMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, frameMat, frameItems.length),
    );
    populateInstancedMesh(frameMesh, frameItems);
    this.rootGroup.add(frameMesh);

    const glassMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, glassMat, glassItems.length),
    );
    populateInstancedMesh(glassMesh, glassItems);
    this.rootGroup.add(glassMesh);
  }

  private buildOverheadCableTrays(unitBoxGeo: THREE.BoxGeometry): void {
    // Muted architectural yellow fiber raceway (low-saturation, never neon)
    const fiberYellowMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#d4b342",
        roughness: 0.44,
        metalness: 0.12,
      }),
    );
    // Grey metallic ladder rack
    const ladderGreyMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#8b98a9",
        roughness: 0.48,
        metalness: 0.45,
      }),
    );
    const rodMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#aeb9c7",
        roughness: 0.5,
        metalness: 0.4,
      }),
    );

    const fiberItems: InstanceTransform[] = [];
    const ladderItems: InstanceTransform[] = [];
    const rodItems: InstanceTransform[] = [];

    // Placed at y = 9.55 (well clear of 7.53m racks and floating rack banners!)
    const trayY = 9.55;
    const fiberY = 9.15;
    const rowZs = [0.0, -7.2, -11.4, -17.2, -21.4];
    const spanW = 36;

    for (const rz of rowZs) {
      // Yellow fiber raceway channel along each row
      fiberItems.push({
        x: 0,
        y: fiberY,
        z: rz + 0.28,
        sx: spanW,
        sy: 0.16,
        sz: 0.24,
      });

      // Grey ladder rack: two parallel side stringers
      ladderItems.push(
        { x: 0, y: trayY, z: rz - 0.34, sx: spanW, sy: 0.10, sz: 0.06 },
        { x: 0, y: trayY, z: rz + 0.16, sx: spanW, sy: 0.10, sz: 0.06 },
      );

      // Cross rungs along ladder rack (spaced every 1.6m for crisp silhouette)
      for (let rx = -17.6; rx <= 17.6; rx += 1.6) {
        ladderItems.push({
          x: rx,
          y: trayY - 0.02,
          z: rz - 0.09,
          sx: 0.05,
          sy: 0.04,
          sz: 0.50,
        });
      }

      // Threaded ceiling suspension rods every 6m
      const rodH = HALL_BOUNDS.ceilingY - fiberY;
      for (let rx = -15; rx <= 15; rx += 6) {
        rodItems.push({
          x: rx,
          y: fiberY + rodH * 0.5,
          z: rz + 0.28,
          sx: 0.04,
          sy: rodH,
          sz: 0.04,
        });
        rodItems.push({
          x: rx,
          y: trayY + (HALL_BOUNDS.ceilingY - trayY) * 0.5,
          z: rz - 0.34,
          sx: 0.04,
          sy: HALL_BOUNDS.ceilingY - trayY,
          sz: 0.04,
        });
      }
    }

    const fiberMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, fiberYellowMat, fiberItems.length),
    );
    populateInstancedMesh(fiberMesh, fiberItems);
    this.rootGroup.add(fiberMesh);

    const ladderMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, ladderGreyMat, ladderItems.length),
    );
    populateInstancedMesh(ladderMesh, ladderItems);
    this.rootGroup.add(ladderMesh);

    const rodMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, rodMat, rodItems.length),
    );
    populateInstancedMesh(rodMesh, rodItems);
    this.rootGroup.add(rodMesh);
  }

  private buildCoolingUnits(unitBoxGeo: THREE.BoxGeometry): void {
    // Low-saturation clean architectural CRAH / CRAC cooling cabinets along right wall
    const cabinetMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#dde4ed",
        roughness: 0.52,
        metalness: 0.16,
      }),
    );
    const grilleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#7c8a9c",
        roughness: 0.65,
        metalness: 0.28,
      }),
    );
    const plenumMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: "#c5cfd9",
        roughness: 0.58,
        metalness: 0.22,
      }),
    );

    const unitZs = [-22.5, -16.0, -9.5, -3.0, 3.5, 10.0];
    const unitX = HALL_BOUNDS.maxX - 1.35;
    const unitW = 2.4; // depth out from wall (X)
    const unitH = 6.8;
    const unitL = 4.2; // length along wall (Z)

    const cabinets: InstanceTransform[] = [];
    const grilles: InstanceTransform[] = [];
    const plenums: InstanceTransform[] = [];

    for (const uz of unitZs) {
      cabinets.push({
        x: unitX,
        y: unitH * 0.5,
        z: uz,
        sx: unitW,
        sy: unitH,
        sz: unitL,
      });
      // Upper intake return grille & lower discharge louver facing the hall (-X)
      grilles.push(
        {
          x: unitX - unitW * 0.5 - 0.03,
          y: unitH * 0.72,
          z: uz,
          sx: 0.06,
          sy: 2.1,
          sz: unitL * 0.82,
        },
        {
          x: unitX - unitW * 0.5 - 0.03,
          y: unitH * 0.24,
          z: uz,
          sx: 0.06,
          sy: 1.4,
          sz: unitL * 0.82,
        },
      );
      // Overhead return-air plenum duct connecting unit to ceiling
      const ductH = HALL_BOUNDS.ceilingY - unitH;
      plenums.push({
        x: unitX + 0.1,
        y: unitH + ductH * 0.5,
        z: uz,
        sx: unitW * 0.76,
        sy: ductH,
        sz: unitL * 0.72,
      });
    }

    const cabMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, cabinetMat, cabinets.length),
    );
    populateInstancedMesh(cabMesh, cabinets);
    this.rootGroup.add(cabMesh);

    const grilleMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, grilleMat, grilles.length),
    );
    populateInstancedMesh(grilleMesh, grilles);
    this.rootGroup.add(grilleMesh);

    const plenumMesh = this.trackInstanced(
      new THREE.InstancedMesh(unitBoxGeo, plenumMat, plenums.length),
    );
    populateInstancedMesh(plenumMesh, plenums);
    this.rootGroup.add(plenumMesh);
  }
}
