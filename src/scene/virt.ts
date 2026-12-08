import * as THREE from "three";
import {
  STATUS_COLORS,
  WORKLOAD_PALETTE,
  type ClusterSnapshot,
  type Id,
  type MigrationState,
  type NodeState,
  type PodState,
  type WorkloadState,
} from "../core/contracts";
import {
  POD_SHELF_THICKNESS,
  SERVER_FRONT_Z,
  clamp,
  computeVisualDurations,
  type DatacenterLayout,
  type ServerPlacement,
} from "./layout";

// ---------------------------------------------------------------------------
// Guest VM tile & live migration geometry constants (world units)
// ---------------------------------------------------------------------------

/** Width of the front Guest VM shelf ledge on a bare-metal worker server (< RACK_SPACING = 2.38). */
export const GUEST_VM_SHELF_WIDTH = 2.16;
export const GUEST_VM_SHELF_DEPTH = 0.21;
export const GUEST_VM_SHELF_THICKNESS = 0.02;

/** Guest VM tile dimensions (visibly larger than POD_SIZE = 0.185 cubes, never clipping lower servers). */
export const GUEST_VM_HEIGHT = 0.265;
export const GUEST_VM_DEPTH = 0.14;
export const GUEST_VM_MIN_WIDTH = 0.26;
export const GUEST_VM_MAX_WIDTH = 0.56;
export const GUEST_VM_GAP_X = 0.045;
export const GUEST_VM_Z = SERVER_FRONT_Z + 0.46;

/** Vertical offset from server.shelfCenterY to the top of a Guest VM tile. */
export const GUEST_VM_TOP_GAP_BELOW_POD_SHELF = 0.012;

/** Migration beam visual styling constants. */
export const MIGRATION_BEAM_SEGMENTS = 18;
export const MIGRATION_BEAM_CORE_RADIUS = 0.019;
export const MIGRATION_BEAM_GLOW_RADIUS = 0.044;

export const VIRT_COLORS = {
  launcherBorder: "#64748b",
  launcherOutdatedBorder: "#f59e0b",
  migrationBeam: "#22d3ee",
  migrationPrepBeam: "#38bdf8",
  migrationSuccess: "#34d399",
  migrationFailed: "#ef4444",
  padlockIdle: "#f59e0b",
  padlockBlocked: "#ef4444",
  queuedClock: "#38bdf8",
  bootSpinner: "#60a5fa",
  stoppedDim: "#1f2937",
} as const;

// ---------------------------------------------------------------------------
// Detection & classification helpers
// ---------------------------------------------------------------------------

export function hasGuestVmWorkloads(
  snapshot: Pick<ClusterSnapshot, "workloads" | "migrations"> | null | undefined,
): boolean {
  if (!snapshot) return false;
  if (snapshot.workloads.some((w) => Boolean(w.vm))) return true;
  if (snapshot.migrations && snapshot.migrations.length > 0) return true;
  return false;
}

export function getGuestVmWorkloadIds(
  snapshot: Pick<ClusterSnapshot, "workloads"> | null | undefined,
): Set<Id> {
  const ids = new Set<Id>();
  if (!snapshot) return ids;
  for (const wl of snapshot.workloads) {
    if (wl.vm) {
      ids.add(wl.id);
    }
  }
  return ids;
}

export type MigrationPhaseCategory =
  | "queued"
  | "active-prep"
  | "running"
  | "succeeded"
  | "failed"
  | "other";

export function classifyMigrationPhase(phase: string): MigrationPhaseCategory {
  const norm = phase.trim().toLowerCase();
  if (norm === "pending") return "queued";
  if (
    norm === "scheduling" ||
    norm === "scheduled" ||
    norm === "preparingtarget" ||
    norm === "targetready"
  ) {
    return "active-prep";
  }
  if (norm === "running") return "running";
  if (norm === "succeeded") return "succeeded";
  if (norm === "failed") return "failed";
  return "other";
}

export function isMigrationActive(migration: MigrationState): boolean {
  const cat = classifyMigrationPhase(migration.phase);
  return cat === "queued" || cat === "active-prep" || cat === "running";
}

/**
 * True when a migration should render a glowing beam + translucent target copy
 * on `targetNodeId` (active phase and target server has been assigned).
 */
export function hasActiveMigrationBeam(migration: MigrationState): boolean {
  if (!migration.targetNodeId) return false;
  const cat = classifyMigrationPhase(migration.phase);
  return cat === "active-prep" || cat === "running";
}

/**
 * True when a migration is waiting in line (Pending, or Scheduling before a target
 * server is assigned) and should show the queued clock badge on its source VM tile.
 */
export function isMigrationQueued(migration: MigrationState): boolean {
  const cat = classifyMigrationPhase(migration.phase);
  if (cat === "queued") return true;
  if (cat === "active-prep" && !migration.targetNodeId) return true;
  return false;
}

/**
 * Target ghost opacity ramps up cleanly as the target pod prepares and copies memory.
 */
export function getMigrationTargetOpacity(migration: MigrationState): number {
  const norm = migration.phase.trim().toLowerCase();
  switch (norm) {
    case "scheduling":
      return 0.24;
    case "scheduled":
      return 0.36;
    case "preparingtarget":
      return 0.50;
    case "targetready":
      return 0.64;
    case "running":
      return 0.56 + clamp(migration.progress, 0, 1) * 0.38;
    default:
      return 0.3;
  }
}

export function formatMigrationPhaseShort(phase: string): string {
  const norm = phase.trim().toLowerCase();
  switch (norm) {
    case "pending":
      return "QUEUED";
    case "scheduling":
      return "SCHEDULING";
    case "scheduled":
      return "SCHEDULED";
    case "preparingtarget":
      return "PREPARING";
    case "targetready":
      return "TARGET READY";
    case "running":
      return "COPYING";
    case "succeeded":
      return "MIGRATED";
    case "failed":
      return "FAILED";
    default:
      return phase.toUpperCase();
  }
}

export function formatGuestOsBadge(guestOs?: string): { label: string; bgHex: string; fgHex: string } {
  const raw = guestOs?.trim() ?? "";
  if (!raw) {
    return { label: "VM", bgHex: "#334155", fgHex: "#f1f5f9" };
  }
  const lower = raw.toLowerCase();
  if (lower.includes("win")) {
    return { label: "WIN", bgHex: "#0369a1", fgHex: "#e0f2fe" };
  }
  if (lower.includes("rhel") || lower.includes("red hat")) {
    return { label: "RHEL", bgHex: "#991b1b", fgHex: "#fee2e2" };
  }
  if (lower.includes("fedora")) {
    return { label: "FED", bgHex: "#1d4ed8", fgHex: "#dbeafe" };
  }
  if (lower.includes("centos")) {
    return { label: "CENT", bgHex: "#6d28d9", fgHex: "#ede9fe" };
  }
  if (lower.includes("ubuntu")) {
    return { label: "UBU", bgHex: "#c2410c", fgHex: "#ffedd5" };
  }
  if (lower.includes("suse") || lower.includes("sles")) {
    return { label: "SLES", bgHex: "#15803d", fgHex: "#dcfce7" };
  }
  if (lower.includes("linux")) {
    return { label: "LNX", bgHex: "#334155", fgHex: "#f1f5f9" };
  }
  const token = raw.split(/\s+/)[0]!.slice(0, 4).toUpperCase();
  return { label: token || "VM", bgHex: "#334155", fgHex: "#f1f5f9" };
}

export function formatMemoryBadge(memoryGiB?: number): string {
  if (memoryGiB === undefined || !Number.isFinite(memoryGiB) || memoryGiB <= 0) {
    return "";
  }
  const rounded = Math.round(memoryGiB);
  return `${rounded}G`;
}

export function formatDowntimeDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) {
    return `${s}s`;
  }
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${mins}m` : `${mins}m${String(rem).padStart(2, "0")}s`;
}

// ---------------------------------------------------------------------------
// Visual state & placement types
// ---------------------------------------------------------------------------

export type GuestVmShutdownState =
  | "running"
  | "stopping"
  | "stopped"
  | "pending"
  | "booting";

export type GuestVmTileKind = "hosted" | "migration-target" | "source-fade";

export interface GuestVmTileVisualState {
  /** Unique key for this rendered tile (`vm:<workloadId>`, `mig-target:<migId>`, `mig-fade:<migId>`). */
  tileKey: string;
  kind: GuestVmTileKind;
  workloadId: Id;
  podId: Id | null;
  nodeId: Id | null; // null when on Pending pad
  name: string;
  colorHex: string;
  osBadge: { label: string; bgHex: string; fgHex: string };
  memoryLabel: string;
  guestOs?: string;
  memoryGiB?: number;
  statusText: string;
  evictionStrategy: string;
  liveMigratable: boolean;
  notMigratableReason?: string;
  notMigratableMessage?: string;
  launcherOutdated: boolean;
  /** True when waiting in the migration concurrency queue (Pending or unscheduled Scheduling). */
  queued: boolean;
  /** True when actively migrating out to a target node. */
  migratingOut: boolean;
  /** Active migration phase (for source or target tiles). */
  migrationPhase?: string;
  /** 0..1 memory-copy progress (shown on target copy and source pill while Running). */
  migrationProgress: number;
  /** True when this VM is blocking a draining node (pulsing red). */
  blockingDrain: boolean;
  /** Shutdown / boot-elsewhere state (only non-"running" when NOT actively live-migrating). */
  shutdownState: GuestVmShutdownState;
  /** Simulated downtime seconds accumulated while stopped/pending/booting. */
  downtimeSeconds: number;
  /** 0..1 opacity for translucent targets and fading source copies. */
  opacity: number;
  /** 0..1 red failure flash intensity after a Failed migration. */
  failedFlash: number;
  /** 0..1 arrival pop flash intensity after a Succeeded migration switchover. */
  arrivalFlash: number;
  /** 0..1 fade progress for departing source ghost copies. */
  fadeProgress: number;
  /** Active migration id if any. */
  migrationId?: Id;
  /** Target node id if migrating. */
  targetNodeId?: Id;
  /** Source node id if migrating. */
  sourceNodeId?: Id;
  /** Failure reason if a migration recently failed. */
  failureReason?: string;
  /** Rich hover tooltip text (includes `notMigratableReason` when non-migratable). */
  tooltipText: string;
}

export interface GuestVmTilePlacement {
  tile: GuestVmTileVisualState;
  center: THREE.Vector3;
  width: number;
  height: number;
  depth: number;
  onPendingPad: boolean;
}

export interface GuestVmShelfPlacement {
  serverId: Id;
  rackId: Id;
  centerX: number;
  trayCenterY: number;
  trayCenterZ: number;
  width: number;
  depth: number;
  tileCenterY: number;
}

export interface MigrationBeamVisual {
  migrationId: Id;
  workloadId: Id;
  colorHex: string;
  sourceNodeId: Id;
  targetNodeId: Id;
  phase: string;
  phaseCategory: MigrationPhaseCategory;
  progress: number;
  /** 0..1 red failure fade strength when this is a briefly flashing Failed beam. */
  failedFade: number;
  p0: THREE.Vector3;
  p1: THREE.Vector3;
  p2: THREE.Vector3;
  p3: THREE.Vector3;
  laneIndex: number;
}

export interface GuestVmSceneFrame {
  hasGuestVms: boolean;
  shelves: GuestVmShelfPlacement[];
  tiles: GuestVmTilePlacement[];
  beams: MigrationBeamVisual[];
}

// ---------------------------------------------------------------------------
// Stateful real-time tracker (reconciles snapshot.migrations & VM downtime)
// ---------------------------------------------------------------------------

interface SourceFadeEntry {
  migrationId: Id;
  workloadId: Id;
  sourceNodeId: Id;
  targetNodeId: Id;
  startRealTime: number;
  duration: number;
}

interface FailedBeamFlashEntry {
  migrationId: Id;
  workloadId: Id;
  sourceNodeId: Id;
  targetNodeId?: Id;
  colorHex: string;
  failureReason?: string;
  startRealTime: number;
  duration: number;
}

interface ArrivalFlashEntry {
  workloadId: Id;
  startRealTime: number;
  duration: number;
}

export class GuestVmAnimationTracker {
  private realTime = 0;
  private playbackSpeed = 1;
  private lastSimSeconds = -1;

  private lastMigrationPhase = new Map<Id, string>();
  private lastVmNodeId = new Map<Id, Id>();
  private shutdownSinceSimSeconds = new Map<Id, number>();

  private sourceFades = new Map<Id, SourceFadeEntry>();
  private failedFlashes = new Map<Id, FailedBeamFlashEntry>();
  private failedFlashByWorkload = new Map<Id, { until: number; duration: number; reason?: string }>();
  private arrivalFlashByWorkload = new Map<Id, ArrivalFlashEntry>();
  private drainBlockedWorkloads = new Map<string, number>(); // key `${nodeId}|${workloadId}` -> untilRealTime

  setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = Number.isFinite(speed) ? Math.max(1, speed) : 1;
  }

  getRealTime(): number {
    return this.realTime;
  }

  reset(): void {
    this.lastSimSeconds = -1;
    this.lastMigrationPhase.clear();
    this.lastVmNodeId.clear();
    this.shutdownSinceSimSeconds.clear();
    this.sourceFades.clear();
    this.failedFlashes.clear();
    this.failedFlashByWorkload.clear();
    this.arrivalFlashByWorkload.clear();
    this.drainBlockedWorkloads.clear();
  }

  recordDrainBlocked(nodeId: Id, workloadId: Id): void {
    const durations = computeVisualDurations(this.playbackSpeed);
    const key = `${nodeId}|${workloadId}`;
    this.drainBlockedWorkloads.set(key, this.realTime + durations.drainPulseSeconds * 3.0);
  }

  syncSnapshot(snapshot: ClusterSnapshot): void {
    const isFirstSnapshot = this.lastSimSeconds < 0;
    const isRewind =
      !isFirstSnapshot && snapshot.simSeconds + 0.001 < this.lastSimSeconds;
    if (isRewind) {
      this.reset();
    }
    this.lastSimSeconds = snapshot.simSeconds;

    if (!hasGuestVmWorkloads(snapshot)) {
      return;
    }

    const durations = computeVisualDurations(this.playbackSpeed);
    const fadeDuration = clamp(durations.podFlightSeconds * 0.9, 0.35, 1.1);
    const failDuration = clamp(durations.drainPulseSeconds * 1.4, 0.55, 1.5);
    const arrivalDuration = clamp(durations.readyFlashSeconds, 0.3, 0.9);

    const workloadById = new Map<Id, WorkloadState>();
    for (const wl of snapshot.workloads) {
      if (wl.vm) {
        workloadById.set(wl.id, wl);
      }
    }

    // 1. Track migration transitions (Succeeded -> snap + source fade; Failed -> red flash)
    const migrations = snapshot.migrations ?? [];
    const activeMigrationByWorkload = new Map<Id, MigrationState>();
    for (const mig of migrations) {
      if (isMigrationActive(mig)) {
        const existing = activeMigrationByWorkload.get(mig.workloadId);
        if (!existing || mig.startedAtSimSeconds >= existing.startedAtSimSeconds) {
          activeMigrationByWorkload.set(mig.workloadId, mig);
        }
      }

      const prevPhase = this.lastMigrationPhase.get(mig.id);
      const currCat = classifyMigrationPhase(mig.phase);
      const prevCat = prevPhase ? classifyMigrationPhase(prevPhase) : null;

      if (!isFirstSnapshot && !isRewind) {
        if (currCat === "succeeded" && prevCat !== "succeeded") {
          if (mig.targetNodeId && mig.sourceNodeId !== mig.targetNodeId) {
            this.sourceFades.set(mig.id, {
              migrationId: mig.id,
              workloadId: mig.workloadId,
              sourceNodeId: mig.sourceNodeId,
              targetNodeId: mig.targetNodeId,
              startRealTime: this.realTime,
              duration: fadeDuration,
            });
          }
          this.arrivalFlashByWorkload.set(mig.workloadId, {
            workloadId: mig.workloadId,
            startRealTime: this.realTime,
            duration: arrivalDuration,
          });
        } else if (currCat === "failed" && prevCat !== "failed") {
          const wl = workloadById.get(mig.workloadId);
          const colorHex = resolveWorkloadColor(wl);
          this.failedFlashes.set(mig.id, {
            migrationId: mig.id,
            workloadId: mig.workloadId,
            sourceNodeId: mig.sourceNodeId,
            targetNodeId: mig.targetNodeId,
            colorHex,
            failureReason: mig.failureReason,
            startRealTime: this.realTime,
            duration: failDuration,
          });
          this.failedFlashByWorkload.set(mig.workloadId, {
            until: this.realTime + failDuration,
            duration: failDuration,
            reason: mig.failureReason,
          });
        }
      }

      this.lastMigrationPhase.set(mig.id, mig.phase);
    }

    // 2. Track per-VM last known node & shutdown/boot downtime
    const podByWorkload = new Map<Id, PodState>();
    for (const pod of snapshot.pods) {
      if (workloadById.has(pod.workloadId)) {
        podByWorkload.set(pod.workloadId, pod);
      }
    }

    for (const wl of workloadById.values()) {
      const pod = podByWorkload.get(wl.id);
      if (pod?.nodeId && pod.phase !== "pending") {
        this.lastVmNodeId.set(wl.id, pod.nodeId);
      }

      const hasActiveMig = activeMigrationByWorkload.has(wl.id);
      const shutdownState = classifyVmShutdownState(wl, pod, hasActiveMig);
      if (shutdownState === "running") {
        this.shutdownSinceSimSeconds.delete(wl.id);
      } else if (!this.shutdownSinceSimSeconds.has(wl.id)) {
        this.shutdownSinceSimSeconds.set(wl.id, snapshot.simSeconds);
      }
    }
  }

  step(dtReal: number): void {
    const dt = clamp(Number.isFinite(dtReal) ? dtReal : 0, 0, 0.1);
    this.realTime += dt;

    // Expire completed transient effects
    for (const [id, entry] of [...this.sourceFades]) {
      if (this.realTime - entry.startRealTime >= entry.duration) {
        this.sourceFades.delete(id);
      }
    }
    for (const [id, entry] of [...this.failedFlashes]) {
      if (this.realTime - entry.startRealTime >= entry.duration) {
        this.failedFlashes.delete(id);
      }
    }
    for (const [wlId, entry] of [...this.failedFlashByWorkload]) {
      if (entry.until <= this.realTime) {
        this.failedFlashByWorkload.delete(wlId);
      }
    }
    for (const [wlId, entry] of [...this.arrivalFlashByWorkload]) {
      if (this.realTime - entry.startRealTime >= entry.duration) {
        this.arrivalFlashByWorkload.delete(wlId);
      }
    }
    for (const [key, until] of [...this.drainBlockedWorkloads]) {
      if (until <= this.realTime) {
        this.drainBlockedWorkloads.delete(key);
      }
    }
  }

  buildFrame(
    snapshot: ClusterSnapshot,
    layout: DatacenterLayout,
  ): GuestVmSceneFrame {
    if (!hasGuestVmWorkloads(snapshot)) {
      return { hasGuestVms: false, shelves: [], tiles: [], beams: [] };
    }

    const nodeById = new Map<Id, NodeState>(snapshot.nodes.map((n) => [n.id, n]));
    const workloadById = new Map<Id, WorkloadState>();
    const vmWorkloads: WorkloadState[] = [];
    for (const wl of snapshot.workloads) {
      if (wl.vm) {
        workloadById.set(wl.id, wl);
        vmWorkloads.push(wl);
      }
    }

    // Map each VM workload to its pod (preferring non-terminating/running pod if duplicates exist)
    const podByWorkload = new Map<Id, PodState>();
    for (const pod of snapshot.pods) {
      if (!workloadById.has(pod.workloadId)) continue;
      const prev = podByWorkload.get(pod.workloadId);
      if (!prev || (prev.phase === "terminating" && pod.phase !== "terminating")) {
        podByWorkload.set(pod.workloadId, pod);
      }
    }

    // Index migrations: active migration per workload, and migration by id
    const migrations = snapshot.migrations ?? [];
    const migrationById = new Map<Id, MigrationState>(
      migrations.map((m) => [m.id, m]),
    );
    const activeMigrationByWorkload = new Map<Id, MigrationState>();
    for (const mig of migrations) {
      if (!isMigrationActive(mig)) continue;
      const prev = activeMigrationByWorkload.get(mig.workloadId);
      if (!prev || mig.startedAtSimSeconds >= prev.startedAtSimSeconds) {
        activeMigrationByWorkload.set(mig.workloadId, mig);
      }
    }

    // Bucket tiles by serverId (or Pending pad) so hosted VMs, target ghosts, and fading sources never overlap
    const tilesByServer = new Map<Id, GuestVmTileVisualState[]>();
    const pendingTiles: GuestVmTileVisualState[] = [];

    const pushToServer = (serverId: Id, tile: GuestVmTileVisualState) => {
      let list = tilesByServer.get(serverId);
      if (!list) {
        list = [];
        tilesByServer.set(serverId, list);
      }
      list.push(tile);
    };

    // 1. Hosted Guest VM tiles (one per VM workload)
    for (const wl of vmWorkloads) {
      const vm = wl.vm!;
      const pod = podByWorkload.get(wl.id);
      const linkedMig =
        (pod?.migrationId ? migrationById.get(pod.migrationId) : undefined) ??
        activeMigrationByWorkload.get(wl.id);
      const activeMig =
        linkedMig && isMigrationActive(linkedMig)
          ? linkedMig
          : activeMigrationByWorkload.get(wl.id);

      const isPending = Boolean(pod && (!pod.nodeId || pod.phase === "pending"));
      const hostNodeId: Id | null = isPending
        ? null
        : pod?.nodeId ?? this.lastVmNodeId.get(wl.id) ?? null;

      const hostNode = hostNodeId ? nodeById.get(hostNodeId) : undefined;
      const colorHex = resolveWorkloadColor(wl);
      const osBadge = formatGuestOsBadge(vm.guestOs);
      const memoryLabel = formatMemoryBadge(wl.memoryPerReplicaGiB);

      const migratingOut = Boolean(activeMig && hasActiveMigrationBeam(activeMig));
      const queued = Boolean(activeMig && isMigrationQueued(activeMig));

      const shutdownState = classifyVmShutdownState(
        wl,
        pod,
        Boolean(activeMig),
      );
      const sinceSec = this.shutdownSinceSimSeconds.get(wl.id);
      const downtimeSeconds =
        shutdownState === "running" || sinceSec === undefined
          ? 0
          : Math.max(0, snapshot.simSeconds - sinceSec);

      // Blocked drain check: explicit drain-blocked event OR draining node with non-migratable LiveMigrate VM
      const blockEventKey = hostNodeId ? `${hostNodeId}|${wl.id}` : "";
      const hasDrainBlockEvent =
        Boolean(blockEventKey) &&
        (this.drainBlockedWorkloads.get(blockEventKey) ?? 0) > this.realTime;
      const implicitDrainBlock = Boolean(
        hostNode &&
          hostNode.lifecycle === "draining" &&
          !vm.liveMigratable &&
          vm.evictionStrategy === "LiveMigrate" &&
          shutdownState === "running",
      );
      const blockingDrain = hasDrainBlockEvent || implicitDrainBlock;

      const failEntry = this.failedFlashByWorkload.get(wl.id);
      const failedFlash = failEntry
        ? clamp((failEntry.until - this.realTime) / Math.max(0.1, failEntry.duration), 0, 1)
        : 0;

      const arrEntry = this.arrivalFlashByWorkload.get(wl.id);
      const arrivalFlash = arrEntry
        ? clamp(1 - (this.realTime - arrEntry.startRealTime) / Math.max(0.1, arrEntry.duration), 0, 1)
        : 0;

      const opacity =
        shutdownState === "stopped" || shutdownState === "stopping"
          ? 0.58
          : shutdownState === "pending"
            ? 0.72
            : 1.0;

      const targetNode = activeMig?.targetNodeId
        ? nodeById.get(activeMig.targetNodeId)
        : undefined;

      const tooltipText = buildGuestVmTooltip({
        wl,
        hostNode,
        targetNode,
        activeMig,
        queued,
        blockingDrain,
        shutdownState,
        downtimeSeconds,
        failureReason: failEntry?.reason,
      });

      const tile: GuestVmTileVisualState = {
        tileKey: `vm:${wl.id}`,
        kind: "hosted",
        workloadId: wl.id,
        podId: pod?.id ?? null,
        nodeId: hostNodeId,
        name: wl.name,
        colorHex,
        osBadge,
        memoryLabel,
        guestOs: vm.guestOs,
        memoryGiB: wl.memoryPerReplicaGiB,
        statusText: vm.status,
        evictionStrategy: vm.evictionStrategy,
        liveMigratable: vm.liveMigratable,
        notMigratableReason: vm.notMigratableReason,
        notMigratableMessage: vm.notMigratableMessage,
        launcherOutdated: Boolean(vm.launcherOutdated),
        queued,
        migratingOut,
        migrationPhase: activeMig?.phase,
        migrationProgress: activeMig ? clamp(activeMig.progress, 0, 1) : 0,
        blockingDrain,
        shutdownState,
        downtimeSeconds,
        opacity,
        failedFlash,
        arrivalFlash,
        fadeProgress: 0,
        migrationId: activeMig?.id,
        sourceNodeId: activeMig?.sourceNodeId,
        targetNodeId: activeMig?.targetNodeId,
        failureReason: failEntry?.reason,
        tooltipText,
      };

      if (hostNodeId && layout.serverById.has(hostNodeId)) {
        pushToServer(hostNodeId, tile);
      } else {
        pendingTiles.push(tile);
      }
    }

    // 2. Translucent migration target copies on target servers
    const activeBeamMigrations: MigrationState[] = [];
    for (const mig of migrations) {
      if (!hasActiveMigrationBeam(mig) || !mig.targetNodeId) continue;
      if (!layout.serverById.has(mig.targetNodeId)) continue;
      const wl = workloadById.get(mig.workloadId);
      if (!wl || !wl.vm) continue;

      activeBeamMigrations.push(mig);

      const vm = wl.vm;
      const colorHex = resolveWorkloadColor(wl);
      const sourceNode = nodeById.get(mig.sourceNodeId);
      const targetNode = nodeById.get(mig.targetNodeId);
      const progress = clamp(mig.progress, 0, 1);
      const phaseShort = formatMigrationPhaseShort(mig.phase);
      const pctSuffix =
        classifyMigrationPhase(mig.phase) === "running"
          ? ` ${Math.round(progress * 100)}%`
          : "";
      const targetTooltip = `${wl.name} (migration target) · ${mig.phase}${pctSuffix} · ${sourceNode?.name ?? mig.sourceNodeId} → ${targetNode?.name ?? mig.targetNodeId}`;

      pushToServer(mig.targetNodeId, {
        tileKey: `mig-target:${mig.id}`,
        kind: "migration-target",
        workloadId: wl.id,
        podId: mig.podId,
        nodeId: mig.targetNodeId,
        name: wl.name,
        colorHex,
        osBadge: formatGuestOsBadge(vm.guestOs),
        memoryLabel: formatMemoryBadge(wl.memoryPerReplicaGiB),
        guestOs: vm.guestOs,
        memoryGiB: wl.memoryPerReplicaGiB,
        statusText: phaseShort,
        evictionStrategy: vm.evictionStrategy,
        liveMigratable: vm.liveMigratable,
        launcherOutdated: false,
        queued: false,
        migratingOut: false,
        migrationPhase: mig.phase,
        migrationProgress: progress,
        blockingDrain: false,
        shutdownState: "running",
        downtimeSeconds: 0,
        opacity: getMigrationTargetOpacity(mig),
        failedFlash: 0,
        arrivalFlash: 0,
        fadeProgress: 0,
        migrationId: mig.id,
        sourceNodeId: mig.sourceNodeId,
        targetNodeId: mig.targetNodeId,
        tooltipText: targetTooltip,
      });
    }

    // 3. Fading source copies right after migration Succeeded
    for (const fade of this.sourceFades.values()) {
      if (!layout.serverById.has(fade.sourceNodeId)) continue;
      const wl = workloadById.get(fade.workloadId);
      if (!wl || !wl.vm) continue;
      const progress = clamp(
        (this.realTime - fade.startRealTime) / Math.max(0.1, fade.duration),
        0,
        1,
      );
      if (progress >= 1) continue;
      const vm = wl.vm;
      pushToServer(fade.sourceNodeId, {
        tileKey: `mig-fade:${fade.migrationId}`,
        kind: "source-fade",
        workloadId: wl.id,
        podId: null,
        nodeId: fade.sourceNodeId,
        name: wl.name,
        colorHex: resolveWorkloadColor(wl),
        osBadge: formatGuestOsBadge(vm.guestOs),
        memoryLabel: formatMemoryBadge(wl.memoryPerReplicaGiB),
        guestOs: vm.guestOs,
        memoryGiB: wl.memoryPerReplicaGiB,
        statusText: "MIGRATED",
        evictionStrategy: vm.evictionStrategy,
        liveMigratable: vm.liveMigratable,
        launcherOutdated: false,
        queued: false,
        migratingOut: false,
        migrationPhase: "Succeeded",
        migrationProgress: 1,
        blockingDrain: false,
        shutdownState: "running",
        downtimeSeconds: 0,
        opacity: 0.72 * (1 - progress),
        failedFlash: 0,
        arrivalFlash: 0,
        fadeProgress: progress,
        migrationId: fade.migrationId,
        sourceNodeId: fade.sourceNodeId,
        targetNodeId: fade.targetNodeId,
        tooltipText: `${wl.name} · migrated off ${fade.sourceNodeId}`,
      });
    }

    // 4. Compute shelf placements and non-overlapping tile coordinates per server
    const shelves: GuestVmShelfPlacement[] = [];
    const tiles: GuestVmTilePlacement[] = [];
    const hostedCenterByWorkload = new Map<Id, THREE.Vector3>();
    const targetCenterByMigration = new Map<Id, THREE.Vector3>();

    for (const sp of layout.servers) {
      const node = nodeById.get(sp.server.id);
      const serverTiles = tilesByServer.get(sp.server.id) ?? [];
      const showShelf =
        serverTiles.length > 0 || (node !== undefined && node.role === "worker");
      if (!showShelf) continue;

      const shelf = computeGuestVmShelfPlacement(sp);
      shelves.push(shelf);

      if (serverTiles.length === 0) continue;

      const count = serverTiles.length;
      const gap = count > 4 ? 0.032 : GUEST_VM_GAP_X;
      const usableW = GUEST_VM_SHELF_WIDTH - 0.06;
      const tileW = clamp(
        (usableW - Math.max(0, count - 1) * gap) / count,
        GUEST_VM_MIN_WIDTH,
        GUEST_VM_MAX_WIDTH,
      );
      const totalSpan = count * tileW + Math.max(0, count - 1) * gap;
      const startX = sp.centerX - totalSpan * 0.5 + tileW * 0.5;

      for (let i = 0; i < count; i++) {
        const tile = serverTiles[i]!;
        const cx = startX + i * (tileW + gap);
        const center = new THREE.Vector3(cx, shelf.tileCenterY, GUEST_VM_Z);
        tiles.push({
          tile,
          center,
          width: tileW,
          height: GUEST_VM_HEIGHT,
          depth: GUEST_VM_DEPTH,
          onPendingPad: false,
        });
        if (tile.kind === "hosted") {
          hostedCenterByWorkload.set(tile.workloadId, center);
        } else if (tile.kind === "migration-target" && tile.migrationId) {
          targetCenterByMigration.set(tile.migrationId, center);
        }
      }
    }

    // 5. Place any pending Guest VM tiles cleanly above the front-left of the Pending pad
    if (pendingTiles.length > 0) {
      const cols = Math.min(3, pendingTiles.length);
      const tileW = 0.44;
      const gapX = 0.06;
      const gapZ = 0.24;
      for (let i = 0; i < pendingTiles.length; i++) {
        const tile = pendingTiles[i]!;
        const col = i % cols;
        const row = Math.floor(i / cols);
        const rowCols = Math.min(cols, pendingTiles.length - row * cols);
        const span = rowCols * tileW + Math.max(0, rowCols - 1) * gapX;
        const x = layout.pendingOrigin.x - span * 0.5 + tileW * 0.5 + col * (tileW + gapX);
        const y = layout.pendingOrigin.y + 0.09 + GUEST_VM_HEIGHT * 0.5 + row * 0.04;
        const z = layout.pendingOrigin.z + 0.28 + row * gapZ;
        const center = new THREE.Vector3(x, y, z);
        tiles.push({
          tile,
          center,
          width: tileW,
          height: GUEST_VM_HEIGHT,
          depth: GUEST_VM_DEPTH,
          onPendingPad: true,
        });
        hostedCenterByWorkload.set(tile.workloadId, center);
      }
    }

    // 6. Build live migration beams (active migrations + briefly flashing failed migrations)
    const beams: MigrationBeamVisual[] = [];
    activeBeamMigrations.sort((a, b) => a.id.localeCompare(b.id));
    for (let i = 0; i < activeBeamMigrations.length; i++) {
      const mig = activeBeamMigrations[i]!;
      const targetNodeId = mig.targetNodeId!;
      const srcSp = layout.serverById.get(mig.sourceNodeId);
      const dstSp = layout.serverById.get(targetNodeId);
      if (!srcSp || !dstSp) continue;

      const startPos =
        hostedCenterByWorkload.get(mig.workloadId)?.clone() ??
        new THREE.Vector3(srcSp.centerX, computeGuestVmShelfPlacement(srcSp).tileCenterY, GUEST_VM_Z);
      const endPos =
        targetCenterByMigration.get(mig.id)?.clone() ??
        new THREE.Vector3(dstSp.centerX, computeGuestVmShelfPlacement(dstSp).tileCenterY, GUEST_VM_Z);

      startPos.z += GUEST_VM_DEPTH * 0.5 + 0.02;
      endPos.z += GUEST_VM_DEPTH * 0.5 + 0.02;

      const { p1, p2 } = computeMigrationBeamControlPoints(startPos, endPos, i);
      const wl = workloadById.get(mig.workloadId);
      beams.push({
        migrationId: mig.id,
        workloadId: mig.workloadId,
        colorHex: resolveWorkloadColor(wl),
        sourceNodeId: mig.sourceNodeId,
        targetNodeId,
        phase: mig.phase,
        phaseCategory: classifyMigrationPhase(mig.phase),
        progress: clamp(mig.progress, 0, 1),
        failedFade: 0,
        p0: startPos,
        p1,
        p2,
        p3: endPos,
        laneIndex: i,
      });
    }

    // Briefly flashing red failed beams
    let failLane = activeBeamMigrations.length;
    for (const flash of this.failedFlashes.values()) {
      if (!flash.targetNodeId) continue;
      const srcSp = layout.serverById.get(flash.sourceNodeId);
      const dstSp = layout.serverById.get(flash.targetNodeId);
      if (!srcSp || !dstSp) continue;

      const progress = clamp(
        (this.realTime - flash.startRealTime) / Math.max(0.1, flash.duration),
        0,
        1,
      );
      if (progress >= 1) continue;

      const startPos =
        hostedCenterByWorkload.get(flash.workloadId)?.clone() ??
        new THREE.Vector3(srcSp.centerX, computeGuestVmShelfPlacement(srcSp).tileCenterY, GUEST_VM_Z);
      const endPos = new THREE.Vector3(
        dstSp.centerX,
        computeGuestVmShelfPlacement(dstSp).tileCenterY,
        GUEST_VM_Z,
      );
      startPos.z += GUEST_VM_DEPTH * 0.5 + 0.02;
      endPos.z += GUEST_VM_DEPTH * 0.5 + 0.02;

      const { p1, p2 } = computeMigrationBeamControlPoints(startPos, endPos, failLane);
      beams.push({
        migrationId: flash.migrationId,
        workloadId: flash.workloadId,
        colorHex: VIRT_COLORS.migrationFailed,
        sourceNodeId: flash.sourceNodeId,
        targetNodeId: flash.targetNodeId,
        phase: "Failed",
        phaseCategory: "failed",
        progress: 0,
        failedFade: 1 - progress,
        p0: startPos,
        p1,
        p2,
        p3: endPos,
        laneIndex: failLane,
      });
      failLane++;
    }

    return {
      hasGuestVms: true,
      shelves,
      tiles,
      beams,
    };
  }
}

// ---------------------------------------------------------------------------
// Pure geometry & classification helpers
// ---------------------------------------------------------------------------

export function computeGuestVmShelfPlacement(sp: ServerPlacement): GuestVmShelfPlacement {
  const tileTopY =
    sp.shelfCenterY - POD_SHELF_THICKNESS * 0.5 - GUEST_VM_TOP_GAP_BELOW_POD_SHELF;
  const tileCenterY = tileTopY - GUEST_VM_HEIGHT * 0.5;
  const trayCenterY =
    tileTopY - GUEST_VM_HEIGHT - GUEST_VM_SHELF_THICKNESS * 0.5;
  return {
    serverId: sp.server.id,
    rackId: sp.rackId,
    centerX: sp.centerX,
    trayCenterY,
    trayCenterZ: GUEST_VM_Z,
    width: GUEST_VM_SHELF_WIDTH,
    depth: GUEST_VM_SHELF_DEPTH,
    tileCenterY,
  };
}

export function computeMigrationBeamControlPoints(
  p0: THREE.Vector3,
  p3: THREE.Vector3,
  laneIndex: number,
): { p1: THREE.Vector3; p2: THREE.Vector3 } {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const dist = Math.hypot(dx, dy);
  const laneSlot = laneIndex % 5;
  // Stagger forward into the aisle (+Z) and slightly in Y so up to 5 concurrent beams stay visually distinct
  const aisleBulge = clamp(0.46 + dist * 0.14 + laneSlot * 0.085, 0.46, 1.48);
  const yLift = 0.08 + (laneSlot - 2) * 0.032 + Math.min(0.18, dist * 0.03);

  const p1 = new THREE.Vector3(
    p0.x + dx * 0.28,
    p0.y + dy * 0.22 + yLift,
    Math.max(p0.z, p3.z) + aisleBulge,
  );
  const p2 = new THREE.Vector3(
    p0.x + dx * 0.72,
    p0.y + dy * 0.78 + yLift,
    Math.max(p0.z, p3.z) + aisleBulge,
  );
  return { p1, p2 };
}

export function evaluateMigrationBeam(
  beam: Pick<MigrationBeamVisual, "p0" | "p1" | "p2" | "p3">,
  t: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const u = clamp(t, 0, 1);
  const inv = 1 - u;
  const b0 = inv * inv * inv;
  const b1 = 3 * inv * inv * u;
  const b2 = 3 * inv * u * u;
  const b3 = u * u * u;
  return out.set(
    b0 * beam.p0.x + b1 * beam.p1.x + b2 * beam.p2.x + b3 * beam.p3.x,
    b0 * beam.p0.y + b1 * beam.p1.y + b2 * beam.p2.y + b3 * beam.p3.y,
    b0 * beam.p0.z + b1 * beam.p1.z + b2 * beam.p2.z + b3 * beam.p3.z,
  );
}

export function classifyVmShutdownState(
  wl: WorkloadState,
  pod: PodState | undefined,
  hasActiveMigration: boolean,
): GuestVmShutdownState {
  if (hasActiveMigration) {
    return "running";
  }
  const statusNorm = (wl.vm?.status ?? "").trim().toLowerCase();
  if (statusNorm === "stopped" || statusNorm === "halted") {
    return "stopped";
  }
  if (statusNorm === "stopping" || statusNorm === "terminating") {
    return "stopping";
  }
  if (
    statusNorm === "starting" ||
    statusNorm === "provisioning" ||
    statusNorm === "waitingforvolumebinding"
  ) {
    if (pod && (!pod.nodeId || pod.phase === "pending")) {
      return "pending";
    }
    return "booting";
  }
  if (pod) {
    if (pod.phase === "terminating") return "stopping";
    if (!pod.nodeId || pod.phase === "pending") return "pending";
    if (pod.phase === "starting") return "booting";
  }
  return "running";
}

function resolveWorkloadColor(wl: WorkloadState | undefined): string {
  if (!wl) return WORKLOAD_PALETTE[0];
  const len = WORKLOAD_PALETTE.length;
  const idx = ((wl.colorIndex % len) + len) % len;
  return WORKLOAD_PALETTE[idx]!;
}

function buildGuestVmTooltip(params: {
  wl: WorkloadState;
  hostNode?: NodeState;
  targetNode?: NodeState;
  activeMig?: MigrationState;
  queued: boolean;
  blockingDrain: boolean;
  shutdownState: GuestVmShutdownState;
  downtimeSeconds: number;
  failureReason?: string;
}): string {
  const {
    wl,
    hostNode,
    targetNode,
    activeMig,
    queued,
    blockingDrain,
    shutdownState,
    downtimeSeconds,
    failureReason,
  } = params;
  const vm = wl.vm!;
  const specs: string[] = [];
  if (vm.guestOs) specs.push(vm.guestOs);
  if (wl.memoryPerReplicaGiB) specs.push(`${wl.memoryPerReplicaGiB} GiB`);
  const specPart = specs.length > 0 ? ` (${specs.join(", ")})` : "";
  const locPart = hostNode ? `on ${hostNode.name}` : "Pending";

  const parts: string[] = [`${wl.name}${specPart}`, vm.status, locPart];

  if (activeMig) {
    if (queued) {
      parts.push(`Migration queued (${activeMig.phase})`);
    } else {
      const dst = targetNode?.name ?? activeMig.targetNodeId ?? "target";
      const pct =
        classifyMigrationPhase(activeMig.phase) === "running"
          ? ` ${Math.round(clamp(activeMig.progress, 0, 1) * 100)}%`
          : "";
      parts.push(`Live migrating → ${dst} (${activeMig.phase}${pct})`);
    }
  }

  if (shutdownState !== "running" && downtimeSeconds > 0) {
    parts.push(`Downtime ${formatDowntimeDuration(downtimeSeconds)}`);
  }

  if (!vm.liveMigratable) {
    const reason = vm.notMigratableReason ?? "NotLiveMigratable";
    const rawMsg = vm.notMigratableMessage?.trim() ?? "";
    const shortMsg =
      rawMsg.length > 56 ? `${rawMsg.slice(0, 55).trimEnd()}…` : rawMsg;
    const msg = shortMsg ? `: ${shortMsg}` : "";
    parts.push(`Not migratable (${reason}${msg})`);
  }

  if (blockingDrain) {
    parts.push("BLOCKING DRAIN");
  }

  if (vm.launcherOutdated) {
    parts.push("Outdated virt-launcher");
  }

  if (failureReason) {
    parts.push(`Migration failed: ${failureReason}`);
  }

  return parts.join(" · ");
}

/**
 * Compute extra vertical/front clearance needed by Guest VM shelves for camera framing.
 */
export const GUEST_VM_CAMERA_EXTRA_BOTTOM = 0.30;
export const GUEST_VM_CAMERA_FRONT_Z = GUEST_VM_Z + GUEST_VM_DEPTH * 0.5 + 0.14;
export const GUEST_VM_STATUS_FALLBACK_HEX = STATUS_COLORS.oldVersion;
