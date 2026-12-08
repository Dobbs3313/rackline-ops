import type { Caption } from "../../core/contracts";

/**
 * Plain-language narration captions and glossary callouts for Lesson 4:
 * OpenShift 4.22 Disaster Recovery (etcd backup & restore).
 * Every statement is strictly grounded in docs/openshift-dr-facts.md.
 */

export const DR_CAPTIONS = {
  // Scenario 1: Routine backup
  s1Start: (): Caption => ({
    title: "Routine etcd backup on OpenShift 4.22",
    body:
      "Before taking an etcd backup, verify cluster-admin access and check for a cluster-wide proxy " +
      "(oc get proxy cluster -o yaml). Back up regularly, before every update, and in non-peak hours " +
      "because an etcd snapshot has a high I/O cost.",
    term: {
      word: "etcd",
      meaning:
        "The distributed key-value database storing all OpenShift cluster state and API objects (but never PersistentVolume contents).",
    },
  }),

  s1DebugEnter: (): Caption => ({
    title: "Open a debug shell on a single control-plane host",
    body:
      "Start a privileged debug pod on ONE control-plane host (cp-0) with oc debug --as-root node/cp-0, " +
      "then run chroot /host. Never take a backup from every control-plane host — one healthy host is all you need.",
  }),

  s1ProgressingAbort: (): Caption => ({
    title: "cluster-backup.sh aborts while an operator is Progressing",
    body:
      "kube-apiserver is currently Progressing, so cluster-backup.sh refuses and prints 'Aborting!'. " +
      "A reliable backup requires that kube-apiserver, kube-controller-manager, kube-scheduler, and etcd " +
      "are not rolling out. Wait for the rollout to finish instead of bypassing with --force.",
    term: {
      word: "--force (__POSSIBLY_DIRTY__)",
      meaning:
        "Bypasses the Progressing guard in cluster-backup.sh and tags output files with __POSSIBLY_DIRTY__ because state may be inconsistent.",
    },
  }),

  s1WaitRollout: (): Caption => ({
    title: "Waiting for kube-apiserver rollout to finish",
    body:
      "Allowing kube-apiserver to return to Progressing=False guarantees a consistent snapshot and matching " +
      "static pod resources without dirty-backup risk.",
  }),

  s1BackupSuccess: (): Caption => ({
    title: "Snapshot and static pod resources saved",
    body:
      "cluster-backup.sh verified the snapshot and saved two files on cp-0: snapshot_<ts>.db and " +
      "static_kuberesources_<ts>.tar.gz. Both files from the same backup are required to restore; " +
      "static_kuberesources holds encryption keys when etcd encryption is enabled.",
    term: {
      word: "Two backup files",
      meaning:
        "snapshot_<ts>.db contains etcd data; static_kuberesources_<ts>.tar.gz contains static pod manifests and encryption keys (store separately if etcd encryption is enabled).",
    },
  }),

  s1OffClusterCopy: (): Caption => ({
    title: "Copy backup files off-cluster",
    body:
      "Move the backup to a secure location outside the OpenShift environment. Remember: never back up " +
      "within the first 24 hours after install (expired certificates), and a restore requires a backup " +
      "from the exact same z-stream (4.22.24).",
  }),

  s1Complete: (): Caption => ({
    title: "Clean 4.22.24 backup stored off-cluster",
    body:
      "Your verified etcd snapshot and static pod resources are safely off-cluster. Take a fresh backup " +
      "before every cluster update and keep it matched to the cluster's z-stream.",
  }),

  // Scenario 2: One control-plane server dies
  s2Start: (): Caption => ({
    title: "Healthy 3-member etcd cluster on bare metal",
    body:
      "All three control-plane servers (cp-0, cp-1, cp-2) run stacked etcd with 3 of 3 quorum. " +
      "A 3-member cluster can tolerate losing one member while keeping the API online.",
    term: {
      word: "Quorum",
      meaning:
        "A strict majority of etcd members (2 of 3). With 2 healthy members the cluster still accepts reads and writes, but has zero failure tolerance.",
    },
  }),

  s2NodeFaulted: (): Caption => ({
    title: "cp-1 faults — 2 of 3 members available (no failure tolerance)",
    body:
      "cp-1's server suffered a hardware fault. EtcdMembersAvailable reports '2 of 3 members are available, " +
      "cp-1 is unhealthy'. KubeNodeNotReady/KubeNodeUnreachable (15m) and etcdMembersDown (20m) fire. " +
      "If a node will return soon the operator resyncs automatically; here cp-1 must be replaced.",
  }),

  s2BackupFirst: (): Caption => ({
    title: "Take an etcd backup before modifying members",
    body:
      "Take a fresh backup from a healthy control-plane host (cp-0) and copy it off-cluster before touching " +
      "the member list. Do not power on other control-plane nodes until the unhealthy etcd member replacement is complete.",
  }),

  s2RemoveMember: (): Caption => ({
    title: "Remove the unhealthy etcd member",
    body:
      "Rsh into the healthy etcd pod on cp-0, list members with etcdctl member list -w table, and remove " +
      "cp-1's member ID. Note: etcdctl endpoint health keeps showing the removed member until the replacement joins.",
  }),

  s2QuorumGuardOff: (): Caption => ({
    title: "Temporarily disable the quorum guard and delete old secrets",
    body:
      "Patch etcd/cluster with useUnsupportedUnsafeNonHANonProductionUnstableEtcd: true (the cluster might " +
      "be briefly unreachable), then delete etcd-peer-cp-1, etcd-serving-cp-1, and etcd-serving-metrics-cp-1 " +
      "from openshift-etcd so the replacement generates clean certificates.",
    term: {
      word: "Quorum guard",
      meaning:
        "Protects etcd from losing quorum during voluntary changes. Temporarily disabled during member replacement or restore, then restored with unsupportedConfigOverrides: null.",
    },
  }),

  s2BareMetalReprovision: (): Caption => ({
    title: "Re-provision cp-1 via BareMetalHost and iLO 6 Redfish",
    body:
      "On installer-provisioned bare metal there is no control plane machine set. Check the baremetal " +
      "ClusterOperator, delete the old BareMetalHost and Machine (if deleting the Machine hangs, remove " +
      "its finalizer in a second terminal — do not Ctrl+C), and recreate the BMC Secret and BareMetalHost " +
      "(Gen11 Redfish virtual media requires iLO 6 firmware 1.57 or later).",
  }),

  s2PostAndJoin: (): Caption => ({
    title: "Replacement server booting through POST and rejoining",
    body:
      "Watch oc get bmh, oc get machines, and oc get nodes as the replacement server completes UEFI POST " +
      "(~12 min), provisions RHCOS, and rejoins the cluster as the third etcd member.",
  }),

  s2QuorumGuardOnAndVerify: (): Caption => ({
    title: "Re-enable the quorum guard and verify 3 healthy members",
    body:
      "Patch unsupportedConfigOverrides back to null, verify 3 etcd pods each showing 5/5 containers " +
      "(etcd, etcdctl, etcd-metrics, etcd-readyz, etcd-rev), confirm 3 healthy members with etcdctl, " +
      "and verify NodeInstallerProgressing is AllNodesAtLatestRevision. If only two pods appear, force " +
      "redeployment with a unique timestamped forceRedeploymentReason.",
  }),

  s2Complete: (): Caption => ({
    title: "Unhealthy control-plane member replaced — 3 of 3 quorum restored",
    body:
      "cp-1 rejoined with fresh secrets, all 3 etcd pods are 5/5 Running, quorum guard is back on, " +
      "and NodeInstallerProgressing reports AllNodesAtLatestRevision.",
  }),

  // Scenario 3: Two control-plane servers die (quorum restoration)
  s3Start: (): Caption => ({
    title: "Cluster running with newer workloads deployed after the last backup",
    body:
      "Notice the timeline: the last backup was taken 1 hour ago, and promo-worker and analytics-api were " +
      "deployed afterward. Watch what happens when two control-plane servers fail simultaneously.",
  }),

  s3QuorumLost: (): Caption => ({
    title: "Quorum lost — 2 of 3 control-plane servers failed",
    body:
      "cp-1 and cp-2 both failed while cp-0 survived with its local etcd data directory intact. Without a " +
      "majority (1 of 3), the API stops accepting changes (rejects reads and writes). Alerts that would fire: " +
      "etcdNoLeader (1m), etcdInsufficientMembers (3m), ClusterOperatorDown (10m), KubeAPIDown (>15m), " +
      "and etcdMembersDown (20m).",
    term: {
      word: "Quorum restoration",
      meaning:
        "Uses quorum-restore.sh on a surviving control-plane host to start a new single-member etcd cluster from its local data directory — no prior backup required.",
    },
  }),

  s3QuorumRestore: (): Caption => ({
    title: "Run quorum-restore.sh on the surviving host (cp-0)",
    body:
      "Disaster recovery requires at least one healthy control-plane host. SSH directly to cp-0 and run " +
      "sudo -E /usr/local/bin/quorum-restore.sh. It keeps /var/lib/etcd and starts etcd with --force-new-cluster " +
      "(no prior backup required). Risk: only writes not yet replicated to cp-0 could be lost; never use this " +
      "to shrink the control plane.",
  }),

  s3CheckCrictl: (): Caption => ({
    title: "Verify single-member etcd container with crictl",
    body:
      "After a few minutes, check sudo crictl ps --name '^etcd$' on cp-0. Once etcd is running as a " +
      "single-member leader, the API answers again and all post-backup workloads remain intact!",
  }),

  s3RecreateLostCps: (): Caption => ({
    title: "Re-create lost control-plane hosts cp-1 and cp-2 (never cp-0)",
    body:
      "Re-provision cp-1 and cp-2 using the bare-metal BareMetalHost replacement flow over iLO 6 Redfish. " +
      "Never delete or re-provision the recovery host cp-0.",
  }),

  s3WaitStable: (): Caption => ({
    title: "Wait for all ClusterOperators to stabilize",
    body:
      "Run oc adm wait-for-stable-cluster (up to 15 minutes; waits for every ClusterOperator to remain " +
      "Available=True, Progressing=False, Degraded=False for a 5-minute stable period, 1h timeout). " +
      "If stuck, trigger a unique forceRedeploymentReason patch.",
  }),

  s3Complete: (): Caption => ({
    title: "Quorum restored without rolling back in time",
    body:
      "All 3 control-plane nodes are healthy, oc adm wait-for-stable-cluster printed 'All clusteroperators are stable', " +
      "and workloads created after the older backup (promo-worker, analytics-api) were preserved.",
  }),

  // Scenario 4: Critical deletion -> restore to earlier state
  s4Start: (): Caption => ({
    title: "Cluster running with off-cluster backups and stateful orders-db",
    body:
      "Two 4.22.24 backups exist off-cluster (4 hours ago and 1 hour ago). promo-worker and analytics-api " +
      "were deployed after the 1-hour-ago backup, and orders-db stores its data on a PersistentVolume.",
  }),

  s4Incident: (): Caption => ({
    title: "Critical production namespace accidentally deleted",
    body:
      "An administrator deleted the namespace containing payments-api and orders-api. Normally, if you are " +
      "able to retrieve data using the Kubernetes API server, etcd is available and you should NOT restore. " +
      "Restoring to an earlier state is a destructive last resort that takes the cluster back in time — and " +
      "PersistentVolume contents (orders-db) are never in the etcd snapshot.",
    term: {
      word: "Restore to an earlier state",
      meaning:
        "A destructive, destabilizing last resort using cluster-restore.sh. Returns API objects to the backup's moment; clients see a conflicting parallel history, and PV data must be restored separately.",
    },
  }),

  s4DisableEtcd: (): Caption => ({
    title: "Open SSH sessions and stop etcd on 2 of 3 control-plane hosts",
    body:
      "Pick cp-0 as the recovery host and open SSH sessions to all three control-plane hosts. Run " +
      "sudo -E /usr/local/bin/disable-etcd.sh on cp-1 and cp-2 so the remaining nodes cannot form quorum. " +
      "disable-etcd.sh moves etcd-pod.yaml aside without touching /var/lib/etcd.",
  }),

  s4CopyAndRestore: (): Caption => ({
    title: "Copy backup to cp-0 and run cluster-restore.sh",
    body:
      "Copy both snapshot_*.db and static_kuberesources_*.tar.gz from the same 4.22.24 backup to /home/core/backup " +
      "on cp-0, then run sudo -E /usr/local/bin/cluster-restore.sh /home/core/backup. It moves /var/lib/etcd/member " +
      "to /var/lib/etcd-backup/, extracts static pod resources, runs etcdutl snapshot restore with " +
      "--mark-compacted --bump-revision, and prints SNAPSHOT RESTORE COMPLETED.",
  }),

  s4Rewind: (): Caption => ({
    title: "Cluster API objects rewound to the backup's moment",
    body:
      "payments-api and orders-api returned from the backup, while promo-worker and analytics-api (created after " +
      "the backup) are gone! WARNING: orders-db's PersistentVolume contents are NOT in the etcd snapshot and " +
      "must be restored separately from database/storage backups.",
  }),

  s4Stabilize: (): Caption => ({
    title: "Disable quorum guard, wait-for-stable-cluster, then re-enable guard",
    body:
      "Once the API answers on cp-0, disable the quorum guard, run oc adm wait-for-stable-cluster (up to 15 min, " +
      "5 min stable period) until 'All clusteroperators are stable', and immediately re-enable the quorum guard " +
      "with unsupportedConfigOverrides: null.",
  }),

  s4Complete: (): Caption => ({
    title: "Earlier cluster state restored — verify app PVs separately",
    body:
      "All 3 etcd members are healthy and every ClusterOperator is stable. Remember to reconcile orders-db's " +
      "PersistentVolume data separately, because etcd snapshots never include PV contents.",
  }),

  // Scenario 5: Wrong-backup traps
  s5Start: (): Caption => ({
    title: "Audit available etcd backups after an update to 4.22.24",
    body:
      "Inspect the timeline markers carefully! You have three existing backups: one taken in the first 24 hours " +
      "after install, one from 4.22.20 before the last update, and one taken with --force (__POSSIBLY_DIRTY__) " +
      "still sitting on cp-0. Decide how to establish a valid 4.22.24 backup.",
  }),

  s5SingleHost: (): Caption => ({
    title: "Back up from a single control-plane host",
    body:
      "Choose the right command to take a clean 4.22.24 backup. Remember: do not take a backup from each " +
      "control-plane host in the cluster, and avoid --force when operators are healthy.",
  }),

  s5Storage: (): Caption => ({
    title: "Store both backup artifacts securely off-cluster",
    body:
      "cluster-backup.sh saved snapshot_*.db and static_kuberesources_*.tar.gz on cp-0. Decide how to store " +
      "them so you can actually restore if the cluster fails.",
  }),

  s5Complete: (): Caption => ({
    title: "Backup hygiene verified — valid 4.22.24 backup off-cluster",
    body:
      "You avoided the mismatched z-stream (4.22.20), the first-24h expired-certificate backup, the --force " +
      "dirty backup, and multi-node backups, and stored both matching files safely outside the cluster.",
  }),

  // Scenario 6: Wrong-procedure traps
  s6Start: (): Caption => ({
    title: "cp-1 faulted — choose the right recovery path",
    body:
      "cp-1 is NotReady and EtcdMembersAvailable says '2 of 3 members are available, cp-1 is unhealthy'. " +
      "The Kubernetes API still answers reads and writes. Watch out for destructive or premature procedures!",
  }),

  s6PowerOnTrap: (): Caption => ({
    title: "Member replacement in progress (2 of 3 — zero failure tolerance)",
    body:
      "cp-1 has been removed from etcd and its replacement is provisioning. An operator asks whether to power on " +
      "or reboot another control-plane node now.",
  }),

  s6QuorumGuardTrap: (): Caption => ({
    title: "Replacement node rejoined — close out etcd configuration safely",
    body:
      "cp-1 finished BareMetalHost re-provisioning over iLO 6 Redfish and rejoined as the 3rd healthy etcd member, " +
      "but unsupportedConfigOverrides still disables the quorum guard.",
  }),

  s6TechPreviewTrap: (): Caption => ({
    title: "Post-incident review: automated etcd backups in OpenShift 4.22",
    body:
      "A teammate suggests enabling OpenShift 4.22 automated etcd backups (EtcdBackup / recurring Backup CR) " +
      "on this production cluster. Check the 4.22 support status before deciding!",
    term: {
      word: "TechPreviewNoUpgrade",
      meaning:
        "Feature set required for Technology Preview features like automated etcd backups in 4.22. Prevents minor version updates, cannot be disabled, and must not be enabled on production clusters.",
    },
  }),

  s6Complete: (): Caption => ({
    title: "Recovery completed with safe 4.22 procedures",
    body:
      "You preserved quorum and newer data by replacing the single unhealthy member instead of running " +
      "cluster-restore.sh, protected the cluster during replacement, re-enabled the quorum guard, and kept " +
      "TechPreviewNoUpgrade off production.",
  }),
} as const;
