import type { LessonDefinition } from "../../core/contracts";
import { OPENSHIFT_VIRT_CLUSTER } from "./cluster";

export const OPENSHIFT_VIRT_LESSON: LessonDefinition = {
  id: "openshift-virt",
  title: "OpenShift Virtualization: VMs & Pods Upgrade",
  platformId: "openshift-virt",
  summary:
    "Upgrade a bare-metal OpenShift 4.21 → 4.22.24 cluster running containers and 14 VMs side by side: " +
    "live migration on drains, eviction strategies, spare memory math, non-converging VMs, OpenShift Virtualization 4.22.9 workload updates, and hands-on node maintenance.",
  available: true,
  catalog: {
    platform: "OpenShift",
    activity: "virtualization",
    level: "Intermediate",
    minutes: 4,
    objectives: [
      "See how VMs run inside virt-launcher pods and live-migrate on node drains while container pods evict and restart",
      "Check live-migration requirements (RWX storage, spare memory, compatible CPUs, migratable network) and spot non-migratable VMs before starting",
      "Compare VM eviction strategies (LiveMigrate, LiveMigrateIfPossible, None) and identify which configurations block drains",
      "Account for VM drain limits (2 per node, 5 per cluster), spare-memory math, and why raising maxUnavailable stalls migrations",
      "Follow the update order (OpenShift first, then OpenShift Virtualization) and the second workload-update migration wave for virt-launcher",
      "Operate VMs during maintenance with virtctl migrate, migrate-cancel, oc get vmim, oc adm drain, and the 4.22 versioned HyperConverged resource",
    ],
    skills: [
      "Live migration",
      "virt-launcher",
      "Eviction strategies",
      "RWX vs RWO storage",
      "MigrationPolicy",
      "virtctl",
    ],
  },
  scenarios: [
    {
      id: "happy-path",
      hotkey: "1",
      title: "Happy path: VMs & pods",
      summary:
        "All 14 VMs live-migrate during worker drains (2/node, 5/cluster), then OpenShift Virtualization updates 4.21.z → 4.22.9 and triggers a second workload-update migration wave.",
    },
    {
      id: "blocked-drain-rwo",
      hotkey: "2",
      title: "RWO VM blocks drain",
      summary:
        "legacy-erp-db has a ReadWriteOnce disk with evictionStrategy: LiveMigrate. VMCannotBeEvicted fires at pre-check; ignoring it stalls worker-0 until MCCDrainError at 1 hour.",
    },
    {
      id: "shutdown-eviction-strategy",
      hotkey: "3",
      title: "Shut down instead of migrated",
      summary:
        "ml-gpu-01 (GPU passthrough, HostDeviceNotLiveMigratable) uses evictionStrategy: None + runStrategy: Always to power down and boot on GPU peer worker-5 with planned downtime.",
    },
    {
      id: "no-room-to-land",
      hotkey: "4",
      title: "No room to land (RAM)",
      summary:
        "Packed workers with maxUnavailable: 2 fail the spare-memory formula: big VMs stall in Scheduling, fail after 5 min Unschedulable, and retry until headroom is restored.",
    },
    {
      id: "busy-vm-non-converging",
      hotkey: "5",
      title: "Busy VM won't converge",
      summary:
        "sql-01 (64 GiB) dirties memory faster than copy completes; after 69 × 150 = 10350 s it aborts and retries. Resolve with a MigrationPolicy (allowPostCopy) or maintenance window.",
    },
    {
      id: "outdated-launcher",
      hotkey: "6",
      title: "Outdated virt-launcher",
      summary:
        "After CNV 4.22.9 updates, migratable VMs refresh automatically while non-migratable VMs stay outdated and fire OutdatedVirtualMachineInstanceWorkloads after 24 hours.",
    },
    {
      id: "manual-node-maintenance",
      hotkey: "7",
      title: "Hands-on node maintenance",
      summary:
        "Practice virtctl migrate, migrate-cancel, oc adm cordon, oc adm drain --ignore-daemonsets --delete-emptydir-data, firmware reboot, and uncordon on worker-2.",
    },
    {
      id: "wrong-order-and-traps",
      hotkey: "8",
      title: "Wrong order & config traps",
      summary:
        "Navigate 4.22 traps: updating CNV before OpenShift, non-versioned oc edit hyperconverged (v1 API), forgotten paused pools, global evictionStrategy: None, and >47-char VM names.",
    },
  ],
  cluster: OPENSHIFT_VIRT_CLUSTER,
};

export { OPENSHIFT_VIRT_CLUSTER, OPENSHIFT_VIRT_CONFIG, WORKLOAD_NAMESPACES } from "./cluster";
