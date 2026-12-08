import {
  type CoreCluster,
  type InternalPod,
  markNodeDegraded,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
  SeededRng,
  selectBestNode,
  setNodeLifecycleState,
} from "../../core";
import type { AlertState, Id, LogLine, MachineRole, NodeState, SimEvent, UpdateGroupState } from "../../core/contracts";

export interface BoshDeployTimings {
  preStopSeconds: number;
  jobDrainDefaultSeconds: number;
  gorouterDrainWaitSeconds: number;
  gorouterDrainActiveSeconds: number;
  gorouterPreloadWaitSeconds: number;
  jobStopSeconds: number;
  vmRecreateSeconds: number;
  watchLowSeconds: number;
  watchHighSeconds: number;
  jobStartReadyOffsetSeconds: number;
  diegoEvacTimeoutSeconds: number;
  agentPingTimeoutSeconds: number;
  instanceStartSeconds: number;
}

export interface BoshDeployGroupSpec {
  id: Id;
  name: string;
  order: number;
  canaries: number;
  maxInFlight: number | string;
  serial: boolean;
  targetVersion: string;
}

export interface BoshDeployCallbacks {
  onLog(at: number, text: string, level?: LogLine["level"]): void;
  onAlert(alert: AlertState, events: SimEvent[]): void;
  onResolveAlert(alertId: Id, at: number, events: SimEvent[]): void;
  onGroupActivated?(group: BoshGroupRuntimeState, az: string, isCanary: boolean, vm: NodeState, at: number, events: SimEvent[]): void;
  onGroupZoneRolling?(group: BoshGroupRuntimeState, az: string, maxInFlight: number, maxInFlightRule: string, at: number, events: SimEvent[]): void;
  onVmDrainStarted?(group: BoshGroupRuntimeState, vm: NodeState, at: number, events: SimEvent[]): void;
  onInsufficientCapacity?(vm: NodeState, pendingCount: number, at: number, events: SimEvent[]): void;
  onEvacuationTimeout?(vm: NodeState, stoppedWorkloadIds: Id[], at: number, events: SimEvent[]): void;
  onCanaryOrWatchFailed?(vm: NodeState, failedJob: string, at: number, events: SimEvent[]): void;
  onRecreateAgentTimeout?(vm: NodeState, vmCid: string, agentId: string, at: number, events: SimEvent[]): void;
}

export interface BoshGroupRuntimeState {
  id: Id;
  name: string;
  order: number;
  canaries: number;
  maxInFlightRule: number | string;
  effectiveMaxInFlight: number;
  serial: boolean;
  targetVersion: string;
  phase: "waiting" | "canaries" | "rolling" | "done" | "failed";
  currentZone?: string;
  azList: string[];
  canaryVmIds: Id[];
  canariesDone: boolean;
  azIndex: number;
  rollingAnnouncedZones: Set<string>;
}

type VmStep = "idle" | "pre-stop" | "drain" | "stopping" | "recreating" | "starting" | "done" | "failed";

interface VmDeployTracker {
  vmId: Id;
  groupId: Id;
  index: number;
  uuid: string;
  vmCid: string;
  agentId: string;
  isCanary: boolean;
  targetVersion: string;
  step: VmStep;
  stepElapsed: number;
  postStopLogged: boolean;
  packagesLogged: boolean;
  configureLogged: boolean;
  preStartLogged: boolean;
  startingJobsLogged: boolean;
  postStartLogged: boolean;
  gorouterDrainLogged: boolean;
  watchElapsed: number;
  postStartElapsed: number;
}

interface EvacuationPair {
  evacuatingPodId: Id;
  replacementPodId: Id;
  drainingCellId: Id;
  workloadId: Id;
}

const WORKER_ROLES: ReadonlySet<MachineRole> = new Set(["worker"]);

/**
 * Computes BOSH `max_in_flight` for a single availability zone.
 * Percentages apply per AZ and are never less than 1.
 */
export function computeMaxInFlightForAz(rule: number | string, azInstanceCount: number): number {
  const safeCount = Math.max(0, azInstanceCount);
  if (typeof rule === "number") {
    return Math.max(1, Math.floor(rule));
  }
  const trimmed = rule.trim();
  if (trimmed.endsWith("%")) {
    const pct = Number.parseFloat(trimmed.slice(0, -1));
    if (!Number.isFinite(pct) || pct <= 0) return 1;
    return Math.max(1, Math.floor((safeCount * pct) / 100));
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Math.max(1, Number.isFinite(parsed) ? parsed : 1);
}

function shortUuid(rng: SeededRng): string {
  const hex = (len: number) =>
    Array.from({ length: len }, () => rng.int(0, 15).toString(16)).join("");
  return `${hex(8)}-${hex(4)}-${hex(4)}`;
}

/**
 * Reusable BOSH deployment engine:
 * - Instance groups in manifest order (`serial: true` sequential, consecutive `serial: false` parallel)
 * - Canaries first and strictly in the group's first AZ
 * - Strict AZ-by-AZ rollout (bootstrap AZ, then remaining AZs alphabetically)
 * - Per-AZ `max_in_flight` (integers or percentages per AZ, minimum 1)
 * - Per-VM BOSH task steps (`pre-stop -> drain -> stopping -> recreating -> starting -> ready`)
 * - Diego cell evacuation (`evacuating` + `UNCLAIMED` replacement, 600 s timeout)
 * - First failure halts new work, finishes in-flight VMs, leaves mixed state
 */
export class BoshDeployEngine {
  private readonly cluster: CoreCluster;
  private readonly timings: BoshDeployTimings;
  private readonly recreateVms: boolean;
  private readonly toStemcell: string;
  private readonly rng: SeededRng;
  private readonly cb: BoshDeployCallbacks;

  private readonly groups: BoshGroupRuntimeState[] = [];
  private readonly vmTrackers = new Map<Id, VmDeployTracker>();
  private readonly evacuationPairs: EvacuationPair[] = [];
  private readonly failWatchVmIds = new Set<Id>();
  private readonly failRecreateVmIds = new Set<Id>();
  private readonly slowAppStartByWorkloadId = new Map<Id, number>();

  private podReplaceSeq = 0;
  private taskId = 42;
  private status: "idle" | "running" | "succeeded" | "failed" = "idle";
  private aborting = false;
  private preparingLogged = false;
  private insufficientCapAlerted = false;

  constructor(params: {
    cluster: CoreCluster;
    groups: readonly BoshDeployGroupSpec[];
    timings: BoshDeployTimings;
    recreateVms: boolean;
    toStemcell: string;
    rng: SeededRng;
    callbacks: BoshDeployCallbacks;
    failWatchVmIds?: readonly Id[];
    failRecreateVmIds?: readonly Id[];
    slowAppStartByWorkloadId?: Readonly<Record<Id, number>>;
    startingTaskId?: number;
  }) {
    this.cluster = params.cluster;
    this.timings = params.timings;
    this.recreateVms = params.recreateVms;
    this.toStemcell = params.toStemcell;
    this.rng = params.rng;
    this.cb = params.callbacks;
    if (params.startingTaskId !== undefined) {
      this.taskId = params.startingTaskId;
    }

    for (const id of params.failWatchVmIds ?? []) {
      this.failWatchVmIds.add(id);
    }
    for (const id of params.failRecreateVmIds ?? []) {
      this.failRecreateVmIds.add(id);
    }
    for (const [wlId, sec] of Object.entries(params.slowAppStartByWorkloadId ?? {})) {
      this.slowAppStartByWorkloadId.set(wlId, sec);
    }

    this.initGroupsAndTrackers(params.groups);
  }

  private initGroupsAndTrackers(groupSpecs: readonly BoshDeployGroupSpec[]): void {
    const sorted = [...groupSpecs].sort((a, b) => a.order - b.order);
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    for (const spec of sorted) {
      const coreGroup = this.cluster.groups.find((g) => g.id === spec.id);
      const vmIds = coreGroup ? [...coreGroup.nodeIds] : [];
      const azList = this.computeAzOrder(vmIds, nodeById);
      const firstAz = azList[0];
      const firstAzVms = firstAz
        ? vmIds.filter((id) => (nodeById.get(id)?.zone ?? "z1") === firstAz)
        : [];
      const canaryCount = Math.max(0, Math.min(spec.canaries, firstAzVms.length));
      const canaryVmIds = firstAzVms.slice(0, canaryCount);
      const effectiveMaxInFlight = computeMaxInFlightForAz(
        spec.maxInFlight,
        Math.max(1, firstAzVms.length),
      );

      if (coreGroup) {
        coreGroup.maxUnavailable = effectiveMaxInFlight;
        this.cluster.groupTargetVersions.set(spec.id, spec.targetVersion);
      }

      const runtimeGroup: BoshGroupRuntimeState = {
        id: spec.id,
        name: spec.name,
        order: spec.order,
        canaries: canaryCount,
        maxInFlightRule: spec.maxInFlight,
        effectiveMaxInFlight,
        serial: spec.serial,
        targetVersion: spec.targetVersion,
        phase: "waiting",
        azList,
        canaryVmIds,
        canariesDone: canaryVmIds.length === 0,
        azIndex: 0,
        rollingAnnouncedZones: new Set(),
      };
      this.groups.push(runtimeGroup);

      vmIds.forEach((vmId, idx) => {
        this.vmTrackers.set(vmId, {
          vmId,
          groupId: spec.id,
          index: idx,
          uuid: shortUuid(this.rng),
          vmCid: `vm-${shortUuid(this.rng).slice(0, 8)}`,
          agentId: `agent-${shortUuid(this.rng).slice(0, 8)}`,
          isCanary: canaryVmIds.includes(vmId),
          targetVersion: spec.targetVersion,
          step: "idle",
          stepElapsed: 0,
          postStopLogged: false,
          packagesLogged: false,
          configureLogged: false,
          preStartLogged: false,
          startingJobsLogged: false,
          postStartLogged: false,
          gorouterDrainLogged: false,
          watchElapsed: 0,
          postStartElapsed: 0,
        });
      });
    }
  }

  private computeAzOrder(vmIds: readonly Id[], nodeById: ReadonlyMap<Id, NodeState>): string[] {
    const zones: string[] = [];
    for (const id of vmIds) {
      const z = nodeById.get(id)?.zone ?? "z1";
      if (!zones.includes(z)) zones.push(z);
    }
    if (zones.length <= 1) return zones;
    const bootstrapZone = zones[0]!;
    const rest = zones.slice(1).sort((a, b) => a.localeCompare(b));
    return [bootstrapZone, ...rest];
  }

  getState(): "idle" | "running" | "succeeded" | "failed" {
    return this.status;
  }

  getCurrentTaskId(): number {
    return this.taskId;
  }

  getGroupRuntime(groupId: Id): BoshGroupRuntimeState | undefined {
    return this.groups.find((g) => g.id === groupId);
  }

  getGroupStates(): UpdateGroupState[] {
    const base = new Map(
      this.groups.map((g) => [g.id, g]),
    );
    return this.groups.map((rt) => {
      const coreGroup = this.cluster.groups.find((g) => g.id === rt.id);
      const nodeIds = coreGroup ? [...coreGroup.nodeIds] : [];
      const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
      let updatedCount = 0;
      let updatingCount = 0;
      let degradedCount = 0;

      for (const nodeId of nodeIds) {
        const node = nodeById.get(nodeId);
        if (!node) continue;
        if (node.version === rt.targetVersion && node.lifecycle === "ready") {
          updatedCount++;
        }
        if (node.lifecycle !== "ready" && node.lifecycle !== "failed") {
          updatingCount++;
        }
        if (node.lifecycle === "failed" || this.cluster.degradedNodeIds.has(node.id)) {
          degradedCount++;
        }
      }

      const groupMeta = base.get(rt.id)!;
      const state: UpdateGroupState = {
        id: rt.id,
        name: rt.name,
        nodeIds,
        paused: coreGroup?.paused ?? false,
        maxUnavailable: groupMeta.effectiveMaxInFlight,
        updatedCount,
        updatingCount,
        degradedCount,
        order: rt.order,
        canaries: rt.canaries,
        serial: rt.serial,
        phase: rt.phase,
      };
      if (rt.currentZone) {
        state.currentZone = rt.currentZone;
      }
      return state;
    });
  }

  /** Updates a group's `max_in_flight` rule before or between deploys. */
  setGroupMaxInFlight(groupId: Id, rule: number | string): void {
    const rt = this.groups.find((g) => g.id === groupId);
    if (!rt) return;
    rt.maxInFlightRule = rule;
    const coreGroup = this.cluster.groups.find((g) => g.id === groupId);
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    const currentAz = rt.currentZone ?? rt.azList[0];
    const azCount = currentAz
      ? (coreGroup?.nodeIds ?? []).filter((id) => (nodeById.get(id)?.zone ?? "z1") === currentAz).length
      : (coreGroup?.nodeIds.length ?? 1);
    rt.effectiveMaxInFlight = computeMaxInFlightForAz(rule, Math.max(1, azCount));
    if (coreGroup) {
      coreGroup.maxUnavailable = rt.effectiveMaxInFlight;
    }
  }

  /** Registers newly added Diego cells so an active or resumed deploy updates them too. */
  registerNewVm(vmId: Id, groupId: Id): void {
    const coreGroup = this.cluster.groups.find((g) => g.id === groupId);
    const rt = this.groups.find((g) => g.id === groupId);
    if (!coreGroup || !rt) return;
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    rt.azList = this.computeAzOrder(coreGroup.nodeIds, nodeById);

    const idx = coreGroup.nodeIds.indexOf(vmId);
    if (!this.vmTrackers.has(vmId)) {
      this.vmTrackers.set(vmId, {
        vmId,
        groupId,
        index: idx >= 0 ? idx : coreGroup.nodeIds.length - 1,
        uuid: shortUuid(this.rng),
        vmCid: `vm-${shortUuid(this.rng).slice(0, 8)}`,
        agentId: `agent-${shortUuid(this.rng).slice(0, 8)}`,
        isCanary: false,
        targetVersion: rt.targetVersion,
        step: "idle",
        stepElapsed: 0,
        postStopLogged: false,
        packagesLogged: false,
        configureLogged: false,
        preStartLogged: false,
        startingJobsLogged: false,
        postStartLogged: false,
        gorouterDrainLogged: false,
        watchElapsed: 0,
        postStartElapsed: 0,
      });
    }
  }

  clearWatchFailure(vmId: Id): void {
    this.failWatchVmIds.delete(vmId);
  }

  clearRecreateFailure(vmId: Id): void {
    this.failRecreateVmIds.delete(vmId);
  }

  setSlowAppStart(workloadId: Id, seconds: number | undefined): void {
    if (seconds === undefined) {
      this.slowAppStartByWorkloadId.delete(workloadId);
    } else {
      this.slowAppStartByWorkloadId.set(workloadId, seconds);
    }
  }

  start(at: number, events: SimEvent[]): void {
    this.status = "running";
    this.aborting = false;
    if (!this.preparingLogged) {
      this.preparingLogged = true;
      this.cb.onLog(at, `Task ${this.taskId} | Preparing deployment: Preparing deployment`);
    }
    this.scheduleNextWork(at, events);
  }

  /**
   * Resumes a failed deploy on the next Apply Changes after the admin remediated
   * the failing VM (`diego_cell/0` canary or `bosh cck` recreated VM).
   * Already-updated VMs keep their new version and are skipped.
   */
  resume(at: number, events: SimEvent[]): void {
    this.taskId++;
    this.status = "running";
    this.aborting = false;

    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    for (const rt of this.groups) {
      const coreGroup = this.cluster.groups.find((g) => g.id === rt.id);
      const vmIds = coreGroup?.nodeIds ?? [];
      for (const vmId of vmIds) {
        const node = nodeById.get(vmId);
        const tracker = this.vmTrackers.get(vmId);
        if (!node || !tracker) continue;

        if (node.version === rt.targetVersion && node.lifecycle === "ready") {
          tracker.step = "done";
        } else {
          // Failed VM returns to ready on old version (or stays ready on target if recreated cleanly).
          if (node.lifecycle === "failed") {
            markNodeDegraded(this.cluster, node.id, false);
            setNodeLifecycleState(this.cluster, node, "ready");
          }
          tracker.step = "idle";
          tracker.stepElapsed = 0;
          tracker.postStopLogged = false;
          tracker.packagesLogged = false;
          tracker.configureLogged = false;
          tracker.preStartLogged = false;
          tracker.startingJobsLogged = false;
          tracker.postStartLogged = false;
          tracker.gorouterDrainLogged = false;
          tracker.watchElapsed = 0;
          tracker.postStartElapsed = 0;
        }
      }

      const allUpdated = vmIds.every((id) => {
        const n = nodeById.get(id);
        return n && n.version === rt.targetVersion && n.lifecycle === "ready";
      });
      if (allUpdated) {
        rt.phase = "done";
        rt.currentZone = undefined;
      } else {
        rt.phase = "waiting";
        rt.currentZone = undefined;
        rt.canariesDone =
          rt.canaryVmIds.length === 0 ||
          rt.canaryVmIds.every((id) => {
            const n = nodeById.get(id);
            return n && n.version === rt.targetVersion && n.lifecycle === "ready";
          });
        rt.azIndex = 0;
        rt.rollingAnnouncedZones.clear();
      }
      events.push({ type: "group-updated", at, groupId: rt.id });
    }

    this.cb.onLog(at, `Task ${this.taskId} | Preparing deployment: Resuming pending changes`);
    this.scheduleNextWork(at, events);
  }

  step(dt: number, at: number, events: SimEvent[]): void {
    if (this.status !== "running") return;

    // 1. Advance Diego replacement app instances & retry UNCLAIMED instances.
    this.stepDiegoInstances(dt, at, events);

    // 2. Step all in-flight VMs.
    for (const node of this.cluster.nodes) {
      const tracker = this.vmTrackers.get(node.id);
      if (!tracker) continue;
      this.stepVm(node, tracker, dt, at, events);
    }

    // 3. Reconcile group completions & check if deploy finished or errored.
    this.reconcileGroups(at, events);

    if (this.aborting) {
      const anyInFlight = this.hasAnyInFlightVm();
      if (!anyInFlight) {
        this.status = "failed";
        // Not a real BOSH line (the facts file only says the deploy stops and updated instances stay
        // on the new version), so it's shown as a marked comment.
        this.cb.onLog(at, `# Task ${this.taskId} stopped; instances already updated stay on the new version (mixed state)`, "error");
      }
      return;
    }

    if (this.groups.every((g) => g.phase === "done")) {
      this.status = "succeeded";
      return;
    }

    // 4. Schedule next eligible canaries or AZ-by-AZ instances.
    this.scheduleNextWork(at, events);
  }

  /** Also steps Diego app instances outside active deploy ticks (e.g. during post-failure remediation). */
  stepDiegoInstances(dt: number, at: number, events: SimEvent[]): void {
    const workloadById = new Map(this.cluster.workloads.map((w) => [w.id, w]));
    let changed = false;

    // Advance starting instances -> running, removing paired evacuating copy upon RUNNING.
    for (const pod of [...this.cluster.pods]) {
      if (pod.phase !== "starting") continue;
      pod.remainingSeconds -= dt;
      if (pod.remainingSeconds <= 1e-6) {
        pod.phase = "running";
        pod.remainingSeconds = 0;
        changed = true;

        for (let i = this.evacuationPairs.length - 1; i >= 0; i--) {
          const pair = this.evacuationPairs[i]!;
          if (pair.replacementPodId === pod.id) {
            const oldIdx = this.cluster.pods.findIndex((p) => p.id === pair.evacuatingPodId);
            if (oldIdx >= 0) {
              this.cluster.pods.splice(oldIdx, 1);
            }
            this.evacuationPairs.splice(i, 1);
          }
        }
      }
    }

    // Retry UNCLAIMED (pending) app instances via Diego auctioneer.
    for (const pod of this.cluster.pods) {
      if (pod.phase !== "pending") continue;
      const wl = workloadById.get(pod.workloadId);
      if (!wl) continue;
      const target = selectBestNode(wl, this.cluster, this.rng, { allowedRoles: WORKER_ROLES });
      if (target) {
        const startSeconds = this.slowAppStartByWorkloadId.get(wl.id) ?? this.timings.instanceStartSeconds;
        pod.nodeId = target.id;
        pod.phase = "starting";
        pod.remainingSeconds = startSeconds;
        delete pod.reason;
        changed = true;
        recomputeNodeAllocations(this.cluster);
        events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: target.id });
      }
    }

    if (changed || this.cluster.pods.some((p) => p.phase === "pending" || p.phase === "starting")) {
      recomputeNodeAllocations(this.cluster);
      recomputeWorkloadAvailability(this.cluster);
    }

    if (this.insufficientCapAlerted && !this.cluster.pods.some((p) => p.phase === "pending")) {
      this.insufficientCapAlerted = false;
      this.cb.onResolveAlert("diego-lrps-unclaimed", at, events);
    }
  }

  private hasAnyInFlightVm(): boolean {
    for (const t of this.vmTrackers.values()) {
      if (
        t.step === "pre-stop" ||
        t.step === "drain" ||
        t.step === "stopping" ||
        t.step === "recreating" ||
        t.step === "starting"
      ) {
        return true;
      }
    }
    return false;
  }

  private reconcileGroups(at: number, events: SimEvent[]): void {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    for (const rt of this.groups) {
      if (rt.phase === "done" || rt.phase === "failed") continue;
      const coreGroup = this.cluster.groups.find((g) => g.id === rt.id);
      if (!coreGroup) continue;

      if (!rt.canariesDone && rt.canaryVmIds.length > 0) {
        const allCanariesDone = rt.canaryVmIds.every((id) => {
          const n = nodeById.get(id);
          return n && n.version === rt.targetVersion && n.lifecycle === "ready";
        });
        if (allCanariesDone) {
          rt.canariesDone = true;
        }
      }

      const allDone = coreGroup.nodeIds.every((id) => {
        const n = nodeById.get(id);
        return n && n.version === rt.targetVersion && n.lifecycle === "ready";
      });
      if (allDone && coreGroup.nodeIds.length > 0) {
        rt.phase = "done";
        rt.currentZone = undefined;
        events.push({ type: "group-updated", at, groupId: rt.id });
      }
    }
  }

  private scheduleNextWork(at: number, events: SimEvent[]): void {
    if (this.aborting) return;

    // Identify active groups: first non-done group, plus any consecutive serial: false groups.
    const activeGroups: BoshGroupRuntimeState[] = [];
    for (const rt of this.groups) {
      if (rt.phase === "done") continue;
      if (rt.phase === "failed") return;
      activeGroups.push(rt);
      if (rt.serial) break;
    }

    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    for (const rt of activeGroups) {
      const coreGroup = this.cluster.groups.find((g) => g.id === rt.id);
      if (!coreGroup || coreGroup.paused || coreGroup.nodeIds.length === 0) continue;

      // Step A: Canaries first, strictly in first AZ.
      if (!rt.canariesDone) {
        const firstAz = rt.azList[0] ?? "z1";
        rt.phase = "canaries";
        rt.currentZone = firstAz;

        for (const vmId of rt.canaryVmIds) {
          const node = nodeById.get(vmId);
          const tracker = this.vmTrackers.get(vmId);
          if (!node || !tracker) continue;
          if (tracker.step === "idle" && node.version !== rt.targetVersion && node.lifecycle === "ready") {
            this.startVmUpdate(rt, node, tracker, true, firstAz, at, events);
          }
        }
        continue;
      }

      // Step B: AZ by AZ strictly; never advance AZ until all VMs in current AZ are updated.
      rt.phase = "rolling";
      while (rt.azIndex < rt.azList.length) {
        const az = rt.azList[rt.azIndex]!;
        const azVmIds = coreGroup.nodeIds.filter((id) => (nodeById.get(id)?.zone ?? "z1") === az);
        const allAzDone = azVmIds.every((id) => {
          const n = nodeById.get(id);
          return n && n.version === rt.targetVersion && n.lifecycle === "ready";
        });
        if (allAzDone) {
          rt.azIndex++;
          continue;
        }

        rt.currentZone = az;
        const maxInFlight = computeMaxInFlightForAz(rt.maxInFlightRule, azVmIds.length);
        rt.effectiveMaxInFlight = maxInFlight;
        coreGroup.maxUnavailable = maxInFlight;

        if (!rt.rollingAnnouncedZones.has(az)) {
          rt.rollingAnnouncedZones.add(az);
          this.cb.onGroupZoneRolling?.(rt, az, maxInFlight, String(rt.maxInFlightRule), at, events);
          events.push({ type: "group-updated", at, groupId: rt.id });
        }

        let inFlightInAz = 0;
        for (const id of azVmIds) {
          const n = nodeById.get(id);
          if (n && n.lifecycle !== "ready" && n.lifecycle !== "failed") {
            inFlightInAz++;
          }
        }

        for (const id of azVmIds) {
          if (inFlightInAz >= maxInFlight) break;
          const node = nodeById.get(id);
          const tracker = this.vmTrackers.get(id);
          if (!node || !tracker) continue;
          if (tracker.step === "idle" && node.version !== rt.targetVersion && node.lifecycle === "ready") {
            this.startVmUpdate(rt, node, tracker, false, az, at, events);
            inFlightInAz++;
          }
        }
        break;
      }
    }
  }

  private startVmUpdate(
    group: BoshGroupRuntimeState,
    node: NodeState,
    tracker: VmDeployTracker,
    isCanary: boolean,
    az: string,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.step = "pre-stop";
    tracker.stepElapsed = 0;
    tracker.postStopLogged = false;
    tracker.packagesLogged = false;
    tracker.configureLogged = false;
    tracker.preStartLogged = false;
    tracker.startingJobsLogged = false;
    tracker.postStartLogged = false;
    tracker.gorouterDrainLogged = false;
    tracker.watchElapsed = 0;
    tracker.postStartElapsed = 0;

    node.targetVersion = tracker.targetVersion;
    node.activity = "executing pre-stop";
    this.cluster.preferNoScheduleNodeIds.add(node.id);
    const prev = setNodeLifecycleState(this.cluster, node, "cordoned");
    events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "cordoned" });
    events.push({ type: "group-updated", at, groupId: node.groupId });

    const suffix = isCanary ? " (canary)" : "";
    this.cb.onLog(
      at,
      `Task ${this.taskId} | Updating instance ${group.id}: ${group.id}/${tracker.uuid} (${tracker.index})${suffix}`,
    );
    this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: executing pre-stop`);
    this.cb.onGroupActivated?.(group, az, isCanary, node, at, events);
  }

  private stepVm(
    node: NodeState,
    tracker: VmDeployTracker,
    dt: number,
    at: number,
    events: SimEvent[],
  ): void {
    if (tracker.step === "idle" || tracker.step === "done" || tracker.step === "failed") {
      return;
    }

    tracker.stepElapsed += dt;

    if (tracker.step === "pre-stop") {
      if (tracker.stepElapsed >= this.timings.preStopSeconds - 1e-6) {
        tracker.step = "drain";
        tracker.stepElapsed = 0;
        node.activity = "executing drain";
        const prev = setNodeLifecycleState(this.cluster, node, "draining");
        events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "draining" });
        events.push({ type: "group-updated", at, groupId: node.groupId });
        this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: executing drain`);

        const rt = this.groups.find((g) => g.id === tracker.groupId);
        if (rt) {
          this.cb.onVmDrainStarted?.(rt, node, at, events);
        }

        if (node.groupId === "diego_cell") {
          this.startDiegoCellEvacuation(node, at, events);
        } else if (node.groupId === "router" && !tracker.gorouterDrainLogged) {
          tracker.gorouterDrainLogged = true;
          this.cb.onLog(
            at,
            `${node.name}: /health -> 503; waiting ${this.timings.gorouterDrainWaitSeconds}s drain_wait for LB removal (drain_timeout: 900s)`,
          );
        }
      }
      return;
    }

    if (tracker.step === "drain") {
      if (node.groupId === "diego_cell") {
        const evacRemaining = this.cluster.pods.filter(
          (p) => p.nodeId === node.id && p.phase === "evacuating",
        );
        if (evacRemaining.length === 0) {
          this.enterStopping(node, tracker, at, events);
          return;
        }
        if (tracker.stepElapsed >= this.timings.diegoEvacTimeoutSeconds - 1e-6) {
          // 600 s evacuation timeout: stop remaining EVACUATING copies; Diego keeps trying replacements.
          const stoppedWorkloads: Id[] = [];
          for (const evacPod of evacRemaining) {
            stoppedWorkloads.push(evacPod.workloadId);
            const idx = this.cluster.pods.findIndex((p) => p.id === evacPod.id);
            if (idx >= 0) this.cluster.pods.splice(idx, 1);
            for (let i = this.evacuationPairs.length - 1; i >= 0; i--) {
              if (this.evacuationPairs[i]!.evacuatingPodId === evacPod.id) {
                this.evacuationPairs.splice(i, 1);
              }
            }
            events.push({ type: "pod-evicted", at, podId: evacPod.id, fromNodeId: node.id });
          }
          recomputeNodeAllocations(this.cluster);
          recomputeWorkloadAvailability(this.cluster);

          this.cb.onLog(
            at,
            `${node.name}: failed-to-evacuate-before-timeout (${this.timings.diegoEvacTimeoutSeconds}s); StrandedEvacuatingActualLRPs`,
            "warning",
          );
          this.cb.onEvacuationTimeout?.(node, stoppedWorkloads, at, events);
          this.enterStopping(node, tracker, at, events);
        }
        return;
      }

      const drainDuration =
        node.groupId === "router"
          ? this.timings.gorouterDrainWaitSeconds + this.timings.gorouterDrainActiveSeconds
          : this.timings.jobDrainDefaultSeconds;
      if (tracker.stepElapsed >= drainDuration - 1e-6) {
        this.enterStopping(node, tracker, at, events);
      }
      return;
    }

    if (tracker.step === "stopping") {
      const halfStop = this.timings.jobStopSeconds * 0.5;
      if (!tracker.postStopLogged && tracker.stepElapsed >= halfStop - 1e-6) {
        tracker.postStopLogged = true;
        node.activity = "executing post-stop";
        this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: executing post-stop`);
      }

      if (tracker.stepElapsed >= this.timings.jobStopSeconds - 1e-6) {
        if (this.recreateVms) {
          tracker.step = "recreating";
          tracker.stepElapsed = 0;
          node.activity = `recreating VM`;
          node.progress = 0;
          const prev = setNodeLifecycleState(this.cluster, node, "recreating");
          events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "recreating" });
          events.push({ type: "group-updated", at, groupId: node.groupId });
          this.cb.onLog(
            at,
            `Task ${this.taskId} | ${node.name}: deleting VM '${tracker.vmCid}' and recreating from stemcell ${this.toStemcell}`,
          );
        } else {
          this.enterStarting(node, tracker, at, events);
        }
      }
      return;
    }

    if (tracker.step === "recreating") {
      const willFailRecreate = this.failRecreateVmIds.has(node.id);
      const totalDuration = willFailRecreate
        ? this.timings.agentPingTimeoutSeconds
        : this.timings.vmRecreateSeconds;
      node.progress = Math.max(0, Math.min(1, tracker.stepElapsed / Math.max(1, totalDuration)));

      if (willFailRecreate && tracker.stepElapsed >= this.timings.agentPingTimeoutSeconds - 1e-6) {
        tracker.step = "failed";
        this.aborting = true;
        node.activity = "unresponsive agent";
        markNodeDegraded(this.cluster, node.id, true);
        const prev = setNodeLifecycleState(this.cluster, node, "failed");
        const rt = this.groups.find((g) => g.id === tracker.groupId);
        if (rt) rt.phase = "failed";

        events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "failed" });
        events.push({ type: "group-updated", at, groupId: node.groupId });

        this.cb.onLog(
          at,
          `Timed out pinging VM '${tracker.vmCid}' with agent '${tracker.agentId}' after ${this.timings.agentPingTimeoutSeconds} seconds`,
          "error",
        );
        this.cb.onLog(at, `Expected task '${this.taskId}' to succeed but state is 'error'`, "error");
        this.cb.onRecreateAgentTimeout?.(node, tracker.vmCid, tracker.agentId, at, events);
        return;
      }

      if (!willFailRecreate && tracker.stepElapsed >= this.timings.vmRecreateSeconds - 1e-6) {
        this.enterStarting(node, tracker, at, events);
      }
      return;
    }

    if (tracker.step === "starting") {
      if (!tracker.packagesLogged) {
        tracker.packagesLogged = true;
        node.activity = "installing packages";
        this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: installing packages`);
      }
      if (!tracker.configureLogged && tracker.stepElapsed >= 5 - 1e-6) {
        tracker.configureLogged = true;
        node.activity = "configuring jobs";
        this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: configuring jobs`);
      }
      if (!tracker.preStartLogged && tracker.stepElapsed >= 10 - 1e-6) {
        tracker.preStartLogged = true;
        node.activity = "executing pre-start";
        this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: executing pre-start`);
      }

      const prepDuration = 15;
      if (tracker.stepElapsed < prepDuration - 1e-6) {
        return;
      }

      if (!tracker.startingJobsLogged) {
        tracker.startingJobsLogged = true;
        node.activity = "starting jobs";
        this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: starting jobs`);
        if (node.groupId === "router") {
          this.cb.onLog(
            at,
            `${node.name}: health check returns 503 for ${this.timings.gorouterPreloadWaitSeconds}s while preloading routes`,
          );
        }
        return;
      }

      if (!tracker.postStartLogged) {
        tracker.watchElapsed += dt;
        const willFailWatch = this.failWatchVmIds.has(node.id);
        if (willFailWatch) {
          if (tracker.watchElapsed >= this.timings.watchHighSeconds - 1e-6) {
            tracker.step = "failed";
            this.aborting = true;
            const failedJob = node.groupId === "diego_cell" ? "rep" : node.groupId;
            node.activity = "failing";
            markNodeDegraded(this.cluster, node.id, true);
            const prev = setNodeLifecycleState(this.cluster, node, "failed");
            const rt = this.groups.find((g) => g.id === tracker.groupId);
            if (rt) rt.phase = "failed";

            events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "failed" });
            events.push({ type: "group-updated", at, groupId: node.groupId });

            this.cb.onLog(
              at,
              `Error: '${tracker.groupId}/${tracker.uuid} (${tracker.index})' is not running after update. Review logs for failed jobs: ${failedJob}`,
              "error",
            );
            this.cb.onLog(at, `Expected task '${this.taskId}' to succeed but state is 'error'`, "error");
            this.cb.onCanaryOrWatchFailed?.(node, failedJob, at, events);
          }
          return;
        }

        const extraRouterPreload =
          node.groupId === "router" ? this.timings.gorouterPreloadWaitSeconds : 0;
        const targetWatch =
          this.timings.watchLowSeconds + this.timings.jobStartReadyOffsetSeconds + extraRouterPreload;
        if (tracker.watchElapsed >= targetWatch - 1e-6) {
          tracker.postStartLogged = true;
          tracker.postStartElapsed = 0;
          node.activity = "executing post-start";
          this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: executing post-start`);
        }
        return;
      }

      tracker.postStartElapsed += dt;
      if (tracker.postStartElapsed >= 5 - 1e-6) {
        tracker.step = "done";
        node.version = tracker.targetVersion;
        node.targetVersion = undefined;
        this.cluster.preferNoScheduleNodeIds.delete(node.id);
        markNodeDegraded(this.cluster, node.id, false);
        const prev = setNodeLifecycleState(this.cluster, node, "ready");
        events.push({ type: "node-version", at, nodeId: node.id, version: node.version });
        events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "ready" });
        events.push({ type: "group-updated", at, groupId: node.groupId });

        // Newly ready cell can immediately host any UNCLAIMED pending app instances.
        this.stepDiegoInstances(0, at, events);
      }
    }
  }

  private enterStopping(
    node: NodeState,
    tracker: VmDeployTracker,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.step = "stopping";
    tracker.stepElapsed = 0;
    node.activity = "stopping jobs";
    const prev = setNodeLifecycleState(this.cluster, node, "stopping");
    events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "stopping" });
    events.push({ type: "group-updated", at, groupId: node.groupId });
    this.cb.onLog(at, `Task ${this.taskId} | ${node.name}: stopping jobs`);
  }

  private enterStarting(
    node: NodeState,
    tracker: VmDeployTracker,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.step = "starting";
    tracker.stepElapsed = 0;
    node.activity = "installing packages";
    const prev = setNodeLifecycleState(this.cluster, node, "starting");
    events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "starting" });
    events.push({ type: "group-updated", at, groupId: node.groupId });
  }

  private startDiegoCellEvacuation(cell: NodeState, at: number, events: SimEvent[]): void {
    const workloadById = new Map(this.cluster.workloads.map((w) => [w.id, w]));
    const podsOnCell = this.cluster.pods.filter(
      (p) => p.nodeId === cell.id && (p.phase === "running" || p.phase === "starting"),
    );

    if (podsOnCell.length === 0) return;

    this.cb.onLog(
      at,
      `${cell.name}: POST /evacuate -> cell Evacuating; evacuating ${podsOnCell.length} app instance(s)`,
    );

    let pendingOnAuction = 0;
    for (const oldPod of podsOnCell) {
      oldPod.phase = "evacuating";
      events.push({ type: "pod-evacuating", at, podId: oldPod.id, nodeId: cell.id });

      const wl = workloadById.get(oldPod.workloadId);
      if (!wl) continue;

      this.podReplaceSeq++;
      const repId = `${wl.id}-r${this.podReplaceSeq}`;
      const target = selectBestNode(wl, this.cluster, this.rng, { allowedRoles: WORKER_ROLES });

      let repPod: InternalPod;
      if (target) {
        const startSeconds = this.slowAppStartByWorkloadId.get(wl.id) ?? this.timings.instanceStartSeconds;
        repPod = {
          id: repId,
          workloadId: wl.id,
          nodeId: target.id,
          phase: "starting",
          remainingSeconds: startSeconds,
        };
        this.cluster.pods.push(repPod);
        recomputeNodeAllocations(this.cluster);
        events.push({ type: "pod-scheduled", at, podId: repId, toNodeId: target.id });
      } else {
        pendingOnAuction++;
        repPod = {
          id: repId,
          workloadId: wl.id,
          nodeId: null,
          phase: "pending",
          remainingSeconds: 0,
          reason: "insufficient resources: memory",
        };
        this.cluster.pods.push(repPod);
        events.push({ type: "pod-pending", at, podId: repId });
      }

      this.evacuationPairs.push({
        evacuatingPodId: oldPod.id,
        replacementPodId: repId,
        drainingCellId: cell.id,
        workloadId: wl.id,
      });
    }

    recomputeNodeAllocations(this.cluster);
    recomputeWorkloadAvailability(this.cluster);

    if (pendingOnAuction > 0) {
      this.cb.onLog(
        at,
        `AuctioneerLRPAuctionsFailed: ${pendingOnAuction} UNCLAIMED instance(s) — insufficient resources: memory (LRPsUnclaimed)`,
        "warning",
      );
      if (!this.insufficientCapAlerted) {
        this.insufficientCapAlerted = true;
        this.cb.onAlert(
          {
            id: "diego-lrps-unclaimed",
            name: "AuctioneerLRPAuctionsFailed",
            severity: "warning",
            message: `${pendingOnAuction} app instance(s) UNCLAIMED: insufficient resources: memory. Old copies keep serving until the 600 s timeout.`,
            firedAtSimSeconds: at,
            nodeId: cell.id,
          },
          events,
        );
      }
      this.cb.onInsufficientCapacity?.(cell, pendingOnAuction, at, events);
    }
  }
}
