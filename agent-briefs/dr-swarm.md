# Swarm task: build lesson 4 (OpenShift disaster recovery: etcd backup and restore)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/dr`, on branch `agy/dr`.
  Everything this swarm produces must end up committed on `agy/dr` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`), do not
  push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/dr` and merge or cherry-pick
  their commits back into `agy/dr` in the folder above before finishing. If separate working copies
  aren't available, authors share the folder but must only edit the files they own.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay fully
  offline.

## Read first (all in that folder)

`SPEC.md`, `AGENTS.md`, `docs/openshift-dr-facts.md` (the ONLY source of truth for OpenShift
disaster-recovery behavior and for every quoted command, message and alert — **4.22 procedures
only; the pre-4.18 flow must not appear**), `docs/lessons/openshift-dr.md` (the lesson design),
`src/core/contracts.ts` (it already has `datastore`, `backups`, `WorkloadState.createdAtSimSeconds`
and the `cluster-restored` event for this lesson), `src/platforms/README.md`, lesson 1's OpenShift
module (`src/platforms/openshift/`, reuse its cluster and vocabulary), lesson 3's terminal and
command-picker work (`src/platforms/kubernetes/`, `src/ui/`), and the `PROGRESS-*.md` files.
**Do not edit `src/core/contracts.ts`**; write any needed change under "Contract change requests"
in PROGRESS-dr.md.

Lessons 1, 2 and 3 must keep working exactly as they do now.

## Suggested split (coordinator decides the final shape)

1. **sim** — owns the new disaster-recovery module (e.g. `src/platforms/openshift/dr/` or
   `src/platforms/openshift-dr/`), `src/lessons/openshift-dr/`, the lesson entry in
   `src/lessons/index.ts`, and any `src/core/` changes (lessons 1–3 behavior identical). Builds:
   etcd members with leader and quorum state (`snapshot.datastore`), the real alerts and operator
   conditions with their timings, backups as timeline markers with usability rules (same
   z-stream, first-24-hours, possibly dirty), the terminal flows for every scenario with the exact
   commands and output from the facts file (`oc debug --as-root`, `chroot /host`,
   `cluster-backup.sh`, `etcdctl member list -w table`, the quorum-guard patches,
   BareMetalHost re-provisioning, `quorum-restore.sh`, `disable-etcd.sh`, `cluster-restore.sh`,
   `oc adm wait-for-stable-cluster`), the rewind on restore (workloads with
   `createdAtSimSeconds` after the backup disappear; emit `cluster-restored`), walkthrough
   auto-typing, challenge command pickers with tempting wrong options, the six scenarios, scoring
   (data loss weighted), debrief, and vitest tests.
2. **ui** — owns `src/ui/`. A quorum meter and etcd member list (leader marked) driven by
   `snapshot.datastore`; backup markers on the timeline driven by `snapshot.backups` (usable vs
   greyed with the reason on hover); per-host SSH prompts in the terminal panel; keep everything
   platform-neutral. Tests.
3. **scene** — owns `src/scene/`. etcd member badges on control-plane servers (healthy /
   unhealthy / removed / leader), a visible rewind effect on `cluster-restored` (workloads fading
   out with a "created after the backup" label), and a re-provisioning look for a replaced
   bare-metal server (BMC power-on, POST, join). Lessons 1–3 visuals unchanged.
4. **facts-verifier** (reports only) — checks every command, message, alert, timing and procedure
   order against `docs/openshift-dr-facts.md`; flags anything from the ≤4.17 procedure, the
   inverted "cannot retrieve data" sentence, invented intervals or alert names, or claims marked
   UNCONFIRMED in the facts file.
5. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900,
   plays lesson 4 walkthrough scenarios to completion and every challenge trap, replays lessons
   1–3 happy paths, and reports console errors, unreadable text, broken controls or regressions to
   whoever owns the file.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the dr
  folder; `dist/index.html` is still a single offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/dr`, and `PROGRESS-dr.md` there lists what was built, how to see
  it, verifier results, screenshots (save under `docs/screenshots/dr/`), open questions and any
  contract change requests.
- Then post `[done]` and stop.
