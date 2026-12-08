import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, Id, SimEvent, Simulation } from "../../core/contracts";
import { createSimulation, LESSONS } from "../../lessons";

const DR_SOURCES = import.meta.glob(
  ["./*.ts", "../../lessons/openshift-dr/*.ts", "!./*.test.ts"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

function runUntilStop(
  sim: Simulation,
  maxSeconds = 20_000,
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

function runWithChoices(
  sim: Simulation,
  choicesByDecisionId: Readonly<Record<Id, Id[] | Id>> = {},
  step = 10,
): { events: SimEvent[]; snapshots: ClusterSnapshot[] } {
  const events: SimEvent[] = [];
  const snapshots: ClusterSnapshot[] = [sim.snapshot()];
  const cursorByDecision = new Map<Id, number>();

  for (let i = 0; i < 4000; i++) {
    const snap = sim.snapshot();
    if (snap.finished) break;
    if (snap.pendingDecision) {
      const decId = snap.pendingDecision.id;
      const plan = choicesByDecisionId[decId];
      let optionId: Id;
      if (Array.isArray(plan)) {
        const idx = cursorByDecision.get(decId) ?? 0;
        optionId = plan[Math.min(idx, plan.length - 1)] ?? snap.pendingDecision.options[0]!.id;
        cursorByDecision.set(decId, idx + 1);
      } else if (typeof plan === "string") {
        optionId = plan;
      } else {
        optionId = snap.pendingDecision.options[0]!.id;
      }

      const actEvents = sim.act({
        type: "choose",
        decisionId: decId,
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

function collectLogText(snapshots: readonly ClusterSnapshot[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const snap of snapshots) {
    for (const line of snap.operationLog ?? []) {
      const key = `${line.at}|${line.kind ?? ""}|${line.shellPrompt ?? ""}|${line.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(line.text);
      }
    }
  }
  return out.join("\n");
}

describe("OpenShiftDrSimulation (Lesson 4: OpenShift 4.22 Disaster Recovery)", () => {
  it("exposes Lesson 4 metadata, 9-node bare-metal topology, orders-db PV workload, and initial etcd datastore", () => {
    const lesson = LESSONS.find((l) => l.id === "openshift-dr");
    expect(lesson).toBeDefined();
    expect(lesson?.available).toBe(true);
    expect(lesson?.platformId).toBe("openshift-dr");
    expect(lesson?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(lesson?.cluster.fromVersion).toBe("4.22.24");
    expect(lesson?.cluster.toVersion).toBe("4.22.24");

    const sim = createSimulation("openshift-dr", "routine-backup", "walkthrough", 42);
    const snap = sim.snapshot();

    expect(snap.nodes).toHaveLength(9);
    expect(snap.nodes.filter((n) => n.role === "control-plane").map((n) => n.id)).toEqual([
      "cp-0",
      "cp-1",
      "cp-2",
    ]);
    expect(snap.nodes.filter((n) => n.role === "worker")).toHaveLength(6);
    expect(snap.workloads.some((w) => w.id === "orders-db")).toBe(true);

    // Every pod starts running (no accidental Pending pods)
    expect(snap.pods.every((p) => p.phase === "running" && p.nodeId !== null)).toBe(true);

    // Datastore starts healthy with 3 members and cp-0 as leader
    expect(snap.datastore?.kind).toBe("etcd");
    expect(snap.datastore?.quorum).toBe("healthy");
    expect(snap.datastore?.members).toHaveLength(3);
    expect(snap.datastore?.members.find((m) => m.nodeId === "cp-0")?.isLeader).toBe(true);
    expect(snap.datastore?.members.every((m) => m.healthy && !m.removed)).toBe(true);

    // Terminal log starts with workstation prompt
    expect(
      snap.operationLog?.some(
        (l) => l.kind === "command" && l.shellPrompt === "[admin@workstation ~]$",
      ),
    ).toBe(true);
  });

  it("Scenario 1 (routine-backup): handles kube-apiserver Progressing abort, takes clean backup, moves off-cluster, and is deterministic", () => {
    const simA = createSimulation("openshift-dr", "routine-backup", "walkthrough", 7);
    const simB = createSimulation("openshift-dr", "routine-backup", "walkthrough", 7);

    const runA = runUntilStop(simA);
    const runB = runUntilStop(simB);
    const finalA = simA.snapshot();
    const finalB = simB.snapshot();

    expect(finalA.finished).toBe(true);
    expect(finalA.overallProgress).toBe(1);
    expect(runA.events).toEqual(runB.events);
    expect(finalA.simSeconds).toBe(finalB.simSeconds);

    const logs = collectLogText(runA.snapshots);
    expect(logs).toContain("oc get proxy cluster -o yaml");
    expect(logs).toContain("oc debug --as-root node/cp-0");
    expect(logs).toContain("chroot /host");
    expect(logs).toContain(
      "Currently the kube-apiserver operator is progressing. A reliable backup requires that a rollout is not in progress.  Aborting!",
    );
    expect(logs).toContain("snapshot db and kube resources are successfully saved to /home/core/assets/backup");

    // Clean usable backup marker moved off-cluster
    const cleanBkp = finalA.backups?.find((b) => b.id === "bkp-s1-clean");
    expect(cleanBkp).toBeDefined();
    expect(cleanBkp?.usable).toBe(true);
    expect(cleanBkp?.version).toBe("4.22.24");
    expect(cleanBkp?.location).toBe("off-cluster");

    // Challenge mode: --force trap produces __POSSIBLY_DIRTY__ unusable marker & mistake
    const simChal = createSimulation("openshift-dr", "routine-backup", "challenge", 7);
    runWithChoices(simChal, {
      "s1-check-proxy": "check-proxy",
      "s1-abort-response": ["use-force", "wait-retry"],
      "s1-post-backup": ["backup-all-3", "copy-off-cluster"],
    });
    const finalChal = simChal.snapshot();
    expect(finalChal.finished).toBe(true);
    const dirtyBkp = finalChal.backups?.find((b) => b.id === "bkp-s1-dirty");
    expect(dirtyBkp?.usable).toBe(false);
    expect(dirtyBkp?.label).toContain("__POSSIBLY_DIRTY__");
    expect(simChal.score().mistakes.length).toBe(2);
    expect(simChal.score().total).toBeLessThan(80);
  });

  it("Scenario 2 (one-cp-dies): fires real alerts, removes member, toggles quorum guard, re-provisions BMH, and verifies 5/5 & AllNodesAtLatestRevision", () => {
    const sim = createSimulation("openshift-dr", "one-cp-dies", "walkthrough", 11);
    const run = runUntilStop(sim);
    const final = sim.snapshot();

    expect(final.finished).toBe(true);
    expect(final.datastore?.quorum).toBe("healthy");
    expect(final.datastore?.members.every((m) => m.healthy && !m.removed)).toBe(true);
    expect(final.alerts).toHaveLength(0);

    // Saw no-tolerance state with exact EtcdMembersAvailable wording and cp-1 removed during replacement
    expect(
      run.snapshots.some(
        (s) =>
          s.datastore?.quorum === "no-tolerance" &&
          s.datastore.message === "2 of 3 members are available, cp-1 is unhealthy",
      ),
    ).toBe(true);
    expect(
      run.snapshots.some((s) => s.datastore?.members.find((m) => m.nodeId === "cp-1")?.removed === true),
    ).toBe(true);

    // Real alerts fired during fault window
    const firedAlertNames = new Set(
      run.events
        .filter((e): e is Extract<SimEvent, { type: "alert-fired" }> => e.type === "alert-fired")
        .map((e) => e.alert.name),
    );
    expect(firedAlertNames.has("KubeNodeNotReady")).toBe(true);
    expect(firedAlertNames.has("KubeNodeUnreachable")).toBe(true);
    expect(firedAlertNames.has("etcdMembersDown")).toBe(true);
    expect(firedAlertNames.has("ClusterOperatorDegraded")).toBe(true);

    // Bare-metal re-provisioning lifecycle transitions for cp-1
    const cp1Lifecycles = run.events
      .filter(
        (e): e is Extract<SimEvent, { type: "node-lifecycle" }> =>
          e.type === "node-lifecycle" && e.nodeId === "cp-1",
      )
      .map((e) => e.to);
    expect(cp1Lifecycles).toEqual(["failed", "recreating", "post", "updating", "not-ready", "ready"]);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain("etcdctl member list -w table");
    expect(logs).toContain("etcdctl member remove 9f4c2e18b3a744d2");
    expect(logs).toContain("useUnsupportedUnsafeNonHANonProductionUnstableEtcd");
    expect(logs).toContain("etcd-peer-cp-1 etcd-serving-cp-1 etcd-serving-metrics-cp-1");
    expect(logs).toContain("oc delete bmh cp-1 -n openshift-machine-api");
    expect(logs).toContain("redfish://<ilo-ip>/redfish/v1/Systems/1");
    expect(logs).toContain('"unsupportedConfigOverrides": null');
    expect(logs).toContain("5/5");
    expect(logs).toContain("etcdctl endpoint health --cluster");
    expect(logs).toContain("AllNodesAtLatestRevision");

    // Challenge mode: reaching for cluster-restore.sh when quorum is intact incurs extra data-loss penalty
    const simClean = createSimulation("openshift-dr", "one-cp-dies", "challenge", 11);
    runWithChoices(simClean, {
      "s2-diagnose": "inspect-etcd",
      "s2-remove-member": "member-remove",
      "s2-quorum-guard-off": "guard-off",
      "s2-quorum-guard-on": "guard-on",
    });
    const simTrap = createSimulation("openshift-dr", "one-cp-dies", "challenge", 11);
    runWithChoices(simTrap, {
      "s2-diagnose": ["cluster-restore", "inspect-etcd"],
      "s2-remove-member": "member-remove",
      "s2-quorum-guard-off": "guard-off",
      "s2-quorum-guard-on": "guard-on",
    });
    expect(simClean.score().total).toBe(100);
    expect(simTrap.score().total).toBeLessThanOrEqual(60);
  });

  it("Scenario 3 (two-cp-die): restores quorum with quorum-restore.sh (no backup), preserves newer workloads, and waits for stable cluster", () => {
    const sim = createSimulation("openshift-dr", "two-cp-die", "walkthrough", 19);
    const run = runUntilStop(sim);
    const final = sim.snapshot();

    expect(final.finished).toBe(true);
    expect(final.datastore?.quorum).toBe("healthy");
    expect(final.datastore?.members.every((m) => m.healthy && !m.removed)).toBe(true);

    // Saw quorum lost state
    expect(run.snapshots.some((s) => s.datastore?.quorum === "lost")).toBe(true);

    // No cluster-restored rewind occurred; post-backup workloads survived!
    expect(run.events.some((e) => e.type === "cluster-restored")).toBe(false);
    expect(final.workloads.some((w) => w.id === "promo-worker")).toBe(true);
    expect(final.workloads.some((w) => w.id === "analytics-api")).toBe(true);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain("sudo -E /usr/local/bin/quorum-restore.sh");
    expect(logs).toContain("sudo crictl ps --name '^etcd$'");
    expect(logs).toContain("oc adm wait-for-stable-cluster");
    expect(logs).toContain("All clusteroperators are stable");

    // Challenge mode: picking cluster-restore.sh instead of quorum-restore.sh causes heavy data-loss penalty
    const simGood = createSimulation("openshift-dr", "two-cp-die", "challenge", 19);
    runWithChoices(simGood, {
      "s3-recovery-path": "quorum-restore",
      "s3-recreate-which": "recreate-cp1-cp2",
      "s3-verify-stable": "wait-stable",
    });
    const simBad = createSimulation("openshift-dr", "two-cp-die", "challenge", 19);
    runWithChoices(simBad, {
      "s3-recovery-path": ["cluster-restore", "quorum-restore"],
      "s3-recreate-which": "recreate-cp1-cp2",
      "s3-verify-stable": "wait-stable",
    });
    expect(simGood.score().total).toBe(100);
    expect(simBad.score().total).toBeLessThanOrEqual(60);
  });

  it("Scenario 4 (critical-deletion-restore): disables etcd on 2 hosts, restores with cluster-restore.sh, emits cluster-restored rewind, and warns about orders-db PV", () => {
    const sim = createSimulation("openshift-dr", "critical-deletion-restore", "walkthrough", 23);
    const run = runUntilStop(sim);
    const final = sim.snapshot();

    expect(final.finished).toBe(true);
    expect(final.datastore?.quorum).toBe("healthy");

    // Deleted production workloads returned!
    expect(final.workloads.some((w) => w.id === "payments-api")).toBe(true);
    expect(final.workloads.some((w) => w.id === "orders-api")).toBe(true);
    // Pre-1h-backup workload survived!
    expect(final.workloads.some((w) => w.id === "billing-sync")).toBe(true);
    // Post-1h-backup workloads vanished!
    expect(final.workloads.some((w) => w.id === "promo-worker")).toBe(false);
    expect(final.workloads.some((w) => w.id === "analytics-api")).toBe(false);

    // Emitted cluster-restored event with removedWorkloadIds
    const restoredEvt = run.events.find(
      (e): e is Extract<SimEvent, { type: "cluster-restored" }> => e.type === "cluster-restored",
    );
    expect(restoredEvt).toBeDefined();
    expect(restoredEvt?.backupId).toBe("bkp-1h");
    expect(restoredEvt?.removedWorkloadIds).toEqual(["promo-worker", "analytics-api"]);

    // Used per-host SSH prompts across cp-0, cp-1, cp-2
    const prompts = new Set(
      final.operationLog?.map((l) => l.shellPrompt).filter((p): p is string => Boolean(p)),
    );
    expect(prompts.has("[core@cp-0 ~]$")).toBe(true);
    expect(prompts.has("[core@cp-1 ~]$")).toBe(true);
    expect(prompts.has("[core@cp-2 ~]$")).toBe(true);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain("sudo -E /usr/local/bin/disable-etcd.sh");
    expect(logs).toContain("sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup");
    expect(logs).toContain("SNAPSHOT RESTORE COMPLETED");
    expect(logs).toContain("orders-db PersistentVolume contents are NOT in the etcd snapshot");
    expect(logs).toContain("oc adm wait-for-stable-cluster");
    expect(logs).toContain("All clusteroperators are stable");

    // Challenge mode: picking the older 4h backup removes billing-sync too and scores much lower
    const simRecent = createSimulation("openshift-dr", "critical-deletion-restore", "challenge", 23);
    runWithChoices(simRecent, {
      "s4-pick-backup": "bkp-1h-pair",
      "s4-disable-etcd": "disable-etcd-sh",
      "s4-run-restore": "cluster-restore-sh",
      "s4-pv-followup": "restore-pv-separately",
    });
    const simTooOld = createSimulation("openshift-dr", "critical-deletion-restore", "challenge", 23);
    const runTooOld = runWithChoices(simTooOld, {
      "s4-pick-backup": "bkp-4h-pair",
      "s4-disable-etcd": "disable-etcd-sh",
      "s4-run-restore": "cluster-restore-sh",
      "s4-pv-followup": "restore-pv-separately",
    });

    const tooOldEvt = runTooOld.events.find(
      (e): e is Extract<SimEvent, { type: "cluster-restored" }> => e.type === "cluster-restored",
    );
    expect(tooOldEvt?.backupId).toBe("bkp-4h");
    expect(tooOldEvt?.removedWorkloadIds).toEqual(["billing-sync", "promo-worker", "analytics-api"]);
    expect(simRecent.score().total).toBeGreaterThanOrEqual(90);
    expect(simTooOld.score().total).toBeLessThanOrEqual(60);
  });

  it("Scenario 5 (wrong-backup-traps): flags mismatched z-stream, first-24h, --force, all-3-nodes, and missing static_kuberesources traps", () => {
    const sim = createSimulation("openshift-dr", "wrong-backup-traps", "challenge", 31);
    const initial = sim.snapshot();

    // All 3 pre-existing timeline backups are marked unusable with reasons
    expect(initial.backups).toHaveLength(3);
    expect(initial.backups?.every((b) => b.usable === false && Boolean(b.reason))).toBe(true);
    expect(initial.backups?.some((b) => b.version === "4.22.20")).toBe(true);

    // Trigger every wrong trap before picking the right choice
    runWithChoices(sim, {
      "s5-audit-backups": ["use-4-22-20", "use-first-24h", "use-dirty", "take-fresh"],
      "s5-single-host-cmd": ["all-three-nodes", "force-cp0", "single-cp0"],
      "s5-storage-choice": ["only-snapshot-db", "keep-on-cp0", "store-both-off-cluster"],
    });

    const final = sim.snapshot();
    expect(final.finished).toBe(true);
    const fresh = final.backups?.find((b) => b.id === "bkp-s5-fresh");
    expect(fresh?.usable).toBe(true);
    expect(fresh?.version).toBe("4.22.24");
    expect(fresh?.location).toBe("off-cluster");
    expect(sim.score().mistakes).toHaveLength(7);

    // Perfect run in challenge mode gets 100
    const simPerfect = createSimulation("openshift-dr", "wrong-backup-traps", "challenge", 31);
    runWithChoices(simPerfect, {
      "s5-audit-backups": "take-fresh",
      "s5-single-host-cmd": "single-cp0",
      "s5-storage-choice": "store-both-off-cluster",
    });
    expect(simPerfect.snapshot().finished).toBe(true);
    expect(simPerfect.score().total).toBe(100);
  });

  it("Scenario 6 (wrong-procedure-traps): catches cluster-restore.sh when quorum intact, early power-on, forgotten quorum guard, and TechPreviewNoUpgrade", () => {
    const simTraps = createSimulation("openshift-dr", "wrong-procedure-traps", "challenge", 37);
    runWithChoices(simTraps, {
      "s6-quorum-intact-trap": ["cluster-restore-trap", "quorum-restore-trap", "replace-member"],
      "s6-power-on-trap": ["power-on-early", "wait-complete"],
      "s6-quorum-guard-trap": ["keep-guard-off", "reenable-guard"],
      "s6-tech-preview-trap": ["enable-tp", "keep-tp-off"],
    });

    const finalTraps = simTraps.snapshot();
    expect(finalTraps.finished).toBe(true);
    expect(finalTraps.datastore?.quorum).toBe("healthy");
    const report = simTraps.score();
    expect(report.mistakes).toHaveLength(5);
    expect(report.total).toBeLessThan(30);
    expect(report.debrief.some((d) => d.title.includes("Data loss"))).toBe(true);

    // Clean run gets 100
    const simClean = createSimulation("openshift-dr", "wrong-procedure-traps", "challenge", 37);
    runWithChoices(simClean, {
      "s6-quorum-intact-trap": "replace-member",
      "s6-power-on-trap": "wait-complete",
      "s6-quorum-guard-trap": "reenable-guard",
      "s6-tech-preview-trap": "keep-tp-off",
    });
    expect(simClean.snapshot().finished).toBe(true);
    expect(simClean.score().total).toBe(100);
  });

  it("supports nextStep() cleanly to completion across all 6 walkthrough scenarios", () => {
    const lesson = LESSONS.find((l) => l.id === "openshift-dr")!;
    for (const sc of lesson.scenarios) {
      const sim = createSimulation("openshift-dr", sc.id, "walkthrough", 101);
      for (let i = 0; i < 60 && !sim.snapshot().finished; i++) {
        sim.nextStep();
      }
      expect(sim.snapshot().finished, `walkthrough ${sc.id} should finish via nextStep()`).toBe(true);
    }
  });

  it("enforces facts guardrails: zero inverted 'cannot retrieve data' wording and zero pre-4.18 procedures", () => {
    const entries = Object.entries(DR_SOURCES);
    expect(entries.length).toBeGreaterThanOrEqual(4);
    for (const [path, src] of entries) {
      expect(src, `${path} must never contain inverted docs defect`).not.toMatch(
        /cannot retrieve data/i,
      );
      expect(src, `${path} must never reference pre-4.18 CSR approval loop`).not.toMatch(
        /CSR approval/i,
      );
      expect(src, `${path} must never reference pre-4.18 OVN cleanup`).not.toMatch(
        /OVN cleanup/i,
      );
      expect(src, `${path} must never reference stopping all static pods`).not.toMatch(
        /stop(?:ping)? all static pods/i,
      );
    }
  });
});
