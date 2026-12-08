# OpenShift Virtualization 4.22 — VMs, live migration, drains and updates — verified facts
(source of truth for lesson 6)

Checked 2026-12-07 against:
- `openshift/openshift-docs` branch `enterprise-4.22` (commit 07137087bee8), compared with `enterprise-4.21`
  (attributes: `{VirtVersion}` = 4.22, `{HCOVersion}` = 4.22.9, namespace `openshift-cnv`)
- `openshift/runbooks` master (87ceebc8529f), `kubevirt/monitoring` main (ec9f2bca193d)
- upstream code the 4.22 line is built from: `kubevirt/hyperconverged-cluster-operator` `release-1.18`
  (c5072cb), which pins **KubeVirt v1.8.4** (dfaa398). "4.22 = HCO 1.18 = KubeVirt 1.8.4" is an
  inference (HCO 1.18 builds against `openshift-4.22`, pins console plugin v4.22.1, Kubernetes 1.35)
- `oc adm drain` = kubectl drain code from `k8s.io/kubectl` v0.35.9 (openshift/oc `release-4.22`)

Rules: strings in `code` are verbatim and may be shown as terminal output. Facts tagged
**[upstream]** come from KubeVirt/HCO source, not Red Hat docs — fine to show as behavior, but Red
Hat's build could differ. **UNCONFIRMED** items must not be stated as fact. docs.redhat.com could not
be fetched (HTTP 403), so the published HTML was not compared.

Lesson cluster: lesson 1's bare-metal cluster — `cp-0..cp-2` (masters, no VMs) and `worker-0..worker-5`
— OpenShift 4.21 → 4.22.24 with OpenShift Virtualization 4.21.z → **4.22.9**. VM disks on shared
**RWX Block** storage (Ceph RBD-style CSI) unless a scenario says otherwise.

## 1. What a VM is on OpenShift

- Each VM's guest runs inside a pod: "Each virtual machine has a `virt-launcher` pod that runs the
  virtual machine instance (VMI). The `virt-launcher` pod runs an instance of `libvirt`…" Objects:
  `VirtualMachine` (vm), `VirtualMachineInstance` (vmi), `VirtualMachineInstanceMigration` (vmim).
- `oc get vm` columns: `NAME AGE STATUS READY`; STATUS is `printableStatus`, which is **`Migrating`**
  during a migration [upstream].
- `oc get vmi` columns: `NAME AGE PHASE IP NODENAME READY`; `-o wide` adds `LIVE-MIGRATABLE` and
  `PAUSED` [upstream printer columns; the runbook says to use `oc get vmis -o wide` and look for
  `False` in `LIVE-MIGRATABLE`].
- `oc get vmim` columns are only **`NAME   PHASE   VMI`** (no AGE column) [upstream CRD].
- Live migration copies memory (and for `BlockMigration`, non-shared disks) while the VM keeps
  running: "The operating system and memory state are transferred without loss of network sessions
  or running processes." Note: "Traffic passing through network interfaces to the default pod
  network is interrupted during live migration" (brief). Migration traffic is TLS-encrypted by default.

## 2. Requirements and what makes a VM not migratable

Documented requirements: "Shared storage with `ReadWriteMany` (RWX) access mode."; "Sufficient RAM
and network bandwidth."; host-model CPU VMs need nodes that support their CPU features. A dedicated
Multus migration network is "highly recommended". "The `Block` volume mode performs significantly
better than the `Filesystem` volume mode."

"You cannot live migrate virtual machines with the following configurations: Storage volume with
`ReadWriteOnce` (RWO) access mode; Passthrough features such as GPUs. Set the `evictionStrategy`
field to `None` for these virtual machines. The `None` strategy powers down VMs during node
reboots." Hostpath-provisioner VMs "cannot be live migrated and might block an OpenShift cluster
update" (workaround: `evictionStrategy: None` + `runStrategy: Always`).

The VMI condition is type **`LiveMigratable`**; True has no reason. When False, the first failing
check wins, in this order [upstream, exact reason + message]:

| Reason | Message |
|---|---|
| `InterfaceNotLiveMigratable` | `cannot migrate VMI which does not use masquerade or a migratable plugin to connect to the pod network` |
| `CPUModeLiveMigratable` (sic) | `the node "<node>" does not allow migration with host-model` |
| `HostDeviceNotLiveMigratable` | `VMI uses a PCI host devices` (GPU / PCI passthrough) |
| `SEVNotLiveMigratable` / `TDXNotLiveMigratable` | `VMI uses SEV` / `VMI uses TDX` |
| `PersistentReservationNotLiveMigratable` | `VMI uses SCSI persistent reservation` |
| `HypervPassthroughNotLiveMigratable` | `VMI uses hyperv passthrough` |
| `DisksNotLiveMigratable` | `cannot migrate VMI: PVC <pvc> is not shared, live migration requires that all PVCs must be shared (using ReadWriteMany access mode)` (RWO), or `cannot migrate VMI with non-shared HostDisk` |

- The runbooks quote an older interface message (without "or a migratable plugin") — use the one above.
- When the eviction strategy wants migration but the VMI can't: VMI event Warning `Migrated`
  `EvictionStrategy is set but vmi is not migratable; <condition message>` [upstream].
- Secondary networks (Linux bridge, localnet, SR-IOV) are not listed as blockers; SR-IOV/vGPU
  migration support in 4.22 is UNCONFIRMED — don't use them in scenarios.
- 4.22 known issue (CNV-61066): "Live migration fails if a virtual machine name exceeds 47
  characters." Keep all VM names ≤ 47 characters.
- RBAC: "In OpenShift Virtualization 4.19 and later, live migration operations are restricted to
  users who are explicitly granted the `kubevirt.io:migrate` cluster role." (cluster-admin has it.)

## 3. Live migration limits and timeouts (HyperConverged `spec.liveMigrationConfig`)

Edit with `oc edit hyperconvergeds.v1beta1.hco.kubevirt.io kubevirt-hyperconverged -n openshift-cnv`.
**4.22 known issue (CNV-78892):** non-versioned `oc get hco` / `oc edit hyperconverged` / `oc patch
hyperconverged` "now default to the v1 API" and "can behave unexpectedly or fail because the v1 API
is not yet ready for production use" — always use `hyperconvergeds.v1beta1.hco.kubevirt.io`.

| Field | Default | Meaning |
|---|---|---|
| `parallelMigrationsPerCluster` | `5` | "number of migrations running in parallel in the cluster." |
| `parallelOutboundMigrationsPerNode` | `2` | "maximum number of outbound migrations per node." |
| `bandwidthPerMigration` | 0 = unlimited | bytes/s per migration, e.g. `2048Mi` |
| `completionTimeoutPerGiB` | `150` [upstream; docs examples use 800 or 150] | seconds per GiB before the migration is canceled |
| `progressTimeout` | `150` | "canceled if memory copy fails to make progress" in this many seconds |
| `allowPostCopy` | `false` | post-copy after the completion timeout; "should not be used for critical data, or with unstable networks" |
| `allowAutoConverge` | `false` [upstream only; not in 4.22 docs — don't teach it] | |

- Completion timeout = `completionTimeoutPerGiB` × migration data size, where the size is guest
  memory (plus disks for `BlockMigration`) converted with `ScaledValue(resource.Giga)` — decimal GB,
  rounded up [upstream]. Example: 64Gi guest = 68.7 GB → 69 → 69 × 150 = **10350 s**.
- Abort messages [upstream, virt-launcher]: `Live migration stuck for <n> seconds and has been aborted`
  (progressTimeout) and `Live migration is not completed after <n> seconds and has been aborted`
  (completion timeout, post-copy off).
- Spare memory: "You must ensure that there is enough memory request capacity in the cluster to
  support node drains that result in live migrations." Approximate need: "Product of (Maximum
  number of nodes that can drain in parallel) and (Highest total VM memory request allocations
  across nodes)".
- Heavy workloads: "Keeping the `parallelMigrationsPerCluster` setting low is better when migrating
  heavy workloads." "If you are migrating multiple VMs per node at the same time, set a
  `bandwidthPerMigration` limit to prevent a large or busy VM from using a large portion of the
  node's network bandwidth."
- **MigrationPolicy** (`migrations.kubevirt.io/v1alpha1`) applies different settings (e.g.
  `allowPostCopy`, `bandwidthPerMigration`, `completionTimeoutPerGiB`) to VMs selected by VM or
  project labels; "the policy with the greatest number of matching labels takes precedence".
- Target pod pending timeouts: "live migration fails if a pod is in the `Pending` state for the
  following periods: 5 minutes: If the pod is pending because it is `Unschedulable`. 15 minutes: If
  the pod is stuck in the pending state for any reason." Message [upstream]: `unschedulable pod
  <ns>/<pod> timeout period exceeded`. "When a VMI fails to migrate, the `virt-controller` tries to
  migrate it again… these attempts can repeat indefinitely." "Only the five most recent attempts are
  held in a buffer."
- 4.22 Tech Preview note: live migration involving RHCOS 10.x workers is Tech Preview; RHCOS 9.8 is
  the default — the lesson uses RHCOS 9.8 only.

## 4. VMIM phases and names

Phases in order [upstream]: `Pending` (accepted) → `Scheduling` (target pod being scheduled) →
`Scheduled` (target pod running) → `PreparingTarget` → `TargetReady` → `Running` (memory copy) →
`Succeeded`; `Failed` from any phase.

Generated names [upstream]: drain/evacuation `kubevirt-evacuation-<5 chars>`, workload update
`kubevirt-workload-update-<5 chars>`, `virtctl migrate` `kubevirt-migrate-vm-<5 chars>`.

Events [upstream]: on the VMI Normal `SuccessfulCreate` `Created Migration <name>`; on the VMIM
Normal `SuccessfulMigration` `Source node reported migration succeeded`, Warning `FailedMigration`
`source node reported migration failed` / `Migration failed due to being canceled`.

`oc describe vmi` shows `Migration State:` with `Completed`, `Source Node`, `Target Node`,
`Target Node Address`, and `Migration Method:  LiveMigration` (or `BlockMigration`).

## 5. Eviction strategy and what a drain does to each VM

Values: `LiveMigrate`, `LiveMigrateIfPossible`, `None` (and `External` — API only, not in the 4.22
docs; don't use). VM field `spec.template.spec.evictionStrategy` overrides the cluster default in
HyperConverged `spec.evictionStrategy`. Cluster default: **`LiveMigrate` with 2 or more worker
nodes, `None` on single-node / single-worker clusters**. A VM-level change applies after "Restart
the VM to apply the changes": `virtctl restart <vm_name> -n <namespace>`.

| Strategy | Docs | Blocks upgrades |
|---|---|---|
| `LiveMigrate` | "Prioritizes workload continuity over upgrades." "If a VM blocks an upgrade, you must shut down the VM manually." | Yes |
| `LiveMigrateIfPossible` | migrates if possible, otherwise "the VMI is terminated and restarted on a different node. All memory state, network sessions, and running processes are terminated." | No |
| `None` | "The VMI is terminated and restarted on a different node." / "powers down VMs during node reboots" | No |

Recommendation: "You must set the eviction strategy of non-migratable VMs to `LiveMigrateIfPossible`,
which does not block an upgrade, or to `None`, for VMs that should not be migrated." Run strategies:
`Always`, `RerunOnFailure`, `Manual`, `Halted`; docs pair `None` with `runStrategy: Always` so the VM
comes back elsewhere. (What `RerunOnFailure`/`Manual` do after eviction is UNCONFIRMED — use `Always`.)

**Mechanism [upstream, KubeVirt 1.8.4 — there are no KubeVirt PDBs any more]:** `oc adm drain`
cordons the node and evicts each pod. The admission webhook
`virt-launcher-eviction-interceptor.kubevirt.io` intercepts evictions of `virt-launcher` pods and
always **refuses with HTTP 429** when KubeVirt takes over; drain then retries every 5 s:

- `LiveMigrate` (or `LiveMigrateIfPossible`) and migratable: the VMI is marked
  (`status.evacuationNodeName`, condition `EvictionRequested` "VMI is marked for eviction") and the
  evacuation controller creates a `kubevirt-evacuation-*` VMIM, respecting the 2-per-node / 5-per-cluster
  limits (re-checked every 5 s). Drain output:
  `error when evicting pods/"virt-launcher-<vm>-<x>" -n "<ns>" (will retry after 5s): admission webhook "virt-launcher-eviction-interceptor.kubevirt.io" denied the request: Eviction triggered evacuation of VMI "<ns>/<vm>"`
  then, while it migrates:
  `… denied the request: Evacuation in progress: Eviction triggered evacuation of VMI "<ns>/<vm>"`
  When the migration succeeds the source virt-launcher pod completes, the next retry passes and
  the drain can finish (`node/<node> drained`).
- `LiveMigrate` and **not** migratable: every retry gets
  `… denied the request: VMI <vm> is configured with an eviction strategy but is not live-migratable`
  — **no migration is created and the drain never finishes** until the VM is shut down.
- `LiveMigrateIfPossible` and not migratable, or `None`: the eviction is allowed (`evicting pod
  <ns>/<pod>` … `pod/<pod> evicted`): the VM stops; with `runStrategy: Always` a new VMI starts on
  another node (downtime = shutdown + boot).
- A migratable VM with **no room on any target** (memory, CPU features): the VMIM exists but stays
  `Pending`/`Scheduling` ("causes a migration to remain in a `Pending` or `Scheduling` state");
  after 5 minutes Unschedulable it fails and is retried.
- kubectl drain strings: `node/<node> cordoned`, `evicting pod <ns>/<pod>`, `pod/<pod> evicted`,
  `node/<node> drained`; ordinary pods blocked by a PDB:
  `error when evicting pods/"<pod>" -n "<ns>" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`
- Manual node maintenance in the docs/runbooks: `oc adm cordon <node>`,
  `oc adm drain <node> --ignore-daemonsets --delete-emptydir-data` (virt-handler is a DaemonSet),
  `oc adm uncordon <node>`. "Using a `NodeMaintenance` CR … achieves the same results as the
  `oc adm cordon` and `oc adm drain` commands" (the Node Maintenance Operator is a separate operator now).
- How long a manual `oc adm drain` retries a refused eviction depends on its `--timeout` (default:
  no limit) — don't claim more.

## 6. Cluster update 4.21 → 4.22 with VMs

- "Each minor version of OpenShift Virtualization is supported only with the corresponding OpenShift
  version." "You cannot update OpenShift Virtualization to the next minor version without first
  updating OpenShift." "Minor version updates become available when you update OpenShift to the next
  minor version." Recommended: channel **stable**, approval **Automatic**. "If OpenShift and
  OpenShift Virtualization updates are out of sync, your cluster becomes unsupported."
- So the order is: keep CNV on the current 4.21.z → update OpenShift to 4.22 → OLM then offers CNV
  4.22.9. (Requiring the latest 4.21.z first on a non-EUS path is UNCONFIRMED — say "keep it current".)
- Before the update: all OLM operators compatible with the target; MCPs not paused; "address all
  `Upgradeable=False` conditions". `ClusterNotUpgradeable` fires when an operator hasn't reported
  `Upgradeable=True` for over an hour. Whether CNV's own Upgradeable=False blocks the OpenShift minor
  update is UNCONFIRMED — don't build a scenario on it.
- HCO health check (docs): `oc get hyperconvergeds.v1beta1.hco.kubevirt.io kubevirt-hyperconverged -n openshift-cnv -o=jsonpath='{range .status.conditions[*]}{.type}{"\t"}{.status}{"\t"}{.message}{"\n"}{end}'` →
  ```
  ReconcileComplete  True  Reconcile completed successfully
  Available          True  Reconcile completed successfully
  Progressing        False Reconcile completed successfully
  Degraded           False Reconcile completed successfully
  Upgradeable        True  Reconcile completed successfully
  ```
- MCO per node: "Cordon and drain the node", update OS, "Reboot the node", "Uncordon the node";
  `maxUnavailable` default `1` per pool ("Do not change this value to `3` for the control plane
  pool"). MCO drain retries: `Drain failed. Waiting 1 minute then retrying.`, after 10 minutes
  `…Waiting 5 minutes then retrying.`; after an hour `drain exceeded timeout: 1h0m0s. Will continue
  to retry.`, the node is degraded with `failed to drain node: <node> after 1 hour` and **`MCCDrainError`**
  (warning) fires. "If the MCO fails to drain a node during an upgrade, the upgrade will not be able
  to progress/complete." (From the MCO runbook; matches lesson 1's facts — reuse lesson 1's code.)
- With the default `LiveMigrate`, VMs move off each worker before it reboots; with `maxUnavailable: 1`
  workers go one at a time. A draining node sends at most 2 VMs at once (cluster 5), so VM-dense
  nodes take longer (inference; no doc gives a number). Raising `maxUnavailable` raises the spare
  memory needed; "if `maxUnavailable` is set too high … workloads could fail to drain because a
  schedulable node cannot be found".
- "Updating OpenShift Virtualization does not interrupt network connections." "Most automatic
  updates complete within fifteen minutes." Check with `oc get csv -n openshift-cnv` (PHASE `Succeeded`).
- A migratable VM usually migrates **twice** in a 4.21→4.22 update: once when its node is drained,
  once when the CNV 4.22 workload update replaces its outdated virt-launcher (inference, hinted by
  the docs' EUS notes). `KubeVirtVMIExcessiveMigrations` needs ≥ 12 in 24 h, so a normal update stays
  under it.
- EUS-to-EUS "Control Plane Only" updates (pause worker MCPs, set `workloadUpdateMethods: []`, …) are
  out of scope for this lesson.
- 4.22 release-note gotchas worth a glossary entry: VM names > 47 chars fail to migrate; non-versioned
  `oc get hco` hits the unready v1 API.

## 7. Workload updates after the OpenShift Virtualization update

- "When you update OpenShift Virtualization, virtual machine workloads, including `libvirt`,
  `virt-launcher`, and `qemu`, update automatically if they support live migration."
- HyperConverged `spec.workloadUpdateStrategy` defaults: `workloadUpdateMethods: [LiveMigrate]`,
  `batchEvictionSize: 10`, `batchEvictionInterval: "1m0s"` (the batch settings apply only to `Evict`).
  "Because the `Evict` method shuts down VMI pods, only the `LiveMigrate` update strategy is enabled
  by default." Disable with `workloadUpdateMethods: []`.
- With only `LiveMigrate`: "VMIs that do not support live migration are not disrupted or updated."
  With both: non-migratable VMIs are evicted; with `runStrategy: Always` "a new VMI is created in a
  new pod with updated components."
- Workload-update migrations per pass ≤ `parallelMigrationsPerCluster` − active migrations; the updater
  re-checks every 30 s [upstream]. VMI event: `Created Migration <name> for automated workload update`.
- Outdated VMIs carry the label `kubevirt.io/outdatedLauncherImage` (empty value). List:
  `oc get vmi -l kubevirt.io/outdatedLauncherImage --all-namespaces`; count:
  `oc get kv kubevirt-kubevirt-hyperconverged -o json -n openshift-cnv | jq .status.outdatedVirtualMachineInstanceWorkloads`.
- Non-migratable VMs stay outdated: "Outdated VMIs will not receive the security fixes associated
  with the `virt-launcher` pod update." Fix: `virtctl stop --namespace <namespace> <vm>` with
  `runStrategy: Always` — "A new VMI spins up immediately in an updated `virt-launcher` pod… This is
  the equivalent of a restart action." "Manually stopping a _live-migratable_ VM is destructive and
  not recommended" (migrate it instead).

## 8. Manual migration commands

- `virtctl migrate <vm>` → `VM <vm> was scheduled to migrate`
- `virtctl migrate-cancel <vm>` → `VM <vm> was scheduled to migrate-cancel` (it deletes the active
  VMIM); with nothing to cancel: `Found no migration to cancel for <vm>`
- Not migratable (migration-create webhook): `Cannot migrate VMI, Reason: <reason>, Message: <message>`
  (the full line virtctl prints around it is UNCONFIRMED — show only this part).
- Already migrating: `in-flight migration detected. Active migration job (<vmim>) is currently already in progress for VMI <vm>.`
- Or create a VMIM: `oc create -f <migration>.yaml` with `kind: VirtualMachineInstanceMigration`,
  `spec.vmiName`. Cancel by deleting it: `oc delete vmim <name>`. Watch: `oc get vmim -A`.
- Web console: Virtualization → VirtualMachines → Actions → Migrate → Compute; progress on the
  Virtualization → Migrations page.

## 9. Alerts (exact)

| Alert | Severity | When | Text |
|---|---|---|---|
| `VMCannotBeEvicted` | warning | `for: 1m`, whenever a **running** VM has LiveMigrate (or migratable-only LiveMigrateIfPossible) but `LiveMigratable` is not True — **fires before any drain**, so pre-checks catch it | summary `The VM's eviction strategy is set to Live Migration but the VM is not migratable`; description `Eviction policy for VirtualMachine <vm> in namespace <ns> (on node <node>) is set to Live Migration but the VM is not migratable` |
| `OutdatedVirtualMachineInstanceWorkloads` | warning | `for: 24h` after the control-plane update, while any VMI runs in an outdated virt-launcher | summary `Some running VMIs are still active in outdated pods after KubeVirt control plane update has completed.` |
| `KubeVirtVMIExcessiveMigrations` | warning | no `for:`; a VMI migrated ≥ 12 times in 24 h | description `VirtualMachineInstance <vmi> in namespace <ns> has been migrated more than 12 times during the last 24 hours` |
| `VirtualMachineStuckOnNode` | warning | `for: 5m` in Starting/Stopping/Terminating/Error | |
| `MCCDrainError` | warning | MCO couldn't drain a node for an hour | (lesson 1 facts) |

The `VMCannotBeEvicted` runbook has errors — don't copy them: it says `LiveMigration` (the value is
`LiveMigrate`), "check `spec.conditions`" (it's `status.conditions`), and suggests setting
`evictionStrategy` to `shutdown` (not a valid value; valid: `None`, `LiveMigrate`,
`LiveMigrateIfPossible`).

## 10. Timings (lesson settings — the docs give none; UNCONFIRMED, keep in config)

- Target pod scheduling + PreparingTarget ~20–40 s; memory copy at an effective ~1 GiB/s on the
  pod network for an idle VM (a busy VM copies dirty pages again); switchover a few seconds.
- CNV operator update ~10–15 min ("Most automatic updates complete within fifteen minutes").
- VM boot after a `None` eviction: Linux ~60 s, Windows ~3 min.
- Everything else (CVO, MCO per-node update + reboot + POST) as in lesson 1's facts.
