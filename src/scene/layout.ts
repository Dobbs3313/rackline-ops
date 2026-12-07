import * as THREE from "three";
import type {
  CameraPreset,
  ClusterSnapshot,
  Id,
  NodeLifecycle,
  NodeState,
  PodState,
  RackLayout,
  ServerLayout,
} from "../core/contracts";

// ---------------------------------------------------------------------------
// World geometry constants (world units ~ stylized meters)
// ---------------------------------------------------------------------------

export const RACK_WIDTH = 2.48;
export const RACK_INNER_WIDTH = 2.22;
export const RACK_DEPTH = 1.46;
export const RACK_SPACING = 3.08;
export const PLINTH_HEIGHT = 0.26;
export const HEADER_HEIGHT = 0.38;
export const U_HEIGHT = 0.115;

export const SERVER_DEPTH = RACK_DEPTH * 0.88;
export const SERVER_FRONT_Z = RACK_DEPTH * 0.5 + 0.015;

export const POD_SIZE = 0.122;
export const POD_SPACING_X = 0.156;
export const POD_SPACING_Z = 0.155;
export const MAX_PODS_PER_ROW = 13;

export const POD_SHELF_DEPTH = 0.38;
export const POD_SHELF_THICKNESS = 0.022;
export const POD_SHELF_Z = SERVER_FRONT_Z + 0.24;

export const PENDING_PAD_WIDTH = 2.05;
export const PENDING_PAD_DEPTH = 1.72;
export const PENDING_OFFSET_X = 2.68;
export const PENDING_Z = 0.52;

export const CAMERA_FOV_DEG = 42;

// ---------------------------------------------------------------------------
// Visual duration / speed compression helpers
// ---------------------------------------------------------------------------

export interface VisualDurations {
  podFlightSeconds: number;
  versionFlashSeconds: number;
  readyFlashSeconds: number;
  drainPulseSeconds: number;
  postBlinkHz: number;
  progressLerpRate: number;
  cameraPresetSeconds: number;
  cameraFollowSeconds: number;
}

/**
 * Compress animation durations logarithmically at high playback speeds so
 * pod flights and LED transitions remain clearly readable from 1x to 300x+.
 */
export function computeVisualDurations(speed: number): VisualDurations {
  const safeSpeed = Number.isFinite(speed) ? Math.max(1, speed) : 1;
  const logSpeed = Math.log10(safeSpeed);

  return {
    podFlightSeconds: clamp(0.95 - 0.28 * logSpeed, 0.22, 0.95),
    versionFlashSeconds: clamp(0.95 - 0.22 * logSpeed, 0.28, 0.95),
    readyFlashSeconds: clamp(0.85 - 0.20 * logSpeed, 0.25, 0.85),
    drainPulseSeconds: clamp(1.1 - 0.24 * logSpeed, 0.35, 1.1),
    // Keep LED blink rate in real-time bounds so it never aliases on 60Hz screens.
    postBlinkHz: clamp(1.9 + 0.35 * logSpeed, 1.9, 3.0),
    progressLerpRate: clamp(7 + 7 * logSpeed, 7, 28),
    cameraPresetSeconds: 0.72,
    cameraFollowSeconds: clamp(0.9 - 0.15 * logSpeed, 0.38, 0.9),
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// ---------------------------------------------------------------------------
// State classification helpers
// ---------------------------------------------------------------------------

const ACTIVE_CORDONED_LIFECYCLES: ReadonlySet<NodeLifecycle> = new Set([
  "cordoned",
  "draining",
  "updating",
  "rebooting",
  "post",
  "not-ready",
]);

/**
 * Determine whether a node should show the cordoned amber hazard outline and
 * SchedulingDisabled tag. Control-plane nodes have `schedulable === false`
 * even when idle/ready, so they only show as cordoned during an active update.
 */
export function isNodeCordoned(node: NodeState): boolean {
  if (node.lifecycle === "failed") {
    return false;
  }
  if (ACTIVE_CORDONED_LIFECYCLES.has(node.lifecycle)) {
    return true;
  }
  if (node.role !== "control-plane" && !node.schedulable) {
    return true;
  }
  return false;
}

export function isNodeNewVersion(
  node: NodeState,
  fromVersion: string,
  toVersion: string,
): boolean {
  if (!node.version) {
    return false;
  }
  if (toVersion && node.version === toVersion && fromVersion !== toVersion) {
    return true;
  }
  if (fromVersion && node.version !== fromVersion) {
    return true;
  }
  return false;
}

const ACTIVE_FOLLOW_LIFECYCLES: ReadonlySet<NodeLifecycle> = new Set([
  "cordoned",
  "draining",
  "updating",
  "rebooting",
  "post",
  "not-ready",
  "failed",
]);

export function isNodeUpdatingOrFaulted(node: NodeState): boolean {
  return ACTIVE_FOLLOW_LIFECYCLES.has(node.lifecycle);
}

/**
 * Pick which node auto-follow should frame.
 * Prefers the current node while it remains active (preventing camera whiplash
 * when multiple pools update concurrently); switches to the most recently
 * activated node once the current one finishes or no current focus is active.
 */
export function pickAutoFollowNodeId(
  nodes: readonly NodeState[],
  recentActiveOrder: readonly Id[],
  currentFollowId: Id | null,
): Id | null {
  const byId = new Map<Id, NodeState>();
  for (const node of nodes) {
    byId.set(node.id, node);
  }

  if (currentFollowId) {
    const current = byId.get(currentFollowId);
    if (current && isNodeUpdatingOrFaulted(current)) {
      return currentFollowId;
    }
  }

  for (let i = recentActiveOrder.length - 1; i >= 0; i--) {
    const id = recentActiveOrder[i];
    if (!id) continue;
    const node = byId.get(id);
    if (node && isNodeUpdatingOrFaulted(node)) {
      return id;
    }
  }

  // Fallback priority if snapshot started mid-upgrade without prior events
  const priority: NodeLifecycle[] = [
    "failed",
    "updating",
    "post",
    "rebooting",
    "draining",
    "cordoned",
    "not-ready",
  ];
  for (const lifecycle of priority) {
    const found = nodes.find((n) => n.lifecycle === lifecycle);
    if (found) {
      return found.id;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Rack, Server, Pod, and Pending spatial placement
// ---------------------------------------------------------------------------

export interface RackPlacement {
  rack: RackLayout;
  centerX: number;
  baseY: number;
  innerBottomY: number;
  totalHeight: number;
}

export interface ServerPlacement {
  server: ServerLayout;
  rackId: Id;
  centerX: number;
  centerY: number;
  bottomY: number;
  chassisHeight: number;
  frontZ: number;
  shelfCenterY: number;
  shelfCenterZ: number;
}

export interface DatacenterLayout {
  racks: RackPlacement[];
  rackById: Map<Id, RackPlacement>;
  servers: ServerPlacement[];
  serverById: Map<Id, ServerPlacement>;
  pendingOrigin: THREE.Vector3;
  bounds: THREE.Box3;
}

export function computeDatacenterLayout(
  racks: readonly RackLayout[],
  servers: readonly ServerLayout[],
): DatacenterLayout {
  const sortedRacks = [...racks].sort((a, b) => {
    if (a.floorIndex !== b.floorIndex) {
      return a.floorIndex - b.floorIndex;
    }
    return a.id.localeCompare(b.id);
  });

  // Center the racks + pending zone cleanly around x = 0
  const rackSpan =
    sortedRacks.length > 0 ? (sortedRacks.length - 1) * RACK_SPACING : 0;
  const totalRowWidth = rackSpan + PENDING_OFFSET_X;
  const firstRackX =
    sortedRacks.length > 0 ? -totalRowWidth * 0.5 + 0.35 : -PENDING_OFFSET_X * 0.5;

  const rackPlacements: RackPlacement[] = [];
  const rackById = new Map<Id, RackPlacement>();

  for (let i = 0; i < sortedRacks.length; i++) {
    const rack = sortedRacks[i]!;
    const heightU = Math.max(4, rack.heightU || 42);
    const centerX = firstRackX + i * RACK_SPACING;
    const totalHeight = PLINTH_HEIGHT + heightU * U_HEIGHT + HEADER_HEIGHT;
    const placement: RackPlacement = {
      rack,
      centerX,
      baseY: 0,
      innerBottomY: PLINTH_HEIGHT,
      totalHeight,
    };
    rackPlacements.push(placement);
    rackById.set(rack.id, placement);
  }

  const lastRackX =
    rackPlacements.length > 0
      ? rackPlacements[rackPlacements.length - 1]!.centerX
      : -PENDING_OFFSET_X * 0.5;

  const pendingOrigin = new THREE.Vector3(
    lastRackX + PENDING_OFFSET_X,
    0,
    PENDING_Z,
  );

  const serverPlacements: ServerPlacement[] = [];
  const serverById = new Map<Id, ServerPlacement>();

  for (const server of servers) {
    const rackPlacement = rackById.get(server.rackId);
    if (!rackPlacement) {
      continue;
    }
    const heightU = Math.max(4, rackPlacement.rack.heightU || 42);
    const spanU = server.formFactor === "2U" ? 2 : 1;
    const clampedSlot = clamp(
      Math.round(server.slotU),
      1,
      Math.max(1, heightU - spanU + 1),
    );
    const bottomY = rackPlacement.innerBottomY + (clampedSlot - 1) * U_HEIGHT;
    const slotHeight = spanU * U_HEIGHT;
    const chassisHeight = slotHeight * 0.9;
    const centerY = bottomY + slotHeight * 0.5;
    const shelfCenterY = bottomY - 0.042;
    const shelfCenterZ = POD_SHELF_Z;

    const placement: ServerPlacement = {
      server,
      rackId: rackPlacement.rack.id,
      centerX: rackPlacement.centerX,
      centerY,
      bottomY,
      chassisHeight,
      frontZ: SERVER_FRONT_Z,
      shelfCenterY,
      shelfCenterZ,
    };
    serverPlacements.push(placement);
    serverById.set(server.id, placement);
  }

  const bounds = new THREE.Box3();
  if (rackPlacements.length > 0) {
    for (const r of rackPlacements) {
      bounds.expandByPoint(
        new THREE.Vector3(r.centerX - RACK_WIDTH * 0.5, 0, -RACK_DEPTH * 0.5),
      );
      bounds.expandByPoint(
        new THREE.Vector3(
          r.centerX + RACK_WIDTH * 0.5,
          r.totalHeight,
          POD_SHELF_Z + POD_SHELF_DEPTH * 0.5,
        ),
      );
    }
  }
  bounds.expandByPoint(
    new THREE.Vector3(
      pendingOrigin.x - PENDING_PAD_WIDTH * 0.5,
      0,
      pendingOrigin.z - PENDING_PAD_DEPTH * 0.5,
    ),
  );
  bounds.expandByPoint(
    new THREE.Vector3(
      pendingOrigin.x + PENDING_PAD_WIDTH * 0.5,
      1.2,
      pendingOrigin.z + PENDING_PAD_DEPTH * 0.5,
    ),
  );

  return {
    racks: rackPlacements,
    rackById,
    servers: serverPlacements,
    serverById,
    pendingOrigin,
    bounds,
  };
}

/**
 * Compute world position of a pod resting on a server's front pod shelf.
 */
export function computePodShelfPosition(
  server: ServerPlacement,
  indexOnNode: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const row = Math.floor(indexOnNode / MAX_PODS_PER_ROW);
  const col = indexOnNode % MAX_PODS_PER_ROW;
  const startX = server.centerX - RACK_INNER_WIDTH * 0.44 + POD_SIZE * 0.5;
  const x = startX + col * POD_SPACING_X;
  const y =
    server.shelfCenterY +
    POD_SHELF_THICKNESS * 0.5 +
    POD_SIZE * 0.5 +
    0.004 +
    row * (POD_SIZE * 0.92);
  const z = server.shelfCenterZ + (row === 0 ? -0.04 : 0.11);
  return out.set(x, y, z);
}

/**
 * Compute world position of a pod queued in the Pending holding area.
 */
export function computePendingPodPosition(
  pendingOrigin: THREE.Vector3,
  indexInPending: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const cols = 6;
  const col = indexInPending % cols;
  const row = Math.floor(indexInPending / cols) % 4;
  const stack = Math.floor(indexInPending / (cols * 4));
  const spacingX = 0.27;
  const spacingZ = 0.27;
  const x = pendingOrigin.x + (col - (cols - 1) * 0.5) * spacingX;
  const y = 0.08 + POD_SIZE * 0.65 + stack * (POD_SIZE * 1.35);
  const z = pendingOrigin.z - 0.26 + row * spacingZ;
  return out.set(x, y, z);
}

/**
 * Compute target world coordinates for every pod in a ClusterSnapshot.
 */
export function computeAllPodTargets(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
): Map<Id, THREE.Vector3> {
  const targets = new Map<Id, THREE.Vector3>();
  const nodeBuckets = new Map<Id, PodState[]>();
  const pendingPods: PodState[] = [];

  for (const pod of snapshot.pods) {
    if (!pod.nodeId || pod.phase === "pending" || !layout.serverById.has(pod.nodeId)) {
      pendingPods.push(pod);
      continue;
    }
    let list = nodeBuckets.get(pod.nodeId);
    if (!list) {
      list = [];
      nodeBuckets.set(pod.nodeId, list);
    }
    list.push(pod);
  }

  for (const [nodeId, list] of nodeBuckets) {
    const server = layout.serverById.get(nodeId);
    if (!server) continue;
    for (let i = 0; i < list.length; i++) {
      const pod = list[i]!;
      targets.set(pod.id, computePodShelfPosition(server, i));
    }
  }

  for (let i = 0; i < pendingPods.length; i++) {
    const pod = pendingPods[i]!;
    targets.set(pod.id, computePendingPodPosition(layout.pendingOrigin, i));
  }

  return targets;
}

// ---------------------------------------------------------------------------
// Flight arc trajectory
// ---------------------------------------------------------------------------

export function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/**
 * Evaluate a smooth 3D parabolic flight arc that swings forward into the
 * front data-hall aisle (+Z) and lifts vertically (+Y) so flying pods never
 * clip through racks or adjacent servers.
 */
export function evaluateFlightArc(
  from: THREE.Vector3,
  to: THREE.Vector3,
  t: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const eased = easeInOutCubic(t);
  out.lerpVectors(from, to, eased);

  const horizDist = Math.hypot(to.x - from.x, to.z - from.z);
  const vertDist = Math.abs(to.y - from.y);
  const sinArc = Math.sin(clamp(t, 0, 1) * Math.PI);

  const aislePush = clamp(0.55 + horizDist * 0.14, 0.55, 1.55);
  const verticalLift = clamp(0.32 + horizDist * 0.09 + vertDist * 0.12, 0.32, 1.15);

  out.z += sinArc * aislePush;
  out.y += sinArc * verticalLift;
  return out;
}

// ---------------------------------------------------------------------------
// Camera framing for presets & auto-follow
// ---------------------------------------------------------------------------

export interface CameraFraming {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

function frameBox(
  box: THREE.Box3,
  aspect: number,
  padding: number,
  azimuthDeg: number,
  elevationDeg: number,
): CameraFraming {
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  const safeAspect = clamp(Number.isFinite(aspect) ? aspect : 16 / 9, 0.5, 3.0);
  const halfFovV = THREE.MathUtils.degToRad(CAMERA_FOV_DEG) * 0.5;
  const halfFovH = Math.atan(Math.tan(halfFovV) * safeAspect);

  const distV = (Math.max(1.2, size.y) * padding * 0.5) / Math.tan(halfFovV);
  const distH = (Math.max(1.5, size.x) * padding * 0.5) / Math.tan(halfFovH);
  const dist = Math.max(distV, distH) + size.z * 0.45;

  const az = THREE.MathUtils.degToRad(azimuthDeg);
  const el = THREE.MathUtils.degToRad(elevationDeg);
  const offset = new THREE.Vector3(
    Math.sin(az) * Math.cos(el) * dist,
    Math.sin(el) * dist,
    Math.cos(az) * Math.cos(el) * dist,
  );

  return {
    target: center,
    position: center.clone().add(offset),
  };
}

export function computePresetCameraFraming(
  preset: CameraPreset,
  layout: DatacenterLayout,
  nodes: readonly NodeState[],
  aspect: number,
): CameraFraming {
  if (preset === "room" || layout.racks.length === 0) {
    const box = layout.bounds.clone();
    if (box.isEmpty()) {
      box.set(new THREE.Vector3(-4, 0, -1), new THREE.Vector3(4, 5, 1.5));
    }
    return frameBox(box, aspect, 1.14, 7, 10);
  }

  const targetRoles =
    preset === "control-plane"
      ? new Set(["control-plane"])
      : new Set(["worker", "infra"]);

  const matchingRackIds = new Set<Id>();
  for (const node of nodes) {
    if (!targetRoles.has(node.role)) continue;
    const sp = layout.serverById.get(node.id);
    if (sp) {
      matchingRackIds.add(sp.rackId);
    }
  }

  // Fallback gracefully if a cluster has no nodes of the requested role.
  if (matchingRackIds.size === 0) {
    if (preset === "control-plane" && layout.racks[0]) {
      matchingRackIds.add(layout.racks[0].rack.id);
    } else if (preset === "workers" && layout.racks.length > 1) {
      for (let i = 1; i < layout.racks.length; i++) {
        matchingRackIds.add(layout.racks[i]!.rack.id);
      }
    } else {
      return frameBox(layout.bounds.clone(), aspect, 1.18, 7, 10);
    }
  }

  const box = new THREE.Box3();
  for (const rackId of matchingRackIds) {
    const r = layout.rackById.get(rackId);
    if (!r) continue;
    box.expandByPoint(
      new THREE.Vector3(r.centerX - RACK_WIDTH * 0.5, 0.1, -RACK_DEPTH * 0.4),
    );
    box.expandByPoint(
      new THREE.Vector3(
        r.centerX + RACK_WIDTH * 0.5,
        r.totalHeight,
        POD_SHELF_Z + 0.35,
      ),
    );
  }

  // For workers view, include the full Pending pad cleanly in view
  if (preset === "workers") {
    box.expandByPoint(
      new THREE.Vector3(
        layout.pendingOrigin.x + PENDING_PAD_WIDTH * 0.5 + 0.15,
        0.5,
        layout.pendingOrigin.z + PENDING_PAD_DEPTH * 0.5,
      ),
    );
    return frameBox(box, aspect, 1.2, -5, 9);
  }

  return frameBox(box, aspect, 1.26, 9, 8);
}

export function computeNodeFollowFraming(
  nodeId: Id,
  layout: DatacenterLayout,
  aspect: number,
): CameraFraming | null {
  const sp = layout.serverById.get(nodeId);
  if (!sp) return null;

  const rack = layout.rackById.get(sp.rackId);
  const box = new THREE.Box3(
    new THREE.Vector3(
      sp.centerX - RACK_WIDTH * 0.62,
      Math.max(0.15, sp.centerY - 1.15),
      -0.2,
    ),
    new THREE.Vector3(
      sp.centerX + RACK_WIDTH * 0.62,
      Math.min(rack ? rack.totalHeight : 5.5, sp.centerY + 1.15),
      POD_SHELF_Z + 0.55,
    ),
  );

  return frameBox(box, aspect, 1.18, 8, 7);
}
