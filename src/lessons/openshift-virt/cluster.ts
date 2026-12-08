import type { ClusterSpec, Id, WorkloadSpec } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";
import { OPENSHIFT_UPGRADE_CLUSTER } from "../openshift-upgrade/cluster";

/**
 * Editable defaults for Lesson 6 (VMs and pods on one bare-metal OpenShift cluster —
 * upgrading with live migration).
 *
 * Versions come from docs/openshift-virt-facts.md & docs/openshift-upgrade-facts.md:
 * - OpenShift 4.21.0 -> 4.22.24 (channel stable-4.22)
 * - OpenShift Virtualization 4.21.z -> 4.22.9 (namespace openshift-cnv)
 * - RHCOS 9.8 workers, shared RWX Block storage unless overridden by a scenario.
 */
export const OPENSHIFT_VIRT_CONFIG = {
  cnvFromVersion: "4.21.z",
  cnvToVersion: "4.22.9",
  cnvNamespace: "openshift-cnv",
  defaultWorkerMemoryGiB: 512,
  packedWorkerMemoryGiB: 128,
  defaultWorkerCpu: 64,
  gpuWorkerIds: ["worker-4", "worker-5"] as readonly Id[],
  /** HyperConverged spec.liveMigrationConfig defaults (docs/openshift-virt-facts.md §3). */
  liveMigrationDefaults: {
    parallelMigrationsPerCluster: 5,
    parallelOutboundMigrationsPerNode: 2,
    completionTimeoutPerGiB: 150,
    progressTimeout: 150,
    bandwidthPerMigration: "0", // 0 = unlimited
    allowPostCopy: false,
  },
  /** HyperConverged spec.workloadUpdateStrategy defaults (docs/openshift-virt-facts.md §7). */
  workloadUpdateDefaults: {
    workloadUpdateMethods: ["LiveMigrate"] as readonly ("LiveMigrate" | "Evict")[],
    batchEvictionSize: 10,
    batchEvictionInterval: "1m0s",
  },
  /**
   * Editable lesson timings (docs/openshift-virt-facts.md §10 — unconfirmed in Red Hat docs,
   * kept configurable in one place).
   */
  timings: {
    /** Accelerated CVO runlevel scale so Lesson 6 spends its time on live migrations & drains. */
    operatorTimeScale: 0.12,
    /** Target pod scheduling + PreparingTarget + TargetReady (~20–40 s total). */
    migrationSchedulingSeconds: 8,
    migrationScheduledSeconds: 6,
    migrationPreparingTargetSeconds: 10,
    migrationTargetReadySeconds: 6,
    migrationSwitchoverSeconds: 4,
    /** Effective memory copy rate for an idle VM on the pod network (~1 GiB/s). */
    idleMemoryCopyRateGiBPerSec: 1.0,
    /** Target pod Unschedulable timeout: 5 minutes (docs/openshift-virt-facts.md §3). */
    unschedulableTimeoutSeconds: 300,
    /** OpenShift Virtualization automatic update (~10–15 min; docs say "within fifteen minutes"). */
    cnvOperatorUpdateSeconds: 720,
    /** Automated workload updater re-check cadence: 30 s (upstream KubeVirt). */
    workloadUpdaterIntervalSeconds: 30,
    /** Evacuation controller & drain retry interval: 5 s (kubectl drain + KubeVirt). */
    evacuationCheckIntervalSeconds: 5,
    /** VM boot duration after None / LiveMigrateIfPossible eviction. */
    linuxVmBootSeconds: 60,
    windowsVmBootSeconds: 180,
    /** Alert threshold: OutdatedVirtualMachineInstanceWorkloads fires after 24 h. */
    outdatedAlertSeconds: 24 * 3600,
    /** Bare-metal POST duration (same configurable default as Lesson 1). */
    bareMetalPostSeconds: 300,
  },
} as const;

export const WORKLOAD_NAMESPACES: Readonly<Record<Id, string>> = {
  // Container workloads (Lesson 1)
  "web-frontend": "apps",
  "payments-api": "apps",
  "orders-api": "apps",
  catalog: "apps",
  "reports-batch": "batch",
  postgres: "databases",
  router: "openshift-ingress",
  "image-registry": "openshift-image-registry",
  prometheus: "openshift-monitoring",

  // Virtual machines (Lesson 6 — all names <= 47 chars per CNV-61066)
  "erp-app-01": "apps",
  "erp-app-02": "apps",
  "erp-app-03": "apps",
  "win-fileserver-01": "apps",
  "sql-01": "databases",
  "ci-runner-01": "ci",
  "ci-runner-02": "ci",
  "ci-runner-03": "ci",
  "ci-runner-04": "ci",
  "jumpbox-01": "ops",
  "monitoring-vm-01": "ops",
  "legacy-erp-db": "databases",
  "ml-gpu-01": "apps",
  "billing-vm-01": "apps",
};

const CONTAINER_WORKLOADS: WorkloadSpec[] = [
  {
    id: "web-frontend",
    name: "web-frontend",
    kind: "app",
    replicas: 3,
    cpuPerReplica: 2,
    memoryPerReplicaGiB: 4,
    disruption: { kind: "minAvailable", value: 2 },
    colorIndex: 0,
    sloTarget: 0.995,
  },
  {
    id: "payments-api",
    name: "payments-api",
    kind: "app",
    replicas: 2,
    cpuPerReplica: 2,
    memoryPerReplicaGiB: 4,
    disruption: { kind: "maxUnavailable", value: 1 },
    colorIndex: 1,
    sloTarget: 0.995,
  },
  {
    id: "orders-api",
    name: "orders-api",
    kind: "app",
    replicas: 3,
    cpuPerReplica: 2,
    memoryPerReplicaGiB: 4,
    colorIndex: 2,
    sloTarget: 0.99,
  },
  {
    id: "catalog",
    name: "catalog",
    kind: "app",
    replicas: 2,
    cpuPerReplica: 2,
    memoryPerReplicaGiB: 4,
    colorIndex: 3,
    sloTarget: 0.99,
  },
  {
    id: "reports-batch",
    name: "reports-batch",
    kind: "app",
    replicas: 2,
    cpuPerReplica: 2,
    memoryPerReplicaGiB: 8,
    colorIndex: 4,
    sloTarget: 0.95,
  },
  {
    id: "postgres",
    name: "postgres",
    kind: "app",
    replicas: 2,
    cpuPerReplica: 2,
    memoryPerReplicaGiB: 8,
    disruption: { kind: "minAvailable", value: 1 },
    colorIndex: 5,
    sloTarget: 0.999,
  },
  {
    id: "router",
    name: "router",
    kind: "platform",
    replicas: 2,
    cpuPerReplica: 1,
    memoryPerReplicaGiB: 2,
    colorIndex: 6,
    sloTarget: 0.995,
  },
  {
    id: "image-registry",
    name: "image-registry",
    kind: "platform",
    replicas: 1,
    cpuPerReplica: 1,
    memoryPerReplicaGiB: 4,
    colorIndex: 7,
    sloTarget: 0.99,
  },
  {
    id: "prometheus",
    name: "prometheus",
    kind: "platform",
    replicas: 2,
    cpuPerReplica: 2,
    memoryPerReplicaGiB: 8,
    colorIndex: 8,
    sloTarget: 0.99,
  },
];

function makeVmWorkload(params: {
  id: Id;
  guestOs: string;
  memoryGiB: number;
  cpu: number;
  colorIndex: number;
  sloTarget?: number;
  evictionStrategy?: "LiveMigrate" | "LiveMigrateIfPossible" | "None";
  liveMigratable?: boolean;
  notMigratableReason?: string;
  notMigratableMessage?: string;
  storageAccessMode?: "ReadWriteMany" | "ReadWriteOnce";
}): WorkloadSpec {
  return {
    id: params.id,
    name: params.id,
    kind: "app",
    replicas: 1,
    cpuPerReplica: params.cpu,
    memoryPerReplicaGiB: params.memoryGiB,
    colorIndex: params.colorIndex,
    sloTarget: params.sloTarget ?? 0.995,
    vm: {
      evictionStrategy: params.evictionStrategy ?? "LiveMigrate",
      liveMigratable: params.liveMigratable ?? true,
      ...(params.notMigratableReason !== undefined
        ? { notMigratableReason: params.notMigratableReason }
        : {}),
      ...(params.notMigratableMessage !== undefined
        ? { notMigratableMessage: params.notMigratableMessage }
        : {}),
      status: "Running",
      runStrategy: "Always",
      launcherOutdated: false,
      guestOs: params.guestOs,
      storageAccessMode: params.storageAccessMode ?? "ReadWriteMany",
      migrationsLast24h: 0,
    },
  };
}

const VM_WORKLOADS: WorkloadSpec[] = [
  makeVmWorkload({ id: "erp-app-01", guestOs: "RHEL 9", memoryGiB: 16, cpu: 4, colorIndex: 0 }),
  makeVmWorkload({ id: "erp-app-02", guestOs: "RHEL 9", memoryGiB: 16, cpu: 4, colorIndex: 0 }),
  makeVmWorkload({ id: "erp-app-03", guestOs: "RHEL 9", memoryGiB: 16, cpu: 4, colorIndex: 0 }),
  makeVmWorkload({
    id: "win-fileserver-01",
    guestOs: "Windows Server 2022",
    memoryGiB: 32,
    cpu: 4,
    colorIndex: 1,
  }),
  makeVmWorkload({
    id: "sql-01",
    guestOs: "Windows Server 2022",
    memoryGiB: 64,
    cpu: 8,
    colorIndex: 5,
    sloTarget: 0.999,
  }),
  makeVmWorkload({
    id: "ci-runner-01",
    guestOs: "RHEL 9",
    memoryGiB: 8,
    cpu: 2,
    colorIndex: 4,
    // Non-critical CI capacity: no availability target. Stopping these on purpose to free
    // memory is the right move in scenario 4, so it must not cost SLO points.
    sloTarget: 0,
  }),
  makeVmWorkload({
    id: "ci-runner-02",
    guestOs: "RHEL 9",
    memoryGiB: 8,
    cpu: 2,
    colorIndex: 4,
    // Non-critical CI capacity: no availability target. Stopping these on purpose to free
    // memory is the right move in scenario 4, so it must not cost SLO points.
    sloTarget: 0,
  }),
  makeVmWorkload({
    id: "ci-runner-03",
    guestOs: "RHEL 9",
    memoryGiB: 8,
    cpu: 2,
    colorIndex: 4,
    // Non-critical CI capacity: no availability target. Stopping these on purpose to free
    // memory is the right move in scenario 4, so it must not cost SLO points.
    sloTarget: 0,
  }),
  makeVmWorkload({
    id: "ci-runner-04",
    guestOs: "RHEL 9",
    memoryGiB: 8,
    cpu: 2,
    colorIndex: 4,
    // Non-critical CI capacity: no availability target. Stopping these on purpose to free
    // memory is the right move in scenario 4, so it must not cost SLO points.
    sloTarget: 0,
  }),
  makeVmWorkload({
    id: "jumpbox-01",
    guestOs: "RHEL 9",
    memoryGiB: 4,
    cpu: 2,
    colorIndex: 7,
    sloTarget: 0.99,
  }),
  makeVmWorkload({
    id: "monitoring-vm-01",
    guestOs: "RHEL 9",
    memoryGiB: 8,
    cpu: 2,
    colorIndex: 8,
    sloTarget: 0.99,
  }),
  makeVmWorkload({
    id: "legacy-erp-db",
    guestOs: "RHEL 9",
    memoryGiB: 32,
    cpu: 4,
    colorIndex: 9,
    sloTarget: 0.995,
  }),
  makeVmWorkload({
    id: "ml-gpu-01",
    guestOs: "RHEL 9",
    memoryGiB: 32,
    cpu: 4,
    colorIndex: 6,
    sloTarget: 0.99,
  }),
  makeVmWorkload({
    id: "billing-vm-01",
    guestOs: "RHEL 9",
    memoryGiB: 16,
    cpu: 4,
    colorIndex: 2,
    sloTarget: 0.995,
  }),
];

/** Reuses Lesson 1's bare-metal 3-rack hardware layout (cp-0..cp-2 + worker-0..worker-5). */
export const OPENSHIFT_VIRT_CLUSTER: ClusterSpec = withRackNetwork({
  fromVersion: OPENSHIFT_UPGRADE_CLUSTER.fromVersion,
  toVersion: OPENSHIFT_UPGRADE_CLUSTER.toVersion,
  channel: OPENSHIFT_UPGRADE_CLUSTER.channel,
  racks: OPENSHIFT_UPGRADE_CLUSTER.racks.map((r) => ({ ...r })),
  machines: OPENSHIFT_UPGRADE_CLUSTER.machines.map((m) =>
    m.role === "worker"
      ? {
          ...m,
          capacityCpu: OPENSHIFT_VIRT_CONFIG.defaultWorkerCpu,
          capacityMemoryGiB: OPENSHIFT_VIRT_CONFIG.defaultWorkerMemoryGiB,
        }
      : { ...m },
  ),
  groups: [
    { id: "master", name: "master", maxUnavailable: 1 },
    { id: "worker", name: "worker", maxUnavailable: 1 },
  ],
  workloads: [...CONTAINER_WORKLOADS, ...VM_WORKLOADS],
});
