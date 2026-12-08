import { describe, expect, it } from "vitest";
import type { Id, SimEvent } from "../../../core/contracts";
import { StorageEngine } from "../../../core/storage";
import {
  buildStorageDisksAndOsds,
  CEPH_DEFAULTS,
  ODF_FULL_RATIOS,
  STORAGE_DISK_FAILURE_LESSON,
  STORAGE_LESSON_SETTINGS,
  STORAGE_POOLS,
} from "../../../lessons/storage-disk-failure";
import {
  buildHealthChecks,
  formatCephHealthDetail,
  formatCephOsdTree,
  formatCephStatusOutput,
  formatOcGetCephCluster,
  formatOcGetStorageCluster,
} from "./outputFormatters";
import { RookPdbController } from "./rookPdb";
import { OpenShiftStorageSimulation } from "./simulation";

function runSim(
  sim: OpenShiftStorageSimulation,
  choose: (decisionId: Id, optionIds: Id[]) => Id = (_id, opts) => opts[0]!,
  maxSteps = 800,
): {
  events: SimEvent[];
  decisions: Id[];
  snapshotsCount: number;
} {
  const events: SimEvent[] = [];
  const decisions: Id[] = [];
  let snapshotsCount = 0;

  for (let i = 0; i < maxSteps; i++) {
    const snap = sim.snapshot();
    snapshotsCount++;
    if (snap.finished) break;

    if (snap.pendingDecision) {
      const dec = snap.pendingDecision;
      decisions.push(dec.id);
      const chosen = choose(
        dec.id,
        dec.options.map((o) => o.id),
      );
      events.push(...sim.act({ type: "choose", decisionId: dec.id, optionId: chosen }));
      continue;
    }

    const evs = sim.nextStep();
    events.push(...evs);
    if (evs.length === 0 && !sim.snapshot().pendingDecision && !sim.snapshot().finished) {
      events.push(...sim.advance(60));
    }
  }

  return { events, decisions, snapshotsCount };
}

function makeFreshEngine(failureDomain: "rack" | "host" = "rack"): StorageEngine {
  const { disks, osds } = buildStorageDisksAndOsds();
  return new StorageEngine({
    seed: 7,
    failureDomain,
    size: CEPH_DEFAULTS.size,
    minSize: CEPH_DEFAULTS.minSize,
    ratios: { ...ODF_FULL_RATIOS },
    initialUsageFraction: STORAGE_LESSON_SETTINGS.initialUsageFraction,
    backfillRateMiBPerSec: STORAGE_LESSON_SETTINGS.backfillRateMiBPerSec,
    maxBackfillsPerOsd: CEPH_DEFAULTS.maxBackfillsPerOsd,
    maxActiveRecoveriesPerOsd: CEPH_DEFAULTS.maxActiveRecoveriesPerOsd,
    downOutIntervalSeconds: CEPH_DEFAULTS.downOutIntervalSeconds,
    downOutCheckIntervalSeconds: CEPH_DEFAULTS.downOutCheckIntervalSeconds,
    downOutSubtreeLimit: CEPH_DEFAULTS.downOutSubtreeLimit,
    minInRatio: CEPH_DEFAULTS.minInRatio,
    avgObjectSizeMiB: STORAGE_LESSON_SETTINGS.avgObjectSizeMiB,
    pools: STORAGE_POOLS,
    osds,
    disks,
  });
}

describe("ODF output formatters & verbatim facts compliance", () => {
  it("formats ceph -s, ceph health detail, ceph osd tree, and oc get tables strictly per facts §4 & §7", () => {
    const engine = makeFreshEngine("rack");
    engine.failDisk("disk-worker-3-1", 60);
    engine.setClusterFlag("noout");
    engine.step(5, 130);

    const monitors = [
      { name: "a", nodeId: "worker-0", rank: 0, inQuorum: true },
      { name: "b", nodeId: "worker-2", rank: 1, inQuorum: true },
      { name: "c", nodeId: "worker-4", rank: 2, inQuorum: true },
    ];
    const { health, checks } = buildHealthChecks({ engine, monitors, simSeconds: 130 });
    expect(health).toBe("HEALTH_WARN");
    // Checks sorted strictly by code!
    const codes = checks.map((c) => c.code);
    expect(codes).toEqual([...codes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(codes).toContain("OSD_DOWN");
    expect(codes).toContain("OSDMAP_FLAGS");
    expect(codes).toContain("PG_DEGRADED");

    const osdDown = checks.find((c) => c.code === "OSD_DOWN")!;
    expect(osdDown.summary).toBe("1 osds down");
    expect(osdDown.detail).toContain("osd.7 (root=default,rack=rack-b,host=worker-3) is down");

    const statusLines = formatCephStatusOutput({
      engine,
      health,
      checks,
      monitors,
      simSeconds: 130,
      recoveryBytesPerSec: 0,
      recoveryObjectsPerSec: 0,
    });
    expect(statusLines).toContain(" "); // section separator is one space
    expect(statusLines).toContain("    id:     <fsid>");
    expect(statusLines).toContain("         flags noout"); // 9-space indent
    expect(statusLines.some((l) => l.includes("pools:   12 pools, 185 pgs"))).toBe(true);
    // Must never contain Ceph version strings or mds/rgw unconfirmed daemon lines.
    const joinedStatus = statusLines.join("\n");
    expect(joinedStatus).not.toMatch(/Tentacle|v20\.2|mds:|rgw:|volumes:/i);

    const detailLines = formatCephHealthDetail(health, checks);
    expect(detailLines[0]).toMatch(/^HEALTH_WARN /);
    expect(detailLines.some((l) => l.startsWith("[WRN] OSD_DOWN: 1 osds down"))).toBe(true);
    expect(detailLines.some((l) => l === "    osd.7 (root=default,rack=rack-b,host=worker-3) is down")).toBe(true);

    const treeRack = formatCephOsdTree(engine.getOsds(), "rack").join("\n");
    expect(treeRack).toContain("rack rack-b");
    expect(treeRack).toContain("3.49000");

    const hostEngine = makeFreshEngine("host");
    const treeHost = formatCephOsdTree(hostEngine.getOsds(), "host").join("\n");
    expect(treeHost).not.toContain("rack rack-");
    expect(treeHost).toContain("host worker-0");

    const scOut = formatOcGetStorageCluster().join("\n");
    expect(scOut).toContain("NAME");
    expect(scOut).toContain("ocs-storagecluster");
    expect(scOut).toContain("Ready");
    expect(scOut).toContain("4.22.0");

    const ccOut = formatOcGetCephCluster("HEALTH_WARN").join("\n");
    expect(ccOut).toContain("ocs-storagecluster-cephcluster");
    expect(ccOut).toContain("/var/lib/rook");
    expect(ccOut).toContain("<fsid>");
  });

  it("reconciles Rook PDBs for a failed disk in Rack B (blocks Racks A and C, does NOT set noout)", () => {
    const engine = makeFreshEngine("rack");
    const rook = new RookPdbController({
      failureDomainType: "rack",
      allFailureDomains: ["rack-a", "rack-b", "rack-c"],
    });
    engine.failDisk("disk-worker-3-1", 60);
    const out = rook.reconcile({
      engine,
      unschedulableNodeIds: new Set(),
      simSeconds: 60,
    });
    expect(rook.getBlockingPdbForDomain("rack-a")).toBe("rook-ceph-osd-rack-rack-a");
    expect(rook.getBlockingPdbForDomain("rack-c")).toBe("rook-ceph-osd-rack-rack-c");
    expect(rook.getBlockingPdbForDomain("rack-b")).toBeUndefined();
    // Plain disk failure (no unschedulable node) must NOT set noout!
    expect(engine.getBucketFlags()).toHaveLength(0);
    expect(out.logs.some((l) => l.includes('creating temporary blocking pdb "rook-ceph-osd-rack-rack-a"'))).toBe(true);
  });
});

describe("Lesson 8 (OpenShiftStorageSimulation) — all 8 scenarios", () => {
  it("Scenario 1 (one-disk-dies): exact 5m CephOSDDown, 10m auto-out, 11m DiskUnavailable, NEVER DiskNotResponding, HEALTH_OK", () => {
    const sim = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "one-disk-dies",
      "walkthrough",
      1,
    );
    const { events } = runSim(sim);
    const finalSnap = sim.snapshot();
    expect(finalSnap.finished).toBe(true);
    expect(finalSnap.storage?.health).toBe("HEALTH_OK");
    expect(finalSnap.storage?.ratios).toEqual({ nearfull: 0.75, backfillfull: 0.8, full: 0.85 });
    expect(finalSnap.datacenter.disks).toHaveLength(12);
    expect(finalSnap.datacenter.networkDevices).toHaveLength(13);

    // Dead disk still in bay after backfill finishes.
    const disk7 = finalSnap.storage?.disks.find((d) => d.id === "disk-worker-3-1");
    expect(disk7?.health).toBe("failed");

    // Verify exact alert timeline.
    const alertEvents = events.filter((e) => e.type === "alert-fired");
    const osdDownAlert = alertEvents.find((e) => e.alert.name === "CephOSDDown");
    const diskUnavailAlert = alertEvents.find((e) => e.alert.name === "CephOSDDiskUnavailable");
    const notRespondingAlert = alertEvents.find((e) => e.alert.name === "CephOSDDiskNotResponding");

    expect(osdDownAlert).toBeDefined();
    expect(osdDownAlert!.at).toBe(360); // 60s failure + 300s (5m)
    expect(diskUnavailAlert).toBeDefined();
    expect(diskUnavailAlert!.at).toBe(720); // 660s auto-out + 60s (1m)
    expect(notRespondingAlert).toBeUndefined(); // MUST NOT fire on plain disk failure!

    // Verbatim auto-out log line present.
    const logText = (finalSnap.operationLog ?? []).map((l) => l.text).join("\n");
    expect(logText).toContain("Marking osd.7 out (has been down for 600 seconds)");
    expect(logText).not.toContain("oc rsh deploy/rook-ceph-tools");

    // Apps stayed 100% available.
    const score = sim.score();
    expect(score.total).toBe(100);
    for (const avail of Object.values(score.availabilityByWorkload)) {
      expect(avail).toBe(1);
    }
  });

  it("Scenario 1 challenge traps: rebooting worker-3 and setting noout are caught and scored", () => {
    const simReboot = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "one-disk-dies",
      "challenge",
      1,
    );
    runSim(simReboot, () => "reboot-worker-3");
    expect(simReboot.snapshot().finished).toBe(true);
    expect(simReboot.score().mistakes).toHaveLength(1);
    expect(simReboot.score().mistakes[0]!.note).toMatch(/Rebooted worker-3/i);

    const simNoout = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "one-disk-dies",
      "challenge",
      1,
    );
    const { events } = runSim(simNoout, (decId) =>
      decId === "s1-disk-failed-action" ? "set-noout" : "unset-noout",
    );
    expect(simNoout.snapshot().finished).toBe(true);
    expect(simNoout.score().mistakes).toHaveLength(1);
    // With noout set past 15m, CephOSDDiskNotResponding DOES fire!
    expect(
      events.some((e) => e.type === "alert-fired" && e.alert.name === "CephOSDDiskNotResponding"),
    ).toBe(true);
  });

  it("Scenario 2 (replace-disk): full hands-on command picker & all 3 real wrong-pick outputs", () => {
    // 1. Happy path
    const simHappy = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "replace-disk",
      "challenge",
      1,
    );
    const { events: happyEvents, decisions } = runSim(simHappy);
    expect(decisions).toEqual([
      "s2-step1-inspect",
      "s2-step2-scale-down",
      "s2-step3-removal-job",
      "s2-step4-delete-pv",
      "s2-step5-scale-up",
    ]);
    const finalSnap = simHappy.snapshot();
    expect(finalSnap.finished).toBe(true);
    expect(finalSnap.storage?.health).toBe("HEALTH_OK");
    expect(finalSnap.storage?.osds.filter((o) => o.up && o.in)).toHaveLength(12);
    expect(simHappy.score().total).toBe(100);

    // Verify disk-status progression: removed -> new -> ok
    const diskEvents = happyEvents
      .filter((e) => e.type === "disk-status" && e.diskId === "disk-worker-3-1")
      .map((e) => (e.type === "disk-status" ? e.health : ""));
    expect(diskEvents).toEqual(["removed", "new", "ok"]);

    const logText = (finalSnap.operationLog ?? []).map((l) => l.text).join("\n");
    expect(logText).toContain("completed removal of OSD 7");
    expect(logText).toContain("oc rsh -n openshift-storage $TOOLS_POD");
    expect(logText).not.toContain("oc rsh deploy/rook-ceph-tools");

    // 2. Test all 3 traps!
    const simTraps = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "replace-disk",
      "challenge",
      1,
    );
    const triedTraps = new Set<string>();
    runSim(simTraps, (decId, opts) => {
      if (decId === "s2-step1-inspect" && !triedTraps.has("t1")) {
        triedTraps.add("t1");
        return "remove-healthy-trap";
      }
      if (decId === "s2-step3-removal-job" && !triedTraps.has("t2")) {
        triedTraps.add("t2");
        return "run-removal-multi-rack";
      }
      if (decId === "s2-step5-scale-up" && !triedTraps.has("t3")) {
        triedTraps.add("t3");
        return "forget-scale-up-trap";
      }
      return opts[0]!;
    });
    expect(simTraps.snapshot().finished).toBe(true);
    expect(simTraps.score().mistakes).toHaveLength(3);
    const trapLogs = (simTraps.snapshot().operationLog ?? []).map((l) => l.text).join("\n");
    expect(trapLogs).toContain("osd.6 is healthy. It cannot be removed unless it is 'down'");
    expect(trapLogs).toContain("osd.7 is NOT ok to destroy, retrying in 15s until success");
  });

  it("Scenario 3 (whole-server-fails): noout saves Rack B; letting rebalance triggers NearFull & CriticallyFull", () => {
    // Challenge right path: set noout
    const simRight = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "whole-server-fails",
      "challenge",
      1,
    );
    const { events: rightEvents } = runSim(simRight, () => "set-noout");
    expect(simRight.snapshot().finished).toBe(true);
    expect(simRight.score().mistakes).toHaveLength(0);
    expect(
      rightEvents.some((e) => e.type === "alert-fired" && e.alert.name === "CephOSDNearFull"),
    ).toBe(false);
    expect(
      rightEvents.some((e) => e.type === "alert-fired" && e.alert.name === "CephNodeDown"),
    ).toBe(true);

    // Walkthrough / wrong path: let it auto-out at 10m -> worker-2 climbs past 75% and 80%
    const simWrong = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "whole-server-fails",
      "challenge",
      1,
    );
    const { events: wrongEvents } = runSim(simWrong, () => "let-rebalance");
    expect(simWrong.snapshot().finished).toBe(true);
    expect(simWrong.score().mistakes).toHaveLength(1);
    expect(
      wrongEvents.some((e) => e.type === "alert-fired" && e.alert.name === "CephOSDNearFull"),
    ).toBe(true);
    expect(
      wrongEvents.some((e) => e.type === "alert-fired" && e.alert.name === "CephOSDCriticallyFull"),
    ).toBe(true);
  });

  it("Scenario 4 (whole-rack-dark): rack subtree limit prevents auto-out, apps keep working, MonQuorumAtRisk at 15m", () => {
    const sim = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "whole-rack-dark",
      "challenge",
      1,
    );
    let sawRackDownCheck = false;
    let sawMonDownCheck = false;
    let sawStorageBlocked = false;
    let osdOutDuringRackOutage = false;

    const events: SimEvent[] = [];
    for (let i = 0; i < 600; i++) {
      const snap = sim.snapshot();
      if (snap.finished) break;
      if (snap.storage?.checks.some((c) => c.code === "OSD_RACK_DOWN")) sawRackDownCheck = true;
      if (snap.storage?.checks.some((c) => c.code === "MON_DOWN")) sawMonDownCheck = true;
      if (snap.workloads.some((w) => w.storageBlocked)) sawStorageBlocked = true;
      if (snap.simSeconds > 700 && snap.simSeconds < 1200) {
        if (snap.storage?.osds.some((o) => [8, 9, 10, 11].includes(o.id) && !o.in)) {
          osdOutDuringRackOutage = true;
        }
      }
      if (snap.pendingDecision) {
        events.push(
          ...sim.act({
            type: "choose",
            decisionId: snap.pendingDecision.id,
            optionId: "wait-for-rack-power",
          }),
        );
      } else {
        events.push(...sim.nextStep());
      }
    }

    expect(sim.snapshot().finished).toBe(true);
    expect(sawRackDownCheck).toBe(true);
    expect(sawMonDownCheck).toBe(true);
    expect(sawStorageBlocked).toBe(false); // 2 copies remain -> apps never block!
    expect(osdOutDuringRackOutage).toBe(false); // rack subtree limit held!
    expect(
      events.some((e) => e.type === "alert-fired" && e.alert.name === "CephMonQuorumAtRisk"),
    ).toBe(true);
    expect(sim.score().total).toBe(100);

    // Challenge trap: manually marking Rack C out records a mistake
    const simTrap = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "whole-rack-dark",
      "challenge",
      1,
    );
    runSim(simTrap, () => "force-mark-out");
    expect(simTrap.snapshot().finished).toBe(true);
    expect(simTrap.score().mistakes).toHaveLength(1);
  });

  it("Scenario 5 (second-failure-degraded): rebooting worker-4 freezes postgres & orders-db; holding avoids outage", () => {
    // Walkthrough demonstrates the freeze (storageBlocked, SLOW_OPS, PG_AVAILABILITY)
    const simWalk = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "second-failure-degraded",
      "walkthrough",
      1,
    );
    let sawPostgresBlocked = false;
    let sawOrdersDbBlocked = false;
    let sawSlowOps = false;
    let sawPgAvail = false;

    for (let i = 0; i < 1200; i++) {
      const snap = simWalk.snapshot();
      if (snap.finished) break;
      const pg = snap.workloads.find((w) => w.id === "postgres");
      const odb = snap.workloads.find((w) => w.id === "orders-db");
      if (pg?.storageBlocked && pg.availableReplicas === 0) sawPostgresBlocked = true;
      if (odb?.storageBlocked && odb.availableReplicas === 0) sawOrdersDbBlocked = true;
      if (snap.storage?.checks.some((c) => c.code === "SLOW_OPS")) sawSlowOps = true;
      if (snap.storage?.checks.some((c) => c.code === "PG_AVAILABILITY")) sawPgAvail = true;
      simWalk.nextStep();
    }

    expect(simWalk.snapshot().finished).toBe(true);
    expect(sawPostgresBlocked).toBe(true);
    expect(sawOrdersDbBlocked).toBe(true);
    expect(sawSlowOps).toBe(true);
    expect(sawPgAvail).toBe(true);

    // Challenge right path: hold until HEALTH_OK -> zero blocked I/O, score 100!
    const simRight = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "second-failure-degraded",
      "challenge",
      1,
    );
    let blockedOnRight = false;
    for (let i = 0; i < 1200; i++) {
      const snap = simRight.snapshot();
      if (snap.finished) break;
      if (snap.workloads.some((w) => w.storageBlocked)) blockedOnRight = true;
      if (snap.pendingDecision) {
        simRight.act({
          type: "choose",
          decisionId: snap.pendingDecision.id,
          optionId: "hold-until-clean",
        });
      } else {
        simRight.nextStep();
      }
    }
    expect(simRight.snapshot().finished).toBe(true);
    expect(blockedOnRight).toBe(false);
    expect(simRight.score().total).toBe(100);
  });

  it("Scenario 6 (console-default-host): failureDomain host causes Rack C outage to freeze volumes", () => {
    const sim = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "console-default-host",
      "challenge",
      1,
    );
    expect(sim.snapshot().storage?.failureDomain).toBe("host");

    let sawFrozenVolume = false;
    let sawPeeredPg = false;
    for (let i = 0; i < 600; i++) {
      const snap = sim.snapshot();
      if (snap.finished) break;
      if (snap.workloads.some((w) => w.storageBlocked)) sawFrozenVolume = true;
      if (snap.storage?.pgStates.some((p) => p.state.includes("peered"))) sawPeeredPg = true;
      if (snap.pendingDecision) {
        sim.act({
          type: "choose",
          decisionId: snap.pendingDecision.id,
          optionId: "rebuild-with-rack-labels",
        });
      } else {
        sim.nextStep();
      }
    }

    expect(sim.snapshot().finished).toBe(true);
    expect(sawFrozenVolume).toBe(true);
    expect(sawPeeredPg).toBe(true);
    expect(sim.score().total).toBe(100);

    // Trap: patching flexibleScaling in-place records mistake
    const simTrap = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "console-default-host",
      "challenge",
      1,
    );
    runSim(simTrap, () => "patch-flexible-scaling");
    expect(simTrap.score().mistakes).toHaveLength(1);
  });

  it("Scenario 7 (running-out-of-room): hits 75% nearfull, 80% backfill_toofull, 85% OSD_FULL/ReadOnly, recovers on +1 disk/rack", () => {
    const sim = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "running-out-of-room",
      "challenge",
      1,
    );
    let sawBackfillToofull = false;
    let sawOsdFullErr = false;
    let sawReadOnlyAlert = false;
    const triedTraps = new Set<string>();

    for (let i = 0; i < 1200; i++) {
      const snap = sim.snapshot();
      if (snap.finished) break;
      if (snap.storage?.pgStates.some((p) => p.state.includes("backfill_toofull"))) {
        sawBackfillToofull = true;
      }
      if (snap.storage?.health === "HEALTH_ERR" && snap.storage.checks.some((c) => c.code === "OSD_FULL")) {
        sawOsdFullErr = true;
      }
      if (snap.alerts.some((a) => a.name === "CephClusterReadOnly")) {
        sawReadOnlyAlert = true;
      }
      if (snap.pendingDecision) {
        let pick = "add-one-disk-per-rack";
        if (!triedTraps.has("mark-out")) {
          triedTraps.add("mark-out");
          pick = "mark-full-osds-out";
        } else if (!triedTraps.has("ignore")) {
          triedTraps.add("ignore");
          pick = "ignore-and-wait";
        }
        sim.act({ type: "choose", decisionId: snap.pendingDecision.id, optionId: pick });
      } else {
        sim.nextStep();
      }
    }

    const endSnap = sim.snapshot();
    expect(endSnap.finished).toBe(true);
    expect(sawBackfillToofull).toBe(true);
    expect(sawOsdFullErr).toBe(true);
    expect(sawReadOnlyAlert).toBe(true);
    expect(endSnap.storage?.health).toBe("HEALTH_OK");
    expect(endSnap.datacenter.disks).toHaveLength(15); // +3 disks (1 per rack)
    expect(sim.score().mistakes).toHaveLength(2);
    expect(sim.score().total).toBeLessThan(100);

    // Optimal 0-mistake challenge run scores 100/100 (unavoidable pre-decision OSD_FULL exempted)
    const simOptimal = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "running-out-of-room",
      "challenge",
      1,
    );
    runSim(simOptimal, () => "add-one-disk-per-rack");
    expect(simOptimal.snapshot().finished).toBe(true);
    expect(simOptimal.score().mistakes).toHaveLength(0);
    expect(simOptimal.score().total).toBe(100);
  });

  it("Scenario 8 (update-meets-ceph): Rook sets rack noout + blocking PDBs, holds worker-2 drain, restores PDB on active+clean", () => {
    // 1. Challenge right path
    const simRight = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "update-meets-ceph",
      "challenge",
      1,
    );
    let sawBucketNoout = false;
    let sawDrainBlocked = false;

    const events: SimEvent[] = [];
    for (let i = 0; i < 1200; i++) {
      const snap = simRight.snapshot();
      if (snap.finished) break;
      if (snap.storage?.bucketFlags?.some((bf) => bf.bucket === "rack-a" && bf.flags.includes("noout"))) {
        sawBucketNoout = true;
      }
      if (snap.pendingDecision) {
        events.push(
          ...simRight.act({
            type: "choose",
            decisionId: snap.pendingDecision.id,
            optionId: "wait-for-rook",
          }),
        );
      } else {
        const evs = simRight.nextStep();
        if (evs.some((e) => e.type === "drain-blocked" && e.nodeId === "worker-2")) {
          sawDrainBlocked = true;
        }
        events.push(...evs);
      }
    }

    const endSnap = simRight.snapshot();
    expect(endSnap.finished).toBe(true);
    expect(sawBucketNoout).toBe(true);
    expect(sawDrainBlocked).toBe(true);
    expect(endSnap.nodes.every((n) => n.version === "4.22.24")).toBe(true);
    expect(endSnap.storage?.health).toBe("HEALTH_OK");
    expect(simRight.score().total).toBe(100);

    const logText = (endSnap.operationLog ?? []).map((l) => l.text).join("\n");
    expect(logText).toContain("all PGs are active+clean. Restoring default OSD pdb settings");
    expect(logText).toContain("Cannot evict pod as it would violate the pod's disruption budget.");

    // 2. Challenge trap: deleting Rook's blocking PDB drops PGs below min_size & blocks I/O!
    const simDeletePdb = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "update-meets-ceph",
      "challenge",
      1,
    );
    let sawBlockedAfterDelete = false;
    for (let i = 0; i < 1200; i++) {
      const snap = simDeletePdb.snapshot();
      if (snap.finished) break;
      if (snap.workloads.some((w) => w.storageBlocked)) sawBlockedAfterDelete = true;
      if (snap.pendingDecision) {
        simDeletePdb.act({
          type: "choose",
          decisionId: snap.pendingDecision.id,
          optionId: "delete-blocking-pdb",
        });
      } else {
        simDeletePdb.nextStep();
      }
    }
    expect(simDeletePdb.snapshot().finished).toBe(true);
    expect(sawBlockedAfterDelete).toBe(true);
    expect(simDeletePdb.score().mistakes).toHaveLength(1);

    // 3. Challenge trap: raising maxUnavailable to 3 records mistake
    const simRaiseMax = new OpenShiftStorageSimulation(
      STORAGE_DISK_FAILURE_LESSON,
      "update-meets-ceph",
      "challenge",
      1,
    );
    runSim(simRaiseMax, () => "raise-max-unavailable");
    expect(simRaiseMax.snapshot().finished).toBe(true);
    expect(simRaiseMax.score().mistakes).toHaveLength(1);
  });

  it("completes all 8 scenarios cleanly in walkthrough mode", () => {
    for (const sc of STORAGE_DISK_FAILURE_LESSON.scenarios) {
      const sim = new OpenShiftStorageSimulation(
        STORAGE_DISK_FAILURE_LESSON,
        sc.id,
        "walkthrough",
        42,
      );
      runSim(sim);
      const snap = sim.snapshot();
      expect(snap.finished, `walkthrough scenario ${sc.id} did not finish`).toBe(true);
      expect(snap.storage?.health, `walkthrough scenario ${sc.id} did not end HEALTH_OK`).toBe(
        "HEALTH_OK",
      );
    }
  });
});
