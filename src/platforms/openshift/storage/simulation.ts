import {
  AvailabilityTracker,
  buildCoreCluster,
  buildGroupStates,
  cloneDatacenter,
  cloneNodes,
  clonePods,
  cloneWorkloads,
  DEFAULT_POD_TIMING,
  evictDrainablePods,
  formatSimDuration,
  placeInitialPods,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
  SeededRng,
  selectBestNode,
  setNodeLifecycleState,
  SimClock,
  stepPods,
  type CoreCluster,
  type DebriefEntry,
  type MistakeRecord,
} from "../../../core";
import type {
  Caption,
  ClusterSnapshot,
  ClusterSpec,
  ComponentState,
  Decision,
  Id,
  LessonDefinition,
  LogLine,
  Mode,
  NodeState,
  PhaseInfo,
  PlatformVocabulary,
  PlayerAction,
  ScoreReport,
  SimEvent,
  Simulation,
  StorageClusterState,
} from "../../../core/contracts";
import {
  cloneStorageClusterState,
  formatCrushLocation,
  StorageEngine,
  type StorageEngineEvent,
  type StorageFailureDomain,
} from "../../../core/storage";
import {
  buildStorageDisksAndOsds,
  CEPH_DEFAULTS,
  ODF_FULL_RATIOS,
  PV_BACKED_WORKLOAD_IDS,
  STORAGE_LESSON_SETTINGS,
  STORAGE_LESSON_VERSIONS,
  STORAGE_MONITORS,
  STORAGE_POOLS,
  STORAGE_WORKER_NODES,
  STORAGE_WORKLOAD_NAMESPACES,
} from "../../../lessons/storage-disk-failure/cluster";
import {
  KubernetesNodeLifecycleController,
  TAINT_UNREACHABLE_NO_EXECUTE,
  TAINT_UNREACHABLE_NO_SCHEDULE,
} from "../../kubernetes/nodeLifecycle";
import {
  orderedOpenShiftGroupNodeIds,
  stepOpenShiftOperatorRunlevel,
} from "../mco";
import { createOperators, OPERATOR_RUNLEVELS, type InternalOperator } from "../operators";
import { OPENSHIFT_VOCABULARY } from "../simulation";
import { StorageAlertEvaluator } from "./alerts";
import { STORAGE_CAPTIONS } from "./captions";
import {
  buildHealthChecks,
  CMD_CEPH_HEALTH_DETAIL,
  CMD_CEPH_OSD_TREE,
  CMD_CEPH_SET_NOOUT,
  CMD_CEPH_STATUS,
  CMD_CEPH_UNSET_NOOUT,
  CMD_DELETE_REMOVAL_JOB,
  CMD_DESCRIBE_LVS,
  CMD_ENABLE_CEPH_TOOLS,
  CMD_GET_CEPHCLUSTER,
  CMD_GET_OSD_PODS,
  CMD_GET_RELEASED_PV,
  CMD_GET_REMOVAL_POD,
  CMD_GET_STORAGECLUSTER,
  CMD_GET_TOOLS_POD,
  CMD_LOGS_REMOVAL_JOB,
  CMD_PROJECT_STORAGE,
  CMD_RSH_TOOLS_POD,
  CMD_SCALE_DOWN_OCS,
  CMD_SCALE_DOWN_ROOK,
  CMD_SCALE_UP_OCS,
  CMD_SCALE_UP_ROOK,
  formatCephHealthDetail,
  formatCephOsdTree,
  formatCephStatusOutput,
  formatDeletePvCommand,
  formatDescribeLvsEvents,
  formatGetOsdPodByIdCommand,
  formatOcGetCephCluster,
  formatOcGetOsdPodsWide,
  formatOcGetReleasedPv,
  formatOcGetStorageCluster,
  formatOcGetStorageClusterFailureDomain,
  formatOsdFailedCrashLog,
  formatOsdMarkingOutLog,
  formatProcessRemovalCommand,
  formatRemovalJobLogCompleted,
  formatRemovalJobLogHealthy,
  formatRemovalJobLogMarkingOut,
  formatRemovalJobLogNotOkToDestroy,
  formatRemovalJobLogRemovingDeployment,
  formatRemovalJobLogRemovingPvc,
  formatScaleOsdCommand,
  STORAGE_SHELL_PROMPT,
  TOOLBOX_SHELL_PROMPT,
  type MonitorStatusInfo,
} from "./outputFormatters";
import { RookPdbController } from "./rookPdb";

export const OPENSHIFT_STORAGE_VOCABULARY: PlatformVocabulary = {
  ...OPENSHIFT_VOCABULARY,
  workloadInstance: "Pod",
  operation: "Storage Operations",
};

const MAX_LOG_LINES = 220;
const WORKER_NODE_IDS = STORAGE_WORKER_NODES.map((w) => w.id);
const RACK_BY_NODE = new Map<Id, Id>(STORAGE_WORKER_NODES.map((w) => [w.id, w.rackId]));

interface DecisionEntry {
  decision: Decision;
  handler: (optionId: Id, at: number, events: SimEvent[]) => boolean;
}

interface FailureTimelineRecord {
  label: string;
  downAt?: number;
  outAt?: number;
  backfillStartAt?: number;
  backfillEndAt?: number;
  healthyAt?: number;
}

type S8NodePhase = "idle" | "cordoned" | "draining" | "updating" | "rebooting" | "post" | "done";

interface S8NodeTracker {
  nodeId: Id;
  phase: S8NodePhase;
  phaseRemaining: number;
  drainBlockedPdb?: string;
  drainRetryAccum: number;
  drainBlockedEmitted: boolean;
}

function cloneSpec(spec: ClusterSpec): ClusterSpec {
  return {
    fromVersion: spec.fromVersion,
    toVersion: spec.toVersion,
    channel: spec.channel,
    racks: spec.racks.map((r) => ({ ...r })),
    machines: spec.machines.map((m) => ({ ...m })),
    groups: spec.groups.map((g) => ({ ...g })),
    workloads: spec.workloads.map((w) => ({
      ...w,
      disruption: w.disruption ? { ...w.disruption } : undefined,
      vm: w.vm ? { ...w.vm } : undefined,
    })),
    ...(spec.networkDevices !== undefined
      ? { networkDevices: spec.networkDevices.map((d) => ({ ...d })) }
      : {}),
    ...(spec.networkLinks !== undefined
      ? { networkLinks: spec.networkLinks.map((l) => ({ ...l, a: { ...l.a }, b: { ...l.b } })) }
      : {}),
    ...(spec.disks !== undefined ? { disks: spec.disks.map((d) => ({ ...d })) } : {}),
  };
}

function namespaceForWorkload(workloadId: Id): string {
  return STORAGE_WORKLOAD_NAMESPACES[workloadId] ?? "shop";
}

function getPhasesForScenario(scenarioId: Id): PhaseInfo[] {
  switch (scenarioId) {
    case "one-disk-dies":
      return [
        { id: "healthy", label: "Healthy" },
        { id: "disk-failed", label: "Disk Failed (0–10m)" },
        { id: "backfill", label: "Auto-Out & Backfill" },
        { id: "recovered", label: "HEALTH_OK" },
      ];
    case "replace-disk":
      return [
        { id: "inspect", label: "Inspect" },
        { id: "scale-down", label: "Scale Down" },
        { id: "remove-osd", label: "ocs-osd-removal" },
        { id: "swap-disk", label: "Swap Drive" },
        { id: "rebalance", label: "Restore & Rebalance" },
      ];
    case "whole-server-fails":
      return [
        { id: "healthy", label: "Healthy" },
        { id: "server-failed", label: "Server Failed" },
        { id: "repair-window", label: "Repair Window" },
        { id: "recovered", label: "Recovered" },
      ];
    case "whole-rack-dark":
      return [
        { id: "healthy", label: "Healthy" },
        { id: "rack-dark", label: "Rack C Dark" },
        { id: "subtree-hold", label: "Subtree Hold (>10m)" },
        { id: "power-restored", label: "Power Restored" },
      ];
    case "second-failure-degraded":
      return [
        { id: "healthy", label: "Healthy" },
        { id: "first-failure", label: "osd.7 Degraded" },
        { id: "second-failure", label: "Second Failure" },
        { id: "recovered", label: "Recovered" },
      ];
    case "console-default-host":
      return [
        { id: "inspect-topology", label: "Host Domain" },
        { id: "rack-dark", label: "Rack C Dark" },
        { id: "volumes-frozen", label: "Volumes Frozen" },
        { id: "power-restored", label: "Power Restored" },
      ];
    case "running-out-of-room":
      return [
        { id: "high-usage", label: "68% Used" },
        { id: "backfill-toofull", label: "80% backfill_toofull" },
        { id: "cluster-full", label: "85% OSD_FULL" },
        { id: "capacity-added", label: "Capacity Added" },
      ];
    case "update-meets-ceph":
      return [
        { id: "pre-checks", label: "Pre-checks" },
        { id: "operators", label: "Operators" },
        { id: "drain-rack-a", label: "Rack A Drain" },
        { id: "drain-rack-b", label: "Rack B Drain" },
        { id: "drain-rack-c", label: "Rack C Drain" },
        { id: "completed", label: "Updated" },
      ];
    default:
      return [{ id: "healthy", label: "Healthy" }];
  }
}

export class OpenShiftStorageSimulation implements Simulation {
  readonly mode: Mode;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly cluster: CoreCluster;
  private readonly engine: StorageEngine;
  private readonly lifecycleController: KubernetesNodeLifecycleController;
  private readonly alertEvaluator = new StorageAlertEvaluator();
  private readonly rookPdb: RookPdbController;
  private readonly availability: AvailabilityTracker;
  private readonly avoidableAvailability: AvailabilityTracker;
  private readonly phases: PhaseInfo[];
  private readonly fromVersion: string;
  private readonly toVersion: string;
  private readonly failureDomain: StorageFailureDomain;
  private readonly flexibleScaling: boolean;
  private readonly workloadPgIds = new Map<Id, string[]>();
  private readonly monitors: MonitorStatusInfo[];
  private readonly operationLog: LogLine[] = [];
  private readonly mistakes: MistakeRecord[] = [];
  private readonly decisionDebrief: DebriefEntry[] = [];
  private readonly timeline: FailureTimelineRecord = { label: "Primary incident" };

  private currentPhaseId: Id;
  private clusterVersion: string;
  private finished = false;
  private stalled = false;
  private caption: Caption;
  private activeDecision?: DecisionEntry;
  private pendingDecision?: Decision;
  private nextPodCounter = 100;

  // Live node reachability & slow ops tracking
  private readonly offlineNodeIds = new Set<Id>();
  private readonly cordonedNodeIds = new Set<Id>();
  private slowOpsSeconds = 0;
  private lowestCopiesReached: number = CEPH_DEFAULTS.size;
  private avoidableOneCopySeconds = 0;

  // Scenario-specific state
  private s1Failed = false;
  private s1DecisionAsked = false;
  private s1AlertDownLogged = false;
  private s1AutoOutLogged = false;
  private s1DiskUnavailLogged = false;
  private s1Worker3RebootUntil?: number;
  private s1NooutTrapSet = false;
  private s1NooutFixAsked = false;

  private s2Step = 0; // 0=init, 1=inspect, 2=scale-down, 3=remove, 4=delete-pv+swap, 5=restore, 6=rebalance
  private s2OperatorsScaledDown = false;
  private s2ScaledDownOsdIds = new Set<number>();
  private s2SwapRemaining = 0;
  private s2SwapStage: "none" | "removed" | "new" | "done" = "none";
  private s2RebalanceStarted = false;

  private s3Failed = false;
  private s3DecisionAsked = false;
  private s3NooutChosen = false;
  private s3ReturnAt = 2430; // ~40 min after failure at t=30
  private s3Returned = false;
  private s3NearFullNoted = false;

  private s4Dark = false;
  private s4SubtreeNoted = false;
  private s4DecisionAsked = false;
  private s4ForcedOut = false;
  private s4PowerRestored = false;

  private s5FirstFailed = false;
  private s5DecisionAsked = false;
  private s5SecondFailed = false;
  private s5MaintenanceDeferred = false;
  private s5Worker4ReturnAt?: number;
  private s5Worker4Returned = false;
  private s5PostCleanRebootStarted = false;

  private s6Dark = false;
  private s6FrozenNoted = false;
  private s6DecisionAsked = false;
  private s6Restored = false;

  private s7Failed = false;
  private s7ToofullNoted = false;
  private s7FullNoted = false;
  private s7DecisionAsked = false;
  private s7CapacityAdded = false;
  private s7ClientWriteAccum = 0;

  private s8Operators: InternalOperator[] = [];
  private s8RunlevelIdx = 0;
  private s8Stage: "pre-checks" | "operators" | "nodes" | "done" = "pre-checks";
  private s8StageRemaining = 60;
  private s8Trackers = new Map<Id, S8NodeTracker>();
  private s8DecisionAsked = false;
  private s8RackADrainNoted = false;
  private s8RackBBlockedNoted = false;
  private s8PdbRestoredNoted = false;

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ) {
    this.mode = mode;
    this.scenarioId = scenarioId;
    this.rng = new SeededRng(seed);
    this.phases = getPhasesForScenario(scenarioId);
    this.currentPhaseId = this.phases[0]!.id;

    const spec = cloneSpec(lesson.cluster);
    if (scenarioId === "update-meets-ceph") {
      spec.fromVersion = STORAGE_LESSON_VERSIONS.updateFromVersion;
      spec.toVersion = STORAGE_LESSON_VERSIONS.updateToVersion;
      // Allow worker pool to attempt 2 concurrent drains so Rook's blocking PDB visibly holds Rack B!
      const workerGroup = spec.groups.find((g) => g.id === "worker");
      if (workerGroup) workerGroup.maxUnavailable = 2;
      // Relax app PDBs in Scenario 8 so Rook's OSD PDBs are the clean, unambiguous drain blocker,
      // and allow planned single-node drain restarts (~25s) on 1-replica workloads without failing SLO.
      for (const w of spec.workloads) {
        if (w.id === "postgres" || w.id === "orders-db" || w.id === "image-registry") {
          w.disruption = undefined;
          w.sloTarget = 0.95;
        }
      }
    }

    this.fromVersion = spec.fromVersion;
    this.toVersion = spec.toVersion;
    this.clusterVersion = spec.fromVersion;
    this.failureDomain = scenarioId === "console-default-host" ? "host" : "rack";
    this.flexibleScaling = scenarioId === "console-default-host";

    this.cluster = buildCoreCluster(spec);
    // Pin postgres and orders-db cleanly on workers in Rack A & B (never on worker-3 in S3 or worker-4 in S5).
    const pinned: Record<Id, Id> = {
      postgres: "worker-0",
      "orders-db": "worker-1",
      "image-registry": "worker-2",
      "prometheus-k8s": "worker-0",
    };
    placeInitialPods(this.cluster, pinned, this.rng);

    const { disks, osds } = buildStorageDisksAndOsds();
    const initialUsage =
      scenarioId === "running-out-of-room"
        ? STORAGE_LESSON_SETTINGS.scenario7InitialUsageFraction
        : STORAGE_LESSON_SETTINGS.initialUsageFraction;

    this.engine = new StorageEngine({
      seed,
      failureDomain: this.failureDomain,
      size: CEPH_DEFAULTS.size,
      minSize: CEPH_DEFAULTS.minSize,
      ratios: { ...ODF_FULL_RATIOS },
      initialUsageFraction: initialUsage,
      backfillRateMiBPerSec:
        scenarioId === "whole-server-fails"
          ? 1600
          : STORAGE_LESSON_SETTINGS.backfillRateMiBPerSec,
      maxBackfillsPerOsd: CEPH_DEFAULTS.maxBackfillsPerOsd,
      maxActiveRecoveriesPerOsd: CEPH_DEFAULTS.maxActiveRecoveriesPerOsd,
      downOutIntervalSeconds: CEPH_DEFAULTS.downOutIntervalSeconds,
      downOutCheckIntervalSeconds: CEPH_DEFAULTS.downOutCheckIntervalSeconds,
      downOutSubtreeLimit: CEPH_DEFAULTS.downOutSubtreeLimit,
      minInRatio: CEPH_DEFAULTS.minInRatio,
      avgObjectSizeMiB: STORAGE_LESSON_SETTINGS.avgObjectSizeMiB,
      pools: STORAGE_POOLS,
      osds,
      disks,
    });

    this.monitors = STORAGE_MONITORS.map((m) => ({
      name: m.name,
      nodeId: m.nodeId,
      rank: m.rank,
      inQuorum: true,
    }));

    this.mapWorkloadsToPgs();

    this.lifecycleController = new KubernetesNodeLifecycleController(this.cluster.nodes);
    for (const pod of this.cluster.pods) {
      this.lifecycleController.registerPod(pod.id);
    }

    const allDomains =
      this.failureDomain === "host" ? [...WORKER_NODE_IDS] : ["rack-a", "rack-b", "rack-c"];
    this.rookPdb = new RookPdbController({
      failureDomainType: this.failureDomain,
      allFailureDomains: allDomains,
      maintenanceTimeoutSeconds: CEPH_DEFAULTS.osdMaintenanceTimeoutSeconds,
    });

    this.availability = new AvailabilityTracker(this.cluster.workloads);
    this.avoidableAvailability = new AvailabilityTracker(this.cluster.workloads);

    // Initialize Scenario 8 operators & node trackers if needed.
    if (scenarioId === "update-meets-ceph") {
      this.s8Operators = createOperators(this.fromVersion, this.rng);
      // Compress operator durations slightly so Scenario 8 reaches node drains smoothly (~5 min sim time).
      for (const op of this.s8Operators) {
        op.remainingSeconds = Math.max(15, Math.round(op.remainingSeconds * 0.08));
      }
      for (const node of this.cluster.nodes) {
        this.s8Trackers.set(node.id, {
          nodeId: node.id,
          phase: "idle",
          phaseRemaining: 0,
          drainRetryAccum: 0,
          drainBlockedEmitted: false,
        });
      }
    }

    this.caption = this.initScenarioStart();
  }

  /**
   * Maps each PV-backed workload deterministically to a slice of pool 1 PGs (RBD striping).
   */
  private mapWorkloadsToPgs(): void {
    const pool1Pgs = this.engine
      .getPlacementGroups()
      .filter((pg) => pg.poolId === 1)
      .map((pg) => pg.id);
    const sliceSize = Math.floor(pool1Pgs.length / PV_BACKED_WORKLOAD_IDS.length);
    for (let i = 0; i < PV_BACKED_WORKLOAD_IDS.length; i++) {
      const wid = PV_BACKED_WORKLOAD_IDS[i]!;
      const slice = pool1Pgs.slice(i * sliceSize, (i + 1) * sliceSize);
      this.workloadPgIds.set(wid, slice);
    }
  }

  private initScenarioStart(): Caption {
    const usagePct = Math.round(
      (this.scenarioId === "running-out-of-room"
        ? STORAGE_LESSON_SETTINGS.scenario7InitialUsageFraction
        : STORAGE_LESSON_SETTINGS.initialUsageFraction) * 100,
    );

    if (this.scenarioId === "replace-disk") {
      // Scenario 2 begins after Scenario 1's backfill has finished: osd.7 is down & out, PGs active+clean.
      this.engine.failDisk("disk-worker-3-1", 0);
      this.engine.markOsdOut(7, 0);
      // Complete backfill instantly at t=0 so the learner begins with HEALTH_OK + dead disk in bay.
      let t = 0;
      while (!this.engine.areAllPgsClean() && t < 10000) {
        t += 60;
        this.engine.step(60, t);
      }
      this.logCommand(STORAGE_SHELL_PROMPT, CMD_ENABLE_CEPH_TOOLS, 0);
      this.logOutput(
        [
          "# enableCephTools set to true on storagecluster.ocs.openshift.io/ocs-storagecluster",
        ],
        0,
      );
      this.logCommand(STORAGE_SHELL_PROMPT, `${CMD_GET_TOOLS_POD} && ${CMD_RSH_TOOLS_POD}`, 0);
      this.logCephStatus(0);
      this.timeline.label = "osd.7 disk replacement";
      this.timeline.downAt = 0;
      this.timeline.outAt = 0;
      return STORAGE_CAPTIONS.s2Intro();
    }

    if (this.scenarioId === "console-default-host") {
      this.logCommand(STORAGE_SHELL_PROMPT, CMD_GET_STORAGECLUSTER, 0);
      this.logOutput(formatOcGetStorageCluster(), 0);
      this.logOutput(
        [
          "# oc get storagecluster ocs-storagecluster -n openshift-storage -o yaml (excerpt)",
          ...formatOcGetStorageClusterFailureDomain("host", true),
        ],
        0,
      );
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_OSD_TREE, 0);
      this.logOutput(formatCephOsdTree(this.engine.getOsds(), "host"), 0);
      return STORAGE_CAPTIONS.s6Intro();
    }

    if (this.scenarioId === "running-out-of-room") {
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, 0);
      this.logCephStatus(0);
      return STORAGE_CAPTIONS.s7Intro();
    }

    if (this.scenarioId === "update-meets-ceph") {
      this.logCommand(STORAGE_SHELL_PROMPT, CMD_GET_CEPHCLUSTER, 0);
      this.logOutput(formatOcGetCephCluster("HEALTH_OK"), 0);
      return STORAGE_CAPTIONS.s8Intro();
    }

    this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, 0);
    this.logCephStatus(0);
    return STORAGE_CAPTIONS.introHealthy(this.failureDomain, usagePct);
  }

  // -------------------------------------------------------------------------
  // Public Simulation API
  // -------------------------------------------------------------------------

  snapshot(): ClusterSnapshot {
    const simSeconds = this.clock.now;
    const { health, checks } = this.computeCurrentHealth(simSeconds);
    const recoveryStats = this.engine.getLastRecoveryStats();
    const degraded = this.engine.getDegradedObjects();
    const bucketFlags = this.engine.getBucketFlags();
    const usage = this.engine.getClusterUsage();

    const storage: StorageClusterState = {
      name: "ocs-storagecluster-cephcluster",
      health,
      checks,
      failureDomain: this.failureDomain,
      replicas: { size: CEPH_DEFAULTS.size, minSize: CEPH_DEFAULTS.minSize },
      osds: this.engine.exportOsdStates(),
      disks: this.engine.getDiskStates(),
      monitors: this.monitors.map((m) => ({
        name: m.name,
        nodeId: m.nodeId,
        inQuorum: m.inQuorum,
      })),
      pgStates: this.engine.getPgStateCounts(),
      pgTotal: this.engine.getPlacementGroups().length,
      ...(degraded !== undefined ? { degradedObjects: degraded } : {}),
      usage,
      ratios: { ...ODF_FULL_RATIOS },
      flags: this.engine.getClusterFlags(),
      ...(bucketFlags.length > 0 ? { bucketFlags } : {}),
      ...(recoveryStats.bytesPerSec > 0 || recoveryStats.flows.length > 0
        ? { recovery: recoveryStats }
        : {}),
    };

    const dc = cloneDatacenter(this.cluster);
    const disks = this.engine.getDiskLayouts().map((d) => ({ ...d }));

    const components: ComponentState[] =
      this.scenarioId === "update-meets-ceph"
        ? this.s8Operators.map((o) => ({ ...o.state }))
        : [
            {
              id: "storage",
              name: "storage",
              group: "ODF 4.22",
              version: this.clusterVersion,
              available: health !== "HEALTH_ERR",
              progressing: !this.engine.areAllPgsClean(),
              degraded: health === "HEALTH_ERR",
              ...(checks.length > 0 ? { message: checks[0]!.summary } : {}),
            },
            {
              id: "rook-ceph-operator",
              name: "rook-ceph-operator",
              group: "ODF 4.22",
              version: STORAGE_LESSON_VERSIONS.odfStorageClusterVersion,
              available: !this.s2OperatorsScaledDown,
              progressing: false,
              degraded: false,
              ...(this.s2OperatorsScaledDown ? { message: "Scaled to 0 replicas" } : {}),
            },
            {
              id: "ocs-operator",
              name: "ocs-operator",
              group: "ODF 4.22",
              version: STORAGE_LESSON_VERSIONS.odfStorageClusterVersion,
              available: !this.s2OperatorsScaledDown,
              progressing: false,
              degraded: false,
              ...(this.s2OperatorsScaledDown ? { message: "Scaled to 0 replicas" } : {}),
            },
          ];

    return {
      simSeconds,
      platformId: "openshift-storage",
      platformName: "OpenShift Data Foundation",
      vocabulary: OPENSHIFT_STORAGE_VOCABULARY,
      fromVersion: this.fromVersion,
      toVersion: this.toVersion,
      clusterVersion: this.clusterVersion,
      phases: this.phases.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress: this.computeOverallProgress(),
      finished: this.finished,
      stalled: this.stalled,
      datacenter: {
        ...dc,
        disks,
      },
      nodes: cloneNodes(this.cluster.nodes),
      workloads: cloneWorkloads(this.cluster.workloads),
      pods: clonePods(this.cluster.pods),
      components,
      groups: buildGroupStates(this.cluster),
      alerts: this.alertEvaluator.getActiveAlerts(),
      caption: { ...this.caption, ...(this.caption.term ? { term: { ...this.caption.term } } : {}) },
      ...(this.pendingDecision !== undefined
        ? {
            pendingDecision: {
              ...this.pendingDecision,
              options: this.pendingDecision.options.map((o) => ({ ...o })),
            },
          }
        : {}),
      operationLog: this.operationLog.map((l) => ({ ...l })),
      storage: cloneStorageClusterState(storage),
    };
  }

  advance(simSeconds: number): SimEvent[] {
    if (this.finished || this.pendingDecision) return [];
    const total = Math.max(0, simSeconds);
    if (total === 0) return [];

    const events: SimEvent[] = [];
    let remaining = total;
    const maxStep = 5;

    while (remaining > 1e-6 && !this.finished && !this.pendingDecision) {
      const dt = Math.min(maxStep, remaining);
      remaining -= dt;
      this.stepInternal(dt, events);
    }

    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished || this.pendingDecision) return [];

    const collected: SimEvent[] = [];
    const maxIterations = 2400; // up to 12,000 sim seconds (~3.3 h)
    for (let i = 0; i < maxIterations; i++) {
      const stepEvents: SimEvent[] = [];
      this.stepInternal(5, stepEvents);
      collected.push(...stepEvents);

      if (this.finished || this.pendingDecision) break;
      const meaningful = stepEvents.some(
        (e) =>
          e.type === "phase-changed" ||
          e.type === "disk-status" ||
          e.type === "osd-status" ||
          e.type === "alert-fired" ||
          e.type === "decision-required" ||
          e.type === "drain-blocked" ||
          e.type === "node-lifecycle" ||
          e.type === "caption" ||
          e.type === "finished",
      );
      if (meaningful) break;
    }

    return collected;
  }

  act(action: PlayerAction): SimEvent[] {
    if (action.type !== "choose" || !this.activeDecision || !this.pendingDecision) {
      return [];
    }
    if (action.decisionId !== this.pendingDecision.id) {
      return [];
    }

    const events: SimEvent[] = [];
    const at = this.clock.now;
    const entry = this.activeDecision;
    const resolved = entry.handler(action.optionId, at, events);
    if (resolved) {
      this.activeDecision = undefined;
      this.pendingDecision = undefined;
      this.stalled = false;
    }
    return events;
  }

  score(): ScoreReport {
    // Scenarios 4, 6, and 7 have unavoidable outage windows (rack power loss or pre-decision OSD_FULL);
    // score SLOs on avoidableAvailability so a 0-mistake optimal run scores 100.
    const useAvoidable =
      this.scenarioId === "whole-rack-dark" ||
      this.scenarioId === "console-default-host" ||
      this.scenarioId === "running-out-of-room";
    const tracker = useAvoidable ? this.avoidableAvailability : this.availability;

    const dataSafetyPenalty =
      this.avoidableOneCopySeconds > 0
        ? Math.min(20, Math.ceil(this.avoidableOneCopySeconds / 120) * 5)
        : 0;

    const report = tracker.buildScoreReport({
      workloads: this.cluster.workloads,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes,
      debrief: this.buildDebrief(),
      finished: this.finished,
      timePenalty: dataSafetyPenalty,
    });

    return report;
  }

  // -------------------------------------------------------------------------
  // Core tick loop
  // -------------------------------------------------------------------------

  private stepInternal(dt: number, events: SimEvent[]): void {
    const at = this.clock.advance(dt);

    // 1. Run scenario-specific script / state machine triggers.
    switch (this.scenarioId) {
      case "one-disk-dies":
        this.stepScenario1(at, events);
        break;
      case "replace-disk":
        this.stepScenario2(dt, at, events);
        break;
      case "whole-server-fails":
        this.stepScenario3(at, events);
        break;
      case "whole-rack-dark":
        this.stepScenario4(at, events);
        break;
      case "second-failure-degraded":
        this.stepScenario5(at, events);
        break;
      case "console-default-host":
        this.stepScenario6(at, events);
        break;
      case "running-out-of-room":
        this.stepScenario7(dt, at, events);
        break;
      case "update-meets-ceph":
        this.stepScenario8(dt, at, events);
        break;
    }

    if (this.pendingDecision) {
      this.stalled = true;
      return;
    }

    // 2. Step StorageEngine (down->out timer, CRUSH placement, throttled backfill & recovery).
    const storageResult = this.engine.step(dt, at);
    this.handleStorageEngineEvents(storageResult.events, events);

    // Track backfill start/end and lowest copy count.
    if (
      this.timeline.backfillStartAt === undefined &&
      (storageResult.recoveryBytesPerSec > 0 || storageResult.flows.length > 0)
    ) {
      this.timeline.backfillStartAt = at;
    }
    if (
      this.timeline.backfillStartAt !== undefined &&
      this.timeline.backfillEndAt === undefined &&
      this.engine.areAllPgsClean()
    ) {
      this.timeline.backfillEndAt = at;
    }

    const minCopies = this.engine.getMinActingCopies();
    if (minCopies < this.lowestCopiesReached) {
      this.lowestCopiesReached = minCopies;
    }
    const isUnavoidableOutageWindow =
      (this.scenarioId === "whole-rack-dark" && this.s4Dark && !this.s4PowerRestored) ||
      (this.scenarioId === "console-default-host" && this.s6Dark && !this.s6Restored) ||
      (this.scenarioId === "running-out-of-room" && this.s7FullNoted);
    if (minCopies <= 1 && !isUnavoidableOutageWindow) {
      this.avoidableOneCopySeconds += dt;
    }

    // 3. Step Kubernetes Node Lifecycle Controller (for server & rack outages).
    const reachability = new Map<Id, boolean>();
    for (const n of this.cluster.nodes) {
      reachability.set(n.id, !this.offlineNodeIds.has(n.id));
    }
    const lcEvents = this.lifecycleController.step({
      dt,
      simSeconds: at,
      reachabilityByNode: reachability,
      controlPlaneAvailable: true,
      pods: this.cluster.pods,
      workloadsById: new Map(this.cluster.workloads.map((w) => [w.id, w])),
      namespaceForWorkload,
    });
    this.applyNodeLifecycleEvents(lcEvents, at, events);

    // 4. Step pods (terminating/starting/pending).
    stepPods(dt, at, this.cluster, DEFAULT_POD_TIMING, events, this.rng);

    // 5. Update `storageBlocked` and availability for PV-backed workloads.
    this.recomputeStorageBlockedAndAvailability(dt, isUnavoidableOutageWindow);

    // 6. Update SLOW_OPS timer (after 30s when inactive PGs or OSD_FULL exist).
    const hasBlockedIo = this.engine.getInactivePgCount() > 0 || this.engine.isAnyOsdFull();
    if (hasBlockedIo) {
      this.slowOpsSeconds += dt;
    } else {
      this.slowOpsSeconds = 0;
    }

    // 7. Reconcile Rook PDBs in Scenario 8 (and track health checks).
    if (this.scenarioId === "update-meets-ceph") {
      const rookOut = this.rookPdb.reconcile({
        engine: this.engine,
        unschedulableNodeIds: this.cordonedNodeIds,
        simSeconds: at,
      });
      for (const line of rookOut.logs) {
        this.logInfo(line, at);
      }
    }

    // 8. Evaluate Prometheus alerts strictly per facts §8.
    const { health, checks } = this.computeCurrentHealth(at);
    const storageNodeRecords = WORKER_NODE_IDS.map((id) =>
      this.lifecycleController.getRecord(id),
    ).filter((r): r is NonNullable<typeof r> => r !== undefined);

    this.alertEvaluator.step(
      {
        dt,
        simSeconds: at,
        engine: this.engine,
        health,
        checks,
        monitors: this.monitors,
        storageNodeRecords,
      },
      events,
    );

    if (health === "HEALTH_OK" && this.timeline.downAt !== undefined && this.timeline.healthyAt === undefined) {
      if (this.engine.areAllPgsClean()) {
        this.timeline.healthyAt = at;
      }
    }
  }

  private computeCurrentHealth(simSeconds: number) {
    const slowOps =
      this.slowOpsSeconds >= CEPH_DEFAULTS.slowOpSeconds
        ? {
            count: Math.max(1, this.engine.getInactivePgCount() || 4),
            oldestSeconds: Math.round(this.slowOpsSeconds),
            osdId: this.engine.getOsds().find((o) => o.up && o.in)?.id ?? 0,
          }
        : undefined;

    return buildHealthChecks({
      engine: this.engine,
      monitors: this.monitors,
      simSeconds,
      slowOps,
    });
  }

  private recomputeStorageBlockedAndAvailability(
    dt: number,
    isUnavoidableOutageWindow: boolean,
  ): void {
    recomputeWorkloadAvailability(this.cluster);

    for (const w of this.cluster.workloads) {
      const pgIds = this.workloadPgIds.get(w.id);
      if (pgIds) {
        const blocked = this.engine.arePgsBlocked(pgIds);
        w.storageBlocked = blocked;
        if (blocked) {
          // Matching contracts.ts: "Its pods keep running but can't read or write, so it counts as unavailable."
          w.availableReplicas = 0;
        }
      } else {
        w.storageBlocked = false;
      }
    }

    this.availability.record(dt, this.cluster.workloads);
    if (!isUnavoidableOutageWindow) {
      this.avoidableAvailability.record(dt, this.cluster.workloads);
    }
  }

  private handleStorageEngineEvents(
    engineEvents: readonly StorageEngineEvent[],
    outEvents: SimEvent[],
  ): void {
    for (const ev of engineEvents) {
      if (ev.type === "disk-health-changed") {
        outEvents.push({
          type: "disk-status",
          at: ev.at,
          diskId: ev.diskId,
          health: ev.health,
        });
      } else if (ev.type === "osd-status-changed") {
        outEvents.push({
          type: "osd-status",
          at: ev.at,
          osdId: ev.osdId,
          up: ev.up,
          in: ev.in,
        });
      } else if (ev.type === "osd-auto-out") {
        this.logWarn(formatOsdMarkingOutLog(ev.osdId, ev.downSeconds), ev.at);
        if (this.timeline.outAt === undefined) {
          this.timeline.outAt = ev.at;
        }
      }
    }
  }

  private applyNodeLifecycleEvents(
    lcEvents: ReturnType<KubernetesNodeLifecycleController["step"]>,
    at: number,
    outEvents: SimEvent[],
  ): void {
    for (const rec of this.lifecycleController.getAllRecords()) {
      const node = this.cluster.nodes.find((n) => n.id === rec.nodeId);
      if (!node) continue;
      node.readyCondition = rec.readyCondition;
      node.unreachable = !rec.reachable;
      node.taints = this.lifecycleController.getNodeTaints(rec.nodeId);
    }

    for (const ev of lcEvents) {
      if (ev.type === "zone-mode-changed" || ev.type === "master-disruption-mode") continue;
      const node = this.cluster.nodes.find((n) => n.id === ev.nodeId);
      if (!node) continue;

      if (ev.type === "node-not-ready") {
        const prev = setNodeLifecycleState(this.cluster, node, "not-ready");
        if (this.offlineNodeIds.has(node.id)) {
          node.power = "off";
        }
        this.logWarn(ev.eventText, at);
        outEvents.push({
          type: "node-lifecycle",
          at,
          nodeId: node.id,
          from: prev,
          to: "not-ready",
        });
        for (const pod of this.cluster.pods) {
          if (pod.nodeId === node.id) {
            pod.unreachable = true;
          }
        }
      } else if (ev.type === "node-ready") {
        // Clean up any terminating pods that were waiting on this node.
        const staleTerminatingIds = new Set<Id>();
        for (const pod of this.cluster.pods) {
          if (pod.nodeId === node.id) {
            pod.unreachable = false;
            if (pod.phase === "terminating") {
              staleTerminatingIds.add(pod.id);
              this.lifecycleController.unregisterPod(pod.id);
            }
          }
        }
        if (staleTerminatingIds.size > 0) {
          this.cluster.pods = this.cluster.pods.filter((p) => !staleTerminatingIds.has(p.id));
          recomputeNodeAllocations(this.cluster);
        }
        const prev = setNodeLifecycleState(this.cluster, node, "ready");
        this.logInfo(ev.eventText, at);
        outEvents.push({
          type: "node-lifecycle",
          at,
          nodeId: node.id,
          from: prev,
          to: "ready",
        });
      } else if (ev.type === "taint-added") {
        if (ev.taint === TAINT_UNREACHABLE_NO_SCHEDULE || ev.taint === TAINT_UNREACHABLE_NO_EXECUTE) {
          this.logInfo(`# Taint added to ${ev.nodeName}: ${ev.taint}`, at);
        }
      } else if (ev.type === "pod-taint-deleted") {
        const pod = this.cluster.pods.find((p) => p.id === ev.podId);
        const workload = this.cluster.workloads.find((w) => w.id === ev.workloadId);
        if (!pod || !workload) continue;
        pod.phase = "terminating";
        pod.remainingSeconds = 999999; // stays Terminating until node returns
        this.logWarn(ev.eventText, at);
        outEvents.push({ type: "pod-evicted", at, podId: pod.id, fromNodeId: ev.nodeId });

        // Deployments get an immediate replacement; StatefulSets wait (at-most-one).
        if (workload.controller === "Deployment") {
          const newId = `${workload.id}-${this.nextPodCounter++}`;
          const target = selectBestNode(workload, this.cluster, this.rng);
          this.cluster.pods.push({
            id: newId,
            workloadId: workload.id,
            nodeId: target ? target.id : null,
            phase: target ? "starting" : "pending",
            remainingSeconds: target ? DEFAULT_POD_TIMING.startingSeconds : 0,
          });
          this.lifecycleController.registerPod(newId);
          recomputeNodeAllocations(this.cluster);
          if (target) {
            outEvents.push({ type: "pod-scheduled", at, podId: newId, toNodeId: target.id });
          } else {
            outEvents.push({ type: "pod-pending", at, podId: newId });
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 1: One disk dies
  // -------------------------------------------------------------------------

  private stepScenario1(at: number, events: SimEvent[]): void {
    // 1. Fail osd.7 at t = 60 s.
    if (!this.s1Failed && at >= 60) {
      this.s1Failed = true;
      const engEvents: StorageEngineEvent[] = [];
      this.engine.failDisk("disk-worker-3-1", at, engEvents);
      this.handleStorageEngineEvents(engEvents, events);
      this.timeline.label = "osd.7 disk failure (worker-3, Rack B)";
      this.timeline.downAt = at;

      this.logWarn(
        formatOsdFailedCrashLog(7, formatCrushLocation(this.engine.getOsd(7)!, "rack"), 4),
        at,
      );
      this.logCephHealthDetail(at);
      this.setPhase("disk-failed", at, events);
      this.setCaption(STORAGE_CAPTIONS.s1DiskFailed(), at, events);
      return;
    }

    // Complete worker-3 reboot trap if player chose it.
    if (this.s1Worker3RebootUntil !== undefined && at >= this.s1Worker3RebootUntil) {
      this.s1Worker3RebootUntil = undefined;
      this.offlineNodeIds.delete("worker-3");
      const engEvents: StorageEngineEvent[] = [];
      this.engine.markOsdUp(6, at, { events: engEvents });
      this.handleStorageEngineEvents(engEvents, events);
      this.logInfo("# worker-3 finished rebooting: osd.6 returned up, but osd.7's disk is still dead", at);
    }

    // 2. Challenge decision at minute 3 after failure (t = 240 s).
    if (this.mode === "challenge" && this.s1Failed && !this.s1DecisionAsked && at >= 240) {
      this.s1DecisionAsked = true;
      this.askDecision(
        {
          id: "s1-disk-failed-action",
          prompt:
            "osd.7 on worker-3 (Rack B) has been down for 3 minutes. Affected PGs are active+undersized+degraded on 2 copies and apps are unaffected. What do you do?",
          options: [
            {
              id: "let-rebalance",
              label: "Let Ceph re-replicate at 10 min and plan the disk replacement",
              detail: "Keep worker-3 online and let mon_osd_down_out_interval (600 s) trigger same-rack backfill.",
            },
            {
              id: "reboot-worker-3",
              label: "Reboot worker-3 to try bringing osd.7 back",
              detail: "Takes worker-3 (and healthy osd.6) offline for a ~12 min bare-metal reboot.",
            },
            {
              id: "set-noout",
              label: "Run 'ceph osd set noout' so nothing moves",
              detail: "Prevents Ceph from marking osd.7 out at 10 minutes.",
            },
          ],
        },
        (optId, actAt, actEvents) => {
          if (optId === "let-rebalance") {
            this.decisionDebrief.push({
              title: "Disk failure response (minute 3)",
              body: "Good call: letting Ceph auto-out osd.7 at 600 s restores 3-way redundancy within Rack B without disrupting worker-3 or healthy osd.6.",
            });
            return true;
          }
          if (optId === "reboot-worker-3") {
            this.mistakes.push({
              decisionId: "s1-disk-failed-action",
              note: "Rebooted worker-3 for a failed disk — took healthy osd.6 down too while the dead drive remained dead.",
            });
            this.decisionDebrief.push({
              title: "Mistake: Rebooting worker-3 for a dead disk",
              body: "Rebooting a storage node cannot fix a dead NVMe drive; it needlessly took worker-3's healthy osd.6 offline for ~12 minutes.",
            });
            this.offlineNodeIds.add("worker-3");
            this.s1Worker3RebootUntil = actAt + STORAGE_LESSON_SETTINGS.serverRebootSeconds;
            const engEvents: StorageEngineEvent[] = [];
            this.engine.markOsdDown(6, actAt, engEvents);
            this.handleStorageEngineEvents(engEvents, actEvents);
            this.logWarn("# worker-3 rebooting (~12 min) — healthy osd.6 also went down!", actAt);
            return true;
          }
          // set-noout trap
          this.mistakes.push({
            decisionId: "s1-disk-failed-action",
            note: "Set global noout for a dead disk that isn't coming back, delaying recovery past 15 min (CephOSDDiskNotResponding).",
          });
          this.decisionDebrief.push({
            title: "Mistake: Setting noout for a permanently failed disk",
            body: "noout is for short planned maintenance (reboots/board swaps), not dead drives. Leaving noout set keeps PGs on 2 copies indefinitely.",
          });
          this.engine.setClusterFlag("noout");
          this.s1NooutTrapSet = true;
          this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_SET_NOOUT, actAt);
          this.logOutput(["noout is set"], actAt);
          return true;
        },
        at,
        events,
      );
      return;
    }

    // If player set noout trap, let CephOSDDiskNotResponding fire at 15 min (t = 960), then prompt to unset noout.
    if (this.s1NooutTrapSet && !this.s1NooutFixAsked && at >= 980) {
      this.s1NooutFixAsked = true;
      this.askDecision(
        {
          id: "s1-unset-noout",
          prompt:
            "15 minutes have passed with noout set: CephOSDDiskNotResponding fired and osd.7 is still stuck in/down with no recovery. Unset noout now?",
          style: "command",
          shellPrompt: TOOLBOX_SHELL_PROMPT,
          options: [
            {
              id: "unset-noout",
              label: CMD_CEPH_UNSET_NOOUT,
              detail: "Clears noout so Ceph immediately marks osd.7 out and starts same-rack backfill.",
            },
          ],
        },
        (_optId, actAt) => {
          this.engine.unsetClusterFlag("noout");
          this.s1NooutTrapSet = false;
          this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_UNSET_NOOUT, actAt);
          this.logOutput(["noout is unset"], actAt);
          return true;
        },
        at,
        events,
      );
      return;
    }

    // 3. Beat at 5 min down (CephOSDDown).
    if (!this.s1AlertDownLogged && this.alertEvaluator.isAlertActive("alert-ceph-osd-down")) {
      this.s1AlertDownLogged = true;
      this.setCaption(STORAGE_CAPTIONS.s1AlertOsdDown(), at, events);
    }

    // 4. Beat at 10 min auto-out.
    if (!this.s1AutoOutLogged && !this.engine.getOsd(7)!.in) {
      this.s1AutoOutLogged = true;
      this.setPhase("backfill", at, events);
      this.setCaption(STORAGE_CAPTIONS.s1AutoOutBackfill(), at, events);
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
    }

    // 5. Beat at 11 min (CephOSDDiskUnavailable).
    if (
      !this.s1DiskUnavailLogged &&
      this.alertEvaluator.isAlertActive("alert-ceph-disk-unavailable-7")
    ) {
      this.s1DiskUnavailLogged = true;
      this.setCaption(STORAGE_CAPTIONS.s1DiskUnavailable(), at, events);
    }

    // 6. Finish when backfill completes and all PGs are active+clean.
    if (this.s1AutoOutLogged && this.engine.areAllPgsClean() && !this.s1Worker3RebootUntil) {
      this.setPhase("recovered", at, events);
      this.setCaption(STORAGE_CAPTIONS.s1HealthyAgain(), at, events);
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
      this.finish(true, at, events);
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 2: Replace the disk (hands-on terminal procedure)
  // -------------------------------------------------------------------------

  private stepScenario2(dt: number, at: number, events: SimEvent[]): void {
    // Step 1: Inspect OSD pods & toolbox status.
    if (this.s2Step === 0 && at >= 5) {
      this.s2Step = 1;
      this.askDecision(
        {
          id: "s2-step1-inspect",
          prompt:
            "Step 1: Verify which OSD pod is in CrashLoopBackOff before touching the cluster.",
          style: "command",
          shellPrompt: STORAGE_SHELL_PROMPT,
          options: [
            {
              id: "inspect-osd-pods",
              label: CMD_GET_OSD_PODS,
              detail: "Lists OSD pods with status and node placement (shows rook-ceph-osd-7 CrashLoopBackOff on worker-3).",
            },
            {
              id: "remove-healthy-trap",
              label: formatProcessRemovalCommand("6", false),
              detail: "Run ocs-osd-removal immediately against worker-3's healthy first disk (osd.6).",
            },
          ],
        },
        (optId, actAt) => {
          if (optId === "remove-healthy-trap") {
            this.mistakes.push({
              decisionId: "s2-step1-inspect",
              note: "Ran ocs-osd-removal against healthy osd.6 while it was still up.",
            });
            this.logCommand(STORAGE_SHELL_PROMPT, formatProcessRemovalCommand("6", false), actAt);
            this.logOutput([formatRemovalJobLogHealthy(actAt, 6)], actAt, "warning");
            return false; // stay on step so learner can run the right command
          }
          this.logCommand(STORAGE_SHELL_PROMPT, CMD_GET_OSD_PODS, actAt);
          this.logOutput(
            formatOcGetOsdPodsWide(this.engine.getOsds(), this.s2ScaledDownOsdIds),
            actAt,
          );
          this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_OSD_TREE, actAt);
          this.logOutput(formatCephOsdTree(this.engine.getOsds(), "rack"), actAt);
          return true;
        },
        at,
        events,
      );
      return;
    }

    // Step 2: Scale down rook-ceph-operator, ocs-operator, and rook-ceph-osd-7.
    if (this.s2Step === 1 && at >= 15) {
      this.s2Step = 2;
      this.setPhase("scale-down", at, events);
      this.askDecision(
        {
          id: "s2-step2-scale-down",
          prompt:
            "Step 2: Scale down rook-ceph-operator, ocs-operator, and rook-ceph-osd-7 before running ocs-osd-removal.",
          style: "command",
          shellPrompt: STORAGE_SHELL_PROMPT,
          options: [
            {
              id: "scale-down-all",
              label: `${CMD_SCALE_DOWN_ROOK} && ${CMD_SCALE_DOWN_OCS} && ${formatScaleOsdCommand(7)}`,
              detail: "Prevents operators from recreating the failed OSD deployment while you remove it.",
            },
            {
              id: "skip-scale-trap",
              label: formatProcessRemovalCommand("7,8", false),
              detail: "Skip scaling operators down and process osd.7 and osd.8 (different racks) together.",
            },
          ],
        },
        (optId, actAt, actEvents) => {
          if (optId === "skip-scale-trap") {
            this.mistakes.push({
              decisionId: "s2-step2-scale-down",
              note: "Skipped scaling operators down and passed multiple OSD IDs (7,8) across failure domains to ocs-osd-removal.",
            });
            this.logCommand(STORAGE_SHELL_PROMPT, formatProcessRemovalCommand("7,8", false), actAt);
            this.logOutput(
              [
                formatRemovalJobLogMarkingOut(actAt, 7),
                formatRemovalJobLogNotOkToDestroy(actAt, 7),
                "# ocs-osd-removal waits when removing multiple OSDs across failure domains would drop PGs below min_size",
              ],
              actAt,
              "warning",
            );
            return false;
          }
          this.s2OperatorsScaledDown = true;
          this.s2ScaledDownOsdIds.add(7);
          this.logCommand(STORAGE_SHELL_PROMPT, CMD_SCALE_DOWN_ROOK, actAt);
          this.logCommand(STORAGE_SHELL_PROMPT, CMD_SCALE_DOWN_OCS, actAt);
          this.logCommand(STORAGE_SHELL_PROMPT, formatScaleOsdCommand(7), actAt);
          this.logCommand(STORAGE_SHELL_PROMPT, formatGetOsdPodByIdCommand(7), actAt);
          this.logOutput(["# No rook-ceph-osd-7 pods running"], actAt);
          this.setCaption(STORAGE_CAPTIONS.s2OperatorsScaledDown(), actAt, actEvents);
          return true;
        },
        at,
        events,
      );
      return;
    }

    // Step 3: Run ocs-osd-removal job for osd.7.
    if (this.s2Step === 2 && at >= 30) {
      this.s2Step = 3;
      this.setPhase("remove-osd", at, events);
      this.askDecision(
        {
          id: "s2-step3-removal-job",
          prompt:
            "Step 3: Clean up any old job, switch to openshift-storage, and run ocs-osd-removal for FAILED_OSD_IDS=7.",
          style: "command",
          shellPrompt: STORAGE_SHELL_PROMPT,
          options: [
            {
              id: "run-removal-7",
              label: formatProcessRemovalCommand("7", false),
              detail: "Safely verifies ok-to-destroy (FORCE_OSD_REMOVAL=false), purges osd.7, and removes its deployment and PVC.",
            },
            {
              id: "run-removal-healthy-7-check",
              label: formatProcessRemovalCommand("6", false),
              detail: "Target osd.6 instead (still up and healthy).",
            },
            {
              id: "run-removal-multi-rack",
              label: formatProcessRemovalCommand("7,8", false),
              detail: "Pass two OSD IDs from different racks at once (7,8).",
            },
          ],
        },
        (optId, actAt, actEvents) => {
          if (optId === "run-removal-healthy-7-check") {
            this.mistakes.push({
              decisionId: "s2-step3-removal-job",
              note: "Passed still-up osd.6 to ocs-osd-removal.",
            });
            this.logCommand(STORAGE_SHELL_PROMPT, formatProcessRemovalCommand("6", false), actAt);
            this.logOutput([formatRemovalJobLogHealthy(actAt, 6)], actAt, "warning");
            return false;
          }
          if (optId === "run-removal-multi-rack") {
            this.mistakes.push({
              decisionId: "s2-step3-removal-job",
              note: "Passed two OSD IDs across racks (7,8) to ocs-osd-removal at once.",
            });
            this.logCommand(STORAGE_SHELL_PROMPT, formatProcessRemovalCommand("7,8", false), actAt);
            this.logOutput([formatRemovalJobLogNotOkToDestroy(actAt, 7)], actAt, "warning");
            return false;
          }

          this.logCommand(STORAGE_SHELL_PROMPT, CMD_DELETE_REMOVAL_JOB, actAt);
          this.logCommand(STORAGE_SHELL_PROMPT, CMD_PROJECT_STORAGE, actAt);
          this.logCommand(STORAGE_SHELL_PROMPT, formatProcessRemovalCommand("7", false), actAt);
          this.logInfo(formatRemovalJobLogMarkingOut(actAt, 7), actAt);
          this.logInfo(formatRemovalJobLogRemovingDeployment(actAt), actAt);
          this.logInfo(formatRemovalJobLogRemovingPvc(actAt, "ocs-deviceset-localblock-0-data-7"), actAt);
          this.logCommand(STORAGE_SHELL_PROMPT, CMD_GET_REMOVAL_POD, actAt);
          this.logOutput(["# ocs-osd-removal-job pod status: Completed"], actAt);
          this.logCommand(STORAGE_SHELL_PROMPT, CMD_LOGS_REMOVAL_JOB, actAt);
          this.logOutput([formatRemovalJobLogCompleted(actAt, 7)], actAt);

          const engEvents: StorageEngineEvent[] = [];
          this.engine.removeOsd(7, actAt, engEvents);
          this.handleStorageEngineEvents(engEvents, actEvents);
          this.setCaption(STORAGE_CAPTIONS.s2RemovalCompleted(), actAt, actEvents);
          return true;
        },
        at,
        events,
      );
      return;
    }

    // Step 4: Delete Released PV & initiate physical swap (~15 min).
    if (this.s2Step === 3 && at >= 45) {
      this.s2Step = 4;
      this.setPhase("swap-disk", at, events);
      this.askDecision(
        {
          id: "s2-step4-delete-pv",
          prompt:
            "Step 4: Find and delete the Released local PersistentVolume so the Local Storage Operator can claim the replacement NVMe drive.",
          style: "command",
          shellPrompt: STORAGE_SHELL_PROMPT,
          options: [
            {
              id: "delete-released-pv",
              label: `${CMD_GET_RELEASED_PV} && ${formatDeletePvCommand("local-pv-worker3-nvme1")}`,
              detail: "Deletes the Released PV and dispatches the datacenter technician for the ~15 min physical NVMe swap.",
            },
          ],
        },
        (_optId, actAt, actEvents) => {
          this.logCommand(STORAGE_SHELL_PROMPT, CMD_GET_RELEASED_PV, actAt);
          this.logOutput(formatOcGetReleasedPv("local-pv-worker3-nvme1", "worker-3"), actAt);
          this.logCommand(STORAGE_SHELL_PROMPT, formatDeletePvCommand("local-pv-worker3-nvme1"), actAt);
          this.logOutput(["# persistentvolume \"local-pv-worker3-nvme1\" deleted"], actAt);

          // Technician pulls failed drive -> empty dark bay ("removed").
          const engEvents: StorageEngineEvent[] = [];
          this.engine.setDiskHealth("disk-worker-3-1", "removed", actAt, engEvents);
          this.handleStorageEngineEvents(engEvents, actEvents);
          this.s2SwapStage = "removed";
          this.s2SwapRemaining = STORAGE_LESSON_SETTINGS.physicalSwapSeconds;
          this.setCaption(STORAGE_CAPTIONS.s2PhysicalSwap(), actAt, actEvents);
          return true;
        },
        at,
        events,
      );
      return;
    }

    // Advance physical swap timer: halfway through, new drive is seated ("new"), then LSO discovers it.
    if (this.s2Step === 4 && this.s2SwapStage !== "done") {
      this.s2SwapRemaining -= dt;
      if (
        this.s2SwapStage === "removed" &&
        this.s2SwapRemaining <= STORAGE_LESSON_SETTINGS.physicalSwapSeconds * 0.4
      ) {
        this.s2SwapStage = "new";
        const engEvents: StorageEngineEvent[] = [];
        this.engine.setDiskHealth("disk-worker-3-1", "new", at, engEvents);
        this.handleStorageEngineEvents(engEvents, events);
        this.logInfo("# Datacenter tech seated replacement 3.84 TB NVMe drive in worker-3 bay 1", at);
      }
      if (this.s2SwapRemaining <= 0) {
        this.s2SwapStage = "done";
        this.logCommand(STORAGE_SHELL_PROMPT, CMD_DESCRIBE_LVS, at);
        this.logOutput(formatDescribeLvsEvents("worker-3", "/dev/nvme1n1"), at);
        this.s2Step = 5;
        this.setPhase("rebalance", at, events);
        this.askDecision(
          {
            id: "s2-step5-scale-up",
            prompt:
              "Step 5: The replacement NVMe drive is seated and LSO created a fresh PV. Delete the removal job and restore the operators so Rook provisions the new OSD.",
            style: "command",
            shellPrompt: STORAGE_SHELL_PROMPT,
            options: [
              {
                id: "scale-up-operators",
                label: `${CMD_DELETE_REMOVAL_JOB} && ${CMD_SCALE_UP_ROOK} && ${CMD_SCALE_UP_OCS}`,
                detail: "Scales rook-ceph-operator and ocs-operator back to 1 so a new rook-ceph-osd-7 pod comes up Running (PVC Bound).",
              },
              {
                id: "forget-scale-up-trap",
                label: CMD_CEPH_STATUS,
                detail: "Check ceph -s without scaling rook-ceph-operator / ocs-operator back up.",
              },
            ],
          },
          (optId, actAt, actEvents) => {
            if (optId === "forget-scale-up-trap") {
              this.mistakes.push({
                decisionId: "s2-step5-scale-up",
                note: "Forgot to scale rook-ceph-operator and ocs-operator back to 1 — no new OSD appeared.",
              });
              this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, actAt);
              this.logCephStatus(actAt);
              this.logWarn(
                "# Still 11/12 OSDs: rook-ceph-operator and ocs-operator are at 0 replicas, so no new OSD is provisioned!",
                actAt,
              );
              return false;
            }

            this.s2OperatorsScaledDown = false;
            this.s2ScaledDownOsdIds.delete(7);
            this.logCommand(STORAGE_SHELL_PROMPT, CMD_DELETE_REMOVAL_JOB, actAt);
            this.logCommand(STORAGE_SHELL_PROMPT, CMD_SCALE_UP_ROOK, actAt);
            this.logCommand(STORAGE_SHELL_PROMPT, CMD_SCALE_UP_OCS, actAt);
            this.logOutput(["# rook-ceph-osd-7 pod Running, PVC Bound"], actAt);

            const engEvents: StorageEngineEvent[] = [];
            this.engine.provisionOsdOnDisk("disk-worker-3-1", "worker-3", "rack-b", "/dev/nvme1n1", actAt, {
              reuseOsdId: 7,
              events: engEvents,
            });
            this.handleStorageEngineEvents(engEvents, actEvents);
            this.s2RebalanceStarted = true;
            this.decisionDebrief.push({
              title: "Documented disk replacement completed",
              body: "Scaled operators down, removed osd.7 with FORCE_OSD_REMOVAL=false, deleted the Released PV, swapped hardware, and restored operators to bring the new OSD online.",
            });
            return true;
          },
          at,
          events,
        );
      }
      return;
    }

    // Wait for Rack B rebalance onto the new osd.7 to finish.
    if (this.s2RebalanceStarted && this.engine.areAllPgsClean()) {
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_OSD_TREE, at);
      this.logOutput(formatCephOsdTree(this.engine.getOsds(), "rack"), at);
      this.setCaption(STORAGE_CAPTIONS.s2Done(), at, events);
      this.finish(true, at, events);
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 3: A whole server fails
  // -------------------------------------------------------------------------

  private stepScenario3(at: number, events: SimEvent[]): void {
    if (!this.s3Failed && at >= 30) {
      this.s3Failed = true;
      this.offlineNodeIds.add("worker-3");
      const engEvents: StorageEngineEvent[] = [];
      this.engine.markOsdDown(6, at, engEvents);
      this.engine.markOsdDown(7, at, engEvents);
      this.handleStorageEngineEvents(engEvents, events);
      this.timeline.label = "worker-3 motherboard failure (osd.6 & osd.7)";
      this.timeline.downAt = at;

      this.logWarn(
        formatOsdFailedCrashLog(6, formatCrushLocation(this.engine.getOsd(6)!, "rack"), 4),
        at,
      );
      this.logWarn(
        formatOsdFailedCrashLog(7, formatCrushLocation(this.engine.getOsd(7)!, "rack"), 5),
        at,
      );
      this.logCephHealthDetail(at);
      this.setPhase("server-failed", at, events);
      this.setCaption(STORAGE_CAPTIONS.s3ServerFailed(), at, events);
      return;
    }

    // Decision at minute 2 after failure (t = 150 s) in challenge mode.
    if (this.mode === "challenge" && this.s3Failed && !this.s3DecisionAsked && at >= 150) {
      this.s3DecisionAsked = true;
      this.setPhase("repair-window", at, events);
      this.askDecision(
        {
          id: "s3-noout-decision",
          prompt:
            "worker-3 (osd.6 & osd.7) lost its motherboard. The hardware team says a replacement board will be installed in about 40 minutes. What should you do? (If the server were gone for days, you would let Ceph rebalance once capacity permits.)",
          options: [
            {
              id: "set-noout",
              label: "Run 'ceph osd set noout' until worker-3 returns",
              detail: "Holds placement steady for the ~40 min swap so worker-2 doesn't double its usage past 75%/80%.",
            },
            {
              id: "let-rebalance",
              label: "Let Ceph auto-out osd.6 & osd.7 at 10 minutes",
              detail: "Moves all of Rack B's PGs onto worker-2's two disks, then shuffles them back 30 min later.",
            },
          ],
        },
        (optId, actAt, actEvents) => {
          if (optId === "set-noout") {
            this.s3NooutChosen = true;
            this.engine.setClusterFlag("noout");
            this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_SET_NOOUT, actAt);
            this.logOutput(["noout is set"], actAt);
            this.setCaption(STORAGE_CAPTIONS.s3NooutProtected(), actAt, actEvents);
            this.decisionDebrief.push({
              title: "Short hardware repair: ceph osd set noout",
              body: "Setting noout avoided shuffling ~3 TiB onto worker-2 (which would have crossed 75% nearfull and 80% backfill_toofull) only to copy it back 30 minutes later.",
            });
            return true;
          }
          this.mistakes.push({
            decisionId: "s3-noout-decision",
            note: "Did not set noout for a 40-minute board swap; worker-2 absorbed all of Rack B past 75% toward 80% backfill_toofull, then shuffled data twice.",
          });
          this.decisionDebrief.push({
            title: "Mistake: Letting Ceph rebalance for a 40-minute repair",
            body: "Without noout, Ceph auto-outs a whole host at 10 min when its rack still has another host up. worker-2's two disks doubled toward 80% backfill_toofull and data moved twice.",
          });
          return true;
        },
        at,
        events,
      );
      return;
    }

    // Walkthrough / rebalance-trap beat: note when auto-out fires and worker-2 climbs past 75%/80%.
    if (!this.s3NooutChosen && !this.s3NearFullNoted && !this.engine.getOsd(6)!.in) {
      const osd4 = this.engine.getOsd(4)!;
      const osd5 = this.engine.getOsd(5)!;
      if (osd4.usedFraction >= ODF_FULL_RATIOS.nearfull || osd5.usedFraction >= ODF_FULL_RATIOS.nearfull) {
        this.s3NearFullNoted = true;
        this.setPhase("repair-window", at, events);
        this.setCaption(STORAGE_CAPTIONS.s3RebalanceDanger(), at, events);
        this.logCephHealthDetail(at);
      }
    }

    // Server returns at ~40 min (t = 2430 s).
    if (this.s3Failed && !this.s3Returned && at >= this.s3ReturnAt) {
      this.s3Returned = true;
      this.offlineNodeIds.delete("worker-3");
      const engEvents: StorageEngineEvent[] = [];
      if (!this.engine.getOsd(6)!.in) this.engine.markOsdIn(6, at, engEvents);
      if (!this.engine.getOsd(7)!.in) this.engine.markOsdIn(7, at, engEvents);
      this.engine.markOsdUp(6, at, { events: engEvents });
      this.engine.markOsdUp(7, at, { events: engEvents });
      this.handleStorageEngineEvents(engEvents, events);

      if (this.s3NooutChosen && this.engine.hasClusterFlag("noout")) {
        this.engine.unsetClusterFlag("noout");
        this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_UNSET_NOOUT, at);
        this.logOutput(["noout is unset"], at);
      }
      this.setPhase("recovered", at, events);
      this.setCaption(STORAGE_CAPTIONS.s3ServerReturned(), at, events);
      return;
    }

    if (this.s3Returned && this.engine.areAllPgsClean()) {
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
      this.finish(true, at, events);
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 4: A whole rack goes dark
  // -------------------------------------------------------------------------

  private stepScenario4(at: number, events: SimEvent[]): void {
    if (!this.s4Dark && at >= 30) {
      this.s4Dark = true;
      this.offlineNodeIds.add("worker-4");
      this.offlineNodeIds.add("worker-5");
      const monC = this.monitors.find((m) => m.name === "c");
      if (monC) monC.inQuorum = false;

      const engEvents: StorageEngineEvent[] = [];
      for (const id of [8, 9, 10, 11]) {
        this.engine.markOsdDown(id, at, engEvents);
      }
      this.handleStorageEngineEvents(engEvents, events);
      this.timeline.label = "Rack C power loss (worker-4, worker-5, osd.8–11, mon.c)";
      this.timeline.downAt = at;

      this.logCephHealthDetail(at);
      this.setPhase("rack-dark", at, events);
      this.setCaption(STORAGE_CAPTIONS.s4RackDark(), at, events);
      return;
    }

    // Past 10 minutes (t = 660 s): confirm subtree limit prevented auto-out.
    if (this.s4Dark && !this.s4SubtreeNoted && at >= 660) {
      this.s4SubtreeNoted = true;
      this.setPhase("subtree-hold", at, events);
      this.setCaption(STORAGE_CAPTIONS.s4NoAutoOut(), at, events);
      this.logCephStatus(at);
      return;
    }

    // Challenge trap at t = 690 s: "Mark Rack C's OSDs out?"
    if (this.mode === "challenge" && this.s4SubtreeNoted && !this.s4DecisionAsked && at >= 690) {
      this.s4DecisionAsked = true;
      this.askDecision(
        {
          id: "s4-mark-rack-out-trap",
          prompt:
            "Rack C has been dark for 11 minutes and Ceph hasn't marked osd.8–11 out (mon_osd_down_out_subtree_limit = rack). What should you do?",
          options: [
            {
              id: "wait-for-rack-power",
              label: "Wait for Rack C power — do not mark its OSDs out",
              detail: "There is no 4th rack to copy data to, and all persistent volumes are still serving on 2 copies.",
            },
            {
              id: "force-mark-out",
              label: "Manually mark osd.8–11 out to start re-replication",
              detail: "Attempt to force CRUSH to rebuild copies onto Racks A and B.",
            },
          ],
        },
        (optId, actAt, actEvents) => {
          if (optId === "wait-for-rack-power") {
            this.decisionDebrief.push({
              title: "Rack outage: respected subtree limit",
              body: "Because pools require 1 copy per rack and there are only 3 racks, marking Rack C out cannot create a 3rd copy anywhere.",
            });
            return true;
          }
          this.s4ForcedOut = true;
          this.mistakes.push({
            decisionId: "s4-mark-rack-out-trap",
            note: "Manually marked Rack C's OSDs out — zero backfill occurred because CRUSH cannot place two copies in the same rack (no 4th rack).",
          });
          this.decisionDebrief.push({
            title: "Mistake: Marking a whole rack's OSDs out",
            body: "CRUSH will never put two copies in Rack A or Rack B when failureDomain is rack. Marking osd.8–11 out accomplished nothing and created extra cleanup when power returned.",
          });
          const engEvents: StorageEngineEvent[] = [];
          for (const id of [8, 9, 10, 11]) {
            this.engine.markOsdOut(id, actAt, engEvents);
          }
          this.handleStorageEngineEvents(engEvents, actEvents);
          this.logWarn("# Marked osd.8–11 out, but 0 PGs can backfill — there is no 4th rack!", actAt);
          return true;
        },
        at,
        events,
      );
      return;
    }

    // Power returns at ~20 min (t = 1230 s, after CephMonQuorumAtRisk fires at 15m = t 930s).
    if (this.s4Dark && !this.s4PowerRestored && at >= 1230) {
      this.s4PowerRestored = true;
      this.offlineNodeIds.delete("worker-4");
      this.offlineNodeIds.delete("worker-5");
      const monC = this.monitors.find((m) => m.name === "c");
      if (monC) monC.inQuorum = true;

      const engEvents: StorageEngineEvent[] = [];
      for (const id of [8, 9, 10, 11]) {
        if (this.s4ForcedOut) this.engine.markOsdIn(id, at, engEvents);
        this.engine.markOsdUp(id, at, { events: engEvents });
      }
      this.handleStorageEngineEvents(engEvents, events);
      this.setPhase("power-restored", at, events);
      this.setCaption(STORAGE_CAPTIONS.s4PowerReturned(), at, events);
      return;
    }

    if (this.s4PowerRestored && this.engine.areAllPgsClean()) {
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
      this.finish(true, at, events);
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 5: A second failure while degraded
  // -------------------------------------------------------------------------

  private stepScenario5(at: number, events: SimEvent[]): void {
    // 1. osd.7 fails at t = 30 s.
    if (!this.s5FirstFailed && at >= 30) {
      this.s5FirstFailed = true;
      const engEvents: StorageEngineEvent[] = [];
      this.engine.failDisk("disk-worker-3-1", at, engEvents);
      this.handleStorageEngineEvents(engEvents, events);
      this.timeline.label = "osd.7 failure + worker-4 maintenance reboot";
      this.timeline.downAt = at;

      this.logWarn(
        formatOsdFailedCrashLog(7, formatCrushLocation(this.engine.getOsd(7)!, "rack"), 4),
        at,
      );
      this.setPhase("first-failure", at, events);
      this.setCaption(STORAGE_CAPTIONS.s1DiskFailed(), at, events);
      return;
    }

    // 2. At t = 780 s (backfill just started after 10 min auto-out), maintenance request arrives.
    if (this.s5FirstFailed && !this.s5SecondFailed && !this.s5MaintenanceDeferred && at >= 780) {
      if (this.mode === "challenge" && !this.s5DecisionAsked) {
        this.s5DecisionAsked = true;
        this.askDecision(
          {
            id: "s5-maintenance-while-degraded",
            prompt:
              "osd.7 (Rack B) is still backfilling and Ceph is HEALTH_WARN (degraded). A teammate asks: 'OK to reboot worker-4 in Rack C now for a quick patch?'",
            options: [
              {
                id: "hold-until-clean",
                label: "No — hold worker-4's reboot until Ceph is HEALTH_OK",
                detail: "Avoids dropping PGs shared between osd.7 and worker-4 below min_size 2.",
              },
              {
                id: "approve-reboot",
                label: "Yes — worker-4 is in Rack C, a different rack from osd.7",
                detail: "Reboots worker-4 immediately while Rack B is still degraded.",
              },
            ],
          },
          (optId, actAt, actEvents) => {
            if (optId === "hold-until-clean") {
              this.s5MaintenanceDeferred = true;
              this.setPhase("second-failure", actAt, actEvents);
              this.setCaption(STORAGE_CAPTIONS.s5MaintenanceDeferred(), actAt, actEvents);
              this.decisionDebrief.push({
                title: "Maintenance while degraded: held until HEALTH_OK",
                body: "Never reboot nodes in another failure domain while Ceph is degraded. Waiting kept every PG at ≥ 2 copies and kept postgres and orders-db online.",
              });
              return true;
            }
            this.mistakes.push({
              decisionId: "s5-maintenance-while-degraded",
              note: "Approved rebooting worker-4 (Rack C) while osd.7 (Rack B) was still degraded — shared PGs dropped to 1 copy (peered), blocking postgres and orders-db I/O.",
            });
            this.decisionDebrief.push({
              title: "Mistake: Rebooting another rack while degraded",
              body: "PGs that had one copy on osd.7 (Rack B) and one copy on worker-4 (Rack C) dropped to 1 copy (< min_size 2), freezing I/O until worker-4 came back.",
            });
            this.triggerS5Worker4Reboot(actAt, actEvents);
            return true;
          },
          at,
          events,
        );
        return;
      }

      if (this.mode === "walkthrough") {
        this.triggerS5Worker4Reboot(at, events);
        return;
      }
    }

    // If maintenance was deferred until HEALTH_OK, once clean, do a brief safe reboot & finish.
    if (this.s5MaintenanceDeferred && !this.s5PostCleanRebootStarted && this.engine.areAllPgsClean()) {
      this.s5PostCleanRebootStarted = true;
      this.setPhase("recovered", at, events);
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
      this.finish(true, at, events);
      return;
    }

    // Log health detail once PG_AVAILABILITY (>60 s stuck inactive) appears during the second failure.
    if (
      this.s5SecondFailed &&
      !this.s5Worker4Returned &&
      this.s5Worker4ReturnAt !== undefined &&
      at === this.s5Worker4ReturnAt - STORAGE_LESSON_SETTINGS.serverRebootSeconds + 65
    ) {
      this.logCephHealthDetail(at);
    }

    // worker-4 returns after ~12 min reboot.
    if (
      this.s5SecondFailed &&
      !this.s5Worker4Returned &&
      this.s5Worker4ReturnAt !== undefined &&
      at >= this.s5Worker4ReturnAt
    ) {
      this.s5Worker4Returned = true;
      this.offlineNodeIds.delete("worker-4");
      const engEvents: StorageEngineEvent[] = [];
      this.engine.markOsdUp(8, at, { events: engEvents });
      this.engine.markOsdUp(9, at, { events: engEvents });
      this.handleStorageEngineEvents(engEvents, events);
      this.setPhase("recovered", at, events);
      this.setCaption(STORAGE_CAPTIONS.s5Recovered(), at, events);
      return;
    }

    if (this.s5Worker4Returned && this.engine.areAllPgsClean()) {
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
      this.finish(true, at, events);
    }
  }

  private triggerS5Worker4Reboot(at: number, events: SimEvent[]): void {
    this.s5SecondFailed = true;
    this.s5Worker4ReturnAt = at + STORAGE_LESSON_SETTINGS.serverRebootSeconds;
    this.offlineNodeIds.add("worker-4");
    const engEvents: StorageEngineEvent[] = [];
    this.engine.markOsdDown(8, at, engEvents);
    this.engine.markOsdDown(9, at, engEvents);
    this.handleStorageEngineEvents(engEvents, events);

    this.logWarn(
      formatOsdFailedCrashLog(8, formatCrushLocation(this.engine.getOsd(8)!, "rack"), 0),
      at,
    );
    this.logWarn(
      formatOsdFailedCrashLog(9, formatCrushLocation(this.engine.getOsd(9)!, "rack"), 1),
      at,
    );
    this.setPhase("second-failure", at, events);
    this.setCaption(STORAGE_CAPTIONS.s5SecondFailure(), at, events);
  }

  // -------------------------------------------------------------------------
  // Scenario 6: The console default (flexibleScaling: true -> host)
  // -------------------------------------------------------------------------

  private stepScenario6(at: number, events: SimEvent[]): void {
    if (!this.s6Dark && at >= 60) {
      this.s6Dark = true;
      this.offlineNodeIds.add("worker-4");
      this.offlineNodeIds.add("worker-5");
      const monC = this.monitors.find((m) => m.name === "c");
      if (monC) monC.inQuorum = false;

      const engEvents: StorageEngineEvent[] = [];
      for (const id of [8, 9, 10, 11]) {
        this.engine.markOsdDown(id, at, engEvents);
      }
      this.handleStorageEngineEvents(engEvents, events);
      this.timeline.label = "Rack C power loss under failureDomain: host";
      this.timeline.downAt = at;

      this.setPhase("rack-dark", at, events);
      this.setCaption(STORAGE_CAPTIONS.s6RackDarkHostDomain(), at, events);
      return;
    }

    if (this.s6Dark && !this.s6FrozenNoted && at >= 130) {
      this.s6FrozenNoted = true;
      this.setPhase("volumes-frozen", at, events);
      this.logCephHealthDetail(at);
      return;
    }

    if (this.mode === "challenge" && this.s6FrozenNoted && !this.s6DecisionAsked && at >= 300) {
      this.s6DecisionAsked = true;
      this.askDecision(
        {
          id: "s6-fix-failure-domain",
          prompt:
            "Volumes are frozen during Rack C's outage because this console-installed cluster has flexibleScaling: true (status.failureDomain: host). How do you fix this permanently?",
          options: [
            {
              id: "rebuild-with-rack-labels",
              label: "Pre-label topology.rook.io/rack on nodes and deploy StorageCluster from YAML without flexibleScaling",
              detail: "Failure domains are fixed at install time; flexibleScaling cannot be disabled later.",
            },
            {
              id: "patch-flexible-scaling",
              label: "Patch StorageCluster spec.flexibleScaling to false so ODF switches to rack failure domain",
              detail: "Try changing the failure domain in-place after installation.",
            },
          ],
        },
        (optId, actAt) => {
          if (optId === "rebuild-with-rack-labels") {
            this.decisionDebrief.push({
              title: "Failure domain architecture",
              body: "Correct: ODF never changes a StorageCluster's failure domain after creation, and flexibleScaling cannot be turned off later. Pre-label racks and create from YAML.",
            });
            return true;
          }
          this.mistakes.push({
            decisionId: "s6-fix-failure-domain",
            note: "Tried to turn off flexibleScaling / change failureDomain in-place — ODF does not allow changing failure domain or disabling flexibleScaling after install.",
          });
          this.logWarn(
            "# Rejected: ODF never changes failureDomain after it is determined, and flexibleScaling cannot be enabled or disabled later on.",
            actAt,
          );
          this.decisionDebrief.push({
            title: "Mistake: Trying to disable flexibleScaling after install",
            body: "Flexible scaling cannot be enabled or disabled later, and ODF never changes an existing failure domain. Plan rack topology before installing.",
          });
          return true;
        },
        at,
        events,
      );
      return;
    }

    // Power returns at ~15 min (t = 960 s).
    if (this.s6Dark && !this.s6Restored && at >= 960) {
      this.s6Restored = true;
      this.offlineNodeIds.delete("worker-4");
      this.offlineNodeIds.delete("worker-5");
      const monC = this.monitors.find((m) => m.name === "c");
      if (monC) monC.inQuorum = true;

      const engEvents: StorageEngineEvent[] = [];
      for (const id of [8, 9, 10, 11]) {
        if (!this.engine.getOsd(id)!.in) this.engine.markOsdIn(id, at, engEvents);
        this.engine.markOsdUp(id, at, { events: engEvents });
      }
      this.handleStorageEngineEvents(engEvents, events);
      this.setPhase("power-restored", at, events);
      this.setCaption(STORAGE_CAPTIONS.s6Recovered(), at, events);
      return;
    }

    if (this.s6Restored && this.engine.areAllPgsClean()) {
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
      this.finish(true, at, events);
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 7: Running out of room (68% -> 75% -> 80% backfill_toofull -> 85% OSD_FULL)
  // -------------------------------------------------------------------------

  private stepScenario7(dt: number, at: number, events: SimEvent[]): void {
    if (!this.s7Failed && at >= 30) {
      this.s7Failed = true;
      const engEvents: StorageEngineEvent[] = [];
      this.engine.failDisk("disk-worker-0-1", at, engEvents); // osd.1 in Rack A
      this.handleStorageEngineEvents(engEvents, events);
      this.timeline.label = "osd.1 failure in Rack A at 68% usage";
      this.timeline.downAt = at;

      this.logWarn(
        formatOsdFailedCrashLog(1, formatCrushLocation(this.engine.getOsd(1)!, "rack"), 0),
        at,
      );
      return;
    }

    // Detect 80% backfill_toofull.
    const hasToofull = this.engine
      .getPlacementGroups()
      .some((pg) => pg.stateFlags.includes("backfill_toofull"));
    if (hasToofull && !this.s7ToofullNoted) {
      this.s7ToofullNoted = true;
      this.setPhase("backfill-toofull", at, events);
      this.setCaption(STORAGE_CAPTIONS.s7BackfillToofull(), at, events);
      this.logCephHealthDetail(at);
    }

    // Once backfill stalls at 80%, simulate ongoing app writes pushing Rack A OSDs from 80% -> 85% full!
    if (this.s7ToofullNoted && !this.s7CapacityAdded && !this.engine.isAnyOsdFull()) {
      this.s7ClientWriteAccum += dt;
      if (this.s7ClientWriteAccum >= 10) {
        this.s7ClientWriteAccum = 0;
        this.engine.applyClientWrites(0.055, at);
      }
    }

    // Detect 85% OSD_FULL (HEALTH_ERR, CephClusterReadOnly).
    if (this.engine.isAnyOsdFull() && !this.s7FullNoted) {
      this.s7FullNoted = true;
      this.setPhase("cluster-full", at, events);
      this.setCaption(STORAGE_CAPTIONS.s7ClusterFull(), at, events);
      this.logCephHealthDetail(at);
      return;
    }

    // Decision once OSD_FULL hits (in challenge mode), or auto-expand after 60 s in walkthrough mode.
    if (this.s7FullNoted && !this.s7CapacityAdded) {
      if (this.mode === "challenge" && !this.s7DecisionAsked) {
        this.s7DecisionAsked = true;
        this.askDecision(
          {
            id: "s7-full-cluster-action",
            prompt:
              "Rack A's OSDs hit 85% (OSD_FULL / HEALTH_ERR / CephClusterReadOnly). Backfill is stalled at 80% backfill_toofull and all client writes are blocked. What do you do?",
            options: [
              {
                id: "add-one-disk-per-rack",
                label: "Add one NVMe disk per rack (3 disks total) and let Ceph rebalance",
                detail: "Restores headroom below 75% across all three failure domains so writes and backfill resume.",
              },
              {
                id: "mark-full-osds-out",
                label: "Mark the full OSDs in Rack A out so their data moves elsewhere",
                detail: "Try offloading PGs from the full Rack A OSDs.",
              },
              {
                id: "ignore-and-wait",
                label: "Wait for backfill to finish on its own",
                detail: "Leave the cluster alone and wait for PGs to reach active+clean.",
              },
            ],
          },
          (optId, actAt, actEvents) => {
            if (optId === "mark-full-osds-out") {
              this.mistakes.push({
                decisionId: "s7-full-cluster-action",
                note: "Tried marking full OSDs out — CRUSH can only push their data onto the remaining full OSDs in Rack A, making capacity worse.",
              });
              this.logWarn(
                "# Trap: marking a full OSD in Rack A out only remaps its PGs onto the other full OSDs in Rack A!",
                actAt,
              );
              return false;
            }
            if (optId === "ignore-and-wait") {
              this.mistakes.push({
                decisionId: "s7-full-cluster-action",
                note: "Waited while at 85% OSD_FULL — backfill is blocked by backfill_toofull (80%) and writes are frozen until capacity is added or space freed.",
              });
              this.logWarn(
                "# Recovery is deadlocked by backfill_toofull (80%) and OSD_FULL (85%); it cannot finish without adding capacity or freeing space.",
                actAt,
              );
              return false;
            }
            this.addCapacityOneDiskPerRack(actAt, actEvents);
            this.decisionDebrief.push({
              title: "Capacity expansion under OSD_FULL",
              body: "Adding one disk per failure domain (rack) lowered Rack A below 80%, resumed backfill, cleared OSD_FULL, and unblocked client writes.",
            });
            return true;
          },
          at,
          events,
        );
        return;
      }

      if (this.mode === "walkthrough" && this.slowOpsSeconds >= 45) {
        this.addCapacityOneDiskPerRack(at, events);
        return;
      }
    }

    if (this.s7CapacityAdded && this.engine.areAllPgsClean() && !this.engine.isAnyOsdFull()) {
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
      this.finish(true, at, events);
    }
  }

  private addCapacityOneDiskPerRack(at: number, events: SimEvent[]): void {
    this.s7CapacityAdded = true;
    const engEvents: StorageEngineEvent[] = [];
    const additions: { serverId: Id; rackId: Id }[] = [
      { serverId: "worker-1", rackId: "rack-a" },
      { serverId: "worker-2", rackId: "rack-b" },
      { serverId: "worker-5", rackId: "rack-c" },
    ];
    for (const add of additions) {
      this.engine.addDiskAndOsd({
        disk: {
          id: `disk-${add.serverId}-2`,
          serverId: add.serverId,
          bay: 2,
          sizeTiB: STORAGE_LESSON_SETTINGS.diskSizeTiB,
          model: STORAGE_LESSON_SETTINGS.diskModel,
        },
        rackId: add.rackId,
        devicePath: "/dev/nvme2n1",
        at,
        events: engEvents,
      });
    }
    this.handleStorageEngineEvents(engEvents, events);
    this.logInfo(
      "# Story step: added one 3.84 TB NVMe disk per rack (worker-1, worker-2, worker-5) — new OSDs provisioned and rebalancing",
      at,
    );
    this.setPhase("capacity-added", at, events);
    this.setCaption(STORAGE_CAPTIONS.s7CapacityAdded(), at, events);
  }

  // -------------------------------------------------------------------------
  // Scenario 8: An OpenShift update meets Ceph (MCO + Rook PDBs + bucket noout)
  // -------------------------------------------------------------------------

  private stepScenario8(dt: number, at: number, events: SimEvent[]): void {
    if (this.s8Stage === "pre-checks") {
      this.s8StageRemaining -= dt;
      if (this.s8StageRemaining <= 0) {
        this.s8Stage = "operators";
        this.setPhase("operators", at, events);
        this.logInfo("# CVO started OpenShift 4.22.0 -> 4.22.24 operator rollout", at);
      }
      return;
    }

    if (this.s8Stage === "operators") {
      const rl = OPERATOR_RUNLEVELS[this.s8RunlevelIdx];
      if (rl === undefined || rl === 80) {
        this.s8Stage = "nodes";
        this.setPhase("drain-rack-a", at, events);
        // Mark machine-config progressing while nodes roll.
        const mco = this.s8Operators.find((o) => o.state.id === "machine-config");
        if (mco) mco.state.progressing = true;
        return;
      }
      const done = stepOpenShiftOperatorRunlevel({
        operators: this.s8Operators,
        runlevel: rl,
        targetVersion: this.toVersion,
        dt,
        at,
        events,
      });
      if (done) {
        this.s8RunlevelIdx++;
      }
      return;
    }

    if (this.s8Stage !== "nodes") return;

    // Roll master pool (maxUnavailable: 1) and worker pool (maxUnavailable: 2, ordered Rack A -> B -> C).
    this.stepS8Pool("master", dt, at, events);
    this.stepS8Pool("worker", dt, at, events);

    // Check if masters finished -> update ClusterVersion & machine-config operator.
    const mastersDone = orderedOpenShiftGroupNodeIds(this.cluster, "master").every(
      (id) => this.s8Trackers.get(id)?.phase === "done",
    );
    if (mastersDone && this.clusterVersion !== this.toVersion) {
      this.clusterVersion = this.toVersion;
      const mco = this.s8Operators.find((o) => o.state.id === "machine-config");
      if (mco && !mco.doneForTarget) {
        mco.doneForTarget = true;
        mco.state.version = this.toVersion;
        mco.state.progressing = false;
        events.push({
          type: "component-updated",
          at,
          componentId: "machine-config",
          version: this.toVersion,
        });
      }
    }

    // Track phase progression across racks.
    const w0Done = this.s8Trackers.get("worker-0")?.phase === "done";
    const w1Done = this.s8Trackers.get("worker-1")?.phase === "done";
    const w2Done = this.s8Trackers.get("worker-2")?.phase === "done";
    const w3Done = this.s8Trackers.get("worker-3")?.phase === "done";
    const allDone = Array.from(this.s8Trackers.values()).every((t) => t.phase === "done");

    if (w0Done && !this.s8PdbRestoredNoted && this.engine.areAllPgsClean()) {
      this.s8PdbRestoredNoted = true;
      this.setPhase("drain-rack-b", at, events);
      this.setCaption(STORAGE_CAPTIONS.s8PdbRestored(), at, events);
    } else if (w1Done && w2Done && w3Done && this.currentPhaseId === "drain-rack-b") {
      this.setPhase("drain-rack-c", at, events);
    }

    if (allDone && this.engine.areAllPgsClean()) {
      this.s8Stage = "done";
      this.setPhase("completed", at, events);
      this.setCaption(STORAGE_CAPTIONS.s8UpdateComplete(), at, events);
      this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_STATUS, at);
      this.logCephStatus(at);
      this.finish(true, at, events);
    }
  }

  private stepS8Pool(groupId: Id, dt: number, at: number, events: SimEvent[]): void {
    const group = this.cluster.groups.find((g) => g.id === groupId);
    if (!group) return;

    // Order workers so worker-0 (Rack A) and worker-2 (Rack B) are picked first to clearly
    // demonstrate Rook's cross-rack blocking PDB (`rook-ceph-osd-rack-rack-b`).
    const orderedIds =
      groupId === "worker"
        ? ["worker-0", "worker-2", "worker-1", "worker-3", "worker-4", "worker-5"]
        : orderedOpenShiftGroupNodeIds(this.cluster, groupId);

    const activeCount = orderedIds.filter((id) => {
      const p = this.s8Trackers.get(id)?.phase;
      return p !== undefined && p !== "idle" && p !== "done";
    }).length;

    // Start new nodes up to group.maxUnavailable.
    let slots = Math.max(0, group.maxUnavailable - activeCount);
    for (const nodeId of orderedIds) {
      if (slots <= 0) break;
      const tracker = this.s8Trackers.get(nodeId);
      const node = this.cluster.nodes.find((n) => n.id === nodeId);
      if (!tracker || !node || tracker.phase !== "idle") continue;

      tracker.phase = "cordoned";
      tracker.phaseRemaining = 10;
      this.cordonedNodeIds.add(nodeId);
      const prev = setNodeLifecycleState(this.cluster, node, "cordoned");
      node.targetVersion = this.toVersion;
      events.push({ type: "node-lifecycle", at, nodeId, from: prev, to: "cordoned" });
      slots--;
    }

    // Advance active nodes.
    for (const nodeId of orderedIds) {
      const tracker = this.s8Trackers.get(nodeId);
      const node = this.cluster.nodes.find((n) => n.id === nodeId);
      if (!tracker || !node || tracker.phase === "idle" || tracker.phase === "done") continue;

      if (tracker.phase === "cordoned") {
        tracker.phaseRemaining -= dt;
        if (tracker.phaseRemaining <= 0) {
          tracker.phase = "draining";
          tracker.drainRetryAccum = 0;
          const prev = setNodeLifecycleState(this.cluster, node, "draining");
          node.activity = "draining";
          events.push({ type: "node-lifecycle", at, nodeId, from: prev, to: "draining" });
        }
        continue;
      }

      if (tracker.phase === "draining") {
        const rack = RACK_BY_NODE.get(nodeId);
        // Check Rook blocking PDB for worker storage nodes!
        const blockingPdb = rack ? this.rookPdb.getBlockingPdbForDomain(rack) : undefined;
        if (blockingPdb) {
          tracker.drainBlockedPdb = blockingPdb;
          node.activity = `blocked by ${blockingPdb}`;
          tracker.drainRetryAccum += dt;
          if (!tracker.drainBlockedEmitted) {
            tracker.drainBlockedEmitted = true;
            const osdOnNode = this.engine.getOsds().find((o) => o.nodeId === nodeId);
            const podName = `rook-ceph-osd-${osdOnNode?.id ?? 4}`;
            this.logWarn(
              `error when evicting pods/"${podName}" -n "openshift-storage" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`,
              at,
            );
            events.push({
              type: "drain-blocked",
              at,
              nodeId,
              workloadId: "storage",
              reason: `Rook blocking PDB ${blockingPdb} (maxUnavailable=0)`,
            });

            if (nodeId === "worker-2" && !this.s8RackBBlockedNoted) {
              this.s8RackBBlockedNoted = true;
              this.setCaption(STORAGE_CAPTIONS.s8RackBBlocked(), at, events);
            }

            // Challenge mode decision when worker-2 is blocked by Rook's PDB!
            if (this.mode === "challenge" && nodeId === "worker-2" && !this.s8DecisionAsked) {
              this.s8DecisionAsked = true;
              this.askDecision(
                {
                  id: "s8-rook-pdb-blocked",
                  prompt:
                    `worker-0 (Rack A) is rebooting on ${this.toVersion}, and worker-2 (Rack B) is held by Rook's temporary PDB ${blockingPdb} (maxUnavailable=0). How should you handle it?`,
                  options: [
                    {
                      id: "wait-for-rook",
                      label: "Wait for worker-0 to return and PGs to reach active+clean",
                      detail: "Rook automatically deletes blocking PDBs once Ceph is active+clean.",
                    },
                    {
                      id: "raise-max-unavailable",
                      label: "Raise worker MachineConfigPool maxUnavailable to 3 to go faster",
                      detail: "Attempt to update Rack C concurrently while Rack B waits.",
                    },
                    {
                      id: "delete-blocking-pdb",
                      label: `Delete ${blockingPdb} so worker-2 drains immediately`,
                      detail: "Forces worker-2 (Rack B) to drain while worker-0 (Rack A) is still down.",
                    },
                  ],
                },
                (optId, actAt) => {
                  if (optId === "wait-for-rook") {
                    this.decisionDebrief.push({
                      title: "OpenShift update with ODF: respected Rook PDBs",
                      body: "Waiting let worker-0 finish and Ceph reach active+clean before draining Rack B, keeping every PG at ≥ 2 copies.",
                    });
                    return true;
                  }
                  if (optId === "raise-max-unavailable") {
                    this.mistakes.push({
                      decisionId: "s8-rook-pdb-blocked",
                      note: "Raised worker MachineConfigPool maxUnavailable to 3 — drains in Rack C were also blocked by Rook's rook-ceph-osd-rack-rack-c PDB; nothing gained.",
                    });
                    group.maxUnavailable = 3;
                    this.logWarn(
                      "# Worker pool maxUnavailable raised to 3, but Rook's rook-ceph-osd-rack-rack-c blocks Rack C too — nothing gained!",
                      actAt,
                    );
                    this.decisionDebrief.push({
                      title: "Mistake: Raising maxUnavailable against Rook PDBs",
                      body: "Rook intentionally allows only one failure domain to drain at a time. Raising maxUnavailable only queues more blocked drains.",
                    });
                    return true;
                  }
                  // delete-blocking-pdb trap
                  this.mistakes.push({
                    decisionId: "s8-rook-pdb-blocked",
                    note: `Deleted Rook's blocking PDB ${blockingPdb} — two racks drained at once, dropping shared PGs to 1 copy (peered) and blocking persistent-volume I/O.`,
                  });
                  this.rookPdb.deleteBlockingPdbManually("rack-b");
                  this.logWarn(
                    `# poddisruptionbudget.policy "${blockingPdb}" deleted — worker-2 draining while Rack A is still down!`,
                    actAt,
                  );
                  this.decisionDebrief.push({
                    title: "Mistake: Deleting Rook's blocking PDB",
                    body: "Deleting the blocking PDB let Rack B reboot while Rack A was still down, dropping PGs below min_size 2 and freezing volumes.",
                  });
                  return true;
                },
                at,
                events,
              );
              return;
            }
          }
          continue;
        }

        // Not blocked by Rook PDB -> evict app pods and take node's OSDs down as it drains.
        tracker.drainBlockedPdb = undefined;
        const drainRes = evictDrainablePods(nodeId, at, this.cluster, DEFAULT_POD_TIMING, events);
        if (drainRes.complete) {
          tracker.phase = "updating";
          tracker.phaseRemaining = 60;
          const prev = setNodeLifecycleState(this.cluster, node, "updating");
          node.activity = "writing OS image";
          events.push({ type: "node-lifecycle", at, nodeId, from: prev, to: "updating" });

          // Take this storage worker's OSDs down for the drain/reboot window and reconcile Rook immediately.
          const engEvents: StorageEngineEvent[] = [];
          for (const o of this.engine.getOsds()) {
            if (o.nodeId === nodeId && o.up) {
              this.engine.markOsdDown(o.id, at, engEvents);
            }
          }
          this.handleStorageEngineEvents(engEvents, events);
          const rookOut = this.rookPdb.reconcile({
            engine: this.engine,
            unschedulableNodeIds: this.cordonedNodeIds,
            simSeconds: at,
          });
          for (const line of rookOut.logs) {
            this.logInfo(line, at);
          }

          if (nodeId === "worker-0" && !this.s8RackADrainNoted) {
            this.s8RackADrainNoted = true;
            this.setCaption(STORAGE_CAPTIONS.s8RackADraining(), at, events);
          }
        }
        continue;
      }

      if (tracker.phase === "updating") {
        tracker.phaseRemaining -= dt;
        node.progress = Math.min(1, 1 - Math.max(0, tracker.phaseRemaining) / 60);
        if (tracker.phaseRemaining <= 0) {
          tracker.phase = "rebooting";
          tracker.phaseRemaining = 60;
          const prev = setNodeLifecycleState(this.cluster, node, "rebooting");
          events.push({ type: "node-lifecycle", at, nodeId, from: prev, to: "rebooting" });
        }
        continue;
      }

      if (tracker.phase === "rebooting") {
        tracker.phaseRemaining -= dt;
        if (tracker.phaseRemaining <= 0) {
          tracker.phase = "post";
          tracker.phaseRemaining = 180; // compressed POST for Scenario 8 pacing (~3 min)
          const prev = setNodeLifecycleState(this.cluster, node, "post");
          events.push({ type: "node-lifecycle", at, nodeId, from: prev, to: "post" });
        }
        continue;
      }

      if (tracker.phase === "post") {
        tracker.phaseRemaining -= dt;
        node.progress = Math.min(1, 1 - Math.max(0, tracker.phaseRemaining) / 180);
        if (tracker.phaseRemaining <= 0) {
          tracker.phase = "done";
          this.cordonedNodeIds.delete(nodeId);
          node.version = this.toVersion;
          node.targetVersion = undefined;
          const prev = setNodeLifecycleState(this.cluster, node, "ready");
          events.push({ type: "node-version", at, nodeId, version: this.toVersion });
          events.push({ type: "node-lifecycle", at, nodeId, from: prev, to: "ready" });

          // Bring storage worker's OSDs back up -> fast delta recovery -> Rook restores default PDB when clean.
          const engEvents: StorageEngineEvent[] = [];
          for (const o of this.engine.getOsds()) {
            if (o.nodeId === nodeId && !o.up && o.status !== "destroyed") {
              this.engine.markOsdUp(o.id, at, { deltaRecoveryFraction: 0.01, events: engEvents });
            }
          }
          this.handleStorageEngineEvents(engEvents, events);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Helpers: phases, captions, decisions, logging, debrief, progress
  // -------------------------------------------------------------------------

  private setPhase(phaseId: Id, at: number, events: SimEvent[]): void {
    if (this.currentPhaseId === phaseId) return;
    this.currentPhaseId = phaseId;
    events.push({ type: "phase-changed", at, phaseId });
  }

  private setCaption(caption: Caption, at: number, events: SimEvent[]): void {
    this.caption = caption;
    events.push({ type: "caption", at, caption });
  }

  private askDecision(
    decision: Decision,
    handler: DecisionEntry["handler"],
    at: number,
    events: SimEvent[],
  ): void {
    this.activeDecision = { decision, handler };
    this.pendingDecision = decision;
    this.stalled = true;
    events.push({ type: "decision-required", at, decision });
  }

  private finish(success: boolean, at: number, events: SimEvent[]): void {
    if (this.finished) return;
    this.finished = true;
    this.stalled = false;
    events.push({ type: "finished", at, success });
  }

  private computeOverallProgress(): number {
    if (this.finished) return 1;
    const idx = this.phases.findIndex((p) => p.id === this.currentPhaseId);
    if (idx < 0 || this.phases.length <= 1) return 0;
    return Math.min(0.95, idx / (this.phases.length - 1));
  }

  private pushLog(line: LogLine): void {
    this.operationLog.push(line);
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
    }
  }

  private logInfo(text: string, at: number): void {
    this.pushLog({ at, text, level: "info" });
  }

  private logWarn(text: string, at: number): void {
    this.pushLog({ at, text, level: "warning" });
  }

  private logCommand(shellPrompt: string, command: string, at: number): void {
    this.pushLog({ at, text: command, kind: "command", shellPrompt, level: "info" });
  }

  private logOutput(lines: readonly string[], at: number, level: LogLine["level"] = "info"): void {
    for (const line of lines) {
      this.pushLog({ at, text: line, kind: "output", level });
    }
  }

  private logCephStatus(at: number): void {
    const { health, checks } = this.computeCurrentHealth(at);
    const rec = this.engine.getLastRecoveryStats();
    const lines = formatCephStatusOutput({
      engine: this.engine,
      health,
      checks,
      monitors: this.monitors,
      simSeconds: at,
      recoveryBytesPerSec: rec.bytesPerSec,
      recoveryObjectsPerSec: rec.objectsPerSec,
    });
    this.logOutput(lines, at);
  }

  private logCephHealthDetail(at: number): void {
    const { health, checks } = this.computeCurrentHealth(at);
    this.logCommand(TOOLBOX_SHELL_PROMPT, CMD_CEPH_HEALTH_DETAIL, at);
    this.logOutput(
      formatCephHealthDetail(health, checks),
      at,
      health === "HEALTH_ERR" ? "error" : health === "HEALTH_WARN" ? "warning" : "info",
    );
  }

  private buildDebrief(): DebriefEntry[] {
    const entries: DebriefEntry[] = [];

    // 1. Incident timeline summary
    const timelineParts: string[] = [];
    if (this.timeline.downAt !== undefined) {
      timelineParts.push(`Down at ${formatSimDuration(this.timeline.downAt)}`);
    }
    if (this.timeline.outAt !== undefined) {
      timelineParts.push(`Marked out at ${formatSimDuration(this.timeline.outAt)}`);
    } else if (this.timeline.downAt !== undefined) {
      timelineParts.push("Held in (no auto-out)");
    }
    if (this.timeline.backfillStartAt !== undefined) {
      timelineParts.push(`Recovery/backfill started at ${formatSimDuration(this.timeline.backfillStartAt)}`);
    }
    if (this.timeline.backfillEndAt !== undefined) {
      timelineParts.push(`Active+clean at ${formatSimDuration(this.timeline.backfillEndAt)}`);
    }
    if (this.timeline.healthyAt !== undefined) {
      timelineParts.push(`HEALTH_OK at ${formatSimDuration(this.timeline.healthyAt)}`);
    }

    entries.push({
      title: `Timeline & Redundancy (${this.timeline.label})`,
      body:
        `${timelineParts.length > 0 ? timelineParts.join(" → ") + ". " : ""}` +
        `Lowest active copy count reached: ${this.lowestCopiesReached}/${CEPH_DEFAULTS.size} ` +
        `(pool min_size is ${CEPH_DEFAULTS.minSize}; I/O blocks only below ${CEPH_DEFAULTS.minSize} or at 85% OSD_FULL).`,
    });

    // 2. Alerts fired vs. why others did NOT fire
    const history = this.alertEvaluator.getHistory();
    const firedNames = Array.from(new Set(history.map((h) => h.name)));
    const notFiredNotes: string[] = [];
    if (!this.alertEvaluator.hasAlertEverFired("CephOSDDiskNotResponding")) {
      notFiredNotes.push(
        "CephOSDDiskNotResponding did not fire because it requires an OSD to stay 'in and down' for 15 minutes (auto-out fires at 10 min unless noout or rack subtree limit holds it).",
      );
    }
    if (!this.alertEvaluator.hasAlertEverFired("CephClusterReadOnly")) {
      notFiredNotes.push(
        "CephClusterReadOnly did not fire because no OSD crossed ODF's 85% full ratio.",
      );
    }

    entries.push({
      title: "Alerts Fired (and Why Others Didn't)",
      body:
        (firedNames.length > 0
          ? `Fired: ${firedNames.join(", ")}. `
          : "No Prometheus alerts fired during this run. ") + notFiredNotes.join(" "),
    });

    // 3. Decision-specific debrief entries
    entries.push(...this.decisionDebrief);

    return entries;
  }
}
