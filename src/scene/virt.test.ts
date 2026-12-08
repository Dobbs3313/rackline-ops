import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type {
  ClusterSnapshot,
  MigrationState,
  NodeState,
  PodState,
  WorkloadState,
} from "../core/contracts";
import { SceneAnimationState } from "./animation";
import {
  CAMERA_FOV_DEG,
  POD_SIZE,
  RACK_SPACING,
  computeAllPodPlacements,
  computeAllPodTargets,
  computeDatacenterLayout,
  computePresetCameraFraming,
} from "./layout";
import {
  GUEST_VM_HEIGHT,
  GUEST_VM_SHELF_THICKNESS,
  GuestVmAnimationTracker,
  classifyMigrationPhase,
  computeGuestVmShelfPlacement,
  evaluateMigrationBeam,
  formatDowntimeDuration,
  formatGuestOsBadge,
  formatMemoryBadge,
  getMigrationTargetOpacity,
  hasActiveMigrationBeam,
  hasGuestVmWorkloads,
  isMigrationQueued,
} from "./virt";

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
    allocatedCpu: 6,
    capacityMemoryGiB: 512,
    allocatedMemoryGiB: 128,
    ...overrides,
  };
}

function makeBareMetalClusterSnapshot(options?: {
  includeGuestVms?: boolean;
  simSeconds?: number;
  migrations?: MigrationState[];
}): ClusterSnapshot {
  const includeGuestVms = options?.includeGuestVms ?? true;
  const racks = [
    { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 },
    { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42 },
    { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42 },
  ];
  const servers = [
    { id: "cp-0", rackId: "rack-a", slotU: 28, formFactor: "1U" as const, model: "1U Gen11-class" },
    { id: "cp-1", rackId: "rack-a", slotU: 24, formFactor: "1U" as const, model: "1U Gen11-class" },
    { id: "cp-2", rackId: "rack-a", slotU: 20, formFactor: "1U" as const, model: "1U Gen11-class" },
    { id: "worker-0", rackId: "rack-b", slotU: 28, formFactor: "2U" as const, model: "2U Gen11-class" },
    { id: "worker-1", rackId: "rack-b", slotU: 22, formFactor: "2U" as const, model: "2U Gen11-class" },
    { id: "worker-2", rackId: "rack-b", slotU: 16, formFactor: "2U" as const, model: "2U Gen11-class" },
    { id: "worker-3", rackId: "rack-c", slotU: 28, formFactor: "2U" as const, model: "2U Gen11-class" },
    { id: "worker-4", rackId: "rack-c", slotU: 22, formFactor: "2U" as const, model: "2U Gen11-class" },
    { id: "worker-5", rackId: "rack-c", slotU: 16, formFactor: "2U" as const, model: "2U Gen11-class" },
  ];
  const nodes: NodeState[] = [
    makeNode({ id: "cp-0", role: "control-plane", groupId: "master", schedulable: false }),
    makeNode({ id: "cp-1", role: "control-plane", groupId: "master", schedulable: false }),
    makeNode({ id: "cp-2", role: "control-plane", groupId: "master", schedulable: false }),
    makeNode({ id: "worker-0" }),
    makeNode({ id: "worker-1" }),
    makeNode({ id: "worker-2" }),
    makeNode({ id: "worker-3" }),
    makeNode({ id: "worker-4" }),
    makeNode({ id: "worker-5" }),
  ];

  const workloads: WorkloadState[] = [
    { id: "web-frontend", name: "web-frontend", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 0, availableReplicas: 3 },
    { id: "payments-api", name: "payments-api", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 1, availableReplicas: 2 },
    { id: "orders-api", name: "orders-api", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 2, availableReplicas: 3 },
    { id: "catalog", name: "catalog", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 3, availableReplicas: 2 },
    { id: "reports-batch", name: "reports-batch", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 4, availableReplicas: 2 },
    { id: "postgres", name: "postgres", kind: "app", replicas: 1, cpuPerReplica: 4, colorIndex: 5, availableReplicas: 1 },
    { id: "router", name: "router", kind: "platform", replicas: 2, cpuPerReplica: 1, colorIndex: 6, availableReplicas: 2 },
    { id: "image-registry", name: "image-registry", kind: "platform", replicas: 1, cpuPerReplica: 1, colorIndex: 7, availableReplicas: 1 },
    { id: "prometheus", name: "prometheus", kind: "platform", replicas: 2, cpuPerReplica: 1, colorIndex: 8, availableReplicas: 2 },
  ];

  // 18 container pods across 6 workers (3 per worker)
  const pods: PodState[] = [];
  const workerIds = ["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5"];
  let podCounter = 0;
  for (const wl of workloads) {
    for (let r = 0; r < wl.replicas; r++) {
      pods.push({
        id: `${wl.id}-${r}`,
        workloadId: wl.id,
        nodeId: workerIds[podCounter % workerIds.length]!,
        phase: "running",
      });
      podCounter++;
    }
  }

  if (includeGuestVms) {
    const vmSpecs: {
      id: string;
      nodeId: string;
      guestOs: string;
      mem: number;
      colorIndex: number;
      liveMigratable?: boolean;
      notMigratableReason?: string;
      notMigratableMessage?: string;
      evictionStrategy?: "LiveMigrate" | "LiveMigrateIfPossible" | "External" | "None";
      launcherOutdated?: boolean;
    }[] = [
      { id: "erp-app-01", nodeId: "worker-0", guestOs: "RHEL 9", mem: 16, colorIndex: 0 },
      { id: "erp-app-02", nodeId: "worker-1", guestOs: "RHEL 9", mem: 16, colorIndex: 0 },
      { id: "erp-app-03", nodeId: "worker-2", guestOs: "RHEL 9", mem: 16, colorIndex: 0 },
      { id: "win-fileserver-01", nodeId: "worker-0", guestOs: "Windows Server 2022", mem: 32, colorIndex: 1 },
      { id: "sql-01", nodeId: "worker-2", guestOs: "Windows Server 2022", mem: 64, colorIndex: 2 },
      { id: "ci-runner-01", nodeId: "worker-0", guestOs: "RHEL 9", mem: 8, colorIndex: 3 },
      { id: "ci-runner-02", nodeId: "worker-1", guestOs: "RHEL 9", mem: 8, colorIndex: 3 },
      { id: "ci-runner-03", nodeId: "worker-3", guestOs: "RHEL 9", mem: 8, colorIndex: 3 },
      { id: "ci-runner-04", nodeId: "worker-5", guestOs: "RHEL 9", mem: 8, colorIndex: 3 },
      { id: "jumpbox-01", nodeId: "worker-3", guestOs: "RHEL 9", mem: 4, colorIndex: 4 },
      { id: "monitoring-vm-01", nodeId: "worker-3", guestOs: "RHEL 9", mem: 8, colorIndex: 6 },
      { id: "analytics-vm-01", nodeId: "worker-4", guestOs: "RHEL 9", mem: 32, colorIndex: 7 },
      { id: "backup-vm-01", nodeId: "worker-5", guestOs: "RHEL 9", mem: 16, colorIndex: 8 },
      { id: "web-vm-01", nodeId: "worker-5", guestOs: "RHEL 9", mem: 16, colorIndex: 9 },
      {
        id: "legacy-erp-db",
        nodeId: "worker-1",
        guestOs: "RHEL 9",
        mem: 32,
        colorIndex: 5,
        liveMigratable: false,
        notMigratableReason: "DisksNotLiveMigratable",
        notMigratableMessage: "cannot migrate VMI: PVC legacy-erp-db-disk is not shared",
        evictionStrategy: "LiveMigrate",
      },
      {
        id: "ml-gpu-01",
        nodeId: "worker-4",
        guestOs: "RHEL 9",
        mem: 64,
        colorIndex: 9,
        liveMigratable: false,
        notMigratableReason: "HostDeviceNotLiveMigratable",
        notMigratableMessage: "VMI uses a PCI host devices",
        evictionStrategy: "None",
      },
    ];

    for (const v of vmSpecs) {
      workloads.push({
        id: v.id,
        name: v.id,
        kind: "app",
        replicas: 1,
        cpuPerReplica: 4,
        memoryPerReplicaGiB: v.mem,
        colorIndex: v.colorIndex,
        availableReplicas: 1,
        vm: {
          evictionStrategy: v.evictionStrategy ?? "LiveMigrate",
          liveMigratable: v.liveMigratable ?? true,
          notMigratableReason: v.notMigratableReason,
          notMigratableMessage: v.notMigratableMessage,
          status: "Running",
          runStrategy: "Always",
          launcherOutdated: v.launcherOutdated ?? false,
          guestOs: v.guestOs,
          storageAccessMode: v.liveMigratable === false ? "ReadWriteOnce" : "ReadWriteMany",
        },
      });
      pods.push({
        id: `virt-launcher-${v.id}`,
        workloadId: v.id,
        nodeId: v.nodeId,
        phase: "running",
      });
    }
  }

  return {
    simSeconds: options?.simSeconds ?? 0,
    platformId: "generic-virt",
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
    datacenter: { racks, servers },
    nodes,
    workloads,
    pods,
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Test", body: "Test" },
    migrations: options?.migrations,
  };
}

function projectRect(
  center: THREE.Vector3,
  width: number,
  height: number,
  frontZ: number,
  framing: { position: THREE.Vector3; target: THREE.Vector3 },
  aspect: number,
): { minX: number; maxX: number; minY: number; maxY: number } {
  const cam = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, aspect, 0.1, 200);
  cam.position.copy(framing.position);
  cam.lookAt(framing.target);
  cam.updateMatrixWorld(true);

  const corners = [
    new THREE.Vector3(center.x - width * 0.5, center.y - height * 0.5, frontZ),
    new THREE.Vector3(center.x + width * 0.5, center.y - height * 0.5, frontZ),
    new THREE.Vector3(center.x - width * 0.5, center.y + height * 0.5, frontZ),
    new THREE.Vector3(center.x + width * 0.5, center.y + height * 0.5, frontZ),
  ];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    c.project(cam);
    const sx = (c.x + 1) * 0.5;
    const sy = (1 - c.y) * 0.5;
    minX = Math.min(minX, sx);
    maxX = Math.max(maxX, sx);
    minY = Math.min(minY, sy);
    maxY = Math.max(maxY, sy);
  }
  return { minX, maxX, minY, maxY };
}

function rectsOverlap(
  a: { minX: number; maxX: number; minY: number; maxY: number },
  b: { minX: number; maxX: number; minY: number; maxY: number },
  eps = 1e-4,
): boolean {
  return (
    a.minX < b.maxX - eps &&
    a.maxX > b.minX + eps &&
    a.minY < b.maxY - eps &&
    a.maxY > b.minY + eps
  );
}

describe("scene/virt (Guest VMs and live migration visuals)", () => {
  it("leaves non-VM lessons (1–5) completely unchanged in layout, pod targets, and camera framing", () => {
    const snap = makeBareMetalClusterSnapshot({ includeGuestVms: false });
    expect(hasGuestVmWorkloads(snap)).toBe(false);

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const placements = computeAllPodPlacements(snap, layout);
    expect(placements.targets.size).toBe(18);

    const tracker = new GuestVmAnimationTracker();
    tracker.syncSnapshot(snap);
    const frame = tracker.buildFrame(snap, layout);
    expect(frame.hasGuestVms).toBe(false);
    expect(frame.shelves).toHaveLength(0);
    expect(frame.tiles).toHaveLength(0);
    expect(frame.beams).toHaveLength(0);

    const roomDefault = computePresetCameraFraming("room", layout, snap.nodes, 16 / 9);
    const roomExplicitFalse = computePresetCameraFraming("room", layout, snap.nodes, 16 / 9, undefined, {
      hasGuestVms: false,
    });
    expect(roomDefault.position.distanceTo(roomExplicitFalse.position)).toBe(0);
    expect(roomDefault.target.distanceTo(roomExplicitFalse.target)).toBe(0);
  });

  it("separates 16 Guest VMs from 18 container pods across 6 workers without 3D or 2D screen overlap", () => {
    const snap = makeBareMetalClusterSnapshot({ includeGuestVms: true });
    expect(hasGuestVmWorkloads(snap)).toBe(true);

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const podTargets = computeAllPodTargets(snap, layout);

    // Only the 18 container pods appear on the container pod layer; none of the 16 VM pods leak in
    expect(podTargets.size).toBe(18);
    for (const podId of podTargets.keys()) {
      expect(podId.startsWith("virt-launcher-")).toBe(false);
    }

    const tracker = new GuestVmAnimationTracker();
    tracker.syncSnapshot(snap);
    const frame = tracker.buildFrame(snap, layout);

    expect(frame.hasGuestVms).toBe(true);
    // Only the 6 worker servers get Guest VM shelves (control-plane stays clean)
    expect(frame.shelves.map((s) => s.serverId).sort()).toEqual([
      "worker-0",
      "worker-1",
      "worker-2",
      "worker-3",
      "worker-4",
      "worker-5",
    ]);
    expect(frame.tiles).toHaveLength(16);

    // Every VM tile is visibly larger than regular POD_SIZE cubes
    for (const tp of frame.tiles) {
      expect(tp.width).toBeGreaterThan(POD_SIZE * 2);
      expect(tp.height).toBe(GUEST_VM_HEIGHT);
      expect(tp.height).toBeGreaterThan(POD_SIZE);
    }

    // Zero 3D overlap between any pair of Guest VM tiles
    for (let i = 0; i < frame.tiles.length; i++) {
      for (let j = i + 1; j < frame.tiles.length; j++) {
        const a = frame.tiles[i]!;
        const b = frame.tiles[j]!;
        const overlapX = Math.abs(a.center.x - b.center.x) < (a.width + b.width) * 0.5 - 1e-4;
        const overlapY = Math.abs(a.center.y - b.center.y) < (a.height + b.height) * 0.5 - 1e-4;
        expect(overlapX && overlapY).toBe(false);
      }
    }

    // Worker-0's VM ledge stays cleanly above Worker-1's server chassis top
    const w0 = layout.serverById.get("worker-0")!;
    const w1 = layout.serverById.get("worker-1")!;
    const w0Shelf = computeGuestVmShelfPlacement(w0);
    expect(w0Shelf.trayCenterY - GUEST_VM_SHELF_THICKNESS * 0.5).toBeGreaterThan(w1.topY + 0.08);
    // Adjacent rack VM shelves never clip across RACK_SPACING
    expect(w0Shelf.width).toBeLessThan(RACK_SPACING - 0.15);

    // Verify 2D screen-space separation in Room and Workers presets at 1920x1080 and 1600x900
    for (const [widthPx, heightPx] of [
      [1920, 1080],
      [1600, 900],
    ] as const) {
      const aspect = widthPx / heightPx;
      for (const preset of ["room", "workers"] as const) {
        const framing = computePresetCameraFraming(preset, layout, snap.nodes, aspect, undefined, {
          hasOperationLog: true,
          hasGuestVms: true,
        });

        const tileRects = frame.tiles.map((tp) =>
          projectRect(tp.center, tp.width, tp.height, tp.center.z + tp.depth * 0.5, framing, aspect),
        );
        // Zero 2D overlap among all 16 VM tiles
        for (let i = 0; i < tileRects.length; i++) {
          for (let j = i + 1; j < tileRects.length; j++) {
            expect(rectsOverlap(tileRects[i]!, tileRects[j]!)).toBe(false);
          }
        }
        // Zero 2D overlap between VM tiles and container pods
        for (const podPos of podTargets.values()) {
          const podRect = projectRect(
            podPos,
            POD_SIZE,
            POD_SIZE,
            podPos.z + POD_SIZE * 0.5,
            framing,
            aspect,
          );
          for (const tr of tileRects) {
            expect(rectsOverlap(tr, podRect)).toBe(false);
          }
        }
      }
    }
  });

  it("drives live migration beams, translucent target copies, progress bars, switchover fades, and queued badges from snapshot.migrations", () => {
    const layout = computeDatacenterLayout(
      makeBareMetalClusterSnapshot().datacenter.racks,
      makeBareMetalClusterSnapshot().datacenter.servers,
    );
    const tracker = new GuestVmAnimationTracker();

    // Frame 0: steady state
    const snap0 = makeBareMetalClusterSnapshot({ simSeconds: 0 });
    tracker.syncSnapshot(snap0);
    tracker.step(0.016);
    expect(tracker.buildFrame(snap0, layout).beams).toHaveLength(0);

    // Frame 1: 1 migration Pending (queued), 1 Scheduling without target (queued), 1 PreparingTarget, 1 Running at 62%
    const migrations1: MigrationState[] = [
      {
        id: "mig-queued",
        name: "kubevirt-evacuation-q1",
        workloadId: "ci-runner-01",
        podId: "virt-launcher-ci-runner-01",
        sourceNodeId: "worker-0",
        phase: "Pending",
        progress: 0,
        trigger: "evacuation",
        startedAtSimSeconds: 10,
      },
      {
        id: "mig-unsched",
        name: "kubevirt-evacuation-u1",
        workloadId: "win-fileserver-01",
        podId: "virt-launcher-win-fileserver-01",
        sourceNodeId: "worker-0",
        phase: "Scheduling",
        progress: 0,
        trigger: "evacuation",
        startedAtSimSeconds: 10,
      },
      {
        id: "mig-prep",
        name: "kubevirt-evacuation-p1",
        workloadId: "erp-app-01",
        podId: "virt-launcher-erp-app-01",
        sourceNodeId: "worker-0",
        targetNodeId: "worker-3",
        phase: "PreparingTarget",
        progress: 0,
        trigger: "evacuation",
        startedAtSimSeconds: 10,
      },
      {
        id: "mig-run",
        name: "kubevirt-evacuation-r1",
        workloadId: "sql-01",
        podId: "virt-launcher-sql-01",
        sourceNodeId: "worker-2",
        targetNodeId: "worker-5",
        phase: "Running",
        progress: 0.62,
        trigger: "evacuation",
        startedAtSimSeconds: 10,
      },
    ];
    const snap1 = makeBareMetalClusterSnapshot({ simSeconds: 20, migrations: migrations1 });
    tracker.syncSnapshot(snap1);
    const frame1 = tracker.buildFrame(snap1, layout);

    // Only migrations with targetNodeId & active phase produce beams + target copies
    expect(frame1.beams).toHaveLength(2);
    const targetTiles = frame1.tiles.filter((t) => t.tile.kind === "migration-target");
    expect(targetTiles).toHaveLength(2);

    const prepTarget = targetTiles.find((t) => t.tile.migrationId === "mig-prep")!;
    const runTarget = targetTiles.find((t) => t.tile.migrationId === "mig-run")!;
    expect(prepTarget.tile.nodeId).toBe("worker-3");
    expect(prepTarget.tile.opacity).toBeCloseTo(getMigrationTargetOpacity(migrations1[2]!), 3);
    expect(runTarget.tile.nodeId).toBe("worker-5");
    expect(runTarget.tile.migrationProgress).toBeCloseTo(0.62, 3);
    expect(runTarget.tile.opacity).toBeGreaterThan(prepTarget.tile.opacity);

    // Beam endpoints connect source and target cleanly with aisle (+Z) clearance
    const runBeam = frame1.beams.find((b) => b.migrationId === "mig-run")!;
    const beamMid = evaluateMigrationBeam(runBeam, 0.5);
    expect(beamMid.z).toBeGreaterThan(Math.max(runBeam.p0.z, runBeam.p3.z) + 0.3);

    // Queued migrations show clock badge on source tile and draw no beam
    const queuedTile = frame1.tiles.find((t) => t.tile.workloadId === "ci-runner-01")!.tile;
    const unschedTile = frame1.tiles.find((t) => t.tile.workloadId === "win-fileserver-01")!.tile;
    const migratingSrc = frame1.tiles.find(
      (t) => t.tile.kind === "hosted" && t.tile.workloadId === "sql-01",
    )!.tile;
    expect(queuedTile.queued).toBe(true);
    expect(queuedTile.migratingOut).toBe(false);
    expect(unschedTile.queued).toBe(true);
    expect(migratingSrc.migratingOut).toBe(true);
    expect(migratingSrc.opacity).toBe(1);

    // Frame 2: mig-run transitions to Succeeded and sql-01 pod moves to worker-5
    const migrations2: MigrationState[] = [
      { ...migrations1[3]!, phase: "Succeeded", progress: 1, finishedAtSimSeconds: 45 },
    ];
    const snap2 = makeBareMetalClusterSnapshot({ simSeconds: 45, migrations: migrations2 });
    const sqlPod = snap2.pods.find((p) => p.workloadId === "sql-01")!;
    sqlPod.nodeId = "worker-5";
    tracker.syncSnapshot(snap2);
    const frame2 = tracker.buildFrame(snap2, layout);

    expect(frame2.beams).toHaveLength(0);
    const sqlHosted = frame2.tiles.find(
      (t) => t.tile.kind === "hosted" && t.tile.workloadId === "sql-01",
    )!.tile;
    const sqlFade = frame2.tiles.find(
      (t) => t.tile.kind === "source-fade" && t.tile.workloadId === "sql-01",
    )!.tile;
    expect(sqlHosted.nodeId).toBe("worker-5");
    expect(sqlHosted.arrivalFlash).toBeGreaterThan(0.5);
    expect(sqlFade.nodeId).toBe("worker-2");
    expect(sqlFade.opacity).toBeGreaterThan(0);

    // Advance real time until source fade completes; keeping Succeeded migration in snapshot does NOT re-trigger
    for (let i = 0; i < 20; i++) {
      tracker.step(0.08);
    }
    const snap3 = makeBareMetalClusterSnapshot({ simSeconds: 60, migrations: migrations2 });
    snap3.pods.find((p) => p.workloadId === "sql-01")!.nodeId = "worker-5";
    tracker.syncSnapshot(snap3);
    const frame3 = tracker.buildFrame(snap3, layout);
    expect(frame3.tiles.some((t) => t.tile.kind === "source-fade")).toBe(false);
    expect(frame3.beams).toHaveLength(0);
  });

  it("flashes red on Failed migrations and keeps the VM on its source server", () => {
    const layout = computeDatacenterLayout(
      makeBareMetalClusterSnapshot().datacenter.racks,
      makeBareMetalClusterSnapshot().datacenter.servers,
    );
    const tracker = new GuestVmAnimationTracker();

    const runningMig: MigrationState = {
      id: "mig-sql-fail",
      name: "kubevirt-evacuation-sql",
      workloadId: "sql-01",
      podId: "virt-launcher-sql-01",
      sourceNodeId: "worker-2",
      targetNodeId: "worker-5",
      phase: "Running",
      progress: 0.45,
      trigger: "evacuation",
      startedAtSimSeconds: 10,
    };
    const snap0 = makeBareMetalClusterSnapshot({ simSeconds: 20, migrations: [runningMig] });
    tracker.syncSnapshot(snap0);

    const failedMig: MigrationState = {
      ...runningMig,
      phase: "Failed",
      finishedAtSimSeconds: 30,
      failureReason: "Live migration is not completed after 10350 seconds and has been aborted",
    };
    const snap1 = makeBareMetalClusterSnapshot({ simSeconds: 30, migrations: [failedMig] });
    tracker.syncSnapshot(snap1);

    const frame1 = tracker.buildFrame(snap1, layout);
    const sqlTile = frame1.tiles.find(
      (t) => t.tile.kind === "hosted" && t.tile.workloadId === "sql-01",
    )!.tile;
    expect(sqlTile.nodeId).toBe("worker-2");
    expect(sqlTile.failedFlash).toBeGreaterThan(0.5);
    expect(sqlTile.tooltipText).toContain("Migration failed:");
    expect(frame1.beams).toHaveLength(1);
    expect(frame1.beams[0]!.phaseCategory).toBe("failed");
    expect(frame1.beams[0]!.failedFade).toBeGreaterThan(0.5);

    // After real-time flash expires, stale Failed entry stops flashing
    for (let i = 0; i < 25; i++) {
      tracker.step(0.08);
    }
    tracker.syncSnapshot(makeBareMetalClusterSnapshot({ simSeconds: 40, migrations: [failedMig] }));
    const frame2 = tracker.buildFrame(
      makeBareMetalClusterSnapshot({ simSeconds: 40, migrations: [failedMig] }),
      layout,
    );
    expect(
      frame2.tiles.find((t) => t.tile.workloadId === "sql-01")!.tile.failedFlash,
    ).toBe(0);
    expect(frame2.beams).toHaveLength(0);
  });

  it("visualizes cluster-wide concurrency limits (5 active beams + queued clock badges)", () => {
    const snap = makeBareMetalClusterSnapshot({
      simSeconds: 25,
      migrations: [
        { id: "m1", name: "m1", workloadId: "erp-app-01", podId: "virt-launcher-erp-app-01", sourceNodeId: "worker-0", targetNodeId: "worker-3", phase: "Running", progress: 0.4, trigger: "evacuation", startedAtSimSeconds: 10 },
        { id: "m2", name: "m2", workloadId: "win-fileserver-01", podId: "virt-launcher-win-fileserver-01", sourceNodeId: "worker-0", targetNodeId: "worker-4", phase: "Running", progress: 0.2, trigger: "evacuation", startedAtSimSeconds: 10 },
        { id: "m3", name: "m3", workloadId: "erp-app-02", podId: "virt-launcher-erp-app-02", sourceNodeId: "worker-1", targetNodeId: "worker-5", phase: "Running", progress: 0.5, trigger: "evacuation", startedAtSimSeconds: 10 },
        { id: "m4", name: "m4", workloadId: "ci-runner-02", podId: "virt-launcher-ci-runner-02", sourceNodeId: "worker-1", targetNodeId: "worker-3", phase: "TargetReady", progress: 0, trigger: "evacuation", startedAtSimSeconds: 10 },
        { id: "m5", name: "m5", workloadId: "sql-01", podId: "virt-launcher-sql-01", sourceNodeId: "worker-2", targetNodeId: "worker-5", phase: "Scheduled", progress: 0, trigger: "evacuation", startedAtSimSeconds: 10 },
        { id: "m6", name: "m6", workloadId: "ci-runner-01", podId: "virt-launcher-ci-runner-01", sourceNodeId: "worker-0", phase: "Pending", progress: 0, trigger: "evacuation", startedAtSimSeconds: 11 },
        { id: "m7", name: "m7", workloadId: "erp-app-03", podId: "virt-launcher-erp-app-03", sourceNodeId: "worker-2", phase: "Pending", progress: 0, trigger: "evacuation", startedAtSimSeconds: 11 },
      ],
    });
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const tracker = new GuestVmAnimationTracker();
    tracker.syncSnapshot(snap);
    const frame = tracker.buildFrame(snap, layout);

    expect(frame.beams).toHaveLength(5);
    expect(new Set(frame.beams.map((b) => b.laneIndex)).size).toBe(5);
    const queuedIds = frame.tiles.filter((t) => t.tile.queued).map((t) => t.tile.workloadId).sort();
    expect(queuedIds).toEqual(["ci-runner-01", "erp-app-03"]);
  });

  it("shows padlock badges, hover reasons, red drain-blocked pulsing, and outdated-launcher markers", () => {
    const snap = makeBareMetalClusterSnapshot({ simSeconds: 100 });
    // Mark worker-1 draining (hosts legacy-erp-db with RWO disk + LiveMigrate)
    snap.nodes.find((n) => n.id === "worker-1")!.lifecycle = "draining";
    // Mark worker-4 draining (hosts ml-gpu-01 with evictionStrategy: None — does NOT block drain)
    snap.nodes.find((n) => n.id === "worker-4")!.lifecycle = "draining";
    // Mark both legacy-erp-db and erp-app-01 with outdated virt-launcher
    snap.workloads.find((w) => w.id === "legacy-erp-db")!.vm!.launcherOutdated = true;
    snap.workloads.find((w) => w.id === "erp-app-01")!.vm!.launcherOutdated = true;

    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers);
    const tracker = new GuestVmAnimationTracker();
    tracker.syncSnapshot(snap);
    const frame = tracker.buildFrame(snap, layout);

    const legacyDb = frame.tiles.find((t) => t.tile.workloadId === "legacy-erp-db")!.tile;
    const mlGpu = frame.tiles.find((t) => t.tile.workloadId === "ml-gpu-01")!.tile;
    const erpApp = frame.tiles.find((t) => t.tile.workloadId === "erp-app-01")!.tile;

    // Padlock + drain blocked + outdated can all coexist cleanly
    expect(legacyDb.liveMigratable).toBe(false);
    expect(legacyDb.notMigratableReason).toBe("DisksNotLiveMigratable");
    expect(legacyDb.blockingDrain).toBe(true);
    expect(legacyDb.launcherOutdated).toBe(true);
    expect(legacyDb.tooltipText).toContain("DisksNotLiveMigratable");
    expect(legacyDb.tooltipText).toContain("BLOCKING DRAIN");
    expect(legacyDb.tooltipText).toContain("Outdated virt-launcher");

    // ml-gpu-01 has padlock (HostDeviceNotLiveMigratable), but evictionStrategy None does not block drain
    expect(mlGpu.liveMigratable).toBe(false);
    expect(mlGpu.blockingDrain).toBe(false);
    expect(mlGpu.tooltipText).toContain("HostDeviceNotLiveMigratable");

    // Migratable VM with outdated launcher shows outdated marker without padlock
    expect(erpApp.liveMigratable).toBe(true);
    expect(erpApp.launcherOutdated).toBe(true);
    expect(erpApp.blockingDrain).toBe(false);

    // Explicit drain-blocked event also pulses a VM tile red
    const snapIdle = makeBareMetalClusterSnapshot({ simSeconds: 110 });
    tracker.syncSnapshot(snapIdle);
    tracker.recordDrainBlocked("worker-4", "ml-gpu-01");
    const eventFrame = tracker.buildFrame(snapIdle, layout);
    expect(eventFrame.tiles.find((t) => t.tile.workloadId === "ml-gpu-01")!.tile.blockingDrain).toBe(true);
  });

  it("renders shutdown/stopped dimming, pending placement, and boot-elsewhere spinner + downtime counter without pod-cube flights", () => {
    const layout = computeDatacenterLayout(
      makeBareMetalClusterSnapshot().datacenter.racks,
      makeBareMetalClusterSnapshot().datacenter.servers,
    );
    const tracker = new GuestVmAnimationTracker();
    const podAnim = new SceneAnimationState();

    // t=0: ml-gpu-01 running on worker-4
    const snap0 = makeBareMetalClusterSnapshot({ simSeconds: 0 });
    const targets0 = computeAllPodTargets(snap0, layout);
    podAnim.syncSnapshot(snap0, layout, targets0);
    tracker.syncSnapshot(snap0);

    // t=60: worker-4 drains -> ml-gpu-01 stopped on worker-4
    const snap1 = makeBareMetalClusterSnapshot({ simSeconds: 60 });
    snap1.workloads.find((w) => w.id === "ml-gpu-01")!.vm!.status = "Stopped";
    snap1.pods.find((p) => p.workloadId === "ml-gpu-01")!.phase = "terminating";
    tracker.syncSnapshot(snap1);
    const frame1 = tracker.buildFrame(snap1, layout);
    const stoppedGpu = frame1.tiles.find((t) => t.tile.workloadId === "ml-gpu-01")!.tile;
    expect(stoppedGpu.shutdownState).toBe("stopped");
    expect(stoppedGpu.opacity).toBeLessThan(0.7);
    expect(stoppedGpu.downtimeSeconds).toBe(0);

    // t=90: ml-gpu-01 pending (worker-5 temporarily full)
    const snap2 = makeBareMetalClusterSnapshot({ simSeconds: 90 });
    snap2.workloads.find((w) => w.id === "ml-gpu-01")!.vm!.status = "Starting";
    const gpuPod2 = snap2.pods.find((p) => p.workloadId === "ml-gpu-01")!;
    gpuPod2.nodeId = null;
    gpuPod2.phase = "pending";
    tracker.syncSnapshot(snap2);
    const frame2 = tracker.buildFrame(snap2, layout);
    const pendingGpu = frame2.tiles.find((t) => t.tile.workloadId === "ml-gpu-01")!;
    expect(pendingGpu.onPendingPad).toBe(true);
    expect(pendingGpu.tile.shutdownState).toBe("pending");
    expect(pendingGpu.tile.downtimeSeconds).toBe(30);

    // t=125: ml-gpu-01 scheduled & booting on worker-5; pod-evicted/pod-scheduled events do NOT spawn pod cube flights
    const snap3 = makeBareMetalClusterSnapshot({ simSeconds: 125 });
    snap3.workloads.find((w) => w.id === "ml-gpu-01")!.vm!.status = "Starting";
    const gpuPod3 = snap3.pods.find((p) => p.workloadId === "ml-gpu-01")!;
    gpuPod3.nodeId = "worker-5";
    gpuPod3.phase = "starting";
    const targets3 = computeAllPodTargets(snap3, layout);
    podAnim.handleEvents(
      [
        { type: "pod-evicted", at: 125, podId: "virt-launcher-ml-gpu-01", fromNodeId: "worker-4" },
        { type: "pod-scheduled", at: 125, podId: "virt-launcher-ml-gpu-01", toNodeId: "worker-5" },
      ],
      snap3,
      layout,
    );
    podAnim.syncSnapshot(snap3, layout, targets3);
    const podFrame = podAnim.step(0.05, snap3, targets3);
    expect(podFrame.flightArcs).toHaveLength(0);
    expect(podFrame.pods.some((p) => p.workloadId === "ml-gpu-01")).toBe(false);

    tracker.syncSnapshot(snap3);
    const frame3 = tracker.buildFrame(snap3, layout);
    const bootingGpu = frame3.tiles.find((t) => t.tile.workloadId === "ml-gpu-01")!.tile;
    expect(bootingGpu.nodeId).toBe("worker-5");
    expect(bootingGpu.shutdownState).toBe("booting");
    expect(bootingGpu.downtimeSeconds).toBe(65);
    expect(bootingGpu.tooltipText).toContain("Downtime 1m05s");

    // t=150: ml-gpu-01 back to Running -> clears booting state and downtime
    const snap4 = makeBareMetalClusterSnapshot({ simSeconds: 150 });
    snap4.pods.find((p) => p.workloadId === "ml-gpu-01")!.nodeId = "worker-5";
    tracker.syncSnapshot(snap4);
    const frame4 = tracker.buildFrame(snap4, layout);
    const runningGpu = frame4.tiles.find((t) => t.tile.workloadId === "ml-gpu-01")!.tile;
    expect(runningGpu.shutdownState).toBe("running");
    expect(runningGpu.downtimeSeconds).toBe(0);
    expect(runningGpu.opacity).toBe(1);
  });

  it("resets transient migration and downtime state cleanly on rewind and formats badges accurately", () => {
    expect(formatGuestOsBadge("RHEL 9").label).toBe("RHEL");
    expect(formatGuestOsBadge("Windows Server 2022").label).toBe("WIN");
    expect(formatGuestOsBadge(undefined).label).toBe("VM");
    expect(formatMemoryBadge(64)).toBe("64G");
    expect(formatMemoryBadge(undefined)).toBe("");
    expect(formatDowntimeDuration(45)).toBe("45s");
    expect(formatDowntimeDuration(120)).toBe("2m");
    expect(formatDowntimeDuration(135)).toBe("2m15s");
    expect(classifyMigrationPhase("PreparingTarget")).toBe("active-prep");
    expect(classifyMigrationPhase("Pending")).toBe("queued");
    expect(hasActiveMigrationBeam({
      id: "x",
      name: "x",
      workloadId: "sql-01",
      podId: "p",
      sourceNodeId: "worker-0",
      targetNodeId: "worker-1",
      phase: "TargetReady",
      progress: 0,
      trigger: "evacuation",
      startedAtSimSeconds: 0,
    })).toBe(true);
    expect(isMigrationQueued({
      id: "x",
      name: "x",
      workloadId: "sql-01",
      podId: "p",
      sourceNodeId: "worker-0",
      phase: "Pending",
      progress: 0,
      trigger: "evacuation",
      startedAtSimSeconds: 0,
    })).toBe(true);

    const layout = computeDatacenterLayout(
      makeBareMetalClusterSnapshot().datacenter.racks,
      makeBareMetalClusterSnapshot().datacenter.servers,
    );
    const tracker = new GuestVmAnimationTracker();
    const snap100 = makeBareMetalClusterSnapshot({ simSeconds: 100 });
    snap100.workloads.find((w) => w.id === "ml-gpu-01")!.vm!.status = "Stopped";
    tracker.syncSnapshot(snap100);
    tracker.recordDrainBlocked("worker-1", "legacy-erp-db");

    // Rewind to t=0 clears downtime & drain-block highlights
    const snap0 = makeBareMetalClusterSnapshot({ simSeconds: 0 });
    tracker.syncSnapshot(snap0);
    const frame0 = tracker.buildFrame(snap0, layout);
    expect(frame0.tiles.find((t) => t.tile.workloadId === "legacy-erp-db")!.tile.blockingDrain).toBe(false);
    expect(frame0.tiles.find((t) => t.tile.workloadId === "ml-gpu-01")!.tile.downtimeSeconds).toBe(0);
  });
});
