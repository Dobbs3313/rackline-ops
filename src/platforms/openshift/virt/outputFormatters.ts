import type { MigrationState, WorkloadState } from "../../../core/contracts";
import { WORKLOAD_NAMESPACES } from "../../../lessons/openshift-virt/cluster";

/**
 * Verbatim OpenShift Virtualization 4.22 CLI commands, outputs, condition messages,
 * drain messages, and alert strings grounded strictly in docs/openshift-virt-facts.md
 * and docs/openshift-upgrade-facts.md.
 *
 * Where the facts files do not quote exact stdout (e.g. virtctl stop, virtctl restart,
 * oc adm uncordon, oc get csv), we emit `#` comment lines instead of inventing output.
 */

export const VIRT_SHELL_PROMPT = "[admin@workstation ~]$";

export const HCO_RESOURCE_TYPE = "hyperconvergeds.v1beta1.hco.kubevirt.io";

export const HCO_CONDITIONS_CMD =
  `oc get ${HCO_RESOURCE_TYPE} kubevirt-hyperconverged -n openshift-cnv -o=jsonpath='{range .status.conditions[*]}{.type}{"\\t"}{.status}{"\\t"}{.message}{"\\n"}{end}'`;

export const HCO_EDIT_CMD =
  `oc edit ${HCO_RESOURCE_TYPE} kubevirt-hyperconverged -n openshift-cnv`;

export const OUTDATED_VMI_LIST_CMD =
  "oc get vmi -l kubevirt.io/outdatedLauncherImage --all-namespaces";

export const OUTDATED_VMI_COUNT_CMD =
  "oc get kv kubevirt-kubevirt-hyperconverged -o json -n openshift-cnv | jq .status.outdatedVirtualMachineInstanceWorkloads";

export const NOT_MIGRATABLE_MESSAGES = {
  InterfaceNotLiveMigratable:
    "cannot migrate VMI which does not use masquerade or a migratable plugin to connect to the pod network",
  HostDeviceNotLiveMigratable: "VMI uses a PCI host devices",
  SEVNotLiveMigratable: "VMI uses SEV",
  TDXNotLiveMigratable: "VMI uses TDX",
  PersistentReservationNotLiveMigratable: "VMI uses SCSI persistent reservation",
  HypervPassthroughNotLiveMigratable: "VMI uses hyperv passthrough",
  disksRwo: (pvcName: string) =>
    `cannot migrate VMI: PVC ${pvcName} is not shared, live migration requires that all PVCs must be shared (using ReadWriteMany access mode)`,
  disksHostDisk: "cannot migrate VMI with non-shared HostDisk",
  cpuMode: (nodeName: string) =>
    `the node "${nodeName}" does not allow migration with host-model`,
} as const;

export function namespaceForWorkload(workloadId: string): string {
  return WORKLOAD_NAMESPACES[workloadId] ?? "default";
}

export function virtLauncherPodName(vmName: string, suffix: string): string {
  return `virt-launcher-${vmName}-${suffix}`;
}

export function formatHcoHealthyConditionsOutput(): string[] {
  return [
    "ReconcileComplete  True  Reconcile completed successfully",
    "Available          True  Reconcile completed successfully",
    "Progressing        False Reconcile completed successfully",
    "Degraded           False Reconcile completed successfully",
    "Upgradeable        True  Reconcile completed successfully",
  ];
}

export function formatDrainCordonedLine(nodeName: string): string {
  return `node/${nodeName} cordoned`;
}

export function formatDrainDrainedLine(nodeName: string): string {
  return `node/${nodeName} drained`;
}

export function formatDrainEvictingPodLine(namespace: string, podName: string): string {
  return `evicting pod ${namespace}/${podName}`;
}

export function formatDrainPodEvictedLine(podName: string): string {
  return `pod/${podName} evicted`;
}

export function formatDrainPdbBlockedLine(podName: string, namespace: string): string {
  return `error when evicting pods/"${podName}" -n "${namespace}" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`;
}

export function formatDrainVmEvacuationTriggeredLine(
  launcherPodName: string,
  namespace: string,
  vmName: string,
): string {
  return (
    `error when evicting pods/"${launcherPodName}" -n "${namespace}" (will retry after 5s): ` +
    `admission webhook "virt-launcher-eviction-interceptor.kubevirt.io" denied the request: ` +
    `Eviction triggered evacuation of VMI "${namespace}/${vmName}"`
  );
}

export function formatDrainVmEvacuationInProgressLine(
  launcherPodName: string,
  namespace: string,
  vmName: string,
): string {
  return (
    `error when evicting pods/"${launcherPodName}" -n "${namespace}" (will retry after 5s): ` +
    `admission webhook "virt-launcher-eviction-interceptor.kubevirt.io" denied the request: ` +
    `Evacuation in progress: Eviction triggered evacuation of VMI "${namespace}/${vmName}"`
  );
}

export function formatDrainVmNotMigratableLine(
  launcherPodName: string,
  namespace: string,
  vmName: string,
): string {
  return (
    `error when evicting pods/"${launcherPodName}" -n "${namespace}" (will retry after 5s): ` +
    `admission webhook "virt-launcher-eviction-interceptor.kubevirt.io" denied the request: ` +
    `VMI ${vmName} is configured with an eviction strategy but is not live-migratable`
  );
}

export function formatMcoDrainFailedRetryLine(waitMinutes: 1 | 5): string {
  return waitMinutes === 1
    ? "Drain failed. Waiting 1 minute then retrying."
    : "Drain failed. Waiting 5 minutes then retrying.";
}

export function formatMcoDrain1hTimeoutLine(): string {
  return "drain exceeded timeout: 1h0m0s. Will continue to retry.";
}

export function formatMcoNodeDegraded1hMessage(nodeName: string): string {
  return `failed to drain node: ${nodeName} after 1 hour`;
}

export function formatVirtctlMigrateScheduled(vmName: string): string {
  return `VM ${vmName} was scheduled to migrate`;
}

export function formatVirtctlMigrateCancelScheduled(vmName: string): string {
  return `VM ${vmName} was scheduled to migrate-cancel`;
}

export function formatVirtctlMigrateCancelNotFound(vmName: string): string {
  return `Found no migration to cancel for ${vmName}`;
}

export function formatVirtctlCannotMigrate(reason: string, message: string): string {
  return `Cannot migrate VMI, Reason: ${reason}, Message: ${message}`;
}

export function formatVirtctlInFlightMigration(vmimName: string, vmName: string): string {
  return `in-flight migration detected. Active migration job (${vmimName}) is currently already in progress for VMI ${vmName}.`;
}

export function formatMigrationProgressAborted(seconds: number): string {
  return `Live migration stuck for ${seconds} seconds and has been aborted`;
}

export function formatMigrationCompletionAborted(seconds: number): string {
  return `Live migration is not completed after ${seconds} seconds and has been aborted`;
}

export function formatUnschedulableTimeout(namespace: string, targetPodName: string): string {
  return `unschedulable pod ${namespace}/${targetPodName} timeout period exceeded`;
}

export function formatVmCannotBeEvictedDescription(
  vmName: string,
  namespace: string,
  nodeName: string,
): string {
  return `Eviction policy for VirtualMachine ${vmName} in namespace ${namespace} (on node ${nodeName}) is set to Live Migration but the VM is not migratable`;
}

export function formatOutdatedWorkloadsSummary(): string {
  return "Some running VMIs are still active in outdated pods after KubeVirt control plane update has completed.";
}

export function formatExcessiveMigrationsDescription(vmiName: string, namespace: string): string {
  return `VirtualMachineInstance ${vmiName} in namespace ${namespace} has been migrated more than 12 times during the last 24 hours`;
}

/**
 * `oc get vmim -A` — exact CRD printer columns (NAMESPACE + NAME PHASE VMI, no AGE column).
 */
export function formatOcGetVmimAllNamespaces(migrations: readonly MigrationState[]): string[] {
  if (migrations.length === 0) {
    return ["# No VirtualMachineInstanceMigration objects currently active"];
  }
  const header = "NAMESPACE   NAME                              PHASE             VMI";
  const rows = migrations.slice(-10).map((m) => {
    const ns = namespaceForWorkload(m.workloadId).padEnd(11);
    const name = m.name.padEnd(33);
    const phase = m.phase.padEnd(17);
    return `${ns} ${name} ${phase} ${m.workloadId}`;
  });
  return [header, ...rows];
}

/**
 * `oc get vmis -A -o wide` — exact printer columns from docs/openshift-virt-facts.md §1
 * (NAMESPACE prepended for -A; PAUSED left blank when unpaused).
 */
export function formatOcGetVmisWide(
  vmWorkloads: readonly WorkloadState[],
  nodeByWorkloadId: ReadonlyMap<string, string>,
): string[] {
  const header =
    "NAMESPACE   NAME                AGE   PHASE     IP        NODENAME   READY   LIVE-MIGRATABLE   PAUSED";
  const rows = vmWorkloads
    .filter((w) => w.vm && w.vm.status !== "Stopped" && nodeByWorkloadId.has(w.id))
    .map((w) => {
      const vm = w.vm!;
      const ns = namespaceForWorkload(w.id).padEnd(11);
      const nodeName = nodeByWorkloadId.get(w.id)!;
      const ready = w.availableReplicas > 0 ? "True" : "False";
      const migratable = vm.liveMigratable ? "True" : "False";
      return (
        `${ns} ${w.name.padEnd(19)} 14d   Running   <vmi-ip>  ${nodeName.padEnd(10)} ` +
        `${ready.padEnd(7)} ${migratable.padEnd(17)}`
      );
    });
  return [header, ...rows];
}

export function formatSpareMemoryFormulaNote(params: {
  maxUnavailable: number;
  highestNodeVmMemoryGiB: number;
  availableSpareMemoryGiB: number;
}): string {
  const required = params.maxUnavailable * params.highestNodeVmMemoryGiB;
  const ok = params.availableSpareMemoryGiB >= required;
  return (
    `# Spare memory check: ${params.maxUnavailable} (max parallel draining nodes) × ` +
    `${params.highestNodeVmMemoryGiB} GiB (highest node VM memory) = ${required} GiB needed; ` +
    `${params.availableSpareMemoryGiB} GiB free across remaining workers (${ok ? "OK" : "INSUFFICIENT"})`
  );
}
