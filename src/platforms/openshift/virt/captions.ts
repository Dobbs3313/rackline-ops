import type { Caption } from "../../../core/contracts";

export const VIRT_CAPTIONS = {
  prechecksStart(fromVersion: string, toVersion: string, cnvFrom: string, cnvTo: string): Caption {
    return {
      title: `Pre-checks: OpenShift ${fromVersion} → ${toVersion}, then CNV ${cnvFrom} → ${cnvTo}`,
      body:
        `Before upgrading, check HyperConverged health using the versioned 4.22 resource ` +
        `hyperconvergeds.v1beta1.hco.kubevirt.io, confirm OpenShift Virtualization is current on ${cnvFrom}, ` +
        `check oc get vmis -o wide for LIVE-MIGRATABLE=False, check VMCannotBeEvicted alerts, and verify spare memory.`,
      term: {
        word: "hyperconvergeds.v1beta1.hco.kubevirt.io",
        meaning:
          "On OpenShift 4.22 (CNV-78892), unversioned 'oc get hco' or 'oc edit hyperconverged' defaults to an unready v1 API — always use the versioned v1beta1 resource.",
      },
    };
  },

  prechecksPassed(toVersion: string): Caption {
    return {
      title: `Pre-checks passed — starting OpenShift update to ${toVersion}`,
      body:
        `All five HCO conditions are healthy, spare memory covers parallel drains, and VMs are ready. ` +
        `OpenShift must update to ${toVersion} first; OpenShift Virtualization 4.22.9 is only offered afterward.`,
    };
  },

  workerDrainLiveMigration(nodeName: string, vmCount: number, podCount: number): Caption {
    return {
      title: `Draining ${nodeName}: ${podCount} pod(s) evict, ${vmCount} VM(s) live-migrate`,
      body:
        `Container pods evict and restart on other workers, while virt-launcher pods are intercepted with HTTP 429 ` +
        `so KubeVirt creates kubevirt-evacuation-* migrations (at most 2 outbound per node, 5 cluster-wide). ` +
        `VMs keep serving while their memory copies over.`,
      term: {
        word: "virt-launcher-eviction-interceptor",
        meaning:
          "KubeVirt admission webhook that refuses virt-launcher eviction with HTTP 429 and triggers live migration instead; drain retries every 5 s until the VM finishes moving.",
      },
    };
  },

  cnvUpgradeStart(cnvFrom: string, cnvTo: string): Caption {
    return {
      title: `Updating OpenShift Virtualization ${cnvFrom} → ${cnvTo}`,
      body:
        `Now that OpenShift is on 4.22.24, OLM offers OpenShift Virtualization ${cnvTo} on the stable channel (Automatic approval). ` +
        `Most automatic updates complete within 15 minutes without interrupting VM network connections.`,
      term: {
        word: "Update order",
        meaning:
          "Each minor version of OpenShift Virtualization is supported only with the matching OpenShift minor version — always update OpenShift first, then OpenShift Virtualization.",
      },
    };
  },

  workloadUpdateWaveStart(outdatedCount: number, nonMigratableCount: number): Caption {
    const suffix =
      nonMigratableCount > 0
        ? ` ${nonMigratableCount} non-migratable VM(s) will not be disrupted and will stay outdated.`
        : ` Each migratable VM now migrates a second time (2 total in 24 h, well below the 12-migration alert threshold).`;
    return {
      title: `Workload update wave: ${outdatedCount} VM(s) on outdated virt-launcher`,
      body:
        `OpenShift Virtualization 4.22.9 succeeded! Automated workload updates (workloadUpdateMethods: [LiveMigrate]) ` +
        `create kubevirt-workload-update-* migrations (up to parallelMigrationsPerCluster minus active, checking every 30 s) ` +
        `to refresh libvirt, qemu, and virt-launcher.${suffix}`,
      term: {
        word: "kubevirt.io/outdatedLauncherImage",
        meaning:
          "Label placed on VMIs still running in an old virt-launcher pod after an OpenShift Virtualization update.",
      },
    };
  },

  verifyComplete(toVersion: string, cnvTo: string, outdatedRemaining: number): Caption {
    const outdatedNote =
      outdatedRemaining > 0
        ? `${outdatedRemaining} non-migratable VM(s) remain on the old virt-launcher and need a planned stop/start window.`
        : "Zero outdated VMIs remain (oc get vmi -l kubevirt.io/outdatedLauncherImage --all-namespaces is empty).";
    return {
      title: `Verification complete — OpenShift ${toVersion} + CNV ${cnvTo}`,
      body:
        `ClusterVersion is ${toVersion}, openshift-cnv CSV is Succeeded at ${cnvTo}, and all running VMs are healthy. ` +
        outdatedNote,
    };
  },

  vmCannotBeEvictedPrecheck(vmName: string, nodeName: string): Caption {
    return {
      title: `Pre-check alert: VMCannotBeEvicted firing for ${vmName} on ${nodeName}`,
      body:
        `${vmName} uses a ReadWriteOnce (RWO) disk (DisksNotLiveMigratable) while its evictionStrategy is LiveMigrate. ` +
        `VMCannotBeEvicted fires BEFORE any drain starts — ignoring it will block ${nodeName} for 1 hour until MCCDrainError.`,
      term: {
        word: "VMCannotBeEvicted",
        meaning:
          "Warning alert firing after 1 minute whenever a running VM has evictionStrategy: LiveMigrate but LiveMigratable=False — long before an upgrade drain begins.",
      },
    };
  },

  vmDrainBlockedRwo(vmName: string, nodeName: string): Caption {
    return {
      title: `Drain blocked on ${nodeName}: ${vmName} is not live-migratable`,
      body:
        `Every 5 s retry is refused: "VMI ${vmName} is configured with an eviction strategy but is not live-migratable". ` +
        `No migration is created. MCO backs off (1 min, then 5 min after 10 min) until 1 hour (MCCDrainError).`,
    };
  },

  vmDrainTimedOut1h(vmName: string, nodeName: string): Caption {
    return {
      title: `1 hour elapsed: MCCDrainError on ${nodeName} (blocked by ${vmName})`,
      body:
        `MCO logged "drain exceeded timeout: 1h0m0s. Will continue to retry.", marked ${nodeName} and the worker pool Degraded, ` +
        `and fired MCCDrainError. Decide how to unblock ${vmName}.`,
    };
  },

  gpuVmEvictedNone(vmName: string, fromNode: string, toNode: string | undefined): Caption {
    const dest = toNode
      ? `With runStrategy: Always, a new VMI boots on GPU worker ${toNode} (~60 s Linux boot; downtime counted against SLO).`
      : `No other GPU worker currently has room — ${vmName} stays Pending until ${fromNode} returns.`;
    return {
      title: `${vmName} powered off by evictionStrategy: None on ${fromNode}`,
      body:
        `Because ${vmName} uses PCI GPU passthrough (HostDeviceNotLiveMigratable) and evictionStrategy: None, ` +
        `the drain evicts its pod instead of stalling. ${dest}`,
      term: {
        word: "evictionStrategy: None",
        meaning:
          "Powers down a non-migratable VM during node drains instead of blocking the upgrade; paired with runStrategy: Always so it starts on another compatible node.",
      },
    };
  },

  unschedulableMigrationFailed(vmName: string, targetPodName: string): Caption {
    return {
      title: `Migration failed after 5 min Unschedulable: ${vmName}`,
      body:
        `With two workers draining concurrently (maxUnavailable: 2) on packed servers, no target worker has enough free RAM ` +
        `for ${vmName}. Target pod ${targetPodName} timed out after 5 minutes ("unschedulable pod ... timeout period exceeded") ` +
        `and virt-controller will keep retrying indefinitely.`,
      term: {
        word: "Spare memory formula",
        meaning:
          "Required spare RAM ≈ (max nodes draining in parallel) × (highest total VM memory allocated on any single node). Raising maxUnavailable doubles the spare RAM required.",
      },
    };
  },

  busyVmAbortedCompletion(vmName: string, timeoutSeconds: number): Caption {
    return {
      title: `${vmName} migration aborted after ${timeoutSeconds} s (non-converging)`,
      body:
        `${vmName} (64 GiB) dirties memory pages faster than pre-copy can converge. After completionTimeoutPerGiB (150) × 69 GB ` +
        `= ${timeoutSeconds} s, virt-launcher aborted with "Live migration is not completed after ${timeoutSeconds} seconds and has been aborted" ` +
        `and retries — stalling the drain.`,
      term: {
        word: "MigrationPolicy (allowPostCopy)",
        meaning:
          "migrations.kubevirt.io/v1alpha1 policy matching VM/project labels. Setting allowPostCopy: true switches the VM to the target after pre-copy timeout, but docs warn it should not be used for critical data or unstable networks.",
      },
    };
  },

  outdatedAlertFired(outdatedNames: readonly string[]): Caption {
    return {
      title: `24 hours later: OutdatedVirtualMachineInstanceWorkloads firing`,
      body:
        `${outdatedNames.join(" and ")} could not live-migrate during the workload update wave, so they remain labeled ` +
        `kubevirt.io/outdatedLauncherImage and will not receive virt-launcher security fixes until restarted in a maintenance window.`,
      term: {
        word: "OutdatedVirtualMachineInstanceWorkloads",
        meaning:
          "Warning alert firing 24 hours after a KubeVirt control-plane update if any VMI is still running in an outdated virt-launcher pod.",
      },
    };
  },

  manualMaintenanceIntro(): Caption {
    return {
      title: "Hands-on maintenance: preparing worker-2 for a firmware update",
      body:
        `worker-2 needs a bare-metal firmware fix outside an upgrade. Practice live-migrating VMs ahead of time ` +
        `(virtctl migrate), handling a non-migratable RWO VM, cancelling a migration (virtctl migrate-cancel), ` +
        `cordoning, draining with --ignore-daemonsets --delete-emptydir-data, rebooting via iLO, and uncordoning.`,
    };
  },

  trapsIntro(): Caption {
    return {
      title: "OpenShift Virtualization 4.22: wrong order & config traps",
      body:
        `Walk through five real-world 4.22 pitfalls: updating OpenShift Virtualization before OpenShift, ` +
        `using unversioned 'oc edit hyperconverged' (v1 API bug CNV-78892), forgetting a paused worker pool, ` +
        `setting global evictionStrategy: None, and naming a VM longer than 47 characters (CNV-61066).`,
    };
  },
} as const;
