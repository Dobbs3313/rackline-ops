import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  STATUS_COLORS,
  type ClusterSnapshot,
  type DiskLayout,
  type NetworkDeviceLayout,
  type NetworkLinkLayout,
  type NodeState,
  type OsdState,
  type RackLayout,
  type ServerLayout,
} from "../core/contracts";
import { SceneAnimationState } from "./animation";
import {
  CAMERA_FOV_DEG,
  computeAllPodPlacements,
  computeDatacenterLayout,
  computePresetCameraFraming,
} from "./layout";
import { computeResolvedNetworkLinks } from "./network";
import {
  DRIVE_BAY_REGION,
  STORAGE_COLORS,
  StorageAnimationTracker,
  classifyFillLevel,
  computeRackStorageSummaries,
  computeRecoveryFlowSpeedScale,
  computeServerDiskBays,
  computeStorageCopyHealth,
  computeStorageHudPlacements,
  extractPdbLabel,
  getBlockedWorkloadsOnServer,
  getStorageServerIds,
  hasStorageData,
  resolveNooutFlags,
  resolveRecoveryFlowPaths,
} from "./storage";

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
    version: "4.22.24",
    power: "on",
    healthLed: "green",
    capacityCpu: 16,
    allocatedCpu: 6,
    ...overrides,
  };
}

/**
 * Build a Lesson 8-shaped bare-metal ODF/Ceph snapshot (3 compute racks + Rack N,
 * cp-0..2 + worker-0..1 in Rack A, worker-2..3 in Rack B, worker-4..5 in Rack C,
 * 2 NVMe disks per worker -> osd.0..osd.11, full leaf/spine network links).
 */
function makeStorageSnapshot(): ClusterSnapshot {
  const racks: RackLayout[] = [
    { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
    { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
    { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
    { id: "rack-net", label: "Rack N", floorIndex: 3, heightU: 42, kind: "network" },
  ];

  const servers: ServerLayout[] = [
    { id: "cp-0", rackId: "rack-a", slotU: 34, formFactor: "1U", model: "1U Gen11-class" },
    { id: "cp-1", rackId: "rack-a", slotU: 30, formFactor: "1U", model: "1U Gen11-class" },
    { id: "cp-2", rackId: "rack-a", slotU: 26, formFactor: "1U", model: "1U Gen11-class" },
    { id: "worker-0", rackId: "rack-a", slotU: 18, formFactor: "2U", model: "2U Gen11-class" },
    { id: "worker-1", rackId: "rack-a", slotU: 12, formFactor: "2U", model: "2U Gen11-class" },
    { id: "worker-2", rackId: "rack-b", slotU: 24, formFactor: "2U", model: "2U Gen11-class" },
    { id: "worker-3", rackId: "rack-b", slotU: 16, formFactor: "2U", model: "2U Gen11-class" },
    { id: "worker-4", rackId: "rack-c", slotU: 24, formFactor: "2U", model: "2U Gen11-class" },
    { id: "worker-5", rackId: "rack-c", slotU: 16, formFactor: "2U", model: "2U Gen11-class" },
  ];

  const networkDevices: NetworkDeviceLayout[] = [
    { id: "leaf-a1", name: "leaf-a1", kind: "leaf-switch", rackId: "rack-a", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "leaf-a2", name: "leaf-a2", kind: "leaf-switch", rackId: "rack-a", slotU: 41, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "mgmt-a", name: "mgmt-a", kind: "mgmt-switch", rackId: "rack-a", slotU: 40, heightU: 1, model: "1U 48-port 1G mgmt switch", portCount: 48 },
    { id: "leaf-b1", name: "leaf-b1", kind: "leaf-switch", rackId: "rack-b", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "leaf-b2", name: "leaf-b2", kind: "leaf-switch", rackId: "rack-b", slotU: 41, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "mgmt-b", name: "mgmt-b", kind: "mgmt-switch", rackId: "rack-b", slotU: 40, heightU: 1, model: "1U 48-port 1G mgmt switch", portCount: 48 },
    { id: "leaf-c1", name: "leaf-c1", kind: "leaf-switch", rackId: "rack-c", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "leaf-c2", name: "leaf-c2", kind: "leaf-switch", rackId: "rack-c", slotU: 41, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "mgmt-c", name: "mgmt-c", kind: "mgmt-switch", rackId: "rack-c", slotU: 40, heightU: 1, model: "1U 48-port 1G mgmt switch", portCount: 48 },
    { id: "spine-1", name: "spine-1", kind: "spine-switch", rackId: "rack-net", slotU: 42, heightU: 1, model: "1U 32-port 100G spine switch", portCount: 32 },
    { id: "spine-2", name: "spine-2", kind: "spine-switch", rackId: "rack-net", slotU: 41, heightU: 1, model: "1U 32-port 100G spine switch", portCount: 32 },
  ];

  const networkLinks: NetworkLinkLayout[] = [
    { id: "w0-l1", a: { kind: "server", id: "worker-0", port: "ens1f0" }, b: { kind: "device", id: "leaf-a1", port: "1" }, role: "data", bond: "bond0" },
    { id: "w0-l2", a: { kind: "server", id: "worker-0", port: "ens1f1" }, b: { kind: "device", id: "leaf-a2", port: "1" }, role: "data", bond: "bond0" },
    { id: "w1-l1", a: { kind: "server", id: "worker-1", port: "ens1f0" }, b: { kind: "device", id: "leaf-a1", port: "2" }, role: "data", bond: "bond0" },
    { id: "w1-l2", a: { kind: "server", id: "worker-1", port: "ens1f1" }, b: { kind: "device", id: "leaf-a2", port: "2" }, role: "data", bond: "bond0" },
    { id: "w2-l1", a: { kind: "server", id: "worker-2", port: "ens1f0" }, b: { kind: "device", id: "leaf-b1", port: "1" }, role: "data", bond: "bond0" },
    { id: "w2-l2", a: { kind: "server", id: "worker-2", port: "ens1f1" }, b: { kind: "device", id: "leaf-b2", port: "1" }, role: "data", bond: "bond0" },
    { id: "w3-l1", a: { kind: "server", id: "worker-3", port: "ens1f0" }, b: { kind: "device", id: "leaf-b1", port: "2" }, role: "data", bond: "bond0" },
    { id: "w3-l2", a: { kind: "server", id: "worker-3", port: "ens1f1" }, b: { kind: "device", id: "leaf-b2", port: "2" }, role: "data", bond: "bond0" },
    { id: "w4-l1", a: { kind: "server", id: "worker-4", port: "ens1f0" }, b: { kind: "device", id: "leaf-c1", port: "1" }, role: "data", bond: "bond0" },
    { id: "w4-l2", a: { kind: "server", id: "worker-4", port: "ens1f1" }, b: { kind: "device", id: "leaf-c2", port: "1" }, role: "data", bond: "bond0" },
    { id: "w5-l1", a: { kind: "server", id: "worker-5", port: "ens1f0" }, b: { kind: "device", id: "leaf-c1", port: "2" }, role: "data", bond: "bond0" },
    { id: "w5-l2", a: { kind: "server", id: "worker-5", port: "ens1f1" }, b: { kind: "device", id: "leaf-c2", port: "2" }, role: "data", bond: "bond0" },
    { id: "la1-s1", a: { kind: "device", id: "leaf-a1", port: "49" }, b: { kind: "device", id: "spine-1", port: "1" }, role: "uplink" },
    { id: "la2-s2", a: { kind: "device", id: "leaf-a2", port: "50" }, b: { kind: "device", id: "spine-2", port: "1" }, role: "uplink" },
    { id: "lb1-s1", a: { kind: "device", id: "leaf-b1", port: "49" }, b: { kind: "device", id: "spine-1", port: "2" }, role: "uplink" },
    { id: "lb2-s2", a: { kind: "device", id: "leaf-b2", port: "50" }, b: { kind: "device", id: "spine-2", port: "2" }, role: "uplink" },
    { id: "lc1-s1", a: { kind: "device", id: "leaf-c1", port: "49" }, b: { kind: "device", id: "spine-1", port: "3" }, role: "uplink" },
    { id: "lc2-s2", a: { kind: "device", id: "leaf-c2", port: "50" }, b: { kind: "device", id: "spine-2", port: "3" }, role: "uplink" },
  ];

  const workerDefs: { id: string; rack: string }[] = [
    { id: "worker-0", rack: "rack-a" },
    { id: "worker-1", rack: "rack-a" },
    { id: "worker-2", rack: "rack-b" },
    { id: "worker-3", rack: "rack-b" },
    { id: "worker-4", rack: "rack-c" },
    { id: "worker-5", rack: "rack-c" },
  ];

  const disks: DiskLayout[] = [];
  const osds: OsdState[] = [];
  const diskStates: { id: string; health: "ok" | "failed" | "removed" | "new"; osdId?: number }[] = [];

  let osdCounter = 0;
  for (const w of workerDefs) {
    for (let bay = 0; bay < 2; bay++) {
      const diskId = `${w.id}-bay-${bay}`;
      const osdId = osdCounter++;
      disks.push({
        id: diskId,
        serverId: w.id,
        bay,
        sizeTiB: 3.49,
        model: "3.84 TB NVMe",
      });
      osds.push({
        id: osdId,
        diskId,
        nodeId: w.id,
        up: true,
        in: true,
        status: "up",
        usedFraction: 0.45,
        crushLocation: `root=default,rack=${w.rack},host=${w.id}`,
        pgCount: 46,
      });
      diskStates.push({ id: diskId, health: "ok", osdId });
    }
  }

  return {
    simSeconds: 0,
    platformId: "openshift",
    platformName: "OpenShift",
    vocabulary: {
      node: "Node",
      group: "MachineConfigPool",
      component: "ClusterOperator",
      drain: "Drain",
      disruptionRule: "PodDisruptionBudget",
    },
    fromVersion: "4.22.24",
    toVersion: "4.22.24",
    clusterVersion: "4.22.24",
    phases: [{ id: "healthy", label: "Healthy" }],
    currentPhaseId: "healthy",
    overallProgress: 0,
    finished: false,
    stalled: false,
    datacenter: {
      racks,
      servers,
      networkDevices,
      networkLinks,
      disks,
    },
    nodes: [
      makeNode({ id: "cp-0", role: "control-plane", schedulable: false }),
      makeNode({ id: "cp-1", role: "control-plane", schedulable: false }),
      makeNode({ id: "cp-2", role: "control-plane", schedulable: false }),
      ...workerDefs.map((w) => makeNode({ id: w.id, role: "worker" })),
    ],
    workloads: [
      { id: "postgres", name: "postgres", kind: "app", replicas: 1, cpuPerReplica: 2, colorIndex: 0, availableReplicas: 1, controller: "StatefulSet" },
      { id: "orders-db", name: "orders-db", kind: "app", replicas: 1, cpuPerReplica: 2, colorIndex: 1, availableReplicas: 1, controller: "StatefulSet" },
      { id: "web", name: "web-frontend", kind: "app", replicas: 2, cpuPerReplica: 1, colorIndex: 2, availableReplicas: 2, controller: "Deployment" },
    ],
    pods: [
      { id: "postgres-0", workloadId: "postgres", nodeId: "worker-2", phase: "running" },
      { id: "orders-db-0", workloadId: "orders-db", nodeId: "worker-3", phase: "running" },
      { id: "web-0", workloadId: "web", nodeId: "worker-0", phase: "running" },
      { id: "web-1", workloadId: "web", nodeId: "worker-4", phase: "running" },
    ],
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Storage test", body: "Testing Lesson 8 3D visuals" },
    storage: {
      name: "ocs-storagecluster-cephcluster",
      health: "HEALTH_OK",
      checks: [],
      failureDomain: "rack",
      replicas: { size: 3, minSize: 2 },
      osds,
      disks: diskStates,
      monitors: [
        { name: "a", nodeId: "worker-0", inQuorum: true },
        { name: "b", nodeId: "worker-2", inQuorum: true },
        { name: "c", nodeId: "worker-4", inQuorum: true },
      ],
      pgStates: [{ state: "active+clean", count: 185 }],
      pgTotal: 185,
      usage: { usedTiB: 18.8, totalTiB: 41.9 },
      ratios: { nearfull: 0.75, backfillfull: 0.80, full: 0.85 },
      flags: [],
    },
  };
}

describe("scene/storage drive bays & disk/OSD state mapping", () => {
  it("lays out drive bays left-to-right inside the server bezel without overlapping or touching the nameplate", () => {
    const snap = makeStorageSnapshot();
    // Reverse disk input order for worker-3 to ensure explicit sorting by `bay`
    snap.datacenter.disks = [
      ...snap.datacenter.disks!.filter((d) => d.serverId !== "worker-3"),
      { id: "worker-3-bay-1", serverId: "worker-3", bay: 1, sizeTiB: 3.49, model: "3.84 TB NVMe" },
      { id: "worker-3-bay-0", serverId: "worker-3", bay: 0, sizeTiB: 3.49, model: "3.84 TB NVMe" },
    ];

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const bays = computeServerDiskBays(snap, layout);
    expect(bays).toHaveLength(12);

    const w3Bays = bays.filter((b) => b.serverId === "worker-3");
    expect(w3Bays.map((b) => b.disk.bay)).toEqual([0, 1]);
    expect(w3Bays[0]!.localX).toBeLessThan(w3Bays[1]!.localX);

    // Every bay stays inside DRIVE_BAY_REGION and strictly left of the nameplate (x = -0.20)
    for (const bay of bays) {
      expect(bay.localX - bay.width * 0.5).toBeGreaterThanOrEqual(DRIVE_BAY_REGION.minX - 1e-4);
      expect(bay.localX + bay.width * 0.5).toBeLessThanOrEqual(DRIVE_BAY_REGION.maxX + 1e-4);
      expect(bay.localX + bay.width * 0.5).toBeLessThan(-0.20);
    }

    // Sibling bays on the same server do not overlap
    const gap =
      (w3Bays[1]!.localX - w3Bays[1]!.width * 0.5) -
      (w3Bays[0]!.localX + w3Bays[0]!.width * 0.5);
    expect(gap).toBeGreaterThan(0.01);

    // 4 bays on a 2U server wrap cleanly into 2 rows x 2 cols
    snap.datacenter.disks!.push(
      { id: "worker-3-bay-2", serverId: "worker-3", bay: 2, sizeTiB: 3.49, model: "3.84 TB NVMe" },
      { id: "worker-3-bay-3", serverId: "worker-3", bay: 3, sizeTiB: 3.49, model: "3.84 TB NVMe" },
    );
    const expanded = computeServerDiskBays(snap, layout).filter((b) => b.serverId === "worker-3");
    expect(expanded).toHaveLength(4);
    expect(expanded[0]!.localY).toBeGreaterThan(expanded[2]!.localY);
    expect(expanded[0]!.localX).toBeCloseTo(expanded[2]!.localX, 4);
  });

  it("maps ok/failed/removed/new disk health, OSD up/in status, and 75/80/85% fill thresholds cleanly", () => {
    const snap = makeStorageSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });

    // Mutate four disks to cover every health + threshold state
    const st = snap.storage!;
    // osd.7 (worker-3-bay-1): failed
    st.disks.find((d) => d.id === "worker-3-bay-1")!.health = "failed";
    const osd7 = st.osds.find((o) => o.id === 7)!;
    osd7.up = false;
    osd7.status = "down";
    // osd.6 (worker-3-bay-0): ok disk, OSD down/out
    const osd6 = st.osds.find((o) => o.id === 6)!;
    osd6.up = false;
    osd6.in = false;
    osd6.status = "down";
    // osd.4 (worker-2-bay-0): nearfull (76%)
    st.osds.find((o) => o.id === 4)!.usedFraction = 0.76;
    // osd.5 (worker-2-bay-1): backfillfull (81%)
    st.osds.find((o) => o.id === 5)!.usedFraction = 0.81;
    // osd.0 (worker-0-bay-0): full (86%)
    st.osds.find((o) => o.id === 0)!.usedFraction = 0.86;
    // worker-4-bay-0: removed
    st.disks.find((d) => d.id === "worker-4-bay-0")!.health = "removed";
    st.disks.find((d) => d.id === "worker-4-bay-0")!.osdId = undefined;
    st.osds.find((o) => o.id === 8)!.diskId = undefined;
    // worker-4-bay-1: new replacement disk without OSD
    st.disks.find((d) => d.id === "worker-4-bay-1")!.health = "new";
    st.disks.find((d) => d.id === "worker-4-bay-1")!.osdId = undefined;
    st.osds.find((o) => o.id === 9)!.diskId = undefined;

    const bays = computeServerDiskBays(snap, layout);
    const byId = new Map(bays.map((b) => [b.disk.id, b]));

    // Healthy normal disk
    const healthy = byId.get("worker-1-bay-0")!;
    expect(healthy.ledMode).toBe("ok-active");
    expect(healthy.ledColorHex).toBe(STORAGE_COLORS.diskOk);
    expect(healthy.fillLevel).toBe("normal");
    expect(healthy.fillColorHex).toBe(STORAGE_COLORS.fillHealthy);
    expect(healthy.tooltipText).toContain("osd.2");
    expect(healthy.tooltipText).toContain("3.84 TB NVMe");
    expect(healthy.tooltipText).toContain("45% used");

    // OK disk with down/out OSD
    const downOut = byId.get("worker-3-bay-0")!;
    expect(downOut.ledMode).toBe("ok-degraded");
    expect(downOut.ledColorHex).toBe(STORAGE_COLORS.diskOkDegraded);
    expect(downOut.fillColorHex).toBe(STORAGE_COLORS.fillDegraded);

    // Failed disk
    const failed = byId.get("worker-3-bay-1")!;
    expect(failed.ledMode).toBe("failed");
    expect(failed.fillColorHex).toBe(STORAGE_COLORS.diskFailedAlert);
    expect(failed.tooltipText).toContain("osd.7");
    expect(failed.tooltipText).toContain("failed");

    // Removed disk
    const removed = byId.get("worker-4-bay-0")!;
    expect(removed.ledMode).toBe("removed");
    expect(removed.usedFraction).toBe(0);
    expect(removed.fillLevel).toBe("empty");
    expect(removed.tooltipText).toContain("removed");

    // New disk
    const newDisk = byId.get("worker-4-bay-1")!;
    expect(newDisk.ledMode).toBe("new");
    expect(newDisk.ledColorHex).toBe(STORAGE_COLORS.diskNew);
    expect(newDisk.usedFraction).toBe(0);
    expect(newDisk.fillLevel).toBe("empty");
    expect(newDisk.tooltipText).toContain("new disk");

    // Threshold colors
    expect(byId.get("worker-2-bay-0")!.fillLevel).toBe("nearfull");
    expect(byId.get("worker-2-bay-0")!.fillColorHex).toBe(STORAGE_COLORS.fillNearfull);
    expect(byId.get("worker-2-bay-1")!.fillLevel).toBe("backfillfull");
    expect(byId.get("worker-2-bay-1")!.fillColorHex).toBe(STORAGE_COLORS.fillBackfillfull);
    expect(byId.get("worker-0-bay-0")!.fillLevel).toBe("full");
    expect(byId.get("worker-0-bay-0")!.fillColorHex).toBe(STORAGE_COLORS.fillFull);

    // Custom non-ODF thresholds are respected
    expect(classifyFillLevel(0.86, { nearfull: 0.85, backfillfull: 0.90, full: 0.95 })).toBe("nearfull");
    expect(classifyFillLevel(0.95, { nearfull: 0.85, backfillfull: 0.90, full: 0.95 })).toBe("full");
  });
});

describe("scene/storage recovery flow routing along Lesson 7 cables", () => {
  it("routes same-rack backfill strictly through the rack leaf and cross-rack recovery through the spines", () => {
    const snap = makeStorageSnapshot();
    snap.storage!.recovery = {
      bytesPerSec: 180_000_000,
      objectsPerSec: 45,
      flows: [
        { fromNodeId: "worker-3", toNodeId: "worker-2", pgs: 28 },
        { fromNodeId: "worker-2", toNodeId: "worker-4", pgs: 12 },
      ],
    };

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const { links } = computeResolvedNetworkLinks(snap, layout);
    const flows = resolveRecoveryFlowPaths(snap, layout, links);

    expect(flows).toHaveLength(2);

    // Same-rack flow: worker-3 -> leaf-b1 -> worker-2 (2 links, never touches spines)
    const sameRack = flows.find((f) => f.fromNodeId === "worker-3" && f.toNodeId === "worker-2")!;
    expect(sameRack.sameRack).toBe(true);
    expect(sameRack.viaLinks).toEqual(["w3-l1", "w2-l1"]);
    const w3 = layout.serverById.get("worker-3")!;
    const w2 = layout.serverById.get("worker-2")!;
    // Directionality: starts near worker-3, ends near worker-2
    expect(Math.abs(sameRack.points[0]!.y - w3.centerY)).toBeLessThan(0.15);
    expect(Math.abs(sameRack.points[sameRack.points.length - 1]!.y - w2.centerY)).toBeLessThan(0.15);

    // Cross-rack flow: worker-2 -> leaf-b1 -> spine-1 -> leaf-c1 -> worker-4 (4 links)
    const crossRack = flows.find((f) => f.fromNodeId === "worker-2" && f.toNodeId === "worker-4")!;
    expect(crossRack.sameRack).toBe(false);
    expect(crossRack.viaLinks).toEqual(["w2-l1", "lb1-s1", "lc1-s1", "w4-l1"]);

    // More PGs -> more / larger beads, and speed scales monotonically with playbackSpeed
    expect(sameRack.beadCount).toBeGreaterThanOrEqual(crossRack.beadCount);
    expect(sameRack.beadRadius).toBeGreaterThan(crossRack.beadRadius);
    expect(computeRecoveryFlowSpeedScale(60)).toBeGreaterThan(computeRecoveryFlowSpeedScale(1));
    expect(computeRecoveryFlowSpeedScale(300)).toBeGreaterThan(computeRecoveryFlowSpeedScale(60));
  });

  it("falls back to standby cable when primary link is down, and to a smooth arc when networkLinks are absent", () => {
    const snap = makeStorageSnapshot();
    snap.storage!.recovery = {
      bytesPerSec: 90_000_000,
      objectsPerSec: 20,
      flows: [{ fromNodeId: "worker-3", toNodeId: "worker-2", pgs: 16 }],
    };
    snap.network = {
      devices: [],
      links: snap.datacenter.networkLinks!.map((l) => ({
        id: l.id,
        status: l.id === "w3-l1" ? "down" : "up",
        active: l.id === "w3-l2" ? true : l.id === "w3-l1" ? false : true,
      })),
    };

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const flowsFailover = resolveRecoveryFlowPaths(snap, layout);
    expect(flowsFailover).toHaveLength(1);
    // Uses leaf-b2 (w3-l2) instead of down w3-l1
    expect(flowsFailover[0]!.viaLinks).toContain("w3-l2");
    expect(flowsFailover[0]!.viaLinks).not.toContain("w3-l1");

    // Without networkLinks, still produces a valid fallback arc
    snap.datacenter.networkLinks = undefined;
    snap.network = undefined;
    const flowsFallback = resolveRecoveryFlowPaths(snap, layout);
    expect(flowsFallback).toHaveLength(1);
    expect(flowsFallback[0]!.viaLinks).toEqual([]);
    expect(flowsFallback[0]!.points.length).toBeGreaterThan(4);
    expect(flowsFallback[0]!.totalLength).toBeGreaterThan(0.5);
  });
});

describe("scene/storage noout flags, copy-count health, drain lock, and frozen workloads", () => {
  it("resolves cluster-wide noout and per-rack bucketFlags (by rack ID and CRUSH location)", () => {
    const snap = makeStorageSnapshot();
    snap.storage!.flags = ["noout"];
    snap.storage!.bucketFlags = [
      { bucket: "rack-a", flags: ["noout"] },
      { bucket: "worker-5", flags: ["noout"] }, // resolved via CRUSH host -> rack-c
    ];

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const noout = resolveNooutFlags(snap, layout);

    expect(noout.clusterNoout).toBe(true);
    expect(noout.rackNooutIds.has("rack-a")).toBe(true);
    expect(noout.rackNooutIds.has("rack-b")).toBe(false);
    expect(noout.rackNooutIds.has("rack-c")).toBe(true);

    const summaries = computeRackStorageSummaries(snap, layout);
    expect(summaries.find((s) => s.rackId === "rack-a")!.hasNoout).toBe(true);
    expect(summaries.find((s) => s.rackId === "rack-b")!.hasNoout).toBe(false);
    expect(summaries.find((s) => s.rackId === "rack-c")!.hasNoout).toBe(true);

    // Rack maxFillLevel follows snapshot.storage.ratios dynamically (not hard-coded 0.75/0.80/0.85)
    snap.storage!.ratios = { nearfull: 0.85, backfillfull: 0.90, full: 0.95 };
    snap.storage!.osds.find((o) => o.id === 4)!.usedFraction = 0.78;
    const customSummaries = computeRackStorageSummaries(snap, layout);
    expect(customSummaries.find((s) => s.rackId === "rack-b")!.maxFillLevel).toBe("normal");
    snap.storage!.osds.find((o) => o.id === 4)!.usedFraction = 0.88;
    const customNearfull = computeRackStorageSummaries(snap, layout);
    expect(customNearfull.find((s) => s.rackId === "rack-b")!.maxFillLevel).toBe("nearfull");
  });

  it("classifies copy-count health across 3/3 healthy, 2/3 degraded/rebuilding, 1/3 peered blocked, 0/3 down, and full", () => {
    const snap = makeStorageSnapshot();

    // 3/3 healthy
    const healthy = computeStorageCopyHealth(snap)!;
    expect(healthy.healthyCopies).toBe(3);
    expect(healthy.severity).toBe("healthy");
    expect(healthy.headline).toContain("3/3");

    // 2/3 degraded
    snap.storage!.pgStates = [
      { state: "active+clean", count: 139 },
      { state: "active+undersized+degraded", count: 46 },
    ];
    const degraded = computeStorageCopyHealth(snap)!;
    expect(degraded.healthyCopies).toBe(2);
    expect(degraded.severity).toBe("degraded");
    expect(degraded.headline).toContain("2/3");
    expect(degraded.headline).toContain("DEGRADED");

    // 2/3 rebuilding
    snap.storage!.pgStates = [
      { state: "active+clean", count: 139 },
      { state: "active+undersized+degraded+remapped+backfilling", count: 46 },
    ];
    const rebuilding = computeStorageCopyHealth(snap)!;
    expect(rebuilding.severity).toBe("degraded");
    expect(rebuilding.headline).toContain("REBUILDING");

    // 1/3 peered -> I/O blocked
    snap.storage!.pgStates = [
      { state: "active+clean", count: 120 },
      { state: "active+undersized+degraded", count: 45 },
      { state: "undersized+degraded+peered", count: 20 },
    ];
    const blocked = computeStorageCopyHealth(snap)!;
    expect(blocked.healthyCopies).toBe(1);
    expect(blocked.severity).toBe("blocked");
    expect(blocked.headline).toContain("1/3");
    expect(blocked.headline).toContain("I/O BLOCKED");
    expect(blocked.accentHex).toBe(STATUS_COLORS.failed);

    // 0/3 down
    snap.storage!.pgStates = [
      { state: "active+clean", count: 170 },
      { state: "down", count: 15 },
    ];
    const down = computeStorageCopyHealth(snap)!;
    expect(down.healthyCopies).toBe(0);
    expect(down.severity).toBe("blocked");
    expect(down.headline).toContain("0/3");

    // Full OSD -> writes blocked even if PGs are active
    snap.storage!.pgStates = [{ state: "active+clean", count: 185 }];
    snap.storage!.checks = [{ code: "OSD_FULL", severity: "HEALTH_ERR", summary: "1 full osd(s)" }];
    snap.storage!.osds[0]!.usedFraction = 0.86;
    const full = computeStorageCopyHealth(snap)!;
    expect(full.severity).toBe("blocked");
    expect(full.headline).toContain("FULL");
  });

  it("tracks drain-blocked locks with Rook PDB names and clears them when the drain proceeds", () => {
    const snap = makeStorageSnapshot();
    const tracker = new StorageAnimationTracker();

    expect(
      extractPdbLabel("Cannot evict pod as it would violate the pod's disruption budget: rook-ceph-osd-rack-rack-b"),
    ).toBe("rook-ceph-osd-rack-rack-b");
    expect(
      extractPdbLabel("blocked by custom-storage-pdb"),
    ).toBe("custom-storage-pdb");

    snap.nodes.find((n) => n.id === "worker-2")!.lifecycle = "draining";
    tracker.handleEvents(
      [
        {
          type: "drain-blocked",
          at: 120,
          nodeId: "worker-2",
          workloadId: "rook-ceph-osd-4",
          reason: "blocked by PDB rook-ceph-osd-rack-rack-b (other rack degraded)",
        },
      ],
      snap,
    );
    tracker.syncSnapshot(snap);

    const lock = tracker.getDrainBlockLock("worker-2");
    expect(lock).not.toBeNull();
    expect(lock!.pdbLabel).toBe("rook-ceph-osd-rack-rack-b");

    // Persists while draining
    for (let i = 0; i < 40; i++) tracker.step(0.1);
    tracker.syncSnapshot(snap);
    expect(tracker.getDrainBlockLock("worker-2")).not.toBeNull();

    // Clears once node transitions out of draining
    snap.nodes.find((n) => n.id === "worker-2")!.lifecycle = "updating";
    tracker.handleEvents(
      [{ type: "node-lifecycle", at: 400, nodeId: "worker-2", from: "draining", to: "updating" }],
      snap,
    );
    tracker.syncSnapshot(snap);
    expect(tracker.getDrainBlockLock("worker-2")).toBeNull();
  });

  it("flags storageBlocked workloads as frozen in SceneAnimationState while keeping pods seated on their nodes", () => {
    const snap = makeStorageSnapshot();
    snap.workloads.find((w) => w.id === "postgres")!.storageBlocked = true;
    snap.workloads.find((w) => w.id === "orders-db")!.storageBlocked = true;

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const placements = computeAllPodPlacements(snap, layout);
    const anim = new SceneAnimationState();
    anim.syncSnapshot(snap, layout, placements.targets, null, placements.scales);
    const frame = anim.step(0.016, snap, placements.targets, placements.scales);

    const pgPod = frame.pods.find((p) => p.podId === "postgres-0")!;
    const ordersPod = frame.pods.find((p) => p.podId === "orders-db-0")!;
    const webPod = frame.pods.find((p) => p.podId === "web-0")!;

    expect(pgPod.storageBlocked).toBe(true);
    expect(pgPod.inFlight).toBe(false);
    expect(ordersPod.storageBlocked).toBe(true);
    expect(webPod.storageBlocked).toBe(false);

    expect(getBlockedWorkloadsOnServer(snap, "worker-2").map((w) => w.name)).toEqual(["postgres"]);
    expect(getBlockedWorkloadsOnServer(snap, "worker-3").map((w) => w.name)).toEqual(["orders-db"]);
    expect(getBlockedWorkloadsOnServer(snap, "worker-0")).toEqual([]);
  });
});

describe("scene/storage camera preset, auto-follow, and zero-regression guard", () => {
  it("frames all storage worker racks and drive bays tightly inside the safe viewport at 1080p and 900p", () => {
    const snap = makeStorageSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const storageServerIds = getStorageServerIds(snap);
    expect(storageServerIds).toEqual([
      "worker-0",
      "worker-1",
      "worker-2",
      "worker-3",
      "worker-4",
      "worker-5",
    ]);

    const storageRackIds = new Set(["rack-a", "rack-b", "rack-c"]);
    const hud = computeStorageHudPlacements(layout, storageRackIds, storageServerIds);

    // Rack A pill sits cleanly between worker-0 and cp-2; Rack B/C pills + cluster banners sit strictly below switches
    const w0 = layout.serverById.get("worker-0")!;
    const cp2 = layout.serverById.get("cp-2")!;
    const mgmtB = layout.networkDeviceById.get("mgmt-b")!;
    expect(hud.rackPillYByRack.get("rack-a")!).toBeGreaterThan(w0.topY);
    expect(hud.rackPillYByRack.get("rack-a")!).toBeLessThan(cp2.bottomY);
    expect(hud.copyBannerY + 0.29).toBeLessThan(mgmtB.bottomY);
    expect(hud.nooutBannerY + 0.22).toBeLessThan(mgmtB.bottomY);

    const storageInsets = { left: 0.215, right: 0.225, top: 0.068, bottom: 0.515 };
    for (const aspect of [1920 / 1080, 1600 / 900]) {
      const storageCam = computePresetCameraFraming("storage", layout, snap.nodes, aspect, undefined, {
        storageServerIds,
        storageBannerTopY: hud.topExtentY,
      });
      const roomCam = computePresetCameraFraming("room", layout, snap.nodes, aspect, undefined, {
        storageServerIds,
        storageBannerTopY: hud.topExtentY,
      });

      // Storage preset zooms closer to the 3 storage racks than Whole Room (which includes Rack N + Pending)
      expect(storageCam.position.distanceTo(storageCam.target)).toBeLessThan(
        roomCam.position.distanceTo(roomCam.target),
      );

      // Every storage worker's drive bays AND bottom pod shelf clear the ~51% bottom terminal dock
      for (const sid of storageServerIds) {
        const sp = layout.serverById.get(sid)!;
        const bayPt = projectWorldToScreenFrac(
          new THREE.Vector3(sp.centerX + DRIVE_BAY_REGION.centerX, sp.centerY, sp.frontZ),
          storageCam,
          aspect,
        );
        const shelfBotPt = projectWorldToScreenFrac(
          new THREE.Vector3(sp.centerX, sp.shelfCenterY, sp.shelfCenterZ),
          storageCam,
          aspect,
        );
        expect(bayPt.x).toBeGreaterThan(storageInsets.left - 0.02);
        expect(bayPt.x).toBeLessThan(1 - storageInsets.right + 0.02);
        expect(bayPt.y).toBeGreaterThan(storageInsets.top);
        expect(shelfBotPt.y).toBeLessThan(1 - storageInsets.bottom + 0.015);
      }

      // Copy-count banner top AND cluster NOOUT banner top clear the top HUD bar
      const copyTopPt = projectWorldToScreenFrac(
        new THREE.Vector3(hud.clusterCenterX, hud.copyBannerY + 0.29, 0.85),
        storageCam,
        aspect,
      );
      const nooutTopPt = projectWorldToScreenFrac(
        new THREE.Vector3(hud.clusterCenterX, hud.nooutBannerY + 0.215, 0.85),
        storageCam,
        aspect,
      );
      expect(copyTopPt.y).toBeGreaterThan(storageInsets.top - 0.01);
      expect(nooutTopPt.y).toBeGreaterThan(storageInsets.top - 0.01);
    }
  });

  it("focuses affected storage servers on disk-status / osd-status events during auto-follow", () => {
    const snap = makeStorageSnapshot();
    const tracker = new StorageAnimationTracker();

    // Healthy -> null
    expect(tracker.pickStorageAutoFollowNodeId(snap, null)).toBeNull();

    // Disk dies on worker-3 while all nodes remain lifecycle "ready"
    snap.storage!.disks.find((d) => d.id === "worker-3-bay-1")!.health = "failed";
    snap.storage!.osds.find((o) => o.id === 7)!.up = false;
    snap.storage!.osds.find((o) => o.id === 7)!.status = "down";
    tracker.handleEvents(
      [
        { type: "disk-status", at: 60, diskId: "worker-3-bay-1", health: "failed" },
        { type: "osd-status", at: 60, osdId: 7, up: false, in: true },
      ],
      snap,
    );
    expect(tracker.pickStorageAutoFollowNodeId(snap, null)).toBe("worker-3");
    expect(tracker.getDiskFlashStrength("worker-3-bay-1")).toBeGreaterThan(0.5);

    // Returns null once repaired & healthy
    snap.storage!.disks.find((d) => d.id === "worker-3-bay-1")!.health = "ok";
    snap.storage!.osds.find((o) => o.id === 7)!.up = true;
    snap.storage!.osds.find((o) => o.id === 7)!.status = "up";
    expect(tracker.pickStorageAutoFollowNodeId(snap, "worker-3")).toBeNull();
  });

  it("produces zero storage visuals or pod changes when snapshot.storage and datacenter.disks are absent (Lessons 1–7)", () => {
    const snap = makeStorageSnapshot();
    snap.datacenter.disks = undefined;
    snap.storage = undefined;

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });

    expect(hasStorageData(snap)).toBe(false);
    expect(getStorageServerIds(snap)).toEqual([]);
    expect(computeServerDiskBays(snap, layout)).toEqual([]);
    expect(resolveRecoveryFlowPaths(snap, layout)).toEqual([]);
    expect(computeStorageCopyHealth(snap)).toBeNull();
    expect(computeRackStorageSummaries(snap, layout)).toEqual([]);
    const noout = resolveNooutFlags(snap, layout);
    expect(noout.clusterNoout).toBe(false);
    expect(noout.rackNooutIds.size).toBe(0);

    const placements = computeAllPodPlacements(snap, layout);
    const anim = new SceneAnimationState();
    anim.syncSnapshot(snap, layout, placements.targets, null, placements.scales);
    const frame = anim.step(0.016, snap, placements.targets, placements.scales);
    expect(frame.pods.every((p) => p.storageBlocked === false)).toBe(true);
  });
});
