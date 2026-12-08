import type { ClusterSpec, Id, MachineSpec, WorkloadSpec } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";
import {
  CLOUDFOUNDRY_GROUP_CONFIGS,
  CLOUDFOUNDRY_UPGRADE_CLUSTER,
  createVmOnHost,
  type BoshGroupDeployConfig,
} from "../cloudfoundry-upgrade/cluster";

/**
 * Editable configuration and defaults for Lesson 9:
 * "When a Diego cell dies — Cloud Foundry self-healing on vSphere".
 *
 * All platform behaviors, timers, thresholds, and verbatim outputs come strictly from
 * docs/cloudfoundry-selfheal-facts.md and docs/cloudfoundry-upgrade-facts.md.
 *
 * Layout reuses Lesson 2's Ops Manager 11.0 / EAR 11.0 foundation on 9 vSphere hosts
 * across 3 AZs (Rack A = z1, Rack B = z2, Rack C = z3) plus Lesson 7's rack network gear.
 */
export const CF_SELFHEAL_LESSON_CONFIG = {
  opsManagerVersion: "11.0.4",
  boshDirectorVersion: "283.1.22",
  vsphereCpiVersion: "1.1.5",
  earVersion: "11.0.5",
  fromStemcell: "Jammy 1.9060",
  toStemcell: "Jammy 1.9073",
  deploymentName: "cf-<uuid>",
  orgName: "demo",
  spaceName: "prod",
  cfUser: "admin",
  /**
   * Container proxy memory overhead per Diego app instance (32 MiB = 0.03125 GiB) [derived].
   * Each instance consumes `memoryPerReplicaGiB + CONTAINER_PROXY_MEMORY_GIB` on its cell.
   */
  containerProxyMemoryGiB: 32 / 1024,
  /**
   * Normal cell memory in GiB (9 x 5.0 = 45.0 GiB total vs 27.6875 GiB used => ~38.5% free,
   * right above the 35% three-AZ scaling guidance so losing 1 cell or 1 entire AZ fits).
   */
  defaultCellMemoryGiB: 5.0,
  /**
   * Tight cell memory in GiB for Scenarios 3 & 8 (9 x 3.35 = 30.15 GiB total vs 27.6875 GiB
   * used => ~8.2% free, so replacements cannot find a single cell with >= 1.03 GiB free).
   */
  tightCellMemoryGiB: 3.35,
  /** Scaling indicator from EAR KPI guidance: keep >= 35% average free memory across 3 AZs. */
  recommendedFreeFraction: 0.35,
} as const;

/**
 * Verified protocol timers (from docs/cloudfoundry-selfheal-facts.md) plus clearly labeled
 * lesson settings (facts §7).
 */
export const CF_SELFHEAL_TIMINGS = {
  // Diego [DR, derived]
  locketLockTtlSeconds: 15,
  locketRefreshIntervalSeconds: 5,
  bbsConvergenceIntervalSeconds: 30,
  staleUnclaimedAgeSeconds: 30,
  // Gorouter [RR, derived]
  gorouterMaxAttempts: 3, // 1 try + 2 retries
  gorouterDialTimeoutSeconds: 5,
  // App crash restart backoff [bbs restart_calculator.go, derived]
  crashImmediateRestarts: 2,
  crashInitialBackoffSeconds: 30,
  crashMaxBackoffSeconds: 960, // 16 min
  crashMaxRestarts: 200,
  crashResetUptimeSeconds: 300, // 5 min
  // BOSH Health Monitor & Resurrector [BOSH, AGENT, BDOCS]
  agentHeartbeatIntervalSeconds: 30,
  hmAgentTimeoutSeconds: 60,
  hmAnalyzeIntervalSeconds: 60,
  hmAgentTimeoutWithHaRecommendedSeconds: 180,
  meltdownMinUnhealthyCount: 5,
  meltdownMinUnhealthyPercent: 20,
  meltdownWindowSeconds: 600,
  scanCheckDurationSeconds: 10,
  // Lesson settings (facts §7 — examples, not Broadcom figures)
  appStartSeconds: 25, // 20–40 s
  vmRecreateSeconds: 270, // 4–6 min (4.5 min)
  esxiHostRepairSeconds: 1800, // ~30 min
  azPowerRestoreSeconds: 1500, // ~25 min
  vsphereHaRestartSeconds: 35, // HA restarts VMs on sibling hosts before HM 60–120 s timeout
  deployPingTimeoutSeconds: 600, // Lesson 2 deploy-time agent timeout
  earAzRebalanceThresholdPercent: 10,
  earAzRebalanceCooldownSeconds: 300,
  earAzRebalanceMaxConcurrent: 20,
} as const;

export type CfSelfHealTimingConfig = {
  -readonly [K in keyof typeof CF_SELFHEAL_TIMINGS]: number;
};

/** Instance groups reused directly from Lesson 2's foundation. */
export const CF_SELFHEAL_GROUP_CONFIGS: readonly BoshGroupDeployConfig[] = CLOUDFOUNDRY_GROUP_CONFIGS;

/**
 * Apps in org `demo` / space `prod` (22 instances, 27.0 GiB app memory + 22 * 32 MiB proxy
 * = 27.6875 GiB total). Includes single-instance `admin-portal` pinned to `diego_cell/4`.
 */
export const CF_SELFHEAL_WORKLOADS: readonly WorkloadSpec[] = [
  {
    id: "web-store",
    name: "web-store",
    kind: "app",
    replicas: 6,
    cpuPerReplica: 1.0,
    memoryPerReplicaGiB: 1.0,
    colorIndex: 0,
    sloTarget: 0.995,
  },
  {
    id: "payments",
    name: "payments",
    kind: "app",
    replicas: 3,
    cpuPerReplica: 2.0,
    memoryPerReplicaGiB: 2.0,
    colorIndex: 1,
    sloTarget: 0.995,
  },
  {
    id: "catalog",
    name: "catalog",
    kind: "app",
    replicas: 4,
    cpuPerReplica: 1.0,
    memoryPerReplicaGiB: 1.0,
    colorIndex: 2,
    sloTarget: 0.99,
  },
  {
    id: "orders",
    name: "orders",
    kind: "app",
    replicas: 3,
    cpuPerReplica: 1.5,
    memoryPerReplicaGiB: 1.5,
    colorIndex: 3,
    sloTarget: 0.99,
  },
  {
    id: "reports",
    name: "reports",
    kind: "app",
    replicas: 2,
    cpuPerReplica: 2.0,
    memoryPerReplicaGiB: 2.0,
    colorIndex: 4,
    sloTarget: 0.98,
  },
  {
    id: "notifications",
    name: "notifications",
    kind: "app",
    replicas: 3,
    cpuPerReplica: 0.5,
    memoryPerReplicaGiB: 0.5,
    colorIndex: 5,
    sloTarget: 0.99,
  },
  {
    id: "admin-portal",
    name: "admin-portal",
    kind: "app",
    replicas: 1,
    cpuPerReplica: 1.0,
    memoryPerReplicaGiB: 1.0,
    colorIndex: 6,
    sloTarget: 0.99,
  },
];

/**
 * Deterministic initial placement tables so every scenario starts balanced across all 3 AZs
 * with `admin-portal` on `diego_cell-4` (`esxi-b2`, `z2`):
 *
 * - Normal mode (5.0 GiB/cell, ~38.5% free): `c2`/`c8` start at 2.5625 GiB so even losing
 *   all 3 cells in `z2` (Scenario 5) leaves room for every displaced instance including 2 GiB
 *   `payments`.
 * - Tight mode (3.35 GiB/cell, ~8.2% free): every cell starts at 3.0625–3.09375 GiB (~0.26–0.29
 *   GiB free each), so summed free memory across the 8 surviving cells (~2.2 GiB) is larger
 *   than 1.03 GiB, yet NO single cell can host a 1 GiB replacement.
 */
export interface InitialInstancePlacement {
  workloadId: Id;
  index: number;
  cellId: Id;
}

export const NORMAL_INITIAL_PLACEMENTS: readonly InitialInstancePlacement[] = [
  // payments (3 x 2G): 1 per AZ
  { workloadId: "payments", index: 0, cellId: "diego_cell-0" },
  { workloadId: "payments", index: 1, cellId: "diego_cell-3" },
  { workloadId: "payments", index: 2, cellId: "diego_cell-6" },
  // reports (2 x 2G): z1 and z3
  { workloadId: "reports", index: 0, cellId: "diego_cell-1" },
  { workloadId: "reports", index: 1, cellId: "diego_cell-7" },
  // orders (3 x 1.5G): 1 per AZ
  { workloadId: "orders", index: 0, cellId: "diego_cell-2" },
  { workloadId: "orders", index: 1, cellId: "diego_cell-4" },
  { workloadId: "orders", index: 2, cellId: "diego_cell-8" },
  // web-store (6 x 1G): 2 per AZ
  { workloadId: "web-store", index: 0, cellId: "diego_cell-0" },
  { workloadId: "web-store", index: 1, cellId: "diego_cell-2" },
  { workloadId: "web-store", index: 2, cellId: "diego_cell-3" },
  { workloadId: "web-store", index: 3, cellId: "diego_cell-5" },
  { workloadId: "web-store", index: 4, cellId: "diego_cell-6" },
  { workloadId: "web-store", index: 5, cellId: "diego_cell-8" },
  // catalog (4 x 1G): z1, z2(x2), z3
  { workloadId: "catalog", index: 0, cellId: "diego_cell-1" },
  { workloadId: "catalog", index: 1, cellId: "diego_cell-4" },
  { workloadId: "catalog", index: 2, cellId: "diego_cell-5" },
  { workloadId: "catalog", index: 3, cellId: "diego_cell-7" },
  // admin-portal (1 x 1G): pinned to diego_cell-4 (esxi-b2, z2)
  { workloadId: "admin-portal", index: 0, cellId: "diego_cell-4" },
  // notifications (3 x 512M): 1 per AZ
  { workloadId: "notifications", index: 0, cellId: "diego_cell-0" },
  { workloadId: "notifications", index: 1, cellId: "diego_cell-5" },
  { workloadId: "notifications", index: 2, cellId: "diego_cell-6" },
];

export const TIGHT_INITIAL_PLACEMENTS: readonly InitialInstancePlacement[] = [
  // payments (3 x 2G): 1 per AZ
  { workloadId: "payments", index: 0, cellId: "diego_cell-0" },
  { workloadId: "payments", index: 1, cellId: "diego_cell-3" },
  { workloadId: "payments", index: 2, cellId: "diego_cell-6" },
  // reports (2 x 2G): z1 and z3
  { workloadId: "reports", index: 0, cellId: "diego_cell-1" },
  { workloadId: "reports", index: 1, cellId: "diego_cell-7" },
  // orders (3 x 1.5G): 1 per AZ
  { workloadId: "orders", index: 0, cellId: "diego_cell-2" },
  { workloadId: "orders", index: 1, cellId: "diego_cell-5" },
  { workloadId: "orders", index: 2, cellId: "diego_cell-8" },
  // web-store (6 x 1G): 2 per AZ
  { workloadId: "web-store", index: 0, cellId: "diego_cell-0" },
  { workloadId: "web-store", index: 1, cellId: "diego_cell-2" },
  { workloadId: "web-store", index: 2, cellId: "diego_cell-3" },
  { workloadId: "web-store", index: 3, cellId: "diego_cell-4" },
  { workloadId: "web-store", index: 4, cellId: "diego_cell-6" },
  { workloadId: "web-store", index: 5, cellId: "diego_cell-8" },
  // catalog (4 x 1G): z1, z2(x2), z3
  { workloadId: "catalog", index: 0, cellId: "diego_cell-1" },
  { workloadId: "catalog", index: 1, cellId: "diego_cell-4" },
  { workloadId: "catalog", index: 2, cellId: "diego_cell-5" },
  { workloadId: "catalog", index: 3, cellId: "diego_cell-7" },
  // admin-portal (1 x 1G): pinned to diego_cell-4 (esxi-b2, z2)
  { workloadId: "admin-portal", index: 0, cellId: "diego_cell-4" },
  // notifications (3 x 512M): 1 per AZ
  { workloadId: "notifications", index: 0, cellId: "diego_cell-2" },
  { workloadId: "notifications", index: 1, cellId: "diego_cell-5" },
  { workloadId: "notifications", index: 2, cellId: "diego_cell-8" },
];

function buildSelfHealMachines(cellMemoryGiB: number): MachineSpec[] {
  return CLOUDFOUNDRY_UPGRADE_CLUSTER.machines.map((m) => {
    if (m.groupId === "diego_cell") {
      return {
        ...m,
        capacityCpu: cellMemoryGiB,
        capacityMemoryGiB: cellMemoryGiB,
      };
    }
    return { ...m };
  });
}

/**
 * Reuses Lesson 2's 3 compute racks (A/B/C = z1/z2/z3), 9 vSphere hosts, and 43 BOSH VMs,
 * wired with Lesson 7's rack network topology (`withRackNetwork`).
 */
export const CLOUDFOUNDRY_CELL_FAILURE_CLUSTER: ClusterSpec = withRackNetwork({
  fromVersion: CF_SELFHEAL_LESSON_CONFIG.earVersion,
  toVersion: CF_SELFHEAL_LESSON_CONFIG.earVersion,
  racks: CLOUDFOUNDRY_UPGRADE_CLUSTER.racks
    .filter((r) => r.kind !== "network")
    .map((r) => ({ ...r })),
  hosts: CLOUDFOUNDRY_UPGRADE_CLUSTER.hosts?.map((h) => ({ ...h })),
  machines: buildSelfHealMachines(CF_SELFHEAL_LESSON_CONFIG.defaultCellMemoryGiB),
  groups: CF_SELFHEAL_GROUP_CONFIGS.map((g) => ({
    id: g.id,
    name: g.name,
    maxUnavailable: typeof g.maxInFlight === "number" ? g.maxInFlight : 1,
  })),
  workloads: CF_SELFHEAL_WORKLOADS.map((w) => ({ ...w })),
});

export function createSpareDiegoCell(index: number, hostId: Id, cellMemoryGiB: number): MachineSpec {
  const vm = createVmOnHost({
    id: `diego_cell-${index}`,
    name: `diego_cell/${index}`,
    role: "worker",
    groupId: "diego_cell",
    hostId,
    capacityCpu: cellMemoryGiB,
  });
  return {
    ...vm,
    capacityMemoryGiB: cellMemoryGiB,
  };
}
