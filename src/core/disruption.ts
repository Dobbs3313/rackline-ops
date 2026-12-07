import type { Id, WorkloadState } from "./contracts";

export type DisruptionConditionKind = "at-limit" | "below-limit";

export interface DisruptionThresholds {
  /** Continuous seconds with healthy === desiredHealthy (and expected > 0) before at-limit activates. */
  atLimitSeconds: number;
  /** Continuous seconds with healthy < desiredHealthy before below-limit activates. */
  belowLimitSeconds: number;
  /**
   * Optional steady-state duration (in seconds) assumed prior to sim time 0 for workloads
   * already satisfying the at-limit condition when the monitor is constructed.
   */
  preExistingAtLimitSeconds?: number;
}

export const DEFAULT_DISRUPTION_THRESHOLDS: DisruptionThresholds = {
  atLimitSeconds: 3600,
  belowLimitSeconds: 900,
  preExistingAtLimitSeconds: 0,
};

export interface DisruptionConditionSnapshot {
  workloadId: Id;
  workloadName: string;
  kind: DisruptionConditionKind;
  active: boolean;
  expectedPods: number;
  currentHealthy: number;
  desiredHealthy: number;
  elapsedSeconds: number;
  firedAtSimSeconds?: number;
}

export interface DisruptionTransition {
  workloadId: Id;
  workloadName: string;
  kind: DisruptionConditionKind;
  active: boolean;
  expectedPods: number;
  currentHealthy: number;
  desiredHealthy: number;
  firedAtSimSeconds: number;
}

interface WorkloadDisruptionTracker {
  workloadName: string;
  atLimitElapsed: number;
  belowLimitElapsed: number;
  atLimitActive: boolean;
  belowLimitActive: boolean;
  atLimitFiredAt?: number;
  belowLimitFiredAt?: number;
}

interface ConditionStepOutcome {
  elapsed: number;
  active: boolean;
  firedAt: number | undefined;
  changed: boolean;
}

/**
 * Computes the desired healthy replica count implied by a workload's disruption rule,
 * matching PodDisruptionBudget `desiredHealthy` semantics.
 */
export function computeDesiredHealthy(
  workload: Pick<WorkloadState, "replicas" | "disruption">,
): number | undefined {
  const rule = workload.disruption;
  if (!rule) return undefined;
  if (rule.kind === "minAvailable") {
    return Math.max(0, rule.value);
  }
  return Math.max(0, workload.replicas - rule.value);
}

/**
 * Evaluates disruption-budget alert conditions generically across workloads:
 * - "at-limit": expectedPods > 0 && currentHealthy === desiredHealthy for atLimitSeconds (60m)
 * - "below-limit": currentHealthy < desiredHealthy for belowLimitSeconds (15m)
 */
export class DisruptionMonitor {
  private readonly thresholds: DisruptionThresholds;
  private readonly trackers = new Map<Id, WorkloadDisruptionTracker>();

  constructor(
    initialWorkloads: readonly WorkloadState[],
    thresholds: Partial<DisruptionThresholds> = {},
  ) {
    this.thresholds = { ...DEFAULT_DISRUPTION_THRESHOLDS, ...thresholds };
    this.seedInitialState(initialWorkloads);
  }

  private seedInitialState(initialWorkloads: readonly WorkloadState[]): void {
    const preExisting = Math.max(0, this.thresholds.preExistingAtLimitSeconds ?? 0);
    for (const w of initialWorkloads) {
      const desired = computeDesiredHealthy(w);
      if (desired === undefined) continue;

      const atLimitNow = w.replicas > 0 && w.availableReplicas === desired;
      const tracker: WorkloadDisruptionTracker = {
        workloadName: w.name,
        atLimitElapsed: 0,
        belowLimitElapsed: 0,
        atLimitActive: false,
        belowLimitActive: false,
      };

      if (atLimitNow && preExisting > 0) {
        tracker.atLimitElapsed = preExisting;
        if (preExisting >= this.thresholds.atLimitSeconds - 1e-6) {
          tracker.atLimitActive = true;
          tracker.atLimitFiredAt = -(preExisting - this.thresholds.atLimitSeconds);
        }
      }

      this.trackers.set(w.id, tracker);
    }
  }

  private updateSingleCondition(
    holds: boolean,
    dt: number,
    thresholdSeconds: number,
    simSeconds: number,
    elapsed: number,
    active: boolean,
    firedAt: number | undefined,
  ): ConditionStepOutcome {
    if (holds) {
      const nextElapsed = elapsed + dt;
      if (!active && nextElapsed >= thresholdSeconds - 1e-6) {
        return { elapsed: nextElapsed, active: true, firedAt: simSeconds, changed: true };
      }
      return { elapsed: nextElapsed, active, firedAt, changed: false };
    }
    return { elapsed: 0, active: false, firedAt: undefined, changed: active };
  }

  /**
   * Advances continuous condition timers by `dt` seconds and returns any active/resolved transitions.
   */
  step(dt: number, simSeconds: number, workloads: readonly WorkloadState[]): DisruptionTransition[] {
    const safeDt = Math.max(0, dt);
    const transitions: DisruptionTransition[] = [];
    const seenIds = new Set<Id>();

    for (const w of workloads) {
      const desired = computeDesiredHealthy(w);
      const existing = this.trackers.get(w.id);

      if (desired === undefined) {
        if (existing) {
          this.emitClearTransitions(w.id, existing, w.replicas, w.availableReplicas, 0, simSeconds, transitions);
          this.trackers.delete(w.id);
        }
        continue;
      }

      seenIds.add(w.id);
      const tracker: WorkloadDisruptionTracker = existing ?? {
        workloadName: w.name,
        atLimitElapsed: 0,
        belowLimitElapsed: 0,
        atLimitActive: false,
        belowLimitActive: false,
      };
      tracker.workloadName = w.name;

      const expectedPods = w.replicas;
      const currentHealthy = w.availableReplicas;
      const atLimitHolds = expectedPods > 0 && currentHealthy === desired;
      const belowLimitHolds = currentHealthy < desired;

      const atLimitNext = this.updateSingleCondition(
        atLimitHolds,
        safeDt,
        this.thresholds.atLimitSeconds,
        simSeconds,
        tracker.atLimitElapsed,
        tracker.atLimitActive,
        tracker.atLimitFiredAt,
      );
      tracker.atLimitElapsed = atLimitNext.elapsed;
      tracker.atLimitActive = atLimitNext.active;
      tracker.atLimitFiredAt = atLimitNext.firedAt;
      if (atLimitNext.changed) {
        transitions.push({
          workloadId: w.id,
          workloadName: w.name,
          kind: "at-limit",
          active: atLimitNext.active,
          expectedPods,
          currentHealthy,
          desiredHealthy: desired,
          firedAtSimSeconds: atLimitNext.firedAt ?? simSeconds,
        });
      }

      const belowLimitNext = this.updateSingleCondition(
        belowLimitHolds,
        safeDt,
        this.thresholds.belowLimitSeconds,
        simSeconds,
        tracker.belowLimitElapsed,
        tracker.belowLimitActive,
        tracker.belowLimitFiredAt,
      );
      tracker.belowLimitElapsed = belowLimitNext.elapsed;
      tracker.belowLimitActive = belowLimitNext.active;
      tracker.belowLimitFiredAt = belowLimitNext.firedAt;
      if (belowLimitNext.changed) {
        transitions.push({
          workloadId: w.id,
          workloadName: w.name,
          kind: "below-limit",
          active: belowLimitNext.active,
          expectedPods,
          currentHealthy,
          desiredHealthy: desired,
          firedAtSimSeconds: belowLimitNext.firedAt ?? simSeconds,
        });
      }

      this.trackers.set(w.id, tracker);
    }

    for (const [workloadId, tracker] of this.trackers.entries()) {
      if (seenIds.has(workloadId)) continue;
      this.emitClearTransitions(workloadId, tracker, 0, 0, 0, simSeconds, transitions);
      this.trackers.delete(workloadId);
    }

    return transitions;
  }

  private emitClearTransitions(
    workloadId: Id,
    tracker: WorkloadDisruptionTracker,
    expectedPods: number,
    currentHealthy: number,
    desiredHealthy: number,
    simSeconds: number,
    transitions: DisruptionTransition[],
  ): void {
    if (tracker.atLimitActive) {
      transitions.push({
        workloadId,
        workloadName: tracker.workloadName,
        kind: "at-limit",
        active: false,
        expectedPods,
        currentHealthy,
        desiredHealthy,
        firedAtSimSeconds: simSeconds,
      });
    }
    if (tracker.belowLimitActive) {
      transitions.push({
        workloadId,
        workloadName: tracker.workloadName,
        kind: "below-limit",
        active: false,
        expectedPods,
        currentHealthy,
        desiredHealthy,
        firedAtSimSeconds: simSeconds,
      });
    }
  }

  /** Returns snapshots of all currently active disruption conditions across the given workloads. */
  getActiveConditions(workloads: readonly WorkloadState[]): DisruptionConditionSnapshot[] {
    const out: DisruptionConditionSnapshot[] = [];
    for (const w of workloads) {
      const tracker = this.trackers.get(w.id);
      const desired = computeDesiredHealthy(w);
      if (!tracker || desired === undefined) continue;

      if (tracker.atLimitActive) {
        out.push({
          workloadId: w.id,
          workloadName: w.name,
          kind: "at-limit",
          active: true,
          expectedPods: w.replicas,
          currentHealthy: w.availableReplicas,
          desiredHealthy: desired,
          elapsedSeconds: tracker.atLimitElapsed,
          firedAtSimSeconds: tracker.atLimitFiredAt,
        });
      }
      if (tracker.belowLimitActive) {
        out.push({
          workloadId: w.id,
          workloadName: w.name,
          kind: "below-limit",
          active: true,
          expectedPods: w.replicas,
          currentHealthy: w.availableReplicas,
          desiredHealthy: desired,
          elapsedSeconds: tracker.belowLimitElapsed,
          firedAtSimSeconds: tracker.belowLimitFiredAt,
        });
      }
    }
    return out;
  }
}
