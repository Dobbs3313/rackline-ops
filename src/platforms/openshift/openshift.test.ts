import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, SimEvent, Simulation } from "../../core/contracts";
import { createSimulation, LESSONS } from "../../lessons";
import { OPENSHIFT_UPGRADE_LESSON } from "../../lessons/openshift-upgrade";
import { OpenShiftSimulation } from "./simulation";

function runUntilStop(
  sim: Simulation,
  maxSeconds = 30_000,
  step = 60,
): { events: SimEvent[]; snapshots: ClusterSnapshot[] } {
  const events: SimEvent[] = [];
  const snapshots: ClusterSnapshot[] = [sim.snapshot()];
  let elapsed = 0;

  while (elapsed < maxSeconds) {
    const snap = sim.snapshot();
    if (snap.finished || snap.stalled || snap.pendingDecision) break;
    const batch = sim.advance(step);
    events.push(...batch);
    snapshots.push(sim.snapshot());
    elapsed += step;
  }

  return { events, snapshots };
}

/** Checks that every pod-evicted event respected the workload's PDB right before eviction. */
function assertNoPdbViolations(simFactory: () => Simulation, actions: Array<() => void> = []): void {
  const sim = simFactory();
  let actionIdx = 0;

  for (let i = 0; i < 600; i++) {
    const snap = sim.snapshot();
    if (snap.finished) break;
    if (snap.pendingDecision && actionIdx < actions.length) {
      actions[actionIdx]!();
      actionIdx++;
      continue;
    }
    if (snap.stalled || snap.pendingDecision) break;

    const before = sim.snapshot();
    const events = sim.advance(30);
    for (const ev of events) {
      if (ev.type !== "pod-evicted") continue;
      const pod = before.pods.find((p) => p.id === ev.podId);
      if (!pod) continue;
      const wl = before.workloads.find((w) => w.id === pod.workloadId);
      if (!wl?.disruption) continue;
      if (wl.disruption.kind === "minAvailable") {
        expect(wl.availableReplicas).toBeGreaterThanOrEqual(wl.disruption.value);
      } else {
        expect(wl.availableReplicas).toBeGreaterThanOrEqual(wl.replicas - wl.disruption.value);
      }
    }
  }
}

describe("OpenShiftSimulation", () => {
  it("completes scenario 1 happy path with all nodes updated, all pods running, and deterministic seed", () => {
    const simA = createSimulation("openshift-upgrade", "happy-path", "walkthrough", 123);
    const simB = createSimulation("openshift-upgrade", "happy-path", "walkthrough", 123);

    const runA = runUntilStop(simA, 25_000, 30);
    const runB = runUntilStop(simB, 25_000, 30);
    const finalA = simA.snapshot();
    const finalB = simB.snapshot();

    expect(finalA.finished).toBe(true);
    expect(finalA.stalled).toBe(false);
    expect(finalA.clusterVersion).toBe("4.22.24");
    expect(finalA.overallProgress).toBe(1);

    for (const node of finalA.nodes) {
      expect(node.version).toBe("4.22.24");
      expect(node.lifecycle).toBe("ready");
    }
    for (const pod of finalA.pods) {
      expect(pod.phase).toBe("running");
      expect(pod.nodeId).not.toBeNull();
    }
    for (const op of finalA.components) {
      expect(op.version).toBe("4.22.24");
      expect(op.available).toBe(true);
      expect(op.progressing).toBe(false);
      expect(op.degraded).toBe(false);
    }

    // Determinism across matching seeds.
    expect(runA.events).toEqual(runB.events);
    expect(finalA.simSeconds).toBe(finalB.simSeconds);

    // Control-plane nodes update strictly one at a time.
    for (const snap of runA.snapshots) {
      const updatingMasters = snap.nodes.filter(
        (n) => n.role === "control-plane" && n.lifecycle !== "ready",
      );
      expect(updatingMasters.length).toBeLessThanOrEqual(1);
    }

    // Master and worker pools progress concurrently.
    const concurrentMasterAndWorker = runA.snapshots.some((snap) => {
      const masterBusy = snap.nodes.some(
        (n) => n.role === "control-plane" && n.lifecycle !== "ready",
      );
      const workerBusy = snap.nodes.some((n) => n.role === "worker" && n.lifecycle !== "ready");
      return masterBusy && workerBusy;
    });
    expect(concurrentMasterAndWorker).toBe(true);

    // ClusterVersion completes before the last worker finishes.
    const cvCompletedSnap = runA.snapshots.find((s) => s.clusterVersion === "4.22.24");
    expect(cvCompletedSnap).toBeDefined();
    expect(cvCompletedSnap!.finished).toBe(false);
    const unfinishedWorkersAtCvComplete = cvCompletedSnap!.nodes.filter(
      (n) => n.role === "worker" && n.version !== "4.22.24",
    );
    expect(unfinishedWorkersAtCvComplete.length).toBeGreaterThan(0);

    // Worker nodes update oldest first (worker-0..worker-5).
    const workerStartOrder = runA.events
      .filter(
        (e): e is Extract<SimEvent, { type: "node-lifecycle" }> =>
          e.type === "node-lifecycle" &&
          e.to === "cordoned" &&
          e.nodeId.startsWith("worker-"),
      )
      .map((e) => e.nodeId);
    expect(workerStartOrder).toEqual([
      "worker-0",
      "worker-1",
      "worker-2",
      "worker-3",
      "worker-4",
      "worker-5",
    ]);

    // machine-config completes after earlier runlevel operators.
    const opOrder = runA.events
      .filter((e): e is Extract<SimEvent, { type: "component-updated" }> => e.type === "component-updated")
      .map((e) => e.componentId);
    expect(opOrder.indexOf("config-operator")).toBeLessThan(opOrder.indexOf("kube-apiserver"));
    expect(opOrder.indexOf("kube-apiserver")).toBeLessThan(opOrder.indexOf("network"));
    expect(opOrder.indexOf("network")).toBeLessThan(opOrder.indexOf("machine-config"));
    expect(opOrder[opOrder.length - 1]).toBe("machine-config");
  });

  it("never violates a PodDisruptionBudget on any eviction", () => {
    assertNoPdbViolations(() =>
      createSimulation("openshift-upgrade", "happy-path", "walkthrough", 7),
    );
    assertNoPdbViolations(() =>
      createSimulation("openshift-upgrade", "faster-rollout", "walkthrough", 7),
    );
  });

  it("stalls scenario 2 on PDB, progresses masters, fires MCCDrainError at 1h, and compares fixes", () => {
    const simScale = createSimulation("openshift-upgrade", "pdb-blocks-drain", "walkthrough", 10);
    runUntilStop(simScale, 5_000, 15);
    expect(simScale.snapshot().pendingDecision?.id).toBe("precheck-pdb-risk");
    simScale.act({ type: "choose", decisionId: "precheck-pdb-risk", optionId: "proceed-anyway" });

    const run = runUntilStop(simScale, 25_000, 15);
    const stalledSnap = simScale.snapshot();

    expect(stalledSnap.stalled).toBe(true);
    expect(stalledSnap.finished).toBe(false);
    expect(stalledSnap.pendingDecision?.id).toBe("resolve-pdb-drain");

    // Master pool continued and completed ClusterVersion while worker-0 was blocked.
    expect(stalledSnap.clusterVersion).toBe("4.22.24");
    expect(
      stalledSnap.nodes
        .filter((n) => n.role === "control-plane")
        .every((n) => n.version === "4.22.24" && n.lifecycle === "ready"),
    ).toBe(true);

    // Worker pool is Degraded and MCCDrainError fired exactly 1 hour after drain started.
    const drainStartEv = run.events.find(
      (e): e is Extract<SimEvent, { type: "node-lifecycle" }> =>
        e.type === "node-lifecycle" && e.nodeId === "worker-0" && e.to === "draining",
    );
    const mccAlertEv = run.events.find(
      (e): e is Extract<SimEvent, { type: "alert-fired" }> =>
        e.type === "alert-fired" && e.alert.name === "MCCDrainError",
    );
    expect(drainStartEv).toBeDefined();
    expect(mccAlertEv).toBeDefined();
    expect(mccAlertEv!.at - drainStartEv!.at).toBe(3600);
    expect(mccAlertEv!.alert.message).toContain("1h0m0s");
    expect(stalledSnap.alerts.some((a) => a.name === "PodDisruptionBudgetAtLimit")).toBe(true);
    expect(stalledSnap.alerts.some((a) => a.name === "PodDisruptionBudgetLimit")).toBe(false);
    expect(stalledSnap.groups.find((g) => g.id === "worker")?.degradedCount).toBe(1);

    // Advancing further while stalled makes zero progress.
    expect(simScale.advance(600)).toEqual([]);

    // Fix 1: Scale postgres to 2 -> zero outage, 100% postgres availability, finishes cleanly.
    simScale.act({ type: "choose", decisionId: "resolve-pdb-drain", optionId: "scale-postgres-2" });
    runUntilStop(simScale, 25_000, 30);
    const afterScale = simScale.snapshot();
    expect(afterScale.finished).toBe(true);
    expect(afterScale.alerts).toHaveLength(0);
    const scaleScore = simScale.score();
    expect(scaleScore.availabilityByWorkload["postgres"]).toBe(1);
    expect(scaleScore.sloMet["postgres"]).toBe(true);

    // Fix 2: Relax PDB to minAvailable 0 -> finishes, but causes brief postgres outage & lower score.
    const simRelax = createSimulation("openshift-upgrade", "pdb-blocks-drain", "walkthrough", 10);
    runUntilStop(simRelax, 5_000, 15);
    simRelax.act({ type: "choose", decisionId: "precheck-pdb-risk", optionId: "proceed-anyway" });
    runUntilStop(simRelax, 25_000, 15);
    simRelax.act({ type: "choose", decisionId: "resolve-pdb-drain", optionId: "relax-pdb-0" });
    runUntilStop(simRelax, 25_000, 30);
    expect(simRelax.snapshot().finished).toBe(true);
    const relaxScore = simRelax.score();
    expect(relaxScore.availabilityByWorkload["postgres"]).toBeLessThan(1);
    expect(relaxScore.sloMet["postgres"]).toBe(false);
    expect(relaxScore.total).toBeLessThan(scaleScore.total);
  });

  it("produces Pending pods in scenario 3 when spare worker capacity is exhausted", () => {
    const sim = createSimulation("openshift-upgrade", "insufficient-capacity", "walkthrough", 5);
    const run = runUntilStop(sim, 30_000, 10);

    const pendingEvents = run.events.filter((e) => e.type === "pod-pending");
    expect(pendingEvents.length).toBeGreaterThan(0);

    const sawPendingInSnapshot = run.snapshots.some((s) =>
      s.pods.some((p) => p.phase === "pending" && p.nodeId === null),
    );
    expect(sawPendingInSnapshot).toBe(true);

    // Eventually completes with all pods Running once rebooted workers rejoin.
    const end = sim.snapshot();
    expect(end.finished).toBe(true);
    expect(end.pods.every((p) => p.phase === "running")).toBe(true);
  });

  it("halts the worker pool on hardware fault in scenario 4 and resumes on remediation", () => {
    const sim = createSimulation("openshift-upgrade", "node-reboot-failure", "walkthrough", 11);
    runUntilStop(sim, 25_000, 30);

    const halted = sim.snapshot();
    expect(halted.stalled).toBe(true);
    expect(halted.finished).toBe(false);
    expect(halted.nodes.find((n) => n.id === "worker-1")?.lifecycle).toBe("failed");
    expect(halted.nodes.find((n) => n.id === "worker-1")?.power).toBe("faulted");
    expect(halted.nodes.find((n) => n.id === "worker-1")?.healthLed).toBe("red");
    expect(halted.groups.find((g) => g.id === "worker")?.degradedCount).toBe(1);
    // Remaining workers never started while halted.
    expect(halted.nodes.find((n) => n.id === "worker-2")?.version).toBe("4.21.0");
    expect(halted.nodes.find((n) => n.id === "worker-5")?.version).toBe("4.21.0");
    expect(halted.pendingDecision?.id).toBe("recover-failed-node");

    sim.act({
      type: "choose",
      decisionId: "recover-failed-node",
      optionId: "replace-hardware-and-rejoin",
    });
    runUntilStop(sim, 25_000, 30);
    const recovered = sim.snapshot();
    expect(recovered.finished).toBe(true);
    expect(recovered.nodes.every((n) => n.version === "4.22.24" && n.lifecycle === "ready")).toBe(
      true,
    );
  });

  it("completes scenario 5 faster with worker maxUnavailable=2 than scenario 1", () => {
    const sim1 = createSimulation("openshift-upgrade", "happy-path", "walkthrough", 21);
    const sim5 = createSimulation("openshift-upgrade", "faster-rollout", "walkthrough", 21);

    const run1 = runUntilStop(sim1, 25_000, 15);
    const run5 = runUntilStop(sim5, 25_000, 15);

    expect(sim1.snapshot().finished).toBe(true);
    expect(sim5.snapshot().finished).toBe(true);
    expect(sim5.snapshot().simSeconds).toBeLessThan(sim1.snapshot().simSeconds);

    // Verify 2 workers ran concurrently during scenario 5.
    const twoWorkersAtOnce = run5.snapshots.some(
      (s) => s.nodes.filter((n) => n.role === "worker" && n.lifecycle !== "ready").length === 2,
    );
    expect(twoWorkersAtOnce).toBe(true);
    // And in scenario 1, at most 1 worker ran at a time.
    const oneWorkerAtATime = run1.snapshots.every(
      (s) => s.nodes.filter((n) => n.role === "worker" && n.lifecycle !== "ready").length <= 1,
    );
    expect(oneWorkerAtATime).toBe(true);
  });

  it("updates worker-canary while main worker pool is paused in scenario 6", () => {
    const sim = createSimulation("openshift-upgrade", "canary-pool", "walkthrough", 31);
    const run = runUntilStop(sim, 25_000, 30);

    // Canary worker-0 reaches 4.22.24 while worker-1..worker-5 are still paused on 4.21.0.
    const canaryUpdatedWhilePaused = run.snapshots.some((s) => {
      const worker0Done = s.nodes.find((n) => n.id === "worker-0")?.version === "4.22.24";
      const workerPool = s.groups.find((g) => g.id === "worker");
      const othersOld = s.nodes
        .filter((n) => n.groupId === "worker")
        .every((n) => n.version === "4.21.0");
      return worker0Done && Boolean(workerPool?.paused) && othersOld;
    });
    expect(canaryUpdatedWhilePaused).toBe(true);

    const end = sim.snapshot();
    expect(end.finished).toBe(true);
    expect(end.nodes.every((n) => n.version === "4.22.24")).toBe(true);
  });

  it("performs Control Plane Only 4.20 -> 4.21 -> 4.22 then single worker reboot in scenario 6b", () => {
    const sim = createSimulation("openshift-upgrade", "control-plane-only", "walkthrough", 41);
    const run = runUntilStop(sim, 40_000, 30);

    // Workers remain on 4.20.0 when control plane hits 4.21.0 AND when control plane hits 4.22.24.
    const cpAt421WorkersAt420 = run.snapshots.some(
      (s) =>
        s.clusterVersion === "4.21.0" &&
        s.nodes.filter((n) => n.role === "worker").every((n) => n.version === "4.20.0"),
    );
    const cpAt422WorkersStillAt420 = run.snapshots.some(
      (s) =>
        s.clusterVersion === "4.22.24" &&
        s.nodes.filter((n) => n.role === "worker").every((n) => n.version === "4.20.0"),
    );
    expect(cpAt421WorkersAt420).toBe(true);
    expect(cpAt422WorkersStillAt420).toBe(true);

    // Each worker emits ONLY ONE node-version event straight to 4.22.24 (never 4.21.0).
    const workerVersionEvents = run.events.filter(
      (e): e is Extract<SimEvent, { type: "node-version" }> =>
        e.type === "node-version" && e.nodeId.startsWith("worker-"),
    );
    expect(workerVersionEvents).toHaveLength(6);
    expect(workerVersionEvents.every((e) => e.version === "4.22.24")).toBe(true);

    expect(sim.snapshot().finished).toBe(true);
  });

  it("rejects minor-version skips (ClusterVersionGiantHop) and unsafe master=3 in challenge mode", () => {
    const sim = createSimulation("openshift-upgrade", "happy-path", "challenge", 99);
    const initial = sim.snapshot();
    expect(initial.pendingDecision?.id).toBe("select-target-version");

    // Attempt minor-version skip (4.21 -> 4.23).
    const skipEvents = sim.act({
      type: "choose",
      decisionId: "select-target-version",
      optionId: "target-4.23.0-skip",
    });
    expect(
      skipEvents.some(
        (e) => e.type === "alert-fired" && e.alert.name === "ClusterVersionGiantHop",
      ),
    ).toBe(true);
    const afterSkip = sim.snapshot();
    expect(afterSkip.currentPhaseId).toBe("pre-checks");
    expect(afterSkip.pendingDecision?.id).toBe("select-target-version");
    expect(afterSkip.caption.title).toContain("ClusterVersionGiantHop");
    expect(sim.score().mistakes).toHaveLength(1);

    // Now pick valid target 4.22.24 -> moves to rollout configuration decision.
    sim.act({
      type: "choose",
      decisionId: "select-target-version",
      optionId: "target-4.22.24",
    });
    expect(sim.snapshot().pendingDecision?.id).toBe("configure-rollout");

    // Attempt unsafe master maxUnavailable=3 -> rejected with mistake.
    sim.act({
      type: "choose",
      decisionId: "configure-rollout",
      optionId: "master-3",
    });
    expect(sim.snapshot().pendingDecision?.id).toBe("configure-rollout");
    expect(sim.score().mistakes).toHaveLength(2);

    // Choose safe worker-1 -> rollout runs to completion and debrief includes decisions.
    sim.act({
      type: "choose",
      decisionId: "configure-rollout",
      optionId: "worker-1",
    });
    runUntilStop(sim, 25_000, 30);
    expect(sim.snapshot().finished).toBe(true);
    const report = sim.score();
    expect(report.mistakes).toHaveLength(2);
    expect(report.total).toBeLessThan(100);
    expect(report.debrief.some((d) => d.body.includes("ClusterVersionGiantHop"))).toBe(true);
  });

  it("blocks pre-checks when Upgradeable=False or pool is paused unexpectedly", () => {
    const upgradeableBlocked = new OpenShiftSimulation(
      OPENSHIFT_UPGRADE_LESSON,
      "happy-path",
      "walkthrough",
      1,
      { upgradeableFalseOperators: ["etcd"] },
    );
    const ev1 = upgradeableBlocked.advance(10);
    expect(
      ev1.some((e) => e.type === "alert-fired" && e.alert.name === "ClusterNotUpgradeable"),
    ).toBe(true);
    expect(upgradeableBlocked.snapshot().stalled).toBe(true);

    const pausedLesson = {
      ...OPENSHIFT_UPGRADE_LESSON,
      cluster: {
        ...OPENSHIFT_UPGRADE_LESSON.cluster,
        groups: OPENSHIFT_UPGRADE_LESSON.cluster.groups.map((g) =>
          g.id === "worker" ? { ...g, paused: true } : g,
        ),
      },
    };
    const pausedBlocked = new OpenShiftSimulation(pausedLesson, "happy-path", "walkthrough", 1);
    const ev2 = pausedBlocked.advance(10);
    expect(
      ev2.some((e) => e.type === "alert-fired" && e.alert.name === "MachineConfigPoolPaused"),
    ).toBe(true);
    expect(pausedBlocked.snapshot().stalled).toBe(true);
  });

  it("supports presenter nextStep() stepping from start to finish on happy path", () => {
    const sim = createSimulation("openshift-upgrade", "happy-path", "walkthrough", 1);
    let steps = 0;
    while (!sim.snapshot().finished && steps < 300) {
      const ev = sim.nextStep();
      expect(ev.length).toBeGreaterThan(0);
      steps++;
    }
    expect(sim.snapshot().finished).toBe(true);
    expect(steps).toBeLessThan(200);

    // Scenario 2 reaches pre-check PDB decision, then 1h MCCDrainError decision cleanly via nextStep().
    const sim2 = createSimulation("openshift-upgrade", "pdb-blocks-drain", "walkthrough", 2);
    let steps2 = 0;
    while (!sim2.snapshot().stalled && !sim2.snapshot().finished && steps2 < 300) {
      const ev = sim2.nextStep();
      if (ev.length === 0) break;
      steps2++;
    }
    expect(sim2.snapshot().stalled).toBe(true);
    expect(sim2.snapshot().pendingDecision?.id).toBe("precheck-pdb-risk");

    sim2.act({ type: "choose", decisionId: "precheck-pdb-risk", optionId: "proceed-anyway" });
    while (!sim2.snapshot().stalled && !sim2.snapshot().finished && steps2 < 300) {
      const ev = sim2.nextStep();
      if (ev.length === 0) break;
      steps2++;
    }
    expect(sim2.snapshot().stalled).toBe(true);
    expect(sim2.snapshot().pendingDecision?.id).toBe("resolve-pdb-drain");
  });

  it("exposes lesson metadata cleanly via LESSONS", () => {
    expect(LESSONS[0]?.id).toBe("openshift-upgrade");
    expect(LESSONS[0]?.available).toBe(true);
  });

  it("handles challenge decisions across scenarios 3, 4, 6, and 6b", () => {
    // Scenario 3 challenge: scaling down reports-batch resolves capacity shortage cleanly.
    const sim3 = createSimulation("openshift-upgrade", "insufficient-capacity", "challenge", 12);
    sim3.act({ type: "choose", decisionId: "select-target-version", optionId: "target-4.22.24" });
    runUntilStop(sim3, 25_000, 10);
    expect(sim3.snapshot().pendingDecision?.id).toBe("resolve-capacity-shortage");
    sim3.act({
      type: "choose",
      decisionId: "resolve-capacity-shortage",
      optionId: "scale-down-batch",
    });
    runUntilStop(sim3, 25_000, 30);
    expect(sim3.snapshot().finished).toBe(true);
    expect(sim3.score().mistakes).toHaveLength(0);

    // Scenario 4 challenge: force-uncordon-failed is rejected with mistake; hardware replace succeeds.
    const sim4 = createSimulation("openshift-upgrade", "node-reboot-failure", "challenge", 14);
    sim4.act({ type: "choose", decisionId: "select-target-version", optionId: "target-4.22.24" });
    runUntilStop(sim4, 25_000, 30);
    expect(sim4.snapshot().pendingDecision?.id).toBe("recover-failed-node");
    sim4.act({
      type: "choose",
      decisionId: "recover-failed-node",
      optionId: "force-uncordon-failed",
    });
    expect(sim4.snapshot().pendingDecision?.id).toBe("recover-failed-node");
    expect(sim4.score().mistakes).toHaveLength(1);
    sim4.act({
      type: "choose",
      decisionId: "recover-failed-node",
      optionId: "replace-hardware-and-rejoin",
    });
    runUntilStop(sim4, 25_000, 30);
    expect(sim4.snapshot().finished).toBe(true);

    // Scenario 6 challenge: keeping workers paused indefinitely warns and records mistake.
    const sim6 = createSimulation("openshift-upgrade", "canary-pool", "challenge", 16);
    sim6.act({ type: "choose", decisionId: "select-target-version", optionId: "target-4.22.24" });
    runUntilStop(sim6, 25_000, 30);
    expect(sim6.snapshot().pendingDecision?.id).toBe("unpause-worker-pool");
    sim6.act({
      type: "choose",
      decisionId: "unpause-worker-pool",
      optionId: "keep-paused-forever",
    });
    expect(sim6.snapshot().pendingDecision?.id).toBe("unpause-worker-pool");
    expect(sim6.score().mistakes).toHaveLength(1);
    sim6.act({ type: "choose", decisionId: "unpause-worker-pool", optionId: "unpause-workers" });
    runUntilStop(sim6, 25_000, 30);
    expect(sim6.snapshot().finished).toBe(true);

    // Scenario 6b challenge: reject minor skip 4.20 -> 4.22.24, then complete hop1 -> hop2 -> workers.
    const sim6b = createSimulation("openshift-upgrade", "control-plane-only", "challenge", 18);
    sim6b.act({
      type: "choose",
      decisionId: "select-target-version",
      optionId: "hop1-4.22.24-skip",
    });
    expect(sim6b.score().mistakes).toHaveLength(1);
    sim6b.act({ type: "choose", decisionId: "select-target-version", optionId: "hop1-4.21.0" });
    runUntilStop(sim6b, 25_000, 30);
    expect(sim6b.snapshot().pendingDecision?.id).toBe("eus-hop-transition");
    sim6b.act({
      type: "choose",
      decisionId: "eus-hop-transition",
      optionId: "upgrade-cp-to-4.22",
    });
    runUntilStop(sim6b, 25_000, 30);
    expect(sim6b.snapshot().pendingDecision?.id).toBe("unpause-workers-final");
    sim6b.act({
      type: "choose",
      decisionId: "unpause-workers-final",
      optionId: "unpause-workers-to-4.22",
    });
    runUntilStop(sim6b, 25_000, 30);
    expect(sim6b.snapshot().finished).toBe(true);
    expect(sim6b.snapshot().nodes.every((n) => n.version === "4.22.24")).toBe(true);
  });

  it("fires PodDisruptionBudgetAtLimit at t=0 and never fires PodDisruptionBudgetLimit in scenario 2", () => {
    for (const mode of ["walkthrough", "challenge"] as const) {
      const sim = createSimulation("openshift-upgrade", "pdb-blocks-drain", mode, 7);
      const t0 = sim.snapshot();
      const atLimit = t0.alerts.find((a) => a.name === "PodDisruptionBudgetAtLimit");
      expect(atLimit).toBeDefined();
      expect(atLimit!.severity).toBe("warning");
      expect(atLimit!.firedAtSimSeconds).toBeLessThanOrEqual(0);
      expect(atLimit!.message).toMatch(/postgres/i);
      expect(atLimit!.message).toMatch(/hours/i);
      expect(t0.alerts.some((a) => a.name === "PodDisruptionBudgetLimit")).toBe(false);
    }

    // Even when proceeding to 1h MCCDrainError and resolving either way, PodDisruptionBudgetLimit never fires.
    for (const drainFix of ["scale-postgres-2", "relax-pdb-0"] as const) {
      const sim = createSimulation("openshift-upgrade", "pdb-blocks-drain", "walkthrough", 7);
      const run1 = runUntilStop(sim, 5_000, 15);
      sim.act({ type: "choose", decisionId: "precheck-pdb-risk", optionId: "proceed-anyway" });
      const run2 = runUntilStop(sim, 25_000, 15);
      sim.act({ type: "choose", decisionId: "resolve-pdb-drain", optionId: drainFix });
      const run3 = runUntilStop(sim, 25_000, 30);

      const allEvents = [...run1.events, ...run2.events, ...run3.events];
      const allSnapshots = [...run1.snapshots, ...run2.snapshots, ...run3.snapshots];
      expect(
        allEvents.some((e) => e.type === "alert-fired" && e.alert.name === "PodDisruptionBudgetLimit"),
      ).toBe(false);
      expect(
        allSnapshots.some((s) => s.alerts.some((a) => a.name === "PodDisruptionBudgetLimit")),
      ).toBe(false);
      expect(sim.snapshot().finished).toBe(true);
    }
  });

  it("surfaces postgres PDB risk at pre-check in scenario 2 walkthrough mode and supports fixing first", () => {
    const sim = createSimulation("openshift-upgrade", "pdb-blocks-drain", "walkthrough", 3);
    runUntilStop(sim, 5_000, 15);

    const precheckSnap = sim.snapshot();
    expect(precheckSnap.currentPhaseId).toBe("pre-checks");
    expect(precheckSnap.stalled).toBe(true);
    expect(precheckSnap.pendingDecision?.id).toBe("precheck-pdb-risk");
    expect(precheckSnap.caption.title + " " + precheckSnap.caption.body).toMatch(/postgres/i);
    expect(precheckSnap.caption.body).toMatch(/PodDisruptionBudgetAtLimit/i);
    expect(precheckSnap.pendingDecision?.options.map((o) => o.label)).toEqual([
      "Proceed anyway (show what happens)",
      "Fix first: scale postgres to 2",
    ]);

    // Presenter chooses "Fix first: scale postgres to 2" -> alert clears and upgrade completes with zero stall.
    sim.act({ type: "choose", decisionId: "precheck-pdb-risk", optionId: "fix-scale-postgres-2" });
    const postFixRun = runUntilStop(sim, 25_000, 15);
    const end = sim.snapshot();
    expect(end.finished).toBe(true);
    expect(end.alerts).toHaveLength(0);
    expect(postFixRun.events.some((e) => e.type === "drain-blocked")).toBe(false);
    expect(
      postFixRun.events.some((e) => e.type === "alert-fired" && e.alert.name === "MCCDrainError"),
    ).toBe(false);
    expect(sim.score().availabilityByWorkload["postgres"]).toBe(1);
  });

  it("scores fixing postgres at pre-check as best path in scenario 2 challenge mode and explains it in debrief", () => {
    // Path 1: Fix at pre-check -> highest score (100), zero mistakes, debrief highlights best path.
    const simFix = createSimulation("openshift-upgrade", "pdb-blocks-drain", "challenge", 5);
    simFix.act({ type: "choose", decisionId: "select-target-version", optionId: "target-4.22.24" });
    runUntilStop(simFix, 5_000, 15);

    const precheckSnap = simFix.snapshot();
    expect(precheckSnap.currentPhaseId).toBe("pre-checks");
    expect(precheckSnap.pendingDecision?.id).toBe("precheck-pdb-risk");
    expect(precheckSnap.caption.title + " " + precheckSnap.caption.body).toMatch(/postgres/i);

    simFix.act({ type: "choose", decisionId: "precheck-pdb-risk", optionId: "fix-scale-postgres-2" });
    runUntilStop(simFix, 25_000, 30);
    expect(simFix.snapshot().finished).toBe(true);

    const bestScore = simFix.score();
    expect(bestScore.mistakes).toHaveLength(0);
    expect(bestScore.sloMet["postgres"]).toBe(true);
    expect(bestScore.total).toBe(100);
    expect(bestScore.debrief.some((d) => /best-scoring path/i.test(d.body) && /pre-check/i.test(d.body))).toBe(
      true,
    );

    // Path 2: Ignore pre-check warning, scale at 1h drain -> mistake recorded, strictly lower score.
    const simLateScale = createSimulation("openshift-upgrade", "pdb-blocks-drain", "challenge", 5);
    simLateScale.act({ type: "choose", decisionId: "select-target-version", optionId: "target-4.22.24" });
    runUntilStop(simLateScale, 5_000, 15);
    simLateScale.act({ type: "choose", decisionId: "precheck-pdb-risk", optionId: "proceed-anyway" });
    runUntilStop(simLateScale, 25_000, 15);
    expect(simLateScale.snapshot().pendingDecision?.id).toBe("resolve-pdb-drain");
    simLateScale.act({ type: "choose", decisionId: "resolve-pdb-drain", optionId: "scale-postgres-2" });
    runUntilStop(simLateScale, 25_000, 30);

    const lateScaleScore = simLateScale.score();
    expect(lateScaleScore.mistakes).toHaveLength(1);
    expect(lateScaleScore.total).toBeLessThan(bestScore.total);
    expect(
      lateScaleScore.debrief.some((d) => /best-scoring path/i.test(d.body) && /pre-check/i.test(d.body)),
    ).toBe(true);

    // Path 3: Ignore pre-check warning, relax PDB at 1h drain -> lowest score (mistake + SLO miss).
    const simRelax = createSimulation("openshift-upgrade", "pdb-blocks-drain", "challenge", 5);
    simRelax.act({ type: "choose", decisionId: "select-target-version", optionId: "target-4.22.24" });
    runUntilStop(simRelax, 5_000, 15);
    simRelax.act({ type: "choose", decisionId: "precheck-pdb-risk", optionId: "proceed-anyway" });
    runUntilStop(simRelax, 25_000, 15);
    simRelax.act({ type: "choose", decisionId: "resolve-pdb-drain", optionId: "relax-pdb-0" });
    runUntilStop(simRelax, 25_000, 30);

    const relaxScore = simRelax.score();
    expect(relaxScore.sloMet["postgres"]).toBe(false);
    expect(relaxScore.total).toBeLessThan(lateScaleScore.total);
  });

  it("fires generic PodDisruptionBudgetLimit after 15m only when healthy < desiredHealthy holds", () => {
    const customLesson = {
      ...OPENSHIFT_UPGRADE_LESSON,
      cluster: {
        ...OPENSHIFT_UPGRADE_LESSON.cluster,
        machines: OPENSHIFT_UPGRADE_LESSON.cluster.machines.filter(
          (m) => m.role === "control-plane" || m.id === "worker-0",
        ),
        workloads: [
          {
            id: "db",
            name: "db",
            kind: "app" as const,
            replicas: 2,
            cpuPerReplica: 4,
            disruption: { kind: "minAvailable" as const, value: 2 },
            colorIndex: 0,
            sloTarget: 0.99,
          },
        ],
      },
    };
    // Shrink worker-0 to 4 CPU so db-1 starts Pending -> healthy (1) < desiredHealthy (2).
    customLesson.cluster.machines = customLesson.cluster.machines.map((m) =>
      m.id === "worker-0" ? { ...m, capacityCpu: 4 } : m,
    );

    const sim = new OpenShiftSimulation(customLesson, "happy-path", "walkthrough", 1);
    expect(sim.snapshot().alerts).toHaveLength(0);

    sim.advance(899);
    expect(sim.snapshot().alerts.some((a) => a.name === "PodDisruptionBudgetLimit")).toBe(false);

    const events = sim.advance(1);
    expect(
      events.some((e) => e.type === "alert-fired" && e.alert.name === "PodDisruptionBudgetLimit"),
    ).toBe(true);
    const limitAlert = sim.snapshot().alerts.find((a) => a.name === "PodDisruptionBudgetLimit");
    expect(limitAlert?.severity).toBe("critical");
  });
});
