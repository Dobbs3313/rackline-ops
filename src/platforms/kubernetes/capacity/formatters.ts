import type {
  FailedPodInfo,
  NodeState,
  WorkloadState,
} from "../../../core/contracts";
import { formatKubectlGetNodesOutput } from "../outputFormatters";
import type { CapacityPod, InternalJoinToken, ReplicaSetFailureRecord } from "./types";

/**
 * Verbatim Kubernetes v1.37.3 CLI & Event formatters strictly grounded in
 * docs/kubernetes-capacity-facts.md and docs/kubernetes-upgrade-facts.md.
 *
 * Rules:
 * - No UNCONFIRMED strings (no `replicaset-controller` event source, no NotReady condition message).
 * - ASCII sort (Go `sort.Strings`) wherever Kubernetes sorts strings.
 * - No real hostnames, IPs, vendor names, or real UIDs (use `api.cluster.example:6443`, `<uid>`).
 */

/** Standard ASCII lexicographical comparator matching Go's `sort.Strings`. */
export function compareGoStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Formats CPU quantity in Kubernetes form: whole cores as `"4"`, fractional as `"500m"`, zero as `"0"`. */
export function formatCpuQuantity(cores: number): string {
  if (cores <= 1e-9) return "0";
  const millis = Math.round(cores * 1000);
  if (millis % 1000 === 0) {
    return `${millis / 1000}`;
  }
  return `${millis}m`;
}

/** Formats CPU always in millicores (for `kubectl top` and `Allocated resources` summary). */
export function formatCpuMillis(cores: number): string {
  const millis = Math.max(0, Math.round(cores * 1000));
  return `${millis}m`;
}

/** Formats memory quantity in Kubernetes binary form (`0`, `512Mi`, `8Gi`, `91236Ki`). */
export function formatMemoryQuantity(gib: number): string {
  if (gib <= 1e-9) return "0";
  const mib = Math.round(gib * 1024);
  if (mib % 1024 === 0) {
    return `${mib / 1024}Gi`;
  }
  return `${mib}Mi`;
}

/** Formats memory in KiB as kubelet eviction messages do (e.g. `91236Ki`). */
export function formatMemoryKi(gib: number): string {
  const ki = Math.max(0, Math.round(gib * 1024 * 1024));
  return `${ki}Ki`;
}

/** Formats memory in MiB as `kubectl top` does (e.g. `38912Mi`). */
export function formatMemoryMi(gib: number): string {
  const mi = Math.max(0, Math.round(gib * 1024));
  return `${mi}Mi`;
}

/** Formats elapsed seconds as Kubernetes Age (`12d`, `4m`, `30s`). */
export function formatK8sAge(ageSeconds: number): string {
  const s = Math.max(0, Math.floor(ageSeconds));
  if (s >= 86400) return `${Math.floor(s / 86400)}d`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h`;
  if (s >= 60) return `${Math.floor(s / 60)}m`;
  return `${s}s`;
}

/**
 * Reuses lesson 3's `kubectl get nodes` formatter, filtering out unjoined spare servers (`joined === false`).
 */
export function formatCapacityGetNodes(nodes: readonly NodeState[], wide = false): string[] {
  const joinedNodes = nodes.filter((n) => n.joined !== false);
  return formatKubectlGetNodesOutput(joinedNodes, wide);
}

/**
 * Exact `kubectl top node` format (facts §2):
 * Columns: `NAME  CPU(cores)  CPU(%)  MEMORY(bytes)  MEMORY(%)`
 * Unjoined servers (`joined === false`) are omitted.
 */
export function formatKubectlTopNode(nodes: readonly NodeState[]): string[] {
  const header = "NAME       CPU(cores)   CPU(%)   MEMORY(bytes)   MEMORY(%)";
  const rows = nodes
    .filter((n) => n.joined !== false)
    .map((n) => {
      const usedCpu = n.usedCpu ?? 0;
      const capCpu = Math.max(0.001, n.capacityCpu);
      const cpuPct = Math.round((usedCpu / capCpu) * 100);
      const usedMem = n.usedMemoryGiB ?? 0;
      const capMem = Math.max(0.001, n.capacityMemoryGiB ?? 128);
      const memPct = Math.round((usedMem / capMem) * 100);
      return (
        `${n.name.padEnd(10)} ` +
        `${formatCpuMillis(usedCpu).padEnd(12)} ` +
        `${`${cpuPct}%`.padEnd(8)} ` +
        `${formatMemoryMi(usedMem).padEnd(15)} ` +
        `${memPct}%`
      );
    });
  return [header, ...rows];
}

/**
 * Exact `kubectl top pod` format (facts §2):
 * Columns: `NAME  CPU(cores)  MEMORY(bytes)` (or with `NAMESPACE` first when `allNamespaces` is true).
 */
export function formatKubectlTopPod(
  pods: readonly CapacityPod[],
  workloadsById: ReadonlyMap<string, WorkloadState>,
  options: { namespace?: string; allNamespaces?: boolean; podUsage: (p: CapacityPod) => { cpu: number; memoryGiB: number } },
): string[] {
  const filtered = pods.filter((p) => {
    if (p.nodeId === null || p.phase === "pending" || p.phase === "crashed") return false;
    const ns = workloadsById.get(p.workloadId)?.resources?.namespace ?? "default";
    if (options.namespace && ns !== options.namespace) return false;
    return true;
  });

  if (options.allNamespaces) {
    const header = "NAMESPACE       NAME                               CPU(cores)   MEMORY(bytes)";
    const rows = filtered.map((p) => {
      const ns = workloadsById.get(p.workloadId)?.resources?.namespace ?? "default";
      const usage = options.podUsage(p);
      return `${ns.padEnd(15)} ${p.id.padEnd(34)} ${formatCpuMillis(usage.cpu).padEnd(12)} ${formatMemoryMi(usage.memoryGiB)}`;
    });
    return [header, ...rows];
  }

  const header = "NAME                               CPU(cores)   MEMORY(bytes)";
  const rows = filtered.map((p) => {
    const usage = options.podUsage(p);
    return `${p.id.padEnd(34)} ${formatCpuMillis(usage.cpu).padEnd(12)} ${formatMemoryMi(usage.memoryGiB)}`;
  });
  return [header, ...rows];
}

/**
 * Exact `kubectl describe node <node>` (v1.37.3 code layout per facts §2).
 * Uses `Allocated resources:` with `(Total limits may be over 100 percent, i.e., overcommitted.)`
 * and integer-truncated percentages.
 */
export function formatKubectlDescribeNode(params: {
  node: NodeState;
  pods: readonly CapacityPod[];
  workloadsById: ReadonlyMap<string, WorkloadState>;
  simSeconds: number;
}): string[] {
  const { node, pods, workloadsById, simSeconds } = params;
  const nodePods = pods.filter((p) => p.nodeId === node.id && p.phase !== "pending");
  const taints = node.taints && node.taints.length > 0 ? node.taints : ["<none>"];
  const unschedulable = node.lifecycle === "cordoned" || node.lifecycle === "draining";
  const hasMemPressure = node.pressure?.includes("MemoryPressure") ?? false;

  const capCpu = Math.max(0.001, node.capacityCpu);
  const capMem = Math.max(0.001, node.capacityMemoryGiB ?? 128);

  let totalReqCpu = 0;
  let totalLimCpu = 0;
  let totalReqMem = 0;
  let totalLimMem = 0;

  const podRows: string[] = [];
  for (const p of nodePods) {
    const w = workloadsById.get(p.workloadId);
    const ns = w?.resources?.namespace ?? "default";
    const reqCpu = p.cpuRequest;
    const limCpu = p.cpuLimit ?? 0;
    const reqMem = p.memoryRequestGiB;
    const limMem = p.memoryLimitGiB ?? 0;

    totalReqCpu += reqCpu;
    totalLimCpu += limCpu;
    totalReqMem += reqMem;
    totalLimMem += limMem;

    const reqCpuPct = Math.floor((reqCpu / capCpu) * 100);
    const limCpuPct = Math.floor((limCpu / capCpu) * 100);
    const reqMemPct = Math.floor((reqMem / capMem) * 100);
    const limMemPct = Math.floor((limMem / capMem) * 100);
    const age = p.createdAtSimSeconds <= 0 ? "12d" : formatK8sAge(simSeconds - p.createdAtSimSeconds);

    podRows.push(
      `  ${ns.padEnd(14)} ${p.id.padEnd(32)} ` +
        `${`${formatCpuQuantity(reqCpu)} (${reqCpuPct}%)`.padEnd(13)} ` +
        `${`${formatCpuQuantity(limCpu)} (${limCpuPct}%)`.padEnd(11)} ` +
        `${`${formatMemoryQuantity(reqMem)} (${reqMemPct}%)`.padEnd(15)} ` +
        `${`${formatMemoryQuantity(limMem)} (${limMemPct}%)`.padEnd(13)} ` +
        `${age}`,
    );
  }

  const totalReqCpuPct = Math.floor((totalReqCpu / capCpu) * 100);
  const totalLimCpuPct = Math.floor((totalLimCpu / capCpu) * 100);
  const totalReqMemPct = Math.floor((totalReqMem / capMem) * 100);
  const totalLimMemPct = Math.floor((totalLimMem / capMem) * 100);

  const memPressureStatus = hasMemPressure ? "True" : "False";
  const memPressureReason = hasMemPressure
    ? "KubeletHasInsufficientMemory"
    : "KubeletHasSufficientMemory";
  const memPressureMsg = hasMemPressure
    ? "kubelet has insufficient memory available"
    : "kubelet has sufficient memory available";

  const lines: string[] = [
    `Name:               ${node.name}`,
    `Taints:             ${taints[0]}`,
    ...taints.slice(1).map((t) => `                    ${t}`),
    `Unschedulable:      ${unschedulable ? "true" : "false"}`,
    "Conditions:",
    "  Type             Status  LastHeartbeatTime  LastTransitionTime  Reason                         Message",
    `  MemoryPressure   ${memPressureStatus.padEnd(7)} -                  -                   ${memPressureReason.padEnd(30)} ${memPressureMsg}`,
    `Non-terminated Pods:          (${nodePods.length} in total)`,
    "  Namespace      Name                             CPU Requests  CPU Limits  Memory Requests Memory Limits Age",
    "  ---------      ----                             ------------  ----------  --------------- ------------- ---",
    ...podRows,
    "Allocated resources:",
    "  (Total limits may be over 100 percent, i.e., overcommitted.)",
    "  Resource           Requests        Limits",
    "  --------           --------        ------",
    `  cpu                ${`${formatCpuQuantity(totalReqCpu)} (${totalReqCpuPct}%)`.padEnd(15)} ${formatCpuQuantity(totalLimCpu)} (${totalLimCpuPct}%)`,
    `  memory             ${`${formatMemoryQuantity(totalReqMem)} (${totalReqMemPct}%)`.padEnd(15)} ${formatMemoryQuantity(totalLimMem)} (${totalLimMemPct}%)`,
    "  ephemeral-storage  0 (0%)          0 (0%)",
  ];

  return lines;
}

/** Formats `kubectl get pods -n <ns>` including active Pods AND Failed/Evicted Pods (facts §4 & §5). */
export function formatKubectlGetPods(params: {
  pods: readonly CapacityPod[];
  failedPods: readonly FailedPodInfo[];
  workloadsById: ReadonlyMap<string, WorkloadState>;
  namespace?: string;
  simSeconds: number;
}): string[] {
  const { pods, failedPods, workloadsById, namespace, simSeconds } = params;
  const header = "NAME                               READY   STATUS             RESTARTS   AGE";
  const rows: string[] = [];

  for (const p of pods) {
    const w = workloadsById.get(p.workloadId);
    const ns = w?.resources?.namespace ?? "default";
    if (namespace && ns !== namespace) continue;
    const ready = p.phase === "running" ? "1/1" : "0/1";
    const status =
      p.statusText ??
      (p.phase === "running"
        ? "Running"
        : p.phase === "pending" || p.phase === "starting"
          ? "Pending"
          : p.phase === "terminating"
            ? "Terminating"
            : "CrashLoopBackOff");
    const restarts = String(p.crashCount ?? 0);
    const age = p.createdAtSimSeconds <= 0 ? "12d" : formatK8sAge(simSeconds - p.createdAtSimSeconds);
    rows.push(
      `${p.id.padEnd(34)} ${ready.padEnd(7)} ${status.padEnd(18)} ${restarts.padEnd(10)} ${age}`,
    );
  }

  for (const fp of failedPods) {
    if (namespace && fp.namespace !== namespace) continue;
    const age = formatK8sAge(simSeconds - fp.atSimSeconds);
    rows.push(
      `${fp.name.padEnd(34)} ${"0/1".padEnd(7)} ${fp.reason.padEnd(18)} ${"0".padEnd(10)} ${age}`,
    );
  }

  return [header, ...rows];
}

/** Formats `kubectl describe pod <name> -n <ns>` with QoS, Priority, Last State / OOMKilled, or FailedScheduling event. */
export function formatKubectlDescribePod(params: {
  pod: CapacityPod;
  workload: WorkloadState;
}): string[] {
  const { pod, workload } = params;
  const res = workload.resources;
  const ns = res?.namespace ?? "default";
  const lines: string[] = [
    `Name:                 ${pod.id}`,
    `Namespace:            ${ns}`,
    `Priority:             ${res?.priority ?? 0}`,
  ];
  if (res?.priorityClassName) {
    lines.push(`Priority Class Name:  ${res.priorityClassName}`);
  }
  lines.push(`Node:                 ${pod.nodeId ?? "<none>"}`);
  lines.push(
    `Status:               ${pod.phase === "pending" ? "Pending" : pod.phase === "running" ? "Running" : pod.phase === "crashed" ? "Running" : "Pending"}`,
  );
  if (pod.nominatedNodeId) {
    lines.push(`Nominated Node:       ${pod.nominatedNodeId}`);
  }
  lines.push(`QoS Class:            ${res?.qosClass ?? "Burstable"}`);

  if (pod.lastTerminationReason === "OOMKilled") {
    lines.push("Last State:     Terminated");
    lines.push("  Reason:       OOMKilled");
    lines.push("  Exit Code:    137");
    lines.push(`Restart Count:  ${pod.crashCount ?? 1}`);
  }

  lines.push("Events:");
  lines.push("  Type     Reason            From               Message");
  lines.push("  ----     ------            ----               -------");
  if (pod.phase === "pending" && pod.reason) {
    lines.push(`  Warning  FailedScheduling  default-scheduler  ${pod.reason}`);
  } else if (pod.lastTerminationReason === "OOMKilled") {
    lines.push(
      `  Warning  BackOff           kubelet            Back-off restarting failed container ${pod.containerName} in pod ${pod.id}_${ns}(<uid>)`,
    );
  } else if (pod.nodeId) {
    lines.push(
      `  Normal   Scheduled         default-scheduler  Successfully assigned ${ns}/${pod.id} to ${pod.nodeId}`,
    );
  }

  return lines;
}

/** Exact `kubectl set resources` output (facts §2). */
export function formatSetResourcesOutput(deploymentName: string): string {
  return `deployment.apps/${deploymentName} resource requirements updated`;
}

/** Exact `kubectl get hpa` output (facts §8). */
export function formatKubectlGetHpa(workloads: readonly WorkloadState[], namespace?: string): string[] {
  const header = "NAME           REFERENCE                 TARGETS         MINPODS   MAXPODS   REPLICAS   AGE";
  const rows: string[] = [];
  for (const w of workloads) {
    if (!w.hpa) continue;
    const ns = w.resources?.namespace ?? "default";
    if (namespace && ns !== namespace) continue;
    const targetText =
      w.hpa.currentCpuUtilizationPercent === null || w.hpa.currentCpuUtilizationPercent === undefined
        ? `cpu: <unknown>/${w.hpa.targetCpuUtilizationPercent}%`
        : `cpu: ${w.hpa.currentCpuUtilizationPercent}%/${w.hpa.targetCpuUtilizationPercent}%`;
    rows.push(
      `${w.name.padEnd(14)} ${`Deployment/${w.name}`.padEnd(25)} ` +
        `${targetText.padEnd(15)} ` +
        `${String(w.hpa.minReplicas).padEnd(9)} ` +
        `${String(w.hpa.maxReplicas).padEnd(9)} ` +
        `${String(w.replicas).padEnd(10)} ` +
        "12d",
    );
  }
  return [header, ...rows];
}

/** Exact `kubectl describe hpa` conditions & events snippet (facts §8). */
export function formatKubectlDescribeHpa(workload: WorkloadState): string[] {
  const hpa = workload.hpa;
  if (!hpa) return [];
  const lines: string[] = [
    `Name:                                                  ${workload.name}`,
    `Namespace:                                             ${workload.resources?.namespace ?? "default"}`,
    `Reference:                                             Deployment/${workload.name}`,
    `Min replicas:                                          ${hpa.minReplicas}`,
    `Max replicas:                                          ${hpa.maxReplicas}`,
    `Deployment pods:                                       ${workload.replicas} current / ${hpa.desiredReplicas ?? workload.replicas} desired`,
    "Conditions:",
    "  Type            Status  Reason              Message",
    "  ----            ------  ------              -------",
  ];
  if (hpa.limitedReason === "TooManyReplicas") {
    lines.push(
      "  ScalingLimited  True    TooManyReplicas     the desired replica count is more than the maximum replica count",
    );
  } else if (hpa.limitedReason === "ScaleUpLimit") {
    lines.push(
      "  ScalingLimited  True    ScaleUpLimit        the desired replica count is increasing faster than the maximum scale rate",
    );
  } else {
    lines.push("  # ScalingLimited is False (within min/max bounds)");
  }
  return lines;
}

/** Reports Deployment ready counts as `#` comments (exact `kubectl get deploy` columns are not in the facts file). */
export function formatKubectlGetDeploy(
  workloads: readonly WorkloadState[],
  namespace: string,
): string[] {
  return workloads
    .filter((w) => (w.resources?.namespace ?? "default") === namespace && w.controller === "Deployment")
    .map((w) => `# deployment/${w.name}: ${w.availableReplicas}/${w.replicas} ready`);
}

/**
 * Exact `kubectl describe rs -n <ns>` Events section (facts §7).
 * Omits the UNCONFIRMED `replicaset-controller` event source name — prints only Type, Reason, Message.
 */
export function formatKubectlDescribeRsFailures(records: readonly ReplicaSetFailureRecord[]): string[] {
  const lines: string[] = [
    "Events:",
    "  Type     Reason        Message",
    "  ----     ------        -------",
  ];
  for (const r of records) {
    lines.push(`  Warning  FailedCreate  Error creating: ${r.message}`);
  }
  return lines;
}

/** Exact `kubeadm token list` output (facts §3). Expired tokens are omitted. */
export function formatKubeadmTokenList(
  tokens: readonly InternalJoinToken[],
  simSeconds: number,
): string[] {
  const header =
    "TOKEN                     TTL         EXPIRES                USAGES                   DESCRIPTION                                                EXTRA GROUPS";
  const active = tokens.filter((t) => !t.expired);
  if (active.length === 0) {
    return [header];
  }
  const rows = active.map((t) => {
    const ttl =
      t.expiresAtSimSeconds === null
        ? "<forever>"
        : `${Math.max(1, Math.ceil((t.expiresAtSimSeconds - simSeconds) / 3600))}h`;
    const expires = t.expiresAtSimSeconds === null ? "<never>" : "2026-12-09T10:00:00Z";
    return `${t.fullToken.padEnd(25)} ${ttl.padEnd(11)} ${expires.padEnd(22)} authentication,signing   <none>                                                     system:bootstrappers:kubeadm:default-node-token`;
  });
  return [header, ...rows];
}

/** Exact `Normal  Scheduled` event line (facts §1). */
export function formatScheduledEvent(namespace: string, podName: string, nodeName: string): string {
  return `Normal  Scheduled  default-scheduler  Successfully assigned ${namespace}/${podName} to ${nodeName}`;
}

/** Exact `Normal  Preempted` event line (facts §6). */
export function formatPreemptedEvent(nodeName: string): string {
  return `Normal  Preempted  default-scheduler  Preempted by pod <uid> on node ${nodeName}`;
}

/** Exact `Warning  BackOff` event line (facts §4). */
export function formatOomBackOffEvent(
  containerName: string,
  podName: string,
  namespace: string,
): string {
  return `Warning  BackOff  kubelet  Back-off restarting failed container ${containerName} in pod ${podName}_${namespace}(<uid>)`;
}

/** Exact `Normal  SuccessfulRescale` event line (facts §8). */
export function formatHpaRescaleEvent(newSize: number): string {
  return `Normal  SuccessfulRescale  New size: ${newSize}; reason: cpu resource utilization (percentage of request) above target`;
}

/** Exact `Warning  EvictionThresholdMet` node event (facts §5). */
export function formatEvictionThresholdMetEvent(): string {
  return "Warning  EvictionThresholdMet  kubelet  Attempting to reclaim memory";
}
