import type {
  StorageClusterState,
  StorageHealthCheck,
} from "../../../core/contracts";
import {
  formatCrushLocation,
  type PlacementGroup,
  type StorageEngine,
  type StorageFailureDomain,
  type StorageOsdInternal,
} from "../../../core/storage";
import { STORAGE_LESSON_VERSIONS, STORAGE_POOLS } from "../../../lessons/storage-disk-failure/cluster";

/**
 * Verbatim OpenShift Data Foundation 4.22 / Ceph / Rook commands, health checks,
 * terminal outputs, cluster logs, removal-job logs, and Prometheus alert strings.
 *
 * Strictly sourced from docs/openshift-storage-facts.md (and docs/openshift-upgrade-facts.md
 * for reused MCO drain retry lines). Never print Ceph version strings, vendor names,
 * real hostnames/IPs/MACs, `oc rsh deploy/rook-ceph-tools`, or UNCONFIRMED items.
 */

export const STORAGE_SHELL_PROMPT = "[admin@workstation ~]$";
export const TOOLBOX_SHELL_PROMPT = "sh-5.1$";
export const PLACEHOLDER_FSID = "<fsid>";

// ---------------------------------------------------------------------------
// Verbatim commands (facts §5, §6)
// ---------------------------------------------------------------------------

export const CMD_ENABLE_CEPH_TOOLS =
  `oc patch storagecluster ocs-storagecluster -n openshift-storage --type json --patch '[{ "op": "replace", "path": "/spec/enableCephTools", "value": true }]'`;

export const CMD_GET_TOOLS_POD =
  `TOOLS_POD=$(oc get pods -n openshift-storage -l app=rook-ceph-tools -o name)`;

export const CMD_RSH_TOOLS_POD = `oc rsh -n openshift-storage $TOOLS_POD`;

export const CMD_CEPH_STATUS = "ceph -s";
export const CMD_CEPH_HEALTH_DETAIL = "ceph health detail";
export const CMD_CEPH_OSD_TREE = "ceph osd tree";
export const CMD_CEPH_SET_NOOUT = "ceph osd set noout";
export const CMD_CEPH_UNSET_NOOUT = "ceph osd unset noout";
export const CMD_GET_STORAGECLUSTER = "oc get storagecluster -n openshift-storage";
export const CMD_GET_CEPHCLUSTER = "oc get cephcluster -n openshift-storage";
export const CMD_GET_OSD_PODS = "oc get -n openshift-storage pods -l app=rook-ceph-osd -o wide";
export const CMD_SCALE_DOWN_ROOK =
  "oc -n openshift-storage scale deployment rook-ceph-operator --replicas=0";
export const CMD_SCALE_DOWN_OCS =
  "oc -n openshift-storage scale deployment ocs-operator --replicas=0";
export const CMD_SCALE_UP_ROOK =
  "oc -n openshift-storage scale deployment rook-ceph-operator --replicas=1";
export const CMD_SCALE_UP_OCS =
  "oc -n openshift-storage scale deployment ocs-operator --replicas=1";
export const CMD_DELETE_REMOVAL_JOB = "oc delete -n openshift-storage job ocs-osd-removal-job";
export const CMD_PROJECT_STORAGE = "oc project openshift-storage";
export const CMD_GET_REMOVAL_POD =
  "oc get pod -l job-name=ocs-osd-removal-job -n openshift-storage";
export const CMD_LOGS_REMOVAL_JOB =
  "oc logs -l job-name=ocs-osd-removal-job -n openshift-storage --tail=-1 | egrep -i 'completed removal'";
export const CMD_GET_RELEASED_PV =
  "oc get pv -L kubernetes.io/hostname | grep localblock | grep Released";
export const CMD_DESCRIBE_LVS =
  "oc -n openshift-local-storage describe localvolumeset local-block";

export function formatScaleOsdCommand(osdId: number): string {
  return `oc scale -n openshift-storage deployment rook-ceph-osd-${osdId} --replicas=0`;
}

export function formatGetOsdPodByIdCommand(osdId: number): string {
  return `oc get -n openshift-storage pods -l ceph-osd-id=${osdId}`;
}

export function formatProcessRemovalCommand(osdIdsCsv: string, force = false): string {
  return `oc process -n openshift-storage ocs-osd-removal -p FAILED_OSD_IDS=${osdIdsCsv} FORCE_OSD_REMOVAL=${force ? "true" : "false"} |oc create -n openshift-storage -f -`;
}

export function formatDeletePvCommand(pvName: string): string {
  return `oc delete pv ${pvName}`;
}

export function formatSetGroupNooutCommand(bucketName: string): string {
  return `ceph osd set-group noout ${bucketName}`;
}

export function formatOdfDrainCommand(nodeName: string): string {
  return `oc adm drain ${nodeName} --force --delete-emptydir-data=true --ignore-daemonsets`;
}

// ---------------------------------------------------------------------------
// Duration & binary size formatting (facts §4 & §7)
// ---------------------------------------------------------------------------

/**
 * Ceph duration formatting (facts §4):
 * prints as `Ns` under 120 s, then `Nm`, `h`, `d`.
 */
export function formatCephDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 120) return `${s}s`;
  if (s < 7200) return `${Math.floor(s / 60)}m`;
  if (s < 172800) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Formats TiB using binary units (KiB, MiB, GiB, TiB) matching `ceph -s` (facts §7). */
export function formatBinaryTiB(tib: number): string {
  if (tib >= 1) {
    return `${tib < 10 ? tib.toFixed(1) : Math.round(tib)} TiB`;
  }
  const gib = tib * 1024;
  if (gib >= 1) {
    return `${gib < 10 ? gib.toFixed(1) : Math.round(gib)} GiB`;
  }
  const mib = gib * 1024;
  if (mib >= 1) {
    return `${Math.round(mib)} MiB`;
  }
  return `${Math.round(mib * 1024)} KiB`;
}

/** Formats bytes/s using binary units matching `ceph -s` `recovery:` line (facts §7). */
export function formatBinaryBytesPerSec(bytesPerSec: number): string {
  const mib = bytesPerSec / (1024 * 1024);
  if (mib >= 1) {
    return `${Math.round(mib)} MiB/s`;
  }
  const kib = bytesPerSec / 1024;
  if (kib >= 1) {
    return `${Math.round(kib)} KiB/s`;
  }
  return `${Math.round(bytesPerSec)} B/s`;
}

function formatObjectCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(2)}k`;
  return String(count);
}

// ---------------------------------------------------------------------------
// Cluster log lines (facts §2, §5, §6)
// ---------------------------------------------------------------------------

export function formatOsdFailedCrashLog(
  osdId: number,
  crushLocation: string,
  reporterOsdId: number,
): string {
  return `osd.${osdId} failed (${crushLocation}) (connection refused reported by osd.${reporterOsdId})`;
}

export function formatOsdFailedHeartbeatLog(
  osdId: number,
  crushLocation: string,
  elapsedSec: number,
  graceSec = 20,
): string {
  return `osd.${osdId} failed (${crushLocation}) (2 reporters from different host after ${elapsedSec.toFixed(1)} >= grace ${graceSec})`;
}

export function formatOsdMarkingOutLog(osdId: number, downSeconds: number): string {
  return `Marking osd.${osdId} out (has been down for ${Math.round(downSeconds)} seconds)`;
}

export function formatRookDrainDetectedLog(osdId: number, nodeName: string): string {
  return `osd "${osdId}" is down on node "${nodeName}" and a possible node drain is detected`;
}

export function formatRookBlockingPdbLog(
  pdbName: string,
  failureDomainType: string,
  failureDomainName: string,
): string {
  return `creating temporary blocking pdb "${pdbName}" with maxUnavailable=0 for "${failureDomainType}" failure domain "${failureDomainName}"`;
}

export const ROOK_RESTORING_PDB_LOG =
  "all PGs are active+clean. Restoring default OSD pdb settings";

export function formatRemovalJobTimestamp(simSeconds: number): string {
  const totalSec = Math.floor(Math.max(0, simSeconds));
  const hours = Math.floor(totalSec / 3600) % 24;
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `2026-12-08 ${String(9 + hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.104215 I | cephosd:`;
}

export function formatRemovalJobLogHealthy(simSeconds: number, osdId: number): string {
  return `${formatRemovalJobTimestamp(simSeconds)} osd.${osdId} is healthy. It cannot be removed unless it is 'down'`;
}

export function formatRemovalJobLogMarkingOut(simSeconds: number, osdId: number): string {
  return `${formatRemovalJobTimestamp(simSeconds)} marking osd.${osdId} out`;
}

export function formatRemovalJobLogNotOkToDestroy(simSeconds: number, osdId: number): string {
  return `${formatRemovalJobTimestamp(simSeconds)} osd.${osdId} is NOT ok to destroy, retrying in 15s until success`;
}

export function formatRemovalJobLogRemovingDeployment(simSeconds: number): string {
  return `${formatRemovalJobTimestamp(simSeconds)} removing the OSD deployment`;
}

export function formatRemovalJobLogRemovingPvc(simSeconds: number, pvcName: string): string {
  return `${formatRemovalJobTimestamp(simSeconds)} removing the OSD PVC "${pvcName}"`;
}

export function formatRemovalJobLogCompleted(simSeconds: number, osdId: number): string {
  return `${formatRemovalJobTimestamp(simSeconds)} completed removal of OSD ${osdId}`;
}

// ---------------------------------------------------------------------------
// Health checks computation (verbatim from facts §4, sorted by code)
// ---------------------------------------------------------------------------

export interface MonitorStatusInfo {
  name: string;
  nodeId: string;
  rank: number;
  inQuorum: boolean;
}

export interface HealthCheckBuildInput {
  engine: StorageEngine;
  monitors: readonly MonitorStatusInfo[];
  simSeconds: number;
  /** Optional slow op info (after osd_op_complaint_time = 30 s while PGs inactive or full). */
  slowOps?: { count: number; oldestSeconds: number; osdId: number };
}

export function buildHealthChecks(input: HealthCheckBuildInput): {
  health: "HEALTH_OK" | "HEALTH_WARN" | "HEALTH_ERR";
  checks: StorageHealthCheck[];
} {
  const { engine, monitors, simSeconds, slowOps } = input;
  const config = engine.getConfig();
  const osds = engine.getOsds();
  const pgs = engine.getPlacementGroups();
  const checks: StorageHealthCheck[] = [];

  // 1. MON_DOWN
  const downMons = monitors.filter((m) => !m.inQuorum);
  if (downMons.length > 0) {
    const upNames = monitors
      .filter((m) => m.inQuorum)
      .map((m) => m.name)
      .join(",");
    checks.push({
      code: "MON_DOWN",
      severity: "HEALTH_WARN",
      summary: `${downMons.length}/${monitors.length} mons down, quorum ${upNames}`,
      detail: downMons.map(
        (m) => `mon.${m.name} (rank ${m.rank}) addr <addrs> is down (out of quorum)`,
      ),
    });
  }

  // 2. OSD_DOWN (ONLY counts OSDs that are `in` -> clears once out! Always "osds").
  const downInOsds = osds.filter((o) => !o.up && o.in && o.status === "down");
  if (downInOsds.length > 0) {
    checks.push({
      code: "OSD_DOWN",
      severity: "HEALTH_WARN",
      summary: `${downInOsds.length} osds down`,
      detail: downInOsds.map(
        (o) => `osd.${o.id} (${formatCrushLocation(o, config.failureDomain)}) is down`,
      ),
    });
  }

  // 3. OSD_HOST_DOWN (hosts where ALL non-destroyed `in` OSDs on that host are down).
  const byHost = new Map<string, StorageOsdInternal[]>();
  for (const o of osds) {
    if (o.status === "destroyed") continue;
    let list = byHost.get(o.nodeId);
    if (!list) {
      list = [];
      byHost.set(o.nodeId, list);
    }
    list.push(o);
  }
  const downHosts: { host: string; rackId: string; downCount: number }[] = [];
  for (const [host, hostOsds] of byHost.entries()) {
    const inOsds = hostOsds.filter((o) => o.in);
    if (inOsds.length > 0 && inOsds.every((o) => !o.up)) {
      downHosts.push({ host, rackId: hostOsds[0]!.rackId, downCount: inOsds.length });
    }
  }
  if (downHosts.length > 0) {
    const totalHostDownOsds = downHosts.reduce((sum, h) => sum + h.downCount, 0);
    const hostWord = downHosts.length === 1 ? "host" : "hosts";
    checks.push({
      code: "OSD_HOST_DOWN",
      severity: "HEALTH_WARN",
      summary: `${downHosts.length} ${hostWord} (${totalHostDownOsds} osds) down`,
      detail: downHosts.map((h) => {
        const parentLoc =
          config.failureDomain === "host"
            ? "root=default"
            : `root=default,rack=${h.rackId}`;
        return `host ${h.host} (${parentLoc}) (${h.downCount} osds) is down`;
      }),
    });
  }

  // 4. OSD_RACK_DOWN (only when failureDomain is rack and an entire rack's `in` OSDs are down).
  if (config.failureDomain === "rack") {
    const byRack = new Map<string, StorageOsdInternal[]>();
    for (const o of osds) {
      if (o.status === "destroyed") continue;
      let list = byRack.get(o.rackId);
      if (!list) {
        list = [];
        byRack.set(o.rackId, list);
      }
      list.push(o);
    }
    const downRacks: { rack: string; downCount: number }[] = [];
    for (const [rack, rackOsds] of byRack.entries()) {
      const inOsds = rackOsds.filter((o) => o.in);
      if (inOsds.length > 0 && inOsds.every((o) => !o.up)) {
        downRacks.push({ rack, downCount: inOsds.length });
      }
    }
    if (downRacks.length > 0) {
      const totalRackDownOsds = downRacks.reduce((sum, r) => sum + r.downCount, 0);
      const rackWord = downRacks.length === 1 ? "rack" : "racks";
      checks.push({
        code: "OSD_RACK_DOWN",
        severity: "HEALTH_WARN",
        summary: `${downRacks.length} ${rackWord} (${totalRackDownOsds} osds) down`,
        detail: downRacks.map(
          (r) => `rack ${r.rack} (root=default) (${r.downCount} osds) is down`,
        ),
      });
    }
  }

  // 5. Full / backfillfull / nearfull OSD & pool checks (ODF ratios: 0.75 / 0.80 / 0.85).
  const fullOsds = osds.filter(
    (o) => o.up && o.in && o.usedFraction >= config.ratios.full - 1e-6,
  );
  const backfillFullOsds = osds.filter(
    (o) =>
      o.up &&
      o.in &&
      o.usedFraction >= config.ratios.backfillfull - 1e-6 &&
      o.usedFraction < config.ratios.full - 1e-6,
  );
  const nearFullOsds = osds.filter(
    (o) =>
      o.up &&
      o.in &&
      o.usedFraction >= config.ratios.nearfull - 1e-6 &&
      o.usedFraction < config.ratios.backfillfull - 1e-6,
  );

  if (fullOsds.length > 0) {
    checks.push({
      code: "OSD_FULL",
      severity: "HEALTH_ERR",
      summary: `${fullOsds.length} full osd(s)`,
      detail: fullOsds.map((o) => `osd.${o.id} is full`),
    });
    checks.push({
      code: "POOL_FULL",
      severity: "HEALTH_WARN",
      summary: `${STORAGE_POOLS.length} pool(s) full`,
      detail: [
        `pool '${STORAGE_POOLS[0]!.name}' is full (no space)`,
      ],
    });
  }
  if (backfillFullOsds.length > 0) {
    checks.push({
      code: "OSD_BACKFILLFULL",
      severity: "HEALTH_WARN",
      summary: `${backfillFullOsds.length} backfillfull osd(s)`,
      detail: backfillFullOsds.map((o) => `osd.${o.id} is backfill full`),
    });
    if (fullOsds.length === 0) {
      checks.push({
        code: "POOL_BACKFILLFULL",
        severity: "HEALTH_WARN",
        summary: `${STORAGE_POOLS.length} pool(s) backfillfull`,
      });
    }
  }
  if (nearFullOsds.length > 0) {
    checks.push({
      code: "OSD_NEARFULL",
      severity: "HEALTH_WARN",
      summary: `${nearFullOsds.length} nearfull osd(s)`,
      detail: nearFullOsds.map((o) => `osd.${o.id} is near full`),
    });
    if (fullOsds.length === 0 && backfillFullOsds.length === 0) {
      checks.push({
        code: "POOL_NEARFULL",
        severity: "HEALTH_WARN",
        summary: `${STORAGE_POOLS.length} pool(s) nearfull`,
        detail: [`pool '${STORAGE_POOLS[0]!.name}' is nearfull`],
      });
    }
  }

  // 6. OSDMAP_FLAGS (cluster-wide flags such as noout).
  const clusterFlags = engine.getClusterFlags();
  if (clusterFlags.length > 0) {
    checks.push({
      code: "OSDMAP_FLAGS",
      severity: "HEALTH_WARN",
      summary: `${clusterFlags.join(",")} flag(s) set`,
    });
  }

  // 7. OSD_FLAGS (CRUSH bucket flags such as Rook's `rack rack-a has flags noout`).
  const bucketFlags = engine.getBucketFlags();
  if (bucketFlags.length > 0) {
    checks.push({
      code: "OSD_FLAGS",
      severity: "HEALTH_WARN",
      summary: `${bucketFlags.length} OSDs or CRUSH {nodes, device-classes} have {NOUP,NODOWN,NOIN,NOOUT} flags set`,
      detail: bucketFlags.map(
        (bf) => `rack ${bf.bucket} has flags ${bf.flags.join(",")}`,
      ),
    });
  }

  // 8. PG_AVAILABILITY (only after 60 s stuck inactive — facts §4).
  const stuckInactivePgs = pgs.filter(
    (pg) =>
      pg.inactiveSince !== undefined &&
      simSeconds - pg.inactiveSince >= 60 - 1e-6,
  );
  if (stuckInactivePgs.length > 0) {
    const pgWord = stuckInactivePgs.length === 1 ? "pg" : "pgs";
    checks.push({
      code: "PG_AVAILABILITY",
      severity: "HEALTH_WARN",
      summary: `Reduced data availability: ${stuckInactivePgs.length} ${pgWord} inactive`,
      detail: stuckInactivePgs.slice(0, 5).map((pg) => {
        const dur = formatCephDuration(simSeconds - (pg.inactiveSince ?? simSeconds));
        return `pg ${pg.id} is stuck inactive for ${dur}, current state ${pg.stateString}, last acting [${pg.lastActing.join(",")}]`;
      }),
    });
  }

  // 9. PG_DEGRADED (facts §4: "pg" when 1; "undersized" part only after 60 s).
  const degradedInfo = engine.getDegradedObjects();
  const degradedPgs = pgs.filter((pg) => pg.stateFlags.includes("degraded"));
  const stuckUndersizedPgs = pgs.filter(
    (pg) =>
      pg.undersizedSince !== undefined &&
      simSeconds - pg.undersizedSince >= 60 - 1e-6,
  );
  if (degradedInfo && degradedPgs.length > 0) {
    const pct = degradedInfo.total > 0 ? (degradedInfo.degraded / degradedInfo.total) * 100 : 0;
    const degWord = degradedPgs.length === 1 ? "pg" : "pgs";
    const parts = [
      `${degradedInfo.degraded}/${degradedInfo.total} objects degraded (${pct.toFixed(3)}%)`,
      `${degradedPgs.length} ${degWord} degraded`,
    ];
    if (stuckUndersizedPgs.length > 0) {
      const underWord = stuckUndersizedPgs.length === 1 ? "pg" : "pgs";
      parts.push(`${stuckUndersizedPgs.length} ${underWord} undersized`);
    }
    const samplePgs: readonly PlacementGroup[] =
      stuckUndersizedPgs.length > 0 ? stuckUndersizedPgs.slice(0, 4) : degradedPgs.slice(0, 4);
    checks.push({
      code: "PG_DEGRADED",
      severity: "HEALTH_WARN",
      summary: `Degraded data redundancy: ${parts.join(", ")}`,
      detail: samplePgs.map((pg) => {
        if (pg.undersizedSince !== undefined && simSeconds - pg.undersizedSince >= 60 - 1e-6) {
          const dur = formatCephDuration(simSeconds - pg.undersizedSince);
          return `pg ${pg.id} is stuck undersized for ${dur}, current state ${pg.stateString}, last acting [${pg.lastActing.join(",")}]`;
        }
        return `pg ${pg.id} is ${pg.stateString}, acting [${pg.acting.join(",")}]`;
      }),
    });
  }

  // 10. SLOW_OPS (after 30 s — facts §2 & §4).
  if (slowOps && slowOps.count > 0 && slowOps.oldestSeconds >= 30) {
    checks.push({
      code: "SLOW_OPS",
      severity: "HEALTH_WARN",
      summary: `${slowOps.count} slow ops, oldest one blocked for ${Math.round(slowOps.oldestSeconds)} sec, osd.${slowOps.osdId} has slow ops`,
    });
  }

  // Sort strictly by code (facts §4: "checks are sorted by code").
  // Ceph keeps checks in a std::map, so they're in byte order: "OSDMAP_FLAGS" sorts before "OSD_DOWN".
  checks.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  let health: "HEALTH_OK" | "HEALTH_WARN" | "HEALTH_ERR" = "HEALTH_OK";
  if (checks.some((c) => c.severity === "HEALTH_ERR")) {
    health = "HEALTH_ERR";
  } else if (checks.length > 0) {
    health = "HEALTH_WARN";
  }

  return { health, checks };
}

// ---------------------------------------------------------------------------
// `ceph health`, `ceph health detail`, `ceph -s`, `ceph osd tree` (facts §4, §7)
// ---------------------------------------------------------------------------

export function formatCephHealthLine(
  health: StorageClusterState["health"],
  checks: readonly StorageHealthCheck[],
): string {
  if (checks.length === 0) return health;
  return `${health} ${checks.map((c) => c.summary).join("; ")}`;
}

export function formatCephHealthDetail(
  health: StorageClusterState["health"],
  checks: readonly StorageHealthCheck[],
): string[] {
  const lines: string[] = [formatCephHealthLine(health, checks)];
  for (const check of checks) {
    const tag = check.severity === "HEALTH_ERR" ? "ERR" : "WRN";
    lines.push(`[${tag}] ${check.code}: ${check.summary}`);
    if (check.detail) {
      for (const d of check.detail) {
        lines.push(`    ${d}`);
      }
    }
  }
  return lines;
}

export function formatCephStatusOutput(params: {
  engine: StorageEngine;
  health: StorageClusterState["health"];
  checks: readonly StorageHealthCheck[];
  monitors: readonly MonitorStatusInfo[];
  simSeconds: number;
  recoveryBytesPerSec: number;
  recoveryObjectsPerSec: number;
}): string[] {
  const { engine, health, checks, monitors, simSeconds, recoveryBytesPerSec, recoveryObjectsPerSec } =
    params;
  const osds = engine.getOsds().filter((o) => o.status !== "destroyed");
  const upOsds = osds.filter((o) => o.up).length;
  const inOsds = osds.filter((o) => o.in).length;
  const remappedPgs = engine.getRemappedPgCount();
  const flags = engine.getClusterFlags();

  const latestUpChange = osds.reduce((max, o) => Math.max(max, o.lastUpChangeAt), 0);
  const latestInChange = osds.reduce((max, o) => Math.max(max, o.lastInChangeAt), 0);
  const upSince = latestUpChange > 0 ? formatCephDuration(simSeconds - latestUpChange) : "3d";
  const inSince = latestInChange > 0 ? formatCephDuration(simSeconds - latestInChange) : "3d";

  const upMons = monitors.filter((m) => m.inQuorum);
  const quorumNames = upMons.map((m) => m.name).join(",");
  const leader = upMons[0]?.name ?? "a";

  const pgs = engine.getPlacementGroups();
  const totalLogicalObjects = pgs.reduce((sum, pg) => sum + pg.objects, 0);
  const totalLogicalTiB = pgs.reduce((sum, pg) => sum + pg.sizeTiB, 0);
  const usage = engine.getClusterUsage();
  const availTiB = Math.max(0, usage.totalTiB - usage.usedTiB);

  const inactiveCount = engine.getInactivePgCount();
  const degraded = engine.getDegradedObjects();
  const pgStates = engine.getPgStateCounts();

  const lines: string[] = [
    "  cluster:",
    `    id:     ${PLACEHOLDER_FSID}`,
    `    health: ${health}`,
  ];
  for (const c of checks) {
    lines.push(`            ${c.summary}`);
  }
  lines.push(" ");
  lines.push("  services:");
  lines.push(
    `    mon: ${monitors.length} daemons, quorum ${quorumNames} (age 3d) [leader: ${leader}]`,
  );
  lines.push("    mgr: a(active, since 3d), standbys: b");
  lines.push(
    `    osd: ${osds.length} osds: ${upOsds} up (since ${upSince}), ${inOsds} in (since ${inSince})${remappedPgs > 0 ? `; ${remappedPgs} remapped pgs` : ""}`,
  );
  if (flags.length > 0) {
    lines.push(`         flags ${flags.join(",")}`);
  }
  lines.push(" ");
  lines.push("  data:");
  lines.push(`    pools:   ${STORAGE_POOLS.length} pools, ${pgs.length} pgs`);
  lines.push(
    `    objects: ${formatObjectCount(totalLogicalObjects)} objects, ${formatBinaryTiB(totalLogicalTiB)}`,
  );
  lines.push(
    `    usage:   ${formatBinaryTiB(usage.usedTiB)} used, ${formatBinaryTiB(availTiB)} / ${formatBinaryTiB(usage.totalTiB)} avail`,
  );

  // Build `pgs:` block (13-space continuation indent per facts §7).
  const pgLines: string[] = [];
  if (inactiveCount > 0 && pgs.length > 0) {
    const pct = (inactiveCount / pgs.length) * 100;
    pgLines.push(`${pct.toFixed(3)}% pgs not active`);
  }
  if (degraded && degraded.degraded > 0) {
    const pct = degraded.total > 0 ? (degraded.degraded / degraded.total) * 100 : 0;
    pgLines.push(`${degraded.degraded}/${degraded.total} objects degraded (${pct.toFixed(3)}%)`);
  }
  for (const st of pgStates) {
    pgLines.push(`${st.count} ${st.state}`);
  }
  if (pgLines.length > 0) {
    lines.push(`    pgs:     ${pgLines[0]}`);
    for (let i = 1; i < pgLines.length; i++) {
      lines.push(`             ${pgLines[i]}`);
    }
  }

  const ioBlocked = engine.isAnyOsdFull();
  if (!ioBlocked || recoveryBytesPerSec > 0) {
    lines.push(" ");
    lines.push("  io:");
    if (!ioBlocked) {
      lines.push("    client:   1.2 KiB/s rd, 85 KiB/s wr, 1 op/s rd, 12 op/s wr");
    }
    if (recoveryBytesPerSec > 0) {
      lines.push(
        `    recovery: ${formatBinaryBytesPerSec(recoveryBytesPerSec)}, ${recoveryObjectsPerSec} objects/s`,
      );
    }
  }

  return lines;
}

/**
 * Verbatim `ceph osd tree` layout (facts §7):
 * Columns: ID CLASS WEIGHT TYPE NAME STATUS REWEIGHT PRI-AFF
 * 4-space indent per level; weights `%.5f`; REWEIGHT `1.00000` while in, `0` once out.
 * When `failureDomain === "host"`, racks are omitted from the CRUSH hierarchy.
 */
export function formatCephOsdTree(
  osds: readonly Readonly<StorageOsdInternal>[],
  failureDomain: StorageFailureDomain,
): string[] {
  const lines: string[] = [
    "ID  CLASS  WEIGHT    TYPE NAME          STATUS     REWEIGHT  PRI-AFF",
  ];

  const totalWeight = osds.reduce((sum, o) => sum + (o.status === "destroyed" ? 0 : o.weight), 0);
  lines.push(`-1         ${totalWeight.toFixed(5).padStart(8)}  root default`);

  const byRack = new Map<string, Map<string, Readonly<StorageOsdInternal>[]>>();
  const byHost = new Map<string, Readonly<StorageOsdInternal>[]>();
  for (const o of osds) {
    let rackMap = byRack.get(o.rackId);
    if (!rackMap) {
      rackMap = new Map();
      byRack.set(o.rackId, rackMap);
    }
    let hostList = rackMap.get(o.nodeId);
    if (!hostList) {
      hostList = [];
      rackMap.set(o.nodeId, hostList);
    }
    hostList.push(o);

    let flatHostList = byHost.get(o.nodeId);
    if (!flatHostList) {
      flatHostList = [];
      byHost.set(o.nodeId, flatHostList);
    }
    flatHostList.push(o);
  }

  let bucketId = -2;
  if (failureDomain === "host") {
    const hosts = Array.from(byHost.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [host, hostOsds] of hosts) {
      const hostWeight = hostOsds.reduce(
        (sum, o) => sum + (o.status === "destroyed" ? 0 : o.weight),
        0,
      );
      lines.push(
        `${String(bucketId--).padStart(2)}         ${hostWeight.toFixed(5).padStart(8)}      host ${host}`,
      );
      for (const o of hostOsds) {
        const reweight = o.in ? "1.00000" : "0";
        const priAff = o.status === "destroyed" ? "0" : "1.00000";
        lines.push(
          `${String(o.id).padStart(2)}    ${o.deviceClass.padEnd(4)} ${o.weight.toFixed(5).padStart(8)}          ${`osd.${o.id}`.padEnd(10)} ${o.status.padEnd(9)} ${reweight.padStart(8)}  ${priAff.padStart(7)}`,
        );
      }
    }
  } else {
    const racks = Array.from(byRack.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [rack, hostMap] of racks) {
      const rackOsds = Array.from(hostMap.values()).flat();
      const rackWeight = rackOsds.reduce(
        (sum, o) => sum + (o.status === "destroyed" ? 0 : o.weight),
        0,
      );
      lines.push(
        `${String(bucketId--).padStart(2)}         ${rackWeight.toFixed(5).padStart(8)}      rack ${rack}`,
      );
      const hosts = Array.from(hostMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      for (const [host, hostOsds] of hosts) {
        const hostWeight = hostOsds.reduce(
          (sum, o) => sum + (o.status === "destroyed" ? 0 : o.weight),
          0,
        );
        lines.push(
          `${String(bucketId--).padStart(2)}         ${hostWeight.toFixed(5).padStart(8)}          host ${host}`,
        );
        for (const o of hostOsds) {
          const reweight = o.in ? "1.00000" : "0";
          const priAff = o.status === "destroyed" ? "0" : "1.00000";
          lines.push(
            `${String(o.id).padStart(2)}    ${o.deviceClass.padEnd(4)} ${o.weight.toFixed(5).padStart(8)}              ${`osd.${o.id}`.padEnd(8)} ${o.status.padEnd(9)} ${reweight.padStart(8)}  ${priAff.padStart(7)}`,
          );
        }
      }
    }
  }

  return lines;
}

// ---------------------------------------------------------------------------
// `oc get storagecluster`, `oc get cephcluster`, `oc get pods` (facts §6 & §7)
// ---------------------------------------------------------------------------

export function formatOcGetStorageCluster(): string[] {
  return [
    "NAME                 AGE   PHASE   EXTERNAL   CREATED AT             VERSION",
    `ocs-storagecluster   3d    Ready              2026-12-05T09:00:00Z   ${STORAGE_LESSON_VERSIONS.odfStorageClusterVersion}`,
  ];
}

export function formatOcGetCephCluster(health: StorageClusterState["health"]): string[] {
  return [
    "NAME                             DATADIRHOSTPATH   MONCOUNT   AGE   PHASE   MESSAGE                        HEALTH        EXTERNAL   FSID",
    `ocs-storagecluster-cephcluster   /var/lib/rook     3          3d    Ready   Cluster created successfully   ${health.padEnd(11)}              ${PLACEHOLDER_FSID}`,
  ];
}

export function formatOcGetStorageClusterFailureDomain(
  failureDomain: StorageFailureDomain,
  flexibleScaling: boolean,
): string[] {
  return [
    "spec:",
    ...(flexibleScaling ? ["  flexibleScaling: true"] : []),
    "status:",
    `  failureDomain: ${failureDomain}`,
    "  phase: Ready",
  ];
}

export function formatOcGetOsdPodsWide(
  osds: readonly Readonly<StorageOsdInternal>[],
  scaledDownOsdIds: ReadonlySet<number>,
): string[] {
  const lines: string[] = [
    "# rook-ceph-osd pods (exact -o wide columns elided; showing status and node)",
  ];
  for (const o of osds) {
    if (o.status === "destroyed" || scaledDownOsdIds.has(o.id)) continue;
    const status = o.up ? "Running" : "CrashLoopBackOff";
    lines.push(`# rook-ceph-osd-${o.id}  STATUS=${status}  NODE=${o.nodeId}`);
  }
  return lines;
}

export function formatOcGetReleasedPv(pvName: string, nodeName: string): string[] {
  return [
    `# PV ${pvName} on ${nodeName} is Released (storageClass: localblock)`,
  ];
}

export function formatDescribeLvsEvents(nodeName: string, devicePath: string): string[] {
  return [
    `# LocalVolumeSet events on ${nodeName} (${devicePath}): Discovered -> FoundMatch (new PV created)`,
  ];
}

// ---------------------------------------------------------------------------
// Verbatim Prometheus alert messages (facts §8)
// ---------------------------------------------------------------------------

export function formatCephOsdDownAlert(): string {
  return "An OSD has been marked down — Ceph OSD(s) is/are down, please check the ceph-osd daemons and take corrective measures. Please see runbook URL for more details";
}

export function formatCephOsdDiskNotRespondingAlert(device: string, host: string): string {
  return `Disk not responding — Disk device ${device} not responding, on host ${host}.`;
}

export function formatCephOsdDiskUnavailableAlert(device: string, host: string): string {
  return `Disk not accessible — Disk device ${device} not accessible on host ${host}.`;
}

export function formatCephClusterWarningAlert(): string {
  return "Storage cluster is in degraded state — Storage cluster is in warning state for more than 15m.";
}

export function formatCephClusterErrorAlert(): string {
  return "Storage cluster is in error state — Storage cluster is in error state for more than 10m.";
}

export function formatCephOsdNearFullAlert(
  osdId: number,
  deviceClass: string,
  hostname: string,
): string {
  return `Back-end storage device is nearing full. — Utilization of storage device osd.${osdId} of device_class type ${deviceClass} has crossed 75% on host ${hostname}. Immediately free up some space or add capacity of type ${deviceClass}.`;
}

export function formatCephOsdCriticallyFullAlert(
  osdId: number,
  deviceClass: string,
  hostname: string,
): string {
  return `Back-end storage device is critically full. — Utilization of storage device osd.${osdId} of device_class type ${deviceClass} has crossed 80% on host ${hostname}. Immediately free up some space or add capacity of type ${deviceClass}.`;
}

export function formatCephClusterReadOnlyAlert(): string {
  return "# alert text not quoted in facts (85% full threshold reached; writes blocked)";
}

export function formatCephDataRecoveryTakingTooLongAlert(): string {
  return "Data recovery is slow — Data recovery has been active for too long. Contact Support.";
}

export function formatCephMonQuorumAtRiskAlert(): string {
  return "Storage quorum at risk — Storage cluster quorum is low. Contact Support.";
}

export function formatCephNodeDownAlert(nodeName: string): string {
  return `Storage node ${nodeName} went down — Storage node ${nodeName} went down. Please check the node immediately.`;
}
