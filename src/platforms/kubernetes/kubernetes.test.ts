import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, Id, SimEvent, Simulation } from "../../core/contracts";
import { createSimulation, LESSONS } from "../../lessons";
import { KUBERNETES_DAEMONSET_WORKLOAD_IDS } from "../../lessons/kubernetes-upgrade";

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

function runToCompletionWithChoices(
  sim: Simulation,
  choicesByDecisionId: Readonly<Record<Id, Id>> = {},
  step = 10,
): { events: SimEvent[]; snapshots: ClusterSnapshot[] } {
  const events: SimEvent[] = [];
  const snapshots: ClusterSnapshot[] = [sim.snapshot()];

  for (let i = 0; i < 4000; i++) {
    const snap = sim.snapshot();
    if (snap.finished) break;
    if (snap.pendingDecision) {
      const optionId =
        choicesByDecisionId[snap.pendingDecision.id] ?? snap.pendingDecision.options[0]!.id;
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

function getAllLogText(snapshots: readonly ClusterSnapshot[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const snap of snapshots) {
    for (const l of snap.operationLog ?? []) {
      const key = `${l.at}|${l.kind ?? ""}|${l.shellPrompt ?? ""}|${l.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        lines.push(l.text);
      }
    }
  }
  return lines.join("\n");
}

describe("KubernetesSimulation (kubeadm Ubuntu upgrade)", () => {
  it("exposes Lesson 3 metadata, bare-metal topology, per-node CP components, DaemonSets, and terminal log", () => {
    const lesson = LESSONS.find((l) => l.id === "kubernetes-kubeadm-upgrade");
    expect(lesson).toBeDefined();
    expect(lesson?.available).toBe(true);
    expect(lesson?.platformId).toBe("kubernetes");
    expect(lesson?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(lesson?.cluster.fromVersion).toBe("1.36.7");
    expect(lesson?.cluster.toVersion).toBe("1.37.3");

    const sim = createSimulation("kubernetes-kubeadm-upgrade", "happy-path", "walkthrough", 42);
    const snap = sim.snapshot();

    expect(snap.nodes).toHaveLength(9);
    expect(snap.nodes.filter((n) => n.role === "control-plane").map((n) => n.id)).toEqual([
      "cp-0",
      "cp-1",
      "cp-2",
    ]);
    expect(snap.nodes.filter((n) => n.role === "worker").map((n) => n.id)).toEqual([
      "worker-0",
      "worker-1",
      "worker-2",
      "worker-3",
      "worker-4",
      "worker-5",
    ]);

    // Cluster-wide left panel components (6) + per-node CP components (3 * 4 = 12) = 18
    const leftComps = snap.components.filter((c) => !c.group?.startsWith("node:"));
    expect(leftComps.map((c) => c.id)).toEqual([
      "kube-apiserver",
      "kube-controller-manager",
      "kube-scheduler",
      "etcd",
      "coredns",
      "kube-proxy",
    ]);
    for (const cpId of ["cp-0", "cp-1", "cp-2"]) {
      const perNode = snap.components.filter((c) => c.group === `node:${cpId}`);
      expect(perNode.map((c) => c.name)).toEqual([
        "etcd",
        "kube-apiserver",
        "kube-controller-manager",
        "kube-scheduler",
      ]);
    }

    // DaemonSets placed on every single node (9 each)
    for (const dsId of KUBERNETES_DAEMONSET_WORKLOAD_IDS) {
      const dsPods = snap.pods.filter((p) => p.workloadId === dsId);
      expect(dsPods).toHaveLength(9);
      expect(new Set(dsPods.map((p) => p.nodeId)).size).toBe(9);
    }

    // Terminal log starts immediately with a command line + shellPrompt + active cp-0 activity
    expect(snap.operationLog?.some((l) => l.kind === "command" && l.shellPrompt === "admin@cp-0:~$")).toBe(
      true,
    );
    expect(snap.nodes.find((n) => n.id === "cp-0")?.activity).toMatch(/^admin shell:/);
  });

  it("Scenario 1 (happy-path): enforces kubeadm order, etcd first, addons on last CP, no reboots, DaemonSet preservation, and determinism", () => {
    const simA = createSimulation("kubernetes-kubeadm-upgrade", "happy-path", "walkthrough", 7);
    const simB = createSimulation("kubernetes-kubeadm-upgrade", "happy-path", "walkthrough", 7);

    const runA = runUntilStop(simA, 25_000, 10);
    const runB = runUntilStop(simB, 25_000, 10);
    const finalA = simA.snapshot();
    const finalB = simB.snapshot();

    expect(finalA.finished).toBe(true);
    expect(finalA.stalled).toBe(false);
    expect(finalA.clusterVersion).toBe("1.37.3");
    expect(finalA.overallProgress).toBe(1);

    // Determinism across identical seeds
    expect(runA.events).toEqual(runB.events);
    expect(finalA.simSeconds).toBe(finalB.simSeconds);

    // All 9 nodes Ready on 1.37.3; all pods running
    for (const node of finalA.nodes) {
      expect(node.version).toBe("1.37.3");
      expect(node.lifecycle).toBe("ready");
      expect(node.activity).toBeUndefined();
    }
    for (const pod of finalA.pods) {
      expect(pod.phase).toBe("running");
      expect(pod.nodeId).not.toBeNull();
    }

    // All cluster & per-node components reached target versions
    expect(finalA.components.find((c) => c.id === "etcd")?.version).toBe("3.7.0-0");
    expect(finalA.components.find((c) => c.id === "coredns")?.version).toBe("v1.14.6");
    expect(finalA.components.find((c) => c.id === "kube-proxy")?.version).toBe("v1.37.3");
    expect(finalA.components.find((c) => c.id === "cp-2/kube-apiserver")?.version).toBe("v1.37.3");

    // Invariant 1: No OS reboots or firmware POST ever occur
    const lifecycleEvents = runA.events.filter(
      (e): e is Extract<SimEvent, { type: "node-lifecycle" }> => e.type === "node-lifecycle",
    );
    expect(lifecycleEvents.some((e) => e.to === "rebooting" || e.to === "post")).toBe(false);

    // Invariant 2: Control-plane nodes upgrade strictly one at a time
    for (const snap of runA.snapshots) {
      const busyCps = snap.nodes.filter(
        (n) => n.role === "control-plane" && n.lifecycle !== "ready",
      );
      expect(busyCps.length).toBeLessThanOrEqual(1);
    }

    // Invariant 3: Within cp-0 upgrade apply, etcd finishes before apiserver -> controller-manager -> scheduler
    const compEvents = runA.events
      .filter((e): e is Extract<SimEvent, { type: "component-updated" }> => e.type === "component-updated")
      .map((e) => e.componentId);
    expect(compEvents.indexOf("cp-0/etcd")).toBeLessThan(compEvents.indexOf("cp-0/kube-apiserver"));
    expect(compEvents.indexOf("cp-0/kube-apiserver")).toBeLessThan(
      compEvents.indexOf("cp-0/kube-controller-manager"),
    );
    expect(compEvents.indexOf("cp-0/kube-controller-manager")).toBeLessThan(
      compEvents.indexOf("cp-0/kube-scheduler"),
    );

    // Invariant 4: Addons (CoreDNS, kube-proxy) ONLY upgrade on cp-2 (last control-plane node)
    expect(compEvents.indexOf("cp-2/kube-scheduler")).toBeLessThan(compEvents.indexOf("coredns"));
    expect(compEvents.indexOf("cp-2/kube-scheduler")).toBeLessThan(compEvents.indexOf("kube-proxy"));

    // Invariant 5: kubelet never newer than apiserver — workers upgrade only after all 3 CP nodes
    const versionEvents = runA.events
      .filter((e): e is Extract<SimEvent, { type: "node-version" }> => e.type === "node-version")
      .map((e) => e.nodeId);
    expect(versionEvents).toEqual([
      "cp-0",
      "cp-1",
      "cp-2",
      "worker-0",
      "worker-1",
      "worker-2",
      "worker-3",
      "worker-4",
      "worker-5",
    ]);

    // Invariant 6: DaemonSet pods are NEVER evicted
    const dsSet = new Set<Id>(KUBERNETES_DAEMONSET_WORKLOAD_IDS);
    const evictedEvents = runA.events.filter(
      (e): e is Extract<SimEvent, { type: "pod-evicted" }> => e.type === "pod-evicted",
    );
    expect(evictedEvents.length).toBeGreaterThan(0);
    for (const ev of evictedEvents) {
      const pod = finalA.pods.find((p) => p.id === ev.podId);
      expect(dsSet.has(pod?.workloadId ?? "")).toBe(false);
    }

    // Verified exact kubeadm output wording from docs/kubernetes-upgrade-facts.md & kubectl get nodes AGE column (§11)
    const allLogs = getAllLogText(runA.snapshots);
    expect(allLogs).not.toContain("kubectl get nodes -o wide");
    expect(allLogs).toMatch(/NAME\s+STATUS\s+ROLES\s+AGE\s+VERSION/);
    expect(allLogs).toContain("# Nodes run Ubuntu 24.04.3 LTS with containerd://2.0.2");
    expect(allLogs).toContain("[upgrade/staticpods] Waiting for the kubelet to restart the component");
    expect(allLogs).toContain("This can take up to 5m0s");
    expect(allLogs).toContain(
      "[upgrade/addon] Skipping upgrade of addons because control plane instances [cp-1 cp-2] have not been upgraded",
    );
    expect(allLogs).toContain(
      '[upgrade] SUCCESS! A control plane node of your cluster was upgraded to "v1.37.3".',
    );
    expect(allLogs).toContain(
      "[upgrade] Now please proceed with upgrading the rest of the nodes by following the right order.",
    );
    expect(allLogs).toContain("[upgrade/preflight] Skipping prepull. Not a control plane node.");
    expect(allLogs).toContain(
      "[upgrade/kubelet-config] The kubelet configuration for this node was successfully upgraded!",
    );

    // 100% SLO & 100 score on clean happy path
    const report = simA.score();
    expect(report.mistakes).toHaveLength(0);
    expect(report.total).toBe(100);
    expect(Object.values(report.sloMet).every(Boolean)).toBe(true);
  });

  it("supports presenter nextStep() stepping smoothly", () => {
    const sim = createSimulation("kubernetes-kubeadm-upgrade", "happy-path", "walkthrough", 1);
    const startSec = sim.snapshot().simSeconds;
    const evs = sim.nextStep();
    expect(evs.length).toBeGreaterThan(0);
    expect(sim.snapshot().simSeconds).toBeGreaterThan(startSec);
  });

  it("Scenario 2 (forgot-repo-switch): stalls on v1.36 apt repo, penalizes wrong fixes, recovers after v1.37 switch", () => {
    const sim = createSimulation("kubernetes-kubeadm-upgrade", "forgot-repo-switch", "walkthrough", 3);
    const run1 = runUntilStop(sim, 10_000, 10);
    const stalledSnap = sim.snapshot();

    expect(stalledSnap.stalled).toBe(true);
    expect(stalledSnap.pendingDecision?.id).toBe("fix-forgot-repo");
    expect(stalledSnap.pendingDecision?.style).toBe("command");
    expect(stalledSnap.pendingDecision?.shellPrompt).toBe("admin@cp-0:~$");
    expect(stalledSnap.alerts.some((a) => a.name === "AptPackageUnavailable")).toBe(true);

    const logs = getAllLogText(run1.snapshots);
    expect(logs).toContain("1.36.7-1.1");

    // Wrong option: legacy apt.kubernetes.io -> keeps stalled & records mistake
    sim.act({ type: "choose", decisionId: "fix-forgot-repo", optionId: "use-legacy-apt-repo" });
    expect(sim.snapshot().pendingDecision?.id).toBe("fix-forgot-repo");
    expect(sim.score().mistakes).toHaveLength(1);

    // Correct fix: switch to pkgs.k8s.io v1.37
    sim.act({ type: "choose", decisionId: "fix-forgot-repo", optionId: "fix-repo-v137" });
    expect(sim.snapshot().stalled).toBe(false);
    runUntilStop(sim, 25_000, 10);
    expect(sim.snapshot().finished).toBe(true);
    expect(sim.snapshot().clusterVersion).toBe("1.37.3");
  });

  it("Scenario 3 (skip-minor-version): refuses 1.35.11 -> 1.37.3 even with --force using exact kubeadm error, then upgrades to 1.36.7", () => {
    const sim = createSimulation("kubernetes-kubeadm-upgrade", "skip-minor-version", "walkthrough", 5);
    expect(sim.snapshot().fromVersion).toBe("1.35.11");

    const run1 = runUntilStop(sim, 10_000, 10);
    expect(sim.snapshot().stalled).toBe(true);
    expect(sim.snapshot().pendingDecision?.id).toBe("fix-minor-skip");

    const expectedError =
      'Specified version to upgrade to "v1.37.3" is too high; kubeadm can upgrade only 1 minor version at a time';
    expect(getAllLogText(run1.snapshots)).toContain(expectedError);

    // Trying --force STILL refuses with the exact same error and costs a mistake
    sim.act({ type: "choose", decisionId: "fix-minor-skip", optionId: "try-force-skip" });
    expect(sim.snapshot().pendingDecision?.id).toBe("fix-minor-skip");
    expect(sim.score().mistakes).toHaveLength(1);
    expect(
      sim.snapshot().operationLog?.some((l) => l.text.includes(expectedError) && l.level === "error"),
    ).toBe(true);

    // Stepping to 1.36.7 uses --allow-downgrades and targets 1.36 config defaults (not 1.37 etcd/CoreDNS)
    const upgrade136Opt = sim
      .snapshot()
      .pendingDecision?.options.find((o) => o.id === "upgrade-136-first");
    expect(upgrade136Opt?.label).toContain("--allow-downgrades");

    sim.act({ type: "choose", decisionId: "fix-minor-skip", optionId: "upgrade-136-first" });
    runUntilStop(sim, 25_000, 10);
    const done = sim.snapshot();
    expect(done.finished).toBe(true);
    expect(done.toVersion).toBe("1.36.7");
    expect(done.clusterVersion).toBe("1.36.7");
    expect(done.components.find((c) => c.id === "etcd")?.version).toBe("3.6.0-0");
    expect(done.components.find((c) => c.id === "coredns")?.version).toBe("v1.13.1");
    expect(done.nodes.every((n) => n.version === "1.36.7" && n.lifecycle === "ready")).toBe(true);
  });

  it("Scenario 4 (pdb-blocks-drain): retries every 5s with exact 429 message; compares scale vs relax vs --disable-eviction", () => {
    const exactRetryLine =
      'error when evicting pods/"postgres-0" -n "default" (will retry after 5s): Cannot evict pod as it would violate the pod\'s disruption budget.';

    // Branch A: Scale postgres to 2 -> zero outage, 0 mistakes
    const simScale = createSimulation("kubernetes-kubeadm-upgrade", "pdb-blocks-drain", "walkthrough", 9);
    const runA = runUntilStop(simScale, 25_000, 5);
    expect(simScale.snapshot().stalled).toBe(true);
    expect(simScale.snapshot().pendingDecision?.id).toBe("resolve-pdb-drain");
    expect(getAllLogText(runA.snapshots)).toContain(exactRetryLine);

    simScale.act({ type: "choose", decisionId: "resolve-pdb-drain", optionId: "scale-postgres-2" });
    runUntilStop(simScale, 25_000, 10);
    expect(simScale.snapshot().finished).toBe(true);
    const scoreScale = simScale.score();
    expect(scoreScale.availabilityByWorkload["postgres"]).toBe(1);
    expect(scoreScale.mistakes).toHaveLength(0);

    // Branch B: Relax PDB to minAvailable 0 -> brief outage, 0 mistakes
    const simRelax = createSimulation("kubernetes-kubeadm-upgrade", "pdb-blocks-drain", "walkthrough", 9);
    runUntilStop(simRelax, 25_000, 5);
    simRelax.act({ type: "choose", decisionId: "resolve-pdb-drain", optionId: "relax-pdb-min0" });
    runUntilStop(simRelax, 25_000, 5);
    expect(simRelax.snapshot().finished).toBe(true);
    const scoreRelax = simRelax.score();
    expect(scoreRelax.availabilityByWorkload["postgres"]).toBeLessThan(1);
    expect(scoreRelax.mistakes).toHaveLength(0);

    // Branch C: --disable-eviction -> deletes instead of evicting, bypasses PDB, brief outage + mistake recorded!
    const simBypass = createSimulation("kubernetes-kubeadm-upgrade", "pdb-blocks-drain", "walkthrough", 9);
    const bypassRun = runToCompletionWithChoices(
      simBypass,
      { "resolve-pdb-drain": "bypass-disable-eviction" },
      5,
    );
    expect(simBypass.snapshot().finished).toBe(true);
    const bypassLogs = getAllLogText(bypassRun.snapshots);
    expect(bypassLogs).toContain("pod/postgres-0 deleted");
    expect(bypassLogs).not.toContain("evicting pod postgres-0");
    const scoreBypass = simBypass.score();
    expect(scoreBypass.availabilityByWorkload["postgres"]).toBeLessThan(1);
    expect(scoreBypass.mistakes.some((m) => m.note.includes("--disable-eviction"))).toBe(true);
  });

  it("Scenario 5 (drain-flags): emits both exact DaemonSet and emptyDir drain errors before recovering with both flags", () => {
    const sim = createSimulation("kubernetes-kubeadm-upgrade", "drain-flags", "walkthrough", 11);
    const run1 = runUntilStop(sim, 25_000, 10);
    expect(sim.snapshot().stalled).toBe(true);
    expect(sim.snapshot().pendingDecision?.id).toBe("fix-drain-flags");

    const logs = getAllLogText(run1.snapshots);
    expect(logs).toContain(
      "cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore):",
    );
    expect(logs).toContain(
      "cannot delete Pods with local storage (use --delete-emptydir-data to override):",
    );

    sim.act({ type: "choose", decisionId: "fix-drain-flags", optionId: "drain-both-flags" });
    runUntilStop(sim, 25_000, 10);
    expect(sim.snapshot().finished).toBe(true);
    expect(sim.score().mistakes).toHaveLength(0);
  });

  it("Scenario 6 (cp-component-fails): times out after 5m0s, rolls back with exact kubeadm error, and recovers idempotently", () => {
    const sim = createSimulation("kubernetes-kubeadm-upgrade", "cp-component-fails", "walkthrough", 13);
    const run1 = runUntilStop(sim, 15_000, 10);
    const stalledSnap = sim.snapshot();

    expect(stalledSnap.stalled).toBe(true);
    expect(stalledSnap.pendingDecision?.id).toBe("fix-cp-component-timeout");
    expect(stalledSnap.components.find((c) => c.id === "cp-0/kube-apiserver")?.version).toBe("v1.36.7");

    const logs = getAllLogText(run1.snapshots);
    expect(logs).toContain("This can take up to 5m0s");
    expect(logs).toContain(
      "couldn't upgrade control plane. kubeadm has tried to recover everything into the earlier state. Errors faced:",
    );

    // Wrong option: reboot cp-0 blindly -> rejected & penalized
    sim.act({ type: "choose", decisionId: "fix-cp-component-timeout", optionId: "reboot-cp0-blindly" });
    expect(sim.snapshot().pendingDecision?.id).toBe("fix-cp-component-timeout");
    expect(sim.score().mistakes).toHaveLength(1);

    // Fix config & re-run kubeadm upgrade apply -> completes cleanly
    sim.act({ type: "choose", decisionId: "fix-cp-component-timeout", optionId: "fix-flag-and-rerun" });
    runUntilStop(sim, 25_000, 10);
    expect(sim.snapshot().finished).toBe(true);
    expect(sim.snapshot().clusterVersion).toBe("1.37.3");
  });

  it("Scenario 7 (kubelet-wont-start): fails worker-0 on removed 1.37 cAdvisor flag, allows harmless journalctl, and recovers", () => {
    const sim = createSimulation("kubernetes-kubeadm-upgrade", "kubelet-wont-start", "walkthrough", 17);
    const run1 = runUntilStop(sim, 25_000, 10);
    const stalledSnap = sim.snapshot();

    expect(stalledSnap.stalled).toBe(true);
    expect(stalledSnap.pendingDecision?.id).toBe("fix-kubelet-start");
    expect(stalledSnap.nodes.find((n) => n.id === "worker-0")?.lifecycle).toBe("failed");

    const logs = getAllLogText(run1.snapshots);
    expect(logs).toContain("sudo systemctl status kubelet");
    expect(logs).toContain("sudo journalctl -xeu kubelet");

    // Harmless diagnostic inspection -> 0 mistakes
    sim.act({ type: "choose", decisionId: "fix-kubelet-start", optionId: "inspect-journalctl" });
    expect(sim.score().mistakes).toHaveLength(0);
    expect(sim.snapshot().pendingDecision?.id).toBe("fix-kubelet-start");

    // Remove removed cAdvisor flag and restart kubelet -> recovers & finishes
    sim.act({ type: "choose", decisionId: "fix-kubelet-start", optionId: "remove-cadvisor-flag" });
    runUntilStop(sim, 25_000, 10);
    const done = sim.snapshot();
    expect(done.finished).toBe(true);
    expect(done.nodes.find((n) => n.id === "worker-0")?.lifecycle).toBe("ready");
    expect(done.nodes.find((n) => n.id === "worker-0")?.version).toBe("1.37.3");
    expect(sim.score().mistakes).toHaveLength(0);
  });

  it("Scenario 8 (wrong-order) & Challenge mode: catches version-skew, pre-release 1.38, skipped etcd backup, missing apt-mark hold, and allows harmless variations", () => {
    // 1. Test all 4 extra mistakes in Scenario 8 (challenge mode)
    const simMistakes = createSimulation("kubernetes-kubeadm-upgrade", "wrong-order", "challenge", 21);

    // Gate 1: try worker kubelet first (version skew -> refused + mistake), then skip etcd backup (allowed + mistake)
    runUntilStop(simMistakes, 5_000, 10);
    expect(simMistakes.snapshot().pendingDecision?.id).toBe("gate-etcd-backup");
    expect(simMistakes.snapshot().pendingDecision?.style).toBe("command");
    simMistakes.act({
      type: "choose",
      decisionId: "gate-etcd-backup",
      optionId: "worker-kubelet-first",
    });
    expect(simMistakes.snapshot().pendingDecision?.id).toBe("gate-etcd-backup");
    simMistakes.act({
      type: "choose",
      decisionId: "gate-etcd-backup",
      optionId: "skip-etcd-backup",
    });

    // Gate 2: try v1.38 pre-release repo (refused + mistake), then pick valid v1.37
    runUntilStop(simMistakes, 5_000, 10);
    expect(simMistakes.snapshot().pendingDecision?.id).toBe("gate-repo-switch");
    simMistakes.act({
      type: "choose",
      decisionId: "gate-repo-switch",
      optionId: "switch-v138-prerelease",
    });
    simMistakes.act({
      type: "choose",
      decisionId: "gate-repo-switch",
      optionId: "switch-valid-repo",
    });

    // Gate 3: forget apt-mark hold (allowed + mild mistake)
    runUntilStop(simMistakes, 5_000, 10);
    expect(simMistakes.snapshot().pendingDecision?.id).toBe("gate-cp0-kubeadm");
    simMistakes.act({
      type: "choose",
      decisionId: "gate-cp0-kubeadm",
      optionId: "install-kubeadm-no-hold",
    });

    // Finish remaining challenge gates with valid defaults
    runToCompletionWithChoices(simMistakes);
    expect(simMistakes.snapshot().finished).toBe(true);
    const mistakeReport = simMistakes.score();
    expect(mistakeReport.mistakes.length).toBe(4);
    expect(mistakeReport.total).toBeLessThan(60);
    expect(mistakeReport.debrief.some((d) => d.body.includes("docs/kubernetes-upgrade-facts.md"))).toBe(
      true,
    );

    // 2. Test Challenge mode happy path with harmless variations (drain before upgrade node on cp-1 & worker-0) -> 0 mistakes, score 100!
    const simClean = createSimulation("kubernetes-kubeadm-upgrade", "happy-path", "challenge", 21);
    const cleanRun = runToCompletionWithChoices(simClean, {
      "gate-etcd-backup": "take-etcd-backup",
      "gate-repo-switch": "switch-valid-repo",
      "gate-cp0-kubeadm": "install-kubeadm-hold",
      "gate-cp0-apply": "run-upgrade-apply",
      "gate-cp1-order": "cp1-drain-first",
      "gate-worker0-node": "worker0-drain-first",
    });
    expect(simClean.snapshot().finished).toBe(true);
    // Verify early-drained worker-0 never flipped back to schedulable before reaching 1.37.3!
    let worker0Drained = false;
    let worker0PrematurelySchedulable = false;
    for (const s of cleanRun.snapshots) {
      const w0 = s.nodes.find((n) => n.id === "worker-0");
      if (!w0) continue;
      if (w0.lifecycle === "draining") worker0Drained = true;
      if (worker0Drained && w0.version !== "1.37.3" && w0.schedulable) {
        worker0PrematurelySchedulable = true;
      }
    }
    expect(worker0Drained).toBe(true);
    expect(worker0PrematurelySchedulable).toBe(false);
    const cleanReport = simClean.score();
    expect(cleanReport.mistakes).toHaveLength(0);
    expect(cleanReport.total).toBe(100);
  });
});
