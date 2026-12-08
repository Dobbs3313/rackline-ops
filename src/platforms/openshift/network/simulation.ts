import {
  AvailabilityTracker,
  buildCoreCluster,
  buildGroupStates,
  canServerReachExternal,
  cloneDatacenter,
  cloneNetworkState,
  cloneNodes,
  clonePods,
  cloneWorkloads,
  createInitialNetworkState,
  DEFAULT_POD_TIMING,
  evaluateNetwork,
  evictDrainablePods,
  formatSimDuration,
  markNodeDegraded,
  recomputeNodeAllocations,
  SeededRng,
  selectBestNode,
  setNodeLifecycleState,
  SimClock,
  stepPods,
  type CoreCluster,
  type DebriefEntry,
  type MistakeRecord,
  type NetworkReachability,
} from "../../../core";
import type {
  AlertState,
  BondState,
  Caption,
  ClusterSnapshot,
  ClusterSpec,
  ComponentState,
  DatastoreState,
  Decision,
  Id,
  LessonDefinition,
  LogLine,
  Mode,
  NetworkDeviceLayout,
  NetworkDeviceState,
  NetworkDeviceStatus,
  NetworkLinkLayout,
  NetworkState,
  NodeState,
  PhaseInfo,
  PlatformVocabulary,
  PlayerAction,
  PodState,
  ScoreReport,
  SimEvent,
  Simulation,
  VirtualIpState,
  WorkloadState,
} from "../../../core/contracts";
import {
  INITIAL_VIPS,
  NETWORK_MAINTENANCE_TIMING_SETTINGS,
  NETWORK_MAINTENANCE_VERSIONS,
  NETWORK_WORKLOAD_NAMESPACES,
} from "../../../lessons/network-maintenance/cluster";
import {
  KubernetesNodeLifecycleController,
  NODE_STATUS_UNKNOWN_MESSAGE,
  NODE_STATUS_UNKNOWN_REASON,
  TAINT_UNREACHABLE_NO_EXECUTE,
  TAINT_UNREACHABLE_NO_SCHEDULE,
} from "../../kubernetes/nodeLifecycle";
import { OPENSHIFT_VOCABULARY } from "../simulation";
import { NetworkAlertEvaluator, type FlappingNicSample } from "./alerts";
import { NETWORK_CAPTIONS } from "./captions";
import {
  getLatencyProfileConditions,
  validateProfileTransition,
  WORKER_LATENCY_PROFILES,
  type WorkerLatencyProfileName,
} from "./latencyProfiles";
import {
  CHECK_LATENCY_CONDITIONS_CMD,
  EDIT_NODES_CONFIG_CMD,
  formatApiUnreachableOutput,
  formatCordonedLine,
  formatCordonCommand,
  formatDebugBondCommand,
  formatDrainCommand,
  formatDrainPdbRetryLine,
  formatEvictingPodLine,
  formatForceDeletePodCommand,
  formatForceDeletePodOutput,
  formatKernelActiveInterfaceUp,
  formatKernelNewActiveSlave,
  formatKernelNoActiveInterface,
  formatKernelSlaveDown,
  formatKernelSlaveUp,
  formatLatencyConditionsOutput,
  formatNodeBondingDegradedAlert,
  formatNodeDrainedLine,
  formatNodesConfigSnippet,
  formatOcGetNodesOutput,
  formatOcGetPodsOutput,
  formatPodEvictedLine,
  formatProcNetBondingOutput,
  formatUncordonedLine,
  formatUncordonCommand,
  NETWORK_SHELL_PROMPT,
  type BondMemberProcInfo,
} from "./outputFormatters";

export const OPENSHIFT_NETWORK_VOCABULARY: PlatformVocabulary = {
  ...OPENSHIFT_VOCABULARY,
  workloadInstance: "Pod",
  operation: "Switch Maintenance",
};

export type NetworkMaintenanceTimingConfig = {
  -readonly [K in keyof typeof NETWORK_MAINTENANCE_TIMING_SETTINGS]: number;
};

export const DEFAULT_NETWORK_TIMINGS: NetworkMaintenanceTimingConfig = {
  ...NETWORK_MAINTENANCE_TIMING_SETTINGS,
};

export interface OpenShiftNetworkSimOptions {
  timings?: Partial<NetworkMaintenanceTimingConfig>;
}

const MAX_LOG_LINES = 200;
const CP_NODE_IDS: readonly Id[] = ["cp-0", "cp-1", "cp-2"];
const WORKER_NODE_IDS: readonly Id[] = [
  "worker-0",
  "worker-1",
  "worker-2",
  "worker-3",
  "worker-4",
  "worker-5",
];

const CORE_OPERATOR_IDS: readonly Id[] = [
  "etcd",
  "kube-apiserver",
  "kube-controller-manager",
  "kube-scheduler",
  "ingress",
  "network",
  "monitoring",
  "machine-config",
];

type ChangeWindowStepStatus =
  | "queued"
  | "installing"
  | "reloading"
  | "recovering"
  | "complete"
  | "held"
  | "failed";

interface ChangeWindowStep {
  id: Id;
  label: string;
  deviceIds: Id[];
  rackLabel: string;
  installSeconds: number;
  reloadSeconds: number;
  portRecoverySeconds: number;
  status: ChangeWindowStepStatus;
  elapsed: number;
  note?: string;
  /** Optional hook key executed before starting or during reload/recovery. */
  hook?: string;
}

interface DecisionEntry {
  decision: Decision;
  handler: (optionId: Id, at: number, events: SimEvent[]) => boolean;
}

interface NodeTimelineEntry {
  nodeId: Id;
  cutOffAt?: number;
  notReadyAt?: number;
  noScheduleAt?: number;
  noExecuteAt?: number;
  taintDeletionsAt?: number;
  recoveredAt?: number;
}

interface FlappingLinkSpec {
  linkId: Id;
  nodeId: Id;
  device: string;
  intervalSeconds: number;
  accumulator: number;
  currentlyDown: boolean;
  changeTimestamps: number[];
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
    networkDevices: spec.networkDevices?.map((d) => ({ ...d })),
    networkLinks: spec.networkLinks?.map((l) => ({
      ...l,
      a: { ...l.a },
      b: { ...l.b },
    })),
  };
}

function formatMinSec(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s} s`;
  return formatMinSec(s);
}

function namespaceForWorkload(workloadId: Id): string {
  return NETWORK_WORKLOAD_NAMESPACES[workloadId] ?? "shop";
}

function getPhasesForScenario(scenarioId: Id): PhaseInfo[] {
  switch (scenarioId) {
    case "happy-path":
      return [
        { id: "pre-checks", label: "Pre-checks" },
        { id: "rack-a", label: "Rack A Leaves" },
        { id: "rack-b", label: "Rack B Leaves" },
        { id: "rack-c", label: "Rack C Leaves" },
        { id: "spines", label: "Spines" },
        { id: "verify", label: "Verify" },
      ];
    case "degraded-bond":
      return [
        { id: "pre-checks", label: "Pre-checks" },
        { id: "leaf-c1", label: "leaf-c1 Reload" },
        { id: "outage", label: "Unreachable Timeline" },
        { id: "recovery", label: "Recovery" },
        { id: "verify", label: "Verify" },
      ];
    case "same-rack-leaves":
      return [
        { id: "pre-checks", label: "Plan Review" },
        { id: "rack-b", label: "Rack B Switches" },
        { id: "eviction", label: "VIP & Evictions" },
        { id: "recovery", label: "Recovery" },
      ];
    case "both-spines":
      return [
        { id: "pre-checks", label: "Pre-checks" },
        { id: "spines-down", label: "Spines Reloading" },
        { id: "partial-disruption", label: "PartialDisruption" },
        { id: "recovery", label: "Recovery" },
      ];
    case "cp-rack-dark":
      return [
        { id: "rack-a-upgrade", label: "leaf-a2 Upgrade" },
        { id: "rack-a-dark", label: "Rack A Isolated" },
        { id: "etcd-alert", label: "etcd Alert (3m)" },
        { id: "recovery", label: "Network Restored" },
      ];
    case "hands-on-weak-node":
      return [
        { id: "inspect", label: "Inspect Bonds" },
        { id: "cordon-drain", label: "Cordon & Drain" },
        { id: "leaf-c1", label: "leaf-c1 Reload" },
        { id: "uncordon", label: "Uncordon & Verify" },
      ];
    case "worker-latency-profiles":
      return [
        { id: "edit-low", label: "Try Low Profile" },
        { id: "apply-medium", label: "Apply Medium" },
        { id: "check-conditions", label: "Check Conditions" },
        { id: "quiz", label: "Profile Quiz" },
      ];
    case "full-night-challenge":
      return [
        { id: "pre-checks", label: "Pre-checks" },
        { id: "rack-a", label: "Rack A" },
        { id: "rack-b", label: "Rack B & Flapping" },
        { id: "rack-c", label: "Rack C & Bond" },
        { id: "spines", label: "Spines" },
        { id: "verify", label: "Verify" },
      ];
    default:
      return [
        { id: "pre-checks", label: "Pre-checks" },
        { id: "window", label: "Change Window" },
        { id: "verify", label: "Verify" },
      ];
  }
}

export class OpenShiftNetworkSimulation implements Simulation {
  readonly mode: Mode;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly timings: NetworkMaintenanceTimingConfig;
  private readonly cluster: CoreCluster;
  private readonly devicesLayout: NetworkDeviceLayout[];
  private readonly linksLayout: NetworkLinkLayout[];
  private readonly lifecycleCtrl: KubernetesNodeLifecycleController;
  private readonly alertEval = new NetworkAlertEvaluator();
  private readonly availability: AvailabilityTracker;
  private readonly phases: PhaseInfo[];

  private networkState: NetworkState;
  private deviceStates: NetworkDeviceState[];
  private reachability: NetworkReachability;
  private vips: VirtualIpState[];
  private readonly downLinkIds = new Set<Id>();
  private readonly flappingSpecs = new Map<Id, FlappingLinkSpec>();
  private readonly cordonedNodeIds = new Set<Id>();
  private readonly operatorStates = new Map<Id, ComponentState>();

  private activeProfile: WorkerLatencyProfileName = "Default";
  private latencyProfileState: "complete" | "rolling" | "rejected" = "complete";
  private latencyRejectedMessage?: string;
  private profileRolloutQueue: Id[] = [];
  private profileRolloutCurrentNode?: Id;
  private profileRolloutRemaining = 0;

  private changeWindow: ChangeWindowStep[] = [];
  private currentStepIndex = 0;
  private precheckDone = false;
  private precheckRemaining = 15;
  private ingressVipFailoverPending = false;
  private ingressVipFailoverElapsed = 0;
  private apiVipFailoverPending = false;
  private apiVipFailoverElapsed = 0;
  private nextPodSuffix = 100;

  // Scenario-specific interactive / state flags
  private finished = false;
  private stalled = false;
  private currentPhaseId: Id;
  private caption: Caption;
  private activeDecision?: DecisionEntry;
  private readonly operationLog: LogLine[] = [];
  private readonly mistakes: MistakeRecord[] = [];
  private readonly decisionLog: DebriefEntry[] = [];
  private readonly switchFailovers = new Map<Id, string[]>();
  private readonly nodeTimelines = new Map<Id, NodeTimelineEntry>();

  // Unavoidable downtime tracking (so Scenarios 4 & 5 perfect runs still score 100)
  private unavoidableDowntimeActive = false;
  private unavoidableDowntimeSeconds = 0;

  // Scenario-specific progression flags
  private scenario1LeafB2Prompted = false;
  private scenario2PreLeafPrompted = false;
  private scenario2ForceDeletePrompted = false;
  private scenario2CableFixed = false;
  private scenario2Worker4Drained = false;
  private scenario3PlanPrompted = false;
  private scenario4DrainTrapPrompted = false;
  private spinesEtcdBlindSpotExplained = false;
  private scenario5FaultTriggered = false;
  private scenario5DecisionPrompted = false;
  private scenario5WaitForAlertElapsed = 0;
  private scenario6Stage = 0;
  private scenario6InspectedWorkers = new Set<Id>();
  private scenario6Draining = false;
  private scenario6DrainRemaining = 0;
  private scenario7Stage = 0;
  private scenario8PreCheckPrompted = false;
  private scenario8PlanPrompted = false;
  private scenario8FlapStarted = false;
  private scenario8FlapPrompted = false;
  private scenario8LeafC1Prompted = false;
  private scenario8ForceDeletePrompted = false;
  private scenario8SpinePrompted = false;
  private scenario8SpineDrainPrompted = false;

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
    options: OpenShiftNetworkSimOptions = {},
  ) {
    this.mode = mode;
    this.scenarioId = scenarioId;
    this.rng = new SeededRng(seed);
    this.timings = { ...DEFAULT_NETWORK_TIMINGS, ...options.timings };
    this.phases = getPhasesForScenario(scenarioId);
    this.currentPhaseId = this.phases[0]?.id ?? "pre-checks";

    const spec = cloneSpec(lesson.cluster);
    this.cluster = buildCoreCluster(spec);
    this.devicesLayout = spec.networkDevices ?? [];
    this.linksLayout = spec.networkLinks ?? [];

    // Ensure WorkloadState.controller is populated on every workload.
    for (let i = 0; i < this.cluster.workloads.length; i++) {
      const w = this.cluster.workloads[i]!;
      const ws = spec.workloads[i];
      if (ws?.controller) {
        w.controller = ws.controller;
      }
    }

    // Initialize node metadata (Ready=True, no taints, reachable).
    for (const node of this.cluster.nodes) {
      node.readyCondition = "True";
      node.taints = [];
      node.unreachable = false;
      node.version = NETWORK_MAINTENANCE_VERSIONS.openshiftVersion;
    }

    // Place initial pods deterministically for every scenario.
    this.placeScenarioInitialPods();

    // Initialize operators (subset of Lesson 1 ClusterOperators at 4.22.24).
    for (const opId of CORE_OPERATOR_IDS) {
      this.operatorStates.set(opId, {
        id: opId,
        name: opId,
        group: "ClusterOperators",
        version: NETWORK_MAINTENANCE_VERSIONS.openshiftVersion,
        available: true,
        progressing: false,
        degraded: false,
      });
    }

    // Initialize network state & VIPs.
    this.vips = INITIAL_VIPS.map((v) => ({ ...v }));
    this.networkState = createInitialNetworkState(this.devicesLayout, this.linksLayout, {
      firmware: NETWORK_MAINTENANCE_VERSIONS.switchFromFirmware,
      vips: this.vips,
    });
    this.deviceStates = this.networkState.devices.map((d) => ({ ...d }));

    // Evaluate initial reachability.
    const initialEval = evaluateNetwork({
      serverIds: this.cluster.nodes.map((n) => n.id),
      controlPlaneServerIds: CP_NODE_IDS,
      devices: this.devicesLayout,
      linkLayouts: this.linksLayout,
      deviceStates: this.deviceStates,
      prevState: this.networkState,
      downLinkIds: this.downLinkIds,
      vips: this.vips,
    });
    this.networkState = initialEval.state;
    this.reachability = initialEval.reachability;

    // Initialize Kubernetes 1.35 node lifecycle controller (Default profile: 10s / 40s / 300s).
    this.lifecycleCtrl = new KubernetesNodeLifecycleController(this.cluster.nodes, {
      nodeStatusUpdateFrequencySeconds:
        WORKER_LATENCY_PROFILES.Default.nodeStatusUpdateFrequencySeconds,
      nodeMonitorGracePeriodSeconds: WORKER_LATENCY_PROFILES.Default.nodeMonitorGracePeriodSeconds,
      defaultUnreachableTolerationSeconds:
        WORKER_LATENCY_PROFILES.Default.defaultUnreachableTolerationSeconds,
    });
    for (const pod of this.cluster.pods) {
      this.lifecycleCtrl.registerPod(pod.id, 300);
    }

    this.recomputeNetworkAvailability();
    this.availability = new AvailabilityTracker(this.cluster.workloads);
    this.caption = NETWORK_CAPTIONS.precheckHealthy();

    // Configure scenario-specific initial faults, change window, and intro caption.
    this.configureScenario();
    this.syncNodeViews();
  }

  // -------------------------------------------------------------------------
  // Public Simulation interface
  // -------------------------------------------------------------------------

  snapshot(): ClusterSnapshot {
    const datacenter = cloneDatacenter(this.cluster);
    if (!datacenter.networkDevices && this.devicesLayout.length > 0) {
      datacenter.networkDevices = this.devicesLayout.map((d) => ({ ...d }));
    }
    if (!datacenter.networkLinks && this.linksLayout.length > 0) {
      datacenter.networkLinks = this.linksLayout.map((l) => ({
        ...l,
        a: { ...l.a },
        b: { ...l.b },
      }));
    }

    const components: ComponentState[] = [
      ...Array.from(this.operatorStates.values()).map((c) => ({ ...c })),
      ...this.buildChangeWindowComponents(),
    ];

    const snap: ClusterSnapshot = {
      simSeconds: this.clock.now,
      platformId: "openshift-network",
      platformName: "OpenShift",
      vocabulary: OPENSHIFT_NETWORK_VOCABULARY,
      fromVersion: NETWORK_MAINTENANCE_VERSIONS.switchFromFirmware,
      toVersion: NETWORK_MAINTENANCE_VERSIONS.switchToFirmware,
      clusterVersion: NETWORK_MAINTENANCE_VERSIONS.openshiftVersion,
      phases: this.phases.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress: this.computeOverallProgress(),
      finished: this.finished,
      stalled: this.stalled,
      datacenter,
      nodes: cloneNodes(this.cluster.nodes),
      workloads: cloneWorkloads(this.cluster.workloads),
      pods: clonePods(this.cluster.pods),
      components,
      groups: buildGroupStates(this.cluster),
      alerts: this.alertEval.getActiveAlerts(),
      caption: {
        ...this.caption,
        ...(this.caption.term ? { term: { ...this.caption.term } } : {}),
      },
      pendingDecision: this.activeDecision
        ? {
            ...this.activeDecision.decision,
            options: this.activeDecision.decision.options.map((o) => ({ ...o })),
          }
        : undefined,
      operationLog: this.operationLog.map((l) => ({ ...l })),
      network: cloneNetworkState(this.networkState),
    };

    if (this.scenarioId === "cp-rack-dark") {
      snap.datastore = this.buildDatastoreState();
    }

    return snap;
  }

  advance(simSeconds: number): SimEvent[] {
    if (this.finished || simSeconds <= 0) return [];
    if (this.activeDecision) return [];

    const events: SimEvent[] = [];
    let remaining = simSeconds;
    const maxSubstep = 1; // 1-second steps for exact timer & alert fidelity

    while (remaining > 1e-6 && !this.finished && !this.activeDecision) {
      const dt = Math.min(remaining, maxSubstep);
      this.clock.advance(dt);
      this.stepTick(dt, this.clock.now, events);
      remaining -= dt;
    }

    this.syncNodeViews();
    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished) return [];
    if (this.activeDecision) {
      if (this.mode === "walkthrough") {
        // In walkthrough mode, nextStep auto-picks the presenter's story option (first option).
        const first = this.activeDecision.decision.options[0];
        if (first) {
          return this.act({
            type: "choose",
            decisionId: this.activeDecision.decision.id,
            optionId: first.id,
          });
        }
      }
      return [];
    }

    const events: SimEvent[] = [];
    const maxBudgetSeconds = 3600;
    let elapsed = 0;

    while (elapsed < maxBudgetSeconds && !this.finished && !this.activeDecision) {
      const stepEvents = this.advance(1);
      elapsed += 1;
      events.push(...stepEvents);
      if (
        stepEvents.some(
          (e) =>
            e.type === "phase-changed" ||
            e.type === "network-device" ||
            e.type === "node-lifecycle" ||
            e.type === "vip-moved" ||
            e.type === "alert-fired" ||
            e.type === "alert-resolved" ||
            e.type === "decision-required" ||
            e.type === "caption" ||
            e.type === "pod-pending" ||
            e.type === "finished",
        )
      ) {
        break;
      }
    }

    return events;
  }

  act(action: PlayerAction): SimEvent[] {
    if (action.type !== "choose" || !this.activeDecision) return [];
    if (this.activeDecision.decision.id !== action.decisionId) return [];

    const events: SimEvent[] = [];
    const entry = this.activeDecision;
    const resolved = entry.handler(action.optionId, this.clock.now, events);
    if (resolved) {
      // Only clear if the handler did not open a replacement decision.
      if (this.activeDecision === entry) {
        this.activeDecision = undefined;
        this.stalled = false;
      }
    }
    this.syncNodeViews();
    return events;
  }

  score(): ScoreReport {
    const debrief = this.buildDebrief();
    const base = this.availability.buildScoreReport({
      workloads: this.cluster.workloads,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes,
      debrief,
      finished: this.finished,
    });

    // Unavoidable downtime (Scenario 4 spine reload once started; Scenario 5 CP rack dark)
    // must NOT sink a perfect run! Score against avoidable downtime & mistakes.
    let total = base.total;
    if (
      (this.scenarioId === "both-spines" || this.scenarioId === "cp-rack-dark") &&
      this.unavoidableDowntimeSeconds > 0
    ) {
      const penaltyFromMistakes = this.mistakes.length * 15;
      total = this.finished ? 100 - penaltyFromMistakes : Math.min(50, 100 - penaltyFromMistakes);
    } else if (
      this.scenarioId === "degraded-bond" &&
      this.scenario2Worker4Drained &&
      this.mistakes.length === 0
    ) {
      // Planned cordon/drain of worker-4 causes a brief expected postgres-0 restart;
      // reward the clean proactive maintenance run.
      total = this.finished ? Math.max(total, 95) : total;
    } else if (
      this.scenarioId === "hands-on-weak-node" &&
      this.mistakes.length === 0 &&
      this.finished
    ) {
      total = 100;
    } else if (
      this.scenarioId === "worker-latency-profiles" &&
      this.mistakes.length === 0 &&
      this.finished
    ) {
      total = 100;
    }

    return {
      ...base,
      total: Math.max(0, Math.min(100, Math.round(total))),
    };
  }

  // -------------------------------------------------------------------------
  // Initial Pod Placement & Scenario Setup
  // -------------------------------------------------------------------------

  private placeScenarioInitialPods(): void {
    this.cluster.pods = [];
    const nextIdx = new Map<Id, number>();

    const placeOn = (workloadId: Id, nodeId: Id): void => {
      const idx = nextIdx.get(workloadId) ?? 0;
      nextIdx.set(workloadId, idx + 1);
      this.cluster.pods.push({
        id: `${workloadId}-${idx}`,
        workloadId,
        nodeId,
        phase: "running",
        remainingSeconds: 0,
        unreachable: false,
      });
      recomputeNodeAllocations(this.cluster);
    };

    // 1. DaemonSet: 1 node-exporter pod on each of the 6 workers.
    for (const wNode of WORKER_NODE_IDS) {
      placeOn("node-exporter", wNode);
    }

    // 2. Pinned key workloads per Lesson 7 design:
    //    - router-default: Rack B (worker-1, Ingress VIP holder) & Rack C (worker-3)
    //    - prometheus-k8s: Rack B (worker-2) & Rack C (worker-5)
    //    - postgres (StatefulSet, 1 replica, PDB minAvailable 1): worker-4 (worker-5 in Scenario 6)
    placeOn("router-default", "worker-1");
    placeOn("router-default", "worker-3");
    placeOn("prometheus-k8s", "worker-2");
    placeOn("prometheus-k8s", "worker-5");
    placeOn("postgres", this.scenarioId === "hands-on-weak-node" ? "worker-5" : "worker-4");

    // Ensure worker-4 also has Deployment pods in Scenarios 2, 6, 8 so eviction/replacement is visible.
    placeOn("web-frontend", "worker-4");
    placeOn("catalog", "worker-4");

    // 3. Place remaining replicas evenly across workers.
    for (const w of this.cluster.workloads) {
      const placed = nextIdx.get(w.id) ?? 0;
      for (let i = placed; i < w.replicas; i++) {
        const target = selectBestNode(w, this.cluster, this.rng);
        if (target) {
          placeOn(w.id, target.id);
        }
      }
    }
  }

  private configureScenario(): void {
    switch (this.scenarioId) {
      case "happy-path":
        this.setupScenario1HappyPath();
        break;
      case "degraded-bond":
        this.setupScenario2DegradedBond();
        break;
      case "same-rack-leaves":
        this.setupScenario3SameRackLeaves();
        break;
      case "both-spines":
        this.setupScenario4BothSpines();
        break;
      case "cp-rack-dark":
        this.setupScenario5CpRackDark();
        break;
      case "hands-on-weak-node":
        this.setupScenario6HandsOnWeakNode();
        break;
      case "worker-latency-profiles":
        this.setupScenario7WorkerLatencyProfiles();
        break;
      case "full-night-challenge":
        this.setupScenario8FullNightChallenge();
        break;
      default:
        this.setupScenario1HappyPath();
        break;
    }
  }

  private makeStep(
    id: Id,
    label: string,
    deviceIds: Id[],
    rackLabel: string,
    opts?: {
      installSeconds?: number;
      reloadSeconds?: number;
      portRecoverySeconds?: number;
      note?: string;
      hook?: string;
    },
  ): ChangeWindowStep {
    const isSpine = deviceIds.some((d) => d.startsWith("spine-"));
    return {
      id,
      label,
      deviceIds,
      rackLabel,
      installSeconds:
        opts?.installSeconds ??
        (isSpine ? this.timings.spineInstallSeconds : this.timings.leafInstallSeconds),
      reloadSeconds:
        opts?.reloadSeconds ??
        (isSpine ? this.timings.spineReloadSeconds : this.timings.leafReloadSeconds),
      portRecoverySeconds: opts?.portRecoverySeconds ?? this.timings.portRecoverySeconds,
      status: "queued",
      elapsed: 0,
      note: opts?.note,
      hook: opts?.hook,
    };
  }

  private seedDegradedBondOnWorker4(): void {
    const deadLinkId = "worker-4-ens1f1--leaf-c2";
    this.downLinkIds.add(deadLinkId);
    // Set pre-existing failureCount = 1 and active = ens1f0.
    const link = this.networkState.links.find((l) => l.id === deadLinkId);
    if (link) {
      link.status = "down";
      link.failureCount = 1;
      link.active = false;
    }
    this.recomputeNetwork(0, [], true);
    // Pre-seed NodeBondingDegraded firing for days on worker-4.
    this.alertEval.seedPreExistingAlert(
      {
        id: "alert-bond-degraded-worker-4",
        name: "NodeBondingDegraded",
        severity: "warning",
        nodeId: "worker-4",
        firedAtSimSeconds: -86400,
        message: formatNodeBondingDegradedAlert("bond0", "worker-4"),
      },
      86400,
    );
  }

  // --- Scenario 1: Happy path ---
  private setupScenario1HappyPath(): void {
    this.changeWindow = [
      this.makeStep("cw-0", "leaf-a1", ["leaf-a1"], "Rack A"),
      this.makeStep("cw-1", "leaf-a2", ["leaf-a2"], "Rack A"),
      this.makeStep("cw-2", "leaf-b1", ["leaf-b1"], "Rack B", { hook: "s1-after-leaf-b1" }),
      this.makeStep("cw-3", "leaf-b2", ["leaf-b2"], "Rack B"),
      this.makeStep("cw-4", "leaf-c1", ["leaf-c1"], "Rack C"),
      this.makeStep("cw-5", "leaf-c2", ["leaf-c2"], "Rack C"),
      this.makeStep("cw-6", "spine-1", ["spine-1"], "Rack N"),
      this.makeStep("cw-7", "spine-2", ["spine-2"], "Rack N"),
    ];
    this.caption = NETWORK_CAPTIONS.precheckHealthy();
    this.logStory("[Change plan] Pre-checks passed: all 9 nodes Ready, all bonds up (2/2), profile Default.");
  }

  // --- Scenario 2: The cable nobody fixed ---
  private setupScenario2DegradedBond(): void {
    this.seedDegradedBondOnWorker4();
    this.changeWindow = [
      this.makeStep("cw-0", "leaf-c1", ["leaf-c1"], "Rack C", {
        installSeconds: 60,
        reloadSeconds: this.timings.leafSlowReloadSeconds, // 14 min (840s)
        hook: "s2-leaf-c1",
      }),
      this.makeStep("cw-1", "leaf-c2", ["leaf-c2"], "Rack C", {
        installSeconds: 60,
        reloadSeconds: this.timings.leafReloadSeconds,
      }),
    ];
    this.caption = NETWORK_CAPTIONS.degradedBondIntro();
    this.logStory(
      "[Change plan] Alert active before window: NodeBondingDegraded for bond0 on worker-4 (ens1f1 down for days).",
      "warning",
    );
  }

  // --- Scenario 3: Both switches in one rack at once ---
  private setupScenario3SameRackLeaves(): void {
    this.changeWindow = [
      this.makeStep("cw-0", "leaf-b1 + leaf-b2 (same slot)", ["leaf-b1", "leaf-b2"], "Rack B", {
        installSeconds: 60,
        reloadSeconds: 420, // 7 min so rate-limited NoExecute (0/10/20s) + 300s deletion + Pending play out clearly
        note: "same slot",
        hook: "s3-same-slot",
      }),
    ];
    this.caption = NETWORK_CAPTIONS.sameSlotIntro();
    this.logStory(
      "[Change plan] Review requested: Rack B slot lists leaf-b1 and leaf-b2 together.",
      "warning",
    );
  }

  // --- Scenario 4: Both spines at once ---
  private setupScenario4BothSpines(): void {
    this.changeWindow = [
      this.makeStep("cw-0", "spine-1 + spine-2 (same slot)", ["spine-1", "spine-2"], "Rack N", {
        installSeconds: 30,
        reloadSeconds: this.timings.spineReloadSeconds, // 4 min (240s)
        note: "same slot",
        hook: "s4-both-spines",
      }),
    ];
    this.caption = NETWORK_CAPTIONS.bothSpinesReloading();
    this.logStory(
      "[Change plan] Both spine-1 and spine-2 are scheduled to reload together (example ~4 min).",
      "warning",
    );
  }

  // --- Scenario 5: Control-plane rack goes dark ---
  private setupScenario5CpRackDark(): void {
    this.changeWindow = [
      this.makeStep("cw-0", "leaf-a2", ["leaf-a2"], "Rack A", {
        installSeconds: 30,
        reloadSeconds: 600, // stays reloading until network team aborts & brings it back
        hook: "s5-leaf-a2",
      }),
    ];
    this.caption = {
      title: "Rack A maintenance: leaf-a2 starting firmware upgrade",
      body:
        "All three control-plane servers (cp-0, cp-1, cp-2) live in Rack A. " +
        "The network team begins upgrading leaf-a2 while leaf-a1 carries Rack A's traffic.",
    };
    this.logStory("[Change plan] Starting leaf-a2 upgrade in Rack A (cp-0, cp-1, cp-2).");
  }

  // --- Scenario 6: Hands-on weak node ---
  private setupScenario6HandsOnWeakNode(): void {
    this.seedDegradedBondOnWorker4();
    this.changeWindow = [
      this.makeStep("cw-0", "leaf-c1", ["leaf-c1"], "Rack C", {
        installSeconds: 30,
        reloadSeconds: this.timings.leafReloadSeconds,
        note: "waiting on admin",
        hook: "s6-leaf-c1",
      }),
    ];
    this.precheckRemaining = 2;
    this.caption = NETWORK_CAPTIONS.handsOnIntro();
    this.logStory("[Change plan] Network team standing by for leaf-c1 — run pre-checks from your terminal.");
  }

  // --- Scenario 7: Worker latency profiles ---
  private setupScenario7WorkerLatencyProfiles(): void {
    this.changeWindow = [];
    this.precheckRemaining = 2;
    this.caption = NETWORK_CAPTIONS.latencyIntro();
    this.logStory("[Change plan] Post-incident review: evaluating spec.workerLatencyProfile on nodes.config/cluster.");
  }

  // --- Scenario 8: Full night challenge with traps ---
  private setupScenario8FullNightChallenge(): void {
    this.seedDegradedBondOnWorker4();
    this.changeWindow = [
      this.makeStep("cw-0", "leaf-a1", ["leaf-a1"], "Rack A", { installSeconds: 45, reloadSeconds: 90 }),
      this.makeStep("cw-1", "leaf-a2", ["leaf-a2"], "Rack A", { installSeconds: 45, reloadSeconds: 90 }),
      this.makeStep("cw-2", "leaf-b1 + leaf-b2 (same slot)", ["leaf-b1", "leaf-b2"], "Rack B", {
        installSeconds: 45,
        reloadSeconds: 420,
        note: "same slot",
        hook: "s8-rack-b-slot",
      }),
      this.makeStep("cw-3", "leaf-c1", ["leaf-c1"], "Rack C", {
        installSeconds: 45,
        reloadSeconds: this.timings.leafSlowReloadSeconds,
        hook: "s8-leaf-c1",
      }),
      this.makeStep("cw-4", "leaf-c2", ["leaf-c2"], "Rack C", { installSeconds: 45, reloadSeconds: 90 }),
      this.makeStep("cw-5", "spine-1 + spine-2 (same slot)", ["spine-1", "spine-2"], "Rack N", {
        installSeconds: 30,
        reloadSeconds: this.timings.spineReloadSeconds,
        note: "same slot",
        hook: "s8-spines",
      }),
    ];
    this.caption = NETWORK_CAPTIONS.fullNightIntro();
    this.logStory(
      "[Change plan] Full maintenance window loaded. Warning: NodeBondingDegraded active on worker-4; Rack B and Spine slots list paired switches together.",
      "warning",
    );
  }

  // -------------------------------------------------------------------------
  // Main Per-Tick Engine
  // -------------------------------------------------------------------------

  private stepTick(dt: number, at: number, events: SimEvent[]): void {
    // 1. Step flapping links (Scenario 8 optic flap on worker-2 ens1f0).
    this.stepFlappingLinks(dt, at, events);

    // 2. Step scenario-specific interactive orchestrators (Scenarios 6 & 7) or standard change window.
    if (this.scenarioId === "hands-on-weak-node") {
      this.stepScenario6(dt, at, events);
    } else if (this.scenarioId === "worker-latency-profiles") {
      this.stepScenario7(dt, at, events);
    } else {
      this.stepStandardChangeWindow(dt, at, events);
    }

    // 3. Recompute links, active-backup bonds, and data-plane reachability.
    this.recomputeNetwork(at, events, false);

    // 4. Step VIP failover timers (Ingress VIP ~3-4 s; API VIP between CP nodes).
    this.stepVips(dt, at, events);

    // 5. Step Kubernetes node lifecycle controller (heartbeats, grace period, taints, zone modes, taint deletions).
    const reachByNode = new Map<Id, boolean>();
    for (const node of this.cluster.nodes) {
      reachByNode.set(node.id, this.reachability.byServerId[node.id]?.reachesControlPlane ?? false);
    }
    const workloadsById = new Map<Id, WorkloadState>(this.cluster.workloads.map((w) => [w.id, w]));

    const lifecycleEvents = this.lifecycleCtrl.step({
      dt,
      simSeconds: at,
      reachabilityByNode: reachByNode,
      controlPlaneAvailable: this.reachability.controlPlaneQuorum,
      pods: this.cluster.pods,
      workloadsById,
      namespaceForWorkload,
    });
    this.handleLifecycleEvents(lifecycleEvents, at, events);

    // 6. Advance pods: terminating pods on REACHABLE nodes finish terminating; starting -> running; pending -> schedule.
    this.stepClusterPods(dt, at, events, reachByNode, workloadsById);

    // 7. Recompute workload availability & record SLO uptime.
    this.recomputeNetworkAvailability();
    this.availability.record(dt, this.cluster.workloads);
    if (this.unavoidableDowntimeActive) {
      this.unavoidableDowntimeSeconds += dt;
    }

    // 8. Evaluate Prometheus alerts strictly per facts §5.
    this.stepAlerts(dt, at, events);

    // 9. Update ClusterOperator states (e.g. kube-controller-manager zone-mode banner, etcd/kube-apiserver in Scenario 5).
    this.syncOperatorStates();
  }

  // -------------------------------------------------------------------------
  // Standard Change Window & Scenario Hooks (Scenarios 1-5, 8)
  // -------------------------------------------------------------------------

  private stepStandardChangeWindow(dt: number, at: number, events: SimEvent[]): void {
    if (!this.precheckDone) {
      // Scenario 8 pre-check: colleague suggests jumping to LowUpdateSlowReaction + degraded bond check.
      if (this.scenarioId === "full-night-challenge" && !this.scenario8PreCheckPrompted) {
        this.scenario8PreCheckPrompted = true;
        this.openScenario8PrecheckDecision(at, events);
        return;
      }

      // Scenario 3: review same-slot plan before starting.
      if (
        this.scenarioId === "same-rack-leaves" &&
        this.mode === "challenge" &&
        !this.scenario3PlanPrompted
      ) {
        this.scenario3PlanPrompted = true;
        this.openScenario3PlanDecision(at, events);
        return;
      }

      // Scenario 2 challenge: decide what to do about worker-4's degraded bond before leaf-c1 starts.
      if (
        this.scenarioId === "degraded-bond" &&
        this.mode === "challenge" &&
        !this.scenario2PreLeafPrompted
      ) {
        this.scenario2PreLeafPrompted = true;
        this.openScenario2PreLeafDecision(at, events);
        return;
      }

      this.precheckRemaining -= dt;
      if (this.precheckRemaining > 0) return;
      this.precheckDone = true;
    }

    if (this.currentStepIndex >= this.changeWindow.length) {
      this.completeSimulation(at, events);
      return;
    }

    const step = this.changeWindow[this.currentStepIndex]!;

    // Scenario 8 hooks before starting specific steps.
    if (this.scenarioId === "full-night-challenge") {
      if (step.hook === "s8-rack-b-slot" && !this.scenario8PlanPrompted) {
        this.scenario8PlanPrompted = true;
        this.openScenario8RackBPlanDecision(at, events);
        return;
      }
      if (step.hook === "s8-before-leaf-b2" && !this.scenario8FlapPrompted) {
        // Wait until NodeNetworkInterfaceFlapping has fired (2m after flap start) before asking.
        if (this.alertEval.isAlertActive("alert-nic-flapping-worker-2-ens1f0")) {
          this.scenario8FlapPrompted = true;
          this.openScenario8FlapDecision(at, events);
          return;
        }
        // Keep waiting while flap alert accumulates.
        return;
      }
      if (step.hook === "s8-leaf-c1" && !this.scenario8LeafC1Prompted) {
        this.scenario8LeafC1Prompted = true;
        this.openScenario8LeafC1Decision(at, events);
        return;
      }
      if (step.hook === "s8-spines" && !this.scenario8SpinePrompted) {
        this.scenario8SpinePrompted = true;
        this.openScenario8SpinePlanDecision(at, events);
        return;
      }
    }

    // Update phase marker for current step.
    this.updatePhaseForStep(step, at, events);

    // State machine for current ChangeWindowStep: queued -> installing -> reloading -> recovering -> complete.
    if (step.status === "queued") {
      step.status = "installing";
      step.elapsed = 0;
      for (const devId of step.deviceIds) {
        this.setDeviceState(devId, "upgrading", 0, "installing new image", at, events);
      }
      this.logStory(
        `[Change plan] ${step.label}: installing firmware ${NETWORK_MAINTENANCE_VERSIONS.switchToFirmware} (ports still forwarding).`,
      );
      if (this.scenarioId === "happy-path") {
        this.setCaption(
          NETWORK_CAPTIONS.switchInstalling(
            step.label,
            NETWORK_MAINTENANCE_VERSIONS.switchFromFirmware,
            NETWORK_MAINTENANCE_VERSIONS.switchToFirmware,
          ),
          at,
          events,
        );
      }
      return;
    }

    if (step.status === "installing") {
      step.elapsed += dt;
      const pct = Math.min(1, step.elapsed / Math.max(1, step.installSeconds));
      for (const devId of step.deviceIds) {
        this.updateDeviceProgress(devId, pct);
      }

      // Scenario 5: leaf-a1 suffers a hardware fault while leaf-a2 is upgrading!
      if (
        this.scenarioId === "cp-rack-dark" &&
        step.hook === "s5-leaf-a2" &&
        !this.scenario5FaultTriggered &&
        step.elapsed >= step.installSeconds
      ) {
        this.scenario5FaultTriggered = true;
        step.status = "reloading";
        step.elapsed = 0;
        this.setDeviceState("leaf-a2", "rebooting", 0, "reloading", at, events);
        this.setDeviceState("leaf-a1", "down", 0, "hardware fault", at, events);
        this.unavoidableDowntimeActive = true;
        this.setPhase("rack-a-dark", at, events);
        this.logStory(
          "[Change plan] FAULT: leaf-a1 failed (hardware fault) right as leaf-a2 began reloading — Rack A is completely dark!",
          "error",
        );
        this.logCommand("oc get nodes");
        this.logOutput(formatApiUnreachableOutput(), "error");
        this.setCaption(NETWORK_CAPTIONS.cpRackDark(), at, events);
        return;
      }

      if (step.elapsed >= step.installSeconds) {
        step.status = "reloading";
        step.elapsed = 0;
        for (const devId of step.deviceIds) {
          this.setDeviceState(devId, "rebooting", 0, "reloading", at, events);
        }
        this.logStory(`[Change plan] ${step.label}: reloading (all ports down).`, "warning");

        // Trigger captions for reloading switches.
        if (this.scenarioId === "happy-path") {
          if (step.deviceIds[0]?.startsWith("spine-")) {
            const other = step.deviceIds[0] === "spine-1" ? "spine-2" : "spine-1";
            this.setCaption(NETWORK_CAPTIONS.spineReloadOneAtATime(step.label, other), at, events);
          } else {
            this.setCaption(
              NETWORK_CAPTIONS.switchReloadingHealthy(step.label, step.rackLabel),
              at,
              events,
            );
          }
        } else if (
          (this.scenarioId === "degraded-bond" || this.scenarioId === "full-night-challenge") &&
          step.deviceIds.includes("leaf-c1") &&
          !this.scenario2CableFixed &&
          !this.scenario2Worker4Drained
        ) {
          this.setPhase(this.scenarioId === "degraded-bond" ? "outage" : "rack-c", at, events);
          this.setCaption(NETWORK_CAPTIONS.worker4CutOff(), at, events);
        } else if (
          step.deviceIds.includes("leaf-b1") &&
          step.deviceIds.includes("leaf-b2")
        ) {
          this.setPhase("eviction", at, events);
          this.setCaption(NETWORK_CAPTIONS.rackBCutOffVipMoved(), at, events);
        } else if (
          step.deviceIds.includes("spine-1") &&
          step.deviceIds.includes("spine-2")
        ) {
          this.unavoidableDowntimeActive = true;
          this.setPhase(this.scenarioId === "both-spines" ? "spines-down" : "spines", at, events);
          this.setCaption(NETWORK_CAPTIONS.bothSpinesReloading(), at, events);
        }
      }
      return;
    }

    if (step.status === "reloading") {
      step.elapsed += dt;
      const pct = Math.min(1, step.elapsed / Math.max(1, step.reloadSeconds));
      for (const devId of step.deviceIds) {
        this.updateDeviceProgress(devId, pct);
      }

      // Scenario 5: wait 3 min for etcdInsufficientMembers, then ask decision!
      if (this.scenarioId === "cp-rack-dark" && this.scenario5FaultTriggered) {
        this.scenario5WaitForAlertElapsed += dt;
        if (
          !this.scenario5DecisionPrompted &&
          this.alertEval.isAlertActive("alert-etcd-insufficient-members")
        ) {
          this.scenario5DecisionPrompted = true;
          this.setPhase("etcd-alert", at, events);
          this.setCaption(NETWORK_CAPTIONS.etcdAlertFired(), at, events);
          this.openScenario5Decision(at, events);
          return;
        }
      }

      // Spines reloading together: Prometheus runs on the cut-off workers, so it can't scrape any etcd
      // member and etcdInsufficientMembers fires although etcd in Rack A is healthy (facts §5, derived).
      if (
        step.deviceIds.includes("spine-1") &&
        step.deviceIds.includes("spine-2") &&
        !this.spinesEtcdBlindSpotExplained &&
        this.alertEval.isAlertActive("alert-etcd-insufficient-members")
      ) {
        this.spinesEtcdBlindSpotExplained = true;
        this.setCaption(NETWORK_CAPTIONS.spinesEtcdBlindSpot(), at, events);
      }

      // Scenario 4 (and Scenario 8 both-spines): once PartialDisruption triggers, open drain trap decision!
      if (
        step.deviceIds.includes("spine-1") &&
        step.deviceIds.includes("spine-2") &&
        this.lifecycleCtrl.getPrimaryZoneSummary().mode === "PartialDisruption"
      ) {
        if (this.scenarioId === "both-spines" && !this.scenario4DrainTrapPrompted) {
          this.scenario4DrainTrapPrompted = true;
          this.setPhase("partial-disruption", at, events);
          this.setCaption(NETWORK_CAPTIONS.partialDisruptionBrake(), at, events);
          this.openSpineDrainTrapDecision("s4-drain-trap", at, events);
          return;
        }
        if (this.scenarioId === "full-night-challenge" && !this.scenario8SpineDrainPrompted) {
          this.scenario8SpineDrainPrompted = true;
          this.setCaption(NETWORK_CAPTIONS.partialDisruptionBrake(), at, events);
          this.openSpineDrainTrapDecision("s8-spine-drain-trap", at, events);
          return;
        }
      }

      // Scenario 2 & Scenario 8: after postgres-0 becomes Terminating, offer force-delete trap decision!
      const pgPod = this.cluster.pods.find((p) => p.workloadId === "postgres");
      if (pgPod && pgPod.phase === "terminating" && pgPod.unreachable) {
        if (this.scenarioId === "degraded-bond" && !this.scenario2ForceDeletePrompted) {
          this.scenario2ForceDeletePrompted = true;
          this.openForceDeletePostgresDecision("s2-force-delete-pg", at, events);
          return;
        }
        if (this.scenarioId === "full-night-challenge" && !this.scenario8ForceDeletePrompted) {
          this.scenario8ForceDeletePrompted = true;
          this.openForceDeletePostgresDecision("s8-force-delete-pg", at, events);
          return;
        }
      }

      if (step.elapsed >= step.reloadSeconds) {
        step.status = "recovering";
        step.elapsed = 0;
        for (const devId of step.deviceIds) {
          const fw =
            this.scenarioId === "cp-rack-dark" && devId === "leaf-a2"
              ? NETWORK_MAINTENANCE_VERSIONS.switchFromFirmware
              : NETWORK_MAINTENANCE_VERSIONS.switchToFirmware;
          this.setDeviceState(devId, "up", 1, "ports coming up", at, events, fw);
        }
        this.unavoidableDowntimeActive = false;
        this.logStory(`[Change plan] ${step.label}: back online — ports recovering (~30 s).`);

        // Scenario 1 challenge: right as leaf-b1 starts port recovery (before ports finish),
        // network team asks "OK to start leaf-b2?"
        if (
          this.scenarioId === "happy-path" &&
          step.hook === "s1-after-leaf-b1" &&
          this.mode === "challenge" &&
          !this.scenario1LeafB2Prompted
        ) {
          this.scenario1LeafB2Prompted = true;
          // Temporarily hold leaf-b1's Rack B ports down during recovery to show why waiting matters!
          this.openScenario1LeafB2Decision(at, events);
          return;
        }
      }
      return;
    }

    if (step.status === "recovering") {
      step.elapsed += dt;
      if (step.elapsed >= step.portRecoverySeconds) {
        step.status = "complete";
        for (const devId of step.deviceIds) {
          const dev = this.deviceStates.find((d) => d.id === devId);
          if (dev) {
            dev.activity = "up";
            dev.progress = undefined;
          }
        }
        this.logStory(`[Change plan] ${step.label}: upgrade complete.`);

        // Post-step beats
        if (this.scenarioId === "happy-path" && step.hook === "s1-after-leaf-b1") {
          this.setCaption(
            NETWORK_CAPTIONS.noFailbackBeat("leaf-b1", "leaf-b2", "Rack B"),
            at,
            events,
          );
        } else if (
          this.scenarioId === "degraded-bond" &&
          step.hook === "s2-leaf-c1" &&
          !this.scenario2CableFixed &&
          !this.scenario2Worker4Drained
        ) {
          this.setPhase("recovery", at, events);
          this.setCaption(NETWORK_CAPTIONS.worker4RecoveredBefore15m(), at, events);
        } else if (this.scenarioId === "both-spines" && step.hook === "s4-both-spines") {
          this.setPhase("recovery", at, events);
          this.setCaption(NETWORK_CAPTIONS.spinesRecovered(), at, events);
        } else if (this.scenarioId === "cp-rack-dark" && step.hook === "s5-leaf-a2") {
          this.setPhase("recovery", at, events);
          this.setCaption(NETWORK_CAPTIONS.cpRackRecovered(), at, events);
        } else if (
          this.scenarioId === "full-night-challenge" &&
          step.hook === "s8-after-leaf-b1" &&
          !this.scenario8FlapStarted
        ) {
          // Start flapping worker-2 ens1f0 right after leaf-b1 returns!
          this.scenario8FlapStarted = true;
          this.startFlappingLink("worker-2-ens1f0--leaf-b1", "worker-2", "ens1f0", at);
          this.logStory(
            "[Change plan] leaf-b1 is back, but worker-2 ens1f0 is flapping (suspected bad optic).",
            "warning",
          );
        }

        this.currentStepIndex++;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 6: Hands-on Weak Node (Terminal + Command Picker)
  // -------------------------------------------------------------------------

  private stepScenario6(dt: number, at: number, events: SimEvent[]): void {
    if (this.scenario6Stage === 0) {
      this.precheckRemaining -= dt;
      if (this.precheckRemaining <= 0) {
        this.scenario6Stage = 1;
        this.openScenario6Step1Decision(at, events);
      }
      return;
    }

    if (this.scenario6Draining) {
      this.scenario6DrainRemaining -= dt;
      if (this.scenario6DrainRemaining <= 0) {
        this.scenario6Draining = false;
        const w4 = this.cluster.nodes.find((n) => n.id === "worker-4");
        if (w4 && w4.lifecycle === "draining") {
          const prev = setNodeLifecycleState(this.cluster, w4, "cordoned");
          events.push({ type: "node-lifecycle", at, nodeId: "worker-4", from: prev, to: "cordoned" });
        }
        this.logOutput([formatNodeDrainedLine("worker-4")]);
        this.setPhase("leaf-c1", at, events);
        this.scenario6Stage = 4;
        // Start leaf-c1 reload now!
        const step = this.changeWindow[0]!;
        step.status = "installing";
        step.elapsed = 0;
        this.setDeviceState("leaf-c1", "upgrading", 0, "installing new image", at, events);
        this.logStory("[Change plan] leaf-c1 installing firmware 10.6.1 (worker-4 is safely drained).");
      }
      return;
    }

    if (this.scenario6Stage === 4) {
      const step = this.changeWindow[0]!;
      if (step.status === "installing") {
        step.elapsed += dt;
        this.updateDeviceProgress("leaf-c1", Math.min(1, step.elapsed / Math.max(1, step.installSeconds)));
        if (step.elapsed >= step.installSeconds) {
          step.status = "reloading";
          step.elapsed = 0;
          this.setDeviceState("leaf-c1", "rebooting", 0, "reloading", at, events);
          this.logStory("[Change plan] leaf-c1 reloading (all ports down).");
          this.setCaption(NETWORK_CAPTIONS.handsOnLeafReloadHarmless(), at, events);
        }
      } else if (step.status === "reloading") {
        step.elapsed += dt;
        this.updateDeviceProgress("leaf-c1", Math.min(1, step.elapsed / Math.max(1, step.reloadSeconds)));
        if (step.elapsed >= step.reloadSeconds) {
          step.status = "recovering";
          step.elapsed = 0;
          this.setDeviceState(
            "leaf-c1",
            "up",
            1,
            "ports coming up",
            at,
            events,
            NETWORK_MAINTENANCE_VERSIONS.switchToFirmware,
          );
          // Also repair worker-4's dead ens1f1 cable while window completes!
          this.downLinkIds.delete("worker-4-ens1f1--leaf-c2");
          this.logStory("[Change plan] leaf-c1 is back online on 10.6.1, and worker-4's ens1f1 cable has been replaced.");
        }
      } else if (step.status === "recovering") {
        step.elapsed += dt;
        if (step.elapsed >= step.portRecoverySeconds) {
          step.status = "complete";
          const dev = this.deviceStates.find((d) => d.id === "leaf-c1");
          if (dev) {
            dev.activity = "up";
            dev.progress = undefined;
          }
          this.setPhase("uncordon", at, events);
          this.scenario6Stage = 5;
          this.openScenario6UncordonDecision(at, events);
        }
      }
    }
  }

  private openScenario6Step1Decision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s6-get-nodes",
        prompt: "Step 1: Check cluster node status before inspecting Rack C's network bonds.",
        style: "command",
        shellPrompt: NETWORK_SHELL_PROMPT,
        options: [
          {
            id: "oc-get-nodes",
            label: "oc get nodes",
            detail: "Check node readiness across the cluster",
          },
          {
            id: "skip-approve",
            label: "# Approve leaf-c1 reload immediately without checking bonds",
            detail: "Skip pre-checks and let the network team start",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "skip-approve") {
          this.recordMistake(
            "s6-get-nodes",
            "Approved leaf-c1 without inspecting bonds — worker-4's ens1f1 was down, taking worker-4 offline.",
          );
          this.logStory("[Change plan] Skipped pre-checks — worker-4 still has a dead ens1f1 cable!", "error");
          this.decisionLog.push({
            title: "Pre-check skipped before leaf-c1",
            body: "Approving a switch reload without checking /proc/net/bonding/bond0 leaves single-legged nodes exposed.",
          });
          // Still prompt to run oc get nodes so learner completes the hands-on flow.
          return false;
        }
        this.logCommand("oc get nodes");
        this.logOutput(formatOcGetNodesOutput(this.cluster.nodes, this.cordonedNodeIds));
        this.scenario6Stage = 2;
        this.openScenario6InspectBondDecision(now, evs);
        return true;
      },
      at,
      events,
    );
  }

  private openScenario6InspectBondDecision(at: number, events: SimEvent[]): void {
    const rackCWorkers: Id[] = ["worker-3", "worker-4", "worker-5"];
    const options = rackCWorkers.map((wId) => ({
      id: `inspect-${wId}`,
      label: formatDebugBondCommand(wId),
      detail: this.scenario6InspectedWorkers.has(wId) ? "Already inspected" : `Check bond0 on ${wId}`,
    }));
    // In walkthrough mode, put worker-4 first once worker-3 is inspected (or directly inspect worker-4).
    if (this.mode === "walkthrough") {
      options.sort((a, b) => (a.id === "inspect-worker-4" ? -1 : b.id === "inspect-worker-4" ? 1 : 0));
    }

    this.openDecision(
      {
        id: "s6-inspect-bonds",
        prompt:
          "All 9 nodes show Ready — oc get nodes does not show a dead bond cable. Inspect /proc/net/bonding/bond0 on Rack C workers to find the weak node:",
        style: "command",
        shellPrompt: NETWORK_SHELL_PROMPT,
        options,
      },
      (optId, now, evs) => {
        const nodeId = optId.replace("inspect-", "");
        this.scenario6InspectedWorkers.add(nodeId);
        this.logCommand(formatDebugBondCommand(nodeId));
        this.logOutput(this.formatBondProcForNode(nodeId));

        if (nodeId === "worker-4") {
          this.decisionLog.push({
            title: "Found degraded bond on worker-4",
            body: "oc debug node/worker-4 -- chroot /host cat /proc/net/bonding/bond0 revealed Slave Interface: ens1f1 MII Status: down (Link Failure Count: 1), Currently Active Slave: ens1f0.",
          });
          this.setCaption(NETWORK_CAPTIONS.handsOnFoundWeakNode(), now, evs);
          this.setPhase("cordon-drain", now, evs);
          this.scenario6Stage = 3;
          this.openScenario6CordonDecision(now, evs);
          return true;
        }
        // Keep inspecting until worker-4 is checked.
        this.openScenario6InspectBondDecision(now, evs);
        return true;
      },
      at,
      events,
    );
  }

  private openScenario6CordonDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s6-cordon",
        prompt: "worker-4 has only ens1f0 (to leaf-c1) up. Mark it unschedulable first:",
        style: "command",
        shellPrompt: NETWORK_SHELL_PROMPT,
        options: [
          {
            id: "cordon-worker-4",
            label: formatCordonCommand("worker-4"),
            detail: "Prevent new pods from landing on worker-4",
          },
          {
            id: "cordon-worker-3",
            label: formatCordonCommand("worker-3"),
            detail: "Cordon worker-3 instead",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId !== "cordon-worker-4") {
          this.recordMistake(
            "s6-cordon",
            "Cordoned worker-3 (both cables up) instead of worker-4 (ens1f1 down).",
          );
          this.logCommand(formatCordonCommand("worker-3"));
          this.logOutput([formatCordonedLine("worker-3"), "# worker-3 has both bond members up — worker-4 is the weak node!"], "warning");
          return false;
        }
        this.cordonNode("worker-4", now, evs);
        this.logCommand(formatCordonCommand("worker-4"));
        this.logOutput([formatCordonedLine("worker-4")]);
        this.openScenario6DrainDecision(now, evs);
        return true;
      },
      at,
      events,
    );
  }

  private openScenario6DrainDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s6-drain",
        prompt: "Now drain workloads off worker-4 before leaf-c1 reloads:",
        style: "command",
        shellPrompt: NETWORK_SHELL_PROMPT,
        options: [
          {
            id: "drain-ok",
            label: formatDrainCommand("worker-4"),
            detail: "Ignore DaemonSets (node-exporter) and delete emptyDir data",
          },
          {
            id: "drain-no-flags",
            label: "oc adm drain worker-4",
            detail: "Run drain without --ignore-daemonsets",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "drain-no-flags") {
          this.recordMistake(
            "s6-drain",
            "Ran oc adm drain without --ignore-daemonsets; DaemonSet pods block drain unless ignored.",
          );
          this.logCommand("oc adm drain worker-4");
          this.logOutput(
            ["# drain refused because DaemonSet pods (node-exporter) are running on worker-4; add --ignore-daemonsets --delete-emptydir-data"],
            "warning",
          );
          return false;
        }

        this.logCommand(formatDrainCommand("worker-4"));
        const node = this.cluster.nodes.find((n) => n.id === "worker-4");
        if (node) {
          const prev = setNodeLifecycleState(this.cluster, node, "draining");
          evs.push({ type: "node-lifecycle", at: now, nodeId: "worker-4", from: prev, to: "draining" });
        }
        const skipDs = new Set<Id>(
          this.cluster.workloads.filter((w) => w.controller === "DaemonSet").map((w) => w.id),
        );
        const result = evictDrainablePods(
          "worker-4",
          now,
          this.cluster,
          DEFAULT_POD_TIMING,
          evs,
          { skipWorkloadIds: skipDs },
        );
        const outLines: string[] = [];
        for (const podId of result.evictedPodIds) {
          const pod = this.cluster.pods.find((p) => p.id === podId);
          const ns = pod ? namespaceForWorkload(pod.workloadId) : "shop";
          outLines.push(formatEvictingPodLine(ns, podId));
          outLines.push(formatPodEvictedLine(podId));
        }
        this.logOutput(outLines);
        this.scenario6Draining = true;
        this.scenario6DrainRemaining = DEFAULT_POD_TIMING.terminatingSeconds + 2;
        this.decisionLog.push({
          title: "Cordoned and drained worker-4 cleanly",
          body: "Evicted Deployment pods off worker-4 with --ignore-daemonsets --delete-emptydir-data before leaf-c1 reloaded.",
        });
        return true;
      },
      at,
      events,
    );
  }

  private openScenario6UncordonDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s6-uncordon",
        prompt: "leaf-c1 is back on 10.6.1 and worker-4's ens1f1 cable has been replaced. Return worker-4 to service:",
        style: "command",
        shellPrompt: NETWORK_SHELL_PROMPT,
        options: [
          {
            id: "uncordon-worker-4",
            label: formatUncordonCommand("worker-4"),
            detail: "Re-enable scheduling on worker-4",
          },
          {
            id: "check-bond-first",
            label: formatDebugBondCommand("worker-4"),
            detail: "Verify both bond members are MII Status: up first",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "check-bond-first") {
          this.logCommand(formatDebugBondCommand("worker-4"));
          this.logOutput(this.formatBondProcForNode("worker-4"));
          return false;
        }
        this.uncordonNode("worker-4", now, evs);
        this.logCommand(formatUncordonCommand("worker-4"));
        this.logOutput([formatUncordonedLine("worker-4")]);
        this.logCommand("oc get nodes");
        this.logOutput(formatOcGetNodesOutput(this.cluster.nodes, this.cordonedNodeIds));
        this.completeSimulation(now, evs);
        return true;
      },
      at,
      events,
    );
  }

  // -------------------------------------------------------------------------
  // Scenario 7: Worker Latency Profiles
  // -------------------------------------------------------------------------

  private stepScenario7(dt: number, at: number, events: SimEvent[]): void {
    if (this.scenario7Stage === 0) {
      this.precheckRemaining -= dt;
      if (this.precheckRemaining <= 0) {
        this.scenario7Stage = 1;
        this.openScenario7EditDecision(at, events);
      }
      return;
    }

    if (this.scenario7Stage === 2) {
      // Rolling apply MediumUpdateAverageReaction one worker at a time (~2 min each, lesson setting).
      if (!this.profileRolloutCurrentNode) {
        const nextWorker = this.profileRolloutQueue.shift();
        if (!nextWorker) {
          // Rollout complete!
          this.activeProfile = "MediumUpdateAverageReaction";
          this.latencyProfileState = "complete";
          this.lifecycleCtrl.updateConfig({
            nodeStatusUpdateFrequencySeconds:
              WORKER_LATENCY_PROFILES.MediumUpdateAverageReaction.nodeStatusUpdateFrequencySeconds,
            nodeMonitorGracePeriodSeconds:
              WORKER_LATENCY_PROFILES.MediumUpdateAverageReaction.nodeMonitorGracePeriodSeconds,
            defaultUnreachableTolerationSeconds:
              WORKER_LATENCY_PROFILES.MediumUpdateAverageReaction.defaultUnreachableTolerationSeconds,
          });
          this.setPhase("check-conditions", at, events);
          this.setCaption(NETWORK_CAPTIONS.latencyComplete(), at, events);
          this.scenario7Stage = 3;
          this.openScenario7CheckConditionsDecision(at, events);
          return;
        }
        this.profileRolloutCurrentNode = nextWorker;
        this.profileRolloutRemaining = this.timings.profileRolloutPerWorkerSeconds;
        this.cordonNode(nextWorker, at, events);
        const node = this.cluster.nodes.find((n) => n.id === nextWorker);
        if (node) {
          const prev = setNodeLifecycleState(this.cluster, node, "updating");
          node.activity = "applying workerLatencyProfile";
          events.push({ type: "node-lifecycle", at, nodeId: nextWorker, from: prev, to: "updating" });
        }
        this.logStory(
          `[Change plan] Applying MediumUpdateAverageReaction to ${nextWorker} (scheduling disabled; example ~2 min).`,
        );
      } else {
        this.profileRolloutRemaining -= dt;
        const node = this.cluster.nodes.find((n) => n.id === this.profileRolloutCurrentNode);
        if (node) {
          node.progress = Math.min(
            1,
            1 - this.profileRolloutRemaining / Math.max(1, this.timings.profileRolloutPerWorkerSeconds),
          );
        }
        if (this.profileRolloutRemaining <= 0) {
          const doneNodeId = this.profileRolloutCurrentNode;
          this.profileRolloutCurrentNode = undefined;
          this.uncordonNode(doneNodeId, at, events);
          this.logStory(`[Change plan] ${doneNodeId} updated to MediumUpdateAverageReaction and uncordoned.`);
        }
      }
    }
  }

  private openScenario7EditDecision(at: number, events: SimEvent[]): void {
    const options =
      this.mode === "walkthrough"
        ? [
            {
              id: "set-low",
              label: `${EDIT_NODES_CONFIG_CMD}  # set workerLatencyProfile: LowUpdateSlowReaction`,
              detail: "Demonstrate what happens when jumping straight from Default to Low",
            },
            {
              id: "set-medium",
              label: `${EDIT_NODES_CONFIG_CMD}  # set workerLatencyProfile: MediumUpdateAverageReaction`,
              detail: "Move one step from Default to Medium",
            },
          ]
        : [
            {
              id: "set-medium",
              label: `${EDIT_NODES_CONFIG_CMD}  # set workerLatencyProfile: MediumUpdateAverageReaction`,
              detail: "Move one step from Default to MediumUpdateAverageReaction",
            },
            {
              id: "set-low",
              label: `${EDIT_NODES_CONFIG_CMD}  # set workerLatencyProfile: LowUpdateSlowReaction`,
              detail: "Jump directly from Default to LowUpdateSlowReaction",
            },
          ];

    this.openDecision(
      {
        id: "s7-edit-profile",
        prompt:
          "Current spec.workerLatencyProfile is Default. Choose the profile update to apply with oc edit nodes.config/cluster:",
        style: "command",
        shellPrompt: NETWORK_SHELL_PROMPT,
        options,
      },
      (optId, now, evs) => {
        if (optId === "set-low") {
          const check = validateProfileTransition(this.activeProfile, "LowUpdateSlowReaction");
          this.logCommand(EDIT_NODES_CONFIG_CMD);
          this.logOutput(formatNodesConfigSnippet("LowUpdateSlowReaction"));
          this.latencyProfileState = "rejected";
          this.latencyRejectedMessage = check.message;
          this.logOutput(
            [
              `# Reason: ${check.reason}`,
              check.message ?? "",
            ],
            "error",
          );
          if (this.mode === "challenge") {
            this.recordMistake(
              "s7-edit-profile",
              "Attempted to jump directly from Default to LowUpdateSlowReaction (rejected with ProfileUpdateProhibited).",
            );
          }
          this.decisionLog.push({
            title: "Extreme transition Default → LowUpdateSlowReaction rejected",
            body: `OpenShift rejected the two-step jump with ProfileUpdateProhibited: ${check.message}`,
          });
          this.setCaption(NETWORK_CAPTIONS.latencyRejected(), now, evs);
          // Now prompt to set MediumUpdateAverageReaction to recover and roll out.
          this.openScenario7RecoverMediumDecision(now, evs);
          return true;
        }

        this.startMediumProfileRollout(now, evs);
        return true;
      },
      at,
      events,
    );
  }

  private openScenario7RecoverMediumDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s7-apply-medium",
        prompt: "Recover from ProfileUpdateProhibited by stepping one profile at a time to MediumUpdateAverageReaction:",
        style: "command",
        shellPrompt: NETWORK_SHELL_PROMPT,
        options: [
          {
            id: "set-medium",
            label: `${EDIT_NODES_CONFIG_CMD}  # set workerLatencyProfile: MediumUpdateAverageReaction`,
            detail: "Valid one-step transition from Default",
          },
        ],
      },
      (_optId, now, evs) => {
        this.startMediumProfileRollout(now, evs);
        return true;
      },
      at,
      events,
    );
  }

  private startMediumProfileRollout(at: number, events: SimEvent[]): void {
    this.logCommand(EDIT_NODES_CONFIG_CMD);
    this.logOutput(formatNodesConfigSnippet("MediumUpdateAverageReaction"));
    this.latencyProfileState = "rolling";
    this.latencyRejectedMessage = undefined;
    this.profileRolloutQueue = [...WORKER_NODE_IDS];
    this.profileRolloutCurrentNode = undefined;
    this.scenario7Stage = 2;
    this.setPhase("apply-medium", at, events);
    this.setCaption(NETWORK_CAPTIONS.latencyRolling(), at, events);
    this.decisionLog.push({
      title: "Applied MediumUpdateAverageReaction",
      body: "Valid one-step transition from Default; workers roll one at a time with scheduling disabled.",
    });
  }

  private openScenario7CheckConditionsDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s7-check-conditions",
        prompt: "All workers finished rolling. Verify KubeControllerManager latency profile conditions:",
        style: "command",
        shellPrompt: NETWORK_SHELL_PROMPT,
        options: [
          {
            id: "check-kcm",
            label: CHECK_LATENCY_CONDITIONS_CMD,
            detail: "Inspect WorkerLatencyProfile* status conditions",
          },
        ],
      },
      (_optId, now, evs) => {
        this.logCommand(CHECK_LATENCY_CONDITIONS_CMD);
        this.logOutput(formatLatencyConditionsOutput(getLatencyProfileConditions("complete")));
        this.setPhase("quiz", now, evs);
        this.scenario7Stage = 4;
        this.openScenario7QuizDecision(now, evs);
        return true;
      },
      at,
      events,
    );
  }

  private openScenario7QuizDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s7-profile-quiz",
        prompt:
          "Quiz: With MediumUpdateAverageReaction active, how long until a cut-off node goes NotReady, and how long do NEW pods tolerate unreachable:NoExecute before deletion?",
        options: [
          {
            id: "quiz-2m-60s",
            label: "2m until NotReady, 60s toleration for new pods (existing pods keep 300s)",
            detail: "MediumUpdateAverageReaction: 20s status update, 2m grace, 60s/60s default tolerations",
          },
          {
            id: "quiz-40s-300s",
            label: "40s until NotReady, 300s toleration",
            detail: "Default profile timings",
          },
          {
            id: "quiz-5m-60s",
            label: "5m until NotReady, 60s toleration",
            detail: "LowUpdateSlowReaction timings",
          },
          {
            id: "quiz-2m-300s",
            label: "2m until NotReady, and existing + new pods both switch to 60s",
            detail: "Retroactive toleration rewrite",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId !== "quiz-2m-60s") {
          this.recordMistake(
            "s7-profile-quiz",
            "Incorrect worker latency profile timing answer (Medium is 2m NotReady and 60s for new pods; existing pods keep their 300s tolerations).",
          );
          this.decisionLog.push({
            title: "Profile table quiz missed",
            body: "MediumUpdateAverageReaction sets 20s status update, 2m node-monitor-grace-period, and 60s default tolerations for NEW pods only. Existing pods retain their 300s tolerations, and profiles never fix a dead bond cable.",
          });
        } else {
          this.decisionLog.push({
            title: "Profile table quiz passed",
            body: "Correct: MediumUpdateAverageReaction gives 2m NotReady grace and 60s tolerations for newly created pods (while existing pods keep 300s). Latency profiles are for high-latency networks, not dead cables.",
          });
        }
        this.completeSimulation(now, evs);
        return true;
      },
      at,
      events,
    );
  }

  // -------------------------------------------------------------------------
  // Interactive Decisions for Scenarios 1, 2, 3, 4, 5, 8
  // -------------------------------------------------------------------------

  private openScenario1LeafB2Decision(at: number, events: SimEvent[]): void {
    // Hold Rack B leaf-b1 links down until recovery finishes or check runs.
    const rackBLeaf1Links = [
      "worker-0-ens1f0--leaf-b1",
      "worker-1-ens1f0--leaf-b1",
      "worker-2-ens1f0--leaf-b1",
    ];
    for (const lid of rackBLeaf1Links) this.downLinkIds.add(lid);
    this.recomputeNetwork(at, events, false);

    this.openDecision(
      {
        id: "s1-approve-leaf-b2",
        prompt:
          "Network team: \"leaf-b1 is powering back on — OK to start reloading leaf-b2 right now?\"",
        options: [
          {
            id: "check-bonds-first",
            label: "Hold — check Rack B's bonds first and wait until ens1f0 is MII Status: up",
            detail: "Takes ~30 s to verify links are back up before dropping leaf-b2",
          },
          {
            id: "approve-early",
            label: "Approve leaf-b2 immediately to save time",
            detail: "Starts leaf-b2 while leaf-b1 ports are still coming up",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "check-bonds-first") {
          for (const lid of rackBLeaf1Links) this.downLinkIds.delete(lid);
          this.recomputeNetwork(now, evs, false);
          this.logCommand(formatDebugBondCommand("worker-1"));
          this.logOutput(this.formatBondProcForNode("worker-1"));
          this.decisionLog.push({
            title: "Verified Rack B bonds before leaf-b2",
            body: "Waiting until ens1f0 reported MII Status: up on Rack B prevented dropping both bond members simultaneously.",
          });
          return true;
        }
        // Trap: starting leaf-b2 too early briefly drops Rack B!
        this.recordMistake(
          "s1-approve-leaf-b2",
          "Approved leaf-b2 before leaf-b1's ports finished coming up, briefly dropping Rack B's network.",
        );
        this.setDeviceState("leaf-b2", "rebooting", 0, "reloading (started early)", now, evs);
        this.recomputeNetwork(now, evs, false);
        this.logStory(
          "[Change plan] leaf-b2 started before leaf-b1 ports came up — Rack B servers briefly lost both bond members!",
          "error",
        );
        // Ports finish coming up right after so window can proceed.
        for (const lid of rackBLeaf1Links) this.downLinkIds.delete(lid);
        this.setDeviceState("leaf-b2", "up", undefined, "up", now, evs);
        this.decisionLog.push({
          title: "Started leaf-b2 too early",
          body: "Always verify the returned switch's ports are MII Status: up in /proc/net/bonding/bond0 before starting the paired switch.",
        });
        return true;
      },
      at,
      events,
    );
  }

  private openScenario2PreLeafDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s2-before-leaf-c1",
        prompt:
          "Network team: \"Ready to upgrade leaf-c1.\" NodeBondingDegraded is firing for bond0 on worker-4 (ens1f1 down, postgres-0 running there). What do you do?",
        options: [
          {
            id: "fix-cable",
            label: "Hold leaf-c1 and have the dead ens1f1 cable on worker-4 replaced first (~30 min pause)",
            detail: "Restores full bond redundancy; zero workload disruption",
          },
          {
            id: "cordon-drain",
            label: "Cordon and drain worker-4 before leaf-c1 reloads (planned short postgres-0 restart)",
            detail: "Moves pods cleanly ahead of the reload; avoids a 14-minute surprise outage",
          },
          {
            id: "approve-anyway",
            label: "Approve leaf-c1 now — worker-4 is Ready",
            detail: "Proceeds with a single-legged bond",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "fix-cable") {
          this.scenario2CableFixed = true;
          this.downLinkIds.delete("worker-4-ens1f1--leaf-c2");
          this.recomputeNetwork(now, evs, false);
          this.logStory(
            "[Change plan] Window paused (~30 min example) while dead ens1f1 cable on worker-4 was replaced. Both bond members are now up.",
          );
          this.decisionLog.push({
            title: "Replaced dead cable before leaf-c1",
            body: "Holding the switch window to repair worker-4's ens1f1 cleared NodeBondingDegraded and kept postgres-0 at 100% availability.",
          });
          // Shorten leaf-c1 reload to normal 3 min now that cable is healthy.
          if (this.changeWindow[0]) {
            this.changeWindow[0].reloadSeconds = this.timings.leafReloadSeconds;
          }
          return true;
        }
        if (optId === "cordon-drain") {
          this.scenario2Worker4Drained = true;
          this.cordonNode("worker-4", now, evs);
          this.logCommand(formatCordonCommand("worker-4"));
          this.logOutput([formatCordonedLine("worker-4")]);
          this.logCommand(formatDrainCommand("worker-4"));
          // Show verbatim PDB retry for postgres-0, then planned restart move.
          this.logOutput(
            [
              formatDrainPdbRetryLine("postgres-0", "shop"),
              "# Planned maintenance: temporarily relaxing postgres PDB minAvailable to 0 for a brief controlled restart",
            ],
            "warning",
          );
          const skipDs = new Set<Id>(
            this.cluster.workloads.filter((w) => w.controller === "DaemonSet").map((w) => w.id),
          );
          const res = evictDrainablePods("worker-4", now, this.cluster, DEFAULT_POD_TIMING, evs, {
            skipWorkloadIds: skipDs,
            disableEviction: true,
          });
          const lines: string[] = [];
          for (const pid of res.evictedPodIds) {
            const p = this.cluster.pods.find((x) => x.id === pid);
            lines.push(formatEvictingPodLine(p ? namespaceForWorkload(p.workloadId) : "shop", pid));
            lines.push(formatPodEvictedLine(pid));
          }
          lines.push(formatNodeDrainedLine("worker-4"));
          this.logOutput(lines);
          this.decisionLog.push({
            title: "Cordoned and drained worker-4 before leaf-c1",
            body: "Proactive drain prevented an unplanned 14-minute outage and kept worker-4 from firing KubeNodeNotReady while cordoned.",
          });
          if (this.changeWindow[0]) {
            this.changeWindow[0].reloadSeconds = this.timings.leafReloadSeconds;
          }
          return true;
        }

        // Mistake: approve anyway -> full 14-minute outage plays out!
        this.recordMistake(
          "s2-before-leaf-c1",
          "Approved leaf-c1 while NodeBondingDegraded was active on worker-4 (ens1f1 down).",
        );
        this.decisionLog.push({
          title: "Approved leaf-c1 with degraded bond on worker-4",
          body: "worker-4 lost its only remaining link when leaf-c1 reloaded, taking postgres-0 down until leaf-c1 returned.",
        });
        return true;
      },
      at,
      events,
    );
  }

  private openForceDeletePostgresDecision(decisionId: Id, at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: decisionId,
        prompt:
          "postgres-0 (StatefulSet) has been stuck in Terminating on unreachable worker-4 while Deployment pods already rescheduled. Force-delete postgres-0?",
        options: [
          {
            id: "wait-for-node",
            label: "No — wait for worker-4 / leaf-c1 to recover (preserve StatefulSet at-most-one)",
            detail: "Old postgres-0 may still be running on worker-4",
          },
          {
            id: "force-delete",
            label: formatForceDeletePodCommand("postgres-0"),
            detail: "Force-remove the Terminating pod object immediately",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "force-delete") {
          this.recordMistake(
            decisionId,
            "Force-deleted StatefulSet pod postgres-0 while worker-4 was only network-partitioned (violates at-most-one semantics).",
          );
          this.logCommand(formatForceDeletePodCommand("postgres-0"));
          this.logOutput(formatForceDeletePodOutput("postgres-0", "shop"), "error");
          this.setCaption(NETWORK_CAPTIONS.worker4ForceDeleteTrap(), now, evs);
          this.decisionLog.push({
            title: "Force-deleted postgres-0 on a partitioned node (trap)",
            body: "Kubernetes docs warn that force-deleting a StatefulSet pod on a partitioned node can run two copies at once against the same data.",
          });
          return true;
        }
        this.decisionLog.push({
          title: "Refused to force-delete postgres-0",
          body: "Waiting for network recovery preserved StatefulSet at-most-one guarantees; once leaf-c1 returns, kubelet cleanly terminates the old pod and StatefulSet recreates postgres-0.",
        });
        return true;
      },
      at,
      events,
    );
  }

  private openScenario3PlanDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s3-plan-review",
        prompt:
          "Change plan check: leaf-b1 and leaf-b2 (both switches in Rack B) are scheduled in the SAME slot. How do you respond?",
        options: [
          {
            id: "split-slot",
            label: "Reject the same-slot plan — split into leaf-b1 first, verify Rack B bonds, then leaf-b2",
            detail: "Zero downtime; bonds keep Rack B online across each switch",
          },
          {
            id: "drain-rack-b",
            label: "Keep the same slot, but cordon and drain all 3 Rack B workers first",
            detail: "Avoids a surprise outage, though Rack C lacks capacity for every pod",
          },
          {
            id: "approve-same-slot",
            label: "Approve leaf-b1 + leaf-b2 together as written",
            detail: "Isolates all of Rack B simultaneously",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "split-slot") {
          this.changeWindow = [
            this.makeStep("cw-0", "leaf-b1", ["leaf-b1"], "Rack B", {
              installSeconds: 45,
              reloadSeconds: this.timings.leafReloadSeconds,
            }),
            this.makeStep("cw-1", "leaf-b2", ["leaf-b2"], "Rack B", {
              installSeconds: 45,
              reloadSeconds: this.timings.leafReloadSeconds,
            }),
          ];
          this.logStory("[Change plan] Updated: split Rack B into sequential leaf-b1 → leaf-b2 slots.");
          this.decisionLog.push({
            title: "Caught same-slot leaf-b1 + leaf-b2 mistake",
            body: "Splitting paired top-of-rack switches into separate slots kept all 3 Rack B workers and the Ingress VIP online with zero evictions.",
          });
          return true;
        }
        if (optId === "drain-rack-b") {
          const skipDs = new Set<Id>(
            this.cluster.workloads.filter((w) => w.controller === "DaemonSet").map((w) => w.id),
          );
          for (const wId of ["worker-0", "worker-1", "worker-2"]) {
            this.cordonNode(wId, now, evs);
            evictDrainablePods(wId, now, this.cluster, DEFAULT_POD_TIMING, evs, {
              skipWorkloadIds: skipDs,
              disableEviction: true,
            });
          }
          this.logStory(
            "[Change plan] Cordoned and drained Rack B (worker-0..2) before the same-slot reload; some pods wait in Pending due to Rack C capacity.",
            "warning",
          );
          this.decisionLog.push({
            title: "Drained Rack B ahead of same-slot reload",
            body: "Better than an unplanned rack outage, though splitting leaf-b1 and leaf-b2 avoids the 3-node capacity shortfall altogether.",
          });
          return true;
        }

        this.recordMistake(
          "s3-plan-review",
          "Approved upgrading leaf-b1 and leaf-b2 in the same slot, cutting off all 3 Rack B workers at once.",
        );
        this.decisionLog.push({
          title: "Approved same-slot leaf-b1 + leaf-b2",
          body: "Losing both top-of-rack switches isolated Rack B, triggered Ingress VIP failover, rate-limited NoExecute taints, and left replacement pods Pending on Rack C.",
        });
        return true;
      },
      at,
      events,
    );
  }

  private openSpineDrainTrapDecision(decisionId: Id, at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: decisionId,
        prompt:
          "All 6 workers are NotReady (6/9 = 67% ≥ 55% → PartialDisruption) and Kubernetes is NOT evicting or rescheduling any pods. Should you manually run oc adm drain on the workers?",
        options: [
          {
            id: "wait-brake",
            label: "No — leave the PartialDisruption brake alone and wait for the spines to return",
            detail: "Kubernetes paused evictions on purpose because it suspects a network partition",
          },
          {
            id: "manual-drain",
            label: "Yes — manually run oc adm drain on the NotReady workers",
            detail: "Force pods to start rescheduling",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "manual-drain") {
          this.recordMistake(
            decisionId,
            "Attempted manual drain during PartialDisruption spine outage: pods stay Terminating on unreachable nodes and replacements go Pending.",
          );
          this.logCommand(formatDrainCommand("worker-0"));
          this.logOutput(
            [
              formatCordonedLine("worker-0"),
              "# drain hangs waiting: evicted pods stay Terminating because unreachable kubelets cannot confirm termination, and replacements go Pending because every worker carries unreachable:NoSchedule",
            ],
            "error",
          );
          this.cordonNode("worker-0", now, evs);
          // Mark worker-0's Deployment pods terminating (staying on unreachable node) & spawn Pending replacements!
          for (const pod of [...this.cluster.pods]) {
            if (pod.nodeId === "worker-0" && pod.phase === "running") {
              const w = this.cluster.workloads.find((x) => x.id === pod.workloadId);
              if (w?.controller === "Deployment") {
                pod.phase = "terminating";
                pod.remainingSeconds = DEFAULT_POD_TIMING.terminatingSeconds;
                this.spawnDeploymentReplacement(w, now, evs);
              }
            }
          }
          this.setCaption(NETWORK_CAPTIONS.spinesDrainTrap(), now, evs);
          this.decisionLog.push({
            title: "Drained NotReady workers during PartialDisruption (trap)",
            body: "When every worker is unreachable, manual drain only leaves pods stuck Terminating and replacements Pending.",
          });
          return true;
        }
        this.decisionLog.push({
          title: "Respected Kubernetes PartialDisruption brake",
          body: "Waiting for the spines to finish reloading avoided pod churn and allowed clean instant recovery.",
        });
        return true;
      },
      at,
      events,
    );
  }

  private openScenario5Decision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s5-cp-dark",
        prompt:
          "Rack A is dark: etcd has lost quorum, etcdInsufficientMembers is firing (3m), and oc get nodes returns 'Unable to connect to the server:'. What do you do?",
        options: [
          {
            id: "restore-network",
            label: "Have the network team abort leaf-a2's upgrade and bring leaf-a2 back online — wait for the network",
            detail: "etcd data on disk is healthy; only the network between Rack A switches is down",
          },
          {
            id: "etcd-restore",
            label: "Start an etcd restore from backup (cluster-restore.sh)",
            detail: "Attempt disaster recovery procedure on cp-0",
          },
          {
            id: "reboot-cps",
            label: "Power-cycle cp-0, cp-1, and cp-2 over out-of-band BMC",
            detail: "Reboot all three control-plane servers",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "etcd-restore") {
          this.recordMistake(
            "s5-cp-dark",
            "Started an etcd backup restore during a switch outage — etcd data on disk was intact; the network needed to be restored.",
          );
          this.logStory(
            "[Change plan] Mistake: etcd data on cp-0..2 is intact — restoring from backup risks data loss and cannot fix disconnected switches!",
            "error",
          );
          this.decisionLog.push({
            title: "Attempted etcd restore during network outage (trap)",
            body: "Never run cluster-restore.sh when control-plane nodes are merely network-isolated; fix Rack A's switch connectivity first.",
          });
        } else if (optId === "reboot-cps") {
          this.recordMistake(
            "s5-cp-dark",
            "Rebooted control-plane servers over BMC during a switch outage, adding a long bare-metal reboot/POST delay without fixing Rack A's network.",
          );
          this.logStory(
            "[Change plan] Mistake: rebooting cp-0..2 does not restore leaf-a1/leaf-a2 and delays recovery.",
            "error",
          );
          this.decisionLog.push({
            title: "Rebooted control-plane nodes during switch outage (trap)",
            body: "The servers were healthy; restoring leaf-a2 reconnects etcd quorum immediately.",
          });
        } else {
          this.decisionLog.push({
            title: "Restored leaf-a2 instead of touching etcd or rebooting servers",
            body: "Aborting leaf-a2's reload reconnected cp-0..2 so etcd regained quorum cleanly without data loss.",
          });
        }
        // Network team aborts leaf-a2 upgrade and brings it back online quickly.
        const step = this.changeWindow[this.currentStepIndex];
        if (step) {
          step.reloadSeconds = Math.min(step.reloadSeconds, step.elapsed + 15);
        }
        this.logStory("[Change plan] Network team aborting leaf-a2 reload to restore Rack A connectivity...");
        return true;
      },
      at,
      events,
    );
  }

  private openScenario8PrecheckDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s8-precheck",
        prompt:
          "Before starting tonight's window, a teammate says: \"Set workerLatencyProfile straight to LowUpdateSlowReaction so nodes ride out reloads.\" What do you say?",
        options: [
          {
            id: "keep-default",
            label: "Keep Default — fix cables and upgrade one switch at a time (and you cannot jump Default → Low anyway)",
            detail: "Latency profiles don't fix dead cables; extreme transitions are prohibited",
          },
          {
            id: "jump-low",
            label: `${EDIT_NODES_CONFIG_CMD}  # set workerLatencyProfile: LowUpdateSlowReaction`,
            detail: "Jump straight to LowUpdateSlowReaction before the window",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "jump-low") {
          const check = validateProfileTransition("Default", "LowUpdateSlowReaction");
          this.recordMistake(
            "s8-precheck",
            "Tried to jump directly from Default to LowUpdateSlowReaction (rejected with ProfileUpdateProhibited).",
          );
          this.logCommand(EDIT_NODES_CONFIG_CMD);
          this.logOutput([check.message ?? ""], "error");
          this.decisionLog.push({
            title: "Attempted Default → LowUpdateSlowReaction jump (trap)",
            body: check.message ?? "",
          });
        } else {
          this.decisionLog.push({
            title: "Kept workerLatencyProfile: Default",
            body: "Worker latency profiles are for high-latency links, not dead cables, and Default → LowUpdateSlowReaction is rejected with ProfileUpdateProhibited.",
          });
        }
        return true;
      },
      at,
      events,
    );
  }

  private openScenario8RackBPlanDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s8-rack-b-plan",
        prompt:
          "Next in the window: Rack B lists `leaf-b1 + leaf-b2 (same slot)`. Approve or split?",
        options: [
          {
            id: "split-rack-b",
            label: "Split into leaf-b1 first, wait for Rack B bonds to recover, then leaf-b2",
            detail: "Keeps Rack B and Ingress VIP up",
          },
          {
            id: "approve-both",
            label: "Approve leaf-b1 + leaf-b2 together",
            detail: "Isolates Rack B",
          },
        ],
      },
      (optId) => {
        if (optId === "split-rack-b") {
          const before = this.changeWindow.slice(0, this.currentStepIndex);
          const after = this.changeWindow.slice(this.currentStepIndex + 1);
          this.changeWindow = [
            ...before,
            this.makeStep("cw-2a", "leaf-b1", ["leaf-b1"], "Rack B", {
              installSeconds: 30,
              reloadSeconds: 90,
              hook: "s8-after-leaf-b1",
            }),
            this.makeStep("cw-2b", "leaf-b2", ["leaf-b2"], "Rack B", {
              installSeconds: 30,
              reloadSeconds: 90,
              hook: "s8-before-leaf-b2",
            }),
            ...after,
          ];
          this.logStory("[Change plan] Split Rack B into leaf-b1 → leaf-b2.");
          this.decisionLog.push({
            title: "Split Rack B same-slot plan",
            body: "Avoided taking all 3 Rack B workers offline at once.",
          });
        } else {
          this.recordMistake(
            "s8-rack-b-plan",
            "Approved same-slot leaf-b1 + leaf-b2 in Scenario 8, isolating Rack B.",
          );
          this.decisionLog.push({
            title: "Approved same-slot Rack B switches (trap)",
            body: "Rack B lost all network, moved Ingress VIP, and created Pending pods.",
          });
        }
        return true;
      },
      at,
      events,
    );
  }

  private openScenario8FlapDecision(at: number, events: SimEvent[]): void {
    this.setCaption(NETWORK_CAPTIONS.flappingOpticAlert(), at, events);
    this.openDecision(
      {
        id: "s8-flapping-optic",
        prompt:
          "NodeNetworkInterfaceFlapping fired for ens1f0 on worker-2 (after leaf-b1 returned). bond0 is safely carrying traffic on ens1f1. Network team asks: \"OK to start leaf-b2?\"",
        options: [
          {
            id: "hold-replace-optic",
            label: "Hold leaf-b2 until the bad optic on worker-2 ens1f0 is replaced and link stops flapping",
            detail: "Prevents dropping worker-2 onto a flapping cable",
          },
          {
            id: "approve-leaf-b2",
            label: "Approve leaf-b2 anyway — worker-2 is still Ready",
            detail: "Reloads leaf-b2 while worker-2's ens1f0 is flapping",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "hold-replace-optic") {
          this.stopFlappingLink("worker-2-ens1f0--leaf-b1", now, evs);
          this.logStory(
            "[Change plan] Held leaf-b2 while the bad optic on worker-2 ens1f0 was replaced (~10 min example). Link is now stable.",
          );
          this.decisionLog.push({
            title: "Held leaf-b2 for flapping optic on worker-2",
            body: "Replacing the flapping ens1f0 optic before reloading leaf-b2 prevented worker-2 from losing stable connectivity.",
          });
        } else {
          this.recordMistake(
            "s8-flapping-optic",
            "Approved leaf-b2 while NodeNetworkInterfaceFlapping was active on worker-2 ens1f0.",
          );
          this.logStory(
            "[Change plan] leaf-b2 started while worker-2 ens1f0 was flapping — worker-2 suffered repeated packet drops!",
            "error",
          );
          this.stopFlappingLink("worker-2-ens1f0--leaf-b1", now, evs);
          this.decisionLog.push({
            title: "Approved leaf-b2 with flapping ens1f0 on worker-2 (trap)",
            body: "Always hold the paired switch when NodeNetworkInterfaceFlapping fires on the other bond member.",
          });
        }
        return true;
      },
      at,
      events,
    );
  }

  private openScenario8LeafC1Decision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s8-leaf-c1",
        prompt:
          "Next is leaf-c1 in Rack C. NodeBondingDegraded is still firing for worker-4 (ens1f1 down, postgres-0 running on worker-4). What do you do?",
        options: [
          {
            id: "fix-cable",
            label: "Hold leaf-c1 and replace worker-4's dead ens1f1 cable first",
            detail: "Restores full redundancy; zero outage",
          },
          {
            id: "drain-worker-4",
            label: "Cordon and drain worker-4 before leaf-c1 reloads",
            detail: "Planned maintenance move off worker-4",
          },
          {
            id: "approve-leaf-c1",
            label: "Approve leaf-c1 now",
            detail: "Takes worker-4 and postgres-0 offline",
          },
        ],
      },
      (optId, now, evs) => {
        if (optId === "fix-cable") {
          this.scenario2CableFixed = true;
          this.downLinkIds.delete("worker-4-ens1f1--leaf-c2");
          this.recomputeNetwork(now, evs, false);
          const step = this.changeWindow[this.currentStepIndex];
          if (step) step.reloadSeconds = 90;
          this.logStory("[Change plan] worker-4 ens1f1 cable replaced; NodeBondingDegraded cleared.");
          this.decisionLog.push({
            title: "Repaired worker-4 ens1f1 before leaf-c1",
            body: "Protected postgres-0 and kept Rack C at 100% availability.",
          });
        } else if (optId === "drain-worker-4") {
          this.scenario2Worker4Drained = true;
          this.cordonNode("worker-4", now, evs);
          const skipDs = new Set<Id>(
            this.cluster.workloads.filter((w) => w.controller === "DaemonSet").map((w) => w.id),
          );
          evictDrainablePods("worker-4", now, this.cluster, DEFAULT_POD_TIMING, evs, {
            skipWorkloadIds: skipDs,
            disableEviction: true,
          });
          const step = this.changeWindow[this.currentStepIndex];
          if (step) step.reloadSeconds = 90;
          this.logStory("[Change plan] Cordoned and drained worker-4 cleanly before leaf-c1.");
          this.decisionLog.push({
            title: "Drained worker-4 before leaf-c1",
            body: "Avoided an unplanned outage during leaf-c1's reload.",
          });
        } else {
          this.recordMistake(
            "s8-leaf-c1",
            "Approved leaf-c1 with NodeBondingDegraded firing on worker-4.",
          );
          this.decisionLog.push({
            title: "Approved leaf-c1 with degraded bond (trap)",
            body: "worker-4 lost all network and postgres-0 went down until leaf-c1 returned.",
          });
        }
        return true;
      },
      at,
      events,
    );
  }

  private openScenario8SpinePlanDecision(at: number, events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s8-spines-plan",
        prompt:
          "Final slot lists `spine-1 + spine-2 (same slot)`. Approve or split the spines?",
        options: [
          {
            id: "split-spines",
            label: "Split into spine-1 first, then spine-2 one at a time",
            detail: "Zero inter-rack or external downtime",
          },
          {
            id: "approve-both-spines",
            label: "Reload spine-1 and spine-2 together",
            detail: "Cuts off racks from each other and triggers PartialDisruption",
          },
        ],
      },
      (optId) => {
        if (optId === "split-spines") {
          const before = this.changeWindow.slice(0, this.currentStepIndex);
          this.changeWindow = [
            ...before,
            this.makeStep("cw-5a", "spine-1", ["spine-1"], "Rack N", {
              installSeconds: 30,
              reloadSeconds: 90,
            }),
            this.makeStep("cw-5b", "spine-2", ["spine-2"], "Rack N", {
              installSeconds: 30,
              reloadSeconds: 90,
            }),
          ];
          this.logStory("[Change plan] Split spines into sequential spine-1 → spine-2.");
          this.decisionLog.push({
            title: "Split spine-1 and spine-2 into separate slots",
            body: "Kept inter-rack traffic and external edge-router connectivity up throughout the spine upgrades.",
          });
        } else {
          this.recordMistake(
            "s8-spines-plan",
            "Approved reloading both spines simultaneously instead of one at a time.",
          );
          this.decisionLog.push({
            title: "Approved simultaneous spine reload (trap)",
            body: "Cut off all workers from the control plane and edge routers, triggering PartialDisruption.",
          });
        }
        return true;
      },
      at,
      events,
    );
  }

  // -------------------------------------------------------------------------
  // Network, Bond, Flapping & VIP Helpers
  // -------------------------------------------------------------------------

  private startFlappingLink(linkId: Id, nodeId: Id, device: string, at: number): void {
    this.flappingSpecs.set(linkId, {
      linkId,
      nodeId,
      device,
      intervalSeconds: 20, // toggles every 20s -> > 2 transitions in 2 min within 60s
      accumulator: 0,
      currentlyDown: false,
      changeTimestamps: [],
    });
    // Trigger first drop immediately so flapping is visible right away.
    const spec = this.flappingSpecs.get(linkId)!;
    spec.currentlyDown = true;
    spec.changeTimestamps.push(at);
    this.downLinkIds.add(linkId);
  }

  private stopFlappingLink(linkId: Id, at: number, events: SimEvent[]): void {
    this.flappingSpecs.delete(linkId);
    this.downLinkIds.delete(linkId);
    this.recomputeNetwork(at, events, false);
  }

  private stepFlappingLinks(dt: number, at: number, _events: SimEvent[]): void {
    for (const spec of this.flappingSpecs.values()) {
      spec.accumulator += dt;
      if (spec.accumulator >= spec.intervalSeconds) {
        spec.accumulator -= spec.intervalSeconds;
        spec.currentlyDown = !spec.currentlyDown;
        spec.changeTimestamps.push(at);
        if (spec.currentlyDown) {
          this.downLinkIds.add(spec.linkId);
        } else {
          this.downLinkIds.delete(spec.linkId);
        }
      }
      // Trim history older than 2 minutes (120 s).
      spec.changeTimestamps = spec.changeTimestamps.filter((t) => at - t <= 120);
    }
  }

  private recomputeNetwork(at: number, events: SimEvent[], silent: boolean): void {
    const flappingLinkIds = new Set<Id>(this.flappingSpecs.keys());
    const result = evaluateNetwork({
      serverIds: this.cluster.nodes.map((n) => n.id),
      controlPlaneServerIds: CP_NODE_IDS,
      devices: this.devicesLayout,
      linkLayouts: this.linksLayout,
      deviceStates: this.deviceStates,
      prevState: this.networkState,
      downLinkIds: this.downLinkIds,
      flappingLinkIds,
      vips: this.vips,
    });

    this.networkState = result.state;
    this.reachability = result.reachability;

    if (silent) return;

    const activeSwitchId = this.changeWindow[this.currentStepIndex]?.label ?? "network";

    for (const lt of result.linkTransitions) {
      events.push({ type: "link-status", at, linkId: lt.linkId, status: lt.to });
      if (lt.serverId && lt.serverPort && lt.bond === "bond0") {
        if (lt.to === "down") {
          this.logKernel(formatKernelSlaveDown(lt.serverId, lt.serverPort), "warning");
        } else {
          this.logKernel(formatKernelSlaveUp(lt.serverId, lt.serverPort), "info");
        }
      }
    }

    for (const bt of result.bondTransitions) {
      if (bt.kind === "active-changed" && bt.nextActivePort) {
        this.logKernel(formatKernelNewActiveSlave(bt.serverId, bt.nextActivePort), "info");
        const list = this.switchFailovers.get(activeSwitchId) ?? [];
        const entry = `${bt.serverId}: ${bt.prevActivePort ?? "?"} → ${bt.nextActivePort}`;
        if (!list.includes(entry)) {
          list.push(entry);
          this.switchFailovers.set(activeSwitchId, list);
        }
      } else if (bt.kind === "lost-all-active") {
        this.logKernel(formatKernelNoActiveInterface(bt.serverId), "error");
        const tl = this.getOrCreateTimeline(bt.serverId);
        if (tl.cutOffAt === undefined) tl.cutOffAt = at;
      } else if (bt.kind === "active-restored") {
        this.logKernel(formatKernelActiveInterfaceUp(bt.serverId), "info");
      }
    }
  }

  private stepVips(dt: number, at: number, events: SimEvent[]): void {
    // 1. Ingress VIP: lives on a reachable worker running a non-unreachable router-default pod.
    const ingressVip = this.vips.find((v) => v.id === "ingress-vip");
    if (ingressVip) {
      const eligibleRouterNodes = this.getEligibleIngressVipNodes();
      const holderValid =
        ingressVip.holderNodeId !== undefined &&
        eligibleRouterNodes.includes(ingressVip.holderNodeId);

      if (!holderValid) {
        if (eligibleRouterNodes.length === 0) {
          // No eligible router node connected at all -> VIP goes offline (greyed out).
          if (ingressVip.holderNodeId !== undefined) {
            const fromNodeId = ingressVip.holderNodeId;
            ingressVip.holderNodeId = undefined;
            this.ingressVipFailoverPending = false;
            this.ingressVipFailoverElapsed = 0;
            this.syncVipsToNetworkState();
            events.push({ type: "vip-moved", at, vipId: "ingress-vip", fromNodeId, toNodeId: undefined });
          }
        } else {
          if (!this.ingressVipFailoverPending) {
            this.ingressVipFailoverPending = true;
            this.ingressVipFailoverElapsed = 0;
          }
          this.ingressVipFailoverElapsed += dt;
          if (this.ingressVipFailoverElapsed >= this.timings.vipFailoverSeconds - 1e-6) {
            const fromNodeId = ingressVip.holderNodeId;
            const toNodeId = eligibleRouterNodes[0]!;
            ingressVip.holderNodeId = toNodeId;
            this.ingressVipFailoverPending = false;
            this.ingressVipFailoverElapsed = 0;
            this.syncVipsToNetworkState();
            events.push({ type: "vip-moved", at, vipId: "ingress-vip", fromNodeId, toNodeId });
            this.logStory(
              `[keepalived] Ingress VIP moved ${fromNodeId ?? "offline"} → ${toNodeId} (about 3–4 s VRRP failover).`,
            );
          }
        }
      } else {
        this.ingressVipFailoverPending = false;
        this.ingressVipFailoverElapsed = 0;
      }
    }

    // 2. API VIP: lives only on control-plane nodes.
    // If all 3 CP nodes are isolated together in Rack A, API VIP stays on cp-0 inside the dark rack (facts §2).
    const apiVip = this.vips.find((v) => v.id === "api-vip");
    if (apiVip && this.reachability.controlPlaneQuorum) {
      const eligibleCps = CP_NODE_IDS.filter((id) =>
        this.reachability.quorumControlPlaneIds.has(id),
      );
      const holderValid =
        apiVip.holderNodeId !== undefined && eligibleCps.includes(apiVip.holderNodeId);
      if (!holderValid && eligibleCps.length > 0) {
        if (!this.apiVipFailoverPending) {
          this.apiVipFailoverPending = true;
          this.apiVipFailoverElapsed = 0;
        }
        this.apiVipFailoverElapsed += dt;
        if (this.apiVipFailoverElapsed >= this.timings.vipFailoverSeconds - 1e-6) {
          const fromNodeId = apiVip.holderNodeId;
          const toNodeId = eligibleCps[0]!;
          apiVip.holderNodeId = toNodeId;
          this.apiVipFailoverPending = false;
          this.apiVipFailoverElapsed = 0;
          this.syncVipsToNetworkState();
          events.push({ type: "vip-moved", at, vipId: "api-vip", fromNodeId, toNodeId });
          this.logStory(`[keepalived] API VIP moved ${fromNodeId ?? "none"} → ${toNodeId}.`);
        }
      } else {
        this.apiVipFailoverPending = false;
        this.apiVipFailoverElapsed = 0;
      }
    }
  }

  private getEligibleIngressVipNodes(): Id[] {
    const eligible: Id[] = [];
    for (const pod of this.cluster.pods) {
      if (pod.workloadId !== "router-default" || pod.phase !== "running" || !pod.nodeId) continue;
      const sr = this.reachability.byServerId[pod.nodeId];
      if (!sr) continue;
      // Node needs local link and external reachability (path to router) to answer Ingress VIP.
      if (sr.hasLocalLink && sr.reachesExternal) {
        if (!eligible.includes(pod.nodeId)) {
          eligible.push(pod.nodeId);
        }
      }
    }
    return eligible;
  }

  private syncVipsToNetworkState(): void {
    this.networkState.vips = this.vips.map((v) => ({ ...v }));
  }

  // -------------------------------------------------------------------------
  // Lifecycle Controller Event Handling & Pod Reconciliation
  // -------------------------------------------------------------------------

  private handleLifecycleEvents(
    lifecycleEvents: ReturnType<KubernetesNodeLifecycleController["step"]>,
    at: number,
    events: SimEvent[],
  ): void {
    for (const ev of lifecycleEvents) {
      switch (ev.type) {
        case "node-not-ready": {
          const node = this.cluster.nodes.find((n) => n.id === ev.nodeId);
          if (node) {
            const prev = setNodeLifecycleState(this.cluster, node, "not-ready");
            // Keep schedulable tied strictly to cordon state (Spec.Unschedulable) so UI/scene show
            // `NotReady` (not `NotReady,SchedulingDisabled`) on uncordoned unreachable nodes.
            node.schedulable = !this.cordonedNodeIds.has(ev.nodeId) && node.role !== "control-plane";
            node.readyCondition = "Unknown";
            node.unreachable = true;
            events.push({
              type: "node-lifecycle",
              at,
              nodeId: ev.nodeId,
              from: prev,
              to: "not-ready",
            });
          }
          // Mark pods on this node unreachable (Ready=False; stay Running until taint deletion).
          for (const pod of this.cluster.pods) {
            if (pod.nodeId === ev.nodeId) {
              pod.unreachable = true;
            }
          }
          this.logEvent(`NodeNotReady: ${ev.eventText}`, "warning");
          const tl = this.getOrCreateTimeline(ev.nodeId);
          if (tl.notReadyAt === undefined) tl.notReadyAt = at;

          if (this.scenarioId === "degraded-bond" && ev.nodeId === "worker-4") {
            this.setCaption(NETWORK_CAPTIONS.worker4NotReady(), at, events);
          }
          break;
        }
        case "node-ready": {
          const node = this.cluster.nodes.find((n) => n.id === ev.nodeId);
          if (node) {
            const targetLifecycle = this.cordonedNodeIds.has(ev.nodeId) ? "cordoned" : "ready";
            const prev = setNodeLifecycleState(this.cluster, node, targetLifecycle);
            node.readyCondition = "True";
            node.unreachable = false;
            events.push({
              type: "node-lifecycle",
              at,
              nodeId: ev.nodeId,
              from: prev,
              to: targetLifecycle,
            });
          }
          for (const pod of this.cluster.pods) {
            if (pod.nodeId === ev.nodeId) {
              pod.unreachable = false;
            }
          }
          this.logEvent(`NodeReady: ${ev.eventText}`, "info");
          const tl = this.getOrCreateTimeline(ev.nodeId);
          tl.recoveredAt = at;
          break;
        }
        case "taint-added": {
          const tl = this.getOrCreateTimeline(ev.nodeId);
          if (ev.taint === TAINT_UNREACHABLE_NO_SCHEDULE && tl.noScheduleAt === undefined) {
            tl.noScheduleAt = at;
          }
          if (ev.taint === TAINT_UNREACHABLE_NO_EXECUTE && tl.noExecuteAt === undefined) {
            tl.noExecuteAt = at;
          }
          this.logEvent(`[Node lifecycle] ${ev.nodeName} tainted ${ev.taint}`, "warning");
          break;
        }
        case "taint-removed": {
          this.logEvent(`[Node lifecycle] ${ev.nodeName} taint removed: ${ev.taint}`, "info");
          break;
        }
        case "zone-mode-changed": {
          const level = ev.to === "Normal" ? "info" : "warning";
          this.logEvent(
            `[Zone mode] ${ev.from} → ${ev.to} (eviction rate ${ev.evictionRate}/s)`,
            level,
          );
          break;
        }
        case "master-disruption-mode": {
          this.logEvent(ev.logText, ev.entered ? "warning" : "info");
          break;
        }
        case "pod-taint-deleted": {
          const pod = this.cluster.pods.find((p) => p.id === ev.podId);
          if (!pod || pod.phase === "terminating") break;

          // Taint-based deletion: normal delete, PDBs are NOT consulted!
          pod.phase = "terminating";
          pod.unreachable = true;
          pod.remainingSeconds = DEFAULT_POD_TIMING.terminatingSeconds;
          events.push({ type: "pod-evicted", at, podId: pod.id, fromNodeId: ev.nodeId });
          this.logEvent(`TaintManagerEviction: ${ev.eventText}`, "warning");

          const tl = this.getOrCreateTimeline(ev.nodeId);
          if (tl.taintDeletionsAt === undefined) tl.taintDeletionsAt = at;

          const workload = this.cluster.workloads.find((w) => w.id === ev.workloadId);
          if (workload?.controller === "Deployment") {
            // Deployment / ReplicaSet creates a replacement right away!
            this.spawnDeploymentReplacement(workload, at, events);
          }
          // StatefulSet waits until graceful deletion completes when the node returns!

          if (this.scenarioId === "degraded-bond" && ev.nodeId === "worker-4") {
            this.setCaption(NETWORK_CAPTIONS.worker4TaintDeletions(), at, events);
          } else if (
            this.scenarioId === "same-rack-leaves" &&
            this.cluster.pods.some((p) => p.phase === "pending")
          ) {
            this.setCaption(NETWORK_CAPTIONS.rackBRateLimitedAndPending(), at, events);
          }
          break;
        }
      }
    }
  }

  private spawnDeploymentReplacement(
    workload: WorkloadState,
    at: number,
    events: SimEvent[],
  ): void {
    const newPodId = `${workload.id}-${this.nextPodSuffix++}`;
    // Only schedule on Ready, schedulable, untainted, reachable workers.
    const excluded = new Set<Id>();
    for (const node of this.cluster.nodes) {
      const taints = this.lifecycleCtrl.getNodeTaints(node.id);
      if (
        taints.includes(TAINT_UNREACHABLE_NO_SCHEDULE) ||
        taints.includes(TAINT_UNREACHABLE_NO_EXECUTE) ||
        node.unreachable ||
        this.cordonedNodeIds.has(node.id)
      ) {
        excluded.add(node.id);
      }
    }

    const target = selectBestNode(workload, this.cluster, this.rng, {
      excludeNodeIds: excluded,
    });

    if (target) {
      this.cluster.pods.push({
        id: newPodId,
        workloadId: workload.id,
        nodeId: target.id,
        phase: "starting",
        remainingSeconds: DEFAULT_POD_TIMING.startingSeconds,
        unreachable: false,
      });
      this.lifecycleCtrl.registerPod(newPodId);
      recomputeNodeAllocations(this.cluster);
      events.push({ type: "pod-scheduled", at, podId: newPodId, toNodeId: target.id });
    } else {
      const allWorkersTainted = WORKER_NODE_IDS.every((id) => excluded.has(id));
      this.cluster.pods.push({
        id: newPodId,
        workloadId: workload.id,
        nodeId: null,
        phase: "pending",
        reason: allWorkersTainted
          ? "untolerated taint: node.kubernetes.io/unreachable"
          : "Insufficient cpu",
        remainingSeconds: 0,
        unreachable: false,
      });
      this.lifecycleCtrl.registerPod(newPodId);
      events.push({ type: "pod-pending", at, podId: newPodId });
    }
  }

  private stepClusterPods(
    dt: number,
    at: number,
    events: SimEvent[],
    reachByNode: ReadonlyMap<Id, boolean>,
    workloadsById: ReadonlyMap<Id, WorkloadState>,
  ): void {
    // 1. Update pod.unreachable flag from network reachability.
    for (const pod of this.cluster.pods) {
      if (pod.nodeId === null) {
        pod.unreachable = false;
      } else {
        const sr = this.reachability.byServerId[pod.nodeId];
        // A pod is unreachable if its node has no local link or cannot reach control plane while CP has quorum.
        pod.unreachable =
          !(sr?.hasLocalLink ?? true) ||
          (this.reachability.controlPlaneQuorum && !(reachByNode.get(pod.nodeId) ?? true));
      }
    }

    // 2. Terminating pods: ONLY finish terminating if their node is REACHABLE (and CP has quorum)!
    //    Unreachable Terminating pods STAY on their node until the node returns!
    const finishedPodIds = new Set<Id>();
    const finishedStatefulSets = new Set<Id>();
    const finishedDrainedDeploymentPods: WorkloadState[] = [];

    for (const pod of this.cluster.pods) {
      if (pod.phase !== "terminating") continue;
      if (!this.reachability.controlPlaneQuorum) continue;
      if (pod.nodeId !== null && !(reachByNode.get(pod.nodeId) ?? false)) {
        // Node still unreachable — pod stays Terminating!
        continue;
      }

      pod.remainingSeconds -= dt;
      if (pod.remainingSeconds <= 0) {
        finishedPodIds.add(pod.id);
        const w = workloadsById.get(pod.workloadId);
        if (w?.controller === "StatefulSet") {
          finishedStatefulSets.add(w.id);
        } else if (w?.controller === "Deployment") {
          // If this was a manual drain eviction (no replacement spawned yet), spawn replacement if under replicas.
          finishedDrainedDeploymentPods.push(w);
        }
      }
    }

    if (finishedPodIds.size > 0) {
      this.cluster.pods = this.cluster.pods.filter((p) => !finishedPodIds.has(p.id));
      for (const pid of finishedPodIds) {
        this.lifecycleCtrl.unregisterPod(pid);
      }
      recomputeNodeAllocations(this.cluster);

      // Recreate StatefulSet pods now that their Terminating pod is confirmed gone!
      for (const wId of finishedStatefulSets) {
        const w = workloadsById.get(wId);
        if (!w) continue;
        const currentCount = this.cluster.pods.filter((p) => p.workloadId === wId).length;
        for (let i = currentCount; i < w.replicas; i++) {
          const ordinalId = `${w.id}-${i}`;
          const podId = this.cluster.pods.some((p) => p.id === ordinalId)
            ? `${w.id}-${this.nextPodSuffix++}`
            : ordinalId;
          const excluded = new Set<Id>(this.cordonedNodeIds);
          for (const n of this.cluster.nodes) {
            if (n.unreachable || this.lifecycleCtrl.getNodeTaints(n.id).length > 0) {
              excluded.add(n.id);
            }
          }
          const target = selectBestNode(w, this.cluster, this.rng, { excludeNodeIds: excluded });
          if (target) {
            this.cluster.pods.push({
              id: podId,
              workloadId: w.id,
              nodeId: target.id,
              phase: "starting",
              remainingSeconds: DEFAULT_POD_TIMING.startingSeconds,
              unreachable: false,
            });
            this.lifecycleCtrl.registerPod(podId);
            recomputeNodeAllocations(this.cluster);
            events.push({ type: "pod-scheduled", at, podId, toNodeId: target.id });
          } else {
            this.cluster.pods.push({
              id: podId,
              workloadId: w.id,
              nodeId: null,
              phase: "pending",
              reason: "Insufficient cpu",
              remainingSeconds: 0,
              unreachable: false,
            });
            this.lifecycleCtrl.registerPod(podId);
            events.push({ type: "pod-pending", at, podId });
          }
        }
      }

      // Ensure drained Deployment workloads maintain their desired replica count.
      const checkedWorkloads = new Set<Id>();
      for (const w of finishedDrainedDeploymentPods) {
        if (checkedWorkloads.has(w.id)) continue;
        checkedWorkloads.add(w.id);
        const nonTerminating = this.cluster.pods.filter(
          (p) => p.workloadId === w.id && p.phase !== "terminating",
        ).length;
        for (let i = nonTerminating; i < w.replicas; i++) {
          this.spawnDeploymentReplacement(w, at, events);
        }
      }
    }

    // 3. Advance starting pods -> running (on reachable nodes) and schedule Pending pods if CP has quorum.
    if (this.reachability.controlPlaneQuorum) {
      for (const pod of this.cluster.pods) {
        if (pod.phase !== "starting") continue;
        if (pod.nodeId && !(reachByNode.get(pod.nodeId) ?? true)) continue;
        pod.remainingSeconds -= dt;
        if (pod.remainingSeconds <= 0) {
          pod.phase = "running";
          pod.remainingSeconds = 0;
          pod.reason = undefined;
        }
      }

      // Try scheduling Pending pods onto Ready, schedulable, untainted workers.
      const excluded = new Set<Id>(this.cordonedNodeIds);
      for (const n of this.cluster.nodes) {
        if (n.unreachable || this.lifecycleCtrl.getNodeTaints(n.id).length > 0) {
          excluded.add(n.id);
        }
      }
      for (const pod of this.cluster.pods) {
        if (pod.phase !== "pending") continue;
        const w = workloadsById.get(pod.workloadId);
        if (!w) continue;
        const target = selectBestNode(w, this.cluster, this.rng, { excludeNodeIds: excluded });
        if (target) {
          pod.nodeId = target.id;
          pod.phase = "starting";
          pod.reason = undefined;
          pod.remainingSeconds = DEFAULT_POD_TIMING.startingSeconds;
          recomputeNodeAllocations(this.cluster);
          events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: target.id });
        }
      }
    }

    // Keep unused import check satisfied if stepPods is referenced elsewhere or remove if unused.
    void stepPods;
  }

  private recomputeNetworkAvailability(): void {
    // External availability for apps requires at least one running router-default pod
    // on a worker with an external data-plane path to an up edge router.
    const anyExternalRouterUp = this.cluster.pods.some(
      (p) =>
        p.workloadId === "router-default" &&
        p.phase === "running" &&
        !p.unreachable &&
        p.nodeId !== null &&
        canServerReachExternal(this.reachability, p.nodeId),
    );

    const availByWorkload = new Map<Id, number>();
    for (const pod of this.cluster.pods) {
      if (pod.phase !== "running" || pod.unreachable || pod.nodeId === null) continue;
      const nodeReachesExternal = canServerReachExternal(this.reachability, pod.nodeId);
      if (!nodeReachesExternal) continue;
      const w = this.cluster.workloads.find((x) => x.id === pod.workloadId);
      // App workloads require an externally reachable ingress router.
      if (w?.kind === "app" && !anyExternalRouterUp) continue;
      availByWorkload.set(pod.workloadId, (availByWorkload.get(pod.workloadId) ?? 0) + 1);
    }

    for (const w of this.cluster.workloads) {
      w.availableReplicas = availByWorkload.get(w.id) ?? 0;
    }
  }

  // -------------------------------------------------------------------------
  // Prometheus Alert Evaluation (Facts §5)
  // -------------------------------------------------------------------------

  private stepAlerts(dt: number, at: number, events: SimEvent[]): void {
    const bondsByNode = new Map<Id, BondState>();
    for (const b of this.networkState.bonds ?? []) {
      bondsByNode.set(b.serverId, b);
    }

    // Determine which nodes Prometheus (running on prometheus-k8s pods on Rack B & C workers) can scrape.
    const activePromNodes = this.cluster.pods
      .filter((p) => p.workloadId === "prometheus-k8s" && p.phase === "running" && p.nodeId !== null)
      .map((p) => p.nodeId!)
      .filter((nid) => this.reachability.byServerId[nid]?.hasLocalLink ?? false);

    const promCanScrapeNode = new Map<Id, boolean>();
    for (const node of this.cluster.nodes) {
      const canScrape = activePromNodes.some((promNodeId) =>
        this.reachability.byServerId[promNodeId]?.reachableServerIds.includes(node.id) ?? false,
      );
      promCanScrapeNode.set(node.id, canScrape);
    }

    // etcd metrics as seen by Prometheus on the workers:
    let etcdWithLeader = 0;
    let etcdDownCount = 0;
    const etcdNoLeaderInstances: string[] = [];
    for (const cpId of CP_NODE_IDS) {
      const scraped = promCanScrapeNode.get(cpId) ?? false;
      const inQuorum =
        this.reachability.controlPlaneQuorum && this.reachability.quorumControlPlaneIds.has(cpId);
      if (!scraped) {
        etcdDownCount++;
      } else if (inQuorum) {
        etcdWithLeader++;
      } else {
        etcdDownCount++;
        etcdNoLeaderInstances.push(cpId);
      }
    }

    // Flapping NIC samples (member NICs only: ens1f0 / ens1f1).
    const flappingSamples: FlappingNicSample[] = [];
    for (const spec of this.flappingSpecs.values()) {
      flappingSamples.push({
        nodeId: spec.nodeId,
        device: spec.device,
        changesInLast2Min: spec.changeTimestamps.length,
      });
    }

    this.alertEval.step(
      {
        dt,
        simSeconds: at,
        nodeRecords: this.lifecycleCtrl.getAllRecords(),
        bondsByNode,
        prometheusCanScrapeNode: promCanScrapeNode,
        etcdMembersWithLeaderSeenByPrometheus: etcdWithLeader,
        etcdNoLeaderInstancesSeenByPrometheus: etcdNoLeaderInstances,
        etcdDownCountSeenByPrometheus: etcdDownCount,
        flappingNics: flappingSamples,
      },
      events,
    );
  }

  // -------------------------------------------------------------------------
  // View Synchronization (NodeState, ClusterOperators, ChangeWindow, Datastore)
  // -------------------------------------------------------------------------

  private syncNodeViews(): void {
    const primaryZone = this.lifecycleCtrl.getPrimaryZoneSummary();
    const workloadsById = new Map<Id, WorkloadState>(this.cluster.workloads.map((w) => [w.id, w]));

    for (const node of this.cluster.nodes) {
      const rec = this.lifecycleCtrl.getRecord(node.id);
      if (!rec) continue;

      const sr = this.reachability.byServerId[node.id];
      const noNetwork = !(sr?.hasLocalLink ?? true) || (!rec.reachable && this.reachability.controlPlaneQuorum);
      node.readyCondition = rec.readyCondition;
      node.taints = this.lifecycleCtrl.getNodeTaints(node.id);
      node.unreachable = noNetwork || (this.scenarioId === "cp-rack-dark" && CP_NODE_IDS.includes(node.id) && !(sr?.hasLocalLink ?? true));

      if (node.lifecycle !== "updating" && node.lifecycle !== "draining") {
        if (rec.readyCondition !== "True") {
          node.lifecycle = "not-ready";
          node.schedulable = !rec.cordoned && node.role !== "control-plane";
          node.healthLed = "amber";
        } else if (rec.cordoned) {
          node.lifecycle = "cordoned";
          node.schedulable = false;
          node.healthLed = "amber";
        } else {
          node.lifecycle = "ready";
          node.schedulable = node.role !== "control-plane";
          node.healthLed = node.unreachable ? "amber" : "green";
        }
      }

      // Per-node countdown timer strip in NodeState.activity (coordinating with @scene & @ui).
      if (node.lifecycle === "updating") {
        node.activity = "applying workerLatencyProfile";
      } else if (!this.reachability.controlPlaneQuorum && CP_NODE_IDS.includes(node.id) && !(sr?.hasLocalLink ?? true)) {
        node.activity = "no network · API unreachable";
      } else if (node.unreachable || rec.readyCondition !== "True") {
        const notReadySec = this.lifecycleCtrl.getSecondsUntilNotReady(node.id, this.clock.now);
        if (notReadySec !== undefined) {
          node.activity = `NotReady in ${formatCountdown(notReadySec)}`;
        } else if (primaryZone.evictionsPaused) {
          const alertName = rec.cordoned ? "KubeNodeUnreachable" : "KubeNodeNotReady";
          const alertSec = this.alertEval.getSecondsUntilNodeAlert(node.id, rec.cordoned);
          node.activity =
            alertSec !== undefined && alertSec > 0
              ? `evictions paused · ${alertName} in ${formatMinSec(alertSec)}`
              : `evictions paused · ${alertName} firing`;
        } else {
          const queueSec = this.lifecycleCtrl.getSecondsUntilNoExecuteTaint(node.id);
          const delSec = this.lifecycleCtrl.getSecondsUntilPodDeletion(
            node.id,
            this.cluster.pods,
            workloadsById,
          );
          if (queueSec !== undefined && queueSec > 0) {
            node.activity = `NoExecute taint in ${formatCountdown(queueSec)}`;
          } else if (delSec !== undefined && delSec > 0) {
            node.activity = `pods deleted in ${formatMinSec(delSec)}`;
          } else {
            const alertName = rec.cordoned ? "KubeNodeUnreachable" : "KubeNodeNotReady";
            const alertSec = this.alertEval.getSecondsUntilNodeAlert(node.id, rec.cordoned);
            node.activity =
              alertSec !== undefined && alertSec > 0
                ? `${alertName} in ${formatMinSec(alertSec)}`
                : `${alertName} firing`;
          }
        }
      } else {
        delete node.activity;
      }
    }
  }

  private syncOperatorStates(): void {
    const primaryZone = this.lifecycleCtrl.getPrimaryZoneSummary();
    const kcm = this.operatorStates.get("kube-controller-manager");
    if (kcm) {
      if (this.lifecycleCtrl.isMasterDisruptionMode()) {
        kcm.message = "Zone mode: FullDisruption — evictions paused (master disruption mode)";
        kcm.degraded = false;
      } else if (primaryZone.mode === "PartialDisruption" && primaryZone.evictionsPaused) {
        kcm.message = "Zone mode: PartialDisruption — evictions paused";
        kcm.degraded = false;
      } else if (this.latencyProfileState === "rolling") {
        kcm.progressing = true;
        kcm.degraded = false;
        kcm.message = "WorkerLatencyProfileProgressing: one or more static pod revision(s) are updating latency profile";
      } else if (this.latencyProfileState === "rejected") {
        kcm.progressing = false;
        kcm.degraded = true;
        kcm.message = `ProfileUpdateProhibited: ${this.latencyRejectedMessage ?? ""}`;
      } else {
        kcm.progressing = false;
        kcm.degraded = false;
        kcm.message =
          this.activeProfile !== "Default"
            ? `workerLatencyProfile: ${this.activeProfile}`
            : undefined;
      }
    }

    const etcdOp = this.operatorStates.get("etcd");
    const apiOp = this.operatorStates.get("kube-apiserver");
    const hasQuorum = this.reachability.controlPlaneQuorum;
    if (etcdOp) {
      etcdOp.available = hasQuorum;
      etcdOp.degraded = !hasQuorum;
      etcdOp.message = hasQuorum ? undefined : "No etcd quorum: Rack A switches down";
    }
    if (apiOp) {
      apiOp.available = hasQuorum;
      apiOp.degraded = !hasQuorum;
      apiOp.message = hasQuorum ? undefined : "API unreachable — Rack A isolated";
    }
  }

  private buildChangeWindowComponents(): ComponentState[] {
    return this.changeWindow.map((step, idx) => {
      const isCurrent = idx === this.currentStepIndex && step.status !== "complete";
      const isDegraded =
        step.status === "failed" ||
        step.status === "held" ||
        step.note === "same slot" ||
        (step.deviceIds.includes("leaf-c1") &&
          this.downLinkIds.has("worker-4-ens1f1--leaf-c2") &&
          step.status !== "complete");
      const msg =
        step.status === "queued"
          ? step.note ?? "queued"
          : step.status === "installing"
            ? "installing new image"
            : step.status === "reloading"
              ? "reloading"
              : step.status === "recovering"
                ? "verifying bonds"
                : step.status;
      return {
        id: step.id,
        name: step.label,
        group: "change-window",
        version:
          step.status === "complete"
            ? NETWORK_MAINTENANCE_VERSIONS.switchToFirmware
            : NETWORK_MAINTENANCE_VERSIONS.switchFromFirmware,
        available: step.status === "complete",
        progressing: isCurrent && (step.status === "installing" || step.status === "reloading" || step.status === "recovering"),
        degraded: isDegraded,
        message: msg,
      };
    });
  }

  private buildDatastoreState(): DatastoreState {
    const hasQuorum = this.reachability.controlPlaneQuorum;
    const members = CP_NODE_IDS.map((cpId, idx) => {
      const sr = this.reachability.byServerId[cpId];
      const healthy = Boolean(hasQuorum && sr?.hasLocalLink);
      return {
        nodeId: cpId,
        name: cpId,
        healthy,
        isLeader: healthy && idx === 0,
      };
    });
    return {
      kind: "etcd",
      members,
      quorum: hasQuorum ? "healthy" : "lost",
      message: hasQuorum
        ? "3 of 3 etcd members healthy (quorum intact)"
        : "0 of 3 etcd members reachable — Rack A isolated, no quorum",
    };
  }

  // -------------------------------------------------------------------------
  // Debrief Builder (Failovers, Node Timelines, Alerts That Did & Didn't Fire)
  // -------------------------------------------------------------------------

  private buildDebrief(): DebriefEntry[] {
    const entries: DebriefEntry[] = [
      {
        title: `Run Summary (OpenShift ${NETWORK_MAINTENANCE_VERSIONS.openshiftVersion}, profile: ${this.activeProfile})`,
        body: this.finished
          ? `Maintenance scenario completed in ${formatSimDuration(this.clock.now)} simulated time.`
          : `Run ended before completion at ${formatSimDuration(this.clock.now)} simulated time.`,
      },
      ...this.decisionLog,
    ];

    // 1. Per-switch bond failovers
    if (this.switchFailovers.size > 0) {
      const lines: string[] = [];
      for (const [sw, failovers] of this.switchFailovers.entries()) {
        lines.push(`${sw}: ${failovers.join(", ")}`);
      }
      entries.push({
        title: "Per-Switch Bond Failovers",
        body: lines.join("\n"),
      });
    } else {
      entries.push({
        title: "Per-Switch Bond Failovers",
        body: "No active-backup bond failovers occurred in this scenario.",
      });
    }

    // 2. Per-node unreachable timelines
    if (this.nodeTimelines.size > 0) {
      const lines: string[] = [];
      for (const tl of this.nodeTimelines.values()) {
        const parts: string[] = [];
        if (tl.cutOffAt !== undefined) parts.push(`cut off ${formatSimDuration(tl.cutOffAt)}`);
        if (tl.notReadyAt !== undefined) parts.push(`NotReady ${formatSimDuration(tl.notReadyAt)}`);
        if (tl.noScheduleAt !== undefined) parts.push(`NoSchedule ${formatSimDuration(tl.noScheduleAt)}`);
        if (tl.noExecuteAt !== undefined) parts.push(`NoExecute ${formatSimDuration(tl.noExecuteAt)}`);
        if (tl.taintDeletionsAt !== undefined) {
          parts.push(`taint deletions ${formatSimDuration(tl.taintDeletionsAt)}`);
        }
        if (tl.recoveredAt !== undefined) parts.push(`recovered ${formatSimDuration(tl.recoveredAt)}`);
        lines.push(`${tl.nodeId}: ${parts.join(" → ")}`);
      }
      entries.push({
        title: "Per-Node Unreachable Timelines",
        body: lines.join("\n"),
      });
    }

    // 3. Alerts that fired AND alerts that did NOT fire and why
    const history = this.alertEval.getHistory();
    const alertLines: string[] = [];
    if (history.length > 0) {
      for (const h of history) {
        const target = h.nodeId ? ` (${h.nodeId})` : "";
        const status =
          h.resolvedAt !== undefined
            ? `fired at ${formatSimDuration(Math.max(0, h.firedAt))}, resolved at ${formatSimDuration(h.resolvedAt)}`
            : `fired at ${formatSimDuration(Math.max(0, h.firedAt))}`;
        alertLines.push(`FIRED — ${h.name}${target}: ${status}`);
      }
    } else {
      alertLines.push("No Prometheus alerts fired during this run.");
    }

    // Always explain key non-firing rules relevant to this scenario!
    if (!this.alertEval.hasAlertEverFired("NodeBondingDegraded")) {
      alertLines.push(
        "DID NOT FIRE — NodeBondingDegraded (for: 5m): 3-minute leaf reloads finish before 5m, and fully cut-off nodes cannot be scraped by Prometheus.",
      );
    }
    if (!this.alertEval.hasAlertEverFired("KubeNodeNotReady")) {
      alertLines.push(
        "DID NOT FIRE — KubeNodeNotReady (for: 15m): outages under 15 minutes (such as a 14-minute reload) and cordoned nodes never fire KubeNodeNotReady.",
      );
    }
    if (!this.alertEval.hasAlertEverFired("KubeNodeUnreachable")) {
      alertLines.push(
        "DID NOT FIRE — KubeNodeUnreachable (for: 15m): requires the unreachable:NoSchedule taint to persist for 15 continuous minutes.",
      );
    }
    entries.push({
      title: "Alerts: Fired vs. Silent (and Why)",
      body: alertLines.join("\n"),
    });

    return entries;
  }

  // -------------------------------------------------------------------------
  // Utility Helpers
  // -------------------------------------------------------------------------

  private formatBondProcForNode(nodeId: Id): string[] {
    const bond = (this.networkState.bonds ?? []).find((b) => b.serverId === nodeId);
    const linkById = new Map(this.networkState.links.map((l) => [l.id, l]));
    const layoutById = new Map(this.linksLayout.map((l) => [l.id, l]));
    const members: BondMemberProcInfo[] = [];
    let activeInterface: string | undefined;

    for (const lid of bond?.memberLinkIds ?? []) {
      const layout = layoutById.get(lid);
      const state = linkById.get(lid);
      const iface =
        layout?.a.kind === "server"
          ? layout.a.port
          : layout?.b.kind === "server"
            ? layout.b.port
            : "ens1f0";
      const up = state?.status === "up";
      if (bond?.activeLinkId === lid && up) {
        activeInterface = iface;
      }
      members.push({
        interfaceName: iface,
        up,
        failureCount: state?.failureCount ?? 0,
      });
    }

    return formatProcNetBondingOutput({
      bondName: bond?.name ?? "bond0",
      activeInterface,
      members,
    });
  }

  private cordonNode(nodeId: Id, at: number, events: SimEvent[]): void {
    this.cordonedNodeIds.add(nodeId);
    this.lifecycleCtrl.setNodeCordoned(nodeId, true);
    const node = this.cluster.nodes.find((n) => n.id === nodeId);
    if (node && node.lifecycle === "ready") {
      const prev = setNodeLifecycleState(this.cluster, node, "cordoned");
      events.push({ type: "node-lifecycle", at, nodeId, from: prev, to: "cordoned" });
    }
  }

  private uncordonNode(nodeId: Id, at: number, events: SimEvent[]): void {
    this.cordonedNodeIds.delete(nodeId);
    this.lifecycleCtrl.setNodeCordoned(nodeId, false);
    const node = this.cluster.nodes.find((n) => n.id === nodeId);
    if (node) {
      const prev = setNodeLifecycleState(this.cluster, node, "ready");
      markNodeDegraded(this.cluster, nodeId, false);
      events.push({ type: "node-lifecycle", at, nodeId, from: prev, to: "ready" });
    }
  }

  private setDeviceState(
    deviceId: Id,
    status: NetworkDeviceStatus,
    progress: number | undefined,
    activity: string | undefined,
    at: number,
    events: SimEvent[],
    firmware?: string,
  ): void {
    const dev = this.deviceStates.find((d) => d.id === deviceId);
    if (!dev) return;
    const changed = dev.status !== status;
    dev.status = status;
    dev.progress = progress;
    dev.activity = activity;
    if (firmware !== undefined) {
      dev.firmware = firmware;
    }
    if (changed) {
      events.push({ type: "network-device", at, deviceId, status });
    }
  }

  private updateDeviceProgress(deviceId: Id, progress: number): void {
    const dev = this.deviceStates.find((d) => d.id === deviceId);
    if (dev) {
      dev.progress = progress;
    }
  }

  private updatePhaseForStep(step: ChangeWindowStep, at: number, events: SimEvent[]): void {
    if (this.scenarioId === "happy-path" || this.scenarioId === "full-night-challenge") {
      if (step.rackLabel === "Rack A") this.setPhase("rack-a", at, events);
      else if (step.rackLabel === "Rack B") this.setPhase("rack-b", at, events);
      else if (step.rackLabel === "Rack C") this.setPhase("rack-c", at, events);
      else if (step.rackLabel === "Rack N") this.setPhase("spines", at, events);
    } else if (this.scenarioId === "degraded-bond") {
      if (step.status === "queued") this.setPhase("leaf-c1", at, events);
    } else if (this.scenarioId === "same-rack-leaves") {
      if (step.status === "queued") this.setPhase("rack-b", at, events);
    }
  }

  private completeSimulation(at: number, events: SimEvent[]): void {
    if (this.finished) return;
    this.finished = true;
    this.stalled = false;
    const lastPhase = this.phases[this.phases.length - 1];
    if (lastPhase) {
      this.setPhase(lastPhase.id, at, events);
    }
    if (this.scenarioId === "happy-path") {
      this.setCaption(NETWORK_CAPTIONS.happyPathDone(), at, events);
    } else if (this.scenarioId !== "both-spines" && this.scenarioId !== "cp-rack-dark") {
      this.setCaption(NETWORK_CAPTIONS.windowComplete(), at, events);
    }
    events.push({ type: "finished", at, success: this.mistakes.length === 0 });
  }

  private computeOverallProgress(): number {
    if (this.finished) return 1;
    if (this.scenarioId === "hands-on-weak-node") {
      return Math.min(0.95, this.scenario6Stage / 5.5);
    }
    if (this.scenarioId === "worker-latency-profiles") {
      return Math.min(0.95, this.scenario7Stage / 4.5);
    }
    if (this.changeWindow.length === 0) return 0.5;
    const done = this.changeWindow.filter((s) => s.status === "complete").length;
    const active = this.changeWindow[this.currentStepIndex];
    let partial = 0;
    if (active) {
      if (active.status === "installing") partial = 0.25;
      else if (active.status === "reloading") partial = 0.65;
      else if (active.status === "recovering") partial = 0.9;
    }
    return Math.min(0.98, (done + partial) / this.changeWindow.length);
  }

  private getOrCreateTimeline(nodeId: Id): NodeTimelineEntry {
    let tl = this.nodeTimelines.get(nodeId);
    if (!tl) {
      tl = { nodeId };
      this.nodeTimelines.set(nodeId, tl);
    }
    return tl;
  }

  private logCommand(command: string): void {
    this.operationLog.push({
      at: this.clock.now,
      text: command,
      kind: "command",
      shellPrompt: NETWORK_SHELL_PROMPT,
    });
    this.trimLog();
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
    this.trimLog();
  }

  private logKernel(text: string, level: LogLine["level"]): void {
    this.operationLog.push({ at: this.clock.now, text, level });
    this.trimLog();
  }

  private logEvent(text: string, level: LogLine["level"]): void {
    this.operationLog.push({ at: this.clock.now, text, level });
    this.trimLog();
  }

  private logStory(text: string, level: LogLine["level"] = "info"): void {
    this.operationLog.push({ at: this.clock.now, text, level });
    this.trimLog();
  }

  private trimLog(): void {
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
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

  /** Helper exposed for diagnostics/tests: renders `oc get pods -n shop` without `-o wide`. */
  formatShopPodsOutput(): string[] {
    const shopPods = this.cluster.pods.filter((p) => namespaceForWorkload(p.workloadId) === "shop");
    return formatOcGetPodsOutput(shopPods, { includeNodeComments: true });
  }

  /** Helper exposed for diagnostics/tests: renders `oc get nodes` with exact status columns. */
  formatGetNodesOutput(): string[] {
    return formatOcGetNodesOutput(this.cluster.nodes, this.cordonedNodeIds);
  }

  /** Unused reference guard for exported constants. */
  getReadyUnknownInfo(): { reason: string; message: string } {
    return { reason: NODE_STATUS_UNKNOWN_REASON, message: NODE_STATUS_UNKNOWN_MESSAGE };
  }
}

export type { AlertState, PodState };
