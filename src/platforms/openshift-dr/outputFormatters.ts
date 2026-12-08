import type { DatastoreState, NodeState } from "../../core/contracts";

/**
 * Exact OpenShift 4.22 DR commands, prompts, and output formatters grounded in
 * docs/openshift-dr-facts.md. Pre-4.18 / <=4.17 procedures never appear here.
 */

export const PROMPTS = {
  workstation: "[admin@workstation ~]$",
  debugRoot: "sh-4.4#",
  ssh: (nodeId: string) => `[core@${nodeId} ~]$`,
} as const;

export const ETCD_MEMBER_IDS: Readonly<Record<string, string>> = {
  "cp-0": "7a1d8b4c9e2011a1",
  "cp-1": "9f4c2e18b3a744d2",
  "cp-2": "c38e5a71d0f922b3",
};

export const QUORUM_GUARD_OFF_CMD =
  `oc patch etcd/cluster --type=merge -p '{"spec": {"unsupportedConfigOverrides": {"useUnsupportedUnsafeNonHANonProductionUnstableEtcd": true}}}'`;

export const QUORUM_GUARD_ON_CMD =
  `oc patch etcd/cluster --type=merge -p '{"spec": {"unsupportedConfigOverrides": null}}'`;

export const FORCE_REDEPLOY_CMD =
  `oc patch etcd cluster -p='{"spec": {"forceRedeploymentReason": "recovery-'"$( date --rfc-3339=ns )"'"}}' --type=merge`;

export const ETCD_AVAILABLE_QUERY_CMD =
  `oc get etcd -o=jsonpath='{range .items[0].status.conditions[?(@.type=="EtcdMembersAvailable")]}{.message}{"\\n"}{end}'`;

export const NODE_INSTALLER_QUERY_CMD =
  `oc get etcd -o=jsonpath='{range .items[0].status.conditions[?(@.type=="NodeInstallerProgressing")]}{.reason}{"\\n"}{end}'`;

export function formatProxyYamlOutput(): string[] {
  return [
    "apiVersion: config.openshift.io/v1",
    "kind: Proxy",
    "metadata:",
    "  name: cluster",
    "spec:",
    "  trustedCA:",
    "    name: \"\"",
    "status: {}",
  ];
}

export function formatClusterBackupAbortOutput(operatorName: string): string[] {
  return [
    `Currently the ${operatorName} operator is progressing. A reliable backup requires that a rollout is not in progress.  Aborting!`,
  ];
}

export function formatClusterBackupSuccessOutput(
  backupDir: string,
  timestamp: string,
  options?: { forced?: boolean },
): string[] {
  const dirtyTag = options?.forced ? "__POSSIBLY_DIRTY__" : "";
  const snapFile = `snapshot_${timestamp}${dirtyTag}.db`;
  const lines: string[] = [];
  if (options?.forced) {
    lines.push(
      "WARNING: --force specified while an operator is progressing; marking backup files with __POSSIBLY_DIRTY__.",
    );
  }
  lines.push(
    "found latest kube-apiserver: /etc/kubernetes/static-pod-resources/kube-apiserver-pod-7",
    "found latest kube-controller-manager: /etc/kubernetes/static-pod-resources/kube-controller-manager-pod-6",
    "found latest kube-scheduler: /etc/kubernetes/static-pod-resources/kube-scheduler-pod-6",
    "found latest etcd: /etc/kubernetes/static-pod-resources/etcd-pod-5",
    `{"level":"info","ts":"2026-12-07T20:05:12Z","caller":"snapshot/v3_snapshot.go:65","msg":"created temporary db file","path":"${backupDir}/${snapFile}.part"}`,
    `Snapshot saved at ${backupDir}/${snapFile}`,
    `{"hash":2874195621,"revision":482910,"totalKey":18426,"totalSize":119537664}`,
    `snapshot db and kube resources are successfully saved to ${backupDir}`,
  );
  return lines;
}

export function formatEtcdMemberListTable(
  datastore: DatastoreState,
  options?: { newMemberIdFor?: Record<string, string> },
): string[] {
  const active = datastore.members.filter((m) => !m.removed);
  const header =
    "+------------------+---------+------+-----------------------------+-----------------------------+------------+";
  const cols =
    "|        ID        | STATUS  | NAME |         PEER ADDRS          |        CLIENT ADDRS         | IS LEARNER |";
  const rows = active.map((m) => {
    const id = (options?.newMemberIdFor?.[m.nodeId] ?? ETCD_MEMBER_IDS[m.nodeId] ?? "a000000000000001").padEnd(
      16,
    );
    const status = "started".padEnd(7);
    const name = m.name.padEnd(4);
    const peer = `https://<${m.nodeId}-ip>:2380`.padEnd(27);
    const client = `https://<${m.nodeId}-ip>:2379`.padEnd(27);
    return `| ${id} | ${status} | ${name} | ${peer} | ${client} |      false |`;
  });
  return [header, cols, header, ...rows, header];
}

export function formatEtcdEndpointHealthOutput(datastore: DatastoreState): string[] {
  const active = datastore.members.filter((m) => !m.removed);
  return active.map((m) =>
    m.healthy
      ? `https://<${m.nodeId}-ip>:2379 is healthy: successfully committed proposal: took = 3.412ms`
      : `https://<${m.nodeId}-ip>:2379 is unhealthy: failed to commit proposal: context deadline exceeded`,
  );
}

export function formatEtcdPodsOutput(
  datastore: DatastoreState,
  wide = false,
): string[] {
  const header = wide
    ? "NAME        READY   STATUS    RESTARTS   AGE   IP            NODE"
    : "NAME        READY   STATUS    RESTARTS   AGE";
  const rows = datastore.members
    .filter((m) => !m.removed)
    .map((m) => {
      const podName = `etcd-${m.nodeId}`.padEnd(11);
      // A NotReady node's pod keeps the last status its kubelet reported (see the comment line below).
      const ready = "5/5";
      const status = "Running".padEnd(9);
      if (wide) {
        return `${podName} ${ready.padEnd(7)} ${status} 0          14d   <${m.nodeId}-ip>   ${m.nodeId}`;
      }
      return `${podName} ${ready.padEnd(7)} ${status} 0          14d`;
    });
  const stale = datastore.members.filter((m) => !m.removed && !m.healthy).map((m) => m.nodeId);
  const notes = stale.map(
    (id) => `# ${id} is NotReady: its etcd pod row is the last status its kubelet reported — trust EtcdMembersAvailable`,
  );
  return [header, ...rows, ...notes];
}

export function formatMasterNodesOutput(nodes: readonly NodeState[], onlyNotReady = false): string[] {
  const cps = nodes.filter((n) => n.role === "control-plane");
  const filtered = onlyNotReady ? cps.filter((n) => n.lifecycle !== "ready") : cps;
  const rows = filtered.map((n) => {
    const status = n.lifecycle === "ready" ? "Ready" : "NotReady";
    return `${n.name.padEnd(8)} ${status.padEnd(10)} control-plane,master   14d`;
  });
  if (onlyNotReady) {
    return rows.length > 0 ? rows : ["(no NotReady control-plane nodes)"];
  }
  return ["NAME     STATUS     ROLES                  AGE", ...rows];
}

export function formatBareMetalHostManifestSummary(nodeId: string): string[] {
  return [
    `secret/${nodeId}-bmc-secret created`,
    `baremetalhost.metal3.io/${nodeId} created`,
    `# manifest: bmc.address redfish://<ilo-ip>/redfish/v1/Systems/1 (iLO 6 firmware 1.57+ for virtual media)`,
    `# manifest: bootMACAddress <${nodeId}-mac>, bootMode UEFI, online true, userData master-user-data-managed`,
  ];
}

// Verbatim output of the release-4.22 cluster-etcd-operator scripts (bindata/etcd/*.sh and
// etcd-common-tools: mv_static_pods, wait_for_containers_to_stop).
const ETCD_STATIC_POD_CONTAINERS = ["etcd", "etcdctl", "etcd-metrics", "etcd-readyz", "etcd-rev"];

function stopEtcdStaticPodLines(): string[] {
  const lines = ["...stopping etcd-pod.yaml"];
  ETCD_STATIC_POD_CONTAINERS.forEach((name, i) => {
    lines.push(`Waiting for container ${name} to stop`);
    lines.push(i === 0 ? "......complete" : "complete");
  });
  return lines;
}

export function formatDisableEtcdOutput(_nodeId: string): string[] {
  return stopEtcdStaticPodLines();
}

export function formatQuorumRestoreOutput(_nodeId: string): string[] {
  return [...stopEtcdStaticPodLines(), "starting restore-etcd static pod"];
}

export function formatCrictlEtcdPsOutput(): string[] {
  return [
    "CONTAINER           IMAGE                                       CREATED          STATE               NAME                ATTEMPT",
    "4b81f2c9a3d10       3c5d1f0a9e8b7                               32 seconds ago   Running             etcd                0",
  ];
}

export function formatClusterRestoreOutput(
  _backupDir: string,
  _snapshotFile: string,
  _staticResourcesFile: string,
  snapshotStatusJson?: string,
): string[] {
  return [
    ...(snapshotStatusJson ? [snapshotStatusJson] : []),
    ...stopEtcdStaticPodLines(),
    "Moving etcd data-dir /var/lib/etcd/member to /var/lib/etcd-backup",
    "starting restore-etcd static pod",
    "==============================================================================",
    "SNAPSHOT RESTORE COMPLETED",
    "==============================================================================",
    "",
    "NEXT STEPS: Monitor the rollout from a system with 'oc' access:",
    "",
    "1. Check if the etcd operator completes the rollout successfully:",
    "    $ oc adm wait-for-stable-cluster  # OR oc get co/etcd -w",
    "    Note: It may take a few moments for the rollout to initiate before progress is reflected.",
    "",
    "2. IF the rollout does NOT complete, apply the forceRedeploymentReason patch:",
    '    $ oc patch etcd cluster -p="{\\"spec\\":{\\"forceRedeploymentReason\\":\\"tnf-restore-$(date +%s)\\"}}" --type=merge',
    "",
    "    Then monitor the rollout again.",
    "",
    "3. IF /var/lib/etcd/revision.json is still not being re-created on this node after the patch, manually restart the static pods:",
    "",
    "    On the current node:",
    "    $ ssh core@<node_ip> 'sudo mv /etc/kubernetes/manifests/etcd-pod.yaml /tmp/ && sleep 30 && sudo mv /tmp/etcd-pod.yaml /etc/kubernetes/manifests/'",
    "",
    "==============================================================================",
  ];
}

// Verbatim formats from openshift/oc release-4.22 pkg/cli/admin/waitforstable (10 s polls, 5 min stable period).
export function formatWaitForStableClusterOutput(): string[] {
  return [
    "clusteroperators/etcd is progressing at 2026-12-07T21:12:40Z",
    "clusteroperators/kube-apiserver became progressing at 2026-12-07T21:13:10Z",
    "clusteroperators/etcd stabilized at 2026-12-07T21:17:20Z after 4m40s",
    "clusteroperators/kube-apiserver stabilized at 2026-12-07T21:19:50Z after 6m40s",
    "All clusteroperators became stable at 2026-12-07T21:19:50Z",
    "All clusteroperators are still stable after 10s",
    "# … one line every 10 s …",
    "All clusteroperators are still stable after 5m10s",
    "All clusteroperators are stable",
  ];
}
