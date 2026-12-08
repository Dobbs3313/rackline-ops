import type { CoreCluster, InternalPod } from "../../../core";
import type { Id, NodeState, PodPhase, PodState, SimEvent, WorkloadState } from "../../../core/contracts";
import {
  CF_SELFHEAL_LESSON_CONFIG,
  type CfSelfHealTimingConfig,
  type InitialInstancePlacement,
} from "../../../lessons/cloudfoundry-cell-failure/cluster";

/** Extended internal pod tracking Diego instance index, suspect pairing, and crash state. */
export interface DiegoPod extends InternalPod {
  /** Zero-based CF app instance index (#0, #1, ...). */
  instanceIndex: number;
  /** Sim timestamp when this instance entered its current phase (for `cf app` `since`). */
  sinceSimSeconds: number;
  /** Sim timestamp when an UNCLAIMED (pending) instance was created (for 30 s stale-unclaimed re-auction). */
  unclaimedSince?: number;
  /** For a replacement pod created on missing-cell detection, the suspect pod id to delete on RUNNING. */
  replacesSuspectPodId?: Id;
  /** True while this pod is in a crashing-app loop (Scenarios 6 & 8). */
  crashingApp?: boolean;
  /** Sim timestamp when a running instance started (used for 5-min crash-count reset). */
  runningSince?: number;
  /** Seconds until a crashing instance exits after starting (e.g. 5 s). */
  crashAfterStartSeconds?: number;
}

export interface DiegoCellPresence {
  cellId: Id;
  alive: boolean;
  /** Last Locket refresh timestamp (every 5 s while alive). */
  lastRefreshAt: number;
  /** Timestamp when Locket presence expires (`lastRefreshAt + 15 s`). */
  expiresAt: number;
  /** True once `lock-expired` has been observed. */
  expired: boolean;
  /** True once BBS convergence has detected this cell missing and spawned replacements. */
  missingDetectedByBbs: boolean;
}

export interface AppCrashEventRecord {
  at: number;
  workloadId: Id;
  appName: string;
  instanceIndex: number;
  cellId: Id;
  exitDescription: string;
}

export interface DiegoMetrics {
  presentCells: number;
  activePresences: number;
  suspectCells: number;
  lrpsRunning: number;
  lrpsMissing: number;
  crashedActualLrps: number;
  auctioneerLrpAuctionsFailed: number;
  capacityRemainingMemoryGiB: number;
  totalMemoryGiB: number;
  freeFraction: number;
}

export interface DiegoCallbacks {
  onPresenceExpired?(cell: NodeState, at: number, events: SimEvent[]): void;
  onMissingCellDetected?(
    cell: NodeState,
    placedCount: number,
    unclaimedCount: number,
    at: number,
    events: SimEvent[],
  ): void;
  onSuspectReplaced?(pod: DiegoPod, cellId: Id, at: number, events: SimEvent[]): void;
  onStaleUnclaimedPlaced?(pod: DiegoPod, targetCell: NodeState, at: number, events: SimEvent[]): void;
  onAuctionFailed?(pod: DiegoPod, isStaleRetry: boolean, at: number, events: SimEvent[]): void;
  onAppInstanceCrashed?(record: AppCrashEventRecord, crashCount: number, backoffSeconds: number | undefined, at: number, events: SimEvent[]): void;
  onAppInstanceRestartedFromBackoff?(pod: DiegoPod, at: number, events: SimEvent[]): void;
}

/**
 * Pure crash-restart backoff calculator matching `bbs/restart_calculator.go`
 * (docs/cloudfoundry-selfheal-facts.md §2):
 * - Crash 1 & 2 -> 0 s (immediate restart)
 * - Crash 3 -> 30 s, then 60 s, 120 s (2 min), 240 s (4 min), 480 s (8 min), 960 s (16 min)
 * - After 200 crashes -> `undefined` (stays `crashed`, no more automatic restarts)
 */
export function computeCrashBackoffSeconds(
  crashCount: number,
  timings: Pick<
    CfSelfHealTimingConfig,
    "crashImmediateRestarts" | "crashInitialBackoffSeconds" | "crashMaxBackoffSeconds" | "crashMaxRestarts"
  >,
): number | undefined {
  if (crashCount <= 0) return 0;
  if (crashCount >= timings.crashMaxRestarts) return undefined;
  if (crashCount <= timings.crashImmediateRestarts) return 0;
  const exponent = crashCount - timings.crashImmediateRestarts - 1;
  const delay = timings.crashInitialBackoffSeconds * Math.pow(2, exponent);
  return Math.min(timings.crashMaxBackoffSeconds, delay);
}

/** Returns the cell memory consumed by one instance of `workload` (app memory + 32 MiB container proxy). */
export function instanceMemoryGiB(workload: Pick<WorkloadState, "memoryPerReplicaGiB" | "cpuPerReplica">): number {
  const appMem = workload.memoryPerReplicaGiB ?? workload.cpuPerReplica;
  return appMem + CF_SELFHEAL_LESSON_CONFIG.containerProxyMemoryGiB;
}

/**
 * Clones pods including Lesson 9's `suspect`, `crashCount`, and `restartAtSimSeconds` fields
 * (which `core/cluster.ts` `clonePods` does not copy).
 */
export function cloneSelfHealPods(pods: readonly InternalPod[]): PodState[] {
  return pods.map((p) => {
    const cloned: PodState = {
      id: p.id,
      workloadId: p.workloadId,
      nodeId: p.nodeId,
      phase: p.phase as PodPhase,
    };
    if (p.reason !== undefined) cloned.reason = p.reason;
    if (p.migrationId !== undefined) cloned.migrationId = p.migrationId;
    if (p.unreachable !== undefined) cloned.unreachable = p.unreachable;
    if (p.crashCount !== undefined) cloned.crashCount = p.crashCount;
    if (p.restartAtSimSeconds !== undefined) cloned.restartAtSimSeconds = p.restartAtSimSeconds;
    if (p.suspect !== undefined) cloned.suspect = p.suspect;
    return cloned;
  });
}

function roundGiB(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/**
 * Recomputes Diego cell memory allocations (including +32 MiB container proxy per instance)
 * and per-app availability (an app is up while at least one non-suspect routable instance is running
 * or evacuating on a healthy cell).
 */
export function recomputeDiegoClusterState(cluster: CoreCluster): void {
  const workloadById = new Map(cluster.workloads.map((w) => [w.id, w]));
  const nodeById = new Map(cluster.nodes.map((n) => [n.id, n]));
  const allocatedByNode = new Map<Id, number>();

  for (const pod of cluster.pods) {
    // Pending pods are unplaced; suspect pods are ghost records on a missing/dead cell and
    // do not occupy live memory on a healthy or recreated cell.
    if (pod.nodeId === null || pod.phase === "pending" || pod.suspect) continue;
    const wl = workloadById.get(pod.workloadId);
    if (!wl) continue;
    const mem = instanceMemoryGiB(wl);
    allocatedByNode.set(pod.nodeId, (allocatedByNode.get(pod.nodeId) ?? 0) + mem);
  }

  for (const node of cluster.nodes) {
    const used = roundGiB(allocatedByNode.get(node.id) ?? 0);
    node.allocatedCpu = used;
    if (node.capacityMemoryGiB !== undefined) {
      node.allocatedMemoryGiB = used;
    }
  }

  // Availability: count non-suspect running/evacuating instances on healthy cells.
  const healthyRunningByWorkload = new Map<Id, number>();
  for (const pod of cluster.pods) {
    if (pod.suspect) continue;
    if (pod.phase !== "running" && pod.phase !== "evacuating") continue;
    if (pod.nodeId === null) continue;
    const node = nodeById.get(pod.nodeId);
    if (!node) continue;
    if (
      node.lifecycle === "failed" ||
      node.lifecycle === "rebooting" ||
      node.lifecycle === "post" ||
      node.lifecycle === "not-ready" ||
      node.lifecycle === "stopping" ||
      node.lifecycle === "recreating" ||
      node.lifecycle === "starting"
    ) {
      continue;
    }
    healthyRunningByWorkload.set(
      pod.workloadId,
      (healthyRunningByWorkload.get(pod.workloadId) ?? 0) + 1,
    );
  }

  for (const w of cluster.workloads) {
    w.availableReplicas = healthyRunningByWorkload.get(w.id) ?? 0;
  }
}

/**
 * Diego self-healing engine implementing verified behaviors from docs/cloudfoundry-selfheal-facts.md:
 * - Locket cell presence (15 s TTL, refreshed every 5 s)
 * - BBS convergence every 30 s (phase-locked to sim clock)
 * - Suspect marking + UNCLAIMED replacement auction (`missing-cell`)
 * - Placement order: fit on one cell (+32 MiB proxy), AZ with fewest instances of app,
 *   avoid cells already running app, least-loaded cell
 * - Stale-unclaimed re-auction every convergence once >= 30 s old (`stale-unclaimed-lrp`)
 * - No automatic rebalancing onto recreated cells (optional EAR 11.0 `rebalance_lrps` only on request)
 * - App crash restart backoff (2 immediate, then 30 s doubling to 16 min, cap 200, 5 min reset)
 */
export class DiegoSelfHealEngine {
  private readonly cluster: CoreCluster;
  private readonly timings: CfSelfHealTimingConfig;
  private readonly cb: DiegoCallbacks;
  private readonly presences = new Map<Id, DiegoCellPresence>();
  private readonly crashEvents: AppCrashEventRecord[] = [];
  private readonly crashingWorkloads = new Set<Id>();

  private nextConvergenceAt: number;
  private replaceSeq = 0;
  private auctionFailuresTotal = 0;

  constructor(params: {
    cluster: CoreCluster;
    timings: CfSelfHealTimingConfig;
    callbacks?: DiegoCallbacks;
  }) {
    this.cluster = params.cluster;
    this.timings = params.timings;
    this.cb = params.callbacks ?? {};
    this.nextConvergenceAt = params.timings.bbsConvergenceIntervalSeconds;

    for (const node of this.cluster.nodes) {
      if (node.groupId === "diego_cell") {
        this.registerCell(node.id, 0, true);
      }
    }
  }

  registerCell(cellId: Id, at: number, alive = true): void {
    this.presences.set(cellId, {
      cellId,
      alive,
      lastRefreshAt: at,
      expiresAt: at + this.timings.locketLockTtlSeconds,
      expired: !alive,
      missingDetectedByBbs: false,
    });
  }

  /** Places initial app instances deterministically from a placement table. */
  placeInitialInstances(placements: readonly InitialInstancePlacement[]): void {
    this.cluster.pods = [];
    for (const p of placements) {
      const pod: DiegoPod = {
        id: `${p.workloadId}-${p.index}`,
        workloadId: p.workloadId,
        nodeId: p.cellId,
        phase: "running",
        remainingSeconds: 0,
        instanceIndex: p.index,
        sinceSimSeconds: 0,
        runningSince: 0,
      };
      this.cluster.pods.push(pod);
    }
    recomputeDiegoClusterState(this.cluster);
  }

  getPods(): DiegoPod[] {
    return this.cluster.pods as DiegoPod[];
  }

  getCrashEvents(workloadId?: Id): readonly AppCrashEventRecord[] {
    if (!workloadId) return this.crashEvents;
    return this.crashEvents.filter((e) => e.workloadId === workloadId);
  }

  getPresence(cellId: Id): DiegoCellPresence | undefined {
    return this.presences.get(cellId);
  }

  /** Marks a Diego cell VM dead at `at`. Locket presence will expire 10–15 s later. */
  killCell(cellId: Id, at: number): void {
    const p = this.presences.get(cellId);
    if (!p) return;
    p.alive = false;
    // Last refresh occurred on the most recent 5 s tick <= at; TTL is 15 s -> expires 10–15 s after death.
    const refreshStep = this.timings.locketRefreshIntervalSeconds;
    const lastRefresh = Math.floor(at / refreshStep) * refreshStep;
    p.lastRefreshAt = lastRefresh;
    p.expiresAt = lastRefresh + this.timings.locketLockTtlSeconds;
    p.expired = false;
    p.missingDetectedByBbs = false;
  }

  /** Marks a recreated or rebooted Diego cell VM back online and refreshing Locket presence. */
  restoreCell(cellId: Id, at: number): void {
    const p = this.presences.get(cellId);
    if (!p) {
      this.registerCell(cellId, at, true);
      return;
    }
    p.alive = true;
    p.lastRefreshAt = at;
    p.expiresAt = at + this.timings.locketLockTtlSeconds;
    p.expired = false;
    p.missingDetectedByBbs = false;
    // Remove any lingering suspect pods still pointing to this recreated cell id?
    // Keep only non-suspect pods on a newly recreated cell (recreated cell comes back empty!).
    // Note: if suspects were still waiting for pending replacements, they'll be cleaned when
    // stale-unclaimed replacements land and become running.
  }

  /** Starts a crash loop on all instances of `workloadId` (Scenarios 6 & 8). */
  startAppCrashLoop(workloadId: Id, at: number, events: SimEvent[]): void {
    this.crashingWorkloads.add(workloadId);
    const pods = this.getPods().filter((p) => p.workloadId === workloadId);
    for (const pod of pods) {
      pod.crashingApp = true;
      this.triggerSingleInstanceCrash(pod, at, events);
    }
    recomputeDiegoClusterState(this.cluster);
  }

  /** Stops the crash loop (e.g. rolling back a broken app release) and restarts crashed instances cleanly. */
  stopAppCrashLoop(workloadId: Id, at: number, events: SimEvent[]): void {
    this.crashingWorkloads.delete(workloadId);
    const pods = this.getPods().filter((p) => p.workloadId === workloadId);
    for (const pod of pods) {
      pod.crashingApp = false;
      delete pod.crashAfterStartSeconds;
      if (pod.phase === "crashed") {
        pod.phase = "starting";
        pod.remainingSeconds = Math.min(15, this.timings.appStartSeconds);
        pod.sinceSimSeconds = at;
        delete pod.restartAtSimSeconds;
        pod.crashCount = 0;
        if (pod.nodeId) {
          events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: pod.nodeId });
        }
      }
    }
    recomputeDiegoClusterState(this.cluster);
  }

  /** Implements `cf restart-app-instance <app> <index>`. */
  restartAppInstance(workloadId: Id, instanceIndex: number, at: number, events: SimEvent[]): boolean {
    const pod = this.getPods().find(
      (p) => p.workloadId === workloadId && p.instanceIndex === instanceIndex && !p.suspect,
    );
    if (!pod || pod.nodeId === null) return false;
    pod.phase = "starting";
    pod.remainingSeconds = 5;
    pod.sinceSimSeconds = at;
    delete pod.restartAtSimSeconds;
    if (this.crashingWorkloads.has(workloadId)) {
      pod.crashingApp = true;
      pod.crashAfterStartSeconds = 5;
    }
    events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: pod.nodeId });
    recomputeDiegoClusterState(this.cluster);
    return true;
  }

  /** Scales an app down (e.g. `cf scale reports -i 0` in Scenario 3) to free cell memory immediately. */
  scaleAppDown(workloadId: Id, targetReplicas: number, _at: number): number {
    const wl = this.cluster.workloads.find((w) => w.id === workloadId);
    if (!wl) return 0;
    const clamped = Math.max(0, Math.floor(targetReplicas));
    const currentNonSuspect = this.getPods().filter((p) => p.workloadId === workloadId && !p.suspect);
    const toRemove = Math.max(0, currentNonSuspect.length - clamped);
    wl.replicas = clamped;
    if (toRemove === 0) return 0;

    // Remove highest-index instances first.
    const sorted = [...currentNonSuspect].sort((a, b) => b.instanceIndex - a.instanceIndex);
    const removeIds = new Set(sorted.slice(0, toRemove).map((p) => p.id));
    this.cluster.pods = this.cluster.pods.filter((p) => !removeIds.has(p.id));
    recomputeDiegoClusterState(this.cluster);
    return toRemove;
  }

  /**
   * Optional EAR 11.0 `rebalance_lrps` errand ("Rebalance App Instances Across AZs"):
   * Moves instances only when AZ spread is skewed across AZs (never between cells in one AZ).
   * Returns how many instances were rebalanced.
   */
  runEarAzRebalanceErrand(at: number, events: SimEvent[]): number {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    const readyCells = this.cluster.nodes.filter(
      (n) =>
        n.groupId === "diego_cell" &&
        n.lifecycle === "ready" &&
        n.schedulable &&
        this.presences.get(n.id)?.alive === true,
    );
    const zones = [...new Set(readyCells.map((c) => c.zone ?? "z1"))];
    if (zones.length < 2) return 0;

    const countByZone = new Map<string, number>();
    for (const z of zones) countByZone.set(z, 0);
    for (const pod of this.getPods()) {
      if (pod.suspect || pod.phase !== "running" || pod.nodeId === null) continue;
      const z = nodeById.get(pod.nodeId)?.zone;
      if (z && countByZone.has(z)) {
        countByZone.set(z, (countByZone.get(z) ?? 0) + 1);
      }
    }

    let moved = 0;
    const maxMoves = Math.min(2, this.timings.earAzRebalanceMaxConcurrent);
    for (let step = 0; step < maxMoves; step++) {
      const sortedZones = [...countByZone.entries()].sort((a, b) => a[1] - b[1]);
      const minZone = sortedZones[0]!;
      const maxZone = sortedZones[sortedZones.length - 1]!;
      const total = [...countByZone.values()].reduce((s, c) => s + c, 0);
      if (total === 0) break;
      const imbalancePct = ((maxZone[1] - minZone[1]) / total) * 100;
      if (imbalancePct < this.timings.earAzRebalanceThresholdPercent) break;

      const candidatePod = this.getPods().find(
        (p) =>
          !p.suspect &&
          p.phase === "running" &&
          p.nodeId !== null &&
          nodeById.get(p.nodeId)?.zone === maxZone[0],
      );
      if (!candidatePod) break;
      const wl = this.cluster.workloads.find((w) => w.id === candidatePod.workloadId);
      if (!wl) break;

      const target = this.selectDiegoCellForAuction(wl, minZone[0]);
      if (!target) break;

      candidatePod.nodeId = target.id;
      candidatePod.phase = "starting";
      candidatePod.remainingSeconds = 12;
      candidatePod.sinceSimSeconds = at;
      events.push({ type: "pod-scheduled", at, podId: candidatePod.id, toNodeId: target.id });
      countByZone.set(maxZone[0], maxZone[1] - 1);
      countByZone.set(minZone[0], minZone[1] + 1);
      moved++;
    }
    recomputeDiegoClusterState(this.cluster);
    return moved;
  }

  /**
   * Selects the best Diego cell using the verified placement order (facts §1):
   * 1. Ready, schedulable cell with active Locket presence and `freeMem >= appMem + 32 MiB`
   * 2. Prefer AZ with fewest instances of this app (or `preferZone` if given)
   * 3. Avoid cells already running an instance of this app
   * 4. Pick the least-loaded cell (lowest memory utilization)
   */
  selectDiegoCellForAuction(workload: WorkloadState, forcedZone?: string): NodeState | undefined {
    const neededGiB = instanceMemoryGiB(workload);
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    const candidates = this.cluster.nodes.filter((n) => {
      if (n.groupId !== "diego_cell") return false;
      if (n.lifecycle !== "ready" || !n.schedulable) return false;
      if (this.cluster.preferNoScheduleNodeIds.has(n.id)) return false;
      const pres = this.presences.get(n.id);
      if (!pres || !pres.alive || pres.expired) return false;
      if (forcedZone && n.zone !== forcedZone) return false;
      const cap = n.capacityMemoryGiB ?? n.capacityCpu;
      const used = n.allocatedMemoryGiB ?? n.allocatedCpu;
      return cap - used >= neededGiB - 1e-6;
    });

    if (candidates.length === 0) return undefined;

    const appCountInAz = new Map<string, number>();
    const appCountOnCell = new Map<Id, number>();
    for (const pod of this.getPods()) {
      if (pod.workloadId !== workload.id || pod.suspect || pod.nodeId === null) continue;
      if (pod.phase === "pending" || pod.phase === "terminating" || pod.phase === "evacuating") continue;
      appCountOnCell.set(pod.nodeId, (appCountOnCell.get(pod.nodeId) ?? 0) + 1);
      const zone = nodeById.get(pod.nodeId)?.zone;
      if (zone) {
        appCountInAz.set(zone, (appCountInAz.get(zone) ?? 0) + 1);
      }
    }

    candidates.sort((a, b) => {
      const aAz = appCountInAz.get(a.zone ?? "z1") ?? 0;
      const bAz = appCountInAz.get(b.zone ?? "z1") ?? 0;
      if (aAz !== bAz) return aAz - bAz;

      const aCell = appCountOnCell.get(a.id) ?? 0;
      const bCell = appCountOnCell.get(b.id) ?? 0;
      if (aCell !== bCell) return aCell - bCell;

      const aCap = Math.max(0.001, a.capacityMemoryGiB ?? a.capacityCpu);
      const bCap = Math.max(0.001, b.capacityMemoryGiB ?? b.capacityCpu);
      const aLoad = (a.allocatedMemoryGiB ?? a.allocatedCpu) / aCap;
      const bLoad = (b.allocatedMemoryGiB ?? b.allocatedCpu) / bCap;
      if (Math.abs(aLoad - bLoad) > 1e-6) return aLoad - bLoad;

      return a.id.localeCompare(b.id);
    });

    return candidates[0];
  }

  /** Advances Diego timers by `dt` seconds up to `at`. */
  step(dt: number, at: number, events: SimEvent[]): void {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));

    // 1. Update Locket presence heartbeats and detect presence expirations (15 s TTL).
    for (const p of this.presences.values()) {
      if (p.alive) {
        if (at - p.lastRefreshAt >= this.timings.locketRefreshIntervalSeconds - 1e-6) {
          p.lastRefreshAt = at;
          p.expiresAt = at + this.timings.locketLockTtlSeconds;
        }
      } else if (!p.expired && at >= p.expiresAt - 1e-6) {
        p.expired = true;
        const cell = nodeById.get(p.cellId);
        if (cell) {
          this.cb.onPresenceExpired?.(cell, at, events);
        }
      }
    }

    // 2. Advance starting instances -> running (or crash if app release is broken).
    // Leave evacuation replacements created by Lesson 2's BoshDeployEngine (no instanceIndex)
    // for BoshDeployEngine.stepDiegoInstances so it cleans up its evacuationPairs cleanly.
    const toDeleteIds = new Set<Id>();
    for (const pod of [...this.getPods()]) {
      if (pod.phase === "starting") {
        if (pod.instanceIndex === undefined) continue;
        pod.remainingSeconds -= dt;
        if (pod.remainingSeconds <= 1e-6) {
          if (pod.crashingApp && this.crashingWorkloads.has(pod.workloadId)) {
            this.triggerSingleInstanceCrash(pod, at, events);
            continue;
          }
          pod.phase = "running";
          pod.remainingSeconds = 0;
          pod.sinceSimSeconds = at;
          pod.runningSince = at;
          delete pod.reason;

          // Delete paired Suspect record once replacement is RUNNING.
          if (pod.replacesSuspectPodId) {
            toDeleteIds.add(pod.replacesSuspectPodId);
            delete pod.replacesSuspectPodId;
            if (pod.nodeId) {
              this.cb.onSuspectReplaced?.(pod, pod.nodeId, at, events);
            }
          }
        }
      } else if (pod.phase === "running" && !pod.suspect) {
        // Also clean up paired Suspect record if another subsystem (e.g. BoshDeployEngine) advanced
        // this replacement from starting -> running.
        if (pod.replacesSuspectPodId) {
          toDeleteIds.add(pod.replacesSuspectPodId);
          delete pod.replacesSuspectPodId;
          if (pod.nodeId) {
            this.cb.onSuspectReplaced?.(pod, pod.nodeId, at, events);
          }
        }
        // Reset crash count after running > 5 min (300 s) cleanly.
        if (
          pod.crashCount &&
          pod.crashCount > 0 &&
          pod.runningSince !== undefined &&
          at - pod.runningSince > this.timings.crashResetUptimeSeconds
        ) {
          pod.crashCount = 0;
        }
      }
    }

    if (toDeleteIds.size > 0) {
      this.cluster.pods = this.cluster.pods.filter((p) => !toDeleteIds.has(p.id));
    }

    // 3. Immediate crash restarts (crash 1 & 2 have 0 s backoff, don't wait for convergence).
    for (const pod of this.getPods()) {
      if (
        pod.phase === "crashed" &&
        pod.restartAtSimSeconds !== undefined &&
        pod.crashCount !== undefined &&
        pod.crashCount <= this.timings.crashImmediateRestarts &&
        at >= pod.restartAtSimSeconds - 1e-6
      ) {
        pod.phase = "starting";
        pod.remainingSeconds = pod.crashAfterStartSeconds ?? 5;
        pod.sinceSimSeconds = at;
        delete pod.restartAtSimSeconds;
        if (pod.nodeId) {
          events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: pod.nodeId });
        }
      }
    }

    // 4. BBS convergence pass every 30 s (purely timer-driven).
    while (at >= this.nextConvergenceAt - 1e-6) {
      const passAt = this.nextConvergenceAt;
      this.runBbsConvergencePass(passAt, events);
      this.nextConvergenceAt += this.timings.bbsConvergenceIntervalSeconds;
    }

    recomputeDiegoClusterState(this.cluster);
  }

  private runBbsConvergencePass(at: number, events: SimEvent[]): void {
    const nodeById = new Map(this.cluster.nodes.map((n) => [n.id, n]));
    const workloadById = new Map(this.cluster.workloads.map((w) => [w.id, w]));

    // 4a. Detect cells whose Locket presence has expired -> mark Suspect & auction UNCLAIMED replacements.
    for (const pres of this.presences.values()) {
      if (!pres.expired || pres.missingDetectedByBbs) continue;
      pres.missingDetectedByBbs = true;

      const deadCell = nodeById.get(pres.cellId);
      if (!deadCell) continue;

      const orphaned = this.getPods().filter(
        (p) =>
          p.nodeId === deadCell.id &&
          !p.suspect &&
          (p.phase === "running" || p.phase === "starting"),
      );

      // Sort larger apps first so deterministic placement matches our bin-packing invariant.
      orphaned.sort((a, b) => {
        const wa = workloadById.get(a.workloadId);
        const wb = workloadById.get(b.workloadId);
        const ma = wa ? instanceMemoryGiB(wa) : 0;
        const mb = wb ? instanceMemoryGiB(wb) : 0;
        if (Math.abs(mb - ma) > 1e-6) return mb - ma;
        return a.id.localeCompare(b.id);
      });

      let placedCount = 0;
      let unclaimedCount = 0;

      for (const oldPod of orphaned) {
        // Mark old instance Suspect (phase stays unchanged per facts §1).
        oldPod.suspect = true;
        const wl = workloadById.get(oldPod.workloadId);
        if (!wl) continue;

        this.replaceSeq++;
        const repId = `${wl.id}-r${this.replaceSeq}`;
        const target = this.selectDiegoCellForAuction(wl);

        if (target) {
          placedCount++;
          const repPod: DiegoPod = {
            id: repId,
            workloadId: wl.id,
            nodeId: target.id,
            phase: "starting",
            remainingSeconds: this.timings.appStartSeconds,
            instanceIndex: oldPod.instanceIndex,
            sinceSimSeconds: at,
            replacesSuspectPodId: oldPod.id,
          };
          this.cluster.pods.push(repPod);
          recomputeDiegoClusterState(this.cluster);
          events.push({ type: "pod-scheduled", at, podId: repId, toNodeId: target.id });
        } else {
          unclaimedCount++;
          this.auctionFailuresTotal++;
          const repPod: DiegoPod = {
            id: repId,
            workloadId: wl.id,
            nodeId: null,
            phase: "pending",
            remainingSeconds: 0,
            reason: "insufficient resources: memory",
            instanceIndex: oldPod.instanceIndex,
            sinceSimSeconds: at,
            unclaimedSince: at,
            replacesSuspectPodId: oldPod.id,
          };
          this.cluster.pods.push(repPod);
          events.push({ type: "pod-pending", at, podId: repId });
          this.cb.onAuctionFailed?.(repPod, false, at, events);
        }
      }

      if (orphaned.length > 0) {
        this.cb.onMissingCellDetected?.(deadCell, placedCount, unclaimedCount, at, events);
      }
    }

    // 4b. Re-auction stale UNCLAIMED replacements (>= 30 s old: `stale-unclaimed-lrp`).
    for (const pod of this.getPods()) {
      if (pod.phase !== "pending") continue;
      const unclaimedAt = pod.unclaimedSince ?? pod.sinceSimSeconds;
      if (at - unclaimedAt < this.timings.staleUnclaimedAgeSeconds - 1e-6) continue;

      const wl = workloadById.get(pod.workloadId);
      if (!wl) continue;
      const target = this.selectDiegoCellForAuction(wl);
      if (target) {
        pod.nodeId = target.id;
        pod.phase = "starting";
        pod.remainingSeconds = this.timings.appStartSeconds;
        pod.sinceSimSeconds = at;
        delete pod.reason;
        delete pod.unclaimedSince;
        recomputeDiegoClusterState(this.cluster);
        events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: target.id });
        this.cb.onStaleUnclaimedPlaced?.(pod, target, at, events);
      } else {
        this.auctionFailuresTotal++;
        this.cb.onAuctionFailed?.(pod, true, at, events);
      }
    }

    // 4c. Issue delayed crash restarts (crash >= 3 are issued on convergence passes).
    for (const pod of this.getPods()) {
      if (
        pod.phase === "crashed" &&
        pod.restartAtSimSeconds !== undefined &&
        at >= pod.restartAtSimSeconds - 1e-6
      ) {
        pod.phase = "starting";
        pod.remainingSeconds = pod.crashAfterStartSeconds ?? 5;
        pod.sinceSimSeconds = at;
        delete pod.restartAtSimSeconds;
        if (pod.nodeId) {
          events.push({ type: "pod-scheduled", at, podId: pod.id, toNodeId: pod.nodeId });
        }
        this.cb.onAppInstanceRestartedFromBackoff?.(pod, at, events);
      }
    }
  }

  private triggerSingleInstanceCrash(pod: DiegoPod, at: number, events: SimEvent[]): void {
    const wl = this.cluster.workloads.find((w) => w.id === pod.workloadId);
    const nextCount = (pod.crashCount ?? 0) + 1;
    pod.phase = "crashed";
    pod.crashCount = nextCount;
    pod.sinceSimSeconds = at;
    pod.remainingSeconds = 0;
    pod.crashAfterStartSeconds = 5;
    delete pod.runningSince;

    const backoff = computeCrashBackoffSeconds(nextCount, this.timings);
    if (backoff !== undefined) {
      pod.restartAtSimSeconds = at + backoff;
    } else {
      delete pod.restartAtSimSeconds;
    }

    events.push({
      type: "pod-crashed",
      at,
      podId: pod.id,
      nodeId: pod.nodeId,
      crashCount: nextCount,
    });

    const record: AppCrashEventRecord = {
      at,
      workloadId: pod.workloadId,
      appName: wl?.name ?? pod.workloadId,
      instanceIndex: pod.instanceIndex,
      cellId: pod.nodeId ?? "diego_cell-0",
      exitDescription: "APP/PROC/WEB: Exited with status 1",
    };
    this.crashEvents.push(record);
    this.cb.onAppInstanceCrashed?.(record, nextCount, backoff, at, events);
  }

  getMetrics(): DiegoMetrics {
    let presentCells = 0;
    let totalMemoryGiB = 0;
    let remainingMemoryGiB = 0;

    for (const node of this.cluster.nodes) {
      if (node.groupId !== "diego_cell") continue;
      const pres = this.presences.get(node.id);
      if (pres?.alive && !pres.expired && node.lifecycle === "ready") {
        presentCells++;
        const cap = node.capacityMemoryGiB ?? node.capacityCpu;
        const used = node.allocatedMemoryGiB ?? node.allocatedCpu;
        totalMemoryGiB += cap;
        remainingMemoryGiB += Math.max(0, cap - used);
      }
    }

    const suspectCellIds = new Set<Id>();
    let lrpsRunning = 0;
    let crashedActualLrps = 0;
    for (const pod of this.getPods()) {
      if (pod.suspect && pod.nodeId) {
        suspectCellIds.add(pod.nodeId);
        continue;
      }
      if (pod.phase === "running") lrpsRunning++;
      if (pod.phase === "crashed") crashedActualLrps++;
    }

    return {
      presentCells,
      activePresences: presentCells,
      suspectCells: suspectCellIds.size,
      lrpsRunning,
      lrpsMissing: 0, // Never rises for a cell loss (facts §1 [derived])
      crashedActualLrps,
      auctioneerLrpAuctionsFailed: this.auctionFailuresTotal,
      capacityRemainingMemoryGiB: roundGiB(remainingMemoryGiB),
      totalMemoryGiB: roundGiB(totalMemoryGiB),
      freeFraction: totalMemoryGiB > 0 ? remainingMemoryGiB / totalMemoryGiB : 0,
    };
  }
}
