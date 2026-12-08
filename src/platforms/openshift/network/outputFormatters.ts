import type { NodeState, PodState } from "../../../core/contracts";
import type { LatencyProfileCondition, WorkerLatencyProfileName } from "./latencyProfiles";

/**
 * Verbatim OpenShift 4.22 / Linux bonding / Kubernetes 1.35 commands, outputs,
 * kernel logs, Kubernetes events, and alert strings.
 *
 * Every quoted output string here is copied strictly from:
 * - docs/openshift-network-facts.md
 * - docs/openshift-virt-facts.md (§drain)
 *
 * Never invent unconfirmed strings, kernel patch versions, IP addresses, MAC
 * addresses, or vendor switch CLI. Where exact stdout is unverified, emit a
 * clearly marked `#` comment.
 */

export const NETWORK_SHELL_PROMPT = "[admin@workstation ~]$";

/** Exact NMState active-backup bond example from docs/openshift-network-facts.md §1 (doc example only). */
export const NMSTATE_BOND_DOC_EXAMPLE = [
  "    - name: bond0",
  "      type: bond",
  "      state: up",
  "      link-aggregation:",
  "        mode: active-backup",
  "        options:",
  "          miimon: '140'",
  "        port:",
  "        - eth1",
  "        - eth2",
] as const;

export interface BondMemberProcInfo {
  interfaceName: string; // "ens1f0" | "ens1f1"
  up: boolean;
  failureCount: number;
}

export interface BondProcInfo {
  bondName: string; // "bond0"
  activeInterface?: string; // "ens1f0" | "ens1f1" | undefined ("None")
  members: readonly BondMemberProcInfo[];
}

export function formatDebugBondCommand(nodeName: string): string {
  return `oc debug node/${nodeName} -- chroot /host cat /proc/net/bonding/bond0`;
}

/**
 * Verbatim `/proc/net/bonding/bond0` layout from Linux `bond_procfs.c`
 * (docs/openshift-network-facts.md §1).
 * Uses literal `v5.14.0-…` (exact RHCOS 4.22 kernel release is unconfirmed) and
 * literal `xx:xx:xx:xx:xx:xx` (never a real-looking MAC address).
 */
export function formatProcNetBondingOutput(info: BondProcInfo): string[] {
  const anyUp = info.members.some((m) => m.up);
  const activeSlave = anyUp && info.activeInterface ? info.activeInterface : "None";
  const bondMiiStatus = anyUp ? "up" : "down";

  const lines: string[] = [
    "Ethernet Channel Bonding Driver: v5.14.0-…",
    "",
    "Bonding Mode: fault-tolerance (active-backup)",
    "Primary Slave: None",
    `Currently Active Slave: ${activeSlave}`,
    `MII Status: ${bondMiiStatus}`,
    "MII Polling Interval (ms): 100",
    "Up Delay (ms): 0",
    "Down Delay (ms): 0",
    "Peer Notification Delay (ms): 0",
  ];

  for (const member of info.members) {
    lines.push(
      "",
      `Slave Interface: ${member.interfaceName}`,
      `MII Status: ${member.up ? "up" : "down"}`,
      `Speed: ${member.up ? "25000 Mbps" : "Unknown"}`,
      `Duplex: ${member.up ? "full" : "Unknown"}`,
      `Link Failure Count: ${member.failureCount}`,
      "Permanent HW addr: xx:xx:xx:xx:xx:xx",
      "Slave queue ID: 0",
    );
  }

  return lines;
}

// ---------------------------------------------------------------------------
// Kernel bond log lines (Linux drivers/net/bonding/bond_main.c, facts §1)
// ---------------------------------------------------------------------------

export function formatKernelSlaveDown(nodeName: string, iface: string): string {
  return `${nodeName} kernel: bond0: (slave ${iface}): link status definitely down, disabling slave`;
}

export function formatKernelNewActiveSlave(nodeName: string, iface: string): string {
  return `${nodeName} kernel: bond0: (slave ${iface}): making interface the new active one`;
}

export function formatKernelSlaveUp(nodeName: string, iface: string): string {
  return `${nodeName} kernel: bond0: (slave ${iface}): link status definitely up, 25000 Mbps full duplex`;
}

export function formatKernelNoActiveInterface(nodeName: string): string {
  return `${nodeName} kernel: bond0: now running without any active interface!`;
}

export function formatKernelActiveInterfaceUp(nodeName: string): string {
  return `${nodeName} kernel: bond0: active interface up!`;
}

// ---------------------------------------------------------------------------
// oc get nodes / oc describe node / oc get pods (facts §3 & §6)
// ---------------------------------------------------------------------------

export function formatNodeStatusColumn(node: NodeState, cordoned: boolean): string {
  const isReady = node.readyCondition !== "Unknown" && node.readyCondition !== "False" && node.lifecycle !== "not-ready" && node.lifecycle !== "failed";
  const base = isReady ? "Ready" : "NotReady";
  return cordoned ? `${base},SchedulingDisabled` : base;
}

/**
 * Verbatim `oc get nodes` columns: NAME STATUS ROLES AGE VERSION (facts §3).
 * Uses `v1.35.…` (Kubernetes 1.35; the exact patch release is unconfirmed, so it is elided like the kernel release).
 */
export function formatOcGetNodesOutput(
  nodes: readonly NodeState[],
  cordonedNodeIds: ReadonlySet<string>,
): string[] {
  const header = "NAME       STATUS                       ROLES                  AGE   VERSION";
  const rows = nodes.map((n) => {
    const status = formatNodeStatusColumn(n, cordonedNodeIds.has(n.id));
    const roles = n.role === "control-plane" ? "control-plane,master" : "worker";
    return `${n.name.padEnd(10)} ${status.padEnd(28)} ${roles.padEnd(22)} 42d   v1.35.…`;
  });
  return [header, ...rows];
}

/**
 * Verbatim `oc describe node <node>` excerpt (Taints + Conditions table, facts §3 & §6).
 */
export function formatOcDescribeNodeOutput(params: {
  node: NodeState;
  taints: readonly string[];
  readyCondition: "True" | "False" | "Unknown";
  readyReason: string;
  readyMessage: string;
  lastHeartbeatText: string;
  lastTransitionText: string;
}): string[] {
  const taintLines =
    params.taints.length === 0
      ? ["Taints:             <none>"]
      : params.taints.map((t, idx) =>
          idx === 0 ? `Taints:             ${t}` : `                    ${t}`,
        );
  const lines = [
    `Name:               ${params.node.name}`,
    ...taintLines,
    "Conditions:",
    "  Type             Status    LastHeartbeatTime   LastTransitionTime  Reason             Message",
  ];
  if (params.readyCondition === "Unknown") {
    lines.push(
      `  MemoryPressure   ${"Unknown".padEnd(9)} ${params.lastHeartbeatText.padEnd(19)} ${params.lastTransitionText.padEnd(19)} ${"NodeStatusUnknown".padEnd(18)} Kubelet stopped posting node status.`,
    );
  }
  lines.push(
    `  Ready            ${params.readyCondition.padEnd(9)} ${params.lastHeartbeatText.padEnd(19)} ${params.lastTransitionText.padEnd(19)} ${params.readyReason.padEnd(18)} ${params.readyMessage}`,
  );
  return lines;
}

/**
 * Verbatim `oc get pods` columns: NAME READY STATUS RESTARTS AGE (no `-o wide`, no IPs — facts §6).
 * Names each pod's node in a `#` comment when `includeNodeComments` is true.
 */
export function formatOcGetPodsOutput(
  pods: readonly PodState[],
  options?: { includeNodeComments?: boolean },
): string[] {
  const header = "NAME               READY   STATUS        RESTARTS   AGE";
  const lines = [header];
  for (const p of pods) {
    let status: string;
    let ready: string;
    if (p.phase === "terminating") {
      status = "Terminating";
      ready = "0/1";
    } else if (p.phase === "pending") {
      status = "Pending";
      ready = "0/1";
    } else if (p.phase === "starting") {
      status = "ContainerCreating";
      ready = "0/1";
    } else {
      status = "Running";
      ready = p.unreachable ? "0/1" : "1/1";
    }
    lines.push(`${p.id.padEnd(18)} ${ready.padEnd(7)} ${status.padEnd(13)} 0          42d`);
  }
  if (options?.includeNodeComments) {
    for (const p of pods) {
      if (p.nodeId) {
        lines.push(`# ${p.id} is scheduled on ${p.nodeId}${p.unreachable ? " (node unreachable)" : ""}`);
      } else {
        lines.push(`# ${p.id} is Pending${p.reason ? ` (${p.reason})` : ""}`);
      }
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Drain / cordon / uncordon / force-delete / API unreachable (facts §3 & §6)
// ---------------------------------------------------------------------------

export function formatCordonCommand(nodeName: string): string {
  return `oc adm cordon ${nodeName}`;
}

export function formatCordonedLine(nodeName: string): string {
  return `node/${nodeName} cordoned`;
}

export function formatUncordonCommand(nodeName: string): string {
  return `oc adm uncordon ${nodeName}`;
}

export function formatUncordonedLine(nodeName: string): string {
  return `node/${nodeName} uncordoned`;
}

export function formatDrainCommand(nodeName: string): string {
  return `oc adm drain ${nodeName} --ignore-daemonsets --delete-emptydir-data`;
}

export function formatEvictingPodLine(namespace: string, podName: string): string {
  return `evicting pod ${namespace}/${podName}`;
}

export function formatPodEvictedLine(podName: string): string {
  return `pod/${podName} evicted`;
}

export function formatNodeDrainedLine(nodeName: string): string {
  return `node/${nodeName} drained`;
}

export function formatDrainPdbRetryLine(podName: string, namespace: string): string {
  return `error when evicting pods/"${podName}" -n "${namespace}" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`;
}

export function formatForceDeletePodCommand(podName: string): string {
  return `oc delete pod ${podName} --grace-period=0 --force`;
}

export function formatForceDeletePodOutput(podName: string, namespace: string): string[] {
  return [
    "Warning: Immediate deletion does not wait for confirmation that the running resource has been terminated. The resource may continue to run on the cluster indefinitely.",
    `pod "${podName}" force deleted from ${namespace} namespace`,
  ];
}

export function formatApiUnreachableOutput(): string[] {
  return [
    "Unable to connect to the server:",
    "# a network timeout (Rack A is isolated and etcd has no quorum)",
  ];
}

// ---------------------------------------------------------------------------
// Worker latency profile CLI & conditions (facts §4)
// ---------------------------------------------------------------------------

export const EDIT_NODES_CONFIG_CMD = "oc edit nodes.config/cluster";

export const CHECK_LATENCY_CONDITIONS_CMD =
  "oc get KubeControllerManager -o yaml | grep -i workerlatency -A 5 -B 5";

export function formatNodesConfigSnippet(profile: WorkerLatencyProfileName): string[] {
  return [
    "apiVersion: config.openshift.io/v1",
    "kind: Node",
    "metadata:",
    "  name: cluster",
    "spec:",
    `  workerLatencyProfile: ${profile}`,
  ];
}

/**
 * Same shape as the docs' example output (nodes-cluster-worker-latency-profiles-using.adoc):
 * `- lastTransitionTime`, then `message` only when set (it is omitted when empty), `reason`,
 * `status`, `type`, between `# ...` elisions. The timestamp is a display value.
 */
export function formatLatencyConditionsOutput(
  conditions: readonly LatencyProfileCondition[],
  lastTransitionTime = "2026-12-08T23:10:00Z",
): string[] {
  const lines: string[] = ["# ..."];
  for (const c of conditions) {
    lines.push(`    - lastTransitionTime: "${lastTransitionTime}"`);
    if (c.message) lines.push(`      message: ${c.message}`);
    lines.push(`      reason: ${c.reason}`, `      status: "${c.status}"`, `      type: ${c.type}`);
  }
  lines.push("# ...");
  return lines;
}

// ---------------------------------------------------------------------------
// Verbatim Prometheus alert summaries & descriptions (facts §5)
// ---------------------------------------------------------------------------

export function formatNodeBondingDegradedAlert(bondName: string, nodeName: string): string {
  return `Bonding interface is degraded. Bonding interface ${bondName} on ${nodeName} is in degraded state due to one or more slave failures.`;
}

export function formatNodeNetworkInterfaceFlappingAlert(
  device: string,
  nodeExporterPod: string,
): string {
  // Note: summary intentionally has NO trailing period per facts §5.
  return `Network interface is often changing its status — Network interface "${device}" changing its up status often on node-exporter openshift-monitoring/${nodeExporterPod}`;
}

export function formatKubeNodeNotReadyAlert(nodeName: string): string {
  return `Node is not ready. ${nodeName} has been unready for more than 15 minutes.`;
}

export function formatKubeNodeUnreachableAlert(nodeName: string): string {
  return `Node is unreachable. ${nodeName} is unreachable and some workloads may be rescheduled.`;
}

export function formatKubeNodeReadinessFlappingAlert(nodeName: string, changes: number): string {
  return `Node readiness status is flapping. The readiness status of node ${nodeName} has changed ${changes} times in the last 15 minutes.`;
}

export function formatEtcdInsufficientMembersAlert(availableCount: number): string {
  return (
    `etcd is reporting that a majority of instances are unavailable. ` +
    `etcd is reporting fewer instances are available than are needed (${availableCount}). ` +
    `When etcd does not have a majority of instances available the Kubernetes and OpenShift APIs will reject read and write requests and operations that preserve the health of workloads cannot be performed. ` +
    `This can occur when multiple control plane nodes are powered off or are unable to connect to each other via the network. ` +
    `Check that all control plane nodes are powered on and that network connections between each machine are functional.`
  );
}

export function formatEtcdNoLeaderAlert(instance: string): string {
  return `etcd cluster has no leader. etcd cluster "etcd": member ${instance} has no leader.`;
}

export function formatEtcdMembersDownAlert(downCount: number): string {
  return `etcd cluster members are down. etcd cluster "etcd": members are down (${downCount}).`;
}
