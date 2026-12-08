# Bare-metal OpenShift 4.22 when the network blinks — switches, bonds, unreachable nodes — verified facts
(source of truth for lesson 7)

Checked 2026-12-08 against (pinned commits; docs.redhat.com refuses fetchers, so the docs source was read):
- **[DOCS]** `openshift/openshift-docs` `enterprise-4.22` @ `07137087bee8`
- **[K8S]** `kubernetes/kubernetes` `release-1.35` @ `579a3906`; **[WEB]** `kubernetes/website` `release-1.35` @ `8817d358`
- **[OKUBE]** `openshift/kubernetes` `release-4.22` @ `677c1891` (same defaults as upstream for everything below)
- **[API]** `openshift/api` `release-4.22` @ `5e2e4913`; **[KCMO]** `openshift/cluster-kube-controller-manager-operator`
  `release-4.22` @ `cab37a8b`; **[KASO]** `openshift/cluster-kube-apiserver-operator` `release-4.22` @ `b99173ad`
- **[MCO]** `openshift/machine-config-operator` `release-4.22` @ `99ef26543043`; **[RTCFG]**
  `openshift/baremetal-runtimecfg` `release-4.22` @ `aa922cd6455b`; **[INST]** `openshift/installer` `release-4.22` @ `c6b3bac003b3`
- **[OC]** `openshift/oc` `release-4.22` @ `c8d0abcf` (vendors `k8s.io/kubectl` / `client-go` v0.35.9 unchanged)
- **[CMO]** `openshift/cluster-monitoring-operator` `release-4.22` @ `5a6feabe4f`; **[CEO]** `openshift/cluster-etcd-operator`
  `release-4.22` @ `8e1795a016`; `openshift/runbooks` master @ `87ceebc852`; `openshift/node_exporter` `release-4.22` (1.10.2)
- **[LNX]** Linux `drivers/net/bonding` (master @ `36727e33dc6a`, identical labels in v5.14 and CentOS Stream 9 @ `4522fe817af4`)
- **[KA]** keepalived `doc/man/man5/keepalived.conf.5.in` (master @ `e58beda104da`; the version in the 4.22 image is unconfirmed)

Rules (same as every facts file): strings in `code` are verbatim and may be shown as terminal output.
**[derived]** = worked out from source code or rule expressions, not stated in a doc — fine to simulate,
but captions say "about" and never present it as a documented guarantee. **UNCONFIRMED** = must not be
stated or shown as fact. **[lesson setting]** = a number the lesson picks (e.g. how long a switch takes to
reboot); label it as an example, never as a vendor figure. Never show vendor switch CLI — the network team
works the switches; the player is the platform admin.

Lesson cluster: lesson 1's bare-metal cluster after its upgrade — `cp-0..cp-2` (Rack A), `worker-0..2`
(Rack B), `worker-3..5` (Rack C), **OpenShift 4.22.24**, Kubernetes 1.35, RHCOS on RHEL 9.8 packages, installed
with the installer-provisioned (IPI) bare-metal method, OVN-Kubernetes, OpenShift-managed load balancer
(keepalived + haproxy). Every node: `bond0` = `ens1f0` (to leaf 1) + `ens1f1` (to leaf 2), mode
`active-backup`, `miimon` 100, no primary. The cluster has `spec.workerLatencyProfile: Default` set
explicitly (see §4 for why that matters). No zone labels on nodes.

## 1. Bonds on OpenShift nodes

- Bonds are set per host at install time in `install-config.yaml` `networkConfig` (NMState). [DOCS
  ipi-install-configuring-host-network-interfaces-in-the-install-config-yaml-file.adoc]: it "supports other
  NMState features such as VLAN, VXLAN, bridges, bonds, routes, MTU, and DNS resolver settings."
- After install: "After deploying the cluster, you cannot change the networkConfig configuration setting
  … Use the Kubernetes NMState Operator to make changes to the host network interface after deployment."
  And: "You cannot modify an existing br-ex bridge, an OVN-Kubernetes-managed Open vSwitch bridge, or any
  interfaces, bonds, VLANs, and so on that associate with the br-ex bridge. However, you can configure a
  customized br-ex bridge." [DOCS k8s-nmstate-updating-node-network-config.adoc]
- Bond modes (worded for OpenShift Virtualization; no general statement for br-ex found): "only supports
  the following bond modes": `mode=1 active-backup`, `mode=2 balance-xor`, `mode=4 802.3ad`; "Other bond
  modes are not supported." [DOCS virt-example-bond-nncp.adoc]
- Switch side: "The balance-xor and 802.3ad bond modes require switch configuration to establish an
  "EtherChannel" or similar port grouping." / "The active-backup bond mode does not require any switch
  configuration." [DOCS virt-example-bond-nncp.adoc]. The telco core reference design uses 802.3ad and
  says "The top-of-rack networking equipment must support and be configured for multi-chassis link
  aggregation (mLAG) technology." [DOCS telco-core-networking.adoc]. A general "use active-backup" or
  "use LACP" recommendation is **UNCONFIRMED** — the lesson uses active-backup because it needs no switch
  configuration, and says only that.
- Example NMState bond (verbatim, may be shown in a YAML panel):
  ```
      - name: bond0
        type: bond
        state: up
        link-aggregation:
          mode: active-backup
          options:
            miimon: '140'
          port:
          - eth1
          - eth2
  ```
  "miimon is used to inspect the bond link every 140ms." (The lesson cluster uses 100; show 140 only in
  this doc example.)
- Only `fail_over_mac` `0` (none) is supported [DOCS nw-kernel-bonding.adoc].
- **active-backup with no primary [derived from Linux bonding]:** one member carries traffic; when it
  goes down the bond makes the other member active; when the first comes back it stays the backup (no
  failback without a primary). If both members are down the node has no network at all.

### `/proc/net/bonding/bond0` (Linux `bond_procfs.c`; same labels in 5.14, CentOS Stream 9 and mainline)

Shown with `oc debug node/<node> -- chroot /host cat /proc/net/bonding/bond0`. Line formats, in order
(a blank line after the header and before each member block):

```
Ethernet Channel Bonding Driver: v<kernel release>

Bonding Mode: fault-tolerance (active-backup)
Primary Slave: None
Currently Active Slave: ens1f1
MII Status: up
MII Polling Interval (ms): 100
Up Delay (ms): 0
Down Delay (ms): 0
Peer Notification Delay (ms): 0

Slave Interface: ens1f0
MII Status: down
Speed: Unknown
Duplex: Unknown
Link Failure Count: 1
Permanent HW addr: <mac>
Slave queue ID: 0

Slave Interface: ens1f1
MII Status: up
Speed: 25000 Mbps
Duplex: full
Link Failure Count: 0
Permanent HW addr: <mac>
Slave queue ID: 0
```

- The header carries the full kernel release (RHEL 9 kernels are 5.14.0-based; the exact RHCOS 4.22
  kernel release is **UNCONFIRMED**) — the game shows `Ethernet Channel Bonding Driver: v5.14.0-…`
  with the literal `…`, never an invented release string.
- `Permanent HW addr:` — always show `xx:xx:xx:xx:xx:xx`; never a real-looking MAC address.
- Member `MII Status:` values: `up`, `going down`, `down`, `going back`. With updelay/downdelay 0 the
  lesson only uses `up` and `down`.
- `Speed: Unknown` / `Duplex: Unknown` for a down member is typical but NIC-driver-dependent [derived];
  fine to show.
- `Link Failure Count:` goes up by 1 each time that member goes definitely down.
- Mode strings if ever needed: `fault-tolerance (active-backup)`, `load balancing (xor)`,
  `IEEE 802.3ad Dynamic link aggregation`.
- Bond-level `MII Status: down` and `Currently Active Slave: None` when no member is up.

### Kernel log lines (Linux `bond_main.c`, identical in 5.14 / CS9 / mainline)

Form: `bond0: (slave <if>): <message>`. Verbatim messages:
- `bond0: (slave ens1f0): link status definitely down, disabling slave`
- `bond0: (slave ens1f1): making interface the new active one` (logged right after the active member
  went down)
- `bond0: (slave ens1f0): link status definitely up, 25000 Mbps full duplex`
- `bond0: now running without any active interface!` (both members down)
- `bond0: active interface up!` (a member came back after none was up)

Show them as kernel log lines of the node (e.g. in the operation log as `worker-3 kernel:` followed by the
verbatim line). Don't invent a journalctl timestamp format; a game clock prefix in the UI's own style is fine.

## 2. The API and Ingress virtual IPs (bare-metal IPI, OpenShift-managed load balancer)

- "An API virtual IP address (VIP) is used to provide failover of the API server across the control plane
  nodes." / "Once the API VIP moves to one of the control plane nodes, traffic sent from external clients
  to the API VIP routes to an haproxy load balancer running on that control plane node. This instance of
  haproxy load balances the API VIP traffic across the control plane nodes." / "The Ingress VIP moves to
  the compute nodes. The keepalived instance also manages the Ingress VIP." [DOCS ipi-install-overview.adoc]
- keepalived and haproxy run as static pods in namespace `openshift-kni-infra`; keepalived on every node,
  haproxy on control-plane nodes only [MCO templates]. Control-plane keepalived takes part in both VIPs,
  worker keepalived only in the Ingress VIP. "By default, {product-title} allows any node in the machine
  config pool to host the ingressVIP virtual IP address." [DOCS]
- **Who gets the Ingress VIP [derived from MCO keepalived templates]:** a node only qualifies while the
  ingress router on it answers its health check (`chk_ingress`, `http://localhost:1936/healthz`); a Ready
  `router-default-…` pod in `openshift-ingress` adds priority (`chk_default_ingress`, weight 50;
  `chk_ingress_ready`, weight 10). In practice the VIP sits on a node running a router pod. Game wording:
  "the Ingress VIP follows the router pods".
- **How fast it moves [derived]:** VRRP `advert_int 1`; keepalived's man page: "Advertisement timeout is
  3 * advert_int + skew_time." and "So if "advert_int" is 1, and priority is 128, the instance would
  normally wait 3.5 seconds before taking over as master." → when the holder vanishes, another eligible
  node takes over after about 3–4 seconds. No documented failover time exists — say "a few seconds".
- When the holder is cut off **with** other eligible nodes still connected, the VIP moves to one of them.
  When a whole group of nodes is cut off together (e.g. all three control-plane nodes in one rack), the VIP
  stays on one of them inside the cut-off rack — and nobody outside can reach it [derived].
- There are no alerts for keepalived/haproxy/VIPs in 4.22 (none found in CMO, MCO, baremetal-runtimecfg).
  (`HAProxyDown` exists but is about the ingress router, not the VIPs — don't use it here.)
- A user-managed load balancer (`loadBalancer.type: UserManaged`) is an install-time alternative; its GA
  status for bare metal is **UNCONFIRMED** — the lesson doesn't use it.

## 3. What happens when a node loses its network (Kubernetes 1.35 node lifecycle)

Timers (kubelet [K8S kubelet defaults] and OpenShift's kubelet.conf [MCO]):
- The kubelet renews its node **Lease** every **10 s** (lease 40 s × 0.25) and posts node status every
  `10s` (`nodeStatusUpdateFrequency`), with a full report every `5m`.
- kube-controller-manager checks node health every `5s` (`--node-monitor-period`) and marks a node
  unhealthy when it has heard nothing for the **node-monitor grace period** — **40 s** on this cluster
  (Default profile, §4).

When the grace period passes with no heartbeat [K8S node_lifecycle_controller.go]:
- The node's `Ready` condition (and MemoryPressure/DiskPressure/PIDPressure) becomes `Unknown`, reason
  `NodeStatusUnknown`, message `Kubelet stopped posting node status.`
- `oc get nodes` shows `NotReady` for any Ready status other than True (so Unknown → `NotReady`);
  `,SchedulingDisabled` is appended only if the node is cordoned. Columns: `NAME STATUS ROLES AGE VERSION`.
- Taints: `node.kubernetes.io/unreachable:NoSchedule` (added right away) and
  `node.kubernetes.io/unreachable:NoExecute` (added through a rate-limited queue — **0.1 nodes per second**,
  burst 1, i.e. about one node every 10 s; see zone rules below). (`not-ready` taints are for Ready=False,
  not for a lost node.)
- Node event: reason `NodeNotReady`, message `Node worker-4 status is now: NodeNotReady` (format
  `Node %s status is now: %s`). Each pod on it gets Ready=False (event `NodeNotReady` / `Node is not
  ready`) — so it drops out of its Service's endpoints [derived: not-ready pods aren't endpoints].
- When the node's kubelet reports again, the **kubelet** (not the controller) records the node event
  `NodeReady`, message `Node worker-4 status is now: NodeReady` (same format), because the Ready status it
  posts (True) differs from the one on the Node object (Unknown) [K8S pkg/kubelet/nodestatus/setters.go,
  kubelet_node_status.go].

Taint-based eviction [K8S taint_eviction.go, defaulttolerationseconds admission]:
- Every pod gets tolerations for `node.kubernetes.io/not-ready` and `node.kubernetes.io/unreachable`
  (`NoExecute`) with `tolerationSeconds: 300` unless it already has its own (DefaultTolerationSeconds
  admission plugin, enabled on OpenShift [KASO]).
- **300 s after the NoExecute taint** the pod is deleted (a normal delete, not an eviction — PDBs are
  **not** consulted): condition `DisruptionTarget=True`, reason `DeletionByTaintManager`, message
  `Taint manager: deleting due to NoExecute taint`; event `TaintManagerEviction` `Marking for deletion
  Pod <ns>/<pod>` (format `Marking for deletion Pod %s`).
- The pod object gets a deletionTimestamp and `oc get pods` shows **`Terminating`** — it **stays** until the
  kubelet answers again, the Node object is deleted, or someone force-deletes it. "A Pod is not deleted
  automatically when a node is unreachable." and Taint docs: "the pods that are scheduled for deletion may
  continue to run on the partitioned node." [WEB]
- **Deployment / ReplicaSet:** a terminating pod no longer counts, so the ReplicaSet creates a replacement
  **right away**, scheduled on another node with room (else `Pending`).
- **StatefulSet:** waits — "If we find a Pod that is currently terminating, we must wait until graceful
  deletion completes before we continue to make progress." [K8S stateful_set_control.go]. "StatefulSet
  ensures that, at any time, there is at most one Pod with a given identity running in a cluster." and
  "If the Node is suffering from a network partition, then try to resolve this or wait for it to resolve."
  [WEB force-delete-stateful-set-pod.md] → `postgres-0` stays `Terminating` and is **not** replaced until
  its node comes back (or someone force-deletes it).
- **DaemonSet** pods tolerate both taints with no time limit: "This ensures that DaemonSet pods are never
  evicted due to these problems." [WEB]
- When the node's network comes back: the kubelet renews its lease, `Ready` returns to `True`, the
  `unreachable` taints are removed, and the kubelet finishes terminating the pods that were deleted while it
  was away; then the StatefulSet recreates `postgres-0` [derived].
- Don't use: "Unknown" pod status (needs `NodeLost`, which nothing sets in 1.35), and the pod-lifecycle doc
  line that says pods on a lost node become `Failed` (no code does that for a node that still exists).

Force delete [K8S kubectl delete.go, same in oc v0.35.9]:
- Command: `oc delete pod postgres-0 --grace-period=0 --force` (docs: `kubectl delete pods <pod> --grace-period=0 --force`)
- Prints: `Warning: Immediate deletion does not wait for confirmation that the running resource has been terminated. The resource may continue to run on the cluster indefinitely.`
- Then: `pod "postgres-0" force deleted from <namespace> namespace` (format `%s "%s" %s` + namespace in 1.35)
  — the game shows the lesson's namespace in place of `<namespace>`.
- Docs: "Manual force deletion should be undertaken with caution, as it has the potential to violate the
  at most one semantics inherent to StatefulSet." → in the lesson it's the trap.

Zone disruption rules [K8S node lifecycle controller; flags identical in OKUBE]:
- Defaults: `--node-eviction-rate` `0.1`, `--secondary-node-eviction-rate` `0.01`,
  `--large-cluster-size-threshold` `50`, `--unhealthy-zone-threshold` `0.55`. "Zone refers to entire
  cluster in non-multizone clusters." Nodes without zone labels all share one zone; control-plane nodes
  count (whether OpenShift labels them `node.kubernetes.io/exclude-disruption` is **UNCONFIRMED** — the
  lesson counts them).
- Zone state: `FullDisruption` = no Ready nodes; `PartialDisruption` = more than 2 nodes not ready **and**
  not-ready / total ≥ 0.55; otherwise `Normal`.
- `PartialDisruption` in a zone of ≤ 50 nodes → eviction rate **0**: no new NoExecute taints, **no
  taint-based deletions** at all. (Our 9-node cluster: 3 of 9 not ready = Normal; 6 of 9 = Partial.)
- All zones in `FullDisruption` → "unless all zones in the cluster are in "fullDisruption" - in that case
  we stop all evictions." It removes the NoExecute taints and logs `Controller detected that all Nodes are
  not-Ready. Entering master disruption mode` (and `Controller detected that some Nodes are Ready. Exiting
  master disruption mode` on recovery). Docs: "the node controller assumes that there is some problem with
  connectivity between the control plane and the nodes, and doesn't perform any evictions." [WEB nodes.md]

API unreachable [K8S kubectl cmd/util/helpers.go, same in oc]:
- `Unable to connect to the server: %v` — the rest is Go's network error, not a fixed string. Show
  `Unable to connect to the server:` followed by a `#` comment ("a network timeout"), never an invented
  address or error text.

## 4. Worker latency profiles

[DOCS nodes-cluster-worker-latency-profiles-*.adoc, API config/v1 types_node.go]
- Purpose: "To avoid this problem, you can use _worker latency profiles_ to adjust the frequency that the
  Kubelet and the Kubernetes Controller Manager wait for status updates before taking action." OpenShift
  "offers two other worker latency profiles for situations where the network is experiencing higher latency
  than usual." "Setting these parameters manually is not supported."

| Profile | kubelet node-status-update-frequency | kube-controller-manager node-monitor-grace-period | kube-apiserver default-not-ready / default-unreachable toleration |
|---|---|---|---|
| `Default` | `10s` | `40s` | `300s` / `300s` |
| `MediumUpdateAverageReaction` | `20s` | `2m` | `60s` / `60s` |
| `LowUpdateSlowReaction` | `1m` | `5m` | `60s` / `60s` |

- Set with `oc edit nodes.config/cluster` → `spec.workerLatencyProfile: MediumUpdateAverageReaction`
  (`apiVersion: config.openshift.io/v1`, `kind: Node`, `name: cluster`).
- "You must move one worker latency profile at a time." — "you cannot move directly from the Default profile
  to the LowUpdateSlowReaction worker latency profile." The operator rejects it with reason
  `ProfileUpdateProhibited` and (verbatim format) `rejected update from %q to %q latency profile as extreme
  profile transition is unsupported, please set nodes.config.openshift.io/cluster object to
  workerLatencyProfile %q (or any other profile apart from rejected %q) in order to recover from this error`
  — e.g. `rejected update from "Default" to "LowUpdateSlowReaction" latency profile as extreme profile transition is unsupported, please set nodes.config.openshift.io/cluster object to workerLatencyProfile "Default" (or any other profile apart from rejected "LowUpdateSlowReaction") in order to recover from this error`.
- "Scheduling on each compute node is disabled as the change is being applied." Only the default worker
  pool. Rollout duration: **UNCONFIRMED** — [lesson setting], shown as a rolling worker update.
- Check: `oc get KubeControllerManager -o yaml | grep -i workerlatency -A 5 -B 5` → the docs' example
  output lists each condition as `- lastTransitionTime: "…"`, then `message:` (only when set — empty
  messages are omitted), `reason:`, `status:`, `type:`, between `# ...` lines → conditions
  `WorkerLatencyProfileProgressing` `False` `ProfileUpdated`; `WorkerLatencyProfileComplete` `True`
  `ProfileUpdated` message `all static pod revision(s) have updated latency profile`;
  `WorkerLatencyProfileDegraded` `False` `AsExpected`. While rolling: message `one or more static pod
  revision(s) are updating latency profile`, reason `ProfileUpdateTriggered`.
- **Why the lesson cluster sets `Default` explicitly [derived]:** the docs say the default grace period is
  40 s, but upstream Kubernetes raised it to 50 s in 1.32 and OpenShift only passes the flag when a profile
  is set; with `spec: {}` (the shipped object) the effective value is probably 50 s. Setting `Default`
  makes it 40 s by both docs and code. If a caption mentions the unset case, say "about 40–50 s".
- Pods created before a profile change keep the 300 s tolerations they were given [derived — the
  admission plugin only adds tolerations a pod doesn't already have]. Don't claim existing pods switch to 60 s.

## 5. Alerts (exact rules in 4.22)

| Alert | Fires when | for | Severity | summary / description (verbatim) |
|---|---|---|---|---|
| `NodeBondingDegraded` | a bond has a member whose MII status isn't up | `5m` | warning | `Bonding interface is degraded.` / `Bonding interface {{ $labels.master }} on {{ $labels.instance }} is in degraded state due to one or more slave failures.` |
| `NodeNetworkInterfaceFlapping` | > 2 up/down changes of one NIC in 2 min | `2m` | warning | `Network interface is often changing its status` (no period) / `Network interface "{{ $labels.device }}" changing its up status often on node-exporter {{ $labels.namespace }}/{{ $labels.pod }}` |
| `KubeNodeNotReady` | Ready not True and node **not cordoned** | `15m` | warning | `Node is not ready.` / `{{ $labels.node }} has been unready for more than 15 minutes.` |
| `KubeNodeUnreachable` | `unreachable:NoSchedule` taint present (cordoned or not) | `15m` | warning | `Node is unreachable.` / `{{ $labels.node }} is unreachable and some workloads may be rescheduled.` |
| `KubeNodeReadinessFlapping` | Ready changed > 2 times in 15 min (not cordoned) | `15m` | warning | `Node readiness status is flapping.` / `The readiness status of node {{ $labels.node }} has changed {{ $value }} times in the last 15 minutes.` |
| `etcdInsufficientMembers` | fewer than a majority of etcd members up with a leader | `3m` | critical | `etcd is reporting that a majority of instances are unavailable.` / (long text below) |
| `etcdNoLeader` | a member reports no leader | `1m` | critical | `etcd cluster has no leader.` / `etcd cluster "{{ $labels.job }}": member {{ $labels.instance }} has no leader.` |
| `etcdMembersDown` | members down or failing to reach peers | `20m` | critical | `etcd cluster members are down.` / `etcd cluster "{{ $labels.job }}": members are down ({{ $value }}).` |
| `TargetDown` | > 10 % of a job's scrape targets down | `15m` | warning | (name only) |

- `etcdInsufficientMembers` description (verbatim): `etcd is reporting fewer instances are available than
  are needed ({{ $value }}). When etcd does not have a majority of instances available the Kubernetes and
  OpenShift APIs will reject read and write requests and operations that preserve the health of workloads
  cannot be performed. This can occur when multiple control plane nodes are powered off or are unable to
  connect to each other via the network. Check that all control plane nodes are powered on and that network
  connections between each machine are functional.`
- Sources: [CMO] `assets/node-exporter/prometheus-rule.yaml` (NodeBondingDegraded),
  `assets/cluster-monitoring-operator/prometheus-rule.yaml` (NodeNetworkInterfaceFlapping, TargetDown),
  `assets/control-plane/prometheus-rule.yaml` (KubeNode*); [CEO] `manifests/0000_90_etcd-operator_03_prometheusrule.yaml`.
- node-exporter's bonding collector is on by default in 4.22; `instance` is the node name; `master` is the
  bond name (`bond0`). In 4.22 `bond.*` and `br-ex` are excluded from the netclass/netdev collectors, so
  `NodeNetworkInterfaceFlapping` can only fire for the member NICs (`ens1f0`/`ens1f1`).
- **What that means in the lesson [derived from the rules]:**
  - A leaf reload shorter than 5 min never fires `NodeBondingDegraded` — check bonds yourself between
    switches. A cable that has been down for days keeps it firing.
  - A node that lost **all** network can't be scraped, so `NodeBondingDegraded` can't fire for it;
    `KubeNodeNotReady` / `KubeNodeUnreachable` need **15 minutes** — a 10-minute outage fires nothing.
  - A cordoned node never fires `KubeNodeNotReady` (it still fires `KubeNodeUnreachable`).
  - `etcdInsufficientMembers` fires (3 min) when Prometheus (on the workers) can't reach any etcd member.
  - Alertmanager has no rule that silences node alerts when a node is unreachable (only
    severity-based inhibition of the same alert).
- Runbooks exist for `KubeNodeNotReady`, `etcdNoLeader`, `etcdMembersDown`, `etcdInsufficientMembers`,
  `KubeletDown`, `TargetDown`; none for `KubeNodeUnreachable`, `NodeBondingDegraded`,
  `NodeNetworkInterfaceFlapping`.

## 6. Other `oc` output the lesson may show

- Drain/cordon lines, already verified in `docs/openshift-virt-facts.md` §drain (kubectl v0.35.9):
  `node/<node> cordoned`, `evicting pod <ns>/<pod>`, `pod/<pod> evicted`, `node/<node> drained`, and the
  PDB retry line `error when evicting pods/"<pod>" -n "<ns>" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`
  `oc adm uncordon` prints `node/<node> uncordoned` (same kubectl cordon helper).
- `oc get pods` columns `NAME READY STATUS RESTARTS AGE` (kubectl pod printer). Use it without `-o wide`
  (that adds an IP column, and the game shows no IP addresses); name each pod's node in a `#` comment.
- `oc describe node` prints `Taints:` with `key:effect` lines and a `Conditions:` table with header
  `Type Status LastHeartbeatTime LastTransitionTime Reason Message`.
- Don't show `oc debug` banner lines (not verified) — show only the command and the file content it prints.

## 7. Lesson settings (not vendor or Red Hat figures — label as examples)

- Leaf switch upgrade: install the new image ~5 min with ports still forwarding, then reload: **ports down
  ~3 min**, then ports come back over ~30 s. Spine reload: ~4 min. Scenario variants may make a reload run
  long (e.g. 14 min) — say "this time the switch took 14 minutes to come back".
- Ingress VIP failover: ~3–4 s (derived, §2). Node goes NotReady 40 s after its last heartbeat (renewals every
  10 s, so 30–45 s after the cable drop). NoExecute taints one node per ~10 s. Deletion 300 s after the taint.
- Worker latency profile rollout: one worker at a time, ~2 min each, scheduling disabled while it applies.
- Firmware versions are generic numbers (e.g. `10.4.2` → `10.6.1`), never a vendor OS name.
