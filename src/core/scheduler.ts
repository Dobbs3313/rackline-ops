import type { Id, MachineRole, NodeState, SimEvent, WorkloadState } from "./contracts";
import {
  type CoreCluster,
  type ExtraResourceReservations,
  type InternalPod,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
} from "./cluster";
import type { SeededRng } from "./rng";

export interface PodTimingConfig {
  terminatingSeconds: number;
  startingSeconds: number;
}

export const DEFAULT_POD_TIMING: PodTimingConfig = {
  terminatingSeconds: 10,
  startingSeconds: 15,
};

export interface EvictionCheckResult {
  allowed: boolean;
  reason?: string;
}

export interface DrainBlockedItem {
  podId: Id;
  workloadId: Id;
  reason: string;
}

export interface DrainAttemptResult {
  complete: boolean;
  evictedPodIds: Id[];
  blocked: DrainBlockedItem[];
  terminatingCount: number;
}

/** Checks whether evicting `pod` satisfies its workload's disruption rule. */
export function canEvictPod(
  pod: Pick<InternalPod, "phase" | "workloadId">,
  workload: WorkloadState,
  allPods: readonly InternalPod[],
): EvictionCheckResult {
  const rule = workload.disruption;
  if (!rule) return { allowed: true };

  let healthy = 0;
  for (const p of allPods) {
    if (p.workloadId === workload.id && p.phase === "running") {
      healthy++;
    }
  }

  const afterEvict = pod.phase === "running" ? healthy - 1 : healthy;

  if (rule.kind === "minAvailable") {
    if (afterEvict >= rule.value) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `${workload.name} requires at least ${rule.value} available replica(s) (currently ${healthy} running)`,
    };
  }

  const desiredHealthy = Math.max(0, workload.replicas - rule.value);
  if (afterEvict >= desiredHealthy) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `${workload.name} allows at most ${rule.value} unavailable replica(s) (${healthy}/${workload.replicas} running)`,
  };
}

export interface NodeSelectionOptions {
  /** Restrict placement to specific roles (e.g. only "worker" for Diego cells). */
  allowedRoles?: ReadonlySet<MachineRole>;
  /** Restrict placement to specific nodes (e.g. GPU-equipped workers). */
  allowedNodeIds?: ReadonlySet<Id>;
  /** Exclude specific nodes (e.g. source node during live migration). */
  excludeNodeIds?: ReadonlySet<Id>;
}

function hasMemoryHeadroom(node: NodeState, workload: WorkloadState): boolean {
  if (node.capacityMemoryGiB === undefined || workload.memoryPerReplicaGiB === undefined) {
    return true;
  }
  const used = node.allocatedMemoryGiB ?? 0;
  return node.capacityMemoryGiB - used >= workload.memoryPerReplicaGiB;
}

/**
 * Selects the best schedulable node for one replica of `workload`:
 * 1. Respects schedulability, ready lifecycle, non-control-plane role, positive capacity, and CPU + memory headroom.
 * 2. Strictly prefers nodes without the soft update taint (`preferNoScheduleNodeIds`).
 * 3. Prefers spreading replicas across distinct nodes and distinct zones/racks.
 * 4. Balances capacity utilization evenly (least loaded).
 */
export function selectBestNode(
  workload: WorkloadState,
  cluster: CoreCluster,
  rng?: SeededRng,
  options?: NodeSelectionOptions,
): NodeState | undefined {
  const candidates = cluster.nodes.filter(
    (n) =>
      n.schedulable &&
      n.lifecycle === "ready" &&
      n.role !== "control-plane" &&
      (!options?.allowedRoles || options.allowedRoles.has(n.role)) &&
      (!options?.allowedNodeIds || options.allowedNodeIds.has(n.id)) &&
      (!options?.excludeNodeIds || !options.excludeNodeIds.has(n.id)) &&
      n.capacityCpu > 0 &&
      n.capacityCpu - n.allocatedCpu >= workload.cpuPerReplica &&
      hasMemoryHeadroom(n, workload),
  );
  if (candidates.length === 0) return undefined;

  const nodeZoneById = new Map<Id, Id>();
  for (const n of cluster.nodes) {
    const zoneOrRack = n.zone ?? cluster.nodeRackById.get(n.id);
    if (zoneOrRack) {
      nodeZoneById.set(n.id, zoneOrRack);
    }
  }

  const sameWorkloadOnNode = new Map<Id, number>();
  const sameWorkloadInZone = new Map<Id, number>();
  for (const p of cluster.pods) {
    if (p.workloadId !== workload.id || p.nodeId === null || p.phase === "terminating") continue;
    sameWorkloadOnNode.set(p.nodeId, (sameWorkloadOnNode.get(p.nodeId) ?? 0) + 1);
    const zone = nodeZoneById.get(p.nodeId);
    if (zone) {
      sameWorkloadInZone.set(zone, (sameWorkloadInZone.get(zone) ?? 0) + 1);
    }
  }

  const tieJitter = new Map<Id, number>();
  if (rng) {
    for (const c of candidates) {
      tieJitter.set(c.id, rng.next());
    }
  }

  const useMemoryUtil = workload.memoryPerReplicaGiB !== undefined;

  candidates.sort((a, b) => {
    const aTaint = cluster.preferNoScheduleNodeIds.has(a.id) ? 1 : 0;
    const bTaint = cluster.preferNoScheduleNodeIds.has(b.id) ? 1 : 0;
    if (aTaint !== bTaint) return aTaint - bTaint;

    const aNodeCount = sameWorkloadOnNode.get(a.id) ?? 0;
    const bNodeCount = sameWorkloadOnNode.get(b.id) ?? 0;
    if (aNodeCount !== bNodeCount) return aNodeCount - bNodeCount;

    const aZone = nodeZoneById.get(a.id);
    const bZone = nodeZoneById.get(b.id);
    const aZoneCount = aZone ? (sameWorkloadInZone.get(aZone) ?? 0) : 0;
    const bZoneCount = bZone ? (sameWorkloadInZone.get(bZone) ?? 0) : 0;
    if (aZoneCount !== bZoneCount) return aZoneCount - bZoneCount;

    const aCpuUtil = a.allocatedCpu / Math.max(1, a.capacityCpu);
    const bCpuUtil = b.allocatedCpu / Math.max(1, b.capacityCpu);
    const aUtil =
      useMemoryUtil && a.capacityMemoryGiB !== undefined && a.capacityMemoryGiB > 0
        ? Math.max(aCpuUtil, (a.allocatedMemoryGiB ?? 0) / a.capacityMemoryGiB)
        : aCpuUtil;
    const bUtil =
      useMemoryUtil && b.capacityMemoryGiB !== undefined && b.capacityMemoryGiB > 0
        ? Math.max(bCpuUtil, (b.allocatedMemoryGiB ?? 0) / b.capacityMemoryGiB)
        : bCpuUtil;
    if (Math.abs(aUtil - bUtil) > 1e-6) return aUtil - bUtil;

    return (tieJitter.get(a.id) ?? 0) - (tieJitter.get(b.id) ?? 0);
  });

  return candidates[0];
}

/** Places all initial replicas from `cluster.workloads` onto ready worker nodes. */
export function placeInitialPods(
  cluster: CoreCluster,
  pinnedWorkloadToNode: Readonly<Record<Id, Id>> = {},
  rng?: SeededRng,
  allowedNodesByWorkload?: Readonly<Record<Id, ReadonlySet<Id>>>,
): void {
  cluster.pods = [];
  const nextCounter = new Map<Id, number>();

  const placeOne = (workload: WorkloadState, forcedNodeId?: Id): void => {
    const idx = nextCounter.get(workload.id) ?? 0;
    nextCounter.set(workload.id, idx + 1);
    const podId = `${workload.id}-${idx}`;
    const allowedNodeIds = allowedNodesByWorkload?.[workload.id];

    let target: NodeState | undefined;
    if (forcedNodeId) {
      const candidate = cluster.nodes.find(
        (n) =>
          n.id === forcedNodeId &&
          n.schedulable &&
          n.lifecycle === "ready" &&
          n.role !== "control-plane" &&
          (!allowedNodeIds || allowedNodeIds.has(n.id)) &&
          n.capacityCpu - n.allocatedCpu >= workload.cpuPerReplica &&
          hasMemoryHeadroom(n, workload),
      );
      target = candidate;
    }
    if (!target) {
      target = selectBestNode(
        workload,
        cluster,
        rng,
        allowedNodeIds ? { allowedNodeIds } : undefined,
      );
    }

    cluster.pods.push({
      id: podId,
      workloadId: workload.id,
      nodeId: target ? target.id : null,
      phase: target ? "running" : "pending",
      remainingSeconds: 0,
    });
    recomputeNodeAllocations(cluster);
  };

  // Place pinned workloads first so they reliably land on their designated node.
  for (const w of cluster.workloads) {
    const pinnedNode = pinnedWorkloadToNode[w.id];
    if (!pinnedNode) continue;
    for (let i = 0; i < w.replicas; i++) {
      placeOne(w, i === 0 ? pinnedNode : undefined);
    }
  }

  for (const w of cluster.workloads) {
    if (pinnedWorkloadToNode[w.id]) continue;
    for (let i = 0; i < w.replicas; i++) {
      placeOne(w);
    }
  }

  recomputeWorkloadAvailability(cluster);
}

export interface EvictDrainOptions {
  /** Workload IDs to ignore during drain (e.g. DaemonSet pods with --ignore-daemonsets). */
  skipWorkloadIds?: ReadonlySet<Id>;
  /** Bypass disruption rules (e.g. --disable-eviction deletes pods without eviction checks). */
  disableEviction?: boolean;
}

/**
 * Attempts to evict pods on a draining node while honoring disruption rules.
 * Pods already terminating continue winding down via `stepPods`.
 */
export function evictDrainablePods(
  nodeId: Id,
  at: number,
  cluster: CoreCluster,
  timing: PodTimingConfig,
  events: SimEvent[],
  options?: EvictDrainOptions,
): DrainAttemptResult {
  const workloadById = new Map(cluster.workloads.map((w) => [w.id, w]));
  const podsOnNode = cluster.pods.filter(
    (p) => p.nodeId === nodeId && !options?.skipWorkloadIds?.has(p.workloadId),
  );

  if (podsOnNode.length === 0) {
    return { complete: true, evictedPodIds: [], blocked: [], terminatingCount: 0 };
  }

  const evictedPodIds: Id[] = [];
  const blocked: DrainBlockedItem[] = [];
  let terminatingCount = 0;

  for (const pod of podsOnNode) {
    if (pod.phase === "terminating") {
      terminatingCount++;
      continue;
    }

    const workload = workloadById.get(pod.workloadId);
    if (!workload) continue;

    const check = options?.disableEviction
      ? { allowed: true }
      : canEvictPod(pod, workload, cluster.pods);
    if (check.allowed) {
      pod.phase = "terminating";
      pod.remainingSeconds = timing.terminatingSeconds;
      pod.originNodeId = nodeId;
      terminatingCount++;
      evictedPodIds.push(pod.id);
      events.push({ type: "pod-evicted", at, podId: pod.id, fromNodeId: nodeId });
      // Update availableReplicas immediately so subsequent evictions see the reduced healthy count.
      recomputeWorkloadAvailability(cluster);
    } else {
      blocked.push({
        podId: pod.id,
        workloadId: workload.id,
        reason: check.reason ?? `Disruption rule blocked eviction of ${pod.id}`,
      });
    }
  }

  return {
    complete: false,
    evictedPodIds,
    blocked,
    terminatingCount,
  };
}

export interface StepPodsOptions {
  allowedNodesByWorkload?: Readonly<Record<Id, ReadonlySet<Id>>>;
  getStartingSeconds?: (workload: WorkloadState) => number;
  extraReserved?: ExtraResourceReservations;
  skipWorkloadIds?: ReadonlySet<Id>;
}

/**
 * Advances pod terminating/starting timers and schedules pending pods whenever
 * capacity opens up.
 */
export function stepPods(
  dt: number,
  at: number,
  cluster: CoreCluster,
  timing: PodTimingConfig,
  events: SimEvent[],
  rng?: SeededRng,
  options?: StepPodsOptions,
): void {
  const workloadById = new Map(cluster.workloads.map((w) => [w.id, w]));

  // 1. Advance terminating pods -> attempt scheduling or fall back to pending.
  for (const pod of cluster.pods) {
    if (pod.phase !== "terminating") continue;
    if (options?.skipWorkloadIds?.has(pod.workloadId)) continue;
    pod.remainingSeconds -= dt;
    if (pod.remainingSeconds > 0) continue;

    pod.nodeId = null;
    pod.remainingSeconds = 0;
    recomputeNodeAllocations(cluster, options?.extraReserved);

    const workload = workloadById.get(pod.workloadId);
    const allowedNodeIds = workload ? options?.allowedNodesByWorkload?.[workload.id] : undefined;
    const target = workload
      ? selectBestNode(
          workload,
          cluster,
          rng,
          allowedNodeIds ? { allowedNodeIds } : undefined,
        )
      : undefined;
    if (target) {
      pod.nodeId = target.id;
      pod.phase = "starting";
      pod.reason = undefined;
      pod.remainingSeconds =
        (workload && options?.getStartingSeconds?.(workload)) ?? timing.startingSeconds;
      recomputeNodeAllocations(cluster, options?.extraReserved);
      events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: target.id });
    } else {
      pod.phase = "pending";
      events.push({ type: "pod-pending", at, podId: pod.id });
    }
  }

  // 2. Advance starting pods -> running.
  for (const pod of cluster.pods) {
    if (pod.phase !== "starting") continue;
    if (options?.skipWorkloadIds?.has(pod.workloadId)) continue;
    pod.remainingSeconds -= dt;
    if (pod.remainingSeconds <= 0) {
      pod.phase = "running";
      pod.remainingSeconds = 0;
      pod.reason = undefined;
    }
  }

  // 3. Try scheduling any pending pods if capacity became available.
  for (const pod of cluster.pods) {
    if (pod.phase !== "pending") continue;
    if (options?.skipWorkloadIds?.has(pod.workloadId)) continue;
    const workload = workloadById.get(pod.workloadId);
    if (!workload) continue;
    const allowedNodeIds = options?.allowedNodesByWorkload?.[workload.id];
    const target = selectBestNode(
      workload,
      cluster,
      rng,
      allowedNodeIds ? { allowedNodeIds } : undefined,
    );
    if (target) {
      pod.nodeId = target.id;
      pod.phase = "starting";
      pod.reason = undefined;
      pod.remainingSeconds = options?.getStartingSeconds?.(workload) ?? timing.startingSeconds;
      recomputeNodeAllocations(cluster, options?.extraReserved);
      events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: target.id });
    }
  }

  recomputeNodeAllocations(cluster, options?.extraReserved);
  recomputeWorkloadAvailability(cluster);
}

/** Scales a workload up or down cleanly, scheduling new pods or freeing capacity. */
export function scaleWorkload(
  workloadId: Id,
  targetReplicas: number,
  at: number,
  cluster: CoreCluster,
  timing: PodTimingConfig,
  events: SimEvent[],
  rng?: SeededRng,
): void {
  const workload = cluster.workloads.find((w) => w.id === workloadId);
  if (!workload) return;

  const clamped = Math.max(0, Math.floor(targetReplicas));
  workload.replicas = clamped;

  const existing = cluster.pods.filter((p) => p.workloadId === workloadId);
  if (existing.length < clamped) {
    let suffix = existing.length;
    const usedIds = new Set(cluster.pods.map((p) => p.id));
    while (cluster.pods.filter((p) => p.workloadId === workloadId).length < clamped) {
      let podId = `${workloadId}-${suffix}`;
      while (usedIds.has(podId)) {
        suffix++;
        podId = `${workloadId}-${suffix}`;
      }
      usedIds.add(podId);
      suffix++;

      const target = selectBestNode(workload, cluster, rng);
      if (target) {
        cluster.pods.push({
          id: podId,
          workloadId,
          nodeId: target.id,
          phase: "starting",
          remainingSeconds: timing.startingSeconds,
        });
        recomputeNodeAllocations(cluster);
        events.push({ type: "pod-scheduled", at, podId, toNodeId: target.id });
      } else {
        cluster.pods.push({
          id: podId,
          workloadId,
          nodeId: null,
          phase: "pending",
          remainingSeconds: 0,
        });
        events.push({ type: "pod-pending", at, podId });
      }
    }
  } else if (existing.length > clamped) {
    let toRemove = existing.length - clamped;
    const phasePriority: Record<InternalPod["phase"], number> = {
      crashed: 0,
      pending: 0,
      starting: 1,
      terminating: 2,
      evacuating: 3,
      running: 4,
    };
    const sorted = [...existing].sort((a, b) => phasePriority[a.phase] - phasePriority[b.phase]);
    const removeIds = new Set<Id>();
    for (const p of sorted) {
      if (toRemove <= 0) break;
      removeIds.add(p.id);
      toRemove--;
    }
    cluster.pods = cluster.pods.filter((p) => !removeIds.has(p.id));
    recomputeNodeAllocations(cluster);
    // Scaling down may have freed capacity for pending pods of other workloads.
    stepPods(0, at, cluster, timing, events, rng);
  }

  recomputeWorkloadAvailability(cluster);
}
