# Kubernetes capacity and scheduling — when the cluster is full — verified facts
(source of truth for lesson 10; builds on `docs/kubernetes-upgrade-facts.md`)

Checked 2026-12-08 against (pinned):
- **[K8S]** `kubernetes/kubernetes` tag **v1.37.3** @ `f81a9c5f9591` (scheduler, kubelet eviction/QoS, kubectl
  describe/top/printers, kubeadm join/token, ResourceQuota admission, HPA controller).
- **[DOCS]** `kubernetes/website` main @ `91e8a7cbcdcc` (2026-12-08): manage-resources-containers, pod-qos,
  node-pressure-eviction, pod-priority-preemption, resource-quotas, memory-default-namespace,
  horizontal-pod-autoscale, pod-lifecycle, adding-linux-nodes, bootstrap-tokens.

Where docs examples and code disagree (several docs samples are years old), the lesson follows the **code**.
**UNCONFIRMED** = never shown as fact. **[derived]** = follows from the code/docs but isn't stated anywhere; fine to
simulate, captions say "about". The cluster is lesson 3's, already on **v1.37.3** (see §10).

## 1. The scheduler places Pods by *requests*, not by usage [DOCS manage-resources-containers]

- Each node has an allocatable amount of CPU and memory for Pods. The scheduler only places a Pod where, per resource,
  the sum of the requests of the Pods already there plus the new Pod's request fits. Docs: even if actual usage on the
  node is very low, the scheduler still refuses a Pod when this check fails (protects later peaks).
- So `kubectl top` can show a node mostly idle while it is "full" for the scheduler. Over-sized requests waste
  capacity; that's the lesson's opening point.
- If a container sets a **limit but no request** (and nothing defaults one), Kubernetes copies the limit into the
  request [DOCS].
- Limits: **CPU limits throttle** (the kernel restricts CPU time); **memory limits are enforced by OOM kills** [DOCS].
- Control-plane nodes carry the `node-role.kubernetes.io/control-plane:NoSchedule` taint (kubeadm), so app Pods
  don't land there. Removing it to "find room" puts apps next to etcd and the API server — a lesson trap.

### FailedScheduling — exact format [K8S `pkg/scheduler/framework/types.go` FitError.Error]

`0/<N> nodes are available: ` + the per-reason histogram `"<count> <reason>"`, **sorted as strings** (`sort.Strings`),
joined `, `, ending `.`; then, if preemption ran, a space and its own message. Reasons used by the lesson (v1.37.3):
- `Insufficient cpu`, `Insufficient memory`, `Too many pods` (noderesources fit; a node short of both CPU and memory
  counts in both)
- `node(s) had untolerated taint(s)` (tainttoleration — **v1.37 no longer prints the taint key**)
- `node(s) were unschedulable` (cordoned nodes)
- Preemption suffix (defaultpreemption PostFilter): `preemption: ` + a second `0/<N> nodes are available: …` histogram
  using `Preemption is not helpful for scheduling` (nodes where removing Pods can't help, e.g. tainted) and
  `No preemption victims found for incoming pod` (no lower-priority Pods to remove).

Lesson example (9 nodes, all Pods priority 0, workers short of CPU):
```
0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu. preemption: 0/9 nodes are available: 3 Preemption is not helpful for scheduling, 6 No preemption victims found for incoming pod.
```
(Sorting is by string: `"3 node(s)…" < "6 Insufficient cpu"`; with equal counts `Insufficient …` sorts before
`node(s)…` because upper case sorts first.) With 10 nodes after worker-6 joins, `0/10 …`.

- Event: type `Warning`, reason `FailedScheduling`, from `default-scheduler`, message as above (truncated with ` ...`
  only past the event note limit). Pod condition `PodScheduled` False; `kubectl get pods` STATUS `Pending`.
- Success event: `Normal  Scheduled  …  default-scheduler  Successfully assigned <ns>/<pod> to <node>`.

## 2. Reading capacity [K8S kubectl `metricsutil/metrics_printer.go`, `describe/describe.go`]

- `kubectl top node` columns: `NAME  CPU(cores)  CPU(%)  MEMORY(bytes)  MEMORY(%)`; values print as `<n>m`, `<n>Mi`,
  `<n>%` (e.g. `worker-2   4210m   26%   38912Mi   30%`). `kubectl top pod` columns: `NAME  CPU(cores)  MEMORY(bytes)`
  (`-A` adds `NAMESPACE` first). Swap columns only with `--show-swap`.
- Needs the Metrics API (metrics-server; the lesson cluster has it, installed after lesson 3). Without it kubectl
  prints `error: Metrics API not available` [K8S top_node.go; the `error: ` prefix is kubectl's standard error
  printer — UNCONFIRMED exact prefix, keep it as shown].
- `kubectl describe node <n>` (relevant parts, tab-aligned):
  - `Taints:` with `key:effect` lines (`<none>` when empty), `Unschedulable:  false|true`.
  - `Conditions:` table, header `Type  Status  LastHeartbeatTime  LastTransitionTime  Reason  Message` (as lesson 7).
    MemoryPressure rows [K8S `pkg/kubelet/nodestatus/setters.go`]:
    `MemoryPressure  False … KubeletHasSufficientMemory  kubelet has sufficient memory available` /
    `MemoryPressure  True … KubeletHasInsufficientMemory  kubelet has insufficient memory available`.
  - `Non-terminated Pods:          (<n> in total)` then the table
    `Namespace  Name  CPU Requests  CPU Limits  Memory Requests  Memory Limits  Age`, rows like
    `reports  reports-batch-7c9f6d5b8-q2x7k  4 (25%)  0 (0%)  8Gi (6%)  0 (0%)  12d` (percent = of allocatable, truncated
    to an integer; quantities in Kubernetes form: `4`, `500m`, `8Gi`, `0`).
  - `Allocated resources:` then `  (Total limits may be over 100 percent, i.e., overcommitted.)`, then
    `Resource  Requests  Limits` / `--------  --------  ------` and rows `cpu  15500m (96%)  9 (56%)`,
    `memory  …`, `ephemeral-storage  0 (0%)  0 (0%)`.
  - Docs' older `CPU Requests  CPU Limits  Memory Requests  Memory Limits` *summary* layout is out of date — use the
    code layout above.
- `kubectl set resources deployment/<name> -n <ns> --requests=cpu=500m,memory=1Gi` prints
  `deployment.apps/<name> resource requirements updated` [K8S set_resources.go print flag]. Changing the Pod template
  rolls the Deployment (new Pods with the new requests replace the old ones).

## 3. Adding a worker with `kubeadm join` [K8S cmd/kubeadm; DOCS adding-linux-nodes, bootstrap-tokens]

- Bootstrap tokens default to a **24 h** TTL (`DefaultTokenDuration = 24 * time.Hour`); docs: "By default, node join
  tokens expire after 24 hours". Expired tokens are deleted by the `tokencleaner` controller (kubeadm enables it), so
  the join command saved from install day no longer works.
- `kubeadm token list` columns: `TOKEN  TTL  EXPIRES  USAGES  DESCRIPTION  EXTRA GROUPS` (TTL `<forever>` for a
  never-expiring token). An expired token simply isn't listed.
- `kubeadm token create --print-join-command` prints the join command from the template
  `kubeadm join <host:port> --token <token> --discovery-token-ca-cert-hash sha256:<hash>` (one line in the game;
  the real template wraps with ` \` before `--discovery-token-ca-cert-hash`). Token format `[a-z0-9]{6}.[a-z0-9]{16}`,
  hash = 64 hex chars. The lesson uses the API endpoint `api.cluster.example:6443` (reserved example domain).
- `--ttl` help text: "The duration before the token is automatically deleted (e.g. 1s, 2m, 3h). If set to '0', the
  token will never expire" — `--ttl 0` is the lesson's security trap (a forever-valid credential that can join nodes).
- `--discovery-token-unsafe-skip-ca-verification`: "For token-based discovery, allow joining without
  --discovery-token-ca-cert-hash pinning." — the other trap (the node can't verify it's talking to the real cluster).
- **Expired token** — `kubeadm join` prints `[preflight] Running pre-flight checks`, then keeps retrying discovery for
  the discovery timeout (**5 min**, `DiscoveryTimeout`), then fails:
  ```
  error execution phase preflight: couldn't validate the identity of the API Server: could not find a JWS signature in the cluster-info ConfigMap for token ID "<token-id>"
  To see the stack trace of this error execute with --v=5 or higher
  ```
  (`<token-id>` = the 6 characters before the dot.) [K8S discovery/token/token.go, discovery.go, workflow/runner.go,
  util/errors/errors.go]
- **Successful worker join** (order as in the code; preflight warnings could appear in between) [K8S
  cmd/phases/join/{preflight,kubelet}.go, util/config/cluster.go, phases/kubelet, util/apiclient/wait.go, cmd/join.go]:
  ```
  [preflight] Running pre-flight checks
  [preflight] Reading configuration from the "kubeadm-config" ConfigMap in namespace "kube-system"...
  [preflight] Use 'kubeadm init phase upload-config kubeadm --config your-config-file' to re-upload it.
  [kubelet-start] Writing kubelet configuration to file "/var/lib/kubelet/instance-config.yaml"
  [kubelet-start] Writing kubelet configuration to file "/var/lib/kubelet/config.yaml"
  [kubelet-start] Writing kubelet environment file with flags to file "/var/lib/kubelet/kubeadm-flags.env"
  [kubelet-start] Starting the kubelet
  [kubelet-check] Waiting for a healthy kubelet at http://127.0.0.1:10248/healthz. This can take up to 4m0s
  [kubelet-check] The kubelet is healthy after <duration>
  [kubelet-start] Waiting for the kubelet to perform the TLS Bootstrap

  This node has joined the cluster:
  * Certificate signing request was sent to apiserver and a response was received.
  * The Kubelet was informed of the new secure connection details.

  Run 'kubectl get nodes' on the control-plane to see this node join the cluster.
  ```
  `<duration>` is Go's duration format, e.g. `1.002345678s`. (Docs show an older closing sentence — use the code's.)
  Healthz address/port are the kubelet defaults (127.0.0.1:10248) [derived].
- After joining, the node is `NotReady` until the CNI agent DaemonSet Pod runs on it, then `Ready` (tens of seconds in
  the lesson) [derived]. Exact NotReady condition message: UNCONFIRMED — say "network plugin not ready yet" in a `#`
  comment or caption, don't print it as output.
- Preparing the server (Ubuntu, containerd, swap off, kubelet/kubeadm/kubectl **1.37.3** from pkgs.k8s.io v1.37 held)
  follows lesson 3's install facts; the lesson treats it as already done ("prepared last week").

## 4. QoS classes, limits and OOM kills [DOCS pod-qos, manage-resources-containers; K8S kubelet]

- **Guaranteed**: every container has CPU and memory requests and limits, each limit equal to its request.
  **Burstable**: not Guaranteed, and at least one container has a CPU or memory request or limit.
  **BestEffort**: no container has any CPU/memory request or limit. `kubectl describe pod` prints `QoS Class:  <class>`.
- `oom_score_adj` set by the kubelet [K8S `pkg/kubelet/qos/policy.go`; DOCS node-pressure-eviction]:
  Guaranteed **-997**, BestEffort **1000**, Burstable `min(max(2, 1000 - (1000 × memoryRequestBytes) /
  machineMemoryCapacityBytes), 999)`; `system-node-critical` Pods also get -997. The kernel kills the highest
  effective score first → low-QoS containers using much more than they requested die first.
- A container that exceeds its **memory limit** is OOM-killed by the kernel and restarted per `restartPolicy` — the Pod
  stays on its node; neighbours are unaffected. That's the point of setting limits on a leaky app.
- How it looks:
  - `kubectl get pods` STATUS shows the last termination reason briefly — `OOMKilled` — then `CrashLoopBackOff` while
    the kubelet waits to restart it; RESTARTS counts up. (STATUS = the container's waiting/terminated reason
    [K8S printers.go].)
  - `kubectl describe pod`: `Last State:     Terminated`, `Reason:       OOMKilled`, `Exit Code:    137`,
    `Restart Count:  <n>` [DOCS manage-resources-containers example].
  - Event: `Warning  BackOff  …  kubelet  Back-off restarting failed container <container> in pod <pod>_<ns>(<uid>)`
    [K8S kuberuntime_manager.go + util/format/pod.go].
  - Restart back-off: starts at **10 s**, doubles, capped at **300 s** (`backOffPeriod`, `MaxContainerBackOff`); reset
    after the container runs fine for a while (docs: e.g. 10 minutes) [K8S kubelet.go, defaults.go; DOCS pod-lifecycle].

## 5. Node-pressure eviction [DOCS node-pressure-eviction; K8S `pkg/kubelet/eviction`]

- Default hard threshold on Linux: **`memory.available<100Mi`** (also nodefs.available<10%, imagefs.available<15%,
  nodefs.inodesFree<5%, imagefs.inodesFree<5%). The kubelet checks every **10 s** (housekeeping interval).
- When the threshold is met: node condition `MemoryPressure` True (reasons/messages in §2), taint
  **`node.kubernetes.io/memory-pressure:NoSchedule`** (no new Pods there), node event
  `Warning  EvictionThresholdMet  …  kubelet  Attempting to reclaim memory`. The condition stays True at least
  **5 min** after pressure ends (`eviction-pressure-transition-period`, default `5m`).
- **Which Pods go first** (docs): ranked by (1) whether usage exceeds requests, (2) Pod priority, (3) usage relative to
  requests. So: BestEffort/Burstable Pods using more than they requested go first (by priority, then by how far over),
  Guaranteed Pods and Burstable Pods under their requests last. Docs: the kubelet does **not** use the QoS class itself,
  but QoS predicts the order for memory.
- The evicted Pod gets phase `Failed`, reason **`Evicted`**, and a message built from [K8S helpers.go]:
  `The node was low on resource: memory. ` + `Threshold quantity: 100Mi, available: <avail>. ` + per offending
  container `Container <name> was using <usage>, request is <request>, has larger consumption of memory. `
  e.g. `The node was low on resource: memory. Threshold quantity: 100Mi, available: 91236Ki. Container resizer was using 21843204Ki, request is 0, has larger consumption of memory. `
  (quantities in binary form: `Ki`/`Mi`/`Gi`; a BestEffort request prints `0`.) Same text as a `Warning  Evicted`
  event on the Pod. `kubectl get pods` STATUS shows **`Evicted`**; the failed Pod object stays until deleted
  (`kubectl delete pods -n <ns> --field-selector=status.phase=Failed`). Its Deployment creates a replacement
  elsewhere — so a leaking BestEffort app just moves and does it again [derived].
- Known issue (docs): if memory grows faster than the kubelet's polling, the kernel OOM killer acts before eviction —
  then the oom_score_adj order in §4 decides who dies.

## 6. Priority and preemption [DOCS pod-priority-preemption; K8S scheduler preemption, `pkg/apis/scheduling`]

- `PriorityClass` (cluster-scoped, `scheduling.k8s.io/v1`): `value` up to **1000000000** for user classes (larger is
  reserved), optional `globalDefault` (only one), `description`, `preemptionPolicy` (default `PreemptLowerPriority`,
  or `Never`). Pods without a class get priority **0** unless a global default exists.
- Built-in: `system-cluster-critical` = **2000000000**, `system-node-critical` = **2000001000** — for critical system
  components. Giving an app these (or giving every app "high") defeats the point — lesson trap. Admins can use
  ResourceQuota with a PriorityClass scope to limit who uses high classes [DOCS resource-quotas].
- Unknown class name → admission error `no PriorityClass with name <name> was found` (`pods "<pod>" is forbidden: …`).
- `kubectl describe pod`: `Priority:  <n>` and `Priority Class Name:  <name>`.
- When a pending Pod could fit by removing lower-priority Pods, the scheduler sets its `nominatedNodeName`, deletes the
  victims (they get their **graceful termination period**), then schedules it. Victim event:
  `Normal  Preempted  …  default-scheduler  Preempted by pod <preemptor-uid> on node <node>` [K8S executor.go;
  `pod` is the entity type string]. PDBs are respected **best effort** only [DOCS].
- Victims of a Deployment are recreated and go `Pending` (low priority, no room) — expected for batch.

## 7. ResourceQuota and LimitRange [K8S apiserver resourcequota admission, `pkg/quota`; DOCS]

- A namespace ResourceQuota (e.g. `requests.cpu: "8"`, `requests.memory: 16Gi`, `limits.memory: 32Gi`, `pods: "20"`)
  caps the namespace total. Creating a Pod that would exceed it is rejected:
  `pods "<pod>" is forbidden: exceeded quota: <quota>, requested: <res=val,…>, used: <res=val,…>, limited: <res=val,…>`
  (only the resources that would be **exceeded** are listed, sorted by name, comma-joined as `name=value`; e.g.
  `requested: requests.cpu=500m, used: requests.cpu=8, limited: requests.cpu=8`).
- With a quota on cpu/memory, containers **must** state those values:
  `pods "<pod>" is forbidden: failed quota: <quota>: must specify limits.memory for: <c1>,<c2>; requests.cpu for: <c1>`
  (resources sorted, each `<res> for: <containers>`, joined `; `).
- A Deployment's Pods are created by its ReplicaSet, so the user sees no error on `kubectl apply`; the ReplicaSet gets
  `Warning  FailedCreate  …  replicaset-controller  Error creating: <the forbidden message>` and the Deployment shows
  fewer ready replicas [K8S controller_utils.go] (event source name `replicaset-controller`: UNCONFIRMED; show only
  Type/Reason/Message).
- **LimitRange** `default` / `defaultRequest` fill in missing limits/requests at admission — the docs' recommended
  companion to a quota so Pods without values are still admitted [DOCS memory-default-namespace].
- Docs caveat: anyone with full write access to a namespace can delete its ResourceQuota.

## 8. HorizontalPodAutoscaler [K8S `pkg/controller/podautoscaler`, printers.go; DOCS horizontal-pod-autoscale]

- Checks every **15 s**; `desiredReplicas = ceil(currentReplicas × currentMetric / targetMetric)`, 10 % tolerance.
  CPU utilization is measured **against requests** — so request sizing changes HPA behavior too.
- Default scale-up: no stabilization; at most +100 % or +4 Pods per 15 s, whichever is more. Scale-down: 300 s
  stabilization window.
- `kubectl get hpa` columns: `NAME  REFERENCE  TARGETS  MINPODS  MAXPODS  REPLICAS  AGE`; REFERENCE
  `Deployment/web-frontend`; TARGETS `cpu: 140%/70%` (`<unknown>` before metrics arrive).
- Event: `Normal  SuccessfulRescale  …  New size: <n>; reason: cpu resource utilization (percentage of request) above target`.
- At the ceiling: condition `ScalingLimited  True  TooManyReplicas  the desired replica count is more than the maximum replica count`
  (while limited by the rate instead: `ScaleUpLimit  the desired replica count is increasing faster than the maximum scale rate`).
- The HPA adds Pods; it doesn't add nodes. New replicas that don't fit stay `Pending` (§1). (Cluster autoscaling of
  bare metal isn't part of this lesson.)

## 9. Maintenance at full capacity [lesson 3 facts §Draining; derived]

- Draining a node evicts its Pods; their replacements need room elsewhere. With no headroom they go `Pending`, the
  PDB's allowed disruptions hit 0, and further evictions fail with the lesson 3 message
  `error when evicting pods/"<pod>" -n "<ns>" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`
  — the drain hangs (no `--timeout` = forever).
- Rule of thumb taught: keep at least one node's worth of free requested capacity (N+1) so any node can be drained
  [derived, a planning practice, not a Kubernetes rule].

## 10. Lesson settings (examples, not Kubernetes figures)

- Lesson 3's cluster on v1.37.3 (`kubectl get nodes` VERSION `v1.37.3`): cp-0..cp-2 (Rack A, 1U, 8 CPU, 32 GiB),
  worker-0..2 (Rack B), worker-3..5 (Rack C) — 2U, **16 CPU / 128 GiB** allocatable each (rounded; real allocatable is
  a little less than capacity). Spare **worker-6**: 2U in Rack C slot 10, same size, cabled to leaf-c1/c2 and mgmt-c.
- Namespaces: `shop` (web-frontend, payments-api, orders-api, catalog), `reports` (reports-batch), `media`
  (image-resizer, new in this lesson), `data` (postgres), `ingress-nginx`, `kube-system`.
- Requests vs real use (scenario 1 baseline): reports-batch requests **4 CPU / 8Gi** per Pod but uses ~0.3 CPU / 1.5Gi;
  right-sized to 500m / 2Gi. postgres is Guaranteed (4 CPU / 16Gi requests = limits). image-resizer starts BestEffort.
- Timings (lesson defaults, UNCONFIRMED): Deployment rollout ~30–60 s; join ~1 min after the command; node Ready ~30 s
  later; memory leak fills a node in ~4 min of sim time; HPA steps every 15 s.

## 11. Output details verified during the review (2026-12-08, [K8S] v1.37.3)

- **Event tables** (`kubectl describe pod|node|rs|hpa`) [describe.go DescribeEvents]: `Events:` then
  `  Type    Reason   Age   From   Message` and `  ----    ------   ----  ----   -------` (tab-aligned), rows
  `<Type>  <Reason>  <Age>  <From>  <Message>`. **Age is always there.** Repeated events print
  `<age> (x<count> over <first-age>)`. With no events: `Events:  <none>`.
  - Age = `duration.HumanDuration`: under 2 min `45s`, `119s`; under 10 min `3m20s` or `3m` (whole minutes);
    under 3 h `47m`; under 8 h `2h15m`; under 48 h `30h`; under 8 days `3d4h`; then `12d` (also used for the AGE
    columns of `get pods` / `get nodes`).
  - From (event source component): `default-scheduler`, `kubelet`, **`replicaset-controller`** (replica_set.go —
    no longer UNCONFIRMED), `horizontal-pod-autoscaler` (horizontal.go).
  - If the event's object has a field path, the message is printed as `<fieldPath>: <message>`. Kubelet container
    events (e.g. `BackOff`) reference the container, so describe shows
    `spec.containers{resizer}: Back-off restarting failed container resizer in pod <pod>_<ns>(<uid>)`
    [kubelet container/ref.go `spec.containers{%s}`, kuberuntime_manager.go].
- **Pod names** [controller_utils.go ComputeHash, util/rand, apiserver storage/names]:
  - Deployment Pods: `<deployment>-<pod-template-hash>-<5 random>`, e.g. `web-frontend-7c9f6d5b8-q2x7k`. The hash is
    the template's 32-bit FNV hash printed in decimal, each digit mapped to a character of `bcdfghjklmnpqrstvwxz2456789`
    (so 8–10 characters); the 5-character suffix uses the same alphabet. Changing the Pod template (e.g.
    `kubectl set resources`) creates a new ReplicaSet → **new hash** for the new Pods.
  - DaemonSet Pods: `<daemonset>-<5 random>` (e.g. `cni-agent-x7k2p`). StatefulSet Pods: `<name>-<ordinal>`
    (`postgres-0`). The generated name exists before quota admission, so quota errors name the full Pod
    (`pods "reports-export-6d8f9c7b4-x7k2p" is forbidden: …`) [derived: names are generated before validating
    admission].
- **`kubectl get pods` RESTARTS** [printers.go]: `0`, or once a container restarted `<n> (<age> ago)`, e.g.
  `1 (20s ago)`.
- **`kubectl get nodes`** [printers.go]: columns `NAME  STATUS  ROLES  AGE  VERSION`. `-o wide` adds
  `INTERNAL-IP  EXTERNAL-IP  OS-IMAGE  KERNEL-VERSION  CONTAINER-RUNTIME` — the game shows no IP addresses, so don't
  use `-o wide`; mention OS image / runtime in a `#` comment instead (as lesson 7 does).
- **`kubectl describe node` Conditions** [describe.go]: header `  Type  Status  LastHeartbeatTime  LastTransitionTime  Reason  Message`,
  then `  ----  ------  -----------------  ------------------  ------  -------`; timestamps in Go `RFC1123Z`,
  e.g. `Tue, 08 Dec 2026 14:02:11 +0000`.
- **`kubectl describe hpa`** [describe.go describeHorizontalPodAutoscalerV2]: `Name:`, `Namespace:`,
  `CreationTimestamp:` (RFC1123Z), `Reference:  Deployment/web-frontend`, `Metrics:  ( current / target )`,
  `  resource cpu on pods  (as a percentage of request):  149% (2980m) / 70%`, `Min replicas:  3`,
  `Max replicas:  10`, `Deployment pods:  10 current / 10 desired`, `Conditions:` with `Type  Status  Reason  Message`
  / `----  ------  ------  -------`, then events.
- **Quantities**: a zero quantity prints `0` (never `0Ki`). In an eviction message `available:` is the observed
  value just under the threshold, e.g. `available: 87432Ki` (100Mi = 102400Ki).
- **Alerts:** a kubeadm cluster has no alerting of its own (no monitoring stack in this lesson). HUD alerts must use
  plain words, not identifiers that look like real alert names (e.g. "Drain blocked by a PodDisruptionBudget",
  "BMC: correctable memory errors on worker-4"). `MemoryPressure` may stay: it is the real node condition type.
