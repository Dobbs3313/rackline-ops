# Lesson 10: When the cluster is full — Kubernetes capacity and scheduling — design

Source of truth: `docs/kubernetes-capacity-facts.md` (scheduler messages, `kubectl top` / `describe node`, `kubeadm
join` and tokens, QoS and OOM kills, node-pressure eviction, priority and preemption, ResourceQuota/LimitRange, HPA and
every quoted string), plus `docs/kubernetes-upgrade-facts.md` for the cluster, the drain messages and the terminal
style. Builds on lesson 3's Kubernetes module, cluster and terminal/command picker, and lesson 7's rack network gear.

## What the learner walks away knowing

1. The scheduler places Pods by **requests**, not by real use: a cluster can be "full" while `kubectl top` shows it
   mostly idle. Read `FailedScheduling`, `kubectl top node` and `kubectl describe node` (Allocated resources)
   together; fix over-sized requests before buying hardware.
2. Adding a worker with `kubeadm join`: bootstrap tokens expire after **24 h**, so the install-day join command fails
   (after a 5-minute wait) — make a fresh one with `kubeadm token create --print-join-command`; never `--ttl 0` or
   skip CA verification. A new node is `NotReady` until its network plugin Pod runs.
3. Requests, limits and **QoS classes** decide who suffers under memory pressure: the kubelet evicts Pods using more
   than they requested first (BestEffort leakers), the kernel OOM-kills by `oom_score_adj`, and a memory **limit**
   contains a leaky app to its own container (`OOMKilled` → `CrashLoopBackOff`) instead of its neighbours.
4. **PriorityClasses** decide who runs when there isn't room for everyone: high-priority Pods preempt low-priority
   ones (gracefully, PDBs best effort). Don't hand out `system-cluster-critical` or make everything "high".
5. **ResourceQuota + LimitRange** stop one namespace from eating the cluster; quota errors show up on the ReplicaSet
   (`FailedCreate`), not on `kubectl apply`.
6. The **HPA** adds Pods, not nodes: at `maxReplicas` it reports `TooManyReplicas`, and replicas that don't fit stay
   `Pending`. Capacity and autoscaling limits must be planned together.
7. Keep **N+1 headroom**: with no spare capacity a drain for hardware work stalls on PDBs.

## Catalog

`platform: "Kubernetes"`, `activity: "operations"` (no lesson uses it yet; the artwork for operations becomes this
lesson's motif — racks with requested-vs-used gauges and a queue of waiting Pods, no text), level `Intermediate`,
~12 minutes. Skills: Requests & limits, Scheduling, QoS & eviction, Priority & preemption, ResourceQuota, HPA,
kubeadm join. Objectives from "What the learner walks away knowing".

## Foundation

Lesson 3's cluster after its upgrade — Kubernetes **v1.37.3**, Ubuntu, containerd 2.x, stacked etcd, API behind a
load balancer at `api.cluster.example:6443`: `cp-0..cp-2` in Rack A (1U, 8 CPU / 32 GiB), `worker-0..2` in Rack B and
`worker-3..5` in Rack C (2U, 16 CPU / 128 GiB allocatable), lesson 7's leaf/mgmt/spine/router gear. New: **`worker-6`**,
a 2U server in **Rack C slot 10**, racked and cabled (leaf-c1/c2, mgmt-c), Ubuntu + containerd + kubelet/kubeadm 1.37.3
installed last week, **not joined** (powered on, not in `kubectl get nodes`). metrics-server installed.

Workloads (per-replica request / limit / typical use; namespaces in facts §10). Tune numbers in config so the stated
percentages hold:
- `shop`: `web-frontend` 3 (HPA min 3 / max 10 / 70 % CPU; PDB minAvailable 2; 2 CPU / 4Gi req, Burstable),
  `payments-api` 2 (PDB maxUnavailable 1; 2 CPU / 4Gi), `orders-api` 3 (2 CPU / 4Gi), `catalog` 2 (1 CPU / 2Gi).
- `reports`: `reports-batch` **12 × 5 CPU / 8Gi requested, ~0.3 CPU / 1.5Gi used** — the over-requester.
- `media`: `image-resizer` 2, **BestEffort** (no requests/limits) — the memory leaker in scenario 3.
- `data`: `postgres` 1, **Guaranteed** (4 CPU / 16Gi = limits), PDB minAvailable 1.
- `ingress-nginx` 2 (1 CPU / 1Gi); CoreDNS 2; DaemonSets (CNI agent, kube-proxy, node exporter) on every node.
- Baseline: workers ≈ **93–97 % CPU requested** each, **20–30 % CPU used**; memory comfortable. After right-sizing
  reports-batch (500m / 2Gi): ≈ 55–60 % requested.

## Simulation

- **Scheduler:** per-node allocatable vs summed requests (CPU and memory), control-plane taint, cordons, memory-
  pressure taint, priority ordering of the pending queue, preemption (lowest priority victims first, graceful
  termination ~30 s, PDB best effort), `FailedScheduling` text built exactly as facts §1 (sorted histogram + preemption
  suffix; node count changes to 10 after the join).
- **Usage model:** each workload has per-replica CPU/memory use (with a gentle daily curve and the sale-traffic ramp);
  `kubectl top` shows it; HPA reads CPU use ÷ CPU request.
- **Kubelet memory:** node memory = sum of Pod use + system; at `memory.available < 100Mi` → MemoryPressure (+ taint,
  `EvictionThresholdMet`), evict one Pod per 10 s housekeeping using the docs' ranking; condition clears 5 min after
  pressure ends. A container over its memory **limit** is OOM-killed instead (restart back-off 10 s doubling to 300 s,
  `OOMKilled` → `CrashLoopBackOff`).
- **Evicted Pods** stay listed (`Evicted`, phase Failed) until the learner deletes them; their Deployment creates a
  replacement through the scheduler.
- **kubeadm join:** a join with an expired token prints `[preflight] Running pre-flight checks`, waits the 5-minute
  discovery timeout (the clock fast-forwards with a `#` comment) and fails with the facts' error; a valid join prints
  the facts' success block; the node appears `NotReady`, its CNI DaemonSet Pod starts, then `Ready` (~30 s).
- **Tokens:** the install-day token expired months ago; `kubeadm token create` makes a 24 h token (or a forever one
  with `--ttl 0` — recorded as a mistake).
- **HPA:** 15 s loop, default scale-up policy (+100 % or +4 per 15 s), `ScalingLimited`/`TooManyReplicas` at max,
  `SuccessfulRescale` events.
- **Quota/LimitRange:** admission on Pod creation per facts §7; ReplicaSet `FailedCreate` events; quota usage shown.
- **Drain:** lesson 3's drain code and messages, here stalled by PDBs because replacements are `Pending`.
- **Hands-on terminal:** commands typed on `admin@cp-0:~$` (kubectl, kubeadm token) and `admin@worker-6:~$`
  (`sudo kubeadm join …`), lesson 3 style; every non-comment output line verbatim from the facts files (or built from
  their exact formats with lesson values).

## Scenarios (keys 1–8)

1. **Pending, but the CPUs are idle.** Before the weekend sale the shop team runs
   `kubectl scale deployment/orders-api -n shop --replicas=6`; three Pods stay `Pending`. Terminal path:
   `kubectl get pods -n shop` → `kubectl describe pod <pending>` (`FailedScheduling … 6 Insufficient cpu …`) →
   `kubectl top node` (workers ~25 %) → `kubectl describe node worker-3` (Allocated `cpu … (96%)`, reports-batch at
   `5 (31%)` each) → `kubectl top pod -n reports` (~300m) → **fix:** `kubectl set resources deployment/reports-batch -n
   reports --requests=cpu=500m,memory=2Gi` → rollout → the orders-api Pods schedule. Traps: remove the control-plane
   taint (`kubectl taint nodes --all node-role.kubernetes.io/control-plane-` — works, but apps now share nodes with etcd:
   mistake), delete the Pending Pods (they come back Pending), add CPU **limits** to orders-api (no effect on
   scheduling).
2. **Add a worker (hands-on).** Even right-sized, the sale forecast needs another node: join `worker-6`. On worker-6,
   run the join command from the install notes → 5-minute wait → `could not find a JWS signature … for token ID …`.
   On cp-0: `kubeadm token list` (nothing valid) → `kubeadm token create --print-join-command` → on worker-6 run the new
   `sudo kubeadm join …` → success block → `kubectl get nodes` shows `worker-6   NotReady` then `Ready`; Pending Pods
   land on it. Traps: re-run the old command (another 5 minutes lost), `kubeadm token create --ttl 0
   --print-join-command` (works — security mistake), add `--discovery-token-unsafe-skip-ca-verification` (works —
   security mistake).
3. **The memory hog.** A new `image-resizer` release leaks memory (BestEffort, no limits). On worker-2 its use climbs;
   `kubectl top node` shows memory rising → MemoryPressure True, taint, `EvictionThresholdMet` → the kubelet evicts the
   leaker first (`Evicted`, facts' message), then a Burstable Pod over its memory request; the Deployment recreates the
   leaker on worker-4 and it starts again; `postgres` (Guaranteed) is never touched. **Fix:**
   `kubectl set resources deployment/image-resizer -n media --requests=memory=512Mi --limits=memory=1Gi` → now it's
   `OOMKilled` inside its own limit → `CrashLoopBackOff`, Restart Count rising, nodes calm; then roll back the release
   (story choice) and clean up: `kubectl delete pods -n media --field-selector=status.phase=Failed`. Traps: reboot
   worker-2 (Pods move, leak continues — availability hit), cordon worker-2 (capacity lost, leak continues), only
   delete the Evicted Pods (tidy, fixes nothing).
4. **Who gets to run.** Saturday 10:00: payments-api must go 2 → 6 and there's no room (worker-6 already busy). Create
   `business-critical` (value 100000) and `batch-low` (value -10, or reports gets it) PriorityClasses
   (`kubectl apply -f priority-classes.yaml`), give payments-api `business-critical` and reports-batch `batch-low`,
   scale payments-api → its new Pods preempt reports-batch Pods (`Preempted by pod … on node …`), which go `Pending`.
   Traps: put payments-api on `system-cluster-critical` (works — reserved for system components: mistake), mark a
   high class `globalDefault: true` (everything high → `No preemption victims found for incoming pod`, payments still
   Pending), delete the reports-batch Deployment (works, but the weekly reports are lost — prefer priority or a temporary
   scale-down, which is allowed).
5. **The noisy namespace.** To stop scenario 1 happening again, add a ResourceQuota to `reports` (`requests.cpu: "8"`,
   `requests.memory: 32Gi`, `limits.memory: 64Gi`). The reports team then deploys `reports-export` without resources:
   `kubectl get deploy -n reports` shows `0/2`. Diagnose: `kubectl describe rs -n reports …` → `FailedCreate … failed
   quota: reports-quota: must specify limits.memory for: export; requests.cpu for: export; requests.memory for: export`
   → **fix:** add a LimitRange with defaults (`kubectl apply -f reports-limits.yaml`) → Pods created. Then the team
   scales reports-batch to 20 → `exceeded quota: reports-quota, requested: requests.cpu=500m, used: requests.cpu=8,
   limited: requests.cpu=8`. Decision: quota working as designed — talk to the team / raise with a reason (allowed),
   vs delete the quota (mistake) or set it huge (mistake).
6. **Autoscaling hits the ceiling.** Sale traffic ramps; web-frontend's HPA climbs 3 → 7 → 10 (`SuccessfulRescale`),
   then `ScalingLimited True TooManyReplicas` with TARGETS still `cpu: 130%/70%`; meanwhile two of the new replicas are
   `Pending` (no room). Decision order matters: make room first (priority over batch, or worker-6), then raise
   `maxReplicas` (`kubectl patch hpa web-frontend -n shop -p '{"spec":{"maxReplicas":16}}'`). Traps: raise max only
   (more Pending Pods, no gain), set min = max (loses elasticity; wastes capacity after the sale).
7. **Maintenance with no headroom.** The BMC reports correctable memory errors on worker-4 — replace the DIMM tonight.
   Cluster at ~94 % requested. `kubectl drain worker-4 --ignore-daemonsets --delete-emptydir-data` → evicted Pods'
   replacements go `Pending` → the web-frontend PDB (minAvailable 2) blocks: `error when evicting pods/"…" -n "shop"
   (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.` — repeating. **Fix:**
   make room first (scale reports-batch down for the night, or use worker-6 if spare), then the drain finishes; after the
   DIMM swap, `kubectl uncordon worker-4`. Traps: `--disable-eviction` (bypasses PDBs — outage), delete the PDB,
   power off worker-4 without draining.
8. **Challenge — the sale weekend.** One long run: over-requested batch, the expired join token, the HPA ceiling, the
   memory leak during peak and payments needing priority — diagnose with the terminal and keep checkout up.

## Visuals

- **Capacity bars on every server face**: CPU and memory, each with a solid "requested" bar and a lighter "used" bar
  (+ allocatable line). The idle-but-full gap in scenario 1 must be obvious at room zoom.
- **Pending tray**: a holding area above the racks where `Pending` Pod tiles wait, each with a short reason chip
  (`Insufficient cpu`, `untolerated taint`); they fly to a node when scheduled (lesson 1's flight animation).
- **worker-6**: dark "not joined" name plate, LEDs idle; on join it lights up amber (`NotReady`), the CNI Pod drops in,
  then green. Its cables light when the node becomes Ready.
- **Memory pressure**: the node glows amber with a `MemoryPressure` badge and a no-entry taint icon; evicted Pods pop
  out as grey `Evicted` husks into a small "failed Pods" pile under the node until cleaned up; an OOM-killed container
  flashes red inside its own tile with a restart counter and back-off countdown.
- **Priority**: chevron badge on Pod tiles (none / ▲ / ▲▲); preempted Pods fade with a `Preempted` label while the
  preemptor flies in. **QoS** as tile border: solid Guaranteed, dashed Burstable, dotted BestEffort (with a legend).
- **HPA**: replica gauge (current / min / max) floating over the workload's Pods, turning amber at the ceiling.

## UI

- **Capacity panel** (platform-neutral, from the snapshot): per node — CPU and memory requested % vs used %, pressure
  conditions, taints, Pod count; Pending Pods with reasons; namespace quotas (used / hard); PriorityClasses; HPAs
  (current / desired / min / max, targets, limited reason); failed (Evicted) Pods; join tokens (TTL).
- Hide unjoined servers from node lists (they aren't nodes yet); show them as "spare server" in the rack view only.
- Terminal reuse for scenarios 1, 2, 5, 7 and 8 (lesson 3's command picker, `Decision.style: "command"`).
- Glossary pop-outs: requests, limits, allocatable, QoS class, eviction, preemption, bootstrap token, HPA, quota.

## Scoring

- Availability (SLO) per app; checkout (`payments-api`) and `web-frontend` weigh most; `reports-batch` has no SLO
  (being preempted or scaled down is fine); `image-resizer` is the broken app (no SLO).
- Mistakes: untainting control-plane nodes, `--ttl 0`, skipping CA verification, rebooting/cordoning for a leak,
  system-cluster-critical for apps, an all-high global default, deleting quotas/PDBs, `--disable-eviction`, raising
  HPA max without capacity.
- A correct run must be able to score 100: unavoidable seconds (Pods starting, the drain's normal retries) don't cost
  points.
- Debrief: requested vs used at the start and end, nodes added, Pods evicted/preempted/OOM-killed, time Pods spent
  Pending, and the headroom left for maintenance.
