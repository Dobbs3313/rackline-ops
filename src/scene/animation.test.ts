import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, NodeState } from "../core/contracts";
import { SceneAnimationState } from "./animation";
import { computeAllPodTargets, computeDatacenterLayout, computeVmPlacements } from "./layout";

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

function makeSnapshot(simSeconds = 0): ClusterSnapshot {
  return {
    simSeconds,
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
        { id: "rack-b", label: "Rack B", floorIndex: 0, heightU: 42 },
        { id: "rack-c", label: "Rack C", floorIndex: 1, heightU: 42 },
      ],
      servers: [
        { id: "worker-0", rackId: "rack-b", slotU: 20, formFactor: "2U", model: "2U Gen11-class" },
        { id: "worker-1", rackId: "rack-c", slotU: 20, formFactor: "2U", model: "2U Gen11-class" },
      ],
    },
    nodes: [
      makeNode({ id: "worker-0" }),
      makeNode({ id: "worker-1" }),
    ],
    workloads: [
      {
        id: "web",
        name: "web",
        kind: "app",
        replicas: 2,
        cpuPerReplica: 2,
        colorIndex: 1,
        availableReplicas: 2,
      },
      {
        id: "db",
        name: "db",
        kind: "app",
        replicas: 1,
        cpuPerReplica: 4,
        colorIndex: 5,
        availableReplicas: 1,
      },
    ],
    pods: [
      { id: "p-web", workloadId: "web", nodeId: "worker-0", phase: "running" },
      { id: "p-db", workloadId: "db", nodeId: "worker-0", phase: "running" },
    ],
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Test", body: "Test" },
  };
}

describe("scene/animation", () => {
  it("flies an evicted and rescheduled pod in an arc across racks", () => {
    const anim = new SceneAnimationState();
    const snap0 = makeSnapshot(0);
    const layout = computeDatacenterLayout(snap0.datacenter.racks, snap0.datacenter.servers);
    const targets0 = computeAllPodTargets(snap0, layout);

    anim.syncSnapshot(snap0, layout, targets0);
    anim.step(0.016, snap0, targets0);

    const startX = layout.serverById.get("worker-0")!.centerX;
    const endX = layout.serverById.get("worker-1")!.centerX;

    // Evict p-web from worker-0 and schedule onto worker-1
    const snap1 = makeSnapshot(10);
    snap1.pods = [
      { id: "p-web", workloadId: "web", nodeId: "worker-1", phase: "running" },
      { id: "p-db", workloadId: "db", nodeId: "worker-0", phase: "running" },
    ];
    const targets1 = computeAllPodTargets(snap1, layout);

    anim.handleEvents(
      [
        { type: "pod-evicted", at: 10, podId: "p-web", fromNodeId: "worker-0" },
        { type: "pod-scheduled", at: 10, podId: "p-web", toNodeId: "worker-1" },
      ],
      snap1,
      layout,
    );
    anim.syncSnapshot(snap1, layout, targets1);

    // Advance halfway through flight (~0.47s at 1x)
    for (let i = 0; i < 6; i++) {
      anim.step(0.08, snap1, targets1);
    }
    const mid = anim.step(0.016, snap1, targets1);
    const flyingPod = mid.pods.find((p) => p.podId === "p-web")!;

    expect(flyingPod.inFlight).toBe(true);
    expect(flyingPod.position.x).toBeGreaterThan(startX - 1.2);
    expect(flyingPod.position.x).toBeLessThan(endX + 0.5);
    expect(mid.flightArcs.length).toBe(1);

    // Finish flight
    for (let i = 0; i < 12; i++) {
      anim.step(0.08, snap1, targets1);
    }
    const done = anim.step(0.016, snap1, targets1);
    const landedPod = done.pods.find((p) => p.podId === "p-web")!;
    expect(landedPod.inFlight).toBe(false);
    expect(landedPod.position.distanceTo(targets1.get("p-web")!)).toBeLessThan(0.05);
  });

  it("pairs replacement pod IDs in the same eviction batch and flies to Pending", () => {
    const anim = new SceneAnimationState();
    const snap0 = makeSnapshot(0);
    const layout = computeDatacenterLayout(snap0.datacenter.racks, snap0.datacenter.servers);
    const targets0 = computeAllPodTargets(snap0, layout);
    anim.syncSnapshot(snap0, layout, targets0);
    anim.step(0.016, snap0, targets0);

    const snap1 = makeSnapshot(12);
    snap1.pods = [
      { id: "p-web-2", workloadId: "web", nodeId: null, phase: "pending" },
      { id: "p-db", workloadId: "db", nodeId: "worker-0", phase: "running" },
    ];
    const targets1 = computeAllPodTargets(snap1, layout);

    anim.handleEvents(
      [
        { type: "pod-evicted", at: 12, podId: "p-web", fromNodeId: "worker-0" },
        { type: "pod-pending", at: 12, podId: "p-web-2" },
      ],
      snap1,
      layout,
    );
    anim.syncSnapshot(snap1, layout, targets1);

    const step1 = anim.step(0.1, snap1, targets1);
    const flying = step1.pods.find((p) => p.podId === "p-web-2")!;
    expect(flying.inFlight).toBe(true);
    expect(step1.flightArcs[0]!.to.x).toBeCloseTo(targets1.get("p-web-2")!.x, 3);
  });

  it("compresses flight durations at 300x playback speed", () => {
    const anim = new SceneAnimationState();
    anim.setPlaybackSpeed(300);

    const snap0 = makeSnapshot(0);
    const layout = computeDatacenterLayout(snap0.datacenter.racks, snap0.datacenter.servers);
    const targets0 = computeAllPodTargets(snap0, layout);
    anim.syncSnapshot(snap0, layout, targets0);
    anim.step(0.016, snap0, targets0);

    const snap1 = makeSnapshot(60);
    snap1.pods = [
      { id: "p-web", workloadId: "web", nodeId: "worker-1", phase: "running" },
      { id: "p-db", workloadId: "db", nodeId: "worker-0", phase: "running" },
    ];
    const targets1 = computeAllPodTargets(snap1, layout);
    anim.handleEvents(
      [
        { type: "pod-evicted", at: 60, podId: "p-web", fromNodeId: "worker-0" },
        { type: "pod-scheduled", at: 60, podId: "p-web", toNodeId: "worker-1" },
      ],
      snap1,
      layout,
    );
    anim.syncSnapshot(snap1, layout, targets1);

    // Still in flight after 0.1s real time (readable, not instant teleport)
    const early = anim.step(0.08, snap1, targets1);
    expect(early.pods.find((p) => p.podId === "p-web")!.inFlight).toBe(true);

    // Finishes by ~0.3s real time at 300x
    for (let i = 0; i < 4; i++) {
      anim.step(0.08, snap1, targets1);
    }
    const after = anim.step(0.02, snap1, targets1);
    expect(after.pods.find((p) => p.podId === "p-web")!.inFlight).toBe(false);
  });

  it("highlights blocked-drain pods and tracks OS-write progress + version flashes", () => {
    const anim = new SceneAnimationState();
    const snap = makeSnapshot(0);
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const targets = computeAllPodTargets(snap, layout);

    anim.syncSnapshot(snap, layout, targets);
    anim.handleEvents(
      [
        { type: "drain-blocked", at: 5, nodeId: "worker-0", workloadId: "db", reason: "PDB" },
        { type: "node-version", at: 10, nodeId: "worker-1", version: "4.22.24" },
      ],
      snap,
      layout,
    );

    const frame = anim.step(0.05, snap, targets);
    const dbPod = frame.pods.find((p) => p.podId === "p-db")!;
    const webPod = frame.pods.find((p) => p.podId === "p-web")!;

    expect(dbPod.highlighted).toBe(true);
    expect(webPod.highlighted).toBe(false);
    expect(anim.getVersionFlashStrength("worker-1")).toBeGreaterThan(0);
    expect(anim.getDrainBlockStrength("worker-0")).toBeGreaterThanOrEqual(0);
  });

  it("resets transient animations cleanly on rewind/restart", () => {
    const anim = new SceneAnimationState();
    const snap10 = makeSnapshot(100);
    const layout = computeDatacenterLayout(snap10.datacenter.racks, snap10.datacenter.servers);
    const targets10 = computeAllPodTargets(snap10, layout);
    anim.syncSnapshot(snap10, layout, targets10);
    anim.handleEvents([{ type: "node-version", at: 100, nodeId: "worker-0", version: "4.22.24" }], snap10, layout);
    expect(anim.getVersionFlashStrength("worker-0")).toBeGreaterThan(0);

    // Rewind to simSeconds = 0
    const snap0 = makeSnapshot(0);
    anim.syncSnapshot(snap0, layout, targets10);
    expect(anim.getVersionFlashStrength("worker-0")).toBe(0);
  });

  it("keeps evacuating pods anchored in place while launching replacement flights and animates VM recreating", () => {
    const anim = new SceneAnimationState();
    const snap0 = makeSnapshot(0);
    snap0.datacenter.servers = [
      { id: "esxi-a1", name: "esxi-a1", rackId: "rack-b", slotU: 24, formFactor: "2U", model: "2U" },
      { id: "esxi-b1", name: "esxi-b1", rackId: "rack-c", slotU: 24, formFactor: "2U", model: "2U" },
    ];
    snap0.nodes = [
      makeNode({ id: "cell-0", hostServerId: "esxi-a1" }),
      makeNode({ id: "cell-1", hostServerId: "esxi-b1" }),
    ];
    snap0.pods = [{ id: "app-old", workloadId: "web", nodeId: "cell-0", phase: "running" }];

    const layout = computeDatacenterLayout(snap0.datacenter.racks, snap0.datacenter.servers);
    const vmLayout = computeVmPlacements(layout, snap0.nodes);
    const targets0 = computeAllPodTargets(snap0, layout, vmLayout);
    anim.syncSnapshot(snap0, layout, targets0);
    anim.step(0.016, snap0, targets0);

    // Cell-0 enters draining -> old pod becomes evacuating & replacement arrives on cell-1
    const snap1 = { ...snap0, simSeconds: 100 };
    snap1.nodes = [
      makeNode({ id: "cell-0", hostServerId: "esxi-a1", lifecycle: "draining" }),
      makeNode({ id: "cell-1", hostServerId: "esxi-b1" }),
    ];
    snap1.pods = [
      { id: "app-old", workloadId: "web", nodeId: "cell-0", phase: "evacuating" },
      { id: "app-rep", workloadId: "web", nodeId: "cell-1", phase: "starting" },
    ];
    const targets1 = computeAllPodTargets(snap1, layout, vmLayout);
    anim.handleEvents(
      [
        { type: "pod-evacuating", at: 100, podId: "app-old", nodeId: "cell-0" },
        { type: "pod-scheduled", at: 100, podId: "app-rep", toNodeId: "cell-1" },
      ],
      snap1,
      layout,
      vmLayout,
    );
    anim.syncSnapshot(snap1, layout, targets1);

    const frame = anim.step(0.05, snap1, targets1);
    const evacPod = frame.pods.find((p) => p.podId === "app-old")!;
    const repPod = frame.pods.find((p) => p.podId === "app-rep")!;
    expect(evacPod.evacuating).toBe(true);
    expect(evacPod.highlighted).toBe(true);
    expect(repPod.inFlight).toBe(true);

    // Both source and destination VMs receive move highlights & active move endpoints
    const srcHl = anim.getNodeMoveHighlight("cell-0");
    const dstHl = anim.getNodeMoveHighlight("cell-1");
    expect(srcHl?.role).toBe("source");
    expect(srcHl?.strength).toBeGreaterThan(0);
    expect(dstHl?.role).toBe("destination");
    expect(dstHl?.strength).toBeGreaterThan(0);
    const moves = anim.getActiveMovesForNode("cell-0");
    expect(moves.some((m) => m.toNodeId === "cell-1" && !m.toPending)).toBe(true);

    // VM recreating dissolve -> ready materialize flash
    const snapRecreate = { ...snap1, simSeconds: 200 };
    snapRecreate.nodes = [
      makeNode({ id: "cell-0", hostServerId: "esxi-a1", lifecycle: "recreating" }),
      snapRecreate.nodes[1]!,
    ];
    anim.handleEvents(
      [{ type: "node-lifecycle", at: 200, nodeId: "cell-0", from: "stopping", to: "recreating" }],
      snapRecreate,
      layout,
      vmLayout,
    );
    anim.syncSnapshot(snapRecreate, layout, targets1);
    anim.step(0.45, snapRecreate, targets1);
    const dissolving = anim.getVmVisualState(snapRecreate.nodes[0]!);
    expect(dissolving.ghostOpacity).toBeGreaterThan(0);

    const snapReady = { ...snap1, simSeconds: 300 };
    snapReady.nodes = [makeNode({ id: "cell-0", hostServerId: "esxi-a1", lifecycle: "ready" }), snap1.nodes[1]!];
    anim.handleEvents(
      [{ type: "node-lifecycle", at: 300, nodeId: "cell-0", from: "starting", to: "ready" }],
      snapReady,
      layout,
      vmLayout,
    );
    anim.syncSnapshot(snapReady, layout, targets1);
    anim.step(0.05, snapReady, targets1);
    const materialized = anim.getVmVisualState(snapReady.nodes[0]!);
    expect(materialized.ghostOpacity).toBeGreaterThan(0);
  });

  it("tracks bare-metal active-focus transitions, DaemonSet pods staying during drain, and non-rebooting updating -> not-ready -> ready", () => {
    const anim = new SceneAnimationState();
    const snap0 = makeSnapshot(0);
    snap0.fromVersion = "1.36.7";
    snap0.toVersion = "1.37.3";
    snap0.nodes = [
      makeNode({ id: "worker-0", version: "1.36.7" }),
      makeNode({ id: "worker-1", version: "1.36.7" }),
    ];
    snap0.workloads.push({
      id: "cni-agent",
      name: "cni-agent",
      kind: "platform",
      replicas: 2,
      cpuPerReplica: 1,
      colorIndex: 7,
      availableReplicas: 2,
    });
    snap0.pods = [
      { id: "p-ds-0", workloadId: "cni-agent", nodeId: "worker-0", phase: "running" },
      { id: "p-web", workloadId: "web", nodeId: "worker-0", phase: "running" },
      { id: "p-ds-1", workloadId: "cni-agent", nodeId: "worker-1", phase: "running" },
    ];

    const layout = computeDatacenterLayout(snap0.datacenter.racks, snap0.datacenter.servers);
    const targets0 = computeAllPodTargets(snap0, layout);
    anim.syncSnapshot(snap0, layout, targets0);
    anim.step(0.016, snap0, targets0);

    // Admin focuses worker-0 and drains it: web pod flies to worker-1 while DaemonSet pod stays on worker-0
    const snapDrain = makeSnapshot(20);
    snapDrain.fromVersion = "1.36.7";
    snapDrain.toVersion = "1.37.3";
    snapDrain.workloads = snap0.workloads;
    snapDrain.nodes = [
      makeNode({
        id: "worker-0",
        version: "1.36.7",
        lifecycle: "draining",
        schedulable: false,
        activity: "admin shell: kubectl drain worker-0 --ignore-daemonsets",
      }),
      makeNode({ id: "worker-1", version: "1.36.7" }),
    ];
    snapDrain.pods = [
      { id: "p-ds-0", workloadId: "cni-agent", nodeId: "worker-0", phase: "running" },
      { id: "p-web", workloadId: "web", nodeId: "worker-1", phase: "running" },
      { id: "p-ds-1", workloadId: "cni-agent", nodeId: "worker-1", phase: "running" },
    ];
    const targetsDrain = computeAllPodTargets(snapDrain, layout);
    anim.handleEvents(
      [
        { type: "node-lifecycle", at: 20, nodeId: "worker-0", from: "cordoned", to: "draining" },
        { type: "pod-evicted", at: 20, podId: "p-web", fromNodeId: "worker-0" },
        { type: "pod-scheduled", at: 20, podId: "p-web", toNodeId: "worker-1" },
      ],
      snapDrain,
      layout,
    );
    anim.syncSnapshot(snapDrain, layout, targetsDrain);

    expect(anim.getFocusFlashStrength("worker-0")).toBeGreaterThan(0);
    expect(anim.getRecentActiveNodes()).toContain("worker-0");

    const drainFrame = anim.step(0.08, snapDrain, targetsDrain);
    const dsPod = drainFrame.pods.find((p) => p.podId === "p-ds-0")!;
    const evictedPod = drainFrame.pods.find((p) => p.podId === "p-web")!;
    expect(dsPod.inFlight).toBe(false);
    expect(evictedPod.inFlight).toBe(true);

    // Non-rebooting in-place upgrade: updating -> not-ready -> ready (no rebooting/post)
    const snapUpdating = {
      ...snapDrain,
      simSeconds: 40,
      nodes: [
        makeNode({
          id: "worker-0",
          version: "1.36.7",
          lifecycle: "updating",
          schedulable: false,
          progress: 0.65,
          activity: "admin shell: apt-get install kubelet=1.37.3",
        }),
        snapDrain.nodes[1]!,
      ],
    };
    anim.handleEvents(
      [{ type: "node-lifecycle", at: 40, nodeId: "worker-0", from: "draining", to: "updating" }],
      snapUpdating,
      layout,
    );
    anim.syncSnapshot(snapUpdating, layout, targetsDrain);
    anim.step(0.1, snapUpdating, targetsDrain);
    expect(anim.getNodeProgress("worker-0", 0.65)).toBeGreaterThan(0.1);

    const snapNotReady = {
      ...snapUpdating,
      simSeconds: 55,
      nodes: [
        makeNode({
          id: "worker-0",
          version: "1.37.3",
          lifecycle: "not-ready",
          schedulable: false,
          activity: "admin shell: systemctl restart kubelet",
        }),
        snapDrain.nodes[1]!,
      ],
    };
    anim.handleEvents(
      [
        { type: "node-version", at: 55, nodeId: "worker-0", version: "1.37.3" },
        { type: "node-lifecycle", at: 55, nodeId: "worker-0", from: "updating", to: "not-ready" },
      ],
      snapNotReady,
      layout,
    );
    anim.syncSnapshot(snapNotReady, layout, targetsDrain);
    anim.step(0.05, snapNotReady, targetsDrain);
    expect(anim.getVersionFlashStrength("worker-0")).toBeGreaterThan(0);

    const snapReady = {
      ...snapNotReady,
      simSeconds: 70,
      nodes: [
        makeNode({
          id: "worker-0",
          version: "1.37.3",
          lifecycle: "ready",
          schedulable: true,
        }),
        snapDrain.nodes[1]!,
      ],
    };
    anim.handleEvents(
      [{ type: "node-lifecycle", at: 70, nodeId: "worker-0", from: "not-ready", to: "ready" }],
      snapReady,
      layout,
    );
    anim.syncSnapshot(snapReady, layout, targetsDrain);
    anim.step(0.05, snapReady, targetsDrain);
    expect(anim.getReadyFlashStrength("worker-0")).toBeGreaterThan(0);

    // Rewind clears focus flash cleanly
    anim.syncSnapshot(snap0, layout, targets0);
    expect(anim.getFocusFlashStrength("worker-0")).toBe(0);
  });

  it("animates cluster-restored rewind pulse and dissolves removed workloads with readable labels at normal and high speeds", () => {
    for (const speed of [1, 300]) {
      const anim = new SceneAnimationState();
      anim.setPlaybackSpeed(speed);

      const snapBefore = makeSnapshot(120);
      snapBefore.backups = [
        {
          id: "bak-1",
          label: "snapshot_2026-12-07_190035.db",
          takenAtSimSeconds: 30,
          version: "4.22.24",
          location: "off-cluster",
          usable: true,
        },
      ];
      snapBefore.workloads.push({
        id: "new-promo-app",
        name: "promo-api",
        kind: "app",
        replicas: 2,
        cpuPerReplica: 2,
        colorIndex: 3,
        availableReplicas: 2,
        createdAtSimSeconds: 90,
      });
      snapBefore.pods.push(
        { id: "p-promo-0", workloadId: "new-promo-app", nodeId: "worker-0", phase: "running" },
        { id: "p-promo-1", workloadId: "new-promo-app", nodeId: "worker-1", phase: "running" },
      );

      const layout = computeDatacenterLayout(snapBefore.datacenter.racks, snapBefore.datacenter.servers);
      const targetsBefore = computeAllPodTargets(snapBefore, layout);
      anim.syncSnapshot(snapBefore, layout, targetsBefore);
      anim.step(0.016, snapBefore, targetsBefore);

      // Emit cluster-restored BEFORE post-restore snapshot sync (exact main.ts order)
      anim.handleEvents(
        [
          {
            type: "cluster-restored",
            at: 180,
            backupId: "bak-1",
            removedWorkloadIds: ["new-promo-app"],
          },
        ],
        snapBefore,
        layout,
      );

      // Sync post-restore snapshot where new-promo-app and its pods are gone
      const snapAfter = makeSnapshot(180);
      snapAfter.backups = snapBefore.backups;
      const targetsAfter = computeAllPodTargets(snapAfter, layout);
      anim.syncSnapshot(snapAfter, layout, targetsAfter);

      // Advance 0.3s in realistic 0.1s frame steps (step clamps dt to 0.1s)
      anim.step(0.1, snapAfter, targetsAfter);
      anim.step(0.1, snapAfter, targetsAfter);
      const early = anim.step(0.1, snapAfter, targetsAfter);
      const rewind = anim.getRestoreRewindState();
      expect(rewind).not.toBeNull();
      expect(rewind!.backupId).toBe("bak-1");
      expect(rewind!.backupLabel).toBe("snapshot_2026-12-07_190035.db");
      expect(rewind!.strength).toBeGreaterThan(0);

      // Right-to-left wave hits right rack before left rack early in the pulse
      const leftX = layout.racks[0]!.centerX;
      const rightX = layout.racks[1]!.centerX;
      expect(anim.getRestoreWaveIntensity(rightX)).toBeGreaterThanOrEqual(
        anim.getRestoreWaveIntensity(leftX),
      );

      // Both removed pods dissolve visibly with floating "created after the backup — gone" labels
      expect(early.dissolvingPods).toHaveLength(2);
      expect(early.dissolvingPods.every((p) => p.workloadName === "promo-api")).toBe(true);
      expect(early.dissolvingPods[0]!.opacity).toBeGreaterThan(0.5);
      expect(early.dissolvingLabels.length).toBeGreaterThanOrEqual(1);
      expect(early.dissolvingLabels[0]!.workloadName).toBe("promo-api");
      expect(early.dissolvingLabels[0]!.labelText).toContain("created after the backup");
      expect(early.dissolvingLabels[0]!.opacity).toBeGreaterThan(0.8);

      // Mid-dissolve: opacity drops as pods float upward and fade out
      for (let i = 0; i < 15; i++) {
        anim.step(0.1, snapAfter, targetsAfter);
      }
      const mid = anim.step(0.05, snapAfter, targetsAfter);
      expect(mid.dissolvingPods.length).toBe(2);
      expect(mid.dissolvingPods[0]!.opacity).toBeLessThan(early.dissolvingPods[0]!.opacity);

      // After full dissolve duration, dissolving pods, labels, and rewind pulse clear cleanly
      for (let i = 0; i < 30; i++) {
        anim.step(0.1, snapAfter, targetsAfter);
      }
      const done = anim.step(0.05, snapAfter, targetsAfter);
      expect(done.dissolvingPods).toHaveLength(0);
      expect(done.dissolvingLabels).toHaveLength(0);
      expect(anim.getRestoreRewindState()).toBeNull();
    }
  });

  it("tracks bare-metal re-provisioning transitions after hardware failure without affecting normal Lesson 1 upgrades", () => {
    const anim = new SceneAnimationState();
    const snap0 = makeSnapshot(0);
    snap0.nodes = [
      makeNode({ id: "worker-0", lifecycle: "ready", power: "on" }),
      makeNode({ id: "worker-1", lifecycle: "ready", power: "on" }),
    ];
    const layout = computeDatacenterLayout(snap0.datacenter.racks, snap0.datacenter.servers);
    const targets = computeAllPodTargets(snap0, layout);
    anim.syncSnapshot(snap0, layout, targets);

    // Normal Lesson 1 upgrade on worker-0: ready -> updating -> rebooting -> post -> not-ready -> ready
    for (const [simT, lifecycle, power] of [
      [10, "updating", "on"],
      [20, "rebooting", "off"],
      [30, "post", "post"],
      [40, "not-ready", "on"],
      [50, "ready", "on"],
    ] as const) {
      const s = makeSnapshot(simT);
      s.nodes = [
        makeNode({ id: "worker-0", lifecycle, power }),
        makeNode({ id: "worker-1", lifecycle: "ready", power: "on" }),
      ];
      anim.syncSnapshot(s, layout, targets);
      expect(anim.isNodeReprovisioning("worker-0")).toBe(false);
    }

    // Bare-metal failure & replacement on worker-1: failed -> power off -> post -> updating -> starting -> ready
    const sFail = makeSnapshot(60);
    sFail.nodes = [
      makeNode({ id: "worker-0" }),
      makeNode({ id: "worker-1", lifecycle: "failed", power: "faulted", healthLed: "red" }),
    ];
    anim.handleEvents(
      [{ type: "node-lifecycle", at: 60, nodeId: "worker-1", from: "ready", to: "failed" }],
      sFail,
      layout,
    );
    anim.syncSnapshot(sFail, layout, targets);
    expect(anim.isNodeReprovisioning("worker-1")).toBe(false);

    const sPost = makeSnapshot(90);
    sPost.nodes = [
      makeNode({ id: "worker-0" }),
      makeNode({ id: "worker-1", lifecycle: "post", power: "post", progress: 0.45, healthLed: "amber" }),
    ];
    anim.handleEvents(
      [{ type: "node-lifecycle", at: 90, nodeId: "worker-1", from: "failed", to: "post" }],
      sPost,
      layout,
    );
    anim.syncSnapshot(sPost, layout, targets);
    anim.step(0.1, sPost, targets);
    expect(anim.isNodeReprovisioning("worker-1")).toBe(true);
    expect(anim.getNodeProgress("worker-1", 0.45)).toBeGreaterThan(0.1);

    const sJoin = makeSnapshot(120);
    sJoin.nodes = [
      makeNode({ id: "worker-0" }),
      makeNode({ id: "worker-1", lifecycle: "starting", power: "on", progress: 0.8 }),
    ];
    anim.syncSnapshot(sJoin, layout, targets);
    anim.step(0.1, sJoin, targets);
    expect(anim.isNodeReprovisioning("worker-1")).toBe(true);

    const sReady = makeSnapshot(150);
    sReady.nodes = [
      makeNode({ id: "worker-0" }),
      makeNode({ id: "worker-1", lifecycle: "ready", power: "on", healthLed: "green" }),
    ];
    anim.handleEvents(
      [{ type: "node-lifecycle", at: 150, nodeId: "worker-1", from: "starting", to: "ready" }],
      sReady,
      layout,
    );
    anim.syncSnapshot(sReady, layout, targets);
    expect(anim.isNodeReprovisioning("worker-1")).toBe(false);
    expect(anim.getReadyFlashStrength("worker-1")).toBeGreaterThan(0);
  });
});
