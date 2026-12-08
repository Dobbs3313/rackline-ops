/**
 * OpenShift 4.22 Worker Latency Profiles — verified against
 * docs/openshift-network-facts.md §4 (API config/v1 types_node.go, KCMO, KASO, MCO).
 */

export type WorkerLatencyProfileName =
  | "Default"
  | "MediumUpdateAverageReaction"
  | "LowUpdateSlowReaction";

export interface WorkerLatencyProfileSpec {
  name: WorkerLatencyProfileName;
  /** kubelet --node-status-update-frequency */
  nodeStatusUpdateFrequency: string;
  nodeStatusUpdateFrequencySeconds: number;
  /** kube-controller-manager --node-monitor-grace-period */
  nodeMonitorGracePeriod: string;
  nodeMonitorGracePeriodSeconds: number;
  /** kube-apiserver default-not-ready-toleration-seconds / default-unreachable-toleration-seconds */
  defaultNotReadyToleration: string;
  defaultUnreachableToleration: string;
  defaultNotReadyTolerationSeconds: number;
  defaultUnreachableTolerationSeconds: number;
}

export const WORKER_LATENCY_PROFILES: Readonly<
  Record<WorkerLatencyProfileName, WorkerLatencyProfileSpec>
> = {
  Default: {
    name: "Default",
    nodeStatusUpdateFrequency: "10s",
    nodeStatusUpdateFrequencySeconds: 10,
    nodeMonitorGracePeriod: "40s",
    nodeMonitorGracePeriodSeconds: 40,
    defaultNotReadyToleration: "300s",
    defaultUnreachableToleration: "300s",
    defaultNotReadyTolerationSeconds: 300,
    defaultUnreachableTolerationSeconds: 300,
  },
  MediumUpdateAverageReaction: {
    name: "MediumUpdateAverageReaction",
    nodeStatusUpdateFrequency: "20s",
    nodeStatusUpdateFrequencySeconds: 20,
    nodeMonitorGracePeriod: "2m",
    nodeMonitorGracePeriodSeconds: 120,
    defaultNotReadyToleration: "60s",
    defaultUnreachableToleration: "60s",
    defaultNotReadyTolerationSeconds: 60,
    defaultUnreachableTolerationSeconds: 60,
  },
  LowUpdateSlowReaction: {
    name: "LowUpdateSlowReaction",
    nodeStatusUpdateFrequency: "1m",
    nodeStatusUpdateFrequencySeconds: 60,
    nodeMonitorGracePeriod: "5m",
    nodeMonitorGracePeriodSeconds: 300,
    defaultNotReadyToleration: "60s",
    defaultUnreachableToleration: "60s",
    defaultNotReadyTolerationSeconds: 60,
    defaultUnreachableTolerationSeconds: 60,
  },
};

const PROFILE_ORDER: readonly WorkerLatencyProfileName[] = [
  "Default",
  "MediumUpdateAverageReaction",
  "LowUpdateSlowReaction",
];

export interface ProfileTransitionCheck {
  allowed: boolean;
  reason?: "ProfileUpdateProhibited";
  message?: string;
}

/**
 * Validates the one-step worker latency profile transition rule (facts §4).
 * Rejects extreme jumps (Default <-> LowUpdateSlowReaction) with the verbatim
 * `ProfileUpdateProhibited` error message from OpenShift's operator.
 */
export function validateProfileTransition(
  from: WorkerLatencyProfileName,
  to: WorkerLatencyProfileName,
): ProfileTransitionCheck {
  const fromIdx = PROFILE_ORDER.indexOf(from);
  const toIdx = PROFILE_ORDER.indexOf(to);
  if (Math.abs(fromIdx - toIdx) > 1) {
    return {
      allowed: false,
      reason: "ProfileUpdateProhibited",
      message: formatProfileUpdateProhibitedMessage(from, to),
    };
  }
  return { allowed: true };
}

/**
 * Verbatim `ProfileUpdateProhibited` rejection message from docs/openshift-network-facts.md §4.
 */
export function formatProfileUpdateProhibitedMessage(
  from: WorkerLatencyProfileName,
  to: WorkerLatencyProfileName,
): string {
  return (
    `rejected update from "${from}" to "${to}" latency profile as extreme profile transition is unsupported, ` +
    `please set nodes.config.openshift.io/cluster object to workerLatencyProfile "${from}" ` +
    `(or any other profile apart from rejected "${to}") in order to recover from this error`
  );
}

export interface LatencyProfileCondition {
  type:
    | "WorkerLatencyProfileProgressing"
    | "WorkerLatencyProfileComplete"
    | "WorkerLatencyProfileDegraded";
  status: "True" | "False";
  reason: string;
  message: string;
}

/**
 * Formats the exact KubeControllerManager WorkerLatencyProfile* conditions from facts §4.
 */
export function getLatencyProfileConditions(
  state: "complete" | "rolling" | "rejected",
  rejectedMessage?: string,
): LatencyProfileCondition[] {
  if (state === "rolling") {
    return [
      {
        type: "WorkerLatencyProfileProgressing",
        status: "True",
        reason: "ProfileUpdateTriggered",
        message: "one or more static pod revision(s) are updating latency profile",
      },
      {
        type: "WorkerLatencyProfileComplete",
        status: "False",
        reason: "ProfileUpdateTriggered",
        message: "",
      },
      {
        type: "WorkerLatencyProfileDegraded",
        status: "False",
        reason: "AsExpected",
        message: "",
      },
    ];
  }
  if (state === "rejected") {
    return [
      {
        type: "WorkerLatencyProfileProgressing",
        status: "False",
        reason: "ProfileUpdateProhibited",
        message: "",
      },
      {
        type: "WorkerLatencyProfileComplete",
        status: "False",
        reason: "ProfileUpdateProhibited",
        message: "",
      },
      {
        type: "WorkerLatencyProfileDegraded",
        status: "True",
        reason: "ProfileUpdateProhibited",
        message: rejectedMessage ?? "",
      },
    ];
  }
  return [
    {
      type: "WorkerLatencyProfileProgressing",
      status: "False",
      reason: "ProfileUpdated",
      message: "",
    },
    {
      type: "WorkerLatencyProfileComplete",
      status: "True",
      reason: "ProfileUpdated",
      message: "all static pod revision(s) have updated latency profile",
    },
    {
      type: "WorkerLatencyProfileDegraded",
      status: "False",
      reason: "AsExpected",
      message: "",
    },
  ];
}
