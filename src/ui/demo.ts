import type {
  ClusterSnapshot,
  ComponentState,
  LessonDefinition,
  Mode,
  NodeState,
  PhaseInfo,
  PlaybackState,
  PodState,
  RackLayout,
  ScoreReport,
  ServerLayout,
  SimEvent,
  UICallbacks,
  WorkloadSpec,
  WorkloadState,
} from "../core/contracts";
import { createUI } from "./index";
import {
  buildVmStageSnapshots,
  makeVmDebriefReport,
  VM_DEMO_LESSONS,
  VM_STAGE_LABELS,
  vmStageEvents,
  type VmStageId,
} from "./vmDemoMock";

const RACKS: RackLayout[] = [
  { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
  { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
  { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
];

const SERVERS: ServerLayout[] = [
  { id: "cp-0", rackId: "rack-a", slotU: 30, formFactor: "1U", model: "1U Gen11-class" },
  { id: "cp-1", rackId: "rack-a", slotU: 26, formFactor: "1U", model: "1U Gen11-class" },
  { id: "cp-2", rackId: "rack-a", slotU: 22, formFactor: "1U", model: "1U Gen11-class" },
  { id: "worker-0", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U Gen11-class" },
  { id: "worker-1", rackId: "rack-b", slotU: 22, formFactor: "2U", model: "2U Gen11-class" },
  { id: "worker-2", rackId: "rack-b", slotU: 16, formFactor: "2U", model: "2U Gen11-class" },
  { id: "worker-3", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U Gen11-class" },
  { id: "worker-4", rackId: "rack-c", slotU: 22, formFactor: "2U", model: "2U Gen11-class" },
  { id: "worker-5", rackId: "rack-c", slotU: 16, formFactor: "2U", model: "2U Gen11-class" },
];

const WORKLOAD_SPECS: WorkloadSpec[] = [
  {
    id: "web-frontend",
    name: "web-frontend",
    kind: "app",
    replicas: 3,
    cpuPerReplica: 2,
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
    disruption: { kind: "maxUnavailable", value: 1 },
    colorIndex: 1,
    sloTarget: 0.999,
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
    cpuPerReplica: 1,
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
    sloTarget: 0.999,
  },
  {
    id: "router",
    name: "router",
    kind: "platform",
    replicas: 2,
    cpuPerReplica: 1,
    colorIndex: 6,
  },
  {
    id: "image-registry",
    name: "image-registry",
    kind: "platform",
    replicas: 1,
    cpuPerReplica: 2,
    colorIndex: 7,
  },
  {
    id: "prometheus",
    name: "prometheus",
    kind: "platform",
    replicas: 2,
    cpuPerReplica: 2,
    colorIndex: 8,
  },
];

const DEMO_LESSONS: LessonDefinition[] = [
  {
    id: "openshift-4-upgrade",
    title: "OpenShift 4.x Bare-Metal Upgrade",
    platformId: "openshift",
    summary:
      "Operate a minor release upgrade (4.21.0 → 4.22.24) across 3 control-plane and 6 worker bare-metal servers.",
    available: true,
    scenarios: [
      { id: "happy", hotkey: "1", title: "Happy path", summary: "Clean rollout from pre-checks to completion." },
      {
        id: "pdb-block",
        hotkey: "2",
        title: "PDB blocks drain",
        summary: "postgres has 1 replica and minAvailable 1, stalling worker rollout.",
      },
      { id: "low-capacity", hotkey: "3", title: "Low spare capacity", summary: "Evicted workloads queue as Pending." },
      { id: "reboot-fault", hotkey: "4", title: "Reboot hardware fault", summary: "A server fails POST after OS update." },
      { id: "max-unavail-2", hotkey: "5", title: "Faster rollout (maxUnavailable 2)", summary: "Two workers update in parallel." },
      { id: "canary-pool", hotkey: "6", title: "Canary / paused pool", summary: "Canary updates while main pool stays paused." },
    ],
    cluster: {
      fromVersion: "4.21.0",
      toVersion: "4.22.24",
      channel: "stable-4.22",
      racks: RACKS,
      machines: SERVERS.map((s) => ({
        id: s.id,
        name: s.id,
        role: s.id.startsWith("cp-") ? "control-plane" : "worker",
        groupId: s.id.startsWith("cp-") ? "master" : "worker",
        rackId: s.rackId,
        slotU: s.slotU,
        formFactor: s.formFactor,
        model: s.model,
        capacityCpu: s.id.startsWith("cp-") ? 8 : 16,
      })),
      groups: [
        { id: "master", name: "master", maxUnavailable: 1 },
        { id: "worker", name: "worker", maxUnavailable: 1 },
      ],
      workloads: WORKLOAD_SPECS,
    },
  },
  {
    id: "cloudfoundry-bosh",
    title: "Cloud Foundry (BOSH) Stemcell Upgrade",
    platformId: "cloudfoundry",
    summary: "Rolling canary and max_in_flight update across Diego cells with cell evacuation.",
    available: false,
    scenarios: [],
    cluster: {
      fromVersion: "1.12.0",
      toVersion: "1.14.0",
      racks: RACKS,
      machines: [],
      groups: [],
      workloads: [],
    },
  },
  {
    id: "k8s-kubeadm",
    title: "Kubernetes (kubeadm) Cluster Upgrade",
    platformId: "kubernetes",
    summary: "Control-plane upgrade, kubeadm upgrade node, and worker drain workflow.",
    available: false,
    scenarios: [],
    cluster: {
      fromVersion: "1.34.0",
      toVersion: "1.35.1",
      racks: RACKS,
      machines: [],
      groups: [],
      workloads: [],
    },
  },
];

const PHASES: PhaseInfo[] = [
  { id: "pre-checks", label: "Pre-checks" },
  { id: "cvo-resolve", label: "Release Resolve" },
  { id: "operators", label: "Control Plane" },
  { id: "nodes", label: "Node Updates" },
  { id: "complete", label: "Completed" },
];

const VOCAB = {
  node: "Node",
  group: "MachineConfigPool",
  component: "ClusterOperator",
  drain: "Drain",
  disruptionRule: "PodDisruptionBudget",
};

function makeWorkloads(overrides: Partial<Record<string, Partial<WorkloadState>>> = {}): WorkloadState[] {
  return WORKLOAD_SPECS.map((w) => ({
    ...w,
    availableReplicas: w.replicas,
    ...(overrides[w.id] ?? {}),
  }));
}

function makePods(overrides: Partial<Record<string, Partial<PodState>>> = {}): PodState[] {
  const base: PodState[] = [
    { id: "web-0", workloadId: "web-frontend", nodeId: "worker-0", phase: "running" },
    { id: "web-1", workloadId: "web-frontend", nodeId: "worker-2", phase: "running" },
    { id: "web-2", workloadId: "web-frontend", nodeId: "worker-4", phase: "running" },
    { id: "pay-0", workloadId: "payments-api", nodeId: "worker-1", phase: "running" },
    { id: "pay-1", workloadId: "payments-api", nodeId: "worker-5", phase: "running" },
    { id: "ord-0", workloadId: "orders-api", nodeId: "worker-0", phase: "running" },
    { id: "ord-1", workloadId: "orders-api", nodeId: "worker-3", phase: "running" },
    { id: "ord-2", workloadId: "orders-api", nodeId: "worker-5", phase: "running" },
    { id: "cat-0", workloadId: "catalog", nodeId: "worker-2", phase: "running" },
    { id: "cat-1", workloadId: "catalog", nodeId: "worker-4", phase: "running" },
    { id: "rep-0", workloadId: "reports-batch", nodeId: "worker-1", phase: "running" },
    { id: "rep-1", workloadId: "reports-batch", nodeId: "worker-4", phase: "running" },
    { id: "pg-0", workloadId: "postgres", nodeId: "worker-3", phase: "running" },
    { id: "rtr-0", workloadId: "router", nodeId: "worker-0", phase: "running" },
    { id: "rtr-1", workloadId: "router", nodeId: "worker-5", phase: "running" },
    { id: "reg-0", workloadId: "image-registry", nodeId: "worker-2", phase: "running" },
    { id: "prom-0", workloadId: "prometheus", nodeId: "worker-1", phase: "running" },
    { id: "prom-1", workloadId: "prometheus", nodeId: "worker-4", phase: "running" },
  ];
  return base.map((p) => ({ ...p, ...(overrides[p.id] ?? {}) }));
}

function makeComponents(stage: "old" | "operators" | "nodes" | "done"): ComponentState[] {
  const oldVer = "4.21.0";
  const newVer = "4.22.24";
  const v = (updated: boolean) => (updated ? newVer : oldVer);

  return [
    {
      id: "config-operator",
      name: "config-operator",
      group: "Runlevel 10",
      version: v(stage !== "old"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "etcd",
      name: "etcd",
      group: "Runlevel 20",
      version: v(stage !== "old"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "kube-apiserver",
      name: "kube-apiserver",
      group: "Runlevel 20",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: stage === "operators",
      degraded: false,
      message: stage === "operators" ? "Static pod revision 11 rolling out across cp-0..cp-2" : undefined,
    },
    {
      id: "kube-controller-manager",
      name: "kube-controller-manager",
      group: "Runlevel 25",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: stage === "operators",
      degraded: false,
    },
    {
      id: "kube-scheduler",
      name: "kube-scheduler",
      group: "Runlevel 25",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "baremetal",
      name: "baremetal",
      group: "Runlevel 31",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "authentication",
      name: "authentication",
      group: "Runlevel 50",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "ingress",
      name: "ingress",
      group: "Runlevel 50",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "monitoring",
      name: "monitoring",
      group: "Runlevel 50",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "network",
      name: "network",
      group: "Runlevel 70",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "dns",
      name: "dns",
      group: "Runlevel 70",
      version: v(stage === "nodes" || stage === "done"),
      available: true,
      progressing: false,
      degraded: false,
    },
    {
      id: "machine-config",
      name: "machine-config",
      group: "Runlevel 80",
      version: v(stage === "done"),
      available: true,
      progressing: stage === "nodes",
      degraded: false,
      message: stage === "nodes" ? "Rolling out node OS updates by pool maxUnavailable" : undefined,
    },
  ];
}

function makeNodes(overrides: Partial<Record<string, Partial<NodeState>>> = {}, allNew = false): NodeState[] {
  const baseVer = allNew ? "4.22.24" : "4.21.0";
  const nodes: NodeState[] = [
    {
      id: "cp-0",
      name: "cp-0",
      role: "control-plane",
      groupId: "master",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 8,
      allocatedCpu: 4,
    },
    {
      id: "cp-1",
      name: "cp-1",
      role: "control-plane",
      groupId: "master",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 8,
      allocatedCpu: 4,
    },
    {
      id: "cp-2",
      name: "cp-2",
      role: "control-plane",
      groupId: "master",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 8,
      allocatedCpu: 4,
    },
    {
      id: "worker-0",
      name: "worker-0",
      role: "worker",
      groupId: "worker",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 16,
      allocatedCpu: 6,
    },
    {
      id: "worker-1",
      name: "worker-1",
      role: "worker",
      groupId: "worker",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 16,
      allocatedCpu: 6,
    },
    {
      id: "worker-2",
      name: "worker-2",
      role: "worker",
      groupId: "worker",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 16,
      allocatedCpu: 5,
    },
    {
      id: "worker-3",
      name: "worker-3",
      role: "worker",
      groupId: "worker",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 16,
      allocatedCpu: 6,
    },
    {
      id: "worker-4",
      name: "worker-4",
      role: "worker",
      groupId: "worker",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 16,
      allocatedCpu: 5,
    },
    {
      id: "worker-5",
      name: "worker-5",
      role: "worker",
      groupId: "worker",
      lifecycle: "ready",
      schedulable: true,
      version: baseVer,
      power: "on",
      healthLed: "green",
      capacityCpu: 16,
      allocatedCpu: 5,
    },
  ];
  return nodes.map((n) => ({ ...n, ...(overrides[n.id] ?? {}) }));
}

function buildStageSnapshots(): {
  prechecks: ClusterSnapshot;
  operators: ClusterSnapshot;
  draining: ClusterSnapshot;
  blocked: ClusterSnapshot;
  completed: ClusterSnapshot;
} {
  const baseDatacenter = { racks: RACKS, servers: SERVERS };

  const prechecks: ClusterSnapshot = {
    simSeconds: 45,
    platformId: "openshift",
    platformName: "OpenShift",
    vocabulary: VOCAB,
    fromVersion: "4.21.0",
    toVersion: "4.22.24",
    clusterVersion: "4.21.0",
    phases: PHASES,
    currentPhaseId: "pre-checks",
    overallProgress: 0.06,
    finished: false,
    stalled: false,
    datacenter: baseDatacenter,
    nodes: makeNodes(),
    workloads: makeWorkloads(),
    pods: makePods(),
    components: makeComponents("old"),
    groups: [
      {
        id: "master",
        name: "master",
        nodeIds: ["cp-0", "cp-1", "cp-2"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 0,
        updatingCount: 0,
        degradedCount: 0,
      },
      {
        id: "worker",
        name: "worker",
        nodeIds: ["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 0,
        updatingCount: 0,
        degradedCount: 0,
      },
    ],
    alerts: [],
    caption: {
      title: "1. Running Pre-checks Before Starting the Upgrade",
      body: "Verifying channel stable-4.22 allows 4.21.0 → 4.22.24 without skipping a minor version, confirming all operators are healthy, pools are unpaused, and an etcd backup is recorded.",
      term: {
        word: "OSUS Update Graph",
        meaning: "Map of validated upgrade edges between OpenShift releases; multi-minor jumps are blocked by ClusterVersionGiantHop.",
      },
    },
  };

  const operators: ClusterSnapshot = {
    ...prechecks,
    simSeconds: 1840,
    currentPhaseId: "operators",
    overallProgress: 0.34,
    components: makeComponents("operators"),
    caption: {
      title: "2. Updating Control Plane Components by Runlevel",
      body: "The Cluster Version Operator applies manifests by runlevel. Operators in the same runlevel update in parallel while waiting for lower runlevels to finish.",
      term: {
        word: "Runlevel",
        meaning: "Dependency wave controlling operator update order: config-operator (10), etcd & kube-apiserver (20), ..., machine-config last (80).",
      },
    },
  };

  const draining: ClusterSnapshot = {
    ...prechecks,
    simSeconds: 3120,
    currentPhaseId: "nodes",
    overallProgress: 0.56,
    components: makeComponents("nodes"),
    nodes: makeNodes({
      "cp-0": { version: "4.22.24" },
      "cp-1": { lifecycle: "updating", schedulable: false, targetVersion: "4.22.24", progress: 0.68, healthLed: "amber" },
      "worker-0": { version: "4.22.24" },
      "worker-1": {
        lifecycle: "draining",
        schedulable: false,
        targetVersion: "4.22.24",
        progress: 0.45,
        healthLed: "amber",
        allocatedCpu: 2,
      },
    }),
    pods: makePods({
      "pay-0": { nodeId: "worker-4" },
      "rep-0": { nodeId: "worker-2", phase: "terminating" },
      "prom-0": { nodeId: "worker-0" },
    }),
    groups: [
      {
        id: "master",
        name: "master",
        nodeIds: ["cp-0", "cp-1", "cp-2"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 1,
        updatingCount: 1,
        degradedCount: 0,
      },
      {
        id: "worker",
        name: "worker",
        nodeIds: ["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 1,
        updatingCount: 1,
        degradedCount: 0,
      },
    ],
    caption: {
      title: "3. Master and Worker Pools Roll Out Concurrently",
      body: "Both pools update at the same time (limited by maxUnavailable: 1). worker-1 is cordoned and draining workloads before writing the new OS image and rebooting.",
      term: {
        word: "Cordon & Drain",
        meaning: "Cordon blocks new pods from scheduling; drain safely evicts running pods while respecting PodDisruptionBudgets.",
      },
    },
  };

  const blocked: ClusterSnapshot = {
    ...prechecks,
    simSeconds: 6780,
    clusterVersion: "4.22.24",
    currentPhaseId: "nodes",
    overallProgress: 0.72,
    stalled: true,
    components: makeComponents("done"),
    nodes: makeNodes({
      "cp-0": { version: "4.22.24" },
      "cp-1": { version: "4.22.24" },
      "cp-2": { version: "4.22.24" },
      "worker-0": { version: "4.22.24" },
      "worker-1": { version: "4.22.24" },
      "worker-2": { version: "4.22.24" },
      "worker-3": {
        lifecycle: "draining",
        schedulable: false,
        targetVersion: "4.22.24",
        progress: 0.15,
        healthLed: "amber",
        allocatedCpu: 4,
      },
    }),
    pods: makePods({
      "ord-1": { nodeId: "worker-0" },
    }),
    groups: [
      {
        id: "master",
        name: "master",
        nodeIds: ["cp-0", "cp-1", "cp-2"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 3,
        updatingCount: 0,
        degradedCount: 0,
      },
      {
        id: "worker",
        name: "worker",
        nodeIds: ["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 3,
        updatingCount: 1,
        degradedCount: 1,
      },
    ],
    alerts: [
      {
        id: "alert-pdb",
        name: "PodDisruptionBudgetAtLimit",
        severity: "warning",
        message: "postgres PodDisruptionBudget has 0 disruptions allowed (1/1 minAvailable).",
        firedAtSimSeconds: 3180,
        nodeId: "worker-3",
      },
      {
        id: "alert-mcc",
        name: "MCCDrainError",
        severity: "warning",
        message: "drain exceeded timeout: 1h0m0s on worker-3. Will continue to retry.",
        firedAtSimSeconds: 6480,
        nodeId: "worker-3",
      },
    ],
    caption: {
      title: "4. Blocked Drain on worker-3 (Master Already Completed!)",
      body: "ClusterVersion now reports 4.22.24 because master is updated, while worker-3 has retried draining postgres for over an hour and marked the worker pool Degraded.",
      term: {
        word: "PodDisruptionBudget (PDB)",
        meaning: "Limits voluntary pod evictions. With 1 replica and minAvailable: 1, no eviction is allowed until scaled or relaxed.",
      },
    },
    pendingDecision: {
      id: "resolve-postgres-drain",
      prompt: "worker-3 drain is blocked by postgres (1 replica, PDB minAvailable: 1). Choose how to proceed:",
      options: [
        {
          id: "scale-postgres",
          label: "Scale postgres to 2 replicas",
          detail: "Satisfies minAvailable: 1 while draining worker-3. Keeps postgres available with zero SLO impact.",
        },
        {
          id: "relax-pdb",
          label: "Temporarily set PDB minAvailable to 0",
          detail: "Runbook fallback when scaling isn't possible. Unblocks drain immediately but causes a brief postgres outage.",
        },
      ],
    },
  };

  const completed: ClusterSnapshot = {
    ...prechecks,
    simSeconds: 7620,
    clusterVersion: "4.22.24",
    currentPhaseId: "complete",
    overallProgress: 1,
    finished: true,
    stalled: false,
    components: makeComponents("done"),
    nodes: makeNodes({}, true),
    pods: makePods(),
    groups: [
      {
        id: "master",
        name: "master",
        nodeIds: ["cp-0", "cp-1", "cp-2"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 3,
        updatingCount: 0,
        degradedCount: 0,
      },
      {
        id: "worker",
        name: "worker",
        nodeIds: ["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 6,
        updatingCount: 0,
        degradedCount: 0,
      },
    ],
    alerts: [],
    caption: {
      title: "5. Cluster Upgrade Completed on 4.22.24",
      body: "Every control-plane component and all 9 bare-metal nodes are Ready on 4.22.24. All workloads remain healthy.",
    },
  };

  return { prechecks, operators, draining, blocked, completed };
}

function makeDebriefReport(chosenOption: "scale-postgres" | "relax-pdb"): ScoreReport {
  const relaxed = chosenOption === "relax-pdb";
  return {
    availabilityByWorkload: {
      "web-frontend": 1.0,
      "payments-api": 1.0,
      "orders-api": 0.996,
      catalog: 1.0,
      "reports-batch": 0.97,
      postgres: relaxed ? 0.988 : 1.0,
      router: 1.0,
      "image-registry": 0.995,
      prometheus: 1.0,
    },
    sloMet: {
      "web-frontend": true,
      "payments-api": true,
      "orders-api": true,
      catalog: true,
      "reports-batch": true,
      postgres: !relaxed,
      router: true,
      "image-registry": true,
      prometheus: true,
    },
    durationSimSeconds: 7620,
    mistakes: relaxed
      ? [
          {
            decisionId: "resolve-postgres-drain",
            note: "Setting PDB minAvailable to 0 allowed evicting the sole postgres pod, causing a brief outage and missing its 99.90% SLO.",
          },
        ]
      : [],
    total: relaxed ? 84 : 98,
    debrief: [
      {
        title: "ClusterVersion vs Worker Completion",
        body: "ClusterVersion reported 4.22.24 as soon as the master pool updated, even while worker-3 was still stalled.",
      },
      {
        title: "Handling PDB Drain Blocks",
        body: "Scaling a single-replica app to 2 satisfies minAvailable: 1 without downtime; lowering PDB to 0 is the emergency runbook fallback.",
      },
    ],
  };
}

type StageId = 0 | 1 | 2 | 3 | 4 | 5 | 6;

const STAGE_LABELS: readonly { id: StageId; label: string }[] = [
  { id: 0, label: "0 Title" },
  { id: 1, label: "1 Pre-checks" },
  { id: 2, label: "2 Operators" },
  { id: 3, label: "3 Draining" },
  { id: 4, label: "4 Blocked+Decision" },
  { id: 5, label: "5 Complete" },
  { id: 6, label: "6 Debrief" },
];

const uiRoot = document.getElementById("ui-root")!;
const mockBtnEls = [...document.querySelectorAll<HTMLButtonElement>("[data-demo-mock]")];
const stageButtonsWrap = document.getElementById("demo-stage-buttons")!;
const modeBtn = document.getElementById("demo-mode-btn") as HTMLButtonElement;
const autoCycleBtn = document.getElementById("demo-autocycle-btn") as HTMLButtonElement;
const callbackLogEl = document.getElementById("demo-callback-log")!;

type MockKind = "baremetal" | "vm";
const params = new URLSearchParams(window.location.search);
let activeMock: MockKind = params.get("mock") === "vm" ? "vm" : "baremetal";

const snapshots = buildStageSnapshots();
const vmSnapshots = buildVmStageSnapshots();
let currentStage: StageId = 0;
let activeMode: Mode =
  params.get("mode") === "walkthrough"
    ? "walkthrough"
    : params.get("mode") === "challenge"
      ? "challenge"
      : activeMock === "vm"
        ? "walkthrough"
        : "challenge";
let activeScenarioId = activeMock === "vm" ? "cell-rep-fail" : "pdb-block";
let chosenFix: "scale-postgres" | "relax-pdb" = "scale-postgres";
let vmRemediated = true;
let autoCycle = false;
let cycleTimer: number | null = null;
let playTimer: number | null = null;
const playback: PlaybackState = {
  playing: false,
  speed: 60,
  captionsOn: true,
  autoFollow: true,
};

function stopPlayTimer(): void {
  if (playTimer !== null) {
    window.clearInterval(playTimer);
    playTimer = null;
  }
}

function syncPlayTimer(): void {
  stopPlayTimer();
  if (!playback.playing) return;
  const intervalMs = playback.speed >= 60 ? 1800 : 2800;
  playTimer = window.setInterval(() => {
    if (currentStage === 1 || currentStage === 2) {
      showStage((currentStage + 1) as StageId);
    } else if (currentStage === 3) {
      showStage(4);
      playback.playing = false;
      stopPlayTimer();
      const snap = currentRunSnapshot();
      if (snap) ui.update(snap, playback);
    } else if (currentStage === 5 && activeMode === "challenge") {
      playback.playing = false;
      stopPlayTimer();
      showStage(6);
    } else {
      playback.playing = false;
      stopPlayTimer();
      const snap = currentRunSnapshot();
      if (snap) ui.update(snap, playback);
    }
  }, intervalMs);
}

const stageBtnMap = new Map<StageId, HTMLButtonElement>();

function logCallback(msg: string): void {
  callbackLogEl.textContent = `Last callback: ${msg}`;
}

function syncDemoButtons(): void {
  for (const btn of mockBtnEls) {
    btn.classList.toggle("demo-btn-active", btn.dataset["demoMock"] === activeMock);
  }
  const labels = activeMock === "vm" ? VM_STAGE_LABELS : STAGE_LABELS;
  for (const [id, btn] of stageBtnMap.entries()) {
    const match = labels.find((item) => item.id === id);
    if (match) btn.textContent = match.label;
    btn.classList.toggle("demo-btn-active", id === currentStage);
  }
  modeBtn.textContent = `Mode: ${activeMode === "walkthrough" ? "Walkthrough" : "Challenge"}`;
  autoCycleBtn.textContent = autoCycle ? "Auto-cycle: On" : "Auto-cycle: Off";
  autoCycleBtn.classList.toggle("demo-btn-active", autoCycle);
}

function showStage(stage: StageId): void {
  currentStage = stage;
  syncDemoButtons();

  if (activeMock === "vm") {
    const vmLesson = VM_DEMO_LESSONS[0]!;
    if (stage === 0) {
      ui.showTitle(VM_DEMO_LESSONS);
      return;
    }
    if (stage === 6) {
      ui.startRun(vmLesson, activeMode, activeScenarioId);
      ui.update(vmSnapshots.completed, playback);
      ui.showDebrief(makeVmDebriefReport(vmRemediated));
      return;
    }

    ui.startRun(vmLesson, activeMode, activeScenarioId);
    let snap = vmSnapshots.opsman;
    if (stage === 2) snap = vmSnapshots.canary;
    else if (stage === 3) snap = vmSnapshots.rolling;
    else if (stage === 4) snap = vmSnapshots.failed;
    else if (stage === 5) snap = vmSnapshots.completed;

    ui.handleEvents(vmStageEvents(stage as VmStageId));
    ui.update(snap, playback);
    return;
  }

  const lesson = DEMO_LESSONS[0]!;
  if (stage === 0) {
    ui.showTitle(DEMO_LESSONS);
    return;
  }

  if (stage === 6) {
    ui.startRun(lesson, activeMode, activeScenarioId);
    ui.update(snapshots.completed, playback);
    ui.showDebrief(makeDebriefReport(chosenFix));
    return;
  }

  ui.startRun(lesson, activeMode, activeScenarioId);
  const events: SimEvent[] = [];
  let snap: ClusterSnapshot = snapshots.prechecks;

  if (stage === 1) {
    snap = snapshots.prechecks;
    events.push({ type: "phase-changed", at: 45, phaseId: "pre-checks" });
  } else if (stage === 2) {
    snap = snapshots.operators;
    events.push({ type: "component-updated", at: 1840, componentId: "etcd", version: "4.22.24" });
  } else if (stage === 3) {
    snap = snapshots.draining;
    events.push({ type: "node-lifecycle", at: 3120, nodeId: "worker-1", from: "cordoned", to: "draining" });
  } else if (stage === 4) {
    snap = snapshots.blocked;
    events.push(
      { type: "alert-fired", at: 6480, alert: snapshots.blocked.alerts[1]! },
      { type: "decision-required", at: 6780, decision: snapshots.blocked.pendingDecision! },
    );
  } else if (stage === 5) {
    snap = snapshots.completed;
    events.push({ type: "finished", at: 7620, success: true });
  }

  ui.handleEvents(events);
  ui.update(snap, playback);
}

function currentRunSnapshot(): ClusterSnapshot | null {
  if (activeMock === "vm") {
    switch (currentStage) {
      case 1:
        return vmSnapshots.opsman;
      case 2:
        return vmSnapshots.canary;
      case 3:
        return vmSnapshots.rolling;
      case 4:
        return vmSnapshots.failed;
      case 5:
        return vmSnapshots.completed;
      default:
        return null;
    }
  }
  switch (currentStage) {
    case 1:
      return snapshots.prechecks;
    case 2:
      return snapshots.operators;
    case 3:
      return snapshots.draining;
    case 4:
      return snapshots.blocked;
    case 5:
      return snapshots.completed;
    default:
      return null;
  }
}

const callbacks: UICallbacks = {
  onStartLesson(lessonId, mode, scenarioId) {
    activeMode = mode;
    activeScenarioId = scenarioId;
    logCallback(`onStartLesson(${lessonId}, ${mode}, ${scenarioId})`);
    showStage(1);
  },
  onExitToTitle() {
    playback.playing = false;
    stopPlayTimer();
    logCallback("onExitToTitle()");
    showStage(0);
  },
  onPlayPause() {
    playback.playing = !playback.playing;
    syncPlayTimer();
    logCallback(`onPlayPause() -> playing=${playback.playing}`);
    const snap = currentRunSnapshot();
    if (snap) ui.update(snap, playback);
  },
  onNextStep() {
    logCallback("onNextStep()");
    if (currentStage < 6) {
      showStage((currentStage + 1) as StageId);
    } else {
      showStage(1);
    }
  },
  onSetSpeed(speed) {
    playback.speed = speed;
    syncPlayTimer();
    logCallback(`onSetSpeed(${speed})`);
    const snap = currentRunSnapshot();
    if (snap) ui.update(snap, playback);
  },
  onRestart() {
    playback.playing = false;
    stopPlayTimer();
    logCallback("onRestart()");
    showStage(1);
  },
  onSelectScenario(scenarioId) {
    activeScenarioId = scenarioId;
    logCallback(`onSelectScenario(${scenarioId})`);
    showStage(1);
  },
  onAction(action) {
    logCallback(`onAction(${action.decisionId} -> ${action.optionId})`);
    chosenFix = action.optionId === "relax-pdb" ? "relax-pdb" : "scale-postgres";
    vmRemediated = action.optionId === "recreate-cell";
    showStage(5);
  },
  onCameraPreset(preset) {
    logCallback(`onCameraPreset(${preset})`);
  },
  onToggleAutoFollow() {
    playback.autoFollow = !playback.autoFollow;
    logCallback(`onToggleAutoFollow() -> ${playback.autoFollow}`);
    const snap = currentRunSnapshot();
    if (snap) ui.update(snap, playback);
  },
  onToggleCaptions() {
    playback.captionsOn = !playback.captionsOn;
    logCallback(`onToggleCaptions() -> ${playback.captionsOn}`);
    const snap = currentRunSnapshot();
    if (snap) ui.update(snap, playback);
  },
};

const ui = createUI(uiRoot, callbacks);

for (const btn of mockBtnEls) {
  btn.addEventListener("click", () => {
    const nextMock = btn.dataset["demoMock"] as MockKind | undefined;
    if (!nextMock || nextMock === activeMock) return;
    activeMock = nextMock;
    activeScenarioId = activeMock === "vm" ? "cell-rep-fail" : "pdb-block";
    activeMode = activeMock === "vm" ? "walkthrough" : "challenge";
    logCallback(`switchMock(${activeMock})`);
    showStage(currentStage);
  });
}

modeBtn.addEventListener("click", () => {
  activeMode = activeMode === "walkthrough" ? "challenge" : "walkthrough";
  logCallback(`toggleMode(${activeMode})`);
  showStage(currentStage);
});

for (const item of STAGE_LABELS) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "demo-btn";
  btn.textContent = item.label;
  btn.addEventListener("click", () => showStage(item.id));
  stageBtnMap.set(item.id, btn);
  stageButtonsWrap.appendChild(btn);
}

autoCycleBtn.addEventListener("click", () => {
  autoCycle = !autoCycle;
  if (autoCycle) {
    cycleTimer = window.setInterval(() => {
      const next = ((currentStage + 1) % 7) as StageId;
      showStage(next);
    }, 3000);
  } else if (cycleTimer !== null) {
    window.clearInterval(cycleTimer);
    cycleTimer = null;
  }
  syncDemoButtons();
});

const rawStage = params.get("stage");
const initialStageNum = rawStage !== null ? Number(rawStage) : 0;
const initialStage: StageId =
  Number.isInteger(initialStageNum) && initialStageNum >= 0 && initialStageNum <= 6
    ? (initialStageNum as StageId)
    : 0;

showStage(initialStage);
