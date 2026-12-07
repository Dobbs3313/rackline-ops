# Swarm task: build lesson 3 (Kubernetes / kubeadm upgrade on Ubuntu)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/k8s`, on branch `agy/k8s`.
  Everything this swarm produces must end up committed on `agy/k8s` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`), do not
  push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/k8s` and merge or
  cherry-pick their commits back into `agy/k8s` in the folder above before finishing. If separate
  working copies aren't available, authors share the folder but must only edit the files they own.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay fully
  offline (no network calls at runtime).

## Read first (all in that folder)

`SPEC.md`, `AGENTS.md`, `docs/kubernetes-upgrade-facts.md` (the ONLY source of truth for
Kubernetes/kubeadm behavior and for every quoted command or message), `docs/lessons/kubernetes-upgrade.md`
(the lesson design), `src/core/contracts.ts` (shared contract; it already has
`Decision.style: "command"`, `Decision.shellPrompt`, and `LogLine.kind` / `LogLine.shellPrompt` for
this lesson), `src/platforms/README.md`, and the `PROGRESS-*.md` files from earlier rounds.
**Do not edit `src/core/contracts.ts`**; if a change is truly needed, write it under "Contract
change requests" in PROGRESS-k8s.md.

Lessons 1 (OpenShift) and 2 (Cloud Foundry) must keep working exactly as they do now.

## Suggested split (coordinator decides the final shape)

1. **sim** — owns `src/platforms/kubernetes/`, `src/lessons/kubernetes-upgrade/`,
   `src/lessons/index.ts` (make lesson 3 available, replacing the "coming soon" entry) and any
   needed `src/core/` changes (keep lessons 1–2 behavior identical). Builds the kubeadm
   simulation: the per-node command sequence from the facts file (Ubuntu/apt only), what each
   command does to the cluster (versions per component per node, cordon/drain/evictions with
   PDB rules, kubelet restart, addons only on the last control-plane node, etcd quorum), the
   terminal log (commands with `shellPrompt` like `admin@cp-0:~$`, then output lines with the
   exact wording from the facts file), NodeState.activity for the node the admin is on,
   walkthrough auto-typing, challenge-mode command pickers (`Decision.style: "command"`, 3–5
   options with tempting wrong ones; harmless variations allowed; real mistakes produce the real
   error and cost points), all eight scenarios, scoring and debrief, and vitest tests.
2. **terminal-ui** — owns `src/ui/`. Terminal-styled log panel (prompt + command lines, output
   lines, errors highlighted; larger by default when the active lesson's log has command lines),
   the command-picker dialog for `Decision.style: "command"` (monospace, shell prompt, keyboard
   selection with arrows/Enter and number keys that don't collide with scenario hotkeys), and a
   per-node component version view for control-plane nodes (apiserver / controller-manager /
   scheduler / etcd) derived generically from the snapshot. Tests. Must stay platform-neutral.
3. **scene** — owns `src/scene/`. Small: make the node the admin is working on (from
   NodeState.activity) clearly highlighted in the 3D view, and make sure version badges and
   drain/DaemonSet behavior read well for this lesson. Keep lessons 1–2 visuals unchanged.
4. **facts-verifier** (reports only, never edits) — checks the simulation against
   `docs/kubernetes-upgrade-facts.md` line by line: command order per node type, version rules
   (no minor skip with the exact error, kubelet never newer than apiserver), `kubeadm upgrade
   apply` internals and messages (etcd first, 5m0s waits, rollback error text, addons skipped
   until the last control-plane node, the v1.32+ SUCCESS lines), drain error texts, PDB 429
   retry text, scenario outcomes. Anything stated that isn't in the facts file is a bug.
5. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and
   1600x900, plays lesson 3 in walkthrough mode to completion at 300x and every scenario in
   challenge mode through its key decision, and replays lessons 1 and 2 happy paths; reports
   console errors, unreadable text, broken controls or regressions to whoever owns the file.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the k8s
  folder; `dist/index.html` is still a single offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/k8s` in the k8s folder, and `PROGRESS-k8s.md` there lists what
  was built, how to see it, verifier results, screenshots (save under `docs/screenshots/k8s/`),
  open questions and any contract change requests.
- Then post `[done]` and stop.
