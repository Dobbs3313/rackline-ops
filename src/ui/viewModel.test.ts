import { describe, expect, it } from "vitest";
import { STATUS_COLORS, WORKLOAD_PALETTE, type ClusterSnapshot, type ScoreReport } from "../core/contracts";
import {
  buildDebriefViewModel,
  formatClock,
  formatDrainLabel,
  formatDurationSince,
  groupComponents,
  pluralize,
  resolveKeyAction,
  summarizeAlerts,
  summarizeControlPlane,
  summarizeGroups,
  summarizeWorkloads,
} from "./viewModel";

function makeSnapshot(overrides: Partial<ClusterSnapshot> = {}): ClusterSnapshot {
  return {
    simSeconds: 3675,
    platformId: "openshift",
    platformName: "OpenShift",
    vocabulary: {
      node: "Node",
      group: "MachineConfigPool",
      component: "ClusterOperator",
      drain: "Drain",
      disruptionRule: "PodDisruptionBudget",
    },
    fromVersion: "4.21.0",
    toVersion: "4.22.24",
    clusterVersion: "4.21.0",
    phases: [
      { id: "pre", label: "Pre-checks" },
      { id: "cvo", label: "Control Plane" },
      { id: "nodes", label: "Node Updates" },
    ],
    currentPhaseId: "nodes",
    overallProgress: 0.55,
    finished: false,
    stalled: false,
    datacenter: { racks: [], servers: [] },
    nodes: [
      {
        id: "cp-0",
        name: "cp-0",
        role: "control-plane",
        groupId: "master",
        lifecycle: "ready",
        schedulable: false,
        version: "4.22.24",
        power: "on",
        healthLed: "green",
        capacityCpu: 8,
        allocatedCpu: 4,
      },
      {
        id: "w-0",
        name: "worker-0",
        role: "worker",
        groupId: "worker",
        lifecycle: "ready",
        schedulable: true,
        version: "4.22.24",
        power: "on",
        healthLed: "green",
        capacityCpu: 16,
        allocatedCpu: 6,
      },
      {
        id: "w-1",
        name: "worker-1",
        role: "worker",
        groupId: "worker",
        lifecycle: "draining",
        schedulable: false,
        version: "4.21.0",
        targetVersion: "4.22.24",
        progress: 0.4,
        power: "on",
        healthLed: "amber",
        capacityCpu: 16,
        allocatedCpu: 2,
      },
    ],
    workloads: [
      {
        id: "pg",
        name: "postgres",
        kind: "app",
        replicas: 1,
        cpuPerReplica: 2,
        disruption: { kind: "minAvailable", value: 1 },
        colorIndex: 5,
        availableReplicas: 1,
        sloTarget: 0.995,
      },
      {
        id: "web",
        name: "web-frontend",
        kind: "app",
        replicas: 3,
        cpuPerReplica: 1,
        colorIndex: 0,
        availableReplicas: 2,
        sloTarget: 0.99,
      },
    ],
    pods: [
      { id: "p1", workloadId: "pg", nodeId: "w-1", phase: "running" },
      { id: "p2", workloadId: "web", nodeId: "w-0", phase: "running" },
      { id: "p3", workloadId: "web", nodeId: null, phase: "pending" },
    ],
    components: [
      {
        id: "cfg",
        name: "config-operator",
        group: "Runlevel 10",
        version: "4.22.24",
        available: true,
        progressing: false,
        degraded: false,
      },
      {
        id: "etcd",
        name: "etcd",
        group: "Runlevel 20",
        version: "4.22.24",
        available: true,
        progressing: false,
        degraded: false,
      },
      {
        id: "apiserver",
        name: "kube-apiserver",
        group: "Runlevel 20",
        version: "4.21.0",
        available: true,
        progressing: true,
        degraded: false,
        message: "Rolling out static pod revision 9",
      },
    ],
    groups: [
      {
        id: "master",
        name: "master",
        nodeIds: ["cp-0"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 1,
        updatingCount: 0,
        degradedCount: 0,
      },
      {
        id: "worker",
        name: "worker",
        nodeIds: ["w-0", "w-1"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 1,
        updatingCount: 1,
        degradedCount: 0,
      },
    ],
    alerts: [
      {
        id: "a1",
        name: "PodDisruptionBudgetAtLimit",
        severity: "warning",
        message: "PDB prevents evicting postgres",
        firedAtSimSeconds: 3000,
        nodeId: "w-1",
      },
      {
        id: "a2",
        name: "NodeDown",
        severity: "critical",
        message: "Critical alert",
        firedAtSimSeconds: 3600,
      },
    ],
    caption: {
      title: "Draining worker-1",
      body: "Moving pods safely off worker-1.",
      term: { word: "PDB", meaning: "Protects minimum available pods." },
    },
    ...overrides,
  };
}

describe("viewModel formatters", () => {
  it("formats clock and elapsed durations consistently", () => {
    expect(formatClock(0)).toBe("00:00:00");
    expect(formatClock(65)).toBe("00:01:05");
    expect(formatClock(3675)).toBe("01:01:15");
    expect(formatDurationSince(42)).toBe("42s");
    expect(formatDurationSince(675)).toBe("11m 15s");
    expect(formatDurationSince(3720)).toBe("1h 02m");
  });

  it("pluralizes and formats drain terms across arbitrary platform vocabularies", () => {
    expect(pluralize("ClusterOperator")).toBe("ClusterOperators");
    expect(pluralize("BOSH job")).toBe("BOSH jobs");
    expect(pluralize("Policy")).toBe("Policies");
    expect(formatDrainLabel("Drain")).toBe("Draining");
    expect(formatDrainLabel("Diego cell evacuation")).toBe("Diego cell evacuation");
    expect(formatDrainLabel("Evacuate")).toBe("Evacuating");
  });
});

describe("component and control plane summaries", () => {
  it("groups components preserving order and computing status badges", () => {
    const snap = makeSnapshot();
    const groups = groupComponents(snap.components, snap.toVersion);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.name).toBe("Runlevel 10");
    expect(groups[0]?.isParallel).toBe(false);
    expect(groups[0]?.updatedCount).toBe(1);
    expect(groups[1]?.name).toBe("Runlevel 20");
    expect(groups[1]?.isParallel).toBe(true);
    expect(groups[1]?.updatedCount).toBe(1);
    expect(groups[1]?.progressingCount).toBe(1);

    const cp = summarizeControlPlane(snap);
    expect(cp.assessmentLabel).toBe("Progressing");
    expect(cp.updatingNames).toEqual(["kube-apiserver"]);
    expect(cp.completionPct).toBe(67);
    expect(cp.updatedCount).toBe(2);
    expect(cp.updatingCount).toBe(1);
    expect(cp.waitingCount).toBe(0);
  });

  it("reports Completed when clusterVersion matches toVersion and components finish", () => {
    const snap = makeSnapshot({
      clusterVersion: "4.22.24",
      nodes: [
        {
          id: "cp-0",
          name: "cp-0",
          role: "control-plane",
          groupId: "master",
          lifecycle: "ready",
          schedulable: false,
          version: "4.22.24",
          power: "on",
          healthLed: "green",
          capacityCpu: 8,
          allocatedCpu: 4,
        },
      ],
      components: [
        {
          id: "cfg",
          name: "config-operator",
          group: "Runlevel 10",
          version: "4.22.24",
          available: true,
          progressing: false,
          degraded: false,
        },
      ],
    });
    const cp = summarizeControlPlane(snap);
    expect(cp.assessmentLabel).toBe("Completed");
    expect(cp.reportedComplete).toBe(true);
    expect(cp.assessmentColor).toBe(STATUS_COLORS.newVersion);

    const groups = summarizeGroups(snap);
    const master = groups.find((g) => g.id === "master")!;
    expect(master.nodes[0]?.assessmentLabel).toBe("Completed");
  });
});

describe("groups, nodes, alerts, and workloads", () => {
  it("formats group completion as '50% (1/2)' and uses vocabulary for drain phase", () => {
    const snap = makeSnapshot();
    const groups = summarizeGroups(snap);
    const worker = groups.find((g) => g.id === "worker")!;
    expect(worker.completionText).toBe("50% (1/2)");
    expect(worker.assessmentLabel).toBe("Progressing");
    expect(worker.nodes[0]?.assessmentLabel).toBe("Completed");
    expect(worker.nodes[1]?.phaseLabel).toBe("Draining");
    expect(worker.nodes[1]?.versionText).toBe("4.21.0 → 4.22.24");
    expect(worker.nodes[1]?.progressPct).toBe(40);
  });

  it("adapts node drain and disruption rule text for non-OpenShift platforms", () => {
    const cfSnap = makeSnapshot({
      platformId: "cloudfoundry",
      platformName: "Cloud Foundry",
      vocabulary: {
        node: "Diego Cell",
        group: "Instance Group",
        component: "BOSH Job",
        drain: "Diego cell evacuation",
        disruptionRule: "Availability Quorum",
      },
    });
    const groups = summarizeGroups(cfSnap);
    const worker = groups.find((g) => g.id === "worker")!;
    expect(worker.nodes[1]?.phaseLabel).toBe("Diego cell evacuation");
    const workloads = summarizeWorkloads(cfSnap);
    expect(workloads[0]?.disruptionText).toBe("Availability Quorum: min 1");
    expect(workloads[0]?.color).toBe(WORKLOAD_PALETTE[5]);
    expect(workloads[1]?.pendingCount).toBe(1);
  });

  it("sorts critical alerts ahead of warnings and resolves node names", () => {
    const snap = makeSnapshot();
    const alerts = summarizeAlerts(snap);
    expect(alerts).toHaveLength(2);
    expect(alerts[0]?.severity).toBe("critical");
    expect(alerts[0]?.sinceText).toBe("1m 15s");
    expect(alerts[1]?.severity).toBe("warning");
    expect(alerts[1]?.impact).toBe("PodDisruptionBudgetAtLimit · worker-1");
    expect(alerts[1]?.sinceText).toBe("11m 15s");
  });
});

describe("debrief and keyboard resolution", () => {
  it("builds debrief rows paired with workload metadata and decision prompts", () => {
    const snap = makeSnapshot();
    const report: ScoreReport = {
      availabilityByWorkload: { pg: 0.985, web: 1.0 },
      sloMet: { pg: false, web: true },
      durationSimSeconds: 5400,
      mistakes: [{ decisionId: "pdb-fix", note: "Relaxing PDB caused a brief postgres outage." }],
      total: 82.4,
      debrief: [{ title: "Scale before draining", body: "Add a replica instead of dropping PDB to 0." }],
    };
    const prompts = new Map([["pdb-fix", "Resolve blocked drain on worker-1"]]);
    const vm = buildDebriefViewModel(report, snap.workloads, prompts);
    expect(vm.totalScore).toBe(82);
    expect(vm.gradeLabel).toBe("Passed");
    expect(vm.durationText).toBe("01:30:00");
    expect(vm.availabilityRows[0]?.name).toBe("postgres");
    expect(vm.availabilityRows[0]?.sloMet).toBe(false);
    expect(vm.availabilityRows[0]?.color).toBe(WORKLOAD_PALETTE[5]);
    expect(vm.mistakes[0]?.prompt).toBe("Resolve blocked drain on worker-1");
  });

  it("resolves keyboard shortcuts safely without clashing with modifier keys or decision buttons", () => {
    const scenarios = [
      { id: "happy", hotkey: "1", title: "Happy path", summary: "" },
      { id: "pdb", hotkey: "2", title: "Blocked drain", summary: "" },
    ];
    expect(
      resolveKeyAction({
        key: " ",
        code: "Space",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "play-pause" });

    expect(
      resolveKeyAction({
        key: " ",
        code: "Space",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: true,
        isTypingTarget: false,
        scenarios,
      }),
    ).toBeNull();

    expect(
      resolveKeyAction({
        key: "2",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "select-scenario", scenarioId: "pdb" });

    expect(
      resolveKeyAction({
        key: "r",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toBeNull();

    expect(
      resolveKeyAction({
        key: "[",
        code: "BracketLeft",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "toggle-left-panel" });

    expect(
      resolveKeyAction({
        key: "]",
        code: "BracketRight",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "toggle-right-panel" });
  });
});
