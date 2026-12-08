import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, DatastoreState, NodeState, PodState } from "../core/contracts";
import {
  CAMERA_FOV_DEG,
  POD_SIZE,
  RACK_WIDTH,
  VM_POD_SIZE,
  VM_SHELF_WIDTH,
  classifyBareMetalProvisionStage,
  classifyDatastoreMember,
  computeAllPodTargets,
  computeAutoFollowFraming,
  computeDatacenterLayout,
  computeNodeFollowFraming,
  computePendingPodPosition,
  computePodShelfPosition,
  computePresetCameraFraming,
  computeRackBlankingPanels,
  computeVisualDurations,
  computeVmPlacements,
  computeVmPodPosition,
  evaluateFlightArc,
  findDatastoreMemberForNode,
  formatActiveFocusLabel,
  getDefaultSafeInsets,
  hasCommandOperationLog,
  isNodeActiveFocus,
  isNodeCordoned,
  isNodeNewVersion,
  normalizeSafeViewportInsets,
  pickAutoFollowNodeId,
} from "./layout";

function projectWorldToScreenFrac(
  point: THREE.Vector3,
  framing: { position: THREE.Vector3; target: THREE.Vector3 },
  aspect: number,
): { x: number; y: number } {
  const cam = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, aspect, 0.1, 200);
  cam.position.copy(framing.position);
  cam.lookAt(framing.target);
  cam.updateMatrixWorld(true);
  const ndc = point.clone().project(cam);
  return {
    x: (ndc.x + 1) * 0.5,
    y: (1 - ndc.y) * 0.5,
  };
}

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
    const storage = computePresetCameraFraming("storage", layout, snap.nodes, 16 / 9);
    const follow = computeNodeFollowFraming("worker-0", layout, 16 / 9)!;

    expect(room.position.distanceTo(room.target)).toBeGreaterThan(cp.position.distanceTo(cp.target));
    expect(cp.target.x).toBeLessThan(workers.target.x);
    expect(storage.position.distanceTo(storage.target)).toBeLessThan(
      room.position.distanceTo(room.target),
    );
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
    // Version text cap height is ~32% of the 216px canvas (96px font * 0.72 / 216)
    const versionGlyphPx = platePxHeight * (96 * 0.72 / 216);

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

  it("places ~40 VMs across 9 hosts in 3 zoned racks with non-overlapping shelves and >= 16px worker glyphs", () => {
    const racks = [
      { id: "rack-a", label: "Rack A", zone: "z1", floorIndex: 0, heightU: 42 },
      { id: "rack-b", label: "Rack B", zone: "z2", floorIndex: 1, heightU: 42 },
      { id: "rack-c", label: "Rack C", zone: "z3", floorIndex: 2, heightU: 42 },
    ];
    const servers = [
      { id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U" as const, model: "2U", zone: "z1" },
      { id: "esxi-a2", name: "esxi-a2", rackId: "rack-a", slotU: 22, formFactor: "2U" as const, model: "2U", zone: "z1" },
      { id: "esxi-a3", name: "esxi-a3", rackId: "rack-a", slotU: 16, formFactor: "2U" as const, model: "2U", zone: "z1" },
      { id: "esxi-b1", name: "esxi-b1", rackId: "rack-b", slotU: 28, formFactor: "2U" as const, model: "2U", zone: "z2" },
      { id: "esxi-b2", name: "esxi-b2", rackId: "rack-b", slotU: 22, formFactor: "2U" as const, model: "2U", zone: "z2" },
      { id: "esxi-b3", name: "esxi-b3", rackId: "rack-b", slotU: 16, formFactor: "2U" as const, model: "2U", zone: "z2" },
      { id: "esxi-c1", name: "esxi-c1", rackId: "rack-c", slotU: 28, formFactor: "2U" as const, model: "2U", zone: "z3" },
      { id: "esxi-c2", name: "esxi-c2", rackId: "rack-c", slotU: 22, formFactor: "2U" as const, model: "2U", zone: "z3" },
      { id: "esxi-c3", name: "esxi-c3", rackId: "rack-c", slotU: 16, formFactor: "2U" as const, model: "2U", zone: "z3" },
    ];

    const nodes: NodeState[] = [];
    for (let i = 0; i < 40; i++) {
      const host = servers[i % servers.length]!;
      const isWorker = i >= 12;
      nodes.push(
        makeNode({
          id: `vm-${i}`,
          name: isWorker ? `diego_cell/${i}` : `ctrl/${i}`,
          role: isWorker ? "worker" : "control-plane",
          schedulable: isWorker,
          hostServerId: host.id,
          zone: host.zone,
          version: "10.4.11",
          targetVersion: i === 0 ? "11.0.4" : "11.0.5",
        }),
      );
    }

    const layout = computeDatacenterLayout(racks, servers, { hasVms: true });
    const vmLayout = computeVmPlacements(layout, nodes);
    expect(vmLayout.vms).toHaveLength(40);
    expect(vmLayout.shelves).toHaveLength(9);

    // Every VM fits in bounds without colliding with sibling VMs on the same host
    for (let i = 0; i < vmLayout.vms.length; i++) {
      for (let j = i + 1; j < vmLayout.vms.length; j++) {
        const a = vmLayout.vms[i]!;
        const b = vmLayout.vms[j]!;
        if (a.hostServerId === b.hostServerId && Math.abs(a.centerY - b.centerY) < 0.05) {
          expect(Math.abs(a.centerX - b.centerX)).toBeGreaterThanOrEqual((a.width + b.width) * 0.5 - 0.001);
        }
      }
    }

    // Check room camera preset keeps VM glyph cap-height >= 14px & app cubes >= 10px at 1080p
    const roomCam = computePresetCameraFraming("room", layout, nodes, 1920 / 1080, vmLayout, {
      hasOperationLog: true,
    });
    const sampleVm = vmLayout.vmById.get("vm-15")!;
    const camDir = roomCam.target.clone().sub(roomCam.position).normalize();
    const depth = new THREE.Vector3(sampleVm.centerX, sampleVm.centerY, sampleVm.centerZ + sampleVm.depth * 0.5)
      .sub(roomCam.position)
      .dot(camDir);
    const visibleHeightWorld = 2 * depth * Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV_DEG) * 0.5);
    const pxPerWorldUnit = 1080 / visibleHeightWorld;
    // Name font in drawVmBlockPlate is 150..158px on 256px canvas
    const vmNameGlyphPx = sampleVm.height * 0.94 * pxPerWorldUnit * (154 * 0.72 / 256);
    expect(vmNameGlyphPx).toBeGreaterThanOrEqual(14);
    expect(VM_POD_SIZE * pxPerWorldUnit).toBeGreaterThanOrEqual(10);

    // Per-node targetVersion override & non-worker schedulable=false cordon suppression
    expect(isNodeCordoned(nodes[0]!)).toBe(false);
    expect(isNodeNewVersion(makeNode({ id: "om-0", version: "11.0.4", targetVersion: "11.0.4" }), "3.3.11", "11.0.5")).toBe(true);

    // Auto-follow frames whole host + neighboring hosts across full rack width
    nodes[15] = makeNode({ ...nodes[15]!, lifecycle: "recreating" });
    const followId = pickAutoFollowNodeId(nodes, [], null);
    expect(followId).toBe("vm-15");
    const followFraming = computeNodeFollowFraming("vm-15", layout, 1920 / 1080, vmLayout)!;
    const rackForVm = layout.rackById.get(sampleVm.rackId)!;
    const followVisW =
      2 *
      followFraming.target.distanceTo(followFraming.position) *
      Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV_DEG) * 0.5) *
      (1920 / 1080);
    expect(followVisW).toBeGreaterThanOrEqual(Math.max(RACK_WIDTH, VM_SHELF_WIDTH));
    expect(Math.abs(followFraming.target.x - rackForVm.centerX)).toBeLessThan(2.5);
  });

  it("keeps 43-VM labels >= 14px, app cubes >= 10px without overlap, and PENDING outside HUD panels at 1080p and 900p", () => {
    const racks = [
      { id: "rack-a", label: "Rack A", zone: "z1", floorIndex: 0, heightU: 42 },
      { id: "rack-b", label: "Rack B", zone: "z2", floorIndex: 1, heightU: 42 },
      { id: "rack-c", label: "Rack C", zone: "z3", floorIndex: 2, heightU: 42 },
    ];
    const servers = [
      { id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U" as const, model: "2U", zone: "z1" },
      { id: "esxi-a2", name: "esxi-a2", rackId: "rack-a", slotU: 22, formFactor: "2U" as const, model: "2U", zone: "z1" },
      { id: "esxi-a3", name: "esxi-a3", rackId: "rack-a", slotU: 16, formFactor: "2U" as const, model: "2U", zone: "z1" },
      { id: "esxi-b1", name: "esxi-b1", rackId: "rack-b", slotU: 28, formFactor: "2U" as const, model: "2U", zone: "z2" },
      { id: "esxi-b2", name: "esxi-b2", rackId: "rack-b", slotU: 22, formFactor: "2U" as const, model: "2U", zone: "z2" },
      { id: "esxi-b3", name: "esxi-b3", rackId: "rack-b", slotU: 16, formFactor: "2U" as const, model: "2U", zone: "z2" },
      { id: "esxi-c1", name: "esxi-c1", rackId: "rack-c", slotU: 28, formFactor: "2U" as const, model: "2U", zone: "z3" },
      { id: "esxi-c2", name: "esxi-c2", rackId: "rack-c", slotU: 22, formFactor: "2U" as const, model: "2U", zone: "z3" },
      { id: "esxi-c3", name: "esxi-c3", rackId: "rack-c", slotU: 16, formFactor: "2U" as const, model: "2U", zone: "z3" },
    ];
    const nodes: NodeState[] = [];
    for (let i = 0; i < 43; i++) {
      const host = servers[i % servers.length]!;
      const isWorker = i >= 34;
      nodes.push(
        makeNode({
          id: `vm-${i}`,
          name: isWorker ? `diego_cell/${i - 34}` : `ctrl_${i}/0`,
          role: isWorker ? "worker" : "control-plane",
          schedulable: isWorker,
          hostServerId: host.id,
          zone: host.zone,
        }),
      );
    }

    const layout = computeDatacenterLayout(racks, servers, { hasVms: true });
    const vmLayout = computeVmPlacements(layout, nodes);
    const insets = getDefaultSafeInsets(true);
    const roomCam = computePresetCameraFraming("room", layout, nodes, 1920 / 1080, vmLayout, {
      hasOperationLog: true,
    });

    // Every VM is >= 14px tall glyph at 1920x1080 room preset, and app cube >= 10px & above VM label
    for (const vm of vmLayout.vms) {
      const topScreen = projectWorldToScreenFrac(
        new THREE.Vector3(vm.centerX, vm.topY, vm.centerZ + vm.depth * 0.5),
        roomCam,
        1920 / 1080,
      );
      const botScreen = projectWorldToScreenFrac(
        new THREE.Vector3(vm.centerX, vm.bottomY, vm.centerZ + vm.depth * 0.5),
        roomCam,
        1920 / 1080,
      );
      const vmPxH = Math.abs(botScreen.y - topScreen.y) * 1080;
      const capGlyphPx = vmPxH * 0.94 * (154 * 0.72 / 256);
      expect(capGlyphPx).toBeGreaterThanOrEqual(14);

      const podCenter = computeVmPodPosition(vm, 0, 1);
      expect(podCenter.y - VM_POD_SIZE * 0.5).toBeGreaterThan(vm.topY);
      const podTopScreen = projectWorldToScreenFrac(
        podCenter.clone().add(new THREE.Vector3(0, VM_POD_SIZE * 0.5, 0)),
        roomCam,
        1920 / 1080,
      );
      const podBotScreen = projectWorldToScreenFrac(
        podCenter.clone().add(new THREE.Vector3(0, -VM_POD_SIZE * 0.5, 0)),
        roomCam,
        1920 / 1080,
      );
      expect(Math.abs(podBotScreen.y - podTopScreen.y) * 1080).toBeGreaterThanOrEqual(10);
    }

    // No screen-space rectangle overlap between any pair of VMs in room preset
    const rects = vmLayout.vms.map((vm) => {
      const tl = projectWorldToScreenFrac(
        new THREE.Vector3(vm.centerX - vm.width * 0.48, vm.topY, vm.centerZ + vm.depth * 0.5),
        roomCam,
        1920 / 1080,
      );
      const br = projectWorldToScreenFrac(
        new THREE.Vector3(vm.centerX + vm.width * 0.48, vm.bottomY, vm.centerZ + vm.depth * 0.5),
        roomCam,
        1920 / 1080,
      );
      return { left: tl.x, right: br.x, top: tl.y, bottom: br.y };
    });
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        expect(overlapX > 0.002 && overlapY > 0.002).toBe(false);
      }
    }

    // Check PENDING sign visibility at BOTH 1920x1080 and 1600x900
    for (const aspect of [1920 / 1080, 1600 / 900]) {
      const cam = computePresetCameraFraming("room", layout, nodes, aspect, vmLayout, {
        hasOperationLog: true,
      });
      const signLeft = projectWorldToScreenFrac(
        new THREE.Vector3(layout.pendingOrigin.x - 0.78, layout.pendingOrigin.y + 0.8, layout.pendingOrigin.z),
        cam,
        aspect,
      );
      const signRight = projectWorldToScreenFrac(
        new THREE.Vector3(layout.pendingOrigin.x + 0.78, layout.pendingOrigin.y + 0.8, layout.pendingOrigin.z),
        cam,
        aspect,
      );
      const signBot = projectWorldToScreenFrac(
        new THREE.Vector3(layout.pendingOrigin.x, layout.pendingOrigin.y, layout.pendingOrigin.z + layout.pendingPadDepth * 0.5),
        cam,
        aspect,
      );
      expect(signLeft.x).toBeGreaterThan(insets.left - 0.01);
      expect(signRight.x).toBeLessThan(1 - insets.right + 0.01);
      expect(signBot.y).toBeLessThan(1 - insets.bottom + 0.02);
    }

    // Cross-rack evacuation auto-follow frames 2 adjacent racks and falls back to room on 3 racks
    const snap = makeTestSnapshot();
    snap.datacenter = { racks, servers };
    snap.nodes = nodes;
    snap.operationLog = [{ at: 1, text: "BOSH deploy" }];
    const crossRack = computeAutoFollowFraming(
      "vm-36", // on rack-a (36 % 9 = 0), moving to vm-37 on rack-b (37 % 9 = 1)
      snap,
      layout,
      1920 / 1080,
      vmLayout,
      [{ fromNodeId: "vm-36", toNodeId: "vm-37", toPending: false }],
      true,
    )!;
    const roomFallback = computeAutoFollowFraming(
      "vm-34", // rack-c (non-adjacent to rack-a)
      snap,
      layout,
      1920 / 1080,
      vmLayout,
      [{ fromNodeId: "vm-34", toNodeId: "vm-36", toPending: false }],
      true,
    )!;
    expect(crossRack.target.x).toBeLessThan(roomCam.target.x - 0.5);
    expect(roomFallback.target.x).toBeCloseTo(roomCam.target.x, 2);
  });

  it("keeps PENDING area clear of compact panels in bare-metal room view at 1080p and 900p", () => {
    const snap = makeTestSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const insets = getDefaultSafeInsets(false);
    for (const aspect of [1920 / 1080, 1600 / 900]) {
      const roomCam = computePresetCameraFraming("room", layout, snap.nodes, aspect, undefined, {
        hasOperationLog: false,
      });
      const signRight = projectWorldToScreenFrac(
        new THREE.Vector3(layout.pendingOrigin.x + 0.78, layout.pendingOrigin.y + 0.8, layout.pendingOrigin.z),
        roomCam,
        aspect,
      );
      expect(signRight.x).toBeLessThan(1 - insets.right + 0.01);
    }
  });

  it("maps pods hosted on VM nodes onto their VM top surface while routing pending pods to Pending", () => {
    const snap = makeTestSnapshot();
    snap.datacenter.racks = [{ id: "rack-a", label: "Rack A", zone: "z1", floorIndex: 0, heightU: 42 }];
    snap.datacenter.servers = [{ id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 20, formFactor: "2U", model: "2U", zone: "z1" }];
    snap.nodes = [makeNode({ id: "cell-0", name: "diego_cell/0", hostServerId: "esxi-a1", zone: "z1" })];
    snap.pods = [
      { id: "app-0", workloadId: "web", nodeId: "cell-0", phase: "running" },
      { id: "app-1", workloadId: "web", nodeId: null, phase: "pending", reason: "insufficient resources: memory" },
    ];

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const vmLayout = computeVmPlacements(layout, snap.nodes);
    const vm = vmLayout.vmById.get("cell-0")!;
    const targets = computeAllPodTargets(snap, layout, vmLayout);

    expect(targets.get("app-0")!.y).toBeCloseTo(vm.topY + 0.06, 1);
    expect(targets.get("app-1")!.x).toBeCloseTo(computePendingPodPosition(layout.pendingOrigin, 0).x, 4);
  });

  it("detects bare-metal active focus via NodeState.activity without affecting Lesson 1 or VM Lesson 2 nodes", () => {
    const bareIdle = makeNode({ id: "cp-0", role: "control-plane", schedulable: false });
    const bareSteady = makeNode({ id: "cp-1", role: "control-plane", schedulable: false, activity: "running" });
    const bareAdminShell = makeNode({
      id: "cp-0",
      role: "control-plane",
      lifecycle: "ready",
      schedulable: false,
      activity: "admin shell: kubeadm upgrade apply v1.37.3",
    });
    const vmActive = makeNode({
      id: "cell-0",
      hostServerId: "esxi-a1",
      lifecycle: "draining",
      activity: "executing drain",
    });

    expect(isNodeActiveFocus(bareIdle)).toBe(false);
    expect(isNodeActiveFocus(bareSteady)).toBe(false);
    expect(isNodeActiveFocus(bareAdminShell)).toBe(true);
    expect(isNodeActiveFocus(vmActive)).toBe(false);

    expect(formatActiveFocusLabel(bareAdminShell)).toBe("cp-0 · kubeadm upgrade apply v1.37.3");
    const longActivity = makeNode({
      id: "worker-0",
      activity: "admin shell: kubectl drain worker-0 --ignore-daemonsets --delete-emptydir-data",
    });
    const formattedLong = formatActiveFocusLabel(longActivity, 32);
    expect(formattedLong.startsWith("worker-0 · kubectl drain")).toBe(true);
    expect(formattedLong.endsWith("…")).toBe(true);
    expect(formattedLong.length).toBeLessThanOrEqual("worker-0 · ".length + 32);
  });

  it("prioritizes bare-metal active-focus nodes in pickAutoFollowNodeId even while ready", () => {
    const nodes = [
      makeNode({ id: "cp-0", role: "control-plane", lifecycle: "ready", schedulable: false, activity: "admin shell: kubeadm upgrade plan" }),
      makeNode({ id: "worker-0", lifecycle: "updating", schedulable: false }),
    ];

    expect(pickAutoFollowNodeId(nodes, ["worker-0"], "worker-0")).toBe("cp-0");

    // Moving admin shell to cp-1 switches auto-follow immediately
    nodes[0] = makeNode({ id: "cp-0", role: "control-plane", lifecycle: "ready", schedulable: false });
    nodes.push(makeNode({ id: "cp-1", role: "control-plane", lifecycle: "ready", schedulable: false, activity: "admin shell: kubeadm upgrade node" }));
    expect(pickAutoFollowNodeId(nodes, ["worker-0", "cp-1"], "cp-0")).toBe("cp-1");
  });

  it("normalizes optional leading v in version badges and avoids false cordon on schedulable updating workers", () => {
    const oldKube = makeNode({ id: "cp-0", version: "v1.36.7" });
    const newKube = makeNode({ id: "cp-1", version: "v1.37.3" });
    expect(isNodeNewVersion(oldKube, "1.36.7", "1.37.3")).toBe(false);
    expect(isNodeNewVersion(newKube, "1.36.7", "1.37.3")).toBe(true);
    expect(isNodeNewVersion(makeNode({ id: "w-0", version: "1.36.7" }), "1.36.7", "1.37.3")).toBe(false);
    expect(isNodeNewVersion(makeNode({ id: "w-1", version: "1.37.3" }), "1.36.7", "1.37.3")).toBe(true);

    const preDrainWorker = makeNode({ id: "worker-0", role: "worker", lifecycle: "updating", schedulable: true });
    const postDrainWorker = makeNode({ id: "worker-1", role: "worker", lifecycle: "updating", schedulable: false });
    expect(isNodeCordoned(preDrainWorker)).toBe(false);
    expect(isNodeCordoned(postDrainWorker)).toBe(true);
  });

  it("frames bare-metal command-terminal clusters cleanly above bottom HUD at 1080p and 900p with DaemonSet pods on control plane", () => {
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
      makeNode({ id: "cp-0", role: "control-plane", schedulable: false, activity: "admin shell: kubeadm upgrade apply" }),
      makeNode({ id: "cp-1", role: "control-plane", schedulable: false }),
      makeNode({ id: "cp-2", role: "control-plane", schedulable: false }),
      makeNode({ id: "worker-0", role: "worker" }),
      makeNode({ id: "worker-1", role: "worker" }),
      makeNode({ id: "worker-2", role: "worker" }),
      makeNode({ id: "worker-3", role: "worker" }),
      makeNode({ id: "worker-4", role: "worker" }),
      makeNode({ id: "worker-5", role: "worker" }),
    ];
    snap.operationLog = [
      { at: 1, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo kubeadm upgrade apply v1.37.3" },
    ];
    expect(hasCommandOperationLog(snap)).toBe(true);
    expect(hasCommandOperationLog({ operationLog: [{ at: 1, text: "BOSH deploy" }] })).toBe(false);

    // Existing Lesson 1 & Lesson 2 safe insets stay unchanged
    expect(getDefaultSafeInsets(false).bottom).toBeCloseTo(0.285, 4);
    expect(getDefaultSafeInsets(true, false).bottom).toBeCloseTo(0.365, 4);
    expect(getDefaultSafeInsets(true, true).bottom).toBeGreaterThanOrEqual(0.39);

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);

    // Control-plane DaemonSet pods sit on cp-0..cp-2 shelves without clipping the server below
    const cp0 = layout.serverById.get("cp-0")!;
    const cp1 = layout.serverById.get("cp-1")!;
    const cp0Pod = computePodShelfPosition(cp0, 0);
    expect(cp0Pod.y + POD_SIZE * 0.5).toBeLessThan(cp0.bottomY);
    expect(cp0.shelfCenterY - 0.02).toBeGreaterThan(cp1.topY);

    // Room view & auto-follow clear the expanded ~40% bottom terminal stack at both 1080p and 900p
    const cmdInsets = getDefaultSafeInsets(true, true);
    for (const aspect of [1920 / 1080, 1600 / 900]) {
      const roomCam = computePresetCameraFraming("room", layout, snap.nodes, aspect, undefined, {
        hasOperationLog: true,
        hasCommandLog: true,
      });
      const signRight = projectWorldToScreenFrac(
        new THREE.Vector3(layout.pendingOrigin.x + 0.78, layout.pendingOrigin.y + 0.8, layout.pendingOrigin.z),
        roomCam,
        aspect,
      );
      const lowestWorker = layout.serverById.get("worker-2")!;
      const lowestBot = projectWorldToScreenFrac(
        new THREE.Vector3(lowestWorker.centerX, lowestWorker.shelfCenterY, lowestWorker.shelfCenterZ),
        roomCam,
        aspect,
      );
      expect(signRight.x).toBeLessThan(1 - cmdInsets.right + 0.01);
      expect(lowestBot.y).toBeLessThan(1 - cmdInsets.bottom + 0.02);

      // Auto-following the lowest worker frames its chassis well above the expanded terminal panel
      const followCam = computeNodeFollowFraming("worker-2", layout, aspect, undefined, {
        hasOperationLog: true,
        hasCommandLog: true,
      })!;
      const followedCenter = projectWorldToScreenFrac(
        new THREE.Vector3(lowestWorker.centerX, lowestWorker.centerY, lowestWorker.frontZ),
        followCam,
        aspect,
      );
      expect(followedCenter.y).toBeLessThan(1 - cmdInsets.bottom);
    }
  });

  it("classifies datastore member badges cleanly (leader, healthy, unhealthy, removed) and hides them when datastore is absent", () => {
    expect(findDatastoreMemberForNode(undefined, "cp-0")).toBeNull();

    const datastore: DatastoreState = {
      kind: "etcd",
      quorum: "no-tolerance",
      message: "2 of 3 members are available, cp-1 is unhealthy",
      members: [
        { nodeId: "cp-0", name: "etcd-cp-0", healthy: true, isLeader: true },
        { nodeId: "cp-1", name: "etcd-cp-1", healthy: false, isLeader: false },
        { nodeId: "cp-2", name: "etcd-cp-2", healthy: true, isLeader: false },
      ],
    };

    const leader = findDatastoreMemberForNode(datastore, "cp-0")!;
    const unhealthy = findDatastoreMemberForNode(datastore, "cp-1")!;
    const healthy = findDatastoreMemberForNode(datastore, "cp-2")!;
    const nonMember = findDatastoreMemberForNode(datastore, "worker-0");

    expect(leader.status).toBe("leader");
    expect(leader.isLeader).toBe(true);
    expect(leader.badgeText).toContain("LEADER");

    expect(unhealthy.status).toBe("unhealthy");
    expect(unhealthy.isLeader).toBe(false);
    expect(unhealthy.badgeText).toContain("UNHEALTHY");

    expect(healthy.status).toBe("healthy");
    expect(healthy.isLeader).toBe(false);
    expect(healthy.badgeText).toContain("HEALTHY");

    expect(nonMember).toBeNull();

    // Removed overrides leader/healthy so ghosted removed member never looks active
    const removed = classifyDatastoreMember("etcd", {
      nodeId: "cp-1",
      name: "etcd-cp-1",
      healthy: true,
      isLeader: true,
      removed: true,
    });
    expect(removed.status).toBe("removed");
    expect(removed.isLeader).toBe(false);
    expect(removed.badgeText).toContain("REMOVED");
  });

  it("places control-plane datastore badges without overlapping lower servers and keeps them readable at room and control-plane presets", () => {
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
    const cp0 = layout.serverById.get("cp-0")!;
    const cp1 = layout.serverById.get("cp-1")!;
    const badgeHeight = 0.195;
    const cp0BadgeCenterY = cp0.centerY - cp0.chassisHeight * 0.5 - 0.105;
    const cp0BadgeBottomY = cp0BadgeCenterY - badgeHeight * 0.5;
    // Generous vertical clearance above cp-1 top
    expect(cp0BadgeBottomY).toBeGreaterThan(cp1.topY + 0.25);

    const cpCam = computePresetCameraFraming("control-plane", layout, snap.nodes, 1920 / 1080, undefined, {
      hasOperationLog: true,
      hasCommandLog: true,
    });
    const topProj = projectWorldToScreenFrac(
      new THREE.Vector3(cp0.centerX, cp0BadgeCenterY + badgeHeight * 0.5, cp0.frontZ + 0.048),
      cpCam,
      1920 / 1080,
    );
    const botProj = projectWorldToScreenFrac(
      new THREE.Vector3(cp0.centerX, cp0BadgeCenterY - badgeHeight * 0.5, cp0.frontZ + 0.048),
      cpCam,
      1920 / 1080,
    );
    const badgePx = Math.abs(botProj.y - topProj.y) * 1080;
    expect(badgePx).toBeGreaterThanOrEqual(30);
  });

  it("classifies bare-metal re-provisioning stages while leaving Lesson 1-3 upgrade states untouched", () => {
    // Standard Lesson 1 upgrade states must return "none"
    expect(classifyBareMetalProvisionStage(makeNode({ id: "cp-0", lifecycle: "ready" }))).toBe("none");
    expect(classifyBareMetalProvisionStage(makeNode({ id: "cp-0", lifecycle: "cordoned", schedulable: false }))).toBe("none");
    expect(classifyBareMetalProvisionStage(makeNode({ id: "cp-0", lifecycle: "draining", schedulable: false }))).toBe("none");
    expect(classifyBareMetalProvisionStage(makeNode({ id: "cp-0", lifecycle: "updating", progress: 0.5 }))).toBe("none");
    expect(classifyBareMetalProvisionStage(makeNode({ id: "cp-0", lifecycle: "rebooting", power: "off" }))).toBe("none");
    expect(classifyBareMetalProvisionStage(makeNode({ id: "cp-0", lifecycle: "post", power: "post", progress: 0.4 }))).toBe("none");
    expect(classifyBareMetalProvisionStage(makeNode({ id: "cp-0", lifecycle: "not-ready", power: "on" }))).toBe("none");

    // VM nodes (Lesson 2) must always return "none"
    expect(
      classifyBareMetalProvisionStage(
        makeNode({ id: "vm-0", hostServerId: "esxi-a1", lifecycle: "starting", activity: "starting jobs" }),
        true,
      ),
    ).toBe("none");

    // Bare-metal hardware replacement / re-provisioning sequence
    expect(
      classifyBareMetalProvisionStage(
        makeNode({ id: "cp-1", lifecycle: "not-ready", power: "off" }),
      ),
    ).toBe("powered-off");
    expect(
      classifyBareMetalProvisionStage(
        makeNode({ id: "cp-1", lifecycle: "not-ready", power: "off", activity: "BMC power-on via iLO Redfish" }),
      ),
    ).toBe("bmc-power-on");
    expect(
      classifyBareMetalProvisionStage(
        makeNode({ id: "cp-1", lifecycle: "post", power: "post", progress: 0.35 }),
        true,
      ),
    ).toBe("post-sweep");
    expect(
      classifyBareMetalProvisionStage(
        makeNode({ id: "cp-1", lifecycle: "updating", power: "on", progress: 0.5, activity: "Installing RHCOS image" }),
      ),
    ).toBe("reimaging");
    expect(
      classifyBareMetalProvisionStage(
        makeNode({ id: "cp-1", lifecycle: "starting", power: "on" }),
      ),
    ).toBe("joining");
    expect(
      classifyBareMetalProvisionStage(
        makeNode({ id: "cp-1", lifecycle: "not-ready", power: "on", activity: "Joining cluster and syncing etcd member" }),
      ),
    ).toBe("joining");

    // Rewind & dissolve visual durations remain readable even at 300x speed
    const fast = computeVisualDurations(300);
    expect(fast.restoreRewindSeconds).toBeGreaterThanOrEqual(1.8);
    expect(fast.restoreDissolveSeconds).toBeGreaterThanOrEqual(2.4);
  });

  it("normalizes SafeViewportInsetsPx safely and keeps all racks & PENDING uncovered across 1440x900, 1366x768, and 1920x1080", () => {
    // Clamping sanity check on extreme tiny viewport
    const clamped = normalizeSafeViewportInsets(
      { top: 400, bottom: 400, left: 500, right: 500 },
      600,
      500,
    );
    expect(clamped.left + clamped.right).toBeLessThanOrEqual(0.7201);
    expect(clamped.top + clamped.bottom).toBeLessThanOrEqual(0.7201);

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

    const viewports = [
      // < 1600px: side panels collapsed (~40px tabs), captions Off (96px bottom) & Compact (180px bottom)
      { w: 1440, h: 900, insetsPx: { top: 44, bottom: 96, left: 40, right: 40 } },
      { w: 1440, h: 900, insetsPx: { top: 44, bottom: 180, left: 40, right: 40 } },
      { w: 1366, h: 768, insetsPx: { top: 44, bottom: 96, left: 40, right: 40 } },
      { w: 1366, h: 768, insetsPx: { top: 44, bottom: 180, left: 40, right: 40 } },
      // >= 1600px: side panels open (~310px each), captions Off (100px bottom) & Compact (184px bottom)
      { w: 1920, h: 1080, insetsPx: { top: 44, bottom: 100, left: 310, right: 320 } },
      { w: 1920, h: 1080, insetsPx: { top: 44, bottom: 184, left: 310, right: 320 } },
    ];

    for (const vp of viewports) {
      const aspect = vp.w / vp.h;
      const norm = normalizeSafeViewportInsets(vp.insetsPx, vp.w, vp.h);
      const cam = computePresetCameraFraming("room", layout, snap.nodes, aspect, undefined, {
        insets: norm,
      });

      // Every server front corner must project strictly inside the HUD-free safe rectangle
      for (const sp of layout.servers) {
        for (const corner of [
          new THREE.Vector3(sp.centerX - RACK_WIDTH * 0.5, sp.topY, sp.frontZ),
          new THREE.Vector3(sp.centerX + RACK_WIDTH * 0.5, sp.shelfCenterY, sp.shelfCenterZ),
        ]) {
          const p = projectWorldToScreenFrac(corner, cam, aspect);
          expect(p.x).toBeGreaterThanOrEqual(norm.left - 0.01);
          expect(p.x).toBeLessThanOrEqual(1 - norm.right + 0.01);
          expect(p.y).toBeGreaterThanOrEqual(norm.top - 0.01);
          expect(p.y).toBeLessThanOrEqual(1 - norm.bottom + 0.01);
        }
      }

      // PENDING pad also stays clear of HUD panels and bottom bar
      const pendingRight = projectWorldToScreenFrac(
        new THREE.Vector3(layout.pendingOrigin.x + 0.78, layout.pendingOrigin.y + 0.8, layout.pendingOrigin.z),
        cam,
        aspect,
      );
      const pendingBot = projectWorldToScreenFrac(
        new THREE.Vector3(layout.pendingOrigin.x, layout.pendingOrigin.y, layout.pendingOrigin.z + layout.pendingPadDepth * 0.5),
        cam,
        aspect,
      );
      expect(pendingRight.x).toBeLessThanOrEqual(1 - norm.right + 0.01);
      expect(pendingBot.y).toBeLessThanOrEqual(1 - norm.bottom + 0.015);
    }
  });
});
