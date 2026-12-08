import { describe, expect, it } from "vitest";
import type { DiskLayout } from "./contracts";
import {
  formatPgStateString,
  StorageEngine,
  type StorageEngineConfig,
  type StorageFailureDomain,
  type StorageOsdSpec,
} from "./storage";

function buildTestConfig(overrides: Partial<StorageEngineConfig> = {}): StorageEngineConfig {
  const workers: { nodeId: string; rackId: string }[] = [
    { nodeId: "worker-0", rackId: "rack-a" },
    { nodeId: "worker-1", rackId: "rack-a" },
    { nodeId: "worker-2", rackId: "rack-b" },
    { nodeId: "worker-3", rackId: "rack-b" },
    { nodeId: "worker-4", rackId: "rack-c" },
    { nodeId: "worker-5", rackId: "rack-c" },
  ];

  const osds: StorageOsdSpec[] = [];
  const disks: DiskLayout[] = [];
  let osdId = 0;
  for (const w of workers) {
    for (let bay = 0; bay < 2; bay++) {
      const diskId = `disk-${w.nodeId}-${bay}`;
      disks.push({
        id: diskId,
        serverId: w.nodeId,
        bay,
        sizeTiB: 3.49,
        model: "3.84 TB NVMe",
      });
      osds.push({
        id: osdId++,
        diskId,
        nodeId: w.nodeId,
        rackId: w.rackId,
        capacityTiB: 3.49,
        devicePath: `/dev/nvme${bay}n1`,
        deviceClass: "ssd",
      });
    }
  }

  return {
    seed: 42,
    failureDomain: "rack",
    size: 3,
    minSize: 2,
    ratios: { nearfull: 0.75, backfillfull: 0.8, full: 0.85 },
    initialUsageFraction: 0.45,
    backfillRateMiBPerSec: 400,
    maxBackfillsPerOsd: 1,
    maxActiveRecoveriesPerOsd: 10,
    downOutIntervalSeconds: 600,
    downOutCheckIntervalSeconds: 5,
    downOutSubtreeLimit: "rack",
    minInRatio: 0.75,
    avgObjectSizeMiB: 4,
    pools: [
      { id: 1, name: "ocs-storagecluster-cephblockpool", pgCount: 128, weight: 0.7 },
      { id: 2, name: "ocs-storagecluster-cephfilesystem-data0", pgCount: 32, weight: 0.2 },
      { id: 3, name: "ocs-storagecluster-cephfilesystem-metadata", pgCount: 25, weight: 0.1 },
    ],
    osds,
    disks,
    ...overrides,
  };
}

describe("core/storage engine", () => {
  it("formats PG state strings strictly in Ceph's canonical order", () => {
    expect(
      formatPgStateString(["backfilling", "remapped", "degraded", "undersized", "active"]),
    ).toBe("active+undersized+degraded+remapped+backfilling");
    expect(formatPgStateString(["peered", "degraded", "undersized"])).toBe(
      "undersized+degraded+peered",
    );
    expect(
      formatPgStateString(["backfill_toofull", "remapped", "degraded", "undersized", "active"]),
    ).toBe("active+undersized+degraded+remapped+backfill_toofull");
  });

  it("places exactly one copy per rack across all 185 PGs in rack failure domain", () => {
    const engine = new StorageEngine(buildTestConfig());
    const pgs = engine.getPlacementGroups();
    expect(pgs).toHaveLength(185);
    expect(engine.areAllPgsClean()).toBe(true);

    for (const pg of pgs) {
      expect(pg.acting).toHaveLength(3);
      const racks = new Set(pg.acting.map((id) => engine.getOsd(id)!.rackId));
      expect(racks.size).toBe(3);
      expect(pg.stateString).toBe("active+clean");
    }

    const usage = engine.getClusterUsage();
    expect(usage.totalTiB).toBeCloseTo(12 * 3.49, 1);
    expect(usage.usedTiB / usage.totalTiB).toBeCloseTo(0.45, 2);
  });

  it("remaps a dead disk strictly within its same rack after 600s and backfills to active+clean", () => {
    const engine = new StorageEngine(buildTestConfig());
    const initialRackAandCByPg = new Map(
      engine.getPlacementGroups().map((pg) => [
        pg.id,
        pg.acting.filter((id) => engine.getOsd(id)!.rackId !== "rack-b"),
      ]),
    );

    engine.failDisk("disk-worker-3-1", 60); // osd.7 in rack-b
    const osd7 = engine.getOsd(7)!;
    expect(osd7.up).toBe(false);
    expect(osd7.in).toBe(true);
    expect(engine.getMinActingCopies()).toBe(2);

    // At 595 s down (simSeconds = 655), still in (not yet 600 s).
    let t = 60;
    for (; t < 655; t += 5) {
      engine.step(5, t + 5);
    }
    expect(engine.getOsd(7)!.in).toBe(true);

    // At 600 s down (simSeconds = 660), auto-out triggers!
    const outStep = engine.step(5, 660);
    expect(outStep.events.some((e) => e.type === "osd-auto-out" && e.osdId === 7)).toBe(true);
    expect(engine.getOsd(7)!.in).toBe(false);

    // Every remapped target MUST be another OSD in rack-b (osd.4, osd.5, or osd.6), never rack-a or rack-c.
    for (const pg of engine.getPlacementGroups()) {
      for (const tid of pg.remappedTargets) {
        expect(engine.getOsd(tid)!.rackId).toBe("rack-b");
        expect(tid).not.toBe(7);
      }
      // Rack A and Rack C copies never moved.
      const rackAandCNow = pg.crushTarget.filter((id) => engine.getOsd(id)!.rackId !== "rack-b");
      expect(rackAandCNow).toEqual(initialRackAandCByPg.get(pg.id));
    }

    // Step until backfill completes (should take ~1 hour at 400 MiB/s for ~1.5 TiB).
    let sawFlows = false;
    let simTime = 660;
    let maxConcurrentBackfillsOnOsd4 = 0;
    for (let i = 0; i < 1200; i++) {
      simTime += 5;
      const res = engine.step(5, simTime);
      if (res.flows.length > 0) sawFlows = true;
      const bfOn4 = engine
        .getPlacementGroups()
        .filter((pg) => pg.backfillTargetOsdId === 4 || pg.backfillSourceOsdId === 4).length;
      if (bfOn4 > maxConcurrentBackfillsOnOsd4) maxConcurrentBackfillsOnOsd4 = bfOn4;
      if (engine.areAllPgsClean()) break;
    }

    expect(sawFlows).toBe(true);
    expect(maxConcurrentBackfillsOnOsd4).toBeLessThanOrEqual(1); // osd_max_backfills = 1
    expect(engine.areAllPgsClean()).toBe(true);
    const backfillDuration = simTime - 660;
    expect(backfillDuration).toBeGreaterThan(2000); // > 33 min
    expect(backfillDuration).toBeLessThan(6000); // < 100 min (~65 min expected)
  });

  it("never auto-outs an entire rack (subtree limit) and honors noout flags", () => {
    const engine = new StorageEngine(buildTestConfig());

    // Take all 4 OSDs in rack-c down (osd.8, 9, 10, 11).
    for (const id of [8, 9, 10, 11]) {
      engine.markOsdDown(id, 10);
    }

    // Advance 20 minutes (1200 s): NONE of rack-c's OSDs may be auto-out.
    for (let t = 10; t < 1210; t += 10) {
      const res = engine.step(10, t + 10);
      expect(res.events.some((e) => e.type === "osd-auto-out")).toBe(false);
    }
    for (const id of [8, 9, 10, 11]) {
      expect(engine.getOsd(id)!.in).toBe(true);
    }

    // Test bucket noout on a single down OSD in rack-b.
    const engine2 = new StorageEngine(buildTestConfig());
    engine2.setBucketFlag("rack-b", "noout");
    engine2.markOsdDown(7, 0);
    for (let t = 0; t < 900; t += 10) {
      engine2.step(10, t + 10);
    }
    expect(engine2.getOsd(7)!.in).toBe(true);
  });

  it("DOES auto-out a whole host when its rack still has another up host", () => {
    const engine = new StorageEngine(buildTestConfig());
    engine.markOsdDown(6, 0);
    engine.markOsdDown(7, 0);

    for (let t = 0; t < 610; t += 5) {
      engine.step(5, t + 5);
    }
    expect(engine.getOsd(6)!.in).toBe(false);
    expect(engine.getOsd(7)!.in).toBe(false);
  });

  it("hits backfill_toofull at 80% and stops client writes at 85% full", () => {
    const engine = new StorageEngine(
      buildTestConfig({ initialUsageFraction: 0.68 }),
    );
    engine.failDisk("disk-worker-0-1", 0); // osd.1 in rack-a
    engine.markOsdOut(1, 600);

    // Run backfill until it stalls on backfill_toofull.
    let sawBackfillToofull = false;
    let t = 600;
    for (let i = 0; i < 600; i++) {
      t += 10;
      engine.step(10, t);
      if (engine.getPlacementGroups().some((pg) => pg.stateFlags.includes("backfill_toofull"))) {
        sawBackfillToofull = true;
        break;
      }
    }
    expect(sawBackfillToofull).toBe(true);
    expect(engine.isAnyOsdFull()).toBe(false);

    // Apply client writes until an OSD crosses 85% full.
    let blocked = false;
    for (let i = 0; i < 60; i++) {
      t += 30;
      const ok = engine.applyClientWrites(0.08, t);
      if (!ok || engine.isAnyOsdFull()) {
        blocked = true;
        break;
      }
    }
    expect(blocked).toBe(true);
    expect(engine.isAnyOsdFull()).toBe(true);
    expect(engine.arePgsBlocked(["1.0"])).toBe(true);
  });

  it("produces peered/inactive PGs under host failure domain when Rack C goes dark", () => {
    const engine = new StorageEngine(
      buildTestConfig({ failureDomain: "host" as StorageFailureDomain }),
    );

    // Take Rack C (worker-4, worker-5 -> osd.8..11) down.
    for (const id of [8, 9, 10, 11]) {
      engine.markOsdDown(id, 30);
    }
    engine.step(5, 35);

    const inactivePgs = engine
      .getPlacementGroups()
      .filter((pg) => !pg.stateFlags.includes("active"));
    expect(inactivePgs.length).toBeGreaterThan(15);
    expect(inactivePgs.some((pg) => pg.stateString === "undersized+degraded+peered")).toBe(true);
  });
});
