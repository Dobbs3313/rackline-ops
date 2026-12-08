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
  recomputeWorkloadAvailability,
  SeededRng,
  SimClock,
} from "../../../core";
import type {
  AlertState,
  Caption,
  CertificateState,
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
} from "../../../core/contracts";
import {
  CERT_ROTATION_GROUP_CONFIGS,
  CERT_ROTATION_LESSON_CONFIG,
  CERT_ROTATION_TIMING_DEFAULTS,
  DOCUMENTED_CERT_LIFETIME_DAYS,
  type CertRotationTimingConfig,
} from "../../../lessons/cert-rotation/cluster";
import { CLOUDFOUNDRY_VOCABULARY } from "../simulation";
import { CERT_ROTATION_CAPTIONS } from "./captions";
import {
  buildTrustLinks,
  CA_GUIDS,
  CERT_IDS,
  cloneCertificates,
  createInitialCertificates,
  daysFromNow,
  initNodeTrust,
} from "./certificates";
import {
  CERT_COMMANDS,
  CERT_SHELL_PROMPTS,
  ROTATION_STATUS,
  SAFETY_VIOLATIONS,
  VERBATIM_OUTPUTS,
  VERBATIM_QUOTES,
} from "./commands";
import { InPlaceApplyRunner } from "./inPlaceApply";

export const CERT_ROTATION_VOCABULARY: PlatformVocabulary = {
  ...CLOUDFOUNDRY_VOCABULARY,
};

export interface CertRotationSimOptions {
  timings?: Partial<CertRotationTimingConfig>;
}

interface PendingDecisionSpec {
  decision: Decision;
  /** Returns true if the decision is resolved and simulation should continue. */
  onChoose: (optionId: Id, events: SimEvent[]) => boolean;
}

interface SimStep {
  id: string;
  phaseId: Id;
  /** Fixed duration for timed steps; omit or set `waitForApply: true` for BOSH Apply Changes steps. */
  durationSeconds: number;
  waitForApply?: boolean;
  onStart?: (events: SimEvent[]) => void;
  onComplete?: (events: SimEvent[]) => void;
}

const MAX_LOG_LINES = 200;

const ALL_BOSH_GROUP_IDS: ReadonlySet<Id> = new Set(
  CERT_ROTATION_GROUP_CONFIGS.filter((g) => g.id !== "ops_manager").map((g) => g.id),
);

const EAR_AND_SERVICE_GROUP_IDS: ReadonlySet<Id> = new Set(
  CERT_ROTATION_GROUP_CONFIGS.filter(
    (g) => g.id !== "ops_manager" && g.id !== "bosh_director",
  ).map((g) => g.id),
);

const EAR_ONLY_GROUP_IDS: ReadonlySet<Id> = new Set(
  CERT_ROTATION_GROUP_CONFIGS.filter((g) => g.inEarDeploy).map((g) => g.id),
);

const DIRECTOR_ONLY_GROUP_IDS: ReadonlySet<Id> = new Set(["bosh_director"]);
const ROUTER_ONLY_GROUP_IDS: ReadonlySet<Id> = new Set(["router"]);

function cloneSpec(spec: ClusterSpec): ClusterSpec {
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

function getPhasesForScenario(scenarioId: Id): PhaseInfo[] {
  switch (scenarioId) {
    case "whats-expiring":
      return [
        { id: "inventory", label: "Certificates Page" },
        { id: "cli-check", label: "CLI & API Check" },
        { id: "procedures", label: "Match Procedures" },
      ];
    case "standard-ca-rotation":
      return [
        { id: "check", label: "Check Expiry" },
        { id: "generate", label: "1. Generate CA" },
        { id: "apply-1", label: "2. Apply #1" },
        { id: "activate", label: "3. Activate CA" },
        { id: "regen-leaves", label: "4-5. Regen Leaves" },
        { id: "apply-2", label: "6. Apply #2" },
        { id: "delete-old", label: "7. Delete Old CA" },
        { id: "apply-3", label: "8. Apply #3" },
      ];
    case "leaf-only-rotation":
      return [
        { id: "check", label: "Check Expiry" },
        { id: "regenerate", label: "Regenerate Leaves" },
        { id: "apply", label: "Apply Changes (1x)" },
        { id: "verify", label: "Verify" },
      ];
    case "gorouter-cert-replacement":
      return [
        { id: "inspect", label: "Inspect Gorouter" },
        { id: "replace", label: "EAR > Networking" },
        { id: "apply", label: "Apply Changes (1x)" },
        { id: "load-balancer", label: "Load Balancer" },
      ];
    case "out-of-order-traps":
      return [
        { id: "trap-activate-early", label: "Trap 1: Activate" },
        { id: "trap-regen-ca", label: "Trap 2: Generate" },
        { id: "trap-tile-left-out", label: "Trap 3: Left Out" },
        { id: "trap-delete-early", label: "Trap 4: Delete" },
        { id: "complete", label: "Correct Order" },
      ];
    case "forgot-services-tls-ca":
      return [
        { id: "generate", label: "Generate CA" },
        { id: "disruption", label: "Services Impact" },
        { id: "maestro-path", label: "Maestro Procedure" },
      ];
    case "expired-nats-ca":
      return [
        { id: "expired", label: "NATS CA Expired" },
        { id: "deploy-fails", label: "Deploy Fails (600s)" },
        { id: "rotation-refused", label: "Procedures Fail" },
        { id: "recovery-plan", label: "Support & Recovery" },
      ];
    case "unfinished-rotation-upgrade":
      return [
        { id: "mid-rotation", label: "Mid-Rotation State" },
        { id: "upgrade-refused", label: "Apply Refused" },
        { id: "finish-rotation", label: "Finish Rotation" },
        { id: "ready-to-upgrade", label: "Ready to Upgrade" },
      ];
    default:
      return [{ id: "check", label: "Certificate Rotation" }];
  }
}

export class CertRotationSimulation implements Simulation {
  readonly mode: Mode;
  private readonly lesson: LessonDefinition;
  private readonly scenarioId: Id;
  private readonly rng: SeededRng;
  private readonly clock = new SimClock();
  private readonly timings: CertRotationTimingConfig;
  private readonly cluster: CoreCluster;
  private readonly availability: AvailabilityTracker;
  private readonly applyRunner: InPlaceApplyRunner;

  private readonly phases: PhaseInfo[];
  private currentPhaseId: Id;
  private readonly tiles: ComponentState[];
  private certificates: CertificateState[];
  private readonly alerts: AlertState[] = [];
  private readonly operationLog: LogLine[] = [];
  private readonly mistakes: MistakeRecord[] = [];
  private readonly recordedMistakeKeys = new Set<string>();
  private readonly decisionLog: DebriefEntry[] = [];

  private brokenTrustLinkPenaltyPoints = 0;
  private wrongProcedurePenaltyPoints = 0;

  private finished = false;
  private stalled = false;
  private pendingDecisionSpec: PendingDecisionSpec | null = null;
  private caption: Caption;

  private steps: SimStep[] = [];
  private currentStepIndex = -1;
  private currentStepElapsed = 0;

  // Dynamic trust & rotation state
  private natsCaExpired = false;
  private servicesTlsDisrupted = false;
  private hasPendingCaPropagation = false;
  private deletingOldCa = false;
  private applyPassMode: "none" | "apply-1" | "apply-2" | "apply-3" | "leaf-only" | "gorouter" =
    "none";
  private propagatedDeployments = new Set<string>();

  constructor(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
    options: CertRotationSimOptions = {},
  ) {
    this.lesson = lesson;
    this.scenarioId = scenarioId;
    this.mode = mode;
    this.rng = new SeededRng(seed);
    this.timings = { ...CERT_ROTATION_TIMING_DEFAULTS, ...options.timings };

    const spec = cloneSpec(lesson.cluster);
    this.cluster = buildCoreCluster(spec);
    for (const node of this.cluster.nodes) {
      if (node.groupId === "ops_manager" || node.groupId === "bosh_director") {
        node.version = CERT_ROTATION_LESSON_CONFIG.opsManagerVersion;
      } else {
        node.version = CERT_ROTATION_LESSON_CONFIG.earVersion;
      }
    }

    this.cluster.workloads.sort((a, b) => b.cpuPerReplica - a.cpuPerReplica);
    placeInitialPods(this.cluster, {}, this.rng);
    initNodeTrust(this.cluster.nodes, CERT_IDS.omRootCaV1);

    this.certificates = createInitialCertificates(scenarioId);
    this.phases = getPhasesForScenario(scenarioId);
    this.currentPhaseId = this.phases[0]?.id ?? "check";

    this.tiles = [
      {
        id: "ops-manager",
        name: "Ops Manager",
        group: "Platform Management",
        version: CERT_ROTATION_LESSON_CONFIG.opsManagerVersion,
        available: true,
        progressing: false,
        degraded: false,
        message: `Maestro ${CERT_ROTATION_LESSON_CONFIG.maestroVersion}`,
      },
      {
        id: "bosh-director",
        name: "BOSH Director",
        group: "Platform Management",
        version: CERT_ROTATION_LESSON_CONFIG.boshDirectorVersion,
        available: true,
        progressing: false,
        degraded: false,
        message: `Stemcell ${CERT_ROTATION_LESSON_CONFIG.stemcellVersion}`,
      },
      {
        id: "ear",
        name: "Elastic Application Runtime",
        group: "Runtime Tiles",
        version: CERT_ROTATION_LESSON_CONFIG.earVersion,
        available: true,
        progressing: false,
        degraded: false,
        message: "In-place updates (no VM recreate)",
      },
      {
        id: "service-tile",
        name: "Service Tile",
        group: "Services",
        version: "1.0",
        available: true,
        progressing: false,
        degraded: false,
        message: "Uses /services/tls_ca",
      },
    ];

    this.applyRunner = new InPlaceApplyRunner({
      cluster: this.cluster,
      timings: this.timings,
      rng: this.rng,
      callbacks: {
        onVmCompleted: (vm, at, events) => this.handleVmApplyCompleted(vm, at, events),
        onGroupCompleted: (groupId, at, events) => this.handleGroupApplyCompleted(groupId, at, events),
        onNatsTimeout: (vm, at, events) => this.handleNatsTimeout(vm, at, events),
      },
    });

    this.availability = new AvailabilityTracker(this.cluster.workloads, {
      mode: "instance-ratio",
    });

    this.caption = CERT_ROTATION_CAPTIONS.s1InventoryOverview();
    this.configureScenario();

    const initEvents: SimEvent[] = [];
    this.startNextStep(initEvents);
  }

  // -------------------------------------------------------------------------
  // Public Simulation interface
  // -------------------------------------------------------------------------

  snapshot(): ClusterSnapshot {
    return {
      simSeconds: this.clock.now,
      platformId: "cloudfoundry-certs",
      platformName: "Cloud Foundry",
      vocabulary: { ...CERT_ROTATION_VOCABULARY },
      fromVersion: this.lesson.cluster.fromVersion,
      toVersion: this.lesson.cluster.toVersion,
      clusterVersion: CERT_ROTATION_LESSON_CONFIG.earVersion,
      phases: this.phases.map((p) => ({ ...p })),
      currentPhaseId: this.currentPhaseId,
      overallProgress: this.computeOverallProgress(),
      finished: this.finished,
      stalled: this.stalled,
      datacenter: cloneDatacenter(this.cluster),
      nodes: cloneNodes(this.cluster.nodes),
      workloads: cloneWorkloads(this.cluster.workloads),
      pods: clonePods(this.cluster.pods),
      components: this.tiles.map((t) => ({ ...t })),
      groups: this.applyRunner.getGroupStates(),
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
      certificates: cloneCertificates(this.certificates),
      trustLinks: buildTrustLinks({
        nodes: this.cluster.nodes,
        certificates: this.certificates,
        natsCaExpired: this.natsCaExpired,
        servicesTlsDisrupted: this.servicesTlsDisrupted,
        hasPendingCaPropagation: this.hasPendingCaPropagation,
        deletingOldCa: this.deletingOldCa,
      }),
    };
  }

  advance(simSeconds: number): SimEvent[] {
    if (simSeconds <= 0 || !Number.isFinite(simSeconds)) return [];
    if (this.finished || this.pendingDecisionSpec || this.stalled) return [];

    const events: SimEvent[] = [];
    let remaining = simSeconds;

    while (remaining > 1e-9 && !this.finished && !this.pendingDecisionSpec && !this.stalled) {
      const step = this.steps[this.currentStepIndex];
      if (!step) {
        this.finishSimulation(events);
        break;
      }

      const dt = step.waitForApply
        ? Math.min(2, remaining)
        : Math.min(
            remaining,
            Math.max(0, Math.min(2, step.durationSeconds - this.currentStepElapsed)),
          );

      if (dt > 0) {
        const prev = this.clock.now;
        const now = this.clock.advance(dt);
        this.currentStepElapsed += dt;
        if (step.waitForApply) {
          this.applyRunner.step(dt, now, events);
        } else {
          this.applyRunner.stepDiegoInstances(dt, now, events);
        }
        this.recordAvailability(now - prev);
        remaining -= dt;
      }

      const stepDone = step.waitForApply
        ? this.applyRunner.getState() === "succeeded" || this.applyRunner.getState() === "failed"
        : this.currentStepElapsed >= step.durationSeconds - 1e-9;

      if (stepDone) {
        step.onComplete?.(events);
        if (this.pendingDecisionSpec || this.finished || this.stalled) {
          break;
        }
        this.startNextStep(events);
        if (dt === 0 && !step.waitForApply && step.durationSeconds === 0) {
          continue;
        }
      }
    }

    return events;
  }

  nextStep(): SimEvent[] {
    if (this.finished || this.pendingDecisionSpec || this.stalled) return [];

    const collected: SimEvent[] = [];
    const maxBudget = 12_000;
    let spent = 0;
    const startStepIndex = this.currentStepIndex;

    while (spent < maxBudget && !this.finished && !this.pendingDecisionSpec && !this.stalled) {
      const batch = this.advance(2);
      collected.push(...batch);
      spent += 2;

      const meaningful = batch.some(
        (e) =>
          e.type === "phase-changed" ||
          e.type === "alert-fired" ||
          e.type === "decision-required" ||
          e.type === "caption" ||
          e.type === "finished",
      );
      if (meaningful || this.currentStepIndex !== startStepIndex) {
        break;
      }
    }

    return collected;
  }

  act(action: PlayerAction): SimEvent[] {
    if (action.type !== "choose" || !this.pendingDecisionSpec) return [];
    if (this.pendingDecisionSpec.decision.id !== action.decisionId) return [];

    const spec = this.pendingDecisionSpec;
    if (!spec.decision.options.some((o) => o.id === action.optionId)) return [];

    const events: SimEvent[] = [];
    const resolved = spec.onChoose(action.optionId, events);
    if (resolved) {
      this.pendingDecisionSpec = null;
      this.stalled = false;
      const step = this.steps[this.currentStepIndex];
      const stepDone =
        step &&
        (step.waitForApply
          ? this.applyRunner.getState() === "succeeded" || this.applyRunner.getState() === "failed"
          : this.currentStepElapsed >= step.durationSeconds - 1e-9);
      if (stepDone && !this.finished) {
        this.startNextStep(events);
      }
    }
    return events;
  }

  score(): ScoreReport {
    const debrief: DebriefEntry[] = [
      {
        title: `Run Summary (${this.scenarioId})`,
        body: this.finished
          ? `Completed in ${formatSimDuration(this.clock.now)} simulated time on Ops Manager ${CERT_ROTATION_LESSON_CONFIG.opsManagerVersion} / EAR ${CERT_ROTATION_LESSON_CONFIG.earVersion} (${CERT_ROTATION_LESSON_CONFIG.stemcellVersion}).`
          : `Run ended before completion at ${formatSimDuration(this.clock.now)} simulated time.`,
      },
      ...this.decisionLog,
    ];

    if (this.brokenTrustLinkPenaltyPoints > 0) {
      debrief.push({
        title: "Broken Trust Links Penalty",
        body:
          `Extra penalty (-${this.brokenTrustLinkPenaltyPoints} pts) applied for actions that broke ` +
          `TLS trust links (such as disrupting /services/tls_ca or attempting unsafe overrides).`,
      });
    }
    if (this.wrongProcedurePenaltyPoints > 0) {
      debrief.push({
        title: "Wrong Procedure Penalty",
        body:
          `Extra penalty (-${this.wrongProcedurePenaltyPoints} pts) applied for selecting the wrong ` +
          `certificate rotation procedure for the certificate type.`,
      });
    }

    debrief.push({
      title: "Key Operator Takeaways",
      body:
        `"${VERBATIM_QUOTES.rotateBeforeExpiry}." Always follow the Standard CA Procedure in exact order ` +
        `(3 Apply Changes, excluding /services/tls_ca via om curl), update the infrastructure load balancer ` +
        `for Gorouter configurable certs, and finish any in-progress rotation before starting an upgrade.`,
    });

    const extraPenalty = this.brokenTrustLinkPenaltyPoints + this.wrongProcedurePenaltyPoints;
    return this.availability.buildScoreReport({
      workloads: this.cluster.workloads,
      durationSimSeconds: this.clock.now,
      mistakes: this.mistakes,
      debrief,
      finished: this.finished,
      timePenalty: extraPenalty,
    });
  }

  // -------------------------------------------------------------------------
  // Scenario Configuration
  // -------------------------------------------------------------------------

  private configureScenario(): void {
    switch (this.scenarioId) {
      case "whats-expiring":
        this.steps = this.buildScenario1WhatsExpiring();
        break;
      case "standard-ca-rotation":
        this.steps = this.buildScenario2StandardCaRotation();
        break;
      case "leaf-only-rotation":
        this.steps = this.buildScenario3LeafOnlyRotation();
        break;
      case "gorouter-cert-replacement":
        this.steps = this.buildScenario4GorouterCert();
        break;
      case "out-of-order-traps":
        this.steps = this.buildScenario5OutOfOrderTraps();
        break;
      case "forgot-services-tls-ca":
        this.steps = this.buildScenario6ForgotServicesTlsCa();
        break;
      case "expired-nats-ca":
        this.steps = this.buildScenario7ExpiredNatsCa();
        break;
      case "unfinished-rotation-upgrade":
        this.steps = this.buildScenario8UnfinishedRotationUpgrade();
        break;
      default:
        this.steps = this.buildScenario2StandardCaRotation();
        break;
    }
  }

  // -------------------------------------------------------------------------
  // Scenario 1: What's expiring?
  // -------------------------------------------------------------------------
  private buildScenario1WhatsExpiring(): SimStep[] {
    return [
      {
        id: "s1-inventory",
        phaseId: "inventory",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logComment(
            "# Installation Dashboard > Certificates: Ops Manager root CA ~10 months left, non-configurable leaves ~8 months left",
          );
          this.setCaption(CERT_ROTATION_CAPTIONS.s1InventoryOverview(), events);
        },
      },
      {
        id: "s1-lifetimes",
        phaseId: "inventory",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logComment(
            "# Documented lifetimes: root CA 4 years | non-configurable leaves 2 years | Ops Manager VM UI SSL 365 days | SAML 730 days | Diego app certs 24 h | agent mbus 2 years (not in UI/API)",
          );
          this.setCaption(CERT_ROTATION_CAPTIONS.s1LifetimesAndHiddenCerts(), events);
        },
      },
      {
        id: "s1-om-expiring",
        phaseId: "cli-check",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omExpiringCerts);
          this.logOutput(VERBATIM_OUTPUTS.omExpiringNone3m);
          this.logComment(
            "# Default window is 3m (no specific lead time is documented); nothing expires within 3m yet",
          );
          this.setCaption(CERT_ROTATION_CAPTIONS.s1OmExpiringDefault3m(), events);
        },
      },
      {
        id: "s1-api-check",
        phaseId: "cli-check",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s1-choose-api-command",
                style: "command",
                shellPrompt: CERT_SHELL_PROMPTS.workstation,
                prompt:
                  "om expiring-certificates checks a 3m default window and found none. Which command lists deployed certificates expiring within 1 year?",
                options: [
                  {
                    id: "curl-1y",
                    label: CERT_COMMANDS.curlDeployedCerts1y,
                    detail: "Queries /api/v0/deployed/certificates with expires_within=1y (supports d/w/m/y).",
                  },
                  {
                    id: "om-3m-again",
                    label: CERT_COMMANDS.omExpiringCerts,
                    detail: "Re-runs the default 3m check.",
                  },
                  {
                    id: "bosh-recreate",
                    label: CERT_COMMANDS.boshRecreateFix,
                    detail: "Forces VM recreation across the deployment.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "curl-1y") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.curlDeployedCerts1y);
                  this.logComment(
                    "# API returns deployed certificates expiring within 1y (GET /api/v1/deployed/certificates adds rotation_status, deployments, outdated_deployments, signs[])",
                  );
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omCertificateAuthorities);
                  this.logCommand(CERT_SHELL_PROMPTS.opsManager, CERT_COMMANDS.maestroList1y);
                  this.decisionLog.push({
                    title: "Wider Expiry Check",
                    body: "Correctly queried /api/v0/deployed/certificates?expires_within=1y to inspect certificates beyond the 3m default window.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s1ApiAndMaestroCheck(), ev);
                  return true;
                }
                if (optionId === "om-3m-again") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omExpiringCerts);
                  this.logOutput(VERBATIM_OUTPUTS.omExpiringNone3m);
                  this.recordMistake(
                    "s1-om-3m",
                    "s1-choose-api-command",
                    "Re-ran default 3m om expiring-certificates check instead of querying a wider window.",
                  );
                  this.logComment("# Still only checks the 3m default window — query the API with expires_within=1y.");
                  return false;
                }
                this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.boshRecreateFix);
                this.recordMistake(
                  "s1-bosh-recreate",
                  "s1-choose-api-command",
                  "Chose destructive bosh recreate --fix instead of inspecting certificate expiry.",
                  { wrongProcedure: true },
                );
                this.logComment("# Refused: bosh recreate --fix is a last-resort recovery command, not an expiry check.", "error");
                return false;
              },
              events,
            );
            return;
          }
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.curlDeployedCerts1y);
          this.logComment(
            "# API returns deployed certificates expiring within 1y (GET /api/v1/deployed/certificates adds rotation_status, deployments, outdated_deployments, signs[])",
          );
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omCertificateAuthorities);
          this.logCommand(CERT_SHELL_PROMPTS.opsManager, CERT_COMMANDS.maestroList1y);
          this.setCaption(CERT_ROTATION_CAPTIONS.s1ApiAndMaestroCheck(), events);
        },
      },
      {
        id: "s1-match-procedures",
        phaseId: "procedures",
        durationSeconds: this.timings.briefStepSeconds,
        onStart: (events) => {
          this.setCaption(CERT_ROTATION_CAPTIONS.s1ProcedureMapping(), events);
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s1-match-root-ca-procedure",
                style: "choice",
                prompt:
                  "The Ops Manager root CA (~10 months left) and BOSH NATS CA need rotation planning. Which procedure rotates them safely?",
                options: [
                  {
                    id: "standard-ca",
                    label: "Standard CA Procedure (3 Apply Changes) excluding /services/tls_ca",
                    detail: "Rotates Ops Manager root CA, BOSH NATS CA (automatically), and CredHub CAs without disrupting services.",
                  },
                  {
                    id: "leaf-only",
                    label: "Leaf-only rotation (om regenerate-certificates + 1 Apply Changes)",
                    detail: "Reissues non-configurable leaves under the existing CA.",
                  },
                  {
                    id: "ui-ssl",
                    label: "Settings > SSL Certificate (no Apply Changes)",
                    detail: "Replaces the Ops Manager VM UI SSL certificate only.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "standard-ca") {
                  this.decisionLog.push({
                    title: "Matched Root CA Procedure",
                    body: "Correctly matched Ops Manager root CA + BOSH NATS CA to the 3-Apply-Changes Standard CA Procedure with /services/tls_ca excluded.",
                  });
                  this.logComment("# Correct: Ops Manager root CA + BOSH NATS CA use the Standard CA Procedure (excluding /services/tls_ca).");
                  this.openScenario1SecondMappingDecision(ev);
                  return false; // Second decision replaces pendingDecisionSpec directly
                }
                this.recordMistake(
                  `s1-proc-${optionId}`,
                  "s1-match-root-ca-procedure",
                  "Selected the wrong procedure for rotating the Ops Manager root CA and BOSH NATS CA.",
                  { wrongProcedure: true },
                );
                this.logComment(
                  "# Incorrect procedure: leaf-only and Settings > SSL Certificate do NOT rotate the Ops Manager root CA or BOSH NATS CA.",
                  "warning",
                );
                return false;
              },
              events,
            );
          }
        },
      },
    ];
  }

  private openScenario1SecondMappingDecision(events: SimEvent[]): void {
    this.openDecision(
      {
        id: "s1-match-special-certs",
        style: "choice",
        prompt:
          "Which statement accurately matches the special-case certificates to their rotation procedures?",
        options: [
          {
            id: "correct-specials",
            label:
              "/services/tls_ca uses CredHub Maestro only; Gorouter uses EAR > Networking (+ load balancer); Ops Manager VM UI SSL uses Settings > SSL Certificate (no Apply Changes)",
            detail: "Matches all verified special cases in the documentation.",
          },
          {
            id: "wrong-all-standard",
            label:
              "Standard CA Procedure rotates /services/tls_ca, Gorouter, and Ops Manager VM UI SSL automatically in one run",
            detail: "Treats every certificate identically.",
          },
          {
            id: "wrong-regen-gorouter",
            label:
              "om regenerate-certificates rotates Gorouter's configurable certificate and /services/tls_ca without Apply Changes",
            detail: "Uses the leaf-only CLI command for everything.",
          },
        ],
      },
      (optionId) => {
        if (optionId === "correct-specials") {
          this.decisionLog.push({
            title: "Matched Special-Case Certificates",
            body: "Correctly identified Maestro-only rotation for /services/tls_ca, EAR > Networking (+ LB) for Gorouter, and Settings > SSL Certificate for Ops Manager VM UI.",
          });
          this.logComment("# Correct: every special-case certificate has its own documented procedure.");
          return true;
        }
        this.recordMistake(
          `s1-special-${optionId}`,
          "s1-match-special-certs",
          "Misidentified rotation procedures for /services/tls_ca, Gorouter, or Ops Manager VM UI SSL.",
          { wrongProcedure: true },
        );
        this.logComment(
          `# Incorrect: /services/tls_ca "${VERBATIM_QUOTES.servicesTlsCaExcluded}", and om regenerate-certificates only rotates non-configurable leaves.`,
          "warning",
        );
        return false;
      },
      events,
    );
  }

  // -------------------------------------------------------------------------
  // Scenario 2: Standard CA Procedure (3 Apply Changes)
  // -------------------------------------------------------------------------
  private buildScenario2StandardCaRotation(): SimStep[] {
    return [
      {
        id: "s2-check",
        phaseId: "check",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omExpiringCerts);
          this.logOutput(VERBATIM_OUTPUTS.omExpiringFound, "warning");
          this.logComment("# Ops Manager root CA (80d), BOSH NATS CA (80d), and leaves (70-75d) are within the 3m default window.");
          this.setCaption(CERT_ROTATION_CAPTIONS.s2StartCheck(), events);
        },
      },
      {
        id: "s2-generate",
        phaseId: "generate",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s2-step1-generate-cmd",
                style: "command",
                shellPrompt: CERT_SHELL_PROMPTS.workstation,
                prompt:
                  "Step 1 of Standard CA Procedure: Generate the new transitional CA while excluding /services/tls_ca.",
                options: [
                  {
                    id: "om-curl-exclude",
                    label: CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa,
                    detail: "Calls POST /api/v0/certificate_authorities/generate with /services/tls_ca excluded.",
                  },
                  {
                    id: "om-gen-no-exclude",
                    label: CERT_COMMANDS.omGenerateCaNoExclude,
                    detail: "Cannot pass the exclude_from_rotation request body.",
                  },
                  {
                    id: "om-activate-early",
                    label: CERT_COMMANDS.omActivateCa(CA_GUIDS.newRootCa),
                    detail: "Attempts to activate before generating or propagating.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "om-curl-exclude") {
                  this.performGenerateTransitionalCa(true);
                  this.decisionLog.push({
                    title: "Step 1: Generated Transitional CA",
                    body: "Used om curl with exclude_from_rotation for /services/tls_ca so service instances remain safe.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s2Step1Generate(), ev);
                  return true;
                }
                if (optionId === "om-gen-no-exclude") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omGenerateCaNoExclude);
                  this.recordMistake(
                    "s2-no-exclude",
                    "s2-step1-generate-cmd",
                    "Tried om generate-certificate-authority, which cannot exclude /services/tls_ca.",
                    { brokenTrustLinks: true },
                  );
                  this.logComment(
                    "# Caution: om generate-certificate-authority cannot pass exclude_from_rotation for /services/tls_ca; use om curl with the JSON payload.",
                    "warning",
                  );
                  return false;
                }
                this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omActivateCa(CA_GUIDS.newRootCa));
                this.logOutput(SAFETY_VIOLATIONS.header, "error");
                this.recordMistake(
                  "s2-activate-before-gen",
                  "s2-step1-generate-cmd",
                  "Attempted to activate a CA before generating and propagating it.",
                );
                this.logComment("# Out of order: generate the new CA first, then run Apply Changes #1 before activating.");
                return false;
              },
              events,
            );
            return;
          }
          this.performGenerateTransitionalCa(true);
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step1Generate(), events);
        },
      },
      {
        id: "s2-apply-1",
        phaseId: "apply-1",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step2Apply1Start(), events);
          this.startApplyPass("apply-1", ALL_BOSH_GROUP_IDS, events, {
            label: "Apply Changes #1 (Select All Products, Upgrade all service instances)",
          });
        },
        onComplete: (events) => {
          this.finishApply1State();
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step2Apply1Done(), events);
        },
      },
      {
        id: "s2-apply-1-pause",
        phaseId: "apply-1",
        durationSeconds: this.timings.briefStepSeconds,
      },
      {
        id: "s2-activate",
        phaseId: "activate",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s2-step3-activate-cmd",
                style: "command",
                shellPrompt: CERT_SHELL_PROMPTS.workstation,
                prompt:
                  "Apply Changes #1 finished (3 of 3 propagated, Ready to activate new CA). What is Step 3?",
                options: [
                  {
                    id: "activate-new",
                    label: CERT_COMMANDS.omActivateCa(CA_GUIDS.newRootCa),
                    detail: "Activates the new CA and deactivates all others.",
                  },
                  {
                    id: "delete-old-too-early",
                    label: CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa),
                    detail: "Attempts to delete the old CA before activating or regenerating leaves.",
                  },
                  {
                    id: "regen-before-activate",
                    label: CERT_COMMANDS.omRegenerateLeaves,
                    detail: "Regenerates leaves while the old CA is still the active signer.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "activate-new") {
                  this.performActivateNewCa();
                  this.decisionLog.push({
                    title: "Step 3: Activated New CA",
                    body: "Activated the new CA after Apply Changes #1 propagated trust to all deployments.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s2Step3Activate(), ev);
                  return true;
                }
                if (optionId === "delete-old-too-early") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa));
                  this.logOutput(SAFETY_VIOLATIONS.header, "error");
                  this.logOutput(SAFETY_VIOLATIONS.deleteTooEarlyTransitionalIsLatest, "error");
                  this.recordMistake(
                    "s2-delete-before-activate",
                    "s2-step3-activate-cmd",
                    "Tried to delete the old CA before activating the new CA and reissuing leaves.",
                  );
                  return false;
                }
                this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omRegenerateLeaves);
                this.recordMistake(
                  "s2-regen-before-activate",
                  "s2-step3-activate-cmd",
                  "Regenerated leaves before activating the new CA — leaves would still be signed by the old CA.",
                );
                this.logComment("# Out of order: activate the new CA first so regenerated leaves are signed by the new CA.", "warning");
                return false;
              },
              events,
            );
            return;
          }
          this.performActivateNewCa();
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step3Activate(), events);
        },
      },
      {
        id: "s2-regen-gorouter",
        phaseId: "regen-leaves",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.performRegenerateGorouterLeaf();
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step4GorouterLeaf(), events);
        },
      },
      {
        id: "s2-regen-nonconfig",
        phaseId: "regen-leaves",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s2-step5-regen-leaves-cmd",
                style: "command",
                shellPrompt: CERT_SHELL_PROMPTS.workstation,
                prompt:
                  "Step 5: The new CA is active and Gorouter's configurable cert was regenerated. Regenerate all non-configurable leaf certificates.",
                options: [
                  {
                    id: "om-regen",
                    label: CERT_COMMANDS.omRegenerateLeaves,
                    detail: "Calls POST /api/v0/certificate_authorities/active/regenerate.",
                  },
                  {
                    id: "delete-now",
                    label: CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa),
                    detail: "Deletes the old CA before non-configurable leaves are reissued.",
                  },
                  {
                    id: "gen-again",
                    label: CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa,
                    detail: "Generates another CA mid-rotation.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "om-regen") {
                  this.performRegenerateNonConfigurableLeaves(CERT_IDS.omRootCaV2, CERT_IDS.credhubDiegoCaV2);
                  this.decisionLog.push({
                    title: "Steps 4-5: Regenerated Leaves",
                    body: "Regenerated Gorouter's configurable leaf and all non-configurable leaves under the new active CA.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s2Step5NonConfigLeaves(), ev);
                  return true;
                }
                if (optionId === "delete-now") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa));
                  this.logOutput(SAFETY_VIOLATIONS.header, "error");
                  this.logOutput(SAFETY_VIOLATIONS.deleteTooEarlyChildSignedByOld, "error");
                  this.recordMistake(
                    "s2-delete-before-apply2",
                    "s2-step5-regen-leaves-cmd",
                    "Tried to delete the old CA while active leaves were still signed by it.",
                  );
                  return false;
                }
                this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa);
                this.logOutput(SAFETY_VIOLATIONS.header, "error");
                this.logOutput(SAFETY_VIOLATIONS.generateAgainMidRotation, "error");
                this.recordMistake(
                  "s2-regen-ca-mid",
                  "s2-step5-regen-leaves-cmd",
                  "Tried to generate another CA while rotation was still in progress.",
                );
                return false;
              },
              events,
            );
            return;
          }
          this.performRegenerateNonConfigurableLeaves(CERT_IDS.omRootCaV2, CERT_IDS.credhubDiegoCaV2);
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step5NonConfigLeaves(), events);
        },
      },
      {
        id: "s2-apply-2",
        phaseId: "apply-2",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step6Apply2Start(), events);
          this.startApplyPass("apply-2", ALL_BOSH_GROUP_IDS, events, {
            label: "Apply Changes #2 (Select All Products, Upgrade all service instances)",
          });
        },
        onComplete: (events) => {
          this.finishApply2State();
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step6Apply2Done(), events);
        },
      },
      {
        id: "s2-apply-2-pause",
        phaseId: "apply-2",
        durationSeconds: this.timings.briefStepSeconds,
      },
      {
        id: "s2-delete-old",
        phaseId: "delete-old",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s2-step7-delete-cmd",
                style: "command",
                shellPrompt: CERT_SHELL_PROMPTS.workstation,
                prompt:
                  "Step 7: Apply Changes #2 finished and the old CA shows Ready to delete old CA. Delete the old inactive CA.",
                options: [
                  {
                    id: "delete-old",
                    label: CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa),
                    detail: "Deletes the inactive old CA (or --all-inactive).",
                  },
                  {
                    id: "delete-new",
                    label: CERT_COMMANDS.omDeleteCa(CA_GUIDS.newRootCa),
                    detail: "Attempts to delete the currently active new CA.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "delete-old") {
                  this.performDeleteOldCa();
                  this.decisionLog.push({
                    title: "Step 7: Deleted Old Inactive CA",
                    body: "Deleted the old inactive CA after Apply Changes #2 moved all leaves to the new CA.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s2Step7DeleteOldCa(), ev);
                  return true;
                }
                this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omDeleteCa(CA_GUIDS.newRootCa));
                this.logComment("# Refused: only inactive CAs can be deleted.", "error");
                this.recordMistake(
                  "s2-delete-active",
                  "s2-step7-delete-cmd",
                  "Attempted to delete the active new CA instead of the old inactive CA.",
                );
                return false;
              },
              events,
            );
            return;
          }
          this.performDeleteOldCa();
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step7DeleteOldCa(), events);
        },
      },
      {
        id: "s2-apply-3",
        phaseId: "apply-3",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Step8Apply3Start(), events);
          this.startApplyPass("apply-3", ALL_BOSH_GROUP_IDS, events, {
            label: "Apply Changes #3 (Select All Products, Upgrade all service instances)",
          });
        },
        onComplete: (events) => {
          this.finishApply3State();
          this.logCommand(CERT_SHELL_PROMPTS.opsManager, CERT_COMMANDS.maestroGarbageCollect);
          this.logComment("# Old CredHub leaf versions cleaned up with maestro garbage-collect.");
          this.setCaption(CERT_ROTATION_CAPTIONS.s2Complete(), events);
        },
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Scenario 3: Leaf-only rotation
  // -------------------------------------------------------------------------
  private buildScenario3LeafOnlyRotation(): SimStep[] {
    return [
      {
        id: "s3-check",
        phaseId: "check",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omExpiringCerts);
          this.logOutput(VERBATIM_OUTPUTS.omExpiringFound, "warning");
          this.logComment("# Non-configurable leaf certificates have 45 days left; Ops Manager root CA still has 900 days left.");
          this.setCaption(CERT_ROTATION_CAPTIONS.s3Start(), events);
        },
      },
      {
        id: "s3-regen",
        phaseId: "regenerate",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s3-choose-leaf-cmd",
                style: "command",
                shellPrompt: CERT_SHELL_PROMPTS.workstation,
                prompt:
                  "Only non-configurable leaf certificates are expiring (root CA has 900 days left). Which command regenerates them?",
                options: [
                  {
                    id: "om-regen-leaves",
                    label: CERT_COMMANDS.omRegenerateLeaves,
                    detail: "Regenerates non-configurable leaves under the existing active CA (1 Apply Changes).",
                  },
                  {
                    id: "full-ca-gen",
                    label: CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa,
                    detail: "Starts a full 3-Apply-Changes CA rotation.",
                  },
                  {
                    id: "delete-inactive",
                    label: CERT_COMMANDS.omDeleteAllInactiveCa,
                    detail: "Deletes inactive CAs (does not regenerate leaves).",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "om-regen-leaves") {
                  this.performRegenerateNonConfigurableLeaves(CERT_IDS.omRootCaV1, CERT_IDS.credhubDiegoCaV1);
                  this.decisionLog.push({
                    title: "Leaf-Only Regeneration",
                    body: "Correctly used om regenerate-certificates + a single Apply Changes rather than a full CA rotation.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s3Regenerate(), ev);
                  return true;
                }
                this.logCommand(
                  CERT_SHELL_PROMPTS.workstation,
                  optionId === "full-ca-gen"
                    ? CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa
                    : CERT_COMMANDS.omDeleteAllInactiveCa,
                );
                this.recordMistake(
                  `s3-wrong-${optionId}`,
                  "s3-choose-leaf-cmd",
                  "Chose the wrong procedure for a leaf-only rotation.",
                  { wrongProcedure: true },
                );
                this.logComment(
                  "# Wrong procedure: when only non-configurable leaves are expiring, run om regenerate-certificates and one Apply Changes.",
                  "warning",
                );
                return false;
              },
              events,
            );
            return;
          }
          this.performRegenerateNonConfigurableLeaves(CERT_IDS.omRootCaV1, CERT_IDS.credhubDiegoCaV1);
          this.setCaption(CERT_ROTATION_CAPTIONS.s3Regenerate(), events);
        },
      },
      {
        id: "s3-apply",
        phaseId: "apply",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.setCaption(CERT_ROTATION_CAPTIONS.s3ApplyOne(), events);
          this.startApplyPass("leaf-only", ALL_BOSH_GROUP_IDS, events, {
            label: "Apply Changes (1x, Upgrade All Service Instances enabled)",
          });
        },
        onComplete: () => {
          const omLeaves = this.findCert(CERT_IDS.omNonConfigLeaves);
          if (omLeaves) {
            omLeaves.propagation = "2 of 2";
            omLeaves.rotationStatus = ROTATION_STATUS.readyToRegenerateLeaf;
          }
          const chLeaves = this.findCert(CERT_IDS.credhubNonConfigLeaves);
          if (chLeaves) {
            chLeaves.propagation = "1 of 1";
            chLeaves.rotationStatus = ROTATION_STATUS.readyToRegenerateLeaf;
          }
        },
      },
      {
        id: "s3-verify",
        phaseId: "verify",
        durationSeconds: this.timings.briefStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omExpiringCerts);
          this.logOutput(VERBATIM_OUTPUTS.omExpiringNone3m);
          this.setCaption(CERT_ROTATION_CAPTIONS.s3Complete(), events);
        },
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Scenario 4: Replace the Gorouter certificate
  // -------------------------------------------------------------------------
  private buildScenario4GorouterCert(): SimStep[] {
    return [
      {
        id: "s4-inspect",
        phaseId: "inspect",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omExpiringCerts);
          this.logOutput(VERBATIM_OUTPUTS.omExpiringFound, "warning");
          this.logComment("# Gorouter certificate (Configurable: Yes) has 30 days remaining.");
          this.setCaption(CERT_ROTATION_CAPTIONS.s4Start(), events);
        },
      },
      {
        id: "s4-replace",
        phaseId: "replace",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s4-replace-gorouter",
                style: "choice",
                prompt:
                  "How do you replace the configurable Gorouter certificate with a new CA-signed certificate chain?",
                options: [
                  {
                    id: "ear-networking-paste",
                    label:
                      'EAR tile > Networking > Certificates and private keys for the Gorouter > Certificate and private key > Change — paste "wildcard, Intermediate, CA" chain > Save',
                    detail: "Correct documented path for replacing a configurable Gorouter certificate.",
                  },
                  {
                    id: "run-om-regenerate",
                    label: "Run om regenerate-certificates",
                    detail: "Regenerates non-configurable leaves only.",
                  },
                  {
                    id: "delete-root-ca",
                    label: "Delete the Ops Manager root CA and Apply Changes",
                    detail: "Destructive wrong procedure.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "ear-networking-paste") {
                  this.replaceGorouterWithCaSignedChain();
                  this.decisionLog.push({
                    title: "Replaced Configurable Gorouter Certificate",
                    body: 'Pasted the CA-signed chain ("wildcard, Intermediate, CA") in EAR tile > Networking and saved.',
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s4PasteChain(), ev);
                  return true;
                }
                if (optionId === "run-om-regenerate") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omRegenerateLeaves);
                  this.logOutput(VERBATIM_OUTPUTS.omRegenerateSuccess);
                  this.logComment(
                    "# Gorouter certificate is Configurable — om regenerate-certificates did NOT rotate it!",
                    "warning",
                  );
                  this.recordMistake(
                    "s4-wrong-regen",
                    "s4-replace-gorouter",
                    "Ran om regenerate-certificates for a configurable Gorouter certificate.",
                    { wrongProcedure: true },
                  );
                  return false;
                }
                this.recordMistake(
                  "s4-wrong-delete",
                  "s4-replace-gorouter",
                  "Attempted to delete the root CA to replace a configurable Gorouter certificate.",
                  { wrongProcedure: true },
                );
                this.logComment("# Refused: never delete the root CA to replace a configurable leaf certificate.", "error");
                return false;
              },
              events,
            );
            return;
          }
          this.replaceGorouterWithCaSignedChain();
          this.setCaption(CERT_ROTATION_CAPTIONS.s4PasteChain(), events);
        },
      },
      {
        id: "s4-apply",
        phaseId: "apply",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.setCaption(CERT_ROTATION_CAPTIONS.s4ApplyChanges(), events);
          this.startApplyPass("gorouter", ROUTER_ONLY_GROUP_IDS, events, {
            label: "Apply Changes (1x, EAR Gorouter in-place restart)",
          });
        },
        onComplete: () => {
          const gr = this.findCert(CERT_IDS.gorouterLeaf);
          if (gr) {
            gr.propagation = "1 of 1";
            gr.rotationStatus = ROTATION_STATUS.readyToRegenerateConfigurableLeaf;
          }
        },
      },
      {
        id: "s4-lb",
        phaseId: "load-balancer",
        durationSeconds: this.timings.briefStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s4-update-lb",
                style: "choice",
                prompt:
                  "Apply Changes finished on router/0..2. Do you also update your infrastructure load balancer with the new certificate chain?",
                options: [
                  {
                    id: "update-lb",
                    label: "Yes — add the new Gorouter certificate chain to the infrastructure load balancer",
                    detail: VERBATIM_QUOTES.gorouterLbReminder,
                  },
                  {
                    id: "skip-lb",
                    label: "No — Apply Changes already updated Gorouter, so skip the load balancer",
                    detail: "Leaves the infrastructure load balancer serving the old certificate.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "update-lb") {
                  this.logComment("# Infrastructure load balancer updated with the new Gorouter certificate chain.");
                  this.decisionLog.push({
                    title: "Updated Infrastructure Load Balancer",
                    body: "Updated the infrastructure load balancer alongside Gorouter so external clients see the new certificate.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s4LoadBalancerReminder(), ev);
                  return true;
                }
                this.recordMistake(
                  "s4-skip-lb",
                  "s4-update-lb",
                  "Skipped updating the infrastructure load balancer after replacing the Gorouter certificate.",
                );
                this.fireAlert(
                  {
                    id: "gorouter-lb-old-cert",
                    name: "Load balancer certificate not updated",
                    severity: "warning",
                    message: `Clients connecting via the infrastructure load balancer still see the old certificate. ${VERBATIM_QUOTES.gorouterLbReminder}`,
                    firedAtSimSeconds: this.clock.now,
                    nodeId: "router-0",
                  },
                  ev,
                );
                this.logComment(
                  "# Warning: load balancer not updated — clients still see the old certificate until the LB is updated.",
                  "warning",
                );
                this.setCaption(CERT_ROTATION_CAPTIONS.s4LoadBalancerSkippedWarning(), ev);
                return true;
              },
              events,
            );
            return;
          }
          this.logComment(`# Reminder: ${VERBATIM_QUOTES.gorouterLbReminder}`);
          this.setCaption(CERT_ROTATION_CAPTIONS.s4LoadBalancerReminder(), events);
        },
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Scenario 5: Out-of-order traps (HTTP 422 SafetyViolations)
  // -------------------------------------------------------------------------
  private buildScenario5OutOfOrderTraps(): SimStep[] {
    return [
      {
        id: "s5-trap1",
        phaseId: "trap-activate-early",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.performGenerateTransitionalCa(true);
          this.setCaption(CERT_ROTATION_CAPTIONS.s5Intro(), events);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s5-trap1-decision",
                style: "choice",
                prompt:
                  "Trap 1: You just generated the new CA (Needs propagation, 0 of 3). Which action should come next?",
                options: [
                  {
                    id: "apply-1-first",
                    label: "Run Apply Changes #1 (Select All Products) before activating",
                    detail: "Propagates the new transitional CA to every tile so all VMs trust both CAs.",
                  },
                  {
                    id: "activate-now",
                    label: CERT_COMMANDS.omActivateCa(CA_GUIDS.newRootCa),
                    detail: "Activates the new CA immediately before Apply Changes #1.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "activate-now") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omActivateCa(CA_GUIDS.newRootCa));
                  this.logOutput(SAFETY_VIOLATIONS.header, "error");
                  this.logComment(
                    "# Refused: activating before Apply Changes #1 is the documented SafetyViolations example — VMs do not trust the new CA yet.",
                    "error",
                  );
                  this.fireSafetyAlert("safety-activate-early", SAFETY_VIOLATIONS.header, ev);
                  this.recordMistake(
                    "s5-trap1",
                    "s5-trap1-decision",
                    "Attempted to activate the new CA before Apply Changes #1.",
                  );
                  this.setCaption(CERT_ROTATION_CAPTIONS.s5Trap1ActivateEarly(), ev);
                  return false;
                }
                this.resolveAlert("safety-activate-early", ev);
                this.decisionLog.push({
                  title: "Trap 1 Resolved (Activate Before Apply #1)",
                  body: "Ran Apply Changes #1 before activating the new CA so Maestro safety checks pass.",
                });
                this.logComment("# Correct: Apply Changes #1 must run before activating the new CA.");
                return true;
              },
              events,
            );
            return;
          }
          // Walkthrough: demonstrate the exact refusal, then explain fix.
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omActivateCa(CA_GUIDS.newRootCa));
          this.logOutput(SAFETY_VIOLATIONS.header, "error");
          this.logComment(
            "# Maestro refused activation: Apply Changes #1 has not propagated the new transitional CA yet.",
          );
          this.fireSafetyAlert("safety-activate-early", SAFETY_VIOLATIONS.header, events);
          this.setCaption(CERT_ROTATION_CAPTIONS.s5Trap1ActivateEarly(), events);
        },
      },
      {
        id: "s5-trap2",
        phaseId: "trap-regen-ca",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.resolveAlert("safety-activate-early", events);
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s5-trap2-decision",
                style: "choice",
                prompt:
                  "Trap 2: A transitional CA already exists mid-rotation. Another operator suggests re-generating the CA to 'start fresh'. What do you do?",
                options: [
                  {
                    id: "continue-rotation",
                    label: "Keep the existing transitional CA and proceed with Apply Changes #1",
                    detail: "Never generate again while a transitional CA exists.",
                  },
                  {
                    id: "generate-again",
                    label: CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa,
                    detail: "Calls generate again while a transitional version exists.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "generate-again") {
                  this.logCommand(
                    CERT_SHELL_PROMPTS.workstation,
                    CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa,
                  );
                  this.logOutput(SAFETY_VIOLATIONS.header, "error");
                  this.logOutput(SAFETY_VIOLATIONS.generateAgainMidRotation, "error");
                  this.fireSafetyAlert("safety-regen-mid", SAFETY_VIOLATIONS.generateAgainMidRotation, ev);
                  this.recordMistake(
                    "s5-trap2",
                    "s5-trap2-decision",
                    `Hit SafetyViolations: "${SAFETY_VIOLATIONS.generateAgainMidRotation}".`,
                  );
                  this.setCaption(CERT_ROTATION_CAPTIONS.s5Trap2RegenMidRotation(), ev);
                  return false;
                }
                this.resolveAlert("safety-regen-mid", ev);
                this.decisionLog.push({
                  title: "Trap 2 Resolved (Generate Mid-Rotation)",
                  body: "Avoided re-generating while a transitional CA existed and continued the active rotation.",
                });
                this.logComment("# Correct: never generate again while a transitional CA exists.");
                return true;
              },
              events,
            );
            return;
          }
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa);
          this.logOutput(SAFETY_VIOLATIONS.header, "error");
          this.logOutput(SAFETY_VIOLATIONS.generateAgainMidRotation, "error");
          this.fireSafetyAlert("safety-regen-mid", SAFETY_VIOLATIONS.generateAgainMidRotation, events);
          this.setCaption(CERT_ROTATION_CAPTIONS.s5Trap2RegenMidRotation(), events);
        },
      },
      {
        id: "s5-trap3-partial-apply",
        phaseId: "trap-tile-left-out",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.resolveAlert("safety-regen-mid", events);
          this.startApplyPass("apply-1", DIRECTOR_ONLY_GROUP_IDS, events, {
            label: "Partial Apply Changes (BOSH Director only — EAR left out!)",
          });
        },
      },
      {
        id: "s5-trap3-inspect",
        phaseId: "trap-tile-left-out",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omActivateCa(CA_GUIDS.newRootCa));
          this.logOutput(SAFETY_VIOLATIONS.header, "error");
          this.logOutput(SAFETY_VIOLATIONS.tileLeftOutMultipleSigning, "error");
          this.logOutput(SAFETY_VIOLATIONS.tileLeftOutChildNotLatest, "error");
          this.logCommand(CERT_SHELL_PROMPTS.opsManager, CERT_COMMANDS.maestroTopology);
          this.logComment("# maestro topology shows which tile still holds the older CA version (cf was left out of Apply Changes).");
          this.fireSafetyAlert("safety-tile-left-out", SAFETY_VIOLATIONS.tileLeftOutMultipleSigning, events);
          this.setCaption(CERT_ROTATION_CAPTIONS.s5Trap3TileLeftOut(), events);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s5-trap3-decision",
                style: "choice",
                prompt:
                  `Trap 3: Only p-bosh was applied (1 of 3) — Maestro reports "${SAFETY_VIOLATIONS.tileLeftOutMultipleSigning}". How do you fix it?`,
                options: [
                  {
                    id: "apply-all-products",
                    label: "Run maestro topology --name X to inspect, then Apply Changes with Select All Products",
                    detail: "Propagates the CA to all remaining tiles cleanly.",
                  },
                  {
                    id: "skip-safety-check",
                    label: "Pass --skip-safety-check to force activation anyway",
                    detail: "Strongly discouraged — risks breaking trust on un-updated tiles.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "apply-all-products") {
                  this.resolveAlert("safety-tile-left-out", ev);
                  this.decisionLog.push({
                    title: "Trap 3 Resolved (Tile Left Out)",
                    body: "Used maestro topology and Apply Changes on Select All Products instead of --skip-safety-check.",
                  });
                  this.logComment("# Correct: Apply Changes on all products brings every tile onto the same CA versions.");
                  return true;
                }
                this.recordMistake(
                  "s5-skip-safety",
                  "s5-trap3-decision",
                  "Attempted --skip-safety-check when a tile had been left out of Apply Changes.",
                  { brokenTrustLinks: true },
                );
                this.logComment(
                  "# Strongly discouraged: --skip-safety-check bypasses Maestro safety guards and risks broken trust links.",
                  "error",
                );
                return false;
              },
              events,
            );
          }
        },
      },
      {
        id: "s5-trap3-fix-apply",
        phaseId: "trap-tile-left-out",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.resolveAlert("safety-tile-left-out", events);
          this.startApplyPass("apply-1", EAR_AND_SERVICE_GROUP_IDS, events, {
            label: "Apply Changes #1 (remaining tiles: EAR + Service Tile)",
          });
        },
        onComplete: () => {
          this.finishApply1State();
          this.performActivateNewCa();
        },
      },
      {
        id: "s5-trap4",
        phaseId: "trap-delete-early",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s5-trap4-decision",
                style: "command",
                shellPrompt: CERT_SHELL_PROMPTS.workstation,
                prompt:
                  "Trap 4: The new CA is now active, but leaves have NOT been regenerated or deployed via Apply Changes #2 yet. What comes next?",
                options: [
                  {
                    id: "regen-then-apply2",
                    label: CERT_COMMANDS.omRegenerateLeaves,
                    detail: "Regenerate leaves first, then run Apply Changes #2 before deleting the old CA.",
                  },
                  {
                    id: "delete-old-now",
                    label: CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa),
                    detail: "Attempts to delete the old CA while deployed leaves are still signed by it.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "delete-old-now") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa));
                  this.logOutput(SAFETY_VIOLATIONS.header, "error");
                  this.logOutput(SAFETY_VIOLATIONS.deleteTooEarlyChildSignedByOld, "error");
                  this.logOutput(SAFETY_VIOLATIONS.deleteTooEarlyActiveNotLatestNonTransitional, "error");
                  this.fireSafetyAlert("safety-delete-early", SAFETY_VIOLATIONS.deleteTooEarlyChildSignedByOld, ev);
                  this.recordMistake(
                    "s5-trap4",
                    "s5-trap4-decision",
                    `Tried to delete old CA too early: "${SAFETY_VIOLATIONS.deleteTooEarlyChildSignedByOld}".`,
                  );
                  this.setCaption(CERT_ROTATION_CAPTIONS.s5Trap4DeleteEarly(), ev);
                  return false;
                }
                this.resolveAlert("safety-delete-early", ev);
                this.performRegenerateGorouterLeaf();
                this.performRegenerateNonConfigurableLeaves(CERT_IDS.omRootCaV2, CERT_IDS.credhubDiegoCaV2);
                this.decisionLog.push({
                  title: "Trap 4 Resolved (Delete Old CA Too Early)",
                  body: "Regenerated leaves and ran Apply Changes #2 before deleting the old CA.",
                });
                return true;
              },
              events,
            );
            return;
          }
          // Walkthrough: show the exact delete-too-early SafetyViolations, then do the right fix.
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa));
          this.logOutput(SAFETY_VIOLATIONS.header, "error");
          this.logOutput(SAFETY_VIOLATIONS.deleteTooEarlyChildSignedByOld, "error");
          this.logOutput(SAFETY_VIOLATIONS.deleteTooEarlyActiveNotLatestNonTransitional, "error");
          this.fireSafetyAlert("safety-delete-early", SAFETY_VIOLATIONS.deleteTooEarlyChildSignedByOld, events);
          this.setCaption(CERT_ROTATION_CAPTIONS.s5Trap4DeleteEarly(), events);
        },
      },
      {
        id: "s5-complete-apply2",
        phaseId: "complete",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.resolveAlert("safety-delete-early", events);
          if (this.mode === "walkthrough") {
            this.performRegenerateGorouterLeaf();
            this.performRegenerateNonConfigurableLeaves(CERT_IDS.omRootCaV2, CERT_IDS.credhubDiegoCaV2);
          }
          this.startApplyPass("apply-2", ALL_BOSH_GROUP_IDS, events, {
            label: "Apply Changes #2 (deploy leaves signed by new CA)",
          });
        },
        onComplete: () => {
          this.finishApply2State();
          this.performDeleteOldCa();
        },
      },
      {
        id: "s5-complete-apply3",
        phaseId: "complete",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.startApplyPass("apply-3", ALL_BOSH_GROUP_IDS, events, {
            label: "Apply Changes #3 (remove old CA cleanly)",
          });
        },
        onComplete: (events) => {
          this.finishApply3State();
          this.logComment(
            `# Note: "${SAFETY_VIOLATIONS.mustHaveNonTransitional}" -> fix with ${CERT_COMMANDS.credhubClearTransitional}`,
          );
          this.setCaption(CERT_ROTATION_CAPTIONS.s5Complete(), events);
        },
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Scenario 6: Forgot to exclude /services/tls_ca
  // -------------------------------------------------------------------------
  private buildScenario6ForgotServicesTlsCa(): SimStep[] {
    return [
      {
        id: "s6-generate",
        phaseId: "generate",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.setCaption(CERT_ROTATION_CAPTIONS.s6Start(), events);
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s6-generate-cmd",
                style: "command",
                shellPrompt: CERT_SHELL_PROMPTS.workstation,
                prompt:
                  "You are starting a Standard CA Procedure on a foundation with service instances using /services/tls_ca. Which command generates the new CA safely?",
                options: [
                  {
                    id: "curl-exclude",
                    label: CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa,
                    detail: "Excludes /services/tls_ca so service instances are not disrupted.",
                  },
                  {
                    id: "om-gen-plain",
                    label: CERT_COMMANDS.omGenerateCaNoExclude,
                    detail: "om generate-certificate-authority (cannot pass exclude_from_rotation body).",
                  },
                  {
                    id: "maestro-no-exclude",
                    label: CERT_COMMANDS.maestroRegenerateCaAll,
                    detail: "Regenerates all CAs without --exclude /services/tls_ca.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "curl-exclude") {
                  this.performGenerateTransitionalCa(true);
                  this.decisionLog.push({
                    title: "Excluded /services/tls_ca",
                    body: "Used om curl with exclude_from_rotation for /services/tls_ca; service-instance TLS links stayed healthy.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s6ExcludedCleanly(), ev);
                  return true;
                }
                const cmd =
                  optionId === "om-gen-plain"
                    ? CERT_COMMANDS.omGenerateCaNoExclude
                    : CERT_COMMANDS.maestroRegenerateCaAll;
                const prompt =
                  optionId === "om-gen-plain"
                    ? CERT_SHELL_PROMPTS.workstation
                    : CERT_SHELL_PROMPTS.opsManager;
                this.logCommand(prompt, cmd);
                this.triggerServicesTlsDisruption(ev);
                this.recordMistake(
                  "s6-forgot-exclude",
                  "s6-generate-cmd",
                  "Failed to exclude /services/tls_ca during CA generation, disrupting service instances.",
                  { brokenTrustLinks: true, wrongProcedure: true },
                );
                this.decisionLog.push({
                  title: "Forgot to Exclude /services/tls_ca",
                  body: "Service-instance TLS links broke because /services/tls_ca cannot be rotated using the Standard CA Procedure.",
                });
                return true;
              },
              events,
            );
            return;
          }
          // Walkthrough: demonstrate the mistake (`om generate-certificate-authority`) and its disruption.
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omGenerateCaNoExclude);
          this.triggerServicesTlsDisruption(events);
        },
      },
      {
        id: "s6-impact",
        phaseId: "disruption",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          if (this.servicesTlsDisrupted) {
            this.logComment(
              `# Service-instance TLS links are RED: /services/tls_ca "${VERBATIM_QUOTES.servicesTlsCaExcluded}".`,
              "error",
            );
          } else {
            this.logComment("# Service-instance TLS links remain GREEN because /services/tls_ca was excluded.");
            this.setCaption(CERT_ROTATION_CAPTIONS.s6ExcludedCleanly(), events);
          }
        },
      },
      {
        id: "s6-maestro-debrief",
        phaseId: "maestro-path",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logComment(
            "# CredHub Maestro all-CA flow excluding /services/tls_ca (3 Apply Changes: Select All Products, Upgrade all service instances ticked, Recreate all service instances unticked):",
          );
          this.logCommand(CERT_SHELL_PROMPTS.opsManager, CERT_COMMANDS.maestroRegenerateCaExcludingServices);
          this.logComment("# -> Apply Changes #1 (Select All Products, Upgrade all service instances ticked, Recreate all service instances unticked)");
          this.logCommand(
            CERT_SHELL_PROMPTS.opsManager,
            CERT_COMMANDS.maestroUpdateTransitionalSigningExcludingServices,
          );
          this.logCommand(
            CERT_SHELL_PROMPTS.opsManager,
            CERT_COMMANDS.maestroRegenerateLeafExcludingServices,
          );
          this.logComment("# -> Apply Changes #2 (Select All Products, Upgrade all service instances ticked, Recreate all service instances unticked)");
          this.logCommand(
            CERT_SHELL_PROMPTS.opsManager,
            CERT_COMMANDS.maestroUpdateTransitionalRemoveExcludingServices,
          );
          this.logComment("# -> Apply Changes #3 (Select All Products, Upgrade all service instances ticked, Recreate all service instances unticked)");
          this.logComment(
            "# To rotate /services/tls_ca itself: run the same three-Apply-Changes Maestro flow targeting /services/tls_ca, rebind/restage apps reading TLS from VCAP_SERVICES, and add the new CA to Director Trusted Certificates for MySQL.",
          );
          this.setCaption(CERT_ROTATION_CAPTIONS.s6MaestroProcedure(), events);
        },
      },
    ];
  }

  private triggerServicesTlsDisruption(events: SimEvent[]): void {
    this.performGenerateTransitionalCa(false);
    this.servicesTlsDisrupted = true;
    const svcTile = this.tiles.find((t) => t.id === "service-tile");
    if (svcTile) {
      svcTile.available = false;
      svcTile.degraded = true;
      svcTile.message = "/services/tls_ca disrupted";
    }
    for (const id of ["service_instance-0", "service_instance-1"]) {
      markNodeDegraded(this.cluster, id, true);
    }
    this.fireAlert(
      {
        id: "services-tls-ca-disrupted",
        name: "/services/tls_ca disrupted",
        severity: "critical",
        message: `/services/tls_ca ${VERBATIM_QUOTES.servicesTlsCaExcluded} — service instances are disrupted.`,
        firedAtSimSeconds: this.clock.now,
        nodeId: "service_instance-0",
      },
      events,
    );
    this.setCaption(CERT_ROTATION_CAPTIONS.s6Disrupted(), events);
  }

  // -------------------------------------------------------------------------
  // Scenario 7: Waited too long (Expired NATS CA)
  // -------------------------------------------------------------------------
  private buildScenario7ExpiredNatsCa(): SimStep[] {
    this.natsCaExpired = true;
    const directorTile = this.tiles.find((t) => t.id === "bosh-director");
    if (directorTile) {
      directorTile.degraded = true;
      directorTile.message = "NATS CA expired";
    }
    this.alerts.push({
      id: "nats-ca-expired",
      name: "BOSH NATS CA expired",
      severity: "critical",
      message: `Ops Manager root CA and BOSH NATS CA expired 5 days ago — ${VERBATIM_QUOTES.natsExpiredDeploysFail}.`,
      firedAtSimSeconds: 0,
      nodeId: "bosh_director-0",
    });

    return [
      {
        id: "s7-expired",
        phaseId: "expired",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omExpiringCerts);
          this.logOutput(VERBATIM_OUTPUTS.omExpiringFound, "error");
          this.logComment("# Ops Manager root CA and BOSH NATS CA expired 5 days ago (Unknown state - contact support).", "error");
          this.setCaption(CERT_ROTATION_CAPTIONS.s7ExpiredState(), events);
        },
      },
      {
        id: "s7-deploy-fails",
        phaseId: "deploy-fails",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.logComment("# Attempting Apply Changes / BOSH deploy with expired NATS CA...", "warning");
          this.setCaption(CERT_ROTATION_CAPTIONS.s7DeployFails600s(), events);
          this.applyRunner.startPass(EAR_ONLY_GROUP_IDS, this.clock.now, events, {
            failOnNatsExpired: true,
          });
        },
      },
      {
        id: "s7-procedures-refused",
        phaseId: "rotation-refused",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa);
          this.logOutput(SAFETY_VIOLATIONS.header, "error");
          this.logComment(`# ${VERBATIM_QUOTES.alreadyExpired}`, "error");
          this.setCaption(CERT_ROTATION_CAPTIONS.s7ProceduresRefused(), events);
        },
      },
      {
        id: "s7-recovery",
        phaseId: "recovery-plan",
        durationSeconds: this.timings.briefStepSeconds,
        onStart: (events) => {
          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s7-recovery-choice",
                style: "choice",
                prompt:
                  "The NATS CA has expired, deploys time out after 600 seconds with unresponsive agent, and rotation procedures fail. What is the right action?",
                options: [
                  {
                    id: "contact-support-window",
                    label:
                      "Contact Broadcom Support and schedule a maintenance window for recovery (bosh recreate --fix; risks stateful data)",
                    detail: "Documented recovery path when certificates have already expired.",
                  },
                  {
                    id: "run-leaf-regen",
                    label: "Run om regenerate-certificates and re-run Apply Changes",
                    detail: "Fails because rotation procedures do not work once expired and NATS is broken.",
                  },
                  {
                    id: "force-skip-now",
                    label: "Pass skip_safety_check=true blindly during business hours without Support",
                    detail: "skip_safety_check=true is only a last resort; forced VM stops risk stateful data.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "contact-support-window") {
                  this.decisionLog.push({
                    title: "Correct Expired-CA Escalation",
                    body: "Escalated to Broadcom Support and scheduled a maintenance window for bosh recreate --fix instead of forcing unsafe commands.",
                  });
                  this.logComment(
                    `# Correct: open a Broadcom Support case and plan a maintenance window (${CERT_COMMANDS.boshRecreateFix}).`,
                  );
                  this.setCaption(CERT_ROTATION_CAPTIONS.s7RecoveryPlan(), ev);
                  return true;
                }
                if (optionId === "run-leaf-regen") {
                  this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omRegenerateLeaves);
                  this.logOutput(SAFETY_VIOLATIONS.header, "error");
                  this.recordMistake(
                    "s7-wrong-regen",
                    "s7-recovery-choice",
                    "Attempted standard leaf regeneration after the NATS CA had already expired.",
                    { wrongProcedure: true },
                  );
                  this.logComment(`# ${VERBATIM_QUOTES.alreadyExpired}`, "error");
                  return false;
                }
                this.recordMistake(
                  "s7-force-skip",
                  "s7-recovery-choice",
                  "Attempted skip_safety_check=true without Support or a maintenance window.",
                  { brokenTrustLinks: true, wrongProcedure: true },
                );
                this.logComment(
                  "# Unsafe: skip_safety_check=true is only a last resort with Broadcom Support; recovery requires a maintenance window.",
                  "error",
                );
                return false;
              },
              events,
            );
            return;
          }
          this.logComment(
            `# Recovery requires Broadcom Support and a maintenance window (${CERT_COMMANDS.boshRecreateFix}, forced VM stops, risk to stateful data).`,
          );
          this.setCaption(CERT_ROTATION_CAPTIONS.s7RecoveryPlan(), events);
        },
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Scenario 8: Unfinished rotation when an upgrade starts
  // -------------------------------------------------------------------------
  private buildScenario8UnfinishedRotationUpgrade(): SimStep[] {
    // Pre-seed an unfinished CA rotation: transitional CA exists, only p-bosh propagated (1 of 3).
    this.seedUnfinishedRotationState();

    return [
      {
        id: "s8-mid-rotation",
        phaseId: "mid-rotation",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logComment(
            "# Mid-rotation state: Ops Manager root CA (new) is transitional with Needs propagation (1 of 3 — only p-bosh applied).",
            "warning",
          );
          this.setCaption(CERT_ROTATION_CAPTIONS.s8MidRotationStart(), events);
        },
      },
      {
        id: "s8-upgrade-refused",
        phaseId: "upgrade-refused",
        durationSeconds: this.timings.commandStepSeconds,
        onStart: (events) => {
          this.logComment("# Attempting Apply Changes for staged upgrade while CA rotation is unfinished...", "warning");
          this.logOutput(SAFETY_VIOLATIONS.header, "error");
          this.logComment(`# ${VERBATIM_QUOTES.finishBeforeUpgrading}`, "error");
          this.fireSafetyAlert("safety-upgrade-blocked", VERBATIM_QUOTES.finishBeforeUpgrading, events);
          this.setCaption(CERT_ROTATION_CAPTIONS.s8ApplyRefused(), events);

          if (this.mode === "challenge") {
            this.openDecision(
              {
                id: "s8-unfinished-decision",
                style: "choice",
                prompt:
                  "Apply Changes for the upgrade failed with SafetyViolations because a CA rotation is unfinished. What should you do?",
                options: [
                  {
                    id: "finish-rotation-first",
                    label:
                      "Pause the upgrade and finish the in-progress CA rotation cleanly (Apply #1 on remaining tiles -> activate -> regen leaves -> Apply #2 -> delete old CA -> Apply #3)",
                    detail: "Required: finish any CA rotation before upgrading.",
                  },
                  {
                    id: "bypass-safety",
                    label: "Bypass with --skip-safety-check and force the upgrade immediately",
                    detail: "Strongly discouraged; risks broken trust links across tiles during upgrade.",
                  },
                  {
                    id: "delete-old-ca",
                    label: "Delete the old CA right away to skip ahead without finishing propagation",
                    detail: "Refused by safety checks while the transitional CA is still the latest version.",
                  },
                ],
              },
              (optionId, ev) => {
                if (optionId === "finish-rotation-first") {
                  this.resolveAlert("safety-upgrade-blocked", ev);
                  this.decisionLog.push({
                    title: "Finished Rotation Before Upgrading",
                    body: "Completed the unfinished CA rotation across all products before starting the upgrade.",
                  });
                  this.setCaption(CERT_ROTATION_CAPTIONS.s8FinishingRotation(), ev);
                  return true;
                }
                if (optionId === "bypass-safety") {
                  this.recordMistake(
                    "s8-bypass",
                    "s8-unfinished-decision",
                    "Attempted to force an upgrade with --skip-safety-check during an unfinished CA rotation.",
                    { brokenTrustLinks: true },
                  );
                  this.logComment(
                    "# Refused: --skip-safety-check is strongly discouraged; complete the CA rotation before upgrading.",
                    "error",
                  );
                  return false;
                }
                this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa));
                this.logOutput(SAFETY_VIOLATIONS.header, "error");
                this.logOutput(SAFETY_VIOLATIONS.deleteTooEarlyTransitionalIsLatest, "error");
                this.recordMistake(
                  "s8-delete-old",
                  "s8-unfinished-decision",
                  "Attempted to delete the old CA while the transitional CA was still the latest version.",
                  { wrongProcedure: true },
                );
                return false;
              },
              events,
            );
          }
        },
      },
      {
        id: "s8-finish-apply1",
        phaseId: "finish-rotation",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.resolveAlert("safety-upgrade-blocked", events);
          this.setCaption(CERT_ROTATION_CAPTIONS.s8FinishingRotation(), events);
          this.startApplyPass("apply-1", EAR_AND_SERVICE_GROUP_IDS, events, {
            label: "Finish Apply Changes #1 (remaining tiles: EAR + Service Tile)",
          });
        },
        onComplete: () => {
          this.finishApply1State();
          this.performActivateNewCa();
          this.performRegenerateGorouterLeaf();
          this.performRegenerateNonConfigurableLeaves(CERT_IDS.omRootCaV2, CERT_IDS.credhubDiegoCaV2);
        },
      },
      {
        id: "s8-finish-apply2",
        phaseId: "finish-rotation",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.startApplyPass("apply-2", ALL_BOSH_GROUP_IDS, events, {
            label: "Finish Apply Changes #2 (deploy new leaves across all products)",
          });
        },
        onComplete: () => {
          this.finishApply2State();
          this.performDeleteOldCa();
        },
      },
      {
        id: "s8-finish-apply3",
        phaseId: "finish-rotation",
        durationSeconds: 0,
        waitForApply: true,
        onStart: (events) => {
          this.startApplyPass("apply-3", ALL_BOSH_GROUP_IDS, events, {
            label: "Finish Apply Changes #3 (remove old CA across all products)",
          });
        },
        onComplete: (events) => {
          this.finishApply3State();
          this.setCaption(CERT_ROTATION_CAPTIONS.s8ReadyToUpgrade(), events);
        },
      },
      {
        id: "s8-ready",
        phaseId: "ready-to-upgrade",
        durationSeconds: this.timings.briefStepSeconds,
        onStart: (events) => {
          this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omExpiringCerts);
          this.logOutput(VERBATIM_OUTPUTS.omExpiringNone3m);
          this.logComment("# CA rotation finished cleanly — Apply Changes is now clear to run the upgrade.");
          this.setCaption(CERT_ROTATION_CAPTIONS.s8ReadyToUpgrade(), events);
        },
      },
    ];
  }

  private seedUnfinishedRotationState(): void {
    this.addTransitionalCas(true);
    this.hasPendingCaPropagation = true;
    this.propagatedDeployments = new Set(["p-bosh"]);
    // Ops Manager and BOSH Director already received v2; EAR & service instances still only trust v1.
    for (const node of this.cluster.nodes) {
      if (node.id === "ops_manager-0" || node.id === "bosh_director-0") {
        node.trust = {
          trusts: [CERT_IDS.omRootCaV1, CERT_IDS.omRootCaV2],
          leafSignedBy: CERT_IDS.omRootCaV1,
        };
      }
    }
    const newRoot = this.findCert(CERT_IDS.omRootCaV2);
    if (newRoot) newRoot.propagation = "1 of 3";
    const newNats = this.findCert(CERT_IDS.boshNatsCaV2);
    if (newNats) newNats.propagation = "1 of 3";
  }

  // -------------------------------------------------------------------------
  // Certificate & Trust Mutation Helpers
  // -------------------------------------------------------------------------

  private addTransitionalCas(excludeServicesTlsCa: boolean): void {
    const now = this.clock.now;
    const newRootExpiry = daysFromNow(now, DOCUMENTED_CERT_LIFETIME_DAYS.opsManagerRootCa);
    if (!this.findCert(CERT_IDS.omRootCaV2)) {
      this.certificates.unshift(
        {
          id: CERT_IDS.omRootCaV2,
          name: "Ops Manager root CA (new)",
          kind: "ca",
          location: "ops_manager",
          configurable: false,
          deployments: ["p-bosh", "cf", "service-instance"],
          propagation: "0 of 3",
          rotationStatus: ROTATION_STATUS.needsPropagation,
          expiresAtSimSeconds: newRootExpiry,
          active: false,
          transitional: true,
        },
        {
          id: CERT_IDS.boshNatsCaV2,
          name: "BOSH NATS CA (new)",
          kind: "ca",
          location: "ops_manager",
          configurable: false,
          deployments: ["p-bosh", "cf", "service-instance"],
          propagation: "0 of 3",
          rotationStatus: ROTATION_STATUS.rotateParentCa,
          expiresAtSimSeconds: newRootExpiry,
          active: false,
          transitional: true,
        },
        {
          id: CERT_IDS.credhubDiegoCaV2,
          name: "Diego root CA (CredHub) (new)",
          kind: "ca",
          location: "credhub",
          configurable: false,
          deployments: ["cf"],
          propagation: "0 of 1",
          rotationStatus: ROTATION_STATUS.needsPropagation,
          expiresAtSimSeconds: newRootExpiry,
          active: false,
          transitional: true,
        },
      );
    }
    if (!excludeServicesTlsCa && !this.findCert(CERT_IDS.servicesTlsCaV2)) {
      this.certificates.push({
        id: CERT_IDS.servicesTlsCaV2,
        name: "/services/tls_ca (new)",
        kind: "ca",
        location: "credhub",
        configurable: false,
        deployments: ["service-instance"],
        propagation: "0 of 1",
        rotationStatus: ROTATION_STATUS.unknownState,
        expiresAtSimSeconds: newRootExpiry,
        active: false,
        transitional: true,
      });
    }
  }

  private performGenerateTransitionalCa(excludeServicesTlsCa: boolean): void {
    if (excludeServicesTlsCa) {
      this.logCommand(
        CERT_SHELL_PROMPTS.workstation,
        CERT_COMMANDS.omCurlGenerateExcludingServicesTlsCa,
      );
      this.logComment(
        "# Generated new Ops Manager root CA (active: false), transitional CredHub CAs, and BOSH NATS CA; excluded /services/tls_ca.",
      );
    }
    this.addTransitionalCas(excludeServicesTlsCa);
    this.hasPendingCaPropagation = true;
    this.propagatedDeployments.clear();
    const omNode = this.cluster.nodes.find((n) => n.id === "ops_manager-0");
    if (omNode) {
      omNode.trust = {
        trusts: [CERT_IDS.omRootCaV1, CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV1,
      };
    }
  }

  private finishApply1State(): void {
    this.hasPendingCaPropagation = false;
    this.propagatedDeployments = new Set(["p-bosh", "cf", "service-instance"]);
    for (const node of this.cluster.nodes) {
      node.trust = {
        trusts: [CERT_IDS.omRootCaV1, CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV1,
      };
    }
    const newRoot = this.findCert(CERT_IDS.omRootCaV2);
    if (newRoot) {
      newRoot.propagation = "3 of 3";
      newRoot.rotationStatus = ROTATION_STATUS.readyToActivateNewCa;
    }
    const newNats = this.findCert(CERT_IDS.boshNatsCaV2);
    if (newNats) {
      newNats.propagation = "3 of 3";
    }
    const newDiego = this.findCert(CERT_IDS.credhubDiegoCaV2);
    if (newDiego) {
      newDiego.propagation = "1 of 1";
      newDiego.rotationStatus = ROTATION_STATUS.readyToActivateNewCa;
    }
    this.setTilesIdle();
  }

  private performActivateNewCa(): void {
    this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omActivateCa(CA_GUIDS.newRootCa));
    this.logComment("# Activated new Ops Manager root CA (deactivated previous CA).");

    const oldRoot = this.findCert(CERT_IDS.omRootCaV1);
    const newRoot = this.findCert(CERT_IDS.omRootCaV2);
    if (oldRoot) {
      oldRoot.active = false;
      oldRoot.transitional = false;
      delete oldRoot.rotationStatus;
    }
    if (newRoot) {
      newRoot.active = true;
      newRoot.transitional = false;
      newRoot.rotationStatus = ROTATION_STATUS.readyToRegenerateLeaf;
    }

    const oldNats = this.findCert(CERT_IDS.boshNatsCaV1);
    const newNats = this.findCert(CERT_IDS.boshNatsCaV2);
    if (oldNats) {
      oldNats.active = false;
      oldNats.transitional = false;
    }
    if (newNats) {
      newNats.active = true;
      newNats.transitional = false;
    }

    const oldDiego = this.findCert(CERT_IDS.credhubDiegoCaV1);
    const newDiego = this.findCert(CERT_IDS.credhubDiegoCaV2);
    if (oldDiego) {
      oldDiego.active = false;
      oldDiego.transitional = false;
      delete oldDiego.rotationStatus;
    }
    if (newDiego) {
      newDiego.active = true;
      newDiego.transitional = false;
      newDiego.rotationStatus = ROTATION_STATUS.readyToRegenerateLeaf;
    }

    const omLeaves = this.findCert(CERT_IDS.omNonConfigLeaves);
    if (omLeaves) omLeaves.rotationStatus = ROTATION_STATUS.readyToRegenerateLeaf;
    const chLeaves = this.findCert(CERT_IDS.credhubNonConfigLeaves);
    if (chLeaves) chLeaves.rotationStatus = ROTATION_STATUS.readyToRegenerateLeaf;
    const gorouter = this.findCert(CERT_IDS.gorouterLeaf);
    if (gorouter) gorouter.rotationStatus = ROTATION_STATUS.readyToRegenerateConfigurableLeaf;
  }

  private performRegenerateGorouterLeaf(): void {
    this.logComment(
      "# UI: EAR tile > Networking > Certificates and private keys for the Gorouter > Certificate and private key > Change > Generate RSA Certificate > Generate > Save",
    );
    this.logComment(`# Reminder: ${VERBATIM_QUOTES.gorouterLbReminder}`);
    const gr = this.findCert(CERT_IDS.gorouterLeaf);
    if (gr) {
      gr.signedBy = CERT_IDS.omRootCaV2;
      gr.expiresAtSimSeconds = daysFromNow(this.clock.now, DOCUMENTED_CERT_LIFETIME_DAYS.nonConfigurableLeaf);
      gr.propagation = "0 of 1";
      gr.rotationStatus = ROTATION_STATUS.needsPropagation;
    }
  }

  private replaceGorouterWithCaSignedChain(): void {
    this.logComment(
      `# UI: EAR tile > Networking > Certificates and private keys for the Gorouter > Certificate and private key > Change > pasted CA-signed chain ("${VERBATIM_QUOTES.gorouterChainOrder}") > Save`,
    );
    const gr = this.findCert(CERT_IDS.gorouterLeaf);
    if (gr) {
      delete gr.signedBy;
      gr.expiresAtSimSeconds = daysFromNow(this.clock.now, DOCUMENTED_CERT_LIFETIME_DAYS.nonConfigurableLeaf);
      gr.propagation = "0 of 1";
      gr.rotationStatus = ROTATION_STATUS.needsPropagation;
    }
  }

  private performRegenerateNonConfigurableLeaves(rootCaId: Id, credhubCaId: Id): void {
    this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omRegenerateLeaves);
    this.logOutput(VERBATIM_OUTPUTS.omRegenerateSuccess);
    const leafExpiry = daysFromNow(this.clock.now, DOCUMENTED_CERT_LIFETIME_DAYS.nonConfigurableLeaf);

    const omLeaves = this.findCert(CERT_IDS.omNonConfigLeaves);
    if (omLeaves) {
      omLeaves.signedBy = rootCaId;
      omLeaves.expiresAtSimSeconds = leafExpiry;
      omLeaves.propagation = "0 of 2";
      omLeaves.rotationStatus = ROTATION_STATUS.needsPropagation;
    }

    const chLeaves = this.findCert(CERT_IDS.credhubNonConfigLeaves);
    if (chLeaves) {
      chLeaves.signedBy = credhubCaId;
      chLeaves.expiresAtSimSeconds = leafExpiry;
      chLeaves.propagation = "0 of 1";
      chLeaves.rotationStatus = ROTATION_STATUS.needsPropagation;
    }
  }

  private finishApply2State(): void {
    for (const node of this.cluster.nodes) {
      node.trust = {
        trusts: [CERT_IDS.omRootCaV1, CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV2,
      };
    }

    const omLeaves = this.findCert(CERT_IDS.omNonConfigLeaves);
    if (omLeaves) {
      omLeaves.propagation = "2 of 2";
      omLeaves.rotationStatus = ROTATION_STATUS.readyToRegenerateLeaf;
    }
    const chLeaves = this.findCert(CERT_IDS.credhubNonConfigLeaves);
    if (chLeaves) {
      chLeaves.propagation = "1 of 1";
      chLeaves.rotationStatus = ROTATION_STATUS.readyToRegenerateLeaf;
    }
    const gr = this.findCert(CERT_IDS.gorouterLeaf);
    if (gr) {
      gr.propagation = "1 of 1";
      gr.rotationStatus = ROTATION_STATUS.readyToRegenerateConfigurableLeaf;
    }

    const oldRoot = this.findCert(CERT_IDS.omRootCaV1);
    if (oldRoot) oldRoot.rotationStatus = ROTATION_STATUS.readyToDeleteOldCa;
    const oldDiego = this.findCert(CERT_IDS.credhubDiegoCaV1);
    if (oldDiego) oldDiego.rotationStatus = ROTATION_STATUS.readyToDeleteOldCa;
    this.setTilesIdle();
  }

  private performDeleteOldCa(): void {
    this.logCommand(CERT_SHELL_PROMPTS.workstation, CERT_COMMANDS.omDeleteCa(CA_GUIDS.oldRootCa));
    this.logComment("# Deleted inactive old CA (pending Apply Changes #3 to remove it from all VMs).");
    this.deletingOldCa = true;

    const oldRoot = this.findCert(CERT_IDS.omRootCaV1);
    if (oldRoot) oldRoot.rotationStatus = ROTATION_STATUS.needsPropagation;
    const oldDiego = this.findCert(CERT_IDS.credhubDiegoCaV1);
    if (oldDiego) oldDiego.rotationStatus = ROTATION_STATUS.needsPropagation;

    const omNode = this.cluster.nodes.find((n) => n.id === "ops_manager-0");
    if (omNode) {
      omNode.trust = {
        trusts: [CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV2,
      };
    }
  }

  private finishApply3State(): void {
    this.deletingOldCa = false;
    for (const node of this.cluster.nodes) {
      node.trust = {
        trusts: [CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV2,
      };
    }

    const oldIds = new Set<Id>([
      CERT_IDS.omRootCaV1,
      CERT_IDS.boshNatsCaV1,
      CERT_IDS.credhubDiegoCaV1,
    ]);
    this.certificates = this.certificates.filter((c) => !oldIds.has(c.id));

    const newRoot = this.findCert(CERT_IDS.omRootCaV2);
    if (newRoot) {
      newRoot.name = "Ops Manager root CA";
      newRoot.propagation = "3 of 3";
      newRoot.rotationStatus = ROTATION_STATUS.readyToRegenerateCa;
    }
    const newNats = this.findCert(CERT_IDS.boshNatsCaV2);
    if (newNats) {
      newNats.name = "BOSH NATS CA";
      newNats.propagation = "3 of 3";
      newNats.rotationStatus = ROTATION_STATUS.rotateParentCa;
    }
    const newDiego = this.findCert(CERT_IDS.credhubDiegoCaV2);
    if (newDiego) {
      newDiego.name = "Diego root CA (CredHub)";
      newDiego.propagation = "1 of 1";
      newDiego.rotationStatus = ROTATION_STATUS.readyToRegenerateCa;
    }
    this.setTilesIdle();
  }

  // -------------------------------------------------------------------------
  // Apply Changes Callbacks (Live Per-VM Trust & Propagation Updates)
  // -------------------------------------------------------------------------

  private startApplyPass(
    mode: "apply-1" | "apply-2" | "apply-3" | "leaf-only" | "gorouter",
    groupIds: ReadonlySet<Id>,
    events: SimEvent[],
    meta: { label: string },
  ): void {
    this.applyPassMode = mode;
    this.logComment(`# ${meta.label} — restarting jobs in place (no VM recreate on ${CERT_ROTATION_LESSON_CONFIG.stemcellVersion})`);
    for (const tile of this.tiles) {
      if (tile.id === "bosh-director" && groupIds.has("bosh_director")) {
        tile.progressing = true;
        tile.message = meta.label;
      } else if (tile.id === "ear" && [...groupIds].some((id) => EAR_ONLY_GROUP_IDS.has(id))) {
        tile.progressing = true;
        tile.message = meta.label;
      } else if (tile.id === "service-tile" && groupIds.has("service_instance")) {
        tile.progressing = true;
        tile.message = meta.label;
      }
    }
    this.applyRunner.startPass(groupIds, this.clock.now, events);
  }

  private handleVmApplyCompleted(vm: NodeState, _at: number, _events: SimEvent[]): void {
    if (this.applyPassMode === "apply-1") {
      vm.trust = {
        trusts: [CERT_IDS.omRootCaV1, CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV1,
      };
    } else if (this.applyPassMode === "apply-2") {
      vm.trust = {
        trusts: [CERT_IDS.omRootCaV1, CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV2,
      };
    } else if (this.applyPassMode === "apply-3") {
      vm.trust = {
        trusts: [CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV2,
      };
    }
  }

  private handleGroupApplyCompleted(groupId: Id, _at: number, _events: SimEvent[]): void {
    if (this.applyPassMode === "apply-1") {
      if (groupId === "bosh_director") {
        this.propagatedDeployments.add("p-bosh");
        const dirTile = this.tiles.find((t) => t.id === "bosh-director");
        if (dirTile) dirTile.progressing = false;
      } else if (groupId === "credhub") {
        this.propagatedDeployments.add("cf");
        const earTile = this.tiles.find((t) => t.id === "ear");
        if (earTile) earTile.progressing = false;
        const newDiego = this.findCert(CERT_IDS.credhubDiegoCaV2);
        if (newDiego) newDiego.propagation = "1 of 1";
      } else if (groupId === "service_instance") {
        this.propagatedDeployments.add("service-instance");
        const svcTile = this.tiles.find((t) => t.id === "service-tile");
        if (svcTile) svcTile.progressing = false;
      }
      const count = this.propagatedDeployments.size;
      const newRoot = this.findCert(CERT_IDS.omRootCaV2);
      if (newRoot) newRoot.propagation = `${count} of 3`;
      const newNats = this.findCert(CERT_IDS.boshNatsCaV2);
      if (newNats) newNats.propagation = `${count} of 3`;
    } else if (this.applyPassMode === "apply-2" || this.applyPassMode === "leaf-only") {
      if (groupId === "bosh_director") {
        const omLeaves = this.findCert(CERT_IDS.omNonConfigLeaves);
        if (omLeaves) omLeaves.propagation = "1 of 2";
      } else if (groupId === "router") {
        const gr = this.findCert(CERT_IDS.gorouterLeaf);
        if (gr) gr.propagation = "1 of 1";
      } else if (groupId === "credhub") {
        const omLeaves = this.findCert(CERT_IDS.omNonConfigLeaves);
        if (omLeaves) omLeaves.propagation = "2 of 2";
        const chLeaves = this.findCert(CERT_IDS.credhubNonConfigLeaves);
        if (chLeaves) chLeaves.propagation = "1 of 1";
      }
    }
  }

  private handleNatsTimeout(vm: NodeState, at: number, events: SimEvent[]): void {
    const earTile = this.tiles.find((t) => t.id === "ear");
    if (earTile) {
      earTile.progressing = false;
      earTile.degraded = true;
      earTile.message = VERBATIM_QUOTES.natsExpiredUnresponsive;
    }
    this.logOutput(VERBATIM_QUOTES.natsExpiredUnresponsive, "error");
    this.logComment(
      `# BOSH deploy failed on ${vm.name}: "${VERBATIM_QUOTES.natsExpiredDeploysFail}" — "${VERBATIM_QUOTES.natsExpiredTimeout}".`,
      "error",
    );
    this.fireAlert(
      {
        id: "nats-unresponsive-agent",
        name: VERBATIM_QUOTES.natsExpiredUnresponsive,
        severity: "critical",
        message: `${vm.name}: ${VERBATIM_QUOTES.natsExpiredUnresponsive} (${VERBATIM_QUOTES.natsExpiredTimeout}).`,
        firedAtSimSeconds: at,
        nodeId: vm.id,
      },
      events,
    );
  }

  // -------------------------------------------------------------------------
  // Step Runner, Logging, Alerts, and Scoring Utilities
  // -------------------------------------------------------------------------

  private startNextStep(events: SimEvent[]): void {
    this.currentStepIndex++;
    this.currentStepElapsed = 0;

    const step = this.steps[this.currentStepIndex];
    if (!step) {
      this.finishSimulation(events);
      return;
    }

    if (step.phaseId !== this.currentPhaseId) {
      this.currentPhaseId = step.phaseId;
      events.push({ type: "phase-changed", at: this.clock.now, phaseId: step.phaseId });
    }

    step.onStart?.(events);
  }

  private finishSimulation(events: SimEvent[]): void {
    if (this.finished) return;
    this.finished = true;
    this.stalled = false;
    this.setTilesIdle();
    events.push({ type: "finished", at: this.clock.now, success: this.mistakes.length === 0 });
  }

  private computeOverallProgress(): number {
    if (this.finished) return 1;
    const total = Math.max(1, this.steps.length);
    const step = this.steps[this.currentStepIndex];
    let stepFraction = 0;
    if (step) {
      stepFraction = step.waitForApply
        ? this.applyRunner.getPassProgress()
        : step.durationSeconds > 0
          ? Math.min(1, this.currentStepElapsed / step.durationSeconds)
          : 0;
    }
    const completed = Math.max(0, this.currentStepIndex);
    return Math.max(0, Math.min(1, (completed + stepFraction) / total));
  }

  private recordAvailability(dt: number): void {
    if (dt <= 0) return;
    recomputeWorkloadAvailability(this.cluster);
    if (this.servicesTlsDisrupted) {
      // Simulate disruption to service-backed apps while /services/tls_ca is broken.
      const disruptedWorkloads = this.cluster.workloads.map((w) =>
        w.id === "payments" || w.id === "orders" ? { ...w, availableReplicas: 0 } : w,
      );
      this.availability.record(dt, disruptedWorkloads);
      return;
    }
    this.availability.record(dt, this.cluster.workloads);
  }

  private setTilesIdle(): void {
    for (const tile of this.tiles) {
      tile.progressing = false;
    }
  }

  private findCert(id: Id): CertificateState | undefined {
    return this.certificates.find((c) => c.id === id);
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

  private recordMistake(
    key: string,
    decisionId: Id,
    note: string,
    weights?: { brokenTrustLinks?: boolean; wrongProcedure?: boolean },
  ): void {
    if (this.recordedMistakeKeys.has(key)) return;
    this.recordedMistakeKeys.add(key);
    this.mistakes.push({ decisionId, note });
    if (weights?.brokenTrustLinks) {
      this.brokenTrustLinkPenaltyPoints += 15;
    }
    if (weights?.wrongProcedure) {
      this.wrongProcedurePenaltyPoints += 10;
    }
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

  private fireAlert(alert: AlertState, events: SimEvent[]): void {
    if (this.alerts.some((a) => a.id === alert.id)) return;
    this.alerts.push(alert);
    events.push({ type: "alert-fired", at: alert.firedAtSimSeconds, alert: { ...alert } });
  }

  private fireSafetyAlert(id: Id, message: string, events: SimEvent[]): void {
    this.fireAlert(
      {
        id,
        name: "SafetyViolations",
        severity: "warning",
        message,
        firedAtSimSeconds: this.clock.now,
        nodeId: "ops_manager-0",
      },
      events,
    );
  }

  private resolveAlert(alertId: Id, events: SimEvent[]): void {
    const idx = this.alerts.findIndex((a) => a.id === alertId);
    if (idx < 0) return;
    this.alerts.splice(idx, 1);
    events.push({ type: "alert-resolved", at: this.clock.now, alertId });
  }

  private pushLog(line: LogLine): void {
    this.operationLog.push(line);
    if (this.operationLog.length > MAX_LOG_LINES) {
      this.operationLog.splice(0, this.operationLog.length - MAX_LOG_LINES);
    }
  }

  private logCommand(shellPrompt: string, command: string): void {
    this.pushLog({
      at: this.clock.now,
      text: command,
      level: "info",
      kind: "command",
      shellPrompt,
    });
  }

  /** Strictly for verbatim output lines copied from docs/cert-rotation-facts.md. */
  private logOutput(text: string, level: LogLine["level"] = "info"): void {
    this.pushLog({
      at: this.clock.now,
      text,
      level,
      kind: "output",
    });
  }

  /** Commentary/explanations clearly prefixed with `#`, never dressed up as tool output. */
  private logComment(text: string, level: LogLine["level"] = "info"): void {
    this.pushLog({
      at: this.clock.now,
      text: text.startsWith("#") ? text : `# ${text}`,
      level,
    });
  }
}
