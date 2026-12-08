import type {
  FailedPodInfo,
  Id,
  NodeState,
  QosClass,
  WorkloadState,
} from "../../../core/contracts";
import { compareGoStrings, formatMemoryKi, formatMemoryQuantity } from "./formatters";
import { TAINT_MEMORY_PRESSURE_NO_SCHEDULE } from "./scheduler";
import type { CapacityPod, NodeMemoryPressureTracker } from "./types";

/**
 * QoS classification, OOM score calculation, OOM kill + CrashLoopBackOff restart back-off,
 * and kubelet node-pressure eviction (memory.available < 100Mi).
 *
 * Strictly grounded in docs/kubernetes-capacity-facts.md §4 and §5:
 * - Guaranteed: CPU & memory requests and limits all set, each limit === request.
 * - BestEffort: no CPU or memory request or limit set.
 * - Burstable: everything else.
 * - OOM back-off: 10s, 20s, 40s, 80s, 160s, capped at 300s.
 * - Node-pressure eviction ranking: (1) usage > request first, (2) Pod priority ascending,
 *   (3) usage relative to request (usage - request) descending. NEVER QoS class directly!
 * - Eviction message verbatim from kubelet `pkg/kubelet/eviction/helpers.go`.
 * - Condition stays True for 5 min (300s) after pressure ends (`eviction-pressure-transition-period`).
 */

/** Computes Kubernetes Pod QoS class from container requests & limits (facts §4). */
export function deriveQosClass(spec: {
  cpuRequest: number;
  memoryRequestGiB: number;
  cpuLimit?: number;
  memoryLimitGiB?: number;
}): QosClass {
  const hasCpuReq = spec.cpuRequest > 0;
  const hasMemReq = spec.memoryRequestGiB > 0;
  const hasCpuLim = spec.cpuLimit !== undefined && spec.cpuLimit > 0;
  const hasMemLim = spec.memoryLimitGiB !== undefined && spec.memoryLimitGiB > 0;

  if (!hasCpuReq && !hasMemReq && !hasCpuLim && !hasMemLim) {
    return "BestEffort";
  }

  if (
    hasCpuReq &&
    hasMemReq &&
    hasCpuLim &&
    hasMemLim &&
    Math.abs(spec.cpuLimit! - spec.cpuRequest) < 1e-9 &&
    Math.abs(spec.memoryLimitGiB! - spec.memoryRequestGiB) < 1e-9
  ) {
    return "Guaranteed";
  }

  return "Burstable";
}

/**
 * Computes kubelet `oom_score_adj` (facts §4, `pkg/kubelet/qos/policy.go`):
 * - Guaranteed or `system-node-critical`: -997
 * - BestEffort: 1000
 * - Burstable: min(max(2, floor(1000 - (1000 * memReqGiB) / machineMemGiB)), 999)
 */
export function computeOomScoreAdj(params: {
  qosClass: QosClass;
  memoryRequestGiB: number;
  nodeCapacityMemoryGiB: number;
  priorityClassName?: string;
}): number {
  if (params.qosClass === "Guaranteed" || params.priorityClassName === "system-node-critical") {
    return -997;
  }
  if (params.qosClass === "BestEffort") {
    return 1000;
  }
  const raw = Math.floor(
    1000 - (1000 * params.memoryRequestGiB) / Math.max(0.001, params.nodeCapacityMemoryGiB),
  );
  return Math.min(Math.max(2, raw), 999);
}

/**
 * Computes kubelet crash restart back-off (facts §4: starts at 10s, doubles, capped at 300s).
 * crashCount = 1 -> 10s, 2 -> 20s, 3 -> 40s, 4 -> 80s, 5 -> 160s, 6+ -> 300s.
 */
export function computeOomBackoffSeconds(
  crashCount: number,
  initialSeconds = 10,
  maxSeconds = 300,
): number {
  const n = Math.max(1, Math.floor(crashCount));
  return Math.min(maxSeconds, initialSeconds * Math.pow(2, n - 1));
}

export interface EvictionCandidate {
  pod: CapacityPod;
  usedMemoryGiB: number;
  memoryRequestGiB: number;
  priority: number;
}

/**
 * Ranks pods on a node for kubelet memory-pressure eviction (facts §5):
 * 1. Pods whose usage exceeds their memory request ALWAYS rank before pods at or below request.
 * 2. Lower Pod priority ranks before higher Pod priority.
 * 3. Larger excess over request (`used - request`) ranks first.
 *
 * Crucially, this NEVER inspects `qosClass` directly — QoS predicts the result only because
 * BestEffort has request=0 (always over request) and Guaranteed has usage <= limit === request
 * (never over request).
 */
export function rankPodsForMemoryEviction(
  candidates: readonly EvictionCandidate[],
): EvictionCandidate[] {
  return [...candidates].sort((a, b) => {
    const aExceeds = a.usedMemoryGiB > a.memoryRequestGiB + 1e-9 ? 0 : 1;
    const bExceeds = b.usedMemoryGiB > b.memoryRequestGiB + 1e-9 ? 0 : 1;
    if (aExceeds !== bExceeds) return aExceeds - bExceeds;

    if (a.priority !== b.priority) return a.priority - b.priority;

    const aExcess = a.usedMemoryGiB - a.memoryRequestGiB;
    const bExcess = b.usedMemoryGiB - b.memoryRequestGiB;
    if (Math.abs(aExcess - bExcess) > 1e-9) return bExcess - aExcess;

    return compareGoStrings(a.pod.id, b.pod.id);
  });
}

/**
 * Builds the exact kubelet memory-pressure eviction message (facts §5, `pkg/kubelet/eviction/helpers.go`):
 * `The node was low on resource: memory. Threshold quantity: 100Mi, available: <avail>. Container <name> was using <usage>, request is <request>, has larger consumption of memory. `
 */
export function formatKubeletMemoryEvictionMessage(params: {
  availableGiB: number;
  containerName: string;
  usedMemoryGiB: number;
  memoryRequestGiB: number;
}): string {
  const availStr = formatMemoryKi(Math.max(0, params.availableGiB));
  const base = `The node was low on resource: memory. Threshold quantity: 100Mi, available: ${availStr}. `;
  if (params.usedMemoryGiB <= params.memoryRequestGiB + 1e-9) {
    return base;
  }
  const usageStr = formatMemoryKi(Math.max(0, params.usedMemoryGiB));
  const reqStr =
    params.memoryRequestGiB <= 1e-9 ? "0" : formatMemoryQuantity(params.memoryRequestGiB);
  return (
    base +
    `Container ${params.containerName} was using ${usageStr}, request is ${reqStr}, has larger consumption of memory. `
  );
}

export interface MemoryPressureHousekeepingResult {
  /** Nodes that newly transitioned to MemoryPressure=True this pass. */
  pressureEnteredNodeIds: Id[];
  /** Nodes whose MemoryPressure condition cleared after the 5m transition period. */
  pressureClearedNodeIds: Id[];
  /** Pods evicted on this 10s housekeeping pass (at most 1 per pressured node). */
  evicted: {
    pod: CapacityPod;
    nodeId: Id;
    failedPodInfo: FailedPodInfo;
  }[];
}

/**
 * Runs one kubelet 10s housekeeping pass across all joined nodes:
 * - If `memory.available < 100Mi`: sets `MemoryPressure` condition + `memory-pressure:NoSchedule` taint,
 *   and evicts ONE Pod (highest eviction rank among non-DaemonSet pods).
 * - If `memory.available >= 100Mi` continuously for `transitionPeriodSeconds` (300s): clears condition & taint.
 */
export function runMemoryPressureHousekeeping(params: {
  simSeconds: number;
  nodes: readonly NodeState[];
  pods: readonly CapacityPod[];
  workloadsById: ReadonlyMap<Id, WorkloadState>;
  daemonSetWorkloadIds: ReadonlySet<Id>;
  trackers: Map<Id, NodeMemoryPressureTracker>;
  thresholdGiB: number;
  transitionPeriodSeconds: number;
  getPodMemoryUseGiB: (pod: CapacityPod) => number;
}): MemoryPressureHousekeepingResult {
  const {
    simSeconds,
    nodes,
    pods,
    workloadsById,
    daemonSetWorkloadIds,
    trackers,
    thresholdGiB,
    transitionPeriodSeconds,
    getPodMemoryUseGiB,
  } = params;

  const pressureEnteredNodeIds: Id[] = [];
  const pressureClearedNodeIds: Id[] = [];
  const evicted: MemoryPressureHousekeepingResult["evicted"] = [];

  for (const node of nodes) {
    if (node.joined === false || node.lifecycle === "failed" || node.lifecycle === "rebooting") {
      continue;
    }
    const capMem = node.capacityMemoryGiB ?? 128;
    const usedMem = node.usedMemoryGiB ?? 0;
    const availableGiB = Math.max(0, capMem - usedMem);

    let tracker = trackers.get(node.id);
    if (!tracker) {
      tracker = {};
      trackers.set(node.id, tracker);
    }

    const currentlyPressured = node.pressure?.includes("MemoryPressure") ?? false;

    if (availableGiB < thresholdGiB) {
      tracker.lastPressureAtSimSeconds = simSeconds;

      if (!currentlyPressured) {
        node.pressure = [...(node.pressure ?? []), "MemoryPressure"];
        const taints = new Set(node.taints ?? []);
        taints.add(TAINT_MEMORY_PRESSURE_NO_SCHEDULE);
        node.taints = Array.from(taints);
        tracker.lastTransitionAtSimSeconds = simSeconds;
        tracker.events = [
          ...(tracker.events ?? []),
          {
            type: "Warning",
            reason: "EvictionThresholdMet",
            atSimSeconds: simSeconds,
            from: "kubelet",
            message: "Attempting to reclaim memory",
          },
        ];
        pressureEnteredNodeIds.push(node.id);
      }

      // Rank non-DaemonSet pods on this node and evict the single top candidate.
      const candidates: EvictionCandidate[] = [];
      for (const p of pods) {
        if (p.nodeId !== node.id || p.phase === "terminating" || p.phase === "pending") continue;
        if (daemonSetWorkloadIds.has(p.workloadId)) continue;
        const w = workloadsById.get(p.workloadId);
        candidates.push({
          pod: p,
          usedMemoryGiB: getPodMemoryUseGiB(p),
          memoryRequestGiB: p.memoryRequestGiB,
          priority: w?.resources?.priority ?? 0,
        });
      }

      const ranked = rankPodsForMemoryEviction(candidates);
      const victim = ranked[0];
      if (victim) {
        const w = workloadsById.get(victim.pod.workloadId);
        const ns = w?.resources?.namespace ?? "default";
        const message = formatKubeletMemoryEvictionMessage({
          availableGiB,
          containerName: victim.pod.containerName,
          usedMemoryGiB: victim.usedMemoryGiB,
          memoryRequestGiB: victim.memoryRequestGiB,
        });
        evicted.push({
          pod: victim.pod,
          nodeId: node.id,
          failedPodInfo: {
            id: victim.pod.id,
            name: victim.pod.id,
            namespace: ns,
            workloadId: victim.pod.workloadId,
            nodeId: node.id,
            reason: "Evicted",
            message,
            atSimSeconds: simSeconds,
          },
        });
      }
    } else if (currentlyPressured) {
      const lastPressure = tracker.lastPressureAtSimSeconds ?? simSeconds;
      if (simSeconds - lastPressure >= transitionPeriodSeconds - 1e-6) {
        node.pressure = (node.pressure ?? []).filter((c) => c !== "MemoryPressure");
        if (node.pressure.length === 0) {
          delete node.pressure;
        }
        if (node.taints) {
          node.taints = node.taints.filter((t) => t !== TAINT_MEMORY_PRESSURE_NO_SCHEDULE);
        }
        tracker.lastTransitionAtSimSeconds = simSeconds;
        pressureClearedNodeIds.push(node.id);
      }
    }
  }

  return { pressureEnteredNodeIds, pressureClearedNodeIds, evicted };
}
