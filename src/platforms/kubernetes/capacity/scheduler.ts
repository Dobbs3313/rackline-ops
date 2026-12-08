import type { Id, NodeState, PriorityClassInfo, WorkloadState } from "../../../core/contracts";
import { canEvictPod } from "../../../core/scheduler";
import { compareGoStrings } from "./formatters";
import type { CapacityPod, SchedulerFitDetail } from "./types";

/**
 * Kubernetes v1.37.3 request-based scheduler, taint/cordon checker, priority queue,
 * preemption planner, and exact FitError (`FailedScheduling`) builder.
 *
 * Strictly grounded in docs/kubernetes-capacity-facts.md §1 and §6:
 * - Evaluates ONLY CPU & memory requests against node allocatable (NEVER actual usage).
 * - Unjoined servers (`node.joined === false`) are excluded from scheduling and node counts.
 * - `node(s) had untolerated taint(s)` (v1.37.3 omits the taint key).
 * - Failure histogram entries `"<count> <reason>"` sorted with Go's `sort.Strings` (ASCII).
 * - Preemption suffix built with the same `0/<N> nodes are available: ...` sorted format.
 */

const EPSILON = 1e-9;

export const TAINT_CONTROL_PLANE_NO_SCHEDULE = "node-role.kubernetes.io/control-plane:NoSchedule";
export const TAINT_MEMORY_PRESSURE_NO_SCHEDULE = "node.kubernetes.io/memory-pressure:NoSchedule";
export const TAINT_NOT_READY_NO_SCHEDULE = "node.kubernetes.io/not-ready:NoSchedule";

export const REASON_INSUFFICIENT_CPU = "Insufficient cpu";
export const REASON_INSUFFICIENT_MEMORY = "Insufficient memory";
export const REASON_TOO_MANY_PODS = "Too many pods";
export const REASON_UNTOLERATED_TAINTS = "node(s) had untolerated taint(s)";
export const REASON_UNSCHEDULABLE = "node(s) were unschedulable";
export const REASON_PREEMPTION_NOT_HELPFUL = "Preemption is not helpful for scheduling";
export const REASON_NO_PREEMPTION_VICTIMS = "No preemption victims found for incoming pod";

/** Recomputes `allocatedCpu` and `allocatedMemoryGiB` on every node strictly from Pod *requests*. */
export function recomputeCapacityAllocations(
  nodes: readonly NodeState[],
  pods: readonly CapacityPod[],
): void {
  const cpuByNode = new Map<Id, number>();
  const memByNode = new Map<Id, number>();

  for (const pod of pods) {
    if (pod.nodeId === null || pod.phase === "pending") continue;
    cpuByNode.set(pod.nodeId, (cpuByNode.get(pod.nodeId) ?? 0) + pod.cpuRequest);
    memByNode.set(pod.nodeId, (memByNode.get(pod.nodeId) ?? 0) + pod.memoryRequestGiB);
  }

  for (const node of nodes) {
    node.allocatedCpu = Number((cpuByNode.get(node.id) ?? 0).toFixed(4));
    if (node.capacityMemoryGiB !== undefined) {
      node.allocatedMemoryGiB = Number((memByNode.get(node.id) ?? 0).toFixed(4));
    }
  }
}

/** Checks whether a node has any `:NoSchedule` taint not tolerated by a regular workload Pod. */
export function nodeHasUntoleratedTaint(node: NodeState, isDaemonSet = false): boolean {
  if (isDaemonSet) return false;
  const taints = node.taints ?? [];
  return taints.some((t) => t.endsWith(":NoSchedule") || t.endsWith(":NoExecute"));
}

/** Checks whether a node is unschedulable (cordoned, draining, rebooting/off, failed, or marked !schedulable without a taint). */
export function isNodeCordoned(node: NodeState, isDaemonSet = false): boolean {
  if (
    node.lifecycle === "cordoned" ||
    node.lifecycle === "draining" ||
    node.lifecycle === "rebooting" ||
    node.lifecycle === "post" ||
    node.lifecycle === "failed" ||
    node.power === "off" ||
    node.power === "faulted"
  ) {
    return true;
  }
  return !node.schedulable && !nodeHasUntoleratedTaint(node, isDaemonSet);
}

/**
 * Formats a `0/<N> nodes are available: <sorted histogram>.` string using Go's `sort.Strings`
 * (ASCII lexicographical order over `"<count> <reason>"`).
 */
export function formatFitHistogram(
  totalJoinedNodes: number,
  reasonCounts: ReadonlyMap<string, number>,
): string {
  const entries: string[] = [];
  for (const [reason, count] of reasonCounts.entries()) {
    if (count > 0) {
      entries.push(`${count} ${reason}`);
    }
  }
  entries.sort(compareGoStrings);
  return `0/${totalJoinedNodes} nodes are available: ${entries.join(", ")}.`;
}

/**
 * Evaluates a single pending Pod against all joined nodes, returning either:
 * - the best fitting node (most balanced requested headroom + spread across nodes), OR
 * - a preemption plan (if higher priority & lower-priority victims exist & preemptionPolicy !== "Never"), OR
 * - the exact v1.37.3 `FailedScheduling` message (with preemption suffix).
 */
export function evaluatePodScheduling(params: {
  pod: CapacityPod;
  workload: WorkloadState;
  nodes: readonly NodeState[];
  pods: readonly CapacityPod[];
  workloadsById: ReadonlyMap<Id, WorkloadState>;
  priorityClasses: readonly PriorityClassInfo[];
  daemonSetWorkloadIds: ReadonlySet<Id>;
}): SchedulerFitDetail {
  const { pod, workload, nodes, pods, workloadsById, priorityClasses, daemonSetWorkloadIds } =
    params;
  const joinedNodes = nodes.filter((n) => n.joined !== false);
  const totalJoined = joinedNodes.length;
  const isDs = daemonSetWorkloadIds.has(workload.id);

  const fitNodes: NodeState[] = [];
  const failureCounts = new Map<string, number>();
  const nodeFailureKinds = new Map<Id, Set<string>>();

  const addFailure = (nodeId: Id, reason: string): void => {
    failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + 1);
    let set = nodeFailureKinds.get(nodeId);
    if (!set) {
      set = new Set();
      nodeFailureKinds.set(nodeId, set);
    }
    set.add(reason);
  };

  for (const node of joinedNodes) {
    let failed = false;

    if (isNodeCordoned(node, isDs)) {
      addFailure(node.id, REASON_UNSCHEDULABLE);
      failed = true;
    }

    if (nodeHasUntoleratedTaint(node, isDs)) {
      addFailure(node.id, REASON_UNTOLERATED_TAINTS);
      failed = true;
    }

    // Only check resource fit if node passed taint/cordon, matching kube-scheduler filter short-circuit
    // when a node is tainted/cordoned (facts §1 example: 3 control-plane nodes count ONLY under
    // untolerated taint, not Insufficient cpu; a worker short of both CPU and memory counts in both).
    if (!failed) {
      const freeCpu = node.capacityCpu - node.allocatedCpu;
      const freeMem = (node.capacityMemoryGiB ?? Infinity) - (node.allocatedMemoryGiB ?? 0);

      if (freeCpu + EPSILON < pod.cpuRequest) {
        addFailure(node.id, REASON_INSUFFICIENT_CPU);
        failed = true;
      }
      if (freeMem + EPSILON < pod.memoryRequestGiB) {
        addFailure(node.id, REASON_INSUFFICIENT_MEMORY);
        failed = true;
      }
    }

    if (!failed) {
      fitNodes.push(node);
    }
  }

  if (fitNodes.length > 0) {
    // Score fitting nodes: prefer spreading same workload across distinct nodes, then least requested CPU fraction.
    const sameWorkloadOnNode = new Map<Id, number>();
    for (const p of pods) {
      if (p.workloadId === pod.workloadId && p.nodeId !== null && p.phase !== "terminating") {
        sameWorkloadOnNode.set(p.nodeId, (sameWorkloadOnNode.get(p.nodeId) ?? 0) + 1);
      }
    }

    // Prefer worker nodes over untainted control-plane nodes if both fit? Actually, if someone
    // untainted control-plane nodes as a trap, kube-scheduler scores by LeastAllocated — cp-0..2
    // have lower allocated % (37% vs 95%), so Pods WILL land on cp-0..2 just like real Kubernetes!
    fitNodes.sort((a, b) => {
      const aSame = sameWorkloadOnNode.get(a.id) ?? 0;
      const bSame = sameWorkloadOnNode.get(b.id) ?? 0;
      if (aSame !== bSame) return aSame - bSame;

      const aCpuFrac = a.allocatedCpu / Math.max(1, a.capacityCpu);
      const bCpuFrac = b.allocatedCpu / Math.max(1, b.capacityCpu);
      if (Math.abs(aCpuFrac - bCpuFrac) > 1e-6) return aCpuFrac - bCpuFrac;

      return compareGoStrings(a.id, b.id);
    });

    return { fitNode: fitNodes[0] };
  }

  // No node fits directly — evaluate preemption (PostFilter defaultpreemption, facts §1 & §6).
  const incomingPriority = workload.resources?.priority ?? 0;
  const pcName = workload.resources?.priorityClassName;
  const pc = pcName ? priorityClasses.find((c) => c.name === pcName) : undefined;
  const canPreempt = pc?.preemptionPolicy !== "Never";

  const preemptionFailureCounts = new Map<string, number>();
  let bestPlan: SchedulerFitDetail["preemptionPlan"] | undefined;
  let bestScore: { highestVictimPriority: number; violatesPdb: number; victimCount: number } | undefined;

  if (canPreempt) {
    for (const node of joinedNodes) {
      const reasons = nodeFailureKinds.get(node.id);
      if (
        !reasons ||
        reasons.has(REASON_UNTOLERATED_TAINTS) ||
        reasons.has(REASON_UNSCHEDULABLE)
      ) {
        preemptionFailureCounts.set(
          REASON_PREEMPTION_NOT_HELPFUL,
          (preemptionFailureCounts.get(REASON_PREEMPTION_NOT_HELPFUL) ?? 0) + 1,
        );
        continue;
      }

      // Eligible victims on this node: non-DaemonSet, not already terminating, strictly lower priority.
      const eligible = pods.filter((p) => {
        if (p.nodeId !== node.id || p.phase === "terminating") return false;
        if (daemonSetWorkloadIds.has(p.workloadId)) return false;
        const w = workloadsById.get(p.workloadId);
        const prio = w?.resources?.priority ?? 0;
        return prio < incomingPriority;
      });

      if (eligible.length === 0) {
        preemptionFailureCounts.set(
          REASON_NO_PREEMPTION_VICTIMS,
          (preemptionFailureCounts.get(REASON_NO_PREEMPTION_VICTIMS) ?? 0) + 1,
        );
        continue;
      }

      // Sort victims: lowest priority first; prefer victims that do NOT violate PDB (best effort).
      const annotated = eligible.map((v) => {
        const w = workloadsById.get(v.workloadId);
        const prio = w?.resources?.priority ?? 0;
        const pdbAllowed = w ? canEvictPod(v, w, pods).allowed : true;
        return { pod: v, prio, violatesPdb: pdbAllowed ? 0 : 1 };
      });
      annotated.sort((a, b) => {
        if (a.prio !== b.prio) return a.prio - b.prio;
        if (a.violatesPdb !== b.violatesPdb) return a.violatesPdb - b.violatesPdb;
        return compareGoStrings(a.pod.id, b.pod.id);
      });

      let freeCpu = node.capacityCpu - node.allocatedCpu;
      let freeMem = (node.capacityMemoryGiB ?? Infinity) - (node.allocatedMemoryGiB ?? 0);
      const chosen: CapacityPod[] = [];
      let highestVictimPriority = -Infinity;
      let anyPdbViolation = false;

      for (const item of annotated) {
        if (freeCpu + EPSILON >= pod.cpuRequest && freeMem + EPSILON >= pod.memoryRequestGiB) {
          break;
        }
        chosen.push(item.pod);
        freeCpu += item.pod.cpuRequest;
        freeMem += item.pod.memoryRequestGiB;
        if (item.prio > highestVictimPriority) highestVictimPriority = item.prio;
        if (item.violatesPdb) anyPdbViolation = true;
      }

      if (freeCpu + EPSILON >= pod.cpuRequest && freeMem + EPSILON >= pod.memoryRequestGiB) {
        const candidateScore = {
          highestVictimPriority,
          violatesPdb: anyPdbViolation ? 1 : 0,
          victimCount: chosen.length,
        };
        if (
          !bestScore ||
          candidateScore.highestVictimPriority < bestScore.highestVictimPriority ||
          (candidateScore.highestVictimPriority === bestScore.highestVictimPriority &&
            candidateScore.violatesPdb < bestScore.violatesPdb) ||
          (candidateScore.highestVictimPriority === bestScore.highestVictimPriority &&
            candidateScore.violatesPdb === bestScore.violatesPdb &&
            candidateScore.victimCount < bestScore.victimCount)
        ) {
          bestScore = candidateScore;
          bestPlan = {
            node,
            victims: chosen,
            violatesPdb: anyPdbViolation,
          };
        }
      } else {
        preemptionFailureCounts.set(
          REASON_NO_PREEMPTION_VICTIMS,
          (preemptionFailureCounts.get(REASON_NO_PREEMPTION_VICTIMS) ?? 0) + 1,
        );
      }
    }
  }

  const baseMessage = formatFitHistogram(totalJoined, failureCounts);
  const fullMessage =
    !bestPlan && canPreempt && preemptionFailureCounts.size > 0
      ? `${baseMessage} preemption: ${formatFitHistogram(totalJoined, preemptionFailureCounts)}`
      : baseMessage;

  // Pick a concise chip label for the 3D Pending tray.
  let shortReason = "Pending";
  if ((failureCounts.get(REASON_INSUFFICIENT_CPU) ?? 0) > 0) {
    shortReason = REASON_INSUFFICIENT_CPU;
  } else if ((failureCounts.get(REASON_INSUFFICIENT_MEMORY) ?? 0) > 0) {
    shortReason = REASON_INSUFFICIENT_MEMORY;
  } else if ((failureCounts.get(REASON_UNSCHEDULABLE) ?? 0) > 0) {
    shortReason = "unschedulable";
  } else if ((failureCounts.get(REASON_UNTOLERATED_TAINTS) ?? 0) > 0) {
    shortReason = "untolerated taint";
  }

  return {
    fitNode: undefined,
    failedSchedulingMessage: fullMessage,
    shortReason,
    preemptionPlan: bestPlan,
  };
}

/**
 * Sorts Pending Pods in Kubernetes scheduling queue order:
 * highest priority first, FIFO (`createdAtSimSeconds`) on ties.
 */
export function sortPendingQueue(
  pendingPods: readonly CapacityPod[],
  workloadsById: ReadonlyMap<Id, WorkloadState>,
): CapacityPod[] {
  return [...pendingPods].sort((a, b) => {
    const aPrio = workloadsById.get(a.workloadId)?.resources?.priority ?? 0;
    const bPrio = workloadsById.get(b.workloadId)?.resources?.priority ?? 0;
    if (aPrio !== bPrio) return bPrio - aPrio;
    if (a.createdAtSimSeconds !== b.createdAtSimSeconds) {
      return a.createdAtSimSeconds - b.createdAtSimSeconds;
    }
    return compareGoStrings(a.id, b.id);
  });
}
