import * as THREE from "three";
import {
  STATUS_COLORS,
  WORKLOAD_PALETTE,
  type ClusterSnapshot,
  type FailedPodInfo,
  type Id,
  type NodePressureCondition,
  type NodeState,
  type PodState,
  type QosClass,
  type SimEvent,
  type WorkloadState,
} from "../core/contracts";
import {
  POD_SHELF_DEPTH,
  POD_SHELF_Z,
  POD_SIZE,
  RACK_WIDTH,
  SERVER_FRONT_Z,
  clamp,
  computeVisualDurations,
  easeInOutCubic,
  type DatacenterLayout,
} from "./layout";

// ---------------------------------------------------------------------------
// Color-blind-safe palette for Kubernetes capacity visuals
// ---------------------------------------------------------------------------

export const CAPACITY_COLORS = {
  reqNormal: "#38bdf8", // sky cyan: comfortable requested capacity
  reqHigh: "#f59e0b", // amber: >= 80% requested
  reqFull: "#ef4444", // coral-red: >= 95% requested (scheduler full)
  useBar: "#a7f3d0", // luminous mint-ice: actual usage (lighter bar inside requested)
  useOver: "#fb7185", // rose-coral: usage exceeding request / memory leak
  allocLine: "#ffffff", // crisp 100% allocatable boundary mark
  barTrack: "#131e30",
  barPlateBg: "#0a101b",
  barPlateBorder: "#334155",

  pressureAmber: "#f59e0b",
  pressureGlow: "#fbbf24",
  pressureBg: "#271804",
  pressureTaintRed: "#ef4444",

  unjoinedBg: "#0b0f17",
  unjoinedBorder: "#475569",
  unjoinedText: "#94a3b8",
  unjoinedCable: "#334155",

  evictedHusk: "#64748b",
  evictedEdge: "#cbd5e1",
  evictedBg: "#131924",

  oomRed: STATUS_COLORS.failed,
  oomFlash: "#fecaca",
  oomBg: "#31090e",

  preemptAccent: "#f59e0b",
  preemptBg: "#2b1606",

  priorityHigh: "#fde047",
  priorityCritical: "#fb923c",

  hpaNormal: "#2dd4bf",
  hpaNormalBg: "#091d22",
  hpaLimited: "#f59e0b",
  hpaLimitedBg: "#291904",

  pendingTrayBg: "#0f1726",
  pendingTrayRimIdle: "#334155",
  pendingTrayRimActive: "#f59e0b",
  pendingTrayRimBlocked: STATUS_COLORS.failed,
} as const;

export type PriorityTier = "none" | "high" | "critical";

// ---------------------------------------------------------------------------
// Feature-gating predicates (Lessons 1–9 return false -> zero visual changes)
// ---------------------------------------------------------------------------

export function isUnjoinedServer(node: Pick<NodeState, "joined"> | null | undefined): boolean {
  return node?.joined === false;
}

export function hasNodeCapacityBars(
  node: Pick<NodeState, "usedCpu" | "usedMemoryGiB" | "joined" | "capacityCpu"> | null | undefined,
): boolean {
  if (!node || node.joined === false) return false;
  return (
    (node.usedCpu !== undefined && Number.isFinite(node.usedCpu)) ||
    (node.usedMemoryGiB !== undefined && Number.isFinite(node.usedMemoryGiB))
  );
}

export function getNodePressureConditions(
  node: Pick<NodeState, "pressure"> | null | undefined,
): readonly NodePressureCondition[] {
  if (!node?.pressure || node.pressure.length === 0) return [];
  return node.pressure;
}

export function hasMemoryPressure(
  node: Pick<NodeState, "pressure"> | null | undefined,
): boolean {
  return Boolean(node?.pressure?.includes("MemoryPressure"));
}

export function hasAnyNodePressure(
  node: Pick<NodeState, "pressure"> | null | undefined,
): boolean {
  return Boolean(node?.pressure && node.pressure.length > 0);
}

export function hasQosData(
  snapshot: Pick<ClusterSnapshot, "workloads"> | null | undefined,
): boolean {
  return Boolean(snapshot?.workloads.some((w) => Boolean(w.resources?.qosClass)));
}

export function hasPriorityData(
  snapshot: Pick<ClusterSnapshot, "workloads" | "capacity"> | null | undefined,
): boolean {
  if (!snapshot) return false;
  if (snapshot.capacity?.priorityClasses && snapshot.capacity.priorityClasses.length > 0) {
    return true;
  }
  return snapshot.workloads.some(
    (w) => w.resources !== undefined && (w.resources.priority !== 0 || Boolean(w.resources.priorityClassName)),
  );
}

export function hasHpaData(
  snapshot: Pick<ClusterSnapshot, "workloads"> | null | undefined,
): boolean {
  return Boolean(snapshot?.workloads.some((w) => Boolean(w.hpa)));
}

/**
 * True when any capacity-lesson signal is present in the snapshot.
 * Lessons 1–9 never populate these fields, so capacity visuals stay completely dormant.
 */
export function hasCapacityData(snapshot: ClusterSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  if (snapshot.capacity !== undefined) return true;
  if (
    snapshot.nodes.some(
      (n) =>
        n.usedCpu !== undefined ||
        n.usedMemoryGiB !== undefined ||
        n.joined === false ||
        (n.pressure !== undefined && n.pressure.length > 0),
    )
  ) {
    return true;
  }
  if (snapshot.workloads.some((w) => w.resources !== undefined || w.hpa !== undefined)) {
    return true;
  }
  if (
    snapshot.pods.some(
      (p) =>
        p.statusText !== undefined ||
        p.lastTerminationReason !== undefined ||
        p.nominatedNodeId !== undefined,
    )
  ) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. Server face capacity bars (CPU & memory requested vs used + allocatable)
// ---------------------------------------------------------------------------

export interface ResourceBarMetric {
  label: "CPU" | "MEM";
  requested: number;
  used: number;
  allocatable: number;
  requestedFraction: number; // 0..1 clamped for bar fill
  usedFraction: number; // 0..1 clamped for bar fill
  requestedPct: number;
  usedPct: number;
  idleGapFraction: number; // max(0, requestedFraction - usedFraction)
  isIdleButFull: boolean; // high request with low actual use (e.g. ~95% req vs ~25% use)
  isOverRequested: boolean; // actual use exceeds requested (e.g. BestEffort leak)
  reqColorHex: string;
  useColorHex: string;
}

export interface ServerCapacityBarsInfo {
  nodeId: Id;
  cpu: ResourceBarMetric;
  memory: ResourceBarMetric | null;
  hasPressure: boolean;
  hasMemoryPressure: boolean;
  pressureConditions: readonly NodePressureCondition[];
}

function buildResourceMetric(
  label: "CPU" | "MEM",
  requested: number,
  used: number,
  allocatable: number,
  pressureAlert: boolean,
): ResourceBarMetric {
  const safeAlloc = Math.max(0.001, Number.isFinite(allocatable) ? allocatable : 1);
  const safeReq = Math.max(0, Number.isFinite(requested) ? requested : 0);
  const safeUsed = Math.max(0, Number.isFinite(used) ? used : 0);
  const rawReqFrac = safeReq / safeAlloc;
  const rawUsedFrac = safeUsed / safeAlloc;
  const requestedFraction = clamp(rawReqFrac, 0, 1);
  const usedFraction = clamp(rawUsedFrac, 0, 1);
  const requestedPct = Math.round(rawReqFrac * 100);
  const usedPct = Math.round(rawUsedFrac * 100);
  const idleGapFraction = Math.max(0, requestedFraction - usedFraction);
  const isIdleButFull = requestedFraction >= 0.78 && idleGapFraction >= 0.30;
  const isOverRequested =
    safeUsed > safeReq + safeAlloc * 0.04 && (rawUsedFrac >= 0.25 || pressureAlert);

  const reqColorHex =
    pressureAlert || requestedFraction >= 0.94
      ? CAPACITY_COLORS.reqFull
      : requestedFraction >= 0.80
        ? CAPACITY_COLORS.reqHigh
        : CAPACITY_COLORS.reqNormal;

  const useColorHex =
    pressureAlert || rawUsedFrac >= 0.90 || (isOverRequested && rawUsedFrac >= 0.55)
      ? CAPACITY_COLORS.useOver
      : CAPACITY_COLORS.useBar;

  return {
    label,
    requested: safeReq,
    used: safeUsed,
    allocatable: safeAlloc,
    requestedFraction,
    usedFraction,
    requestedPct,
    usedPct,
    idleGapFraction,
    isIdleButFull,
    isOverRequested,
    reqColorHex,
    useColorHex,
  };
}

export function computeServerCapacityBars(node: NodeState): ServerCapacityBarsInfo | null {
  if (!hasNodeCapacityBars(node)) return null;
  const memPressure = hasMemoryPressure(node);
  const cpu = buildResourceMetric(
    "CPU",
    node.allocatedCpu,
    node.usedCpu ?? 0,
    node.capacityCpu,
    false,
  );
  const hasMem =
    node.capacityMemoryGiB !== undefined &&
    Number.isFinite(node.capacityMemoryGiB) &&
    node.capacityMemoryGiB > 0;
  const memory = hasMem
    ? buildResourceMetric(
        "MEM",
        node.allocatedMemoryGiB ?? 0,
        node.usedMemoryGiB ?? 0,
        node.capacityMemoryGiB!,
        memPressure,
      )
    : null;

  const pressureConditions = getNodePressureConditions(node);
  return {
    nodeId: node.id,
    cpu,
    memory,
    hasPressure: pressureConditions.length > 0,
    hasMemoryPressure: memPressure,
    pressureConditions,
  };
}

// ---------------------------------------------------------------------------
// 2. Overhead Pending tray & per-Pod reason chips
// ---------------------------------------------------------------------------

export interface CapacityPendingTrayLayout {
  centerX: number;
  trayY: number;
  trayZ: number;
  width: number;
  depth: number;
  origin: THREE.Vector3;
}

/**
 * Position the overhead Pending tray cleanly above the compute racks' servers
 * (inside the open vertical gap below rack-top switches so it stays visible in
 * room view without altering the shared camera framing).
 */
export function computeCapacityPendingTrayLayout(
  layout: DatacenterLayout,
): CapacityPendingTrayLayout {
  const computeRacks = layout.racks.filter((r) => r.rack.kind !== "network");
  const targetRacks = computeRacks.length > 0 ? computeRacks : layout.racks;
  const computeRackIds = new Set(targetRacks.map((r) => r.rack.id));

  let minX = Infinity;
  let maxX = -Infinity;
  let maxRackTop = 6.2;
  for (const r of targetRacks) {
    minX = Math.min(minX, r.centerX);
    maxX = Math.max(maxX, r.centerX);
    maxRackTop = Math.max(maxRackTop, r.totalHeight);
  }
  const centerX =
    Number.isFinite(minX) && Number.isFinite(maxX) ? (minX + maxX) * 0.5 : 0;

  let maxServerTopY = -Infinity;
  for (const sp of layout.servers) {
    if (computeRackIds.has(sp.rackId)) {
      maxServerTopY = Math.max(maxServerTopY, sp.topY);
    }
  }
  let minDeviceBottomY = Infinity;
  for (const nd of layout.networkDevices) {
    if (computeRackIds.has(nd.rackId)) {
      minDeviceBottomY = Math.min(minDeviceBottomY, nd.bottomY);
    }
  }

  let trayY: number;
  if (
    Number.isFinite(maxServerTopY) &&
    Number.isFinite(minDeviceBottomY) &&
    minDeviceBottomY - maxServerTopY >= 1.25
  ) {
    // Sit in the upper half of the open span below rack-top switches, leaving a clean
    // unobstructed lane below for rack labels and floating HPA replica gauges.
    trayY = clamp(maxServerTopY + 1.05, maxServerTopY + 0.92, minDeviceBottomY - 0.56);
  } else if (Number.isFinite(maxServerTopY)) {
    trayY = maxServerTopY + 1.05;
  } else {
    trayY = maxRackTop - 0.55;
  }

  const rackSpan = Number.isFinite(minX) && Number.isFinite(maxX) ? maxX - minX : 3.2;
  const width = clamp(rackSpan + RACK_WIDTH * 0.78, 3.6, 5.8);
  const depth = 0.62;
  const trayZ = POD_SHELF_Z + 0.10;

  return {
    centerX,
    trayY,
    trayZ,
    width,
    depth,
    origin: new THREE.Vector3(centerX, trayY, trayZ),
  };
}

/**
 * Place a Pending Pod tile on the overhead Pending tray in a clean horizontal row
 * (wrapping to a second front/upper row only if many Pods are waiting).
 */
export function computeCapacityPendingPodPosition(
  tray: CapacityPendingTrayLayout,
  indexInPending: number,
  totalPending: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const safeTotal = Math.max(1, totalPending);
  const maxPerRow = Math.max(4, Math.min(8, Math.floor((tray.width - 0.48) / 0.56)));
  const row = Math.floor(indexInPending / maxPerRow);
  const col = indexInPending % maxPerRow;
  const itemsInThisRow = Math.min(
    maxPerRow,
    Math.max(1, safeTotal - row * maxPerRow),
  );
  const spacingX =
    itemsInThisRow <= 1
      ? 0
      : Math.min(0.68, (tray.width - 0.56) / Math.max(1, itemsInThisRow - 1));
  const rowSpan = (itemsInThisRow - 1) * spacingX;
  const x = tray.centerX - rowSpan * 0.5 + col * spacingX;
  const y = tray.trayY + 0.03 + POD_SIZE * 0.5 + row * (POD_SIZE * 1.45);
  const z = tray.trayZ + (row % 2 === 0 ? -0.06 : 0.14);
  return out.set(x, y, z);
}

/**
 * Shorten verbose scheduler `FailedScheduling` / admission messages into crisp
 * 1–3 word reason chips for Pending Pod tiles.
 */
export function shortenPendingReason(
  reason?: string,
  nominatedNodeId?: Id,
): string {
  if (nominatedNodeId) {
    return `preempting → ${nominatedNodeId}`;
  }
  const raw = reason?.trim() ?? "";
  if (!raw) return "Pending";

  const hasCpu = /insufficient\s+cpu/i.test(raw);
  const hasMem = /insufficient\s+memory/i.test(raw);
  if (hasCpu && hasMem) return "Insufficient cpu/mem";
  if (hasCpu) return "Insufficient cpu";
  if (hasMem) return "Insufficient memory";
  if (/untolerated\s+taint/i.test(raw)) return "untolerated taint";
  if (/memory-pressure/i.test(raw)) return "MemoryPressure taint";
  if (/unschedulable/i.test(raw) || /cordoned/i.test(raw)) return "unschedulable";
  if (/no\s+preemption\s+victims/i.test(raw)) return "no preemption victims";
  if (/exceeded\s+quota|failed\s+quota/i.test(raw)) return "quota exceeded";

  // Strip leading "0/9 nodes are available: " prefix if present
  const stripped = raw
    .replace(/^\d+\/\d+\s+nodes?\s+are\s+available:\s*/i, "")
    .replace(/^\d+\s+/, "")
    .split(/[.,;]/)[0]
    ?.trim();
  const best = stripped || raw;
  return best.length > 24 ? `${best.slice(0, 23).trimEnd()}…` : best;
}

export interface PendingPodChipInfo {
  podId: Id;
  workloadId: Id;
  workloadName: string;
  colorHex: string;
  reasonChip: string;
  isNominated: boolean;
  priorityTier: PriorityTier;
  qosClass: QosClass | null;
  position: THREE.Vector3;
}

export function computePendingPodChips(
  snapshot: ClusterSnapshot,
  podPositions: ReadonlyMap<Id, THREE.Vector3>,
  tray: CapacityPendingTrayLayout,
): PendingPodChipInfo[] {
  const pendingPods = snapshot.pods.filter(
    (p) => p.nodeId === null || p.phase === "pending",
  );
  if (pendingPods.length === 0) return [];

  const wlById = new Map(snapshot.workloads.map((w) => [w.id, w]));
  const chips: PendingPodChipInfo[] = [];

  for (let i = 0; i < pendingPods.length; i++) {
    const pod = pendingPods[i]!;
    const wl = wlById.get(pod.workloadId);
    const colorHex =
      WORKLOAD_PALETTE[(wl?.colorIndex ?? 0) % WORKLOAD_PALETTE.length]!;
    const podPos =
      podPositions.get(pod.id) ??
      computeCapacityPendingPodPosition(tray, i, pendingPods.length);
    const chipPos = new THREE.Vector3(
      podPos.x,
      podPos.y - POD_SIZE * 0.5 - 0.095,
      podPos.z + 0.10,
    );
    chips.push({
      podId: pod.id,
      workloadId: pod.workloadId,
      workloadName: wl?.name ?? pod.workloadId,
      colorHex,
      reasonChip: shortenPendingReason(pod.reason, pod.nominatedNodeId),
      isNominated: Boolean(pod.nominatedNodeId),
      priorityTier: classifyPriorityTier(wl?.resources?.priority),
      qosClass: wl?.resources?.qosClass ?? null,
      position: chipPos,
    });
  }

  return chips;
}

// ---------------------------------------------------------------------------
// 3. Priority & QoS classification
// ---------------------------------------------------------------------------

/**
 * Map Kubernetes Pod priority integer onto 3 visual chevron tiers:
 * - <= 0 (unset or batch-low): "none"
 * - 1..999_999_999 (user high priority, e.g. business-critical = 100000): "high" (▲)
 * - >= 1_000_000_000 (system-cluster-critical / system-node-critical): "critical" (▲▲)
 */
export function classifyPriorityTier(priority?: number): PriorityTier {
  if (priority === undefined || !Number.isFinite(priority) || priority <= 0) {
    return "none";
  }
  if (priority >= 1_000_000_000) {
    return "critical";
  }
  return "high";
}

export function getPodQosClass(
  pod: Pick<PodState, "workloadId">,
  workloadById: ReadonlyMap<Id, WorkloadState>,
): QosClass | null {
  return workloadById.get(pod.workloadId)?.resources?.qosClass ?? null;
}

export function getPodPriorityTier(
  pod: Pick<PodState, "workloadId">,
  workloadById: ReadonlyMap<Id, WorkloadState>,
): PriorityTier {
  return classifyPriorityTier(workloadById.get(pod.workloadId)?.resources?.priority);
}

// ---------------------------------------------------------------------------
// 4. Evicted husks ("failed Pods" pile under/beside each node)
// ---------------------------------------------------------------------------

export interface EvictedHuskPlacement {
  failedPod: FailedPodInfo;
  position: THREE.Vector3;
  rotationY: number;
  rotationZ: number;
  scale: number;
}

export interface EvictedPileBadgeInfo {
  nodeId: Id;
  count: number;
  label: string;
  latestPodName: string;
  position: THREE.Vector3;
}

/**
 * Compute world positions for grey Evicted husk cubes tucked into a compact
 * "failed Pods" pile right beneath the node's shelf.
 */
export function computeEvictedHuskPlacements(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
): {
  husks: EvictedHuskPlacement[];
  badges: EvictedPileBadgeInfo[];
} {
  const failedPods = snapshot.capacity?.failedPods;
  if (!failedPods || failedPods.length === 0) {
    return { husks: [], badges: [] };
  }

  const byNode = new Map<Id, FailedPodInfo[]>();
  for (const fp of failedPods) {
    let list = byNode.get(fp.nodeId);
    if (!list) {
      list = [];
      byNode.set(fp.nodeId, list);
    }
    list.push(fp);
  }

  const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const husks: EvictedHuskPlacement[] = [];
  const badges: EvictedPileBadgeInfo[] = [];

  for (const [nodeId, list] of byNode) {
    const server = layout.serverById.get(nodeId);
    if (!server) continue;

    // Compact pile anchored cleanly under the node's pod shelf.
    // When the node carries a taint badge below its shelf (e.g. MemoryPressure NoSchedule),
    // drop the Evicted pile below the taint banner so both remain completely unobstructed.
    const node = nodeById.get(nodeId);
    const hasTaintBanner = Boolean(node?.taints && node.taints.length > 0);
    const baseY = server.shelfCenterY - (hasTaintBanner ? 0.295 : 0.145);
    const baseZ = server.shelfCenterZ + POD_SHELF_DEPTH * 0.34;
    const spacingX = 0.165;
    const maxCols = 5;

    for (let i = 0; i < list.length; i++) {
      const fp = list[i]!;
      const col = i % maxCols;
      const layer = Math.floor(i / maxCols);
      const countInRow = Math.min(maxCols, list.length - layer * maxCols);
      const startX = server.centerX + 0.22 - (countInRow - 1) * spacingX * 0.5;
      const x = clamp(
        startX + col * spacingX,
        server.centerX - RACK_WIDTH * 0.36,
        server.centerX + RACK_WIDTH * 0.42,
      );
      const y = baseY - layer * 0.085;
      const z = baseZ + (col % 2 === 0 ? 0.02 : -0.02) + layer * 0.03;
      const tiltSign = i % 2 === 0 ? 1 : -1;
      husks.push({
        failedPod: fp,
        position: new THREE.Vector3(x, y, z),
        rotationY: tiltSign * (0.24 + (i % 3) * 0.12),
        rotationZ: tiltSign * 0.14,
        scale: 0.78,
      });
    }

    const latest = list[list.length - 1]!;
    badges.push({
      nodeId,
      count: list.length,
      label: list.length === 1 ? "Evicted" : `Evicted ×${list.length}`,
      latestPodName: latest.name,
      position: new THREE.Vector3(
        server.centerX - 0.44,
        baseY + 0.005,
        baseZ + 0.08,
      ),
    });
  }

  return { husks, badges };
}

// ---------------------------------------------------------------------------
// 5. OOM-kill / CrashLoopBackOff badges
// ---------------------------------------------------------------------------

export interface OomPodBadgeInfo {
  key: string;
  podId: Id;
  nodeId: Id;
  workloadId: Id;
  workloadName: string;
  statusLabel: string;
  isOom: boolean;
  flashStrength: number;
  crashCount: number;
  restartInSeconds: number | null;
  backoffProgress: number;
  anchorPos: THREE.Vector3;
}

export function isOomPod(pod: Pick<PodState, "phase" | "statusText" | "lastTerminationReason">): boolean {
  if (pod.phase !== "crashed") return false;
  return Boolean(
    pod.lastTerminationReason === "OOMKilled" ||
      pod.statusText === "OOMKilled" ||
      pod.statusText === "CrashLoopBackOff",
  );
}

export function computeOomPodBadges(
  snapshot: ClusterSnapshot,
  podPositions: ReadonlyMap<Id, THREE.Vector3>,
  backoffStartByPod: ReadonlyMap<Id, { startedAt: number; restartAt: number }>,
  oomFlashByPod: ReadonlyMap<Id, number>,
): OomPodBadgeInfo[] {
  if (!hasCapacityData(snapshot)) return [];

  const crashedPods = snapshot.pods.filter(
    (p) => p.phase === "crashed" && p.nodeId !== null,
  );
  if (crashedPods.length === 0) return [];

  const wlById = new Map(snapshot.workloads.map((w) => [w.id, w]));
  const out: OomPodBadgeInfo[] = [];

  for (const pod of crashedPods) {
    const pos = podPositions.get(pod.id);
    if (!pos || !pod.nodeId) continue;

    const wl = wlById.get(pod.workloadId);
    const flashStrength = clamp(oomFlashByPod.get(pod.id) ?? 0, 0, 1);
    const oom = isOomPod(pod) || flashStrength > 0;
    const statusLabel =
      flashStrength > 0.35
        ? "OOMKilled"
        : pod.statusText?.trim() || (oom ? "OOMKilled" : "CrashLoopBackOff");
    const crashCount = Math.max(1, pod.crashCount ?? 1);
    let restartInSeconds: number | null = null;
    let backoffProgress = 0;

    if (pod.restartAtSimSeconds !== undefined) {
      restartInSeconds = Math.max(0, pod.restartAtSimSeconds - snapshot.simSeconds);
      const tracked = backoffStartByPod.get(pod.id);
      if (tracked && tracked.restartAt > tracked.startedAt) {
        const total = tracked.restartAt - tracked.startedAt;
        backoffProgress = clamp(1 - restartInSeconds / Math.max(1, total), 0, 1);
      } else {
        backoffProgress = restartInSeconds <= 0 ? 1 : 0.15;
      }
    }

    out.push({
      key: `${pod.id}|${pod.nodeId}`,
      podId: pod.id,
      nodeId: pod.nodeId,
      workloadId: pod.workloadId,
      workloadName: wl?.name ?? pod.workloadId,
      statusLabel,
      isOom: oom,
      flashStrength,
      crashCount,
      restartInSeconds,
      backoffProgress,
      anchorPos: new THREE.Vector3(pos.x, pos.y + 0.22, pos.z + 0.10),
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// 6. HPA replica gauge (current / min / max, turning amber at ceiling)
// ---------------------------------------------------------------------------

export interface HpaGaugeInfo {
  workloadId: Id;
  workloadName: string;
  colorHex: string;
  currentReplicas: number;
  desiredReplicas: number;
  readyReplicas: number;
  pendingReplicas: number;
  minReplicas: number;
  maxReplicas: number;
  currentCpuPercent: number | null;
  targetCpuPercent: number;
  limitedReason: string | null;
  isLimited: boolean;
  position: THREE.Vector3;
}

export function computeHpaGauges(
  snapshot: ClusterSnapshot,
  podPositions: ReadonlyMap<Id, THREE.Vector3>,
  layout: DatacenterLayout,
): HpaGaugeInfo[] {
  const hpaWorkloads = snapshot.workloads.filter((w) => Boolean(w.hpa));
  if (hpaWorkloads.length === 0) return [];

  const gauges: HpaGaugeInfo[] = [];

  // Place HPA gauges in the clean overhead lane above compute servers & rack-zone labels
  // (below the overhead Pending tray) so they never occlude worker nameplates, Pods, or Preempted labels.
  const computeRacks = layout.racks.filter((r) => r.rack.kind !== "network");
  const targetRacks = computeRacks.length > 0 ? computeRacks : layout.racks;
  const computeRackIds = new Set(targetRacks.map((r) => r.rack.id));
  let maxComputeServerTopY = -Infinity;
  for (const sp of layout.servers) {
    if (computeRackIds.has(sp.rackId)) {
      maxComputeServerTopY = Math.max(maxComputeServerTopY, sp.topY);
    }
  }
  const workerRacks = targetRacks.filter((r) =>
    snapshot.nodes.some(
      (n) => n.role === "worker" && layout.serverById.get(n.hostServerId ?? n.id)?.rackId === r.rack.id,
    ),
  );
  const hpaSpanRacks = workerRacks.length > 0 ? workerRacks : targetRacks;
  let minSpanX = Infinity;
  let maxSpanX = -Infinity;
  for (const r of hpaSpanRacks) {
    minSpanX = Math.min(minSpanX, r.centerX);
    maxSpanX = Math.max(maxSpanX, r.centerX);
  }
  const fallbackCenterX =
    Number.isFinite(minSpanX) && Number.isFinite(maxSpanX)
      ? (minSpanX + maxSpanX) * 0.5
      : 0;
  const baseHpaY = Number.isFinite(maxComputeServerTopY)
    ? maxComputeServerTopY + 0.57
    : 5.55;

  for (let idx = 0; idx < hpaWorkloads.length; idx++) {
    const wl = hpaWorkloads[idx]!;
    const hpa = wl.hpa!;
    const colorHex =
      WORKLOAD_PALETTE[wl.colorIndex % WORKLOAD_PALETTE.length]!;

    const wlPods = snapshot.pods.filter((p) => p.workloadId === wl.id);
    const scheduledPods = wlPods.filter((p) => p.nodeId !== null && p.phase !== "pending");
    const pendingReplicas = wlPods.filter(
      (p) => p.nodeId === null || p.phase === "pending",
    ).length;

    // Horizontally track the centroid of this workload's scheduled Pods inside the worker-rack span,
    // while keeping Y cleanly in the overhead lane above the servers and below the Pending tray.
    let sumX = 0;
    let count = 0;
    for (const p of scheduledPods) {
      const pos = podPositions.get(p.id);
      if (pos) {
        sumX += pos.x;
        count++;
      }
    }

    const rawX = count > 0 ? sumX / count : fallbackCenterX;
    const clampedX =
      Number.isFinite(minSpanX) && Number.isFinite(maxSpanX)
        ? clamp(rawX, minSpanX - 0.15, maxSpanX + 0.15)
        : rawX;
    const anchor = new THREE.Vector3(
      clampedX,
      baseHpaY + idx * 0.44,
      POD_SHELF_Z + 0.24,
    );

    const limitedReason = hpa.limitedReason?.trim() || null;
    gauges.push({
      workloadId: wl.id,
      workloadName: wl.name,
      colorHex,
      currentReplicas: wl.replicas,
      desiredReplicas: hpa.desiredReplicas ?? wl.replicas,
      readyReplicas: wl.availableReplicas,
      pendingReplicas,
      minReplicas: hpa.minReplicas,
      maxReplicas: hpa.maxReplicas,
      currentCpuPercent:
        hpa.currentCpuUtilizationPercent !== undefined
          ? hpa.currentCpuUtilizationPercent
          : null,
      targetCpuPercent: hpa.targetCpuUtilizationPercent,
      limitedReason,
      isLimited: Boolean(limitedReason),
      position: anchor,
    });
  }

  return gauges;
}

// ---------------------------------------------------------------------------
// 7. Spare server cable-run geometry (visible even when full network overlay is off)
// ---------------------------------------------------------------------------

export interface SpareServerCableVisual {
  serverId: Id;
  state: "unjoined" | "not-ready" | "ready";
  joinFlash: number; // 0..1 bright pulse right when cables light up on Ready
  lines: {
    points: THREE.Vector3[];
    colorHex: string;
    isSecondary: boolean;
  }[];
}

export function computeSpareServerCables(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
  trackedSpareServerIds: ReadonlySet<Id>,
  joinFlashByNode: ReadonlyMap<Id, number>,
): SpareServerCableVisual[] {
  if (trackedSpareServerIds.size === 0) return [];
  const rawLinks = snapshot.datacenter.networkLinks ?? [];
  if (rawLinks.length === 0) return [];

  const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const visuals: SpareServerCableVisual[] = [];

  for (const serverId of trackedSpareServerIds) {
    const sp = layout.serverById.get(serverId);
    const node = nodeById.get(serverId);
    if (!sp || !node) continue;

    const rack = layout.rackById.get(sp.rackId);
    const rackCenterX = rack?.centerX ?? sp.centerX;
    const state: SpareServerCableVisual["state"] =
      node.joined === false
        ? "unjoined"
        : node.lifecycle === "not-ready" || node.readyCondition === "False"
          ? "not-ready"
          : "ready";
    const joinFlash = clamp(joinFlashByNode.get(serverId) ?? 0, 0, 1);

    const dataLinks = rawLinks.filter(
      (l) =>
        l.role === "data" &&
        ((l.a.kind === "server" && l.a.id === serverId) ||
          (l.b.kind === "server" && l.b.id === serverId)),
    );

    const lines: SpareServerCableVisual["lines"] = [];
    for (let i = 0; i < dataLinks.length; i++) {
      const link = dataLinks[i]!;
      const devEnd = link.a.kind === "device" ? link.a : link.b.kind === "device" ? link.b : null;
      if (!devEnd) continue;
      const dev = layout.networkDeviceById.get(devEnd.id);
      if (!dev) continue;
      const isSecondary = /2$/.test(dev.device.name) || i === 1;
      const side = isSecondary ? 1 : -1;
      const laneX = rackCenterX + side * (RACK_WIDTH * 0.5 + 0.048);
      const laneZ = SERVER_FRONT_Z + 0.042 + (isSecondary ? 0.014 : 0);
      const srvEdgeX = sp.centerX + side * (RACK_WIDTH * 0.45);
      const srvY = sp.centerY + (isSecondary ? -0.025 : 0.025);
      const portX = dev.centerX + side * (RACK_WIDTH * 0.36);

      const points = [
        new THREE.Vector3(portX, dev.centerY, dev.frontZ + 0.032),
        new THREE.Vector3(laneX, dev.centerY, laneZ),
        new THREE.Vector3(laneX, srvY, laneZ),
        new THREE.Vector3(srvEdgeX, srvY, sp.frontZ + 0.042),
      ];

      const colorHex =
        state === "unjoined"
          ? CAPACITY_COLORS.unjoinedCable
          : state === "not-ready"
            ? "#92400e"
            : isSecondary
              ? "#f59e0b"
              : "#38bdf8";

      lines.push({ points, colorHex, isSecondary });
    }

    if (lines.length > 0) {
      visuals.push({ serverId, state, joinFlash, lines });
    }
  }

  return visuals;
}

// ---------------------------------------------------------------------------
// 8. Stateful Animation Tracker for Capacity Visuals
// ---------------------------------------------------------------------------

export interface ActivePreemptedFadeOut {
  podId: Id;
  workloadId: Id;
  workloadName: string;
  colorHex: string;
  position: THREE.Vector3;
  labelPosition: THREE.Vector3;
  scale: number;
  opacity: number;
  progress: number;
}

export interface ActiveEvictedPopOut {
  podId: Id;
  nodeId: Id;
  position: THREE.Vector3;
  scale: number;
  progress: number;
}

interface PreemptedEntry {
  podId: Id;
  workloadId: Id;
  workloadName: string;
  colorHex: string;
  originPos: THREE.Vector3;
  elapsed: number;
  duration: number;
}

interface EvictedPopOutEntry {
  podId: Id;
  nodeId: Id;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  elapsed: number;
  duration: number;
}

export class CapacityAnimationTracker {
  private realTime = 0;
  private playbackSpeed = 1;
  private lastSimSeconds = -1;

  /** Servers observed with `joined === false` at any point in this run (e.g. worker-6). */
  private trackedSpareServers = new Set<Id>();
  private lastJoinedByNode = new Map<Id, boolean>();
  private lastReadyByNode = new Map<Id, boolean>();
  private joinFlashUntil = new Map<Id, { until: number; duration: number }>();

  private oomFlashUntil = new Map<Id, { until: number; duration: number }>();
  private lastCrashCountByPod = new Map<Id, number>();
  private backoffWindowByPod = new Map<Id, { startedAt: number; restartAt: number }>();

  private lastPodPosById = new Map<Id, THREE.Vector3>();
  private lastPodMetaById = new Map<
    Id,
    { workloadId: Id; workloadName: string; colorHex: string; nodeId: Id | null }
  >();

  private preemptedEntries = new Map<Id, PreemptedEntry>();
  private evictedPopOuts = new Map<Id, EvictedPopOutEntry>();

  reset(): void {
    this.realTime = 0;
    this.lastSimSeconds = -1;
    this.trackedSpareServers.clear();
    this.lastJoinedByNode.clear();
    this.lastReadyByNode.clear();
    this.joinFlashUntil.clear();
    this.oomFlashUntil.clear();
    this.lastCrashCountByPod.clear();
    this.backoffWindowByPod.clear();
    this.lastPodPosById.clear();
    this.lastPodMetaById.clear();
    this.preemptedEntries.clear();
    this.evictedPopOuts.clear();
  }

  setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = Number.isFinite(speed) ? Math.max(1, speed) : 1;
  }

  getRealTime(): number {
    return this.realTime;
  }

  getTrackedSpareServers(): ReadonlySet<Id> {
    return this.trackedSpareServers;
  }

  getBackoffWindowMap(): ReadonlyMap<Id, { startedAt: number; restartAt: number }> {
    return this.backoffWindowByPod;
  }

  getJoinFlashStrength(nodeId: Id): number {
    const entry = this.joinFlashUntil.get(nodeId);
    if (!entry) return 0;
    const rem = entry.until - this.realTime;
    if (rem <= 0) {
      this.joinFlashUntil.delete(nodeId);
      return 0;
    }
    return clamp(rem / Math.max(0.1, entry.duration), 0, 1);
  }

  getJoinFlashMap(): Map<Id, number> {
    const map = new Map<Id, number>();
    for (const nodeId of [...this.joinFlashUntil.keys()]) {
      const s = this.getJoinFlashStrength(nodeId);
      if (s > 0) map.set(nodeId, s);
    }
    return map;
  }

  getOomFlashStrength(podId: Id): number {
    const entry = this.oomFlashUntil.get(podId);
    if (!entry) return 0;
    const rem = entry.until - this.realTime;
    if (rem <= 0) {
      this.oomFlashUntil.delete(podId);
      return 0;
    }
    return clamp(rem / Math.max(0.1, entry.duration), 0, 1);
  }

  getOomFlashMap(): Map<Id, number> {
    const map = new Map<Id, number>();
    for (const podId of [...this.oomFlashUntil.keys()]) {
      const s = this.getOomFlashStrength(podId);
      if (s > 0) map.set(podId, s);
    }
    return map;
  }

  handleEvents(
    events: readonly SimEvent[],
    snapshot: ClusterSnapshot | null,
    layout: DatacenterLayout | null,
  ): void {
    if (events.length === 0) return;
    const durations = computeVisualDurations(this.playbackSpeed);
    const wlById = new Map((snapshot?.workloads ?? []).map((w) => [w.id, w]));

    for (const ev of events) {
      if (ev.type === "pod-crashed") {
        const pod = snapshot?.pods.find((p) => p.id === ev.podId);
        const isOom =
          ev.reason === "OOMKilled" ||
          (pod ? isOomPod(pod) : false);
        if (isOom || (snapshot && hasCapacityData(snapshot))) {
          const flashDur = Math.max(0.85, durations.drainPulseSeconds * 1.15);
          this.oomFlashUntil.set(ev.podId, {
            until: this.realTime + flashDur,
            duration: flashDur,
          });
        }
      } else if (ev.type === "pod-evicted" && ev.reason === "preemption") {
        const meta = this.lastPodMetaById.get(ev.podId);
        const pod = snapshot?.pods.find((p) => p.id === ev.podId);
        const wlId = pod?.workloadId ?? meta?.workloadId ?? "";
        const wl = wlById.get(wlId);
        const workloadName = wl?.name ?? meta?.workloadName ?? (wlId || "Pod");
        const colorHex =
          wl !== undefined
            ? WORKLOAD_PALETTE[wl.colorIndex % WORKLOAD_PALETTE.length]!
            : meta?.colorHex ?? WORKLOAD_PALETTE[0];

        const server = layout?.serverById.get(ev.fromNodeId);
        const originPos =
          this.lastPodPosById.get(ev.podId)?.clone() ??
          (server
            ? new THREE.Vector3(server.centerX, server.shelfCenterY + 0.14, server.shelfCenterZ)
            : new THREE.Vector3(0, 2.5, POD_SHELF_Z));

        const fadeDur = clamp(durations.podFlightSeconds * 1.65, 1.1, 2.1);
        this.preemptedEntries.set(ev.podId, {
          podId: ev.podId,
          workloadId: wlId,
          workloadName,
          colorHex,
          originPos,
          elapsed: 0,
          duration: fadeDur,
        });
      } else if (ev.type === "pod-evicted" && ev.reason === "node-pressure") {
        const server = layout?.serverById.get(ev.fromNodeId);
        if (server) {
          const fromPos =
            this.lastPodPosById.get(ev.podId)?.clone() ??
            new THREE.Vector3(server.centerX, server.shelfCenterY + 0.12, server.shelfCenterZ);
          const node = snapshot?.nodes.find((n) => n.id === ev.fromNodeId);
          const hasTaintBanner = Boolean(node?.taints && node.taints.length > 0);
          const toPos = new THREE.Vector3(
            server.centerX + 0.22,
            server.shelfCenterY - (hasTaintBanner ? 0.295 : 0.145),
            server.shelfCenterZ + POD_SHELF_DEPTH * 0.34,
          );
          const popDur = clamp(durations.podFlightSeconds * 0.65, 0.32, 0.72);
          this.evictedPopOuts.set(ev.podId, {
            podId: ev.podId,
            nodeId: ev.fromNodeId,
            fromPos,
            toPos,
            elapsed: 0,
            duration: popDur,
          });
        }
      }
    }
  }

  syncSnapshot(
    snapshot: ClusterSnapshot,
    podPositions: ReadonlyMap<Id, THREE.Vector3>,
  ): void {
    const isFirst = this.lastSimSeconds < 0;
    const isRewind = !isFirst && snapshot.simSeconds + 0.001 < this.lastSimSeconds;
    this.lastSimSeconds = snapshot.simSeconds;

    if (isRewind) {
      this.reset();
      this.lastSimSeconds = snapshot.simSeconds;
    }

    if (!hasCapacityData(snapshot)) {
      return;
    }

    const durations = computeVisualDurations(this.playbackSpeed);

    // Track unjoined spare servers and join -> NotReady -> Ready flashes
    for (const node of snapshot.nodes) {
      const joined = node.joined !== false;
      const isReady = joined && node.lifecycle === "ready" && node.readyCondition !== "False";

      if (!joined) {
        this.trackedSpareServers.add(node.id);
      }
      const prevJoined = this.lastJoinedByNode.get(node.id);
      const prevReady = this.lastReadyByNode.get(node.id);

      if (!isFirst && !isRewind) {
        if (prevJoined === false && joined) {
          const dur = Math.max(0.9, durations.readyFlashSeconds * 1.4);
          this.joinFlashUntil.set(node.id, { until: this.realTime + dur, duration: dur });
        } else if (this.trackedSpareServers.has(node.id) && prevReady === false && isReady) {
          const dur = Math.max(1.1, durations.readyFlashSeconds * 1.6);
          this.joinFlashUntil.set(node.id, { until: this.realTime + dur, duration: dur });
        }
      }

      this.lastJoinedByNode.set(node.id, joined);
      this.lastReadyByNode.set(node.id, isReady);
    }

    // Track pod positions, metadata, OOM crash increments, and backoff windows
    const wlById = new Map(snapshot.workloads.map((w) => [w.id, w]));
    const activeCrashedIds = new Set<Id>();

    for (const pod of snapshot.pods) {
      const pos = podPositions.get(pod.id);
      if (pos) {
        this.lastPodPosById.set(pod.id, pos.clone());
      }
      const wl = wlById.get(pod.workloadId);
      const colorHex =
        WORKLOAD_PALETTE[(wl?.colorIndex ?? 0) % WORKLOAD_PALETTE.length]!;
      this.lastPodMetaById.set(pod.id, {
        workloadId: pod.workloadId,
        workloadName: wl?.name ?? pod.workloadId,
        colorHex,
        nodeId: pod.nodeId,
      });

      if (pod.phase === "crashed") {
        activeCrashedIds.add(pod.id);
        const cc = pod.crashCount ?? 1;
        const prevCc = this.lastCrashCountByPod.get(pod.id);
        if (!isFirst && !isRewind && (prevCc === undefined || cc > prevCc)) {
          const flashDur = Math.max(0.85, durations.drainPulseSeconds * 1.15);
          this.oomFlashUntil.set(pod.id, {
            until: this.realTime + flashDur,
            duration: flashDur,
          });
        }
        this.lastCrashCountByPod.set(pod.id, cc);

        if (pod.restartAtSimSeconds !== undefined) {
          const existing = this.backoffWindowByPod.get(pod.id);
          if (!existing || Math.abs(existing.restartAt - pod.restartAtSimSeconds) > 0.5) {
            this.backoffWindowByPod.set(pod.id, {
              startedAt: snapshot.simSeconds,
              restartAt: pod.restartAtSimSeconds,
            });
          }
        }
      } else {
        this.lastCrashCountByPod.delete(pod.id);
      }
    }

    for (const podId of [...this.backoffWindowByPod.keys()]) {
      if (!activeCrashedIds.has(podId)) {
        this.backoffWindowByPod.delete(podId);
      }
    }
  }

  step(dtReal: number): {
    preemptedFadeOuts: ActivePreemptedFadeOut[];
    evictedPopOuts: ActiveEvictedPopOut[];
  } {
    const dt = clamp(Number.isFinite(dtReal) ? dtReal : 0, 0, 0.1);
    this.realTime += dt;

    const preemptedFadeOuts: ActivePreemptedFadeOut[] = [];
    for (const [podId, entry] of [...this.preemptedEntries]) {
      entry.elapsed += dt;
      const progress = clamp(entry.elapsed / Math.max(0.1, entry.duration), 0, 1);
      if (progress >= 1) {
        this.preemptedEntries.delete(podId);
        continue;
      }
      const eased = easeInOutCubic(progress);
      const pos = entry.originPos
        .clone()
        .add(new THREE.Vector3(0, 0.22 * eased, 0.26 * eased));
      const labelPos = entry.originPos
        .clone()
        .add(new THREE.Vector3(0, 0.26 + 0.24 * eased, 0.30));
      const scale = Math.max(0.25, 1 - 0.55 * eased);
      const opacity = clamp(1 - Math.max(0, (progress - 0.12) / 0.88), 0, 1);
      preemptedFadeOuts.push({
        podId: entry.podId,
        workloadId: entry.workloadId,
        workloadName: entry.workloadName,
        colorHex: entry.colorHex,
        position: pos,
        labelPosition: labelPos,
        scale,
        opacity,
        progress,
      });
    }

    const evictedPopOuts: ActiveEvictedPopOut[] = [];
    for (const [podId, entry] of [...this.evictedPopOuts]) {
      entry.elapsed += dt;
      const progress = clamp(entry.elapsed / Math.max(0.08, entry.duration), 0, 1);
      if (progress >= 1) {
        this.evictedPopOuts.delete(podId);
        continue;
      }
      const eased = easeInOutCubic(progress);
      const pos = new THREE.Vector3().lerpVectors(entry.fromPos, entry.toPos, eased);
      const arc = Math.sin(progress * Math.PI);
      pos.z += arc * 0.24;
      pos.y += arc * 0.14;
      evictedPopOuts.push({
        podId: entry.podId,
        nodeId: entry.nodeId,
        position: pos,
        scale: 0.92 - 0.14 * eased,
        progress,
      });
    }

    return { preemptedFadeOuts, evictedPopOuts };
  }
}
