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

export const RACK_WIDTH = 2.10;
export const RACK_INNER_WIDTH = 1.88;
export const RACK_DEPTH = 1.36;
export const RACK_SPACING = 2.38;
export const PLINTH_HEIGHT = 0.24;
export const HEADER_HEIGHT = 0.36;
export const U_HEIGHT = 0.165;

export const SERVER_DEPTH = RACK_DEPTH * 0.88;
export const SERVER_FRONT_Z = RACK_DEPTH * 0.5 + 0.015;

export const POD_SIZE = 0.185;
export const POD_SPACING_X = 0.225;
export const POD_SPACING_Z = 0.225;
export const MAX_PODS_PER_ROW = 7;

export const VM_POD_SIZE = 0.09;
export const VM_POD_SCALE = VM_POD_SIZE / POD_SIZE;
export const VM_POD_SPACING_X = 0.11;
export const VM_POD_SPACING_Z = 0.11;
export const VM_SHELF_WIDTH = 2.08;
export const VM_DEPTH = 0.24;

export const POD_SHELF_DEPTH = 0.52;
export const POD_SHELF_THICKNESS = 0.024;
export const POD_SHELF_Z = SERVER_FRONT_Z + 0.28;

export const PENDING_PAD_WIDTH = 1.65;
export const PENDING_PAD_DEPTH = 1.50;
export const PENDING_OFFSET_X = 2.15;
export const PENDING_Z = 0.45;

export const CAMERA_FOV_DEG = 42;

// ---------------------------------------------------------------------------
// Visual duration / speed compression helpers
// ---------------------------------------------------------------------------

export interface VisualDurations {
  podFlightSeconds: number;
  versionFlashSeconds: number;
  readyFlashSeconds: number;
  drainPulseSeconds: number;
  vmRecreateSeconds: number;
  vmMaterializeSeconds: number;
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
    vmRecreateSeconds: clamp(1.3 - 0.30 * logSpeed, 0.42, 1.3),
    vmMaterializeSeconds: clamp(0.65 - 0.16 * logSpeed, 0.24, 0.65),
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

export function isVmNode(node: NodeState): boolean {
  return Boolean(node.hostServerId);
}

export function isNodeFailedState(node: NodeState): boolean {
  return (
    node.lifecycle === "failed" ||
    node.power === "faulted" ||
    Boolean(node.activity && /\bfail/i.test(node.activity))
  );
}

/**
 * Determine whether a node should show the cordoned amber hazard outline and
 * SchedulingDisabled tag. Control-plane and infra nodes have `schedulable === false`
 * even when idle/ready, so they only show as cordoned during an active update.
 * VM nodes use their activity tag and working outline rather than a Kubernetes
 * SchedulingDisabled cordon banner unless explicitly in lifecycle "cordoned".
 */
export function isNodeCordoned(node: NodeState): boolean {
  if (node.lifecycle === "failed") {
    return false;
  }
  if (isVmNode(node)) {
    return node.lifecycle === "cordoned";
  }
  if (ACTIVE_CORDONED_LIFECYCLES.has(node.lifecycle)) {
    return true;
  }
  if (node.role === "worker" && !node.schedulable) {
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
  if (node.targetVersion) {
    return node.version === node.targetVersion;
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
  "stopping",
  "recreating",
  "starting",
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
    "recreating",
    "updating",
    "post",
    "rebooting",
    "stopping",
    "draining",
    "starting",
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
// Rack, Server, Blanking Panel, Pod, and Pending spatial placement
// ---------------------------------------------------------------------------

export interface RackPlacement {
  rack: RackLayout;
  centerX: number;
  baseY: number;
  innerBottomY: number;
  totalHeight: number;
  occupiedMinY: number;
  occupiedMaxY: number;
}

export interface ServerPlacement {
  server: ServerLayout;
  rackId: Id;
  centerX: number;
  centerY: number;
  bottomY: number;
  topY: number;
  chassisHeight: number;
  frontZ: number;
  shelfCenterY: number;
  shelfCenterZ: number;
}

export interface BlankingPanelPlacement {
  rackId: Id;
  startU: number;
  spanU: number;
  centerY: number;
  height: number;
}

export interface DatacenterLayout {
  racks: RackPlacement[];
  rackById: Map<Id, RackPlacement>;
  servers: ServerPlacement[];
  serverById: Map<Id, ServerPlacement>;
  blankingPanels: BlankingPanelPlacement[];
  pendingOrigin: THREE.Vector3;
  bounds: THREE.Box3;
}

/**
 * Subdivide unused U slots in a rack into standard 1U–4U blanking panels
 * so racks look populated rather than hollow.
 */
export function computeRackBlankingPanels(
  rack: RackLayout,
  serversInRack: readonly ServerLayout[],
): BlankingPanelPlacement[] {
  const heightU = Math.max(4, rack.heightU || 42);
  const occupied = new Uint8Array(heightU + 1);

  for (const s of serversInRack) {
    const spanU = s.formFactor === "2U" ? 2 : 1;
    const startU = clamp(Math.round(s.slotU), 1, Math.max(1, heightU - spanU + 1));
    for (let u = startU; u < startU + spanU && u <= heightU; u++) {
      occupied[u] = 1;
    }
  }

  const panels: BlankingPanelPlacement[] = [];
  let u = 1;
  while (u <= heightU) {
    if (occupied[u] === 1) {
      u++;
      continue;
    }
    let runEnd = u;
    while (runEnd + 1 <= heightU && occupied[runEnd + 1] === 0) {
      runEnd++;
    }
    let cursor = u;
    while (cursor <= runEnd) {
      const rem = runEnd - cursor + 1;
      const chunk = rem >= 4 ? 4 : rem >= 2 ? 2 : 1;
      const bottomY = PLINTH_HEIGHT + (cursor - 1) * U_HEIGHT;
      const slotHeight = chunk * U_HEIGHT;
      panels.push({
        rackId: rack.id,
        startU: cursor,
        spanU: chunk,
        centerY: bottomY + slotHeight * 0.5,
        height: slotHeight * 0.94,
      });
      cursor += chunk;
    }
    u = runEnd + 1;
  }

  return panels;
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
    sortedRacks.length > 0 ? -totalRowWidth * 0.5 + 0.25 : -PENDING_OFFSET_X * 0.5;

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
      occupiedMinY: PLINTH_HEIGHT,
      occupiedMaxY: totalHeight,
    };
    rackPlacements.push(placement);
    rackById.set(rack.id, placement);
  }

  const serverPlacements: ServerPlacement[] = [];
  const serverById = new Map<Id, ServerPlacement>();
  let globalMinServerBottomY = Infinity;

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
    const topY = bottomY + slotHeight;
    const chassisHeight = slotHeight * 0.91;
    const centerY = bottomY + slotHeight * 0.5;
    // Place pod shelf cleanly below the chassis so pods never occlude nameplates.
    const shelfCenterY = bottomY - (POD_SIZE + 0.048);
    const shelfCenterZ = POD_SHELF_Z;

    globalMinServerBottomY = Math.min(globalMinServerBottomY, bottomY);

    const placement: ServerPlacement = {
      server,
      rackId: rackPlacement.rack.id,
      centerX: rackPlacement.centerX,
      centerY,
      bottomY,
      topY,
      chassisHeight,
      frontZ: SERVER_FRONT_Z,
      shelfCenterY,
      shelfCenterZ,
    };
    serverPlacements.push(placement);
    serverById.set(server.id, placement);
  }

  // Record per-rack occupied vertical bounds and generate blanking panels
  const blankingPanels: BlankingPanelPlacement[] = [];
  for (const rp of rackPlacements) {
    const rackServers = serverPlacements.filter((sp) => sp.rackId === rp.rack.id);
    if (rackServers.length > 0) {
      let minY = Infinity;
      let maxY = -Infinity;
      for (const sp of rackServers) {
        minY = Math.min(minY, sp.shelfCenterY - POD_SHELF_THICKNESS * 0.5 - 0.06);
        maxY = Math.max(maxY, sp.topY + 0.34);
      }
      rp.occupiedMinY = Math.max(0.1, minY);
      rp.occupiedMaxY = Math.min(rp.totalHeight, maxY);
    }
    blankingPanels.push(
      ...computeRackBlankingPanels(
        rp.rack,
        rackServers.map((sp) => sp.server),
      ),
    );
  }

  const lastRackX =
    rackPlacements.length > 0
      ? rackPlacements[rackPlacements.length - 1]!.centerX
      : -PENDING_OFFSET_X * 0.5;

  // Elevate Pending platform alongside the lower occupied servers so framing stays tight.
  const pendingY = Number.isFinite(globalMinServerBottomY)
    ? clamp(globalMinServerBottomY - 0.48, 0, 2.35)
    : 0;

  const pendingOrigin = new THREE.Vector3(
    lastRackX + PENDING_OFFSET_X,
    pendingY,
    PENDING_Z,
  );

  const bounds = new THREE.Box3();
  if (rackPlacements.length > 0) {
    for (const r of rackPlacements) {
      bounds.expandByPoint(
        new THREE.Vector3(r.centerX - RACK_WIDTH * 0.5, r.occupiedMinY, -RACK_DEPTH * 0.45),
      );
      bounds.expandByPoint(
        new THREE.Vector3(
          r.centerX + RACK_WIDTH * 0.5,
          r.occupiedMaxY,
          POD_SHELF_Z + POD_SHELF_DEPTH * 0.5,
        ),
      );
    }
  }
  bounds.expandByPoint(
    new THREE.Vector3(
      pendingOrigin.x - PENDING_PAD_WIDTH * 0.5,
      pendingOrigin.y,
      pendingOrigin.z - PENDING_PAD_DEPTH * 0.5,
    ),
  );
  bounds.expandByPoint(
    new THREE.Vector3(
      pendingOrigin.x + PENDING_PAD_WIDTH * 0.5,
      pendingOrigin.y + 1.15,
      pendingOrigin.z + PENDING_PAD_DEPTH * 0.5,
    ),
  );

  return {
    racks: rackPlacements,
    rackById,
    servers: serverPlacements,
    serverById,
    blankingPanels,
    pendingOrigin,
    bounds,
  };
}

export interface HostShelfRow {
  centerY: number;
  centerZ: number;
  width: number;
  depth: number;
}

export interface HostVmShelfPlacement {
  serverId: Id;
  rackId: Id;
  centerX: number;
  rows: HostShelfRow[];
}

export interface VmPlacement {
  nodeId: Id;
  hostServerId: Id;
  rackId: Id;
  centerX: number;
  centerY: number;
  centerZ: number;
  bottomY: number;
  topY: number;
  width: number;
  height: number;
  depth: number;
  row: number;
  col: number;
}

export interface VmLayoutData {
  vms: VmPlacement[];
  vmById: Map<Id, VmPlacement>;
  shelves: HostVmShelfPlacement[];
  shelfByServerId: Map<Id, HostVmShelfPlacement>;
}

/**
 * Compute spatial slots for VMs (nodes with `hostServerId`) arranged on 1- or 2-tier
 * "VM shelves" directly in front of their physical hypervisor host.
 */
export function computeVmPlacements(
  layout: DatacenterLayout,
  nodes: readonly NodeState[],
): VmLayoutData {
  const vms: VmPlacement[] = [];
  const vmById = new Map<Id, VmPlacement>();
  const shelves: HostVmShelfPlacement[] = [];
  const shelfByServerId = new Map<Id, HostVmShelfPlacement>();

  const vmsByHost = new Map<Id, NodeState[]>();
  for (const node of nodes) {
    if (!node.hostServerId) continue;
    let list = vmsByHost.get(node.hostServerId);
    if (!list) {
      list = [];
      vmsByHost.set(node.hostServerId, list);
    }
    list.push(node);
  }

  for (const sp of layout.servers) {
    const rawHosted = vmsByHost.get(sp.server.id);
    if (!rawHosted || rawHosted.length === 0) continue;

    // Place non-worker VMs before worker VMs so workload-carrying VMs sit on the front tier when 2 rows exist.
    const hosted = [
      ...rawHosted.filter((n) => n.role !== "worker"),
      ...rawHosted.filter((n) => n.role === "worker"),
    ];

    // Measure vertical clearance to the nearest server below in the same rack.
    let nearestBelowTopY = -Infinity;
    for (const other of layout.servers) {
      if (other.rackId !== sp.rackId || other.server.id === sp.server.id) continue;
      if (other.topY <= sp.bottomY + 0.001) {
        nearestBelowTopY = Math.max(nearestBelowTopY, other.topY);
      }
    }
    const gapBelow = Number.isFinite(nearestBelowTopY)
      ? sp.bottomY - nearestBelowTopY
      : 1.35;

    const count = hosted.length;
    const rows = count <= 3 ? 1 : 2;
    const colsPerRow = rows === 1 ? count : Math.ceil(count / 2);
    const vmGapX = rows === 1 ? 0.05 : 0.04;
    const vmW =
      rows === 1
        ? count === 1
          ? 0.80
          : count === 2
            ? 0.78
            : clamp((VM_SHELF_WIDTH - 2 * vmGapX - 0.04) / 3, 0.50, 0.66)
        : colsPerRow <= 2
          ? 0.84
          : clamp((VM_SHELF_WIDTH - (colsPerRow - 1) * vmGapX - 0.04) / colsPerRow, 0.34, 0.65);

    const tight = gapBelow < 0.95;
    const vmH =
      rows === 1
        ? clamp(gapBelow * 0.42, 0.31, 0.36)
        : tight
          ? 0.315
          : clamp(gapBelow * 0.27, 0.34, 0.36);

    const rowSpecs: { centerY: number; centerZ: number; items: NodeState[] }[] = [];
    if (rows === 1) {
      rowSpecs.push({
        centerY: sp.bottomY - vmH * 0.5 - (tight ? 0.06 : 0.13),
        centerZ: sp.frontZ + 0.36,
        items: hosted,
      });
    } else {
      const splitIdx = Math.ceil(count / 2);
      const backY = tight ? sp.bottomY - 0.065 : sp.bottomY - 0.19;
      const frontY = tight ? sp.bottomY - 0.405 : sp.bottomY - 0.59;
      rowSpecs.push({
        centerY: backY,
        centerZ: sp.frontZ + 0.34,
        items: hosted.slice(0, splitIdx),
      });
      rowSpecs.push({
        centerY: frontY,
        centerZ: sp.frontZ + (tight ? 0.90 : 0.92),
        items: hosted.slice(splitIdx),
      });
    }

    const shelfRows: HostShelfRow[] = [];
    for (let r = 0; r < rowSpecs.length; r++) {
      const spec = rowSpecs[r]!;
      const rowCols = spec.items.length;
      const rowSpanW = rowCols * vmW + Math.max(0, rowCols - 1) * vmGapX;
      const startX = sp.centerX - rowSpanW * 0.5 + vmW * 0.5;
      const shelfTrayW = Math.max(rowSpanW + 0.14, RACK_INNER_WIDTH * 0.92);
      shelfRows.push({
        centerY: spec.centerY - vmH * 0.5 - POD_SHELF_THICKNESS * 0.5,
        centerZ: spec.centerZ,
        width: Math.min(VM_SHELF_WIDTH + 0.04, shelfTrayW),
        depth: VM_DEPTH + 0.12,
      });

      for (let c = 0; c < rowCols; c++) {
        const vmNode = spec.items[c]!;
        const centerX = startX + c * (vmW + vmGapX);
        const bottomY = spec.centerY - vmH * 0.5;
        const topY = spec.centerY + vmH * 0.5;
        const placement: VmPlacement = {
          nodeId: vmNode.id,
          hostServerId: sp.server.id,
          rackId: sp.rackId,
          centerX,
          centerY: spec.centerY,
          centerZ: spec.centerZ,
          bottomY,
          topY,
          width: vmW,
          height: vmH,
          depth: VM_DEPTH,
          row: r,
          col: c,
        };
        vms.push(placement);
        vmById.set(vmNode.id, placement);
      }
    }

    const shelfPlacement: HostVmShelfPlacement = {
      serverId: sp.server.id,
      rackId: sp.rackId,
      centerX: sp.centerX,
      rows: shelfRows,
    };
    shelves.push(shelfPlacement);
    shelfByServerId.set(sp.server.id, shelfPlacement);
  }

  return { vms, vmById, shelves, shelfByServerId };
}

/**
 * Compute world position of a pod (app instance) sitting on top of its VM block.
 */
export function computeVmPodPosition(
  vm: VmPlacement,
  indexOnVm: number,
  totalOnVm = 1,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const cols = Math.max(2, Math.floor((vm.width - 0.04) / VM_POD_SPACING_X));
  const col = indexOnVm % cols;
  const row = Math.floor(indexOnVm / cols) % 2;
  const stack = Math.floor(indexOnVm / (cols * 2));

  const podsInThisRow = Math.min(cols, Math.max(1, totalOnVm - Math.floor(indexOnVm / cols) * cols));
  const rowSpan = (podsInThisRow - 1) * VM_POD_SPACING_X;
  const x = vm.centerX - rowSpan * 0.5 + col * VM_POD_SPACING_X;
  const y = vm.topY + VM_POD_SIZE * 0.5 + 0.004 + stack * (VM_POD_SIZE * 0.96);
  const needsTwoDepthRows = totalOnVm > cols;
  const z = vm.centerZ + (needsTwoDepthRows ? (row === 0 ? -0.055 : 0.055) : 0);
  return out.set(x, y, z);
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
  const startX = server.centerX - (MAX_PODS_PER_ROW - 1) * 0.5 * POD_SPACING_X;
  const x = startX + col * POD_SPACING_X;
  const y =
    server.shelfCenterY +
    POD_SHELF_THICKNESS * 0.5 +
    POD_SIZE * 0.5 +
    0.004 +
    row * (POD_SIZE * 0.85);
  const z = server.shelfCenterZ + (row === 0 ? -0.10 : 0.13);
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
  const cols = 5;
  const col = indexInPending % cols;
  const row = Math.floor(indexInPending / cols) % 4;
  const stack = Math.floor(indexInPending / (cols * 4));
  const spacingX = 0.28;
  const spacingZ = 0.28;
  const x = pendingOrigin.x + (col - (cols - 1) * 0.5) * spacingX;
  const y = pendingOrigin.y + 0.07 + POD_SIZE * 0.55 + stack * (POD_SIZE * 1.25);
  const z = pendingOrigin.z - 0.22 + row * spacingZ;
  return out.set(x, y, z);
}

export interface PodPlacementResult {
  targets: Map<Id, THREE.Vector3>;
  scales: Map<Id, number>;
}

/**
 * Compute target world coordinates and relative scale (1.0 on bare metal / Pending,
 * VM_POD_SCALE on VM blocks) for every pod in a ClusterSnapshot.
 */
export function computeAllPodPlacements(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
  vmLayout?: VmLayoutData,
): PodPlacementResult {
  const resolvedVmLayout =
    vmLayout ??
    (snapshot.nodes.some((n) => n.hostServerId)
      ? computeVmPlacements(layout, snapshot.nodes)
      : undefined);

  const targets = new Map<Id, THREE.Vector3>();
  const scales = new Map<Id, number>();
  const serverBuckets = new Map<Id, PodState[]>();
  const vmBuckets = new Map<Id, PodState[]>();
  const pendingPods: PodState[] = [];

  for (const pod of snapshot.pods) {
    if (!pod.nodeId || pod.phase === "pending") {
      pendingPods.push(pod);
      continue;
    }
    if (resolvedVmLayout?.vmById.has(pod.nodeId)) {
      let list = vmBuckets.get(pod.nodeId);
      if (!list) {
        list = [];
        vmBuckets.set(pod.nodeId, list);
      }
      list.push(pod);
      continue;
    }
    if (layout.serverById.has(pod.nodeId)) {
      let list = serverBuckets.get(pod.nodeId);
      if (!list) {
        list = [];
        serverBuckets.set(pod.nodeId, list);
      }
      list.push(pod);
      continue;
    }
    pendingPods.push(pod);
  }

  for (const [nodeId, list] of serverBuckets) {
    const server = layout.serverById.get(nodeId);
    if (!server) continue;
    for (let i = 0; i < list.length; i++) {
      const pod = list[i]!;
      targets.set(pod.id, computePodShelfPosition(server, i));
      scales.set(pod.id, 1);
    }
  }

  if (resolvedVmLayout) {
    for (const [nodeId, list] of vmBuckets) {
      const vm = resolvedVmLayout.vmById.get(nodeId);
      if (!vm) continue;
      for (let i = 0; i < list.length; i++) {
        const pod = list[i]!;
        targets.set(pod.id, computeVmPodPosition(vm, i, list.length));
        scales.set(pod.id, VM_POD_SCALE);
      }
    }
  }

  for (let i = 0; i < pendingPods.length; i++) {
    const pod = pendingPods[i]!;
    targets.set(pod.id, computePendingPodPosition(layout.pendingOrigin, i));
    scales.set(pod.id, 1);
  }

  return { targets, scales };
}

/**
 * Compute target world coordinates for every pod in a ClusterSnapshot.
 */
export function computeAllPodTargets(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
  vmLayout?: VmLayoutData,
): Map<Id, THREE.Vector3> {
  return computeAllPodPlacements(snapshot, layout, vmLayout).targets;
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

  const aislePush = clamp(0.62 + horizDist * 0.14, 0.62, 1.55);
  const verticalLift = clamp(0.32 + horizDist * 0.08 + vertDist * 0.12, 0.32, 1.15);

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
  verticalTargetOffset = 0,
): CameraFraming {
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  center.y += verticalTargetOffset;

  const safeAspect = clamp(Number.isFinite(aspect) ? aspect : 16 / 9, 0.5, 3.0);
  const halfFovV = THREE.MathUtils.degToRad(CAMERA_FOV_DEG) * 0.5;
  const halfFovH = Math.atan(Math.tan(halfFovV) * safeAspect);

  const distV = (Math.max(1.2, size.y) * padding * 0.5) / Math.tan(halfFovV);
  const distH = (Math.max(1.5, size.x) * padding * 0.5) / Math.tan(halfFovH);
  const dist = Math.max(distV, distH) + size.z * 0.42;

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
  vmLayout?: VmLayoutData,
): CameraFraming {
  const resolvedVmLayout =
    vmLayout ??
    (nodes.some((n) => n.hostServerId)
      ? computeVmPlacements(layout, nodes)
      : undefined);
  const hasVms = Boolean(resolvedVmLayout && resolvedVmLayout.vms.length > 0);

  if (preset === "room" || layout.racks.length === 0) {
    const box = layout.bounds.clone();
    if (box.isEmpty()) {
      box.set(new THREE.Vector3(-4, 1.5, -1), new THREE.Vector3(4, 5, 1.5));
    }
    if (resolvedVmLayout) {
      for (const vm of resolvedVmLayout.vms) {
        box.expandByPoint(
          new THREE.Vector3(
            vm.centerX - vm.width * 0.5,
            vm.bottomY - 0.08,
            vm.centerZ - vm.depth * 0.5,
          ),
        );
        box.expandByPoint(
          new THREE.Vector3(
            vm.centerX + vm.width * 0.5,
            vm.topY + 0.16,
            vm.centerZ + vm.depth * 0.5 + 0.08,
          ),
        );
      }
    }
    const sizeY = box.max.y - box.min.y;
    return frameBox(box, aspect, 1.32, 5, 8, -sizeY * 0.08);
  }

  const targetRoles =
    preset === "control-plane"
      ? new Set(["control-plane"])
      : new Set(["worker", "infra"]);

  const matchingRackIds = new Set<Id>();
  const matchingServers: ServerPlacement[] = [];
  const seenServerIds = new Set<Id>();
  for (const node of nodes) {
    if (!targetRoles.has(node.role)) continue;
    const sp = layout.serverById.get(node.hostServerId ?? node.id);
    if (sp) {
      matchingRackIds.add(sp.rackId);
      if (!seenServerIds.has(sp.server.id)) {
        seenServerIds.add(sp.server.id);
        matchingServers.push(sp);
      }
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
      return frameBox(layout.bounds.clone(), aspect, 1.18, 5, 8);
    }
  }

  const box = new THREE.Box3();
  for (const rackId of matchingRackIds) {
    const r = layout.rackById.get(rackId);
    if (!r) continue;
    const rackServers = matchingServers.filter((s) => s.rackId === rackId);
    let minY = r.occupiedMinY;
    let maxY = r.occupiedMaxY;
    let maxZ = POD_SHELF_Z + POD_SHELF_DEPTH * 0.4;
    if (rackServers.length > 0) {
      minY = Infinity;
      maxY = -Infinity;
      for (const sp of rackServers) {
        const shelfMin = resolvedVmLayout?.shelfByServerId.has(sp.server.id)
          ? sp.bottomY - 0.1
          : sp.shelfCenterY - POD_SHELF_THICKNESS * 0.5 - 0.06;
        minY = Math.min(minY, shelfMin);
        maxY = Math.max(maxY, sp.topY + 0.34);
      }
    }
    if (resolvedVmLayout) {
      for (const vm of resolvedVmLayout.vms) {
        if (vm.rackId !== rackId) continue;
        minY = Math.min(minY, vm.bottomY - 0.08);
        maxY = Math.max(maxY, vm.topY + 0.16);
        maxZ = Math.max(maxZ, vm.centerZ + vm.depth * 0.5 + 0.08);
      }
    }
    box.expandByPoint(
      new THREE.Vector3(r.centerX - RACK_WIDTH * 0.5, minY, -RACK_DEPTH * 0.35),
    );
    box.expandByPoint(
      new THREE.Vector3(r.centerX + RACK_WIDTH * 0.5, maxY, maxZ),
    );
  }

  // For workers view, include the Pending pad alongside the occupied U range
  if (preset === "workers") {
    box.expandByPoint(
      new THREE.Vector3(
        layout.pendingOrigin.x + PENDING_PAD_WIDTH * 0.5 + 0.1,
        layout.pendingOrigin.y,
        layout.pendingOrigin.z + PENDING_PAD_DEPTH * 0.45,
      ),
    );
    box.expandByPoint(
      new THREE.Vector3(
        layout.pendingOrigin.x + PENDING_PAD_WIDTH * 0.5 + 0.1,
        layout.pendingOrigin.y + 1.15,
        layout.pendingOrigin.z - PENDING_PAD_DEPTH * 0.35,
      ),
    );
    const sizeY = box.max.y - box.min.y;
    const padding = hasVms && matchingRackIds.size >= 3 ? 1.24 : 1.38;
    return frameBox(box, aspect, padding, -4, 7, -sizeY * 0.08);
  }

  const sizeY = box.max.y - box.min.y;
  const padding = hasVms && matchingRackIds.size >= 3 ? 1.24 : 1.38;
  return frameBox(box, aspect, padding, 7, 7, -sizeY * 0.08);
}

export function computeNodeFollowFraming(
  nodeId: Id,
  layout: DatacenterLayout,
  aspect: number,
  vmLayout?: VmLayoutData,
): CameraFraming | null {
  const vm = vmLayout?.vmById.get(nodeId);
  if (vm) {
    const rack = layout.rackById.get(vm.rackId);
    const box = new THREE.Box3(
      new THREE.Vector3(
        vm.centerX - Math.max(0.82, vm.width * 1.15),
        Math.max(0.15, vm.bottomY - 0.32),
        Math.max(-0.2, vm.centerZ - 0.72),
      ),
      new THREE.Vector3(
        vm.centerX + Math.max(0.82, vm.width * 1.15),
        Math.min(rack ? rack.totalHeight : 7.5, vm.topY + 0.52),
        vm.centerZ + 0.45,
      ),
    );
    return frameBox(box, aspect, 1.22, 5, 6, -0.06);
  }

  const sp = layout.serverById.get(nodeId);
  if (!sp) return null;

  const rack = layout.rackById.get(sp.rackId);
  const box = new THREE.Box3(
    new THREE.Vector3(
      sp.centerX - RACK_WIDTH * 0.68,
      Math.max(0.15, sp.centerY - 0.92),
      -0.1,
    ),
    new THREE.Vector3(
      sp.centerX + RACK_WIDTH * 0.68,
      Math.min(rack ? rack.totalHeight : 7.5, sp.centerY + 0.92),
      POD_SHELF_Z + 0.55,
    ),
  );

  return frameBox(box, aspect, 1.22, 6, 6, -0.14);
}
