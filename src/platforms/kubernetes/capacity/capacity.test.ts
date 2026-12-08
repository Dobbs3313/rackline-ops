import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, Id, NodeState, SimEvent, Simulation, WorkloadState } from "../../../core/contracts";
import { createSimulation, LESSONS } from "../../../lessons";
import { KUBERNETES_CAPACITY_TIMINGS } from "../../../lessons/kubernetes-capacity";
import {
  computeOomBackoffSeconds,
  computeOomScoreAdj,
  computePodTemplateHash,
  deriveQosClass,
  evaluatePodAdmission,
  evaluatePodScheduling,
  formatCapacityGetNodes,
  formatDescribeEvents,
  formatExpiredTokenJoinError,
  formatFitHistogram,
  formatHumanDuration,
  formatKubeletMemoryEvictionMessage,
  formatKubectlDescribeHpa,
  formatKubectlDescribeNode,
  formatKubectlDescribePod,
  formatKubectlGetHpa,
  formatKubectlGetPods,
  formatLessonRfc1123Z,
  formatMemoryKi,
  formatSuccessfulWorkerJoinOutput,
  K8S_SAFE_ALPHANUMS,
  rankPodsForMemoryEviction,
  reconcileHpa,
  TAINT_CONTROL_PLANE_NO_SCHEDULE,
  type CapacityPod,
  type NumericLimitRange,
  type NumericResourceQuota,
} from "./index";

function runToCompletion(
  sim: Simulation,
  choices: Readonly<Record<Id, Id>> = {},
  step = 10,
  maxIter = 1500,
): { events: SimEvent[]; snapshots: ClusterSnapshot[] } {
  const events: SimEvent[] = [];
  const snapshots: ClusterSnapshot[] = [sim.snapshot()];

  for (let i = 0; i < maxIter; i++) {
    const snap = sim.snapshot();
    if (snap.finished) break;
    if (snap.pendingDecision) {
      const optId = choices[snap.pendingDecision.id] ?? snap.pendingDecision.options[0]!.id;
      const batch = sim.act({
        type: "choose",
        decisionId: snap.pendingDecision.id,
        optionId: optId,
      });
      events.push(...batch);
      snapshots.push(sim.snapshot());
      continue;
    }
    const batch = sim.advance(step);
    events.push(...batch);
    snapshots.push(sim.snapshot());
  }

  return { events, snapshots };
}

function collectLogText(snapshots: readonly ClusterSnapshot[]): string {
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

function makeTestPod(overrides: Partial<CapacityPod> = {}): CapacityPod {
  return {
    id: "pod-0",
    workloadId: "app",
    nodeId: "worker-0",
    phase: "running",
    remainingSeconds: 0,
    createdAtSimSeconds: 0,
    leakedMemoryGiB: 0,
    oomFlashRemainingSeconds: 0,
    containerName: "app",
    cpuRequest: 2,
    memoryRequestGiB: 4,
    ...overrides,
  };
}

describe("Lesson 10: Kubernetes capacity & scheduling unit mechanics", () => {
  it("formats FailedScheduling histograms with exact Go sort.Strings order and no taint keys (v1.37.3)", () => {
    // Unequal counts: "3 node(s)..." < "6 Insufficient cpu" because '3' < '6'
    const countsA = new Map<string, number>([
      ["Insufficient cpu", 6],
      ["node(s) had untolerated taint(s)", 3],
    ]);
    expect(formatFitHistogram(9, countsA)).toBe(
      "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu.",
    );

    // Equal counts: "3 Insufficient cpu" < "3 node(s)..." because 'I' (73) < 'n' (110)
    const countsB = new Map<string, number>([
      ["node(s) had untolerated taint(s)", 3],
      ["Insufficient cpu", 3],
    ]);
    expect(formatFitHistogram(6, countsB)).toBe(
      "0/6 nodes are available: 3 Insufficient cpu, 3 node(s) had untolerated taint(s).",
    );

    // Full scheduler evaluation matches facts §1 verbatim example (including preemption suffix)
    const nodes: NodeState[] = [
      ...["cp-0", "cp-1", "cp-2"].map((id) => ({
        id,
        name: id,
        role: "control-plane" as const,
        groupId: "control-plane",
        lifecycle: "ready" as const,
        schedulable: false,
        version: "1.37.3",
        power: "on" as const,
        healthLed: "green" as const,
        capacityCpu: 8,
        allocatedCpu: 3,
        capacityMemoryGiB: 32,
        allocatedMemoryGiB: 3,
        usedCpu: 2,
        usedMemoryGiB: 8,
        taints: [TAINT_CONTROL_PLANE_NO_SCHEDULE],
        joined: true,
      })),
      ...["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5"].map((id) => ({
        id,
        name: id,
        role: "worker" as const,
        groupId: "workers",
        lifecycle: "ready" as const,
        schedulable: true,
        version: "1.37.3",
        power: "on" as const,
        healthLed: "green" as const,
        capacityCpu: 16,
        allocatedCpu: 15.5, // full by requests!
        capacityMemoryGiB: 128,
        allocatedMemoryGiB: 40,
        usedCpu: 3.5, // idle by usage — scheduler MUST ignore usage!
        usedMemoryGiB: 32,
        taints: [],
        joined: true,
      })),
      // Unjoined worker-6 must NOT be counted in 0/9!
      {
        id: "worker-6",
        name: "worker-6",
        role: "worker" as const,
        groupId: "workers",
        lifecycle: "ready" as const,
        schedulable: false,
        version: "1.37.3",
        power: "on" as const,
        healthLed: "off" as const,
        capacityCpu: 16,
        allocatedCpu: 0,
        capacityMemoryGiB: 128,
        allocatedMemoryGiB: 0,
        joined: false,
      },
    ];

    const workload: WorkloadState = {
      id: "orders-api",
      name: "orders-api",
      kind: "app",
      replicas: 6,
      cpuPerReplica: 2,
      memoryPerReplicaGiB: 4,
      colorIndex: 2,
      availableReplicas: 3,
      resources: {
        namespace: "shop",
        cpuUsagePerReplica: 0.6,
        memoryUsagePerReplicaGiB: 1.5,
        qosClass: "Burstable",
        priority: 0,
      },
    };

    const fit = evaluatePodScheduling({
      pod: makeTestPod({ id: "orders-api-3", workloadId: "orders-api", nodeId: null, phase: "pending" }),
      workload,
      nodes,
      pods: [],
      workloadsById: new Map([[workload.id, workload]]),
      priorityClasses: [],
      daemonSetWorkloadIds: new Set(),
    });

    expect(fit.fitNode).toBeUndefined();
    expect(fit.failedSchedulingMessage).toBe(
      "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu. " +
        "preemption: 0/9 nodes are available: 3 Preemption is not helpful for scheduling, 6 No preemption victims found for incoming pod.",
    );
    // Must never leak old taint-key wording
    expect(fit.failedSchedulingMessage).not.toContain("node-role.kubernetes.io/control-plane");
  });

  it("ranks kubelet memory eviction by usage > request, priority, and excess (never QoS directly) and computes OOM back-off", () => {
    expect(deriveQosClass({ cpuRequest: 4, memoryRequestGiB: 16, cpuLimit: 4, memoryLimitGiB: 16 })).toBe(
      "Guaranteed",
    );
    expect(deriveQosClass({ cpuRequest: 0, memoryRequestGiB: 0 })).toBe("BestEffort");
    expect(deriveQosClass({ cpuRequest: 1, memoryRequestGiB: 2 })).toBe("Burstable");

    expect(
      computeOomScoreAdj({ qosClass: "Guaranteed", memoryRequestGiB: 16, nodeCapacityMemoryGiB: 128 }),
    ).toBe(-997);
    expect(
      computeOomScoreAdj({ qosClass: "BestEffort", memoryRequestGiB: 0, nodeCapacityMemoryGiB: 128 }),
    ).toBe(1000);
    expect(
      computeOomScoreAdj({ qosClass: "Burstable", memoryRequestGiB: 64, nodeCapacityMemoryGiB: 128 }),
    ).toBe(500);

    // OOM restart back-off: 10s doubling, capped at 300s
    expect([1, 2, 3, 4, 5, 6, 7].map((c) => computeOomBackoffSeconds(c))).toEqual([
      10, 20, 40, 80, 160, 300, 300,
    ]);

    // Eviction ranking:
    // 1. BestEffort over request (used 20, req 0, prio 0) -> excess +20
    // 2. Burstable over request (used 11, req 8, prio 0) -> excess +3
    // 3. Burstable over request, HIGHER priority (used 30, req 4, prio 1000) -> lower prio evicted first!
    // 4. Burstable UNDER request (used 2, req 8, prio -10) -> at/under request comes after all over-request!
    // 5. Guaranteed UNDER request (used 10, req 16, prio 0) -> never evicted before over-request pods!
    const ranked = rankPodsForMemoryEviction([
      { pod: makeTestPod({ id: "postgres-0" }), usedMemoryGiB: 10, memoryRequestGiB: 16, priority: 0 },
      { pod: makeTestPod({ id: "burstable-under" }), usedMemoryGiB: 2, memoryRequestGiB: 8, priority: -10 },
      { pod: makeTestPod({ id: "high-prio-over" }), usedMemoryGiB: 30, memoryRequestGiB: 4, priority: 1000 },
      { pod: makeTestPod({ id: "burstable-over" }), usedMemoryGiB: 11, memoryRequestGiB: 8, priority: 0 },
      { pod: makeTestPod({ id: "besteffort-leaker" }), usedMemoryGiB: 20, memoryRequestGiB: 0, priority: 0 },
    ]);
    expect(ranked.map((r) => r.pod.id)).toEqual([
      "besteffort-leaker",
      "burstable-over",
      "high-prio-over",
      "burstable-under",
      "postgres-0",
    ]);

    // Exact kubelet eviction message format (facts §5)
    const msg = formatKubeletMemoryEvictionMessage({
      availableGiB: 91236 / (1024 * 1024),
      containerName: "resizer",
      usedMemoryGiB: 21843204 / (1024 * 1024),
      memoryRequestGiB: 0,
    });
    expect(msg).toBe(
      "The node was low on resource: memory. Threshold quantity: 100Mi, available: 91236Ki. Container resizer was using 21843204Ki, request is 0, has larger consumption of memory. ",
    );

    // Regression (#1): Pod AT or UNDER its memory request MUST NOT emit `has larger consumption of memory.`
    const underReqMsg = formatKubeletMemoryEvictionMessage({
      availableGiB: 52429 / (1024 * 1024),
      containerName: "batch",
      usedMemoryGiB: 1.5,
      memoryRequestGiB: 2,
    });
    expect(underReqMsg).toBe(
      "The node was low on resource: memory. Threshold quantity: 100Mi, available: 52429Ki. ",
    );
    expect(underReqMsg).not.toContain("has larger consumption of memory");
  });

  it("evaluates HPA scaling steps (+100% or +4 per 15s), tolerance, and TooManyReplicas ceiling", () => {
    const workload: WorkloadState = {
      id: "web-frontend",
      name: "web-frontend",
      kind: "app",
      replicas: 3,
      cpuPerReplica: 2,
      memoryPerReplicaGiB: 4,
      colorIndex: 0,
      availableReplicas: 3,
      resources: {
        namespace: "shop",
        cpuUsagePerReplica: 0.7,
        memoryUsagePerReplicaGiB: 1.8,
        qosClass: "Burstable",
        priority: 0,
      },
      hpa: {
        minReplicas: 3,
        maxReplicas: 10,
        targetCpuUtilizationPercent: 70,
      },
    };

    const pods = [0, 1, 2].map((i) =>
      makeTestPod({ id: `web-frontend-${i}`, workloadId: "web-frontend", cpuRequest: 2 }),
    );
    const runtime = { workloadId: "web-frontend" };

    // Step 1: 3 replicas at 280% CPU -> raw desired = ceil(3 * 280/70) = 12; rate limit +4 -> 7 (ScaleUpLimit)
    const step1 = reconcileHpa({
      simSeconds: 15,
      workload,
      pods,
      runtime,
      getPodCpuUse: () => 5.6, // 280% of 2 CPU
      scaleDownStabilizationSeconds: 300,
    });
    expect(step1?.newReplicas).toBe(7);
    expect(step1?.limitedReason).toBe("ScaleUpLimit");

    // Step 2: 7 replicas at 150% CPU -> raw desired = ceil(7 * 150/70) = 15; capped at maxReplicas 10 (TooManyReplicas)
    workload.replicas = 7;
    const step2 = reconcileHpa({
      simSeconds: 30,
      workload,
      pods: [0, 1, 2, 3, 4, 5, 6].map((i) =>
        makeTestPod({ id: `web-frontend-${i}`, workloadId: "web-frontend", cpuRequest: 2 }),
      ),
      runtime,
      getPodCpuUse: () => 3.0, // 150% of 2 CPU
      scaleDownStabilizationSeconds: 300,
    });
    expect(step2?.newReplicas).toBe(10);
    expect(step2?.limitedReason).toBe("TooManyReplicas");
  });

  it("enforces ResourceQuota & LimitRange admission with exact sorted Kubernetes messages", () => {
    const quota: NumericResourceQuota = {
      namespace: "reports",
      name: "reports-quota",
      hard: { "requests.cpu": 8, "requests.memory": 32, "limits.memory": 64 },
      hardDisplay: { "requests.cpu": "8", "requests.memory": "32Gi", "limits.memory": "64Gi" },
    };
    const reportsW: WorkloadState = {
      id: "reports-batch",
      name: "reports-batch",
      kind: "app",
      replicas: 16,
      cpuPerReplica: 0.5,
      memoryPerReplicaGiB: 2,
      colorIndex: 4,
      availableReplicas: 16,
      resources: {
        namespace: "reports",
        memoryLimitPerReplicaGiB: 4,
        cpuUsagePerReplica: 0.3,
        memoryUsagePerReplicaGiB: 1.5,
        qosClass: "Burstable",
        priority: 0,
      },
    };

    // Missing specs -> failed quota with alphabetically sorted resource names
    const missing = evaluatePodAdmission({
      spec: { podName: "reports-export-0", namespace: "reports", containerName: "export" },
      quotas: [quota],
      limitRanges: [],
      pods: [],
      workloadsById: new Map([[reportsW.id, reportsW]]),
    });
    expect(missing.admitted).toBe(false);
    expect(missing.errorMessage).toBe(
      'pods "reports-export-0" is forbidden: failed quota: reports-quota: must specify limits.memory for: export; requests.cpu for: export; requests.memory for: export',
    );

    // With LimitRange -> admitted with defaults!
    const lr: NumericLimitRange = {
      namespace: "reports",
      name: "reports-defaults",
      defaultRequestCpu: 0.25,
      defaultRequestMemoryGiB: 0.5,
      defaultLimitMemoryGiB: 1,
      info: {
        namespace: "reports",
        name: "reports-defaults",
        defaultRequest: { cpu: "250m", memory: "512Mi" },
        default: { memory: "1Gi" },
      },
    };
    const defaulted = evaluatePodAdmission({
      spec: { podName: "reports-export-0", namespace: "reports", containerName: "export" },
      quotas: [quota],
      limitRanges: [lr],
      pods: [],
      workloadsById: new Map([[reportsW.id, reportsW]]),
    });
    expect(defaulted.admitted).toBe(true);
    expect(defaulted.cpuRequest).toBe(0.25);
    expect(defaulted.memoryLimitGiB).toBe(1);

    // Exceeded quota -> lists ONLY exceeded resources sorted by name
    const existing16 = Array.from({ length: 16 }, (_, i) =>
      makeTestPod({
        id: `reports-batch-${i}`,
        workloadId: "reports-batch",
        cpuRequest: 0.5,
        memoryRequestGiB: 1,
        memoryLimitGiB: 2,
      }),
    );
    const exceeded = evaluatePodAdmission({
      spec: {
        podName: "reports-batch-16",
        namespace: "reports",
        containerName: "batch",
        cpuRequest: 0.5,
        memoryRequestGiB: 1,
        memoryLimitGiB: 2,
      },
      quotas: [quota],
      limitRanges: [lr],
      pods: existing16,
      workloadsById: new Map([[reportsW.id, reportsW]]),
    });
    expect(exceeded.admitted).toBe(false);
    expect(exceeded.errorMessage).toBe(
      'pods "reports-batch-16" is forbidden: exceeded quota: reports-quota, requested: requests.cpu=500m, used: requests.cpu=8, limited: requests.cpu=8',
    );
  });

  it("formats kubeadm join expired-token error and v1.37.3 success block verbatim", () => {
    const err = formatExpiredTokenJoinError("a7x9k2");
    expect(err[0]).toBe(
      'error execution phase preflight: couldn\'t validate the identity of the API Server: could not find a JWS signature in the cluster-info ConfigMap for token ID "a7x9k2"',
    );
    expect(err[1]).toBe("To see the stack trace of this error execute with --v=5 or higher");

    const ok = formatSuccessfulWorkerJoinOutput("1.002345678s");
    expect(ok[0]).toBe("[preflight] Running pre-flight checks");
    expect(ok).toContain(
      "[kubelet-check] Waiting for a healthy kubelet at http://127.0.0.1:10248/healthz. This can take up to 4m0s",
    );
    expect(ok[ok.length - 1]).toBe(
      "Run 'kubectl get nodes' on the control-plane to see this node join the cluster.",
    );
  });
});

describe("Lesson 10: Topology, workload tuning, and all 8 scenarios", () => {
  it("hits baseline tuning (~93–97% CPU requested, ~20–30% CPU used) and cables unjoined worker-6 in Rack C slot 10", () => {
    const lesson = LESSONS.find((l) => l.id === "kubernetes-capacity");
    expect(lesson).toBeDefined();
    expect(lesson?.catalog?.platform).toBe("Kubernetes");
    expect(lesson?.catalog?.activity).toBe("operations");
    expect(lesson?.catalog?.level).toBe("Intermediate");
    expect(lesson?.catalog?.minutes).toBe(12);

    const sim = createSimulation("kubernetes-capacity", "pending-idle-cpus", "walkthrough", 42);
    const snap = sim.snapshot();

    // worker-6 exists as unjoined spare in Rack C slot 10, cabled to leaf-c1, leaf-c2, mgmt-c
    const w6 = snap.nodes.find((n) => n.id === "worker-6");
    expect(w6?.joined).toBe(false);
    const w6Server = snap.datacenter.servers.find((s) => s.id === "worker-6");
    expect(w6Server?.rackId).toBe("rack-c");
    expect(w6Server?.slotU).toBe(10);
    const w6Links = (snap.datacenter.networkLinks ?? []).filter(
      (l) =>
        (l.a.kind === "server" && l.a.id === "worker-6") ||
        (l.b.kind === "server" && l.b.id === "worker-6"),
    );
    expect(w6Links).toHaveLength(3);

    // Every joined worker is 93–97% CPU requested and 20–30% CPU used
    const joinedWorkers = snap.nodes.filter((n) => n.role === "worker" && n.joined !== false);
    expect(joinedWorkers).toHaveLength(6);
    for (const w of joinedWorkers) {
      const reqPct = (w.allocatedCpu / w.capacityCpu) * 100;
      const usedPct = ((w.usedCpu ?? 0) / w.capacityCpu) * 100;
      expect(reqPct).toBeGreaterThanOrEqual(93);
      expect(reqPct).toBeLessThanOrEqual(97);
      expect(usedPct).toBeGreaterThanOrEqual(20);
      expect(usedPct).toBeLessThanOrEqual(30);
    }
  });

  it("Scenario 1 (pending-idle-cpus): right-sizing drops requests to ~55–60% and scores 100; traps penalized", () => {
    const sim = createSimulation("kubernetes-capacity", "pending-idle-cpus", "challenge", 7);
    const run = runToCompletion(sim, { "s1-fix-pending": "rightsize-reports" });
    const finalSnap = sim.snapshot();
    expect(finalSnap.finished).toBe(true);
    expect(finalSnap.workloads.find((w) => w.id === "orders-api")?.availableReplicas).toBe(6);

    const joinedWorkers = finalSnap.nodes.filter((n) => n.role === "worker" && n.joined !== false);
    const totalReq = joinedWorkers.reduce((s, n) => s + n.allocatedCpu, 0);
    const totalCap = joinedWorkers.reduce((s, n) => s + n.capacityCpu, 0);
    const postPct = (totalReq / totalCap) * 100;
    expect(postPct).toBeGreaterThanOrEqual(55);
    expect(postPct).toBeLessThanOrEqual(60);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain("0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu.");
    expect(logs).toContain("(Total limits may be over 100 percent, i.e., overcommitted.)");
    expect(logs).toContain("deployment.apps/reports-batch resource requirements updated");

    const report = sim.score();
    expect(report.mistakes).toHaveLength(0);
    expect(report.total).toBe(100);

    // Trap test: CPU limits & delete Pending retry; untainting control plane finishes with mistake
    const simTrap = createSimulation("kubernetes-capacity", "pending-idle-cpus", "challenge", 7);
    while (!simTrap.snapshot().pendingDecision) simTrap.advance(10);
    simTrap.act({ type: "choose", decisionId: "s1-fix-pending", optionId: "trap-cpu-limits" });
    expect(simTrap.snapshot().pendingDecision?.id).toBe("s1-fix-pending");
    simTrap.act({ type: "choose", decisionId: "s1-fix-pending", optionId: "trap-delete-pending" });
    expect(simTrap.snapshot().pendingDecision?.id).toBe("s1-fix-pending");
    simTrap.act({ type: "choose", decisionId: "s1-fix-pending", optionId: "trap-untaint-cp" });
    runToCompletion(simTrap);
    expect(simTrap.snapshot().finished).toBe(true);
    expect(simTrap.score().mistakes).toHaveLength(3);
  });

  it("Scenario 2 (add-a-worker): hits 5m expired token timeout, joins worker-6 cleanly (100), and catches --ttl 0 & unsafe CA traps", () => {
    const sim = createSimulation("kubernetes-capacity", "add-a-worker", "challenge", 11);
    const run = runToCompletion(sim, {
      "s2-create-token": "create-token-24h",
      "s2-run-join": "join-with-ca-hash",
    });
    const finalSnap = sim.snapshot();
    expect(finalSnap.finished).toBe(true);
    expect(finalSnap.nodes.find((n) => n.id === "worker-6")?.joined).toBe(true);
    expect(finalSnap.nodes.find((n) => n.id === "worker-6")?.lifecycle).toBe("ready");
    expect(finalSnap.simSeconds).toBeGreaterThanOrEqual(
      KUBERNETES_CAPACITY_TIMINGS.kubeadmDiscoveryTimeoutSeconds,
    );
    expect(sim.score().total).toBe(100);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain("could not find a JWS signature in the cluster-info ConfigMap for token ID");
    expect(logs).toContain("Run 'kubectl get nodes' on the control-plane to see this node join the cluster.");

    // Security traps: --ttl 0 and --discovery-token-unsafe-skip-ca-verification
    const simTrap = createSimulation("kubernetes-capacity", "add-a-worker", "challenge", 11);
    runToCompletion(simTrap, {
      "s2-create-token": "trap-ttl-zero",
      "s2-run-join": "trap-skip-ca",
    });
    expect(simTrap.snapshot().finished).toBe(true);
    expect(simTrap.score().mistakes).toHaveLength(2);
    expect(simTrap.snapshot().capacity?.joinTokens.some((t) => t.expiresAtSimSeconds === null)).toBe(
      true,
    );
  });

  it("Scenario 3 (memory-hog): evicts BestEffort leaker & Burstable neighbor, never touches Guaranteed postgres, contains via OOMKilled", () => {
    const sim = createSimulation("kubernetes-capacity", "memory-hog", "challenge", 13);
    const run = runToCompletion(sim, {
      "s3-contain-leak": "set-memory-limits",
      "s3-rollback-cleanup": "rollback-and-cleanup",
    });
    const finalSnap = sim.snapshot();
    expect(finalSnap.finished).toBe(true);
    // Cleanup empties all Evicted husks (both media image-resizer and reports neighbor)
    expect(finalSnap.capacity?.failedPods).toHaveLength(0);
    // And verify the Burstable neighbor in `reports` WAS evicted earlier while Guaranteed `postgres` stayed untouched
    expect(
      run.snapshots.some((s) =>
        s.capacity?.failedPods.some((fp) => fp.workloadId === "reports-batch"),
      ),
    ).toBe(true);
    expect(sim.score().total).toBe(100);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain("Attempting to reclaim memory");
    expect(logs).toContain("The node was low on resource: memory. Threshold quantity: 100Mi");
    expect(logs).toContain("Reason:       OOMKilled");
    expect(logs).toContain("Exit Code:    137");

    // Guaranteed postgres was NEVER evicted
    const evictedEvents = run.events.filter(
      (e): e is Extract<SimEvent, { type: "pod-evicted" }> => e.type === "pod-evicted",
    );
    expect(evictedEvents.some((e) => e.reason === "node-pressure")).toBe(true);
    expect(evictedEvents.some((e) => e.podId.startsWith("postgres"))).toBe(false);

    // OOM crash event emitted with reason "OOMKilled"
    expect(
      run.events.some((e) => e.type === "pod-crashed" && e.reason === "OOMKilled"),
    ).toBe(true);
  });

  it("Scenario 4 (who-gets-to-run): preempts batch-low for business-critical (100), catches globalDefault & system-cluster-critical traps", () => {
    const sim = createSimulation("kubernetes-capacity", "who-gets-to-run", "challenge", 17);
    const run = runToCompletion(sim, {
      "s4-priority-strategy": "apply-priority-classes",
    });
    const finalSnap = sim.snapshot();
    expect(finalSnap.finished).toBe(true);
    expect(finalSnap.workloads.find((w) => w.id === "payments-api")?.availableReplicas).toBe(6);
    expect(sim.score().total).toBe(100);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain("0/10 nodes are available:");
    expect(logs).toContain("Preempted by pod <uid> on node");
    expect(
      run.events.some((e) => e.type === "pod-evicted" && e.reason === "preemption"),
    ).toBe(true);

    // globalDefault trap fails to find preemption victims and records mistake
    const simTrap = createSimulation("kubernetes-capacity", "who-gets-to-run", "challenge", 17);
    while (!simTrap.snapshot().pendingDecision) simTrap.advance(10);
    simTrap.act({
      type: "choose",
      decisionId: "s4-priority-strategy",
      optionId: "trap-global-default-high",
    });
    expect(simTrap.snapshot().pendingDecision?.id).toBe("s4-priority-strategy");
    simTrap.act({
      type: "choose",
      decisionId: "s4-priority-strategy",
      optionId: "trap-system-cluster-critical",
    });
    runToCompletion(simTrap);
    expect(simTrap.score().mistakes).toHaveLength(2);
  });

  it("Scenario 5 (noisy-namespace): shows ReplicaSet FailedCreate with verified replicaset-controller & Age, fixes with LimitRange, handles quota ceiling", () => {
    const sim = createSimulation("kubernetes-capacity", "noisy-namespace", "challenge", 19);
    const run = runToCompletion(sim, {
      "s5-add-limitrange": "apply-limitrange",
      "s5-handle-ceiling": "keep-quota-talk",
    });
    expect(sim.snapshot().finished).toBe(true);
    expect(sim.score().total).toBe(100);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain(
      "failed quota: reports-quota: must specify limits.memory for: export; requests.cpu for: export; requests.memory for: export",
    );
    expect(logs).toContain("exceeded quota: reports-quota");
    // Verified in facts §11: replicaset-controller + Age column + generated Deployment Pod name
    expect(logs).toContain("replicaset-controller");
    expect(logs).toMatch(/Type\s+Reason\s+Age\s+From\s+Message/);
    expect(logs).toMatch(/pods "reports-export-[bcdfghjklmnpqrstvwxz2456789]{8,10}-[bcdfghjklmnpqrstvwxz2456789]{5}" is forbidden/);
  });

  it("Scenario 6 (hpa-ceiling): scales 3 -> 7 -> 10 (TooManyReplicas), rewards making room before raising maxReplicas", () => {
    const sim = createSimulation("kubernetes-capacity", "hpa-ceiling", "challenge", 23);
    const run = runToCompletion(sim, {
      "s6-order-decision": "make-room-first",
      "s6-raise-max": "patch-max-16",
    });
    expect(sim.snapshot().finished).toBe(true);
    expect(sim.score().total).toBe(100);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain("New size: 7; reason: cpu resource utilization (percentage of request) above target");
    expect(logs).toContain("New size: 10; reason: cpu resource utilization (percentage of request) above target");
    expect(logs).toContain("TooManyReplicas");

    // Trap: raising max BEFORE freeing room records mistake
    const simTrap = createSimulation("kubernetes-capacity", "hpa-ceiling", "challenge", 23);
    while (!simTrap.snapshot().pendingDecision) simTrap.advance(10);
    simTrap.act({
      type: "choose",
      decisionId: "s6-order-decision",
      optionId: "trap-raise-max-only",
    });
    expect(simTrap.score().mistakes).toHaveLength(1);
    simTrap.act({
      type: "choose",
      decisionId: "s6-order-decision",
      optionId: "make-room-first",
    });
    runToCompletion(simTrap);
    expect(simTrap.snapshot().finished).toBe(true);
  });

  it("Scenario 7 (maintenance-no-headroom): stalls on exact lesson 3 PDB retry message, completes cleanly with N+1 headroom (100)", () => {
    const sim = createSimulation("kubernetes-capacity", "maintenance-no-headroom", "challenge", 29);
    const run = runToCompletion(sim, {
      "s7-unblock-drain": "scale-down-batch-night",
      "s7-uncordon": "uncordon-worker4",
    });
    const finalSnap = sim.snapshot();
    expect(finalSnap.finished).toBe(true);
    expect(finalSnap.nodes.find((n) => n.id === "worker-4")?.lifecycle).toBe("ready");
    expect(sim.score().total).toBe(100);

    const logs = collectLogText(run.snapshots);
    expect(logs).toContain(
      '(will retry after 5s): Cannot evict pod as it would violate the pod\'s disruption budget.',
    );
  });

  it("Scenario 8 (sale-weekend-challenge): completes all 5 beats cleanly with score 100 and is deterministic across seeds", () => {
    const choices = {
      "s8-beat1-rightsize": "rightsize-reports",
      "s8-beat2-join": "fresh-24h-join",
      "s8-beat3-hpa": "patch-max-16",
      "s8-beat4-memory": "limit-rollback-clean",
      "s8-beat5-priority": "apply-priority-classes",
    };
    const simA = createSimulation("kubernetes-capacity", "sale-weekend-challenge", "challenge", 31);
    const simB = createSimulation("kubernetes-capacity", "sale-weekend-challenge", "challenge", 31);

    const runA = runToCompletion(simA, choices);
    const runB = runToCompletion(simB, choices);

    expect(simA.snapshot().finished).toBe(true);
    expect(simA.score().total).toBe(100);
    expect(simA.score().mistakes).toHaveLength(0);
    expect(runA.events).toEqual(runB.events);
    // Regression (#1): Scenario 8 never triggers a spurious post-fix eviction of reports-batch under its request
    expect(simA.snapshot().capacity?.failedPods.some((fp) => fp.workloadId === "reports-batch")).toBe(
      false,
    );
    // Regression (play-tester #2): NO node ever exceeds 100% CPU allocatable across the entire Scenario 8 run
    for (const snap of runA.snapshots) {
      for (const node of snap.nodes) {
        expect(
          node.allocatedCpu,
          `node ${node.id} at t=${snap.simSeconds}s exceeded allocatable CPU`,
        ).toBeLessThanOrEqual(node.capacityCpu + 1e-6);
      }
    }
  });

  it("regression guards: never schedules onto powered-off/rebooting nodes (#2), healthy image-resizer under 1Gi limit (#3), and formatter polish (#5)", () => {
    // #2: Scenario 7 with trap-disable-eviction must NEVER schedule Pods onto rebooting/powered-off worker-4 before uncordon
    const sim7 = createSimulation("kubernetes-capacity", "maintenance-no-headroom", "challenge", 29);
    const run7 = runToCompletion(sim7, {
      "s7-unblock-drain": "trap-disable-eviction",
      "s7-uncordon": "uncordon-worker4",
    });
    expect(sim7.snapshot().finished).toBe(true);
    for (const snap of run7.snapshots) {
      const w4 = snap.nodes.find((n) => n.id === "worker-4");
      if (w4 && (w4.lifecycle === "rebooting" || w4.power === "off")) {
        const nonDsOnW4 = snap.pods.filter(
          (p) =>
            p.nodeId === "worker-4" &&
            !["cni-agent", "kube-proxy", "node-exporter"].includes(p.workloadId),
        );
        expect(nonDsOnW4).toHaveLength(0);
      }
    }

    // #3: Healthy image-resizer baseline memory is strictly below 512Mi request & 1Gi limit
    const baseSnap = createSimulation("kubernetes-capacity", "memory-hog", "walkthrough", 1).snapshot();
    const resizer = baseSnap.workloads.find((w) => w.id === "image-resizer");
    expect(resizer?.resources?.memoryUsagePerReplicaGiB).toBeLessThan(0.5);

    // #5: describe node formats whole cores as `15 (93%)` and unknown HPA target has `cpu: <unknown>/70%`
    const w2 = baseSnap.nodes.find((n) => n.id === "worker-2")!;
    const descW2 = formatKubectlDescribeNode({
      node: w2,
      pods: [makeTestPod({ id: "p1", nodeId: "worker-2", cpuRequest: 15, memoryRequestGiB: 16 })],
      workloadsById: new Map(),
      simSeconds: 0,
    }).join("\n");
    expect(descW2).toContain("cpu                15 (93%)");

    const unknownHpaW: WorkloadState = {
      id: "web-frontend",
      name: "web-frontend",
      kind: "app",
      replicas: 3,
      cpuPerReplica: 2,
      colorIndex: 0,
      availableReplicas: 3,
      resources: {
        namespace: "shop",
        cpuUsagePerReplica: 0,
        memoryUsagePerReplicaGiB: 1,
        qosClass: "Burstable",
        priority: 0,
      },
      hpa: {
        minReplicas: 3,
        maxReplicas: 10,
        targetCpuUtilizationPercent: 70,
        currentCpuUtilizationPercent: null,
      },
    };
    const hpaOut = formatKubectlGetHpa([unknownHpaW], "shop").join("\n");
    expect(hpaOut).toContain("cpu: <unknown>/70%");
  });

  it("completes all 8 scenarios cleanly in walkthrough mode using nextStep() with zero pendingDecision stalls", () => {
    const lesson = LESSONS.find((l) => l.id === "kubernetes-capacity")!;
    for (const sc of lesson.scenarios) {
      const sim = createSimulation("kubernetes-capacity", sc.id, "walkthrough", 5);
      for (let i = 0; i < 600; i++) {
        const snap = sim.snapshot();
        expect(
          snap.pendingDecision,
          `walkthrough scenario ${sc.id} must not stall on pendingDecision`,
        ).toBeUndefined();
        for (const node of snap.nodes) {
          expect(node.allocatedCpu).toBeLessThanOrEqual(node.capacityCpu + 1e-6);
        }
        if (snap.finished) break;
        sim.nextStep();
      }
      expect(sim.snapshot().finished, `walkthrough scenario ${sc.id} should finish`).toBe(true);
      expect(sim.score().total, `walkthrough scenario ${sc.id} clean score`).toBe(100);
    }
  });

  it("verifies §11 output details: HumanDuration, event tables, RFC1123Z, Pod names & hash rollouts, RESTARTS, eviction consistency, HPA describe, and plain-word alerts", () => {
    // 1. HumanDuration across all Kubernetes thresholds (§11)
    expect(formatHumanDuration(0)).toBe("0s");
    expect(formatHumanDuration(45)).toBe("45s");
    expect(formatHumanDuration(119)).toBe("119s");
    expect(formatHumanDuration(180)).toBe("3m");
    expect(formatHumanDuration(200)).toBe("3m20s");
    expect(formatHumanDuration(47 * 60)).toBe("47m");
    expect(formatHumanDuration(4 * 3600 + 15 * 60)).toBe("4h15m");
    expect(formatHumanDuration(30 * 3600)).toBe("30h");
    expect(formatHumanDuration(3 * 86400 + 4 * 3600)).toBe("3d4h");
    expect(formatHumanDuration(12 * 86400)).toBe("12d");

    // Zero quantities never print 0Ki
    expect(formatMemoryKi(0)).toBe("0");
    expect(formatMemoryKi(87432 / (1024 * 1024))).toBe("87432Ki");

    // 2. Event tables: empty prints `Events:  <none>`, non-empty prints Type/Reason/Age/From/Message + repeated ages
    expect(formatDescribeEvents([], 100)).toEqual(["Events:  <none>"]);
    const evTable = formatDescribeEvents(
      [
        {
          type: "Warning",
          reason: "BackOff",
          atSimSeconds: 80,
          firstAtSimSeconds: 20,
          count: 3,
          from: "kubelet",
          message: "spec.containers{resizer}: Back-off restarting failed container resizer in pod p_media(<uid>)",
        },
      ],
      100,
    ).join("\n");
    expect(evTable).toMatch(/Type\s+Reason\s+Age\s+From\s+Message/);
    expect(evTable).toMatch(/----\s+------\s+----\s+----\s+-------/);
    expect(evTable).toContain("20s (x3 over 80s)");
    expect(evTable).toContain("spec.containers{resizer}: Back-off restarting failed container resizer");

    // 3. Pod naming: Deployment <name>-<8-10 hash>-<5>, DaemonSet <name>-<5>, StatefulSet <name>-<ord>, new hash on rollout
    const hashA = computePodTemplateHash("reports-batch|rev=1|cpuReq=4");
    const hashB = computePodTemplateHash("reports-batch|rev=2|cpuReq=0.5");
    expect(hashA).not.toBe(hashB);
    expect(hashA.length).toBeGreaterThanOrEqual(8);
    expect(hashA.length).toBeLessThanOrEqual(10);
    for (const ch of hashA) {
      expect(K8S_SAFE_ALPHANUMS).toContain(ch);
    }

    const sim1 = createSimulation("kubernetes-capacity", "pending-idle-cpus", "challenge", 7);
    const snapStart = sim1.snapshot();
    const depRe = new RegExp(`^[a-z0-9-]+-[${K8S_SAFE_ALPHANUMS}]{8,10}-[${K8S_SAFE_ALPHANUMS}]{5}$`);
    const dsRe = new RegExp(`^[a-z0-9-]+-[${K8S_SAFE_ALPHANUMS}]{5}$`);
    for (const p of snapStart.pods) {
      const w = snapStart.workloads.find((x) => x.id === p.workloadId)!;
      if (w.controller === "StatefulSet") {
        expect(p.id).toMatch(/^postgres-\d+$/);
      } else if (w.controller === "DaemonSet") {
        expect(p.id).toMatch(dsRe);
      } else {
        expect(p.id).toMatch(depRe);
      }
    }
    const oldBatchHashes = new Set(
      snapStart.pods
        .filter((p) => p.workloadId === "reports-batch")
        .map((p) => p.id.split("-").slice(-2, -1)[0]),
    );
    expect(oldBatchHashes.size).toBe(1);
    const run1 = runToCompletion(sim1, { "s1-fix-pending": "rightsize-reports" });
    const newBatchHashes = new Set(
      sim1
        .snapshot()
        .pods.filter((p) => p.workloadId === "reports-batch")
        .map((p) => p.id.split("-").slice(-2, -1)[0]),
    );
    expect(newBatchHashes.size).toBe(1);
    expect([...newBatchHashes][0]).not.toBe([...oldBatchHashes][0]);

    // 4. Describe node: dashes row + real RFC1123Z timestamps (never `-`) + Events
    const logs1 = collectLogText(run1.snapshots);
    expect(logs1).toMatch(/Type\s+Status\s+LastHeartbeatTime\s+LastTransitionTime\s+Reason\s+Message/);
    expect(logs1).toMatch(/----\s+------\s+-----------------\s+------------------\s+------\s+-------/);
    expect(logs1).toMatch(/[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} \+0000/);
    expect(logs1).not.toMatch(/Type\s+Reason\s+From\s+Message/);
    expect(logs1).not.toMatch(/Type\s+Reason\s+Message/);
    expect(formatLessonRfc1123Z(845)).toBe("Sat, 05 Dec 2026 09:14:05 +0000");

    // 5. kubectl get nodes AGE column (Scenario 2 joins worker-6)
    const sim2 = createSimulation("kubernetes-capacity", "add-a-worker", "challenge", 11);
    const run2 = runToCompletion(sim2, {
      "s2-create-token": "create-token-24h",
      "s2-run-join": "join-with-ca-hash",
    });
    const logs2 = collectLogText(run2.snapshots);
    expect(logs2).toMatch(/NAME\s+STATUS\s+ROLES\s+AGE\s+VERSION/);
    expect(logs2).toMatch(/worker-6\s+Ready\s+<none>\s+30s\s+v1\.37\.3/);
    const getNodesOut = formatCapacityGetNodes(sim2.snapshot().nodes).join("\n");
    expect(getNodesOut).toMatch(/NAME\s+STATUS\s+ROLES\s+AGE\s+VERSION/);

    // 6. Scenario 3: RESTARTS `<n> (<age> ago)`, BackOff field-path, NO `available: 0Ki`, near-full worker-2 in top node, new hash on set resources & rollback
    const sim3 = createSimulation("kubernetes-capacity", "memory-hog", "challenge", 13);
    const run3 = runToCompletion(sim3, {
      "s3-contain-leak": "set-memory-limits",
      "s3-rollback-cleanup": "rollback-and-cleanup",
    });
    const logs3 = collectLogText(run3.snapshots);
    expect(logs3).not.toContain("available: 0Ki");
    expect(logs3).toContain("available: 87432Ki");
    expect(logs3).toMatch(/worker-2\s+\d+m\s+\d+%\s+\d+Mi\s+(9[5-9]|100)%/);
    expect(logs3).toContain("spec.containers{resizer}: Back-off restarting failed container resizer in pod image-resizer-");
    expect(logs3).toMatch(/CrashLoopBackOff\s+1 \(\d+s ago\)/);

    // Direct unit check on get pods RESTARTS format (`1 (20s ago)`) & describe pod BackOff
    const testW: WorkloadState = {
      id: "image-resizer",
      name: "image-resizer",
      kind: "app",
      replicas: 1,
      cpuPerReplica: 0,
      colorIndex: 9,
      availableReplicas: 0,
      controller: "Deployment",
      resources: {
        namespace: "media",
        cpuUsagePerReplica: 0.4,
        memoryUsagePerReplicaGiB: 0.4,
        qosClass: "Burstable",
        priority: 0,
      },
    };
    const oomPod = makeTestPod({
      id: "image-resizer-6895d76c97-rcrp4",
      workloadId: "image-resizer",
      phase: "crashed",
      statusText: "CrashLoopBackOff",
      containerName: "resizer",
      crashCount: 1,
      lastTerminationReason: "OOMKilled",
      firstOomAtSimSeconds: 100,
      lastOomAtSimSeconds: 100,
      createdAtSimSeconds: 50,
    });
    const getPodsOut = formatKubectlGetPods({
      pods: [oomPod],
      failedPods: [],
      workloadsById: new Map([[testW.id, testW]]),
      namespace: "media",
      simSeconds: 120,
    }).join("\n");
    expect(getPodsOut).toContain("1 (20s ago)");
    const descPodOut = formatKubectlDescribePod({
      pod: oomPod,
      workload: testW,
      simSeconds: 120,
    }).join("\n");
    expect(descPodOut).toContain("spec.containers{resizer}: Back-off restarting failed container resizer");
    expect(descPodOut).toMatch(/Warning\s+BackOff\s+20s\s+kubelet/);

    // 7. Scenario 6: kubectl describe hpa matches §11 verbatim (CreationTimestamp, Metrics, Conditions dashes, Events table)
    const sim6 = createSimulation("kubernetes-capacity", "hpa-ceiling", "challenge", 23);
    const run6 = runToCompletion(sim6, {
      "s6-order-decision": "make-room-first",
      "s6-raise-max": "patch-max-16",
    });
    const logs6 = collectLogText(run6.snapshots);
    expect(logs6).toContain("CreationTimestamp:");
    expect(logs6).toContain("Metrics:                                               ( current / target )");
    expect(logs6).toMatch(/resource cpu on pods\s+\(as a percentage of request\):\s+\d+% \(\d+m\) \/ 70%/);
    expect(logs6).toContain("horizontal-pod-autoscaler");
    const webW = sim6.snapshot().workloads.find((w) => w.id === "web-frontend")!;
    const hpaDesc = formatKubectlDescribeHpa(webW, { simSeconds: 60 }).join("\n");
    expect(hpaDesc).toContain("CreationTimestamp:");
    expect(hpaDesc).toContain("Events:  <none>");

    // 8. Scenario 7: plain-word alerts (no DrainBlockedByPDB or BMCCorrectableMemoryError); MemoryPressure stays in Scenario 3
    const sim7 = createSimulation("kubernetes-capacity", "maintenance-no-headroom", "challenge", 29);
    const run7 = runToCompletion(sim7, {
      "s7-unblock-drain": "scale-down-batch-night",
      "s7-uncordon": "uncordon-worker4",
    });
    const alertNames7 = run7.events
      .filter((e): e is Extract<SimEvent, { type: "alert-fired" }> => e.type === "alert-fired")
      .map((e) => e.alert.name);
    expect(alertNames7).toContain("BMC: correctable memory errors on worker-4");
    expect(alertNames7).toContain("Drain blocked by a PodDisruptionBudget");
    expect(alertNames7).not.toContain("BMCCorrectableMemoryError");
    expect(alertNames7).not.toContain("DrainBlockedByPDB");

    const alertNames3 = run3.events
      .filter((e): e is Extract<SimEvent, { type: "alert-fired" }> => e.type === "alert-fired")
      .map((e) => e.alert.name);
    expect(alertNames3).toContain("MemoryPressure");
  });
});
