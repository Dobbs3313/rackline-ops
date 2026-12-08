# Swarm task: switches and routers in every rack + lesson 7 (switch maintenance night on bare-metal OpenShift)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/net`, on branch `agy/net`.
  Everything this swarm produces must end up committed on `agy/net` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`), do not
  push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/net` and merge or cherry-pick
  their commits back into `agy/net` in the folder above before finishing. If separate working copies
  aren't available, authors share the folder but must only edit the files they own.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay fully
  offline.

## Two goals

1. **Every lesson's racks get switches and routers** (`docs/rack-network.md`): top-of-rack leaf pair and a
   management switch in each rack, a new network rack with spine switches and edge routers, cables, and a
   "Network" overlay toggle. Lessons 1–6 only draw it (everything up).
2. **Lesson 7** (`docs/lessons/network-maintenance.md`): the network team upgrades the switches under
   lesson 1's bare-metal OpenShift cluster; bonds fail over, nodes that lose all network go NotReady,
   Kubernetes' unreachable-node timeline plays out, VIPs move — 8 scenarios.

Do goal 1 first and commit it on its own, so the gear can be reviewed separately.

## Read first (all in that folder)

`SPEC.md`, `AGENTS.md`, `docs/rack-network.md`, `docs/lessons/network-maintenance.md`,
`docs/openshift-network-facts.md` (the ONLY source of truth for bonds, VIPs, node-unreachable behavior,
eviction timing, zone rules, worker latency profiles, alerts and every quoted command, message and
default), `docs/openshift-virt-facts.md` (its drain/cordon output section), `docs/openshift-upgrade-facts.md`,
`src/core/contracts.ts` (it already has `RackLayout.kind`, `NetworkDeviceLayout`, `NetworkLinkLayout`,
`ClusterSpec.networkDevices/networkLinks`, `snapshot.datacenter.networkDevices/networkLinks`,
`snapshot.network` / `NetworkState` (devices, links, bonds, VIPs), `NodeState.readyCondition/taints/
unreachable`, `PodState.unreachable`, `WorkloadState.controller`, the `link-status` / `network-device` /
`vip-moved` events and the `"network"` camera preset), `src/platforms/README.md`, lesson 1's OpenShift
module (`src/platforms/openshift/` — reuse its cluster, vocabulary, alerts and terminal pieces, don't fork
it), lesson 3's terminal and command picker (`src/platforms/kubernetes/`, `src/ui/`), lesson 6's work
(`src/platforms/openshift/virt/`, `src/scene/virt.ts`) and the `PROGRESS-*.md` files. **Do not edit
`src/core/contracts.ts`**; write any needed change under "Contract change requests" in PROGRESS-net.md.

**Lessons 1–6 must keep behaving exactly as they do now.** Apart from the new `datacenter` fields
(network rack, devices, links), every step of every scenario in both modes must produce the same
snapshot as before — the reviewer diffs snapshots step by step. Their visuals change only by the added
gear and the overlay toggle (off by default for them).

**Terminal output rule:** every line shown as real `oc` output, file content (`/proc/net/bonding/bond0`),
kernel log, Kubernetes event or alert text must be copied from the facts files. If the facts file doesn't
have a line you need, don't paraphrase one — show no output, or a clearly-marked `#` comment, and list it
under open questions. Things the facts mark **[derived]** are fine to simulate but captions say "about";
**UNCONFIRMED** items are never shown. Switch-side actions are story text, never vendor CLI. No vendor
names, logos, real hostnames, IPs or MAC addresses.

## Suggested split (coordinator decides the final shape)

1. **network-core** — owns `src/core/network.ts` (the topology generator from `docs/rack-network.md`:
   devices, cables, port numbering; plus pure helpers for link/bond/reachability state) and the network
   additions to every lesson's `cluster.ts` (network rack + `networkDevices`/`networkLinks`). Tests,
   including that lessons 1–6 snapshots are unchanged apart from `datacenter`.
2. **sim** — owns lesson 7: `src/lessons/network-maintenance/`, the lesson entry in
   `src/lessons/index.ts`, and its platform module (e.g. `src/platforms/openshift/network/`, composing
   lesson 1's engine). Builds the switch change window, link/bond/VIP state, a reusable Kubernetes node
   lifecycle controller (heartbeats, grace period, taints, the rate limiter and zone modes, taint-based
   deletion after 300 s, Terminating pods that stay, ReplicaSet replacements vs StatefulSet waiting,
   DaemonSet exemption, recovery), worker latency profiles (table, one-step rule and rejection message,
   rolling apply), availability (unreachable pods are down), alerts exactly per facts §5 including when
   they don't fire, the operation log (kernel bond lines, events, zone-mode lines), terminal flows and
   command pickers for scenarios 6 and 7, all eight scenarios, scoring (unavoidable downtime must not
   sink a perfect run), the debrief (per-switch failovers, per-node timelines, alerts that did/didn't
   fire), and vitest tests for the timeline numbers.
3. **ui** — owns `src/ui/`. Network panel (devices, bonds, VIPs), change-window list, node STATUS as
   `oc get nodes` shows it plus Ready condition and taints, Terminating/unreachable pods as text, the
   "Network" toggle button and `N` key, the "network" camera button, reuse of lesson 3's terminal panel.
   Platform-neutral, driven by `snapshot.network` and the new node/pod fields. Tests.
4. **scene** — owns `src/scene/`. Switch/router models with instanced or canvas-textured port LEDs, name
   plates, the network rack, the cable overlay (server ↔ leaf, leaf ↔ spine, spine ↔ router, router ↔
   "Upstream network"), traffic beads, active vs standby bond members, down links (red, dashed, ✕),
   switch upgrade/reload/back-up looks, "no network" server badge, ghosted unreachable pods and lingering
   Terminating pods, taint markers, VIP flags that jump, the per-node timer strip, the evictions-paused
   banner, the "network" camera preset. 60 fps target at 1920x1080 on integrated graphics. Lessons 1–6
   unchanged except for the added gear.
5. **facts-verifier** (reports only) — checks every command, output line, kernel line, event, alert,
   default, timing and order against `docs/openshift-network-facts.md` (and the drain section of the virt
   facts); flags paraphrased "real output", invented messages or alert names, alerts that fire when the
   facts say they can't (`NodeBondingDegraded` for a fully cut-off node, `KubeNodeNotReady` before 15 min
   or on a cordoned node), PDBs being honored by taint-based deletion, `Unknown`/`Failed` pod states,
   anything marked UNCONFIRMED, vendor names, and real-looking IPs/MACs.
6. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900, plays
   all lesson 7 walkthrough scenarios to completion and every challenge trap, toggles the network overlay
   in every lesson, replays lessons 1–6 happy paths, and reports console errors, unreadable text, broken
   controls, cluttered views or regressions to whoever owns the file.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the net folder;
  `dist/index.html` is still a single offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/net` (gear first, then lesson 7), and `PROGRESS-net.md` there lists
  what was built, how to see it, verifier results, screenshots (save under `docs/screenshots/net/`),
  open questions and any contract change requests.
- Then post `[done]` and stop.
