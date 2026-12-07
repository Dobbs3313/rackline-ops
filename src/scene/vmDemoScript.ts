import type {
  ClusterSnapshot,
  Id,
  LogLine,
  NodeLifecycle,
  NodeState,
  PodState,
  SimEvent,
  WorkloadState,
} from "../core/contracts";

export const VM_DEMO_TOTAL_SIM_SECONDS = 3600;

interface VmScriptStep {
  at: number;
  label: string;
  apply: (state: MutableVmDemoState, events: SimEvent[]) => void;
}

interface MutableVmDemoState {
  simSeconds: number;
  nodes: Map<Id, NodeState>;
  pods: Map<Id, PodState>;
  currentPhaseId: string;
  captionTitle: string;
  captionBody: string;
  updatingRanges: Map<Id, { start: number; end: number }>;
  operationLog: LogLine[];
  failedNodeId: Id | null;
  finished: boolean;
}

const FROM_VERSION = "10.4.11";
const TO_VERSION = "11.0.5";

const VM_RACKS = [
  { id: "rack-a", label: "Rack A", zone: "z1", floorIndex: 0, heightU: 42 },
  { id: "rack-b", label: "Rack B", zone: "z2", floorIndex: 1, heightU: 42 },
  { id: "rack-c", label: "Rack C", zone: "z3", floorIndex: 2, heightU: 42 },
];

const VM_SERVERS = [
  { id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U" as const, model: "2U vSphere Host", zone: "z1" },
  { id: "esxi-a2", name: "esxi-a2", rackId: "rack-a", slotU: 14, formFactor: "2U" as const, model: "2U vSphere Host", zone: "z1" },
  { id: "esxi-b1", name: "esxi-b1", rackId: "rack-b", slotU: 28, formFactor: "2U" as const, model: "2U vSphere Host", zone: "z2" },
  { id: "esxi-b2", name: "esxi-b2", rackId: "rack-b", slotU: 14, formFactor: "2U" as const, model: "2U vSphere Host", zone: "z2" },
  { id: "esxi-c1", name: "esxi-c1", rackId: "rack-c", slotU: 28, formFactor: "2U" as const, model: "2U vSphere Host", zone: "z3" },
  { id: "esxi-c2", name: "esxi-c2", rackId: "rack-c", slotU: 14, formFactor: "2U" as const, model: "2U vSphere Host", zone: "z3" },
];

const VM_WORKLOADS: WorkloadState[] = [
  { id: "storefront", name: "storefront", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 0, availableReplicas: 3 },
  { id: "payments", name: "payments", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 1, availableReplicas: 3 },
  { id: "orders", name: "orders", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 2, availableReplicas: 3 },
  { id: "catalog", name: "catalog", kind: "app", replicas: 2, cpuPerReplica: 1, colorIndex: 3, availableReplicas: 2 },
  { id: "notifications", name: "notifications", kind: "app", replicas: 2, cpuPerReplica: 1, colorIndex: 4, availableReplicas: 2 },
  { id: "reports", name: "reports", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 5, availableReplicas: 2 },
  { id: "search", name: "search", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 6, availableReplicas: 2 },
  { id: "legacy-billing", name: "legacy-billing", kind: "app", replicas: 2, cpuPerReplica: 4, colorIndex: 7, availableReplicas: 2 },
];

function initialVmNodes(): NodeState[] {
  return [
    { id: "om-0", name: "ops-manager/0", role: "control-plane", groupId: "ops-manager", lifecycle: "ready", schedulable: false, version: "3.3.11", targetVersion: "11.0.4", power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 4, hostServerId: "esxi-a1", zone: "z1", activity: "running" },
    { id: "director-0", name: "director/0", role: "control-plane", groupId: "bosh-director", lifecycle: "ready", schedulable: false, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 4, hostServerId: "esxi-a1", zone: "z1", activity: "running" },
    { id: "cc-0", name: "cloud_ctrl/0", role: "control-plane", groupId: "control-plane", lifecycle: "ready", schedulable: false, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 4, hostServerId: "esxi-a1", zone: "z1", activity: "running" },
    { id: "router-0", name: "router/0", role: "infra", groupId: "router", lifecycle: "ready", schedulable: false, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 4, allocatedCpu: 2, hostServerId: "esxi-a2", zone: "z1", activity: "running" },
    { id: "cell-0", name: "diego_cell/0", role: "worker", groupId: "diego_cell", lifecycle: "ready", schedulable: true, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 10, hostServerId: "esxi-a2", zone: "z1", activity: "running" },

    { id: "uaa-0", name: "uaa/0", role: "infra", groupId: "control-plane", lifecycle: "ready", schedulable: false, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 4, allocatedCpu: 2, hostServerId: "esxi-b1", zone: "z2", activity: "running" },
    { id: "cell-1", name: "diego_cell/1", role: "worker", groupId: "diego_cell", lifecycle: "ready", schedulable: true, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 8, hostServerId: "esxi-b1", zone: "z2", activity: "running" },
    { id: "cell-2", name: "diego_cell/2", role: "worker", groupId: "diego_cell", lifecycle: "ready", schedulable: true, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 6, hostServerId: "esxi-b1", zone: "z2", activity: "running" },
    { id: "router-1", name: "router/1", role: "infra", groupId: "router", lifecycle: "ready", schedulable: false, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 4, allocatedCpu: 2, hostServerId: "esxi-b2", zone: "z2", activity: "running" },
    { id: "cell-3", name: "diego_cell/3", role: "worker", groupId: "diego_cell", lifecycle: "ready", schedulable: true, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 8, hostServerId: "esxi-b2", zone: "z2", activity: "running" },

    { id: "diego-db-0", name: "diego_db/0", role: "control-plane", groupId: "control-plane", lifecycle: "ready", schedulable: false, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 4, hostServerId: "esxi-c1", zone: "z3", activity: "running" },
    { id: "cell-4", name: "diego_cell/4", role: "worker", groupId: "diego_cell", lifecycle: "ready", schedulable: true, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 8, hostServerId: "esxi-c1", zone: "z3", activity: "running" },
    { id: "mysql-0", name: "mysql/0", role: "infra", groupId: "mysql", lifecycle: "ready", schedulable: false, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 6, hostServerId: "esxi-c2", zone: "z3", activity: "running" },
    { id: "cell-5", name: "diego_cell/5", role: "worker", groupId: "diego_cell", lifecycle: "ready", schedulable: true, version: FROM_VERSION, targetVersion: TO_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 6, hostServerId: "esxi-c2", zone: "z3", activity: "running" },
  ];
}

function initialVmPods(): PodState[] {
  return [
    { id: "storefront-0", workloadId: "storefront", nodeId: "cell-0", phase: "running" },
    { id: "payments-0", workloadId: "payments", nodeId: "cell-0", phase: "running" },
    { id: "orders-0", workloadId: "orders", nodeId: "cell-0", phase: "running" },
    { id: "billing-0", workloadId: "legacy-billing", nodeId: "cell-0", phase: "running" },

    { id: "storefront-1", workloadId: "storefront", nodeId: "cell-1", phase: "running" },
    { id: "catalog-0", workloadId: "catalog", nodeId: "cell-1", phase: "running" },
    { id: "notify-0", workloadId: "notifications", nodeId: "cell-1", phase: "running" },

    { id: "payments-1", workloadId: "payments", nodeId: "cell-2", phase: "running" },
    { id: "reports-0", workloadId: "reports", nodeId: "cell-2", phase: "running" },
    { id: "search-0", workloadId: "search", nodeId: "cell-2", phase: "running" },

    { id: "storefront-2", workloadId: "storefront", nodeId: "cell-3", phase: "running" },
    { id: "orders-1", workloadId: "orders", nodeId: "cell-3", phase: "running" },
    { id: "billing-1", workloadId: "legacy-billing", nodeId: "cell-3", phase: "running" },

    { id: "payments-2", workloadId: "payments", nodeId: "cell-4", phase: "running" },
    { id: "catalog-1", workloadId: "catalog", nodeId: "cell-4", phase: "running" },
    { id: "reports-1", workloadId: "reports", nodeId: "cell-4", phase: "running" },

    { id: "orders-2", workloadId: "orders", nodeId: "cell-5", phase: "running" },
    { id: "notify-1", workloadId: "notifications", nodeId: "cell-5", phase: "running" },
    { id: "search-1", workloadId: "search", nodeId: "cell-5", phase: "running" },
  ];
}

function setVmState(
  state: MutableVmDemoState,
  events: SimEvent[],
  nodeId: Id,
  patch: Partial<NodeState>,
): void {
  const node = state.nodes.get(nodeId);
  if (!node) return;
  const prev = node.lifecycle;
  Object.assign(node, patch);
  if (patch.lifecycle && patch.lifecycle !== prev) {
    events.push({
      type: "node-lifecycle",
      at: state.simSeconds,
      nodeId,
      from: prev,
      to: patch.lifecycle,
    });
  }
  if (patch.lifecycle === "failed") {
    state.failedNodeId = nodeId;
  } else if (state.failedNodeId === nodeId && patch.lifecycle) {
    state.failedNodeId = null;
  }
}

function setPod(
  state: MutableVmDemoState,
  events: SimEvent[],
  podId: Id,
  workloadId: Id,
  nodeId: Id | null,
  phase: PodState["phase"],
  pendingReason?: string,
): void {
  const prev = state.pods.get(podId);
  state.pods.set(podId, {
    id: podId,
    workloadId,
    nodeId,
    phase,
    ...(pendingReason ? { pendingReason } : {}),
  });
  if (phase === "evacuating" && nodeId) {
    events.push({ type: "pod-evacuating", at: state.simSeconds, podId, nodeId });
  } else if (phase === "pending") {
    events.push({ type: "pod-pending", at: state.simSeconds, podId });
  } else if (nodeId && (!prev || prev.phase === "pending" || !prev.nodeId || prev.nodeId !== nodeId)) {
    events.push({
      type: "pod-scheduled",
      at: state.simSeconds,
      podId,
      toNodeId: nodeId,
    });
  }
}

function pushLog(state: MutableVmDemoState, text: string, level: LogLine["level"] = "info"): void {
  state.operationLog.push({ at: state.simSeconds, level, text });
}

function createInitialVmState(): MutableVmDemoState {
  return {
    simSeconds: 0,
    nodes: new Map(initialVmNodes().map((n) => [n.id, { ...n }])),
    pods: new Map(initialVmPods().map((p) => [p.id, { ...p }])),
    currentPhaseId: "opsman",
    captionTitle: "Zoned Hypervisor Hosts & BOSH VMs (Apply Changes)",
    captionBody:
      "6 physical hosts (esxi-a1..c2) span AZs z1–z3. Each VM renders on a shelf in front of its host; Diego cells hold app instance cubes.",
    updatingRanges: new Map(),
    operationLog: [
      { at: 0, level: "info", text: "Task 4812 | Preparing deployment 'cf-prod' (stemcell jammy-1.9073)" },
    ],
    failedNodeId: null,
    finished: false,
  };
}

function buildVmSteps(): VmScriptStep[] {
  return [
    {
      at: 180,
      label: "Ops Manager & Director update",
      apply: (state, events) => {
        state.currentPhaseId = "director";
        state.captionTitle = "Ops Manager & BOSH Director Recreating (z1)";
        state.captionBody =
          "BOSH stops jobs, dissolves the old VM, materializes a fresh VM on the new stemcell, and starts jobs on esxi-a1.";
        setVmState(state, events, "om-0", { version: "11.0.4", progress: 1, activity: "running" });
        setVmState(state, events, "director-0", { lifecycle: "recreating", power: "off", healthLed: "amber", progress: 0.45, activity: "creating VM" });
        pushLog(state, "Task 4812 | Updating instance director/0 (0): stopping jobs -> creating missing VM");
      },
    },
    {
      at: 520,
      label: "Director ready & CC/Router start",
      apply: (state, events) => {
        state.currentPhaseId = "control-plane";
        setVmState(state, events, "director-0", { lifecycle: "ready", power: "on", healthLed: "green", version: TO_VERSION, progress: 1, activity: "running" });
        setVmState(state, events, "cc-0", { lifecycle: "recreating", power: "off", healthLed: "amber", progress: 0.5, activity: "creating VM" });
        setVmState(state, events, "router-0", { lifecycle: "starting", power: "on", healthLed: "amber", version: TO_VERSION, progress: 0.75, activity: "starting jobs" });
        pushLog(state, "Task 4812 | Instance director/0 (z1) healthy on 11.0.5");
        pushLog(state, "Task 4812 | Updating control-plane in z1: cloud_ctrl/0, router/0");
      },
    },
    {
      at: 860,
      label: "Diego Cell Canary Drain & Evacuation (z1)",
      apply: (state, events) => {
        state.currentPhaseId = "diego-canaries";
        state.captionTitle = "Canary in z1: diego_cell/0 Executing Drain & App Evacuation";
        state.captionBody =
          "Evacuating app instances stay outlined & pulsing on diego_cell/0 until replacements start in z2/z3. Low-memory legacy-billing queues Pending.";
        setVmState(state, events, "cc-0", { lifecycle: "ready", power: "on", healthLed: "green", version: TO_VERSION, progress: 1, activity: "running" });
        setVmState(state, events, "router-0", { lifecycle: "ready", power: "on", healthLed: "green", version: TO_VERSION, progress: 1, activity: "running" });

        setVmState(state, events, "cell-0", {
          lifecycle: "draining",
          schedulable: false,
          healthLed: "amber",
          progress: 0.4,
          activity: "executing drain",
        });

        // Old instances enter evacuating (stay pulsing in place on cell-0)
        setPod(state, events, "storefront-0", "storefront", "cell-0", "evacuating");
        setPod(state, events, "payments-0", "payments", "cell-0", "evacuating");
        setPod(state, events, "orders-0", "orders", "cell-0", "evacuating");
        setPod(state, events, "billing-0", "legacy-billing", "cell-0", "evacuating");

        // Replacements fly out to z2/z3 cells while billing-0 replacement awaits memory
        setPod(state, events, "storefront-0-rep", "storefront", "cell-4", "starting");
        setPod(state, events, "payments-0-rep", "payments", "cell-1", "running");
        setPod(state, events, "orders-0-rep", "orders", "cell-5", "running");
        setPod(state, events, "billing-0-rep", "legacy-billing", null, "pending", "insufficient resources: memory");

        pushLog(state, "Task 4812 | Updating instance diego_cell/0 (z1): executing drain (canary 1/1)");
        pushLog(state, "Diego BBS | Placement failed for legacy-billing/0: insufficient resources: memory", "warning");
      },
    },
    {
      at: 1320,
      label: "Diego Cell 0 Recreating & Materializing",
      apply: (state, events) => {
        state.captionTitle = "diego_cell/0 Stopping Jobs & Recreating VM on esxi-a2";
        state.captionBody =
          "After drain finishes, evacuating instances disappear and BOSH dissolves the old cell VM and materializes a clean VM on stemcell Jammy 1.9073.";
        state.pods.delete("storefront-0");
        state.pods.delete("payments-0");
        state.pods.delete("orders-0");
        state.pods.delete("billing-0");
        setPod(state, events, "storefront-0-rep", "storefront", "cell-4", "running");

        setVmState(state, events, "cell-0", {
          lifecycle: "recreating",
          power: "off",
          healthLed: "amber",
          progress: 0.6,
          allocatedCpu: 0,
          activity: "creating VM",
        });
        pushLog(state, "Task 4812 | Instance diego_cell/0 (z1): stopping jobs -> creating VM");
      },
    },
    {
      at: 1750,
      label: "Canary Healthy & Pending Instance Scheduled",
      apply: (state, events) => {
        state.currentPhaseId = "diego-z2";
        state.captionTitle = "Canary Passed in z1 — Zone z2 Rolling (1 of 3 in flight)";
        state.captionBody =
          "diego_cell/0 returns at 11.0.5 and absorbs the pending legacy-billing instance; BOSH now rolls cells in z2.";
        setVmState(state, events, "cell-0", {
          lifecycle: "ready",
          schedulable: true,
          power: "on",
          healthLed: "green",
          version: TO_VERSION,
          progress: 1,
          allocatedCpu: 6,
          activity: "running",
        });
        setPod(state, events, "billing-0-rep", "legacy-billing", "cell-0", "running");

        setVmState(state, events, "uaa-0", { lifecycle: "ready", version: TO_VERSION, progress: 1, activity: "running" });
        setVmState(state, events, "router-1", { lifecycle: "ready", version: TO_VERSION, progress: 1, activity: "running" });
        setVmState(state, events, "cell-1", { lifecycle: "stopping", schedulable: false, healthLed: "amber", progress: 0.3, activity: "stopping jobs" });
        setPod(state, events, "storefront-1", "storefront", "cell-1", "evacuating");
        setPod(state, events, "catalog-0", "catalog", "cell-1", "evacuating");
        setPod(state, events, "storefront-1-rep", "storefront", "cell-0", "running");
        setPod(state, events, "catalog-0-rep", "catalog", "cell-2", "running");
        pushLog(state, "Task 4812 | Instance diego_cell/0 (z1) starting jobs -> running (11.0.5)");
        pushLog(state, "Task 4812 | Rolling zone z2: diego_cell/1 stopping jobs");
      },
    },
    {
      at: 2300,
      label: "diego_cell/3 Faulted on Start (rep failed)",
      apply: (state, events) => {
        state.captionTitle = "Fault on diego_cell/3 (esxi-b2, z2): Job rep Failed";
        state.captionBody =
          "Error: 'diego_cell/3' is not running after update. The VM lights red in z2 and BOSH pauses the deployment.";
        state.pods.delete("storefront-1");
        state.pods.delete("catalog-0");
        setVmState(state, events, "cell-1", {
          lifecycle: "ready",
          schedulable: true,
          power: "on",
          healthLed: "green",
          version: TO_VERSION,
          progress: 1,
          activity: "running",
        });
        setVmState(state, events, "cell-2", {
          lifecycle: "starting",
          schedulable: false,
          power: "on",
          healthLed: "amber",
          version: TO_VERSION,
          progress: 0.85,
          activity: "starting jobs",
        });

        // Evacuate apps off failing cell-3 and mark it failed
        setPod(state, events, "storefront-2", "storefront", "cell-1", "running");
        setPod(state, events, "orders-1", "orders", "cell-5", "running");
        setPod(state, events, "billing-1", "legacy-billing", "cell-4", "running");

        setVmState(state, events, "cell-3", {
          lifecycle: "failed",
          schedulable: false,
          power: "faulted",
          healthLed: "red",
          allocatedCpu: 0,
          progress: 0.9,
          activity: "failed: rep",
        });
        pushLog(
          state,
          "Error: 'diego_cell/3 (e91c)' is not running after update. Review logs for failed jobs: rep",
          "error",
        );
      },
    },
    {
      at: 2950,
      label: "Remediation & Zone z3 Completion",
      apply: (state, events) => {
        state.currentPhaseId = "diego-z3";
        state.captionTitle = "Remediating diego_cell/3 & Finishing z3";
        state.captionBody =
          "Operator clears the stuck lock and recreates diego_cell/3 while z3 VMs converge onto 11.0.5.";
        setVmState(state, events, "cell-2", {
          lifecycle: "ready",
          schedulable: true,
          power: "on",
          healthLed: "green",
          version: TO_VERSION,
          progress: 1,
          activity: "running",
        });
        setVmState(state, events, "cell-3", {
          lifecycle: "recreating",
          power: "off",
          healthLed: "amber",
          progress: 0.65,
          activity: "creating VM",
        });
        setVmState(state, events, "diego-db-0", { lifecycle: "ready", version: TO_VERSION, progress: 1, activity: "running" });
        setVmState(state, events, "mysql-0", { lifecycle: "ready", version: TO_VERSION, progress: 1, activity: "running" });
        setVmState(state, events, "cell-4", { lifecycle: "starting", version: TO_VERSION, healthLed: "amber", progress: 0.85, activity: "starting jobs" });
        setVmState(state, events, "cell-5", { lifecycle: "starting", version: TO_VERSION, healthLed: "amber", progress: 0.85, activity: "starting jobs" });
        pushLog(state, "Task 4813 | Recreating diego_cell/3 after lock remediation");
      },
    },
    {
      at: 3450,
      label: "Apply Changes Complete",
      apply: (state, events) => {
        state.currentPhaseId = "complete";
        state.finished = true;
        state.captionTitle = "Apply Changes Complete — All 14 VMs Converged";
        state.captionBody =
          "Every VM across z1–z3 is green at its target version and all app instances are running with zero downtime.";
        for (const node of state.nodes.values()) {
          setVmState(state, events, node.id, {
            lifecycle: "ready",
            power: "on",
            healthLed: "green",
            version: node.targetVersion ?? TO_VERSION,
            schedulable: node.role === "worker",
            progress: 1,
            activity: "running",
          });
        }
        pushLog(state, "Task 4813 | Done. Updated 14 instances across 3 AZs (z1, z2, z3)");
      },
    },
  ];
}

export class VmDemoTimeline {
  private readonly steps: VmScriptStep[] = buildVmSteps();
  private state: MutableVmDemoState = createInitialVmState();
  private nextStepIdx = 0;

  reset(): ClusterSnapshot {
    this.state = createInitialVmState();
    this.nextStepIdx = 0;
    return this.snapshot();
  }

  advanceTo(targetSimSeconds: number): { snapshot: ClusterSnapshot; events: SimEvent[] } {
    const clamped = Math.max(0, Math.min(VM_DEMO_TOTAL_SIM_SECONDS, targetSimSeconds));
    const events: SimEvent[] = [];

    if (clamped < this.state.simSeconds) {
      this.state = createInitialVmState();
      this.nextStepIdx = 0;
    }

    while (
      this.nextStepIdx < this.steps.length &&
      this.steps[this.nextStepIdx]!.at <= clamped
    ) {
      const step = this.steps[this.nextStepIdx]!;
      this.state.simSeconds = step.at;
      step.apply(this.state, events);
      this.nextStepIdx++;
    }

    this.state.simSeconds = clamped;
    if (clamped >= VM_DEMO_TOTAL_SIM_SECONDS) {
      this.state.finished = true;
    }

    return { snapshot: this.snapshot(), events };
  }

  snapshot(): ClusterSnapshot {
    const nodes = [...this.state.nodes.values()].map((n) => ({ ...n }));
    const pods = [...this.state.pods.values()].map((p) => ({ ...p }));
    const failedNode = nodes.find((n) => n.lifecycle === "failed");

    return {
      simSeconds: this.state.simSeconds,
      platformId: "vm-demo",
      platformName: "VM Foundation Demo",
      vocabulary: {
        node: "VM",
        group: "Instance group",
        component: "Tile",
        drain: "Drain",
        disruptionRule: "none (Diego evacuation)",
        host: "vSphere host",
        workloadInstance: "App instance",
        operation: "Apply Changes",
      },
      fromVersion: FROM_VERSION,
      toVersion: TO_VERSION,
      clusterVersion: nodes.every((n) => n.version === (n.targetVersion ?? TO_VERSION))
        ? TO_VERSION
        : FROM_VERSION,
      phases: [
        { id: "opsman", label: "Ops Manager" },
        { id: "director", label: "BOSH Director" },
        { id: "control-plane", label: "Control Plane" },
        { id: "diego-canaries", label: "Canary in z1" },
        { id: "diego-z2", label: "Zone z2" },
        { id: "diego-z3", label: "Zone z3" },
        { id: "complete", label: "Complete" },
      ],
      currentPhaseId: this.state.currentPhaseId,
      overallProgress: Math.min(1, this.state.simSeconds / VM_DEMO_TOTAL_SIM_SECONDS),
      finished: this.state.finished,
      stalled: Boolean(failedNode),
      datacenter: {
        racks: VM_RACKS,
        servers: VM_SERVERS,
      },
      nodes,
      workloads: VM_WORKLOADS,
      pods,
      components: [],
      groups: [],
      alerts: failedNode
        ? [
            {
              id: "bosh-job-fail",
              name: "BoshInstanceFailed",
              severity: "critical",
              message: "Error: 'diego_cell/3 (e91c)' is not running after update. Review logs for failed jobs: rep",
              firedAtSimSeconds: 2300,
              nodeId: failedNode.id,
            },
          ]
        : [],
      operationLog: [...this.state.operationLog],
      caption: {
        title: this.state.captionTitle,
        body: this.state.captionBody,
      },
    };
  }
}
