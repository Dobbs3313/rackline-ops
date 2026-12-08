import type { LessonDefinition } from "../../core/contracts";
import { OPENSHIFT_UPGRADE_CLUSTER } from "./cluster";

export const OPENSHIFT_UPGRADE_LESSON: LessonDefinition = {
  id: "openshift-upgrade",
  title: "OpenShift 4.x Cluster Upgrade",
  platformId: "openshift",
  summary:
    "Watch and operate a full bare-metal OpenShift minor upgrade (4.21 → 4.22): CVO runlevels, " +
    "concurrent master and worker pool rollouts, PDB drains, hardware faults, canary pools, and Control Plane Only updates.",
  available: true,
  catalog: {
    platform: "OpenShift",
    activity: "upgrade",
    level: "Introductory",
    minutes: 8,
    objectives: [
      "Run pre-checks: valid channel path without skipping minors, healthy ClusterOperators, unpaused pools, and an etcd backup",
      "Follow CVO manifest extraction and ClusterOperator updates by runlevel, with machine-config updating last",
      "Track concurrent master and worker MachineConfigPool rollouts and why ClusterVersion completes when masters finish",
      "Trace each bare-metal node through cordon, PDB-respecting drain, OS write, reboot, POST, and uncordon",
      "Resolve blocked PDB drains, spare-capacity shortages, failed reboots, and use maxUnavailable, canary, and Control Plane Only rollouts",
    ],
    skills: [
      "ClusterOperators",
      "MachineConfigPools",
      "Drains",
      "PodDisruptionBudgets",
      "Canary pools",
      "Bare-metal POST",
    ],
  },
  scenarios: [
    {
      id: "happy-path",
      hotkey: "1",
      title: "Happy path",
      summary:
        "Clean 4.21.0 → 4.22.24 upgrade. ClusterVersion completes once masters finish while workers keep rolling.",
    },
    {
      id: "pdb-blocks-drain",
      hotkey: "2",
      title: "PDB blocks a drain",
      summary:
        "postgres (1 replica, minAvailable: 1) fires PodDisruptionBudgetAtLimit at pre-check and blocks worker-0 drain until MCCDrainError at 1h.",
    },
    {
      id: "insufficient-capacity",
      hotkey: "3",
      title: "Not enough spare capacity",
      summary:
        "Tight worker CPU causes evicted pods to queue in Pending until rebooting servers return.",
    },
    {
      id: "node-reboot-failure",
      hotkey: "4",
      title: "Node fails after reboot",
      summary:
        "worker-1 suffers a bare-metal POST fault, halting the worker pool in Degraded until repaired.",
    },
    {
      id: "faster-rollout",
      hotkey: "5",
      title: "Faster rollout (maxUnavailable: 2)",
      summary:
        "Update two workers concurrently to cut rollout iterations in half with tighter spare headroom.",
    },
    {
      id: "canary-pool",
      hotkey: "6",
      title: "Canary / paused pool",
      summary:
        "worker-canary (worker-0) updates alongside masters while the main worker pool stays paused, then unpauses.",
    },
    {
      id: "control-plane-only",
      hotkey: "7",
      title: "6b: Control Plane Only (4.20 → 4.22)",
      summary:
        "EUS-to-EUS update: control plane steps 4.20 → 4.21 → 4.22 with workers paused, then workers reboot once straight to 4.22.",
    },
  ],
  cluster: OPENSHIFT_UPGRADE_CLUSTER,
};

export { OPENSHIFT_UPGRADE_CLUSTER, OPENSHIFT_LESSON_TIMING_SETTINGS } from "./cluster";
