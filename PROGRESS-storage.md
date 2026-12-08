# Lesson 8: When a Disk Dies — OpenShift Data Foundation (Ceph) Progress (`agy/storage`)

Implements Lesson 8 (`storage-disk-failure`, "When a Disk Dies (OpenShift Data Foundation)") from `docs/lessons/storage-disk-failure.md` and `docs/openshift-storage-facts.md` on branch `agy/storage`:
- Platform-neutral storage placement, PG state machine, recovery/backfill throttling, and capacity/full-ratio engine (`src/core/storage.ts`).
- OpenShift Data Foundation 4.22 / Ceph module (`src/platforms/openshift/storage/`) with exact ODF full ratios (`0.75` / `0.80` / `0.85`), 600 s down→out timer with `noout` and rack-subtree exceptions, canonical PG state ordering, sorted health checks, verbatim `ceph` / `oc` / job-log outputs, PrometheusRule `prometheus-ceph-rules` alerts (including non-firing rules), Rook `ManagePodBudgets` blocking PDBs + 30 min bucket `noout`, and all 8 scenarios in Walkthrough and Challenge modes.
- Platform-neutral Storage overlay UI panel, `storageBlocked` workload badges, `"storage"` camera preset button, 3D server front drive bays with live LEDs/fill bars, cable-routed recovery traffic, `noout` / `DRAIN BLOCKED` / copy-count 3D overlays, and custom `"storage"` catalog artwork + `"Storage"` filter chip.
- Zero edits to `src/core/contracts.ts`, no runtime dependencies or external network calls, Lessons 1–7 step-by-step invariance preserved, and `dist/index.html` verified as a single self-contained offline HTML bundle.

## Done

### 1. Core Storage Engine, ODF/Ceph Platform Module & Lesson 8 (`src/core/storage.ts`, `src/platforms/openshift/storage/`, `src/lessons/storage-disk-failure/`, `src/lessons/index.ts`)
- **Platform-neutral storage engine (`src/core/storage.ts`, `src/core/storage.test.ts`)**:
  - Deterministic CRUSH-like placement using weighted Rendezvous hashing (`selectCrushOsds`) with one copy per failure domain (`rack` / `host` / `zone`) and a same-domain byte-balance pass (analogous to Ceph's `upmap` balancer): taking an OSD `out` only remaps its PGs to surviving OSDs inside the same failure domain (never cross-domain).
  - Canonical Ceph `pg_state_string` ordering (`CANONICAL_PG_STATE_ORDER`: `active`, `clean`, `recovery_wait`, `recovering`, `down`, `undersized`, `degraded`, `remapped`, `backfill_wait`, `backfilling`, `backfill_toofull`, `peered`, `stale`).
  - OSD down→out timer (`600 s`, checked every `5 s`) enforcing `noout` (cluster, CRUSH bucket, and per-OSD), `mon_osd_down_out_subtree_limit = rack` (never auto-outs an entire rack), and `mon_osd_min_in_ratio = 0.75`; returning OSDs mark back `in` unless `noin` is set.
  - Throttled backfill (`osd_max_backfills = 1` per OSD), SSD delta recovery (`osd_recovery_max_active_ssd = 10`), `backfill_toofull` stall at `ratios.backfillfull`, write freeze at `ratios.full`, and `StorageRecoveryFlow` node-to-node traffic aggregation.
- **ODF 4.22 / Ceph behavior, formatters, alerts & Rook PDBs (`src/platforms/openshift/storage/`)**:
  - `outputFormatters.ts`: verbatim `ceph -s` (single-space section separators, `<fsid>` placeholder, 9-space flags indent, 13-space `pgs:` continuation indent, binary units, no Ceph version strings or unconfirmed `mds`/`rgw`/`volumes` lines), `ceph health`, `ceph health detail` (sorted strictly by code), `ceph osd tree` (with and without racks, `%.5f` weights, `1.00000` vs `0` reweight), `oc get storagecluster`, `oc get cephcluster`, cluster logs, `ocs-osd-removal` job logs, Rook PDB logs, and `#`-commented notes where exact `oc` stdout is not quoted in facts.
  - `alerts.ts`: `prometheus-ceph-rules` evaluator matching `docs/openshift-storage-facts.md` §8 (`CephOSDDown` 5m, `CephOSDDiskNotResponding` 15m in+down — never fires on a plain disk failure, `CephOSDDiskUnavailable` 1m out+down, `CephClusterWarningState` 15m, `CephClusterErrorState` 10m, `CephOSDNearFull` 40s ≥75%, `CephOSDCriticallyFull` 40s ≥80%, `CephClusterReadOnly` at 85%, `CephDataRecoveryTakingTooLong` 2h, `CephMonQuorumAtRisk` 15m, `CephNodeDown` 30s).
  - `rookPdb.ts`: Rook `ManagePodBudgets` controller creating `rook-ceph-osd-<type>-<name>` blocking PDBs (`maxUnavailable=0`) for other failure domains when OSDs are down/PGs unclean, setting `ceph osd set-group noout <domain>` (`osdMaintenanceTimeout` 30 min) only on node drains (never plain disk failures), and restoring default `rook-ceph-osd` on `all PGs are active+clean. Restoring default OSD pdb settings`.
- **Lesson 8 cluster, catalog metadata & all 8 scenarios (`src/lessons/storage-disk-failure/`, `src/platforms/openshift/storage/simulation.ts`, `src/lessons/index.ts`)**:
  - Layout: `cp-0..cp-2` + `worker-0,1` in Rack A; `worker-2,3` in Rack B; `worker-4,5` in Rack C; Lesson 7's switches/routers/cables via `withRackNetwork`; 12 × `3.84 TB NVMe` (`3.49 TiB` each in Ceph) data disks → `osd.0`–`osd.11`; 3 monitors `a,b,c` on `worker-0`, `worker-2`, `worker-4`; 12 pools / 185 PGs; PV-backed workloads (`postgres`, `orders-db`, `image-registry`, `prometheus-k8s`) setting `WorkloadState.storageBlocked = true` (`availableReplicas = 0`) when any owned PG drops below `min_size` or hits `OSD_FULL`.
  - Node and rack outages driven through Lesson 7's `KubernetesNodeLifecycleController`; Scenario 8 composes Lesson 1's `mco.ts`/`operators.ts` helpers (`4.22.0 → 4.22.24`) without touching `src/platforms/openshift/simulation.ts`.
  - **All 8 scenarios (Walkthrough + Challenge modes, scoring with unavoidable-window exemption for Scenarios 4, 6, and 7, and per-incident debrief)**:
    1. `one-disk-dies`: `osd.7` fails → `1 osds down` → `CephOSDDown` at 5 min → auto-out at 10 min → same-rack backfill → `CephOSDDiskUnavailable` (~11 min, never `CephOSDDiskNotResponding`) → `HEALTH_OK`; Challenge traps: reboot `worker-3`, set `noout`.
    2. `replace-disk`: Hands-on terminal + command picker through facts §6 (toolbox via `TOOLS_POD`, `oc get pods`, scale operators + OSD deployment to 0, `ocs-osd-removal` job, delete Released PV, ~15 min physical swap `failed → removed → new`, LSO `Discovered`/`FoundMatch`, scale operators back to 1); wrong-pick traps show real job log rejections (`osd.6 is healthy...`, `osd.7 is NOT ok to destroy...`, and no new OSD if operators stay at 0).
    3. `whole-server-fails`: `worker-3` motherboard fails (2 OSDs); Challenge decision at min 2 (`ceph osd set noout` for 40-min swap vs letting Ceph auto-out and push `worker-2` past 75% `CephOSDNearFull` / 80% `CephOSDCriticallyFull` / `backfill_toofull`).
    4. `whole-rack-dark`: Rack C power loss (4 OSDs + `mon.c`); apps keep serving on 2 copies, rack subtree limit prevents auto-out past 10 min, `CephMonQuorumAtRisk` at 15 min, returns cleanly at ~20 min; Challenge trap: manually marking Rack C out.
    5. `second-failure-degraded`: `worker-4` (Rack C) reboots while `osd.7` (Rack B) is degraded → shared PGs drop to 1 copy (`undersized+degraded+peered`), freezing `postgres` and `orders-db` (`storageBlocked`), `SLOW_OPS` at 30 s, `PG_AVAILABILITY` at 60 s; Challenge: hold maintenance until `HEALTH_OK`.
    6. `console-default-host`: `flexibleScaling: true` → `status.failureDomain: host` (`ceph osd tree` without racks); Rack C outage freezes volumes; Challenge trap: patching `flexibleScaling: false` in place.
    7. `running-out-of-room`: Starts ~68% full → `osd.1` fails → 75% `nearfull` → 80% `backfill_toofull` stall → ongoing writes hit 85% `OSD_FULL` (`HEALTH_ERR`, `CephClusterReadOnly`, writes blocked); Challenge: add one disk per rack vs marking full OSDs out / waiting.
    8. `update-meets-ceph`: OpenShift `4.22.0 → 4.22.24` update; draining `worker-0` sets `rack-a` bucket `noout` and creates `rook-ceph-osd-rack-rack-b` / `-rack-c` blocking PDBs holding `worker-2`'s drain (real MCO retry line) until `all PGs are active+clean`; Challenge traps: raise `maxUnavailable` to 3, delete Rook's blocking PDB (two racks down → I/O blocks).

### 2. Platform-Neutral Storage Overlay UI (`src/ui/`)
- `src/ui/storagePanel.ts`, `viewModel.ts`, `index.ts`, `icons.ts`, `styles.css`, `viewModel.test.ts`, `ui.test.ts`:
  - Storage panel (shown only when `snapshot.storage` is present; hidden for Lessons 1–7): health badge (`HEALTH_OK`/`HEALTH_WARN`/`HEALTH_ERR`), sorted expandable health checks, cluster usage bar with dynamic markers read from `snapshot.storage.ratios`, PG state bar & degraded objects indicator, recovery rate/flows readout, cluster & CRUSH bucket flags (`noout`, `rack-a: noout`), monitors quorum line, and OSD/disk table (`osd.N`, host/rack, status, in/out, fill bar, PG count, disk health).
  - Workloads panel displays `storageBlocked` ("I/O blocked" / frozen badge) while keeping running pods visible.
  - `"Storage"` camera preset button (hidden for Lessons 1–7), network cable overlay defaulted ON when `snapshot.storage` is present, and Lesson 3 terminal / command picker + `disk-status`/`osd-status` event formatting reused cleanly.

### 3. Platform-Neutral 3D Scene Visuals (`src/scene/`)
- `src/scene/storage.ts`, `layout.ts`, `animation.ts`, `textures.ts`, `sceneController.ts`, `storage.test.ts`, `layout.test.ts`:
  - Per-server front drive bays per `DiskLayout` with animated disk LEDs, fill bars driven by `snapshot.storage.ratios`, hover tooltips, and distinct `ok` / `failed` / `removed` (empty dark recess) / `new` (blue ready pulse) looks.
  - Cable-routed recovery traffic beads along Lesson 7's links (same-rack via rack leaf, cross-rack via spines, scaled by PG count and playback speed).
  - Cluster and per-rack `NOOUT` badges, per-rack OSD summary pills, overhead copy-count banner (`3/3 HEALTHY` / `2/3 DEGRADED` / `1/3 I/O BLOCKED` / `FULL`), `DRAIN BLOCKED` lock badge with generic PDB extraction (zero platform-specific strings), frosted `storageBlocked` pods with `"I/O BLOCKED"` shelf badges, and `"storage"` camera preset framing all 6 storage workers and overhead storage HUD cleanly at both 1920×1080 and 1600×900.
  - Zero visual changes when `datacenter.disks` and `snapshot.storage` are absent (Lessons 1–7).

### 4. Catalog Artwork & Filter Chip (`src/ui/art/`, `src/ui/catalog/`)
- `src/ui/art/{primitives,scenes,index,gallery,art.test}.ts` and `src/ui/catalog/{model,model.test}.ts`:
  - Custom inline SVG `"storage"` activity artwork across all 4 platform families (drive bays, protruding failed disk with fault marker, rebuilding cyan bays, overhead 3-copy shards, luminous cross-rack rebuild arcs, and geometric 3-copy status pill), replacing the `case "storage"` TODO fallback.
  - Added `{ id: "storage", label: "Storage" }` to `ACTIVITY_CHIPS` in `src/ui/catalog/model.ts`.

## How to See It

- **Dev server**:
  ```bash
  npm run dev
  ```
- **Typecheck, full test suite, offline single-file build & check**:
  ```bash
  npm run typecheck && npm test && npm run build && npm run check:offline
  ```
  Then open `dist/index.html` directly via `file://` (single self-contained offline HTML file, zero network requests).
- **In the app**:
  - Filter the catalog with the **"Storage"** chip or click **"When a Disk Dies (OpenShift Data Foundation)"**.
  - Pick any scenario **`1`–`8`** and run **Watch the walkthrough** (`Space`, `→`, `1×`/`10×`/`60×`/`300×`, `R`, `C`, `F`) or **Take the challenge** (scored with debrief).
  - Click the **"Storage"** camera preset button to frame all 6 storage workers' front drive bays, copy-count banner, and rack OSD pills, and toggle **"Network"** (`N`) to inspect recovery traffic along the cables.

## Verification

- **Typecheck, Tests & Offline Build**:
  - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors).
  - `npm test` (`vitest run`): **PASS** — **24/24 test files, 285/285 tests** (including 7 core storage tests, 12 Lesson 8 scenario/formatter/trap tests, 4 registry/isolation tests, 55 UI tests, 77 scene tests, 13 art/catalog tests, and full Lessons 1–7 invariance tests).
  - `npm run build` & `npm run check:offline`: **PASS** — single self-contained `dist/index.html` (~1,910 KiB, 0 external requests).
- **Facts Audit (`facts-verifier`, #12 → #15)**:
  - **0 open findings** after 7 findings were fixed and re-verified clean (#13 `@sim`: `#`-marked `CephClusterReadOnly` note, Scenario 2 `egrep` output separation, `CephNodeDown` 30s-after-NotReady wording, `[derived]` "about"/"roughly" wording, `PG_DEGRADED` `lastActing`, omitted unquoted `POOL_BACKFILLFULL` detail, omitted empty `io:` on `OSD_FULL`; #14 `@scene`: dynamic `snapshot.storage.ratios` in rack pill and platform-neutral PDB regexes).
- **Live Browser Play-Testing (`play-tester`, #18/#19 → #23)**:
  - **0 open findings** against `file://.../dist/index.html` in Chrome + WebGL at **1920×1080** and **1600×900** (0 console errors, 0 page errors, 0 external network requests) after fixing 3 pass-1 findings (#20 `@sim`: Scenario 7 optimal Challenge score 100/100; #21 `@scene`: `"storage"` camera framing & overhead banner placement + `worker-2` `DRAIN BLOCKED` badge overlap).
  - Verified catalog card + `"Storage"` filter, all 8 Walkthrough scenarios to completion, all 8 Challenge scenarios (100/100 optimal runs + every trap), and Lessons 1–7 happy-path regression checks.

### Screenshots (`docs/screenshots/storage/`)

| File | Description |
|---|---|
| `docs/screenshots/storage/01-catalog-storage.png` | Title catalog filtered to Storage with Lesson 8's custom SVG artwork |
| `docs/screenshots/storage/02-healthy-storage-view.png` | Healthy ODF cluster in the `"Storage"` camera preset with Storage panel and 12 drive bays |
| `docs/screenshots/storage/03-disk-failed-backfill.png` | Scenario 1: failed `osd.7` auto-out with active same-rack backfill and recovery cable traffic |
| `docs/screenshots/storage/04-rack-outage-io-blocked.png` | Scenario 5: second failure drops shared PGs to `peered`, freezing `postgres` and `orders-db` (`I/O BLOCKED`) |
| `docs/screenshots/storage/05-nearfull-backfill-toofull.png` | Scenario 7: 80% `backfill_toofull` and 85% `OSD_FULL` (`HEALTH_ERR`) capacity ceiling |
| `docs/screenshots/storage/06-drain-blocked-rook-pdb.png` | Scenario 8: OpenShift update with `rack-a` `noout` and `worker-2` `DRAIN BLOCKED` Rook PDB lock |
| `docs/screenshots/storage/07-challenge-debrief.png` | Challenge mode debrief screen showing score, workload SLOs, timeline, and alerts summary |

## Open Questions

- **`CephClusterReadOnly` verbatim text & `for` duration**: `docs/openshift-storage-facts.md` §8 confirms the alert name and 85% trigger but does not quote its exact summary/description text or `for` duration; it is rendered with a `#`-marked note (`# alert text not quoted in facts (85% full threshold reached; writes blocked)`). Note also that §8 lists `CephClusterReadOnly` as a cluster-level 0.85 alert, whereas Lesson 8 Scenario 7 triggers it when Rack A's OSDs reach 85% (`OSD_FULL`) and halt cluster writes.
- **`POOL_BACKFILLFULL` detail line**: facts §4 quotes `pool '<name>' is nearfull` and `pool '<name>' is full (no space)` but does not explicitly quote the `POOL_BACKFILLFULL` detail format; the verified summary (`<n> pool(s) backfillfull`) is shown and the detail line is omitted.
- **Unquoted `oc` stdout formats in Scenario 2**: exact stdout layouts for `oc get pods -l app=rook-ceph-osd -o wide`, `oc get pv ... | grep Released`, `oc delete pv`, and `oc describe localvolumeset` are not quoted verbatim in facts §6, so `#` comment lines are emitted preserving the verified state/event tokens (`CrashLoopBackOff`, `Running`, `Completed`, `Bound`, `Released`, `Discovered`, `FoundMatch`).
- **`art-gallery.html` static section heading**: `art-gallery.html` still displays `4 × 6 = 24` in a static heading (outside the artist's owned files), while `src/ui/art/gallery.ts` renders all 28 cells (4 platforms × 7 activities including `storage`) cleanly.

## Contract Change Requests

None — `src/core/contracts.ts` was **NOT modified** on `agy/storage`. All existing storage fields (`DiskLayout`, `ClusterSpec.disks`, `snapshot.datacenter.disks`, `StorageClusterState`, `StorageHealthCheck`, `OsdState`, `DiskState`, `StorageRecoveryFlow`, `WorkloadState.storageBlocked`, `disk-status`/`osd-status` events, `CameraPreset` `"storage"`, and `LessonActivity` `"storage"`) satisfied Lesson 8 cleanly without changes.
