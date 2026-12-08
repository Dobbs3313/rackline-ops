import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  STATUS_COLORS,
  type CameraPreset,
  type ClusterSnapshot,
  type Id,
  type NodeState,
  type RoomStyle,
  type SceneController,
} from "../core/contracts";
import {
  DataHallRoom,
  LowFpsFallbackMonitor,
  clampCameraToHall,
} from "./room";
import {
  SceneAnimationState,
  type ActiveFlightArc,
  type RenderedDissolvingLabel,
  type RenderedDissolvingPod,
  type RenderedPodInstance,
} from "./animation";
import {
  CAMERA_FOV_DEG,
  PENDING_PAD_DEPTH,
  PENDING_PAD_WIDTH,
  POD_SHELF_DEPTH,
  POD_SHELF_THICKNESS,
  POD_SHELF_Z,
  POD_SIZE,
  PLINTH_HEIGHT,
  HEADER_HEIGHT,
  RACK_DEPTH,
  RACK_INNER_WIDTH,
  RACK_WIDTH,
  SERVER_DEPTH,
  SERVER_FRONT_Z,
  U_HEIGHT,
  VM_SHELF_WIDTH,
  clamp,
  classifyBareMetalProvisionStage,
  computeAllPodPlacements,
  computeAutoFollowFraming,
  computeDatacenterLayout,
  computeNodeFollowFraming,
  computePresetCameraFraming,
  computeVisualDurations,
  computeVmPlacements,
  easeInOutCubic,
  evaluateFlightArc,
  findDatastoreMemberForNode,
  formatActiveFocusLabel,
  hasCommandOperationLog,
  isNodeActiveFocus,
  isNodeCordoned,
  isNodeFailedState,
  isNodeNewVersion,
  isNodeUpdatingOrFaulted,
  normalizeSafeViewportInsets,
  pickAutoFollowNodeId,
  type ActiveMoveEndpoint,
  type CameraFraming,
  type DatacenterLayout,
  type NetworkDevicePlacement,
  type RackPlacement,
  type SafeViewportInsets,
  type SafeViewportInsetsPx,
  type ServerPlacement,
  type VmLayoutData,
  type VmPlacement,
} from "./layout";
import {
  createBlankingPanelTexture,
  createCapacityBarsTexture,
  createCapacityPendingHeaderTexture,
  createCopyCountBannerTexture,
  createCordonTagTexture,
  createCrashBadgeTexture,
  createCrashedPodTexture,
  createDatastoreBadgeTexture,
  createDiskBayTexture,
  createDissolveLabelTexture,
  createDownLinkMarkerTexture,
  createDrainLockBadgeTexture,
  createEvictedHuskTexture,
  createEvictedPileBadgeTexture,
  createFaultBadgeTexture,
  createFollowMarkerTexture,
  createFrozenPodTexture,
  createGuestVmTileTexture,
  createHazardStripeTexture,
  createHpaGaugeTexture,
  createIoBlockedBadgeTexture,
  createMemoryPressureBadgeTexture,
  createNetworkDeviceFrontTexture,
  createNoNetworkBadgeTexture,
  createNodePlateTexture,
  createNodeTimerStripTexture,
  createNooutBannerTexture,
  createOomBadgeTexture,
  createPendingReasonChipTexture,
  createPendingSignTexture,
  createPodQosTexture,
  createPodTexture,
  createPreemptedLabelTexture,
  createPriorityChevronTexture,
  createQosLegendTexture,
  createRackAzCapacityPillTexture,
  createRackHeaderTexture,
  createRackRailTexture,
  createRackStoragePillTexture,
  createRewindBannerTexture,
  createSelfHealBannerTexture,
  createServerFrontTexture,
  createStatusTagTexture,
  createSuspectPodTexture,
  createTaintBadgeTexture,
  createTrustBadgeTexture,
  createTrustLinkReasonTexture,
  createTwoLayerStripTexture,
  createUnreachablePodTexture,
  createUpstreamWallTexture,
  createVipFlagTexture,
  createVmActivityTexture,
  createVmBlockTexture,
  createZoneModeBannerTexture,
  drawCapacityBars,
  drawCapacityPendingHeader,
  drawCopyCountBanner,
  drawCrashBadge,
  drawDatastoreBadge,
  drawDiskBay,
  drawDissolveLabel,
  drawDrainLockBadge,
  drawEvictedPileBadge,
  drawFollowMarkerTag,
  drawGuestVmTile,
  drawHostPlate,
  drawHpaGauge,
  drawIoBlockedBadge,
  drawMemoryPressureBadge,
  drawNetworkDeviceFront,
  drawNodePlate,
  drawNodeTimerStrip,
  drawNooutBanner,
  drawOomBadge,
  drawPendingReasonChip,
  drawPendingSign,
  drawPreemptedLabel,
  drawQosLegend,
  drawRackAzCapacityPill,
  drawRackStoragePill,
  drawRewindBanner,
  drawSelfHealBanner,
  drawTaintBadge,
  drawTrustBadge,
  drawTrustLinkReasonLabel,
  drawTwoLayerStrip,
  drawVipFlag,
  drawVmActivityTag,
  drawVmBlockPlate,
  drawZoneModeBanner,
  type DynamicCanvasTexture,
} from "./textures";
import {
  STORAGE_COLORS,
  StorageAnimationTracker,
  computeRackStorageSummaries,
  computeRecoveryFlowSpeedScale,
  computeServerDiskBays,
  computeStorageCopyHealth,
  computeStorageHudPlacements,
  getBlockedWorkloadsOnServer,
  getStorageServerIds,
  hasStorageData,
  resolveNooutFlags,
  resolveRecoveryFlowPaths,
  type ResolvedDiskBay,
  type ResolvedRecoveryFlow,
  type StorageHudPlacements,
} from "./storage";
import {
  NETWORK_COLORS,
  NetworkAnimationTracker,
  buildCableSegments,
  classifyNodeTimerTone,
  computeResolvedNetworkLinks,
  evaluatePolyline,
  extractZoneModeBanner,
  formatNodeTaintsSummary,
  getBondSummaryForServer,
  resolveNetworkDevices,
  type ResolvedNetworkLink,
  type UpstreamWallPlacement,
} from "./network";
import {
  MAX_TRUST_REASON_LABELS,
  classifyNodeTrust,
  computeTrustLinkGeometries,
  computeTrustLinkReasonLabels,
  evaluateCubicBezier,
  type ResolvedTrustLink,
  type TrustReasonLabelPlacement,
} from "./trust";
import {
  GUEST_VM_SHELF_THICKNESS,
  GUEST_VM_Z,
  GuestVmAnimationTracker,
  MIGRATION_BEAM_CORE_RADIUS,
  MIGRATION_BEAM_GLOW_RADIUS,
  MIGRATION_BEAM_SEGMENTS,
  VIRT_COLORS,
  evaluateMigrationBeam,
  hasGuestVmWorkloads,
  type GuestVmShelfPlacement,
  type GuestVmTileVisualState,
  type MigrationBeamVisual,
} from "./virt";
import {
  SELF_HEAL_BANNER_Z,
  SELF_HEAL_COLORS,
  SelfHealAnimationTracker,
  computeCrashedPodBadges,
  computeRackAzCapacitySummaries,
  computeSelfHealHudPlacements,
  deriveSelfHealBannerVisual,
  deriveTwoLayerStripState,
  deriveVmSelfHealPlateInfo,
  evaluateVmHopArc,
  formatSimDuration,
  hasAnySelfHealSignals,
  hasHostStates,
  hasSelfHealingState,
  isVmDeadState,
  resolveHostVisualState,
  type ActiveVmHaHop,
  type RackAzCapacitySummary,
  type SelfHealHudPlacements,
} from "./selfHeal";
import {
  CAPACITY_COLORS,
  CapacityAnimationTracker,
  classifyPriorityTier,
  computeCapacityPendingPodPosition,
  computeCapacityPendingTrayLayout,
  computeEvictedHuskPlacements,
  computeHpaGauges,
  computeOomPodBadges,
  computePendingPodChips,
  computeServerCapacityBars,
  computeSpareServerCables,
  getNodePressureConditions,
  hasCapacityData,
  hasHpaData,
  hasMemoryPressure,
  hasPriorityData,
  hasQosData,
  isUnjoinedServer,
  type ActiveEvictedPopOut,
  type ActivePreemptedFadeOut,
  type CapacityPendingTrayLayout,
  type EvictedHuskPlacement,
} from "./capacity";

const FLIGHT_ARC_POOL_SIZE = 32;
const FLIGHT_ARC_POINTS = 18;
const FLIGHT_ARC_SEGMENTS = FLIGHT_ARC_POINTS - 1;
const FLIGHT_ARC_RADIUS = 0.032;
const MAX_MIGRATION_BEAMS = 12;
const MIGRATION_BEADS_PER_BEAM = 4;
const CRASH_BADGE_POOL_SIZE = 16;
const PENDING_REASON_CHIP_POOL_SIZE = 14;
const EVICTED_HUSK_CAPACITY = 48;
const EVICTED_PILE_BADGE_POOL_SIZE = 12;
const OOM_BADGE_POOL_SIZE = 16;
const PREEMPTED_POOL_SIZE = 12;
const HPA_GAUGE_POOL_SIZE = 6;
const SPARE_CABLE_SEG_CAPACITY = 48;
const SPARE_CABLE_BEAD_CAPACITY = 16;
const MAX_VM_HA_HOPS = 12;
const VM_HA_HOP_SEGMENTS = 14;
const INITIAL_TRUST_LINK_CAPACITY = 96;
const TRUST_LINK_SEGMENTS = 12;
const EVAC_OUTLINE_POOL_SIZE = 32;
const DISSOLVE_POD_POOL_SIZE = 24;
const DISSOLVE_LABEL_POOL_SIZE = 8;
const INITIAL_POD_CAPACITY = 256;
const INITIAL_NETWORK_CABLE_ACTIVE_CAPACITY = 1024;
const INITIAL_NETWORK_CABLE_DIM_CAPACITY = 512;
const INITIAL_NETWORK_BEAD_CAPACITY = 256;
const INITIAL_STORAGE_RECOVERY_PATH_CAPACITY = 256;
const INITIAL_STORAGE_RECOVERY_BEAD_CAPACITY = 128;
const DOWN_LINK_MARKER_POOL_SIZE = 32;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

interface VmVisual {
  nodeId: Id;
  placement: VmPlacement;
  group: THREE.Group;
  bodyGroup: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  plateMat: THREE.MeshBasicMaterial;
  plateTexture: DynamicCanvasTexture;
  lastPlateKey: string;
  ghostLine: THREE.LineSegments;
  ghostMat: THREE.LineBasicMaterial;
  outlineGroup: THREE.Group;
  outlineMats: THREE.MeshBasicMaterial[];
  followGlowGroup: THREE.Group;
  followGlowMats: THREE.MeshBasicMaterial[];
  followMarkerMesh: THREE.Mesh;
  followMarkerMat: THREE.MeshBasicMaterial;
  followMarkerTexture: DynamicCanvasTexture;
  lastFollowMarkerKey: string;
  activityMesh: THREE.Mesh;
  activityMat: THREE.MeshBasicMaterial;
  activityTexture: DynamicCanvasTexture;
  lastActivityKey: string;
  trustBadgeMesh: THREE.Mesh;
  trustBadgeMat: THREE.MeshBasicMaterial;
  trustBadgeTexture: DynamicCanvasTexture | null;
  lastTrustBadgeKey: string;
  twoLayerStripMesh: THREE.Mesh;
  twoLayerStripMat: THREE.MeshBasicMaterial;
  twoLayerStripTexture: DynamicCanvasTexture | null;
  lastTwoLayerKey: string;
  hitMesh: THREE.Mesh;
}

interface ServerVisual {
  nodeId: Id;
  placement: ServerPlacement;
  group: THREE.Group;
  chassisMat: THREE.MeshStandardMaterial;
  driveLedMesh: THREE.Mesh;
  driveLedMat: THREE.MeshBasicMaterial;
  plateMat: THREE.MeshBasicMaterial;
  plateMesh: THREE.Mesh;
  plateTexture: DynamicCanvasTexture;
  lastPlateKey: string;
  healthLedMat: THREE.MeshBasicMaterial;
  identifyLedMat: THREE.MeshBasicMaterial;
  progressGroup: THREE.Group;
  progressFillMesh: THREE.Mesh;
  progressFillMat: THREE.MeshBasicMaterial;
  writingTagMesh: THREE.Mesh;
  writingTagMat: THREE.MeshBasicMaterial;
  outlineGroup: THREE.Group;
  outlineMats: THREE.MeshBasicMaterial[];
  followGlowGroup: THREE.Group;
  followGlowMats: THREE.MeshBasicMaterial[];
  followMarkerMesh: THREE.Mesh;
  followMarkerMat: THREE.MeshBasicMaterial;
  followMarkerTexture: DynamicCanvasTexture;
  lastFollowMarkerKey: string;
  cordonTagMesh: THREE.Mesh;
  faultBadgeMesh: THREE.Mesh;
  statusTagMesh: THREE.Mesh;
  statusTagMat: THREE.MeshBasicMaterial;
  datastoreBadgeMesh: THREE.Mesh;
  datastoreBadgeMat: THREE.MeshBasicMaterial;
  datastoreBadgeTexture: DynamicCanvasTexture;
  lastDatastoreBadgeKey: string;
  trustBadgeMesh: THREE.Mesh;
  trustBadgeMat: THREE.MeshBasicMaterial;
  trustBadgeTexture: DynamicCanvasTexture | null;
  lastTrustBadgeKey: string;
  leaderRimGroup: THREE.Group;
  leaderRimMats: THREE.MeshBasicMaterial[];
  noNetworkBadgeMesh: THREE.Mesh;
  timerStripMesh: THREE.Mesh;
  timerStripMat: THREE.MeshBasicMaterial;
  timerStripTexture: DynamicCanvasTexture | null;
  lastTimerStripKey: string;
  taintBadgeMesh: THREE.Mesh;
  taintBadgeMat: THREE.MeshBasicMaterial;
  taintBadgeTexture: DynamicCanvasTexture | null;
  lastTaintBadgeKey: string;
  drainLockMesh: THREE.Mesh;
  drainLockMat: THREE.MeshBasicMaterial;
  drainLockTexture: DynamicCanvasTexture | null;
  lastDrainLockKey: string;
  ioBlockedMesh: THREE.Mesh;
  ioBlockedMat: THREE.MeshBasicMaterial;
  ioBlockedTexture: DynamicCanvasTexture | null;
  lastIoBlockedKey: string;
  capacityBarsMesh: THREE.Mesh;
  capacityBarsMat: THREE.MeshBasicMaterial;
  capacityBarsTexture: DynamicCanvasTexture | null;
  lastCapacityBarsKey: string;
  pressureBadgeMesh: THREE.Mesh;
  pressureBadgeMat: THREE.MeshBasicMaterial;
  pressureBadgeTexture: DynamicCanvasTexture | null;
  lastPressureBadgeKey: string;
  shelfGroup: THREE.Group;
  shelfEdgeMat: THREE.MeshBasicMaterial;
  hitMesh: THREE.Mesh;
}

interface NetworkDeviceVisual {
  deviceId: Id;
  placement: NetworkDevicePlacement;
  group: THREE.Group;
  chassisMat: THREE.MeshStandardMaterial;
  frontTexture: DynamicCanvasTexture;
  frontMat: THREE.MeshBasicMaterial;
  lastDrawKey: string;
  hitMesh: THREE.Mesh;
}

interface VipFlagVisual {
  vipId: Id;
  group: THREE.Group;
  poleMat: THREE.MeshBasicMaterial;
  flagMat: THREE.MeshBasicMaterial;
  flagTexture: DynamicCanvasTexture;
  lastFlagKey: string;
  hitMesh: THREE.Mesh;
}

interface DiskBayVisual {
  diskId: Id;
  serverId: Id;
  group: THREE.Group;
  carrierMesh: THREE.Mesh;
  carrierMat: THREE.MeshStandardMaterial;
  faceMesh: THREE.Mesh;
  faceMat: THREE.MeshBasicMaterial;
  faceTexture: DynamicCanvasTexture;
  ledMesh: THREE.Mesh;
  ledMat: THREE.MeshBasicMaterial;
  hitMesh: THREE.Mesh;
  lastDrawKey: string;
  resolved: ResolvedDiskBay;
}

interface RackStoragePillVisual {
  rackId: Id;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  texture: DynamicCanvasTexture;
  lastKey: string;
}

interface RackAzCapacityPillVisual {
  rackId: Id;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  texture: DynamicCanvasTexture;
  lastKey: string;
}

interface CrashBadgeSlot {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  texture: DynamicCanvasTexture | null;
  lastKey: string;
}

interface CapacityMeshSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  texture: DynamicCanvasTexture | null;
  lastKey: string;
}

interface PreemptedPodSlot {
  group: THREE.Group;
  cubeMat: THREE.MeshStandardMaterial;
  wireMat: THREE.MeshBasicMaterial;
}

interface DissolvePodPoolSlot {
  group: THREE.Group;
  cubeMesh: THREE.Mesh;
  cubeMat: THREE.MeshStandardMaterial;
  wireMesh: THREE.Mesh;
  wireMat: THREE.MeshBasicMaterial;
}

interface DissolveLabelPoolSlot {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  texture: DynamicCanvasTexture;
  lastKey: string;
}

interface TrustReasonLabelSlot {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  texture: DynamicCanvasTexture | null;
  lastKey: string;
}

interface GuestVmTileMesh {
  tileKey: string;
  group: THREE.Group;
  frameMesh: THREE.Mesh;
  frameMat: THREE.MeshBasicMaterial;
  bodyMesh: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  plateMesh: THREE.Mesh;
  plateMat: THREE.MeshBasicMaterial;
  plateTexture: DynamicCanvasTexture;
  bootSpinnerMesh: THREE.Mesh;
  bootSpinnerMat: THREE.MeshBasicMaterial;
  outlineGroup: THREE.Group;
  outlineMats: THREE.MeshBasicMaterial[];
  hitMesh: THREE.Mesh;
  lastPlateKey: string;
  lastNodeId: Id | null;
  hasPositioned: boolean;
}

interface RackVisual {
  rackId: Id;
  centerX: number;
  group: THREE.Group;
  headerMat: THREE.MeshBasicMaterial;
  headerTex: THREE.CanvasTexture | null;
  lastHeaderKey: string;
  accentMat: THREE.MeshBasicMaterial;
}

interface CameraTween {
  fromPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toPos: THREE.Vector3;
  toTarget: THREE.Vector3;
  elapsed: number;
  duration: number;
  isFollowTween?: boolean;
}

export interface ScenePerformanceStats {
  fps: number;
  drawCalls: number;
  roomStyle: RoomStyle;
  textureInitMs: number;
}

export interface SceneOptions {
  onUserCameraInteract?: () => void;
  initialRoomStyle?: RoomStyle;
  onRoomStyleAutoFallback?: (nextStyle: RoomStyle, message: string) => void;
}

export interface ExtendedSceneController extends SceneController {
  /** Toggle visibility of the 3D rack/cable network overlay. */
  setNetworkOverlay(on: boolean): void;
  /** Switch how the room around the racks is drawn (daylight / simple / night). */
  setRoomStyle(style: RoomStyle): void;
  /** Pass HUD-occluded pixel insets so camera presets frame inside the free viewport. */
  setSafeViewportInsets?(insets: SafeViewportInsetsPx): void;
  /** Read current FPS, draw calls, active room style, and startup texture init timing. */
  getPerformanceStats?(): ScenePerformanceStats;
}

export function createScene(
  container: HTMLElement,
  options?: SceneOptions,
): ExtendedSceneController {
  const initialRoomStyle: RoomStyle = options?.initialRoomStyle ?? "daylight";
  const wrapper = document.createElement("div");
  wrapper.style.position = "relative";
  wrapper.style.width = "100%";
  wrapper.style.height = "100%";
  wrapper.style.overflow = "hidden";
  wrapper.style.background = initialRoomStyle === "night" ? "#090d14" : "#dce6f2";
  container.appendChild(wrapper);

  const initialWidth = Math.max(1, container.clientWidth || 1280);
  const initialHeight = Math.max(1, container.clientHeight || 720);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: "default",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(initialWidth, initialHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.style.display = "block";
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  wrapper.appendChild(renderer.domElement);

  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  // Lightweight hover readout pill inside wrapper
  const tooltipEl = document.createElement("div");
  tooltipEl.style.position = "absolute";
  tooltipEl.style.pointerEvents = "none";
  tooltipEl.style.display = "none";
  tooltipEl.style.padding = "6px 10px";
  tooltipEl.style.borderRadius = "8px";
  tooltipEl.style.background = "rgba(10, 15, 24, 0.92)";
  tooltipEl.style.border = "1px solid rgba(148, 163, 184, 0.35)";
  tooltipEl.style.color = "#f1f5f9";
  tooltipEl.style.fontFamily =
    "system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  tooltipEl.style.fontSize = "13px";
  tooltipEl.style.fontWeight = "600";
  tooltipEl.style.letterSpacing = "0.01em";
  tooltipEl.style.whiteSpace = "nowrap";
  tooltipEl.style.zIndex = "5";
  tooltipEl.style.boxShadow = "0 6px 18px rgba(0, 0, 0, 0.45)";
  wrapper.appendChild(tooltipEl);

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(
    CAMERA_FOV_DEG,
    initialWidth / initialHeight,
    0.1,
    120,
  );
  camera.position.set(0, 4.8, 13.5);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 1.6;
  controls.maxDistance = 23.5;
  controls.minPolarAngle = Math.PI * 0.08;
  controls.maxPolarAngle = Math.PI * 0.485;
  controls.target.set(0, 2.6, 0.4);
  controls.update();

  // Procedural data hall (Daylight / Simple / Night), lights, environment map, and floor
  const textureInitStartMs = performance.now();
  const room = new DataHallRoom(scene, renderer, {
    anisotropy,
    initialStyle: initialRoomStyle,
  });
  wrapper.style.background = room.getWrapperBackground();

  // Shared textures (generated once in code)
  const railTex = createRackRailTexture(anisotropy);
  const blankingTex = createBlankingPanelTexture(anisotropy);
  const front1UTex = createServerFrontTexture("1U", anisotropy);
  const front2UTex = createServerFrontTexture("2U", anisotropy);
  const cordonTagTex = createCordonTagTexture(anisotropy);
  const hazardStripeTex = createHazardStripeTexture(anisotropy);
  const faultBadgeTex = createFaultBadgeTexture(anisotropy);
  const noNetworkBadgeTex = createNoNetworkBadgeTexture(anisotropy);
  const downLinkMarkerTex = createDownLinkMarkerTexture(anisotropy);
  const podTex = createPodTexture(anisotropy);
  const unreachablePodTex = createUnreachablePodTexture(anisotropy);
  const frozenPodTex = createFrozenPodTexture(anisotropy);
  const suspectPodTex = createSuspectPodTexture(anisotropy);
  const crashedPodTex = createCrashedPodTexture(anisotropy);
  const podQosGuaranteedTex = createPodQosTexture("Guaranteed", anisotropy);
  const podQosBurstableTex = createPodQosTexture("Burstable", anisotropy);
  const podQosBestEffortTex = createPodQosTexture("BestEffort", anisotropy);
  const priorityChevron1Tex = createPriorityChevronTexture("high", anisotropy);
  const priorityChevron2Tex = createPriorityChevronTexture("critical", anisotropy);
  const evictedHuskTex = createEvictedHuskTexture(anisotropy);

  const writingOsTagTex = createStatusTagTexture(
    "WRITING OS",
    "#1a1406",
    STATUS_COLORS.working,
    "#fde68a",
    anisotropy,
  );
  const updatingTagTex = createStatusTagTexture(
    "UPDATING",
    "#1a1406",
    STATUS_COLORS.working,
    "#fde68a",
    anisotropy,
  );
  const postTagTex = createStatusTagTexture(
    "POST",
    "#1f1606",
    STATUS_COLORS.working,
    "#fef08a",
    anisotropy,
  );
  const rebootTagTex = createStatusTagTexture(
    "REBOOTING",
    "#0f131b",
    "#475569",
    "#94a3b8",
    anisotropy,
  );
  const notReadyTagTex = createStatusTagTexture(
    "STARTING",
    "#131b26",
    "#60a5fa",
    "#bfdbfe",
    anisotropy,
  );
  const powerOffTagTex = createStatusTagTexture(
    "POWER OFF",
    "#0f131b",
    "#64748b",
    "#94a3b8",
    anisotropy,
  );
  const bmcPowerTagTex = createStatusTagTexture(
    "BMC POWER-ON",
    "#081e2c",
    "#38bdf8",
    "#bae6fd",
    anisotropy,
  );
  const firmwarePostTagTex = createStatusTagTexture(
    "FIRMWARE POST",
    "#1f1606",
    "#f59e0b",
    "#fef08a",
    anisotropy,
  );
  const installingOsTagTex = createStatusTagTexture(
    "INSTALLING OS",
    "#07212e",
    "#22d3ee",
    "#cffafe",
    anisotropy,
  );
  const joiningTagTex = createStatusTagTexture(
    "JOINING CLUSTER",
    "#0c1c36",
    "#60a5fa",
    "#dbeafe",
    anisotropy,
  );
  const startupTextureInitMs = Math.max(0, performance.now() - textureInitStartMs);

  // Subtle illuminated cold-aisle floor guide strip
  const aisleStripGeo = new THREE.PlaneGeometry(10, 0.06);
  const aisleStripMat = new THREE.MeshBasicMaterial({
    color: "#1e3a5f",
    transparent: true,
    opacity: 0.75,
    toneMapped: false,
  });
  const aisleStrip = new THREE.Mesh(aisleStripGeo, aisleStripMat);
  aisleStrip.rotation.x = -Math.PI / 2;
  aisleStrip.position.set(0, 0.009, 1.32);
  scene.add(aisleStrip);

  const rackGroup = new THREE.Group();
  scene.add(rackGroup);

  // Pending holding area
  const pendingGroup = new THREE.Group();
  scene.add(pendingGroup);

  const pendingPedestalMat = new THREE.MeshStandardMaterial({
    color: "#161e2c",
    roughness: 0.62,
    metalness: 0.35,
  });
  const pendingPedestalGeo = new THREE.BoxGeometry(0.32, 1, 0.32);
  const pendingPedestal = new THREE.Mesh(pendingPedestalGeo, pendingPedestalMat);
  pendingPedestal.visible = false;
  pendingPedestal.castShadow = true;
  pendingGroup.add(pendingPedestal);

  const pendingBaseGeo = new THREE.BoxGeometry(0.95, 0.05, 0.95);
  const pendingBase = new THREE.Mesh(pendingBaseGeo, pendingPedestalMat);
  pendingBase.visible = false;
  pendingBase.receiveShadow = true;
  pendingGroup.add(pendingBase);

  const pendingPadGeo = new THREE.BoxGeometry(
    PENDING_PAD_WIDTH,
    0.06,
    PENDING_PAD_DEPTH,
  );
  const pendingPadMat = new THREE.MeshStandardMaterial({
    color: "#111827",
    roughness: 0.65,
    metalness: 0.2,
  });
  const pendingPadMesh = new THREE.Mesh(pendingPadGeo, pendingPadMat);
  pendingPadMesh.position.y = 0.03;
  pendingPadMesh.receiveShadow = true;
  pendingGroup.add(pendingPadMesh);

  const pendingRimGeo = new THREE.BoxGeometry(
    PENDING_PAD_WIDTH + 0.06,
    0.02,
    PENDING_PAD_DEPTH + 0.06,
  );
  const pendingRimMat = new THREE.MeshBasicMaterial({ color: "#334155" });
  const pendingRimMesh = new THREE.Mesh(pendingRimGeo, pendingRimMat);
  pendingRimMesh.position.y = 0.012;
  pendingGroup.add(pendingRimMesh);

  const pendingSignTex = createPendingSignTexture(anisotropy);
  drawPendingSign(pendingSignTex, 0);
  let lastPendingCount = 0;

  const pendingSignStandGeo = new THREE.BoxGeometry(0.08, 0.78, 0.08);
  const pendingSignStandMat = new THREE.MeshStandardMaterial({
    color: "#1f2937",
    roughness: 0.5,
    metalness: 0.4,
  });
  const pendingSignStand = new THREE.Mesh(
    pendingSignStandGeo,
    pendingSignStandMat,
  );
  pendingSignStand.position.set(0, 0.39, -PENDING_PAD_DEPTH * 0.42);
  pendingGroup.add(pendingSignStand);

  const pendingSignGeo = new THREE.PlaneGeometry(1.56, 0.58);
  const pendingSignMat = new THREE.MeshBasicMaterial({
    map: pendingSignTex.texture,
    transparent: false,
  });
  const pendingSignMesh = new THREE.Mesh(pendingSignGeo, pendingSignMat);
  pendingSignMesh.position.set(0, 0.80, -PENDING_PAD_DEPTH * 0.42 + 0.05);
  pendingSignMesh.rotation.x = -0.14;
  pendingGroup.add(pendingSignMesh);

  // Instanced pods
  const podGeo = new THREE.BoxGeometry(POD_SIZE, POD_SIZE, POD_SIZE);
  const podMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: podTex,
    roughness: 0.36,
    metalness: 0.12,
  });
  let podCapacity = INITIAL_POD_CAPACITY;
  let podInstancedMesh = createPodInstancedMesh(podGeo, podMat, podCapacity);
  scene.add(podInstancedMesh);

  // Ghosted hatched unreachable pods (with "?" marker) + fading outline terminating pods
  const unreachablePodMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: unreachablePodTex,
    roughness: 0.45,
    metalness: 0.08,
    transparent: true,
    opacity: 0.78,
  });
  let unreachablePodMesh = createPodInstancedMesh(podGeo, unreachablePodMat, podCapacity);
  unreachablePodMesh.renderOrder = 8;
  scene.add(unreachablePodMesh);

  const terminatingPodMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  });
  let terminatingPodMesh = createPodInstancedMesh(podGeo, terminatingPodMat, podCapacity);
  terminatingPodMesh.renderOrder = 9;
  scene.add(terminatingPodMesh);

  const terminatingCageGeo = createWireframeBoxGeometry(POD_SIZE * 1.12, POD_SIZE * 0.11);
  const terminatingCageMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.76,
    depthWrite: false,
  });
  let terminatingCageMesh = createPodInstancedMesh(
    terminatingCageGeo,
    terminatingCageMat,
    podCapacity,
  );
  terminatingCageMesh.renderOrder = 10;
  scene.add(terminatingCageMesh);

  // Frozen/paused pods when workload.storageBlocked === true (zero-cost when count === 0)
  const frozenPodMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: frozenPodTex,
    roughness: 0.30,
    metalness: 0.14,
  });
  let frozenPodMesh = createPodInstancedMesh(podGeo, frozenPodMat, podCapacity);
  frozenPodMesh.renderOrder = 8;
  scene.add(frozenPodMesh);

  const frozenCageMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
  });
  let frozenCageMesh = createPodInstancedMesh(
    terminatingCageGeo,
    frozenCageMat,
    podCapacity,
  );
  frozenCageMesh.renderOrder = 10;
  scene.add(frozenCageMesh);

  // Suspect ghost pods on a dead cell (zero-cost when count === 0)
  const suspectPodMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    map: suspectPodTex,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  });
  let suspectPodMesh = createPodInstancedMesh(podGeo, suspectPodMat, podCapacity);
  suspectPodMesh.renderOrder = 9;
  scene.add(suspectPodMesh);

  const suspectCageMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  let suspectCageMesh = createPodInstancedMesh(
    terminatingCageGeo,
    suspectCageMat,
    podCapacity,
  );
  suspectCageMesh.renderOrder = 10;
  scene.add(suspectCageMesh);

  // Crashed pods with red X tile & crimson outline cage (zero-cost when count === 0)
  const crashedPodMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: crashedPodTex,
    roughness: 0.36,
    metalness: 0.1,
  });
  let crashedPodMesh = createPodInstancedMesh(podGeo, crashedPodMat, podCapacity);
  crashedPodMesh.renderOrder = 9;
  scene.add(crashedPodMesh);

  const crashedCageMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  let crashedCageMesh = createPodInstancedMesh(
    terminatingCageGeo,
    crashedCageMat,
    podCapacity,
  );
  crashedCageMesh.renderOrder = 11;
  scene.add(crashedCageMesh);

  // Capacity QoS-bordered pod meshes + priority chevron badges (zero-cost when count === 0)
  const podGuaranteedMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: podQosGuaranteedTex,
    roughness: 0.36,
    metalness: 0.12,
  });
  let podGuaranteedMesh = createPodInstancedMesh(podGeo, podGuaranteedMat, podCapacity);
  scene.add(podGuaranteedMesh);

  const podBurstableMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: podQosBurstableTex,
    roughness: 0.36,
    metalness: 0.12,
  });
  let podBurstableMesh = createPodInstancedMesh(podGeo, podBurstableMat, podCapacity);
  scene.add(podBurstableMesh);

  const podBestEffortMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: podQosBestEffortTex,
    roughness: 0.36,
    metalness: 0.12,
  });
  let podBestEffortMesh = createPodInstancedMesh(podGeo, podBestEffortMat, podCapacity);
  scene.add(podBestEffortMesh);

  const priorityChevronGeo = new THREE.PlaneGeometry(POD_SIZE * 0.88, POD_SIZE * 0.50);
  const priorityChevron1Mat = new THREE.MeshBasicMaterial({
    map: priorityChevron1Tex,
    transparent: true,
    toneMapped: false,
  });
  let priorityChevron1Mesh = createPodInstancedMesh(
    priorityChevronGeo,
    priorityChevron1Mat,
    podCapacity,
  );
  priorityChevron1Mesh.renderOrder = 14;
  scene.add(priorityChevron1Mesh);

  const priorityChevron2Mat = new THREE.MeshBasicMaterial({
    map: priorityChevron2Tex,
    transparent: true,
    toneMapped: false,
  });
  let priorityChevron2Mesh = createPodInstancedMesh(
    priorityChevronGeo,
    priorityChevron2Mat,
    podCapacity,
  );
  priorityChevron2Mesh.renderOrder = 14;
  scene.add(priorityChevron2Mesh);

  // Thick 3D tubular flight arc pool (instanced cylinders + nose spheres so arcs stay bold in room view)
  const arcSegmentGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1);
  const flightHeadGeo = new THREE.SphereGeometry(1, 8, 6);
  const arcSegmentMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.92,
  });
  const flightArcSegmentMesh = new THREE.InstancedMesh(
    arcSegmentGeo,
    arcSegmentMat,
    FLIGHT_ARC_POOL_SIZE * FLIGHT_ARC_SEGMENTS,
  );
  flightArcSegmentMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  flightArcSegmentMesh.frustumCulled = false;
  flightArcSegmentMesh.count = 0;
  for (let i = 0; i < FLIGHT_ARC_POOL_SIZE * FLIGHT_ARC_SEGMENTS; i++) {
    flightArcSegmentMesh.setColorAt(i, new THREE.Color("#ffffff"));
  }
  scene.add(flightArcSegmentMesh);

  const flightHeadMesh = new THREE.InstancedMesh(
    flightHeadGeo,
    arcSegmentMat,
    FLIGHT_ARC_POOL_SIZE,
  );
  flightHeadMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  flightHeadMesh.frustumCulled = false;
  flightHeadMesh.count = 0;
  for (let i = 0; i < FLIGHT_ARC_POOL_SIZE; i++) {
    flightHeadMesh.setColorAt(i, new THREE.Color("#ffffff"));
  }
  scene.add(flightHeadMesh);

  // Thick 3D outline cages for "evacuating" pods (visible even on miniature VM cubes in room view)
  const evacCageGeo = createWireframeBoxGeometry(POD_SIZE * 1.32, POD_SIZE * 0.14);
  const evacCageMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
  });
  const evacCageMesh = new THREE.InstancedMesh(
    evacCageGeo,
    evacCageMat,
    EVAC_OUTLINE_POOL_SIZE,
  );
  evacCageMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  evacCageMesh.frustumCulled = false;
  evacCageMesh.count = 0;
  for (let i = 0; i < EVAC_OUTLINE_POOL_SIZE; i++) {
    evacCageMesh.setColorAt(i, new THREE.Color(STATUS_COLORS.cordoned));
  }
  scene.add(evacCageMesh);

  // VM shelf & VM block layer (separate from physical rack/server group)
  const vmLayerGroup = new THREE.Group();
  scene.add(vmLayerGroup);

  // Guest VM tile & live-migration layer (hidden and zero-cost unless workloads have `vm`)
  const guestVmGroup = new THREE.Group();
  guestVmGroup.visible = false;
  scene.add(guestVmGroup);

  const guestVmShelfGroup = new THREE.Group();
  guestVmGroup.add(guestVmShelfGroup);

  const guestVmTileLayer = new THREE.Group();
  guestVmGroup.add(guestVmTileLayer);

  const guestVmUnitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const guestVmUnitPlaneGeo = new THREE.PlaneGeometry(1, 1);
  const guestVmSpinnerGeo = new THREE.RingGeometry(
    0.014,
    0.025,
    18,
    1,
    0,
    Math.PI * 1.45,
  );

  const migrationBeamCoreMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.94,
    depthWrite: false,
  });
  const migrationBeamGlowMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const migrationBeamBeadMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
  });

  const migrationBeamCoreMesh = createDynamicInstancedMesh(
    arcSegmentGeo,
    migrationBeamCoreMat,
    MAX_MIGRATION_BEAMS * MIGRATION_BEAM_SEGMENTS,
    16,
  );
  const migrationBeamGlowMesh = createDynamicInstancedMesh(
    arcSegmentGeo,
    migrationBeamGlowMat,
    MAX_MIGRATION_BEAMS * MIGRATION_BEAM_SEGMENTS,
    15,
  );
  const migrationBeamBeadMesh = createDynamicInstancedMesh(
    flightHeadGeo,
    migrationBeamBeadMat,
    MAX_MIGRATION_BEAMS * MIGRATION_BEADS_PER_BEAM,
    18,
  );
  guestVmGroup.add(
    migrationBeamGlowMesh,
    migrationBeamCoreMesh,
    migrationBeamBeadMesh,
  );

  // Trust link visualization layer (hidden and zero-cost when snapshot.trustLinks is absent)
  const trustLinkGroup = new THREE.Group();
  trustLinkGroup.visible = false;
  scene.add(trustLinkGroup);

  // Network cable overlay layer (hidden and zero-cost when overlay is off)
  const networkOverlayGroup = new THREE.Group();
  networkOverlayGroup.visible = false;
  scene.add(networkOverlayGroup);

  const networkCableGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1);
  const networkBeadGeo = new THREE.SphereGeometry(1, 6, 5);
  const networkCableActiveMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.94,
    depthWrite: false,
  });
  const networkCableDimMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.40,
    depthWrite: false,
  });
  const networkBeadMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
  });

  let networkCableActiveCapacity = INITIAL_NETWORK_CABLE_ACTIVE_CAPACITY;
  let networkCableDimCapacity = INITIAL_NETWORK_CABLE_DIM_CAPACITY;
  let networkBeadCapacity = INITIAL_NETWORK_BEAD_CAPACITY;
  let networkCableActiveMesh = createDynamicInstancedMesh(
    networkCableGeo,
    networkCableActiveMat,
    networkCableActiveCapacity,
    13,
  );
  let networkCableDimMesh = createDynamicInstancedMesh(
    networkCableGeo,
    networkCableDimMat,
    networkCableDimCapacity,
    11,
  );
  let networkBeadMesh = createDynamicInstancedMesh(
    networkBeadGeo,
    networkBeadMat,
    networkBeadCapacity,
    16,
  );
  networkOverlayGroup.add(
    networkCableDimMesh,
    networkCableActiveMesh,
    networkBeadMesh,
  );

  const downLinkMarkerMat = new THREE.SpriteMaterial({
    map: downLinkMarkerTex,
    transparent: true,
    depthTest: false,
  });
  const downLinkMarkerPool: THREE.Sprite[] = [];
  for (let i = 0; i < DOWN_LINK_MARKER_POOL_SIZE; i++) {
    const sprite = new THREE.Sprite(downLinkMarkerMat);
    sprite.scale.set(0.24, 0.24, 1);
    sprite.renderOrder = 30;
    sprite.visible = false;
    networkOverlayGroup.add(sprite);
    downLinkMarkerPool.push(sprite);
  }

  // "Upstream network" wall termination plate inside networkOverlayGroup
  const upstreamGroup = new THREE.Group();
  upstreamGroup.visible = false;
  networkOverlayGroup.add(upstreamGroup);
  const upstreamPlateGeo = new THREE.PlaneGeometry(1.16, 0.435);
  const upstreamPlateMat = new THREE.MeshBasicMaterial({
    transparent: true,
  });
  const upstreamPlateMesh = new THREE.Mesh(upstreamPlateGeo, upstreamPlateMat);
  upstreamPlateMesh.renderOrder = 14;
  upstreamGroup.add(upstreamPlateMesh);
  let upstreamWallTex: THREE.CanvasTexture | null = null;
  let lastUpstreamLabel = "";

  // VIP flags layer (API VIP / Ingress VIP; hidden and zero-cost unless snapshot.network?.vips is present)
  const vipLayerGroup = new THREE.Group();
  vipLayerGroup.visible = false;
  scene.add(vipLayerGroup);

  // Floating 3D zone-mode banner ("EVICTIONS PAUSED" in PartialDisruption / FullDisruption)
  const zoneModeBannerGeo = new THREE.PlaneGeometry(3.60, 0.61);
  const zoneModeBannerMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.98,
    depthTest: false,
  });
  const zoneModeBannerMesh = new THREE.Mesh(zoneModeBannerGeo, zoneModeBannerMat);
  zoneModeBannerMesh.renderOrder = 36;
  zoneModeBannerMesh.visible = false;
  scene.add(zoneModeBannerMesh);
  let zoneModeBannerTexture: DynamicCanvasTexture | null = null;
  let lastZoneModeBannerKey = "";

  // Storage visual layers (hidden and zero-cost unless datacenter.disks / snapshot.storage is present)
  const storageBayGroup = new THREE.Group();
  storageBayGroup.visible = false;
  scene.add(storageBayGroup);

  const storageUnitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const storageUnitPlaneGeo = new THREE.PlaneGeometry(1, 1);
  const storageBayHitMat = new THREE.MeshBasicMaterial({ visible: false });

  const storageRecoveryGroup = new THREE.Group();
  storageRecoveryGroup.visible = false;
  scene.add(storageRecoveryGroup);

  const storageRecoveryPathMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
  });
  const storageRecoveryBeadMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
  });
  let storageRecoveryPathCapacity = INITIAL_STORAGE_RECOVERY_PATH_CAPACITY;
  let storageRecoveryBeadCapacity = INITIAL_STORAGE_RECOVERY_BEAD_CAPACITY;
  let storageRecoveryPathMesh = createDynamicInstancedMesh(
    networkCableGeo,
    storageRecoveryPathMat,
    storageRecoveryPathCapacity,
    14,
  );
  let storageRecoveryBeadMesh = createDynamicInstancedMesh(
    networkBeadGeo,
    storageRecoveryBeadMat,
    storageRecoveryBeadCapacity,
    17,
  );
  storageRecoveryGroup.add(storageRecoveryPathMesh, storageRecoveryBeadMesh);

  const storageHudGroup = new THREE.Group();
  storageHudGroup.visible = false;
  scene.add(storageHudGroup);

  const copyCountBannerGeo = new THREE.PlaneGeometry(3.46, 0.58);
  const copyCountBannerMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.98,
    depthTest: false,
  });
  const copyCountBannerMesh = new THREE.Mesh(copyCountBannerGeo, copyCountBannerMat);
  copyCountBannerMesh.renderOrder = 34;
  copyCountBannerMesh.visible = false;
  storageHudGroup.add(copyCountBannerMesh);
  let copyCountBannerTexture: DynamicCanvasTexture | null = null;
  let lastCopyCountBannerKey = "";

  const nooutBannerGeo = new THREE.PlaneGeometry(2.14, 0.43);
  const nooutBannerMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.98,
    depthTest: false,
  });
  const nooutBannerMesh = new THREE.Mesh(nooutBannerGeo, nooutBannerMat);
  nooutBannerMesh.renderOrder = 34;
  nooutBannerMesh.visible = false;
  storageHudGroup.add(nooutBannerMesh);
  let nooutBannerTexture: DynamicCanvasTexture | null = null;
  let lastNooutBannerKey = "";

  const rackStoragePillGeo = new THREE.PlaneGeometry(1.74, 0.274);

  // Self-healing visual layer (hidden and zero-cost unless selfHealing / hostStates / suspect / crashed present)
  const selfHealHudGroup = new THREE.Group();
  selfHealHudGroup.visible = false;
  scene.add(selfHealHudGroup);

  const selfHealBannerGeo = new THREE.PlaneGeometry(4.35, 0.645);
  const selfHealBannerMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.98,
    depthTest: false,
  });
  const selfHealBannerMesh = new THREE.Mesh(selfHealBannerGeo, selfHealBannerMat);
  selfHealBannerMesh.renderOrder = 34;
  selfHealBannerMesh.visible = false;
  selfHealHudGroup.add(selfHealBannerMesh);
  let selfHealBannerTexture: DynamicCanvasTexture | null = null;
  let lastSelfHealBannerKey = "";

  const rackAzCapacityPillGeo = new THREE.PlaneGeometry(2.14, 0.428);

  const crashBadgePool: CrashBadgeSlot[] = [];
  for (let i = 0; i < CRASH_BADGE_POOL_SIZE; i++) {
    const mat = new THREE.SpriteMaterial({
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.92, 0.92 * (128 / 448), 1);
    sprite.renderOrder = 33;
    sprite.visible = false;
    selfHealHudGroup.add(sprite);
    crashBadgePool.push({
      sprite,
      mat,
      texture: null,
      lastKey: "",
    });
  }

  const haHopBeamMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
  });
  const haHopSegmentMesh = createDynamicInstancedMesh(
    arcSegmentGeo,
    haHopBeamMat,
    MAX_VM_HA_HOPS * VM_HA_HOP_SEGMENTS,
    17,
  );
  const haHopHeadMesh = createDynamicInstancedMesh(
    flightHeadGeo,
    haHopBeamMat,
    MAX_VM_HA_HOPS,
    18,
  );
  selfHealHudGroup.add(haHopSegmentMesh, haHopHeadMesh);

  const trustQuietHubMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.30,
    depthWrite: false,
  });
  const trustActiveMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
  });
  const trustBrokenMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
  });
  const trustPulseBeadMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });

  let trustLinkCapacity = INITIAL_TRUST_LINK_CAPACITY;
  let trustQuietHubMesh = createDynamicInstancedMesh(
    arcSegmentGeo,
    trustQuietHubMat,
    trustLinkCapacity * TRUST_LINK_SEGMENTS,
    6,
  );
  let trustActiveMesh = createDynamicInstancedMesh(
    arcSegmentGeo,
    trustActiveMat,
    trustLinkCapacity * TRUST_LINK_SEGMENTS,
    10,
  );
  let trustBrokenMesh = createDynamicInstancedMesh(
    arcSegmentGeo,
    trustBrokenMat,
    trustLinkCapacity * TRUST_LINK_SEGMENTS,
    14,
  );
  let trustPulseBeadMesh = createDynamicInstancedMesh(
    flightHeadGeo,
    trustPulseBeadMat,
    trustLinkCapacity,
    15,
  );
  trustLinkGroup.add(
    trustQuietHubMesh,
    trustActiveMesh,
    trustBrokenMesh,
    trustPulseBeadMesh,
  );

  const trustReasonLabelPool: TrustReasonLabelSlot[] = [];
  for (let i = 0; i < MAX_TRUST_REASON_LABELS; i++) {
    const mat = new THREE.SpriteMaterial({
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(2.45, 2.45 * (136 / 768), 1);
    sprite.renderOrder = 34;
    sprite.visible = false;
    trustLinkGroup.add(sprite);
    trustReasonLabelPool.push({
      sprite,
      mat,
      texture: null,
      lastKey: "",
    });
  }

  // Cluster-restored rewind banner + dissolving pod / floating label pools
  const dissolveGroup = new THREE.Group();
  scene.add(dissolveGroup);

  const rewindBannerTexture = createRewindBannerTexture(anisotropy);
  let lastRewindBannerKey = "";
  const rewindBannerGeo = new THREE.PlaneGeometry(2.75, 0.515);
  const rewindBannerMat = new THREE.MeshBasicMaterial({
    map: rewindBannerTexture.texture,
    transparent: true,
    opacity: 0,
    depthTest: false,
  });
  const rewindBannerMesh = new THREE.Mesh(rewindBannerGeo, rewindBannerMat);
  rewindBannerMesh.renderOrder = 35;
  rewindBannerMesh.visible = false;
  dissolveGroup.add(rewindBannerMesh);

  const dissolvePodPool: DissolvePodPoolSlot[] = [];
  for (let i = 0; i < DISSOLVE_POD_POOL_SIZE; i++) {
    const slotGroup = new THREE.Group();
    slotGroup.visible = false;
    const cubeMat = new THREE.MeshStandardMaterial({
      color: "#ffffff",
      map: podTex,
      roughness: 0.35,
      metalness: 0.1,
      transparent: true,
      opacity: 1,
    });
    const cubeMesh = new THREE.Mesh(podGeo, cubeMat);
    slotGroup.add(cubeMesh);

    const wireMat = new THREE.MeshBasicMaterial({
      color: "#c084fc",
      transparent: true,
      opacity: 0.9,
    });
    const wireMesh = new THREE.Mesh(evacCageGeo, wireMat);
    slotGroup.add(wireMesh);

    dissolveGroup.add(slotGroup);
    dissolvePodPool.push({
      group: slotGroup,
      cubeMesh,
      cubeMat,
      wireMesh,
      wireMat,
    });
  }

  const dissolveLabelPool: DissolveLabelPoolSlot[] = [];
  for (let i = 0; i < DISSOLVE_LABEL_POOL_SIZE; i++) {
    const texture = createDissolveLabelTexture(anisotropy);
    const mat = new THREE.SpriteMaterial({
      map: texture.texture,
      transparent: true,
      opacity: 0,
      depthTest: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(2.08, 0.52, 1);
    sprite.renderOrder = 32;
    sprite.visible = false;
    dissolveGroup.add(sprite);
    dissolveLabelPool.push({
      sprite,
      mat,
      texture,
      lastKey: "",
    });
  }

  // Capacity & scheduling visual layer (hidden and zero-cost unless capacity data is present)
  const capacityGroup = new THREE.Group();
  capacityGroup.visible = false;
  scene.add(capacityGroup);

  // Overhead Pending tray (replaces side Pending pedestal in capacity mode)
  const capacityPendingTrayGroup = new THREE.Group();
  capacityPendingTrayGroup.visible = false;
  capacityGroup.add(capacityPendingTrayGroup);

  const capTrayLedgeGeo = new THREE.BoxGeometry(1, 0.045, 1);
  const capTrayLedgeMat = new THREE.MeshStandardMaterial({
    color: CAPACITY_COLORS.pendingTrayBg,
    roughness: 0.58,
    metalness: 0.32,
  });
  const capTrayLedgeMesh = new THREE.Mesh(capTrayLedgeGeo, capTrayLedgeMat);
  capTrayLedgeMesh.receiveShadow = true;
  capacityPendingTrayGroup.add(capTrayLedgeMesh);

  const capTrayRimGeo = new THREE.BoxGeometry(1, 0.022, 0.024);
  const capTrayRimMat = new THREE.MeshBasicMaterial({
    color: CAPACITY_COLORS.pendingTrayRimIdle,
    toneMapped: false,
  });
  const capTrayRimMesh = new THREE.Mesh(capTrayRimGeo, capTrayRimMat);
  capacityPendingTrayGroup.add(capTrayRimMesh);

  const capTrayHeaderGeo = new THREE.PlaneGeometry(2.15, 0.27);
  const capTrayHeaderMat = new THREE.MeshBasicMaterial({
    transparent: true,
    toneMapped: false,
  });
  let capTrayHeaderTex: DynamicCanvasTexture | null = null;
  let lastCapTrayHeaderKey = "";
  const capTrayHeaderMesh = new THREE.Mesh(capTrayHeaderGeo, capTrayHeaderMat);
  capTrayHeaderMesh.renderOrder = 22;
  capacityPendingTrayGroup.add(capTrayHeaderMesh);

  // Subtle QoS / Priority legend beside the Pending tray header
  const qosLegendGeo = new THREE.PlaneGeometry(2.45, 0.225);
  const qosLegendMat = new THREE.MeshBasicMaterial({
    transparent: true,
    toneMapped: false,
  });
  let qosLegendTex: DynamicCanvasTexture | null = null;
  let lastQosLegendKey = "";
  const qosLegendMesh = new THREE.Mesh(qosLegendGeo, qosLegendMat);
  qosLegendMesh.renderOrder = 22;
  qosLegendMesh.visible = false;
  capacityGroup.add(qosLegendMesh);

  // Per-Pending-Pod short reason chip pool
  const pendingReasonChipGeo = new THREE.PlaneGeometry(0.62, 0.142);
  const pendingReasonChipPool: CapacityMeshSlot[] = [];
  for (let i = 0; i < PENDING_REASON_CHIP_POOL_SIZE; i++) {
    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      toneMapped: false,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(pendingReasonChipGeo, mat);
    mesh.renderOrder = 26;
    mesh.visible = false;
    capacityGroup.add(mesh);
    pendingReasonChipPool.push({ mesh, mat, texture: null, lastKey: "" });
  }

  // Grey Evicted husks instanced mesh + per-node pile badges
  const evictedHuskMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: evictedHuskTex,
    roughness: 0.72,
    metalness: 0.08,
  });
  const evictedHuskMesh = createPodInstancedMesh(
    podGeo,
    evictedHuskMat,
    EVICTED_HUSK_CAPACITY,
  );
  evictedHuskMesh.renderOrder = 8;
  capacityGroup.add(evictedHuskMesh);

  const evictedPileBadgeGeo = new THREE.PlaneGeometry(0.56, 0.135);
  const evictedPileBadgePool: CapacityMeshSlot[] = [];
  for (let i = 0; i < EVICTED_PILE_BADGE_POOL_SIZE; i++) {
    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      toneMapped: false,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(evictedPileBadgeGeo, mat);
    mesh.renderOrder = 24;
    mesh.visible = false;
    capacityGroup.add(mesh);
    evictedPileBadgePool.push({ mesh, mat, texture: null, lastKey: "" });
  }

  // OOM-killed / CrashLoopBackOff floating badges
  const oomBadgePool: CrashBadgeSlot[] = [];
  for (let i = 0; i < OOM_BADGE_POOL_SIZE; i++) {
    const mat = new THREE.SpriteMaterial({
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      toneMapped: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(1.16, 1.16 * (136 / 480), 1);
    sprite.renderOrder = 32;
    sprite.visible = false;
    capacityGroup.add(sprite);
    oomBadgePool.push({ sprite, mat, texture: null, lastKey: "" });
  }

  // Preempted Pod fade-out cubes + rising "Preempted" labels
  const preemptedPodPool: PreemptedPodSlot[] = [];
  const preemptedLabelPool: CrashBadgeSlot[] = [];
  for (let i = 0; i < PREEMPTED_POOL_SIZE; i++) {
    const slotGroup = new THREE.Group();
    slotGroup.visible = false;
    const cubeMat = new THREE.MeshStandardMaterial({
      color: "#ffffff",
      map: podTex,
      roughness: 0.4,
      metalness: 0.1,
      transparent: true,
      opacity: 1,
    });
    const cubeMesh = new THREE.Mesh(podGeo, cubeMat);
    slotGroup.add(cubeMesh);
    const wireMat = new THREE.MeshBasicMaterial({
      color: CAPACITY_COLORS.preemptAccent,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
    });
    const wireMesh = new THREE.Mesh(evacCageGeo, wireMat);
    slotGroup.add(wireMesh);
    capacityGroup.add(slotGroup);
    preemptedPodPool.push({ group: slotGroup, cubeMat, wireMat });

    const lblMat = new THREE.SpriteMaterial({
      transparent: true,
      opacity: 0,
      depthTest: false,
      toneMapped: false,
    });
    const lblSprite = new THREE.Sprite(lblMat);
    lblSprite.scale.set(1.22, 1.22 * (108 / 448), 1);
    lblSprite.renderOrder = 33;
    lblSprite.visible = false;
    capacityGroup.add(lblSprite);
    preemptedLabelPool.push({ sprite: lblSprite, mat: lblMat, texture: null, lastKey: "" });
  }

  // HPA replica gauges floating over HPA workloads' Pods
  const hpaGaugeGeo = new THREE.PlaneGeometry(1.56, 1.56 * (152 / 576));
  const hpaGaugePool: CapacityMeshSlot[] = [];
  for (let i = 0; i < HPA_GAUGE_POOL_SIZE; i++) {
    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      toneMapped: false,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(hpaGaugeGeo, mat);
    mesh.renderOrder = 28;
    mesh.visible = false;
    capacityGroup.add(mesh);
    hpaGaugePool.push({ mesh, mat, texture: null, lastKey: "" });
  }

  // Direct spare-server data-cable indicators (so worker-6 cables dim/light visibly even if N overlay is off)
  const spareCableMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.88,
    toneMapped: false,
  });
  const spareCableMesh = createDynamicInstancedMesh(
    networkCableGeo,
    spareCableMat,
    SPARE_CABLE_SEG_CAPACITY,
    14,
  );
  const spareCableBeadMat = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    toneMapped: false,
  });
  const spareCableBeadMesh = createDynamicInstancedMesh(
    networkBeadGeo,
    spareCableBeadMat,
    SPARE_CABLE_BEAD_CAPACITY,
    17,
  );
  capacityGroup.add(spareCableMesh, spareCableBeadMesh);

  // Dynamic state
  const anim = new SceneAnimationState();
  const guestVmTracker = new GuestVmAnimationTracker();
  const networkTracker = new NetworkAnimationTracker();
  const storageTracker = new StorageAnimationTracker();
  const selfHealTracker = new SelfHealAnimationTracker();
  const capacityTracker = new CapacityAnimationTracker();
  let capacityPendingTrayCache: CapacityPendingTrayLayout | null = null;
  let evictedHusksCache: EvictedHuskPlacement[] = [];
  let activePreemptedFadeOutsCache: ActivePreemptedFadeOut[] = [];
  let activeEvictedPopOutsCache: ActiveEvictedPopOut[] = [];
  let currentSnapshot: ClusterSnapshot | null = null;
  let currentLayout: DatacenterLayout | null = null;
  let currentVmLayout: VmLayoutData | null = null;
  let currentTopologyKey = "";
  let currentVmTopologyKey = "";
  let currentGuestShelfKey = "";
  let targetPodPositions = new Map<Id, THREE.Vector3>();
  let targetPodScales = new Map<Id, number>();
  let lastPendingKey = "";

  const rackVisuals = new Map<Id, RackVisual>();
  const serverVisuals = new Map<Id, ServerVisual>();
  const networkDeviceVisuals = new Map<Id, NetworkDeviceVisual>();
  const vipFlagVisuals = new Map<Id, VipFlagVisual>();
  const diskBayVisuals = new Map<Id, DiskBayVisual>();
  const serversWithDisks = new Set<Id>();
  const rackStoragePillVisuals = new Map<Id, RackStoragePillVisual>();
  const rackAzCapacityPillVisuals = new Map<Id, RackAzCapacityPillVisual>();
  let rackAzCapacitySummariesCache: RackAzCapacitySummary[] = [];
  let selfHealHudPlacementsCache: SelfHealHudPlacements | null = null;
  let activeVmHaHopsCache: ActiveVmHaHop[] = [];
  let currentDiskLayoutKey = "";
  let resolvedDiskBaysCache: ResolvedDiskBay[] = [];
  let storageCopyHealthCache: ReturnType<typeof computeStorageCopyHealth> = null;
  let rackStorageSummariesCache: ReturnType<typeof computeRackStorageSummaries> = [];
  let nooutFlagsCache: ReturnType<typeof resolveNooutFlags> | null = null;
  let storageHudPlacementsCache: StorageHudPlacements | null = null;
  const blockedWorkloadsByServerCache = new Map<Id, string[]>();
  const activeRecoveryNodesCache = new Set<Id>();
  let resolvedRecoveryFlowsCache: ResolvedRecoveryFlow[] = [];
  let lastRecoveryFlowsKey = "";
  const vmVisuals = new Map<Id, VmVisual>();
  const guestVmTileMeshes = new Map<string, GuestVmTileMesh>();
  const guestVmStateByKey = new Map<string, GuestVmTileVisualState>();
  const disposableTopologyObjects: { dispose: () => void }[] = [];
  const disposableVmObjects: { dispose: () => void }[] = [];
  const disposableGuestShelfObjects: { dispose: () => void }[] = [];

  let networkOverlayOn = false;
  let networkOverlayExplicit = false;
  let resolvedNetworkLinksCache: ResolvedNetworkLink[] = [];
  let upstreamWallCache: UpstreamWallPlacement | null = null;
  let lastNetworkLinksKey = "";

  let activePreset: CameraPreset = "room";
  let hasFramedInitial = false;
  let framedWithCommandLog = false;
  let autoFollow = false;
  let userHasManuallyOrbited = false;
  let playbackSpeed = 1;
  let followedNodeId: Id | null = null;
  let followOffMarkerNodeId: Id | null = null;
  let lastFollowSignature = "";
  let cameraTween: CameraTween | null = null;
  let lastViewportWidth = initialWidth;
  let lastViewportHeight = initialHeight;
  let lastViewportAspect = initialWidth / initialHeight;
  let safeInsetsPx: SafeViewportInsetsPx | null = null;
  let normalizedSafeInsets: SafeViewportInsets | undefined = undefined;
  let lastDrawCalls = 0;
  const fpsMonitor = new LowFpsFallbackMonitor();

  function disableToneMappingOnUnlit(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (
            mat instanceof THREE.MeshBasicMaterial ||
            mat instanceof THREE.SpriteMaterial
          ) {
            if (mat.toneMapped) {
              mat.toneMapped = false;
              mat.needsUpdate = true;
            }
          }
        }
      }
    });
  }

  function applyRoomStyleVisualContrast(style: RoomStyle): void {
    const isLight = style !== "night";
    wrapper.style.background = room.getWrapperBackground();

    // Keep in-scene indicators, cables, beams, and translucent states razor-sharp against bright hall
    aisleStripMat.color.set(isLight ? "#2563eb" : "#1e3a5f");
    aisleStripMat.opacity = isLight ? 0.42 : 0.75;
    pendingRimMat.color.set(isLight ? "#1e293b" : "#334155");
    trustQuietHubMat.opacity = isLight ? 0.58 : 0.30;
    networkCableDimMat.opacity = isLight ? 0.62 : 0.40;
    storageRecoveryPathMat.opacity = isLight ? 0.76 : 0.56;
    terminatingPodMat.opacity = isLight ? 0.42 : 0.24;
    terminatingCageMat.opacity = isLight ? 0.90 : 0.76;
    suspectPodMat.opacity = isLight ? 0.58 : 0.24;
    suspectCageMat.opacity = isLight ? 0.90 : 0.72;

    // Preserve exact sRGB contrast on all unlit signs/labels/LEDs/overlays under ACES Filmic
    for (const grp of [
      rackGroup,
      vmLayerGroup,
      guestVmGroup,
      pendingGroup,
      flightArcSegmentMesh,
      flightHeadMesh,
      evacCageMesh,
      terminatingPodMesh,
      terminatingCageMesh,
      frozenCageMesh,
      suspectPodMesh,
      suspectCageMesh,
      crashedCageMesh,
      networkOverlayGroup,
      vipLayerGroup,
      zoneModeBannerMesh,
      storageBayGroup,
      storageRecoveryGroup,
      storageHudGroup,
      selfHealHudGroup,
      capacityGroup,
      priorityChevron1Mesh,
      priorityChevron2Mesh,
      trustLinkGroup,
      dissolveGroup,
    ]) {
      disableToneMappingOnUnlit(grp);
    }
  }

  function applyRoomStyle(nextStyle: RoomStyle): void {
    room.setStyle(nextStyle);
    fpsMonitor.resetWarmup();
    applyRoomStyleVisualContrast(room.getStyle());
  }

  function recomputeNormalizedSafeInsets(): void {
    if (!safeInsetsPx) {
      normalizedSafeInsets = undefined;
      return;
    }
    normalizedSafeInsets = normalizeSafeViewportInsets(
      safeInsetsPx,
      lastViewportWidth,
      lastViewportHeight,
    );
  }

  function getPresetFramingOptions(snapshot: ClusterSnapshot) {
    return {
      hasOperationLog: Boolean(snapshot.operationLog),
      hasCommandLog: hasCommandOperationLog(snapshot),
      hasGuestVms: hasGuestVmWorkloads(snapshot),
      storageServerIds: getStorageServerIds(snapshot),
      storageBannerTopY: storageHudPlacementsCache?.topExtentY,
      selfHealBannerTopY: selfHealHudPlacementsCache?.topExtentY,
      insets: normalizedSafeInsets,
    };
  }

  function reframeForSafeInsets(instant: boolean): void {
    if (
      !hasFramedInitial ||
      !currentLayout ||
      !currentSnapshot ||
      userHasManuallyOrbited
    ) {
      return;
    }
    if (autoFollow && followedNodeId) {
      const activeMoves = anim.getActiveMovesForNode(followedNodeId);
      const groupCarries = doesNodeGroupCarryInstances(
        followedNodeId,
        currentSnapshot,
        activeMoves,
      );
      const framing = computeAutoFollowFraming(
        followedNodeId,
        currentSnapshot,
        currentLayout,
        lastViewportAspect,
        currentVmLayout ?? undefined,
        activeMoves,
        groupCarries,
        {
          selfHealBannerTopY: selfHealHudPlacementsCache?.topExtentY,
          insets: normalizedSafeInsets,
        },
      );
      if (framing) {
        if (instant) {
          cameraTween = null;
          camera.position.copy(framing.position);
          controls.target.copy(framing.target);
          controls.update();
        } else {
          startCameraTween(framing, 0.32, true);
        }
      }
      return;
    }

    const framing = computePresetCameraFraming(
      activePreset,
      currentLayout,
      currentSnapshot.nodes,
      lastViewportAspect,
      currentVmLayout ?? undefined,
      getPresetFramingOptions(currentSnapshot),
    );
    if (instant) {
      cameraTween = null;
      camera.position.copy(framing.position);
      controls.target.copy(framing.target);
      controls.update();
    } else {
      startCameraTween(framing, 0.32, false);
    }
  }

  applyRoomStyleVisualContrast(room.getStyle());

  let renderedPodsCache: RenderedPodInstance[] = [];
  let resolvedTrustLinksCache: ResolvedTrustLink[] = [];
  let trustReasonLabelsCache: TrustReasonLabelPlacement[] = [];
  let lastTrustLinksKey = "";

  const handleControlsStart = () => {
    cameraTween = null;
    userHasManuallyOrbited = true;
    if (autoFollow) {
      autoFollow = false;
      followedNodeId = null;
      lastFollowSignature = "";
      options?.onUserCameraInteract?.();
    }
  };
  controls.addEventListener("start", handleControlsStart);

  // Hover raycasting
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let pointerInside = false;
  let lastHoverText = "";

  const onPointerMove = (e: PointerEvent) => {
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    pointerInside = true;
    updateHoverTooltip(e.clientX - rect.left, e.clientY - rect.top);
  };

  const onPointerLeave = () => {
    pointerInside = false;
    hideTooltip();
  };

  renderer.domElement.addEventListener("pointermove", onPointerMove);
  renderer.domElement.addEventListener("pointerleave", onPointerLeave);

  function hideTooltip(): void {
    if (lastHoverText !== "") {
      lastHoverText = "";
      tooltipEl.style.display = "none";
    }
  }

  function updateHoverTooltip(localX: number, localY: number): void {
    if (!pointerInside || !currentSnapshot) {
      hideTooltip();
      return;
    }

    raycaster.setFromCamera(pointerNdc, camera);

    // Check Guest VM tiles first if present (they sit on front ledges in front of pods)
    if (guestVmTileMeshes.size > 0 && guestVmGroup.visible) {
      const guestHitMeshes: THREE.Object3D[] = [];
      for (const gm of guestVmTileMeshes.values()) {
        if (gm.group.visible) {
          guestHitMeshes.push(gm.hitMesh);
        }
      }
      if (guestHitMeshes.length > 0) {
        const guestHits = raycaster.intersectObjects(guestHitMeshes, false);
        if (guestHits.length > 0) {
          const tileKey = guestHits[0]!.object.userData["guestVmTileKey"] as
            | string
            | undefined;
          const tileState = tileKey ? guestVmStateByKey.get(tileKey) : undefined;
          if (tileState) {
            const accent =
              tileState.blockingDrain || tileState.failedFlash > 0.05
                ? STATUS_COLORS.failed
                : tileState.kind === "migration-target" || tileState.migratingOut
                  ? VIRT_COLORS.migrationBeam
                  : !tileState.liveMigratable
                    ? VIRT_COLORS.padlockIdle
                    : tileState.colorHex;
            showTooltip(tileState.tooltipText, accent, localX, localY);
            return;
          }
        }
      }
    }

    // Check pod instances first using ray-sphere distance for snappy hit testing
    let hitPod: RenderedPodInstance | null = null;
    let bestDist = Infinity;
    for (const pod of renderedPodsCache) {
      const hitRadius = POD_SIZE * Math.max(0.55, pod.scale) * 0.95;
      const distSq = raycaster.ray.distanceSqToPoint(pod.position);
      if (distSq <= hitRadius * hitRadius) {
        const camDist = camera.position.distanceToSquared(pod.position);
        if (camDist < bestDist) {
          bestDist = camDist;
          hitPod = pod;
        }
      }
    }

    if (hitPod) {
      const podState = currentSnapshot.pods.find((p) => p.id === hitPod!.podId);
      const wl = currentSnapshot.workloads.find(
        (w) => w.id === hitPod!.workloadId,
      );
      const nodeForPod = podState?.nodeId
        ? currentSnapshot.nodes.find((n) => n.id === podState.nodeId)
        : undefined;
      const locLabel = nodeForPod
        ? `on ${nodeForPod.name}`
        : podState?.nodeId
          ? `on ${podState.nodeId}`
          : "Pending";
      const phaseLabel = podState?.statusText?.trim() || podState?.phase || "running";
      const suspectSuffix = podState?.suspect ? " · suspect (not serving)" : "";
      const crashSuffix =
        podState?.phase === "crashed"
          ? ` (×${Math.max(1, podState.crashCount ?? 1)})${
              podState.restartAtSimSeconds !== undefined
                ? ` · restart in ${formatSimDuration(Math.max(0, podState.restartAtSimSeconds - currentSnapshot.simSeconds))}`
                : ""
            }`
          : "";
      const unreachSuffix = podState?.unreachable ? " · unreachable" : "";
      const blockedSuffix = wl?.storageBlocked ? " · I/O blocked" : "";
      const qosSuffix = wl?.resources?.qosClass ? ` · ${wl.resources.qosClass}` : "";
      const prioSuffix =
        wl?.resources?.priorityClassName
          ? ` · ${wl.resources.priorityClassName}`
          : wl?.resources && wl.resources.priority !== 0
            ? ` · priority ${wl.resources.priority}`
            : "";
      const nomSuffix = podState?.nominatedNodeId
        ? ` · nominated ${podState.nominatedNodeId}`
        : "";
      const reasonSuffix = podState?.reason ? ` · ${podState.reason}` : "";
      const text = `${wl?.name ?? hitPod.workloadId} (${hitPod.podId}) · ${phaseLabel}${crashSuffix}${suspectSuffix}${unreachSuffix}${blockedSuffix}${qosSuffix}${prioSuffix}${nomSuffix} · ${locLabel}${reasonSuffix}`;
      const tooltipColor =
        podState?.phase === "crashed"
          ? STATUS_COLORS.failed
          : podState?.suspect
            ? SELF_HEAL_COLORS.suspectCage
            : wl?.storageBlocked
              ? STORAGE_COLORS.frozenBorder
              : hitPod.colorHex;
      showTooltip(text, tooltipColor, localX, localY);
      return;
    }

    // Check Evicted pod husks in capacity mode
    if (evictedHusksCache.length > 0 && capacityGroup.visible) {
      let hitHusk: EvictedHuskPlacement | null = null;
      let bestHuskDist = Infinity;
      for (const h of evictedHusksCache) {
        const hitRadius = POD_SIZE * h.scale * 0.95;
        const distSq = raycaster.ray.distanceSqToPoint(h.position);
        if (distSq <= hitRadius * hitRadius) {
          const camDist = camera.position.distanceToSquared(h.position);
          if (camDist < bestHuskDist) {
            bestHuskDist = camDist;
            hitHusk = h;
          }
        }
      }
      if (hitHusk) {
        const fp = hitHusk.failedPod;
        const shortMsg =
          fp.message.length > 90 ? `${fp.message.slice(0, 89).trimEnd()}…` : fp.message;
        showTooltip(
          `${fp.name} (${fp.namespace}) · ${fp.reason} from ${fp.nodeId} · ${shortMsg}`,
          CAPACITY_COLORS.evictedEdge,
          localX,
          localY,
        );
        return;
      }
    }

    // Check storage drive bays (sit on the front bezel of storage servers)
    if (diskBayVisuals.size > 0 && storageBayGroup.visible) {
      const diskHitMeshes: THREE.Object3D[] = [];
      for (const bv of diskBayVisuals.values()) {
        diskHitMeshes.push(bv.hitMesh);
      }
      const diskHits = raycaster.intersectObjects(diskHitMeshes, false);
      if (diskHits.length > 0) {
        const diskId = diskHits[0]!.object.userData["diskId"] as Id | undefined;
        const bv = diskId ? diskBayVisuals.get(diskId) : undefined;
        if (bv) {
          const bay = bv.resolved;
          const accent =
            bay.health === "failed"
              ? STORAGE_COLORS.diskFailedAlert
              : bay.health === "new"
                ? STORAGE_COLORS.diskNew
                : bay.health === "removed"
                  ? "#64748b"
                  : bay.fillLevel === "full"
                    ? STORAGE_COLORS.fillFull
                    : bay.ledColorHex;
          showTooltip(bay.tooltipText, accent, localX, localY);
          return;
        }
      }
    }

    // Check VIP flags next if present
    if (vipFlagVisuals.size > 0 && vipLayerGroup.visible) {
      const vipHitMeshes: THREE.Object3D[] = [];
      for (const vf of vipFlagVisuals.values()) {
        if (vf.group.visible) vipHitMeshes.push(vf.hitMesh);
      }
      if (vipHitMeshes.length > 0) {
        const vipHits = raycaster.intersectObjects(vipHitMeshes, false);
        if (vipHits.length > 0) {
          const vipId = vipHits[0]!.object.userData["vipId"] as Id | undefined;
          const vip = vipId
            ? currentSnapshot.network?.vips?.find((v) => v.id === vipId)
            : undefined;
          if (vip) {
            const holderNode = vip.holderNodeId
              ? currentSnapshot.nodes.find((n) => n.id === vip.holderNodeId)
              : undefined;
            const statusText = !holderNode
              ? "no eligible node"
              : holderNode.unreachable
                ? `on ${holderNode.name} (unreachable)`
                : `on ${holderNode.name}`;
            const accent =
              !holderNode || holderNode.unreachable
                ? NETWORK_COLORS.vipOffline
                : /api/i.test(vip.name)
                  ? NETWORK_COLORS.apiVip
                  : NETWORK_COLORS.ingressVip;
            showTooltip(`${vip.name} · ${statusText}`, accent, localX, localY);
            return;
          }
        }
      }
    }

    // Check rack-mounted switches & routers
    if (networkDeviceVisuals.size > 0) {
      const devHitMeshes: THREE.Object3D[] = [];
      for (const dv of networkDeviceVisuals.values()) {
        devHitMeshes.push(dv.hitMesh);
      }
      const devHits = raycaster.intersectObjects(devHitMeshes, false);
      if (devHits.length > 0) {
        const devId = devHits[0]!.object.userData["networkDeviceId"] as Id | undefined;
        const devLayout = devId
          ? currentSnapshot.datacenter.networkDevices?.find((d) => d.id === devId)
          : undefined;
        if (devLayout) {
          const devState = currentSnapshot.network?.devices.find((d) => d.id === devId);
          const status = devState?.status ?? "up";
          const fwSuffix = devState?.firmware ? ` · v${devState.firmware}` : "";
          const actSuffix = devState?.activity ? ` · ${devState.activity}` : "";
          const accent =
            status === "down"
              ? NETWORK_COLORS.statusDown
              : status === "rebooting"
                ? NETWORK_COLORS.statusRebooting
                : status === "upgrading"
                  ? NETWORK_COLORS.statusUpgrading
                  : NETWORK_COLORS.rackNetAccent;
          showTooltip(
            `${devLayout.name} · ${devLayout.model} · ${status}${fwSuffix}${actSuffix}`,
            accent,
            localX,
            localY,
          );
          return;
        }
      }
    }

    // Check VM blocks next (they sit in front of host servers)
    if (vmVisuals.size > 0) {
      const vmHitMeshes: THREE.Object3D[] = [];
      for (const vv of vmVisuals.values()) {
        vmHitMeshes.push(vv.hitMesh);
      }
      const vmHits = raycaster.intersectObjects(vmHitMeshes, false);
      if (vmHits.length > 0) {
        const vmNodeId = vmHits[0]!.object.userData["nodeId"] as Id | undefined;
        if (vmNodeId) {
          const node = currentSnapshot.nodes.find((n) => n.id === vmNodeId);
          if (node) {
            const isFailed = isNodeFailedState(node);
            const badgeColor = isFailed
              ? STATUS_COLORS.failed
              : isNodeNewVersion(
                    node,
                    currentSnapshot.fromVersion,
                    currentSnapshot.toVersion,
                  )
                ? STATUS_COLORS.newVersion
                : STATUS_COLORS.oldVersion;
            const hostSrv = currentSnapshot.datacenter.servers.find(
              (s) => s.id === node.hostServerId,
            );
            const hostLabel = hostSrv?.name ?? node.hostServerId ?? "";
            const activitySuffix = node.activity ? ` · ${node.activity}` : "";
            const hostSuffix = hostLabel
              ? ` · on ${hostLabel}${node.zone ? ` (${node.zone})` : ""}`
              : "";
            const trustInfo = node.trust
              ? classifyNodeTrust(
                  node,
                  anim.getCaClassification(currentSnapshot),
                  anim.getCaMemory(),
                )
              : null;
            const trustSuffix = trustInfo
              ? ` · Trust: ${trustInfo.trustedNames.join(", ") || "none"}${
                  trustInfo.leafSignerName ? ` · Leaf: ${trustInfo.leafSignerName}` : ""
                }`
              : "";
            const selfHealVmInfo =
              hasSelfHealingState(currentSnapshot) || hasHostStates(currentSnapshot)
                ? deriveVmSelfHealPlateInfo(
                    node,
                    selfHealTracker.isEmptyRecreatedCell(node.id),
                  )
                : null;
            const capSuffix = selfHealVmInfo?.capacity
              ? ` · ${selfHealVmInfo.capacity.barLabel}`
              : "";
            const emptyRecSuffix = selfHealVmInfo?.emptyRecreatedNote
              ? ` · ${selfHealVmInfo.emptyRecreatedNote}`
              : "";
            const text = `${node.name} · ${node.version} · ${node.lifecycle}${activitySuffix}${capSuffix}${emptyRecSuffix}${trustSuffix}${hostSuffix}`;
            const accentColor = selfHealVmInfo?.mode === "empty-recreated"
              ? SELF_HEAL_COLORS.capEmptyRecreated
              : trustInfo
                ? trustInfo.accentHex
                : badgeColor;
            showTooltip(text, accentColor, localX, localY);
            return;
          }
        }
      }
    }

    // Check server front hit boxes (bare metal nodes or hypervisor hosts)
    const serverHitMeshes: THREE.Object3D[] = [];
    for (const sv of serverVisuals.values()) {
      serverHitMeshes.push(sv.hitMesh);
    }
    const hits = raycaster.intersectObjects(serverHitMeshes, false);
    if (hits.length > 0) {
      const hitObj = hits[0]!.object;
      const serverId = hitObj.userData["nodeId"] as Id | undefined;
      if (serverId) {
        const bareMetalNode = currentSnapshot.nodes.find(
          (n) => n.id === serverId && !n.hostServerId,
        );
        if (bareMetalNode) {
          if (isUnjoinedServer(bareMetalNode)) {
            showTooltip(
              `${bareMetalNode.name} · spare server (not joined to cluster)`,
              CAPACITY_COLORS.unjoinedBorder,
              localX,
              localY,
            );
            return;
          }
          const badgeColor = isNodeNewVersion(
            bareMetalNode,
            currentSnapshot.fromVersion,
            currentSnapshot.toVersion,
          )
            ? STATUS_COLORS.newVersion
            : STATUS_COLORS.oldVersion;
          const activitySuffix = bareMetalNode.activity
            ? ` · ${bareMetalNode.activity}`
            : "";
          const dsMember = findDatastoreMemberForNode(
            currentSnapshot.datastore,
            bareMetalNode.id,
          );
          const dsSuffix = dsMember
            ? ` · ${dsMember.kind}: ${dsMember.status}`
            : "";
          const trustInfo = bareMetalNode.trust
            ? classifyNodeTrust(
                bareMetalNode,
                anim.getCaClassification(currentSnapshot),
                anim.getCaMemory(),
              )
            : null;
          const trustSuffix = trustInfo
            ? ` · Trust: ${trustInfo.trustedNames.join(", ") || "none"}${
                trustInfo.leafSignerName ? ` · Leaf: ${trustInfo.leafSignerName}` : ""
              }`
            : "";
          const readySuffix =
            bareMetalNode.readyCondition && bareMetalNode.readyCondition !== "True"
              ? ` · Ready=${bareMetalNode.readyCondition}`
              : "";
          const unreachSuffix = bareMetalNode.unreachable ? " · no network" : "";
          const pressureConds = getNodePressureConditions(bareMetalNode);
          const pressureSuffix =
            pressureConds.length > 0 ? ` · ${pressureConds.join(", ")}` : "";
          const taintSummary = formatNodeTaintsSummary(bareMetalNode.taints);
          const taintSuffix = taintSummary ? ` · taint: ${taintSummary}` : "";
          const bondSummary = getBondSummaryForServer(
            currentSnapshot.network?.bonds,
            bareMetalNode.id,
          );
          const bondSuffix = bondSummary ? ` · ${bondSummary}` : "";
          const drainLock = currentSnapshot.storage
            ? storageTracker.getDrainBlockLock(bareMetalNode.id)
            : null;
          const lockSuffix = drainLock ? ` · drain blocked: ${drainLock.pdbLabel}` : "";
          const capBars = computeServerCapacityBars(bareMetalNode);
          const resSuffix = capBars
            ? ` · CPU ${capBars.cpu.requestedPct}% req / ${capBars.cpu.usedPct}% use${
                capBars.memory
                  ? ` · MEM ${capBars.memory.requestedPct}% req / ${capBars.memory.usedPct}% use`
                  : ""
              }`
            : ` · ${bareMetalNode.allocatedCpu}/${bareMetalNode.capacityCpu} CPU`;
          const text = `${bareMetalNode.name} · ${bareMetalNode.version} · ${bareMetalNode.lifecycle}${readySuffix}${pressureSuffix}${unreachSuffix}${taintSuffix}${bondSuffix}${lockSuffix}${activitySuffix}${dsSuffix}${trustSuffix}${resSuffix}`;
          showTooltip(
            text,
            bareMetalNode.unreachable
              ? STATUS_COLORS.failed
              : pressureConds.length > 0
                ? CAPACITY_COLORS.pressureAmber
                : trustInfo
                  ? trustInfo.accentHex
                  : badgeColor,
            localX,
            localY,
          );
          return;
        }
        const srv = currentSnapshot.datacenter.servers.find(
          (s) => s.id === serverId,
        );
        if (srv) {
          const hostedCount = currentSnapshot.nodes.filter(
            (n) => n.hostServerId === srv.id,
          ).length;
          const hostTitle = currentSnapshot.vocabulary.host ?? "Host";
          const zoneSuffix = srv.zone ? ` · ${srv.zone}` : "";
          const hs = currentSnapshot.hostStates?.find((h) => h.serverId === srv.id);
          const hostVisual = resolveHostVisualState(hs);
          const hostStateSuffix = hostVisual
            ? ` · power: ${hostVisual.power}${hostVisual.activity ? ` · ${hostVisual.activity}` : ""}`
            : "";
          const text = `${srv.name ?? srv.id}${zoneSuffix} · ${hostTitle} · ${hostedCount} VMs${hostStateSuffix}`;
          showTooltip(text, hostVisual ? hostVisual.accentHex : "#38bdf8", localX, localY);
          return;
        }
      }
    }

    hideTooltip();
  }

  function showTooltip(
    text: string,
    accentColor: string,
    localX: number,
    localY: number,
  ): void {
    if (lastHoverText !== text) {
      lastHoverText = text;
      tooltipEl.textContent = text;
      tooltipEl.style.borderColor = accentColor;
    }
    tooltipEl.style.display = "block";
    const maxW = wrapper.clientWidth || 800;
    const maxH = wrapper.clientHeight || 600;
    const x = clamp(localX + 14, 10, Math.max(10, maxW - 260));
    const y = clamp(localY - 36, 10, Math.max(10, maxH - 40));
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
  }

  // Resize handling
  function applyResize(): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const changed = w !== lastViewportWidth || h !== lastViewportHeight;
    lastViewportWidth = w;
    lastViewportHeight = h;
    lastViewportAspect = w / h;
    camera.aspect = lastViewportAspect;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (changed && safeInsetsPx) {
      recomputeNormalizedSafeInsets();
      reframeForSafeInsets(true);
    }
  }

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => applyResize())
      : null;
  if (resizeObserver) {
    resizeObserver.observe(container);
  }
  const onWindowResize = () => applyResize();
  window.addEventListener("resize", onWindowResize);

  function clearVmLayer(): void {
    for (const vv of vmVisuals.values()) {
      vv.plateTexture.texture.dispose();
      vv.activityTexture.texture.dispose();
      vv.followMarkerTexture.texture.dispose();
      vv.trustBadgeTexture?.texture.dispose();
      vv.twoLayerStripTexture?.texture.dispose();
    }
    for (const d of disposableVmObjects) {
      d.dispose();
    }
    disposableVmObjects.length = 0;
    vmVisuals.clear();
    while (vmLayerGroup.children.length > 0) {
      vmLayerGroup.remove(vmLayerGroup.children[0]!);
    }
  }

  function clearGuestVmShelves(): void {
    for (const d of disposableGuestShelfObjects) {
      d.dispose();
    }
    disposableGuestShelfObjects.length = 0;
    currentGuestShelfKey = "";
    while (guestVmShelfGroup.children.length > 0) {
      guestVmShelfGroup.remove(guestVmShelfGroup.children[0]!);
    }
  }

  function clearGuestVmLayer(): void {
    clearGuestVmShelves();
    for (const gm of guestVmTileMeshes.values()) {
      disposeGuestVmTileMesh(gm);
      guestVmTileLayer.remove(gm.group);
    }
    guestVmTileMeshes.clear();
    guestVmStateByKey.clear();
    guestVmGroup.visible = false;
    migrationBeamCoreMesh.count = 0;
    migrationBeamGlowMesh.count = 0;
    migrationBeamBeadMesh.count = 0;
  }

  function clearStorageLayer(): void {
    for (const bv of diskBayVisuals.values()) {
      bv.carrierMat.dispose();
      bv.faceMat.dispose();
      bv.faceTexture.texture.dispose();
      bv.ledMat.dispose();
      storageBayGroup.remove(bv.group);
    }
    diskBayVisuals.clear();
    serversWithDisks.clear();
    currentDiskLayoutKey = "";
    storageBayGroup.visible = false;

    for (const pill of rackStoragePillVisuals.values()) {
      pill.mat.dispose();
      pill.texture.texture.dispose();
      storageHudGroup.remove(pill.mesh);
    }
    rackStoragePillVisuals.clear();
    copyCountBannerMesh.visible = false;
    nooutBannerMesh.visible = false;
    storageHudGroup.visible = false;

    resolvedRecoveryFlowsCache = [];
    lastRecoveryFlowsKey = "";
    resolvedDiskBaysCache = [];
    storageCopyHealthCache = null;
    rackStorageSummariesCache = [];
    nooutFlagsCache = null;
    storageHudPlacementsCache = null;
    blockedWorkloadsByServerCache.clear();
    activeRecoveryNodesCache.clear();
    storageRecoveryPathMesh.count = 0;
    storageRecoveryBeadMesh.count = 0;
    storageRecoveryGroup.visible = false;
  }

  function clearSelfHealLayer(): void {
    for (const pill of rackAzCapacityPillVisuals.values()) {
      pill.mat.dispose();
      pill.texture.texture.dispose();
      selfHealHudGroup.remove(pill.mesh);
    }
    rackAzCapacityPillVisuals.clear();
    selfHealBannerMesh.visible = false;
    for (const slot of crashBadgePool) {
      slot.sprite.visible = false;
    }
    haHopSegmentMesh.count = 0;
    haHopHeadMesh.count = 0;
    selfHealHudGroup.visible = false;
    rackAzCapacitySummariesCache = [];
    selfHealHudPlacementsCache = null;
    activeVmHaHopsCache = [];
  }

  function clearCapacityLayer(): void {
    capacityGroup.visible = false;
    capacityPendingTrayGroup.visible = false;
    qosLegendMesh.visible = false;
    for (const slot of pendingReasonChipPool) {
      slot.mesh.visible = false;
    }
    evictedHuskMesh.count = 0;
    for (const slot of evictedPileBadgePool) {
      slot.mesh.visible = false;
    }
    for (const slot of oomBadgePool) {
      slot.sprite.visible = false;
    }
    for (const slot of preemptedPodPool) {
      slot.group.visible = false;
    }
    for (const slot of preemptedLabelPool) {
      slot.sprite.visible = false;
    }
    for (const slot of hpaGaugePool) {
      slot.mesh.visible = false;
    }
    spareCableMesh.count = 0;
    spareCableBeadMesh.count = 0;
    capacityPendingTrayCache = null;
    evictedHusksCache = [];
    activePreemptedFadeOutsCache = [];
    activeEvictedPopOutsCache = [];
  }

  function clearTopology(): void {
    clearVmLayer();
    clearGuestVmLayer();
    clearStorageLayer();
    clearSelfHealLayer();
    clearCapacityLayer();
    resolvedTrustLinksCache = [];
    trustReasonLabelsCache = [];
    lastTrustLinksKey = "";
    trustLinkGroup.visible = false;
    trustQuietHubMesh.count = 0;
    trustActiveMesh.count = 0;
    trustBrokenMesh.count = 0;
    trustPulseBeadMesh.count = 0;
    for (const slot of trustReasonLabelPool) {
      slot.sprite.visible = false;
    }
    resolvedNetworkLinksCache = [];
    upstreamWallCache = null;
    lastNetworkLinksKey = "";
    networkCableActiveMesh.count = 0;
    networkCableDimMesh.count = 0;
    networkBeadMesh.count = 0;
    upstreamGroup.visible = false;
    for (const sprite of downLinkMarkerPool) {
      sprite.visible = false;
    }
    for (const vf of vipFlagVisuals.values()) {
      disposeVipFlagVisual(vf);
      vipLayerGroup.remove(vf.group);
    }
    vipFlagVisuals.clear();
    vipLayerGroup.visible = false;
    zoneModeBannerMesh.visible = false;
    for (const dv of networkDeviceVisuals.values()) {
      dv.frontTexture.texture.dispose();
    }
    networkDeviceVisuals.clear();
    for (const sv of serverVisuals.values()) {
      sv.plateTexture.texture.dispose();
      sv.followMarkerTexture.texture.dispose();
      sv.datastoreBadgeTexture.texture.dispose();
      sv.trustBadgeTexture?.texture.dispose();
      sv.timerStripTexture?.texture.dispose();
      sv.taintBadgeTexture?.texture.dispose();
      sv.drainLockTexture?.texture.dispose();
      sv.ioBlockedTexture?.texture.dispose();
      sv.capacityBarsTexture?.texture.dispose();
      sv.pressureBadgeTexture?.texture.dispose();
    }
    for (const rv of rackVisuals.values()) {
      rv.headerTex?.dispose();
    }
    for (const d of disposableTopologyObjects) {
      d.dispose();
    }
    disposableTopologyObjects.length = 0;
    serverVisuals.clear();
    rackVisuals.clear();
    while (rackGroup.children.length > 0) {
      rackGroup.remove(rackGroup.children[0]!);
    }
  }

  function rebuildVmLayer(snapshot: ClusterSnapshot): void {
    clearVmLayer();
    if (!currentLayout) {
      currentVmLayout = null;
      return;
    }

    currentVmLayout = computeVmPlacements(currentLayout, snapshot.nodes);
    if (currentVmLayout.vms.length === 0) {
      return;
    }

    const shelfMat = new THREE.MeshStandardMaterial({
      color: "#141d2c",
      roughness: 0.56,
      metalness: 0.36,
    });
    const shelfEdgeMat = new THREE.MeshBasicMaterial({ color: "#334155" });
    const bracketMat = new THREE.MeshStandardMaterial({
      color: "#1e293b",
      roughness: 0.52,
      metalness: 0.45,
    });
    disposableVmObjects.push(shelfMat, shelfEdgeMat, bracketMat);

    // Build VM shelf trays in front of each hypervisor host
    for (const shelf of currentVmLayout.shelves) {
      for (const row of shelf.rows) {
        const trayGeo = new THREE.BoxGeometry(
          row.width,
          POD_SHELF_THICKNESS,
          row.depth,
        );
        const tray = new THREE.Mesh(trayGeo, shelfMat);
        tray.position.set(shelf.centerX, row.centerY, row.centerZ);
        tray.receiveShadow = true;
        vmLayerGroup.add(tray);
        disposableVmObjects.push(trayGeo);

        const edgeGeo = new THREE.BoxGeometry(row.width, 0.012, 0.016);
        const edge = new THREE.Mesh(edgeGeo, shelfEdgeMat);
        edge.position.set(
          shelf.centerX,
          row.centerY + 0.002,
          row.centerZ + row.depth * 0.5 + 0.002,
        );
        vmLayerGroup.add(edge);
        disposableVmObjects.push(edgeGeo);
      }

      // Subtle side support arms connecting shelf back to rack front
      const deepestRow = shelf.rows[shelf.rows.length - 1];
      if (deepestRow) {
        const armDepth = Math.max(0.25, deepestRow.centerZ - RACK_DEPTH * 0.5);
        const armGeo = new THREE.BoxGeometry(0.032, 0.036, armDepth);
        disposableVmObjects.push(armGeo);
        for (const side of [-1, 1]) {
          const arm = new THREE.Mesh(armGeo, bracketMat);
          arm.position.set(
            shelf.centerX + side * (deepestRow.width * 0.46),
            deepestRow.centerY - 0.01,
            RACK_DEPTH * 0.5 + armDepth * 0.5,
          );
          vmLayerGroup.add(arm);
        }
      }
    }

    const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
    const shelfHasTwoRowsByHost = new Map<Id, boolean>();
    for (const shelf of currentVmLayout.shelves) {
      shelfHasTwoRowsByHost.set(shelf.serverId, shelf.rows.length > 1);
    }

    for (const vp of currentVmLayout.vms) {
      const node = nodeById.get(vp.nodeId);
      if (!node) continue;
      const hasTwoRows = shelfHasTwoRowsByHost.get(vp.hostServerId) ?? false;
      const vv = createVmVisual(
        vp,
        node,
        snapshot,
        hasTwoRows,
        anisotropy,
        disposableVmObjects,
      );
      vmLayerGroup.add(vv.group);
      vmVisuals.set(vp.nodeId, vv);
    }
    disableToneMappingOnUnlit(vmLayerGroup);
  }

  function buildTopology(snapshot: ClusterSnapshot): void {
    clearTopology();
    const hasVms = snapshot.nodes.some((n) => Boolean(n.hostServerId));
    currentLayout = computeDatacenterLayout(
      snapshot.datacenter.racks,
      snapshot.datacenter.servers,
      {
        hasVms,
        networkDevices: snapshot.datacenter.networkDevices,
      },
    );

    // Position Pending area, supporting pedestal, and aisle strip
    pendingGroup.position.copy(currentLayout.pendingOrigin);
    const padScaleX = currentLayout.pendingPadWidth / PENDING_PAD_WIDTH;
    const padScaleZ = currentLayout.pendingPadDepth / PENDING_PAD_DEPTH;
    pendingPadMesh.scale.set(padScaleX, 1, padScaleZ);
    pendingRimMesh.scale.set(
      (currentLayout.pendingPadWidth + 0.06) / (PENDING_PAD_WIDTH + 0.06),
      1,
      (currentLayout.pendingPadDepth + 0.06) / (PENDING_PAD_DEPTH + 0.06),
    );
    const signZ = -currentLayout.pendingPadDepth * 0.42;
    pendingSignStand.position.z = signZ;
    pendingSignMesh.position.z = signZ + 0.05;
    pendingSignMesh.scale.x = Math.min(1, (currentLayout.pendingPadWidth + 0.14) / 1.56);

    const pedH = currentLayout.pendingOrigin.y;
    if (pedH > 0.05) {
      pendingPedestal.visible = true;
      pendingPedestal.scale.y = pedH;
      pendingPedestal.position.y = -pedH * 0.5;
      pendingBase.visible = true;
      pendingBase.position.y = -pedH + 0.025;
    } else {
      pendingPedestal.visible = false;
      pendingBase.visible = false;
    }
    if (currentLayout.racks.length > 0) {
      const firstHalfW = currentLayout.hasVms
        ? Math.max(RACK_WIDTH, VM_SHELF_WIDTH) * 0.5
        : RACK_WIDTH * 0.5;
      const firstX = currentLayout.racks[0]!.centerX - firstHalfW;
      const lastX =
        currentLayout.pendingOrigin.x + currentLayout.pendingPadWidth * 0.5;
      const span = Math.max(4, lastX - firstX);
      aisleStrip.scale.x = span / 10;
      aisleStrip.position.x = (firstX + lastX) * 0.5;
      const maxRackH = Math.max(...currentLayout.racks.map((r) => r.totalHeight), 7.5);
      room.updateLayoutClearance(firstX, lastX, maxRackH);
    }

    const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));

    // Build racks
    for (const rp of currentLayout.racks) {
      const rv = createRackVisual(rp, snapshot, railTex, anisotropy, disposableTopologyObjects);
      rackGroup.add(rv.group);
      rackVisuals.set(rp.rack.id, rv);
    }

    // Build blanking panels filling unused rack U slots
    if (currentLayout.blankingPanels.length > 0) {
      const blankingMat = new THREE.MeshStandardMaterial({
        map: blankingTex,
        color: "#cbd5e1",
        roughness: 0.72,
        metalness: 0.28,
      });
      disposableTopologyObjects.push(blankingMat);
      const panelGeoByHeight = new Map<number, THREE.BoxGeometry>();

      for (const panel of currentLayout.blankingPanels) {
        const rv = rackVisuals.get(panel.rackId);
        if (!rv) continue;
        let geo = panelGeoByHeight.get(panel.spanU);
        if (!geo) {
          geo = new THREE.BoxGeometry(RACK_INNER_WIDTH, panel.height, 0.04);
          panelGeoByHeight.set(panel.spanU, geo);
          disposableTopologyObjects.push(geo);
        }
        const mesh = new THREE.Mesh(geo, blankingMat);
        mesh.position.set(0, panel.centerY, RACK_DEPTH * 0.5 - 0.024);
        mesh.receiveShadow = true;
        rv.group.add(mesh);
      }
    }

    // Build servers
    for (const sp of currentLayout.servers) {
      const bareMetalCandidate = nodeById.get(sp.server.id);
      const node =
        bareMetalCandidate && !bareMetalCandidate.hostServerId
          ? bareMetalCandidate
          : undefined;
      const sv = createServerVisual(
        sp,
        node,
        snapshot,
        {
          front1UTex,
          front2UTex,
          cordonTagTex,
          hazardStripeTex,
          faultBadgeTex,
          noNetworkBadgeTex,
          writingOsTagTex,
          postTagTex,
          rebootTagTex,
          notReadyTagTex,
          anisotropy,
        },
        disposableTopologyObjects,
      );
      rackGroup.add(sv.group);
      serverVisuals.set(sp.server.id, sv);
    }

    // Build rack-mounted switches & routers
    for (const nd of currentLayout.networkDevices) {
      const dv = createNetworkDeviceVisual(
        nd,
        anisotropy,
        disposableTopologyObjects,
      );
      rackGroup.add(dv.group);
      networkDeviceVisuals.set(nd.device.id, dv);
    }
    disableToneMappingOnUnlit(rackGroup);
  }

  function startCameraTween(
    framing: CameraFraming,
    duration: number,
    isFollowTween = false,
  ): void {
    cameraTween = {
      fromPos: camera.position.clone(),
      fromTarget: controls.target.clone(),
      toPos: framing.position.clone(),
      toTarget: framing.target.clone(),
      elapsed: 0,
      duration: Math.max(0.05, duration),
      isFollowTween,
    };
  }

  function applyServerStates(snapshot: ClusterSnapshot): void {
    followOffMarkerNodeId = !autoFollow
      ? pickAutoFollowNodeId(
          snapshot.nodes,
          anim.getRecentActiveNodes(),
          followOffMarkerNodeId,
        )
      : null;

    const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
    const vmsByHost = new Map<Id, NodeState[]>();
    for (const node of snapshot.nodes) {
      if (!node.hostServerId) continue;
      let list = vmsByHost.get(node.hostServerId);
      if (!list) {
        list = [];
        vmsByHost.set(node.hostServerId, list);
      }
      list.push(node);
    }

    const podCountByNode = new Map<Id, number>();
    for (const pod of snapshot.pods) {
      if (pod.nodeId && pod.phase !== "pending") {
        podCountByNode.set(pod.nodeId, (podCountByNode.get(pod.nodeId) ?? 0) + 1);
      }
    }
    const hostStateByServerId = new Map(
      (snapshot.hostStates ?? []).map((h) => [h.serverId, h]),
    );
    const postBlinkOn = anim.getPostBlinkOn();

    for (const [serverId, sv] of serverVisuals) {
      const candidate = nodeById.get(serverId);
      const node = candidate && !candidate.hostServerId ? candidate : undefined;
      if (!node) {
        // Hypervisor host server (no single bare-metal node matching serverId)
        sv.shelfGroup.visible = false;
        sv.progressGroup.visible = false;
        sv.writingTagMesh.visible = false;
        sv.cordonTagMesh.visible = false;
        sv.statusTagMesh.visible = false;
        sv.plateMesh.scale.set(1, 1, 1);

        const hosted = vmsByHost.get(serverId) ?? [];
        const hostName = sv.placement.server.name ?? sv.placement.server.id;
        const hostZone = sv.placement.server.zone;
        const hostVisual = resolveHostVisualState(hostStateByServerId.get(serverId));

        if (hostVisual) {
          const plateKey = `HOST_SH|${hostName}|${hostZone ?? ""}|${hosted.length}|${hostVisual.power}|${hostVisual.healthLed}|${hostVisual.statusTag}|${hostVisual.isDead ? "1" : "0"}|${hostVisual.isHaRestarting ? "1" : "0"}`;
          if (sv.lastPlateKey !== plateKey) {
            sv.lastPlateKey = plateKey;
            drawHostPlate(sv.plateTexture, hostName, hostZone, hosted.length, hostVisual.isDead, hostVisual);
          }

          if (hostVisual.isRemoved) {
            sv.chassisMat.color.set("#0d1119");
            sv.driveLedMat.color.set("#111827");
          } else if (hostVisual.power === "off") {
            sv.chassisMat.color.set(SELF_HEAL_COLORS.deadHostBg);
            sv.driveLedMat.color.set("#111827");
          } else if (hostVisual.power === "faulted" || hostVisual.isDead) {
            sv.chassisMat.color.set(SELF_HEAL_COLORS.faultedHostBg);
            sv.driveLedMat.color.set(STATUS_COLORS.failed);
          } else if (hostVisual.isHaRestarting) {
            sv.chassisMat.color.set("#102238");
            sv.driveLedMat.color.set(SELF_HEAL_COLORS.haHopBeam);
          } else if (hostVisual.power === "post") {
            sv.chassisMat.color.set("#152030");
            sv.driveLedMat.color.set(STATUS_COLORS.working);
          } else {
            sv.chassisMat.color.set("#1c2432");
            sv.driveLedMat.color.set("#22c55e");
          }

          if (hostVisual.healthLed === "red") {
            const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 8.5);
            sv.healthLedMat.color
              .set(STATUS_COLORS.failed)
              .lerp(new THREE.Color("#451015"), 1 - pulse);
          } else if (hostVisual.healthLed === "amber") {
            sv.healthLedMat.color.set(STATUS_COLORS.working);
          } else if (hostVisual.healthLed === "off") {
            sv.healthLedMat.color.set("#111827");
          } else {
            sv.healthLedMat.color.set(STATUS_COLORS.newVersion);
          }

          const anyActiveHosted = hosted.some((v) => v.lifecycle !== "ready");
          sv.identifyLedMat.color.set(
            hostVisual.isDead || hostVisual.isRemoved
              ? "#111827"
              : hostVisual.isHaRestarting || anyActiveHosted
                ? "#38bdf8"
                : "#1e4e8c",
          );

          sv.faultBadgeMesh.visible = hostVisual.isDead && !hostVisual.isRemoved;
          if (sv.faultBadgeMesh.visible) {
            const faultScale = 1 + 0.07 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 7));
            sv.faultBadgeMesh.scale.set(faultScale, faultScale, 1);
          }

          if (hostVisual.isDead && !hostVisual.isRemoved) {
            sv.outlineGroup.visible = true;
            const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 8);
            const col = new THREE.Color(STATUS_COLORS.failed).lerp(
              new THREE.Color("#7f1d1d"),
              1 - pulse,
            );
            for (const m of sv.outlineMats) {
              m.map = null;
              m.color.copy(col);
              m.needsUpdate = true;
            }
          } else if (hostVisual.isHaRestarting) {
            sv.outlineGroup.visible = true;
            const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 7);
            const col = new THREE.Color(SELF_HEAL_COLORS.haHopBeam).lerp(
              new THREE.Color("#bae6fd"),
              pulse * 0.45,
            );
            for (const m of sv.outlineMats) {
              m.map = null;
              m.color.copy(col);
              m.needsUpdate = true;
            }
          } else {
            sv.outlineGroup.visible = false;
          }

          if (hostVisual.activity) {
            if (!sv.timerStripTexture) {
              sv.timerStripTexture = createNodeTimerStripTexture(anisotropy);
              sv.timerStripMat.map = sv.timerStripTexture.texture;
              sv.timerStripMat.needsUpdate = true;
            }
            const tone = hostVisual.isDead
              ? ("alert" as const)
              : hostVisual.isHaRestarting
                ? ("paused" as const)
                : ("grace" as const);
            const stripKey = `HOST_ACT|${hostVisual.activity}|${tone}`;
            if (sv.lastTimerStripKey !== stripKey) {
              sv.lastTimerStripKey = stripKey;
              drawNodeTimerStrip(sv.timerStripTexture, hostVisual.activity, tone);
            }
            sv.timerStripMesh.visible = true;
          } else {
            sv.timerStripMesh.visible = false;
          }

          sv.chassisMat.emissive.setHex(0x000000);
          sv.chassisMat.emissiveIntensity = 0;
          sv.followGlowGroup.visible = false;
          sv.followMarkerMesh.visible = false;
          sv.datastoreBadgeMesh.visible = false;
          sv.trustBadgeMesh.visible = false;
          sv.leaderRimGroup.visible = false;
          sv.noNetworkBadgeMesh.visible = false;
          sv.taintBadgeMesh.visible = false;
          sv.drainLockMesh.visible = false;
          sv.ioBlockedMesh.visible = false;
          sv.capacityBarsMesh.visible = false;
          sv.pressureBadgeMesh.visible = false;
          continue;
        }

        const anyFaulted = hosted.some((v) => v.power === "faulted");
        const anyFailed = hosted.some((v) => isNodeFailedState(v));
        const anyActive = hosted.some((v) => v.lifecycle !== "ready");

        const plateKey = `HOST|${hostName}|${hostZone ?? ""}|${hosted.length}|${anyFaulted ? "1" : "0"}`;
        if (sv.lastPlateKey !== plateKey) {
          sv.lastPlateKey = plateKey;
          drawHostPlate(sv.plateTexture, hostName, hostZone, hosted.length, anyFaulted);
        }

        sv.chassisMat.color.set(anyFaulted ? "#36171c" : "#1c2432");
        sv.driveLedMat.color.set(anyFaulted ? STATUS_COLORS.failed : "#22c55e");

        if (anyFaulted) {
          const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 8.5);
          sv.healthLedMat.color
            .set(STATUS_COLORS.failed)
            .lerp(new THREE.Color("#451015"), 1 - pulse);
        } else if (anyFailed || anyActive) {
          sv.healthLedMat.color.set(STATUS_COLORS.working);
        } else {
          sv.healthLedMat.color.set(STATUS_COLORS.newVersion);
        }

        sv.identifyLedMat.color.set(anyActive || anyFailed ? "#38bdf8" : "#1e4e8c");
        sv.faultBadgeMesh.visible = anyFaulted;
        if (anyFaulted) {
          const faultScale = 1 + 0.07 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 7));
          sv.faultBadgeMesh.scale.set(faultScale, faultScale, 1);
          sv.outlineGroup.visible = true;
          const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 8);
          const col = new THREE.Color(STATUS_COLORS.failed).lerp(
            new THREE.Color("#7f1d1d"),
            1 - pulse,
          );
          for (const m of sv.outlineMats) {
            m.map = null;
            m.color.copy(col);
            m.needsUpdate = true;
          }
        } else {
          sv.outlineGroup.visible = false;
        }
        sv.chassisMat.emissive.setHex(0x000000);
        sv.chassisMat.emissiveIntensity = 0;
        sv.followGlowGroup.visible = false;
        sv.followMarkerMesh.visible = false;
        sv.datastoreBadgeMesh.visible = false;
        sv.trustBadgeMesh.visible = false;
        sv.leaderRimGroup.visible = false;
        sv.noNetworkBadgeMesh.visible = false;
        sv.timerStripMesh.visible = false;
        sv.taintBadgeMesh.visible = false;
        sv.drainLockMesh.visible = false;
        sv.ioBlockedMesh.visible = false;
        sv.capacityBarsMesh.visible = false;
        sv.pressureBadgeMesh.visible = false;
        continue;
      }

      // Bare-metal server node
      const unjoined = isUnjoinedServer(node);
      const isTrackedSpare = capacityTracker.getTrackedSpareServers().has(serverId);
      const joiningNotReadyAmber =
        !unjoined &&
        isTrackedSpare &&
        (node.lifecycle === "not-ready" || node.readyCondition === "False");
      const pressureConds = getNodePressureConditions(node);
      const hasPressure = !unjoined && pressureConds.length > 0;
      const memPressure = !unjoined && hasMemoryPressure(node);
      const joinFlash = capacityTracker.getJoinFlashStrength(serverId);

      // Hide empty pod shelves on control-plane servers and unjoined spare servers unless pods are placed there
      sv.shelfGroup.visible =
        (!unjoined && node.role !== "control-plane") ||
        (podCountByNode.get(serverId) ?? 0) > 0;

      const isNew = isNodeNewVersion(
        node,
        snapshot.fromVersion,
        snapshot.toVersion,
      );
      const plateName = sv.placement.server.name ?? node.name;
      const plateKey = `${plateName}|${node.version}|${isNew ? "1" : "0"}|${node.lifecycle}|${node.power}|${node.readyCondition ?? ""}|${unjoined ? "U" : "J"}|${joiningNotReadyAmber ? "A" : "0"}`;
      if (sv.lastPlateKey !== plateKey) {
        sv.lastPlateKey = plateKey;
        drawNodePlate(
          sv.plateTexture,
          plateName,
          node.version,
          isNew,
          node.lifecycle,
          node.power,
          node.readyCondition,
          node.joined,
          joiningNotReadyAmber,
        );
      }

      const vFlash = anim.getVersionFlashStrength(serverId);
      const rFlash = anim.getReadyFlashStrength(serverId);
      const drainPulse = anim.getDrainBlockStrength(serverId);
      const focusFlash = anim.getFocusFlashStrength(serverId);
      const activeFocus = isNodeActiveFocus(node);
      const hasCmdLog = hasCommandOperationLog(snapshot);
      const provisionStage = classifyBareMetalProvisionStage(
        node,
        anim.isNodeReprovisioning(serverId),
      );
      const dsMember = findDatastoreMemberForNode(snapshot.datastore, serverId);
      const restoreWave = anim.getRestoreWaveIntensity(sv.placement.centerX);

      // Subtle nameplate pop when version changes
      const plateScale = 1 + vFlash * 0.14;
      sv.plateMesh.scale.set(plateScale, plateScale, 1);

      const isOff = node.power === "off" || node.lifecycle === "rebooting";
      const isPost = node.power === "post" || node.lifecycle === "post";
      const isFailed = isNodeFailedState(node);
      const isUnreachable = Boolean(node.unreachable);
      const isUpdating = node.lifecycle === "updating";
      const cordoned = isNodeCordoned(node);

      // Chassis tint (dimmed on off/reboot/unjoined, amber tint on pressure/joining, red tint on fault)
      if (isFailed) {
        sv.chassisMat.color.set("#36171c");
      } else if (unjoined) {
        sv.chassisMat.color.set("#111620");
      } else if (joiningNotReadyAmber || memPressure) {
        sv.chassisMat.color.set("#261c0f");
      } else if (provisionStage === "bmc-power-on") {
        sv.chassisMat.color.set("#152030");
      } else if (isOff) {
        sv.chassisMat.color.set("#11151d");
      } else {
        sv.chassisMat.color.set("#1c2432");
      }

      // Drive activity micro-LED bar (hidden when real per-disk drive bays or capacity bars are mounted)
      const capBars = !unjoined ? computeServerCapacityBars(node) : null;
      const hasDiskBays = serversWithDisks.has(serverId);
      sv.driveLedMesh.visible = !hasDiskBays && !capBars;
      if (unjoined) {
        sv.driveLedMat.color.set("#18202c");
      } else if (provisionStage === "bmc-power-on") {
        const bmcPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.5);
        sv.driveLedMat.color
          .set("#0e2f44")
          .lerp(new THREE.Color("#38bdf8"), bmcPulse);
      } else if (isOff) {
        sv.driveLedMat.color.set("#12161f");
      } else if (isFailed) {
        sv.driveLedMat.color.set(STATUS_COLORS.failed);
      } else if (provisionStage === "reimaging") {
        const imgPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 10);
        sv.driveLedMat.color
          .set("#22d3ee")
          .lerp(new THREE.Color(STATUS_COLORS.newVersion), imgPulse);
      } else if (isPost || joiningNotReadyAmber) {
        sv.driveLedMat.color.set(
          joiningNotReadyAmber || postBlinkOn ? STATUS_COLORS.working : "#1f180b",
        );
      } else {
        sv.driveLedMat.color.set("#22c55e");
      }

      // Health LED
      if (unjoined) {
        // Spare unjoined server: LEDs idle
        sv.healthLedMat.color.set("#1e2634");
      } else if (provisionStage === "bmc-power-on") {
        const bmcPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 5.5);
        sv.healthLedMat.color
          .set("#0c4a6e")
          .lerp(new THREE.Color("#38bdf8"), bmcPulse);
      } else if (isOff) {
        sv.healthLedMat.color.set("#191e28");
      } else if (isPost) {
        sv.healthLedMat.color.set(
          postBlinkOn ? STATUS_COLORS.working : "#271d09",
        );
      } else if (isFailed) {
        const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 8.5);
        sv.healthLedMat.color
          .set(STATUS_COLORS.failed)
          .lerp(new THREE.Color("#451015"), 1 - pulse);
      } else if (joiningNotReadyAmber || hasPressure) {
        const ambPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.5);
        sv.healthLedMat.color
          .set(STATUS_COLORS.working)
          .lerp(new THREE.Color("#fef08a"), ambPulse * 0.45);
      } else if (provisionStage === "joining") {
        const joinPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6);
        sv.healthLedMat.color
          .set("#60a5fa")
          .lerp(new THREE.Color(STATUS_COLORS.newVersion), joinPulse * 0.55);
      } else if (node.healthLed === "green") {
        sv.healthLedMat.color.set(STATUS_COLORS.newVersion);
      } else if (node.healthLed === "amber") {
        sv.healthLedMat.color.set(STATUS_COLORS.working);
      } else if (node.healthLed === "red") {
        sv.healthLedMat.color.set(STATUS_COLORS.failed);
      } else {
        sv.healthLedMat.color.set(STATUS_COLORS.off);
      }

      // Blue Identify (UID) LED: idle on unjoined spare servers; bright when actively engaged
      const activelyEngaged =
        !unjoined &&
        (activeFocus ||
          cordoned ||
          isFailed ||
          isUpdating ||
          isPost ||
          hasPressure ||
          joiningNotReadyAmber ||
          provisionStage !== "none" ||
          node.lifecycle === "not-ready");
      if (unjoined) {
        sv.identifyLedMat.color.set("#161f2e");
      } else if (provisionStage === "powered-off") {
        // Subtle BMC standby indicator while powered down for replacement
        sv.identifyLedMat.color.set("#5c4414");
      } else if (provisionStage === "bmc-power-on" || provisionStage === "post-sweep" || provisionStage === "reimaging") {
        const uidPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 7.5);
        sv.identifyLedMat.color
          .set("#38bdf8")
          .lerp(new THREE.Color("#e0f2fe"), uidPulse * 0.65);
      } else if (isOff) {
        sv.identifyLedMat.color.set("#141923");
      } else if (activeFocus) {
        const uidPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 7.5);
        sv.identifyLedMat.color
          .set("#38bdf8")
          .lerp(new THREE.Color("#e0f2fe"), uidPulse * 0.55);
      } else if (activelyEngaged) {
        sv.identifyLedMat.color.set("#38bdf8");
      } else {
        sv.identifyLedMat.color.set("#1e4e8c");
      }

      // Bezel progress bar + upper tag (OS write, re-imaging, POST sweep, or joining with progress)
      const showProvisionProgress =
        provisionStage === "post-sweep" ||
        provisionStage === "reimaging" ||
        (provisionStage === "bmc-power-on" && node.progress !== undefined) ||
        (provisionStage === "joining" && node.progress !== undefined);
      const showProgress = isUpdating || showProvisionProgress;
      sv.progressGroup.visible = showProgress;
      sv.writingTagMesh.visible = showProgress;
      if (showProgress) {
        let targetTagTex = writingOsTagTex;
        let fillHex: string = STATUS_COLORS.working;
        if (provisionStage === "post-sweep") {
          targetTagTex = firmwarePostTagTex;
          fillHex = postBlinkOn ? "#f59e0b" : "#38bdf8";
        } else if (provisionStage === "reimaging") {
          targetTagTex = installingOsTagTex;
          fillHex = "#22d3ee";
        } else if (provisionStage === "bmc-power-on") {
          targetTagTex = bmcPowerTagTex;
          fillHex = "#38bdf8";
        } else if (provisionStage === "joining") {
          targetTagTex = joiningTagTex;
          fillHex = "#60a5fa";
        } else if (activeFocus || Boolean(node.activity?.trim()) || hasCmdLog) {
          targetTagTex = updatingTagTex;
        }
        if (sv.writingTagMat.map !== targetTagTex) {
          sv.writingTagMat.map = targetTagTex;
          sv.writingTagMat.needsUpdate = true;
        }
        sv.progressFillMat.color.set(fillHex);
        const progress = clamp(anim.getNodeProgress(serverId, node.progress), 0.04, 1);
        sv.progressFillMesh.scale.x = progress;
        sv.progressFillMesh.position.x = -0.27 + 0.27 * progress;
      }

      // Cordon hazard outline & SchedulingDisabled tag
      sv.cordonTagMesh.visible = cordoned;
      sv.faultBadgeMesh.visible = isFailed;
      if (isFailed) {
        if (hasDiskBays) {
          sv.faultBadgeMesh.position.set(
            0.31,
            sv.placement.chassisHeight * 0.5 + 0.11,
            sv.placement.frontZ + 0.055,
          );
        } else {
          sv.faultBadgeMesh.position.set(-0.56, 0, sv.placement.frontZ + 0.045);
        }
        const faultScale = 1 + 0.07 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 7));
        sv.faultBadgeMesh.scale.set(faultScale, faultScale, 1);
      }

      // Cut-off server "NO NETWORK" badge
      sv.noNetworkBadgeMesh.visible = isUnreachable && !isFailed;
      if (sv.noNetworkBadgeMesh.visible) {
        if (hasDiskBays) {
          sv.noNetworkBadgeMesh.position.set(
            0.31,
            sv.placement.chassisHeight * 0.5 + 0.105,
            sv.placement.frontZ + 0.056,
          );
        } else {
          sv.noNetworkBadgeMesh.position.set(-0.55, 0, sv.placement.frontZ + 0.052);
        }
        const pulse = 1 + 0.035 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.5));
        sv.noNetworkBadgeMesh.scale.set(pulse, pulse, 1);
      }

      // Storage drain-blocked lock badge (only when snapshot.storage is present)
      const drainLock = snapshot.storage
        ? storageTracker.getDrainBlockLock(serverId)
        : null;
      if (drainLock) {
        if (!sv.drainLockTexture) {
          sv.drainLockTexture = createDrainLockBadgeTexture(anisotropy);
          sv.drainLockMat.map = sv.drainLockTexture.texture;
          sv.drainLockMat.needsUpdate = true;
        }
        const lockKey = `${drainLock.pdbLabel}|${drainLock.workloadId}`;
        if (sv.lastDrainLockKey !== lockKey) {
          sv.lastDrainLockKey = lockKey;
          drawDrainLockBadge(sv.drainLockTexture, drainLock);
        }
        sv.drainLockMesh.visible = true;
        sv.drainLockMesh.position.set(
          0.42,
          sv.placement.chassisHeight * 0.5 + 0.115,
          sv.placement.frontZ + 0.074,
        );
        const lockPulse = 1 + 0.025 * (0.5 + 0.5 * Math.sin(storageTracker.getRealTime() * 6.5));
        sv.drainLockMesh.scale.set(lockPulse, lockPulse, 1);
      } else {
        sv.drainLockMesh.visible = false;
      }

      // Per-node countdown timer strip above a cut-off server (e.g. "NotReady in 40 s")
      const timerText = isUnreachable ? node.activity?.trim() ?? "" : "";
      if (timerText) {
        if (!sv.timerStripTexture) {
          sv.timerStripTexture = createNodeTimerStripTexture(anisotropy);
          sv.timerStripMat.map = sv.timerStripTexture.texture;
          sv.timerStripMat.needsUpdate = true;
        }
        const tone = classifyNodeTimerTone(timerText);
        const timerKey = `${timerText}|${tone}`;
        if (sv.lastTimerStripKey !== timerKey) {
          sv.lastTimerStripKey = timerKey;
          drawNodeTimerStrip(sv.timerStripTexture, timerText, tone);
        }
        sv.timerStripMesh.visible = true;
        sv.timerStripMesh.position.set(
          -0.24,
          sv.placement.chassisHeight * 0.5 + (cordoned ? 0.25 : 0.145),
          sv.placement.frontZ + 0.072,
        );
      } else {
        sv.timerStripMesh.visible = false;
      }

      // Node taint badge (e.g. "unreachable:NoSchedule" / "unreachable (NoSchedule, NoExecute)")
      const taintSummary = formatNodeTaintsSummary(node.taints);
      if (taintSummary) {
        if (!sv.taintBadgeTexture) {
          sv.taintBadgeTexture = createTaintBadgeTexture(anisotropy);
          sv.taintBadgeMat.map = sv.taintBadgeTexture.texture;
          sv.taintBadgeMat.needsUpdate = true;
        }
        if (sv.lastTaintBadgeKey !== taintSummary) {
          sv.lastTaintBadgeKey = taintSummary;
          drawTaintBadge(sv.taintBadgeTexture, taintSummary);
        }
        sv.taintBadgeMesh.visible = true;
        const yBelow = dsMember ? -0.28 : -0.095;
        if (sv.shelfGroup.visible) {
          sv.taintBadgeMesh.position.set(
            0,
            sv.placement.shelfCenterY - sv.placement.centerY + yBelow,
            sv.placement.shelfCenterZ + POD_SHELF_DEPTH * 0.5 + 0.028,
          );
        } else {
          sv.taintBadgeMesh.position.set(
            0.12,
            -sv.placement.chassisHeight * 0.5 + yBelow,
            sv.placement.frontZ + 0.058,
          );
        }
      } else {
        sv.taintBadgeMesh.visible = false;
      }

      // Frozen / I/O-blocked workload shelf badge (only when workload.storageBlocked is true)
      const blockedNames = blockedWorkloadsByServerCache.get(serverId);
      if (blockedNames && blockedNames.length > 0 && sv.shelfGroup.visible) {
        if (!sv.ioBlockedTexture) {
          sv.ioBlockedTexture = createIoBlockedBadgeTexture(anisotropy);
          sv.ioBlockedMat.map = sv.ioBlockedTexture.texture;
          sv.ioBlockedMat.needsUpdate = true;
        }
        const blockedKey = blockedNames.join("|");
        if (sv.lastIoBlockedKey !== blockedKey) {
          sv.lastIoBlockedKey = blockedKey;
          drawIoBlockedBadge(sv.ioBlockedTexture, blockedNames);
        }
        sv.ioBlockedMesh.visible = true;
        const belowShift = taintSummary ? -0.26 : -0.105;
        sv.ioBlockedMesh.position.set(
          0,
          sv.placement.shelfCenterY - sv.placement.centerY + belowShift,
          sv.placement.shelfCenterZ + POD_SHELF_DEPTH * 0.5 + 0.032,
        );
      } else {
        sv.ioBlockedMesh.visible = false;
      }

      // Capacity CPU/Memory dual bars on left server bezel (only when node.usedCpu/usedMemoryGiB present)
      if (capBars && !showProgress && !isFailed && !isUnreachable && !hasDiskBays) {
        if (!sv.capacityBarsTexture) {
          sv.capacityBarsTexture = createCapacityBarsTexture(
            sv.placement.server.formFactor,
            anisotropy,
          );
          sv.capacityBarsMat.map = sv.capacityBarsTexture.texture;
          sv.capacityBarsMat.needsUpdate = true;
        }
        const barKey = [
          capBars.cpu.requestedPct,
          capBars.cpu.usedPct,
          capBars.cpu.isIdleButFull ? "G" : "0",
          capBars.memory
            ? `${capBars.memory.requestedPct}:${capBars.memory.usedPct}:${capBars.memory.isOverRequested ? "O" : "0"}`
            : "NM",
          capBars.hasMemoryPressure ? "MP" : "0",
        ].join("|");
        if (sv.lastCapacityBarsKey !== barKey) {
          sv.lastCapacityBarsKey = barKey;
          drawCapacityBars(sv.capacityBarsTexture, capBars);
        }
        sv.capacityBarsMesh.visible = true;
      } else {
        sv.capacityBarsMesh.visible = false;
      }

      // MemoryPressure (and other pressure conditions) badge with no-entry taint icon
      if (hasPressure) {
        if (!sv.pressureBadgeTexture) {
          sv.pressureBadgeTexture = createMemoryPressureBadgeTexture(anisotropy);
          sv.pressureBadgeMat.map = sv.pressureBadgeTexture.texture;
          sv.pressureBadgeMat.needsUpdate = true;
        }
        const hasNoScheduleTaint = Boolean(
          node.taints?.some((t) => /memory-pressure|NoSchedule/i.test(t)),
        );
        const pressKey = `${pressureConds.join(",")}|${hasNoScheduleTaint ? "1" : "0"}`;
        if (sv.lastPressureBadgeKey !== pressKey) {
          sv.lastPressureBadgeKey = pressKey;
          drawMemoryPressureBadge(
            sv.pressureBadgeTexture,
            pressureConds,
            hasNoScheduleTaint,
          );
        }
        sv.pressureBadgeMesh.visible = true;
        sv.pressureBadgeMesh.position.set(
          cordoned ? 0.34 : 0.0,
          sv.placement.chassisHeight * 0.5 + 0.125,
          sv.placement.frontZ + 0.068,
        );
        const pScale = 1 + 0.025 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.5));
        sv.pressureBadgeMesh.scale.set(pScale, pScale, 1);
      } else {
        sv.pressureBadgeMesh.visible = false;
      }

      // Perimeter outline (Failed red > Unreachable orange-red > Cordon amber > MemoryPressure/Joining amber > Re-provisioning cyan/blue > Join/Version/Ready green flash > Move highlight > Rewind pulse)
      const moveHl = anim.getNodeMoveHighlight(serverId);
      if (isFailed) {
        sv.outlineGroup.visible = true;
        const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 8);
        const col = new THREE.Color(STATUS_COLORS.failed).lerp(
          new THREE.Color("#7f1d1d"),
          1 - pulse,
        );
        for (const m of sv.outlineMats) {
          m.map = null;
          m.color.copy(col);
          m.needsUpdate = true;
        }
      } else if (isUnreachable) {
        sv.outlineGroup.visible = true;
        const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.5);
        const col = new THREE.Color("#f97316").lerp(
          new THREE.Color(STATUS_COLORS.failed),
          0.45 + 0.45 * pulse,
        );
        for (const m of sv.outlineMats) {
          m.map = null;
          m.color.copy(col);
          m.needsUpdate = true;
        }
      } else if (cordoned) {
        sv.outlineGroup.visible = true;
        const col =
          drainPulse > 0
            ? new THREE.Color(STATUS_COLORS.cordoned).lerp(
                new THREE.Color("#ffffff"),
                drainPulse * 0.35,
              )
            : new THREE.Color("#ffffff");
        for (const m of sv.outlineMats) {
          if (m.map !== hazardStripeTex) {
            m.map = hazardStripeTex;
            m.needsUpdate = true;
          }
          m.color.copy(col);
        }
      } else if (hasPressure || joiningNotReadyAmber) {
        sv.outlineGroup.visible = true;
        const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.2);
        const col = new THREE.Color(CAPACITY_COLORS.pressureAmber).lerp(
          new THREE.Color("#fef08a"),
          pulse * 0.45,
        );
        for (const m of sv.outlineMats) {
          m.map = null;
          m.color.copy(col);
          m.needsUpdate = true;
        }
      } else if (
        provisionStage === "bmc-power-on" ||
        provisionStage === "post-sweep" ||
        provisionStage === "reimaging" ||
        provisionStage === "joining"
      ) {
        sv.outlineGroup.visible = true;
        const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.5);
        const col =
          provisionStage === "post-sweep"
            ? new THREE.Color("#f59e0b").lerp(new THREE.Color("#38bdf8"), pulse * 0.55)
            : provisionStage === "reimaging"
              ? new THREE.Color("#06b6d4").lerp(new THREE.Color("#a5f3fc"), pulse * 0.45)
              : provisionStage === "joining"
                ? new THREE.Color("#3b82f6").lerp(new THREE.Color("#93c5fd"), pulse * 0.5)
                : new THREE.Color("#38bdf8").lerp(new THREE.Color("#e0f2fe"), pulse * 0.45);
        for (const m of sv.outlineMats) {
          m.map = null;
          m.color.copy(col);
          m.needsUpdate = true;
        }
      } else if (vFlash > 0 || rFlash > 0 || joinFlash > 0) {
        sv.outlineGroup.visible = true;
        for (const m of sv.outlineMats) {
          m.map = null;
          m.color.set(STATUS_COLORS.newVersion);
          m.needsUpdate = true;
        }
      } else if (moveHl) {
        sv.outlineGroup.visible = true;
        const col = new THREE.Color(moveHl.colorHex).lerp(
          new THREE.Color(moveHl.role === "destination" ? "#38bdf8" : STATUS_COLORS.working),
          0.35,
        );
        for (const m of sv.outlineMats) {
          m.map = null;
          m.color.copy(col);
          m.needsUpdate = true;
        }
      } else if (restoreWave > 0.12) {
        sv.outlineGroup.visible = true;
        const col = new THREE.Color("#8b5cf6").lerp(
          new THREE.Color("#38bdf8"),
          clamp(restoreWave, 0, 1) * 0.45,
        );
        for (const m of sv.outlineMats) {
          m.map = null;
          m.color.copy(col);
          m.needsUpdate = true;
        }
      } else {
        sv.outlineGroup.visible = false;
      }

      if (moveHl) {
        sv.chassisMat.emissive.set(moveHl.colorHex);
        sv.chassisMat.emissiveIntensity = 0.25 * moveHl.strength;
      } else if (hasPressure && !isFailed && !isOff) {
        const pPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.0);
        sv.chassisMat.emissive.set(CAPACITY_COLORS.pressureAmber);
        sv.chassisMat.emissiveIntensity = 0.28 + 0.22 * pPulse;
      } else if (joiningNotReadyAmber && !isFailed && !isOff) {
        const jPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 5.2);
        sv.chassisMat.emissive.set(CAPACITY_COLORS.pressureAmber);
        sv.chassisMat.emissiveIntensity = 0.20 + 0.18 * jPulse;
      } else if (joinFlash > 0.04 && !unjoined && !isFailed) {
        sv.chassisMat.emissive.set(STATUS_COLORS.newVersion);
        sv.chassisMat.emissiveIntensity = 0.34 * joinFlash;
      } else if (restoreWave > 0.08 && !isFailed) {
        sv.chassisMat.emissive.set("#7c3aed");
        sv.chassisMat.emissiveIntensity = 0.34 * restoreWave;
      } else if (activeFocus && !isFailed && !isOff) {
        const focusPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6.5);
        sv.chassisMat.emissive.set("#0ea5e9");
        sv.chassisMat.emissiveIntensity = 0.22 + 0.14 * focusPulse + 0.24 * focusFlash;
      } else if (
        provisionStage === "bmc-power-on" ||
        provisionStage === "reimaging" ||
        provisionStage === "joining"
      ) {
        const pPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 6);
        sv.chassisMat.emissive.set(provisionStage === "reimaging" ? "#0891b2" : "#0284c7");
        sv.chassisMat.emissiveIntensity = 0.14 + 0.12 * pPulse;
      } else {
        sv.chassisMat.emissive.setHex(0x000000);
        sv.chassisMat.emissiveIntensity = 0;
      }

      // Active-focus beacon (always visible when bare-metal node has active activity)
      // OR zoomed-out marker when Follow is off on updating/faulted nodes
      const showFollowGlow = activeFocus || (!autoFollow && isNodeUpdatingOrFaulted(node));
      sv.followGlowGroup.visible = showFollowGlow;
      if (showFollowGlow) {
        const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 7.5);
        const col = isFailed
          ? new THREE.Color(STATUS_COLORS.failed).lerp(new THREE.Color("#fecaca"), pulse * 0.45)
          : activeFocus
            ? new THREE.Color("#06b6d4")
                .lerp(new THREE.Color("#67e8f9"), pulse * 0.6)
                .lerp(new THREE.Color("#e0f2fe"), focusFlash * 0.5)
            : new THREE.Color("#38bdf8").lerp(new THREE.Color(STATUS_COLORS.working), pulse * 0.45);
        for (const m of sv.followGlowMats) {
          m.color.copy(col);
        }
      }

      const isExplicitShellFocus =
        activeFocus && /^(?:admin\s+)?shell\s*:/i.test(node.activity?.trim() ?? "");
      const suppressDuplicateDrainFocus = Boolean(drainLock && !isExplicitShellFocus);
      const showFollowTag =
        (activeFocus && !suppressDuplicateDrainFocus) ||
        (!autoFollow && followOffMarkerNodeId === serverId && !drainLock);
      sv.followMarkerMesh.visible = showFollowTag;
      if (showFollowTag) {
        const stepLabel = activeFocus
          ? formatActiveFocusLabel(node)
          : formatFollowStepLabel(node);
        const tone: "working" | "failed" | "info" | "focus" = isFailed
          ? "failed"
          : activeFocus
            ? "focus"
            : node.lifecycle === "not-ready" || node.lifecycle === "starting"
              ? "info"
              : "working";
        const key = `${stepLabel}|${tone}`;
        if (sv.lastFollowMarkerKey !== key) {
          sv.lastFollowMarkerKey = key;
          drawFollowMarkerTag(sv.followMarkerTexture, stepLabel, tone);
        }
        const bob = Math.sin(anim.getRealTime() * 5.2) * (activeFocus ? 0.02 : 0.032);
        if (activeFocus) {
          sv.followMarkerMesh.scale.set(1.06, 0.76, 1);
          sv.followMarkerMesh.position.set(
            0,
            sv.placement.chassisHeight * 0.5 +
              (drainLock ? 0.42 : cordoned ? 0.275 : 0.165) +
              bob,
            POD_SHELF_Z + POD_SHELF_DEPTH * 0.5 + 0.03,
          );
        } else {
          sv.followMarkerMesh.scale.set(1, 1, 1);
          sv.followMarkerMesh.position.set(
            0,
            sv.placement.chassisHeight * 0.5 + 0.30 + bob,
            hasGuestVmWorkloads(snapshot) ? GUEST_VM_Z + 0.16 : sv.placement.frontZ + 0.14,
          );
        }
      }

      // Status micro-tag (re-provisioning stages without bezel progress bar, or standard Lesson 1-3 POST/REBOOTING/STARTING)
      if (showProgress || isUnreachable || unjoined || joiningNotReadyAmber) {
        sv.statusTagMesh.visible = false;
      } else if (provisionStage === "powered-off") {
        sv.statusTagMesh.visible = true;
        if (sv.statusTagMat.map !== powerOffTagTex) {
          sv.statusTagMat.map = powerOffTagTex;
          sv.statusTagMat.needsUpdate = true;
        }
      } else if (provisionStage === "bmc-power-on") {
        sv.statusTagMesh.visible = true;
        if (sv.statusTagMat.map !== bmcPowerTagTex) {
          sv.statusTagMat.map = bmcPowerTagTex;
          sv.statusTagMat.needsUpdate = true;
        }
      } else if (provisionStage === "joining") {
        sv.statusTagMesh.visible = true;
        if (sv.statusTagMat.map !== joiningTagTex) {
          sv.statusTagMat.map = joiningTagTex;
          sv.statusTagMat.needsUpdate = true;
        }
      } else if (isPost) {
        sv.statusTagMesh.visible = postBlinkOn;
        if (sv.statusTagMat.map !== postTagTex) {
          sv.statusTagMat.map = postTagTex;
          sv.statusTagMat.needsUpdate = true;
        }
      } else if (node.lifecycle === "rebooting") {
        sv.statusTagMesh.visible = true;
        if (sv.statusTagMat.map !== rebootTagTex) {
          sv.statusTagMat.map = rebootTagTex;
          sv.statusTagMat.needsUpdate = true;
        }
      } else if (node.lifecycle === "not-ready") {
        sv.statusTagMesh.visible = true;
        if (sv.statusTagMat.map !== notReadyTagTex) {
          sv.statusTagMat.map = notReadyTagTex;
          sv.statusTagMat.needsUpdate = true;
        }
      } else {
        sv.statusTagMesh.visible = false;
      }

      // Datastore member badge (only rendered when snapshot.datastore is present)
      if (dsMember) {
        sv.datastoreBadgeMesh.visible = true;
        const dsKey = `${dsMember.kind}|${dsMember.status}`;
        if (sv.lastDatastoreBadgeKey !== dsKey) {
          sv.lastDatastoreBadgeKey = dsKey;
          drawDatastoreBadge(sv.datastoreBadgeTexture, dsMember);
        }
        if (sv.shelfGroup.visible) {
          sv.datastoreBadgeMesh.position.set(
            0,
            sv.placement.shelfCenterY - sv.placement.centerY - 0.11,
            sv.placement.shelfCenterZ + POD_SHELF_DEPTH * 0.5 + 0.025,
          );
        } else {
          sv.datastoreBadgeMesh.position.set(
            0,
            -sv.placement.chassisHeight * 0.5 - 0.105,
            sv.placement.frontZ + 0.048,
          );
        }
        sv.datastoreBadgeMat.opacity = dsMember.status === "removed" ? 0.74 : 1;
        if (dsMember.status === "unhealthy") {
          const alertPulse = 1 + 0.028 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 7));
          sv.datastoreBadgeMesh.scale.set(alertPulse, alertPulse, 1);
        } else if (dsMember.status === "leader") {
          const leaderPulse = 1 + 0.018 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 4.2));
          sv.datastoreBadgeMesh.scale.set(leaderPulse, leaderPulse, 1);
        } else {
          sv.datastoreBadgeMesh.scale.set(1, 1, 1);
        }

        const showLeaderRim =
          dsMember.status === "leader" && !isFailed && !cordoned;
        sv.leaderRimGroup.visible = showLeaderRim;
        if (showLeaderRim) {
          const goldPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 4.5);
          const goldCol = new THREE.Color("#f59e0b").lerp(
            new THREE.Color("#fef08a"),
            goldPulse * 0.55,
          );
          for (const m of sv.leaderRimMats) {
            m.color.copy(goldCol);
          }
        }
      } else {
        sv.datastoreBadgeMesh.visible = false;
        sv.leaderRimGroup.visible = false;
      }

      // Bare-metal trust badge (hidden unless node.trust is present)
      if (node.trust) {
        const caClass = anim.getCaClassification(snapshot);
        const trustInfo = classifyNodeTrust(node, caClass, anim.getCaMemory());
        if (trustInfo) {
          if (!sv.trustBadgeTexture) {
            sv.trustBadgeTexture = createTrustBadgeTexture(anisotropy);
            sv.trustBadgeMat.map = sv.trustBadgeTexture.texture;
            sv.trustBadgeMat.needsUpdate = true;
          }
          sv.trustBadgeMesh.visible = true;
          const trustKey = `${trustInfo.trustMode}|${trustInfo.leafGeneration}|${trustInfo.hasExpiredCa ? "1" : "0"}|${trustInfo.leafExpired ? "1" : "0"}|${trustInfo.trustLabel}|${trustInfo.leafLabel}`;
          if (sv.lastTrustBadgeKey !== trustKey) {
            sv.lastTrustBadgeKey = trustKey;
            drawTrustBadge(sv.trustBadgeTexture, trustInfo);
          }
          const yOffset = dsMember ? -0.30 : -0.105;
          if (sv.shelfGroup.visible) {
            sv.trustBadgeMesh.position.set(
              0,
              sv.placement.shelfCenterY - sv.placement.centerY + yOffset,
              sv.placement.shelfCenterZ + POD_SHELF_DEPTH * 0.5 + 0.025,
            );
          } else {
            sv.trustBadgeMesh.position.set(
              0,
              -sv.placement.chassisHeight * 0.5 + yOffset,
              sv.placement.frontZ + 0.048,
            );
          }
          const tFlash = anim.getTrustFlash(serverId);
          const expPulse =
            trustInfo.hasExpiredCa || trustInfo.leafExpired
              ? 0.03 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 7.5))
              : 0;
          const badgeScale = 1 + (tFlash ? tFlash.strength * 0.10 : 0) + expPulse;
          sv.trustBadgeMesh.scale.set(badgeScale, badgeScale, 1);
        } else {
          sv.trustBadgeMesh.visible = false;
        }
      } else {
        sv.trustBadgeMesh.visible = false;
      }

      // Pod shelf accent edge
      const rackWave = anim.getFinishedWaveIntensity(sv.placement.centerX);
      if (isFailed || isUnreachable) {
        sv.shelfEdgeMat.color.set(STATUS_COLORS.failed);
      } else if (restoreWave > 0.05) {
        sv.shelfEdgeMat.color
          .set("#334155")
          .lerp(new THREE.Color("#a78bfa"), restoreWave);
      } else if (rackWave > 0.05) {
        sv.shelfEdgeMat.color
          .set("#334155")
          .lerp(new THREE.Color(STATUS_COLORS.newVersion), rackWave);
      } else if (cordoned || hasPressure || joiningNotReadyAmber) {
        sv.shelfEdgeMat.color.set(STATUS_COLORS.cordoned);
      } else if (activeFocus) {
        sv.shelfEdgeMat.color.set("#38bdf8");
      } else if (isNew) {
        sv.shelfEdgeMat.color.set("#287a58");
      } else {
        sv.shelfEdgeMat.color.set("#2c3a4f");
      }
    }

    // Rack finish wave / rewind wave / datastore quorum accent glow
    const dsRackIds = new Set<Id>();
    if (snapshot.datastore && currentLayout) {
      for (const m of snapshot.datastore.members) {
        const sp = currentLayout.serverById.get(m.nodeId);
        if (sp) dsRackIds.add(sp.rackId);
      }
    }
    const rewindState = anim.getRestoreRewindState();
    for (const rv of rackVisuals.values()) {
      const restoreWave = anim.getRestoreWaveIntensity(rv.centerX);
      const wave = anim.getFinishedWaveIntensity(rv.centerX);
      if (restoreWave > 0.01) {
        rv.accentMat.color
          .set("#1e293b")
          .lerp(new THREE.Color("#a78bfa"), restoreWave);
      } else if (wave > 0.01) {
        rv.accentMat.color
          .set("#1e293b")
          .lerp(new THREE.Color(STATUS_COLORS.newVersion), wave);
      } else if (snapshot.datastore && dsRackIds.has(rv.rackId)) {
        if (snapshot.datastore.quorum === "lost") {
          const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 7.5);
          rv.accentMat.color
            .set("#7f1d1d")
            .lerp(new THREE.Color(STATUS_COLORS.failed), pulse);
        } else if (snapshot.datastore.quorum === "no-tolerance") {
          rv.accentMat.color.set(STATUS_COLORS.working);
        } else {
          rv.accentMat.color.set("#1f6b51");
        }
      } else {
        rv.accentMat.color.set("#1e293b");
      }
    }

    // Cold-aisle floor guide strip pulses violet-cyan during cluster-restored rewind
    if (rewindState) {
      const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 10);
      aisleStripMat.color
        .set("#8b5cf6")
        .lerp(new THREE.Color("#38bdf8"), pulse * 0.5);
      aisleStripMat.opacity = 0.75 + 0.25 * rewindState.strength;
    } else {
      aisleStripMat.color.set("#1e3a5f");
      aisleStripMat.opacity = 0.75;
    }

    // Floating 3D rewind banner above the control-plane rack during cluster-restored pulse
    if (rewindState && currentLayout) {
      rewindBannerMesh.visible = true;
      const key = rewindState.backupLabel ?? rewindState.backupId;
      if (lastRewindBannerKey !== key) {
        lastRewindBannerKey = key;
        drawRewindBanner(rewindBannerTexture, rewindState.backupLabel);
      }
      const targetRack =
        currentLayout.racks.find((r) => dsRackIds.has(r.rack.id)) ??
        currentLayout.racks[0];
      const bx = targetRack ? targetRack.centerX : 0;
      const by = (targetRack ? targetRack.occupiedMaxY : 4.8) + 0.38;
      const bob = Math.sin(anim.getRealTime() * 6.5) * 0.035;
      rewindBannerMesh.position.set(bx, by + bob, SERVER_FRONT_Z + 0.34);
      const scalePop = 0.94 + 0.06 * rewindState.strength;
      rewindBannerMesh.scale.set(scalePop, scalePop, 1);
      rewindBannerMat.opacity = rewindState.strength;
    } else {
      rewindBannerMesh.visible = false;
    }
  }

  function applyVmStates(snapshot: ClusterSnapshot): void {
    if (vmVisuals.size === 0) return;
    const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
    const hasAnyVmTrust = snapshot.nodes.some((n) => Boolean(n.hostServerId && n.trust));
    const caClassification = hasAnyVmTrust ? anim.getCaClassification(snapshot) : null;
    const caMemory = anim.getCaMemory();
    const useSelfHealVmMode =
      hasSelfHealingState(snapshot) || hasHostStates(snapshot);
    const activeHopByNodeId = new Map<Id, ActiveVmHaHop>();
    for (const hop of activeVmHaHopsCache) {
      activeHopByNodeId.set(hop.nodeId, hop);
    }

    for (const [nodeId, vv] of vmVisuals) {
      const node = nodeById.get(nodeId);
      if (!node) continue;

      const isNew = isNodeNewVersion(
        node,
        snapshot.fromVersion,
        snapshot.toVersion,
      );
      const isFailed = useSelfHealVmMode ? isVmDeadState(node) : isNodeFailedState(node);
      const isActive = !isFailed && node.lifecycle !== "ready";
      const trustInfo =
        node.trust && caClassification
          ? classifyNodeTrust(node, caClassification, caMemory)
          : null;
      const compactForTrust = Boolean(trustInfo);
      const isEmptyRecreated = useSelfHealVmMode
        ? selfHealTracker.isEmptyRecreatedCell(nodeId)
        : false;
      const selfHealInfo =
        useSelfHealVmMode && !compactForTrust
          ? deriveVmSelfHealPlateInfo(node, isEmptyRecreated)
          : null;

      const selfHealPlateSig = selfHealInfo
        ? `|SH|${selfHealInfo.mode}|${selfHealInfo.ledColorHex}|${selfHealInfo.ledOff ? "0" : "1"}|${selfHealInfo.statusBadge}|${selfHealInfo.capacity ? `${Math.round(selfHealInfo.capacity.usedFraction * 100)}:${selfHealInfo.capacity.tone}:${selfHealInfo.capacity.barLabel}` : ""}`
        : "";
      const plateKey = `${node.name}|${node.version}|${isNew ? "1" : "0"}|${node.lifecycle}|${isFailed ? "1" : "0"}|${compactForTrust ? "T" : "V"}${selfHealPlateSig}`;
      if (vv.lastPlateKey !== plateKey) {
        vv.lastPlateKey = plateKey;
        drawVmBlockPlate(
          vv.plateTexture,
          node.name,
          node.version,
          isNew,
          node.lifecycle,
          isFailed,
          compactForTrust,
          selfHealInfo,
        );
      }

      // Position VM at HA hop arc position when restarting on a sibling host, else resting slot
      const activeHop = activeHopByNodeId.get(nodeId);
      if (activeHop) {
        vv.group.position.copy(activeHop.currentPos);
      } else {
        vv.group.position.set(
          vv.placement.centerX,
          vv.placement.centerY,
          vv.placement.centerZ,
        );
      }

      const vmAnim = anim.getVmVisualState(node);
      const vFlash = anim.getVersionFlashStrength(nodeId);
      const rFlash = anim.getReadyFlashStrength(nodeId);
      const emptyRecFlash = useSelfHealVmMode
        ? selfHealTracker.getEmptyRecreatedFlashStrength(nodeId)
        : 0;
      const trustFlash = anim.getTrustFlash(nodeId);
      const moveHl = anim.getNodeMoveHighlight(nodeId);
      const popScale =
        1 +
        vFlash * 0.1 +
        emptyRecFlash * 0.06 +
        (activeHop ? 0.08 : 0) +
        (trustFlash ? trustFlash.strength * 0.08 : 0) +
        (moveHl ? moveHl.strength * 0.055 : 0);

      vv.bodyGroup.scale.setScalar(vmAnim.scale * popScale);
      vv.bodyMat.opacity = isFailed && useSelfHealVmMode ? 0.88 : vmAnim.opacity;
      vv.plateMat.opacity = vmAnim.opacity;

      // Per-VM Trust Badge (hidden and zero-texture-cost when node.trust is absent)
      if (trustInfo) {
        if (!vv.trustBadgeTexture) {
          vv.trustBadgeTexture = createTrustBadgeTexture(anisotropy);
          vv.trustBadgeMat.map = vv.trustBadgeTexture.texture;
          vv.trustBadgeMat.needsUpdate = true;
        }
        vv.trustBadgeMesh.visible = true;
        const trustKey = `${trustInfo.trustMode}|${trustInfo.leafGeneration}|${trustInfo.hasExpiredCa ? "1" : "0"}|${trustInfo.leafExpired ? "1" : "0"}|${trustInfo.trustLabel}|${trustInfo.leafLabel}`;
        if (vv.lastTrustBadgeKey !== trustKey) {
          vv.lastTrustBadgeKey = trustKey;
          drawTrustBadge(vv.trustBadgeTexture, trustInfo);
        }
        vv.trustBadgeMat.opacity = vmAnim.opacity;
        const expPulse =
          trustInfo.hasExpiredCa || trustInfo.leafExpired
            ? 0.045 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 8))
            : 0;
        const badgeScale =
          1 + (trustFlash ? trustFlash.strength * 0.13 : 0) + expPulse;
        vv.trustBadgeMesh.scale.set(badgeScale, badgeScale, 1);
      } else {
        vv.trustBadgeMesh.visible = false;
      }

      if (isFailed) {
        vv.bodyMat.color.set(useSelfHealVmMode ? SELF_HEAL_COLORS.deadVmBg : "#42141a");
      } else if (isEmptyRecreated) {
        vv.bodyMat.color.set("#0d2422");
      } else if (node.lifecycle === "stopping" || node.lifecycle === "recreating") {
        vv.bodyMat.color.set("#121926");
      } else {
        vv.bodyMat.color.set("#1c2638");
      }

      if (activeHop) {
        vv.bodyMat.emissive.set(SELF_HEAL_COLORS.haHopBeam);
        vv.bodyMat.emissiveIntensity = 0.42;
      } else if (moveHl) {
        vv.bodyMat.emissive
          .set(moveHl.colorHex)
          .lerp(
            new THREE.Color(moveHl.role === "destination" ? "#38bdf8" : STATUS_COLORS.working),
            0.35,
          );
        vv.bodyMat.emissiveIntensity = 0.45 * moveHl.strength;
      } else if (isEmptyRecreated && emptyRecFlash > 0.02) {
        vv.bodyMat.emissive.set(SELF_HEAL_COLORS.capEmptyRecreated);
        vv.bodyMat.emissiveIntensity = 0.25 * emptyRecFlash;
      } else {
        vv.bodyMat.emissive.setHex(0x000000);
        vv.bodyMat.emissiveIntensity = 0;
      }

      vv.ghostLine.visible = vmAnim.ghostOpacity > 0.02 || Boolean(activeHop);
      if (vv.ghostLine.visible) {
        vv.ghostMat.opacity = activeHop ? 0.78 : vmAnim.ghostOpacity;
        vv.ghostMat.color.set(
          activeHop
            ? SELF_HEAL_COLORS.haHopBeam
            : node.lifecycle === "recreating"
              ? "#38bdf8"
              : STATUS_COLORS.newVersion,
        );
      }

      if (isFailed) {
        vv.outlineGroup.visible = true;
        const col = new THREE.Color(STATUS_COLORS.failed).lerp(
          new THREE.Color("#7f1d1d"),
          1 - vmAnim.pulse,
        );
        for (const m of vv.outlineMats) {
          m.color.copy(col);
        }
      } else if (activeHop) {
        vv.outlineGroup.visible = true;
        const col = new THREE.Color(SELF_HEAL_COLORS.haHopBeam).lerp(
          new THREE.Color("#e0f2fe"),
          vmAnim.pulse * 0.4,
        );
        for (const m of vv.outlineMats) {
          m.color.copy(col);
        }
      } else if (isActive) {
        vv.outlineGroup.visible = true;
        const baseCol =
          node.lifecycle === "recreating"
            ? new THREE.Color("#38bdf8").lerp(new THREE.Color("#bae6fd"), vmAnim.pulse * 0.4)
            : node.lifecycle === "starting" || node.lifecycle === "not-ready"
              ? new THREE.Color("#60a5fa").lerp(new THREE.Color("#bfdbfe"), vmAnim.pulse * 0.35)
              : new THREE.Color(STATUS_COLORS.working).lerp(new THREE.Color("#fef08a"), vmAnim.pulse * 0.3);
        if (moveHl) {
          baseCol.lerp(new THREE.Color(moveHl.colorHex), 0.35 * moveHl.strength);
        }
        for (const m of vv.outlineMats) {
          m.color.copy(baseCol);
        }
      } else if (moveHl) {
        vv.outlineGroup.visible = true;
        const hlCol = new THREE.Color(
          moveHl.role === "destination" ? "#38bdf8" : STATUS_COLORS.working,
        )
          .lerp(new THREE.Color(moveHl.colorHex), 0.45)
          .lerp(new THREE.Color("#ffffff"), 0.2 * moveHl.strength);
        for (const m of vv.outlineMats) {
          m.color.copy(hlCol);
        }
      } else if (isEmptyRecreated) {
        vv.outlineGroup.visible = true;
        const recCol = new THREE.Color(SELF_HEAL_COLORS.capEmptyRecreated).lerp(
          new THREE.Color("#a7f3d0"),
          0.18 + 0.24 * (0.5 + 0.5 * Math.sin(anim.getRealTime() * 3.2)),
        );
        for (const m of vv.outlineMats) {
          m.color.copy(recCol);
        }
      } else if (vFlash > 0 || rFlash > 0) {
        vv.outlineGroup.visible = true;
        for (const m of vv.outlineMats) {
          m.color.set(STATUS_COLORS.newVersion);
        }
      } else if (trustFlash) {
        vv.outlineGroup.visible = true;
        for (const m of vv.outlineMats) {
          m.color.set(trustFlash.colorHex);
        }
      } else if (trustInfo && (trustInfo.hasExpiredCa || trustInfo.leafExpired)) {
        vv.outlineGroup.visible = true;
        const col = new THREE.Color(STATUS_COLORS.failed).lerp(
          new THREE.Color("#7f1d1d"),
          1 - vmAnim.pulse,
        );
        for (const m of vv.outlineMats) {
          m.color.copy(col);
        }
      } else {
        vv.outlineGroup.visible = false;
      }

      // Two-layer timeline strip above failed / recreating worker VMs when selfHealing is present
      const twoLayerStrip = hasSelfHealingState(snapshot)
        ? deriveTwoLayerStripState(
            node,
            snapshot,
            selfHealTracker.getFailedElapsedSimSeconds(nodeId, snapshot.simSeconds),
          )
        : null;
      if (twoLayerStrip) {
        if (!vv.twoLayerStripTexture) {
          vv.twoLayerStripTexture = createTwoLayerStripTexture(anisotropy);
          vv.twoLayerStripMat.map = vv.twoLayerStripTexture.texture;
          vv.twoLayerStripMat.needsUpdate = true;
        }
        const stripKey = `${twoLayerStrip.layer1Text}|${twoLayerStrip.layer1Tone}|${twoLayerStrip.layer2Text}|${twoLayerStrip.layer2Tone}`;
        if (vv.lastTwoLayerKey !== stripKey) {
          vv.lastTwoLayerKey = stripKey;
          drawTwoLayerStrip(vv.twoLayerStripTexture, twoLayerStrip);
        }
        vv.twoLayerStripMesh.visible = true;
      } else {
        vv.twoLayerStripMesh.visible = false;
      }

      // Zoomed-out follow-off beacon & floating step marker
      const showFollowGlow = !autoFollow && isNodeUpdatingOrFaulted(node);
      vv.followGlowGroup.visible = showFollowGlow;
      if (showFollowGlow) {
        const pulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 7.5);
        const col = isFailed
          ? new THREE.Color(STATUS_COLORS.failed).lerp(new THREE.Color("#fecaca"), pulse * 0.45)
          : new THREE.Color("#38bdf8").lerp(new THREE.Color(STATUS_COLORS.working), pulse * 0.45);
        for (const m of vv.followGlowMats) {
          m.color.copy(col);
        }
      }

      const showFollowTag =
        !autoFollow && followOffMarkerNodeId === nodeId && !twoLayerStrip;
      vv.followMarkerMesh.visible = showFollowTag;
      if (showFollowTag) {
        const stepLabel = formatFollowStepLabel(node);
        const tone: "working" | "failed" | "info" = isFailed
          ? "failed"
          : node.lifecycle === "starting" || node.lifecycle === "not-ready"
            ? "info"
            : "working";
        const key = `${stepLabel}|${tone}`;
        if (vv.lastFollowMarkerKey !== key) {
          vv.lastFollowMarkerKey = key;
          drawFollowMarkerTag(vv.followMarkerTexture, stepLabel, tone);
        }
        const bob = Math.sin(anim.getRealTime() * 5.2) * 0.025;
        vv.followMarkerMesh.position.y = vv.placement.height * 0.5 + 0.24 + bob;
      }

      const rawActivity = node.activity?.trim();
      const activityText =
        showFollowTag || twoLayerStrip
          ? ""
          : rawActivity ||
            (isEmptyRecreated
              ? "recreated · empty"
              : isFailed
                ? "failing"
                : node.lifecycle !== "ready"
                  ? node.lifecycle
                  : "");
      if (activityText) {
        vv.activityMesh.visible = true;
        const tone: "working" | "failed" | "info" | "steady" = isFailed
          ? "failed"
          : isEmptyRecreated
            ? "info"
            : node.lifecycle === "ready"
              ? "steady"
              : node.lifecycle === "starting" || node.lifecycle === "not-ready"
                ? "info"
                : "working";
        const actKey = `${activityText}|${tone}`;
        if (vv.lastActivityKey !== actKey) {
          vv.lastActivityKey = actKey;
          drawVmActivityTag(vv.activityTexture, activityText, tone);
        }
      } else {
        vv.activityMesh.visible = false;
      }
    }
  }

  function updatePendingVisuals(snapshot: ClusterSnapshot): void {
    const useCapacityTray = hasCapacityData(snapshot) && currentLayout !== null;
    pendingGroup.visible = !useCapacityTray;

    if (useCapacityTray) {
      return;
    }

    const pendingPods = snapshot.pods.filter(
      (p) => p.nodeId === null || p.phase === "pending",
    );
    const pendingCount = pendingPods.length;
    const reason = pendingPods.find((p) => p.reason?.trim())?.reason?.trim();
    const unitLabel = snapshot.vocabulary.workloadInstance;
    const pendingKey = `${pendingCount}|${reason ?? ""}|${unitLabel ?? ""}`;
    if (pendingKey !== lastPendingKey || pendingCount !== lastPendingCount) {
      lastPendingKey = pendingKey;
      lastPendingCount = pendingCount;
      drawPendingSign(pendingSignTex, pendingCount, reason, unitLabel);
    }
    pendingRimMat.color.set(
      reason
        ? STATUS_COLORS.failed
        : pendingCount > 0
          ? STATUS_COLORS.cordoned
          : "#334155",
    );
  }

  function ensurePodCapacity(needed: number): void {
    if (needed <= podCapacity) return;
    const nextCapacity = Math.max(needed * 2, podCapacity * 2);
    scene.remove(
      podInstancedMesh,
      unreachablePodMesh,
      terminatingPodMesh,
      terminatingCageMesh,
      frozenPodMesh,
      frozenCageMesh,
      suspectPodMesh,
      suspectCageMesh,
      crashedPodMesh,
      crashedCageMesh,
      podGuaranteedMesh,
      podBurstableMesh,
      podBestEffortMesh,
      priorityChevron1Mesh,
      priorityChevron2Mesh,
    );
    podInstancedMesh.dispose();
    unreachablePodMesh.dispose();
    terminatingPodMesh.dispose();
    terminatingCageMesh.dispose();
    frozenPodMesh.dispose();
    frozenCageMesh.dispose();
    suspectPodMesh.dispose();
    suspectCageMesh.dispose();
    crashedPodMesh.dispose();
    crashedCageMesh.dispose();
    podGuaranteedMesh.dispose();
    podBurstableMesh.dispose();
    podBestEffortMesh.dispose();
    priorityChevron1Mesh.dispose();
    priorityChevron2Mesh.dispose();
    podCapacity = nextCapacity;
    podInstancedMesh = createPodInstancedMesh(podGeo, podMat, podCapacity);
    unreachablePodMesh = createPodInstancedMesh(podGeo, unreachablePodMat, podCapacity);
    unreachablePodMesh.renderOrder = 8;
    terminatingPodMesh = createPodInstancedMesh(podGeo, terminatingPodMat, podCapacity);
    terminatingPodMesh.renderOrder = 9;
    terminatingCageMesh = createPodInstancedMesh(
      terminatingCageGeo,
      terminatingCageMat,
      podCapacity,
    );
    terminatingCageMesh.renderOrder = 10;
    frozenPodMesh = createPodInstancedMesh(podGeo, frozenPodMat, podCapacity);
    frozenPodMesh.renderOrder = 8;
    frozenCageMesh = createPodInstancedMesh(
      terminatingCageGeo,
      frozenCageMat,
      podCapacity,
    );
    frozenCageMesh.renderOrder = 10;
    suspectPodMesh = createPodInstancedMesh(podGeo, suspectPodMat, podCapacity);
    suspectPodMesh.renderOrder = 9;
    suspectCageMesh = createPodInstancedMesh(
      terminatingCageGeo,
      suspectCageMat,
      podCapacity,
    );
    suspectCageMesh.renderOrder = 10;
    crashedPodMesh = createPodInstancedMesh(podGeo, crashedPodMat, podCapacity);
    crashedPodMesh.renderOrder = 9;
    crashedCageMesh = createPodInstancedMesh(
      terminatingCageGeo,
      crashedCageMat,
      podCapacity,
    );
    crashedCageMesh.renderOrder = 11;
    podGuaranteedMesh = createPodInstancedMesh(podGeo, podGuaranteedMat, podCapacity);
    podBurstableMesh = createPodInstancedMesh(podGeo, podBurstableMat, podCapacity);
    podBestEffortMesh = createPodInstancedMesh(podGeo, podBestEffortMat, podCapacity);
    priorityChevron1Mesh = createPodInstancedMesh(
      priorityChevronGeo,
      priorityChevron1Mat,
      podCapacity,
    );
    priorityChevron1Mesh.renderOrder = 14;
    priorityChevron2Mesh = createPodInstancedMesh(
      priorityChevronGeo,
      priorityChevron2Mat,
      podCapacity,
    );
    priorityChevron2Mesh.renderOrder = 14;
    scene.add(
      podInstancedMesh,
      unreachablePodMesh,
      terminatingPodMesh,
      terminatingCageMesh,
      frozenPodMesh,
      frozenCageMesh,
      suspectPodMesh,
      suspectCageMesh,
      crashedPodMesh,
      crashedCageMesh,
      podGuaranteedMesh,
      podBurstableMesh,
      podBestEffortMesh,
      priorityChevron1Mesh,
      priorityChevron2Mesh,
    );
  }

  const dummyObj = new THREE.Object3D();
  const tempColor = new THREE.Color();
  const tempStorageColor = new THREE.Color();
  const tempStorageColor2 = new THREE.Color();
  const tempArcVec = new THREE.Vector3();
  const tempArcNextVec = new THREE.Vector3();
  const tempArcDir = new THREE.Vector3();
  const tempArcMid = new THREE.Vector3();
  const tempArcQuat = new THREE.Quaternion();
  const tempMatrix = new THREE.Matrix4();
  const tempScaleVec = new THREE.Vector3();

  function renderPodsAndArcs(
    pods: readonly RenderedPodInstance[],
    flightArcs: readonly ActiveFlightArc[],
  ): void {
    ensurePodCapacity(pods.length);

    const evacPods: RenderedPodInstance[] = [];
    let normalIdx = 0;
    let guaranteedIdx = 0;
    let burstableIdx = 0;
    let bestEffortIdx = 0;
    let chevron1Idx = 0;
    let chevron2Idx = 0;
    let unreachableIdx = 0;
    let terminatingIdx = 0;
    let frozenIdx = 0;
    let suspectIdx = 0;
    let crashedIdx = 0;
    const realTime = anim.getRealTime();
    const termPulse = 0.5 + 0.5 * Math.sin(realTime * 5.2);
    const frostShimmer = 0.5 + 0.5 * Math.sin(realTime * 2.2);
    const suspectPulse = 0.5 + 0.5 * Math.sin(realTime * 3.6);
    const crashPulse = 0.5 + 0.5 * Math.sin(realTime * 7.2);
    const useQos = hasQosData(currentSnapshot);
    const useCapacityMode = hasCapacityData(currentSnapshot);
    const wlById = useCapacityMode && currentSnapshot
      ? new Map(currentSnapshot.workloads.map((w) => [w.id, w]))
      : null;

    for (let i = 0; i < pods.length; i++) {
      const pod = pods[i]!;
      dummyObj.position.copy(pod.position);
      dummyObj.scale.setScalar(pod.scale);
      if (pod.inFlight) {
        dummyObj.rotation.set(0.25, realTime * 2.2, 0.15);
      } else {
        dummyObj.rotation.set(0, 0, 0);
      }
      dummyObj.updateMatrix();

      if (!pod.inFlight && pod.suspect) {
        // Hollow ghostly dimmed marker on a dead cell while replacements arc away
        suspectPodMesh.setMatrixAt(suspectIdx, dummyObj.matrix);
        tempColor.set(pod.colorHex).lerp(tempStorageColor2.set(SELF_HEAL_COLORS.suspectTint), 0.58);
        suspectPodMesh.setColorAt(suspectIdx, tempColor);

        dummyObj.scale.setScalar(pod.scale * (1.02 + 0.05 * suspectPulse));
        dummyObj.updateMatrix();
        suspectCageMesh.setMatrixAt(suspectIdx, dummyObj.matrix);
        tempColor
          .set(SELF_HEAL_COLORS.suspectCage)
          .lerp(tempStorageColor2.set("#e2e8f0"), 0.45 * suspectPulse);
        suspectCageMesh.setColorAt(suspectIdx, tempColor);
        suspectIdx++;
        continue;
      }

      if (!pod.inFlight && pod.crashed) {
        // Crashed / OOM-killed app instance: crimson X tile with pulsing red warning cage
        const oomFlash = useCapacityMode
          ? capacityTracker.getOomFlashStrength(pod.podId)
          : 0;
        const rapidRedFlash =
          oomFlash > 0 ? 0.5 + 0.5 * Math.sin(realTime * 28) : 0;
        crashedPodMesh.setMatrixAt(crashedIdx, dummyObj.matrix);
        tempColor
          .set(oomFlash > 0 ? "#ff3b3b" : "#ffffff")
          .lerp(
            tempStorageColor2.set("#fecaca"),
            oomFlash > 0 ? 0.35 + 0.55 * rapidRedFlash : 0.25 * crashPulse,
          );
        crashedPodMesh.setColorAt(crashedIdx, tempColor);

        dummyObj.scale.setScalar(
          pod.scale * (1.06 + 0.10 * crashPulse + oomFlash * 0.14),
        );
        dummyObj.updateMatrix();
        crashedCageMesh.setMatrixAt(crashedIdx, dummyObj.matrix);
        tempColor
          .set(SELF_HEAL_COLORS.crashedCage)
          .lerp(
            tempStorageColor2.set(oomFlash > 0 ? "#ffffff" : "#fef08a"),
            oomFlash > 0 ? 0.45 + 0.45 * rapidRedFlash : 0.35 * crashPulse,
          );
        crashedCageMesh.setColorAt(crashedIdx, tempColor);
        crashedIdx++;
        continue;
      }

      if (!pod.inFlight && pod.terminating) {
        // Fading outline + ghost cube staying on the cut-off node until it returns
        terminatingPodMesh.setMatrixAt(terminatingIdx, dummyObj.matrix);
        tempColor.set(pod.colorHex).lerp(new THREE.Color("#94a3b8"), 0.45);
        terminatingPodMesh.setColorAt(terminatingIdx, tempColor);

        dummyObj.scale.setScalar(pod.scale * (0.98 + 0.06 * termPulse));
        dummyObj.updateMatrix();
        terminatingCageMesh.setMatrixAt(terminatingIdx, dummyObj.matrix);
        tempColor
          .set(pod.colorHex)
          .lerp(new THREE.Color("#fecaca"), 0.35 + 0.3 * termPulse);
        terminatingCageMesh.setColorAt(terminatingIdx, tempColor);
        terminatingIdx++;
        continue;
      }

      if (!pod.inFlight && pod.unreachable) {
        // Hatched ghosted cube with "?" marker (still running on cut-off server, unreachable)
        unreachablePodMesh.setMatrixAt(unreachableIdx, dummyObj.matrix);
        tempColor.set(pod.colorHex).lerp(new THREE.Color("#cbd5e1"), 0.36);
        unreachablePodMesh.setColorAt(unreachableIdx, tempColor);
        unreachableIdx++;
        continue;
      }

      if (!pod.inFlight && pod.storageBlocked) {
        // Frosted paused cube with icy crystal cage (seated on shelf, I/O blocked)
        frozenPodMesh.setMatrixAt(frozenIdx, dummyObj.matrix);
        tempColor.set(pod.colorHex).lerp(tempStorageColor2.set(STORAGE_COLORS.frozenTint), 0.62);
        frozenPodMesh.setColorAt(frozenIdx, tempColor);

        dummyObj.scale.setScalar(pod.scale * 1.04);
        dummyObj.updateMatrix();
        frozenCageMesh.setMatrixAt(frozenIdx, dummyObj.matrix);
        tempColor
          .set(STORAGE_COLORS.frozenBorder)
          .lerp(tempStorageColor2.set("#e0f2fe"), 0.35 + 0.35 * frostShimmer);
        frozenCageMesh.setColorAt(frozenIdx, tempColor);
        frozenIdx++;
        continue;
      }

      tempColor.set(pod.colorHex);
      if (pod.evacuating) {
        const pulse = 0.5 + 0.5 * Math.sin(realTime * 8.5);
        tempColor.lerp(new THREE.Color("#ffffff"), 0.25 + 0.35 * pulse);
        evacPods.push(pod);
      } else if (pod.highlighted) {
        tempColor.lerp(new THREE.Color("#ffffff"), 0.25);
      }

      const wlRes = wlById?.get(pod.workloadId)?.resources;
      if (useQos && wlRes?.qosClass) {
        if (wlRes.qosClass === "Guaranteed") {
          podGuaranteedMesh.setMatrixAt(guaranteedIdx, dummyObj.matrix);
          podGuaranteedMesh.setColorAt(guaranteedIdx, tempColor);
          guaranteedIdx++;
        } else if (wlRes.qosClass === "Burstable") {
          podBurstableMesh.setMatrixAt(burstableIdx, dummyObj.matrix);
          podBurstableMesh.setColorAt(burstableIdx, tempColor);
          burstableIdx++;
        } else {
          podBestEffortMesh.setMatrixAt(bestEffortIdx, dummyObj.matrix);
          podBestEffortMesh.setColorAt(bestEffortIdx, tempColor);
          bestEffortIdx++;
        }
      } else {
        podInstancedMesh.setMatrixAt(normalIdx, dummyObj.matrix);
        podInstancedMesh.setColorAt(normalIdx, tempColor);
        normalIdx++;
      }

      // Priority chevron badge (▲ / ▲▲) floating cleanly on top-front face of high-priority Pod tiles
      if (wlRes) {
        const pTier = classifyPriorityTier(wlRes.priority);
        if (pTier !== "none") {
          dummyObj.position.set(
            pod.position.x,
            pod.position.y + POD_SIZE * pod.scale * 0.44,
            pod.position.z + POD_SIZE * pod.scale * 0.54,
          );
          dummyObj.rotation.set(0, 0, 0);
          dummyObj.scale.setScalar(pod.scale);
          dummyObj.updateMatrix();
          if (pTier === "critical") {
            priorityChevron2Mesh.setMatrixAt(chevron2Idx, dummyObj.matrix);
            priorityChevron2Mesh.setColorAt(chevron2Idx, tempStorageColor2.set("#ffffff"));
            chevron2Idx++;
          } else {
            priorityChevron1Mesh.setMatrixAt(chevron1Idx, dummyObj.matrix);
            priorityChevron1Mesh.setColorAt(chevron1Idx, tempStorageColor2.set("#ffffff"));
            chevron1Idx++;
          }
        }
      }
    }
    podInstancedMesh.count = normalIdx;
    podInstancedMesh.instanceMatrix.needsUpdate = true;
    if (podInstancedMesh.instanceColor) {
      podInstancedMesh.instanceColor.needsUpdate = true;
    }

    podGuaranteedMesh.count = guaranteedIdx;
    if (guaranteedIdx > 0) {
      podGuaranteedMesh.instanceMatrix.needsUpdate = true;
      if (podGuaranteedMesh.instanceColor) {
        podGuaranteedMesh.instanceColor.needsUpdate = true;
      }
    }
    podBurstableMesh.count = burstableIdx;
    if (burstableIdx > 0) {
      podBurstableMesh.instanceMatrix.needsUpdate = true;
      if (podBurstableMesh.instanceColor) {
        podBurstableMesh.instanceColor.needsUpdate = true;
      }
    }
    podBestEffortMesh.count = bestEffortIdx;
    if (bestEffortIdx > 0) {
      podBestEffortMesh.instanceMatrix.needsUpdate = true;
      if (podBestEffortMesh.instanceColor) {
        podBestEffortMesh.instanceColor.needsUpdate = true;
      }
    }
    priorityChevron1Mesh.count = chevron1Idx;
    if (chevron1Idx > 0) {
      priorityChevron1Mesh.instanceMatrix.needsUpdate = true;
      if (priorityChevron1Mesh.instanceColor) {
        priorityChevron1Mesh.instanceColor.needsUpdate = true;
      }
    }
    priorityChevron2Mesh.count = chevron2Idx;
    if (chevron2Idx > 0) {
      priorityChevron2Mesh.instanceMatrix.needsUpdate = true;
      if (priorityChevron2Mesh.instanceColor) {
        priorityChevron2Mesh.instanceColor.needsUpdate = true;
      }
    }

    unreachablePodMesh.count = unreachableIdx;
    if (unreachableIdx > 0) {
      unreachablePodMesh.instanceMatrix.needsUpdate = true;
      if (unreachablePodMesh.instanceColor) {
        unreachablePodMesh.instanceColor.needsUpdate = true;
      }
    }

    terminatingPodMesh.count = terminatingIdx;
    terminatingCageMesh.count = terminatingIdx;
    if (terminatingIdx > 0) {
      terminatingPodMesh.instanceMatrix.needsUpdate = true;
      terminatingCageMesh.instanceMatrix.needsUpdate = true;
      if (terminatingPodMesh.instanceColor) {
        terminatingPodMesh.instanceColor.needsUpdate = true;
      }
      if (terminatingCageMesh.instanceColor) {
        terminatingCageMesh.instanceColor.needsUpdate = true;
      }
      terminatingPodMat.opacity = 0.14 + 0.16 * termPulse;
      terminatingCageMat.opacity = 0.42 + 0.42 * termPulse;
    }

    frozenPodMesh.count = frozenIdx;
    frozenCageMesh.count = frozenIdx;
    if (frozenIdx > 0) {
      frozenPodMesh.instanceMatrix.needsUpdate = true;
      frozenCageMesh.instanceMatrix.needsUpdate = true;
      if (frozenPodMesh.instanceColor) {
        frozenPodMesh.instanceColor.needsUpdate = true;
      }
      if (frozenCageMesh.instanceColor) {
        frozenCageMesh.instanceColor.needsUpdate = true;
      }
    }

    suspectPodMesh.count = suspectIdx;
    suspectCageMesh.count = suspectIdx;
    if (suspectIdx > 0) {
      suspectPodMesh.instanceMatrix.needsUpdate = true;
      suspectCageMesh.instanceMatrix.needsUpdate = true;
      if (suspectPodMesh.instanceColor) {
        suspectPodMesh.instanceColor.needsUpdate = true;
      }
      if (suspectCageMesh.instanceColor) {
        suspectCageMesh.instanceColor.needsUpdate = true;
      }
      suspectPodMat.opacity = 0.18 + 0.12 * suspectPulse;
      suspectCageMat.opacity = 0.52 + 0.34 * suspectPulse;
    }

    crashedPodMesh.count = crashedIdx;
    crashedCageMesh.count = crashedIdx;
    if (crashedIdx > 0) {
      crashedPodMesh.instanceMatrix.needsUpdate = true;
      crashedCageMesh.instanceMatrix.needsUpdate = true;
      if (crashedPodMesh.instanceColor) {
        crashedPodMesh.instanceColor.needsUpdate = true;
      }
      if (crashedCageMesh.instanceColor) {
        crashedCageMesh.instanceColor.needsUpdate = true;
      }
    }

    // Thick 3D pulsing outline cages around "evacuating" pods until removed
    const evacCount = Math.min(EVAC_OUTLINE_POOL_SIZE, evacPods.length);
    const evacPulse = 0.5 + 0.5 * Math.sin(anim.getRealTime() * 8.5);
    evacCageMesh.count = evacCount;
    for (let i = 0; i < evacCount; i++) {
      const pod = evacPods[i]!;
      dummyObj.position.copy(pod.position);
      dummyObj.rotation.set(0, 0, 0);
      dummyObj.scale.setScalar(pod.scale * (1.02 + evacPulse * 0.14));
      dummyObj.updateMatrix();
      evacCageMesh.setMatrixAt(i, dummyObj.matrix);
      tempColor
        .set(STATUS_COLORS.cordoned)
        .lerp(new THREE.Color("#ffffff"), 0.3 + 0.7 * evacPulse);
      evacCageMesh.setColorAt(i, tempColor);
    }
    if (evacCount > 0) {
      evacCageMesh.instanceMatrix.needsUpdate = true;
      if (evacCageMesh.instanceColor) {
        evacCageMesh.instanceColor.needsUpdate = true;
      }
    }

    // Thick 3D cylindrical flight arcs + bright head markers
    const activeCount = Math.min(FLIGHT_ARC_POOL_SIZE, flightArcs.length);
    let segIdx = 0;
    let headIdx = 0;
    for (let i = 0; i < activeCount; i++) {
      const arc = flightArcs[i]!;
      const fade = arc.fadeOut ? clamp(1 - arc.progress, 0.08, 1) : 1;
      const baseRadius = FLIGHT_ARC_RADIUS * fade;
      const arcEnd = Math.max(0.08, arc.progress);

      for (let sIdx = 0; sIdx < FLIGHT_ARC_SEGMENTS; sIdx++) {
        const t0 = (sIdx / FLIGHT_ARC_SEGMENTS) * arcEnd;
        const t1 = ((sIdx + 1) / FLIGHT_ARC_SEGMENTS) * arcEnd;
        evaluateFlightArc(arc.from, arc.to, t0, tempArcVec);
        evaluateFlightArc(arc.from, arc.to, t1, tempArcNextVec);
        tempArcDir.subVectors(tempArcNextVec, tempArcVec);
        const segLen = tempArcDir.length();
        if (segLen < 1e-4) continue;

        tempArcMid.addVectors(tempArcVec, tempArcNextVec).multiplyScalar(0.5);
        tempArcDir.divideScalar(segLen);
        tempArcQuat.setFromUnitVectors(UP_AXIS, tempArcDir);
        const taper = 0.65 + 0.45 * ((sIdx + 1) / FLIGHT_ARC_SEGMENTS);
        const r = baseRadius * taper;
        tempScaleVec.set(r, segLen + r * 0.55, r);
        tempMatrix.compose(tempArcMid, tempArcQuat, tempScaleVec);
        flightArcSegmentMesh.setMatrixAt(segIdx, tempMatrix);

        tempColor.set(arc.colorHex);
        if (arc.fadeOut) {
          tempColor.lerp(new THREE.Color("#1e293b"), 1 - fade);
        } else {
          tempColor.lerp(new THREE.Color("#ffffff"), 0.16 * taper);
        }
        flightArcSegmentMesh.setColorAt(segIdx, tempColor);
        segIdx++;
      }

      if (!arc.fadeOut) {
        evaluateFlightArc(arc.from, arc.to, arcEnd, tempArcNextVec);
        dummyObj.position.copy(tempArcNextVec);
        dummyObj.rotation.set(0, 0, 0);
        dummyObj.scale.setScalar(baseRadius * 1.45);
        dummyObj.updateMatrix();
        flightHeadMesh.setMatrixAt(headIdx, dummyObj.matrix);
        tempColor.set(arc.colorHex).lerp(new THREE.Color("#ffffff"), 0.35);
        flightHeadMesh.setColorAt(headIdx, tempColor);
        headIdx++;
      }
    }

    flightArcSegmentMesh.count = segIdx;
    if (segIdx > 0) {
      flightArcSegmentMesh.instanceMatrix.needsUpdate = true;
      if (flightArcSegmentMesh.instanceColor) {
        flightArcSegmentMesh.instanceColor.needsUpdate = true;
      }
    }
    flightHeadMesh.count = headIdx;
    if (headIdx > 0) {
      flightHeadMesh.instanceMatrix.needsUpdate = true;
      if (flightHeadMesh.instanceColor) {
        flightHeadMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  function ensureTrustLinkCapacity(neededLinks: number): void {
    if (neededLinks <= trustLinkCapacity) return;
    const nextCapacity = Math.max(neededLinks * 2, trustLinkCapacity * 2);
    trustLinkGroup.remove(
      trustQuietHubMesh,
      trustActiveMesh,
      trustBrokenMesh,
      trustPulseBeadMesh,
    );
    trustQuietHubMesh.dispose();
    trustActiveMesh.dispose();
    trustBrokenMesh.dispose();
    trustPulseBeadMesh.dispose();
    trustLinkCapacity = nextCapacity;
    trustQuietHubMesh = createDynamicInstancedMesh(
      arcSegmentGeo,
      trustQuietHubMat,
      trustLinkCapacity * TRUST_LINK_SEGMENTS,
      6,
    );
    trustActiveMesh = createDynamicInstancedMesh(
      arcSegmentGeo,
      trustActiveMat,
      trustLinkCapacity * TRUST_LINK_SEGMENTS,
      10,
    );
    trustBrokenMesh = createDynamicInstancedMesh(
      arcSegmentGeo,
      trustBrokenMat,
      trustLinkCapacity * TRUST_LINK_SEGMENTS,
      14,
    );
    trustPulseBeadMesh = createDynamicInstancedMesh(
      flightHeadGeo,
      trustPulseBeadMat,
      trustLinkCapacity,
      15,
    );
    trustLinkGroup.add(
      trustQuietHubMesh,
      trustActiveMesh,
      trustBrokenMesh,
      trustPulseBeadMesh,
    );
  }

  function refreshTrustLinksCache(snapshot: ClusterSnapshot): void {
    const links = snapshot.trustLinks;
    if (!links || links.length === 0 || !currentLayout) {
      if (resolvedTrustLinksCache.length > 0 || lastTrustLinksKey !== "") {
        resolvedTrustLinksCache = [];
        trustReasonLabelsCache = [];
        lastTrustLinksKey = "";
      }
      trustLinkGroup.visible = false;
      trustQuietHubMesh.count = 0;
      trustActiveMesh.count = 0;
      trustBrokenMesh.count = 0;
      trustPulseBeadMesh.count = 0;
      for (const slot of trustReasonLabelPool) {
        slot.sprite.visible = false;
      }
      return;
    }

    const key = `${currentTopologyKey}|${currentVmTopologyKey}|${links
      .map((l) => `${l.id}:${l.fromNodeId}>${l.toNodeId}:${l.status}:${l.reason ?? ""}`)
      .join(";")}`;
    if (key === lastTrustLinksKey) {
      return;
    }
    lastTrustLinksKey = key;
    resolvedTrustLinksCache = computeTrustLinkGeometries(
      links,
      currentLayout,
      currentVmLayout,
    );
    trustReasonLabelsCache = computeTrustLinkReasonLabels(resolvedTrustLinksCache);
    ensureTrustLinkCapacity(resolvedTrustLinksCache.length);
  }

  const tempTrustColor = new THREE.Color();
  const tempHighlightColor = new THREE.Color();

  function renderTrustLinks(): void {
    if (resolvedTrustLinksCache.length === 0) {
      trustLinkGroup.visible = false;
      return;
    }
    trustLinkGroup.visible = true;

    const realTime = anim.getRealTime();
    const brokenPulse = 0.5 + 0.5 * Math.sin(realTime * 7.2);
    const transPulse = 0.5 + 0.5 * Math.sin(realTime * 4.8);
    // Keep pulse bead motion smoothly bounded in real time across 1x-300x speeds
    const beadCycleHz = clamp(0.45 + 0.14 * Math.log10(Math.max(1, playbackSpeed)), 0.45, 0.85);

    let quietSegIdx = 0;
    let activeSegIdx = 0;
    let brokenSegIdx = 0;
    let beadIdx = 0;

    for (let i = 0; i < resolvedTrustLinksCache.length; i++) {
      const rl = resolvedTrustLinksCache[i]!;
      const visual = anim.getTrustLinkVisualState(
        rl.link.id,
        rl.baseColorHex,
        tempTrustColor,
      );

      let radius = rl.baseRadius * visual.radiusScale;
      if (rl.link.status === "broken") {
        radius *= 0.94 + 0.24 * brokenPulse;
        tempHighlightColor.set("#fecaca");
        tempTrustColor.lerp(tempHighlightColor, 0.18 * brokenPulse);
      } else if (rl.link.status === "transition") {
        radius *= 0.96 + 0.14 * transPulse;
        tempHighlightColor.set("#fef08a");
        tempTrustColor.lerp(tempHighlightColor, 0.15 * transPulse);
      }

      const targetMesh =
        rl.layer === "broken"
          ? trustBrokenMesh
          : rl.layer === "active"
            ? trustActiveMesh
            : trustQuietHubMesh;

      for (let sIdx = 0; sIdx < TRUST_LINK_SEGMENTS; sIdx++) {
        const t0 = sIdx / TRUST_LINK_SEGMENTS;
        const t1 = (sIdx + 1) / TRUST_LINK_SEGMENTS;
        evaluateCubicBezier(rl.p0, rl.p1, rl.p2, rl.p3, t0, tempArcVec);
        evaluateCubicBezier(rl.p0, rl.p1, rl.p2, rl.p3, t1, tempArcNextVec);
        tempArcDir.subVectors(tempArcNextVec, tempArcVec);
        const segLen = tempArcDir.length();
        if (segLen < 1e-4) continue;

        tempArcMid.addVectors(tempArcVec, tempArcNextVec).multiplyScalar(0.5);
        tempArcDir.divideScalar(segLen);
        tempArcQuat.setFromUnitVectors(UP_AXIS, tempArcDir);
        tempScaleVec.set(radius, segLen + radius * 0.4, radius);
        tempMatrix.compose(tempArcMid, tempArcQuat, tempScaleVec);

        let writeIdx: number;
        if (rl.layer === "broken") {
          writeIdx = brokenSegIdx++;
        } else if (rl.layer === "active") {
          writeIdx = activeSegIdx++;
        } else {
          writeIdx = quietSegIdx++;
        }
        targetMesh.setMatrixAt(writeIdx, tempMatrix);
        targetMesh.setColorAt(writeIdx, tempTrustColor);
      }

      // Animated pulse beads for transitioning links, broken link midpoint beacons,
      // and subtle flow dots on active peer links.
      if (beadIdx < trustLinkCapacity) {
        if (rl.link.status === "broken") {
          dummyObj.position.copy(rl.midpoint);
          dummyObj.rotation.set(0, 0, 0);
          dummyObj.scale.setScalar(radius * (2.0 + 0.7 * brokenPulse));
          dummyObj.updateMatrix();
          trustPulseBeadMesh.setMatrixAt(beadIdx, dummyObj.matrix);
          tempHighlightColor.set("#ffffff");
          tempTrustColor.lerp(tempHighlightColor, 0.28 + 0.32 * brokenPulse);
          trustPulseBeadMesh.setColorAt(beadIdx, tempTrustColor);
          beadIdx++;
        } else if (rl.link.status === "transition") {
          const tBead = (realTime * beadCycleHz + i * 0.13) % 1;
          evaluateCubicBezier(rl.p0, rl.p1, rl.p2, rl.p3, tBead, tempArcVec);
          dummyObj.position.copy(tempArcVec);
          dummyObj.rotation.set(0, 0, 0);
          dummyObj.scale.setScalar(radius * 2.1);
          dummyObj.updateMatrix();
          trustPulseBeadMesh.setMatrixAt(beadIdx, dummyObj.matrix);
          tempHighlightColor.set("#fef9c3");
          trustPulseBeadMesh.setColorAt(beadIdx, tempHighlightColor);
          beadIdx++;
        } else if (rl.kind === "peer") {
          const tBead = (realTime * (beadCycleHz * 0.65) + i * 0.21) % 1;
          evaluateCubicBezier(rl.p0, rl.p1, rl.p2, rl.p3, tBead, tempArcVec);
          dummyObj.position.copy(tempArcVec);
          dummyObj.rotation.set(0, 0, 0);
          dummyObj.scale.setScalar(radius * 1.75);
          dummyObj.updateMatrix();
          trustPulseBeadMesh.setMatrixAt(beadIdx, dummyObj.matrix);
          tempHighlightColor.set("#a7f3d0");
          trustPulseBeadMesh.setColorAt(beadIdx, tempHighlightColor);
          beadIdx++;
        }
      }
    }

    trustQuietHubMesh.count = quietSegIdx;
    if (quietSegIdx > 0) {
      trustQuietHubMesh.instanceMatrix.needsUpdate = true;
      if (trustQuietHubMesh.instanceColor) {
        trustQuietHubMesh.instanceColor.needsUpdate = true;
      }
    }

    trustActiveMesh.count = activeSegIdx;
    if (activeSegIdx > 0) {
      trustActiveMesh.instanceMatrix.needsUpdate = true;
      if (trustActiveMesh.instanceColor) {
        trustActiveMesh.instanceColor.needsUpdate = true;
      }
    }

    trustBrokenMesh.count = brokenSegIdx;
    if (brokenSegIdx > 0) {
      trustBrokenMesh.instanceMatrix.needsUpdate = true;
      if (trustBrokenMesh.instanceColor) {
        trustBrokenMesh.instanceColor.needsUpdate = true;
      }
    }

    trustPulseBeadMesh.count = beadIdx;
    if (beadIdx > 0) {
      trustPulseBeadMesh.instanceMatrix.needsUpdate = true;
      if (trustPulseBeadMesh.instanceColor) {
        trustPulseBeadMesh.instanceColor.needsUpdate = true;
      }
    }

    // Floating deduplicated reason labels for broken / transitioning links
    const labelCount = Math.min(
      trustReasonLabelPool.length,
      trustReasonLabelsCache.length,
    );
    for (let i = 0; i < trustReasonLabelPool.length; i++) {
      const slot = trustReasonLabelPool[i]!;
      if (i < labelCount) {
        const lbl = trustReasonLabelsCache[i]!;
        if (!slot.texture) {
          slot.texture = createTrustLinkReasonTexture(anisotropy);
          slot.mat.map = slot.texture.texture;
          slot.mat.needsUpdate = true;
        }
        const key = `${lbl.key}|${lbl.count}|${lbl.linkLabel ?? ""}|${lbl.text}`;
        if (slot.lastKey !== key) {
          slot.lastKey = key;
          drawTrustLinkReasonLabel(slot.texture, lbl);
        }
        slot.sprite.visible = true;
        const bob = Math.sin(realTime * 4.2 + i * 1.1) * 0.025;
        slot.sprite.position.set(
          lbl.position.x,
          lbl.position.y + bob,
          lbl.position.z,
        );
      } else {
        slot.sprite.visible = false;
      }
    }
  }

  function renderDissolveEffects(
    dissolvingPods: readonly RenderedDissolvingPod[],
    dissolvingLabels: readonly RenderedDissolvingLabel[],
  ): void {
    const podCount = Math.min(dissolvePodPool.length, dissolvingPods.length);
    for (let i = 0; i < dissolvePodPool.length; i++) {
      const slot = dissolvePodPool[i]!;
      if (i < podCount) {
        const dp = dissolvingPods[i]!;
        slot.group.visible = true;
        slot.group.position.copy(dp.position);
        slot.group.scale.setScalar(dp.scale);
        slot.group.rotation.set(
          dp.progress * 0.7,
          anim.getRealTime() * 2.4 + i * 0.6,
          dp.progress * 0.45,
        );
        slot.cubeMat.color
          .set(dp.colorHex)
          .lerp(new THREE.Color("#e9d5ff"), clamp(dp.progress * 0.65, 0, 1));
        slot.cubeMat.opacity = dp.opacity;
        slot.wireMat.opacity = dp.opacity * 0.92;
      } else {
        slot.group.visible = false;
      }
    }

    const labelCount = Math.min(dissolveLabelPool.length, dissolvingLabels.length);
    for (let i = 0; i < dissolveLabelPool.length; i++) {
      const slot = dissolveLabelPool[i]!;
      if (i < labelCount) {
        const lbl = dissolvingLabels[i]!;
        slot.sprite.visible = true;
        slot.sprite.position.copy(lbl.position);
        slot.mat.opacity = lbl.opacity;
        const key = `${lbl.workloadName}|${lbl.colorHex}|${lbl.labelText}`;
        if (slot.lastKey !== key) {
          slot.lastKey = key;
          drawDissolveLabel(slot.texture, lbl.workloadName, lbl.colorHex, lbl.labelText);
        }
      } else {
        slot.sprite.visible = false;
      }
    }
  }

  function rebuildGuestVmShelves(shelves: readonly GuestVmShelfPlacement[]): void {
    const key = shelves
      .map((s) => `${s.serverId}:${s.centerX.toFixed(3)}:${s.trayCenterY.toFixed(3)}`)
      .join(";");
    if (key === currentGuestShelfKey) return;
    clearGuestVmShelves();
    currentGuestShelfKey = key;
    if (shelves.length === 0) return;

    const trayMat = new THREE.MeshStandardMaterial({
      color: "#111b2a",
      roughness: 0.56,
      metalness: 0.34,
    });
    const edgeMat = new THREE.MeshBasicMaterial({ color: "#334e6e" });
    const bracketMat = new THREE.MeshStandardMaterial({
      color: "#1e293b",
      roughness: 0.55,
      metalness: 0.42,
    });
    disposableGuestShelfObjects.push(trayMat, edgeMat, bracketMat);

    for (const shelf of shelves) {
      const trayGeo = new THREE.BoxGeometry(
        shelf.width,
        GUEST_VM_SHELF_THICKNESS,
        shelf.depth,
      );
      const tray = new THREE.Mesh(trayGeo, trayMat);
      tray.position.set(shelf.centerX, shelf.trayCenterY, shelf.trayCenterZ);
      tray.receiveShadow = true;
      guestVmShelfGroup.add(tray);
      disposableGuestShelfObjects.push(trayGeo);

      const edgeGeo = new THREE.BoxGeometry(shelf.width, 0.01, 0.014);
      const edge = new THREE.Mesh(edgeGeo, edgeMat);
      edge.position.set(
        shelf.centerX,
        shelf.trayCenterY + 0.002,
        shelf.trayCenterZ + shelf.depth * 0.5 + 0.004,
      );
      guestVmShelfGroup.add(edge);
      disposableGuestShelfObjects.push(edgeGeo);

      const armDepth = Math.max(0.24, shelf.trayCenterZ - SERVER_FRONT_Z);
      const armGeo = new THREE.BoxGeometry(0.026, 0.022, armDepth);
      disposableGuestShelfObjects.push(armGeo);
      for (const side of [-1, 1]) {
        const arm = new THREE.Mesh(armGeo, bracketMat);
        arm.position.set(
          shelf.centerX + side * (shelf.width * 0.45),
          shelf.trayCenterY - 0.008,
          SERVER_FRONT_Z + armDepth * 0.5,
        );
        guestVmShelfGroup.add(arm);
      }
    }
  }

  function getOrCreateGuestVmTileMesh(tileKey: string): GuestVmTileMesh {
    const existing = guestVmTileMeshes.get(tileKey);
    if (existing) return existing;

    const group = new THREE.Group();

    const frameMat = new THREE.MeshBasicMaterial({
      color: VIRT_COLORS.launcherBorder,
      transparent: true,
      opacity: 0.35,
      wireframe: true,
    });
    const frameMesh = new THREE.Mesh(guestVmUnitBoxGeo, frameMat);
    group.add(frameMesh);

    const bodyMat = new THREE.MeshStandardMaterial({
      color: "#152033",
      roughness: 0.46,
      metalness: 0.25,
      transparent: true,
      opacity: 1,
    });
    const bodyMesh = new THREE.Mesh(guestVmUnitBoxGeo, bodyMat);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    group.add(bodyMesh);

    const plateTexture = createGuestVmTileTexture(anisotropy);
    const plateMat = new THREE.MeshBasicMaterial({
      map: plateTexture.texture,
      transparent: true,
      opacity: 1,
    });
    const plateMesh = new THREE.Mesh(guestVmUnitPlaneGeo, plateMat);
    plateMesh.renderOrder = 10;
    group.add(plateMesh);

    const bootSpinnerMat = new THREE.MeshBasicMaterial({
      color: "#93c5fd",
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
    });
    const bootSpinnerMesh = new THREE.Mesh(guestVmSpinnerGeo, bootSpinnerMat);
    bootSpinnerMesh.renderOrder = 14;
    bootSpinnerMesh.visible = false;
    group.add(bootSpinnerMesh);

    const outlineGroup = new THREE.Group();
    outlineGroup.visible = false;
    const outlineMats: THREE.MeshBasicMaterial[] = [];
    for (let i = 0; i < 4; i++) {
      const m = new THREE.MeshBasicMaterial({
        color: VIRT_COLORS.migrationBeam,
        transparent: true,
        opacity: 0.95,
      });
      const bar = new THREE.Mesh(guestVmUnitPlaneGeo, m);
      bar.renderOrder = 12;
      outlineGroup.add(bar);
      outlineMats.push(m);
    }
    group.add(outlineGroup);

    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    const hitMesh = new THREE.Mesh(guestVmUnitPlaneGeo, hitMat);
    hitMesh.userData["guestVmTileKey"] = tileKey;
    group.add(hitMesh);

    guestVmTileLayer.add(group);
    const mesh: GuestVmTileMesh = {
      tileKey,
      group,
      frameMesh,
      frameMat,
      bodyMesh,
      bodyMat,
      plateMesh,
      plateMat,
      plateTexture,
      bootSpinnerMesh,
      bootSpinnerMat,
      outlineGroup,
      outlineMats,
      hitMesh,
      lastPlateKey: "",
      lastNodeId: null,
      hasPositioned: false,
    };
    disableToneMappingOnUnlit(group);
    guestVmTileMeshes.set(tileKey, mesh);
    return mesh;
  }

  function disposeGuestVmTileMesh(gm: GuestVmTileMesh): void {
    gm.frameMat.dispose();
    gm.bodyMat.dispose();
    gm.plateMat.dispose();
    gm.plateTexture.texture.dispose();
    gm.bootSpinnerMat.dispose();
    for (const m of gm.outlineMats) {
      m.dispose();
    }
    (gm.hitMesh.material as THREE.Material).dispose();
  }

  function renderMigrationBeams(beams: readonly MigrationBeamVisual[]): void {
    const beamCount = Math.min(MAX_MIGRATION_BEAMS, beams.length);
    const realTime = guestVmTracker.getRealTime();
    const beadSpeed = clamp(
      0.55 + 0.16 * Math.log10(Math.max(1, playbackSpeed)),
      0.55,
      1.05,
    );
    const pulse = 0.5 + 0.5 * Math.sin(realTime * 6.5);

    let coreIdx = 0;
    let glowIdx = 0;
    let beadIdx = 0;

    for (let i = 0; i < beamCount; i++) {
      const beam = beams[i]!;
      const isFailed = beam.phaseCategory === "failed";
      const isRunning = beam.phaseCategory === "running";

      const strength = isFailed
        ? clamp(beam.failedFade, 0, 1)
        : isRunning
          ? 1.0
          : 0.58 + 0.24 * pulse;
      const coreR =
        MIGRATION_BEAM_CORE_RADIUS * (isFailed ? 1.15 * strength : isRunning ? 1.05 : 0.72);
      const glowR =
        MIGRATION_BEAM_GLOW_RADIUS * (isFailed ? 1.3 * strength : isRunning ? 1.12 + 0.14 * pulse : 0.82);

      if (isFailed) {
        tempColor.set(VIRT_COLORS.migrationFailed).lerp(new THREE.Color("#fecaca"), 0.25 * pulse);
      } else if (isRunning) {
        tempColor.set(VIRT_COLORS.migrationBeam).lerp(new THREE.Color(beam.colorHex), 0.25);
      } else {
        tempColor.set(VIRT_COLORS.migrationPrepBeam).lerp(new THREE.Color("#e0f2fe"), 0.2 * pulse);
      }

      for (let sIdx = 0; sIdx < MIGRATION_BEAM_SEGMENTS; sIdx++) {
        const t0 = sIdx / MIGRATION_BEAM_SEGMENTS;
        const t1 = (sIdx + 1) / MIGRATION_BEAM_SEGMENTS;
        evaluateMigrationBeam(beam, t0, tempArcVec);
        evaluateMigrationBeam(beam, t1, tempArcNextVec);
        tempArcDir.subVectors(tempArcNextVec, tempArcVec);
        const segLen = tempArcDir.length();
        if (segLen < 1e-4) continue;

        tempArcMid.addVectors(tempArcVec, tempArcNextVec).multiplyScalar(0.5);
        tempArcDir.divideScalar(segLen);
        tempArcQuat.setFromUnitVectors(UP_AXIS, tempArcDir);

        tempScaleVec.set(coreR, segLen + coreR * 0.5, coreR);
        tempMatrix.compose(tempArcMid, tempArcQuat, tempScaleVec);
        migrationBeamCoreMesh.setMatrixAt(coreIdx, tempMatrix);
        migrationBeamCoreMesh.setColorAt(coreIdx, tempColor);
        coreIdx++;

        tempScaleVec.set(glowR, segLen + glowR * 0.4, glowR);
        tempMatrix.compose(tempArcMid, tempArcQuat, tempScaleVec);
        migrationBeamGlowMesh.setMatrixAt(glowIdx, tempMatrix);
        migrationBeamGlowMesh.setColorAt(glowIdx, tempColor);
        glowIdx++;
      }

      // Streaming memory-copy beads traveling from source -> target
      if (!isFailed) {
        const beadsForBeam = isRunning ? MIGRATION_BEADS_PER_BEAM : 2;
        const speedMult = isRunning ? 1.0 : 0.45;
        for (let b = 0; b < beadsForBeam && beadIdx < MAX_MIGRATION_BEAMS * MIGRATION_BEADS_PER_BEAM; b++) {
          const tBead = (realTime * beadSpeed * speedMult + b / beadsForBeam + i * 0.11) % 1;
          evaluateMigrationBeam(beam, tBead, tempArcVec);
          dummyObj.position.copy(tempArcVec);
          dummyObj.rotation.set(0, 0, 0);
          dummyObj.scale.setScalar(coreR * (isRunning ? 2.15 : 1.65));
          dummyObj.updateMatrix();
          migrationBeamBeadMesh.setMatrixAt(beadIdx, dummyObj.matrix);
          tempHighlightColor.set(isRunning ? "#ecfeff" : "#bae6fd");
          migrationBeamBeadMesh.setColorAt(beadIdx, tempHighlightColor);
          beadIdx++;
        }
      }
    }

    migrationBeamCoreMesh.count = coreIdx;
    if (coreIdx > 0) {
      migrationBeamCoreMesh.instanceMatrix.needsUpdate = true;
      if (migrationBeamCoreMesh.instanceColor) {
        migrationBeamCoreMesh.instanceColor.needsUpdate = true;
      }
    }
    migrationBeamGlowMesh.count = glowIdx;
    if (glowIdx > 0) {
      migrationBeamGlowMesh.instanceMatrix.needsUpdate = true;
      if (migrationBeamGlowMesh.instanceColor) {
        migrationBeamGlowMesh.instanceColor.needsUpdate = true;
      }
    }
    migrationBeamBeadMesh.count = beadIdx;
    if (beadIdx > 0) {
      migrationBeamBeadMesh.instanceMatrix.needsUpdate = true;
      if (migrationBeamBeadMesh.instanceColor) {
        migrationBeamBeadMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  function renderGuestVms(snapshot: ClusterSnapshot | null, dtReal: number): void {
    if (!snapshot || !currentLayout || !hasGuestVmWorkloads(snapshot)) {
      if (guestVmGroup.visible) {
        clearGuestVmLayer();
      }
      return;
    }

    const frame = guestVmTracker.buildFrame(snapshot, currentLayout);
    if (!frame.hasGuestVms) {
      if (guestVmGroup.visible) {
        clearGuestVmLayer();
      }
      return;
    }

    guestVmGroup.visible = true;
    rebuildGuestVmShelves(frame.shelves);

    const realTime = guestVmTracker.getRealTime();
    const lerpAlpha = clamp(dtReal * 14, 0, 1);
    const activeKeys = new Set<string>();
    guestVmStateByKey.clear();

    for (const tp of frame.tiles) {
      const tile = tp.tile;
      activeKeys.add(tile.tileKey);
      guestVmStateByKey.set(tile.tileKey, tile);

      const gm = getOrCreateGuestVmTileMesh(tile.tileKey);
      gm.group.visible = true;

      // Snap immediately on first appearance or cross-node switchover; smoothly glide within the same server shelf
      const sameServer = gm.hasPositioned && gm.lastNodeId === tile.nodeId;
      if (sameServer) {
        gm.group.position.lerp(tp.center, lerpAlpha);
      } else {
        gm.group.position.copy(tp.center);
        gm.hasPositioned = true;
      }
      gm.lastNodeId = tile.nodeId;

      // Subtle arrival pop or blocked-drain pulse scale
      const pulse = 0.5 + 0.5 * Math.sin(realTime * 8.5);
      const scalePop =
        1 +
        tile.arrivalFlash * 0.11 +
        (tile.blockingDrain ? 0.045 * pulse : 0) +
        (tile.failedFlash > 0.05 ? 0.05 * Math.sin(realTime * 16) : 0);
      gm.group.scale.setScalar(scalePop);

      // Update tile dimensions
      gm.frameMesh.scale.set(tp.width + 0.024, tp.height + 0.024, tp.depth * 0.86);
      gm.bodyMesh.scale.set(tp.width, tp.height, tp.depth);
      gm.plateMesh.scale.set(tp.width * 0.99, tp.height * 0.99, 1);
      gm.plateMesh.position.set(0, 0, tp.depth * 0.5 + 0.004);
      gm.hitMesh.scale.set(tp.width + 0.02, tp.height + 0.02, 1);
      gm.hitMesh.position.set(0, 0, tp.depth * 0.5 + 0.02);

      // Update outer virt-launcher frame & inner body materials
      const isAlert = tile.blockingDrain || tile.failedFlash > 0.05;
      const isTarget = tile.kind === "migration-target";
      const isStopped =
        tile.kind === "hosted" &&
        (tile.shutdownState === "stopped" || tile.shutdownState === "stopping");

      gm.frameMat.color.set(
        isAlert
          ? STATUS_COLORS.failed
          : isTarget || tile.migratingOut
            ? VIRT_COLORS.migrationBeam
            : tile.launcherOutdated
              ? VIRT_COLORS.launcherOutdatedBorder
              : VIRT_COLORS.launcherBorder,
      );
      gm.frameMat.opacity = clamp(
        (isTarget || tile.launcherOutdated || isAlert ? 0.65 : 0.34) * tile.opacity,
        0.05,
        0.95,
      );

      gm.bodyMat.opacity = tile.opacity;
      gm.plateMat.opacity = tile.opacity;
      if (isAlert) {
        gm.bodyMat.color.set("#3a1016");
        gm.bodyMat.emissive.set(STATUS_COLORS.failed);
        gm.bodyMat.emissiveIntensity = tile.blockingDrain
          ? 0.26 + 0.36 * pulse
          : 0.45 * tile.failedFlash;
      } else if (isTarget) {
        gm.bodyMat.color.set("#0d2840");
        gm.bodyMat.emissive.set(VIRT_COLORS.migrationBeam);
        gm.bodyMat.emissiveIntensity = 0.22 + 0.24 * tile.migrationProgress;
      } else if (tile.arrivalFlash > 0.05) {
        gm.bodyMat.color.set("#152033");
        gm.bodyMat.emissive.set(VIRT_COLORS.migrationSuccess);
        gm.bodyMat.emissiveIntensity = 0.42 * tile.arrivalFlash;
      } else if (isStopped) {
        gm.bodyMat.color.set("#0b0f17");
        gm.bodyMat.emissive.setHex(0x000000);
        gm.bodyMat.emissiveIntensity = 0;
      } else if (tile.migratingOut) {
        gm.bodyMat.color.set("#142438");
        gm.bodyMat.emissive.set(VIRT_COLORS.migrationBeam);
        gm.bodyMat.emissiveIntensity = 0.14 + 0.10 * pulse;
      } else {
        gm.bodyMat.color.set("#152033");
        gm.bodyMat.emissive.setHex(0x000000);
        gm.bodyMat.emissiveIntensity = 0;
      }

      // Redraw procedural canvas plate only when visual state changes
      const pctInt = Math.round(tile.migrationProgress * 100);
      const downSecInt = Math.floor(tile.downtimeSeconds);
      const failFlag = tile.failedFlash > 0.05 ? "1" : "0";
      const plateKey = [
        tile.kind,
        tile.name,
        tile.colorHex,
        tile.osBadge.label,
        tile.memoryLabel,
        tile.liveMigratable ? "M" : "L",
        tile.launcherOutdated ? "O" : "N",
        tile.queued ? "Q" : "0",
        tile.migratingOut ? "X" : "0",
        tile.migrationPhase ?? "",
        pctInt,
        tile.blockingDrain ? "B" : "0",
        tile.shutdownState,
        downSecInt,
        failFlag,
      ].join("|");

      if (gm.lastPlateKey !== plateKey) {
        gm.lastPlateKey = plateKey;
        drawGuestVmTile(gm.plateTexture, tile);
      }

      // Rotating 3D boot spinner when VM is booting after shutdown/eviction
      const showSpinner = tile.kind === "hosted" && tile.shutdownState === "booting";
      gm.bootSpinnerMesh.visible = showSpinner;
      if (showSpinner) {
        gm.bootSpinnerMesh.position.set(
          -tp.width * 0.31,
          -tp.height * 0.29,
          tp.depth * 0.5 + 0.012,
        );
        gm.bootSpinnerMesh.rotation.z = -realTime * 6.5;
      }

      // Front perimeter highlight outline for blocked/failed/migrating/arrival states
      const showOutline =
        isAlert ||
        isTarget ||
        tile.migratingOut ||
        tile.arrivalFlash > 0.05;
      gm.outlineGroup.visible = showOutline;
      if (showOutline) {
        const outW = tp.width + 0.028;
        const outH = tp.height + 0.028;
        const barT = isAlert ? 0.018 : 0.013;
        const z = tp.depth * 0.5 + 0.009;
        const bars = gm.outlineGroup.children;
        bars[0]!.position.set(0, outH * 0.5, z);
        bars[0]!.scale.set(outW, barT, 1);
        bars[1]!.position.set(0, -outH * 0.5, z);
        bars[1]!.scale.set(outW, barT, 1);
        bars[2]!.position.set(-outW * 0.5, 0, z);
        bars[2]!.scale.set(barT, outH, 1);
        bars[3]!.position.set(outW * 0.5, 0, z);
        bars[3]!.scale.set(barT, outH, 1);

        const outlineColor = isAlert
          ? new THREE.Color(STATUS_COLORS.failed).lerp(
              new THREE.Color("#fecaca"),
              0.38 * pulse,
            )
          : tile.arrivalFlash > 0.05
            ? new THREE.Color(VIRT_COLORS.migrationSuccess)
            : new THREE.Color(VIRT_COLORS.migrationBeam).lerp(
                new THREE.Color("#e0f2fe"),
                0.28 * pulse,
              );
        const outlineOpacity = isAlert
          ? tile.blockingDrain
            ? 0.72 + 0.28 * pulse
            : clamp(tile.failedFlash, 0, 1)
          : isTarget
            ? clamp(tile.opacity + 0.22, 0.4, 0.96)
            : tile.arrivalFlash > 0.05
              ? clamp(tile.arrivalFlash, 0, 1)
              : 0.72 + 0.25 * pulse;

        for (const m of gm.outlineMats) {
          m.color.copy(outlineColor);
          m.opacity = outlineOpacity;
        }
      }
    }

    // Dispose and remove stale tile meshes that are no longer in this frame
    for (const [key, gm] of [...guestVmTileMeshes]) {
      if (!activeKeys.has(key)) {
        disposeGuestVmTileMesh(gm);
        guestVmTileLayer.remove(gm.group);
        guestVmTileMeshes.delete(key);
      }
    }

    renderMigrationBeams(frame.beams);
  }

  function ensureNetworkCableCapacities(
    neededActive: number,
    neededDim: number,
    neededBeads: number,
  ): void {
    if (neededActive > networkCableActiveCapacity) {
      const next = Math.max(neededActive * 2, networkCableActiveCapacity * 2);
      networkOverlayGroup.remove(networkCableActiveMesh);
      networkCableActiveMesh.dispose();
      networkCableActiveCapacity = next;
      networkCableActiveMesh = createDynamicInstancedMesh(
        networkCableGeo,
        networkCableActiveMat,
        networkCableActiveCapacity,
        13,
      );
      networkOverlayGroup.add(networkCableActiveMesh);
    }
    if (neededDim > networkCableDimCapacity) {
      const next = Math.max(neededDim * 2, networkCableDimCapacity * 2);
      networkOverlayGroup.remove(networkCableDimMesh);
      networkCableDimMesh.dispose();
      networkCableDimCapacity = next;
      networkCableDimMesh = createDynamicInstancedMesh(
        networkCableGeo,
        networkCableDimMat,
        networkCableDimCapacity,
        11,
      );
      networkOverlayGroup.add(networkCableDimMesh);
    }
    if (neededBeads > networkBeadCapacity) {
      const next = Math.max(neededBeads * 2, networkBeadCapacity * 2);
      networkOverlayGroup.remove(networkBeadMesh);
      networkBeadMesh.dispose();
      networkBeadCapacity = next;
      networkBeadMesh = createDynamicInstancedMesh(
        networkBeadGeo,
        networkBeadMat,
        networkBeadCapacity,
        16,
      );
      networkOverlayGroup.add(networkBeadMesh);
    }
  }

  function applyNetworkDevices(snapshot: ClusterSnapshot): void {
    if (!currentLayout || networkDeviceVisuals.size === 0) return;
    const recoveryMap = networkTracker.getDeviceRecoveryMap();
    const resolved = resolveNetworkDevices(snapshot, currentLayout, recoveryMap);
    // ~4 Hz gentle port LED traffic blink cadence (low CPU, crisp visual motion)
    const blinkStep = Math.floor(networkTracker.getRealTime() * 4);

    for (const dev of resolved) {
      const dv = networkDeviceVisuals.get(dev.placement.device.id);
      if (!dv) continue;

      const progPct = Math.round(dev.progress * 100);
      const recPct = Math.round(dev.recoveryFraction * 20);
      const portSig = dev.portStates.map((s) => (s === "up" ? "1" : s === "flapping" ? "F" : "0")).join("");
      const drawKey = `${dev.status}|${dev.firmware}|${progPct}|${dev.activity}|${recPct}|${portSig}|${blinkStep % 20}`;
      if (dv.lastDrawKey !== drawKey) {
        dv.lastDrawKey = drawKey;
        drawNetworkDeviceFront(dv.frontTexture, dev, blinkStep);
      }

      if (dev.status === "down") {
        dv.chassisMat.color.set("#1f0c10");
      } else if (dev.status === "rebooting") {
        dv.chassisMat.color.set("#19140a");
      } else if (dev.status === "upgrading") {
        dv.chassisMat.color.set("#0e1c2b");
      } else {
        dv.chassisMat.color.set(
          dev.placement.device.kind === "router"
            ? NETWORK_COLORS.routerChassis
            : NETWORK_COLORS.switchChassis,
        );
      }
    }
  }

  function refreshNetworkLinksCache(snapshot: ClusterSnapshot): void {
    const links = snapshot.datacenter.networkLinks;
    if (!links || links.length === 0 || !currentLayout) {
      resolvedNetworkLinksCache = [];
      upstreamWallCache = null;
      lastNetworkLinksKey = "";
      return;
    }
    const netStatesPart = snapshot.network
      ? snapshot.network.links
          .map(
            (l) =>
              `${l.id}:${l.status}:${l.flapping ? "F" : ""}:${l.active === false ? "S" : "A"}`,
          )
          .join(";")
      : "ALL_UP";
    const joinedSig = snapshot.nodes
      .filter((n) => !n.hostServerId && n.joined !== undefined)
      .map((n) => `${n.id}:${n.joined ? "1" : "0"}:${n.lifecycle}:${n.readyCondition ?? ""}`)
      .join(";");
    const key = `${currentTopologyKey}|${links.length}|${netStatesPart}|${joinedSig}`;
    if (key === lastNetworkLinksKey) return;
    lastNetworkLinksKey = key;

    const computed = computeResolvedNetworkLinks(snapshot, currentLayout);
    resolvedNetworkLinksCache = computed.links;
    upstreamWallCache = computed.upstream;
  }

  const tempNetColor = new THREE.Color();

  function renderNetworkOverlay(): void {
    if (!networkOverlayOn || resolvedNetworkLinksCache.length === 0) {
      networkOverlayGroup.visible = false;
      return;
    }
    networkOverlayGroup.visible = true;

    // Upstream network wall plate
    if (upstreamWallCache) {
      upstreamGroup.visible = true;
      upstreamGroup.position.copy(upstreamWallCache.position);
      if (lastUpstreamLabel !== upstreamWallCache.label) {
        lastUpstreamLabel = upstreamWallCache.label;
        upstreamWallTex?.dispose();
        upstreamWallTex = createUpstreamWallTexture(upstreamWallCache.label, anisotropy);
        upstreamPlateMat.map = upstreamWallTex;
        upstreamPlateMat.needsUpdate = true;
      }
    } else {
      upstreamGroup.visible = false;
    }

    // Count required instances first so capacity grows cleanly if needed
    const allSegments: {
      link: ResolvedNetworkLink;
      segs: ReturnType<typeof buildCableSegments>;
      isDim: boolean;
    }[] = [];
    let neededActive = 0;
    let neededDim = 0;
    let neededBeads = 0;

    for (const link of resolvedNetworkLinksCache) {
      const segs = buildCableSegments(link);
      const isDim = link.opacity < 0.65;
      if (isDim) {
        neededDim += segs.length;
      } else {
        neededActive += segs.length;
      }
      if (link.showBeads) {
        neededBeads += link.layout.role === "uplink" ? 2 : 1;
      }
      allSegments.push({ link, segs, isDim });
    }
    ensureNetworkCableCapacities(neededActive, neededDim, neededBeads);

    const realTime = networkTracker.getRealTime();
    const downPulse = 0.5 + 0.5 * Math.sin(realTime * 7.2);
    const flapOn = Math.floor(realTime * 6) % 2 === 0;
    const speedScale = clamp(
      0.55 + 0.16 * Math.log10(Math.max(1, playbackSpeed)),
      0.55,
      1.05,
    );

    let activeIdx = 0;
    let dimIdx = 0;
    let beadIdx = 0;
    let downMarkerIdx = 0;

    for (let i = 0; i < allSegments.length; i++) {
      const { link, segs, isDim } = allSegments[i]!;
      const failoverFlash = networkTracker.getLinkFailoverFlash(link.layout.id);
      const targetMesh = isDim ? networkCableDimMesh : networkCableActiveMesh;

      tempNetColor.set(link.colorHex);
      let radius = link.radius;
      if (link.status === "down") {
        tempNetColor.lerp(new THREE.Color("#fecaca"), 0.22 * downPulse);
        radius *= 0.94 + 0.18 * downPulse;
      } else if (link.flapping) {
        tempNetColor.set(flapOn ? NETWORK_COLORS.flappingCable : "#78350f");
      } else if (failoverFlash > 0.02) {
        tempNetColor.lerp(new THREE.Color("#ffffff"), 0.45 * failoverFlash);
        radius *= 1 + 0.35 * failoverFlash;
      }

      for (const seg of segs) {
        tempArcDir.subVectors(seg.end, seg.start);
        const segLen = tempArcDir.length();
        if (segLen < 1e-4) continue;

        tempArcMid.addVectors(seg.start, seg.end).multiplyScalar(0.5);
        tempArcDir.divideScalar(segLen);
        tempArcQuat.setFromUnitVectors(UP_AXIS, tempArcDir);
        tempScaleVec.set(radius, segLen + radius * 0.4, radius);
        tempMatrix.compose(tempArcMid, tempArcQuat, tempScaleVec);

        const writeIdx = isDim ? dimIdx++ : activeIdx++;
        targetMesh.setMatrixAt(writeIdx, tempMatrix);
        targetMesh.setColorAt(writeIdx, tempNetColor);
      }

      // Animated traffic beads along active links
      if (link.showBeads) {
        const beadsForLink = link.layout.role === "uplink" ? 2 : 1;
        for (let b = 0; b < beadsForLink && beadIdx < networkBeadCapacity; b++) {
          const tBead =
            (realTime * link.beadSpeed * speedScale + b / beadsForLink + i * 0.17) % 1;
          evaluatePolyline(
            link.points,
            link.cumulativeLengths,
            link.totalLength,
            tBead,
            tempArcVec,
          );
          dummyObj.position.copy(tempArcVec);
          dummyObj.rotation.set(0, 0, 0);
          dummyObj.scale.setScalar(radius * (2.05 + failoverFlash * 0.65));
          dummyObj.updateMatrix();
          networkBeadMesh.setMatrixAt(beadIdx, dummyObj.matrix);
          tempHighlightColor
            .set(link.colorHex)
            .lerp(new THREE.Color("#ffffff"), 0.52);
          networkBeadMesh.setColorAt(beadIdx, tempHighlightColor);
          beadIdx++;
        }
      }

      // Red X marker where a down link meets the server (or switch midpoint)
      if (link.status === "down" && downMarkerIdx < downLinkMarkerPool.length) {
        const sprite = downLinkMarkerPool[downMarkerIdx++]!;
        sprite.visible = true;
        sprite.position.copy(link.downMarkerPos);
        const s = 0.22 + 0.045 * downPulse;
        sprite.scale.set(s, s, 1);
      }
    }

    for (let i = downMarkerIdx; i < downLinkMarkerPool.length; i++) {
      downLinkMarkerPool[i]!.visible = false;
    }

    networkCableActiveMesh.count = activeIdx;
    if (activeIdx > 0) {
      networkCableActiveMesh.instanceMatrix.needsUpdate = true;
      if (networkCableActiveMesh.instanceColor) {
        networkCableActiveMesh.instanceColor.needsUpdate = true;
      }
    }
    networkCableDimMesh.count = dimIdx;
    if (dimIdx > 0) {
      networkCableDimMesh.instanceMatrix.needsUpdate = true;
      if (networkCableDimMesh.instanceColor) {
        networkCableDimMesh.instanceColor.needsUpdate = true;
      }
    }
    networkBeadMesh.count = beadIdx;
    if (beadIdx > 0) {
      networkBeadMesh.instanceMatrix.needsUpdate = true;
      if (networkBeadMesh.instanceColor) {
        networkBeadMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  function renderVipFlags(snapshot: ClusterSnapshot | null): void {
    if (!snapshot || !currentLayout || !snapshot.network?.vips?.length) {
      vipLayerGroup.visible = false;
      return;
    }
    vipLayerGroup.visible = true;
    const resolvedVips = networkTracker.resolveVipFlags(snapshot, currentLayout);
    const activeIds = new Set<Id>();

    for (const rv of resolvedVips) {
      activeIds.add(rv.vip.id);
      let vf = vipFlagVisuals.get(rv.vip.id);
      if (!vf) {
        vf = createVipFlagVisual(rv.vip.id, anisotropy);
        vipLayerGroup.add(vf.group);
        vipFlagVisuals.set(rv.vip.id, vf);
      }
      vf.group.visible = true;
      const bob = rv.jumping
        ? 0
        : Math.sin(networkTracker.getRealTime() * 4.2) * 0.014;
      vf.group.position.set(rv.position.x, rv.position.y + bob, rv.position.z);
      const pop = 1 + rv.jumpFlash * 0.16;
      vf.group.scale.setScalar(pop);

      vf.poleMat.color.set(rv.offline ? "#475569" : rv.accentHex);
      vf.flagMat.opacity = rv.offline ? 0.72 : 1;

      const flagKey = `${rv.vip.name}|${rv.accentHex}|${rv.offline ? "1" : "0"}|${rv.offlineLabel}`;
      if (vf.lastFlagKey !== flagKey) {
        vf.lastFlagKey = flagKey;
        drawVipFlag(
          vf.flagTexture,
          rv.vip.name,
          rv.accentHex,
          rv.offline,
          rv.offlineLabel,
        );
      }
    }

    for (const [id, vf] of [...vipFlagVisuals]) {
      if (!activeIds.has(id)) {
        disposeVipFlagVisual(vf);
        vipLayerGroup.remove(vf.group);
        vipFlagVisuals.delete(id);
      }
    }
  }

  function renderZoneModeBanner(snapshot: ClusterSnapshot | null): void {
    if (!snapshot || !currentLayout) {
      zoneModeBannerMesh.visible = false;
      return;
    }
    const info = extractZoneModeBanner(snapshot);
    if (!info) {
      zoneModeBannerMesh.visible = false;
      return;
    }
    if (!zoneModeBannerTexture) {
      zoneModeBannerTexture = createZoneModeBannerTexture(anisotropy);
      zoneModeBannerMat.map = zoneModeBannerTexture.texture;
      zoneModeBannerMat.needsUpdate = true;
    }
    const key = `${info.title}|${info.detail}|${info.severity}`;
    if (lastZoneModeBannerKey !== key) {
      lastZoneModeBannerKey = key;
      drawZoneModeBanner(zoneModeBannerTexture, info);
    }

    const computeRacks = currentLayout.racks.filter((r) => r.rack.kind !== "network");
    const targetRacks = computeRacks.length > 0 ? computeRacks : currentLayout.racks;
    const computeRackIds = new Set(targetRacks.map((r) => r.rack.id));
    let sumX = 0;
    let maxTop = 5.5;
    for (const r of targetRacks) {
      sumX += r.centerX;
      maxTop = Math.max(maxTop, r.totalHeight);
    }
    const cx = targetRacks.length > 0 ? sumX / targetRacks.length : 0;

    // Position cleanly inside the open vertical gap between compute servers and rack-top
    // switches so the banner is never clipped behind the top HUD bar in Whole Room view.
    let maxServerTopY = -Infinity;
    for (const sp of currentLayout.servers) {
      if (computeRackIds.has(sp.rackId)) {
        maxServerTopY = Math.max(maxServerTopY, sp.topY);
      }
    }
    let minDeviceBottomY = Infinity;
    for (const nd of currentLayout.networkDevices) {
      if (computeRackIds.has(nd.rackId)) {
        minDeviceBottomY = Math.min(minDeviceBottomY, nd.bottomY);
      }
    }
    const bannerY =
      Number.isFinite(maxServerTopY) &&
      Number.isFinite(minDeviceBottomY) &&
      minDeviceBottomY - maxServerTopY >= 1.15
        ? (maxServerTopY + 0.34 + minDeviceBottomY) * 0.5
        : maxTop - 0.25;

    const bob = Math.sin(networkTracker.getRealTime() * 4.5) * 0.025;
    zoneModeBannerMesh.visible = true;
    zoneModeBannerMesh.position.set(cx, bannerY + bob, SERVER_FRONT_Z + 0.42);
  }

  function ensureStorageRecoveryCapacities(
    neededPathSegs: number,
    neededBeads: number,
  ): void {
    if (neededPathSegs > storageRecoveryPathCapacity) {
      storageRecoveryGroup.remove(storageRecoveryPathMesh);
      storageRecoveryPathMesh.dispose();
      storageRecoveryPathCapacity = Math.max(
        neededPathSegs * 2,
        storageRecoveryPathCapacity * 2,
      );
      storageRecoveryPathMesh = createDynamicInstancedMesh(
        networkCableGeo,
        storageRecoveryPathMat,
        storageRecoveryPathCapacity,
        14,
      );
      storageRecoveryGroup.add(storageRecoveryPathMesh);
    }
    if (neededBeads > storageRecoveryBeadCapacity) {
      storageRecoveryGroup.remove(storageRecoveryBeadMesh);
      storageRecoveryBeadMesh.dispose();
      storageRecoveryBeadCapacity = Math.max(
        neededBeads * 2,
        storageRecoveryBeadCapacity * 2,
      );
      storageRecoveryBeadMesh = createDynamicInstancedMesh(
        networkBeadGeo,
        storageRecoveryBeadMat,
        storageRecoveryBeadCapacity,
        17,
      );
      storageRecoveryGroup.add(storageRecoveryBeadMesh);
    }
  }

  function syncDiskBaysLayout(
    snapshot: ClusterSnapshot,
    resolvedBays: readonly ResolvedDiskBay[],
  ): void {
    const key = (snapshot.datacenter.disks ?? [])
      .map((d) => `${d.id}:${d.serverId}:${d.bay}:${d.sizeTiB}`)
      .join(";");
    if (key === currentDiskLayoutKey) return;
    currentDiskLayoutKey = key;

    for (const bv of diskBayVisuals.values()) {
      bv.carrierMat.dispose();
      bv.faceMat.dispose();
      bv.faceTexture.texture.dispose();
      bv.ledMat.dispose();
      storageBayGroup.remove(bv.group);
    }
    diskBayVisuals.clear();
    serversWithDisks.clear();

    if (!currentLayout || resolvedBays.length === 0) {
      storageBayGroup.visible = false;
      return;
    }

    for (const bay of resolvedBays) {
      const sp = currentLayout.serverById.get(bay.serverId);
      if (!sp) continue;
      serversWithDisks.add(bay.serverId);

      const group = new THREE.Group();
      group.position.set(
        sp.centerX + bay.localX,
        sp.centerY + bay.localY,
        sp.frontZ + 0.008,
      );

      // 3D drive carrier sled protrusion (hidden when health === "removed")
      const carrierMat = new THREE.MeshStandardMaterial({
        color: "#1e293b",
        roughness: 0.45,
        metalness: 0.38,
      });
      const carrierMesh = new THREE.Mesh(storageUnitBoxGeo, carrierMat);
      carrierMesh.scale.set(bay.width, bay.height, 0.018);
      carrierMesh.position.z = 0.006;
      group.add(carrierMesh);

      // Crisp dynamic front face (OSD label, status icon, fill bar with 75/80/85% ticks)
      const faceTexture = createDiskBayTexture(anisotropy);
      const faceMat = new THREE.MeshBasicMaterial({
        map: faceTexture.texture,
        transparent: true,
      });
      const faceMesh = new THREE.Mesh(storageUnitPlaneGeo, faceMat);
      faceMesh.scale.set(bay.width, bay.height, 1);
      faceMesh.position.z = 0.017;
      group.add(faceMesh);

      // 3D glowing drive status LED seated in the top-left LED socket of the bay face
      const ledMat = new THREE.MeshBasicMaterial({ color: bay.ledColorHex });
      const ledW = bay.width * (28 / 256);
      const ledH = bay.height * (28 / 208);
      const ledMesh = new THREE.Mesh(storageUnitBoxGeo, ledMat);
      ledMesh.scale.set(ledW, ledH, 0.012);
      // Matches socket (14..52, 14..52) on the 256x208 canvas -> center (33, 33)
      const ledLocalX = (-0.5 + 33 / 256) * bay.width;
      const ledLocalY = (0.5 - 33 / 208) * bay.height;
      ledMesh.position.set(ledLocalX, ledLocalY, 0.022);
      group.add(ledMesh);

      // Invisible hit-test plane for per-disk hover tooltip
      const hitMesh = new THREE.Mesh(storageUnitPlaneGeo, storageBayHitMat);
      hitMesh.scale.set(bay.width + 0.01, bay.height + 0.01, 1);
      hitMesh.position.z = 0.044;
      hitMesh.userData["diskId"] = bay.disk.id;
      group.add(hitMesh);

      storageBayGroup.add(group);
      diskBayVisuals.set(bay.disk.id, {
        diskId: bay.disk.id,
        serverId: bay.serverId,
        group,
        carrierMesh,
        carrierMat,
        faceMesh,
        faceMat,
        faceTexture,
        ledMesh,
        ledMat,
        hitMesh,
        lastDrawKey: "",
        resolved: bay,
      });
    }

    storageBayGroup.visible = diskBayVisuals.size > 0;
    disableToneMappingOnUnlit(storageBayGroup);
  }

  function refreshRecoveryFlowsCache(snapshot: ClusterSnapshot): void {
    const flows = snapshot.storage?.recovery?.flows;
    if (!flows || flows.length === 0 || !currentLayout) {
      resolvedRecoveryFlowsCache = [];
      activeRecoveryNodesCache.clear();
      lastRecoveryFlowsKey = "";
      return;
    }
    const flowsPart = flows.map((f) => `${f.fromNodeId}>${f.toNodeId}:${f.pgs}`).join(";");
    const key = `${currentTopologyKey}|${lastNetworkLinksKey}|${flowsPart}`;
    if (key === lastRecoveryFlowsKey) return;
    lastRecoveryFlowsKey = key;

    resolvedRecoveryFlowsCache = resolveRecoveryFlowPaths(
      snapshot,
      currentLayout,
      resolvedNetworkLinksCache,
    );
    activeRecoveryNodesCache.clear();
    for (const flow of resolvedRecoveryFlowsCache) {
      activeRecoveryNodesCache.add(flow.fromNodeId);
      activeRecoveryNodesCache.add(flow.toNodeId);
    }
  }

  function refreshStorageCaches(snapshot: ClusterSnapshot): void {
    blockedWorkloadsByServerCache.clear();
    if (snapshot.workloads.some((w) => Boolean(w.storageBlocked))) {
      for (const sp of currentLayout?.servers ?? []) {
        const blocked = getBlockedWorkloadsOnServer(snapshot, sp.server.id);
        if (blocked.length > 0) {
          blockedWorkloadsByServerCache.set(
            sp.server.id,
            blocked.map((w) => w.name),
          );
        }
      }
    }

    if (!currentLayout || !hasStorageData(snapshot)) {
      if (diskBayVisuals.size > 0 || storageHudGroup.visible || storageRecoveryGroup.visible) {
        clearStorageLayer();
      }
      return;
    }

    resolvedDiskBaysCache = computeServerDiskBays(snapshot, currentLayout);
    syncDiskBaysLayout(snapshot, resolvedDiskBaysCache);
    storageCopyHealthCache = computeStorageCopyHealth(snapshot);
    rackStorageSummariesCache = computeRackStorageSummaries(snapshot, currentLayout);
    nooutFlagsCache = resolveNooutFlags(snapshot, currentLayout);
    const storageRackIds = new Set<Id>(rackStorageSummariesCache.map((s) => s.rackId));
    storageHudPlacementsCache = computeStorageHudPlacements(
      currentLayout,
      storageRackIds,
      getStorageServerIds(snapshot),
    );
    refreshRecoveryFlowsCache(snapshot);
  }

  function renderStorageVisuals(snapshot: ClusterSnapshot | null): void {
    if (!snapshot || !currentLayout || !hasStorageData(snapshot)) {
      if (diskBayVisuals.size > 0 || storageHudGroup.visible || storageRecoveryGroup.visible) {
        clearStorageLayer();
      }
      return;
    }

    const realTime = storageTracker.getRealTime();

    // 1. Drive bays (zero per-frame allocations)
    for (let i = 0; i < resolvedDiskBaysCache.length; i++) {
      const bay = resolvedDiskBaysCache[i]!;
      const bv = diskBayVisuals.get(bay.disk.id);
      if (!bv) continue;
      bv.resolved = bay;

      const pct = Math.round(bay.usedFraction * 100);
      const drawKey = `${bay.health}|${bay.osdId ?? ""}|${bay.osdUp ? "1" : "0"}|${bay.osdIn ? "1" : "0"}|${pct}|${bay.fillLevel}|${bay.ratios.nearfull}|${bay.ratios.backfillfull}|${bay.ratios.full}`;
      if (bv.lastDrawKey !== drawKey) {
        bv.lastDrawKey = drawKey;
        drawDiskBay(bv.faceTexture, bay);
      }

      const isRemoved = bay.health === "removed";
      bv.carrierMesh.visible = !isRemoved;
      bv.faceMesh.position.z = isRemoved ? 0.004 : 0.017;
      bv.ledMesh.visible = !isRemoved;

      const flash = storageTracker.getDiskFlashStrength(bay.disk.id);
      if (flash > 0.02) {
        const pop = 1 + flash * 0.08;
        bv.group.scale.set(pop, pop, 1);
      } else {
        bv.group.scale.set(1, 1, 1);
      }

      if (!isRemoved) {
        if (bay.ledMode === "failed") {
          const faultBlink = 0.5 + 0.5 * Math.sin(realTime * 8.5 + i);
          tempStorageColor
            .set(STORAGE_COLORS.diskFailed)
            .lerp(tempStorageColor2.set(STORAGE_COLORS.diskFailedAlert), faultBlink);
          bv.ledMat.color.copy(tempStorageColor);
        } else if (bay.ledMode === "new") {
          const readyPulse = 0.5 + 0.5 * Math.sin(realTime * 4.5 + i);
          tempStorageColor
            .set(STORAGE_COLORS.diskNew)
            .lerp(tempStorageColor2.set(STORAGE_COLORS.diskNewBright), readyPulse * 0.75);
          bv.ledMat.color.copy(tempStorageColor);
        } else if (bay.ledMode === "ok-degraded") {
          const degPulse = 0.5 + 0.5 * Math.sin(realTime * 3.0 + i);
          tempStorageColor
            .set("#78350f")
            .lerp(tempStorageColor2.set(STORAGE_COLORS.diskOkDegraded), 0.45 + 0.55 * degPulse);
          bv.ledMat.color.copy(tempStorageColor);
        } else {
          // Healthy active drive: brisk cyan-emerald activity blink when server is in recovery
          const busy = activeRecoveryNodesCache.has(bay.serverId);
          const blinkHz = busy ? 11.0 : 4.2;
          const act = 0.5 + 0.5 * Math.sin(realTime * blinkHz + i * 2.1);
          tempStorageColor
            .set(busy ? STORAGE_COLORS.recoveryBead : "#16a34a")
            .lerp(tempStorageColor2.set(STORAGE_COLORS.diskOk), busy ? 0.35 + 0.45 * act : 0.45 + 0.55 * act);
          bv.ledMat.color.copy(tempStorageColor);
        }
      }
    }

    // 2. Recovery traffic along Lesson 7's cables
    if (resolvedRecoveryFlowsCache.length > 0) {
      storageRecoveryGroup.visible = true;
      let neededPathSegs = 0;
      let neededBeads = 0;
      for (const flow of resolvedRecoveryFlowsCache) {
        neededPathSegs += Math.max(0, flow.points.length - 1);
        neededBeads += flow.beadCount;
      }
      ensureStorageRecoveryCapacities(neededPathSegs, neededBeads);

      const speedScale = computeRecoveryFlowSpeedScale(playbackSpeed);
      const glowPulse = 0.5 + 0.5 * Math.sin(realTime * 4.8);
      let segIdx = 0;
      let beadIdx = 0;

      for (let fIdx = 0; fIdx < resolvedRecoveryFlowsCache.length; fIdx++) {
        const flow = resolvedRecoveryFlowsCache[fIdx]!;
        const tubeRadius = clamp(0.015 + Math.sqrt(flow.pgs) * 0.0014, 0.016, 0.028);
        tempStorageColor
          .set(STORAGE_COLORS.recoveryPath)
          .lerp(tempStorageColor2.set("#e0f2fe"), 0.20 + 0.22 * glowPulse);

        for (let p = 1; p < flow.points.length && segIdx < storageRecoveryPathCapacity; p++) {
          const p0 = flow.points[p - 1]!;
          const p1 = flow.points[p]!;
          tempArcDir.subVectors(p1, p0);
          const segLen = tempArcDir.length();
          if (segLen < 1e-4) continue;
          tempArcMid.addVectors(p0, p1).multiplyScalar(0.5);
          tempArcMid.z += 0.012;
          tempArcDir.divideScalar(segLen);
          tempArcQuat.setFromUnitVectors(UP_AXIS, tempArcDir);
          tempScaleVec.set(tubeRadius, segLen + tubeRadius * 0.4, tubeRadius);
          tempMatrix.compose(tempArcMid, tempArcQuat, tempScaleVec);
          storageRecoveryPathMesh.setMatrixAt(segIdx, tempMatrix);
          storageRecoveryPathMesh.setColorAt(segIdx, tempStorageColor);
          segIdx++;
        }

        for (let b = 0; b < flow.beadCount && beadIdx < storageRecoveryBeadCapacity; b++) {
          const tBead =
            (realTime * flow.beadSpeed * speedScale + b / flow.beadCount + fIdx * 0.23) % 1;
          evaluatePolyline(
            flow.points,
            flow.cumulativeLengths,
            flow.totalLength,
            tBead,
            tempArcVec,
          );
          tempArcVec.z += 0.018;
          dummyObj.position.copy(tempArcVec);
          dummyObj.rotation.set(0, 0, 0);
          const pulseScale = flow.beadRadius * (0.94 + 0.14 * Math.sin(realTime * 8 + b));
          dummyObj.scale.setScalar(pulseScale);
          dummyObj.updateMatrix();
          storageRecoveryBeadMesh.setMatrixAt(beadIdx, dummyObj.matrix);
          tempStorageColor
            .set(STORAGE_COLORS.recoveryBead)
            .lerp(tempStorageColor2.set("#ffffff"), 0.45);
          storageRecoveryBeadMesh.setColorAt(beadIdx, tempStorageColor);
          beadIdx++;
        }
      }

      storageRecoveryPathMesh.count = segIdx;
      if (segIdx > 0) {
        storageRecoveryPathMesh.instanceMatrix.needsUpdate = true;
        if (storageRecoveryPathMesh.instanceColor) {
          storageRecoveryPathMesh.instanceColor.needsUpdate = true;
        }
      }
      storageRecoveryBeadMesh.count = beadIdx;
      if (beadIdx > 0) {
        storageRecoveryBeadMesh.instanceMatrix.needsUpdate = true;
        if (storageRecoveryBeadMesh.instanceColor) {
          storageRecoveryBeadMesh.instanceColor.needsUpdate = true;
        }
      }
    } else {
      storageRecoveryGroup.visible = false;
      storageRecoveryPathMesh.count = 0;
      storageRecoveryBeadMesh.count = 0;
    }

    // 3. Copy-count banner, per-rack storage pills, and cluster/rack `noout` tags
    const copyHealth = storageCopyHealthCache;
    const rackSummaries = rackStorageSummariesCache;
    const nooutFlags = nooutFlagsCache;
    const hudPlacements = storageHudPlacementsCache;

    if ((!copyHealth && rackSummaries.length === 0) || !hudPlacements) {
      storageHudGroup.visible = false;
      return;
    }

    storageHudGroup.visible = true;

    const activePillRacks = new Set<Id>();
    for (const summary of rackSummaries) {
      const rp = currentLayout.rackById.get(summary.rackId);
      if (!rp) continue;
      activePillRacks.add(summary.rackId);

      let pill = rackStoragePillVisuals.get(summary.rackId);
      if (!pill) {
        const texture = createRackStoragePillTexture(anisotropy);
        const mat = new THREE.MeshBasicMaterial({
          map: texture.texture,
          transparent: true,
          toneMapped: false,
        });
        const mesh = new THREE.Mesh(rackStoragePillGeo, mat);
        mesh.renderOrder = 24;
        storageHudGroup.add(mesh);
        pill = { rackId: summary.rackId, mesh, mat, texture, lastKey: "" };
        rackStoragePillVisuals.set(summary.rackId, pill);
      }
      const pillKey = `${summary.upOsds}/${summary.totalOsds}|${summary.status}|${summary.hasNoout ? "1" : "0"}|${summary.maxFillLevel}|${Math.round(summary.maxUsedFraction * 100)}`;
      if (pill.lastKey !== pillKey) {
        pill.lastKey = pillKey;
        drawRackStoragePill(pill.texture, summary);
      }
      pill.mesh.visible = true;
      const pillY = hudPlacements.rackPillYByRack.get(summary.rackId) ?? hudPlacements.copyBannerY - 0.45;
      pill.mesh.position.set(rp.centerX, pillY, SERVER_FRONT_Z + 0.08);
    }

    for (const [rackId, pill] of [...rackStoragePillVisuals]) {
      if (!activePillRacks.has(rackId)) {
        pill.mat.dispose();
        pill.texture.texture.dispose();
        storageHudGroup.remove(pill.mesh);
        rackStoragePillVisuals.delete(rackId);
      }
    }

    if (copyHealth) {
      if (!copyCountBannerTexture) {
        copyCountBannerTexture = createCopyCountBannerTexture(anisotropy);
        copyCountBannerMat.map = copyCountBannerTexture.texture;
        copyCountBannerMat.needsUpdate = true;
      }
      const copyKey = `${copyHealth.healthyCopies}/${copyHealth.size}|${copyHealth.severity}|${copyHealth.headline}|${copyHealth.detail}`;
      if (lastCopyCountBannerKey !== copyKey) {
        lastCopyCountBannerKey = copyKey;
        drawCopyCountBanner(copyCountBannerTexture, copyHealth);
      }
      copyCountBannerMesh.visible = true;
      const pulseScale =
        copyHealth.severity === "blocked"
          ? 1 + 0.025 * (0.5 + 0.5 * Math.sin(realTime * 6.5))
          : 1;
      copyCountBannerMesh.scale.set(pulseScale, pulseScale, 1);
      copyCountBannerMesh.position.set(
        hudPlacements.clusterCenterX,
        hudPlacements.copyBannerY,
        SERVER_FRONT_Z + 0.16,
      );
    } else {
      copyCountBannerMesh.visible = false;
    }

    if (nooutFlags?.clusterNoout) {
      if (!nooutBannerTexture) {
        nooutBannerTexture = createNooutBannerTexture(anisotropy);
        nooutBannerMat.map = nooutBannerTexture.texture;
        nooutBannerMat.needsUpdate = true;
      }
      const nooutKey = nooutFlags.clusterFlags.join("|");
      if (lastNooutBannerKey !== nooutKey) {
        lastNooutBannerKey = nooutKey;
        drawNooutBanner(nooutBannerTexture, nooutFlags.clusterFlags);
      }
      nooutBannerMesh.visible = true;
      nooutBannerMesh.position.set(
        hudPlacements.clusterCenterX,
        copyHealth ? hudPlacements.nooutBannerY : hudPlacements.copyBannerY,
        SERVER_FRONT_Z + 0.16,
      );
    } else {
      nooutBannerMesh.visible = false;
    }
  }

  function refreshSelfHealCaches(snapshot: ClusterSnapshot): void {
    if (!currentLayout || !hasAnySelfHealSignals(snapshot)) {
      if (selfHealHudGroup.visible || rackAzCapacityPillVisuals.size > 0) {
        clearSelfHealLayer();
      }
      return;
    }

    rackAzCapacitySummariesCache = computeRackAzCapacitySummaries(
      snapshot,
      currentLayout,
      selfHealTracker.getEmptyRecreatedNodeIds(),
    );
    if (hasSelfHealingState(snapshot)) {
      const azRackIds = new Set<Id>(rackAzCapacitySummariesCache.map((s) => s.rackId));
      selfHealHudPlacementsCache = computeSelfHealHudPlacements(
        currentLayout,
        azRackIds,
      );
    } else {
      selfHealHudPlacementsCache = null;
    }
  }

  function renderSelfHealVisuals(
    snapshot: ClusterSnapshot | null,
    pods: readonly RenderedPodInstance[],
  ): void {
    if (!snapshot || !currentLayout || !hasAnySelfHealSignals(snapshot)) {
      if (selfHealHudGroup.visible || rackAzCapacityPillVisuals.size > 0) {
        clearSelfHealLayer();
      }
      return;
    }

    const realTime = selfHealTracker.getRealTime();
    selfHealHudGroup.visible = true;

    // 1. Per-AZ capacity pills above compute racks (with 35% free guideline tick)
    const hudPlacements = selfHealHudPlacementsCache;
    const activeAzRacks = new Set<Id>();
    if (hudPlacements && rackAzCapacitySummariesCache.length > 0) {
      for (const summary of rackAzCapacitySummariesCache) {
        const rp = currentLayout.rackById.get(summary.rackId);
        if (!rp) continue;
        activeAzRacks.add(summary.rackId);

        let pill = rackAzCapacityPillVisuals.get(summary.rackId);
        if (!pill) {
          const texture = createRackAzCapacityPillTexture(anisotropy);
          const mat = new THREE.MeshBasicMaterial({
            map: texture.texture,
            transparent: true,
            toneMapped: false,
          });
          const mesh = new THREE.Mesh(rackAzCapacityPillGeo, mat);
          mesh.renderOrder = 26;
          selfHealHudGroup.add(mesh);
          pill = { rackId: summary.rackId, mesh, mat, texture, lastKey: "" };
          rackAzCapacityPillVisuals.set(summary.rackId, pill);
        }

        const pillKey = `${summary.headline}|${summary.detail}|${summary.tone}|${Math.round(summary.usedFraction * 100)}|${summary.healthyCells}/${summary.totalCells}`;
        if (pill.lastKey !== pillKey) {
          pill.lastKey = pillKey;
          drawRackAzCapacityPill(pill.texture, summary);
        }
        pill.mesh.visible = true;
        const pillY = hudPlacements.rackPillYByRack.get(summary.rackId) ?? rp.totalHeight + 0.34;
        pill.mesh.position.set(rp.centerX, pillY, SERVER_FRONT_Z + 0.08);
      }
    }

    for (const [rackId, pill] of [...rackAzCapacityPillVisuals]) {
      if (!activeAzRacks.has(rackId)) {
        pill.mat.dispose();
        pill.texture.texture.dispose();
        selfHealHudGroup.remove(pill.mesh);
        rackAzCapacityPillVisuals.delete(rackId);
      }
    }

    // 2. Resurrector / automatic VM repair status light banner
    const banner = deriveSelfHealBannerVisual(snapshot);
    if (banner && hudPlacements) {
      if (!selfHealBannerTexture) {
        selfHealBannerTexture = createSelfHealBannerTexture(anisotropy);
        selfHealBannerMat.map = selfHealBannerTexture.texture;
        selfHealBannerMat.needsUpdate = true;
      }
      const bannerKey = `${banner.name}|${banner.state}|${banner.ratioLabel}|${banner.detail}`;
      if (lastSelfHealBannerKey !== bannerKey) {
        lastSelfHealBannerKey = bannerKey;
        drawSelfHealBanner(selfHealBannerTexture, banner);
      }
      selfHealBannerMesh.visible = true;
      const pulseScale = banner.urgent
        ? 1 + 0.025 * (0.5 + 0.5 * Math.sin(realTime * 6.2))
        : banner.state === "scanning" || banner.state === "repairing"
          ? 1 + 0.012 * (0.5 + 0.5 * Math.sin(realTime * 4.5))
          : 1;
      selfHealBannerMesh.scale.set(pulseScale, pulseScale, 1);
      selfHealBannerMesh.position.set(
        hudPlacements.clusterCenterX,
        hudPlacements.bannerY,
        SELF_HEAL_BANNER_Z,
      );
    } else {
      selfHealBannerMesh.visible = false;
    }

    // 3. Crashed instance backoff countdown badges (suppressed when capacity OOM badges handle crashed pods)
    const podPosMap = new Map<Id, THREE.Vector3>();
    if (!hasCapacityData(snapshot)) {
      for (let i = 0; i < pods.length; i++) {
        const p = pods[i]!;
        if (p.crashed) {
          podPosMap.set(p.podId, p.position);
        }
      }
    }
    const crashBadges =
      podPosMap.size > 0
        ? computeCrashedPodBadges(
            snapshot,
            podPosMap,
            selfHealTracker.getBackoffWindowMap(),
          )
        : [];
    const activeBadgeCount = Math.min(CRASH_BADGE_POOL_SIZE, crashBadges.length);
    for (let i = 0; i < CRASH_BADGE_POOL_SIZE; i++) {
      const slot = crashBadgePool[i]!;
      if (i >= activeBadgeCount) {
        slot.sprite.visible = false;
        continue;
      }
      const badge = crashBadges[i]!;
      if (!slot.texture) {
        slot.texture = createCrashBadgeTexture(anisotropy);
        slot.mat.map = slot.texture.texture;
        slot.mat.needsUpdate = true;
      }
      const key = `${badge.label}|${badge.sublabel}|${Math.round(badge.backoffProgress * 20)}`;
      if (slot.lastKey !== key) {
        slot.lastKey = key;
        drawCrashBadge(slot.texture, badge);
      }
      slot.sprite.visible = true;
      const bob = Math.sin(realTime * 4.5 + i * 0.9) * 0.014;
      slot.sprite.position.set(
        badge.anchorPos.x,
        badge.anchorPos.y + bob,
        badge.anchorPos.z,
      );
    }

    // 4. HA VM hop arc trails (when hypervisor HA restarts VMs on sibling hosts)
    const hopCount = Math.min(MAX_VM_HA_HOPS, activeVmHaHopsCache.length);
    let segIdx = 0;
    let headIdx = 0;
    for (let i = 0; i < hopCount; i++) {
      const hop = activeVmHaHopsCache[i]!;
      const arcEnd = Math.max(0.08, hop.progress);
      for (let s = 0; s < VM_HA_HOP_SEGMENTS; s++) {
        const t0 = (s / VM_HA_HOP_SEGMENTS) * arcEnd;
        const t1 = ((s + 1) / VM_HA_HOP_SEGMENTS) * arcEnd;
        evaluateVmHopArc(hop.fromPos, hop.toPos, t0, tempArcVec);
        evaluateVmHopArc(hop.fromPos, hop.toPos, t1, tempArcNextVec);
        tempArcDir.subVectors(tempArcNextVec, tempArcVec);
        const segLen = tempArcDir.length();
        if (segLen < 1e-4) continue;

        tempArcMid.addVectors(tempArcVec, tempArcNextVec).multiplyScalar(0.5);
        tempArcDir.divideScalar(segLen);
        tempArcQuat.setFromUnitVectors(UP_AXIS, tempArcDir);
        const r = 0.024 * (0.7 + 0.35 * ((s + 1) / VM_HA_HOP_SEGMENTS));
        tempScaleVec.set(r, segLen + r * 0.4, r);
        tempMatrix.compose(tempArcMid, tempArcQuat, tempScaleVec);
        haHopSegmentMesh.setMatrixAt(segIdx, tempMatrix);
        tempColor
          .set(SELF_HEAL_COLORS.haHopBeam)
          .lerp(tempStorageColor2.set("#ffffff"), 0.22 * ((s + 1) / VM_HA_HOP_SEGMENTS));
        haHopSegmentMesh.setColorAt(segIdx, tempColor);
        segIdx++;
      }

      dummyObj.position.copy(hop.currentPos);
      dummyObj.rotation.set(0, 0, 0);
      dummyObj.scale.setScalar(0.055);
      dummyObj.updateMatrix();
      haHopHeadMesh.setMatrixAt(headIdx, dummyObj.matrix);
      tempColor.set(SELF_HEAL_COLORS.haHopHead);
      haHopHeadMesh.setColorAt(headIdx, tempColor);
      headIdx++;
    }
    haHopSegmentMesh.count = segIdx;
    if (segIdx > 0) {
      haHopSegmentMesh.instanceMatrix.needsUpdate = true;
      if (haHopSegmentMesh.instanceColor) {
        haHopSegmentMesh.instanceColor.needsUpdate = true;
      }
    }
    haHopHeadMesh.count = headIdx;
    if (headIdx > 0) {
      haHopHeadMesh.instanceMatrix.needsUpdate = true;
      if (haHopHeadMesh.instanceColor) {
        haHopHeadMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  function renderCapacityVisuals(
    snapshot: ClusterSnapshot | null,
    pods: readonly RenderedPodInstance[],
  ): void {
    if (!snapshot || !currentLayout || !hasCapacityData(snapshot)) {
      if (capacityGroup.visible) {
        clearCapacityLayer();
      }
      return;
    }

    capacityGroup.visible = true;
    const realTime = capacityTracker.getRealTime();
    const tray =
      capacityPendingTrayCache ?? computeCapacityPendingTrayLayout(currentLayout);
    capacityPendingTrayCache = tray;

    // 1. Overhead Pending tray + per-Pod short reason chips
    capacityPendingTrayGroup.visible = true;
    capacityPendingTrayGroup.position.set(tray.centerX, tray.trayY, tray.trayZ);
    capTrayLedgeMesh.scale.set(tray.width, 1, tray.depth);
    capTrayLedgeMesh.position.set(0, 0, 0);
    capTrayRimMesh.scale.set(tray.width + 0.04, 1, 1);
    capTrayRimMesh.position.set(0, 0.012, tray.depth * 0.5 + 0.008);

    const pendingPods = snapshot.pods.filter(
      (p) => p.nodeId === null || p.phase === "pending",
    );
    const pendingCount = pendingPods.length;
    const primaryReason = pendingPods.find((p) => p.reason?.trim())?.reason?.trim();

    if (!capTrayHeaderTex) {
      capTrayHeaderTex = createCapacityPendingHeaderTexture(anisotropy);
      capTrayHeaderMat.map = capTrayHeaderTex.texture;
      capTrayHeaderMat.needsUpdate = true;
    }
    const headerKey = `${pendingCount}|${primaryReason ? "R" : "0"}`;
    if (lastCapTrayHeaderKey !== headerKey) {
      lastCapTrayHeaderKey = headerKey;
      drawCapacityPendingHeader(capTrayHeaderTex, pendingCount, primaryReason);
    }
    const showQosLegend = hasQosData(snapshot);
    capTrayHeaderMesh.position.set(
      showQosLegend ? -tray.width * 0.24 : 0,
      0.30,
      -tray.depth * 0.32,
    );
    capTrayRimMat.color.set(
      primaryReason
        ? CAPACITY_COLORS.pendingTrayRimBlocked
        : pendingCount > 0
          ? CAPACITY_COLORS.pendingTrayRimActive
          : CAPACITY_COLORS.pendingTrayRimIdle,
    );

    // Subtle QoS + Priority legend beside the Pending tray header
    if (showQosLegend) {
      const showPrio = hasPriorityData(snapshot);
      if (!qosLegendTex) {
        qosLegendTex = createQosLegendTexture(anisotropy);
        qosLegendMat.map = qosLegendTex.texture;
        qosLegendMat.needsUpdate = true;
      }
      const legKey = showPrio ? "QP" : "Q";
      if (lastQosLegendKey !== legKey) {
        lastQosLegendKey = legKey;
        drawQosLegend(qosLegendTex, showPrio);
      }
      qosLegendMesh.visible = true;
      qosLegendMesh.position.set(
        tray.centerX + tray.width * 0.24,
        tray.trayY + 0.30,
        tray.trayZ - tray.depth * 0.32,
      );
    } else {
      qosLegendMesh.visible = false;
    }

    // Build live rendered pod position lookup
    const podPosMap = new Map<Id, THREE.Vector3>();
    for (let i = 0; i < pods.length; i++) {
      const p = pods[i]!;
      podPosMap.set(p.podId, p.position);
    }

    // Per-Pending-Pod short reason chips
    const pendingChips = computePendingPodChips(snapshot, podPosMap, tray);
    const activeChipCount = Math.min(PENDING_REASON_CHIP_POOL_SIZE, pendingChips.length);
    for (let i = 0; i < PENDING_REASON_CHIP_POOL_SIZE; i++) {
      const slot = pendingReasonChipPool[i]!;
      if (i >= activeChipCount) {
        slot.mesh.visible = false;
        continue;
      }
      const chip = pendingChips[i]!;
      if (!slot.texture) {
        slot.texture = createPendingReasonChipTexture(anisotropy);
        slot.mat.map = slot.texture.texture;
        slot.mat.needsUpdate = true;
      }
      const chipKey = `${chip.workloadName}|${chip.reasonChip}|${chip.colorHex}|${chip.isNominated ? "N" : "0"}`;
      if (slot.lastKey !== chipKey) {
        slot.lastKey = chipKey;
        drawPendingReasonChip(slot.texture, chip);
      }
      slot.mesh.visible = true;
      slot.mesh.position.copy(chip.position);
    }

    // 2. Grey Evicted husks in per-node failed Pods piles + active pop-out arcs
    const evictedData = computeEvictedHuskPlacements(snapshot, currentLayout);
    evictedHusksCache = evictedData.husks;
    let huskIdx = 0;
    for (let i = 0; i < evictedData.husks.length && huskIdx < EVICTED_HUSK_CAPACITY; i++) {
      const h = evictedData.husks[i]!;
      dummyObj.position.copy(h.position);
      dummyObj.rotation.set(0, h.rotationY, h.rotationZ);
      dummyObj.scale.setScalar(h.scale);
      dummyObj.updateMatrix();
      evictedHuskMesh.setMatrixAt(huskIdx, dummyObj.matrix);
      tempColor.set("#94a3b8");
      evictedHuskMesh.setColorAt(huskIdx, tempColor);
      huskIdx++;
    }
    for (let i = 0; i < activeEvictedPopOutsCache.length && huskIdx < EVICTED_HUSK_CAPACITY; i++) {
      const pop = activeEvictedPopOutsCache[i]!;
      dummyObj.position.copy(pop.position);
      dummyObj.rotation.set(pop.progress * 0.6, pop.progress * 2.2, pop.progress * 0.4);
      dummyObj.scale.setScalar(pop.scale);
      dummyObj.updateMatrix();
      evictedHuskMesh.setMatrixAt(huskIdx, dummyObj.matrix);
      tempColor.set("#cbd5e1").lerp(tempStorageColor2.set("#64748b"), pop.progress);
      evictedHuskMesh.setColorAt(huskIdx, tempColor);
      huskIdx++;
    }
    evictedHuskMesh.count = huskIdx;
    if (huskIdx > 0) {
      evictedHuskMesh.instanceMatrix.needsUpdate = true;
      if (evictedHuskMesh.instanceColor) {
        evictedHuskMesh.instanceColor.needsUpdate = true;
      }
    }

    const activePileBadgeCount = Math.min(
      EVICTED_PILE_BADGE_POOL_SIZE,
      evictedData.badges.length,
    );
    for (let i = 0; i < EVICTED_PILE_BADGE_POOL_SIZE; i++) {
      const slot = evictedPileBadgePool[i]!;
      if (i >= activePileBadgeCount) {
        slot.mesh.visible = false;
        continue;
      }
      const badge = evictedData.badges[i]!;
      if (!slot.texture) {
        slot.texture = createEvictedPileBadgeTexture(anisotropy);
        slot.mat.map = slot.texture.texture;
        slot.mat.needsUpdate = true;
      }
      const key = `${badge.nodeId}|${badge.count}|${badge.label}`;
      if (slot.lastKey !== key) {
        slot.lastKey = key;
        drawEvictedPileBadge(slot.texture, badge);
      }
      slot.mesh.visible = true;
      slot.mesh.position.copy(badge.position);
    }

    // 3. OOM-killed / CrashLoopBackOff floating badges (with restart count & backoff countdown)
    const oomBadges = computeOomPodBadges(
      snapshot,
      podPosMap,
      capacityTracker.getBackoffWindowMap(),
      capacityTracker.getOomFlashMap(),
    );
    const activeOomCount = Math.min(OOM_BADGE_POOL_SIZE, oomBadges.length);
    for (let i = 0; i < OOM_BADGE_POOL_SIZE; i++) {
      const slot = oomBadgePool[i]!;
      if (i >= activeOomCount) {
        slot.sprite.visible = false;
        continue;
      }
      const badge = oomBadges[i]!;
      if (!slot.texture) {
        slot.texture = createOomBadgeTexture(anisotropy);
        slot.mat.map = slot.texture.texture;
        slot.mat.needsUpdate = true;
      }
      const secBucket =
        badge.restartInSeconds !== null ? Math.ceil(badge.restartInSeconds) : -1;
      const flashFlag = badge.flashStrength > 0.35 ? "F" : "0";
      const key = `${badge.statusLabel}|${badge.crashCount}|${secBucket}|${Math.round(badge.backoffProgress * 20)}|${flashFlag}`;
      if (slot.lastKey !== key) {
        slot.lastKey = key;
        drawOomBadge(slot.texture, badge);
      }
      slot.sprite.visible = true;
      const bob = Math.sin(realTime * 5.0 + i * 0.9) * 0.014;
      slot.sprite.position.set(
        badge.anchorPos.x,
        badge.anchorPos.y + bob,
        badge.anchorPos.z,
      );
      const pop = 1 + badge.flashStrength * 0.10;
      slot.sprite.scale.set(1.16 * pop, 1.16 * (136 / 480) * pop, 1);
    }

    // 4. Preempted Pods fade-out + rising "Preempted" label
    const preemptCount = Math.min(PREEMPTED_POOL_SIZE, activePreemptedFadeOutsCache.length);
    for (let i = 0; i < PREEMPTED_POOL_SIZE; i++) {
      const podSlot = preemptedPodPool[i]!;
      const lblSlot = preemptedLabelPool[i]!;
      if (i >= preemptCount) {
        podSlot.group.visible = false;
        lblSlot.sprite.visible = false;
        continue;
      }
      const item = activePreemptedFadeOutsCache[i]!;
      podSlot.group.visible = true;
      podSlot.group.position.copy(item.position);
      podSlot.group.scale.setScalar(item.scale);
      podSlot.group.rotation.set(item.progress * 0.4, realTime * 1.8 + i, 0);
      podSlot.cubeMat.color
        .set(item.colorHex)
        .lerp(tempStorageColor2.set("#94a3b8"), item.progress * 0.7);
      podSlot.cubeMat.opacity = item.opacity;
      podSlot.wireMat.opacity = item.opacity * 0.92;

      if (!lblSlot.texture) {
        lblSlot.texture = createPreemptedLabelTexture(anisotropy);
        lblSlot.mat.map = lblSlot.texture.texture;
        lblSlot.mat.needsUpdate = true;
      }
      const lKey = `${item.workloadName}|${item.colorHex}`;
      if (lblSlot.lastKey !== lKey) {
        lblSlot.lastKey = lKey;
        drawPreemptedLabel(lblSlot.texture, item.workloadName, item.colorHex);
      }
      lblSlot.sprite.visible = true;
      lblSlot.sprite.position.copy(item.labelPosition);
      lblSlot.mat.opacity = item.opacity;
    }

    // 5. HPA replica gauges floating over HPA workloads' Pods
    const hpaGauges = hasHpaData(snapshot)
      ? computeHpaGauges(snapshot, podPosMap, currentLayout)
      : [];
    const activeHpaCount = Math.min(HPA_GAUGE_POOL_SIZE, hpaGauges.length);
    for (let i = 0; i < HPA_GAUGE_POOL_SIZE; i++) {
      const slot = hpaGaugePool[i]!;
      if (i >= activeHpaCount) {
        slot.mesh.visible = false;
        continue;
      }
      const gauge = hpaGauges[i]!;
      if (!slot.texture) {
        slot.texture = createHpaGaugeTexture(anisotropy);
        slot.mat.map = slot.texture.texture;
        slot.mat.needsUpdate = true;
      }
      const cpuKey = gauge.currentCpuPercent !== null ? Math.round(gauge.currentCpuPercent) : "U";
      const key = `${gauge.workloadName}|${gauge.currentReplicas}|${gauge.minReplicas}|${gauge.maxReplicas}|${gauge.pendingReplicas}|${cpuKey}|${gauge.targetCpuPercent}|${gauge.limitedReason ?? ""}`;
      if (slot.lastKey !== key) {
        slot.lastKey = key;
        drawHpaGauge(slot.texture, gauge);
      }
      slot.mesh.visible = true;
      const bob = Math.sin(realTime * 3.8 + i) * 0.015;
      slot.mesh.position.set(
        gauge.position.x,
        gauge.position.y + bob,
        gauge.position.z,
      );
      const pulse = gauge.isLimited
        ? 1 + 0.028 * (0.5 + 0.5 * Math.sin(realTime * 6.5))
        : 1;
      slot.mesh.scale.set(pulse, pulse, 1);
    }

    // 6. Local spare-server data cables (visible when full network overlay is off so worker-6 cables dim -> light up cleanly)
    let spareSegIdx = 0;
    let spareBeadIdx = 0;
    if (!networkOverlayOn && capacityTracker.getTrackedSpareServers().size > 0) {
      const spareCables = computeSpareServerCables(
        snapshot,
        currentLayout,
        capacityTracker.getTrackedSpareServers(),
        capacityTracker.getJoinFlashMap(),
      );
      for (const sc of spareCables) {
        const radius =
          sc.state === "ready"
            ? 0.019 * (1 + sc.joinFlash * 0.35)
            : 0.012;
        for (let lIdx = 0; lIdx < sc.lines.length; lIdx++) {
          const line = sc.lines[lIdx]!;
          tempColor.set(line.colorHex);
          if (sc.state === "ready" && sc.joinFlash > 0.02) {
            tempColor.lerp(tempStorageColor2.set("#ffffff"), sc.joinFlash * 0.45);
          }
          for (let p = 1; p < line.points.length && spareSegIdx < SPARE_CABLE_SEG_CAPACITY; p++) {
            const p0 = line.points[p - 1]!;
            const p1 = line.points[p]!;
            tempArcDir.subVectors(p1, p0);
            const segLen = tempArcDir.length();
            if (segLen < 1e-4) continue;
            tempArcMid.addVectors(p0, p1).multiplyScalar(0.5);
            tempArcDir.divideScalar(segLen);
            tempArcQuat.setFromUnitVectors(UP_AXIS, tempArcDir);
            tempScaleVec.set(radius, segLen + radius * 0.4, radius);
            tempMatrix.compose(tempArcMid, tempArcQuat, tempScaleVec);
            spareCableMesh.setMatrixAt(spareSegIdx, tempMatrix);
            spareCableMesh.setColorAt(spareSegIdx, tempColor);
            spareSegIdx++;
          }
          if (sc.state === "ready" && spareBeadIdx < SPARE_CABLE_BEAD_CAPACITY) {
            // Smooth moving traffic bead along lit data cable
            const pts = line.points;
            const segCount = Math.max(1, pts.length - 1);
            const tRaw = (realTime * 0.72 + lIdx * 0.45) % 1;
            const scaled = tRaw * segCount;
            const segI = Math.min(segCount - 1, Math.floor(scaled));
            const localT = scaled - segI;
            tempArcVec.lerpVectors(pts[segI]!, pts[segI + 1]!, localT);
            dummyObj.position.copy(tempArcVec);
            dummyObj.rotation.set(0, 0, 0);
            dummyObj.scale.setScalar(radius * 2.1);
            dummyObj.updateMatrix();
            spareCableBeadMesh.setMatrixAt(spareBeadIdx, dummyObj.matrix);
            tempHighlightColor.set(line.colorHex).lerp(tempStorageColor2.set("#ffffff"), 0.52);
            spareCableBeadMesh.setColorAt(spareBeadIdx, tempHighlightColor);
            spareBeadIdx++;
          }
        }
      }
    }
    spareCableMesh.count = spareSegIdx;
    if (spareSegIdx > 0) {
      spareCableMesh.instanceMatrix.needsUpdate = true;
      if (spareCableMesh.instanceColor) {
        spareCableMesh.instanceColor.needsUpdate = true;
      }
    }
    spareCableBeadMesh.count = spareBeadIdx;
    if (spareBeadIdx > 0) {
      spareCableBeadMesh.instanceMatrix.needsUpdate = true;
      if (spareCableBeadMesh.instanceColor) {
        spareCableBeadMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  function checkAutoFollow(): void {
    if (!autoFollow || !currentSnapshot || !currentLayout) return;

    const nodeCandidate = pickAutoFollowNodeId(
      currentSnapshot.nodes,
      anim.getRecentActiveNodes(),
      followedNodeId,
    );
    const candidate =
      nodeCandidate ??
      (currentSnapshot.storage
        ? storageTracker.pickStorageAutoFollowNodeId(currentSnapshot, followedNodeId)
        : null);

    const activeMoves = candidate ? anim.getActiveMovesForNode(candidate) : [];
    const groupCarries = candidate
      ? doesNodeGroupCarryInstances(candidate, currentSnapshot, activeMoves)
      : false;
    const nextSignature = buildFollowSignature(
      candidate,
      currentSnapshot,
      currentVmLayout,
      activeMoves,
      groupCarries,
    );

    if (nextSignature !== lastFollowSignature) {
      followedNodeId = candidate;
      lastFollowSignature = nextSignature;

      if (candidate) {
        const framing = computeAutoFollowFraming(
          candidate,
          currentSnapshot,
          currentLayout,
          lastViewportAspect,
          currentVmLayout ?? undefined,
          activeMoves,
          groupCarries,
          {
            selfHealBannerTopY: selfHealHudPlacementsCache?.topExtentY,
            insets: normalizedSafeInsets,
          },
        );
        if (framing) {
          const durations = computeVisualDurations(playbackSpeed);
          startCameraTween(framing, durations.cameraFollowSeconds, true);
        }
      } else if (currentSnapshot.finished || currentSnapshot.simSeconds <= 1) {
        const framing = computePresetCameraFraming(
          activePreset,
          currentLayout,
          currentSnapshot.nodes,
          lastViewportAspect,
          currentVmLayout ?? undefined,
          getPresetFramingOptions(currentSnapshot),
        );
        startCameraTween(framing, 0.85, true);
      }
    }
  }

  // Render loop
  let disposed = false;
  let rafId = 0;
  let lastFrameMs = performance.now();

  const tick = (nowMs: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);

    const rawDtSec = (nowMs - lastFrameMs) / 1000;
    const dt = clamp(rawDtSec, 0, 0.1);
    lastFrameMs = nowMs;

    const isTabVisible =
      typeof document === "undefined" || document.visibilityState !== "hidden";
    const fpsSample = fpsMonitor.recordFrame(rawDtSec, room.getStyle(), isTabVisible);
    if (fpsSample.shouldFallback && fpsSample.nextStyle && fpsSample.message) {
      applyRoomStyle(fpsSample.nextStyle);
      options?.onRoomStyleAutoFallback?.(fpsSample.nextStyle, fpsSample.message);
    }

    if (cameraTween) {
      cameraTween.elapsed += dt;
      const t = easeInOutCubic(cameraTween.elapsed / cameraTween.duration);
      camera.position.lerpVectors(cameraTween.fromPos, cameraTween.toPos, t);
      controls.target.lerpVectors(
        cameraTween.fromTarget,
        cameraTween.toTarget,
        t,
      );
      if (cameraTween.elapsed >= cameraTween.duration) {
        cameraTween = null;
      }
    }

    controls.update();
    clampCameraToHall(camera.position, controls.target);

    const { pods, flightArcs, dissolvingPods, dissolvingLabels } = anim.step(
      dt,
      currentSnapshot,
      targetPodPositions,
      targetPodScales,
    );
    room.step(anim.getRealTime());
    guestVmTracker.step(dt);
    networkTracker.step(dt);
    storageTracker.step(dt);
    activeVmHaHopsCache = selfHealTracker.step(dt);
    const capStep = capacityTracker.step(dt);
    activePreemptedFadeOutsCache = capStep.preemptedFadeOuts;
    activeEvictedPopOutsCache = capStep.evictedPopOuts;
    renderedPodsCache = pods;

    if (currentSnapshot) {
      applyServerStates(currentSnapshot);
      applyVmStates(currentSnapshot);
      applyNetworkDevices(currentSnapshot);
    }
    renderPodsAndArcs(pods, flightArcs);
    renderGuestVms(currentSnapshot, dt);
    renderTrustLinks();
    renderNetworkOverlay();
    renderStorageVisuals(currentSnapshot);
    renderSelfHealVisuals(currentSnapshot, pods);
    renderCapacityVisuals(currentSnapshot, pods);
    renderVipFlags(currentSnapshot);
    renderZoneModeBanner(currentSnapshot);
    renderDissolveEffects(dissolvingPods, dissolvingLabels);

    renderer.render(scene, camera);
    lastDrawCalls = renderer.info?.render?.calls ?? 0;
  };
  rafId = requestAnimationFrame(tick);

  // Public SceneController API
  return {
    update(snapshot: ClusterSnapshot): void {
      if (disposed) return;
      currentSnapshot = snapshot;

      const topoKey = computeTopologyKey(snapshot);
      if (topoKey !== currentTopologyKey) {
        const hadPrevious = currentTopologyKey !== "";
        currentTopologyKey = topoKey;
        currentVmTopologyKey = "";
        if (hadPrevious) {
          anim.reset();
          guestVmTracker.reset();
          networkTracker.reset();
          storageTracker.reset();
          selfHealTracker.reset();
          capacityTracker.reset();
          hasFramedInitial = false;
          userHasManuallyOrbited = false;
        }
        buildTopology(snapshot);
      }

      if (!networkOverlayExplicit) {
        networkOverlayOn = Boolean(snapshot.network || snapshot.storage);
      }

      const vmTopoKey = computeVmTopologyKey(snapshot);
      if (vmTopoKey !== currentVmTopologyKey) {
        currentVmTopologyKey = vmTopoKey;
        rebuildVmLayer(snapshot);
      }

      if (currentLayout) {
        const useCapacityMode = hasCapacityData(snapshot);
        capacityPendingTrayCache = useCapacityMode
          ? computeCapacityPendingTrayLayout(currentLayout)
          : null;
        const capTray = capacityPendingTrayCache;
        const placements = computeAllPodPlacements(
          snapshot,
          currentLayout,
          currentVmLayout ?? undefined,
          capTray
            ? (idx, total) => computeCapacityPendingPodPosition(capTray, idx, total)
            : undefined,
        );
        targetPodPositions = placements.targets;
        targetPodScales = placements.scales;
        anim.syncSnapshot(
          snapshot,
          currentLayout,
          targetPodPositions,
          currentVmLayout,
          targetPodScales,
        );
        guestVmTracker.syncSnapshot(snapshot);
        networkTracker.syncSnapshot(snapshot, currentLayout);
        storageTracker.syncSnapshot(snapshot);
        selfHealTracker.syncSnapshot(snapshot, currentVmLayout);
        capacityTracker.syncSnapshot(snapshot, targetPodPositions);
        activeVmHaHopsCache = selfHealTracker.getActiveVmHaHops();
        refreshNetworkLinksCache(snapshot);
        refreshStorageCaches(snapshot);
        refreshSelfHealCaches(snapshot);

        const hasCmdLog = hasCommandOperationLog(snapshot);
        if (!hasFramedInitial) {
          hasFramedInitial = true;
          framedWithCommandLog = hasCmdLog;
          const framing = computePresetCameraFraming(
            activePreset,
            currentLayout,
            snapshot.nodes,
            lastViewportAspect,
            currentVmLayout ?? undefined,
            getPresetFramingOptions(snapshot),
          );
          camera.position.copy(framing.position);
          controls.target.copy(framing.target);
          controls.update();
          clampCameraToHall(camera.position, controls.target);
        } else if (
          !framedWithCommandLog &&
          hasCmdLog &&
          !autoFollow &&
          !userHasManuallyOrbited &&
          snapshot.simSeconds <= 1
        ) {
          framedWithCommandLog = true;
          const framing = computePresetCameraFraming(
            activePreset,
            currentLayout,
            snapshot.nodes,
            lastViewportAspect,
            currentVmLayout ?? undefined,
            {
              ...getPresetFramingOptions(snapshot),
              hasCommandLog: true,
            },
          );
          camera.position.copy(framing.position);
          controls.target.copy(framing.target);
          controls.update();
          clampCameraToHall(camera.position, controls.target);
        }
      }

      updatePendingVisuals(snapshot);
      refreshTrustLinksCache(snapshot);
      renderStorageVisuals(snapshot);
      renderSelfHealVisuals(snapshot, renderedPodsCache);
      renderCapacityVisuals(snapshot, renderedPodsCache);
      applyServerStates(snapshot);
      applyVmStates(snapshot);
      applyNetworkDevices(snapshot);
      renderGuestVms(snapshot, 0);
      renderTrustLinks();
      renderNetworkOverlay();
      renderVipFlags(snapshot);
      renderZoneModeBanner(snapshot);
      checkAutoFollow();
    },

    handleEvents(events): void {
      if (disposed) return;
      anim.handleEvents(
        events,
        currentSnapshot,
        currentLayout,
        currentVmLayout,
        capacityPendingTrayCache?.origin ?? null,
      );
      networkTracker.handleEvents(events, currentLayout);
      storageTracker.handleEvents(events, currentSnapshot);
      selfHealTracker.handleEvents(events, currentSnapshot);
      capacityTracker.handleEvents(events, currentSnapshot, currentLayout);
      for (const ev of events) {
        if (ev.type === "drain-blocked") {
          guestVmTracker.recordDrainBlocked(ev.nodeId, ev.workloadId);
        }
      }
      checkAutoFollow();
    },

    setNetworkOverlay(on: boolean): void {
      if (disposed) return;
      networkOverlayExplicit = true;
      networkOverlayOn = Boolean(on);
      if (currentSnapshot) {
        refreshNetworkLinksCache(currentSnapshot);
      }
      renderNetworkOverlay();
    },

    setRoomStyle(style: RoomStyle): void {
      if (disposed) return;
      applyRoomStyle(style);
    },

    setSafeViewportInsets(insets: SafeViewportInsetsPx): void {
      if (disposed) return;
      const next: SafeViewportInsetsPx = {
        top: Number.isFinite(insets.top) ? Math.max(0, insets.top) : 0,
        right: Number.isFinite(insets.right) ? Math.max(0, insets.right) : 0,
        bottom: Number.isFinite(insets.bottom) ? Math.max(0, insets.bottom) : 0,
        left: Number.isFinite(insets.left) ? Math.max(0, insets.left) : 0,
      };
      if (
        safeInsetsPx &&
        Math.abs(safeInsetsPx.top - next.top) < 1 &&
        Math.abs(safeInsetsPx.right - next.right) < 1 &&
        Math.abs(safeInsetsPx.bottom - next.bottom) < 1 &&
        Math.abs(safeInsetsPx.left - next.left) < 1
      ) {
        return;
      }
      const hadPreviousInsets = safeInsetsPx !== null;
      safeInsetsPx = next;
      recomputeNormalizedSafeInsets();
      // Snap cleanly on initial layout measurement so first paint has zero camera jump
      const snapImmediately =
        !hadPreviousInsets ||
        Boolean(currentSnapshot && currentSnapshot.simSeconds <= 0.1 && !cameraTween);
      reframeForSafeInsets(snapImmediately);
    },

    getPerformanceStats(): ScenePerformanceStats {
      return {
        fps: fpsMonitor.getFps(),
        drawCalls: lastDrawCalls,
        roomStyle: room.getStyle(),
        textureInitMs: Math.round(startupTextureInitMs * 10) / 10,
      };
    },

    setCameraPreset(preset: CameraPreset): void {
      if (disposed) return;
      activePreset = preset;
      autoFollow = false;
      userHasManuallyOrbited = false;
      followedNodeId = null;
      lastFollowSignature = "";
      if (!currentLayout || !currentSnapshot) return;
      const framing = computePresetCameraFraming(
        preset,
        currentLayout,
        currentSnapshot.nodes,
        lastViewportAspect,
        currentVmLayout ?? undefined,
        getPresetFramingOptions(currentSnapshot),
      );
      const durations = computeVisualDurations(playbackSpeed);
      startCameraTween(framing, durations.cameraPresetSeconds, false);
    },

    setAutoFollow(on: boolean): void {
      if (disposed) return;
      autoFollow = on;
      lastFollowSignature = "";
      if (on) {
        userHasManuallyOrbited = false;
        followOffMarkerNodeId = null;
        if (currentSnapshot && currentLayout) {
          const nodeCandidate = pickAutoFollowNodeId(
            currentSnapshot.nodes,
            anim.getRecentActiveNodes(),
            null,
          );
          const candidate =
            nodeCandidate ??
            (currentSnapshot.storage
              ? storageTracker.pickStorageAutoFollowNodeId(currentSnapshot, null)
              : null);
          followedNodeId = candidate;
          if (candidate) {
            const activeMoves = anim.getActiveMovesForNode(candidate);
            const groupCarries = doesNodeGroupCarryInstances(
              candidate,
              currentSnapshot,
              activeMoves,
            );
            lastFollowSignature = buildFollowSignature(
              candidate,
              currentSnapshot,
              currentVmLayout,
              activeMoves,
              groupCarries,
            );
            const framing = computeAutoFollowFraming(
              candidate,
              currentSnapshot,
              currentLayout,
              lastViewportAspect,
              currentVmLayout ?? undefined,
              activeMoves,
              groupCarries,
              {
                selfHealBannerTopY: selfHealHudPlacementsCache?.topExtentY,
                insets: normalizedSafeInsets,
              },
            );
            if (framing) {
              const durations = computeVisualDurations(playbackSpeed);
              startCameraTween(framing, durations.cameraFollowSeconds, true);
            }
          }
        }
      } else {
        followedNodeId = null;
        if (cameraTween?.isFollowTween) {
          cameraTween = null;
        }
      }
    },

    setPlaybackSpeed(speed: number): void {
      if (disposed) return;
      playbackSpeed = Number.isFinite(speed) ? Math.max(1, speed) : 1;
      anim.setPlaybackSpeed(playbackSpeed);
      guestVmTracker.setPlaybackSpeed(playbackSpeed);
      networkTracker.setPlaybackSpeed(playbackSpeed);
      storageTracker.setPlaybackSpeed(playbackSpeed);
      selfHealTracker.setPlaybackSpeed(playbackSpeed);
      capacityTracker.setPlaybackSpeed(playbackSpeed);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      controls.removeEventListener("start", handleControlsStart);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      controls.dispose();

      clearTopology();
      room.dispose();

      aisleStripGeo.dispose();
      aisleStripMat.dispose();
      railTex.dispose();
      blankingTex.dispose();
      front1UTex.dispose();
      front2UTex.dispose();
      cordonTagTex.dispose();
      hazardStripeTex.dispose();
      faultBadgeTex.dispose();
      noNetworkBadgeTex.dispose();
      downLinkMarkerTex.dispose();
      podTex.dispose();
      unreachablePodTex.dispose();
      frozenPodTex.dispose();
      suspectPodTex.dispose();
      crashedPodTex.dispose();
      podQosGuaranteedTex.dispose();
      podQosBurstableTex.dispose();
      podQosBestEffortTex.dispose();
      priorityChevron1Tex.dispose();
      priorityChevron2Tex.dispose();
      evictedHuskTex.dispose();
      writingOsTagTex.dispose();
      updatingTagTex.dispose();
      postTagTex.dispose();
      rebootTagTex.dispose();
      notReadyTagTex.dispose();
      powerOffTagTex.dispose();
      bmcPowerTagTex.dispose();
      firmwarePostTagTex.dispose();
      installingOsTagTex.dispose();
      joiningTagTex.dispose();

      rewindBannerGeo.dispose();
      rewindBannerMat.dispose();
      rewindBannerTexture.texture.dispose();
      for (const slot of dissolvePodPool) {
        slot.cubeMat.dispose();
        slot.wireMat.dispose();
      }
      for (const slot of dissolveLabelPool) {
        slot.mat.dispose();
        slot.texture.texture.dispose();
      }

      pendingPedestalGeo.dispose();
      pendingBaseGeo.dispose();
      pendingPedestalMat.dispose();
      pendingPadGeo.dispose();
      pendingPadMat.dispose();
      pendingRimGeo.dispose();
      pendingRimMat.dispose();
      pendingSignStandGeo.dispose();
      pendingSignStandMat.dispose();
      pendingSignGeo.dispose();
      pendingSignMat.dispose();
      pendingSignTex.texture.dispose();

      podGeo.dispose();
      podMat.dispose();
      podInstancedMesh.dispose();
      unreachablePodMat.dispose();
      unreachablePodMesh.dispose();
      terminatingPodMat.dispose();
      terminatingPodMesh.dispose();
      terminatingCageGeo.dispose();
      terminatingCageMat.dispose();
      terminatingCageMesh.dispose();
      frozenPodMat.dispose();
      frozenPodMesh.dispose();
      frozenCageMat.dispose();
      frozenCageMesh.dispose();
      suspectPodMat.dispose();
      suspectPodMesh.dispose();
      suspectCageMat.dispose();
      suspectCageMesh.dispose();
      crashedPodMat.dispose();
      crashedPodMesh.dispose();
      crashedCageMat.dispose();
      crashedCageMesh.dispose();
      podGuaranteedMat.dispose();
      podGuaranteedMesh.dispose();
      podBurstableMat.dispose();
      podBurstableMesh.dispose();
      podBestEffortMat.dispose();
      podBestEffortMesh.dispose();
      priorityChevronGeo.dispose();
      priorityChevron1Mat.dispose();
      priorityChevron1Mesh.dispose();
      priorityChevron2Mat.dispose();
      priorityChevron2Mesh.dispose();

      capTrayLedgeGeo.dispose();
      capTrayLedgeMat.dispose();
      capTrayRimGeo.dispose();
      capTrayRimMat.dispose();
      capTrayHeaderGeo.dispose();
      capTrayHeaderMat.dispose();
      capTrayHeaderTex?.texture.dispose();
      qosLegendGeo.dispose();
      qosLegendMat.dispose();
      qosLegendTex?.texture.dispose();
      pendingReasonChipGeo.dispose();
      for (const slot of pendingReasonChipPool) {
        slot.mat.dispose();
        slot.texture?.texture.dispose();
      }
      evictedHuskMat.dispose();
      evictedHuskMesh.dispose();
      evictedPileBadgeGeo.dispose();
      for (const slot of evictedPileBadgePool) {
        slot.mat.dispose();
        slot.texture?.texture.dispose();
      }
      for (const slot of oomBadgePool) {
        slot.mat.dispose();
        slot.texture?.texture.dispose();
      }
      for (const slot of preemptedPodPool) {
        slot.cubeMat.dispose();
        slot.wireMat.dispose();
      }
      for (const slot of preemptedLabelPool) {
        slot.mat.dispose();
        slot.texture?.texture.dispose();
      }
      hpaGaugeGeo.dispose();
      for (const slot of hpaGaugePool) {
        slot.mat.dispose();
        slot.texture?.texture.dispose();
      }
      spareCableMat.dispose();
      spareCableMesh.dispose();
      spareCableBeadMat.dispose();
      spareCableBeadMesh.dispose();

      selfHealBannerGeo.dispose();
      selfHealBannerMat.dispose();
      selfHealBannerTexture?.texture.dispose();
      rackAzCapacityPillGeo.dispose();
      for (const slot of crashBadgePool) {
        slot.mat.dispose();
        slot.texture?.texture.dispose();
      }
      haHopBeamMat.dispose();
      haHopSegmentMesh.dispose();
      haHopHeadMesh.dispose();

      storageUnitBoxGeo.dispose();
      storageUnitPlaneGeo.dispose();
      storageBayHitMat.dispose();
      storageRecoveryPathMat.dispose();
      storageRecoveryBeadMat.dispose();
      storageRecoveryPathMesh.dispose();
      storageRecoveryBeadMesh.dispose();
      copyCountBannerGeo.dispose();
      copyCountBannerMat.dispose();
      copyCountBannerTexture?.texture.dispose();
      nooutBannerGeo.dispose();
      nooutBannerMat.dispose();
      nooutBannerTexture?.texture.dispose();
      rackStoragePillGeo.dispose();

      networkCableGeo.dispose();
      networkBeadGeo.dispose();
      networkCableActiveMat.dispose();
      networkCableDimMat.dispose();
      networkBeadMat.dispose();
      networkCableActiveMesh.dispose();
      networkCableDimMesh.dispose();
      networkBeadMesh.dispose();
      downLinkMarkerMat.dispose();
      upstreamPlateGeo.dispose();
      upstreamPlateMat.dispose();
      upstreamWallTex?.dispose();
      zoneModeBannerGeo.dispose();
      zoneModeBannerMat.dispose();
      zoneModeBannerTexture?.texture.dispose();

      evacCageGeo.dispose();
      evacCageMat.dispose();
      evacCageMesh.dispose();

      arcSegmentGeo.dispose();
      flightHeadGeo.dispose();
      arcSegmentMat.dispose();
      flightArcSegmentMesh.dispose();
      flightHeadMesh.dispose();

      guestVmUnitBoxGeo.dispose();
      guestVmUnitPlaneGeo.dispose();
      guestVmSpinnerGeo.dispose();
      migrationBeamCoreMat.dispose();
      migrationBeamGlowMat.dispose();
      migrationBeamBeadMat.dispose();
      migrationBeamCoreMesh.dispose();
      migrationBeamGlowMesh.dispose();
      migrationBeamBeadMesh.dispose();

      trustQuietHubMat.dispose();
      trustActiveMat.dispose();
      trustBrokenMat.dispose();
      trustPulseBeadMat.dispose();
      trustQuietHubMesh.dispose();
      trustActiveMesh.dispose();
      trustBrokenMesh.dispose();
      trustPulseBeadMesh.dispose();
      for (const slot of trustReasonLabelPool) {
        slot.mat.dispose();
        slot.texture?.texture.dispose();
      }

      renderer.dispose();
      wrapper.remove();
    },
  };
}

function createPodInstancedMesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  capacity: number,
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, capacity);
  mesh.count = 0;
  mesh.frustumCulled = false;
  // Initialize identity colors so instanceColor attribute is allocated immediately
  const white = new THREE.Color("#ffffff");
  for (let i = 0; i < capacity; i++) {
    mesh.setColorAt(i, white);
  }
  if (mesh.instanceColor) {
    mesh.instanceColor.needsUpdate = true;
  }
  return mesh;
}

function createDynamicInstancedMesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  capacity: number,
  renderOrder: number,
): THREE.InstancedMesh {
  const mesh = createPodInstancedMesh(geo, mat, capacity);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.renderOrder = renderOrder;
  return mesh;
}

function computeTopologyKey(snapshot: ClusterSnapshot): string {
  const racksPart = snapshot.datacenter.racks
    .map(
      (r) =>
        `${r.id}:${r.label}:${r.floorIndex}:${r.heightU}:${r.zone ?? ""}:${r.kind ?? "compute"}`,
    )
    .join(";");
  const serversPart = snapshot.datacenter.servers
    .map(
      (s) =>
        `${s.id}:${s.rackId}:${s.slotU}:${s.formFactor}:${s.name ?? ""}:${s.zone ?? ""}`,
    )
    .join(";");
  const devicesPart = (snapshot.datacenter.networkDevices ?? [])
    .map(
      (d) =>
        `${d.id}:${d.name}:${d.kind}:${d.rackId}:${d.slotU}:${d.heightU}:${d.portCount}`,
    )
    .join(";");
  const bareMetalRoles = snapshot.nodes
    .filter((n) => !n.hostServerId)
    .map((n) => `${n.id}:${n.role}`)
    .join(";");
  return `${racksPart}|${serversPart}|${devicesPart}|${bareMetalRoles}`;
}

function computeVmTopologyKey(snapshot: ClusterSnapshot): string {
  return snapshot.nodes
    .filter((n) => n.hostServerId)
    .map((n) => `${n.id}:${n.hostServerId ?? ""}:${n.role}`)
    .join(";");
}

function createRackVisual(
  rp: RackPlacement,
  snapshot: ClusterSnapshot,
  railTex: THREE.CanvasTexture,
  anisotropy: number,
  disposables: { dispose: () => void }[],
): RackVisual {
  const group = new THREE.Group();
  group.position.set(rp.centerX, 0, 0);

  const innerHeight = Math.max(4, rp.displayHeightU) * rp.uHeight;
  const frameMat = new THREE.MeshStandardMaterial({
    color: "#1b2434",
    roughness: 0.58,
    metalness: 0.42,
  });
  const backMat = new THREE.MeshStandardMaterial({
    color: "#090d14",
    roughness: 0.85,
    metalness: 0.15,
  });
  const railMat = new THREE.MeshStandardMaterial({
    map: railTex,
    roughness: 0.55,
    metalness: 0.45,
  });
  disposables.push(frameMat, backMat, railMat);

  // Plinth base
  const plinthGeo = new THREE.BoxGeometry(RACK_WIDTH, PLINTH_HEIGHT, RACK_DEPTH);
  const plinth = new THREE.Mesh(plinthGeo, frameMat);
  plinth.position.y = PLINTH_HEIGHT * 0.5;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  group.add(plinth);
  disposables.push(plinthGeo);

  // Top header crown
  const headerGeo = new THREE.BoxGeometry(RACK_WIDTH, HEADER_HEIGHT, RACK_DEPTH);
  const header = new THREE.Mesh(headerGeo, frameMat);
  header.position.y = PLINTH_HEIGHT + innerHeight + HEADER_HEIGHT * 0.5;
  header.castShadow = true;
  group.add(header);
  disposables.push(headerGeo);

  // Left & Right side pillars
  const pillarW = (RACK_WIDTH - RACK_INNER_WIDTH) * 0.5;
  const pillarGeo = new THREE.BoxGeometry(pillarW, innerHeight, RACK_DEPTH);
  const leftPillar = new THREE.Mesh(pillarGeo, frameMat);
  leftPillar.position.set(
    -RACK_WIDTH * 0.5 + pillarW * 0.5,
    PLINTH_HEIGHT + innerHeight * 0.5,
    0,
  );
  leftPillar.castShadow = true;
  const rightPillar = new THREE.Mesh(pillarGeo, frameMat);
  rightPillar.position.set(
    RACK_WIDTH * 0.5 - pillarW * 0.5,
    PLINTH_HEIGHT + innerHeight * 0.5,
    0,
  );
  rightPillar.castShadow = true;
  group.add(leftPillar, rightPillar);
  disposables.push(pillarGeo);

  // Front vertical U-notch rails
  const railGeo = new THREE.PlaneGeometry(pillarW * 0.82, innerHeight);
  const leftRail = new THREE.Mesh(railGeo, railMat);
  leftRail.position.set(
    -RACK_WIDTH * 0.5 + pillarW * 0.5,
    PLINTH_HEIGHT + innerHeight * 0.5,
    RACK_DEPTH * 0.5 + 0.004,
  );
  const rightRail = new THREE.Mesh(railGeo, railMat);
  rightRail.position.set(
    RACK_WIDTH * 0.5 - pillarW * 0.5,
    PLINTH_HEIGHT + innerHeight * 0.5,
    RACK_DEPTH * 0.5 + 0.004,
  );
  rightRail.scale.x = -1;
  group.add(leftRail, rightRail);
  disposables.push(railGeo);

  // Dark recessed interior back panel
  const backGeo = new THREE.BoxGeometry(
    RACK_INNER_WIDTH,
    innerHeight,
    0.06,
  );
  const back = new THREE.Mesh(backGeo, backMat);
  back.position.set(0, PLINTH_HEIGHT + innerHeight * 0.5, -RACK_DEPTH * 0.44);
  group.add(back);
  disposables.push(backGeo);

  // Subtle vertical interior accent strip
  const accentMat = new THREE.MeshBasicMaterial({ color: "#1e293b" });
  const accentGeo = new THREE.BoxGeometry(0.02, innerHeight * 0.96, 0.02);
  const accentLeft = new THREE.Mesh(accentGeo, accentMat);
  accentLeft.position.set(
    -RACK_INNER_WIDTH * 0.49,
    PLINTH_HEIGHT + innerHeight * 0.5,
    RACK_DEPTH * 0.46,
  );
  const accentRight = new THREE.Mesh(accentGeo, accentMat);
  accentRight.position.set(
    RACK_INNER_WIDTH * 0.49,
    PLINTH_HEIGHT + innerHeight * 0.5,
    RACK_DEPTH * 0.46,
  );
  group.add(accentLeft, accentRight);
  disposables.push(accentGeo, accentMat);

  // Determine rack role accent from nodes hosted in this rack
  const serverIdsInRack = new Set(
    snapshot.datacenter.servers
      .filter((s) => s.rackId === rp.rack.id)
      .map((s) => s.id),
  );
  const hasCp = snapshot.nodes.some(
    (n) => serverIdsInRack.has(n.hostServerId ?? n.id) && n.role === "control-plane",
  );
  const accentHex =
    rp.rack.kind === "network"
      ? NETWORK_COLORS.rackNetAccent
      : hasCp
        ? "#38bdf8"
        : STATUS_COLORS.oldVersion;

  const headerTex = createRackHeaderTexture(
    rp.rack.label,
    accentHex,
    anisotropy,
    rp.rack.zone,
  );
  const headerPlateMat = new THREE.MeshBasicMaterial({ map: headerTex });
  const headerPlateGeo = new THREE.PlaneGeometry(RACK_WIDTH * 0.88, 0.26);
  const headerPlate = new THREE.Mesh(headerPlateGeo, headerPlateMat);
  headerPlate.position.set(
    0,
    PLINTH_HEIGHT + innerHeight + HEADER_HEIGHT * 0.5,
    RACK_DEPTH * 0.5 + 0.008,
  );
  group.add(headerPlate);
  disposables.push(headerPlateGeo, headerPlateMat);

  // Also mount a sleek rack-zone label right above the highest occupied server on full-height bare-metal racks
  // so occupied-U presets clearly identify Rack A / Rack B / Rack C (plus zone) without touching rack-top switches.
  if (!rp.hasVms && rp.rack.kind !== "network" && serverIdsInRack.size > 0) {
    const rackServers = snapshot.datacenter.servers.filter(
      (s) => s.rackId === rp.rack.id,
    );
    let maxServerTopU = 0;
    for (const s of rackServers) {
      const spanU = s.formFactor === "2U" ? 2 : 1;
      maxServerTopU = Math.max(maxServerTopU, s.slotU + spanU - 1);
    }
    const maxServerTopY =
      rp.innerBottomY + (maxServerTopU - rp.startU + 1) * rp.uHeight;
    let minDeviceBottomY = PLINTH_HEIGHT + innerHeight;
    for (const d of snapshot.datacenter.networkDevices ?? []) {
      if (d.rackId !== rp.rack.id) continue;
      const dBottomY = rp.innerBottomY + (d.slotU - rp.startU) * rp.uHeight;
      minDeviceBottomY = Math.min(minDeviceBottomY, dBottomY);
    }
    if (maxServerTopY + 0.36 < minDeviceBottomY) {
      const zoneLabelGeo = new THREE.PlaneGeometry(RACK_INNER_WIDTH * 0.72, 0.24);
      const zoneLabel = new THREE.Mesh(zoneLabelGeo, headerPlateMat);
      zoneLabel.position.set(
        0,
        maxServerTopY + 0.20,
        RACK_DEPTH * 0.5 + 0.018,
      );
      group.add(zoneLabel);
      disposables.push(zoneLabelGeo);
    }
  }

  return {
    rackId: rp.rack.id,
    centerX: rp.centerX,
    group,
    headerMat: headerPlateMat,
    headerTex,
    lastHeaderKey: `${rp.rack.label}|${rp.rack.zone ?? ""}|${accentHex}`,
    accentMat,
  };
}

function createVmVisual(
  vp: VmPlacement,
  node: NodeState,
  snapshot: ClusterSnapshot,
  hasTwoRows: boolean,
  anisotropy: number,
  disposables: { dispose: () => void }[],
): VmVisual {
  const group = new THREE.Group();
  group.position.set(vp.centerX, vp.centerY, vp.centerZ);

  const bodyGroup = new THREE.Group();
  group.add(bodyGroup);

  const bodyGeo = new THREE.BoxGeometry(vp.width, vp.height, vp.depth);
  const bodyMat = new THREE.MeshStandardMaterial({
    color: "#1c2638",
    roughness: 0.48,
    metalness: 0.3,
    transparent: true,
    opacity: 1,
  });
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyGroup.add(bodyMesh);
  disposables.push(bodyGeo, bodyMat);

  const plateTexture = createVmBlockTexture(anisotropy);
  const initIsNew = isNodeNewVersion(node, snapshot.fromVersion, snapshot.toVersion);
  const initFailed = isNodeFailedState(node);
  drawVmBlockPlate(
    plateTexture,
    node.name,
    node.version,
    initIsNew,
    node.lifecycle,
    initFailed,
  );

  const plateGeo = new THREE.PlaneGeometry(vp.width * 0.96, vp.height * 0.94);
  const plateMat = new THREE.MeshBasicMaterial({
    map: plateTexture.texture,
    transparent: true,
    opacity: 1,
  });
  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.position.set(0, 0, vp.depth * 0.5 + 0.003);
  bodyGroup.add(plateMesh);
  disposables.push(plateGeo, plateMat);

  // Wireframe ghost box shown when VM dissolves/materializes during recreate
  const ghostBaseGeo = new THREE.BoxGeometry(
    vp.width * 1.03,
    vp.height * 1.03,
    vp.depth * 1.03,
  );
  const ghostEdgesGeo = new THREE.EdgesGeometry(ghostBaseGeo);
  ghostBaseGeo.dispose();
  const ghostMat = new THREE.LineBasicMaterial({
    color: "#38bdf8",
    transparent: true,
    opacity: 0,
  });
  const ghostLine = new THREE.LineSegments(ghostEdgesGeo, ghostMat);
  ghostLine.visible = false;
  group.add(ghostLine);
  disposables.push(ghostEdgesGeo, ghostMat);

  // Perimeter status outline (working amber / recreating cyan / failed red / ready green)
  const outlineGroup = new THREE.Group();
  outlineGroup.position.z = vp.depth * 0.5 + 0.008;
  outlineGroup.visible = false;
  bodyGroup.add(outlineGroup);

  const outW = vp.width + 0.036;
  const outH = vp.height + 0.036;
  const barT = 0.02;
  const hBarGeo = new THREE.PlaneGeometry(outW, barT);
  const vBarGeo = new THREE.PlaneGeometry(barT, outH);
  const outlineMats: THREE.MeshBasicMaterial[] = [];

  for (const [x, y, geo] of [
    [0, outH * 0.5, hBarGeo],
    [0, -outH * 0.5, hBarGeo],
    [-outW * 0.5, 0, vBarGeo],
    [outW * 0.5, 0, vBarGeo],
  ] as const) {
    const mat = new THREE.MeshBasicMaterial({ color: STATUS_COLORS.working });
    const bar = new THREE.Mesh(geo, mat);
    bar.position.set(x, y, 0);
    outlineGroup.add(bar);
    outlineMats.push(mat);
    disposables.push(mat);
  }
  disposables.push(hBarGeo, vBarGeo);

  // Zoomed-out Follow:Off outer glowing beacon perimeter
  const followGlowGroup = new THREE.Group();
  followGlowGroup.position.z = vp.depth * 0.5 + 0.016;
  followGlowGroup.visible = false;
  bodyGroup.add(followGlowGroup);

  const glowW = vp.width + 0.088;
  const glowH = vp.height + 0.088;
  const glowT = 0.042;
  const gHBarGeo = new THREE.PlaneGeometry(glowW, glowT);
  const gVBarGeo = new THREE.PlaneGeometry(glowT, glowH);
  const followGlowMats: THREE.MeshBasicMaterial[] = [];
  for (const [x, y, geo] of [
    [0, glowH * 0.5, gHBarGeo],
    [0, -glowH * 0.5, gHBarGeo],
    [-glowW * 0.5, 0, gVBarGeo],
    [glowW * 0.5, 0, gVBarGeo],
  ] as const) {
    const mat = new THREE.MeshBasicMaterial({ color: "#38bdf8" });
    const bar = new THREE.Mesh(geo, mat);
    bar.position.set(x, y, 0);
    followGlowGroup.add(bar);
    followGlowMats.push(mat);
    disposables.push(mat);
  }
  disposables.push(gHBarGeo, gVBarGeo);

  // Zoomed-out Follow:Off floating step label
  const followMarkerTexture = createFollowMarkerTexture(anisotropy);
  const markerW = Math.max(vp.width * 1.24, 1.42);
  const markerH = markerW * (128 / 600);
  const followMarkerGeo = new THREE.PlaneGeometry(markerW, markerH);
  const followMarkerMat = new THREE.MeshBasicMaterial({
    map: followMarkerTexture.texture,
    transparent: true,
  });
  const followMarkerMesh = new THREE.Mesh(followMarkerGeo, followMarkerMat);
  followMarkerMesh.position.set(0, vp.height * 0.5 + 0.24, vp.depth * 0.5 + 0.16);
  followMarkerMesh.renderOrder = 25;
  followMarkerMesh.visible = false;
  group.add(followMarkerMesh);
  disposables.push(followMarkerGeo, followMarkerMat);

  // Small activity label tag from NodeState.activity
  const activityTexture = createVmActivityTexture(anisotropy);
  const actW = Math.max(vp.width * 1.06, 0.72);
  const actH = 0.132;
  const activityGeo = new THREE.PlaneGeometry(actW, actH);
  const activityMat = new THREE.MeshBasicMaterial({
    map: activityTexture.texture,
    transparent: true,
  });
  const activityMesh = new THREE.Mesh(activityGeo, activityMat);
  const placeAbove = vp.row === 0 && hasTwoRows;
  activityMesh.position.set(
    0,
    placeAbove ? vp.height * 0.5 + 0.072 : -vp.height * 0.5 - 0.064,
    vp.depth * 0.5 + 0.042,
  );
  activityMesh.visible = false;
  group.add(activityMesh);
  disposables.push(activityGeo, activityMat);

  // Dedicated VM Trust Badge overlay on bottom half of VM face (lazy texture, hidden unless node.trust is present)
  const trustBadgeGeo = new THREE.PlaneGeometry(vp.width * 0.94, vp.height * 0.46);
  const trustBadgeMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 1,
  });
  const trustBadgeMesh = new THREE.Mesh(trustBadgeGeo, trustBadgeMat);
  trustBadgeMesh.position.set(0, -vp.height * 0.22, vp.depth * 0.5 + 0.011);
  trustBadgeMesh.renderOrder = 8;
  trustBadgeMesh.visible = false;
  bodyGroup.add(trustBadgeMesh);
  disposables.push(trustBadgeGeo, trustBadgeMat);

  // Dedicated two-layer timeline strip above a dead/recovering worker VM (lazy texture, hidden unless selfHealing present)
  const twoLayerW = Math.min(1.72, Math.max(vp.width * 1.48, 1.42));
  const twoLayerH = twoLayerW * (152 / 768);
  const twoLayerStripGeo = new THREE.PlaneGeometry(twoLayerW, twoLayerH);
  const twoLayerStripMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.98,
    depthTest: false,
  });
  const twoLayerStripMesh = new THREE.Mesh(twoLayerStripGeo, twoLayerStripMat);
  twoLayerStripMesh.position.set(0, vp.height * 0.5 + 0.30, vp.depth * 0.5 + 0.18);
  twoLayerStripMesh.renderOrder = 29;
  twoLayerStripMesh.visible = false;
  group.add(twoLayerStripMesh);
  disposables.push(twoLayerStripGeo, twoLayerStripMat);

  // Invisible hit-test plane for hover tooltip
  const hitGeo = new THREE.PlaneGeometry(vp.width + 0.04, vp.height + 0.04);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.position.z = vp.depth * 0.5 + 0.025;
  hitMesh.userData["nodeId"] = vp.nodeId;
  group.add(hitMesh);
  disposables.push(hitGeo, hitMat);

  return {
    nodeId: vp.nodeId,
    placement: vp,
    group,
    bodyGroup,
    bodyMat,
    plateMat,
    plateTexture,
    lastPlateKey: `${node.name}|${node.version}|${initIsNew ? "1" : "0"}|${node.lifecycle}|${initFailed ? "1" : "0"}|V`,
    ghostLine,
    ghostMat,
    outlineGroup,
    outlineMats,
    followGlowGroup,
    followGlowMats,
    followMarkerMesh,
    followMarkerMat,
    followMarkerTexture,
    lastFollowMarkerKey: "",
    activityMesh,
    activityMat,
    activityTexture,
    lastActivityKey: "",
    trustBadgeMesh,
    trustBadgeMat,
    trustBadgeTexture: null,
    lastTrustBadgeKey: "",
    twoLayerStripMesh,
    twoLayerStripMat,
    twoLayerStripTexture: null,
    lastTwoLayerKey: "",
    hitMesh,
  };
}

function createServerVisual(
  sp: ServerPlacement,
  node: NodeState | undefined,
  snapshot: ClusterSnapshot,
  shared: {
    front1UTex: THREE.CanvasTexture;
    front2UTex: THREE.CanvasTexture;
    cordonTagTex: THREE.CanvasTexture;
    hazardStripeTex: THREE.CanvasTexture;
    faultBadgeTex: THREE.CanvasTexture;
    noNetworkBadgeTex: THREE.CanvasTexture;
    writingOsTagTex: THREE.CanvasTexture;
    postTagTex: THREE.CanvasTexture;
    rebootTagTex: THREE.CanvasTexture;
    notReadyTagTex: THREE.CanvasTexture;
    anisotropy: number;
  },
  disposables: { dispose: () => void }[],
): ServerVisual {
  const group = new THREE.Group();
  group.position.set(sp.centerX, sp.centerY, 0);

  // Chassis box
  const chassisGeo = new THREE.BoxGeometry(
    RACK_INNER_WIDTH,
    sp.chassisHeight,
    SERVER_DEPTH,
  );
  const chassisMat = new THREE.MeshStandardMaterial({
    color: "#1c2432",
    roughness: 0.48,
    metalness: 0.35,
  });
  const chassis = new THREE.Mesh(chassisGeo, chassisMat);
  chassis.position.z = sp.frontZ - SERVER_DEPTH * 0.5;
  chassis.castShadow = true;
  chassis.receiveShadow = true;
  group.add(chassis);
  disposables.push(chassisGeo, chassisMat);

  // Server front face (drive bays + bezel + recessed plate/LED slots)
  const frontTex =
    sp.server.formFactor === "2U" ? shared.front2UTex : shared.front1UTex;
  const frontGeo = new THREE.PlaneGeometry(RACK_INNER_WIDTH, sp.chassisHeight);
  const frontMat = new THREE.MeshStandardMaterial({
    map: frontTex,
    roughness: 0.45,
    metalness: 0.25,
  });
  const frontFace = new THREE.Mesh(frontGeo, frontMat);
  frontFace.position.z = sp.frontZ + 0.002;
  group.add(frontFace);
  disposables.push(frontGeo, frontMat);

  // Drive bay micro-activity bar
  const driveLedGeo = new THREE.PlaneGeometry(0.56, 0.014);
  const driveLedMat = new THREE.MeshBasicMaterial({ color: "#22c55e" });
  const driveLed = new THREE.Mesh(driveLedGeo, driveLedMat);
  driveLed.position.set(-0.58, -sp.chassisHeight * 0.36, sp.frontZ + 0.008);
  group.add(driveLed);
  disposables.push(driveLedGeo, driveLedMat);

  // Nameplate + Version Badge dynamic canvas plate (sized for projector readability)
  const plateTexture = createNodePlateTexture(sp.server.formFactor, shared.anisotropy);
  const initName = sp.server.name ?? node?.name ?? sp.server.id;
  const initVersion = node?.version ?? snapshot.fromVersion;
  const initIsNew = node
    ? isNodeNewVersion(node, snapshot.fromVersion, snapshot.toVersion)
    : false;
  const initLifecycle = node?.lifecycle ?? "ready";
  const initPower = node?.power ?? "on";
  const initReadyCond = node?.readyCondition;
  let initPlateKey = "";
  if (node) {
    drawNodePlate(
      plateTexture,
      initName,
      initVersion,
      initIsNew,
      initLifecycle,
      initPower,
      initReadyCond,
      node.joined,
    );
    initPlateKey = `${initName}|${initVersion}|${initIsNew ? "1" : "0"}|${initLifecycle}|${initPower}|${initReadyCond ?? ""}|${node.joined === false ? "U" : "J"}|0`;
  } else {
    drawHostPlate(plateTexture, initName, sp.server.zone, 0, false);
  }

  const plateHeight =
    sp.server.formFactor === "2U"
      ? Math.max(sp.chassisHeight * 0.94, 0.286)
      : Math.max(sp.chassisHeight * 0.96, 0.144);
  const plateGeo = new THREE.PlaneGeometry(1.02, plateHeight);
  const plateMat = new THREE.MeshBasicMaterial({
    map: plateTexture.texture,
    transparent: true,
  });
  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.position.set(0.31, 0, sp.frontZ + 0.014);
  group.add(plateMesh);
  disposables.push(plateGeo, plateMat);

  // Health LED (top right ear)
  const ledH = Math.max(sp.chassisHeight * 0.34, 0.044);
  const healthLedGeo = new THREE.BoxGeometry(0.050, ledH, 0.024);
  const healthLedMat = new THREE.MeshBasicMaterial({
    color: STATUS_COLORS.newVersion,
  });
  const healthLed = new THREE.Mesh(healthLedGeo, healthLedMat);
  healthLed.position.set(0.87, sp.chassisHeight * 0.2, sp.frontZ + 0.015);
  group.add(healthLed);
  disposables.push(healthLedGeo, healthLedMat);

  // Blue Identify (UID) LED (bottom right ear)
  const idLedGeo = new THREE.BoxGeometry(0.050, ledH * 0.9, 0.024);
  const identifyLedMat = new THREE.MeshBasicMaterial({ color: "#1e4e8c" });
  const idLed = new THREE.Mesh(idLedGeo, identifyLedMat);
  idLed.position.set(0.87, -sp.chassisHeight * 0.22, sp.frontZ + 0.015);
  group.add(idLed);
  disposables.push(idLedGeo, identifyLedMat);

  // OS Write Progress bar on left bezel zone (keeps nameplate clear)
  const progressGroup = new THREE.Group();
  progressGroup.position.set(-0.57, -sp.chassisHeight * 0.22, sp.frontZ + 0.02);
  progressGroup.visible = false;
  group.add(progressGroup);

  const trackGeo = new THREE.PlaneGeometry(0.56, 0.046);
  const trackMat = new THREE.MeshBasicMaterial({ color: "#090e17" });
  const trackMesh = new THREE.Mesh(trackGeo, trackMat);
  progressGroup.add(trackMesh);

  const fillGeo = new THREE.PlaneGeometry(0.54, 0.032);
  const progressFillMat = new THREE.MeshBasicMaterial({
    color: STATUS_COLORS.working,
  });
  const progressFillMesh = new THREE.Mesh(fillGeo, progressFillMat);
  progressFillMesh.position.z = 0.004;
  progressGroup.add(progressFillMesh);
  disposables.push(trackGeo, trackMat, fillGeo, progressFillMat);

  // "WRITING OS" tag
  const writingTagGeo = new THREE.PlaneGeometry(0.46, 0.105);
  const writingTagMat = new THREE.MeshBasicMaterial({
    map: shared.writingOsTagTex,
    transparent: true,
  });
  const writingTagMesh = new THREE.Mesh(writingTagGeo, writingTagMat);
  writingTagMesh.position.set(
    -0.57,
    sp.chassisHeight * 0.22 + 0.015,
    sp.frontZ + 0.045,
  );
  writingTagMesh.visible = false;
  group.add(writingTagMesh);
  disposables.push(writingTagGeo, writingTagMat);

  // Perimeter Hazard / Status Outline (4 bars around front bezel)
  const outlineGroup = new THREE.Group();
  outlineGroup.position.z = sp.frontZ + 0.024;
  outlineGroup.visible = false;
  group.add(outlineGroup);

  const outW = RACK_INNER_WIDTH + 0.055;
  const outH = sp.chassisHeight + 0.048;
  const barT = 0.026;
  const hBarGeo = new THREE.PlaneGeometry(outW, barT);
  const vBarGeo = new THREE.PlaneGeometry(barT, outH);
  const outlineMats: THREE.MeshBasicMaterial[] = [];

  for (const [x, y, geo] of [
    [0, outH * 0.5, hBarGeo],
    [0, -outH * 0.5, hBarGeo],
    [-outW * 0.5, 0, vBarGeo],
    [outW * 0.5, 0, vBarGeo],
  ] as const) {
    const mat = new THREE.MeshBasicMaterial({
      map: shared.hazardStripeTex,
      color: "#ffffff",
    });
    const bar = new THREE.Mesh(geo, mat);
    bar.position.set(x, y, 0);
    outlineGroup.add(bar);
    outlineMats.push(mat);
    disposables.push(mat);
  }
  disposables.push(hBarGeo, vBarGeo);

  // Zoomed-out Follow:Off outer glowing beacon perimeter on bare-metal server
  const followGlowGroup = new THREE.Group();
  followGlowGroup.position.z = sp.frontZ + 0.036;
  followGlowGroup.visible = false;
  group.add(followGlowGroup);

  const glowW = RACK_WIDTH + 0.08;
  const glowH = sp.chassisHeight + 0.11;
  const glowT = 0.052;
  const gHBarGeo = new THREE.PlaneGeometry(glowW, glowT);
  const gVBarGeo = new THREE.PlaneGeometry(glowT, glowH);
  const followGlowMats: THREE.MeshBasicMaterial[] = [];
  for (const [x, y, geo] of [
    [0, glowH * 0.5, gHBarGeo],
    [0, -glowH * 0.5, gHBarGeo],
    [-glowW * 0.5, 0, gVBarGeo],
    [glowW * 0.5, 0, gVBarGeo],
  ] as const) {
    const mat = new THREE.MeshBasicMaterial({ color: "#38bdf8" });
    const bar = new THREE.Mesh(geo, mat);
    bar.position.set(x, y, 0);
    followGlowGroup.add(bar);
    followGlowMats.push(mat);
    disposables.push(mat);
  }
  disposables.push(gHBarGeo, gVBarGeo);

  // Zoomed-out Follow:Off floating step label on bare-metal server
  const followMarkerTexture = createFollowMarkerTexture(shared.anisotropy);
  const followMarkerGeo = new THREE.PlaneGeometry(1.76, 1.76 * (128 / 600));
  const followMarkerMat = new THREE.MeshBasicMaterial({
    map: followMarkerTexture.texture,
    transparent: true,
  });
  const followMarkerMesh = new THREE.Mesh(followMarkerGeo, followMarkerMat);
  followMarkerMesh.position.set(0, sp.chassisHeight * 0.5 + 0.30, sp.frontZ + 0.14);
  followMarkerMesh.renderOrder = 25;
  followMarkerMesh.visible = false;
  group.add(followMarkerMesh);
  disposables.push(followMarkerGeo, followMarkerMat);

  // "SchedulingDisabled" tag (floating above left drive-bay zone)
  const cordonTagGeo = new THREE.PlaneGeometry(0.74, 0.135);
  const cordonTagMat = new THREE.MeshBasicMaterial({
    map: shared.cordonTagTex,
    transparent: true,
  });
  const cordonTagMesh = new THREE.Mesh(cordonTagGeo, cordonTagMat);
  cordonTagMesh.position.set(
    -0.52,
    sp.chassisHeight * 0.5 + 0.068,
    sp.frontZ + 0.055,
  );
  cordonTagMesh.visible = false;
  group.add(cordonTagMesh);
  disposables.push(cordonTagGeo, cordonTagMat);

  // "FAULT" badge (left drive-bay zone, safely clear of nameplate on right)
  const faultGeo = new THREE.PlaneGeometry(0.56, 0.185);
  const faultMat = new THREE.MeshBasicMaterial({
    map: shared.faultBadgeTex,
    transparent: true,
  });
  const faultBadgeMesh = new THREE.Mesh(faultGeo, faultMat);
  faultBadgeMesh.position.set(-0.56, 0, sp.frontZ + 0.045);
  faultBadgeMesh.visible = false;
  group.add(faultBadgeMesh);
  disposables.push(faultGeo, faultMat);

  // "NO NETWORK" badge for cut-off servers (left drive-bay zone)
  const noNetGeo = new THREE.PlaneGeometry(0.68, 0.17);
  const noNetMat = new THREE.MeshBasicMaterial({
    map: shared.noNetworkBadgeTex,
    transparent: true,
  });
  const noNetworkBadgeMesh = new THREE.Mesh(noNetGeo, noNetMat);
  noNetworkBadgeMesh.position.set(-0.55, 0, sp.frontZ + 0.052);
  noNetworkBadgeMesh.renderOrder = 14;
  noNetworkBadgeMesh.visible = false;
  group.add(noNetworkBadgeMesh);
  disposables.push(noNetGeo, noNetMat);

  // Per-node countdown timer strip above a cut-off server (lazy texture)
  const timerStripGeo = new THREE.PlaneGeometry(1.36, 0.24);
  const timerStripMat = new THREE.MeshBasicMaterial({
    transparent: true,
  });
  const timerStripMesh = new THREE.Mesh(timerStripGeo, timerStripMat);
  timerStripMesh.position.set(-0.24, sp.chassisHeight * 0.5 + 0.145, sp.frontZ + 0.072);
  timerStripMesh.renderOrder = 22;
  timerStripMesh.visible = false;
  group.add(timerStripMesh);
  disposables.push(timerStripGeo, timerStripMat);

  // Node taint badge below nameplate (lazy texture)
  const taintBadgeGeo = new THREE.PlaneGeometry(1.26, 0.198);
  const taintBadgeMat = new THREE.MeshBasicMaterial({
    transparent: true,
  });
  const taintBadgeMesh = new THREE.Mesh(taintBadgeGeo, taintBadgeMat);
  taintBadgeMesh.position.set(0.18, -sp.chassisHeight * 0.5 - 0.095, sp.frontZ + 0.058);
  taintBadgeMesh.renderOrder = 15;
  taintBadgeMesh.visible = false;
  group.add(taintBadgeMesh);
  disposables.push(taintBadgeGeo, taintBadgeMat);

  // Storage drain-blocked lock badge above nameplate (lazy texture, only when snapshot.storage is set)
  const drainLockGeo = new THREE.PlaneGeometry(1.04, 0.22);
  const drainLockMat = new THREE.MeshBasicMaterial({
    transparent: true,
  });
  const drainLockMesh = new THREE.Mesh(drainLockGeo, drainLockMat);
  drainLockMesh.position.set(0.42, sp.chassisHeight * 0.5 + 0.115, sp.frontZ + 0.074);
  drainLockMesh.renderOrder = 23;
  drainLockMesh.visible = false;
  group.add(drainLockMesh);
  disposables.push(drainLockGeo, drainLockMat);

  // Storage I/O-blocked shelf badge (lazy texture, only when workload.storageBlocked is true)
  const ioBlockedGeo = new THREE.PlaneGeometry(1.36, 0.232);
  const ioBlockedMat = new THREE.MeshBasicMaterial({
    transparent: true,
  });
  const ioBlockedMesh = new THREE.Mesh(ioBlockedGeo, ioBlockedMat);
  ioBlockedMesh.position.set(
    0,
    sp.shelfCenterY - sp.centerY - 0.105,
    sp.shelfCenterZ + POD_SHELF_DEPTH * 0.5 + 0.032,
  );
  ioBlockedMesh.renderOrder = 20;
  ioBlockedMesh.visible = false;
  group.add(ioBlockedMesh);
  disposables.push(ioBlockedGeo, ioBlockedMat);

  // Capacity CPU & memory dual bars on left server bezel (lazy texture, hidden unless node.usedCpu/usedMemoryGiB present)
  const capBarsH =
    sp.server.formFactor === "2U"
      ? Math.max(sp.chassisHeight * 0.94, 0.286)
      : Math.max(sp.chassisHeight * 0.96, 0.144);
  const capacityBarsGeo = new THREE.PlaneGeometry(0.69, capBarsH);
  const capacityBarsMat = new THREE.MeshBasicMaterial({
    transparent: true,
    toneMapped: false,
  });
  const capacityBarsMesh = new THREE.Mesh(capacityBarsGeo, capacityBarsMat);
  capacityBarsMesh.position.set(-0.57, 0, sp.frontZ + 0.016);
  capacityBarsMesh.renderOrder = 10;
  capacityBarsMesh.visible = false;
  group.add(capacityBarsMesh);
  disposables.push(capacityBarsGeo, capacityBarsMat);

  // MemoryPressure / node pressure badge with no-entry taint icon (lazy texture, hidden unless node.pressure present)
  const pressureBadgeGeo = new THREE.PlaneGeometry(1.14, 0.212);
  const pressureBadgeMat = new THREE.MeshBasicMaterial({
    transparent: true,
    toneMapped: false,
  });
  const pressureBadgeMesh = new THREE.Mesh(pressureBadgeGeo, pressureBadgeMat);
  pressureBadgeMesh.position.set(0, sp.chassisHeight * 0.5 + 0.125, sp.frontZ + 0.068);
  pressureBadgeMesh.renderOrder = 24;
  pressureBadgeMesh.visible = false;
  group.add(pressureBadgeMesh);
  disposables.push(pressureBadgeGeo, pressureBadgeMat);

  // Status micro-tag (POST / REBOOTING / STARTING / POWER OFF / BMC POWER-ON / JOINING)
  const statusGeo = new THREE.PlaneGeometry(0.48, 0.12);
  const statusTagMat = new THREE.MeshBasicMaterial({
    map: shared.postTagTex,
    transparent: true,
  });
  const statusTagMesh = new THREE.Mesh(statusGeo, statusTagMat);
  statusTagMesh.position.set(-0.57, 0.01, sp.frontZ + 0.045);
  statusTagMesh.visible = false;
  group.add(statusTagMesh);
  disposables.push(statusGeo, statusTagMat);

  // Datastore member badge (etcd / consensus member indicator; hidden unless snapshot.datastore is present)
  const datastoreBadgeTexture = createDatastoreBadgeTexture(shared.anisotropy);
  const dsBadgeGeo = new THREE.PlaneGeometry(1.56, 0.195);
  const datastoreBadgeMat = new THREE.MeshBasicMaterial({
    map: datastoreBadgeTexture.texture,
    transparent: true,
    opacity: 1,
  });
  const datastoreBadgeMesh = new THREE.Mesh(dsBadgeGeo, datastoreBadgeMat);
  datastoreBadgeMesh.position.set(
    0,
    -sp.chassisHeight * 0.5 - 0.105,
    sp.frontZ + 0.048,
  );
  datastoreBadgeMesh.renderOrder = 12;
  datastoreBadgeMesh.visible = false;
  group.add(datastoreBadgeMesh);
  disposables.push(dsBadgeGeo, datastoreBadgeMat);

  // Bare-metal trust badge (lazy texture, hidden unless node.trust is present)
  const serverTrustBadgeGeo = new THREE.PlaneGeometry(1.38, 0.23);
  const serverTrustBadgeMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 1,
  });
  const serverTrustBadgeMesh = new THREE.Mesh(
    serverTrustBadgeGeo,
    serverTrustBadgeMat,
  );
  serverTrustBadgeMesh.position.set(
    0,
    -sp.chassisHeight * 0.5 - 0.105,
    sp.frontZ + 0.048,
  );
  serverTrustBadgeMesh.renderOrder = 12;
  serverTrustBadgeMesh.visible = false;
  group.add(serverTrustBadgeMesh);
  disposables.push(serverTrustBadgeGeo, serverTrustBadgeMat);

  // Luminous golden trim rim highlighting the active datastore leader at room & control-plane presets
  const leaderRimGroup = new THREE.Group();
  leaderRimGroup.position.z = sp.frontZ + 0.028;
  leaderRimGroup.visible = false;
  group.add(leaderRimGroup);

  const lW = RACK_INNER_WIDTH + 0.032;
  const lH = sp.chassisHeight + 0.028;
  const lT = 0.022;
  const lHGeo = new THREE.PlaneGeometry(lW, lT);
  const lVGeo = new THREE.PlaneGeometry(lT, lH);
  const leaderRimMats: THREE.MeshBasicMaterial[] = [];
  for (const [x, y, geo] of [
    [0, lH * 0.5, lHGeo],
    [0, -lH * 0.5, lHGeo],
    [-lW * 0.5, 0, lVGeo],
    [lW * 0.5, 0, lVGeo],
  ] as const) {
    const mat = new THREE.MeshBasicMaterial({ color: "#f59e0b" });
    const bar = new THREE.Mesh(geo, mat);
    bar.position.set(x, y, 0);
    leaderRimGroup.add(bar);
    leaderRimMats.push(mat);
    disposables.push(mat);
  }
  disposables.push(lHGeo, lVGeo);

  // Pod shelf below server front (hidden on idle control-plane nodes with 0 pods)
  const shelfGroup = new THREE.Group();
  group.add(shelfGroup);

  const shelfWidth = RACK_INNER_WIDTH * 0.94;
  const shelfGeo = new THREE.BoxGeometry(
    shelfWidth,
    POD_SHELF_THICKNESS,
    POD_SHELF_DEPTH,
  );
  const shelfMat = new THREE.MeshStandardMaterial({
    color: "#151d2b",
    roughness: 0.55,
    metalness: 0.35,
  });
  const shelf = new THREE.Mesh(shelfGeo, shelfMat);
  shelf.position.set(0, sp.shelfCenterY - sp.centerY, sp.shelfCenterZ);
  shelf.receiveShadow = true;
  shelfGroup.add(shelf);
  disposables.push(shelfGeo, shelfMat);

  const shelfEdgeGeo = new THREE.BoxGeometry(shelfWidth, 0.012, 0.018);
  const shelfEdgeMat = new THREE.MeshBasicMaterial({ color: "#2c3a4f" });
  const shelfEdge = new THREE.Mesh(shelfEdgeGeo, shelfEdgeMat);
  shelfEdge.position.set(
    0,
    sp.shelfCenterY - sp.centerY + 0.002,
    sp.shelfCenterZ + POD_SHELF_DEPTH * 0.5 + 0.002,
  );
  shelfGroup.add(shelfEdge);
  disposables.push(shelfEdgeGeo, shelfEdgeMat);

  // Invisible hit-test mesh for pointer hover tooltip
  const hitGeo = new THREE.PlaneGeometry(RACK_INNER_WIDTH, sp.chassisHeight + 0.04);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.position.z = sp.frontZ + 0.04;
  hitMesh.userData["nodeId"] = sp.server.id;
  group.add(hitMesh);
  disposables.push(hitGeo, hitMat);

  return {
    nodeId: sp.server.id,
    placement: sp,
    group,
    chassisMat,
    driveLedMesh: driveLed,
    driveLedMat,
    plateMat,
    plateMesh,
    plateTexture,
    lastPlateKey: initPlateKey,
    healthLedMat,
    identifyLedMat,
    progressGroup,
    progressFillMesh,
    progressFillMat,
    writingTagMesh,
    writingTagMat,
    outlineGroup,
    outlineMats,
    followGlowGroup,
    followGlowMats,
    followMarkerMesh,
    followMarkerMat,
    followMarkerTexture,
    lastFollowMarkerKey: "",
    cordonTagMesh,
    faultBadgeMesh,
    statusTagMesh,
    statusTagMat,
    datastoreBadgeMesh,
    datastoreBadgeMat,
    datastoreBadgeTexture,
    lastDatastoreBadgeKey: "",
    trustBadgeMesh: serverTrustBadgeMesh,
    trustBadgeMat: serverTrustBadgeMat,
    trustBadgeTexture: null,
    lastTrustBadgeKey: "",
    leaderRimGroup,
    leaderRimMats,
    noNetworkBadgeMesh,
    timerStripMesh,
    timerStripMat,
    timerStripTexture: null,
    lastTimerStripKey: "",
    taintBadgeMesh,
    taintBadgeMat,
    taintBadgeTexture: null,
    lastTaintBadgeKey: "",
    drainLockMesh,
    drainLockMat,
    drainLockTexture: null,
    lastDrainLockKey: "",
    ioBlockedMesh,
    ioBlockedMat,
    ioBlockedTexture: null,
    lastIoBlockedKey: "",
    capacityBarsMesh,
    capacityBarsMat,
    capacityBarsTexture: null,
    lastCapacityBarsKey: "",
    pressureBadgeMesh,
    pressureBadgeMat,
    pressureBadgeTexture: null,
    lastPressureBadgeKey: "",
    shelfGroup,
    shelfEdgeMat,
    hitMesh,
  };
}

function createNetworkDeviceVisual(
  nd: NetworkDevicePlacement,
  anisotropy: number,
  disposables: { dispose: () => void }[],
): NetworkDeviceVisual {
  const group = new THREE.Group();
  group.position.set(nd.centerX, nd.centerY, 0);

  const depth = SERVER_DEPTH * 0.78;
  const chassisGeo = new THREE.BoxGeometry(
    RACK_INNER_WIDTH,
    nd.chassisHeight,
    depth,
  );
  const chassisMat = new THREE.MeshStandardMaterial({
    color:
      nd.device.kind === "router"
        ? NETWORK_COLORS.routerChassis
        : NETWORK_COLORS.switchChassis,
    roughness: 0.52,
    metalness: 0.42,
  });
  const chassis = new THREE.Mesh(chassisGeo, chassisMat);
  chassis.position.z = nd.frontZ - depth * 0.5;
  chassis.castShadow = true;
  chassis.receiveShadow = true;
  group.add(chassis);
  disposables.push(chassisGeo, chassisMat);

  const frontTexture = createNetworkDeviceFrontTexture(nd.device.heightU, anisotropy);
  const frontGeo = new THREE.PlaneGeometry(RACK_INNER_WIDTH, nd.chassisHeight);
  const frontMat = new THREE.MeshBasicMaterial({
    map: frontTexture.texture,
  });
  const frontFace = new THREE.Mesh(frontGeo, frontMat);
  frontFace.position.z = nd.frontZ + 0.004;
  group.add(frontFace);
  disposables.push(frontGeo, frontMat);

  const hitGeo = new THREE.PlaneGeometry(RACK_INNER_WIDTH, nd.chassisHeight + 0.03);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.position.z = nd.frontZ + 0.035;
  hitMesh.userData["networkDeviceId"] = nd.device.id;
  group.add(hitMesh);
  disposables.push(hitGeo, hitMat);

  return {
    deviceId: nd.device.id,
    placement: nd,
    group,
    chassisMat,
    frontTexture,
    frontMat,
    lastDrawKey: "",
    hitMesh,
  };
}

function createVipFlagVisual(
  vipId: Id,
  anisotropy: number,
): VipFlagVisual {
  const group = new THREE.Group();

  const poleGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.30, 6);
  const poleMat = new THREE.MeshBasicMaterial({
    color: NETWORK_COLORS.apiVip,
    toneMapped: false,
  });
  const pole = new THREE.Mesh(poleGeo, poleMat);
  pole.position.set(-0.34, -0.04, 0);
  pole.renderOrder = 26;
  group.add(pole);

  const flagTexture = createVipFlagTexture(anisotropy);
  const flagGeo = new THREE.PlaneGeometry(0.74, 0.246);
  const flagMat = new THREE.MeshBasicMaterial({
    map: flagTexture.texture,
    transparent: true,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const flagMesh = new THREE.Mesh(flagGeo, flagMat);
  flagMesh.position.set(0.03, 0.01, 0.006);
  flagMesh.renderOrder = 27;
  group.add(flagMesh);

  const hitGeo = new THREE.PlaneGeometry(0.78, 0.28);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.position.set(0.03, 0.01, 0.02);
  hitMesh.userData["vipId"] = vipId;
  group.add(hitMesh);

  return {
    vipId,
    group,
    poleMat,
    flagMat,
    flagTexture,
    lastFlagKey: "",
    hitMesh,
  };
}

function disposeVipFlagVisual(vf: VipFlagVisual): void {
  vf.flagTexture.texture.dispose();
  vf.poleMat.dispose();
  vf.flagMat.dispose();
  for (const child of vf.group.children) {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      if (child.material instanceof THREE.Material) {
        child.material.dispose();
      }
    }
  }
}

function doesNodeGroupCarryInstances(
  nodeId: Id,
  snapshot: ClusterSnapshot,
  activeMoves: readonly ActiveMoveEndpoint[],
): boolean {
  if (activeMoves.length > 0) return true;
  const node = snapshot.nodes.find((n) => n.id === nodeId);
  if (!node?.hostServerId) return false;
  const rollingGroup = snapshot.groups.find(
    (g) =>
      (g.phase === "rolling" || g.phase === "canaries" || g.updatingCount > 0) &&
      g.nodeIds.includes(nodeId),
  );
  if (!rollingGroup) {
    return snapshot.pods.some((p) => p.nodeId === nodeId);
  }
  const groupSet = new Set(rollingGroup.nodeIds);
  return snapshot.pods.some((p) => p.nodeId !== null && groupSet.has(p.nodeId));
}

function buildFollowSignature(
  candidate: Id | null,
  snapshot: ClusterSnapshot,
  vmLayout: VmLayoutData | null,
  activeMoves: readonly ActiveMoveEndpoint[],
  groupCarries: boolean,
): string {
  if (!candidate) {
    return snapshot.finished || snapshot.simSeconds <= 1 ? "IDLE_FINISH" : "IDLE";
  }
  if (!groupCarries || activeMoves.length === 0 || !vmLayout) {
    return `N:${candidate}`;
  }
  const hosts = new Set<Id>();
  const srcVm = vmLayout.vmById.get(candidate);
  if (srcVm) hosts.add(srcVm.hostServerId);
  let hasPending = false;
  for (const m of activeMoves) {
    const fVm = vmLayout.vmById.get(m.fromNodeId);
    if (fVm) hosts.add(fVm.hostServerId);
    if (m.toPending || !m.toNodeId) {
      hasPending = true;
    } else {
      const tVm = vmLayout.vmById.get(m.toNodeId);
      if (tVm) hosts.add(tVm.hostServerId);
    }
  }
  return `M:${candidate}|${[...hosts].sort().join(",")}|${hasPending ? "P" : "0"}`;
}

function formatFollowStepLabel(node: NodeState): string {
  if (isNodeFailedState(node)) {
    return `${node.name} · FAILED`;
  }
  const act = node.activity?.trim();
  if (act) {
    return `${node.name} · ${act}`;
  }
  const stepByLifecycle: Record<string, string> = {
    cordoned: "Cordoned",
    draining: "Draining",
    stopping: "Stopping",
    recreating: "Recreating",
    starting: "Starting",
    updating: "Updating OS",
    rebooting: "Rebooting",
    post: "POST",
    "not-ready": "NotReady",
    failed: "FAILED",
    ready: "Ready",
  };
  const step = stepByLifecycle[node.lifecycle] ?? node.lifecycle;
  return `${node.name} · ${step}`;
}

/**
 * Build a 12-edge 3D wireframe box geometry so wireframe outlines stay crisp and
 * thick even in WebGL where LineSegments ignores linewidth.
 */
function createWireframeBoxGeometry(
  size: number,
  barThickness: number,
): THREE.BufferGeometry {
  const half = size * 0.5;
  const full = size + barThickness;
  const corners = [-half, half] as const;

  const boxSpecs: [number, number, number, number, number, number][] = [];
  for (const y of corners) {
    for (const z of corners) {
      boxSpecs.push([0, y, z, full, barThickness, barThickness]);
    }
  }
  for (const x of corners) {
    for (const z of corners) {
      boxSpecs.push([x, 0, z, barThickness, full, barThickness]);
    }
  }
  for (const x of corners) {
    for (const y of corners) {
      boxSpecs.push([x, y, 0, barThickness, barThickness, full]);
    }
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vertexOffset = 0;

  for (const [cx, cy, cz, sx, sy, sz] of boxSpecs) {
    const part = new THREE.BoxGeometry(sx, sy, sz);
    part.translate(cx, cy, cz);
    const posAttr = part.getAttribute("position") as THREE.BufferAttribute;
    const normAttr = part.getAttribute("normal") as THREE.BufferAttribute;
    const idxAttr = part.getIndex()!;
    for (let i = 0; i < posAttr.count; i++) {
      positions.push(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
      normals.push(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i));
    }
    for (let i = 0; i < idxAttr.count; i++) {
      indices.push(vertexOffset + idxAttr.getX(i));
    }
    vertexOffset += posAttr.count;
    part.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  merged.setIndex(indices);
  return merged;
}
