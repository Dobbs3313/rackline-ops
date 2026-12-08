import { describe, expect, it } from "vitest";
import { STATUS_COLORS, WORKLOAD_PALETTE, type ClusterSnapshot, type ScoreReport } from "../core/contracts";
import {
  buildCaBadgeMap,
  buildDebriefViewModel,
  classifyPgStateTone,
  extractTargetVersion,
  formatBackupTime,
  formatBytesPerSec,
  formatCertificateDaysLeft,
  formatClock,
  formatCpuQuantity,
  formatDrainLabel,
  formatDurationSince,
  formatMemoryQuantityGiB,
  formatStorageTiB,
  groupComponents,
  hasCapacityData,
  hasCommandLogLines,
  isComponentAtTargetVersion,
  isJoinedNode,
  normalizeVersion,
  parseCrushLocation,
  parseShellPrompt,
  partitionComponents,
  pluralize,
  resolveFollowForRun,
  resolveKeyAction,
  resolveNetworkOverlayDefault,
  summarizeAlerts,
  summarizeBackups,
  summarizeCapacity,
  summarizeCertificates,
  summarizeChangeWindow,
  summarizeControlPlane,
  summarizeDatastore,
  summarizeGroups,
  summarizeMigrations,
  summarizeNetwork,
  summarizeOperationLog,
  summarizePendingReason,
  summarizeSelfHealing,
  summarizeStorage,
  summarizeTerminalSessions,
  summarizeTrustLinks,
  summarizeVirtualMachines,
  summarizeWorkloads,
  toggleFollowState,
  turnFollowOffOnManualCamera,
  type FollowState,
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

    expect(
      resolveKeyAction({
        key: "l",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "toggle-operation-log" });
  });

  it("summarizes BOSH VM lifecycles, group canary/AZ rollout details, pod phases, and operation logs", () => {
    const snap = makeSnapshot({
      platformId: "cloudfoundry",
      platformName: "Cloud Foundry",
      toVersion: "11.0.5",
      vocabulary: {
        node: "VM",
        group: "Instance group",
        component: "Tile",
        drain: "Drain",
        disruptionRule: "none (Diego evacuation)",
        host: "vSphere host",
        workloadInstance: "App instance",
        operation: "Apply Changes",
      },
      datacenter: {
        racks: [{ id: "rack-a", label: "Rack A", zone: "z1", floorIndex: 0, heightU: 42 }],
        servers: [{ id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 20, formFactor: "2U", model: "2U", zone: "z1" }],
      },
      nodes: [
        { id: "n0", name: "diego_cell/0", role: "worker", groupId: "diego", lifecycle: "recreating", schedulable: false, version: "10.4.11", targetVersion: "11.0.5", power: "off", healthLed: "amber", capacityCpu: 16, allocatedCpu: 0, hostServerId: "esxi-a1", zone: "z1", activity: "creating VM" },
        { id: "n1", name: "diego_cell/1", role: "worker", groupId: "diego", lifecycle: "stopping", schedulable: false, version: "10.4.11", targetVersion: "11.0.5", power: "on", healthLed: "amber", capacityCpu: 16, allocatedCpu: 0, hostServerId: "esxi-a1", zone: "z2", activity: "stopping jobs" },
        { id: "n2", name: "diego_cell/2", role: "worker", groupId: "diego", lifecycle: "starting", schedulable: false, version: "11.0.5", targetVersion: "11.0.5", power: "on", healthLed: "amber", capacityCpu: 16, allocatedCpu: 4, hostServerId: "esxi-a1", zone: "z2", activity: "starting jobs" },
      ],
      groups: [
        { id: "canary-grp", name: "canary_group", maxUnavailable: 1, paused: false, nodeIds: ["n0"], updatedCount: 0, updatingCount: 1, degradedCount: 0, order: 1, canaries: 1, serial: true, phase: "canaries", currentZone: "z1" },
        { id: "diego", name: "diego_cell", maxUnavailable: 3, paused: false, nodeIds: ["n0", "n1", "n2"], updatedCount: 0, updatingCount: 1, degradedCount: 0, order: 2, canaries: 1, phase: "rolling", currentZone: "z2" },
      ],
      workloads: [
        { id: "app", name: "storefront", kind: "app", replicas: 3, cpuPerReplica: 2, colorIndex: 0, availableReplicas: 2 },
      ],
      pods: [
        { id: "p1", workloadId: "app", nodeId: "n0", phase: "evacuating" },
        { id: "p2", workloadId: "app", nodeId: "n2", phase: "starting" },
        { id: "p3", workloadId: "app", nodeId: null, phase: "pending", reason: "insufficient resources: memory" },
      ],
      operationLog: [
        { at: 10, text: "Preparing deployment" },
        { at: 20, level: "warning", text: "Placement warning" },
        { at: 30, level: "error", text: "Error: rep failed" },
      ],
    });

    const groups = summarizeGroups(snap);
    expect(groups[0]!.rolloutDetailText).toBe("canary in z1");
    expect(groups[1]!.rolloutDetailText).toBe("z2: 2 of 2 in flight");
    expect(groups[1]!.nodes[0]!.phaseLabel).toBe("Recreating VM");
    expect(groups[1]!.nodes[1]!.phaseLabel).toBe("Stopping jobs");
    expect(groups[1]!.nodes[2]!.phaseLabel).toBe("Starting jobs");
    expect(groups[1]!.nodes[0]!.hostName).toBe("esxi-a1");

    const oneOfThreeSnap = makeSnapshot({
      ...snap,
      nodes: [
        { id: "n0", name: "diego_cell/0", role: "worker", groupId: "diego", lifecycle: "ready", schedulable: true, version: "11.0.5", power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 4, hostServerId: "esxi-a1", zone: "z2" },
        { id: "n1", name: "diego_cell/1", role: "worker", groupId: "diego", lifecycle: "stopping", schedulable: false, version: "10.4.11", power: "on", healthLed: "amber", capacityCpu: 16, allocatedCpu: 0, hostServerId: "esxi-a1", zone: "z2" },
        { id: "n2", name: "diego_cell/2", role: "worker", groupId: "diego", lifecycle: "ready", schedulable: true, version: "10.4.11", power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 4, hostServerId: "esxi-a1", zone: "z2" },
      ],
      groups: [
        { id: "diego", name: "diego_cell", maxUnavailable: 3, paused: false, nodeIds: ["n0", "n1", "n2"], updatedCount: 1, updatingCount: 1, degradedCount: 0, order: 2, canaries: 1, phase: "rolling", currentZone: "z2" },
      ],
    });
    expect(summarizeGroups(oneOfThreeSnap)[0]!.rolloutDetailText).toBe("z2: 1 of 3 in flight");

    const workloads = summarizeWorkloads(snap);
    expect(workloads[0]!.evacuatingCount).toBe(1);
    expect(workloads[0]!.startingCount).toBe(1);
    expect(workloads[0]!.pendingCount).toBe(1);
    expect(workloads[0]!.pendingReasons).toEqual(["insufficient resources: memory"]);

    const logRows = summarizeOperationLog(snap.operationLog);
    expect(logRows).toHaveLength(3);
    expect(logRows[0]!.level).toBe("info");
    expect(logRows[1]!.icon).toBe("warning");
    expect(logRows[2]!.icon).toBe("error");
  });

  it("handles A shortcut, auto-off on manual camera actions, and session persistence for Follow", () => {
    const scenarios = [
      { id: "happy", title: "Happy path", summary: "ok", hotkey: "1" },
    ];
    expect(
      resolveKeyAction({
        key: "a",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "toggle-auto-follow" });
    expect(
      resolveKeyAction({
        key: "A",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "toggle-auto-follow" });

    // Initial session defaults: walkthrough = true, challenge = false
    let state: FollowState = { autoFollow: true, hasUserPreference: false };
    expect(resolveFollowForRun(state, "walkthrough")).toBe(true);
    expect(resolveFollowForRun(state, "challenge")).toBe(false);

    // Manual camera preset or orbit turns Follow off once and remembers the setting
    const firstManual = turnFollowOffOnManualCamera(state);
    expect(firstManual.becameOff).toBe(true);
    expect(firstManual.next.autoFollow).toBe(false);
    expect(resolveFollowForRun(firstManual.next, "walkthrough")).toBe(false);

    // Subsequent manual zoom/pan while already off does not re-emit the notice
    const repeatManual = turnFollowOffOnManualCamera(firstManual.next);
    expect(repeatManual.becameOff).toBe(false);
    expect(repeatManual.next.autoFollow).toBe(false);

    // Pressing A / clicking toggle turns Follow back on and remembers across challenge/restart
    state = toggleFollowState(repeatManual.next);
    expect(state.autoFollow).toBe(true);
    expect(resolveFollowForRun(state, "challenge")).toBe(true);
    expect(resolveFollowForRun(state, "walkthrough")).toBe(true);
  });
});

describe("terminal log, command-picker keyboard, and per-node component view models", () => {
  it("normalizes versions, parses Target messages, and partitions per-node components cleanly", () => {
    expect(normalizeVersion("v1.37.3")).toBe("1.37.3");
    expect(normalizeVersion("1.37.3")).toBe("1.37.3");
    expect(normalizeVersion("3.7.0-0")).toBe("3.7.0-0");
    expect(extractTargetVersion("Target: 3.7.0-0")).toBe("3.7.0-0");
    expect(extractTargetVersion("Target: v1.14.6 · waiting")).toBe("v1.14.6");
    expect(extractTargetVersion("Healthy")).toBeUndefined();

    const snap = makeSnapshot({
      platformId: "generic-cluster",
      platformName: "Generic Cluster",
      fromVersion: "1.36.7",
      toVersion: "1.37.3",
      clusterVersion: "1.36.7",
      nodes: [
        {
          id: "cp-0",
          name: "cp-0",
          role: "control-plane",
          groupId: "cp",
          lifecycle: "ready",
          schedulable: false,
          version: "v1.37.3",
          power: "on",
          healthLed: "green",
          capacityCpu: 8,
          allocatedCpu: 2,
          activity: "admin shell: kubeadm upgrade apply v1.37.3",
        },
        {
          id: "cp-1",
          name: "cp-1",
          role: "control-plane",
          groupId: "cp",
          lifecycle: "updating",
          schedulable: false,
          version: "v1.36.7",
          targetVersion: "v1.37.3",
          power: "on",
          healthLed: "amber",
          capacityCpu: 8,
          allocatedCpu: 2,
          activity: "admin shell: kubeadm upgrade node",
        },
        {
          id: "worker-0",
          name: "worker-0",
          role: "worker",
          groupId: "workers",
          lifecycle: "ready",
          schedulable: true,
          version: "v1.36.7",
          power: "on",
          healthLed: "green",
          capacityCpu: 16,
          allocatedCpu: 4,
        },
      ],
      groups: [
        {
          id: "cp",
          name: "control-plane",
          nodeIds: ["cp-0", "cp-1"],
          paused: false,
          maxUnavailable: 1,
          updatedCount: 1,
          updatingCount: 1,
          degradedCount: 0,
        },
        {
          id: "workers",
          name: "workers",
          nodeIds: ["worker-0"],
          paused: false,
          maxUnavailable: 1,
          updatedCount: 0,
          updatingCount: 0,
          degradedCount: 0,
        },
      ],
      components: [
        {
          id: "apiserver",
          name: "api-server",
          group: "Control Plane",
          version: "v1.36.7 / v1.37.3 (1/2)",
          available: true,
          progressing: true,
          degraded: false,
          message: "Target: v1.37.3",
        },
        {
          id: "datastore",
          name: "datastore",
          group: "Control Plane",
          version: "3.7.0-0",
          available: true,
          progressing: false,
          degraded: false,
          message: "Target: 3.7.0-0",
        },
        {
          id: "dns",
          name: "dns-addon",
          group: "Addons",
          version: "v1.13.1",
          available: true,
          progressing: false,
          degraded: false,
          message: "Target: v1.14.6",
        },
        // Explicit "node:<id>" convention
        {
          id: "cp-0/apiserver",
          name: "api-server",
          group: "node:cp-0",
          version: "v1.37.3",
          available: true,
          progressing: false,
          degraded: false,
          message: "Target: v1.37.3",
        },
        {
          id: "cp-0/datastore",
          name: "datastore",
          group: "node:cp-0",
          version: "3.7.0-0",
          available: true,
          progressing: false,
          degraded: false,
          message: "Target: 3.7.0-0",
        },
        // Bare node id fallback convention
        {
          id: "cp-1/apiserver",
          name: "api-server",
          group: "cp-1",
          version: "v1.36.7",
          available: true,
          progressing: true,
          degraded: false,
          message: "Target: v1.37.3",
        },
      ],
    });

    const partitioned = partitionComponents(snap.components, snap.nodes);
    expect(partitioned.clusterComponents.map((c) => c.id)).toEqual(["apiserver", "datastore", "dns"]);
    expect(partitioned.componentsByNodeId.get("cp-0")?.map((c) => c.id)).toEqual([
      "cp-0/apiserver",
      "cp-0/datastore",
    ]);
    expect(partitioned.componentsByNodeId.get("cp-1")?.map((c) => c.id)).toEqual(["cp-1/apiserver"]);
    expect(partitioned.componentsByNodeId.get("worker-0")).toBeUndefined();

    // Independent target version check
    expect(isComponentAtTargetVersion(partitioned.clusterComponents[1]!, snap.toVersion)).toBe(true);
    expect(isComponentAtTargetVersion(partitioned.clusterComponents[2]!, snap.toVersion)).toBe(false);

    // Left panel groups & control-plane summary exclude per-node components
    const compGroups = groupComponents(snap.components, snap.toVersion, snap.nodes);
    expect(compGroups.map((g) => g.name)).toEqual(["Control Plane", "Addons"]);
    expect(compGroups[0]!.items).toHaveLength(2);
    expect(compGroups[0]!.updatedCount).toBe(1);

    const cpSummary = summarizeControlPlane(snap);
    expect(cpSummary.total).toBe(3);
    expect(cpSummary.updatedCount).toBe(1);
    expect(cpSummary.updatingCount).toBe(1);
    expect(cpSummary.waitingCount).toBe(1);

    // Right panel attaches per-node component view models without touching worker nodes
    const groups = summarizeGroups(snap);
    const cpGroup = groups.find((g) => g.id === "cp")!;
    const cp0Row = cpGroup.nodes[0]!;
    const cp1Row = cpGroup.nodes[1]!;
    expect(cp0Row.isTargetVersion).toBe(true);
    expect(cp0Row.components).toHaveLength(2);
    expect(cp0Row.components[0]!.statusIcon).toBe("check");
    expect(cp0Row.components[0]!.statusColor).toBe(STATUS_COLORS.newVersion);
    expect(cp0Row.components[1]!.isTargetVersion).toBe(true);
    expect(cp0Row.components[1]!.statusIcon).toBe("check");

    expect(cp1Row.phaseLabel).toBe("Updating");
    expect(cp1Row.components).toHaveLength(1);
    expect(cp1Row.components[0]!.statusIcon).toBe("working");
    expect(cp1Row.components[0]!.statusColor).toBe(STATUS_COLORS.working);

    const workerGroup = groups.find((g) => g.id === "workers")!;
    expect(workerGroup.nodes[0]!.components).toEqual([]);
  });

  it("summarizes command and output log lines and detects command-mode logs", () => {
    const plainLines = [{ at: 10, text: "Task 1 | Starting" }];
    expect(hasCommandLogLines(plainLines)).toBe(false);
    expect(hasCommandLogLines(undefined)).toBe(false);

    const terminalLines = [
      { at: 15, kind: "command" as const, shellPrompt: "admin@cp-0:~$", text: "upgrade plan" },
      { at: 16, kind: "output" as const, text: "COMPONENT CURRENT TARGET" },
      { at: 17, kind: "output" as const, level: "warning" as const, text: "warning: retry" },
      { at: 18, kind: "output" as const, level: "error" as const, text: "error: blocked" },
    ];
    expect(hasCommandLogLines(terminalLines)).toBe(true);

    const rows = summarizeOperationLog(terminalLines);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({
      atText: "00:00:15",
      kind: "command",
      shellPrompt: "admin@cp-0:~$",
      text: "upgrade plan",
      level: "info",
    });
    expect(rows[1]).toMatchObject({ kind: "output", level: "info", text: "COMPONENT CURRENT TARGET" });
    expect(rows[2]).toMatchObject({ kind: "output", level: "warning", icon: "warning" });
    expect(rows[3]).toMatchObject({ kind: "output", level: "error", icon: "error" });
  });

  it("routes ArrowUp/ArrowDown/Enter/1-5 to command decision without colliding with scenario hotkeys", () => {
    const scenarios = [
      { id: "s1", hotkey: "1", title: "One", summary: "" },
      { id: "s2", hotkey: "2", title: "Two", summary: "" },
      { id: "s3", hotkey: "3", title: "Three", summary: "" },
      { id: "s6", hotkey: "6", title: "Six", summary: "" },
      { id: "s8", hotkey: "8", title: "Eight", summary: "" },
    ];

    const baseCtx = {
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      screen: "run" as const,
      hasDecisionFocus: false,
      isTypingTarget: false,
      scenarios,
      commandDecisionOptionCount: 4,
    };

    expect(resolveKeyAction({ ...baseCtx, key: "ArrowDown" })).toEqual({ type: "decision-move", delta: 1 });
    expect(resolveKeyAction({ ...baseCtx, key: "ArrowUp" })).toEqual({ type: "decision-move", delta: -1 });
    expect(resolveKeyAction({ ...baseCtx, key: "Enter" })).toEqual({ type: "decision-confirm" });
    expect(resolveKeyAction({ ...baseCtx, key: "1" })).toEqual({ type: "decision-pick", index: 0 });
    expect(resolveKeyAction({ ...baseCtx, key: "4" })).toEqual({ type: "decision-pick", index: 3 });

    // Digits beyond option count must NOT fall through to scenario switching while command picker is open
    expect(resolveKeyAction({ ...baseCtx, key: "5" })).toBeNull();
    expect(resolveKeyAction({ ...baseCtx, key: "6" })).toBeNull();
    expect(resolveKeyAction({ ...baseCtx, key: "8" })).toBeNull();

    // Non-option button focus (e.g. Peek Cluster) lets Enter activate that button instead of confirming
    expect(resolveKeyAction({ ...baseCtx, key: "Enter", hasDecisionFocus: true })).toBeNull();

    // Once command decision closes, number keys return to normal scenario hotkeys
    expect(resolveKeyAction({ ...baseCtx, commandDecisionOptionCount: 0, key: "6" })).toEqual({
      type: "select-scenario",
      scenarioId: "s6",
    });
  });

  it("leaves lesson 1 (OpenShift) and lesson 2 (Cloud Foundry) node rows with empty per-node components", () => {
    const osSnap = makeSnapshot();
    const osGroups = summarizeGroups(osSnap);
    expect(osGroups.every((g) => g.nodes.every((n) => n.components.length === 0))).toBe(true);
    expect(groupComponents(osSnap.components, osSnap.toVersion, osSnap.nodes)).toHaveLength(2);
  });
});

describe("datastore quorum, backup markers, and per-host shell sessions", () => {
  it("summarizes datastore quorum states (healthy, no-tolerance, lost) and removed/leader members", () => {
    expect(summarizeDatastore(undefined)).toBeNull();

    const healthy = summarizeDatastore({
      kind: "etcd",
      quorum: "healthy",
      members: [
        { nodeId: "cp-0", name: "etcd-cp-0", healthy: true, isLeader: true },
        { nodeId: "cp-1", name: "etcd-cp-1", healthy: true, isLeader: false },
        { nodeId: "cp-2", name: "etcd-cp-2", healthy: true, isLeader: false },
      ],
    })!;
    expect(healthy.quorumLabel).toBe("3 of 3");
    expect(healthy.quorumIcon).toBe("check");
    expect(healthy.quorumColor).toBe(STATUS_COLORS.newVersion);
    expect(healthy.leaderName).toBe("etcd-cp-0");
    expect(healthy.members[0]!.isLeader).toBe(true);

    const noTol = summarizeDatastore({
      kind: "etcd",
      quorum: "no-tolerance",
      message: "2 of 3 members are available, cp-1 is unhealthy",
      members: [
        { nodeId: "cp-0", name: "cp-0", healthy: true, isLeader: true },
        { nodeId: "cp-1", name: "cp-1", healthy: false, isLeader: false },
        { nodeId: "cp-2", name: "cp-2", healthy: true, isLeader: false },
      ],
    })!;
    expect(noTol.quorumLabel).toBe("2 of 3 — no failure tolerance");
    expect(noTol.quorumIcon).toBe("warning");
    expect(noTol.quorumColor).toBe(STATUS_COLORS.cordoned);
    expect(noTol.message).toBe("2 of 3 members are available, cp-1 is unhealthy");
    expect(noTol.members[1]!.statusKey).toBe("unhealthy");
    expect(noTol.members[1]!.statusLabel).toBe("Unhealthy");

    const removedAndLost = summarizeDatastore({
      kind: "raft-store",
      quorum: "lost",
      members: [
        { nodeId: "n-0", name: "n-0", healthy: true, isLeader: false },
        { nodeId: "n-1", name: "n-1", healthy: false, isLeader: false },
        { nodeId: "n-2", name: "n-2", healthy: false, isLeader: true, removed: true },
      ],
    })!;
    expect(removedAndLost.kind).toBe("raft-store");
    expect(removedAndLost.activeCount).toBe(2);
    expect(removedAndLost.removedCount).toBe(1);
    expect(removedAndLost.quorumLabel).toBe("Quorum lost (1 of 2)");
    expect(removedAndLost.quorumIcon).toBe("error");
    expect(removedAndLost.quorumColor).toBe(STATUS_COLORS.failed);
    expect(removedAndLost.members[2]!.statusKey).toBe("removed");
    expect(removedAndLost.members[2]!.isLeader).toBe(false);
  });

  it("formats backup timestamps and summarizes usable and unusable backup markers in chronological order", () => {
    expect(formatBackupTime(-3600)).toBe("-1h 00m");
    expect(formatBackupTime(-45)).toBe("-45s");
    expect(formatBackupTime(0)).toBe("00:00:00");
    expect(formatBackupTime(185)).toBe("00:03:05");

    expect(summarizeBackups(undefined)).toEqual([]);
    expect(summarizeBackups([])).toEqual([]);

    const markers = summarizeBackups([
      {
        id: "b-new",
        label: "snapshot_2026-12-07_190500.db",
        takenAtSimSeconds: 300,
        version: "4.22.24",
        location: "off-cluster",
        usable: true,
      },
      {
        id: "b-old",
        label: "snapshot_2026-12-06_080000.db",
        takenAtSimSeconds: -86400,
        version: "4.22.20",
        location: "cp-0:/home/core/assets/backup",
        usable: false,
        reason: "taken on 4.22.20; restore needs the same z-stream",
      },
    ]);

    expect(markers).toHaveLength(2);
    expect(markers[0]!.id).toBe("b-old");
    expect(markers[0]!.takenAtText).toBe("-24h 00m");
    expect(markers[0]!.usable).toBe(false);
    expect(markers[0]!.isOffCluster).toBe(false);
    expect(markers[0]!.tooltipText).toContain("taken on 4.22.20; restore needs the same z-stream");

    expect(markers[1]!.id).toBe("b-new");
    expect(markers[1]!.takenAtText).toBe("00:05:00");
    expect(markers[1]!.usable).toBe(true);
    expect(markers[1]!.isOffCluster).toBe(true);
    expect(markers[1]!.statusLabel).toBe("Usable");
  });

  it("parses per-host SSH and debug prompts and summarizes multi-host terminal sessions", () => {
    expect(parseShellPrompt("[core@cp-0 ~]$")).toMatchObject({
      hostId: "cp-0",
      hostLabel: "cp-0",
      user: "core",
      isRoot: false,
      isDebugShell: false,
    });
    expect(parseShellPrompt("admin@cp-1:~$")).toMatchObject({
      hostId: "cp-1",
      hostLabel: "cp-1",
      user: "admin",
      isRoot: false,
    });
    expect(parseShellPrompt("$")).toMatchObject({
      hostId: "workstation",
      hostLabel: "workstation",
      isRoot: false,
    });
    expect(parseShellPrompt("sh-4.4#", "cp-0")).toMatchObject({
      hostId: "cp-0",
      hostLabel: "cp-0 (sh-4.4#)",
      isRoot: true,
      isDebugShell: true,
    });
    expect(parseShellPrompt("sh-4.4#")).toMatchObject({
      hostId: "sh-4.4#",
      hostLabel: "sh-4.4#",
      isRoot: true,
      isDebugShell: true,
    });

    const rows = summarizeOperationLog([
      { at: 10, kind: "command", shellPrompt: "[admin@workstation ~]$", text: "oc debug --as-root node/cp-0" },
      { at: 12, kind: "output", text: "Starting pod/cp-0-debug" },
      { at: 15, kind: "command", shellPrompt: "sh-4.4#", text: "chroot /host" },
      { at: 20, kind: "command", shellPrompt: "sh-4.4#", text: "/usr/local/bin/cluster-backup.sh /home/core/assets/backup" },
      { at: 25, kind: "output", level: "warning", text: "high I/O warning" },
      { at: 30, kind: "command", shellPrompt: "sh-4.4#", text: "exit" },
      { at: 40, kind: "command", shellPrompt: "[core@cp-1 ~]$", text: "sudo -E /usr/local/bin/disable-etcd.sh" },
      { at: 42, kind: "output", level: "error", text: "stopped etcd static pod" },
    ]);

    expect(rows[0]!.hostId).toBe("workstation");
    expect(rows[1]!.hostId).toBe("workstation");
    expect(rows[2]!.hostId).toBe("cp-0");
    expect(rows[2]!.hostLabel).toBe("cp-0 (sh-4.4#)");
    expect(rows[4]!.hostId).toBe("cp-0");
    expect(rows[6]!.hostId).toBe("cp-1");
    expect(rows[7]!.hostId).toBe("cp-1");

    const sessions = summarizeTerminalSessions(rows, "[core@cp-2 ~]$");
    expect(sessions.map((s) => s.hostId)).toEqual(["workstation", "cp-0", "cp-1", "cp-2"]);
    expect(sessions[1]).toMatchObject({ hostId: "cp-0", commandCount: 3, warningCount: 1, errorCount: 0, isActive: false });
    expect(sessions[2]).toMatchObject({ hostId: "cp-1", commandCount: 1, errorCount: 1, isActive: false });
    expect(sessions[3]).toMatchObject({ hostId: "cp-2", commandCount: 0, isActive: true });
  });

  it("formats certificate days left across expired, expiring-soon, upcoming, and healthy windows", () => {
    const day = 86400;
    expect(formatCertificateDaysLeft(0)).toMatchObject({
      expired: true,
      expiringSoon: false,
      urgency: "expired",
      daysLeftText: "Expired",
      daysLeftShortText: "EXP",
    });
    expect(formatCertificateDaysLeft(-10 * day)).toMatchObject({
      expired: true,
      urgency: "expired",
      daysLeftText: "Expired (10d ago)",
      daysLeftShortText: "-10d",
    });
    expect(formatCertificateDaysLeft(-4 * 3600)).toMatchObject({
      expired: true,
      urgency: "expired",
      daysLeftText: "Expired (4h ago)",
      daysLeftShortText: "-4h",
    });
    expect(formatCertificateDaysLeft(12 * 3600)).toMatchObject({
      expired: false,
      expiringSoon: true,
      urgency: "expiring-soon",
      daysLeftText: "12h left",
      daysLeftShortText: "12h",
    });
    expect(formatCertificateDaysLeft(45 * day)).toMatchObject({
      expired: false,
      expiringSoon: true,
      urgency: "expiring-soon",
      daysLeftText: "45d left",
      daysLeftShortText: "45d",
    });
    expect(formatCertificateDaysLeft(240 * day)).toMatchObject({
      expired: false,
      expiringSoon: false,
      urgency: "upcoming",
      daysLeftText: "240d left",
      daysLeftShortText: "240d",
    });
    expect(formatCertificateDaysLeft(1460 * day)).toMatchObject({
      expired: false,
      expiringSoon: false,
      urgency: "healthy",
      daysLeftText: "1460d left",
      daysLeftShortText: "1460d",
    });
  });

  it("summarizes certificates, CA lifecycle badges, propagation, rotation status, and expiry timeline", () => {
    expect(summarizeCertificates(undefined, 0)).toBeNull();
    expect(summarizeCertificates([], 0)).toBeNull();

    const day = 86400;
    const simSeconds = 100 * day;
    const summary = summarizeCertificates(
      [
        {
          id: "leaf-router",
          name: "Router ingress certificate",
          kind: "leaf",
          location: "platform_store",
          configurable: true,
          deployments: ["runtime"],
          propagation: "1 of 1",
          rotationStatus: "Ready to regenerate configurable leaf",
          expiresAtSimSeconds: simSeconds + 60 * day,
          signedBy: "root-ca-old",
        },
        {
          id: "root-ca-old",
          name: "Platform root CA",
          kind: "ca",
          location: "platform_store",
          configurable: false,
          deployments: ["director", "runtime"],
          propagation: "2 of 2",
          rotationStatus: "Ready to activate new CA",
          expiresAtSimSeconds: simSeconds + 300 * day,
          active: true,
          transitional: false,
        },
        {
          id: "root-ca-new",
          name: "Platform root CA",
          kind: "ca",
          location: "platform_store",
          configurable: false,
          deployments: ["director", "runtime"],
          propagation: "1 of 2",
          rotationStatus: "Needs propagation",
          expiresAtSimSeconds: simSeconds + 1460 * day,
          active: false,
          transitional: true,
        },
        {
          id: "nats-ca-expired",
          name: "Agent bus CA",
          kind: "ca",
          location: "secret_store",
          configurable: false,
          deployments: ["director"],
          rotationStatus: "Unknown state - contact support",
          expiresAtSimSeconds: simSeconds - 15 * day,
          active: true,
        },
      ],
      simSeconds,
    );

    expect(summary).not.toBeNull();
    expect(summary!.totalCount).toBe(4);
    expect(summary!.caCount).toBe(3);
    expect(summary!.leafCount).toBe(1);
    expect(summary!.expiredCount).toBe(1);
    expect(summary!.expiringSoonCount).toBe(1);
    expect(summary!.transitionalCount).toBe(1);
    expect(summary!.needsPropagationCount).toBe(1);
    expect(summary!.overallLabel).toBe("1 Expired");
    expect(summary!.overallColor).toBe(STATUS_COLORS.failed);

    // CAs are listed before leaves
    expect(summary!.rows.map((r) => r.id)).toEqual([
      "root-ca-old",
      "root-ca-new",
      "nats-ca-expired",
      "leaf-router",
    ]);

    const oldCa = summary!.rows[0]!;
    expect(oldCa.kindLabel).toBe("CA");
    expect(oldCa.caStateLabel).toBe("Active");
    expect(oldCa.propagationComplete).toBe(true);
    expect(oldCa.rotationStatus).toBe("Ready to activate new CA");
    expect(oldCa.rotationStatusTone).toBe("action");
    expect(oldCa.configurableLabel).toBe("No");

    const newCa = summary!.rows[1]!;
    expect(newCa.caStateLabel).toBe("Transitional");
    expect(newCa.propagationComplete).toBe(false);
    expect(newCa.propagationPct).toBe(50);
    expect(newCa.rotationStatusTone).toBe("working");

    const expiredCa = summary!.rows[2]!;
    expect(expiredCa.expired).toBe(true);
    expect(expiredCa.daysLeftText).toBe("Expired (15d ago)");
    expect(expiredCa.rotationStatusTone).toBe("error");

    const leaf = summary!.rows[3]!;
    expect(leaf.kindLabel).toBe("Leaf");
    expect(leaf.configurableLabel).toBe("Yes");
    expect(leaf.expiringSoon).toBe(true);
    expect(leaf.signedByName).toBe("Platform root CA (old active)");

    // Expiry timeline with expired + future certs
    const tl = summary!.timeline;
    expect(tl.hasExpired).toBe(true);
    expect(tl.todayPct).toBe(24);
    expect(tl.futureSpanDays).toBe(1460);
    expect(tl.axisTicks.some((t) => t.isToday && t.label === "Today")).toBe(true);

    const expiredBar = tl.bars.find((b) => b.certId === "nats-ca-expired")!;
    expect(expiredBar.barLeftPct + expiredBar.barWidthPct).toBeCloseTo(tl.todayPct, 1);
    expect(expiredBar.expired).toBe(true);

    const newCaBar = tl.bars.find((b) => b.certId === "root-ca-new")!;
    expect(newCaBar.barLeftPct).toBe(tl.todayPct);
    expect(newCaBar.barWidthPct).toBeGreaterThan(70);
    expect(newCaBar.isTransitional).toBe(true);
  });

  it("summarizes trust links by label with broken-first sorting, reason aggregation, and node name resolution", () => {
    const snap = makeSnapshot();
    expect(summarizeTrustLinks(undefined, snap.nodes)).toBeNull();
    expect(summarizeTrustLinks([], snap.nodes)).toBeNull();

    const summary = summarizeTrustLinks(
      [
        {
          id: "l1",
          fromNodeId: "cp-0",
          toNodeId: "w-0",
          label: "internal TLS",
          status: "ok",
        },
        {
          id: "l2",
          fromNodeId: "w-0",
          toNodeId: "cp-0",
          label: "agent ↔ controller",
          status: "transition",
          reason: "trusting both CAs; leaf on old CA",
        },
        {
          id: "l3",
          fromNodeId: "w-1",
          toNodeId: "cp-0",
          label: "agent ↔ controller",
          status: "broken",
          reason: "x509: certificate has expired",
        },
        {
          id: "l4",
          fromNodeId: "w-2",
          toNodeId: "cp-0",
          label: "agent ↔ controller",
          status: "broken",
          reason: "x509: certificate has expired",
        },
      ],
      snap.nodes,
    );

    expect(summary).not.toBeNull();
    expect(summary!.totalCount).toBe(4);
    expect(summary!.okCount).toBe(1);
    expect(summary!.transitionCount).toBe(1);
    expect(summary!.brokenCount).toBe(2);
    expect(summary!.overallStatus).toBe("broken");
    expect(summary!.overallLabel).toBe("2 Broken");
    expect(summary!.overallColor).toBe(STATUS_COLORS.failed);

    // Broken group sorts before all-OK group
    expect(summary!.groups.map((g) => g.label)).toEqual(["agent ↔ controller", "internal TLS"]);
    const brokenGroup = summary!.groups[0]!;
    expect(brokenGroup.brokenCount).toBe(2);
    expect(brokenGroup.transitionCount).toBe(1);
    expect(brokenGroup.reasons).toEqual([
      { status: "broken", text: "x509: certificate has expired", count: 2 },
      { status: "transition", text: "trusting both CAs; leaf on old CA", count: 1 },
    ]);
    // Node names resolved (and unknown ID falls back gracefully)
    expect(brokenGroup.links[0]!.fromNodeName).toBe("worker-1");
    expect(brokenGroup.links[0]!.toNodeName).toBe("cp-0");
    expect(brokenGroup.links[1]!.fromNodeName).toBe("w-2");

    // Zero-broken trust summary keeps brokenPct strictly 0
    const healthyOnly = summarizeTrustLinks(
      [
        { id: "ok1", fromNodeId: "cp-0", toNodeId: "w-0", label: "internal TLS", status: "ok" },
        { id: "tr1", fromNodeId: "cp-0", toNodeId: "w-1", label: "internal TLS", status: "transition" },
        { id: "tr2", fromNodeId: "w-0", toNodeId: "w-1", label: "internal TLS", status: "transition" },
      ],
      snap.nodes,
    );
    expect(healthyOnly!.brokenPct).toBe(0);
    expect(healthyOnly!.overallStatus).toBe("transition");
  });

  it("populates per-node and per-group trust summaries only when node.trust is present", () => {
    // Lessons 1-4 snapshot without node.trust -> trust fields are strictly undefined
    const plainGroups = summarizeGroups(makeSnapshot());
    expect(plainGroups.every((g) => g.trustSummary === undefined)).toBe(true);
    expect(plainGroups.flatMap((g) => g.nodes).every((n) => n.trust === undefined)).toBe(true);

    const day = 86400;
    const certs = [
      {
        id: "ca-old",
        name: "Root CA",
        kind: "ca" as const,
        location: "store",
        configurable: false,
        deployments: ["core"],
        expiresAtSimSeconds: 200 * day,
        active: true,
        transitional: false,
      },
      {
        id: "ca-new",
        name: "Root CA",
        kind: "ca" as const,
        location: "store",
        configurable: false,
        deployments: ["core"],
        expiresAtSimSeconds: 1460 * day,
        active: false,
        transitional: true,
      },
    ];
    const caMap = buildCaBadgeMap(certs, 0);
    expect(caMap.get("ca-old")?.shortLabel).toBe("Old CA");
    expect(caMap.get("ca-new")?.shortLabel).toBe("New (trans.)");

    const base = makeSnapshot();
    const withTrust = makeSnapshot({
      simSeconds: 0,
      certificates: certs,
      nodes: base.nodes.map((n) =>
        n.id === "w-0"
          ? { ...n, trust: { trusts: ["ca-old", "ca-new"], leafSignedBy: "ca-old" } }
          : n.id === "w-1"
            ? { ...n, trust: { trusts: ["ca-old"], leafSignedBy: "ca-old" } }
            : n,
      ),
    });

    const groups = summarizeGroups(withTrust);
    const master = groups.find((g) => g.id === "master")!;
    expect(master.trustSummary).toBeUndefined();

    const worker = groups.find((g) => g.id === "worker")!;
    expect(worker.trustSummary).toBeDefined();
    expect(worker.trustSummary!.nodesWithTrust).toBe(2);
    expect(worker.trustSummary!.trustsMultipleCount).toBe(1);
    expect(worker.trustSummary!.summaryText).toContain("1/2 dual-CA");
    expect(worker.trustSummary!.summaryText).toContain("Old CA");

    const w0Row = worker.nodes.find((n) => n.node.id === "w-0")!;
    expect(w0Row.trust!.trustedCAs.map((c) => c.shortLabel)).toEqual(["Old CA", "New (trans.)"]);
    expect(w0Row.trust!.leafSignedBy?.shortLabel).toBe("Old CA");
  });

  it("summarizes virtual machines, live-migratable details, blocking drains, and outdated launchers", () => {
    // Lessons 1-5 snapshots without workload.vm return null
    expect(summarizeVirtualMachines(makeSnapshot())).toBeNull();

    const base = makeSnapshot();
    const snap = makeSnapshot({
      simSeconds: 900,
      nodes: [
        { ...base.nodes[0]! },
        { ...base.nodes[1]!, id: "w-0", name: "worker-0", lifecycle: "ready", schedulable: true, capacityMemoryGiB: 512, allocatedMemoryGiB: 128 },
        { ...base.nodes[2]!, id: "w-1", name: "worker-1", lifecycle: "draining", schedulable: false, capacityMemoryGiB: 512, allocatedMemoryGiB: 160 },
      ],
      workloads: [
        ...base.workloads,
        {
          id: "vm-sql",
          name: "sql-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 1,
          availableReplicas: 1,
          memoryPerReplicaGiB: 64,
          vm: {
            evictionStrategy: "LiveMigrate",
            liveMigratable: true,
            status: "Migrating",
            runStrategy: "Always",
            launcherOutdated: true,
            guestOs: "Windows Server 2022",
            storageAccessMode: "ReadWriteMany",
            migrationsLast24h: 2,
          },
        },
        {
          id: "vm-legacy",
          name: "legacy-erp-db",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 5,
          availableReplicas: 1,
          memoryPerReplicaGiB: 32,
          vm: {
            evictionStrategy: "LiveMigrate",
            liveMigratable: false,
            notMigratableReason: "DisksNotLiveMigratable",
            notMigratableMessage:
              "cannot migrate VMI: PVC legacy-erp-db-disk is not shared, live migration requires that all PVCs must be shared (using ReadWriteMany access mode)",
            status: "Running",
            runStrategy: "Always",
            launcherOutdated: false,
            guestOs: "RHEL 9",
            storageAccessMode: "ReadWriteOnce",
            migrationsLast24h: 0,
          },
        },
        {
          id: "vm-gpu",
          name: "ml-gpu-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 6,
          availableReplicas: 0,
          memoryPerReplicaGiB: 32,
          vm: {
            evictionStrategy: "None",
            liveMigratable: false,
            notMigratableReason: "HostDeviceNotLiveMigratable",
            notMigratableMessage: "VMI uses a PCI host devices",
            status: "Stopped",
            runStrategy: "Always",
            launcherOutdated: false,
            guestOs: "RHEL 9",
            storageAccessMode: "ReadWriteMany",
            migrationsLast24h: 12,
          },
        },
      ],
      pods: [
        ...base.pods,
        { id: "virt-launcher-sql-01", workloadId: "vm-sql", nodeId: "w-1", phase: "running", migrationId: "mig-1" },
        { id: "virt-launcher-legacy", workloadId: "vm-legacy", nodeId: "w-1", phase: "running" },
      ],
      migrations: [
        {
          id: "mig-1",
          name: "kubevirt-evacuation-7x2kq",
          workloadId: "vm-sql",
          podId: "virt-launcher-sql-01",
          sourceNodeId: "w-1",
          targetNodeId: "w-0",
          phase: "Running",
          progress: 0.64,
          trigger: "evacuation",
          startedAtSimSeconds: 840,
        },
      ],
    });

    const summary = summarizeVirtualMachines(snap);
    expect(summary).not.toBeNull();
    expect(summary!.totalCount).toBe(3);
    expect(summary!.migratingCount).toBe(1);
    expect(summary!.runningCount).toBe(1);
    expect(summary!.stoppedCount).toBe(1);
    expect(summary!.notMigratableCount).toBe(2);
    expect(summary!.blockingCount).toBe(1);
    expect(summary!.outdatedCount).toBe(1);
    expect(summary!.totalMemoryGiB).toBe(128);

    const sql = summary!.rows.find((r) => r.workloadId === "vm-sql")!;
    expect(sql.nodeName).toBe("worker-1");
    expect(sql.targetNodeName).toBe("worker-0");
    expect(sql.activeMigrationProgressPct).toBe(64);
    expect(sql.liveMigratableText).toBe("True");
    expect(sql.outdatedText).toBe("Yes");
    expect(sql.storageShortLabel).toBe("RWX");
    expect(sql.excessiveMigrations).toBe(false);

    const legacy = summary!.rows.find((r) => r.workloadId === "vm-legacy")!;
    expect(legacy.liveMigratableText).toBe("False");
    expect(legacy.evictionBlocksDrain).toBe(true);
    expect(legacy.isBlockingDrain).toBe(true);
    expect(legacy.notMigratableReason).toBe("DisksNotLiveMigratable");
    expect(legacy.storageShortLabel).toBe("RWO");

    const gpu = summary!.rows.find((r) => r.workloadId === "vm-gpu")!;
    expect(gpu.nodeName).toBe("—");
    expect(gpu.evictionBlocksDrain).toBe(false);
    expect(gpu.isBlockingDrain).toBe(false);
    expect(gpu.excessiveMigrations).toBe(true);
  });

  it("summarizes live migrations sorted active-first then most-recently-finished with routes and failures", () => {
    // Lessons 1-5 snapshots with undefined migrations return null
    expect(summarizeMigrations(makeSnapshot())).toBeNull();

    // Empty migrations array still returns a valid summary for Lesson 6 idle state
    const empty = summarizeMigrations(makeSnapshot({ migrations: [] }));
    expect(empty).not.toBeNull();
    expect(empty!.totalCount).toBe(0);

    const base = makeSnapshot();
    const snap = makeSnapshot({
      simSeconds: 1000,
      workloads: [
        {
          id: "vm-a",
          name: "erp-app-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 2,
          colorIndex: 0,
          availableReplicas: 1,
          memoryPerReplicaGiB: 16,
          vm: { evictionStrategy: "LiveMigrate", liveMigratable: true, status: "Migrating" },
        },
        {
          id: "vm-b",
          name: "sql-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 1,
          availableReplicas: 1,
          memoryPerReplicaGiB: 64,
          vm: { evictionStrategy: "LiveMigrate", liveMigratable: true, status: "Running" },
        },
        {
          id: "vm-c",
          name: "ci-runner-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 2,
          colorIndex: 2,
          availableReplicas: 1,
          memoryPerReplicaGiB: 8,
          vm: { evictionStrategy: "LiveMigrate", liveMigratable: true, status: "Migrating" },
        },
      ],
      migrations: [
        {
          id: "m-done",
          name: "kubevirt-evacuation-old01",
          workloadId: "vm-b",
          podId: "p-b",
          sourceNodeId: "w-1",
          targetNodeId: "w-0",
          phase: "Succeeded",
          progress: 1,
          trigger: "evacuation",
          startedAtSimSeconds: 700,
          finishedAtSimSeconds: 760,
        },
        {
          id: "m-pending",
          name: "kubevirt-workload-update-q2x9a",
          workloadId: "vm-c",
          podId: "p-c",
          sourceNodeId: "w-1",
          phase: "Pending",
          progress: 0,
          trigger: "workload-update",
          startedAtSimSeconds: 980,
        },
        {
          id: "m-failed",
          name: "kubevirt-migrate-vm-f4k2p",
          workloadId: "vm-b",
          podId: "p-b",
          sourceNodeId: "w-1",
          targetNodeId: "w-0",
          phase: "Failed",
          progress: 0.42,
          trigger: "manual",
          startedAtSimSeconds: 800,
          finishedAtSimSeconds: 950,
          failureReason: "Live migration stuck for 150 seconds and has been aborted",
        },
        {
          id: "m-running",
          name: "kubevirt-evacuation-7x2kq",
          workloadId: "vm-a",
          podId: "p-a",
          sourceNodeId: "w-1",
          targetNodeId: "w-0",
          phase: "Running",
          progress: 0.72,
          trigger: "evacuation",
          startedAtSimSeconds: 960,
        },
      ],
    });

    const summary = summarizeMigrations(snap)!;
    expect(summary.totalCount).toBe(4);
    expect(summary.activeCount).toBe(2);
    expect(summary.runningCount).toBe(1);
    expect(summary.queuedCount).toBe(1);
    expect(summary.succeededCount).toBe(1);
    expect(summary.failedCount).toBe(1);

    // Running first, then Pending, then most-recently-finished Failed (950), then Succeeded (760)
    expect(summary.rows.map((r) => r.id)).toEqual(["m-running", "m-pending", "m-failed", "m-done"]);
    expect(summary.rows[0]!.vmiName).toBe("erp-app-01");
    expect(summary.rows[0]!.routeText).toBe("worker-1 → worker-0");
    expect(summary.rows[0]!.progressPct).toBe(72);
    expect(summary.rows[0]!.triggerLabel).toBe("Evacuation");

    expect(summary.rows[1]!.routeText).toBe("worker-1 → scheduling…");
    expect(summary.rows[1]!.triggerLabel).toBe("Workload update");

    expect(summary.rows[2]!.failureReason).toBe("Live migration stuck for 150 seconds and has been aborted");
    expect(summary.rows[2]!.triggerLabel).toBe("Manual");
    expect(summary.rows[2]!.durationText).toBe("2m 30s");
  });

  it("computes per-worker memory headroom bars and spare-memory formula only when capacityMemoryGiB is set", () => {
    // Lessons 1-5 without capacityMemoryGiB -> strictly undefined
    const plainGroups = summarizeGroups(makeSnapshot());
    expect(plainGroups.every((g) => g.memoryHeadroom === undefined)).toBe(true);
    expect(plainGroups.flatMap((g) => g.nodes).every((n) => n.memory === undefined)).toBe(true);

    const base = makeSnapshot();
    const packed = makeSnapshot({
      nodes: [
        { ...base.nodes[0]!, capacityMemoryGiB: 128, allocatedMemoryGiB: 32 },
        { ...base.nodes[1]!, id: "w-0", name: "worker-0", lifecycle: "ready", schedulable: true, capacityMemoryGiB: 512, allocatedMemoryGiB: 448 },
        { ...base.nodes[2]!, id: "w-1", name: "worker-1", lifecycle: "ready", schedulable: true, capacityMemoryGiB: 512, allocatedMemoryGiB: 448 },
        { ...base.nodes[1]!, id: "w-2", name: "worker-2", lifecycle: "ready", schedulable: true, capacityMemoryGiB: 512, allocatedMemoryGiB: 448 },
      ],
      groups: [
        { ...base.groups[0]!, id: "master", nodeIds: ["cp-0"] },
        { ...base.groups[1]!, id: "worker", nodeIds: ["w-0", "w-1", "w-2"], maxUnavailable: 2, updatedCount: 0, updatingCount: 0 },
      ],
    });

    const groups = summarizeGroups(packed);
    // Control-plane-only group skips worker drain spare-memory summary
    const master = groups.find((g) => g.id === "master")!;
    expect(master.memoryHeadroom).toBeUndefined();
    expect(master.nodes[0]!.memory?.text).toBe("32/128 GiB");

    const worker = groups.find((g) => g.id === "worker")!;
    expect(worker.memoryHeadroom).toBeDefined();
    expect(worker.memoryHeadroom!.highestNodeAllocatedGiB).toBe(448);
    expect(worker.memoryHeadroom!.requiredSpareGiB).toBe(896);
    expect(worker.memoryHeadroom!.landingFreeGiB).toBe(64);
    expect(worker.memoryHeadroom!.hasEnoughSpare).toBe(false);
    expect(worker.nodes[0]!.memory).toMatchObject({
      allocatedGiB: 448,
      capacityGiB: 512,
      freeGiB: 64,
      pct: 88,
      text: "448/512 GiB",
      freeText: "64 GiB free",
    });

    // When guest VMs are present, peak uses VM memory allocations per node (excluding container pods)
    const withVmPods = makeSnapshot({
      nodes: [
        { ...base.nodes[1]!, id: "w-0", name: "worker-0", lifecycle: "ready", schedulable: true, capacityMemoryGiB: 256, allocatedMemoryGiB: 120 },
        { ...base.nodes[2]!, id: "w-1", name: "worker-1", lifecycle: "ready", schedulable: true, capacityMemoryGiB: 256, allocatedMemoryGiB: 80 },
        { ...base.nodes[1]!, id: "w-2", name: "worker-2", lifecycle: "ready", schedulable: true, capacityMemoryGiB: 256, allocatedMemoryGiB: 100 },
      ],
      groups: [
        { ...base.groups[1]!, id: "worker", nodeIds: ["w-0", "w-1", "w-2"], maxUnavailable: 2, updatedCount: 0, updatingCount: 0 },
      ],
      workloads: [
        { id: "container-app", name: "web-frontend", kind: "app", replicas: 1, cpuPerReplica: 2, colorIndex: 0, availableReplicas: 1, memoryPerReplicaGiB: 24 },
        {
          id: "vm-sql",
          name: "sql-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 1,
          availableReplicas: 1,
          memoryPerReplicaGiB: 64,
          vm: { evictionStrategy: "LiveMigrate", liveMigratable: true, status: "Running" },
        },
        {
          id: "vm-db",
          name: "legacy-erp-db",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 2,
          availableReplicas: 1,
          memoryPerReplicaGiB: 32,
          vm: { evictionStrategy: "LiveMigrate", liveMigratable: true, status: "Running" },
        },
      ],
      pods: [
        { id: "p-web", workloadId: "container-app", nodeId: "w-0", phase: "running" },
        { id: "p-sql", workloadId: "vm-sql", nodeId: "w-0", phase: "running" },
        { id: "p-db", workloadId: "vm-db", nodeId: "w-0", phase: "running" },
      ],
    });
    const vmWorker = summarizeGroups(withVmPods).find((g) => g.id === "worker")!;
    // Peak VM memory on w-0 is 64 + 32 = 96 GiB (excluding 24 GiB container pod -> 120 GiB total)
    expect(vmWorker.memoryHeadroom!.highestNodeAllocatedGiB).toBe(96);
    expect(vmWorker.memoryHeadroom!.requiredSpareGiB).toBe(192);
    expect(vmWorker.memoryHeadroom!.formulaText).toContain("192 GiB needed (2 × 96 GiB VM peak)");
  });

  it("carries VM metadata onto debrief availability rows without altering non-VM workloads", () => {
    const report: ScoreReport = {
      availabilityByWorkload: { pg: 1, "vm-sql": 1, "vm-gpu": 0.96 },
      sloMet: { pg: true, "vm-sql": true, "vm-gpu": false },
      durationSimSeconds: 4200,
      mistakes: [],
      total: 88,
      debrief: [{ title: "VM Migrations", body: "sql-01: 2 migrations\nml-gpu-01: 0 migrations (shut down)" }],
    };
    const vm = buildDebriefViewModel(report, [
      { id: "pg", name: "postgres", kind: "app", colorIndex: 5, sloTarget: 0.995 },
      {
        id: "vm-sql",
        name: "sql-01",
        kind: "app",
        colorIndex: 1,
        sloTarget: 0.999,
        vm: { evictionStrategy: "LiveMigrate", liveMigratable: true, status: "Running", launcherOutdated: false, migrationsLast24h: 2 },
      },
      {
        id: "vm-gpu",
        name: "ml-gpu-01",
        kind: "app",
        colorIndex: 6,
        sloTarget: 0.99,
        vm: { evictionStrategy: "None", liveMigratable: false, status: "Running", launcherOutdated: true, migrationsLast24h: 0 },
      },
    ]);
    expect(vm.availabilityRows[0]!.isVm).toBeUndefined();
    expect(vm.availabilityRows[1]).toMatchObject({
      name: "sql-01",
      isVm: true,
      launcherOutdated: false,
      migrationsLast24h: 2,
      sloMet: true,
    });
    expect(vm.availabilityRows[2]).toMatchObject({
      name: "ml-gpu-01",
      isVm: true,
      launcherOutdated: true,
      sloMet: false,
    });
  });
});

describe("network overlay toggle and keyboard shortcut", () => {
  it("resolves N / n shortcut on run screen and defaults overlay from snapshot.network", () => {
    const scenarios = [{ id: "happy", hotkey: "1", title: "Happy path", summary: "" }];
    expect(
      resolveKeyAction({
        key: "n",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "toggle-network-overlay" });
    expect(
      resolveKeyAction({
        key: "N",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "run",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toEqual({ type: "toggle-network-overlay" });
    expect(
      resolveKeyAction({
        key: "n",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        screen: "title",
        hasDecisionFocus: false,
        isTypingTarget: false,
        scenarios,
      }),
    ).toBeNull();

    expect(resolveNetworkOverlayDefault(makeSnapshot())).toBe(false);
    expect(
      resolveNetworkOverlayDefault(
        makeSnapshot({
          network: { devices: [], links: [] },
        }),
      ),
    ).toBe(true);
  });
});

describe("network maintenance view models (Goal 2)", () => {
  it("partitions change-window steps out of cluster components and summarizes step states", () => {
    const components = [
      {
        id: "kcm",
        name: "kube-controller-manager",
        group: "ClusterOperators",
        version: "4.22.24",
        available: true,
        progressing: false,
        degraded: false,
      },
      {
        id: "cw-0",
        name: "leaf-a1",
        group: "change-window",
        version: "10.6.1",
        available: true,
        progressing: false,
        degraded: false,
        message: "complete",
      },
      {
        id: "cw-1",
        name: "leaf-b1",
        group: "change-window",
        version: "10.4.2",
        available: false,
        progressing: true,
        degraded: false,
        message: "reloading",
      },
      {
        id: "cw-2",
        name: "leaf-c1",
        group: "change-window",
        version: "10.4.2",
        available: false,
        progressing: false,
        degraded: true,
        message: "held",
      },
    ];

    const part = partitionComponents(components, []);
    expect(part.clusterComponents.map((c) => c.id)).toEqual(["kcm"]);
    expect(part.changeWindowComponents.map((c) => c.id)).toEqual(["cw-0", "cw-1", "cw-2"]);

    const cw = summarizeChangeWindow(components)!;
    expect(cw.totalSteps).toBe(3);
    expect(cw.completedCount).toBe(1);
    expect(cw.activeStepLabel).toBe("leaf-b1");
    expect(cw.hasWarning).toBe(true);
    expect(cw.hasFailed).toBe(false);
    expect(cw.steps[0]).toMatchObject({ index: 1, isComplete: true, isCurrent: false, statusTone: "done" });
    expect(cw.steps[1]).toMatchObject({ index: 2, isComplete: false, isCurrent: true, statusTone: "active", statusText: "reloading" });
    expect(cw.steps[2]).toMatchObject({ index: 3, isComplete: false, isCurrent: false, statusTone: "warning", statusText: "held" });
  });

  it("summarizes devices, bonds with explicit up/down/flapping text, VIPs, and zone-mode notices", () => {
    expect(summarizeNetwork(makeSnapshot())).toBeNull();

    const snap = makeSnapshot({
      fromVersion: "10.4.2",
      toVersion: "10.6.1",
      clusterVersion: "4.22.24",
      datacenter: {
        racks: [],
        servers: [],
        networkDevices: [
          { id: "leaf-a1", name: "leaf-a1", kind: "leaf-switch", rackId: "rack-a", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
          { id: "leaf-c1", name: "leaf-c1", kind: "leaf-switch", rackId: "rack-c", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
          { id: "leaf-c2", name: "leaf-c2", kind: "leaf-switch", rackId: "rack-c", slotU: 41, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
          { id: "spine-1", name: "spine-1", kind: "spine-switch", rackId: "rack-net", slotU: 42, heightU: 1, model: "1U 32-port 100G spine switch", portCount: 32 },
          { id: "router-1", name: "router-1", kind: "router", rackId: "rack-net", slotU: 38, heightU: 2, model: "2U edge router", portCount: 16 },
        ],
        networkLinks: [
          { id: "w4-f0", a: { kind: "server", id: "w-1", port: "ens1f0" }, b: { kind: "device", id: "leaf-c1", port: "2" }, role: "data", bond: "bond0" },
          { id: "w4-f1", a: { kind: "server", id: "w-1", port: "ens1f1" }, b: { kind: "device", id: "leaf-c2", port: "2" }, role: "data", bond: "bond0" },
          { id: "w0-f0", a: { kind: "server", id: "w-0", port: "ens1f0" }, b: { kind: "device", id: "leaf-a1", port: "1" }, role: "data", bond: "bond0" },
        ],
      },
      nodes: [
        { id: "cp-0", name: "cp-0", role: "control-plane", groupId: "master", lifecycle: "ready", schedulable: false, version: "4.22.24", power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 4, readyCondition: "True", unreachable: false },
        { id: "w-0", name: "worker-0", role: "worker", groupId: "worker", lifecycle: "ready", schedulable: true, version: "4.22.24", power: "on", healthLed: "green", capacityCpu: 16, allocatedCpu: 6, readyCondition: "True", unreachable: false },
        { id: "w-1", name: "worker-4", role: "worker", groupId: "worker", lifecycle: "not-ready", schedulable: true, version: "4.22.24", power: "on", healthLed: "amber", capacityCpu: 16, allocatedCpu: 4, readyCondition: "Unknown", unreachable: true, taints: ["node.kubernetes.io/unreachable:NoSchedule", "node.kubernetes.io/unreachable:NoExecute"], activity: "pods deleted in 4:52" },
      ],
      components: [
        {
          id: "kube-controller-manager",
          name: "kube-controller-manager",
          group: "ClusterOperators",
          version: "4.22.24",
          available: true,
          progressing: false,
          degraded: false,
          message: "Zone mode: PartialDisruption — evictions paused",
        },
      ],
      network: {
        devices: [
          { id: "leaf-a1", status: "up", firmware: "10.6.1" },
          { id: "leaf-c1", status: "rebooting", firmware: "10.4.2", activity: "reloading" },
          { id: "leaf-c2", status: "upgrading", firmware: "10.4.2", progress: 0.5, activity: "installing new image" },
          { id: "spine-1", status: "down", firmware: "10.4.2" },
          { id: "router-1", status: "up", firmware: "10.4.2" },
        ],
        links: [
          { id: "w4-f0", status: "down", active: false, failureCount: 1 },
          { id: "w4-f1", status: "down", active: false, failureCount: 1 },
          { id: "w0-f0", status: "up", active: true, flapping: true, failureCount: 3 },
        ],
        bonds: [
          { serverId: "w-1", name: "bond0", mode: "fault-tolerance (active-backup)", memberLinkIds: ["w4-f0", "w4-f1"], status: "down" },
          { serverId: "w-0", name: "bond0", mode: "fault-tolerance (active-backup)", memberLinkIds: ["w0-f0"], activeLinkId: "w0-f0", status: "up" },
        ],
        vips: [
          { id: "api-vip", name: "API VIP", holderNodeId: "cp-0" },
          { id: "ingress-vip", name: "Ingress VIP", holderNodeId: "w-1" },
          { id: "offline-vip", name: "Test VIP" },
        ],
      },
    });

    const vm = summarizeNetwork(snap)!;
    expect(vm.totalDevices).toBe(5);
    expect(vm.upDevices).toBe(2);
    expect(vm.upgradingDevices).toBe(1);
    expect(vm.rebootingDevices).toBe(1);
    expect(vm.downDevices).toBe(1);
    expect(vm.devices[0]).toMatchObject({ name: "leaf-a1", kindLabel: "Leaf", statusLabel: "Up", firmware: "10.6.1", isTargetFirmware: true });
    expect(vm.devices[2]).toMatchObject({ name: "leaf-c2", statusLabel: "Upgrading 50%", activity: "installing new image" });
    expect(vm.devices[3]).toMatchObject({ name: "spine-1", kindLabel: "Spine", statusLabel: "Down" });
    expect(vm.devices[4]).toMatchObject({ name: "router-1", kindLabel: "Router", statusLabel: "Up" });

    expect(vm.downBonds).toBe(1);
    expect(vm.flappingBonds).toBe(1);
    expect(vm.bonds[0]).toMatchObject({ nodeName: "worker-4", bondName: "bond0", activeInterface: "None", statusLabel: "Down" });
    expect(vm.bonds[0]!.members.map((m) => `${m.interfaceName} ${m.statusText}`)).toEqual(["ens1f0 down", "ens1f1 down"]);
    expect(vm.bonds[1]).toMatchObject({ nodeName: "worker-0", activeInterface: "ens1f0", hasFlapping: true, statusLabel: "Flapping" });
    expect(vm.bonds[1]!.members[0]!.statusText).toBe("up (flapping)");

    expect(vm.vips[0]).toMatchObject({ name: "API VIP", holderNodeName: "cp-0", statusTone: "active", statusLabel: "Active" });
    expect(vm.vips[1]).toMatchObject({ name: "Ingress VIP", holderNodeName: "worker-4", statusTone: "unreachable", statusLabel: "Unreachable" });
    expect(vm.vips[2]).toMatchObject({ name: "Test VIP", statusTone: "offline", statusLabel: "Offline / Unassigned" });
    expect(vm.zoneModeNotice).toEqual({
      text: "Zone mode: PartialDisruption — evictions paused",
      isFullDisruption: false,
    });
  });

  it("formats oc get nodes STATUS, readyCondition, taints, and unreachable/Terminating pods without altering lessons 1-6", () => {
    // Lessons 1-6 baseline leaves nodeStatusText undefined
    const baseGroups = summarizeGroups(makeSnapshot());
    expect(baseGroups[0]!.nodes[0]!.nodeStatusText).toBeUndefined();

    const netSnap = makeSnapshot({
      fromVersion: "10.4.2",
      toVersion: "10.6.1",
      clusterVersion: "4.22.24",
      network: { devices: [], links: [] },
      nodes: [
        { id: "cp-0", name: "cp-0", role: "control-plane", groupId: "master", lifecycle: "ready", schedulable: false, version: "4.22.24", power: "on", healthLed: "green", capacityCpu: 8, allocatedCpu: 4, readyCondition: "True", unreachable: false },
        { id: "cp-1", name: "cp-1", role: "control-plane", groupId: "master", lifecycle: "not-ready", schedulable: false, version: "4.22.24", power: "on", healthLed: "amber", capacityCpu: 8, allocatedCpu: 4, readyCondition: "Unknown", unreachable: true },
        { id: "w-0", name: "worker-0", role: "worker", groupId: "worker", lifecycle: "cordoned", schedulable: false, version: "4.22.24", power: "on", healthLed: "amber", capacityCpu: 16, allocatedCpu: 4, readyCondition: "True", unreachable: false },
        { id: "w-1", name: "worker-4", role: "worker", groupId: "worker", lifecycle: "not-ready", schedulable: true, version: "4.22.24", power: "on", healthLed: "amber", capacityCpu: 16, allocatedCpu: 4, readyCondition: "Unknown", unreachable: true, taints: ["node.kubernetes.io/unreachable:NoSchedule", "node.kubernetes.io/unreachable:NoExecute"] },
        { id: "w-2", name: "worker-5", role: "worker", groupId: "worker", lifecycle: "not-ready", schedulable: false, version: "4.22.24", power: "on", healthLed: "amber", capacityCpu: 16, allocatedCpu: 0, readyCondition: "Unknown", unreachable: true },
      ],
      groups: [
        { id: "master", name: "master", nodeIds: ["cp-0", "cp-1"], paused: false, maxUnavailable: 1, updatedCount: 1, updatingCount: 0, degradedCount: 1 },
        { id: "worker", name: "worker", nodeIds: ["w-0", "w-1", "w-2"], paused: false, maxUnavailable: 1, updatedCount: 1, updatingCount: 0, degradedCount: 2 },
      ],
      workloads: [
        { id: "pg", name: "postgres", kind: "app", controller: "StatefulSet", replicas: 1, cpuPerReplica: 2, colorIndex: 5, availableReplicas: 0 },
        { id: "web", name: "web-frontend", kind: "app", controller: "Deployment", replicas: 2, cpuPerReplica: 1, colorIndex: 0, availableReplicas: 1 },
      ],
      pods: [
        { id: "postgres-0", workloadId: "pg", nodeId: "w-1", phase: "terminating", unreachable: true },
        { id: "web-0", workloadId: "web", nodeId: "w-0", phase: "running", unreachable: false },
        { id: "web-1", workloadId: "web", nodeId: "w-1", phase: "running", unreachable: true },
      ],
    });

    const groups = summarizeGroups(netSnap);
    const master = groups.find((g) => g.id === "master")!;
    const worker = groups.find((g) => g.id === "worker")!;

    expect(master.nodes[0]!.nodeStatusText).toBe("Ready");
    expect(master.nodes[0]!.readyCondition).toBe("True");
    expect(master.nodes[1]!.nodeStatusText).toBe("NotReady");
    expect(master.nodes[1]!.readyCondition).toBe("Unknown");

    expect(worker.nodes[0]!.nodeStatusText).toBe("Ready,SchedulingDisabled");
    expect(worker.nodes[1]!.nodeStatusText).toBe("NotReady");
    expect(worker.nodes[1]!.taints).toEqual([
      "node.kubernetes.io/unreachable:NoSchedule",
      "node.kubernetes.io/unreachable:NoExecute",
    ]);
    expect(worker.nodes[2]!.nodeStatusText).toBe("NotReady,SchedulingDisabled");

    const workloads = summarizeWorkloads(netSnap);
    expect(workloads[0]).toMatchObject({
      name: "postgres",
      controller: "StatefulSet",
      terminatingCount: 1,
      unreachableCount: 1,
    });
    expect(workloads[0]!.affectedPods[0]).toMatchObject({
      id: "postgres-0",
      nodeName: "worker-4",
      phaseLabel: "Terminating",
      unreachable: true,
    });
    expect(workloads[1]).toMatchObject({
      name: "web-frontend",
      controller: "Deployment",
      unreachableCount: 1,
      terminatingCount: 0,
    });
  });
});

describe("storage view models (Lesson 8)", () => {
  it("formats binary throughput, TiB capacity, CRUSH locations, and PG state tones", () => {
    expect(formatBytesPerSec(0)).toBe("0 B/s");
    expect(formatBytesPerSec(512)).toBe("512 B/s");
    expect(formatBytesPerSec(1536)).toBe("1.5 KiB/s");
    expect(formatBytesPerSec(400 * 1024 * 1024)).toBe("400 MiB/s");
    expect(formatBytesPerSec(1.5 * 1024 * 1024 * 1024)).toBe("1.5 GiB/s");

    expect(formatStorageTiB(0)).toBe("0 TiB");
    expect(formatStorageTiB(0.5)).toBe("512 GiB");
    expect(formatStorageTiB(18.9)).toBe("18.9 TiB");
    expect(formatStorageTiB(42.0)).toBe("42 TiB");

    expect(parseCrushLocation("root=default,rack=rack-b,host=worker-3")).toEqual({
      root: "default",
      rack: "rack-b",
      host: "worker-3",
    });
    expect(parseCrushLocation("root=default,host=worker-4")).toEqual({
      root: "default",
      host: "worker-4",
    });

    expect(classifyPgStateTone("active+clean").tone).toBe("clean");
    expect(classifyPgStateTone("active+undersized+degraded").tone).toBe("degraded");
    expect(classifyPgStateTone("active+undersized+degraded+remapped+backfilling").tone).toBe("recovering");
    expect(classifyPgStateTone("active+undersized+degraded+remapped+backfill_toofull").tone).toBe("blocked");
    expect(classifyPgStateTone("undersized+degraded+peered").tone).toBe("blocked");
    expect(classifyPgStateTone("down").tone).toBe("blocked");
  });

  it("returns null for snapshots without snapshot.storage and defaults network overlay on when snapshot.storage is present", () => {
    const plain = makeSnapshot();
    expect(summarizeStorage(plain)).toBeNull();
    expect(resolveNetworkOverlayDefault(plain)).toBe(false);

    const withStorage = makeSnapshot({
      storage: {
        name: "ocs-storagecluster-cephcluster",
        health: "HEALTH_OK",
        checks: [],
        failureDomain: "rack",
        replicas: { size: 3, minSize: 2 },
        osds: [],
        disks: [],
        monitors: [],
        pgStates: [],
        pgTotal: 0,
        usage: { usedTiB: 10, totalTiB: 40 },
        ratios: { nearfull: 0.75, backfillfull: 0.8, full: 0.85 },
        flags: [],
      },
    });
    expect(resolveNetworkOverlayDefault(withStorage)).toBe(true);
  });

  it("summarizes storage health, sorted checks, dynamic ratios, PGs, recovery flows, flags, monitors, OSDs, and unassigned disks", () => {
    const snap = makeSnapshot({
      datacenter: {
        racks: [],
        servers: [],
        disks: [
          { id: "d-0", serverId: "w-0", bay: 0, sizeTiB: 3.49, model: "3.84 TB NVMe" },
          { id: "d-1", serverId: "w-1", bay: 1, sizeTiB: 3.49, model: "3.84 TB NVMe" },
          { id: "d-new", serverId: "w-1", bay: 0, sizeTiB: 3.49, model: "3.84 TB NVMe" },
        ],
      },
      storage: {
        name: "custom-storage-cluster",
        health: "HEALTH_WARN",
        checks: [
          {
            code: "PG_DEGRADED",
            severity: "HEALTH_WARN",
            summary: "Degraded data redundancy: 600/3600 objects degraded (16.667%), 60 pgs degraded, 60 pgs undersized",
            detail: ["pg 1.a is active+undersized+degraded, acting [4,0]"],
          },
          {
            code: "OSD_DOWN",
            severity: "HEALTH_WARN",
            summary: "1 osds down",
            detail: ["osd.7 (root=default,rack=rack-b,host=worker-1) is down"],
          },
        ],
        failureDomain: "rack",
        replicas: { size: 3, minSize: 2 },
        osds: [
          {
            id: 7,
            diskId: "d-1",
            nodeId: "w-1",
            up: false,
            in: false,
            status: "down",
            usedFraction: 0.45,
            crushLocation: "root=default,rack=rack-b,host=worker-1",
            pgCount: 0,
          },
          {
            id: 0,
            diskId: "d-0",
            nodeId: "w-0",
            up: true,
            in: true,
            status: "up",
            usedFraction: 0.87,
            crushLocation: "root=default,rack=rack-a,host=worker-0",
            pgCount: 52,
          },
        ],
        disks: [
          { id: "d-0", health: "ok", osdId: 0 },
          { id: "d-1", health: "failed", osdId: 7 },
          { id: "d-new", health: "new" },
        ],
        monitors: [
          { name: "a", nodeId: "w-0", inQuorum: true },
          { name: "b", nodeId: "w-1", inQuorum: true },
          { name: "c", nodeId: "cp-0", inQuorum: false },
        ],
        pgStates: [
          { state: "active+undersized+degraded+remapped+backfilling", count: 60 },
          { state: "active+clean", count: 125 },
        ],
        pgTotal: 185,
        degradedObjects: { degraded: 600, total: 3600 },
        usage: { usedTiB: 31, totalTiB: 40 },
        // Non-ODF custom ratios to verify dynamic threshold evaluation
        ratios: { nearfull: 0.85, backfillfull: 0.9, full: 0.95 },
        flags: ["noout"],
        bucketFlags: [{ bucket: "rack-b", flags: ["noout"] }],
        recovery: {
          bytesPerSec: 400 * 1024 * 1024,
          objectsPerSec: 100,
          flows: [{ fromNodeId: "w-0", toNodeId: "w-1", pgs: 20 }],
        },
      },
    });

    const vm = summarizeStorage(snap)!;
    expect(vm.health).toBe("HEALTH_WARN");
    expect(vm.healthIcon).toBe("warning");
    expect(vm.replicasLabel).toBe("size 3 / min_size 2");
    expect(vm.checks.map((c) => c.code)).toEqual(["OSD_DOWN", "PG_DEGRADED"]);
    expect(vm.flags).toEqual(["noout"]);
    expect(vm.bucketFlags).toEqual([{ bucket: "rack-b", flags: ["noout"] }]);

    // Dynamic ratio evaluation: 31/40 = 77.5% is below custom nearfull 85% -> Normal
    expect(vm.usage.nearfullPct).toBe(85);
    expect(vm.usage.backfillfullPct).toBe(90);
    expect(vm.usage.fullPct).toBe(95);
    expect(vm.usage.thresholdStatus).toBe("ok");

    // Monitors quorum (2 of 3 -> warning, still has quorum)
    expect(vm.monitorsSummaryText).toBe("3 daemons, quorum a,b");
    expect(vm.monitorsQuorumTone).toBe("warning");
    expect(vm.monitors[2]).toMatchObject({ name: "c", nodeName: "cp-0", inQuorum: false, statusLabel: "Down" });

    // PG states sorted descending by count
    expect(vm.pgStates.map((p) => p.state)).toEqual([
      "active+clean",
      "active+undersized+degraded+remapped+backfilling",
    ]);
    expect(vm.degradedObjects?.text).toBe("600/3600 objects degraded (16.667%)");

    // Recovery readout
    expect(vm.recovery).toMatchObject({
      rateText: "400 MiB/s",
      objectsText: "100 objects/s",
      flowCount: 1,
      flowPgsTotal: 20,
    });
    expect(vm.recovery?.flows[0]).toMatchObject({ fromNodeName: "worker-0", toNodeName: "worker-1", pgs: 20 });

    // OSDs sorted ascending by id; osd.0 at 87% is >= custom nearfull 85%
    expect(vm.osds.map((o) => o.label)).toEqual(["osd.0", "osd.7"]);
    expect(vm.osds[0]).toMatchObject({
      host: "worker-0",
      rack: "rack-a",
      up: true,
      in: true,
      usedPct: 87,
      usedTone: "nearfull",
      diskHealth: "ok",
      diskHealthLabel: "OK",
      pgCount: 52,
    });
    expect(vm.osds[1]).toMatchObject({
      host: "worker-1",
      rack: "rack-b",
      up: false,
      in: false,
      status: "down",
      inOutLabel: "out",
      diskHealth: "failed",
      diskHealthLabel: "Failed",
    });

    // Unassigned replacement disk surfaced separately
    expect(vm.unassignedDisks).toHaveLength(1);
    expect(vm.unassignedDisks[0]).toMatchObject({
      id: "d-new",
      serverName: "worker-1",
      bay: 0,
      health: "new",
      healthLabel: "New",
    });
  });

  it("marks workloads with storageBlocked=true as locked/error while keeping running pods counted and leaving lessons 1-7 unchanged", () => {
    const plainWorkloads = summarizeWorkloads(makeSnapshot());
    expect(plainWorkloads.every((w) => w.storageBlocked === false)).toBe(true);

    const blockedSnap = makeSnapshot({
      workloads: [
        {
          id: "pg",
          name: "postgres",
          kind: "app",
          controller: "StatefulSet",
          replicas: 1,
          cpuPerReplica: 2,
          colorIndex: 5,
          availableReplicas: 0,
          storageBlocked: true,
        },
        {
          id: "web",
          name: "web-frontend",
          kind: "app",
          controller: "Deployment",
          replicas: 1,
          cpuPerReplica: 1,
          colorIndex: 0,
          availableReplicas: 1,
        },
      ],
      pods: [
        { id: "postgres-0", workloadId: "pg", nodeId: "w-0", phase: "running" },
        { id: "web-0", workloadId: "web", nodeId: "w-0", phase: "running" },
      ],
    });

    const wms = summarizeWorkloads(blockedSnap);
    expect(wms[0]).toMatchObject({
      name: "postgres",
      storageBlocked: true,
      runningCount: 1,
      availableReplicas: 0,
      readyIcon: "lock",
      readyColor: STATUS_COLORS.failed,
    });
    expect(wms[1]).toMatchObject({
      name: "web-frontend",
      storageBlocked: false,
      runningCount: 1,
      readyIcon: "check",
    });
  });
});

describe("self-healing and host state view models (Lesson 9)", () => {
  it("returns null for snapshots without selfHealing or hostStates (Lessons 1-8 unchanged)", () => {
    const plain = makeSnapshot();
    expect(summarizeSelfHealing(plain)).toBeNull();
    const workloads = summarizeWorkloads(plain);
    expect(workloads.every((w) => w.crashedCount === 0 && w.suspectCount === 0)).toBe(true);
  });

  it("summarizes all selfHealing states, meltdown ratios, hosts, worker capacity, empty healthy cells, and other affected VMs", () => {
    const snap = makeSnapshot({
      simSeconds: 180,
      platformId: "generic-paas",
      platformName: "Generic PaaS",
      vocabulary: {
        node: "VM",
        group: "Instance group",
        component: "Service",
        drain: "Evacuate",
        disruptionRule: "none",
        host: "Hypervisor host",
        workloadInstance: "App instance",
        operation: "Self-Healing",
      },
      datacenter: {
        racks: [
          { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42, zone: "z1" },
          { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42, zone: "z2" },
        ],
        servers: [
          { id: "host-a1", name: "hv-a1", rackId: "rack-a", slotU: 20, formFactor: "2U", model: "2U Server", zone: "z1" },
          { id: "host-b1", name: "hv-b1", rackId: "rack-b", slotU: 20, formFactor: "2U", model: "2U Server", zone: "z2" },
        ],
      },
      nodes: [
        {
          id: "ctrl-0",
          name: "controller/0",
          role: "control-plane",
          groupId: "ctrl",
          lifecycle: "failed",
          schedulable: false,
          version: "11.0.5",
          power: "off",
          healthLed: "red",
          capacityCpu: 4,
          allocatedCpu: 0,
          hostServerId: "host-b1",
          zone: "z2",
          activity: "unresponsive agent",
        },
        {
          id: "cell-0",
          name: "cell/0",
          role: "worker",
          groupId: "cell",
          lifecycle: "ready",
          schedulable: true,
          version: "11.0.5",
          power: "on",
          healthLed: "green",
          capacityCpu: 8,
          allocatedCpu: 4,
          capacityMemoryGiB: 10,
          allocatedMemoryGiB: 6,
          hostServerId: "host-a1",
          zone: "z1",
        },
        {
          id: "cell-1",
          name: "cell/1",
          role: "worker",
          groupId: "cell",
          lifecycle: "ready",
          schedulable: true,
          version: "11.0.5",
          power: "on",
          healthLed: "green",
          capacityCpu: 8,
          allocatedCpu: 0,
          capacityMemoryGiB: 10,
          allocatedMemoryGiB: 0,
          hostServerId: "host-a1",
          zone: "z1",
        },
        {
          id: "cell-2",
          name: "cell/2",
          role: "worker",
          groupId: "cell",
          lifecycle: "failed",
          schedulable: false,
          version: "11.0.5",
          power: "faulted",
          healthLed: "red",
          capacityCpu: 8,
          allocatedCpu: 0,
          capacityMemoryGiB: 10,
          allocatedMemoryGiB: 0,
          hostServerId: "host-b1",
          zone: "z2",
          activity: "unresponsive agent",
        },
      ],
      workloads: [
        {
          id: "app-web",
          name: "web-store",
          kind: "app",
          replicas: 2,
          cpuPerReplica: 1,
          memoryPerReplicaGiB: 2,
          colorIndex: 0,
          availableReplicas: 1,
        },
      ],
      pods: [
        { id: "web-0", workloadId: "app-web", nodeId: "cell-0", phase: "running" },
        { id: "web-1-old", workloadId: "app-web", nodeId: "cell-2", phase: "running", suspect: true },
        { id: "web-1-new", workloadId: "app-web", nodeId: null, phase: "pending", reason: "insufficient resources: memory" },
      ],
      hostStates: [
        { serverId: "host-a1", power: "on", healthLed: "green", activity: "HA restarting VMs" },
        { serverId: "host-b1", power: "faulted", healthLed: "red", activity: "not responding" },
      ],
      selfHealing: {
        name: "Auto-Resurrector",
        enabled: true,
        state: "meltdown",
        unhealthy: 6,
        total: 22,
        detail: "We are in meltdown: 6 of 22 agents unhealthy (27%)",
      },
      alerts: [
        {
          id: "hm-1",
          name: "We are in meltdown",
          severity: "critical",
          message: "Skipping resurrection for instances",
          firedAtSimSeconds: 120,
        },
      ],
    });

    const vm = summarizeSelfHealing(snap)!;
    expect(vm.panelTitle).toBe("Self-Healing");
    expect(vm.system).toMatchObject({
      name: "Auto-Resurrector",
      enabled: true,
      enabledLabel: "Enabled",
      state: "meltdown",
      stateLabel: "Meltdown",
      stateTone: "meltdown",
      unhealthy: 6,
      total: 22,
      unhealthyPct: 27,
      ratioText: "6 / 22 unhealthy (27%)",
      detail: "We are in meltdown: 6 of 22 agents unhealthy (27%)",
    });

    // Worker capacity excludes offline/failed cell-2 from available free capacity:
    // healthy cell-0 (6/10) + cell-1 (0/10) = 6/20 allocated => 14/20 free (70% free)
    expect(vm.workerTotal).toBe(3);
    expect(vm.workerHealthyCount).toBe(2);
    expect(vm.workerUnhealthyCount).toBe(1);
    expect(vm.workerEmptyHealthyCount).toBe(1);
    expect(vm.fleetFreePct).toBe(70);
    // Fleet capacity tone escalates to error because a pod is pending
    expect(vm.fleetCapacityTone).toBe("error");

    // Empty healthy recreated cell-1 is flagged
    const cell1 = vm.workers.find((w) => w.id === "cell-1")!;
    expect(cell1.isEmptyHealthy).toBe(true);
    expect(cell1.instanceCount).toBe(0);

    // Failed cell-2 shows offline capacity and suspect count
    const cell2 = vm.workers.find((w) => w.id === "cell-2")!;
    expect(cell2.stateTone).toBe("error");
    expect(cell2.capacityText).toBe("offline");
    expect(cell2.suspectInstanceCount).toBe(1);
    expect(cell2.activity).toBe("unresponsive agent");

    // Non-worker unhealthy VM is surfaced
    expect(vm.unhealthyOtherNodes).toHaveLength(1);
    expect(vm.unhealthyOtherNodes[0]).toMatchObject({
      id: "ctrl-0",
      name: "controller/0",
      zone: "z2",
    });

    // Zones
    expect(vm.zones).toHaveLength(2);
    expect(vm.zones[0]).toMatchObject({ zone: "z1", healthyNodes: 2, totalNodes: 2, freePct: 70 });
    expect(vm.zones[1]).toMatchObject({ zone: "z2", healthyNodes: 0, totalNodes: 1, freeText: "offline", tone: "error" });

    // Hosts
    expect(vm.hosts).toHaveLength(2);
    expect(vm.hosts[0]).toMatchObject({
      serverId: "host-a1",
      name: "hv-a1",
      zone: "z1",
      power: "on",
      statusTone: "warning",
      activity: "HA restarting VMs",
      vmCount: 2,
      unhealthyVmCount: 0,
    });
    expect(vm.hosts[1]).toMatchObject({
      serverId: "host-b1",
      name: "hv-b1",
      zone: "z2",
      power: "faulted",
      statusTone: "error",
      activity: "not responding",
      vmCount: 2,
      unhealthyVmCount: 2,
    });

    // Check remaining selfHealing state labels/tones
    for (const [state, expectedLabel, expectedTone] of [
      ["idle", "Idle", "ok"],
      ["scanning", "Scanning", "active"],
      ["repairing", "Repairing", "active"],
      ["blocked", "Blocked", "blocked"],
      ["disabled", "Disabled", "disabled"],
    ] as const) {
      const next = summarizeSelfHealing(
        makeSnapshot({
          selfHealing: { name: "Repairer", enabled: state !== "disabled", state },
        }),
      )!;
      expect(next.system?.stateLabel).toBe(expectedLabel);
      expect(next.system?.stateTone).toBe(expectedTone);
    }
  });

  it("summarizes crashed instances with crashCount/backoff countdown, suspect instances, and pending placement reasons", () => {
    const snap = makeSnapshot({
      simSeconds: 215,
      workloads: [
        {
          id: "payments",
          name: "payments",
          kind: "app",
          replicas: 3,
          cpuPerReplica: 2,
          memoryPerReplicaGiB: 2,
          colorIndex: 1,
          availableReplicas: 1,
        },
        {
          id: "portal",
          name: "admin-portal",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 1,
          memoryPerReplicaGiB: 1,
          colorIndex: 2,
          availableReplicas: 0,
        },
      ],
      pods: [
        { id: "payments-0", workloadId: "payments", nodeId: "w-0", phase: "running" },
        {
          id: "payments-1",
          workloadId: "payments",
          nodeId: "w-1",
          phase: "crashed",
          crashCount: 4,
          restartAtSimSeconds: 275,
        },
        {
          id: "payments-2",
          workloadId: "payments",
          nodeId: "w-1",
          phase: "crashed",
          crashCount: 200,
        },
        { id: "portal-0-old", workloadId: "portal", nodeId: "w-1", phase: "running", suspect: true },
        {
          id: "portal-0-new",
          workloadId: "portal",
          nodeId: null,
          phase: "pending",
          reason: "insufficient resources: memory",
        },
      ],
    });

    const wms = summarizeWorkloads(snap);
    expect(wms[0]).toMatchObject({
      name: "payments",
      runningCount: 1,
      crashedCount: 2,
      suspectCount: 0,
      readyIcon: "warning",
    });
    expect(wms[0]!.instances[1]).toMatchObject({
      id: "payments-1",
      indexLabel: "#1",
      stateKey: "crashed",
      crashCount: 4,
      restartInSeconds: 60,
      restartInText: "1m 00s",
    });
    expect(wms[0]!.instances[2]).toMatchObject({
      id: "payments-2",
      indexLabel: "#2",
      stateKey: "crashed",
      crashCount: 200,
      restartInSeconds: undefined,
      restartInText: undefined,
    });

    expect(wms[1]).toMatchObject({
      name: "admin-portal",
      runningCount: 0,
      suspectCount: 1,
      pendingCount: 1,
      pendingReasons: ["insufficient resources: memory"],
      readyIcon: "error",
      readyColor: STATUS_COLORS.failed,
    });
    expect(wms[1]!.instances[0]).toMatchObject({
      id: "portal-0-old",
      stateKey: "suspect",
      suspect: true,
    });
    expect(wms[1]!.instances[1]).toMatchObject({
      id: "portal-0-new",
      stateKey: "pending",
      reason: "insufficient resources: memory",
    });
  });
});

describe("resolveKeyAction polish hotkeys", () => {
  it("maps T (text size), D (room style), V (view settings), and ? (help) in run mode without colliding with typing", () => {
    const base = {
      code: "",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      screen: "run" as const,
      hasDecisionFocus: false,
      isTypingTarget: false,
      scenarios: [],
    };
    expect(resolveKeyAction({ ...base, key: "t" })).toEqual({ type: "cycle-text-size" });
    expect(resolveKeyAction({ ...base, key: "T" })).toEqual({ type: "cycle-text-size" });
    expect(resolveKeyAction({ ...base, key: "d" })).toEqual({ type: "cycle-room-style" });
    expect(resolveKeyAction({ ...base, key: "D" })).toEqual({ type: "cycle-room-style" });
    expect(resolveKeyAction({ ...base, key: "v" })).toEqual({ type: "toggle-view-settings" });
    expect(resolveKeyAction({ ...base, key: "?" })).toEqual({ type: "toggle-help" });
    expect(resolveKeyAction({ ...base, key: "t", isTypingTarget: true })).toBeNull();
    expect(resolveKeyAction({ ...base, key: "d", ctrlKey: true })).toBeNull();
  });
});

describe("capacity viewModel and unjoined server filtering", () => {
  it("returns null from summarizeCapacity for standard lessons 1-9 snapshots without capacity fields", () => {
    const snap = makeSnapshot();
    expect(hasCapacityData(snap)).toBe(false);
    expect(summarizeCapacity(snap)).toBeNull();
  });

  it("hides unjoined servers (joined === false) from groups, counts, capacity totals, and self-healing while keeping joined undefined/true unchanged", () => {
    expect(isJoinedNode({ joined: undefined })).toBe(true);
    expect(isJoinedNode({ joined: true })).toBe(true);
    expect(isJoinedNode({ joined: false })).toBe(false);

    const baseSnap = makeSnapshot({
      nodes: [
        {
          id: "cp-0",
          name: "cp-0",
          role: "control-plane",
          groupId: "master",
          lifecycle: "ready",
          schedulable: false,
          version: "v1.37.3",
          power: "on",
          healthLed: "green",
          capacityCpu: 8,
          allocatedCpu: 2,
          usedCpu: 1,
          capacityMemoryGiB: 32,
          allocatedMemoryGiB: 8,
          usedMemoryGiB: 6,
          taints: ["node-role.kubernetes.io/control-plane:NoSchedule"],
        },
        {
          id: "w-0",
          name: "worker-0",
          role: "worker",
          groupId: "worker",
          lifecycle: "ready",
          schedulable: true,
          version: "v1.37.3",
          power: "on",
          healthLed: "green",
          capacityCpu: 16,
          allocatedCpu: 15.2,
          usedCpu: 4,
          capacityMemoryGiB: 128,
          allocatedMemoryGiB: 48,
          usedMemoryGiB: 32,
          joined: true,
        },
        {
          id: "w-6",
          name: "worker-6",
          role: "worker",
          groupId: "worker",
          lifecycle: "not-ready",
          schedulable: false,
          version: "v1.37.3",
          power: "on",
          healthLed: "off",
          capacityCpu: 16,
          allocatedCpu: 0,
          usedCpu: 0,
          capacityMemoryGiB: 128,
          allocatedMemoryGiB: 0,
          usedMemoryGiB: 0,
          joined: false,
        },
      ],
      groups: [
        {
          id: "master",
          name: "control-plane",
          nodeIds: ["cp-0"],
          paused: false,
          maxUnavailable: 1,
          updatedCount: 1,
          updatingCount: 0,
          degradedCount: 0,
        },
        {
          id: "worker",
          name: "workers",
          nodeIds: ["w-0", "w-6"],
          paused: false,
          maxUnavailable: 1,
          updatedCount: 1,
          updatingCount: 0,
          degradedCount: 0,
        },
      ],
    });

    const groups = summarizeGroups(baseSnap);
    const workerGroup = groups.find((g) => g.id === "worker")!;
    expect(workerGroup.totalNodes).toBe(1);
    expect(workerGroup.nodes.map((n) => n.node.name)).toEqual(["worker-0"]);
    expect(workerGroup.memoryHeadroom?.totalCapacityGiB).toBe(128);

    const cap = summarizeCapacity(baseSnap)!;
    expect(cap).not.toBeNull();
    expect(cap.nodeCount).toBe(2);
    expect(cap.workerCount).toBe(1);
    expect(cap.nodes.map((n) => n.name)).toEqual(["worker-0", "cp-0"]);
    expect(cap.fleetCpuCap).toBe(16);
    expect(cap.fleetCpuReqPct).toBe(95);
    expect(cap.fleetCpuUsedPct).toBe(25);
    expect(cap.hasIdleButFullGap).toBe(true);
    expect(cap.fleetCpuGapPct).toBe(70);

    // Once worker-6 joins, it appears immediately in groups and capacity totals
    const joinedSnap = makeSnapshot({
      ...baseSnap,
      nodes: baseSnap.nodes.map((n) =>
        n.id === "w-6" ? { ...n, joined: true, lifecycle: "ready" as const, schedulable: true, healthLed: "green" as const } : n,
      ),
    });
    const joinedGroups = summarizeGroups(joinedSnap);
    expect(joinedGroups.find((g) => g.id === "worker")!.totalNodes).toBe(2);
    expect(joinedGroups.find((g) => g.id === "worker")!.nodes.map((n) => n.node.name)).toEqual([
      "worker-0",
      "worker-6",
    ]);
    const joinedCap = summarizeCapacity(joinedSnap)!;
    expect(joinedCap.nodeCount).toBe(3);
    expect(joinedCap.workerCount).toBe(2);
    expect(joinedCap.fleetCpuCap).toBe(32);
    expect(joinedCap.nodes.map((n) => n.name)).toContain("worker-6");
  });

  it("summarizes full capacity state: pressure, taints, Pending + nominatedNode, HPAs, Evicted pods, Quotas/LimitRanges, PriorityClasses, Join tokens", () => {
    const snap = makeSnapshot({
      simSeconds: 3600,
      fromVersion: "v1.37.3",
      toVersion: "v1.37.3",
      clusterVersion: "v1.37.3",
      vocabulary: {
        node: "Node",
        group: "NodeGroup",
        component: "Control Plane",
        drain: "Drain",
        disruptionRule: "PodDisruptionBudget",
        workloadInstance: "Pod",
      },
      nodes: [
        {
          id: "w-2",
          name: "worker-2",
          role: "worker",
          groupId: "worker",
          lifecycle: "ready",
          schedulable: true,
          version: "v1.37.3",
          power: "on",
          healthLed: "amber",
          capacityCpu: 16,
          allocatedCpu: 15,
          usedCpu: 4,
          capacityMemoryGiB: 128,
          allocatedMemoryGiB: 40,
          usedMemoryGiB: 127.9,
          pressure: ["MemoryPressure"],
          taints: ["node.kubernetes.io/memory-pressure:NoSchedule"],
        },
      ],
      workloads: [
        {
          id: "web",
          name: "web-frontend",
          kind: "app",
          controller: "Deployment",
          replicas: 10,
          cpuPerReplica: 2,
          memoryPerReplicaGiB: 4,
          colorIndex: 0,
          availableReplicas: 8,
          resources: {
            namespace: "shop",
            cpuLimitPerReplica: 4,
            memoryLimitPerReplicaGiB: 8,
            cpuUsagePerReplica: 2.8,
            memoryUsagePerReplicaGiB: 2.5,
            qosClass: "Burstable",
            priorityClassName: "business-critical",
            priority: 100000,
          },
          hpa: {
            minReplicas: 3,
            maxReplicas: 10,
            targetCpuUtilizationPercent: 70,
            currentCpuUtilizationPercent: 140,
            desiredReplicas: 14,
            limitedReason: "TooManyReplicas",
          },
        },
        {
          id: "api",
          name: "orders-api",
          kind: "app",
          controller: "Deployment",
          replicas: 3,
          cpuPerReplica: 2,
          colorIndex: 1,
          availableReplicas: 3,
          hpa: {
            minReplicas: 2,
            maxReplicas: 6,
            targetCpuUtilizationPercent: 80,
            currentCpuUtilizationPercent: null,
          },
        },
      ],
      pods: [
        {
          id: "web-frontend-9",
          workloadId: "web",
          nodeId: null,
          phase: "pending",
          reason: "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu.",
          nominatedNodeId: "w-2",
        },
        {
          id: "web-frontend-0",
          workloadId: "web",
          nodeId: "w-2",
          phase: "running",
        },
      ],
      capacity: {
        failedPods: [
          {
            id: "img-evicted-1",
            name: "image-resizer-6d8f7c9b5-k2x8p",
            namespace: "media",
            workloadId: "img",
            nodeId: "w-2",
            reason: "Evicted",
            message:
              "The node was low on resource: memory. Threshold quantity: 100Mi, available: 91236Ki.",
            atSimSeconds: 3540,
          },
        ],
        priorityClasses: [
          { name: "batch-low", value: -10, preemptionPolicy: "Never" },
          { name: "system-node-critical", value: 2000001000, builtIn: true },
          { name: "business-critical", value: 100000, globalDefault: true },
        ],
        quotas: [
          {
            namespace: "reports",
            name: "reports-quota",
            hard: { "requests.cpu": "8", "requests.memory": "32Gi" },
            used: { "requests.cpu": "8", "requests.memory": "28Gi" },
            usedFraction: { "requests.cpu": 1, "requests.memory": 0.875 },
          },
        ],
        limitRanges: [
          {
            namespace: "reports",
            name: "reports-limits",
            defaultRequest: { cpu: "250m", memory: "512Mi" },
            default: { cpu: "1", memory: "1Gi" },
          },
        ],
        joinTokens: [
          { id: "ab12cd", expiresAtSimSeconds: 100, expired: true },
          { id: "ef34gh", expiresAtSimSeconds: 3600 + 86400, expired: false },
          { id: "ij56kl", expiresAtSimSeconds: null, expired: false },
        ],
      },
    });

    const vm = summarizeCapacity(snap)!;
    expect(vm.pressureNodeCount).toBe(1);
    expect(vm.nodes[0]!.pressure).toEqual(["MemoryPressure"]);
    expect(vm.nodes[0]!.taints).toEqual(["node.kubernetes.io/memory-pressure:NoSchedule"]);
    expect(vm.nodes[0]!.podCount).toBe(1);
    expect(vm.nodes[0]!.memUsedPct).toBe(100);

    expect(vm.pendingPods).toHaveLength(1);
    expect(vm.pendingPods[0]!.nominatedNodeName).toBe("worker-2");
    expect(vm.pendingPods[0]!.priorityClassName).toBe("business-critical");
    expect(vm.pendingPods[0]!.qosClass).toBe("Burstable");

    expect(vm.hpas).toHaveLength(2);
    expect(vm.hpas[0]).toMatchObject({
      reference: "Deployment/web-frontend",
      targetsText: "cpu: 140%/70%",
      currentReplicas: 10,
      desiredReplicas: 14,
      limitedReason: "TooManyReplicas",
      isLimited: true,
    });
    expect(vm.hpas[1]!.targetsText).toBe("cpu: <unknown>/80%");

    expect(vm.failedPods).toHaveLength(1);
    expect(vm.failedPods[0]).toMatchObject({
      name: "image-resizer-6d8f7c9b5-k2x8p",
      namespace: "media",
      nodeName: "worker-2",
      reason: "Evicted",
      ageText: "1m 00s",
    });

    expect(vm.quotas[0]!.anyExceeded).toBe(true);
    expect(vm.quotas[0]!.resources.find((r) => r.resource === "requests.cpu")?.usedPct).toBe(100);
    expect(vm.limitRanges[0]!.defaultRequestText).toBe("cpu=250m, memory=512Mi");
    expect(vm.limitRanges[0]!.defaultLimitText).toBe("cpu=1, memory=1Gi");

    // Sorted descending by value
    expect(vm.priorityClasses.map((p) => p.name)).toEqual([
      "system-node-critical",
      "business-critical",
      "batch-low",
    ]);
    expect(vm.priorityClasses[0]!.builtIn).toBe(true);
    expect(vm.priorityClasses[1]!.globalDefault).toBe(true);
    expect(vm.priorityClasses[2]!.preemptionPolicy).toBe("Never");

    expect(vm.joinTokens.map((t) => [t.id, t.ttlText, t.statusLabel])).toEqual([
      ["ab12cd", "expired", "Expired"],
      ["ef34gh", "24h 00m", "Active"],
      ["ij56kl", "<forever>", "Forever"],
    ]);

    expect(formatCpuQuantity(0.5)).toBe("500m");
    expect(formatCpuQuantity(4)).toBe("4");
    expect(formatMemoryQuantityGiB(0.5)).toBe("512Mi");
    expect(formatMemoryQuantityGiB(16)).toBe("16Gi");
  });

  it("surfaces OOMKilled/CrashLoopBackOff statusText, lastTerminationReason, restart countdown, QoS, priority, and nominatedNode in summarizeWorkloads", () => {
    const snap = makeSnapshot({
      simSeconds: 200,
      nodes: [
        {
          id: "w-2",
          name: "worker-2",
          role: "worker",
          groupId: "worker",
          lifecycle: "ready",
          schedulable: true,
          version: "v1.37.3",
          power: "on",
          healthLed: "green",
          capacityCpu: 16,
          allocatedCpu: 4,
        },
      ],
      workloads: [
        {
          id: "img",
          name: "image-resizer",
          kind: "app",
          replicas: 2,
          cpuPerReplica: 0,
          colorIndex: 2,
          availableReplicas: 0,
          resources: {
            namespace: "media",
            memoryLimitPerReplicaGiB: 1,
            cpuUsagePerReplica: 0.2,
            memoryUsagePerReplicaGiB: 1,
            qosClass: "Burstable",
            priorityClassName: "batch-low",
            priority: -10,
          },
        },
      ],
      pods: [
        {
          id: "img-0",
          workloadId: "img",
          nodeId: "w-2",
          phase: "crashed",
          statusText: "CrashLoopBackOff",
          lastTerminationReason: "OOMKilled",
          crashCount: 3,
          restartAtSimSeconds: 240,
        },
        {
          id: "img-1",
          workloadId: "img",
          nodeId: null,
          phase: "pending",
          reason: "Insufficient memory",
          nominatedNodeId: "w-2",
        },
      ],
    });

    const wms = summarizeWorkloads(snap);
    expect(wms[0]!.resources?.qosClass).toBe("Burstable");
    expect(wms[0]!.resources?.priorityClassName).toBe("batch-low");
    expect(wms[0]!.instances[0]).toMatchObject({
      stateKey: "crashed",
      stateLabel: "CrashLoopBackOff",
      statusText: "CrashLoopBackOff",
      lastTerminationReason: "OOMKilled",
      crashCount: 3,
      restartInSeconds: 40,
      restartInText: "40s",
    });
    expect(wms[0]!.instances[1]).toMatchObject({
      stateKey: "pending",
      nominatedNodeId: "w-2",
      nominatedNodeName: "worker-2",
    });
    expect(wms[0]!.affectedPods[0]!.phaseLabel).toBe("CrashLoopBackOff");
    expect(wms[0]!.affectedPods[1]!.nominatedNodeName).toBe("worker-2");
  });

  it("parses admin@cp-0:~$ and admin@worker-6:~$ terminal prompts cleanly for multi-host sessions", () => {
    expect(parseShellPrompt("admin@cp-0:~$")).toMatchObject({
      hostId: "cp-0",
      hostLabel: "cp-0",
      user: "admin",
      isRoot: false,
    });
    expect(parseShellPrompt("admin@worker-6:~$")).toMatchObject({
      hostId: "worker-6",
      hostLabel: "worker-6",
      user: "admin",
      isRoot: false,
    });

    const rows = summarizeOperationLog([
      { at: 10, kind: "command", shellPrompt: "admin@cp-0:~$", text: "kubeadm token create --print-join-command" },
      { at: 11, kind: "output", text: "kubeadm join api.cluster.example:6443 --token ab12cd.0123456789abcdef --discovery-token-ca-cert-hash sha256:0000" },
      { at: 20, kind: "command", shellPrompt: "admin@worker-6:~$", text: "sudo kubeadm join api.cluster.example:6443 --token ab12cd.0123456789abcdef" },
    ]);
    const sessions = summarizeTerminalSessions(rows, "admin@worker-6:~$");
    expect(sessions.map((s) => s.hostId)).toEqual(["cp-0", "worker-6"]);
    expect(sessions.find((s) => s.hostId === "worker-6")?.isActive).toBe(true);
  });

  it("summarizes long FailedScheduling strings concisely for compact workload cards while keeping short reasons verbatim", () => {
    expect(summarizePendingReason("insufficient resources: memory")).toBe("insufficient resources: memory");
    expect(
      summarizePendingReason(
        "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu. preemption: 0/9 nodes are available: 3 Preemption is not helpful for scheduling, 6 No preemption victims found for incoming pod.",
      ),
    ).toBe("Insufficient cpu");
    expect(
      summarizePendingReason(
        "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu, 6 Insufficient memory.",
      ),
    ).toBe("Insufficient cpu & memory");
    expect(
      summarizePendingReason(
        "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 node(s) were unschedulable.",
      ),
    ).toBe("nodes unschedulable");
    expect(
      summarizePendingReason(
        "0/9 nodes are available: 9 node(s) had untolerated taint(s). preemption: 0/9 nodes are available: 9 Preemption is not helpful for scheduling.",
      ),
    ).toBe("untolerated taint(s)");
  });
});
