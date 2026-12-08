import type { LessonDefinition } from "../../core/contracts";
import { STORAGE_DISK_FAILURE_CLUSTER } from "./cluster";

export const STORAGE_DISK_FAILURE_LESSON: LessonDefinition = {
  id: "storage-disk-failure",
  title: "When a Disk Dies (OpenShift Data Foundation)",
  platformId: "openshift-storage",
  summary:
    "Watch and operate OpenShift Data Foundation 4.22 (Ceph) on bare-metal racks: 3-way rack-aware " +
    "replication, down/out timers, same-rack backfill, disk replacement with ocs-osd-removal, " +
    "75/80/85 % full thresholds, and Rook PDBs during OpenShift updates.",
  available: true,
  catalog: {
    platform: "OpenShift",
    activity: "storage",
    level: "Intermediate",
    minutes: 4,
    objectives: [
      "See how ODF keeps three copies of every placement group across failure domains and serves I/O while at least two are reachable",
      "Follow a dead disk minute by minute: OSD down at once, CephOSDDown at 5 min, auto-out at 10 min, same-rack backfill, and active+clean",
      "Replace a failed local NVMe disk the documented way with ocs-osd-removal while scaling operators down safely",
      "Understand when Ceph re-replicates (a host) vs. holds back (a whole rack), when to set noout, and why rack failure domains must be chosen at install time",
      "Recognize ODF's 75 / 80 / 85 % full thresholds, backfill_toofull, and why maintenance in another rack while degraded blocks I/O",
      "See how Rook's blocking PodDisruptionBudgets serialize worker drains by rack during an OpenShift update",
    ],
    skills: [
      "OpenShift Data Foundation",
      "Ceph OSDs",
      "Failure domains",
      "CRUSH & backfill",
      "ocs-osd-removal",
      "Rook PDBs",
    ],
  },
  scenarios: [
    {
      id: "one-disk-dies",
      hotkey: "1",
      title: "One disk dies",
      summary:
        "osd.7 on worker-3 (Rack B) fails. Follow CephOSDDown at 5 min, auto-out at 10 min, same-rack backfill, CephOSDDiskUnavailable, and HEALTH_OK.",
    },
    {
      id: "replace-disk",
      hotkey: "2",
      title: "Replace the disk (hands-on)",
      summary:
        "Walk the terminal procedure step by step: scale operators to 0, run ocs-osd-removal, delete Released PV, swap drive, and restore operators.",
    },
    {
      id: "whole-server-fails",
      hotkey: "3",
      title: "A whole server fails",
      summary:
        "worker-3 loses its motherboard (2 OSDs). Without noout, worker-2 absorbs all of Rack B past 75 % toward 80 %; with noout for a 40-min swap, nothing moves.",
    },
    {
      id: "whole-rack-dark",
      hotkey: "4",
      title: "A whole rack goes dark",
      summary:
        "Rack C loses power (4 OSDs + mon.c). Apps stay up on 2 copies, Ceph refuses auto-out for a whole rack, and power returns cleanly at ~20 min.",
    },
    {
      id: "second-failure-degraded",
      hotkey: "5",
      title: "A second failure while degraded",
      summary:
        "While osd.7 is still degraded, worker-4 (Rack C) reboots for maintenance. Shared PGs drop to 1 copy (peered), blocking postgres and orders-db I/O.",
    },
    {
      id: "console-default-host",
      hotkey: "6",
      title: "The console default",
      summary:
        "Same Rack C outage, but installed from the console with flexibleScaling: true (failure domain host). PGs with 2 copies in Rack C block I/O.",
    },
    {
      id: "running-out-of-room",
      hotkey: "7",
      title: "Running out of room",
      summary:
        "Cluster starts ~68 % full and a Rack A disk fails. Backfill hits 75 % nearfull and stalls at 80 % backfill_toofull; app writes push to 85 % OSD_FULL.",
    },
    {
      id: "update-meets-ceph",
      hotkey: "8",
      title: "An OpenShift update meets Ceph",
      summary:
        "OpenShift 4.22.0 → 4.22.24 update: Rook sets bucket noout and blocking PDBs so only one rack drains at a time, holding other racks until PGs are clean.",
    },
  ],
  cluster: STORAGE_DISK_FAILURE_CLUSTER,
};

export {
  buildStorageDisksAndOsds,
  CEPH_DEFAULTS,
  ODF_FULL_RATIOS,
  PV_BACKED_WORKLOAD_IDS,
  STORAGE_DISK_FAILURE_CLUSTER,
  STORAGE_LESSON_SETTINGS,
  STORAGE_LESSON_VERSIONS,
  STORAGE_MONITORS,
  STORAGE_POOLS,
  STORAGE_WORKER_NODES,
  STORAGE_WORKLOAD_NAMESPACES,
} from "./cluster";
