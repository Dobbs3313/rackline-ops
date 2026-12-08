# Lesson 4: OpenShift disaster recovery (etcd) — design

Source of truth: `docs/openshift-dr-facts.md` (4.22 procedures only — the ≤4.17 flow must not
appear). Builds on lesson 3's terminal + command picker and lesson 1's bare-metal OpenShift scene.

## What the learner walks away knowing

1. How to take a proper etcd backup (one control-plane node, `cluster-backup.sh`, the two files,
   when it refuses, before every update, off-cluster storage, same-z-stream rule, the 24 h rule,
   automated backups are Tech Preview).
2. How quorum works with 3 members, what each etcd alert means, and how to read
   `EtcdMembersAvailable`.
3. How to replace one failed member on bare metal without losing the cluster (member remove,
   quorum guard off/on, secrets, BareMetalHost re-provisioning over iLO Redfish, verification).
4. The two ways back from quorum loss and when to use which: **quorum restoration** (no backup,
   uses a surviving node's data) vs **restoring to an earlier state** (backup, last resort,
   back in time, PVs not included).
5. That `oc adm wait-for-stable-cluster` is how you know you're done.

## Cluster

Lesson 1's hardware and names: `cp-0..cp-2` (1U, stacked etcd) in Rack A, `worker-0..worker-5`
(2U) in Racks B/C, OpenShift 4.22.24, installer-provisioned bare metal with iLO 6 BMCs. Workloads as
in lesson 1 plus a stateful `orders-db` with a PersistentVolume (to show "PV contents aren't in
the snapshot").

## Visuals (new)

- **etcd members** shown on each control-plane server: healthy / unhealthy / removed, and which one
  is the **leader**; a **quorum meter** ("3 of 3", "2 of 3 — no failure tolerance", "quorum lost").
- **Backups on the timeline**: markers for each backup (file name, version, where it's stored —
  on the node vs off-cluster), greyed out when unusable (different z-stream, taken in the first
  24 h, "possibly dirty").
- **Rewind effect** when restoring to an earlier state: the scene visibly rolls back; workloads
  created after the backup fade out with a label ("created after the backup — gone").
- Terminal panel with per-host prompts (`[core@cp-0 ~]$`, `sh-4.4#` inside `oc debug`), as in
  lesson 3; SSH sessions per control-plane host shown as tabs or labelled prompts.

## Scenarios

1. **Routine backup** — `oc debug --as-root node/cp-0`, `chroot /host`, `cluster-backup.sh`; the
   two files appear; copy them off-cluster. Variant: run it while kube-apiserver is Progressing →
   the exact "Aborting!" message; wait for the rollout, retry.
2. **One control-plane server dies** (cp-1's Gen11 server faults) — alerts and
   `2 of 3 members are available, cp-1 is unhealthy`; the full replace-member flow on bare metal
   including the quorum-guard patch and re-provisioning through the BareMetalHost; verify 5/5 pods,
   3 members, `AllNodesAtLatestRevision`.
3. **Two control-plane servers die — cp-0 survived with its data** → quorum restoration with
   `quorum-restore.sh` on cp-0 (no backup needed), re-create cp-1 and cp-2,
   `oc adm wait-for-stable-cluster`.
4. **Someone deleted something critical** (e.g. a namespace with production apps) → restore to an
   earlier state from the last good backup: SSH to all three hosts, `disable-etcd.sh` on two,
   copy the backup, `cluster-restore.sh` on the recovery host, quorum guard off/on,
   `wait-for-stable-cluster`. Show the rewind and the warning that `orders-db`'s PV data isn't
   restored by this.
5. **Wrong-backup traps** (challenge) — only a backup from 4.22.20 (before the last update) exists
   → refused per the same-z-stream rule; a backup from the first 24 h → expired-certificate
   warning; backups taken from all three nodes "to be safe" → mistake (only one host).
6. **Wrong-procedure traps** (challenge) — reaching for `cluster-restore.sh` when one member is
   down and quorum is intact (destructive overkill, big mistake); powering on the other
   control-plane node before the replacement completes; forgetting to re-enable the quorum guard;
   enabling Tech Preview automated backups on production (blocks future minor upgrades).

## Challenge scoring

Same system: availability vs SLOs (API availability matters most here), time, mistakes; extra
weight on data loss (restoring further back than needed, using a restore when quorum restoration
would have kept newer data).

## Contract additions (made on main before the swarm starts; see `src/core/contracts.ts`)

`ClusterSnapshot.datastore` (members, leader, quorum state), `ClusterSnapshot.backups` (timeline
markers with usability), `WorkloadState.createdAtSimSeconds`, and a `cluster-restored` SimEvent
for the rewind effect.
