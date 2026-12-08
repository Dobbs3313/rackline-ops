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
  evictDrainablePods,
  formatSimDuration,
  markNodeDegraded,
  type MistakeRecord,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
  scaleWorkload,
  SeededRng,
  selectBestNode,
  setNodeLifecycleState,
  SimClock,
  stepPods,
} from "../../core";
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
  PlatformVocabulary,
  PlayerAction,
  ScoreReport,
  SimEvent,
  Simulation,
  UpdateGroupState,
} from "../../core/contracts";
import {
  KUBERNETES_DAEMONSET_WORKLOAD_IDS,
  KUBERNETES_EMPTYDIR_WORKLOAD_IDS,
  KUBERNETES_LESSON_VERSIONS,
  KUBERNETES_TIMING_DEFAULTS,
  KUBERNETES_WORKLOAD_NAMESPACES,
} from "../../lessons/kubernetes-upgrade/cluster";
import { KUBERNETES_CAPTIONS } from "./captions";
import {
  BACKUP_TIMESTAMP,
  UPGRADED_MANIFESTS_SUFFIX,
  REMOVED_CADVISOR_FLAG,
  formatAddonsSkippedLine,
  formatAptMadisonOutput,
  formatCertsCheckExpirationOutput,
  formatControlPlaneRollbackError,
  formatDrainDaemonSetError,
  formatDrainEmptyDirError,
  formatDrainPdbRetryLine,
  formatEtcdBackupCommand,
  formatEtcdVerifyCommand,
  formatEtcdVerifyOutput,
  formatKubectlGetNodesOutput,
  formatMinorSkipError,
  formatRepoSwitchCommand,
  formatUpgradeApplySuccessLines,
  formatUpgradeNodeCpSuccessLine,
  formatUpgradeNodeWorkerLines,
  formatUpgradePlanOutput,
} from "./outputFormatters";

export const KUBERNETES_VOCABULARY: PlatformVocabulary = {
  node: "Node",
  group: "Node Group",
  component: "Component",
  drain: "Drain",
  disruptionRule: "PodDisruptionBudget",
  workloadInstance: "Pod",
  operation: "Upgrade",
};

export interface KubernetesTimingConfig {
  terminatingSeconds: number;
  startingSeconds: number;
  precheckStepSeconds: number;
  etcdBackupSeconds: number;
  repoSwitchSeconds: number;
  aptUpgradeSeconds: number;
  kubeadmVersionSeconds: number;
  upgradePlanSeconds: number;
  upgradeApplyPreflightSeconds: number;
  upgradeApplyImagePullSeconds: number;
  etcdUpgradeSeconds: number;
  staticPodCp0Seconds: number;
  staticPodOtherCpSeconds: number;
  addonUpgradeSeconds: number;
  upgradeNodeWorkerSeconds: number;
  drainRetryIntervalSeconds: number;
  kubeletRestartSeconds: number;
  uncordonSeconds: number;
  verifySeconds: number;
  staticPodTimeoutSeconds: number;
}

export const DEFAULT_KUBERNETES_TIMINGS: KubernetesTimingConfig = {
  ...KUBERNETES_TIMING_DEFAULTS,
};

export interface KubernetesSimOptions {
  timings?: Partial<KubernetesTimingConfig>;
}

const KUBERNETES_PHASES: PhaseInfo[] = [
  { id: "pre-checks", label: "Pre-checks" },
  { id: "repo-switch", label: "Repo Switch" },
  { id: "first-cp", label: "First CP (cp-0)" },
  { id: "other-cp", label: "Other CP (cp-1..2)" },
  { id: "workers", label: "Workers (0..5)" },
  { id: "verify", label: "Verify" },
];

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

const DAEMONSET_IDS = new Set<Id>(KUBERNETES_DAEMONSET_WORKLOAD_IDS);
const EMPTYDIR_IDS = new Set<Id>(KUBERNETES_EMPTYDIR_WORKLOAD_IDS);

type StaticPodName = "etcd" | "kube-apiserver" | "kube-controller-manager" | "kube-scheduler";

interface PerComponentStatus {
  version: string;
  available: boolean;
  progressing: boolean;
  degraded: boolean;
}

interface CpNodeComponentMap {
  etcd: PerComponentStatus;
  "kube-apiserver": PerComponentStatus;
  "kube-controller-manager": PerComponentStatus;
  "kube-scheduler": PerComponentStatus;
  upgraded: boolean;
}

interface AddonStatus {
  coredns: PerComponentStatus;
  "kube-proxy": PerComponentStatus;
}

type StepKind =
  | "precheck-nodes"
  | "precheck-certs"
  | "precheck-etcd-backup"
  | "precheck-etcd-verify"
  | "repo-switch"
  | "apt-kubeadm"
  | "kubeadm-version"
  | "upgrade-plan"
  | "upgrade-apply"
  | "upgrade-node-cp"
  | "upgrade-node-worker"
  | "drain-node"
  | "apt-kubelet"
  | "restart-kubelet"
  | "uncordon-node"
  | "verify-nodes";

interface QueuedStep {
  id: string;
  kind: StepKind;
  phaseId: Id;
  shellNodeId: Id;
  targetNodeId: Id;
  isControlPlane?: boolean;
  isLastCp?: boolean;
  /** Optional override for harmless variation (e.g. drain before kubeadm upgrade node on cp-1). */
  skipHold?: boolean;
  disableEviction?: boolean;
  includeEmptyDirFlag?: boolean;
  includeIgnoreDaemonsetsFlag?: boolean;
  recoveryForceFirst?: boolean;
}

interface ActiveStepState {
  step: QueuedStep;
  elapsed: number;
  duration: number;
  /** Internal sub-phase cursor for multi-stage commands (upgrade apply / upgrade node / drain). */
  subStage: number;
  subElapsed: number;
  drainRetryTimer: number;
  drainBlockedCount: number;
  drainBlockedEventEmitted: boolean;
  pdbPrompted?: boolean;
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

function minorSeriesOf(version: string): string {
  const parts = version.replace(/^v/, "").split(".");
  return `v${parts[0] ?? "1"}.${parts[1] ?? "37"}`;
}

function shellPromptFor(nodeId: Id): string {
  return `admin@${nodeId}:~$`;
}

// Verbatim kubeadm v1.37.3 output (cmd/kubeadm/app/phases/upgrade/staticpods.go).
function staticPodUpgradeStartLines(component: string): string[] {
  return [
    `[upgrade/staticpods] Preparing for "${component}" upgrade`,
    `[upgrade/staticpods] Moving new manifest to "/etc/kubernetes/manifests/${component}.yaml" and backing up old manifest to "/etc/kubernetes/tmp/kubeadm-backup-manifests-${BACKUP_TIMESTAMP}/${component}.yaml"`,
    "[upgrade/staticpods] Waiting for the kubelet to restart the component",
    "[upgrade/staticpods] This can take up to 5m0s",
  ];
}

function staticPodUpgradedLine(component: string): string {
  return `[upgrade/staticpods] Component "${component}" upgraded successfully!`;
}

export class KubernetesSimulation implements Simulation {
  readonly mode: Mode;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly timings: KubernetesTimingConfig;
  private readonly cluster: CoreCluster;
  private readonly availability: AvailabilityTracker;

  private readonly fromVersion: string;
  private toVersion: string;
  private clusterVersion: string;
  private readonly etcdFromVersion: string;
  private etcdToVersion: string;
  private readonly corednsFromVersion: string;
  private corednsToVersion: string;

  private readonly cpComponents = new Map<Id, CpNodeComponentMap>();
  private readonly addons: AddonStatus;

  private readonly alerts: AlertState[] = [];
  private readonly operationLog: LogLine[] = [];
  private readonly mistakes: MistakeRecord[] = [];
  private readonly decisionLog: DebriefEntry[] = [];

  private currentPhaseId: Id = "pre-checks";
  private finished = false;
  private stalled = false;
  private pendingDecision?: Decision;
  private caption: Caption;

  private readonly stepQueue: QueuedStep[] = [];
  private activeStep: ActiveStepState | null = null;
  private completedStepsCount = 0;
  private totalPlannedSteps = 1;

  // Scenario-specific fault/trap flags
  private repoSwitchedOnNode = new Set<Id>();
  private forgotRepoTriggered = false;
  private minorSkipTriggered = false;
  private minorSkipRecovered = false;
  private drainFlagsStep: 0 | 1 | 2 = 0; // 0 = not hit, 1 = hit daemonset error, 2 = hit emptydir error
  private cpComponentFaultInjected = false;
  private cpComponentFixed = false;
  private kubeletFaultInjected = false;
  private kubeletFaultFixed = false;
  private etcdBackupTaken = false;
  private skippedEtcdBackup = false;
  private forgotAptHoldCount = 0;
  private readonly drainedEarlyNodes = new Set<Id>();

  // Challenge / Scenario 8 decision gates already answered
  private readonly answeredGates = new Set<string>();

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
    options: KubernetesSimOptions = {},
  ) {
    this.mode = mode;
    this.scenarioId = scenarioId;
    this.rng = new SeededRng(seed);
    this.timings = { ...DEFAULT_KUBERNETES_TIMINGS, ...options.timings };

    const spec = this.prepareScenarioSpec(cloneSpec(lesson.cluster), scenarioId);
    this.fromVersion = spec.fromVersion;
    this.toVersion = spec.toVersion;
    this.clusterVersion = spec.fromVersion;

    this.etcdFromVersion =
      scenarioId === "skip-minor-version"
        ? KUBERNETES_LESSON_VERSIONS.skipScenarioEtcdFromVersion
        : KUBERNETES_LESSON_VERSIONS.etcdFromVersion;
    this.etcdToVersion = KUBERNETES_LESSON_VERSIONS.etcdToVersion;
    this.corednsFromVersion =
      scenarioId === "skip-minor-version"
        ? KUBERNETES_LESSON_VERSIONS.skipScenarioCorednsFromVersion
        : KUBERNETES_LESSON_VERSIONS.corednsFromVersion;
    this.corednsToVersion = KUBERNETES_LESSON_VERSIONS.corednsToVersion;

    this.cluster = buildCoreCluster(spec);
    this.placeInitialKubernetesPods();

    for (const cpId of CP_NODE_IDS) {
      this.cpComponents.set(cpId, {
        etcd: {
          version: this.etcdFromVersion,
          available: true,
          progressing: false,
          degraded: false,
        },
        "kube-apiserver": {
          version: `v${this.fromVersion}`,
          available: true,
          progressing: false,
          degraded: false,
        },
        "kube-controller-manager": {
          version: `v${this.fromVersion}`,
          available: true,
          progressing: false,
          degraded: false,
        },
        "kube-scheduler": {
          version: `v${this.fromVersion}`,
          available: true,
          progressing: false,
          degraded: false,
        },
        upgraded: false,
      });
    }

    this.addons = {
      coredns: {
        version: this.corednsFromVersion,
        available: true,
        progressing: false,
        degraded: false,
      },
      "kube-proxy": {
        version: `v${this.fromVersion}`,
        available: true,
        progressing: false,
        degraded: false,
      },
    };

    this.availability = new AvailabilityTracker(this.cluster.workloads);
    this.caption = KUBERNETES_CAPTIONS.prechecksStart(this.fromVersion, this.toVersion);

    this.buildInitialStepQueue();
    this.totalPlannedSteps = Math.max(1, this.stepQueue.length);

    // Emit initial shell command immediately so the terminal panel opens from frame 0.
    const initEvents: SimEvent[] = [];
    this.startNextStepOrGate(0, initEvents);
  }

  private prepareScenarioSpec(base: ClusterSpec, scenarioId: Id): ClusterSpec {
    if (scenarioId === "skip-minor-version") {
      base.fromVersion = KUBERNETES_LESSON_VERSIONS.skipScenarioFromVersion;
      base.toVersion = KUBERNETES_LESSON_VERSIONS.toVersion;
    }

    const pg = base.workloads.find((w) => w.id === "postgres");
    if (pg) {
      if (scenarioId === "pdb-blocks-drain") {
        pg.replicas = 1;
        pg.disruption = { kind: "minAvailable", value: 1 };
      } else {
        pg.replicas = 2;
        pg.disruption = { kind: "minAvailable", value: 1 };
      }
    }

    return base;
  }

  /**
   * Deterministic Kubernetes pod placement:
   * - 1 DaemonSet pod per node for cni-agent, node-exporter, kube-proxy (never evicted)
   * - coredns-0 on cp-0 (demonstrating why control-plane nodes are also drained), coredns-1 on worker-1
   * - App & ingress-nginx pods distributed across workers (pinning postgres/reports-batch to worker-0
   *   in scenarios 4 & 5 so the relevant drain behavior triggers predictably on the first worker).
   */
  private placeInitialKubernetesPods(): void {
    this.cluster.pods = [];

    // 1. DaemonSets: 1 pod on every node (control-plane + workers).
    for (const dsId of KUBERNETES_DAEMONSET_WORKLOAD_IDS) {
      const wl = this.cluster.workloads.find((w) => w.id === dsId);
      if (!wl) continue;
      wl.replicas = this.cluster.nodes.length;
      for (const node of this.cluster.nodes) {
        this.cluster.pods.push({
          id: `${dsId}-${node.id}`,
          workloadId: dsId,
          nodeId: node.id,
          phase: "running",
          remainingSeconds: 0,
        });
      }
    }
    recomputeNodeAllocations(this.cluster);

    // 2. CoreDNS: 1 replica on cp-0 (control plane may run CoreDNS), 1 on worker-1.
    const coredns = this.cluster.workloads.find((w) => w.id === "coredns");
    if (coredns) {
      this.cluster.pods.push(
        {
          id: "coredns-0",
          workloadId: "coredns",
          nodeId: "cp-0",
          phase: "running",
          remainingSeconds: 0,
        },
        {
          id: "coredns-1",
          workloadId: "coredns",
          nodeId: "worker-1",
          phase: "running",
          remainingSeconds: 0,
        },
      );
      recomputeNodeAllocations(this.cluster);
    }

    // 3. Regular workloads on worker nodes.
    const pinned: Record<Id, Id> = {};
    if (this.scenarioId === "pdb-blocks-drain") {
      pinned.postgres = "worker-0";
    }
    if (this.scenarioId === "drain-flags") {
      pinned["reports-batch"] = "worker-0";
    }

    const regularWorkloads = this.cluster.workloads.filter(
      (w) => !DAEMONSET_IDS.has(w.id) && w.id !== "coredns",
    );

    const placeOne = (workloadId: Id, idx: number, forcedNodeId?: Id): void => {
      const wl = this.cluster.workloads.find((w) => w.id === workloadId);
      if (!wl) return;
      let target: NodeState | undefined;
      if (forcedNodeId) {
        target = this.cluster.nodes.find(
          (n) =>
            n.id === forcedNodeId &&
            n.schedulable &&
            n.lifecycle === "ready" &&
            n.role !== "control-plane" &&
            n.capacityCpu - n.allocatedCpu >= wl.cpuPerReplica,
        );
      }
      if (!target) {
        target = selectBestNode(wl, this.cluster, this.rng);
      }
      this.cluster.pods.push({
        id: `${wl.id}-${idx}`,
        workloadId: wl.id,
        nodeId: target ? target.id : null,
        phase: target ? "running" : "pending",
        remainingSeconds: 0,
      });
      recomputeNodeAllocations(this.cluster);
    };

    // Place pinned workloads first so they reliably land on worker-0.
    for (const w of regularWorkloads) {
      const pin = pinned[w.id];
      if (!pin) continue;
      for (let i = 0; i < w.replicas; i++) {
        placeOne(w.id, i, i === 0 ? pin : undefined);
      }
    }
    for (const w of regularWorkloads) {
      if (pinned[w.id]) continue;
      for (let i = 0; i < w.replicas; i++) {
        placeOne(w.id, i);
      }
    }

    recomputeNodeAllocations(this.cluster);
    recomputeWorkloadAvailability(this.cluster);
  }

  private buildInitialStepQueue(): void {
    this.stepQueue.length = 0;

    // Phase 1: Pre-checks (on cp-0)
    this.stepQueue.push(
      {
        id: "precheck-nodes",
        kind: "precheck-nodes",
        phaseId: "pre-checks",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
      },
      {
        id: "precheck-certs",
        kind: "precheck-certs",
        phaseId: "pre-checks",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
      },
      {
        id: "precheck-etcd-backup",
        kind: "precheck-etcd-backup",
        phaseId: "pre-checks",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
      },
      {
        id: "precheck-etcd-verify",
        kind: "precheck-etcd-verify",
        phaseId: "pre-checks",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
      },
    );

    // Phase 2: Repo switch on cp-0 (skipped initially in Scenario 2 to demonstrate missing packages)
    if (this.scenarioId !== "forgot-repo-switch") {
      this.stepQueue.push({
        id: "repo-switch-cp-0",
        kind: "repo-switch",
        phaseId: "repo-switch",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
      });
    }

    // Phase 3: First control-plane node (cp-0)
    this.stepQueue.push(
      {
        id: "apt-kubeadm-cp-0",
        kind: "apt-kubeadm",
        phaseId: "first-cp",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
        isControlPlane: true,
      },
      {
        id: "kubeadm-version-cp-0",
        kind: "kubeadm-version",
        phaseId: "first-cp",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
        isControlPlane: true,
      },
      {
        id: "upgrade-plan-cp-0",
        kind: "upgrade-plan",
        phaseId: "first-cp",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
        isControlPlane: true,
      },
      {
        id: "upgrade-apply-cp-0",
        kind: "upgrade-apply",
        phaseId: "first-cp",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
        isControlPlane: true,
      },
      {
        id: "drain-cp-0",
        kind: "drain-node",
        phaseId: "first-cp",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
        isControlPlane: true,
        includeIgnoreDaemonsetsFlag: true,
      },
      {
        id: "apt-kubelet-cp-0",
        kind: "apt-kubelet",
        phaseId: "first-cp",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
        isControlPlane: true,
      },
      {
        id: "restart-kubelet-cp-0",
        kind: "restart-kubelet",
        phaseId: "first-cp",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
        isControlPlane: true,
      },
      {
        id: "uncordon-cp-0",
        kind: "uncordon-node",
        phaseId: "first-cp",
        shellNodeId: "cp-0",
        targetNodeId: "cp-0",
        isControlPlane: true,
      },
    );

    // Phase 4: Other control-plane nodes (cp-1, cp-2)
    for (const cpId of ["cp-1", "cp-2"] as const) {
      const isLastCp = cpId === "cp-2";
      this.stepQueue.push(
        {
          id: `repo-switch-${cpId}`,
          kind: "repo-switch",
          phaseId: "other-cp",
          shellNodeId: cpId,
          targetNodeId: cpId,
          isControlPlane: true,
        },
        {
          id: `apt-kubeadm-${cpId}`,
          kind: "apt-kubeadm",
          phaseId: "other-cp",
          shellNodeId: cpId,
          targetNodeId: cpId,
          isControlPlane: true,
        },
        {
          id: `upgrade-node-${cpId}`,
          kind: "upgrade-node-cp",
          phaseId: "other-cp",
          shellNodeId: cpId,
          targetNodeId: cpId,
          isControlPlane: true,
          isLastCp,
        },
        {
          id: `drain-${cpId}`,
          kind: "drain-node",
          phaseId: "other-cp",
          shellNodeId: "cp-0",
          targetNodeId: cpId,
          isControlPlane: true,
          includeIgnoreDaemonsetsFlag: true,
        },
        {
          id: `apt-kubelet-${cpId}`,
          kind: "apt-kubelet",
          phaseId: "other-cp",
          shellNodeId: cpId,
          targetNodeId: cpId,
          isControlPlane: true,
        },
        {
          id: `restart-kubelet-${cpId}`,
          kind: "restart-kubelet",
          phaseId: "other-cp",
          shellNodeId: cpId,
          targetNodeId: cpId,
          isControlPlane: true,
        },
        {
          id: `uncordon-${cpId}`,
          kind: "uncordon-node",
          phaseId: "other-cp",
          shellNodeId: "cp-0",
          targetNodeId: cpId,
          isControlPlane: true,
        },
      );
    }

    // Phase 5: Workers (worker-0..worker-5, strictly one at a time)
    for (const workerId of WORKER_NODE_IDS) {
      this.stepQueue.push(
        {
          id: `repo-switch-${workerId}`,
          kind: "repo-switch",
          phaseId: "workers",
          shellNodeId: workerId,
          targetNodeId: workerId,
        },
        {
          id: `apt-kubeadm-${workerId}`,
          kind: "apt-kubeadm",
          phaseId: "workers",
          shellNodeId: workerId,
          targetNodeId: workerId,
        },
        {
          id: `upgrade-node-${workerId}`,
          kind: "upgrade-node-worker",
          phaseId: "workers",
          shellNodeId: workerId,
          targetNodeId: workerId,
        },
        {
          id: `drain-${workerId}`,
          kind: "drain-node",
          phaseId: "workers",
          shellNodeId: "cp-0",
          targetNodeId: workerId,
          includeIgnoreDaemonsetsFlag: true,
        },
        {
          id: `apt-kubelet-${workerId}`,
          kind: "apt-kubelet",
          phaseId: "workers",
          shellNodeId: workerId,
          targetNodeId: workerId,
        },
        {
          id: `restart-kubelet-${workerId}`,
          kind: "restart-kubelet",
          phaseId: "workers",
          shellNodeId: workerId,
          targetNodeId: workerId,
        },
        {
          id: `uncordon-${workerId}`,
          kind: "uncordon-node",
          phaseId: "workers",
          shellNodeId: "cp-0",
          targetNodeId: workerId,
        },
      );
    }

    // Phase 6: Verify
    this.stepQueue.push({
      id: "verify-nodes",
      kind: "verify-nodes",
      phaseId: "verify",
      shellNodeId: "cp-0",
      targetNodeId: "cp-0",
    });
  }

  // ---------------------------------------------------------------------------
  // Logging, alerts, captions, node activity helpers
  // ---------------------------------------------------------------------------

  private appendCommand(at: number, shellNodeId: Id, command: string): void {
    this.operationLog.push({
      at,
      kind: "command",
      shellPrompt: shellPromptFor(shellNodeId),
      text: command,
      level: "info",
    });
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
    }
  }

  private appendOutput(
    at: number,
    lines: string | readonly string[],
    level: "info" | "warning" | "error" = "info",
  ): void {
    const arr = typeof lines === "string" ? [lines] : lines;
    for (const line of arr) {
      this.operationLog.push({
        at,
        kind: "output",
        text: line,
        level,
      });
    }
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
    }
  }

  private setActiveShellActivity(nodeId: Id | null, activityText?: string): void {
    for (const node of this.cluster.nodes) {
      if (node.id === nodeId && activityText) {
        node.activity = activityText;
      } else if (node.lifecycle !== "failed") {
        delete node.activity;
      }
    }
  }

  private setCaption(caption: Caption, at: number, events: SimEvent[]): void {
    this.caption = caption;
    events.push({
      type: "caption",
      at,
      caption: {
        ...caption,
        term: caption.term ? { ...caption.term } : undefined,
      },
    });
  }

  private setPhase(phaseId: Id, at: number, events: SimEvent[]): void {
    if (this.currentPhaseId === phaseId) return;
    this.currentPhaseId = phaseId;
    events.push({ type: "phase-changed", at, phaseId });
  }

  private fireAlert(alert: AlertState, events: SimEvent[]): void {
    if (this.alerts.some((a) => a.id === alert.id)) return;
    this.alerts.push(alert);
    events.push({ type: "alert-fired", at: alert.firedAtSimSeconds, alert: { ...alert } });
  }

  private resolveAlert(alertId: Id, at: number, events: SimEvent[]): void {
    const idx = this.alerts.findIndex((a) => a.id === alertId);
    if (idx === -1) return;
    this.alerts.splice(idx, 1);
    events.push({ type: "alert-resolved", at, alertId });
  }

  private recordMistake(decisionId: Id, note: string, debriefTitle: string, debriefBody: string): void {
    this.mistakes.push({ decisionId, note });
    this.decisionLog.push({ title: debriefTitle, body: debriefBody });
  }

  private recordGoodDecision(title: string, body: string): void {
    this.decisionLog.push({ title, body });
  }

  private openDecision(decision: Decision, at: number, events: SimEvent[]): void {
    this.pendingDecision = decision;
    events.push({
      type: "decision-required",
      at,
      decision: {
        ...decision,
        options: decision.options.map((o) => ({ ...o })),
      },
    });
  }

  private getNode(nodeId: Id): NodeState {
    const node = this.cluster.nodes.find((n) => n.id === nodeId);
    if (!node) throw new Error(`Unknown node "${nodeId}"`);
    return node;
  }

  private nodeHasEmptyDirPods(nodeId: Id): boolean {
    return this.cluster.pods.some(
      (p) => p.nodeId === nodeId && p.phase !== "pending" && EMPTYDIR_IDS.has(p.workloadId),
    );
  }

  private getNodeDaemonSetPodRefs(nodeId: Id): string[] {
    return this.cluster.pods
      .filter((p) => p.nodeId === nodeId && DAEMONSET_IDS.has(p.workloadId))
      .map((p) => `${KUBERNETES_WORKLOAD_NAMESPACES[p.workloadId] ?? "kube-system"}/${p.id}`);
  }

  private getNodeEmptyDirPodRefs(nodeId: Id): string[] {
    return this.cluster.pods
      .filter((p) => p.nodeId === nodeId && EMPTYDIR_IDS.has(p.workloadId))
      .map((p) => `${KUBERNETES_WORKLOAD_NAMESPACES[p.workloadId] ?? "default"}/${p.id}`);
  }

  private emitLifecycleChange(
    node: NodeState,
    to: NodeState["lifecycle"],
    at: number,
    events: SimEvent[],
  ): void {
    const from = setNodeLifecycleState(this.cluster, node, to);
    if (from !== to) {
      events.push({ type: "node-lifecycle", at, nodeId: node.id, from, to });
    }
  }

  // ---------------------------------------------------------------------------
  // Snapshot builders (cluster-wide + per-node control-plane components)
  // ---------------------------------------------------------------------------

  private buildComponentsSnapshot(): ComponentState[] {
    const result: ComponentState[] = [];
    const targetV = `v${this.toVersion}`;
    const fromV = `v${this.fromVersion}`;

    const aggregateCpComponent = (
      id: StaticPodName,
      name: string,
      fromVer: string,
      targetVer: string,
    ): ComponentState => {
      let upgradedCount = 0;
      let anyProgressing = false;
      let anyDegraded = false;
      let anyUnavailable = false;
      for (const cpId of CP_NODE_IDS) {
        const c = this.cpComponents.get(cpId)![id];
        if (c.version === targetVer && c.available && !c.progressing && !c.degraded) {
          upgradedCount++;
        }
        if (c.progressing) anyProgressing = true;
        if (c.degraded) anyDegraded = true;
        if (!c.available) anyUnavailable = true;
      }

      let version = fromVer;
      if (upgradedCount === CP_NODE_IDS.length) {
        version = targetVer;
      } else if (upgradedCount > 0) {
        version = `${targetVer} (${upgradedCount}/${CP_NODE_IDS.length})`;
      }

      return {
        id,
        name,
        group: "Control Plane",
        version,
        available: !anyUnavailable,
        progressing: anyProgressing,
        degraded: anyDegraded,
        message: `Target: ${targetVer}`,
      };
    };

    // Left panel: cluster-wide Control Plane & Addons (matching kubeadm upgrade plan table)
    result.push(
      aggregateCpComponent("kube-apiserver", "kube-apiserver", fromV, targetV),
      aggregateCpComponent("kube-controller-manager", "kube-controller-manager", fromV, targetV),
      aggregateCpComponent("kube-scheduler", "kube-scheduler", fromV, targetV),
      aggregateCpComponent("etcd", "etcd", this.etcdFromVersion, this.etcdToVersion),
      {
        id: "coredns",
        name: "CoreDNS",
        group: "Addons",
        version: this.addons.coredns.version,
        available: this.addons.coredns.available,
        progressing: this.addons.coredns.progressing,
        degraded: this.addons.coredns.degraded,
        message: `Target: ${this.corednsToVersion}`,
      },
      {
        id: "kube-proxy",
        name: "kube-proxy",
        group: "Addons",
        version: this.addons["kube-proxy"].version,
        available: this.addons["kube-proxy"].available,
        progressing: this.addons["kube-proxy"].progressing,
        degraded: this.addons["kube-proxy"].degraded,
        message: `Target: ${targetV}`,
      },
    );

    // Right panel: per-node static-Pod versions (`group: "node:<cpId>"`)
    for (const cpId of CP_NODE_IDS) {
      const map = this.cpComponents.get(cpId)!;
      const entries: Array<[StaticPodName, string]> = [
        ["etcd", this.etcdToVersion],
        ["kube-apiserver", targetV],
        ["kube-controller-manager", targetV],
        ["kube-scheduler", targetV],
      ];
      for (const [compName, targetVer] of entries) {
        const st = map[compName];
        result.push({
          id: `${cpId}/${compName}`,
          name: compName,
          group: `node:${cpId}`,
          version: st.version,
          available: st.available,
          progressing: st.progressing,
          degraded: st.degraded,
          message: `Target: ${targetVer}`,
        });
      }
    }

    return result;
  }

  private buildGroupsSnapshot(): UpdateGroupState[] {
    const groups = buildGroupStates(this.cluster);
    for (const g of groups) {
      if (g.degradedCount > 0) {
        g.phase = "failed";
      } else if (g.updatedCount === g.nodeIds.length && g.updatingCount === 0) {
        g.phase = "done";
      } else if (g.updatingCount > 0 || g.updatedCount > 0) {
        g.phase = "rolling";
      } else {
        g.phase = "waiting";
      }
    }
    return groups;
  }

  private computeOverallProgress(): number {
    if (this.finished) return 1;
    const partial = this.activeStep
      ? Math.min(0.95, this.activeStep.elapsed / Math.max(1, this.activeStep.duration))
      : 0;
    return Math.max(0, Math.min(0.99, (this.completedStepsCount + partial) / this.totalPlannedSteps));
  }

  snapshot(): ClusterSnapshot {
    return {
      simSeconds: this.clock.now,
      platformId: "kubernetes",
      platformName: "Kubernetes (kubeadm)",
      vocabulary: { ...KUBERNETES_VOCABULARY },
      fromVersion: this.fromVersion,
      toVersion: this.toVersion,
      clusterVersion: this.clusterVersion,
      phases: KUBERNETES_PHASES.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress: this.computeOverallProgress(),
      finished: this.finished,
      stalled: this.stalled,
      datacenter: cloneDatacenter(this.cluster),
      nodes: cloneNodes(this.cluster.nodes),
      workloads: cloneWorkloads(this.cluster.workloads),
      pods: clonePods(this.cluster.pods),
      components: this.buildComponentsSnapshot(),
      groups: this.buildGroupsSnapshot(),
      alerts: this.alerts.map((a) => ({ ...a })),
      caption: {
        ...this.caption,
        term: this.caption.term ? { ...this.caption.term } : undefined,
      },
      pendingDecision: this.pendingDecision
        ? {
            ...this.pendingDecision,
            options: this.pendingDecision.options.map((o) => ({ ...o })),
          }
        : undefined,
      operationLog: this.operationLog.map((l) => ({ ...l })),
    };
  }

  // ---------------------------------------------------------------------------
  // Challenge / Scenario 8 decision gates before steps execute
  // ---------------------------------------------------------------------------

  private maybeOpenGateBeforeStep(nextStep: QueuedStep, at: number, events: SimEvent[]): boolean {
    const isChallenge = this.mode === "challenge";
    const isWrongOrder = this.scenarioId === "wrong-order";

    // Gate 1: etcd backup (Challenge mode or Scenario 8)
    if (
      nextStep.id === "precheck-etcd-backup" &&
      (isChallenge || isWrongOrder) &&
      !this.answeredGates.has("gate-etcd-backup")
    ) {
      this.setPhase("pre-checks", at, events);
      this.setActiveShellActivity("cp-0", "admin shell: pre-upgrade etcd backup");
      this.openDecision(
        {
          id: "gate-etcd-backup",
          style: "command",
          shellPrompt: shellPromptFor("cp-0"),
          prompt:
            "Pre-checks are done. What is the safest command to run before changing any packages?",
          options: [
            {
              id: "take-etcd-backup",
              label: formatEtcdBackupCommand(),
              detail: "Back up stacked etcd snapshot first (documented prerequisite)",
            },
            {
              id: "skip-etcd-backup",
              label: formatRepoSwitchCommand(minorSeriesOf(this.toVersion)),
              detail: "Skip etcd snapshot and jump straight to switching the apt repo",
            },
            {
              id: "worker-kubelet-first",
              label: "ssh worker-0 'sudo apt-get install -y kubelet=1.37.3-*'",
              detail: "Upgrade worker-0 kubelet before touching the control plane",
            },
          ],
        },
        at,
        events,
      );
      return true;
    }

    // Gate 2: Repo switch / version target (Challenge mode or Scenario 8)
    if (
      nextStep.id === "repo-switch-cp-0" &&
      (isChallenge || isWrongOrder) &&
      !this.answeredGates.has("gate-repo-switch") &&
      this.scenarioId !== "forgot-repo-switch"
    ) {
      const targetMinor = minorSeriesOf(this.toVersion);
      this.setPhase("repo-switch", at, events);
      this.setActiveShellActivity("cp-0", "admin shell: apt repository switch");
      this.openDecision(
        {
          id: "gate-repo-switch",
          style: "command",
          shellPrompt: shellPromptFor("cp-0"),
          prompt:
            `Switch /etc/apt/sources.list.d/kubernetes.list on cp-0 so apt can see the target packages:`,
          options: [
            {
              id: "switch-valid-repo",
              label: formatRepoSwitchCommand(targetMinor),
              detail: `Point pkgs.k8s.io at ${targetMinor} (stable) and refresh apt`,
            },
            {
              id: "switch-v138-prerelease",
              label: formatRepoSwitchCommand("v1.38"),
              detail: "Try the upcoming v1.38 release candidate repository",
            },
            {
              id: "switch-legacy-repo",
              label:
                "echo 'deb https://apt.kubernetes.io/ kubernetes-xenial main' | sudo tee /etc/apt/sources.list.d/kubernetes.list && sudo apt update",
              detail: "Use the legacy apt.kubernetes.io repository",
            },
          ],
        },
        at,
        events,
      );
      return true;
    }

    // Gate 3: Upgrading kubeadm on cp-0 (Challenge mode or Scenario 8)
    if (
      nextStep.id === "apt-kubeadm-cp-0" &&
      (isChallenge || isWrongOrder) &&
      !this.answeredGates.has("gate-cp0-kubeadm") &&
      this.scenarioId !== "forgot-repo-switch"
    ) {
      this.setPhase("first-cp", at, events);
      this.setActiveShellActivity("cp-0", "admin shell: upgrade kubeadm package");
      this.openDecision(
        {
          id: "gate-cp0-kubeadm",
          style: "command",
          shellPrompt: shellPromptFor("cp-0"),
          prompt:
            `On cp-0, which package command should run first for v${this.toVersion}?`,
          options: [
            {
              id: "install-kubeadm-hold",
              label: `sudo apt-mark unhold kubeadm && sudo apt-get update && sudo apt-get install -y kubeadm='${this.toVersion}-*' && sudo apt-mark hold kubeadm`,
              detail: "Upgrade kubeadm first and re-hold it",
            },
            {
              id: "install-kubeadm-no-hold",
              label: `sudo apt-mark unhold kubeadm && sudo apt-get update && sudo apt-get install -y kubeadm='${this.toVersion}-*'`,
              detail: "Upgrade kubeadm without re-applying apt-mark hold",
            },
            {
              id: "upgrade-worker-kubelet-early",
              label: `ssh worker-0 "sudo apt-mark unhold kubelet && sudo apt-get install -y kubelet='${this.toVersion}-*'"`,
              detail: "Upgrade worker-0 kubelet before upgrading the control plane",
            },
            {
              id: "install-prerelease-138",
              label: `sudo apt-mark unhold kubeadm && sudo apt-get install -y kubeadm='1.38.0-*'`,
              detail: "Install pre-release v1.38.0-rc.0 instead",
            },
          ],
        },
        at,
        events,
      );
      return true;
    }

    // Gate 4: kubeadm upgrade apply on cp-0 (Challenge mode or Scenario 8)
    if (
      nextStep.id === "upgrade-apply-cp-0" &&
      (isChallenge || isWrongOrder) &&
      !this.answeredGates.has("gate-cp0-apply") &&
      this.scenarioId !== "skip-minor-version"
    ) {
      this.setPhase("first-cp", at, events);
      this.setActiveShellActivity("cp-0", "admin shell: kubeadm upgrade apply");
      this.openDecision(
        {
          id: "gate-cp0-apply",
          style: "command",
          shellPrompt: shellPromptFor("cp-0"),
          prompt: `kubeadm upgrade plan passed on cp-0. Run the control-plane upgrade command:`,
          options: [
            {
              id: "run-upgrade-apply",
              label: `sudo kubeadm upgrade apply v${this.toVersion}`,
              detail: "Upgrade the first control-plane node and upload cluster config",
            },
            {
              id: "run-upgrade-apply-138",
              label: `sudo kubeadm upgrade apply v${KUBERNETES_LESSON_VERSIONS.preReleaseVersion}`,
              detail: "Target pre-release v1.38.0-rc.0",
            },
            {
              id: "run-kubelet-before-apply",
              label: `sudo apt-mark unhold kubelet && sudo apt-get install -y kubelet='${this.toVersion}-*' && sudo systemctl restart kubelet`,
              detail: "Upgrade cp-0 kubelet before kubeadm upgrade apply",
            },
            {
              id: "run-upgrade-node-on-cp0",
              label: "sudo kubeadm upgrade node",
              detail: "Run upgrade node instead of upgrade apply on the first control-plane node",
            },
          ],
        },
        at,
        events,
      );
      return true;
    }

    // Gate 5: cp-1 secondary control-plane node (Challenge mode — includes harmless variation!)
    if (
      nextStep.id === "upgrade-node-cp-1" &&
      isChallenge &&
      !this.answeredGates.has("gate-cp1-order")
    ) {
      this.setPhase("other-cp", at, events);
      this.setActiveShellActivity("cp-1", "admin shell: upgrade cp-1");
      this.openDecision(
        {
          id: "gate-cp1-order",
          style: "command",
          shellPrompt: shellPromptFor("cp-1"),
          prompt:
            "cp-0 is complete. kubeadm is updated on cp-1. Choose the next command on cp-1:",
          options: [
            {
              id: "cp1-upgrade-node",
              label: "sudo kubeadm upgrade node",
              detail: "Documented order: upgrade cp-1 static Pods first, then drain",
            },
            {
              id: "cp1-drain-first",
              label: "kubectl drain cp-1 --ignore-daemonsets",
              detail: "Drain cp-1 before kubeadm upgrade node (harmless variation)",
            },
            {
              id: "cp1-upgrade-apply-again",
              label: `sudo kubeadm upgrade apply v${this.toVersion}`,
              detail: "Re-run upgrade apply on the second control-plane node",
            },
            {
              id: "cp1-kubelet-before-cp",
              label: `sudo apt-mark unhold kubelet && sudo apt-get install -y kubelet='${this.toVersion}-*' && sudo systemctl restart kubelet`,
              detail: "Upgrade cp-1 kubelet before its local apiserver",
            },
          ],
        },
        at,
        events,
      );
      return true;
    }

    // Gate 6: worker-0 upgrade command (Challenge mode — skipped in scenarios 4/5/7 which have their own worker-0 decisions)
    if (
      nextStep.id === "upgrade-node-worker-0" &&
      isChallenge &&
      !this.answeredGates.has("gate-worker0-node") &&
      this.scenarioId !== "pdb-blocks-drain" &&
      this.scenarioId !== "drain-flags" &&
      this.scenarioId !== "kubelet-wont-start"
    ) {
      this.setPhase("workers", at, events);
      this.setActiveShellActivity("worker-0", "admin shell: worker-0 upgrade");
      this.openDecision(
        {
          id: "gate-worker0-node",
          style: "command",
          shellPrompt: shellPromptFor("worker-0"),
          prompt:
            "All 3 control-plane nodes and addons are upgraded. On worker-0 (kubeadm/kubectl updated), what runs next?",
          options: [
            {
              id: "worker0-upgrade-node",
              label: "sudo kubeadm upgrade node",
              detail: "Update worker-0 kubelet configuration before draining",
            },
            {
              id: "worker0-drain-first",
              label: this.nodeHasEmptyDirPods("worker-0")
                ? "ssh cp-0 'kubectl drain worker-0 --ignore-daemonsets --delete-emptydir-data'"
                : "ssh cp-0 'kubectl drain worker-0 --ignore-daemonsets'",
              detail: "Drain worker-0 from cp-0 first, then run kubeadm upgrade node (harmless variation)",
            },
            {
              id: "worker0-upgrade-apply",
              label: `sudo kubeadm upgrade apply v${this.toVersion}`,
              detail: "Run upgrade apply on a worker node",
            },
            {
              id: "worker0-reboot-directly",
              label: "sudo reboot",
              detail: "Reboot worker-0 to apply the Kubernetes upgrade",
            },
          ],
        },
        at,
        events,
      );
      return true;
    }

    return false;
  }

  // ---------------------------------------------------------------------------
  // Step execution engine
  // ---------------------------------------------------------------------------

  private startNextStepOrGate(at: number, events: SimEvent[]): void {
    if (this.finished || this.stalled || this.pendingDecision || this.activeStep) return;

    while (this.stepQueue.length > 0) {
      const peek = this.stepQueue[0]!;

      // Skip cp-1 drain if learner already drained cp-1 early via harmless variation.
      if (peek.id === "drain-cp-1" && this.drainedEarlyNodes.has("cp-1")) {
        this.stepQueue.shift();
        this.completedStepsCount++;
        continue;
      }

      // Skip etcd verify if learner chose to skip etcd backup.
      if (peek.id === "precheck-etcd-verify" && this.skippedEtcdBackup) {
        this.stepQueue.shift();
        this.completedStepsCount++;
        continue;
      }

      if (this.maybeOpenGateBeforeStep(peek, at, events)) {
        return;
      }

      const step = this.stepQueue.shift()!;
      this.beginStep(step, at, events);
      return;
    }

    // All steps done!
    this.finished = true;
    this.stalled = false;
    this.setActiveShellActivity(null);
    this.setCaption(
      KUBERNETES_CAPTIONS.verifyComplete(
        this.fromVersion,
        this.toVersion,
        this.scenarioId === "skip-minor-version",
      ),
      at,
      events,
    );
    events.push({ type: "finished", at, success: true });
  }

  private beginStep(step: QueuedStep, at: number, events: SimEvent[]): void {
    this.setPhase(step.phaseId, at, events);
    const node = this.getNode(step.targetNodeId);
    const targetMinor = minorSeriesOf(this.toVersion);

    switch (step.kind) {
      case "precheck-nodes": {
        this.setActiveShellActivity("cp-0", "admin shell: kubectl get nodes");
        this.appendCommand(at, "cp-0", "kubectl get nodes");
        this.appendOutput(at, [
          ...formatKubectlGetNodesOutput(this.cluster.nodes, { defaultAgeSeconds: 145 * 86400 }),
          `# Nodes run ${KUBERNETES_LESSON_VERSIONS.osImage} with ${KUBERNETES_LESSON_VERSIONS.containerRuntime}`,
        ]);
        this.setCaption(KUBERNETES_CAPTIONS.prechecksStart(this.fromVersion, this.toVersion), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.precheckStepSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "precheck-certs": {
        this.setActiveShellActivity("cp-0", "admin shell: kubeadm certs check-expiration");
        this.appendCommand(at, "cp-0", "sudo kubeadm certs check-expiration");
        this.appendOutput(at, formatCertsCheckExpirationOutput());
        this.setCaption(KUBERNETES_CAPTIONS.certCheck(), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.precheckStepSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "precheck-etcd-backup": {
        this.setActiveShellActivity("cp-0", "admin shell: etcdctl snapshot save");
        this.appendCommand(at, "cp-0", formatEtcdBackupCommand());
        this.setCaption(KUBERNETES_CAPTIONS.etcdBackup(), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.etcdBackupSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "precheck-etcd-verify": {
        this.setActiveShellActivity("cp-0", "admin shell: etcdutl snapshot status");
        this.appendCommand(at, "cp-0", formatEtcdVerifyCommand());
        this.appendOutput(at, formatEtcdVerifyOutput());
        this.activeStep = {
          step,
          elapsed: 0,
          duration: 15,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "repo-switch": {
        this.setActiveShellActivity(step.targetNodeId, `admin shell: switch apt repo to ${targetMinor}`);
        this.appendCommand(at, step.shellNodeId, formatRepoSwitchCommand(targetMinor));
        this.appendOutput(at, [
          `Hit:1 https://pkgs.k8s.io/core:/stable:/${targetMinor}/deb  InRelease`,
          "Reading package lists... Done",
        ]);
        if (step.targetNodeId === "cp-0") {
          this.appendCommand(at, step.shellNodeId, "sudo apt-cache madison kubeadm");
          this.appendOutput(at, formatAptMadisonOutput(targetMinor, this.toVersion));
        }
        this.repoSwitchedOnNode.add(step.targetNodeId);
        this.setCaption(KUBERNETES_CAPTIONS.repoSwitch(node.name, targetMinor), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.repoSwitchSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "apt-kubeadm": {
        // Scenario 2: Forgot the repo switch on cp-0!
        if (
          this.scenarioId === "forgot-repo-switch" &&
          step.targetNodeId === "cp-0" &&
          !this.repoSwitchedOnNode.has("cp-0") &&
          !this.forgotRepoTriggered
        ) {
          this.forgotRepoTriggered = true;
          this.setActiveShellActivity("cp-0", "admin shell: apt-cache madison kubeadm");
          this.appendCommand(at, "cp-0", "sudo apt-cache madison kubeadm");
          this.appendOutput(
            at,
            formatAptMadisonOutput(
              KUBERNETES_LESSON_VERSIONS.aptRepoFromMinor,
              this.fromVersion,
            ),
            "warning",
          );
          this.appendCommand(
            at,
            "cp-0",
            `sudo apt-mark unhold kubeadm && sudo apt-get update && sudo apt-get install -y kubeadm='${this.toVersion}-*' && sudo apt-mark hold kubeadm`,
          );
          // Facts doc line 72: describe it, don't quote apt
          this.appendOutput(
            at,
            `apt could not find kubeadm version ${this.toVersion}-* because /etc/apt/sources.list.d/kubernetes.list still points at the v1.36 repository (only 1.36.x packages are available).`,
            "error",
          );
          this.fireAlert(
            {
              id: "apt-repo-missing-version",
              name: "AptPackageUnavailable",
              severity: "warning",
              message: `kubeadm ${this.toVersion} not found in v1.36 apt repo on cp-0`,
              firedAtSimSeconds: at,
              nodeId: "cp-0",
            },
            events,
          );
          this.stalled = true;
          this.setCaption(KUBERNETES_CAPTIONS.forgotRepoError(this.toVersion), at, events);
          // Re-queue this apt-kubeadm step for after the repo switch decision resolves.
          this.stepQueue.unshift(step);
          this.openDecision(
            {
              id: "fix-forgot-repo",
              style: "command",
              shellPrompt: shellPromptFor("cp-0"),
              prompt:
                "apt cannot find kubeadm 1.37.3 because kubernetes.list still points at v1.36. Fix the repository:",
              options: [
                {
                  id: "fix-repo-v137",
                  label: formatRepoSwitchCommand("v1.37"),
                  detail: "Point /etc/apt/sources.list.d/kubernetes.list at pkgs.k8s.io v1.37 and run apt update",
                },
                {
                  id: "retry-apt-update-only",
                  label: "sudo apt-get update && sudo apt-get install -y kubeadm='1.37.3-*'",
                  detail: "Retry apt update without editing kubernetes.list",
                },
                {
                  id: "use-legacy-apt-repo",
                  label:
                    "echo 'deb https://apt.kubernetes.io/ kubernetes-xenial main' | sudo tee /etc/apt/sources.list.d/kubernetes.list && sudo apt update",
                  detail: "Switch to the legacy apt.kubernetes.io repository",
                },
                {
                  id: "use-v138-repo",
                  label: formatRepoSwitchCommand("v1.38"),
                  detail: "Point at the v1.38 repository instead",
                },
              ],
            },
            at,
            events,
          );
          return;
        }

        const pkgs = step.isControlPlane ? "kubeadm" : "kubeadm kubectl";
        const installSpecs = step.isControlPlane
          ? `kubeadm='${this.toVersion}-*'`
          : `kubeadm='${this.toVersion}-*' kubectl='${this.toVersion}-*'`;
        const cmd = step.skipHold
          ? `sudo apt-mark unhold ${pkgs} && sudo apt-get update && sudo apt-get install -y ${installSpecs}`
          : `sudo apt-mark unhold ${pkgs} && sudo apt-get update && sudo apt-get install -y ${installSpecs} && sudo apt-mark hold ${pkgs}`;

        this.setActiveShellActivity(step.targetNodeId, `admin shell: apt install ${pkgs}`);
        this.appendCommand(at, step.shellNodeId, cmd);
        this.setCaption(
          KUBERNETES_CAPTIONS.aptInstallKubeadm(node.name, this.toVersion, !step.skipHold),
          at,
          events,
        );
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.aptUpgradeSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "kubeadm-version": {
        this.setActiveShellActivity("cp-0", "admin shell: kubeadm version");
        this.appendCommand(at, "cp-0", "kubeadm version");
        this.appendOutput(
          at,
          `kubeadm version: &version.Info{Major:"1", Minor:"${this.toVersion.split(".")[1] ?? "37"}", GitVersion:"v${this.toVersion}"}`,
        );
        this.setCaption(KUBERNETES_CAPTIONS.kubeadmVersion("cp-0", this.toVersion), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.kubeadmVersionSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "upgrade-plan": {
        // Scenario 3: Trying to skip a minor (1.35.11 -> 1.37.3)
        if (
          this.scenarioId === "skip-minor-version" &&
          !this.minorSkipTriggered &&
          !this.minorSkipRecovered
        ) {
          this.minorSkipTriggered = true;
          this.setActiveShellActivity("cp-0", "admin shell: kubeadm upgrade apply v1.37.3");
          this.appendCommand(at, "cp-0", "sudo kubeadm upgrade apply v1.37.3");
          this.appendOutput(
            at,
            [
              "[preflight] Running pre-flight checks.",
              "[upgrade/config] Reading configuration from the cluster...",
              formatMinorSkipError("v1.37.3"),
            ],
            "error",
          );
          this.fireAlert(
            {
              id: "kubeadm-minor-skip-blocked",
              name: "KubeadmVersionSkewBlocked",
              severity: "critical",
              message: formatMinorSkipError("v1.37.3"),
              firedAtSimSeconds: at,
              nodeId: "cp-0",
            },
            events,
          );
          this.stalled = true;
          this.setCaption(KUBERNETES_CAPTIONS.minorSkipBlocked(this.fromVersion, "v1.37.3"), at, events);
          // Re-queue upgrade-plan so after picking 1.36.7 it runs plan for 1.36.7 cleanly.
          this.stepQueue.unshift(step);
          this.openDecision(
            {
              id: "fix-minor-skip",
              style: "command",
              shellPrompt: shellPromptFor("cp-0"),
              prompt:
                "Cluster is on v1.35.11 and kubeadm refused v1.37.3 (minor skip). Choose how to proceed:",
              options: [
                {
                  id: "upgrade-136-first",
                  label: `${formatRepoSwitchCommand("v1.36")} && sudo apt-mark unhold kubeadm && sudo apt-get install -y --allow-downgrades kubeadm='1.36.7-*' && sudo apt-mark hold kubeadm`,
                  detail: "Step one minor at a time: upgrade 1.35.11 → 1.36.7 first (then 1.36 → 1.37)",
                },
                {
                  id: "try-force-skip",
                  label: "sudo kubeadm upgrade apply v1.37.3 --force",
                  detail: "Pass --force to try bypassing the 1-minor limit",
                },
                {
                  id: "try-138-prerelease",
                  label: "sudo kubeadm upgrade apply v1.38.0-rc.0",
                  detail: "Try jumping straight to v1.38.0-rc.0",
                },
              ],
            },
            at,
            events,
          );
          return;
        }

        this.setActiveShellActivity("cp-0", "admin shell: kubeadm upgrade plan");
        this.appendCommand(at, "cp-0", "sudo kubeadm upgrade plan");
        this.appendOutput(
          at,
          formatUpgradePlanOutput({
            fromVersion: this.fromVersion,
            toVersion: this.toVersion,
            etcdFrom: this.etcdFromVersion,
            etcdTo: this.etcdToVersion,
            corednsFrom: this.corednsFromVersion,
            corednsTo: this.corednsToVersion,
            nodes: this.cluster.nodes,
          }),
        );
        this.setCaption(KUBERNETES_CAPTIONS.upgradePlan(this.fromVersion, this.toVersion), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.upgradePlanSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "upgrade-apply": {
        this.emitLifecycleChange(node, "updating", at, events);
        node.targetVersion = this.toVersion;
        node.progress = 0;
        this.setActiveShellActivity("cp-0", `admin shell: kubeadm upgrade apply v${this.toVersion}`);
        if (step.recoveryForceFirst) {
          this.appendCommand(at, "cp-0", `sudo kubeadm upgrade apply v${this.fromVersion} --force`);
          this.appendOutput(
            at,
            `[upgrade] Recovered control plane state on v${this.fromVersion}; now re-running upgrade apply v${this.toVersion}.`,
          );
        }
        this.appendCommand(at, "cp-0", `sudo kubeadm upgrade apply v${this.toVersion}`);
        this.appendOutput(at, [
          `[upgrade/config] Reading configuration from the cluster...`,
          `[preflight] Running pre-flight checks.`,
          `[upgrade] Running cluster health checks`,
          `[upgrade] Are you sure you want to proceed? [y/N]: y`,
        ]);
        this.setCaption(KUBERNETES_CAPTIONS.upgradeApplyPreflight(this.toVersion), at, events);

        const totalApplyDuration =
          this.timings.upgradeApplyPreflightSeconds +
          this.timings.upgradeApplyImagePullSeconds +
          this.timings.etcdUpgradeSeconds +
          this.timings.staticPodCp0Seconds * 3 +
          30;
        this.activeStep = {
          step,
          elapsed: 0,
          duration: totalApplyDuration,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "upgrade-node-cp": {
        this.emitLifecycleChange(node, "updating", at, events);
        node.targetVersion = this.toVersion;
        node.progress = 0;
        this.setActiveShellActivity(node.id, "admin shell: kubeadm upgrade node");
        this.appendCommand(at, node.id, "sudo kubeadm upgrade node");
        this.appendOutput(at, [
          "[preflight] Running pre-flight checks.",
          `[upgrade/control-plane] Upgrading your Static Pod-hosted control plane instance to version "v${this.toVersion}"...`,
        ]);
        this.setCaption(
          KUBERNETES_CAPTIONS.upgradeNodeCp(node.name, Boolean(step.isLastCp), this.toVersion),
          at,
          events,
        );
        const totalCpNodeDuration =
          this.timings.etcdUpgradeSeconds +
          this.timings.staticPodOtherCpSeconds * 3 +
          (step.isLastCp ? this.timings.addonUpgradeSeconds : 15);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: totalCpNodeDuration,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "upgrade-node-worker": {
        this.emitLifecycleChange(node, "updating", at, events);
        // Keep schedulable unless the worker was already drained early (harmless variation).
        node.schedulable = !this.drainedEarlyNodes.has(node.id);
        node.targetVersion = this.toVersion;
        node.progress = 0;
        this.setActiveShellActivity(node.id, "admin shell: kubeadm upgrade node");
        this.appendCommand(at, node.id, "sudo kubeadm upgrade node");
        this.setCaption(KUBERNETES_CAPTIONS.upgradeNodeWorker(node.name), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.upgradeNodeWorkerSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "drain-node": {
        // Scenario 5: Drain flags (worker-0 has DaemonSets AND reports-batch emptyDir!)
        if (
          this.scenarioId === "drain-flags" &&
          step.targetNodeId === "worker-0" &&
          this.drainFlagsStep === 0
        ) {
          this.drainFlagsStep = 1;
          this.setActiveShellActivity("worker-0", "admin shell: kubectl drain worker-0");
          this.appendCommand(at, "cp-0", "kubectl drain worker-0");
          const dsRefs = this.getNodeDaemonSetPodRefs("worker-0");
          const firstEmptyDirRefs = this.getNodeEmptyDirPodRefs("worker-0");
          // kubectl drain reports every blocking filter at once.
          this.appendOutput(
            at,
            firstEmptyDirRefs.length > 0
              ? [formatDrainDaemonSetError(dsRefs), formatDrainEmptyDirError(firstEmptyDirRefs)]
              : formatDrainDaemonSetError(dsRefs),
            "error",
          );
          this.fireAlert(
            {
              id: "drain-daemonsets-refused",
              name: "DrainFlagsRequired",
              severity: "warning",
              message: formatDrainDaemonSetError(dsRefs),
              firedAtSimSeconds: at,
              nodeId: "worker-0",
            },
            events,
          );

          // In Walkthrough mode, also demonstrate the second exact error (--ignore-daemonsets alone -> emptyDir error)
          // before presenting the decision so presenters & tests always see both exact facts-file error lines!
          if (this.mode === "walkthrough") {
            this.drainFlagsStep = 2;
            const emptyDirRefs = this.getNodeEmptyDirPodRefs("worker-0");
            this.appendCommand(at, "cp-0", "kubectl drain worker-0 --ignore-daemonsets");
            this.appendOutput(at, formatDrainEmptyDirError(emptyDirRefs), "error");
            this.setCaption(KUBERNETES_CAPTIONS.drainFlagError("emptydir", "worker-0"), at, events);
          } else {
            this.setCaption(
              KUBERNETES_CAPTIONS.drainFlagError(firstEmptyDirRefs.length > 0 ? "both" : "daemonset", "worker-0"),
              at,
              events,
            );
          }

          this.stalled = true;
          this.stepQueue.unshift(step);
          this.openDecision(
            {
              id: "fix-drain-flags",
              style: "command",
              shellPrompt: shellPromptFor("cp-0"),
              prompt:
                this.drainFlagsStep === 2
                  ? "kubectl refused to drain worker-0 (DaemonSet pods AND reports-batch emptyDir). Choose the complete drain command:"
                  : "kubectl refused to drain worker-0 (DaemonSet pods and a Pod with an emptyDir volume). Choose the right drain command:",
              options: [
                {
                  id: "drain-both-flags",
                  label: "kubectl drain worker-0 --ignore-daemonsets --delete-emptydir-data",
                  detail: "Leave DaemonSet pods running and allow evicting emptyDir scratch pods",
                },
                {
                  id: "drain-ignore-ds-only",
                  label: "kubectl drain worker-0 --ignore-daemonsets",
                  detail: "Ignore DaemonSets only (no --delete-emptydir-data)",
                },
                {
                  id: "drain-disable-eviction",
                  label: "kubectl drain worker-0 --ignore-daemonsets --delete-emptydir-data --disable-eviction",
                  detail: "Bypass PodDisruptionBudgets with --disable-eviction",
                },
              ],
            },
            at,
            events,
          );
          return;
        }

        const hasEmptyDir = this.nodeHasEmptyDirPods(node.id);
        const useEmptyDir = step.includeEmptyDirFlag ?? hasEmptyDir;
        const disableEvicFlag = step.disableEviction ? " --disable-eviction" : "";
        const emptyDirFlag = useEmptyDir ? " --delete-emptydir-data" : "";
        const cmd = `kubectl drain ${node.name} --ignore-daemonsets${emptyDirFlag}${disableEvicFlag}`;

        this.emitLifecycleChange(node, "cordoned", at, events);
        this.emitLifecycleChange(node, "draining", at, events);
        this.setActiveShellActivity(node.id, `admin shell: kubectl drain ${node.name}`);
        this.appendCommand(at, "cp-0", cmd);
        this.appendOutput(at, `node/${node.name} cordoned`);
        this.setCaption(
          KUBERNETES_CAPTIONS.drainNode(node.name, Boolean(step.isControlPlane), useEmptyDir),
          at,
          events,
        );

        // Immediately run first eviction attempt.
        const drainRes = evictDrainablePods(node.id, at, this.cluster, this.timings, events, {
          skipWorkloadIds: DAEMONSET_IDS,
          disableEviction: Boolean(step.disableEviction),
        });
        for (const podId of drainRes.evictedPodIds) {
          this.appendOutput(
            at,
            step.disableEviction ? `pod/${podId} deleted` : `evicting pod ${podId}`,
          );
        }
        if (drainRes.blocked.length > 0) {
          for (const b of drainRes.blocked) {
            const ns = KUBERNETES_WORKLOAD_NAMESPACES[b.workloadId] ?? "default";
            this.appendOutput(at, formatDrainPdbRetryLine(b.podId, ns), "warning");
            events.push({
              type: "drain-blocked",
              at,
              nodeId: node.id,
              workloadId: b.workloadId,
              reason: b.reason,
            });
          }
        }

        this.activeStep = {
          step,
          elapsed: 0,
          duration: drainRes.complete ? 10 : 60,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: drainRes.blocked.length > 0 ? 1 : 0,
          drainBlockedEventEmitted: drainRes.blocked.length > 0,
        };
        break;
      }

      case "apt-kubelet": {
        this.emitLifecycleChange(node, "updating", at, events);
        node.targetVersion = this.toVersion;
        node.progress = 0;
        const includeKubectl = Boolean(step.isControlPlane);
        const pkgs = includeKubectl ? "kubelet kubectl" : "kubelet";
        const installSpecs = includeKubectl
          ? `kubelet='${this.toVersion}-*' kubectl='${this.toVersion}-*'`
          : `kubelet='${this.toVersion}-*'`;
        const cmd = `sudo apt-mark unhold ${pkgs} && sudo apt-get update && sudo apt-get install -y ${installSpecs} && sudo apt-mark hold ${pkgs}`;

        this.setActiveShellActivity(node.id, `admin shell: apt install ${pkgs}`);
        this.appendCommand(at, node.id, cmd);
        this.setCaption(
          KUBERNETES_CAPTIONS.aptInstallKubelet(node.name, this.toVersion, includeKubectl),
          at,
          events,
        );
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.aptUpgradeSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "restart-kubelet": {
        this.emitLifecycleChange(node, "not-ready", at, events);
        this.setActiveShellActivity(node.id, "admin shell: systemctl restart kubelet");
        this.appendCommand(at, node.id, "sudo systemctl daemon-reload && sudo systemctl restart kubelet");
        this.setCaption(KUBERNETES_CAPTIONS.restartKubelet(node.name, this.toVersion), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.kubeletRestartSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "uncordon-node": {
        this.setActiveShellActivity(node.id, `admin shell: kubectl uncordon ${node.name}`);
        this.appendCommand(at, "cp-0", `kubectl uncordon ${node.name}`);
        this.appendOutput(at, `node/${node.name} uncordoned`);
        this.emitLifecycleChange(node, "ready", at, events);
        this.setActiveShellActivity(node.id, `admin shell: kubectl uncordon ${node.name}`);
        this.setCaption(KUBERNETES_CAPTIONS.uncordonNode(node.name, this.toVersion), at, events);
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.uncordonSeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }

      case "verify-nodes": {
        this.setActiveShellActivity("cp-0", "admin shell: kubectl get nodes");
        this.appendCommand(at, "cp-0", "kubectl get nodes");
        this.appendOutput(
          at,
          formatKubectlGetNodesOutput(this.cluster.nodes, { defaultAgeSeconds: 145 * 86400 }),
        );
        this.setCaption(
          KUBERNETES_CAPTIONS.verifyComplete(
            this.fromVersion,
            this.toVersion,
            this.scenarioId === "skip-minor-version",
          ),
          at,
          events,
        );
        this.activeStep = {
          step,
          elapsed: 0,
          duration: this.timings.verifySeconds,
          subStage: 0,
          subElapsed: 0,
          drainRetryTimer: 0,
          drainBlockedCount: 0,
          drainBlockedEventEmitted: false,
        };
        break;
      }
    }
  }

  private tickActiveStep(dt: number, at: number, events: SimEvent[]): void {
    if (!this.activeStep) return;
    const state = this.activeStep;
    const { step } = state;
    const node = this.getNode(step.targetNodeId);
    state.elapsed += dt;
    state.subElapsed += dt;

    if (step.kind === "upgrade-apply") {
      this.tickUpgradeApply(state, node, at, events);
      return;
    }

    if (step.kind === "upgrade-node-cp") {
      this.tickUpgradeNodeCp(state, node, at, events);
      return;
    }

    if (step.kind === "drain-node") {
      this.tickDrainNode(state, node, dt, at, events);
      return;
    }

    if (node.lifecycle === "updating") {
      node.progress = Math.min(1, state.elapsed / Math.max(1, state.duration));
    }

    if (state.elapsed >= state.duration) {
      this.completeSimpleStep(step, node, at, events);
    }
  }

  private tickUpgradeApply(
    state: ActiveStepState,
    node: NodeState,
    at: number,
    events: SimEvent[],
  ): void {
    const cpMap = this.cpComponents.get("cp-0")!;
    const targetV = `v${this.toVersion}`;
    node.progress = Math.min(0.98, state.elapsed / Math.max(1, state.duration));

    // Sub-stages of kubeadm upgrade apply (v1.37.3 code):
    // 0: preflight & cluster health Job (<=60s) -> 1: image pre-pull -> 2: etcd first ->
    // 3: kube-apiserver (fault injected here in Scenario 6!) -> 4: kube-controller-manager ->
    // 5: kube-scheduler -> 6: certs/configs + addons skipped + SUCCESS
    if (state.subStage === 0 && state.subElapsed >= this.timings.upgradeApplyPreflightSeconds) {
      state.subStage = 1;
      state.subElapsed = 0;
      this.appendOutput(at, [
        "[upgrade/prepull] Pulling images required for setting up a Kubernetes cluster",
        "[upgrade/prepull] This might take a minute or two, depending on the speed of your internet connection",
      ]);
      return;
    }

    if (state.subStage === 1 && state.subElapsed >= this.timings.upgradeApplyImagePullSeconds) {
      state.subStage = 2;
      state.subElapsed = 0;
      cpMap.etcd.progressing = true;
      this.appendOutput(at, [
        `[upgrade/control-plane] Upgrading your static Pod-hosted control plane to version "v${this.toVersion}" (timeout: 5m0s)...`,
        `[upgrade/staticpods] Writing new Static Pod manifests to "/etc/kubernetes/tmp/kubeadm-upgraded-manifests${UPGRADED_MANIFESTS_SUFFIX}"`,
        ...staticPodUpgradeStartLines("etcd"),
      ]);
      this.setCaption(KUBERNETES_CAPTIONS.upgradeApplyEtcd("cp-0", this.etcdToVersion), at, events);
      return;
    }

    if (state.subStage === 2 && state.subElapsed >= this.timings.etcdUpgradeSeconds) {
      state.subStage = 3;
      state.subElapsed = 0;
      cpMap.etcd.version = this.etcdToVersion;
      cpMap.etcd.progressing = false;
      events.push({ type: "component-updated", at, componentId: "cp-0/etcd", version: this.etcdToVersion });

      cpMap["kube-apiserver"].progressing = true;
      this.appendOutput(at, [
        staticPodUpgradedLine("etcd"),
        "[upgrade/etcd] Waiting for etcd to become available",
        ...staticPodUpgradeStartLines("kube-apiserver"),
      ]);
      this.setCaption(
        KUBERNETES_CAPTIONS.upgradeApplyStaticPod("cp-0", "kube-apiserver", this.toVersion),
        at,
        events,
      );
      return;
    }

    if (state.subStage === 3) {
      // Scenario 6: kube-apiserver never becomes ready -> wait 5m0s (300s), then automatic rollback!
      if (
        this.scenarioId === "cp-component-fails" &&
        !this.cpComponentFaultInjected &&
        !this.cpComponentFixed
      ) {
        if (state.subElapsed >= this.timings.staticPodTimeoutSeconds) {
          this.cpComponentFaultInjected = true;
          cpMap["kube-apiserver"].progressing = false;
          cpMap["kube-apiserver"].degraded = true;
          cpMap["kube-apiserver"].available = false;

          this.appendOutput(
            at,
            [formatControlPlaneRollbackError("context deadline exceeded")],
            "error",
          );
          // Automatic rollback restores previous v1.36.7 manifest on cp-0.
          cpMap["kube-apiserver"].version = `v${this.fromVersion}`;
          cpMap["kube-apiserver"].available = true;
          cpMap["kube-apiserver"].degraded = true;
          markNodeDegraded(this.cluster, "cp-0", true);
          this.emitLifecycleChange(node, "ready", at, events);
          this.setActiveShellActivity("cp-0", "admin shell: cp-0 apiserver rollback recovery");

          this.fireAlert(
            {
              id: "cp-static-pod-timeout",
              name: "ControlPlaneStaticPodTimeout",
              severity: "critical",
              message:
                "cp-0 kube-apiserver timed out after 5m0s during upgrade apply; kubeadm rolled back manifests",
              firedAtSimSeconds: at,
              nodeId: "cp-0",
            },
            events,
          );

          this.stalled = true;
          this.activeStep = null;
          this.stepQueue.unshift(state.step);
          this.setCaption(KUBERNETES_CAPTIONS.cpComponentTimeoutRollback("kube-apiserver"), at, events);
          this.openDecision(
            {
              id: "fix-cp-component-timeout",
              style: "command",
              shellPrompt: shellPromptFor("cp-0"),
              prompt:
                "kubeadm automatically rolled back kube-apiserver after the 5m0s timeout. How do you recover?",
              options: [
                {
                  id: "fix-flag-and-rerun",
                  label: `kubectl -n kube-system edit cm kubeadm-config && sudo kubeadm upgrade apply v${this.toVersion}`,
                  detail: "Remove the invalid custom apiserver flag from kubeadm-config ConfigMap and re-run upgrade apply (idempotent)",
                },
                {
                  id: "force-recover-then-rerun",
                  label: `sudo kubeadm upgrade apply v${this.fromVersion} --force`,
                  detail: "Recover bad state on current version with --force, then remove flag & upgrade",
                },
                {
                  id: "reboot-cp0-blindly",
                  label: "sudo reboot",
                  detail: "Reboot cp-0 without fixing the apiserver config",
                },
                {
                  id: "skip-to-cp1",
                  label: "ssh cp-1 'sudo kubeadm upgrade node'",
                  detail: "Skip cp-0 and move on to cp-1",
                },
              ],
            },
            at,
            events,
          );
        }
        return;
      }

      if (state.subElapsed >= this.timings.staticPodCp0Seconds) {
        state.subStage = 4;
        state.subElapsed = 0;
        cpMap["kube-apiserver"].version = targetV;
        cpMap["kube-apiserver"].progressing = false;
        cpMap["kube-apiserver"].degraded = false;
        cpMap["kube-apiserver"].available = true;
        events.push({ type: "component-updated", at, componentId: "cp-0/kube-apiserver", version: targetV });

        cpMap["kube-controller-manager"].progressing = true;
        this.appendOutput(at, [
          staticPodUpgradedLine("kube-apiserver"),
          ...staticPodUpgradeStartLines("kube-controller-manager"),
        ]);
        this.setCaption(
          KUBERNETES_CAPTIONS.upgradeApplyStaticPod("cp-0", "kube-controller-manager", this.toVersion),
          at,
          events,
        );
      }
      return;
    }

    if (state.subStage === 4 && state.subElapsed >= this.timings.staticPodCp0Seconds) {
      state.subStage = 5;
      state.subElapsed = 0;
      cpMap["kube-controller-manager"].version = targetV;
      cpMap["kube-controller-manager"].progressing = false;
      events.push({
        type: "component-updated",
        at,
        componentId: "cp-0/kube-controller-manager",
        version: targetV,
      });

      cpMap["kube-scheduler"].progressing = true;
      this.appendOutput(at, [
        staticPodUpgradedLine("kube-controller-manager"),
        ...staticPodUpgradeStartLines("kube-scheduler"),
      ]);
      this.setCaption(
        KUBERNETES_CAPTIONS.upgradeApplyStaticPod("cp-0", "kube-scheduler", this.toVersion),
        at,
        events,
      );
      return;
    }

    if (state.subStage === 5 && state.subElapsed >= this.timings.staticPodCp0Seconds) {
      state.subStage = 6;
      state.subElapsed = 0;
      cpMap["kube-scheduler"].version = targetV;
      cpMap["kube-scheduler"].progressing = false;
      cpMap.upgraded = true;
      events.push({
        type: "component-updated",
        at,
        componentId: "cp-0/kube-scheduler",
        version: targetV,
      });

      this.appendOutput(at, [
        staticPodUpgradedLine("kube-scheduler"),
        formatUpgradeNodeCpSuccessLine(),
        `[upgrade] Backing up kubelet config file to /etc/kubernetes/tmp/kubeadm-kubelet-config-${BACKUP_TIMESTAMP}/config.yaml`,
        formatAddonsSkippedLine(["cp-1", "cp-2"]),
      ]);
      this.setCaption(KUBERNETES_CAPTIONS.upgradeApplyAddonsSkipped(["cp-1", "cp-2"]), at, events);
      return;
    }

    if (state.subStage === 6 && state.subElapsed >= 30) {
      this.appendOutput(at, formatUpgradeApplySuccessLines(this.toVersion));
      this.setCaption(KUBERNETES_CAPTIONS.upgradeApplySuccess(this.toVersion), at, events);
      this.emitLifecycleChange(node, "ready", at, events);
      this.setActiveShellActivity("cp-0", `admin shell: cp-0 control plane upgraded`);
      this.activeStep = null;
      this.completedStepsCount++;
      this.startNextStepOrGate(at, events);
    }
  }

  private tickUpgradeNodeCp(
    state: ActiveStepState,
    node: NodeState,
    at: number,
    events: SimEvent[],
  ): void {
    const cpMap = this.cpComponents.get(node.id)!;
    const targetV = `v${this.toVersion}`;
    node.progress = Math.min(0.98, state.elapsed / Math.max(1, state.duration));

    // Sub-stages: 0 -> etcd -> 1: apiserver -> 2: controller-manager -> 3: scheduler -> 4: addons (only on cp-2!)
    if (state.subStage === 0) {
      if (!cpMap.etcd.progressing) {
        cpMap.etcd.progressing = true;
        this.appendOutput(at, [
          `[upgrade/staticpods] Writing new Static Pod manifests to "/etc/kubernetes/tmp/kubeadm-upgraded-manifests${UPGRADED_MANIFESTS_SUFFIX}"`,
          ...staticPodUpgradeStartLines("etcd"),
        ]);
        this.setCaption(KUBERNETES_CAPTIONS.upgradeApplyEtcd(node.name, this.etcdToVersion), at, events);
      }
      if (state.subElapsed >= this.timings.etcdUpgradeSeconds) {
        state.subStage = 1;
        state.subElapsed = 0;
        cpMap.etcd.version = this.etcdToVersion;
        cpMap.etcd.progressing = false;
        events.push({ type: "component-updated", at, componentId: `${node.id}/etcd`, version: this.etcdToVersion });
        if (state.step.isLastCp) {
          events.push({ type: "component-updated", at, componentId: "etcd", version: this.etcdToVersion });
        }

        cpMap["kube-apiserver"].progressing = true;
        this.appendOutput(at, [
          staticPodUpgradedLine("etcd"),
          "[upgrade/etcd] Waiting for etcd to become available",
          ...staticPodUpgradeStartLines("kube-apiserver"),
        ]);
        this.setCaption(
          KUBERNETES_CAPTIONS.upgradeApplyStaticPod(node.name, "kube-apiserver", this.toVersion),
          at,
          events,
        );
      }
      return;
    }

    if (state.subStage === 1 && state.subElapsed >= this.timings.staticPodOtherCpSeconds) {
      state.subStage = 2;
      state.subElapsed = 0;
      cpMap["kube-apiserver"].version = targetV;
      cpMap["kube-apiserver"].progressing = false;
      events.push({ type: "component-updated", at, componentId: `${node.id}/kube-apiserver`, version: targetV });
      if (state.step.isLastCp) {
        events.push({ type: "component-updated", at, componentId: "kube-apiserver", version: targetV });
      }

      cpMap["kube-controller-manager"].progressing = true;
      this.appendOutput(at, [
        staticPodUpgradedLine("kube-apiserver"),
        ...staticPodUpgradeStartLines("kube-controller-manager"),
      ]);
      return;
    }

    if (state.subStage === 2 && state.subElapsed >= this.timings.staticPodOtherCpSeconds) {
      state.subStage = 3;
      state.subElapsed = 0;
      cpMap["kube-controller-manager"].version = targetV;
      cpMap["kube-controller-manager"].progressing = false;
      events.push({
        type: "component-updated",
        at,
        componentId: `${node.id}/kube-controller-manager`,
        version: targetV,
      });
      if (state.step.isLastCp) {
        events.push({
          type: "component-updated",
          at,
          componentId: "kube-controller-manager",
          version: targetV,
        });
      }

      cpMap["kube-scheduler"].progressing = true;
      this.appendOutput(at, [
        staticPodUpgradedLine("kube-controller-manager"),
        ...staticPodUpgradeStartLines("kube-scheduler"),
      ]);
      return;
    }

    if (state.subStage === 3 && state.subElapsed >= this.timings.staticPodOtherCpSeconds) {
      state.subStage = 4;
      state.subElapsed = 0;
      cpMap["kube-scheduler"].version = targetV;
      cpMap["kube-scheduler"].progressing = false;
      cpMap.upgraded = true;
      events.push({ type: "component-updated", at, componentId: `${node.id}/kube-scheduler`, version: targetV });

      if (state.step.isLastCp) {
        events.push({ type: "component-updated", at, componentId: "kube-scheduler", version: targetV });
        this.addons.coredns.progressing = true;
        this.addons["kube-proxy"].progressing = true;
        this.appendOutput(at, [staticPodUpgradedLine("kube-scheduler"), formatUpgradeNodeCpSuccessLine()]);
      } else {
        this.appendOutput(at, [
          staticPodUpgradedLine("kube-scheduler"),
          formatUpgradeNodeCpSuccessLine(),
          formatAddonsSkippedLine(["cp-2"]),
        ]);
      }
      return;
    }

    const finalWait = state.step.isLastCp ? this.timings.addonUpgradeSeconds : 15;
    if (state.subStage === 4 && state.subElapsed >= finalWait) {
      if (state.step.isLastCp) {
        this.addons.coredns.version = this.corednsToVersion;
        this.addons.coredns.progressing = false;
        this.addons["kube-proxy"].version = targetV;
        this.addons["kube-proxy"].progressing = false;
        this.clusterVersion = this.toVersion;
        events.push(
          { type: "component-updated", at, componentId: "coredns", version: this.corednsToVersion },
          { type: "component-updated", at, componentId: "kube-proxy", version: targetV },
        );
        this.appendOutput(at, [
          // Verbatim (cmd/kubeadm/app/phases/addons/{dns,proxy}): no version is printed.
          "[addons] Applied essential addon: CoreDNS",
          "[addons] Applied essential addon: kube-proxy",
        ]);
        this.setCaption(
          KUBERNETES_CAPTIONS.addonsUpgraded(this.corednsToVersion, this.toVersion),
          at,
          events,
        );
      }

      this.emitLifecycleChange(
        node,
        this.drainedEarlyNodes.has(node.id) ? "cordoned" : "ready",
        at,
        events,
      );
      this.setActiveShellActivity(node.id, `admin shell: ${node.name} control plane upgraded`);
      this.activeStep = null;
      this.completedStepsCount++;
      this.startNextStepOrGate(at, events);
    }
  }

  private tickDrainNode(
    state: ActiveStepState,
    node: NodeState,
    dt: number,
    at: number,
    events: SimEvent[],
  ): void {
    state.drainRetryTimer += dt;
    const drainRes = evictDrainablePods(node.id, at, this.cluster, this.timings, events, {
      skipWorkloadIds: DAEMONSET_IDS,
      disableEviction: Boolean(state.step.disableEviction),
    });

    for (const podId of drainRes.evictedPodIds) {
      this.appendOutput(
        at,
        state.step.disableEviction ? `pod/${podId} deleted` : `evicting pod ${podId}`,
      );
    }

    if (drainRes.complete) {
      this.resolveAlert("drain-blocked-pdb", at, events);
      markNodeDegraded(this.cluster, node.id, false);
      this.appendOutput(at, `node/${node.name} drained`);
      this.activeStep = null;
      this.completedStepsCount++;
      this.startNextStepOrGate(at, events);
      return;
    }

    // Exact 5s retry loop when blocked by a PDB (Scenario 4)
    if (
      drainRes.blocked.length > 0 &&
      state.drainRetryTimer >= this.timings.drainRetryIntervalSeconds
    ) {
      state.drainRetryTimer -= this.timings.drainRetryIntervalSeconds;
      state.drainBlockedCount++;

      for (const b of drainRes.blocked) {
        const ns = KUBERNETES_WORKLOAD_NAMESPACES[b.workloadId] ?? "default";
        this.appendOutput(at, formatDrainPdbRetryLine(b.podId, ns), "warning");
        if (!state.drainBlockedEventEmitted) {
          state.drainBlockedEventEmitted = true;
          events.push({
            type: "drain-blocked",
            at,
            nodeId: node.id,
            workloadId: b.workloadId,
            reason: b.reason,
          });
        }
      }

      if (!state.pdbPrompted && state.drainBlockedCount >= 3) {
        state.pdbPrompted = true;
        markNodeDegraded(this.cluster, node.id, true);
        this.fireAlert(
          {
            id: "drain-blocked-pdb",
            name: "PodDisruptionBudgetAtLimit",
            severity: "warning",
            message: formatDrainPdbRetryLine("postgres-0", "default"),
            firedAtSimSeconds: at,
            nodeId: node.id,
          },
          events,
        );
        this.stalled = true;
        this.setCaption(KUBERNETES_CAPTIONS.drainBlockedByPdb(node.name), at, events);
        this.openDecision(
          {
            id: "resolve-pdb-drain",
            style: "command",
            shellPrompt: shellPromptFor("cp-0"),
            prompt:
              `kubectl drain ${node.name} is retrying every 5s (HTTP 429): postgres (1 replica, minAvailable: 1) blocks eviction. Choose a fix:`,
            options: [
              {
                id: "scale-postgres-2",
                label: "kubectl scale statefulset postgres --replicas=2",
                detail: "Add a second replica so postgres-0 evicts with zero outage (recommended)",
              },
              {
                id: "relax-pdb-min0",
                label: `kubectl patch pdb postgres-pdb --type=merge -p '{"spec":{"minAvailable":0}}'`,
                detail: "Temporarily relax the PDB to minAvailable: 0 (brief postgres outage)",
              },
              {
                id: "bypass-disable-eviction",
                label: `kubectl drain ${node.name} --ignore-daemonsets${this.nodeHasEmptyDirPods(node.id) ? " --delete-emptydir-data" : ""} --disable-eviction`,
                detail: "Delete pods directly bypassing PDBs (--disable-eviction: outage + mistake)",
              },
            ],
          },
          at,
          events,
        );
      }
    }
  }

  private completeSimpleStep(
    step: QueuedStep,
    node: NodeState,
    at: number,
    events: SimEvent[],
  ): void {
    switch (step.kind) {
      case "precheck-etcd-backup": {
        this.etcdBackupTaken = true;
        this.appendOutput(at, "Snapshot saved at snapshot.db");
        break;
      }

      case "apt-kubeadm": {
        const pkgs = step.isControlPlane ? "kubeadm" : "kubeadm kubectl";
        this.appendOutput(at, [
          `Setting up kubeadm (${this.toVersion}-1.1) ...`,
          ...(step.isControlPlane ? [] : [`Setting up kubectl (${this.toVersion}-1.1) ...`]),
          ...(step.skipHold ? [] : [`${pkgs} set on hold.`]),
        ]);
        break;
      }

      case "upgrade-node-worker": {
        this.appendOutput(at, formatUpgradeNodeWorkerLines());
        this.emitLifecycleChange(
          node,
          this.drainedEarlyNodes.has(node.id) ? "cordoned" : "ready",
          at,
          events,
        );
        this.setActiveShellActivity(node.id, `admin shell: ${node.name} kubelet config updated`);
        break;
      }

      case "apt-kubelet": {
        const includeKubectl = Boolean(step.isControlPlane);
        this.appendOutput(at, [
          `Setting up kubelet (${this.toVersion}-1.1) ...`,
          ...(includeKubectl ? [`Setting up kubectl (${this.toVersion}-1.1) ...`] : []),
          includeKubectl ? "kubelet kubectl set on hold." : "kubelet set on hold.",
        ]);
        break;
      }

      case "restart-kubelet": {
        // Scenario 7: worker-0 kubelet won't start due to removed 1.37 cAdvisor flag!
        if (
          this.scenarioId === "kubelet-wont-start" &&
          step.targetNodeId === "worker-0" &&
          !this.kubeletFaultInjected &&
          !this.kubeletFaultFixed
        ) {
          this.kubeletFaultInjected = true;
          markNodeDegraded(this.cluster, "worker-0", true);
          this.emitLifecycleChange(node, "failed", at, events);
          node.activity = "kubelet failed to start (removed cAdvisor flag)";
          this.appendCommand(at, "worker-0", "sudo systemctl status kubelet --no-pager");
          this.appendOutput(
            at,
            [
              "● kubelet.service - kubelet: The Kubernetes Node Agent",
              "     Active: activating (auto-restart) (Result: exit-code)",
            ],
            "error",
          );
          this.appendCommand(at, "worker-0", "sudo journalctl -xeu kubelet -n 10 --no-pager");
          this.appendOutput(
            at,
            [
              // kubelet v1.37.3 (cmd/kubelet/app/server.go) + CHANGELOG-1.37: removed cAdvisor flags are unknown flags now.
              `worker-0 kubelet[2211]: E1207 12:31:10.482113    2211 run.go:72] "command failed" err="failed to parse kubelet flag: unknown flag: --${REMOVED_CADVISOR_FLAG}"`,
              "worker-0 systemd[1]: kubelet.service: Main process exited, code=exited, status=1/FAILURE",
            ],
            "error",
          );
          this.fireAlert(
            {
              id: "kubelet-start-failed",
              name: "KubeletStartFailed",
              severity: "critical",
              message:
                "worker-0 kubelet failed to start on v1.37.3 (removed cAdvisor flag in kubelet config)",
              firedAtSimSeconds: at,
              nodeId: "worker-0",
            },
            events,
          );
          this.stalled = true;
          this.activeStep = null;
          this.stepQueue.unshift(step);
          this.setCaption(KUBERNETES_CAPTIONS.kubeletFailedToStart("worker-0"), at, events);
          this.openDecision(
            {
              id: "fix-kubelet-start",
              style: "command",
              shellPrompt: shellPromptFor("worker-0"),
              prompt:
                "worker-0 is NotReady: kubelet exited because a removed 1.37 cAdvisor flag is still set. Choose the fix:",
              options: [
                {
                  id: "remove-cadvisor-flag",
                  label:
                    "sudo editor /etc/default/kubelet && sudo systemctl daemon-reload && sudo systemctl restart kubelet",
                  detail: "Remove the deprecated 1.37 cAdvisor flag from kubelet config and restart kubelet",
                },
                {
                  id: "inspect-journalctl",
                  label: "sudo journalctl -xeu kubelet -n 30 --no-pager",
                  detail: "Inspect more kubelet logs before editing (harmless diagnostic)",
                },
                {
                  id: "uncordon-broken-node",
                  label: "ssh cp-0 'kubectl uncordon worker-0'",
                  detail: "Uncordon worker-0 from cp-0 while kubelet is still down",
                },
                {
                  id: "reboot-worker0",
                  label: "sudo reboot",
                  detail: "Reboot worker-0 without removing the deprecated flag",
                },
              ],
            },
            at,
            events,
          );
          return;
        }

        // Kubelet restarts cleanly in-place — NO OS reboot or POST!
        node.version = this.toVersion;
        node.targetVersion = undefined;
        markNodeDegraded(this.cluster, node.id, false);
        events.push({ type: "node-version", at, nodeId: node.id, version: this.toVersion });
        this.emitLifecycleChange(node, "cordoned", at, events);
        this.setActiveShellActivity(node.id, `admin shell: kubelet active (v${this.toVersion})`);
        break;
      }

      case "uncordon-node": {
        this.emitLifecycleChange(node, "ready", at, events);
        // Check if a whole update group just finished.
        const group = this.cluster.groups.find((g) => g.id === node.groupId);
        if (group) {
          const allDone = group.nodeIds.every((nid) => {
            const n = this.getNode(nid);
            return n.version === this.toVersion && n.lifecycle === "ready";
          });
          if (allDone) {
            events.push({ type: "group-updated", at, groupId: group.id });
          }
        }
        break;
      }

      default:
        break;
    }

    this.activeStep = null;
    this.completedStepsCount++;
    this.startNextStepOrGate(at, events);
  }

  // ---------------------------------------------------------------------------
  // Simulation interface: advance, nextStep, act, score
  // ---------------------------------------------------------------------------

  advance(simSeconds: number): SimEvent[] {
    if (this.finished || this.stalled || this.pendingDecision) return [];
    if (!Number.isFinite(simSeconds) || simSeconds <= 0) return [];

    const events: SimEvent[] = [];
    let remaining = simSeconds;

    while (remaining > 0 && !this.finished && !this.stalled && !this.pendingDecision) {
      const dt = Math.min(remaining, 5);
      remaining -= dt;
      const now = this.clock.advance(dt);

      stepPods(dt, now, this.cluster, this.timings, events, this.rng);
      this.availability.record(dt, this.cluster.workloads);

      if (!this.activeStep) {
        this.startNextStepOrGate(now, events);
      } else {
        this.tickActiveStep(dt, now, events);
      }
    }

    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished || this.stalled || this.pendingDecision) return [];

    const collected: SimEvent[] = [];
    const startStepCount = this.completedStepsCount;
    const startLogLen = this.operationLog.length;

    const meaningfulTypes = new Set<SimEvent["type"]>([
      "phase-changed",
      "component-updated",
      "node-lifecycle",
      "node-version",
      "drain-blocked",
      "alert-fired",
      "decision-required",
      "caption",
      "finished",
    ]);

    for (let i = 0; i < 600; i++) {
      const batch = this.advance(5);
      collected.push(...batch);
      if (
        this.finished ||
        this.stalled ||
        this.pendingDecision ||
        this.completedStepsCount > startStepCount ||
        this.operationLog.length > startLogLen ||
        batch.some((e) => meaningfulTypes.has(e.type))
      ) {
        break;
      }
    }

    return collected;
  }

  act(action: PlayerAction): SimEvent[] {
    if (action.type !== "choose") return [];
    const decision = this.pendingDecision;
    if (!decision || decision.id !== action.decisionId) return [];

    const chosen = decision.options.find((o) => o.id === action.optionId);
    if (!chosen) return [];

    const at = this.clock.now;
    const events: SimEvent[] = [];
    const shellNode = decision.shellPrompt?.match(/admin@([^:]+):/)?.[1] ?? "cp-0";

    switch (decision.id) {
      case "gate-etcd-backup": {
        if (chosen.id === "worker-kubelet-first") {
          this.appendCommand(at, shellNode, chosen.label);
          this.appendOutput(
            at,
            "Refused by version-skew policy: kubelet must never be newer than kube-apiserver. Upgrade cp-0 control plane before any kubelet.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Attempted to upgrade worker-0 kubelet before the control plane (violates Kubernetes version-skew policy).",
            "Version skew violation: worker before control plane",
            "Per docs/kubernetes-upgrade-facts.md, kubelet must never be newer than kube-apiserver (it may be up to 3 minors older). Always upgrade control-plane nodes before any worker.",
          );
          this.setCaption(KUBERNETES_CAPTIONS.versionSkewWorkerFirst(), at, events);
          return events;
        }

        this.answeredGates.add("gate-etcd-backup");
        this.pendingDecision = undefined;

        if (chosen.id === "skip-etcd-backup") {
          this.skippedEtcdBackup = true;
          // Remove precheck-etcd-backup from queue (verify is auto-skipped).
          if (this.stepQueue[0]?.id === "precheck-etcd-backup") {
            this.stepQueue.shift();
            this.completedStepsCount++;
          }
          this.appendCommand(at, "cp-0", "# skipped etcdctl snapshot save");
          this.appendOutput(
            at,
            "WARNING: Proceeding without an etcd snapshot backup.",
            "warning",
          );
          this.recordMistake(
            decision.id,
            "Skipped etcdctl snapshot save before starting the upgrade.",
            "Skipped etcd backup",
            "Per docs/kubernetes-upgrade-facts.md, always back up etcd with etcdctl snapshot save and verify with etcdutl snapshot status before starting an upgrade.",
          );
          this.setCaption(KUBERNETES_CAPTIONS.etcdBackupSkipped(), at, events);
          this.startNextStepOrGate(at, events);
          return events;
        }

        // take-etcd-backup
        this.recordGoodDecision(
          "Took verified etcd snapshot before upgrade",
          "Backing up stacked etcd with etcdctl snapshot save and verifying with etcdutl snapshot status protects cluster state before changing manifests (docs/kubernetes-upgrade-facts.md).",
        );
        this.startNextStepOrGate(at, events);
        return events;
      }

      case "gate-repo-switch":
      case "fix-forgot-repo": {
        if (chosen.id === "switch-v138-prerelease" || chosen.id === "use-v138-repo") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "Pre-release rejected: v1.38 is not GA (v1.38.0-rc.0 only) and the pkgs.k8s.io v1.38 repository does not exist yet.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Tried to configure pkgs.k8s.io v1.38 pre-release repository (not GA / repo does not exist).",
            "Selected pre-release 1.38 repository",
            "Per docs/kubernetes-upgrade-facts.md, 1.38 is not released yet (v1.38.0-rc.0 is pre-release and the pkgs.k8s.io v1.38 repo does not exist). Stay on stable v1.37.",
          );
          this.setCaption(KUBERNETES_CAPTIONS.preReleaseRejected("v1.38.0-rc.0"), at, events);
          return events;
        }

        if (chosen.id === "switch-legacy-repo" || chosen.id === "use-legacy-apt-repo") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "The legacy apt.kubernetes.io repository is frozen and does not contain v1.37 packages. Use pkgs.k8s.io/core:/stable:/v1.37/deb/.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Pointed apt at the frozen legacy apt.kubernetes.io repository instead of pkgs.k8s.io.",
            "Used frozen legacy apt.kubernetes.io repo",
            "Per docs/kubernetes-upgrade-facts.md, apt.kubernetes.io is frozen; Kubernetes packages live in per-minor pkgs.k8s.io repositories.",
          );
          return events;
        }

        if (chosen.id === "retry-apt-update-only") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "apt still cannot find kubeadm 1.37.3 because /etc/apt/sources.list.d/kubernetes.list still points at v1.36.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Retried apt-get update without switching kubernetes.list from v1.36 to v1.37.",
            "Retried apt without switching minor repo",
            "Per docs/kubernetes-upgrade-facts.md, each minor series has its own pkgs.k8s.io repo; kubernetes.list must be edited before apt update.",
          );
          return events;
        }

        // Valid repo switch!
        this.answeredGates.add("gate-repo-switch");
        this.pendingDecision = undefined;
        this.stalled = false;
        this.resolveAlert("apt-repo-missing-version", at, events);
        this.recordGoodDecision(
          `Switched pkgs.k8s.io apt repository to ${minorSeriesOf(this.toVersion)}`,
          "Each minor Kubernetes version uses its own pkgs.k8s.io repository (/core:/stable:/v1.N/deb/), followed by apt update and apt-cache madison kubeadm (docs/kubernetes-upgrade-facts.md).",
        );

        if (decision.id === "fix-forgot-repo") {
          this.stepQueue.unshift({
            id: "repo-switch-cp-0-fix",
            kind: "repo-switch",
            phaseId: "repo-switch",
            shellNodeId: "cp-0",
            targetNodeId: "cp-0",
          });
        }
        this.startNextStepOrGate(at, events);
        return events;
      }

      case "gate-cp0-kubeadm": {
        if (chosen.id === "upgrade-worker-kubelet-early") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "Refused by version-skew policy: kubelet must never be newer than kube-apiserver. Upgrade cp-0 control plane first.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Tried to upgrade worker-0 kubelet before cp-0 control plane (version-skew violation).",
            "Version skew violation: worker kubelet before control plane",
            "Per docs/kubernetes-upgrade-facts.md, kubelet must never be newer than kube-apiserver. Always upgrade the control plane first.",
          );
          this.setCaption(KUBERNETES_CAPTIONS.versionSkewWorkerFirst(), at, events);
          return events;
        }

        if (chosen.id === "install-prerelease-138") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "v1.38.0-rc.0 is pre-release and not for production (the pkgs.k8s.io v1.38 repo does not exist yet).",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Attempted to install pre-release kubeadm 1.38.0-rc.0.",
            "Selected pre-release 1.38.0-rc.0",
            "Per docs/kubernetes-upgrade-facts.md, 1.38 is not GA yet (1.38.0-rc.0 is pre-release). Upgrade to stable 1.37.3.",
          );
          this.setCaption(KUBERNETES_CAPTIONS.preReleaseRejected("v1.38.0-rc.0"), at, events);
          return events;
        }

        this.answeredGates.add("gate-cp0-kubeadm");
        this.pendingDecision = undefined;

        if (chosen.id === "install-kubeadm-no-hold") {
          this.forgotAptHoldCount++;
          if (this.stepQueue[0]?.id === "apt-kubeadm-cp-0") {
            this.stepQueue[0]!.skipHold = true;
          }
          this.recordMistake(
            decision.id,
            "Forgot apt-mark hold kubeadm (mild: unattended upgrades could later bump Kubernetes packages unexpectedly).",
            "Forgot apt-mark hold on kubeadm",
            "Per docs/kubernetes-upgrade-facts.md, re-holding kubeadm/kubelet/kubectl prevents unattended apt upgrades from bumping Kubernetes packages out of order.",
          );
        } else {
          this.recordGoodDecision(
            "Upgraded and re-held kubeadm first on cp-0",
            "Upgrading kubeadm before kubeadm upgrade plan/apply and re-applying apt-mark hold follows the documented Ubuntu procedure (docs/kubernetes-upgrade-facts.md).",
          );
        }

        this.startNextStepOrGate(at, events);
        return events;
      }

      case "gate-cp0-apply": {
        if (chosen.id === "run-upgrade-apply-138") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "Pre-release v1.38.0-rc.0 is not for production (and higher than installed kubeadm v1.37.3, which is a fatal error).",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Attempted kubeadm upgrade apply v1.38.0-rc.0 (pre-release / higher than kubeadm minor).",
            "Targeted pre-release v1.38.0-rc.0",
            "Per docs/kubernetes-upgrade-facts.md, 1.38 is pre-release and upgrading to a minor higher than installed kubeadm is a fatal error.",
          );
          this.setCaption(KUBERNETES_CAPTIONS.preReleaseRejected("v1.38.0-rc.0"), at, events);
          return events;
        }

        if (chosen.id === "run-kubelet-before-apply") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "Refused by version-skew policy: kubelet must never be newer than kube-apiserver. Run kubeadm upgrade apply first.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Tried to upgrade cp-0 kubelet before running kubeadm upgrade apply (kubelet newer than apiserver).",
            "Upgraded kubelet before control plane",
            "Per docs/kubernetes-upgrade-facts.md, kubelet must never be newer than kube-apiserver; always run kubeadm upgrade apply before upgrading kubelet.",
          );
          this.setCaption(KUBERNETES_CAPTIONS.versionSkewWorkerFirst(), at, events);
          return events;
        }

        if (chosen.id === "run-upgrade-node-on-cp0") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "On the first control-plane node (cp-0), use 'kubeadm upgrade apply v1.37.3' so cluster configuration, kubelet config, and RBAC are uploaded first.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Ran kubeadm upgrade node instead of kubeadm upgrade apply on the first control-plane node (cp-0).",
            "Used upgrade node on first control-plane node",
            "Per docs/kubernetes-upgrade-facts.md, the first control-plane node runs 'kubeadm upgrade apply vX.Y.Z'; secondary control-plane nodes and workers run 'kubeadm upgrade node'.",
          );
          return events;
        }

        this.answeredGates.add("gate-cp0-apply");
        this.pendingDecision = undefined;
        this.recordGoodDecision(
          `Ran kubeadm upgrade apply v${this.toVersion} on cp-0`,
          "Upgraded etcd first, then apiserver, controller-manager, and scheduler with automatic certificate renewal and /etc/kubernetes/tmp backups (docs/kubernetes-upgrade-facts.md).",
        );
        this.startNextStepOrGate(at, events);
        return events;
      }

      case "fix-minor-skip": {
        if (chosen.id === "try-force-skip") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(at, formatMinorSkipError("v1.37.3"), "error");
          this.recordMistake(
            decision.id,
            "Tried --force to skip a minor version (1.35 → 1.37); kubeadm refuses even with --force.",
            "Attempted --force minor skip",
            "Per docs/kubernetes-upgrade-facts.md, kubeadm refuses to skip minors even with --force. Always upgrade 1.35 → 1.36 → 1.37 with a repo switch each time.",
          );
          return events;
        }

        if (chosen.id === "try-138-prerelease") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(at, formatMinorSkipError("v1.38.0-rc.0"), "error");
          this.recordMistake(
            decision.id,
            "Attempted pre-release v1.38.0-rc.0 from 1.35.11 (pre-release and skips multiple minors).",
            "Selected pre-release v1.38.0-rc.0",
            "Per docs/kubernetes-upgrade-facts.md, 1.38 is not released and kubeadm upgrades only 1 minor at a time.",
          );
          return events;
        }

        // Valid path: upgrade 1.35.11 -> 1.36.7 first!
        this.minorSkipRecovered = true;
        this.toVersion = KUBERNETES_LESSON_VERSIONS.skipScenarioValidTarget;
        this.etcdToVersion = KUBERNETES_LESSON_VERSIONS.etcdFromVersion;
        this.corednsToVersion = KUBERNETES_LESSON_VERSIONS.corednsFromVersion;
        for (const g of this.cluster.groups) {
          this.cluster.groupTargetVersions.set(g.id, this.toVersion);
        }
        this.pendingDecision = undefined;
        this.stalled = false;
        this.resolveAlert("kubeadm-minor-skip-blocked", at, events);
        this.appendCommand(at, "cp-0", chosen.label);
        this.appendOutput(at, [
          "Switched /etc/apt/sources.list.d/kubernetes.list to pkgs.k8s.io/core:/stable:/v1.36/deb/",
          "Setting up kubeadm (1.36.7-1.1) ...",
          "kubeadm set on hold.",
        ]);
        this.recordGoodDecision(
          "Stepped one minor at a time (1.35.11 → 1.36.7 first)",
          "Per docs/kubernetes-upgrade-facts.md, 1.35 → 1.37 requires two minor upgrades (1.35 → 1.36, then 1.36 → 1.37) with a repo switch each time.",
        );
        this.startNextStepOrGate(at, events);
        return events;
      }

      case "gate-cp1-order": {
        if (chosen.id === "cp1-kubelet-before-cp") {
          this.appendCommand(at, "cp-1", chosen.label);
          this.appendOutput(
            at,
            "Refused by version-skew policy: kubelet must never be newer than kube-apiserver. Run kubeadm upgrade node on cp-1 first.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Attempted to upgrade cp-1 kubelet before its control plane.",
            "Upgraded cp-1 kubelet before control plane",
            "Per docs/kubernetes-upgrade-facts.md, kubelet must never be newer than kube-apiserver.",
          );
          return events;
        }

        if (chosen.id === "cp1-upgrade-apply-again") {
          this.appendCommand(at, "cp-1", chosen.label);
          this.appendOutput(
            at,
            "Use 'kubeadm upgrade node' on secondary control-plane nodes (cp-1, cp-2), not 'kubeadm upgrade apply'.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Ran kubeadm upgrade apply on secondary control-plane node cp-1 instead of kubeadm upgrade node.",
            "Used upgrade apply on cp-1",
            "Per docs/kubernetes-upgrade-facts.md, secondary control-plane nodes use 'sudo kubeadm upgrade node' (no upgrade plan, no CNI step).",
          );
          return events;
        }

        this.answeredGates.add("gate-cp1-order");
        this.pendingDecision = undefined;

        if (chosen.id === "cp1-drain-first") {
          // Harmless variation! Allowed with ZERO penalty: drain cp-1 now, then run upgrade-node-cp-1.
          this.drainedEarlyNodes.add("cp-1");
          this.stepQueue.unshift({
            id: "drain-cp-1-early",
            kind: "drain-node",
            phaseId: "other-cp",
            shellNodeId: "cp-0",
            targetNodeId: "cp-1",
            isControlPlane: true,
            includeIgnoreDaemonsetsFlag: true,
          });
          this.recordGoodDecision(
            "Drained cp-1 before kubeadm upgrade node (valid variation)",
            "Draining a control-plane node before running kubeadm upgrade node is a harmless ordering variation — static Pods keep running and kubelet still upgrades after the control plane.",
          );
        } else {
          this.recordGoodDecision(
            "Ran kubeadm upgrade node on cp-1",
            "Secondary control-plane nodes use kubeadm upgrade node one at a time so 2-of-3 stacked etcd quorum holds (docs/kubernetes-upgrade-facts.md).",
          );
        }

        this.startNextStepOrGate(at, events);
        return events;
      }

      case "gate-worker0-node": {
        if (chosen.id === "worker0-upgrade-apply") {
          this.appendCommand(at, "worker-0", chosen.label);
          this.appendOutput(
            at,
            "Error: 'kubeadm upgrade apply' is only for the first control-plane node. Run 'sudo kubeadm upgrade node' on worker nodes.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Tried to run kubeadm upgrade apply on worker-0 instead of kubeadm upgrade node.",
            "Used upgrade apply on a worker node",
            "Per docs/kubernetes-upgrade-facts.md, worker nodes run 'sudo kubeadm upgrade node' to update local kubelet configuration.",
          );
          return events;
        }

        if (chosen.id === "worker0-reboot-directly") {
          this.appendCommand(at, "worker-0", chosen.label);
          this.appendOutput(
            at,
            "No OS reboot is needed for a kubeadm upgrade — only drain, upgrade kubelet, and restart kubelet.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Attempted an unnecessary OS reboot on worker-0 instead of kubeadm upgrade node + drain + kubelet restart.",
            "Unnecessary server reboot",
            "Per docs/kubernetes-upgrade-facts.md, kubeadm upgrades only kubeadm/kubelet/kubectl — no containerd, kernel, or OS step and no reboot is required.",
          );
          return events;
        }

        this.answeredGates.add("gate-worker0-node");
        this.pendingDecision = undefined;

        if (chosen.id === "worker0-drain-first") {
          // Harmless variation! Swap drain-worker-0 ahead of upgrade-node-worker-0 without penalty.
          this.drainedEarlyNodes.add("worker-0");
          const drainIdx = this.stepQueue.findIndex((s) => s.id === "drain-worker-0");
          if (drainIdx > 0) {
            const [drainStep] = this.stepQueue.splice(drainIdx, 1);
            this.stepQueue.unshift(drainStep!);
          }
          this.recordGoodDecision(
            "Drained worker-0 before kubeadm upgrade node (valid variation)",
            "Draining a worker before running kubeadm upgrade node is a harmless variation that still protects workloads before the kubelet upgrade.",
          );
        } else {
          this.recordGoodDecision(
            "Ran kubeadm upgrade node on worker-0",
            "On workers, kubeadm upgrade node skips prepull and control-plane phases and updates the local kubelet configuration (docs/kubernetes-upgrade-facts.md).",
          );
        }

        this.startNextStepOrGate(at, events);
        return events;
      }

      case "resolve-pdb-drain": {
        this.pendingDecision = undefined;
        this.stalled = false;
        this.appendCommand(at, "cp-0", chosen.label);

        if (chosen.id === "scale-postgres-2") {
          scaleWorkload("postgres", 2, at, this.cluster, this.timings, events, this.rng);
          this.appendOutput(at, "statefulset.apps/postgres scaled");
          this.recordGoodDecision(
            "Scaled postgres to 2 replicas to unblock drain with zero outage",
            "Adding a second replica satisfies minAvailable: 1 during eviction so postgres stays 100% available (docs/kubernetes-upgrade-facts.md).",
          );
        } else if (chosen.id === "relax-pdb-min0") {
          const pg = this.cluster.workloads.find((w) => w.id === "postgres");
          if (pg) {
            pg.disruption = { kind: "minAvailable", value: 0 };
          }
          this.appendOutput(at, "poddisruptionbudget.policy/postgres-pdb patched");
          this.recordGoodDecision(
            "Temporarily relaxed postgres PDB to minAvailable: 0",
            "Valid runbook fix when scaling isn't possible, at the cost of a brief postgres outage while the sole replica reschedules (docs/kubernetes-upgrade-facts.md).",
          );
        } else if (chosen.id === "bypass-disable-eviction") {
          if (this.activeStep) {
            this.activeStep.step.disableEviction = true;
          }
          this.appendOutput(
            at,
            "WARNING: --disable-eviction deletes pods directly and bypasses PodDisruptionBudgets (use with caution).",
            "warning",
          );
          this.recordMistake(
            decision.id,
            "Used --disable-eviction on worker-0 drain, bypassing postgres's PodDisruptionBudget and causing an outage.",
            "Used --disable-eviction to bypass PDB",
            "Per docs/kubernetes-upgrade-facts.md, --disable-eviction deletes instead of evicting and bypasses PDBs ('use with caution'). Prefer scaling the workload or explicitly relaxing the PDB.",
          );
          this.setCaption(
            KUBERNETES_CAPTIONS.drainBypassedWithDisableEviction("worker-0"),
            at,
            events,
          );
        }

        return events;
      }

      case "fix-drain-flags": {
        if (chosen.id === "drain-ignore-ds-only") {
          this.drainFlagsStep = 2;
          const emptyDirRefs = this.getNodeEmptyDirPodRefs("worker-0");
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(at, formatDrainEmptyDirError(emptyDirRefs), "error");
          this.setCaption(KUBERNETES_CAPTIONS.drainFlagError("emptydir", "worker-0"), at, events);
          // Re-prompt with updated prompt (no mistake if this was their first discovery in Challenge, or mild note).
          this.pendingDecision = {
            ...decision,
            prompt:
              "DaemonSets are ignored, but reports-batch uses an emptyDir scratch volume. Add the missing flag:",
          };
          return events;
        }

        this.pendingDecision = undefined;
        this.stalled = false;
        this.resolveAlert("drain-daemonsets-refused", at, events);

        if (chosen.id === "drain-disable-eviction") {
          if (this.stepQueue[0]?.id === "drain-worker-0") {
            this.stepQueue[0]!.disableEviction = true;
            this.stepQueue[0]!.includeEmptyDirFlag = true;
          }
          this.recordMistake(
            decision.id,
            "Added --disable-eviction unnecessarily during worker-0 drain (bypasses PDBs).",
            "Used --disable-eviction unnecessarily",
            "Per docs/kubernetes-upgrade-facts.md, --disable-eviction bypasses PodDisruptionBudgets and should not be used to handle DaemonSets or emptyDir pods.",
          );
        } else {
          if (this.stepQueue[0]?.id === "drain-worker-0") {
            this.stepQueue[0]!.includeEmptyDirFlag = true;
          }
          this.recordGoodDecision(
            "Passed --ignore-daemonsets and --delete-emptydir-data",
            "Per docs/kubernetes-upgrade-facts.md, --ignore-daemonsets leaves DaemonSet pods in place and --delete-emptydir-data acknowledges local scratch storage on reports-batch.",
          );
        }

        this.startNextStepOrGate(at, events);
        return events;
      }

      case "fix-cp-component-timeout": {
        if (chosen.id === "reboot-cp0-blindly") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "Rebooting cp-0 will not fix the invalid custom kube-apiserver flag in the upgrade config.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Rebooted cp-0 instead of removing the invalid apiserver flag and re-running kubeadm upgrade apply.",
            "Rebooted cp-0 instead of fixing config",
            "Per docs/kubernetes-upgrade-facts.md, kubeadm upgrade is idempotent: fix the bad config and re-run kubeadm upgrade apply (or use --force to recover state).",
          );
          return events;
        }

        if (chosen.id === "skip-to-cp1") {
          this.appendCommand(at, "cp-0", chosen.label);
          this.appendOutput(
            at,
            "Refused: cp-0 failed upgrade apply and was rolled back; fix cp-0 before upgrading cp-1.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Tried to skip a failed cp-0 upgrade apply and run kubeadm upgrade node on cp-1.",
            "Skipped failed cp-0 control-plane node",
            "Per docs/kubernetes-upgrade-facts.md, recover the first control-plane node (idempotent re-run or --force) before upgrading cp-1 and cp-2.",
          );
          return events;
        }

        this.cpComponentFixed = true;
        this.pendingDecision = undefined;
        this.stalled = false;
        markNodeDegraded(this.cluster, "cp-0", false);
        const cp0Map = this.cpComponents.get("cp-0")!;
        cp0Map["kube-apiserver"].degraded = false;
        cp0Map["kube-apiserver"].available = true;
        this.resolveAlert("cp-static-pod-timeout", at, events);

        if (chosen.id === "force-recover-then-rerun") {
          if (this.stepQueue[0]?.id === "upgrade-apply-cp-0") {
            this.stepQueue[0]!.recoveryForceFirst = true;
          }
          this.recordGoodDecision(
            "Recovered cp-0 with --force and re-ran kubeadm upgrade apply",
            "Per docs/kubernetes-upgrade-facts.md, 'sudo kubeadm upgrade apply --force' recovers a bad state without changing versions, and re-running kubeadm upgrade is idempotent.",
          );
        } else {
          this.appendCommand(at, "cp-0", "kubectl -n kube-system edit cm kubeadm-config");
          this.appendOutput(at, "configmap/kubeadm-config edited");
          this.recordGoodDecision(
            "Fixed apiserver config and re-ran idempotent kubeadm upgrade apply",
            "Per docs/kubernetes-upgrade-facts.md, kubeadm automatically rolls back failed static Pods from /etc/kubernetes/tmp and can be safely re-run after fixing the config.",
          );
        }

        this.startNextStepOrGate(at, events);
        return events;
      }

      case "fix-kubelet-start": {
        if (chosen.id === "inspect-journalctl") {
          this.appendCommand(at, "worker-0", chosen.label);
          this.appendOutput(
            at,
            [
              "kubelet[4128]: Error: failed to parse kubelet flags: deprecated cAdvisor flag removed in Kubernetes 1.37",
              `Tip: previous kubelet config was backed up to /etc/kubernetes/tmp/kubeadm-kubelet-config-${BACKUP_TIMESTAMP}/`,
            ],
            "info",
          );
          return events;
        }

        if (chosen.id === "uncordon-broken-node") {
          this.appendCommand(at, "worker-0", chosen.label);
          this.appendOutput(
            at,
            "node/worker-0 uncordoned, but worker-0 remains NotReady because kubelet is not running.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Uncordoned worker-0 while its kubelet was still failing to start.",
            "Uncordoned a NotReady node",
            "Per docs/kubernetes-upgrade-facts.md, diagnose kubelet with systemctl status kubelet / journalctl -xeu kubelet and get the node Ready before uncordoning.",
          );
          return events;
        }

        if (chosen.id === "reboot-worker0") {
          this.appendCommand(at, "worker-0", chosen.label);
          this.appendOutput(
            at,
            "After reboot, kubelet still fails to start because the removed 1.37 cAdvisor flag is still set in kubelet config.",
            "error",
          );
          this.recordMistake(
            decision.id,
            "Rebooted worker-0 without removing the deprecated 1.37 cAdvisor kubelet flag.",
            "Rebooted instead of fixing kubelet flag",
            "Per docs/kubernetes-upgrade-facts.md, Kubernetes 1.37 removed deprecated cAdvisor kubelet flags; the kubelet fails to start until those flags are removed.",
          );
          return events;
        }

        // Valid fix: remove removed cAdvisor flag & restart kubelet!
        this.kubeletFaultFixed = true;
        this.pendingDecision = undefined;
        this.stalled = false;
        this.resolveAlert("kubelet-start-failed", at, events);
        this.appendCommand(at, "worker-0", "sudo editor /etc/default/kubelet");
        this.recordGoodDecision(
          "Diagnosed and removed deprecated 1.37 cAdvisor kubelet flag",
          "Per docs/kubernetes-upgrade-facts.md, check systemctl status kubelet and journalctl -xeu kubelet when a kubelet fails to start after a 1.37 upgrade, remove deprecated cAdvisor flags, and restart kubelet.",
        );

        this.startNextStepOrGate(at, events);
        return events;
      }
    }

    return events;
  }

  score(): ScoreReport {
    const debrief: DebriefEntry[] = [
      {
        title: "Upgrade summary (docs/kubernetes-upgrade-facts.md)",
        body:
          `Ran a manual kubeadm upgrade on Ubuntu (apt) from v${this.fromVersion} to v${this.toVersion} ` +
          `in ${formatSimDuration(this.clock.now)} with zero OS reboots. ` +
          `Control-plane nodes upgraded strictly one at a time (stacked etcd quorum 2 of 3), addons ` +
          `(CoreDNS ${this.corednsToVersion}, kube-proxy v${this.toVersion}) upgraded on the final control-plane node, ` +
          `and workers drained one at a time while preserving DaemonSets.`,
      },
      ...this.decisionLog,
    ];

    if (this.etcdBackupTaken && !this.skippedEtcdBackup && this.decisionLog.length === 0) {
      debrief.push({
        title: "Verified prerequisites & clean order",
        body:
          "Verified certificate expiration, saved and checked an etcd snapshot with etcdctl/etcdutl, " +
          "switched pkgs.k8s.io apt repos, held Kubernetes packages with apt-mark hold, and kept kubelet <= kube-apiserver throughout.",
      });
    }

    if (this.forgotAptHoldCount > 0) {
      debrief.push({
        title: "Package hold hygiene",
        body:
          "Always run 'sudo apt-mark hold kubeadm kubelet kubectl' after installing target versions so " +
          "unattended Ubuntu upgrades cannot bump Kubernetes packages unexpectedly (docs/kubernetes-upgrade-facts.md).",
      });
    }

    debrief.push({
      title: "Post-upgrade cleanup reminder",
      body:
        "Clean up /etc/kubernetes/tmp/kubeadm-backup-* directories by hand once the cluster is verified " +
        "healthy (docs/kubernetes-upgrade-facts.md).",
    });

    // Mild time penalty if stalled or took > 2.5 hours sim time.
    const timePenalty = this.clock.now > 9000 ? Math.min(10, Math.floor((this.clock.now - 9000) / 600)) : 0;

    return this.availability.buildScoreReport({
      workloads: this.cluster.workloads,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes,
      debrief,
      finished: this.finished,
      timePenalty,
    });
  }
}
