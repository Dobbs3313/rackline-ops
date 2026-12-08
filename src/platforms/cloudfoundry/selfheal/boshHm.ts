import type { CoreCluster } from "../../../core";
import type { AlertState, Id, NodeState, SelfHealingState, SimEvent } from "../../../core/contracts";
import {
  CF_SELFHEAL_LESSON_CONFIG,
  type CfSelfHealTimingConfig,
} from "../../../lessons/cloudfoundry-cell-failure/cluster";

export type BoshProblemType = "unresponsive_agent" | "missing_vm";

export interface BoshAgentTracker {
  vmId: Id;
  groupId: Id;
  index: number;
  /** Placeholders per strict rules (no real GUIDs or IPs). */
  agentLabel: string;
  vmCidLabel: string;
  alive: boolean;
  /** True when the VM was deleted in vCenter (CPI has_vm === false -> missing_vm). */
  vmMissing: boolean;
  /** Last heartbeat sent by the agent (every 30 s while alive). */
  lastHeartbeatAt: number;
  /** True once HM has flagged this agent as timed out (> 60 s since last heartbeat). */
  timedOut: boolean;
  /** Timestamp of most recent critical HM alert for this agent (used for 600 s meltdown window). */
  lastCriticalAlertAt?: number;
  /** Problem ID assigned during scan. */
  problemId?: number;
}

export interface BoshTaskRecord {
  id: number;
  state: "processing" | "done" | "error";
  startedAt: number;
  finishedAt?: number;
  user: string;
  deployment: string;
  description: string;
  result: string;
  /** Scan-and-fix tasks are hidden from `bosh tasks --recent` unless `--all` is passed. */
  hiddenWithoutAll?: boolean;
}

export interface BoshHmCallbacks {
  onAgentTimedOut?(agent: BoshAgentTracker, vm: NodeState, at: number, events: SimEvent[]): void;
  onDeploymentLockedSkip?(at: number, events: SimEvent[]): void;
  onMeltdownEntered?(
    unhealthyAgents: readonly BoshAgentTracker[],
    totalAgents: number,
    percent: number,
    at: number,
    events: SimEvent[],
  ): void;
  onMeltdownCleared?(at: number, events: SimEvent[]): void;
  onScanAndFixStarted?(
    task: BoshTaskRecord,
    unhealthyAgents: readonly BoshAgentTracker[],
    totalAgents: number,
    percent: number,
    at: number,
    events: SimEvent[],
  ): void;
  onScanAndFixPhaseCheckDone?(
    task: BoshTaskRecord,
    okCount: number,
    unresponsiveCount: number,
    missingCount: number,
    at: number,
    events: SimEvent[],
  ): void;
  onVmRecreateStarted?(
    task: BoshTaskRecord,
    agent: BoshAgentTracker,
    vm: NodeState,
    at: number,
    events: SimEvent[],
  ): void;
  onVmRecreateFailedDeadHost?(
    task: BoshTaskRecord,
    agent: BoshAgentTracker,
    vm: NodeState,
    at: number,
    events: SimEvent[],
  ): void;
  onVmRecreateSucceeded?(
    task: BoshTaskRecord,
    agent: BoshAgentTracker,
    vm: NodeState,
    at: number,
    events: SimEvent[],
  ): void;
  onScanAndFixComplete?(task: BoshTaskRecord, at: number, events: SimEvent[]): void;
  onAlert(alert: AlertState, events: SimEvent[]): void;
  onResolveAlert(alertId: Id, at: number, events: SimEvent[]): void;
  isHostDead?(hostServerId: Id): boolean;
  /** Picks a healthy sibling host in the same AZ when recreating VMs after a dead host is removed from inventory. */
  pickHealthyHostInZone?(zone: string, excludeHostId?: Id): Id | undefined;
}

interface ActiveRepairJob {
  task: BoshTaskRecord;
  vmIds: Id[];
  phase: "scanning" | "recreating";
  phaseElapsed: number;
  triggeredBy: "resurrector" | "cck";
}

const lessonDate = (simSeconds: number): Date => new Date(Date.UTC(2026, 11, 8, 12, 0, 0) + Math.round(simSeconds) * 1000);
const pad2 = (n: number): string => String(n).padStart(2, "0");
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hms = (d: Date): string => `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;

/** Ruby `Time#utc.to_s`, as in BOSH HM's `Alert @ <created_at.utc>`: "2026-12-08 12:02:00 UTC". */
export function formatRubyUtc(simSeconds: number): string {
  const d = lessonDate(simSeconds);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${hms(d)} UTC`;
}

/** Go `time.UnixDate`, as bosh CLI tables print times: "Tue Dec  8 12:02:00 UTC 2026". */
export function formatUnixDate(simSeconds: number): string {
  const d = lessonDate(simSeconds);
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, " ")} ${hms(d)} UTC ${d.getUTCFullYear()}`;
}

/** cf CLI `UserFriendlyDate` ("Mon 02 Jan 15:04:05 MST 2006"), e.g. `last uploaded:` (UTC shown). */
export function formatCfFriendlyDate(simSeconds: number): string {
  const d = lessonDate(simSeconds);
  return `${DAYS[d.getUTCDay()]} ${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${hms(d)} UTC ${d.getUTCFullYear()}`;
}

/** cf CLI `cf events` time ("2006-01-02T15:04:05.00-0700"), shown in UTC. */
export function formatCfEventTime(simSeconds: number): string {
  const d = lessonDate(simSeconds);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${hms(d)}.00+0000`;
}

/** RFC 3339 UTC, as `cf app` prints an instance's `since`. */
export function formatUtcTimestamp(simSeconds: number): string {
  // Base timestamp anchored to the lesson date (2026-12-08T12:00:00Z).
  const baseMs = Date.UTC(2026, 11, 8, 12, 0, 0);
  const d = new Date(baseMs + Math.round(simSeconds) * 1000);
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function formatClockHms(simSeconds: number): string {
  const baseSec = 12 * 3600 + Math.round(simSeconds);
  const hh = String(Math.floor(baseSec / 3600) % 24).padStart(2, "0");
  const mm = String(Math.floor((baseSec % 3600) / 60)).padStart(2, "0");
  const ss = String(baseSec % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

/**
 * BOSH Health Monitor & Resurrector engine grounded strictly in
 * docs/cloudfoundry-selfheal-facts.md §3–5:
 * - Agents heartbeat every 30 s; HM analyzes every 60 s (`agent_timeout`: 60 s -> ~60–120 s detection)
 * - Skips locked deployments (`Skipping analyzing agents for locked deployment <name>`)
 * - Exact HM alert titles (`<agent-id> has timed out`, `<dep> has instances with timed out agents`,
 *   `Scan unresponsive VMs`, `We are in meltdown`) — NEVER "Unresponsive agent" as an HM alert
 * - Meltdown threshold: >= 5 instances AND >= 20% of deployment agents with critical alerts in last 600 s
 * - `scan and fix` task fails if VM's ESXi host is dead and not yet removed from vCenter inventory
 */
export class BoshHealthMonitorEngine {
  private readonly cluster: CoreCluster;
  private readonly timings: CfSelfHealTimingConfig;
  private readonly cb: BoshHmCallbacks;
  private readonly deploymentName = CF_SELFHEAL_LESSON_CONFIG.deploymentName;
  private readonly agents = new Map<Id, BoshAgentTracker>();
  private readonly tasks: BoshTaskRecord[] = [];

  private resurrectorEnabled: boolean;
  private deploymentLocked = false;
  private inMeltdown = false;
  private blockedByDeadHost = false;
  private lastDetail: string;
  private nextAnalyzeAt: number;
  private nextTaskId = 101;
  private nextProblemId = 57;
  private activeRepair?: ActiveRepairJob;
  private lockedSkipLogged = false;

  constructor(params: {
    cluster: CoreCluster;
    timings: CfSelfHealTimingConfig;
    resurrectorEnabled: boolean;
    callbacks: BoshHmCallbacks;
  }) {
    this.cluster = params.cluster;
    this.timings = params.timings;
    this.resurrectorEnabled = params.resurrectorEnabled;
    this.cb = params.callbacks;
    this.nextAnalyzeAt = params.timings.hmAnalyzeIntervalSeconds;

    // Register all EAR (`cf-<uuid>`) VMs (41 VMs; exclude ops_manager and bosh_director).
    const idxByGroup = new Map<Id, number>();
    for (const node of this.cluster.nodes) {
      if (node.groupId === "ops_manager" || node.groupId === "bosh_director") continue;
      const idx = idxByGroup.get(node.groupId) ?? 0;
      idxByGroup.set(node.groupId, idx + 1);
      this.agents.set(node.id, {
        vmId: node.id,
        groupId: node.groupId,
        index: idx,
        agentLabel: `${node.groupId}/<uuid> (${idx})`,
        vmCidLabel: "vm-<uuid>",
        alive: true,
        vmMissing: false,
        lastHeartbeatAt: 0,
        timedOut: false,
      });
    }

    this.lastDetail = this.resurrectorEnabled
      ? `Watching ${this.agents.size} VMs in ${this.deploymentName}`
      : "Resurrector is paused";
  }

  getTotalDeploymentAgents(): number {
    return this.agents.size;
  }

  getAgent(vmId: Id): BoshAgentTracker | undefined {
    return this.agents.get(vmId);
  }

  getAllAgents(): BoshAgentTracker[] {
    return [...this.agents.values()];
  }

  getUnhealthyAgents(): BoshAgentTracker[] {
    return [...this.agents.values()].filter((a) => a.timedOut);
  }

  getTasks(): readonly BoshTaskRecord[] {
    return this.tasks;
  }

  isResurrectorEnabled(): boolean {
    return this.resurrectorEnabled;
  }

  isInMeltdown(): boolean {
    return this.inMeltdown;
  }

  isDeploymentLocked(): boolean {
    return this.deploymentLocked;
  }

  isRepairActive(): boolean {
    return this.activeRepair !== undefined;
  }

  setResurrectorEnabled(enabled: boolean): void {
    this.resurrectorEnabled = enabled;
    if (!enabled) {
      this.lastDetail = "Resurrector is paused";
    } else if (!this.inMeltdown && !this.deploymentLocked && !this.blockedByDeadHost) {
      this.lastDetail = `Watching ${this.agents.size} VMs in ${this.deploymentName}`;
    }
  }

  setDeploymentLocked(locked: boolean): void {
    this.deploymentLocked = locked;
    if (!locked) {
      this.lockedSkipLogged = false;
    } else {
      this.lastDetail =
        "Unable to get deployment lock, maybe a deployment is in progress. Try again later.";
    }
  }

  clearDeadHostBlock(): void {
    this.blockedByDeadHost = false;
    if (this.resurrectorEnabled && !this.inMeltdown && !this.deploymentLocked) {
      this.lastDetail = `Watching ${this.agents.size} VMs in ${this.deploymentName}`;
    }
  }

  recordExternalTask(task: Omit<BoshTaskRecord, "id">): BoshTaskRecord {
    const created: BoshTaskRecord = { ...task, id: this.nextTaskId++ };
    this.tasks.push(created);
    return created;
  }

  /** Stops an agent's heartbeats at `at` (VM crash, host crash, or AZ power loss). */
  killAgent(vmId: Id, at: number, vmMissing = false): void {
    const a = this.agents.get(vmId);
    if (!a) return;
    a.alive = false;
    a.vmMissing = vmMissing;
    const hbStep = this.timings.agentHeartbeatIntervalSeconds;
    a.lastHeartbeatAt = Math.floor(at / hbStep) * hbStep;
  }

  /** Restores an agent's heartbeats (e.g. AZ power returns, vSphere HA restarted it, or recreate finished). */
  restoreAgent(vmId: Id, at: number, events: SimEvent[]): void {
    const a = this.agents.get(vmId);
    if (!a) return;
    const wasTimedOut = a.timedOut;
    a.alive = true;
    a.vmMissing = false;
    a.lastHeartbeatAt = at;
    a.timedOut = false;
    delete a.lastCriticalAlertAt;
    delete a.problemId;

    if (wasTimedOut) {
      this.cb.onResolveAlert(`hm-timeout-${a.vmId}`, at, events);
    }

    const remainingTimedOut = this.getUnhealthyAgents();
    if (remainingTimedOut.length === 0) {
      this.cb.onResolveAlert("hm-deployment-timeout", at, events);
      this.cb.onResolveAlert("hm-scan-unresponsive", at, events);
      if (this.inMeltdown) {
        this.inMeltdown = false;
        this.cb.onResolveAlert("hm-meltdown", at, events);
        this.cb.onMeltdownCleared?.(at, events);
      }
      this.blockedByDeadHost = false;
      if (this.resurrectorEnabled && !this.deploymentLocked) {
        this.lastDetail = `Watching ${this.agents.size} VMs in ${this.deploymentName}`;
      }
    }
  }

  /** Registers newly added VMs (e.g. Resource Config scaling in Scenario 3). */
  registerNewVm(node: NodeState, index: number, at: number): void {
    if (this.agents.has(node.id)) return;
    this.agents.set(node.id, {
      vmId: node.id,
      groupId: node.groupId,
      index,
      agentLabel: `${node.groupId}/<uuid> (${index})`,
      vmCidLabel: "vm-<uuid>",
      alive: true,
      vmMissing: false,
      lastHeartbeatAt: at,
      timedOut: false,
    });
  }

  /** Lists current cloud-check problems (`unresponsive_agent` or `missing_vm`). */
  scanProblems(): { problemId: number; type: BoshProblemType; agent: BoshAgentTracker; vm: NodeState }[] {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    const problems: { problemId: number; type: BoshProblemType; agent: BoshAgentTracker; vm: NodeState }[] = [];
    for (const a of this.agents.values()) {
      if (a.alive) continue;
      const vm = nodeById.get(a.vmId);
      if (!vm) continue;
      if (a.problemId === undefined) {
        a.problemId = this.nextProblemId++;
      }
      problems.push({
        problemId: a.problemId,
        type: a.vmMissing ? "missing_vm" : "unresponsive_agent",
        agent: a,
        vm,
      });
    }
    return problems;
  }

  /**
   * Starts a manual `bosh cck` -> `4: Recreate VM and wait for processes to start`
   * (`apply resolutions`) task for all currently unhealthy VMs.
   */
  startManualCckRecreate(at: number, events: SimEvent[]): BoshTaskRecord | undefined {
    const problems = this.scanProblems();
    if (problems.length === 0) return undefined;

    const scanTask = this.recordExternalTask({
      state: "done",
      startedAt: at,
      finishedAt: at,
      user: "admin",
      deployment: this.deploymentName,
      description: "scan cloud",
      result: `${problems.length} problems`,
    });
    void scanTask;

    const applyTask = this.recordExternalTask({
      state: "processing",
      startedAt: at,
      user: "admin",
      deployment: this.deploymentName,
      description: "apply resolutions",
      result: "-",
    });

    this.activeRepair = {
      task: applyTask,
      vmIds: problems.map((p) => p.vm.id),
      phase: "recreating",
      phaseElapsed: 0,
      triggeredBy: "cck",
    };

    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    for (const p of problems) {
      const vm = nodeById.get(p.vm.id);
      if (vm) {
        this.beginVmRecreate(applyTask, p.agent, vm, at, events);
      }
    }
    this.lastDetail = `apply resolutions: recreating ${problems.length} VM(s)`;
    return applyTask;
  }

  step(dt: number, at: number, events: SimEvent[]): void {
    // 1. Healthy agents send heartbeats every 30 s.
    for (const a of this.agents.values()) {
      if (a.alive && at - a.lastHeartbeatAt >= this.timings.agentHeartbeatIntervalSeconds - 1e-6) {
        a.lastHeartbeatAt = at;
      }
    }

    // 2. Step any in-progress `scan and fix` or `bosh cck` repair job.
    if (this.activeRepair) {
      this.stepActiveRepair(dt, at, events);
    }

    // 3. HM analyze pass every 60 s.
    while (at >= this.nextAnalyzeAt - 1e-6) {
      const passAt = this.nextAnalyzeAt;
      this.runHmAnalyzePass(passAt, events);
      this.nextAnalyzeAt += this.timings.hmAnalyzeIntervalSeconds;
    }
  }

  private runHmAnalyzePass(at: number, events: SimEvent[]): void {
    // Locked deployment: HM skips analyzing agents (facts §3).
    if (this.deploymentLocked) {
      if (!this.lockedSkipLogged) {
        this.lockedSkipLogged = true;
        this.lastDetail =
          "Unable to get deployment lock, maybe a deployment is in progress. Try again later.";
        this.cb.onDeploymentLockedSkip?.(at, events);
      }
      return;
    }

    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    const newlyTimedOut: BoshAgentTracker[] = [];

    for (const a of this.agents.values()) {
      if (a.alive) continue;
      // HM flags an agent when it has heard nothing for strictly more than agent_timeout (60 s).
      if (at - a.lastHeartbeatAt > this.timings.hmAgentTimeoutSeconds + 1e-6) {
        const firstTimeout = !a.timedOut;
        a.timedOut = true;
        a.lastCriticalAlertAt = at;
        if (firstTimeout) {
          newlyTimedOut.push(a);
          const vm = nodeById.get(a.vmId);
          if (vm) {
            this.cb.onAgentTimedOut?.(a, vm, at, events);
          }
        }
      }
    }

    const allTimedOut = this.getUnhealthyAgents();
    if (allTimedOut.length === 0) return;

    if (newlyTimedOut.length > 0) {
      // Per-agent alert (verbatim title: `<agent-id> has timed out`, severity 2)
      for (const a of newlyTimedOut) {
        this.cb.onAlert(
          {
            id: `hm-timeout-${a.vmId}`,
            // BOSH titles it with the agent's ID ("#{agent.id} has timed out"); the alert's nodeId
            // ties it to the VM so the UI can still say which instance it is.
            name: "<agent-id> has timed out",
            severity: "critical",
            message: `[ALERT] Alert @ ${formatRubyUtc(at)}, severity 2: <agent-id> has timed out  # ${a.agentLabel}`,
            firedAtSimSeconds: at,
            nodeId: a.vmId,
          },
          events,
        );
      }

      // Grouped per-deployment alert (verbatim title: `<deployment> has instances with timed out agents`)
      this.cb.onAlert(
        {
          id: "hm-deployment-timeout",
          name: `${this.deploymentName} has instances with timed out agents`,
          severity: "critical",
          message: `[ALERT] Alert @ ${formatRubyUtc(at)}, severity 2: ${this.deploymentName} has instances with timed out agents`,
          firedAtSimSeconds: at,
        },
        events,
      );
    }

    // Count critical alerts in the last 600 s window for meltdown evaluation (facts §3).
    const recentCritical = [...this.agents.values()].filter(
      (a) =>
        a.lastCriticalAlertAt !== undefined &&
        at - a.lastCriticalAlertAt <= this.timings.meltdownWindowSeconds,
    );
    const total = this.agents.size;
    const pct = total > 0 ? Math.round((recentCritical.length / total) * 100) : 0;
    const meltdownTriggered =
      recentCritical.length >= this.timings.meltdownMinUnhealthyCount &&
      (recentCritical.length / Math.max(1, total)) * 100 >= this.timings.meltdownMinUnhealthyPercent;

    if (!this.resurrectorEnabled) {
      this.lastDetail = "Resurrector is paused";
      return;
    }

    if (meltdownTriggered) {
      const firstMeltdown = !this.inMeltdown;
      this.inMeltdown = true;
      const sampleInstances = recentCritical
        .slice(0, 3)
        .map((a) => `${a.groupId}/<uuid>`)
        .join(", ");
      const listStr = recentCritical.length > 3 ? `${sampleInstances}, ...` : sampleInstances;
      const summary = `Skipping resurrection for instances: ${listStr}; deployment: '${this.deploymentName}'; ${recentCritical.length} of ${total} agents are unhealthy (${pct}%)`;
      this.lastDetail = summary;

      if (firstMeltdown) {
        this.cb.onAlert(
          {
            id: "hm-meltdown",
            name: "We are in meltdown",
            severity: "critical",
            message: `[ALERT] Alert @ ${formatRubyUtc(at)}, severity 1: ${summary}`,
            firedAtSimSeconds: at,
          },
          events,
        );
        this.cb.onMeltdownEntered?.(recentCritical, total, pct, at, events);
      }
      return;
    }

    // Not in meltdown, Resurrector enabled, not locked: start `scan and fix` if not already running or blocked.
    if (this.activeRepair || this.blockedByDeadHost) return;

    const listStr = allTimedOut.map((a) => `${a.groupId}/<uuid>`).join(", ");
    const summary = `Notifying Director to scan instances: ${listStr}; deployment: '${this.deploymentName}'; ${allTimedOut.length} of ${total} agents are unhealthy (${pct}%)`;
    this.lastDetail = summary;

    this.cb.onAlert(
      {
        id: "hm-scan-unresponsive",
        name: "Scan unresponsive VMs",
        severity: "warning",
        message: `[ALERT] Alert @ ${formatRubyUtc(at)}, severity 4: ${summary}`,
        firedAtSimSeconds: at,
      },
      events,
    );

    const task = this.recordExternalTask({
      state: "processing",
      startedAt: at,
      user: "<hm-user>", // the HM's Director account; its name in Ops Manager is unconfirmed
      deployment: this.deploymentName,
      description: "scan and fix",
      result: "-",
      hiddenWithoutAll: true,
    });

    for (const a of allTimedOut) {
      if (a.problemId === undefined) {
        a.problemId = this.nextProblemId++;
      }
    }

    this.activeRepair = {
      task,
      vmIds: allTimedOut.map((a) => a.vmId),
      phase: "scanning",
      phaseElapsed: 0,
      triggeredBy: "resurrector",
    };

    this.cb.onScanAndFixStarted?.(task, allTimedOut, total, pct, at, events);
  }

  private stepActiveRepair(dt: number, at: number, events: SimEvent[]): void {
    const job = this.activeRepair;
    if (!job) return;
    job.phaseElapsed += dt;

    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    if (job.phase === "scanning") {
      if (job.phaseElapsed >= this.timings.scanCheckDurationSeconds - 1e-6) {
        job.phase = "recreating";
        job.phaseElapsed = 0;

        let unresponsive = 0;
        let missing = 0;
        for (const id of job.vmIds) {
          const a = this.agents.get(id);
          if (a?.vmMissing) missing++;
          else unresponsive++;
        }
        const ok = Math.max(0, this.agents.size - unresponsive - missing);
        this.cb.onScanAndFixPhaseCheckDone?.(job.task, ok, unresponsive, missing, at, events);

        // Begin recreating each broken VM.
        for (const id of job.vmIds) {
          const a = this.agents.get(id);
          const vm = nodeById.get(id);
          if (a && vm) {
            this.beginVmRecreate(job.task, a, vm, at, events);
          }
        }
      }
      return;
    }

    // Phase: "recreating"
    // Check if any target VM sits on a dead ESXi host that has NOT been removed from inventory.
    const deadHostVm = job.vmIds
      .map((id) => nodeById.get(id))
      .find((vm) => vm?.hostServerId && this.cb.isHostDead?.(vm.hostServerId));

    if (deadHostVm && job.phaseElapsed >= 15 - 1e-6) {
      // Fails because vCenter cannot delete a VM whose ESXi host is unavailable (facts §5).
      const a = this.agents.get(deadHostVm.id);
      const problemId = a?.problemId ?? 57;
      job.task.state = "error";
      job.task.finishedAt = at;
      job.task.result = `Error resolving problem '${problemId}': <vsphere-cpi-error>`;
      this.activeRepair = undefined;
      this.blockedByDeadHost = true;
      this.lastDetail = `Error resolving problem '${problemId}': <vsphere-cpi-error>`;
      for (const id of job.vmIds) {
        const vm = nodeById.get(id);
        if (vm) {
          vm.lifecycle = "failed";
          vm.power = "faulted";
          vm.healthLed = "red";
          vm.progress = undefined;
          vm.activity = "unresponsive agent";
        }
      }
      if (a) {
        this.cb.onVmRecreateFailedDeadHost?.(job.task, a, deadHostVm, at, events);
      }
      return;
    }

    const totalRecreate = this.timings.vmRecreateSeconds;
    const progress = Math.max(0, Math.min(1, job.phaseElapsed / Math.max(1, totalRecreate)));
    for (const id of job.vmIds) {
      const vm = nodeById.get(id);
      if (!vm) continue;
      if (progress < 0.85) {
        if (vm.lifecycle !== "recreating") {
          const prev = vm.lifecycle;
          vm.lifecycle = "recreating";
          vm.power = "off";
          vm.healthLed = "amber";
          vm.activity = "recreating VM";
          events.push({ type: "node-lifecycle", at, nodeId: vm.id, from: prev, to: "recreating" });
        }
        vm.progress = progress / 0.85;
      } else if (vm.lifecycle !== "starting") {
        const prev = vm.lifecycle;
        vm.lifecycle = "starting";
        vm.power = "on";
        vm.healthLed = "amber";
        vm.progress = undefined;
        vm.activity = "starting jobs";
        events.push({ type: "node-lifecycle", at, nodeId: vm.id, from: prev, to: "starting" });
      }
    }

    if (job.phaseElapsed >= totalRecreate - 1e-6) {
      const count = job.vmIds.length;
      for (const id of job.vmIds) {
        const vm = nodeById.get(id);
        const a = this.agents.get(id);
        if (!vm || !a) continue;

        // If host was removed from inventory, re-home VM onto a healthy sibling host in the same AZ.
        if (vm.zone && vm.hostServerId) {
          const replacementHost = this.cb.pickHealthyHostInZone?.(vm.zone, vm.hostServerId);
          if (replacementHost) {
            vm.hostServerId = replacementHost;
          }
        }

        const prev = vm.lifecycle;
        vm.lifecycle = "ready";
        vm.schedulable = vm.role !== "control-plane";
        vm.power = "on";
        vm.healthLed = "green";
        vm.progress = undefined;
        delete vm.activity;
        events.push({ type: "node-lifecycle", at, nodeId: vm.id, from: prev, to: "ready" });

        this.restoreAgent(vm.id, at, events);
        this.cb.onVmRecreateSucceeded?.(job.task, a, vm, at, events);
      }

      job.task.state = "done";
      job.task.finishedAt = at;
      job.task.result =
        job.triggeredBy === "resurrector" ? "scan and fix complete" : `${count} resolved`;
      this.activeRepair = undefined;
      this.cb.onScanAndFixComplete?.(job.task, at, events);
    }
  }

  private beginVmRecreate(
    task: BoshTaskRecord,
    agent: BoshAgentTracker,
    vm: NodeState,
    at: number,
    events: SimEvent[],
  ): void {
    const prev = vm.lifecycle;
    vm.lifecycle = "recreating";
    vm.schedulable = false;
    vm.power = "off";
    vm.healthLed = "amber";
    vm.progress = 0;
    vm.activity = "recreating VM";
    events.push({ type: "node-lifecycle", at, nodeId: vm.id, from: prev, to: "recreating" });
    this.cb.onVmRecreateStarted?.(task, agent, vm, at, events);
  }

  getSelfHealingState(): SelfHealingState {
    const total = this.agents.size;
    const unhealthy = this.getUnhealthyAgents().length;

    let state: SelfHealingState["state"];
    if (!this.resurrectorEnabled) {
      state = "disabled";
    } else if (this.inMeltdown) {
      state = "meltdown";
    } else if (this.deploymentLocked || this.blockedByDeadHost) {
      state = "blocked";
    } else if (this.activeRepair) {
      state = this.activeRepair.phase === "scanning" ? "scanning" : "repairing";
    } else {
      state = "idle";
    }

    return {
      name: "BOSH Resurrector",
      enabled: this.resurrectorEnabled,
      state,
      unhealthy,
      total,
      detail: this.lastDetail,
    };
  }
}
