import type {
  ClusterSnapshot,
  ComponentState,
  LessonDefinition,
  LogLine,
  NodeState,
  PhaseInfo,
  PodState,
  RackLayout,
  ScoreReport,
  ServerLayout,
  SimEvent,
  UpdateGroupState,
  WorkloadSpec,
  WorkloadState,
} from "../core/contracts";

const VM_RACKS: RackLayout[] = [
  { id: "rack-a", label: "Rack A", zone: "z1", floorIndex: 0, heightU: 42 },
  { id: "rack-b", label: "Rack B", zone: "z2", floorIndex: 1, heightU: 42 },
  { id: "rack-c", label: "Rack C", zone: "z3", floorIndex: 2, heightU: 42 },
];

const VM_SERVERS: ServerLayout[] = [
  { id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U vSphere Host", zone: "z1" },
  { id: "esxi-a2", name: "esxi-a2", rackId: "rack-a", slotU: 14, formFactor: "2U", model: "2U vSphere Host", zone: "z1" },
  { id: "esxi-b1", name: "esxi-b1", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U vSphere Host", zone: "z2" },
  { id: "esxi-b2", name: "esxi-b2", rackId: "rack-b", slotU: 14, formFactor: "2U", model: "2U vSphere Host", zone: "z2" },
  { id: "esxi-c1", name: "esxi-c1", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U vSphere Host", zone: "z3" },
  { id: "esxi-c2", name: "esxi-c2", rackId: "rack-c", slotU: 14, formFactor: "2U", model: "2U vSphere Host", zone: "z3" },
];

const VM_WORKLOAD_SPECS: WorkloadSpec[] = [
  { id: "storefront", name: "storefront", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 0, sloTarget: 0.999 },
  { id: "payments", name: "payments", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 1, sloTarget: 0.999 },
  { id: "orders", name: "orders", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 2, sloTarget: 0.99 },
  { id: "catalog", name: "catalog", kind: "app", replicas: 2, cpuPerReplica: 1, colorIndex: 3, sloTarget: 0.99 },
  { id: "legacy-billing", name: "legacy-billing", kind: "app", replicas: 2, cpuPerReplica: 4, colorIndex: 7, sloTarget: 0.995 },
  { id: "gorouter", name: "gorouter", kind: "platform", replicas: 3, cpuPerReplica: 1, colorIndex: 6, sloTarget: 0.999 },
];

export const VM_DEMO_LESSONS: LessonDefinition[] = [
  {
    id: "cloudfoundry-upgrade",
    title: "Cloud Foundry (BOSH & Ops Manager) Stemcell Upgrade",
    platformId: "cloudfoundry",
    summary:
      "Execute Apply Changes across 6 zoned vSphere hosts (z1–z3) and 14 VMs including canary Diego cells with app evacuation.",
    available: true,
    scenarios: [
      { id: "happy", hotkey: "1", title: "Apply Changes happy path", summary: "Ops Manager -> BOSH Director -> Canary z1 -> z2/z3 rollout." },
      { id: "cell-rep-fail", hotkey: "2", title: "Canary Diego cell rep failure", summary: "diego_cell/3 fails starting rep and pauses deployment." },
      { id: "low-memory", hotkey: "3", title: "AZ evacuation memory pressure", summary: "Evacuated app instances await free cell capacity." },
    ],
    cluster: {
      fromVersion: "10.4.11",
      toVersion: "11.0.5",
      channel: "Jammy 1.9073",
      racks: VM_RACKS,
      hosts: VM_SERVERS.map((s) => ({
        id: s.id,
        name: s.name!,
        rackId: s.rackId,
        slotU: s.slotU,
        formFactor: s.formFactor,
        model: s.model,
        zone: s.zone,
      })),
      machines: [
        { id: "om-0", name: "ops-manager/0", role: "control-plane", groupId: "ops-manager", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 8, hostServerId: "esxi-a1", zone: "z1" },
        { id: "director-0", name: "director/0", role: "control-plane", groupId: "bosh-director", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 8, hostServerId: "esxi-a1", zone: "z1" },
        { id: "cc-0", name: "cloud_ctrl/0", role: "control-plane", groupId: "control-plane", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 8, hostServerId: "esxi-a1", zone: "z1" },
        { id: "router-0", name: "router/0", role: "infra", groupId: "router", rackId: "rack-a", slotU: 14, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 4, hostServerId: "esxi-a2", zone: "z1" },
        { id: "cell-0", name: "diego_cell/0", role: "worker", groupId: "diego_cell", rackId: "rack-a", slotU: 14, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 16, hostServerId: "esxi-a2", zone: "z1" },
        { id: "uaa-0", name: "uaa/0", role: "infra", groupId: "control-plane", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 4, hostServerId: "esxi-b1", zone: "z2" },
        { id: "cell-1", name: "diego_cell/1", role: "worker", groupId: "diego_cell", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 16, hostServerId: "esxi-b1", zone: "z2" },
        { id: "cell-2", name: "diego_cell/2", role: "worker", groupId: "diego_cell", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 16, hostServerId: "esxi-b1", zone: "z2" },
        { id: "router-1", name: "router/1", role: "infra", groupId: "router", rackId: "rack-b", slotU: 14, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 4, hostServerId: "esxi-b2", zone: "z2" },
        { id: "cell-3", name: "diego_cell/3", role: "worker", groupId: "diego_cell", rackId: "rack-b", slotU: 14, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 16, hostServerId: "esxi-b2", zone: "z2" },
        { id: "diego-db-0", name: "diego_db/0", role: "control-plane", groupId: "control-plane", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 8, hostServerId: "esxi-c1", zone: "z3" },
        { id: "cell-4", name: "diego_cell/4", role: "worker", groupId: "diego_cell", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 16, hostServerId: "esxi-c1", zone: "z3" },
        { id: "mysql-0", name: "mysql/0", role: "infra", groupId: "mysql", rackId: "rack-c", slotU: 14, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 8, hostServerId: "esxi-c2", zone: "z3" },
        { id: "cell-5", name: "diego_cell/5", role: "worker", groupId: "diego_cell", rackId: "rack-c", slotU: 14, formFactor: "2U", model: "2U vSphere Host", capacityCpu: 16, hostServerId: "esxi-c2", zone: "z3" },
      ],
      groups: [
        { id: "ops-manager", name: "ops-manager", maxUnavailable: 1 },
        { id: "bosh-director", name: "bosh-director", maxUnavailable: 1 },
        { id: "control-plane", name: "control-plane", maxUnavailable: 1 },
        { id: "router", name: "router", maxUnavailable: 1 },
        { id: "mysql", name: "mysql", maxUnavailable: 1 },
        { id: "diego_cell", name: "diego_cell", maxUnavailable: 2 },
      ],
      workloads: VM_WORKLOAD_SPECS,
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
      toVersion: "1.35.0",
      racks: VM_RACKS,
      machines: [
        { id: "hidden-m1", name: "m1", role: "worker", groupId: "w", rackId: "rack-a", slotU: 14, formFactor: "2U", model: "2U", capacityCpu: 8 },
      ],
      groups: [],
      workloads: [],
    },
  },
];

export type VmStageId = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const VM_STAGE_LABELS: readonly { id: VmStageId; label: string }[] = [
  { id: 0, label: "0 Title" },
  { id: 1, label: "1 OpsMgr & Director" },
  { id: 2, label: "2 Canary Drain" },
  { id: 3, label: "3 Zone z2 Roll" },
  { id: 4, label: "4 Failed VM + Log" },
  { id: 5, label: "5 Complete" },
  { id: 6, label: "6 Debrief" },
];

const PHASES: PhaseInfo[] = [
  { id: "ops-manager", label: "Ops Manager" },
  { id: "bosh-director", label: "BOSH Director" },
  { id: "canaries", label: "Canaries (z1)" },
  { id: "diego-rollout", label: "AZ Rollout (z2–z3)" },
  { id: "complete", label: "Complete" },
];

const VOCAB = {
  node: "VM",
  group: "Instance group",
  component: "Tile",
  drain: "Drain",
  disruptionRule: "none (Diego evacuation)",
  host: "vSphere host",
  workloadInstance: "App instance",
  operation: "Apply Changes",
};

function makeComponents(progressIdx: number): ComponentState[] {
  const omDone = progressIdx >= 1;
  const dirDone = progressIdx >= 2;
  const earDone = progressIdx >= 5;
  return [
    { id: "opsman", name: "Ops Manager", group: "Foundation", version: omDone ? "11.0.4" : "3.3.11", available: true, progressing: progressIdx === 1, degraded: false },
    { id: "director", name: "BOSH Director", group: "Foundation", version: dirDone ? "11.0.5" : "10.4.11", available: true, progressing: progressIdx === 1, degraded: false },
    { id: "tas", name: "Elastic Application Runtime", group: "Tiles", version: earDone ? "11.0.5" : "10.4.11", available: true, progressing: progressIdx >= 2 && progressIdx < 5, degraded: progressIdx === 4 },
    { id: "healthwatch", name: "Healthwatch Exporter", group: "Tiles", version: earDone ? "11.0.5" : "10.4.11", available: true, progressing: progressIdx === 4, degraded: false },
  ];
}

function makeBaseNodes(): NodeState[] {
  return VM_DEMO_LESSONS[0]!.cluster.machines.map((m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    groupId: m.groupId,
    lifecycle: "ready",
    schedulable: m.role === "worker",
    version: m.id === "om-0" ? "3.3.11" : "10.4.11",
    targetVersion: m.id === "om-0" ? "11.0.4" : "11.0.5",
    power: "on",
    healthLed: "green",
    capacityCpu: m.capacityCpu,
    allocatedCpu: m.role === "worker" ? 8 : 4,
    hostServerId: m.hostServerId,
    zone: m.zone,
    activity: "running",
  }));
}

function cloneNodes(patchById: Record<string, Partial<NodeState>>): NodeState[] {
  return makeBaseNodes().map((n) => ({
    ...n,
    ...(patchById[n.id] ?? {}),
  }));
}

function makeWorkloads(overrides: Partial<Record<string, number>> = {}): WorkloadState[] {
  return VM_WORKLOAD_SPECS.map((w) => ({
    ...w,
    availableReplicas: overrides[w.id] ?? w.replicas,
  }));
}

function makeBasePods(): PodState[] {
  return [
    { id: "storefront-0", workloadId: "storefront", nodeId: "cell-0", phase: "running" },
    { id: "storefront-1", workloadId: "storefront", nodeId: "cell-1", phase: "running" },
    { id: "storefront-2", workloadId: "storefront", nodeId: "cell-4", phase: "running" },
    { id: "payments-0", workloadId: "payments", nodeId: "cell-0", phase: "running" },
    { id: "payments-1", workloadId: "payments", nodeId: "cell-2", phase: "running" },
    { id: "payments-2", workloadId: "payments", nodeId: "cell-5", phase: "running" },
    { id: "orders-0", workloadId: "orders", nodeId: "cell-1", phase: "running" },
    { id: "orders-1", workloadId: "orders", nodeId: "cell-3", phase: "running" },
    { id: "orders-2", workloadId: "orders", nodeId: "cell-5", phase: "running" },
    { id: "catalog-0", workloadId: "catalog", nodeId: "cell-2", phase: "running" },
    { id: "catalog-1", workloadId: "catalog", nodeId: "cell-4", phase: "running" },
    { id: "billing-0", workloadId: "legacy-billing", nodeId: "cell-0", phase: "running" },
    { id: "billing-1", workloadId: "legacy-billing", nodeId: "cell-3", phase: "running" },
    { id: "gorouter-0", workloadId: "gorouter", nodeId: "router-0", phase: "running" },
    { id: "gorouter-1", workloadId: "gorouter", nodeId: "router-1", phase: "running" },
  ];
}

export function buildVmStageSnapshots(): Record<"opsman" | "canary" | "rolling" | "failed" | "completed", ClusterSnapshot> {
  const mkGroups = (
    nodes: NodeState[],
    overrides: Partial<Record<string, Partial<UpdateGroupState>>>,
  ): UpdateGroupState[] => {
    const specs: Array<{
      id: string;
      name: string;
      maxUnavailable: number;
      order: number;
      canaries?: number;
      serial?: boolean;
      phase: UpdateGroupState["phase"];
      currentZone?: string;
    }> = [
      { id: "ops-manager", name: "ops-manager", maxUnavailable: 1, order: 1, canaries: 0, serial: true, phase: "done", currentZone: "z1" },
      { id: "bosh-director", name: "bosh-director", maxUnavailable: 1, order: 2, canaries: 0, serial: true, phase: "done", currentZone: "z1" },
      { id: "control-plane", name: "control-plane", maxUnavailable: 1, order: 3, canaries: 1, serial: true, phase: "waiting" },
      { id: "router", name: "router", maxUnavailable: 1, order: 4, canaries: 1, serial: false, phase: "waiting" },
      { id: "mysql", name: "mysql", maxUnavailable: 1, order: 5, canaries: 0, serial: true, phase: "waiting" },
      { id: "diego_cell", name: "diego_cell", maxUnavailable: 3, order: 6, canaries: 1, serial: false, phase: "waiting" },
    ];
    return specs.map((spec) => {
      const groupNodes = nodes.filter((n) => n.groupId === spec.id);
      const updatedCount = groupNodes.filter(
        (n) => n.version === (n.targetVersion ?? "11.0.5") && n.lifecycle === "ready",
      ).length;
      const updatingCount = groupNodes.filter(
        (n) => n.lifecycle !== "ready" && n.lifecycle !== "failed" && n.power !== "faulted",
      ).length;
      const degradedCount = groupNodes.filter(
        (n) => n.lifecycle === "failed" || n.power === "faulted",
      ).length;
      return {
        id: spec.id,
        name: spec.name,
        maxUnavailable: spec.maxUnavailable,
        paused: false,
        nodeIds: groupNodes.map((n) => n.id),
        updatedCount,
        updatingCount,
        degradedCount,
        order: spec.order,
        canaries: spec.canaries,
        serial: spec.serial,
        phase: spec.phase,
        currentZone: spec.currentZone,
        ...(overrides[spec.id] ?? {}),
      };
    });
  };

  const opsmanNodes = cloneNodes({
    "om-0": { lifecycle: "starting", power: "on", healthLed: "amber", version: "11.0.4", progress: 0.75, activity: "starting jobs" },
    "director-0": { lifecycle: "recreating", power: "off", healthLed: "amber", progress: 0.45, activity: "creating VM" },
  });

  const canaryNodes = cloneNodes({
    "om-0": { version: "11.0.4", activity: "running" },
    "director-0": { version: "11.0.5", activity: "running" },
    "cc-0": { version: "11.0.5", activity: "running" },
    "cell-0": { lifecycle: "draining", schedulable: false, healthLed: "amber", progress: 0.45, activity: "executing drain" },
    "router-0": { lifecycle: "recreating", power: "off", healthLed: "amber", progress: 0.55, activity: "creating VM" },
  });

  const rollingNodes = cloneNodes({
    "om-0": { version: "11.0.4", activity: "running" },
    "director-0": { version: "11.0.5", activity: "running" },
    "cc-0": { version: "11.0.5", activity: "running" },
    "uaa-0": { version: "11.0.5", activity: "running" },
    "diego-db-0": { version: "11.0.5", activity: "running" },
    "router-0": { version: "11.0.5", activity: "running" },
    "router-1": { version: "11.0.5", activity: "running" },
    "mysql-0": { version: "11.0.5", activity: "running" },
    "cell-0": { version: "11.0.5", activity: "running" },
    "cell-1": { lifecycle: "stopping", schedulable: false, healthLed: "amber", progress: 0.35, activity: "stopping jobs" },
    "cell-2": { lifecycle: "starting", schedulable: false, healthLed: "amber", version: "11.0.5", progress: 0.8, activity: "starting jobs" },
  });

  const failedNodes = cloneNodes({
    "om-0": { version: "11.0.4", activity: "running" },
    "director-0": { version: "11.0.5", activity: "running" },
    "cc-0": { version: "11.0.5", activity: "running" },
    "uaa-0": { version: "11.0.5", activity: "running" },
    "diego-db-0": { version: "11.0.5", activity: "running" },
    "router-0": { version: "11.0.5", activity: "running" },
    "router-1": { version: "11.0.5", activity: "running" },
    "mysql-0": { version: "11.0.5", activity: "running" },
    "cell-0": { version: "11.0.5", activity: "running" },
    "cell-1": { version: "11.0.5", activity: "running" },
    "cell-2": { version: "11.0.5", activity: "running" },
    "cell-3": { lifecycle: "failed", schedulable: false, power: "faulted", healthLed: "red", progress: 0.9, activity: "failed: rep" },
  });

  const completedNodes = makeBaseNodes().map((n) => ({
    ...n,
    version: n.targetVersion ?? "11.0.5",
    activity: "running",
  }));

  const baseLogs: LogLine[] = [
    { at: 12, text: "Task 4812 | Preparing deployment 'cf-prod' (stemcell jammy-1.9073)" },
    { at: 110, text: "Task 4812 | Updating ops-manager/0 (z1): starting jobs" },
    { at: 260, text: "Task 4812 | Updating director/0 (z1): creating missing VM" },
  ];

  return {
    opsman: {
      simSeconds: 260,
      platformId: "cloudfoundry",
      platformName: "Cloud Foundry (BOSH)",
      vocabulary: VOCAB,
      fromVersion: "10.4.11",
      toVersion: "11.0.5",
      clusterVersion: "10.4.11",
      phases: PHASES,
      currentPhaseId: "bosh-director",
      overallProgress: 0.14,
      finished: false,
      stalled: false,
      datacenter: { racks: VM_RACKS, servers: VM_SERVERS },
      nodes: opsmanNodes,
      workloads: VM_WORKLOAD_SPECS.map((w) => ({ ...w, availableReplicas: w.replicas })),
      pods: makeBasePods(),
      components: makeComponents(1),
      groups: mkGroups(opsmanNodes, {
        "ops-manager": { order: 1, phase: "rolling", currentZone: "z1" },
        "bosh-director": { order: 2, phase: "rolling", currentZone: "z1" },
      }),
      alerts: [],
      operationLog: baseLogs,
      caption: {
        title: "Apply Changes: Ops Manager & BOSH Director on esxi-a1 (z1)",
        body: "Ops Manager upgrades first, followed by BOSH Director recreating on the new Jammy stemcell before touching Elastic Application Runtime tiles.",
        term: {
          word: "vSphere host",
          meaning: "Physical hypervisor server running multiple BOSH-managed VMs in an availability zone (z1–z3).",
        },
      },
    },
    canary: {
      simSeconds: 980,
      platformId: "cloudfoundry",
      platformName: "Cloud Foundry (BOSH)",
      vocabulary: VOCAB,
      fromVersion: "10.4.11",
      toVersion: "11.0.5",
      clusterVersion: "10.4.11",
      phases: PHASES,
      currentPhaseId: "canaries",
      overallProgress: 0.36,
      finished: false,
      stalled: false,
      datacenter: { racks: VM_RACKS, servers: VM_SERVERS },
      nodes: canaryNodes,
      workloads: makeWorkloads({ "legacy-billing": 1 }),
      pods: makeBasePods().map((p) => {
        if (p.id === "billing-0") {
          return { ...p, nodeId: null, phase: "pending", pendingReason: "insufficient resources: memory" };
        }
        if (p.nodeId === "cell-0") {
          return { ...p, phase: "evacuating" };
        }
        if (p.id === "storefront-1") {
          return { ...p, phase: "starting" };
        }
        return p;
      }),
      components: makeComponents(2),
      groups: mkGroups(canaryNodes, {
        router: { order: 4, canaries: 1, serial: false, phase: "canaries", currentZone: "z1" },
        "diego_cell": { order: 6, canaries: 1, serial: false, phase: "canaries", currentZone: "z1" },
      }),
      alerts: [],
      operationLog: [
        ...baseLogs,
        { at: 610, text: "Task 4812 | Instance director/0 (z1) converged to 11.0.5" },
        { at: 920, text: "Task 4812 | Updating instance diego_cell/0 (z1): executing drain (canary 1/1)" },
        { at: 980, level: "warning", text: "Diego BBS | legacy-billing/0 placement pending: insufficient resources: memory" },
      ],
      caption: {
        title: "Canary in z1: diego_cell/0 Executing Drain & App Evacuation",
        body: "Before rolling any AZ, BOSH validates one canary VM. Diego keeps evacuating app instances live while starting replacements.",
        term: {
          word: "Diego evacuation",
          meaning: "Cells drain smoothly by keeping existing app instances up while Diego BBS starts healthy replacements elsewhere.",
        },
      },
    },
    rolling: {
      simSeconds: 1840,
      platformId: "cloudfoundry",
      platformName: "Cloud Foundry (BOSH)",
      vocabulary: VOCAB,
      fromVersion: "10.4.11",
      toVersion: "11.0.5",
      clusterVersion: "10.4.11",
      phases: PHASES,
      currentPhaseId: "diego-rollout",
      overallProgress: 0.64,
      finished: false,
      stalled: false,
      datacenter: { racks: VM_RACKS, servers: VM_SERVERS },
      nodes: rollingNodes,
      workloads: makeWorkloads({ storefront: 2 }),
      pods: makeBasePods().map((p) => {
        if (p.id === "storefront-1") return { ...p, phase: "terminating" };
        if (p.id === "orders-0") return { ...p, phase: "evacuating" };
        if (p.id === "catalog-0") return { ...p, phase: "starting" };
        return p;
      }),
      components: makeComponents(3),
      groups: mkGroups(rollingNodes, {
        "control-plane": { order: 3, phase: "done", currentZone: "z3" },
        router: { order: 4, phase: "done", currentZone: "z2" },
        mysql: { order: 5, phase: "done", currentZone: "z3" },
        "diego_cell": { order: 6, canaries: 1, serial: false, phase: "rolling", currentZone: "z2" },
      }),
      alerts: [],
      operationLog: [
        ...baseLogs,
        { at: 1210, text: "Task 4812 | Canary diego_cell/0 healthy in z1 (11.0.5)" },
        { at: 1520, text: "Task 4812 | Rolling zone z2: diego_cell/1 stopping jobs, diego_cell/2 starting jobs" },
      ],
      caption: {
        title: "Zone z2 Rolling: 1 of 3 Cells Active per AZ Window",
        body: "Control-plane VMs, gorouters, and MySQL finished cleanly. BOSH updates diego_cell/1 and diego_cell/2 across esxi-b1.",
      },
    },
    failed: {
      simSeconds: 2490,
      platformId: "cloudfoundry",
      platformName: "Cloud Foundry (BOSH)",
      vocabulary: VOCAB,
      fromVersion: "10.4.11",
      toVersion: "11.0.5",
      clusterVersion: "10.4.11",
      phases: PHASES,
      currentPhaseId: "diego-rollout",
      overallProgress: 0.72,
      finished: false,
      stalled: true,
      datacenter: { racks: VM_RACKS, servers: VM_SERVERS },
      nodes: failedNodes,
      workloads: makeWorkloads({ orders: 2, "legacy-billing": 1 }),
      pods: makeBasePods().map((p) => {
        if (p.nodeId === "cell-3" && p.id === "billing-1") {
          return { ...p, nodeId: null, phase: "pending", pendingReason: "insufficient resources: memory" };
        }
        if (p.nodeId === "cell-3") {
          return { ...p, nodeId: "cell-4", phase: "starting" };
        }
        return p;
      }),
      components: makeComponents(4),
      groups: mkGroups(failedNodes, {
        "control-plane": { order: 3, phase: "done", currentZone: "z3" },
        router: { order: 4, phase: "done", currentZone: "z2" },
        mysql: { order: 5, phase: "done", currentZone: "z3" },
        "diego_cell": { order: 6, canaries: 1, serial: false, phase: "failed", currentZone: "z2" },
      }),
      alerts: [
        {
          id: "rep-failed",
          name: "BoshInstanceUpdateError",
          severity: "critical",
          message: "Error: 'diego_cell/3 (e91c)' is not running after update. Review logs for failed jobs: rep",
          firedAtSimSeconds: 2460,
          nodeId: "cell-3",
        },
      ],
      operationLog: [
        ...baseLogs,
        { at: 1520, text: "Task 4812 | Rolling zone z2: diego_cell/1 & diego_cell/2 updated" },
        { at: 2180, text: "Task 4812 | Updating instance diego_cell/3 (z2): starting jobs" },
        { at: 2460, level: "error", text: "Error: 'diego_cell/3 (e91c)' is not running after update. Review logs for failed jobs: rep" },
      ],
      pendingDecision: {
        id: "resolve-rep-fail",
        prompt: "BOSH halted Apply Changes because job 'rep' failed to start on diego_cell/3 (esxi-b2, z2).",
        options: [
          {
            id: "recreate-cell",
            label: "Recreate diego_cell/3 with bosh cck / Apply Changes",
            detail: "Replaces corrupted Garden container rootfs and preserves remaining app instances in z1/z3.",
          },
          {
            id: "skip-force",
            label: "Force disable drain timeout and push z3 immediately",
            detail: "Risks stranding z2 capacity before cell-3 returns healthy.",
          },
        ],
      },
      caption: {
        title: "Stalled in z2: diego_cell/3 Failed Job 'rep'",
        body: "Look at the highlighted error in the Apply Changes Log (press L to expand) and choose how to remediate diego_cell/3.",
      },
    },
    completed: {
      simSeconds: 3420,
      platformId: "cloudfoundry",
      platformName: "Cloud Foundry (BOSH)",
      vocabulary: VOCAB,
      fromVersion: "10.4.11",
      toVersion: "11.0.5",
      clusterVersion: "11.0.5",
      phases: PHASES,
      currentPhaseId: "complete",
      overallProgress: 1,
      finished: true,
      stalled: false,
      datacenter: { racks: VM_RACKS, servers: VM_SERVERS },
      nodes: completedNodes,
      workloads: makeWorkloads(),
      pods: makeBasePods(),
      components: makeComponents(5),
      groups: mkGroups(completedNodes, {
        "control-plane": { order: 3, phase: "done", currentZone: "z3" },
        router: { order: 4, phase: "done", currentZone: "z2" },
        mysql: { order: 5, phase: "done", currentZone: "z3" },
        "diego_cell": { order: 6, canaries: 1, serial: false, phase: "done", currentZone: "z3" },
      }),
      alerts: [],
      operationLog: [
        ...baseLogs,
        { at: 2460, level: "error", text: "Error: 'diego_cell/3 (e91c)' is not running after update. Review logs for failed jobs: rep" },
        { at: 2820, text: "Task 4813 | Recreated diego_cell/3 cleanly; rep job healthy" },
        { at: 3420, text: "Task 4813 | Done. Apply Changes finished across z1, z2, z3 (14/14 VMs at target)." },
      ],
      caption: {
        title: "Apply Changes Complete — 14/14 VMs Converged",
        body: "All instance groups finished canary + AZ rollout across z1–z3 on stemcell Jammy 1.9073.",
      },
    },
  };
}

export function makeVmDebriefReport(remediated: boolean): ScoreReport {
  return {
    availabilityByWorkload: {
      storefront: 1,
      payments: 1,
      orders: 0.998,
      catalog: 1,
      "legacy-billing": remediated ? 0.996 : 0.972,
      gorouter: 1,
    },
    sloMet: {
      storefront: true,
      payments: true,
      orders: true,
      catalog: true,
      "legacy-billing": remediated,
      gorouter: true,
    },
    durationSimSeconds: 3420,
    mistakes: remediated
      ? []
      : [
          {
            decisionId: "resolve-rep-fail",
            note: "Skipping remediation left z2 Diego cell capacity reduced, causing legacy-billing instances to stay pending.",
          },
        ],
    total: remediated ? 97 : 81,
    debrief: [
      {
        title: "Canaries & AZ Rollouts in BOSH",
        body: "BOSH validates updates on 1 canary VM first (z1) before fanning out through remaining VMs per availability zone.",
      },
      {
        title: "Reading Apply Changes Task Logs",
        body: "Job lifecycle errors such as 'rep' failure pause the deployment cleanly without impacting healthy zones.",
      },
    ],
  };
}

export function vmStageEvents(stage: VmStageId): SimEvent[] {
  if (stage === 1) return [{ type: "phase-changed", at: 260, phaseId: "bosh-director" }];
  if (stage === 2) return [{ type: "pod-evacuating", at: 920, podId: "storefront-0", nodeId: "cell-0" }];
  if (stage === 3) return [{ type: "node-lifecycle", at: 1520, nodeId: "cell-1", from: "ready", to: "stopping" }];
  if (stage === 4) {
    return [
      {
        type: "alert-fired",
        at: 2460,
        alert: {
          id: "rep-failed",
          name: "BoshInstanceUpdateError",
          severity: "critical",
          message: "Error: 'diego_cell/3 (e91c)' is not running after update. Review logs for failed jobs: rep",
          firedAtSimSeconds: 2460,
          nodeId: "cell-3",
        },
      },
    ];
  }
  if (stage === 5) return [{ type: "finished", at: 3420, success: true }];
  return [];
}
