import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  STATUS_COLORS,
  type ClusterSnapshot,
  type NetworkDeviceLayout,
  type NetworkLinkLayout,
  type NodeState,
  type PodState,
  type RackLayout,
  type ServerLayout,
} from "../core/contracts";
import { SceneAnimationState } from "./animation";
import {
  CAMERA_FOV_DEG,
  computeAllPodPlacements,
  computeDatacenterLayout,
  computePresetCameraFraming,
  isNodeActiveFocus,
  isNodeUpdatingOrFaulted,
} from "./layout";
import {
  NETWORK_COLORS,
  NetworkAnimationTracker,
  buildCableSegments,
  classifyNodeTimerTone,
  computeResolvedNetworkLinks,
  evaluatePolyline,
  extractZoneModeBanner,
  formatNodeTaintsSummary,
  resolveNetworkDevices,
} from "./network";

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

function makeNetworkSnapshot(): ClusterSnapshot {
  const racks: RackLayout[] = [
    { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
    { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
    { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
    { id: "rack-net", label: "Rack N", floorIndex: 3, heightU: 42, kind: "network" },
  ];
  const servers: ServerLayout[] = [
    { id: "cp-0", rackId: "rack-a", slotU: 28, formFactor: "1U", model: "1U Gen11-class" },
    { id: "worker-0", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U Gen11-class" },
    { id: "worker-1", rackId: "rack-b", slotU: 22, formFactor: "2U", model: "2U Gen11-class" },
    { id: "worker-3", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U Gen11-class" },
  ];
  const networkDevices: NetworkDeviceLayout[] = [
    { id: "leaf-a1", name: "leaf-a1", kind: "leaf-switch", rackId: "rack-a", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "leaf-a2", name: "leaf-a2", kind: "leaf-switch", rackId: "rack-a", slotU: 41, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "mgmt-a", name: "mgmt-a", kind: "mgmt-switch", rackId: "rack-a", slotU: 40, heightU: 1, model: "1U 48-port 1G management switch", portCount: 48 },
    { id: "leaf-b1", name: "leaf-b1", kind: "leaf-switch", rackId: "rack-b", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "leaf-b2", name: "leaf-b2", kind: "leaf-switch", rackId: "rack-b", slotU: 41, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "mgmt-b", name: "mgmt-b", kind: "mgmt-switch", rackId: "rack-b", slotU: 40, heightU: 1, model: "1U 48-port 1G management switch", portCount: 48 },
    { id: "leaf-c1", name: "leaf-c1", kind: "leaf-switch", rackId: "rack-c", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "leaf-c2", name: "leaf-c2", kind: "leaf-switch", rackId: "rack-c", slotU: 41, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
    { id: "mgmt-c", name: "mgmt-c", kind: "mgmt-switch", rackId: "rack-c", slotU: 40, heightU: 1, model: "1U 48-port 1G management switch", portCount: 48 },
    { id: "spine-1", name: "spine-1", kind: "spine-switch", rackId: "rack-net", slotU: 42, heightU: 1, model: "1U 32-port 100G spine switch", portCount: 32 },
    { id: "spine-2", name: "spine-2", kind: "spine-switch", rackId: "rack-net", slotU: 41, heightU: 1, model: "1U 32-port 100G spine switch", portCount: 32 },
    { id: "router-1", name: "router-1", kind: "router", rackId: "rack-net", slotU: 38, heightU: 2, model: "2U edge router", portCount: 16 },
    { id: "router-2", name: "router-2", kind: "router", rackId: "rack-net", slotU: 35, heightU: 2, model: "2U edge router", portCount: 16 },
  ];
  const networkLinks: NetworkLinkLayout[] = [
    { id: "cp-0-ens1f0--leaf-a1", a: { kind: "server", id: "cp-0", port: "ens1f0" }, b: { kind: "device", id: "leaf-a1", port: "1" }, role: "data", bond: "bond0" },
    { id: "cp-0-ens1f1--leaf-a2", a: { kind: "server", id: "cp-0", port: "ens1f1" }, b: { kind: "device", id: "leaf-a2", port: "1" }, role: "data", bond: "bond0" },
    { id: "cp-0-bmc--mgmt-a", a: { kind: "server", id: "cp-0", port: "bmc" }, b: { kind: "device", id: "mgmt-a", port: "1" }, role: "mgmt" },
    { id: "worker-0-ens1f0--leaf-b1", a: { kind: "server", id: "worker-0", port: "ens1f0" }, b: { kind: "device", id: "leaf-b1", port: "1" }, role: "data", bond: "bond0" },
    { id: "worker-0-ens1f1--leaf-b2", a: { kind: "server", id: "worker-0", port: "ens1f1" }, b: { kind: "device", id: "leaf-b2", port: "1" }, role: "data", bond: "bond0" },
    { id: "worker-1-ens1f0--leaf-b1", a: { kind: "server", id: "worker-1", port: "ens1f0" }, b: { kind: "device", id: "leaf-b1", port: "2" }, role: "data", bond: "bond0" },
    { id: "worker-1-ens1f1--leaf-b2", a: { kind: "server", id: "worker-1", port: "ens1f1" }, b: { kind: "device", id: "leaf-b2", port: "2" }, role: "data", bond: "bond0" },
    { id: "leaf-b1--spine-1", a: { kind: "device", id: "leaf-b1", port: "49" }, b: { kind: "device", id: "spine-1", port: "3" }, role: "uplink" },
    { id: "leaf-b1--spine-2", a: { kind: "device", id: "leaf-b1", port: "50" }, b: { kind: "device", id: "spine-2", port: "3" }, role: "uplink" },
    { id: "spine-1--router-1", a: { kind: "device", id: "spine-1", port: "31" }, b: { kind: "device", id: "router-1", port: "1" }, role: "uplink" },
    { id: "spine-2--router-2", a: { kind: "device", id: "spine-2", port: "32" }, b: { kind: "device", id: "router-2", port: "2" }, role: "uplink" },
    { id: "router-1--external", a: { kind: "device", id: "router-1", port: "16" }, b: { kind: "external", label: "Upstream network" }, role: "wan" },
    { id: "router-2--external", a: { kind: "device", id: "router-2", port: "16" }, b: { kind: "external", label: "Upstream network" }, role: "wan" },
  ];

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
    phases: [{ id: "window", label: "Change window" }],
    currentPhaseId: "window",
    overallProgress: 0,
    finished: false,
    stalled: false,
    datacenter: {
      racks,
      servers,
      networkDevices,
      networkLinks,
    },
    nodes: [
      makeNode({ id: "cp-0", role: "control-plane", schedulable: false }),
      makeNode({ id: "worker-0", role: "worker" }),
      makeNode({ id: "worker-1", role: "worker" }),
      makeNode({ id: "worker-3", role: "worker" }),
    ],
    workloads: [
      { id: "web", name: "web-frontend", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 0, availableReplicas: 2, controller: "Deployment" },
    ],
    pods: [
      { id: "web-1", workloadId: "web", nodeId: "worker-0", phase: "running" },
      { id: "web-2", workloadId: "web", nodeId: "worker-1", phase: "running" },
    ],
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Network test", body: "Testing rack network gear" },
  };
}

describe("scene/network layout & camera preset", () => {
  it("places Rack N at the right end of compute racks with Pending to its right and no blanking overlap", () => {
    const snap = makeNetworkSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });

    expect(layout.racks.map((r) => r.rack.id)).toEqual([
      "rack-a",
      "rack-b",
      "rack-c",
      "rack-net",
    ]);
    const netRack = layout.rackById.get("rack-net")!;
    const rackC = layout.rackById.get("rack-c")!;
    expect(netRack.centerX).toBeGreaterThan(rackC.centerX);
    expect(layout.pendingOrigin.x).toBeGreaterThan(netRack.centerX);
    expect(layout.networkDevices).toHaveLength(13);

    // Routers (2U) are ~2x taller than 1U switches
    const leafB1 = layout.networkDeviceById.get("leaf-b1")!;
    const router1 = layout.networkDeviceById.get("router-1")!;
    expect(router1.chassisHeight).toBeGreaterThan(leafB1.chassisHeight * 1.8);

    // No blanking panel overlaps any network device U slot
    for (const nd of layout.networkDevices) {
      const start = nd.visualSlotU;
      const end = start + nd.device.heightU - 1;
      for (const bp of layout.blankingPanels) {
        if (bp.rackId !== nd.rackId) continue;
        const bpEnd = bp.startU + bp.spanU - 1;
        const overlaps = bp.startU <= end && bpEnd >= start;
        expect(overlaps).toBe(false);
      }
    }
  });

  it("compacts VM-trimmed racks cleanly so network devices sit above ESXi hosts without overlap", () => {
    const snap = makeNetworkSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      hasVms: true,
      networkDevices: snap.datacenter.networkDevices,
    });

    const topHost = layout.serverById.get("worker-0")!;
    const mgmtB = layout.networkDeviceById.get("mgmt-b")!;
    const leafB1 = layout.networkDeviceById.get("leaf-b1")!;
    const spine1 = layout.networkDeviceById.get("spine-1")!;
    expect(mgmtB.bottomY).toBeGreaterThan(topHost.topY);
    expect(leafB1.centerY).toBeCloseTo(spine1.centerY, 4);
  });

  it("frames all rack-top switches, Rack N, and Upstream network cleanly in the 'network' camera preset", () => {
    const snap = makeNetworkSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const framing = computePresetCameraFraming("network", layout, snap.nodes, 16 / 9);
    const { upstream } = computeResolvedNetworkLinks(snap, layout);

    for (const id of ["leaf-a1", "leaf-b1", "spine-1", "router-2"]) {
      const nd = layout.networkDeviceById.get(id)!;
      const pt = projectWorldToScreenFrac(
        new THREE.Vector3(nd.centerX, nd.centerY, nd.frontZ),
        framing,
        16 / 9,
      );
      expect(pt.x).toBeGreaterThan(0.15);
      expect(pt.x).toBeLessThan(0.85);
      expect(pt.y).toBeGreaterThan(0.05);
      expect(pt.y).toBeLessThan(0.76);
    }

    expect(upstream).not.toBeNull();
    const upPt = projectWorldToScreenFrac(upstream!.position, framing, 16 / 9);
    expect(upPt.x).toBeGreaterThan(0.5);
    expect(upPt.x).toBeLessThan(0.92);
  });
});

describe("scene/network cables, device LEDs, and Goal 2 visuals", () => {
  it("defaults all devices/links to up when snapshot.network is absent (lessons 1-6) with distinct leaf-1 vs leaf-2 cues", () => {
    const snap = makeNetworkSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });

    const devices = resolveNetworkDevices(snap, layout);
    const leafB1 = devices.find((d) => d.placement.device.id === "leaf-b1")!;
    expect(leafB1.status).toBe("up");
    expect(leafB1.upPorts).toBeGreaterThanOrEqual(4); // worker-0, worker-1, spine-1, spine-2

    const { links, upstream } = computeResolvedNetworkLinks(snap, layout);
    expect(upstream?.label).toBe("Upstream network");

    const l1 = links.find((l) => l.layout.id === "worker-0-ens1f0--leaf-b1")!;
    const l2 = links.find((l) => l.layout.id === "worker-0-ens1f1--leaf-b2")!;
    expect(l1.status).toBe("up");
    expect(l1.active).toBe(true);
    expect(l1.pattern).toBe("solid");
    expect(l1.colorHex).toBe(NETWORK_COLORS.leaf1Cable);
    expect(l1.showBeads).toBe(true);

    // Standby member on leaf-2 is dimmer, dashed, different color, opposite rack side
    expect(l2.status).toBe("up");
    expect(l2.active).toBe(false);
    expect(l2.pattern).toBe("dashed");
    expect(l2.opacity).toBeLessThan(l1.opacity);
    expect(l2.colorHex).toBe(NETWORK_COLORS.leaf2Cable);
    expect(l2.points[1]!.x).toBeGreaterThan(l1.points[1]!.x);

    // Overhead leaf <-> spine arc clears rack tops
    const uplink = links.find((l) => l.layout.id === "leaf-b1--spine-1")!;
    const mid = evaluatePolyline(uplink.points, uplink.cumulativeLengths, uplink.totalLength, 0.5);
    expect(mid.y).toBeGreaterThan(layout.rackById.get("rack-b")!.totalHeight);

    // Dashed cable produces multiple discrete dash segments
    expect(buildCableSegments(l2).length).toBeGreaterThan(3);
  });

  it("renders down links red/dashed with server X marker, flapping links amber, and switch reload/recovery LEDs", () => {
    const snap = makeNetworkSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    snap.network = {
      devices: snap.datacenter.networkDevices!.map((d) => ({
        id: d.id,
        status:
          d.id === "leaf-b1"
            ? "rebooting"
            : d.id === "leaf-a1"
              ? "upgrading"
              : d.id === "leaf-c1"
                ? "down"
                : "up",
        firmware: "10.4.2",
        progress: d.id === "leaf-a1" ? 0.55 : 0,
        activity: d.id === "leaf-a1" ? "installing new image" : d.id === "leaf-b1" ? "reloading" : undefined,
      })),
      links: snap.datacenter.networkLinks!.map((l) => ({
        id: l.id,
        status: l.id === "worker-0-ens1f0--leaf-b1" ? "down" : "up",
        flapping: l.id === "worker-1-ens1f0--leaf-b1",
        active: l.id === "worker-0-ens1f1--leaf-b2" ? true : l.id === "worker-0-ens1f0--leaf-b1" ? false : true,
      })),
      bonds: [
        {
          serverId: "worker-0",
          name: "bond0",
          mode: "fault-tolerance (active-backup)",
          memberLinkIds: ["worker-0-ens1f0--leaf-b1", "worker-0-ens1f1--leaf-b2"],
          activeLinkId: "worker-0-ens1f1--leaf-b2",
          status: "degraded",
        },
      ],
    };

    const { links } = computeResolvedNetworkLinks(snap, layout);
    const downLink = links.find((l) => l.layout.id === "worker-0-ens1f0--leaf-b1")!;
    const failoverActive = links.find((l) => l.layout.id === "worker-0-ens1f1--leaf-b2")!;
    const flappingLink = links.find((l) => l.layout.id === "worker-1-ens1f0--leaf-b1")!;

    expect(downLink.colorHex).toBe(STATUS_COLORS.failed);
    expect(downLink.pattern).toBe("dashed");
    expect(downLink.showBeads).toBe(false);
    // Down marker sits at worker-0 server Y
    expect(Math.abs(downLink.downMarkerPos.y - layout.serverById.get("worker-0")!.centerY)).toBeLessThan(0.1);

    // Leaf-2 active cable uses ticked pattern (distinct from leaf-1 solid) and carries traffic beads
    expect(failoverActive.active).toBe(true);
    expect(failoverActive.pattern).toBe("ticked");
    expect(failoverActive.showBeads).toBe(true);

    // Flapping link is amber & dashed
    expect(flappingLink.colorHex).toBe(NETWORK_COLORS.flappingCable);
    expect(flappingLink.pattern).toBe("dashed");

    // Rebooting & down switches have all port LEDs off; upgrading switch keeps ports up
    const devs = resolveNetworkDevices(snap, layout);
    const leafB1 = devs.find((d) => d.placement.device.id === "leaf-b1")!;
    const leafC1 = devs.find((d) => d.placement.device.id === "leaf-c1")!;
    const leafA1 = devs.find((d) => d.placement.device.id === "leaf-a1")!;
    expect(leafB1.portStates.every((s) => s === "off")).toBe(true);
    expect(leafC1.portStates.every((s) => s === "off")).toBe(true);
    expect(leafA1.upPorts).toBeGreaterThan(0);

    // Port-by-port recovery sweep when leaf-b1 returns from rebooting -> up
    const tracker = new NetworkAnimationTracker();
    tracker.syncSnapshot(snap, layout);
    snap.network.devices.find((d) => d.id === "leaf-b1")!.status = "up";
    snap.network.links.find((l) => l.id === "worker-0-ens1f0--leaf-b1")!.status = "up";
    snap.network.links.find((l) => l.id === "worker-1-ens1f0--leaf-b1")!.flapping = false;
    tracker.syncSnapshot(snap, layout);
    tracker.step(0.1);
    const earlyDevs = resolveNetworkDevices(snap, layout, tracker.getDeviceRecoveryMap());
    const earlyB1 = earlyDevs.find((d) => d.placement.device.id === "leaf-b1")!;
    expect(earlyB1.recoveryFraction).toBeLessThan(0.5);
    expect(earlyB1.upPorts).toBeLessThan(earlyB1.connectedPorts);

    for (let i = 0; i < 25; i++) {
      tracker.step(0.1);
    }
    const doneDevs = resolveNetworkDevices(snap, layout, tracker.getDeviceRecoveryMap());
    const doneB1 = doneDevs.find((d) => d.placement.device.id === "leaf-b1")!;
    expect(doneB1.upPorts).toBe(doneB1.connectedPorts);
  });

  it("animates VIP flag jumps on vip-moved and greys out flags when holder is cut off or missing", () => {
    const snap = makeNetworkSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    snap.network = {
      devices: [],
      links: [],
      vips: [
        { id: "api-vip", name: "API VIP", holderNodeId: "cp-0" },
        { id: "ingress-vip", name: "Ingress VIP", holderNodeId: "worker-1" },
      ],
    };

    const tracker = new NetworkAnimationTracker();
    tracker.syncSnapshot(snap, layout);

    // Move Ingress VIP from worker-1 -> worker-3
    snap.network.vips![1]!.holderNodeId = "worker-3";
    tracker.handleEvents(
      [{ type: "vip-moved", at: 10, vipId: "ingress-vip", fromNodeId: "worker-1", toNodeId: "worker-3" }],
      layout,
    );
    tracker.syncSnapshot(snap, layout);
    for (let i = 0; i < 5; i++) {
      tracker.step(0.1);
    }

    const midFlags = tracker.resolveVipFlags(snap, layout);
    const ingressMid = midFlags.find((f) => f.vip.id === "ingress-vip")!;
    expect(ingressMid.jumping).toBe(true);
    expect(ingressMid.offline).toBe(false);
    expect(ingressMid.position.y).toBeGreaterThan(layout.serverById.get("worker-3")!.topY + 0.15);

    // Complete jump and then drop API VIP holder (no eligible node)
    for (let i = 0; i < 12; i++) {
      tracker.step(0.1);
    }
    snap.network.vips![0]!.holderNodeId = undefined;
    tracker.syncSnapshot(snap, layout);

    const offlineFlags = tracker.resolveVipFlags(snap, layout);
    const apiOffline = offlineFlags.find((f) => f.vip.id === "api-vip")!;
    expect(apiOffline.offline).toBe(true);
    expect(apiOffline.accentHex).toBe(NETWORK_COLORS.vipOffline);
    expect(apiOffline.anchorNodeId).toBe("cp-0");
  });

  it("formats taints, classifies timer strips, detects zone-mode banner, and suppresses shell focus on unreachable nodes", () => {
    expect(
      formatNodeTaintsSummary([
        "node.kubernetes.io/unreachable:NoSchedule",
        "node.kubernetes.io/unreachable:NoExecute",
      ]),
    ).toBe("unreachable (NoSchedule, NoExecute)");

    expect(classifyNodeTimerTone("NotReady in 40 s")).toBe("grace");
    expect(classifyNodeTimerTone("pods deleted in 4:52")).toBe("delete");
    expect(classifyNodeTimerTone("KubeNodeNotReady in 15:00")).toBe("alert");
    expect(classifyNodeTimerTone("evictions paused · KubeNodeNotReady in 14:10")).toBe("paused");

    const snap = makeNetworkSnapshot();
    expect(extractZoneModeBanner(snap)).toBeNull();
    snap.components = [
      {
        id: "kube-controller-manager",
        name: "kube-controller-manager",
        version: "4.22.24",
        available: true,
        progressing: false,
        degraded: false,
        message: "Zone mode: PartialDisruption — evictions paused",
      },
    ];
    const banner = extractZoneModeBanner(snap);
    expect(banner).not.toBeNull();
    expect(banner?.title).toBe("EVICTIONS PAUSED");
    expect(banner?.severity).toBe("partial");

    const cutOffNode = makeNode({
      id: "worker-1",
      unreachable: true,
      lifecycle: "not-ready",
      activity: "NotReady in 28 s",
    });
    expect(isNodeActiveFocus(cutOffNode)).toBe(false);
    expect(isNodeUpdatingOrFaulted(cutOffNode)).toBe(true);
  });

  it("flags unreachable & terminating pods and arcs replacement pods from a cut-off node", () => {
    const snap = makeNetworkSnapshot();
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      networkDevices: snap.datacenter.networkDevices,
    });
    const anim = new SceneAnimationState();
    let placements = computeAllPodPlacements(snap, layout);
    anim.syncSnapshot(snap, layout, placements.targets, null, placements.scales);
    anim.step(0.016, snap, placements.targets, placements.scales);

    // Cut off worker-0: web-1 becomes unreachable, then terminating while replacement web-3 starts on worker-3
    snap.simSeconds = 340;
    const terminatingPod: PodState = {
      id: "web-1",
      workloadId: "web",
      nodeId: "worker-0",
      phase: "terminating",
      unreachable: true,
    };
    const unreachableRunning: PodState = {
      id: "web-2",
      workloadId: "web",
      nodeId: "worker-1",
      phase: "running",
      unreachable: true,
    };
    const replacementPod: PodState = {
      id: "web-3",
      workloadId: "web",
      nodeId: "worker-3",
      phase: "running",
    };
    snap.pods = [terminatingPod, unreachableRunning, replacementPod];
    placements = computeAllPodPlacements(snap, layout);
    anim.syncSnapshot(snap, layout, placements.targets, null, placements.scales);
    const frame = anim.step(0.2, snap, placements.targets, placements.scales);

    const renderedTerm = frame.pods.find((p) => p.podId === "web-1")!;
    const renderedUnreach = frame.pods.find((p) => p.podId === "web-2")!;
    const renderedReplacement = frame.pods.find((p) => p.podId === "web-3")!;

    expect(renderedTerm.terminating).toBe(true);
    expect(renderedTerm.unreachable).toBe(true);
    expect(renderedUnreach.unreachable).toBe(true);
    expect(renderedUnreach.terminating).toBe(false);
    expect(renderedReplacement.inFlight).toBe(true);
    expect(frame.flightArcs.some((a) => a.podId === "web-3")).toBe(true);
  });
});
