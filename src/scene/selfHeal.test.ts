import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, NodeState } from "../core/contracts";
import { SceneAnimationState } from "./animation";
import {
  CAMERA_FOV_DEG,
  computeAllPodPlacements,
  computeAutoFollowFraming,
  computeDatacenterLayout,
  computePresetCameraFraming,
  computeVmPlacements,
} from "./layout";
import {
  HEADROOM_USED_THRESHOLD,
  SELF_HEAL_BANNER_Z,
  SelfHealAnimationTracker,
  computeCrashedPodBadges,
  computeRackAzCapacitySummaries,
  computeSelfHealHudPlacements,
  deriveDeadVmBadgeLabel,
  deriveSelfHealBannerVisual,
  deriveTwoLayerStripState,
  deriveVmSelfHealPlateInfo,
  evaluateVmHopArc,
  formatSimDuration,
  getNodeCapacityMetrics,
  hasAnySelfHealSignals,
  hasCrashedPods,
  hasHostStates,
  hasSelfHealingState,
  hasSuspectPods,
  isVmDeadState,
  resolveHostVisualState,
} from "./selfHeal";

function makeBaseVmSnapshot(overrides: Partial<ClusterSnapshot> = {}): ClusterSnapshot {
  return {
    simSeconds: 0,
    platformId: "generic-vm",
    platformName: "Generic VM Platform",
    vocabulary: {
      node: "Cell",
      group: "Instance Group",
      component: "Job",
      drain: "Evacuate",
      disruptionRule: "Availability Rule",
      host: "Hypervisor host",
      workloadInstance: "App instance",
      operation: "Deploy",
    },
    fromVersion: "11.0.4",
    toVersion: "11.0.5",
    clusterVersion: "11.0.4",
    phases: [{ id: "watch", label: "Watch" }],
    currentPhaseId: "watch",
    overallProgress: 0.2,
    finished: false,
    stalled: false,
    datacenter: {
      racks: [
        { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42, zone: "z1" },
        { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42, zone: "z2" },
        { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42, zone: "z3" },
      ],
      servers: [
        { id: "host-a1", name: "host-a1", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U", zone: "z1" },
        { id: "host-b1", name: "host-b1", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U", zone: "z2" },
        { id: "host-b2", name: "host-b2", rackId: "rack-b", slotU: 22, formFactor: "2U", model: "2U", zone: "z2" },
        { id: "host-c1", name: "host-c1", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U", zone: "z3" },
      ],
    },
    nodes: [
      {
        id: "ctrl-0",
        name: "ctrl/0",
        role: "control-plane",
        groupId: "ctrl",
        lifecycle: "ready",
        schedulable: false,
        version: "11.0.4",
        power: "on",
        healthLed: "green",
        capacityCpu: 0,
        allocatedCpu: 0,
        hostServerId: "host-b2",
        zone: "z2",
      },
      {
        id: "cell-0",
        name: "cell/0",
        role: "worker",
        groupId: "cell",
        lifecycle: "ready",
        schedulable: true,
        version: "11.0.4",
        power: "on",
        healthLed: "green",
        capacityCpu: 10,
        allocatedCpu: 6,
        capacityMemoryGiB: 10,
        allocatedMemoryGiB: 6,
        hostServerId: "host-a1",
        zone: "z1",
      },
      {
        id: "cell-1",
        name: "cell/1",
        role: "worker",
        groupId: "cell",
        lifecycle: "ready",
        schedulable: true,
        version: "11.0.4",
        power: "on",
        healthLed: "green",
        capacityCpu: 10,
        allocatedCpu: 6,
        capacityMemoryGiB: 10,
        allocatedMemoryGiB: 6,
        hostServerId: "host-b1",
        zone: "z2",
      },
      {
        id: "cell-2",
        name: "cell/2",
        role: "worker",
        groupId: "cell",
        lifecycle: "ready",
        schedulable: true,
        version: "11.0.4",
        power: "on",
        healthLed: "green",
        capacityCpu: 10,
        allocatedCpu: 6,
        capacityMemoryGiB: 10,
        allocatedMemoryGiB: 6,
        hostServerId: "host-b2",
        zone: "z2",
      },
      {
        id: "cell-3",
        name: "cell/3",
        role: "worker",
        groupId: "cell",
        lifecycle: "ready",
        schedulable: true,
        version: "11.0.4",
        power: "on",
        healthLed: "green",
        capacityCpu: 10,
        allocatedCpu: 6,
        capacityMemoryGiB: 10,
        allocatedMemoryGiB: 6,
        hostServerId: "host-c1",
        zone: "z3",
      },
    ],
    workloads: [
      { id: "web", name: "web-store", kind: "app", replicas: 3, cpuPerReplica: 1, memoryPerReplicaGiB: 1, colorIndex: 0, availableReplicas: 3 },
      { id: "pay", name: "payments", kind: "app", replicas: 2, cpuPerReplica: 2, memoryPerReplicaGiB: 2, colorIndex: 1, availableReplicas: 2 },
    ],
    pods: [
      { id: "web-0", workloadId: "web", nodeId: "cell-0", phase: "running" },
      { id: "web-1", workloadId: "web", nodeId: "cell-2", phase: "running" },
      { id: "web-2", workloadId: "web", nodeId: "cell-3", phase: "running" },
      { id: "pay-0", workloadId: "pay", nodeId: "cell-1", phase: "running" },
      { id: "pay-1", workloadId: "pay", nodeId: "cell-2", phase: "running" },
    ],
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Healthy", body: "Steady state." },
    ...overrides,
  };
}

function layoutFor(snap: ClusterSnapshot) {
  return computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
    hasVms: snap.nodes.some((n) => Boolean(n.hostServerId)),
    networkDevices: snap.datacenter.networkDevices,
  });
}

describe("selfHeal scene gating (Lessons 1–8 zero-change invariant)", () => {
  it("disables all self-healing signals and visuals when optional fields are absent", () => {
    const snap = makeBaseVmSnapshot();
    const layout = layoutFor(snap);

    expect(hasSelfHealingState(snap)).toBe(false);
    expect(hasHostStates(snap)).toBe(false);
    expect(hasSuspectPods(snap)).toBe(false);
    expect(hasCrashedPods(snap)).toBe(false);
    expect(hasAnySelfHealSignals(snap)).toBe(false);

    expect(computeRackAzCapacitySummaries(snap, layout)).toEqual([]);
    expect(deriveSelfHealBannerVisual(snap)).toBeNull();
    expect(deriveTwoLayerStripState(snap.nodes[3]!, snap, 15)).toBeNull();
    expect(resolveHostVisualState(undefined)).toBeNull();
    expect(computeCrashedPodBadges(snap, new Map(), new Map())).toEqual([]);
  });

  it("keeps room camera framing identical when selfHealBannerTopY is omitted", () => {
    const snap = makeBaseVmSnapshot();
    const layout = layoutFor(snap);
    const vmLayout = computeVmPlacements(layout, snap.nodes);

    const framingDefault = computePresetCameraFraming("room", layout, snap.nodes, 16 / 9, vmLayout);
    const framingWithUndefined = computePresetCameraFraming("room", layout, snap.nodes, 16 / 9, vmLayout, {
      selfHealBannerTopY: undefined,
    });
    expect(framingDefault.position.distanceTo(framingWithUndefined.position)).toBe(0);
    expect(framingDefault.target.distanceTo(framingWithUndefined.target)).toBe(0);

    const hud = computeSelfHealHudPlacements(layout, new Set(["rack-a", "rack-b", "rack-c"]));
    const framingWithBanner = computePresetCameraFraming("room", layout, snap.nodes, 16 / 9, vmLayout, {
      selfHealBannerTopY: hud.topExtentY,
    });
    expect(framingWithBanner.position.z).toBeGreaterThan(framingDefault.position.z);

    // Project top edge of the Resurrector banner through a real PerspectiveCamera
    // for both Whole room and Auto-Follow (single-rack & multi-rack) to verify
    // it stays comfortably below the top bar (top 8.5% of screen -> ndcY < 0.83).
    const projectTopNdcY = (framing: { position: THREE.Vector3; target: THREE.Vector3 }) => {
      const cam = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 16 / 9, 0.1, 100);
      cam.position.copy(framing.position);
      cam.lookAt(framing.target);
      cam.updateMatrixWorld();
      cam.updateProjectionMatrix();
      const bannerTopPoint = new THREE.Vector3(
        hud.clusterCenterX,
        hud.bannerY + 0.325,
        SELF_HEAL_BANNER_Z,
      );
      bannerTopPoint.project(cam);
      return bannerTopPoint.y;
    };

    expect(projectTopNdcY(framingWithBanner)).toBeLessThan(0.83);

    const followSingle = computeAutoFollowFraming(
      "cell-2",
      snap,
      layout,
      16 / 9,
      vmLayout,
      [],
      false,
      { selfHealBannerTopY: hud.topExtentY },
    )!;
    expect(projectTopNdcY(followSingle)).toBeLessThan(0.83);

    const followMulti = computeAutoFollowFraming(
      "cell-2",
      snap,
      layout,
      16 / 9,
      vmLayout,
      [
        { fromNodeId: "cell-2", toNodeId: "cell-0", toPending: false },
        { fromNodeId: "cell-2", toNodeId: "cell-3", toPending: false },
      ],
      true,
      { selfHealBannerTopY: hud.topExtentY },
    )!;
    expect(projectTopNdcY(followMulti)).toBeLessThan(0.83);
  });
});

describe("dead cell VM and capacity derivation", () => {
  it("classifies dead/failed/powered-off VM states and badges cleanly", () => {
    const baseCell = makeBaseVmSnapshot().nodes[3]!;
    expect(isVmDeadState(baseCell)).toBe(false);

    const noHeartbeat: NodeState = {
      ...baseCell,
      lifecycle: "failed",
      power: "off",
      healthLed: "off",
      activity: "agent heartbeat timed out",
    };
    expect(isVmDeadState(noHeartbeat)).toBe(true);
    expect(deriveDeadVmBadgeLabel(noHeartbeat)).toBe("NO HEARTBEAT");
    const plateOff = deriveVmSelfHealPlateInfo(noHeartbeat, false);
    expect(plateOff.mode).toBe("dead");
    expect(plateOff.ledOff).toBe(true);
    expect(plateOff.statusBadge).toBe("NO HEARTBEAT");

    const faultedVm: NodeState = {
      ...baseCell,
      lifecycle: "failed",
      power: "faulted",
      healthLed: "red",
      activity: "unresponsive agent",
    };
    const plateRed = deriveVmSelfHealPlateInfo(faultedVm, false);
    expect(plateRed.mode).toBe("dead");
    expect(plateRed.ledOff).toBe(false);
    expect(plateRed.statusBadge).toBe("UNRESPONSIVE");

    expect(
      deriveDeadVmBadgeLabel({ ...baseCell, lifecycle: "failed", power: "off", activity: "missing VM" }),
    ).toBe("MISSING VM");
    expect(
      deriveDeadVmBadgeLabel({ ...baseCell, lifecycle: "failed", power: "off", activity: undefined }),
    ).toBe("POWERED OFF");
  });

  it("computes per-cell and per-AZ capacity bars with the 35% free headroom threshold", () => {
    const baseCell = makeBaseVmSnapshot().nodes[1]!;

    // 6/10 GiB = 60% used (40% free >= 35% free -> healthy)
    const healthyCap = getNodeCapacityMetrics(baseCell, false)!;
    expect(healthyCap.usedFraction).toBeCloseTo(0.6);
    expect(healthyCap.freeFraction).toBeCloseTo(0.4);
    expect(healthyCap.tone).toBe("healthy");
    expect(healthyCap.barLabel).toContain("6/10 GiB");
    expect(healthyCap.barLabel).toContain("40% free");

    // 8/10 GiB = 80% used (> 65% threshold -> tight)
    const tightCap = getNodeCapacityMetrics({ ...baseCell, allocatedMemoryGiB: 8 }, false)!;
    expect(tightCap.usedFraction).toBeGreaterThan(HEADROOM_USED_THRESHOLD);
    expect(tightCap.tone).toBe("tight");

    // 9.5/10 GiB = 95% used -> critical
    const critCap = getNodeCapacityMetrics({ ...baseCell, allocatedMemoryGiB: 9.5 }, false)!;
    expect(critCap.tone).toBe("critical");

    // CPU fallback when capacityMemoryGiB is omitted
    const cpuOnly = getNodeCapacityMetrics(
      { ...baseCell, capacityMemoryGiB: undefined, allocatedMemoryGiB: undefined, capacityCpu: 10, allocatedCpu: 7 },
      false,
    )!;
    expect(cpuOnly.unit).toBe("");
    expect(cpuOnly.tone).toBe("tight");
    expect(cpuOnly.barLabel).toBe("70% used · 30% free");

    // Per-AZ rollup when one cell in Rack B dies
    const snap = makeBaseVmSnapshot({
      selfHealing: { name: "Auto-Repair", enabled: true, state: "idle" },
    });
    snap.nodes[3] = { ...snap.nodes[3]!, lifecycle: "failed", power: "off", healthLed: "red" };
    snap.nodes[2] = { ...snap.nodes[2]!, allocatedMemoryGiB: 9 }; // surviving cell in z2 took load

    const layout = layoutFor(snap);
    const summaries = computeRackAzCapacitySummaries(snap, layout);
    expect(summaries).toHaveLength(3);

    const z2 = summaries.find((s) => s.rackId === "rack-b")!;
    expect(z2.totalCells).toBe(2);
    expect(z2.healthyCells).toBe(1);
    expect(z2.failedCells).toBe(1);
    expect(z2.onlineCapacity).toBe(10);
    expect(z2.used).toBe(9);
    expect(z2.tone).toBe("critical");

    // Whole AZ dark -> OFFLINE
    snap.nodes[2] = { ...snap.nodes[2]!, lifecycle: "failed", power: "off", healthLed: "off" };
    const darkSummaries = computeRackAzCapacitySummaries(snap, layout);
    const z2Dark = darkSummaries.find((s) => s.rackId === "rack-b")!;
    expect(z2Dark.healthyCells).toBe(0);
    expect(z2Dark.tone).toBe("offline");
    expect(z2Dark.headline).toContain("OFFLINE");
  });
});

describe("self-healing banner and two-layer timeline strip", () => {
  it("derives Resurrector status light visuals for all 6 states", () => {
    const states: Array<{
      enabled: boolean;
      state: "idle" | "scanning" | "repairing" | "meltdown" | "blocked" | "disabled";
      expectedLabel: string;
      expectedUrgent: boolean;
    }> = [
      { enabled: true, state: "idle", expectedLabel: "IDLE", expectedUrgent: false },
      { enabled: true, state: "scanning", expectedLabel: "SCANNING", expectedUrgent: false },
      { enabled: true, state: "repairing", expectedLabel: "REPAIRING", expectedUrgent: false },
      { enabled: true, state: "meltdown", expectedLabel: "MELTDOWN", expectedUrgent: true },
      { enabled: true, state: "blocked", expectedLabel: "BLOCKED", expectedUrgent: true },
      { enabled: false, state: "idle", expectedLabel: "OFF", expectedUrgent: false },
    ];

    for (const tc of states) {
      const snap = makeBaseVmSnapshot({
        selfHealing: {
          name: "VM Repairer",
          enabled: tc.enabled,
          state: tc.state,
          unhealthy: tc.state === "meltdown" ? 6 : undefined,
          total: tc.state === "meltdown" ? 28 : undefined,
          detail: tc.state === "meltdown" ? "Meltdown threshold exceeded" : undefined,
        },
        alerts: [
          {
            id: "a1",
            name: "AgentTimeout",
            severity: "critical",
            message: "cell/2 has timed out",
            firedAtSimSeconds: 60,
          },
        ],
      });
      const banner = deriveSelfHealBannerVisual(snap)!;
      expect(banner.stateLabel).toBe(tc.expectedLabel);
      expect(banner.urgent).toBe(tc.expectedUrgent);
      if (tc.state === "meltdown") {
        expect(banner.ratioLabel).toBe("6/28 down");
        expect(banner.detail).toContain("Meltdown");
      } else {
        expect(banner.detail).toContain("AgentTimeout");
      }
    }
  });

  it("derives two-layer timeline strips across detection, replacement, and VM repair phases", () => {
    const snap = makeBaseVmSnapshot({
      simSeconds: 27,
      selfHealing: { name: "VM Repairer", enabled: true, state: "idle" },
    });
    const deadCell: NodeState = {
      ...snap.nodes[3]!,
      lifecycle: "failed",
      power: "off",
      healthLed: "red",
      activity: "no heartbeat",
    };
    snap.nodes[3] = deadCell;

    // Right when cell/host fails BEFORE Locket expiry: non-suspect pods are still on the dead cell.
    // Layer 1 must NOT report "healed" yet!
    snap.pods = [
      { id: "web-1", workloadId: "web", nodeId: "cell-2", phase: "running" },
      { id: "pay-1", workloadId: "pay", nodeId: "cell-2", phase: "running" },
    ];
    const preLocketStrip = deriveTwoLayerStripState(deadCell, snap, 0)!;
    expect(preLocketStrip.layer1Text).toContain("Detecting");
    expect(preLocketStrip.layer1Text).not.toContain("healed");
    expect(preLocketStrip.layer1Tone).toBe("warning");

    snap.pods = [
      { id: "web-1", workloadId: "web", nodeId: "cell-2", phase: "running", suspect: true },
      { id: "web-1-rep", workloadId: "web", nodeId: "cell-0", phase: "starting" },
    ];

    const replacingStrip = deriveTwoLayerStripState(deadCell, snap, 27)!;
    expect(replacingStrip.layer1Text).toContain("Replacing");
    expect(replacingStrip.layer1Text).toContain("0:27");
    expect(replacingStrip.layer1Tone).toBe("working");
    expect(replacingStrip.layer2Text).toContain("no heartbeat");

    // Once Layer 1 healed and Layer 2 recreating
    const recreatingCell: NodeState = { ...deadCell, lifecycle: "recreating", power: "on", activity: "recreating VM" };
    snap.nodes[3] = recreatingCell;
    snap.selfHealing = { name: "VM Repairer", enabled: true, state: "repairing" };
    snap.pods = [{ id: "web-1-rep", workloadId: "web", nodeId: "cell-0", phase: "running" }];

    const recreatingStrip = deriveTwoLayerStripState(recreatingCell, snap, 120)!;
    expect(recreatingStrip.layer1Tone).toBe("healthy");
    expect(recreatingStrip.layer2Text).toContain("recreating VM");
    expect(recreatingStrip.layer2Tone).toBe("working");

    // Meltdown state
    snap.selfHealing = { name: "VM Repairer", enabled: true, state: "meltdown", unhealthy: 6, total: 28 };
    const meltdownStrip = deriveTwoLayerStripState(deadCell, snap, 90)!;
    expect(meltdownStrip.layer2Text).toContain("MELTDOWN");
    expect(meltdownStrip.layer2Tone).toBe("failed");

    // Blocked by deployment lock -> shows (locked)
    snap.selfHealing = {
      name: "VM Repairer",
      enabled: true,
      state: "blocked",
      detail: "Unable to get deployment lock",
    };
    const lockedStrip = deriveTwoLayerStripState(deadCell, snap, 90)!;
    expect(lockedStrip.layer2Text).toBe("L2 · VM Repairer: BLOCKED (locked)");
    expect(lockedStrip.layer2Tone).toBe("warning");

    // Blocked by dead host (no lock in detail) -> shows BLOCKED without (locked)
    snap.selfHealing = {
      name: "VM Repairer",
      enabled: true,
      state: "blocked",
      detail: "Error resolving problem '1': <vsphere-cpi-error>",
    };
    const hostBlockedStrip = deriveTwoLayerStripState(deadCell, snap, 90)!;
    expect(hostBlockedStrip.layer2Text).toBe("L2 · VM Repairer: BLOCKED");
    expect(hostBlockedStrip.layer2Text).not.toContain("locked");
    expect(hostBlockedStrip.layer2Tone).toBe("warning");

    // Non-worker VM never gets the worker two-layer strip
    const deadCtrl: NodeState = { ...snap.nodes[0]!, lifecycle: "failed", power: "off" };
    expect(deriveTwoLayerStripState(deadCtrl, snap, 20)).toBeNull();
  });
});

describe("suspect ghosts & replacement flights in SceneAnimationState", () => {
  it("marks suspect pods and launches replacement flight from the suspect pod on the dead cell", () => {
    const snap0 = makeBaseVmSnapshot({
      simSeconds: 0,
      selfHealing: { name: "VM Repairer", enabled: true, state: "idle" },
    });
    const layout = layoutFor(snap0);
    const vmLayout = computeVmPlacements(layout, snap0.nodes);
    const anim = new SceneAnimationState();

    const p0 = computeAllPodPlacements(snap0, layout, vmLayout);
    anim.syncSnapshot(snap0, layout, p0.targets, vmLayout, p0.scales);
    anim.step(0.016, snap0, p0.targets, p0.scales);

    // Cell-2 dies; its pods become suspect; replacement pod web-1-rep is scheduled onto cell-0
    const snap1 = makeBaseVmSnapshot({
      simSeconds: 20,
      selfHealing: { name: "VM Repairer", enabled: true, state: "idle" },
      pods: [
        { id: "web-0", workloadId: "web", nodeId: "cell-0", phase: "running" },
        { id: "web-1", workloadId: "web", nodeId: "cell-2", phase: "running", suspect: true },
        { id: "web-1-rep", workloadId: "web", nodeId: "cell-0", phase: "starting" },
        { id: "web-2", workloadId: "web", nodeId: "cell-3", phase: "running" },
        { id: "pay-0", workloadId: "pay", nodeId: "cell-1", phase: "running" },
        { id: "pay-1", workloadId: "pay", nodeId: "cell-2", phase: "running", suspect: true },
      ],
    });
    snap1.nodes[3] = { ...snap1.nodes[3]!, lifecycle: "failed", power: "off" };

    const p1 = computeAllPodPlacements(snap1, layout, vmLayout);
    anim.handleEvents(
      [{ type: "pod-scheduled", at: 20, podId: "web-1-rep", toNodeId: "cell-0" }],
      snap1,
      layout,
      vmLayout,
    );
    anim.syncSnapshot(snap1, layout, p1.targets, vmLayout, p1.scales);

    const frame = anim.step(0.1, snap1, p1.targets, p1.scales);
    const suspectRendered = frame.pods.find((p) => p.podId === "web-1")!;
    expect(suspectRendered.suspect).toBe(true);
    expect(suspectRendered.inFlight).toBe(false);

    const repRendered = frame.pods.find((p) => p.podId === "web-1-rep")!;
    expect(repRendered.inFlight).toBe(true);
    expect(frame.flightArcs.some((a) => a.podId === "web-1-rep")).toBe(true);
  });
});

describe("crashed instance tiles & backoff countdown", () => {
  it("tracks pod-crashed events and computes countdown badges", () => {
    const snap = makeBaseVmSnapshot({
      simSeconds: 100,
      selfHealing: { name: "VM Repairer", enabled: true, state: "idle" },
      pods: [
        {
          id: "pay-0",
          workloadId: "pay",
          nodeId: "cell-1",
          phase: "crashed",
          crashCount: 3,
          restartAtSimSeconds: 160,
        },
        { id: "pay-1", workloadId: "pay", nodeId: "cell-2", phase: "running" },
      ],
    });
    const layout = layoutFor(snap);
    const vmLayout = computeVmPlacements(layout, snap.nodes);
    const placements = computeAllPodPlacements(snap, layout, vmLayout);

    const anim = new SceneAnimationState();
    const tracker = new SelfHealAnimationTracker();

    anim.handleEvents(
      [{ type: "pod-crashed", at: 100, podId: "pay-0", nodeId: "cell-1", crashCount: 3 }],
      snap,
      layout,
      vmLayout,
    );
    tracker.handleEvents(
      [{ type: "pod-crashed", at: 100, podId: "pay-0", nodeId: "cell-1", crashCount: 3 }],
      snap,
    );
    anim.syncSnapshot(snap, layout, placements.targets, vmLayout, placements.scales);
    tracker.syncSnapshot(snap, vmLayout);

    const frame = anim.step(0.05, snap, placements.targets, placements.scales);
    const crashedPod = frame.pods.find((p) => p.podId === "pay-0")!;
    expect(crashedPod.crashed).toBe(true);
    expect(crashedPod.crashCount).toBe(3);
    expect(crashedPod.restartInSeconds).toBe(60);
    expect(anim.getRecentActiveNodes()).toContain("cell-1");

    // Advance sim clock by 30s -> half way through the 60s backoff
    const snapMid: ClusterSnapshot = { ...snap, simSeconds: 130 };
    tracker.syncSnapshot(snapMid, vmLayout);
    const podPosMap = new Map<string, THREE.Vector3>([["pay-0", crashedPod.position]]);
    const badges = computeCrashedPodBadges(snapMid, podPosMap, tracker.getBackoffWindowMap());
    expect(badges).toHaveLength(1);
    expect(badges[0]!.label).toBe("CRASH ×3");
    expect(badges[0]!.sublabel).toBe("↻ 0:30");
    expect(badges[0]!.backoffProgress).toBeCloseTo(0.5, 2);
  });
});

describe("empty recreated cell, dead hypervisor host, and HA VM hop animations", () => {
  it("flags freshly recreated worker cells with 0 instances and clears when workloads arrive", () => {
    const tracker = new SelfHealAnimationTracker();
    const snapFail = makeBaseVmSnapshot({
      simSeconds: 10,
      selfHealing: { name: "VM Repairer", enabled: true, state: "repairing" },
    });
    snapFail.nodes[3] = { ...snapFail.nodes[3]!, lifecycle: "failed", power: "off" };
    const layout = layoutFor(snapFail);
    const vmLayout = computeVmPlacements(layout, snapFail.nodes);

    tracker.syncSnapshot(snapFail, vmLayout);
    expect(tracker.isEmptyRecreatedCell("cell-2")).toBe(false);
    expect(tracker.getFailedElapsedSimSeconds("cell-2", 37)).toBe(27);

    // Cell-2 is recreated and comes back ready with 0 pods
    const snapRecreated = makeBaseVmSnapshot({
      simSeconds: 260,
      selfHealing: { name: "VM Repairer", enabled: true, state: "idle" },
      pods: [
        { id: "web-0", workloadId: "web", nodeId: "cell-0", phase: "running" },
        { id: "web-1", workloadId: "web", nodeId: "cell-1", phase: "running" },
        { id: "web-2", workloadId: "web", nodeId: "cell-3", phase: "running" },
      ],
    });
    snapRecreated.nodes[3] = {
      ...snapRecreated.nodes[3]!,
      lifecycle: "ready",
      power: "on",
      allocatedCpu: 0,
      allocatedMemoryGiB: 0,
    };

    tracker.syncSnapshot(snapRecreated, vmLayout);
    expect(tracker.isEmptyRecreatedCell("cell-2")).toBe(true);
    const plateInfo = deriveVmSelfHealPlateInfo(snapRecreated.nodes[3]!, true);
    expect(plateInfo.mode).toBe("empty-recreated");
    expect(plateInfo.capacity?.barLabel).toContain("EMPTY");
    expect(plateInfo.emptyRecreatedNote).toContain("rebalance");

    // Once a pod schedules onto cell-2, empty-recreated flag clears
    const snapPlaced = makeBaseVmSnapshot({
      simSeconds: 300,
      selfHealing: { name: "VM Repairer", enabled: true, state: "idle" },
      pods: [
        { id: "web-0", workloadId: "web", nodeId: "cell-0", phase: "running" },
        { id: "web-new", workloadId: "web", nodeId: "cell-2", phase: "running" },
      ],
    });
    tracker.syncSnapshot(snapPlaced, vmLayout);
    expect(tracker.isEmptyRecreatedCell("cell-2")).toBe(false);

    // Rewind resets tracker cleanly
    tracker.syncSnapshot(snapFail, vmLayout);
    expect(tracker.isEmptyRecreatedCell("cell-2")).toBe(false);
  });

  it("resolves dead hypervisor host states and animates HA VM hops onto surviving hosts", () => {
    const deadHost = resolveHostVisualState({
      serverId: "host-b2",
      power: "faulted",
      healthLed: "red",
      activity: "not responding",
    })!;
    expect(deadHost.isDead).toBe(true);
    expect(deadHost.statusTag).toBe("HOST DOWN");

    const haHost = resolveHostVisualState({
      serverId: "host-b1",
      power: "on",
      healthLed: "amber",
      activity: "HA restarting VMs",
    })!;
    expect(haHost.isHaRestarting).toBe(true);
    expect(haHost.statusTag).toBe("HA RESTART");

    const removedHost = resolveHostVisualState({
      serverId: "host-b2",
      power: "off",
      healthLed: "off",
      activity: "removed from inventory",
    })!;
    expect(removedHost.isRemoved).toBe(true);
    expect(removedHost.statusTag).toBe("REMOVED");

    // HA restart moves cell-2 from host-b2 to host-b1
    const tracker = new SelfHealAnimationTracker();
    const snapBefore = makeBaseVmSnapshot({
      simSeconds: 10,
      hostStates: [
        { serverId: "host-b1", power: "on", healthLed: "green" },
        { serverId: "host-b2", power: "faulted", healthLed: "red", activity: "not responding" },
      ],
    });
    const layout = layoutFor(snapBefore);
    const vmLayoutBefore = computeVmPlacements(layout, snapBefore.nodes);
    tracker.syncSnapshot(snapBefore, vmLayoutBefore);

    const snapAfter = makeBaseVmSnapshot({
      simSeconds: 45,
      hostStates: [
        { serverId: "host-b1", power: "on", healthLed: "amber", activity: "HA restarting VMs" },
        { serverId: "host-b2", power: "faulted", healthLed: "red", activity: "not responding" },
      ],
    });
    snapAfter.nodes[3] = {
      ...snapAfter.nodes[3]!,
      hostServerId: "host-b1",
      lifecycle: "starting",
    };
    const vmLayoutAfter = computeVmPlacements(layout, snapAfter.nodes);
    tracker.syncSnapshot(snapAfter, vmLayoutAfter);

    const hops = tracker.step(0.2);
    expect(hops).toHaveLength(1);
    expect(hops[0]!.nodeId).toBe("cell-2");
    expect(hops[0]!.fromHostId).toBe("host-b2");
    expect(hops[0]!.toHostId).toBe("host-b1");
    expect(hops[0]!.progress).toBeGreaterThan(0);
    expect(hops[0]!.progress).toBeLessThan(1);

    // Mid-arc pushes forward (+Z) and upward (+Y) cleanly
    const from = new THREE.Vector3(0, 2, 1);
    const to = new THREE.Vector3(0, 3.5, 1);
    const mid = evaluateVmHopArc(from, to, 0.5);
    expect(mid.z).toBeGreaterThan(1.3);

    // Stepping past duration completes the hop cleanly
    for (let i = 0; i < 20; i++) {
      tracker.step(0.1);
    }
    expect(tracker.getActiveVmHaHops()).toHaveLength(0);
    expect(formatSimDuration(125)).toBe("2:05");
  });
});
