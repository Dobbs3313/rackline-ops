import type { CoreCluster } from "../../core/cluster";
import type { Id, SimEvent } from "../../core/contracts";
import type { InternalOperator } from "./operators";
import type { OpenShiftTimingConfig } from "./simulation";

/**
 * Shared OpenShift CVO/MCO helpers composed by both Lesson 1 (OpenShift Upgrade)
 * and Lesson 6 (OpenShift Virtualization) so CVO runlevel stepping, node rollout
 * ordering, and MCO drain retry/backoff rules have a single source of truth.
 */

export function orderedOpenShiftGroupNodeIds(cluster: CoreCluster, groupId: Id): Id[] {
  const group = cluster.groups.find((g) => g.id === groupId);
  if (!group) return [];
  const ids = [...group.nodeIds];
  if (groupId === "master") {
    // Control-plane node hosting the MCO pod updates last among masters (modeled as cp-2).
    const withoutMcoHost = ids.filter((id) => id !== "cp-2");
    if (ids.includes("cp-2")) withoutMcoHost.push("cp-2");
    return withoutMcoHost;
  }
  return ids;
}

/**
 * MCO drain retry cadence (docs/openshift-upgrade-facts.md & docs/openshift-virt-facts.md):
 * 1 min backoff for the first 10 min of drain failures, then 5 min backoff thereafter.
 */
export function nextMcoDrainBackoffSeconds(
  drainElapsedSeconds: number,
  timings: Pick<
    OpenShiftTimingConfig,
    "drainRetryShortSeconds" | "drainRetryLongSeconds" | "drainRetryLongAfterSeconds"
  >,
): number {
  return drainElapsedSeconds >= timings.drainRetryLongAfterSeconds
    ? timings.drainRetryLongSeconds
    : timings.drainRetryShortSeconds;
}

/**
 * Advances all ClusterOperators in a given runlevel (< 80) in parallel.
 * Returns true when every operator in `runlevel` has completed and reached `targetVersion`.
 */
export function stepOpenShiftOperatorRunlevel(params: {
  operators: InternalOperator[];
  runlevel: number;
  targetVersion: string;
  dt: number;
  at: number;
  events: SimEvent[];
}): boolean {
  const { operators, runlevel, targetVersion, dt, at, events } = params;
  const ops = operators.filter((o) => o.runlevel === runlevel);
  let allDone = true;

  for (const op of ops) {
    if (op.doneForTarget) continue;
    op.elapsedSeconds += dt;
    op.remainingSeconds -= dt;

    if (op.elapsedSeconds >= 1800 && !op.state.message) {
      op.state.message = "Slow update (>30m)";
    }

    if (op.remainingSeconds <= 1e-6) {
      op.remainingSeconds = 0;
      op.doneForTarget = true;
      op.state.version = targetVersion;
      op.state.progressing = false;
      op.state.available = true;
      op.state.degraded = false;
      op.state.message = undefined;
      events.push({
        type: "component-updated",
        at,
        componentId: op.state.id,
        version: targetVersion,
      });
    } else {
      allDone = false;
    }
  }

  return allDone;
}
