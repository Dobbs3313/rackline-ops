# OpenShift Data Foundation 4.22 (Ceph) on bare metal — disks, failure domains, recovery — verified facts
(source of truth for lesson 8)

Checked 2026-12-08 against (pinned):
- **[ODF-doc]** Red Hat's ODF 4.22 documentation text as published in `red-hat-storage/lightspeed-rag-content`
  @ `54ef8192` (`parsed/4.22/*.md`, each with its docs.redhat.com URL; docs.redhat.com refuses fetchers)
- **[OCS]** `red-hat-storage/ocs-operator` `release-4.22` @ `f9a53a84`; **[ODFC]** `red-hat-storage/odf-console`
  `release-4.22` @ `05e56f1d`; **[ODFCLI]** `red-hat-storage/odf-cli` `release-4.22` @ `b149a79a`;
  **[CI]** `red-hat-storage/ocs-ci` `release-4.22` @ `ff1414c1` (automates the documented procedures)
- **[ROOK]** `red-hat-storage/rook` `release-4.22` @ `fd768d5b` (fork of upstream Rook ≈ v1.20 [derived])
- **[CEPH]** `ceph/ceph` tag `v20.2.1` (Tentacle) @ `6a49aff4`, cross-checked with the tentacle head `34b5c66`
- **[RB]** `openshift/runbooks` master @ `87ceebc8` (`alerts/openshift-container-storage-operator/`)

Versions: ODF 4.22 goes with OpenShift 4.22 ("For OpenShift Data Foundation 4.22, OpenShift Container
Platform 4.22 and 4.23 (when generally available) are supported." [ODF-doc updating]). The 4.22 operator
references upstream Ceph `v20.2.1` (Tentacle) [OCS CSV `CEPH_IMAGE`]; the Red Hat Ceph Storage build inside
the product is **UNCONFIRMED** — the game says "ODF 4.22" and never prints a Ceph version.

Rules (as in every facts file): `code` strings are verbatim and may be shown as output. **[derived]** =
worked out from source; fine to simulate, captions say "about". **UNCONFIRMED** = never shown as fact.
**[lesson setting]** = a number the lesson picks (disk size, data amount, recovery speed); label as an example.

Lesson cluster (lesson 8's own layout, same hardware style as lesson 1): OpenShift 4.22.24 + ODF 4.22 in
internal mode on local disks (Local Storage Operator). `cp-0..cp-2` and `worker-0`, `worker-1` in Rack A;
`worker-2`, `worker-3` in Rack B; `worker-4`, `worker-5` in Rack C. The six workers are storage nodes
(converged: apps and Ceph on the same servers), each with **two NVMe data disks** → 12 OSDs, 4 per rack.
Nodes pre-labeled `topology.rook.io/rack=rack-a|rack-b|rack-c` and the StorageCluster created from YAML
without `flexibleScaling` → **failure domain `rack`** (scenario 6 shows the console default instead).

## 1. How ODF places data

- **Failure domain** [OCS `internal/controller/storagecluster/topology.go`, `setFailureDomain`]: an existing
  value is never changed ("We don't change the failure domain after it is determined"); `spec.flexibleScaling`
  → `host`; 3 or more `topology.kubernetes.io/zone` values → `zone`; otherwise `// default is rack`.
- **Racks** [OCS `pkg/defaults/defaults.go`, topology.go]: `RackTopologyKey = "topology.rook.io/rack"`. Storage
  nodes (label `cluster.ocs.openshift.io/openshift-storage`) without a rack label get virtual racks `rack0`,
  `rack1`, `rack2` ("If there are fewer than three racks, define new racks so that there are at least three"),
  assigned to the rack with the fewest nodes — **not** to the physical rack [derived]. Nodes that already carry a
  label whose key contains `rack` keep it, so pre-labeling makes Ceph's racks match the real ones [derived].
  ODF doc: "Nodes are sorted into pseudo failure domains if none exist".
- **The console default on local disks is `host`** [ODFC `packages/odf/utils/ocs.ts`]: with the
  `kubernetes.io/no-provisioner` (LSO) storage class, no arbiter, ≥ 3 nodes and fewer than 3 zones, the console
  sets `flexibleScaling: true` → failure domain `host`. ODF doc: flexible scaling "can not be enabled or disabled
  later on". So a console-created cluster on these racks doesn't know about racks at all [derived].
- **Copies:** every ODF pool is replicated `size` **3** (4 with an arbiter) [OCS `getCephPoolReplicatedSize`];
  `min_size` isn't set, so Ceph uses `size - size/2` = **2** [CEPH `src/common/config.h`; derived].
  "the minimum number of active replicas ... required for PGs to be active and thus for I/O operations to
  proceed" [CEPH pools.rst].
- **Monitors:** 3 mons spread across failure domains (`DefaultMonCount = 3`, topology spread maxSkew 1)
  [OCS placement]; Ceph needs "a majority (more than one-half)" of them.

## 2. Timers and thresholds (Ceph defaults; ODF/Rook don't change them except where noted)

| What | Value | Option / source |
|---|---|---|
| Peer heartbeat grace | 20 s (pings < every 6 s); reports from 2 OSDs on different hosts | `osd_heartbeat_grace`, `mon_osd_min_down_reporters`, `mon_osd_reporter_subtree_level` = host |
| Crashed OSD | marked down right away ("crashed OSDs are marked down immediately by connected peers and MONs") | `osd_fast_fail_on_connection_refused` = true |
| Down → out | **600 s** (10 min), checked every 5 s | `mon_osd_down_out_interval` = `10_min` |
| No auto-out if a whole subtree of this size is down | **rack** | `mon_osd_down_out_subtree_limit` = `rack` |
| No auto-out if fewer than this share of OSDs are in | 0.75 | `mon_osd_min_in_ratio` |
| Recovery throttles | 1 backfill per OSD, 10 active recoveries per SSD OSD (mClock `balanced`) | `osd_max_backfills`, `osd_recovery_max_active_ssd` |
| ODF full ratios | **nearfull 0.75, backfillfull 0.80, full 0.85** (Ceph's own defaults are 0.85/0.90/0.95) | OCS `cephcluster.go`; Rook `ceph osd set-full-ratio` etc. |
| Slow op | 30 s | `osd_op_complaint_time` |
| "stuck" | 60 s | `mon_pg_stuck_threshold` |

- **Auto-out rules [derived from `OSDMonitor::tick` / `OSDMap::containing_subtree_is_down`]:** a down OSD
  is marked out after 600 s — unless `noout` is set (cluster flag, per-OSD, CRUSH bucket or device class), or
  its whole rack (or anything larger) is down. A whole **host** down while its rack has other up OSDs **is**
  marked out after 600 s. Log: `Marking osd.N out (has been down for N seconds)`.
- **Cluster log when an OSD fails:** `osd.N failed (<loc>) (connection refused reported by osd.M)` (crash) or
  `osd.N failed (<loc>) (2 reporters from different host after <t> >= grace <g>)` (heartbeats).
  Whether a dead disk always crashes the OSD daemon is **UNCONFIRMED**; the ODF doc says the OSD pod goes to
  `CrashLoopBackOff` when the device is removed — the lesson uses the crash path.
- **What Rook does on a plain disk failure:** nothing special — no `noout`; Ceph's 600 s applies [derived from
  ROOK `clusterdisruption/osd.go`]. Rook sets `noout` only for **node drains** (see §5).

## 3. What happens to the data [derived from CEPH `PeeringState`, CRUSH rules]

- Each placement group (PG) keeps 3 copies, one per rack.
- **One disk lost:** affected PGs keep 2 copies → `active+undersized+degraded` → **client I/O continues**. While
  the OSD is down but still in, nothing moves. After 600 s it's marked out and CRUSH picks another OSD **in the
  same rack** → `active+undersized+degraded+remapped+backfill_wait` → `...+backfilling` → `active+clean`. The
  rack's remaining OSDs take its data — watch nearfull.
- **One whole host lost** (its rack still has another host): after 600 s its OSDs are out and the rack's other
  host takes its share — on this cluster that doubles the survivor's usage [derived].
- **One whole rack lost:** PGs `active+undersized+degraded`, I/O continues; no auto-out (subtree limit), and no
  re-replication is possible anyway (no 4th rack). 1 of 3 mons down.
- **A second failure in another rack while degraded:** PGs that had a copy on both lost OSDs drop to 1 copy <
  min_size 2 → `undersized+degraded+peered` → **I/O to them blocks**; recovery may still run below min_size
  (`osd_allow_recovery_below_min_size` = true).
- **Two racks lost:** I/O blocks and mons lose quorum (2 of 3 down) → `ceph` commands hang. Don't show live
  `ceph` output in that state.
- **Failure domain `host` + a rack lost:** a PG's 3 copies are on 3 different hosts, which may share racks; PGs
  with 2 or 3 copies in the lost rack fall below min_size → blocked; with 3 copies there, they're `down`.

## 4. PG states and health checks (verbatim)

PG state words [CEPH `doc/rados/operations/pg-states.rst`]: `active` ("Ceph will process requests to the
placement group."), `clean`, `degraded`, `undersized` ("fewer copies than the configured pool replication
level."), `peered` ("has peered, but cannot serve client IO due to not having enough copies to reach the
pool's configured min_size parameter."), `recovering`, `recovery_wait`, `backfilling`, `backfill_wait`,
`backfill_toofull`, `remapped`, `down`, `stale`. `inactive` is a "stuck" category, not a state. States join in a
fixed order (`pg_state_string`): active, clean, recovery_wait, recovering, down, undersized, degraded, remapped,
backfill_wait, backfilling, backfill_toofull, peered … e.g. `active+undersized+degraded+remapped+backfilling`.

Health checks (`ceph health detail` prints `[WRN] CODE: summary` / `[ERR] …` then details indented 4 spaces;
`ceph -s` lists summaries; checks are **sorted by code**):

| Code | Sev | Summary format | Detail format |
|---|---|---|---|
| `OSD_DOWN` | WARN | `1 osds down` (always "osds"; only counts OSDs that are **in** → clears once out) | `osd.7 (root=default,rack=rack-b,host=worker-3) is down` |
| `OSD_HOST_DOWN` | WARN | `1 host (2 osds) down` | `host worker-3 (root=default,rack=rack-b) (2 osds) is down` |
| `OSD_RACK_DOWN` | WARN | `1 rack (4 osds) down` | (same shape) |
| `PG_DEGRADED` | WARN | `Degraded data redundancy: <d>/<c> objects degraded (<%.3f>%), <n> pgs degraded, <m> pgs undersized` (`pg` when 1; "undersized" part only after 60 s) | `pg 1.a is active+undersized+degraded, acting [4,0]` / `pg 1.a is stuck undersized for 2m, current state active+undersized+degraded, last acting [4,0]` |
| `PG_AVAILABILITY` | WARN | `Reduced data availability: <n> pgs inactive` (after 60 s stuck) | `pg 1.a is stuck inactive for 65s, current state undersized+degraded+peered, last acting [4]` |
| `OSD_NEARFULL` | WARN | `<n> nearfull osd(s)` | `osd.N is near full` |
| `OSD_BACKFILLFULL` | WARN | `<n> backfillfull osd(s)` | `osd.N is backfill full` |
| `OSD_FULL` | **ERR** | `<n> full osd(s)` | `osd.N is full` |
| `POOL_NEARFULL` / `POOL_BACKFILLFULL` / `POOL_FULL` | WARN | `<n> pool(s) nearfull` / `… backfillfull` / `<n> pool(s) full` | `pool '<name>' is nearfull` / `pool '<name>' is full (no space)` |
| `OSDMAP_FLAGS` | WARN | `noout flag(s) set` | |
| `OSD_FLAGS` | WARN | `<n> OSDs or CRUSH {nodes, device-classes} have {NOUP,NODOWN,NOIN,NOOUT} flags set` | `rack rack-b has flags noout` |
| `SLOW_OPS` | WARN | `<n> slow ops, oldest one blocked for <s> sec, osd.3 has slow ops` | |
| `MON_DOWN` | WARN | `1/3 mons down, quorum a,b` | `mon.c (rank 2) addr <addrs> is down (out of quorum)` |

Durations print as `Ns` under 120 s, then `Nm`, `h`, `d`. `ceph health` prints one line: `HEALTH_WARN 1 osds
down; Degraded data redundancy: …` (checks joined by `; `).

## 5. Node drains: Rook's PodDisruptionBudgets [ROOK `pkg/operator/ceph/disruption/clusterdisruption`]

- ODF turns on `ManagePodBudgets`. Normally one PDB `rook-ceph-osd` with `maxUnavailable: 1`.
- When OSDs are down and PGs aren't clean, Rook marks one failure domain as "draining" and creates **blocking
  PDBs** `rook-ceph-osd-<type>-<name>` with `maxUnavailable: 0` for every **other** failure domain (e.g.
  `rook-ceph-osd-rack-rack-c`), and deletes the default PDB. Log: `creating temporary blocking pdb %q with
  maxUnavailable=0 for %q failure domain %q`. Drain detection log: `osd %q is down on node %q and a possible
  node drain is detected`.
- For a drained node (unschedulable) Rook sets `ceph osd set-group noout <failure-domain>` for
  `osdMaintenanceTimeout` (default **30 min**) so the drained rack isn't re-replicated while the node reboots.
- When PGs are clean again: `all PGs are active+clean. Restoring default OSD pdb settings` — blocking PDBs go,
  the default PDB returns. Blocking PDBs have no timeout [derived].
- [derived] A disk failure in Rack B makes Rack B the "draining" domain and blocks drains of nodes in Racks A and
  C until recovery finishes → an OpenShift update's worker drain in another rack waits (lesson 1's drain retry
  lines; `MCCDrainError` after an hour if it never clears).
- ODF doc drain command: `oc adm drain <node_name> --force --delete-emptydir-data=true --ignore-daemonsets`.
- Not ODF, but it matters for drains here: the ingress operator gives `router-default` a PDB with
  `maxUnavailable` `50%` (2 replicas → 1 at a time; `25%` from 3 replicas) [openshift/cluster-ingress-operator
  `release-4.22` @ `b90068a5`, `pkg/operator/controller/ingress/poddisruptionbudget.go`].

## 6. Replacing a failed disk (bare metal, local storage) — [ODF-doc replacing_devices.md §6.1]

1. The OSD pod for the dead disk goes `CrashLoopBackOff`: `oc get -n openshift-storage pods -l app=rook-ceph-osd -o wide`
2. `oc -n openshift-storage scale deployment rook-ceph-operator --replicas=0` and
   `oc -n openshift-storage scale deployment ocs-operator --replicas=0`
3. `osd_id_to_remove=7` then `oc scale -n openshift-storage deployment rook-ceph-osd-${osd_id_to_remove} --replicas=0`;
   check `oc get -n openshift-storage pods -l ceph-osd-id=${osd_id_to_remove}`
4. `oc delete -n openshift-storage job ocs-osd-removal-job` (old job, if any), `oc project openshift-storage`, then
   `oc process -n openshift-storage ocs-osd-removal -p FAILED_OSD_IDS=${osd_id_to_remove} FORCE_OSD_REMOVAL=false |oc create -n openshift-storage -f -`
   — doc warning: "Do not process multiple IDs from the same failure domain at once."
5. `oc get pod -l job-name=ocs-osd-removal-job -n openshift-storage` → `Completed`;
   `oc logs -l job-name=ocs-osd-removal-job -n openshift-storage --tail=-1 | egrep -i 'completed removal'` →
   e.g. `2022-05-10 06:50:04.501511 I | cephosd: completed removal of OSD 0` (show the game's own timestamp)
6. `oc get pv -L kubernetes.io/hostname | grep <storageclass-name> | grep Released` → `oc delete pv <pv_name>`
7. Insert the new disk; the Local Storage Operator creates a PV (`oc -n openshift-local-storage describe
   localvolumeset <lvs-name>` shows `Discovered` / `FoundMatch` events)
8. `oc delete -n openshift-storage job ocs-osd-removal-job`, scale `rook-ceph-operator` and `ocs-operator` back
   to `--replicas=1`; a new `rook-ceph-osd-<id>` pod comes up `Running` and its PVC is `Bound`.

- The removal job [OCS `job_templates.go`; ROOK `pkg/daemon/ceph/osd/remove.go`, logger `cephosd`]: template
  `ocs-osd-removal`, job `ocs-osd-removal-job`; `FAILED_OSD_IDS` (required), `FORCE_OSD_REMOVAL` (default
  `false`: if removal could lose data "the OSD will not be removed by default"). Log lines, in order:
  `osd.%d is healthy. It cannot be removed unless it is 'down'` (if still up), `marking osd.%d out`,
  `osd.%d is NOT ok to destroy, retrying in 15s until success` (waits while other copies are missing),
  `removing the OSD deployment`, `removing the OSD PVC %q`, `completed removal of OSD %d`.
- Ceph CLI access: enable the toolbox with
  `oc patch storagecluster ocs-storagecluster -n openshift-storage --type json --patch '[{ "op": "replace", "path": "/spec/enableCephTools", "value": true }]'`,
  then `TOOLS_POD=$(oc get pods -n openshift-storage -l app=rook-ceph-tools -o name)` and
  `oc rsh -n openshift-storage $TOOLS_POD`. (`oc rsh deploy/rook-ceph-tools` is **UNCONFIRMED** — don't use it.)
  The `odf` CLI (`odf ceph <args>`, `odf get health`, `odf purge-osd <ID>`) also exists; it runs inside the
  rook-ceph-operator pod, so it doesn't work while that's scaled to 0 [derived].
- `ceph osd set noout` → `noout is set`; `ceph osd unset noout` → `noout is unset`. noout: "'down' OSDs are not
  automatically being marked `out` after the configured interval".

## 7. Output layouts

`ceph -s` (sections separated by a line containing one space; numbers below are illustrative):
```
  cluster:
    id:     <fsid>
    health: HEALTH_WARN
            1 osds down
            Degraded data redundancy: 600/3600 objects degraded (16.667%), 60 pgs degraded, 92 pgs undersized
 
  services:
    mon: 3 daemons, quorum a,b,c (age 3d) [leader: a]
    mgr: a(active, since 3d), standbys: b
    osd: 12 osds: 11 up (since 45s), 12 in (since 3d)
 
  data:
    pools:   12 pools, 185 pgs
    objects: 1.20k objects, 4.5 GiB
    usage:   14 GiB used, 10 TiB / 10 TiB avail
    pgs:     600/3600 objects degraded (16.667%)
             93 active+clean
             60 active+undersized+degraded
             32 active+undersized
 
  io:
    client:   1.2 KiB/s rd, 85 KiB/s wr, 1 op/s rd, 12 op/s wr
    recovery: 120 MiB/s, 30 objects/s
```
- Rules: `osd:` line gets `; <n> remapped pgs` when PGs are remapped; flags go on the next line indented 9
  spaces (`         flags noout`); `pgs:` starts with `<x>% pgs not active` when any are inactive, then the
  degraded line, then state counts in descending order (continuation indent 13 spaces); `recovery:` is
  `<B>/s, <n> objects/s`; sizes in binary units (KiB, MiB, GiB, TiB). Show the fsid as a placeholder; mds/rgw/
  volumes lines are optional (ODF daemon counts **UNCONFIRMED** — leave them out).
- `ceph osd tree`: columns `ID  CLASS  WEIGHT  TYPE NAME  STATUS  REWEIGHT  PRI-AFF`; 4-space indent per level
  (root → rack → host → osd); STATUS `up`/`down`/`destroyed`; REWEIGHT `1.00000` while in, `0` once out;
  weights `%.5f`.
- `oc get storagecluster -n openshift-storage` → `NAME AGE PHASE EXTERNAL CREATED AT VERSION`, e.g.
  `ocs-storagecluster 57m Ready <timestamp> 4.22.0` (example row from the doc, version updated); phases
  `Ready`, `Progressing`, `Error`, …. Whether PHASE changes on `HEALTH_WARN` is **UNCONFIRMED** — keep `Ready`.
- `oc get cephcluster -n openshift-storage` → `NAME DATADIRHOSTPATH MONCOUNT AGE PHASE MESSAGE HEALTH EXTERNAL FSID`;
  name `ocs-storagecluster-cephcluster`, `/var/lib/rook`, `3`, phase `Ready`, message `Cluster created successfully`,
  HEALTH `HEALTH_OK`/`HEALTH_WARN`/`HEALTH_ERR`.

## 8. Alerts (PrometheusRule `prometheus-ceph-rules`, [OCS `localcephrules.yaml`]; runbooks exist for all below)

| Alert | Fires when | for | Severity | message / description (verbatim) |
|---|---|---|---|---|
| `CephOSDDown` | health check OSD_DOWN present | `5m` | warning | `An OSD has been marked down` / `Ceph OSD(s) is/are down, please check the ceph-osd daemons and take corrective measures. Please see runbook URL for more details` |
| `CephOSDDiskNotResponding` | OSD in and down | `15m` | critical | `Disk not responding` / `Disk device {{ $labels.device }} not responding, on host {{ $labels.host }}.` |
| `CephOSDDiskUnavailable` | OSD out and down | `1m` | critical | `Disk not accessible` / `Disk device {{ $labels.device }} not accessible on host {{ $labels.host }}.` |
| `CephClusterWarningState` | health WARN | `15m` | warning | `Storage cluster is in degraded state` / `Storage cluster is in warning state for more than 15m.` |
| `CephClusterErrorState` | health ERR | `10m` | critical | `Storage cluster is in error state` / `Storage cluster is in error state for more than 10m.` |
| `CephOSDNearFull` | an OSD ≥ 75 % used | `40s` | warning | `Back-end storage device is nearing full.` / `Utilization of storage device {{ $labels.ceph_daemon }} of device_class type {{ $labels.device_class }} has crossed 75% on host {{ $labels.hostname }}. Immediately free up some space or add capacity of type {{ $labels.device_class }}.` |
| `CephOSDCriticallyFull` | an OSD ≥ 80 % | `40s` | critical | `Back-end storage device is critically full.` / (same text, 80%) |
| `CephDataRecoveryTakingTooLong` | undersized PGs | `2h` | warning | `Data recovery is slow` / `Data recovery has been active for too long. Contact Support.` |
| `CephMonQuorumAtRisk` | mons in quorum ≤ floor(n/2)+1 | `15m` | critical | `Storage quorum at risk` / `Storage cluster quorum is low. Contact Support.` |
| `CephNodeDown` | a storage node not Ready | `30s` | critical | `Storage node {{ $labels.node }} went down` / `Storage node {{ $labels.node }} went down. Please check the node immediately.` |

- Also in the file: `CephClusterNearFull` / `CephClusterCriticallyFull` / `CephClusterReadOnly` (cluster at
  0.75 / 0.80 / 0.85), `CephOSDFlapping`, `CephOSDSlowOps`, `CephMonQuorumLost` (5m, critical).
- [derived] A plain disk failure: `CephOSDDown` at 5 min; at 10 min the OSD is out, so `CephOSDDiskNotResponding`
  (needs 15 min "in and down") never fires and `CephOSDDiskUnavailable` fires ~1 min later. `CephClusterWarningState`
  fires only if HEALTH_WARN lasts 15 min.

## 9. Lesson settings (examples, not Red Hat figures)

- Disks: 2 × "3.84 TB NVMe" per storage node (≈ 3.49 TiB each in Ceph), 12 OSDs, ≈ 42 TiB raw / ≈ 14 TiB usable.
- Data: ≈ 45 % used at the start (scenario 7 starts at ≈ 68 %).
- Recovery speed: e.g. 400 MiB/s cluster-wide → a lost disk's ≈ 1.5 TiB backfills in about an hour of sim time.
- Physical disk swap ≈ 15 min (datacenter technician).
