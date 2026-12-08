import type {
  FailedPodInfo,
  NodeState,
  WorkloadState,
} from "../../../core/contracts";
import {
  formatHumanDuration,
  formatKubectlGetNodesOutput,
  type FormatGetNodesOptions,
} from "../outputFormatters";
import type {
  CapacityPod,
  InternalJoinToken,
  K8sEventRow,
  ReplicaSetFailureRecord,
} from "./types";

/**
 * Verbatim Kubernetes v1.37.3 CLI & Event formatters strictly grounded in
 * docs/kubernetes-capacity-facts.md (especially §11) and docs/kubernetes-upgrade-facts.md.
 *
 * Rules:
 * - Event tables always use `Type  Reason  Age  From  Message` with dashes row and HumanDuration Age.
 * - Verified From values: `default-scheduler`, `kubelet`, `replicaset-controller`, `horizontal-pod-autoscaler`.
 * - ASCII sort (Go `sort.Strings`) wherever Kubernetes sorts strings.
 * - Zero quantities print `0` (never `0Ki`).
 * - Timestamps in Go `RFC1123Z` derived deterministically from a fixed lesson UTC base + sim time.
 * - No real hostnames, IPs, vendor names, or real UIDs (use `api.cluster.example:6443`, `<uid>`).
 */

export { formatHumanDuration };

/** Fixed lesson start timestamp: Sat, 05 Dec 2026 09:00:00 +0000 (UTC). */
export const CAPACITY_LESSON_BASE_EPOCH_MS = Date.UTC(2026, 11, 5, 9, 0, 0);

const RFC1123_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const RFC1123_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Formats a UTC epoch millisecond timestamp in Go's `time.RFC1123Z` format (e.g. `Sat, 05 Dec 2026 09:14:05 +0000`). */
export function formatRfc1123Z(epochMs: number): string {
  const d = new Date(epochMs);
  const dayName = RFC1123_DAYS[d.getUTCDay()]!;
  const dd = pad2(d.getUTCDate());
  const mon = RFC1123_MONTHS[d.getUTCMonth()]!;
  const yyyy = d.getUTCFullYear();
  const hh = pad2(d.getUTCHours());
  const mm = pad2(d.getUTCMinutes());
  const ss = pad2(d.getUTCSeconds());
  return `${dayName}, ${dd} ${mon} ${yyyy} ${hh}:${mm}:${ss} +0000`;
}

/** Formats a Lesson 10 simulation timestamp (seconds relative to lesson start) as Go `RFC1123Z`. */
export function formatLessonRfc1123Z(simSeconds: number): string {
  return formatRfc1123Z(CAPACITY_LESSON_BASE_EPOCH_MS + Math.floor(simSeconds) * 1000);
}

/** Standard ASCII lexicographical comparator matching Go's `sort.Strings`. */
export function compareGoStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Tab-aligns rows with `gap` spaces minimum between columns and no trailing spaces. */
function formatAlignedTable(
  rows: readonly (readonly string[])[],
  options: { indent?: string; gap?: number } = {},
): string[] {
  if (rows.length === 0) return [];
  const indent = options.indent ?? "";
  const gap = options.gap ?? 2;
  const colCount = Math.max(...rows.map((r) => r.length));
  const widths: number[] = Array.from({ length: colCount }, (_, colIdx) =>
    Math.max(...rows.map((r) => (r[colIdx] ?? "").length)),
  );
  return rows.map((row) => {
    let line = indent;
    for (let c = 0; c < row.length; c++) {
      const cell = row[c] ?? "";
      if (c === row.length - 1) {
        line += cell;
      } else {
        line += cell.padEnd(widths[c]! + gap);
      }
    }
    return line;
  });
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

/** Formats memory quantity in Kubernetes binary form (`0`, `512Mi`, `8Gi`). */
export function formatMemoryQuantity(gib: number): string {
  if (gib <= 1e-9) return "0";
  const mib = Math.round(gib * 1024);
  if (mib === 0) return "0";
  if (mib % 1024 === 0) {
    return `${mib / 1024}Gi`;
  }
  return `${mib}Mi`;
}

/** Formats memory in KiB as kubelet eviction messages do (e.g. `87432Ki`), printing `0` (never `0Ki`) for zero. */
export function formatMemoryKi(gib: number): string {
  const ki = Math.max(0, Math.round(gib * 1024 * 1024));
  if (ki === 0) return "0";
  return `${ki}Ki`;
}

/** Formats memory in MiB as `kubectl top` does (e.g. `38912Mi`). */
export function formatMemoryMi(gib: number): string {
  const mi = Math.max(0, Math.round(gib * 1024));
  return `${mi}Mi`;
}

/** Formats elapsed seconds using Kubernetes `duration.HumanDuration` (facts §11). */
export function formatK8sAge(ageSeconds: number): string {
  return formatHumanDuration(ageSeconds);
}

/** Formats the `Age` cell for a `describe` Events table, supporting repeated occurrences `<age> (x<n> over <first-age>)`. */
export function formatEventAge(event: K8sEventRow, simSeconds: number): string {
  const age = formatHumanDuration(Math.max(0, simSeconds - event.atSimSeconds));
  if (event.count && event.count > 1 && event.firstAtSimSeconds !== undefined) {
    const firstAge = formatHumanDuration(Math.max(0, simSeconds - event.firstAtSimSeconds));
    return `${age} (x${event.count} over ${firstAge})`;
  }
  return age;
}

/**
 * Exact `kubectl describe` Events section (`describe.go DescribeEvents`, facts §11):
 * - Empty: `Events:  <none>`
 * - Non-empty: `Events:` then tab-aligned `Type  Reason  Age  From  Message` + dashes row + event rows.
 */
export function formatDescribeEvents(
  events: readonly K8sEventRow[],
  simSeconds: number,
): string[] {
  if (events.length === 0) {
    return ["Events:  <none>"];
  }
  const rows: string[][] = [
    ["Type", "Reason", "Age", "From", "Message"],
    ["----", "------", "----", "----", "-------"],
    ...events.map((ev) => [
      ev.type,
      ev.reason,
      formatEventAge(ev, simSeconds),
      ev.from,
      ev.message,
    ]),
  ];
  return ["Events:", ...formatAlignedTable(rows, { indent: "  ", gap: 2 })];
}

/**
 * Reuses lesson 3's `kubectl get nodes` formatter (`NAME  STATUS  ROLES  AGE  VERSION`),
 * filtering out unjoined spare servers (`joined === false`).
 */
export function formatCapacityGetNodes(
  nodes: readonly NodeState[],
  options: FormatGetNodesOptions = {},
): string[] {
  const joinedNodes = nodes.filter((n) => n.joined !== false);
  return formatKubectlGetNodesOutput(joinedNodes, {
    defaultAgeSeconds: 12 * 86400,
    ...options,
  });
}

/**
 * Exact `kubectl top node` format (facts §2):
 * Columns: `NAME  CPU(cores)  CPU(%)  MEMORY(bytes)  MEMORY(%)`
 * Unjoined servers (`joined === false`) are omitted.
 */
export function formatKubectlTopNode(nodes: readonly NodeState[]): string[] {
  const rows: string[][] = [
    ["NAME", "CPU(cores)", "CPU(%)", "MEMORY(bytes)", "MEMORY(%)"],
    ...nodes
      .filter((n) => n.joined !== false)
      .map((n) => {
        const usedCpu = n.usedCpu ?? 0;
        const capCpu = Math.max(0.001, n.capacityCpu);
        const cpuPct = Math.round((usedCpu / capCpu) * 100);
        const usedMem = n.usedMemoryGiB ?? 0;
        const capMem = Math.max(0.001, n.capacityMemoryGiB ?? 128);
        const memPct = Math.round((usedMem / capMem) * 100);
        return [
          n.name,
          formatCpuMillis(usedCpu),
          `${cpuPct}%`,
          formatMemoryMi(usedMem),
          `${memPct}%`,
        ];
      }),
  ];
  return formatAlignedTable(rows, { gap: 3 });
}

/**
 * Exact `kubectl top pod` format (facts §2):
 * Columns: `NAME  CPU(cores)  MEMORY(bytes)` (or with `NAMESPACE` first when `allNamespaces` is true).
 */
export function formatKubectlTopPod(
  pods: readonly CapacityPod[],
  workloadsById: ReadonlyMap<string, WorkloadState>,
  options: {
    namespace?: string;
    allNamespaces?: boolean;
    podUsage: (p: CapacityPod) => { cpu: number; memoryGiB: number };
  },
): string[] {
  const filtered = pods.filter((p) => {
    if (p.nodeId === null || p.phase === "pending" || p.phase === "crashed") return false;
    const ns = workloadsById.get(p.workloadId)?.resources?.namespace ?? "default";
    if (options.namespace && ns !== options.namespace) return false;
    return true;
  });

  if (options.allNamespaces) {
    const rows: string[][] = [
      ["NAMESPACE", "NAME", "CPU(cores)", "MEMORY(bytes)"],
      ...filtered.map((p) => {
        const ns = workloadsById.get(p.workloadId)?.resources?.namespace ?? "default";
        const usage = options.podUsage(p);
        return [ns, p.id, formatCpuMillis(usage.cpu), formatMemoryMi(usage.memoryGiB)];
      }),
    ];
    return formatAlignedTable(rows, { gap: 3 });
  }

  const rows: string[][] = [
    ["NAME", "CPU(cores)", "MEMORY(bytes)"],
    ...filtered.map((p) => {
      const usage = options.podUsage(p);
      return [p.id, formatCpuMillis(usage.cpu), formatMemoryMi(usage.memoryGiB)];
    }),
  ];
  return formatAlignedTable(rows, { gap: 3 });
}

/**
 * Exact `kubectl describe node <node>` (v1.37.3 code layout per facts §2 & §11):
 * - Conditions table with dashes row and Go RFC1123Z timestamps.
 * - Non-terminated Pods table with exact Pod names and HumanDuration Ages.
 * - Allocated resources summary with integer-truncated percentages.
 * - Events table (`Type  Reason  Age  From  Message` or `Events:  <none>`).
 */
export function formatKubectlDescribeNode(params: {
  node: NodeState;
  pods: readonly CapacityPod[];
  workloadsById: ReadonlyMap<string, WorkloadState>;
  simSeconds: number;
  memoryPressureTransitionAtSimSeconds?: number;
  nodeJoinedAtSimSeconds?: number;
  events?: readonly K8sEventRow[];
}): string[] {
  const {
    node,
    pods,
    workloadsById,
    simSeconds,
    memoryPressureTransitionAtSimSeconds,
    nodeJoinedAtSimSeconds,
    events = [],
  } = params;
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

  const podTableRows: string[][] = [
    ["Namespace", "Name", "CPU Requests", "CPU Limits", "Memory Requests", "Memory Limits", "Age"],
    ["---------", "----", "------------", "----------", "---------------", "-------------", "---"],
  ];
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
    const age = formatHumanDuration(Math.max(0, simSeconds - p.createdAtSimSeconds));

    podTableRows.push([
      ns,
      p.id,
      `${formatCpuQuantity(reqCpu)} (${reqCpuPct}%)`,
      `${formatCpuQuantity(limCpu)} (${limCpuPct}%)`,
      `${formatMemoryQuantity(reqMem)} (${reqMemPct}%)`,
      `${formatMemoryQuantity(limMem)} (${limMemPct}%)`,
      age,
    ]);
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

  const lastHeartbeat = formatLessonRfc1123Z(simSeconds);
  const transitionSimSec =
    memoryPressureTransitionAtSimSeconds ?? nodeJoinedAtSimSeconds ?? -12 * 86400;
  const lastTransition = formatLessonRfc1123Z(transitionSimSec);

  const conditionRows: string[][] = [
    ["Type", "Status", "LastHeartbeatTime", "LastTransitionTime", "Reason", "Message"],
    ["----", "------", "-----------------", "------------------", "------", "-------"],
    [
      "MemoryPressure",
      memPressureStatus,
      lastHeartbeat,
      lastTransition,
      memPressureReason,
      memPressureMsg,
    ],
  ];

  const lines: string[] = [
    `Name:               ${node.name}`,
    `Taints:             ${taints[0]}`,
    ...taints.slice(1).map((t) => `                    ${t}`),
    `Unschedulable:      ${unschedulable ? "true" : "false"}`,
    "Conditions:",
    ...formatAlignedTable(conditionRows, { indent: "  ", gap: 2 }),
    `Non-terminated Pods:          (${nodePods.length} in total)`,
    ...formatAlignedTable(podTableRows, { indent: "  ", gap: 2 }),
    "Allocated resources:",
    "  (Total limits may be over 100 percent, i.e., overcommitted.)",
    "  Resource           Requests        Limits",
    "  --------           --------        ------",
    `  cpu                ${`${formatCpuQuantity(totalReqCpu)} (${totalReqCpuPct}%)`.padEnd(15)} ${formatCpuQuantity(totalLimCpu)} (${totalLimCpuPct}%)`,
    `  memory             ${`${formatMemoryQuantity(totalReqMem)} (${totalReqMemPct}%)`.padEnd(15)} ${formatMemoryQuantity(totalLimMem)} (${totalLimMemPct}%)`,
    "  ephemeral-storage  0 (0%)          0 (0%)",
    ...formatDescribeEvents(events, simSeconds),
  ];

  return lines;
}

/**
 * Formats `kubectl get pods -n <ns>` including active Pods AND Failed/Evicted Pods (facts §4, §5, §11).
 * RESTARTS prints `0`, or `<n> (<age> ago)` once a container has restarted.
 */
export function formatKubectlGetPods(params: {
  pods: readonly CapacityPod[];
  failedPods: readonly FailedPodInfo[];
  workloadsById: ReadonlyMap<string, WorkloadState>;
  namespace?: string;
  simSeconds: number;
}): string[] {
  const { pods, failedPods, workloadsById, namespace, simSeconds } = params;
  const rows: string[][] = [["NAME", "READY", "STATUS", "RESTARTS", "AGE"]];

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
    const crashCount = p.crashCount ?? 0;
    const restarts =
      crashCount > 0
        ? `${crashCount} (${formatHumanDuration(Math.max(0, simSeconds - (p.lastOomAtSimSeconds ?? simSeconds)))} ago)`
        : "0";
    const age = formatHumanDuration(Math.max(0, simSeconds - p.createdAtSimSeconds));
    rows.push([p.id, ready, status, restarts, age]);
  }

  for (const fp of failedPods) {
    if (namespace && fp.namespace !== namespace) continue;
    const age = formatHumanDuration(Math.max(0, simSeconds - fp.atSimSeconds));
    rows.push([fp.name, "0/1", fp.reason, "0", age]);
  }

  return formatAlignedTable(rows, { gap: 3 });
}

/**
 * Formats `kubectl describe pod <name> -n <ns>` with QoS, Priority, Last State / OOMKilled,
 * and standard `Type  Reason  Age  From  Message` Events table (facts §1, §4, §6, §11).
 */
export function formatKubectlDescribePod(params: {
  pod: CapacityPod;
  workload: WorkloadState;
  simSeconds?: number;
}): string[] {
  const { pod, workload, simSeconds = 0 } = params;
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

  const eventRows: K8sEventRow[] = [];
  if (pod.phase === "pending" && pod.reason) {
    eventRows.push({
      type: "Warning",
      reason: "FailedScheduling",
      atSimSeconds: pod.lastFailedSchedulingAtSimSeconds ?? pod.createdAtSimSeconds,
      ...(pod.failedSchedulingCount &&
      pod.failedSchedulingCount > 1 &&
      pod.firstFailedSchedulingAtSimSeconds !== undefined
        ? {
            count: pod.failedSchedulingCount,
            firstAtSimSeconds: pod.firstFailedSchedulingAtSimSeconds,
          }
        : {}),
      from: "default-scheduler",
      message: pod.reason,
    });
  } else if (pod.lastTerminationReason === "OOMKilled") {
    eventRows.push({
      type: "Warning",
      reason: "BackOff",
      atSimSeconds: pod.lastOomAtSimSeconds ?? simSeconds,
      ...(pod.crashCount && pod.crashCount > 1 && pod.firstOomAtSimSeconds !== undefined
        ? { count: pod.crashCount, firstAtSimSeconds: pod.firstOomAtSimSeconds }
        : {}),
      from: "kubelet",
      message: `spec.containers{${pod.containerName}}: Back-off restarting failed container ${pod.containerName} in pod ${pod.id}_${ns}(<uid>)`,
    });
  } else if (pod.nodeId) {
    eventRows.push({
      type: "Normal",
      reason: "Scheduled",
      atSimSeconds: pod.scheduledAtSimSeconds ?? pod.createdAtSimSeconds,
      from: "default-scheduler",
      message: `Successfully assigned ${ns}/${pod.id} to ${pod.nodeId}`,
    });
  }

  lines.push(...formatDescribeEvents(eventRows, simSeconds));
  return lines;
}

/** Exact `kubectl set resources` output (facts §2). */
export function formatSetResourcesOutput(deploymentName: string): string {
  return `deployment.apps/${deploymentName} resource requirements updated`;
}

/** Exact `kubectl get hpa` output (facts §8). */
export function formatKubectlGetHpa(
  workloads: readonly WorkloadState[],
  namespace?: string,
  simSeconds = 0,
): string[] {
  const rows: string[][] = [
    ["NAME", "REFERENCE", "TARGETS", "MINPODS", "MAXPODS", "REPLICAS", "AGE"],
  ];
  const hpaAge = formatHumanDuration(Math.max(0, simSeconds - -12 * 86400));
  for (const w of workloads) {
    if (!w.hpa) continue;
    const ns = w.resources?.namespace ?? "default";
    if (namespace && ns !== namespace) continue;
    const targetText =
      w.hpa.currentCpuUtilizationPercent === null || w.hpa.currentCpuUtilizationPercent === undefined
        ? `cpu: <unknown>/${w.hpa.targetCpuUtilizationPercent}%`
        : `cpu: ${w.hpa.currentCpuUtilizationPercent}%/${w.hpa.targetCpuUtilizationPercent}%`;
    rows.push([
      w.name,
      `Deployment/${w.name}`,
      targetText,
      String(w.hpa.minReplicas),
      String(w.hpa.maxReplicas),
      String(w.replicas),
      hpaAge,
    ]);
  }
  return formatAlignedTable(rows, { gap: 3 });
}

/**
 * Exact `kubectl describe hpa` output (`describeHorizontalPodAutoscalerV2`, facts §8 & §11):
 * Name, Namespace, CreationTimestamp (RFC1123Z), Reference, Metrics, Min/Max replicas,
 * Deployment pods, Conditions (with dashes row), Events (with Age & From).
 */
export function formatKubectlDescribeHpa(
  workload: WorkloadState,
  options: {
    simSeconds?: number;
    createdAtSimSeconds?: number;
    currentAvgCpuCores?: number;
    events?: readonly K8sEventRow[];
  } = {},
): string[] {
  const hpa = workload.hpa;
  if (!hpa) return [];
  const simSeconds = options.simSeconds ?? 0;
  const createdAt = options.createdAtSimSeconds ?? -12 * 86400;

  let metricLine: string;
  if (hpa.currentCpuUtilizationPercent === null || hpa.currentCpuUtilizationPercent === undefined) {
    metricLine = `  resource cpu on pods  (as a percentage of request):  <unknown> / ${hpa.targetCpuUtilizationPercent}%`;
  } else {
    const cpuMillis =
      options.currentAvgCpuCores !== undefined
        ? Math.round(options.currentAvgCpuCores * 1000)
        : Math.round((hpa.currentCpuUtilizationPercent / 100) * workload.cpuPerReplica * 1000);
    metricLine = `  resource cpu on pods  (as a percentage of request):  ${hpa.currentCpuUtilizationPercent}% (${cpuMillis}m) / ${hpa.targetCpuUtilizationPercent}%`;
  }

  const lines: string[] = [
    `Name:                                                  ${workload.name}`,
    `Namespace:                                             ${workload.resources?.namespace ?? "default"}`,
    `CreationTimestamp:                                     ${formatLessonRfc1123Z(createdAt)}`,
    `Reference:                                             Deployment/${workload.name}`,
    "Metrics:                                               ( current / target )",
    metricLine,
    `Min replicas:                                          ${hpa.minReplicas}`,
    `Max replicas:                                          ${hpa.maxReplicas}`,
    `Deployment pods:                                       ${workload.replicas} current / ${hpa.desiredReplicas ?? workload.replicas} desired`,
    "Conditions:",
  ];

  const condRows: string[][] = [
    ["Type", "Status", "Reason", "Message"],
    ["----", "------", "------", "-------"],
  ];
  if (hpa.limitedReason === "TooManyReplicas") {
    condRows.push([
      "ScalingLimited",
      "True",
      "TooManyReplicas",
      "the desired replica count is more than the maximum replica count",
    ]);
    lines.push(...formatAlignedTable(condRows, { indent: "  ", gap: 2 }));
  } else if (hpa.limitedReason === "ScaleUpLimit") {
    condRows.push([
      "ScalingLimited",
      "True",
      "ScaleUpLimit",
      "the desired replica count is increasing faster than the maximum scale rate",
    ]);
    lines.push(...formatAlignedTable(condRows, { indent: "  ", gap: 2 }));
  } else {
    lines.push(...formatAlignedTable(condRows, { indent: "  ", gap: 2 }));
    lines.push("# ScalingLimited is False (within min/max bounds)");
  }

  lines.push(...formatDescribeEvents(options.events ?? [], simSeconds));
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
 * Exact `kubectl describe rs -n <ns>` Events section (facts §7 & §11):
 * Uses verified `Type  Reason  Age  From  Message` with `replicaset-controller`.
 */
export function formatKubectlDescribeRsFailures(
  records: readonly ReplicaSetFailureRecord[],
  simSeconds = 0,
): string[] {
  const rows: K8sEventRow[] = records.map((r) => ({
    type: "Warning",
    reason: "FailedCreate",
    atSimSeconds: r.atSimSeconds,
    from: "replicaset-controller",
    message: `Error creating: ${r.message}`,
  }));
  return formatDescribeEvents(rows, simSeconds);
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
    const expires =
      t.expiresAtSimSeconds === null
        ? "<never>"
        : new Date(CAPACITY_LESSON_BASE_EPOCH_MS + Math.floor(t.expiresAtSimSeconds) * 1000)
            .toISOString()
            .replace(/\.\d{3}Z$/, "Z");
    return `${t.fullToken.padEnd(25)} ${ttl.padEnd(11)} ${expires.padEnd(22)} authentication,signing   <none>                                                     system:bootstrappers:kubeadm:default-node-token`;
  });
  return [header, ...rows];
}

/** Exact `Normal  Scheduled` event line with Age & From (facts §1 & §11). */
export function formatScheduledEvent(
  namespace: string,
  podName: string,
  nodeName: string,
  ageSeconds = 0,
): string {
  return `Normal  Scheduled  ${formatHumanDuration(ageSeconds)}  default-scheduler  Successfully assigned ${namespace}/${podName} to ${nodeName}`;
}

/** Exact `Normal  Preempted` event line with Age & From (facts §6 & §11). */
export function formatPreemptedEvent(nodeName: string, ageSeconds = 0): string {
  return `Normal  Preempted  ${formatHumanDuration(ageSeconds)}  default-scheduler  Preempted by pod <uid> on node ${nodeName}`;
}

/** Exact `Warning  BackOff` event line with Age, From & `spec.containers{<name>}:` prefix (facts §4 & §11). */
export function formatOomBackOffEvent(
  containerName: string,
  podName: string,
  namespace: string,
  ageSeconds = 0,
): string {
  return `Warning  BackOff  ${formatHumanDuration(ageSeconds)}  kubelet  spec.containers{${containerName}}: Back-off restarting failed container ${containerName} in pod ${podName}_${namespace}(<uid>)`;
}

/** Exact `Normal  SuccessfulRescale` event line with Age & `horizontal-pod-autoscaler` From (facts §8 & §11). */
export function formatHpaRescaleEvent(newSize: number, ageSeconds = 0): string {
  return `Normal  SuccessfulRescale  ${formatHumanDuration(ageSeconds)}  horizontal-pod-autoscaler  New size: ${newSize}; reason: cpu resource utilization (percentage of request) above target`;
}

/** Exact `Warning  EvictionThresholdMet` node event with Age & From (facts §5 & §11). */
export function formatEvictionThresholdMetEvent(ageSeconds = 0): string {
  return `Warning  EvictionThresholdMet  ${formatHumanDuration(ageSeconds)}  kubelet  Attempting to reclaim memory`;
}

/** Exact `Warning  Evicted` Pod event with Age & From (facts §5 & §11). */
export function formatEvictedEvent(message: string, ageSeconds = 0): string {
  return `Warning  Evicted  ${formatHumanDuration(ageSeconds)}  kubelet  ${message}`;
}

/** Exact `Warning  FailedCreate` ReplicaSet event with Age & verified `replicaset-controller` From (facts §7 & §11). */
export function formatReplicaSetFailedCreateEvent(message: string, ageSeconds = 0): string {
  return `Warning  FailedCreate  ${formatHumanDuration(ageSeconds)}  replicaset-controller  Error creating: ${message}`;
}
