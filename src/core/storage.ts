import type {
  DiskLayout,
  DiskState,
  Id,
  OsdState,
  StorageClusterState,
  StorageRecoveryFlow,
} from "./contracts";

/**
 * Platform-neutral software-defined storage placement, PG state machine,
 * recovery/backfill throttling, and capacity/full-threshold engine.
 *
 * Pure TypeScript — no three.js, DOM, or platform-specific output strings.
 * Defaults match Ceph/ODF semantics while remaining configurable by platform modules.
 */

export type StorageFailureDomain = "rack" | "host" | "zone";

export interface StorageRatios {
  nearfull: number;
  backfillfull: number;
  full: number;
}

export interface StoragePoolSpec {
  id: number;
  name: string;
  pgCount: number;
  /** Logical data stored in this pool at start, as share of total logical data. */
  weight: number;
}

/**
 * Canonical Ceph `pg_state_string` order (docs/openshift-storage-facts.md §4).
 */
export const CANONICAL_PG_STATE_ORDER = [
  "active",
  "clean",
  "recovery_wait",
  "recovering",
  "down",
  "undersized",
  "degraded",
  "remapped",
  "backfill_wait",
  "backfilling",
  "backfill_toofull",
  "peered",
  "stale",
] as const;

export type PgStateFlag = (typeof CANONICAL_PG_STATE_ORDER)[number];

/** Joins PG state flags strictly in Ceph's canonical `pg_state_string` order. */
export function formatPgStateString(flags: Iterable<PgStateFlag>): string {
  const flagSet = flags instanceof Set ? flags : new Set(flags);
  const ordered: string[] = [];
  for (const name of CANONICAL_PG_STATE_ORDER) {
    if (flagSet.has(name)) {
      ordered.push(name);
    }
  }
  return ordered.join("+");
}

export interface StorageOsdSpec {
  id: number;
  diskId: Id;
  nodeId: Id;
  rackId: Id;
  zone?: string;
  capacityTiB: number;
  devicePath: string;
  deviceClass?: string;
}

export interface StorageOsdInternal {
  id: number;
  diskId?: Id;
  nodeId: Id;
  rackId: Id;
  zone?: string;
  capacityTiB: number;
  /** CRUSH weight, e.g. 3.49000 for a 3.49 TiB disk. */
  weight: number;
  devicePath: string;
  deviceClass: string;
  up: boolean;
  in: boolean;
  status: "up" | "down" | "destroyed";
  downSince?: number;
  outSince?: number;
  lastUpChangeAt: number;
  lastInChangeAt: number;
  /** Computed each tick from stored + in-flight backfill PGs. */
  usedTiB: number;
  usedFraction: number;
  pgCount: number;
}

export interface PlacementGroup {
  /** e.g. "1.0", "1.a" (hex PG index). */
  id: string;
  poolId: number;
  poolName: string;
  pgIndex: number;
  /** OSDs currently holding a complete copy of this PG (whether up or down). */
  storedOn: number[];
  /** Currently up OSDs from `storedOn` (primary first). */
  acting: number[];
  /** Desired CRUSH target OSDs that are currently up & in. */
  up: number[];
  /** Desired CRUSH OSDs regardless of up/down (all currently `in`). */
  crushTarget: number[];
  /** OSDs in `up` that do not yet have a complete copy and need backfill. */
  remappedTargets: number[];
  /** Logical size of data in this PG (TiB). */
  sizeTiB: number;
  /** Logical object count in this PG. */
  objects: number;
  /** Current backfill state (at most one target backfilling at a time per PG). */
  backfillTargetOsdId?: number;
  backfillSourceOsdId?: number;
  backfillProgress: number; // 0..1
  /** Quick delta recovery when a temporarily-down OSD returns while still `in`. */
  recoveryOsdIds: number[];
  recoveryActive: boolean;
  recoveryProgress: number; // 0..1
  /** Delta fraction (0..1) of PG bytes to recover on returning OSD (small for brief outage). */
  recoveryDeltaFraction: number;
  /** Canonical state flags & string. */
  stateFlags: PgStateFlag[];
  stateString: string;
  /** Timers for Ceph `mon_pg_stuck_threshold` (60 s). */
  undersizedSince?: number;
  inactiveSince?: number;
  degradedSince?: number;
  /** Last non-empty acting set for `last acting [...]` reporting. */
  lastActing: number[];
}

export interface StorageEngineConfig {
  seed: number;
  failureDomain: StorageFailureDomain;
  /** Replicated pool size (ODF default: 3). */
  size: number;
  /** Pool min_size (Ceph default for size 3: 2). */
  minSize: number;
  /** Full thresholds (ODF: 0.75 / 0.80 / 0.85). */
  ratios: StorageRatios;
  /** Initial cluster utilization fraction (0..1, e.g. 0.45 or 0.68). */
  initialUsageFraction: number;
  /** Cluster-wide backfill bandwidth cap in MiB/s (lesson setting, e.g. 400). */
  backfillRateMiBPerSec: number;
  /** Max concurrent backfills per OSD (Ceph default: 1). */
  maxBackfillsPerOsd: number;
  /** Max active recoveries per SSD OSD (Ceph default: 10). */
  maxActiveRecoveriesPerOsd: number;
  /** Seconds down before auto-out (Ceph default: 600). */
  downOutIntervalSeconds: number;
  /** Check interval for down->out (Ceph default: 5 s). */
  downOutCheckIntervalSeconds: number;
  /** Subtree limit preventing auto-out when an entire subtree is down (Ceph default: "rack"). */
  downOutSubtreeLimit: StorageFailureDomain;
  /** Minimum ratio of OSDs that must remain `in` for auto-out (Ceph default: 0.75). */
  minInRatio: number;
  /** Average object size in MiB (used to derive objects/s from bytes/s, e.g. 4 MiB RBD). */
  avgObjectSizeMiB: number;
  /** Pools definition (total PGs default ~185). */
  pools: readonly StoragePoolSpec[];
  /** OSDs and physical disks. */
  osds: readonly StorageOsdSpec[];
  disks: readonly DiskLayout[];
}

export type StorageEngineEvent =
  | { type: "osd-auto-out"; at: number; osdId: number; downSeconds: number }
  | { type: "osd-status-changed"; at: number; osdId: number; up: boolean; in: boolean }
  | { type: "disk-health-changed"; at: number; diskId: Id; health: DiskState["health"] }
  | { type: "backfill-started"; at: number; pgId: string; fromOsdId: number; toOsdId: number }
  | { type: "backfill-completed"; at: number; pgId: string; toOsdId: number }
  | { type: "recovery-completed"; at: number; pgId: string };

export interface StorageStepResult {
  events: StorageEngineEvent[];
  recoveryBytesPerSec: number;
  recoveryObjectsPerSec: number;
  flows: StorageRecoveryFlow[];
}

const BYTES_PER_MIB = 1024 * 1024;
const MIB_PER_TIB = 1024 * 1024;

/**
 * Deterministic 32-bit hash returning a float strictly in (0, 1).
 * Used for weighted Rendezvous (HRW) CRUSH-like placement so removing or adding
 * a single OSD only remaps PGs assigned to that OSD within its failure domain.
 */
function deterministicUnitHash(seed: number, a: number, b: number, salt: string): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (a >>> 0), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (b >>> 0), 0xc2b2ae35) >>> 0;
  for (let i = 0; i < salt.length; i++) {
    h = Math.imul(h ^ salt.charCodeAt(i), 0x27d4eb2d) >>> 0;
  }
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  // Map to (0, 1) excluding 0 and 1 so -Math.log(u) is always finite and positive.
  return ((h >>> 0) + 1) / 4294967297;
}

/**
 * Formats an OSD's CRUSH location string as Ceph prints it (root first).
 * When failureDomain is "host" (ODF flexibleScaling: true), racks are omitted from the CRUSH tree.
 */
export function formatCrushLocation(
  osd: Pick<StorageOsdInternal, "rackId" | "nodeId" | "zone">,
  failureDomain: StorageFailureDomain,
): string {
  if (failureDomain === "host") {
    return `root=default,host=${osd.nodeId}`;
  }
  if (failureDomain === "zone" && osd.zone) {
    return `root=default,zone=${osd.zone},rack=${osd.rackId},host=${osd.nodeId}`;
  }
  return `root=default,rack=${osd.rackId},host=${osd.nodeId}`;
}

export function getFailureDomainBucket(
  osd: Pick<StorageOsdInternal, "rackId" | "nodeId" | "zone">,
  domain: StorageFailureDomain,
): string {
  if (domain === "host") return osd.nodeId;
  if (domain === "zone") return osd.zone ?? osd.rackId;
  return osd.rackId;
}

/**
 * CRUSH-like deterministic placement using weighted Rendezvous hashing:
 * - Picks up to `size` distinct failure domains.
 * - Inside each chosen failure domain, picks 1 eligible (`in`, non-destroyed) OSD by weight.
 * - Guarantees minimal movement: taking one OSD `out` only remaps PGs that were on that OSD,
 *   and always to another OSD in the *same* failure domain (never cross-domain).
 */
export function selectCrushOsds(params: {
  seed: number;
  poolId: number;
  pgIndex: number;
  size: number;
  failureDomain: StorageFailureDomain;
  osds: readonly StorageOsdInternal[];
}): number[] {
  const { seed, poolId, pgIndex, size, failureDomain, osds } = params;

  // Group eligible OSDs (`in` and not `destroyed`) by failure domain bucket.
  const buckets = new Map<string, { osds: StorageOsdInternal[]; totalWeight: number }>();
  for (const osd of osds) {
    if (!osd.in || osd.status === "destroyed" || osd.weight <= 0) continue;
    const key = getFailureDomainBucket(osd, failureDomain);
    let entry = buckets.get(key);
    if (!entry) {
      entry = { osds: [], totalWeight: 0 };
      buckets.set(key, entry);
    }
    entry.osds.push(osd);
    entry.totalWeight += osd.weight;
  }

  if (buckets.size === 0) return [];

  // Score each bucket deterministically by total weight (HRW).
  const scoredBuckets = Array.from(buckets.entries()).map(([bucketKey, entry]) => {
    const u = deterministicUnitHash(seed, poolId, pgIndex, `bucket:${bucketKey}`);
    const score = -entry.totalWeight / Math.log(u);
    return { bucketKey, entry, score };
  });

  scoredBuckets.sort(
    (a, b) => b.score - a.score || a.bucketKey.localeCompare(b.bucketKey),
  );

  const chosenBuckets = scoredBuckets.slice(0, size);
  const selectedOsds: number[] = [];

  for (const { bucketKey, entry } of chosenBuckets) {
    let bestOsd: StorageOsdInternal | undefined;
    let bestScore = -1;
    for (const osd of entry.osds) {
      const u = deterministicUnitHash(seed, poolId, pgIndex, `osd:${bucketKey}:${osd.id}`);
      const score = -osd.weight / Math.log(u);
      if (score > bestScore || (score === bestScore && bestOsd && osd.id < bestOsd.id)) {
        bestScore = score;
        bestOsd = osd;
      }
    }
    if (bestOsd) {
      selectedOsds.push(bestOsd.id);
    }
  }

  return selectedOsds;
}

/**
 * Platform-neutral storage engine managing disks, OSDs, CRUSH placement,
 * PG states, down->out timers, backfill/recovery throttling, and full ratios.
 */
export class StorageEngine {
  private readonly config: StorageEngineConfig;
  private readonly osds: StorageOsdInternal[] = [];
  private readonly osdById = new Map<number, StorageOsdInternal>();
  private readonly diskLayouts: DiskLayout[];
  private readonly diskStates = new Map<Id, DiskState>();
  private readonly pgs: PlacementGroup[] = [];
  private readonly clusterFlags = new Set<string>();
  private readonly bucketFlags = new Map<string, Set<string>>();
  private downOutCheckAccum = 0;
  private lastRecoveryBytesPerSec = 0;
  private lastRecoveryObjectsPerSec = 0;
  private lastRecoveryFlows: StorageRecoveryFlow[] = [];
  private nextDynamicOsdId = 0;
  private osdMapDirty = true;

  constructor(config: StorageEngineConfig) {
    this.config = {
      ...config,
      ratios: { ...config.ratios },
    };
    this.diskLayouts = config.disks.map((d) => ({ ...d }));

    for (const spec of config.osds) {
      const osd: StorageOsdInternal = {
        id: spec.id,
        diskId: spec.diskId,
        nodeId: spec.nodeId,
        rackId: spec.rackId,
        zone: spec.zone,
        capacityTiB: spec.capacityTiB,
        weight: Number(spec.capacityTiB.toFixed(5)),
        devicePath: spec.devicePath,
        deviceClass: spec.deviceClass ?? "ssd",
        up: true,
        in: true,
        status: "up",
        lastUpChangeAt: 0,
        lastInChangeAt: 0,
        usedTiB: 0,
        usedFraction: 0,
        pgCount: 0,
      };
      this.osds.push(osd);
      this.osdById.set(osd.id, osd);
      if (osd.id >= this.nextDynamicOsdId) {
        this.nextDynamicOsdId = osd.id + 1;
      }
    }

    for (const disk of this.diskLayouts) {
      const matchingOsd = this.osds.find((o) => o.diskId === disk.id);
      this.diskStates.set(disk.id, {
        id: disk.id,
        health: "ok",
        ...(matchingOsd ? { osdId: matchingOsd.id } : {}),
      });
    }

    this.initPlacementGroups();
    this.recomputePgStates(0);
    this.recomputeOsdUsage();
  }

  private initPlacementGroups(): void {
    const totalRawTiB = this.osds.reduce((sum, o) => sum + o.capacityTiB, 0);
    const totalLogicalTiB = (totalRawTiB * this.config.initialUsageFraction) / this.config.size;
    const totalPoolWeight = this.config.pools.reduce((sum, p) => sum + p.weight, 0) || 1;

    for (const pool of this.config.pools) {
      const poolLogicalTiB = totalLogicalTiB * (pool.weight / totalPoolWeight);
      const pgSizeTiB = pool.pgCount > 0 ? poolLogicalTiB / pool.pgCount : 0;
      const pgObjects = Math.max(
        1,
        Math.round((pgSizeTiB * MIB_PER_TIB) / Math.max(0.25, this.config.avgObjectSizeMiB)),
      );

      for (let idx = 0; idx < pool.pgCount; idx++) {
        const crushTarget = selectCrushOsds({
          seed: this.config.seed,
          poolId: pool.id,
          pgIndex: idx,
          size: this.config.size,
          failureDomain: this.config.failureDomain,
          osds: this.osds,
        });
        const pg: PlacementGroup = {
          id: `${pool.id}.${idx.toString(16)}`,
          poolId: pool.id,
          poolName: pool.name,
          pgIndex: idx,
          storedOn: [...crushTarget],
          acting: [...crushTarget],
          up: [...crushTarget],
          crushTarget: [...crushTarget],
          remappedTargets: [],
          sizeTiB: pgSizeTiB,
          objects: pgObjects,
          backfillProgress: 0,
          recoveryOsdIds: [],
          recoveryActive: false,
          recoveryProgress: 0,
          recoveryDeltaFraction: 0,
          stateFlags: ["active", "clean"],
          stateString: "active+clean",
          lastActing: [...crushTarget],
        };
        this.pgs.push(pg);
      }
    }

    // Balance initial placement across equal-weight OSDs within each failure domain.
    this.applySameDomainBalancePass();
    for (const pg of this.pgs) {
      pg.storedOn = [...pg.crushTarget];
      pg.acting = [...pg.crushTarget];
      pg.up = [...pg.crushTarget];
      pg.lastActing = [...pg.crushTarget];
    }
    this.osdMapDirty = false;
  }

  // -------------------------------------------------------------------------
  // Read-only accessors
  // -------------------------------------------------------------------------

  getConfig(): Readonly<StorageEngineConfig> {
    return this.config;
  }

  getOsds(): readonly Readonly<StorageOsdInternal>[] {
    return this.osds;
  }

  getOsd(osdId: number): Readonly<StorageOsdInternal> | undefined {
    return this.osdById.get(osdId);
  }

  getDiskLayouts(): readonly DiskLayout[] {
    return this.diskLayouts;
  }

  getDiskStates(): DiskState[] {
    return this.diskLayouts.map((d) => {
      const st = this.diskStates.get(d.id);
      return st ? { ...st } : { id: d.id, health: "ok" };
    });
  }

  getDiskState(diskId: Id): DiskState | undefined {
    const st = this.diskStates.get(diskId);
    return st ? { ...st } : undefined;
  }

  getPlacementGroups(): readonly Readonly<PlacementGroup>[] {
    return this.pgs;
  }

  getClusterFlags(): string[] {
    return Array.from(this.clusterFlags).sort();
  }

  hasClusterFlag(flag: string): boolean {
    return this.clusterFlags.has(flag);
  }

  getBucketFlags(): { bucket: string; flags: string[] }[] {
    const out: { bucket: string; flags: string[] }[] = [];
    for (const [bucket, flags] of this.bucketFlags.entries()) {
      if (flags.size > 0) {
        out.push({ bucket, flags: Array.from(flags).sort() });
      }
    }
    out.sort((a, b) => a.bucket.localeCompare(b.bucket));
    return out;
  }

  hasBucketFlag(bucket: string, flag: string): boolean {
    return this.bucketFlags.get(bucket)?.has(flag) ?? false;
  }

  isOsdProtectedByNoout(osd: Readonly<StorageOsdInternal>): boolean {
    if (this.clusterFlags.has("noout")) return true;
    if (this.hasBucketFlag(osd.rackId, "noout")) return true;
    if (this.hasBucketFlag(osd.nodeId, "noout")) return true;
    if (this.hasBucketFlag(`osd.${osd.id}`, "noout")) return true;
    return false;
  }

  /** True if every non-destroyed OSD in the OSD's subtree (default: rack) is down. */
  isContainingSubtreeDown(osd: Readonly<StorageOsdInternal>): boolean {
    const bucket = getFailureDomainBucket(osd, this.config.downOutSubtreeLimit);
    const siblings = this.osds.filter(
      (o) =>
        o.status !== "destroyed" &&
        getFailureDomainBucket(o, this.config.downOutSubtreeLimit) === bucket,
    );
    return siblings.length > 0 && siblings.every((o) => !o.up);
  }

  /** True when all PGs are active+clean. */
  areAllPgsClean(): boolean {
    return this.pgs.every((pg) => pg.stateString === "active+clean");
  }

  /** True when any OSD is at or above `ratios.full` (cluster writes blocked). */
  isAnyOsdFull(): boolean {
    return this.osds.some(
      (o) => o.up && o.in && o.usedFraction >= this.config.ratios.full - 1e-6,
    );
  }

  /** Returns the total number of PGs that are currently remapped. */
  getRemappedPgCount(): number {
    return this.pgs.filter((pg) => pg.stateFlags.includes("remapped")).length;
  }

  /** Returns the number of inactive PGs (not `active`). */
  getInactivePgCount(): number {
    return this.pgs.filter((pg) => !pg.stateFlags.includes("active")).length;
  }

  /** Returns the lowest active copy count across all PGs. */
  getMinActingCopies(): number {
    if (this.pgs.length === 0) return this.config.size;
    let min = this.config.size;
    for (const pg of this.pgs) {
      if (pg.acting.length < min) min = pg.acting.length;
    }
    return min;
  }

  /**
   * Computes degraded object counts (`degraded / total`) across all PGs.
   * Returns undefined when zero objects are degraded.
   */
  getDegradedObjects(): { degraded: number; total: number } | undefined {
    let total = 0;
    let degraded = 0;
    for (const pg of this.pgs) {
      const targetCopies = pg.objects * this.config.size;
      total += targetCopies;
      const missingCopies = Math.max(0, this.config.size - pg.acting.length);
      if (missingCopies > 0) {
        let missing = missingCopies * pg.objects;
        if (pg.backfillTargetOsdId !== undefined) {
          missing = Math.max(0, missing - Math.round(pg.backfillProgress * pg.objects));
        }
        degraded += missing;
      } else if (pg.recoveryOsdIds.length > 0) {
        const deltaObjs = Math.max(
          1,
          Math.round(pg.objects * pg.recoveryDeltaFraction * (1 - pg.recoveryProgress)),
        );
        degraded += deltaObjs * pg.recoveryOsdIds.length;
      }
    }
    if (degraded <= 0) return undefined;
    return { degraded, total };
  }

  /**
   * Computes PG state counts sorted descending by count, then alphabetically by state string,
   * matching `ceph -s`.
   */
  getPgStateCounts(): { state: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const pg of this.pgs) {
      counts.set(pg.stateString, (counts.get(pg.stateString) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([state, count]) => ({ state, count }))
      .sort((a, b) => b.count - a.count || a.state.localeCompare(b.state));
  }

  /** Computes raw cluster usage (`usedTiB` across up/in or stored OSDs, and `totalTiB` capacity). */
  getClusterUsage(): { usedTiB: number; totalTiB: number } {
    let usedTiB = 0;
    let totalTiB = 0;
    for (const osd of this.osds) {
      if (osd.status === "destroyed") continue;
      if (osd.in || osd.up) {
        totalTiB += osd.capacityTiB;
        usedTiB += osd.usedTiB;
      }
    }
    return { usedTiB, totalTiB };
  }

  /** Checks whether any PG in `pgIds` is currently blocked for client I/O (`< minSize` or full OSD). */
  arePgsBlocked(pgIds: readonly string[]): boolean {
    if (this.isAnyOsdFull()) return true;
    const set = new Set(pgIds);
    for (const pg of this.pgs) {
      if (!set.has(pg.id)) continue;
      if (!pg.stateFlags.includes("active")) {
        return true;
      }
    }
    return false;
  }

  getLastRecoveryStats(): {
    bytesPerSec: number;
    objectsPerSec: number;
    flows: StorageRecoveryFlow[];
  } {
    return {
      bytesPerSec: this.lastRecoveryBytesPerSec,
      objectsPerSec: this.lastRecoveryObjectsPerSec,
      flows: this.lastRecoveryFlows.map((f) => ({ ...f })),
    };
  }

  /** Exports OSD states matching `StorageClusterState.osds`. */
  exportOsdStates(): OsdState[] {
    return this.osds.map((o) => ({
      id: o.id,
      ...(o.diskId !== undefined ? { diskId: o.diskId } : {}),
      nodeId: o.nodeId,
      up: o.up,
      in: o.in,
      status: o.status,
      usedFraction: o.usedFraction,
      crushLocation: formatCrushLocation(o, this.config.failureDomain),
      pgCount: o.pgCount,
    }));
  }

  // -------------------------------------------------------------------------
  // Mutations (fault injection, admin actions, disk replacement)
  // -------------------------------------------------------------------------

  setClusterFlag(flag: string): boolean {
    if (this.clusterFlags.has(flag)) return false;
    this.clusterFlags.add(flag);
    return true;
  }

  unsetClusterFlag(flag: string): boolean {
    return this.clusterFlags.delete(flag);
  }

  setBucketFlag(bucket: string, flag: string): boolean {
    let set = this.bucketFlags.get(bucket);
    if (!set) {
      set = new Set();
      this.bucketFlags.set(bucket, set);
    }
    if (set.has(flag)) return false;
    set.add(flag);
    return true;
  }

  unsetBucketFlag(bucket: string, flag: string): boolean {
    const set = this.bucketFlags.get(bucket);
    if (!set) return false;
    const deleted = set.delete(flag);
    if (set.size === 0) {
      this.bucketFlags.delete(bucket);
    }
    return deleted;
  }

  /** Marks an OSD down (e.g. disk died, server failed, or node drained). */
  markOsdDown(osdId: number, at: number, events?: StorageEngineEvent[]): boolean {
    const osd = this.osdById.get(osdId);
    if (!osd || !osd.up) return false;
    osd.up = false;
    osd.status = "down";
    osd.downSince = at;
    osd.lastUpChangeAt = at;

    // Cancel any active backfill involving this OSD.
    for (const pg of this.pgs) {
      if (pg.backfillTargetOsdId === osdId || pg.backfillSourceOsdId === osdId) {
        pg.backfillTargetOsdId = undefined;
        pg.backfillSourceOsdId = undefined;
        pg.backfillProgress = 0;
      }
    }

    this.recomputePgStates(at);
    this.recomputeOsdUsage();
    events?.push({ type: "osd-status-changed", at, osdId, up: osd.up, in: osd.in });
    return true;
  }

  /** Marks an OSD back up (e.g. node rebooted or power restored). */
  markOsdUp(
    osdId: number,
    at: number,
    options?: { deltaRecoveryFraction?: number; events?: StorageEngineEvent[] },
  ): boolean {
    const osd = this.osdById.get(osdId);
    if (!osd || osd.up || osd.status === "destroyed") return false;
    const downDuration = osd.downSince !== undefined ? Math.max(0, at - osd.downSince) : 0;
    osd.up = true;
    osd.status = "up";
    osd.downSince = undefined;
    osd.lastUpChangeAt = at;
    // Ceph automatically marks a returning OSD back `in` on boot unless `noin` is set.
    if (!osd.in && !this.clusterFlags.has("noin")) {
      osd.in = true;
      osd.outSince = undefined;
      osd.lastInChangeAt = at;
      this.osdMapDirty = true;
    }

    // If OSD was still `in` and held copies while down, schedule quick delta recovery.
    const deltaFrac =
      options?.deltaRecoveryFraction ??
      (downDuration > 0 ? Math.min(0.08, Math.max(0.008, downDuration / 18000)) : 0);
    if (osd.in && deltaFrac > 0) {
      for (const pg of this.pgs) {
        if (pg.storedOn.includes(osdId) && !pg.recoveryOsdIds.includes(osdId)) {
          pg.recoveryOsdIds.push(osdId);
          pg.recoveryDeltaFraction = Math.max(pg.recoveryDeltaFraction, deltaFrac);
          pg.recoveryProgress = 0;
        }
      }
    }

    this.recomputePgStates(at);
    this.recomputeOsdUsage();
    options?.events?.push({ type: "osd-status-changed", at, osdId, up: osd.up, in: osd.in });
    return true;
  }

  /** Marks an OSD `out` (weight 0, CRUSH remaps its PGs within the same failure domain). */
  markOsdOut(osdId: number, at: number, events?: StorageEngineEvent[]): boolean {
    const osd = this.osdById.get(osdId);
    if (!osd || !osd.in) return false;
    osd.in = false;
    osd.outSince = at;
    osd.lastInChangeAt = at;
    this.osdMapDirty = true;

    // Cancel any backfill targeting this OSD.
    for (const pg of this.pgs) {
      if (pg.backfillTargetOsdId === osdId) {
        pg.backfillTargetOsdId = undefined;
        pg.backfillSourceOsdId = undefined;
        pg.backfillProgress = 0;
      }
    }

    this.recomputePgStates(at);
    this.recomputeOsdUsage();
    events?.push({ type: "osd-status-changed", at, osdId, up: osd.up, in: osd.in });
    return true;
  }

  /** Marks an OSD `in` (CRUSH includes it again). */
  markOsdIn(osdId: number, at: number, events?: StorageEngineEvent[]): boolean {
    const osd = this.osdById.get(osdId);
    if (!osd || osd.in || osd.status === "destroyed") return false;
    osd.in = true;
    osd.outSince = undefined;
    osd.lastInChangeAt = at;
    this.osdMapDirty = true;
    this.recomputePgStates(at);
    this.recomputeOsdUsage();
    events?.push({ type: "osd-status-changed", at, osdId, up: osd.up, in: osd.in });
    return true;
  }

  /** Updates physical disk health (`ok`, `failed`, `removed`, `new`). */
  setDiskHealth(
    diskId: Id,
    health: DiskState["health"],
    at: number,
    events?: StorageEngineEvent[],
  ): boolean {
    const st = this.diskStates.get(diskId);
    if (!st || st.health === health) return false;
    st.health = health;
    if (health === "removed" || health === "new") {
      delete st.osdId;
    }
    events?.push({ type: "disk-health-changed", at, diskId, health });
    return true;
  }

  /**
   * Fails a physical disk and immediately crashes its OSD (crash path per facts §2).
   */
  failDisk(diskId: Id, at: number, events?: StorageEngineEvent[]): number | undefined {
    const st = this.diskStates.get(diskId);
    if (!st) return undefined;
    this.setDiskHealth(diskId, "failed", at, events);
    const osdId = st.osdId;
    if (osdId !== undefined) {
      this.markOsdDown(osdId, at, events);
    }
    return osdId;
  }

  /**
   * Removes an OSD (ocs-osd-removal job completed): marks OSD destroyed, detaches from disk,
   * drops any stale storedOn references.
   */
  removeOsd(osdId: number, at: number, events?: StorageEngineEvent[]): boolean {
    const osd = this.osdById.get(osdId);
    if (!osd) return false;
    if (osd.in) {
      osd.in = false;
      osd.outSince = at;
      osd.lastInChangeAt = at;
    }
    osd.up = false;
    osd.status = "destroyed";
    this.osdMapDirty = true;
    osd.usedTiB = 0;
    osd.usedFraction = 0;
    osd.pgCount = 0;

    if (osd.diskId) {
      const disk = this.diskStates.get(osd.diskId);
      if (disk && disk.osdId === osdId) {
        delete disk.osdId;
      }
      osd.diskId = undefined;
    }

    for (const pg of this.pgs) {
      pg.storedOn = pg.storedOn.filter((id) => id !== osdId);
      pg.recoveryOsdIds = pg.recoveryOsdIds.filter((id) => id !== osdId);
    }

    this.recomputePgStates(at);
    this.recomputeOsdUsage();
    events?.push({ type: "osd-status-changed", at, osdId, up: false, in: false });
    return true;
  }

  /**
   * Provisions a new OSD on an inserted `"new"` disk (when operators scale back up and LSO creates a PV).
   * Reuses the removed OSD's ID when `reuseOsdId` is given (as Ceph does after `osd destroy`/`purge`).
   */
  provisionOsdOnDisk(
    diskId: Id,
    nodeId: Id,
    rackId: Id,
    devicePath: string,
    at: number,
    options?: { reuseOsdId?: number; events?: StorageEngineEvent[] },
  ): number {
    const layout = this.diskLayouts.find((d) => d.id === diskId);
    const capacityTiB = layout?.sizeTiB ?? 3.49;

    let osd: StorageOsdInternal;
    const reuse =
      options?.reuseOsdId !== undefined ? this.osdById.get(options.reuseOsdId) : undefined;
    if (reuse && reuse.status === "destroyed") {
      reuse.diskId = diskId;
      reuse.nodeId = nodeId;
      reuse.rackId = rackId;
      reuse.capacityTiB = capacityTiB;
      reuse.weight = Number(capacityTiB.toFixed(5));
      reuse.devicePath = devicePath;
      reuse.up = true;
      reuse.in = true;
      reuse.status = "up";
      reuse.downSince = undefined;
      reuse.outSince = undefined;
      reuse.lastUpChangeAt = at;
      reuse.lastInChangeAt = at;
      osd = reuse;
    } else {
      const id = this.nextDynamicOsdId++;
      osd = {
        id,
        diskId,
        nodeId,
        rackId,
        capacityTiB,
        weight: Number(capacityTiB.toFixed(5)),
        devicePath,
        deviceClass: "ssd",
        up: true,
        in: true,
        status: "up",
        lastUpChangeAt: at,
        lastInChangeAt: at,
        usedTiB: 0,
        usedFraction: 0,
        pgCount: 0,
      };
      this.osds.push(osd);
      this.osdById.set(id, osd);
    }

    const diskSt = this.diskStates.get(diskId);
    if (diskSt) {
      diskSt.health = "ok";
      diskSt.osdId = osd.id;
    }

    this.osdMapDirty = true;
    this.recomputePgStates(at);
    this.recomputeOsdUsage();
    options?.events?.push({ type: "disk-health-changed", at, diskId, health: "ok" });
    options?.events?.push({ type: "osd-status-changed", at, osdId: osd.id, up: true, in: true });
    return osd.id;
  }

  /**
   * Adds a new physical disk + OSD to an existing node (e.g. Scenario 7 capacity expansion).
   */
  addDiskAndOsd(params: {
    disk: DiskLayout;
    rackId: Id;
    devicePath: string;
    at: number;
    events?: StorageEngineEvent[];
  }): number {
    this.diskLayouts.push({ ...params.disk });
    this.diskStates.set(params.disk.id, { id: params.disk.id, health: "new" });
    return this.provisionOsdOnDisk(
      params.disk.id,
      params.disk.serverId,
      params.rackId,
      params.devicePath,
      params.at,
      { events: params.events },
    );
  }

  /**
   * Checks Ceph `ok-to-stop` / `ok-to-destroy` semantics for an OSD:
   * false if any PG relying on this OSD would have fewer than `minSize` acting copies,
   * OR if removing another OSD simultaneously in another failure domain would drop PGs below `minSize`.
   */
  isOsdOkToDestroy(osdId: number, otherTargetOsdIds: readonly number[] = []): boolean {
    const exclude = new Set<number>([osdId, ...otherTargetOsdIds]);
    for (const pg of this.pgs) {
      const touchesTarget =
        pg.storedOn.includes(osdId) ||
        pg.acting.includes(osdId) ||
        otherTargetOsdIds.some((id) => pg.storedOn.includes(id) || pg.acting.includes(id));
      if (!touchesTarget) continue;
      const remainingActing = pg.acting.filter((id) => !exclude.has(id));
      if (remainingActing.length < this.config.minSize) {
        return false;
      }
    }
    return true;
  }

  /**
   * Applies logical client writes across all PGs (unless any OSD is full).
   * Returns true if writes succeeded, false if blocked by `OSD_FULL`.
   */
  applyClientWrites(deltaLogicalTiB: number, at: number): boolean {
    if (deltaLogicalTiB <= 0) return true;
    if (this.isAnyOsdFull()) return false;
    const activePgs = this.pgs.filter((pg) => pg.stateFlags.includes("active"));
    if (activePgs.length === 0) return false;

    const perPgTiB = deltaLogicalTiB / activePgs.length;
    const perPgObjects = Math.max(
      1,
      Math.round((perPgTiB * MIB_PER_TIB) / Math.max(0.25, this.config.avgObjectSizeMiB)),
    );
    for (const pg of activePgs) {
      pg.sizeTiB += perPgTiB;
      pg.objects += perPgObjects;
    }
    this.recomputeOsdUsage();
    this.recomputePgStates(at);
    return true;
  }

  // -------------------------------------------------------------------------
  // Tick advancement: down->out timer + throttled backfill & recovery
  // -------------------------------------------------------------------------

  step(dt: number, simSeconds: number): StorageStepResult {
    const events: StorageEngineEvent[] = [];
    const safeDt = Math.max(0, dt);

    // 1. Check down -> out every `downOutCheckIntervalSeconds` (5 s).
    this.downOutCheckAccum += safeDt;
    if (this.downOutCheckAccum >= this.config.downOutCheckIntervalSeconds - 1e-6) {
      this.downOutCheckAccum = this.downOutCheckAccum % this.config.downOutCheckIntervalSeconds;
      this.checkAutoOut(simSeconds, events);
    }

    // 2. Refresh CRUSH targets and PG states before scheduling transfers.
    this.recomputePgStates(simSeconds);

    // 3. Schedule and advance backfills (max 1 per OSD) and delta recoveries (max 10 per SSD OSD).
    let totalBytesMoved = 0;
    const flowMap = new Map<string, StorageRecoveryFlow>();

    const recordFlow = (fromNodeId: Id, toNodeId: Id): void => {
      if (fromNodeId === toNodeId) return;
      const key = `${fromNodeId}->${toNodeId}`;
      const existing = flowMap.get(key);
      if (existing) {
        existing.pgs += 1;
      } else {
        flowMap.set(key, { fromNodeId, toNodeId, pgs: 1 });
      }
    };

    // Track currently busy OSDs for backfill throttle (`osd_max_backfills = 1`).
    const backfillLoadByOsd = new Map<number, number>();
    for (const pg of this.pgs) {
      if (pg.backfillTargetOsdId !== undefined && pg.backfillSourceOsdId !== undefined) {
        const target = this.osdById.get(pg.backfillTargetOsdId);
        const source = this.osdById.get(pg.backfillSourceOsdId);
        // Abort if target reached backfillfull or either OSD went down.
        if (
          !target ||
          !target.up ||
          !target.in ||
          !source ||
          !source.up ||
          target.usedFraction >= this.config.ratios.backfillfull - 1e-6
        ) {
          pg.backfillTargetOsdId = undefined;
          pg.backfillSourceOsdId = undefined;
          pg.backfillProgress = 0;
        } else {
          backfillLoadByOsd.set(
            target.id,
            (backfillLoadByOsd.get(target.id) ?? 0) + 1,
          );
          backfillLoadByOsd.set(
            source.id,
            (backfillLoadByOsd.get(source.id) ?? 0) + 1,
          );
        }
      }
    }

    // Start new backfills where target is below backfillfull and both source & target have slot.
    for (const pg of this.pgs) {
      if (pg.backfillTargetOsdId !== undefined) continue;
      if (pg.remappedTargets.length === 0 || pg.acting.length === 0) continue;

      for (const targetId of pg.remappedTargets) {
        const target = this.osdById.get(targetId);
        if (!target || !target.up || !target.in) continue;
        if (target.usedFraction >= this.config.ratios.backfillfull - 1e-6) continue;
        if ((backfillLoadByOsd.get(targetId) ?? 0) >= this.config.maxBackfillsPerOsd) continue;

        const sourceId = this.pickBackfillSourceOsd(pg, target, backfillLoadByOsd);
        if (sourceId === undefined) continue;

        pg.backfillTargetOsdId = targetId;
        pg.backfillSourceOsdId = sourceId;
        pg.backfillProgress = 0;
        backfillLoadByOsd.set(targetId, (backfillLoadByOsd.get(targetId) ?? 0) + 1);
        backfillLoadByOsd.set(sourceId, (backfillLoadByOsd.get(sourceId) ?? 0) + 1);
        events.push({
          type: "backfill-started",
          at: simSeconds,
          pgId: pg.id,
          fromOsdId: sourceId,
          toOsdId: targetId,
        });
        break;
      }
    }

    // Schedule quick delta recoveries (maxActiveRecoveriesPerOsd = 10 per SSD OSD).
    const recoveryLoadByOsd = new Map<number, number>();
    for (const pg of this.pgs) {
      if (pg.recoveryOsdIds.length === 0) {
        pg.recoveryActive = false;
        continue;
      }
      // Drop any recovery target that went down again.
      pg.recoveryOsdIds = pg.recoveryOsdIds.filter((id) => {
        const o = this.osdById.get(id);
        return Boolean(o && o.up && o.in);
      });
      if (pg.recoveryOsdIds.length === 0) {
        pg.recoveryActive = false;
        pg.recoveryProgress = 0;
        continue;
      }
      const targetId = pg.recoveryOsdIds[0]!;
      const canRun = (recoveryLoadByOsd.get(targetId) ?? 0) < this.config.maxActiveRecoveriesPerOsd;
      pg.recoveryActive = canRun;
      if (canRun) {
        recoveryLoadByOsd.set(targetId, (recoveryLoadByOsd.get(targetId) ?? 0) + 1);
      }
    }

    // Divide cluster-wide bandwidth across active backfills + active delta recoveries.
    const activeBackfillPgs = this.pgs.filter(
      (pg) => pg.backfillTargetOsdId !== undefined && pg.backfillSourceOsdId !== undefined,
    );
    const activeRecoveryPgs = this.pgs.filter((pg) => pg.recoveryActive);
    const totalActiveTransfers = activeBackfillPgs.length + activeRecoveryPgs.length;

    if (totalActiveTransfers > 0 && safeDt > 0) {
      const clusterBudgetMiB = this.config.backfillRateMiBPerSec * safeDt;
      const perTransferMiB = clusterBudgetMiB / totalActiveTransfers;

      // Advance backfills.
      for (const pg of activeBackfillPgs) {
        const targetId = pg.backfillTargetOsdId!;
        const sourceId = pg.backfillSourceOsdId!;
        const target = this.osdById.get(targetId);
        const source = this.osdById.get(sourceId);
        if (!target || !source) continue;

        recordFlow(source.nodeId, target.nodeId);
        const pgSizeMiB = Math.max(1, pg.sizeTiB * MIB_PER_TIB);
        const remainingMiB = Math.max(0, (1 - pg.backfillProgress) * pgSizeMiB);
        const movedMiB = Math.min(remainingMiB, perTransferMiB);
        totalBytesMoved += movedMiB * BYTES_PER_MIB;
        pg.backfillProgress = Math.min(1, pg.backfillProgress + movedMiB / pgSizeMiB);

        if (pg.backfillProgress >= 1 - 1e-6) {
          if (!pg.storedOn.includes(targetId)) {
            pg.storedOn.push(targetId);
          }
          // Prune copies no longer in crushTarget once we have >= size up-to-date copies.
          const crushSet = new Set(pg.crushTarget);
          const upCrushCopies = pg.storedOn.filter((id) => {
            const o = this.osdById.get(id);
            return Boolean(o && o.up && crushSet.has(id));
          });
          if (upCrushCopies.length >= pg.crushTarget.length) {
            pg.storedOn = [...pg.crushTarget];
          }
          pg.backfillTargetOsdId = undefined;
          pg.backfillSourceOsdId = undefined;
          pg.backfillProgress = 0;
          events.push({ type: "backfill-completed", at: simSeconds, pgId: pg.id, toOsdId: targetId });
        }
      }

      // Advance delta recoveries.
      for (const pg of activeRecoveryPgs) {
        const targetId = pg.recoveryOsdIds[0]!;
        const target = this.osdById.get(targetId);
        const sourceId = pg.acting.find((id) => id !== targetId) ?? pg.acting[0];
        const source = sourceId !== undefined ? this.osdById.get(sourceId) : undefined;
        if (target && source) {
          recordFlow(source.nodeId, target.nodeId);
        }

        const deltaMiB = Math.max(1, pg.sizeTiB * MIB_PER_TIB * pg.recoveryDeltaFraction);
        const remainingMiB = Math.max(0, (1 - pg.recoveryProgress) * deltaMiB);
        const movedMiB = Math.min(remainingMiB, perTransferMiB);
        totalBytesMoved += movedMiB * BYTES_PER_MIB;
        pg.recoveryProgress = Math.min(1, pg.recoveryProgress + movedMiB / deltaMiB);

        if (pg.recoveryProgress >= 1 - 1e-6) {
          pg.recoveryOsdIds = [];
          pg.recoveryActive = false;
          pg.recoveryProgress = 0;
          pg.recoveryDeltaFraction = 0;
          events.push({ type: "recovery-completed", at: simSeconds, pgId: pg.id });
        }
      }
    }

    // 4. Recompute usage & PG states after transfers.
    this.recomputeOsdUsage();
    this.recomputePgStates(simSeconds);

    const bytesPerSec = safeDt > 0 ? totalBytesMoved / safeDt : 0;
    const objectsPerSec =
      bytesPerSec > 0
        ? Math.max(1, Math.round(bytesPerSec / (this.config.avgObjectSizeMiB * BYTES_PER_MIB)))
        : 0;
    const flows = Array.from(flowMap.values()).sort(
      (a, b) => a.fromNodeId.localeCompare(b.fromNodeId) || a.toNodeId.localeCompare(b.toNodeId),
    );

    this.lastRecoveryBytesPerSec = bytesPerSec;
    this.lastRecoveryObjectsPerSec = objectsPerSec;
    this.lastRecoveryFlows = flows;

    return {
      events,
      recoveryBytesPerSec: bytesPerSec,
      recoveryObjectsPerSec: objectsPerSec,
      flows,
    };
  }

  private checkAutoOut(simSeconds: number, events: StorageEngineEvent[]): void {
    const nonDestroyed = this.osds.filter((o) => o.status !== "destroyed");
    const totalNonDestroyed = nonDestroyed.length;
    if (totalNonDestroyed === 0) return;

    for (const osd of this.osds) {
      if (osd.up || !osd.in || osd.status !== "down") continue;
      if (osd.downSince === undefined) continue;

      const downFor = simSeconds - osd.downSince;
      if (downFor < this.config.downOutIntervalSeconds - 1e-6) continue;

      // Exception 1: noout (cluster flag, bucket flag, or per-OSD flag).
      if (this.isOsdProtectedByNoout(osd)) continue;

      // Exception 2: entire subtree (rack) is down (`mon_osd_down_out_subtree_limit = rack`).
      if (this.isContainingSubtreeDown(osd)) continue;

      // Exception 3: `mon_osd_min_in_ratio` (default 0.75).
      const currentInCount = nonDestroyed.filter((o) => o.in).length;
      if ((currentInCount - 1) / totalNonDestroyed < this.config.minInRatio - 1e-9) {
        continue;
      }

      osd.in = false;
      osd.outSince = simSeconds;
      osd.lastInChangeAt = simSeconds;
      this.osdMapDirty = true;
      events.push({
        type: "osd-auto-out",
        at: simSeconds,
        osdId: osd.id,
        downSeconds: Math.round(downFor),
      });
      events.push({
        type: "osd-status-changed",
        at: simSeconds,
        osdId: osd.id,
        up: false,
        in: false,
      });
    }
  }

  private pickBackfillSourceOsd(
    pg: PlacementGroup,
    target: StorageOsdInternal,
    backfillLoadByOsd: ReadonlyMap<number, number>,
  ): number | undefined {
    // Prefer an acting OSD in the same rack (e.g. post-replacement rebalance), else any acting OSD.
    const candidates = pg.acting
      .map((id) => this.osdById.get(id))
      .filter(
        (o): o is StorageOsdInternal =>
          Boolean(
            o &&
              o.up &&
              o.id !== target.id &&
              (backfillLoadByOsd.get(o.id) ?? 0) < this.config.maxBackfillsPerOsd,
          ),
      );
    if (candidates.length === 0) return undefined;
    const sameRack = candidates.find((o) => o.rackId === target.rackId);
    return (sameRack ?? candidates[0]!).id;
  }

  private recomputeOsdUsage(): void {
    const usedMap = new Map<number, number>();
    const pgCountMap = new Map<number, number>();

    for (const pg of this.pgs) {
      for (const osdId of pg.storedOn) {
        usedMap.set(osdId, (usedMap.get(osdId) ?? 0) + pg.sizeTiB);
        pgCountMap.set(osdId, (pgCountMap.get(osdId) ?? 0) + 1);
      }
      if (pg.backfillTargetOsdId !== undefined && pg.backfillProgress > 0) {
        const tid = pg.backfillTargetOsdId;
        usedMap.set(tid, (usedMap.get(tid) ?? 0) + pg.sizeTiB * pg.backfillProgress);
      }
    }

    for (const osd of this.osds) {
      if (osd.status === "destroyed") {
        osd.usedTiB = 0;
        osd.usedFraction = 0;
        osd.pgCount = 0;
        continue;
      }
      const rawUsed = usedMap.get(osd.id) ?? 0;
      osd.usedTiB = Math.min(osd.capacityTiB, rawUsed);
      osd.usedFraction = osd.capacityTiB > 0 ? Math.min(1, osd.usedTiB / osd.capacityTiB) : 0;
      osd.pgCount = pgCountMap.get(osd.id) ?? 0;
    }
  }

  /**
   * Deterministic same-domain balancer pass (analogous to Ceph's default `upmap` balancer):
   * within each failure domain bucket, keeps byte utilization evenly balanced across
   * equal-weight `in` OSDs while NEVER moving copies across failure domains.
   */
  private applySameDomainBalancePass(): void {
    const osdsByBucket = new Map<string, StorageOsdInternal[]>();
    for (const osd of this.osds) {
      if (!osd.in || osd.status === "destroyed" || osd.weight <= 0) continue;
      const bucket = getFailureDomainBucket(osd, this.config.failureDomain);
      let list = osdsByBucket.get(bucket);
      if (!list) {
        list = [];
        osdsByBucket.set(bucket, list);
      }
      list.push(osd);
    }

    // Iterate PGs largest-first so big pool PGs balance cleanly across OSDs.
    const pgsBySize = [...this.pgs].sort((a, b) => b.sizeTiB - a.sizeTiB || a.id.localeCompare(b.id));

    for (const [, bucketOsds] of osdsByBucket.entries()) {
      if (bucketOsds.length <= 1) continue;
      const bucketOsdIds = new Set(bucketOsds.map((o) => o.id));
      const tibByOsd = new Map<number, number>(bucketOsds.map((o) => [o.id, 0]));
      let totalTiB = 0;

      for (const pg of this.pgs) {
        for (const id of pg.crushTarget) {
          if (bucketOsdIds.has(id)) {
            tibByOsd.set(id, (tibByOsd.get(id) ?? 0) + pg.sizeTiB);
            totalTiB += pg.sizeTiB;
          }
        }
      }

      const avgTiB = totalTiB / bucketOsds.length;

      for (const pg of pgsBySize) {
        for (let pos = 0; pos < pg.crushTarget.length; pos++) {
          const curId = pg.crushTarget[pos]!;
          if (!bucketOsdIds.has(curId)) continue;
          const curTiB = tibByOsd.get(curId) ?? 0;
          if (curTiB <= avgTiB + pg.sizeTiB * 0.6) continue;

          // Find the least-loaded OSD in the same failure domain bucket (never already in crushTarget).
          let bestUnderId: number | undefined;
          let bestUnderTiB = Infinity;
          for (const candidate of bucketOsds) {
            if (pg.crushTarget.includes(candidate.id)) continue;
            const c = tibByOsd.get(candidate.id) ?? 0;
            if (c + pg.sizeTiB < curTiB - 1e-6 && c < bestUnderTiB) {
              bestUnderTiB = c;
              bestUnderId = candidate.id;
            }
          }
          if (bestUnderId !== undefined) {
            pg.crushTarget[pos] = bestUnderId;
            tibByOsd.set(curId, curTiB - pg.sizeTiB);
            tibByOsd.set(bestUnderId, bestUnderTiB + pg.sizeTiB);
          }
        }
      }
    }
  }

  private recomputePgStates(simSeconds: number): void {
    const recomputeCrush = this.osdMapDirty;
    this.osdMapDirty = false;
    if (recomputeCrush) {
      for (const pg of this.pgs) {
        pg.crushTarget = selectCrushOsds({
          seed: this.config.seed,
          poolId: pg.poolId,
          pgIndex: pg.pgIndex,
          size: this.config.size,
          failureDomain: this.config.failureDomain,
          osds: this.osds,
        });
      }
      this.applySameDomainBalancePass();
    }
    for (const pg of this.pgs) {
      const crushTarget = pg.crushTarget;

      // `up` = CRUSH targets that are currently up.
      pg.up = crushTarget.filter((id) => this.osdById.get(id)?.up);

      // `acting` = currently up OSDs that already have a complete copy.
      // Order so primary (first in crushTarget that is stored & up) comes first.
      const storedSet = new Set(pg.storedOn);
      const actingPreferred = crushTarget.filter(
        (id) => storedSet.has(id) && this.osdById.get(id)?.up,
      );
      const actingRemainder = pg.storedOn.filter(
        (id) => !actingPreferred.includes(id) && this.osdById.get(id)?.up,
      );
      pg.acting = [...actingPreferred, ...actingRemainder];
      if (pg.acting.length > 0) {
        pg.lastActing = [...pg.acting];
      }

      // If all `crushTarget` copies are already stored & up, prune any extra old copies.
      if (
        pg.up.length === crushTarget.length &&
        crushTarget.length > 0 &&
        crushTarget.every((id) => storedSet.has(id))
      ) {
        pg.storedOn = [...crushTarget];
        pg.acting = [...crushTarget];
      }

      // Remapped targets = OSDs in `up` that do not yet hold a complete copy.
      const currentStoredSet = new Set(pg.storedOn);
      pg.remappedTargets = pg.up.filter((id) => !currentStoredSet.has(id));

      const actingCount = pg.acting.length;
      const flags = new Set<PgStateFlag>();

      const isDown = actingCount === 0;
      const isActive = !isDown && actingCount >= this.config.minSize;
      const isPeered = !isDown && !isActive && actingCount > 0;
      const isUndersized = actingCount < this.config.size;
      const isRemapped =
        pg.remappedTargets.length > 0 ||
        pg.up.length !== pg.acting.length ||
        pg.up.some((id, i) => pg.acting[i] !== id);
      const isRecovering = pg.recoveryOsdIds.length > 0 && pg.recoveryActive;
      const isRecoveryWait = pg.recoveryOsdIds.length > 0 && !pg.recoveryActive;
      const isDegraded =
        actingCount < this.config.size || isRecovering || isRecoveryWait;

      const isBackfilling = pg.backfillTargetOsdId !== undefined;
      let isBackfillToofull = false;
      let isBackfillWait = false;
      if (pg.remappedTargets.length > 0 && !isBackfilling) {
        const allTargetsToofull = pg.remappedTargets.every((tid) => {
          const t = this.osdById.get(tid);
          return !t || t.usedFraction >= this.config.ratios.backfillfull - 1e-6;
        });
        if (allTargetsToofull) {
          isBackfillToofull = true;
        } else {
          isBackfillWait = true;
        }
      }

      const isClean =
        isActive &&
        !isUndersized &&
        !isDegraded &&
        !isRemapped &&
        !isBackfilling &&
        !isBackfillWait &&
        !isBackfillToofull &&
        !isRecovering &&
        !isRecoveryWait;

      if (isActive) flags.add("active");
      if (isClean) flags.add("clean");
      if (isRecoveryWait) flags.add("recovery_wait");
      if (isRecovering) flags.add("recovering");
      if (isDown) flags.add("down");
      if (isUndersized) flags.add("undersized");
      if (isDegraded) flags.add("degraded");
      if (isRemapped) flags.add("remapped");
      if (isBackfillWait) flags.add("backfill_wait");
      if (isBackfilling) flags.add("backfilling");
      if (isBackfillToofull) flags.add("backfill_toofull");
      if (isPeered) flags.add("peered");

      pg.stateFlags = CANONICAL_PG_STATE_ORDER.filter((f) => flags.has(f));
      pg.stateString = formatPgStateString(flags);

      // Update stuck-condition timers (`mon_pg_stuck_threshold` = 60 s).
      if (isUndersized) {
        if (pg.undersizedSince === undefined) pg.undersizedSince = simSeconds;
      } else {
        pg.undersizedSince = undefined;
      }

      if (!isActive) {
        if (pg.inactiveSince === undefined) pg.inactiveSince = simSeconds;
      } else {
        pg.inactiveSince = undefined;
      }

      if (isDegraded) {
        if (pg.degradedSince === undefined) pg.degradedSince = simSeconds;
      } else {
        pg.degradedSince = undefined;
      }
    }
  }
}

/** Deep-clones a `StorageClusterState` for immutable snapshot output. */
export function cloneStorageClusterState(state: StorageClusterState): StorageClusterState {
  const cloned: StorageClusterState = {
    name: state.name,
    health: state.health,
    checks: state.checks.map((c) => ({
      ...c,
      ...(c.detail !== undefined ? { detail: [...c.detail] } : {}),
    })),
    failureDomain: state.failureDomain,
    replicas: { ...state.replicas },
    osds: state.osds.map((o) => ({ ...o })),
    disks: state.disks.map((d) => ({ ...d })),
    monitors: state.monitors.map((m) => ({ ...m })),
    pgStates: state.pgStates.map((p) => ({ ...p })),
    pgTotal: state.pgTotal,
    usage: { ...state.usage },
    ratios: { ...state.ratios },
    flags: [...state.flags],
  };
  if (state.degradedObjects !== undefined) {
    cloned.degradedObjects = { ...state.degradedObjects };
  }
  if (state.bucketFlags !== undefined) {
    cloned.bucketFlags = state.bucketFlags.map((bf) => ({
      bucket: bf.bucket,
      flags: [...bf.flags],
    }));
  }
  if (state.recovery !== undefined) {
    cloned.recovery = {
      bytesPerSec: state.recovery.bytesPerSec,
      objectsPerSec: state.recovery.objectsPerSec,
      flows: state.recovery.flows.map((f) => ({ ...f })),
    };
  }
  return cloned;
}
