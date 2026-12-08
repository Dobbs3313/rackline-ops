import { describe, expect, it } from "vitest";
import type { Id, SimEvent } from "../../../core/contracts";
import {
  CF_SELFHEAL_LESSON_CONFIG,
  CF_SELFHEAL_TIMINGS,
  CLOUDFOUNDRY_CELL_FAILURE_LESSON,
} from "../../../lessons/cloudfoundry-cell-failure";
import { createSimulation } from "../../../lessons";
import {
  BOSH_CCK_ERRORS,
  CloudFoundrySelfHealSimulation,
  computeCrashBackoffSeconds,
  instanceMemoryGiB,
} from "./index";

function runToFinishOrDecision(
  sim: CloudFoundrySelfHealSimulation,
  maxSeconds = 3000,
): SimEvent[] {
  const all: SimEvent[] = [];
  let elapsed = 0;
  while (elapsed < maxSeconds) {
    const snap = sim.snapshot();
    if (snap.finished || snap.pendingDecision) break;
    const batch = sim.advance(10);
    all.push(...batch);
    elapsed += 10;
  }
  return all;
}

describe("Lesson 9: Cloud Foundry self-healing on vSphere", () => {
  it("computes exact BBS crash restart backoff (two immediate, then 30 s doubling to 16 min, cap 200)", () => {
    expect(computeCrashBackoffSeconds(1, CF_SELFHEAL_TIMINGS)).toBe(0);
    expect(computeCrashBackoffSeconds(2, CF_SELFHEAL_TIMINGS)).toBe(0);
    // Explicitly NOT three immediate restarts (code does two, facts §2):
    expect(computeCrashBackoffSeconds(3, CF_SELFHEAL_TIMINGS)).toBe(30);
    expect(computeCrashBackoffSeconds(4, CF_SELFHEAL_TIMINGS)).toBe(60);
    expect(computeCrashBackoffSeconds(5, CF_SELFHEAL_TIMINGS)).toBe(120);
    expect(computeCrashBackoffSeconds(6, CF_SELFHEAL_TIMINGS)).toBe(240);
    expect(computeCrashBackoffSeconds(7, CF_SELFHEAL_TIMINGS)).toBe(480);
    expect(computeCrashBackoffSeconds(8, CF_SELFHEAL_TIMINGS)).toBe(960);
    expect(computeCrashBackoffSeconds(15, CF_SELFHEAL_TIMINGS)).toBe(960);
    expect(computeCrashBackoffSeconds(199, CF_SELFHEAL_TIMINGS)).toBe(960);
    expect(computeCrashBackoffSeconds(200, CF_SELFHEAL_TIMINGS)).toBeUndefined();
  });

  it("accounts for +32 MiB container proxy overhead and sizes normal (~38.5%) vs tight (~8.2%) capacity", () => {
    expect(instanceMemoryGiB({ memoryPerReplicaGiB: 1, cpuPerReplica: 1 })).toBeCloseTo(
      1 + 32 / 1024,
      6,
    );

    const normalSnap = createSimulation(
      "cloudfoundry-cell-failure",
      "cell-dies-heals",
      "walkthrough",
      1,
    ).snapshot();
    const normalCells = normalSnap.nodes.filter((n) => n.groupId === "diego_cell");
    const normalTotal = normalCells.reduce((s, n) => s + (n.capacityMemoryGiB ?? 0), 0);
    const normalUsed = normalCells.reduce((s, n) => s + (n.allocatedMemoryGiB ?? 0), 0);
    const normalFreePct = ((normalTotal - normalUsed) / normalTotal) * 100;
    expect(normalFreePct).toBeGreaterThan(35);
    expect(normalFreePct).toBeLessThan(42);

    const tightSnap = createSimulation(
      "cloudfoundry-cell-failure",
      "not-enough-room",
      "walkthrough",
      1,
    ).snapshot();
    const tightCells = tightSnap.nodes.filter((n) => n.groupId === "diego_cell");
    const tightTotal = tightCells.reduce((s, n) => s + (n.capacityMemoryGiB ?? 0), 0);
    const tightUsed = tightCells.reduce((s, n) => s + (n.allocatedMemoryGiB ?? 0), 0);
    const tightFreePct = ((tightTotal - tightUsed) / tightTotal) * 100;
    expect(tightFreePct).toBeGreaterThan(6);
    expect(tightFreePct).toBeLessThan(10);
  });

  it("Scenario 1 (walkthrough + challenge): two-layer timeline, Suspects, HM alert titles, empty recreated cell, no crash events", () => {
    const sim = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "cell-dies-heals",
      "walkthrough",
      1,
    );

    // At t = 10 s: diego_cell/4 dies.
    sim.advance(10);
    let snap = sim.snapshot();
    const deadCell = snap.nodes.find((n) => n.id === "diego_cell-4");
    expect(deadCell?.lifecycle).toBe("failed");
    expect(snap.pods.some((p) => p.suspect)).toBe(false);

    // At t = 25 s (15 s TTL): Locket presence expires; convergence hasn't run yet until t = 30 s.
    sim.advance(15);
    snap = sim.snapshot();
    expect(snap.operationLog?.some((l) => l.text.includes("lock-expired"))).toBe(true);
    expect(snap.pods.some((p) => p.suspect)).toBe(false);

    // At t = 30 s (BBS convergence, 20 s after death): old instances marked Suspect, replacements starting.
    sim.advance(5);
    snap = sim.snapshot();
    const suspects = snap.pods.filter((p) => p.suspect);
    expect(suspects.length).toBe(3);
    const starting = snap.pods.filter((p) => p.phase === "starting");
    expect(starting.length).toBe(3);
    // Multi-instance apps stay available; only single-instance admin-portal dips.
    expect(snap.workloads.find((w) => w.id === "web-store")?.availableReplicas).toBeGreaterThanOrEqual(1);
    expect(snap.workloads.find((w) => w.id === "admin-portal")?.availableReplicas).toBe(0);

    // At t = 55 s (45 s after death): replacements running, Suspects deleted, zero crash events.
    sim.advance(25);
    snap = sim.snapshot();
    expect(snap.pods.filter((p) => p.suspect)).toHaveLength(0);
    expect(snap.workloads.find((w) => w.id === "admin-portal")?.availableReplicas).toBe(1);
    expect(snap.pods.some((p) => p.phase === "crashed")).toBe(false);
    expect(
      snap.operationLog?.some((l) => l.text.includes("audit.app.process.crash")),
    ).toBe(false);

    // At t = 120 s (~2 min after last heartbeat): HM fires `<agent-id> has timed out` (NEVER "Unresponsive agent")
    // and Resurrector starts `scan and fix`.
    sim.advance(65);
    snap = sim.snapshot();
    const alertNames = snap.alerts.map((a) => a.name);
    expect(alertNames.some((n) => n.includes("has timed out"))).toBe(true);
    expect(alertNames.some((n) => n === "Scan unresponsive VMs")).toBe(true);
    expect(alertNames.some((n) => n.toLowerCase().includes("unresponsive agent"))).toBe(false);
    expect(snap.selfHealing?.state).toBe("scanning");

    // Finish walkthrough: diego_cell/4 comes back READY and EMPTY (Diego does not rebalance).
    runToFinishOrDecision(sim, 1000);
    snap = sim.snapshot();
    expect(snap.finished).toBe(true);
    const recreated = snap.nodes.find((n) => n.id === "diego_cell-4");
    expect(recreated?.lifecycle).toBe("ready");
    expect(recreated?.hostServerId).toBe("esxi-b2");
    expect(recreated?.allocatedMemoryGiB).toBe(0);
    expect(snap.pods.filter((p) => p.nodeId === "diego_cell-4")).toHaveLength(0);
    expect(snap.operationLog?.some((l) => l.text.includes("scan and fix complete"))).toBe(true);

    const report = sim.score();
    expect(report.mistakes).toHaveLength(0);
    expect(report.total).toBeGreaterThanOrEqual(95);
    expect(report.debrief.some((d) => d.title.includes("Two-Layer"))).toBe(true);

    // Challenge mode: leaving empty = 0 mistakes; restarting all apps = mistake.
    const ch = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "cell-dies-heals",
      "challenge",
      1,
    );
    runToFinishOrDecision(ch, 1000);
    expect(ch.snapshot().pendingDecision?.id).toBe("s1-empty-cell-rebalance");
    ch.act({ type: "choose", decisionId: "s1-empty-cell-rebalance", optionId: "restart-all-apps" });
    runToFinishOrDecision(ch, 100);
    expect(ch.snapshot().finished).toBe(true);
    expect(ch.score().mistakes).toHaveLength(1);
  });

  it("Scenario 2 (walkthrough + challenge traps): Resurrector off, --auto skips unresponsive agent, Reboot fails, option 4 succeeds", () => {
    // Walkthrough completes cleanly.
    const wt = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "resurrector-off-cck",
      "walkthrough",
      1,
    );
    expect(wt.snapshot().selfHealing?.enabled).toBe(false);
    expect(wt.snapshot().selfHealing?.state).toBe("disabled");
    runToFinishOrDecision(wt, 1000);
    expect(wt.snapshot().finished).toBe(true);
    expect(wt.snapshot().nodes.find((n) => n.id === "diego_cell-4")?.lifecycle).toBe("ready");
    expect(wt.snapshot().operationLog?.some((l) => l.text.includes("unresponsive agent"))).toBe(true);
    expect(wt.snapshot().operationLog?.some((l) => l.text.includes("Succeeded"))).toBe(true);

    // Challenge traps: --auto, Reboot VM, Delete VM reference, then option 4.
    const ch = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "resurrector-off-cck",
      "challenge",
      1,
    );
    runToFinishOrDecision(ch, 300);
    expect(ch.snapshot().pendingDecision?.id).toBe("s2-terminal-cmd");
    expect(ch.snapshot().pendingDecision?.style).toBe("command");

    // Trap 1: bosh cck --auto skips unresponsive agent!
    ch.act({ type: "choose", decisionId: "s2-terminal-cmd", optionId: "cmd-cck-auto" });
    expect(ch.snapshot().nodes.find((n) => n.id === "diego_cell-4")?.lifecycle).toBe("failed");
    expect(ch.score().mistakes).toHaveLength(1);
    expect(ch.snapshot().pendingDecision?.id).toBe("s2-terminal-cmd");

    // Inspect bosh instances (no mistake).
    ch.act({ type: "choose", decisionId: "s2-terminal-cmd", optionId: "cmd-instances" });
    expect(ch.score().mistakes).toHaveLength(1);

    // Run interactive bosh cck.
    ch.act({ type: "choose", decisionId: "s2-terminal-cmd", optionId: "cmd-cck" });
    expect(ch.snapshot().pendingDecision?.id).toBe("s2-cck-resolution");

    // Trap 2: 2: Reboot VM -> Agent still unresponsive after reboot.
    ch.act({ type: "choose", decisionId: "s2-cck-resolution", optionId: "opt-2-reboot" });
    expect(
      ch.snapshot().operationLog?.some((l) =>
        l.text.includes(BOSH_CCK_ERRORS.agentStillUnresponsiveAfterReboot),
      ),
    ).toBe(true);
    expect(ch.score().mistakes).toHaveLength(2);

    // Trap 3: 6: Delete VM reference -> forceful / IP conflict warning.
    ch.act({ type: "choose", decisionId: "s2-cck-resolution", optionId: "opt-6-delete-ref" });
    expect(ch.score().mistakes).toHaveLength(3);

    // Correct fix: 4: Recreate VM and wait for processes to start.
    ch.act({ type: "choose", decisionId: "s2-cck-resolution", optionId: "opt-4-recreate" });
    runToFinishOrDecision(ch, 1000);
    expect(ch.snapshot().finished).toBe(true);
    expect(ch.snapshot().nodes.find((n) => n.id === "diego_cell-4")?.lifecycle).toBe("ready");
    expect(ch.snapshot().pods.filter((p) => p.nodeId === "diego_cell-4")).toHaveLength(0);
  });

  it("Scenario 3 (walkthrough + challenge): tight capacity leaves UNCLAIMED/down, stale-unclaimed auto-places when room returns", () => {
    const wt = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "not-enough-room",
      "walkthrough",
      1,
    );
    wt.advance(35);
    let snap = wt.snapshot();
    const pendingPods = snap.pods.filter((p) => p.phase === "pending");
    expect(pendingPods.length).toBe(3);
    expect(pendingPods.every((p) => p.reason === "insufficient resources: memory")).toBe(true);
    expect(snap.workloads.find((w) => w.id === "admin-portal")?.availableReplicas).toBe(0);
    expect(snap.alerts.some((a) => a.name === "auctioneer.AuctioneerLRPAuctionsFailed")).toBe(true);

    runToFinishOrDecision(wt, 1000);
    snap = wt.snapshot();
    expect(snap.finished).toBe(true);
    expect(snap.pods.filter((p) => p.phase === "pending")).toHaveLength(0);
    expect(snap.workloads.find((w) => w.id === "admin-portal")?.availableReplicas).toBe(1);

    // Challenge: scale-down-reports immediately frees memory so stale-unclaimed places admin-portal fast!
    const ch = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "not-enough-room",
      "challenge",
      1,
    );
    runToFinishOrDecision(ch, 100);
    expect(ch.snapshot().pendingDecision?.id).toBe("s3-capacity-choice");
    ch.act({ type: "choose", decisionId: "s3-capacity-choice", optionId: "scale-down-reports" });
    ch.advance(60);
    expect(ch.snapshot().pods.filter((p) => p.phase === "pending")).toHaveLength(0);
    expect(ch.snapshot().workloads.find((w) => w.id === "admin-portal")?.availableReplicas).toBe(1);
    runToFinishOrDecision(ch, 1000);
    expect(ch.snapshot().finished).toBe(true);
    expect(ch.score().mistakes).toHaveLength(0);
  });

  it("Scenario 4 (no-HA walkthrough + challenge trap + vSphere HA variant): dead ESXi host blocks Resurrector until removed from inventory", () => {
    // Walkthrough (no vSphere HA):
    const wt = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "esxi-host-fails",
      "walkthrough",
      1,
    );
    wt.advance(160);
    let snap = wt.snapshot();
    expect(snap.hostStates?.find((h) => h.serverId === "esxi-b2")?.power).toBe("faulted");
    expect(snap.selfHealing?.state).toBe("blocked");
    expect(snap.operationLog?.some((l) => l.text.includes("Error resolving problem"))).toBe(true);

    runToFinishOrDecision(wt, 1000);
    snap = wt.snapshot();
    expect(snap.finished).toBe(true);
    expect(snap.hostStates?.find((h) => h.serverId === "esxi-b2")?.activity).toBe(
      "removed from inventory",
    );
    // All 4 VMs from esxi-b2 were recreated onto healthy z2 sibling hosts (esxi-b1 / esxi-b3).
    const cell4 = snap.nodes.find((n) => n.id === "diego_cell-4");
    expect(cell4?.lifecycle).toBe("ready");
    expect(["esxi-b1", "esxi-b3"]).toContain(cell4?.hostServerId);

    // Challenge trap: retrying bosh cck without removing host fails & records mistake.
    const chNoHa = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "esxi-host-fails",
      "challenge",
      1,
    );
    runToFinishOrDecision(chNoHa, 20);
    expect(chNoHa.snapshot().pendingDecision?.id).toBe("s4-vsphere-ha-setting");
    chNoHa.act({ type: "choose", decisionId: "s4-vsphere-ha-setting", optionId: "ha-off" });
    runToFinishOrDecision(chNoHa, 300);
    expect(chNoHa.snapshot().pendingDecision?.id).toBe("s4-dead-host-recovery");
    chNoHa.act({ type: "choose", decisionId: "s4-dead-host-recovery", optionId: "retry-cck-now" });
    expect(chNoHa.score().mistakes).toHaveLength(1);
    chNoHa.act({
      type: "choose",
      decisionId: "s4-dead-host-recovery",
      optionId: "remove-host-and-cck",
    });
    runToFinishOrDecision(chNoHa, 1000);
    expect(chNoHa.snapshot().finished).toBe(true);

    // Variant: vSphere HA ON restarts all 4 VMs on esxi-b1/esxi-b3 before BOSH HM timeout fires!
    const haSim = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "esxi-host-fails",
      "walkthrough",
      1,
      { vsphereHa: true },
    );
    haSim.advance(10);
    expect(haSim.snapshot().caption.title).toContain("vSphere HA on");
    runToFinishOrDecision(haSim, 200);
    const haSnap = haSim.snapshot();
    expect(haSnap.finished).toBe(true);
    expect(haSnap.alerts.some((a) => a.name.includes("has timed out"))).toBe(false);
    expect(["esxi-b1", "esxi-b3"]).toContain(
      haSnap.nodes.find((n) => n.id === "diego_cell-4")?.hostServerId,
    );
  });

  it("Scenario 5 (walkthrough + challenge traps): Rack B / z2 dark triggers meltdown (>= 5 & >= 20%), zero recreates, clears at ~25 min", () => {
    const wt = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "az-dark-meltdown",
      "walkthrough",
      1,
    );
    wt.advance(130);
    let snap = wt.snapshot();
    // All 8 displaced app instances fit on z1/z3 (>35% free rule).
    expect(snap.pods.filter((p) => p.phase === "pending")).toHaveLength(0);
    expect(snap.workloads.every((w) => w.availableReplicas >= 1)).toBe(true);
    // Meltdown triggered: 14 of 41 agents = 34% (>= 5 and >= 20%).
    expect(snap.selfHealing?.state).toBe("meltdown");
    expect(snap.selfHealing?.unhealthy).toBe(14);
    expect(snap.selfHealing?.total).toBe(41);
    expect(snap.alerts.some((a) => a.name === "We are in meltdown")).toBe(true);
    // No VM should be recreating during meltdown.
    expect(snap.nodes.some((n) => n.lifecycle === "recreating")).toBe(false);

    // Wait for power restore (~25 min = 1510 s).
    runToFinishOrDecision(wt, 2000);
    snap = wt.snapshot();
    expect(snap.finished).toBe(true);
    expect(snap.selfHealing?.state).toBe("idle");
    expect(snap.alerts.some((a) => a.name === "We are in meltdown")).toBe(false);
    expect(wt.score().mistakes).toHaveLength(0);

    // Challenge trap: trying to bosh cck z2 during meltdown records a mistake.
    const ch = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "az-dark-meltdown",
      "challenge",
      1,
    );
    runToFinishOrDecision(ch, 250);
    expect(ch.snapshot().pendingDecision?.id).toBe("s5-meltdown-response");
    ch.act({ type: "choose", decisionId: "s5-meltdown-response", optionId: "cck-recreate-z2" });
    expect(ch.score().mistakes).toHaveLength(1);
    runToFinishOrDecision(ch, 2000);
    expect(ch.snapshot().finished).toBe(true);
  });

  it("Scenario 6 (walkthrough + challenge traps): app crash backoff, audit.app.process.crash, healthy cells, rollback fixes", () => {
    const wt = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "crashing-app",
      "walkthrough",
      1,
    );
    const events = wt.advance(70);
    expect(events.some((e) => e.type === "pod-crashed")).toBe(true);
    const snap = wt.snapshot();
    const crashedPay = snap.pods.filter((p) => p.workloadId === "payments" && p.phase === "crashed");
    expect(crashedPay.length).toBe(3);
    expect(crashedPay[0]?.crashCount).toBeGreaterThanOrEqual(3);
    expect(crashedPay[0]?.restartAtSimSeconds).toBeGreaterThan(snap.simSeconds);
    // All cells and BOSH VMs stay healthy!
    expect(snap.nodes.every((n) => n.lifecycle === "ready")).toBe(true);
    expect(
      snap.operationLog?.some((l) => l.text.includes("audit.app.process.crash")),
    ).toBe(true);
    expect(
      snap.operationLog?.some((l) => l.text.includes("APP/PROC/WEB: Exited with status 1")),
    ).toBe(true);

    // At t = 155 s (crash #5 -> 120 s backoff), caption stays synced with actual crash count & backoff!
    wt.advance(85);
    const snap5 = wt.snapshot();
    expect(snap5.pods.find((p) => p.id === "payments-0")?.crashCount).toBe(5);
    expect(snap5.caption.title).toContain("crash #5");
    expect(snap5.caption.title).toContain("120 s");

    runToFinishOrDecision(wt, 300);
    expect(wt.snapshot().finished).toBe(true);
    expect(wt.snapshot().workloads.find((w) => w.id === "payments")?.availableReplicas).toBe(3);

    // Challenge traps: bosh cck and cf restart-app-instance record mistakes; rollback succeeds.
    const ch = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "crashing-app",
      "challenge",
      1,
    );
    runToFinishOrDecision(ch, 200);
    expect(ch.snapshot().pendingDecision?.id).toBe("s6-crashing-app-fix");
    ch.act({ type: "choose", decisionId: "s6-crashing-app-fix", optionId: "bosh-cck" });
    ch.act({ type: "choose", decisionId: "s6-crashing-app-fix", optionId: "restart-instance" });
    expect(ch.score().mistakes).toHaveLength(2);
    expect(
      ch.snapshot().operationLog?.some((l) =>
        l.text.includes("Restarting instance 0 of process web of app payments"),
      ),
    ).toBe(true);
    ch.act({ type: "choose", decisionId: "s6-crashing-app-fix", optionId: "rollback-app" });
    runToFinishOrDecision(ch, 100);
    expect(ch.snapshot().finished).toBe(true);
    expect(ch.snapshot().workloads.find((w) => w.id === "payments")?.availableReplicas).toBe(3);
  });

  it("Scenario 7 (walkthrough + challenge): deployment lock blocks Resurrector, Diego still heals, 600 s timeout -> bosh cck -> resume", () => {
    const wt = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "cell-dies-during-apply",
      "walkthrough",
      1,
    );
    wt.advance(130);
    let snap = wt.snapshot();
    // HM skipped locked deployment and Resurrector is blocked.
    expect(snap.selfHealing?.state).toBe("blocked");
    expect(
      snap.operationLog?.some((l) =>
        l.text.includes(
          `Skipping analyzing agents for locked deployment ${CF_SELFHEAL_LESSON_CONFIG.deploymentName}`,
        ),
      ),
    ).toBe(true);
    expect(
      snap.operationLog?.some((l) => l.text.includes(BOSH_CCK_ERRORS.deploymentLock)),
    ).toBe(true);
    // Diego still healed diego_cell/7's apps while locked!
    expect(snap.pods.filter((p) => p.suspect)).toHaveLength(0);
    expect(snap.workloads.every((w) => w.availableReplicas >= 1)).toBe(true);

    runToFinishOrDecision(wt, 2500);
    snap = wt.snapshot();
    expect(snap.finished).toBe(true);
    expect(
      snap.operationLog?.some((l) => l.text.includes("Timed out pinging VM")),
    ).toBe(true);
    expect(
      snap.nodes.filter((n) => n.groupId === "diego_cell").every((n) => n.lifecycle === "ready"),
    ).toBe(true);

    // Challenge trap: forcing / --auto records mistake; cck-then-apply finishes cleanly.
    const ch = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "cell-dies-during-apply",
      "challenge",
      1,
    );
    runToFinishOrDecision(ch, 1500);
    expect(ch.snapshot().pendingDecision?.id).toBe("s7-locked-deploy-recovery");
    ch.act({ type: "choose", decisionId: "s7-locked-deploy-recovery", optionId: "cancel-and-force" });
    expect(ch.score().mistakes).toHaveLength(1);
    ch.act({ type: "choose", decisionId: "s7-locked-deploy-recovery", optionId: "cck-then-apply" });
    runToFinishOrDecision(ch, 1500);
    expect(ch.snapshot().finished).toBe(true);
  });

  it("Scenario 8 (walkthrough + challenge): bad night with Resurrector off, tight capacity, then crashing app", () => {
    const wt = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "bad-night-challenge",
      "walkthrough",
      1,
    );
    runToFinishOrDecision(wt, 1500);
    expect(wt.snapshot().finished).toBe(true);
    expect(wt.score().mistakes).toHaveLength(0);

    // Challenge mode: diagnose both incidents and avoid traps.
    const ch = new CloudFoundrySelfHealSimulation(
      CLOUDFOUNDRY_CELL_FAILURE_LESSON,
      "bad-night-challenge",
      "challenge",
      1,
    );
    runToFinishOrDecision(ch, 300);
    expect(ch.snapshot().pendingDecision?.id).toBe("s8-incident1-cmd");
    expect(ch.snapshot().pendingDecision?.style).toBe("command");
    // Trap: --auto
    ch.act({ type: "choose", decisionId: "s8-incident1-cmd", optionId: "cmd-bosh-cck-auto" });
    expect(ch.score().mistakes).toHaveLength(1);
    // Diagnose & fix Incident 1
    ch.act({ type: "choose", decisionId: "s8-incident1-cmd", optionId: "cmd-bosh-instances" });
    ch.act({ type: "choose", decisionId: "s8-incident1-cmd", optionId: "cmd-bosh-cck" });
    expect(ch.snapshot().pendingDecision?.id).toBe("s8-cck-resolution");
    ch.act({ type: "choose", decisionId: "s8-cck-resolution", optionId: "opt-4-recreate" });

    // Wait for cell recreate + stale-unclaimed placement + Incident 2 crash loop.
    runToFinishOrDecision(ch, 1000);
    expect(ch.snapshot().pendingDecision?.id).toBe("s8-incident2-cmd");
    // Trap: bosh cck on an app crash
    ch.act({ type: "choose", decisionId: "s8-incident2-cmd", optionId: "cmd-bosh-cck-wrong" });
    expect(ch.score().mistakes).toHaveLength(2);
    // Diagnose & fix Incident 2
    ch.act({ type: "choose", decisionId: "s8-incident2-cmd", optionId: "cmd-cf-events-pay" });
    ch.act({ type: "choose", decisionId: "s8-incident2-cmd", optionId: "cmd-rollback-payments" });
    runToFinishOrDecision(ch, 200);
    expect(ch.snapshot().finished).toBe(true);
    expect(ch.snapshot().workloads.every((w) => w.availableReplicas >= 1)).toBe(true);
  });

  it("supports nextStep() and guarantees zero HM 'Unresponsive agent' alerts across all 8 walkthrough scenarios", () => {
    const scenarioIds: Id[] = CLOUDFOUNDRY_CELL_FAILURE_LESSON.scenarios.map((s) => s.id);
    expect(scenarioIds).toHaveLength(8);

    for (const id of scenarioIds) {
      const sim = createSimulation(
        "cloudfoundry-cell-failure",
        id,
        "walkthrough",
        42,
      ) as CloudFoundrySelfHealSimulation;

      // Exercise nextStep() once on each scenario.
      const stepEvents = sim.nextStep();
      expect(stepEvents.length).toBeGreaterThan(0);

      runToFinishOrDecision(sim, 3000);
      const snap = sim.snapshot();
      expect(snap.finished, `walkthrough ${id} should finish`).toBe(true);
      const report = sim.score();
      expect(report.mistakes, `walkthrough ${id} should have 0 mistakes`).toHaveLength(0);
      expect(report.total, `walkthrough ${id} should score high`).toBeGreaterThanOrEqual(90);

      // Verify no HM alert is ever titled "Unresponsive agent".
      const alertsEntry = report.debrief.find((d) => d.title === "Alerts Fired");
      expect(alertsEntry?.body.toLowerCase()).not.toContain("unresponsive agent");
    }
  });
});
