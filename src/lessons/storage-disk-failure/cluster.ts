import type { ClusterSpec, DiskLayout, Id } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";
import type { StorageOsdSpec, StoragePoolSpec } from "../../core/storage";

/**
 * Editable defaults for Lesson 8 (When a disk dies — OpenShift Data Foundation 4.22 / Ceph).
 *
 * Layout per docs/openshift-storage-facts.md ("Lesson cluster") and
 * docs/lessons/storage-disk-failure.md:
 * - Rack A: cp-0..cp-2 (1U) + worker-0, worker-1 (2U)
 * - Rack B: worker-2, worker-3 (2U)
 * - Rack C: worker-4, worker-5 (2U)
 * - Every worker is a converged storage node with 2 × 3.84 TB NVMe data disks
 *   (≈ 3.49 TiB each in Ceph) → osd.0–osd.11 in node order (4 OSDs per rack).
 * - Monitors a, b, c on worker-0 (rack-a), worker-2 (rack-b), worker-4 (rack-c).
 * - Network gear from Lesson 7 (`withRackNetwork`).
 */

export const STORAGE_LESSON_VERSIONS = {
  openshiftVersion: "4.22.24",
  /** Scenario 8 (OpenShift update meets Ceph) updates from confirmed GA 4.22.0 to 4.22.24. */
  updateFromVersion: "4.22.0",
  updateToVersion: "4.22.24",
  odfVersion: "4.22",
  odfStorageClusterVersion: "4.22.0",
} as const;

export const STORAGE_LESSON_SETTINGS = {
  /** Per-disk usable size in Ceph (~3.49 TiB for a 3.84 TB NVMe drive). [lesson setting] */
  diskSizeTiB: 3.49,
  diskModel: "3.84 TB NVMe",
  /** Starting cluster utilization (~45 % default; ~68 % for Scenario 7). [lesson setting] */
  initialUsageFraction: 0.45,
  scenario7InitialUsageFraction: 0.68,
  /** Cluster-wide backfill bandwidth cap (MiB/s) -> ~1.5 TiB backfills in ~1 hour. [lesson setting] */
  backfillRateMiBPerSec: 400,
  /** Physical disk swap time by datacenter technician (~15 min). [lesson setting] */
  physicalSwapSeconds: 900,
  /** Bare-metal server reboot + POST time (~12 min). [lesson setting] */
  serverRebootSeconds: 720,
  /** Average RBD object size in MiB (used for objects/s estimates). [lesson setting] */
  avgObjectSizeMiB: 4,
} as const;

/** ODF 4.22 ratios (OCS cephcluster.go; NOT Ceph's upstream 0.85 / 0.90 / 0.95). */
export const ODF_FULL_RATIOS = {
  nearfull: 0.75,
  backfillfull: 0.8,
  full: 0.85,
} as const;

/** Ceph default timers & limits (docs/openshift-storage-facts.md §2). */
export const CEPH_DEFAULTS = {
  size: 3,
  minSize: 2,
  downOutIntervalSeconds: 600,
  downOutCheckIntervalSeconds: 5,
  downOutSubtreeLimit: "rack" as const,
  minInRatio: 0.75,
  maxBackfillsPerOsd: 1,
  maxActiveRecoveriesPerOsd: 10,
  slowOpSeconds: 30,
  pgStuckThresholdSeconds: 60,
  osdMaintenanceTimeoutSeconds: 1800, // Rook 30 min noout on drained failure domain
} as const;

export const STORAGE_MONITORS: readonly { name: string; nodeId: Id; rackId: Id; rank: number }[] = [
  { name: "a", nodeId: "worker-0", rackId: "rack-a", rank: 0 },
  { name: "b", nodeId: "worker-2", rackId: "rack-b", rank: 1 },
  { name: "c", nodeId: "worker-4", rackId: "rack-c", rank: 2 },
];

/** 12 pools, 185 PGs total (matching facts §7 `pools: 12 pools, 185 pgs`). */
export const STORAGE_POOLS: readonly StoragePoolSpec[] = [
  { id: 1, name: "ocs-storagecluster-cephblockpool", pgCount: 128, weight: 0.72 },
  { id: 2, name: "ocs-storagecluster-cephfilesystem-data0", pgCount: 16, weight: 0.1 },
  { id: 3, name: "ocs-storagecluster-cephfilesystem-metadata", pgCount: 8, weight: 0.03 },
  { id: 4, name: "ocs-storagecluster-cephobjectstore.rgw.buckets.data", pgCount: 8, weight: 0.05 },
  { id: 5, name: "ocs-storagecluster-cephobjectstore.rgw.buckets.index", pgCount: 4, weight: 0.02 },
  { id: 6, name: "ocs-storagecluster-cephobjectstore.rgw.control", pgCount: 4, weight: 0.01 },
  { id: 7, name: "ocs-storagecluster-cephobjectstore.rgw.meta", pgCount: 4, weight: 0.01 },
  { id: 8, name: "ocs-storagecluster-cephobjectstore.rgw.log", pgCount: 4, weight: 0.01 },
  { id: 9, name: "ocs-storagecluster-cephobjectstore.rgw.otp", pgCount: 3, weight: 0.01 },
  { id: 10, name: "ocs-storagecluster-cephobjectstore.rgw.buckets.non-ec", pgCount: 2, weight: 0.02 },
  { id: 11, name: ".rgw.root", pgCount: 2, weight: 0.01 },
  { id: 12, name: ".mgr", pgCount: 2, weight: 0.01 },
];

export const STORAGE_WORKLOAD_NAMESPACES: Readonly<Record<Id, string>> = {
  "web-frontend": "shop",
  "payments-api": "shop",
  "orders-api": "shop",
  catalog: "shop",
  "reports-batch": "shop",
  postgres: "shop",
  "orders-db": "shop",
  "router-default": "openshift-ingress",
  "image-registry": "openshift-image-registry",
  "prometheus-k8s": "openshift-monitoring",
};

/** Workloads backed by Ceph RBD persistent volumes (map to pool 1 PGs). */
export const PV_BACKED_WORKLOAD_IDS: readonly Id[] = [
  "postgres",
  "orders-db",
  "image-registry",
  "prometheus-k8s",
];

/** Storage worker nodes and their physical racks (2 workers per rack). */
export const STORAGE_WORKER_NODES: readonly { id: Id; rackId: Id }[] = [
  { id: "worker-0", rackId: "rack-a" },
  { id: "worker-1", rackId: "rack-a" },
  { id: "worker-2", rackId: "rack-b" },
  { id: "worker-3", rackId: "rack-b" },
  { id: "worker-4", rackId: "rack-c" },
  { id: "worker-5", rackId: "rack-c" },
];

export function buildStorageDisksAndOsds(): {
  disks: DiskLayout[];
  osds: StorageOsdSpec[];
} {
  const disks: DiskLayout[] = [];
  const osds: StorageOsdSpec[] = [];
  let osdId = 0;

  for (const w of STORAGE_WORKER_NODES) {
    for (let bay = 0; bay < 2; bay++) {
      const diskId = `disk-${w.id}-${bay}`;
      disks.push({
        id: diskId,
        serverId: w.id,
        bay,
        sizeTiB: STORAGE_LESSON_SETTINGS.diskSizeTiB,
        model: STORAGE_LESSON_SETTINGS.diskModel,
      });
      osds.push({
        id: osdId++,
        diskId,
        nodeId: w.id,
        rackId: w.rackId,
        capacityTiB: STORAGE_LESSON_SETTINGS.diskSizeTiB,
        devicePath: `/dev/nvme${bay}n1`,
        deviceClass: "ssd",
      });
    }
  }

  return { disks, osds };
}

const { disks: INITIAL_DISKS } = buildStorageDisksAndOsds();

const BASE_STORAGE_CLUSTER: ClusterSpec = {
  fromVersion: STORAGE_LESSON_VERSIONS.openshiftVersion,
  toVersion: STORAGE_LESSON_VERSIONS.openshiftVersion,
  channel: "stable-4.22",
  racks: [
    { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
    { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
    { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
  ],
  disks: INITIAL_DISKS,
  machines: [
    // Rack A: cp-0..cp-2 (1U) + worker-0, worker-1 (2U)
    {
      id: "cp-0",
      name: "cp-0",
      role: "control-plane",
      groupId: "master",
      rackId: "rack-a",
      slotU: 34,
      formFactor: "1U",
      model: "1U Gen11-class",
      capacityCpu: 8,
    },
    {
      id: "cp-1",
      name: "cp-1",
      role: "control-plane",
      groupId: "master",
      rackId: "rack-a",
      slotU: 30,
      formFactor: "1U",
      model: "1U Gen11-class",
      capacityCpu: 8,
    },
    {
      id: "cp-2",
      name: "cp-2",
      role: "control-plane",
      groupId: "master",
      rackId: "rack-a",
      slotU: 26,
      formFactor: "1U",
      model: "1U Gen11-class",
      capacityCpu: 8,
    },
    {
      id: "worker-0",
      name: "worker-0",
      role: "worker",
      groupId: "worker",
      rackId: "rack-a",
      slotU: 18,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
    },
    {
      id: "worker-1",
      name: "worker-1",
      role: "worker",
      groupId: "worker",
      rackId: "rack-a",
      slotU: 12,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
    },

    // Rack B: worker-2, worker-3 (2U)
    {
      id: "worker-2",
      name: "worker-2",
      role: "worker",
      groupId: "worker",
      rackId: "rack-b",
      slotU: 24,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
    },
    {
      id: "worker-3",
      name: "worker-3",
      role: "worker",
      groupId: "worker",
      rackId: "rack-b",
      slotU: 16,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
    },

    // Rack C: worker-4, worker-5 (2U)
    {
      id: "worker-4",
      name: "worker-4",
      role: "worker",
      groupId: "worker",
      rackId: "rack-c",
      slotU: 24,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
    },
    {
      id: "worker-5",
      name: "worker-5",
      role: "worker",
      groupId: "worker",
      rackId: "rack-c",
      slotU: 16,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
    },
  ],
  groups: [
    { id: "master", name: "master", maxUnavailable: 1 },
    { id: "worker", name: "worker", maxUnavailable: 1 },
  ],
  workloads: [
    {
      id: "web-frontend",
      name: "web-frontend",
      kind: "app",
      controller: "Deployment",
      replicas: 3,
      cpuPerReplica: 3,
      disruption: { kind: "minAvailable", value: 2 },
      colorIndex: 0,
      sloTarget: 0.995,
    },
    {
      id: "payments-api",
      name: "payments-api",
      kind: "app",
      controller: "Deployment",
      replicas: 2,
      cpuPerReplica: 3,
      disruption: { kind: "maxUnavailable", value: 1 },
      colorIndex: 1,
      sloTarget: 0.995,
    },
    {
      id: "orders-api",
      name: "orders-api",
      kind: "app",
      controller: "Deployment",
      replicas: 3,
      cpuPerReplica: 2,
      colorIndex: 2,
      sloTarget: 0.99,
    },
    {
      id: "catalog",
      name: "catalog",
      kind: "app",
      controller: "Deployment",
      replicas: 2,
      cpuPerReplica: 2,
      colorIndex: 3,
      sloTarget: 0.99,
    },
    {
      id: "reports-batch",
      name: "reports-batch",
      kind: "app",
      controller: "Deployment",
      replicas: 2,
      cpuPerReplica: 3,
      colorIndex: 4,
      sloTarget: 0.95,
    },
    {
      id: "postgres",
      name: "postgres",
      kind: "app",
      controller: "StatefulSet",
      replicas: 1,
      cpuPerReplica: 4,
      disruption: { kind: "minAvailable", value: 1 },
      colorIndex: 5,
      sloTarget: 0.9995,
    },
    {
      id: "orders-db",
      name: "orders-db",
      kind: "app",
      controller: "StatefulSet",
      replicas: 1,
      cpuPerReplica: 3,
      disruption: { kind: "minAvailable", value: 1 },
      colorIndex: 9,
      sloTarget: 0.9995,
    },
    {
      id: "router-default",
      name: "router-default",
      kind: "platform",
      controller: "Deployment",
      replicas: 2,
      cpuPerReplica: 2,
      // The ingress operator gives router-default a PDB with maxUnavailable "50%" (1 of 2 replicas)
      // (openshift/cluster-ingress-operator release-4.22, desiredRouterPodDisruptionBudget).
      disruption: { kind: "maxUnavailable", value: 1 },
      colorIndex: 6,
      sloTarget: 0.995,
    },
    {
      id: "image-registry",
      name: "image-registry",
      kind: "platform",
      controller: "Deployment",
      replicas: 1,
      cpuPerReplica: 2,
      colorIndex: 7,
      sloTarget: 0.99,
    },
    {
      id: "prometheus-k8s",
      name: "prometheus-k8s",
      kind: "platform",
      controller: "StatefulSet",
      replicas: 2,
      cpuPerReplica: 2,
      colorIndex: 8,
      sloTarget: 0.99,
    },
  ],
};

export const STORAGE_DISK_FAILURE_CLUSTER: ClusterSpec = withRackNetwork(BASE_STORAGE_CLUSTER);
