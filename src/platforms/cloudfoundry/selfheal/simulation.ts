import {
  buildCoreCluster,
  cloneDatacenter,
  cloneNetworkDevices,
  cloneNetworkLinks,
  cloneNodes,
  cloneWorkloads,
  type CoreCluster,
  type DebriefEntry,
  formatSimDuration,
  type MistakeRecord,
  SeededRng,
  SimClock,
} from "../../../core";
import type {
  AlertState,
  Caption,
  ClusterSnapshot,
  ClusterSpec,
  ComponentState,
  Decision,
  HostState,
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
} from "../../../core/contracts";
import {
  CF_SELFHEAL_LESSON_CONFIG,
  CF_SELFHEAL_TIMINGS,
  type CfSelfHealTimingConfig,
  createSpareDiegoCell,
  NORMAL_INITIAL_PLACEMENTS,
  TIGHT_INITIAL_PLACEMENTS,
} from "../../../lessons/cloudfoundry-cell-failure/cluster";
import { CLOUDFOUNDRY_TIMING_DEFAULTS } from "../../../lessons/cloudfoundry-upgrade/cluster";
import { BoshDeployEngine } from "../boshDeploy";
import { CLOUDFOUNDRY_VOCABULARY } from "../simulation";
import {
  BoshHealthMonitorEngine,
  formatUtcTimestamp,
  type BoshAgentTracker,
} from "./boshHm";
import { CF_SELFHEAL_CAPTIONS } from "./captions";
import {
  BOSH_CCK_ERRORS,
  BOSH_CCK_UNRESPONSIVE_OPTIONS,
  formatBoshCckScanOutput,
  formatBoshInstancesOutput,
  formatBoshTasksOutput,
  formatCfAppOutput,
  formatCfEventsOutput,
  formatCfRestartAppInstanceOutput,
  formatHmAlertLog,
  formatHmLockedDeploymentSkip,
  formatTaskApplyingResolutionLine,
  formatTaskErrorResolvingProblem,
  formatTaskScanningLine,
  formatTaskScanSummaryLine,
  SELFHEAL_COMMANDS,
  SELFHEAL_SHELL_PROMPT,
} from "./commands";
import {
  cloneSelfHealPods,
  computeCrashBackoffSeconds,
  DiegoSelfHealEngine,
  recomputeDiegoClusterState,
} from "./diego";

export const CF_SELFHEAL_VOCABULARY: PlatformVocabulary = {
  ...CLOUDFOUNDRY_VOCABULARY,
  operation: "Self-healing",
};

export interface CfSelfHealSimOptions {
  timings?: Partial<CfSelfHealTimingConfig>;
  /** Enables vSphere HA for Scenario 4 (Host Monitoring + restart VMs on sibling hosts). */
  vsphereHa?: boolean;
}

type ActiveDecisionHandler = (
  optionId: Id,
  at: number,
  events: SimEvent[],
) => void;

interface TimelineMilestones {
  vmDiedAt?: number;
  presenceExpiredAt?: number;
  replacementsAuctionedAt?: number;
  replacementsRunningAt?: number;
  hmAlertAt?: number;
  repairStartedAt?: number;
  cellRecoveredAt?: number;
}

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

function phasesForScenario(scenarioId: Id): PhaseInfo[] {
  switch (scenarioId) {
    case "cell-dies-heals":
      return [
        { id: "steady", label: "Steady state" },
        { id: "diego-layer", label: "Layer 1: Diego" },
        { id: "bosh-layer", label: "Layer 2: BOSH HM" },
        { id: "recreating", label: "Resurrector" },
        { id: "recovered", label: "Cell back (empty)" },
      ];
    case "resurrector-off-cck":
      return [
        { id: "steady", label: "Steady state" },
        { id: "diego-layer", label: "Layer 1: Diego" },
        { id: "hm-alert", label: "HM alert (off)" },
        { id: "cck", label: "Manual bosh cck" },
        { id: "recovered", label: "Cell back" },
      ];
    case "not-enough-room":
      return [
        { id: "tight", label: "Tight capacity" },
        { id: "unclaimed", label: "UNCLAIMED / down" },
        { id: "remediation", label: "Restore capacity" },
        { id: "stale-placed", label: "Auto-placed" },
        { id: "recovered", label: "Recovered" },
      ];
    case "esxi-host-fails":
      return [
        { id: "steady", label: "Steady state" },
        { id: "host-failed", label: "ESXi host dead" },
        { id: "blocked-or-ha", label: "Resurrector / HA" },
        { id: "vcenter-cck", label: "Inventory & cck" },
        { id: "recovered", label: "Recovered" },
      ];
    case "az-dark-meltdown":
      return [
        { id: "steady", label: "Steady state" },
        { id: "az-dark", label: "Rack B / z2 dark" },
        { id: "meltdown", label: "BOSH meltdown" },
        { id: "power-back", label: "Power restored" },
        { id: "recovered", label: "Cleared" },
      ];
    case "crashing-app":
      return [
        { id: "steady", label: "Steady state" },
        { id: "crash-loop", label: "App crashing" },
        { id: "backoff", label: "Restart backoff" },
        { id: "rollback", label: "App rollback" },
        { id: "recovered", label: "Healthy" },
      ];
    case "cell-dies-during-apply":
      return [
        { id: "rolling", label: "Apply Changes" },
        { id: "locked", label: "Cell dies (locked)" },
        { id: "timeout", label: "Deploy ping timeout" },
        { id: "cck-resume", label: "bosh cck & resume" },
        { id: "recovered", label: "Rollout complete" },
      ];
    case "bad-night-challenge":
      return [
        { id: "incident-1", label: "Incident 1: Cell + capacity" },
        { id: "fix-1", label: "Fix Layer 2 (cck)" },
        { id: "incident-2", label: "Incident 2: App crash" },
        { id: "fix-2", label: "Fix app layer" },
        { id: "recovered", label: "All clear" },
      ];
    default:
      return [
        { id: "steady", label: "Steady state" },
        { id: "recovered", label: "Recovered" },
      ];
  }
}

export class CloudFoundrySelfHealSimulation implements Simulation {
  readonly mode: Mode;
  private readonly scenarioId: Id;
  private readonly timings: CfSelfHealTimingConfig;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly cluster: CoreCluster;
  private readonly diego: DiegoSelfHealEngine;
  private readonly boshHm: BoshHealthMonitorEngine;
  private readonly phases: PhaseInfo[];

  private readonly hostStates = new Map<Id, HostState>();
  private readonly deadHostIds = new Set<Id>();
  private readonly removedHostIds = new Set<Id>();
  private readonly alerts: AlertState[] = [];
  private readonly firedAlertNames: string[] = [];
  private readonly operationLog: LogLine[] = [];
  private readonly mistakes: MistakeRecord[] = [];
  private readonly decisionDebrief: DebriefEntry[] = [];
  private readonly milestones: TimelineMilestones = {};

  // Availability tracking (an app is UP while >= 1 routable non-suspect instance is running).
  private totalTrackedSeconds = 0;
  private readonly upSecondsByWorkload = new Map<Id, number>();
  private readonly unavoidableGraceSecondsByWorkload = new Map<Id, number>();

  // Capacity tracking for debrief
  private worstFreeMemoryGiB: number;
  private worstFreeFraction: number;

  private currentPhaseId: Id;
  private finished = false;
  private stalled = false;
  private caption: Caption;
  private pendingDecision?: Decision;
  private activeDecisionHandler?: ActiveDecisionHandler;

  // Scenario-specific state flags
  private vsphereHaEnabled: boolean;
  private failureInjected = false;
  private diegoRecoveredNoted = false;
  private s1ChallengeAsked = false;
  private s2ActionStarted = false;
  private s2DoneAt?: number;
  private s3DecisionAsked = false;
  private s3AddingCells = false;
  private s3AddCellsElapsed = 0;
  private s3ScaledDownReports = false;
  private s3StalePlacedNoted = false;
  private s4HaChoiceAsked = false;
  private s4HaRestartStarted = false;
  private s4HaRestartDone = false;
  private s4RecoveryAsked = false;
  private s4HostRemoved = false;
  private s5DecisionAsked = false;
  private s5PowerRestored = false;
  private s6DecisionAsked = false;
  private s6RolledBack = false;
  private s6BackoffNoted = false;
  private s7Deploy?: BoshDeployEngine;
  private s7Cell7Dead = false;
  private s7Cell7HandedToDeploy = false;
  private s7DeployFailed = false;
  private s7RecoveryAsked = false;
  private s7CckDone = false;
  private s7DeployResumed = false;
  private s8Stage1Asked = false;
  private s8Stage1Fixed = false;
  private s8Incident2Triggered = false;
  private s8Incident2At?: number;
  private s8Stage2Asked = false;
  private s8Stage2Fixed = false;
  private finishCountdownAt?: number;

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
    options: CfSelfHealSimOptions = {},
  ) {
    this.mode = mode;
    this.scenarioId = scenarioId;
    this.rng = new SeededRng(seed);
    this.timings = { ...CF_SELFHEAL_TIMINGS, ...options.timings };
    this.vsphereHaEnabled = Boolean(options.vsphereHa);
    this.phases = phasesForScenario(scenarioId);
    this.currentPhaseId = this.phases[0]!.id;

    const isTight = scenarioId === "not-enough-room" || scenarioId === "bad-night-challenge";
    const resurrectorOn =
      scenarioId !== "resurrector-off-cck" && scenarioId !== "bad-night-challenge";

    const spec = cloneClusterSpec(lesson.cluster);
    if (isTight) {
      for (const m of spec.machines) {
        if (m.groupId === "diego_cell") {
          m.capacityCpu = CF_SELFHEAL_LESSON_CONFIG.tightCellMemoryGiB;
          m.capacityMemoryGiB = CF_SELFHEAL_LESSON_CONFIG.tightCellMemoryGiB;
        }
      }
    }

    this.cluster = buildCoreCluster(spec);
    for (const h of spec.hosts ?? []) {
      this.hostStates.set(h.id, {
        serverId: h.id,
        power: "on",
        healthLed: "green",
      });
    }

    // Initialize Diego engine and deterministic placement.
    this.diego = new DiegoSelfHealEngine({
      cluster: this.cluster,
      timings: this.timings,
      callbacks: {
        onPresenceExpired: (cell, at, events) => this.handlePresenceExpired(cell, at, events),
        onMissingCellDetected: (cell, placed, unclaimed, at, events) =>
          this.handleMissingCellDetected(cell, placed, unclaimed, at, events),
        onSuspectReplaced: (_pod, _cellId, at, events) => this.handleSuspectReplaced(at, events),
        onStaleUnclaimedPlaced: (pod, target, at, events) =>
          this.handleStaleUnclaimedPlaced(pod, target, at, events),
        onAuctionFailed: (pod, isStaleRetry, at, events) =>
          this.handleAuctionFailed(pod, isStaleRetry, at, events),
        onAppInstanceCrashed: (record, crashCount, backoff, at, events) =>
          this.handleAppCrashed(record, crashCount, backoff, at, events),
        onAppInstanceRestartedFromBackoff: (_pod, _at, _events) => {
          // Tracked via pod phase transition.
        },
      },
    });

    this.diego.placeInitialInstances(isTight ? TIGHT_INITIAL_PLACEMENTS : NORMAL_INITIAL_PLACEMENTS);

    // Initialize BOSH Health Monitor & Resurrector engine.
    this.boshHm = new BoshHealthMonitorEngine({
      cluster: this.cluster,
      timings: this.timings,
      resurrectorEnabled: resurrectorOn,
      callbacks: {
        onAgentTimedOut: (agent, vm, at, events) => this.handleAgentTimedOut(agent, vm, at, events),
        onDeploymentLockedSkip: (at, events) => this.handleDeploymentLockedSkip(at, events),
        onMeltdownEntered: (unhealthy, total, pct, at, events) =>
          this.handleMeltdownEntered(unhealthy, total, pct, at, events),
        onMeltdownCleared: (at, events) => this.handleMeltdownCleared(at, events),
        onScanAndFixStarted: (task, unhealthy, total, pct, at, events) =>
          this.handleScanAndFixStarted(task, unhealthy, total, pct, at, events),
        onScanAndFixPhaseCheckDone: (task, ok, unresponsive, missing, at, events) =>
          this.handleScanCheckDone(task, ok, unresponsive, missing, at, events),
        onVmRecreateStarted: (task, agent, vm, at, events) =>
          this.handleVmRecreateStarted(task, agent, vm, at, events),
        onVmRecreateFailedDeadHost: (task, agent, vm, at, events) =>
          this.handleVmRecreateFailedDeadHost(task, agent, vm, at, events),
        onVmRecreateSucceeded: (_task, _agent, vm, at, events) =>
          this.handleVmRecreateSucceeded(vm, at, events),
        onScanAndFixComplete: (task, at, events) => this.handleScanAndFixComplete(task, at, events),
        onAlert: (alert, events) => this.fireAlert(alert, events),
        onResolveAlert: (alertId, at, events) => this.resolveAlert(alertId, at, events),
        isHostDead: (hostServerId) =>
          this.deadHostIds.has(hostServerId) && !this.removedHostIds.has(hostServerId),
        pickHealthyHostInZone: (zone, excludeHostId) =>
          this.pickHealthyHostInZone(zone, excludeHostId),
      },
    });

    // Scenario 7: compose Lesson 2's BoshDeployEngine for a stemcell Apply Changes in progress.
    if (scenarioId === "cell-dies-during-apply") {
      this.initScenario7Deploy();
    }

    // Initialize availability & capacity trackers.
    for (const w of this.cluster.workloads) {
      this.upSecondsByWorkload.set(w.id, 0);
      this.unavoidableGraceSecondsByWorkload.set(w.id, 0);
    }
    const initMetrics = this.diego.getMetrics();
    this.worstFreeMemoryGiB = initMetrics.capacityRemainingMemoryGiB;
    this.worstFreeFraction = initMetrics.freeFraction;

    if (isTight) {
      this.fireAlert(
        {
          id: "kpi-rep-capacity-low",
          name: "rep.CapacityRemainingMemory",
          severity: "warning",
          message: `Diego cell free memory is ${Math.round(initMetrics.freeFraction * 100)}% (${initMetrics.capacityRemainingMemoryGiB.toFixed(1)} / ${initMetrics.totalMemoryGiB.toFixed(1)} GiB) — below the 35% three-AZ guidance.`,
          firedAtSimSeconds: 0,
        },
        [],
      );
      this.caption = CF_SELFHEAL_CAPTIONS.s3TightCapacityStart(initMetrics.freeFraction * 100);
    } else {
      this.caption = CF_SELFHEAL_CAPTIONS.introHealthy(resurrectorOn, initMetrics.freeFraction * 100);
    }

    this.appendComment(
      0,
      `Ops Manager ${CF_SELFHEAL_LESSON_CONFIG.opsManagerVersion} / EAR ${CF_SELFHEAL_LESSON_CONFIG.earVersion} — ${this.boshHm.getTotalDeploymentAgents()} deployment VMs, Resurrector ${resurrectorOn ? "ON" : "OFF"}, vSphere HA ${this.vsphereHaEnabled ? "ON" : "OFF"}`,
    );
  }

  private initScenario7Deploy(): void {
    const oldVer = `${CF_SELFHEAL_LESSON_CONFIG.earVersion} (${CF_SELFHEAL_LESSON_CONFIG.fromStemcell})`;
    const newVer = `${CF_SELFHEAL_LESSON_CONFIG.earVersion} (${CF_SELFHEAL_LESSON_CONFIG.toStemcell})`;

    for (const node of this.cluster.nodes) {
      if (node.groupId === "diego_cell") {
        // z1 (0..2) and z2 (3..5) already updated; z3 (6..8) still on old stemcell.
        node.version = node.zone === "z3" ? oldVer : newVer;
      }
    }
    // Keep diego_cell/6's initial evacuation from landing on diego_cell/7 (which dies at t=20 s).
    this.cluster.preferNoScheduleNodeIds.add("diego_cell-7");

    this.s7Deploy = new BoshDeployEngine({
      cluster: this.cluster,
      groups: [
        {
          id: "diego_cell",
          name: "diego_cell",
          order: 15,
          canaries: 0,
          maxInFlight: "4%",
          serial: true,
          targetVersion: newVer,
        },
      ],
      timings: {
        ...CLOUDFOUNDRY_TIMING_DEFAULTS,
        vmRecreateSeconds: 120,
        agentPingTimeoutSeconds: this.timings.deployPingTimeoutSeconds,
      },
      recreateVms: true,
      toStemcell: CF_SELFHEAL_LESSON_CONFIG.toStemcell,
      rng: this.rng,
      failRecreateVmIds: ["diego_cell-7"],
      startingTaskId: 100,
      callbacks: {
        onLog: (at, text, level) => this.appendLog(at, text, level),
        onAlert: (alert, events) => this.fireAlert(alert, events),
        onResolveAlert: (alertId, at, events) => this.resolveAlert(alertId, at, events),
        onRecreateAgentTimeout: (vm, _vmCid, _agentId, at, events) => {
          this.s7DeployFailed = true;
          this.boshHm.setDeploymentLocked(false);
          this.boshHm.recordExternalTask({
            state: "error",
            startedAt: 0,
            finishedAt: at,
            user: "ops_manager",
            deployment: CF_SELFHEAL_LESSON_CONFIG.deploymentName,
            description: "create deployment",
            result: "error",
          });
          this.setPhase("timeout", at, events);
          this.setCaption(CF_SELFHEAL_CAPTIONS.s7DeployTimedOut(vm.name), at, events);
        },
      },
    });

    this.boshHm.setDeploymentLocked(true);
    this.s7Deploy.start(0, []);
  }

  // -------------------------------------------------------------------------
  // Simulation interface
  // -------------------------------------------------------------------------

  snapshot(): ClusterSnapshot {
    const components = this.buildComponents();
    const groups = this.buildGroups();
    return {
      simSeconds: this.clock.now,
      platformId: "cloudfoundry-selfheal",
      platformName: "Cloud Foundry",
      vocabulary: { ...CF_SELFHEAL_VOCABULARY },
      fromVersion: CF_SELFHEAL_LESSON_CONFIG.earVersion,
      toVersion: CF_SELFHEAL_LESSON_CONFIG.earVersion,
      clusterVersion: CF_SELFHEAL_LESSON_CONFIG.earVersion,
      phases: this.phases.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress: this.computeOverallProgress(),
      finished: this.finished,
      stalled: this.stalled,
      datacenter: cloneDatacenter(this.cluster),
      nodes: cloneNodes(this.cluster.nodes),
      workloads: cloneWorkloads(this.cluster.workloads),
      pods: cloneSelfHealPods(this.cluster.pods),
      components,
      groups,
      alerts: this.alerts.map((a) => ({ ...a })),
      caption: {
        ...this.caption,
        term: this.caption.term ? { ...this.caption.term } : undefined,
      },
      ...(this.pendingDecision !== undefined
        ? {
            pendingDecision: {
              id: this.pendingDecision.id,
              prompt: this.pendingDecision.prompt,
              options: this.pendingDecision.options.map((o) => ({ ...o })),
              ...(this.pendingDecision.style !== undefined
                ? { style: this.pendingDecision.style }
                : {}),
              ...(this.pendingDecision.shellPrompt !== undefined
                ? { shellPrompt: this.pendingDecision.shellPrompt }
                : {}),
            },
          }
        : {}),
      operationLog: this.operationLog.map((l) => ({ ...l })),
      hostStates: [...this.hostStates.values()].map((h) => ({ ...h })),
      selfHealing: this.boshHm.getSelfHealingState(),
    };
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
      this.recordAvailabilityAndCapacity(now - prev);
      remaining -= dt;
    }

    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished || this.pendingDecision || this.stalled) return [];

    const collected: SimEvent[] = [];
    const maxSeconds = 4000;
    let stepped = 0;

    while (stepped < maxSeconds && !this.finished && !this.pendingDecision && !this.stalled) {
      const batch = this.advance(1);
      stepped += 1;
      collected.push(...batch);

      const meaningful = batch.some(
        (e) =>
          e.type === "phase-changed" ||
          e.type === "node-lifecycle" ||
          e.type === "pod-pending" ||
          e.type === "pod-crashed" ||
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
    if (!this.pendingDecision || this.pendingDecision.id !== action.decisionId) return [];
    const handler = this.activeDecisionHandler;
    if (!handler) return [];

    const events: SimEvent[] = [];
    const at = this.clock.now;
    this.pendingDecision = undefined;
    this.activeDecisionHandler = undefined;
    this.stalled = false;

    handler(action.optionId, at, events);
    return events;
  }

  score(): ScoreReport {
    const availabilityByWorkload: Record<Id, number> = {};
    const sloMet: Record<Id, boolean> = {};
    let sloMisses = 0;
    let effectiveAvailSum = 0;

    for (const w of this.cluster.workloads) {
      const up = this.upSecondsByWorkload.get(w.id) ?? 0;
      const total = this.totalTrackedSeconds;
      const rawAvail = total > 0 ? Math.max(0, Math.min(1, up / total)) : 1;
      availabilityByWorkload[w.id] = rawAvail;

      const down = Math.max(0, total - up);
      const grace = this.unavoidableGraceSecondsByWorkload.get(w.id) ?? 0;
      const effectiveAvail =
        total > 0 ? Math.max(0, Math.min(1, (up + Math.min(down, grace)) / total)) : 1;
      effectiveAvailSum += effectiveAvail;

      const target = w.sloTarget ?? 0.99;
      const met = effectiveAvail >= target;
      sloMet[w.id] = met;
      if (!met) sloMisses++;
    }

    const avgEffective =
      this.cluster.workloads.length > 0 ? effectiveAvailSum / this.cluster.workloads.length : 1;

    let totalScore = 100;
    totalScore -= sloMisses * 15;
    totalScore -= Math.round((1 - avgEffective) * 25);
    totalScore -= this.mistakes.length * 15;
    if (!this.finished) {
      totalScore = Math.min(totalScore, 50);
    }

    const debrief = this.buildDebrief();

    return {
      availabilityByWorkload,
      sloMet,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes.map((m) => ({ ...m })),
      total: Math.max(0, Math.min(100, Math.round(totalScore))),
      debrief,
    };
  }

  // -------------------------------------------------------------------------
  // Tick orchestration across all 8 scenarios
  // -------------------------------------------------------------------------

  private stepTick(dt: number, at: number, events: SimEvent[]): void {
    // 1. Step Diego & BOSH HM engines every tick.
    this.diego.step(dt, at, events);
    this.boshHm.step(dt, at, events);

    // 2. Scenario-specific choreography.
    switch (this.scenarioId) {
      case "cell-dies-heals":
        this.stepScenario1(at, events);
        break;
      case "resurrector-off-cck":
        this.stepScenario2(at, events);
        break;
      case "not-enough-room":
        this.stepScenario3(dt, at, events);
        break;
      case "esxi-host-fails":
        this.stepScenario4(at, events);
        break;
      case "az-dark-meltdown":
        this.stepScenario5(at, events);
        break;
      case "crashing-app":
        this.stepScenario6(at, events);
        break;
      case "cell-dies-during-apply":
        this.stepScenario7(dt, at, events);
        break;
      case "bad-night-challenge":
        this.stepScenario8(at, events);
        break;
      default:
        break;
    }

    // 3. Delayed clean finish so final caption & recovered state stay visible briefly.
    if (this.finishCountdownAt !== undefined && at >= this.finishCountdownAt - 1e-6 && !this.finished) {
      this.finishCountdownAt = undefined;
      this.finished = true;
      events.push({ type: "finished", at, success: this.mistakes.length === 0 });
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 1: A cell dies, everything heals
  // -------------------------------------------------------------------------

  private stepScenario1(at: number, events: SimEvent[]): void {
    if (!this.failureInjected && at >= 10) {
      this.failureInjected = true;
      this.killCellVm("diego_cell-4", at, events);
      this.setPhase("diego-layer", at, events);
      this.grantGrace("admin-portal", 60);
    }

    if (
      this.milestones.cellRecoveredAt !== undefined &&
      !this.s1ChallengeAsked &&
      at >= this.milestones.cellRecoveredAt + 10
    ) {
      this.s1ChallengeAsked = true;
      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s1-empty-cell-rebalance",
            prompt:
              "diego_cell/4 has been recreated by the BOSH Resurrector and is back online with 0 app instances. What should you do?",
            options: [
              {
                id: "leave-empty",
                label: "Leave diego_cell/4 empty — Diego does not move running instances back (Recommended)",
                detail:
                  "An empty recreated cell is normal and healthy. New pushes, scaling, and restarts will naturally place onto it.",
              },
              {
                id: "run-az-rebalance",
                label: "Run the optional EAR 11.0 Rebalance App Instances Across AZs errand (rebalance_lrps)",
                detail:
                  "Off by default; only needed if AZ distribution is skewed above the 10% threshold (rebalances across AZs, never between cells in one AZ).",
              },
              {
                id: "restart-all-apps",
                label: "Restart all apps to redistribute instances onto diego_cell/4",
                detail: "Causes avoidable disruption across running apps just to fill a healthy empty cell.",
              },
            ],
          },
          (optId, actAt, actEvents) => {
            if (optId === "leave-empty") {
              this.decisionDebrief.push({
                title: "Recreated cell left empty (Diego default)",
                body: "Correct. Diego does not redistribute running instances onto a newly recreated cell; leaving it empty avoids unnecessary churn.",
              });
              this.setCaption(
                CF_SELFHEAL_CAPTIONS.scenarioComplete(
                  "Two-layer self-healing complete",
                  "Diego replaced the app instances in about 45 s, and the BOSH Resurrector recreated diego_cell/4 minutes later. Leaving the recreated cell empty is the standard Cloud Foundry behavior.",
                ),
                actAt,
                actEvents,
              );
            } else if (optId === "run-az-rebalance") {
              const moved = this.diego.runEarAzRebalanceErrand(actAt, actEvents);
              this.appendComment(
                actAt,
                `EAR 11.0 errand rebalance_lrps (Rebalance App Instances Across AZs): rebalanced ${moved} instance(s) across AZs (threshold 10%, cooldown 300 s).`,
              );
              this.decisionDebrief.push({
                title: "EAR 11.0 AZ rebalancing errand",
                body: `Optional EAR 11.0 feature (off by default). It only rebalances across AZs when imbalance exceeds 10% (moved ${moved} instance(s)), never between cells within a single AZ.`,
              });
              this.setCaption(
                CF_SELFHEAL_CAPTIONS.scenarioComplete(
                  "AZ rebalance errand completed",
                  `The optional EAR 11.0 rebalance_lrps errand balanced AZ skew (${moved} instance(s)). Note it is off by default and does not rebalance between cells inside the same AZ.`,
                ),
                actAt,
                actEvents,
              );
            } else {
              this.recordMistake(
                "s1-empty-cell-rebalance",
                "Restarted apps solely to fill an empty recreated Diego cell — Diego intentionally avoids moving running instances.",
              );
              this.setCaption(
                CF_SELFHEAL_CAPTIONS.scenarioComplete(
                  "Unnecessary app restarts",
                  "Diego deliberately does not move running instances onto a recreated cell. Leaving it empty is healthy; new placements will use it automatically.",
                ),
                actAt,
                actEvents,
              );
            }
            this.scheduleFinish(actAt + 15);
          },
          at,
          events,
        );
      } else {
        this.scheduleFinish(at + 15);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 2: Resurrector off — fix it by hand (hands-on)
  // -------------------------------------------------------------------------

  private stepScenario2(at: number, events: SimEvent[]): void {
    if (!this.failureInjected && at >= 10) {
      this.failureInjected = true;
      this.appendCommand(0, SELFHEAL_COMMANDS.boshUpdateResurrectionOff);
      this.appendComment(0, "Resurrector disabled for this scenario (bosh update-resurrection off).");
      this.killCellVm("diego_cell-4", at, events);
      this.setPhase("diego-layer", at, events);
      this.grantGrace("admin-portal", 60);
    }

    if (
      this.milestones.hmAlertAt !== undefined &&
      !this.s2ActionStarted &&
      at >= this.milestones.hmAlertAt + 10
    ) {
      this.s2ActionStarted = true;
      this.setPhase("cck", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.s2ResurrectorOffDiagnose(), at, events);

      if (this.mode === "walkthrough") {
        // Demonstrate `bosh instances` -> `bosh cck` -> option 4 -> `apply resolutions` -> `Succeeded`.
        this.runBoshInstancesCommand(at);
        this.runBoshCckInteractiveWalkthrough(at, events);
      } else {
        this.openS2CommandPicker(at, events);
      }
    }

    if (this.s2DoneAt !== undefined && at >= this.s2DoneAt + 15) {
      this.s2DoneAt = undefined;
      this.scheduleFinish(at);
    }
  }

  private openS2CommandPicker(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s2-terminal-cmd",
        prompt:
          "BOSH HM alerted that diego_cell/4 timed out, and the Resurrector is OFF. Choose your BOSH command:",
        style: "command",
        shellPrompt: SELFHEAL_SHELL_PROMPT,
        options: [
          {
            id: "cmd-instances",
            label: SELFHEAL_COMMANDS.boshInstances,
            detail: "Inspect deployment instance states and verify which VM has an unresponsive agent.",
          },
          {
            id: "cmd-cck",
            label: SELFHEAL_COMMANDS.boshCck,
            detail: "Run interactive cloud-check to inspect problems and choose a resolution.",
          },
          {
            id: "cmd-cck-auto",
            label: SELFHEAL_COMMANDS.boshCckAuto,
            detail: "Run non-interactive cloud-check with default automatic resolutions.",
          },
          {
            id: "cmd-tasks",
            label: SELFHEAL_COMMANDS.boshTasksAll,
            detail: "Inspect recent BOSH tasks (including hidden scan-and-fix tasks).",
          },
        ],
      },
      (optId, actAt, actEvents) => {
        if (optId === "cmd-instances") {
          this.runBoshInstancesCommand(actAt);
          this.openS2CommandPicker(actAt, actEvents);
          return;
        }
        if (optId === "cmd-tasks") {
          this.appendCommand(actAt, SELFHEAL_COMMANDS.boshTasksAll);
          this.appendOutput(actAt, formatBoshTasksOutput(this.boshHm.getTasks(), true));
          this.openS2CommandPicker(actAt, actEvents);
          return;
        }
        if (optId === "cmd-cck-auto") {
          this.runBoshCckAutoTrap("s2-terminal-cmd", actAt, actEvents);
          this.openS2CommandPicker(actAt, actEvents);
          return;
        }
        // `bosh cck` -> show problem table and open resolution picker.
        this.appendCommand(actAt, SELFHEAL_COMMANDS.boshCck);
        const problems = this.boshHm.scanProblems();
        this.appendOutput(actAt, formatBoshCckScanOutput(problems));
        this.openCckResolutionPicker("s2-cck-resolution", actAt, actEvents, () => {
          this.setCaption(CF_SELFHEAL_CAPTIONS.s2CckRecreating("diego_cell/4"), actAt, actEvents);
        });
      },
      at,
      events,
    );
  }

  // -------------------------------------------------------------------------
  // Scenario 3: Not enough room (~8% free)
  // -------------------------------------------------------------------------

  private stepScenario3(dt: number, at: number, events: SimEvent[]): void {
    if (!this.failureInjected && at >= 10) {
      this.failureInjected = true;
      this.killCellVm("diego_cell-4", at, events);
      this.setPhase("unclaimed", at, events);
      // Unavoidable gap until learner gets the decision at t=65 + next convergence pass + startup (~125 s).
      this.grantGrace("admin-portal", 130);
    }

    if (
      this.milestones.replacementsAuctionedAt !== undefined &&
      !this.s3DecisionAsked &&
      at >= 65
    ) {
      this.s3DecisionAsked = true;
      const adminWl = this.cluster.workloads.find((w) => w.id === "admin-portal")!;
      this.appendCommand(at, SELFHEAL_COMMANDS.cfApp("admin-portal"));
      this.appendOutput(at, formatCfAppOutput(adminWl, this.diego.getPods(), at));
      this.setPhase("remediation", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.s3AdminPortalDown(), at, events);

      if (this.mode === "challenge") {
        this.openDecision(
          {
            id: "s3-capacity-choice",
            prompt:
              "Tight foundation (~8% free). 3 replacement instances (including single-instance admin-portal) are down with 'insufficient resources: memory'. How do you respond?",
            options: [
              {
                id: "scale-down-reports",
                label: "Scale down non-critical reports (cf scale reports -i 0) to free memory now (Recommended)",
                detail:
                  "Frees 2+ GiB on two healthy cells immediately so stale-unclaimed-lrp places admin-portal at the next 30 s pass; Resurrector still recreates diego_cell/4.",
              },
              {
                id: "wait-resurrector",
                label: "Wait for the BOSH Resurrector to recreate diego_cell/4 (~5 min)",
                detail:
                  "No manual change needed — once diego_cell/4 returns empty, stale-unclaimed-lrp places all down instances within about 30–60 s (longer admin-portal outage).",
              },
              {
                id: "add-diego-cells",
                label: "Add Diego cells in Ops Manager (Resource Config → Apply Changes)",
                detail:
                  "Adds 3 cells (1 per AZ) for long-term 35% headroom, but Apply Changes is slower (~8 min) and locks the deployment against the Resurrector while running.",
              },
              {
                id: "cck-auto",
                label: "Run bosh cck --auto to speed up cell recovery",
                detail: "Attempts automatic cloud-check on the unresponsive cell.",
              },
            ],
          },
          (optId, actAt, actEvents) => {
            if (optId === "scale-down-reports") {
              this.s3ScaledDownReports = true;
              this.appendCommand(actAt, SELFHEAL_COMMANDS.cfScale("reports", 0));
              this.appendComment(
                actAt,
                "Scaled non-critical reports to 0 instances; freed 2.03 GiB each on diego_cell/1 and diego_cell/7.",
              );
              this.diego.scaleAppDown("reports", 0, actAt);
              this.decisionDebrief.push({
                title: "Immediate mitigation: scaled down non-critical reports",
                body: "Freeing memory on healthy cells let BBS's 30 s stale-unclaimed-lrp re-auction place admin-portal within ~30–60 s instead of waiting ~5 min for the Resurrector. Long-term fix: size cells for ~35% free (N+1).",
              });
              return;
            }
            if (optId === "wait-resurrector") {
              this.grantGrace("admin-portal", 460);
              this.decisionDebrief.push({
                title: "Waited for BOSH Resurrector (~5 min)",
                body: "Valid choice when no non-critical app can be scaled down. Once diego_cell/4 returned empty, stale-unclaimed-lrp placed all 3 down instances automatically within about 30–60 s.",
              });
              return;
            }
            if (optId === "add-diego-cells") {
              this.s3AddingCells = true;
              this.s3AddCellsElapsed = 0;
              this.grantGrace("admin-portal", 560);
              this.boshHm.setDeploymentLocked(true);
              this.appendComment(
                actAt,
                "Ops Manager: Installation Dashboard → Elastic Application Runtime → Resource Config → Diego Cell Instances 9 → 12 → Save → Review Pending Changes → Apply Changes.",
              );
              this.decisionDebrief.push({
                title: "Added Diego cells via Resource Config → Apply Changes",
                body: "Builds permanent 35% headroom across all 3 AZs, though slower than waiting for the Resurrector (~5 min) or scaling down a non-critical app.",
              });
              return;
            }
            // Trap: `bosh cck --auto`
            this.runBoshCckAutoTrap("s3-capacity-choice", actAt, actEvents);
            this.grantGrace("admin-portal", 460);
          },
          at,
          events,
        );
      } else {
        // Walkthrough shows the Resurrector path + stale-unclaimed-lrp auto-placement.
        this.grantGrace("admin-portal", 460);
      }
    }

    // Handle optional "Add Diego cells" Apply Changes flow in Scenario 3.
    if (this.s3AddingCells) {
      this.s3AddCellsElapsed += dt;
      if (this.s3AddCellsElapsed >= 360 - 1e-6) {
        this.s3AddingCells = false;
        this.boshHm.setDeploymentLocked(false);
        const hosts: { idx: number; hostId: Id }[] = [
          { idx: 9, hostId: "esxi-a1" },
          { idx: 10, hostId: "esxi-b1" },
          { idx: 11, hostId: "esxi-c1" },
        ];
        for (const h of hosts) {
          const spec = createSpareDiegoCell(
            h.idx,
            h.hostId,
            CF_SELFHEAL_LESSON_CONFIG.tightCellMemoryGiB,
          );
          const node: NodeState = {
            id: spec.id,
            name: spec.name,
            role: spec.role,
            groupId: spec.groupId,
            lifecycle: "ready",
            schedulable: true,
            version: CF_SELFHEAL_LESSON_CONFIG.earVersion,
            power: "on",
            healthLed: "green",
            capacityCpu: spec.capacityCpu,
            allocatedCpu: 0,
            capacityMemoryGiB: spec.capacityMemoryGiB,
            allocatedMemoryGiB: 0,
            hostServerId: spec.hostServerId,
            zone: spec.zone,
          };
          this.cluster.nodes.push(node);
          this.cluster.groups.find((g) => g.id === "diego_cell")?.nodeIds.push(node.id);
          this.diego.registerCell(node.id, at, true);
          this.boshHm.registerNewVm(node, h.idx, at);
          events.push({ type: "node-lifecycle", at, nodeId: node.id, from: "starting", to: "ready" });
        }
        this.appendComment(
          at,
          "Apply Changes added diego_cell/9..11 across z1/z2/z3. Deployment lock released; stale-unclaimed-lrp will place down instances at next 30 s convergence.",
        );
      }
    }

    // Finish once cell is back AND all pending/starting replacements are running.
    const allRunning = !this.diego
      .getPods()
      .some((p) => p.phase === "pending" || p.phase === "starting");
    const cellReady = this.getNode("diego_cell-4")?.lifecycle === "ready";
    if (
      this.milestones.cellRecoveredAt !== undefined &&
      cellReady &&
      allRunning &&
      this.s3StalePlacedNoted &&
      this.finishCountdownAt === undefined
    ) {
      if (this.s3ScaledDownReports) {
        this.appendComment(at, "diego_cell/4 is back; reports can now be scaled back up.");
      }
      this.setPhase("recovered", at, events);
      this.setCaption(
        CF_SELFHEAL_CAPTIONS.scenarioComplete(
          "Capacity & stale-unclaimed recovery complete",
          "Capacity is the real safety net: keep about 35% free memory across three AZs (N+1) so lost instances place immediately instead of sitting down with 'insufficient resources: memory'.",
        ),
        at,
        events,
      );
      this.scheduleFinish(at + 15);
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 4: A whole ESXi host fails (no vSphere HA vs HA variant)
  // -------------------------------------------------------------------------

  private stepScenario4(at: number, events: SimEvent[]): void {
    // In challenge mode, let the learner explore either default (no vSphere HA) or the HA variant.
    if (this.mode === "challenge" && !this.s4HaChoiceAsked && at >= 5) {
      this.s4HaChoiceAsked = true;
      this.openDecision(
        {
          id: "s4-vsphere-ha-setting",
          prompt:
            "Scenario 4 setup: Choose vSphere HA cluster configuration before esxi-b2 fails:",
          options: [
            {
              id: "ha-off",
              label: "vSphere HA Off (default — see why Resurrector blocks on a dead ESXi host)",
              detail:
                "Shows why BOSH cannot delete VMs on an unreachable host and walks through Remove from Inventory + bosh cck.",
            },
            {
              id: "ha-on",
              label: "vSphere HA On (Host Monitoring + Shut down and restart VMs)",
              detail:
                "vSphere HA restarts esxi-b2's 4 VMs onto esxi-b1/esxi-b3 before BOSH Health Monitor even times them out.",
            },
          ],
        },
        (optId, actAt, _actEvents) => {
          this.vsphereHaEnabled = optId === "ha-on";
          this.appendComment(
            actAt,
            `vSphere HA set to ${this.vsphereHaEnabled ? "ON (Host Monitoring + Shut down and restart VMs)" : "OFF"}.`,
          );
        },
        at,
        events,
      );
      return;
    }

    if (!this.failureInjected && at >= 10) {
      this.failureInjected = true;
      this.killEsxiHost("esxi-b2", "not responding", "faulted", "red", at, events);
      this.setPhase("host-failed", at, events);
      this.grantGrace("admin-portal", 60);
      this.setCaption(
        this.vsphereHaEnabled
          ? CF_SELFHEAL_CAPTIONS.s4HostDiedWithHa("esxi-b2")
          : CF_SELFHEAL_CAPTIONS.s4HostDiedNoHa("esxi-b2"),
        at,
        events,
      );
    }

    // Variant B: vSphere HA ON -> restarts VMs on sibling hosts esxi-b1 / esxi-b3 before HM 60–120 s timeout!
    if (this.vsphereHaEnabled && this.failureInjected) {
      if (!this.s4HaRestartStarted && at >= 20) {
        this.s4HaRestartStarted = true;
        this.setPhase("blocked-or-ha", at, events);
        this.setHostState("esxi-b1", "on", "amber", "HA restarting VMs");
        this.setHostState("esxi-b3", "on", "amber", "HA restarting VMs");
        this.appendComment(
          at,
          "vSphere HA detected esxi-b2 isolation; restarting 4 VMs onto esxi-b1 and esxi-b3.",
        );
        for (const vm of this.getVmsOnHost("esxi-b2")) {
          const prev = vm.lifecycle;
          vm.lifecycle = "starting";
          vm.power = "on";
          vm.healthLed = "amber";
          vm.activity = "HA restarting VM";
          events.push({ type: "node-lifecycle", at, nodeId: vm.id, from: prev, to: "starting" });
        }
      }

      if (
        this.s4HaRestartStarted &&
        !this.s4HaRestartDone &&
        at >= 20 + this.timings.vsphereHaRestartSeconds
      ) {
        this.s4HaRestartDone = true;
        const vms = this.getVmsOnHost("esxi-b2");
        vms.forEach((vm, idx) => {
          vm.hostServerId = idx % 2 === 0 ? "esxi-b1" : "esxi-b3";
          const prev = vm.lifecycle;
          vm.lifecycle = "ready";
          vm.schedulable = vm.role !== "control-plane";
          vm.power = "on";
          vm.healthLed = "green";
          delete vm.activity;
          events.push({ type: "node-lifecycle", at, nodeId: vm.id, from: prev, to: "ready" });
          this.boshHm.restoreAgent(vm.id, at, events);
          if (vm.groupId === "diego_cell") {
            this.diego.restoreCell(vm.id, at);
          }
        });
        this.setHostState("esxi-b1", "on", "green");
        this.setHostState("esxi-b3", "on", "green");
        this.milestones.cellRecoveredAt = at;
        this.setPhase("recovered", at, events);
        this.setCaption(CF_SELFHEAL_CAPTIONS.s4VsphereHaRecovery("esxi-b2"), at, events);
        this.decisionDebrief.push({
          title: "vSphere HA recovered the host failure before BOSH noticed",
          body: "vSphere HA restarted all 4 VMs on healthy z2 hosts before HM's about 60–120 s timeout fired. Ops Manager recommends vSphere HA because the BOSH Resurrector cannot recover VMs on a dead ESXi host.",
        });
        this.scheduleFinish(at + 15);
      }
      return;
    }

    // Path A (no vSphere HA): walkthrough removes host & runs cck automatically after Resurrector fails.
    if (
      this.mode === "walkthrough" &&
      this.boshHm.getSelfHealingState().state === "blocked" &&
      !this.s4HostRemoved &&
      this.milestones.repairStartedAt !== undefined &&
      at >= this.milestones.repairStartedAt + 65
    ) {
      this.performS4RemoveHostAndCck(at, events);
    }
  }

  private openS4RecoveryDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s4-dead-host-recovery",
        prompt:
          "The Resurrector failed with 'Error resolving problem' because vCenter cannot delete VMs on unreachable host esxi-b2. What is the documented fix?",
        options: [
          {
            id: "remove-host-and-cck",
            label: "In vCenter: Remove esxi-b2 from Inventory, re-upload stemcells (--fix), then run bosh cck → Recreate VM (Recommended)",
            detail:
              "Allows BOSH CPI to recreate all 4 VMs onto healthy sibling hosts esxi-b1 and esxi-b3 in z2.",
          },
          {
            id: "retry-cck-now",
            label: "Run bosh cck → Recreate VM right now without touching vCenter",
            detail: "Tries deleting the VMs while esxi-b2 is still unreachable in vCenter.",
          },
          {
            id: "cck-auto",
            label: "Run bosh cck --auto",
            detail: "Runs non-interactive cloud-check.",
          },
        ],
      },
      (optId, actAt, actEvents) => {
        if (optId === "remove-host-and-cck") {
          this.decisionDebrief.push({
            title: "Dead ESXi host recovery: Remove from Inventory + stemcell --fix + bosh cck",
            body: "Correct. Without vSphere HA, BOSH cannot delete a VM on an unavailable ESXi host until the host is removed from vCenter inventory.",
          });
          this.performS4RemoveHostAndCck(actAt, actEvents);
          return;
        }
        if (optId === "retry-cck-now") {
          this.recordMistake(
            "s4-dead-host-recovery",
            "Retried bosh cck before removing dead host esxi-b2 from vCenter inventory — VM deletion fails again.",
          );
          this.appendCommand(actAt, SELFHEAL_COMMANDS.boshCck);
          this.appendOutput(actAt, formatTaskErrorResolvingProblem(57), "error");
          this.openS4RecoveryDecision(actAt, actEvents);
          return;
        }
        this.runBoshCckAutoTrap("s4-dead-host-recovery", actAt, actEvents);
        this.openS4RecoveryDecision(actAt, actEvents);
      },
      at,
      events,
    );
  }

  private performS4RemoveHostAndCck(at: number, events: SimEvent[]): void {
    this.s4HostRemoved = true;
    this.removedHostIds.add("esxi-b2");
    this.setHostState("esxi-b2", "off", "off", "removed from inventory");
    this.boshHm.clearDeadHostBlock();
    this.appendComment(at, "vCenter: Removed failed host esxi-b2 from Inventory.");
    this.appendCommand(at, SELFHEAL_COMMANDS.boshUploadStemcellFix);
    this.appendComment(at, "Stemcells verified on remaining hosts in z2.");
    this.appendCommand(at, SELFHEAL_COMMANDS.boshCck);
    const problems = this.boshHm.scanProblems();
    this.appendOutput(at, formatBoshCckScanOutput(problems));
    this.appendComment(at, `Selected: ${BOSH_CCK_UNRESPONSIVE_OPTIONS[3]} (Continue? [yN]: y)`);
    this.boshHm.startManualCckRecreate(at, events);
    this.setPhase("vcenter-cck", at, events);
    this.setCaption(CF_SELFHEAL_CAPTIONS.s4HostRemovedCck("esxi-b2"), at, events);
  }

  // -------------------------------------------------------------------------
  // Scenario 5: An AZ goes dark -> meltdown
  // -------------------------------------------------------------------------

  private stepScenario5(at: number, events: SimEvent[]): void {
    if (!this.failureInjected && at >= 10) {
      this.failureInjected = true;
      this.killEsxiHost("esxi-b1", "rack power lost", "off", "off", at, events);
      this.killEsxiHost("esxi-b2", "rack power lost", "off", "off", at, events);
      this.killEsxiHost("esxi-b3", "rack power lost", "off", "off", at, events);
      this.setPhase("az-dark", at, events);
      this.grantGrace("admin-portal", 60);
      this.setCaption(CF_SELFHEAL_CAPTIONS.s5AzDark("z2"), at, events);
    }

    if (
      this.boshHm.isInMeltdown() &&
      !this.s5DecisionAsked &&
      this.mode === "challenge" &&
      at >= 180
    ) {
      this.s5DecisionAsked = true;
      this.openDecision(
        {
          id: "s5-meltdown-response",
          prompt:
            "Rack B / z2 has lost power (14 of 41 VMs = 34% unhealthy). BOSH Resurrector is in MELTDOWN ('We are in meltdown') and Diego has moved all apps onto z1 and z3. What should you do?",
          options: [
            {
              id: "wait-for-power",
              label: "Leave meltdown alone — restore Rack B power and let z2's VMs boot back up (Recommended)",
              detail:
                "Apps are already running in z1/z3. When power returns (~25 min), VMs boot, agents heartbeat, and meltdown clears with zero recreates.",
            },
            {
              id: "cck-recreate-z2",
              label: "Run bosh cck and recreate all 14 VMs in z2 right now",
              detail: "Attempts to recreate z2-pinned VMs while every host in z2 is powered off.",
            },
            {
              id: "disable-resurrector",
              label: "Run bosh update-resurrection off to stop the outage",
              detail: "Disables the Resurrector globally during a rack power loss.",
            },
          ],
        },
        (optId, actAt, _actEvents) => {
          if (optId === "wait-for-power") {
            this.decisionDebrief.push({
              title: "Respected meltdown during AZ power loss",
              body: "Correct. Meltdown protected the foundation from thrashing while z2 was dark, and keeping > 35% free across 3 AZs let Diego keep every app running in z1 and z3.",
            });
          } else if (optId === "cck-recreate-z2") {
            this.recordMistake(
              "s5-meltdown-response",
              "Tried to bosh cck / recreate z2 VMs while Rack B was powered off — z2 VMs are pinned to z2 and every host there is dark.",
            );
            this.appendCommand(actAt, SELFHEAL_COMMANDS.boshCck);
            this.appendOutput(actAt, formatTaskErrorResolvingProblem(57), "error");
            this.appendComment(
              actAt,
              "z2 VMs are pinned to AZ z2 whose hosts are powered off; recreate fails and wastes time.",
            );
          } else {
            this.recordMistake(
              "s5-meltdown-response",
              "Turned off the Resurrector during an AZ power outage — meltdown had already paused resurrection and disabling it has no effect on the power loss.",
            );
            this.appendCommand(actAt, SELFHEAL_COMMANDS.boshUpdateResurrectionOff);
            this.appendComment(
              actAt,
              "No effect on Rack B power loss (meltdown had already paused resurrection).",
            );
          }
        },
        at,
        events,
      );
    }

    // Power returns ~25 min after outage (t = 10 + 1500 = 1510 s).
    if (
      this.failureInjected &&
      !this.s5PowerRestored &&
      at >= 10 + this.timings.azPowerRestoreSeconds
    ) {
      this.s5PowerRestored = true;
      this.setPhase("power-back", at, events);
      const z2Hosts: Id[] = ["esxi-b1", "esxi-b2", "esxi-b3"];
      for (const hId of z2Hosts) {
        this.deadHostIds.delete(hId);
        this.setHostState(hId, "on", "green");
        for (const vm of this.getVmsOnHost(hId)) {
          const prev = vm.lifecycle;
          vm.lifecycle = "ready";
          vm.schedulable = vm.role !== "control-plane";
          vm.power = "on";
          vm.healthLed = "green";
          delete vm.activity;
          events.push({ type: "node-lifecycle", at, nodeId: vm.id, from: prev, to: "ready" });
          this.boshHm.restoreAgent(vm.id, at, events);
          if (vm.groupId === "diego_cell") {
            this.diego.restoreCell(vm.id, at);
          }
        }
      }
      this.milestones.cellRecoveredAt = at;
      this.setPhase("recovered", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.s5PowerRestored(), at, events);
      this.scheduleFinish(at + 15);
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 6: The crashing app
  // -------------------------------------------------------------------------

  private stepScenario6(at: number, events: SimEvent[]): void {
    if (!this.failureInjected && at >= 10) {
      this.failureInjected = true;
      this.setPhase("crash-loop", at, events);
      this.diego.startAppCrashLoop("payments", at, events);
      // Grant unavoidable grace for initial crash observation window until decision at t=160 s.
      this.grantGrace("payments", 180);
      this.fireAlert(
        {
          id: "kpi-crashed-lrps",
          name: "bbs.CrashedActualLRPs",
          severity: "warning",
          message: "bbs.CrashedActualLRPs rose to 3 (payments instances crashing with Exited with status 1). All Diego cells and BOSH VMs are healthy.",
          firedAtSimSeconds: at,
        },
        events,
      );
      this.setCaption(CF_SELFHEAL_CAPTIONS.s6AppCrashing("payments"), at, events);
    }

    if (this.failureInjected && !this.s6BackoffNoted && at >= 65) {
      this.s6BackoffNoted = true;
      this.setPhase("backoff", at, events);
      const payWl = this.cluster.workloads.find((w) => w.id === "payments")!;
      this.appendCommand(at, SELFHEAL_COMMANDS.cfApp("payments"));
      this.appendOutput(at, formatCfAppOutput(payWl, this.diego.getPods(), at));
      this.appendCommand(at, SELFHEAL_COMMANDS.cfEvents("payments"));
      this.appendOutput(at, formatCfEventsOutput("payments", this.diego.getCrashEvents("payments")));
      const pay0 = this.diego.getPods().find((p) => p.workloadId === "payments" && p.instanceIndex === 0);
      const count = pay0?.crashCount ?? 4;
      const backoff = computeCrashBackoffSeconds(count, this.timings) ?? 60;
      if (backoff > 0) {
        this.setCaption(CF_SELFHEAL_CAPTIONS.s6AppBackoffClimbing("payments", count, backoff), at, events);
      }
    }

    if (this.failureInjected && !this.s6DecisionAsked && at >= 160) {
      this.s6DecisionAsked = true;
      this.setPhase("rollback", at, events);
      if (this.mode === "walkthrough") {
        this.rollbackPaymentsApp(at, events);
        this.scheduleFinish(at + 20);
      } else {
        this.openS6Decision(at, events);
      }
    }
  }

  private openS6Decision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s6-crashing-app-fix",
        prompt:
          "payments is in a crash loop (Exited with status 1; backoff now 2 min). cf events shows audit.app.process.crash while all 9 cells and 41 BOSH VMs are healthy. What do you do?",
        options: [
          {
            id: "rollback-app",
            label: "Roll back / fix the broken payments release (app layer) (Recommended)",
            detail:
              "Fixes the root cause in the app without touching healthy Diego cells.",
          },
          {
            id: "restart-instance",
            label: "Run cf restart-app-instance payments 0",
            detail: "Restarts instance 0 on its current broken release.",
          },
          {
            id: "bosh-cck",
            label: "Run bosh cck / recreate Diego cells",
            detail: "Treats an app crash as a BOSH / cell infrastructure failure.",
          },
          {
            id: "inspect-bosh",
            label: "Inspect bosh instances first (verify cells are healthy)",
            detail: "Checks BOSH VM status before taking action.",
          },
        ],
      },
      (optId, actAt, actEvents) => {
        if (optId === "inspect-bosh") {
          this.runBoshInstancesCommand(actAt);
          this.openS6Decision(actAt, actEvents);
          return;
        }
        if (optId === "rollback-app") {
          this.decisionDebrief.push({
            title: "Fixed the right layer: rolled back payments release",
            body: "Correct. CrashedActualLRPs and audit.app.process.crash pinpoint an app bug, not a platform failure.",
          });
          this.rollbackPaymentsApp(actAt, actEvents);
          this.scheduleFinish(actAt + 20);
          return;
        }
        if (optId === "restart-instance") {
          this.recordMistake(
            "s6-crashing-app-fix",
            "Ran cf restart-app-instance on a crashing app release — the instance restarted and crashed again with Exited with status 1.",
          );
          this.appendCommand(actAt, SELFHEAL_COMMANDS.cfRestartAppInstance("payments", 0));
          this.appendOutput(actAt, formatCfRestartAppInstanceOutput("payments", 0));
          this.diego.restartAppInstance("payments", 0, actAt, actEvents);
          this.appendComment(actAt, "Instance 0 restarted on the same broken release and will crash again.");
          this.openS6Decision(actAt, actEvents);
          return;
        }
        this.recordMistake(
          "s6-crashing-app-fix",
          "Ran bosh cck / tried recreating Diego cells for an app crash — all cells and BOSH VMs were healthy (0 problems).",
        );
        this.appendCommand(actAt, SELFHEAL_COMMANDS.boshCck);
        this.appendOutput(actAt, formatBoshCckScanOutput([]));
        this.appendComment(actAt, "All cells and BOSH VMs are healthy — nothing wrong at the BOSH layer.");
        this.openS6Decision(actAt, actEvents);
      },
      at,
      events,
    );
  }

  private rollbackPaymentsApp(at: number, events: SimEvent[]): void {
    this.s6RolledBack = true;
    this.appendComment(at, "App team rolled back payments to the previous healthy release.");
    this.diego.stopAppCrashLoop("payments", at, events);
    this.resolveAlert("kpi-crashed-lrps", at, events);
    this.setPhase("recovered", at, events);
    this.setCaption(CF_SELFHEAL_CAPTIONS.s6AppRolledBack("payments"), at, events);
  }

  // -------------------------------------------------------------------------
  // Scenario 7: A cell dies during Apply Changes (deployment lock)
  // -------------------------------------------------------------------------

  private stepScenario7(dt: number, at: number, events: SimEvent[]): void {
    // At t = 20 s, diego_cell/7 dies while diego_cell/6 is being updated by BoshDeployEngine.
    if (!this.s7Cell7Dead && at >= 20) {
      this.s7Cell7Dead = true;
      this.killCellVm("diego_cell-7", at, events);
      this.setPhase("locked", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.s7DeployLockedCellDies("diego_cell/7"), at, events);
    }

    // Right as diego_cell/6 finishes post-start, hand diego_cell/7 to BoshDeployEngine so it
    // advances directly to diego_cell/7 and hits Lesson 2's exact 600 s ping timeout.
    if (
      this.s7Deploy &&
      this.s7Cell7Dead &&
      !this.s7Cell7HandedToDeploy &&
      this.s7Deploy.getState() === "running"
    ) {
      const cell6 = this.getNode("diego_cell-6");
      const cell7 = this.getNode("diego_cell-7");
      const newVer = `${CF_SELFHEAL_LESSON_CONFIG.earVersion} (${CF_SELFHEAL_LESSON_CONFIG.toStemcell})`;
      if (
        cell6 &&
        cell7 &&
        (cell6.activity === "executing post-start" ||
          (cell6.version === newVer && cell6.lifecycle === "ready"))
      ) {
        this.s7Cell7HandedToDeploy = true;
        // Temporarily mark ready (still unschedulable) so BoshDeployEngine attempts to update diego_cell/7.
        cell7.lifecycle = "ready";
        cell7.schedulable = false;
      }
    }

    if (this.s7Deploy && this.s7Deploy.getState() === "running") {
      this.s7Deploy.step(dt, at, events);
      recomputeDiegoClusterState(this.cluster);
    }

    // After Apply Changes fails on diego_cell/7, prompt or run cck + resume Apply Changes.
    if (this.s7DeployFailed && !this.s7RecoveryAsked) {
      this.s7RecoveryAsked = true;
      if (this.mode === "walkthrough") {
        this.performS7CckAndResume(at, events);
      } else {
        this.openS7Decision(at, events);
      }
    }

    // Once manual bosh cck finishes recreating diego_cell/7, resume Apply Changes via BoshDeployEngine.
    if (this.s7CckDone && !this.s7DeployResumed && this.s7Deploy) {
      this.s7DeployResumed = true;
      this.cluster.preferNoScheduleNodeIds.delete("diego_cell-7");
      this.s7Deploy.clearRecreateFailure("diego_cell-7");
      this.boshHm.setDeploymentLocked(true);
      this.appendComment(at, "Re-running Apply Changes to complete remaining z3 cells (diego_cell/7..8).");
      this.s7Deploy.resume(at, events);
    }

    if (this.s7DeployResumed && this.s7Deploy?.getState() === "succeeded" && this.finishCountdownAt === undefined) {
      this.boshHm.setDeploymentLocked(false);
      this.setPhase("recovered", at, events);
      this.setCaption(
        CF_SELFHEAL_CAPTIONS.scenarioComplete(
          "Apply Changes completed cleanly",
          "Diego healed apps during the lock, Apply Changes failed cleanly at diego_cell/7's 600 s timeout, bosh cck recreated the VM, and the resumed Apply Changes finished the rollout.",
        ),
        at,
        events,
      );
      this.scheduleFinish(at + 15);
    }
  }

  private openS7Decision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s7-locked-deploy-recovery",
        prompt:
          "Apply Changes failed on diego_cell/7 with 'Timed out pinging VM ... after 600 seconds' and released the deployment lock. How do you recover?",
        options: [
          {
            id: "cck-then-apply",
            label: "Run bosh cck → '4: Recreate VM and wait for processes to start', then re-run Apply Changes (Recommended)",
            detail:
              "Cleanly recreates diego_cell/7 (Lesson 2's documented path) and resumes pending changes for remaining VMs.",
          },
          {
            id: "cancel-and-force",
            label: "Force through the locked deploy / run bosh cck --auto",
            detail:
              "Forcing or skipping unresponsive agents leaves a mixed stemcell state and dead cell.",
          },
        ],
      },
      (optId, actAt, actEvents) => {
        if (optId === "cck-then-apply") {
          this.decisionDebrief.push({
            title: "Recovered cleanly after locked deploy failure",
            body: "Correct. Letting Apply Changes fail and release the lock, recreating the dead cell via bosh cck, then re-running Apply Changes is the documented path.",
          });
          this.performS7CckAndResume(actAt, actEvents);
          return;
        }
        this.runBoshCckAutoTrap("s7-locked-deploy-recovery", actAt, actEvents);
        this.appendComment(
          actAt,
          "Forcing through a locked deploy or using --auto leaves a mixed stemcell state and skips unresponsive agents.",
        );
        this.openS7Decision(actAt, actEvents);
      },
      at,
      events,
    );
  }

  private performS7CckAndResume(at: number, events: SimEvent[]): void {
    this.setPhase("cck-resume", at, events);
    this.appendCommand(at, SELFHEAL_COMMANDS.boshCck);
    const problems = this.boshHm.scanProblems();
    this.appendOutput(at, formatBoshCckScanOutput(problems));
    this.appendComment(at, `Selected: ${BOSH_CCK_UNRESPONSIVE_OPTIONS[3]} (Continue? [yN]: y)`);
    this.boshHm.startManualCckRecreate(at, events);
  }

  // -------------------------------------------------------------------------
  // Scenario 8: Challenge — the bad night (cell dies + Resurrector off + tight + app crash)
  // -------------------------------------------------------------------------

  private stepScenario8(at: number, events: SimEvent[]): void {
    if (!this.failureInjected && at >= 10) {
      this.failureInjected = true;
      this.appendCommand(0, SELFHEAL_COMMANDS.boshUpdateResurrectionOff);
      this.killCellVm("diego_cell-4", at, events);
      this.grantGrace("admin-portal", 460);
      this.setCaption(CF_SELFHEAL_CAPTIONS.s8BadNightIncident1(), at, events);
    }

    // Stage 1: HM timed out, Resurrector is OFF, admin-portal is DOWN (tight capacity).
    if (
      this.milestones.hmAlertAt !== undefined &&
      !this.s8Stage1Asked &&
      at >= this.milestones.hmAlertAt + 10
    ) {
      this.s8Stage1Asked = true;
      this.setPhase("fix-1", at, events);
      if (this.mode === "walkthrough") {
        this.runBoshInstancesCommand(at);
        this.appendCommand(at, SELFHEAL_COMMANDS.boshTasksAll);
        this.appendOutput(at, formatBoshTasksOutput(this.boshHm.getTasks(), true));
        const adminWl = this.cluster.workloads.find((w) => w.id === "admin-portal")!;
        this.appendCommand(at, SELFHEAL_COMMANDS.cfApp("admin-portal"));
        this.appendOutput(at, formatCfAppOutput(adminWl, this.diego.getPods(), at));
        this.runBoshCckInteractiveWalkthrough(at, events);
      } else {
        this.openS8Stage1Picker(at, events);
      }
    }

    // Check when Stage 1 is fully recovered (cell ready AND all pending placed & running).
    if (
      this.s8Stage1Asked &&
      !this.s8Stage1Fixed &&
      this.milestones.cellRecoveredAt !== undefined &&
      !this.diego.getPods().some((p) => p.phase === "pending" || p.phase === "starting")
    ) {
      this.s8Stage1Fixed = true;
      this.s8Incident2At = at + 30;
    }

    // Incident 2: payments starts crashing!
    if (
      this.s8Stage1Fixed &&
      !this.s8Incident2Triggered &&
      this.s8Incident2At !== undefined &&
      at >= this.s8Incident2At
    ) {
      this.s8Incident2Triggered = true;
      this.setPhase("incident-2", at, events);
      this.diego.startAppCrashLoop("payments", at, events);
      this.grantGrace("payments", 120);
      this.fireAlert(
        {
          id: "kpi-crashed-lrps",
          name: "bbs.CrashedActualLRPs",
          severity: "warning",
          message: "bbs.CrashedActualLRPs rose to 3 (payments crashing with Exited with status 1).",
          firedAtSimSeconds: at,
        },
        events,
      );
      this.setCaption(CF_SELFHEAL_CAPTIONS.s8BadNightIncident2(), at, events);
    }

    if (
      this.s8Incident2Triggered &&
      !this.s8Stage2Asked &&
      this.s8Incident2At !== undefined &&
      at >= this.s8Incident2At + 45
    ) {
      this.s8Stage2Asked = true;
      this.setPhase("fix-2", at, events);
      if (this.mode === "walkthrough") {
        const payWl = this.cluster.workloads.find((w) => w.id === "payments")!;
        this.appendCommand(at, SELFHEAL_COMMANDS.cfApp("payments"));
        this.appendOutput(at, formatCfAppOutput(payWl, this.diego.getPods(), at));
        this.appendCommand(at, SELFHEAL_COMMANDS.cfEvents("payments"));
        this.appendOutput(at, formatCfEventsOutput("payments", this.diego.getCrashEvents("payments")));
        this.runBoshInstancesCommand(at);
        this.rollbackPaymentsApp(at, events);
        this.s8Stage2Fixed = true;
        this.scheduleFinish(at + 20);
      } else {
        this.openS8Stage2Picker(at, events);
      }
    }
  }

  private openS8Stage1Picker(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s8-incident1-cmd",
        prompt:
          "Incident 1: admin-portal is DOWN and HM fired a timeout alert. Diagnose and repair the right layer:",
        style: "command",
        shellPrompt: SELFHEAL_SHELL_PROMPT,
        options: [
          {
            id: "cmd-bosh-instances",
            label: SELFHEAL_COMMANDS.boshInstances,
            detail: "Check BOSH VM process states.",
          },
          {
            id: "cmd-bosh-tasks",
            label: SELFHEAL_COMMANDS.boshTasksAll,
            detail: "Check whether the Resurrector ran any scan and fix tasks.",
          },
          {
            id: "cmd-cf-app",
            label: SELFHEAL_COMMANDS.cfApp("admin-portal"),
            detail: "Check app instance state and placement error.",
          },
          {
            id: "cmd-bosh-cck",
            label: SELFHEAL_COMMANDS.boshCck,
            detail: "Run interactive bosh cck to recreate the unresponsive Diego cell.",
          },
          {
            id: "cmd-bosh-cck-auto",
            label: SELFHEAL_COMMANDS.boshCckAuto,
            detail: "Run automatic bosh cck.",
          },
        ],
      },
      (optId, actAt, actEvents) => {
        if (optId === "cmd-bosh-instances") {
          this.runBoshInstancesCommand(actAt);
          this.openS8Stage1Picker(actAt, actEvents);
          return;
        }
        if (optId === "cmd-bosh-tasks") {
          this.appendCommand(actAt, SELFHEAL_COMMANDS.boshTasksAll);
          this.appendOutput(actAt, formatBoshTasksOutput(this.boshHm.getTasks(), true));
          this.openS8Stage1Picker(actAt, actEvents);
          return;
        }
        if (optId === "cmd-cf-app") {
          const adminWl = this.cluster.workloads.find((w) => w.id === "admin-portal")!;
          this.appendCommand(actAt, SELFHEAL_COMMANDS.cfApp("admin-portal"));
          this.appendOutput(actAt, formatCfAppOutput(adminWl, this.diego.getPods(), actAt));
          this.openS8Stage1Picker(actAt, actEvents);
          return;
        }
        if (optId === "cmd-bosh-cck-auto") {
          this.runBoshCckAutoTrap("s8-incident1-cmd", actAt, actEvents);
          this.openS8Stage1Picker(actAt, actEvents);
          return;
        }
        this.appendCommand(actAt, SELFHEAL_COMMANDS.boshCck);
        const problems = this.boshHm.scanProblems();
        this.appendOutput(actAt, formatBoshCckScanOutput(problems));
        this.openCckResolutionPicker("s8-cck-resolution", actAt, actEvents, () => {
          this.setCaption(CF_SELFHEAL_CAPTIONS.s2CckRecreating("diego_cell/4"), actAt, actEvents);
        });
      },
      at,
      events,
    );
  }

  private openS8Stage2Picker(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s8-incident2-cmd",
        prompt:
          "Incident 2: payments instances just started failing! Inspect with cf / bosh and fix the right layer:",
        style: "command",
        shellPrompt: SELFHEAL_SHELL_PROMPT,
        options: [
          {
            id: "cmd-cf-app-pay",
            label: SELFHEAL_COMMANDS.cfApp("payments"),
            detail: "Check payments instance states.",
          },
          {
            id: "cmd-cf-events-pay",
            label: SELFHEAL_COMMANDS.cfEvents("payments"),
            detail: "Check app crash events and exit description.",
          },
          {
            id: "cmd-bosh-instances",
            label: SELFHEAL_COMMANDS.boshInstances,
            detail: "Confirm whether any Diego cells are unhealthy.",
          },
          {
            id: "cmd-rollback-payments",
            label: "# Roll back payments release (fix app layer)",
            detail: "Roll back the broken payments release instead of touching BOSH cells.",
          },
          {
            id: "cmd-bosh-cck-wrong",
            label: SELFHEAL_COMMANDS.boshCck,
            detail: "Run bosh cck to check for broken BOSH VMs.",
          },
          {
            id: "cmd-cf-restart-wrong",
            label: SELFHEAL_COMMANDS.cfRestartAppInstance("payments", 0),
            detail: "Restart instance 0 of payments.",
          },
        ],
      },
      (optId, actAt, actEvents) => {
        if (optId === "cmd-cf-app-pay") {
          const payWl = this.cluster.workloads.find((w) => w.id === "payments")!;
          this.appendCommand(actAt, SELFHEAL_COMMANDS.cfApp("payments"));
          this.appendOutput(actAt, formatCfAppOutput(payWl, this.diego.getPods(), actAt));
          this.openS8Stage2Picker(actAt, actEvents);
          return;
        }
        if (optId === "cmd-cf-events-pay") {
          this.appendCommand(actAt, SELFHEAL_COMMANDS.cfEvents("payments"));
          this.appendOutput(actAt, formatCfEventsOutput("payments", this.diego.getCrashEvents("payments")));
          this.openS8Stage2Picker(actAt, actEvents);
          return;
        }
        if (optId === "cmd-bosh-instances") {
          this.runBoshInstancesCommand(actAt);
          this.openS8Stage2Picker(actAt, actEvents);
          return;
        }
        if (optId === "cmd-rollback-payments") {
          this.decisionDebrief.push({
            title: "Incident 2 resolved: rolled back crashing app",
            body: "Correct. Diagnosed audit.app.process.crash with healthy BOSH cells and fixed the app layer.",
          });
          this.rollbackPaymentsApp(actAt, actEvents);
          this.s8Stage2Fixed = true;
          this.scheduleFinish(actAt + 20);
          return;
        }
        if (optId === "cmd-bosh-cck-wrong") {
          this.recordMistake(
            "s8-incident2-cmd",
            "Ran bosh cck during an app crash — BOSH had 0 problems; always distinguish app crashes from cell failures.",
          );
          this.appendCommand(actAt, SELFHEAL_COMMANDS.boshCck);
          this.appendOutput(actAt, formatBoshCckScanOutput([]));
          this.openS8Stage2Picker(actAt, actEvents);
          return;
        }
        this.recordMistake(
          "s8-incident2-cmd",
          "Ran cf restart-app-instance on a crashing release — instance crashed again immediately.",
        );
        this.appendCommand(actAt, SELFHEAL_COMMANDS.cfRestartAppInstance("payments", 0));
        this.appendOutput(actAt, formatCfRestartAppInstanceOutput("payments", 0));
        this.diego.restartAppInstance("payments", 0, actAt, actEvents);
        this.openS8Stage2Picker(actAt, actEvents);
      },
      at,
      events,
    );
  }

  // -------------------------------------------------------------------------
  // Shared interactive helpers (`bosh cck`, traps, VM/host failure injection)
  // -------------------------------------------------------------------------

  private openCckResolutionPicker(
    decisionId: Id,
    at: number,
    events: SimEvent[],
    onRecreateStarted: () => void,
  ): void {
    this.openDecision(
      {
        id: decisionId,
        prompt:
          "bosh cck found 1 problem: unresponsive_agent on diego_cell/<uuid> (4). Choose a resolution:",
        options: [
          {
            id: "opt-4-recreate",
            label: BOSH_CCK_UNRESPONSIVE_OPTIONS[3],
            detail: "Recommended: cleanly deletes and recreates the VM and waits for jobs to start.",
          },
          {
            id: "opt-2-reboot",
            label: BOSH_CCK_UNRESPONSIVE_OPTIONS[1],
            detail: "Attempts a soft reboot of the hung/dead guest OS.",
          },
          {
            id: "opt-6-delete-ref",
            label: BOSH_CCK_UNRESPONSIVE_OPTIONS[5],
            detail: "Forcefully drops the Director's VM reference without deleting the VM in vCenter.",
          },
          {
            id: "opt-1-skip",
            label: BOSH_CCK_UNRESPONSIVE_OPTIONS[0],
            detail: "Leaves the dead cell unresolved.",
          },
        ],
      },
      (optId, actAt, actEvents) => {
        if (optId === "opt-4-recreate") {
          this.appendOutput(actAt, [
            `# Selected: ${BOSH_CCK_UNRESPONSIVE_OPTIONS[3]}`,
            "Continue? [yN]: y",
          ]);
          this.decisionDebrief.push({
            title: "Manual bosh cck: Recreate VM and wait for processes to start",
            body: "Correct. Option 4 cleanly recreates an unresponsive agent VM and waits until monit reports jobs running.",
          });
          this.boshHm.startManualCckRecreate(actAt, actEvents);
          onRecreateStarted();
          return;
        }
        if (optId === "opt-2-reboot") {
          this.recordMistake(
            decisionId,
            `Picked '${BOSH_CCK_UNRESPONSIVE_OPTIONS[1]}' on a dead VM — failed with '${BOSH_CCK_ERRORS.agentStillUnresponsiveAfterReboot}'.`,
          );
          this.appendOutput(
            actAt,
            [
              `# Selected: ${BOSH_CCK_UNRESPONSIVE_OPTIONS[1]}`,
              "Continue? [yN]: y",
              BOSH_CCK_ERRORS.agentStillUnresponsiveAfterReboot,
            ],
            "error",
          );
          this.openCckResolutionPicker(decisionId, actAt, actEvents, onRecreateStarted);
          return;
        }
        if (optId === "opt-6-delete-ref") {
          this.recordMistake(
            decisionId,
            `Picked '${BOSH_CCK_UNRESPONSIVE_OPTIONS[5]}' — leaves an orphan VM in vCenter and risks IP conflicts.`,
          );
          this.appendOutput(
            actAt,
            [
              `# Selected: ${BOSH_CCK_UNRESPONSIVE_OPTIONS[5]}`,
              "# Forceful delete of VM reference risks orphan VMs and IP conflicts — pick option 4 to recreate cleanly instead.",
            ],
            "warning",
          );
          this.openCckResolutionPicker(decisionId, actAt, actEvents, onRecreateStarted);
          return;
        }
        this.recordMistake(
          decisionId,
          "Skipped resolving the unresponsive Diego cell — the VM stays broken until recreated.",
        );
        this.appendOutput(actAt, [`# Selected: ${BOSH_CCK_UNRESPONSIVE_OPTIONS[0]}`], "warning");
        this.openCckResolutionPicker(decisionId, actAt, actEvents, onRecreateStarted);
      },
      at,
      events,
    );
  }

  private runBoshCckAutoTrap(decisionId: Id, at: number, _events: SimEvent[]): void {
    this.recordMistake(
      decisionId,
      "Ran bosh cck --auto for an unresponsive agent — --auto recreates missing VMs but skips unresponsive agents (default is ignore).",
    );
    this.appendCommand(at, SELFHEAL_COMMANDS.boshCckAuto);
    const problems = this.boshHm.scanProblems();
    this.appendOutput(at, formatBoshCckScanOutput(problems));
    this.appendOutput(
      at,
      [
        "0 resolved",
        "# bosh cck --auto skips unresponsive_agent problems (their default resolution is ignore); the dead VM was NOT fixed.",
      ],
      "warning",
    );
  }

  private runBoshInstancesCommand(at: number): void {
    this.appendCommand(at, SELFHEAL_COMMANDS.boshInstances);
    const agentMap = new Map(this.boshHm.getAllAgents().map((a) => [a.vmId, a]));
    this.appendOutput(at, formatBoshInstancesOutput(this.cluster.nodes, agentMap, true));
  }

  private runBoshCckInteractiveWalkthrough(at: number, events: SimEvent[]): void {
    this.appendCommand(at, SELFHEAL_COMMANDS.boshCck);
    const problems = this.boshHm.scanProblems();
    this.appendOutput(at, formatBoshCckScanOutput(problems));
    this.appendOutput(at, [
      ...BOSH_CCK_UNRESPONSIVE_OPTIONS,
      `# Selected: ${BOSH_CCK_UNRESPONSIVE_OPTIONS[3]}`,
      "Continue? [yN]: y",
    ]);
    this.boshHm.startManualCckRecreate(at, events);
    this.setCaption(CF_SELFHEAL_CAPTIONS.s2CckRecreating("diego_cell/4"), at, events);
  }

  private killCellVm(cellId: Id, at: number, events: SimEvent[]): void {
    const cell = this.getNode(cellId);
    if (!cell) return;
    const prev = cell.lifecycle;
    cell.lifecycle = "failed";
    cell.schedulable = false;
    cell.power = "faulted";
    cell.healthLed = "red";
    cell.activity = "unresponsive agent";
    events.push({ type: "node-lifecycle", at, nodeId: cell.id, from: prev, to: "failed" });

    const instancesOnCell = this.diego
      .getPods()
      .filter((p) => p.nodeId === cell.id && !p.suspect).length;

    this.diego.killCell(cell.id, at);
    this.boshHm.killAgent(cell.id, at, false);
    recomputeDiegoClusterState(this.cluster);

    this.milestones.vmDiedAt = this.milestones.vmDiedAt ?? at;
    this.appendComment(
      at,
      `${cell.name} (${cell.zone ?? "z2"} on ${cell.hostServerId ?? "esxi"}) died — Locket presence expires in about 10–15 s; Gorouter retries up to 3 attempts (5 s dial timeout) and prunes dead TLS backend on first failed connection.`,
    );
    if (this.scenarioId !== "cell-dies-during-apply" && this.scenarioId !== "bad-night-challenge") {
      this.setCaption(
        CF_SELFHEAL_CAPTIONS.cellDied(
          cell.name,
          cell.hostServerId ?? "esxi-b2",
          cell.zone ?? "z2",
          instancesOnCell,
        ),
        at,
        events,
      );
    }
  }

  private killEsxiHost(
    hostId: Id,
    activity: string,
    power: HostState["power"],
    led: HostState["healthLed"],
    at: number,
    events: SimEvent[],
  ): void {
    this.deadHostIds.add(hostId);
    this.setHostState(hostId, power, led, activity);
    this.milestones.vmDiedAt = this.milestones.vmDiedAt ?? at;

    for (const vm of this.getVmsOnHost(hostId)) {
      const prev = vm.lifecycle;
      vm.lifecycle = "failed";
      vm.schedulable = false;
      vm.power = "faulted";
      vm.healthLed = "red";
      vm.activity = "unresponsive agent";
      events.push({ type: "node-lifecycle", at, nodeId: vm.id, from: prev, to: "failed" });
      this.boshHm.killAgent(vm.id, at, false);
      if (vm.groupId === "diego_cell") {
        this.diego.killCell(vm.id, at);
      }
    }
    recomputeDiegoClusterState(this.cluster);
    this.appendComment(
      at,
      `Host ${hostId} failed (${activity}): ${this.getVmsOnHost(hostId).length} VM(s) lost.`,
    );
  }

  // -------------------------------------------------------------------------
  // Engine callbacks
  // -------------------------------------------------------------------------

  private handlePresenceExpired(cell: NodeState, at: number, events: SimEvent[]): void {
    this.milestones.presenceExpiredAt = this.milestones.presenceExpiredAt ?? at;
    this.appendComment(at, `locket: lock-expired for ${cell.name} (about 10–15 s after VM loss).`);
    if (this.scenarioId === "cell-dies-heals" || this.scenarioId === "resurrector-off-cck") {
      this.setCaption(CF_SELFHEAL_CAPTIONS.presenceExpired(cell.name), at, events);
    }
  }

  private handleMissingCellDetected(
    cell: NodeState,
    placed: number,
    unclaimed: number,
    at: number,
    events: SimEvent[],
  ): void {
    this.milestones.replacementsAuctionedAt = this.milestones.replacementsAuctionedAt ?? at;
    this.appendComment(
      at,
      `bbs: detected-missing-cells (${cell.name}); marked Suspect, auctioned reason "missing-cell": ${placed} placed, ${unclaimed} UNCLAIMED.`,
    );
    if (
      this.scenarioId === "cell-dies-heals" ||
      this.scenarioId === "resurrector-off-cck" ||
      this.scenarioId === "not-enough-room"
    ) {
      this.setCaption(
        CF_SELFHEAL_CAPTIONS.bbsReplacementsAuctioned(cell.name, placed, unclaimed),
        at,
        events,
      );
    }
  }

  private handleSuspectReplaced(at: number, events: SimEvent[]): void {
    const anySuspect = this.diego.getPods().some((p) => p.suspect);
    const anyPending = this.diego.getPods().some((p) => p.phase === "pending");
    if (!anySuspect && !anyPending && !this.diegoRecoveredNoted) {
      this.diegoRecoveredNoted = true;
      this.milestones.replacementsRunningAt = this.milestones.replacementsRunningAt ?? at;
      if (this.scenarioId === "cell-dies-heals" || this.scenarioId === "resurrector-off-cck") {
        this.appendCommand(at, SELFHEAL_COMMANDS.cfEvents("web-store"));
        this.appendOutput(at, formatCfEventsOutput("web-store", this.diego.getCrashEvents("web-store")));
        this.setCaption(CF_SELFHEAL_CAPTIONS.diegoLayerComplete("diego_cell/4"), at, events);
      }
    }
  }

  private handleStaleUnclaimedPlaced(
    pod: { id: Id; workloadId: Id },
    target: NodeState,
    at: number,
    events: SimEvent[],
  ): void {
    this.appendComment(
      at,
      `bbs: stale-unclaimed-lrp re-auction placed ${pod.workloadId} onto ${target.name} (${target.zone ?? "z1"}).`,
    );
    const stillPending = this.diego.getPods().some((p) => p.phase === "pending");
    if (!stillPending) {
      this.resolveAlert("kpi-auction-failed", at, events);
      if (this.scenarioId === "not-enough-room" && !this.s3StalePlacedNoted) {
        this.s3StalePlacedNoted = true;
        this.setPhase("stale-placed", at, events);
        this.setCaption(CF_SELFHEAL_CAPTIONS.s3StaleUnclaimedRecovered(), at, events);
      }
    }
  }

  private handleAuctionFailed(
    pod: { workloadId: Id },
    isStaleRetry: boolean,
    at: number,
    events: SimEvent[],
  ): void {
    const metrics = this.diego.getMetrics();
    this.fireAlert(
      {
        id: "kpi-auction-failed",
        name: "auctioneer.AuctioneerLRPAuctionsFailed",
        severity: "critical",
        message: `${pod.workloadId} UNCLAIMED (insufficient resources: memory). Total failed auctions: ${metrics.auctioneerLrpAuctionsFailed}.`,
        firedAtSimSeconds: at,
      },
      events,
    );
    if (!isStaleRetry) {
      this.appendComment(
        at,
        `auctioneer: AuctioneerLRPAuctionsFailed for ${pod.workloadId} — insufficient resources: memory.`,
        "warning",
      );
    }
  }

  private handleAppCrashed(
    record: { appName: string; instanceIndex: number; exitDescription: string },
    crashCount: number,
    backoff: number | undefined,
    at: number,
    events: SimEvent[],
  ): void {
    if (record.instanceIndex === 0) {
      const waitNote =
        backoff === undefined
          ? "capped at 200 crashes (stays crashed)"
          : backoff === 0
            ? "immediate restart"
            : `backoff ${backoff} s (issued on next 30 s convergence)`;
      this.appendComment(
        at,
        `${record.appName} #${record.instanceIndex} crashed (#${crashCount}, ${record.exitDescription}) — ${waitNote}.`,
        "warning",
      );
      if (
        this.scenarioId === "crashing-app" &&
        !this.s6RolledBack &&
        backoff !== undefined &&
        backoff > 0
      ) {
        this.setCaption(
          CF_SELFHEAL_CAPTIONS.s6AppBackoffClimbing(record.appName, crashCount, backoff),
          at,
          events,
        );
      }
    }
  }

  private handleAgentTimedOut(
    agent: BoshAgentTracker,
    vm: NodeState,
    at: number,
    events: SimEvent[],
  ): void {
    this.milestones.hmAlertAt = this.milestones.hmAlertAt ?? at;
    this.appendLog(at, `${formatHmAlertLog(at, 2, "<agent-id> has timed out")}  # ${agent.agentLabel}`, "error");

    if (this.scenarioId === "cell-dies-heals") {
      this.setPhase("bosh-layer", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.hmTimedOut(vm.name, true), at, events);
    } else if (this.scenarioId === "resurrector-off-cck") {
      this.setPhase("hm-alert", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.hmTimedOut(vm.name, false), at, events);
    }
  }

  private handleDeploymentLockedSkip(at: number, events: SimEvent[]): void {
    this.appendLog(
      at,
      formatHmLockedDeploymentSkip(CF_SELFHEAL_LESSON_CONFIG.deploymentName),
      "warning",
    );
    this.appendLog(at, BOSH_CCK_ERRORS.deploymentLock, "warning");
    if (this.scenarioId === "cell-dies-during-apply") {
      this.setCaption(CF_SELFHEAL_CAPTIONS.s7ResurrectorBlockedByLock(), at, events);
    }
  }

  private handleMeltdownEntered(
    unhealthy: readonly BoshAgentTracker[],
    total: number,
    pct: number,
    at: number,
    events: SimEvent[],
  ): void {
    const sample = unhealthy
      .slice(0, 3)
      .map((a) => `${a.groupId}/<uuid>`)
      .join(", ");
    const listStr = unhealthy.length > 3 ? `${sample}, ...` : sample;
    this.appendLog(
      at,
      formatHmAlertLog(
        at,
        1,
        `Skipping resurrection for instances: ${listStr}; deployment: '${CF_SELFHEAL_LESSON_CONFIG.deploymentName}'; ${unhealthy.length} of ${total} agents are unhealthy (${pct}%)`,
      ),
      "error",
    );
    if (this.scenarioId === "az-dark-meltdown") {
      this.setPhase("meltdown", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.s5MeltdownEntered(unhealthy.length, total, pct), at, events);
    }
  }

  private handleMeltdownCleared(at: number, _events: SimEvent[]): void {
    this.appendComment(at, "All agents heartbeating again — BOSH meltdown cleared automatically.");
  }

  private handleScanAndFixStarted(
    task: { id: number },
    unhealthy: readonly BoshAgentTracker[],
    total: number,
    pct: number,
    at: number,
    events: SimEvent[],
  ): void {
    this.milestones.repairStartedAt = this.milestones.repairStartedAt ?? at;
    const listStr = unhealthy.map((a) => `${a.groupId}/<uuid>`).join(", ");
    this.appendLog(
      at,
      formatHmAlertLog(
        at,
        4,
        `Notifying Director to scan instances: ${listStr}; deployment: '${CF_SELFHEAL_LESSON_CONFIG.deploymentName}'; ${unhealthy.length} of ${total} agents are unhealthy (${pct}%)`,
      ),
      "warning",
    );
    this.appendLog(at, formatTaskScanningLine(task.id, at, total));
    if (this.scenarioId === "cell-dies-heals") {
      this.setPhase("recreating", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.resurrectorRecreating("diego_cell/4"), at, events);
    }
  }

  private handleScanCheckDone(
    _task: { id: number },
    ok: number,
    unresponsive: number,
    missing: number,
    at: number,
    _events: SimEvent[],
  ): void {
    this.appendLog(at, formatTaskScanSummaryLine(ok, unresponsive, missing, 0));
  }

  private handleVmRecreateStarted(
    _task: { id: number },
    agent: BoshAgentTracker,
    _vm: NodeState,
    at: number,
    _events: SimEvent[],
  ): void {
    this.milestones.repairStartedAt = this.milestones.repairStartedAt ?? at;
    this.appendLog(at, formatTaskApplyingResolutionLine(agent, agent.problemId ?? 57));
  }

  private handleVmRecreateFailedDeadHost(
    _task: { id: number },
    agent: BoshAgentTracker,
    vm: NodeState,
    at: number,
    events: SimEvent[],
  ): void {
    this.appendOutput(at, formatTaskErrorResolvingProblem(agent.problemId ?? 57), "error");
    if (this.scenarioId === "esxi-host-fails") {
      this.setPhase("blocked-or-ha", at, events);
      this.setCaption(
        CF_SELFHEAL_CAPTIONS.s4ResurrectorBlockedDeadHost(vm.hostServerId ?? "esxi-b2"),
        at,
        events,
      );
      if (this.mode === "challenge" && !this.s4RecoveryAsked) {
        this.s4RecoveryAsked = true;
        this.openS4RecoveryDecision(at, events);
      }
    }
  }

  private handleVmRecreateSucceeded(vm: NodeState, at: number, _events: SimEvent[]): void {
    if (vm.groupId === "diego_cell") {
      this.diego.restoreCell(vm.id, at);
      this.milestones.cellRecoveredAt = this.milestones.cellRecoveredAt ?? at;
    }
  }

  private handleScanAndFixComplete(
    task: { description: string; result: string },
    at: number,
    events: SimEvent[],
  ): void {
    this.appendOutput(at, [
      task.description === "apply resolutions" ? `${task.result}` : `${task.result}`,
      ...(task.description === "apply resolutions" ? ["Succeeded"] : []),
    ]);

    if (this.scenarioId === "cell-dies-heals") {
      this.appendCommand(at, SELFHEAL_COMMANDS.boshTasksAll);
      this.appendOutput(at, formatBoshTasksOutput(this.boshHm.getTasks(), true));
      this.setPhase("recovered", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.recreatedCellEmpty("diego_cell/4"), at, events);
    } else if (this.scenarioId === "resurrector-off-cck") {
      this.setPhase("recovered", at, events);
      this.setCaption(CF_SELFHEAL_CAPTIONS.recreatedCellEmpty("diego_cell/4"), at, events);
      this.s2DoneAt = at;
    } else if (this.scenarioId === "esxi-host-fails") {
      this.setPhase("recovered", at, events);
      this.setCaption(
        CF_SELFHEAL_CAPTIONS.scenarioComplete(
          "Host failure recovered via vCenter + bosh cck",
          "All 4 VMs from esxi-b2 were recreated cleanly on esxi-b1 and esxi-b3. Enabling vSphere HA automates this host-level failover before BOSH notices.",
        ),
        at,
        events,
      );
      this.scheduleFinish(at + 15);
    } else if (this.scenarioId === "cell-dies-during-apply") {
      this.s7CckDone = true;
    }
  }

  // -------------------------------------------------------------------------
  // Helpers: snapshot builders, availability, alerts, logging, debrief
  // -------------------------------------------------------------------------

  private getNode(id: Id): NodeState | undefined {
    return this.cluster.nodes.find((n) => n.id === id);
  }

  private getVmsOnHost(hostId: Id): NodeState[] {
    return this.cluster.nodes.filter((n) => n.hostServerId === hostId);
  }

  private setHostState(
    serverId: Id,
    power: HostState["power"],
    healthLed: HostState["healthLed"],
    activity?: string,
  ): void {
    const next: HostState = { serverId, power, healthLed };
    if (activity !== undefined) next.activity = activity;
    this.hostStates.set(serverId, next);
  }

  private pickHealthyHostInZone(zone: string, currentHostId?: Id): Id | undefined {
    // Only re-home VMs whose host is dead or removed from inventory; healthy-host recreates stay put.
    if (
      currentHostId !== undefined &&
      !this.deadHostIds.has(currentHostId) &&
      !this.removedHostIds.has(currentHostId)
    ) {
      return undefined;
    }
    const candidates = this.cluster.servers.filter(
      (s) =>
        s.zone === zone &&
        s.id !== currentHostId &&
        !this.deadHostIds.has(s.id) &&
        !this.removedHostIds.has(s.id),
    );
    if (candidates.length === 0) return undefined;
    // Pick the healthy host in that zone currently running the fewest VMs.
    candidates.sort((a, b) => this.getVmsOnHost(a.id).length - this.getVmsOnHost(b.id).length);
    return candidates[0]?.id;
  }

  private grantGrace(workloadId: Id, seconds: number): void {
    const prev = this.unavoidableGraceSecondsByWorkload.get(workloadId) ?? 0;
    this.unavoidableGraceSecondsByWorkload.set(workloadId, Math.max(prev, seconds));
  }

  private recordAvailabilityAndCapacity(dt: number): void {
    if (dt <= 0) return;
    this.totalTrackedSeconds += dt;
    for (const w of this.cluster.workloads) {
      const prev = this.upSecondsByWorkload.get(w.id) ?? 0;
      // An app is UP while at least 1 routable non-suspect instance is running (or replicas === 0).
      const isUp = w.replicas === 0 || w.availableReplicas >= 1;
      this.upSecondsByWorkload.set(w.id, prev + (isUp ? dt : 0));
    }

    const m = this.diego.getMetrics();
    if (m.capacityRemainingMemoryGiB < this.worstFreeMemoryGiB) {
      this.worstFreeMemoryGiB = m.capacityRemainingMemoryGiB;
    }
    if (m.freeFraction < this.worstFreeFraction) {
      this.worstFreeFraction = m.freeFraction;
    }
  }

  private buildComponents(): ComponentState[] {
    const diegoMetrics = this.diego.getMetrics();
    const sh = this.boshHm.getSelfHealingState();
    const anyPending = this.diego.getPods().some((p) => p.phase === "pending");
    const anyCrashed = diegoMetrics.crashedActualLrps > 0;
    const anyUnhealthyVm = (sh.unhealthy ?? 0) > 0;

    return [
      {
        id: "diego-bbs",
        name: "Diego BBS / Auctioneer",
        group: "Layer 1 — App Self-Healing",
        version: CF_SELFHEAL_LESSON_CONFIG.earVersion,
        available: true,
        progressing: diegoMetrics.suspectCells > 0 || anyPending,
        degraded: anyPending || anyCrashed,
        message: `PresentCells: ${diegoMetrics.presentCells}, SuspectCells: ${diegoMetrics.suspectCells}, CrashedActualLRPs: ${diegoMetrics.crashedActualLrps}, Free: ${Math.round(diegoMetrics.freeFraction * 100)}%`,
      },
      {
        id: "gorouter",
        name: "Gorouter",
        group: "Layer 1 — App Self-Healing",
        version: CF_SELFHEAL_LESSON_CONFIG.earVersion,
        available: true,
        progressing: false,
        degraded: false,
        message: "Retries <= 3 attempts (5 s dial timeout); prunes failed TLS backends",
      },
      {
        id: "bosh-hm",
        name: "BOSH Health Monitor",
        group: "Layer 2 — VM Self-Healing",
        version: CF_SELFHEAL_LESSON_CONFIG.boshDirectorVersion,
        available: true,
        progressing: sh.state === "scanning" || sh.state === "repairing",
        degraded: anyUnhealthyVm || sh.state === "meltdown" || sh.state === "blocked",
        message: sh.detail,
      },
      {
        id: "ops-manager",
        name: "Ops Manager / BOSH Director",
        group: "Layer 2 — VM Self-Healing",
        version: CF_SELFHEAL_LESSON_CONFIG.opsManagerVersion,
        available: true,
        progressing: this.boshHm.isDeploymentLocked(),
        degraded: this.s7DeployFailed,
        message: this.boshHm.isDeploymentLocked()
          ? "Deployment lock held (Apply Changes)"
          : `vSphere CPI ${CF_SELFHEAL_LESSON_CONFIG.vsphereCpiVersion}`,
      },
    ];
  }

  private buildGroups(): UpdateGroupState[] {
    if (this.s7Deploy) {
      const deployGroups = this.s7Deploy.getGroupStates();
      const deployById = new Map(deployGroups.map((g) => [g.id, g]));
      return this.cluster.groups
        .filter((g) => g.nodeIds.length > 0)
        .map((g) => deployById.get(g.id) ?? this.makeSimpleGroupState(g.id, g.name, g.nodeIds, g.maxUnavailable));
    }

    return this.cluster.groups
      .filter((g) => g.nodeIds.length > 0)
      .map((g) => this.makeSimpleGroupState(g.id, g.name, g.nodeIds, g.maxUnavailable));
  }

  private makeSimpleGroupState(
    id: Id,
    name: string,
    nodeIds: readonly Id[],
    maxUnavailable: number,
  ): UpdateGroupState {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    let readyCount = 0;
    let updatingCount = 0;
    let degradedCount = 0;
    for (const nodeId of nodeIds) {
      const n = nodeById.get(nodeId);
      if (!n) continue;
      if (n.lifecycle === "ready") readyCount++;
      else if (n.lifecycle === "failed") degradedCount++;
      else updatingCount++;
    }
    return {
      id,
      name,
      nodeIds: [...nodeIds],
      paused: false,
      maxUnavailable,
      updatedCount: readyCount,
      updatingCount,
      degradedCount,
      phase: degradedCount > 0 ? "failed" : updatingCount > 0 ? "rolling" : "done",
    };
  }

  private computeOverallProgress(): number {
    if (this.finished) return 1;
    const idx = this.phases.findIndex((p) => p.id === this.currentPhaseId);
    if (idx < 0 || this.phases.length <= 1) return 0;
    return Math.min(0.95, idx / (this.phases.length - 1));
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
    const idx = this.alerts.findIndex((a) => a.id === alert.id);
    if (idx >= 0) {
      this.alerts[idx] = alert;
    } else {
      this.alerts.push(alert);
    }
    if (!this.firedAlertNames.includes(alert.name)) {
      this.firedAlertNames.push(alert.name);
    }
    events.push({ type: "alert-fired", at: alert.firedAtSimSeconds, alert });
  }

  private resolveAlert(alertId: Id, at: number, events: SimEvent[]): void {
    const idx = this.alerts.findIndex((a) => a.id === alertId);
    if (idx < 0) return;
    this.alerts.splice(idx, 1);
    events.push({ type: "alert-resolved", at, alertId });
  }

  private openDecision(
    decision: Decision,
    handler: ActiveDecisionHandler,
    at: number,
    events: SimEvent[],
  ): void {
    this.pendingDecision = decision;
    this.activeDecisionHandler = handler;
    this.stalled = true;
    events.push({ type: "decision-required", at, decision });
  }

  private recordMistake(decisionId: Id, note: string): void {
    this.mistakes.push({ decisionId, note });
    this.decisionDebrief.push({
      title: "Mistake recorded",
      body: note,
    });
  }

  private scheduleFinish(at: number): void {
    this.finishCountdownAt = at;
  }

  private appendLog(at: number, text: string, level: LogLine["level"] = "info"): void {
    this.operationLog.push({ at, text, level });
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
    }
  }

  private appendComment(at: number, text: string, level: LogLine["level"] = "info"): void {
    this.appendLog(at, `# ${text}`, level);
  }

  private appendCommand(at: number, command: string): void {
    this.operationLog.push({
      at,
      text: command,
      kind: "command",
      shellPrompt: SELFHEAL_SHELL_PROMPT,
      level: "info",
    });
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
    }
  }

  private appendOutput(at: number, lines: readonly string[], level: LogLine["level"] = "info"): void {
    for (const line of lines) {
      this.operationLog.push({ at, text: line, kind: "output", level });
    }
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
    }
  }

  private buildDebrief(): DebriefEntry[] {
    const m = this.milestones;
    const timelineParts: string[] = [];
    if (m.vmDiedAt !== undefined) timelineParts.push(`VM died: ${formatSimDuration(m.vmDiedAt)}`);
    if (m.presenceExpiredAt !== undefined)
      timelineParts.push(`Presence expired: ${formatSimDuration(m.presenceExpiredAt)}`);
    if (m.replacementsAuctionedAt !== undefined)
      timelineParts.push(`Auctioned: ${formatSimDuration(m.replacementsAuctionedAt)}`);
    if (m.replacementsRunningAt !== undefined)
      timelineParts.push(`Replacements running: ${formatSimDuration(m.replacementsRunningAt)}`);
    if (m.hmAlertAt !== undefined) timelineParts.push(`HM alert: ${formatSimDuration(m.hmAlertAt)}`);
    if (m.repairStartedAt !== undefined)
      timelineParts.push(`Resurrector/cck started: ${formatSimDuration(m.repairStartedAt)}`);
    if (m.cellRecoveredAt !== undefined)
      timelineParts.push(`Cell back: ${formatSimDuration(m.cellRecoveredAt)}`);

    const metrics = this.diego.getMetrics();
    const debrief: DebriefEntry[] = [
      {
        title: "Two-Layer Self-Healing Timeline",
        body:
          timelineParts.length > 0
            ? timelineParts.join(" → ")
            : `No Diego cell died in this scenario (${formatUtcTimestamp(this.clock.now)}).`,
      },
      {
        title: "Capacity at Worst Point",
        body:
          `Lowest free Diego memory: ${this.worstFreeMemoryGiB.toFixed(2)} GiB (${Math.round(this.worstFreeFraction * 100)}% free vs. 35% three-AZ guidance). ` +
          `AuctioneerLRPAuctionsFailed total: ${metrics.auctioneerLrpAuctionsFailed}.`,
      },
      {
        title: "Alerts Fired",
        body:
          this.firedAlertNames.length > 0
            ? this.firedAlertNames.join(", ")
            : "None (recovered before any BOSH Health Monitor timeout alert fired).",
      },
      ...this.decisionDebrief,
    ];

    if (this.s6RolledBack || this.s8Stage2Fixed) {
      debrief.push({
        title: "App Crash vs. Platform Failure",
        body: "App crashes raise CrashedActualLRPs and record audit.app.process.crash in cf events with restart backoff (two immediate, then 30 s doubling to 16 min). Unexpected cell loss records no cf events.",
      });
    }

    return debrief;
  }
}
