# Swarm task: build lesson 10 (When the cluster is full — Kubernetes capacity and scheduling)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/capacity`, on branch `agy/capacity`.
  Everything this swarm produces must end up committed on `agy/capacity` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`) or any other worktree.
  Do not push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/capacity` and merge their commits back into
  `agy/capacity` in the folder above before finishing.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay one fully offline
  HTML file.

## Read first (all in that folder)

`SPEC.md`, `AGENTS.md`, `docs/lessons/kubernetes-capacity.md` (the lesson design),
`docs/kubernetes-capacity-facts.md` (the ONLY source of truth for scheduling by requests, `FailedScheduling`,
`kubectl top` / `describe node`, `kubeadm join` and tokens, QoS, OOM kills, node-pressure eviction, priority and
preemption, ResourceQuota/LimitRange, the HPA and every quoted string), `docs/kubernetes-upgrade-facts.md` and
`docs/lessons/kubernetes-upgrade.md` (lesson 3: reuse its cluster, Kubernetes module, terminal, command picker and
drain code — don't fork them), `docs/rack-network.md` (lesson 7's gear; worker-6 gets cabled like every server),
`docs/catalog-design.md` (lesson 10 needs `catalog` data; its activity is `"operations"`), `docs/view-polish-design.md`
and `RoomStyle` in the contract (the room's look and the first-view layout are shared — don't change them), `src/core/contracts.ts` (it already has
`NodeState.usedCpu` / `usedMemoryGiB` / `pressure` / `joined`, `MachineSpec.joined`, `PodState.statusText` /
`lastTerminationReason` / `nominatedNodeId`, `WorkloadSpec/WorkloadState.resources` (`WorkloadResources`: namespace,
limits, real use, QoS class, priority) and `.hpa` (`HpaSpec` / `HpaState`), `snapshot.capacity` (`CapacityState`:
evicted Pods, PriorityClasses, quotas, LimitRanges, join tokens), and `reason` on the `pod-evicted` and `pod-crashed`
events), `src/platforms/README.md`, `src/platforms/kubernetes/`, `src/ui/catalog/` and `src/ui/art/`, and the
`PROGRESS-*.md` files. **Do not edit `src/core/contracts.ts`**; write any needed change under "Contract change
requests" in PROGRESS-capacity.md.

Notes on the contract: OOM-killed containers use the existing phase `"crashed"` with `crashCount` = restart count,
`restartAtSimSeconds` = end of the back-off and `statusText` `OOMKilled` / `CrashLoopBackOff`. Evicted Pods leave
`snapshot.pods` (they use nothing) and are listed in `snapshot.capacity.failedPods` until deleted. An unjoined server
(`joined: false`) is drawn as a spare server, never counted as a node.

Lessons 1–9 must keep behaving exactly as they do now (same snapshots step by step, same events and scores).

**Terminal output rule:** every line shown as real `kubectl`, `kubeadm` or event output must be copied from the facts
files (filled-in formats with lesson values are fine — e.g. the `FailedScheduling` histogram built exactly as facts §1
describes). If the facts file doesn't have a line you need, don't paraphrase one — show no output, or a clearly-marked
`#` comment, and list it under open questions. **[derived]** facts are fine to simulate but captions say "about";
**UNCONFIRMED** items are never shown. No vendor names, logos, real hostnames, IPs or UIDs (use
`api.cluster.example:6443` and placeholders like `<uid>`; generated tokens and hashes just need the right shape).

## Suggested split (coordinator decides the final shape)

1. **sim** — owns lesson 10: `src/lessons/kubernetes-capacity/` (lesson 3's cluster on v1.37.3 plus `worker-6`, the
   workloads with requests/limits/use, namespaces, HPA, PDBs, `catalog` data), the lesson entry in
   `src/lessons/index.ts`, and the capacity layer (e.g. `src/platforms/kubernetes/capacity/` composing lesson 3's
   module): request-based scheduler with taints, cordons, pressure taint, priority queue and preemption; usage model
   and `kubectl top`; kubelet memory pressure, eviction ranking and OOM kills with back-off; evicted Pods; kubeadm
   tokens and join (expired-token path with the 5-minute discovery wait, success path, NotReady → Ready);
   ResourceQuota/LimitRange admission with ReplicaSet `FailedCreate`; HPA loop; drain stalls; all eight scenarios in
   walkthrough and challenge modes, scoring and debrief, and vitest tests (FailedScheduling text, eviction order, HPA
   steps, quota messages, join output).
2. **ui** — owns `src/ui/` (outside catalog/art internals): the Capacity panel (per-node requested vs used, pressure,
   taints; Pending Pods with reasons; quotas; PriorityClasses; HPAs; evicted Pods; join tokens), hiding unjoined
   servers from node lists, terminal reuse, glossary terms. Platform-neutral, driven by the snapshot fields above.
   Tests.
3. **scene** — owns `src/scene/`: requested/used capacity bars on server faces, the Pending tray with reason chips and
   flights to nodes, worker-6 as a spare server that lights up on join, memory-pressure glow and taint icon, Evicted
   husks, OOM-kill flash with restart counter, priority chevrons and QoS borders (with legend), preemption fade-outs,
   the HPA gauge. Lessons 1–9 visuals unchanged; works in every RoomStyle.
4. **artist** — give the `"operations"` activity artwork in `src/ui/art/` this lesson's motif (racks with
   requested-vs-used gauges and a queue of waiting Pods; no text, no logos), distinct per platform like the other
   activities, and an "Operations" chip if `ACTIVITY_CHIPS` lacks one. Other activities' art byte-identical.
5. **facts-verifier** (reports only) — checks every command, output line, event, threshold, timer and order against
   the facts files; flags paraphrased output, the old taint wording (`untolerated taint {…}`), the docs' old
   `kubeadm join` closing line, scheduling by usage instead of requests, the QoS class used directly as eviction order,
   evicting Guaranteed Pods under their requests while others are over, HPA adding nodes, quota errors on
   `kubectl apply` instead of the ReplicaSet, and anything UNCONFIRMED.
6. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900, opens lesson 10 from
   the catalog, plays all walkthrough scenarios to completion and every challenge trap, replays lessons 1–9 happy
   paths, and reports console errors, unreadable text, broken controls, cluttered views or regressions.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the capacity folder;
  `dist/index.html` is still one offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/capacity`, and `PROGRESS-capacity.md` lists what was built, how to see it, verifier
  results, screenshots (save under `docs/screenshots/capacity/`), open questions and any contract change requests.
- Then post `[done]` and stop.
