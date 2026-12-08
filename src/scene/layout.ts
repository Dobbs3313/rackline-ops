import * as THREE from "three";
import {
  STATUS_COLORS,
  type CameraPreset,
  type ClusterSnapshot,
  type DatastoreState,
  type Id,
  type NetworkDeviceLayout,
  type NodeLifecycle,
  type NodeState,
  type PodState,
  type RackLayout,
  type ServerLayout,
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

export const VM_POD_SIZE = 0.115;
export const VM_POD_SCALE = VM_POD_SIZE / POD_SIZE;
export const VM_POD_SPACING_X = 0.14;
export const VM_POD_SPACING_Z = 0.115;
export const VM_SHELF_WIDTH = 2.68;
export const VM_DEPTH = 0.24;
export const VM_RACK_SPACING = 2.86;
export const VM_U_HEIGHT = 0.25;

export const POD_SHELF_DEPTH = 0.52;
export const POD_SHELF_THICKNESS = 0.024;
export const POD_SHELF_Z = SERVER_FRONT_Z + 0.28;

export const PENDING_PAD_WIDTH = 1.65;
export const PENDING_PAD_DEPTH = 1.50;
export const PENDING_OFFSET_X = 2.04;
export const PENDING_Z = 0.45;
export const VM_PENDING_PAD_WIDTH = 1.34;
export const VM_PENDING_PAD_DEPTH = 1.28;
export const VM_PENDING_OFFSET_X = 2.16;
export const VM_PENDING_Z = 0.52;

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
  restoreRewindSeconds: number;
  restoreDissolveSeconds: number;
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
    podFlightSeconds: clamp(1.35 - 0.385 * logSpeed, 0.34, 1.35),
    versionFlashSeconds: clamp(0.95 - 0.22 * logSpeed, 0.28, 0.95),
    readyFlashSeconds: clamp(0.85 - 0.20 * logSpeed, 0.25, 0.85),
    drainPulseSeconds: clamp(1.1 - 0.24 * logSpeed, 0.35, 1.1),
    vmRecreateSeconds: clamp(1.3 - 0.30 * logSpeed, 0.42, 1.3),
    vmMaterializeSeconds: clamp(0.65 - 0.16 * logSpeed, 0.24, 0.65),
    restoreRewindSeconds: clamp(2.8 - 0.35 * logSpeed, 1.8, 2.8),
    restoreDissolveSeconds: clamp(3.6 - 0.45 * logSpeed, 2.4, 3.6),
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

const STEADY_ACTIVITIES: ReadonlySet<string> = new Set([
  "running",
  "ready",
  "idle",
  "healthy",
]);

/**
 * True when a bare-metal node carries a non-steady `NodeState.activity` string
 * (such as an active admin shell session on that host). VM nodes (`hostServerId`)
 * render their own VM activity pill and never trigger bare-metal admin focus.
 */
export function isNodeActiveFocus(node: NodeState): boolean {
  if (isVmNode(node) || node.unreachable) {
    return false;
  }
  const act = node.activity?.trim();
  if (!act) {
    return false;
  }
  return !STEADY_ACTIVITIES.has(act.toLowerCase());
}

/**
 * Format a concise, projector-readable activity label for a bare-metal node banner.
 * Strips an optional leading "admin shell:" / "shell:" prefix because the badge renders
 * a terminal prompt glyph alongside the text.
 */
export function formatActiveFocusLabel(node: NodeState, maxDetailChars = 34): string {
  const raw = node.activity?.trim() ?? "";
  if (!raw) {
    return node.name;
  }
  const stripped = raw.replace(/^(?:admin\s+)?shell\s*:\s*/i, "").trim() || raw;
  const detail =
    stripped.length > maxDetailChars
      ? `${stripped.slice(0, Math.max(8, maxDetailChars - 1)).trimEnd()}…`
      : stripped;
  return `${node.name} · ${detail}`;
}

export function hasCommandOperationLog(
  snapshot: Pick<ClusterSnapshot, "operationLog"> | null | undefined,
): boolean {
  return Boolean(snapshot?.operationLog?.some((line) => line.kind === "command"));
}

export function isNodeFailedState(node: NodeState): boolean {
  return (
    node.lifecycle === "failed" ||
    node.power === "faulted" ||
    Boolean(node.activity && /\bfail/i.test(node.activity))
  );
}

export type DatastoreMemberVisualStatus =
  | "leader"
  | "healthy"
  | "unhealthy"
  | "removed";

export interface DatastoreMemberBadgeInfo {
  nodeId: Id;
  kind: string;
  memberName: string;
  status: DatastoreMemberVisualStatus;
  isLeader: boolean;
  badgeText: string;
  accentHex: string;
}

/**
 * Platform-neutral classification of a consensus datastore member for 3D badges.
 */
export function classifyDatastoreMember(
  kind: string,
  member: DatastoreState["members"][number],
): DatastoreMemberBadgeInfo {
  const cleanKind = kind.trim() || "datastore";
  if (member.removed) {
    return {
      nodeId: member.nodeId,
      kind: cleanKind,
      memberName: member.name,
      status: "removed",
      isLeader: false,
      badgeText: `${cleanKind} · REMOVED`,
      accentHex: "#64748b",
    };
  }
  if (!member.healthy) {
    return {
      nodeId: member.nodeId,
      kind: cleanKind,
      memberName: member.name,
      status: "unhealthy",
      isLeader: false,
      badgeText: `${cleanKind} · UNHEALTHY`,
      accentHex: STATUS_COLORS.failed,
    };
  }
  if (member.isLeader) {
    return {
      nodeId: member.nodeId,
      kind: cleanKind,
      memberName: member.name,
      status: "leader",
      isLeader: true,
      badgeText: `${cleanKind} ★ LEADER`,
      accentHex: "#f59e0b",
    };
  }
  return {
    nodeId: member.nodeId,
    kind: cleanKind,
    memberName: member.name,
    status: "healthy",
    isLeader: false,
    badgeText: `${cleanKind} · HEALTHY`,
    accentHex: STATUS_COLORS.newVersion,
  };
}

export function findDatastoreMemberForNode(
  datastore: DatastoreState | undefined,
  nodeId: Id,
): DatastoreMemberBadgeInfo | null {
  if (!datastore) {
    return null;
  }
  const member = datastore.members.find((m) => m.nodeId === nodeId);
  if (!member) {
    return null;
  }
  return classifyDatastoreMember(datastore.kind, member);
}

export type BareMetalProvisionStage =
  | "none"
  | "powered-off"
  | "bmc-power-on"
  | "post-sweep"
  | "reimaging"
  | "joining";

const BMC_POWER_ACT_RE =
  /\b(bmc|power[\s-]?on|redfish|ilo|ipmi|provisioning\s+host|inspecting|baremetalhost|metal)\b/i;
const POST_ACT_RE = /\b(post|firmware|bios|uefi|booting\s+hardware)\b/i;
const REIMAGE_ACT_RE =
  /\b(install|re-?imag|provision|pxe|boot\s+iso|deploying\s+os|writing\s+image|flashing|rhcos|ignition)\b/i;
const JOIN_ACT_RE =
  /\b(join|rejoin|csr|register|etcd\s+member|syncing|member\s+add|bootstrapping|starting\s+cluster)\b/i;

/**
 * Classify bare-metal replacement / re-provisioning stages strictly from
 * platform-neutral NodeState fields and whether this node recently left a
 * faulted / powered-off state. Returns "none" for normal upgrade transitions so
 * existing Lesson 1-3 visuals stay untouched.
 */
export function classifyBareMetalProvisionStage(
  node: NodeState,
  inReprovisionSequence = false,
): BareMetalProvisionStage {
  if (
    isVmNode(node) ||
    isNodeFailedState(node) ||
    node.lifecycle === "ready" ||
    node.lifecycle === "cordoned" ||
    node.lifecycle === "draining"
  ) {
    return "none";
  }

  const act = node.activity?.trim() ?? "";
  const hasBmcPowerAct = Boolean(act && BMC_POWER_ACT_RE.test(act));
  const hasPostAct = Boolean(act && POST_ACT_RE.test(act));
  const hasReimageAct = Boolean(act && REIMAGE_ACT_RE.test(act));
  const hasJoinAct = Boolean(act && JOIN_ACT_RE.test(act));

  if (node.power === "off" && node.lifecycle !== "rebooting") {
    return hasBmcPowerAct ? "bmc-power-on" : "powered-off";
  }

  if (node.power === "post" || node.lifecycle === "post") {
    if (inReprovisionSequence || hasBmcPowerAct || hasPostAct || hasReimageAct) {
      return "post-sweep";
    }
    return "none";
  }

  if (node.lifecycle === "updating") {
    if (inReprovisionSequence || hasReimageAct || hasBmcPowerAct) {
      return "reimaging";
    }
    return "none";
  }

  if (node.lifecycle === "starting") {
    return hasBmcPowerAct ? "bmc-power-on" : "joining";
  }

  if (node.lifecycle === "not-ready") {
    if (inReprovisionSequence || hasJoinAct) {
      return "joining";
    }
    if (hasBmcPowerAct) {
      return "bmc-power-on";
    }
    return "none";
  }

  return "none";
}

/**
 * Determine whether a node should show the cordoned amber hazard outline and
 * SchedulingDisabled tag. Control-plane and infra nodes have `schedulable === false`
 * even when idle/ready, so they only show as cordoned during an active update.
 * Workers that are still `schedulable === true` (e.g. running pre-drain in-place
 * steps) are not flagged as cordoned until marked unschedulable or cordoned/draining.
 * VM nodes use their activity tag and working outline rather than a Kubernetes
 * SchedulingDisabled cordon banner unless explicitly in lifecycle "cordoned".
 */
export function isNodeCordoned(node: NodeState): boolean {
  if (node.joined === false) {
    return false;
  }
  if (node.lifecycle === "failed") {
    return false;
  }
  if (isVmNode(node)) {
    return node.lifecycle === "cordoned";
  }
  if (node.lifecycle === "cordoned" || node.lifecycle === "draining") {
    return true;
  }
  if (ACTIVE_CORDONED_LIFECYCLES.has(node.lifecycle)) {
    return !node.schedulable;
  }
  if (node.role === "worker" && !node.schedulable) {
    return true;
  }
  return false;
}

function normalizeVersionString(version: string): string {
  return version.trim().replace(/^v/i, "");
}

export function isNodeNewVersion(
  node: NodeState,
  fromVersion: string,
  toVersion: string,
): boolean {
  if (!node.version) {
    return false;
  }
  const normNode = normalizeVersionString(node.version);
  if (node.targetVersion) {
    return normNode === normalizeVersionString(node.targetVersion);
  }
  const normFrom = normalizeVersionString(fromVersion);
  const normTo = normalizeVersionString(toVersion);
  if (normTo && normNode === normTo && normFrom !== normTo) {
    return true;
  }
  if (normFrom && normNode !== normFrom) {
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
  if (node.joined === false) {
    return false;
  }
  return ACTIVE_FOLLOW_LIFECYCLES.has(node.lifecycle) || Boolean(node.unreachable);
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

  // Bare-metal nodes with active focus (non-steady NodeState.activity, e.g. admin shell)
  // take immediate priority so auto-follow tracks whichever server the admin is on.
  const activeFocusNodes = nodes.filter((n) => isNodeActiveFocus(n));
  if (activeFocusNodes.length > 0) {
    for (let i = recentActiveOrder.length - 1; i >= 0; i--) {
      const id = recentActiveOrder[i];
      if (!id) continue;
      const node = byId.get(id);
      if (node && isNodeActiveFocus(node)) {
        return id;
      }
    }
    if (currentFollowId) {
      const current = byId.get(currentFollowId);
      if (current && isNodeActiveFocus(current)) {
        return currentFollowId;
      }
    }
    return activeFocusNodes[0]!.id;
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
  startU: number;
  displayHeightU: number;
  uHeight: number;
  hasVms: boolean;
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

export interface NetworkDevicePlacement {
  device: NetworkDeviceLayout;
  rackId: Id;
  centerX: number;
  centerY: number;
  bottomY: number;
  topY: number;
  chassisHeight: number;
  frontZ: number;
  /** Effective 1-based U slot after any VM-rack vertical compaction. */
  visualSlotU: number;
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
  networkDevices: NetworkDevicePlacement[];
  networkDeviceById: Map<Id, NetworkDevicePlacement>;
  blankingPanels: BlankingPanelPlacement[];
  pendingOrigin: THREE.Vector3;
  pendingPadWidth: number;
  pendingPadDepth: number;
  hasVms: boolean;
  bounds: THREE.Box3;
}

/**
 * Subdivide unused U slots in a rack into standard 1U–4U blanking panels
 * so racks look populated rather than hollow.
 */
export function computeRackBlankingPanels(
  rack: RackLayout,
  serversInRack: readonly ServerLayout[],
  startU = 1,
  endU?: number,
  uHeight = U_HEIGHT,
  extraOccupied?: readonly { slotU: number; spanU: number }[],
): BlankingPanelPlacement[] {
  const fullHeightU = Math.max(4, rack.heightU || 42);
  const minU = clamp(Math.round(startU), 1, fullHeightU);
  const maxU = clamp(Math.round(endU ?? fullHeightU), minU, fullHeightU);
  const occupied = new Uint8Array(fullHeightU + 1);

  for (const s of serversInRack) {
    const spanU = s.formFactor === "2U" ? 2 : 1;
    const sStart = clamp(Math.round(s.slotU), 1, Math.max(1, fullHeightU - spanU + 1));
    for (let u = sStart; u < sStart + spanU && u <= fullHeightU; u++) {
      occupied[u] = 1;
    }
  }
  if (extraOccupied) {
    for (const item of extraOccupied) {
      const spanU = Math.max(1, Math.round(item.spanU));
      const dStart = clamp(Math.round(item.slotU), 1, Math.max(1, fullHeightU - spanU + 1));
      for (let u = dStart; u < dStart + spanU && u <= fullHeightU; u++) {
        occupied[u] = 1;
      }
    }
  }

  const panels: BlankingPanelPlacement[] = [];
  let u = minU;
  while (u <= maxU) {
    if (occupied[u] === 1) {
      u++;
      continue;
    }
    let runEnd = u;
    while (runEnd + 1 <= maxU && occupied[runEnd + 1] === 0) {
      runEnd++;
    }
    let cursor = u;
    while (cursor <= runEnd) {
      const rem = runEnd - cursor + 1;
      const chunk = rem >= 4 ? 4 : rem >= 2 ? 2 : 1;
      const bottomY = PLINTH_HEIGHT + (cursor - minU) * uHeight;
      const slotHeight = chunk * uHeight;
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

export interface DatacenterLayoutOptions {
  hasVms?: boolean;
  networkDevices?: readonly NetworkDeviceLayout[];
}

export function computeDatacenterLayout(
  racks: readonly RackLayout[],
  servers: readonly ServerLayout[],
  options?: DatacenterLayoutOptions,
): DatacenterLayout {
  const hasVms = Boolean(options?.hasVms);
  const rawNetworkDevices = options?.networkDevices ?? [];
  const rackSpacing = hasVms ? VM_RACK_SPACING : RACK_SPACING;
  const uHeight = hasVms ? VM_U_HEIGHT : U_HEIGHT;
  const pendingOffsetX = hasVms ? VM_PENDING_OFFSET_X : PENDING_OFFSET_X;
  const pendingZ = hasVms ? VM_PENDING_Z : PENDING_Z;
  const pendingPadWidth = hasVms ? VM_PENDING_PAD_WIDTH : PENDING_PAD_WIDTH;
  const pendingPadDepth = hasVms ? VM_PENDING_PAD_DEPTH : PENDING_PAD_DEPTH;

  const sortedRacks = [...racks].sort((a, b) => {
    if (a.floorIndex !== b.floorIndex) {
      return a.floorIndex - b.floorIndex;
    }
    return a.id.localeCompare(b.id);
  });

  // For VM-on-host layouts, trim rack height tightly around the occupied U range
  // so 2-row shelves and app cubes fit cleanly inside the whole-room view.
  let globalMinOccupiedU = Infinity;
  let globalMaxOccupiedU = -Infinity;
  const rackHeightById = new Map<Id, number>();
  for (const r of sortedRacks) {
    rackHeightById.set(r.id, Math.max(4, r.heightU || 42));
  }
  if (hasVms && servers.length > 0) {
    for (const s of servers) {
      const maxRackU = rackHeightById.get(s.rackId) ?? 42;
      const spanU = s.formFactor === "2U" ? 2 : 1;
      const startSlot = clamp(Math.round(s.slotU), 1, Math.max(1, maxRackU - spanU + 1));
      globalMinOccupiedU = Math.min(globalMinOccupiedU, startSlot);
      globalMaxOccupiedU = Math.max(globalMaxOccupiedU, startSlot + spanU - 1);
    }
  }

  // In VM-trimmed racks, compact the empty gap between the highest hypervisor host
  // and the rack-top network gear while preserving exact relative U ordering across all racks.
  let minNetU = Infinity;
  let maxNetU = -Infinity;
  for (const d of rawNetworkDevices) {
    const maxRackU = rackHeightById.get(d.rackId) ?? 42;
    const spanU = d.heightU === 2 ? 2 : 1;
    const startSlot = clamp(Math.round(d.slotU), 1, Math.max(1, maxRackU - spanU + 1));
    minNetU = Math.min(minNetU, startSlot);
    maxNetU = Math.max(maxNetU, startSlot + spanU - 1);
  }
  const vmNetSlotShift =
    hasVms &&
    Number.isFinite(globalMaxOccupiedU) &&
    Number.isFinite(minNetU) &&
    minNetU > globalMaxOccupiedU + 2
      ? minNetU - (globalMaxOccupiedU + 2)
      : 0;
  const effectiveMaxNetU = Number.isFinite(maxNetU) ? maxNetU - vmNetSlotShift : -Infinity;

  // Center the racks + pending zone cleanly around x = 0
  const rackSpan =
    sortedRacks.length > 0 ? (sortedRacks.length - 1) * rackSpacing : 0;
  const totalRowWidth = rackSpan + pendingOffsetX;
  const firstRackX =
    sortedRacks.length > 0 ? -totalRowWidth * 0.5 + 0.25 : -pendingOffsetX * 0.5;

  const rackPlacements: RackPlacement[] = [];
  const rackById = new Map<Id, RackPlacement>();

  for (let i = 0; i < sortedRacks.length; i++) {
    const rack = sortedRacks[i]!;
    const heightU = Math.max(4, rack.heightU || 42);
    const startU =
      hasVms && Number.isFinite(globalMinOccupiedU)
        ? clamp(globalMinOccupiedU - 4, 1, heightU)
        : 1;
    const rawVmEndU =
      hasVms && Number.isFinite(globalMaxOccupiedU)
        ? Math.max(globalMaxOccupiedU + 1, effectiveMaxNetU)
        : heightU;
    const endU =
      hasVms && Number.isFinite(globalMaxOccupiedU)
        ? clamp(rawVmEndU, startU, heightU)
        : heightU;
    const displayHeightU = Math.max(4, endU - startU + 1);
    const centerX = firstRackX + i * rackSpacing;
    const totalHeight = PLINTH_HEIGHT + displayHeightU * uHeight + HEADER_HEIGHT;
    const placement: RackPlacement = {
      rack,
      centerX,
      baseY: 0,
      innerBottomY: PLINTH_HEIGHT,
      totalHeight,
      occupiedMinY: PLINTH_HEIGHT,
      occupiedMaxY: totalHeight,
      startU,
      displayHeightU,
      uHeight,
      hasVms,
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
    const relSlot = clampedSlot - rackPlacement.startU;
    const bottomY = rackPlacement.innerBottomY + relSlot * rackPlacement.uHeight;
    const slotHeight = spanU * rackPlacement.uHeight;
    const topY = bottomY + slotHeight;
    const chassisHeight = slotHeight * 0.90;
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

  // Place rack-mounted network devices (switches & routers)
  const networkDevicePlacements: NetworkDevicePlacement[] = [];
  const networkDeviceById = new Map<Id, NetworkDevicePlacement>();
  for (const device of rawNetworkDevices) {
    const rackPlacement = rackById.get(device.rackId);
    if (!rackPlacement) {
      continue;
    }
    const heightU = Math.max(4, rackPlacement.rack.heightU || 42);
    const spanU = device.heightU === 2 ? 2 : 1;
    const rawClamped = clamp(
      Math.round(device.slotU),
      1,
      Math.max(1, heightU - spanU + 1),
    );
    const visualSlotU = clamp(
      rawClamped - vmNetSlotShift,
      rackPlacement.startU,
      Math.max(rackPlacement.startU, rackPlacement.startU + rackPlacement.displayHeightU - spanU),
    );
    const relSlot = visualSlotU - rackPlacement.startU;
    const bottomY = rackPlacement.innerBottomY + relSlot * rackPlacement.uHeight;
    const slotHeight = spanU * rackPlacement.uHeight;
    const topY = bottomY + slotHeight;
    const chassisHeight = slotHeight * 0.90;
    const centerY = bottomY + slotHeight * 0.5;

    const placement: NetworkDevicePlacement = {
      device,
      rackId: rackPlacement.rack.id,
      centerX: rackPlacement.centerX,
      centerY,
      bottomY,
      topY,
      chassisHeight,
      frontZ: SERVER_FRONT_Z,
      visualSlotU,
    };
    networkDevicePlacements.push(placement);
    networkDeviceById.set(device.id, placement);
  }

  // Record per-rack occupied vertical bounds and generate blanking panels
  const blankingPanels: BlankingPanelPlacement[] = [];
  for (const rp of rackPlacements) {
    const rackServers = serverPlacements.filter((sp) => sp.rackId === rp.rack.id);
    const rackDevices = networkDevicePlacements.filter((nd) => nd.rackId === rp.rack.id);
    if (rackServers.length > 0) {
      let minY = Infinity;
      let maxY = -Infinity;
      for (const sp of rackServers) {
        const bottomExtent = hasVms
          ? sp.bottomY - 0.96
          : sp.shelfCenterY - POD_SHELF_THICKNESS * 0.5 - 0.06;
        minY = Math.min(minY, bottomExtent);
        maxY = Math.max(maxY, hasVms ? sp.topY + 0.12 : sp.topY + 0.34);
      }
      if (rackDevices.length > 0) {
        for (const nd of rackDevices) {
          maxY = Math.max(maxY, nd.topY + HEADER_HEIGHT);
        }
      }
      rp.occupiedMinY = Math.max(0.1, minY);
      rp.occupiedMaxY =
        hasVms || rackDevices.length > 0
          ? rp.totalHeight
          : Math.min(rp.totalHeight, maxY);
    } else if (rackDevices.length > 0) {
      let minY = Infinity;
      for (const nd of rackDevices) {
        minY = Math.min(minY, nd.bottomY - 0.45);
      }
      rp.occupiedMinY = Math.max(PLINTH_HEIGHT, minY);
      rp.occupiedMaxY = rp.totalHeight;
    }
    blankingPanels.push(
      ...computeRackBlankingPanels(
        rp.rack,
        rackServers.map((sp) => sp.server),
        rp.startU,
        rp.startU + rp.displayHeightU - 1,
        rp.uHeight,
        rackDevices.map((nd) => ({
          slotU: nd.visualSlotU,
          spanU: nd.device.heightU === 2 ? 2 : 1,
        })),
      ),
    );
  }

  const lastRackX =
    rackPlacements.length > 0
      ? rackPlacements[rackPlacements.length - 1]!.centerX
      : -pendingOffsetX * 0.5;

  // Elevate Pending platform alongside the lower occupied servers so framing stays tight.
  const pendingY = Number.isFinite(globalMinServerBottomY)
    ? hasVms
      ? clamp(globalMinServerBottomY - 0.86, 0.18, 2.1)
      : clamp(globalMinServerBottomY - 0.48, 0, 2.35)
    : 0;

  const pendingOrigin = new THREE.Vector3(
    lastRackX + pendingOffsetX,
    pendingY,
    pendingZ,
  );

  const rackHalfW = hasVms ? VM_SHELF_WIDTH * 0.5 : RACK_WIDTH * 0.5;
  const bounds = new THREE.Box3();
  if (rackPlacements.length > 0) {
    for (const r of rackPlacements) {
      bounds.expandByPoint(
        new THREE.Vector3(r.centerX - rackHalfW, r.occupiedMinY, -RACK_DEPTH * 0.45),
      );
      bounds.expandByPoint(
        new THREE.Vector3(
          r.centerX + rackHalfW,
          r.occupiedMaxY,
          hasVms ? SERVER_FRONT_Z + 0.85 : POD_SHELF_Z + POD_SHELF_DEPTH * 0.5,
        ),
      );
    }
  }
  bounds.expandByPoint(
    new THREE.Vector3(
      pendingOrigin.x - Math.max(pendingPadWidth * 0.5, 0.78),
      pendingOrigin.y,
      pendingOrigin.z - pendingPadDepth * 0.5,
    ),
  );
  bounds.expandByPoint(
    new THREE.Vector3(
      pendingOrigin.x + Math.max(pendingPadWidth * 0.5, 0.78) + 0.10,
      pendingOrigin.y + 1.15,
      pendingOrigin.z + pendingPadDepth * 0.5,
    ),
  );

  return {
    racks: rackPlacements,
    rackById,
    servers: serverPlacements,
    serverById,
    networkDevices: networkDevicePlacements,
    networkDeviceById,
    blankingPanels,
    pendingOrigin,
    pendingPadWidth,
    pendingPadDepth,
    hasVms,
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
    const vmGapX = rows === 1 ? 0.06 : 0.05;
    const vmW =
      rows === 1
        ? count === 1
          ? 1.18
          : count === 2
            ? 1.24
            : clamp((VM_SHELF_WIDTH - 2 * vmGapX - 0.04) / 3, 0.70, 0.86)
        : colsPerRow <= 2
          ? 1.22
          : clamp((VM_SHELF_WIDTH - (colsPerRow - 1) * vmGapX - 0.04) / colsPerRow, 0.56, 0.85);

    const tight = gapBelow < 0.92;
    const vmH =
      rows === 1
        ? clamp(gapBelow * 0.42, 0.38, 0.44)
        : tight
          ? 0.35
          : clamp(gapBelow * 0.40, 0.39, 0.41);

    const rowSpecs: { centerY: number; centerZ: number; items: NodeState[] }[] = [];
    if (rows === 1) {
      rowSpecs.push({
        centerY: sp.bottomY - vmH * 0.5 - (tight ? 0.05 : 0.11),
        centerZ: sp.frontZ + 0.36,
        items: hosted,
      });
    } else {
      const splitIdx = Math.ceil(count / 2);
      const backY = tight ? sp.bottomY - 0.04 - vmH * 0.5 : sp.bottomY - 0.025 - vmH * 0.5;
      const frontY = tight ? sp.bottomY - 0.46 - vmH * 0.5 : sp.bottomY - 0.545 - vmH * 0.5;
      rowSpecs.push({
        centerY: backY,
        centerZ: sp.frontZ + 0.26,
        items: hosted.slice(0, splitIdx),
      });
      rowSpecs.push({
        centerY: frontY,
        centerZ: sp.frontZ + (tight ? 0.68 : 0.70),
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
 * Compute world position of a pod (app instance) sitting on top of its VM block,
 * cleanly separated above the VM nameplate.
 */
export function computeVmPodPosition(
  vm: VmPlacement,
  indexOnVm: number,
  totalOnVm = 1,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const cols = Math.max(3, Math.floor((vm.width - 0.04) / VM_POD_SPACING_X));
  const col = indexOnVm % cols;
  const row = Math.floor(indexOnVm / cols) % 2;
  const stack = Math.floor(indexOnVm / (cols * 2));

  const podsInThisRow = Math.min(cols, Math.max(1, totalOnVm - Math.floor(indexOnVm / cols) * cols));
  const rowSpan = (podsInThisRow - 1) * VM_POD_SPACING_X;
  const x = vm.centerX - rowSpan * 0.5 + col * VM_POD_SPACING_X;
  const y = vm.topY + VM_POD_SIZE * 0.5 + 0.024 + stack * (VM_POD_SIZE * 0.96);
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
  pendingPositionFn?: (index: number, total: number) => THREE.Vector3,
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

  // Guest VM workloads (workload.vm) render on their own larger VM tile layer,
  // never as small container pod cubes.
  let guestVmWorkloadIds: Set<Id> | null = null;
  for (const wl of snapshot.workloads) {
    if (wl.vm) {
      if (!guestVmWorkloadIds) guestVmWorkloadIds = new Set<Id>();
      guestVmWorkloadIds.add(wl.id);
    }
  }

  for (const pod of snapshot.pods) {
    if (guestVmWorkloadIds?.has(pod.workloadId)) {
      continue;
    }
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
    const pos = pendingPositionFn
      ? pendingPositionFn(i, pendingPods.length)
      : computePendingPodPosition(layout.pendingOrigin, i);
    targets.set(pod.id, pos);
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

export interface SafeViewportInsets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface SafeViewportInsetsPx {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Convert CSS pixel HUD insets into clamped normalized viewport fractions
 * so camera presets always frame strictly into the HUD-free rectangle.
 */
export function normalizeSafeViewportInsets(
  insetsPx: SafeViewportInsetsPx,
  viewportWidth: number,
  viewportHeight: number,
): SafeViewportInsets {
  const w = Math.max(1, Number.isFinite(viewportWidth) ? viewportWidth : 1280);
  const h = Math.max(1, Number.isFinite(viewportHeight) ? viewportHeight : 720);
  let left = clamp((Number.isFinite(insetsPx.left) ? Math.max(0, insetsPx.left) : 0) / w, 0, 0.55);
  let right = clamp((Number.isFinite(insetsPx.right) ? Math.max(0, insetsPx.right) : 0) / w, 0, 0.55);
  let top = clamp((Number.isFinite(insetsPx.top) ? Math.max(0, insetsPx.top) : 0) / h, 0, 0.55);
  let bottom = clamp((Number.isFinite(insetsPx.bottom) ? Math.max(0, insetsPx.bottom) : 0) / h, 0, 0.60);

  // Guarantee at least 28% usable width and height even on unusually tiny windows
  if (left + right > 0.72) {
    const scale = 0.72 / (left + right);
    left *= scale;
    right *= scale;
  }
  if (top + bottom > 0.72) {
    const scale = 0.72 / (top + bottom);
    top *= scale;
    bottom *= scale;
  }

  return { left, right, top, bottom };
}

export interface CameraFramingOptions {
  hasOperationLog?: boolean;
  hasCommandLog?: boolean;
  hasGuestVms?: boolean;
  storageServerIds?: readonly Id[];
  storageBannerTopY?: number;
  selfHealBannerTopY?: number;
  insets?: SafeViewportInsets;
}

export interface ActiveMoveEndpoint {
  fromNodeId: Id;
  toNodeId: Id | null;
  toPending: boolean;
}

export function getDefaultSafeInsets(
  hasOperationLog = false,
  hasCommandLog = false,
): SafeViewportInsets {
  if (hasCommandLog) {
    return { left: 0.205, right: 0.218, top: 0.065, bottom: 0.40 };
  }
  return hasOperationLog
    ? { left: 0.205, right: 0.218, top: 0.065, bottom: 0.365 }
    : { left: 0.205, right: 0.218, top: 0.065, bottom: 0.285 };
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

function frameBoxInSafeViewport(
  box: THREE.Box3,
  aspect: number,
  insets: SafeViewportInsets,
  azimuthDeg: number,
  elevationDeg: number,
  margin = 1.06,
): CameraFraming {
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  const safeAspect = clamp(Number.isFinite(aspect) ? aspect : 16 / 9, 0.5, 3.0);
  const safeW = clamp(1 - insets.left - insets.right, 0.25, 1);
  const safeH = clamp(1 - insets.top - insets.bottom, 0.25, 1);
  const centerFracX = insets.left + safeW * 0.5;
  const centerFracY = insets.top + safeH * 0.5;

  const halfFovV = THREE.MathUtils.degToRad(CAMERA_FOV_DEG) * 0.5;
  const tanHalfV = Math.tan(halfFovV);
  const tanHalfH = tanHalfV * safeAspect;

  const az = THREE.MathUtils.degToRad(azimuthDeg);
  const el = THREE.MathUtils.degToRad(elevationDeg);
  const offsetDir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el),
  ).normalize();
  const forward = offsetDir.clone().negate();
  const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, forward).normalize();

  const hx = Math.max(0.75, size.x * 0.5);
  const hy = Math.max(0.6, size.y * 0.5);
  const hz = Math.max(0.3, size.z * 0.5);

  const halfProjW = hx * Math.abs(right.x) + hy * Math.abs(right.y) + hz * Math.abs(right.z);
  const halfProjH = hx * Math.abs(up.x) + hy * Math.abs(up.y) + hz * Math.abs(up.z);
  const halfDepth =
    hx * Math.abs(offsetDir.x) + hy * Math.abs(offsetDir.y) + hz * Math.abs(offsetDir.z);

  const distW = (halfProjW * margin) / (safeW * tanHalfH);
  const distH = (halfProjH * margin) / (safeH * tanHalfV);
  const dist = Math.max(distW, distH) + halfDepth * 0.88;

  const ndcX = (centerFracX - 0.5) * 2;
  const ndcY = (0.5 - centerFracY) * 2;
  const halfVisH = dist * tanHalfV;
  const halfVisW = dist * tanHalfH;

  const target = center
    .clone()
    .addScaledVector(right, -ndcX * halfVisW)
    .addScaledVector(up, -ndcY * halfVisH);

  return {
    target,
    position: target.clone().addScaledVector(offsetDir, dist),
  };
}

function expandBoxForVmRackContent(
  box: THREE.Box3,
  rack: RackPlacement,
  servers: readonly ServerPlacement[],
  vmLayout: VmLayoutData | undefined,
  includeRackHeader: boolean,
): void {
  const shelfHalfW = vmLayout ? VM_SHELF_WIDTH * 0.5 : RACK_WIDTH * 0.5;
  for (const sp of servers) {
    box.expandByPoint(
      new THREE.Vector3(sp.centerX - shelfHalfW, sp.bottomY - 0.14, -RACK_DEPTH * 0.35),
    );
    box.expandByPoint(
      new THREE.Vector3(sp.centerX + shelfHalfW, sp.topY + 0.16, sp.frontZ + 0.2),
    );
    const shelf = vmLayout?.shelfByServerId.get(sp.server.id);
    if (shelf) {
      for (const row of shelf.rows) {
        box.expandByPoint(
          new THREE.Vector3(shelf.centerX - row.width * 0.5, row.centerY - 0.04, row.centerZ - row.depth * 0.5),
        );
        box.expandByPoint(
          new THREE.Vector3(shelf.centerX + row.width * 0.5, row.centerY + 0.04, row.centerZ + row.depth * 0.5),
        );
      }
    }
    if (vmLayout) {
      for (const vm of vmLayout.vms) {
        if (vm.hostServerId !== sp.server.id) continue;
        box.expandByPoint(
          new THREE.Vector3(vm.centerX - vm.width * 0.5, vm.bottomY - 0.14, vm.centerZ - vm.depth * 0.5),
        );
        box.expandByPoint(
          new THREE.Vector3(vm.centerX + vm.width * 0.5, vm.topY + 0.24, vm.centerZ + vm.depth * 0.5 + 0.10),
        );
      }
    }
  }
  if (includeRackHeader) {
    box.expandByPoint(
      new THREE.Vector3(rack.centerX - RACK_WIDTH * 0.5, rack.occupiedMaxY, -RACK_DEPTH * 0.2),
    );
    box.expandByPoint(
      new THREE.Vector3(rack.centerX + RACK_WIDTH * 0.5, rack.occupiedMaxY, RACK_DEPTH * 0.55),
    );
  }
}

function buildRoomBoundingBox(
  layout: DatacenterLayout,
  vmLayout?: VmLayoutData,
): THREE.Box3 {
  const box = layout.bounds.clone();
  if (box.isEmpty()) {
    box.set(new THREE.Vector3(-4, 1.5, -1), new THREE.Vector3(4, 5, 1.5));
  }
  if (vmLayout) {
    for (const vm of vmLayout.vms) {
      box.expandByPoint(
        new THREE.Vector3(
          vm.centerX - vm.width * 0.5,
          vm.bottomY - 0.10,
          vm.centerZ - vm.depth * 0.5,
        ),
      );
      box.expandByPoint(
        new THREE.Vector3(
          vm.centerX + vm.width * 0.5,
          vm.topY + 0.22,
          vm.centerZ + vm.depth * 0.5 + 0.10,
        ),
      );
    }
  }
  return box;
}

export function computePresetCameraFraming(
  preset: CameraPreset,
  layout: DatacenterLayout,
  nodes: readonly NodeState[],
  aspect: number,
  vmLayout?: VmLayoutData,
  options?: CameraFramingOptions,
): CameraFraming {
  const resolvedVmLayout =
    vmLayout ??
    (nodes.some((n) => n.hostServerId)
      ? computeVmPlacements(layout, nodes)
      : undefined);
  const hasVms = Boolean(resolvedVmLayout && resolvedVmLayout.vms.length > 0);
  const hasGuestVms = Boolean(options?.hasGuestVms);
  const hasCommandLog = Boolean(options?.hasCommandLog);
  const hasStorage = Boolean(
    options?.storageServerIds && options.storageServerIds.length > 0,
  );
  // Storage lessons include a compact terminal + caption + controls bottom dock (~50% height)
  // alongside left Storage & right Nodes/Workloads panels. Keep Lessons 1-7 insets unchanged.
  const baseInsets =
    options?.insets ??
    (hasStorage
      ? { left: 0.215, right: 0.225, top: 0.068, bottom: 0.515 }
      : getDefaultSafeInsets(options?.hasOperationLog ?? hasVms, hasCommandLog));
  const insets =
    options?.selfHealBannerTopY !== undefined
      ? { ...baseInsets, top: Math.max(baseInsets.top, 0.105) }
      : baseInsets;

  if (preset === "room" || layout.racks.length === 0) {
    const box = buildRoomBoundingBox(layout, resolvedVmLayout);
    if (hasGuestVms && !hasVms) {
      box.min.y = Math.max(0.1, box.min.y - 0.30);
      box.max.z = Math.max(box.max.z, SERVER_FRONT_Z + 0.67);
    }
    // Room view sits slightly higher and farther back so the modern data hall's scale
    // shows clearly while lesson racks stay large, crisp, and fully inside the safe viewport.
    const roomAzimuth = 5.5;
    const roomElevation = hasVms ? 8.5 : 9.5;
    if (options?.selfHealBannerTopY !== undefined) {
      const topY = options.selfHealBannerTopY + 0.16;
      const frontZ = Math.max(box.max.z, SERVER_FRONT_Z + 0.22);
      box.expandByPoint(new THREE.Vector3(box.min.x, topY, frontZ));
      box.expandByPoint(new THREE.Vector3(box.max.x, topY, frontZ));
      return frameBoxInSafeViewport(box, aspect, insets, roomAzimuth, roomElevation, 1.08);
    }
    const roomMargin = hasVms ? 1.04 : 1.12;
    return frameBoxInSafeViewport(box, aspect, insets, roomAzimuth, roomElevation, roomMargin);
  }

  if (preset === "network") {
    const box = new THREE.Box3();
    const rackHalfW = RACK_WIDTH * 0.5;
    if (layout.networkDevices.length > 0) {
      let minNetY = Infinity;
      let maxNetY = -Infinity;
      for (const nd of layout.networkDevices) {
        minNetY = Math.min(minNetY, nd.bottomY);
        maxNetY = Math.max(maxNetY, nd.topY);
      }
      let maxTopServerY = -Infinity;
      for (const sp of layout.servers) {
        maxTopServerY = Math.max(maxTopServerY, sp.topY);
      }
      const lowerY = Math.max(
        PLINTH_HEIGHT,
        Number.isFinite(maxTopServerY)
          ? Math.min(minNetY - 0.42, maxTopServerY - 0.32)
          : minNetY - 0.55,
      );
      for (const r of layout.racks) {
        const topY = Math.max(r.totalHeight, maxNetY + HEADER_HEIGHT) + 0.68;
        box.expandByPoint(
          new THREE.Vector3(r.centerX - rackHalfW - 0.12, lowerY, -RACK_DEPTH * 0.35),
        );
        box.expandByPoint(
          new THREE.Vector3(r.centerX + rackHalfW + 0.12, topY, SERVER_FRONT_Z + 0.45),
        );
      }
      const netRack =
        layout.racks.find((r) => r.rack.kind === "network") ??
        layout.racks[layout.racks.length - 1];
      if (netRack) {
        // Include the "Upstream network" wall termination to the right of the network rack
        box.expandByPoint(
          new THREE.Vector3(
            netRack.centerX + rackHalfW + 1.18,
            lowerY,
            SERVER_FRONT_Z + 0.35,
          ),
        );
      }
    } else {
      for (const r of layout.racks) {
        box.expandByPoint(
          new THREE.Vector3(
            r.centerX - rackHalfW,
            Math.max(PLINTH_HEIGHT, r.totalHeight * 0.55),
            -RACK_DEPTH * 0.35,
          ),
        );
        box.expandByPoint(
          new THREE.Vector3(
            r.centerX + rackHalfW,
            r.totalHeight + 0.45,
            SERVER_FRONT_Z + 0.35,
          ),
        );
      }
    }
    return frameBoxInSafeViewport(box, aspect, insets, 2, 10, 1.06);
  }

  if (preset === "storage") {
    const rackHalfW = RACK_WIDTH * 0.5;
    const storageServers: ServerPlacement[] = [];
    const seenIds = new Set<Id>();

    if (options?.storageServerIds && options.storageServerIds.length > 0) {
      for (const sid of options.storageServerIds) {
        const sp = layout.serverById.get(sid);
        if (sp && !seenIds.has(sp.server.id)) {
          seenIds.add(sp.server.id);
          storageServers.push(sp);
        }
      }
    }

    if (storageServers.length === 0) {
      for (const node of nodes) {
        if (node.role !== "worker" && node.role !== "infra") continue;
        const sp = layout.serverById.get(node.hostServerId ?? node.id);
        if (sp && !seenIds.has(sp.server.id)) {
          seenIds.add(sp.server.id);
          storageServers.push(sp);
        }
      }
    }

    if (storageServers.length === 0) {
      for (const sp of layout.servers) {
        const r = layout.rackById.get(sp.rackId);
        if (r?.rack.kind !== "network") {
          storageServers.push(sp);
        }
      }
    }

    if (storageServers.length === 0) {
      return frameBoxInSafeViewport(buildRoomBoundingBox(layout, resolvedVmLayout), aspect, insets, 4, 7, 1.04);
    }

    const storageRackIds = new Set(storageServers.map((s) => s.rackId));
    const box = new THREE.Box3();
    let maxStorageTopY = -Infinity;
    for (const sp of storageServers) {
      maxStorageTopY = Math.max(maxStorageTopY, sp.topY);
      const bottomY = sp.shelfCenterY - POD_SHELF_THICKNESS * 0.5 - 0.18;
      box.expandByPoint(
        new THREE.Vector3(sp.centerX - rackHalfW, bottomY, -RACK_DEPTH * 0.25),
      );
      box.expandByPoint(
        new THREE.Vector3(
          sp.centerX + rackHalfW,
          sp.topY + 0.36,
          POD_SHELF_Z + POD_SHELF_DEPTH * 0.45,
        ),
      );
    }

    // Include headroom for rack storage pills, copy-count banner, and cluster NOOUT banner
    let minSwitchBottomY = Infinity;
    for (const nd of layout.networkDevices) {
      if (storageRackIds.has(nd.rackId)) {
        minSwitchBottomY = Math.min(minSwitchBottomY, nd.bottomY);
      }
    }
    const defaultTopY = Number.isFinite(minSwitchBottomY)
      ? Math.min(minSwitchBottomY - 0.14, maxStorageTopY + 1.85)
      : maxStorageTopY + 1.85;
    const hudTopY = Math.max(
      maxStorageTopY + 1.15,
      options?.storageBannerTopY ?? defaultTopY,
    );

    for (const rackId of storageRackIds) {
      const rp = layout.rackById.get(rackId);
      if (!rp) continue;
      const headroomTop = Math.min(rp.totalHeight, hudTopY);
      box.expandByPoint(
        new THREE.Vector3(rp.centerX - rackHalfW, headroomTop, SERVER_FRONT_Z + 0.25),
      );
      box.expandByPoint(
        new THREE.Vector3(rp.centerX + rackHalfW, headroomTop, SERVER_FRONT_Z + 0.25),
      );
    }

    return frameBoxInSafeViewport(box, aspect, insets, -2, 5, 1.06);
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
        if (layout.racks[i]!.rack.kind !== "network") {
          matchingRackIds.add(layout.racks[i]!.rack.id);
        }
      }
    } else {
      return frameBoxInSafeViewport(layout.bounds.clone(), aspect, insets, 4, 7, 1.05);
    }
  }

  const rackHalfW = hasVms ? VM_SHELF_WIDTH * 0.5 : RACK_WIDTH * 0.5;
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
          ? sp.bottomY - 0.96
          : sp.shelfCenterY - POD_SHELF_THICKNESS * 0.5 - 0.06;
        minY = Math.min(minY, shelfMin);
        maxY = Math.max(maxY, hasVms ? r.occupiedMaxY : sp.topY + 0.34);
      }
    }
    if (resolvedVmLayout) {
      for (const vm of resolvedVmLayout.vms) {
        if (vm.rackId !== rackId) continue;
        minY = Math.min(minY, vm.bottomY - 0.10);
        maxY = Math.max(maxY, vm.topY + 0.22);
        maxZ = Math.max(maxZ, vm.centerZ + vm.depth * 0.5 + 0.10);
      }
    }
    box.expandByPoint(
      new THREE.Vector3(r.centerX - rackHalfW, minY, -RACK_DEPTH * 0.35),
    );
    box.expandByPoint(
      new THREE.Vector3(r.centerX + rackHalfW, maxY, maxZ),
    );
  }

  // For workers view, include the Pending pad alongside the occupied U range
  if (preset === "workers") {
    if (options?.selfHealBannerTopY !== undefined) {
      const topY = options.selfHealBannerTopY + 0.16;
      const frontZ = Math.max(box.max.z, SERVER_FRONT_Z + 0.22);
      box.expandByPoint(new THREE.Vector3(box.min.x, topY, frontZ));
      box.expandByPoint(new THREE.Vector3(box.max.x, topY, frontZ));
    }
    if (hasGuestVms && !hasVms) {
      box.min.y = Math.max(0.1, box.min.y - 0.30);
      box.max.z = Math.max(box.max.z, SERVER_FRONT_Z + 0.67);
    }
    box.expandByPoint(
      new THREE.Vector3(
        layout.pendingOrigin.x + Math.max(layout.pendingPadWidth * 0.5, 0.78) + 0.08,
        layout.pendingOrigin.y,
        layout.pendingOrigin.z + layout.pendingPadDepth * 0.45,
      ),
    );
    box.expandByPoint(
      new THREE.Vector3(
        layout.pendingOrigin.x + Math.max(layout.pendingPadWidth * 0.5, 0.78) + 0.08,
        layout.pendingOrigin.y + 1.15,
        layout.pendingOrigin.z - layout.pendingPadDepth * 0.35,
      ),
    );
    if (!hasVms) {
      if (options?.insets) {
        return frameBoxInSafeViewport(box, aspect, insets, -3, 7, 1.06);
      }
      return frameBoxInSafeViewport(
        box,
        aspect,
        {
          left: 0.205,
          right: 0.045,
          top: 0.065,
          bottom: hasCommandLog ? Math.max(0.28, insets.bottom) : 0.28,
        },
        -3,
        7,
        1.04,
      );
    }
    return frameBoxInSafeViewport(box, aspect, insets, -3, 7, 1.04);
  }

  if (!hasVms) {
    if (options?.insets || hasCommandLog) {
      return frameBoxInSafeViewport(box, aspect, insets, 6, 7, 1.06);
    }
    return frameBox(box, aspect, 1.08, 6, 7, -0.18);
  }
  return frameBoxInSafeViewport(box, aspect, insets, 6, 7, 1.06);
}

export function computeNodeFollowFraming(
  nodeId: Id,
  layout: DatacenterLayout,
  aspect: number,
  vmLayout?: VmLayoutData,
  options?: CameraFramingOptions,
): CameraFraming | null {
  const vm = vmLayout?.vmById.get(nodeId);
  if (vm) {
    const rack = layout.rackById.get(vm.rackId);
    const hostSp = layout.serverById.get(vm.hostServerId);
    if (!rack || !hostSp) {
      return null;
    }

    const rackServers = layout.servers
      .filter((s) => s.rackId === vm.rackId)
      .sort((a, b) => a.centerY - b.centerY);
    const hostIdx = rackServers.findIndex((s) => s.server.id === hostSp.server.id);
    const neighbors =
      hostIdx >= 0
        ? rackServers.slice(Math.max(0, hostIdx - 1), Math.min(rackServers.length, hostIdx + 2))
        : [hostSp];

    const topRackServer = rackServers[rackServers.length - 1];
    const includesTopServer = Boolean(topRackServer && neighbors.includes(topRackServer));
    const box = new THREE.Box3();
    expandBoxForVmRackContent(box, rack, neighbors, vmLayout, includesTopServer);
    // Never frame narrower than one full rack width + VM shelf width
    const minHalfW =
      options?.selfHealBannerTopY !== undefined
        ? Math.max(RACK_WIDTH, VM_SHELF_WIDTH, 4.45) * 0.5
        : Math.max(RACK_WIDTH, VM_SHELF_WIDTH) * 0.5;
    box.expandByPoint(new THREE.Vector3(rack.centerX - minHalfW, box.min.y, box.min.z));
    box.expandByPoint(new THREE.Vector3(rack.centerX + minHalfW, box.max.y, box.max.z));

    if (options?.selfHealBannerTopY !== undefined) {
      const topY = options.selfHealBannerTopY + 0.16;
      const frontZ = Math.max(box.max.z, SERVER_FRONT_Z + 0.22);
      box.expandByPoint(new THREE.Vector3(rack.centerX - minHalfW, topY, frontZ));
      box.expandByPoint(new THREE.Vector3(rack.centerX + minHalfW, topY, frontZ));
    }

    const rawInsets =
      options?.insets ??
      getDefaultSafeInsets(
        options?.hasOperationLog ?? true,
        Boolean(options?.hasCommandLog),
      );
    const insets =
      options?.selfHealBannerTopY !== undefined
        ? { ...rawInsets, top: Math.max(rawInsets.top, 0.105) }
        : rawInsets;
    return frameBoxInSafeViewport(box, aspect, insets, 5, 6, 1.08);
  }

  // Bare-metal auto-follow (Lesson 1 keeps exact framing; command-terminal snapshots
  // frame inside the safe viewport above the expanded terminal panel)
  const sp = layout.serverById.get(nodeId);
  if (!sp) return null;

  const rack = layout.rackById.get(sp.rackId);
  const guestExtraBottom = options?.hasGuestVms ? 0.24 : 0;
  const guestExtraFront = options?.hasGuestVms ? 0.22 : 0;
  const box = new THREE.Box3(
    new THREE.Vector3(
      sp.centerX - RACK_WIDTH * 0.68,
      Math.max(0.15, sp.centerY - 0.92 - guestExtraBottom),
      -0.1,
    ),
    new THREE.Vector3(
      sp.centerX + RACK_WIDTH * 0.68,
      Math.min(rack ? rack.totalHeight : 7.5, sp.centerY + 0.92),
      POD_SHELF_Z + 0.55 + guestExtraFront,
    ),
  );

  if (options?.storageServerIds && options.storageServerIds.length > 0) {
    const insets = options.insets ?? { left: 0.215, right: 0.225, top: 0.068, bottom: 0.515 };
    return frameBoxInSafeViewport(box, aspect, insets, 4, 5, 1.12);
  }

  if (options?.insets) {
    return frameBoxInSafeViewport(box, aspect, options.insets, 6, 6, 1.12);
  }

  if (options?.hasCommandLog) {
    const insets = getDefaultSafeInsets(true, true);
    return frameBoxInSafeViewport(box, aspect, insets, 6, 6, 1.12);
  }

  return frameBox(box, aspect, 1.22, 6, 6, -0.14);
}

/**
 * Auto-follow framing that handles bare-metal nodes, VM host+neighbor framing,
 * and cross-rack source+destination framing (with room-view fallback) while a
 * pod-carrying VM group rolls.
 */
export function computeAutoFollowFraming(
  nodeId: Id,
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
  aspect: number,
  vmLayout: VmLayoutData | undefined,
  activeMoves: readonly ActiveMoveEndpoint[],
  groupCarriesInstances: boolean,
  options?: CameraFramingOptions,
): CameraFraming | null {
  const vm = vmLayout?.vmById.get(nodeId);
  const resolvedHasCmdLog = options?.hasCommandLog ?? hasCommandOperationLog(snapshot);
  const resolvedHasOpLog = options?.hasOperationLog ?? Boolean(snapshot.operationLog);
  const resolvedHasGuestVms =
    options?.hasGuestVms ?? snapshot.workloads.some((w) => Boolean(w.vm));
  const resolvedStorageServerIds =
    options?.storageServerIds ??
    (snapshot.datacenter.disks && snapshot.datacenter.disks.length > 0
      ? [...new Set(snapshot.datacenter.disks.map((d) => d.serverId))]
      : undefined);
  const resolvedOptions: CameraFramingOptions = {
    ...options,
    hasOperationLog: resolvedHasOpLog,
    hasCommandLog: resolvedHasCmdLog,
    hasGuestVms: resolvedHasGuestVms,
    storageServerIds: resolvedStorageServerIds,
  };
  if (!vm || !groupCarriesInstances || activeMoves.length === 0) {
    return computeNodeFollowFraming(nodeId, layout, aspect, vmLayout, resolvedOptions);
  }

  const hasOpLog = resolvedHasOpLog;
  const rawInsets =
    options?.insets ?? getDefaultSafeInsets(hasOpLog, resolvedHasCmdLog);
  const insets =
    options?.selfHealBannerTopY !== undefined
      ? { ...rawInsets, top: Math.max(rawInsets.top, 0.105) }
      : rawInsets;
  const involvedServerIds = new Set<Id>([vm.hostServerId]);
  const involvedRackIds = new Set<Id>([vm.rackId]);
  let anyPending = false;

  for (const move of activeMoves) {
    const srcVm = vmLayout?.vmById.get(move.fromNodeId);
    if (srcVm) {
      involvedServerIds.add(srcVm.hostServerId);
      involvedRackIds.add(srcVm.rackId);
    }
    if (move.toPending || !move.toNodeId) {
      anyPending = true;
    } else {
      const dstVm = vmLayout?.vmById.get(move.toNodeId);
      if (dstVm) {
        involvedServerIds.add(dstVm.hostServerId);
        involvedRackIds.add(dstVm.rackId);
      }
    }
  }

  if (anyPending || involvedRackIds.size >= 3) {
    return computePresetCameraFraming("room", layout, snapshot.nodes, aspect, vmLayout, {
      hasOperationLog: hasOpLog,
      hasCommandLog: resolvedHasCmdLog,
      selfHealBannerTopY: options?.selfHealBannerTopY,
      insets,
    });
  }

  if (involvedRackIds.size === 2) {
    const racks = [...involvedRackIds]
      .map((id) => layout.rackById.get(id))
      .filter((r): r is RackPlacement => Boolean(r));
    if (racks.length === 2) {
      const floorGap = Math.abs(racks[0]!.rack.floorIndex - racks[1]!.rack.floorIndex);
      if (floorGap > 1) {
        return computePresetCameraFraming("room", layout, snapshot.nodes, aspect, vmLayout, {
          hasOperationLog: hasOpLog,
          hasCommandLog: resolvedHasCmdLog,
          selfHealBannerTopY: options?.selfHealBannerTopY,
          insets,
        });
      }

      const box = new THREE.Box3();
      for (const rack of racks) {
        const rackServers = layout.servers
          .filter((s) => s.rackId === rack.rack.id)
          .sort((a, b) => a.centerY - b.centerY);
        const included = new Set<ServerPlacement>();
        for (let i = 0; i < rackServers.length; i++) {
          const sp = rackServers[i]!;
          if (involvedServerIds.has(sp.server.id)) {
            included.add(sp);
            if (rackServers[i - 1]) included.add(rackServers[i - 1]!);
            if (rackServers[i + 1]) included.add(rackServers[i + 1]!);
          }
        }
        const list = included.size > 0 ? [...included] : rackServers;
        const topServer = rackServers[rackServers.length - 1];
        expandBoxForVmRackContent(
          box,
          rack,
          list,
          vmLayout,
          Boolean(topServer && list.includes(topServer)),
        );
      }
      // Include vertical arc lift headroom above the upper moving shelf
      const topHeadroomY =
        options?.selfHealBannerTopY !== undefined
          ? Math.max(box.max.y + 0.35, options.selfHealBannerTopY + 0.16)
          : box.max.y + 0.35;
      box.expandByPoint(new THREE.Vector3(box.min.x, topHeadroomY, box.max.z + 0.55));
      const roomBox = buildRoomBoundingBox(layout, vmLayout);
      const roomW = roomBox.max.x - roomBox.min.x;
      const twoRackW = box.max.x - box.min.x;
      if (twoRackW > roomW * 0.78) {
        return computePresetCameraFraming("room", layout, snapshot.nodes, aspect, vmLayout, {
          hasOperationLog: hasOpLog,
          hasCommandLog: resolvedHasCmdLog,
          selfHealBannerTopY: options?.selfHealBannerTopY,
          insets,
        });
      }
      return frameBoxInSafeViewport(box, aspect, insets, 4, 7, 1.08);
    }
  }

  return computeNodeFollowFraming(nodeId, layout, aspect, vmLayout, options);
}
