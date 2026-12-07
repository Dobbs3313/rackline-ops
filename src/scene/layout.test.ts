import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, NodeState, PodState } from "../core/contracts";
import {
  CAMERA_FOV_DEG,
  POD_SIZE,
  computeAllPodTargets,
  computeDatacenterLayout,
  computeNodeFollowFraming,
  computePodShelfPosition,
  computePresetCameraFraming,
  computeRackBlankingPanels,
  computeVisualDurations,
  evaluateFlightArc,
  isNodeCordoned,
  isNodeNewVersion,
  pickAutoFollowNodeId,
} from "./layout";

function makeNode(overrides: Partial<NodeState> & { id: string }): NodeState {
  return {
    name: overrides.id,
    role: "worker",
    groupId: "worker",
    lifecycle: "ready",
    schedulable: true,
    version: "4.21.0",
    power: "on",
    healthLed: "green",
    capacityCpu: 16,
    allocatedCpu: 4,
    ...overrides,
  };
}

function makeTestSnapshot(): ClusterSnapshot {
  return {
    simSeconds: 0,
    platformId: "generic",
    platformName: "Cluster",
    vocabulary: {
      node: "Node",
      group: "Pool",
      component: "Component",
      drain: "Drain",
      disruptionRule: "PDB",
    },
    fromVersion: "4.21.0",
    toVersion: "4.22.24",
    clusterVersion: "4.21.0",
    phases: [{ id: "nodes", label: "Nodes" }],
    currentPhaseId: "nodes",
    overallProgress: 0,
    finished: false,
    stalled: false,
    datacenter: {
      racks: [
        { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
        { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
        { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
      ],
      servers: [
        { id: "cp-0", rackId: "rack-a", slotU: 30, formFactor: "1U", model: "1U Gen11-class" },
        { id: "cp-1", rackId: "rack-a", slotU: 29, formFactor: "1U", model: "1U Gen11-class" },
        { id: "worker-0", rackId: "rack-b", slotU: 20, formFactor: "2U", model: "2U Gen11-class" },
        { id: "worker-1", rackId: "rack-c", slotU: 20, formFactor: "2U", model: "2U Gen11-class" },
      ],
    },
    nodes: [
      makeNode({ id: "cp-0", role: "control-plane", schedulable: false }),
      makeNode({ id: "cp-1", role: "control-plane", schedulable: false }),
      makeNode({ id: "worker-0", role: "worker" }),
      makeNode({ id: "worker-1", role: "worker" }),
    ],
    workloads: [
      {
        id: "web",
        name: "web",
        kind: "app",
        replicas: 2,
        cpuPerReplica: 2,
        colorIndex: 0,
        availableReplicas: 2,
      },
    ],
    pods: [
      { id: "p-0", workloadId: "web", nodeId: "worker-0", phase: "running" },
      { id: "p-1", workloadId: "web", nodeId: null, phase: "pending" },
    ],
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Test", body: "Test body" },
  };
}

describe("scene/layout", () => {
  it("sorts racks by floorIndex left-to-right and places Pending to the right", () => {
    const snap = makeTestSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);

    expect(layout.racks.map((r) => r.rack.id)).toEqual(["rack-a", "rack-b", "rack-c"]);
    expect(layout.racks[0]!.centerX).toBeLessThan(layout.racks[1]!.centerX);
    expect(layout.racks[1]!.centerX).toBeLessThan(layout.racks[2]!.centerX);
    expect(layout.pendingOrigin.x).toBeGreaterThan(layout.racks[2]!.centerX);
  });

  it("places adjacent 1U servers without vertical overlap and renders 2U taller than 1U", () => {
    const snap = makeTestSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const cp0 = layout.serverById.get("cp-0")!;
    const cp1 = layout.serverById.get("cp-1")!;
    const w0 = layout.serverById.get("worker-0")!;

    expect(cp0.bottomY).toBeGreaterThan(cp1.bottomY + cp1.chassisHeight);
    expect(w0.chassisHeight).toBeGreaterThan(cp0.chassisHeight * 1.8);
  });

  it("computes pod shelf slots and wraps cleanly beyond MAX_PODS_PER_ROW", () => {
    const snap = makeTestSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const w0 = layout.serverById.get("worker-0")!;

    const p0 = computePodShelfPosition(w0, 0);
    const p1 = computePodShelfPosition(w0, 1);
    const p13 = computePodShelfPosition(w0, 13);

    expect(p1.x - p0.x).toBeGreaterThan(POD_SIZE);
    expect(p13.z).toBeGreaterThan(p0.z);
    expect(p13.y).toBeGreaterThan(p0.y);
  });

  it("places pending pods in the Pending area and scheduled pods on their server shelf", () => {
    const snap = makeTestSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const targets = computeAllPodTargets(snap, layout);

    const w0 = layout.serverById.get("worker-0")!;
    const runningPos = targets.get("p-0")!;
    const pendingPos = targets.get("p-1")!;

    expect(Math.abs(runningPos.x - w0.centerX)).toBeLessThan(1.2);
    expect(Math.abs(pendingPos.x - layout.pendingOrigin.x)).toBeLessThan(1.1);
  });

  it("handles pod with unknown nodeId by placing it in Pending", () => {
    const snap = makeTestSnapshot();
    const orphan: PodState = { id: "orphan", workloadId: "web", nodeId: "missing-node", phase: "running" };
    snap.pods.push(orphan);
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const targets = computeAllPodTargets(snap, layout);
    expect(Math.abs(targets.get("orphan")!.x - layout.pendingOrigin.x)).toBeLessThan(1.1);
  });

  it("distinguishes idle control-plane unschedulable from cordoned state", () => {
    const idleCp = makeNode({ id: "cp-0", role: "control-plane", lifecycle: "ready", schedulable: false });
    const cordonedCp = makeNode({ id: "cp-0", role: "control-plane", lifecycle: "cordoned", schedulable: false });
    const updatingCp = makeNode({ id: "cp-0", role: "control-plane", lifecycle: "updating", schedulable: false });
    const cordonedWorker = makeNode({ id: "w-0", role: "worker", lifecycle: "ready", schedulable: false });
    const failedWorker = makeNode({ id: "w-1", role: "worker", lifecycle: "failed", schedulable: false });

    expect(isNodeCordoned(idleCp)).toBe(false);
    expect(isNodeCordoned(cordonedCp)).toBe(true);
    expect(isNodeCordoned(updatingCp)).toBe(true);
    expect(isNodeCordoned(cordonedWorker)).toBe(true);
    expect(isNodeCordoned(failedWorker)).toBe(false);
  });

  it("identifies new version badges cleanly", () => {
    const oldNode = makeNode({ id: "w-0", version: "4.21.0" });
    const newNode = makeNode({ id: "w-1", version: "4.22.24" });
    const midNode = makeNode({ id: "w-2", version: "4.21.5" });

    expect(isNodeNewVersion(oldNode, "4.21.0", "4.22.24")).toBe(false);
    expect(isNodeNewVersion(newNode, "4.21.0", "4.22.24")).toBe(true);
    expect(isNodeNewVersion(midNode, "4.21.0", "4.22.24")).toBe(true);
  });

  it("compresses visual durations cleanly at high playback speeds without collapsing to zero", () => {
    const slow = computeVisualDurations(1);
    const med = computeVisualDurations(60);
    const fast = computeVisualDurations(300);
    const extreme = computeVisualDurations(10000);

    expect(slow.podFlightSeconds).toBeGreaterThan(med.podFlightSeconds);
    expect(med.podFlightSeconds).toBeGreaterThan(fast.podFlightSeconds);
    expect(extreme.podFlightSeconds).toBeGreaterThanOrEqual(0.22);
    expect(fast.postBlinkHz).toBeLessThanOrEqual(3.0);
  });

  it("evaluates flight arcs continuously with aisle (+Z) and vertical (+Y) clearance", () => {
    const from = new THREE.Vector3(-3, 2, 1);
    const to = new THREE.Vector3(3, 2, 1);

    const start = evaluateFlightArc(from, to, 0);
    const mid = evaluateFlightArc(from, to, 0.5);
    const end = evaluateFlightArc(from, to, 1);

    expect(start.distanceTo(from)).toBeLessThan(1e-6);
    expect(end.distanceTo(to)).toBeLessThan(1e-6);
    expect(mid.z).toBeGreaterThan(1.5);
    expect(mid.y).toBeGreaterThan(2.3);
  });

  it("computes valid camera framings for presets and auto-follow nodes", () => {
    const snap = makeTestSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);

    const room = computePresetCameraFraming("room", layout, snap.nodes, 16 / 9);
    const cp = computePresetCameraFraming("control-plane", layout, snap.nodes, 16 / 9);
    const workers = computePresetCameraFraming("workers", layout, snap.nodes, 16 / 9);
    const follow = computeNodeFollowFraming("worker-0", layout, 16 / 9)!;

    expect(room.position.distanceTo(room.target)).toBeGreaterThan(cp.position.distanceTo(cp.target));
    expect(cp.target.x).toBeLessThan(workers.target.x);
    expect(follow).not.toBeNull();
    expect(follow.target.x).toBeCloseTo(layout.serverById.get("worker-0")!.centerX, 1);
  });

  it("fills every unused rack U slot with non-overlapping blanking panels", () => {
    const rack = { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 };
    const servers = [
      { id: "worker-0", rackId: "rack-b", slotU: 28, formFactor: "2U" as const, model: "2U" },
      { id: "worker-1", rackId: "rack-b", slotU: 22, formFactor: "2U" as const, model: "2U" },
      { id: "worker-2", rackId: "rack-b", slotU: 16, formFactor: "2U" as const, model: "2U" },
    ];
    const panels = computeRackBlankingPanels(rack, servers);
    const coveredU = new Set<number>();
    for (const p of panels) {
      for (let u = p.startU; u < p.startU + p.spanU; u++) {
        expect(coveredU.has(u)).toBe(false);
        coveredU.add(u);
      }
    }
    const occupiedU = new Set([16, 17, 22, 23, 28, 29]);
    for (let u = 1; u <= 42; u++) {
      expect(coveredU.has(u)).toBe(!occupiedU.has(u));
    }
  });

  it("frames workers preset on occupied U range with node name and version text >= 16px at 1080p", () => {
    const snap = makeTestSnapshot();
    snap.datacenter.servers = [
      { id: "cp-0", rackId: "rack-a", slotU: 28, formFactor: "1U", model: "1U" },
      { id: "cp-1", rackId: "rack-a", slotU: 24, formFactor: "1U", model: "1U" },
      { id: "cp-2", rackId: "rack-a", slotU: 20, formFactor: "1U", model: "1U" },
      { id: "worker-0", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U" },
      { id: "worker-1", rackId: "rack-b", slotU: 22, formFactor: "2U", model: "2U" },
      { id: "worker-2", rackId: "rack-b", slotU: 16, formFactor: "2U", model: "2U" },
      { id: "worker-3", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U" },
      { id: "worker-4", rackId: "rack-c", slotU: 22, formFactor: "2U", model: "2U" },
      { id: "worker-5", rackId: "rack-c", slotU: 16, formFactor: "2U", model: "2U" },
    ];
    snap.nodes = [
      makeNode({ id: "cp-0", role: "control-plane", schedulable: false }),
      makeNode({ id: "cp-1", role: "control-plane", schedulable: false }),
      makeNode({ id: "cp-2", role: "control-plane", schedulable: false }),
      makeNode({ id: "worker-0", role: "worker" }),
      makeNode({ id: "worker-1", role: "worker" }),
      makeNode({ id: "worker-2", role: "worker" }),
      makeNode({ id: "worker-3", role: "worker" }),
      makeNode({ id: "worker-4", role: "worker" }),
      makeNode({ id: "worker-5", role: "worker" }),
    ];

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const workers = computePresetCameraFraming("workers", layout, snap.nodes, 1920 / 1080);

    // Distance to worker-0 plate in workers preset at 1920x1080
    const w0 = layout.serverById.get("worker-0")!;
    const plateCenter = new THREE.Vector3(w0.centerX + 0.31, w0.centerY, w0.frontZ + 0.014);
    const camDir = workers.target.clone().sub(workers.position).normalize();
    const depth = plateCenter.clone().sub(workers.position).dot(camDir);
    const visibleHeightWorld = 2 * depth * Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV_DEG) * 0.5);
    const pxPerWorldUnit = 1080 / visibleHeightWorld;
    const plateWorldHeight = Math.max(w0.chassisHeight * 0.94, 0.286);
    const platePxHeight = plateWorldHeight * pxPerWorldUnit;
    // Version text cap height is ~34% of the 216px canvas (102px font * 0.72 / 216)
    const versionGlyphPx = platePxHeight * (102 * 0.72 / 216);

    expect(versionGlyphPx).toBeGreaterThanOrEqual(16);
    // Framing stays focused on occupied U range, not full 42U height
    expect(workers.target.y).toBeGreaterThan(2.5);
    expect(workers.target.y).toBeLessThan(4.5);
  });

  it("keeps auto-follow locked on active node until it becomes ready", () => {
    const nodes = [
      makeNode({ id: "cp-0", lifecycle: "updating" }),
      makeNode({ id: "worker-0", lifecycle: "draining" }),
    ];

    expect(pickAutoFollowNodeId(nodes, ["cp-0", "worker-0"], "cp-0")).toBe("cp-0");
    nodes[0] = makeNode({ id: "cp-0", lifecycle: "ready" });
    expect(pickAutoFollowNodeId(nodes, ["cp-0", "worker-0"], "cp-0")).toBe("worker-0");
  });
});
