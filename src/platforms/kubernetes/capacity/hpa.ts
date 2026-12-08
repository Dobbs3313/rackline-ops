import type { Id, WorkloadState } from "../../../core/contracts";
import type { CapacityPod, HpaRuntimeState } from "./types";

/**
 * Kubernetes HorizontalPodAutoscaler reconciliation loop.
 *
 * Strictly grounded in docs/kubernetes-capacity-facts.md §8:
 * - Checks every 15 s.
 * - CPU utilization = average running Pod CPU usage / CPU request (percentage).
 * - `desiredReplicas = ceil(currentReplicas * currentMetric / targetMetric)`, 10% tolerance.
 * - Default scale-up: no stabilization; at most +100% or +4 Pods per 15 s, whichever is more.
 * - Default scale-down: 300 s stabilization window.
 * - Ceiling condition: `TooManyReplicas` when uncapped desired > maxReplicas;
 *   `ScaleUpLimit` when capped by the +100%/+4 rate limit instead.
 * - NEVER adds nodes!
 */

const HPA_TOLERANCE = 0.1;

export interface HpaReconcileOutcome {
  workloadId: Id;
  previousReplicas: number;
  newReplicas: number;
  desiredReplicas: number;
  currentUtilizationPercent: number | null;
  limitedReason?: "TooManyReplicas" | "ScaleUpLimit";
  rescaled: boolean;
}

export function reconcileHpa(params: {
  simSeconds: number;
  workload: WorkloadState;
  pods: readonly CapacityPod[];
  runtime: HpaRuntimeState;
  getPodCpuUse: (pod: CapacityPod) => number;
  scaleDownStabilizationSeconds: number;
}): HpaReconcileOutcome | undefined {
  const { simSeconds, workload, pods, runtime, getPodCpuUse, scaleDownStabilizationSeconds } =
    params;
  const hpa = workload.hpa;
  if (!hpa) return undefined;

  const runningPods = pods.filter(
    (p) => p.workloadId === workload.id && p.phase === "running" && p.nodeId !== null,
  );

  // If CPU request is 0 or no running pods yet, metrics are <unknown>.
  if (runningPods.length === 0 || workload.cpuPerReplica <= 1e-9) {
    hpa.currentCpuUtilizationPercent = null;
    hpa.desiredReplicas = workload.replicas;
    runtime.currentAvgCpuCores = undefined;
    delete hpa.limitedReason;
    return {
      workloadId: workload.id,
      previousReplicas: workload.replicas,
      newReplicas: workload.replicas,
      desiredReplicas: workload.replicas,
      currentUtilizationPercent: null,
      rescaled: false,
    };
  }

  let totalCpuUse = 0;
  for (const p of runningPods) {
    totalCpuUse += getPodCpuUse(p);
  }
  const avgCpuUse = totalCpuUse / runningPods.length;
  runtime.currentAvgCpuCores = avgCpuUse;
  const utilPct = Math.round((avgCpuUse / workload.cpuPerReplica) * 100);
  hpa.currentCpuUtilizationPercent = utilPct;

  const currentReplicas = workload.replicas;
  const ratio = utilPct / Math.max(1, hpa.targetCpuUtilizationPercent);

  let rawDesired: number;
  if (Math.abs(ratio - 1.0) <= HPA_TOLERANCE) {
    rawDesired = currentReplicas;
  } else {
    rawDesired = Math.ceil(currentReplicas * ratio);
  }

  // Clamp to minReplicas first for lower bound.
  if (rawDesired < hpa.minReplicas) {
    rawDesired = hpa.minReplicas;
  }

  let targetReplicas = rawDesired;
  let limitedReason: "TooManyReplicas" | "ScaleUpLimit" | undefined;

  if (rawDesired > currentReplicas) {
    // Default scale-up policy: at most +100% or +4 Pods per 15s, whichever is more.
    const maxStep = Math.max(currentReplicas, 4);
    const rateLimitedTarget = currentReplicas + maxStep;

    if (rawDesired > hpa.maxReplicas && rateLimitedTarget >= hpa.maxReplicas) {
      targetReplicas = hpa.maxReplicas;
      limitedReason = "TooManyReplicas";
    } else if (rawDesired > rateLimitedTarget) {
      targetReplicas = Math.min(rateLimitedTarget, hpa.maxReplicas);
      limitedReason = targetReplicas === hpa.maxReplicas && rawDesired > hpa.maxReplicas
        ? "TooManyReplicas"
        : "ScaleUpLimit";
    } else if (rawDesired > hpa.maxReplicas) {
      targetReplicas = hpa.maxReplicas;
      limitedReason = "TooManyReplicas";
    }
    runtime.lastScaleUpAtSimSeconds = simSeconds;
  } else if (rawDesired < currentReplicas) {
    // Scale-down stabilization window (300 s).
    const lastUp = runtime.lastScaleUpAtSimSeconds ?? -Infinity;
    if (simSeconds - lastUp < scaleDownStabilizationSeconds) {
      targetReplicas = currentReplicas;
    } else {
      targetReplicas = Math.max(hpa.minReplicas, rawDesired);
    }
  }

  // Also check if already at maxReplicas and rawDesired still exceeds maxReplicas.
  if (targetReplicas >= hpa.maxReplicas && rawDesired > hpa.maxReplicas) {
    targetReplicas = hpa.maxReplicas;
    limitedReason = "TooManyReplicas";
  }

  hpa.desiredReplicas = targetReplicas;
  if (limitedReason) {
    hpa.limitedReason = limitedReason;
  } else {
    delete hpa.limitedReason;
  }

  runtime.lastDesiredReplicas = targetReplicas;

  return {
    workloadId: workload.id,
    previousReplicas: currentReplicas,
    newReplicas: targetReplicas,
    desiredReplicas: targetReplicas,
    currentUtilizationPercent: utilPct,
    limitedReason,
    rescaled: targetReplicas !== currentReplicas,
  };
}
