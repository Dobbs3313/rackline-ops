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
  formatSimDuration,
  markNodeDegraded,
  type MistakeRecord,
  placeInitialPods,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
  SeededRng,
  selectBestNode,
  setNodeLifecycleState,
  SimClock,
} from "../../core";
import type {
  AlertState,
  BackupMarker,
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
  NodeState,
  PhaseInfo,
  PlatformVocabulary,
  PlayerAction,
  ScoreReport,
  SimEvent,
  Simulation,
  WorkloadState,
} from "../../core/contracts";
import {
  OPENSHIFT_DR_TIMING_SETTINGS,
  OPENSHIFT_DR_VERSIONS,
  POST_BACKUP_WORKLOADS,
  SCENARIO4_DELETED_WORKLOAD_IDS,
  type PostBackupWorkloadSpec,
} from "../../lessons/openshift-dr/cluster";
import { OPENSHIFT_OPERATOR_SPECS } from "../openshift/operators";
import { OPENSHIFT_VOCABULARY } from "../openshift/simulation";
import { DR_CAPTIONS } from "./captions";
import {
  ETCD_AVAILABLE_QUERY_CMD,
  ETCD_MEMBER_IDS,
  FORCE_REDEPLOY_CMD,
  NODE_INSTALLER_QUERY_CMD,
  PROMPTS,
  QUORUM_GUARD_OFF_CMD,
  QUORUM_GUARD_ON_CMD,
  formatBareMetalHostManifestSummary,
  formatClusterBackupAbortOutput,
  formatClusterBackupSuccessOutput,
  formatClusterRestoreOutput,
  formatCrictlEtcdPsOutput,
  formatDisableEtcdOutput,
  formatEtcdEndpointHealthOutput,
  formatEtcdMemberListTable,
  formatEtcdPodsOutput,
  formatMasterNodesOutput,
  formatProxyYamlOutput,
  formatQuorumRestoreOutput,
  formatWaitForStableClusterOutput,
} from "./outputFormatters";

export const OPENSHIFT_DR_VOCABULARY: PlatformVocabulary = {
  ...OPENSHIFT_VOCABULARY,
  workloadInstance: "Pod",
  operation: "Disaster Recovery",
};

export type OpenShiftDrTimingConfig = {
  -readonly [K in keyof typeof OPENSHIFT_DR_TIMING_SETTINGS]: number;
};

export const DEFAULT_OPENSHIFT_DR_TIMINGS: OpenShiftDrTimingConfig = {
  ...OPENSHIFT_DR_TIMING_SETTINGS,
};

export interface OpenShiftDrSimOptions {
  timings?: Partial<OpenShiftDrTimingConfig>;
}

const MAX_LOG_LINES = 200;

/** Subset of real OpenShift ClusterOperators from Lesson 1 most relevant to DR visibility. */
const DR_OPERATOR_IDS: readonly Id[] = [
  "etcd",
  "kube-apiserver",
  "kube-controller-manager",
  "kube-scheduler",
  "machine-api",
  "baremetal",
  "openshift-apiserver",
  "authentication",
  "ingress",
  "monitoring",
  "storage",
  "network",
  "dns",
  "machine-config",
];

/** Extra post-4h-backup workload in Scenario 4 to visualize restoring further back than needed. */
const SCENARIO4_OLDER_WORKLOAD: PostBackupWorkloadSpec = {
  id: "billing-sync",
  name: "billing-sync",
  kind: "app",
  replicas: 1,
  cpuPerReplica: 2,
  colorIndex: 3,
  sloTarget: 0.95,
  createdAtSimSeconds: -7200,
};

interface InternalEtcdMember {
  nodeId: Id;
  name: string;
  healthy: boolean;
  isLeader: boolean;
  removed: boolean;
  memberId: string;
}

interface PendingDecisionSpec {
  decision: Decision;
  /** Optional handler invoked when player picks an option. Returns true to resolve decision. */
  onChoose: (optionId: Id, events: SimEvent[]) => boolean;
}

interface SimStep {
  id: string;
  phaseId: Id;
  durationSeconds: number;
  /** Called once when the step begins. May emit events, logs, captions, or open a decision. */
  onStart?: (events: SimEvent[]) => void;
  /** Called every tick while step is active with elapsed/duration in [0, 1]. */
  onTick?: (dt: number, elapsed: number, duration: number, events: SimEvent[]) => void;
  /** Called once when the step finishes (elapsed >= duration). */
  onComplete?: (events: SimEvent[]) => void;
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

function buildDrOperators(version: string): ComponentState[] {
  const specsById = new Map(OPENSHIFT_OPERATOR_SPECS.map((s) => [s.id, s]));
  const result: ComponentState[] = [];
  for (const id of DR_OPERATOR_IDS) {
    const spec = specsById.get(id);
    if (!spec) continue;
    result.push({
      id: spec.id,
      name: spec.name,
      group: `Runlevel ${spec.runlevel}`,
      version,
      available: true,
      progressing: false,
      degraded: false,
    });
  }
  return result;
}

function getPhasesForScenario(scenarioId: Id): PhaseInfo[] {
  switch (scenarioId) {
    case "routine-backup":
      return [
        { id: "pre-checks", label: "Pre-checks" },
        { id: "backup-attempt", label: "Progressing Abort" },
        { id: "backup-run", label: "cluster-backup.sh" },
        { id: "off-cluster", label: "Off-cluster Copy" },
      ];
    case "one-cp-dies":
      return [
        { id: "detect", label: "Detect Fault" },
        { id: "backup", label: "Backup First" },
        { id: "remove-member", label: "Remove & Guard" },
        { id: "reprovision", label: "BMH Re-provision" },
        { id: "verify", label: "Guard On & Verify" },
      ];
    case "two-cp-die":
      return [
        { id: "quorum-lost", label: "Quorum Lost" },
        { id: "quorum-restore", label: "quorum-restore.sh" },
        { id: "recreate-cps", label: "Recreate cp-1..2" },
        { id: "wait-stable", label: "Wait Stable" },
      ];
    case "critical-deletion-restore":
      return [
        { id: "incident", label: "Critical Deletion" },
        { id: "disable-etcd", label: "disable-etcd.sh" },
        { id: "cluster-restore", label: "cluster-restore.sh" },
        { id: "stabilize", label: "Guard & Stabilize" },
      ];
    case "wrong-backup-traps":
      return [
        { id: "audit-backups", label: "Audit Backups" },
        { id: "single-host", label: "Single-Host Backup" },
        { id: "off-cluster", label: "Off-cluster Storage" },
      ];
    case "wrong-procedure-traps":
      return [
        { id: "choose-path", label: "Quorum Intact" },
        { id: "replace-member", label: "Safe Replacement" },
        { id: "quorum-guard", label: "Re-enable Guard" },
        { id: "tech-preview", label: "Automated Backups" },
      ];
    default:
      return [{ id: "pre-checks", label: "Disaster Recovery" }];
  }
}

export class OpenShiftDrSimulation implements Simulation {
  readonly mode: Mode;
  private readonly lesson: LessonDefinition;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly timings: OpenShiftDrTimingConfig;

  private readonly cluster: CoreCluster;
  private readonly operators: ComponentState[];
  private readonly phases: PhaseInfo[];
  private currentPhaseId: Id;
  private finished = false;
  private stalled = false;

  private readonly members: InternalEtcdMember[];
  private backups: BackupMarker[] = [];
  private alerts: AlertState[] = [];
  private operationLog: LogLine[] = [];
  private caption: Caption;

  private readonly tracker: AvailabilityTracker;
  private totalTrackedSeconds = 0;
  private apiAvailableSeconds = 0;
  private mistakes: MistakeRecord[] = [];
  private dataLossPenalties = 0;
  private dataLossNotes: string[] = [];

  private pendingDecisionSpec: PendingDecisionSpec | null = null;
  private steps: SimStep[] = [];
  private currentStepIndex = -1;
  private currentStepElapsed = 0;
  private totalStepsPlanned = 1;

  // Scenario-specific state
  private quorumGuardDisabled = false;
  private selectedRestoreBackupId: Id = "bkp-1h";
  private s1ForcedDirty = false;
  private s4DeletedWorkloadsSaved: WorkloadState[] = [];
  private faultStartedAt: number | null = null;

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
    options: OpenShiftDrSimOptions = {},
  ) {
    this.lesson = lesson;
    this.scenarioId = scenarioId;
    this.mode = mode;
    this.rng = new SeededRng(seed);
    this.timings = { ...DEFAULT_OPENSHIFT_DR_TIMINGS, ...options.timings };

    const spec = cloneSpec(lesson.cluster);
    this.cluster = buildCoreCluster(spec);
    placeInitialPods(this.cluster, {}, this.rng);

    this.operators = buildDrOperators(OPENSHIFT_DR_VERSIONS.cluster);
    this.phases = getPhasesForScenario(scenarioId);
    this.currentPhaseId = this.phases[0]?.id ?? "pre-checks";

    this.members = [
      {
        nodeId: "cp-0",
        name: "cp-0",
        healthy: true,
        isLeader: true,
        removed: false,
        memberId: ETCD_MEMBER_IDS["cp-0"]!,
      },
      {
        nodeId: "cp-1",
        name: "cp-1",
        healthy: true,
        isLeader: false,
        removed: false,
        memberId: ETCD_MEMBER_IDS["cp-1"]!,
      },
      {
        nodeId: "cp-2",
        name: "cp-2",
        healthy: true,
        isLeader: false,
        removed: false,
        memberId: ETCD_MEMBER_IDS["cp-2"]!,
      },
    ];

    this.caption = DR_CAPTIONS.s1Start();

    // Configure scenario initial workloads/backups/steps
    this.configureScenario();

    this.tracker = new AvailabilityTracker(this.cluster.workloads);

    // Kick off step 0 so initial log / prompt / caption are ready on frame 0.
    const initEvents: SimEvent[] = [];
    this.startNextStep(initEvents);
  }

  // -------------------------------------------------------------------------
  // Public Simulation interface
  // -------------------------------------------------------------------------

  snapshot(): ClusterSnapshot {
    const datastore = this.buildDatastoreState();
    const overallProgress = this.computeOverallProgress();

    return {
      simSeconds: this.clock.now,
      platformId: "openshift-dr",
      platformName: "OpenShift",
      vocabulary: { ...OPENSHIFT_DR_VOCABULARY },
      fromVersion: this.lesson.cluster.fromVersion,
      toVersion: this.lesson.cluster.toVersion,
      clusterVersion: OPENSHIFT_DR_VERSIONS.cluster,
      phases: this.phases.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress,
      finished: this.finished,
      stalled: this.stalled,
      datacenter: cloneDatacenter(this.cluster),
      nodes: cloneNodes(this.cluster.nodes),
      workloads: cloneWorkloads(this.cluster.workloads),
      pods: clonePods(this.cluster.pods),
      components: this.operators.map((o) => ({ ...o })),
      groups: buildGroupStates(this.cluster),
      alerts: this.alerts.map((a) => ({ ...a })),
      caption: {
        ...this.caption,
        term: this.caption.term ? { ...this.caption.term } : undefined,
      },
      pendingDecision: this.pendingDecisionSpec
        ? {
            ...this.pendingDecisionSpec.decision,
            options: this.pendingDecisionSpec.decision.options.map((o) => ({ ...o })),
          }
        : undefined,
      operationLog: this.operationLog.map((l) => ({ ...l })),
      datastore,
      backups: this.backups.map((b) => ({ ...b })),
    };
  }

  advance(simSeconds: number): SimEvent[] {
    if (simSeconds <= 0 || this.finished || this.pendingDecisionSpec) {
      return [];
    }

    const events: SimEvent[] = [];
    let remaining = simSeconds;

    while (remaining > 0 && !this.finished && !this.pendingDecisionSpec) {
      const step = this.steps[this.currentStepIndex];
      if (!step) {
        this.finishSimulation(events);
        break;
      }

      const stepRemaining = Math.max(0, step.durationSeconds - this.currentStepElapsed);
      // Cap each micro-tick at 10s so intermediate alerts and progress updates stay crisp.
      const dt = Math.min(remaining, stepRemaining > 0 ? Math.min(10, stepRemaining) : 0);

      if (dt > 0) {
        this.clock.advance(dt);
        this.currentStepElapsed += dt;
        this.recordAvailability(dt);
        step.onTick?.(dt, this.currentStepElapsed, step.durationSeconds, events);
        remaining -= dt;
      }

      if (this.currentStepElapsed >= step.durationSeconds - 1e-9) {
        step.onComplete?.(events);
        if (this.pendingDecisionSpec || this.finished) {
          break;
        }
        this.startNextStep(events);
        if (step.durationSeconds === 0 && dt === 0) {
          // Guard against zero-duration loops
          continue;
        }
      }
    }

    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished || this.pendingDecisionSpec) {
      return [];
    }

    const events: SimEvent[] = [];
    const maxBudget = 12_000;
    let spent = 0;

    while (spent < maxBudget && !this.finished && !this.pendingDecisionSpec) {
      const startIndex = this.currentStepIndex;
      const batch = this.advance(10);
      events.push(...batch);
      spent += 10;

      const meaningful = batch.some(
        (e) =>
          e.type === "phase-changed" ||
          e.type === "node-lifecycle" ||
          e.type === "alert-fired" ||
          e.type === "alert-resolved" ||
          e.type === "decision-required" ||
          e.type === "cluster-restored" ||
          e.type === "caption" ||
          e.type === "finished",
      );
      if (meaningful || this.currentStepIndex !== startIndex) {
        break;
      }
    }

    return events;
  }

  act(action: PlayerAction): SimEvent[] {
    if (action.type !== "choose" || !this.pendingDecisionSpec) {
      return [];
    }
    if (this.pendingDecisionSpec.decision.id !== action.decisionId) {
      return [];
    }

    const events: SimEvent[] = [];
    const spec = this.pendingDecisionSpec;
    const validOption = spec.decision.options.some((o) => o.id === action.optionId);
    if (!validOption) {
      return [];
    }

    const resolved = spec.onChoose(action.optionId, events);
    if (resolved) {
      this.pendingDecisionSpec = null;
      this.stalled = false;
      // If the step that opened the decision already elapsed, move on to the next step.
      const step = this.steps[this.currentStepIndex];
      if (step && this.currentStepElapsed >= step.durationSeconds - 1e-9) {
        this.startNextStep(events);
      }
    }

    return events;
  }

  score(): ScoreReport {
    const apiAvailability =
      this.totalTrackedSeconds > 0
        ? Math.max(0, Math.min(1, this.apiAvailableSeconds / this.totalTrackedSeconds))
        : 1;

    const base = this.tracker.buildScoreReport({
      workloads: this.cluster.workloads,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes,
      debrief: this.buildDebrief(apiAvailability),
      finished: this.finished,
    });

    // Extra weight on API availability (especially if degraded longer than necessary)
    // and heavy extra weight on data-loss mistakes (restoring further back than needed,
    // or using cluster-restore.sh when quorum is intact / quorum-restore.sh suffices).
    // In Scenario 4, payments-api and orders-api were deleted by the incident itself before
    // restore could complete, so do not penalize a clean restore for that unavoidable outage.
    let total = base.total;
    if (this.scenarioId === "critical-deletion-restore") {
      const incidentMissCount = SCENARIO4_DELETED_WORKLOAD_IDS.filter(
        (id) => base.sloMet[id] === false,
      ).length;
      const baseWithoutIncidentSlo =
        100 -
        Math.max(0, Object.values(base.sloMet).filter((m) => !m).length - incidentMissCount) * 15 -
        this.mistakes.length * 15;
      total = this.finished ? baseWithoutIncidentSlo : Math.min(baseWithoutIncidentSlo, 50);
    }
    if (
      apiAvailability < 0.99 &&
      this.scenarioId !== "two-cp-die" &&
      this.scenarioId !== "critical-deletion-restore"
    ) {
      total -= Math.round((1 - apiAvailability) * 20);
    }
    total -= this.dataLossPenalties;

    return {
      ...base,
      total: Math.max(0, Math.min(100, Math.round(total))),
    };
  }

  // -------------------------------------------------------------------------
  // Scenario Configuration
  // -------------------------------------------------------------------------

  private configureScenario(): void {
    switch (this.scenarioId) {
      case "routine-backup":
        this.setupScenario1RoutineBackup();
        break;
      case "one-cp-dies":
        this.setupScenario2OneCpDies();
        break;
      case "two-cp-die":
        this.setupScenario3TwoCpDie();
        break;
      case "critical-deletion-restore":
        this.setupScenario4CriticalDeletionRestore();
        break;
      case "wrong-backup-traps":
        this.setupScenario5WrongBackupTraps();
        break;
      case "wrong-procedure-traps":
        this.setupScenario6WrongProcedureTraps();
        break;
      default:
        this.setupScenario1RoutineBackup();
        break;
    }
    this.totalStepsPlanned = Math.max(1, this.steps.length);
  }

  // -------------------------------------------------------------------------
  // Scenario 1: Routine backup (incl. kube-apiserver Progressing "Aborting!")
  // -------------------------------------------------------------------------

  private setupScenario1RoutineBackup(): void {
    // kube-apiserver starts Progressing=True to demonstrate cluster-backup.sh aborting.
    this.setOperatorState("kube-apiserver", {
      progressing: true,
      message: "NodeInstallerProgressing: 1 node is at revision 6; 2 nodes are at revision 7",
    });

    this.steps = [
      {
        id: "s1-precheck",
        phaseId: "pre-checks",
        durationSeconds: this.timings.cliStepSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s1Start(), events);
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s1-check-proxy",
                prompt:
                  "You are about to take a routine etcd backup on OpenShift 4.22.24. What should you check first from your workstation?",
                style: "command",
                shellPrompt: PROMPTS.workstation,
                options: [
                  {
                    id: "check-proxy",
                    label: "oc get proxy cluster -o yaml",
                    detail: "Check whether a cluster-wide proxy is configured (HTTP_PROXY/HTTPS_PROXY/NO_PROXY)",
                  },
                  {
                    id: "run-restore",
                    label: "sudo -E /usr/local/bin/cluster-restore.sh /home/core/assets/backup",
                    detail: "Run the restore script to snapshot etcd",
                  },
                  {
                    id: "delete-etcd",
                    label: "oc -n openshift-etcd delete pod etcd-cp-0",
                    detail: "Restart etcd before backing up",
                  },
                ],
              },
              (choice, ev) => {
                if (choice === "check-proxy") {
                  this.logCommand(PROMPTS.workstation, "oc get proxy cluster -o yaml");
                  this.logOutput(formatProxyYamlOutput());
                  return true;
                }
                if (choice === "run-restore") {
                  this.logCommand(
                    PROMPTS.workstation,
                    "sudo -E /usr/local/bin/cluster-restore.sh /home/core/assets/backup",
                  );
                  this.logOutput(
                    [
                      "ERROR: cluster-restore.sh is a destructive restore script, not a backup tool. Never run it for a routine backup.",
                    ],
                    "error",
                  );
                  this.recordMistake(
                    "s1-check-proxy",
                    "Attempted to run cluster-restore.sh instead of checking proxy configuration for backup.",
                  );
                  return false;
                }
                this.logCommand(PROMPTS.workstation, "oc -n openshift-etcd delete pod etcd-cp-0");
                this.logOutput(
                  ["WARNING: Never delete an etcd pod as part of a routine backup."],
                  "warning",
                );
                this.recordMistake(
                  "s1-check-proxy",
                  "Attempted to delete an etcd pod instead of checking cluster proxy settings.",
                );
                return false;
              },
              events,
            );
          } else {
            this.logCommand(PROMPTS.workstation, "oc get proxy cluster -o yaml");
            this.logOutput(formatProxyYamlOutput());
          }
        },
      },
      {
        id: "s1-debug-and-abort",
        phaseId: "backup-attempt",
        durationSeconds: this.timings.cliStepSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s1DebugEnter(), events);
          this.setNodeActivity("cp-0", "admin shell: oc debug --as-root");
          this.logCommand(PROMPTS.workstation, "oc debug --as-root node/cp-0");
          this.logOutput([
            "Starting pod/cp-0-debug ...",
            "To use host binaries, run `chroot /host`",
          ]);
          this.logCommand(PROMPTS.debugRoot, "chroot /host");
          this.logCommand(
            PROMPTS.debugRoot,
            "/usr/local/bin/cluster-backup.sh /home/core/assets/backup",
          );
          this.logOutput(formatClusterBackupAbortOutput("kube-apiserver"), "error");
          this.setCaption(DR_CAPTIONS.s1ProgressingAbort(), events);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s1-abort-response",
                prompt:
                  "cluster-backup.sh aborted because kube-apiserver is Progressing. What do you do next?",
                style: "command",
                shellPrompt: PROMPTS.debugRoot,
                options: [
                  {
                    id: "wait-retry",
                    label:
                      "Wait for kube-apiserver Progressing=False, then re-run /usr/local/bin/cluster-backup.sh /home/core/assets/backup",
                    detail: "Ensures a clean, consistent snapshot without dirty-state risk",
                  },
                  {
                    id: "use-force",
                    label: "/usr/local/bin/cluster-backup.sh --force /home/core/assets/backup",
                    detail: "Bypass the Progressing check immediately",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "wait-retry") {
                  return true;
                }
                // --force trap: produces __POSSIBLY_DIRTY__ backup marker and records mistake!
                this.s1ForcedDirty = true;
                this.logCommand(
                  PROMPTS.debugRoot,
                  "/usr/local/bin/cluster-backup.sh --force /home/core/assets/backup",
                );
                this.logOutput(
                  formatClusterBackupSuccessOutput(
                    "/home/core/assets/backup",
                    "2026-12-07_200105",
                    { forced: true },
                  ),
                  "warning",
                );
                this.backups.push({
                  id: "bkp-s1-dirty",
                  label: "snapshot_2026-12-07_200105__POSSIBLY_DIRTY__.db",
                  takenAtSimSeconds: this.clock.now,
                  version: OPENSHIFT_DR_VERSIONS.cluster,
                  location: "cp-0:/home/core/assets/backup",
                  usable: false,
                  reason:
                    "Taken with --force while kube-apiserver was Progressing (__POSSIBLY_DIRTY__)",
                });
                this.recordMistake(
                  "s1-abort-response",
                  "Used --force while kube-apiserver was Progressing, producing a __POSSIBLY_DIRTY__ backup. Wait for rollout to complete instead.",
                );
                return false;
              },
              events,
            );
          }
        },
      },
      {
        id: "s1-wait-rollout",
        phaseId: "backup-attempt",
        durationSeconds: this.timings.operatorRolloutWaitSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s1WaitRollout(), events);
          this.setNodeActivity("cp-0", "waiting: kube-apiserver rollout");
        },
        onComplete: (events) => {
          this.setOperatorState("kube-apiserver", {
            progressing: false,
            available: true,
            degraded: false,
            message: undefined,
          });
          events.push({
            type: "component-updated",
            at: this.clock.now,
            componentId: "kube-apiserver",
            version: OPENSHIFT_DR_VERSIONS.cluster,
          });
          this.logCommand(PROMPTS.workstation, "oc get co kube-apiserver");
          this.logOutput([
            "NAME             VERSION   AVAILABLE   PROGRESSING   DEGRADED   SINCE",
            "kube-apiserver   4.22.24   True        False         False      14d",
          ]);
        },
      },
      {
        id: "s1-backup-clean",
        phaseId: "backup-run",
        durationSeconds: this.timings.backupSeconds,
        onStart: (events) => {
          this.setNodeActivity("cp-0", "admin shell: cluster-backup.sh");
          this.logCommand(
            PROMPTS.debugRoot,
            "/usr/local/bin/cluster-backup.sh /home/core/assets/backup",
          );
          this.logOutput(
            formatClusterBackupSuccessOutput("/home/core/assets/backup", "2026-12-07_200512"),
          );
          this.backups.push({
            id: "bkp-s1-clean",
            label: "snapshot_2026-12-07_200512.db",
            takenAtSimSeconds: this.clock.now,
            version: OPENSHIFT_DR_VERSIONS.cluster,
            location: "cp-0:/home/core/assets/backup",
            usable: true,
          });
          this.setCaption(DR_CAPTIONS.s1BackupSuccess(), events);
        },
        onComplete: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s1-post-backup",
                prompt:
                  "cluster-backup.sh saved snapshot_2026-12-07_200512.db and static_kuberesources_2026-12-07_200512.tar.gz on cp-0. What should you do next?",
                style: "choice",
                options: [
                  {
                    id: "copy-off-cluster",
                    label: "Copy both files off-cluster to secure external storage",
                    detail:
                      "Store outside OpenShift (and store static_kuberesources separately if etcd encryption is enabled)",
                  },
                  {
                    id: "backup-all-3",
                    label: "Run cluster-backup.sh on cp-1 and cp-2 too, just to be safe",
                    detail: "Collect one snapshot from each control-plane host",
                  },
                  {
                    id: "leave-on-node",
                    label: "Leave both files in /home/core/assets/backup on cp-0",
                    detail: "Keep them local on the control-plane host",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "copy-off-cluster") {
                  return true;
                }
                if (choice === "backup-all-3") {
                  this.logOutput(
                    [
                      "WARNING: Do not take a backup from each control plane host in the cluster — only back up from a single control-plane host.",
                    ],
                    "warning",
                  );
                  this.recordMistake(
                    "s1-post-backup",
                    "Attempted to back up all three control-plane hosts. Only back up from a single control-plane host.",
                  );
                  return false;
                }
                this.logOutput(
                  [
                    "WARNING: Storing backups only on cp-0 risks losing them if the host fails. Copy them to a secure location outside the OpenShift environment.",
                  ],
                  "warning",
                );
                this.recordMistake(
                  "s1-post-backup",
                  "Left etcd backup files on cp-0 instead of storing them in a secure location outside the OpenShift environment.",
                );
                return false;
              },
              events,
            );
          }
        },
      },
      {
        id: "s1-off-cluster",
        phaseId: "off-cluster",
        durationSeconds: this.timings.offClusterCopySeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s1OffClusterCopy(), events);
          this.setNodeActivity("cp-0", undefined);
          this.logCommand(
            PROMPTS.workstation,
            "scp core@cp-0:/home/core/assets/backup/*_2026-12-07_200512.* /secure-off-cluster-backup/",
          );
          this.logOutput([
            "snapshot_2026-12-07_200512.db                    100%  114MB  114.0MB/s   00:01",
            "static_kuberesources_2026-12-07_200512.tar.gz    100%   42KB   42.0KB/s   00:00",
          ]);
        },
        onComplete: (events) => {
          const bkp = this.backups.find((b) => b.id === "bkp-s1-clean");
          if (bkp) {
            bkp.location = "off-cluster";
          }
          this.setCaption(DR_CAPTIONS.s1Complete(), events);
          this.finishSimulation(events);
        },
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Scenario 2: One control-plane server dies (cp-1 faults, 2 of 3 intact)
  // -------------------------------------------------------------------------

  private setupScenario2OneCpDies(): void {
    this.steps = [
      {
        id: "s2-intro",
        phaseId: "detect",
        durationSeconds: 30,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s2Start(), events);
          this.logCommand(PROMPTS.workstation, ETCD_AVAILABLE_QUERY_CMD);
          this.logOutput(["3 of 3 members are available"]);
        },
      },
      {
        id: "s2-fault-and-alerts",
        phaseId: "detect",
        durationSeconds: this.timings.alertEtcdMembersDownSeconds + 30,
        onStart: (events) => {
          this.faultControlPlaneNode("cp-1", events);
          this.faultStartedAt = this.clock.now;
          this.setOperatorState("etcd", {
            available: true,
            degraded: true,
            progressing: false,
            message: "EtcdMembersDegraded (UnhealthyMembers): 2 of 3 members are available, cp-1 is unhealthy",
          });
          this.setCaption(DR_CAPTIONS.s2NodeFaulted(), events);
        },
        onTick: (_dt, elapsed, _duration, events) => {
          // Real alert timings from docs/openshift-dr-facts.md
          if (elapsed >= this.timings.alertNodeNotReadySeconds) {
            this.fireAlertOnce(
              {
                id: "kube-node-not-ready-cp-1",
                name: "KubeNodeNotReady",
                severity: "warning",
                message: "Node cp-1 has been NotReady for 15m.",
                firedAtSimSeconds: this.clock.now,
                nodeId: "cp-1",
              },
              events,
            );
            this.fireAlertOnce(
              {
                id: "kube-node-unreachable-cp-1",
                name: "KubeNodeUnreachable",
                severity: "warning",
                message: "Node cp-1 has been unreachable for 15m.",
                firedAtSimSeconds: this.clock.now,
                nodeId: "cp-1",
              },
              events,
            );
          }
          if (elapsed >= this.timings.alertEtcdMembersDownSeconds) {
            this.fireAlertOnce(
              {
                id: "etcd-members-down",
                name: "etcdMembersDown",
                severity: "critical",
                message:
                  "etcd cluster has 1 of 3 members down for 20m (cp-1). Cluster still makes progress with 2 of 3 quorum, but has no failure tolerance.",
                firedAtSimSeconds: this.clock.now,
                nodeId: "cp-1",
              },
              events,
            );
          }
        },
        onComplete: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s2-diagnose",
                prompt:
                  "cp-1's server has faulted, KubeNodeNotReady (15m) and etcdMembersDown (20m) are firing, and the API still answers. What is your first step?",
                style: "command",
                shellPrompt: PROMPTS.workstation,
                options: [
                  {
                    id: "inspect-etcd",
                    label: ETCD_AVAILABLE_QUERY_CMD,
                    detail: "Check EtcdMembersAvailable condition to confirm quorum and identify the unhealthy member",
                  },
                  {
                    id: "cluster-restore",
                    label: "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
                    detail: "Restore the cluster from an earlier etcd backup",
                  },
                  {
                    id: "quorum-restore",
                    label: "sudo -E /usr/local/bin/quorum-restore.sh",
                    detail: "Force a new single-member cluster on cp-0",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "inspect-etcd") {
                  this.runS2DiagnosticCommands();
                  return true;
                }
                if (choice === "cluster-restore") {
                  this.logCommand(
                    PROMPTS.ssh("cp-0"),
                    "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
                  );
                  this.logOutput(
                    [
                      "STOP: Quorum is intact (2 of 3) and you can retrieve data using the Kubernetes API server — etcd is available and you must NOT restore!",
                    ],
                    "error",
                  );
                  this.recordDataLossMistake(
                    "s2-diagnose",
                    "Reached for cluster-restore.sh when 2-of-3 quorum was intact. Restoring to an earlier state is destructive and discards newer cluster state.",
                    25,
                  );
                  return false;
                }
                this.logCommand(PROMPTS.ssh("cp-0"), "sudo -E /usr/local/bin/quorum-restore.sh");
                this.logOutput(
                  [
                    "WARNING: quorum-restore.sh is only for quorum loss (2 of 3 lost). With 2 of 3 healthy, replace the single unhealthy member.",
                  ],
                  "warning",
                );
                this.recordMistake(
                  "s2-diagnose",
                  "Tried to run quorum-restore.sh when 2-of-3 quorum was still intact.",
                );
                return false;
              },
              events,
            );
          } else {
            this.runS2DiagnosticCommands();
          }
        },
      },
      {
        id: "s2-backup-first",
        phaseId: "backup",
        durationSeconds: this.timings.backupSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s2BackupFirst(), events);
          this.setNodeActivity("cp-0", "admin shell: cluster-backup.sh");
          this.logCommand(PROMPTS.workstation, "oc debug --as-root node/cp-0");
          this.logCommand(PROMPTS.debugRoot, "chroot /host");
          this.logCommand(
            PROMPTS.debugRoot,
            "/usr/local/bin/cluster-backup.sh /home/core/assets/backup",
          );
          this.logOutput(
            formatClusterBackupSuccessOutput("/home/core/assets/backup", "2026-12-07_202530"),
          );
          this.backups.push({
            id: "bkp-s2-pre-replace",
            label: "snapshot_2026-12-07_202530.db",
            takenAtSimSeconds: this.clock.now,
            version: OPENSHIFT_DR_VERSIONS.cluster,
            location: "off-cluster",
            usable: true,
          });
        },
        onComplete: () => {
          this.setNodeActivity("cp-0", undefined);
        },
      },
      {
        id: "s2-remove-member",
        phaseId: "remove-member",
        durationSeconds: this.timings.cliStepSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s2RemoveMember(), events);
          this.setNodeActivity("cp-0", "admin shell: etcdctl member remove");
          this.logCommand(PROMPTS.workstation, "oc -n openshift-etcd get pods -l k8s-app=etcd -o wide");
          this.logOutput(formatEtcdPodsOutput(this.buildDatastoreState(), true));
          this.logCommand(PROMPTS.workstation, "oc rsh -n openshift-etcd etcd-cp-0");
          this.logCommand(PROMPTS.debugRoot, "etcdctl member list -w table");
          this.logOutput(formatEtcdMemberListTable(this.buildDatastoreState()));

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s2-remove-member",
                prompt: "Remove the unhealthy cp-1 etcd member from the member list.",
                style: "command",
                shellPrompt: PROMPTS.debugRoot,
                options: [
                  {
                    id: "member-remove",
                    label: `etcdctl member remove ${ETCD_MEMBER_IDS["cp-1"]}`,
                    detail: "Remove cp-1's member ID and verify with etcdctl member list -w table",
                  },
                  {
                    id: "delete-pod",
                    label: "oc delete pod -n openshift-etcd etcd-cp-1 --force",
                    detail: "Force-delete the pod object instead of updating etcd membership",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "member-remove") {
                  this.executeS2RemoveMember();
                  return true;
                }
                this.logCommand(PROMPTS.workstation, "oc delete pod -n openshift-etcd etcd-cp-1 --force");
                this.logOutput(
                  [
                    "WARNING: Deleting the pod does not remove the dead member from etcd's cluster membership.",
                  ],
                  "warning",
                );
                this.recordMistake(
                  "s2-remove-member",
                  "Deleted etcd-cp-1 pod instead of running etcdctl member remove <member_id>.",
                );
                return false;
              },
              events,
            );
          } else {
            this.executeS2RemoveMember();
          }
        },
      },
      {
        id: "s2-quorum-guard-off-and-secrets",
        phaseId: "remove-member",
        durationSeconds: this.timings.cliStepSeconds,
        onStart: (events) => {
          this.setNodeActivity("cp-0", undefined);
          this.setCaption(DR_CAPTIONS.s2QuorumGuardOff(), events);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s2-quorum-guard-off",
                prompt:
                  "Before deleting old secrets and replacing cp-1 on bare metal, temporarily turn off the etcd quorum guard.",
                style: "command",
                shellPrompt: PROMPTS.workstation,
                options: [
                  {
                    id: "guard-off",
                    label: QUORUM_GUARD_OFF_CMD,
                    detail:
                      "Temporarily disable quorum guard (cluster might be unreachable briefly), then delete cp-1 etcd secrets",
                  },
                  {
                    id: "skip-guard",
                    label: "Skip quorum guard patch and delete BareMetalHost cp-1 immediately",
                    detail: "Leave quorum guard enabled during single-member replacement",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "guard-off") {
                  this.executeS2GuardOffAndSecrets();
                  return true;
                }
                this.logOutput(
                  [
                    "WARNING: The OpenShift 4.22 unhealthy member replacement procedure requires disabling the quorum guard before replacing the member and re-enabling it afterward.",
                  ],
                  "warning",
                );
                this.recordMistake(
                  "s2-quorum-guard-off",
                  "Skipped disabling the etcd quorum guard during member replacement.",
                );
                return false;
              },
              events,
            );
          } else {
            this.executeS2GuardOffAndSecrets();
          }
        },
      },
      {
        id: "s2-bmh-delete-and-recreate",
        phaseId: "reprovision",
        durationSeconds: this.timings.bareMetalBmcPowerOnSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s2BareMetalReprovision(), events);
          this.logCommand(PROMPTS.workstation, "oc get clusteroperator baremetal");
          this.logOutput([
            "NAME        VERSION   AVAILABLE   PROGRESSING   DEGRADED   SINCE",
            "baremetal   4.22.24   True        False         False      14d",
          ]);
          this.logCommand(PROMPTS.workstation, "oc delete bmh cp-1 -n openshift-machine-api");
          this.logOutput(['baremetalhost.metal3.io "cp-1" deleted']);
          this.logCommand(
            PROMPTS.workstation,
            "oc delete machine -n openshift-machine-api cluster-master-1",
          );
          this.logOutput(['machine.machine.openshift.io "cluster-master-1" deleted']);
          this.logCommand(PROMPTS.workstation, "oc apply -f cp-1-bmc-secret-and-bmh.yaml");
          this.logOutput(formatBareMetalHostManifestSummary("cp-1"));

          this.transitionNodeLifecycle("cp-1", "recreating", events, "BMC power-on (Redfish)", 0);
        },
        onTick: (_dt, elapsed, duration, events) => {
          this.setNodeProgress("cp-1", Math.min(1, elapsed / Math.max(1, duration)));
          if (
            this.faultStartedAt !== null &&
            this.clock.now - this.faultStartedAt >= this.timings.alertClusterOperatorDegradedSeconds
          ) {
            this.fireAlertOnce(
              {
                id: "cluster-operator-degraded-etcd",
                name: "ClusterOperatorDegraded",
                severity: "warning",
                message: "ClusterOperator etcd has been Degraded for 30m (EtcdMembersDegraded).",
                firedAtSimSeconds: this.clock.now,
              },
              events,
            );
          }
        },
      },
      {
        id: "s2-bmh-post",
        phaseId: "reprovision",
        durationSeconds: this.timings.bareMetalPostSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s2PostAndJoin(), events);
          this.transitionNodeLifecycle("cp-1", "post", events, "iLO 6 UEFI POST", 0);
          this.logCommand(PROMPTS.workstation, "oc get bmh -n openshift-machine-api cp-1");
          this.logOutput([
            "NAME   STATE          CONSUMER           ONLINE   ERROR",
            "cp-1   provisioning   cluster-master-1   true",
          ]);
        },
        onTick: (_dt, elapsed, duration, events) => {
          this.setNodeProgress("cp-1", Math.min(1, elapsed / Math.max(1, duration)));
          if (
            this.faultStartedAt !== null &&
            this.clock.now - this.faultStartedAt >= this.timings.alertClusterOperatorDegradedSeconds
          ) {
            this.fireAlertOnce(
              {
                id: "cluster-operator-degraded-etcd",
                name: "ClusterOperatorDegraded",
                severity: "warning",
                message: "ClusterOperator etcd has been Degraded for 30m (EtcdMembersDegraded).",
                firedAtSimSeconds: this.clock.now,
              },
              events,
            );
          }
        },
      },
      {
        id: "s2-bmh-provision",
        phaseId: "reprovision",
        durationSeconds: this.timings.bareMetalProvisionSeconds,
        onStart: (events) => {
          this.transitionNodeLifecycle("cp-1", "updating", events, "RHCOS provisioning (BMH)", 0);
        },
        onTick: (_dt, elapsed, duration, events) => {
          this.setNodeProgress("cp-1", Math.min(1, elapsed / Math.max(1, duration)));
          if (
            this.faultStartedAt !== null &&
            this.clock.now - this.faultStartedAt >= this.timings.alertClusterOperatorDegradedSeconds
          ) {
            this.fireAlertOnce(
              {
                id: "cluster-operator-degraded-etcd",
                name: "ClusterOperatorDegraded",
                severity: "warning",
                message: "ClusterOperator etcd has been Degraded for 30m (EtcdMembersDegraded).",
                firedAtSimSeconds: this.clock.now,
              },
              events,
            );
          }
        },
      },
      {
        id: "s2-bmh-join",
        phaseId: "reprovision",
        durationSeconds: this.timings.bareMetalJoinSeconds,
        onStart: (events) => {
          this.transitionNodeLifecycle("cp-1", "not-ready", events, "Joining cluster & syncing etcd");
          this.logCommand(PROMPTS.workstation, "oc get nodes -l node-role.kubernetes.io/master");
          this.logOutput(formatMasterNodesOutput(this.cluster.nodes));
        },
        onComplete: (events) => {
          this.recoverControlPlaneNode("cp-1", "d71f3b90c4e866a9", events);
          this.resolveAlert("kube-node-not-ready-cp-1", events);
          this.resolveAlert("kube-node-unreachable-cp-1", events);
          this.resolveAlert("etcd-members-down", events);
          this.resolveAlert("cluster-operator-degraded-etcd", events);
          this.setOperatorState("etcd", {
            available: true,
            progressing: false,
            degraded: false,
            message: "AllNodesAtLatestRevision",
          });
          this.logCommand(PROMPTS.workstation, "oc get nodes -l node-role.kubernetes.io/master");
          this.logOutput(formatMasterNodesOutput(this.cluster.nodes));
        },
      },
      {
        id: "s2-guard-on-and-verify",
        phaseId: "verify",
        durationSeconds: this.timings.cliStepSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s2QuorumGuardOnAndVerify(), events);
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s2-quorum-guard-on",
                prompt:
                  "cp-1 has rejoined and etcd is back to 3 of 3 members. Re-enable the quorum guard before verifying.",
                style: "command",
                shellPrompt: PROMPTS.workstation,
                options: [
                  {
                    id: "guard-on",
                    label: QUORUM_GUARD_ON_CMD,
                    detail: "Clear unsupportedConfigOverrides so the quorum guard protects etcd again",
                  },
                  {
                    id: "leave-off",
                    label: "Leave unsupportedConfigOverrides set to true",
                    detail: "Keep quorum guard disabled",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "guard-on") {
                  this.executeS2GuardOnAndVerify();
                  return true;
                }
                this.logOutput(
                  [
                    "ERROR: Leaving useUnsupportedUnsafeNonHANonProductionUnstableEtcd enabled is unsupported and leaves etcd unprotected against quorum loss.",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s2-quorum-guard-on",
                  "Left the etcd quorum guard disabled after member replacement completed.",
                );
                return false;
              },
              events,
            );
          } else {
            this.executeS2GuardOnAndVerify();
          }
        },
        onComplete: (events) => {
          this.setCaption(DR_CAPTIONS.s2Complete(), events);
          this.finishSimulation(events);
        },
      },
    ];
  }

  private runS2DiagnosticCommands(): void {
    this.logCommand(PROMPTS.workstation, ETCD_AVAILABLE_QUERY_CMD);
    this.logOutput(["2 of 3 members are available, cp-1 is unhealthy"]);
    this.logCommand(
      PROMPTS.workstation,
      'oc get nodes -l node-role.kubernetes.io/master | grep "NotReady"',
    );
    this.logOutput(formatMasterNodesOutput(this.cluster.nodes, true));
    this.logCommand(PROMPTS.workstation, "oc -n openshift-etcd get pods -l k8s-app=etcd");
    this.logOutput(formatEtcdPodsOutput(this.buildDatastoreState()));
  }

  private executeS2RemoveMember(): void {
    this.logCommand(PROMPTS.debugRoot, `etcdctl member remove ${ETCD_MEMBER_IDS["cp-1"]}`);
    this.logOutput([`Member ${ETCD_MEMBER_IDS["cp-1"]} removed from cluster 4c8e2a9b10d3f501`]);
    const cp1 = this.members.find((m) => m.nodeId === "cp-1");
    if (cp1) {
      cp1.removed = true;
    }
    this.logCommand(PROMPTS.debugRoot, "etcdctl member list -w table");
    this.logOutput(formatEtcdMemberListTable(this.buildDatastoreState()));
  }

  private executeS2GuardOffAndSecrets(): void {
    this.quorumGuardDisabled = true;
    this.logCommand(PROMPTS.workstation, QUORUM_GUARD_OFF_CMD);
    this.logOutput(["etcd.operator.openshift.io/cluster patched"]);
    this.logCommand(
      PROMPTS.workstation,
      "oc delete secret -n openshift-etcd etcd-peer-cp-1 etcd-serving-cp-1 etcd-serving-metrics-cp-1",
    );
    this.logOutput([
      'secret "etcd-peer-cp-1" deleted',
      'secret "etcd-serving-cp-1" deleted',
      'secret "etcd-serving-metrics-cp-1" deleted',
    ]);
  }

  private executeS2GuardOnAndVerify(): void {
    this.quorumGuardDisabled = false;
    this.logCommand(PROMPTS.workstation, QUORUM_GUARD_ON_CMD);
    this.logOutput(["etcd.operator.openshift.io/cluster patched"]);
    this.logCommand(PROMPTS.workstation, "oc -n openshift-etcd get pods -l k8s-app=etcd");
    this.logOutput(formatEtcdPodsOutput(this.buildDatastoreState()));
    this.logCommand(PROMPTS.workstation, "oc rsh -n openshift-etcd etcd-cp-0");
    this.logCommand(PROMPTS.debugRoot, "etcdctl member list -w table");
    this.logOutput(
      formatEtcdMemberListTable(this.buildDatastoreState(), {
        newMemberIdFor: { "cp-1": "d71f3b90c4e866a9" },
      }),
    );
    this.logCommand(PROMPTS.debugRoot, "etcdctl endpoint health --cluster");
    this.logOutput(formatEtcdEndpointHealthOutput(this.buildDatastoreState()));
    this.logCommand(PROMPTS.workstation, NODE_INSTALLER_QUERY_CMD);
    this.logOutput(["AllNodesAtLatestRevision"]);
  }

  // -------------------------------------------------------------------------
  // Scenario 3: Two control-plane servers die (cp-0 survives -> quorum-restore.sh)
  // -------------------------------------------------------------------------

  private setupScenario3TwoCpDie(): void {
    // Older backup 1 hour ago + newer workloads created after that backup.
    this.backups = [
      {
        id: "bkp-s3-1h",
        label: "snapshot_2026-12-07_190035.db",
        takenAtSimSeconds: -3600,
        version: OPENSHIFT_DR_VERSIONS.cluster,
        location: "off-cluster",
        usable: true,
      },
    ];
    for (const spec of POST_BACKUP_WORKLOADS) {
      this.addWorkloadToCluster(spec);
    }

    this.steps = [
      {
        id: "s3-intro",
        phaseId: "quorum-lost",
        durationSeconds: 30,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s3Start(), events);
          this.logCommand(PROMPTS.workstation, "oc get nodes -l node-role.kubernetes.io/master");
          this.logOutput(formatMasterNodesOutput(this.cluster.nodes));
        },
      },
      {
        id: "s3-quorum-lost",
        phaseId: "quorum-lost",
        durationSeconds: 60,
        onStart: (events) => {
          this.faultControlPlaneNode("cp-1", events);
          this.faultControlPlaneNode("cp-2", events);
          // Quorum lost: cp-0 cannot remain leader without majority.
          const cp0 = this.members.find((m) => m.nodeId === "cp-0");
          if (cp0) {
            cp0.isLeader = false;
          }
          this.setOperatorState("etcd", {
            available: false,
            degraded: true,
            progressing: false,
            message: "EtcdMembersAvailable: NoQuorum (1 of 3 members are available)",
          });
          this.setOperatorState("kube-apiserver", {
            available: false,
            degraded: true,
            progressing: false,
            message: "API stops accepting changes — etcd quorum lost",
          });
          this.setCaption(DR_CAPTIONS.s3QuorumLost(), events);
          this.logCommand(PROMPTS.workstation, "oc get nodes");
          this.logOutput(
            ["# oc can't get an answer: with quorum lost the API server can't read or write etcd"],
            "error",
          );
        },
        onComplete: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s3-recovery-path",
                prompt:
                  "cp-1 and cp-2 failed, leaving cp-0 alive with its local /var/lib/etcd data directory. The last backup is 1 hour old (before promo-worker and analytics-api were deployed). What do you run on cp-0?",
                style: "command",
                shellPrompt: PROMPTS.ssh("cp-0"),
                options: [
                  {
                    id: "quorum-restore",
                    label: "sudo -E /usr/local/bin/quorum-restore.sh",
                    detail:
                      "Quorum restoration: starts single-member etcd from cp-0's local data dir (no backup required, preserves newer workloads)",
                  },
                  {
                    id: "cluster-restore",
                    label: "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
                    detail:
                      "Restore to the 1-hour-old backup instead of using cp-0's surviving local data",
                  },
                  {
                    id: "oc-delete-machine",
                    label: "oc delete machine -n openshift-machine-api cluster-master-1",
                    detail: "Try deleting the failed machine while quorum is lost",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "quorum-restore") {
                  return true;
                }
                if (choice === "cluster-restore") {
                  this.logCommand(
                    PROMPTS.ssh("cp-0"),
                    "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
                  );
                  this.logOutput(
                    [
                      "WARNING: cp-0 survived with newer data! Restoring a 1-hour-old backup discards post-backup workloads (promo-worker, analytics-api) and creates a conflicting parallel history. Use quorum-restore.sh instead.",
                    ],
                    "error",
                  );
                  this.recordDataLossMistake(
                    "s3-recovery-path",
                    "Chose cluster-restore.sh (1-hour-old backup) when quorum-restore.sh on surviving cp-0 preserves newer cluster data without rolling back in time.",
                    25,
                  );
                  return false;
                }
                this.logCommand(
                  PROMPTS.workstation,
                  "oc delete machine -n openshift-machine-api cluster-master-1",
                );
                this.logOutput(
                  [
                    "Error from server (Timeout): API is unavailable while etcd has no quorum. Restore quorum on cp-0 first.",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s3-recovery-path",
                  "Attempted oc delete machine while etcd quorum was lost and the API could not accept changes.",
                );
                return false;
              },
              events,
            );
          }
        },
      },
      {
        id: "s3-quorum-restore",
        phaseId: "quorum-restore",
        durationSeconds: this.timings.quorumRestoreSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s3QuorumRestore(), events);
          this.setNodeActivity("cp-0", "admin shell: quorum-restore.sh");
          this.logCommand(PROMPTS.ssh("cp-0"), "sudo -E /usr/local/bin/quorum-restore.sh");
          this.logOutput(formatQuorumRestoreOutput("cp-0"));
        },
        onComplete: (events) => {
          const cp0 = this.members.find((m) => m.nodeId === "cp-0");
          const cp1 = this.members.find((m) => m.nodeId === "cp-1");
          const cp2 = this.members.find((m) => m.nodeId === "cp-2");
          if (cp0) {
            cp0.healthy = true;
            cp0.isLeader = true;
          }
          if (cp1) cp1.removed = true;
          if (cp2) cp2.removed = true;

          // Single-member quorum restored: API answers again!
          this.setOperatorState("kube-apiserver", {
            available: true,
            progressing: false,
            degraded: false,
            message: undefined,
          });
          this.setOperatorState("etcd", {
            available: true,
            progressing: true,
            degraded: true,
            message: "Single-member quorum restored on cp-0; re-create lost control-plane nodes",
          });
          this.setCaption(DR_CAPTIONS.s3CheckCrictl(), events);
          this.logCommand(PROMPTS.ssh("cp-0"), "sudo crictl ps --name '^etcd$'");
          this.logOutput(formatCrictlEtcdPsOutput());
          this.setNodeActivity("cp-0", undefined);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s3-recreate-which",
                prompt:
                  "Single-member etcd is running on cp-0 and the API is answering. Which control-plane hosts do you re-create via BareMetalHost?",
                style: "choice",
                options: [
                  {
                    id: "recreate-cp1-cp2",
                    label: "Re-create cp-1 and cp-2 only (never delete or re-provision recovery host cp-0)",
                    detail: "Preserves cp-0 as the live single-member leader while cp-1 and cp-2 rejoin",
                  },
                  {
                    id: "recreate-all-three",
                    label: "Re-create all three control-plane nodes (cp-0, cp-1, cp-2)",
                    detail: "Rebuild the entire control plane from scratch",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "recreate-cp1-cp2") {
                  return true;
                }
                this.logOutput(
                  [
                    "STOP: Never re-create the recovery host (cp-0)! It holds the only live etcd data directory.",
                  ],
                  "error",
                );
                this.recordDataLossMistake(
                  "s3-recreate-which",
                  "Attempted to re-create recovery host cp-0, which would destroy the surviving etcd member.",
                  25,
                );
                return false;
              },
              events,
            );
          }
        },
      },
      {
        id: "s3-recreate-cp1",
        phaseId: "recreate-cps",
        durationSeconds: this.timings.bareMetalPostSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s3RecreateLostCps(), events);
          this.logCommand(PROMPTS.workstation, "oc get clusteroperator baremetal");
          this.logOutput([
            "NAME        VERSION   AVAILABLE   PROGRESSING   DEGRADED   SINCE",
            "baremetal   4.22.24   True        False         False      14d",
          ]);
          this.logCommand(PROMPTS.workstation, "oc delete bmh cp-1 cp-2 -n openshift-machine-api");
          this.logOutput([
            'baremetalhost.metal3.io "cp-1" deleted',
            'baremetalhost.metal3.io "cp-2" deleted',
          ]);
          this.logCommand(
            PROMPTS.workstation,
            "oc delete machine -n openshift-machine-api cluster-master-1 cluster-master-2",
          );
          this.logOutput([
            'machine.machine.openshift.io "cluster-master-1" deleted',
            'machine.machine.openshift.io "cluster-master-2" deleted',
          ]);
          this.logCommand(PROMPTS.workstation, "oc apply -f cp-1-cp-2-bmc-and-bmh.yaml");
          this.logOutput([
            ...formatBareMetalHostManifestSummary("cp-1"),
            ...formatBareMetalHostManifestSummary("cp-2"),
          ]);
          this.transitionNodeLifecycle("cp-1", "post", events, "iLO 6 UEFI POST", 0);
          this.transitionNodeLifecycle("cp-2", "post", events, "iLO 6 UEFI POST", 0);
        },
        onTick: (_dt, elapsed, duration) => {
          const p = Math.min(1, elapsed / Math.max(1, duration));
          this.setNodeProgress("cp-1", p);
          this.setNodeProgress("cp-2", p);
        },
      },
      {
        id: "s3-provision-cp1-cp2",
        phaseId: "recreate-cps",
        durationSeconds: this.timings.bareMetalProvisionSeconds,
        onStart: (events) => {
          this.transitionNodeLifecycle("cp-1", "updating", events, "RHCOS provisioning (BMH)", 0);
          this.transitionNodeLifecycle("cp-2", "updating", events, "RHCOS provisioning (BMH)", 0);
        },
        onTick: (_dt, elapsed, duration) => {
          const p = Math.min(1, elapsed / Math.max(1, duration));
          this.setNodeProgress("cp-1", p);
          this.setNodeProgress("cp-2", p);
        },
        onComplete: (events) => {
          this.recoverControlPlaneNode("cp-1", "e11a2b3c4d5e6601", events);
          this.recoverControlPlaneNode("cp-2", "f22b3c4d5e6f7702", events);
          this.setOperatorState("etcd", {
            available: true,
            progressing: true,
            degraded: false,
            message: "All 3 members joined; stabilizing ClusterOperators",
          });
          this.logCommand(PROMPTS.workstation, "oc get nodes -l node-role.kubernetes.io/master");
          this.logOutput(formatMasterNodesOutput(this.cluster.nodes));

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s3-verify-stable",
                prompt:
                  "cp-1 and cp-2 have rejoined the cluster. What command verifies that control-plane recovery is complete?",
                style: "command",
                shellPrompt: PROMPTS.workstation,
                options: [
                  {
                    id: "wait-stable",
                    label: "oc adm wait-for-stable-cluster",
                    detail:
                      "Waits (up to 15m, 5m stable period) until all ClusterOperators are Available=True, Progressing=False, Degraded=False",
                  },
                  {
                    id: "only-get-nodes",
                    label: "oc get nodes (skip waiting for ClusterOperators)",
                    detail: "Close the incident as soon as nodes report Ready",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "wait-stable") {
                  return true;
                }
                this.logCommand(PROMPTS.workstation, "oc get nodes");
                this.logOutput(
                  [
                    "WARNING: Nodes can report Ready while ClusterOperators are still Progressing. Run oc adm wait-for-stable-cluster to confirm full stability.",
                  ],
                  "warning",
                );
                this.recordMistake(
                  "s3-verify-stable",
                  "Skipped oc adm wait-for-stable-cluster after quorum restoration.",
                );
                return false;
              },
              events,
            );
          }
        },
      },
      {
        id: "s3-wait-stable",
        phaseId: "wait-stable",
        durationSeconds: this.timings.waitForStableClusterSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s3WaitStable(), events);
          this.logCommand(PROMPTS.workstation, "oc adm wait-for-stable-cluster");
        },
        onComplete: (events) => {
          this.setOperatorState("etcd", {
            available: true,
            progressing: false,
            degraded: false,
            message: "AllNodesAtLatestRevision",
          });
          this.logOutput(formatWaitForStableClusterOutput());
          this.setCaption(DR_CAPTIONS.s3Complete(), events);
          this.finishSimulation(events);
        },
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Scenario 4: Critical deletion -> restore to earlier state (cluster-restore.sh)
  // -------------------------------------------------------------------------

  private setupScenario4CriticalDeletionRestore(): void {
    this.backups = [
      {
        id: "bkp-4h",
        label: "snapshot_2026-12-07_150000.db",
        takenAtSimSeconds: -14400,
        version: OPENSHIFT_DR_VERSIONS.cluster,
        location: "off-cluster",
        usable: true,
      },
      {
        id: "bkp-1h",
        label: "snapshot_2026-12-07_190035.db",
        takenAtSimSeconds: -3600,
        version: OPENSHIFT_DR_VERSIONS.cluster,
        location: "off-cluster",
        usable: true,
      },
    ];
    this.selectedRestoreBackupId = "bkp-1h";

    // Add billing-sync (-7200s) + promo-worker (-1800s) + analytics-api (-900s).
    this.addWorkloadToCluster(SCENARIO4_OLDER_WORKLOAD);
    for (const spec of POST_BACKUP_WORKLOADS) {
      this.addWorkloadToCluster(spec);
    }

    this.steps = [
      {
        id: "s4-intro",
        phaseId: "incident",
        durationSeconds: 30,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s4Start(), events);
          this.logCommand(PROMPTS.workstation, "oc get pods -n production");
          this.logOutput([
            "# payments-api, orders-api, orders-db (PV), billing-sync, promo-worker, analytics-api — all Running",
          ]);
        },
      },
      {
        id: "s4-deletion-incident",
        phaseId: "incident",
        durationSeconds: 30,
        onStart: (events) => {
          // Simulate accidental critical deletion of payments-api and orders-api
          this.s4DeletedWorkloadsSaved = [];
          for (const wId of SCENARIO4_DELETED_WORKLOAD_IDS) {
            const w = this.cluster.workloads.find((item) => item.id === wId);
            if (w) {
              this.s4DeletedWorkloadsSaved.push({
                ...w,
                disruption: w.disruption ? { ...w.disruption } : undefined,
              });
            }
            this.removeWorkloadFromCluster(wId);
          }
          this.logCommand(PROMPTS.workstation, "oc get deployments -n production-payments");
          this.logOutput(
            [
              'Error from server (NotFound): namespaces "production-payments" not found',
              "# payments-api and orders-api were in that namespace — deleted",
            ],
            "error",
          );
          this.setCaption(DR_CAPTIONS.s4Incident(), events);
        },
        onComplete: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s4-pick-backup",
                prompt:
                  "A critical namespace (payments-api, orders-api) was accidentally deleted and must be restored from backup as a last resort. Which backup do you select?",
                style: "choice",
                options: [
                  {
                    id: "bkp-1h-pair",
                    label:
                      "snapshot_2026-12-07_190035.db + static_kuberesources_2026-12-07_190035.tar.gz (1 hour ago, 4.22.24)",
                    detail: "Most recent good 4.22.24 backup pair — minimizes how far back in time the cluster rewinds",
                  },
                  {
                    id: "bkp-4h-pair",
                    label:
                      "snapshot_2026-12-07_150000.db + static_kuberesources_2026-12-07_150000.tar.gz (4 hours ago, 4.22.24)",
                    detail: "Older valid 4.22.24 backup pair from 4 hours ago",
                  },
                  {
                    id: "bkp-1h-only-db",
                    label: "snapshot_2026-12-07_190035.db alone (skip static_kuberesources tar.gz)",
                    detail: "Copy only the .db snapshot file to cp-0",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "bkp-1h-pair") {
                  this.selectedRestoreBackupId = "bkp-1h";
                  return true;
                }
                if (choice === "bkp-4h-pair") {
                  this.selectedRestoreBackupId = "bkp-4h";
                  this.logOutput(
                    [
                      "WARNING: Restoring the 4-hour-old backup rewinds 3 hours further back than needed, discarding billing-sync in addition to promo-worker and analytics-api!",
                    ],
                    "warning",
                  );
                  this.recordDataLossMistake(
                    "s4-pick-backup",
                    "Selected the 4-hour-old backup when a clean 1-hour-old backup existed — unnecessary extra data loss (billing-sync also lost).",
                    25,
                  );
                  return true;
                }
                this.logOutput(
                  [
                    "ERROR: cluster-restore.sh requires BOTH snapshot_<ts>.db AND static_kuberesources_<ts>.tar.gz from the same backup.",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s4-pick-backup",
                  "Tried to restore with only snapshot_*.db without the matching static_kuberesources_*.tar.gz from the same backup.",
                );
                return false;
              },
              events,
            );
          }
        },
      },
      {
        id: "s4-disable-etcd",
        phaseId: "disable-etcd",
        durationSeconds: this.timings.cliStepSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s4DisableEtcd(), events);
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s4-disable-etcd",
                prompt:
                  "You opened SSH sessions to cp-0, cp-1, and cp-2, choosing cp-0 as the recovery host. Stop etcd on cp-1 and cp-2 so the rest cannot form quorum.",
                style: "command",
                shellPrompt: PROMPTS.ssh("cp-1"),
                options: [
                  {
                    id: "disable-etcd-sh",
                    label: "sudo -E /usr/local/bin/disable-etcd.sh",
                    detail: "Run on cp-1 and cp-2: moves etcd-pod.yaml aside without touching /var/lib/etcd",
                  },
                  {
                    id: "rm-etcd-dir",
                    label: "sudo rm -rf /var/lib/etcd",
                    detail: "Manually wipe /var/lib/etcd on all three hosts first",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "disable-etcd-sh") {
                  this.executeS4DisableEtcd();
                  return true;
                }
                this.logCommand(PROMPTS.ssh("cp-1"), "sudo rm -rf /var/lib/etcd");
                this.logOutput(
                  [
                    "WARNING: Do not wipe /var/lib/etcd during restore! Use disable-etcd.sh (which leaves /var/lib/etcd untouched), and cluster-restore.sh safely moves /var/lib/etcd/member to /var/lib/etcd-backup/.",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s4-disable-etcd",
                  "Tried to manually rm -rf /var/lib/etcd instead of running disable-etcd.sh on two non-recovery hosts.",
                );
                return false;
              },
              events,
            );
          } else {
            this.executeS4DisableEtcd();
          }
        },
      },
      {
        id: "s4-copy-and-restore",
        phaseId: "cluster-restore",
        durationSeconds: this.timings.clusterRestoreSeconds,
        onStart: (events) => {
          this.setNodeActivity("cp-1", undefined);
          this.setNodeActivity("cp-2", undefined);
          this.setNodeActivity("cp-0", "admin shell: cluster-restore.sh");
          this.setCaption(DR_CAPTIONS.s4CopyAndRestore(), events);

          const bkp =
            this.backups.find((b) => b.id === this.selectedRestoreBackupId) ?? this.backups[1]!;
          const staticRes = bkp.label
            .replace(/^snapshot_/, "static_kuberesources_")
            .replace(/\.db$/, ".tar.gz");

          this.logCommand(
            PROMPTS.workstation,
            `scp /secure-off-cluster-backup/${bkp.label} /secure-off-cluster-backup/${staticRes} core@cp-0:/home/core/backup/`,
          );
          this.logOutput([
            `${bkp.label.padEnd(48)} 100%  114MB  114.0MB/s   00:01`,
            `${staticRes.padEnd(48)} 100%   42KB   42.0KB/s   00:00`,
          ]);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s4-run-restore",
                prompt:
                  "Both backup files are in /home/core/backup on recovery host cp-0 and etcd is stopped on cp-1 and cp-2. Run the restore.",
                style: "command",
                shellPrompt: PROMPTS.ssh("cp-0"),
                options: [
                  {
                    id: "cluster-restore-sh",
                    label: "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
                    detail: "Restores snapshot + static resources as a single-member cluster and rewinds API state",
                  },
                  {
                    id: "quorum-restore-sh",
                    label: "sudo -E /usr/local/bin/quorum-restore.sh",
                    detail: "Re-use cp-0's local /var/lib/etcd data directory",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "cluster-restore-sh") {
                  this.logCommand(
                    PROMPTS.ssh("cp-0"),
                    "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
                  );
                  this.logOutput(formatClusterRestoreOutput("/home/core/backup", bkp.label, staticRes));
                  return true;
                }
                this.logCommand(PROMPTS.ssh("cp-0"), "sudo -E /usr/local/bin/quorum-restore.sh");
                this.logOutput(
                  [
                    "WARNING: quorum-restore.sh preserves cp-0's local data directory — which already has the accidental namespace deletion! Use cluster-restore.sh to return to the earlier backup.",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s4-run-restore",
                  "Tried quorum-restore.sh when restoring to an earlier backup after an accidental deletion.",
                );
                return false;
              },
              events,
            );
          } else {
            this.logCommand(
              PROMPTS.ssh("cp-0"),
              "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
            );
            this.logOutput(formatClusterRestoreOutput("/home/core/backup", bkp.label, staticRes));
          }
        },
        onComplete: (events) => {
          this.performRewindToSelectedBackup(events);
        },
      },
      {
        id: "s4-quorum-guard-and-stabilize",
        phaseId: "stabilize",
        durationSeconds: this.timings.waitForStableClusterSeconds,
        onStart: (events) => {
          this.setNodeActivity("cp-0", undefined);
          this.setCaption(DR_CAPTIONS.s4Stabilize(), events);
          this.quorumGuardDisabled = true;
          this.logCommand(PROMPTS.workstation, QUORUM_GUARD_OFF_CMD);
          this.logOutput(["etcd.operator.openshift.io/cluster patched"]);
          this.logCommand(PROMPTS.workstation, "oc adm wait-for-stable-cluster");
        },
        onTick: (_dt, elapsed, duration) => {
          // Halfway through stabilization, cp-1 and cp-2 rejoin the restored cluster
          if (elapsed >= duration * 0.4) {
            for (const id of ["cp-1", "cp-2"]) {
              const m = this.members.find((item) => item.nodeId === id);
              if (m && !m.healthy) {
                m.healthy = true;
                m.removed = false;
              }
            }
          }
        },
        onComplete: (events) => {
          for (const id of ["cp-1", "cp-2"]) {
            const m = this.members.find((item) => item.nodeId === id);
            if (m) {
              m.healthy = true;
              m.removed = false;
            }
          }
          this.setOperatorState("etcd", {
            available: true,
            progressing: false,
            degraded: false,
            message: "AllNodesAtLatestRevision",
          });
          this.setOperatorState("kube-apiserver", {
            available: true,
            progressing: false,
            degraded: false,
            message: undefined,
          });
          this.logOutput(formatWaitForStableClusterOutput());
          this.quorumGuardDisabled = false;
          this.logCommand(PROMPTS.workstation, QUORUM_GUARD_ON_CMD);
          this.logOutput(["etcd.operator.openshift.io/cluster patched"]);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s4-pv-followup",
                prompt:
                  "oc adm wait-for-stable-cluster reported 'All clusteroperators are stable' and the quorum guard is back on. What about orders-db's PersistentVolume data?",
                style: "choice",
                options: [
                  {
                    id: "restore-pv-separately",
                    label: "Reconcile/restore orders-db's PersistentVolume data separately",
                    detail: "PV contents are never included in an etcd snapshot",
                  },
                  {
                    id: "pv-already-restored",
                    label: "Nothing needed — cluster-restore.sh restored all PersistentVolume contents too",
                    detail: "Assume etcd snapshot includes PV data",
                  },
                ],
              },
              (choice, ev) => {
                if (choice === "restore-pv-separately") {
                  this.setCaption(DR_CAPTIONS.s4Complete(), ev);
                  this.finishSimulation(ev);
                  return true;
                }
                this.logOutput(
                  [
                    "WARNING: PersistentVolume contents are NEVER stored in an etcd snapshot! App data in orders-db must be restored separately.",
                  ],
                  "warning",
                );
                this.recordMistake(
                  "s4-pv-followup",
                  "Assumed etcd snapshot included PersistentVolume contents (orders-db PV must be restored separately).",
                );
                return false;
              },
              events,
            );
          } else {
            this.setCaption(DR_CAPTIONS.s4Complete(), events);
            this.finishSimulation(events);
          }
        },
      },
    ];
  }

  private executeS4DisableEtcd(): void {
    this.setNodeActivity("cp-1", "admin shell: disable-etcd.sh");
    this.logCommand(PROMPTS.ssh("cp-1"), "sudo -E /usr/local/bin/disable-etcd.sh");
    this.logOutput(formatDisableEtcdOutput("cp-1"));
    this.setNodeActivity("cp-2", "admin shell: disable-etcd.sh");
    this.logCommand(PROMPTS.ssh("cp-2"), "sudo -E /usr/local/bin/disable-etcd.sh");
    this.logOutput(formatDisableEtcdOutput("cp-2"));

    for (const id of ["cp-1", "cp-2"]) {
      const m = this.members.find((item) => item.nodeId === id);
      if (m) {
        m.healthy = false;
        m.isLeader = false;
      }
    }
    const cp0 = this.members.find((item) => item.nodeId === "cp-0");
    if (cp0) {
      cp0.isLeader = false;
    }
    this.setOperatorState("etcd", {
      available: false,
      degraded: true,
      progressing: false,
      message: "EtcdMembersAvailable: NoQuorum (etcd stopped on cp-1, cp-2 for restore)",
    });
    this.setOperatorState("kube-apiserver", {
      available: false,
      degraded: true,
      progressing: false,
      message: "API unavailable while etcd is stopped for snapshot restore",
    });
  }

  private performRewindToSelectedBackup(events: SimEvent[]): void {
    const bkp =
      this.backups.find((b) => b.id === this.selectedRestoreBackupId) ?? this.backups[1]!;

    // Single-member restored etcd comes up on cp-0
    const cp0 = this.members.find((m) => m.nodeId === "cp-0");
    if (cp0) {
      cp0.healthy = true;
      cp0.isLeader = true;
      cp0.removed = false;
    }
    for (const id of ["cp-1", "cp-2"]) {
      const m = this.members.find((item) => item.nodeId === id);
      if (m) {
        m.healthy = false;
        m.removed = true;
      }
    }
    this.setOperatorState("kube-apiserver", {
      available: true,
      progressing: true,
      degraded: false,
      message: "API answering on restored single-member etcd (cp-0)",
    });
    this.setOperatorState("etcd", {
      available: true,
      progressing: true,
      degraded: true,
      message: "Restored single-member etcd on cp-0; disable quorum guard & stabilize",
    });

    // 1. Restore deleted workloads (payments-api, orders-api) from the backup's moment
    for (const saved of this.s4DeletedWorkloadsSaved) {
      this.restoreWorkloadToCluster(saved);
    }
    this.s4DeletedWorkloadsSaved = [];

    // 2. Remove every workload created AFTER the restored backup
    const removedWorkloadIds: Id[] = [];
    for (const w of [...this.cluster.workloads]) {
      if (
        w.createdAtSimSeconds !== undefined &&
        w.createdAtSimSeconds > bkp.takenAtSimSeconds
      ) {
        removedWorkloadIds.push(w.id);
        this.removeWorkloadFromCluster(w.id);
      }
    }

    recomputeNodeAllocations(this.cluster);
    recomputeWorkloadAvailability(this.cluster);

    events.push({
      type: "cluster-restored",
      at: this.clock.now,
      backupId: bkp.id,
      removedWorkloadIds,
    });

    this.logOutput(
      [
        `# Cluster API objects rewound to ${bkp.label}. Restored: payments-api, orders-api. Removed (created after backup): ${removedWorkloadIds.join(", ")}.`,
        "# WARNING: orders-db PersistentVolume contents are NOT in the etcd snapshot — restore PV data separately.",
      ],
      "warning",
    );
    this.setCaption(DR_CAPTIONS.s4Rewind(), events);
  }

  // -------------------------------------------------------------------------
  // Scenario 5: Wrong-backup traps (challenge-focused, also playable in walkthrough)
  // -------------------------------------------------------------------------

  private setupScenario5WrongBackupTraps(): void {
    this.backups = [
      {
        id: "bkp-first-24h",
        label: "snapshot_2026-12-05_091500.db",
        takenAtSimSeconds: -172800,
        version: OPENSHIFT_DR_VERSIONS.cluster,
        location: "off-cluster",
        usable: false,
        reason: "Taken in the first 24 hours after install — contains expired certificates",
      },
      {
        id: "bkp-wrong-z",
        label: "snapshot_2026-12-06_220000.db",
        takenAtSimSeconds: -43200,
        version: OPENSHIFT_DR_VERSIONS.wrongZStream,
        location: "off-cluster",
        usable: false,
        reason: `Taken on ${OPENSHIFT_DR_VERSIONS.wrongZStream}; restoring ${OPENSHIFT_DR_VERSIONS.cluster} requires a backup from the same z-stream`,
      },
      {
        id: "bkp-dirty",
        label: "snapshot_2026-12-07_183000__POSSIBLY_DIRTY__.db",
        takenAtSimSeconds: -5400,
        version: OPENSHIFT_DR_VERSIONS.cluster,
        location: "cp-0:/home/core/assets/backup",
        usable: false,
        reason: "Taken with --force during an active rollout (__POSSIBLY_DIRTY__) and still on-node",
      },
    ];

    this.steps = [
      {
        id: "s5-audit-backups",
        phaseId: "audit-backups",
        durationSeconds: 30,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s5Start(), events);
          this.logCommand(PROMPTS.workstation, "oc get clusterversion version");
          this.logOutput([
            "NAME      VERSION   AVAILABLE   PROGRESSING   SINCE   STATUS",
            "version   4.22.24   True        False         12h     Cluster version is 4.22.24",
          ]);
          this.logOutput([
            "# Existing backup inventory:",
            "# 1) snapshot_2026-12-05_091500.db  (4.22.24, taken 4h after cluster install, off-cluster)",
            "# 2) snapshot_2026-12-06_220000.db  (4.22.20, taken before last z-stream update, off-cluster)",
            "# 3) snapshot_2026-12-07_183000__POSSIBLY_DIRTY__.db  (4.22.24, --force, on cp-0)",
          ]);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s5-audit-backups",
                prompt:
                  "Cluster is running 4.22.24. Inspect the three existing backups on the timeline. Which one can you rely on for disaster recovery?",
                style: "choice",
                options: [
                  {
                    id: "take-fresh",
                    label: "None of them — take a fresh 4.22.24 backup now from a single control-plane host",
                    detail: "All three violate OpenShift 4.22 backup usability rules",
                  },
                  {
                    id: "use-4-22-20",
                    label: "Use snapshot_2026-12-06_220000.db (4.22.20) — same 4.22 minor version",
                    detail: "Rely on the pre-update backup",
                  },
                  {
                    id: "use-first-24h",
                    label: "Use snapshot_2026-12-05_091500.db — it is 4.22.24 and off-cluster",
                    detail: "Taken 4 hours after initial install",
                  },
                  {
                    id: "use-dirty",
                    label: "Use snapshot_2026-12-07_183000__POSSIBLY_DIRTY__.db on cp-0",
                    detail: "Taken with --force during an active rollout",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "take-fresh") {
                  this.logOutput([
                    "# Correct: none of the three existing backups are safe to restore onto 4.22.24. Taking a fresh backup now.",
                  ]);
                  return true;
                }
                if (choice === "use-4-22-20") {
                  this.logOutput(
                    [
                      "REFUSED: A restore requires a backup from the exact same z-stream (4.22.24). A 4.22.20 backup cannot be restored onto 4.22.24.",
                    ],
                    "error",
                  );
                  this.recordMistake(
                    "s5-audit-backups",
                    "Selected a 4.22.20 backup for a 4.22.24 cluster — violates the same-z-stream rule.",
                  );
                  return false;
                }
                if (choice === "use-first-24h") {
                  this.logOutput(
                    [
                      "WARNING: Do not take or rely on backups from the first 24 hours after installation — they contain expired certificates!",
                    ],
                    "error",
                  );
                  this.recordMistake(
                    "s5-audit-backups",
                    "Selected a backup taken within the first 24 hours after install (contains expired certificates).",
                  );
                  return false;
                }
                this.logOutput(
                  [
                    "WARNING: __POSSIBLY_DIRTY__ backups were forced during a rollout and may be inconsistent — plus it is stored on-node.",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s5-audit-backups",
                  "Relied on a --force __POSSIBLY_DIRTY__ backup left on-node.",
                );
                return false;
              },
              events,
            );
          } else {
            this.logOutput(
              [
                "# Audit result: 4.22.20 fails same-z-stream rule; first-24h backup has expired certificates; __POSSIBLY_DIRTY__ was forced during rollout. Taking a fresh 4.22.24 backup.",
              ],
              "warning",
            );
          }
        },
      },
      {
        id: "s5-single-host-backup",
        phaseId: "single-host",
        durationSeconds: this.timings.backupSeconds,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s5SingleHost(), events);
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s5-single-host-cmd",
                prompt:
                  "Take a clean etcd backup for OpenShift 4.22.24. Pick the right command.",
                style: "command",
                shellPrompt: PROMPTS.workstation,
                options: [
                  {
                    id: "single-cp0",
                    label:
                      "oc debug --as-root node/cp-0  # then chroot /host && /usr/local/bin/cluster-backup.sh /home/core/assets/backup",
                    detail: "Back up from ONE single control-plane host only",
                  },
                  {
                    id: "all-three-nodes",
                    label:
                      "for n in cp-0 cp-1 cp-2; do oc debug --as-root node/$n -- chroot /host /usr/local/bin/cluster-backup.sh /home/core/assets/backup; done",
                    detail: "Back up all three control-plane nodes 'to be safe'",
                  },
                  {
                    id: "force-cp0",
                    label:
                      "oc debug --as-root node/cp-0 -- chroot /host /usr/local/bin/cluster-backup.sh --force /home/core/assets/backup",
                    detail: "Always pass --force so the script never aborts",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "single-cp0") {
                  this.executeS5Backup();
                  return true;
                }
                if (choice === "all-three-nodes") {
                  this.logCommand(
                    PROMPTS.workstation,
                    "for n in cp-0 cp-1 cp-2; do oc debug --as-root node/$n -- chroot /host /usr/local/bin/cluster-backup.sh /home/core/assets/backup; done",
                  );
                  this.logOutput(
                    [
                      "MISTAKE: Do not take a backup from each control plane host in the cluster! Only back up from a single control-plane host (snapshots have high I/O cost).",
                    ],
                    "error",
                  );
                  this.recordMistake(
                    "s5-single-host-cmd",
                    "Backed up all three control-plane nodes instead of a single control-plane host.",
                  );
                  return false;
                }
                this.logCommand(
                  PROMPTS.debugRoot,
                  "/usr/local/bin/cluster-backup.sh --force /home/core/assets/backup",
                );
                this.logOutput(
                  [
                    "WARNING: Do not use --force routinely — it bypasses the Progressing guard and risks __POSSIBLY_DIRTY__ backups.",
                  ],
                  "warning",
                );
                this.recordMistake(
                  "s5-single-host-cmd",
                  "Passed --force unnecessarily to cluster-backup.sh.",
                );
                return false;
              },
              events,
            );
          } else {
            this.executeS5Backup();
          }
        },
      },
      {
        id: "s5-off-cluster-storage",
        phaseId: "off-cluster",
        durationSeconds: this.timings.offClusterCopySeconds,
        onStart: (events) => {
          this.setNodeActivity("cp-0", undefined);
          this.setCaption(DR_CAPTIONS.s5Storage(), events);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s5-storage-choice",
                prompt:
                  "How should you store snapshot_2026-12-07_201200.db and static_kuberesources_2026-12-07_201200.tar.gz?",
                style: "choice",
                options: [
                  {
                    id: "store-both-off-cluster",
                    label:
                      "Copy both files to secure storage outside the OpenShift environment (keep static_kuberesources separate if etcd encryption is on)",
                    detail: "Both files from the same backup are required to restore",
                  },
                  {
                    id: "only-snapshot-db",
                    label: "Copy only snapshot_2026-12-07_201200.db off-cluster and discard the tar.gz",
                    detail: "Save storage by keeping only the database snapshot",
                  },
                  {
                    id: "keep-on-cp0",
                    label: "Keep both files in /home/core/assets/backup on cp-0",
                    detail: "Avoid copying files off the node",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "store-both-off-cluster") {
                  this.executeS5CopyOffCluster();
                  return true;
                }
                if (choice === "only-snapshot-db") {
                  this.logOutput(
                    [
                      "ERROR: Both snapshot_<ts>.db and static_kuberesources_<ts>.tar.gz from the same backup are required to restore (and static_kuberesources holds encryption keys if etcd encryption is on).",
                    ],
                    "error",
                  );
                  this.recordMistake(
                    "s5-storage-choice",
                    "Discarded static_kuberesources_*.tar.gz — both matching files are required to restore.",
                  );
                  return false;
                }
                this.logOutput(
                  [
                    "WARNING: Backups must be stored in a secure location outside the OpenShift environment.",
                  ],
                  "warning",
                );
                this.recordMistake(
                  "s5-storage-choice",
                  "Left backup files on cp-0 instead of storing them outside the OpenShift environment.",
                );
                return false;
              },
              events,
            );
          } else {
            this.executeS5CopyOffCluster();
          }
        },
        onComplete: (events) => {
          this.setCaption(DR_CAPTIONS.s5Complete(), events);
          this.finishSimulation(events);
        },
      },
    ];
  }

  private executeS5Backup(): void {
    this.setNodeActivity("cp-0", "admin shell: cluster-backup.sh");
    this.logCommand(PROMPTS.workstation, "oc debug --as-root node/cp-0");
    this.logCommand(PROMPTS.debugRoot, "chroot /host");
    this.logCommand(
      PROMPTS.debugRoot,
      "/usr/local/bin/cluster-backup.sh /home/core/assets/backup",
    );
    this.logOutput(
      formatClusterBackupSuccessOutput("/home/core/assets/backup", "2026-12-07_201200"),
    );
    this.backups.push({
      id: "bkp-s5-fresh",
      label: "snapshot_2026-12-07_201200.db",
      takenAtSimSeconds: this.clock.now,
      version: OPENSHIFT_DR_VERSIONS.cluster,
      location: "cp-0:/home/core/assets/backup",
      usable: true,
    });
  }

  private executeS5CopyOffCluster(): void {
    this.logCommand(
      PROMPTS.workstation,
      "scp core@cp-0:/home/core/assets/backup/*_2026-12-07_201200.* /secure-off-cluster-backup/",
    );
    this.logOutput([
      "snapshot_2026-12-07_201200.db                    100%  114MB  114.0MB/s   00:01",
      "static_kuberesources_2026-12-07_201200.tar.gz    100%   42KB   42.0KB/s   00:00",
    ]);
    const bkp = this.backups.find((b) => b.id === "bkp-s5-fresh");
    if (bkp) {
      bkp.location = "off-cluster";
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 6: Wrong-procedure traps (challenge-focused, also playable in walkthrough)
  // -------------------------------------------------------------------------

  private setupScenario6WrongProcedureTraps(): void {
    this.backups = [
      {
        id: "bkp-s6-1h",
        label: "snapshot_2026-12-07_190035.db",
        takenAtSimSeconds: -3600,
        version: OPENSHIFT_DR_VERSIONS.cluster,
        location: "off-cluster",
        usable: true,
      },
    ];
    for (const spec of POST_BACKUP_WORKLOADS) {
      this.addWorkloadToCluster(spec);
    }

    this.steps = [
      {
        id: "s6-quorum-intact-trap",
        phaseId: "choose-path",
        durationSeconds: 30,
        onStart: (events) => {
          this.faultControlPlaneNode("cp-1", events);
          this.setOperatorState("etcd", {
            available: true,
            degraded: true,
            progressing: false,
            message:
              "EtcdMembersDegraded (UnhealthyMembers): 2 of 3 members are available, cp-1 is unhealthy",
          });
          this.fireAlertOnce(
            {
              id: "etcd-members-down-s6",
              name: "etcdMembersDown",
              severity: "critical",
              message: "1 of 3 etcd members down (cp-1); 2 of 3 quorum intact, no failure tolerance.",
              firedAtSimSeconds: this.clock.now,
              nodeId: "cp-1",
            },
            events,
          );
          this.logCommand(PROMPTS.workstation, ETCD_AVAILABLE_QUERY_CMD);
          this.logOutput(["2 of 3 members are available, cp-1 is unhealthy"]);
          this.setCaption(DR_CAPTIONS.s6Start(), events);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s6-quorum-intact-trap",
                prompt:
                  "cp-1 faulted, leaving 2 of 3 members healthy. You CAN retrieve data using the Kubernetes API server. Which recovery procedure do you choose?",
                style: "command",
                shellPrompt: PROMPTS.workstation,
                options: [
                  {
                    id: "replace-member",
                    label:
                      "Replace the single unhealthy member (backup -> etcdctl member remove -> quorum guard -> secrets -> BMH)",
                    detail: "Keeps the cluster live and preserves all workloads deployed since the last backup",
                  },
                  {
                    id: "cluster-restore-trap",
                    label: "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
                    detail: "Restore from the 1-hour-old backup",
                  },
                  {
                    id: "quorum-restore-trap",
                    label: "sudo -E /usr/local/bin/quorum-restore.sh",
                    detail: "Force a new single-member cluster on cp-0",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "replace-member") {
                  return true;
                }
                if (choice === "cluster-restore-trap") {
                  this.logCommand(
                    PROMPTS.ssh("cp-0"),
                    "sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup",
                  );
                  this.logOutput(
                    [
                      "BIG MISTAKE: If you are able to retrieve data using the Kubernetes API server, etcd is available and you must NOT restore! Restoring from backup is destructive overkill that takes the cluster back in time.",
                    ],
                    "error",
                  );
                  this.recordDataLossMistake(
                    "s6-quorum-intact-trap",
                    "Reached for cluster-restore.sh when 2-of-3 quorum was intact — destructive overkill causing unnecessary rewind and data loss.",
                    30,
                  );
                  return false;
                }
                this.logCommand(PROMPTS.ssh("cp-0"), "sudo -E /usr/local/bin/quorum-restore.sh");
                this.logOutput(
                  [
                    "MISTAKE: quorum-restore.sh is for quorum loss (2 of 3 lost), not single-member replacement.",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s6-quorum-intact-trap",
                  "Chose quorum-restore.sh while 2-of-3 quorum was intact.",
                );
                return false;
              },
              events,
            );
          } else {
            this.logOutput([
              "# Correct path: because you can retrieve data from the API server and 2 of 3 members are healthy, replace the single unhealthy member (do NOT run cluster-restore.sh).",
            ]);
          }
        },
      },
      {
        id: "s6-power-on-trap",
        phaseId: "replace-member",
        durationSeconds: 30,
        onStart: (events) => {
          // Remove cp-1 member, turn off quorum guard, delete secrets, start BMH replacement
          const cp1 = this.members.find((m) => m.nodeId === "cp-1");
          if (cp1) cp1.removed = true;
          this.quorumGuardDisabled = true;
          this.logCommand(PROMPTS.workstation, "oc rsh -n openshift-etcd etcd-cp-0");
          this.logCommand(PROMPTS.debugRoot, `etcdctl member remove ${ETCD_MEMBER_IDS["cp-1"]}`);
          this.logOutput([`Member ${ETCD_MEMBER_IDS["cp-1"]} removed from cluster`]);
          this.logCommand(PROMPTS.workstation, QUORUM_GUARD_OFF_CMD);
          this.logOutput(["etcd.operator.openshift.io/cluster patched"]);
          this.transitionNodeLifecycle("cp-1", "post", events, "iLO 6 UEFI POST", 0.3);
          this.setCaption(DR_CAPTIONS.s6PowerOnTrap(), events);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s6-power-on-trap",
                prompt:
                  "cp-1's replacement is still provisioning (2 of 3 members active, zero failure tolerance). Should you power on or reboot another control-plane node now?",
                style: "choice",
                options: [
                  {
                    id: "wait-complete",
                    label:
                      "Wait — do not power on or disrupt other control-plane nodes until cp-1 replacement completes",
                    detail: "With 2 members etcd cannot tolerate another failure",
                  },
                  {
                    id: "power-on-early",
                    label: "Power on / reboot cp-2 now while waiting for cp-1's POST",
                    detail: "Overlap control-plane maintenance to save time",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "wait-complete") {
                  return true;
                }
                this.logOutput(
                  [
                    "MISTAKE: Do not power on other control plane nodes until the unhealthy etcd member replacement is complete! With 2 members etcd cannot tolerate another failure.",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s6-power-on-trap",
                  "Attempted to power on / disrupt another control-plane node before unhealthy member replacement completed.",
                );
                return false;
              },
              events,
            );
          } else {
            this.logOutput([
              "# Safe choice: wait for cp-1 replacement to finish before touching any other control-plane node.",
            ]);
          }
        },
        onTick: (_dt, elapsed, duration) => {
          this.setNodeProgress("cp-1", 0.3 + 0.7 * Math.min(1, elapsed / Math.max(1, duration)));
        },
        onComplete: (events) => {
          this.recoverControlPlaneNode("cp-1", "d71f3b90c4e866a9", events);
          this.resolveAlert("etcd-members-down-s6", events);
        },
      },
      {
        id: "s6-quorum-guard-trap",
        phaseId: "quorum-guard",
        durationSeconds: 30,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s6QuorumGuardTrap(), events);
          this.logCommand(PROMPTS.workstation, "oc rsh -n openshift-etcd etcd-cp-0");
          this.logCommand(PROMPTS.debugRoot, "etcdctl member list -w table");
          this.logOutput(
            formatEtcdMemberListTable(this.buildDatastoreState(), {
              newMemberIdFor: { "cp-1": "d71f3b90c4e866a9" },
            }),
          );

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s6-quorum-guard-trap",
                prompt:
                  "cp-1 rejoined (3 of 3 healthy), but useUnsupportedUnsafeNonHANonProductionUnstableEtcd is still true. What command must you run?",
                style: "command",
                shellPrompt: PROMPTS.workstation,
                options: [
                  {
                    id: "reenable-guard",
                    label: QUORUM_GUARD_ON_CMD,
                    detail: "Re-enable the etcd quorum guard and verify AllNodesAtLatestRevision",
                  },
                  {
                    id: "keep-guard-off",
                    label: "Leave unsupportedConfigOverrides enabled for future replacements",
                    detail: "Skip patching etcd/cluster back",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "reenable-guard") {
                  this.executeS6GuardOn();
                  return true;
                }
                this.logOutput(
                  [
                    "ERROR: Leaving the quorum guard disabled runs etcd in an unsupported non-HA configuration!",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s6-quorum-guard-trap",
                  "Forgot to re-enable the etcd quorum guard (unsupportedConfigOverrides: null).",
                );
                return false;
              },
              events,
            );
          } else {
            this.executeS6GuardOn();
          }
        },
      },
      {
        id: "s6-tech-preview-trap",
        phaseId: "tech-preview",
        durationSeconds: 30,
        onStart: (events) => {
          this.setCaption(DR_CAPTIONS.s6TechPreviewTrap(), events);
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s6-tech-preview-trap",
                prompt:
                  "Post-incident: a teammate proposes enabling OpenShift 4.22 automated etcd backups (EtcdBackup / recurring Backup CR) on this production cluster. What do you do?",
                style: "choice",
                options: [
                  {
                    id: "keep-tp-off",
                    label:
                      "Decline on production — automated backups are Technology Preview in 4.22 and require TechPreviewNoUpgrade",
                    detail:
                      "TechPreviewNoUpgrade prevents minor version updates, cannot be disabled, and must not be enabled on production clusters",
                  },
                  {
                    id: "enable-tp",
                    label: "Enable TechPreviewNoUpgrade and configure recurring Backup CRs on production",
                    detail: "Automate etcd backups immediately in production",
                  },
                ],
              },
              (choice, _ev) => {
                if (choice === "keep-tp-off") {
                  this.logOutput([
                    "# Correct: TechPreviewNoUpgrade prevents minor version updates, cannot be disabled, and must not be enabled on production clusters.",
                  ]);
                  return true;
                }
                this.logOutput(
                  [
                    "MISTAKE: Automated backups (EtcdBackup / Backup CR) are Technology Preview in 4.22 and require TechPreviewNoUpgrade, which prevents minor version updates, cannot be disabled, and must NOT be enabled on production clusters!",
                  ],
                  "error",
                );
                this.recordMistake(
                  "s6-tech-preview-trap",
                  "Enabled TechPreviewNoUpgrade for automated etcd backups on production — blocks future minor version updates permanently.",
                );
                return false;
              },
              events,
            );
          } else {
            this.logOutput([
              "# Post-incident check: keep TechPreviewNoUpgrade OFF in production — automated etcd backups are Technology Preview in 4.22 and enabling TechPreviewNoUpgrade permanently prevents minor version updates.",
            ]);
          }
        },
        onComplete: (events) => {
          this.setCaption(DR_CAPTIONS.s6Complete(), events);
          this.finishSimulation(events);
        },
      },
    ];
  }

  private executeS6GuardOn(): void {
    this.quorumGuardDisabled = false;
    this.logCommand(PROMPTS.workstation, QUORUM_GUARD_ON_CMD);
    this.logOutput(["etcd.operator.openshift.io/cluster patched"]);
    this.logCommand(PROMPTS.workstation, NODE_INSTALLER_QUERY_CMD);
    this.logOutput(["AllNodesAtLatestRevision"]);
    this.setOperatorState("etcd", {
      available: true,
      progressing: false,
      degraded: false,
      message: "AllNodesAtLatestRevision",
    });
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  private startNextStep(events: SimEvent[]): void {
    this.currentStepIndex += 1;
    this.currentStepElapsed = 0;

    const step = this.steps[this.currentStepIndex];
    if (!step) {
      this.finishSimulation(events);
      return;
    }

    if (step.phaseId !== this.currentPhaseId) {
      this.currentPhaseId = step.phaseId;
      events.push({
        type: "phase-changed",
        at: this.clock.now,
        phaseId: step.phaseId,
      });
    }

    step.onStart?.(events);
  }

  private finishSimulation(events: SimEvent[]): void {
    if (this.finished) return;
    this.finished = true;
    this.stalled = false;
    this.pendingDecisionSpec = null;
    for (const node of this.cluster.nodes) {
      if (node.activity !== undefined) {
        delete node.activity;
      }
    }
    events.push({
      type: "finished",
      at: this.clock.now,
      success: true,
    });
  }

  private openDecision(
    decision: Decision,
    onChoose: (optionId: Id, events: SimEvent[]) => boolean,
    events: SimEvent[],
  ): void {
    this.pendingDecisionSpec = { decision, onChoose };
    this.stalled = true;
    events.push({
      type: "decision-required",
      at: this.clock.now,
      decision: {
        ...decision,
        options: decision.options.map((o) => ({ ...o })),
      },
    });
  }

  private setCaption(caption: Caption, events: SimEvent[]): void {
    this.caption = caption;
    events.push({
      type: "caption",
      at: this.clock.now,
      caption: {
        ...caption,
        term: caption.term ? { ...caption.term } : undefined,
      },
    });
  }

  private setOperatorState(
    id: Id,
    patch: Partial<Pick<ComponentState, "available" | "progressing" | "degraded" | "message">>,
  ): void {
    const op = this.operators.find((o) => o.id === id);
    if (!op) return;
    if (patch.available !== undefined) op.available = patch.available;
    if (patch.progressing !== undefined) op.progressing = patch.progressing;
    if (patch.degraded !== undefined) op.degraded = patch.degraded;
    if ("message" in patch) {
      op.message = patch.message;
    }
  }

  private setNodeActivity(nodeId: Id, activity: string | undefined): void {
    const node = this.cluster.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    if (activity === undefined) {
      delete node.activity;
    } else {
      node.activity = activity;
    }
  }

  private setNodeProgress(nodeId: Id, progress: number): void {
    const node = this.cluster.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    node.progress = Math.max(0, Math.min(1, progress));
  }

  private transitionNodeLifecycle(
    nodeId: Id,
    to: NodeState["lifecycle"],
    events: SimEvent[],
    activity?: string,
    progress?: number,
  ): void {
    const node = this.cluster.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const from = node.lifecycle;
    setNodeLifecycleState(this.cluster, node, to);
    if (activity !== undefined) {
      node.activity = activity;
    }
    if (progress !== undefined) {
      node.progress = progress;
    }
    if (from !== to) {
      events.push({
        type: "node-lifecycle",
        at: this.clock.now,
        nodeId,
        from,
        to,
      });
    }
  }

  private faultControlPlaneNode(nodeId: Id, events: SimEvent[]): void {
    markNodeDegraded(this.cluster, nodeId, true);
    this.transitionNodeLifecycle(nodeId, "failed", events, "Hardware fault (BMC unreachable)");
    const member = this.members.find((m) => m.nodeId === nodeId);
    if (member) {
      member.healthy = false;
      member.isLeader = false;
    }
  }

  private recoverControlPlaneNode(nodeId: Id, newMemberId: string, events: SimEvent[]): void {
    markNodeDegraded(this.cluster, nodeId, false);
    this.transitionNodeLifecycle(nodeId, "ready", events);
    const member = this.members.find((m) => m.nodeId === nodeId);
    if (member) {
      member.healthy = true;
      member.removed = false;
      member.memberId = newMemberId;
    }
  }

  private addWorkloadToCluster(spec: PostBackupWorkloadSpec): void {
    const workload: WorkloadState = {
      id: spec.id,
      name: spec.name,
      kind: spec.kind,
      replicas: spec.replicas,
      cpuPerReplica: spec.cpuPerReplica,
      disruption: spec.disruption ? { ...spec.disruption } : undefined,
      colorIndex: spec.colorIndex,
      availableReplicas: 0,
      sloTarget: spec.sloTarget,
      createdAtSimSeconds: spec.createdAtSimSeconds,
    };
    this.cluster.workloads.push(workload);

    for (let i = 0; i < spec.replicas; i++) {
      const target = selectBestNode(workload, this.cluster, this.rng);
      this.cluster.pods.push({
        id: `${spec.id}-${i}`,
        workloadId: spec.id,
        nodeId: target ? target.id : null,
        phase: target ? "running" : "pending",
        remainingSeconds: 0,
      });
      recomputeNodeAllocations(this.cluster);
    }
    recomputeWorkloadAvailability(this.cluster);
  }

  private restoreWorkloadToCluster(saved: WorkloadState): void {
    if (this.cluster.workloads.some((w) => w.id === saved.id)) {
      return;
    }
    const restored: WorkloadState = {
      ...saved,
      disruption: saved.disruption ? { ...saved.disruption } : undefined,
      availableReplicas: 0,
    };
    this.cluster.workloads.push(restored);
    for (let i = 0; i < restored.replicas; i++) {
      const target = selectBestNode(restored, this.cluster, this.rng);
      this.cluster.pods.push({
        id: `${restored.id}-${i}`,
        workloadId: restored.id,
        nodeId: target ? target.id : null,
        phase: target ? "running" : "pending",
        remainingSeconds: 0,
      });
      recomputeNodeAllocations(this.cluster);
    }
    recomputeWorkloadAvailability(this.cluster);
  }

  private removeWorkloadFromCluster(workloadId: Id): void {
    const idx = this.cluster.workloads.findIndex((w) => w.id === workloadId);
    if (idx >= 0) {
      this.cluster.workloads.splice(idx, 1);
    }
    for (let i = this.cluster.pods.length - 1; i >= 0; i--) {
      if (this.cluster.pods[i]?.workloadId === workloadId) {
        this.cluster.pods.splice(i, 1);
      }
    }
    recomputeNodeAllocations(this.cluster);
    recomputeWorkloadAvailability(this.cluster);
  }

  private fireAlertOnce(alert: AlertState, events: SimEvent[]): void {
    if (this.alerts.some((a) => a.id === alert.id)) return;
    this.alerts.push(alert);
    events.push({
      type: "alert-fired",
      at: this.clock.now,
      alert: { ...alert },
    });
  }

  private resolveAlert(alertId: Id, events: SimEvent[]): void {
    const idx = this.alerts.findIndex((a) => a.id === alertId);
    if (idx < 0) return;
    this.alerts.splice(idx, 1);
    events.push({
      type: "alert-resolved",
      at: this.clock.now,
      alertId,
    });
  }

  private logCommand(shellPrompt: string, command: string): void {
    this.pushLog({
      at: this.clock.now,
      text: command,
      kind: "command",
      shellPrompt,
      level: "info",
    });
  }

  private logOutput(lines: readonly string[], level: LogLine["level"] = "info"): void {
    for (const line of lines) {
      this.pushLog({
        at: this.clock.now,
        text: line,
        kind: "output",
        level,
      });
    }
  }

  private pushLog(line: LogLine): void {
    this.operationLog.push(line);
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
    }
  }

  private recordMistake(decisionId: Id, note: string): void {
    this.mistakes.push({ decisionId, note });
  }

  private recordDataLossMistake(decisionId: Id, note: string, extraPenalty: number): void {
    this.mistakes.push({ decisionId, note });
    this.dataLossPenalties += extraPenalty;
    this.dataLossNotes.push(note);
  }

  private recordAvailability(dt: number): void {
    if (dt <= 0) return;
    this.totalTrackedSeconds += dt;
    this.tracker.record(dt, this.cluster.workloads);
    const apiOp = this.operators.find((o) => o.id === "kube-apiserver");
    if (!apiOp || apiOp.available) {
      this.apiAvailableSeconds += dt;
    }
  }

  private buildDatastoreState(): DatastoreState {
    const total = this.members.length;
    const healthy = this.members.filter((m) => m.healthy && !m.removed);
    const unhealthy = this.members.filter((m) => !m.healthy || m.removed);
    const activeRemovedCount = this.members.filter((m) => m.removed).length;

    let quorum: DatastoreState["quorum"];
    let message: string;

    if (healthy.length === total) {
      quorum = "healthy";
      message = `${healthy.length} of ${total} members are available`;
    } else if (healthy.length >= 2) {
      quorum = "no-tolerance";
      const unhealthyNames = unhealthy.map((m) => m.name).join(", ");
      message = `${healthy.length} of ${total} members are available, ${unhealthyNames} is unhealthy`;
    } else if (healthy.length === 1 && activeRemovedCount === 2 && healthy[0]?.isLeader) {
      // Temporary single-member recovery cluster after quorum-restore.sh or cluster-restore.sh
      quorum = "no-tolerance";
      message = `1 of 1 recovery member available on ${healthy[0].name} (re-create lost peers to restore HA)`;
    } else {
      quorum = "lost";
      const unhealthyNames = unhealthy.map((m) => m.name).join(", ");
      message = `${healthy.length} of ${total} members are available, ${unhealthyNames} are unhealthy (NoQuorum)`;
    }

    return {
      kind: "etcd",
      members: this.members.map((m) => ({
        nodeId: m.nodeId,
        name: m.name,
        healthy: m.healthy,
        isLeader: m.isLeader,
        removed: m.removed ? true : undefined,
      })),
      quorum,
      message,
    };
  }

  private computeOverallProgress(): number {
    if (this.finished) return 1;
    if (this.currentStepIndex < 0) return 0;
    const step = this.steps[this.currentStepIndex];
    const stepFrac =
      step && step.durationSeconds > 0
        ? Math.min(1, this.currentStepElapsed / step.durationSeconds)
        : 0;
    return Math.max(
      0,
      Math.min(0.99, (this.currentStepIndex + stepFrac) / Math.max(1, this.totalStepsPlanned)),
    );
  }

  private buildDebrief(apiAvailability: number): DebriefEntry[] {
    const entries: DebriefEntry[] = [];
    const apiPct = (apiAvailability * 100).toFixed(2);
    entries.push({
      title: "API availability & quorum",
      body:
        `Kubernetes API availability over ${formatSimDuration(this.clock.now)}: ${apiPct}%. ` +
        `Final etcd quorum guard state: ${this.quorumGuardDisabled ? "DISABLED (unsafe!)" : "enabled (safe)"}.`,
    });

    if (this.dataLossNotes.length > 0) {
      entries.push({
        title: "Data loss risk (extra score weight)",
        body:
          "Data-loss mistakes carry extra weight in Disaster Recovery scoring: " +
          this.dataLossNotes.join(" "),
      });
    } else {
      entries.push({
        title: "Data preservation",
        body:
          "Zero unnecessary data loss! You chose the least-destructive recovery path and avoided rewinding further back than needed.",
      });
    }

    entries.push({
      title: "Key OpenShift 4.22 DR takeaways",
      body:
        "1) Back up from ONE control-plane host with cluster-backup.sh (never --force routinely, never in the first 24 h after install, same z-stream required for restore, store both files off-cluster). " +
        "2) If you can retrieve data using the Kubernetes API server, etcd is available and you must NOT restore — replace a single unhealthy member instead. " +
        "3) On quorum loss with a surviving host, quorum-restore.sh needs no backup and keeps newer data; cluster-restore.sh is a destructive last resort and never restores PersistentVolume contents. " +
        "4) Always finish with oc adm wait-for-stable-cluster and ensure unsupportedConfigOverrides is patched back to null. " +
        "5) Automated etcd backups in 4.22 require TechPreviewNoUpgrade, which blocks minor updates and must not be enabled on production clusters.",
    });

    if (this.s1ForcedDirty) {
      entries.push({
        title: "Avoid --force during rollouts",
        body:
          "When cluster-backup.sh prints 'Aborting!' because an operator is Progressing, wait for Progressing=False instead of creating a __POSSIBLY_DIRTY__ snapshot.",
      });
    }

    // Reference unused-guard helper cleanly if ever needed in debrief
    if (this.scenarioId === "one-cp-dies" || this.scenarioId === "two-cp-die") {
      entries.push({
        title: "If etcd pods stall during recovery",
        body: `If only two etcd pods appear or rollout stalls, force a redeployment with a unique timestamp: ${FORCE_REDEPLOY_CMD}`,
      });
    }

    return entries;
  }
}
