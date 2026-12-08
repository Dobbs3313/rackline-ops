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
  type DisruptionConditionSnapshot,
  DisruptionMonitor,
  evictDrainablePods,
  formatSimDuration,
  markNodeDegraded,
  type MistakeRecord,
  placeInitialPods,
  type PodTimingConfig,
  scaleWorkload,
  SeededRng,
  setNodeLifecycleState,
  SimClock,
  stepPods,
} from "../../core";
import type {
  AlertState,
  Caption,
  ClusterSnapshot,
  ClusterSpec,
  Decision,
  Id,
  LessonDefinition,
  Mode,
  NodeState,
  PhaseInfo,
  PlatformVocabulary,
  PlayerAction,
  ScoreReport,
  SimEvent,
  Simulation,
} from "../../core/contracts";
import { OPENSHIFT_CAPTIONS } from "./captions";
import {
  createOperators,
  type InternalOperator,
  OPERATOR_RUNLEVELS,
  resetOperatorsForTarget,
} from "./operators";

export const OPENSHIFT_VOCABULARY: PlatformVocabulary = {
  node: "Node",
  group: "MachineConfigPool",
  component: "ClusterOperator",
  drain: "Drain",
  disruptionRule: "PodDisruptionBudget",
};

export interface OpenShiftTimingConfig extends PodTimingConfig {
  precheckSeconds: number;
  cvoResolveSeconds: number;
  cvoSelfUpdateSeconds: number;
  cordonSeconds: number;
  drainTimeoutSeconds: number;
  drainRetryShortSeconds: number;
  drainRetryLongSeconds: number;
  drainRetryLongAfterSeconds: number;
  pdbAtLimitAlertSeconds: number;
  pdbLimitAlertSeconds: number;
  drainDegradedSeconds: number;
  writeOsSeconds: number;
  rebootSeconds: number;
  postSeconds: number;
  notReadySeconds: number;
  canaryVerifySeconds: number;
  eusPauseBetweenHopsSeconds: number;
}

// TODO(facts): Bare-metal Gen11 POST durations, per-step CVO durations, and exact
// hardware-fault remediation sequences are not specified in docs/openshift-upgrade-facts.md;
// kept generic and configurable (default 12 min reboot + POST).
export const DEFAULT_OPENSHIFT_TIMINGS: OpenShiftTimingConfig = {
  ...DEFAULT_POD_TIMING,
  precheckSeconds: 120,
  cvoResolveSeconds: 120,
  cvoSelfUpdateSeconds: 120,
  cordonSeconds: 10,
  drainTimeoutSeconds: 90,
  drainRetryShortSeconds: 60,
  drainRetryLongSeconds: 300,
  drainRetryLongAfterSeconds: 600,
  pdbAtLimitAlertSeconds: 3600,
  pdbLimitAlertSeconds: 900,
  drainDegradedSeconds: 3600,
  writeOsSeconds: 120,
  rebootSeconds: 120,
  postSeconds: 600,
  notReadySeconds: 30,
  canaryVerifySeconds: 300,
  eusPauseBetweenHopsSeconds: 180,
};

type InternalNodePhase =
  | "idle"
  | "cordoned"
  | "draining"
  | "updating"
  | "rebooting"
  | "post"
  | "not-ready"
  | "failed"
  | "done";

interface NodeUpdateTracker {
  nodeId: Id;
  phase: InternalNodePhase;
  phaseRemaining: number;
  targetVersion: string;
  // Drain retry state machine (90s attempt -> 1m/5m backoff -> 1h MCCDrainError).
  drainElapsed: number;
  drainAttemptRemaining: number;
  drainBackoffRemaining: number;
  drainInBackoff: boolean;
  drainBlockedEmitted: boolean;
  drain1hDegradedFired: boolean;
  // Hardware fault injection (Scenario 4).
  failDuringPost: boolean;
  postFailureAtElapsed: number;
  postElapsed: number;
}

type Stage =
  | "pre-checks"
  | "cvo-resolve"
  | "cvo-self-update"
  | "operators"
  | "nodes"
  | "canary-verify"
  | "eus-between-hops"
  | "finished";

const STANDARD_PHASES: PhaseInfo[] = [
  { id: "pre-checks", label: "Pre-checks" },
  { id: "cvo-resolve", label: "CVO & Release" },
  { id: "operators", label: "ClusterOperators" },
  { id: "nodes", label: "Node Updates" },
  { id: "cluster-completed", label: "CV Completed (Workers)" },
];

const EUS_PHASES: PhaseInfo[] = [
  { id: "pre-checks", label: "Pre-checks" },
  { id: "hop1-cvo", label: "Hop 1: 4.21 CVO" },
  { id: "hop1-operators", label: "Hop 1: Operators" },
  { id: "hop1-nodes", label: "Hop 1: Masters → 4.21" },
  { id: "hop2-cvo", label: "Hop 2: 4.22 CVO" },
  { id: "hop2-operators", label: "Hop 2: Operators" },
  { id: "hop2-nodes", label: "Hop 2: Masters → 4.22" },
  { id: "workers-final", label: "Workers 4.20 → 4.22" },
];

function parseMinor(version: string): { major: number; minor: number } | undefined {
  const match = /^(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

function isMinorSkip(fromVersion: string, toVersion: string): boolean {
  const from = parseMinor(fromVersion);
  const to = parseMinor(toVersion);
  if (!from || !to) return false;
  if (from.major !== to.major) return false;
  return to.minor - from.minor > 1;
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
    })),
  };
}

export interface OpenShiftSimOptions {
  timings?: Partial<OpenShiftTimingConfig>;
  upgradeableFalseOperators?: Id[];
}

export class OpenShiftSimulation implements Simulation {
  readonly mode: Mode;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly timings: OpenShiftTimingConfig;
  private readonly cluster: CoreCluster;
  private readonly operators: InternalOperator[];
  private readonly availability: AvailabilityTracker;
  private readonly disruptionMonitor: DisruptionMonitor;
  private readonly fromVersion: string;
  private readonly finalTargetVersion: string;
  private readonly channel: string;
  private readonly phases: PhaseInfo[];
  private readonly nodeTrackers = new Map<Id, NodeUpdateTracker>();
  private readonly alerts: AlertState[] = [];
  private readonly mistakes: MistakeRecord[] = [];
  private readonly decisionLog: { title: string; body: string }[] = [];
  private readonly upgradeableFalseOperators: Set<Id>;

  private activeTargetVersion: string;
  private clusterVersion: string;
  private currentPhaseId: Id = "pre-checks";
  private stage: Stage = "pre-checks";
  private stageRemaining: number;
  private currentRunlevelIndex = 0;
  private eusHop: 1 | 2 = 1;
  private eusWorkersPhaseStarted = false;
  private clusterVersionCompletedReported = false;
  private finished = false;
  private stalled = false;
  private pendingDecision?: Decision;
  private caption: Caption;

  // Challenge & precheck state flags
  private challengeVersionChosen = false;
  private challengeRolloutChosen = false;
  private challengeCapacityChosen = false;
  private challengeCanaryChosen = false;
  private precheckPdbDecided = false;
  private precheckPdbFixed = false;
  private canaryVerifyElapsed = 0;
  private eusPauseElapsed = 0;
  private workersUnpausedForCanary = false;
  private haltedGroupIds = new Set<Id>();

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
    options: OpenShiftSimOptions = {},
  ) {
    this.mode = mode;
    this.scenarioId = scenarioId;
    this.rng = new SeededRng(seed);
    this.timings = { ...DEFAULT_OPENSHIFT_TIMINGS, ...options.timings };
    this.upgradeableFalseOperators = new Set(options.upgradeableFalseOperators ?? []);

    const spec = this.prepareScenarioSpec(cloneSpec(lesson.cluster), scenarioId);
    this.fromVersion = spec.fromVersion;
    this.finalTargetVersion = spec.toVersion;
    this.channel = spec.channel ?? "stable-4.22";
    this.activeTargetVersion = scenarioId === "control-plane-only" ? "4.21.0" : spec.toVersion;
    this.clusterVersion = spec.fromVersion;
    this.phases =
      scenarioId === "control-plane-only"
        ? EUS_PHASES.map((p) => ({ ...p }))
        : STANDARD_PHASES.map((p) => ({ ...p }));

    this.cluster = buildCoreCluster(spec);
    const pinned: Record<Id, Id> = scenarioId === "pdb-blocks-drain" ? { postgres: "worker-0" } : {};
    // Place largest workloads first on tight clusters so initial 6-node placement packs cleanly.
    if (scenarioId === "insufficient-capacity") {
      this.cluster.workloads.sort((a, b) => b.cpuPerReplica - a.cpuPerReplica);
    }
    placeInitialPods(this.cluster, pinned);

    this.operators = createOperators(this.fromVersion, this.rng);
    for (const opId of this.upgradeableFalseOperators) {
      const op = this.operators.find((o) => o.state.id === opId);
      if (op) {
        op.state.message = "Upgradeable=False (AdminAckRequired)";
      }
    }

    this.availability = new AvailabilityTracker(this.cluster.workloads);
    this.disruptionMonitor = new DisruptionMonitor(this.cluster.workloads, {
      atLimitSeconds: this.timings.pdbAtLimitAlertSeconds,
      belowLimitSeconds: this.timings.pdbLimitAlertSeconds,
      // Steady-state blocking PDBs (e.g., 1 replica with minAvailable 1) have fired for hours pre-upgrade.
      preExistingAtLimitSeconds: this.timings.pdbAtLimitAlertSeconds + 7200,
    });
    this.seedInitialDisruptionAlerts();
    this.initNodeTrackers();

    this.stageRemaining = this.timings.precheckSeconds;
    this.caption = OPENSHIFT_CAPTIONS.prechecksStart(
      this.fromVersion,
      this.finalTargetVersion,
      this.channel,
    );

    if (this.mode === "challenge") {
      this.openChallengeVersionDecision([]);
    }
  }

  private prepareScenarioSpec(base: ClusterSpec, scenarioId: Id): ClusterSpec {
    if (scenarioId === "happy-path") {
      const pg = base.workloads.find((w) => w.id === "postgres");
      if (pg) pg.replicas = 2;
      return base;
    }

    if (scenarioId === "pdb-blocks-drain") {
      const pg = base.workloads.find((w) => w.id === "postgres");
      if (pg) {
        pg.replicas = 1;
        pg.disruption = { kind: "minAvailable", value: 1 };
      }
      return base;
    }

    if (scenarioId === "insufficient-capacity") {
      const pg = base.workloads.find((w) => w.id === "postgres");
      if (pg) pg.replicas = 2;
      const batch = base.workloads.find((w) => w.id === "reports-batch");
      if (batch) {
        batch.replicas = 10;
        batch.cpuPerReplica = 3;
      }
      const catalog = base.workloads.find((w) => w.id === "catalog");
      if (catalog) {
        catalog.replicas = 4;
        catalog.cpuPerReplica = 3;
      }
      const orders = base.workloads.find((w) => w.id === "orders-api");
      if (orders) orders.cpuPerReplica = 3;
      const reg = base.workloads.find((w) => w.id === "image-registry");
      if (reg) reg.cpuPerReplica = 4;
      const prom = base.workloads.find((w) => w.id === "prometheus");
      if (prom) prom.cpuPerReplica = 4;
      return base;
    }

    if (scenarioId === "node-reboot-failure") {
      const pg = base.workloads.find((w) => w.id === "postgres");
      if (pg) pg.replicas = 2;
      return base;
    }

    if (scenarioId === "faster-rollout") {
      const pg = base.workloads.find((w) => w.id === "postgres");
      if (pg) pg.replicas = 2;
      const workerPool = base.groups.find((g) => g.id === "worker");
      if (workerPool) workerPool.maxUnavailable = 2;
      return base;
    }

    if (scenarioId === "canary-pool") {
      const pg = base.workloads.find((w) => w.id === "postgres");
      if (pg) pg.replicas = 2;
      const w0 = base.machines.find((m) => m.id === "worker-0");
      if (w0) w0.groupId = "worker-canary";
      const workerPool = base.groups.find((g) => g.id === "worker");
      if (workerPool) workerPool.paused = true;
      return base;
    }

    if (scenarioId === "control-plane-only") {
      base.fromVersion = "4.20.0";
      base.toVersion = "4.22.24";
      base.channel = "eus-4.22";
      const pg = base.workloads.find((w) => w.id === "postgres");
      if (pg) pg.replicas = 2;
      const workerPool = base.groups.find((g) => g.id === "worker");
      if (workerPool) workerPool.paused = true;
      return base;
    }

    return base;
  }

  private initNodeTrackers(): void {
    this.nodeTrackers.clear();
    for (const node of this.cluster.nodes) {
      const target = this.cluster.groupTargetVersions.get(node.groupId) ?? this.activeTargetVersion;
      this.nodeTrackers.set(node.id, {
        nodeId: node.id,
        phase: "idle",
        phaseRemaining: 0,
        targetVersion: target,
        drainElapsed: 0,
        drainAttemptRemaining: 0,
        drainBackoffRemaining: 0,
        drainInBackoff: false,
        drainBlockedEmitted: false,
        drain1hDegradedFired: false,
        failDuringPost: this.scenarioId === "node-reboot-failure" && node.id === "worker-1",
        postFailureAtElapsed: Math.round(this.timings.postSeconds * 0.35),
        postElapsed: 0,
      });
    }
  }

  snapshot(): ClusterSnapshot {
    return {
      simSeconds: this.clock.now,
      platformId: "openshift",
      platformName: "OpenShift",
      vocabulary: { ...OPENSHIFT_VOCABULARY },
      fromVersion: this.fromVersion,
      toVersion: this.finalTargetVersion,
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
      components: this.operators.map((o) => ({ ...o.state })),
      groups: buildGroupStates(this.cluster),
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
    };
  }

  advance(simSeconds: number): SimEvent[] {
    if (simSeconds <= 0 || !Number.isFinite(simSeconds)) return [];
    if (this.finished || this.pendingDecision || this.stalled) return [];

    const events: SimEvent[] = [];
    let remaining = simSeconds;

    while (remaining > 1e-9 && !this.finished && !this.pendingDecision && !this.stalled) {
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
    if (this.finished || this.pendingDecision || this.stalled) return [];

    const collected: SimEvent[] = [];
    const maxSeconds = 18_000;
    let stepped = 0;

    while (stepped < maxSeconds && !this.finished && !this.pendingDecision && !this.stalled) {
      const tickEvents = this.advance(1);
      stepped += 1;
      collected.push(...tickEvents);

      const meaningful = tickEvents.some(
        (e) =>
          e.type === "phase-changed" ||
          e.type === "caption" ||
          e.type === "node-lifecycle" ||
          e.type === "node-version" ||
          e.type === "pod-pending" ||
          e.type === "alert-fired" ||
          e.type === "decision-required" ||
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
      case "select-target-version":
        this.handleVersionDecision(action.optionId, at, events);
        break;
      case "configure-rollout":
        this.handleRolloutDecision(action.optionId, at, events);
        break;
      case "precheck-pdb-risk":
        this.handlePrecheckPdbDecision(action.optionId, at, events);
        break;
      case "resolve-pdb-drain":
        this.handlePdbDrainDecision(action.optionId, at, events);
        break;
      case "resolve-capacity-shortage":
        this.handleCapacityDecision(action.optionId, at, events);
        break;
      case "recover-failed-node":
        this.handleFailedNodeDecision(action.optionId, at, events);
        break;
      case "unpause-worker-pool":
        this.handleCanaryDecision(action.optionId, at, events);
        break;
      case "eus-hop-transition":
        this.handleEusHopDecision(action.optionId, at, events);
        break;
      case "unpause-workers-final":
        this.handleEusFinalUnpauseDecision(action.optionId, at, events);
        break;
      default:
        break;
    }

    this.syncDisruptionAlerts(0, at, events);
    return events;
  }

  score(): ScoreReport {
    const debrief: DebriefEntry[] = [
      {
        title: `Run Summary (${this.fromVersion} → ${this.finalTargetVersion})`,
        body: this.finished
          ? `Upgrade completed in ${formatSimDuration(this.clock.now)} simulated time across ${this.cluster.nodes.length} servers.`
          : `Run ended before completion at ${formatSimDuration(this.clock.now)} simulated time.`,
      },
      ...this.decisionLog,
    ];

    const report = this.availability.buildScoreReport({
      workloads: this.cluster.workloads,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes,
      debrief,
      finished: this.finished,
    });

    const missedSlos = this.cluster.workloads.filter((w) => !report.sloMet[w.id]);
    if (missedSlos.length > 0) {
      report.debrief.push({
        title: "SLO Availability Impact",
        body:
          `Missed availability target for: ${missedSlos.map((w) => w.name).join(", ")}. ` +
          `In production, scaling redundant replicas or keeping N+maxUnavailable CPU headroom prevents voluntary drain outages.`,
      });
    } else if (this.finished) {
      report.debrief.push({
        title: "SLO Availability Target Met",
        body: "All workloads met their availability SLOs throughout the upgrade.",
      });
    }

    return report;
  }

  // -------------------------------------------------------------------------
  // Main per-tick step orchestration
  // -------------------------------------------------------------------------

  private stepTick(dt: number, at: number, events: SimEvent[]): void {
    // Always advance pod timers and check pending scheduling first.
    stepPods(dt, at, this.cluster, this.timings, events, this.rng);

    // Scenario 3 challenge hook: prompt learner when pods first go Pending.
    if (
      this.mode === "challenge" &&
      this.scenarioId === "insufficient-capacity" &&
      !this.challengeCapacityChosen &&
      this.cluster.pods.some((p) => p.phase === "pending")
    ) {
      this.challengeCapacityChosen = true;
      this.stalled = true;
      this.openDecision(
        {
          id: "resolve-capacity-shortage",
          prompt:
            "Evicted pods are stuck in Pending because remaining workers lack CPU headroom. What do you do?",
          options: [
            {
              id: "scale-down-batch",
              label: "Scale down non-critical reports-batch (10 → 4 replicas)",
              detail:
                "Frees 18 CPU of headroom so Pending pods reschedule and future drains have room.",
            },
            {
              id: "continue-anyway",
              label: "Continue without freeing capacity",
              detail: "Pods will stay Pending during every worker reboot, causing SLO downtime.",
            },
          ],
        },
        at,
        events,
      );
      this.syncDisruptionAlerts(dt, at, events);
      return;
    }

    const handledInNodes = this.stepStage(dt, at, events);
    if (!handledInNodes) {
      this.syncDisruptionAlerts(dt, at, events);
    }
  }

  private stepStage(dt: number, at: number, events: SimEvent[]): boolean {
    if (this.stage === "pre-checks") {
      this.stepPreChecks(dt, at, events);
      return false;
    }

    if (this.stage === "cvo-resolve") {
      this.stageRemaining -= dt;
      if (this.stageRemaining <= 1e-6) {
        this.stage = "cvo-self-update";
        this.stageRemaining = this.timings.cvoSelfUpdateSeconds;
        this.setCaption(OPENSHIFT_CAPTIONS.cvoSelfUpdate(this.activeTargetVersion), at, events);
      }
      return false;
    }

    if (this.stage === "cvo-self-update") {
      this.stageRemaining -= dt;
      if (this.stageRemaining <= 1e-6) {
        this.enterOperatorsStage(at, events);
      }
      return false;
    }

    if (this.stage === "operators") {
      this.stepOperators(dt, at, events);
      return false;
    }

    if (this.stage === "nodes") {
      // Keep machine-config operator elapsed counter ticking while masters update.
      return this.stepNodes(dt, at, events);
    }

    if (this.stage === "canary-verify") {
      this.canaryVerifyElapsed += dt;
      if (this.canaryVerifyElapsed >= this.timings.canaryVerifySeconds - 1e-6) {
        this.unpauseGroup("worker", at, events);
        this.workersUnpausedForCanary = true;
        this.stage = "nodes";
        this.setCaption(
          {
            title: "Unpausing worker pool",
            body: `Canary node worker-0 checked out cleanly on ${this.activeTargetVersion}. Unpausing worker pool to update worker-1..worker-5.`,
          },
          at,
          events,
        );
      }
      return false;
    }

    if (this.stage === "eus-between-hops") {
      this.eusPauseElapsed += dt;
      if (this.eusPauseElapsed >= this.timings.eusPauseBetweenHopsSeconds - 1e-6) {
        this.startEusHop2(at, events);
      }
    }
    return false;
  }

  private stepPreChecks(dt: number, at: number, events: SimEvent[]): void {
    // Run validation guards (catches minor skips, Upgradeable=False, or unintended paused pools).
    if (isMinorSkip(this.fromVersion, this.activeTargetVersion)) {
      this.failPreCheck(
        "ClusterVersionGiantHop",
        `Cannot update directly from ${this.fromVersion} to ${this.activeTargetVersion}: minor versions cannot be skipped.`,
        OPENSHIFT_CAPTIONS.precheckMinorSkipRejected(this.fromVersion, this.activeTargetVersion),
        at,
        events,
      );
      return;
    }

    if (this.upgradeableFalseOperators.size > 0) {
      const opId = [...this.upgradeableFalseOperators][0]!;
      this.failPreCheck(
        "ClusterNotUpgradeable",
        `${opId} has Upgradeable=False (AdminAckRequired), blocking minor upgrade.`,
        OPENSHIFT_CAPTIONS.precheckUpgradeableFalse(opId, "AdminAckRequired"),
        at,
        events,
      );
      return;
    }

    const allowsPausedWorkers =
      this.scenarioId === "canary-pool" || this.scenarioId === "control-plane-only";
    if (!allowsPausedWorkers) {
      const pausedGroup = this.cluster.groups.find((g) => g.paused && g.nodeIds.length > 0);
      if (pausedGroup) {
        this.failPreCheck(
          "MachineConfigPoolPaused",
          `MachineConfigPool "${pausedGroup.name}" is paused.`,
          OPENSHIFT_CAPTIONS.precheckPoolPaused(pausedGroup.name),
          at,
          events,
        );
        return;
      }
    }

    this.stageRemaining -= dt;
    if (this.stageRemaining <= 1e-6) {
      if (!this.precheckPdbDecided) {
        const atLimit = this.disruptionMonitor
          .getActiveConditions(this.cluster.workloads)
          .filter((c) => c.kind === "at-limit");
        if (atLimit.length > 0) {
          this.openPrecheckPdbDecision(atLimit, at, events);
          return;
        }
      }

      if (this.precheckPdbFixed) {
        this.syncDisruptionAlerts(0, at, events);
      }
      if (!this.precheckPdbDecided || this.precheckPdbFixed) {
        this.setCaption(
          OPENSHIFT_CAPTIONS.prechecksPassed(this.fromVersion, this.activeTargetVersion),
          at,
          events,
        );
      }
      this.enterCvoResolve(at, events);
    }
  }

  private failPreCheck(
    alertName: string,
    message: string,
    caption: Caption,
    at: number,
    events: SimEvent[],
  ): void {
    this.fireAlert(
      {
        id: `precheck-${alertName}`,
        name: alertName,
        severity: "critical",
        message,
        firedAtSimSeconds: at,
      },
      events,
    );
    this.stalled = true;
    this.setCaption(caption, at, events);
  }

  private enterCvoResolve(at: number, events: SimEvent[]): void {
    this.stage = "cvo-resolve";
    this.stageRemaining = this.timings.cvoResolveSeconds;
    const phaseId =
      this.scenarioId === "control-plane-only"
        ? this.eusHop === 1
          ? "hop1-cvo"
          : "hop2-cvo"
        : "cvo-resolve";
    this.setPhase(phaseId, at, events);
    this.setCaption(OPENSHIFT_CAPTIONS.cvoResolve(this.activeTargetVersion), at, events);
  }

  private enterOperatorsStage(at: number, events: SimEvent[]): void {
    this.stage = "operators";
    this.currentRunlevelIndex = 0;
    const phaseId =
      this.scenarioId === "control-plane-only"
        ? this.eusHop === 1
          ? "hop1-operators"
          : "hop2-operators"
        : "operators";
    this.setPhase(phaseId, at, events);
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

    const ops = this.operators.filter((o) => o.runlevel === runlevel);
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
        op.state.version = this.activeTargetVersion;
        op.state.progressing = false;
        op.state.available = true;
        op.state.degraded = false;
        op.state.message = undefined;
        events.push({
          type: "component-updated",
          at,
          componentId: op.state.id,
          version: this.activeTargetVersion,
        });
      } else {
        allDone = false;
      }
    }

    if (allDone) {
      this.currentRunlevelIndex++;
      this.startCurrentRunlevel(at, events);
    }
  }

  private enterNodesStage(at: number, events: SimEvent[]): void {
    this.stage = "nodes";
    this.clusterVersionCompletedReported = false;

    const phaseId =
      this.scenarioId === "control-plane-only"
        ? this.eusWorkersPhaseStarted
          ? "workers-final"
          : this.eusHop === 1
            ? "hop1-nodes"
            : "hop2-nodes"
        : "nodes";
    this.setPhase(phaseId, at, events);

    // Update targetVersion on active unpaused groups.
    for (const group of this.cluster.groups) {
      if (group.paused && !this.eusWorkersPhaseStarted) continue;
      this.cluster.groupTargetVersions.set(group.id, this.activeTargetVersion);
      for (const nodeId of group.nodeIds) {
        const tracker = this.nodeTrackers.get(nodeId);
        const node = this.cluster.nodes.find((n) => n.id === nodeId);
        if (!tracker || !node) continue;
        if (node.version !== this.activeTargetVersion) {
          tracker.targetVersion = this.activeTargetVersion;
          tracker.phase = "idle";
          tracker.drainElapsed = 0;
          tracker.drainBlockedEmitted = false;
          tracker.drain1hDegradedFired = false;
          node.targetVersion = this.activeTargetVersion;
        }
      }
    }

    if (this.scenarioId === "faster-rollout") {
      this.setCaption(OPENSHIFT_CAPTIONS.fasterMaxUnavailable2(), at, events);
    }

    this.scheduleEligibleNodes(at, events);
  }

  private stepNodes(dt: number, at: number, events: SimEvent[]): boolean {
    // Tick machine-config slow timer if master rollout is still active.
    const mco = this.operators.find((o) => o.state.id === "machine-config");
    if (mco && !mco.doneForTarget) {
      mco.elapsedSeconds += dt;
      if (mco.elapsedSeconds >= 5400 && !mco.state.message) {
        mco.state.message = "Slow update (>90m)";
      }
    }

    for (const node of this.cluster.nodes) {
      const tracker = this.nodeTrackers.get(node.id);
      if (!tracker) continue;
      this.stepSingleNode(node, tracker, dt, at, events);
    }

    // Start next nodes in any group with available maxUnavailable capacity.
    this.scheduleEligibleNodes(at, events);

    // Check if master pool completed -> machine-config + ClusterVersion Completed!
    this.checkControlPlaneCompletion(at, events);

    // Check Scenario 6 canary verification window.
    if (
      this.scenarioId === "canary-pool" &&
      !this.workersUnpausedForCanary &&
      this.isGroupUpdated("master", this.activeTargetVersion) &&
      this.isGroupUpdated("worker-canary", this.activeTargetVersion)
    ) {
      this.handleCanaryCompleted(at, events);
      return false;
    }

    // Check Scenario 6b EUS control-plane hop transitions.
    if (
      this.scenarioId === "control-plane-only" &&
      !this.eusWorkersPhaseStarted &&
      this.isGroupUpdated("master", this.activeTargetVersion)
    ) {
      if (this.eusHop === 1) {
        this.handleEusHop1Completed(at, events);
        return false;
      }
      if (this.eusHop === 2) {
        this.handleEusHop2Completed(at, events);
        return false;
      }
    }

    // Check full completion (all nodes ready on targetVersion & all pods running).
    const allNodesDone = this.cluster.nodes.every(
      (n) => n.version === this.finalTargetVersion && n.lifecycle === "ready",
    );
    const allOperatorsDone = this.operators.every(
      (o) => o.state.version === this.finalTargetVersion && !o.state.progressing,
    );
    const allPodsRunning = this.cluster.pods.every((p) => p.phase === "running");

    if (allNodesDone && allOperatorsDone && allPodsRunning) {
      this.syncDisruptionAlerts(dt, at, events);
      this.finished = true;
      this.stalled = false;
      this.stage = "finished";
      this.setCaption(OPENSHIFT_CAPTIONS.finishedSuccess(this.finalTargetVersion), at, events);
      events.push({ type: "finished", at, success: true });
      return true;
    }

    // Check if all non-finished pools are halted / blocked (e.g. Scenario 4 while master already finished).
    this.checkGlobalStall(at, events);
    return false;
  }

  private orderedGroupNodeIds(groupId: Id): Id[] {
    const group = this.cluster.groups.find((g) => g.id === groupId);
    if (!group) return [];
    const ids = [...group.nodeIds];
    if (groupId === "master") {
      // TODO(facts): The facts doc states the control-plane node hosting the MCO pod updates
      // last among masters without prescribing which node hosts it; we model cp-2 as the host.
      const withoutMcoHost = ids.filter((id) => id !== "cp-2");
      if (ids.includes("cp-2")) withoutMcoHost.push("cp-2");
      return withoutMcoHost;
    }
    return ids;
  }

  private scheduleEligibleNodes(at: number, events: SimEvent[]): void {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    for (const group of this.cluster.groups) {
      if (group.paused || group.nodeIds.length === 0) continue;
      if (this.haltedGroupIds.has(group.id)) continue;

      const targetVersion =
        this.cluster.groupTargetVersions.get(group.id) ?? this.activeTargetVersion;
      const orderedIds = this.orderedGroupNodeIds(group.id);

      let unavailableCount = 0;
      for (const id of orderedIds) {
        const node = nodeById.get(id);
        if (!node) continue;
        if (node.lifecycle !== "ready") unavailableCount++;
      }

      for (const id of orderedIds) {
        if (unavailableCount >= group.maxUnavailable) break;
        const node = nodeById.get(id);
        const tracker = this.nodeTrackers.get(id);
        if (!node || !tracker) continue;

        if (
          node.lifecycle === "ready" &&
          node.version !== targetVersion &&
          tracker.phase === "idle"
        ) {
          this.startNodeUpdate(node, tracker, targetVersion, at, events);
          unavailableCount++;
        }
      }
    }
  }

  private startNodeUpdate(
    node: NodeState,
    tracker: NodeUpdateTracker,
    targetVersion: string,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.targetVersion = targetVersion;
    tracker.phase = "cordoned";
    tracker.phaseRemaining = this.timings.cordonSeconds;
    tracker.drainElapsed = 0;
    tracker.drainAttemptRemaining = 0;
    tracker.drainBackoffRemaining = 0;
    tracker.drainInBackoff = false;
    tracker.drainBlockedEmitted = false;
    tracker.drain1hDegradedFired = false;
    tracker.postElapsed = 0;

    node.targetVersion = targetVersion;
    this.cluster.preferNoScheduleNodeIds.add(node.id);
    const prev = setNodeLifecycleState(this.cluster, node, "cordoned");
    events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "cordoned" });
    events.push({ type: "group-updated", at, groupId: node.groupId });
    this.setCaption(
      OPENSHIFT_CAPTIONS.nodeCordon(node.name, node.role, targetVersion),
      at,
      events,
    );
  }

  private stepSingleNode(
    node: NodeState,
    tracker: NodeUpdateTracker,
    dt: number,
    at: number,
    events: SimEvent[],
  ): void {
    switch (tracker.phase) {
      case "idle":
      case "done":
      case "failed":
        return;

      case "cordoned": {
        tracker.phaseRemaining -= dt;
        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "draining";
          tracker.drainElapsed = 0;
          tracker.drainAttemptRemaining = this.timings.drainTimeoutSeconds;
          tracker.drainInBackoff = false;
          const prev = setNodeLifecycleState(this.cluster, node, "draining");
          events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "draining" });
          events.push({ type: "group-updated", at, groupId: node.groupId });
          this.setCaption(
            OPENSHIFT_CAPTIONS.nodeDrain(node.name, node.role === "control-plane"),
            at,
            events,
          );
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
        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "rebooting";
          tracker.phaseRemaining = this.timings.rebootSeconds;
          const prev = setNodeLifecycleState(this.cluster, node, "rebooting");
          events.push({
            type: "node-lifecycle",
            at,
            nodeId: node.id,
            from: prev,
            to: "rebooting",
          });
          events.push({ type: "group-updated", at, groupId: node.groupId });
          this.setCaption(
            OPENSHIFT_CAPTIONS.nodeRebootAndPost(
              node.name,
              Math.round((this.timings.rebootSeconds + this.timings.postSeconds) / 60),
            ),
            at,
            events,
          );
        }
        return;
      }

      case "rebooting": {
        tracker.phaseRemaining -= dt;
        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "post";
          tracker.phaseRemaining = this.timings.postSeconds;
          tracker.postElapsed = 0;
          const prev = setNodeLifecycleState(this.cluster, node, "post");
          events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "post" });
          events.push({ type: "group-updated", at, groupId: node.groupId });
        }
        return;
      }

      case "post": {
        tracker.postElapsed += dt;
        tracker.phaseRemaining -= dt;
        const total = Math.max(1, this.timings.postSeconds);
        node.progress = Math.max(0, Math.min(1, 1 - tracker.phaseRemaining / total));

        if (tracker.failDuringPost && tracker.postElapsed >= tracker.postFailureAtElapsed - 1e-6) {
          tracker.failDuringPost = false;
          tracker.phase = "failed";
          this.haltedGroupIds.add(node.groupId);
          markNodeDegraded(this.cluster, node.id, true);
          const prev = setNodeLifecycleState(this.cluster, node, "failed");
          events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "failed" });
          events.push({ type: "group-updated", at, groupId: node.groupId });
          this.fireAlert(
            {
              id: `hw-fault-${node.id}`,
              name: "NodeHardwareFault",
              severity: "critical",
              message: `${node.name} failed firmware POST after reboot. Check BMC/iLO and replace hardware.`,
              firedAtSimSeconds: at,
              nodeId: node.id,
            },
            events,
          );
          this.setCaption(OPENSHIFT_CAPTIONS.nodeHardwareFault(node.name), at, events);
          return;
        }

        if (tracker.phaseRemaining <= 1e-6) {
          tracker.phase = "not-ready";
          tracker.phaseRemaining = this.timings.notReadySeconds;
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
          // Immediately place any pending pods onto the newly ready node.
          stepPods(0, at, this.cluster, this.timings, events, this.rng);
        }
        return;
      }
    }
  }

  private stepDrainingNode(
    node: NodeState,
    tracker: NodeUpdateTracker,
    dt: number,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.drainElapsed += dt;

    // 1h drain timeout threshold per docs/openshift-upgrade-facts.md.
    if (
      !tracker.drain1hDegradedFired &&
      tracker.drainElapsed >= this.timings.drainDegradedSeconds - 1e-6
    ) {
      tracker.drain1hDegradedFired = true;
      markNodeDegraded(this.cluster, node.id, true);
      events.push({ type: "group-updated", at, groupId: node.groupId });

      const mco = this.operators.find((o) => o.state.id === "machine-config");
      if (mco) {
        mco.state.message = `Upgradeable=False (DegradedPool): ${node.groupId} degraded`;
      }

      this.fireAlert(
        {
          id: `mcc-drain-error-${node.id}`,
          name: "MCCDrainError",
          severity: "warning",
          message: `drain exceeded timeout: 1h0m0s. Will continue to retry`,
          firedAtSimSeconds: at,
          nodeId: node.id,
        },
        events,
      );

      const blockerPod = this.cluster.pods.find(
        (p) => p.nodeId === node.id && p.phase !== "terminating",
      );
      const blockerName =
        this.cluster.workloads.find((w) => w.id === blockerPod?.workloadId)?.name ?? "workload";
      this.setCaption(OPENSHIFT_CAPTIONS.drainTimedOut1h(node.name, blockerName), at, events);

      this.stalled = true;
      this.openDecision(
        {
          id: "resolve-pdb-drain",
          prompt:
            `${node.name} drain exceeded 1 hour (MCCDrainError). ${blockerName} has 1 replica with PodDisruptionBudget minAvailable: 1. ` +
            `How do you resolve the blocked drain?`,
          options: [
            {
              id: "scale-postgres-2",
              label: "Scale postgres to 2 replicas",
              detail:
                "Zero downtime: adds a second postgres replica on another node so the PDB is satisfied.",
            },
            {
              id: "relax-pdb-0",
              label: "Temporarily set the PDB to minAvailable: 0",
              detail:
                "Runbook workaround: allows eviction immediately, causing a brief (~25s) postgres outage.",
            },
          ],
        },
        at,
        events,
      );
      return;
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

    // Active 90s drain attempt: check every tick if pods finished terminating or became evictable.
    const result = this.runDrainAttempt(node, tracker, at, events);
    if (result === "complete") return;

    tracker.drainAttemptRemaining -= dt;
    if (tracker.drainAttemptRemaining <= 1e-6) {
      // 90s attempt timed out -> emit drain-blocked and enter backoff (1m, then 5m after 10m).
      const blockerPod = this.cluster.pods.find(
        (p) => p.nodeId === node.id && p.phase !== "terminating",
      );
      const workload = this.cluster.workloads.find((w) => w.id === blockerPod?.workloadId);
      const workloadId = workload?.id ?? "unknown";
      const workloadName = workload?.name ?? "workload";
      const reason = `Drain attempt timed out after ${this.timings.drainTimeoutSeconds}s (blocked by ${workloadName} PodDisruptionBudget)`;

      events.push({
        type: "drain-blocked",
        at,
        nodeId: node.id,
        workloadId,
        reason,
      });

      if (!tracker.drainBlockedEmitted) {
        tracker.drainBlockedEmitted = true;
        this.setCaption(
          OPENSHIFT_CAPTIONS.drainBlockedRetry(
            node.name,
            workloadName,
            Math.max(1, Math.round(tracker.drainElapsed / 60)),
          ),
          at,
          events,
        );
      }

      tracker.drainInBackoff = true;
      tracker.drainBackoffRemaining =
        tracker.drainElapsed >= this.timings.drainRetryLongAfterSeconds
          ? this.timings.drainRetryLongSeconds
          : this.timings.drainRetryShortSeconds;
    }
  }

  private runDrainAttempt(
    node: NodeState,
    tracker: NodeUpdateTracker,
    at: number,
    events: SimEvent[],
  ): "complete" | "waiting" {
    const res = evictDrainablePods(node.id, at, this.cluster, this.timings, events);
    if (res.complete) {
      // Check if any pods on this cluster went Pending during this node's drain (for Scenario 3 caption).
      const pendingCount = this.cluster.pods.filter((p) => p.phase === "pending").length;
      if (pendingCount > 0 && this.scenarioId === "insufficient-capacity") {
        this.setCaption(OPENSHIFT_CAPTIONS.capacityPendingPods(pendingCount, node.name), at, events);
      }

      tracker.phase = "updating";
      tracker.phaseRemaining = this.timings.writeOsSeconds;
      const prev = setNodeLifecycleState(this.cluster, node, "updating");
      events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "updating" });
      events.push({ type: "group-updated", at, groupId: node.groupId });
      this.setCaption(OPENSHIFT_CAPTIONS.nodeWriteOs(node.name, tracker.targetVersion), at, events);
      return "complete";
    }
    return "waiting";
  }

  private checkControlPlaneCompletion(at: number, events: SimEvent[]): void {
    if (this.clusterVersionCompletedReported) return;
    if (!this.isGroupUpdated("master", this.activeTargetVersion)) return;

    this.clusterVersionCompletedReported = true;
    const mco = this.operators.find((o) => o.state.id === "machine-config");
    if (mco && !mco.doneForTarget) {
      mco.doneForTarget = true;
      mco.state.version = this.activeTargetVersion;
      mco.state.progressing = false;
      mco.state.available = true;
      events.push({
        type: "component-updated",
        at,
        componentId: mco.state.id,
        version: this.activeTargetVersion,
      });
    }

    this.clusterVersion = this.activeTargetVersion;

    if (this.scenarioId === "control-plane-only" && !this.eusWorkersPhaseStarted) {
      return;
    }

    const remainingWorkers = this.cluster.nodes.filter(
      (n) => n.role !== "control-plane" && n.version !== this.activeTargetVersion,
    ).length;
    if (remainingWorkers > 0) {
      this.setPhase("cluster-completed", at, events);
      this.setCaption(
        OPENSHIFT_CAPTIONS.clusterVersionCompletedWorkersContinue(
          this.activeTargetVersion,
          remainingWorkers,
        ),
        at,
        events,
      );
    }
  }

  private isGroupUpdated(groupId: Id, version: string): boolean {
    const group = this.cluster.groups.find((g) => g.id === groupId);
    if (!group || group.nodeIds.length === 0) return false;
    return group.nodeIds.every((id) => {
      const node = this.cluster.nodes.find((n) => n.id === id);
      return node?.version === version && node.lifecycle === "ready";
    });
  }

  private checkGlobalStall(at: number, events: SimEvent[]): void {
    if (this.stalled || this.pendingDecision) return;

    const failedNodes = this.cluster.nodes.filter((n) => n.lifecycle === "failed");
    if (failedNodes.length === 0) return;

    // Check if any non-halted, non-paused group still has active work or unstarted nodes.
    const anyOtherGroupActive = this.cluster.groups.some((group) => {
      if (group.paused || group.nodeIds.length === 0) return false;
      if (this.haltedGroupIds.has(group.id)) return false;
      const target = this.cluster.groupTargetVersions.get(group.id) ?? this.activeTargetVersion;
      return group.nodeIds.some((id) => {
        const node = this.cluster.nodes.find((n) => n.id === id);
        return node && (node.version !== target || node.lifecycle !== "ready");
      });
    });

    if (!anyOtherGroupActive) {
      const failed = failedNodes[0]!;
      this.stalled = true;
      this.openDecision(
        {
          id: "recover-failed-node",
          prompt: `${failed.name} is stuck in hardware fault after reboot and the worker pool is halted. How do you recover?`,
          options: [
            {
              id: "replace-hardware-and-rejoin",
              label: `Inspect BMC/iLO, replace faulted hardware on ${failed.name}, and rejoin`,
              detail:
                "Restores the physical server through POST, uncordons on the new OS version, and resumes the pool.",
            },
            ...(this.mode === "challenge"
              ? [
                  {
                    id: "force-uncordon-failed",
                    label: `Force-uncordon ${failed.name} without hardware repair`,
                    detail: "Ignore POST failure and try scheduling pods onto the dead node.",
                  },
                ]
              : []),
          ],
        },
        at,
        events,
      );
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 6 & 6b special transitions
  // -------------------------------------------------------------------------

  private handleCanaryCompleted(at: number, events: SimEvent[]): void {
    this.stage = "canary-verify";
    this.canaryVerifyElapsed = 0;
    this.setCaption(OPENSHIFT_CAPTIONS.canaryVerifyWindow("worker-0"), at, events);

    if (this.mode === "challenge" && !this.challengeCanaryChosen) {
      this.challengeCanaryChosen = true;
      this.stalled = true;
      this.openDecision(
        {
          id: "unpause-worker-pool",
          prompt:
            "worker-canary (worker-0) updated cleanly to 4.22.24 while the main worker pool is paused. Next step?",
          options: [
            {
              id: "unpause-workers",
              label: "Unpause worker pool now",
              detail:
                "Rolls worker-1..worker-5 to 4.22.24 and restores certificate rotation (kube-apiserver-to-kubelet-signer).",
            },
            {
              id: "keep-paused-forever",
              label: "Leave worker pool paused indefinitely",
              detail: "Keep workers on 4.21.0 long-term after the canary finishes.",
            },
          ],
        },
        at,
        events,
      );
    }
  }

  private handleEusHop1Completed(at: number, events: SimEvent[]): void {
    this.stage = "eus-between-hops";
    this.eusPauseElapsed = 0;
    this.setCaption(OPENSHIFT_CAPTIONS.eusHop1Complete(), at, events);

    if (this.mode === "challenge") {
      this.stalled = true;
      this.openDecision(
        {
          id: "eus-hop-transition",
          prompt:
            "Control plane reached 4.21.0 while workers remain paused on 4.20.0. What is the next step in a Control Plane Only update?",
          options: [
            {
              id: "upgrade-cp-to-4.22",
              label: "Keep workers paused and upgrade control plane to 4.22.24",
              detail: "Workers skip rebooting at 4.21 and will reboot only once straight to 4.22.24.",
            },
            {
              id: "unpause-workers-at-4.21",
              label: "Unpause workers now to reboot them onto 4.21.0 first",
              detail: "Update workers to 4.21.0 before proceeding to 4.22.24.",
            },
          ],
        },
        at,
        events,
      );
    }
  }

  private startEusHop2(at: number, events: SimEvent[]): void {
    this.eusHop = 2;
    this.activeTargetVersion = this.finalTargetVersion;
    this.clusterVersionCompletedReported = false;
    resetOperatorsForTarget(this.operators, this.rng);
    this.cluster.groupTargetVersions.set("master", this.finalTargetVersion);
    this.enterCvoResolve(at, events);
  }

  private handleEusHop2Completed(at: number, events: SimEvent[]): void {
    this.eusWorkersPhaseStarted = true;
    this.setPhase("workers-final", at, events);

    if (this.mode === "challenge") {
      this.stalled = true;
      this.openDecision(
        {
          id: "unpause-workers-final",
          prompt:
            "Control plane is now on 4.22.24. Unpause the worker pool so workers reboot once straight from 4.20.0 → 4.22.24?",
          options: [
            {
              id: "unpause-workers-to-4.22",
              label: "Unpause worker pool",
              detail: "Workers jump straight 4.20.0 → 4.22.24 in a single reboot cycle.",
            },
          ],
        },
        at,
        events,
      );
      return;
    }

    this.unpauseWorkersForEusFinal(at, events);
  }

  private unpauseWorkersForEusFinal(at: number, events: SimEvent[]): void {
    this.unpauseGroup("worker", at, events);
    this.cluster.groupTargetVersions.set("worker", this.finalTargetVersion);
    for (const node of this.cluster.nodes) {
      if (node.groupId !== "worker") continue;
      const tracker = this.nodeTrackers.get(node.id);
      if (tracker) {
        tracker.phase = "idle";
        tracker.targetVersion = this.finalTargetVersion;
      }
      node.targetVersion = this.finalTargetVersion;
    }
    this.setCaption(OPENSHIFT_CAPTIONS.eusWorkersSingleReboot(), at, events);
    this.scheduleEligibleNodes(at, events);
  }

  private unpauseGroup(groupId: Id, at: number, events: SimEvent[]): void {
    const group = this.cluster.groups.find((g) => g.id === groupId);
    if (!group) return;
    group.paused = false;
    events.push({ type: "group-updated", at, groupId });
  }

  // -------------------------------------------------------------------------
  // Challenge & Walkthrough Decisions
  // -------------------------------------------------------------------------

  private openChallengeVersionDecision(events: SimEvent[]): void {
    this.stalled = true;
    if (this.scenarioId === "control-plane-only") {
      this.openDecision(
        {
          id: "select-target-version",
          prompt:
            "Cluster is on 4.20.0 (eus-4.22 channel) with workers paused. Choose the first upgrade target:",
          options: [
            {
              id: "hop1-4.21.0",
              label: "4.21.0 (step one minor version first)",
              detail: "Valid edge: updates control plane 4.20 → 4.21 before advancing to 4.22.24.",
            },
            {
              id: "hop1-4.22.24-skip",
              label: "4.22.24 (skip 4.21 directly)",
              detail: "Attempt to jump straight from 4.20.0 to 4.22.24 in one hop.",
            },
          ],
        },
        this.clock.now,
        events,
      );
      return;
    }

    this.openDecision(
      {
        id: "select-target-version",
        prompt: `Cluster is on ${this.fromVersion} (${this.channel} channel). Choose the target release:`,
        options: [
          {
            id: "target-4.22.24",
            label: "4.22.24 (next minor version)",
            detail: "Valid minor upgrade path 4.21 → 4.22.",
          },
          {
            id: "target-4.23.0-skip",
            label: "4.23.0 (skip minor version 4.22)",
            detail: "Jump directly from 4.21 to 4.23.",
          },
        ],
      },
      this.clock.now,
      events,
    );
  }

  private openChallengeRolloutDecision(at: number, events: SimEvent[]): void {
    this.stalled = true;
    const isFasterScenario = this.scenarioId === "faster-rollout";
    this.openDecision(
      {
        id: "configure-rollout",
        prompt: isFasterScenario
          ? "You want a faster rollout across the 6 worker nodes while keeping control-plane quorum safe. Configure pool maxUnavailable:"
          : "Configure MachineConfigPool rollout concurrency (maxUnavailable):",
        options: [
          {
            id: "worker-1",
            label: "master: 1, worker: 1 (default safe headroom)",
            detail:
              "Updates 1 control-plane and 1 worker at a time; maximum spare capacity during drains.",
          },
          {
            id: "worker-2",
            label: "master: 1, worker: 2 (faster worker rollout)",
            detail:
              "Halves worker iterations (6 → 3, e.g. 90 → 75 min baseline), using tighter spare capacity.",
          },
          {
            id: "master-3",
            label: "master: 3, worker: 1 (update all masters at once)",
            detail: "Attempt to update all 3 control-plane nodes simultaneously.",
          },
        ],
      },
      at,
      events,
    );
  }

  private handleVersionDecision(optionId: Id, at: number, events: SimEvent[]): void {
    if (optionId === "target-4.23.0-skip" || optionId === "hop1-4.22.24-skip") {
      const attempted = optionId === "hop1-4.22.24-skip" ? "4.22.24" : "4.23.0";
      this.mistakes.push({
        decisionId: "select-target-version",
        note: `Attempted minor-version skip (${this.fromVersion} → ${attempted}), rejected by CVO ClusterVersionGiantHop.`,
      });
      this.decisionLog.push({
        title: "Decision: Target Version (Rejected Skip)",
        body:
          `You chose ${attempted}, skipping a minor version. CVO precondition ClusterVersionGiantHop rejected it — ` +
          `a seasoned admin always steps one minor version at a time (4.y → 4.y+1).`,
      });
      this.fireAlert(
        {
          id: "precheck-giant-hop",
          name: "ClusterVersionGiantHop",
          severity: "warning",
          message: `Cannot skip minor version (${this.fromVersion} → ${attempted} rejected). Select the next minor version.`,
          firedAtSimSeconds: at,
        },
        events,
      );
      this.setCaption(
        OPENSHIFT_CAPTIONS.precheckMinorSkipRejected(this.fromVersion, attempted),
        at,
        events,
      );
      // Keep decision open so the learner must choose a valid version.
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    if (optionId === "target-4.22.24" || optionId === "hop1-4.21.0") {
      this.resolveAlert("precheck-giant-hop", at, events);
      this.challengeVersionChosen = true;
      this.pendingDecision = undefined;
      this.stalled = false;
      this.decisionLog.push({
        title: "Decision: Target Version",
        body:
          optionId === "hop1-4.21.0"
            ? "Selected 4.21.0 as the first minor hop from 4.20.0 with workers paused."
            : "Selected 4.22.24 (valid next minor version from 4.21.0).",
      });

      if (
        !this.challengeRolloutChosen &&
        (this.scenarioId === "happy-path" || this.scenarioId === "faster-rollout")
      ) {
        this.openChallengeRolloutDecision(at, events);
      }
    }
  }

  private handleRolloutDecision(optionId: Id, at: number, events: SimEvent[]): void {
    if (optionId === "master-3") {
      this.mistakes.push({
        decisionId: "configure-rollout",
        note: "Attempted to set master maxUnavailable to 3, risking total etcd & API quorum loss.",
      });
      this.decisionLog.push({
        title: "Decision: Pool Concurrency (Rejected master=3)",
        body:
          "Setting master maxUnavailable to 3 takes all 3 control-plane nodes down together, breaking etcd quorum (needs 2/3). " +
          "Red Hat recommends keeping master maxUnavailable at 1.",
      });
      this.setCaption(
        {
          title: "Unsafe configuration: master maxUnavailable = 3",
          body:
            "Rebooting all 3 control-plane nodes at once loses etcd quorum and takes down the API server. " +
            "Keep the master pool at maxUnavailable: 1.",
        },
        at,
        events,
      );
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    const workerPool = this.cluster.groups.find((g) => g.id === "worker");
    if (optionId === "worker-2") {
      if (workerPool) workerPool.maxUnavailable = 2;
      events.push({ type: "group-updated", at, groupId: "worker" });
      this.decisionLog.push({
        title: "Decision: Worker maxUnavailable = 2",
        body:
          "Updated 2 workers in parallel (cutting worker iterations from 6 to 3), while keeping master at maxUnavailable: 1.",
      });
    } else {
      if (workerPool) workerPool.maxUnavailable = 1;
      events.push({ type: "group-updated", at, groupId: "worker" });
      if (this.scenarioId === "faster-rollout") {
        this.mistakes.push({
          decisionId: "configure-rollout",
          note: "Chose conservative maxUnavailable: 1 instead of 2 in the faster-rollout challenge.",
        });
      }
      this.decisionLog.push({
        title: "Decision: Worker maxUnavailable = 1",
        body:
          "Kept default maxUnavailable: 1 on both master and worker pools for maximum spare capacity headroom.",
      });
    }

    this.challengeRolloutChosen = true;
    this.pendingDecision = undefined;
    this.stalled = false;
  }

  private handlePdbDrainDecision(optionId: Id, at: number, events: SimEvent[]): void {
    const worker0 = this.cluster.nodes.find((n) => n.id === "worker-0");
    const tracker = worker0 ? this.nodeTrackers.get(worker0.id) : undefined;
    if (!worker0 || !tracker) return;

    this.pendingDecision = undefined;
    this.stalled = false;

    if (optionId === "scale-postgres-2") {
      scaleWorkload("postgres", 2, at, this.cluster, this.timings, events, this.rng);
      this.decisionLog.push({
        title: "Decision: Blocked Drain (Scaled postgres to 2)",
        body:
          "Best choice! Scaling postgres to 2 replicas satisfied the PodDisruptionBudget with zero outage " +
          "while worker-0 drained cleanly.",
      });
      this.setCaption(
        {
          title: "Scaling postgres to 2 replicas",
          body:
            "A second postgres replica starts on another worker. As soon as it is Running, " +
            "worker-0 evicts the original replica with zero service outage.",
        },
        at,
        events,
      );
      // Fast-forward drain timer past backoff so eviction triggers the instant replica 2 is running.
      tracker.drainInBackoff = false;
      tracker.drainAttemptRemaining = this.timings.drainTimeoutSeconds;
    } else if (optionId === "relax-pdb-0") {
      const pg = this.cluster.workloads.find((w) => w.id === "postgres");
      if (pg) {
        pg.disruption = { kind: "minAvailable", value: 0 };
      }
      this.decisionLog.push({
        title: "Decision: Blocked Drain (Relaxed PDB to minAvailable: 0)",
        body:
          "Applied the documented runbook workaround (temporarily setting minAvailable: 0). " +
          "This unblocked the drain immediately, at the cost of a brief postgres outage (~25s). " +
          "A seasoned admin prefers scaling the app to 2 when the architecture supports it.",
      });
      this.setCaption(
        {
          title: "Temporarily relaxed postgres PDB to minAvailable: 0",
          body:
            "worker-0 can now evict the sole postgres pod immediately, causing a brief outage until it restarts on another worker.",
        },
        at,
        events,
      );
      tracker.drainInBackoff = false;
      tracker.drainAttemptRemaining = this.timings.drainTimeoutSeconds;
      this.runDrainAttempt(worker0, tracker, at, events);
    }

    markNodeDegraded(this.cluster, worker0.id, false);
    const mco = this.operators.find((o) => o.state.id === "machine-config");
    if (mco) mco.state.message = undefined;
    this.resolveAlert(`mcc-drain-error-${worker0.id}`, at, events);
    events.push({ type: "group-updated", at, groupId: worker0.groupId });
  }

  private openPrecheckPdbDecision(
    atLimitConditions: readonly DisruptionConditionSnapshot[],
    at: number,
    events: SimEvent[],
  ): void {
    const primary = atLimitConditions[0]!;
    const workloadNames = atLimitConditions.map((c) => c.workloadName);
    const targetReplicas = Math.max(2, primary.desiredHealthy + 1);
    const fixOptionId = `fix-scale-${primary.workloadId}-${targetReplicas}`;
    const fixLabel = `Fix first: scale ${primary.workloadName} to ${targetReplicas}`;

    this.stalled = true;
    this.setCaption(OPENSHIFT_CAPTIONS.precheckPdbAtLimit(workloadNames), at, events);

    const prompt =
      `oc adm upgrade recommend flagged PodDisruptionBudgetAtLimit on ${workloadNames.join(", ")} ` +
      `(${primary.currentHealthy} replica, minAvailable: ${primary.desiredHealthy}, firing for hours). ` +
      `Zero voluntary disruptions are allowed; draining its worker will stall. How do you proceed?`;

    const options =
      this.mode === "walkthrough"
        ? [
            {
              id: "proceed-anyway",
              label: "Proceed anyway (show what happens)",
              detail:
                `Start the upgrade with PodDisruptionBudgetAtLimit active so worker-0 stalls on ${primary.workloadName} ` +
                `and fires MCCDrainError at 1 hour.`,
            },
            {
              id: fixOptionId,
              label: fixLabel,
              detail:
                `Scale ${primary.workloadName} to ${targetReplicas} replicas before upgrading so the PDB allows ` +
                `eviction with zero downtime.`,
            },
          ]
        : [
            {
              id: fixOptionId,
              label: fixLabel,
              detail:
                `Best-scoring path: scales ${primary.workloadName} to ${targetReplicas} replicas during pre-checks ` +
                `so PodDisruptionBudgetAtLimit clears and drains proceed with zero stall or outage.`,
            },
            {
              id: "proceed-anyway",
              label: "Proceed anyway",
              detail:
                `Ignore the oc adm upgrade recommend warning. Draining the node hosting ${primary.workloadName} ` +
                `will stall for 1 hour and fire MCCDrainError.`,
            },
          ];

    this.openDecision(
      {
        id: "precheck-pdb-risk",
        prompt,
        options,
      },
      at,
      events,
    );
  }

  private handlePrecheckPdbDecision(optionId: Id, at: number, events: SimEvent[]): void {
    const atLimit = this.disruptionMonitor
      .getActiveConditions(this.cluster.workloads)
      .filter((c) => c.kind === "at-limit");

    if (optionId.startsWith("fix-scale-")) {
      this.precheckPdbDecided = true;
      this.precheckPdbFixed = true;
      this.pendingDecision = undefined;
      this.stalled = false;

      const scaledNames: string[] = [];
      for (const cond of atLimit) {
        const targetReplicas = Math.max(2, cond.desiredHealthy + 1);
        scaleWorkload(cond.workloadId, targetReplicas, at, this.cluster, this.timings, events, this.rng);
        scaledNames.push(`${cond.workloadName} to ${targetReplicas}`);
      }
      const summary = scaledNames.length > 0 ? scaledNames.join(", ") : "postgres to 2";

      this.decisionLog.push({
        title: `Pre-check Decision: Fixed PDB Risk (Scaled ${summary})`,
        body:
          `Best-scoring path! You caught the PodDisruptionBudgetAtLimit alert via oc adm upgrade recommend during pre-checks ` +
          `and scaled ${summary} replicas before starting the upgrade — avoiding a 1-hour worker drain stall (MCCDrainError) ` +
          `and preserving 100% SLO availability.`,
      });
      this.setCaption(
        {
          title: `Pre-check fix: scaling ${summary} replicas`,
          body:
            `Adding spare capacity before the upgrade clears PodDisruptionBudgetAtLimit so node drains proceed with zero outage.`,
        },
        at,
        events,
      );
      this.stageRemaining = Math.max(1, this.timings.startingSeconds);
      return;
    }

    if (optionId === "proceed-anyway") {
      this.precheckPdbDecided = true;
      this.precheckPdbFixed = false;
      this.pendingDecision = undefined;
      this.stalled = false;

      const names = atLimit.map((c) => c.workloadName).join(", ") || "postgres";
      const scaleTargets =
        atLimit.map((c) => `${c.workloadName} to ${Math.max(2, c.desiredHealthy + 1)}`).join(", ") ||
        "postgres to 2";
      if (this.mode === "challenge") {
        this.mistakes.push({
          decisionId: "precheck-pdb-risk",
          note:
            `Ignored PodDisruptionBudgetAtLimit pre-check alert on ${names}; fixing it at pre-check (scaling ${scaleTargets}) ` +
            `is the best-scoring path to avoid a 1-hour drain stall and MCCDrainError.`,
        });
        this.decisionLog.push({
          title: "Pre-check Decision: Proceeded Past PDB Warning",
          body:
            `You ignored the PodDisruptionBudgetAtLimit alert flagged by oc adm upgrade recommend on ${names}. ` +
            `Fixing it at pre-check (scaling ${scaleTargets}) is the best-scoring path because it avoids the 1-hour MCCDrainError stall ` +
            `and mid-upgrade intervention.`,
        });
      } else {
        this.decisionLog.push({
          title: "Pre-check Decision: Proceeded with PDB Warning (Demo)",
          body:
            `Proceeded with PodDisruptionBudgetAtLimit active on ${names} to demonstrate how a blocking PDB stalls worker drain ` +
            `and triggers MCCDrainError after 1 hour.`,
        });
      }

      this.setCaption(
        {
          title: `Proceeding despite ${names} PodDisruptionBudgetAtLimit warning`,
          body:
            `Starting the upgrade while ${names} has zero allowed disruptions. Watch worker-0 stall when drain reaches ${names}.`,
        },
        at,
        events,
      );
      this.stageRemaining = 10;
    }
  }

  private handleCapacityDecision(optionId: Id, at: number, events: SimEvent[]): void {
    this.pendingDecision = undefined;
    this.stalled = false;

    if (optionId === "scale-down-batch") {
      scaleWorkload("reports-batch", 4, at, this.cluster, this.timings, events, this.rng);
      this.decisionLog.push({
        title: "Decision: Insufficient Capacity (Scaled down batch workload)",
        body:
          "Scaled down reports-batch to restore N+1 spare CPU headroom so critical apps no longer wait in Pending.",
      });
      this.setCaption(
        {
          title: "Freed capacity by scaling reports-batch down",
          body: "Remaining workers now have enough headroom to schedule Pending pods.",
        },
        at,
        events,
      );
    } else {
      this.mistakes.push({
        decisionId: "resolve-capacity-shortage",
        note: "Proceeded without freeing capacity; evicted pods repeatedly waited in Pending during reboots.",
      });
      this.decisionLog.push({
        title: "Decision: Insufficient Capacity (Continued anyway)",
        body:
          "Without N+maxUnavailable spare capacity, pods waited in Pending during every worker reboot. " +
          "A seasoned admin checks headroom or scales back non-critical batch jobs before starting.",
      });
    }
  }

  private handleFailedNodeDecision(optionId: Id, at: number, events: SimEvent[]): void {
    const failed = this.cluster.nodes.find((n) => n.lifecycle === "failed");
    if (!failed) return;

    if (optionId === "force-uncordon-failed") {
      this.mistakes.push({
        decisionId: "recover-failed-node",
        note: `Tried to uncordon ${failed.name} while it was faulted at firmware POST.`,
      });
      this.decisionLog.push({
        title: "Decision: Failed Node (Attempted force-uncordon)",
        body:
          "You cannot uncordon a server that failed POST — it is unreachable. Always inspect the out-of-band BMC/iLO console and resolve hardware faults first.",
      });
      this.setCaption(
        {
          title: `${failed.name} is physically faulted`,
          body: "Force-uncordoning cannot bring back a server stuck in hardware POST. Inspect BMC/iLO and replace failed hardware.",
        },
        at,
        events,
      );
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    this.pendingDecision = undefined;
    this.stalled = false;
    this.haltedGroupIds.delete(failed.groupId);
    markNodeDegraded(this.cluster, failed.id, false);
    this.resolveAlert(`hw-fault-${failed.id}`, at, events);

    const tracker = this.nodeTrackers.get(failed.id);
    if (tracker) {
      tracker.phase = "post";
      tracker.phaseRemaining = 60;
      tracker.failDuringPost = false;
      const prev = setNodeLifecycleState(this.cluster, failed, "post");
      events.push({ type: "node-lifecycle", at, nodeId: failed.id, from: prev, to: "post" });
      events.push({ type: "group-updated", at, groupId: failed.groupId });
    }

    this.decisionLog.push({
      title: "Decision: Failed Node Recovery",
      body:
        `Inspected BMC/iLO, remediated the faulted hardware on ${failed.name}, and rejoined the node so the worker pool could resume.`,
    });
    this.setCaption(
      {
        title: `${failed.name} hardware replaced — completing POST`,
        body: `The repaired server boots cleanly through POST, reports Ready on ${this.activeTargetVersion}, and the worker pool resumes.`,
      },
      at,
      events,
    );
  }

  private handleCanaryDecision(optionId: Id, at: number, events: SimEvent[]): void {
    if (optionId === "keep-paused-forever") {
      this.mistakes.push({
        decisionId: "unpause-worker-pool",
        note: "Attempted to leave worker pool paused indefinitely (blocks certificate rotation and leaves mixed node versions).",
      });
      this.decisionLog.push({
        title: "Decision: Canary Pool (Left workers paused)",
        body:
          "Leaving a MachineConfigPool paused long-term blocks kube-apiserver-to-kubelet-signer certificate pushes " +
          "and prevents future minor upgrades. Unpause after verifying the canary.",
      });
      this.setCaption(
        {
          title: "Warning: do not leave worker pools paused",
          body:
            "A paused MachineConfigPool blocks automatic certificate rotation (kube-apiserver-to-kubelet-signer). " +
            "Unpause the worker pool once canary verification is complete.",
        },
        at,
        events,
      );
      events.push({ type: "decision-required", at, decision: this.pendingDecision! });
      return;
    }

    this.pendingDecision = undefined;
    this.stalled = false;
    this.workersUnpausedForCanary = true;
    this.unpauseGroup("worker", at, events);
    this.stage = "nodes";
    this.decisionLog.push({
      title: "Decision: Unpaused Worker Pool After Canary",
      body: "Canary node worker-0 checked out healthy; unpaused main worker pool promptly to avoid cert rotation blockage.",
    });
    this.setCaption(
      {
        title: "Worker pool unpaused",
        body: `worker-1..worker-5 now roll out to ${this.activeTargetVersion} one by one.`,
      },
      at,
      events,
    );
    this.scheduleEligibleNodes(at, events);
  }

  private handleEusHopDecision(optionId: Id, at: number, events: SimEvent[]): void {
    this.pendingDecision = undefined;
    this.stalled = false;

    if (optionId === "unpause-workers-at-4.21") {
      this.mistakes.push({
        decisionId: "eus-hop-transition",
        note: "Chose to unpause workers at 4.21.0 instead of keeping them paused until 4.22.24.",
      });
      this.decisionLog.push({
        title: "Decision: EUS Intermediate Hop (Unpaused too early)",
        body:
          "Unpausing workers at 4.21.0 forces every worker server to reboot twice. A Control Plane Only update keeps workers paused " +
          "across 4.20 → 4.21 → 4.22 so workers reboot only once (keeping them paused now to proceed).",
      });
    } else {
      this.decisionLog.push({
        title: "Decision: EUS Intermediate Hop",
        body: "Kept workers paused on 4.20.0 while advancing the control plane to 4.22.24.",
      });
    }

    this.startEusHop2(at, events);
  }

  private handleEusFinalUnpauseDecision(_optionId: Id, at: number, events: SimEvent[]): void {
    this.pendingDecision = undefined;
    this.stalled = false;
    this.decisionLog.push({
      title: "Decision: Final Worker Unpause",
      body: "Unpaused workers after control plane reached 4.22.24; workers rebooted once straight 4.20.0 → 4.22.24.",
    });
    this.unpauseWorkersForEusFinal(at, events);
  }

  // -------------------------------------------------------------------------
  // Helpers: events, phases, alerts, progress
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

  private alertIdForDisruption(workloadId: Id, kind: DisruptionConditionKind): Id {
    return kind === "at-limit" ? `pdb-at-limit-${workloadId}` : `pdb-limit-${workloadId}`;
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
      const preExisting = cond.firedAtSimSeconds < 0;
      return {
        id: this.alertIdForDisruption(cond.workloadId, "at-limit"),
        name: "PodDisruptionBudgetAtLimit",
        severity: "warning",
        message: preExisting
          ? `PodDisruptionBudget for ${cond.workloadName} has been at its limit for hours (${cond.currentHealthy}/${cond.expectedPods} healthy, desired healthy ${cond.desiredHealthy}) — zero voluntary disruptions allowed.`
          : `PodDisruptionBudget for ${cond.workloadName} has remained at its limit for 60m (${cond.currentHealthy}/${cond.expectedPods} healthy, desired healthy ${cond.desiredHealthy}) — zero voluntary disruptions allowed.`,
        firedAtSimSeconds: cond.firedAtSimSeconds,
      };
    }

    return {
      id: this.alertIdForDisruption(cond.workloadId, "below-limit"),
      name: "PodDisruptionBudgetLimit",
      severity: "critical",
      message: `PodDisruptionBudget for ${cond.workloadName} is not satisfied for 15m (${cond.currentHealthy}/${cond.expectedPods} healthy < desired healthy ${cond.desiredHealthy}).`,
      firedAtSimSeconds: cond.firedAtSimSeconds,
    };
  }

  private seedInitialDisruptionAlerts(): void {
    for (const cond of this.disruptionMonitor.getActiveConditions(this.cluster.workloads)) {
      const alert = this.buildDisruptionAlert({
        workloadId: cond.workloadId,
        workloadName: cond.workloadName,
        kind: cond.kind,
        expectedPods: cond.expectedPods,
        currentHealthy: cond.currentHealthy,
        desiredHealthy: cond.desiredHealthy,
        firedAtSimSeconds: cond.firedAtSimSeconds ?? 0,
      });
      if (!this.alerts.some((a) => a.id === alert.id)) {
        this.alerts.push(alert);
      }
    }
  }

  private syncDisruptionAlerts(dt: number, at: number, events: SimEvent[]): void {
    const transitions = this.disruptionMonitor.step(dt, at, this.cluster.workloads);
    for (const tr of transitions) {
      const alertId = this.alertIdForDisruption(tr.workloadId, tr.kind);
      if (tr.active) {
        this.fireAlert(this.buildDisruptionAlert(tr), events);
      } else {
        this.resolveAlert(alertId, at, events);
      }
    }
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

    if (this.scenarioId === "control-plane-only") {
      const cpNodes = this.cluster.nodes.filter((n) => n.role === "control-plane");
      const workerNodes = this.cluster.nodes.filter((n) => n.role !== "control-plane");
      const cpDoneHop1 = cpNodes.filter((n) => n.version !== "4.20.0").length;
      const cpDoneHop2 = cpNodes.filter((n) => n.version === this.finalTargetVersion).length;
      const workersDone = workerNodes.filter((n) => n.version === this.finalTargetVersion).length;

      const opTotal = Math.max(1, this.operators.length - 1);
      const opDone = this.operators.filter(
        (o) => o.runlevel < 80 && o.doneForTarget,
      ).length;

      if (this.eusHop === 1) {
        const opFrac = this.stage === "operators" ? opDone / opTotal : this.stage === "nodes" ? 1 : 0;
        return Math.min(
          0.35,
          0.02 + opFrac * 0.18 + (cpDoneHop1 / Math.max(1, cpNodes.length)) * 0.15,
        );
      }
      if (!this.eusWorkersPhaseStarted) {
        const opFrac = this.stage === "operators" ? opDone / opTotal : this.stage === "nodes" ? 1 : 0;
        return Math.min(
          0.68,
          0.35 + opFrac * 0.18 + (cpDoneHop2 / Math.max(1, cpNodes.length)) * 0.15,
        );
      }
      return Math.min(0.99, 0.68 + (workersDone / Math.max(1, workerNodes.length)) * 0.31);
    }

    if (this.stage === "pre-checks") return 0.02;
    if (this.stage === "cvo-resolve" || this.stage === "cvo-self-update") return 0.06;

    const nonMcoOps = this.operators.filter((o) => o.runlevel < 80);
    const doneOps = nonMcoOps.filter((o) => o.doneForTarget).length;
    if (this.stage === "operators") {
      return 0.08 + (doneOps / Math.max(1, nonMcoOps.length)) * 0.37;
    }

    const totalNodes = Math.max(1, this.cluster.nodes.length);
    const doneNodes = this.cluster.nodes.filter(
      (n) => n.version === this.finalTargetVersion && n.lifecycle === "ready",
    ).length;
    const activeNodesProgress = this.cluster.nodes.reduce((sum, n) => {
      if (n.version === this.finalTargetVersion && n.lifecycle === "ready") return sum + 1;
      if (n.lifecycle === "ready") return sum;
      return sum + 0.4;
    }, 0);

    return Math.min(0.99, 0.45 + (Math.max(doneNodes, activeNodesProgress) / totalNodes) * 0.54);
  }
}
