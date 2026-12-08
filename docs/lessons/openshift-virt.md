# Lesson 6: VMs and pods on one bare-metal OpenShift cluster — upgrading with live migration — design

Source of truth: `docs/openshift-virt-facts.md` (VM, migration, eviction and workload-update
behavior and every quoted string), plus `docs/openshift-upgrade-facts.md` for the OpenShift
update itself (CVO, MCO, reboots, POST, alerts). Builds on lesson 1's bare-metal OpenShift
simulation and scene, and on lesson 3's terminal panel and command picker.

## What the learner walks away knowing

1. On OpenShift Virtualization a VM is a guest running inside a `virt-launcher` pod. When its
   node is drained, a **container pod is evicted and restarted elsewhere, but a VM live-migrates**:
   its memory is copied to another server while it keeps running, then it switches over.
2. What live migration needs (RWX shared storage, spare memory, compatible CPUs, a migratable pod
   network binding) and what makes a VM **not migratable** (RWO disk, GPU/PCI passthrough, …),
   and how to see it before you start (`oc get vmis -o wide` → `LIVE-MIGRATABLE`,
   `VMCannotBeEvicted`).
3. The eviction strategies (`LiveMigrate`, `LiveMigrateIfPossible`, `None`) and which one blocks an
   upgrade.
4. Why drains take longer on VM-dense nodes (2 outbound migrations per node, 5 per cluster), the
   spare-memory rule, and why raising `maxUnavailable` makes it worse, not better.
5. The update order (OpenShift first, then OpenShift Virtualization), and that after the
   OpenShift Virtualization update the VMs are live-migrated **again** to pick up the new
   `virt-launcher` — except the ones that can't migrate, which stay outdated.
6. The commands: `oc get vmim -A`, `virtctl migrate`, `virtctl migrate-cancel`,
   `oc adm drain … --ignore-daemonsets --delete-emptydir-data`, `virtctl stop`/`restart`, and the
   4.22 `hyperconvergeds.v1beta1.hco.kubevirt.io` gotcha.

## Cluster

Lesson 1's hardware and names: `cp-0..cp-2` (1U masters, no VMs) in Rack A, `worker-0..worker-5`
(2U) in Racks B/C. OpenShift 4.21 → 4.22.24 (reuse lesson 1's versions and CVO/MCO behavior),
OpenShift Virtualization 4.21.z → 4.22.9 (show the 4.21 version as "4.21.z" unless the facts file
gets a confirmed number). Give workers a memory capacity (e.g. 512 GiB, configurable) so migration
targets can run out of room.

Workloads: lesson 1's container apps (web-frontend, payments-api, orders-api, catalog,
reports-batch, postgres, router, registry, prometheus) **plus about 14 VMs** spread over the six
workers, all names ≤ 47 characters, e.g.:

- `erp-app-01..03` (RHEL 9, 16 GiB), `win-fileserver-01` (Windows Server 2022, 32 GiB),
  `sql-01` (Windows Server 2022, 64 GiB, busy — high memory dirty rate),
  `ci-runner-01..04` (RHEL 9, 8 GiB), `jumpbox-01` (4 GiB), `monitoring-vm-01` (8 GiB),
  `legacy-erp-db` (32 GiB, **RWO disk** in scenario 2), `ml-gpu-01` (GPU passthrough,
  `evictionStrategy: None`, `runStrategy: Always`, only workers 4 and 5 have GPUs).
- All VMs default to `evictionStrategy: LiveMigrate` (cluster default with ≥ 2 workers) and RWX
  Block disks unless a scenario says otherwise.

## Visuals (new)

- **VMs look different from pods**: a VM is a larger tile on its server's shelf (OS badge, memory
  size), with its small `virt-launcher` pod frame around it; pods stay as today.
- **Live migration**: a migration beam from the source server to the target server; a translucent
  "target" copy of the VM appears on the target (Scheduling → Scheduled → PreparingTarget →
  TargetReady), fills up with a progress bar while `Running` (memory copied), then the VM snaps
  over (Succeeded) and the source copy fades. Failed migrations flash red and the VM stays put.
  At most 2 beams leave one server and 5 run in total — the limit should be visible (queued VMs
  wait with a small clock icon).
- A pod being evicted still arcs over as in lesson 1, so the difference is obvious side by side.
- A VM that is **not migratable** carries a padlock badge with its reason on hover
  (`DisksNotLiveMigratable`, `HostDeviceNotLiveMigratable`); during a drain it pulses red and the
  drain progress shows "blocked by legacy-erp-db".
- A VM that is shut down by its eviction strategy goes dark on the old server and "boots" on the
  new one (boot spinner), with a downtime counter.
- An "outdated launcher" marker on VMs still running the old `virt-launcher` after the
  OpenShift Virtualization update.

## Panels and terminal

- **Virtual machines** panel: NAME, NODE, STATUS (`Running`/`Migrating`/`Stopped`/`Starting`),
  LIVE-MIGRATABLE, EVICTION, OUTDATED — like `oc get vmi -o wide` plus the strategy.
- **Migrations** panel: `oc get vmim -A` style (`NAME PHASE VMI`) plus source → target and
  progress; finished ones stay for a while.
- Memory headroom per worker (bar), and the cluster's spare-memory rule result in pre-checks.
- Terminal panel (lesson 3's) shows the `oc adm drain` output for the node being drained —
  including the exact 429 lines for VMs (`… denied the request: Eviction triggered evacuation of
  VMI "<ns>/<vm>"`, then `Evacuation in progress: …`) — and the admin's commands.

## Phases of the update

1. **Pre-checks**: HCO conditions (`oc get hyperconvergeds.v1beta1.hco.kubevirt.io … -o=jsonpath=…`,
   all five lines), CSV on the current 4.21.z, `oc get vmis -o wide` (any `False`?),
   `VMCannotBeEvicted` firing?, spare memory vs "Product of (Maximum number of nodes that can drain
   in parallel) and (Highest total VM memory request allocations across nodes)", MCPs not paused.
2. **OpenShift 4.21 → 4.22.24**: CVO runlevels (lesson 1, can run faster), master pool and worker
   pool roll as in lesson 1; on each worker the drain evicts pods and live-migrates VMs (limits 2/5),
   then update OS, reboot, POST, uncordon. VMs land on already-updated or not-yet-updated workers
   based on room.
3. **OpenShift Virtualization 4.21 → 4.22.9**: OLM offers it only now (automatic approval in the
   happy path), ~10–15 min, `oc get csv -n openshift-cnv` → `Succeeded`.
4. **Workload update**: every migratable VMI is outdated → `kubevirt-workload-update-*` migrations
   (bounded by `parallelMigrationsPerCluster` − active), so most VMs migrate a second time;
   non-migratable ones stay outdated.
5. **Verify**: `oc get clusterversion`, `oc get csv -n openshift-cnv`,
   `oc get vmi -l kubevirt.io/outdatedLauncherImage --all-namespaces` (empty or the known
   non-migratable ones), `oc get vmim -A`, all VMs `Running`.

## Scenarios

1. **Happy path** — all VMs migratable; watch pods hop and VMs live-migrate on every worker, then
   the second wave of workload-update migrations. Show a per-VM migration count (2 each; the
   excessive-migrations alert needs 12 in 24 h).
2. **A VM that can't move blocks the drain** — `legacy-erp-db` has an RWO disk and `LiveMigrate`.
   `VMCannotBeEvicted` is already firing at pre-check (good players notice). If ignored, the MCO
   drain of its worker loops on `VMI legacy-erp-db is configured with an eviction strategy but is not
   live-migratable`; `Drain failed. Waiting 1 minute then retrying.` … at 1 h `MCCDrainError`, node
   and pool Degraded, the update stalls. Choices: shut the VM down in an agreed window
   (`virtctl stop`, downtime, best when planned before the update), switch it to
   `LiveMigrateIfPossible` or `None` + `runStrategy: Always` and `virtctl restart` (planned
   restart), move its disk to RWX storage (right long-term, too slow mid-update), or
   force-delete the virt-launcher pod (big mistake).
3. **Shut down instead of migrated** — `ml-gpu-01` (GPU passthrough, `HostDeviceNotLiveMigratable`,
   `VMI uses a PCI host devices`) is correctly set to `None` + `runStrategy: Always`: when worker-4
   drains, the VM is evicted, powers off, and boots on worker-5 (the other GPU node) — planned
   downtime counted against its SLO. Teaches the difference between `None`, `LiveMigrateIfPossible`
   and `LiveMigrate`, and what happens if worker-5 is full (it can't start until worker-4 returns).
4. **No room to land** — workers are packed; someone raised the worker pool `maxUnavailable` to 2 to
   "go faster". Two workers drain at once; target pods for big VMs stay `Scheduling`, fail after
   5 min `Unschedulable` (`unschedulable pod <ns>/<pod> timeout period exceeded`) and retry; drains
   stall. Fixes: set `maxUnavailable` back to 1, free memory (stop the non-critical `ci-runner` VMs
   on purpose, scale down batch), then watch migrations go through. Show the spare-memory formula.
5. **The busy VM that won't converge** — `sql-01` (64 GiB, high dirty rate) keeps copying the same
   pages; after `completionTimeoutPerGiB` × size (69 × 150 = 10350 s) it aborts with
   `Live migration is not completed after 10350 seconds and has been aborted`, then retries
   (stalling the drain). Choices: a MigrationPolicy for that VM with `allowPostCopy: true` (works;
   caption the docs' warning about critical data / unstable networks), a short maintenance window
   for the VM, setting a `bandwidthPerMigration` limit (protects the other migrations' bandwidth
   per the docs, but doesn't make this VM converge — partial credit), or raising
   `parallelMigrationsPerCluster` (wrong — the docs say keep it low for heavy workloads).
6. **Left behind on the old launcher** — after the OpenShift Virtualization update, `legacy-erp-db`
   (RWO) and `ml-gpu-01` can't live-migrate, so they keep the old `virt-launcher`;
   `oc get vmi -l kubevirt.io/outdatedLauncherImage --all-namespaces` lists them and
   `OutdatedVirtualMachineInstanceWorkloads` fires after 24 h (fast-forward overnight). Choices:
   `virtctl stop` + start in a window (runStrategy Always → new VMI on the updated launcher), add
   `Evict` to `workloadUpdateMethods` (batches of 10 every `1m0s`, shuts them down), or stop a
   *migratable* VM to "refresh" it (mistake: "destructive and not recommended").
7. **Hands-on node maintenance** (walkthrough + challenge, command picker) — worker-2 needs a
   firmware fix outside an upgrade. `oc adm cordon worker-2`, `oc adm drain worker-2
   --ignore-daemonsets --delete-emptydir-data`; watch pods evicted and VMs migrate in the
   terminal (exact 429 lines) and in `oc get vmim -A`; use `virtctl migrate sql-01` ahead of time
   (`VM sql-01 was scheduled to migrate`), try `virtctl migrate legacy-erp-db`
   (`Cannot migrate VMI, Reason: DisksNotLiveMigratable, Message: …`), `virtctl migrate-cancel`,
   power-cycle via iLO, `oc adm uncordon worker-2`.
8. **Wrong order and config traps** (challenge) — try to update OpenShift Virtualization to 4.22
   before OpenShift (not offered: minor updates appear only after OpenShift is on 4.22); `oc edit
   hyperconverged` on 4.22 (the v1 API known issue — use the versioned type); pausing the worker
   pool "to protect the VMs" and forgetting to unpause (nodes skipped); setting the cluster
   `evictionStrategy` to `None` to "speed things up" (every VM reboots — big availability hit);
   naming a new VM with more than 47 characters (fails to migrate).

## Challenge scoring

Same system as lesson 1: availability vs SLOs (now including VM uptime — a shut-down VM counts as
down; a live-migrated VM does not), total time, mistakes. Extra weight on unplanned VM downtime and
on leaving the update stalled. Debrief lists each VM's migrations (count, durations, failures) and
any VMs left outdated.

## Contract additions (made on main before the swarm starts; see `src/core/contracts.ts`)

`WorkloadState.vm` (`VirtualMachineInfo`: eviction strategy, LiveMigratable + reason/message,
printable status, run strategy, launcher outdated, guest OS, storage access mode, migrations in
the last 24 h), `WorkloadState.memoryPerReplicaGiB`, `NodeState.capacityMemoryGiB` /
`allocatedMemoryGiB`, `PodState.migrationId`, `ClusterSnapshot.migrations` (`MigrationState`: VMIM
name, phase, source/target, progress, trigger, failure reason), and matching spec fields. No new
event types: the scene and UI read migrations from the snapshot each frame.
