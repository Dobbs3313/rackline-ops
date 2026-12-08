import { describe, expect, it } from "vitest";
import { buildCoreCluster, placeInitialPods, SeededRng } from "../../../core";
import type { Simulation } from "../../../core/contracts";
import { createSimulation } from "../../../lessons";
import { OPENSHIFT_VIRT_CLUSTER, OPENSHIFT_VIRT_CONFIG } from "../../../lessons/openshift-virt";
import {
  computeCompletionTimeoutSeconds,
  computeScaledDecimalGB,
  MigrationController,
  type MigrationConfig,
} from "./migrations";
import {
  formatHcoHealthyConditionsOutput,
  HCO_CONDITIONS_CMD,
  HCO_EDIT_CMD,
  OUTDATED_VMI_COUNT_CMD,
  OUTDATED_VMI_LIST_CMD,
} from "./outputFormatters";

function runToCompletionOrDecision(
  sim: Simulation,
  maxChunks = 2000,
  chunkSeconds = 30,
): { finished: boolean; decisionId?: string } {
  for (let i = 0; i < maxChunks; i++) {
    const snap = sim.snapshot();
    if (snap.finished) return { finished: true };
    if (snap.pendingDecision) return { finished: false, decisionId: snap.pendingDecision.id };
    sim.advance(chunkSeconds);
  }
  const finalSnap = sim.snapshot();
  return { finished: finalSnap.finished, decisionId: finalSnap.pendingDecision?.id };
}

describe("OpenShift Virtualization (Lesson 6) simulation", () => {
  it("computes exact completion timeout via ScaledValue(resource.Giga) and enforces progressTimeout", () => {
    // 64 GiB = 68.719 GB -> ceil = 69 -> 69 * 150 = 10350 s (docs/openshift-virt-facts.md §3)
    expect(computeScaledDecimalGB(64)).toBe(69);
    expect(computeCompletionTimeoutSeconds(64, 150)).toBe(10350);

    // Verify progressTimeout abort string verbatim on a stalled memory copy.
    const rng = new SeededRng(7);
    const cluster = buildCoreCluster(OPENSHIFT_VIRT_CLUSTER);
    placeInitialPods(cluster, { "erp-app-01": "worker-0" }, rng);
    const ctrl = new MigrationController(rng);
    ctrl.frozenCopyWorkloadIds.add("erp-app-01");
    const w = cluster.workloads.find((x) => x.id === "erp-app-01")!;
    const pod = cluster.pods.find((p) => p.workloadId === "erp-app-01")!;

    const cfg: MigrationConfig = {
      parallelMigrationsPerCluster: 5,
      parallelOutboundMigrationsPerNode: 2,
      completionTimeoutPerGiB: 150,
      progressTimeout: 150,
      allowPostCopy: false,
      bandwidthLimitActive: false,
      schedulingSeconds: 2,
      scheduledSeconds: 2,
      preparingTargetSeconds: 2,
      targetReadySeconds: 2,
      switchoverSeconds: 2,
      idleCopyRateGiBPerSec: 1,
      unschedulableTimeoutSeconds: 300,
    };

    const vmim = ctrl.createMigration({
      workload: w,
      podId: pod.id,
      sourceNodeId: "worker-0",
      trigger: "manual",
      at: 0,
      config: cfg,
      cluster,
    });

    const seenPhases: string[] = [vmim.phase];
    for (let t = 1; t <= 200; t++) {
      ctrl.step(1, t, cluster, cfg, {
        onPhaseChange: (m) => seenPhases.push(m.phase),
      });
      if (vmim.phase === "Failed") break;
    }

    expect(seenPhases).toEqual([
      "Pending",
      "Scheduling",
      "Scheduled",
      "PreparingTarget",
      "TargetReady",
      "Running",
    ]);
    expect(vmim.phase).toBe("Failed");
    expect(vmim.failureReason).toBe("Live migration stuck for 150 seconds and has been aborted");
  });

  it("Scenario 1 (happy-path): upgrades OpenShift 4.21 -> 4.22.24, then CNV 4.21.z -> 4.22.9, then migrates all 14 VMs twice with 0 downtime", () => {
    const sim = createSimulation("openshift-virt", "happy-path", "walkthrough", 42);
    const initial = sim.snapshot();

    // Pre-check HCO conditions & worker memory capacity present
    expect(initial.nodes.filter((n) => n.role === "worker").every((n) => n.capacityMemoryGiB === 512)).toBe(true);
    expect(initial.operationLog?.some((l) => l.text === HCO_CONDITIONS_CMD)).toBe(true);
    for (const line of formatHcoHealthyConditionsOutput()) {
      expect(initial.operationLog?.some((l) => l.text === line)).toBe(true);
    }

    let maxInFlightCluster = 0;
    let maxOutboundPerNode = 0;
    let sawCnvBeforeOcpDone = false;
    let sawEvacuation429 = false;
    let sawWorkloadUpdateVmim = false;

    for (let i = 0; i < 4000; i++) {
      const snap = sim.snapshot();
      const active = (snap.migrations ?? []).filter((m) =>
        ["Scheduling", "Scheduled", "PreparingTarget", "TargetReady", "Running"].includes(m.phase),
      );
      maxInFlightCluster = Math.max(maxInFlightCluster, active.length);
      const byNode = new Map<string, number>();
      for (const m of active) {
        byNode.set(m.sourceNodeId, (byNode.get(m.sourceNodeId) ?? 0) + 1);
      }
      for (const count of byNode.values()) {
        maxOutboundPerNode = Math.max(maxOutboundPerNode, count);
      }

      const cnv = snap.components.find((c) => c.id === "kubevirt-hyperconverged");
      const allNodesUpdated = snap.nodes.every((n) => n.version === "4.22.24");
      if (cnv?.progressing && !allNodesUpdated) {
        sawCnvBeforeOcpDone = true;
      }

      if (
        snap.operationLog?.some((l) =>
          l.text.includes('Eviction triggered evacuation of VMI "'),
        )
      ) {
        sawEvacuation429 = true;
      }
      if ((snap.migrations ?? []).some((m) => m.name.startsWith("kubevirt-workload-update-"))) {
        sawWorkloadUpdateVmim = true;
      }

      if (snap.finished) break;
      sim.advance(15);
    }

    const done = sim.snapshot();
    expect(done.finished).toBe(true);
    expect(done.clusterVersion).toBe("4.22.24");
    expect(done.nodes.every((n) => n.version === "4.22.24" && n.lifecycle === "ready")).toBe(true);
    expect(done.components.find((c) => c.id === "kubevirt-hyperconverged")?.version).toBe("4.22.9");
    expect(sawCnvBeforeOcpDone).toBe(false);
    expect(sawEvacuation429).toBe(true);
    expect(sawWorkloadUpdateVmim).toBe(true);
    expect(maxInFlightCluster).toBeLessThanOrEqual(5);
    expect(maxOutboundPerNode).toBeLessThanOrEqual(2);
    expect(maxOutboundPerNode).toBe(2); // worker-0 has 3 VMs, so 2-per-node limit is exercised

    const vms = done.workloads.filter((w) => w.vm !== undefined);
    expect(vms).toHaveLength(14);
    for (const vm of vms) {
      expect(vm.vm?.status).toBe("Running");
      expect(vm.vm?.launcherOutdated).toBe(false);
      expect(vm.vm?.migrationsLast24h).toBeGreaterThanOrEqual(2);
      expect(vm.vm?.migrationsLast24h).toBeLessThan(12);
    }

    const report = sim.score();
    for (const vm of vms) {
      expect(report.availabilityByWorkload[vm.id]).toBe(1);
      expect(report.sloMet[vm.id]).toBe(true);
    }
    expect(report.total).toBe(100);
    expect(report.debrief.some((d) => d.title === "Per-VM Live Migration Summary")).toBe(true);
  });

  it("Scenario 1 (challenge): rejects updating CNV before OpenShift, then completes cleanly", () => {
    const sim = createSimulation("openshift-virt", "happy-path", "challenge", 42);
    expect(sim.snapshot().pendingDecision?.id).toBe("virt-update-order");

    sim.act({ type: "choose", decisionId: "virt-update-order", optionId: "cnv-first" });
    expect(sim.snapshot().pendingDecision?.id).toBe("virt-update-order");
    expect(sim.score().mistakes).toHaveLength(1);

    sim.act({ type: "choose", decisionId: "virt-update-order", optionId: "ocp-first" });
    const res = runToCompletionOrDecision(sim, 3000, 30);
    expect(res.finished).toBe(true);
  });

  it("Scenario 2 (blocked-drain-rwo): fires VMCannotBeEvicted before drain, stalls until 1h MCCDrainError, then unblocks via virtctl stop", () => {
    const sim = createSimulation("openshift-virt", "blocked-drain-rwo", "walkthrough", 7);
    const startSnap = sim.snapshot();
    const vmAlert = startSnap.alerts.find((a) => a.name === "VMCannotBeEvicted");
    expect(vmAlert).toBeDefined();
    expect(vmAlert?.message).toBe(
      "Eviction policy for VirtualMachine legacy-erp-db in namespace databases (on node worker-0) is set to Live Migration but the VM is not migratable",
    );

    // Pre-check decision -> choose "proceed-anyway" to watch worker-0 stall for 1 hour.
    const r1 = runToCompletionOrDecision(sim, 20, 10);
    expect(r1.decisionId).toBe("precheck-rwo-blocker");
    sim.act({ type: "choose", decisionId: "precheck-rwo-blocker", optionId: "proceed-anyway" });

    // Advance until 1-hour MCCDrainError stalls and opens resolve-rwo-drain.
    const r2 = runToCompletionOrDecision(sim, 1000, 30);
    expect(r2.decisionId).toBe("resolve-rwo-drain");
    const blockedSnap = sim.snapshot();
    expect(blockedSnap.alerts.some((a) => a.name === "MCCDrainError")).toBe(true);
    expect(
      blockedSnap.operationLog?.some((l) =>
        l.text.includes("VMI legacy-erp-db is configured with an eviction strategy but is not live-migratable"),
      ),
    ).toBe(true);
    expect(
      blockedSnap.operationLog?.some((l) => l.text === "Drain failed. Waiting 1 minute then retrying."),
    ).toBe(true);
    expect(
      blockedSnap.operationLog?.some((l) => l.text === "Drain failed. Waiting 5 minutes then retrying."),
    ).toBe(true);
    expect(
      blockedSnap.operationLog?.some((l) => l.text === "drain exceeded timeout: 1h0m0s. Will continue to retry."),
    ).toBe(true);

    // Choose virtctl stop to unblock cleanly.
    sim.act({ type: "choose", decisionId: "resolve-rwo-drain", optionId: "stop-window" });
    const r3 = runToCompletionOrDecision(sim, 3000, 30);
    expect(r3.finished).toBe(true);
    expect(sim.snapshot().alerts.some((a) => a.name === "MCCDrainError")).toBe(false);
    // Downtime for stopped legacy-erp-db was counted (< 1.0 availability).
    expect(sim.score().availabilityByWorkload["legacy-erp-db"]).toBeLessThan(1);
  });

  it("Scenario 3 (shutdown-eviction-strategy): ml-gpu-01 uses None + Always, does not fire VMCannotBeEvicted, evicts and boots on worker-5", () => {
    const sim = createSimulation("openshift-virt", "shutdown-eviction-strategy", "challenge", 11);
    const startSnap = sim.snapshot();
    expect(startSnap.alerts.some((a) => a.name === "VMCannotBeEvicted")).toBe(false);
    const gpuVm = startSnap.workloads.find((w) => w.id === "ml-gpu-01")!;
    expect(gpuVm.vm?.liveMigratable).toBe(false);
    expect(gpuVm.vm?.notMigratableReason).toBe("HostDeviceNotLiveMigratable");
    expect(gpuVm.vm?.notMigratableMessage).toBe("VMI uses a PCI host devices");
    expect(gpuVm.vm?.evictionStrategy).toBe("None");

    const r1 = runToCompletionOrDecision(sim, 20, 10);
    expect(r1.decisionId).toBe("precheck-gpu-strategy");

    // Test runbook-bug trap: 'shutdown' is invalid.
    sim.act({ type: "choose", decisionId: "precheck-gpu-strategy", optionId: "set-shutdown-bug" });
    expect(sim.snapshot().pendingDecision?.id).toBe("precheck-gpu-strategy");
    expect(sim.score().mistakes).toHaveLength(1);

    sim.act({ type: "choose", decisionId: "precheck-gpu-strategy", optionId: "keep-none-always" });

    let sawGpuBootingOnWorker5 = false;
    for (let i = 0; i < 3000; i++) {
      const s = sim.snapshot();
      const gpuPod = s.pods.find((p) => p.workloadId === "ml-gpu-01");
      if (gpuPod?.nodeId === "worker-5") {
        sawGpuBootingOnWorker5 = true;
      }
      if (s.finished) break;
      sim.advance(20);
    }

    expect(sawGpuBootingOnWorker5).toBe(true);
    expect(sim.snapshot().finished).toBe(true);
    // Planned shutdown/boot downtime is counted against ml-gpu-01 availability.
    expect(sim.score().availabilityByWorkload["ml-gpu-01"]).toBeLessThan(1);
  });

  it("Scenario 4 (no-room-to-land): maxUnavailable: 2 on packed workers hits 5-min Unschedulable timeout, recovers when maxUnavailable=1 and RAM freed", () => {
    const sim = createSimulation("openshift-virt", "no-room-to-land", "walkthrough", 15);
    expect(sim.snapshot().groups.find((g) => g.id === "worker")?.maxUnavailable).toBe(2);

    const r1 = runToCompletionOrDecision(sim, 1000, 15);
    expect(r1.decisionId).toBe("resolve-no-room-to-land");
    const stuckSnap = sim.snapshot();
    const failedUnsched = (stuckSnap.migrations ?? []).find(
      (m) => m.phase === "Failed" && m.failureReason?.includes("unschedulable pod"),
    );
    expect(failedUnsched).toBeDefined();
    expect(failedUnsched?.failureReason).toMatch(
      /^unschedulable pod [a-z]+\/virt-launcher-[a-z0-9-]+ timeout period exceeded$/,
    );

    sim.act({
      type: "choose",
      decisionId: "resolve-no-room-to-land",
      optionId: "fix-both-maxunavail-and-free-ram",
    });
    expect(sim.snapshot().groups.find((g) => g.id === "worker")?.maxUnavailable).toBe(1);

    const r2 = runToCompletionOrDecision(sim, 3000, 30);
    expect(r2.finished).toBe(true);
  });

  it("Scenario 5 (busy-vm-non-converging): sql-01 aborts after 10350s and completes via MigrationPolicy allowPostCopy", () => {
    const sim = createSimulation("openshift-virt", "busy-vm-non-converging", "challenge", 19);

    const r1 = runToCompletionOrDecision(sim, 2000, 30);
    expect(r1.decisionId).toBe("resolve-busy-vm");
    const abortSnap = sim.snapshot();
    const aborted = (abortSnap.migrations ?? []).find(
      (m) =>
        m.workloadId === "sql-01" &&
        m.phase === "Failed" &&
        m.failureReason === "Live migration is not completed after 10350 seconds and has been aborted",
    );
    expect(aborted).toBeDefined();

    // Raising parallelMigrationsPerCluster is a mistake.
    sim.act({ type: "choose", decisionId: "resolve-busy-vm", optionId: "raise-parallel-migrations" });
    expect(sim.snapshot().pendingDecision?.id).toBe("resolve-busy-vm");
    expect(sim.score().mistakes).toHaveLength(1);

    // Apply MigrationPolicy with allowPostCopy: true.
    sim.act({ type: "choose", decisionId: "resolve-busy-vm", optionId: "migration-policy-postcopy" });
    const r2 = runToCompletionOrDecision(sim, 3000, 30);
    expect(r2.finished).toBe(true);
    expect(sim.snapshot().workloads.find((w) => w.id === "sql-01")?.vm?.status).toBe("Running");
  });

  it("Scenario 6 (outdated-launcher): fires OutdatedVirtualMachineInstanceWorkloads after 24h and resolves via virtctl stop", () => {
    const sim = createSimulation("openshift-virt", "outdated-launcher", "challenge", 23);

    // Advance past CNV update + workload update + 24h overnight wait (use nextStep or larger chunks).
    const r1 = runToCompletionOrDecision(sim, 4000, 60);
    expect(r1.decisionId).toBe("resolve-outdated-launchers");
    const alertSnap = sim.snapshot();
    const outdatedAlert = alertSnap.alerts.find(
      (a) => a.name === "OutdatedVirtualMachineInstanceWorkloads",
    );
    expect(outdatedAlert).toBeDefined();
    expect(outdatedAlert?.message).toBe(
      "Some running VMIs are still active in outdated pods after KubeVirt control plane update has completed.",
    );
    expect(alertSnap.operationLog?.some((l) => l.text === OUTDATED_VMI_LIST_CMD)).toBe(true);
    expect(alertSnap.operationLog?.some((l) => l.text === OUTDATED_VMI_COUNT_CMD)).toBe(true);

    // Stopping a live-migratable VM is a mistake.
    sim.act({
      type: "choose",
      decisionId: "resolve-outdated-launchers",
      optionId: "stop-migratable-vm",
    });
    expect(sim.snapshot().pendingDecision?.id).toBe("resolve-outdated-launchers");
    expect(sim.score().mistakes).toHaveLength(1);

    // Stop the 2 non-migratable outdated VMs to spin up updated virt-launchers.
    sim.act({
      type: "choose",
      decisionId: "resolve-outdated-launchers",
      optionId: "virtctl-stop-non-migratable",
    });
    const r2 = runToCompletionOrDecision(sim, 400, 15);
    expect(r2.finished).toBe(true);
    expect(sim.snapshot().alerts.some((a) => a.name === "OutdatedVirtualMachineInstanceWorkloads")).toBe(
      false,
    );
    expect(sim.snapshot().workloads.filter((w) => w.vm?.launcherOutdated)).toHaveLength(0);
  });

  it("Scenario 7 (manual-node-maintenance): runs verbatim virtctl & oc adm drain command pickers in challenge and completes in walkthrough", () => {
    // Walkthrough completes automatically
    const wt = createSimulation("openshift-virt", "manual-node-maintenance", "walkthrough", 31);
    const wtRes = runToCompletionOrDecision(wt, 600, 10);
    expect(wtRes.finished).toBe(true);
    const wtLogs = wt.snapshot().operationLog?.map((l) => l.text) ?? [];
    expect(wtLogs).toContain("VM sql-01 was scheduled to migrate");
    expect(
      wtLogs.some((t) =>
        t.startsWith("Cannot migrate VMI, Reason: DisksNotLiveMigratable, Message: cannot migrate VMI: PVC legacy-erp-db-data is not shared"),
      ),
    ).toBe(true);
    expect(wtLogs).toContain("VM erp-app-02 was scheduled to migrate-cancel");
    expect(wtLogs).toContain("node/worker-2 cordoned");
    expect(wtLogs).toContain("node/worker-2 drained");

    // Challenge uses style: "command" pickers
    const ch = createSimulation("openshift-virt", "manual-node-maintenance", "challenge", 31);
    expect(runToCompletionOrDecision(ch, 50, 5).decisionId).toBe("s7-migrate-sql");
    expect(ch.snapshot().pendingDecision?.style).toBe("command");
    ch.act({ type: "choose", decisionId: "s7-migrate-sql", optionId: "cmd-migrate-sql" });

    expect(runToCompletionOrDecision(ch, 100, 5).decisionId).toBe("s7-cancel-and-stop");
    expect(ch.snapshot().pendingDecision?.style).toBe("command");
    ch.act({ type: "choose", decisionId: "s7-cancel-and-stop", optionId: "cmd-cancel" });

    expect(runToCompletionOrDecision(ch, 50, 5).decisionId).toBe("s7-cordon-drain");
    expect(ch.snapshot().pendingDecision?.style).toBe("command");
    // Omitting --ignore-daemonsets fails with mistake
    ch.act({ type: "choose", decisionId: "s7-cordon-drain", optionId: "cmd-drain-no-flags" });
    expect(ch.score().mistakes).toHaveLength(1);
    ch.act({ type: "choose", decisionId: "s7-cordon-drain", optionId: "cmd-drain-flags" });

    expect(runToCompletionOrDecision(ch, 200, 10).decisionId).toBe("s7-uncordon");
    expect(ch.snapshot().pendingDecision?.style).toBe("command");
    ch.act({ type: "choose", decisionId: "s7-uncordon", optionId: "cmd-uncordon" });

    expect(runToCompletionOrDecision(ch, 100, 10).finished).toBe(true);
    expect(ch.snapshot().nodes.find((n) => n.id === "worker-2")?.schedulable).toBe(true);
  });

  it("Scenario 8 (wrong-order-and-traps): tests all 5 traps including 4.22 HCO v1beta1 API and >47-char VM name", () => {
    const ch = createSimulation("openshift-virt", "wrong-order-and-traps", "challenge", 55);

    expect(runToCompletionOrDecision(ch, 20, 5).decisionId).toBe("s8-trap-order");
    ch.act({ type: "choose", decisionId: "s8-trap-order", optionId: "cnv-first" });
    ch.act({ type: "choose", decisionId: "s8-trap-order", optionId: "ocp-first" });

    expect(runToCompletionOrDecision(ch, 20, 5).decisionId).toBe("s8-trap-hco-api");
    expect(ch.snapshot().pendingDecision?.style).toBe("command");
    expect(ch.snapshot().pendingDecision?.options.some((o) => o.label === HCO_EDIT_CMD)).toBe(true);
    ch.act({ type: "choose", decisionId: "s8-trap-hco-api", optionId: "hco-unversioned" });
    ch.act({ type: "choose", decisionId: "s8-trap-hco-api", optionId: "hco-v1beta1" });

    expect(runToCompletionOrDecision(ch, 20, 5).decisionId).toBe("s8-trap-paused-pool");
    ch.act({ type: "choose", decisionId: "s8-trap-paused-pool", optionId: "leave-paused" });
    ch.act({ type: "choose", decisionId: "s8-trap-paused-pool", optionId: "unpause-worker" });

    expect(runToCompletionOrDecision(ch, 20, 5).decisionId).toBe("s8-trap-eviction-none");
    ch.act({ type: "choose", decisionId: "s8-trap-eviction-none", optionId: "set-global-none" });
    ch.act({ type: "choose", decisionId: "s8-trap-eviction-none", optionId: "keep-livemigrate" });

    expect(runToCompletionOrDecision(ch, 20, 5).decisionId).toBe("s8-trap-name-length");
    ch.act({ type: "choose", decisionId: "s8-trap-name-length", optionId: "long-name" });
    ch.act({ type: "choose", decisionId: "s8-trap-name-length", optionId: "short-name" });

    expect(runToCompletionOrDecision(ch, 50, 5).finished).toBe(true);
    expect(ch.score().mistakes).toHaveLength(5);

    // Walkthrough also finishes cleanly.
    const wt = createSimulation("openshift-virt", "wrong-order-and-traps", "walkthrough", 55);
    expect(runToCompletionOrDecision(wt, 100, 5).finished).toBe(true);
  });

  it("is deterministic for identical seeds and returns immutable snapshots", () => {
    const a = createSimulation("openshift-virt", "happy-path", "walkthrough", 101);
    const b = createSimulation("openshift-virt", "happy-path", "walkthrough", 101);
    a.advance(300);
    b.advance(300);
    const snapA = a.snapshot();
    const snapB = b.snapshot();
    expect(snapA).toEqual(snapB);

    // Mutating returned snapshot must not corrupt simulation state.
    snapA.workloads[0]!.name = "mutated";
    if (snapA.migrations && snapA.migrations[0]) {
      snapA.migrations[0].phase = "Failed";
    }
    expect(a.snapshot().workloads[0]!.name).not.toBe("mutated");
  });

  it("never configures invalid runbook values or External evictionStrategy in cluster defaults", () => {
    for (const w of OPENSHIFT_VIRT_CLUSTER.workloads) {
      if (!w.vm) continue;
      expect(["LiveMigrate", "LiveMigrateIfPossible", "None"]).toContain(w.vm.evictionStrategy);
      expect(w.name.length).toBeLessThanOrEqual(47);
    }
    expect(OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.parallelMigrationsPerCluster).toBe(5);
    expect(OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.parallelOutboundMigrationsPerNode).toBe(2);
    expect(OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.completionTimeoutPerGiB).toBe(150);
    expect(OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.progressTimeout).toBe(150);
    expect(OPENSHIFT_VIRT_CONFIG.liveMigrationDefaults.allowPostCopy).toBe(false);
  });

  it("supports alternate remediation branches (Scenario 2 pre-check fix, Scenario 5 bandwidth partial credit + maintenance window, Scenario 6 Evict method)", () => {
    // Scenario 2 pre-check fix avoids MCCDrainError completely.
    const s2 = createSimulation("openshift-virt", "blocked-drain-rwo", "challenge", 7);
    expect(runToCompletionOrDecision(s2, 20, 10).decisionId).toBe("precheck-rwo-blocker");
    s2.act({ type: "choose", decisionId: "precheck-rwo-blocker", optionId: "stop-before-upgrade" });
    expect(s2.snapshot().alerts.some((a) => a.name === "VMCannotBeEvicted")).toBe(false);
    expect(runToCompletionOrDecision(s2, 3000, 30).finished).toBe(true);
    expect(s2.snapshot().alerts.some((a) => a.name === "MCCDrainError")).toBe(false);

    // Scenario 5: bandwidthPerMigration gives partial credit then maintenance window resolves cleanly.
    const s5 = createSimulation("openshift-virt", "busy-vm-non-converging", "walkthrough", 19);
    expect(runToCompletionOrDecision(s5, 2000, 30).decisionId).toBe("resolve-busy-vm");
    s5.act({ type: "choose", decisionId: "resolve-busy-vm", optionId: "set-bandwidth-limit" });
    expect(s5.snapshot().pendingDecision?.id).toBe("resolve-busy-vm");
    s5.act({ type: "choose", decisionId: "resolve-busy-vm", optionId: "maintenance-window-stop" });
    expect(runToCompletionOrDecision(s5, 3000, 30).finished).toBe(true);

    // Scenario 6: Evict method resolves 24h alert and clears all outdated launchers.
    const s6 = createSimulation("openshift-virt", "outdated-launcher", "walkthrough", 23);
    expect(runToCompletionOrDecision(s6, 200, 30).decisionId).toBe("resolve-outdated-launchers");
    expect(s6.snapshot().simSeconds).toBeGreaterThanOrEqual(86400);
    s6.act({ type: "choose", decisionId: "resolve-outdated-launchers", optionId: "add-evict-method" });
    expect(runToCompletionOrDecision(s6, 400, 15).finished).toBe(true);
    expect(s6.snapshot().workloads.filter((w) => w.vm?.launcherOutdated)).toHaveLength(0);
  });
});
