import type { Id, ScoreReport, WorkloadState } from "./contracts";

export interface MistakeRecord {
  decisionId: Id;
  note: string;
}

export interface DebriefEntry {
  title: string;
  body: string;
}

export interface AvailabilityTrackerOptions {
  /**
   * "quorum": 100% up while availableReplicas >= requiredHealthyReplicas (Kubernetes/OpenShift).
   * "instance-ratio": fractional uptime availableReplicas / replicas (Diego app instances).
   */
  mode?: "quorum" | "instance-ratio";
}

/**
 * Integrates per-workload availability over simulated time and produces
 * platform-neutral SLO evaluations and score reports.
 */
export class AvailabilityTracker {
  private totalTrackedSeconds = 0;
  private availableSecondsByWorkload = new Map<Id, number>();
  private readonly availabilityMode: "quorum" | "instance-ratio";

  constructor(workloads: readonly WorkloadState[], options: AvailabilityTrackerOptions = {}) {
    this.availabilityMode = options.mode ?? "quorum";
    for (const w of workloads) {
      this.availableSecondsByWorkload.set(w.id, 0);
    }
  }

  /**
   * Minimum healthy replicas needed for a workload to count as meeting its
   * operational availability bar at an instant in time.
   */
  private requiredHealthyReplicas(w: WorkloadState): number {
    if (w.replicas <= 1) return w.replicas;
    if (w.disruption?.kind === "minAvailable") {
      return Math.max(1, Math.min(w.replicas, w.disruption.value));
    }
    if (w.disruption?.kind === "maxUnavailable") {
      return Math.max(1, w.replicas - w.disruption.value);
    }
    return 1;
  }

  record(dt: number, workloads: readonly WorkloadState[]): void {
    if (dt <= 0) return;
    this.totalTrackedSeconds += dt;
    for (const w of workloads) {
      const prev = this.availableSecondsByWorkload.get(w.id) ?? 0;
      if (this.availabilityMode === "instance-ratio") {
        const ratio = w.replicas <= 0 ? 1 : Math.max(0, Math.min(1, w.availableReplicas / w.replicas));
        this.availableSecondsByWorkload.set(w.id, prev + ratio * dt);
      } else {
        const needed = this.requiredHealthyReplicas(w);
        const isAvailable = needed === 0 || w.availableReplicas >= needed;
        this.availableSecondsByWorkload.set(w.id, prev + (isAvailable ? dt : 0));
      }
    }
  }

  computeAvailability(workloads: readonly WorkloadState[]): Record<Id, number> {
    const out: Record<Id, number> = {};
    for (const w of workloads) {
      if (this.totalTrackedSeconds <= 0) {
        if (this.availabilityMode === "instance-ratio") {
          out[w.id] = w.replicas <= 0 ? 1 : Math.max(0, Math.min(1, w.availableReplicas / w.replicas));
        } else {
          const needed = this.requiredHealthyReplicas(w);
          out[w.id] = needed === 0 || w.availableReplicas >= needed ? 1 : 0;
        }
      } else {
        const up = this.availableSecondsByWorkload.get(w.id) ?? 0;
        out[w.id] = Math.max(0, Math.min(1, up / this.totalTrackedSeconds));
      }
    }
    return out;
  }

  buildScoreReport(params: {
    workloads: readonly WorkloadState[];
    durationSimSeconds: number;
    mistakes: readonly MistakeRecord[];
    debrief: readonly DebriefEntry[];
    finished: boolean;
    timePenalty?: number;
  }): ScoreReport {
    const availabilityByWorkload = this.computeAvailability(params.workloads);
    const sloMet: Record<Id, boolean> = {};
    let sloMisses = 0;
    let avgAvailabilitySum = 0;

    for (const w of params.workloads) {
      const avail = availabilityByWorkload[w.id] ?? 1;
      avgAvailabilitySum += avail;
      const target = w.sloTarget ?? 0.99;
      const met = avail >= target;
      sloMet[w.id] = met;
      if (!met) sloMisses++;
    }

    const avgAvailability =
      params.workloads.length > 0 ? avgAvailabilitySum / params.workloads.length : 1;

    let total = 100;
    total -= sloMisses * 15;
    total -= Math.round((1 - avgAvailability) * 25);
    total -= params.mistakes.length * 15;
    total -= params.timePenalty ?? 0;
    if (!params.finished) {
      total = Math.min(total, 50);
    }

    return {
      availabilityByWorkload,
      sloMet,
      durationSimSeconds: params.durationSimSeconds,
      mistakes: params.mistakes.map((m) => ({ ...m })),
      total: Math.max(0, Math.min(100, Math.round(total))),
      debrief: params.debrief.map((d) => ({ ...d })),
    };
  }
}
