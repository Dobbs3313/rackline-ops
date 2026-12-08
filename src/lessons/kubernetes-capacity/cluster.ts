import type { ClusterSpec, Id, WorkloadSpec } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";

/**
 * Editable defaults for Lesson 10 (When the cluster is full — Kubernetes capacity & scheduling).
 * Verified platform facts live in docs/kubernetes-capacity-facts.md and docs/kubernetes-upgrade-facts.md.
 *
 * Workload CPU tuning summary (6 joined workers × 16 CPU allocatable = 96 CPU total):
 * - DaemonSets (cni-agent 1, kube-proxy 1, node-exporter 1) = 3 CPU/worker (18 CPU across 6 workers)
 * - reports-batch (12 × 4 CPU / 8Gi requested, ~0.3 CPU / 1.5Gi used; 2/worker) = 48 CPU (8 CPU/worker)
 * - App & platform Pods on workers:
 *   web-frontend (3 × 2 = 6), payments-api (2 × 2 = 4), orders-api (3 × 2 = 6),
 *   catalog (2 × 1 = 2), postgres (1 × 4 = 4, Guaranteed), image-resizer (2 × 0 = 0, BestEffort),
 *   ingress-nginx (2 × 1 = 2), coredns (2 × 0.5 = 1) => 25 CPU
 * - Baseline worker requests: 91 / 96 CPU = 94.8% (every worker 15.0–15.5 CPU = 93%–96%, < 2 CPU free)
 * - Baseline worker usage: ~23%–28% CPU used (idle CPUs despite scheduler saying "Insufficient cpu")
 * - After right-sizing reports-batch to 500m / 2Gi (12 × 0.5 = 6 CPU) and scheduling 3 new orders-api Pods (+6 CPU):
 *   (91 - 42 + 6) / 96 = 55 / 96 = 57.3% requested (target 55–60%).
 */

export const KUBERNETES_CAPACITY_VERSION = "1.37.3";
export const KUBERNETES_CAPACITY_API_ENDPOINT = "api.cluster.example:6443";

/** Default timings for Lesson 10 (verified bounds from facts; lesson defaults noted as [derived]). */
export const KUBERNETES_CAPACITY_TIMINGS = {
  /** Kubelet memory-pressure housekeeping interval (facts §5: 10 s). */
  kubeletHousekeepingSeconds: 10,
  /** Kubelet eviction-pressure-transition-period (facts §5: 5m = 300 s). */
  evictionPressureTransitionSeconds: 300,
  /** Hard eviction threshold: memory.available < 100Mi (facts §5). */
  memoryEvictionThresholdGiB: 100 / 1024,
  /** HPA sync interval (facts §8: 15 s). */
  hpaSyncPeriodSeconds: 15,
  /** HPA scale-down stabilization window (facts §8: 300 s). */
  hpaScaleDownStabilizationSeconds: 300,
  /** kubeadm bootstrap token default TTL (facts §3: 24 h). */
  bootstrapTokenDefaultTtlSeconds: 24 * 3600,
  /** kubeadm discovery timeout on expired token (facts §3: 5 min). */
  kubeadmDiscoveryTimeoutSeconds: 300,
  /** Preemption graceful termination period (facts §6 / lesson design: ~30 s). */
  preemptionGraceSeconds: 30,
  /** Drain retry interval on PDB 429 (lesson 3 facts: 5 s). */
  drainRetryIntervalSeconds: 5,
  /** Pod graceful termination during normal rollout/drain (lesson default). */
  podTerminatingSeconds: 10,
  /** Pod startup duration before becoming Ready/Running (lesson default). */
  podStartingSeconds: 15,
  /** Time for worker-6 to finish join command (lesson default, facts §10: ~1 min). */
  joinCommandSeconds: 60,
  /** Time after join for CNI DaemonSet Pod to start and node to turn Ready (facts §10: ~30 s). */
  joinNodeReadySeconds: 30,
  /** OOM container crash restart back-off initial & cap (facts §4: 10 s doubling to 300 s). */
  oomBackoffInitialSeconds: 10,
  oomBackoffMaxSeconds: 300,
  /** Memory leak rate for broken image-resizer release (~0.4 GiB/s -> fills ~96 GiB free in ~4 min). */
  memoryLeakRateGiBPerSec: 0.4,
  /** DIMM replacement downtime during Scenario 7 hardware maintenance (lesson default). */
  dimmSwapSeconds: 90,
} as const;

export const CAPACITY_DAEMONSET_WORKLOAD_IDS: readonly Id[] = [
  "cni-agent",
  "kube-proxy",
  "node-exporter",
];

export const CAPACITY_EMPTYDIR_WORKLOAD_IDS: readonly Id[] = ["reports-batch"];

/** Per-node baseline OS/kubelet/static-pod resource usage (excluded from Pod requests, included in `kubectl top node`). */
export const NODE_SYSTEM_OVERHEAD = {
  controlPlaneCpu: 1.5,
  controlPlaneMemoryGiB: 6.0,
  workerCpu: 1.35,
  workerMemoryGiB: 24.0,
} as const;

/** Default container names for exact kubelet/quota/OOM messages. */
export const WORKLOAD_CONTAINER_NAMES: Readonly<Record<Id, string>> = {
  "web-frontend": "web",
  "payments-api": "payments",
  "orders-api": "orders",
  catalog: "catalog",
  "reports-batch": "batch",
  "reports-export": "export",
  "image-resizer": "resizer",
  postgres: "postgres",
  "ingress-nginx": "controller",
  coredns: "coredns",
  "cni-agent": "cni-agent",
  "kube-proxy": "kube-proxy",
  "node-exporter": "node-exporter",
};

/**
 * Deterministic initial placement of non-DaemonSet Pods on workers (worker-0..worker-5)
 * so every worker starts at 15.0–15.5 / 16 CPU requested (93%–96%, < 2 CPU free) and
 * Scenario 1 (`worker-3` at 15500m / 96%), Scenario 3 (`worker-2` has image-resizer + Burstable + postgres),
 * and Scenario 7 (`worker-4` has web-frontend) work naturally from realistic cluster states.
 */
export const BASELINE_POD_PLACEMENT: readonly { workloadId: Id; nodeId: Id }[] = [
  // reports-batch: 2 per worker (8 CPU / 16Gi each)
  { workloadId: "reports-batch", nodeId: "worker-0" },
  { workloadId: "reports-batch", nodeId: "worker-0" },
  { workloadId: "reports-batch", nodeId: "worker-1" },
  { workloadId: "reports-batch", nodeId: "worker-1" },
  { workloadId: "reports-batch", nodeId: "worker-2" },
  { workloadId: "reports-batch", nodeId: "worker-2" },
  { workloadId: "reports-batch", nodeId: "worker-3" },
  { workloadId: "reports-batch", nodeId: "worker-3" },
  { workloadId: "reports-batch", nodeId: "worker-4" },
  { workloadId: "reports-batch", nodeId: "worker-4" },
  { workloadId: "reports-batch", nodeId: "worker-5" },
  { workloadId: "reports-batch", nodeId: "worker-5" },

  // worker-0: DS (3) + reports (8) + web-frontend (2) + payments-api (2) + coredns (0.5) = 15.5 CPU (96%)
  { workloadId: "web-frontend", nodeId: "worker-0" },
  { workloadId: "payments-api", nodeId: "worker-0" },
  { workloadId: "coredns", nodeId: "worker-0" },

  // worker-1: DS (3) + reports (8) + web-frontend (2) + orders-api (2) = 15.0 CPU (93%)
  { workloadId: "web-frontend", nodeId: "worker-1" },
  { workloadId: "orders-api", nodeId: "worker-1" },

  // worker-2: DS (3) + reports (8) + postgres (4) + image-resizer (0) = 15.0 CPU (93%)
  { workloadId: "postgres", nodeId: "worker-2" },
  { workloadId: "image-resizer", nodeId: "worker-2" },

  // worker-3: DS (3) + reports (8) + payments-api (2) + orders-api (2) + coredns (0.5) = 15.5 CPU (96%)
  { workloadId: "payments-api", nodeId: "worker-3" },
  { workloadId: "orders-api", nodeId: "worker-3" },
  { workloadId: "coredns", nodeId: "worker-3" },

  // worker-4: DS (3) + reports (8) + web-frontend (2) + orders-api (2) + image-resizer (0) = 15.0 CPU (93%)
  { workloadId: "web-frontend", nodeId: "worker-4" },
  { workloadId: "orders-api", nodeId: "worker-4" },
  { workloadId: "image-resizer", nodeId: "worker-4" },

  // worker-5: DS (3) + reports (8) + catalog (1) + catalog (1) + ingress-nginx (1) + ingress-nginx (1) = 15.0 CPU (93%)
  { workloadId: "catalog", nodeId: "worker-5" },
  { workloadId: "catalog", nodeId: "worker-5" },
  { workloadId: "ingress-nginx", nodeId: "worker-5" },
  { workloadId: "ingress-nginx", nodeId: "worker-5" },
];

export const CAPACITY_WORKLOADS: WorkloadSpec[] = [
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
    controller: "Deployment",
    resources: {
      namespace: "shop",
      cpuLimitPerReplica: 4,
      memoryLimitPerReplicaGiB: 8,
      cpuUsagePerReplica: 0.7,
      memoryUsagePerReplicaGiB: 1.8,
      qosClass: "Burstable",
      priority: 0,
    },
    hpa: {
      minReplicas: 3,
      maxReplicas: 10,
      targetCpuUtilizationPercent: 70,
    },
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
    controller: "Deployment",
    resources: {
      namespace: "shop",
      cpuLimitPerReplica: 4,
      memoryLimitPerReplicaGiB: 8,
      cpuUsagePerReplica: 0.6,
      memoryUsagePerReplicaGiB: 1.6,
      qosClass: "Burstable",
      priority: 0,
    },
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
    controller: "Deployment",
    resources: {
      namespace: "shop",
      cpuLimitPerReplica: 4,
      memoryLimitPerReplicaGiB: 8,
      cpuUsagePerReplica: 0.6,
      memoryUsagePerReplicaGiB: 1.5,
      qosClass: "Burstable",
      priority: 0,
    },
  },
  {
    id: "catalog",
    name: "catalog",
    kind: "app",
    replicas: 2,
    cpuPerReplica: 1,
    memoryPerReplicaGiB: 2,
    colorIndex: 3,
    sloTarget: 0.99,
    controller: "Deployment",
    resources: {
      namespace: "shop",
      cpuLimitPerReplica: 2,
      memoryLimitPerReplicaGiB: 4,
      cpuUsagePerReplica: 0.4,
      memoryUsagePerReplicaGiB: 0.9,
      qosClass: "Burstable",
      priority: 0,
    },
  },
  {
    id: "reports-batch",
    name: "reports-batch",
    kind: "app",
    replicas: 12,
    cpuPerReplica: 4,
    memoryPerReplicaGiB: 8,
    colorIndex: 4,
    // Batch workload has no strict SLO — being preempted or scaled down is fine.
    sloTarget: 0,
    controller: "Deployment",
    resources: {
      namespace: "reports",
      cpuUsagePerReplica: 0.3,
      memoryUsagePerReplicaGiB: 1.5,
      qosClass: "Burstable",
      priority: 0,
    },
  },
  {
    id: "image-resizer",
    name: "image-resizer",
    kind: "app",
    replicas: 2,
    cpuPerReplica: 0,
    memoryPerReplicaGiB: 0,
    colorIndex: 9,
    // Broken leaky app in Scenario 3/8 — no SLO penalty for containing/rolling it back.
    sloTarget: 0,
    controller: "Deployment",
    resources: {
      namespace: "media",
      cpuUsagePerReplica: 0.4,
      memoryUsagePerReplicaGiB: 0.4,
      qosClass: "BestEffort",
      priority: 0,
    },
  },
  {
    id: "postgres",
    name: "postgres",
    kind: "app",
    replicas: 1,
    cpuPerReplica: 4,
    memoryPerReplicaGiB: 16,
    disruption: { kind: "minAvailable", value: 1 },
    colorIndex: 5,
    sloTarget: 0.999,
    controller: "StatefulSet",
    resources: {
      namespace: "data",
      cpuLimitPerReplica: 4,
      memoryLimitPerReplicaGiB: 16,
      cpuUsagePerReplica: 1.6,
      memoryUsagePerReplicaGiB: 10,
      qosClass: "Guaranteed",
      priority: 0,
    },
  },
  {
    id: "ingress-nginx",
    name: "ingress-nginx",
    kind: "platform",
    replicas: 2,
    cpuPerReplica: 1,
    memoryPerReplicaGiB: 1,
    colorIndex: 6,
    sloTarget: 0.995,
    controller: "Deployment",
    resources: {
      namespace: "ingress-nginx",
      cpuLimitPerReplica: 2,
      memoryLimitPerReplicaGiB: 2,
      cpuUsagePerReplica: 0.35,
      memoryUsagePerReplicaGiB: 0.5,
      qosClass: "Burstable",
      priority: 0,
    },
  },
  {
    id: "coredns",
    name: "coredns",
    kind: "platform",
    replicas: 2,
    cpuPerReplica: 0.5,
    memoryPerReplicaGiB: 0.5,
    colorIndex: 7,
    sloTarget: 0.995,
    controller: "Deployment",
    resources: {
      namespace: "kube-system",
      cpuLimitPerReplica: 1,
      memoryLimitPerReplicaGiB: 1,
      cpuUsagePerReplica: 0.15,
      memoryUsagePerReplicaGiB: 0.2,
      qosClass: "Burstable",
      priorityClassName: "system-cluster-critical",
      priority: 2000000000,
    },
  },
  {
    id: "cni-agent",
    name: "cni-agent (DS)",
    kind: "platform",
    replicas: 9,
    cpuPerReplica: 1,
    memoryPerReplicaGiB: 1,
    colorIndex: 8,
    sloTarget: 0.99,
    controller: "DaemonSet",
    resources: {
      namespace: "kube-system",
      cpuLimitPerReplica: 2,
      memoryLimitPerReplicaGiB: 2,
      cpuUsagePerReplica: 0.25,
      memoryUsagePerReplicaGiB: 0.4,
      qosClass: "Burstable",
      priorityClassName: "system-node-critical",
      priority: 2000001000,
    },
  },
  {
    id: "kube-proxy",
    name: "kube-proxy (DS)",
    kind: "platform",
    replicas: 9,
    cpuPerReplica: 1,
    memoryPerReplicaGiB: 1,
    colorIndex: 7,
    sloTarget: 0.99,
    controller: "DaemonSet",
    resources: {
      namespace: "kube-system",
      cpuLimitPerReplica: 2,
      memoryLimitPerReplicaGiB: 2,
      cpuUsagePerReplica: 0.15,
      memoryUsagePerReplicaGiB: 0.25,
      qosClass: "Burstable",
      priorityClassName: "system-node-critical",
      priority: 2000001000,
    },
  },
  {
    id: "node-exporter",
    name: "node-exporter (DS)",
    kind: "platform",
    replicas: 9,
    cpuPerReplica: 1,
    memoryPerReplicaGiB: 1,
    colorIndex: 8,
    sloTarget: 0.99,
    controller: "DaemonSet",
    resources: {
      namespace: "kube-system",
      cpuLimitPerReplica: 2,
      memoryLimitPerReplicaGiB: 2,
      cpuUsagePerReplica: 0.1,
      memoryUsagePerReplicaGiB: 0.2,
      qosClass: "Burstable",
      priorityClassName: "system-node-critical",
      priority: 2000001000,
    },
  },
];

export const KUBERNETES_CAPACITY_CLUSTER: ClusterSpec = withRackNetwork({
  fromVersion: KUBERNETES_CAPACITY_VERSION,
  toVersion: KUBERNETES_CAPACITY_VERSION,
  racks: [
    { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
    { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
    { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
  ],
  machines: [
    // Rack A: cp-0..cp-2 (1U, 8 CPU / 32 GiB allocatable)
    {
      id: "cp-0",
      name: "cp-0",
      role: "control-plane",
      groupId: "control-plane",
      rackId: "rack-a",
      slotU: 28,
      formFactor: "1U",
      model: "1U Gen11-class",
      capacityCpu: 8,
      capacityMemoryGiB: 32,
      joined: true,
    },
    {
      id: "cp-1",
      name: "cp-1",
      role: "control-plane",
      groupId: "control-plane",
      rackId: "rack-a",
      slotU: 24,
      formFactor: "1U",
      model: "1U Gen11-class",
      capacityCpu: 8,
      capacityMemoryGiB: 32,
      joined: true,
    },
    {
      id: "cp-2",
      name: "cp-2",
      role: "control-plane",
      groupId: "control-plane",
      rackId: "rack-a",
      slotU: 20,
      formFactor: "1U",
      model: "1U Gen11-class",
      capacityCpu: 8,
      capacityMemoryGiB: 32,
      joined: true,
    },

    // Rack B: worker-0..worker-2 (2U, 16 CPU / 128 GiB allocatable)
    {
      id: "worker-0",
      name: "worker-0",
      role: "worker",
      groupId: "workers",
      rackId: "rack-b",
      slotU: 28,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
      capacityMemoryGiB: 128,
      joined: true,
    },
    {
      id: "worker-1",
      name: "worker-1",
      role: "worker",
      groupId: "workers",
      rackId: "rack-b",
      slotU: 22,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
      capacityMemoryGiB: 128,
      joined: true,
    },
    {
      id: "worker-2",
      name: "worker-2",
      role: "worker",
      groupId: "workers",
      rackId: "rack-b",
      slotU: 16,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
      capacityMemoryGiB: 128,
      joined: true,
    },

    // Rack C: worker-3..worker-5 (2U, 16 CPU / 128 GiB allocatable)
    {
      id: "worker-3",
      name: "worker-3",
      role: "worker",
      groupId: "workers",
      rackId: "rack-c",
      slotU: 28,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
      capacityMemoryGiB: 128,
      joined: true,
    },
    {
      id: "worker-4",
      name: "worker-4",
      role: "worker",
      groupId: "workers",
      rackId: "rack-c",
      slotU: 22,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
      capacityMemoryGiB: 128,
      joined: true,
    },
    {
      id: "worker-5",
      name: "worker-5",
      role: "worker",
      groupId: "workers",
      rackId: "rack-c",
      slotU: 16,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
      capacityMemoryGiB: 128,
      joined: true,
    },

    // Rack C slot 10: spare worker-6 (racked, cabled to leaf-c1/c2 & mgmt-c, OS + kubeadm 1.37.3 installed, NOT joined)
    {
      id: "worker-6",
      name: "worker-6",
      role: "worker",
      groupId: "workers",
      rackId: "rack-c",
      slotU: 10,
      formFactor: "2U",
      model: "2U Gen11-class",
      capacityCpu: 16,
      capacityMemoryGiB: 128,
      joined: false,
    },
  ],
  groups: [
    { id: "control-plane", name: "Control Plane", maxUnavailable: 1 },
    { id: "workers", name: "Workers", maxUnavailable: 1 },
  ],
  workloads: CAPACITY_WORKLOADS,
});
