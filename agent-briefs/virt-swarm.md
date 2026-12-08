# Swarm task: build lesson 6 (VMs and pods on one bare-metal OpenShift cluster — upgrading with live migration)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/virt`, on branch `agy/virt`.
  Everything this swarm produces must end up committed on `agy/virt` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`), do not
  push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/virt` and merge or
  cherry-pick their commits back into `agy/virt` in the folder above before finishing. If separate
  working copies aren't available, authors share the folder but must only edit the files they own.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay fully
  offline.

## Read first (all in that folder)

`SPEC.md`, `AGENTS.md`, `docs/openshift-virt-facts.md` (the ONLY source of truth for VM, live
migration, eviction-strategy and workload-update behavior and for every quoted command, message,
alert and default), `docs/openshift-upgrade-facts.md` (the OpenShift update itself),
`docs/lessons/openshift-virt.md` (the lesson design), `src/core/contracts.ts` (it already has
`WorkloadState.vm` / `VirtualMachineInfo`, `memoryPerReplicaGiB`, node memory, `PodState.migrationId`
and `ClusterSnapshot.migrations` / `MigrationState` for this lesson), `src/platforms/README.md`,
lesson 1's OpenShift module (`src/platforms/openshift/`, reuse its CVO/MCO simulation, cluster and
vocabulary — don't fork it), lesson 3's terminal and command-picker work
(`src/platforms/kubernetes/`, `src/ui/`), lesson 4's work if present, and the `PROGRESS-*.md`
files. **Do not edit `src/core/contracts.ts`**; write any needed change under "Contract change
requests" in PROGRESS-virt.md.

Lessons 1–5 (whichever exist in the folder) must keep working exactly as they do now.

**Terminal output rule (learned in lesson 3's review):** every line shown as real `oc`, `virtctl`,
`oc adm drain`, alert or event output must be copied from the facts files. If the facts file
doesn't have a line you need, don't paraphrase one — show no output, or a clearly-marked `#`
comment, and list it under open questions.

## Suggested split (coordinator decides the final shape)

1. **sim** — owns the VM/live-migration layer (e.g. `src/platforms/openshift/virt/` plugged into
   the existing OpenShift drain step, or `src/platforms/openshift-virt/` composing lesson 1's
   engine), `src/lessons/openshift-virt/`, the lesson entry in `src/lessons/index.ts`, and any
   `src/core/` changes (lessons 1–5 behavior identical). Builds: VMs as one-replica workloads whose
   pod is the virt-launcher; the drain path where VM evictions are refused with HTTP 429 and become
   `kubevirt-evacuation-*` VMIMs (exact drain lines, 5 s retries); VMIM phases in order with the
   2-per-node / 5-per-cluster limits; memory-copy progress from size and a configurable rate;
   completion and progress timeouts with the exact abort messages and retries; target memory
   checks and the 5-minute Unschedulable failure; the eviction strategies (`LiveMigrate`,
   `LiveMigrateIfPossible`, `None` + `runStrategy: Always` → shutdown and boot elsewhere);
   `VMCannotBeEvicted` (fires before any drain), `MCCDrainError` after an hour of a blocked drain
   (reuse lesson 1), `OutdatedVirtualMachineInstanceWorkloads` (24 h), the OpenShift → OpenShift
   Virtualization update order, the workload-update wave (`kubevirt-workload-update-*`), the
   terminal flows and command pickers for scenario 7, all eight scenarios, scoring (VM downtime
   counts; live migration doesn't), the debrief (per-VM migrations, outdated VMs), and vitest tests.
2. **ui** — owns `src/ui/`. A Virtual machines panel (NAME, NODE, STATUS, LIVE-MIGRATABLE,
   EVICTION, OUTDATED), a Migrations panel (`NAME PHASE VMI` + source → target + progress), memory
   headroom per worker, the HCO condition lines in pre-checks, and reuse of lesson 3's terminal
   panel. Everything driven by `snapshot.migrations` / `WorkloadState.vm`, platform-neutral. Tests.
3. **scene** — owns `src/scene/`. VMs drawn differently from pods (bigger tile, OS badge, memory
   size); live-migration beams and the filling target copy, then the switchover; the visible
   2-per-server / 5-total limit (queued VMs wait); padlock badge for non-migratable VMs; shutdown
   and boot-elsewhere look with a downtime counter; outdated-launcher marker. Read migrations from
   the snapshot each frame (there are no migration events). Lessons 1–5 visuals unchanged.
4. **facts-verifier** (reports only) — checks every command, message, alert, default, timing and
   order against `docs/openshift-virt-facts.md` and `docs/openshift-upgrade-facts.md`; flags
   paraphrased "real output", invented messages or alert names, the runbook errors the facts file
   lists (`LiveMigration`, `shutdown`, `spec.conditions`), `External`, `allowAutoConverge`, and
   anything marked UNCONFIRMED.
5. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900,
   plays the lesson 6 walkthrough scenarios to completion and every challenge trap, replays the
   other lessons' happy paths, and reports console errors, unreadable text, broken controls,
   cluttered views (15+ VMs and pods on six servers must stay readable) or regressions to whoever
   owns the file.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the virt
  folder; `dist/index.html` is still a single offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/virt`, and `PROGRESS-virt.md` there lists what was built, how to
  see it, verifier results, screenshots (save under `docs/screenshots/virt/`), open questions and
  any contract change requests.
- Then post `[done]` and stop.
