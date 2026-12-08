import { describe, expect, it } from "vitest";
import type {
  ClusterSnapshot,
  ClusterSpec,
  Id,
  LessonDefinition,
  Mode,
  NetworkDeviceState,
  PlatformModule,
  Simulation,
} from "./contracts";
import {
  ACTIVE_BACKUP_BOND_MODE,
  canServerReachControlPlane,
  canServerReachExternal,
  canServersCommunicate,
  computeLinkStates,
  computeReachability,
  createInitialNetworkState,
  createNetworkRack,
  EDGE_ROUTER_MODEL,
  evaluateBonds,
  evaluateNetwork,
  generateRackNetworkTopology,
  isNetworkDeviceUp,
  LEAF_SWITCH_MODEL,
  MGMT_SWITCH_MODEL,
  NETWORK_RACK_ID,
  NETWORK_RACK_LABEL,
  SPINE_SWITCH_MODEL,
  UPSTREAM_NETWORK_LABEL,
  withRackNetwork,
} from "./network";
import { CERT_ROTATION_LESSON } from "../lessons/cert-rotation";
import { CLOUDFOUNDRY_UPGRADE_LESSON } from "../lessons/cloudfoundry-upgrade";
import { KUBERNETES_UPGRADE_LESSON } from "../lessons/kubernetes-upgrade";
import { OPENSHIFT_DR_LESSON } from "../lessons/openshift-dr";
import {
  OPENSHIFT_LESSON_TIMING_SETTINGS,
  OPENSHIFT_UPGRADE_LESSON,
} from "../lessons/openshift-upgrade";
import { OPENSHIFT_VIRT_LESSON } from "../lessons/openshift-virt";
import { cloudfoundryPlatform } from "../platforms/cloudfoundry";
import { cloudfoundryCertsPlatform } from "../platforms/cloudfoundry/certs";
import { kubernetesPlatform } from "../platforms/kubernetes";
import { openshiftPlatform } from "../platforms/openshift";
import { OpenShiftSimulation } from "../platforms/openshift/simulation";
import { openshiftVirtPlatform } from "../platforms/openshift/virt";
import { openshiftDrPlatform } from "../platforms/openshift-dr";

const LESSONS_1_TO_6: readonly LessonDefinition[] = [
  OPENSHIFT_UPGRADE_LESSON,
  CLOUDFOUNDRY_UPGRADE_LESSON,
  KUBERNETES_UPGRADE_LESSON,
  OPENSHIFT_DR_LESSON,
  CERT_ROTATION_LESSON,
  OPENSHIFT_VIRT_LESSON,
];

const PLATFORMS_BY_ID: Record<Id, PlatformModule> = {
  [openshiftPlatform.id]: openshiftPlatform,
  [openshiftVirtPlatform.id]: openshiftVirtPlatform,
  [cloudfoundryPlatform.id]: cloudfoundryPlatform,
  [cloudfoundryCertsPlatform.id]: cloudfoundryCertsPlatform,
  [kubernetesPlatform.id]: kubernetesPlatform,
  [openshiftDrPlatform.id]: openshiftDrPlatform,
};

function createLessonSim(
  lesson: LessonDefinition,
  scenarioId: Id,
  mode: Mode,
  seed: number,
): Simulation {
  if (lesson.platformId === "openshift") {
    return new OpenShiftSimulation(lesson, scenarioId, mode, seed, {
      timings: {
        postSeconds: OPENSHIFT_LESSON_TIMING_SETTINGS.bareMetalPostSeconds,
      },
    });
  }
  const platform = PLATFORMS_BY_ID[lesson.platformId];
  if (!platform) throw new Error(`Unknown platform ${lesson.platformId}`);
  return platform.createSimulation(lesson, scenarioId, mode, seed);
}

function stripNetworkFromSpec(spec: ClusterSpec): ClusterSpec {
  const { networkDevices: _nd, networkLinks: _nl, ...rest } = spec;
  return {
    ...rest,
    racks: spec.racks.filter((r) => r.kind !== "network" && r.id !== NETWORK_RACK_ID).map((r) => ({ ...r })),
  };
}

function stripNetworkFromSnapshot(snap: ClusterSnapshot): ClusterSnapshot {
  const { networkDevices: _nd, networkLinks: _nl, ...restDc } = snap.datacenter;
  return {
    ...snap,
    datacenter: {
      ...restDc,
      racks: snap.datacenter.racks.filter((r) => r.kind !== "network" && r.id !== NETWORK_RACK_ID),
    },
  };
}

describe("rack network topology generator (docs/rack-network.md)", () => {
  it("generates compute rack switches, network rack spines/routers, and all cables in slot order", () => {
    const spec = OPENSHIFT_UPGRADE_CLUSTER_FOR_TEST();
    const topology = generateRackNetworkTopology(spec.racks, spec.machines);

    // 3 compute racks + rack-net
    expect(topology.racks.map((r) => r.id)).toEqual(["rack-a", "rack-b", "rack-c", "rack-net"]);
    const netRack = topology.racks.find((r) => r.id === NETWORK_RACK_ID)!;
    expect(netRack).toEqual({
      id: "rack-net",
      label: NETWORK_RACK_LABEL,
      floorIndex: 3,
      heightU: 42,
      kind: "network",
    });
    expect("zone" in netRack).toBe(false);

    // 13 devices total: 3 per compute rack (9) + 4 in rack-net
    expect(topology.networkDevices).toHaveLength(13);

    // Compute rack placements
    for (const [rackId, suffix] of [
      ["rack-a", "a"],
      ["rack-b", "b"],
      ["rack-c", "c"],
    ] as const) {
      const leaf1 = topology.networkDevices.find((d) => d.id === `leaf-${suffix}1`);
      const leaf2 = topology.networkDevices.find((d) => d.id === `leaf-${suffix}2`);
      const mgmt = topology.networkDevices.find((d) => d.id === `mgmt-${suffix}`);
      expect(leaf1).toEqual({
        id: `leaf-${suffix}1`,
        name: `leaf-${suffix}1`,
        kind: "leaf-switch",
        rackId,
        slotU: 42,
        heightU: 1,
        model: LEAF_SWITCH_MODEL,
        portCount: 56,
      });
      expect(leaf2).toEqual({
        id: `leaf-${suffix}2`,
        name: `leaf-${suffix}2`,
        kind: "leaf-switch",
        rackId,
        slotU: 41,
        heightU: 1,
        model: LEAF_SWITCH_MODEL,
        portCount: 56,
      });
      expect(mgmt).toEqual({
        id: `mgmt-${suffix}`,
        name: `mgmt-${suffix}`,
        kind: "mgmt-switch",
        rackId,
        slotU: 40,
        heightU: 1,
        model: MGMT_SWITCH_MODEL,
        portCount: 48,
      });
    }

    // Network rack placements
    expect(topology.networkDevices.find((d) => d.id === "spine-1")).toEqual({
      id: "spine-1",
      name: "spine-1",
      kind: "spine-switch",
      rackId: "rack-net",
      slotU: 42,
      heightU: 1,
      model: SPINE_SWITCH_MODEL,
      portCount: 32,
    });
    expect(topology.networkDevices.find((d) => d.id === "spine-2")).toEqual({
      id: "spine-2",
      name: "spine-2",
      kind: "spine-switch",
      rackId: "rack-net",
      slotU: 41,
      heightU: 1,
      model: SPINE_SWITCH_MODEL,
      portCount: 32,
    });
    expect(topology.networkDevices.find((d) => d.id === "router-1")).toEqual({
      id: "router-1",
      name: "router-1",
      kind: "router",
      rackId: "rack-net",
      slotU: 38,
      heightU: 2,
      model: EDGE_ROUTER_MODEL,
      portCount: 16,
    });
    expect(topology.networkDevices.find((d) => d.id === "router-2")).toEqual({
      id: "router-2",
      name: "router-2",
      kind: "router",
      rackId: "rack-net",
      slotU: 35,
      heightU: 2,
      model: EDGE_ROUTER_MODEL,
      portCount: 16,
    });

    // 48 links total: 27 server links + 12 leaf-spine + 3 mgmt-router2 + 4 spine-router + 2 wan
    expect(topology.networkLinks).toHaveLength(48);

    // Server ports numbered from 1 in ascending slotU order (Rack A: cp-2 U20 -> 1, cp-1 U24 -> 2, cp-0 U28 -> 3)
    const leafA1ServerLinks = topology.networkLinks.filter(
      (l) => l.role === "data" && l.b.kind === "device" && l.b.id === "leaf-a1",
    );
    expect(
      leafA1ServerLinks.map((l) => ({
        server: l.a.kind === "server" ? l.a.id : "",
        nic: l.a.kind === "server" ? l.a.port : "",
        port: l.b.kind === "device" ? l.b.port : "",
        bond: l.bond,
      })),
    ).toEqual([
      { server: "cp-2", nic: "ens1f0", port: "1", bond: "bond0" },
      { server: "cp-1", nic: "ens1f0", port: "2", bond: "bond0" },
      { server: "cp-0", nic: "ens1f0", port: "3", bond: "bond0" },
    ]);

    // Rack B leaf-b2: worker-2 (U16)->1, worker-1 (U22)->2, worker-0 (U28)->3
    const leafB2ServerLinks = topology.networkLinks.filter(
      (l) => l.role === "data" && l.b.kind === "device" && l.b.id === "leaf-b2",
    );
    expect(
      leafB2ServerLinks.map((l) => ({
        server: l.a.kind === "server" ? l.a.id : "",
        nic: l.a.kind === "server" ? l.a.port : "",
        port: l.b.kind === "device" ? l.b.port : "",
        bond: l.bond,
      })),
    ).toEqual([
      { server: "worker-2", nic: "ens1f1", port: "1", bond: "bond0" },
      { server: "worker-1", nic: "ens1f1", port: "2", bond: "bond0" },
      { server: "worker-0", nic: "ens1f1", port: "3", bond: "bond0" },
    ]);

    // Every leaf has uplinks on ports 49 (spine-1) and 50 (spine-2)
    for (const leafId of ["leaf-a1", "leaf-a2", "leaf-b1", "leaf-b2", "leaf-c1", "leaf-c2"]) {
      const toS1 = topology.networkLinks.find(
        (l) =>
          l.role === "uplink" &&
          l.a.kind === "device" &&
          l.a.id === leafId &&
          l.b.kind === "device" &&
          l.b.id === "spine-1",
      );
      const toS2 = topology.networkLinks.find(
        (l) =>
          l.role === "uplink" &&
          l.a.kind === "device" &&
          l.a.id === leafId &&
          l.b.kind === "device" &&
          l.b.id === "spine-2",
      );
      expect(toS1?.a.kind === "device" ? toS1.a.port : "").toBe("49");
      expect(toS2?.a.kind === "device" ? toS2.a.port : "").toBe("50");
    }

    // Every mgmt switch uplinks to router-2
    for (const mgmtId of ["mgmt-a", "mgmt-b", "mgmt-c"]) {
      const uplink = topology.networkLinks.find(
        (l) =>
          l.role === "uplink" &&
          l.a.kind === "device" &&
          l.a.id === mgmtId &&
          l.b.kind === "device" &&
          l.b.id === "router-2",
      );
      expect(uplink).toBeDefined();
    }

    // Each spine uplinks to both routers
    for (const spineId of ["spine-1", "spine-2"]) {
      for (const routerId of ["router-1", "router-2"]) {
        const uplink = topology.networkLinks.find(
          (l) =>
            l.role === "uplink" &&
            l.a.kind === "device" &&
            l.a.id === spineId &&
            l.b.kind === "device" &&
            l.b.id === routerId,
        );
        expect(uplink).toBeDefined();
      }
    }

    // Each router has one WAN link to Upstream network
    for (const routerId of ["router-1", "router-2"]) {
      const wan = topology.networkLinks.find(
        (l) => l.role === "wan" && l.a.kind === "device" && l.a.id === routerId,
      );
      expect(wan?.b).toEqual({ kind: "external", label: UPSTREAM_NETWORK_LABEL });
    }

    // Every device port is unique and within 1..device.portCount
    const deviceById = new Map(topology.networkDevices.map((d) => [d.id, d]));
    const usedDevicePorts = new Set<string>();
    for (const link of topology.networkLinks) {
      for (const end of [link.a, link.b]) {
        if (end.kind !== "device") continue;
        const dev = deviceById.get(end.id);
        expect(dev, `unknown device ${end.id}`).toBeDefined();
        const portNum = Number(end.port);
        expect(Number.isInteger(portNum)).toBe(true);
        expect(portNum).toBeGreaterThanOrEqual(1);
        expect(portNum).toBeLessThanOrEqual(dev!.portCount);
        const key = `${end.id}:${end.port}`;
        expect(usedDevicePorts.has(key), `duplicate port ${key}`).toBe(false);
        usedDevicePorts.add(key);
      }
    }
  });

  it("cables physical hypervisor hosts (not VMs) for Cloud Foundry lessons and is idempotent", () => {
    const cfCluster = CLOUDFOUNDRY_UPGRADE_LESSON.cluster;
    expect(cfCluster.hosts).toHaveLength(9);
    expect(cfCluster.machines).toHaveLength(43);

    const serverIdsInLinks = new Set<Id>();
    for (const link of cfCluster.networkLinks ?? []) {
      if (link.a.kind === "server") serverIdsInLinks.add(link.a.id);
      if (link.b.kind === "server") serverIdsInLinks.add(link.b.id);
    }
    expect([...serverIdsInLinks].sort()).toEqual(cfCluster.hosts!.map((h) => h.id).sort());
    // No VM id is cabled
    for (const vm of cfCluster.machines) {
      expect(serverIdsInLinks.has(vm.id)).toBe(false);
    }

    // Re-applying withRackNetwork does not duplicate rack-net or change devices/links
    const reapplied = withRackNetwork(cfCluster);
    expect(reapplied.racks).toEqual(cfCluster.racks);
    expect(reapplied.networkDevices).toEqual(cfCluster.networkDevices);
    expect(reapplied.networkLinks).toEqual(cfCluster.networkLinks);

    // Network rack has no zone even when compute racks have zones z1/z2/z3
    const netRack = cfCluster.racks.find((r) => r.kind === "network")!;
    expect(netRack.id).toBe("rack-net");
    expect(netRack.floorIndex).toBe(3);
    expect(netRack.zone).toBeUndefined();
  });

  it("contains no vendor names, real-looking IPs, or MAC addresses", () => {
    const vendorPattern =
      /\b(cisco|arista|juniper|hpe|aruba|dell|nvidia|mellanox|broadcom|vmware|redhat|red hat|ubiquiti|mikrotik|fortinet|palo alto|nexus|catalyst)\b/i;
    const ipPattern = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
    const macPattern = /\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/i;

    for (const lesson of LESSONS_1_TO_6) {
      const strings: string[] = [];
      for (const r of lesson.cluster.racks) {
        if (r.kind === "network") strings.push(r.id, r.label);
      }
      for (const d of lesson.cluster.networkDevices ?? []) {
        strings.push(d.id, d.name, d.model);
      }
      for (const l of lesson.cluster.networkLinks ?? []) {
        strings.push(l.id);
        if (l.a.kind === "external") strings.push(l.a.label);
        if (l.b.kind === "external") strings.push(l.b.label);
      }
      for (const text of strings) {
        expect(text, `vendor name in "${text}"`).not.toMatch(vendorPattern);
        expect(text, `IP in "${text}"`).not.toMatch(ipPattern);
        expect(text, `MAC in "${text}"`).not.toMatch(macPattern);
      }
    }

    expect(createNetworkRack([])).toEqual({
      id: "rack-net",
      label: "Rack N",
      floorIndex: 0,
      heightU: 42,
      kind: "network",
    });
  });
});

describe("pure network state helpers (links, active-backup bonds, reachability)", () => {
  const cluster = OPENSHIFT_UPGRADE_LESSON.cluster;
  const devices = cluster.networkDevices!;
  const links = cluster.networkLinks!;
  const serverIds = cluster.machines.map((m) => m.id);
  const cpServerIds = cluster.machines.filter((m) => m.role === "control-plane").map((m) => m.id);

  function setDeviceStatuses(
    base: readonly NetworkDeviceState[],
    overrides: Partial<Record<Id, NetworkDeviceState["status"]>>,
  ): NetworkDeviceState[] {
    return base.map((d) => {
      const next = overrides[d.id];
      return next ? { ...d, status: next } : { ...d };
    });
  }

  it("derives link states from device states, handles upgrading vs rebooting/down, and tracks failureCount", () => {
    expect(isNetworkDeviceUp("up")).toBe(true);
    expect(isNetworkDeviceUp("upgrading")).toBe(true);
    expect(isNetworkDeviceUp("rebooting")).toBe(false);
    expect(isNetworkDeviceUp("down")).toBe(false);

    const init = createInitialNetworkState(devices, links, { firmware: "10.4.2" });
    expect(init.devices.every((d) => d.status === "up" && d.firmware === "10.4.2")).toBe(true);
    expect(init.links.every((l) => l.status === "up" && l.failureCount === 0)).toBe(true);
    expect(init.bonds).toHaveLength(9);
    expect(
      init.bonds!.every(
        (b) =>
          b.status === "up" &&
          b.mode === ACTIVE_BACKUP_BOND_MODE &&
          b.activeLinkId?.includes("ens1f0"),
      ),
    ).toBe(true);

    // Upgrading leaf-b1 keeps all links up
    const duringUpgrade = computeLinkStates({
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "leaf-b1": "upgrading" }),
      prevLinkStates: init.links,
    });
    expect(duringUpgrade.transitions).toHaveLength(0);
    expect(duringUpgrade.links.every((l) => l.status === "up")).toBe(true);

    // Rebooting leaf-b1 drops its 3 server links + 2 spine uplinks and increments failureCount to 1
    const duringReload = computeLinkStates({
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "leaf-b1": "rebooting" }),
      prevLinkStates: duringUpgrade.links,
      flappingLinkIds: new Set(["worker-2-ens1f0--leaf-b1"]),
    });
    expect(duringReload.transitions).toHaveLength(5);
    expect(duringReload.transitions.every((t) => t.from === "up" && t.to === "down")).toBe(true);
    const w0Link = duringReload.links.find((l) => l.id === "worker-0-ens1f0--leaf-b1")!;
    expect(w0Link.status).toBe("down");
    expect(w0Link.failureCount).toBe(1);
    expect(
      duringReload.links.find((l) => l.id === "worker-2-ens1f0--leaf-b1")!.flapping,
    ).toBe(true);

    // Staying rebooting does not increment failureCount again
    const stillReloading = computeLinkStates({
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "leaf-b1": "rebooting" }),
      prevLinkStates: duringReload.links,
    });
    expect(stillReloading.transitions).toHaveLength(0);
    expect(
      stillReloading.links.find((l) => l.id === "worker-0-ens1f0--leaf-b1")!.failureCount,
    ).toBe(1);

    // Coming back up preserves failureCount: 1 and emits down -> up transitions
    const recovered = computeLinkStates({
      linkLayouts: links,
      deviceStates: init.devices,
      prevLinkStates: stillReloading.links,
    });
    expect(recovered.transitions).toHaveLength(5);
    expect(recovered.transitions.every((t) => t.from === "down" && t.to === "up")).toBe(true);
    expect(
      recovered.links.find((l) => l.id === "worker-0-ens1f0--leaf-b1")!.failureCount,
    ).toBe(1);
  });

  it("implements active-backup bond failover with no failback, lost-all-active, and active-restored", () => {
    const init = createInitialNetworkState(devices, links);

    // 1. leaf-b1 reloads: Rack B bonds fail over from ens1f0 to ens1f1
    const step1 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "leaf-b1": "rebooting" }),
      prevState: init,
    });
    expect(step1.bondTransitions).toHaveLength(3);
    for (const workerId of ["worker-0", "worker-1", "worker-2"]) {
      const bond = step1.state.bonds!.find((b) => b.serverId === workerId)!;
      expect(bond.status).toBe("degraded");
      expect(bond.activeLinkId).toBe(`${workerId}-ens1f1--leaf-b2`);
      expect(
        step1.state.links.find((l) => l.id === `${workerId}-ens1f0--leaf-b1`)!.active,
      ).toBe(false);
      expect(
        step1.state.links.find((l) => l.id === `${workerId}-ens1f1--leaf-b2`)!.active,
      ).toBe(true);
      const tr = step1.bondTransitions.find((t) => t.serverId === workerId)!;
      expect(tr.kind).toBe("active-changed");
      expect(tr.prevActivePort).toBe("ens1f0");
      expect(tr.nextActivePort).toBe("ens1f1");
    }

    // 2. leaf-b1 returns: NO FAILBACK (bonds remain active on ens1f1, status returns to "up")
    const step2 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: init.devices,
      prevState: step1.state,
    });
    expect(step2.bondTransitions).toHaveLength(0);
    for (const workerId of ["worker-0", "worker-1", "worker-2"]) {
      const bond = step2.state.bonds!.find((b) => b.serverId === workerId)!;
      expect(bond.status).toBe("up");
      expect(bond.activeLinkId).toBe(`${workerId}-ens1f1--leaf-b2`);
    }

    // 3. leaf-b2 reloads next: bonds switch back to ens1f0
    const step3 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "leaf-b2": "rebooting" }),
      prevState: step2.state,
    });
    expect(step3.bondTransitions).toHaveLength(3);
    for (const workerId of ["worker-0", "worker-1", "worker-2"]) {
      const bond = step3.state.bonds!.find((b) => b.serverId === workerId)!;
      expect(bond.status).toBe("degraded");
      expect(bond.activeLinkId).toBe(`${workerId}-ens1f0--leaf-b1`);
      const tr = step3.bondTransitions.find((t) => t.serverId === workerId)!;
      expect(tr.kind).toBe("active-changed");
      expect(tr.prevActivePort).toBe("ens1f1");
      expect(tr.nextActivePort).toBe("ens1f0");
    }

    // 4. Both leaf-b1 and leaf-b2 down -> lost-all-active, bond status "down"
    const step4 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, {
        "leaf-b1": "rebooting",
        "leaf-b2": "rebooting",
      }),
      prevState: step3.state,
    });
    expect(step4.bondTransitions).toHaveLength(3);
    for (const workerId of ["worker-0", "worker-1", "worker-2"]) {
      const bond = step4.state.bonds!.find((b) => b.serverId === workerId)!;
      expect(bond.status).toBe("down");
      expect(bond.activeLinkId).toBeUndefined();
      expect(step4.bondTransitions.find((t) => t.serverId === workerId)!.kind).toBe(
        "lost-all-active",
      );
    }

    // 5. leaf-b2 returns first -> active-restored on ens1f1
    const step5 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "leaf-b1": "rebooting" }),
      prevState: step4.state,
    });
    expect(step5.bondTransitions).toHaveLength(3);
    for (const workerId of ["worker-0", "worker-1", "worker-2"]) {
      const bond = step5.state.bonds!.find((b) => b.serverId === workerId)!;
      expect(bond.status).toBe("degraded");
      expect(bond.activeLinkId).toBe(`${workerId}-ens1f1--leaf-b2`);
      const tr = step5.bondTransitions.find((t) => t.serverId === workerId)!;
      expect(tr.kind).toBe("active-restored");
      expect(tr.nextActivePort).toBe("ens1f1");
    }

    // Direct evaluateBonds call without prevBonds picks first up member
    const direct = evaluateBonds({
      linkLayouts: links,
      linkStates: step5.state.links,
    });
    expect(direct.bonds.find((b) => b.serverId === "worker-0")!.activeLinkId).toBe(
      "worker-0-ens1f1--leaf-b2",
    );
  });

  it("computes control-plane and external reachability across all Lesson 7 failure modes", () => {
    const init = createInitialNetworkState(devices, links);

    // Healthy: all 9 nodes reach CP and external, single component
    const healthy = computeReachability({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      deviceStates: init.devices,
      linkLayouts: links,
      linkStates: init.links,
      bonds: init.bonds,
    });
    expect(healthy.controlPlaneQuorum).toBe(true);
    expect(healthy.connectedComponents).toHaveLength(1);
    for (const id of serverIds) {
      expect(canServerReachControlPlane(healthy, id)).toBe(true);
      expect(canServerReachExternal(healthy, id)).toBe(true);
    }

    // Scenario 2: worker-4 ens1f1 dead + leaf-c1 rebooting -> worker-4 isolated
    // (its BMC -> mgmt-c -> router-2 link is STILL up, and must NOT grant data-plane reachability!)
    const scen2 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "leaf-c1": "rebooting" }),
      prevState: init,
      downLinkIds: new Set(["worker-4-ens1f1--leaf-c2"]),
    });
    expect(
      scen2.state.links.find((l) => l.id === "worker-4-bmc--mgmt-c")!.status,
    ).toBe("up");
    expect(scen2.reachability.byServerId["worker-4"]!.hasLocalLink).toBe(false);
    expect(canServerReachControlPlane(scen2.reachability, "worker-4")).toBe(false);
    expect(canServerReachExternal(scen2.reachability, "worker-4")).toBe(false);
    for (const id of serverIds.filter((s) => s !== "worker-4")) {
      expect(canServerReachControlPlane(scen2.reachability, id)).toBe(true);
      expect(canServerReachExternal(scen2.reachability, id)).toBe(true);
    }

    // Scenario 3: both Rack B leaves down -> worker-0..2 isolated, Rack A & C connected
    const scen3 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, {
        "leaf-b1": "rebooting",
        "leaf-b2": "rebooting",
      }),
      prevState: init,
    });
    expect(scen3.reachability.controlPlaneQuorum).toBe(true);
    for (const id of ["worker-0", "worker-1", "worker-2"]) {
      expect(canServerReachControlPlane(scen3.reachability, id)).toBe(false);
      expect(canServerReachExternal(scen3.reachability, id)).toBe(false);
    }
    for (const id of ["cp-0", "cp-1", "cp-2", "worker-3", "worker-4", "worker-5"]) {
      expect(canServerReachControlPlane(scen3.reachability, id)).toBe(true);
      expect(canServerReachExternal(scen3.reachability, id)).toBe(true);
    }

    // Scenario 4: both spines down -> Rack A still has CP quorum; workers lose CP; ALL lose external
    const scen4 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, {
        "spine-1": "rebooting",
        "spine-2": "rebooting",
      }),
      prevState: init,
    });
    expect(scen4.reachability.controlPlaneQuorum).toBe(true);
    expect(canServersCommunicate(scen4.reachability, "cp-0", "cp-1")).toBe(true);
    expect(canServersCommunicate(scen4.reachability, "cp-0", "worker-0")).toBe(false);
    for (const id of ["cp-0", "cp-1", "cp-2"]) {
      expect(canServerReachControlPlane(scen4.reachability, id)).toBe(true);
      expect(canServerReachExternal(scen4.reachability, id)).toBe(false);
    }
    for (const id of ["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5"]) {
      expect(canServerReachControlPlane(scen4.reachability, id)).toBe(false);
      expect(canServerReachExternal(scen4.reachability, id)).toBe(false);
    }

    // Scenario 5: control-plane rack dark (leaf-a1 + leaf-a2 down) -> no CP quorum; workers still reach external
    const scen5 = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, {
        "leaf-a1": "down",
        "leaf-a2": "rebooting",
      }),
      prevState: init,
    });
    expect(scen5.reachability.controlPlaneQuorum).toBe(false);
    expect(scen5.reachability.quorumControlPlaneIds.size).toBe(0);
    expect(canServersCommunicate(scen5.reachability, "cp-0", "cp-1")).toBe(false);
    for (const id of ["cp-0", "cp-1", "cp-2"]) {
      expect(canServerReachControlPlane(scen5.reachability, id)).toBe(false);
      expect(canServerReachExternal(scen5.reachability, id)).toBe(false);
    }
    for (const id of ["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5"]) {
      expect(canServerReachControlPlane(scen5.reachability, id)).toBe(false);
      expect(canServerReachExternal(scen5.reachability, id)).toBe(true);
    }

    // Router failover: router-1 down -> still external via router-2; both routers down -> no external, CP OK
    const oneRouterDown = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "router-1": "down" }),
      prevState: init,
    });
    expect(canServerReachExternal(oneRouterDown.reachability, "worker-0")).toBe(true);

    const bothRoutersDown = evaluateNetwork({
      serverIds,
      controlPlaneServerIds: cpServerIds,
      devices,
      linkLayouts: links,
      deviceStates: setDeviceStatuses(init.devices, { "router-1": "down", "router-2": "down" }),
      prevState: init,
    });
    expect(canServerReachControlPlane(bothRoutersDown.reachability, "worker-0")).toBe(true);
    expect(canServerReachExternal(bothRoutersDown.reachability, "worker-0")).toBe(false);
  });
});

describe("Lessons 1–6 rack network integration and step-by-step snapshot invariance", () => {
  it("populates rack-net, 13 networkDevices, and 48 networkLinks in every lesson 1–6 snapshot", () => {
    for (const lesson of LESSONS_1_TO_6) {
      const scenario = lesson.scenarios[0]!;
      const sim = createLessonSim(lesson, scenario.id, "walkthrough", 1);
      const snap = sim.snapshot();

      expect(snap.network).toBeUndefined();
      expect(snap.datacenter.racks.map((r) => r.id)).toEqual([
        "rack-a",
        "rack-b",
        "rack-c",
        "rack-net",
      ]);
      const netRack = snap.datacenter.racks.find((r) => r.id === "rack-net")!;
      expect(netRack.kind).toBe("network");
      expect(netRack.label).toBe("Rack N");
      expect(netRack.floorIndex).toBe(3);
      expect(netRack.zone).toBeUndefined();

      expect(snap.datacenter.networkDevices).toHaveLength(13);
      expect(snap.datacenter.networkLinks).toHaveLength(48);
    }
  });

  for (const lesson of LESSONS_1_TO_6) {
    it(
      `keeps every step of every scenario in both modes identical apart from snapshot.datacenter (${lesson.id})`,
      () => {
        const lessonWithoutNet: LessonDefinition = {
          ...lesson,
          cluster: stripNetworkFromSpec(lesson.cluster),
        };

        for (const scenario of lesson.scenarios) {
          for (const mode of ["walkthrough", "challenge"] as const) {
            const simWith = createLessonSim(lesson, scenario.id, mode, 42);
            const simWithout = createLessonSim(lessonWithoutNet, scenario.id, mode, 42);

            // Step 0 (initial snapshot)
            expect(stripNetworkFromSnapshot(simWith.snapshot())).toEqual(simWithout.snapshot());

            // Step through the entire scenario
            const maxSteps = 400;
            for (let step = 0; step < maxSteps; step++) {
              const snapBefore = simWith.snapshot();
              if (snapBefore.finished) break;

              let eventsWith;
              let eventsWithout;
              if (snapBefore.pendingDecision) {
                const optionId = snapBefore.pendingDecision.options[0]!.id;
                const action = {
                  type: "choose" as const,
                  decisionId: snapBefore.pendingDecision.id,
                  optionId,
                };
                eventsWith = simWith.act(action);
                eventsWithout = simWithout.act(action);
              } else {
                eventsWith = simWith.nextStep();
                eventsWithout = simWithout.nextStep();
              }

              expect(eventsWith).toEqual(eventsWithout);
              const snapWith = simWith.snapshot();
              const snapWithout = simWithout.snapshot();
              expect(stripNetworkFromSnapshot(snapWith)).toEqual(snapWithout);

              if (snapWith.finished) break;
            }

            expect(simWith.score()).toEqual(simWithout.score());
          }
        }
      },
      30_000,
    );
  }
});

function OPENSHIFT_UPGRADE_CLUSTER_FOR_TEST(): ClusterSpec {
  return stripNetworkFromSpec(OPENSHIFT_UPGRADE_LESSON.cluster);
}
