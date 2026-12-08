import { describe, expect, it } from "vitest";
import type { ClusterSpec, SimEvent } from "./contracts";
import {
  AvailabilityTracker,
  buildCoreCluster,
  canEvictPod,
  clonePods,
  computeDesiredHealthy,
  DEFAULT_POD_TIMING,
  DisruptionMonitor,
  evictDrainablePods,
  formatSimDuration,
  placeInitialPods,
  recomputeNodeAllocations,
  recomputeWorkloadAvailability,
  scaleWorkload,
  SeededRng,
  selectBestNode,
  setNodeLifecycleState,
  SimClock,
  stepPods,
} from "./index";

function makeTestSpec(): ClusterSpec {
  return {
    fromVersion: "1.0.0",
    toVersion: "1.1.0",
    racks: [
      { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
      { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
    ],
    machines: [
      {
        id: "cp-0",
        name: "cp-0",
        role: "control-plane",
        groupId: "cp",
        rackId: "rack-a",
        slotU: 30,
        formFactor: "1U",
        model: "1U Gen11-class",
        capacityCpu: 8,
      },
      {
        id: "w-0",
        name: "w-0",
        role: "worker",
        groupId: "workers",
        rackId: "rack-b",
        slotU: 20,
        formFactor: "2U",
        model: "2U Gen11-class",
        capacityCpu: 10,
      },
      {
        id: "w-1",
        name: "w-1",
        role: "worker",
        groupId: "workers",
        rackId: "rack-b",
        slotU: 24,
        formFactor: "2U",
        model: "2U Gen11-class",
        capacityCpu: 10,
      },
    ],
    groups: [
      { id: "cp", name: "cp", maxUnavailable: 1 },
      { id: "workers", name: "workers", maxUnavailable: 1 },
    ],
    workloads: [
      {
        id: "app-a",
        name: "app-a",
        kind: "app",
        replicas: 2,
        cpuPerReplica: 3,
        disruption: { kind: "maxUnavailable", value: 1 },
        colorIndex: 0,
        sloTarget: 0.99,
      },
      {
        id: "db",
        name: "db",
        kind: "app",
        replicas: 1,
        cpuPerReplica: 4,
        disruption: { kind: "minAvailable", value: 1 },
        colorIndex: 1,
        sloTarget: 0.999,
      },
    ],
  };
}

describe("core primitives", () => {
  it("produces deterministic sequences from SeededRng", () => {
    const a = new SeededRng(42);
    const b = new SeededRng(42);
    const seqA = Array.from({ length: 10 }, () => a.next());
    const seqB = Array.from({ length: 10 }, () => b.next());
    expect(seqA).toEqual(seqB);

    const c = new SeededRng(99);
    const seqC = Array.from({ length: 10 }, () => c.next());
    expect(seqC).not.toEqual(seqA);
  });

  it("tracks time and formats durations in SimClock", () => {
    const clock = new SimClock();
    expect(clock.now).toBe(0);
    clock.advance(65);
    expect(clock.now).toBe(65);
    expect(formatSimDuration(65)).toBe("01:05");
    expect(formatSimDuration(3661)).toBe("1:01:01");
  });

  it("builds cluster state and never schedules workloads on control-plane nodes", () => {
    const cluster = buildCoreCluster(makeTestSpec());
    placeInitialPods(cluster);

    const cp = cluster.nodes.find((n) => n.id === "cp-0")!;
    expect(cp.schedulable).toBe(false);
    expect(cp.allocatedCpu).toBe(0);
    expect(cluster.pods.some((p) => p.nodeId === "cp-0")).toBe(false);
    expect(cluster.pods.every((p) => p.phase === "running")).toBe(true);
  });

  it("prefers nodes without the update taint when scheduling", () => {
    const cluster = buildCoreCluster(makeTestSpec());
    cluster.preferNoScheduleNodeIds.add("w-0");

    const workload = cluster.workloads[0]!;
    const chosen = selectBestNode(workload, cluster);
    expect(chosen?.id).toBe("w-1");

    // If w-1 is full, scheduler falls back to w-0 despite the soft taint.
    const w1 = cluster.nodes.find((n) => n.id === "w-1")!;
    w1.allocatedCpu = 9;
    const fallback = selectBestNode(workload, cluster);
    expect(fallback?.id).toBe("w-0");
  });

  it("enforces minAvailable and maxUnavailable disruption rules on drain", () => {
    const cluster = buildCoreCluster(makeTestSpec());
    placeInitialPods(cluster, { db: "w-0" });

    const events: SimEvent[] = [];
    setNodeLifecycleState(cluster, cluster.nodes.find((n) => n.id === "w-0")!, "draining");

    // db has 1 replica and minAvailable 1 -> must be blocked; app-a can evict 1 pod.
    const drain = evictDrainablePods("w-0", 10, cluster, DEFAULT_POD_TIMING, events);
    expect(drain.complete).toBe(false);
    expect(drain.blocked.some((b) => b.workloadId === "db")).toBe(true);

    // Check direct helper on a fresh cluster when multiple replicas of a maxUnavailable=1 workload exist.
    const fresh = buildCoreCluster(makeTestSpec());
    placeInitialPods(fresh);
    const appA = fresh.workloads.find((w) => w.id === "app-a")!;
    const appAPods = fresh.pods.filter((p) => p.workloadId === "app-a");
    expect(canEvictPod(appAPods[0]!, appA, fresh.pods).allowed).toBe(true);
    appAPods[0]!.phase = "terminating";
    expect(canEvictPod(appAPods[1]!, appA, fresh.pods).allowed).toBe(false);
  });

  it("moves pods through terminating -> pending -> starting -> running based on capacity", () => {
    const spec = makeTestSpec();
    spec.workloads = [
      { id: "big", name: "big", kind: "app", replicas: 2, cpuPerReplica: 8, colorIndex: 0 },
    ];
    const cluster = buildCoreCluster(spec);
    placeInitialPods(cluster);
    expect(cluster.pods.every((p) => p.phase === "running")).toBe(true);

    const events: SimEvent[] = [];
    const w0 = cluster.nodes.find((n) => n.id === "w-0")!;
    setNodeLifecycleState(cluster, w0, "draining");
    evictDrainablePods("w-0", 0, cluster, { terminatingSeconds: 5, startingSeconds: 10 }, events);

    // After 5s termination finishes; w-1 already holds 8/10 CPU so pod goes Pending.
    stepPods(5, 5, cluster, { terminatingSeconds: 5, startingSeconds: 10 }, events);
    expect(events.some((e) => e.type === "pod-pending")).toBe(true);
    expect(cluster.pods.some((p) => p.phase === "pending" && p.nodeId === null)).toBe(true);
    recomputeNodeAllocations(cluster);
    expect(w0.allocatedCpu).toBe(0);

    // When w-0 returns ready, pending pod schedules onto w-0 -> starting -> running.
    setNodeLifecycleState(cluster, w0, "ready");
    stepPods(1, 6, cluster, { terminatingSeconds: 5, startingSeconds: 10 }, events);
    expect(events.some((e) => e.type === "pod-scheduled" && e.toNodeId === "w-0")).toBe(true);
    expect(cluster.pods.every((p) => p.phase === "running" || p.phase === "starting")).toBe(true);

    stepPods(10, 16, cluster, { terminatingSeconds: 5, startingSeconds: 10 }, events);
    expect(cluster.pods.every((p) => p.phase === "running")).toBe(true);
  });

  it("tracks availability over time and flags missed SLOs", () => {
    const cluster = buildCoreCluster(makeTestSpec());
    placeInitialPods(cluster);
    const tracker = new AvailabilityTracker(cluster.workloads);

    tracker.record(900, cluster.workloads);
    // Drop db to 0 available replicas for 100s (90% availability < 99.9% SLO).
    const db = cluster.workloads.find((w) => w.id === "db")!;
    db.availableReplicas = 0;
    tracker.record(100, cluster.workloads);

    const report = tracker.buildScoreReport({
      workloads: cluster.workloads,
      durationSimSeconds: 1000,
      mistakes: [],
      debrief: [{ title: "Test", body: "Summary" }],
      finished: true,
    });

    expect(report.availabilityByWorkload["db"]).toBeCloseTo(0.9, 4);
    expect(report.sloMet["db"]).toBe(false);
    expect(report.sloMet["app-a"]).toBe(true);
    expect(report.total).toBeLessThan(100);
  });

  it("scales workloads up and down cleanly", () => {
    const cluster = buildCoreCluster(makeTestSpec());
    placeInitialPods(cluster);
    const events: SimEvent[] = [];
    scaleWorkload("db", 2, 0, cluster, DEFAULT_POD_TIMING, events);
    expect(cluster.pods.filter((p) => p.workloadId === "db")).toHaveLength(2);
    stepPods(20, 20, cluster, DEFAULT_POD_TIMING, events);
    expect(cluster.workloads.find((w) => w.id === "db")?.availableReplicas).toBe(2);
  });

  it("evaluates disruption at-limit (60m) and below-limit (15m) rules generically", () => {
    const cluster = buildCoreCluster(makeTestSpec());
    placeInitialPods(cluster);
    const appA = cluster.workloads.find((w) => w.id === "app-a")!; // replicas 2, maxUnavailable 1 -> desired 1
    const db = cluster.workloads.find((w) => w.id === "db")!; // replicas 1, minAvailable 1 -> desired 1

    expect(computeDesiredHealthy(appA)).toBe(1);
    expect(computeDesiredHealthy(db)).toBe(1);

    // Pre-existing steady state activates at-limit at t=0 for db, not for app-a (2 > 1).
    const preMonitor = new DisruptionMonitor(cluster.workloads, {
      atLimitSeconds: 3600,
      belowLimitSeconds: 900,
      preExistingAtLimitSeconds: 10800,
    });
    const activeAtZero = preMonitor.getActiveConditions(cluster.workloads);
    expect(activeAtZero).toHaveLength(1);
    expect(activeAtZero[0]?.workloadId).toBe("db");
    expect(activeAtZero[0]?.kind).toBe("at-limit");
    expect(activeAtZero[0]?.firedAtSimSeconds).toBe(-7200);

    // Without pre-existing duration, timers enforce exact 60m and 15m windows.
    const monitor = new DisruptionMonitor(cluster.workloads);

    // Drop app-a to 1 === desiredHealthy 1 for 59m59s (no fire), then +1s -> at-limit fires.
    appA.availableReplicas = 1;
    expect(monitor.step(3599, 3599, cluster.workloads)).toHaveLength(0);
    const at60m = monitor.step(1, 3600, cluster.workloads);
    expect(at60m.some((t) => t.workloadId === "app-a" && t.kind === "at-limit" && t.active)).toBe(true);
    expect(at60m.some((t) => t.workloadId === "db" && t.kind === "at-limit" && t.active)).toBe(true);

    // Dropping app-a below desiredHealthy (0 < 1) resolves at-limit immediately and starts 15m timer.
    appA.availableReplicas = 0;
    const dropEvents = monitor.step(1, 3601, cluster.workloads);
    expect(dropEvents.some((t) => t.workloadId === "app-a" && t.kind === "at-limit" && !t.active)).toBe(true);
    expect(monitor.step(898, 4499, cluster.workloads)).toHaveLength(0);
    const belowEvents = monitor.step(1, 4500, cluster.workloads);
    expect(belowEvents).toEqual([
      expect.objectContaining({ workloadId: "app-a", kind: "below-limit", active: true }),
    ]);

    // Recovering app-a resolves below-limit immediately.
    appA.availableReplicas = 2;
    const recovered = monitor.step(1, 4501, cluster.workloads);
    expect(recovered).toEqual([
      expect.objectContaining({ workloadId: "app-a", kind: "below-limit", active: false }),
    ]);
  });

  it("marks pods on failed nodes unavailable so below-limit triggers after 15m", () => {
    const cluster = buildCoreCluster(makeTestSpec());
    placeInitialPods(cluster, { db: "w-0" });
    const monitor = new DisruptionMonitor(cluster.workloads);

    const w0 = cluster.nodes.find((n) => n.id === "w-0")!;
    setNodeLifecycleState(cluster, w0, "failed");
    expect(cluster.workloads.find((w) => w.id === "db")?.availableReplicas).toBe(0);

    expect(monitor.step(899, 899, cluster.workloads)).toHaveLength(0);
    const transitions = monitor.step(1, 900, cluster.workloads);
    expect(transitions).toEqual([
      expect.objectContaining({ workloadId: "db", kind: "below-limit", active: true }),
    ]);
  });

  it("maps ClusterSpec.hosts to datacenter.servers and VMs with hostServerId and zone", () => {
    const spec: ClusterSpec = {
      fromVersion: "10.4.11",
      toVersion: "11.0.5",
      racks: [
        { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42, zone: "z1" },
        { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42, zone: "z2" },
      ],
      hosts: [
        { id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z1" },
        { id: "esxi-b1", name: "esxi-b1", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z2" },
      ],
      machines: [
        {
          id: "cell-0",
          name: "diego_cell/0",
          role: "worker",
          groupId: "diego_cell",
          rackId: "rack-a",
          slotU: 28,
          formFactor: "2U",
          model: "2U Gen11-class",
          capacityCpu: 10,
          hostServerId: "esxi-a1",
          zone: "z1",
        },
        {
          id: "cell-1",
          name: "diego_cell/1",
          role: "worker",
          groupId: "diego_cell",
          rackId: "rack-b",
          slotU: 28,
          formFactor: "2U",
          model: "2U Gen11-class",
          capacityCpu: 10,
          hostServerId: "esxi-b1",
          zone: "z2",
        },
      ],
      groups: [{ id: "diego_cell", name: "diego_cell", maxUnavailable: 1 }],
      workloads: [{ id: "app", name: "app", kind: "app", replicas: 1, cpuPerReplica: 4, colorIndex: 0 }],
    };

    const cluster = buildCoreCluster(spec);
    expect(cluster.servers).toEqual([
      { id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z1" },
      { id: "esxi-b1", name: "esxi-b1", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z2" },
    ]);
    expect(cluster.nodes[0]?.hostServerId).toBe("esxi-a1");
    expect(cluster.nodes[0]?.zone).toBe("z1");
    expect(cluster.nodes[1]?.hostServerId).toBe("esxi-b1");
    expect(cluster.nodes[1]?.zone).toBe("z2");

    // Evacuating pods keep serving in availableReplicas, consume memory, and clonePods preserves reason.
    placeInitialPods(cluster, { app: "cell-0" });
    setNodeLifecycleState(cluster, cluster.nodes[0]!, "draining");
    cluster.pods[0]!.phase = "evacuating";
    cluster.pods.push({
      id: "app-pending",
      workloadId: "app",
      nodeId: null,
      phase: "pending",
      remainingSeconds: 0,
      reason: "insufficient resources: memory",
    });
    recomputeNodeAllocations(cluster);
    recomputeWorkloadAvailability(cluster);
    expect(cluster.nodes[0]?.allocatedCpu).toBe(4);
    expect(cluster.workloads[0]?.availableReplicas).toBe(1);
    const cloned = clonePods(cluster.pods);
    expect(cloned.find((p) => p.id === "app-pending")?.reason).toBe("insufficient resources: memory");

    // Instance-ratio availability tracks fractional app instance uptime cleanly.
    const ratioTracker = new AvailabilityTracker(cluster.workloads, { mode: "instance-ratio" });
    ratioTracker.record(50, cluster.workloads);
    cluster.workloads[0]!.availableReplicas = 0;
    ratioTracker.record(50, cluster.workloads);
    expect(ratioTracker.computeAvailability(cluster.workloads)["app"]).toBeCloseTo(0.5, 4);
  });

  it("supports skipWorkloadIds (DaemonSets) and disableEviction in evictDrainablePods", () => {
    const spec = makeTestSpec();
    spec.workloads.push({
      id: "ds-agent",
      name: "ds-agent",
      kind: "platform",
      replicas: 1,
      cpuPerReplica: 1,
      colorIndex: 2,
    });
    const cluster = buildCoreCluster(spec);
    placeInitialPods(cluster, { db: "w-0", "ds-agent": "w-0" });
    setNodeLifecycleState(cluster, cluster.nodes.find((n) => n.id === "w-0")!, "draining");

    const events: SimEvent[] = [];
    // Skipping ds-agent leaves ds-agent running while db is still blocked by its PDB.
    const res1 = evictDrainablePods("w-0", 10, cluster, DEFAULT_POD_TIMING, events, {
      skipWorkloadIds: new Set(["ds-agent"]),
    });
    expect(res1.complete).toBe(false);
    expect(res1.blocked.some((b) => b.workloadId === "db")).toBe(true);
    expect(cluster.pods.find((p) => p.workloadId === "ds-agent")?.phase).toBe("running");

    // With disableEviction: true, db is evicted despite its PDB while ds-agent stays skipped.
    const res2 = evictDrainablePods("w-0", 15, cluster, DEFAULT_POD_TIMING, events, {
      skipWorkloadIds: new Set(["ds-agent"]),
      disableEviction: true,
    });
    expect(res2.evictedPodIds.some((id) => id.startsWith("db-"))).toBe(true);
    stepPods(15, 30, cluster, DEFAULT_POD_TIMING, events);
    const res3 = evictDrainablePods("w-0", 30, cluster, DEFAULT_POD_TIMING, events, {
      skipWorkloadIds: new Set(["ds-agent"]),
    });
    expect(res3.complete).toBe(true);
    expect(cluster.pods.find((p) => p.workloadId === "ds-agent")?.nodeId).toBe("w-0");
  });

  it("tracks memory capacity/allocation, VM metadata, migrationId cloning, and node placement constraints", () => {
    const spec = makeTestSpec();
    spec.machines[1]!.capacityMemoryGiB = 128;
    spec.machines[2]!.capacityMemoryGiB = 128;
    spec.workloads = [
      {
        id: "vm-big",
        name: "vm-big",
        kind: "app",
        replicas: 1,
        cpuPerReplica: 2,
        memoryPerReplicaGiB: 96,
        colorIndex: 0,
        vm: {
          evictionStrategy: "LiveMigrate",
          liveMigratable: true,
          status: "Running",
          runStrategy: "Always",
          guestOs: "RHEL 9",
          storageAccessMode: "ReadWriteMany",
        },
      },
      {
        id: "vm-second",
        name: "vm-second",
        kind: "app",
        replicas: 1,
        cpuPerReplica: 2,
        memoryPerReplicaGiB: 64,
        colorIndex: 1,
        vm: {
          evictionStrategy: "LiveMigrate",
          liveMigratable: true,
          status: "Running",
          runStrategy: "Always",
        },
      },
    ];

    const cluster = buildCoreCluster(spec);
    placeInitialPods(cluster, { "vm-big": "w-0" });

    const w0 = cluster.nodes.find((n) => n.id === "w-0")!;
    const w1 = cluster.nodes.find((n) => n.id === "w-1")!;
    const cp0 = cluster.nodes.find((n) => n.id === "cp-0")!;
    expect(cp0.capacityMemoryGiB).toBeUndefined();
    expect(cp0.allocatedMemoryGiB).toBeUndefined();
    expect(w0.allocatedMemoryGiB).toBe(96);
    expect(w1.allocatedMemoryGiB).toBe(64);

    // Extra reservation (e.g. target migration pod) consumes headroom and blocks overcommitting memory.
    const extra = { memoryGiBByNode: new Map([["w-1", 40]]) };
    recomputeNodeAllocations(cluster, extra);
    expect(w1.allocatedMemoryGiB).toBe(104);
    const targetForBig = selectBestNode(cluster.workloads[0]!, cluster, undefined, {
      excludeNodeIds: new Set(["w-0"]),
    });
    expect(targetForBig).toBeUndefined();

    // clonePods preserves migrationId.
    cluster.pods[0]!.migrationId = "vmim-1";
    expect(clonePods(cluster.pods)[0]?.migrationId).toBe("vmim-1");
  });
});
