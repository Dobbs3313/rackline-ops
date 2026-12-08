import type { LessonDefinition } from "../../core/contracts";
import { OPENSHIFT_DR_CLUSTER } from "./cluster";

export const OPENSHIFT_DR_LESSON: LessonDefinition = {
  id: "openshift-dr",
  title: "OpenShift 4.22 Disaster Recovery (etcd)",
  platformId: "openshift-dr",
  summary:
    "Back up etcd, replace a failed bare-metal control-plane node over Redfish BMC, recover from " +
    "quorum loss with quorum-restore.sh, and restore to an earlier state with cluster-restore.sh (4.22 procedures).",
  available: true,
  catalog: {
    platform: "OpenShift",
    activity: "disaster-recovery",
    level: "Advanced",
    minutes: 2,
    objectives: [
      "Take a valid etcd backup with cluster-backup.sh on one control-plane node, store both files off-cluster, and respect the same-z-stream and 24-hour rules",
      "Read 3-member etcd quorum state, etcd alerts, and EtcdMembersAvailable to choose the right recovery path",
      "Replace a single failed bare-metal control-plane node using member removal, quorum guard toggle, and BareMetalHost re-provisioning over Redfish",
      "Choose between quorum restoration (quorum-restore.sh, no backup) and cluster restore (cluster-restore.sh, last resort, PersistentVolumes not included)",
      "Verify recovery completion with oc adm wait-for-stable-cluster and avoid destructive backup and procedure traps",
    ],
    skills: [
      "etcd",
      "Quorum",
      "cluster-backup.sh",
      "quorum-restore.sh",
      "cluster-restore.sh",
      "BareMetalHost",
    ],
  },
  scenarios: [
    {
      id: "routine-backup",
      hotkey: "1",
      title: "Routine etcd backup",
      summary:
        "Run cluster-backup.sh on cp-0, handle kube-apiserver Progressing abort, wait for rollout, and store both files off-cluster.",
    },
    {
      id: "one-cp-dies",
      hotkey: "2",
      title: "One control-plane server dies",
      summary:
        "cp-1 faults (2 of 3 quorum intact). Back up, remove member, toggle quorum guard, re-provision BareMetalHost over iLO 6 Redfish, and verify.",
    },
    {
      id: "two-cp-die",
      hotkey: "3",
      title: "Two control-plane servers die (quorum restore)",
      summary:
        "cp-1 and cp-2 fail while cp-0 survives with local data. Run quorum-restore.sh (no backup needed), recreate cp-1 and cp-2, and wait for stability.",
    },
    {
      id: "critical-deletion-restore",
      hotkey: "4",
      title: "Critical deletion (restore to earlier state)",
      summary:
        "A critical namespace is deleted. Run disable-etcd.sh on two nodes, cluster-restore.sh on cp-0, watch post-backup workloads rewind, and note PV data.",
    },
    {
      id: "wrong-backup-traps",
      hotkey: "5",
      title: "Wrong-backup traps",
      summary:
        "Challenge traps: mismatched z-stream (4.22.20), first-24h expired-certificate backup, --force possibly-dirty files, and backing up all three nodes.",
    },
    {
      id: "wrong-procedure-traps",
      hotkey: "6",
      title: "Wrong-procedure traps",
      summary:
        "Challenge traps: cluster-restore.sh while quorum is intact, powering on another control-plane node early, forgetting quorum guard, and Tech Preview backups.",
    },
  ],
  cluster: OPENSHIFT_DR_CLUSTER,
};

export {
  OPENSHIFT_DR_CLUSTER,
  OPENSHIFT_DR_TIMING_SETTINGS,
  OPENSHIFT_DR_VERSIONS,
  ORDERS_DB_WORKLOAD,
  POST_BACKUP_WORKLOADS,
  SCENARIO4_DELETED_WORKLOAD_IDS,
} from "./cluster";
export type { PostBackupWorkloadSpec } from "./cluster";
