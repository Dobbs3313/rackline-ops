import {
  type CoreCluster,
  type InternalPod,
  markNodeDegraded,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
  SeededRng,
  selectBestNode,
  setNodeLifecycleState,
} from "../../../core";
import type { Id, MachineRole, NodeState, SimEvent, UpdateGroupState } from "../../../core/contracts";
import {
  CERT_ROTATION_GROUP_CONFIGS,
  type CertRotationTimingConfig,
} from "../../../lessons/cert-rotation/cluster";
import { computeMaxInFlightForAz } from "../boshDeploy";

type VmStep = "idle" | "pre-stop" | "drain" | "stopping" | "starting" | "done" | "failed";

interface InPlaceVmTracker {
  vmId: Id;
  groupId: Id;
  step: VmStep;
  stepElapsed: number;
}

interface InPlaceGroupState {
  id: Id;
  name: string;
  order: number;
  canaries: number;
  maxInFlightRule: number | string;
  effectiveMaxInFlight: number;
  serial: boolean;
  included: boolean;
  phase: "waiting" | "canaries" | "rolling" | "done" | "failed";
  currentZone?: string;
  azList: string[];
  canaryVmIds: Id[];
  canariesDone: boolean;
  azIndex: number;
}

interface EvacuationPair {
  evacuatingPodId: Id;
  replacementPodId: Id;
  drainingCellId: Id;
}

export interface InPlaceApplyCallbacks {
  onVmCompleted?: (vm: NodeState, at: number, events: SimEvent[]) => void;
  onGroupCompleted?: (groupId: Id, at: number, events: SimEvent[]) => void;
  onNatsTimeout?: (vm: NodeState, at: number, events: SimEvent[]) => void;
}

const WORKER_ROLES: ReadonlySet<MachineRole> = new Set(["worker"]);

/**
 * In-place BOSH Apply Changes runner for Lesson 5 (certificate rotation on Jammy 1.9073).
 *
 * Reuses Lesson 2's group order, AZ-by-AZ rollout, canaries, `computeMaxInFlightForAz`,
 * and Diego cell evacuation, but restarts jobs IN PLACE (no VM recreate) and invokes
 * `onVmCompleted` per VM so trust badges, trust links, and propagation counters update live.
 */
export class InPlaceApplyRunner {
  private readonly cluster: CoreCluster;
  private readonly timings: CertRotationTimingConfig;
  private readonly rng: SeededRng;
  private readonly cb: InPlaceApplyCallbacks;

  private groups: InPlaceGroupState[] = [];
  private trackers = new Map<Id, InPlaceVmTracker>();
  private evacuationPairs: EvacuationPair[] = [];
  private podReplaceSeq = 0;

  private status: "idle" | "running" | "succeeded" | "failed" = "idle";
  private failOnNatsExpired = false;
  private natsTimeoutElapsed = 0;

  constructor(params: {
    cluster: CoreCluster;
    timings: CertRotationTimingConfig;
    rng: SeededRng;
    callbacks: InPlaceApplyCallbacks;
  }) {
    this.cluster = params.cluster;
    this.timings = params.timings;
    this.rng = params.rng;
    this.cb = params.callbacks;
    this.initIdleGroups();
  }

  private initIdleGroups(): void {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    this.groups = CERT_ROTATION_GROUP_CONFIGS.map((spec) => {
      const coreGroup = this.cluster.groups.find((g) => g.id === spec.id);
      const vmIds = coreGroup ? [...coreGroup.nodeIds] : [];
      const azList = this.computeAzOrder(vmIds, nodeById);
      const firstAz = azList[0];
      const firstAzVms = firstAz
        ? vmIds.filter((id) => (nodeById.get(id)?.zone ?? "z1") === firstAz)
        : [];
      const effectiveMaxInFlight = computeMaxInFlightForAz(
        spec.maxInFlight,
        Math.max(1, firstAzVms.length),
      );
      return {
        id: spec.id,
        name: spec.name,
        order: spec.order,
        canaries: Math.min(spec.canaries, firstAzVms.length),
        maxInFlightRule: spec.maxInFlight,
        effectiveMaxInFlight,
        serial: spec.serial,
        included: false,
        phase: "done",
        azList,
        canaryVmIds: firstAzVms.slice(0, Math.min(spec.canaries, firstAzVms.length)),
        canariesDone: true,
        azIndex: azList.length,
      };
    });
  }

  private computeAzOrder(vmIds: readonly Id[], nodeById: ReadonlyMap<Id, NodeState>): string[] {
    const zones: string[] = [];
    for (const id of vmIds) {
      const z = nodeById.get(id)?.zone ?? "z1";
      if (!zones.includes(z)) zones.push(z);
    }
    if (zones.length <= 1) return zones;
    const [first, ...rest] = zones;
    return [first!, ...rest.sort((a, b) => a.localeCompare(b))];
  }

  getState(): "idle" | "running" | "succeeded" | "failed" {
    return this.status;
  }

  /**
   * Starts a fresh in-place Apply Changes pass over the specified group IDs.
   * Passing `failOnNatsExpired: true` simulates expired NATS CA (600 s agent ping timeout).
   */
  startPass(
    includedGroupIds: ReadonlySet<Id>,
    at: number,
    events: SimEvent[],
    options?: { failOnNatsExpired?: boolean },
  ): void {
    this.status = "running";
    this.failOnNatsExpired = Boolean(options?.failOnNatsExpired);
    this.natsTimeoutElapsed = 0;
    this.trackers.clear();

    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    for (const rt of this.groups) {
      const coreGroup = this.cluster.groups.find((g) => g.id === rt.id);
      const vmIds = coreGroup ? [...coreGroup.nodeIds] : [];
      rt.included = includedGroupIds.has(rt.id) && vmIds.length > 0;

      if (!rt.included) {
        rt.phase = "done";
        rt.currentZone = undefined;
        rt.canariesDone = true;
        rt.azIndex = rt.azList.length;
        continue;
      }

      rt.phase = "waiting";
      rt.currentZone = undefined;
      rt.canariesDone = rt.canaryVmIds.length === 0;
      rt.azIndex = 0;

      for (const vmId of vmIds) {
        const node = nodeById.get(vmId);
        if (!node) continue;
        this.trackers.set(vmId, {
          vmId,
          groupId: rt.id,
          step: "idle",
          stepElapsed: 0,
        });
      }
      events.push({ type: "group-updated", at, groupId: rt.id });
    }

    if (!this.failOnNatsExpired) {
      this.scheduleNextWork(at, events);
    }
  }

  step(dt: number, at: number, events: SimEvent[]): void {
    if (this.status !== "running") return;

    this.stepDiegoInstances(dt, at, events);

    if (this.failOnNatsExpired) {
      this.stepExpiredNatsTimeout(dt, at, events);
      return;
    }

    for (const node of this.cluster.nodes) {
      const tracker = this.trackers.get(node.id);
      if (!tracker) continue;
      this.stepVm(node, tracker, dt, at, events);
    }

    this.reconcileGroups(at, events);

    if (this.groups.every((g) => !g.included || g.phase === "done")) {
      this.status = "succeeded";
      return;
    }

    this.scheduleNextWork(at, events);
  }

  private stepExpiredNatsTimeout(dt: number, at: number, events: SimEvent[]): void {
    this.natsTimeoutElapsed += dt;
    // Pick the first BOSH-managed VM (`nats-0`) as the canary that fails to respond over NATS.
    const targetVm = this.cluster.nodes.find((n) => n.id === "nats-0") ?? this.cluster.nodes[2];
    if (targetVm && targetVm.lifecycle === "ready") {
      targetVm.activity = "waiting for agent (NATS)";
      const prev = setNodeLifecycleState(this.cluster, targetVm, "updating");
      targetVm.progress = 0;
      events.push({ type: "node-lifecycle", at, nodeId: targetVm.id, from: prev, to: "updating" });
    }
    if (targetVm && targetVm.lifecycle === "updating") {
      targetVm.progress = Math.min(
        1,
        this.natsTimeoutElapsed / Math.max(1, this.timings.natsAgentTimeoutSeconds),
      );
    }

    if (this.natsTimeoutElapsed >= this.timings.natsAgentTimeoutSeconds - 1e-6) {
      this.status = "failed";
      for (const node of this.cluster.nodes) {
        if (node.id === "ops_manager-0" || node.id === "bosh_director-0") continue;
        node.activity = "unresponsive agent";
        markNodeDegraded(this.cluster, node.id, true);
      }
      if (targetVm) {
        const prev = setNodeLifecycleState(this.cluster, targetVm, "failed");
        targetVm.activity = "unresponsive agent";
        events.push({ type: "node-lifecycle", at, nodeId: targetVm.id, from: prev, to: "failed" });
        const rt = this.groups.find((g) => g.id === targetVm.groupId);
        if (rt) {
          rt.phase = "failed";
          events.push({ type: "group-updated", at, groupId: rt.id });
        }
        this.cb.onNatsTimeout?.(targetVm, at, events);
      }
    }
  }

  getGroupStates(): UpdateGroupState[] {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    return this.groups.map((rt) => {
      const coreGroup = this.cluster.groups.find((g) => g.id === rt.id);
      const nodeIds = coreGroup ? [...coreGroup.nodeIds] : [];
      let updatedCount = 0;
      let updatingCount = 0;
      let degradedCount = 0;

      for (const id of nodeIds) {
        const node = nodeById.get(id);
        if (!node) continue;
        const tracker = this.trackers.get(id);
        if (!rt.included || (tracker && tracker.step === "done")) {
          if (node.lifecycle === "ready") updatedCount++;
        }
        if (node.lifecycle !== "ready" && node.lifecycle !== "failed") {
          updatingCount++;
        }
        if (node.lifecycle === "failed" || this.cluster.degradedNodeIds.has(node.id)) {
          degradedCount++;
        }
      }

      const state: UpdateGroupState = {
        id: rt.id,
        name: rt.name,
        nodeIds,
        paused: coreGroup?.paused ?? false,
        maxUnavailable: rt.effectiveMaxInFlight,
        updatedCount,
        updatingCount,
        degradedCount,
        order: rt.order,
        canaries: rt.canaries,
        serial: rt.serial,
        phase: rt.phase,
      };
      if (rt.currentZone) state.currentZone = rt.currentZone;
      return state;
    });
  }

  getPassProgress(): number {
    if (this.status === "succeeded") return 1;
    if (this.status === "idle") return 0;
    let total = 0;
    let done = 0;
    for (const t of this.trackers.values()) {
      total++;
      if (t.step === "done") done++;
    }
    return total > 0 ? done / total : 1;
  }

  private reconcileGroups(at: number, events: SimEvent[]): void {
    for (const rt of this.groups) {
      if (!rt.included || rt.phase === "done" || rt.phase === "failed") continue;
      const coreGroup = this.cluster.groups.find((g) => g.id === rt.id);
      if (!coreGroup) continue;

      if (!rt.canariesDone && rt.canaryVmIds.length > 0) {
        const allCanariesDone = rt.canaryVmIds.every((id) => this.trackers.get(id)?.step === "done");
        if (allCanariesDone) {
          rt.canariesDone = true;
        }
      }

      const allDone = coreGroup.nodeIds.every((id) => this.trackers.get(id)?.step === "done");
      if (allDone && coreGroup.nodeIds.length > 0) {
        rt.phase = "done";
        rt.currentZone = undefined;
        events.push({ type: "group-updated", at, groupId: rt.id });
        this.cb.onGroupCompleted?.(rt.id, at, events);
      }
    }
  }

  private scheduleNextWork(at: number, events: SimEvent[]): void {
    const activeGroups: InPlaceGroupState[] = [];
    for (const rt of this.groups) {
      if (!rt.included || rt.phase === "done") continue;
      if (rt.phase === "failed") return;
      activeGroups.push(rt);
      // Run non-worker control-plane/infra groups smoothly; keep serial order for BOSH groups.
      if (rt.serial) break;
    }

    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    for (const rt of activeGroups) {
      const coreGroup = this.cluster.groups.find((g) => g.id === rt.id);
      if (!coreGroup || coreGroup.paused) continue;

      if (!rt.canariesDone) {
        const firstAz = rt.azList[0] ?? "z1";
        rt.phase = "canaries";
        rt.currentZone = firstAz;
        for (const vmId of rt.canaryVmIds) {
          const node = nodeById.get(vmId);
          const tracker = this.trackers.get(vmId);
          if (node && tracker && tracker.step === "idle") {
            this.startVmRestart(node, tracker, at, events);
          }
        }
        continue;
      }

      rt.phase = "rolling";
      while (rt.azIndex < rt.azList.length) {
        const az = rt.azList[rt.azIndex]!;
        const azVmIds = coreGroup.nodeIds.filter((id) => (nodeById.get(id)?.zone ?? "z1") === az);
        const allAzDone = azVmIds.every((id) => this.trackers.get(id)?.step === "done");
        if (allAzDone) {
          rt.azIndex++;
          continue;
        }

        rt.currentZone = az;
        const maxInFlight = computeMaxInFlightForAz(rt.maxInFlightRule, azVmIds.length);
        rt.effectiveMaxInFlight = maxInFlight;
        coreGroup.maxUnavailable = maxInFlight;

        let inFlight = 0;
        for (const id of azVmIds) {
          const t = this.trackers.get(id);
          if (t && t.step !== "idle" && t.step !== "done" && t.step !== "failed") {
            inFlight++;
          }
        }

        for (const id of azVmIds) {
          if (inFlight >= maxInFlight) break;
          const node = nodeById.get(id);
          const tracker = this.trackers.get(id);
          if (node && tracker && tracker.step === "idle") {
            this.startVmRestart(node, tracker, at, events);
            inFlight++;
          }
        }
        break;
      }
    }
  }

  private startVmRestart(
    node: NodeState,
    tracker: InPlaceVmTracker,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.step = "pre-stop";
    tracker.stepElapsed = 0;
    node.activity = "executing pre-stop";
    this.cluster.preferNoScheduleNodeIds.add(node.id);
    const prev = setNodeLifecycleState(this.cluster, node, "cordoned");
    events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "cordoned" });
    events.push({ type: "group-updated", at, groupId: node.groupId });
  }

  private stepVm(
    node: NodeState,
    tracker: InPlaceVmTracker,
    dt: number,
    at: number,
    events: SimEvent[],
  ): void {
    if (tracker.step === "idle" || tracker.step === "done" || tracker.step === "failed") return;
    tracker.stepElapsed += dt;

    if (tracker.step === "pre-stop") {
      if (tracker.stepElapsed >= this.timings.preStopSeconds - 1e-6) {
        tracker.step = "drain";
        tracker.stepElapsed = 0;
        node.activity = "executing drain";
        const prev = setNodeLifecycleState(this.cluster, node, "draining");
        events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "draining" });
        if (node.groupId === "diego_cell") {
          this.startDiegoEvacuation(node, at, events);
        }
      }
      return;
    }

    if (tracker.step === "drain") {
      if (node.groupId === "diego_cell") {
        const remaining = this.cluster.pods.filter(
          (p) => p.nodeId === node.id && p.phase === "evacuating",
        );
        if (remaining.length === 0 || tracker.stepElapsed >= this.timings.diegoEvacTimeoutSeconds - 1e-6) {
          this.enterStopping(node, tracker, at, events);
        }
        return;
      }
      const drainTarget =
        node.groupId === "router"
          ? this.timings.gorouterDrainSeconds
          : this.timings.jobDrainSeconds;
      if (tracker.stepElapsed >= drainTarget - 1e-6) {
        this.enterStopping(node, tracker, at, events);
      }
      return;
    }

    if (tracker.step === "stopping") {
      if (tracker.stepElapsed >= this.timings.jobStopSeconds - 1e-6) {
        // In-place update on Jammy 1.9073: NO VM recreate! Go directly from stopping -> starting.
        tracker.step = "starting";
        tracker.stepElapsed = 0;
        node.activity = "starting jobs (in place)";
        const prev = setNodeLifecycleState(this.cluster, node, "starting");
        events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "starting" });
      }
      return;
    }

    if (tracker.step === "starting") {
      if (tracker.stepElapsed >= this.timings.jobStartSeconds - 1e-6) {
        tracker.step = "done";
        this.cluster.preferNoScheduleNodeIds.delete(node.id);
        markNodeDegraded(this.cluster, node.id, false);
        const prev = setNodeLifecycleState(this.cluster, node, "ready");
        this.cb.onVmCompleted?.(node, at, events);
        events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "ready" });
        events.push({ type: "group-updated", at, groupId: node.groupId });
        this.stepDiegoInstances(0, at, events);
      }
    }
  }

  private enterStopping(
    node: NodeState,
    tracker: InPlaceVmTracker,
    at: number,
    events: SimEvent[],
  ): void {
    tracker.step = "stopping";
    tracker.stepElapsed = 0;
    node.activity = "stopping jobs";
    const prev = setNodeLifecycleState(this.cluster, node, "stopping");
    events.push({ type: "node-lifecycle", at, nodeId: node.id, from: prev, to: "stopping" });
  }

  private startDiegoEvacuation(cell: NodeState, at: number, events: SimEvent[]): void {
    const workloadById = new Map(this.cluster.workloads.map((w) => [w.id, w]));
    const podsOnCell = this.cluster.pods.filter(
      (p) => p.nodeId === cell.id && (p.phase === "running" || p.phase === "starting"),
    );

    for (const oldPod of podsOnCell) {
      oldPod.phase = "evacuating";
      events.push({ type: "pod-evacuating", at, podId: oldPod.id, nodeId: cell.id });

      const wl = workloadById.get(oldPod.workloadId);
      if (!wl) continue;

      this.podReplaceSeq++;
      const repId = `${wl.id}-c${this.podReplaceSeq}`;
      const target = selectBestNode(wl, this.cluster, this.rng, { allowedRoles: WORKER_ROLES });

      let repPod: InternalPod;
      if (target) {
        repPod = {
          id: repId,
          workloadId: wl.id,
          nodeId: target.id,
          phase: "starting",
          remainingSeconds: this.timings.instanceStartSeconds,
        };
        this.cluster.pods.push(repPod);
        recomputeNodeAllocations(this.cluster);
        events.push({ type: "pod-scheduled", at, podId: repId, toNodeId: target.id });
      } else {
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
      });
    }

    recomputeNodeAllocations(this.cluster);
    recomputeWorkloadAvailability(this.cluster);
  }

  stepDiegoInstances(dt: number, at: number, events: SimEvent[]): void {
    const workloadById = new Map(this.cluster.workloads.map((w) => [w.id, w]));
    let changed = false;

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
            if (oldIdx >= 0) this.cluster.pods.splice(oldIdx, 1);
            this.evacuationPairs.splice(i, 1);
          }
        }
      }
    }

    for (const pod of this.cluster.pods) {
      if (pod.phase !== "pending") continue;
      const wl = workloadById.get(pod.workloadId);
      if (!wl) continue;
      const target = selectBestNode(wl, this.cluster, this.rng, { allowedRoles: WORKER_ROLES });
      if (target) {
        pod.nodeId = target.id;
        pod.phase = "starting";
        pod.remainingSeconds = this.timings.instanceStartSeconds;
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
  }
}
