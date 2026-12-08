import * as THREE from "three";
import {
  STATUS_COLORS,
  type ClusterSnapshot,
  type HealthLed,
  type HostState,
  type Id,
  type NodeState,
  type PodState,
  type PowerState,
  type SelfHealingState,
  type SimEvent,
  type WorkloadState,
} from "../core/contracts";
import {
  SERVER_FRONT_Z,
  clamp,
  computeVisualDurations,
  easeInOutCubic,
  isNodeFailedState,
  isVmNode,
  type DatacenterLayout,
  type VmLayoutData,
} from "./layout";

// ---------------------------------------------------------------------------
// Color-blind-safe palette for self-healing visuals (always paired with icon/text)
// ---------------------------------------------------------------------------

export const SELF_HEAL_COLORS = {
  idle: "#22c55e",
  scanning: "#38bdf8",
  repairing: "#60a5fa",
  meltdown: STATUS_COLORS.failed,
  blocked: "#f59e0b",
  disabled: "#64748b",

  capHealthy: "#2dd4bf",
  capTight: "#f59e0b",
  capCritical: STATUS_COLORS.failed,
  capEmptyRecreated: "#34d399",
  capOffline: "#334155",
  headroomMark: "#f8fafc",

  suspectTint: "#cbd5e1",
  suspectCage: "#fbbf24",

  crashedBase: "#b91c1c",
  crashedBorder: "#fecaca",
  crashedCage: STATUS_COLORS.failed,

  haHopBeam: "#38bdf8",
  haHopHead: "#e0f2fe",

  deadHostBg: "#090c12",
  faultedHostBg: "#2a0d12",
  deadVmBg: "#141820",
} as const;

/** Default 3-AZ capacity headroom guideline: 35% free (= 65% used). */
export const HEADROOM_FREE_GUIDELINE = 0.35;
export const HEADROOM_USED_THRESHOLD = 1 - HEADROOM_FREE_GUIDELINE; // 0.65

// ---------------------------------------------------------------------------
// Feature-gating predicates (Lessons 1–8 return false -> zero visual changes)
// ---------------------------------------------------------------------------

export function hasSelfHealingState(
  snapshot: Pick<ClusterSnapshot, "selfHealing"> | null | undefined,
): boolean {
  return Boolean(snapshot?.selfHealing);
}

export function hasHostStates(
  snapshot: Pick<ClusterSnapshot, "hostStates"> | null | undefined,
): boolean {
  return Boolean(snapshot?.hostStates && snapshot.hostStates.length > 0);
}

export function hasSuspectPods(
  snapshot: Pick<ClusterSnapshot, "pods"> | null | undefined,
): boolean {
  return Boolean(snapshot?.pods.some((p) => p.suspect));
}

export function hasCrashedPods(
  snapshot: Pick<ClusterSnapshot, "pods"> | null | undefined,
): boolean {
  return Boolean(snapshot?.pods.some((p) => p.phase === "crashed"));
}

export function hasAnySelfHealSignals(
  snapshot:
    | Pick<ClusterSnapshot, "selfHealing" | "hostStates" | "pods">
    | null
    | undefined,
): boolean {
  return (
    hasSelfHealingState(snapshot) ||
    hasHostStates(snapshot) ||
    hasSuspectPods(snapshot) ||
    hasCrashedPods(snapshot)
  );
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function formatSimDuration(seconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

function formatCapacityNum(val: number): string {
  if (!Number.isFinite(val)) return "0";
  const rounded = Math.round(val * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

// ---------------------------------------------------------------------------
// Per-cell & per-AZ capacity derivation
// ---------------------------------------------------------------------------

export type CapacityTone = "healthy" | "tight" | "critical" | "empty-recreated" | "offline";

export interface NodeCapacityMetrics {
  used: number;
  capacity: number;
  unit: string;
  usedFraction: number;
  freeFraction: number;
  online: boolean;
  tone: CapacityTone;
  accentHex: string;
  barLabel: string;
}

export function isVmDeadState(node: NodeState): boolean {
  return (
    isNodeFailedState(node) ||
    node.power === "off" ||
    node.power === "faulted"
  );
}

export function getNodeCapacityMetrics(
  node: NodeState,
  emptyRecreated = false,
): NodeCapacityMetrics | null {
  const hasMemory =
    node.capacityMemoryGiB !== undefined &&
    Number.isFinite(node.capacityMemoryGiB) &&
    node.capacityMemoryGiB > 0;
  const hasCpu =
    Number.isFinite(node.capacityCpu) && node.capacityCpu > 0;

  if (!hasMemory && !hasCpu) {
    return null;
  }

  const capacity = hasMemory ? node.capacityMemoryGiB! : node.capacityCpu;
  const rawUsed = hasMemory
    ? (node.allocatedMemoryGiB ?? 0)
    : node.allocatedCpu;
  const used = clamp(Number.isFinite(rawUsed) ? rawUsed : 0, 0, capacity);
  const unit = hasMemory ? "GiB" : "";
  const online = !isVmDeadState(node) && node.lifecycle !== "recreating";
  const usedFraction = capacity > 0 ? clamp(used / capacity, 0, 1) : 0;
  const freeFraction = clamp(1 - usedFraction, 0, 1);

  let tone: CapacityTone;
  let accentHex: string;
  if (!online) {
    tone = "offline";
    accentHex = SELF_HEAL_COLORS.capOffline;
  } else if (emptyRecreated) {
    tone = "empty-recreated";
    accentHex = SELF_HEAL_COLORS.capEmptyRecreated;
  } else if (usedFraction >= 0.9) {
    tone = "critical";
    accentHex = SELF_HEAL_COLORS.capCritical;
  } else if (usedFraction > HEADROOM_USED_THRESHOLD) {
    tone = "tight";
    accentHex = SELF_HEAL_COLORS.capTight;
  } else {
    tone = "healthy";
    accentHex = SELF_HEAL_COLORS.capHealthy;
  }

  const freePct = Math.round(freeFraction * 100);
  const usedPct = Math.round(usedFraction * 100);
  let barLabel: string;
  if (!online) {
    barLabel = "OFFLINE";
  } else if (emptyRecreated) {
    barLabel = `0% · EMPTY (RECREATED)`;
  } else if (unit) {
    barLabel = `${formatCapacityNum(used)}/${formatCapacityNum(capacity)} ${unit} · ${freePct}% free`;
  } else {
    barLabel = `${usedPct}% used · ${freePct}% free`;
  }

  return {
    used,
    capacity,
    unit,
    usedFraction,
    freeFraction,
    online,
    tone,
    accentHex,
    barLabel,
  };
}

export interface RackAzCapacitySummary {
  rackId: Id;
  rackLabel: string;
  zoneLabel: string;
  totalCells: number;
  healthyCells: number;
  failedCells: number;
  emptyRecreatedCells: number;
  used: number;
  onlineCapacity: number;
  totalCapacity: number;
  unit: string;
  usedFraction: number;
  freeFraction: number;
  tone: CapacityTone;
  accentHex: string;
  headline: string;
  detail: string;
}

/**
 * Compute per-rack / per-AZ capacity bars for compute racks that carry
 * capacity-bearing worker nodes. Returns `[]` when `snapshot.selfHealing` is absent.
 */
export function computeRackAzCapacitySummaries(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
  emptyRecreatedNodeIds: ReadonlySet<Id> = new Set(),
): RackAzCapacitySummary[] {
  if (!hasSelfHealingState(snapshot)) {
    return [];
  }

  const hostRackByServerId = new Map<Id, Id>();
  for (const sp of layout.servers) {
    hostRackByServerId.set(sp.server.id, sp.rackId);
  }

  const nodesByRack = new Map<Id, NodeState[]>();
  for (const node of snapshot.nodes) {
    if (node.role !== "worker") continue;
    const cap = getNodeCapacityMetrics(node, false);
    if (!cap) continue;
    const serverId = node.hostServerId ?? node.id;
    const rackId = hostRackByServerId.get(serverId);
    if (!rackId) continue;
    let list = nodesByRack.get(rackId);
    if (!list) {
      list = [];
      nodesByRack.set(rackId, list);
    }
    list.push(node);
  }

  const summaries: RackAzCapacitySummary[] = [];
  for (const rp of layout.racks) {
    if (rp.rack.kind === "network") continue;
    const cells = nodesByRack.get(rp.rack.id);
    if (!cells || cells.length === 0) continue;

    let healthyCells = 0;
    let failedCells = 0;
    let emptyRecreatedCells = 0;
    let used = 0;
    let onlineCapacity = 0;
    let totalCapacity = 0;
    let unit = "";

    for (const cell of cells) {
      const isEmptyRec = emptyRecreatedNodeIds.has(cell.id);
      const metrics = getNodeCapacityMetrics(cell, isEmptyRec);
      if (!metrics) continue;
      if (!unit && metrics.unit) unit = metrics.unit;
      totalCapacity += metrics.capacity;
      if (metrics.online) {
        healthyCells++;
        onlineCapacity += metrics.capacity;
        used += metrics.used;
        if (isEmptyRec) emptyRecreatedCells++;
      } else {
        failedCells++;
      }
    }

    const usedFraction =
      onlineCapacity > 0 ? clamp(used / onlineCapacity, 0, 1) : 1;
    const freeFraction = onlineCapacity > 0 ? clamp(1 - usedFraction, 0, 1) : 0;

    let tone: CapacityTone;
    let accentHex: string;
    if (healthyCells === 0) {
      tone = "offline";
      accentHex = SELF_HEAL_COLORS.capCritical;
    } else if (usedFraction >= 0.9) {
      tone = "critical";
      accentHex = SELF_HEAL_COLORS.capCritical;
    } else if (usedFraction > HEADROOM_USED_THRESHOLD) {
      tone = "tight";
      accentHex = SELF_HEAL_COLORS.capTight;
    } else {
      tone = "healthy";
      accentHex = SELF_HEAL_COLORS.capHealthy;
    }

    const zoneLabel =
      rp.rack.zone ??
      cells.find((c) => c.zone)?.zone ??
      rp.rack.label;
    const freePct = Math.round(freeFraction * 100);
    const headline =
      healthyCells === 0
        ? `${zoneLabel.toUpperCase()} · OFFLINE`
        : `${zoneLabel.toUpperCase()} · ${freePct}% FREE`;

    let detail: string;
    if (healthyCells === 0) {
      detail = `0/${cells.length} online`;
    } else if (unit) {
      detail = `${formatCapacityNum(used)}/${formatCapacityNum(onlineCapacity)} ${unit} · ${healthyCells}/${cells.length} up`;
    } else {
      detail = `${Math.round(usedFraction * 100)}% used · ${healthyCells}/${cells.length} up`;
    }

    summaries.push({
      rackId: rp.rack.id,
      rackLabel: rp.rack.label,
      zoneLabel,
      totalCells: cells.length,
      healthyCells,
      failedCells,
      emptyRecreatedCells,
      used,
      onlineCapacity,
      totalCapacity,
      unit,
      usedFraction,
      freeFraction,
      tone,
      accentHex,
      headline,
      detail,
    });
  }

  return summaries;
}

// ---------------------------------------------------------------------------
// Self-healing status light banner (Resurrector / automatic VM repair)
// ---------------------------------------------------------------------------

export interface SelfHealBannerVisual {
  name: string;
  state: SelfHealingState["state"];
  enabled: boolean;
  stateLabel: string;
  accentHex: string;
  bgHex: string;
  borderHex: string;
  ratioLabel: string;
  detail: string;
  urgent: boolean;
}

export function deriveSelfHealBannerVisual(
  snapshot: Pick<ClusterSnapshot, "selfHealing" | "alerts">,
): SelfHealBannerVisual | null {
  const sh = snapshot.selfHealing;
  if (!sh) return null;

  const effectiveState: SelfHealingState["state"] = !sh.enabled
    ? "disabled"
    : sh.state;

  let stateLabel: string;
  let accentHex: string;
  let bgHex: string;
  let borderHex: string;
  let urgent = false;

  switch (effectiveState) {
    case "meltdown":
      stateLabel = "MELTDOWN";
      accentHex = SELF_HEAL_COLORS.meltdown;
      bgHex = "#330a10";
      borderHex = STATUS_COLORS.failed;
      urgent = true;
      break;
    case "repairing":
      stateLabel = "REPAIRING";
      accentHex = SELF_HEAL_COLORS.repairing;
      bgHex = "#0b1c36";
      borderHex = "#38bdf8";
      break;
    case "scanning":
      stateLabel = "SCANNING";
      accentHex = SELF_HEAL_COLORS.scanning;
      bgHex = "#082032";
      borderHex = "#38bdf8";
      break;
    case "blocked":
      stateLabel = "BLOCKED";
      accentHex = SELF_HEAL_COLORS.blocked;
      bgHex = "#291a04";
      borderHex = "#f59e0b";
      urgent = true;
      break;
    case "disabled":
      stateLabel = "OFF";
      accentHex = SELF_HEAL_COLORS.disabled;
      bgHex = "#141821";
      borderHex = "#64748b";
      break;
    case "idle":
    default:
      stateLabel = "IDLE";
      accentHex = SELF_HEAL_COLORS.idle;
      bgHex = "#081f17";
      borderHex = "#22c55e";
      break;
  }

  const ratioLabel =
    sh.unhealthy !== undefined && sh.total !== undefined && sh.total > 0
      ? `${sh.unhealthy}/${sh.total} down`
      : "";

  const latestAlert =
    snapshot.alerts.length > 0
      ? snapshot.alerts[snapshot.alerts.length - 1]
      : undefined;
  const rawDetail =
    sh.detail?.trim() ||
    (latestAlert ? `${latestAlert.name}: ${latestAlert.message}` : "");
  const detail =
    rawDetail.length > 68
      ? `${rawDetail.slice(0, 67).trimEnd()}…`
      : rawDetail;

  return {
    name: sh.name.trim() || "Auto-Repair",
    state: effectiveState,
    enabled: sh.enabled,
    stateLabel,
    accentHex,
    bgHex,
    borderHex,
    ratioLabel,
    detail,
    urgent,
  };
}

// ---------------------------------------------------------------------------
// Per-VM self-healing plate state (dead cell / empty recreated / capacity bar)
// ---------------------------------------------------------------------------

export type VmSelfHealMode =
  | "normal"
  | "dead"
  | "working"
  | "empty-recreated";

export interface VmSelfHealPlateInfo {
  mode: VmSelfHealMode;
  ledColorHex: string;
  ledOff: boolean;
  statusBadge: string;
  capacity: NodeCapacityMetrics | null;
  emptyRecreatedNote: string;
}

export function deriveDeadVmBadgeLabel(node: NodeState): string {
  const act = node.activity?.trim().toLowerCase() ?? "";
  if (act.includes("heartbeat") || act.includes("timed out")) {
    return "NO HEARTBEAT";
  }
  if (act.includes("unresponsive")) {
    return "UNRESPONSIVE";
  }
  if (act.includes("missing") || act.includes("deleted")) {
    return "MISSING VM";
  }
  if (act.includes("host")) {
    return "HOST DOWN";
  }
  if (node.power === "off") {
    return "POWERED OFF";
  }
  if (node.power === "faulted") {
    return "VM FAULTED";
  }
  return "NO HEARTBEAT";
}

export function deriveVmSelfHealPlateInfo(
  node: NodeState,
  emptyRecreated: boolean,
): VmSelfHealPlateInfo {
  const dead = isVmDeadState(node);
  const working = !dead && node.lifecycle !== "ready";
  const capacity =
    node.role === "worker" ? getNodeCapacityMetrics(node, emptyRecreated) : null;

  let mode: VmSelfHealMode;
  let ledColorHex: string;
  let ledOff = false;
  let statusBadge = "";

  if (dead) {
    mode = "dead";
    ledOff = node.power === "off" && node.healthLed === "off";
    ledColorHex = ledOff ? "#1e293b" : STATUS_COLORS.failed;
    statusBadge = deriveDeadVmBadgeLabel(node);
  } else if (working) {
    mode = "working";
    ledColorHex =
      node.lifecycle === "recreating"
        ? "#38bdf8"
        : node.lifecycle === "starting"
          ? "#60a5fa"
          : STATUS_COLORS.working;
    statusBadge = (node.activity?.trim() || node.lifecycle).toUpperCase();
  } else if (emptyRecreated) {
    mode = "empty-recreated";
    ledColorHex = SELF_HEAL_COLORS.capEmptyRecreated;
    statusBadge = "RECREATED · EMPTY";
  } else {
    mode = "normal";
    ledColorHex =
      node.healthLed === "amber"
        ? STATUS_COLORS.working
        : node.healthLed === "red"
          ? STATUS_COLORS.failed
          : node.healthLed === "off"
            ? "#1e293b"
            : STATUS_COLORS.newVersion;
    ledOff = node.healthLed === "off";
  }

  return {
    mode,
    ledColorHex,
    ledOff,
    statusBadge,
    capacity,
    emptyRecreatedNote: emptyRecreated
      ? "recreated & healthy · 0 instances (existing workloads do not automatically rebalance)"
      : "",
  };
}

// ---------------------------------------------------------------------------
// Two-layer timeline strip for dead / recovering worker VMs
// ---------------------------------------------------------------------------

export type LayerStripTone = "healthy" | "working" | "warning" | "failed" | "muted";

export interface TwoLayerStripState {
  nodeId: Id;
  layer1Text: string;
  layer1Tone: LayerStripTone;
  layer2Text: string;
  layer2Tone: LayerStripTone;
}

/**
 * Derive a platform-neutral two-layer recovery summary for a failed or
 * recreating worker VM:
 *   Layer 1 = workload/instance recovery (suspect ghosts -> replacements / pending)
 *   Layer 2 = VM/infrastructure recovery (heartbeat -> repairer / recreate / meltdown / off)
 */
export function deriveTwoLayerStripState(
  node: NodeState,
  snapshot: ClusterSnapshot,
  failedElapsedSimSeconds: number | null,
): TwoLayerStripState | null {
  const sh = snapshot.selfHealing;
  if (!sh) return null;

  const dead = isVmDeadState(node);
  const recreating = node.lifecycle === "recreating" || node.lifecycle === "starting";
  const suspectOnNode = snapshot.pods.filter(
    (p) => p.nodeId === node.id && p.suspect,
  );

  if (!dead && !recreating && suspectOnNode.length === 0) {
    return null;
  }
  // Only show the two-layer strip on worker VMs (capacity-bearing cells)
  if (node.role !== "worker") {
    return null;
  }

  const instNoun = (snapshot.vocabulary.workloadInstance ?? "instances").toLowerCase();
  const instPlural = instNoun.endsWith("s") ? instNoun : `${instNoun}s`;
  const elapsedStr =
    failedElapsedSimSeconds !== null && failedElapsedSimSeconds >= 0
      ? ` (${formatSimDuration(failedElapsedSimSeconds)})`
      : "";

  // Layer 1: workload placement / replacement status
  const podsOnNode = snapshot.pods.filter((p) => p.nodeId === node.id);
  const suspectWorkloadIds = new Set(suspectOnNode.map((p) => p.workloadId));
  const pendingCount = snapshot.pods.filter(
    (p) => p.nodeId === null || p.phase === "pending",
  ).length;
  const startingReplacements = snapshot.pods.filter(
    (p) =>
      !p.suspect &&
      p.nodeId !== node.id &&
      p.phase === "starting" &&
      (suspectWorkloadIds.size === 0 || suspectWorkloadIds.has(p.workloadId)),
  ).length;
  const nodeNoun = (snapshot.vocabulary.node || "node").toLowerCase();

  let layer1Text: string;
  let layer1Tone: LayerStripTone;

  if (suspectOnNode.length > 0 && startingReplacements > 0) {
    layer1Text = `L1 · Replacing ${instPlural}${elapsedStr}`;
    layer1Tone = "working";
  } else if (suspectOnNode.length > 0 && pendingCount > 0) {
    layer1Text = `L1 · ${pendingCount} ${instPlural} unplaced (capacity)`;
    layer1Tone = "failed";
  } else if (suspectOnNode.length > 0) {
    layer1Text = `L1 · ${suspectOnNode.length} suspect · detecting${elapsedStr}`;
    layer1Tone = "warning";
  } else if (dead && podsOnNode.length > 0) {
    layer1Text = `L1 · Detecting ${nodeNoun} loss${elapsedStr}`;
    layer1Tone = "warning";
  } else if (startingReplacements > 0) {
    layer1Text = `L1 · Replacing ${instPlural}${elapsedStr}`;
    layer1Tone = "working";
  } else if (pendingCount > 0) {
    layer1Text = `L1 · ${pendingCount} waiting for room`;
    layer1Tone = "warning";
  } else {
    layer1Text = `L1 · ${instPlural} healed`;
    layer1Tone = "healthy";
  }

  // Layer 2: VM / infrastructure repair status
  const repairer = sh.name.trim() || "Auto-Repair";
  let layer2Text: string;
  let layer2Tone: LayerStripTone;

  if (node.lifecycle === "recreating") {
    layer2Text = `L2 · ${repairer}: recreating VM`;
    layer2Tone = "working";
  } else if (node.lifecycle === "starting") {
    layer2Text = `L2 · VM starting processes`;
    layer2Tone = "working";
  } else if (!sh.enabled || sh.state === "disabled") {
    layer2Text = `L2 · ${repairer}: OFF · manual fix`;
    layer2Tone = "muted";
  } else if (sh.state === "meltdown") {
    layer2Text = `L2 · ${repairer}: MELTDOWN (paused)`;
    layer2Tone = "failed";
  } else if (sh.state === "blocked") {
    const isLocked = Boolean(sh.detail && /\block/i.test(sh.detail));
    layer2Text = isLocked
      ? `L2 · ${repairer}: BLOCKED (locked)`
      : `L2 · ${repairer}: BLOCKED`;
    layer2Tone = "warning";
  } else if (sh.state === "scanning" || sh.state === "repairing") {
    layer2Text = `L2 · ${repairer}: ${sh.state}${elapsedStr}`;
    layer2Tone = "working";
  } else {
    const act = node.activity?.trim();
    layer2Text = act
      ? `L2 · ${act}${elapsedStr}`
      : `L2 · Waiting for heartbeat timeout${elapsedStr}`;
    layer2Tone = "warning";
  }

  return {
    nodeId: node.id,
    layer1Text,
    layer1Tone,
    layer2Text,
    layer2Tone,
  };
}

// ---------------------------------------------------------------------------
// Host state resolution (dead hypervisor host & HA restart)
// ---------------------------------------------------------------------------

export interface ResolvedHostVisualState {
  serverId: Id;
  power: PowerState;
  healthLed: HealthLed;
  activity: string;
  isDead: boolean;
  isHaRestarting: boolean;
  isRemoved: boolean;
  statusTag: string;
  accentHex: string;
}

export function resolveHostVisualState(
  hostState: HostState | undefined,
): ResolvedHostVisualState | null {
  if (!hostState) return null;
  const act = hostState.activity?.trim() ?? "";
  const actLower = act.toLowerCase();
  const isRemoved = actLower.includes("removed");
  const isHaRestarting =
    actLower.includes("ha") || actLower.includes("restarting vm");
  const isDead =
    hostState.power === "off" ||
    hostState.power === "faulted" ||
    hostState.healthLed === "red" ||
    isRemoved;

  let statusTag: string;
  let accentHex: string;
  if (isRemoved) {
    statusTag = "REMOVED";
    accentHex = "#64748b";
  } else if (isHaRestarting) {
    statusTag = "HA RESTART";
    accentHex = SELF_HEAL_COLORS.haHopBeam;
  } else if (hostState.power === "off") {
    statusTag = "POWER OFF";
    accentHex = STATUS_COLORS.failed;
  } else if (hostState.power === "faulted" || hostState.healthLed === "red") {
    statusTag = "HOST DOWN";
    accentHex = STATUS_COLORS.failed;
  } else if (hostState.power === "post" || hostState.healthLed === "amber") {
    statusTag = act ? act.toUpperCase() : "DEGRADED";
    accentHex = STATUS_COLORS.working;
  } else {
    statusTag = "";
    accentHex = STATUS_COLORS.newVersion;
  }

  return {
    serverId: hostState.serverId,
    power: hostState.power,
    healthLed: hostState.healthLed,
    activity: act,
    isDead,
    isHaRestarting,
    isRemoved,
    statusTag,
    accentHex,
  };
}

// ---------------------------------------------------------------------------
// Crashed instance badge aggregation (backoff countdown + crash counter)
// ---------------------------------------------------------------------------

export interface CrashedPodBadgeInfo {
  key: string;
  nodeId: Id;
  workloadId: Id;
  workloadName: string;
  crashedCount: number;
  maxCrashCount: number;
  restartInSeconds: number | null;
  /** 0..1 progress through the current backoff interval (for progress bar). */
  backoffProgress: number;
  label: string;
  sublabel: string;
  anchorPos: THREE.Vector3;
}

/**
 * Aggregate crashed instances per `(nodeId, workloadId)` so floating countdown
 * badges never collide when multiple instances crash on the same cell.
 */
export function computeCrashedPodBadges(
  snapshot: ClusterSnapshot,
  podPositions: ReadonlyMap<Id, THREE.Vector3>,
  backoffStartByPod: ReadonlyMap<Id, { startedAt: number; restartAt: number }>,
): CrashedPodBadgeInfo[] {
  const crashedPods = snapshot.pods.filter(
    (p) => p.phase === "crashed" && p.nodeId !== null,
  );
  if (crashedPods.length === 0) return [];

  const wlById = new Map<Id, WorkloadState>(
    snapshot.workloads.map((w) => [w.id, w]),
  );

  const groups = new Map<string, PodState[]>();
  for (const pod of crashedPods) {
    const key = `${pod.nodeId}|${pod.workloadId}`;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(pod);
  }

  const out: CrashedPodBadgeInfo[] = [];
  for (const [key, list] of groups) {
    const first = list[0]!;
    const nodeId = first.nodeId!;
    const workloadId = first.workloadId;
    const workloadName = wlById.get(workloadId)?.name ?? workloadId;

    const avgPos = new THREE.Vector3();
    let posCount = 0;
    let maxCrashCount = 0;
    let soonestRestartIn: number | null = null;
    let bestProgress = 0;

    for (const pod of list) {
      const p = podPositions.get(pod.id);
      if (p) {
        avgPos.add(p);
        posCount++;
      }
      const cc = pod.crashCount ?? 1;
      if (cc > maxCrashCount) maxCrashCount = cc;

      if (pod.restartAtSimSeconds !== undefined) {
        const rem = Math.max(0, pod.restartAtSimSeconds - snapshot.simSeconds);
        if (soonestRestartIn === null || rem < soonestRestartIn) {
          soonestRestartIn = rem;
          const tracked = backoffStartByPod.get(pod.id);
          if (tracked && tracked.restartAt > tracked.startedAt) {
            const total = tracked.restartAt - tracked.startedAt;
            bestProgress = clamp(1 - rem / Math.max(1, total), 0, 1);
          } else {
            bestProgress = rem <= 0 ? 1 : 0.15;
          }
        }
      }
    }

    if (posCount === 0) continue;
    avgPos.divideScalar(posCount);
    avgPos.y += 0.19;
    avgPos.z += 0.08;

    const countPrefix = list.length > 1 ? `${list.length}× ` : "";
    const label = `${countPrefix}CRASH ×${Math.max(1, maxCrashCount)}`;
    const sublabel =
      soonestRestartIn === null
        ? workloadName
        : soonestRestartIn <= 0.5
          ? `↻ restarting`
          : `↻ ${formatSimDuration(soonestRestartIn)}`;

    out.push({
      key,
      nodeId,
      workloadId,
      workloadName,
      crashedCount: list.length,
      maxCrashCount: Math.max(1, maxCrashCount),
      restartInSeconds: soonestRestartIn,
      backoffProgress: bestProgress,
      label,
      sublabel,
      anchorPos: avgPos,
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// 3D HUD placement calculation (zero overlap with DOM panels or network gear)
// ---------------------------------------------------------------------------

export interface SelfHealHudPlacements {
  rackPillYByRack: Map<Id, number>;
  clusterCenterX: number;
  bannerY: number;
  topExtentY: number;
}

export function computeSelfHealHudPlacements(
  layout: DatacenterLayout,
  azRackIds: ReadonlySet<Id>,
): SelfHealHudPlacements {
  const rackPillYByRack = new Map<Id, number>();
  let sumX = 0;
  let countX = 0;
  let maxRackTopY = 0;

  for (const rp of layout.racks) {
    if (rp.rack.kind === "network") continue;
    if (azRackIds.size > 0 && !azRackIds.has(rp.rack.id)) continue;
    const pillY = rp.totalHeight + 0.30;
    rackPillYByRack.set(rp.rack.id, pillY);
    sumX += rp.centerX;
    countX++;
    maxRackTopY = Math.max(maxRackTopY, pillY + 0.22);
  }

  if (countX === 0 && layout.racks.length > 0) {
    for (const rp of layout.racks) {
      sumX += rp.centerX;
      countX++;
      maxRackTopY = Math.max(maxRackTopY, rp.totalHeight + 0.28);
    }
  }

  const clusterCenterX = countX > 0 ? sumX / countX : 0;
  const bannerY = Math.max(maxRackTopY + 0.40, 3.6);
  const topExtentY = bannerY + 0.38;

  return {
    rackPillYByRack,
    clusterCenterX,
    bannerY,
    topExtentY,
  };
}

// ---------------------------------------------------------------------------
// HA VM hop animation (when a VM's hostServerId moves to a sibling host)
// ---------------------------------------------------------------------------

export interface ActiveVmHaHop {
  nodeId: Id;
  fromHostId: Id;
  toHostId: Id;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  progress: number;
  currentPos: THREE.Vector3;
}

interface VmHaHopEntry {
  nodeId: Id;
  fromHostId: Id;
  toHostId: Id;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  elapsed: number;
  duration: number;
}

export function evaluateVmHopArc(
  from: THREE.Vector3,
  to: THREE.Vector3,
  t: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const eased = easeInOutCubic(t);
  out.lerpVectors(from, to, eased);
  const sinArc = Math.sin(clamp(t, 0, 1) * Math.PI);
  const dist = from.distanceTo(to);
  out.z += sinArc * clamp(0.42 + dist * 0.14, 0.42, 1.15);
  out.y += sinArc * clamp(0.18 + dist * 0.08, 0.18, 0.55);
  return out;
}

// ---------------------------------------------------------------------------
// Stateful tracker for self-healing animations, timers, empty cells & HA hops
// ---------------------------------------------------------------------------

export class SelfHealAnimationTracker {
  private realTime = 0;
  private playbackSpeed = 1;
  private lastSimSeconds = -1;

  private failedSinceSimSeconds = new Map<Id, number>();
  private everFailedOrRecreated = new Set<Id>();
  private emptyRecreatedNodeIds = new Set<Id>();
  private emptyRecreatedFlashUntil = new Map<Id, number>();

  private lastVmHostByNodeId = new Map<Id, Id>();
  private lastVmPosByNodeId = new Map<Id, THREE.Vector3>();
  private vmHaHops = new Map<Id, VmHaHopEntry>();

  private crashFlashUntil = new Map<Id, number>();
  private backoffWindowByPod = new Map<Id, { startedAt: number; restartAt: number }>();

  reset(): void {
    this.realTime = 0;
    this.lastSimSeconds = -1;
    this.failedSinceSimSeconds.clear();
    this.everFailedOrRecreated.clear();
    this.emptyRecreatedNodeIds.clear();
    this.emptyRecreatedFlashUntil.clear();
    this.lastVmHostByNodeId.clear();
    this.lastVmPosByNodeId.clear();
    this.vmHaHops.clear();
    this.crashFlashUntil.clear();
    this.backoffWindowByPod.clear();
  }

  setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = Number.isFinite(speed) ? Math.max(1, speed) : 1;
  }

  getRealTime(): number {
    return this.realTime;
  }

  handleEvents(events: readonly SimEvent[], snapshot: ClusterSnapshot | null): void {
    if (events.length === 0) return;
    const durations = computeVisualDurations(this.playbackSpeed);
    const simNow = snapshot?.simSeconds ?? this.lastSimSeconds;

    for (const ev of events) {
      if (ev.type === "pod-crashed") {
        this.crashFlashUntil.set(
          ev.podId,
          this.realTime + Math.max(0.6, durations.drainPulseSeconds),
        );
      } else if (ev.type === "node-lifecycle") {
        if (ev.to === "failed" || ev.to === "recreating") {
          this.everFailedOrRecreated.add(ev.nodeId);
          if (ev.to === "failed" && !this.failedSinceSimSeconds.has(ev.nodeId)) {
            this.failedSinceSimSeconds.set(ev.nodeId, ev.at ?? Math.max(0, simNow));
          }
        }
      }
    }
  }

  syncSnapshot(
    snapshot: ClusterSnapshot,
    vmLayout: VmLayoutData | null,
  ): void {
    const isFirstSnapshot = this.lastSimSeconds < 0;
    const isRewind =
      !isFirstSnapshot && snapshot.simSeconds + 0.001 < this.lastSimSeconds;
    if (isRewind) {
      this.reset();
    }
    this.lastSimSeconds = snapshot.simSeconds;

    if (!hasAnySelfHealSignals(snapshot)) {
      this.failedSinceSimSeconds.clear();
      this.emptyRecreatedNodeIds.clear();
      this.vmHaHops.clear();
      this.backoffWindowByPod.clear();
      return;
    }

    const durations = computeVisualDurations(this.playbackSpeed);

    // Count active (non-suspect) pods per node
    const livePodCountByNode = new Map<Id, number>();
    const activePodIds = new Set<Id>();
    for (const pod of snapshot.pods) {
      activePodIds.add(pod.id);
      if (pod.nodeId && pod.phase !== "pending" && !pod.suspect) {
        livePodCountByNode.set(
          pod.nodeId,
          (livePodCountByNode.get(pod.nodeId) ?? 0) + 1,
        );
      }

      if (pod.phase === "crashed" && pod.restartAtSimSeconds !== undefined) {
        const prev = this.backoffWindowByPod.get(pod.id);
        if (!prev || Math.abs(prev.restartAt - pod.restartAtSimSeconds) > 0.5) {
          this.backoffWindowByPod.set(pod.id, {
            startedAt: snapshot.simSeconds,
            restartAt: pod.restartAtSimSeconds,
          });
        }
      } else {
        this.backoffWindowByPod.delete(pod.id);
      }
    }
    for (const podId of [...this.backoffWindowByPod.keys()]) {
      if (!activePodIds.has(podId)) {
        this.backoffWindowByPod.delete(podId);
      }
    }

    // Track per-VM failure timers, empty-recreated cells, and HA host hops
    const activeVmIds = new Set<Id>();
    for (const node of snapshot.nodes) {
      if (!isVmNode(node)) continue;
      activeVmIds.add(node.id);

      const dead = isVmDeadState(node);
      if (dead) {
        this.everFailedOrRecreated.add(node.id);
        this.emptyRecreatedNodeIds.delete(node.id);
        if (!this.failedSinceSimSeconds.has(node.id)) {
          this.failedSinceSimSeconds.set(node.id, snapshot.simSeconds);
        }
      } else if (node.lifecycle === "recreating" || node.lifecycle === "starting") {
        this.everFailedOrRecreated.add(node.id);
        this.emptyRecreatedNodeIds.delete(node.id);
      } else if (node.lifecycle === "ready") {
        this.failedSinceSimSeconds.delete(node.id);
        const liveCount = livePodCountByNode.get(node.id) ?? 0;
        const explicitEmpty = Boolean(
          node.activity && /\b(recreated|empty)\b/i.test(node.activity),
        );
        if (
          node.role === "worker" &&
          liveCount === 0 &&
          (this.everFailedOrRecreated.has(node.id) || explicitEmpty)
        ) {
          if (!this.emptyRecreatedNodeIds.has(node.id)) {
            this.emptyRecreatedNodeIds.add(node.id);
            this.emptyRecreatedFlashUntil.set(
              node.id,
              this.realTime + Math.max(2.2, durations.readyFlashSeconds * 3),
            );
          }
        } else if (liveCount > 0) {
          this.emptyRecreatedNodeIds.delete(node.id);
          this.everFailedOrRecreated.delete(node.id);
        }
      }

      // Detect HA host hop: VM's hostServerId changed to another host
      const currHostId = node.hostServerId!;
      const prevHostId = this.lastVmHostByNodeId.get(node.id);
      const vp = vmLayout?.vmById.get(node.id);
      const currPos = vp
        ? new THREE.Vector3(vp.centerX, vp.centerY, vp.centerZ)
        : undefined;

      if (
        !isFirstSnapshot &&
        !isRewind &&
        prevHostId &&
        prevHostId !== currHostId &&
        currPos
      ) {
        const prevPos = this.lastVmPosByNodeId.get(node.id);
        if (prevPos && prevPos.distanceToSquared(currPos) > 0.01) {
          this.vmHaHops.set(node.id, {
            nodeId: node.id,
            fromHostId: prevHostId,
            toHostId: currHostId,
            fromPos: prevPos.clone(),
            toPos: currPos.clone(),
            elapsed: 0,
            duration: clamp(durations.podFlightSeconds * 1.15, 0.45, 1.45),
          });
        }
      } else if (currPos) {
        // Keep active hop target synced if layout shifts slightly
        const activeHop = this.vmHaHops.get(node.id);
        if (activeHop) {
          activeHop.toPos.copy(currPos);
        }
      }

      this.lastVmHostByNodeId.set(node.id, currHostId);
      if (currPos) {
        this.lastVmPosByNodeId.set(node.id, currPos.clone());
      }
    }

    for (const nodeId of [...this.lastVmHostByNodeId.keys()]) {
      if (!activeVmIds.has(nodeId)) {
        this.lastVmHostByNodeId.delete(nodeId);
        this.lastVmPosByNodeId.delete(nodeId);
        this.vmHaHops.delete(nodeId);
        this.emptyRecreatedNodeIds.delete(nodeId);
        this.failedSinceSimSeconds.delete(nodeId);
      }
    }
  }

  step(dtReal: number): ActiveVmHaHop[] {
    const dt = clamp(Number.isFinite(dtReal) ? dtReal : 0, 0, 0.1);
    this.realTime += dt;

    for (const [podId, until] of [...this.crashFlashUntil]) {
      if (this.realTime >= until) {
        this.crashFlashUntil.delete(podId);
      }
    }

    const activeHops: ActiveVmHaHop[] = [];
    for (const [nodeId, hop] of [...this.vmHaHops]) {
      hop.elapsed += dt;
      const progress = clamp(hop.elapsed / Math.max(0.1, hop.duration), 0, 1);
      const currentPos = evaluateVmHopArc(hop.fromPos, hop.toPos, progress);
      if (progress >= 1) {
        this.vmHaHops.delete(nodeId);
      } else {
        activeHops.push({
          nodeId: hop.nodeId,
          fromHostId: hop.fromHostId,
          toHostId: hop.toHostId,
          fromPos: hop.fromPos,
          toPos: hop.toPos,
          progress,
          currentPos,
        });
      }
    }

    return activeHops;
  }

  getFailedElapsedSimSeconds(nodeId: Id, currentSimSeconds: number): number | null {
    const since = this.failedSinceSimSeconds.get(nodeId);
    if (since === undefined) return null;
    return Math.max(0, currentSimSeconds - since);
  }

  isEmptyRecreatedCell(nodeId: Id): boolean {
    return this.emptyRecreatedNodeIds.has(nodeId);
  }

  getEmptyRecreatedNodeIds(): ReadonlySet<Id> {
    return this.emptyRecreatedNodeIds;
  }

  getEmptyRecreatedFlashStrength(nodeId: Id): number {
    const until = this.emptyRecreatedFlashUntil.get(nodeId);
    if (until === undefined) return 0;
    const rem = until - this.realTime;
    if (rem <= 0) {
      this.emptyRecreatedFlashUntil.delete(nodeId);
      return 0;
    }
    return clamp(rem / 2.2, 0, 1);
  }

  getCrashFlashStrength(podId: Id): number {
    const until = this.crashFlashUntil.get(podId);
    if (until === undefined) return 0;
    const rem = until - this.realTime;
    if (rem <= 0) {
      this.crashFlashUntil.delete(podId);
      return 0;
    }
    return clamp(rem / 0.8, 0, 1);
  }

  getBackoffWindowMap(): ReadonlyMap<Id, { startedAt: number; restartAt: number }> {
    return this.backoffWindowByPod;
  }

  getActiveVmHaHops(): ActiveVmHaHop[] {
    const out: ActiveVmHaHop[] = [];
    for (const hop of this.vmHaHops.values()) {
      const progress = clamp(hop.elapsed / Math.max(0.1, hop.duration), 0, 1);
      out.push({
        nodeId: hop.nodeId,
        fromHostId: hop.fromHostId,
        toHostId: hop.toHostId,
        fromPos: hop.fromPos,
        toPos: hop.toPos,
        progress,
        currentPos: evaluateVmHopArc(hop.fromPos, hop.toPos, progress),
      });
    }
    return out;
  }
}

export const SELF_HEAL_BANNER_Z = SERVER_FRONT_Z + 0.14;
