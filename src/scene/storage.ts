import * as THREE from "three";
import {
  STATUS_COLORS,
  type ClusterSnapshot,
  type DiskLayout,
  type DiskState,
  type Id,
  type NodeState,
  type OsdState,
  type SimEvent,
  type StorageClusterState,
  type WorkloadState,
} from "../core/contracts";
import {
  HEADER_HEIGHT,
  RACK_INNER_WIDTH,
  SERVER_FRONT_Z,
  clamp,
  type DatacenterLayout,
  type ServerPlacement,
} from "./layout";
import {
  computeResolvedNetworkLinks,
  type ResolvedNetworkLink,
} from "./network";

// ---------------------------------------------------------------------------
// Color-blind-safe storage visual palette (always paired with icon/text)
// ---------------------------------------------------------------------------

export const STORAGE_COLORS = {
  diskOk: "#22c55e",
  diskOkDegraded: "#f59e0b",
  diskFailed: "#f59e0b",
  diskFailedAlert: STATUS_COLORS.failed,
  diskRemoved: "#0b1019",
  diskNew: "#38bdf8",
  diskNewBright: "#e0f2fe",
  fillHealthy: "#2dd4bf",
  fillNearfull: "#f59e0b",
  fillBackfillfull: "#f97316",
  fillFull: STATUS_COLORS.failed,
  fillDegraded: "#94a3b8",
  recoveryPath: "#22d3ee",
  recoveryBead: "#67e8f9",
  nooutBg: "#271804",
  nooutBorder: "#f59e0b",
  nooutText: "#fef3c7",
  lockBg: "#2e0d14",
  lockBorder: "#f59e0b",
  lockText: "#fef08a",
  frozenTint: "#bae6fd",
  frozenBorder: "#38bdf8",
  frozenBadgeBg: "#0a2038",
  copyHealthy: "#22c55e",
  copyDegraded: "#f59e0b",
  copyBlocked: STATUS_COLORS.failed,
} as const;

/**
 * Left bezel drive-bay region on bare-metal servers (in server-local X).
 * Matches `createServerFrontTexture`'s left drive-bay zone and stays completely
 * clear of the right-hand nameplate (`x = -0.20 .. +0.82`).
 */
export const DRIVE_BAY_REGION = {
  minX: -RACK_INNER_WIDTH * 0.482, // -0.906
  maxX: -0.232,
  width: RACK_INNER_WIDTH * 0.482 - 0.232, // ~0.674
  centerX: (-RACK_INNER_WIDTH * 0.482 - 0.232) * 0.5, // ~-0.569
} as const;

export const DEFAULT_STORAGE_RATIOS = {
  nearfull: 0.75,
  backfillfull: 0.80,
  full: 0.85,
} as const;

export type DiskFillLevel = "empty" | "normal" | "nearfull" | "backfillfull" | "full";
export type DiskLedMode = "ok-active" | "ok-degraded" | "failed" | "removed" | "new";

export interface ResolvedDiskBay {
  disk: DiskLayout;
  serverId: Id;
  bayIndex: number;
  bayCountOnServer: number;
  localX: number;
  localY: number;
  width: number;
  height: number;
  health: DiskState["health"];
  osdId?: number;
  osdUp: boolean;
  osdIn: boolean;
  osdStatus?: OsdState["status"];
  usedFraction: number;
  fillLevel: DiskFillLevel;
  fillColorHex: string;
  ledMode: DiskLedMode;
  ledColorHex: string;
  ratios: { nearfull: number; backfillfull: number; full: number };
  label: string;
  tooltipText: string;
}

export interface ResolvedRecoveryFlow {
  key: string;
  fromNodeId: Id;
  toNodeId: Id;
  pgs: number;
  sameRack: boolean;
  viaLinks: Id[];
  points: THREE.Vector3[];
  cumulativeLengths: number[];
  totalLength: number;
  beadCount: number;
  beadRadius: number;
  beadSpeed: number;
}

export interface ResolvedNooutFlags {
  clusterNoout: boolean;
  clusterFlags: string[];
  rackNooutIds: Set<Id>;
  rackBucketLabels: Map<Id, string>;
}

export interface StorageCopyHealth {
  size: number;
  minSize: number;
  healthyCopies: number;
  severity: "healthy" | "degraded" | "blocked";
  headline: string;
  detail: string;
  degradedPgs: number;
  inactivePgs: number;
  downPgs: number;
  toofullPgs: number;
  recovering: boolean;
  pgTotal: number;
  accentHex: string;
}

export interface RackStorageSummary {
  rackId: Id;
  rackLabel: string;
  totalOsds: number;
  upOsds: number;
  inOsds: number;
  failedDisks: number;
  removedDisks: number;
  newDisks: number;
  maxUsedFraction: number;
  maxFillLevel: DiskFillLevel;
  ratios: { nearfull: number; backfillfull: number; full: number };
  status: "healthy" | "degraded" | "offline";
  hasNoout: boolean;
  nooutBucket?: string;
  accentHex: string;
}

export interface DrainBlockLockInfo {
  nodeId: Id;
  workloadId: Id;
  reason: string;
  pdbLabel: string;
}

// ---------------------------------------------------------------------------
// Presence & topology helpers
// ---------------------------------------------------------------------------

export function hasStorageData(
  snapshot: Pick<ClusterSnapshot, "datacenter" | "storage"> | null | undefined,
): boolean {
  return Boolean(
    snapshot &&
      ((snapshot.datacenter.disks && snapshot.datacenter.disks.length > 0) ||
        snapshot.storage),
  );
}

/**
 * Unique server IDs participating in storage (carrying data disks or OSDs).
 * Used to frame the `"storage"` camera preset tightly on the storage workers.
 */
export function getStorageServerIds(
  snapshot: Pick<ClusterSnapshot, "datacenter" | "storage"> | null | undefined,
): Id[] {
  if (!snapshot) return [];
  const seen = new Set<Id>();
  const out: Id[] = [];
  if (snapshot.datacenter.disks) {
    for (const d of snapshot.datacenter.disks) {
      if (!seen.has(d.serverId)) {
        seen.add(d.serverId);
        out.push(d.serverId);
      }
    }
  }
  if (snapshot.storage) {
    for (const osd of snapshot.storage.osds) {
      if (!seen.has(osd.nodeId)) {
        seen.add(osd.nodeId);
        out.push(osd.nodeId);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Drive-bay layout & disk/OSD visual state mapping
// ---------------------------------------------------------------------------

export function classifyFillLevel(
  usedFraction: number,
  ratios: { nearfull: number; backfillfull: number; full: number } = DEFAULT_STORAGE_RATIOS,
): DiskFillLevel {
  const f = clamp(Number.isFinite(usedFraction) ? usedFraction : 0, 0, 1);
  if (f <= 0.001) return "empty";
  if (f >= ratios.full) return "full";
  if (f >= ratios.backfillfull) return "backfillfull";
  if (f >= ratios.nearfull) return "nearfull";
  return "normal";
}

export function getFillColorForLevel(
  level: DiskFillLevel,
  osdHealthy: boolean,
): string {
  if (level === "full") return STORAGE_COLORS.fillFull;
  if (level === "backfillfull") return STORAGE_COLORS.fillBackfillfull;
  if (level === "nearfull") return STORAGE_COLORS.fillNearfull;
  if (level === "empty") return "#334155";
  return osdHealthy ? STORAGE_COLORS.fillHealthy : STORAGE_COLORS.fillDegraded;
}

function formatDiskCapacityLabel(disk: DiskLayout): string {
  const model = disk.model.trim();
  if (model) return model;
  return `${disk.sizeTiB.toFixed(2)} TiB`;
}

/**
 * Compute front-bezel drive bay placements and live visual states for every disk
 * in `snapshot.datacenter.disks`. Returns `[]` when `datacenter.disks` is absent.
 */
export function computeServerDiskBays(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
): ResolvedDiskBay[] {
  const rawDisks = snapshot.datacenter.disks;
  if (!rawDisks || rawDisks.length === 0) {
    return [];
  }

  const storage = snapshot.storage;
  const ratios = storage?.ratios ?? DEFAULT_STORAGE_RATIOS;

  const diskStateById = new Map<Id, DiskState>();
  const osdByDiskId = new Map<Id, OsdState>();
  const osdById = new Map<number, OsdState>();

  if (storage) {
    for (const ds of storage.disks) {
      diskStateById.set(ds.id, ds);
    }
    for (const osd of storage.osds) {
      osdById.set(osd.id, osd);
      if (osd.diskId) {
        osdByDiskId.set(osd.diskId, osd);
      }
    }
  }

  // Group disks per server and sort 0-based left-to-right by `bay`
  const disksByServer = new Map<Id, DiskLayout[]>();
  for (const disk of rawDisks) {
    if (!layout.serverById.has(disk.serverId)) continue;
    let list = disksByServer.get(disk.serverId);
    if (!list) {
      list = [];
      disksByServer.set(disk.serverId, list);
    }
    list.push(disk);
  }

  const results: ResolvedDiskBay[] = [];

  for (const [serverId, serverDisks] of disksByServer) {
    const sp = layout.serverById.get(serverId);
    if (!sp) continue;

    const sorted = [...serverDisks].sort((a, b) => {
      if (a.bay !== b.bay) return a.bay - b.bay;
      return a.id.localeCompare(b.id);
    });

    const count = sorted.length;
    const is2U = sp.server.formFactor === "2U";
    const rows = is2U && count >= 4 ? 2 : 1;
    const cols = Math.ceil(count / rows);

    const gapX = cols >= 3 ? 0.018 : 0.024;
    const gapY = 0.016;
    const padX = 0.008;
    const padY = 0.014;

    const usableW = DRIVE_BAY_REGION.width - padX * 2;
    const usableH = sp.chassisHeight - padY * 2;
    const bayW = (usableW - gapX * (cols - 1)) / cols;
    const bayH = (usableH - gapY * (rows - 1)) / rows;

    for (let i = 0; i < count; i++) {
      const disk = sorted[i]!;
      const col = i % cols;
      const row = Math.floor(i / cols);

      const localX =
        DRIVE_BAY_REGION.minX + padX + bayW * 0.5 + col * (bayW + gapX);
      const localY =
        rows === 1
          ? 0
          : usableH * 0.5 - bayH * 0.5 - row * (bayH + gapY);

      const ds = diskStateById.get(disk.id);
      const health: DiskState["health"] = ds?.health ?? "ok";

      const matchedOsd =
        osdByDiskId.get(disk.id) ??
        (ds?.osdId !== undefined ? osdById.get(ds.osdId) : undefined);

      const osdId = matchedOsd?.id ?? ds?.osdId;
      const osdUp = matchedOsd ? matchedOsd.up && matchedOsd.status === "up" : health === "ok";
      const osdIn = matchedOsd ? matchedOsd.in : health === "ok";
      const osdStatus = matchedOsd?.status;

      const usedFraction =
        health === "removed" || health === "new"
          ? 0
          : clamp(matchedOsd?.usedFraction ?? 0, 0, 1);

      const fillLevel: DiskFillLevel =
        health === "removed" || health === "new"
          ? "empty"
          : classifyFillLevel(usedFraction, ratios);

      const osdHealthy = health === "ok" && osdUp && osdIn;
      const fillColorHex =
        health === "failed"
          ? STORAGE_COLORS.diskFailedAlert
          : getFillColorForLevel(fillLevel, osdHealthy);

      let ledMode: DiskLedMode;
      let ledColorHex: string;
      if (health === "removed") {
        ledMode = "removed";
        ledColorHex = "#1e293b";
      } else if (health === "failed") {
        ledMode = "failed";
        ledColorHex = STORAGE_COLORS.diskFailed;
      } else if (health === "new") {
        ledMode = "new";
        ledColorHex = STORAGE_COLORS.diskNew;
      } else if (!osdUp || !osdIn) {
        ledMode = "ok-degraded";
        ledColorHex = STORAGE_COLORS.diskOkDegraded;
      } else {
        ledMode = "ok-active";
        ledColorHex = STORAGE_COLORS.diskOk;
      }

      const label =
        osdId !== undefined && health !== "removed" && health !== "new"
          ? `osd.${osdId}`
          : `bay ${disk.bay}`;

      const capText = formatDiskCapacityLabel(disk);
      const pct = Math.round(usedFraction * 100);
      let stateDesc: string;
      if (health === "removed") {
        stateDesc = "removed (empty bay)";
      } else if (health === "new") {
        stateDesc = "new disk (no OSD yet)";
      } else if (health === "failed") {
        const osdDetail =
          osdId !== undefined
            ? ` (${osdStatus ?? (osdUp ? "up" : "down")}/${osdIn ? "in" : "out"})`
            : "";
        stateDesc = `failed${osdDetail}`;
      } else if (matchedOsd) {
        const ratioTag =
          fillLevel === "full"
            ? " · FULL"
            : fillLevel === "backfillfull"
              ? " · BACKFILLFULL"
              : fillLevel === "nearfull"
                ? " · NEARFULL"
                : "";
        stateDesc = `${matchedOsd.status}/${matchedOsd.in ? "in" : "out"} · ${pct}% used${ratioTag}`;
      } else {
        stateDesc = `ok · ${pct}% used`;
      }

      const tooltipPrefix =
        osdId !== undefined && health !== "removed" && health !== "new"
          ? `osd.${osdId}`
          : `${disk.serverId} bay ${disk.bay}`;

      results.push({
        disk,
        serverId,
        bayIndex: i,
        bayCountOnServer: count,
        localX,
        localY,
        width: bayW,
        height: bayH,
        health,
        osdId,
        osdUp,
        osdIn,
        osdStatus,
        usedFraction,
        fillLevel,
        fillColorHex,
        ledMode,
        ledColorHex,
        ratios: { ...ratios },
        label,
        tooltipText: `${tooltipPrefix} · ${capText} · ${stateDesc}`,
      });
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Recovery traffic routing along Lesson 7's network cables
// ---------------------------------------------------------------------------

interface CableGraphEdge {
  toKey: string;
  link: ResolvedNetworkLink;
  reverse: boolean;
  cost: number;
}

function linkEndKey(end: ResolvedNetworkLink["layout"]["a"]): string | null {
  if (end.kind === "server") return `server:${end.id}`;
  if (end.kind === "device") return `device:${end.id}`;
  return null;
}

function computeCumulativeLengths(points: readonly THREE.Vector3[]): {
  cumulative: number[];
  total: number;
} {
  const cumulative: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += points[i]!.distanceTo(points[i - 1]!);
    cumulative.push(total);
  }
  return { cumulative, total };
}

function appendPolylinePoints(
  target: THREE.Vector3[],
  pts: readonly THREE.Vector3[],
  reverse: boolean,
): void {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const pt = reverse ? pts[n - 1 - i]! : pts[i]!;
    const last = target[target.length - 1];
    if (!last || last.distanceToSquared(pt) > 1e-6) {
      target.push(pt.clone());
    }
  }
}

function buildFallbackRecoveryArc(
  from: ServerPlacement,
  to: ServerPlacement,
): THREE.Vector3[] {
  const p0 = new THREE.Vector3(from.centerX - 0.56, from.centerY, from.frontZ + 0.08);
  const p3 = new THREE.Vector3(to.centerX - 0.56, to.centerY, to.frontZ + 0.08);
  const dist = p0.distanceTo(p3);
  const liftY = clamp(0.28 + dist * 0.14, 0.28, 1.1);
  const pushZ = clamp(0.35 + dist * 0.08, 0.35, 0.85);
  const midY = Math.max(p0.y, p3.y) + liftY;
  const p1 = new THREE.Vector3(
    THREE.MathUtils.lerp(p0.x, p3.x, 0.25),
    midY,
    p0.z + pushZ,
  );
  const p2 = new THREE.Vector3(
    THREE.MathUtils.lerp(p0.x, p3.x, 0.75),
    midY,
    p3.z + pushZ,
  );

  const pts: THREE.Vector3[] = [];
  const segs = 12;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    pts.push(
      new THREE.Vector3(
        mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
        mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
        mt2 * mt * p0.z + 3 * mt2 * t * p1.z + 3 * mt * t2 * p2.z + t2 * t * p3.z,
      ),
    );
  }
  return pts;
}

/**
 * Logarithmic playback-speed multiplier for storage recovery beads so traffic
 * stays clearly legible from 1x through 300x+.
 */
export function computeRecoveryFlowSpeedScale(playbackSpeed: number): number {
  const safe = Number.isFinite(playbackSpeed) ? Math.max(1, playbackSpeed) : 1;
  return clamp(0.65 + 0.35 * Math.log10(safe), 0.65, 1.55);
}

/**
 * Route each `StorageRecoveryFlow` in `snapshot.storage.recovery.flows` along
 * the active Lesson 7 cable paths (`datacenter.networkLinks`).
 * Same-rack flows travel server → rack leaf → server; cross-rack flows travel
 * server → leaf → spine → leaf → server.
 */
export function resolveRecoveryFlowPaths(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
  resolvedLinks?: readonly ResolvedNetworkLink[],
): ResolvedRecoveryFlow[] {
  const flows = snapshot.storage?.recovery?.flows;
  if (!flows || flows.length === 0) {
    return [];
  }

  const links =
    resolvedLinks && resolvedLinks.length > 0
      ? resolvedLinks
      : computeResolvedNetworkLinks(snapshot, layout).links;

  // Build weighted undirected graph of up data + uplink cables
  const adj = new Map<string, CableGraphEdge[]>();
  const pushEdge = (fromKey: string, edge: CableGraphEdge) => {
    let list = adj.get(fromKey);
    if (!list) {
      list = [];
      adj.set(fromKey, list);
    }
    list.push(edge);
  };

  for (const link of links) {
    if (link.status !== "up") continue;
    if (link.layout.role !== "data" && link.layout.role !== "uplink") continue;
    const keyA = linkEndKey(link.layout.a);
    const keyB = linkEndKey(link.layout.b);
    if (!keyA || !keyB || link.points.length < 2) continue;

    // Determine which end corresponds to link.points[0] vs link.points[last]
    // In network.ts:
    //   - role "data": points[0] is device port, points[last] is server edge.
    //   - role "uplink" (same rack): points[0] is upper device, points[last] is lower device.
    //   - role "uplink" (cross rack): points[0] is left device, points[last] is right device.
    // Rather than hard-coding end order, check actual proximity of endpoints to points[0].
    const posA = getEndpointApproxPos(link.layout.a, layout);
    const posB = getEndpointApproxPos(link.layout.b, layout);
    let aIsStart = true;
    if (posA && posB) {
      const startPt = link.points[0]!;
      aIsStart = posA.distanceToSquared(startPt) <= posB.distanceToSquared(startPt);
    }

    // Prefer active data/primary uplink cables over standby links
    const cost = link.active ? (link.isSecondaryPath ? 1.2 : 1.0) : 3.5;

    pushEdge(keyA, { toKey: keyB, link, reverse: !aIsStart, cost });
    pushEdge(keyB, { toKey: keyA, link, reverse: aIsStart, cost });
  }

  const results: ResolvedRecoveryFlow[] = [];

  for (const flow of flows) {
    if (flow.pgs <= 0 || flow.fromNodeId === flow.toNodeId) continue;
    const fromSp = layout.serverById.get(flow.fromNodeId);
    const toSp = layout.serverById.get(flow.toNodeId);
    if (!fromSp || !toSp) continue;

    const startKey = `server:${flow.fromNodeId}`;
    const goalKey = `server:${flow.toNodeId}`;
    const pathEdges = findShortestCablePath(adj, startKey, goalKey);

    let points: THREE.Vector3[] = [];
    const viaLinks: Id[] = [];

    if (pathEdges && pathEdges.length > 0) {
      for (const edge of pathEdges) {
        viaLinks.push(edge.link.layout.id);
        appendPolylinePoints(points, edge.link.points, edge.reverse);
      }
    } else {
      points = buildFallbackRecoveryArc(fromSp, toSp);
    }

    if (points.length < 2) continue;
    const { cumulative, total } = computeCumulativeLengths(points);
    const sameRack = fromSp.rackId === toSp.rackId;

    const beadCount = clamp(Math.ceil(flow.pgs / 8), 2, 7);
    const beadRadius = clamp(0.044 + Math.sqrt(flow.pgs) * 0.0045, 0.046, 0.084);
    const beadSpeed = sameRack ? 0.56 : 0.34;

    results.push({
      key: `${flow.fromNodeId}->${flow.toNodeId}`,
      fromNodeId: flow.fromNodeId,
      toNodeId: flow.toNodeId,
      pgs: flow.pgs,
      sameRack,
      viaLinks,
      points,
      cumulativeLengths: cumulative,
      totalLength: total,
      beadCount,
      beadRadius,
      beadSpeed,
    });
  }

  return results;
}

function getEndpointApproxPos(
  end: ResolvedNetworkLink["layout"]["a"],
  layout: DatacenterLayout,
): THREE.Vector3 | null {
  if (end.kind === "server") {
    const sp = layout.serverById.get(end.id);
    return sp ? new THREE.Vector3(sp.centerX, sp.centerY, sp.frontZ) : null;
  }
  if (end.kind === "device") {
    const nd = layout.networkDeviceById.get(end.id);
    return nd ? new THREE.Vector3(nd.centerX, nd.centerY, nd.frontZ) : null;
  }
  return null;
}

function findShortestCablePath(
  adj: ReadonlyMap<string, CableGraphEdge[]>,
  startKey: string,
  goalKey: string,
): CableGraphEdge[] | null {
  if (!adj.has(startKey) || !adj.has(goalKey)) return null;

  const dist = new Map<string, number>([[startKey, 0]]);
  const prev = new Map<string, { node: string; edge: CableGraphEdge }>();
  const visited = new Set<string>();

  while (true) {
    let bestNode: string | null = null;
    let bestDist = Infinity;
    for (const [node, d] of dist) {
      if (!visited.has(node) && d < bestDist) {
        bestDist = d;
        bestNode = node;
      }
    }
    if (!bestNode) break;
    if (bestNode === goalKey) {
      const path: CableGraphEdge[] = [];
      let cur = goalKey;
      while (cur !== startKey) {
        const step = prev.get(cur);
        if (!step) return null;
        path.push(step.edge);
        cur = step.node;
      }
      path.reverse();
      return path;
    }
    visited.add(bestNode);
    const edges = adj.get(bestNode);
    if (!edges) continue;
    for (const edge of edges) {
      if (visited.has(edge.toKey)) continue;
      const cand = bestDist + edge.cost;
      if (cand < (dist.get(edge.toKey) ?? Infinity)) {
        dist.set(edge.toKey, cand);
        prev.set(edge.toKey, { node: bestNode, edge });
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// `noout` flag resolution (cluster-wide + per-CRUSH-bucket)
// ---------------------------------------------------------------------------

function normalizeBucketSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function parseCrushTokens(location: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of location.split(",")) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      const k = part.slice(0, eq).trim().toLowerCase();
      const v = part.slice(eq + 1).trim();
      if (k && v) out[k] = v;
    }
  }
  return out;
}

export function resolveNooutFlags(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
): ResolvedNooutFlags {
  const storage = snapshot.storage;
  const rackNooutIds = new Set<Id>();
  const rackBucketLabels = new Map<Id, string>();
  if (!storage) {
    return {
      clusterNoout: false,
      clusterFlags: [],
      rackNooutIds,
      rackBucketLabels,
    };
  }

  const clusterFlags = storage.flags.map((f) => f.trim()).filter(Boolean);
  const clusterNoout = clusterFlags.some((f) => f.toLowerCase() === "noout");

  if (storage.bucketFlags && storage.bucketFlags.length > 0) {
    // Build slug -> rackId lookup from layout racks + OSD CRUSH locations
    const rackBySlug = new Map<string, Id>();
    for (const rp of layout.racks) {
      rackBySlug.set(rp.rack.id.toLowerCase(), rp.rack.id);
      rackBySlug.set(normalizeBucketSlug(rp.rack.label), rp.rack.id);
    }

    const racksByCrushBucket = new Map<string, Set<Id>>();
    for (const osd of storage.osds) {
      const sp = layout.serverById.get(osd.nodeId);
      if (!sp) continue;
      const tokens = parseCrushTokens(osd.crushLocation);
      for (const key of ["rack", "host", "zone"]) {
        const val = tokens[key];
        if (!val) continue;
        const lower = val.toLowerCase();
        let set = racksByCrushBucket.get(lower);
        if (!set) {
          set = new Set<Id>();
          racksByCrushBucket.set(lower, set);
        }
        set.add(sp.rackId);
      }
    }

    for (const bf of storage.bucketFlags) {
      const hasNoout = bf.flags.some((f) => f.trim().toLowerCase() === "noout");
      if (!hasNoout) continue;
      const bucket = bf.bucket.trim();
      if (!bucket) continue;
      const lower = bucket.toLowerCase();
      const slug = normalizeBucketSlug(bucket);

      const direct = rackBySlug.get(lower) ?? rackBySlug.get(slug);
      if (direct) {
        rackNooutIds.add(direct);
        rackBucketLabels.set(direct, bucket);
        continue;
      }
      const fromCrush = racksByCrushBucket.get(lower);
      if (fromCrush) {
        for (const rId of fromCrush) {
          rackNooutIds.add(rId);
          rackBucketLabels.set(rId, bucket);
        }
      }
    }
  }

  return {
    clusterNoout,
    clusterFlags,
    rackNooutIds,
    rackBucketLabels,
  };
}

// ---------------------------------------------------------------------------
// Copy-count health & per-rack storage summaries
// ---------------------------------------------------------------------------

export function computeStorageCopyHealth(
  snapshot: Pick<ClusterSnapshot, "storage" | "workloads">,
): StorageCopyHealth | null {
  const storage = snapshot.storage;
  if (!storage) return null;

  const size = Math.max(1, storage.replicas.size);
  const minSize = Math.max(1, Math.min(size, storage.replicas.minSize));

  let degradedPgs = 0;
  let inactivePgs = 0;
  let downPgs = 0;
  let toofullPgs = 0;
  let recoveringPgs = 0;

  for (const entry of storage.pgStates) {
    if (entry.count <= 0) continue;
    const tokens = new Set(
      entry.state
        .toLowerCase()
        .split("+")
        .map((t) => t.trim())
        .filter(Boolean),
    );
    const isActive = tokens.has("active");
    if (tokens.has("down")) {
      downPgs += entry.count;
      inactivePgs += entry.count;
    } else if (!isActive || tokens.has("peered") || tokens.has("stale")) {
      inactivePgs += entry.count;
    }
    if (
      tokens.has("degraded") ||
      tokens.has("undersized") ||
      tokens.has("remapped") ||
      tokens.has("backfilling") ||
      tokens.has("backfill_wait") ||
      tokens.has("recovering") ||
      tokens.has("recovery_wait")
    ) {
      degradedPgs += entry.count;
    }
    if (tokens.has("backfill_toofull")) {
      toofullPgs += entry.count;
    }
    if (tokens.has("backfilling") || tokens.has("recovering")) {
      recoveringPgs += entry.count;
    }
  }

  const recovering =
    recoveringPgs > 0 || Boolean(storage.recovery && storage.recovery.flows.length > 0);
  const anyWorkloadBlocked = snapshot.workloads.some((w) => Boolean(w.storageBlocked));
  const anyOsdFull =
    storage.checks.some((c) => c.code === "OSD_FULL" || c.code === "POOL_FULL") ||
    storage.osds.some((o) => o.up && o.usedFraction >= storage.ratios.full);

  const totalMons = storage.monitors.length;
  const quorumMons = storage.monitors.filter((m) => m.inQuorum).length;
  const monPart = totalMons > 0 ? ` · mons ${quorumMons}/${totalMons}` : "";
  const baseDetail = `min_size ${minSize} · domain: ${storage.failureDomain}${monPart}`;

  if (downPgs > 0) {
    return {
      size,
      minSize,
      healthyCopies: 0,
      severity: "blocked",
      headline: `0/${size} COPIES · I/O BLOCKED`,
      detail: `${downPgs} PGs down · ${baseDetail}`,
      degradedPgs,
      inactivePgs,
      downPgs,
      toofullPgs,
      recovering,
      pgTotal: storage.pgTotal,
      accentHex: STORAGE_COLORS.copyBlocked,
    };
  }

  if (inactivePgs > 0) {
    const copies = Math.max(1, minSize - 1);
    return {
      size,
      minSize,
      healthyCopies: copies,
      severity: "blocked",
      headline: `${copies}/${size} COPIES · I/O BLOCKED`,
      detail: `${inactivePgs} PGs inactive (< min_size ${minSize}) · ${baseDetail}`,
      degradedPgs,
      inactivePgs,
      downPgs,
      toofullPgs,
      recovering,
      pgTotal: storage.pgTotal,
      accentHex: STORAGE_COLORS.copyBlocked,
    };
  }

  if (anyOsdFull || anyWorkloadBlocked) {
    const copies = degradedPgs > 0 ? Math.max(minSize, size - 1) : size;
    return {
      size,
      minSize,
      healthyCopies: copies,
      severity: "blocked",
      headline: anyOsdFull
        ? `${copies}/${size} COPIES · WRITES BLOCKED (FULL)`
        : `${copies}/${size} COPIES · I/O BLOCKED`,
      detail: anyOsdFull
        ? `OSD full (>= ${Math.round(storage.ratios.full * 100)}%) · ${baseDetail}`
        : baseDetail,
      degradedPgs,
      inactivePgs,
      downPgs,
      toofullPgs,
      recovering,
      pgTotal: storage.pgTotal,
      accentHex: STORAGE_COLORS.copyBlocked,
    };
  }

  if (degradedPgs > 0) {
    const copies = Math.max(minSize, size - 1);
    const suffix =
      toofullPgs > 0
        ? "BACKFILL TOOFULL"
        : recovering
          ? "REBUILDING"
          : "DEGRADED";
    return {
      size,
      minSize,
      healthyCopies: copies,
      severity: "degraded",
      headline: `${copies}/${size} COPIES · ${suffix}`,
      detail: `${degradedPgs}/${storage.pgTotal} PGs degraded · ${baseDetail}`,
      degradedPgs,
      inactivePgs,
      downPgs,
      toofullPgs,
      recovering,
      pgTotal: storage.pgTotal,
      accentHex: STORAGE_COLORS.copyDegraded,
    };
  }

  return {
    size,
    minSize,
    healthyCopies: size,
    severity: "healthy",
    headline: `${size}/${size} COPIES · HEALTHY`,
    detail: `${storage.pgTotal}/${storage.pgTotal} PGs clean · ${baseDetail}`,
    degradedPgs: 0,
    inactivePgs: 0,
    downPgs: 0,
    toofullPgs: 0,
    recovering: false,
    pgTotal: storage.pgTotal,
    accentHex: STORAGE_COLORS.copyHealthy,
  };
}

export function computeRackStorageSummaries(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
): RackStorageSummary[] {
  const storage = snapshot.storage;
  if (!storage) return [];

  const noout = resolveNooutFlags(snapshot, layout);
  const diskStateById = new Map<Id, DiskState>(storage.disks.map((d) => [d.id, d]));

  const osdsByRack = new Map<Id, OsdState[]>();
  for (const osd of storage.osds) {
    const sp = layout.serverById.get(osd.nodeId);
    if (!sp) continue;
    let list = osdsByRack.get(sp.rackId);
    if (!list) {
      list = [];
      osdsByRack.set(sp.rackId, list);
    }
    list.push(osd);
  }

  const disksByRack = new Map<Id, DiskLayout[]>();
  for (const disk of snapshot.datacenter.disks ?? []) {
    const sp = layout.serverById.get(disk.serverId);
    if (!sp) continue;
    let list = disksByRack.get(sp.rackId);
    if (!list) {
      list = [];
      disksByRack.set(sp.rackId, list);
    }
    list.push(disk);
  }

  const summaries: RackStorageSummary[] = [];
  for (const rp of layout.racks) {
    const osds = osdsByRack.get(rp.rack.id) ?? [];
    const disks = disksByRack.get(rp.rack.id) ?? [];
    if (osds.length === 0 && disks.length === 0) continue;

    let upOsds = 0;
    let inOsds = 0;
    let maxUsedFraction = 0;
    for (const o of osds) {
      if (o.up && o.status === "up") upOsds++;
      if (o.in) inOsds++;
      if (o.up && o.usedFraction > maxUsedFraction) {
        maxUsedFraction = o.usedFraction;
      }
    }

    let failedDisks = 0;
    let removedDisks = 0;
    let newDisks = 0;
    for (const d of disks) {
      const h = diskStateById.get(d.id)?.health ?? "ok";
      if (h === "failed") failedDisks++;
      else if (h === "removed") removedDisks++;
      else if (h === "new") newDisks++;
    }

    const maxFillLevel = classifyFillLevel(maxUsedFraction, storage.ratios);
    const totalOsds = osds.length;
    const status: RackStorageSummary["status"] =
      totalOsds > 0 && upOsds === 0
        ? "offline"
        : upOsds < totalOsds ||
            inOsds < totalOsds ||
            failedDisks > 0 ||
            removedDisks > 0 ||
            maxUsedFraction >= storage.ratios.nearfull
          ? "degraded"
          : "healthy";

    const hasNoout = noout.rackNooutIds.has(rp.rack.id);
    const accentHex =
      status === "offline"
        ? STORAGE_COLORS.copyBlocked
        : status === "degraded" || hasNoout
          ? STORAGE_COLORS.copyDegraded
          : STORAGE_COLORS.copyHealthy;

    summaries.push({
      rackId: rp.rack.id,
      rackLabel: rp.rack.label,
      totalOsds,
      upOsds,
      inOsds,
      failedDisks,
      removedDisks,
      newDisks,
      maxUsedFraction,
      maxFillLevel,
      ratios: { ...storage.ratios },
      status,
      hasNoout,
      nooutBucket: noout.rackBucketLabels.get(rp.rack.id),
      accentHex,
    });
  }

  return summaries;
}

// ---------------------------------------------------------------------------
// Blocked workloads helper & PDB label extraction
// ---------------------------------------------------------------------------

export function getBlockedWorkloadsOnServer(
  snapshot: Pick<ClusterSnapshot, "workloads" | "pods">,
  serverId: Id,
): WorkloadState[] {
  const blockedById = new Map<Id, WorkloadState>();
  for (const wl of snapshot.workloads) {
    if (wl.storageBlocked) {
      blockedById.set(wl.id, wl);
    }
  }
  if (blockedById.size === 0) return [];

  const found: WorkloadState[] = [];
  const seen = new Set<Id>();
  for (const pod of snapshot.pods) {
    if (pod.nodeId !== serverId || pod.phase === "pending") continue;
    const wl = blockedById.get(pod.workloadId);
    if (wl && !seen.has(wl.id)) {
      seen.add(wl.id);
      found.push(wl);
    }
  }
  return found;
}

/**
 * Extract a concise, projector-readable PDB / blocker label from a drain-blocked
 * event reason (platform-neutral).
 */
export function extractPdbLabel(reason: string, fallbackWorkloadId?: Id): string {
  const trimmed = reason.trim();
  if (!trimmed) {
    return fallbackWorkloadId || "PDB";
  }
  const pdbMatch = trimmed.match(
    /\b(?:pdb|disruption\s+budget)\s*[:=]?\s*["'`]?([a-z0-9._-]+)["'`]?/i,
  );
  if (pdbMatch?.[1]) {
    return pdbMatch[1];
  }
  const blockedByMatch = trimmed.match(
    /\bblocked\s+by\s+(?:pdb\s+)?["'`]?([a-z0-9._-]+)["'`]?/i,
  );
  if (blockedByMatch?.[1]) {
    return blockedByMatch[1];
  }
  const quoted = trimmed.match(/["'`]([a-z0-9._-]+)["'`]/i);
  if (quoted?.[1]) {
    return quoted[1];
  }
  if (trimmed.length > 32) {
    return `${trimmed.slice(0, 31).trimEnd()}…`;
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Banner vertical anchor helper (avoids switches, non-storage servers & headers)
// ---------------------------------------------------------------------------

export interface StorageHudPlacements {
  rackPillYByRack: Map<Id, number>;
  clusterCenterX: number;
  copyBannerY: number;
  nooutBannerY: number;
  topExtentY: number;
}

export function computeStorageHudPlacements(
  layout: DatacenterLayout,
  storageRackIds: ReadonlySet<Id>,
  storageServerIds?: readonly Id[],
): StorageHudPlacements {
  const storageServerSet = new Set<Id>(storageServerIds ?? []);
  const rackPillYByRack = new Map<Id, number>();

  interface RackInfo {
    rackId: Id;
    centerX: number;
    pillY: number;
    minDevBottomY: number;
    hasServersAbove: boolean;
  }
  const rackInfos: RackInfo[] = [];

  for (const rp of layout.racks) {
    if (storageRackIds.size > 0 && !storageRackIds.has(rp.rack.id)) continue;
    const rackServers = layout.servers.filter((s) => s.rackId === rp.rack.id);
    if (rackServers.length === 0) continue;

    const rackStorageServers =
      storageServerSet.size > 0
        ? rackServers.filter((s) => storageServerSet.has(s.server.id))
        : rackServers;
    const effectiveStorageServers =
      rackStorageServers.length > 0 ? rackStorageServers : rackServers;

    let maxStorageTopY = -Infinity;
    for (const sp of effectiveStorageServers) {
      maxStorageTopY = Math.max(maxStorageTopY, sp.topY);
    }
    let maxAllTopY = -Infinity;
    for (const sp of rackServers) {
      maxAllTopY = Math.max(maxAllTopY, sp.topY);
    }

    let minAboveBottomY = Infinity;
    for (const sp of rackServers) {
      if (sp.bottomY >= maxStorageTopY - 0.01) {
        minAboveBottomY = Math.min(minAboveBottomY, sp.bottomY);
      }
    }

    let minDevBottomY = rp.totalHeight - HEADER_HEIGHT;
    for (const nd of layout.networkDevices) {
      if (nd.rackId === rp.rack.id) {
        minDevBottomY = Math.min(minDevBottomY, nd.bottomY);
      }
    }

    const hasServersAbove =
      Number.isFinite(minAboveBottomY) && minAboveBottomY > maxStorageTopY;
    let pillY: number;
    if (hasServersAbove && minAboveBottomY - maxStorageTopY >= 0.46) {
      // Place pill in the clean open bay directly above this rack's storage workers
      pillY = maxStorageTopY + Math.min(0.26, (minAboveBottomY - maxStorageTopY) * 0.42);
    } else {
      // Place pill above the rack-zone label (maxAllTopY + 0.20, top ~+0.32), below switches
      pillY = Math.min(minDevBottomY - 0.18, maxAllTopY + 0.48);
    }

    rackPillYByRack.set(rp.rack.id, pillY);
    rackInfos.push({
      rackId: rp.rack.id,
      centerX: rp.centerX,
      pillY,
      minDevBottomY,
      hasServersAbove,
    });
  }

  if (rackInfos.length === 0) {
    return {
      rackPillYByRack,
      clusterCenterX: 0,
      copyBannerY: 5.2,
      nooutBannerY: 5.74,
      topExtentY: 6.0,
    };
  }

  // Anchor the cluster copy-count & NOOUT banners over racks without tall non-storage
  // servers (e.g. Rack B + Rack C) so they never overlap control-plane servers or switches.
  const clearRacks = rackInfos.filter((r) => !r.hasServersAbove);
  const anchorRacks = clearRacks.length >= 2 ? clearRacks : rackInfos;

  let sumX = 0;
  let maxPillTopY = -Infinity;
  let minDevBottomY = Infinity;
  for (const r of anchorRacks) {
    sumX += r.centerX;
    maxPillTopY = Math.max(maxPillTopY, r.pillY + 0.14);
    minDevBottomY = Math.min(minDevBottomY, r.minDevBottomY);
  }
  const clusterCenterX = sumX / anchorRacks.length;
  const copyBannerY = Math.min(minDevBottomY - 0.34, maxPillTopY + 0.42);
  const nooutBannerY = Math.min(minDevBottomY - 0.23, copyBannerY + 0.54);
  const topExtentY = Math.max(copyBannerY + 0.30, nooutBannerY + 0.22);

  return {
    rackPillYByRack,
    clusterCenterX,
    copyBannerY,
    nooutBannerY,
    topExtentY,
  };
}

export function computeStorageBannerY(
  layout: DatacenterLayout,
  storageRackIds: ReadonlySet<Id>,
): { rackPillY: number; clusterBannerY: number } {
  const hud = computeStorageHudPlacements(layout, storageRackIds);
  const firstPillY = hud.rackPillYByRack.values().next().value ?? hud.copyBannerY - 0.45;
  return {
    rackPillY: firstPillY,
    clusterBannerY: hud.copyBannerY,
  };
}

// ---------------------------------------------------------------------------
// Stateful animation tracker for storage events, drain locks, and auto-follow
// ---------------------------------------------------------------------------

interface ActiveDrainLock extends DrainBlockLockInfo {
  minUntil: number;
}

export class StorageAnimationTracker {
  private realTime = 0;
  private playbackSpeed = 1;
  private lastSimSeconds = -1;
  private drainLocks = new Map<Id, ActiveDrainLock>();
  private diskFlashes = new Map<Id, { until: number; duration: number; health: DiskState["health"] }>();
  private recentStorageNodes: Id[] = [];

  reset(): void {
    this.realTime = 0;
    this.lastSimSeconds = -1;
    this.drainLocks.clear();
    this.diskFlashes.clear();
    this.recentStorageNodes = [];
  }

  setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = Number.isFinite(speed) ? Math.max(1, speed) : 1;
  }

  getRealTime(): number {
    return this.realTime;
  }

  getRecentStorageNodes(): readonly Id[] {
    return this.recentStorageNodes;
  }

  private pushRecentStorageNode(nodeId: Id): void {
    const idx = this.recentStorageNodes.indexOf(nodeId);
    if (idx >= 0) {
      this.recentStorageNodes.splice(idx, 1);
    }
    this.recentStorageNodes.push(nodeId);
    if (this.recentStorageNodes.length > 16) {
      this.recentStorageNodes.shift();
    }
  }

  handleEvents(
    events: readonly SimEvent[],
    snapshot: ClusterSnapshot | null,
  ): void {
    if (events.length === 0) return;

    for (const ev of events) {
      if (ev.type === "drain-blocked") {
        const pdbLabel = extractPdbLabel(ev.reason, ev.workloadId);
        this.drainLocks.set(ev.nodeId, {
          nodeId: ev.nodeId,
          workloadId: ev.workloadId,
          reason: ev.reason,
          pdbLabel,
          minUntil: this.realTime + 3.0,
        });
        this.pushRecentStorageNode(ev.nodeId);
      } else if (ev.type === "disk-status") {
        this.diskFlashes.set(ev.diskId, {
          until: this.realTime + 1.6,
          duration: 1.6,
          health: ev.health,
        });
        const disk = snapshot?.datacenter.disks?.find((d) => d.id === ev.diskId);
        if (disk) {
          this.pushRecentStorageNode(disk.serverId);
        }
      } else if (ev.type === "osd-status") {
        const osd = snapshot?.storage?.osds.find((o) => o.id === ev.osdId);
        if (osd) {
          this.pushRecentStorageNode(osd.nodeId);
          if (osd.diskId) {
            this.diskFlashes.set(osd.diskId, {
              until: this.realTime + 1.4,
              duration: 1.4,
              health: osd.up ? "ok" : "failed",
            });
          }
        }
      } else if (ev.type === "node-lifecycle") {
        if (ev.to !== "draining" && ev.to !== "cordoned") {
          this.drainLocks.delete(ev.nodeId);
        }
      }
    }
  }

  syncSnapshot(snapshot: ClusterSnapshot): void {
    const isRewind =
      this.lastSimSeconds >= 0 && snapshot.simSeconds + 0.001 < this.lastSimSeconds;
    this.lastSimSeconds = snapshot.simSeconds;
    if (isRewind) {
      this.reset();
      this.lastSimSeconds = snapshot.simSeconds;
    }

    if (!snapshot.storage) {
      this.drainLocks.clear();
      return;
    }

    const nodeById = new Map<Id, NodeState>(snapshot.nodes.map((n) => [n.id, n]));

    // Clear locks whose node has moved past draining/cordoned
    for (const [nodeId, lock] of [...this.drainLocks]) {
      const node = nodeById.get(nodeId);
      if (!node) {
        this.drainLocks.delete(nodeId);
        continue;
      }
      if (node.lifecycle !== "draining" && node.lifecycle !== "cordoned") {
        if (this.realTime >= lock.minUntil || node.lifecycle === "ready") {
          this.drainLocks.delete(nodeId);
        }
      }
    }

    // Fallback detection if a snapshot starts mid-drain-block without a prior event
    for (const node of snapshot.nodes) {
      if (node.lifecycle !== "draining" && node.lifecycle !== "cordoned") continue;
      const act = node.activity?.trim() ?? "";
      if (
        act &&
        /\b(pdb|disruption\s+budget|blocked\s+by|drain\s+blocked|cannot\s+evict|waiting\s+for\s+pgs)\b/i.test(act) &&
        !this.drainLocks.has(node.id)
      ) {
        this.drainLocks.set(node.id, {
          nodeId: node.id,
          workloadId: "storage-pdb",
          reason: act,
          pdbLabel: extractPdbLabel(act, "OSD PDB"),
          minUntil: this.realTime + 1.5,
        });
      }
    }
  }

  step(dt: number): void {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    this.realTime += safeDt;

    for (const [diskId, flash] of [...this.diskFlashes]) {
      if (this.realTime >= flash.until) {
        this.diskFlashes.delete(diskId);
      }
    }
  }

  getDrainBlockLock(nodeId: Id): DrainBlockLockInfo | null {
    return this.drainLocks.get(nodeId) ?? null;
  }

  getDiskFlashStrength(diskId: Id): number {
    const flash = this.diskFlashes.get(diskId);
    if (!flash) return 0;
    return clamp((flash.until - this.realTime) / Math.max(0.1, flash.duration), 0, 1);
  }

  /**
   * Pick a storage server to auto-follow when all nodes are lifecycle "ready"
   * (e.g. a single dead disk or active backfill on a healthy server).
   * Returns `null` when storage is absent or completely healthy.
   */
  pickStorageAutoFollowNodeId(
    snapshot: ClusterSnapshot,
    currentFollowId: Id | null,
  ): Id | null {
    const storage = snapshot.storage;
    if (!storage) return null;

    const activeServerIds = new Set<Id>();
    const diskById = new Map<Id, DiskLayout>(
      (snapshot.datacenter.disks ?? []).map((d) => [d.id, d]),
    );

    for (const ds of storage.disks) {
      if (ds.health !== "ok") {
        const dl = diskById.get(ds.id);
        if (dl) activeServerIds.add(dl.serverId);
      }
    }
    for (const osd of storage.osds) {
      if (!osd.up || !osd.in || osd.usedFraction >= storage.ratios.full) {
        activeServerIds.add(osd.nodeId);
      }
    }
    if (storage.recovery && storage.recovery.flows.length > 0) {
      for (const flow of storage.recovery.flows) {
        if (flow.pgs > 0) {
          activeServerIds.add(flow.toNodeId);
        }
      }
    }

    if (activeServerIds.size === 0) {
      return null;
    }

    if (currentFollowId && activeServerIds.has(currentFollowId)) {
      return currentFollowId;
    }

    for (let i = this.recentStorageNodes.length - 1; i >= 0; i--) {
      const id = this.recentStorageNodes[i];
      if (id && activeServerIds.has(id)) {
        return id;
      }
    }

    // Prefer failed/removed/new disk server first, then down OSD, then recovery target
    for (const ds of storage.disks) {
      if (ds.health !== "ok") {
        const dl = diskById.get(ds.id);
        if (dl) return dl.serverId;
      }
    }
    const downOsd = storage.osds.find((o) => !o.up || !o.in);
    if (downOsd) return downOsd.nodeId;
    const flow = storage.recovery?.flows.find((f) => f.pgs > 0);
    if (flow) return flow.toNodeId;

    return null;
  }
}

export function isStorageRecoveryActive(storage: StorageClusterState | undefined): boolean {
  return Boolean(storage?.recovery?.flows.some((f) => f.pgs > 0));
}
