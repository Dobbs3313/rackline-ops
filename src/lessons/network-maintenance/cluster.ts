import type { ClusterSpec, Id, VirtualIpState } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";
import { OPENSHIFT_UPGRADE_CLUSTER } from "../openshift-upgrade/cluster";

/**
 * Editable defaults for Lesson 7 (Switch maintenance night on bare-metal OpenShift 4.22.24).
 *
 * Composes Lesson 1's bare-metal servers (cp-0..cp-2 in Rack A, worker-0..worker-2 in Rack B,
 * worker-3..worker-5 in Rack C, no zone labels) with the rack network topology from
 * `src/core/network.ts` (`docs/rack-network.md`).
 *
 * Switch timings and profile rollout durations are [lesson settings] (examples, never vendor
 * figures) per docs/openshift-network-facts.md §7.
 */

export const NETWORK_MAINTENANCE_VERSIONS = {
  openshiftVersion: "4.22.24",
  switchFromFirmware: "10.4.2",
  switchToFirmware: "10.6.1",
} as const;

export const NETWORK_MAINTENANCE_TIMING_SETTINGS = {
  /** Leaf switch image install (ports stay up and forwarding; example ~5 min). */
  leafInstallSeconds: 300,
  /** Leaf switch reload (ports down; example ~3 min). */
  leafReloadSeconds: 180,
  /** Slow leaf switch reload in Scenario 2 (example 14 min — ends just before 15 min alerts). */
  leafSlowReloadSeconds: 840,
  /** Port link-up recovery ramp after reload (example ~30 s). */
  portRecoverySeconds: 30,
  /** Spine switch reload (example ~4 min). */
  spineReloadSeconds: 240,
  /** Spine switch image install (example ~3 min). */
  spineInstallSeconds: 180,
  /** Ingress VIP VRRP failover (~3–4 s derived from advert_int 1). */
  vipFailoverSeconds: 4,
  /** Worker latency profile rolling apply per worker (example ~2 min). */
  profileRolloutPerWorkerSeconds: 120,
  /** Pause to physically replace a dead cable or bad optic (example ~30 min / 10 min). */
  cableReplacePauseSeconds: 1800,
  opticReplacePauseSeconds: 600,
} as const;

export const NETWORK_WORKLOAD_NAMESPACES: Readonly<Record<Id, string>> = {
  "web-frontend": "shop",
  "payments-api": "shop",
  "orders-api": "shop",
  catalog: "shop",
  "reports-batch": "shop",
  postgres: "shop",
  "router-default": "openshift-ingress",
  "image-registry": "openshift-image-registry",
  "prometheus-k8s": "openshift-monitoring",
  "node-exporter": "openshift-monitoring",
};

export const INITIAL_VIPS: readonly VirtualIpState[] = [
  { id: "api-vip", name: "API VIP", holderNodeId: "cp-0" },
  { id: "ingress-vip", name: "Ingress VIP", holderNodeId: "worker-1" },
];

/**
 * Total worker CPU capacity: 6 workers × 16 CPU = 96 CPU.
 * Total allocated CPU across all workloads below:
 *   web-frontend (4×3=12) + payments-api (3×3=9) + orders-api (4×2=8) + catalog (4×2=8)
 *   + reports-batch (2×3=6) + postgres (1×4=4) + router-default (2×2=4)
 *   + image-registry (1×2=2) + prometheus-k8s (2×2=4) + node-exporter (6×1=6)
 *   = 63 CPU / 96 CPU (~65.6% utilization).
 *
 * Losing Rack B (3 workers = 48 CPU) leaves only 48 CPU on Rack C, which cannot fit
 * all replacement pods -> guarantees realistic Pending pods in Scenario 3, while
 * draining any single worker (5 workers = 80 CPU) has 18 CPU spare headroom.
 */
const BASE_NETWORK_CLUSTER: ClusterSpec = {
  fromVersion: NETWORK_MAINTENANCE_VERSIONS.openshiftVersion,
  toVersion: NETWORK_MAINTENANCE_VERSIONS.openshiftVersion,
  channel: OPENSHIFT_UPGRADE_CLUSTER.channel,
  // Reuse Lesson 1's compute racks (no zone labels — all 9 nodes in one disruption zone).
  racks: OPENSHIFT_UPGRADE_CLUSTER.racks.map((r) => ({ ...r })),
  machines: OPENSHIFT_UPGRADE_CLUSTER.machines.map((m) => ({ ...m })),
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
      replicas: 4,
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
      replicas: 3,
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
      replicas: 4,
      cpuPerReplica: 2,
      colorIndex: 2,
      sloTarget: 0.99,
    },
    {
      id: "catalog",
      name: "catalog",
      kind: "app",
      controller: "Deployment",
      replicas: 4,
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
      id: "router-default",
      name: "router-default",
      kind: "platform",
      controller: "Deployment",
      replicas: 2,
      cpuPerReplica: 2,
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
    {
      id: "node-exporter",
      name: "node-exporter",
      kind: "platform",
      controller: "DaemonSet",
      replicas: 6,
      cpuPerReplica: 1,
      colorIndex: 9,
      sloTarget: 0.99,
    },
  ],
};

export const NETWORK_MAINTENANCE_CLUSTER: ClusterSpec = withRackNetwork(BASE_NETWORK_CLUSTER);
