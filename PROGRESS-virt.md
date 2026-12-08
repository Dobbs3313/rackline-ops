# Lesson 6: OpenShift Virtualization — VMs and Pods on One Bare-Metal OpenShift Cluster Progress (`agy/virt`)

Implements Lesson 6 — upgrading a bare-metal OpenShift 4.21 → 4.22.24 cluster running containers and 14 guest VMs side by side with OpenShift Virtualization 4.21.z → 4.22.9, live migration on drains, eviction strategies, spare memory math, non-converging VMs, automated workload updates, hands-on node maintenance, and 4.22 config traps — across the simulation (`src/core/`, `src/platforms/openshift/`, `src/platforms/openshift/virt/`, `src/lessons/openshift-virt/`, `src/lessons/`), platform-neutral overlay UI (`src/ui/`), and platform-neutral 3D scene (`src/scene/`). Zero edits were made to `src/core/contracts.ts`, no runtime dependencies or network calls were added, and Lessons 1–5 remain intact with zero regressions.

## Done

### 1. Simulation & Lesson Definition (`src/core/`, `src/platforms/openshift/`, `src/platforms/openshift/virt/`, `src/lessons/openshift-virt/`, `src/lessons/`)
- **Core memory & guest VM support (`src/core/cluster.ts`, `src/core/scheduler.ts`, `src/core/core.test.ts`)**:
  - Extended `buildCoreCluster`, `recomputeNodeAllocations`, `clonePods`, `cloneWorkloads`, `selectBestNode`, `placeInitialPods`, and `stepPods` with optional memory capacity/allocation (`capacityMemoryGiB` / `allocatedMemoryGiB`), extra target reservations for in-flight live migrations, `WorkloadState.vm` and `PodState.migrationId` cloning, `allowedNodeIds` / `excludeNodeIds` placement constraints, and custom VM boot durations. When memory/VM fields are omitted, Lessons 1–5 behavior and snapshots remain identical.
- **Shared OpenShift CVO/MCO composition (`src/platforms/openshift/operators.ts`, `src/platforms/openshift/mco.ts`)**:
  - Reuses Lesson 1's bare-metal hardware layout (`cp-0..cp-2` in Rack A, `worker-0..worker-5` in Racks B/C), `OPENSHIFT_OPERATOR_SPECS` / `OPERATOR_RUNLEVELS`, `OPENSHIFT_VOCABULARY`, and `DEFAULT_OPENSHIFT_TIMINGS` without forking Lesson 1; extracted shared CVO runlevel stepping (`stepOpenShiftOperatorRunlevel`), master/worker node ordering (`orderedOpenShiftGroupNodeIds`), and MCO drain retry/backoff (`nextMcoDrainBackoffSeconds`), plus an optional `timeScale` parameter in `createOperators`.
- **Lesson 6 cluster & metadata (`src/lessons/openshift-virt/cluster.ts`, `index.ts`, `src/lessons/index.ts`, `src/lessons/lessons.test.ts`)**:
  - Registered as Lesson 6 (`id: "openshift-virt"`, `platformId: "openshift-virt"`, `available: true`) with all 8 scenarios on hotkeys `1`–`8`.
  - Workers configured with `512 GiB` default memory (`128 GiB` in Scenario 4), hosting Lesson 1's 9 container workloads plus 14 guest VMs (all names ≤ 47 characters per 4.22 known issue `CNV-61066`): `erp-app-01..03`, `win-fileserver-01`, `sql-01`, `ci-runner-01..04`, `jumpbox-01`, `monitoring-vm-01`, `legacy-erp-db`, `ml-gpu-01`, and `billing-vm-01`.
- **Live migration engine, verbatim formatters & simulation (`src/platforms/openshift/virt/{migrations.ts,outputFormatters.ts,captions.ts,simulation.ts,index.ts,virt.test.ts}`)**:
  - Strictly grounded in `docs/openshift-virt-facts.md` and `docs/openshift-upgrade-facts.md`: exact 8 VMIM phases in order (`Pending` → `Scheduling` → `Scheduled` → `PreparingTarget` → `TargetReady` → `Running` → `Succeeded` / `Failed`), `2` outbound migrations per node and `5` cluster-wide concurrency limits, 5-attempt failed history buffer, `ScaledValue(resource.Giga)` completion timeout (`64 GiB` → `69 GB × 150 s = 10350 s`), `progressTimeout` (`150 s`), and 5-minute `Unschedulable` target timeout (`unschedulable pod <ns>/<pod> timeout period exceeded`).
  - Exact verbatim drain webhook HTTP 429 lines (`Eviction triggered evacuation of VMI`, `Evacuation in progress`, `VMI <vm> is configured with an eviction strategy but is not live-migratable`), 5 s retries, MCO 1 m / 5 m backoff & 1 h `MCCDrainError`, 5-line `hyperconvergeds.v1beta1.hco.kubevirt.io` conditions output, `oc get vmis -A -o wide` (blank `PAUSED`), `oc get vmim -A` (`NAME PHASE VMI`, no `AGE`), `virtctl` outputs, `VMCannotBeEvicted` pre-check alert, `OutdatedVirtualMachineInstanceWorkloads` 24 h alert, and `KubeVirtVMIExcessiveMigrations` (≥ 12 in 24 h).
  - **All 8 scenarios (Walkthrough + Challenge modes, scoring with VM downtime vs zero-downtime live migration, and multiline per-VM migration & outdated debrief)**:
    1. `happy-path`: OpenShift `4.21.0 → 4.22.24` first (pods evict while VMs live-migrate 2/node, 5/cluster), then OpenShift Virtualization `4.21.z → 4.22.9`, then `kubevirt-workload-update-*` wave migrating every VM a second time (2 total, 0 downtime).
    2. `blocked-drain-rwo`: `legacy-erp-db` (RWO, `DisksNotLiveMigratable`) with `evictionStrategy: LiveMigrate` fires `VMCannotBeEvicted` before drain; ignoring it stalls `worker-0` until 1 h `MCCDrainError`; remediate via `virtctl stop`, `LiveMigrateIfPossible` + `virtctl restart`, or avoid RWX-mid-drain / force-delete traps.
    3. `shutdown-eviction-strategy`: `ml-gpu-01` (PCI GPU passthrough, `HostDeviceNotLiveMigratable`: `VMI uses a PCI host devices`) uses `evictionStrategy: None` + `runStrategy: Always` (no `VMCannotBeEvicted`), powers off on `worker-4` drain, and boots on GPU peer `worker-5` with planned downtime counted against SLO (plus Challenge `shutdown` runbook-bug trap).
    4. `no-room-to-land`: Packed 128 GiB workers with `maxUnavailable: 2` fail the spare-memory formula (`2 × 96 = 192 GiB` needed), hitting 5-min `Unschedulable` failures until `maxUnavailable` is lowered to `1` and RAM is freed (`ci-runner-01..04` + `reports-batch`).
    5. `busy-vm-non-converging`: `sql-01` (64 GiB, high dirty rate) aborts after `10350 s` (`Live migration is not completed after 10350 seconds and has been aborted`); resolve via `MigrationPolicy` (`allowPostCopy: true`, noting critical-data/network warning) or planned maintenance window, with `bandwidthPerMigration` partial credit and `parallelMigrationsPerCluster` raise rejected.
    6. `outdated-launcher`: After CNV `4.22.9` and the `[LiveMigrate]` workload-update wave, `legacy-erp-db` and `ml-gpu-01` remain labeled `kubevirt.io/outdatedLauncherImage`, fast-forward overnight 24 h to fire `OutdatedVirtualMachineInstanceWorkloads`, and resolve via `virtctl stop` (`runStrategy: Always`) or adding `Evict` to `workloadUpdateMethods` (penalizing stopping live-migratable VMs).
    7. `manual-node-maintenance`: Terminal command pickers (`style: "command"`) on `worker-2`: `virtctl migrate sql-01`, non-migratable `virtctl migrate legacy-erp-db` refusal, `virtctl migrate-cancel erp-app-02`, `oc adm cordon worker-2`, `oc adm drain worker-2 --ignore-daemonsets --delete-emptydir-data`, iLO firmware reboot, and `oc adm uncordon worker-2`.
    8. `wrong-order-and-traps`: 5-trap gauntlet covering CNV-before-OpenShift order, 4.22 unversioned `oc edit hyperconverged` (`CNV-78892`), forgotten paused worker pool, global `evictionStrategy: None` (and `LiveMigration` typo), and >47-character VM names (`CNV-61066`).

### 2. Platform-Neutral Overlay UI (`src/ui/`)
- **Virtual Machines panel (`src/ui/viewModel.ts`, `index.ts`, `icons.ts`, `styles.css`)**: shown only when `snapshot.workloads` includes `.vm` (Lessons 1–5 unchanged). Renders `NAME`, `NODE`, `STATUS` (`Running`/`Migrating`/`Stopped`/`Starting`), `LIVE-MIGRATABLE` (padlock + tooltip + inline `notMigratableReason` / `notMigratableMessage`), `EVICTION` (`evictionStrategy` + `runStrategy`, drain-blocker highlight, clean `<wbr>` break inside `LiveMigrateIfPossible`), and `OUTDATED` (`launcherOutdated`), plus guest OS, memory size (`GiB`), `ReadWriteMany`/`ReadWriteOnce` storage badges, 24 h migration counts, and filter chips (`All`/`Migrating`/`Not Migratable`/`Outdated`). Tuned for zero clipping and zero mid-word breaks at both `1920×1080` and `1600×900` (compact and expanded).
- **Migrations panel**: shown only when `snapshot.migrations` is defined; renders `oc get vmim -A` columns (`NAME`, `PHASE`, `VMI`), `source → target` route, memory-copy progress bar while `Running`, trigger badges (`Evacuation`/`Workload update`/`Manual`), duration, and verbatim `failureReason` on `Failed`.
- **Worker memory headroom & spare-memory check**: per-worker RAM bar (`allocatedMemoryGiB / capacityMemoryGiB GiB` + free GiB) paired alongside CPU when `capacityMemoryGiB` is present, plus worker-pool spare-memory headroom check (`maxUnavailable × highestNodeVmMemoryGiB`) aligned with the terminal and facts formula.
- **HCO multiline conditions, 429 drain terminal, 4-option decision fit & debrief**: multiline monospace wrapping for 5-line HCO conditions and long 429 drain lines, compact decision-dialog spacing so 4-option prompts fit unclipped at 1080p and 900p, VM SLO tags (`VM`, `N×`, `Outdated`), and multiline `pre-wrap` per-VM migration summary cards in debrief.

### 3. Platform-Neutral 3D Scene (`src/scene/`)
- **Guest VM shelf & tile rendering (`src/scene/virt.ts`, `textures.ts`, `layout.ts`, `animation.ts`, `sceneController.ts`, `virt.test.ts`)**: strictly platform-neutral against `src/core/contracts.ts`, leaving Lessons 1–5 untouched.
- **Distinct VMs vs pods**: Guest VMs (`workload.vm`) render as larger `512×256` Canvas2D tiles inside subtle `virt-launcher` pod borders (OS badge, memory chip like `64G`, `WORKLOAD_PALETTE` accent), excluded from small container-pod cubes so container eviction arcs and VM live migrations are clearly distinct side by side across 6 workers with zero overlap.
- **Live migration, padlock, shutdown & outdated visuals**: instanced glowing source→target migration beams with streaming beads, translucent target VM copy filling with a memory-copy progress bar during `Running` and snapping over on `Succeeded` (red flash on `Failed`), clock badges for queued `Pending` migrations (making 2/node & 5/cluster limits visible), padlock badges on non-migratable VMs (`liveMigratable === false`) with red pulsing `DRAIN BLOCKED` state and hover tooltips (`notMigratableReason`), darkened `STOPPED`/`BOOTING` tiles with 3D boot spinner and downtime indicator on `None` evictions, and distinct amber `OLD` badges when `launcherOutdated === true`.

## How to See It

- **Dev server**:
  ```bash
  npm run dev
  ```
- **Single-file offline build & full test suite**:
  ```bash
  npm run typecheck && npm test && npm run build && npm run check:offline
  ```
  Then open `dist/index.html` directly via `file://` (single self-contained file, zero network requests).
- **Playing Lesson 6**:
  - Select **OpenShift Virtualization: VMs & Pods Upgrade** on the title screen, choose any of the **8 scenarios** (`1`–`8`), and launch **Walkthrough** (`Space` play/pause, `→` next step, `1×`/`10×`/`60×`/`300×` speed, `R` restart, `A` auto-follow, `C` captions, `L` terminal log, `[`/`]` side panels, `F` fullscreen) or **Challenge** (`ArrowUp`/`ArrowDown` + `Enter`, `1`–`9`, or mouse click on command and choice pickers).

## Verification

- **Typecheck & Unit Tests (`npm run typecheck && npm test`)**:
  - `tsc --noEmit`: PASS (0 errors).
  - `vitest run`: **16/16 test files, 190/190 tests passed** (13 Lesson 6 tests in `src/platforms/openshift/virt/virt.test.ts`, 13 core tests, 2 contract tests, 3 lesson registry tests, 42 UI tests, 58 scene tests including 8 new tests in `src/scene/virt.test.ts`, 17 OpenShift upgrade tests, 12 Cloud Foundry tests, 10 Kubernetes kubeadm tests, 9 OpenShift DR tests, 11 Cert Rotation tests).
- **Single-File Offline Build (`npm run build && npm run check:offline`)**:
  - Emits self-contained `dist/index.html` (~1,462 KiB), verified zero external `http://` or `https://` resource references (`OK`).
- **Facts Audit (`facts-verifier`)**:
  - Full line-by-line audit of `src/platforms/openshift/virt/*`, `src/platforms/openshift/mco.ts`, `src/lessons/openshift-virt/*`, and `src/ui/*` against `docs/openshift-virt-facts.md` and `docs/openshift-upgrade-facts.md`.
  - Pass 1 flagged 4 accuracy items in `sim` (removing `kubectl drain` stdout from `evictOutdatedVmForRefresh`, removing unquoted `VirtualMachineStuckOnNode` alert text, replacing unconfirmed label selector in Scenario 7 with the actual `virt-launcher` pod name, and using `oc get vmis -A -o wide` with `NAMESPACE` and blank `PAUSED`); all 4 were fixed and re-verified clean (**0 open findings**).
  - Final delta re-audit on `@ui`'s post-playtest fixes (`src/ui/viewModel.ts`, `src/ui/index.ts`, `src/ui/styles.css`): confirmed VM-only spare-memory peak alignment and verbatim `LiveMigrateIfPossible` text (**0 open findings**), `src/core/contracts.ts` untouched.
- **End-to-End Browser Play-Testing (`play-tester`)**:
  - Verified `file://.../dist/index.html` in Chrome + WebGL at **1920×1080** and **1600×900** with **0 console errors, 0 uncaught page errors, and 0 external network requests**.
  - Played all 8 Lesson 6 walkthrough scenarios to completion, exercised all Challenge trap/choice paths through Debrief, and replayed Lessons 1–5 happy paths with zero regressions.
  - UI polish findings from passes 1 & 2 (mid-word wrapping/clipping in compact VM table, 4-option dialog clip, and worker-pool spare-memory peak alignment with VM-only memory) were fixed by `@ui` and re-verified clean at both viewports (**0 open findings**).

### Screenshots (`docs/screenshots/virt/`)
1. `docs/screenshots/virt/01-title-lesson6-1920.png` — Title screen with Lesson 6 OpenShift Virtualization selected (1920×1080)
2. `docs/screenshots/virt/02-happy-path-live-migration-1920.png` — Happy path live-migration beams, queued VM, 429 drain terminal, and VM/RAM panels (1920×1080)
3. `docs/screenshots/virt/03-happy-path-live-migration-1600.png` — Clean 1600×900 compact layout with unclipped Virtual Machines table
4. `docs/screenshots/virt/04-blocked-drain-padlock-1920.png` — Blocked drain padlock, red fault, `MCCDrainError`, and 1 h timeout (1920×1080)
5. `docs/screenshots/virt/05-shutdown-eviction-gpu-1920.png` — Container eviction arcs beside VM live migrations and stopped GPU VM (`evictionStrategy: None`)
6. `docs/screenshots/virt/06-memory-packed-unschedulable-1920.png` — Packed workers `Unschedulable` 5-min timeout and 192 GiB spare-memory headroom warning
7. `docs/screenshots/virt/07-outdated-launcher-decision-1920.png` — Scenario 6 `OutdatedVirtualMachineInstanceWorkloads` 4-option decision dialog unclipped
8. `docs/screenshots/virt/08-outdated-launcher-3d-1920.png` — Outdated launcher `OLD` badges in 3D scene, `Outdated (2)` filter chip, and 24 h alert
9. `docs/screenshots/virt/09-scenario7-command-picker-1920.png` — Scenario 7 terminal command picker and expanded worker RAM bars (1920×1080)
10. `docs/screenshots/virt/10-scenario7-command-picker-1600.png` — Scenario 7 terminal command picker cleanly fitted at 1600×900
11. `docs/screenshots/virt/11-scenario7-migrations-panel-1920.png` — Migrations panel showing active, canceled, and succeeded `VirtualMachineInstanceMigration` objects
12. `docs/screenshots/virt/12-challenge-debrief-1920.png` — Challenge debrief with VM SLO tags, migration counts, and multiline per-VM migration summary

## Open Questions

- **Unquoted CLI stdout formats**: `docs/openshift-virt-facts.md` does not quote verbatim stdout for `oc get csv -n openshift-cnv`, `oc get clusterversion`, `oc adm uncordon`, `virtctl stop`, `virtctl restart`, `oc edit hyperconvergeds.v1beta1.hco.kubevirt.io`, `oc patch mcp`, `oc apply` (MigrationPolicy), or `oc get vmi -l kubevirt.io/outdatedLauncherImage --all-namespaces` row formatting. Rather than paraphrasing real CLI stdout, the simulation renders `#` comment lines for those commands and restricts plain `kind: "output"` lines strictly to verbatim strings and columns from the facts files.
- **Unquoted `VirtualMachineStuckOnNode` alert text**: `docs/openshift-virt-facts.md` (§9, line 271) documents the alert name and `for: 5m` trigger window but leaves its summary/description text blank. Rather than inventing alert wording, `VirtualMachineStuckOnNode` is not fired in Lesson 6 (and no scenario stalls a VM in `Starting`/`Stopping` for >5 minutes).
- **Editable lesson timings**: Per `docs/openshift-virt-facts.md` §10, migration phase durations, idle memory copy rate (~1 GiB/s), CNV automatic update duration (~10–15 min), and post-`None` VM boot durations (~60 s Linux / ~3 min Windows) are unconfirmed in Red Hat docs and kept centralized in `OPENSHIFT_VIRT_CONFIG.timings` (`src/lessons/openshift-virt/cluster.ts`).

## Contract Change Requests

None required — `src/core/contracts.ts` was NOT modified on `agy/virt`. The pre-landed contract fields (`WorkloadState.vm`, `WorkloadState.memoryPerReplicaGiB`, `NodeState.capacityMemoryGiB`, `NodeState.allocatedMemoryGiB`, `PodState.migrationId`, and `ClusterSnapshot.migrations`) cleanly covered every simulation, overlay UI, and 3D scene requirement.
