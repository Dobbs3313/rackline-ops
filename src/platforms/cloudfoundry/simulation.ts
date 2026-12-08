import {
  AvailabilityTracker,
  buildCoreCluster,
  cloneDatacenter,
  cloneNetworkDevices,
  cloneNetworkLinks,
  cloneNodes,
  clonePods,
  cloneWorkloads,
  type CoreCluster,
  type DebriefEntry,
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
} from "../../core";
import type {
  AlertState,
  Caption,
  ClusterSnapshot,
  ClusterSpec,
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
  UpdateGroupState,
} from "../../core/contracts";
import {
  CLOUDFOUNDRY_GROUP_CONFIGS,
  CLOUDFOUNDRY_LESSON_CONFIG,
  CLOUDFOUNDRY_TIMING_DEFAULTS,
  createVmOnHost,
} from "../../lessons/cloudfoundry-upgrade/cluster";
import { BoshDeployEngine, type BoshDeployTimings } from "./boshDeploy";
import { CLOUDFOUNDRY_CAPTIONS } from "./captions";

export const CLOUDFOUNDRY_VOCABULARY: PlatformVocabulary = {
  node: "VM",
  group: "Instance group",
  component: "Tile",
  drain: "Drain",
  disruptionRule: "none (Diego evacuation)",
  host: "vSphere host",
  workloadInstance: "App instance",
  operation: "Apply Changes",
};

export interface CloudFoundryTimingConfig extends BoshDeployTimings {
  precheckSeconds: number;
  opsManagerSwapSeconds: number;
  importTilesSeconds: number;
  boshDirectorSeconds: number;
  errandDurationSeconds: number;
  usageServiceLongErrandSeconds: number;
}

export const DEFAULT_CLOUDFOUNDRY_TIMINGS: CloudFoundryTimingConfig = {
  ...CLOUDFOUNDRY_TIMING_DEFAULTS,
};

export interface CloudFoundrySimOptions {
  timings?: Partial<CloudFoundryTimingConfig>;
  /** Override slow startup duration (s) for a specific workload (e.g. legacy-billing > 600s). */
  slowAppStartByWorkloadId?: Readonly<Record<Id, number>>;
}

interface InternalTileComponent {
  id: Id;
  name: string;
  group: string;
  version: string;
  available: boolean;
  progressing: boolean;
  degraded: boolean;
  message?: string;
}

type Stage =
  | "pre-checks"
  | "ops-manager"
  | "import-tiles"
  | "review-changes"
  | "apply-director"
  | "apply-ear"
  | "errands"
  | "finished";

const CF_PHASES: PhaseInfo[] = [
  { id: "pre-checks", label: "Pre-checks" },
  { id: "ops-manager", label: "Ops Manager VM" },
  { id: "import-tiles", label: "Import & Stemcell" },
  { id: "review-changes", label: "Review Pending" },
  { id: "apply-director", label: "BOSH Director" },
  { id: "apply-ear", label: "Apply Changes: EAR" },
  { id: "errands", label: "Errands & Done" },
];

const MAX_LOG_LINES = 200;

function cloneClusterSpec(spec: ClusterSpec): ClusterSpec {
  return {
    fromVersion: spec.fromVersion,
    toVersion: spec.toVersion,
    channel: spec.channel,
    racks: spec.racks.map((r) => ({ ...r })),
    hosts: spec.hosts ? spec.hosts.map((h) => ({ ...h })) : undefined,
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
    })),
  };
}

export class CloudFoundrySimulation implements Simulation {
  readonly mode: Mode;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly timings: CloudFoundryTimingConfig;
  private readonly cluster: CoreCluster;
  private readonly availability: AvailabilityTracker;
  private readonly boshDeploy: BoshDeployEngine;

  private readonly omFromVersion = CLOUDFOUNDRY_LESSON_CONFIG.opsManagerFromVersion;
  private readonly omToVersion = CLOUDFOUNDRY_LESSON_CONFIG.opsManagerToVersion;
  private readonly earFromVersion = CLOUDFOUNDRY_LESSON_CONFIG.earFromVersion;
  private readonly earToVersion = CLOUDFOUNDRY_LESSON_CONFIG.earToVersion;
  private readonly toStemcell = CLOUDFOUNDRY_LESSON_CONFIG.toStemcell;

  private readonly tiles: InternalTileComponent[];
  private readonly alerts: AlertState[] = [];
  private readonly operationLog: LogLine[] = [];
  private readonly mistakes: MistakeRecord[] = [];
  private readonly decisionLog: DebriefEntry[] = [];

  private stage: Stage = "pre-checks";
  private currentPhaseId: Id = "pre-checks";
  private stageElapsed = 0;
  private clusterVersion: string;
  private finished = false;
  private stalled = false;
  private pendingDecision?: Decision;
  private caption: Caption;

  // Scenario / decision tracking
  private precheckStepLogged = 0;
  private backupDone = false;
  private skippedBackup = false;
  private precheckBackupAsked = false;
  private precheckCapacityAsked = false;
  private precheckSingletonAsked = false;
  private versionValidated = false;
  private reviewCompleted = false;
  private maxInFlightConfigured = false;
  private skipUsageServiceErrand = true;
  private rotateLeafCerts = true;
  private usageErrandWarned = false;
  private insufficientCapacityPrompted = false;
  private canaryFailurePrompted = false;
  private hostFailurePrompted = false;
  private spareCellsAddedCount = 0;
  private diegoMaxInFlightRule: number | string = "4%";
  private opsManagerGroupPhase: UpdateGroupState["phase"] = "waiting";
  private directorGroupPhase: UpdateGroupState["phase"] = "waiting";

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
    options: CloudFoundrySimOptions = {},
  ) {
    this.mode = mode;
    this.scenarioId = scenarioId;
    this.rng = new SeededRng(seed);
    this.timings = { ...DEFAULT_CLOUDFOUNDRY_TIMINGS, ...options.timings };

    const spec = this.prepareScenarioSpec(cloneClusterSpec(lesson.cluster), scenarioId);
    this.clusterVersion = this.earFromVersion;
    this.cluster = buildCoreCluster(spec);

    // Ops Manager and BOSH Director start on Ops Manager 3.3.11 (not EAR 10.4.11).
    for (const node of this.cluster.nodes) {
      if (node.groupId === "ops_manager" || node.groupId === "bosh_director") {
        node.version = this.omFromVersion;
      }
    }
    this.cluster.groupTargetVersions.set("ops_manager", this.omToVersion);
    this.cluster.groupTargetVersions.set("bosh_director", this.omToVersion);

    // Pack larger app instances (4 GB) before smaller ones (2 GB) so tight cells pack cleanly at t=0.
    this.cluster.workloads.sort((a, b) => b.cpuPerReplica - a.cpuPerReplica);
    const pinned: Record<Id, Id> =
      scenarioId === "singleton-app" || scenarioId === "happy-path"
        ? { "legacy-billing": "diego_cell-0" }
        : {};
    placeInitialPods(this.cluster, pinned, this.rng);

    this.tiles = [
      {
        id: "ops-manager",
        name: "Ops Manager",
        group: "Platform Management",
        version: this.omFromVersion,
        available: true,
        progressing: false,
        degraded: false,
        message: `Target: ${this.omToVersion}`,
      },
      {
        id: "bosh-director",
        name: "BOSH Director",
        group: "Platform Management",
        version: this.omFromVersion,
        available: true,
        progressing: false,
        degraded: false,
        message: `Includes Director ${CLOUDFOUNDRY_LESSON_CONFIG.boshDirectorVersion}, vSphere CPI ${CLOUDFOUNDRY_LESSON_CONFIG.vsphereCpiVersion}`,
      },
      {
        id: "ear",
        name: "Elastic Application Runtime",
        group: "Runtime Tiles",
        version: this.earFromVersion,
        available: true,
        progressing: false,
        degraded: false,
        message: `Stemcell target: ${this.toStemcell}`,
      },
    ];

    const earGroups = CLOUDFOUNDRY_GROUP_CONFIGS.filter((g) => g.inEarDeploy).map((g) => ({
      id: g.id,
      name: g.name,
      order: g.order,
      canaries: g.canaries,
      maxInFlight: g.id === "diego_cell" ? this.diegoMaxInFlightRule : g.maxInFlight,
      serial: g.serial,
      targetVersion: this.earToVersion,
    }));

    const slowAppStarts: Record<Id, number> = {
      ...(scenarioId === "singleton-app" ? { "legacy-billing": 630 } : {}),
      ...options.slowAppStartByWorkloadId,
    };

    this.boshDeploy = new BoshDeployEngine({
      cluster: this.cluster,
      groups: earGroups,
      timings: this.timings,
      recreateVms: true,
      toStemcell: this.toStemcell,
      rng: this.rng,
      failWatchVmIds: scenarioId === "canary-fails" ? ["diego_cell-0"] : [],
      failRecreateVmIds: scenarioId === "host-failure" ? ["diego_cell-4"] : [],
      slowAppStartByWorkloadId: slowAppStarts,
      callbacks: {
        onLog: (at, text, level) => this.appendLog(at, text, level),
        onAlert: (alert, events) => this.fireAlert(alert, events),
        onResolveAlert: (alertId, at, events) => this.resolveAlert(alertId, at, events),
        onGroupActivated: (group, az, isCanary, vm, at, events) => {
          if (isCanary) {
            this.setCaption(
              CLOUDFOUNDRY_CAPTIONS.groupCanaryStart(group.name, az, vm.name),
              at,
              events,
            );
          }
        },
        onGroupZoneRolling: (group, az, maxInFlight, rule, at, events) => {
          if (group.id === "diego_cell" && maxInFlight >= 2) {
            const cellCount =
              this.cluster.groups.find((g) => g.id === "diego_cell")?.nodeIds.length ?? 9;
            this.setCaption(
              CLOUDFOUNDRY_CAPTIONS.diegoMaxInFlightFaster(maxInFlight, cellCount),
              at,
              events,
            );
          } else {
            this.setCaption(
              CLOUDFOUNDRY_CAPTIONS.groupRollingAz(group.name, az, maxInFlight, rule),
              at,
              events,
            );
          }
        },
        onVmDrainStarted: (group, vm, at, events) => {
          if (group.id === "router") {
            this.setCaption(CLOUDFOUNDRY_CAPTIONS.gorouterDrain(vm.name), at, events);
          } else if (group.id === "diego_cell") {
            const appCount = this.cluster.pods.filter(
              (p) => p.nodeId === vm.id && (p.phase === "running" || p.phase === "evacuating"),
            ).length;
            if (appCount > 0) {
              this.setCaption(
                CLOUDFOUNDRY_CAPTIONS.diegoCellEvacuating(vm.name, appCount),
                at,
                events,
              );
            }
          }
        },
        onInsufficientCapacity: (vm, pendingCount, at, events) => {
          this.setCaption(
            CLOUDFOUNDRY_CAPTIONS.diegoEvacInsufficientMemory(vm.name, pendingCount),
            at,
            events,
          );
        },
        onEvacuationTimeout: (vm, _stoppedWorkloads, at, events) => {
          this.setCaption(CLOUDFOUNDRY_CAPTIONS.diegoEvacTimeoutDown(vm.name), at, events);
          if (
            this.scenarioId === "insufficient-capacity" &&
            !this.insufficientCapacityPrompted
          ) {
            this.insufficientCapacityPrompted = true;
            this.openInsufficientCapacityDecision(vm, at, events);
          }
        },
        onCanaryOrWatchFailed: (vm, failedJob, at, events) => {
          const earTile = this.tiles.find((t) => t.id === "ear");
          if (earTile) {
            earTile.progressing = false;
            earTile.degraded = true;
            earTile.message = `FAILED: ${vm.name} (${failedJob})`;
          }
          this.appendLog(
            at,
            `Change Log: Apply Changes FAILED — EAR action: FAILED (BOSH task ${this.boshDeploy.getCurrentTaskId()})`,
            "error",
          );
          this.fireAlert(
            {
              id: `bosh-canary-fail-${vm.id}`,
              name: "bosh instances: failing",
              severity: "critical",
              message: `Error: '${vm.name}' is not running after update. Review logs for failed jobs: ${failedJob}`,
              firedAtSimSeconds: at,
              nodeId: vm.id,
            },
            events,
          );
          this.setCaption(CLOUDFOUNDRY_CAPTIONS.canaryFailedStop(vm.name), at, events);
        },
        onRecreateAgentTimeout: (vm, vmCid, agentId, at, events) => {
          const earTile = this.tiles.find((t) => t.id === "ear");
          if (earTile) {
            earTile.progressing = false;
            earTile.degraded = true;
            earTile.message = `FAILED: ${vm.name} unresponsive agent`;
          }
          const hostName = vm.hostServerId ?? "vSphere host";
          this.appendLog(
            at,
            `Change Log: Apply Changes FAILED — ${vm.name} (${vmCid} / ${agentId}) unresponsive agent`,
            "error",
          );
          this.fireAlert(
            {
              id: `bosh-unresponsive-${vm.id}`,
              name: "bosh instances: unresponsive agent",
              severity: "critical",
              message: `Timed out pinging VM '${vmCid}' with agent '${agentId}' after 600 seconds (${vm.name} on ${hostName}).`,
              firedAtSimSeconds: at,
              nodeId: vm.id,
            },
            events,
          );
          this.setCaption(CLOUDFOUNDRY_CAPTIONS.hostFailureTimeout(vm.name, hostName), at, events);
        },
      },
    });

    this.availability = new AvailabilityTracker(this.cluster.workloads, {
      mode: "instance-ratio",
    });

    // Scenario 3: fire pre-existing Diego capacity KPI warning at t=0.
    if (scenarioId === "insufficient-capacity") {
      const { freeGb, totalGb } = this.computeDiegoMemorySummary();
      this.alerts.push({
        id: "precheck-rep-capacity",
        name: "RepCapacityRemainingMemoryLow",
        severity: "warning",
        message: `Diego KPI rep.CapacityRemainingMemory is low (${freeGb}/${totalGb} GB free across 9 cells).`,
        firedAtSimSeconds: 0,
      });
    }

    this.appendLog(0, `Ops Manager ${this.omFromVersion} | Last install: Cleanup complete ... Exited with 0`);
    this.caption = CLOUDFOUNDRY_CAPTIONS.prechecksStart(
      this.omFromVersion,
      this.omToVersion,
      this.earFromVersion,
      this.earToVersion,
    );

    if (this.mode === "challenge" && scenarioId === "version-traps") {
      this.openTargetVersionDecision(0, []);
    }
  }

  private prepareScenarioSpec(base: ClusterSpec, scenarioId: Id): ClusterSpec {
    if (scenarioId === "insufficient-capacity") {
      for (const m of base.machines) {
        if (m.groupId === "diego_cell") {
          m.capacityCpu = CLOUDFOUNDRY_LESSON_CONFIG.tightCellMemoryGb;
        }
      }
      return base;
    }

    if (scenarioId === "diego-max-in-flight") {
      this.diegoMaxInFlightRule = 2;
      // Add 3 spare Diego cells (1 per AZ) so higher max_in_flight runs cleanly with ample headroom.
      const spareHosts: { id: Id; idx: number; hostId: Id }[] = [
        { id: "diego_cell-9", idx: 9, hostId: "esxi-a1" },
        { id: "diego_cell-10", idx: 10, hostId: "esxi-b1" },
        { id: "diego_cell-11", idx: 11, hostId: "esxi-c1" },
      ];
      for (const s of spareHosts) {
        base.machines.push(
          createVmOnHost({
            id: s.id,
            name: `diego_cell/${s.idx}`,
            role: "worker",
            groupId: "diego_cell",
            hostId: s.hostId,
            capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb,
          }),
        );
      }
      return base;
    }

    return base;
  }

  private computeDiegoMemorySummary(): { freeGb: number; totalGb: number; usedGb: number } {
    let totalGb = 0;
    let usedGb = 0;
    for (const node of this.cluster.nodes) {
      if (node.groupId === "diego_cell") {
        totalGb += node.capacityCpu;
        usedGb += node.allocatedCpu;
      }
    }
    return { totalGb, usedGb, freeGb: Math.max(0, totalGb - usedGb) };
  }

  snapshot(): ClusterSnapshot {
    const groups = this.buildAllGroupStates();
    return {
      simSeconds: this.clock.now,
      platformId: "cloudfoundry",
      platformName: "Cloud Foundry",
      vocabulary: { ...CLOUDFOUNDRY_VOCABULARY },
      fromVersion: this.earFromVersion,
      toVersion: this.earToVersion,
      clusterVersion: this.clusterVersion,
      phases: CF_PHASES.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress: this.computeOverallProgress(),
      finished: this.finished,
      stalled: this.stalled,
      datacenter: cloneDatacenter(this.cluster),
      nodes: cloneNodes(this.cluster.nodes),
      workloads: cloneWorkloads(this.cluster.workloads),
      pods: clonePods(this.cluster.pods),
      components: this.tiles.map((t) => ({ ...t })),
      groups,
      alerts: this.alerts.map((a) => ({ ...a })),
      caption: {
        ...this.caption,
        term: this.caption.term ? { ...this.caption.term } : undefined,
      },
      pendingDecision: this.pendingDecision
        ? {
            id: this.pendingDecision.id,
            prompt: this.pendingDecision.prompt,
            options: this.pendingDecision.options.map((o) => ({ ...o })),
          }
        : undefined,
      operationLog: this.operationLog.map((l) => ({ ...l })),
    };
  }

  private buildAllGroupStates(): UpdateGroupState[] {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    const makeApplianceGroup = (
      id: Id,
      order: number,
      phase: UpdateGroupState["phase"],
    ): UpdateGroupState => {
      const core = this.cluster.groups.find((g) => g.id === id);
      const nodeIds = core ? [...core.nodeIds] : [];
      let updatedCount = 0;
      let updatingCount = 0;
      let degradedCount = 0;
      let currentZone: string | undefined;
      for (const nodeId of nodeIds) {
        const n = nodeById.get(nodeId);
        if (!n) continue;
        if (n.version === this.omToVersion && n.lifecycle === "ready") updatedCount++;
        if (n.lifecycle !== "ready" && n.lifecycle !== "failed") {
          updatingCount++;
          currentZone = n.zone;
        }
        if (n.lifecycle === "failed" || this.cluster.degradedNodeIds.has(n.id)) degradedCount++;
      }
      const res: UpdateGroupState = {
        id,
        name: id,
        nodeIds,
        paused: false,
        maxUnavailable: 1,
        updatedCount,
        updatingCount,
        degradedCount,
        order,
        canaries: 0,
        serial: true,
        phase,
      };
      if (currentZone) res.currentZone = currentZone;
      return res;
    };

    return [
      makeApplianceGroup("ops_manager", 1, this.opsManagerGroupPhase),
      makeApplianceGroup("bosh_director", 2, this.directorGroupPhase),
      ...this.boshDeploy.getGroupStates(),
    ];
  }

  advance(simSeconds: number): SimEvent[] {
    if (simSeconds <= 0 || !Number.isFinite(simSeconds)) return [];
    if (this.finished || this.pendingDecision || this.stalled) return [];

    const events: SimEvent[] = [];
    let remaining = simSeconds;

    while (remaining > 1e-9 && !this.finished && !this.pendingDecision && !this.stalled) {
      const dt = Math.min(1, remaining);
      const prev = this.clock.now;
      const now = this.clock.advance(dt);
      this.stepTick(dt, now, events);
      this.availability.record(now - prev, this.cluster.workloads);
      remaining -= dt;
    }

    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished || this.pendingDecision || this.stalled) return [];

    const collected: SimEvent[] = [];
    const maxSeconds = 30_000;
    let stepped = 0;

    while (stepped < maxSeconds && !this.finished && !this.pendingDecision && !this.stalled) {
      const batch = this.advance(1);
      stepped += 1;
      collected.push(...batch);

      const meaningful = batch.some(
        (e) =>
          e.type === "phase-changed" ||
          e.type === "component-updated" ||
          e.type === "node-lifecycle" ||
          e.type === "node-version" ||
          e.type === "pod-evacuating" ||
          e.type === "pod-pending" ||
          e.type === "alert-fired" ||
          e.type === "decision-required" ||
          e.type === "caption" ||
          e.type === "finished",
      );
      if (meaningful) break;
    }

    return collected;
  }

  act(action: PlayerAction): SimEvent[] {
    if (action.type !== "choose") return [];
    if (!this.pendingDecision || this.pendingDecision.id !== action.decisionId) {
      return [];
    }

    const events: SimEvent[] = [];
    const at = this.clock.now;

    switch (action.decisionId) {
      case "precheck-backup":
        this.handlePrecheckBackupDecision(action.optionId, at, events);
        break;
      case "precheck-capacity-risk":
        this.handlePrecheckCapacityDecision(action.optionId, at, events);
        break;
      case "precheck-singleton-risk":
        this.handlePrecheckSingletonDecision(action.optionId, at, events);
        break;
      case "select-target-version":
        this.handleVersionDecision(action.optionId, at, events);
        break;
      case "review-pending-changes":
        this.handleReviewPendingChangesDecision(action.optionId, at, events);
        break;
      case "configure-diego-max-in-flight":
        this.handleDiegoMaxInFlightDecision(action.optionId, at, events);
        break;
      case "resolve-insufficient-capacity":
        this.handleResolveCapacityDecision(action.optionId, at, events);
        break;
      case "resolve-canary-failure":
        this.handleCanaryFailureDecision(action.optionId, at, events);
        break;
      case "resolve-host-failure":
        this.handleHostFailureDecision(action.optionId, at, events);
        break;
      default:
        break;
    }

    return events;
  }

  score(): ScoreReport {
    const debrief: DebriefEntry[] = [
      {
        title: `Run Summary (Ops Manager ${this.omFromVersion} → ${this.omToVersion}, EAR ${this.earFromVersion} → ${this.earToVersion})`,
        body: this.finished
          ? `Foundation upgrade completed in ${formatSimDuration(this.clock.now)} simulated time across ${this.cluster.nodes.length} VMs on ${this.cluster.servers.length} vSphere hosts.`
          : `Run ended before completion at ${formatSimDuration(this.clock.now)} simulated time.`,
      },
      ...this.decisionLog,
    ];

    const timePenalty = !this.skipUsageServiceErrand ? 10 : 0;
    const report = this.availability.buildScoreReport({
      workloads: this.cluster.workloads,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes,
      debrief,
      finished: this.finished,
      timePenalty,
    });

    const missedSlos = this.cluster.workloads.filter((w) => !report.sloMet[w.id]);
    if (missedSlos.length > 0) {
      report.debrief.push({
        title: "App Availability & SLO Impact",
        body:
          `Missed availability target for: ${missedSlos.map((w) => w.name).join(", ")}. ` +
          `In Cloud Foundry, run >= 2 instances of critical apps and keep enough rep.CapacityRemainingMemory headroom so Diego evacuation finishes well inside 600 s.`,
      });
    } else if (this.finished) {
      report.debrief.push({
        title: "App Availability Target Met",
        body: "All Cloud Foundry app instances (including singleton apps) met their SLOs through Diego evacuation and Gorouter drain_wait.",
      });
    }

    return report;
  }

  // -------------------------------------------------------------------------
  // Stage & tick progression
  // -------------------------------------------------------------------------

  private stepTick(dt: number, at: number, events: SimEvent[]): void {
    // Keep Diego replacement instances ticking even during pre-checks or post-failure pause.
    if (this.stage !== "apply-ear") {
      this.boshDeploy.stepDiegoInstances(dt, at, events);
    }

    switch (this.stage) {
      case "pre-checks":
        this.stepPreChecks(dt, at, events);
        return;
      case "ops-manager":
        this.stepOpsManagerSwap(dt, at, events);
        return;
      case "import-tiles":
        this.stepImportTiles(dt, at, events);
        return;
      case "review-changes":
        return;
      case "apply-director":
        this.stepApplyDirector(dt, at, events);
        return;
      case "apply-ear":
        this.stepApplyEar(dt, at, events);
        return;
      case "errands":
        this.stepErrands(dt, at, events);
        return;
      case "finished":
        return;
    }
  }

  private stepPreChecks(dt: number, at: number, events: SimEvent[]): void {
    this.stageElapsed += dt;

    if (this.precheckStepLogged < 1 && this.stageElapsed >= 15) {
      this.precheckStepLogged = 1;
      this.appendLog(at, "Pre-check: bbr director pre-backup-check & bbr deployment backup");
      this.appendLog(at, "Pre-check: Settings -> Export Installation Settings (passphrase verified)");
    }
    if (this.precheckStepLogged < 2 && this.stageElapsed >= 35) {
      this.precheckStepLogged = 2;
      this.appendLog(at, "Pre-check: Upgrade Planner compatibility verified; GET /api/v0/deployed/certificates OK");
      this.appendLog(at, "Pre-check: Director disk <50% used (>=20 GB free); bosh clean-up --all");
    }
    if (this.precheckStepLogged < 3 && this.stageElapsed >= 60) {
      this.precheckStepLogged = 3;
      this.appendLog(at, "Pre-check: bosh instances --ps, bosh vms --vitals, bosh cck --report, mysql-diag OK");
      const { freeGb, totalGb } = this.computeDiegoMemorySummary();
      this.appendLog(
        at,
        `Pre-check: rep.CapacityRemainingMemory = ${freeGb} GB free / ${totalGb} GB total`,
        this.scenarioId === "insufficient-capacity" ? "warning" : "info",
      );
      if (this.scenarioId === "insufficient-capacity") {
        this.setCaption(CLOUDFOUNDRY_CAPTIONS.precheckCapacityWarning(freeGb, totalGb), at, events);
      }
    }

    if (this.mode === "challenge" && !this.precheckBackupAsked && this.stageElapsed >= 25) {
      this.precheckBackupAsked = true;
      this.stalled = true;
      this.openDecision(
        {
          id: "precheck-backup",
          prompt:
            "Pre-upgrade checklist: BBR backups lock Cloud Controller API (cf push unavailable). How do you handle backups and Export Installation Settings?",
          options: [
            {
              id: "bbr-maintenance-window",
              label: "Run BBR backup + Export Installation in maintenance window (Recommended)",
              detail:
                "Protects Director, blobstore, and Ops Manager passphrase without impacting business-hours cf push.",
            },
            {
              id: "bbr-business-hours",
              label: "Run BBR backup + Export Installation during business hours",
              detail:
                "Safe backup, but Cloud Controller API is unavailable during the BBR backup lock.",
            },
            {
              id: "skip-backup",
              label: "Skip BBR backup and Export Installation to save time",
              detail:
                "Proceed immediately without BBR or installation export (risks unrecoverable state if a host fails).",
            },
          ],
        },
        at,
        events,
      );
      return;
    }

    if (this.stageElapsed >= this.timings.precheckSeconds - 1e-6) {
      if (
        this.mode === "challenge" &&
        this.scenarioId === "insufficient-capacity" &&
        !this.precheckCapacityAsked
      ) {
        this.precheckCapacityAsked = true;
        this.stalled = true;
        const { freeGb, totalGb } = this.computeDiegoMemorySummary();
        this.openDecision(
          {
            id: "precheck-capacity-risk",
            prompt: `rep.CapacityRemainingMemory is critically low (${freeGb}/${totalGb} GB free across 9 cells). What do you do before upgrading?`,
            options: [
              {
                id: "add-diego-cells",
                label: "Add 3 Diego cells first (1 per AZ) to restore headroom",
                detail: "Best choice: adds 24 GB capacity so evacuations never run out of memory.",
              },
              {
                id: "proceed-low-capacity",
                label: "Proceed without adding Diego cells",
                detail: "Evacuation replacements will stay UNCLAIMED and go DOWN after 600 s.",
              },
            ],
          },
          at,
          events,
        );
        return;
      }

      if (
        this.mode === "challenge" &&
        this.scenarioId === "singleton-app" &&
        !this.precheckSingletonAsked
      ) {
        this.precheckSingletonAsked = true;
        this.stalled = true;
        this.openDecision(
          {
            id: "precheck-singleton-risk",
            prompt:
              "Pre-check audit found singleton app legacy-billing (1 instance). Slow startup past the 600 s evacuation timeout will cause downtime. What do you do?",
            options: [
              {
                id: "scale-singleton-2",
                label: "Scale legacy-billing to 2 instances before upgrading",
                detail: "Best choice: guarantees zero downtime even if one instance takes >600 s to start.",
              },
              {
                id: "keep-singleton-1",
                label: "Keep legacy-billing at 1 instance",
                detail: "Relies on replacement becoming healthy within 600 s.",
              },
            ],
          },
          at,
          events,
        );
        return;
      }

      this.enterOpsManagerStage(at, events);
    }
  }

  private enterOpsManagerStage(at: number, events: SimEvent[]): void {
    this.stage = "ops-manager";
    this.stageElapsed = 0;
    this.setPhase("ops-manager", at, events);
    this.opsManagerGroupPhase = "rolling";

    const omTile = this.tiles.find((t) => t.id === "ops-manager");
    if (omTile) {
      omTile.progressing = true;
      omTile.message = `Exporting & deploying ops-manager-vsphere-${this.omToVersion}.ova`;
    }

    const omNode = this.cluster.nodes.find((n) => n.id === "ops_manager-0");
    if (omNode) {
      omNode.targetVersion = this.omToVersion;
      omNode.activity = "stopping old VM";
      const prev = setNodeLifecycleState(this.cluster, omNode, "stopping");
      events.push({ type: "node-lifecycle", at, nodeId: omNode.id, from: prev, to: "stopping" });
      events.push({ type: "group-updated", at, groupId: "ops_manager" });
    }

    this.appendLog(at, "Exporting Installation Settings (passphrase encrypted)");
    this.appendLog(at, `Powering off old Ops Manager ${this.omFromVersion} VM; deploying ops-manager-vsphere-${this.omToVersion}.ova on esxi-a1`);
    this.setCaption(CLOUDFOUNDRY_CAPTIONS.opsManagerSwap(this.omFromVersion, this.omToVersion), at, events);
  }

  private stepOpsManagerSwap(dt: number, at: number, events: SimEvent[]): void {
    this.stageElapsed += dt;
    const total = this.timings.opsManagerSwapSeconds;
    const omNode = this.cluster.nodes.find((n) => n.id === "ops_manager-0");

    if (omNode) {
      if (this.stageElapsed >= total * 0.2 && this.stageElapsed < total * 0.7 && omNode.lifecycle === "stopping") {
        omNode.activity = `deploying OVA ${this.omToVersion}`;
        omNode.progress = 0;
        const prev = setNodeLifecycleState(this.cluster, omNode, "recreating");
        events.push({ type: "node-lifecycle", at, nodeId: omNode.id, from: prev, to: "recreating" });
        events.push({ type: "group-updated", at, groupId: "ops_manager" });
      } else if (omNode.lifecycle === "recreating") {
        omNode.progress = Math.max(0, Math.min(1, (this.stageElapsed - total * 0.2) / (total * 0.5)));
      }

      if (this.stageElapsed >= total * 0.7 && omNode.lifecycle === "recreating") {
        omNode.activity = "Import Existing Installation";
        const prev = setNodeLifecycleState(this.cluster, omNode, "starting");
        events.push({ type: "node-lifecycle", at, nodeId: omNode.id, from: prev, to: "starting" });
        events.push({ type: "group-updated", at, groupId: "ops_manager" });
        this.appendLog(at, "Import Existing Installation complete (do NOT roll back by restarting old VM)");
      }
    }

    if (this.stageElapsed >= total - 1e-6) {
      if (omNode) {
        omNode.version = this.omToVersion;
        omNode.targetVersion = undefined;
        const prev = setNodeLifecycleState(this.cluster, omNode, "ready");
        events.push({ type: "node-version", at, nodeId: omNode.id, version: this.omToVersion });
        events.push({ type: "node-lifecycle", at, nodeId: omNode.id, from: prev, to: "ready" });
        events.push({ type: "group-updated", at, groupId: "ops_manager" });
      }
      this.opsManagerGroupPhase = "done";

      const omTile = this.tiles.find((t) => t.id === "ops-manager");
      if (omTile) {
        omTile.version = this.omToVersion;
        omTile.progressing = false;
        omTile.message = `Running ${this.omToVersion}`;
        events.push({
          type: "component-updated",
          at,
          componentId: omTile.id,
          version: this.omToVersion,
        });
      }

      this.enterImportTilesStage(at, events);
    }
  }

  private enterImportTilesStage(at: number, events: SimEvent[]): void {
    this.stage = "import-tiles";
    this.stageElapsed = 0;
    this.setPhase("import-tiles", at, events);
    this.appendLog(at, `Uploading EAR ${this.earToVersion} tile & stemcell ${this.toStemcell} to Stemcell Library`);
    this.setCaption(CLOUDFOUNDRY_CAPTIONS.importTilesAndStemcells(this.earToVersion, this.toStemcell), at, events);

    if ((this.mode === "challenge" || this.scenarioId === "version-traps") && !this.versionValidated) {
      this.openTargetVersionDecision(at, events);
    }
  }

  private stepImportTiles(dt: number, at: number, events: SimEvent[]): void {
    this.stageElapsed += dt;
    if (this.stageElapsed >= this.timings.importTilesSeconds - 1e-6) {
      this.enterReviewChangesStage(at, events);
    }
  }

  private enterReviewChangesStage(at: number, events: SimEvent[]): void {
    this.stage = "review-changes";
    this.stageElapsed = 0;
    this.setPhase("review-changes", at, events);
    this.setCaption(CLOUDFOUNDRY_CAPTIONS.reviewPendingChanges(this.earToVersion, this.toStemcell), at, events);

    if (!this.reviewCompleted) {
      this.openReviewPendingChangesDecision(at, events);
    }
  }

  private enterApplyDirectorStage(at: number, events: SimEvent[]): void {
    this.stage = "apply-director";
    this.stageElapsed = 0;
    this.setPhase("apply-director", at, events);
    this.directorGroupPhase = "rolling";

    const dirTile = this.tiles.find((t) => t.id === "bosh-director");
    if (dirTile) {
      dirTile.progressing = true;
      dirTile.message = `Updating to ${this.omToVersion} (Director ${CLOUDFOUNDRY_LESSON_CONFIG.boshDirectorVersion})`;
    }

    const dirNode = this.cluster.nodes.find((n) => n.id === "bosh_director-0");
    if (dirNode) {
      dirNode.targetVersion = this.omToVersion;
      dirNode.activity = "updating Director";
      const prev = setNodeLifecycleState(this.cluster, dirNode, "recreating");
      events.push({ type: "node-lifecycle", at, nodeId: dirNode.id, from: prev, to: "recreating" });
      events.push({ type: "group-updated", at, groupId: "bosh_director" });
    }

    this.appendLog(
      at,
      `Apply Changes: BOSH Director (${CLOUDFOUNDRY_LESSON_CONFIG.boshDirectorVersion}, vSphere CPI ${CLOUDFOUNDRY_LESSON_CONFIG.vsphereCpiVersion}) updating first`,
    );
    this.setCaption(
      CLOUDFOUNDRY_CAPTIONS.applyDirector(
        this.omToVersion,
        CLOUDFOUNDRY_LESSON_CONFIG.boshDirectorVersion,
        CLOUDFOUNDRY_LESSON_CONFIG.vsphereCpiVersion,
      ),
      at,
      events,
    );
  }

  private stepApplyDirector(dt: number, at: number, events: SimEvent[]): void {
    this.stageElapsed += dt;
    const total = this.timings.boshDirectorSeconds;
    const dirNode = this.cluster.nodes.find((n) => n.id === "bosh_director-0");
    if (dirNode && dirNode.lifecycle === "recreating") {
      dirNode.progress = Math.max(0, Math.min(1, this.stageElapsed / Math.max(1, total * 0.7)));
      if (this.stageElapsed >= total * 0.7) {
        dirNode.activity = "starting Director jobs";
        const prev = setNodeLifecycleState(this.cluster, dirNode, "starting");
        events.push({ type: "node-lifecycle", at, nodeId: dirNode.id, from: prev, to: "starting" });
        events.push({ type: "group-updated", at, groupId: "bosh_director" });
      }
    }

    if (this.stageElapsed >= total - 1e-6) {
      if (dirNode) {
        dirNode.version = this.omToVersion;
        dirNode.targetVersion = undefined;
        const prev = setNodeLifecycleState(this.cluster, dirNode, "ready");
        events.push({ type: "node-version", at, nodeId: dirNode.id, version: this.omToVersion });
        events.push({ type: "node-lifecycle", at, nodeId: dirNode.id, from: prev, to: "ready" });
        events.push({ type: "group-updated", at, groupId: "bosh_director" });
      }
      this.directorGroupPhase = "done";

      const dirTile = this.tiles.find((t) => t.id === "bosh-director");
      if (dirTile) {
        dirTile.version = this.omToVersion;
        dirTile.progressing = false;
        dirTile.message = `Director ${CLOUDFOUNDRY_LESSON_CONFIG.boshDirectorVersion}, vSphere CPI ${CLOUDFOUNDRY_LESSON_CONFIG.vsphereCpiVersion}`;
        events.push({
          type: "component-updated",
          at,
          componentId: dirTile.id,
          version: this.omToVersion,
        });
      }

      this.enterApplyEarStage(at, events);
    }
  }

  private enterApplyEarStage(at: number, events: SimEvent[]): void {
    this.stage = "apply-ear";
    this.stageElapsed = 0;
    this.setPhase("apply-ear", at, events);

    const earTile = this.tiles.find((t) => t.id === "ear");
    if (earTile) {
      earTile.progressing = true;
      earTile.degraded = false;
      earTile.message = `Deploying ${this.earToVersion} (${this.toStemcell})`;
    }

    this.appendLog(at, `Applying changes to Elastic Application Runtime (${this.earToVersion})`);
    this.setCaption(CLOUDFOUNDRY_CAPTIONS.applyEarStart(this.earToVersion, this.toStemcell), at, events);
    this.boshDeploy.start(at, events);
  }

  private stepApplyEar(dt: number, at: number, events: SimEvent[]): void {
    this.boshDeploy.step(dt, at, events);
    const status = this.boshDeploy.getState();

    if (status === "succeeded") {
      this.enterErrandsStage(at, events);
      return;
    }

    if (status === "failed") {
      if (this.scenarioId === "canary-fails" && !this.canaryFailurePrompted) {
        this.canaryFailurePrompted = true;
        this.openCanaryFailureDecision(at, events);
      } else if (this.scenarioId === "host-failure" && !this.hostFailurePrompted) {
        this.hostFailurePrompted = true;
        this.openHostFailureDecision(at, events);
      }
    }
  }

  private enterErrandsStage(at: number, events: SimEvent[]): void {
    this.stage = "errands";
    this.stageElapsed = 0;
    this.setPhase("errands", at, events);
    this.appendLog(at, "Running post-deploy errand: smoke-tests");
    if (this.skipUsageServiceErrand) {
      this.appendLog(at, "Skipping post-deploy errand: push-usage-service (deselected in Review Pending Changes)");
    } else {
      this.appendLog(
        at,
        "Running post-deploy errand: push-usage-service (known issue: can run for hours in EAR 11.0.5)",
        "warning",
      );
    }
    this.setCaption(CLOUDFOUNDRY_CAPTIONS.errandsStart(this.skipUsageServiceErrand), at, events);
  }

  private stepErrands(dt: number, at: number, events: SimEvent[]): void {
    this.stageElapsed += dt;
    const total = this.skipUsageServiceErrand
      ? this.timings.errandDurationSeconds
      : this.timings.usageServiceLongErrandSeconds;

    if (!this.skipUsageServiceErrand && !this.usageErrandWarned && this.stageElapsed >= 30) {
      this.usageErrandWarned = true;
      this.setCaption(CLOUDFOUNDRY_CAPTIONS.usageServiceSlowWarning(), at, events);
    }

    if (this.stageElapsed >= total - 1e-6) {
      const earTile = this.tiles.find((t) => t.id === "ear");
      if (earTile) {
        earTile.version = this.earToVersion;
        earTile.progressing = false;
        earTile.degraded = false;
        earTile.message = `Running ${this.earToVersion} (${this.toStemcell})`;
        events.push({
          type: "component-updated",
          at,
          componentId: earTile.id,
          version: this.earToVersion,
        });
      }

      this.clusterVersion = this.earToVersion;
      this.finished = true;
      this.stalled = false;
      this.stage = "finished";
      this.appendLog(at, "Cleanup complete ... Exited with 0");
      this.setCaption(
        CLOUDFOUNDRY_CAPTIONS.finishedSuccess(this.omToVersion, this.earToVersion, this.toStemcell),
        at,
        events,
      );
      events.push({ type: "finished", at, success: true });
    }
  }

  // -------------------------------------------------------------------------
  // Decisions & Handlers
  // -------------------------------------------------------------------------

  private openTargetVersionDecision(at: number, events: SimEvent[]): void {
    this.stalled = true;
    this.openDecision(
      {
        id: "select-target-version",
        prompt: `Choose the target Elastic Application Runtime (EAR) upgrade path from ${this.earFromVersion} (with Ops Manager ${this.omFromVersion} → ${this.omToVersion}):`,
        options: [
          {
            id: "ear-11.0.5",
            label: "EAR 11.0.5 (10.4.11 → 11.0.5 in one step; OM 3.3.11 → 11.0.4)",
            detail:
              "Valid Upgrade Planner path (note: Ops Manager 2.5+ can jump to 11.0.4, passing through 2.10.51 if starting below it).",
          },
          {
            id: "ear-11.0.0",
            label: "EAR 11.0.0 (initial 11.0 release)",
            detail: "Attempt to install the initial 11.0.0 EAR release.",
          },
          {
            id: "ear-10.2-skip",
            label: "Jump 10.2.21 → 11.0.5 directly (skip 10.4)",
            detail: "Attempt to skip intermediate minor version 10.4 on the Upgrade Planner path.",
          },
        ],
      },
      at,
      events,
    );
  }

  private openReviewPendingChangesDecision(at: number, events: SimEvent[]): void {
    this.stalled = true;
    const isErrandDemo = this.scenarioId === "errand-runs-hours";
    const options = isErrandDemo && this.mode === "walkthrough"
      ? [
          {
            id: "apply-all-errands",
            label: "Apply Changes (leave all errands enabled, incl. Push Usage Service)",
            detail:
              "BOSH Director (always included) + EAR 11.0.5. Stemcell Jammy 1.9073 recreates every VM. Demonstrates the multi-hour Usage Service errand issue.",
          },
          {
            id: "apply-deselect-usage",
            label: "Apply Changes (deselect Push Usage Service errand)",
            detail:
              "BOSH Director + EAR 11.0.5. Rotate leaf certificates checked; skips Push Usage Service to avoid multi-hour hang.",
          },
        ]
      : [
          {
            id: "apply-deselect-usage",
            label: "Apply Changes (deselect Push Usage Service errand — Recommended)",
            detail:
              "Deploys BOSH Director (always included) + EAR 11.0.5. Diff: stemcell Jammy 1.9073 changed → every VM will be recreated. Leaf cert rotation enabled.",
          },
          {
            id: "apply-all-errands",
            label: "Apply Changes (leave all errands enabled, incl. Push Usage Service)",
            detail:
              "Deploys BOSH Director + EAR 11.0.5 with every default errand enabled (Push Usage Service can run for hours).",
          },
        ];

    this.openDecision(
      {
        id: "review-pending-changes",
        prompt:
          `Review Pending Changes — Staging: BOSH Director (always included) + Elastic Application Runtime (${this.earToVersion}). ` +
          `See Changes: stemcell changed (${this.toStemcell}) → every VM will be recreated. Confirm errands and Apply Changes:`,
        options,
      },
      at,
      events,
    );
  }

  private openDiegoMaxInFlightDecision(at: number, events: SimEvent[]): void {
    this.stalled = true;
    const cellCount =
      this.cluster.groups.find((g) => g.id === "diego_cell")?.nodeIds.length ?? 9;
    this.openDecision(
      {
        id: "configure-diego-max-in-flight",
        prompt: `Configure diego_cell max_in_flight (${cellCount} cells across 3 AZs) via Ops Manager API / om configure-product:`,
        options: [
          {
            id: "max-4-pct",
            label: "4% (EAR 11.0 default — 1 cell per AZ here)",
            detail: "Computes max(1, floor(azCells * 4%)) = 1 per AZ; safe default headroom.",
          },
          {
            id: "max-1",
            label: "1 (explicit serial per AZ)",
            detail: "Always updates 1 cell per AZ regardless of cell count.",
          },
          {
            id: "max-2-per-az",
            label: "2 per AZ (or 20%+ in large foundations)",
            detail:
              cellCount > 9
                ? "Halves Diego rollout batches using the spare cell headroom."
                : "Doubles concurrency, risking insufficient memory on 9 cells without spare headroom.",
          },
        ],
      },
      at,
      events,
    );
  }

  private openInsufficientCapacityDecision(vm: NodeState, at: number, events: SimEvent[]): void {
    this.stalled = true;
    this.openDecision(
      {
        id: "resolve-insufficient-capacity",
        prompt: `${vm.name} hit the 600 s evacuation timeout with UNCLAIMED instances ("insufficient resources: memory") and apps went DOWN. How do you fix capacity?`,
        options: [
          {
            id: "add-3-cells",
            label: "Add 3 Diego cells (1 per AZ) and continue Apply Changes",
            detail: "Adds spare memory across z1/z2/z3 so pending instances start immediately.",
          },
          {
            id: "continue-no-capacity",
            label: "Continue without adding cells",
            detail: "Leaves 4% (minimum 1 per AZ) with tight headroom; future cells risk more outages.",
          },
        ],
      },
      at,
      events,
    );
  }

  private openCanaryFailureDecision(at: number, events: SimEvent[]): void {
    this.stalled = true;
    this.openDecision(
      {
        id: "resolve-canary-failure",
        prompt:
          "Apply Changes failed on diego_cell/0 canary ('is not running after update. Review logs for failed jobs: rep'). Earlier groups are on 11.0.5; remaining cells untouched. Next step?",
        options: [
          {
            id: "fix-and-apply-again",
            label: "Fix configuration and click Apply Changes again",
            detail:
              "Best choice: pending changes are retained; BOSH updates diego_cell/0 again and continues through remaining cells and groups.",
          },
          {
            id: "skip-drain",
            label: "Retry with --skip-drain",
            detail: "Skips job drain scripts during update.",
          },
          {
            id: "rollback-old-om",
            label: "Roll back by powering on the old Ops Manager 3.3.11 VM",
            detail: "Boot the previous Ops Manager VM to revert changes.",
          },
        ],
      },
      at,
      events,
    );
  }

  private openHostFailureDecision(at: number, events: SimEvent[]): void {
    this.stalled = true;
    this.openDecision(
      {
        id: "resolve-host-failure",
        prompt:
          "esxi-b2 failed while recreating diego_cell/4 ('Timed out pinging VM ... after 600 seconds', state 'unresponsive agent'). What do you do?",
        options: [
          {
            id: "bosh-cck-recreate",
            label: "Run bosh cck → Recreate VM (places on healthy host esxi-b3), then Apply Changes",
            detail:
              "Best choice: recreates the VM on healthy esxi-b3 in z2 and resumes Apply Changes from where it stopped (VM Recreate Threshold 24 h).",
          },
          {
            id: "wait-resurrector",
            label: "Wait for BOSH Resurrector to recover diego_cell/4",
            detail: "Wait for automatic resurrection instead of running bosh cck.",
          },
          {
            id: "click-revert",
            label: "Click Revert on the Ops Manager dashboard",
            detail: "Discard pending changes in Ops Manager.",
          },
        ],
      },
      at,
      events,
    );
  }

  private handlePrecheckBackupDecision(optionId: Id, at: number, events: SimEvent[]): void {
    this.pendingDecision = undefined;
    this.stalled = false;

    if (optionId === "bbr-maintenance-window") {
      this.backupDone = true;
      this.appendLog(at, "BBR backup + Installation Settings export completed in maintenance window");
      this.decisionLog.push({
        title: "Pre-check: BBR Backup & Export (Maintenance Window)",
        body: "Completed BBR Director/EAR backups and Installation Settings export in a maintenance window with zero business-hours Cloud Controller API impact.",
      });
    } else if (optionId === "bbr-business-hours") {
      this.backupDone = true;
      this.appendLog(at, "BBR backup lock: Cloud Controller API temporarily unavailable during backup", "warning");
      this.decisionLog.push({
        title: "Pre-check: BBR Backup During Business Hours",
        body: "Backed up with BBR during business hours; Cloud Controller API (cf push) was unavailable during the BBR backup lock.",
      });
    } else {
      this.skippedBackup = true;
      this.mistakes.push({
        decisionId: "precheck-backup",
        note: "Skipped BBR backup and Export Installation Settings during pre-checks.",
      });
      this.appendLog(at, "Skipped BBR backup and Export Installation Settings", "warning");
      this.decisionLog.push({
        title: "Pre-check: Skipped BBR Backup (Mistake)",
        body: "Started without a BBR backup or exported installation settings — if a Director/host failure occurs, recovery is severely hindered.",
      });
    }
  }

  private handlePrecheckCapacityDecision(optionId: Id, at: number, events: SimEvent[]): void {
    this.pendingDecision = undefined;
    this.stalled = false;

    if (optionId === "add-diego-cells") {
      this.addSpareDiegoCells(at, events, CLOUDFOUNDRY_LESSON_CONFIG.tightCellMemoryGb);
      this.resolveAlert("precheck-rep-capacity", at, events);
      this.decisionLog.push({
        title: "Pre-check: Added 3 Diego Cells Before Upgrade",
        body: "Best choice! Caught low rep.CapacityRemainingMemory and added 1 cell per AZ before upgrading, preventing DOWN instances.",
      });
    } else {
      this.mistakes.push({
        decisionId: "precheck-capacity-risk",
        note: "Ignored low rep.CapacityRemainingMemory warning and started upgrade without adding cells.",
      });
      this.decisionLog.push({
        title: "Pre-check: Ignored Low Diego Capacity Warning",
        body: "Proceeded with low rep.CapacityRemainingMemory; Diego evacuations failed with 'insufficient resources: memory'.",
      });
    }
  }

  private handlePrecheckSingletonDecision(optionId: Id, at: number, events: SimEvent[]): void {
    this.pendingDecision = undefined;
    this.stalled = false;

    if (optionId === "scale-singleton-2") {
      scaleWorkload(
        "legacy-billing",
        2,
        at,
        this.cluster,
        { terminatingSeconds: 10, startingSeconds: this.timings.instanceStartSeconds },
        events,
        this.rng,
      );
      this.boshDeploy.setSlowAppStart("legacy-billing", undefined);
      this.decisionLog.push({
        title: "Pre-check: Scaled legacy-billing to 2 Instances",
        body: "Best choice! Scaling the singleton app to 2 instances prevented downtime even if one instance takes longer than 600 s to start.",
      });
    } else {
      this.mistakes.push({
        decisionId: "precheck-singleton-risk",
        note: "Left legacy-billing at 1 instance despite singleton availability risk.",
      });
      this.decisionLog.push({
        title: "Pre-check: Left Singleton App at 1 Instance",
        body: "Single-instance apps suffer an outage whenever their replacement takes longer than the 600 s evacuation timeout.",
      });
    }
  }

  private handleVersionDecision(optionId: Id, at: number, events: SimEvent[]): void {
    if (optionId === "ear-11.0.0") {
      this.mistakes.push({
        decisionId: "select-target-version",
        note: 'Attempted to upgrade to EAR 11.0.0 ("Do not upgrade to 11.0.0. Upgrade directly to 11.0.1 or later.").',
      });
      this.decisionLog.push({
        title: "Version Choice: EAR 11.0.0 Refused",
        body: 'EAR 11.0.0 was refused per release notes: "Do not upgrade to 11.0.0. Upgrade directly to 11.0.1 or later."',
      });
      this.appendLog(
        at,
        'Refused EAR 11.0.0: "Do not upgrade to 11.0.0. Upgrade directly to 11.0.1 or later."',
        "error",
      );
      this.fireAlert(
        {
          id: "version-refused-1100",
          name: "UnsupportedTargetVersion",
          severity: "critical",
          message: "Do not upgrade to 11.0.0. Upgrade directly to 11.0.1 or later.",
          firedAtSimSeconds: at,
        },
        events,
      );
      this.setCaption(CLOUDFOUNDRY_CAPTIONS.versionRejected1100(), at, events);
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    if (optionId === "ear-10.2-skip") {
      this.mistakes.push({
        decisionId: "select-target-version",
        note: "Attempted to skip minor versions (10.2.21 → 11.0.5); Upgrade Planner requires stepping through 10.4.11.",
      });
      this.decisionLog.push({
        title: "Version Choice: Minor Skip (10.2 → 11.0) Refused",
        body: "Skipping EAR minor versions was refused. Broadcom Upgrade Planner requires 10.2.21 → 10.4.11 → 11.0.5 (each EAR hop in its own Apply Changes).",
      });
      this.appendLog(
        at,
        "Refused 10.2.21 -> 11.0.5: Do not skip minor versions (Upgrade Planner path goes through 10.4.11)",
        "error",
      );
      this.fireAlert(
        {
          id: "version-refused-skip",
          name: "MinorVersionSkipBlocked",
          severity: "critical",
          message: "Cannot jump 10.2.21 → 11.0.5 directly; Upgrade Planner path is 10.2.21 → 10.4.11 → 11.0.5.",
          firedAtSimSeconds: at,
        },
        events,
      );
      this.setCaption(CLOUDFOUNDRY_CAPTIONS.versionRejectedMinorSkip(), at, events);
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    if (optionId === "ear-11.0.5") {
      this.versionValidated = true;
      this.pendingDecision = undefined;
      this.stalled = false;
      this.resolveAlert("version-refused-1100", at, events);
      this.resolveAlert("version-refused-skip", at, events);
      this.decisionLog.push({
        title: "Version Choice: EAR 10.4.11 → 11.0.5 (Valid)",
        body: "Selected valid single-step Upgrade Planner path 10.4.11 → 11.0.5 with Ops Manager 3.3.11 → 11.0.4.",
      });
      this.appendLog(at, `Validated Upgrade Planner path: OM ${this.omToVersion}, EAR ${this.earToVersion}`);
      if (this.stage === "pre-checks") {
        this.caption = CLOUDFOUNDRY_CAPTIONS.prechecksStart(
          this.omFromVersion,
          this.omToVersion,
          this.earFromVersion,
          this.earToVersion,
        );
      }
    }
  }

  private handleReviewPendingChangesDecision(optionId: Id, at: number, events: SimEvent[]): void {
    this.reviewCompleted = true;
    this.pendingDecision = undefined;
    this.stalled = false;

    if (optionId === "apply-all-errands") {
      this.skipUsageServiceErrand = false;
      if (this.mode === "challenge") {
        this.mistakes.push({
          decisionId: "review-pending-changes",
          note: "Left Push Usage Service errand enabled in EAR 11.0.5 (known issue: runs for hours).",
        });
      }
      this.decisionLog.push({
        title: "Review Pending Changes: Left Push Usage Service Enabled",
        body: "Known issue in EAR 11.0.0–11.0.5: Push Usage Service can run for hours after deploy; deselecting it avoids the delay.",
      });
    } else {
      this.skipUsageServiceErrand = true;
      this.decisionLog.push({
        title: "Review Pending Changes: Deselected Push Usage Service",
        body: "Verified BOSH Director + EAR 11.0.5 diff (stemcell Jammy 1.9073 recreates every VM) and deselected Push Usage Service to save hours.",
      });
    }

    this.appendLog(
      at,
      `Review Pending Changes confirmed: BOSH Director + EAR ${this.earToVersion}, Leaf Cert Rotation=${this.rotateLeafCerts}, SkipUsageService=${this.skipUsageServiceErrand}`,
    );

    if (
      this.mode === "challenge" &&
      !this.maxInFlightConfigured &&
      (this.scenarioId === "happy-path" || this.scenarioId === "diego-max-in-flight")
    ) {
      this.openDiegoMaxInFlightDecision(at, events);
      return;
    }

    this.enterApplyDirectorStage(at, events);
  }

  private handleDiegoMaxInFlightDecision(optionId: Id, at: number, events: SimEvent[]): void {
    this.maxInFlightConfigured = true;
    this.pendingDecision = undefined;
    this.stalled = false;

    const cellCount =
      this.cluster.groups.find((g) => g.id === "diego_cell")?.nodeIds.length ?? 9;

    if (optionId === "max-2-per-az") {
      this.diegoMaxInFlightRule = 2;
      this.boshDeploy.setGroupMaxInFlight("diego_cell", 2);
      if (cellCount <= 9) {
        this.mistakes.push({
          decisionId: "configure-diego-max-in-flight",
          note: "Set diego_cell max_in_flight=2 per AZ without adding spare cells first, causing memory shortages.",
        });
      }
      this.decisionLog.push({
        title: "Diego max_in_flight: Set 2 per AZ",
        body:
          cellCount > 9
            ? "Good call: spare Diego cells provided enough headroom to update 2 cells per AZ in parallel and finish much faster."
            : "Too aggressive for 9 cells at ~24% headroom: 2 cells evacuating per AZ risked memory exhaustion.",
      });
    } else if (optionId === "max-1") {
      this.diegoMaxInFlightRule = 1;
      this.boshDeploy.setGroupMaxInFlight("diego_cell", 1);
      if (this.scenarioId === "diego-max-in-flight") {
        this.mistakes.push({
          decisionId: "configure-diego-max-in-flight",
          note: "Kept max_in_flight=1 despite 3 spare Diego cells added for faster rollout.",
        });
      }
      this.decisionLog.push({
        title: "Diego max_in_flight: Set 1 per AZ",
        body: "Safe serial per-AZ rollout (note: 4% default scales automatically on larger foundations, unlike hardcoded 1).",
      });
    } else {
      this.diegoMaxInFlightRule = "4%";
      this.boshDeploy.setGroupMaxInFlight("diego_cell", "4%");
      this.decisionLog.push({
        title: "Diego max_in_flight: Kept EAR 11.0 Default (4%)",
        body: "Used EAR 11.0 default 4% (minimum 1 per AZ here, scaling to 8 of 200 cells in large foundations).",
      });
    }

    this.enterApplyDirectorStage(at, events);
  }

  private handleResolveCapacityDecision(optionId: Id, at: number, events: SimEvent[]): void {
    this.pendingDecision = undefined;
    this.stalled = false;

    if (optionId === "add-3-cells") {
      this.addSpareDiegoCells(at, events, CLOUDFOUNDRY_LESSON_CONFIG.tightCellMemoryGb);
      this.boshDeploy.stepDiegoInstances(0, at, events);
      this.resolveAlert("precheck-rep-capacity", at, events);
      this.decisionLog.push({
        title: "Capacity Recovery: Added 3 Diego Cells",
        body: "Added 1 Diego cell per AZ; UNCLAIMED app instances immediately scheduled onto the new cells.",
      });
    } else {
      if (this.mode === "challenge") {
        this.mistakes.push({
          decisionId: "resolve-insufficient-capacity",
          note: "Continued without adding Diego cells after insufficient resources: memory outage.",
        });
      }
      this.decisionLog.push({
        title: "Capacity: Continued Without Adding Cells",
        body: "Note: 4% is already the minimum 1 cell per AZ, so only adding Diego cells resolves insufficient capacity.",
      });
    }
  }

  private handleCanaryFailureDecision(optionId: Id, at: number, events: SimEvent[]): void {
    if (optionId === "rollback-old-om") {
      this.mistakes.push({
        decisionId: "resolve-canary-failure",
        note: "Attempted unsupported rollback by powering on the old Ops Manager VM.",
      });
      this.decisionLog.push({
        title: "Canary Failure: Rejected Old Ops Manager Rollback",
        body: "Docs explicitly warn: Do not roll back by restarting the old Ops Manager VM. Fix the issue and click Apply Changes again.",
      });
      this.appendLog(
        at,
        "Refused: Do not roll back by restarting the old Ops Manager VM.",
        "error",
      );
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    if (optionId === "skip-drain") {
      this.mistakes.push({
        decisionId: "resolve-canary-failure",
        note: "Tried --skip-drain on a failing rep canary; skipping drain does not fix job startup failures.",
      });
      this.decisionLog.push({
        title: "Canary Failure: --skip-drain Doesn't Help",
        body: "diego_cell/0 failed during rep job startup/watch — --skip-drain skips evacuations without fixing the job.",
      });
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    this.pendingDecision = undefined;
    this.stalled = false;
    this.resolveAlert("bosh-canary-fail-diego_cell-0", at, events);

    const earTile = this.tiles.find((t) => t.id === "ear");
    if (earTile) {
      earTile.degraded = false;
      earTile.progressing = true;
      earTile.message = `Resuming ${this.earToVersion} (${this.toStemcell})`;
    }

    this.boshDeploy.clearWatchFailure("diego_cell-0");
    this.appendLog(at, "Configuration fixed; clicking Apply Changes again (pending changes retained)");
    this.decisionLog.push({
      title: "Canary Failure: Fixed & Re-ran Apply Changes",
      body: "Best choice! Pending changes were retained; diego_cell/0 updated cleanly on retry and the remaining cells rolled out.",
    });
    this.boshDeploy.resume(at, events);
  }

  private handleHostFailureDecision(optionId: Id, at: number, events: SimEvent[]): void {
    if (optionId === "wait-resurrector") {
      this.mistakes.push({
        decisionId: "resolve-host-failure",
        note: "Waited for BOSH Resurrector during a deploy on a failed ESXi host.",
      });
      this.decisionLog.push({
        title: "Host Failure: Waited for Resurrector (Blocked)",
        body: 'Resurrector cannot run during a deploy ("Unable to get deployment lock, maybe a deployment is in progress") and cannot recover VMs on a failed ESXi host without vSphere HA.',
      });
      this.appendLog(
        at,
        'Resurrector: "Unable to get deployment lock, maybe a deployment is in progress"',
        "warning",
      );
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    if (optionId === "click-revert") {
      this.mistakes.push({
        decisionId: "resolve-host-failure",
        note: "Clicked Revert expecting a software rollback; Revert only discards staged changes.",
      });
      this.decisionLog.push({
        title: "Host Failure: Revert Is Not a Rollback",
        body: "Ops Manager's Revert button only discards staged changes back to the last successful installation — it does NOT roll back already-updated VMs.",
      });
      this.appendLog(at, "Note: Revert discards staged changes only — it is not a software rollback", "warning");
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    this.pendingDecision = undefined;
    this.stalled = false;
    this.resolveAlert("bosh-unresponsive-diego_cell-4", at, events);

    // bosh cck -> Recreate VM places diego_cell/4 onto healthy host esxi-b3 in z2.
    const cell4 = this.cluster.nodes.find((n) => n.id === "diego_cell-4");
    if (cell4) {
      cell4.hostServerId = "esxi-b3";
      markNodeDegraded(this.cluster, cell4.id, false);
      setNodeLifecycleState(this.cluster, cell4, "ready");
    }

    const earTile = this.tiles.find((t) => t.id === "ear");
    if (earTile) {
      earTile.degraded = false;
      earTile.progressing = true;
      earTile.message = `Resuming ${this.earToVersion} (${this.toStemcell})`;
    }

    this.boshDeploy.clearRecreateFailure("diego_cell-4");
    this.appendLog(at, "bosh cck: Selected 'Recreate VM' for diego_cell/4 -> placed on healthy host esxi-b3 (z2)");
    this.appendLog(at, "Clicking Apply Changes again (OM 3.3+ VM Recreate Threshold 24h resumes where stopped)");

    if (this.skippedBackup) {
      this.decisionLog.push({
        title: "Host Failure Recovery (Without BBR Backup)",
        body: "Recovered diego_cell/4 via bosh cck → Recreate VM onto esxi-b3, though lacking a BBR backup added severe operational risk.",
      });
    } else {
      this.decisionLog.push({
        title: "Host Failure: bosh cck → Recreate VM + Apply Changes",
        body: "Best choice! Recreated diego_cell/4 onto healthy host esxi-b3 and resumed Apply Changes cleanly from where it stopped.",
      });
    }
    this.boshDeploy.resume(at, events);
  }

  private addSpareDiegoCells(at: number, events: SimEvent[], cellMemoryGb: number): void {
    const baseIdx = 9 + this.spareCellsAddedCount * 3;
    const additions: { id: Id; name: string; hostId: Id }[] = [
      { id: `diego_cell-${baseIdx}`, name: `diego_cell/${baseIdx}`, hostId: "esxi-a1" },
      { id: `diego_cell-${baseIdx + 1}`, name: `diego_cell/${baseIdx + 1}`, hostId: "esxi-b1" },
      { id: `diego_cell-${baseIdx + 2}`, name: `diego_cell/${baseIdx + 2}`, hostId: "esxi-c1" },
    ];
    this.spareCellsAddedCount++;

    const coreGroup = this.cluster.groups.find((g) => g.id === "diego_cell");
    for (const add of additions) {
      const spec = createVmOnHost({
        id: add.id,
        name: add.name,
        role: "worker",
        groupId: "diego_cell",
        hostId: add.hostId,
        capacityCpu: cellMemoryGb,
      });
      const node: NodeState = {
        id: spec.id,
        name: spec.name,
        role: spec.role,
        groupId: spec.groupId,
        lifecycle: "ready",
        schedulable: true,
        version: this.earFromVersion,
        power: "on",
        healthLed: "green",
        capacityCpu: spec.capacityCpu,
        allocatedCpu: 0,
        hostServerId: spec.hostServerId,
        zone: spec.zone,
      };
      this.cluster.nodes.push(node);
      this.cluster.nodeRackById.set(node.id, spec.rackId);
      coreGroup?.nodeIds.push(node.id);
      this.boshDeploy.registerNewVm(node.id, "diego_cell");
    }

    recomputeNodeAllocations(this.cluster);
    recomputeWorkloadAvailability(this.cluster);
    events.push({ type: "group-updated", at, groupId: "diego_cell" });
    this.appendLog(at, `Added 3 spare Diego cells (${additions.map((a) => a.name).join(", ")}) across z1/z2/z3`);
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private appendLog(at: number, text: string, level: LogLine["level"] = "info"): void {
    this.operationLog.push({ at, text, level });
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.shift();
    }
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

  private openDecision(decision: Decision, at: number, events: SimEvent[]): void {
    this.pendingDecision = decision;
    events.push({ type: "decision-required", at, decision });
  }

  private computeOverallProgress(): number {
    if (this.finished) return 1;
    switch (this.stage) {
      case "pre-checks":
        return 0.03;
      case "ops-manager":
        return 0.06 + Math.min(1, this.stageElapsed / Math.max(1, this.timings.opsManagerSwapSeconds)) * 0.08;
      case "import-tiles":
        return 0.16;
      case "review-changes":
        return 0.18;
      case "apply-director":
        return 0.20 + Math.min(1, this.stageElapsed / Math.max(1, this.timings.boshDirectorSeconds)) * 0.08;
      case "apply-ear": {
        const earNodes = this.cluster.nodes.filter(
          (n) => n.groupId !== "ops_manager" && n.groupId !== "bosh_director",
        );
        const total = Math.max(1, earNodes.length);
        const progressUnits = earNodes.reduce((sum, n) => {
          if (n.version === this.earToVersion && n.lifecycle === "ready") return sum + 1;
          if (n.lifecycle !== "ready") return sum + 0.4;
          return sum;
        }, 0);
        return Math.min(0.92, 0.28 + (progressUnits / total) * 0.64);
      }
      case "errands":
        return 0.94;
      case "finished":
        return 1;
    }
  }
}
