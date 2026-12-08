import {
  buildGroupStates,
  cloneNetworkDevices,
  cloneNetworkLinks,
  formatSimDuration,
  SeededRng,
  SimClock,
  type CoreCluster,
  type DebriefEntry,
  type MistakeRecord,
} from "../../../core";
import type {
  AlertState,
  CapacityState,
  Caption,
  ClusterSnapshot,
  ClusterSpec,
  ComponentState,
  Decision,
  FailedPodInfo,
  Id,
  LessonDefinition,
  LogLine,
  Mode,
  NodeLifecycle,
  NodeState,
  PhaseInfo,
  PlatformVocabulary,
  PlayerAction,
  PodState,
  PriorityClassInfo,
  ScoreReport,
  SimEvent,
  Simulation,
  WorkloadState,
} from "../../../core/contracts";
import { canEvictPod } from "../../../core/scheduler";
import {
  BASELINE_POD_PLACEMENT,
  CAPACITY_DAEMONSET_WORKLOAD_IDS,
  KUBERNETES_CAPACITY_TIMINGS,
  KUBERNETES_CAPACITY_VERSION,
  NODE_SYSTEM_OVERHEAD,
  WORKLOAD_CONTAINER_NAMES,
} from "../../../lessons/kubernetes-capacity/cluster";
import { KUBERNETES_VOCABULARY } from "../simulation";
import { formatDrainPdbRetryLine } from "../outputFormatters";
import { CAPACITY_CAPTIONS } from "./captions";
import {
  formatCapacityGetNodes,
  formatEvictedEvent,
  formatEvictionThresholdMetEvent,
  formatHpaRescaleEvent,
  formatKubeadmTokenList,
  formatKubectlDescribeHpa,
  formatKubectlDescribeNode,
  formatKubectlDescribePod,
  formatKubectlDescribeRsFailures,
  formatKubectlGetDeploy,
  formatKubectlGetHpa,
  formatKubectlGetPods,
  formatKubectlTopNode,
  formatKubectlTopPod,
  formatOomBackOffEvent,
  formatPreemptedEvent,
  formatReplicaSetFailedCreateEvent,
  formatScheduledEvent,
  formatSetResourcesOutput,
} from "./formatters";
import {
  buildDeploymentTemplateKey,
  computePodTemplateHash,
  generatePodSuffix,
} from "./podNames";
import { reconcileHpa } from "./hpa";
import {
  CLUSTER_CA_CERT_HASH,
  createBootstrapToken,
  createExpiredInstallToken,
  formatExpiredTokenJoinError,
  formatPrintJoinCommand,
  formatSuccessfulWorkerJoinOutput,
  formatUnsafeJoinCommand,
  toJoinTokenInfos,
  updateTokenExpirations,
} from "./kubeadmJoin";
import {
  computeOomBackoffSeconds,
  deriveQosClass,
  runMemoryPressureHousekeeping,
} from "./memory";
import { buildNamespaceQuotaInfos, evaluatePodAdmission } from "./quota";
import {
  evaluatePodScheduling,
  recomputeCapacityAllocations,
  sortPendingQueue,
  TAINT_CONTROL_PLANE_NO_SCHEDULE,
  TAINT_NOT_READY_NO_SCHEDULE,
} from "./scheduler";
import type {
  CapacityClusterState,
  CapacityPod,
  InternalJoinToken,
  NumericLimitRange,
  NumericResourceQuota,
  ReplicaSetFailureRecord,
} from "./types";

/**
 * Lesson 10: When the cluster is full — Kubernetes capacity and scheduling simulation.
 *
 * Composes Lesson 3's Kubernetes vocabulary, node-list/drain formatters, and rack topology
 * while adding request-based scheduling, priority/preemption, live usage (`kubectl top`),
 * kubelet memory pressure & eviction ranking, OOM kills with exponential back-off,
 * `kubeadm join` + bootstrap tokens, ResourceQuota/LimitRange admission, and HPA loops.
 */

export const KUBERNETES_CAPACITY_VOCABULARY: PlatformVocabulary = {
  ...KUBERNETES_VOCABULARY,
  operation: "Capacity & Scheduling",
};

const MAX_LOG_LINES = 240;
const DAEMONSET_SET = new Set<Id>(CAPACITY_DAEMONSET_WORKLOAD_IDS);
/** Observed available memory just under the 100Mi (102400Ki) hard eviction threshold (facts §11). */
const TARGET_EVICTION_AVAILABLE_KI = 87432;
const TARGET_EVICTION_AVAILABLE_GIB = TARGET_EVICTION_AVAILABLE_KI / (1024 * 1024);

const SCENARIO_PHASES: Readonly<Record<Id, PhaseInfo[]>> = {
  "pending-idle-cpus": [
    { id: "scale", label: "Scale" },
    { id: "diagnose", label: "Diagnose" },
    { id: "rightsize", label: "Right-size" },
    { id: "verified", label: "Verified" },
  ],
  "add-a-worker": [
    { id: "expired-join", label: "Expired Token" },
    { id: "create-token", label: "New Token" },
    { id: "join-node", label: "kubeadm join" },
    { id: "cni-ready", label: "CNI Ready" },
  ],
  "memory-hog": [
    { id: "leak", label: "Memory Leak" },
    { id: "eviction", label: "Eviction" },
    { id: "contain", label: "OOM Limits" },
    { id: "cleanup", label: "Rollback & Clean" },
  ],
  "who-gets-to-run": [
    { id: "surge", label: "Checkout Surge" },
    { id: "prioritize", label: "PriorityClasses" },
    { id: "preempt", label: "Preemption" },
    { id: "verified", label: "Verified" },
  ],
  "noisy-namespace": [
    { id: "quota", label: "ResourceQuota" },
    { id: "limitrange", label: "LimitRange" },
    { id: "ceiling", label: "Quota Ceiling" },
    { id: "verified", label: "Verified" },
  ],
  "hpa-ceiling": [
    { id: "ramp", label: "Traffic Ramp" },
    { id: "ceiling", label: "HPA Ceiling" },
    { id: "capacity", label: "Add Headroom" },
    { id: "expand", label: "Raise Max" },
  ],
  "maintenance-no-headroom": [
    { id: "bmc-alert", label: "BMC Alert" },
    { id: "drain-stall", label: "PDB Stall" },
    { id: "headroom", label: "Make Room" },
    { id: "dimm-swap", label: "DIMM & Uncordon" },
  ],
  "sale-weekend-challenge": [
    { id: "beat-1", label: "1. Right-size" },
    { id: "beat-2", label: "2. Join worker-6" },
    { id: "beat-3", label: "3. HPA Ceiling" },
    { id: "beat-4", label: "4. Memory Leak" },
    { id: "beat-5", label: "5. Preemption" },
  ],
};

function defaultBuiltInPriorityClasses(): PriorityClassInfo[] {
  return [
    {
      name: "system-node-critical",
      value: 2000001000,
      preemptionPolicy: "PreemptLowerPriority",
      builtIn: true,
    },
    {
      name: "system-cluster-critical",
      value: 2000000000,
      preemptionPolicy: "PreemptLowerPriority",
      builtIn: true,
    },
  ];
}

interface DrainState {
  nodeId: Id;
  active: boolean;
  disableEviction: boolean;
  retryTimer: number;
  blockedEventEmitted: boolean;
  blockedCount: number;
  waitingForDimmSwap: boolean;
  dimmRemaining: number;
}

interface WorkerJoinState {
  inProgress: boolean;
  elapsed: number;
  phase: "idle" | "running-join" | "waiting-cni" | "done";
  tokenUsed?: InternalJoinToken;
  unsafeSkipCa?: boolean;
}

export class KubernetesCapacitySimulation implements Simulation {
  readonly mode: Mode;
  private readonly lesson: LessonDefinition;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();

  private readonly state: CapacityClusterState;
  private readonly racks: ClusterSpec["racks"];
  private readonly servers: {
    id: Id;
    rackId: Id;
    slotU: number;
    formFactor: "1U" | "2U";
    model: string;
  }[];
  private readonly networkDevices?: ClusterSpec["networkDevices"];
  private readonly networkLinks?: ClusterSpec["networkLinks"];
  private readonly groups: CoreCluster["groups"];

  private phases: PhaseInfo[];
  private currentPhaseId: Id;
  private overallProgress = 0;
  private finished = false;
  private stalled = false;
  private caption: Caption;
  private pendingDecision?: Decision;
  private alerts: AlertState[] = [];
  private logLines: LogLine[] = [];
  private rsFailures: ReplicaSetFailureRecord[] = [];
  private mistakes: MistakeRecord[] = [];
  private debriefNotes: DebriefEntry[] = [];

  // Periodic loop accumulators
  private housekeepingAccumulator = 0;
  private hpaAccumulator = 0;
  private statefulSetOrdinalByWorkload = new Map<Id, number>();
  private templateRevisionByWorkload = new Map<Id, number>();
  private nodeJoinedAtByNodeId = new Map<Id, number>();

  // Availability tracking (baseline-referenced so scaling up does not penalize SLO)
  private totalTrackedSeconds = 0;
  private availableSecondsByWorkload = new Map<Id, number>();
  private baselineRequiredHealthy = new Map<Id, number>();

  // Scenario choreography state
  private stage = 0;
  private stageTimer = 0;
  private activeTokenForJoin?: InternalJoinToken;
  private workerJoin: WorkerJoinState = { inProgress: false, elapsed: 0, phase: "idle" };
  private drain: DrainState = {
    nodeId: "worker-4",
    active: false,
    disableEviction: false,
    retryTimer: 0,
    blockedEventEmitted: false,
    blockedCount: 0,
    waitingForDimmSwap: false,
    dimmRemaining: 0,
  };
  private s3SecondEvictionPending = false;
  private s3OomObserved = false;
  private s3OomObservedAt?: number;
  private s3RolloutWaiting = false;
  private s6RoomMade = false;
  private s6MaxRaised = false;
  private s8SubStep = 0;
  private worker2RebootTimer = 0;
  /** In walkthrough mode, holds an auto-executing decision so presenters see the diagnosis before the recommended fix runs without blocking on a modal. */
  private pendingWalkthroughAction?: { decision: Decision; optionId: Id; remainingSeconds: number };

  constructor(lesson: LessonDefinition, scenarioId: Id, mode: Mode, seed: number) {
    this.lesson = lesson;
    this.scenarioId = scenarioId;
    this.mode = mode;
    this.rng = new SeededRng(seed);

    const spec = lesson.cluster;
    this.racks = spec.racks.map((r) => ({ ...r }));
    this.servers = spec.machines.map((m) => ({
      id: m.id,
      rackId: m.rackId,
      slotU: m.slotU,
      formFactor: m.formFactor,
      model: m.model,
    }));
    if (spec.networkDevices) {
      this.networkDevices = cloneNetworkDevices(spec.networkDevices);
    }
    if (spec.networkLinks) {
      this.networkLinks = cloneNetworkLinks(spec.networkLinks);
    }
    this.groups = spec.groups.map((g) => ({
      id: g.id,
      name: g.name,
      nodeIds: spec.machines.filter((m) => m.groupId === g.id).map((m) => m.id),
      paused: Boolean(g.paused),
      maxUnavailable: g.maxUnavailable,
    }));

    this.phases = SCENARIO_PHASES[scenarioId] ?? SCENARIO_PHASES["pending-idle-cpus"]!;
    this.currentPhaseId = this.phases[0]!.id;
    this.caption = CAPACITY_CAPTIONS.s1Start();

    // Build initial nodes & workloads
    const nodes: NodeState[] = spec.machines.map((m) => {
      const joined = m.joined !== false;
      const isCp = m.role === "control-plane";
      return {
        id: m.id,
        name: m.name,
        role: m.role,
        groupId: m.groupId,
        lifecycle: "ready",
        schedulable: joined && !isCp,
        version: spec.fromVersion,
        power: "on",
        healthLed: joined ? "green" : "off",
        capacityCpu: m.capacityCpu,
        allocatedCpu: 0,
        capacityMemoryGiB: m.capacityMemoryGiB ?? (isCp ? 32 : 128),
        allocatedMemoryGiB: 0,
        usedCpu: 0,
        usedMemoryGiB: 0,
        readyCondition: joined ? "True" : undefined,
        taints: isCp ? [TAINT_CONTROL_PLANE_NO_SCHEDULE] : [],
        joined,
      };
    });

    const workloads: WorkloadState[] = spec.workloads.map((w) => ({
      id: w.id,
      name: w.name,
      kind: w.kind,
      replicas: w.replicas,
      cpuPerReplica: w.cpuPerReplica,
      memoryPerReplicaGiB: w.memoryPerReplicaGiB,
      disruption: w.disruption ? { ...w.disruption } : undefined,
      colorIndex: w.colorIndex,
      availableReplicas: 0,
      sloTarget: w.sloTarget,
      controller: w.controller,
      resources: w.resources ? { ...w.resources } : undefined,
      hpa: w.hpa
        ? {
            ...w.hpa,
            currentCpuUtilizationPercent: 35,
            desiredReplicas: w.replicas,
          }
        : undefined,
    }));

    this.state = {
      nodes,
      workloads,
      pods: [],
      failedPods: [],
      priorityClasses: defaultBuiltInPriorityClasses(),
      quotas: [],
      limitRanges: [],
      joinTokens: [createExpiredInstallToken()],
      memoryPressureTrackers: new Map(),
      hpaTrackers: new Map(),
      leakingWorkloads: new Set(),
      shopTrafficMultiplier: 1,
      webFrontendLoadFactor: 1,
      stats: {
        nodesAdded: 0,
        evictedByPressureCount: 0,
        preemptedCount: 0,
        oomKilledCount: 0,
        totalPodPendingSeconds: 0,
        startRequestedCpuPct: 0,
        startUsedCpuPct: 0,
      },
    };

    for (const w of this.state.workloads) {
      if (w.hpa) {
        this.state.hpaTrackers.set(w.id, { workloadId: w.id });
      }
      this.availableSecondsByWorkload.set(w.id, 0);
      this.baselineRequiredHealthy.set(w.id, this.computeBaselineRequired(w));
    }

    this.initializeScenarioCluster();
    this.recomputeAllMetrics();

    const startPct = this.computeWorkerCpuPercentages();
    this.state.stats.startRequestedCpuPct = startPct.requestedPct;
    this.state.stats.startUsedCpuPct = startPct.usedPct;
  }

  private computeBaselineRequired(w: WorkloadState): number {
    if (w.sloTarget === 0) return 0;
    if (w.replicas <= 1) return w.replicas;
    if (w.disruption?.kind === "minAvailable") {
      return Math.max(1, Math.min(w.replicas, w.disruption.value));
    }
    if (w.disruption?.kind === "maxUnavailable") {
      return Math.max(1, w.replicas - w.disruption.value);
    }
    return 1;
  }

  private getDeploymentTemplateHash(workload: WorkloadState): string {
    const rev = this.templateRevisionByWorkload.get(workload.id) ?? 1;
    return computePodTemplateHash(buildDeploymentTemplateKey(workload, rev));
  }

  private getReplicaSetName(workload: WorkloadState): string {
    return `${workload.id}-${this.getDeploymentTemplateHash(workload)}`;
  }

  private podNameInUse(candidate: string): boolean {
    return (
      this.state.pods.some((p) => p.id === candidate) ||
      this.state.failedPods.some((fp) => fp.id === candidate || fp.name === candidate)
    );
  }

  /**
   * Generates deterministic Kubernetes Pod names (facts §11):
   * - StatefulSet: `<name>-<ordinal>` (`postgres-0`)
   * - DaemonSet: `<daemonset>-<5 chars>` (`cni-agent-x7k2p`)
   * - Deployment: `<deployment>-<pod-template-hash>-<5 chars>` (`web-frontend-7c9f6d5b8-q2x7k`)
   */
  private nextPodName(workload: WorkloadState): string {
    if (workload.controller === "StatefulSet") {
      const ord = this.statefulSetOrdinalByWorkload.get(workload.id) ?? 0;
      this.statefulSetOrdinalByWorkload.set(workload.id, ord + 1);
      return `${workload.id}-${ord}`;
    }
    const prefix =
      workload.controller === "DaemonSet" ? workload.id : this.getReplicaSetName(workload);
    for (let attempt = 0; attempt < 32; attempt++) {
      const candidate = `${prefix}-${generatePodSuffix(this.rng)}`;
      if (!this.podNameInUse(candidate)) {
        return candidate;
      }
    }
    return `${prefix}-${generatePodSuffix(this.rng)}`;
  }

  private getNodeAgeSecondsMap(): Map<string, number> {
    const ages = new Map<string, number>();
    for (const n of this.state.nodes) {
      if (n.joined === false) continue;
      const joinedAt = this.nodeJoinedAtByNodeId.get(n.id);
      if (joinedAt !== undefined) {
        ages.set(n.id, Math.max(0, this.clock.now - joinedAt));
      } else {
        ages.set(n.id, 12 * 86400 + Math.max(0, this.clock.now));
      }
    }
    return ages;
  }

  private makePod(params: {
    workload: WorkloadState;
    nodeId: Id | null;
    phase: CapacityPod["phase"];
    createdAtSimSeconds: number;
    remainingSeconds?: number;
    cpuRequest?: number;
    memoryRequestGiB?: number;
    cpuLimit?: number;
    memoryLimitGiB?: number;
    memoryUsageOverrideGiB?: number;
  }): CapacityPod {
    const { workload } = params;
    return {
      id: this.nextPodName(workload),
      workloadId: workload.id,
      nodeId: params.nodeId,
      phase: params.phase,
      remainingSeconds: params.remainingSeconds ?? 0,
      createdAtSimSeconds: params.createdAtSimSeconds,
      ...(params.nodeId !== null ? { scheduledAtSimSeconds: params.createdAtSimSeconds } : {}),
      leakedMemoryGiB: 0,
      memoryUsageOverrideGiB: params.memoryUsageOverrideGiB,
      oomFlashRemainingSeconds: 0,
      containerName: WORKLOAD_CONTAINER_NAMES[workload.id] ?? workload.id,
      cpuRequest: params.cpuRequest ?? workload.cpuPerReplica,
      memoryRequestGiB: params.memoryRequestGiB ?? workload.memoryPerReplicaGiB ?? 0,
      cpuLimit: params.cpuLimit ?? workload.resources?.cpuLimitPerReplica,
      memoryLimitGiB: params.memoryLimitGiB ?? workload.resources?.memoryLimitPerReplicaGiB,
    };
  }

  private placeDaemonSetsOnJoinedNodes(): void {
    const joinedNodes = this.state.nodes.filter((n) => n.joined !== false);
    for (const dsId of CAPACITY_DAEMONSET_WORKLOAD_IDS) {
      const w = this.getWorkload(dsId);
      if (!w) continue;
      w.replicas = joinedNodes.length;
      for (const node of joinedNodes) {
        const exists = this.state.pods.some(
          (p) => p.workloadId === dsId && p.nodeId === node.id,
        );
        if (!exists) {
          this.state.pods.push(
            this.makePod({
              workload: w,
              nodeId: node.id,
              phase: "running",
              createdAtSimSeconds: -86400 * 12,
            }),
          );
        }
      }
    }
  }

  private placeBaselineWorkloads(customPlacement?: readonly { workloadId: Id; nodeId: Id }[]): void {
    this.placeDaemonSetsOnJoinedNodes();
    const list = customPlacement ?? BASELINE_POD_PLACEMENT;
    for (const entry of list) {
      const w = this.getWorkload(entry.workloadId);
      if (!w) continue;
      this.state.pods.push(
        this.makePod({
          workload: w,
          nodeId: entry.nodeId,
          phase: "running",
          createdAtSimSeconds: -86400 * 12,
        }),
      );
    }
    // Sync workload.replicas to placed counts for non-DS workloads
    for (const w of this.state.workloads) {
      if (DAEMONSET_SET.has(w.id)) continue;
      const count = this.state.pods.filter((p) => p.workloadId === w.id).length;
      w.replicas = count;
    }
  }

  private initializeScenarioCluster(): void {
    if (this.scenarioId === "pending-idle-cpus" || this.scenarioId === "sale-weekend-challenge") {
      this.placeBaselineWorkloads();
      this.caption =
        this.scenarioId === "sale-weekend-challenge"
          ? CAPACITY_CAPTIONS.s8Start()
          : CAPACITY_CAPTIONS.s1Start();
      return;
    }

    if (this.scenarioId === "add-a-worker") {
      // Cluster is right-sized? Keep workers tight (~94%) with worker-6 spare, and 3 orders-api Pending.
      this.placeBaselineWorkloads();
      this.caption = CAPACITY_CAPTIONS.s2Start();
      // Immediately scale orders-api to 6 so 3 Pending pods are waiting for worker-6.
      this.scaleWorkloadInternal("orders-api", 6, [], true);
      return;
    }

    if (this.scenarioId === "memory-hog") {
      this.placeBaselineWorkloads();
      // Give one reports-batch Pod on worker-2 a Burstable over-request spike so eviction ranking
      // demonstrably evicts BestEffort image-resizer first, then Burstable over-request, NEVER Guaranteed postgres.
      const rbOnW2 = this.state.pods.find(
        (p) => p.workloadId === "reports-batch" && p.nodeId === "worker-2",
      );
      if (rbOnW2) {
        rbOnW2.memoryUsageOverrideGiB = 11; // > 8Gi request (Burstable over request)
      }
      this.state.leakingWorkloads.add("image-resizer");
      this.caption = CAPACITY_CAPTIONS.s3Start();
      return;
    }

    if (this.scenarioId === "who-gets-to-run") {
      // worker-6 is already joined and busy so ALL 7 workers (10 nodes total) are packed ~94%!
      const w6 = this.getNode("worker-6");
      if (w6) {
        w6.joined = true;
        w6.schedulable = true;
        w6.healthLed = "green";
        w6.readyCondition = "True";
      }
      const placement = [
        ...BASELINE_POD_PLACEMENT,
        // Pack worker-6 too: DS (3) + 3 × reports-batch (12) = 15 CPU (93%)
        { workloadId: "reports-batch", nodeId: "worker-6" },
        { workloadId: "reports-batch", nodeId: "worker-6" },
        { workloadId: "reports-batch", nodeId: "worker-6" },
      ];
      this.placeBaselineWorkloads(placement);
      this.caption = CAPACITY_CAPTIONS.s4Start();
      return;
    }

    if (this.scenarioId === "noisy-namespace") {
      // Start with reports-batch already right-sized to 500m / 2Gi (limit 4Gi memory) so reports namespace uses 6 CPU / 24Gi / 48Gi.
      const rb = this.getWorkload("reports-batch");
      if (rb && rb.resources) {
        rb.cpuPerReplica = 0.5;
        rb.memoryPerReplicaGiB = 2;
        rb.resources.memoryLimitPerReplicaGiB = 4;
        rb.resources.qosClass = "Burstable";
      }
      this.placeBaselineWorkloads();
      this.caption = CAPACITY_CAPTIONS.s5Start();
      return;
    }

    if (this.scenarioId === "hpa-ceiling") {
      // Leave ~10 CPU free across workers (by running 8 reports-batch instead of 12) so 5 of 7 new web-frontend Pods fit and 2 stay Pending!
      const placement = BASELINE_POD_PLACEMENT.filter((e, idx) => {
        // Drop 4 reports-batch pods (one from worker-0, worker-1, worker-2, worker-3 -> 4 × 4 = 16 CPU -> wait, drop 2 reports-batch = 8 CPU + 2×1 free = 10 CPU for 5 pods of 2 CPU!)
        if (e.workloadId === "reports-batch" && (idx === 0 || idx === 2 || idx === 4)) {
          return false; // frees 4 CPU on worker-0, worker-1, worker-2 -> 4.5, 5.0, 5.0 free -> 2+2+2 = 6 pods? Let's make exact 5 slots of 2 CPU!
        }
        return true;
      });
      // Adjust: removing 3 reports-batch (from worker-0, worker-1, worker-2) leaves:
      // worker-0: 4.5 free (fits 2), worker-1: 5.0 free (fits 2), worker-2: 5.0 free (fits 2) -> 6 pods fit.
      // Instead remove 2 reports-batch (worker-1, worker-2) + 1 catalog (worker-5) ->
      // worker-1: 5.0 free (fits 2), worker-2: 5.0 free (fits 2), worker-5: 2.0 free (fits 1) -> EXACTLY 5 pods fit, 2 stay Pending!
      void placement;
      let removedW1 = false;
      let removedW2 = false;
      let removedCat = false;
      const tunedPlacement = BASELINE_POD_PLACEMENT.filter((e) => {
        if (e.workloadId === "reports-batch" && e.nodeId === "worker-1" && !removedW1) {
          removedW1 = true;
          return false;
        }
        if (e.workloadId === "reports-batch" && e.nodeId === "worker-2" && !removedW2) {
          removedW2 = true;
          return false;
        }
        if (e.workloadId === "catalog" && e.nodeId === "worker-5" && !removedCat) {
          removedCat = true;
          return false;
        }
        return true;
      });
      this.placeBaselineWorkloads(tunedPlacement);
      // Ramp traffic so web-frontend CPU usage drives HPA 3 -> 7 -> 10 (and at 8 running Pods = ~130%/70%)
      this.state.webFrontendLoadFactor = 14.8; // total demand ~14.8 * 0.7 = 10.36 * 2 -> distributed across running pods
      this.caption = CAPACITY_CAPTIONS.s6Start();
      return;
    }

    if (this.scenarioId === "maintenance-no-headroom") {
      // Place 2 web-frontend Pods on worker-4 (and 1 on worker-0) so draining worker-4 evicts 1 into Pending and blocks on the 2nd!
      const placement = BASELINE_POD_PLACEMENT.map((e) => {
        if (e.workloadId === "web-frontend" && e.nodeId === "worker-1") {
          return { workloadId: "orders-api", nodeId: "worker-1" };
        }
        if (e.workloadId === "orders-api" && e.nodeId === "worker-4") {
          return { workloadId: "web-frontend", nodeId: "worker-4" };
        }
        return e;
      });
      this.placeBaselineWorkloads(placement);
      this.caption = CAPACITY_CAPTIONS.s7Start();
      return;
    }

    this.placeBaselineWorkloads();
  }

  private getNode(id: Id): NodeState | undefined {
    return this.state.nodes.find((n) => n.id === id);
  }

  private getWorkload(id: Id): WorkloadState | undefined {
    return this.state.workloads.find((w) => w.id === id);
  }

  private workloadsById(): Map<Id, WorkloadState> {
    return new Map(this.state.workloads.map((w) => [w.id, w]));
  }

  private getPodUsage(pod: CapacityPod): { cpu: number; memoryGiB: number } {
    const w = this.getWorkload(pod.workloadId);
    if (!w || !w.resources || pod.phase === "pending" || pod.phase === "crashed") {
      return { cpu: 0, memoryGiB: 0 };
    }
    let cpu = w.resources.cpuUsagePerReplica;
    if (pod.workloadId === "web-frontend" && this.state.webFrontendLoadFactor > 1) {
      // Total incoming web traffic is shared across running web-frontend pods.
      const runningCount = Math.max(
        1,
        this.state.pods.filter(
          (p) => p.workloadId === "web-frontend" && p.phase === "running" && p.nodeId !== null,
        ).length,
      );
      // Target total CPU load = 20.8 CPU so at 8 running pods each uses 2.6 CPU (130% of 2 CPU request),
      // and at 15 running pods each uses 1.39 CPU (~69% of 2 CPU request!).
      const totalWebLoad = 20.8 * (this.state.webFrontendLoadFactor / 14.8);
      cpu = Math.min(w.resources.cpuLimitPerReplica ?? 4, totalWebLoad / runningCount);
    } else if (w.resources.namespace === "shop") {
      cpu = Math.min(
        w.resources.cpuLimitPerReplica ?? cpu * 4,
        cpu * this.state.shopTrafficMultiplier,
      );
    }

    const baseMem = pod.memoryUsageOverrideGiB ?? w.resources.memoryUsagePerReplicaGiB;
    const memoryGiB = baseMem + pod.leakedMemoryGiB;
    return { cpu, memoryGiB };
  }

  private recomputeAllMetrics(): void {
    recomputeCapacityAllocations(this.state.nodes, this.state.pods);

    // Recompute live CPU & memory usage on every joined node.
    const usedCpuByNode = new Map<Id, number>();
    const usedMemByNode = new Map<Id, number>();

    for (const pod of this.state.pods) {
      if (pod.nodeId === null || pod.phase === "pending") continue;
      const u = this.getPodUsage(pod);
      usedCpuByNode.set(pod.nodeId, (usedCpuByNode.get(pod.nodeId) ?? 0) + u.cpu);
      usedMemByNode.set(pod.nodeId, (usedMemByNode.get(pod.nodeId) ?? 0) + u.memoryGiB);
    }

    for (const node of this.state.nodes) {
      if (node.joined === false) {
        node.usedCpu = 0;
        node.usedMemoryGiB = 0;
        continue;
      }
      if (node.lifecycle === "rebooting" || node.lifecycle === "post" || node.lifecycle === "failed") {
        node.usedCpu = 0;
        node.usedMemoryGiB = 0;
        continue;
      }
      const sysCpu =
        node.role === "control-plane"
          ? NODE_SYSTEM_OVERHEAD.controlPlaneCpu
          : NODE_SYSTEM_OVERHEAD.workerCpu;
      const sysMem =
        node.role === "control-plane"
          ? NODE_SYSTEM_OVERHEAD.controlPlaneMemoryGiB
          : NODE_SYSTEM_OVERHEAD.workerMemoryGiB;
      node.usedCpu = Number(
        Math.min(node.capacityCpu, sysCpu + (usedCpuByNode.get(node.id) ?? 0)).toFixed(3),
      );
      node.usedMemoryGiB = Number(
        Math.min(
          node.capacityMemoryGiB ?? 128,
          sysMem + (usedMemByNode.get(node.id) ?? 0),
        ).toFixed(6),
      );
    }

    // Recompute workload availableReplicas.
    const unavailableNodes = new Set<Id>(
      this.state.nodes
        .filter(
          (n) =>
            n.joined === false ||
            n.lifecycle === "failed" ||
            n.lifecycle === "rebooting" ||
            n.lifecycle === "post" ||
            n.lifecycle === "not-ready",
        )
        .map((n) => n.id),
    );
    const runningCounts = new Map<Id, number>();
    for (const pod of this.state.pods) {
      if (pod.phase === "running" && pod.nodeId !== null && !unavailableNodes.has(pod.nodeId)) {
        runningCounts.set(pod.workloadId, (runningCounts.get(pod.workloadId) ?? 0) + 1);
      }
    }
    for (const w of this.state.workloads) {
      w.availableReplicas = runningCounts.get(w.id) ?? 0;
    }
  }

  private computeWorkerCpuPercentages(): { requestedPct: number; usedPct: number } {
    const workers = this.state.nodes.filter((n) => n.role === "worker" && n.joined !== false);
    const totalCap = workers.reduce((s, n) => s + n.capacityCpu, 0);
    const totalReq = workers.reduce((s, n) => s + n.allocatedCpu, 0);
    const totalUsed = workers.reduce((s, n) => s + (n.usedCpu ?? 0), 0);
    return {
      requestedPct: totalCap > 0 ? Math.round((totalReq / totalCap) * 100) : 0,
      usedPct: totalCap > 0 ? Math.round((totalUsed / totalCap) * 100) : 0,
    };
  }

  private pushLog(
    text: string,
    options: { kind?: "command" | "output"; shellPrompt?: string; level?: LogLine["level"] } = {},
  ): void {
    this.logLines.push({
      at: this.clock.now,
      text,
      level: options.level ?? "info",
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.shellPrompt ? { shellPrompt: options.shellPrompt } : {}),
    });
    if (this.logLines.length > MAX_LOG_LINES) {
      this.logLines = this.logLines.slice(this.logLines.length - MAX_LOG_LINES);
    }
  }

  private runShellCommand(nodeId: Id, command: string, outputLines: readonly string[], level: LogLine["level"] = "info"): void {
    const prompt = `admin@${nodeId}:~$`;
    this.pushLog(command, { kind: "command", shellPrompt: prompt });
    for (const line of outputLines) {
      this.pushLog(line, { kind: "output", level });
    }
  }

  private setPhase(phaseId: Id, events: SimEvent[]): void {
    if (this.currentPhaseId === phaseId) return;
    this.currentPhaseId = phaseId;
    events.push({ type: "phase-changed", at: this.clock.now, phaseId });
  }

  private setCaption(caption: Caption, events: SimEvent[]): void {
    this.caption = caption;
    events.push({ type: "caption", at: this.clock.now, caption });
  }

  private fireAlert(alert: Omit<AlertState, "firedAtSimSeconds">, events: SimEvent[]): void {
    if (this.alerts.some((a) => a.id === alert.id)) return;
    const full: AlertState = { ...alert, firedAtSimSeconds: this.clock.now };
    this.alerts.push(full);
    events.push({ type: "alert-fired", at: this.clock.now, alert: full });
  }

  private resolveAlert(alertId: Id, events: SimEvent[]): void {
    const idx = this.alerts.findIndex((a) => a.id === alertId);
    if (idx === -1) return;
    this.alerts.splice(idx, 1);
    events.push({ type: "alert-resolved", at: this.clock.now, alertId });
  }

  private recordMistake(decisionId: Id, note: string): void {
    this.mistakes.push({ decisionId, note });
  }

  private recordDebrief(title: string, body: string): void {
    this.debriefNotes.push({ title, body });
  }

  private offerDecision(decision: Decision, events: SimEvent[]): void {
    if (this.mode === "walkthrough") {
      // Auto-run the recommended option after a brief presenter beat (zero modal stalls in walkthrough mode).
      const recommended = decision.options[0];
      if (recommended) {
        this.pendingWalkthroughAction = {
          decision,
          optionId: recommended.id,
          remainingSeconds: 10,
        };
      }
      return;
    }
    this.pendingDecision = decision;
    this.stalled = true;
    events.push({ type: "decision-required", at: this.clock.now, decision });
  }

  private clearDecision(): void {
    this.pendingDecision = undefined;
    this.stalled = false;
  }

  /** Creates a new Pod for `workloadId` passing through LimitRange/ResourceQuota admission and the scheduler. */
  private createPodViaReplicaSet(
    workload: WorkloadState,
    events: SimEvent[],
    options: { missingSpecs?: boolean; quiet?: boolean } = {},
  ): CapacityPod | undefined {
    const ns = workload.resources?.namespace ?? "default";
    const podName = this.nextPodName(workload);
    const containerName = WORKLOAD_CONTAINER_NAMES[workload.id] ?? workload.id;
    const wMap = this.workloadsById();

    const admission = evaluatePodAdmission({
      spec: {
        podName,
        namespace: ns,
        containerName,
        cpuRequest: options.missingSpecs ? undefined : workload.cpuPerReplica,
        memoryRequestGiB: options.missingSpecs ? undefined : workload.memoryPerReplicaGiB,
        cpuLimit: options.missingSpecs ? undefined : workload.resources?.cpuLimitPerReplica,
        memoryLimitGiB: options.missingSpecs ? undefined : workload.resources?.memoryLimitPerReplicaGiB,
      },
      quotas: this.state.quotas,
      limitRanges: this.state.limitRanges,
      pods: this.state.pods,
      workloadsById: wMap,
    });

    if (!admission.admitted && admission.errorMessage) {
      const rsName = this.getReplicaSetName(workload);
      this.rsFailures.push({
        namespace: ns,
        workloadId: workload.id,
        replicaSetName: rsName,
        atSimSeconds: this.clock.now,
        message: admission.errorMessage,
      });
      if (!options.quiet) {
        this.pushLog(formatReplicaSetFailedCreateEvent(admission.errorMessage), {
          kind: "output",
          level: "warning",
        });
      }
      return undefined;
    }

    const pod: CapacityPod = {
      id: podName,
      workloadId: workload.id,
      nodeId: null,
      phase: "pending",
      remainingSeconds: 0,
      createdAtSimSeconds: this.clock.now,
      leakedMemoryGiB: 0,
      oomFlashRemainingSeconds: 0,
      containerName,
      cpuRequest: admission.cpuRequest,
      memoryRequestGiB: admission.memoryRequestGiB,
      cpuLimit: admission.cpuLimit,
      memoryLimitGiB: admission.memoryLimitGiB,
    };

    this.state.pods.push(pod);
    this.trySchedulePod(pod, events, options.quiet);
    return pod;
  }

  /** Runs request-based scheduling (and preemption if eligible) for a single pending Pod. */
  private trySchedulePod(pod: CapacityPod, events: SimEvent[], quiet = false): boolean {
    const wMap = this.workloadsById();
    const workload = wMap.get(pod.workloadId);
    if (!workload) return false;

    recomputeCapacityAllocations(this.state.nodes, this.state.pods);
    const fit = evaluatePodScheduling({
      pod,
      workload,
      nodes: this.state.nodes,
      pods: this.state.pods,
      workloadsById: wMap,
      priorityClasses: this.state.priorityClasses,
      daemonSetWorkloadIds: DAEMONSET_SET,
    });

    if (fit.fitNode) {
      pod.nodeId = fit.fitNode.id;
      pod.phase = "starting";
      pod.reason = undefined;
      pod.nominatedNodeId = undefined;
      pod.scheduledAtSimSeconds = this.clock.now;
      pod.firstFailedSchedulingAtSimSeconds = undefined;
      pod.lastFailedSchedulingAtSimSeconds = undefined;
      pod.failedSchedulingCount = undefined;
      pod.remainingSeconds = KUBERNETES_CAPACITY_TIMINGS.podStartingSeconds;
      recomputeCapacityAllocations(this.state.nodes, this.state.pods);
      events.push({ type: "pod-scheduled", at: this.clock.now, podId: pod.id, toNodeId: fit.fitNode.id });
      if (!quiet) {
        const ns = workload.resources?.namespace ?? "default";
        this.pushLog(formatScheduledEvent(ns, pod.id, fit.fitNode.name), { kind: "output" });
      }
      return true;
    }

    // Check preemption plan if not already nominated
    if (fit.preemptionPlan && !pod.nominatedNodeId) {
      const { node, victims } = fit.preemptionPlan;
      pod.nominatedNodeId = node.id;
      pod.reason = fit.failedSchedulingMessage;
      for (const victim of victims) {
        victim.phase = "terminating";
        victim.remainingSeconds = KUBERNETES_CAPACITY_TIMINGS.preemptionGraceSeconds;
        victim.preemptedByPodId = pod.id;
        this.state.stats.preemptedCount++;
        events.push({
          type: "pod-evicted",
          at: this.clock.now,
          podId: victim.id,
          fromNodeId: node.id,
          reason: "preemption",
        });
        if (!quiet) {
          this.pushLog(formatPreemptedEvent(node.name), { kind: "output", level: "warning" });
        }
      }
      return false;
    }

    const wasAlreadyPendingWithReason = pod.phase === "pending" && pod.reason !== undefined;
    pod.phase = "pending";
    pod.reason = fit.failedSchedulingMessage;
    if (pod.firstFailedSchedulingAtSimSeconds === undefined) {
      pod.firstFailedSchedulingAtSimSeconds = this.clock.now;
      pod.failedSchedulingCount = 1;
    } else if (this.clock.now > (pod.lastFailedSchedulingAtSimSeconds ?? -Infinity)) {
      pod.failedSchedulingCount = (pod.failedSchedulingCount ?? 1) + 1;
    }
    pod.lastFailedSchedulingAtSimSeconds = this.clock.now;
    if (!wasAlreadyPendingWithReason) {
      events.push({ type: "pod-pending", at: this.clock.now, podId: pod.id });
    }
    return false;
  }

  /** Scales a Deployment workload up or down cleanly (respecting quotas on creation). */
  private scaleWorkloadInternal(
    workloadId: Id,
    targetReplicas: number,
    events: SimEvent[],
    quiet = false,
  ): void {
    const workload = this.getWorkload(workloadId);
    if (!workload) return;
    const clamped = Math.max(0, Math.floor(targetReplicas));
    workload.replicas = clamped;

    const current = this.state.pods.filter(
      (p) => p.workloadId === workloadId && p.phase !== "terminating",
    );
    if (current.length < clamped) {
      const toAdd = clamped - current.length;
      for (let i = 0; i < toAdd; i++) {
        this.createPodViaReplicaSet(workload, events, { quiet });
      }
    } else if (current.length > clamped) {
      let toRemove = current.length - clamped;
      // Remove Pending/Crashed pods first, then starting, then running.
      const order: Record<CapacityPod["phase"], number> = {
        pending: 0,
        crashed: 1,
        starting: 2,
        terminating: 3,
        evacuating: 4,
        running: 5,
      };
      const sorted = [...current].sort((a, b) => order[a.phase] - order[b.phase]);
      const removeIds = new Set<Id>();
      for (const p of sorted) {
        if (toRemove <= 0) break;
        removeIds.add(p.id);
        toRemove--;
      }
      this.state.pods = this.state.pods.filter((p) => !removeIds.has(p.id));
      recomputeCapacityAllocations(this.state.nodes, this.state.pods);
      this.schedulePendingQueue(events);
    }

    this.recomputeAllMetrics();
  }

  /** Schedules all Pending Pods in strict priority-queue order. */
  private schedulePendingQueue(events: SimEvent[]): void {
    const wMap = this.workloadsById();
    const pending = sortPendingQueue(
      this.state.pods.filter((p) => p.phase === "pending"),
      wMap,
    );
    for (const pod of pending) {
      this.trySchedulePod(pod, events);
    }
  }

  /** Updates resource requests/limits on a Deployment and rolls its Pods cleanly. */
  private updateWorkloadResourcesAndRoll(
    workloadId: Id,
    updates: {
      cpuRequest?: number;
      memoryRequestGiB?: number;
      cpuLimit?: number;
      memoryLimitGiB?: number;
    },
    events: SimEvent[],
  ): void {
    const w = this.getWorkload(workloadId);
    if (!w || !w.resources) return;
    if (updates.cpuRequest !== undefined) w.cpuPerReplica = updates.cpuRequest;
    if (updates.memoryRequestGiB !== undefined) w.memoryPerReplicaGiB = updates.memoryRequestGiB;
    if (updates.cpuLimit !== undefined) w.resources.cpuLimitPerReplica = updates.cpuLimit;
    if (updates.memoryLimitGiB !== undefined) w.resources.memoryLimitPerReplicaGiB = updates.memoryLimitGiB;

    w.resources.qosClass = deriveQosClass({
      cpuRequest: w.cpuPerReplica,
      memoryRequestGiB: w.memoryPerReplicaGiB ?? 0,
      cpuLimit: w.resources.cpuLimitPerReplica,
      memoryLimitGiB: w.resources.memoryLimitPerReplicaGiB,
    });

    // Bump Deployment template revision so rolled Pods get a NEW `<pod-template-hash>` (facts §11).
    const nextRev = (this.templateRevisionByWorkload.get(workloadId) ?? 1) + 1;
    this.templateRevisionByWorkload.set(workloadId, nextRev);

    // Roll existing Pods: replace with new ReplicaSet Pod names, updated template requests/limits,
    // and clean runtime state (simulating Deployment rolling replacement over podStartingSeconds).
    for (const p of this.state.pods) {
      if (p.workloadId !== workloadId) continue;
      if (w.controller === "Deployment") {
        p.id = this.nextPodName(w);
      }
      p.createdAtSimSeconds = this.clock.now;
      p.scheduledAtSimSeconds = p.nodeId !== null ? this.clock.now : undefined;
      p.firstFailedSchedulingAtSimSeconds = undefined;
      p.lastFailedSchedulingAtSimSeconds = undefined;
      p.failedSchedulingCount = undefined;
      p.firstOomAtSimSeconds = undefined;
      p.lastOomAtSimSeconds = undefined;
      p.cpuRequest = w.cpuPerReplica;
      p.memoryRequestGiB = w.memoryPerReplicaGiB ?? 0;
      p.cpuLimit = w.resources.cpuLimitPerReplica;
      p.memoryLimitGiB = w.resources.memoryLimitPerReplicaGiB;
      p.leakedMemoryGiB = 0;
      p.memoryUsageOverrideGiB = undefined;
      p.crashCount = undefined;
      p.restartAtSimSeconds = undefined;
      p.statusText = undefined;
      p.lastTerminationReason = undefined;
      if (p.nodeId !== null) {
        p.phase = "starting";
        p.remainingSeconds = KUBERNETES_CAPACITY_TIMINGS.podStartingSeconds;
      }
    }

    recomputeCapacityAllocations(this.state.nodes, this.state.pods);
    this.schedulePendingQueue(events);
    this.recomputeAllMetrics();
  }

  /** Starts joining worker-6 using `token`. */
  private startWorker6Join(token: InternalJoinToken, unsafeSkipCa: boolean, events: SimEvent[]): void {
    const cmd = unsafeSkipCa
      ? formatUnsafeJoinCommand(token)
      : `sudo ${formatPrintJoinCommand(token)}`;
    this.runShellCommand("worker-6", cmd, formatSuccessfulWorkerJoinOutput());
    this.pushLog(
      "# worker-6 joined as NotReady — waiting for the network plugin (CNI) Pod to start",
      { kind: "output" },
    );

    const w6 = this.getNode("worker-6");
    if (w6) {
      this.nodeJoinedAtByNodeId.set("worker-6", this.clock.now);
      w6.joined = true;
      w6.lifecycle = "not-ready";
      w6.schedulable = false;
      w6.readyCondition = "False";
      w6.healthLed = "amber";
      w6.taints = [TAINT_NOT_READY_NO_SCHEDULE];
      w6.activity = "starting CNI agent";
      events.push({ type: "node-lifecycle", at: this.clock.now, nodeId: w6.id, from: "ready", to: "not-ready" });
    }

    // Create DaemonSet Pods on worker-6 in "starting" phase.
    for (const dsId of CAPACITY_DAEMONSET_WORKLOAD_IDS) {
      const ds = this.getWorkload(dsId);
      if (!ds) continue;
      ds.replicas = this.state.nodes.filter((n) => n.joined !== false).length;
      const pod = this.makePod({
        workload: ds,
        nodeId: "worker-6",
        phase: "starting",
        createdAtSimSeconds: this.clock.now,
        remainingSeconds: KUBERNETES_CAPACITY_TIMINGS.joinNodeReadySeconds,
      });
      this.state.pods.push(pod);
      events.push({ type: "pod-scheduled", at: this.clock.now, podId: pod.id, toNodeId: "worker-6" });
    }

    this.state.stats.nodesAdded++;
    this.workerJoin = {
      inProgress: true,
      elapsed: 0,
      phase: "waiting-cni",
      tokenUsed: token,
      unsafeSkipCa,
    };
    this.recomputeAllMetrics();
  }

  /** Starts draining a worker node (Scenario 7) reusing lesson 3's PDB retry semantics. */
  private startNodeDrain(nodeId: Id, disableEviction: boolean, events: SimEvent[]): void {
    const node = this.getNode(nodeId);
    if (!node) return;
    const prev = node.lifecycle;
    node.lifecycle = "draining";
    node.schedulable = false;
    node.healthLed = "amber";
    node.activity = "draining";
    events.push({ type: "node-lifecycle", at: this.clock.now, nodeId, from: prev, to: "draining" });

    this.drain = {
      nodeId,
      active: true,
      disableEviction,
      retryTimer: 0,
      blockedEventEmitted: false,
      blockedCount: 0,
      waitingForDimmSwap: false,
      dimmRemaining: 0,
    };

    this.attemptDrainPass(events);
  }

  private attemptDrainPass(events: SimEvent[]): void {
    if (!this.drain.active) return;
    const nodeId = this.drain.nodeId;
    const wMap = this.workloadsById();
    const podsOnNode = this.state.pods.filter(
      (p) => p.nodeId === nodeId && !DAEMONSET_SET.has(p.workloadId),
    );

    if (podsOnNode.length === 0) {
      // Drain finished!
      this.drain.active = false;
      this.resolveAlert("drain-pdb-blocked", events);
      const node = this.getNode(nodeId);
      if (node) {
        const prev = node.lifecycle;
        node.lifecycle = "rebooting";
        node.power = "off";
        node.healthLed = "off";
        node.activity = "DIMM replacement";
        events.push({ type: "node-lifecycle", at: this.clock.now, nodeId, from: prev, to: "rebooting" });
      }
      this.drain.waitingForDimmSwap = true;
      this.drain.dimmRemaining = KUBERNETES_CAPACITY_TIMINGS.dimmSwapSeconds;
      this.pushLog(`# ${nodeId} drained — powering off to replace the faulty DIMM (about 90s)`, {
        kind: "output",
      });
      return;
    }

    let anyBlocked = false;
    for (const pod of podsOnNode) {
      if (pod.phase === "terminating") continue;
      const w = wMap.get(pod.workloadId);
      if (!w) continue;
      const check = this.drain.disableEviction
        ? { allowed: true }
        : canEvictPod(pod, w, this.state.pods);

      if (check.allowed) {
        pod.phase = "terminating";
        pod.remainingSeconds = KUBERNETES_CAPACITY_TIMINGS.podTerminatingSeconds;
        events.push({
          type: "pod-evicted",
          at: this.clock.now,
          podId: pod.id,
          fromNodeId: nodeId,
          reason: "drain",
        });
        if (this.drain.disableEviction) {
          this.pushLog(`# Deleted pod ${pod.id} (bypassed PDB via --disable-eviction)`, {
            kind: "output",
            level: "warning",
          });
        } else {
          this.pushLog(`# Evicting pod ${w.resources?.namespace ?? "default"}/${pod.id}`, {
            kind: "output",
          });
        }
        this.recomputeAllMetrics();
      } else {
        anyBlocked = true;
        this.drain.blockedCount++;
        const ns = w.resources?.namespace ?? "default";
        const retryLine = formatDrainPdbRetryLine(pod.id, ns);
        this.pushLog(retryLine, { kind: "output", level: "warning" });
        if (!this.drain.blockedEventEmitted) {
          this.drain.blockedEventEmitted = true;
          events.push({
            type: "drain-blocked",
            at: this.clock.now,
            nodeId,
            workloadId: w.id,
            reason: retryLine,
          });
          this.fireAlert(
            {
              id: "drain-pdb-blocked",
              name: "Drain blocked by a PodDisruptionBudget",
              severity: "warning",
              message: retryLine,
              nodeId,
            },
            events,
          );
        }
      }
    }

    if (anyBlocked) {
      this.drain.retryTimer = KUBERNETES_CAPACITY_TIMINGS.drainRetryIntervalSeconds;
    }
  }

  /** Steps core physics by `dt` seconds (dt <= 5s). */
  private stepPhysics(dt: number, events: SimEvent[]): void {
    this.clock.advance(dt);
    const now = this.clock.now;

    // 1. Track availability & Pending pod-seconds
    this.totalTrackedSeconds += dt;
    for (const w of this.state.workloads) {
      const needed = this.baselineRequiredHealthy.get(w.id) ?? 0;
      const ok = needed === 0 || w.availableReplicas >= needed;
      const prev = this.availableSecondsByWorkload.get(w.id) ?? 0;
      this.availableSecondsByWorkload.set(w.id, prev + (ok ? dt : 0));
    }
    const pendingCount = this.state.pods.filter((p) => p.phase === "pending").length;
    this.state.stats.totalPodPendingSeconds += pendingCount * dt;

    // 2. Update token expirations
    updateTokenExpirations(this.state.joinTokens, now);

    // 3. Handle optional worker-2 reboot trap recovery
    if (this.worker2RebootTimer > 0) {
      this.worker2RebootTimer -= dt;
      if (this.worker2RebootTimer <= 0) {
        const w2 = this.getNode("worker-2");
        if (w2 && w2.lifecycle === "rebooting") {
          w2.lifecycle = "ready";
          w2.power = "on";
          w2.healthLed = "green";
          w2.schedulable = true;
          w2.readyCondition = "True";
          delete w2.activity;
          events.push({ type: "node-lifecycle", at: now, nodeId: w2.id, from: "rebooting", to: "ready" });
        }
      }
    }

    // 4. Advance worker-6 join CNI readiness
    if (this.workerJoin.inProgress && this.workerJoin.phase === "waiting-cni") {
      this.workerJoin.elapsed += dt;
      if (this.workerJoin.elapsed >= KUBERNETES_CAPACITY_TIMINGS.joinNodeReadySeconds - 1e-6) {
        const w6 = this.getNode("worker-6");
        if (w6) {
          w6.lifecycle = "ready";
          w6.schedulable = true;
          w6.readyCondition = "True";
          w6.healthLed = "green";
          w6.taints = (w6.taints ?? []).filter((t) => t !== TAINT_NOT_READY_NO_SCHEDULE);
          delete w6.activity;
          events.push({ type: "node-lifecycle", at: now, nodeId: w6.id, from: "not-ready", to: "ready" });
        }
        this.workerJoin.inProgress = false;
        this.workerJoin.phase = "done";
        this.runShellCommand(
          "cp-0",
          "kubectl get nodes",
          formatCapacityGetNodes(this.state.nodes, {
            ageSecondsByNodeId: this.getNodeAgeSecondsMap(),
          }),
        );
        this.schedulePendingQueue(events);
      }
    }

    // 5. Advance memory leaks & check OOM kills (memory limit exceeded)
    const wMap = this.workloadsById();
    for (const pod of this.state.pods) {
      if (pod.phase === "running" && pod.nodeId !== null && this.state.leakingWorkloads.has(pod.workloadId)) {
        const leakDelta = KUBERNETES_CAPACITY_TIMINGS.memoryLeakRateGiBPerSec * dt;
        if (pod.memoryLimitGiB === undefined) {
          // Cap unbounded RSS at physical RAM minus observed eviction threshold (~87432Ki < 100Mi)
          // so available memory is strictly just under 100Mi (never 0Ki) and container usage
          // sums consistently with the node's total memory (facts §11).
          const node = this.getNode(pod.nodeId);
          if (node) {
            const capMem = node.capacityMemoryGiB ?? 128;
            const sysMem =
              node.role === "control-plane"
                ? NODE_SYSTEM_OVERHEAD.controlPlaneMemoryGiB
                : NODE_SYSTEM_OVERHEAD.workerMemoryGiB;
            let otherMem = sysMem;
            for (const other of this.state.pods) {
              if (other.id === pod.id || other.nodeId !== node.id || other.phase === "pending") {
                continue;
              }
              otherMem += this.getPodUsage(other).memoryGiB;
            }
            const w = wMap.get(pod.workloadId);
            const baseMem = pod.memoryUsageOverrideGiB ?? w?.resources?.memoryUsagePerReplicaGiB ?? 0;
            const maxLeak = Math.max(0, capMem - TARGET_EVICTION_AVAILABLE_GIB - otherMem - baseMem);
            pod.leakedMemoryGiB = Math.min(pod.leakedMemoryGiB + leakDelta, maxLeak);
          } else {
            pod.leakedMemoryGiB += leakDelta;
          }
        } else {
          pod.leakedMemoryGiB += leakDelta;
        }
        const usage = this.getPodUsage(pod);
        if (pod.memoryLimitGiB !== undefined && usage.memoryGiB > pod.memoryLimitGiB) {
          // Kernel OOM kill inside container limit (facts §4)!
          pod.phase = "crashed";
          pod.crashCount = (pod.crashCount ?? 0) + 1;
          if (pod.firstOomAtSimSeconds === undefined) {
            pod.firstOomAtSimSeconds = now;
          }
          pod.lastOomAtSimSeconds = now;
          pod.lastTerminationReason = "OOMKilled";
          pod.statusText = "OOMKilled";
          pod.oomFlashRemainingSeconds = 3;
          const backoff = computeOomBackoffSeconds(
            pod.crashCount,
            KUBERNETES_CAPACITY_TIMINGS.oomBackoffInitialSeconds,
            KUBERNETES_CAPACITY_TIMINGS.oomBackoffMaxSeconds,
          );
          pod.restartAtSimSeconds = now + backoff;
          pod.leakedMemoryGiB = 0;
          this.state.stats.oomKilledCount++;
          this.s3OomObserved = true;
          if (this.s3OomObservedAt === undefined) {
            this.s3OomObservedAt = now;
          }
          events.push({
            type: "pod-crashed",
            at: now,
            podId: pod.id,
            nodeId: pod.nodeId,
            crashCount: pod.crashCount,
            reason: "OOMKilled",
          });
          const ns = wMap.get(pod.workloadId)?.resources?.namespace ?? "default";
          this.pushLog(formatOomBackOffEvent(pod.containerName, pod.id, ns), {
            kind: "output",
            level: "warning",
          });
        }
      } else if (pod.phase === "crashed") {
        if (pod.oomFlashRemainingSeconds > 0) {
          pod.oomFlashRemainingSeconds -= dt;
          if (pod.oomFlashRemainingSeconds <= 0) {
            pod.statusText = "CrashLoopBackOff";
          }
        }
        if (pod.restartAtSimSeconds !== undefined && now >= pod.restartAtSimSeconds - 1e-6) {
          pod.phase = "running";
          pod.statusText = undefined;
          pod.restartAtSimSeconds = undefined;
          pod.leakedMemoryGiB = 0;
        }
      }
    }

    // 6. Advance terminating Pods (preemption / drain) & starting Pods
    const podsToRecreate: WorkloadState[] = [];
    const remainingPods: CapacityPod[] = [];
    for (const pod of this.state.pods) {
      if (pod.phase === "terminating") {
        pod.remainingSeconds -= dt;
        if (pod.remainingSeconds <= 0) {
          const w = wMap.get(pod.workloadId);
          if (w && !DAEMONSET_SET.has(w.id)) {
            // Replacement will be created by Deployment controller if below desired replicas
            podsToRecreate.push(w);
          }
          continue; // remove terminated pod
        }
      } else if (pod.phase === "starting") {
        pod.remainingSeconds -= dt;
        if (pod.remainingSeconds <= 0) {
          pod.phase = "running";
          pod.remainingSeconds = 0;
          pod.reason = undefined;
        }
      }
      remainingPods.push(pod);
    }
    this.state.pods = remainingPods;

    // Schedule waiting high-priority / nominated Pods FIRST into newly freed slots
    // before recreating lower-priority Deployment victims (matches kube-scheduler nominatedNodeName).
    recomputeCapacityAllocations(this.state.nodes, this.state.pods);
    this.schedulePendingQueue(events);

    // Recreate missing replicas from Deployments/StatefulSets that lost a Pod
    for (const w of podsToRecreate) {
      const activeCount = this.state.pods.filter((p) => p.workloadId === w.id).length;
      if (activeCount < w.replicas) {
        this.createPodViaReplicaSet(w, events);
      }
    }

    recomputeCapacityAllocations(this.state.nodes, this.state.pods);
    this.schedulePendingQueue(events);

    // 7. Recompute live node CPU/memory usage before kubelet housekeeping & HPA
    this.recomputeAllMetrics();

    // 8. Kubelet 10s housekeeping for memory pressure (facts §5)
    this.housekeepingAccumulator += dt;
    if (this.housekeepingAccumulator >= KUBERNETES_CAPACITY_TIMINGS.kubeletHousekeepingSeconds - 1e-6) {
      this.housekeepingAccumulator %= KUBERNETES_CAPACITY_TIMINGS.kubeletHousekeepingSeconds;

      // In Scenario 3, right after image-resizer is evicted from worker-2, simulate a brief second pressure
      // pulse if s3SecondEvictionPending so the Burstable over-request pod is evicted next (while postgres stays safe).
      if (this.s3SecondEvictionPending) {
        this.s3SecondEvictionPending = false;
        const w2 = this.getNode("worker-2");
        if (w2 && w2.capacityMemoryGiB) {
          w2.usedMemoryGiB = w2.capacityMemoryGiB - 0.05; // ~51Mi available (< 100Mi)
        }
      }

      const hk = runMemoryPressureHousekeeping({
        simSeconds: now,
        nodes: this.state.nodes,
        pods: this.state.pods,
        workloadsById: wMap,
        daemonSetWorkloadIds: DAEMONSET_SET,
        trackers: this.state.memoryPressureTrackers,
        thresholdGiB: KUBERNETES_CAPACITY_TIMINGS.memoryEvictionThresholdGiB,
        transitionPeriodSeconds: KUBERNETES_CAPACITY_TIMINGS.evictionPressureTransitionSeconds,
        getPodMemoryUseGiB: (p) => this.getPodUsage(p).memoryGiB,
      });

      for (const nodeId of hk.pressureEnteredNodeIds) {
        this.pushLog(formatEvictionThresholdMetEvent(), { kind: "output", level: "warning" });
        this.fireAlert(
          {
            id: `memory-pressure-${nodeId}`,
            name: "MemoryPressure",
            severity: "warning",
            message: `${nodeId}: kubelet has insufficient memory available`,
            nodeId,
          },
          events,
        );
      }

      for (const ev of hk.evicted) {
        // Evicted Pod leaves snapshot.pods and enters snapshot.capacity.failedPods (facts §5 + contract).
        this.state.pods = this.state.pods.filter((p) => p.id !== ev.pod.id);
        this.state.failedPods.push(ev.failedPodInfo);
        this.state.stats.evictedByPressureCount++;
        events.push({
          type: "pod-evicted",
          at: now,
          podId: ev.pod.id,
          fromNodeId: ev.nodeId,
          reason: "node-pressure",
        });
        this.pushLog(formatEvictedEvent(ev.failedPodInfo.message), {
          kind: "output",
          level: "warning",
        });

        // In Scenario 3, trigger the second eviction pass on worker-2 right after image-resizer is evicted.
        if (
          this.scenarioId === "memory-hog" &&
          ev.pod.workloadId === "image-resizer" &&
          ev.nodeId === "worker-2" &&
          this.state.stats.evictedByPressureCount === 1
        ) {
          this.s3SecondEvictionPending = true;
        }

        // Deployment immediately creates a replacement Pod elsewhere (avoids the tainted pressured node!).
        const w = wMap.get(ev.pod.workloadId);
        if (w && !DAEMONSET_SET.has(w.id)) {
          this.createPodViaReplicaSet(w, events);
        }
      }

      for (const nodeId of hk.pressureClearedNodeIds) {
        this.resolveAlert(`memory-pressure-${nodeId}`, events);
      }
      this.recomputeAllMetrics();
    }

    // 9. HPA 15s reconciliation loop (facts §8)
    this.hpaAccumulator += dt;
    if (this.hpaAccumulator >= KUBERNETES_CAPACITY_TIMINGS.hpaSyncPeriodSeconds - 1e-6) {
      this.hpaAccumulator %= KUBERNETES_CAPACITY_TIMINGS.hpaSyncPeriodSeconds;
      for (const w of this.state.workloads) {
        if (!w.hpa) continue;
        const runtime = this.state.hpaTrackers.get(w.id) ?? { workloadId: w.id };
        this.state.hpaTrackers.set(w.id, runtime);
        const res = reconcileHpa({
          simSeconds: now,
          workload: w,
          pods: this.state.pods,
          runtime,
          getPodCpuUse: (p) => this.getPodUsage(p).cpu,
          scaleDownStabilizationSeconds: KUBERNETES_CAPACITY_TIMINGS.hpaScaleDownStabilizationSeconds,
        });
        if (res && res.rescaled) {
          if (res.newReplicas > res.previousReplicas) {
            runtime.events = [
              ...(runtime.events ?? []),
              {
                type: "Normal",
                reason: "SuccessfulRescale",
                atSimSeconds: now,
                from: "horizontal-pod-autoscaler",
                message: `New size: ${res.newReplicas}; reason: cpu resource utilization (percentage of request) above target`,
              },
            ];
            this.pushLog(formatHpaRescaleEvent(res.newReplicas), { kind: "output" });
          } else {
            this.pushLog(`# HPA scaled ${w.name} down to ${res.newReplicas} replicas`, {
              kind: "output",
            });
          }
          this.scaleWorkloadInternal(w.id, res.newReplicas, events);
        }
      }
    }

    // 10. Drain retries (every 5s) & DIMM swap countdown (Scenario 7)
    if (this.drain.active) {
      if (this.drain.retryTimer > 0) {
        this.drain.retryTimer -= dt;
        if (this.drain.retryTimer <= 0) {
          this.attemptDrainPass(events);
        }
      } else {
        // Check if terminating pods finished so drain can advance
        const remainingOnNode = this.state.pods.filter(
          (p) => p.nodeId === this.drain.nodeId && !DAEMONSET_SET.has(p.workloadId),
        );
        if (remainingOnNode.length === 0) {
          this.attemptDrainPass(events);
        }
      }
    } else if (this.drain.waitingForDimmSwap) {
      this.drain.dimmRemaining -= dt;
      if (this.drain.dimmRemaining <= 0) {
        this.drain.waitingForDimmSwap = false;
        const node = this.getNode(this.drain.nodeId);
        if (node) {
          node.lifecycle = "cordoned";
          node.power = "on";
          node.healthLed = "amber";
          node.schedulable = false;
          node.activity = "ready to uncordon";
          events.push({
            type: "node-lifecycle",
            at: now,
            nodeId: node.id,
            from: "rebooting",
            to: "cordoned",
          });
        }
      }
    }

    this.recomputeAllMetrics();
  }

  /** Runs scenario-specific choreography after each physics substep. */
  private stepScenario(dt: number, events: SimEvent[]): void {
    if (this.finished || this.pendingDecision) return;

    if (this.pendingWalkthroughAction) {
      this.pendingWalkthroughAction.remainingSeconds -= dt;
      if (this.pendingWalkthroughAction.remainingSeconds <= 1e-6) {
        const queued = this.pendingWalkthroughAction;
        this.pendingWalkthroughAction = undefined;
        // Execute the recommended walkthrough choice through the exact same act() path.
        this.pendingDecision = queued.decision;
        const actEvents = this.act({
          type: "choose",
          decisionId: queued.decision.id,
          optionId: queued.optionId,
        });
        events.push(...actEvents);
        // Ensure no retry modal can linger in walkthrough mode.
        if (this.pendingDecision) {
          this.clearDecision();
        }
      }
      return;
    }

    this.stageTimer += dt;

    switch (this.scenarioId) {
      case "pending-idle-cpus":
        this.stepScenario1(events);
        break;
      case "add-a-worker":
        this.stepScenario2(events);
        break;
      case "memory-hog":
        this.stepScenario3(events);
        break;
      case "who-gets-to-run":
        this.stepScenario4(events);
        break;
      case "noisy-namespace":
        this.stepScenario5(events);
        break;
      case "hpa-ceiling":
        this.stepScenario6(events);
        break;
      case "maintenance-no-headroom":
        this.stepScenario7(events);
        break;
      case "sale-weekend-challenge":
        this.stepScenario8(events);
        break;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 1: Pending, but the CPUs are idle
  // ---------------------------------------------------------------------------
  private stepScenario1(events: SimEvent[]): void {
    if (this.stage === 0 && this.stageTimer >= 10) {
      this.stage = 1;
      this.stageTimer = 0;
      this.overallProgress = 0.2;
      this.runShellCommand("cp-0", "kubectl scale deployment/orders-api -n shop --replicas=6", [
        "# Scaled deployment/orders-api to 6 replicas",
      ]);
      this.scaleWorkloadInternal("orders-api", 6, events);
      this.setPhase("diagnose", events);
      this.setCaption(CAPACITY_CAPTIONS.s1DescribePending(), events);
      return;
    }

    if (this.stage === 1 && this.stageTimer >= 15) {
      this.stage = 2;
      this.stageTimer = 0;
      this.overallProgress = 0.45;
      const wMap = this.workloadsById();
      this.runShellCommand(
        "cp-0",
        "kubectl get pods -n shop",
        formatKubectlGetPods({
          pods: this.state.pods,
          failedPods: this.state.failedPods,
          workloadsById: wMap,
          namespace: "shop",
          simSeconds: this.clock.now,
        }),
      );
      const pendingOrderPod = this.state.pods.find(
        (p) => p.workloadId === "orders-api" && p.phase === "pending",
      );
      const ordersWorkload = this.getWorkload("orders-api");
      if (pendingOrderPod && ordersWorkload) {
        this.runShellCommand(
          "cp-0",
          `kubectl describe pod ${pendingOrderPod.id} -n shop`,
          formatKubectlDescribePod({
            pod: pendingOrderPod,
            workload: ordersWorkload,
            simSeconds: this.clock.now,
          }),
        );
      }
      return;
    }

    if (this.stage === 2 && this.stageTimer >= 15) {
      this.stage = 3;
      this.stageTimer = 0;
      this.overallProgress = 0.65;
      const wMap = this.workloadsById();
      this.runShellCommand("cp-0", "kubectl top node", formatKubectlTopNode(this.state.nodes));
      const w3 = this.getNode("worker-3");
      if (w3) {
        const w3Tracker = this.state.memoryPressureTrackers.get(w3.id);
        this.runShellCommand(
          "cp-0",
          "kubectl describe node worker-3",
          formatKubectlDescribeNode({
            node: w3,
            pods: this.state.pods,
            workloadsById: wMap,
            simSeconds: this.clock.now,
            memoryPressureTransitionAtSimSeconds: w3Tracker?.lastTransitionAtSimSeconds,
            nodeJoinedAtSimSeconds: this.nodeJoinedAtByNodeId.get(w3.id),
            events: w3Tracker?.events ?? [],
          }),
        );
      }
      this.runShellCommand(
        "cp-0",
        "kubectl top pod -n reports",
        formatKubectlTopPod(this.state.pods, wMap, {
          namespace: "reports",
          podUsage: (p) => this.getPodUsage(p),
        }),
      );
      this.setPhase("rightsize", events);
      this.setCaption(CAPACITY_CAPTIONS.s1PromptFix(), events);

      this.offerDecision(
        {
          id: "s1-fix-pending",
          prompt:
            "Workers are ~95% CPU requested but only ~25% used because reports-batch requests 4 CPU each while using ~300m. Run the right fix:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "rightsize-reports",
              label:
                "kubectl set resources deployment/reports-batch -n reports --requests=cpu=500m,memory=2Gi",
              detail: "Right-size over-requested batch Pods so reserved CPU frees up cleanly.",
            },
            {
              id: "trap-untaint-cp",
              label: "kubectl taint nodes --all node-role.kubernetes.io/control-plane-",
              detail: "Remove the control-plane NoSchedule taint so apps can land on cp-0..2.",
            },
            {
              id: "trap-delete-pending",
              label: "kubectl delete pods -n shop --field-selector=status.phase=Pending",
              detail: "Delete the Pending orders-api Pods to force a fresh reschedule.",
            },
            {
              id: "trap-cpu-limits",
              label: "kubectl set resources deployment/orders-api -n shop --limits=cpu=2",
              detail: "Add a 2-CPU limit to orders-api.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 4) {
      const orders = this.getWorkload("orders-api");
      if (orders && orders.availableReplicas >= 6) {
        this.setPhase("verified", events);
        this.overallProgress = 1;
        this.runShellCommand(
          "cp-0",
          "kubectl get pods -n shop",
          formatKubectlGetPods({
            pods: this.state.pods,
            failedPods: this.state.failedPods,
            workloadsById: this.workloadsById(),
            namespace: "shop",
            simSeconds: this.clock.now,
          }),
        );
        this.setCaption(CAPACITY_CAPTIONS.s1Done(), events);
        this.finishRun(true, events);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 2: Add a worker (kubeadm join)
  // ---------------------------------------------------------------------------
  private stepScenario2(events: SimEvent[]): void {
    if (this.stage === 0 && this.stageTimer >= 10) {
      this.stage = 1;
      this.stageTimer = 0;
      this.overallProgress = 0.25;
      const expired = this.state.joinTokens[0]!;
      const oldCmd = `sudo ${formatPrintJoinCommand(expired)}`;
      this.runShellCommand("worker-6", oldCmd, [
        "[preflight] Running pre-flight checks",
        "# Waiting for bootstrap token discovery (5m0s timeout)...",
      ]);
      // Fast-forward the 5-minute DiscoveryTimeout (facts §3)
      this.clock.advance(KUBERNETES_CAPACITY_TIMINGS.kubeadmDiscoveryTimeoutSeconds);
      for (const errLine of formatExpiredTokenJoinError(expired.id)) {
        this.pushLog(errLine, { kind: "output", level: "error" });
      }
      this.setCaption(CAPACITY_CAPTIONS.s2ExpiredJoin(), events);
      return;
    }

    if (this.stage === 1 && this.stageTimer >= 10) {
      this.stage = 2;
      this.stageTimer = 0;
      this.overallProgress = 0.45;
      this.setPhase("create-token", events);
      this.runShellCommand(
        "cp-0",
        "kubeadm token list",
        formatKubeadmTokenList(this.state.joinTokens, this.clock.now),
      );
      this.setCaption(CAPACITY_CAPTIONS.s2TokenList(), events);
      this.offerDecision(
        {
          id: "s2-create-token",
          prompt:
            "The install-day bootstrap token expired after 24h and was deleted by tokencleaner. Create a valid join command on cp-0:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "create-token-24h",
              label: "kubeadm token create --print-join-command",
              detail: "Create a fresh bootstrap token with the default 24h TTL and pinned CA hash.",
            },
            {
              id: "trap-ttl-zero",
              label: "kubeadm token create --ttl 0 --print-join-command",
              detail: "Create a token that never expires so you never have to mint one again.",
            },
            {
              id: "trap-rerun-old",
              label: `sudo ${formatPrintJoinCommand(this.state.joinTokens[0]!)}`,
              detail: "Retry the saved install-day join command on worker-6.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 3 && this.stageTimer >= 5 && this.activeTokenForJoin) {
      this.stage = 4;
      this.stageTimer = 0;
      this.overallProgress = 0.65;
      this.setPhase("join-node", events);
      const tok = this.activeTokenForJoin;
      this.offerDecision(
        {
          id: "s2-run-join",
          prompt: "Now run kubeadm join on worker-6 to join it to the cluster:",
          style: "command",
          shellPrompt: "admin@worker-6:~$",
          options: [
            {
              id: "join-with-ca-hash",
              label: `sudo ${formatPrintJoinCommand(tok)}`,
              detail: "Join worker-6 with the fresh token and pinned SHA-256 CA certificate hash.",
            },
            {
              id: "trap-skip-ca",
              label: formatUnsafeJoinCommand(tok),
              detail: "Join worker-6 without verifying the API server CA certificate hash.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 5) {
      const w6 = this.getNode("worker-6");
      const orders = this.getWorkload("orders-api");
      if (w6 && w6.lifecycle === "ready" && orders && orders.availableReplicas >= 6) {
        this.setPhase("cni-ready", events);
        this.overallProgress = 1;
        this.setCaption(CAPACITY_CAPTIONS.s2Done(), events);
        this.finishRun(true, events);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 3: The memory hog (QoS, node-pressure eviction & OOM limits)
  // ---------------------------------------------------------------------------
  private stepScenario3(events: SimEvent[]): void {
    if (this.stage === 0 && this.stageTimer >= 190) {
      this.stage = 1;
      this.overallProgress = 0.2;
      this.runShellCommand("cp-0", "kubectl top node", formatKubectlTopNode(this.state.nodes));
    }

    if (this.stage <= 1 && this.state.stats.evictedByPressureCount >= 2) {
      this.stage = 2;
      this.stageTimer = 0;
      this.overallProgress = 0.45;
      this.setPhase("eviction", events);
      this.runShellCommand(
        "cp-0",
        "kubectl get pods -n media",
        formatKubectlGetPods({
          pods: this.state.pods,
          failedPods: this.state.failedPods,
          workloadsById: this.workloadsById(),
          namespace: "media",
          simSeconds: this.clock.now,
        }),
      );
      this.setCaption(CAPACITY_CAPTIONS.s3Pressure(), events);
      return;
    }

    if (this.stage === 2 && this.stageTimer >= 20) {
      this.stage = 3;
      this.stageTimer = 0;
      this.overallProgress = 0.6;
      this.setPhase("contain", events);
      this.setCaption(CAPACITY_CAPTIONS.s3Spread(), events);
      this.offerDecision(
        {
          id: "s3-contain-leak",
          prompt:
            "BestEffort image-resizer triggered MemoryPressure on worker-2, was evicted, and is now leaking on its new node. Contain the leak:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "set-memory-limits",
              label:
                "kubectl set resources deployment/image-resizer -n media --requests=memory=512Mi --limits=memory=1Gi",
              detail: "Give image-resizer a 1Gi memory limit so the kernel OOM-kills only its own container.",
            },
            {
              id: "trap-reboot-worker2",
              label: "# Reboot worker-2 via BMC",
              detail: "Reboot worker-2 to clear memory pressure immediately.",
            },
            {
              id: "trap-cordon-worker2",
              label: "kubectl cordon worker-2",
              detail: "Cordon worker-2 to keep new Pods away from it.",
            },
            {
              id: "trap-delete-evicted-only",
              label: "kubectl delete pods -n media --field-selector=status.phase=Failed",
              detail: "Delete the Evicted Pod objects without changing resource limits.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (
      this.stage === 4 &&
      this.s3OomObserved &&
      this.s3OomObservedAt !== undefined &&
      this.clock.now - this.s3OomObservedAt >= 5
    ) {
      this.stage = 5;
      this.stageTimer = 0;
      this.overallProgress = 0.8;
      this.setPhase("cleanup", events);
      const wMap = this.workloadsById();
      const crashedPod = this.state.pods.find(
        (p) => p.workloadId === "image-resizer" && p.lastTerminationReason === "OOMKilled",
      );
      const resizerW = this.getWorkload("image-resizer");
      if (crashedPod && resizerW) {
        this.runShellCommand(
          "cp-0",
          `kubectl describe pod ${crashedPod.id} -n media`,
          formatKubectlDescribePod({
            pod: crashedPod,
            workload: resizerW,
            simSeconds: this.clock.now,
          }),
        );
      }
      this.runShellCommand(
        "cp-0",
        "kubectl get pods -n media",
        formatKubectlGetPods({
          pods: this.state.pods,
          failedPods: this.state.failedPods,
          workloadsById: wMap,
          namespace: "media",
          simSeconds: this.clock.now,
        }),
      );
      this.setCaption(CAPACITY_CAPTIONS.s3OomContained(), events);
      this.offerDecision(
        {
          id: "s3-rollback-cleanup",
          prompt:
            "image-resizer is now safely contained inside its 1Gi limit (OOMKilled -> CrashLoopBackOff). Roll back the leaky release and clean up Evicted Pods:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "rollback-and-cleanup",
              label:
                "kubectl rollout undo deployment/image-resizer -n media && kubectl delete pods -A --field-selector=status.phase=Failed",
              detail: "Roll back to the healthy release and delete all Failed (Evicted) Pod husks.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 6 && this.s3RolloutWaiting) {
      const resizer = this.getWorkload("image-resizer");
      if (resizer && resizer.availableReplicas >= resizer.replicas) {
        this.s3RolloutWaiting = false;
        this.overallProgress = 1;
        this.setCaption(CAPACITY_CAPTIONS.s3Done(), events);
        this.finishRun(true, events);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 4: Who gets to run (Priority & preemption)
  // ---------------------------------------------------------------------------
  private stepScenario4(events: SimEvent[]): void {
    if (this.stage === 0 && this.stageTimer >= 10) {
      this.stage = 1;
      this.stageTimer = 0;
      this.overallProgress = 0.25;
      this.runShellCommand("cp-0", "kubectl scale deployment/payments-api -n shop --replicas=6", [
        "# Scaled deployment/payments-api to 6 replicas",
      ]);
      this.scaleWorkloadInternal("payments-api", 6, events);
      const pendingPay = this.state.pods.find(
        (p) => p.workloadId === "payments-api" && p.phase === "pending",
      );
      const payW = this.getWorkload("payments-api");
      if (pendingPay && payW) {
        this.runShellCommand(
          "cp-0",
          `kubectl describe pod ${pendingPay.id} -n shop`,
          formatKubectlDescribePod({
            pod: pendingPay,
            workload: payW,
            simSeconds: this.clock.now,
          }),
        );
      }
      return;
    }

    if (this.stage === 1 && this.stageTimer >= 15) {
      this.stage = 2;
      this.stageTimer = 0;
      this.overallProgress = 0.5;
      this.setPhase("prioritize", events);
      this.offerDecision(
        {
          id: "s4-priority-strategy",
          prompt:
            "All 10 nodes are full and every Pod has priority 0 (No preemption victims found). Get all 6 payments-api Pods running safely:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "apply-priority-classes",
              label: "kubectl apply -f priority-classes.yaml # business-critical (100000) & batch-low (-10)",
              detail: "Create business-critical for payments-api and batch-low for reports-batch so payments preempts batch.",
            },
            {
              id: "scale-down-batch",
              label: "kubectl scale deployment/reports-batch -n reports --replicas=8",
              detail: "Temporarily scale reports-batch down during peak checkout (allowed).",
            },
            {
              id: "trap-system-cluster-critical",
              label:
                "kubectl patch deployment payments-api -n shop -p '{\"spec\":{\"template\":{\"spec\":{\"priorityClassName\":\"system-cluster-critical\"}}}}'",
              detail: "Assign built-in system-cluster-critical (2000000000) to payments-api.",
            },
            {
              id: "trap-global-default-high",
              label: "kubectl apply -f global-default-high.yaml # globalDefault: true (value: 100000)",
              detail: "Make a high PriorityClass the globalDefault for all workloads.",
            },
            {
              id: "trap-delete-batch",
              label: "kubectl delete deployment/reports-batch -n reports",
              detail: "Delete the reports-batch Deployment entirely.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 3) {
      const pay = this.getWorkload("payments-api");
      if (pay && pay.availableReplicas >= 6) {
        this.setPhase("verified", events);
        this.overallProgress = 1;
        this.runShellCommand(
          "cp-0",
          "kubectl get pods -n shop",
          formatKubectlGetPods({
            pods: this.state.pods,
            failedPods: this.state.failedPods,
            workloadsById: this.workloadsById(),
            namespace: "shop",
            simSeconds: this.clock.now,
          }),
        );
        this.setCaption(CAPACITY_CAPTIONS.s4Done(), events);
        this.finishRun(true, events);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 5: The noisy namespace (ResourceQuota & LimitRange)
  // ---------------------------------------------------------------------------
  private stepScenario5(events: SimEvent[]): void {
    if (this.stage === 0 && this.stageTimer >= 10) {
      this.stage = 1;
      this.stageTimer = 0;
      this.overallProgress = 0.25;

      // Apply ResourceQuota to reports
      const quota: NumericResourceQuota = {
        namespace: "reports",
        name: "reports-quota",
        hard: {
          "requests.cpu": 8,
          "requests.memory": 32,
          "limits.memory": 64,
        },
        hardDisplay: {
          "requests.cpu": "8",
          "requests.memory": "32Gi",
          "limits.memory": "64Gi",
        },
      };
      this.state.quotas.push(quota);
      this.runShellCommand("cp-0", "kubectl apply -f reports-quota.yaml", [
        "# Applied ResourceQuota reports-quota (requests.cpu=8, requests.memory=32Gi, limits.memory=64Gi)",
      ]);

      // Reports team deploys reports-export WITHOUT resource requests/limits!
      const exportWorkload: WorkloadState = {
        id: "reports-export",
        name: "reports-export",
        kind: "app",
        replicas: 2,
        cpuPerReplica: 0,
        memoryPerReplicaGiB: 0,
        colorIndex: 8,
        availableReplicas: 0,
        sloTarget: 0,
        controller: "Deployment",
        resources: {
          namespace: "reports",
          cpuUsagePerReplica: 0.1,
          memoryUsagePerReplicaGiB: 0.3,
          qosClass: "BestEffort",
          priority: 0,
        },
      };
      this.state.workloads.push(exportWorkload);
      this.availableSecondsByWorkload.set(exportWorkload.id, 0);
      this.baselineRequiredHealthy.set(exportWorkload.id, 0);

      // kubectl apply succeeds with NO error — quota errors happen on ReplicaSet Pod creation (facts §7)!
      this.runShellCommand("cp-0", "kubectl apply -f reports-export.yaml", [
        "# kubectl apply succeeded (quota admission runs when the ReplicaSet creates Pods)",
      ]);
      this.createPodViaReplicaSet(exportWorkload, events, { missingSpecs: true, quiet: true });
      this.createPodViaReplicaSet(exportWorkload, events, { missingSpecs: true, quiet: true });

      this.runShellCommand(
        "cp-0",
        "kubectl get deploy -n reports",
        formatKubectlGetDeploy(this.state.workloads, "reports"),
      );
      return;
    }

    if (this.stage === 1 && this.stageTimer >= 15) {
      this.stage = 2;
      this.stageTimer = 0;
      this.overallProgress = 0.5;
      this.setPhase("limitrange", events);
      const expW = this.getWorkload("reports-export");
      const expRsName = expW ? this.getReplicaSetName(expW) : "reports-export";
      this.runShellCommand(
        "cp-0",
        `kubectl describe rs -n reports ${expRsName}`,
        formatKubectlDescribeRsFailures(
          this.rsFailures.filter((r) => r.workloadId === "reports-export").slice(-2),
          this.clock.now,
        ),
      );
      this.setCaption(CAPACITY_CAPTIONS.s5DescribeRs(), events);
      this.offerDecision(
        {
          id: "s5-add-limitrange",
          prompt:
            "reports-export is stuck at 0/2 because ResourceQuota requires every container to specify requests.cpu, requests.memory, and limits.memory. Fix it properly:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "apply-limitrange",
              label: "kubectl apply -f reports-limits.yaml",
              detail: "Add a LimitRange with defaultRequest (250m / 512Mi) and default memory limit (1Gi).",
            },
            {
              id: "trap-delete-quota-early",
              label: "kubectl delete resourcequota reports-quota -n reports",
              detail: "Remove reports-quota so manifests don't need resource specs.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 3 && this.stageTimer >= 20) {
      this.stage = 4;
      this.stageTimer = 0;
      this.overallProgress = 0.75;
      this.setPhase("ceiling", events);

      // Reports team scales reports-batch to 20 -> hits exceeded quota at 8 CPU!
      this.runShellCommand("cp-0", "kubectl scale deployment/reports-batch -n reports --replicas=20", [
        "# Scaled deployment/reports-batch to 20 replicas (ReplicaSet will check reports-quota)",
      ]);
      this.scaleWorkloadInternal("reports-batch", 20, events);
      const rbW = this.getWorkload("reports-batch");
      const rbRsName = rbW ? this.getReplicaSetName(rbW) : "reports-batch";
      this.runShellCommand(
        "cp-0",
        `kubectl describe rs -n reports ${rbRsName}`,
        formatKubectlDescribeRsFailures(
          this.rsFailures.filter((r) => r.workloadId === "reports-batch").slice(-1),
          this.clock.now,
        ),
      );
      this.setCaption(CAPACITY_CAPTIONS.s5Exceeded(), events);
      this.offerDecision(
        {
          id: "s5-handle-ceiling",
          prompt:
            "Scaling reports-batch to 20 stopped at 8 CPU (exceeded quota: reports-quota). How should you respond?",
          style: "choice",
          options: [
            {
              id: "keep-quota-talk",
              label: "Keep the quota and talk to the reports team (scale back to 15)",
              detail: "The quota is working as designed — protect shared cluster capacity.",
            },
            {
              id: "raise-quota-reason",
              label: "Verify cluster headroom and raise reports-quota to 12 CPU with a documented reason",
              detail: "Deliberate, reviewed quota adjustment (allowed).",
            },
            {
              id: "trap-delete-quota",
              label: "Delete reports-quota so the team is never blocked",
              detail: "Removes namespace protection completely.",
            },
            {
              id: "trap-huge-quota",
              label: "Set reports-quota requests.cpu to 1000",
              detail: "A huge ceiling defeats the purpose of ResourceQuota.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 5 && this.stageTimer >= 10) {
      this.setPhase("verified", events);
      this.overallProgress = 1;
      this.setCaption(CAPACITY_CAPTIONS.s5Done(), events);
      this.finishRun(true, events);
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 6: Autoscaling hits the ceiling (HPA)
  // ---------------------------------------------------------------------------
  private stepScenario6(events: SimEvent[]): void {
    const web = this.getWorkload("web-frontend");
    if (
      this.stage === 0 &&
      web &&
      web.replicas >= 10 &&
      web.hpa?.limitedReason === "TooManyReplicas"
    ) {
      this.stage = 1;
      this.stageTimer = 0;
      this.overallProgress = 0.4;
      this.setPhase("ceiling", events);
      const webHpaRuntime = this.state.hpaTrackers.get(web.id);
      this.runShellCommand(
        "cp-0",
        "kubectl get hpa -n shop",
        formatKubectlGetHpa(this.state.workloads, "shop", this.clock.now),
      );
      this.runShellCommand(
        "cp-0",
        "kubectl describe hpa web-frontend -n shop",
        formatKubectlDescribeHpa(web, {
          simSeconds: this.clock.now,
          createdAtSimSeconds: webHpaRuntime?.createdAtSimSeconds ?? -12 * 86400,
          currentAvgCpuCores: webHpaRuntime?.currentAvgCpuCores,
          events: webHpaRuntime?.events ?? [],
        }),
      );
      this.setCaption(CAPACITY_CAPTIONS.s6Ceiling(), events);

      this.offerDecision(
        {
          id: "s6-order-decision",
          prompt:
            "web-frontend HPA hit maxReplicas=10 (TooManyReplicas) with 2 Pods Pending for CPU. What should you do FIRST?",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "make-room-first",
              label:
                "kubectl set resources deployment/reports-batch -n reports --requests=cpu=500m,memory=2Gi",
              detail: "Free cluster CPU capacity FIRST so Pending replicas can schedule.",
            },
            {
              id: "trap-raise-max-only",
              label: `kubectl patch hpa web-frontend -n shop -p '{"spec":{"maxReplicas":16}}'`,
              detail: "Raise maxReplicas immediately without freeing cluster CPU first.",
            },
            {
              id: "trap-min-equals-max",
              label: `kubectl patch hpa web-frontend -n shop -p '{"spec":{"minReplicas":10,"maxReplicas":10}}'`,
              detail: "Pin minReplicas equal to maxReplicas.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 2 && this.s6RoomMade && !this.s6MaxRaised && this.stageTimer >= 20) {
      this.stage = 3;
      this.stageTimer = 0;
      this.overallProgress = 0.7;
      this.setPhase("expand", events);
      this.offerDecision(
        {
          id: "s6-raise-max",
          prompt:
            "Pending web-frontend Pods are now Running and cluster headroom is open. Now raise the HPA ceiling:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "patch-max-16",
              label: `kubectl patch hpa web-frontend -n shop -p '{"spec":{"maxReplicas":16}}'`,
              detail: "Allow the HPA to scale web-frontend up to 16 replicas during the sale.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 4 && web && web.availableReplicas >= 12) {
      this.overallProgress = 1;
      this.runShellCommand(
        "cp-0",
        "kubectl get hpa -n shop",
        formatKubectlGetHpa(this.state.workloads, "shop", this.clock.now),
      );
      this.setCaption(CAPACITY_CAPTIONS.s6Done(), events);
      this.finishRun(true, events);
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 7: Maintenance with no headroom (N+1 drain)
  // ---------------------------------------------------------------------------
  private stepScenario7(events: SimEvent[]): void {
    if (this.stage === 0 && this.stageTimer >= 10) {
      this.stage = 1;
      this.stageTimer = 0;
      this.overallProgress = 0.2;
      this.fireAlert(
        {
          id: "bmc-dimm-worker-4",
          name: "BMC: correctable memory errors on worker-4",
          severity: "warning",
          message: "worker-4 BMC reports correctable ECC DIMM errors — schedule replacement",
          nodeId: "worker-4",
        },
        events,
      );
      this.setPhase("drain-stall", events);
      this.runShellCommand(
        "cp-0",
        "kubectl drain worker-4 --ignore-daemonsets --delete-emptydir-data",
        ["# Cordoned worker-4 and started draining non-DaemonSet Pods"],
      );
      this.startNodeDrain("worker-4", false, events);
      return;
    }

    if (this.stage === 1 && this.drain.blockedCount >= 2) {
      this.stage = 2;
      this.stageTimer = 0;
      this.overallProgress = 0.45;
      this.setPhase("headroom", events);
      this.setCaption(CAPACITY_CAPTIONS.s7Stalled(), events);
      this.offerDecision(
        {
          id: "s7-unblock-drain",
          prompt:
            "Drain of worker-4 is retrying every 5s on the web-frontend PDB (minAvailable: 2) because its replacement is Pending. Unblock the drain safely:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "scale-down-batch-night",
              label: "kubectl scale deployment/reports-batch -n reports --replicas=6",
              detail: "Free N+1 headroom by scaling down batch for the maintenance window.",
            },
            {
              id: "join-spare-worker6",
              label: "# Join spare worker-6 to provide N+1 headroom",
              detail: "Add worker-6 so Pending replacements schedule immediately (allowed).",
            },
            {
              id: "trap-disable-eviction",
              label:
                "kubectl drain worker-4 --ignore-daemonsets --delete-emptydir-data --disable-eviction",
              detail: "Bypass PodDisruptionBudgets by deleting Pods directly.",
            },
            {
              id: "trap-delete-pdb",
              label: "kubectl delete pdb web-frontend -n shop",
              detail: "Delete the web-frontend PodDisruptionBudget.",
            },
            {
              id: "trap-poweroff-no-drain",
              label: "# Power off worker-4 via BMC without draining",
              detail: "Force-power off worker-4 to swap the DIMM immediately.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.stage === 3) {
      const w4 = this.getNode("worker-4");
      if (w4 && w4.lifecycle === "cordoned" && !this.drain.active && !this.drain.waitingForDimmSwap) {
        this.stage = 4;
        this.stageTimer = 0;
        this.overallProgress = 0.85;
        this.setPhase("dimm-swap", events);
        this.offerDecision(
          {
            id: "s7-uncordon",
            prompt: "DIMM replacement on worker-4 succeeded and the server booted back up. Return it to service:",
            style: "command",
            shellPrompt: "admin@cp-0:~$",
            options: [
              {
                id: "uncordon-worker4",
                label: "kubectl uncordon worker-4",
                detail: "Mark worker-4 schedulable again.",
              },
            ],
          },
          events,
        );
      }
      return;
    }

    if (this.stage === 5 && this.stageTimer >= 5) {
      this.overallProgress = 1;
      this.resolveAlert("bmc-dimm-worker-4", events);
      this.setCaption(CAPACITY_CAPTIONS.s7Done(), events);
      this.finishRun(true, events);
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 8: Challenge — the sale weekend (all 5 beats)
  // ---------------------------------------------------------------------------
  private stepScenario8(events: SimEvent[]): void {
    // Beat 1: Over-requested batch blocks orders-api scale-up
    if (this.s8SubStep === 0 && this.stageTimer >= 10) {
      this.s8SubStep = 1;
      this.stageTimer = 0;
      this.overallProgress = 0.1;
      this.runShellCommand("cp-0", "kubectl scale deployment/orders-api -n shop --replicas=6", [
        "# Scaled deployment/orders-api to 6 replicas",
      ]);
      this.scaleWorkloadInternal("orders-api", 6, events);
      this.runShellCommand("cp-0", "kubectl top node", formatKubectlTopNode(this.state.nodes));
      this.offerDecision(
        {
          id: "s8-beat1-rightsize",
          prompt:
            "Beat 1: 3 orders-api Pods are Pending (Insufficient cpu) while workers are ~25% used. Fix the over-requested workload:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "rightsize-reports",
              label:
                "kubectl set resources deployment/reports-batch -n reports --requests=cpu=500m,memory=2Gi",
              detail: "Right-size reports-batch from 4 CPU to 500m.",
            },
            {
              id: "trap-untaint-cp",
              label: "kubectl taint nodes --all node-role.kubernetes.io/control-plane-",
              detail: "Untaint control-plane nodes.",
            },
          ],
        },
        events,
      );
      return;
    }

    // Beat 2: Join worker-6 after expired install-day token
    if (this.s8SubStep === 2 && this.stageTimer >= 20) {
      this.s8SubStep = 3;
      this.stageTimer = 0;
      this.overallProgress = 0.3;
      this.setPhase("beat-2", events);
      const expired = this.state.joinTokens[0]!;
      this.runShellCommand("worker-6", `sudo ${formatPrintJoinCommand(expired)}`, [
        "[preflight] Running pre-flight checks",
        "# Waiting for bootstrap token discovery (5m0s timeout)...",
      ]);
      this.clock.advance(KUBERNETES_CAPACITY_TIMINGS.kubeadmDiscoveryTimeoutSeconds);
      for (const l of formatExpiredTokenJoinError(expired.id)) {
        this.pushLog(l, { kind: "output", level: "error" });
      }
      this.offerDecision(
        {
          id: "s8-beat2-join",
          prompt:
            "Beat 2: The install-day token expired. Mint a valid 24h token and join worker-6 with pinned CA verification:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "fresh-24h-join",
              label: "kubeadm token create --print-join-command # then sudo kubeadm join on worker-6",
              detail: "Create a 24h token and join worker-6 with --discovery-token-ca-cert-hash.",
            },
            {
              id: "trap-ttl-zero-join",
              label: "kubeadm token create --ttl 0 --print-join-command # forever token",
              detail: "Create a never-expiring bootstrap token.",
            },
            {
              id: "trap-unsafe-ca-join",
              label: "sudo kubeadm join ... --discovery-token-unsafe-skip-ca-verification",
              detail: "Join worker-6 without CA hash verification.",
            },
          ],
        },
        events,
      );
      return;
    }

    // Beat 3: HPA ceiling on web-frontend
    if (this.s8SubStep === 4) {
      const w6 = this.getNode("worker-6");
      if (w6 && w6.lifecycle === "ready") {
        this.s8SubStep = 5;
        this.stageTimer = 0;
        this.overallProgress = 0.5;
        this.setPhase("beat-3", events);
        this.state.webFrontendLoadFactor = 14.8;
      }
      return;
    }

    if (this.s8SubStep === 5) {
      const web = this.getWorkload("web-frontend");
      if (web && web.replicas >= 10 && web.hpa?.limitedReason === "TooManyReplicas") {
        this.s8SubStep = 6;
        this.stageTimer = 0;
        this.runShellCommand(
          "cp-0",
          "kubectl get hpa -n shop",
          formatKubectlGetHpa(this.state.workloads, "shop", this.clock.now),
        );
        this.offerDecision(
          {
            id: "s8-beat3-hpa",
            prompt:
              "Beat 3: worker-6 is Ready so you have headroom, and web-frontend hit HPA maxReplicas=10 (TooManyReplicas). Raise the ceiling:",
            style: "command",
            shellPrompt: "admin@cp-0:~$",
            options: [
              {
                id: "patch-max-16",
                label: `kubectl patch hpa web-frontend -n shop -p '{"spec":{"maxReplicas":16}}'`,
                detail: "Raise maxReplicas to 16 so HPA scales into the new worker-6 headroom.",
              },
              {
                id: "trap-min-equals-max",
                label: `kubectl patch hpa web-frontend -n shop -p '{"spec":{"minReplicas":16,"maxReplicas":16}}'`,
                detail: "Pin minReplicas equal to maxReplicas.",
              },
            ],
          },
          events,
        );
      }
      return;
    }

    // Beat 4: Memory leak during peak
    if (this.s8SubStep === 7 && this.stageTimer >= 25) {
      this.s8SubStep = 8;
      this.stageTimer = 0;
      this.overallProgress = 0.7;
      this.setPhase("beat-4", events);
      this.state.leakingWorkloads.add("image-resizer");
      this.setCaption(CAPACITY_CAPTIONS.s3Start(), events);
      return;
    }

    if (this.s8SubStep === 8 && this.state.stats.evictedByPressureCount >= 1) {
      this.s8SubStep = 9;
      this.stageTimer = 0;
      this.offerDecision(
        {
          id: "s8-beat4-memory",
          prompt:
            "Beat 4: BestEffort image-resizer leaked memory and triggered MemoryPressure eviction! Contain and roll back:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "limit-rollback-clean",
              label:
                "kubectl set resources deployment/image-resizer -n media --requests=memory=512Mi --limits=memory=1Gi && kubectl rollout undo deployment/image-resizer -n media && kubectl delete pods -n media --field-selector=status.phase=Failed",
              detail: "Contain with a 1Gi memory limit, roll back the leak, and remove Failed Pods.",
            },
            {
              id: "trap-cordon-w2",
              label: "kubectl cordon worker-2",
              detail: "Cordon worker-2 instead of setting memory limits.",
            },
          ],
        },
        events,
      );
      return;
    }

    // Beat 5: Payments surge needs PriorityClasses
    if (this.s8SubStep === 10 && this.stageTimer >= 20) {
      this.s8SubStep = 11;
      this.stageTimer = 0;
      this.overallProgress = 0.85;
      this.setPhase("beat-5", events);
      // Pack remaining spare worker CPU through the scheduler (strictly <= 16 CPU allocatable per node!)
      // so payments-api scale-up genuinely hits Insufficient cpu and requires preemption.
      const rb = this.getWorkload("reports-batch");
      if (rb) {
        rb.cpuPerReplica = 2;
        rb.memoryPerReplicaGiB = 4;
        // Scale up reports-batch pods through the scheduler until no worker can fit a 2 CPU Pod.
        let safety = 0;
        while (safety < 40) {
          safety++;
          recomputeCapacityAllocations(this.state.nodes, this.state.pods);
          const has2CpuFree = this.state.nodes.some(
            (n) =>
              n.joined !== false &&
              n.role === "worker" &&
              n.schedulable &&
              n.lifecycle === "ready" &&
              (n.taints?.length ?? 0) === 0 &&
              n.capacityCpu - n.allocatedCpu >= 2 - 1e-9,
          );
          if (!has2CpuFree) break;
          rb.replicas += 1;
          this.createPodViaReplicaSet(rb, events, { quiet: true });
        }
        // Mark newly added burst batch pods as running so they are ready preemption victims.
        for (const p of this.state.pods) {
          if (p.workloadId === "reports-batch" && p.phase === "starting" && p.nodeId !== null) {
            p.phase = "running";
            p.remainingSeconds = 0;
          }
        }
        recomputeCapacityAllocations(this.state.nodes, this.state.pods);
      }
      this.scaleWorkloadInternal("payments-api", 6, events);
      this.setCaption(CAPACITY_CAPTIONS.s4Start(), events);
      this.offerDecision(
        {
          id: "s8-beat5-priority",
          prompt:
            "Beat 5: Final checkout surge! payments-api needs 6 replicas on a packed cluster. Prioritize checkout over batch:",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          options: [
            {
              id: "apply-priority-classes",
              label: "kubectl apply -f priority-classes.yaml # business-critical (100000) & batch-low (-10)",
              detail: "Give payments-api business-critical and reports-batch batch-low for clean preemption.",
            },
            {
              id: "trap-system-cluster-critical",
              label: "kubectl patch deployment payments-api -n shop ... system-cluster-critical",
              detail: "Use built-in system-cluster-critical for payments-api.",
            },
          ],
        },
        events,
      );
      return;
    }

    if (this.s8SubStep === 12) {
      const pay = this.getWorkload("payments-api");
      if (pay && pay.availableReplicas >= 6) {
        this.overallProgress = 1;
        this.setCaption(CAPACITY_CAPTIONS.s8Done(), events);
        this.finishRun(true, events);
      }
    }
  }

  private applyPriorityPreemption(useSystemCritical: boolean, events: SimEvent[]): void {
    const pay = this.getWorkload("payments-api");
    const rb = this.getWorkload("reports-batch");
    if (useSystemCritical) {
      if (pay?.resources) {
        pay.resources.priorityClassName = "system-cluster-critical";
        pay.resources.priority = 2000000000;
        this.templateRevisionByWorkload.set(
          pay.id,
          (this.templateRevisionByWorkload.get(pay.id) ?? 1) + 1,
        );
        for (const p of this.state.pods) {
          if (p.workloadId === pay.id && p.phase === "pending") {
            p.id = this.nextPodName(pay);
          }
        }
      }
    } else {
      if (!this.state.priorityClasses.some((c) => c.name === "business-critical")) {
        this.state.priorityClasses.push({
          name: "business-critical",
          value: 100000,
          preemptionPolicy: "PreemptLowerPriority",
        });
      }
      if (!this.state.priorityClasses.some((c) => c.name === "batch-low")) {
        this.state.priorityClasses.push({
          name: "batch-low",
          value: -10,
          preemptionPolicy: "PreemptLowerPriority",
        });
      }
      if (pay?.resources) {
        pay.resources.priorityClassName = "business-critical";
        pay.resources.priority = 100000;
        this.templateRevisionByWorkload.set(
          pay.id,
          (this.templateRevisionByWorkload.get(pay.id) ?? 1) + 1,
        );
        for (const p of this.state.pods) {
          if (p.workloadId === pay.id && p.phase === "pending") {
            p.id = this.nextPodName(pay);
          }
        }
      }
      if (rb?.resources) {
        rb.resources.priorityClassName = "batch-low";
        rb.resources.priority = -10;
        this.templateRevisionByWorkload.set(
          rb.id,
          (this.templateRevisionByWorkload.get(rb.id) ?? 1) + 1,
        );
      }
    }
    this.schedulePendingQueue(events);
  }

  private finishRun(success: boolean, events: SimEvent[]): void {
    if (this.finished) return;
    this.finished = true;
    this.stalled = false;
    this.pendingDecision = undefined;
    events.push({ type: "finished", at: this.clock.now, success });
  }

  // ---------------------------------------------------------------------------
  // Simulation interface: snapshot, advance, nextStep, act, score
  // ---------------------------------------------------------------------------

  advance(simSeconds: number): SimEvent[] {
    if (this.finished || this.pendingDecision || simSeconds <= 0) {
      return [];
    }
    const events: SimEvent[] = [];
    let remaining = simSeconds;
    while (remaining > 1e-6 && !this.finished && !this.pendingDecision) {
      const step = Math.min(remaining, 5);
      this.stepPhysics(step, events);
      this.stepScenario(step, events);
      remaining -= step;
    }
    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished || this.pendingDecision) return [];
    const collected: SimEvent[] = [];
    const startLogCount = this.logLines.length;
    const startPhase = this.currentPhaseId;

    // Advance up to 600s in 5s increments until a meaningful event, decision, phase change, or log occurs.
    for (let i = 0; i < 120; i++) {
      const batch = this.advance(5);
      collected.push(...batch);
      if (
        this.finished ||
        this.pendingDecision ||
        this.currentPhaseId !== startPhase ||
        this.logLines.length > startLogCount ||
        batch.some(
          (e) =>
            e.type === "decision-required" ||
            e.type === "pod-evicted" ||
            e.type === "pod-crashed" ||
            e.type === "pod-scheduled" ||
            e.type === "drain-blocked" ||
            e.type === "node-lifecycle" ||
            e.type === "finished",
        )
      ) {
        break;
      }
    }
    return collected;
  }

  act(action: PlayerAction): SimEvent[] {
    if (action.type !== "choose" || !this.pendingDecision) return [];
    if (action.decisionId !== this.pendingDecision.id) return [];

    const events: SimEvent[] = [];
    const { decisionId, optionId } = action;

    // --- Scenario 1 ---
    if (decisionId === "s1-fix-pending") {
      if (optionId === "rightsize-reports") {
        this.runShellCommand(
          "cp-0",
          "kubectl set resources deployment/reports-batch -n reports --requests=cpu=500m,memory=2Gi",
          [formatSetResourcesOutput("reports-batch")],
        );
        this.updateWorkloadResourcesAndRoll(
          "reports-batch",
          { cpuRequest: 0.5, memoryRequestGiB: 2 },
          events,
        );
        this.recordDebrief(
          "Right-sized reports-batch (4 CPU -> 500m)",
          "Freed 42 CPU of unused reservations across workers so orders-api scheduled with zero hardware spend.",
        );
        this.clearDecision();
        this.stage = 4;
        this.stageTimer = 0;
        return events;
      }
      if (optionId === "trap-untaint-cp") {
        this.runShellCommand(
          "cp-0",
          "kubectl taint nodes --all node-role.kubernetes.io/control-plane-",
          ["# Removed control-plane NoSchedule taint from cp-0, cp-1, cp-2"],
          "warning",
        );
        for (const n of this.state.nodes) {
          if (n.role === "control-plane") {
            n.taints = (n.taints ?? []).filter((t) => t !== TAINT_CONTROL_PLANE_NO_SCHEDULE);
            n.schedulable = true;
          }
        }
        this.recordMistake(
          decisionId,
          "Removed the control-plane NoSchedule taint — app Pods now share nodes with etcd and kube-apiserver.",
        );
        this.setCaption(CAPACITY_CAPTIONS.s1TrapUntaintCp(), events);
        this.schedulePendingQueue(events);
        this.clearDecision();
        this.stage = 4;
        this.stageTimer = 0;
        return events;
      }
      if (optionId === "trap-delete-pending") {
        const pendingOrders = this.state.pods.filter(
          (p) => p.workloadId === "orders-api" && p.phase === "pending",
        );
        this.runShellCommand(
          "cp-0",
          "kubectl delete pods -n shop --field-selector=status.phase=Pending",
          [`# Deleted ${pendingOrders.length} Pending Pod(s) — Deployment recreates them immediately`],
          "warning",
        );
        this.state.pods = this.state.pods.filter(
          (p) => !(p.workloadId === "orders-api" && p.phase === "pending"),
        );
        this.scaleWorkloadInternal("orders-api", 6, events);
        this.recordMistake(
          decisionId,
          "Deleting Pending Pods only causes the Deployment to recreate them Pending again.",
        );
        this.setCaption(CAPACITY_CAPTIONS.s1TrapDeletePending(), events);
        return events;
      }
      if (optionId === "trap-cpu-limits") {
        this.runShellCommand(
          "cp-0",
          "kubectl set resources deployment/orders-api -n shop --limits=cpu=2",
          [formatSetResourcesOutput("orders-api")],
          "warning",
        );
        this.recordMistake(
          decisionId,
          "Adding CPU limits has no effect on scheduling — the scheduler checks requests, not limits.",
        );
        this.setCaption(CAPACITY_CAPTIONS.s1TrapCpuLimits(), events);
        return events;
      }
    }

    // --- Scenario 2 ---
    if (decisionId === "s2-create-token") {
      if (optionId === "trap-rerun-old") {
        const expired = this.state.joinTokens[0]!;
        this.runShellCommand("worker-6", `sudo ${formatPrintJoinCommand(expired)}`, [
          "[preflight] Running pre-flight checks",
          "# Waiting for bootstrap token discovery (5m0s timeout)...",
        ]);
        this.clock.advance(KUBERNETES_CAPACITY_TIMINGS.kubeadmDiscoveryTimeoutSeconds);
        for (const l of formatExpiredTokenJoinError(expired.id)) {
          this.pushLog(l, { kind: "output", level: "error" });
        }
        this.recordMistake(
          decisionId,
          "Re-running the expired install-day join command wasted another 5 minutes on DiscoveryTimeout.",
        );
        return events;
      }
      if (optionId === "create-token-24h" || optionId === "trap-ttl-zero") {
        const forever = optionId === "trap-ttl-zero";
        const tok = createBootstrapToken({
          rng: this.rng,
          simSeconds: this.clock.now,
          ttlSeconds: forever ? null : KUBERNETES_CAPACITY_TIMINGS.bootstrapTokenDefaultTtlSeconds,
        });
        this.state.joinTokens.push(tok);
        this.activeTokenForJoin = tok;
        this.runShellCommand(
          "cp-0",
          forever
            ? "kubeadm token create --ttl 0 --print-join-command"
            : "kubeadm token create --print-join-command",
          [formatPrintJoinCommand(tok)],
          forever ? "warning" : "info",
        );
        if (forever) {
          this.recordMistake(
            decisionId,
            "Created a never-expiring bootstrap token (--ttl 0, TTL <forever>) — permanent join credential risk.",
          );
          this.setCaption(CAPACITY_CAPTIONS.s2TrapTtlZero(), events);
        } else {
          this.recordDebrief(
            "Minted a 24h bootstrap token",
            "Used kubeadm token create --print-join-command so the token expires automatically after 24 hours.",
          );
        }
        this.clearDecision();
        this.stage = 3;
        this.stageTimer = 0;
        return events;
      }
    }

    if (decisionId === "s2-run-join" && this.activeTokenForJoin) {
      const unsafe = optionId === "trap-skip-ca";
      if (unsafe) {
        this.recordMistake(
          decisionId,
          "Joined worker-6 with --discovery-token-unsafe-skip-ca-verification (skipped API server CA pinning).",
        );
        this.setCaption(CAPACITY_CAPTIONS.s2TrapUnsafeSkipCa(), events);
      } else {
        this.setCaption(CAPACITY_CAPTIONS.s2Joining(), events);
      }
      this.startWorker6Join(this.activeTokenForJoin, unsafe, events);
      this.clearDecision();
      this.stage = 5;
      this.stageTimer = 0;
      return events;
    }

    // --- Scenario 3 ---
    if (decisionId === "s3-contain-leak") {
      if (optionId === "set-memory-limits") {
        this.runShellCommand(
          "cp-0",
          "kubectl set resources deployment/image-resizer -n media --requests=memory=512Mi --limits=memory=1Gi",
          [formatSetResourcesOutput("image-resizer")],
        );
        this.updateWorkloadResourcesAndRoll(
          "image-resizer",
          { memoryRequestGiB: 0.5, memoryLimitGiB: 1 },
          events,
        );
        this.recordDebrief(
          "Contained leak with 1Gi memory limit",
          "Kernel OOM-killed image-resizer inside its own limit (OOMKilled -> CrashLoopBackOff), protecting all neighbors and Guaranteed postgres.",
        );
        this.clearDecision();
        this.stage = 4;
        this.stageTimer = 0;
        return events;
      }
      if (optionId === "trap-reboot-worker2") {
        const w2 = this.getNode("worker-2");
        if (w2) {
          w2.lifecycle = "rebooting";
          w2.power = "off";
          w2.healthLed = "off";
          w2.schedulable = false;
          w2.activity = "rebooting";
          this.worker2RebootTimer = 30;
          events.push({ type: "node-lifecycle", at: this.clock.now, nodeId: "worker-2", from: "ready", to: "rebooting" });
        }
        this.recomputeAllMetrics();
        // Record 15s availability dip on postgres from unnecessary node reboot
        this.totalTrackedSeconds += 15;
        this.recordMistake(
          decisionId,
          "Rebooting worker-2 caused an availability hit (including postgres) while the leak kept running on other workers.",
        );
        return events;
      }
      if (optionId === "trap-cordon-worker2") {
        this.runShellCommand("cp-0", "kubectl cordon worker-2", ["# Cordoned worker-2"], "warning");
        const w2 = this.getNode("worker-2");
        if (w2) {
          w2.lifecycle = "cordoned";
          w2.schedulable = false;
          w2.healthLed = "amber";
        }
        this.recordMistake(
          decisionId,
          "Cordoning worker-2 sacrificed node capacity without stopping the memory leak.",
        );
        return events;
      }
      if (optionId === "trap-delete-evicted-only") {
        const evictedMedia = this.state.failedPods.filter((fp) => fp.namespace === "media");
        this.runShellCommand(
          "cp-0",
          "kubectl delete pods -n media --field-selector=status.phase=Failed",
          [`# Deleted ${evictedMedia.length} Failed (Evicted) Pod(s) in namespace media`],
          "warning",
        );
        this.state.failedPods = this.state.failedPods.filter((fp) => fp.namespace !== "media");
        this.recordMistake(
          decisionId,
          "Deleting Evicted Pods only tidied up husks — the BestEffort leak continues until limits are set.",
        );
        return events;
      }
    }

    if (decisionId === "s3-rollback-cleanup") {
      const evictedCount = this.state.failedPods.length;
      this.runShellCommand(
        "cp-0",
        "kubectl rollout undo deployment/image-resizer -n media",
        ["# Rolled back deployment/image-resizer to previous healthy release"],
      );
      this.runShellCommand(
        "cp-0",
        "kubectl delete pods -A --field-selector=status.phase=Failed",
        [`# Deleted ${evictedCount} Failed (Evicted) Pod(s)`],
      );
      this.state.leakingWorkloads.delete("image-resizer");
      this.state.failedPods = [];
      this.updateWorkloadResourcesAndRoll(
        "image-resizer",
        { memoryRequestGiB: 0.5, memoryLimitGiB: 1 },
        events,
      );
      this.s3RolloutWaiting = true;
      this.clearDecision();
      this.stage = 6;
      this.stageTimer = 0;
      return events;
    }

    // --- Scenario 4 ---
    if (decisionId === "s4-priority-strategy") {
      if (optionId === "apply-priority-classes") {
        this.runShellCommand("cp-0", "kubectl apply -f priority-classes.yaml", [
          "# Created PriorityClasses business-critical (100000) and batch-low (-10)",
        ]);
        this.applyPriorityPreemption(false, events);
        this.setPhase("preempt", events);
        this.setCaption(CAPACITY_CAPTIONS.s4Preempting(), events);
        this.recordDebrief(
          "Configured business-critical & batch-low PriorityClasses",
          "payments-api gracefully preempted low-priority batch Pods without misusing system-cluster-critical.",
        );
        this.clearDecision();
        this.stage = 3;
        return events;
      }
      if (optionId === "scale-down-batch") {
        this.runShellCommand("cp-0", "kubectl scale deployment/reports-batch -n reports --replicas=8", [
          "# Scaled deployment/reports-batch down to 8 replicas",
        ]);
        this.scaleWorkloadInternal("reports-batch", 8, events);
        this.recordDebrief(
          "Temporarily scaled down reports-batch",
          "Freed capacity for payments-api without deleting the batch Deployment.",
        );
        this.clearDecision();
        this.stage = 3;
        return events;
      }
      if (optionId === "trap-system-cluster-critical") {
        this.runShellCommand(
          "cp-0",
          `kubectl patch deployment payments-api -n shop -p '{"spec":{"template":{"spec":{"priorityClassName":"system-cluster-critical"}}}}'`,
          ["# Patched payments-api to use system-cluster-critical (2000000000)"],
          "warning",
        );
        this.recordMistake(
          decisionId,
          "Assigned built-in system-cluster-critical (2000000000) to an application — reserved for critical Kubernetes system components.",
        );
        this.applyPriorityPreemption(true, events);
        this.setPhase("preempt", events);
        this.clearDecision();
        this.stage = 3;
        return events;
      }
      if (optionId === "trap-global-default-high") {
        this.runShellCommand("cp-0", "kubectl apply -f global-default-high.yaml", [
          "# Created PriorityClass all-high (value 100000, globalDefault: true)",
        ], "warning");
        this.state.priorityClasses.push({
          name: "all-high",
          value: 100000,
          globalDefault: true,
          preemptionPolicy: "PreemptLowerPriority",
        });
        for (const w of this.state.workloads) {
          if (w.resources && !w.resources.priorityClassName) {
            w.resources.priorityClassName = "all-high";
            w.resources.priority = 100000;
          }
        }
        this.schedulePendingQueue(events);
        this.recordMistake(
          decisionId,
          "Making a high PriorityClass globalDefault gives every app the same priority — preemption finds No preemption victims found for incoming pod.",
        );
        return events;
      }
      if (optionId === "trap-delete-batch") {
        this.runShellCommand("cp-0", "kubectl delete deployment/reports-batch -n reports", [
          "# Deleted deployment/reports-batch",
        ], "warning");
        this.scaleWorkloadInternal("reports-batch", 0, events);
        this.recordMistake(
          decisionId,
          "Deleted the reports-batch Deployment — weekly reports are lost; prefer PriorityClasses or a temporary scale-down.",
        );
        this.clearDecision();
        this.stage = 3;
        return events;
      }
    }

    // --- Scenario 5 ---
    if (decisionId === "s5-add-limitrange") {
      if (optionId === "apply-limitrange") {
        const lr: NumericLimitRange = {
          namespace: "reports",
          name: "reports-defaults",
          defaultRequestCpu: 0.25,
          defaultRequestMemoryGiB: 0.5,
          defaultLimitMemoryGiB: 1,
          info: {
            namespace: "reports",
            name: "reports-defaults",
            defaultRequest: { cpu: "250m", memory: "512Mi" },
            default: { memory: "1Gi" },
          },
        };
        this.state.limitRanges.push(lr);
        this.runShellCommand("cp-0", "kubectl apply -f reports-limits.yaml", [
          "# Created LimitRange reports-defaults (defaultRequest 250m/512Mi, default memory limit 1Gi)",
        ]);
        const expW = this.getWorkload("reports-export");
        if (expW) {
          this.createPodViaReplicaSet(expW, events, { missingSpecs: true });
          this.createPodViaReplicaSet(expW, events, { missingSpecs: true });
        }
        this.recordDebrief(
          "Paired ResourceQuota with LimitRange",
          "Default requests (250m / 512Mi) and memory limit (1Gi) let reports-export pods pass admission cleanly.",
        );
        this.clearDecision();
        this.stage = 3;
        this.stageTimer = 0;
        return events;
      }
      if (optionId === "trap-delete-quota-early") {
        this.state.quotas = this.state.quotas.filter((q) => q.name !== "reports-quota");
        this.runShellCommand("cp-0", "kubectl delete resourcequota reports-quota -n reports", [
          "# Deleted ResourceQuota reports-quota",
        ], "warning");
        const expW = this.getWorkload("reports-export");
        if (expW) {
          this.createPodViaReplicaSet(expW, events, { missingSpecs: true });
          this.createPodViaReplicaSet(expW, events, { missingSpecs: true });
        }
        this.recordMistake(
          decisionId,
          "Deleted reports-quota instead of adding a LimitRange — namespace is now unprotected.",
        );
        this.clearDecision();
        this.stage = 5;
        this.stageTimer = 0;
        return events;
      }
    }

    if (decisionId === "s5-handle-ceiling") {
      if (optionId === "keep-quota-talk") {
        this.runShellCommand("cp-0", "kubectl scale deployment/reports-batch -n reports --replicas=15", [
          "# Scaled deployment/reports-batch to 15 replicas (within 8 CPU quota)",
        ]);
        this.scaleWorkloadInternal("reports-batch", 15, events);
        this.recordDebrief(
          "Kept ResourceQuota intact at ceiling",
          "Recognized exceeded quota as working as designed and coordinated with the reports team.",
        );
      } else if (optionId === "raise-quota-reason") {
        const q = this.state.quotas.find((x) => x.name === "reports-quota");
        if (q) {
          q.hard["requests.cpu"] = 12;
          q.hardDisplay["requests.cpu"] = "12";
        }
        this.scaleWorkloadInternal("reports-batch", 20, events);
        this.recordDebrief(
          "Raised reports-quota deliberately to 12 CPU",
          "Verified cluster headroom before adjusting the namespace quota with a documented reason.",
        );
      } else if (optionId === "trap-delete-quota") {
        this.state.quotas = this.state.quotas.filter((q) => q.name !== "reports-quota");
        this.recordMistake(
          decisionId,
          "Deleted reports-quota — a noisy namespace can now monopolize the cluster again.",
        );
      } else if (optionId === "trap-huge-quota") {
        const q = this.state.quotas.find((x) => x.name === "reports-quota");
        if (q) {
          q.hard["requests.cpu"] = 1000;
          q.hardDisplay["requests.cpu"] = "1000";
        }
        this.recordMistake(
          decisionId,
          "Set reports-quota to 1000 CPU (far above cluster capacity), effectively disabling the guardrail.",
        );
      }
      this.clearDecision();
      this.stage = 5;
      this.stageTimer = 0;
      return events;
    }

    // --- Scenario 6 ---
    if (decisionId === "s6-order-decision") {
      if (optionId === "make-room-first") {
        this.runShellCommand(
          "cp-0",
          "kubectl set resources deployment/reports-batch -n reports --requests=cpu=500m,memory=2Gi",
          [formatSetResourcesOutput("reports-batch")],
        );
        this.updateWorkloadResourcesAndRoll(
          "reports-batch",
          { cpuRequest: 0.5, memoryRequestGiB: 2 },
          events,
        );
        this.s6RoomMade = true;
        this.setPhase("capacity", events);
        this.recordDebrief(
          "Freed capacity before raising HPA maxReplicas",
          "Pending web-frontend replicas landed immediately, then raising maxReplicas let HPA absorb peak load.",
        );
        this.clearDecision();
        this.stage = this.s6MaxRaised ? 4 : 2;
        this.stageTimer = 0;
        return events;
      }
      if (optionId === "trap-raise-max-only") {
        this.runShellCommand(
          "cp-0",
          `kubectl patch hpa web-frontend -n shop -p '{"spec":{"maxReplicas":16}}'`,
          ["# Patched HPA web-frontend maxReplicas -> 16 (without freeing cluster CPU first)"],
          "warning",
        );
        const web = this.getWorkload("web-frontend");
        if (web?.hpa) {
          web.hpa.maxReplicas = 16;
        }
        this.s6MaxRaised = true;
        // HPA immediately creates more Pending Pods!
        this.scaleWorkloadInternal("web-frontend", 14, events);
        this.recordMistake(
          decisionId,
          "Raised HPA maxReplicas without freeing cluster capacity first — only created more Pending Pods.",
        );
        // Keep decision open so learner still frees capacity
        return events;
      }
      if (optionId === "trap-min-equals-max") {
        this.runShellCommand(
          "cp-0",
          `kubectl patch hpa web-frontend -n shop -p '{"spec":{"minReplicas":10,"maxReplicas":10}}'`,
          ["# Patched HPA web-frontend minReplicas=10, maxReplicas=10"],
          "warning",
        );
        const web = this.getWorkload("web-frontend");
        if (web?.hpa) {
          web.hpa.minReplicas = 10;
        }
        this.recordMistake(
          decisionId,
          "Setting minReplicas = maxReplicas loses elasticity and wastes capacity after the sale without fixing the Pending Pods.",
        );
        return events;
      }
    }

    if (decisionId === "s6-raise-max") {
      this.runShellCommand(
        "cp-0",
        `kubectl patch hpa web-frontend -n shop -p '{"spec":{"maxReplicas":16}}'`,
        ["# Patched HPA web-frontend maxReplicas -> 16"],
      );
      const web = this.getWorkload("web-frontend");
      if (web?.hpa) {
        web.hpa.maxReplicas = 16;
      }
      this.s6MaxRaised = true;
      this.clearDecision();
      this.stage = 4;
      this.stageTimer = 0;
      return events;
    }

    // --- Scenario 7 ---
    if (decisionId === "s7-unblock-drain") {
      if (optionId === "scale-down-batch-night") {
        this.runShellCommand("cp-0", "kubectl scale deployment/reports-batch -n reports --replicas=6", [
          "# Scaled deployment/reports-batch down to 6 replicas for the maintenance window",
        ]);
        this.scaleWorkloadInternal("reports-batch", 6, events);
        this.recordDebrief(
          "Created N+1 headroom before draining worker-4",
          "Scaling reports-batch down let the Pending web-frontend replacement start, unblocking the PDB drain cleanly.",
        );
        this.clearDecision();
        this.stage = 3;
        return events;
      }
      if (optionId === "join-spare-worker6") {
        const tok = createBootstrapToken({
          rng: this.rng,
          simSeconds: this.clock.now,
          ttlSeconds: KUBERNETES_CAPACITY_TIMINGS.bootstrapTokenDefaultTtlSeconds,
        });
        this.state.joinTokens.push(tok);
        this.startWorker6Join(tok, false, events);
        this.recordDebrief(
          "Joined worker-6 to establish N+1 headroom",
          "Pending web-frontend replacement landed on worker-6, unblocking the worker-4 drain with zero outage.",
        );
        this.clearDecision();
        this.stage = 3;
        return events;
      }
      if (optionId === "trap-disable-eviction") {
        this.runShellCommand(
          "cp-0",
          "kubectl drain worker-4 --ignore-daemonsets --delete-emptydir-data --disable-eviction",
          ["# Warning: --disable-eviction bypasses PodDisruptionBudgets"],
          "warning",
        );
        this.drain.disableEviction = true;
        this.attemptDrainPass(events);
        this.totalTrackedSeconds += 25; // brief outage below minAvailable
        this.recordMistake(
          decisionId,
          "Used --disable-eviction to bypass the web-frontend PDB, dropping healthy replicas below minAvailable: 2.",
        );
        this.clearDecision();
        this.stage = 3;
        return events;
      }
      if (optionId === "trap-delete-pdb") {
        this.runShellCommand("cp-0", "kubectl delete pdb web-frontend -n shop", [
          "# Deleted PDB web-frontend",
        ], "warning");
        const web = this.getWorkload("web-frontend");
        if (web) web.disruption = undefined;
        this.attemptDrainPass(events);
        this.totalTrackedSeconds += 25;
        this.recordMistake(
          decisionId,
          "Deleted the web-frontend PodDisruptionBudget instead of providing N+1 drain headroom.",
        );
        this.clearDecision();
        this.stage = 3;
        return events;
      }
      if (optionId === "trap-poweroff-no-drain") {
        const w4 = this.getNode("worker-4");
        if (w4) {
          w4.lifecycle = "failed";
          w4.power = "off";
          w4.healthLed = "red";
        }
        this.recomputeAllMetrics();
        this.totalTrackedSeconds += 30;
        this.recordMistake(
          decisionId,
          "Powered off worker-4 without draining — immediate app disruption on worker-4.",
        );
        if (w4) {
          w4.lifecycle = "draining";
          w4.power = "on";
          w4.healthLed = "amber";
        }
        return events;
      }
    }

    if (decisionId === "s7-uncordon") {
      this.runShellCommand("cp-0", "kubectl uncordon worker-4", ["# Uncordoned worker-4"]);
      const w4 = this.getNode("worker-4");
      if (w4) {
        w4.lifecycle = "ready";
        w4.schedulable = true;
        w4.healthLed = "green";
        delete w4.activity;
        events.push({ type: "node-lifecycle", at: this.clock.now, nodeId: "worker-4", from: "cordoned", to: "ready" });
      }
      this.schedulePendingQueue(events);
      this.clearDecision();
      this.stage = 5;
      this.stageTimer = 0;
      return events;
    }

    // --- Scenario 8 (Sale weekend challenge) ---
    if (decisionId === "s8-beat1-rightsize") {
      if (optionId === "rightsize-reports") {
        this.runShellCommand(
          "cp-0",
          "kubectl set resources deployment/reports-batch -n reports --requests=cpu=500m,memory=2Gi",
          [formatSetResourcesOutput("reports-batch")],
        );
        this.updateWorkloadResourcesAndRoll("reports-batch", { cpuRequest: 0.5, memoryRequestGiB: 2 }, events);
      } else {
        for (const n of this.state.nodes) {
          if (n.role === "control-plane") {
            n.taints = (n.taints ?? []).filter((t) => t !== TAINT_CONTROL_PLANE_NO_SCHEDULE);
            n.schedulable = true;
          }
        }
        this.schedulePendingQueue(events);
        this.recordMistake(decisionId, "Removed control-plane taint instead of right-sizing reports-batch.");
      }
      this.clearDecision();
      this.s8SubStep = 2;
      this.stageTimer = 0;
      return events;
    }

    if (decisionId === "s8-beat2-join") {
      const forever = optionId === "trap-ttl-zero-join";
      const unsafeCa = optionId === "trap-unsafe-ca-join";
      const tok = createBootstrapToken({
        rng: this.rng,
        simSeconds: this.clock.now,
        ttlSeconds: forever ? null : KUBERNETES_CAPACITY_TIMINGS.bootstrapTokenDefaultTtlSeconds,
      });
      this.state.joinTokens.push(tok);
      if (forever) {
        this.recordMistake(decisionId, "Created a --ttl 0 never-expiring bootstrap token.");
      }
      if (unsafeCa) {
        this.recordMistake(decisionId, "Skipped CA verification with --discovery-token-unsafe-skip-ca-verification.");
      }
      this.startWorker6Join(tok, unsafeCa, events);
      this.clearDecision();
      this.s8SubStep = 4;
      this.stageTimer = 0;
      return events;
    }

    if (decisionId === "s8-beat3-hpa") {
      const web = this.getWorkload("web-frontend");
      if (web?.hpa) {
        web.hpa.maxReplicas = 16;
        if (optionId === "trap-min-equals-max") {
          web.hpa.minReplicas = 16;
          this.recordMistake(decisionId, "Pinned minReplicas = maxReplicas, losing post-sale elasticity.");
        }
      }
      this.runShellCommand(
        "cp-0",
        `kubectl patch hpa web-frontend -n shop -p '{"spec":{"maxReplicas":16}}'`,
        ["# Patched HPA web-frontend maxReplicas -> 16"],
      );
      this.clearDecision();
      this.s8SubStep = 7;
      this.stageTimer = 0;
      return events;
    }

    if (decisionId === "s8-beat4-memory") {
      if (optionId === "limit-rollback-clean") {
        this.state.leakingWorkloads.delete("image-resizer");
        this.state.failedPods = this.state.failedPods.filter((fp) => fp.namespace !== "media");
        this.updateWorkloadResourcesAndRoll("image-resizer", { memoryRequestGiB: 0.5, memoryLimitGiB: 1 }, events);
        this.runShellCommand(
          "cp-0",
          "kubectl set resources deployment/image-resizer -n media --requests=memory=512Mi --limits=memory=1Gi",
          [formatSetResourcesOutput("image-resizer")],
        );
      } else {
        this.recordMistake(decisionId, "Cordoned worker-2 instead of setting memory limits on image-resizer.");
        this.state.leakingWorkloads.delete("image-resizer");
      }
      this.clearDecision();
      this.s8SubStep = 10;
      this.stageTimer = 0;
      return events;
    }

    if (decisionId === "s8-beat5-priority") {
      const useSys = optionId === "trap-system-cluster-critical";
      if (useSys) {
        this.recordMistake(decisionId, "Assigned system-cluster-critical to payments-api.");
      }
      this.applyPriorityPreemption(useSys, events);
      this.clearDecision();
      this.s8SubStep = 12;
      this.stageTimer = 0;
      return events;
    }

    return events;
  }

  private buildComponents(): ComponentState[] {
    const v = `v${KUBERNETES_CAPACITY_VERSION}`;
    return [
      { id: "kube-apiserver", name: "kube-apiserver", group: "Control Plane", version: v, available: true, progressing: false, degraded: false },
      { id: "kube-controller-manager", name: "kube-controller-manager", group: "Control Plane", version: v, available: true, progressing: false, degraded: false },
      { id: "kube-scheduler", name: "kube-scheduler", group: "Control Plane", version: v, available: true, progressing: false, degraded: false },
      { id: "etcd", name: "etcd", group: "Control Plane", version: "3.7.0-0", available: true, progressing: false, degraded: false },
      { id: "coredns", name: "CoreDNS", group: "Addons", version: "v1.14.6", available: true, progressing: false, degraded: false },
      { id: "kube-proxy", name: "kube-proxy", group: "Addons", version: v, available: true, progressing: false, degraded: false },
      { id: "metrics-server", name: "metrics-server", group: "Addons", version: "installed", available: true, progressing: false, degraded: false },
    ];
  }

  snapshot(): ClusterSnapshot {
    const wMap = this.workloadsById();
    const capacity: CapacityState = {
      failedPods: this.state.failedPods.map((fp) => ({ ...fp })),
      priorityClasses: this.state.priorityClasses.map((pc) => ({ ...pc })),
      quotas: buildNamespaceQuotaInfos({
        quotas: this.state.quotas,
        pods: this.state.pods,
        workloadsById: wMap,
      }),
      limitRanges: this.state.limitRanges.map((lr) => ({
        namespace: lr.info.namespace,
        name: lr.info.name,
        ...(lr.info.defaultRequest ? { defaultRequest: { ...lr.info.defaultRequest } } : {}),
        ...(lr.info.default ? { default: { ...lr.info.default } } : {}),
      })),
      joinTokens: toJoinTokenInfos(this.state.joinTokens),
    };

    const nodes: NodeState[] = this.state.nodes.map((n) => ({
      ...n,
      ...(n.taints !== undefined ? { taints: [...n.taints] } : {}),
      ...(n.pressure !== undefined ? { pressure: [...n.pressure] } : {}),
    }));

    const workloads: WorkloadState[] = this.state.workloads.map((w) => ({
      ...w,
      ...(w.disruption ? { disruption: { ...w.disruption } } : {}),
      ...(w.resources ? { resources: { ...w.resources } } : {}),
      ...(w.hpa ? { hpa: { ...w.hpa } } : {}),
    }));

    const pods: PodState[] = this.state.pods.map((p) => ({
      id: p.id,
      workloadId: p.workloadId,
      nodeId: p.nodeId,
      phase: p.phase,
      ...(p.reason !== undefined ? { reason: p.reason } : {}),
      ...(p.crashCount !== undefined ? { crashCount: p.crashCount } : {}),
      ...(p.restartAtSimSeconds !== undefined ? { restartAtSimSeconds: p.restartAtSimSeconds } : {}),
      ...(p.statusText !== undefined ? { statusText: p.statusText } : {}),
      ...(p.lastTerminationReason !== undefined ? { lastTerminationReason: p.lastTerminationReason } : {}),
      ...(p.nominatedNodeId !== undefined ? { nominatedNodeId: p.nominatedNodeId } : {}),
    }));

    // Build groups excluding unjoined spare nodes from group counts cleanly
    const joinedClusterShim: CoreCluster = {
      racks: this.racks,
      servers: this.servers,
      nodes: nodes.filter((n) => n.joined !== false),
      workloads,
      pods: [],
      groups: this.groups.map((g) => ({
        ...g,
        nodeIds: g.nodeIds.filter((id) => this.getNode(id)?.joined !== false),
      })),
      nodeRackById: new Map(),
      preferNoScheduleNodeIds: new Set(),
      degradedNodeIds: new Set(),
      groupTargetVersions: new Map([
        ["control-plane", KUBERNETES_CAPACITY_VERSION],
        ["workers", KUBERNETES_CAPACITY_VERSION],
      ]),
    };

    return {
      simSeconds: this.clock.now,
      platformId: "kubernetes-capacity",
      platformName: "Kubernetes (kubeadm)",
      vocabulary: KUBERNETES_CAPACITY_VOCABULARY,
      fromVersion: this.lesson.cluster.fromVersion,
      toVersion: this.lesson.cluster.toVersion,
      clusterVersion: KUBERNETES_CAPACITY_VERSION,
      phases: this.phases.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress: this.overallProgress,
      finished: this.finished,
      stalled: this.stalled,
      datacenter: {
        racks: this.racks.map((r) => ({ ...r })),
        servers: this.servers.map((s) => ({ ...s })),
        ...(this.networkDevices ? { networkDevices: cloneNetworkDevices(this.networkDevices) } : {}),
        ...(this.networkLinks ? { networkLinks: cloneNetworkLinks(this.networkLinks) } : {}),
      },
      nodes,
      workloads,
      pods,
      components: this.buildComponents(),
      groups: buildGroupStates(joinedClusterShim),
      alerts: this.alerts.map((a) => ({ ...a })),
      caption: { ...this.caption, ...(this.caption.term ? { term: { ...this.caption.term } } : {}) },
      ...(this.pendingDecision
        ? {
            pendingDecision: {
              ...this.pendingDecision,
              options: this.pendingDecision.options.map((o) => ({ ...o })),
            },
          }
        : {}),
      operationLog: this.logLines.map((l) => ({ ...l })),
      capacity,
    };
  }

  score(): ScoreReport {
    const availabilityByWorkload: Record<Id, number> = {};
    const sloMet: Record<Id, boolean> = {};
    let weightedPenalty = 0;

    for (const w of this.state.workloads) {
      const avail =
        this.totalTrackedSeconds <= 0
          ? 1
          : Math.max(0, Math.min(1, (this.availableSecondsByWorkload.get(w.id) ?? 0) / this.totalTrackedSeconds));
      availabilityByWorkload[w.id] = avail;
      const target = w.sloTarget ?? 0;
      const met = target === 0 || avail >= target;
      sloMet[w.id] = met;
      if (!met) {
        // Checkout apps (payments-api, web-frontend) weigh most; batch & broken app have sloTarget 0.
        const weight = w.id === "payments-api" || w.id === "web-frontend" ? 20 : 12;
        weightedPenalty += weight;
      }
    }

    let total = 100 - weightedPenalty - this.mistakes.length * 15;
    if (!this.finished) {
      total = Math.min(total, 50);
    }

    const endPct = this.computeWorkerCpuPercentages();
    const workers = this.state.nodes.filter((n) => n.role === "worker" && n.joined !== false);
    const totalFreeCpu = workers.reduce((s, n) => s + Math.max(0, n.capacityCpu - n.allocatedCpu), 0);
    const nPlusOne = totalFreeCpu >= 16;

    const debrief: DebriefEntry[] = [
      {
        title: "Cluster capacity summary (requested vs used)",
        body:
          `Start: ${this.state.stats.startRequestedCpuPct}% CPU requested / ${this.state.stats.startUsedCpuPct}% used. ` +
          `End: ${endPct.requestedPct}% CPU requested / ${endPct.usedPct}% used across ${workers.length} joined workers. ` +
          `Nodes added: ${this.state.stats.nodesAdded}.`,
      },
      {
        title: "Scheduling, eviction & reliability metrics",
        body:
          `Evicted (node-pressure): ${this.state.stats.evictedByPressureCount}, ` +
          `Preempted: ${this.state.stats.preemptedCount}, ` +
          `OOMKilled: ${this.state.stats.oomKilledCount}, ` +
          `Total Pod Pending time: ${formatSimDuration(this.state.stats.totalPodPendingSeconds)}.`,
      },
      {
        title: "Maintenance headroom (N+1)",
        body: nPlusOne
          ? `Free requested CPU across workers: ${totalFreeCpu.toFixed(1)} CPU (>= 1 worker = 16 CPU). Any single worker can be drained cleanly.`
          : `Free requested CPU across workers: ${totalFreeCpu.toFixed(1)} CPU (< 16 CPU single-worker capacity). Keep at least one worker's worth of headroom for PDB-safe drains.`,
      },
      ...this.debriefNotes,
    ];

    return {
      availabilityByWorkload,
      sloMet,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes.map((m) => ({ ...m })),
      total: Math.max(0, Math.min(100, Math.round(total))),
      debrief,
    };
  }
}

export { CLUSTER_CA_CERT_HASH };
