import type { LessonDefinition } from "../../core/contracts";
import { KUBERNETES_CAPACITY_CLUSTER } from "./cluster";

export const KUBERNETES_CAPACITY_LESSON: LessonDefinition = {
  id: "kubernetes-capacity",
  title: "When the Cluster Is Full: Kubernetes Capacity & Scheduling",
  platformId: "kubernetes-capacity",
  summary:
    "Diagnose Pending Pods on mostly-idle nodes, join a spare bare-metal worker with kubeadm, " +
    "contain memory leaks with QoS & limits, prioritize critical apps with preemption, enforce ResourceQuotas & LimitRanges, " +
    "coordinate HPA scaling with capacity, and keep N+1 drain headroom.",
  available: true,
  catalog: {
    platform: "Kubernetes",
    activity: "operations",
    level: "Intermediate",
    minutes: 12,
    objectives: [
      "Read FailedScheduling, kubectl top, and kubectl describe node together to see why request-based scheduling rejects Pods on idle nodes",
      "Join a new worker node with kubeadm join after creating a fresh 24h bootstrap token (avoiding --ttl 0 and skipping CA verification)",
      "Use requests, limits, and QoS classes to control kubelet memory-pressure eviction and contain memory leaks via OOMKilled / CrashLoopBackOff",
      "Configure PriorityClasses for preemption without misusing system-cluster-critical or globalDefault",
      "Protect shared clusters with ResourceQuota and LimitRange (reading ReplicaSet FailedCreate events) and coordinate HPA ceilings with N+1 drain headroom",
    ],
    skills: [
      "Requests & limits",
      "Scheduling",
      "QoS & eviction",
      "Priority & preemption",
      "ResourceQuota",
      "HPA",
      "kubeadm join",
    ],
  },
  scenarios: [
    {
      id: "pending-idle-cpus",
      hotkey: "1",
      title: "Pending, but the CPUs are idle",
      summary:
        "Scaling orders-api leaves 3 Pods Pending with Insufficient cpu while kubectl top shows workers ~25% used; right-size over-requested reports-batch.",
    },
    {
      id: "add-a-worker",
      hotkey: "2",
      title: "Add a worker (kubeadm join)",
      summary:
        "Join spare worker-6: hit the 5-minute discovery timeout on the expired install-day token, mint a fresh 24h token, join, and wait for CNI Ready.",
    },
    {
      id: "memory-hog",
      hotkey: "3",
      title: "The memory hog (QoS & eviction)",
      summary:
        "BestEffort image-resizer leaks memory, triggers MemoryPressure and node-pressure eviction while postgres (Guaranteed) stays untouched; contain it with limits.",
    },
    {
      id: "who-gets-to-run",
      hotkey: "4",
      title: "Who gets to run (Priority & preemption)",
      summary:
        "Peak traffic forces payments-api from 2 to 6 on a full cluster; create business-critical and batch-low PriorityClasses so payments preempts reports-batch.",
    },
    {
      id: "noisy-namespace",
      hotkey: "5",
      title: "The noisy namespace (ResourceQuota & LimitRange)",
      summary:
        "Add a ResourceQuota to reports: diagnose ReplicaSet FailedCreate when requests/limits are missing, add a LimitRange, and handle quota ceiling hits.",
    },
    {
      id: "hpa-ceiling",
      hotkey: "6",
      title: "Autoscaling hits the ceiling (HPA)",
      summary:
        "Sale traffic drives web-frontend HPA 3 → 7 → 10 (TooManyReplicas) with Pending Pods; free cluster capacity first before raising maxReplicas.",
    },
    {
      id: "maintenance-no-headroom",
      hotkey: "7",
      title: "Maintenance with no headroom (N+1 drain)",
      summary:
        "Draining worker-4 for a DIMM swap stalls on the web-frontend PDB because replacements stay Pending; make room first, drain cleanly, then uncordon.",
    },
    {
      id: "sale-weekend-challenge",
      hotkey: "8",
      title: "Challenge — the sale weekend",
      summary:
        "Full weekend run: over-requested batch, expired join token, HPA ceiling, memory leak under peak load, and payments priority — keep checkout up.",
    },
  ],
  cluster: KUBERNETES_CAPACITY_CLUSTER,
};

export {
  BASELINE_POD_PLACEMENT,
  CAPACITY_DAEMONSET_WORKLOAD_IDS,
  CAPACITY_EMPTYDIR_WORKLOAD_IDS,
  CAPACITY_WORKLOADS,
  KUBERNETES_CAPACITY_API_ENDPOINT,
  KUBERNETES_CAPACITY_CLUSTER,
  KUBERNETES_CAPACITY_TIMINGS,
  KUBERNETES_CAPACITY_VERSION,
  NODE_SYSTEM_OVERHEAD,
  WORKLOAD_CONTAINER_NAMES,
} from "./cluster";
