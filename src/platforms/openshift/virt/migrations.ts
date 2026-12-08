import {
  type CoreCluster,
  type ExtraResourceReservations,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
} from "../../../core/cluster";
import type { Id, MigrationState, WorkloadState } from "../../../core/contracts";
import type { SeededRng } from "../../../core/rng";
import { selectBestNode } from "../../../core/scheduler";
import {
  formatMigrationCompletionAborted,
  formatMigrationProgressAborted,
  formatUnschedulableTimeout,
  namespaceForWorkload,
  virtLauncherPodName,
} from "./outputFormatters";

export type VmimPhase =
  | "Pending"
  | "Scheduling"
  | "Scheduled"
  | "PreparingTarget"
  | "TargetReady"
  | "Running"
  | "Succeeded"
  | "Failed";

export interface MigrationConfig {
  parallelMigrationsPerCluster: number;
  parallelOutboundMigrationsPerNode: number;
  completionTimeoutPerGiB: number;
  progressTimeout: number;
  allowPostCopy: boolean;
  bandwidthLimitActive: boolean;
  schedulingSeconds: number;
  scheduledSeconds: number;
  preparingTargetSeconds: number;
  targetReadySeconds: number;
  switchoverSeconds: number;
  idleCopyRateGiBPerSec: number;
  unschedulableTimeoutSeconds: number;
}

export interface InternalMigration extends MigrationState {
  phase: VmimPhase;
  phaseElapsed: number;
  runningElapsed: number;
  stalledProgressElapsed: number;
  unschedulableElapsed: number;
  targetPodName: string;
  /** True when the guest VM has high dirty-page rate preventing convergence without post-copy. */
  nonConverging: boolean;
  /** True if post-copy is permitted for this specific migration (e.g. via MigrationPolicy). */
  postCopyEnabled: boolean;
  /** True if this migration's copy rate is artificially frozen (0 progress) to model progressTimeout. */
  frozenCopy: boolean;
}

export interface VmMigrationStats {
  succeededCount: number;
  failedCount: number;
  totalDurationSeconds: number;
  lastFailureReason?: string;
}

export interface MigrationStepCallbacks {
  allowedNodesByWorkload?: Readonly<Record<Id, ReadonlySet<Id>>>;
  onPhaseChange?: (m: InternalMigration, prevPhase: VmimPhase) => void;
  onSucceeded?: (m: InternalMigration) => void;
  onFailed?: (m: InternalMigration) => void;
}

const VMIM_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function generateVmimSuffix(rng: SeededRng): string {
  let out = "";
  for (let i = 0; i < 5; i++) {
    out += VMIM_ALPHABET[rng.int(0, VMIM_ALPHABET.length - 1)]!;
  }
  return out;
}

export function buildVmimName(
  trigger: MigrationState["trigger"],
  rng: SeededRng,
): string {
  const suffix = generateVmimSuffix(rng);
  if (trigger === "evacuation") return `kubevirt-evacuation-${suffix}`;
  if (trigger === "workload-update") return `kubevirt-workload-update-${suffix}`;
  return `kubevirt-migrate-vm-${suffix}`;
}

/**
 * Exact KubeVirt completion timeout formula (docs/openshift-virt-facts.md §3):
 * ScaledValue(resource.Giga) rounds decimal GB up, then multiplies by completionTimeoutPerGiB.
 * Example: 64 GiB = 68.719 GB -> 69 -> 69 * 150 = 10350 s.
 */
export function computeScaledDecimalGB(memoryGiB: number): number {
  return Math.max(1, Math.ceil((memoryGiB * 1024 * 1024 * 1024) / 1_000_000_000));
}

export function computeCompletionTimeoutSeconds(
  memoryGiB: number,
  completionTimeoutPerGiB: number,
): number {
  return computeScaledDecimalGB(memoryGiB) * completionTimeoutPerGiB;
}

const IN_FLIGHT_PHASES: ReadonlySet<VmimPhase> = new Set([
  "Scheduling",
  "Scheduled",
  "PreparingTarget",
  "TargetReady",
  "Running",
]);

const RESERVING_TARGET_PHASES: ReadonlySet<VmimPhase> = new Set([
  "Scheduled",
  "PreparingTarget",
  "TargetReady",
  "Running",
]);

export class MigrationController {
  readonly migrations: InternalMigration[] = [];
  readonly statsByWorkload = new Map<Id, VmMigrationStats>();
  readonly postCopyWorkloadIds = new Set<Id>();
  readonly nonConvergingWorkloadIds = new Set<Id>();
  readonly frozenCopyWorkloadIds = new Set<Id>();
  private nextId = 1;

  constructor(private readonly rng: SeededRng) {}

  getActiveForWorkload(workloadId: Id): InternalMigration | undefined {
    return this.migrations.find(
      (m) => m.workloadId === workloadId && m.phase !== "Succeeded" && m.phase !== "Failed",
    );
  }

  countClusterInFlight(): number {
    return this.migrations.filter((m) => IN_FLIGHT_PHASES.has(m.phase)).length;
  }

  countOutboundInFlight(sourceNodeId: Id): number {
    return this.migrations.filter(
      (m) => m.sourceNodeId === sourceNodeId && IN_FLIGHT_PHASES.has(m.phase),
    ).length;
  }

  countAllActive(): number {
    return this.migrations.filter((m) => m.phase !== "Succeeded" && m.phase !== "Failed").length;
  }

  computeTargetReservations(cluster: CoreCluster): ExtraResourceReservations {
    const cpuByNode = new Map<Id, number>();
    const memoryGiBByNode = new Map<Id, number>();
    const workloadById = new Map(cluster.workloads.map((w) => [w.id, w]));

    for (const m of this.migrations) {
      if (!m.targetNodeId || !RESERVING_TARGET_PHASES.has(m.phase)) continue;
      const w = workloadById.get(m.workloadId);
      if (!w) continue;
      cpuByNode.set(m.targetNodeId, (cpuByNode.get(m.targetNodeId) ?? 0) + w.cpuPerReplica);
      if (w.memoryPerReplicaGiB !== undefined) {
        memoryGiBByNode.set(
          m.targetNodeId,
          (memoryGiBByNode.get(m.targetNodeId) ?? 0) + w.memoryPerReplicaGiB,
        );
      }
    }

    return { cpuByNode, memoryGiBByNode };
  }

  createMigration(params: {
    workload: WorkloadState;
    podId: Id;
    sourceNodeId: Id;
    trigger: MigrationState["trigger"];
    at: number;
    config: MigrationConfig;
    cluster: CoreCluster;
  }): InternalMigration {
    const name = buildVmimName(params.trigger, this.rng);
    const targetPodSuffix = generateVmimSuffix(this.rng);
    const id = `vmim-${this.nextId++}`;

    const migration: InternalMigration = {
      id,
      name,
      workloadId: params.workload.id,
      podId: params.podId,
      sourceNodeId: params.sourceNodeId,
      phase: "Pending",
      progress: 0,
      trigger: params.trigger,
      startedAtSimSeconds: params.at,
      phaseElapsed: 0,
      runningElapsed: 0,
      stalledProgressElapsed: 0,
      unschedulableElapsed: 0,
      targetPodName: virtLauncherPodName(params.workload.name, targetPodSuffix),
      nonConverging: this.nonConvergingWorkloadIds.has(params.workload.id),
      postCopyEnabled:
        params.config.allowPostCopy || this.postCopyWorkloadIds.has(params.workload.id),
      frozenCopy: this.frozenCopyWorkloadIds.has(params.workload.id),
    };

    this.migrations.push(migration);
    const pod = params.cluster.pods.find((p) => p.id === params.podId);
    if (pod) {
      pod.migrationId = migration.id;
    }
    if (params.workload.vm) {
      params.workload.vm.status = "Migrating";
    }
    this.pruneHistoryBuffer(params.workload.id);
    return migration;
  }

  cancelMigration(
    workloadId: Id,
    at: number,
    cluster: CoreCluster,
    onFailed?: (m: InternalMigration) => void,
  ): InternalMigration | undefined {
    const active = this.getActiveForWorkload(workloadId);
    if (!active) return undefined;
    this.failMigration(active, "Migration failed due to being canceled", at, cluster, onFailed);
    return active;
  }

  step(
    dt: number,
    at: number,
    cluster: CoreCluster,
    config: MigrationConfig,
    callbacks: MigrationStepCallbacks = {},
  ): void {
    const workloadById = new Map(cluster.workloads.map((w) => [w.id, w]));

    // 1. Promote Pending migrations into Scheduling respecting 2-per-node and 5-per-cluster limits.
    for (const m of this.migrations) {
      if (m.phase !== "Pending") continue;
      if (this.countClusterInFlight() >= config.parallelMigrationsPerCluster) break;
      if (this.countOutboundInFlight(m.sourceNodeId) >= config.parallelOutboundMigrationsPerNode) {
        continue;
      }
      this.transitionPhase(m, "Scheduling", callbacks.onPhaseChange);
    }

    // 2. Step each in-flight migration through exact KubeVirt phases.
    for (const m of this.migrations) {
      if (!IN_FLIGHT_PHASES.has(m.phase)) continue;
      const workload = workloadById.get(m.workloadId);
      const pod = cluster.pods.find((p) => p.id === m.podId);
      if (!workload || !pod || pod.nodeId !== m.sourceNodeId || pod.phase !== "running") {
        this.failMigration(
          m,
          "source node reported migration failed",
          at,
          cluster,
          callbacks.onFailed,
        );
        continue;
      }

      // Refresh live post-copy policy toggle (e.g. player just added MigrationPolicy).
      m.postCopyEnabled = config.allowPostCopy || this.postCopyWorkloadIds.has(m.workloadId);
      m.nonConverging = this.nonConvergingWorkloadIds.has(m.workloadId);
      m.frozenCopy = this.frozenCopyWorkloadIds.has(m.workloadId);

      switch (m.phase) {
        case "Scheduling": {
          // Ensure reservations reflect already-scheduled targets before picking a node.
          recomputeNodeAllocations(cluster, this.computeTargetReservations(cluster));
          const allowedNodeIds = callbacks.allowedNodesByWorkload?.[workload.id];
          const target = selectBestNode(workload, cluster, this.rng, {
            excludeNodeIds: new Set([m.sourceNodeId]),
            ...(allowedNodeIds ? { allowedNodeIds } : {}),
          });

          if (!target) {
            m.unschedulableElapsed += dt;
            if (m.unschedulableElapsed >= config.unschedulableTimeoutSeconds - 1e-6) {
              const ns = namespaceForWorkload(workload.id);
              this.failMigration(
                m,
                formatUnschedulableTimeout(ns, m.targetPodName),
                at,
                cluster,
                callbacks.onFailed,
              );
            }
            break;
          }

          m.unschedulableElapsed = 0;
          m.phaseElapsed += dt;
          if (m.phaseElapsed >= config.schedulingSeconds - 1e-6) {
            m.targetNodeId = target.id;
            this.transitionPhase(m, "Scheduled", callbacks.onPhaseChange);
            recomputeNodeAllocations(cluster, this.computeTargetReservations(cluster));
          }
          break;
        }

        case "Scheduled": {
          m.phaseElapsed += dt;
          if (m.phaseElapsed >= config.scheduledSeconds - 1e-6) {
            this.transitionPhase(m, "PreparingTarget", callbacks.onPhaseChange);
          }
          break;
        }

        case "PreparingTarget": {
          m.phaseElapsed += dt;
          if (m.phaseElapsed >= config.preparingTargetSeconds - 1e-6) {
            this.transitionPhase(m, "TargetReady", callbacks.onPhaseChange);
          }
          break;
        }

        case "TargetReady": {
          m.phaseElapsed += dt;
          if (m.phaseElapsed >= config.targetReadySeconds - 1e-6) {
            this.transitionPhase(m, "Running", callbacks.onPhaseChange);
          }
          break;
        }

        case "Running": {
          m.runningElapsed += dt;
          const memGiB = Math.max(1, workload.memoryPerReplicaGiB ?? 4);
          const completionTimeout = computeCompletionTimeoutSeconds(
            memGiB,
            config.completionTimeoutPerGiB,
          );

          if (m.frozenCopy) {
            m.stalledProgressElapsed += dt;
            if (m.stalledProgressElapsed >= config.progressTimeout - 1e-6) {
              this.failMigration(
                m,
                formatMigrationProgressAborted(config.progressTimeout),
                at,
                cluster,
                callbacks.onFailed,
              );
            }
            break;
          }

          if (m.nonConverging && !m.postCopyEnabled) {
            // Busy VM: memory copies up to ~75% then oscillates between 0.68 and 0.84 as pages dirty.
            if (m.progress < 0.72) {
              const rate = config.bandwidthLimitActive
                ? config.idleCopyRateGiBPerSec * 0.65
                : config.idleCopyRateGiBPerSec;
              m.progress = Math.min(0.75, m.progress + (rate * dt) / memGiB);
            } else {
              // Gentle oscillation keeps progress changing (dirty-page re-copy) until completionTimeout.
              m.progress = 0.76 + 0.08 * Math.sin(m.runningElapsed / 45);
            }

            if (m.runningElapsed >= completionTimeout - 1e-6) {
              this.failMigration(
                m,
                formatMigrationCompletionAborted(completionTimeout),
                at,
                cluster,
                callbacks.onFailed,
              );
            }
            break;
          }

          // Normal convergence (or post-copy switchover enabled for a busy VM).
          const effectiveRate =
            m.nonConverging && m.postCopyEnabled
              ? config.idleCopyRateGiBPerSec * 0.8
              : config.bandwidthLimitActive
                ? config.idleCopyRateGiBPerSec * 0.8
                : config.idleCopyRateGiBPerSec;
          const copySeconds = Math.max(4, memGiB / Math.max(0.1, effectiveRate)) + config.switchoverSeconds;
          m.progress = Math.min(1, m.progress + dt / copySeconds);

          if (m.progress >= 1 - 1e-6) {
            this.succeedMigration(m, workload, pod, at, cluster, callbacks.onSucceeded);
          }
          break;
        }
      }
    }

    recomputeNodeAllocations(cluster, this.computeTargetReservations(cluster));
    recomputeWorkloadAvailability(cluster);
  }

  private transitionPhase(
    m: InternalMigration,
    next: VmimPhase,
    onPhaseChange?: (m: InternalMigration, prev: VmimPhase) => void,
  ): void {
    const prev = m.phase;
    m.phase = next;
    m.phaseElapsed = 0;
    onPhaseChange?.(m, prev);
  }

  private succeedMigration(
    m: InternalMigration,
    workload: WorkloadState,
    pod: CoreCluster["pods"][number],
    at: number,
    cluster: CoreCluster,
    onSucceeded?: (m: InternalMigration) => void,
  ): void {
    m.phase = "Succeeded";
    m.progress = 1;
    m.finishedAtSimSeconds = at;

    if (m.targetNodeId) {
      pod.nodeId = m.targetNodeId;
    }
    pod.migrationId = undefined;

    if (workload.vm) {
      workload.vm.status = "Running";
      workload.vm.migrationsLast24h = (workload.vm.migrationsLast24h ?? 0) + 1;
      if (m.trigger === "workload-update") {
        workload.vm.launcherOutdated = false;
      }
    }

    const stats = this.statsByWorkload.get(workload.id) ?? {
      succeededCount: 0,
      failedCount: 0,
      totalDurationSeconds: 0,
    };
    stats.succeededCount += 1;
    stats.totalDurationSeconds += Math.max(0, at - m.startedAtSimSeconds);
    this.statsByWorkload.set(workload.id, stats);

    recomputeNodeAllocations(cluster, this.computeTargetReservations(cluster));
    recomputeWorkloadAvailability(cluster);
    this.pruneHistoryBuffer(workload.id);
    onSucceeded?.(m);
  }

  private failMigration(
    m: InternalMigration,
    reason: string,
    at: number,
    cluster: CoreCluster,
    onFailed?: (m: InternalMigration) => void,
  ): void {
    m.phase = "Failed";
    m.finishedAtSimSeconds = at;
    m.failureReason = reason;

    const pod = cluster.pods.find((p) => p.id === m.podId);
    if (pod && pod.migrationId === m.id) {
      pod.migrationId = undefined;
    }
    const workload = cluster.workloads.find((w) => w.id === m.workloadId);
    if (workload?.vm && pod?.phase === "running") {
      workload.vm.status = "Running";
    }

    const stats = this.statsByWorkload.get(m.workloadId) ?? {
      succeededCount: 0,
      failedCount: 0,
      totalDurationSeconds: 0,
    };
    stats.failedCount += 1;
    stats.lastFailureReason = reason;
    this.statsByWorkload.set(m.workloadId, stats);

    recomputeNodeAllocations(cluster, this.computeTargetReservations(cluster));
    this.pruneHistoryBuffer(m.workloadId);
    onFailed?.(m);
  }

  /**
   * Keeps only the 5 most recent failed attempts per VMI (docs/openshift-virt-facts.md §3:
   * "Only the five most recent attempts are held in a buffer") and caps total finished history
   * so snapshot.migrations stays clean and readable.
   */
  private pruneHistoryBuffer(workloadId: Id): void {
    const failedForVm = this.migrations.filter(
      (m) => m.workloadId === workloadId && m.phase === "Failed",
    );
    if (failedForVm.length > 5) {
      const toDrop = new Set(failedForVm.slice(0, failedForVm.length - 5).map((m) => m.id));
      for (let i = this.migrations.length - 1; i >= 0; i--) {
        if (toDrop.has(this.migrations[i]!.id)) {
          this.migrations.splice(i, 1);
        }
      }
    }

    const maxFinishedTotal = 28;
    const finished = this.migrations.filter(
      (m) => m.phase === "Succeeded" || m.phase === "Failed",
    );
    if (finished.length > maxFinishedTotal) {
      const toDrop = new Set(
        finished.slice(0, finished.length - maxFinishedTotal).map((m) => m.id),
      );
      for (let i = this.migrations.length - 1; i >= 0; i--) {
        if (toDrop.has(this.migrations[i]!.id)) {
          this.migrations.splice(i, 1);
        }
      }
    }
  }

  snapshotMigrations(): MigrationState[] {
    return this.migrations.map((m) => {
      const out: MigrationState = {
        id: m.id,
        name: m.name,
        workloadId: m.workloadId,
        podId: m.podId,
        sourceNodeId: m.sourceNodeId,
        phase: m.phase,
        progress: Number(m.progress.toFixed(3)),
        trigger: m.trigger,
        startedAtSimSeconds: m.startedAtSimSeconds,
      };
      if (m.targetNodeId !== undefined) out.targetNodeId = m.targetNodeId;
      if (m.finishedAtSimSeconds !== undefined) out.finishedAtSimSeconds = m.finishedAtSimSeconds;
      if (m.failureReason !== undefined) out.failureReason = m.failureReason;
      return out;
    });
  }
}
