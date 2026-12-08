import type { ClusterSpec, Id, WorkloadSpec } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";
import { OPENSHIFT_UPGRADE_CLUSTER } from "../openshift-upgrade/cluster";

/**
 * Editable defaults for Lesson 4 (OpenShift 4.22 disaster recovery / etcd backup & restore).
 * Hardware topology and base workloads reuse Lesson 1's bare-metal data center
 * (3x 1U control-plane nodes cp-0..cp-2 with stacked etcd in Rack A, 6x 2U workers
 * worker-0..worker-5 in Racks B & C, installer-provisioned bare metal with iLO 6 BMCs).
 *
 * All platform facts, versions, and timings come from docs/openshift-dr-facts.md.
 */
export const OPENSHIFT_DR_VERSIONS = {
  cluster: "4.22.24",
  wrongZStream: "4.22.20",
  etcdFamily: "3.6.x",
  iloMinimumFirmware: "1.57",
} as const;

export const OPENSHIFT_DR_TIMING_SETTINGS = {
  /** Backup script duration: docs state seconds to a minute (114 MB example ~1.6 s). */
  backupSeconds: 30,
  /** Off-cluster copy step duration (generic lesson pacing). */
  offClusterCopySeconds: 45,
  /** Operator rollout wait duration in Scenario 1 (kube-apiserver Progressing). */
  operatorRolloutWaitSeconds: 180,
  /** Alert detection hold windows grounded in docs/openshift-dr-facts.md. */
  alertEtcdNoLeaderSeconds: 60, // 1m
  alertEtcdInsufficientMembersSeconds: 180, // 3m
  alertClusterOperatorDownSeconds: 600, // 10m
  alertNodeNotReadySeconds: 900, // 15m
  alertKubeApiDownSeconds: 960, // >15m
  alertEtcdMembersDownSeconds: 1200, // 20m
  alertClusterOperatorDegradedSeconds: 1800, // 30m
  /** Quorum restore duration: docs state "a few minutes". */
  quorumRestoreSeconds: 180,
  /** Cluster restore script duration: docs state "a few minutes". */
  clusterRestoreSeconds: 180,
  /** Control-plane recovery / wait-for-stable-cluster: up to 15 min (5 min stable period). */
  waitForStableClusterSeconds: 480,
  /** Bare-metal replacement POST (~12 min total as in Lesson 1) + RHCOS provisioning. */
  bareMetalBmcPowerOnSeconds: 60,
  bareMetalPostSeconds: 600,
  bareMetalProvisionSeconds: 240,
  bareMetalJoinSeconds: 120,
  /** Generic pacing for fast diagnostic/patch CLI steps. */
  cliStepSeconds: 30,
} as const;

/**
 * Stateful workload added for Lesson 4 to illustrate that PersistentVolume contents
 * are never included in an etcd snapshot and must be backed up/restored separately.
 */
export const ORDERS_DB_WORKLOAD: WorkloadSpec = {
  id: "orders-db",
  name: "orders-db (PV)",
  kind: "app",
  replicas: 1,
  cpuPerReplica: 3,
  disruption: { kind: "minAvailable", value: 1 },
  colorIndex: 9,
  sloTarget: 0.999,
};

export interface PostBackupWorkloadSpec extends WorkloadSpec {
  /** Simulated timestamp when the workload was deployed (after the last good backup). */
  createdAtSimSeconds: number;
}

/**
 * Workloads created after the -3600s backup in restore / quorum-loss scenarios.
 * Restoring to the -3600s backup rewinds the cluster's API objects to that moment,
 * removing these workloads (and emitting `cluster-restored`).
 */
export const POST_BACKUP_WORKLOADS: readonly PostBackupWorkloadSpec[] = [
  {
    id: "promo-worker",
    name: "promo-worker",
    kind: "app",
    replicas: 2,
    cpuPerReplica: 2,
    colorIndex: 4,
    sloTarget: 0.95,
    createdAtSimSeconds: -1800,
  },
  {
    id: "analytics-api",
    name: "analytics-api",
    kind: "app",
    replicas: 1,
    cpuPerReplica: 2,
    colorIndex: 7,
    sloTarget: 0.95,
    createdAtSimSeconds: -900,
  },
];

/** Workloads in the production namespace accidentally deleted in Scenario 4. */
export const SCENARIO4_DELETED_WORKLOAD_IDS: readonly Id[] = ["payments-api", "orders-api"];

export const OPENSHIFT_DR_CLUSTER: ClusterSpec = withRackNetwork({
  fromVersion: OPENSHIFT_DR_VERSIONS.cluster,
  toVersion: OPENSHIFT_DR_VERSIONS.cluster,
  channel: "stable-4.22",
  racks: OPENSHIFT_UPGRADE_CLUSTER.racks.map((r) => ({ ...r })),
  machines: OPENSHIFT_UPGRADE_CLUSTER.machines.map((m) => ({ ...m })),
  groups: [
    { id: "master", name: "master", maxUnavailable: 1 },
    { id: "worker", name: "worker", maxUnavailable: 1 },
  ],
  workloads: [
    ...OPENSHIFT_UPGRADE_CLUSTER.workloads.map((w) => ({
      ...w,
      disruption: w.disruption ? { ...w.disruption } : undefined,
    })),
    {
      ...ORDERS_DB_WORKLOAD,
      disruption: ORDERS_DB_WORKLOAD.disruption
        ? { ...ORDERS_DB_WORKLOAD.disruption }
        : undefined,
    },
  ],
});
