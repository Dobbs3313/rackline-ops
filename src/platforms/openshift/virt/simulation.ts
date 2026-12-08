import {
  AvailabilityTracker,
  buildCoreCluster,
  buildGroupStates,
  cloneDatacenter,
  cloneNetworkDevices,
  cloneNetworkLinks,
  cloneNodes,
  clonePods,
  cloneWorkloads,
  type CoreCluster,
  type DebriefEntry,
  DEFAULT_POD_TIMING,
  type DisruptionConditionKind,
  DisruptionMonitor,
  evictDrainablePods,
  formatSimDuration,
  markNodeDegraded,
  type MistakeRecord,
  placeInitialPods,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
  scaleWorkload,
  SeededRng,
  setNodeLifecycleState,
  SimClock,
  stepPods,
} from "../../../core";
import type {
  AlertState,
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
  PlayerAction,
  ScoreReport,
  SimEvent,
  Simulation,
  WorkloadState,
} from "../../../core/contracts";
import { OPENSHIFT_VIRT_CONFIG } from "../../../lessons/openshift-virt/cluster";
import { OPENSHIFT_CAPTIONS } from "../captions";
import {
  nextMcoDrainBackoffSeconds,
  orderedOpenShiftGroupNodeIds,
  stepOpenShiftOperatorRunlevel,
} from "../mco";
import { createOperators, type InternalOperator, OPERATOR_RUNLEVELS } from "../operators";
import {
  DEFAULT_OPENSHIFT_TIMINGS,
  OPENSHIFT_VOCABULARY,
  type OpenShiftTimingConfig,
} from "../simulation";
import { VIRT_CAPTIONS } from "./captions";
import {
  computeCompletionTimeoutSeconds,
  generateVmimSuffix,
  type InternalMigration,
  type MigrationConfig,
  MigrationController,
} from "./migrations";
import {
  formatDrainCordonedLine,
  formatDrainDrainedLine,
  formatDrainEvictingPodLine,
  formatDrainPodEvictedLine,
  formatDrainVmEvacuationInProgressLine,
  formatDrainVmEvacuationTriggeredLine,
  formatDrainVmNotMigratableLine,
  formatExcessiveMigrationsDescription,
  formatHcoHealthyConditionsOutput,
  formatMcoDrain1hTimeoutLine,
  formatMcoDrainFailedRetryLine,
  formatMcoNodeDegraded1hMessage,
  formatOcGetVmimAllNamespaces,
  formatOcGetVmisWide,
  formatOutdatedWorkloadsSummary,
  formatSpareMemoryFormulaNote,
  formatVirtctlCannotMigrate,
  formatVirtctlInFlightMigration,
  formatVirtctlMigrateCancelNotFound,
  formatVirtctlMigrateCancelScheduled,
  formatVirtctlMigrateScheduled,
  formatVmCannotBeEvictedDescription,
  HCO_CONDITIONS_CMD,
  HCO_EDIT_CMD,
  namespaceForWorkload,
  NOT_MIGRATABLE_MESSAGES,
  OUTDATED_VMI_COUNT_CMD,
  OUTDATED_VMI_LIST_CMD,
  VIRT_SHELL_PROMPT,
  virtLauncherPodName,
} from "./outputFormatters";

const VIRT_UPGRADE_PHASES: PhaseInfo[] = [
  { id: "pre-checks", label: "Pre-checks" },
  { id: "ocp-upgrade", label: "OpenShift 4.21 → 4.22.24" },
  { id: "cnv-upgrade", label: "CNV 4.21.z → 4.22.9" },
  { id: "workload-update", label: "Workload Update" },
  { id: "verify", label: "Verify" },
];

const OUTDATED_PHASES: PhaseInfo[] = [
  { id: "cnv-upgrade", label: "CNV 4.21.z → 4.22.9" },
  { id: "workload-update", label: "Workload Update" },
  { id: "outdated-24h", label: "24h Alert & Remediation" },
  { id: "verify", label: "Verify" },
];

const MAINTENANCE_PHASES: PhaseInfo[] = [
  { id: "prep-migrate", label: "Pre-migrate & Cancel" },
  { id: "cordon-drain", label: "Cordon & Drain worker-2" },
  { id: "firmware-reboot", label: "iLO Firmware Reboot" },
  { id: "uncordon-verify", label: "Uncordon & Verify" },
];

const TRAPS_PHASES: PhaseInfo[] = [
  { id: "trap-order", label: "1. Update Order" },
  { id: "trap-hco-api", label: "2. 4.22 HCO API" },
  { id: "trap-paused-pool", label: "3. Paused Pool" },
  { id: "trap-eviction-none", label: "4. Eviction Strategy" },
  { id: "trap-name-length", label: "5. >47-char Name" },
  { id: "verify", label: "Verify" },
];

type Stage =
  | "pre-checks"
  | "cvo-resolve"
  | "operators"
  | "nodes"
  | "cnv-upgrade"
  | "workload-update"
  | "outdated-wait-24h"
  | "verify"
  | "maintenance"
  | "traps"
  | "finished";

type InternalNodePhase =
  | "idle"
  | "cordoned"
  | "draining"
  | "updating"
  | "rebooting"
  | "post"
  | "not-ready"
  | "done";

interface NodeTracker {
  nodeId: Id;
  phase: InternalNodePhase;
  phaseRemaining: number;
  targetVersion: string;
  drainElapsed: number;
  drainAttemptRemaining: number;
  drainBackoffRemaining: number;
  drainInBackoff: boolean;
  drainRetryPollElapsed: number;
  drainBlockedEmitted: boolean;
  drain1hDegradedFired: boolean;
  loggedTriggeredVms: Set<Id>;
  loggedInProgressVms: Set<Id>;
  loggedBlockedVms: Set<Id>;
}

interface DecisionEntry {
  decision: Decision;
  handler: (optionId: Id, at: number, events: SimEvent[]) => boolean;
}

function cloneSpec(spec: ClusterSpec): ClusterSpec {
  return {
    fromVersion: spec.fromVersion,
    toVersion: spec.toVersion,
    channel: spec.channel,
    racks: spec.racks.map((r) => ({ ...r })),
    ...(spec.networkDevices !== undefined
      ? { networkDevices: cloneNetworkDevices(spec.networkDevices) }
      : {}),
    ...(spec.networkLinks !== undefined
      ? { networkLinks: cloneNetworkLinks(spec.networkLinks) }
      : {}),
    machines: spec.machines.map((m) => ({ ...m })),
    groups: spec.groups.map((g) => ({ ...g })),
    workloads: spec.workloads.map((w) => ({
      ...w,
      disruption: w.disruption ? { ...w.disruption } : undefined,
      vm: w.vm ? { ...w.vm } : undefined,
    })),
  };
}

export interface OpenShiftVirtSimOptions {
  timings?: Partial<OpenShiftTimingConfig>;
}

export class OpenShiftVirtSimulation implements Simulation {
  readonly mode: Mode;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly timings: OpenShiftTimingConfig;
  private readonly cluster: CoreCluster;
  private readonly operators: InternalOperator[];
  private readonly cnvComponent: ComponentState;
  private readonly migrationCtrl: MigrationController;
  private readonly migrationConfig: MigrationConfig;
  private readonly availability: AvailabilityTracker;
  private readonly disruptionMonitor: DisruptionMonitor;
  private readonly allowedNodesByWorkload: Record<Id, ReadonlySet<Id>> = {};
  private readonly vmLauncherPodNames = new Map<Id, string>();
  private readonly stoppedForMaintenanceVms = new Set<Id>();
  private readonly restartAfterNodeReady = new Map<Id, Id[]>();
  private readonly nodeTrackers = new Map<Id, NodeTracker>();
  private readonly alerts: AlertState[] = [];
  private readonly operationLog: LogLine[] = [];
  private readonly mistakes: MistakeRecord[] = [];
  private readonly decisionLog: DebriefEntry[] = [];

  private readonly fromVersion: string;
  private readonly toVersion: string;
  private readonly cnvFromVersion = OPENSHIFT_VIRT_CONFIG.cnvFromVersion;
  private readonly cnvToVersion = OPENSHIFT_VIRT_CONFIG.cnvToVersion;
  private readonly phases: PhaseInfo[];

  private clusterVersion: string;
  private currentPhaseId: Id;
  private stage: Stage;
  private stageRemaining = 0;
  private currentRunlevelIndex = 0;
  private clusterVersionCompletedReported = false;
  private workloadUpdateMethods: ("LiveMigrate" | "Evict")[] = [
    ...OPENSHIFT_VIRT_CONFIG.workloadUpdateDefaults.workloadUpdateMethods,
  ];
  private workloadUpdaterElapsed = 0;
  private outdatedElapsedAfterCnv = 0;
  private finished = false;
  private stalled = false;
  private activeDecision?: DecisionEntry;
  private caption: Caption;

  // Scenario-specific flags
  private precheckCompleted = false;
  private precheckRwoDecided = false;
  private precheckGpuDecided = false;
  private scenario4Prompted = false;
  private scenario4MaxUnavailFixed = false;
  private scenario4MemoryFreed = false;
  private scenario5Prompted = false;
  private scenario6Prompted = false;
  private unplannedVmDowntimePenalty = 0;

  // Scenario 7 (manual maintenance) state machine
  private maintenanceStep = 0;
  private maintenanceTimer = 0;
  private maintenanceDrainPollElapsed = 0;
  private maintenanceLoggedTriggered = new Set<Id>();
  private maintenanceLoggedInProgress = new Set<Id>();

  // Scenario 8 (traps gauntlet) state machine
  private trapStep = 0;
  private trapTimer = 0;

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
    options: OpenShiftVirtSimOptions = {},
  ) {
    this.mode = mode;
    this.scenarioId = scenarioId;
    this.rng = new SeededRng(seed);
    this.timings = {
      ...DEFAULT_OPENSHIFT_TIMINGS,
      ...DEFAULT_POD_TIMING,
      postSeconds: OPENSHIFT_VIRT_CONFIG.timings.bareMetalPostSeconds,
      ...options.timings,
    };

    const spec = this.prepareScenarioSpec(cloneSpec(lesson.cluster), scenarioId);
    this.fromVersion = spec.fromVersion;
    this.toVersion = spec.toVersion;

    this.migrationConfig = {
      parallelMigrationsPerCluster:
        OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.parallelMigrationsPerCluster,
      parallelOutboundMigrationsPerNode:
        OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.parallelOutboundMigrationsPerNode,
      completionTimeoutPerGiB: OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.completionTimeoutPerGiB,
      progressTimeout: OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.progressTimeout,
      allowPostCopy: OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.allowPostCopy,
      bandwidthLimitActive: false,
      schedulingSeconds: OPENSHIFT_VIRT_CONFIG.timings.migrationSchedulingSeconds,
      scheduledSeconds: OPENSHIFT_VIRT_CONFIG.timings.migrationScheduledSeconds,
      preparingTargetSeconds: OPENSHIFT_VIRT_CONFIG.timings.migrationPreparingTargetSeconds,
      targetReadySeconds: OPENSHIFT_VIRT_CONFIG.timings.migrationTargetReadySeconds,
      switchoverSeconds: OPENSHIFT_VIRT_CONFIG.timings.migrationSwitchoverSeconds,
      idleCopyRateGiBPerSec: OPENSHIFT_VIRT_CONFIG.timings.idleMemoryCopyRateGiBPerSec,
      unschedulableTimeoutSeconds: OPENSHIFT_VIRT_CONFIG.timings.unschedulableTimeoutSeconds,
    };

    this.migrationCtrl = new MigrationController(this.rng);
    this.cluster = buildCoreCluster(spec);

    // GPU-only placement for ml-gpu-01 when it uses GPU passthrough.
    const mlGpu = this.cluster.workloads.find((w) => w.id === "ml-gpu-01");
    if (mlGpu?.vm?.notMigratableReason === "HostDeviceNotLiveMigratable") {
      this.allowedNodesByWorkload["ml-gpu-01"] = new Set(OPENSHIFT_VIRT_CONFIG.gpuWorkerIds);
    }

    const pinned = this.buildPinnedPlacement(scenarioId);
    // Place largest memory workloads first on tight clusters so 6-worker packing is clean.
    if (scenarioId === "no-room-to-land") {
      this.cluster.workloads.sort(
        (a, b) => (b.memoryPerReplicaGiB ?? 0) - (a.memoryPerReplicaGiB ?? 0),
      );
    }
    placeInitialPods(this.cluster, pinned, this.rng, this.allowedNodesByWorkload);

    // Restore readable declaration order in workloads list (containers then VMs).
    if (scenarioId === "no-room-to-land") {
      const order = new Map(spec.workloads.map((w, i) => [w.id, i]));
      this.cluster.workloads.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    }

    for (const w of this.cluster.workloads) {
      if (w.vm) {
        this.vmLauncherPodNames.set(w.id, virtLauncherPodName(w.name, generateVmimSuffix(this.rng)));
      }
    }

    if (scenarioId === "busy-vm-non-converging") {
      this.migrationCtrl.nonConvergingWorkloadIds.add("sql-01");
    }

    const startAlreadyAtTargetOcp =
      scenarioId === "outdated-launcher" || scenarioId === "manual-node-maintenance";
    const initialOcpVersion = startAlreadyAtTargetOcp ? this.toVersion : this.fromVersion;
    this.clusterVersion = initialOcpVersion;

    this.operators = createOperators(
      initialOcpVersion,
      this.rng,
      OPENSHIFT_VIRT_CONFIG.timings.operatorTimeScale,
    );
    if (startAlreadyAtTargetOcp) {
      for (const n of this.cluster.nodes) {
        n.version = this.toVersion;
      }
      for (const op of this.operators) {
        op.doneForTarget = true;
        op.remainingSeconds = 0;
        op.state.version = this.toVersion;
      }
    }

    this.cnvComponent = {
      id: "kubevirt-hyperconverged",
      name: "kubevirt-hyperconverged",
      group: "OpenShift Virtualization (OLM)",
      version:
        scenarioId === "manual-node-maintenance" ? this.cnvToVersion : this.cnvFromVersion,
      available: true,
      progressing: false,
      degraded: false,
      message: formatHcoHealthyConditionsOutput().join("\n"),
    };

    this.availability = new AvailabilityTracker(this.cluster.workloads);
    this.disruptionMonitor = new DisruptionMonitor(this.cluster.workloads, {
      atLimitSeconds: this.timings.pdbAtLimitAlertSeconds,
      belowLimitSeconds: this.timings.pdbLimitAlertSeconds,
      preExistingAtLimitSeconds: 0,
    });
    this.initNodeTrackers();
    this.syncVmCannotBeEvictedAlerts(0, [], true);

    if (scenarioId === "outdated-launcher") {
      this.phases = OUTDATED_PHASES.map((p) => ({ ...p }));
      this.currentPhaseId = "cnv-upgrade";
      this.stage = "cnv-upgrade";
      this.stageRemaining = OPENSHIFT_VIRT_CONFIG.timings.cnvOperatorUpdateSeconds;
      this.cnvComponent.progressing = true;
      this.cnvComponent.message = `Updating CSV ${this.cnvFromVersion} → ${this.cnvToVersion}`;
      this.caption = VIRT_CAPTIONS.cnvUpgradeStart(this.cnvFromVersion, this.cnvToVersion);
      this.logCommand("oc get csv -n openshift-cnv");
      this.logOutput([
        `# OpenShift is on ${this.toVersion}; OLM is updating OpenShift Virtualization ${this.cnvFromVersion} → ${this.cnvToVersion}`,
      ]);
    } else if (scenarioId === "manual-node-maintenance") {
      this.phases = MAINTENANCE_PHASES.map((p) => ({ ...p }));
      this.currentPhaseId = "prep-migrate";
      this.stage = "maintenance";
      this.maintenanceStep = 0;
      this.maintenanceTimer = 15;
      this.caption = VIRT_CAPTIONS.manualMaintenanceIntro();
    } else if (scenarioId === "wrong-order-and-traps") {
      this.phases = TRAPS_PHASES.map((p) => ({ ...p }));
      this.currentPhaseId = "trap-order";
      this.stage = "traps";
      this.trapStep = 0;
      this.trapTimer = 10;
      this.caption = VIRT_CAPTIONS.trapsIntro();
    } else {
      this.phases = VIRT_UPGRADE_PHASES.map((p) => ({ ...p }));
      this.currentPhaseId = "pre-checks";
      this.stage = "pre-checks";
      this.stageRemaining = 60;
      this.caption = VIRT_CAPTIONS.prechecksStart(
        this.fromVersion,
        this.toVersion,
        this.cnvFromVersion,
        this.cnvToVersion,
      );
      this.emitPrecheckTerminalOutput();
      if (this.mode === "challenge" && scenarioId === "happy-path") {
        this.openHappyPathChallengeDecisions(0, []);
      }
    }
  }

  private prepareScenarioSpec(base: ClusterSpec, scenarioId: Id): ClusterSpec {
    const legacy = base.workloads.find((w) => w.id === "legacy-erp-db");
    const mlGpu = base.workloads.find((w) => w.id === "ml-gpu-01");

    if (scenarioId === "blocked-drain-rwo") {
      if (legacy?.vm) {
        legacy.vm.liveMigratable = false;
        legacy.vm.storageAccessMode = "ReadWriteOnce";
        legacy.vm.evictionStrategy = "LiveMigrate";
        legacy.vm.notMigratableReason = "DisksNotLiveMigratable";
        legacy.vm.notMigratableMessage = NOT_MIGRATABLE_MESSAGES.disksRwo("legacy-erp-db-data");
      }
      return base;
    }

    if (scenarioId === "shutdown-eviction-strategy") {
      if (mlGpu?.vm) {
        mlGpu.vm.liveMigratable = false;
        mlGpu.vm.evictionStrategy = "None";
        mlGpu.vm.runStrategy = "Always";
        mlGpu.vm.notMigratableReason = "HostDeviceNotLiveMigratable";
        mlGpu.vm.notMigratableMessage = NOT_MIGRATABLE_MESSAGES.HostDeviceNotLiveMigratable;
      }
      return base;
    }

    if (scenarioId === "no-room-to-land") {
      for (const m of base.machines) {
        if (m.role === "worker") {
          m.capacityMemoryGiB = OPENSHIFT_VIRT_CONFIG.packedWorkerMemoryGiB; // 128 GiB
        }
      }
      const workerPool = base.groups.find((g) => g.id === "worker");
      if (workerPool) workerPool.maxUnavailable = 2;

      // Pack workers to ~75–88% so 2 concurrent drains starve big VMs (sql-01 64 GiB).
      const batch = base.workloads.find((w) => w.id === "reports-batch");
      if (batch) {
        batch.replicas = 6;
        batch.memoryPerReplicaGiB = 16;
      }
      for (const id of ["ci-runner-01", "ci-runner-02", "ci-runner-03", "ci-runner-04"]) {
        const ci = base.workloads.find((w) => w.id === id);
        if (ci) ci.memoryPerReplicaGiB = 32;
      }
      for (const id of ["erp-app-01", "erp-app-02", "erp-app-03", "billing-vm-01"]) {
        const w = base.workloads.find((x) => x.id === id);
        if (w) w.memoryPerReplicaGiB = 24;
      }
      const mon = base.workloads.find((w) => w.id === "monitoring-vm-01");
      if (mon) mon.memoryPerReplicaGiB = 16;
      const jb = base.workloads.find((w) => w.id === "jumpbox-01");
      if (jb) jb.memoryPerReplicaGiB = 8;
      return base;
    }

    if (scenarioId === "outdated-launcher") {
      if (legacy?.vm) {
        legacy.vm.liveMigratable = false;
        legacy.vm.storageAccessMode = "ReadWriteOnce";
        legacy.vm.evictionStrategy = "LiveMigrateIfPossible";
        legacy.vm.runStrategy = "Always";
        legacy.vm.notMigratableReason = "DisksNotLiveMigratable";
        legacy.vm.notMigratableMessage = NOT_MIGRATABLE_MESSAGES.disksRwo("legacy-erp-db-data");
      }
      if (mlGpu?.vm) {
        mlGpu.vm.liveMigratable = false;
        mlGpu.vm.evictionStrategy = "None";
        mlGpu.vm.runStrategy = "Always";
        mlGpu.vm.notMigratableReason = "HostDeviceNotLiveMigratable";
        mlGpu.vm.notMigratableMessage = NOT_MIGRATABLE_MESSAGES.HostDeviceNotLiveMigratable;
      }
      return base;
    }

    if (scenarioId === "manual-node-maintenance") {
      if (legacy?.vm) {
        legacy.vm.liveMigratable = false;
        legacy.vm.storageAccessMode = "ReadWriteOnce";
        legacy.vm.evictionStrategy = "LiveMigrate";
        legacy.vm.notMigratableReason = "DisksNotLiveMigratable";
        legacy.vm.notMigratableMessage = NOT_MIGRATABLE_MESSAGES.disksRwo("legacy-erp-db-data");
      }
      return base;
    }

    return base;
  }

  private buildPinnedPlacement(scenarioId: Id): Record<Id, Id> {
    if (scenarioId === "blocked-drain-rwo") {
      return {
        "legacy-erp-db": "worker-0",
        "erp-app-01": "worker-0",
        "ci-runner-01": "worker-0",
      };
    }
    if (scenarioId === "shutdown-eviction-strategy") {
      return {
        "ml-gpu-01": "worker-4",
      };
    }
    if (scenarioId === "no-room-to-land") {
      return {
        "sql-01": "worker-0",
        "ci-runner-01": "worker-0",
        "win-fileserver-01": "worker-1",
        "legacy-erp-db": "worker-1",
        "ci-runner-02": "worker-1",
        "ci-runner-03": "worker-2",
        "ci-runner-04": "worker-3",
        "ml-gpu-01": "worker-4",
      };
    }
    if (scenarioId === "busy-vm-non-converging") {
      return {
        "sql-01": "worker-0",
        "erp-app-01": "worker-0",
        "ci-runner-01": "worker-0",
      };
    }
    if (scenarioId === "outdated-launcher") {
      return {
        "legacy-erp-db": "worker-0",
        "ml-gpu-01": "worker-4",
      };
    }
    if (scenarioId === "manual-node-maintenance") {
      return {
        "sql-01": "worker-2",
        "erp-app-02": "worker-2",
        "ci-runner-02": "worker-2",
        "legacy-erp-db": "worker-2",
        "web-frontend": "worker-2",
      };
    }
    // Happy path & traps: put 3 VMs on worker-0 so the 2-per-node concurrency limit is visibly exercised immediately.
    return {
      "sql-01": "worker-0",
      "erp-app-01": "worker-0",
      "ci-runner-01": "worker-0",
      "win-fileserver-01": "worker-1",
      "erp-app-02": "worker-1",
      "ci-runner-02": "worker-1",
    };
  }

  private initNodeTrackers(): void {
    this.nodeTrackers.clear();
    for (const node of this.cluster.nodes) {
      this.nodeTrackers.set(node.id, {
        nodeId: node.id,
        phase: "idle",
        phaseRemaining: 0,
        targetVersion: this.toVersion,
        drainElapsed: 0,
        drainAttemptRemaining: 0,
        drainBackoffRemaining: 0,
        drainInBackoff: false,
        drainRetryPollElapsed: 0,
        drainBlockedEmitted: false,
        drain1hDegradedFired: false,
        loggedTriggeredVms: new Set(),
        loggedInProgressVms: new Set(),
        loggedBlockedVms: new Set(),
      });
    }
  }

  // -------------------------------------------------------------------------
  // Simulation interface
  // -------------------------------------------------------------------------

  snapshot(): ClusterSnapshot {
    const pendingDecision = this.activeDecision?.decision;
    return {
      simSeconds: this.clock.now,
      platformId: "openshift-virt",
      platformName: "OpenShift Virtualization",
      vocabulary: { ...OPENSHIFT_VOCABULARY, operation: "Upgrade" },
      fromVersion: this.fromVersion,
      toVersion: this.toVersion,
      clusterVersion: this.clusterVersion,
      phases: this.phases.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress: this.computeOverallProgress(),
      finished: this.finished,
      stalled: this.stalled,
      datacenter: cloneDatacenter(this.cluster),
      nodes: cloneNodes(this.cluster.nodes),
      workloads: cloneWorkloads(this.cluster.workloads),
      pods: clonePods(this.cluster.pods),
      components: [
        ...this.operators.map((o) => ({ ...o.state })),
        { ...this.cnvComponent },
      ],
      groups: buildGroupStates(this.cluster),
      alerts: this.alerts.map((a) => ({ ...a })),
      caption: {
        ...this.caption,
        term: this.caption.term ? { ...this.caption.term } : undefined,
      },
      pendingDecision: pendingDecision
        ? {
            id: pendingDecision.id,
            prompt: pendingDecision.prompt,
            options: pendingDecision.options.map((o) => ({ ...o })),
            ...(pendingDecision.style ? { style: pendingDecision.style } : {}),
            ...(pendingDecision.shellPrompt ? { shellPrompt: pendingDecision.shellPrompt } : {}),
          }
        : undefined,
      operationLog: this.operationLog.map((l) => ({ ...l })),
      migrations: this.migrationCtrl.snapshotMigrations(),
    };
  }

  advance(simSeconds: number): SimEvent[] {
    if (simSeconds <= 0 || !Number.isFinite(simSeconds)) return [];
    if (this.finished || this.activeDecision || this.stalled) return [];

    const events: SimEvent[] = [];
    let remaining = simSeconds;

    while (remaining > 1e-9 && !this.finished && !this.activeDecision && !this.stalled) {
      const dt = Math.min(1, remaining);
      const prevTime = this.clock.now;
      const now = this.clock.advance(dt);
      this.stepTick(dt, now, events);
      this.availability.record(now - prevTime, this.cluster.workloads);
      remaining -= dt;
    }

    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished || this.activeDecision || this.stalled) return [];

    const collected: SimEvent[] = [];
    const maxSeconds = 95_000; // Covers 24h outdated-launcher wait and 10350s completion timeout cleanly.
    let stepped = 0;

    while (stepped < maxSeconds && !this.finished && !this.activeDecision && !this.stalled) {
      const prevLogLen = this.operationLog.length;
      const prevMigSummary = this.migrationSignature();
      const tickEvents = this.advance(1);
      stepped += 1;
      collected.push(...tickEvents);

      const meaningful =
        tickEvents.some(
          (e) =>
            e.type === "phase-changed" ||
            e.type === "caption" ||
            e.type === "node-lifecycle" ||
            e.type === "node-version" ||
            e.type === "pod-pending" ||
            e.type === "alert-fired" ||
            e.type === "alert-resolved" ||
            e.type === "decision-required" ||
            e.type === "finished",
        ) ||
        (stepped >= 30 && this.migrationSignature() !== prevMigSummary) ||
        (this.stage === "maintenance" && this.operationLog.length > prevLogLen);

      if (meaningful) break;
    }

    return collected;
  }

  act(action: PlayerAction): SimEvent[] {
    if (action.type !== "choose") return [];
    if (!this.activeDecision || this.activeDecision.decision.id !== action.decisionId) {
      return [];
    }

    const events: SimEvent[] = [];
    const at = this.clock.now;
    const entry = this.activeDecision;
    const resolved = entry.handler(action.optionId, at, events);

    if (resolved) {
      if (this.activeDecision === entry) {
        this.activeDecision = undefined;
        this.stalled = false;
      }
    } else if (this.activeDecision === entry) {
      events.push({ type: "decision-required", at, decision: entry.decision });
    }

    this.syncVmCannotBeEvictedAlerts(at, events);
    this.syncDisruptionAlerts(0, at, events);
    return events;
  }

  score(): ScoreReport {
    const debrief: DebriefEntry[] = [
      {
        title: `Run Summary (OpenShift ${this.fromVersion} → ${this.toVersion}, CNV ${this.cnvFromVersion} → ${this.cnvToVersion})`,
        body: this.finished
          ? `Completed in ${formatSimDuration(this.clock.now)} simulated time across ${this.cluster.nodes.length} servers (${this.vmWorkloads().length} VMs + ${this.containerWorkloads().length} container apps).`
          : `Run ended before completion at ${formatSimDuration(this.clock.now)} simulated time.`,
      },
      ...this.decisionLog,
    ];

    // Per-VM migration summary (count, durations, failures)
    const vmLines: string[] = [];
    for (const w of this.vmWorkloads()) {
      const stats = this.migrationCtrl.statsByWorkload.get(w.id);
      const count = stats?.succeededCount ?? 0;
      const fails = stats?.failedCount ?? 0;
      const avgSec = count > 0 ? Math.round((stats?.totalDurationSeconds ?? 0) / count) : 0;
      const failNote =
        fails > 0
          ? `, ${fails} failed (${stats?.lastFailureReason ?? "aborted"})`
          : ", 0 failed";
      vmLines.push(
        `${w.name}: ${count} live migration(s)${count > 0 ? ` (avg ${avgSec}s)` : ""}${failNote}`,
      );
    }
    debrief.push({
      title: "Per-VM Live Migration Summary",
      body: vmLines.join("\n"),
    });

    // Outdated VMIs summary
    const outdatedVms = this.vmWorkloads().filter((w) => w.vm?.launcherOutdated);
    debrief.push({
      title: "Outdated VirtualMachineInstance Workloads",
      body:
        outdatedVms.length === 0
          ? "0 VMs running on outdated virt-launcher pods (all VMs up to date)."
          : `${outdatedVms.length} VM(s) still carry kubevirt.io/outdatedLauncherImage: ${outdatedVms.map((w) => w.name).join(", ")}.`,
    });

    const report = this.availability.buildScoreReport({
      workloads: this.cluster.workloads,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes,
      debrief,
      finished: this.finished,
      timePenalty: this.unplannedVmDowntimePenalty,
    });

    const missedSlos = this.cluster.workloads.filter((w) => !report.sloMet[w.id]);
    if (missedSlos.length > 0) {
      report.debrief.push({
        title: "SLO & VM Availability Impact",
        body:
          `Missed availability target for: ${missedSlos.map((w) => w.name).join(", ")}. ` +
          `Live-migrated VMs incur zero downtime; shut-down VMs (None / virtctl stop / forced deletion) count as down.`,
      });
    } else if (this.finished) {
      report.debrief.push({
        title: "SLO Availability Target Met",
        body: "All container apps and virtual machines met their availability SLO targets.",
      });
    }

    return report;
  }

  // -------------------------------------------------------------------------
  // Main per-tick orchestration
  // -------------------------------------------------------------------------

  private stepTick(dt: number, at: number, events: SimEvent[]): void {
    const reservations = this.migrationCtrl.computeTargetReservations(this.cluster);

    // 1. Advance regular pods & evicted (None / LiveMigrateIfPossible) VMs.
    stepPods(dt, at, this.cluster, this.timings, events, this.rng, {
      allowedNodesByWorkload: this.allowedNodesByWorkload,
      extraReserved: reservations,
      skipWorkloadIds: this.stoppedForMaintenanceVms,
      getStartingSeconds: (w) => {
        if (!w.vm) return this.timings.startingSeconds;
        return w.vm.guestOs?.startsWith("Windows")
          ? OPENSHIFT_VIRT_CONFIG.timings.windowsVmBootSeconds
          : OPENSHIFT_VIRT_CONFIG.timings.linuxVmBootSeconds;
      },
    });
    this.syncVmPrintableStatuses(at, events);

    // 2. Advance live migrations (2 per node, 5 cluster-wide).
    this.migrationCtrl.step(dt, at, this.cluster, this.migrationConfig, {
      allowedNodesByWorkload: this.allowedNodesByWorkload,
      onSucceeded: (m) => {
        this.logOutput([`# ${m.name} (${m.workloadId}): Source node reported migration succeeded`]);
        this.checkExcessiveMigrationsAlert(m.workloadId, at, events);
      },
      onFailed: (m) => {
        this.handleMigrationFailed(m, at, events);
      },
    });

    // 3. Evaluate VM-specific alerts (VMCannotBeEvicted) and PDB alerts.
    this.syncVmCannotBeEvictedAlerts(at, events);
    this.syncDisruptionAlerts(dt, at, events);

    // 4. Advance active stage.
    switch (this.stage) {
      case "pre-checks":
        this.stepPreChecks(dt, at, events);
        break;
      case "cvo-resolve":
        this.stageRemaining -= dt;
        if (this.stageRemaining <= 1e-6) {
          this.enterOperatorsStage(at, events);
        }
        break;
      case "operators":
        this.stepOperators(dt, at, events);
        break;
      case "nodes":
        this.stepNodes(dt, at, events);
        break;
      case "cnv-upgrade":
        this.stepCnvUpgrade(dt, at, events);
        break;
      case "workload-update":
        this.stepWorkloadUpdate(dt, at, events);
        break;
      case "outdated-wait-24h":
        this.stepOutdatedWait24h(dt, at, events);
        break;
      case "verify":
        this.stepVerify(dt, at, events);
        break;
      case "maintenance":
        this.stepMaintenance(dt, at, events);
        break;
      case "traps":
        this.stepTraps(dt, at, events);
        break;
      case "finished":
        break;
    }
  }

  // -------------------------------------------------------------------------
  // Phase 1: Pre-checks
  // -------------------------------------------------------------------------

  private emitPrecheckTerminalOutput(): void {
    this.logCommand(HCO_CONDITIONS_CMD);
    this.logOutput(formatHcoHealthyConditionsOutput());

    this.logCommand("oc get csv -n openshift-cnv");
    this.logOutput([`# OpenShift Virtualization CSV currently on ${this.cnvFromVersion} (PHASE: Succeeded)`]);

    this.logCommand("oc get vmis -A -o wide");
    const nodeByWorkload = new Map<string, string>();
    for (const p of this.cluster.pods) {
      if (p.nodeId) nodeByWorkload.set(p.workloadId, p.nodeId);
    }
    this.logOutput(formatOcGetVmisWide(this.vmWorkloads(), nodeByWorkload));

    const spare = this.computeSpareMemoryStats();
    this.logOutput(
      [formatSpareMemoryFormulaNote(spare)],
      spare.availableSpareMemoryGiB < spare.maxUnavailable * spare.highestNodeVmMemoryGiB
        ? "warning"
        : "info",
    );
  }

  private computeSpareMemoryStats(): {
    maxUnavailable: number;
    highestNodeVmMemoryGiB: number;
    availableSpareMemoryGiB: number;
  } {
    const workerPool = this.cluster.groups.find((g) => g.id === "worker");
    const maxUnavailable = workerPool?.maxUnavailable ?? 1;
    const workers = this.cluster.nodes.filter((n) => n.role === "worker");
    const vmById = new Map(this.vmWorkloads().map((w) => [w.id, w]));

    const vmMemByNode = new Map<Id, number>();
    for (const p of this.cluster.pods) {
      if (!p.nodeId || p.phase === "pending") continue;
      const vmW = vmById.get(p.workloadId);
      if (!vmW) continue;
      vmMemByNode.set(p.nodeId, (vmMemByNode.get(p.nodeId) ?? 0) + (vmW.memoryPerReplicaGiB ?? 0));
    }

    let highestNodeVmMemoryGiB = 0;
    for (const w of workers) {
      highestNodeVmMemoryGiB = Math.max(highestNodeVmMemoryGiB, vmMemByNode.get(w.id) ?? 0);
    }

    // Free RAM across remaining (N - maxUnavailable) workers (worst-case excluding the most-free or draining nodes).
    const freeList = workers
      .map((w) => Math.max(0, (w.capacityMemoryGiB ?? 0) - (w.allocatedMemoryGiB ?? 0)))
      .sort((a, b) => a - b);
    const remainingCount = Math.max(0, workers.length - maxUnavailable);
    const availableSpareMemoryGiB = freeList
      .slice(0, remainingCount)
      .reduce((acc, v) => acc + v, 0);

    return { maxUnavailable, highestNodeVmMemoryGiB, availableSpareMemoryGiB };
  }

  private openHappyPathChallengeDecisions(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "virt-update-order",
        prompt:
          "You need to update both OpenShift (4.21 → 4.22.24) and OpenShift Virtualization (4.21.z → 4.22.9). Which must update first?",
        style: "choice",
        options: [
          {
            id: "ocp-first",
            label: "Update OpenShift to 4.22.24 first, then OpenShift Virtualization to 4.22.9",
            detail:
              "Each OpenShift Virtualization minor version is supported only with the matching OpenShift minor version.",
          },
          {
            id: "cnv-first",
            label: "Update OpenShift Virtualization to 4.22.9 first so VMs get the new virt-launcher early",
            detail: "Attempt to upgrade the CNV operator before updating OpenShift.",
          },
        ],
      },
      (choice, now, ev) => {
        if (choice === "cnv-first") {
          this.recordMistake(
            "virt-update-order",
            "Tried to update OpenShift Virtualization to 4.22.9 before OpenShift — OLM only offers CNV 4.22 after OpenShift reaches 4.22.",
          );
          this.logOutput(
            [
              "# OLM: OpenShift Virtualization 4.22.9 is not available until OpenShift is updated to 4.22.",
            ],
            "warning",
          );
          this.setCaption(
            {
              title: "Blocked: update OpenShift before OpenShift Virtualization",
              body:
                "You cannot update OpenShift Virtualization to the next minor version without first updating OpenShift. " +
                "Minor version updates become available only after OpenShift reaches 4.22.",
            },
            now,
            ev,
          );
          return false;
        }
        this.decisionLog.push({
          title: "Pre-check Decision: Correct Update Order",
          body: "Chose to update OpenShift 4.21 → 4.22.24 first, then OpenShift Virtualization 4.21.z → 4.22.9.",
        });
        return true;
      },
      at,
      events,
    );
  }

  private stepPreChecks(dt: number, at: number, events: SimEvent[]): void {
    this.stageRemaining -= dt;
    if (this.stageRemaining > 1e-6) return;

    // Scenario 2: VMCannotBeEvicted is firing before drain!
    if (this.scenarioId === "blocked-drain-rwo" && !this.precheckRwoDecided) {
      this.precheckRwoDecided = true;
      const legacyPod = this.cluster.pods.find((p) => p.workloadId === "legacy-erp-db");
      const nodeName = legacyPod?.nodeId ?? "worker-0";
      this.setCaption(VIRT_CAPTIONS.vmCannotBeEvictedPrecheck("legacy-erp-db", nodeName), at, events);

      const options =
        this.mode === "walkthrough"
          ? [
              {
                id: "proceed-anyway",
                label: "Proceed anyway (watch worker-0 stall and fire MCCDrainError at 1 h)",
                detail:
                  "Demonstrates the HTTP 429 refusal, 1 m / 5 m MCO backoff, and 1 h MCCDrainError alert.",
              },
              {
                id: "stop-before-upgrade",
                label: "virtctl stop --namespace databases legacy-erp-db",
                detail:
                  "Shut down the non-migratable RWO VM in a planned pre-upgrade window so worker-0 drains cleanly.",
              },
            ]
          : [
              {
                id: "stop-before-upgrade",
                label: "virtctl stop --namespace databases legacy-erp-db",
                detail:
                  "Best pre-check fix: shut down legacy-erp-db in an agreed window before starting the upgrade.",
              },
              {
                id: "switch-strategy-restart",
                label: "Patch evictionStrategy to LiveMigrateIfPossible and virtctl restart legacy-erp-db -n databases",
                detail:
                  "Applies the new strategy via planned restart so drains evict instead of blocking.",
              },
              {
                id: "proceed-anyway",
                label: "Ignore VMCannotBeEvicted and start the upgrade anyway",
                detail: "worker-0 will refuse eviction and stall for 1 hour until MCCDrainError.",
              },
            ];

      this.openDecision(
        {
          id: "precheck-rwo-blocker",
          prompt:
            `Alert VMCannotBeEvicted is firing for legacy-erp-db on ${nodeName} (DisksNotLiveMigratable: ReadWriteOnce PVC with evictionStrategy: LiveMigrate). How do you proceed?`,
          style: "choice",
          options,
        },
        (choice, now, ev) => {
          if (choice === "stop-before-upgrade") {
            this.stopVmForMaintenance("legacy-erp-db", nodeName, now, ev, true);
            this.decisionLog.push({
              title: "Pre-check Decision: Stopped legacy-erp-db in Planned Window",
              body:
                "Caught VMCannotBeEvicted during pre-checks and stopped legacy-erp-db before draining worker-0, avoiding a 1-hour MCCDrainError stall.",
            });
            this.setCaption(
              {
                title: "Pre-check fix: legacy-erp-db stopped for planned window",
                body:
                  "VMCannotBeEvicted resolved. worker-0 will drain cleanly and legacy-erp-db will start again once worker-0 finishes updating.",
              },
              now,
              ev,
            );
            this.stageRemaining = 5;
            return true;
          }
          if (choice === "switch-strategy-restart") {
            this.switchVmEvictionStrategyAndRestart("legacy-erp-db", "LiveMigrateIfPossible", now, ev);
            this.decisionLog.push({
              title: "Pre-check Decision: Switched legacy-erp-db to LiveMigrateIfPossible",
              body:
                "Updated evictionStrategy to LiveMigrateIfPossible and ran virtctl restart legacy-erp-db -n databases so VMCannotBeEvicted cleared before the upgrade.",
            });
            this.stageRemaining = 5;
            return true;
          }
          if (this.mode === "challenge") {
            this.recordMistake(
              "precheck-rwo-blocker",
              "Ignored VMCannotBeEvicted at pre-check — worker-0 will stall for 1 hour until MCCDrainError.",
            );
          }
          this.decisionLog.push({
            title: "Pre-check Decision: Proceeded Past VMCannotBeEvicted",
            body:
              "Started the upgrade with legacy-erp-db still Running on RWO storage with evictionStrategy: LiveMigrate.",
          });
          this.stageRemaining = 5;
          return true;
        },
        at,
        events,
      );
      return;
    }

    // Scenario 3 Challenge: verify ml-gpu-01 eviction strategy (with runbook bug trap!)
    if (
      this.scenarioId === "shutdown-eviction-strategy" &&
      this.mode === "challenge" &&
      !this.precheckGpuDecided
    ) {
      this.precheckGpuDecided = true;
      this.openDecision(
        {
          id: "precheck-gpu-strategy",
          prompt:
            "ml-gpu-01 uses PCI GPU passthrough (HostDeviceNotLiveMigratable) on worker-4, with only worker-4 and worker-5 having GPUs. Verify its evictionStrategy before upgrading:",
          style: "choice",
          options: [
            {
              id: "keep-none-always",
              label: "Keep evictionStrategy: None with runStrategy: Always",
              detail:
                "Allows drain to power down ml-gpu-01 and boot it on GPU peer worker-5 without blocking the upgrade.",
            },
            {
              id: "set-livemigrate",
              label: "Change evictionStrategy to LiveMigrate",
              detail: "Try to force live migration on a PCI GPU passthrough VM.",
            },
            {
              id: "set-shutdown-bug",
              label: "Set evictionStrategy: shutdown (from an outdated runbook note)",
              detail: "Use 'shutdown' as the evictionStrategy field value.",
            },
          ],
        },
        (choice, now, ev) => {
          if (choice === "set-shutdown-bug") {
            this.recordMistake(
              "precheck-gpu-strategy",
              "Attempted evictionStrategy: shutdown — invalid value! Valid values are LiveMigrate, LiveMigrateIfPossible, and None.",
            );
            this.logOutput(
              [
                '# Error: "shutdown" is not a valid evictionStrategy (valid values: LiveMigrate, LiveMigrateIfPossible, None).',
              ],
              "error",
            );
            this.setCaption(
              {
                title: "Invalid evictionStrategy: 'shutdown' does not exist",
                body:
                  "The VMCannotBeEvicted runbook mistakenly suggests 'shutdown' (and 'LiveMigration'). " +
                  "The real valid values are None, LiveMigrate, and LiveMigrateIfPossible.",
              },
              now,
              ev,
            );
            return false;
          }
          if (choice === "set-livemigrate") {
            this.recordMistake(
              "precheck-gpu-strategy",
              "Set evictionStrategy: LiveMigrate on GPU passthrough VM ml-gpu-01, triggering VMCannotBeEvicted.",
            );
            this.logOutput(
              [
                `# Warning: LiveMigrate on a PCI passthrough VM (${NOT_MIGRATABLE_MESSAGES.HostDeviceNotLiveMigratable}) triggers VMCannotBeEvicted and blocks drains!`,
              ],
              "warning",
            );
            return false;
          }
          this.decisionLog.push({
            title: "Pre-check Decision: Verified ml-gpu-01 Strategy (None + Always)",
            body:
              "Kept evictionStrategy: None + runStrategy: Always on ml-gpu-01 so worker-4 drains cleanly and ml-gpu-01 boots on worker-5 with planned downtime.",
          });
          this.stageRemaining = 5;
          return true;
        },
        at,
        events,
      );
      return;
    }

    if (!this.precheckCompleted) {
      this.precheckCompleted = true;
      this.setCaption(VIRT_CAPTIONS.prechecksPassed(this.toVersion), at, events);
      this.stage = "cvo-resolve";
      this.stageRemaining = 30;
      this.setPhase("ocp-upgrade", at, events);
    }
  }

  // -------------------------------------------------------------------------
  // Phase 2: OpenShift 4.21 -> 4.22.24 (reusing Lesson 1 CVO/MCO order)
  // -------------------------------------------------------------------------

  private enterOperatorsStage(at: number, events: SimEvent[]): void {
    this.stage = "operators";
    this.currentRunlevelIndex = 0;
    this.startCurrentRunlevel(at, events);
  }

  private startCurrentRunlevel(at: number, events: SimEvent[]): void {
    const runlevel = OPERATOR_RUNLEVELS[this.currentRunlevelIndex];
    if (runlevel === undefined) return;

    const ops = this.operators.filter((o) => o.runlevel === runlevel);
    for (const op of ops) {
      op.state.progressing = true;
      op.state.available = true;
      op.state.degraded = false;
    }

    this.setCaption(
      OPENSHIFT_CAPTIONS.runlevelStart(
        runlevel,
        ops.map((o) => o.state.name),
      ),
      at,
      events,
    );

    if (runlevel === 80) {
      this.enterNodesStage(at, events);
    }
  }

  private stepOperators(dt: number, at: number, events: SimEvent[]): void {
    const runlevel = OPERATOR_RUNLEVELS[this.currentRunlevelIndex];
    if (runlevel === undefined || runlevel === 80) return;

    const allDone = stepOpenShiftOperatorRunlevel({
      operators: this.operators,
      runlevel,
      targetVersion: this.toVersion,
      dt,
      at,
      events,
    });
    if (allDone) {
      this.currentRunlevelIndex++;
      this.startCurrentRunlevel(at, events);
    }
  }

  private enterNodesStage(at: number, events: SimEvent[]): void {
    this.stage = "nodes";
    this.clusterVersionCompletedReported = false;
    for (const group of this.cluster.groups) {
      if (group.paused) continue;
      this.cluster.groupTargetVersions.set(group.id, this.toVersion);
      for (const nodeId of group.nodeIds) {
        const node = this.cluster.nodes.find((n) => n.id === nodeId);
        const tracker = this.nodeTrackers.get(nodeId);
        if (node && tracker && node.version !== this.toVersion) {
          tracker.phase = "idle";
          tracker.targetVersion = this.toVersion;
          node.targetVersion = this.toVersion;
        }
      }
    }
    this.scheduleEligibleNodes(at, events);
  }

  private stepNodes(dt: number, at: number, events: SimEvent[]): void {
    for (const node of this.cluster.nodes) {
      const tracker = this.nodeTrackers.get(node.id);
      if (!tracker) continue;
      this.stepSingleNode(node, tracker, dt, at, events);
    }

    this.scheduleEligibleNodes(at, events);
    this.checkControlPlaneCompletion(at, events);

    const allNodesUpdated = this.cluster.nodes.every(
      (n) => n.version === this.toVersion && n.lifecycle === "ready",
    );
    const allOpsUpdated = this.operators.every(
      (o) => o.state.version === this.toVersion && !o.state.progressing,
    );
    const noInFlightMigrations = this.migrationCtrl.countAllActive() === 0;

    if (allNodesUpdated && allOpsUpdated && noInFlightMigrations) {
      this.enterCnvUpgradeStage(at, events);
    }
  }

  private scheduleEligibleNodes(at: number, events: SimEvent[]): void {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    for (const group of this.cluster.groups) {
      if (group.paused || group.nodeIds.length === 0) continue;
      const orderedIds = orderedOpenShiftGroupNodeIds(this.cluster, group.id);
      let unavailableCount = 0;
      for (const id of orderedIds) {
        const node = nodeById.get(id);
        if (node && node.lifecycle !== "ready") unavailableCount++;
      }

      for (const id of orderedIds) {
        if (unavailableCount >= group.maxUnavailable) break;
        const node = nodeById.get(id);
        const tracker = this.nodeTrackers.get(id);
        if (!node || !tracker) continue;
        if (
          node.lifecycle === "ready" &&
          node.version !== tracker.targetVersion &&
          tracker.phase === "idle"
        ) {
          this.startNodeUpdate(node, tracker, at, events);
          unavailableCount++;
        }
      }
    }
  }

  private startNodeUpdate(
    node: NodeState,
    tracker: NodeTracker,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.phase = "cordoned";
    tracker.phaseRemaining = this.timings.cordonSeconds;
    tracker.drainElapsed = 0;
    tracker.drainAttemptRemaining = 0;
    tracker.drainBackoffRemaining = 0;
    tracker.drainInBackoff = false;
    tracker.drainRetryPollElapsed = 0;
    tracker.drainBlockedEmitted = false;
    tracker.drain1hDegradedFired = false;
    tracker.loggedTriggeredVms.clear();
    tracker.loggedInProgressVms.clear();
    tracker.loggedBlockedVms.clear();

    node.targetVersion = tracker.targetVersion;
    node.activity = "Cordoned";
    this.cluster.preferNoScheduleNodeIds.add(node.id);
    const prev = setNodeLifecycleState(this.cluster, node, "cordoned");
    events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "cordoned" });
    events.push({ type: "group-updated", at, groupId: node.groupId });
    if (node.role === "worker") {
      this.logOutput([formatDrainCordonedLine(node.name)]);
    }
  }

  private stepSingleNode(
    node: NodeState,
    tracker: NodeTracker,
    dt: number,
    at: number,
    events: SimEvent[],
  ): void {
    switch (tracker.phase) {
      case "idle":
      case "done":
        return;

      case "cordoned": {
        tracker.phaseRemaining -= dt;
        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "draining";
          tracker.drainElapsed = 0;
          tracker.drainAttemptRemaining = this.timings.drainTimeoutSeconds;
          tracker.drainInBackoff = false;
          tracker.drainRetryPollElapsed = 0;
          node.activity = "Draining";
          const prev = setNodeLifecycleState(this.cluster, node, "draining");
          events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "draining" });
          events.push({ type: "group-updated", at, groupId: node.groupId });

          if (node.role === "worker") {
            const vmCount = this.cluster.pods.filter(
              (p) => p.nodeId === node.id && this.isVmWorkload(p.workloadId),
            ).length;
            const podCount = this.cluster.pods.filter(
              (p) => p.nodeId === node.id && !this.isVmWorkload(p.workloadId),
            ).length;
            if (vmCount > 0) {
              this.setCaption(
                VIRT_CAPTIONS.workerDrainLiveMigration(node.name, vmCount, podCount),
                at,
                events,
              );
            }
          }
          this.runDrainAttempt(node, tracker, at, events);
        }
        return;
      }

      case "draining": {
        this.stepDrainingNode(node, tracker, dt, at, events);
        return;
      }

      case "updating": {
        tracker.phaseRemaining -= dt;
        const total = Math.max(1, this.timings.writeOsSeconds);
        node.progress = Math.max(0, Math.min(1, 1 - tracker.phaseRemaining / total));
        node.activity = "Writing RHCOS";
        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "rebooting";
          tracker.phaseRemaining = this.timings.rebootSeconds;
          node.activity = "Rebooting";
          const prev = setNodeLifecycleState(this.cluster, node, "rebooting");
          events.push({
            type: "node-lifecycle",
            at,
            nodeId: node.id,
            from: prev,
            to: "rebooting",
          });
          events.push({ type: "group-updated", at, groupId: node.groupId });
        }
        return;
      }

      case "rebooting": {
        tracker.phaseRemaining -= dt;
        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "post";
          tracker.phaseRemaining = this.timings.postSeconds;
          node.activity = "Bare-metal POST";
          const prev = setNodeLifecycleState(this.cluster, node, "post");
          events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "post" });
          events.push({ type: "group-updated", at, groupId: node.groupId });
        }
        return;
      }

      case "post": {
        tracker.phaseRemaining -= dt;
        const total = Math.max(1, this.timings.postSeconds);
        node.progress = Math.max(0, Math.min(1, 1 - tracker.phaseRemaining / total));
        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "not-ready";
          tracker.phaseRemaining = this.timings.notReadySeconds;
          node.activity = "Starting kubelet";
          const prev = setNodeLifecycleState(this.cluster, node, "not-ready");
          events.push({
            type: "node-lifecycle",
            at,
            nodeId: node.id,
            from: prev,
            to: "not-ready",
          });
          events.push({ type: "group-updated", at, groupId: node.groupId });
        }
        return;
      }

      case "not-ready": {
        tracker.phaseRemaining -= dt;
        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "done";
          tracker.phaseRemaining = 0;
          node.version = tracker.targetVersion;
          node.targetVersion = undefined;
          this.cluster.preferNoScheduleNodeIds.delete(node.id);
          markNodeDegraded(this.cluster, node.id, false);
          const prev = setNodeLifecycleState(this.cluster, node, "ready");
          events.push({ type: "node-version", at, nodeId: node.id, version: node.version });
          events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "ready" });
          events.push({ type: "group-updated", at, groupId: node.groupId });

          // Bring back any VMs that were intentionally stopped for this node's maintenance window.
          const toRestart = this.restartAfterNodeReady.get(node.id);
          if (toRestart && toRestart.length > 0) {
            this.restartAfterNodeReady.delete(node.id);
            for (const vmId of toRestart) {
              this.startStoppedVm(vmId, node.id, at, events);
            }
          }
        }
        return;
      }
    }
  }

  private stepDrainingNode(
    node: NodeState,
    tracker: NodeTracker,
    dt: number,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.drainElapsed += dt;

    // 1-hour MCO drain timeout (MCCDrainError).
    if (
      !tracker.drain1hDegradedFired &&
      tracker.drainElapsed >= this.timings.drainDegradedSeconds - 1e-6
    ) {
      tracker.drain1hDegradedFired = true;
      markNodeDegraded(this.cluster, node.id, true);
      node.activity = formatMcoNodeDegraded1hMessage(node.name);
      events.push({ type: "group-updated", at, groupId: node.groupId });

      const mco = this.operators.find((o) => o.state.id === "machine-config");
      if (mco) {
        mco.state.message = `Upgradeable=False (DegradedPool): ${node.groupId} degraded`;
      }

      this.logOutput([formatMcoDrain1hTimeoutLine()], "error");
      this.fireAlert(
        {
          id: `mcc-drain-error-${node.id}`,
          name: "MCCDrainError",
          severity: "warning",
          message: formatMcoDrain1hTimeoutLine(),
          firedAtSimSeconds: at,
          nodeId: node.id,
        },
        events,
      );

      // In Scenario 2, stall and prompt the admin to remediate legacy-erp-db.
      if (this.scenarioId === "blocked-drain-rwo") {
        const blockerVm = this.findNonMigratableBlockerOnNode(node.id);
        const blockerName = blockerVm?.name ?? "legacy-erp-db";
        this.setCaption(VIRT_CAPTIONS.vmDrainTimedOut1h(blockerName, node.name), at, events);
        this.openScenario2MidDrainDecision(node, blockerName, at, events);
        return;
      }
    }

    if (tracker.drainInBackoff) {
      tracker.drainBackoffRemaining -= dt;
      if (tracker.drainBackoffRemaining <= 1e-6) {
        tracker.drainInBackoff = false;
        tracker.drainAttemptRemaining = this.timings.drainTimeoutSeconds;
        this.runDrainAttempt(node, tracker, at, events);
      }
      return;
    }

    // Check every tick if node is now completely drained; run 5s eviction retries for VMs.
    tracker.drainRetryPollElapsed += dt;
    const isEmpty = this.cluster.pods.every((p) => p.nodeId !== node.id);
    if (isEmpty) {
      this.completeNodeDrain(node, tracker, at, events);
      return;
    }

    if (tracker.drainRetryPollElapsed >= OPENSHIFT_VIRT_CONFIG.timings.evacuationCheckIntervalSeconds - 1e-6) {
      tracker.drainRetryPollElapsed = 0;
      const status = this.runDrainAttempt(node, tracker, at, events);
      if (status === "complete") return;
    }

    // Check if there is a non-migratable blocker VM on this node causing 90s MCO drain attempt failures.
    const blockerVm = this.findNonMigratableBlockerOnNode(node.id);
    if (blockerVm) {
      tracker.drainAttemptRemaining -= dt;
      if (tracker.drainAttemptRemaining <= 1e-6) {
        const waitMin: 1 | 5 =
          tracker.drainElapsed >= this.timings.drainRetryLongAfterSeconds ? 5 : 1;
        this.logOutput([formatMcoDrainFailedRetryLine(waitMin)], "warning");
        node.activity = `blocked by ${blockerVm.name}`;
        events.push({
          type: "drain-blocked",
          at,
          nodeId: node.id,
          workloadId: blockerVm.id,
          reason: `VMI ${blockerVm.name} is configured with an eviction strategy but is not live-migratable`,
        });
        if (!tracker.drainBlockedEmitted) {
          tracker.drainBlockedEmitted = true;
          this.setCaption(VIRT_CAPTIONS.vmDrainBlockedRwo(blockerVm.name, node.name), at, events);
        }
        tracker.drainInBackoff = true;
        tracker.drainBackoffRemaining = nextMcoDrainBackoffSeconds(
          tracker.drainElapsed,
          this.timings,
        );
      }
    }
  }

  private runDrainAttempt(
    node: NodeState,
    tracker: NodeTracker,
    at: number,
    events: SimEvent[],
  ): "complete" | "waiting" {
    const vmIds = new Set(this.vmWorkloads().map((w) => w.id));

    // 1. Evict non-VM container pods via shared Lesson 1 / Core PDB drain logic.
    const containerRes = evictDrainablePods(node.id, at, this.cluster, this.timings, events, {
      skipWorkloadIds: vmIds,
    });
    for (const evictedId of containerRes.evictedPodIds) {
      const pod = this.cluster.pods.find((p) => p.id === evictedId);
      if (pod) {
        const ns = namespaceForWorkload(pod.workloadId);
        this.logOutput([formatDrainEvictingPodLine(ns, pod.id), formatDrainPodEvictedLine(pod.id)]);
      }
    }

    // 2. Handle VM virt-launcher pods on this node via KubeVirt eviction-interceptor rules.
    const vmPodsOnNode = this.cluster.pods.filter(
      (p) => p.nodeId === node.id && vmIds.has(p.workloadId),
    );

    for (const pod of vmPodsOnNode) {
      if (pod.phase === "terminating") continue;
      const workload = this.cluster.workloads.find((w) => w.id === pod.workloadId);
      const vm = workload?.vm;
      if (!workload || !vm) continue;

      const ns = namespaceForWorkload(workload.id);
      const launcherName =
        this.vmLauncherPodNames.get(workload.id) ?? virtLauncherPodName(workload.name, "00001");

      const shouldEvictDirectly =
        vm.evictionStrategy === "None" ||
        (vm.evictionStrategy === "LiveMigrateIfPossible" && !vm.liveMigratable);

      if (shouldEvictDirectly) {
        // Eviction allowed -> VM powers off and (if runStrategy: Always) boots on another node.
        pod.phase = "terminating";
        pod.remainingSeconds = this.timings.terminatingSeconds;
        pod.originNodeId = node.id;
        vm.status = "Stopped";
        this.logOutput([
          formatDrainEvictingPodLine(ns, launcherName),
          formatDrainPodEvictedLine(launcherName),
        ]);
        events.push({ type: "pod-evicted", at, podId: pod.id, fromNodeId: node.id });
        recomputeWorkloadAvailability(this.cluster);

        if (this.scenarioId === "shutdown-eviction-strategy" && workload.id === "ml-gpu-01") {
          const otherGpu = OPENSHIFT_VIRT_CONFIG.gpuWorkerIds.find((id) => id !== node.id);
          const otherNode = this.cluster.nodes.find((n) => n.id === otherGpu);
          const destName =
            otherNode && otherNode.schedulable && otherNode.lifecycle === "ready"
              ? otherNode.name
              : undefined;
          this.setCaption(
            VIRT_CAPTIONS.gpuVmEvictedNone(workload.name, node.name, destName),
            at,
            events,
          );
        }
        continue;
      }

      if (!vm.liveMigratable) {
        // LiveMigrate + not migratable -> HTTP 429 refusal, NO migration created, drain stalls.
        if (!tracker.loggedBlockedVms.has(workload.id)) {
          tracker.loggedBlockedVms.add(workload.id);
          this.logOutput(
            [formatDrainVmNotMigratableLine(launcherName, ns, workload.name)],
            "error",
          );
          if (vm.notMigratableMessage) {
            this.logOutput(
              [
                `# VMI Event Warning Migrated: EvictionStrategy is set but vmi is not migratable; ${vm.notMigratableMessage}`,
              ],
              "warning",
            );
          }
        }
        continue;
      }

      // LiveMigrate (or LiveMigrateIfPossible) + migratable -> HTTP 429 triggers evacuation VMIM.
      const existing = this.migrationCtrl.getActiveForWorkload(workload.id);
      if (!existing) {
        const vmim = this.migrationCtrl.createMigration({
          workload,
          podId: pod.id,
          sourceNodeId: node.id,
          trigger: "evacuation",
          at,
          config: this.migrationConfig,
          cluster: this.cluster,
        });
        if (!tracker.loggedTriggeredVms.has(workload.id)) {
          tracker.loggedTriggeredVms.add(workload.id);
          this.logOutput([
            formatDrainVmEvacuationTriggeredLine(launcherName, ns, workload.name),
            `# VMI Event Normal SuccessfulCreate: Created Migration ${vmim.name}`,
          ]);
        }
      } else if (!tracker.loggedInProgressVms.has(workload.id)) {
        tracker.loggedInProgressVms.add(workload.id);
        this.logOutput([formatDrainVmEvacuationInProgressLine(launcherName, ns, workload.name)]);
      }
    }

    const stillOnNode = this.cluster.pods.some((p) => p.nodeId === node.id);
    if (!stillOnNode) {
      this.completeNodeDrain(node, tracker, at, events);
      return "complete";
    }
    return "waiting";
  }

  private completeNodeDrain(
    node: NodeState,
    tracker: NodeTracker,
    at: number,
    events: SimEvent[],
  ): void {
    if (node.role === "worker") {
      this.logOutput([formatDrainDrainedLine(node.name)]);
    }
    markNodeDegraded(this.cluster, node.id, false);
    this.resolveAlert(`mcc-drain-error-${node.id}`, at, events);
    const mco = this.operators.find((o) => o.state.id === "machine-config");
    if (mco && mco.state.message?.includes("DegradedPool")) {
      mco.state.message = undefined;
    }

    tracker.phase = "updating";
    tracker.phaseRemaining = this.timings.writeOsSeconds;
    node.activity = "Writing RHCOS";
    const prev = setNodeLifecycleState(this.cluster, node, "updating");
    events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "updating" });
    events.push({ type: "group-updated", at, groupId: node.groupId });
  }

  private checkControlPlaneCompletion(at: number, events: SimEvent[]): void {
    if (this.clusterVersionCompletedReported) return;
    const masterGroup = this.cluster.groups.find((g) => g.id === "master");
    if (!masterGroup) return;
    const allMastersDone = masterGroup.nodeIds.every((id) => {
      const n = this.cluster.nodes.find((x) => x.id === id);
      return n?.version === this.toVersion && n.lifecycle === "ready";
    });
    if (!allMastersDone) return;

    this.clusterVersionCompletedReported = true;
    const mco = this.operators.find((o) => o.state.id === "machine-config");
    if (mco && !mco.doneForTarget) {
      mco.doneForTarget = true;
      mco.state.version = this.toVersion;
      mco.state.progressing = false;
      events.push({
        type: "component-updated",
        at,
        componentId: mco.state.id,
        version: this.toVersion,
      });
    }
    this.clusterVersion = this.toVersion;

    const remainingWorkers = this.cluster.nodes.filter(
      (n) => n.role === "worker" && n.version !== this.toVersion,
    ).length;
    if (remainingWorkers > 0) {
      this.setCaption(
        OPENSHIFT_CAPTIONS.clusterVersionCompletedWorkersContinue(this.toVersion, remainingWorkers),
        at,
        events,
      );
    }
  }

  // -------------------------------------------------------------------------
  // Phase 3 & 4: OpenShift Virtualization 4.21.z -> 4.22.9 + Workload Update
  // -------------------------------------------------------------------------

  private enterCnvUpgradeStage(at: number, events: SimEvent[]): void {
    this.stage = "cnv-upgrade";
    this.stageRemaining = OPENSHIFT_VIRT_CONFIG.timings.cnvOperatorUpdateSeconds;
    this.setPhase("cnv-upgrade", at, events);
    this.cnvComponent.progressing = true;
    this.cnvComponent.message = `Updating CSV ${this.cnvFromVersion} → ${this.cnvToVersion}`;
    this.logCommand("oc get csv -n openshift-cnv");
    this.logOutput([
      `# OpenShift ${this.toVersion} complete; OLM offered OpenShift Virtualization ${this.cnvToVersion} (Automatic approval)`,
    ]);
    this.setCaption(VIRT_CAPTIONS.cnvUpgradeStart(this.cnvFromVersion, this.cnvToVersion), at, events);
  }

  private stepCnvUpgrade(dt: number, at: number, events: SimEvent[]): void {
    this.stageRemaining -= dt;
    if (this.stageRemaining > 1e-6) return;

    this.cnvComponent.version = this.cnvToVersion;
    this.cnvComponent.progressing = false;
    this.cnvComponent.available = true;
    this.cnvComponent.message = `CSV Succeeded (${this.cnvToVersion})`;
    events.push({
      type: "component-updated",
      at,
      componentId: this.cnvComponent.id,
      version: this.cnvToVersion,
    });

    this.logCommand("oc get csv -n openshift-cnv");
    this.logOutput([`# OpenShift Virtualization ${this.cnvToVersion} CSV PHASE: Succeeded`]);

    // Mark every running VM as having an outdated virt-launcher image.
    let outdatedCount = 0;
    let nonMigratableCount = 0;
    for (const w of this.vmWorkloads()) {
      const pod = this.cluster.pods.find((p) => p.workloadId === w.id && p.phase === "running");
      if (w.vm && pod) {
        w.vm.launcherOutdated = true;
        outdatedCount++;
        if (!w.vm.liveMigratable) nonMigratableCount++;
      }
    }

    this.stage = "workload-update";
    this.workloadUpdaterElapsed = OPENSHIFT_VIRT_CONFIG.timings.workloadUpdaterIntervalSeconds;
    this.setPhase("workload-update", at, events);
    this.setCaption(
      VIRT_CAPTIONS.workloadUpdateWaveStart(outdatedCount, nonMigratableCount),
      at,
      events,
    );
  }

  private stepWorkloadUpdate(dt: number, at: number, events: SimEvent[]): void {
    this.workloadUpdaterElapsed += dt;
    if (
      this.workloadUpdaterElapsed >=
      OPENSHIFT_VIRT_CONFIG.timings.workloadUpdaterIntervalSeconds - 1e-6
    ) {
      this.workloadUpdaterElapsed = 0;
      this.runWorkloadUpdatePass(at, events);
    }

    const migratableOutdated = this.vmWorkloads().filter(
      (w) =>
        w.vm?.launcherOutdated &&
        w.vm.liveMigratable &&
        this.cluster.pods.some((p) => p.workloadId === w.id && p.phase === "running"),
    );
    const evictableOutdated =
      this.workloadUpdateMethods.includes("Evict")
        ? this.vmWorkloads().filter(
            (w) =>
              w.vm?.launcherOutdated &&
              !w.vm.liveMigratable &&
              this.cluster.pods.some((p) => p.workloadId === w.id && p.phase === "running"),
          )
        : [];
    const activeMigrations = this.migrationCtrl.countAllActive();
    const anyVmBooting = this.cluster.pods.some(
      (p) => this.isVmWorkload(p.workloadId) && (p.phase === "terminating" || p.phase === "starting"),
    );

    if (
      migratableOutdated.length === 0 &&
      evictableOutdated.length === 0 &&
      activeMigrations === 0 &&
      !anyVmBooting
    ) {
      const remainingOutdated = this.vmWorkloads().filter((w) => w.vm?.launcherOutdated);
      if (this.scenarioId === "outdated-launcher" && remainingOutdated.length > 0 && !this.scenario6Prompted) {
        this.stage = "outdated-wait-24h";
        this.outdatedElapsedAfterCnv = 0;
        this.setPhase("outdated-24h", at, events);
        this.setCaption(
          {
            title: "Migratable VMs updated — 2 non-migratable VMs left behind",
            body:
              `The 12 live-migratable VMs finished their workload-update migrations, while legacy-erp-db (RWO) and ml-gpu-01 (GPU) ` +
              `were not disrupted and remain on the old virt-launcher. Fast-forwarding 24 hours overnight...`,
          },
          at,
          events,
        );
        return;
      }

      this.enterVerifyStage(at, events);
    }
  }

  private runWorkloadUpdatePass(at: number, events: SimEvent[]): void {
    const activeCount = this.migrationCtrl.countAllActive();
    let slots = Math.max(0, this.migrationConfig.parallelMigrationsPerCluster - activeCount);

    for (const w of this.vmWorkloads()) {
      if (!w.vm?.launcherOutdated) continue;
      const pod = this.cluster.pods.find((p) => p.workloadId === w.id && p.phase === "running");
      if (!pod || !pod.nodeId) continue;

      if (w.vm.liveMigratable && this.workloadUpdateMethods.includes("LiveMigrate")) {
        if (slots <= 0) break;
        if (this.migrationCtrl.getActiveForWorkload(w.id)) continue;
        if (
          this.migrationCtrl.countOutboundInFlight(pod.nodeId) >=
          this.migrationConfig.parallelOutboundMigrationsPerNode
        ) {
          continue;
        }
        const vmim = this.migrationCtrl.createMigration({
          workload: w,
          podId: pod.id,
          sourceNodeId: pod.nodeId,
          trigger: "workload-update",
          at,
          config: this.migrationConfig,
          cluster: this.cluster,
        });
        this.logOutput([
          `# VMI Event: Created Migration ${vmim.name} for automated workload update (${w.name})`,
        ]);
        slots--;
      } else if (!w.vm.liveMigratable && this.workloadUpdateMethods.includes("Evict")) {
        // Evict method shuts down non-migratable outdated VMI; runStrategy: Always starts an updated pod.
        this.evictOutdatedVmForRefresh(w, pod, at, events, true);
      }
    }
  }

  private evictOutdatedVmForRefresh(
    w: WorkloadState,
    pod: CoreCluster["pods"][number],
    at: number,
    events: SimEvent[],
    logWorkloadUpdaterComment = false,
  ): void {
    if (!w.vm || !pod.nodeId) return;
    const fromNodeId = pod.nodeId;
    const ns = namespaceForWorkload(w.id);
    const launcher = this.vmLauncherPodNames.get(w.id) ?? virtLauncherPodName(w.name, "00001");
    pod.phase = "terminating";
    pod.remainingSeconds = this.timings.terminatingSeconds;
    pod.originNodeId = fromNodeId;
    w.vm.status = "Stopped";
    w.vm.launcherOutdated = false;
    this.vmLauncherPodNames.set(w.id, virtLauncherPodName(w.name, generateVmimSuffix(this.rng)));
    if (logWorkloadUpdaterComment) {
      this.logOutput([
        `# Workload updater (Evict): terminated outdated pod ${ns}/${launcher}; new VMI starting on updated virt-launcher`,
      ]);
    }
    events.push({ type: "pod-evicted", at, podId: pod.id, fromNodeId });
    recomputeWorkloadAvailability(this.cluster);
  }

  // -------------------------------------------------------------------------
  // Scenario 6: 24h OutdatedVirtualMachineInstanceWorkloads alert & decision
  // -------------------------------------------------------------------------

  private stepOutdatedWait24h(dt: number, at: number, events: SimEvent[]): void {
    this.outdatedElapsedAfterCnv += dt;
    // Brief visual pause (30 sim-seconds) on the caption, then fast-forward overnight to the exact 24h mark.
    if (this.outdatedElapsedAfterCnv < 30 - 1e-6) {
      return;
    }
    if (this.outdatedElapsedAfterCnv < OPENSHIFT_VIRT_CONFIG.timings.outdatedAlertSeconds - 1e-6) {
      const jump = OPENSHIFT_VIRT_CONFIG.timings.outdatedAlertSeconds - this.outdatedElapsedAfterCnv;
      this.clock.advance(jump);
      this.outdatedElapsedAfterCnv = OPENSHIFT_VIRT_CONFIG.timings.outdatedAlertSeconds;
      this.availability.record(jump, this.cluster.workloads);
    }

    const nowAt24h = this.clock.now;
    const outdated = this.vmWorkloads().filter((w) => w.vm?.launcherOutdated);
    if (outdated.length === 0) {
      this.resolveAlert("outdated-vmi-workloads", nowAt24h, events);
      this.enterVerifyStage(nowAt24h, events);
      return;
    }

    if (!this.scenario6Prompted) {
      this.scenario6Prompted = true;
      this.fireAlert(
        {
          id: "outdated-vmi-workloads",
          name: "OutdatedVirtualMachineInstanceWorkloads",
          severity: "warning",
          message: formatOutdatedWorkloadsSummary(),
          firedAtSimSeconds: nowAt24h,
        },
        events,
      );

      this.logCommand(OUTDATED_VMI_LIST_CMD);
      this.logOutput([
        `# Outdated VMIs (label kubevirt.io/outdatedLauncherImage): ${outdated.map((w) => `${namespaceForWorkload(w.id)}/${w.name}`).join(", ")}`,
      ]);
      this.logCommand(OUTDATED_VMI_COUNT_CMD);
      this.logOutput([`${outdated.length}`]);

      this.setCaption(
        VIRT_CAPTIONS.outdatedAlertFired(outdated.map((w) => w.name)),
        nowAt24h,
        events,
      );

      this.openDecision(
        {
          id: "resolve-outdated-launchers",
          prompt:
            "OutdatedVirtualMachineInstanceWorkloads fired 24 hours after the OpenShift Virtualization 4.22.9 update. legacy-erp-db (RWO) and ml-gpu-01 (GPU) still run old virt-launcher pods. How do you update them?",
          style: "choice",
          options: [
            {
              id: "virtctl-stop-non-migratable",
              label:
                "virtctl stop --namespace databases legacy-erp-db && virtctl stop --namespace apps ml-gpu-01",
              detail:
                "With runStrategy: Always, each non-migratable VM immediately spins up in an updated 4.22.9 virt-launcher pod during a maintenance window.",
            },
            {
              id: "add-evict-method",
              label:
                `Add Evict to workloadUpdateMethods ([LiveMigrate, Evict], batchEvictionSize: 10, batchEvictionInterval: "1m0s") via ${HCO_EDIT_CMD}`,
              detail:
                "Automatically evicts non-migratable outdated VMIs so they recreate on the updated virt-launcher (causes planned shutdown/restart).",
            },
            {
              id: "stop-migratable-vm",
              label: "virtctl stop --namespace apps erp-app-01 to manually refresh a migratable VM",
              detail: "Stop a live-migratable VM directly instead of letting live migration handle it.",
            },
            {
              id: "ignore-outdated",
              label: "Leave legacy-erp-db and ml-gpu-01 on the old virt-launcher permanently",
              detail: "Skip updating non-migratable VMIs to avoid a maintenance window.",
            },
          ],
        },
        (choice, now, ev) => {
          if (choice === "stop-migratable-vm") {
            this.recordMistake(
              "resolve-outdated-launchers",
              "Manually stopped a live-migratable VM (erp-app-01) — docs warn this is destructive and not recommended.",
            );
            this.unplannedVmDowntimePenalty += 10;
            this.logCommand("virtctl stop --namespace apps erp-app-01");
            this.logOutput(
              [
                "# Warning: Manually stopping a live-migratable VM is destructive and not recommended (and erp-app-01 was already updated via LiveMigrate!).",
              ],
              "error",
            );
            const erpPod = this.cluster.pods.find((p) => p.workloadId === "erp-app-01");
            const erpW = this.cluster.workloads.find((w) => w.id === "erp-app-01");
            if (erpPod && erpW) {
              this.evictOutdatedVmForRefresh(erpW, erpPod, now, ev);
            }
            return false;
          }

          if (choice === "ignore-outdated") {
            this.recordMistake(
              "resolve-outdated-launchers",
              "Ignored OutdatedVirtualMachineInstanceWorkloads — outdated VMIs will not receive virt-launcher security fixes.",
            );
            this.logOutput(
              [
                "# Warning: Outdated VMIs will not receive the security fixes associated with the virt-launcher pod update.",
              ],
              "warning",
            );
            return false;
          }

          if (choice === "virtctl-stop-non-migratable") {
            this.logCommand("virtctl stop --namespace databases legacy-erp-db");
            this.logOutput([
              "# With runStrategy: Always, a new VMI spins up immediately in an updated virt-launcher pod",
            ]);
            this.logCommand("virtctl stop --namespace apps ml-gpu-01");
            this.logOutput([
              "# With runStrategy: Always, a new VMI spins up immediately in an updated virt-launcher pod",
            ]);
            for (const w of outdated) {
              const pod = this.cluster.pods.find((p) => p.workloadId === w.id);
              if (pod) this.evictOutdatedVmForRefresh(w, pod, now, ev);
            }
            this.resolveAlert("outdated-vmi-workloads", now, ev);
            this.decisionLog.push({
              title: "Decision: Refreshed Non-Migratable VMs via virtctl stop",
              body:
                "Stopped legacy-erp-db and ml-gpu-01 in a planned window; with runStrategy: Always, both started immediately in updated 4.22.9 virt-launcher pods and cleared OutdatedVirtualMachineInstanceWorkloads.",
            });
            this.stage = "workload-update";
            return true;
          }

          if (choice === "add-evict-method") {
            this.logCommand(HCO_EDIT_CMD);
            this.logOutput([
              '# Updated spec.workloadUpdateStrategy.workloadUpdateMethods: [LiveMigrate, Evict] (batchEvictionSize: 10, batchEvictionInterval: "1m0s")',
            ]);
            this.workloadUpdateMethods = ["LiveMigrate", "Evict"];
            this.workloadUpdaterElapsed =
              OPENSHIFT_VIRT_CONFIG.timings.workloadUpdaterIntervalSeconds;
            this.resolveAlert("outdated-vmi-workloads", now, ev);
            this.decisionLog.push({
              title: "Decision: Enabled Evict Workload Update Method",
              body:
                "Added Evict to spec.workloadUpdateStrategy.workloadUpdateMethods (batches of 10 every 1m0s) so KubeVirt automatically evicted and recreated the 2 non-migratable outdated VMIs.",
            });
            this.stage = "workload-update";
            return true;
          }
          return false;
        },
        nowAt24h,
        events,
      );
    }
    void at;
  }

  // -------------------------------------------------------------------------
  // Phase 5: Verify & Complete
  // -------------------------------------------------------------------------

  private enterVerifyStage(at: number, events: SimEvent[]): void {
    this.stage = "verify";
    this.stageRemaining = 15;
    this.setPhase("verify", at, events);

    // Bring back any VMs stopped during Scenario 4 memory relief once all 6 workers are Ready.
    if (this.stoppedForMaintenanceVms.size > 0) {
      const toResume = [...this.stoppedForMaintenanceVms];
      for (const vmId of toResume) {
        this.startStoppedVm(vmId, undefined, at, events);
      }
    }

    const outdated = this.vmWorkloads().filter((w) => w.vm?.launcherOutdated);
    this.logCommand("oc get clusterversion");
    this.logOutput([`# ClusterVersion ${this.toVersion} (Completed)`]);
    this.logCommand("oc get csv -n openshift-cnv");
    this.logOutput([`# OpenShift Virtualization ${this.cnvToVersion} PHASE: Succeeded`]);
    this.logCommand(OUTDATED_VMI_LIST_CMD);
    this.logOutput(
      outdated.length === 0
        ? ["# No outdated VMIs found"]
        : [
            `# ${outdated.length} non-migratable VMI(s) remain outdated: ${outdated.map((w) => w.name).join(", ")}`,
          ],
    );
    this.logCommand("oc get vmim -A");
    this.logOutput(formatOcGetVmimAllNamespaces(this.migrationCtrl.snapshotMigrations()));

    this.setCaption(
      VIRT_CAPTIONS.verifyComplete(this.toVersion, this.cnvToVersion, outdated.length),
      at,
      events,
    );
  }

  private stepVerify(dt: number, at: number, events: SimEvent[]): void {
    this.stageRemaining -= dt;
    const anyBooting = this.cluster.pods.some(
      (p) => p.phase === "starting" || p.phase === "terminating",
    );
    if (this.stageRemaining <= 1e-6 && !anyBooting) {
      this.finished = true;
      this.stalled = false;
      this.stage = "finished";
      events.push({ type: "finished", at, success: true });
    }
  }

  // -------------------------------------------------------------------------
  // Migration failure hooks (Scenarios 4 & 5)
  // -------------------------------------------------------------------------

  private handleMigrationFailed(
    m: InternalMigration,
    at: number,
    events: SimEvent[],
  ): void {
    this.logOutput(
      [`# ${m.name} (${m.workloadId}): ${m.failureReason ?? "source node reported migration failed"}`],
      "error",
    );

    // Scenario 4: 5-minute Unschedulable failure on packed workers with maxUnavailable: 2.
    if (
      this.scenarioId === "no-room-to-land" &&
      !this.scenario4Prompted &&
      m.failureReason?.includes("unschedulable pod")
    ) {
      this.scenario4Prompted = true;
      this.setCaption(
        VIRT_CAPTIONS.unschedulableMigrationFailed(m.workloadId, m.targetPodName),
        at,
        events,
      );
      this.openScenario4Decision(at, events);
      return;
    }

    // Scenario 5: sql-01 hits completionTimeout (69 * 150 = 10350 s) and aborts.
    if (
      this.scenarioId === "busy-vm-non-converging" &&
      m.workloadId === "sql-01" &&
      !this.scenario5Prompted &&
      m.failureReason?.includes("is not completed after")
    ) {
      this.scenario5Prompted = true;
      const expectedTimeout = computeCompletionTimeoutSeconds(
        64,
        this.migrationConfig.completionTimeoutPerGiB,
      );
      this.setCaption(
        VIRT_CAPTIONS.busyVmAbortedCompletion("sql-01", expectedTimeout),
        at,
        events,
      );
      this.openScenario5Decision(at, events);
    }
  }

  private openScenario2MidDrainDecision(
    node: NodeState,
    blockerName: string,
    at: number,
    events: SimEvent[],
  ): void {
    this.openDecision(
      {
        id: "resolve-rwo-drain",
        prompt:
          `${node.name} drain exceeded 1 hour (MCCDrainError) because ${blockerName} has a ReadWriteOnce disk and evictionStrategy: LiveMigrate. How do you unblock the upgrade?`,
        style: "choice",
        options: [
          {
            id: "stop-window",
            label: `virtctl stop --namespace databases ${blockerName} (planned maintenance window)`,
            detail:
              "Cleanly shuts down the non-migratable VM (counted downtime), unblocks worker-0 immediately, and restarts it once worker-0 returns.",
          },
          {
            id: "patch-strategy-restart",
            label: `Patch evictionStrategy to LiveMigrateIfPossible and virtctl restart ${blockerName} -n databases`,
            detail:
              "Applies the new strategy via a planned restart so drains evict instead of stalling.",
          },
          {
            id: "migrate-storage-rwx",
            label: "Migrate the PVC from ReadWriteOnce to ReadWriteMany storage mid-drain",
            detail:
              "Good long-term fix for future upgrades, but migrating a 32 GiB database disk mid-upgrade is too slow while worker-0 is Degraded.",
          },
          {
            id: "force-delete-launcher",
            label: "oc delete pod --force --grace-period=0 on the virt-launcher pod",
            detail:
              "Hard-kills the VM guest without graceful shutdown, risking filesystem corruption.",
          },
        ],
      },
      (choice, now, ev) => {
        const tracker = this.nodeTrackers.get(node.id);
        if (choice === "migrate-storage-rwx") {
          this.recordMistake(
            "resolve-rwo-drain",
            "Tried to migrate legacy-erp-db storage from RWO to RWX mid-drain — right long-term fix, but too slow while an upgrade drain is blocked.",
          );
          this.logOutput(
            [
              "# Storage migration from RWO to RWX is the right long-term fix before an upgrade, not while a worker drain is already Degraded.",
            ],
            "warning",
          );
          return false;
        }

        if (choice === "stop-window") {
          this.stopVmForMaintenance("legacy-erp-db", node.id, now, ev, true);
          this.decisionLog.push({
            title: "Decision: Unblocked Drain via virtctl stop",
            body:
              "Shut down legacy-erp-db cleanly in an agreed window, unblocking worker-0 immediately; best immediate remediation once mid-drain.",
          });
        } else if (choice === "patch-strategy-restart") {
          this.switchVmEvictionStrategyAndRestart("legacy-erp-db", "LiveMigrateIfPossible", now, ev);
          this.decisionLog.push({
            title: "Decision: Patched evictionStrategy to LiveMigrateIfPossible + virtctl restart",
            body:
              "Switched legacy-erp-db to LiveMigrateIfPossible and restarted it so eviction proceeded without stalling future worker drains.",
          });
        } else if (choice === "force-delete-launcher") {
          this.recordMistake(
            "resolve-rwo-drain",
            "Force-deleted virt-launcher pod for legacy-erp-db (--force --grace-period=0), causing an unclean guest crash and risking data corruption.",
          );
          this.unplannedVmDowntimePenalty += 20;
          const pod = this.cluster.pods.find((p) => p.workloadId === "legacy-erp-db");
          const w = this.cluster.workloads.find((x) => x.id === "legacy-erp-db");
          if (pod && w?.vm) {
            this.logCommand(
              `oc delete pod ${this.vmLauncherPodNames.get(w.id)} -n databases --force --grace-period=0`,
            );
            this.logOutput(
              [
                "# WARNING: Force-deleting a virt-launcher pod hard-crashes the guest OS and risks database corruption!",
              ],
              "error",
            );
            pod.phase = "terminating";
            pod.remainingSeconds = 2;
            w.vm.status = "Stopped";
            w.vm.evictionStrategy = "None";
            recomputeWorkloadAvailability(this.cluster);
          }
          this.decisionLog.push({
            title: "Decision: Force-Deleted virt-launcher (Big Mistake)",
            body:
              "Force-deleting a virt-launcher pod crashes the guest OS without flushing disk buffers. Always use virtctl stop or a planned evictionStrategy change + virtctl restart.",
          });
        }

        if (tracker) {
          tracker.drainInBackoff = false;
          tracker.drainRetryPollElapsed =
            OPENSHIFT_VIRT_CONFIG.timings.evacuationCheckIntervalSeconds;
        }
        return true;
      },
      at,
      events,
    );
  }

  private openScenario4Decision(at: number, events: SimEvent[]): void {
    const spare = this.computeSpareMemoryStats();
    this.logOutput([formatSpareMemoryFormulaNote(spare)], "warning");

    this.openDecision(
      {
        id: "resolve-no-room-to-land",
        prompt:
          "Workers are packed and worker MCP maxUnavailable is 2. Big VMs fail after 5 min Unschedulable ('unschedulable pod ... timeout period exceeded'). How do you restore migration headroom?",
        style: "choice",
        options: [
          {
            id: "fix-both-maxunavail-and-free-ram",
            label:
              "Set worker maxUnavailable back to 1 AND free RAM (stop ci-runner-01..04, scale down reports-batch)",
            detail:
              "Recommended: halves required spare memory in the formula AND opens >64 GiB contiguous free RAM on remaining workers.",
          },
          {
            id: "only-maxunavail-1",
            label: "Only set worker maxUnavailable back to 1 (do not stop any workloads)",
            detail:
              "Halves parallel drains, but check whether remaining workers actually have 64 GiB contiguous RAM for sql-01.",
          },
          {
            id: "only-free-ram",
            label: "Only stop ci-runner-01..04 while keeping maxUnavailable: 2",
            detail:
              "Frees memory, but keeping maxUnavailable: 2 still doubles the spare memory required by the formula.",
          },
          {
            id: "wait-retrying",
            label: "Wait and let virt-controller keep retrying every 5 minutes",
            detail: "Do nothing while migrations repeatedly hit the 5-minute Unschedulable timeout.",
          },
        ],
      },
      (choice, now, ev) => {
        if (choice === "wait-retrying") {
          this.recordMistake(
            "resolve-no-room-to-land",
            "Left maxUnavailable: 2 on packed workers — migrations repeat 5-minute Unschedulable timeouts indefinitely until MCCDrainError.",
          );
          this.logOutput(
            [
              "# virt-controller retries indefinitely; without freeing memory or lowering maxUnavailable, drains remain stalled.",
            ],
            "warning",
          );
          return false;
        }

        if (choice === "fix-both-maxunavail-and-free-ram") {
          this.applyScenario4MaxUnavailable1(now, ev);
          this.applyScenario4FreeMemory(now, ev);
          const updatedSpare = this.computeSpareMemoryStats();
          this.logOutput([formatSpareMemoryFormulaNote(updatedSpare)]);
          this.decisionLog.push({
            title: "Decision: Lowered maxUnavailable to 1 & Freed Memory Headroom",
            body:
              "Restored worker maxUnavailable: 1 and stopped non-critical ci-runner VMs + scaled down reports-batch so the spare-memory formula passed and big VMs migrated immediately.",
          });
          this.setCaption(
            {
              title: "Headroom restored — live migrations proceeding",
              body:
                "With maxUnavailable: 1 and non-critical workloads freed, remaining workers have >64 GiB free RAM so sql-01 and win-fileserver-01 migrate cleanly.",
            },
            now,
            ev,
          );
          return true;
        }

        if (choice === "only-maxunavail-1") {
          this.applyScenario4MaxUnavailable1(now, ev);
          if (!this.scenario4MemoryFreed) {
            this.logOutput(
              [
                "# maxUnavailable is now 1, but workers are still packed (~24–32 GiB free per worker) — not enough contiguous RAM for 64 GiB sql-01! Free memory as well.",
              ],
              "warning",
            );
            return false;
          }
          return true;
        }

        if (choice === "only-free-ram") {
          this.applyScenario4FreeMemory(now, ev);
          if (!this.scenario4MaxUnavailFixed) {
            this.recordMistake(
              "resolve-no-room-to-land",
              "Kept worker maxUnavailable: 2 on packed workers — raising maxUnavailable doubles required spare memory.",
            );
            this.logOutput(
              [
                "# Freed RAM, but keeping maxUnavailable: 2 doubles required spare memory — also set maxUnavailable back to 1.",
              ],
              "warning",
            );
            return false;
          }
          return true;
        }

        return false;
      },
      at,
      events,
    );
  }

  private applyScenario4MaxUnavailable1(at: number, events: SimEvent[]): void {
    if (this.scenario4MaxUnavailFixed) return;
    this.scenario4MaxUnavailFixed = true;
    const workerPool = this.cluster.groups.find((g) => g.id === "worker");
    if (workerPool) {
      workerPool.maxUnavailable = 1;
      events.push({ type: "group-updated", at, groupId: "worker" });
    }
    this.logCommand(`oc patch mcp worker --type=merge -p '{"spec":{"maxUnavailable":1}}'`);
    this.logOutput(["# MachineConfigPool worker maxUnavailable set back to 1"]);

    // Uncordon worker-1 back to ready if both worker-0 and worker-1 were draining so worker-0 drains first!
    const w1 = this.cluster.nodes.find((n) => n.id === "worker-1");
    const t1 = this.nodeTrackers.get("worker-1");
    if (w1 && t1 && w1.lifecycle === "draining") {
      // Cancel pending/unschedulable migrations out of worker-1 so worker-1 can serve as landing room while worker-0 drains first.
      for (const m of [...this.migrationCtrl.migrations]) {
        if (m.sourceNodeId === "worker-1" && m.phase !== "Succeeded" && m.phase !== "Failed") {
          this.migrationCtrl.cancelMigration(m.workloadId, at, this.cluster);
        }
      }
      t1.phase = "idle";
      this.cluster.preferNoScheduleNodeIds.delete("worker-1");
      const prev = setNodeLifecycleState(this.cluster, w1, "ready");
      events.push({ type: "node-lifecycle", at, nodeId: "worker-1", from: prev, to: "ready" });
      events.push({ type: "group-updated", at, groupId: "worker" });
    }
  }

  private applyScenario4FreeMemory(at: number, events: SimEvent[]): void {
    if (this.scenario4MemoryFreed) return;
    this.scenario4MemoryFreed = true;
    for (const ciId of ["ci-runner-01", "ci-runner-02", "ci-runner-03", "ci-runner-04"]) {
      this.stopVmForMaintenance(ciId, undefined, at, events, false);
    }
    scaleWorkload("reports-batch", 2, at, this.cluster, this.timings, events, this.rng);
    this.logOutput([
      "# Stopped non-critical ci-runner-01..04 and scaled reports-batch 6 → 2, freeing 192 GiB across workers",
    ]);
  }

  private openScenario5Decision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "resolve-busy-vm",
        prompt:
          "sql-01 (64 GiB, high dirty-page rate) aborted after 10350 s ('Live migration is not completed after 10350 seconds and has been aborted'). How do you resolve it?",
        style: "choice",
        options: [
          {
            id: "migration-policy-postcopy",
            label:
              "Create a MigrationPolicy (migrations.kubevirt.io/v1alpha1) for sql-01 with allowPostCopy: true",
            detail:
              "Switches sql-01 to the target after pre-copy timeout. Note: docs warn allowPostCopy should not be used for critical data or with unstable networks.",
          },
          {
            id: "maintenance-window-stop",
            label: "Schedule a short maintenance window: virtctl stop --namespace databases sql-01",
            detail:
              "Safest choice when post-copy risk is unacceptable for a critical database (brief planned downtime).",
          },
          {
            id: "set-bandwidth-limit",
            label:
              "Set bandwidthPerMigration (e.g. 2048Mi) in spec.liveMigrationConfig to protect other migrations",
            detail:
              "Prevents sql-01 from starving peer migrations on the node, but does not make a high-dirty-rate VM converge on its own.",
          },
          {
            id: "raise-parallel-migrations",
            label: "Raise parallelMigrationsPerCluster from 5 to 10",
            detail: "Try running more migrations simultaneously for heavy workloads.",
          },
        ],
      },
      (choice, now, ev) => {
        if (choice === "raise-parallel-migrations") {
          this.recordMistake(
            "resolve-busy-vm",
            "Raised parallelMigrationsPerCluster for a heavy workload — docs state keeping parallelMigrationsPerCluster low is better for heavy workloads.",
          );
          this.logOutput(
            [
              "# Wrong: Keeping parallelMigrationsPerCluster low is better when migrating heavy workloads.",
            ],
            "error",
          );
          return false;
        }

        if (choice === "set-bandwidth-limit") {
          this.migrationConfig.bandwidthLimitActive = true;
          this.logCommand(HCO_EDIT_CMD);
          this.logOutput([
            "# Set bandwidthPerMigration: 2048Mi — protects other concurrent migrations' network bandwidth, but sql-01 still dirties memory too fast to converge. Also pick post-copy or a maintenance window.",
          ]);
          this.decisionLog.push({
            title: "Decision: Set bandwidthPerMigration (Partial Credit)",
            body:
              "Setting bandwidthPerMigration prevents a busy VM from saturating the node's network and starving peer migrations, but does not make a high-dirty-rate VM converge by itself.",
          });
          return false;
        }

        if (choice === "migration-policy-postcopy") {
          this.migrationCtrl.postCopyWorkloadIds.add("sql-01");
          this.logCommand("oc apply -f sql-01-postcopy-migrationpolicy.yaml");
          this.logOutput([
            "# MigrationPolicy (migrations.kubevirt.io/v1alpha1) matched sql-01 with allowPostCopy: true",
            "# Caution (docs): allowPostCopy should not be used for critical data, or with unstable networks.",
          ]);
          this.decisionLog.push({
            title: "Decision: Applied MigrationPolicy (allowPostCopy: true)",
            body:
              "Enabled post-copy specifically for sql-01 via MigrationPolicy (migrations.kubevirt.io/v1alpha1) so the migration switched over cleanly. Remember Red Hat's warning: avoid post-copy on critical data or unstable networks.",
          });
          this.setCaption(
            {
              title: "MigrationPolicy applied: allowPostCopy: true for sql-01",
              body:
                "sql-01 now switches over to the target node via post-copy and completes. " +
                "Caution: Red Hat docs warn allowPostCopy should not be used for critical data or with unstable networks.",
            },
            now,
            ev,
          );
          return true;
        }

        if (choice === "maintenance-window-stop") {
          const sqlPod = this.cluster.pods.find((p) => p.workloadId === "sql-01");
          // During the agreed maintenance window, heavy write traffic is quiesced so post-CNV workload update converges cleanly.
          this.migrationCtrl.nonConvergingWorkloadIds.delete("sql-01");
          this.stopVmForMaintenance("sql-01", sqlPod?.nodeId ?? "worker-0", now, ev, true);
          this.decisionLog.push({
            title: "Decision: Planned Maintenance Window for sql-01",
            body:
              "Stopped sql-01 cleanly via virtctl stop in an agreed window — the safest choice for critical database data when post-copy risk is unacceptable.",
          });
          this.setCaption(
            {
              title: "Maintenance window: sql-01 stopped cleanly",
              body:
                "worker-0 finishes draining immediately without post-copy risk, and sql-01 boots back up once worker-0 returns.",
            },
            now,
            ev,
          );
          return true;
        }

        return false;
      },
      at,
      events,
    );
  }

  // -------------------------------------------------------------------------
  // Scenario 7: Hands-on node maintenance on worker-2 (command picker)
  // -------------------------------------------------------------------------

  private stepMaintenance(dt: number, at: number, events: SimEvent[]): void {
    const worker2 = this.cluster.nodes.find((n) => n.id === "worker-2")!;

    if (this.maintenanceStep === 0) {
      this.maintenanceTimer -= dt;
      if (this.maintenanceTimer > 1e-6) return;

      const execPreMigrateSql = (now: number, ev: SimEvent[]): void => {
        this.logCommand("virtctl migrate sql-01");
        this.logOutput([formatVirtctlMigrateScheduled("sql-01")]);
        const pod = this.cluster.pods.find((p) => p.workloadId === "sql-01");
        const w = this.cluster.workloads.find((x) => x.id === "sql-01");
        if (pod && pod.nodeId && w) {
          this.migrationCtrl.createMigration({
            workload: w,
            podId: pod.id,
            sourceNodeId: pod.nodeId,
            trigger: "manual",
            at: now,
            config: this.migrationConfig,
            cluster: this.cluster,
          });
        }
        this.setCaption(
          {
            title: "Pre-migrating sql-01 off worker-2 with virtctl migrate",
            body:
              "virtctl migrate sql-01 created a kubevirt-migrate-vm-* VirtualMachineInstanceMigration. " +
              "Watch its phases in Migrations (Pending → Scheduling → Scheduled → PreparingTarget → TargetReady → Running → Succeeded).",
          },
          now,
          ev,
        );
        this.maintenanceStep = 1;
      };

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s7-migrate-sql",
            prompt: "Step 1: Live-migrate the 64 GiB database VM sql-01 off worker-2 ahead of draining:",
            style: "command",
            shellPrompt: VIRT_SHELL_PROMPT,
            options: [
              { id: "cmd-migrate-sql", label: "virtctl migrate sql-01" },
              {
                id: "cmd-stop-sql",
                label: "virtctl stop --namespace databases sql-01",
                detail: "Shut down a live-migratable VM instead of migrating it",
              },
              {
                id: "cmd-delete-pod",
                label: `oc delete pod ${this.vmLauncherPodNames.get("sql-01") ?? "virt-launcher-sql-01-00001"} -n databases`,
                detail: "Delete the virt-launcher pod directly",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice === "cmd-migrate-sql") {
              execPreMigrateSql(now, ev);
              this.decisionLog.push({
                title: "Maintenance Step 1: Pre-migrated sql-01",
                body: "Used 'virtctl migrate sql-01' to live-migrate the large database VM off worker-2 with zero downtime.",
              });
              return true;
            }
            this.recordMistake(
              "s7-migrate-sql",
              "Chose destructive stop/delete instead of 'virtctl migrate sql-01' on a live-migratable VM.",
            );
            this.logOutput(
              ["# Manually stopping or deleting a live-migratable VM is destructive — use 'virtctl migrate sql-01'."],
              "warning",
            );
            return false;
          },
          at,
          events,
        );
      } else {
        execPreMigrateSql(at, events);
      }
      return;
    }

    if (this.maintenanceStep === 1) {
      // Wait for sql-01 manual migration to finish.
      if (this.migrationCtrl.getActiveForWorkload("sql-01")) return;
      this.logCommand("oc get vmim -A");
      this.logOutput(formatOcGetVmimAllNamespaces(this.migrationCtrl.snapshotMigrations()));

      const execTryLegacyAndCancelDemo = (now: number, ev: SimEvent[]): void => {
        // Show what happens when migrating a non-migratable RWO VM.
        this.logCommand("virtctl migrate legacy-erp-db");
        const legacy = this.cluster.workloads.find((w) => w.id === "legacy-erp-db");
        this.logOutput(
          [
            formatVirtctlCannotMigrate(
              legacy?.vm?.notMigratableReason ?? "DisksNotLiveMigratable",
              legacy?.vm?.notMigratableMessage ?? NOT_MIGRATABLE_MESSAGES.disksRwo("legacy-erp-db-data"),
            ),
          ],
          "error",
        );

        // Start migrating erp-app-02 so the learner can practice virtctl migrate-cancel!
        this.logCommand("virtctl migrate erp-app-02");
        this.logOutput([formatVirtctlMigrateScheduled("erp-app-02")]);
        const erpPod = this.cluster.pods.find((p) => p.workloadId === "erp-app-02");
        const erpW = this.cluster.workloads.find((w) => w.id === "erp-app-02");
        if (erpPod && erpPod.nodeId && erpW) {
          this.migrationCtrl.createMigration({
            workload: erpW,
            podId: erpPod.id,
            sourceNodeId: erpPod.nodeId,
            trigger: "manual",
            at: now,
            config: this.migrationConfig,
            cluster: this.cluster,
          });
        }
        this.setCaption(
          {
            title: "Non-migratable refusal & cancelling an in-flight migration",
            body:
              "virtctl migrate legacy-erp-db failed immediately (DisksNotLiveMigratable). " +
              "Meanwhile erp-app-02 started migrating — next, practice cancelling it with virtctl migrate-cancel.",
          },
          now,
          ev,
        );
        this.maintenanceStep = 2;
        this.maintenanceTimer = 18;
      };

      execTryLegacyAndCancelDemo(at, events);
      return;
    }

    if (this.maintenanceStep === 2) {
      this.maintenanceTimer -= dt;
      if (this.maintenanceTimer > 1e-6) return;

      const execCancel = (now: number, ev: SimEvent[]): void => {
        // Also illustrate duplicate migrate refusal if someone tries migrating while in flight.
        const activeErp = this.migrationCtrl.getActiveForWorkload("erp-app-02");
        this.logCommand("virtctl migrate-cancel erp-app-02");
        if (activeErp) {
          this.migrationCtrl.cancelMigration("erp-app-02", now, this.cluster);
          this.logOutput([formatVirtctlMigrateCancelScheduled("erp-app-02")]);
        } else {
          this.logOutput([formatVirtctlMigrateCancelNotFound("erp-app-02")]);
        }

        // Stop legacy-erp-db cleanly so drain won't stall.
        this.stopVmForMaintenance("legacy-erp-db", "worker-2", now, ev, false);
        this.setCaption(
          {
            title: "Cancelled erp-app-02 migration & stopped RWO VM legacy-erp-db",
            body:
              "virtctl migrate-cancel deleted the active VMIM and left erp-app-02 running on worker-2. " +
              "Non-migratable legacy-erp-db is stopped for the maintenance window so worker-2 can drain cleanly.",
          },
          now,
          ev,
        );
        this.maintenanceStep = 3;
        this.maintenanceTimer = 10;
      };

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s7-cancel-and-stop",
            prompt:
              "Step 2: Cancel the in-flight migration of erp-app-02 (then we'll stop non-migratable legacy-erp-db before draining):",
            style: "command",
            shellPrompt: VIRT_SHELL_PROMPT,
            options: [
              { id: "cmd-cancel", label: "virtctl migrate-cancel erp-app-02" },
              {
                id: "cmd-migrate-again",
                label: "virtctl migrate erp-app-02",
                detail: "Run migrate again while a migration is already in flight",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice === "cmd-migrate-again") {
              const active = this.migrationCtrl.getActiveForWorkload("erp-app-02");
              this.logCommand("virtctl migrate erp-app-02");
              this.logOutput(
                [formatVirtctlInFlightMigration(active?.name ?? "kubevirt-migrate-vm-00001", "erp-app-02")],
                "error",
              );
              this.recordMistake(
                "s7-cancel-and-stop",
                "Ran virtctl migrate while a migration was already in flight instead of virtctl migrate-cancel.",
              );
              return false;
            }
            execCancel(now, ev);
            this.decisionLog.push({
              title: "Maintenance Step 2: Cancelled In-Flight Migration",
              body: "Used 'virtctl migrate-cancel erp-app-02' to cleanly abort the active VMIM.",
            });
            return true;
          },
          at,
          events,
        );
      } else {
        execCancel(at, events);
      }
      return;
    }

    if (this.maintenanceStep === 3) {
      this.maintenanceTimer -= dt;
      if (this.maintenanceTimer > 1e-6) return;

      const execCordonDrain = (now: number, ev: SimEvent[]): void => {
        this.setPhase("cordon-drain", now, ev);
        this.logCommand("oc adm cordon worker-2");
        this.logOutput([formatDrainCordonedLine("worker-2")]);
        const prev = setNodeLifecycleState(this.cluster, worker2, "cordoned");
        ev.push({ type: "node-lifecycle", at: now, nodeId: "worker-2", from: prev, to: "cordoned" });

        this.logCommand("oc adm drain worker-2 --ignore-daemonsets --delete-emptydir-data");
        const prev2 = setNodeLifecycleState(this.cluster, worker2, "draining");
        ev.push({ type: "node-lifecycle", at: now, nodeId: "worker-2", from: prev2, to: "draining" });
        worker2.activity = "Manual drain";

        this.maintenanceLoggedTriggered.clear();
        this.maintenanceLoggedInProgress.clear();
        this.maintenanceDrainPollElapsed =
          OPENSHIFT_VIRT_CONFIG.timings.evacuationCheckIntervalSeconds;
        this.setCaption(
          {
            title: "Draining worker-2 with --ignore-daemonsets --delete-emptydir-data",
            body:
              "virt-handler runs as a DaemonSet, so --ignore-daemonsets is required. " +
              "Watch container pods evict immediately while remaining VMs (erp-app-02, ci-runner-02) return HTTP 429 and live-migrate off.",
          },
          now,
          ev,
        );
        this.maintenanceStep = 4;
      };

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s7-cordon-drain",
            prompt:
              "Step 3: Cordon and drain worker-2 (remember virt-handler runs as a DaemonSet on every worker):",
            style: "command",
            shellPrompt: VIRT_SHELL_PROMPT,
            options: [
              {
                id: "cmd-drain-flags",
                label:
                  "oc adm cordon worker-2 && oc adm drain worker-2 --ignore-daemonsets --delete-emptydir-data",
              },
              {
                id: "cmd-drain-no-flags",
                label: "oc adm drain worker-2",
                detail: "Run drain without --ignore-daemonsets or --delete-emptydir-data",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice === "cmd-drain-no-flags") {
              this.logCommand("oc adm drain worker-2");
              this.logOutput(
                ["# Error: virt-handler is a DaemonSet — pass --ignore-daemonsets --delete-emptydir-data."],
                "error",
              );
              this.recordMistake(
                "s7-cordon-drain",
                "Omitted --ignore-daemonsets --delete-emptydir-data when draining worker-2 (virt-handler is a DaemonSet).",
              );
              return false;
            }
            execCordonDrain(now, ev);
            this.decisionLog.push({
              title: "Maintenance Step 3: Cordoned & Drained worker-2",
              body: "Used 'oc adm cordon worker-2' and 'oc adm drain worker-2 --ignore-daemonsets --delete-emptydir-data'.",
            });
            return true;
          },
          at,
          events,
        );
      } else {
        execCordonDrain(at, events);
      }
      return;
    }

    if (this.maintenanceStep === 4) {
      // Poll manual drain every 5s until worker-2 is empty.
      const stillOnNode = this.cluster.pods.some((p) => p.nodeId === "worker-2");
      if (!stillOnNode) {
        this.logOutput([formatDrainDrainedLine("worker-2")]);
        this.logCommand("oc get vmim -A");
        this.logOutput(formatOcGetVmimAllNamespaces(this.migrationCtrl.snapshotMigrations()));

        this.setPhase("firmware-reboot", at, events);
        const prev = setNodeLifecycleState(this.cluster, worker2, "rebooting");
        worker2.activity = "iLO firmware power-cycle";
        events.push({
          type: "node-lifecycle",
          at,
          nodeId: "worker-2",
          from: prev,
          to: "rebooting",
        });
        this.setCaption(
          {
            title: "worker-2 drained — applying bare-metal firmware fix via iLO",
            body:
              "All pods and VMs evacuated cleanly. Power-cycling worker-2 through iLO firmware update and bare-metal POST.",
          },
          at,
          events,
        );
        this.maintenanceStep = 5;
        this.maintenanceTimer = 60;
        return;
      }

      this.maintenanceDrainPollElapsed += dt;
      if (
        this.maintenanceDrainPollElapsed >=
        OPENSHIFT_VIRT_CONFIG.timings.evacuationCheckIntervalSeconds - 1e-6
      ) {
        this.maintenanceDrainPollElapsed = 0;
        const tracker = this.nodeTrackers.get("worker-2")!;
        tracker.loggedTriggeredVms = this.maintenanceLoggedTriggered;
        tracker.loggedInProgressVms = this.maintenanceLoggedInProgress;
        this.runDrainAttempt(worker2, tracker, at, events);
      }
      return;
    }

    if (this.maintenanceStep === 5) {
      this.maintenanceTimer -= dt;
      if (this.maintenanceTimer <= 1e-6) {
        const prev = setNodeLifecycleState(this.cluster, worker2, "post");
        worker2.activity = "Bare-metal POST";
        events.push({ type: "node-lifecycle", at, nodeId: "worker-2", from: prev, to: "post" });
        this.maintenanceStep = 6;
        this.maintenanceTimer = 90;
      }
      return;
    }

    if (this.maintenanceStep === 6) {
      this.maintenanceTimer -= dt;
      worker2.progress = Math.max(0, Math.min(1, 1 - this.maintenanceTimer / 90));
      if (this.maintenanceTimer > 1e-6) return;

      // Node boots back up still cordoned until admin runs oc adm uncordon worker-2!
      const prev = setNodeLifecycleState(this.cluster, worker2, "cordoned");
      worker2.activity = "Ready,SchedulingDisabled";
      events.push({ type: "node-lifecycle", at, nodeId: "worker-2", from: prev, to: "cordoned" });
      this.setPhase("uncordon-verify", at, events);

      const execUncordon = (now: number, ev: SimEvent[]): void => {
        this.logCommand("oc adm uncordon worker-2");
        this.logOutput(["# worker-2 is now schedulable again (Ready)"]);
        const prev2 = setNodeLifecycleState(this.cluster, worker2, "ready");
        ev.push({ type: "node-lifecycle", at: now, nodeId: "worker-2", from: prev2, to: "ready" });
        this.startStoppedVm("legacy-erp-db", "worker-2", now, ev);
        this.setCaption(
          {
            title: "worker-2 uncordoned — maintenance complete",
            body:
              "worker-2 is Ready and schedulable on the updated firmware, and legacy-erp-db is booting back up.",
          },
          now,
          ev,
        );
        this.maintenanceStep = 7;
        this.maintenanceTimer = 70;
      };

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s7-uncordon",
            prompt: "Step 4: worker-2 completed firmware POST and rejoined as Ready,SchedulingDisabled. Return it to service:",
            style: "command",
            shellPrompt: VIRT_SHELL_PROMPT,
            options: [
              { id: "cmd-uncordon", label: "oc adm uncordon worker-2" },
              {
                id: "cmd-leave-cordoned",
                label: "Leave worker-2 cordoned indefinitely",
                detail: "Keep SchedulingDisabled on worker-2 after maintenance finishes",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice === "cmd-leave-cordoned") {
              this.recordMistake(
                "s7-uncordon",
                "Left worker-2 cordoned after firmware maintenance, reducing cluster spare memory headroom.",
              );
              return false;
            }
            execUncordon(now, ev);
            this.decisionLog.push({
              title: "Maintenance Step 4: Uncordoned worker-2",
              body: "Returned worker-2 to schedulable service with 'oc adm uncordon worker-2'.",
            });
            return true;
          },
          at,
          events,
        );
      } else {
        execUncordon(at, events);
      }
      return;
    }

    if (this.maintenanceStep === 7) {
      this.maintenanceTimer -= dt;
      if (this.maintenanceTimer <= 1e-6 && this.cluster.pods.every((p) => p.phase === "running")) {
        this.finished = true;
        this.stage = "finished";
        events.push({ type: "finished", at, success: true });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 8: Wrong order & config traps
  // -------------------------------------------------------------------------

  private stepTraps(dt: number, at: number, events: SimEvent[]): void {
    this.trapTimer -= dt;
    if (this.trapTimer > 1e-6) return;

    if (this.trapStep === 0) {
      // Trap 1: Update order (CNV before OpenShift)
      this.setPhase("trap-order", at, events);
      const passTrap1 = (now: number, ev: SimEvent[]): void => {
        this.logOutput([
          "# Trap 1 resolved: OpenShift updates 4.21 → 4.22.24 first; OLM offers CNV 4.22.9 only afterward.",
        ]);
        this.setCaption(
          {
            title: "Trap 1: Always update OpenShift before OpenShift Virtualization",
            body:
              "Each OpenShift Virtualization minor version is supported only with the matching OpenShift minor version. " +
              "OLM does not offer CNV 4.22 until OpenShift reaches 4.22.",
          },
          now,
          ev,
        );
        this.trapStep = 1;
        this.trapTimer = 15;
      };

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s8-trap-order",
            prompt:
              "Trap 1/5 (Update Order): Your cluster runs OpenShift 4.21.0 and OpenShift Virtualization 4.21.z. Which update do you run first?",
            style: "choice",
            options: [
              {
                id: "ocp-first",
                label: "Update OpenShift 4.21.0 → 4.22.24 first, then accept CNV 4.22.9 from OLM",
              },
              {
                id: "cnv-first",
                label: "Update OpenShift Virtualization to 4.22.9 before upgrading OpenShift",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice === "cnv-first") {
              this.recordMistake(
                "s8-trap-order",
                "Attempted to update OpenShift Virtualization to 4.22 before OpenShift (minor updates become available only after OpenShift updates).",
              );
              this.logOutput(
                ["# OLM: CNV 4.22.9 is not offered until OpenShift is updated to 4.22."],
                "error",
              );
              return false;
            }
            this.decisionLog.push({
              title: "Trap 1: Update Order",
              body: "Updated OpenShift to 4.22.24 first, then OpenShift Virtualization to 4.22.9.",
            });
            passTrap1(now, ev);
            return true;
          },
          at,
          events,
        );
      } else {
        this.logOutput([
          "# Demo Trap 1: Trying to update CNV to 4.22 before OpenShift -> not offered by OLM!",
        ]);
        passTrap1(at, events);
      }
      return;
    }

    if (this.trapStep === 1) {
      // Trap 2: 4.22 HCO non-versioned API gotcha (CNV-78892)
      this.setPhase("trap-hco-api", at, events);
      const passTrap2 = (now: number, ev: SimEvent[]): void => {
        this.logCommand(HCO_EDIT_CMD);
        this.logOutput([
          "# Opened HyperConverged v1beta1 cleanly (avoiding the unready 4.22 v1 API, CNV-78892)",
        ]);
        this.setCaption(
          {
            title: "Trap 2: Use hyperconvergeds.v1beta1.hco.kubevirt.io on 4.22",
            body:
              "Known issue CNV-78892: on 4.22, unversioned 'oc get hco' or 'oc edit hyperconverged' defaults to an unready v1 API " +
              "and can behave unexpectedly or fail. Always specify hyperconvergeds.v1beta1.hco.kubevirt.io.",
          },
          now,
          ev,
        );
        this.trapStep = 2;
        this.trapTimer = 15;
      };

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s8-trap-hco-api",
            prompt:
              "Trap 2/5 (4.22 API Gotcha CNV-78892): Which command safely edits HyperConverged liveMigrationConfig on OpenShift Virtualization 4.22?",
            style: "command",
            shellPrompt: VIRT_SHELL_PROMPT,
            options: [
              { id: "hco-v1beta1", label: HCO_EDIT_CMD },
              {
                id: "hco-unversioned",
                label: "oc edit hyperconverged kubevirt-hyperconverged -n openshift-cnv",
              },
              {
                id: "hco-short",
                label: "oc get hco kubevirt-hyperconverged -n openshift-cnv",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice !== "hco-v1beta1") {
              this.recordMistake(
                "s8-trap-hco-api",
                "Used non-versioned 'oc edit hyperconverged' / 'oc get hco' on 4.22, hitting the unready v1 API (CNV-78892).",
              );
              this.logOutput(
                [
                  "# CNV-78892: non-versioned hyperconverged commands default to the unready v1 API on 4.22 — use hyperconvergeds.v1beta1.hco.kubevirt.io!",
                ],
                "error",
              );
              return false;
            }
            this.decisionLog.push({
              title: "Trap 2: 4.22 HyperConverged API Version",
              body: "Used 'hyperconvergeds.v1beta1.hco.kubevirt.io' instead of unversioned 'hyperconverged'/'hco'.",
            });
            passTrap2(now, ev);
            return true;
          },
          at,
          events,
        );
      } else {
        this.logCommand("oc edit hyperconverged kubevirt-hyperconverged -n openshift-cnv");
        this.logOutput(
          ["# Trap 2 (CNV-78892): unversioned command hits unready v1 API on 4.22! Switching to v1beta1..."],
          "warning",
        );
        passTrap2(at, events);
      }
      return;
    }

    if (this.trapStep === 2) {
      // Trap 3: Pausing worker pool "to protect VMs" and forgetting to unpause
      this.setPhase("trap-paused-pool", at, events);
      const workerPool = this.cluster.groups.find((g) => g.id === "worker");
      const passTrap3 = (now: number, ev: SimEvent[]): void => {
        if (workerPool) {
          workerPool.paused = false;
          ev.push({ type: "group-updated", at: now, groupId: "worker" });
        }
        this.setCaption(
          {
            title: "Trap 3: Do not pause the worker pool 'to protect VMs'",
            body:
              "Live migration already protects migratable VMs during MCO drains. Leaving the worker pool paused skips all worker OS updates, " +
              "blocks certificate rotation, and prevents moving to the next minor version.",
          },
          now,
          ev,
        );
        this.trapStep = 3;
        this.trapTimer = 15;
      };

      if (this.mode === "challenge") {
        if (workerPool) {
          workerPool.paused = true;
          events.push({ type: "group-updated", at, groupId: "worker" });
        }
        this.openDecision(
          {
            id: "s8-trap-paused-pool",
            prompt:
              "Trap 3/5 (Paused Worker Pool): A teammate paused the worker MachineConfigPool 'to protect VMs' before the upgrade. What should you do?",
            style: "choice",
            options: [
              {
                id: "unpause-worker",
                label: "Unpause the worker MachineConfigPool so MCO updates workers with live migration",
              },
              {
                id: "leave-paused",
                label: "Leave the worker pool paused indefinitely so VMs never migrate",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice === "leave-paused") {
              this.recordMistake(
                "s8-trap-paused-pool",
                "Left worker MachineConfigPool paused indefinitely — worker nodes are skipped and stay outdated.",
              );
              this.logOutput(
                ["# Warning: Paused worker pool skips all worker nodes and blocks certificate pushes!"],
                "warning",
              );
              return false;
            }
            this.decisionLog.push({
              title: "Trap 3: Worker MachineConfigPool Unpaused",
              body: "Unpaused the worker pool so MCO rolls workers cleanly with live migration instead of leaving nodes skipped.",
            });
            passTrap3(now, ev);
            return true;
          },
          at,
          events,
        );
      } else {
        this.logOutput(
          ["# Trap 3: Pausing worker pool 'to protect VMs' skips worker updates — keeping worker pool unpaused."],
          "warning",
        );
        passTrap3(at, events);
      }
      return;
    }

    if (this.trapStep === 3) {
      // Trap 4: Setting cluster evictionStrategy: None to "speed things up"
      this.setPhase("trap-eviction-none", at, events);
      const passTrap4 = (now: number, ev: SimEvent[]): void => {
        this.setCaption(
          {
            title: "Trap 4: Keep cluster evictionStrategy: LiveMigrate",
            body:
              "Setting HyperConverged spec.evictionStrategy to None shuts down and reboots every VM during drains — causing a cluster-wide availability hit. " +
              "Keep cluster default LiveMigrate and override only individual non-migratable VMs.",
          },
          now,
          ev,
        );
        this.trapStep = 4;
        this.trapTimer = 15;
      };

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s8-trap-eviction-none",
            prompt:
              "Trap 4/5 (Global Eviction Strategy): Someone proposes changing cluster-wide HyperConverged spec.evictionStrategy from LiveMigrate to None to 'speed up worker drains'. Your call?",
            style: "choice",
            options: [
              {
                id: "keep-livemigrate",
                label: "Keep cluster default evictionStrategy: LiveMigrate (override only non-migratable VMs)",
              },
              {
                id: "set-global-none",
                label: "Set cluster spec.evictionStrategy: None to skip live migration everywhere",
              },
              {
                id: "set-livemigration-typo",
                label: "Set spec.evictionStrategy: LiveMigration",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice === "set-global-none") {
              this.recordMistake(
                "s8-trap-eviction-none",
                "Set global evictionStrategy: None — powers down every VM during drains, causing a major availability/SLO outage.",
              );
              this.unplannedVmDowntimePenalty += 15;
              this.logOutput(
                ["# Impact: Global evictionStrategy: None powers down all 14 VMs during worker drains!"],
                "error",
              );
              return false;
            }
            if (choice === "set-livemigration-typo") {
              this.recordMistake(
                "s8-trap-eviction-none",
                "Used invalid value 'LiveMigration' (known runbook typo) — the valid API value is 'LiveMigrate'.",
              );
              this.logOutput(
                ['# Error: "LiveMigration" is invalid; valid values are LiveMigrate, LiveMigrateIfPossible, None.'],
                "error",
              );
              return false;
            }
            this.decisionLog.push({
              title: "Trap 4: Preserved Cluster evictionStrategy: LiveMigrate",
              body: "Rejected cluster-wide evictionStrategy: None so migratable VMs keep zero-downtime live migration.",
            });
            passTrap4(now, ev);
            return true;
          },
          at,
          events,
        );
      } else {
        this.logOutput(
          ["# Trap 4: Setting global evictionStrategy: None reboots every VM — keeping LiveMigrate."],
          "warning",
        );
        passTrap4(at, events);
      }
      return;
    }

    if (this.trapStep === 4) {
      // Trap 5: VM name > 47 characters (CNV-61066)
      this.setPhase("trap-name-length", at, events);
      const longName = "prod-us-east-finance-quarterly-ledger-processor-vm-01"; // 53 chars > 47
      const shortName = "finance-ledger-vm-01"; // 20 chars <= 47

      const passTrap5 = (now: number, ev: SimEvent[]): void => {
        this.logOutput([
          `# Trap 5 (CNV-61066): '${shortName}' (${shortName.length} chars <= 47) live-migrates cleanly.`,
        ]);
        this.setCaption(
          {
            title: "Trap 5: Keep VM names ≤ 47 characters (4.22 CNV-61066)",
            body:
              `4.22 known issue CNV-61066: live migration fails if a virtual machine name exceeds 47 characters ` +
              `('${longName}' is ${longName.length} chars). '${shortName}' (${shortName.length} chars) migrates cleanly!`,
          },
          now,
          ev,
        );
        this.trapStep = 5;
        this.trapTimer = 12;
      };

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s8-trap-name-length",
            prompt:
              "Trap 5/5 (4.22 Known Issue CNV-61066): You are onboarding a new migratable finance VM before the upgrade. Pick a valid name:",
            style: "choice",
            options: [
              {
                id: "short-name",
                label: `${shortName} (${shortName.length} characters)`,
                detail: "Within the 47-character limit for live migration on OpenShift Virtualization 4.22.",
              },
              {
                id: "long-name",
                label: `${longName} (${longName.length} characters)`,
                detail: "Exceeds 47 characters.",
              },
            ],
          },
          (choice, now, ev) => {
            if (choice === "long-name") {
              this.recordMistake(
                "s8-trap-name-length",
                `Chose ${longName.length}-character VM name (${longName}) — live migration fails on 4.22 if a VM name exceeds 47 characters (CNV-61066).`,
              );
              this.logOutput(
                [`# CNV-61066: Live migration fails if a virtual machine name exceeds 47 characters (${longName.length} > 47).`],
                "error",
              );
              return false;
            }
            this.decisionLog.push({
              title: "Trap 5: Validated VM Name Length (≤ 47 chars)",
              body: `Selected '${shortName}' (${shortName.length} chars), avoiding 4.22 known issue CNV-61066.`,
            });
            passTrap5(now, ev);
            return true;
          },
          at,
          events,
        );
      } else {
        this.logOutput(
          [`# Trap 5 (CNV-61066): '${longName}' (${longName.length} chars > 47) fails live migration; using '${shortName}'.`],
          "warning",
        );
        passTrap5(at, events);
      }
      return;
    }

    if (this.trapStep === 5) {
      // Complete scenario cleanly with cluster converged in verify phase.
      for (const n of this.cluster.nodes) {
        n.version = this.toVersion;
      }
      for (const op of this.operators) {
        op.doneForTarget = true;
        op.state.version = this.toVersion;
        op.state.progressing = false;
      }
      this.clusterVersion = this.toVersion;
      this.cnvComponent.version = this.cnvToVersion;
      this.cnvComponent.progressing = false;
      this.enterVerifyStage(at, events);
    }
  }

  // -------------------------------------------------------------------------
  // VM lifecycle helpers
  // -------------------------------------------------------------------------

  private stopVmForMaintenance(
    vmId: Id,
    restartWhenNodeReady: Id | undefined,
    at: number,
    events: SimEvent[],
    logCommand: boolean,
  ): void {
    const w = this.cluster.workloads.find((x) => x.id === vmId);
    if (!w?.vm) return;
    const ns = namespaceForWorkload(vmId);
    if (logCommand) {
      this.logCommand(`virtctl stop --namespace ${ns} ${w.name}`);
      this.logOutput([`# ${w.name} stopped for maintenance window`]);
    }

    // Cancel any active migration for this VM.
    this.migrationCtrl.cancelMigration(vmId, at, this.cluster);

    this.stoppedForMaintenanceVms.add(vmId);
    w.vm.status = "Stopped";
    w.vm.runStrategy = "Halted";
    // Remove its virt-launcher pod so it leaves the node and frees CPU/RAM immediately.
    const idx = this.cluster.pods.findIndex((p) => p.workloadId === vmId);
    if (idx !== -1) {
      const pod = this.cluster.pods[idx]!;
      const fromNodeId = pod.nodeId;
      this.cluster.pods.splice(idx, 1);
      if (fromNodeId) {
        events.push({ type: "pod-evicted", at, podId: pod.id, fromNodeId });
      }
    }

    if (restartWhenNodeReady) {
      const list = this.restartAfterNodeReady.get(restartWhenNodeReady) ?? [];
      if (!list.includes(vmId)) list.push(vmId);
      this.restartAfterNodeReady.set(restartWhenNodeReady, list);
    }

    recomputeNodeAllocations(this.cluster, this.migrationCtrl.computeTargetReservations(this.cluster));
    recomputeWorkloadAvailability(this.cluster);
  }

  private startStoppedVm(
    vmId: Id,
    preferredNodeId: Id | undefined,
    at: number,
    events: SimEvent[],
  ): void {
    const w = this.cluster.workloads.find((x) => x.id === vmId);
    if (!w?.vm) return;
    this.stoppedForMaintenanceVms.delete(vmId);
    w.vm.runStrategy = "Always";
    if (this.cluster.pods.some((p) => p.workloadId === vmId)) return;

    const preferred = preferredNodeId
      ? this.cluster.nodes.find((n) => n.id === preferredNodeId && n.schedulable && n.lifecycle === "ready")
      : undefined;
    const target =
      preferred ??
      this.cluster.nodes.find(
        (n) =>
          n.role === "worker" &&
          n.schedulable &&
          n.lifecycle === "ready" &&
          (n.capacityMemoryGiB === undefined ||
            n.capacityMemoryGiB - (n.allocatedMemoryGiB ?? 0) >= (w.memoryPerReplicaGiB ?? 0)),
      );

    const podId = `${vmId}-0`;
    const bootSec = w.vm.guestOs?.startsWith("Windows")
      ? OPENSHIFT_VIRT_CONFIG.timings.windowsVmBootSeconds
      : OPENSHIFT_VIRT_CONFIG.timings.linuxVmBootSeconds;

    if (target) {
      this.cluster.pods.push({
        id: podId,
        workloadId: vmId,
        nodeId: target.id,
        phase: "starting",
        remainingSeconds: bootSec,
      });
      w.vm.status = "Starting";
      events.push({ type: "pod-scheduled", at, podId, toNodeId: target.id });
    } else {
      this.cluster.pods.push({
        id: podId,
        workloadId: vmId,
        nodeId: null,
        phase: "pending",
        remainingSeconds: 0,
        reason: "insufficient resources: memory",
      });
      w.vm.status = "Stopped";
      events.push({ type: "pod-pending", at, podId });
    }
    recomputeNodeAllocations(this.cluster, this.migrationCtrl.computeTargetReservations(this.cluster));
    recomputeWorkloadAvailability(this.cluster);
  }

  private switchVmEvictionStrategyAndRestart(
    vmId: Id,
    strategy: "LiveMigrateIfPossible" | "None",
    at: number,
    events: SimEvent[],
  ): void {
    const w = this.cluster.workloads.find((x) => x.id === vmId);
    if (!w?.vm) return;
    const ns = namespaceForWorkload(vmId);
    w.vm.evictionStrategy = strategy;
    w.vm.runStrategy = "Always";
    this.logCommand(`virtctl restart ${w.name} -n ${ns}`);
    this.logOutput([`# Restarted ${w.name} so evictionStrategy: ${strategy} takes effect`]);

    const pod = this.cluster.pods.find((p) => p.workloadId === vmId);
    if (pod && pod.nodeId) {
      const fromNodeId = pod.nodeId;
      pod.phase = "terminating";
      pod.remainingSeconds = this.timings.terminatingSeconds;
      w.vm.status = "Stopped";
      events.push({ type: "pod-evicted", at, podId: pod.id, fromNodeId });
      recomputeWorkloadAvailability(this.cluster);
    }
  }

  private syncVmPrintableStatuses(at: number, events: SimEvent[]): void {
    for (const w of this.vmWorkloads()) {
      const vm = w.vm!;
      if (this.stoppedForMaintenanceVms.has(w.id)) {
        vm.status = "Stopped";
        continue;
      }
      const pod = this.cluster.pods.find((p) => p.workloadId === w.id);
      if (!pod) {
        vm.status = "Stopped";
        continue;
      }
      if (pod.migrationId) {
        vm.status = "Migrating";
      } else if (pod.phase === "running") {
        vm.status = "Running";
      } else if (pod.phase === "starting") {
        vm.status = "Starting";
      } else {
        vm.status = "Stopped";
        if (pod.phase === "pending" && !pod.reason) {
          pod.reason =
            w.id === "ml-gpu-01" ? "no schedulable GPU worker" : "insufficient resources: memory";
        }
      }
    }
    void at;
    void events;
  }

  // -------------------------------------------------------------------------
  // Alert monitors (exact names & messages from docs/openshift-virt-facts.md)
  // -------------------------------------------------------------------------

  private syncVmCannotBeEvictedAlerts(at: number, events: SimEvent[], preExisting = false): void {
    for (const w of this.vmWorkloads()) {
      const vm = w.vm!;
      const pod = this.cluster.pods.find((p) => p.workloadId === w.id && p.phase === "running");
      const alertId = `vm-cannot-be-evicted-${w.id}`;
      const shouldFire =
        Boolean(pod?.nodeId) &&
        vm.evictionStrategy === "LiveMigrate" &&
        !vm.liveMigratable;

      if (shouldFire) {
        const ns = namespaceForWorkload(w.id);
        const nodeName = pod!.nodeId!;
        const alert: AlertState = {
          id: alertId,
          name: "VMCannotBeEvicted",
          severity: "warning",
          message: formatVmCannotBeEvictedDescription(w.name, ns, nodeName),
          firedAtSimSeconds: preExisting ? -1800 : at,
          nodeId: nodeName,
        };
        if (preExisting) {
          if (!this.alerts.some((a) => a.id === alertId)) {
            this.alerts.push(alert);
          }
        } else {
          this.fireAlert(alert, events);
        }
      } else {
        this.resolveAlert(alertId, at, events);
      }
    }
  }

  private checkExcessiveMigrationsAlert(workloadId: Id, at: number, events: SimEvent[]): void {
    const w = this.cluster.workloads.find((x) => x.id === workloadId);
    if (!w?.vm) return;
    if ((w.vm.migrationsLast24h ?? 0) >= 12) {
      const ns = namespaceForWorkload(w.id);
      this.fireAlert(
        {
          id: `excessive-migrations-${w.id}`,
          name: "KubeVirtVMIExcessiveMigrations",
          severity: "warning",
          message: formatExcessiveMigrationsDescription(w.name, ns),
          firedAtSimSeconds: at,
        },
        events,
      );
    }
  }

  private syncDisruptionAlerts(dt: number, at: number, events: SimEvent[]): void {
    const transitions = this.disruptionMonitor.step(dt, at, this.cluster.workloads);
    for (const tr of transitions) {
      const alertId =
        tr.kind === "at-limit"
          ? `pdb-at-limit-${tr.workloadId}`
          : `pdb-limit-${tr.workloadId}`;
      if (tr.active) {
        this.fireAlert(this.buildDisruptionAlert(tr), events);
      } else {
        this.resolveAlert(alertId, at, events);
      }
    }
  }

  private buildDisruptionAlert(cond: {
    workloadId: Id;
    workloadName: string;
    kind: DisruptionConditionKind;
    expectedPods: number;
    currentHealthy: number;
    desiredHealthy: number;
    firedAtSimSeconds: number;
  }): AlertState {
    if (cond.kind === "at-limit") {
      return {
        id: `pdb-at-limit-${cond.workloadId}`,
        name: "PodDisruptionBudgetAtLimit",
        severity: "warning",
        message: `PodDisruptionBudget for ${cond.workloadName} is at its limit (${cond.currentHealthy}/${cond.expectedPods} healthy).`,
        firedAtSimSeconds: cond.firedAtSimSeconds,
      };
    }
    return {
      id: `pdb-limit-${cond.workloadId}`,
      name: "PodDisruptionBudgetLimit",
      severity: "critical",
      message: `PodDisruptionBudget for ${cond.workloadName} is below desired healthy (${cond.currentHealthy}/${cond.desiredHealthy}).`,
      firedAtSimSeconds: cond.firedAtSimSeconds,
    };
  }

  // -------------------------------------------------------------------------
  // Utility helpers
  // -------------------------------------------------------------------------

  private isVmWorkload(workloadId: Id): boolean {
    return Boolean(this.cluster.workloads.find((w) => w.id === workloadId)?.vm);
  }

  private vmWorkloads(): WorkloadState[] {
    return this.cluster.workloads.filter((w) => w.vm !== undefined);
  }

  private containerWorkloads(): WorkloadState[] {
    return this.cluster.workloads.filter((w) => w.vm === undefined);
  }

  private findNonMigratableBlockerOnNode(nodeId: Id): WorkloadState | undefined {
    for (const pod of this.cluster.pods) {
      if (pod.nodeId !== nodeId || pod.phase === "terminating") continue;
      const w = this.cluster.workloads.find((x) => x.id === pod.workloadId);
      if (w?.vm && w.vm.evictionStrategy === "LiveMigrate" && !w.vm.liveMigratable) {
        return w;
      }
    }
    return undefined;
  }

  private migrationSignature(): string {
    return this.migrationCtrl.migrations
      .map((m) => `${m.id}:${m.phase}`)
      .join(",");
  }

  private logCommand(command: string): void {
    this.operationLog.push({
      at: this.clock.now,
      text: command,
      kind: "command",
      shellPrompt: VIRT_SHELL_PROMPT,
    });
    this.trimOperationLog();
  }

  private logOutput(lines: readonly string[], level: LogLine["level"] = "info"): void {
    for (const text of lines) {
      this.operationLog.push({
        at: this.clock.now,
        text,
        kind: "output",
        level,
      });
    }
    this.trimOperationLog();
  }

  private trimOperationLog(): void {
    const maxLines = 200;
    if (this.operationLog.length > maxLines) {
      this.operationLog.splice(0, this.operationLog.length - maxLines);
    }
  }

  private recordMistake(decisionId: Id, note: string): void {
    this.mistakes.push({ decisionId, note });
  }

  private setPhase(phaseId: Id, at: number, events: SimEvent[]): void {
    if (this.currentPhaseId === phaseId) return;
    this.currentPhaseId = phaseId;
    events.push({ type: "phase-changed", at, phaseId });
  }

  private setCaption(caption: Caption, at: number, events: SimEvent[]): void {
    this.caption = caption;
    events.push({ type: "caption", at, caption });
  }

  private fireAlert(alert: AlertState, events: SimEvent[]): void {
    if (this.alerts.some((a) => a.id === alert.id)) return;
    this.alerts.push(alert);
    events.push({ type: "alert-fired", at: alert.firedAtSimSeconds, alert });
  }

  private resolveAlert(alertId: Id, at: number, events: SimEvent[]): void {
    const idx = this.alerts.findIndex((a) => a.id === alertId);
    if (idx === -1) return;
    this.alerts.splice(idx, 1);
    events.push({ type: "alert-resolved", at, alertId });
  }

  private openDecision(
    decision: Decision,
    handler: (optionId: Id, at: number, events: SimEvent[]) => boolean,
    at: number,
    events: SimEvent[],
  ): void {
    this.stalled = true;
    this.activeDecision = { decision, handler };
    events.push({ type: "decision-required", at, decision });
  }

  private computeOverallProgress(): number {
    if (this.finished) return 1;

    if (this.scenarioId === "manual-node-maintenance") {
      return Math.min(0.98, (this.maintenanceStep / 7) * 0.95);
    }
    if (this.scenarioId === "wrong-order-and-traps") {
      return Math.min(0.98, (this.trapStep / 6) * 0.95);
    }
    if (this.scenarioId === "outdated-launcher") {
      if (this.stage === "cnv-upgrade") return 0.2;
      if (this.stage === "workload-update") return 0.55;
      if (this.stage === "outdated-wait-24h") return 0.78;
      return 0.95;
    }

    if (this.stage === "pre-checks") return 0.04;
    if (this.stage === "cvo-resolve") return 0.08;
    if (this.stage === "operators") {
      const done = this.operators.filter((o) => o.runlevel < 80 && o.doneForTarget).length;
      const total = Math.max(1, this.operators.length - 1);
      return 0.1 + (done / total) * 0.2;
    }
    if (this.stage === "nodes") {
      const done = this.cluster.nodes.filter(
        (n) => n.version === this.toVersion && n.lifecycle === "ready",
      ).length;
      return 0.3 + (done / Math.max(1, this.cluster.nodes.length)) * 0.42;
    }
    if (this.stage === "cnv-upgrade") return 0.78;
    if (this.stage === "workload-update") {
      const vms = this.vmWorkloads();
      const updated = vms.filter((w) => !w.vm?.launcherOutdated).length;
      return 0.82 + (updated / Math.max(1, vms.length)) * 0.14;
    }
    return 0.97;
  }
}
