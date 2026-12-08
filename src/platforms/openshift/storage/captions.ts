import type { Caption } from "../../../core/contracts";

/**
 * Newcomer-friendly narration captions for Lesson 8 (When a disk dies — ODF 4.22 / Ceph).
 * Derived timings say "about"; lesson settings are labeled as examples; never print
 * Ceph version strings, vendor names, or unconfirmed claims.
 */

export const STORAGE_CAPTIONS = {
  introHealthy: (failureDomain: string, usagePct: number): Caption => ({
    title: "OpenShift Data Foundation 4.22 — Healthy Cluster",
    body:
      `All 12 NVMe OSDs (two per worker across Racks A, B, and C) are up and in, at about ${usagePct}% capacity (example setting). ` +
      `Pools keep 3 copies of every placement group (size 3 / min_size 2) across failure domain "${failureDomain}", with 3 monitors in quorum (a,b,c).`,
    term: {
      word: "Failure domain",
      meaning:
        "The hardware boundary Ceph separates copies across. With failure domain 'rack', each PG keeps one copy in Rack A, one in Rack B, and one in Rack C.",
    },
  }),

  // Scenario 1: One disk dies
  s1DiskFailed: (): Caption => ({
    title: "osd.7 Failed on worker-3 (Rack B)",
    body:
      "worker-3's second NVMe drive just died. Connected peers mark osd.7 down immediately (HEALTH_WARN: 1 osds down). " +
      "Affected PGs drop from 3 to 2 copies (active+undersized+degraded), which still meets min_size 2 — apps never notice. Nothing moves yet.",
    term: {
      word: "down vs. out",
      meaning:
        "A 'down' OSD is unreachable right now, while an 'out' OSD has been removed from CRUSH placement. Ceph waits 10 minutes before marking a down OSD out so brief reboots don't move terabytes.",
    },
  }),

  s1AlertOsdDown: (): Caption => ({
    title: "5 Minutes Down — CephOSDDown Fires",
    body:
      "Because OSD_DOWN has lasted 5 minutes, Prometheus fires CephOSDDown (warning). " +
      "osd.7 is still 'in' — Ceph is still waiting out the 10-minute mon_osd_down_out_interval before starting backfill.",
  }),

  s1AutoOutBackfill: (): Caption => ({
    title: "10 Minutes — Marked Out, Same-Rack Backfill Begins",
    body:
      "At 600 seconds Ceph logs 'Marking osd.7 out (has been down for 600 seconds)'. OSD_DOWN clears because osd.7 is no longer 'in'. " +
      "CRUSH remaps its PGs ONLY to Rack B's other three OSDs (osd.4, osd.5, osd.6), copying at about 400 MiB/s (example setting, max 1 backfill per OSD).",
    term: {
      word: "Same-rack backfill",
      meaning:
        "Because the failure domain is rack, copies lost in Rack B are rebuilt onto surviving disks in Rack B — never placing two copies in Rack A or Rack C.",
    },
  }),

  s1DiskUnavailable: (): Caption => ({
    title: "About 11 Minutes — CephOSDDiskUnavailable (Not DiskNotResponding)",
    body:
      "About one minute after osd.7 went out, CephOSDDiskUnavailable (critical) fires. " +
      "Notice CephOSDDiskNotResponding NEVER fired: it requires an OSD to stay 'in and down' for 15 minutes, and auto-out fired at 10.",
  }),

  s1HealthyAgain: (): Caption => ({
    title: "Backfill Complete — HEALTH_OK (Dead Disk Still in Bay)",
    body:
      "About an hour later, all 185 PGs are active+clean again and Ceph reports HEALTH_OK with Rack B's three survivors at ~60% usage. " +
      "Apps stayed 100% available throughout — though the failed NVMe drive is still sitting in worker-3's bay waiting for replacement.",
  }),

  // Scenario 2: Replace the disk (hands-on)
  s2Intro: (): Caption => ({
    title: "Hands-On: Replace Failed Disk (osd.7)",
    body:
      "Backfill finished and the cluster is HEALTH_OK, but osd.7 is still down/out with its pod in CrashLoopBackOff. " +
      "Walk through Red Hat's documented bare-metal disk replacement procedure using the terminal and command picker.",
    term: {
      word: "ocs-osd-removal",
      meaning:
        "The ODF OpenShift Job template that safely checks ok-to-destroy, purges the failed OSD from Ceph, and deletes its deployment and PVC.",
    },
  }),

  s2OperatorsScaledDown: (): Caption => ({
    title: "Operators Scaled Down Safely",
    body:
      "With rook-ceph-operator and ocs-operator scaled to 0, neither operator will fight your manual cleanup or immediately recreate the broken OSD deployment.",
  }),

  s2RemovalCompleted: (): Caption => ({
    title: "ocs-osd-removal-job Completed",
    body:
      "The removal job verified osd.7 is safe to destroy, removed the deployment and PVC, and logged 'completed removal of OSD 7'. " +
      "Next: clean up the Released local PersistentVolume and have the datacenter tech swap the physical NVMe drive (~15 min example).",
  }),

  s2PhysicalSwap: (): Caption => ({
    title: "Physical NVMe Swap in Progress",
    body:
      "The technician pulls the failed drive from worker-3 bay 1 (empty dark bay) and seats a fresh 3.84 TB NVMe drive (~15 min example). " +
      "The Local Storage Operator discovers the new device and creates a fresh PV.",
  }),

  s2Done: (): Caption => ({
    title: "New OSD Online and Rebalanced",
    body:
      "Scaling rook-ceph-operator and ocs-operator back to 1 lets Rook provision a fresh OSD on the replacement PV. " +
      "Rack B rebalances back from ~60% to ~45% per disk, and ceph osd tree shows all 12 OSDs up and in.",
  }),

  // Scenario 3: Whole server fails
  s3ServerFailed: (): Caption => ({
    title: "worker-3 Motherboard Failure (2 OSDs Down)",
    body:
      "worker-3 lost power completely. Both osd.6 and osd.7 are down (OSD_HOST_DOWN: 1 host (2 osds) down), and Kubernetes marks worker-3 NotReady after ~40 s (CephNodeDown fires 30 s after NotReady). " +
      "Rack B still has worker-2 up — so unlike a whole rack outage, Ceph WILL mark both OSDs out after 10 minutes unless noout is set.",
  }),

  s3NooutProtected: (): Caption => ({
    title: "noout Set — Holding Data Steady During Hardware Repair",
    body:
      "Because the hardware team can swap worker-3's board in about 40 minutes, setting 'ceph osd set noout' prevents unnecessary terabytes of backfill onto worker-2's two disks (which would push them past 75% toward 80%). " +
      "Note: staying 'in and down' past 15 minutes fires CephOSDDiskNotResponding as expected.",
  }),

  s3RebalanceDanger: (): Caption => ({
    title: "Auto-Out Fired — worker-2 Absorbing All of Rack B",
    body:
      "At 10 minutes both osd.6 and osd.7 went out. worker-2's two disks must now hold all 185 Rack B copies — roughly doubling their usage past 75% (CephOSDNearFull) and hitting 80% (CephOSDCriticallyFull, backfill_toofull)!",
  }),

  s3ServerReturned: (): Caption => ({
    title: "worker-3 Repaired — Quick Recovery to HEALTH_OK",
    body:
      "worker-3 is back online. Its OSDs rejoin and perform fast delta recovery (or rebalance back if they went out). Unsetting noout returns the cluster to HEALTH_OK.",
  }),

  // Scenario 4: Whole rack goes dark
  s4RackDark: (): Caption => ({
    title: "Rack C Power Loss — 4 OSDs and mon.c Down",
    body:
      "Rack C went dark: worker-4 and worker-5 (osd.8–11) plus mon.c are down. " +
      "Ceph reports 1 rack (4 osds) down and 1/3 mons down (quorum a,b). Every PG still has 2 copies in Racks A and B (active+undersized+degraded), so persistent volumes keep serving I/O!",
    term: {
      word: "mon_osd_down_out_subtree_limit",
      meaning:
        "Defaults to 'rack'. When an entire rack goes down, Ceph refuses to auto-mark its OSDs out — there is no fourth rack to re-replicate to anyway.",
    },
  }),

  s4NoAutoOut: (): Caption => ({
    title: "Past 10 Minutes — Zero Data Movement",
    body:
      "Ten minutes have passed and NONE of Rack C's four OSDs were marked out. Ceph's rack subtree limit held them in place. " +
      "Meanwhile, Kubernetes followed the unreachable-node timeline (~40 s NotReady, 300 s Deployment replacements, StatefulSets waiting) and at 15 min CephMonQuorumAtRisk fires.",
  }),

  s4PowerReturned: (): Caption => ({
    title: "Rack C Power Restored — Fast Catch-Up to HEALTH_OK",
    body:
      "Power is back in Rack C (~20 min). mon.c rejoins quorum (a,b,c), osd.8–11 come up, and Ceph quickly catches up the missed writes rather than copying terabytes from scratch.",
  }),

  // Scenario 5: Second failure while degraded
  s5SecondFailure: (): Caption => ({
    title: "worker-4 Rebooted While osd.7 Is Degraded — I/O Blocked!",
    body:
      "While Rack B is still degraded from osd.7's failure, worker-4 in Rack C reboots. " +
      "PGs that had copies on BOTH osd.7 and worker-4 drop to 1 copy (< min_size 2) and go undersized+degraded+peered. " +
      "postgres and orders-db freeze (storageBlocked) even though their pods stay Running! After 30 s SLOW_OPS appears, and at 60 s Reduced data availability (PG_AVAILABILITY).",
    term: {
      word: "peered (below min_size)",
      meaning:
        "The PG has peered with its lone surviving copy, so Ceph knows the data is intact, but refuses client reads/writes until at least min_size (2) copies are up.",
    },
  }),

  s5MaintenanceDeferred: (): Caption => ({
    title: "Maintenance Held Until HEALTH_OK",
    body:
      "Good call! Holding worker-4's reboot until Rack B finishes backfilling keeps every PG at ≥ 2 copies. " +
      "Once the cluster reaches HEALTH_OK, worker-4 can reboot cleanly with zero I/O blockage.",
  }),

  s5Recovered: (): Caption => ({
    title: "worker-4 Back Online — I/O Resumes",
    body:
      "worker-4 finished rebooting and its OSDs rejoined. Shared PGs immediately rise back to 2 copies (active), unblocking postgres and orders-db while osd.7 finishes backfilling.",
  }),

  // Scenario 6: Console default (flexibleScaling: true -> host)
  s6Intro: (): Caption => ({
    title: "Console-Installed ODF Cluster (failureDomain: host)",
    body:
      "This cluster was installed from the web console on local disks without pre-labeled racks. " +
      "The console set flexibleScaling: true → failureDomain: host (ceph osd tree has no rack buckets!). Copies spread across hosts, not physical racks.",
    term: {
      word: "flexibleScaling",
      meaning:
        "Console default on local storage without zones. Sets failure domain to 'host' and cannot be turned off after install — a physical rack outage can hit 2+ copies of the same PG.",
    },
  }),

  s6RackDarkHostDomain: (): Caption => ({
    title: "Rack C Loses Power — Multiple Volumes Freeze!",
    body:
      "Same Rack C outage as Scenario 4, completely different outcome: because CRUSH only knew about hosts, roughly 20% of PGs placed two copies on worker-4 and worker-5 in Rack C. " +
      "Those PGs drop to 1 copy (undersized+degraded+peered) and freeze postgres, orders-db, and image-registry for the entire outage!",
  }),

  s6Recovered: (): Caption => ({
    title: "Power Returned — Lesson: Pick Failure Domains at Install",
    body:
      "Volumes only resumed when Rack C power came back. Always pre-label topology.rook.io/rack on bare-metal storage nodes and create the StorageCluster from YAML without flexibleScaling — it cannot be changed later.",
  }),

  // Scenario 7: Running out of room
  s7Intro: (): Caption => ({
    title: "High Utilization (~68% Full) Before a Disk Failure",
    body:
      "This cluster starts at about 68% full (example setting) — already leaving very little failure headroom before ODF's 75% nearfull, 80% backfillfull, and 85% full thresholds.",
    term: {
      word: "ODF full ratios",
      meaning:
        "ODF tightens Ceph's defaults (85/90/95%) down to 75% nearfull, 80% backfillfull, and 85% full so you have time to add disks before writes freeze.",
    },
  }),

  s7BackfillToofull: (): Caption => ({
    title: "80% Hit — backfill_toofull Stalls Recovery!",
    body:
      "osd.1 (worker-0, Rack A) failed and went out at 10 min. Backfill pushed Rack A's remaining three OSDs past 75% (CephOSDNearFull) and hit 80% (CephOSDCriticallyFull). " +
      "Ceph stops backfilling onto them (active+undersized+degraded+remapped+backfill_toofull), while client apps keep writing!",
  }),

  s7ClusterFull: (): Caption => ({
    title: "85% OSD_FULL — HEALTH_ERR and CephClusterReadOnly!",
    body:
      "Ongoing app writes pushed Rack A's OSDs across 85% (OSD_FULL: HEALTH_ERR, POOL_FULL, CephClusterReadOnly). " +
      "Ceph blocks ALL client writes to prevent corruption — every PV-backed workload freezes (storageBlocked)!",
  }),

  s7CapacityAdded: (): Caption => ({
    title: "One Disk Added per Rack — Writes Resume & Backfill Completes",
    body:
      "Adding one fresh NVMe drive per rack gives CRUSH room below 80%. Backfill resumes, Rack A drains below 75%, OSD_FULL clears, and client writes resume cleanly.",
  }),

  // Scenario 8: OpenShift update meets Ceph
  s8Intro: (): Caption => ({
    title: "OpenShift 4.22.0 → 4.22.24 Update Meets ODF",
    body:
      "An OpenShift update is rolling through the MachineConfigPools. Normally Rook maintains one PodDisruptionBudget (rook-ceph-osd, maxUnavailable: 1) — watch how Rook protects Ceph as workers drain.",
    term: {
      word: "Rook blocking PDBs",
      meaning:
        "When an OSD is down or PGs aren't clean, Rook deletes the default PDB and creates maxUnavailable=0 PDBs for every other rack so MCO can never drain two racks at once.",
    },
  }),

  s8RackADraining: (): Caption => ({
    title: "worker-0 (Rack A) Draining — Rook Locks Racks B and C",
    body:
      "MCO cordons and drains worker-0. Rook detects the drain, sets 'ceph osd set-group noout rack-a' (30 min maintenance timeout so Rack A doesn't backfill), and creates blocking PDBs rook-ceph-osd-rack-rack-b and rook-ceph-osd-rack-rack-c (maxUnavailable=0).",
  }),

  s8RackBBlocked: (): Caption => ({
    title: "worker-2 (Rack B) Drain Held by Rook PDB",
    body:
      "Because worker-0 is rebooting (or a disk is degraded in Rack B), Rook's blocking PDB holds worker-2's drain with MCO's real drain-retry lines until all PGs return to active+clean.",
  }),

  s8PdbRestored: (): Caption => ({
    title: "PGs Active+Clean — Rook Restores Default PDB",
    body:
      "worker-0 is back on 4.22.24 and Ceph finished quick delta recovery ('all PGs are active+clean. Restoring default OSD pdb settings'). " +
      "Rook removes rack-a's noout and the blocking PDBs, letting MCO proceed to Rack B safely.",
  }),

  s8UpdateComplete: (): Caption => ({
    title: "Update Complete — Zero Data Loss, Zero Blocked I/O",
    body:
      "All control-plane and worker nodes finished updating to 4.22.24 one rack at a time, with Ceph staying HEALTH_OK and every persistent volume serving continuously.",
  }),
} as const;
