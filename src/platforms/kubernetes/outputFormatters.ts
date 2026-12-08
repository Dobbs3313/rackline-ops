import type { NodeState } from "../../core/contracts";

/**
 * Exact command and output formatters grounded in docs/kubernetes-upgrade-facts.md
 * and docs/kubernetes-capacity-facts.md §11.
 * Quoted strings match the facts file verbatim; areas marked "describe it, don't quote it"
 * (such as apt missing-package output) use clear descriptive text.
 */

export const BACKUP_TIMESTAMP = "2026-12-07-12-00-00";
/** kubeadm creates /etc/kubernetes/tmp/kubeadm-upgraded-manifests<random digits> with os.MkdirTemp. */
export const UPGRADED_MANIFESTS_SUFFIX = "3794626513";
/** One of the cAdvisor flags kubelet 1.37 no longer accepts (CHANGELOG-1.37, PR #139870). */
export const REMOVED_CADVISOR_FLAG = "global-housekeeping-interval";

export function formatAptRepoLine(minorSeries: string): string {
  return `deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/${minorSeries}/deb/ /`;
}

export function formatRepoSwitchCommand(minorSeries: string): string {
  return `echo '${formatAptRepoLine(minorSeries)}' | sudo tee /etc/apt/sources.list.d/kubernetes.list && sudo apt update`;
}

export function formatAptMadisonOutput(minorSeries: string, latestVersion: string): string[] {
  const parts = latestVersion.split(".");
  const major = parts[0] ?? "1";
  const minor = parts[1] ?? "37";
  const patch = Number(parts[2] ?? "3");
  const lines: string[] = [];
  for (let p = patch; p >= Math.max(0, patch - 3); p--) {
    lines.push(
      `   kubeadm | ${major}.${minor}.${p}-1.1 | https://pkgs.k8s.io/core:/stable:/${minorSeries}/deb  Packages`,
    );
  }
  return lines;
}

/**
 * Formats elapsed seconds matching Kubernetes `k8s.io/apimachinery/pkg/util/duration.HumanDuration`
 * (docs/kubernetes-capacity-facts.md §11):
 * - < 2 min: `45s`, `119s`
 * - < 10 min: `3m20s` or `3m`
 * - < 3 h: `47m`
 * - < 8 h: `4h15m` or `4h`
 * - < 48 h: `30h`
 * - < 8 d: `3d4h` or `3d`
 * - >= 8 d: `12d`, `145d`
 */
export function formatHumanDuration(ageSeconds: number): string {
  const s = Math.max(0, Math.floor(ageSeconds));
  if (s < 120) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 10) {
    const remS = s % 60;
    return remS === 0 ? `${m}m` : `${m}m${remS}s`;
  }
  if (m < 180) return `${m}m`;
  const h = Math.floor(s / 3600);
  if (h < 8) {
    const remM = Math.floor((s % 3600) / 60);
    return remM === 0 ? `${h}h` : `${h}h${remM}m`;
  }
  if (h < 48) return `${h}h`;
  if (h < 24 * 8) {
    const d = Math.floor(h / 24);
    const remH = h % 24;
    return remH === 0 ? `${d}d` : `${d}d${remH}h`;
  }
  const d = Math.floor(h / 24);
  if (d < 365 * 2) return `${d}d`;
  const y = Math.floor(d / 365);
  const remD = d % 365;
  if (y < 8) return remD === 0 ? `${y}y` : `${y}y${remD}d`;
  return `${y}y`;
}

export interface FormatGetNodesOptions {
  /** Per-node age in seconds (overrides `defaultAgeSeconds`). */
  ageSecondsByNodeId?: ReadonlyMap<string, number>;
  /** Fallback age in seconds when a node is not in `ageSecondsByNodeId` (default 145d). */
  defaultAgeSeconds?: number;
}

/**
 * Exact `kubectl get nodes` output (`NAME  STATUS  ROLES  AGE  VERSION`, verified in facts §11).
 */
export function formatKubectlGetNodesOutput(
  nodes: readonly NodeState[],
  options: FormatGetNodesOptions = {},
): string[] {
  const defaultAge = options.defaultAgeSeconds ?? 145 * 86400;
  const headers = ["NAME", "STATUS", "ROLES", "AGE", "VERSION"];
  const dataRows = nodes.map((n) => {
    const status =
      n.lifecycle === "failed" || n.lifecycle === "not-ready"
        ? "NotReady"
        : n.schedulable || n.role === "control-plane"
          ? n.lifecycle === "cordoned" || n.lifecycle === "draining"
            ? "Ready,SchedulingDisabled"
            : "Ready"
          : "Ready,SchedulingDisabled";
    const role = n.role === "control-plane" ? "control-plane" : "<none>";
    const ageSec = options.ageSecondsByNodeId?.get(n.id) ?? defaultAge;
    return [n.name, status, role, formatHumanDuration(ageSec), `v${n.version}`];
  });
  const allRows = [headers, ...dataRows];
  const widths = headers.map((_, colIdx) =>
    Math.max(...allRows.map((row) => (row[colIdx] ?? "").length)),
  );
  return allRows.map((row) =>
    row
      .map((cell, colIdx) => (colIdx === row.length - 1 ? cell : cell.padEnd(widths[colIdx]! + 3)))
      .join(""),
  );
}

export function formatCertsCheckExpirationOutput(): string[] {
  return [
    "CERTIFICATE                EXPIRES                  RESIDUAL TIME   CERTIFICATE AUTHORITY   EXTERNALLY MANAGED",
    "admin.conf                 Jul 15, 2027 12:00 UTC   220d            ca                      no",
    "apiserver                  Jul 15, 2027 12:00 UTC   220d            ca                      no",
    "apiserver-etcd-client      Jul 15, 2027 12:00 UTC   220d            etcd-ca                 no",
    "apiserver-kubelet-client   Jul 15, 2027 12:00 UTC   220d            ca                      no",
    "controller-manager.conf    Jul 15, 2027 12:00 UTC   220d            ca                      no",
    "etcd-healthcheck-client    Jul 15, 2027 12:00 UTC   220d            etcd-ca                 no",
    "etcd-peer                  Jul 15, 2027 12:00 UTC   220d            etcd-ca                 no",
    "etcd-server                Jul 15, 2027 12:00 UTC   220d            etcd-ca                 no",
    "front-proxy-client         Jul 15, 2027 12:00 UTC   220d            front-proxy-ca          no",
    "scheduler.conf             Jul 15, 2027 12:00 UTC   220d            ca                      no",
    "super-admin.conf           Jul 15, 2027 12:00 UTC   220d            ca                      no",
    "CERTIFICATE AUTHORITY   EXPIRES                  RESIDUAL TIME   EXTERNALLY MANAGED",
    "ca                      Jul 15, 2036 12:00 UTC   9y              no",
    "etcd-ca                 Jul 15, 2036 12:00 UTC   9y              no",
    "front-proxy-ca          Jul 15, 2036 12:00 UTC   9y              no",
  ];
}

export function formatEtcdBackupCommand(): string {
  return (
    "sudo ETCDCTL_API=3 etcdctl --endpoints=https://127.0.0.1:2379 " +
    "--cacert=/etc/kubernetes/pki/etcd/ca.crt " +
    "--cert=/etc/kubernetes/pki/etcd/server.crt " +
    "--key=/etc/kubernetes/pki/etcd/server.key " +
    "snapshot save snapshot.db"
  );
}

export function formatEtcdVerifyCommand(): string {
  return "etcdutl --write-out=table snapshot status snapshot.db";
}

export function formatEtcdVerifyOutput(): string[] {
  return [
    "+----------+----------+------------+------------+",
    "|   HASH   | REVISION | TOTAL KEYS | TOTAL SIZE |",
    "+----------+----------+------------+------------+",
    "| 9c4e18b2 |   184209 |       1428 |     6.4 MB |",
    "+----------+----------+------------+------------+",
  ];
}

export function formatMinorSkipError(targetVersion: string): string {
  const v = targetVersion.startsWith("v") ? targetVersion : `v${targetVersion}`;
  return `Specified version to upgrade to "${v}" is too high; kubeadm can upgrade only 1 minor version at a time`;
}

export function formatUpgradePlanOutput(params: {
  fromVersion: string;
  toVersion: string;
  etcdFrom: string;
  etcdTo: string;
  corednsFrom: string;
  corednsTo: string;
  nodes: readonly NodeState[];
}): string[] {
  const fromMinor = params.fromVersion.split(".").slice(0, 2).join(".");
  const cpNodes = params.nodes.filter((n) => n.role === "control-plane");

  const lines: string[] = [
    "[preflight] Running pre-flight checks.",
    "[upgrade] Running cluster health checks",
    "[upgrade] Fetching available versions to upgrade to",
    `[upgrade/versions] Cluster version: v${params.fromVersion}`,
    `[upgrade/versions] kubeadm version: v${params.toVersion}`,
    `[upgrade/versions] Target version: v${params.toVersion}`,
    `[upgrade/versions] Latest version in the v${fromMinor} series: v${params.fromVersion}`,
    "",
    "Components that must be upgraded manually after you have upgraded the control plane with 'kubeadm upgrade apply':",
    "COMPONENT   NODE      CURRENT   TARGET",
    ...params.nodes.map(
      (n) => `kubelet     ${n.name.padEnd(9)} v${n.version.padEnd(8)}  v${params.toVersion}`,
    ),
    "",
    "Upgrade to the latest stable version:",
    "",
    "COMPONENT                 NODE      CURRENT   TARGET",
    ...cpNodes.map(
      (n) => `kube-apiserver            ${n.name.padEnd(9)} v${params.fromVersion.padEnd(8)}  v${params.toVersion}`,
    ),
    ...cpNodes.map(
      (n) => `kube-controller-manager   ${n.name.padEnd(9)} v${params.fromVersion.padEnd(8)}  v${params.toVersion}`,
    ),
    ...cpNodes.map(
      (n) => `kube-scheduler            ${n.name.padEnd(9)} v${params.fromVersion.padEnd(8)}  v${params.toVersion}`,
    ),
    `kube-proxy                          v${params.fromVersion.padEnd(8)}  v${params.toVersion}`,
    `CoreDNS                             ${params.corednsFrom.padEnd(9)} ${params.corednsTo}`,
    ...cpNodes.map(
      (n) => `etcd                      ${n.name.padEnd(9)} ${params.etcdFrom.padEnd(9)} ${params.etcdTo}`,
    ),
    "",
    "You can now apply the upgrade by executing the following command:",
    "",
    `\tkubeadm upgrade apply v${params.toVersion}`,
    "",
    "API GROUP                 CURRENT VERSION   PREFERRED VERSION   MANUAL UPGRADE REQUIRED",
    "kubeproxy.config.k8s.io   v1alpha1          v1alpha1            no",
    "kubelet.config.k8s.io     v1beta1           v1beta1             no",
  ];
  return lines;
}

export function formatAddonsSkippedLine(remainingCps: readonly string[]): string {
  return `[upgrade/addon] Skipping upgrade of addons because control plane instances [${remainingCps.join(" ")}] have not been upgraded`;
}

export function formatUpgradeApplySuccessLines(targetVersion: string): string[] {
  return [
    `[upgrade] SUCCESS! A control plane node of your cluster was upgraded to "v${targetVersion}".`,
    "[upgrade] Now please proceed with upgrading the rest of the nodes by following the right order.",
  ];
}

export function formatUpgradeNodeWorkerLines(): string[] {
  return [
    "[upgrade/preflight] Skipping prepull. Not a control plane node.",
    "[upgrade/control-plane] Skipping phase. Not a control plane node.",
    "[upgrade/kubelet-config] The kubelet configuration for this node was successfully upgraded!",
  ];
}

export function formatUpgradeNodeCpSuccessLine(): string {
  return "[upgrade/control-plane] The control plane instance for this node was successfully upgraded!";
}

export function formatDrainDaemonSetError(podRefs: readonly string[]): string {
  return `cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): ${podRefs.join(", ")}`;
}

export function formatDrainEmptyDirError(podRefs: readonly string[]): string {
  return `cannot delete Pods with local storage (use --delete-emptydir-data to override): ${podRefs.join(", ")}`;
}

export function formatDrainPdbRetryLine(podName: string, namespace: string): string {
  return `error when evicting pods/"${podName}" -n "${namespace}" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`;
}

export function formatControlPlaneRollbackError(detail: string): string {
  return `couldn't upgrade control plane. kubeadm has tried to recover everything into the earlier state. Errors faced: ${detail}`;
}
