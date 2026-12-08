# Swarm task: build lesson 8 (When a disk dies — OpenShift Data Foundation / Ceph on the racks)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/storage`, on branch `agy/storage`.
  Everything this swarm produces must end up committed on `agy/storage` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`) or any other
  worktree. Do not push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/storage` and merge their commits
  back into `agy/storage` in the folder above before finishing.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay one fully
  offline HTML file.

## Read first (all in that folder)

`SPEC.md`, `AGENTS.md`, `docs/lessons/storage-disk-failure.md` (the lesson design),
`docs/openshift-storage-facts.md` (the ONLY source of truth for ODF/Ceph behavior, timers, thresholds,
PG states, health checks, alerts, commands and every quoted string), `docs/openshift-network-facts.md` and
`docs/lessons/network-maintenance.md` (lesson 7: reuse its node lifecycle controller, network gear and cable
overlay), `docs/openshift-upgrade-facts.md` (lesson 1's update and drain, for scenario 8),
`docs/catalog-design.md` (the title-screen catalog: lesson 8 needs `catalog` data and an artwork activity),
`src/core/contracts.ts` (it already has `DiskLayout`, `ClusterSpec.disks`, `snapshot.datacenter.disks`,
`snapshot.storage` / `StorageClusterState` with OSDs, disks, monitors, PG states, health checks, usage,
ratios, flags and recovery flows, `WorkloadState.storageBlocked`, the `disk-status` / `osd-status` events and
the `"storage"` camera preset), `src/platforms/README.md`, lesson 1's OpenShift module, lesson 7's
`src/platforms/kubernetes/nodeLifecycle.ts` and `src/platforms/openshift/network/`, lesson 3's terminal and
command picker, `src/ui/catalog/` and `src/ui/art/`, and the `PROGRESS-*.md` files. **Do not edit
`src/core/contracts.ts`**; write any needed change under "Contract change requests" in PROGRESS-storage.md.

Lessons 1–7 must keep behaving exactly as they do now (same snapshots step by step, same events and scores).

**Terminal output rule:** every line shown as real `oc`, `ceph`, job-log, cluster-log or alert output must be
copied from the facts files (filled-in formats are fine: `1 osds down`, `osd.7 (root=default,rack=rack-b,host=worker-3) is down`).
If the facts file doesn't have a line you need, don't paraphrase one — show no output, or a clearly-marked `#`
comment, and list it under open questions. **[derived]** facts are fine to simulate but captions say "about";
**UNCONFIRMED** items are never shown. No vendor names, logos, real hostnames, IPs or MAC addresses; show the
Ceph fsid as a placeholder.

## Suggested split (coordinator decides the final shape)

1. **sim** — owns lesson 8: `src/lessons/storage-disk-failure/` (cluster with the lesson's own rack layout,
   disks, workloads with volumes, `catalog` data), the lesson entry in `src/lessons/index.ts`, and the storage
   model (e.g. a platform-neutral `src/core/storage.ts` for placement/PG/recovery math plus
   `src/platforms/openshift/storage/` for ODF/Ceph behavior and output). Builds: CRUSH-like placement with one
   copy per failure domain; OSD down/out timers with the noout and rack-subtree exceptions; PG state strings in
   Ceph's order; backfill within the same failure domain with the throttle and `backfill_toofull`; full
   thresholds; health checks, `ceph -s`, `ceph health detail`, `ceph osd tree`, `oc get cephcluster/
   storagecluster`; alerts exactly per facts §8 including when they don't fire; Rook's PDB/noout logic wired into
   lesson 1's drain; node/rack outages through lesson 7's node lifecycle controller; the disk replacement
   procedure and removal-job log; `storageBlocked` for workloads whose PGs fall below min_size; all eight
   scenarios in walkthrough and challenge modes; scoring and debrief; vitest tests for the timeline numbers.
2. **ui** — owns `src/ui/` (except catalog/art internals beyond what lesson 8 needs): the Storage panel (health
   and checks, OSD table, PG state bar, usage vs 75/80/85 %, recovery rate, flags, mons), `storageBlocked` in the
   workloads panel, the `"storage"` camera button, terminal reuse. Platform-neutral, driven by
   `snapshot.storage`. Tests.
3. **scene** — owns `src/scene/`: drive bays with disk LEDs and fill bars on the workers, failed/removed/new disk
   looks, recovery traffic along lesson 7's cables, `noout` tags, drain-blocked lock, frozen look for blocked
   workloads, copy-count indicator, `"storage"` camera preset. 60 fps at 1920x1080 on integrated graphics.
   Lessons 1–7 visuals unchanged.
4. **artist** — owns the `storage` activity's artwork in `src/ui/art/` (motif: drive bays, a failed disk,
   copies rebuilding across racks) for lesson 8's catalog card, replacing the temporary fallback in
   `composeSceneSvg` (`case "storage": // TODO(lesson 8 artist)`), and adds a "Storage" chip to
   `ACTIVITY_CHIPS` in `src/ui/catalog/model.ts`. `LessonActivity` already includes `"storage"`. Match the
   existing style; no vendor logos.
5. **facts-verifier** (reports only) — checks every command, output line, log line, health check, alert,
   default, timer, threshold and order against `docs/openshift-storage-facts.md`; flags paraphrased output,
   Ceph's own 0.85/0.90/0.95 ratios where ODF's 0.75/0.80/0.85 apply, auto-out of a whole rack, backfill across
   racks, `CephOSDDiskNotResponding` firing for a plain disk failure, `oc rsh deploy/rook-ceph-tools`, Ceph
   version strings, and anything marked UNCONFIRMED.
6. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900, opens lesson
   8 from the catalog, plays all walkthrough scenarios to completion and every challenge trap, replays lessons
   1–7 happy paths, and reports console errors, unreadable text, broken controls, cluttered views or regressions.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the storage folder;
  `dist/index.html` is still one offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/storage`, and `PROGRESS-storage.md` lists what was built, how to see it,
  verifier results, screenshots (save under `docs/screenshots/storage/`), open questions and any contract
  change requests.
- Then post `[done]` and stop.
