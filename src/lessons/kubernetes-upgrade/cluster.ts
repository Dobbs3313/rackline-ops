import type { ClusterSpec, Id } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";

/**
 * Editable defaults for Lesson 3 (Kubernetes kubeadm upgrade on Ubuntu/apt).
 * Verified platform facts live in docs/kubernetes-upgrade-facts.md.
 */

// TODO(facts): Current CoreDNS and etcd versions on 1.35/1.36 clusters are UNCONFIRMED in
// docs/kubernetes-upgrade-facts.md; kept configurable here (1.37.3 targets v1.14.6 and 3.7.0-0 are verified).
export const KUBERNETES_LESSON_VERSIONS = {
  fromVersion: "1.36.7",
  toVersion: "1.37.3",
  skipScenarioFromVersion: "1.35.11",
  skipScenarioValidTarget: "1.36.7",
  skipScenarioEtcdFromVersion: "3.5.21-0",
  skipScenarioCorednsFromVersion: "v1.12.1",
  preReleaseVersion: "1.38.0-rc.0",
  etcdFromVersion: "3.6.0-0",
  etcdToVersion: "3.7.0-0",
  corednsFromVersion: "v1.13.1",
  corednsToVersion: "v1.14.6",
  aptRepoFromMinor: "v1.36",
  aptRepoToMinor: "v1.37",
  aptRepoSkipFromMinor: "v1.35",
  containerRuntime: "containerd://2.0.2",
  osImage: "Ubuntu 24.04.3 LTS",
} as const;

// TODO(facts): Exact step durations are lesson defaults (docs give only bounds: static-Pod wait up
// to 5m0s, etcd availability wait up to 10x15s, health-check Job <=60s, image pull 1-2m, drain retry 5s).
export const KUBERNETES_TIMING_DEFAULTS = {
  terminatingSeconds: 10,
  startingSeconds: 15,
  precheckStepSeconds: 30,
  etcdBackupSeconds: 45,
  repoSwitchSeconds: 30,
  aptUpgradeSeconds: 60,
  kubeadmVersionSeconds: 5,
  upgradePlanSeconds: 30,
  upgradeApplyPreflightSeconds: 60,
  upgradeApplyImagePullSeconds: 90,
  etcdUpgradeSeconds: 90,
  staticPodCp0Seconds: 60,
  staticPodOtherCpSeconds: 45,
  addonUpgradeSeconds: 30,
  upgradeNodeWorkerSeconds: 30,
  drainRetryIntervalSeconds: 5,
  kubeletRestartSeconds: 30,
  uncordonSeconds: 10,
  verifySeconds: 15,
  staticPodTimeoutSeconds: 300, // 5m0s documented default timeout
} as const;

/** Workloads managed as DaemonSets (one pod per node; never evicted by --ignore-daemonsets). */
export const KUBERNETES_DAEMONSET_WORKLOAD_IDS: readonly Id[] = [
  "cni-agent",
  "node-exporter",
  "kube-proxy",
];

/** Workloads whose pods mount an emptyDir scratch volume (require --delete-emptydir-data). */
export const KUBERNETES_EMPTYDIR_WORKLOAD_IDS: readonly Id[] = ["reports-batch"];

/** Namespace lookup for realistic kubectl drain error lines. */
export const KUBERNETES_WORKLOAD_NAMESPACES: Readonly<Record<Id, string>> = {
  "web-frontend": "default",
  "payments-api": "default",
  "orders-api": "default",
  catalog: "default",
  "reports-batch": "default",
  postgres: "default",
  "ingress-nginx": "ingress-nginx",
  coredns: "kube-system",
  "cni-agent": "kube-system",
  "node-exporter": "monitoring",
  "kube-proxy": "kube-system",
};

export const KUBERNETES_UPGRADE_CLUSTER: ClusterSpec = withRackNetwork({
  fromVersion: KUBERNETES_LESSON_VERSIONS.fromVersion,
  toVersion: KUBERNETES_LESSON_VERSIONS.toVersion,
  channel: "pkgs.k8s.io/core:/stable:/v1.37",
  racks: [
    { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
    { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
    { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
  ],
  machines: [
    // Rack A: 3 control-plane 1U servers (stacked etcd, behind an API load balancer)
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
    },

    // Rack B: worker-0..worker-2 (2U servers)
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
    },

    // Rack C: worker-3..worker-5 (2U servers)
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
    },
  ],
  groups: [
    { id: "control-plane", name: "Control Plane", maxUnavailable: 1 },
    { id: "workers", name: "Workers", maxUnavailable: 1 },
  ],
  workloads: [
    {
      id: "web-frontend",
      name: "web-frontend",
      kind: "app",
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
      replicas: 3,
      cpuPerReplica: 2,
      colorIndex: 2,
      sloTarget: 0.99,
    },
    {
      id: "catalog",
      name: "catalog",
      kind: "app",
      replicas: 2,
      cpuPerReplica: 2,
      colorIndex: 3,
      sloTarget: 0.99,
    },
    {
      id: "reports-batch",
      name: "reports-batch",
      kind: "app",
      replicas: 2,
      cpuPerReplica: 2,
      colorIndex: 4,
      sloTarget: 0.95,
    },
    {
      id: "postgres",
      name: "postgres",
      kind: "app",
      replicas: 1,
      cpuPerReplica: 4,
      disruption: { kind: "minAvailable", value: 1 },
      colorIndex: 5,
      sloTarget: 0.9995,
    },
    {
      id: "ingress-nginx",
      name: "ingress-nginx",
      kind: "platform",
      replicas: 2,
      cpuPerReplica: 2,
      colorIndex: 6,
      sloTarget: 0.995,
    },
    {
      id: "coredns",
      name: "coredns",
      kind: "platform",
      replicas: 2,
      cpuPerReplica: 1,
      colorIndex: 7,
      sloTarget: 0.995,
    },
    {
      id: "cni-agent",
      name: "cni-agent (DS)",
      kind: "platform",
      replicas: 9,
      cpuPerReplica: 1,
      colorIndex: 8,
      sloTarget: 0.99,
    },
    {
      id: "node-exporter",
      name: "node-exporter (DS)",
      kind: "platform",
      replicas: 9,
      cpuPerReplica: 1,
      colorIndex: 9,
      sloTarget: 0.99,
    },
    {
      id: "kube-proxy",
      name: "kube-proxy (DS)",
      kind: "platform",
      replicas: 9,
      cpuPerReplica: 1,
      colorIndex: 7,
      sloTarget: 0.99,
    },
  ],
});
