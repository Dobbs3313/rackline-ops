# Lesson 8: When a disk dies — OpenShift Data Foundation (Ceph) on the racks — design

Source of truth: `docs/openshift-storage-facts.md` (ODF/Ceph behavior, timers, health checks, alerts,
commands and every quoted string). Reuse lesson 7's network gear, cable overlay and Kubernetes node
lifecycle controller (`src/platforms/kubernetes/nodeLifecycle.ts`) for server and rack outages, lesson 1's
OpenShift update engine for scenario 8, and lesson 3's terminal and command picker.

## What the learner walks away knowing

1. ODF keeps **three copies** of every piece of data, one per **failure domain**, and keeps serving while at
   least **two** are reachable (size 3 / min_size 2).
2. The minute-by-minute story of a dead disk: OSD down at once → `CephOSDDown` at 5 min → marked **out at 10
   min** → backfill to other disks **in the same rack** → `active+clean`; apps never noticed.
3. How to replace the disk the documented way (the `ocs-osd-removal` job), and why you scale the operators
   down first and process one failure domain at a time.
4. Why a whole server down gets re-replicated after 10 min but a whole **rack** down doesn't — and when to use
   `noout` for planned work.
5. Failure domains are decided at install time: matching Ceph's racks to the real racks (pre-labeled nodes,
   no flexible scaling) is what makes a rack outage survivable; the console default on local disks is `host`.
6. Capacity: after a failure the survivors absorb the data — the 75 / 80 / 85 % thresholds and what
   `backfill_toofull` and a full OSD do.
7. A second failure in another rack while degraded blocks I/O (`peered`) — so no maintenance elsewhere until
   the cluster is `HEALTH_OK`.
8. During an OpenShift update, Rook's PodDisruptionBudgets let only one rack's storage nodes drain at a time and
   hold later drains until Ceph is clean.

## Cluster

Lesson 8's own layout (facts file "Lesson cluster"): `cp-0..2` + `worker-0`, `worker-1` in Rack A;
`worker-2`, `worker-3` in Rack B; `worker-4`, `worker-5` in Rack C; every worker is a storage node with 2
NVMe data disks in its front bays → `osd.0`–`osd.11` (two per node, numbered in node order). Lesson 7's
network gear is present. OpenShift 4.22.24, ODF 4.22, failure domain `rack` (CRUSH racks `rack-a`,
`rack-b`, `rack-c` from pre-labeled nodes), pools size 3 / min_size 2, mons `a`,`b`,`c` on `worker-0`,
`worker-2`, `worker-4`, mgr `a` active / `b` standby. About 185 PGs, ≈ 45 % full (lesson setting).

Workloads: lesson 1's apps. The ones with persistent volumes on Ceph (RBD) — `postgres` (StatefulSet),
`prometheus-k8s` (StatefulSet), `image-registry` and a new `orders-db` (StatefulSet) — each map to a set of PGs;
if any of a workload's PGs drops below min_size, its I/O blocks (`WorkloadState.storageBlocked`) and it counts
as down even though its pods keep running.

## Simulation

- **Data model:** PGs placed by a deterministic CRUSH-like rule — one copy per failure domain, spread over the
  OSDs in it by weight. Per PG: acting OSDs, state string built in Ceph's fixed order, objects, bytes.
  Usage per OSD from its PGs. A seeded RNG may shuffle placement but stays deterministic.
- **Failure detection and timers** exactly per facts §2: crash path marks the OSD down immediately; 600 s
  down→out with the subtree (rack) and `noout` exceptions; `mon_pg_stuck_threshold` 60 s for the "undersized"
  and "inactive" wording.
- **Recovery/backfill:** when an OSD is out, its PGs remap to other OSDs in the same failure domain (never to
  another rack); backfill at a configurable cluster rate (lesson setting), at most 1 backfill per OSD at a time;
  `backfill_toofull` when the target is at/over backfillfull; recovery flows exposed in
  `snapshot.storage.recovery.flows` for the scene.
- **Full thresholds** 0.75 / 0.80 / 0.85 with the health checks, `CephOSDNearFull` / `CephOSDCriticallyFull` /
  `CephClusterReadOnly`; writes stop at full (apps writing to it become `storageBlocked`).
- **Health checks** built verbatim from facts §4 (sorted by code), `ceph -s`, `ceph health detail`,
  `ceph osd tree` and `oc get cephcluster/storagecluster` from facts §7, alerts from facts §8 including when they
  don't fire.
- **Rook PDBs and noout during drains** per facts §5, wired into lesson 1's MCO drain so a worker drain in a
  blocked rack shows lesson 1's real drain-retry lines.
- **Node and rack outages** reuse lesson 7's node lifecycle controller (NotReady at ~40 s, taints, pod deletion at
  300 s) so stateless apps behave as in lesson 7 while Ceph behaves as above.
- **Disk replacement procedure** per facts §6 with the removal-job log lines; the physical swap takes ≈ 15 min
  (lesson setting).

## Scenarios (keys 1–8)

1. **One disk dies.** `osd.7` (worker-3's 2nd disk, Rack B) fails. Watch: OSD down → `1 osds down`, PGs
   `active+undersized+degraded`, apps keep running → `CephOSDDown` at 5 min → at 10 min `Marking osd.7 out (has
   been down for 600 seconds)`, OSD_DOWN clears → backfill onto Rack B's other three OSDs (beads along Rack B's
   leaf) → `CephOSDDiskUnavailable` → `active+clean`, `HEALTH_OK` (with the dead disk still in the bay).
   Challenge decision at minute 3: "Reboot worker-3 to bring the OSD back?" (no — the disk is dead) / "Set noout
   so nothing moves?" (no — it isn't coming back) / "Let Ceph re-replicate and plan the replacement" (yes).
2. **Replace the disk (hands-on).** Terminal + command picker through facts §6 step by step, with the toolbox
   (`ceph -s`, `ceph osd tree`) before and after. Wrong picks show their real output: running the removal job
   while the OSD is still up (`osd.7 is healthy. It cannot be removed unless it is 'down'`), processing two OSD IDs
   from different racks at once (the job waits with `osd.%d is NOT ok to destroy, retrying in 15s until success`),
   forgetting to scale the operators back up (no new OSD appears).
3. **A whole server fails.** worker-3's motherboard dies (both OSDs). `1 host (2 osds) down`; Rack B still has
   worker-2, so at 10 min both OSDs go out and worker-2's two disks must hold all of Rack B's data — usage climbs
   past 75 % (`CephOSDNearFull`) toward 80 % (`backfill_toofull`). Decision at minute 2: the hardware team says
   "replacement board in 40 minutes" → right: `ceph osd set noout` (nothing moves, unset after it's back) / wrong:
   let it rebalance (data shuffles twice and Rack B nearly fills). Variant text if the server is gone for days.
4. **A whole rack goes dark.** Rack C loses power. `1 rack (4 osds) down` + host checks + `1/3 mons down, quorum
   a,b`; PGs `active+undersized+degraded`, apps on volumes keep working; no auto-out (rack subtree limit) so no
   data moves; Rack C's pods follow lesson 7's unreachable-node timeline; `CephMonQuorumAtRisk` would fire at 15
   min. Power returns at ~20 min → OSDs up, quick recovery, `HEALTH_OK`. Challenge trap: "Mark Rack C's OSDs out to
   start recovery" (no — there's no 4th rack to copy to).
5. **A second failure while degraded.** Scenario 1's failure, then — before backfill finishes — someone reboots
   worker-4 (Rack C) for unrelated maintenance. PGs that had copies on osd.7 and worker-4 drop to one copy →
   `undersized+degraded+peered` → `postgres` and `orders-db` freeze (`storageBlocked`), `SLOW_OPS`, then
   `Reduced data availability: N pgs inactive`. worker-4 returns → I/O resumes. Challenge: the maintenance request
   comes in as a decision ("OK to reboot worker-4 now?") — right answer: not until `HEALTH_OK`.
6. **The console default.** Same rack outage as scenario 4, but this cluster was installed from the console on
   local disks → `flexibleScaling: true`, failure domain `host`. Some PGs had 2 or 3 copies in Rack C → they go
   `peered`/`down` → several volumes freeze for the whole outage. Show `oc get storagecluster` /
   `status.failureDomain: host` and `ceph osd tree` without racks. Debrief: decide failure domains at install
   (label racks, create the StorageCluster from YAML); flexible scaling can't be turned off later.
7. **Running out of room.** Starts ≈ 68 % full, then a disk fails in Rack A. After 10 min backfill pushes Rack A's
   remaining OSDs past 75 % → 80 % (`backfill_toofull`, recovery stalls) and app writes keep coming → 85 % →
   `OSD_FULL` (`HEALTH_ERR`), `CephClusterReadOnly`, writes stop. Decisions: add one disk per rack and let Ceph
   rebalance (right; show as story text — the add-capacity commands aren't in the facts file), mark the full OSDs
   out (trap: pushes their data onto even fuller disks), ignore it (trap).
8. **An OpenShift update meets Ceph.** Lesson 1's update on this cluster. Draining worker-0 (Rack A): Rook sets
   `noout` on `rack-a` and blocking PDBs `rook-ceph-osd-rack-rack-b` / `-rack-c`; worker-2's drain (Rack B) waits —
   lesson 1's drain retry lines — until worker-0 is back and PGs are clean (`all PGs are active+clean. Restoring
   default OSD pdb settings`). Variant: a disk is already failed in Rack B, so drains in Racks A and C wait for the
   recovery. Challenge traps: raise the worker pool's `maxUnavailable` to 3 to go faster (drains in other racks
   still wait; nothing gained), delete Rook's blocking PDB (two racks down → I/O blocks).

## Visuals

- **Drive bays:** each worker's 2U front shows its data disks with LEDs (green activity blink, amber = failed,
  empty dark bay = removed, blue pulse = new disk without an OSD yet). Label on hover/zoom: `osd.7 · 3.84 TB`.
  A thin fill bar under each disk with 75/80/85 % ticks.
- **Copies:** per-rack "data shelf" or ring showing how many copies are healthy (3 / 2 / 1) for the cluster or the
  selected workload; never color alone.
- **Recovery traffic:** beads along lesson 7's cables from source OSD hosts to target hosts (same-rack traffic
  through that rack's leaf; cross-rack through the spines), sized by PG count, only while recovery runs.
- **Flags:** a `noout` tag on a rack or the whole room; a lock icon on drain-blocked nodes with the PDB name.
- **Blocked volumes:** apps with `storageBlocked` get a frozen/paused look and "I/O blocked" text.
- A **"storage" camera preset** framing the workers' drive bays.

## UI

- **Storage panel** (only when `snapshot.storage` is set): health badge (`HEALTH_OK/WARN/ERR`) with the checks
  (summary + expandable detail), OSDs `up/in` counts and an OSD table (`osd`, host, rack, STATUS, IN/OUT,
  `%USE`), PG state breakdown bar with the exact state strings, degraded %, usage vs the three thresholds,
  recovery rate, flags. Mons line `3 daemons, quorum a,b,c`.
- Workloads panel marks `storageBlocked` apps.
- Reuse lesson 3's terminal (toolbox commands, the replacement procedure).

## Scoring

- SLO availability per workload (`storageBlocked` counts as down); data-safety time (PGs at 1 copy) as a penalty;
  unavoidable time in scenarios 4 and 6 doesn't sink a perfect run.
- Mistakes: rebooting for a dead disk, wrong `noout` choice in 3, maintenance while degraded in 5, marking OSDs out
  in 4 and 7, removal-job misuse in 2, deleting PDBs / raising maxUnavailable in 8.
- Debrief: per failure, the timeline (down, out, backfill start/end, HEALTH_OK), the lowest copy count reached,
  which alerts fired and why the others didn't.
