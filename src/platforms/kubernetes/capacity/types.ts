import type {
  FailedPodInfo,
  Id,
  LimitRangeInfo,
  NodeState,
  PodState,
  PriorityClassInfo,
  WorkloadState,
} from "../../../core/contracts";

/**
 * Internal types for the Kubernetes capacity & scheduling simulation engine.
 * Pure TypeScript — no three.js or DOM dependencies.
 */

export interface CapacityPod extends PodState {
  /** Remaining seconds for starting or terminating transitions. */
  remainingSeconds: number;
  /** Simulated timestamp when the Pod was created (used for FIFO tie-breaking & Age). */
  createdAtSimSeconds: number;
  /** Simulated timestamp when the Pod was scheduled onto a node (for Scheduled event Age). */
  scheduledAtSimSeconds?: number;
  /** Simulated timestamp of the first/latest FailedScheduling event and occurrence count (for describe pod Events Age). */
  firstFailedSchedulingAtSimSeconds?: number;
  lastFailedSchedulingAtSimSeconds?: number;
  failedSchedulingCount?: number;
  /** Simulated timestamps for OOM kills (for RESTARTS `<n> (<age> ago)` and BackOff event Age). */
  firstOomAtSimSeconds?: number;
  lastOomAtSimSeconds?: number;
  /** True when this Pod is being terminated because of preemption (vs drain/rollout). */
  preemptedByPodId?: Id;
  /** Extra leaked memory (GiB) accumulated on top of the workload's baseline memoryUsagePerReplicaGiB. */
  leakedMemoryGiB: number;
  /** Optional per-pod memory usage override (e.g. a Burstable pod using more than its memory request). */
  memoryUsageOverrideGiB?: number;
  /** Remaining seconds to display statusText "OOMKilled" before switching to "CrashLoopBackOff". */
  oomFlashRemainingSeconds: number;
  /** Container name inside the Pod (for verbatim kubelet/OOM/quota messages). */
  containerName: string;
  /** Snapshot of the requests/limits the Pod was created with (for rollouts and quota accounting). */
  cpuRequest: number;
  memoryRequestGiB: number;
  cpuLimit?: number;
  memoryLimitGiB?: number;
  /** Whether this Pod was created without explicit resource specs (for LimitRange / quota admission). */
  missingResourceSpecs?: boolean;
}

export interface NumericResourceQuota {
  namespace: string;
  name: string;
  /** Numeric hard limits keyed by Kubernetes resource name ("requests.cpu", "requests.memory", "limits.memory", "pods"). */
  hard: Record<string, number>;
  /** Exact Kubernetes quantity strings for display (e.g. "8", "32Gi", "64Gi"). */
  hardDisplay: Record<string, string>;
}

export interface NumericLimitRange {
  namespace: string;
  name: string;
  defaultRequestCpu?: number;
  defaultRequestMemoryGiB?: number;
  defaultLimitCpu?: number;
  defaultLimitMemoryGiB?: number;
  info: LimitRangeInfo;
}

export interface InternalJoinToken {
  id: string;
  secret: string;
  fullToken: string;
  caCertHash: string;
  /** null = never expires (--ttl 0). */
  expiresAtSimSeconds: number | null;
  createdAtSimSeconds: number;
  expired: boolean;
}

export type K8sEventSource =
  | "default-scheduler"
  | "kubelet"
  | "replicaset-controller"
  | "horizontal-pod-autoscaler";

export interface K8sEventRow {
  type: "Normal" | "Warning";
  reason: string;
  atSimSeconds: number;
  firstAtSimSeconds?: number;
  count?: number;
  from: K8sEventSource;
  message: string;
}

export interface NodeMemoryPressureTracker {
  /** Sim timestamp when memory.available was last < 100Mi. */
  lastPressureAtSimSeconds?: number;
  /** Sim timestamp of the latest MemoryPressure condition transition. */
  lastTransitionAtSimSeconds?: number;
  /** Recorded kubelet events on this node (e.g. EvictionThresholdMet). */
  events?: K8sEventRow[];
}

export interface HpaRuntimeState {
  workloadId: Id;
  /** Sim timestamp when the HPA object was created (defaults to -12d). */
  createdAtSimSeconds?: number;
  /** Sim timestamp of the last scale-up (for scale-down stabilization window). */
  lastScaleUpAtSimSeconds?: number;
  /** Last evaluated scale-up desired count history for stabilization. */
  lastDesiredReplicas?: number;
  /** Last observed average Pod CPU usage in cores (for `describe hpa` millicores display). */
  currentAvgCpuCores?: number;
  /** Recorded HPA events (e.g. SuccessfulRescale). */
  events?: K8sEventRow[];
}

export interface CapacityClusterState {
  nodes: NodeState[];
  workloads: WorkloadState[];
  pods: CapacityPod[];
  failedPods: FailedPodInfo[];
  priorityClasses: PriorityClassInfo[];
  quotas: NumericResourceQuota[];
  limitRanges: NumericLimitRange[];
  joinTokens: InternalJoinToken[];
  memoryPressureTrackers: Map<Id, NodeMemoryPressureTracker>;
  hpaTrackers: Map<Id, HpaRuntimeState>;
  /** Workload IDs that currently have an active memory leak. */
  leakingWorkloads: Set<Id>;
  /** Global traffic multiplier for shop workloads (web-frontend, payments-api, orders-api, catalog). */
  shopTrafficMultiplier: number;
  /** Extra CPU usage multiplier specifically for web-frontend (used in HPA scenarios 6 & 8). */
  webFrontendLoadFactor: number;
  /** Number of pods evicted / preempted / OOM-killed / pending seconds for debrief metrics. */
  stats: {
    nodesAdded: number;
    evictedByPressureCount: number;
    preemptedCount: number;
    oomKilledCount: number;
    totalPodPendingSeconds: number;
    startRequestedCpuPct: number;
    startUsedCpuPct: number;
  };
}

export interface SchedulerFitDetail {
  fitNode: NodeState | undefined;
  /** Exact v1.37.3 FailedScheduling message when fitNode is undefined. */
  failedSchedulingMessage?: string;
  /** Short chip reason for the 3D pending tray / UI. */
  shortReason?: string;
  /** Preemption plan if preemption can make room on a node. */
  preemptionPlan?: {
    node: NodeState;
    victims: CapacityPod[];
    violatesPdb: boolean;
  };
}

export interface ReplicaSetFailureRecord {
  namespace: string;
  workloadId: Id;
  replicaSetName: string;
  atSimSeconds: number;
  message: string;
}
