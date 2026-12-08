# Lesson 4: OpenShift 4.22 Disaster Recovery (etcd) Progress (`agy/dr`)

Implements Lesson 4 — backing up etcd, replacing a failed bare-metal control-plane node over Redfish BMC, recovering from quorum loss (`quorum-restore.sh`), and restoring to an earlier cluster state (`cluster-restore.sh`) using verified OpenShift 4.22 procedures — across the simulation (`src/platforms/openshift-dr/`, `src/lessons/openshift-dr/`, `src/lessons/`), platform-neutral overlay UI (`src/ui/`), and platform-neutral 3D scene (`src/scene/`). Zero edits were made to `src/core/contracts.ts`, no runtime dependencies or network calls were added, and Lessons 1–3 remain intact with zero regressions.

## Done

### 1. Simulation & Lesson Definition (`src/platforms/openshift-dr/`, `src/lessons/openshift-dr/`, `src/lessons/`)
- **Lesson 4 cluster & metadata (`src/lessons/openshift-dr/cluster.ts`, `index.ts`)**:
  - Reuses Lesson 1's bare-metal data center topology: 3× 1U Gen11-class control-plane nodes (`cp-0..cp-2`, stacked etcd) in Rack A and 6× 2U Gen11-class workers (`worker-0..worker-5`) in Racks B & C, installer-provisioned bare metal with iLO 6 BMCs (Redfish virtual media requires iLO 6 firmware 1.57+), OpenShift `4.22.24`, etcd `3.6.x`.
  - Workloads: all Lesson 1 workloads plus stateful `orders-db (PV)` (to demonstrate that PersistentVolume contents are never included in etcd snapshots) and post-backup workloads (`promo-worker`, `analytics-api`, and `billing-sync` in Scenario 4) with `WorkloadState.createdAtSimSeconds` so `cluster-restored` rewind visibly removes objects created after the restored snapshot.
  - Registered as Lesson 4 (`id: "openshift-dr"`, `available: true`) in `src/lessons/index.ts` with all 6 scenarios on hotkeys `1`–`6`.
- **OpenShift 4.22 DR simulation engine (`src/platforms/openshift-dr/simulation.ts`, `captions.ts`, `outputFormatters.ts`, `index.ts`, `openshift-dr.test.ts`)**:
  - Strictly follows `docs/openshift-dr-facts.md` (4.22 procedures only; zero pre-4.18 / ≤4.17 steps; zero inverted "cannot retrieve data" wording; zero UNCONFIRMED claims presented as fact; zero invented backup intervals or alert names).
  - Emits `snapshot.datastore` (`etcd` members with `healthy`, `isLeader`, `removed`, `quorum` `"healthy" | "no-tolerance" | "lost"`, and exact `EtcdMembersAvailable` messages), `snapshot.backups` (timeline markers with same-z-stream, first-24h expired-cert, `--force` `__POSSIBLY_DIRTY__`, and on-node vs off-cluster usability rules), per-host terminal `operationLog` (`[admin@workstation ~]$`, `sh-4.4#`, `[core@cp-0..2 ~]$`), real alerts (`KubeNodeNotReady`/`KubeNodeUnreachable` 15m, `etcdMembersDown` 20m, `ClusterOperatorDegraded` 30m; quorum-loss alerts shown strictly as "would fire" in captions), and `{ type: "cluster-restored", at, backupId, removedWorkloadIds }` rewind events.
  - **All 6 scenarios (Walkthrough + Challenge modes with terminal command pickers, extra data-loss scoring weight & debrief)**:
    1. `routine-backup`: `oc get proxy cluster -o yaml`, `oc debug --as-root node/cp-0`, `chroot /host`, `cluster-backup.sh` aborting with exact double-spaced `"Currently the kube-apiserver operator is progressing...  Aborting!"` (`--force` `__POSSIBLY_DIRTY__` trap), waiting for rollout, clean two-file backup (`snapshot_*.db` + `static_kuberesources_*.tar.gz`), and off-cluster copy.
    2. `one-cp-dies`: `cp-1` hardware fault (`2 of 3 members are available, cp-1 is unhealthy`), alerts at 15m/20m/30m, backup first, `etcdctl member remove`, quorum guard off (`useUnsupportedUnsafeNonHANonProductionUnstableEtcd: true`), deleting `openshift-etcd` secrets, BareMetalHost/Machine Redfish re-provisioning (~12m UEFI POST + RHCOS), quorum guard back on (`unsupportedConfigOverrides: null`), verifying `5/5` etcd pods, 3 members, `etcdctl endpoint health --cluster`, and `AllNodesAtLatestRevision`.
    3. `two-cp-die`: `cp-1` & `cp-2` fail while `cp-0` survives with `/var/lib/etcd`; `sudo -E /usr/local/bin/quorum-restore.sh` (no backup required, preserves post-backup workloads), `sudo crictl ps --name '^etcd$'`, recreating `cp-1` & `cp-2` (never `cp-0`), and `oc adm wait-for-stable-cluster` (`All clusteroperators are stable`).
    4. `critical-deletion-restore`: accidental deletion of `payments-api` & `orders-api`; SSH to all three hosts, `disable-etcd.sh` on `cp-1` & `cp-2`, `cluster-restore.sh` on `cp-0` (`SNAPSHOT RESTORE COMPLETED`), cluster rewind restoring deleted apps while removing post-backup workloads via `cluster-restored`, explicit warning that `orders-db` PV data is not in the snapshot, quorum guard toggle + `oc adm wait-for-stable-cluster`, plus Challenge 4h vs 1h backup data-loss trap.
    5. `wrong-backup-traps`: mismatched z-stream (`4.22.20`), first-24h expired-certificate backup, `--force` `__POSSIBLY_DIRTY__` backup, backing up all 3 control-plane hosts mistake, and discarding `static_kuberesources_*.tar.gz` or leaving backups on-node.
    6. `wrong-procedure-traps`: `cluster-restore.sh` when 2-of-3 quorum is intact (heavy data-loss penalty), powering on another control-plane node before replacement completes, forgetting to re-enable quorum guard, and enabling Technology Preview automated backups (`TechPreviewNoUpgrade`) on production.

### 2. Platform-Neutral Overlay UI (`src/ui/`)
- **Quorum meter & datastore member list (`src/ui/viewModel.ts`, `index.ts`, `icons.ts`, `styles.css`)**: renders `datastore.kind`, color+icon+text quorum badge (`3 of 3`, `2 of 3 — no failure tolerance`, `Quorum lost`), segmented member meter bar, `datastore.message`, and member rows (`Leader` crown, `Healthy` / `Unhealthy` / muted struck-through `Removed` states) in the left panel; hidden when `snapshot.datastore` is undefined.
- **Timeline backup markers & rewind banner**: chronological backup chips along the timeline with version, location (on-node vs off-cluster), formatted timestamps (including negative pre-lesson offsets), dimmed unusable state with hover/focus tooltip & accessible `title`/`aria-label` showing `backup.reason`, plus restored-backup highlight and dismissible rewind banner on `cluster-restored`.
- **Per-host SSH terminal sessions & layout polish**: parses `[core@cp-0..2 ~]$`, `[admin@workstation ~]$`, and `sh-4.4#` prompts, displays active-host header pill and clickable host session filter tabs (`All hosts` + per-host tabs) whenever ≥2 hosts are active, and centers `.decision-dialog` cleanly with unclipped options, widened readable backup markers, and scroll-contained challenge debrief tables so all controls fit cleanly at `1920×1080` and `1600×900`.

### 3. Platform-Neutral 3D Scene (`src/scene/`)
- **Datastore member badges (`src/scene/layout.ts`, `textures.ts`, `sceneController.ts`)**: crisp 3D badges under servers matching `snapshot.datastore.members` (`healthy` green check, `unhealthy` red alert pulse, `removed` ghosted strikethrough, `isLeader` gold star + golden server rim highlight) plus rack quorum accent and hover readout; hidden when `snapshot.datastore` is absent.
- **`cluster-restored` rewind & dissolve (`src/scene/animation.ts`, `textures.ts`, `sceneController.ts`)**: right-to-left violet/cyan rewind wave across racks/servers/aisle + `REWINDING TO BACKUP` banner, and dissolving pods for `removedWorkloadIds` with floating camera-facing labels (`<workload> / created after the backup — gone`) readable at 1×–300× speeds.
- **Bare-metal re-provisioning visuals**: distinct BMC power-off / BMC power-on / firmware POST sweep progress bar / OS install re-imaging / cluster join visuals driven purely by `NodeState` fields, leaving Lessons 1–3 visuals unchanged.

## How to See It

- **Dev server**:
  ```bash
  npm run dev
  ```
- **Single-file offline build**:
  ```bash
  npm run typecheck && npm test && npm run build && npm run check:offline
  ```
  Then open `dist/index.html` directly via `file://` (fully self-contained, zero network requests).
- **Playing Lesson 4**:
  - On the title screen, select **OpenShift 4.22 Disaster Recovery (etcd)**, choose any of the **6 scenarios** (`1`–`6`), and start **Walkthrough** (`Space` play/pause, `→` next step, `1×`/`10×`/`60×`/`300×` speed, `R` restart, `A` auto-follow, `C` captions, `L` terminal log, `[`/`]` side panels, `F` fullscreen) or **Challenge** (`ArrowUp`/`ArrowDown` + `Enter`, `1`–`5`, or mouse click on terminal command pickers and operational choices).

## Verification

- **Unit & Integration Tests (`npm run typecheck && npm test`)**:
  - `tsc --noEmit`: passed (0 errors).
  - `vitest run`: **12/12 test files, 130/130 tests passed** (9 OpenShift DR tests covering all 6 scenarios, walkthrough/challenge, traps, rewind, scoring, and facts guardrails; 29 UI tests; 36 scene tests; 3 lesson registry tests; 12 core tests; 2 contract tests; 17 OpenShift upgrade tests; 12 Cloud Foundry tests; 10 Kubernetes kubeadm tests).
- **Single-File Offline Build (`npm run build && npm run check:offline`)**:
  - Emits self-contained `dist/index.html` (~1,123 KiB), verified zero external URLs.
- **Facts Audit (`facts-verifier`)**:
  - Full line-by-line audit of `src/platforms/openshift-dr/*`, `src/lessons/openshift-dr/*`, `src/lessons/*`, `src/ui/*`, and `src/scene/*` against `docs/openshift-dr-facts.md` and `docs/lessons/openshift-dr.md`: **passed with 0 open findings** (4.22-only procedures, zero inverted "cannot retrieve data" phrasing, verified alert names/timings, UNCONFIRMED guardrails honored, verbatim commands/messages verified).
- **End-to-End Browser Play-Testing (`play-tester`)**:
  - Verified `file://.../dist/index.html` in headless Chrome 158 + WebGL at **1920×1080** and **1600×900** with **0 console errors, 0 page errors, and 0 external requests**.
  - Played all Lesson 4 walkthrough scenarios (1–4) to 100%, Lesson 4 challenge traps (5 & 6) through debrief, and Lessons 1–3 happy paths with zero regressions.
  - 3 UI layout findings caught on pass 1 (decision dialog option clipping, backup marker filename/`off-cluster` truncation, debrief action buttons below fold at 1080p) were fixed in `0dcdded` and re-verified clean at both 1920×1080 and 1600×900 (**0 open findings**).

### Screenshots (`docs/screenshots/dr/`, 1920×1080 full window)
1. `docs/screenshots/dr/01-title-screen-lesson4.png` — Title screen with Lesson 4 OpenShift DR selected
2. `docs/screenshots/dr/02-routine-backup-timeline.png` — Routine backup with etcd leader badge and timeline marker
3. `docs/screenshots/dr/03-single-node-reprovisioning.png` — Single control-plane fault and BareMetalHost iLO 6 re-provisioning
4. `docs/screenshots/dr/04-quorum-loss-quorum-restore.png` — Two control-plane failures showing quorum lost state
5. `docs/screenshots/dr/05-cluster-restore-rewind.png` — Cluster restore rewind with post-backup workloads fading out
6. `docs/screenshots/dr/06-challenge-command-picker.png` — Challenge wrong-backup trap picker with unusable backup markers
7. `docs/screenshots/dr/07-challenge-debrief.png` — Challenge debrief showing score, SLOs, and data-loss weighting

## Open Questions

None. Two items explicitly marked `UNCONFIRMED` in `docs/openshift-dr-facts.md` (whether a bare-metal Machine is created automatically after deletion, and whether Prometheus/Alertmanager alerts are delivered while quorum is lost) are intentionally left unasserted (phrased as "the replacement server is re-provisioned and rejoins" and "Alerts that would fire" in captions).

## Contract Change Requests

None — `src/core/contracts.ts` was NOT edited on `agy/dr`. The existing contract additions (`ClusterSnapshot.datastore`, `ClusterSnapshot.backups`, `WorkloadState.createdAtSimSeconds`, and the `cluster-restored` `SimEvent`) covered every simulation, UI, and 3D scene requirement cleanly.
