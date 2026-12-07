import type {
  ClusterSnapshot,
  Id,
  NodeLifecycle,
  NodeState,
  PodState,
  SimEvent,
  WorkloadState,
} from "../core/contracts";

export { VmDemoTimeline, VM_DEMO_TOTAL_SIM_SECONDS } from "./vmDemoScript";

export const DEMO_TOTAL_SIM_SECONDS = 3600; // 60 real seconds at 60x default playback

interface ScriptStep {
  at: number;
  label: string;
  apply: (state: MutableDemoState, events: SimEvent[]) => void;
}

interface MutableDemoState {
  simSeconds: number;
  nodes: Map<Id, NodeState>;
  pods: Map<Id, PodState>;
  currentPhaseId: string;
  captionTitle: string;
  captionBody: string;
  updatingRanges: Map<Id, { start: number; end: number }>;
  finished: boolean;
}

const FROM_VERSION = "4.21.0";
const TO_VERSION = "4.22.24";

const RACKS = [
  { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
  { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
  { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
];

const SERVERS = [
  { id: "cp-0", rackId: "rack-a", slotU: 30, formFactor: "1U" as const, model: "1U Gen11-class" },
  { id: "cp-1", rackId: "rack-a", slotU: 21, formFactor: "1U" as const, model: "1U Gen11-class" },
  { id: "cp-2", rackId: "rack-a", slotU: 12, formFactor: "1U" as const, model: "1U Gen11-class" },
  { id: "worker-0", rackId: "rack-b", slotU: 28, formFactor: "2U" as const, model: "2U Gen11-class" },
  { id: "worker-1", rackId: "rack-b", slotU: 18, formFactor: "2U" as const, model: "2U Gen11-class" },
  { id: "worker-2", rackId: "rack-b", slotU: 8, formFactor: "2U" as const, model: "2U Gen11-class" },
  { id: "worker-3", rackId: "rack-c", slotU: 28, formFactor: "2U" as const, model: "2U Gen11-class" },
  { id: "worker-4", rackId: "rack-c", slotU: 18, formFactor: "2U" as const, model: "2U Gen11-class" },
  { id: "worker-5", rackId: "rack-c", slotU: 8, formFactor: "2U" as const, model: "2U Gen11-class" },
];

const WORKLOADS: WorkloadState[] = [
  { id: "web", name: "web-frontend", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 0, availableReplicas: 3 },
  { id: "payments", name: "payments-api", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 1, availableReplicas: 3 },
  { id: "orders", name: "orders-api", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 2, availableReplicas: 3 },
  { id: "catalog", name: "catalog", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 3, availableReplicas: 2 },
  { id: "reports", name: "reports-batch", kind: "app", replicas: 3, cpuPerReplica: 1, colorIndex: 4, availableReplicas: 3 },
  { id: "postgres", name: "postgres", kind: "app", replicas: 1, cpuPerReplica: 4, colorIndex: 5, availableReplicas: 1, disruption: { kind: "minAvailable", value: 1 } },
  { id: "router", name: "router", kind: "platform", replicas: 2, cpuPerReplica: 2, colorIndex: 6, availableReplicas: 2 },
  { id: "prometheus", name: "prometheus", kind: "platform", replicas: 2, cpuPerReplica: 2, colorIndex: 7, availableReplicas: 2 },
  { id: "registry", name: "image-registry", kind: "platform", replicas: 1, cpuPerReplica: 2, colorIndex: 8, availableReplicas: 1 },
];

function initialNodes(): NodeState[] {
  return [
    { id: "cp-0", name: "cp-0", role: "control-plane", groupId: "master", lifecycle: "ready", schedulable: false, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 2 },
    { id: "cp-1", name: "cp-1", role: "control-plane", groupId: "master", lifecycle: "ready", schedulable: false, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 2 },
    { id: "cp-2", name: "cp-2", role: "control-plane", groupId: "master", lifecycle: "ready", schedulable: false, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 2 },
    { id: "worker-0", name: "worker-0", role: "worker", groupId: "worker", lifecycle: "ready", schedulable: true, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 10 },
    { id: "worker-1", name: "worker-1", role: "worker", groupId: "worker", lifecycle: "ready", schedulable: true, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 8 },
    { id: "worker-2", name: "worker-2", role: "worker", groupId: "worker", lifecycle: "ready", schedulable: true, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 6 },
    { id: "worker-3", name: "worker-3", role: "worker", groupId: "worker", lifecycle: "ready", schedulable: true, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 6 },
    { id: "worker-4", name: "worker-4", role: "worker", groupId: "worker", lifecycle: "ready", schedulable: true, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 6 },
    { id: "worker-5", name: "worker-5", role: "worker", groupId: "worker", lifecycle: "ready", schedulable: true, version: FROM_VERSION, power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 6 },
  ];
}

function initialPods(): PodState[] {
  return [
    // worker-0 (4 pods)
    { id: "web-0", workloadId: "web", nodeId: "worker-0", phase: "running" },
    { id: "payments-0", workloadId: "payments", nodeId: "worker-0", phase: "running" },
    { id: "postgres-0", workloadId: "postgres", nodeId: "worker-0", phase: "running" },
    { id: "router-0", workloadId: "router", nodeId: "worker-0", phase: "running" },
    // worker-1 (4 pods)
    { id: "web-1", workloadId: "web", nodeId: "worker-1", phase: "running" },
    { id: "orders-0", workloadId: "orders", nodeId: "worker-1", phase: "running" },
    { id: "reports-0", workloadId: "reports", nodeId: "worker-1", phase: "running" },
    { id: "prom-0", workloadId: "prometheus", nodeId: "worker-1", phase: "running" },
    // worker-2 (3 pods)
    { id: "web-2", workloadId: "web", nodeId: "worker-2", phase: "running" },
    { id: "catalog-0", workloadId: "catalog", nodeId: "worker-2", phase: "running" },
    { id: "registry-0", workloadId: "registry", nodeId: "worker-2", phase: "running" },
    // worker-3 (3 pods)
    { id: "payments-1", workloadId: "payments", nodeId: "worker-3", phase: "running" },
    { id: "orders-1", workloadId: "orders", nodeId: "worker-3", phase: "running" },
    { id: "reports-1", workloadId: "reports", nodeId: "worker-3", phase: "running" },
    // worker-4 (3 pods)
    { id: "payments-2", workloadId: "payments", nodeId: "worker-4", phase: "running" },
    { id: "catalog-1", workloadId: "catalog", nodeId: "worker-4", phase: "running" },
    { id: "router-1", workloadId: "router", nodeId: "worker-4", phase: "running" },
    // worker-5 (3 pods)
    { id: "orders-2", workloadId: "orders", nodeId: "worker-5", phase: "running" },
    { id: "reports-2", workloadId: "reports", nodeId: "worker-5", phase: "running" },
    { id: "prom-1", workloadId: "prometheus", nodeId: "worker-5", phase: "running" },
  ];
}

function setLifecycle(
  state: MutableDemoState,
  events: SimEvent[],
  at: number,
  nodeId: Id,
  to: NodeLifecycle,
  opts?: { schedulable?: boolean; power?: NodeState["power"]; healthLed?: NodeState["healthLed"] },
): void {
  const node = state.nodes.get(nodeId);
  if (!node) return;
  const from = node.lifecycle;
  node.lifecycle = to;
  if (opts?.schedulable !== undefined) node.schedulable = opts.schedulable;
  if (opts?.power !== undefined) node.power = opts.power;
  if (opts?.healthLed !== undefined) node.healthLed = opts.healthLed;
  if (to === "updating") {
    node.progress = 0;
  } else {
    delete node.progress;
  }
  events.push({ type: "node-lifecycle", at, nodeId, from, to });
}

function movePod(
  state: MutableDemoState,
  events: SimEvent[],
  at: number,
  podId: Id,
  toNodeId: Id | null,
): void {
  const pod = state.pods.get(podId);
  if (!pod) return;
  const fromNodeId = pod.nodeId;
  if (fromNodeId) {
    events.push({ type: "pod-evicted", at, podId, fromNodeId });
  }
  pod.nodeId = toNodeId;
  if (toNodeId === null) {
    pod.phase = "pending";
    events.push({ type: "pod-pending", at, podId });
  } else {
    pod.phase = "running";
    events.push({ type: "pod-scheduled", at, podId, toNodeId });
  }
}

function setNodeVersion(
  state: MutableDemoState,
  events: SimEvent[],
  at: number,
  nodeId: Id,
  version: string,
): void {
  const node = state.nodes.get(nodeId);
  if (!node) return;
  node.version = version;
  events.push({ type: "node-version", at, nodeId, version });
}

function buildSteps(): ScriptStep[] {
  return [
    {
      at: 180, // 3s real at 60x
      label: "Cordon cp-0 & worker-0",
      apply: (s, ev) => {
        s.currentPhaseId = "nodes";
        s.captionTitle = "Cordoning cp-0 and worker-0";
        s.captionBody =
          "Both pools start concurrently: amber hazard outlines and SchedulingDisabled tags block new scheduling.";
        setLifecycle(s, ev, 180, "cp-0", "cordoned", { schedulable: false, healthLed: "amber" });
        setLifecycle(s, ev, 180, "worker-0", "cordoned", { schedulable: false, healthLed: "amber" });
      },
    },
    {
      at: 330, // 5.5s
      label: "Drain worker-0 (pod flights)",
      apply: (s, ev) => {
        s.captionTitle = "Draining worker-0 pods";
        s.captionBody =
          "Workloads lift off worker-0 in arcs to healthy workers. One pod blocks briefly on a disruption rule.";
        setLifecycle(s, ev, 330, "worker-0", "draining");
        movePod(s, ev, 330, "web-0", "worker-2");
        movePod(s, ev, 350, "payments-0", "worker-3");
        ev.push({
          type: "drain-blocked",
          at: 360,
          nodeId: "worker-0",
          workloadId: "postgres",
          reason: "PDB minAvailable 1",
        });
      },
    },
    {
      at: 520, // 8.7s
      label: "Pending pods queued",
      apply: (s, ev) => {
        s.captionTitle = "Capacity squeeze sends pods to Pending";
        s.captionBody =
          "After resolving the blocked drain, remaining pods have nowhere with spare capacity and queue in Pending.";
        movePod(s, ev, 520, "postgres-0", null);
        movePod(s, ev, 540, "router-0", null);
      },
    },
    {
      at: 660, // 11s
      label: "Write OS image on cp-0 & worker-0",
      apply: (s, ev) => {
        s.captionTitle = "Writing new OS image";
        s.captionBody =
          "Progress bars fill across the front bezels while cp-0 and worker-0 stage the 4.22.24 OS image.";
        setLifecycle(s, ev, 660, "cp-0", "updating");
        setLifecycle(s, ev, 660, "worker-0", "updating");
        s.updatingRanges.set("cp-0", { start: 660, end: 1080 });
        s.updatingRanges.set("worker-0", { start: 660, end: 1080 });
      },
    },
    {
      at: 1080, // 18s
      label: "Rebooting (LEDs off)",
      apply: (s, ev) => {
        s.captionTitle = "Bare-metal reboot";
        s.captionBody =
          "cp-0 and worker-0 power down into reboot: bezel lights and all LEDs turn off.";
        s.updatingRanges.delete("cp-0");
        s.updatingRanges.delete("worker-0");
        setLifecycle(s, ev, 1080, "cp-0", "rebooting", { power: "off", healthLed: "off" });
        setLifecycle(s, ev, 1080, "worker-0", "rebooting", { power: "off", healthLed: "off" });
      },
    },
    {
      at: 1380, // 23s
      label: "Bare-metal POST (amber blink)",
      apply: (s, ev) => {
        s.captionTitle = "Firmware POST";
        s.captionBody =
          "Servers enter bare-metal POST with blinking amber health LEDs before booting the new OS.";
        setLifecycle(s, ev, 1380, "cp-0", "post", { power: "post", healthLed: "amber" });
        setLifecycle(s, ev, 1380, "worker-0", "post", { power: "post", healthLed: "amber" });
      },
    },
    {
      at: 1740, // 29s
      label: "Starting kubelet (not-ready)",
      apply: (s, ev) => {
        s.captionTitle = "OS booted — node initializing";
        s.captionBody = "Nodes exit POST and bring up platform services on 4.22.24.";
        setLifecycle(s, ev, 1740, "cp-0", "not-ready", { power: "on", healthLed: "amber" });
        setLifecycle(s, ev, 1740, "worker-0", "not-ready", { power: "on", healthLed: "amber" });
      },
    },
    {
      at: 1860, // 31s
      label: "Ready on 4.22.24 + reschedule Pending",
      apply: (s, ev) => {
        s.captionTitle = "cp-0 & worker-0 Ready on 4.22.24";
        s.captionBody =
          "Version badges switch to green 4.22.24, health LEDs turn green, and Pending pods return to worker-0.";
        setNodeVersion(s, ev, 1860, "cp-0", TO_VERSION);
        setNodeVersion(s, ev, 1860, "worker-0", TO_VERSION);
        setLifecycle(s, ev, 1860, "cp-0", "ready", { schedulable: false, power: "on", healthLed: "green" });
        setLifecycle(s, ev, 1860, "worker-0", "ready", { schedulable: true, power: "on", healthLed: "green" });
        movePod(s, ev, 1890, "postgres-0", "worker-0");
        movePod(s, ev, 1910, "router-0", "worker-0");
      },
    },
    {
      at: 2040, // 34s
      label: "Wave 2: cp-1 & worker-1 cordon + drain",
      apply: (s, ev) => {
        s.captionTitle = "Rolling to cp-1 and worker-1";
        s.captionBody =
          "Second wave begins: worker-1 drains its pods onto the newly upgraded worker-0 and neighbors.";
        setLifecycle(s, ev, 2040, "cp-1", "cordoned", { schedulable: false, healthLed: "amber" });
        setLifecycle(s, ev, 2040, "worker-1", "draining", { schedulable: false, healthLed: "amber" });
        movePod(s, ev, 2050, "web-1", "worker-0");
        movePod(s, ev, 2065, "orders-0", "worker-0");
        movePod(s, ev, 2080, "reports-0", "worker-2");
        movePod(s, ev, 2095, "prom-0", "worker-3");
      },
    },
    {
      at: 2220, // 37s
      label: "Wave 2: OS write -> reboot -> POST",
      apply: (s, ev) => {
        setLifecycle(s, ev, 2220, "cp-1", "updating");
        setLifecycle(s, ev, 2220, "worker-1", "updating");
        s.updatingRanges.set("cp-1", { start: 2220, end: 2430 });
        s.updatingRanges.set("worker-1", { start: 2220, end: 2430 });
      },
    },
    {
      at: 2430, // 40.5s
      label: "Wave 2: rebooting",
      apply: (s, ev) => {
        s.updatingRanges.delete("cp-1");
        s.updatingRanges.delete("worker-1");
        setLifecycle(s, ev, 2430, "cp-1", "rebooting", { power: "off", healthLed: "off" });
        setLifecycle(s, ev, 2430, "worker-1", "rebooting", { power: "off", healthLed: "off" });
      },
    },
    {
      at: 2560, // 42.7s
      label: "Wave 2: POST",
      apply: (s, ev) => {
        setLifecycle(s, ev, 2560, "cp-1", "post", { power: "post", healthLed: "amber" });
        setLifecycle(s, ev, 2560, "worker-1", "post", { power: "post", healthLed: "amber" });
      },
    },
    {
      at: 2720, // 45.3s
      label: "Wave 2 Ready + Wave 3 (worker-4 fault demo)",
      apply: (s, ev) => {
        s.captionTitle = "Wave 2 complete; cp-2 and worker-4 begin";
        s.captionBody =
          "cp-1 and worker-1 return on 4.22.24. Now cp-2 finishes the control plane while worker-4 drains.";
        setNodeVersion(s, ev, 2720, "cp-1", TO_VERSION);
        setNodeVersion(s, ev, 2720, "worker-1", TO_VERSION);
        setLifecycle(s, ev, 2720, "cp-1", "ready", { schedulable: false, power: "on", healthLed: "green" });
        setLifecycle(s, ev, 2720, "worker-1", "ready", { schedulable: true, power: "on", healthLed: "green" });

        setLifecycle(s, ev, 2730, "cp-2", "updating", { schedulable: false, healthLed: "amber" });
        s.updatingRanges.set("cp-2", { start: 2730, end: 2940 });

        setLifecycle(s, ev, 2740, "worker-4", "draining", { schedulable: false, healthLed: "amber" });
        movePod(s, ev, 2745, "payments-2", "worker-1");
        movePod(s, ev, 2760, "catalog-1", "worker-1");
        movePod(s, ev, 2775, "router-1", "worker-1");
      },
    },
    {
      at: 2940, // 49s
      label: "cp-2 reboots, worker-4 writes OS",
      apply: (s, ev) => {
        s.updatingRanges.delete("cp-2");
        setLifecycle(s, ev, 2940, "cp-2", "rebooting", { power: "off", healthLed: "off" });
        setLifecycle(s, ev, 2940, "worker-4", "updating");
        s.updatingRanges.set("worker-4", { start: 2940, end: 3120 });
      },
    },
    {
      at: 3120, // 52s
      label: "cp-2 POST, worker-4 rebooting",
      apply: (s, ev) => {
        s.updatingRanges.delete("worker-4");
        setLifecycle(s, ev, 3120, "cp-2", "post", { power: "post", healthLed: "amber" });
        setLifecycle(s, ev, 3120, "worker-4", "rebooting", { power: "off", healthLed: "off" });
      },
    },
    {
      at: 3300, // 55s
      label: "cp-2 Ready (4.22.24) + worker-4 hardware FAULT",
      apply: (s, ev) => {
        s.currentPhaseId = "completed-cp";
        s.captionTitle = "Control plane 4.22.24 complete — worker-4 FAULT";
        s.captionBody =
          "cp-2 is green on 4.22.24, but worker-4 failed to return from reboot (red alert + FAULT badge).";
        setNodeVersion(s, ev, 3300, "cp-2", TO_VERSION);
        setLifecycle(s, ev, 3300, "cp-2", "ready", { schedulable: false, power: "on", healthLed: "green" });
        setLifecycle(s, ev, 3300, "worker-4", "failed", { schedulable: false, power: "faulted", healthLed: "red" });
      },
    },
  ];
}

export class DemoTimeline {
  private steps = buildSteps();
  private nextStepIdx = 0;
  private state: MutableDemoState;

  constructor() {
    this.state = this.createInitialState();
  }

  private createInitialState(): MutableDemoState {
    return {
      simSeconds: 0,
      nodes: new Map(initialNodes().map((n) => [n.id, { ...n }])),
      pods: new Map(initialPods().map((p) => [p.id, { ...p }])),
      currentPhaseId: "prechecks",
      captionTitle: "Cluster healthy on 4.21.0",
      captionBody:
        "3 control-plane 1U nodes (Rack A) and 6 worker 2U nodes (Racks B & C) running 20 pods.",
      updatingRanges: new Map(),
      finished: false,
    };
  }

  reset(): ClusterSnapshot {
    this.nextStepIdx = 0;
    this.state = this.createInitialState();
    return this.snapshot();
  }

  getStepMilestones(): { simSeconds: number; label: string }[] {
    return this.steps.map((s) => ({ simSeconds: s.at, label: s.label }));
  }

  advanceTo(targetSimSeconds: number): { snapshot: ClusterSnapshot; events: SimEvent[] } {
    const clamped = Math.max(0, Math.min(DEMO_TOTAL_SIM_SECONDS, targetSimSeconds));
    if (clamped < this.state.simSeconds) {
      this.reset();
    }

    const events: SimEvent[] = [];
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
    for (const [nodeId, range] of this.state.updatingRanges) {
      const node = this.state.nodes.get(nodeId);
      if (node && node.lifecycle === "updating") {
        const span = Math.max(1, range.end - range.start);
        node.progress = Math.max(0, Math.min(1, (clamped - range.start) / span));
      }
    }

    if (clamped >= DEMO_TOTAL_SIM_SECONDS) {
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
      platformId: "demo",
      platformName: "Cluster Demo",
      vocabulary: {
        node: "Node",
        group: "Pool",
        component: "Component",
        drain: "Drain",
        disruptionRule: "PDB",
      },
      fromVersion: FROM_VERSION,
      toVersion: TO_VERSION,
      clusterVersion: nodes
        .filter((n) => n.role === "control-plane")
        .every((n) => n.version === TO_VERSION)
        ? TO_VERSION
        : FROM_VERSION,
      phases: [
        { id: "prechecks", label: "Pre-checks" },
        { id: "nodes", label: "Node Rollout" },
        { id: "completed-cp", label: "Control Plane Done" },
      ],
      currentPhaseId: this.state.currentPhaseId,
      overallProgress: Math.min(1, this.state.simSeconds / DEMO_TOTAL_SIM_SECONDS),
      finished: this.state.finished,
      stalled: Boolean(failedNode),
      datacenter: {
        racks: RACKS,
        servers: SERVERS,
      },
      nodes,
      workloads: WORKLOADS,
      pods,
      components: [],
      groups: [],
      alerts: failedNode
        ? [
            {
              id: "node-fault",
              name: "NodeRebootTimeout",
              severity: "critical",
              message: `${failedNode.name} failed to return after reboot`,
              firedAtSimSeconds: 3300,
              nodeId: failedNode.id,
            },
          ]
        : [],
      caption: {
        title: this.state.captionTitle,
        body: this.state.captionBody,
      },
    };
  }
}
