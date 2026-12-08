# Lesson 7: Switch maintenance night — bare-metal OpenShift when the network blinks — design

Source of truth: `docs/openshift-network-facts.md` (bonds, VIPs, unreachable nodes, eviction, zone
rules, worker latency profiles, alerts and every quoted string), `docs/openshift-virt-facts.md` §drain
for drain/cordon output, and `docs/rack-network.md` for the network gear every lesson now draws.
Builds on lesson 1's bare-metal OpenShift cluster, scene and vocabulary, and on lesson 3's terminal
panel and command picker.

## Story

The network team is upgrading the data-hall switches tonight. The player is the OpenShift admin: they
check the cluster is ready before each step, watch what each switch reload does to nodes, pods and the
virtual IPs, and step in when something goes wrong. The network team's work happens in the story and
on the switches' front panels — never as vendor switch commands.

## What the learner walks away knowing

1. Every server has **two cables to two different top-of-rack switches**, bonded (`bond0`,
   active-backup). One switch going away is a non-event **if both cables work** — the bond moves traffic
   to the other one (`making interface the new active one`).
2. **Check bonds before each switch**, not after: a short reload never fires `NodeBondingDegraded`
   (5 min), and a cable that died weeks ago means one switch reload takes the whole node off the network.
3. What Kubernetes does with a node it can't reach, minute by minute: `NotReady` after ~40 s
   (`Kubelet stopped posting node status.`), `unreachable` taints, pods drop out of service, **300 s** later
   pods are deleted and show `Terminating` while still running on the cut-off node; Deployments get
   replacements, **StatefulSets wait**, DaemonSets stay. And the alerts take **15 minutes**.
4. Why you don't force-delete a StatefulSet pod on a node that's only cut off (at-most-one).
5. The **Ingress VIP follows the router pods** and moves in seconds; the **API VIP** lives on the
   control-plane nodes — so all three control-plane nodes in one rack is one rack failure away from no API.
6. Kubernetes' **brake on mass eviction**: when more than 55 % of nodes (and more than 2) go not-ready at
   once, it stops evicting — it assumes the network, not the nodes, broke.
7. Worker latency profiles: what they change, and that you move one step at a time.
8. Commands: `oc get nodes`, `oc describe node`, `oc debug node/<n> -- chroot /host cat
   /proc/net/bonding/bond0`, `oc adm cordon` / `drain` / `uncordon`, `oc get pods`,
   `oc delete pod … --grace-period=0 --force` (as a trap), `oc edit nodes.config/cluster`.

## Cluster

Lesson 1's hardware and names after its upgrade, OpenShift 4.22.24, plus the network gear from
`docs/rack-network.md`: leaves `leaf-a1/a2`, `leaf-b1/b2`, `leaf-c1/c2`, mgmt switches, `spine-1/2`,
`router-1/2` in the network rack. Every node bonds `ens1f0` → leaf 1 and `ens1f1` → leaf 2.

- Workloads: lesson 1's, with controllers set: `web-frontend`, `payments-api`, `orders-api`, `catalog`,
  `reports-batch` (Deployments), `postgres` (StatefulSet, 1 replica, pod `postgres-0`, PDB
  minAvailable 1), `router-default` (rename of `router`; Deployment, 2 replicas, one on a Rack B worker and
  one on a Rack C worker), `image-registry` (Deployment), `prometheus-k8s` (StatefulSet, 2). Add enough
  app replicas that the cluster is about 65 % full, so losing a whole rack's three workers does **not**
  fit on the other three (scenario 3 needs Pending pods). App namespace e.g. `shop`.
- VIPs: API VIP on `cp-0`; Ingress VIP on the Rack B worker with a router pod (e.g. `worker-1`).
- `spec.workerLatencyProfile: Default` set explicitly (facts §4) → 40 s grace, 300 s tolerations.
- No zone labels (the whole cluster is one disruption zone: 9 nodes).
- Switch firmware: generic `10.4.2` → `10.6.1`.

## Simulation (new, reusable)

- **Network model** (`src/core/network.ts` or the platform module): link state from device state
  (a device that is rebooting/down takes all its links down); bond state from its member links
  (active-backup: keep the active member while it's up, else switch to the other, else down — no
  failback); a node is **reachable** while it has a working path to the control plane: its bond has an
  up member, its leaf has an up uplink to an up spine, and the control-plane rack likewise. External
  reachability (for availability) additionally needs a path to an up router.
- **Node lifecycle controller** (Kubernetes-generic, reusable by lesson 3's kubeadm cluster later):
  per node, last heartbeat (renewals every 10 s while reachable), `Ready` → `Unknown` after the grace
  period, NoSchedule taint immediately, NoExecute taint through the per-zone rate limiter (0.1/s, burst 1;
  rate 0 in PartialDisruption for ≤ 50 nodes; all-zones FullDisruption removes NoExecute taints and stops
  evictions), taint-based deletion 300 s after the NoExecute taint (DaemonSets exempt), Terminating pods
  stay until the node is back, ReplicaSet replacements right away, StatefulSet waits; recovery when the
  node is reachable again. Profile values from the facts table.
- **Availability:** a pod counts as available only if its node is reachable from outside (path to a
  router) and it isn't Terminating/Pending/starting. Unreachable pods are drawn but flagged
  (`PodState.unreachable`).
- **VIPs:** Ingress VIP held by a reachable node with a Ready router pod; when its holder is cut off and
  another eligible node is still connected, it moves there after ~3–4 s (`vip-moved`). API VIP on a
  control-plane node (moves only between control-plane nodes).
- **Alerts** exactly per facts §5 (including when they **don't** fire): `NodeBondingDegraded` after 5 min
  of a down member on a reachable node; `KubeNodeNotReady` / `KubeNodeUnreachable` after 15 min;
  `NodeNetworkInterfaceFlapping`; `etcdInsufficientMembers` / `etcdNoLeader` / `etcdMembersDown` when the
  control-plane rack is cut off. Show alert text verbatim with the template values filled in.
- **Operation log:** kernel bond lines per node (`worker-3 kernel: bond0: (slave ens1f0): link status
  definitely down, disabling slave`), Kubernetes events (`Node worker-4 status is now: NodeNotReady`,
  `Marking for deletion Pod shop/<pod>`), the zone-mode lines, and the network team's progress as plain
  game text marked as the change plan (not terminal output).
- **Change window:** an ordered list of switch steps (e.g. `leaf-a1` → `leaf-a2` → `leaf-b1` → …). In
  walkthrough mode it runs itself; in challenge mode the network team asks "OK to start leaf-b2?" and
  the player answers (decision), with "check the bonds first" as an option that costs time but shows the
  bond state.
- **Lesson settings** from facts §7 (switch install/reload times, profile rollout per node).

## Scenarios (keys 1–8)

1. **Happy path — one switch at a time.** Pre-checks: all nodes Ready, no `NodeBondingDegraded`, every
   bond shows both members up, profile `Default`. The six leaves upgrade in order; each reload drops one
   cable on every server in its rack, every bond fails over (log lines), no node goes NotReady, no pod
   moves, VIPs stay put. Then the spines one at a time (each leaf still has the other spine). Caption
   beat: after leaf-b1 returns, its cables are back but the bonds stay on leaf-b2 (no failback) — so the
   next reload (leaf-b2) causes the second failover. Challenge: answer "OK to start leaf-b2?" — right
   answer: check that `ens1f0` is `up` again on Rack B's bonds first (starting too early, while ports are
   still coming back, drops a node briefly).
2. **The cable nobody fixed.** `worker-4`'s `ens1f1` (to `leaf-c2`) has been down for days:
   `NodeBondingDegraded` has been firing for `bond0` on `worker-4`. If the player lets `leaf-c1` go anyway
   (and this time it takes **14 minutes** to come back): worker-4 has no network → `bond0: now running
   without any active interface!` → NotReady at ~40 s → unreachable taints → its pods drop out of service
   → at ~5 min 40 s its Deployment pods are deleted, show `Terminating`, and replacements start on other
   workers; `postgres-0` (StatefulSet) stays `Terminating` and is **not** replaced → postgres is down until
   leaf-c1 is back → at 15 min `KubeNodeNotReady` / `KubeNodeUnreachable` would fire (the reload ends
   just before, so they don't — point out the gap). When worker-4 returns, its old pods are cleaned up and
   `postgres-0` comes back. Right play (challenge): before `leaf-c1`, either have the cable fixed (pause the
   window ~30 min) or cordon and drain worker-4 (pods move cleanly, PDBs respected, postgres has a short
   planned restart). Mid-outage decision: "postgres-0 is stuck Terminating — force-delete it?" → no (trap,
   facts §3 warning).
3. **Both switches in one rack at once.** The change plan has `leaf-b1` and `leaf-b2` in the same slot.
   Rack B's three workers lose all network. 3 of 9 nodes not ready → zone `Normal` → NoExecute taints one
   node every ~10 s, deletions at ~300 s; Ingress VIP moves from worker-1 to the Rack C router node in
   seconds; replacements don't all fit on Rack C → `Pending`. Right play: catch it in the plan and have the
   network team split the slot (they wait for leaf-b1's bonds to recover first). Second-best: drain Rack B
   first (shows the same capacity problem, but without the outage surprise).
4. **Both spines at once.** The spines reload together: every rack is cut off from the others and from the
   routers. All apps unreachable from outside for the reload (unavoidable once it starts). From the control
   plane (Rack A still sees itself): 6 of 9 nodes not ready → `PartialDisruption` → **no evictions** — pods
   stay put, only NoSchedule taints. When the spines return, everything is Ready again and nothing moved.
   Challenge trap: "The workers are NotReady and nothing is being rescheduled — drain them?" → no: the
   pods it evicts stay `Terminating` (nothing can confirm them gone while the nodes are unreachable, so the
   drain never finishes) and their replacements have nowhere to go (every worker is tainted) → `Pending`,
   and a messier recovery when the spines return. Don't simulate PDB details here — show the drain stuck
   waiting with a `#` comment. Debrief: the brake on mass eviction, and spines go one at a time.
5. **A second failure during maintenance — the control-plane rack goes dark.** While `leaf-a2` is being
   upgraded, `leaf-a1` fails (hardware fault). Rack A is isolated: cp-0..2 can't reach each other or
   anything else → etcd has no quorum → API down (`oc get nodes` → `Unable to connect to the server:` + `#`
   comment) → `etcdInsufficientMembers` fires after 3 min (Prometheus on the workers can't reach any etcd
   member). Workers keep their pods (lesson simplification: app pods keep their state; captions make no
   claim about client traffic), but nothing can be scheduled, healed or changed. Decision: "The API is down
   and etcd has no quorum — what now?" → right: get leaf-a2 back (the network team aborts and reloads it)
   / wait for the network; traps: start an etcd restore from backup (lesson 4 — the data is fine, the
   network isn't), or reboot the control-plane nodes. Debrief: spread control-plane nodes over racks (or at
   least make sure the control-plane rack's switches are never both at risk).
6. **Hands-on: find the weak node before the window** (terminal + command picker). `oc get nodes` (all
   Ready) → `oc debug node/<n> -- chroot /host cat /proc/net/bonding/bond0` on each Rack C worker →
   worker-4 shows `Slave Interface: ens1f1` / `MII Status: down` / `Link Failure Count: 1` and
   `Currently Active Slave: ens1f0` → `oc adm cordon worker-4` → `oc adm drain worker-4
   --ignore-daemonsets --delete-emptydir-data` (verbatim drain lines) → leaf-c1 reloads harmlessly →
   `oc adm uncordon worker-4` after the cable is fixed. Wrong picks show their real consequences.
7. **Worker latency profiles.** After scenario 2's scare, a colleague wants nodes to "ride out" switch
   reloads. Hands-on: `oc edit nodes.config/cluster` → choose `LowUpdateSlowReaction` → rejected with the
   verbatim `ProfileUpdateProhibited` message → set `MediumUpdateAverageReaction` → workers roll one at a
   time with scheduling disabled → check the conditions (`WorkerLatencyProfileComplete` …). Then a quiz
   on the table: with Medium, how long until a cut-off node is NotReady (2 min) and how long new pods
   tolerate it (60 s)? Debrief: profiles are for high-latency networks; they don't fix a dead cable, and
   existing pods keep their 300 s tolerations.
8. **Challenge — the whole night with traps.** A full change window with a degraded bond (worker-4), the
   leaf-b1/b2 same-slot mistake in the plan, and an `ens1f0` on worker-2 that starts **flapping** after
   leaf-b1 returns (`NodeNetworkInterfaceFlapping` after 2 min; the bond keeps the node up but the player
   should hold leaf-b2 until the optic is replaced). Traps: force-delete `postgres-0`, drain during the
   spine reload, jump to `LowUpdateSlowReaction`, start the next switch before bonds recover.

## Visuals (on top of `docs/rack-network.md`)

- Network overlay on by default; the cable of a down link goes red/dashed with ✕; the active bond member is
  bright, the standby dim; failover animates the "traffic beads" switching cables.
- A switch being upgraded shows progress, then goes dark during the reload, then ports light up one by one.
- A cut-off server gets a "no network" badge; its pods get a hatched/ghosted look with a "?" marker
  (still running there, unreachable); Terminating pods show as fading outlines that stay on the server
  until it returns; replacements arc in elsewhere as usual (lesson 1's flights).
- Taint markers on the node plate (`unreachable`), and the node plate shows `NotReady` + `Ready=Unknown`.
- VIP markers: a small "API VIP" flag on its control-plane server, an "Ingress VIP" flag on its worker; the
  flag jumps when it moves. When the holder is cut off with no other eligible node, the flag greys out.
- A **timer strip** over a cut-off node: `NotReady in 40 s` → `pods deleted in 5:00` → `KubeNodeNotReady in
  15:00` (labels from the facts; this is the lesson's key "minute by minute" teaching device).
- Zone-mode banner when the controller is in `PartialDisruption` / master disruption mode ("evictions paused").

## UI

- **Network** panel (see `docs/rack-network.md`) + **Change window** list (steps, status, current step).
- Nodes panel shows STATUS as `oc get nodes` would (`Ready` / `NotReady` / `NotReady,SchedulingDisabled`),
  `Ready` condition (`True` / `Unknown`) and taints.
- Pods with `Terminating` / unreachable shown as text, not only color.
- Reuse lesson 3's terminal panel and command picker for scenarios 6 and 7.

## Scoring (challenge)

- SLO availability per workload (unreachable / Terminating / Pending pods count as down). Unavoidable
  downtime (scenario 4's spine reload once started, scenario 5's network fault) must not make a perfect
  run score badly — score against what was avoidable, as lesson 6 did.
- Mistakes: starting a switch with a degraded bond in its rack, approving the same-slot plan, starting the
  next switch before bonds recovered, force-deleting a StatefulSet pod, draining during the spine reload,
  restoring etcd or rebooting control-plane nodes in scenario 5, jumping to `LowUpdateSlowReaction`.
- Debrief: per switch, which bonds failed over; per cut-off node, the timeline (NotReady, taints,
  deletions, recovery) and which alerts did or didn't fire and why.
