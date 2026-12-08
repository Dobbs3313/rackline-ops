import { describe, expect, it } from "vitest";
import { buildCoreCluster, placeInitialPods, SeededRng } from "../../core";
import type { ClusterSnapshot, ClusterSpec, Id, SimEvent, Simulation } from "../../core/contracts";
import { createSimulation, LESSONS } from "../../lessons";
import { CLOUDFOUNDRY_GROUP_CONFIGS, createVmOnHost } from "../../lessons/cloudfoundry-upgrade";
import { BoshDeployEngine, computeMaxInFlightForAz } from "./boshDeploy";
import { CloudFoundrySimulation } from "./simulation";

function runUntilStop(
  sim: Simulation,
  maxSeconds = 30_000,
  step = 10,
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

function runWalkthroughWithDefaultDecisions(
  sim: Simulation,
  decisionAnswers: Readonly<Record<Id, Id>> = {},
  step = 10,
  stopOnDecisionIds: readonly Id[] = [],
): { events: SimEvent[]; snapshots: ClusterSnapshot[] } {
  const events: SimEvent[] = [];
  const snapshots: ClusterSnapshot[] = [sim.snapshot()];

  for (let i = 0; i < 4000; i++) {
    const snap = sim.snapshot();
    if (snap.finished) break;
    if (snap.pendingDecision) {
      if (stopOnDecisionIds.includes(snap.pendingDecision.id)) break;
      const preferred = decisionAnswers[snap.pendingDecision.id];
      const optionId = preferred ?? snap.pendingDecision.options[0]!.id;
      const actEvents = sim.act({
        type: "choose",
        decisionId: snap.pendingDecision.id,
        optionId,
      });
      events.push(...actEvents);
      snapshots.push(sim.snapshot());
      continue;
    }
    if (snap.stalled) break;

    const batch = sim.advance(step);
    events.push(...batch);
    snapshots.push(sim.snapshot());
  }

  return { events, snapshots };
}

describe("CloudFoundrySimulation & BoshDeployEngine", () => {
  it("exposes Lesson 2 topology, hosts, VMs, vocabulary, and Kubernetes TBD entry", () => {
    const cfLesson = LESSONS.find((l) => l.id === "cloudfoundry-bosh-upgrade");
    expect(cfLesson).toBeDefined();
    expect(cfLesson?.available).toBe(true);
    expect(cfLesson?.cluster.hosts).toHaveLength(9);
    expect(cfLesson?.cluster.hosts?.map((h) => h.name)).toEqual([
      "esxi-a1",
      "esxi-a2",
      "esxi-a3",
      "esxi-b1",
      "esxi-b2",
      "esxi-b3",
      "esxi-c1",
      "esxi-c2",
      "esxi-c3",
    ]);
    expect(
      cfLesson?.cluster.racks.filter((r) => r.kind !== "network").map((r) => r.zone),
    ).toEqual(["z1", "z2", "z3"]);
    const cfNetRack = cfLesson?.cluster.racks.find((r) => r.kind === "network");
    expect(cfNetRack?.id).toBe("rack-net");
    expect(cfNetRack?.zone).toBeUndefined();
    expect(cfLesson?.cluster.fromVersion).toBe("10.4.11");
    expect(cfLesson?.cluster.toVersion).toBe("11.0.5");

    const sim = createSimulation("cloudfoundry-bosh-upgrade", "happy-path", "walkthrough", 1);
    const snap = sim.snapshot();
    expect(snap.vocabulary).toEqual({
      node: "VM",
      group: "Instance group",
      component: "Tile",
      drain: "Drain",
      disruptionRule: "none (Diego evacuation)",
      host: "vSphere host",
      workloadInstance: "App instance",
      operation: "Apply Changes",
    });
    expect(snap.datacenter.servers).toHaveLength(9);
    expect(snap.nodes).toHaveLength(43);
    expect(snap.nodes.every((n) => Boolean(n.hostServerId) && Boolean(n.zone))).toBe(true);

    const k8s = LESSONS.find((l) => l.id === "kubernetes-kubeadm-upgrade");
    expect(k8s?.available).toBe(true);
    expect(k8s?.cluster.fromVersion).toBe("1.36.7");
    expect(k8s?.cluster.toVersion).toBe("1.37.3");
    expect(k8s?.cluster.machines).toHaveLength(9);
  });

  it("computes BOSH max_in_flight per AZ with a minimum of 1", () => {
    expect(computeMaxInFlightForAz("4%", 3)).toBe(1);
    expect(computeMaxInFlightForAz("4%", 200)).toBe(8);
    expect(computeMaxInFlightForAz("15%", 2)).toBe(1);
    expect(computeMaxInFlightForAz("20%", 10)).toBe(2);
    expect(computeMaxInFlightForAz("50%", 4)).toBe(2);
    expect(computeMaxInFlightForAz(2, 3)).toBe(2);
    expect(computeMaxInFlightForAz(0, 3)).toBe(1);
  });

  it("enforces canaries only in first AZ, strict AZ-by-AZ order, and max_in_flight per AZ", () => {
    const spec: ClusterSpec = {
      fromVersion: "1.0",
      toVersion: "2.0",
      racks: [
        { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42, zone: "z1" },
        { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42, zone: "z2" },
      ],
      hosts: [
        { id: "h-a", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z1" },
        { id: "h-b", name: "esxi-b1", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z2" },
      ],
      machines: [
        ...Array.from({ length: 10 }, (_, i) =>
          createVmOnHost({ id: `vm-z1-${i}`, name: `app/${i}`, role: "worker", groupId: "app", hostId: "esxi-a1", capacityCpu: 10 }),
        ),
        ...Array.from({ length: 10 }, (_, i) =>
          createVmOnHost({ id: `vm-z2-${i}`, name: `app/${10 + i}`, role: "worker", groupId: "app", hostId: "esxi-b1", capacityCpu: 10 }),
        ),
      ],
      groups: [{ id: "app", name: "app", maxUnavailable: 1 }],
      workloads: [],
    };
    const cluster = buildCoreCluster(spec);
    placeInitialPods(cluster);
    const logs: string[] = [];
    const canaryZones: string[] = [];

    const engine = new BoshDeployEngine({
      cluster,
      groups: [
        { id: "app", name: "app", order: 1, canaries: 1, maxInFlight: "20%", serial: true, targetVersion: "2.0" },
      ],
      timings: {
        preStopSeconds: 5,
        jobDrainDefaultSeconds: 5,
        gorouterDrainWaitSeconds: 20,
        gorouterDrainActiveSeconds: 5,
        gorouterPreloadWaitSeconds: 20,
        jobStopSeconds: 10,
        vmRecreateSeconds: 20,
        watchLowSeconds: 10,
        watchHighSeconds: 60,
        jobStartReadyOffsetSeconds: 2,
        diegoEvacTimeoutSeconds: 600,
        agentPingTimeoutSeconds: 600,
        instanceStartSeconds: 5,
      },
      recreateVms: true,
      toStemcell: "Jammy 1.9073",
      rng: new SeededRng(1),
      callbacks: {
        onLog: (_at, text) => logs.push(text),
        onAlert: () => {},
        onResolveAlert: () => {},
        onGroupActivated: (_g, az, isCanary) => {
          if (isCanary) canaryZones.push(az);
        },
      },
    });

    const events: SimEvent[] = [];
    engine.start(0, events);

    let maxConcurrentZ1NonCanary = 0;
    let maxConcurrentZ2 = 0;
    let z2StartedBeforeZ1Finished = false;
    let nonCanaryStartedDuringCanary = false;

    for (let t = 1; t <= 2000 && engine.getState() === "running"; t++) {
      engine.step(1, t, events);
      const z1Vms = cluster.nodes.filter((n) => n.zone === "z1");
      const z2Vms = cluster.nodes.filter((n) => n.zone === "z2");
      const canary = z1Vms[0]!;
      const z1Rest = z1Vms.slice(1);

      if (canary.version !== "2.0" && z1Rest.some((n) => n.lifecycle !== "ready")) {
        nonCanaryStartedDuringCanary = true;
      }
      if (z1Vms.some((n) => n.version !== "2.0") && z2Vms.some((n) => n.lifecycle !== "ready")) {
        z2StartedBeforeZ1Finished = true;
      }
      if (canary.version === "2.0") {
        maxConcurrentZ1NonCanary = Math.max(
          maxConcurrentZ1NonCanary,
          z1Rest.filter((n) => n.lifecycle !== "ready").length,
        );
      }
      maxConcurrentZ2 = Math.max(
        maxConcurrentZ2,
        z2Vms.filter((n) => n.lifecycle !== "ready").length,
      );
    }

    expect(engine.getState()).toBe("succeeded");
    expect(canaryZones).toEqual(["z1"]);
    expect(logs.filter((l) => l.includes("(canary)"))).toHaveLength(1);
    expect(nonCanaryStartedDuringCanary).toBe(false);
    expect(z2StartedBeforeZ1Finished).toBe(false);
    // 20% of 10 instances per AZ = 2 concurrent non-canary instances in z1 and z2.
    expect(maxConcurrentZ1NonCanary).toBe(2);
    expect(maxConcurrentZ2).toBe(2);
  });

  it("completes scenario 1 happy path in EAR order, recreates VMs with BOSH logs, and keeps singleton app up", () => {
    const simCheck = createSimulation("cloudfoundry-bosh-upgrade", "happy-path", "walkthrough", 77);
    runUntilStop(simCheck, 5_000, 10);
    const reviewSnap = simCheck.snapshot();
    expect(reviewSnap.currentPhaseId).toBe("review-changes");
    expect(reviewSnap.pendingDecision?.id).toBe("review-pending-changes");
    expect(reviewSnap.pendingDecision?.prompt).toContain("BOSH Director");
    expect(reviewSnap.pendingDecision?.prompt).toContain("every VM will be recreated");

    const simA = createSimulation("cloudfoundry-bosh-upgrade", "happy-path", "walkthrough", 77);
    const simB = createSimulation("cloudfoundry-bosh-upgrade", "happy-path", "walkthrough", 77);
    const runA = runWalkthroughWithDefaultDecisions(simA, {}, 10);
    const runB = runWalkthroughWithDefaultDecisions(simB, {}, 10);

    const endA = simA.snapshot();
    const endB = simB.snapshot();
    expect(endA.finished).toBe(true);
    expect(endA.clusterVersion).toBe("11.0.5");
    expect(endA.overallProgress).toBe(1);
    expect(endA.simSeconds).toBe(endB.simSeconds);
    expect(runA.events).toEqual(runB.events);

    for (const node of endA.nodes) {
      const expected =
        node.groupId === "ops_manager" || node.groupId === "bosh_director" ? "11.0.4" : "11.0.5";
      expect(node.version).toBe(expected);
      expect(node.lifecycle).toBe("ready");
    }
    expect(endA.pods.every((p) => p.phase === "running" && p.nodeId !== null)).toBe(true);

    // Zero pending pods throughout happy path and singleton legacy-billing stayed 100% up!
    expect(runA.events.some((e) => e.type === "pod-pending")).toBe(false);
    expect(runA.events.some((e) => e.type === "pod-evacuating")).toBe(true);
    const score = simA.score();
    expect(score.availabilityByWorkload["legacy-billing"]).toBe(1);
    expect(score.sloMet["legacy-billing"]).toBe(true);

    // Verify per-VM BOSH lifecycles and activity wording occurred.
    const diego0Lifecycles = runA.events
      .filter(
        (e): e is Extract<SimEvent, { type: "node-lifecycle" }> =>
          e.type === "node-lifecycle" && e.nodeId === "diego_cell-0",
      )
      .map((e) => e.to);
    expect(diego0Lifecycles).toEqual([
      "cordoned",
      "draining",
      "stopping",
      "recreating",
      "starting",
      "ready",
    ]);

    const sawActivities = new Set<string>();
    for (const snap of runA.snapshots) {
      const cell = snap.nodes.find((n) => n.id === "diego_cell-0");
      if (cell?.activity) sawActivities.add(cell.activity);
    }
    expect(sawActivities.has("executing pre-stop")).toBe(true);
    expect(sawActivities.has("executing drain")).toBe(true);
    expect(sawActivities.has("stopping jobs")).toBe(true);
    expect(sawActivities.has("recreating VM")).toBe(true);
    expect(sawActivities.has("starting jobs")).toBe(true);

    // Verify EAR instance groups started strictly in facts-file fixed order.
    const earOrder = CLOUDFOUNDRY_GROUP_CONFIGS.filter((g) => g.inEarDeploy).map((g) => g.id);
    const actualStartOrder: Id[] = [];
    for (const ev of runA.events) {
      if (ev.type === "node-lifecycle" && ev.to === "cordoned") {
        const node = endA.nodes.find((n) => n.id === ev.nodeId);
        if (node && earOrder.includes(node.groupId) && !actualStartOrder.includes(node.groupId)) {
          actualStartOrder.push(node.groupId);
        }
      }
    }
    expect(actualStartOrder).toEqual(earOrder);

    // Verify AZ-by-AZ order and canary-only-in-z1 for diego_cell.
    const diegoStartOrder = runA.events
      .filter(
        (e): e is Extract<SimEvent, { type: "node-lifecycle" }> =>
          e.type === "node-lifecycle" && e.to === "cordoned" && e.nodeId.startsWith("diego_cell-"),
      )
      .map((e) => e.nodeId);
    expect(diegoStartOrder).toEqual([
      "diego_cell-0",
      "diego_cell-1",
      "diego_cell-2",
      "diego_cell-3",
      "diego_cell-4",
      "diego_cell-5",
      "diego_cell-6",
      "diego_cell-7",
      "diego_cell-8",
    ]);

    // Check operationLog real wording (canary, drain, starting jobs, Gorouter drain_wait)
    // across snapshots (each snapshot's operationLog is capped at 200 lines per contract).
    const logLines = Array.from(
      new Set(runA.snapshots.flatMap((s) => (s.operationLog ?? []).map((l) => l.text))),
    );
    expect(logLines.some((t) => /Updating instance diego_cell: diego_cell\/\S+ \(0\) \(canary\)/.test(t))).toBe(true);
    expect(logLines.some((t) => t.includes("executing drain"))).toBe(true);
    expect(logLines.some((t) => t.includes("starting jobs"))).toBe(true);
    expect(logLines.some((t) => t.includes("20s drain_wait"))).toBe(true);
    expect((endA.operationLog ?? []).length).toBeLessThanOrEqual(200);
    expect(endA.operationLog?.at(-1)?.text).toBe("Cleanup complete ... Exited with 0");
  });

  it("stops on canary failure in scenario 2, preserves mixed state, and resumes on Apply Changes", () => {
    const sim = createSimulation("cloudfoundry-bosh-upgrade", "canary-fails", "walkthrough", 22);
    runWalkthroughWithDefaultDecisions(sim, {}, 10, ["resolve-canary-failure"]);

    const halted = sim.snapshot();
    expect(halted.stalled).toBe(true);
    expect(halted.finished).toBe(false);
    expect(halted.pendingDecision?.id).toBe("resolve-canary-failure");

    const cell0 = halted.nodes.find((n) => n.id === "diego_cell-0")!;
    expect(cell0.lifecycle).toBe("failed");
    expect(cell0.activity).toBe("failing");
    expect(cell0.version).toBe("10.4.11");

    // Groups before diego_cell are ALREADY on 11.0.5 (mixed state); cells 1..8 and later groups untouched.
    expect(halted.nodes.filter((n) => n.groupId === "nats").every((n) => n.version === "11.0.5")).toBe(true);
    expect(halted.nodes.filter((n) => n.groupId === "router").every((n) => n.version === "11.0.5")).toBe(true);
    expect(halted.nodes.filter((n) => n.groupId === "mysql_monitor").every((n) => n.version === "11.0.5")).toBe(true);
    expect(halted.nodes.filter((n) => n.groupId === "diego_cell").every((n) => n.version === "10.4.11")).toBe(true);
    expect(halted.nodes.filter((n) => n.groupId === "credhub").every((n) => n.version === "10.4.11")).toBe(true);

    // Exact facts-file error lines logged.
    const errorLogs = (halted.operationLog ?? []).filter((l) => l.level === "error").map((l) => l.text);
    expect(errorLogs.some((t) => /Error: 'diego_cell\/\S+ \(0\)' is not running after update\. Review logs for failed jobs: rep/.test(t))).toBe(true);
    expect(errorLogs.some((t) => /Expected task '\d+' to succeed but state is 'error'/.test(t))).toBe(true);

    // Apps unaffected (100% available because diego_cell/0 evacuated before recreate).
    expect(Object.values(sim.score().availabilityByWorkload).every((v) => v === 1)).toBe(true);

    // Old Ops Manager VM rollback is rejected; fix-and-apply-again completes cleanly.
    sim.act({ type: "choose", decisionId: "resolve-canary-failure", optionId: "rollback-old-om" });
    expect(sim.snapshot().pendingDecision?.id).toBe("resolve-canary-failure");
    expect(sim.score().mistakes).toHaveLength(1);

    sim.act({ type: "choose", decisionId: "resolve-canary-failure", optionId: "fix-and-apply-again" });
    runWalkthroughWithDefaultDecisions(sim, {}, 10);
    expect(sim.snapshot().finished).toBe(true);
    expect(sim.snapshot().nodes.filter((n) => n.groupId === "credhub").every((n) => n.version === "11.0.5")).toBe(true);
  });

  it("keeps UNCLAIMED replacements pending with reason and drops instances DOWN after 600 s in scenario 3", () => {
    const sim = createSimulation("cloudfoundry-bosh-upgrade", "insufficient-capacity", "walkthrough", 33);
    // Walk through Review Pending Changes, then advance step-by-step to watch evacuation -> 600s timeout.
    runUntilStop(sim, 5_000, 10);
    expect(sim.snapshot().pendingDecision?.id).toBe("review-pending-changes");
    sim.act({ type: "choose", decisionId: "review-pending-changes", optionId: "apply-deselect-usage" });

    let sawPendingReason = false;
    let evacStartAt: number | undefined;
    let sawDownAfter600 = false;

    for (let i = 0; i < 1500; i++) {
      const snap = sim.snapshot();
      if (snap.pendingDecision || snap.stalled || snap.finished) break;
      const evs = sim.advance(10);
      const after = sim.snapshot();

      const evacEv = evs.find(
        (e): e is Extract<SimEvent, { type: "pod-evacuating" }> =>
          e.type === "pod-evacuating" && e.nodeId === "diego_cell-0",
      );
      if (evacStartAt === undefined && evacEv) {
        evacStartAt = evacEv.at;
      }

      const pendingWithReason = after.pods.filter(
        (p) => p.phase === "pending" && p.reason === "insufficient resources: memory",
      );
      if (pendingWithReason.length > 0) {
        sawPendingReason = true;
      }

      if (evacStartAt !== undefined && after.simSeconds - evacStartAt >= 600) {
        if (after.workloads.some((w) => w.availableReplicas < w.replicas)) {
          sawDownAfter600 = true;
        }
      }
    }

    const stalled = sim.snapshot();
    expect(sawPendingReason).toBe(true);
    expect(sawDownAfter600).toBe(true);
    expect(stalled.pendingDecision?.id).toBe("resolve-insufficient-capacity");
    expect(stalled.pods.some((p) => p.phase === "pending" && p.reason === "insufficient resources: memory")).toBe(true);
    expect(stalled.workloads.some((w) => w.availableReplicas < w.replicas)).toBe(true);
    expect((stalled.operationLog ?? []).some((l) => l.text.includes("failed-to-evacuate-before-timeout"))).toBe(true);

    // Fix by adding 3 Diego cells -> pending apps schedule and upgrade finishes.
    sim.act({ type: "choose", decisionId: "resolve-insufficient-capacity", optionId: "add-3-cells" });
    runWalkthroughWithDefaultDecisions(sim, {}, 10);
    expect(sim.snapshot().finished).toBe(true);
    expect(sim.snapshot().nodes.filter((n) => n.groupId === "diego_cell")).toHaveLength(12);
    expect(sim.snapshot().pods.every((p) => p.phase === "running")).toBe(true);
  });

  it("handles singleton slow startup past 600 s in scenario 4 and recovers", () => {
    const sim = createSimulation("cloudfoundry-bosh-upgrade", "singleton-app", "walkthrough", 44);
    const run = runWalkthroughWithDefaultDecisions(sim, {}, 10);

    expect(sim.snapshot().finished).toBe(true);
    // legacy-billing was up for 600 s via EVACUATING, then briefly DOWN (~30 s) after timeout until replacement ran.
    const legacyDown = run.snapshots.some((s) => {
      const lb = s.workloads.find((w) => w.id === "legacy-billing");
      return lb !== undefined && lb.availableReplicas === 0;
    });
    expect(legacyDown).toBe(true);
    expect(sim.score().availabilityByWorkload["legacy-billing"]).toBeGreaterThan(0.95);
    expect(sim.score().availabilityByWorkload["legacy-billing"]).toBeLessThan(1);
  });

  it("halts on host failure (600 s unresponsive agent) in scenario 5 and recovers via bosh cck", () => {
    const sim = createSimulation("cloudfoundry-bosh-upgrade", "host-failure", "walkthrough", 55);
    runWalkthroughWithDefaultDecisions(sim, {}, 10, ["resolve-host-failure"]);

    const stalled = sim.snapshot();
    expect(stalled.pendingDecision?.id).toBe("resolve-host-failure");
    const cell4 = stalled.nodes.find((n) => n.id === "diego_cell-4")!;
    expect(cell4.lifecycle).toBe("failed");
    expect(cell4.activity).toBe("unresponsive agent");
    expect((stalled.operationLog ?? []).some((l) => /Timed out pinging VM '\S+' with agent '\S+' after 600 seconds/.test(l.text))).toBe(true);

    // Resurrector and Revert don't fix it; bosh cck -> Recreate VM moves cell 4 to healthy esxi-b3 and finishes.
    sim.act({ type: "choose", decisionId: "resolve-host-failure", optionId: "wait-resurrector" });
    expect(sim.snapshot().pendingDecision?.id).toBe("resolve-host-failure");
    sim.act({ type: "choose", decisionId: "resolve-host-failure", optionId: "click-revert" });
    expect(sim.snapshot().pendingDecision?.id).toBe("resolve-host-failure");

    sim.act({ type: "choose", decisionId: "resolve-host-failure", optionId: "bosh-cck-recreate" });
    expect(sim.snapshot().nodes.find((n) => n.id === "diego_cell-4")?.hostServerId).toBe("esxi-b3");

    runWalkthroughWithDefaultDecisions(sim, {}, 10);
    expect(sim.snapshot().finished).toBe(true);
  });

  it("updates 2 Diego cells per AZ in scenario 6 after adding spare cells", () => {
    const sim = createSimulation("cloudfoundry-bosh-upgrade", "diego-max-in-flight", "walkthrough", 66);
    const run = runWalkthroughWithDefaultDecisions(sim, {}, 10);

    expect(sim.snapshot().finished).toBe(true);
    expect(sim.snapshot().nodes.filter((n) => n.groupId === "diego_cell")).toHaveLength(12);
    const sawTwoInAz = run.snapshots.some(
      (s) => s.nodes.filter((n) => n.groupId === "diego_cell" && n.zone === "z2" && n.lifecycle !== "ready").length === 2,
    );
    expect(sawTwoInAz).toBe(true);
    expect(run.events.some((e) => e.type === "pod-pending")).toBe(false);
  });

  it("refuses 11.0.0 and 10.2 -> 11.0 minor-skip choices in scenario 7 and challenge mode", () => {
    const sim = createSimulation("cloudfoundry-bosh-upgrade", "version-traps", "challenge", 77);
    expect(sim.snapshot().pendingDecision?.id).toBe("select-target-version");

    // 11.0.0 refused with exact release-note warning
    const ev1100 = sim.act({
      type: "choose",
      decisionId: "select-target-version",
      optionId: "ear-11.0.0",
    });
    expect(ev1100.some((e) => e.type === "alert-fired" && e.alert.message.includes("Do not upgrade to 11.0.0"))).toBe(true);
    expect(sim.snapshot().pendingDecision?.id).toBe("select-target-version");
    expect(sim.score().mistakes).toHaveLength(1);

    // 10.2 -> 11.0 minor skip refused
    const evSkip = sim.act({
      type: "choose",
      decisionId: "select-target-version",
      optionId: "ear-10.2-skip",
    });
    expect(evSkip.some((e) => e.type === "alert-fired" && e.alert.message.includes("10.4.11"))).toBe(true);
    expect(sim.snapshot().pendingDecision?.id).toBe("select-target-version");
    expect(sim.score().mistakes).toHaveLength(2);

    // 11.0.5 allowed -> simulation runs cleanly through challenge decisions to completion
    sim.act({ type: "choose", decisionId: "select-target-version", optionId: "ear-11.0.5" });
    runWalkthroughWithDefaultDecisions(sim, {}, 10);
    expect(sim.snapshot().finished).toBe(true);
    expect(sim.score().total).toBeLessThan(100);
    expect(sim.score().debrief.some((d) => d.body.includes("11.0.0"))).toBe(true);
  });

  it("demonstrates multi-hour Push Usage Service errand in scenario 8 and supports nextStep()", () => {
    const simSlow = createSimulation("cloudfoundry-bosh-upgrade", "errand-runs-hours", "walkthrough", 88);
    runWalkthroughWithDefaultDecisions(
      simSlow,
      { "review-pending-changes": "apply-all-errands" },
      30,
    );
    const slowTime = simSlow.snapshot().simSeconds;

    const simFast = createSimulation("cloudfoundry-bosh-upgrade", "errand-runs-hours", "walkthrough", 88);
    runWalkthroughWithDefaultDecisions(
      simFast,
      { "review-pending-changes": "apply-deselect-usage" },
      30,
    );
    const fastTime = simFast.snapshot().simSeconds;

    expect(simSlow.snapshot().finished).toBe(true);
    expect(simFast.snapshot().finished).toBe(true);
    expect(slowTime - fastTime).toBeGreaterThanOrEqual(7000);

    // Verify nextStep() advances cleanly to completion in happy path.
    const simStep = new CloudFoundrySimulation(
      LESSONS.find((l) => l.id === "cloudfoundry-bosh-upgrade")!,
      "happy-path",
      "walkthrough",
      1,
    );
    let steps = 0;
    while (!simStep.snapshot().finished && steps < 1000) {
      const snap = simStep.snapshot();
      if (snap.pendingDecision) {
        simStep.act({
          type: "choose",
          decisionId: snap.pendingDecision.id,
          optionId: snap.pendingDecision.options[0]!.id,
        });
      } else {
        const ev = simStep.nextStep();
        expect(ev.length).toBeGreaterThan(0);
      }
      steps++;
    }
    expect(simStep.snapshot().finished).toBe(true);
  });

  it("scores challenge decisions accurately across backup, capacity, singleton, and max_in_flight", () => {
    // Scenario 3 challenge: adding 3 Diego cells at pre-check scores 100 with zero DOWN instances.
    const simCapBest = createSimulation("cloudfoundry-bosh-upgrade", "insufficient-capacity", "challenge", 12);
    runWalkthroughWithDefaultDecisions(
      simCapBest,
      {
        "precheck-backup": "bbr-maintenance-window",
        "precheck-capacity-risk": "add-diego-cells",
        "select-target-version": "ear-11.0.5",
        "review-pending-changes": "apply-deselect-usage",
      },
      20,
    );
    expect(simCapBest.snapshot().finished).toBe(true);
    const bestReport = simCapBest.score();
    expect(bestReport.mistakes).toHaveLength(0);
    expect(bestReport.total).toBe(100);
    expect(Object.values(bestReport.sloMet).every(Boolean)).toBe(true);

    // Scenario 1 challenge: skipping BBR backup & picking aggressive max_in_flight=2 records mistakes.
    const simMistakes = createSimulation("cloudfoundry-bosh-upgrade", "happy-path", "challenge", 12);
    runWalkthroughWithDefaultDecisions(
      simMistakes,
      {
        "precheck-backup": "skip-backup",
        "select-target-version": "ear-11.0.5",
        "review-pending-changes": "apply-deselect-usage",
        "configure-diego-max-in-flight": "max-2-per-az",
      },
      20,
    );
    expect(simMistakes.snapshot().finished).toBe(true);
    const mistakeReport = simMistakes.score();
    expect(mistakeReport.mistakes.length).toBeGreaterThanOrEqual(2);
    expect(mistakeReport.total).toBeLessThan(80);
  });
});
