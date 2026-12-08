import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type {
  ClusterSnapshot,
  NodeState,
  PodState,
  SimEvent,
  WorkloadState,
} from "../core/contracts";
import { withRackNetwork } from "../core/network";
import {
  CAPACITY_COLORS,
  CapacityAnimationTracker,
  classifyPriorityTier,
  computeCapacityPendingPodPosition,
  computeCapacityPendingTrayLayout,
  computeEvictedHuskPlacements,
  computeHpaGauges,
  computeOomPodBadges,
  computePendingPodChips,
  computeServerCapacityBars,
  computeSpareServerCables,
  getNodePressureConditions,
  getPodPriorityTier,
  getPodQosClass,
  hasCapacityData,
  hasHpaData,
  hasMemoryPressure,
  hasNodeCapacityBars,
  hasPriorityData,
  hasQosData,
  isOomPod,
  isUnjoinedServer,
  shortenPendingReason,
} from "./capacity";
import { SceneAnimationState } from "./animation";
import {
  computeAllPodPlacements,
  computeDatacenterLayout,
  isNodeCordoned,
  isNodeUpdatingOrFaulted,
} from "./layout";
import { computeResolvedNetworkLinks, resolveNetworkDevices } from "./network";

function makeLegacySnapshot(): ClusterSnapshot {
  const spec = withRackNetwork({
    fromVersion: "1.36.7",
    toVersion: "1.37.3",
    racks: [
      { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
      { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
      { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
    ],
    machines: [
      { id: "cp-0", name: "cp-0", role: "control-plane", groupId: "cp", rackId: "rack-a", slotU: 28, formFactor: "1U", model: "1U", capacityCpu: 8 },
      { id: "worker-0", name: "worker-0", role: "worker", groupId: "workers", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U", capacityCpu: 16 },
      { id: "worker-3", name: "worker-3", role: "worker", groupId: "workers", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U", capacityCpu: 16 },
    ],
    groups: [
      { id: "cp", name: "Control Plane", maxUnavailable: 1 },
      { id: "workers", name: "Workers", maxUnavailable: 1 },
    ],
    workloads: [
      { id: "web", name: "web-frontend", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 0 },
    ],
  });

  return {
    simSeconds: 0,
    platformId: "kubernetes",
    platformName: "Kubernetes",
    vocabulary: {
      node: "Node",
      group: "Pool",
      component: "Component",
      drain: "Drain",
      disruptionRule: "PodDisruptionBudget",
      workloadInstance: "Pod",
    },
    fromVersion: spec.fromVersion,
    toVersion: spec.toVersion,
    clusterVersion: spec.fromVersion,
    phases: [{ id: "p1", label: "Running" }],
    currentPhaseId: "p1",
    overallProgress: 0,
    finished: false,
    stalled: false,
    datacenter: {
      racks: spec.racks,
      servers: spec.machines.map((m) => ({
        id: m.id,
        rackId: m.rackId,
        slotU: m.slotU,
        formFactor: m.formFactor,
        model: m.model,
      })),
      networkDevices: spec.networkDevices,
      networkLinks: spec.networkLinks,
    },
    nodes: spec.machines.map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      groupId: m.groupId,
      lifecycle: "ready",
      schedulable: m.role === "worker",
      version: spec.fromVersion,
      power: "on",
      healthLed: "green",
      capacityCpu: m.capacityCpu,
      allocatedCpu: m.role === "worker" ? 4 : 1,
    })),
    workloads: [
      {
        id: "web",
        name: "web-frontend",
        kind: "app",
        replicas: 2,
        cpuPerReplica: 2,
        colorIndex: 0,
        availableReplicas: 2,
      },
    ],
    pods: [
      { id: "web-0", workloadId: "web", nodeId: "worker-0", phase: "running" },
      { id: "web-1", workloadId: "web", nodeId: "worker-3", phase: "running" },
    ],
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Legacy", body: "No capacity fields." },
  };
}

function makeCapacitySnapshot(overrides?: Partial<ClusterSnapshot>): ClusterSnapshot {
  const spec = withRackNetwork({
    fromVersion: "1.37.3",
    toVersion: "1.37.3",
    racks: [
      { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
      { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
      { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
    ],
    machines: [
      { id: "cp-0", name: "cp-0", role: "control-plane", groupId: "cp", rackId: "rack-a", slotU: 28, formFactor: "1U", model: "1U", capacityCpu: 8, capacityMemoryGiB: 32 },
      { id: "worker-0", name: "worker-0", role: "worker", groupId: "workers", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U", capacityCpu: 16, capacityMemoryGiB: 128 },
      { id: "worker-3", name: "worker-3", role: "worker", groupId: "workers", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U", capacityCpu: 16, capacityMemoryGiB: 128 },
      { id: "worker-6", name: "worker-6", role: "worker", groupId: "workers", rackId: "rack-c", slotU: 10, formFactor: "2U", model: "2U", capacityCpu: 16, capacityMemoryGiB: 128, joined: false },
    ],
    groups: [
      { id: "cp", name: "Control Plane", maxUnavailable: 1 },
      { id: "workers", name: "Workers", maxUnavailable: 1 },
    ],
    workloads: [],
  });

  const nodes: NodeState[] = [
    {
      id: "cp-0",
      name: "cp-0",
      role: "control-plane",
      groupId: "cp",
      lifecycle: "ready",
      schedulable: false,
      version: "v1.37.3",
      power: "on",
      healthLed: "green",
      capacityCpu: 8,
      allocatedCpu: 2,
      capacityMemoryGiB: 32,
      allocatedMemoryGiB: 6,
      usedCpu: 0.9,
      usedMemoryGiB: 4.2,
      joined: true,
    },
    {
      id: "worker-0",
      name: "worker-0",
      role: "worker",
      groupId: "workers",
      lifecycle: "ready",
      schedulable: true,
      version: "v1.37.3",
      power: "on",
      healthLed: "green",
      capacityCpu: 16,
      allocatedCpu: 15.2,
      capacityMemoryGiB: 128,
      allocatedMemoryGiB: 48,
      usedCpu: 4.0,
      usedMemoryGiB: 28,
      joined: true,
    },
    {
      id: "worker-3",
      name: "worker-3",
      role: "worker",
      groupId: "workers",
      lifecycle: "ready",
      schedulable: true,
      version: "v1.37.3",
      power: "on",
      healthLed: "green",
      capacityCpu: 16,
      allocatedCpu: 15.4,
      capacityMemoryGiB: 128,
      allocatedMemoryGiB: 52,
      usedCpu: 3.8,
      usedMemoryGiB: 30,
      joined: true,
    },
    {
      id: "worker-6",
      name: "worker-6",
      role: "worker",
      groupId: "workers",
      lifecycle: "not-ready",
      schedulable: false,
      version: "v1.37.3",
      power: "on",
      healthLed: "off",
      capacityCpu: 16,
      allocatedCpu: 0,
      capacityMemoryGiB: 128,
      allocatedMemoryGiB: 0,
      usedCpu: 0,
      usedMemoryGiB: 0,
      joined: false,
    },
  ];

  const workloads: WorkloadState[] = [
    {
      id: "web-frontend",
      name: "web-frontend",
      kind: "app",
      replicas: 3,
      cpuPerReplica: 2,
      memoryPerReplicaGiB: 4,
      colorIndex: 0,
      availableReplicas: 3,
      resources: {
        namespace: "shop",
        cpuLimitPerReplica: 4,
        memoryLimitPerReplicaGiB: 8,
        cpuUsagePerReplica: 1.4,
        memoryUsagePerReplicaGiB: 2.0,
        qosClass: "Burstable",
        priority: 0,
      },
      hpa: {
        minReplicas: 3,
        maxReplicas: 10,
        targetCpuUtilizationPercent: 70,
        currentCpuUtilizationPercent: 70,
        desiredReplicas: 3,
      },
    },
    {
      id: "payments-api",
      name: "payments-api",
      kind: "app",
      replicas: 2,
      cpuPerReplica: 2,
      memoryPerReplicaGiB: 4,
      colorIndex: 1,
      availableReplicas: 2,
      resources: {
        namespace: "shop",
        cpuUsagePerReplica: 0.6,
        memoryUsagePerReplicaGiB: 1.5,
        qosClass: "Burstable",
        priorityClassName: "business-critical",
        priority: 100000,
      },
    },
    {
      id: "postgres",
      name: "postgres",
      kind: "app",
      replicas: 1,
      cpuPerReplica: 4,
      memoryPerReplicaGiB: 16,
      colorIndex: 5,
      availableReplicas: 1,
      resources: {
        namespace: "data",
        cpuLimitPerReplica: 4,
        memoryLimitPerReplicaGiB: 16,
        cpuUsagePerReplica: 1.1,
        memoryUsagePerReplicaGiB: 12,
        qosClass: "Guaranteed",
        priority: 0,
      },
    },
    {
      id: "image-resizer",
      name: "image-resizer",
      kind: "app",
      replicas: 1,
      cpuPerReplica: 0,
      memoryPerReplicaGiB: 0,
      colorIndex: 6,
      availableReplicas: 1,
      resources: {
        namespace: "media",
        cpuUsagePerReplica: 0.2,
        memoryUsagePerReplicaGiB: 1.2,
        qosClass: "BestEffort",
        priority: 0,
      },
    },
    {
      id: "reports-batch",
      name: "reports-batch",
      kind: "app",
      replicas: 2,
      cpuPerReplica: 4,
      memoryPerReplicaGiB: 8,
      colorIndex: 4,
      availableReplicas: 2,
      resources: {
        namespace: "reports",
        cpuUsagePerReplica: 0.3,
        memoryUsagePerReplicaGiB: 1.5,
        qosClass: "Burstable",
        priorityClassName: "batch-low",
        priority: -10,
      },
    },
  ];

  const pods: PodState[] = [
    { id: "web-0", workloadId: "web-frontend", nodeId: "worker-0", phase: "running" },
    { id: "web-1", workloadId: "web-frontend", nodeId: "worker-3", phase: "running" },
    { id: "pay-0", workloadId: "payments-api", nodeId: "worker-0", phase: "running" },
    { id: "pg-0", workloadId: "postgres", nodeId: "worker-3", phase: "running" },
    { id: "img-0", workloadId: "image-resizer", nodeId: "worker-0", phase: "running" },
    { id: "rep-0", workloadId: "reports-batch", nodeId: "worker-3", phase: "running" },
  ];

  return {
    simSeconds: 0,
    platformId: "kubernetes",
    platformName: "Kubernetes",
    vocabulary: {
      node: "Node",
      group: "Pool",
      component: "Component",
      drain: "Drain",
      disruptionRule: "PodDisruptionBudget",
      workloadInstance: "Pod",
    },
    fromVersion: "v1.37.3",
    toVersion: "v1.37.3",
    clusterVersion: "v1.37.3",
    phases: [{ id: "p1", label: "Capacity" }],
    currentPhaseId: "p1",
    overallProgress: 0,
    finished: false,
    stalled: false,
    datacenter: {
      racks: spec.racks,
      servers: spec.machines.map((m) => ({
        id: m.id,
        rackId: m.rackId,
        slotU: m.slotU,
        formFactor: m.formFactor,
        model: m.model,
      })),
      networkDevices: spec.networkDevices,
      networkLinks: spec.networkLinks,
    },
    nodes,
    workloads,
    pods,
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Capacity", body: "Lesson 10 test snapshot." },
    capacity: {
      failedPods: [],
      priorityClasses: [
        { name: "system-cluster-critical", value: 2000000000, builtIn: true },
        { name: "business-critical", value: 100000 },
        { name: "batch-low", value: -10 },
      ],
      quotas: [],
      limitRanges: [],
      joinTokens: [],
    },
    ...overrides,
  };
}

describe("Lessons 1–9 zero-impact gating", () => {
  it("keeps all capacity predicates and bars dormant on legacy snapshots", () => {
    const snap = makeLegacySnapshot();
    expect(hasCapacityData(snap)).toBe(false);
    expect(hasQosData(snap)).toBe(false);
    expect(hasPriorityData(snap)).toBe(false);
    expect(hasHpaData(snap)).toBe(false);
    for (const node of snap.nodes) {
      expect(isUnjoinedServer(node)).toBe(false);
      expect(hasNodeCapacityBars(node)).toBe(false);
      expect(computeServerCapacityBars(node)).toBeNull();
      expect(hasMemoryPressure(node)).toBe(false);
    }

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const { links } = computeResolvedNetworkLinks(snap, layout);
    const workerDataLinks = links.filter(
      (l) =>
        l.layout.role === "data" &&
        ((l.layout.a.kind === "server" && l.layout.a.id === "worker-0") ||
          (l.layout.b.kind === "server" && l.layout.b.id === "worker-0")),
    );
    expect(workerDataLinks.length).toBe(2);
    expect(workerDataLinks.some((l) => l.active && l.showBeads)).toBe(true);
  });
});

describe("1. Server face capacity bars (requested vs used + allocatable)", () => {
  it("highlights the idle-but-full gap (~95% requested vs ~25% used)", () => {
    const snap = makeCapacitySnapshot();
    const worker0 = snap.nodes.find((n) => n.id === "worker-0")!;
    const bars = computeServerCapacityBars(worker0);
    expect(bars).not.toBeNull();
    expect(bars!.cpu.requestedPct).toBe(95);
    expect(bars!.cpu.usedPct).toBe(25);
    expect(bars!.cpu.idleGapFraction).toBeCloseTo(0.7, 2);
    expect(bars!.cpu.isIdleButFull).toBe(true);
    expect(bars!.cpu.reqColorHex).toBe(CAPACITY_COLORS.reqFull);
    expect(bars!.cpu.useColorHex).toBe(CAPACITY_COLORS.useBar);
    expect(bars!.memory).not.toBeNull();
    expect(bars!.memory!.requestedPct).toBe(38);
    expect(bars!.memory!.usedPct).toBe(22);
  });

  it("clears the idle gap alert after right-sizing and flags memory pressure leaks", () => {
    const snap = makeCapacitySnapshot();
    const rightSized: NodeState = {
      ...snap.nodes.find((n) => n.id === "worker-0")!,
      allocatedCpu: 9.0, // ~56%
      usedCpu: 4.0, // 25%
      allocatedMemoryGiB: 40,
      usedMemoryGiB: 124, // memory leak past requested!
      pressure: ["MemoryPressure"],
    };
    const bars = computeServerCapacityBars(rightSized)!;
    expect(bars.cpu.isIdleButFull).toBe(false);
    expect(bars.cpu.reqColorHex).toBe(CAPACITY_COLORS.reqNormal);
    expect(bars.hasMemoryPressure).toBe(true);
    expect(bars.memory!.isOverRequested).toBe(true);
    expect(bars.memory!.useColorHex).toBe(CAPACITY_COLORS.useOver);
    expect(bars.memory!.reqColorHex).toBe(CAPACITY_COLORS.reqFull);
  });

  it("returns null for unjoined spare servers", () => {
    const snap = makeCapacitySnapshot();
    const spare = snap.nodes.find((n) => n.id === "worker-6")!;
    expect(isUnjoinedServer(spare)).toBe(true);
    expect(hasNodeCapacityBars(spare)).toBe(false);
    expect(computeServerCapacityBars(spare)).toBeNull();
  });
});

describe("2. Overhead Pending tray, reason chips & flights", () => {
  it("positions the overhead Pending tray cleanly above compute servers and below switches", () => {
    const snap = makeCapacitySnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const tray = computeCapacityPendingTrayLayout(layout);

    const maxServerTopY = Math.max(...layout.servers.map((s) => s.topY));
    const computeRackIds = new Set(
      layout.racks.filter((r) => r.rack.kind !== "network").map((r) => r.rack.id),
    );
    const minSwitchBottomY = Math.min(
      ...layout.networkDevices
        .filter((d) => computeRackIds.has(d.rackId))
        .map((d) => d.bottomY),
    );

    expect(tray.trayY).toBeGreaterThan(maxServerTopY + 0.4);
    expect(tray.trayY).toBeLessThan(minSwitchBottomY - 0.3);
    expect(tray.width).toBeGreaterThanOrEqual(3.6);

    const p0 = computeCapacityPendingPodPosition(tray, 0, 3);
    const p1 = computeCapacityPendingPodPosition(tray, 1, 3);
    const p2 = computeCapacityPendingPodPosition(tray, 2, 3);
    expect(p0.x).toBeLessThan(p1.x);
    expect(p1.x).toBeLessThan(p2.x);
    expect(p0.y).toBeGreaterThan(tray.trayY);
  });

  it("shortens v1.37.3 FailedScheduling messages into crisp reason chips", () => {
    expect(
      shortenPendingReason(
        "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu. no new claims to deallocate, preemption: 0/9 nodes are available: 3 Preemption is not helpful for scheduling, 6 No preemption victims found for incoming pod.",
      ),
    ).toBe("Insufficient cpu");
    expect(
      shortenPendingReason("0/9 nodes are available: 3 node(s) had untolerated taint(s)."),
    ).toBe("untolerated taint");
    expect(
      shortenPendingReason("0/9 nodes are available: 6 Insufficient memory."),
    ).toBe("Insufficient memory");
    expect(shortenPendingReason("node(s) were unschedulable")).toBe("unschedulable");
    expect(shortenPendingReason("0/9 nodes are available", "worker-3")).toBe(
      "preempting → worker-3",
    );
  });

  it("flies scheduled Pods from the overhead Pending tray to the target worker node", () => {
    const snap1 = makeCapacitySnapshot();
    snap1.pods.push({
      id: "ord-pending-0",
      workloadId: "payments-api",
      nodeId: null,
      phase: "pending",
      reason: "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu.",
    });

    const layout = computeDatacenterLayout(snap1.datacenter.racks, snap1.datacenter.servers, {
      networkDevices: snap1.datacenter.networkDevices,
    });
    const tray = computeCapacityPendingTrayLayout(layout);
    const p1 = computeAllPodPlacements(snap1, layout, undefined, (i, total) =>
      computeCapacityPendingPodPosition(tray, i, total),
    );
    const pendingPos = p1.targets.get("ord-pending-0")!;
    expect(pendingPos.y).toBeGreaterThan(tray.trayY);

    const chips = computePendingPodChips(snap1, p1.targets, tray);
    expect(chips).toHaveLength(1);
    expect(chips[0]!.reasonChip).toBe("Insufficient cpu");

    const anim = new SceneAnimationState();
    anim.syncSnapshot(snap1, layout, p1.targets, null, p1.scales);
    anim.step(0.05, snap1, p1.targets, p1.scales);

    // Schedule onto worker-3
    const snap2: ClusterSnapshot = {
      ...snap1,
      simSeconds: 10,
      pods: snap1.pods.map((p) =>
        p.id === "ord-pending-0"
          ? { ...p, nodeId: "worker-3", phase: "running", reason: undefined }
          : p,
      ),
    };
    const p2 = computeAllPodPlacements(snap2, layout, undefined, (i, total) =>
      computeCapacityPendingPodPosition(tray, i, total),
    );
    const events: SimEvent[] = [
      { type: "pod-scheduled", at: 10, podId: "ord-pending-0", toNodeId: "worker-3" },
    ];
    anim.handleEvents(events, snap2, layout, null, tray.origin);
    anim.syncSnapshot(snap2, layout, p2.targets, null, p2.scales);

    const mid = anim.step(0.4, snap2, p2.targets, p2.scales);
    const arc = mid.flightArcs.find((a) => a.podId === "ord-pending-0");
    expect(arc).toBeDefined();
    expect(arc!.from.distanceTo(pendingPos)).toBeLessThan(0.05);
    expect(arc!.to.distanceTo(p2.targets.get("ord-pending-0")!)).toBeLessThan(0.05);
  });
});

describe("3. Spare unjoined server (worker-6) & join lifecycle", () => {
  it("treats unjoined server as non-cordoned, non-faulted, with dim/unlit data cables and switch ports off", () => {
    const snap = makeCapacitySnapshot();
    const spare = snap.nodes.find((n) => n.id === "worker-6")!;
    expect(isUnjoinedServer(spare)).toBe(true);
    expect(isNodeCordoned(spare)).toBe(false);
    expect(isNodeUpdatingOrFaulted(spare)).toBe(false);

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const { links } = computeResolvedNetworkLinks(snap, layout);
    const w6DataLinks = links.filter(
      (l) =>
        l.layout.role === "data" &&
        ((l.layout.a.kind === "server" && l.layout.a.id === "worker-6") ||
          (l.layout.b.kind === "server" && l.layout.b.id === "worker-6")),
    );
    expect(w6DataLinks).toHaveLength(2);
    for (const l of w6DataLinks) {
      expect(l.active).toBe(false);
      expect(l.showBeads).toBe(false);
      expect(l.opacity).toBeLessThan(0.3);
      expect(l.pattern).toBe("dashed");
    }

    const devicesBefore = resolveNetworkDevices(snap, layout);
    const leafC1Before = devicesBefore.find((d) => d.placement.device.id === "leaf-c1")!;
    expect(leafC1Before.upPorts).toBeLessThan(leafC1Before.connectedPorts);

    // Transition: joined=true, lifecycle=not-ready -> still dim cables until Ready
    const snapJoining: ClusterSnapshot = {
      ...snap,
      simSeconds: 60,
      nodes: snap.nodes.map((n) =>
        n.id === "worker-6"
          ? { ...n, joined: true, lifecycle: "not-ready", readyCondition: "False", healthLed: "amber" }
          : n,
      ),
    };
    const linksJoining = computeResolvedNetworkLinks(snapJoining, layout).links.filter(
      (l) =>
        l.layout.role === "data" &&
        ((l.layout.a.kind === "server" && l.layout.a.id === "worker-6") ||
          (l.layout.b.kind === "server" && l.layout.b.id === "worker-6")),
    );
    expect(linksJoining.every((l) => !l.active && !l.showBeads)).toBe(true);

    // CNI pod drops in onto newly-joined NotReady worker-6
    const anim = new SceneAnimationState();
    const pInit = computeAllPodPlacements(snap, layout);
    anim.syncSnapshot(snap, layout, pInit.targets, null, pInit.scales);

    const snapWithCni: ClusterSnapshot = {
      ...snapJoining,
      simSeconds: 70,
      pods: [
        ...snapJoining.pods,
        { id: "cni-w6", workloadId: "web-frontend", nodeId: "worker-6", phase: "starting" },
      ],
    };
    const pCni = computeAllPodPlacements(snapWithCni, layout);
    anim.syncSnapshot(snapWithCni, layout, pCni.targets, null, pCni.scales);
    const dropStep = anim.step(0.15, snapWithCni, pCni.targets, pCni.scales);
    const cniArc = dropStep.flightArcs.find((a) => a.podId === "cni-w6");
    expect(cniArc).toBeDefined();
    expect(cniArc!.from.y).toBeGreaterThan(cniArc!.to.y + 0.5);

    // Transition: Ready -> data cables light up and switch port comes up
    const snapReady: ClusterSnapshot = {
      ...snapWithCni,
      simSeconds: 95,
      nodes: snapWithCni.nodes.map((n) =>
        n.id === "worker-6"
          ? { ...n, joined: true, lifecycle: "ready", readyCondition: "True", schedulable: true, healthLed: "green" }
          : n,
      ),
    };
    const linksReady = computeResolvedNetworkLinks(snapReady, layout).links.filter(
      (l) =>
        l.layout.role === "data" &&
        ((l.layout.a.kind === "server" && l.layout.a.id === "worker-6") ||
          (l.layout.b.kind === "server" && l.layout.b.id === "worker-6")),
    );
    expect(linksReady.some((l) => l.active && l.showBeads && l.opacity > 0.8)).toBe(true);
    const leafC1After = resolveNetworkDevices(snapReady, layout).find(
      (d) => d.placement.device.id === "leaf-c1",
    )!;
    expect(leafC1After.upPorts).toBeGreaterThan(leafC1Before.upPorts);

    // Spare cable tracker records unjoined -> not-ready -> ready + join flash
    const tracker = new CapacityAnimationTracker();
    tracker.syncSnapshot(snap, pInit.targets);
    expect(tracker.getTrackedSpareServers().has("worker-6")).toBe(true);
    const cablesUnjoined = computeSpareServerCables(
      snap,
      layout,
      tracker.getTrackedSpareServers(),
      tracker.getJoinFlashMap(),
    );
    expect(cablesUnjoined[0]!.state).toBe("unjoined");

    tracker.syncSnapshot(snapJoining, pCni.targets);
    expect(tracker.getJoinFlashStrength("worker-6")).toBeGreaterThan(0.5);
    const cablesNotReady = computeSpareServerCables(
      snapJoining,
      layout,
      tracker.getTrackedSpareServers(),
      tracker.getJoinFlashMap(),
    );
    expect(cablesNotReady[0]!.state).toBe("not-ready");

    tracker.syncSnapshot(snapReady, pCni.targets);
    const cablesReady = computeSpareServerCables(
      snapReady,
      layout,
      tracker.getTrackedSpareServers(),
      tracker.getJoinFlashMap(),
    );
    expect(cablesReady[0]!.state).toBe("ready");
    expect(cablesReady[0]!.joinFlash).toBeGreaterThan(0.5);
  });
});

describe("4. Memory pressure, Evicted husks & OOM-kill flash", () => {
  it("places Evicted husks under the evicted node and clears them when deleted", () => {
    const snap = makeCapacitySnapshot({
      nodes: makeCapacitySnapshot().nodes.map((n) =>
        n.id === "worker-0"
          ? {
              ...n,
              pressure: ["MemoryPressure"],
              taints: ["node.kubernetes.io/memory-pressure:NoSchedule"],
            }
          : n,
      ),
      capacity: {
        failedPods: [
          {
            id: "img-0",
            name: "image-resizer-6d8f7c9b5-k2x8p",
            namespace: "media",
            workloadId: "image-resizer",
            nodeId: "worker-0",
            reason: "Evicted",
            message:
              "The node was low on resource: memory. Threshold quantity: 100Mi, available: 91236Ki.",
            atSimSeconds: 120,
          },
          {
            id: "rep-old",
            name: "reports-batch-7b9c-x91q",
            namespace: "reports",
            workloadId: "reports-batch",
            nodeId: "worker-0",
            reason: "Evicted",
            message: "The node was low on resource: memory.",
            atSimSeconds: 130,
          },
        ],
        priorityClasses: [],
        quotas: [],
        limitRanges: [],
        joinTokens: [],
      },
    });

    const w0 = snap.nodes.find((n) => n.id === "worker-0")!;
    expect(hasMemoryPressure(w0)).toBe(true);
    expect(getNodePressureConditions(w0)).toEqual(["MemoryPressure"]);

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const { husks, badges } = computeEvictedHuskPlacements(snap, layout);
    expect(husks).toHaveLength(2);
    expect(badges).toHaveLength(1);
    expect(badges[0]!.label).toBe("Evicted ×2");
    const srv = layout.serverById.get("worker-0")!;
    // Node has MemoryPressure taint banner below shelf (-0.095, bottom at -0.194);
    // Evicted husks & badge must drop cleanly below the taint banner without overlap.
    expect(husks[0]!.position.y).toBeLessThan(srv.shelfCenterY - 0.25);
    expect(badges[0]!.position.y).toBeLessThan(srv.shelfCenterY - 0.25);

    // Pop-out animation on node-pressure eviction
    const tracker = new CapacityAnimationTracker();
    const placements = computeAllPodPlacements(snap, layout);
    tracker.syncSnapshot(snap, placements.targets);
    tracker.handleEvents(
      [{ type: "pod-evicted", at: 120, podId: "img-0", fromNodeId: "worker-0", reason: "node-pressure" }],
      snap,
      layout,
    );
    const step = tracker.step(0.1);
    expect(step.evictedPopOuts).toHaveLength(1);
    expect(step.evictedPopOuts[0]!.nodeId).toBe("worker-0");

    // Deleting failedPods removes husks
    const cleaned = makeCapacitySnapshot();
    const afterClean = computeEvictedHuskPlacements(cleaned, layout);
    expect(afterClean.husks).toHaveLength(0);
    expect(afterClean.badges).toHaveLength(0);
  });

  it("triggers OOM flash, restart counter, and backoff countdown for OOMKilled containers", () => {
    const snap = makeCapacitySnapshot({ simSeconds: 200 });
    snap.pods = snap.pods.map((p) =>
      p.id === "img-0"
        ? {
            ...p,
            phase: "crashed",
            crashCount: 3,
            restartAtSimSeconds: 240,
            statusText: "CrashLoopBackOff",
            lastTerminationReason: "OOMKilled",
          }
        : p,
    );

    const imgPod = snap.pods.find((p) => p.id === "img-0")!;
    expect(isOomPod(imgPod)).toBe(true);

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const placements = computeAllPodPlacements(snap, layout);
    const tracker = new CapacityAnimationTracker();
    tracker.syncSnapshot(snap, placements.targets);
    tracker.handleEvents(
      [{ type: "pod-crashed", at: 200, podId: "img-0", nodeId: "worker-0", crashCount: 3, reason: "OOMKilled" }],
      snap,
      layout,
    );

    const flashNow = tracker.getOomFlashStrength("img-0");
    expect(flashNow).toBeGreaterThan(0.8);

    const badges = computeOomPodBadges(
      snap,
      placements.targets,
      tracker.getBackoffWindowMap(),
      tracker.getOomFlashMap(),
    );
    expect(badges).toHaveLength(1);
    expect(badges[0]!.statusLabel).toBe("OOMKilled");
    expect(badges[0]!.crashCount).toBe(3);
    expect(badges[0]!.restartInSeconds).toBe(40);

    // After flash decays, statusLabel settles to CrashLoopBackOff while countdown progresses
    for (let i = 0; i < 20; i++) tracker.step(0.1);
    const snapLater = { ...snap, simSeconds: 220 };
    const badgesLater = computeOomPodBadges(
      snapLater,
      placements.targets,
      tracker.getBackoffWindowMap(),
      tracker.getOomFlashMap(),
    );
    expect(badgesLater[0]!.statusLabel).toBe("CrashLoopBackOff");
    expect(badgesLater[0]!.restartInSeconds).toBe(20);
    expect(badgesLater[0]!.backoffProgress).toBeCloseTo(0.5, 2);
  });
});

describe("5. Priority chevrons, QoS borders & Preemption fade-out", () => {
  it("classifies priority tiers and QoS classes accurately", () => {
    expect(classifyPriorityTier(undefined)).toBe("none");
    expect(classifyPriorityTier(-10)).toBe("none");
    expect(classifyPriorityTier(0)).toBe("none");
    expect(classifyPriorityTier(100000)).toBe("high");
    expect(classifyPriorityTier(2000000000)).toBe("critical");

    const snap = makeCapacitySnapshot();
    const wlById = new Map(snap.workloads.map((w) => [w.id, w]));
    expect(getPodQosClass(snap.pods.find((p) => p.id === "pg-0")!, wlById)).toBe("Guaranteed");
    expect(getPodQosClass(snap.pods.find((p) => p.id === "web-0")!, wlById)).toBe("Burstable");
    expect(getPodQosClass(snap.pods.find((p) => p.id === "img-0")!, wlById)).toBe("BestEffort");

    expect(getPodPriorityTier(snap.pods.find((p) => p.id === "pay-0")!, wlById)).toBe("high");
    expect(getPodPriorityTier(snap.pods.find((p) => p.id === "rep-0")!, wlById)).toBe("none");
  });

  it("animates preempted victim fade-out with Preempted label without conflicting drain flight", () => {
    const snap = makeCapacitySnapshot({ simSeconds: 50 });
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const placements = computeAllPodPlacements(snap, layout);

    const anim = new SceneAnimationState();
    anim.syncSnapshot(snap, layout, placements.targets, null, placements.scales);

    const tracker = new CapacityAnimationTracker();
    tracker.syncSnapshot(snap, placements.targets);

    const evs: SimEvent[] = [
      { type: "pod-evicted", at: 50, podId: "rep-0", fromNodeId: "worker-3", reason: "preemption" },
    ];
    anim.handleEvents(evs, snap, layout);
    tracker.handleEvents(evs, snap, layout);

    // Generic drain flight is NOT spawned for preemption victim
    const animStep = anim.step(0.1, snap, placements.targets, placements.scales);
    expect(animStep.flightArcs.some((a) => a.podId === "rep-0")).toBe(false);

    // Preempted fade-out + label IS active
    const capStep = tracker.step(0.2);
    expect(capStep.preemptedFadeOuts).toHaveLength(1);
    expect(capStep.preemptedFadeOuts[0]!.workloadName).toBe("reports-batch");
    expect(capStep.preemptedFadeOuts[0]!.opacity).toBeGreaterThan(0);
    expect(capStep.preemptedFadeOuts[0]!.labelPosition.y).toBeGreaterThan(
      capStep.preemptedFadeOuts[0]!.position.y,
    );

    // Completes cleanly after duration
    for (let i = 0; i < 30; i++) tracker.step(0.1);
    const done = tracker.step(0.1);
    expect(done.preemptedFadeOuts).toHaveLength(0);
  });
});

describe("6. HPA replica gauge", () => {
  it("computes normal and ceiling-limited (amber) HPA gauges over workload Pods", () => {
    const snap = makeCapacitySnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const placements = computeAllPodPlacements(snap, layout);

    const normalGauges = computeHpaGauges(snap, placements.targets, layout);
    expect(normalGauges).toHaveLength(1);
    expect(normalGauges[0]!.workloadName).toBe("web-frontend");
    expect(normalGauges[0]!.currentReplicas).toBe(3);
    expect(normalGauges[0]!.minReplicas).toBe(3);
    expect(normalGauges[0]!.maxReplicas).toBe(10);
    expect(normalGauges[0]!.isLimited).toBe(false);
    // HPA gauge floats cleanly in the overhead lane above all compute servers & rack labels
    // and strictly below the overhead Pending tray (never occluding worker-0 or Preempted labels).
    const maxServerTopY = Math.max(...layout.servers.map((s) => s.topY));
    const tray = computeCapacityPendingTrayLayout(layout);
    expect(normalGauges[0]!.position.y).toBeGreaterThan(maxServerTopY + 0.45);
    expect(normalGauges[0]!.position.y + 0.21).toBeLessThan(tray.trayY - 0.15);

    // At ceiling with TooManyReplicas + 2 Pending replicas
    const snapAtCeiling: ClusterSnapshot = {
      ...snap,
      workloads: snap.workloads.map((w) =>
        w.id === "web-frontend"
          ? {
              ...w,
              replicas: 10,
              availableReplicas: 8,
              hpa: {
                minReplicas: 3,
                maxReplicas: 10,
                targetCpuUtilizationPercent: 70,
                currentCpuUtilizationPercent: 130,
                desiredReplicas: 13,
                limitedReason: "TooManyReplicas",
              },
            }
          : w,
      ),
      pods: [
        ...snap.pods,
        { id: "web-p1", workloadId: "web-frontend", nodeId: null, phase: "pending", reason: "Insufficient cpu" },
        { id: "web-p2", workloadId: "web-frontend", nodeId: null, phase: "pending", reason: "Insufficient cpu" },
      ],
    };
    const ceilingGauges = computeHpaGauges(snapAtCeiling, placements.targets, layout);
    expect(ceilingGauges).toHaveLength(1);
    expect(ceilingGauges[0]!.isLimited).toBe(true);
    expect(ceilingGauges[0]!.limitedReason).toBe("TooManyReplicas");
    expect(ceilingGauges[0]!.currentReplicas).toBe(10);
    expect(ceilingGauges[0]!.pendingReplicas).toBe(2);
    expect(ceilingGauges[0]!.currentCpuPercent).toBe(130);
  });
});

describe("7. Rewind & restart safety", () => {
  it("clears transient flashes and tracked spare servers cleanly on clock rewind", () => {
    const snap = makeCapacitySnapshot({ simSeconds: 100 });
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const placements = computeAllPodPlacements(snap, layout);
    const tracker = new CapacityAnimationTracker();

    tracker.syncSnapshot(snap, placements.targets);
    tracker.handleEvents(
      [{ type: "pod-evicted", at: 100, podId: "rep-0", fromNodeId: "worker-3", reason: "preemption" }],
      snap,
      layout,
    );
    expect(tracker.step(0.05).preemptedFadeOuts).toHaveLength(1);

    // Rewind to simSeconds = 0 (scenario restart)
    const restarted = makeCapacitySnapshot({ simSeconds: 0 });
    tracker.syncSnapshot(restarted, placements.targets);
    expect(tracker.step(0.05).preemptedFadeOuts).toHaveLength(0);
    expect(tracker.getOomFlashMap().size).toBe(0);
  });
});
