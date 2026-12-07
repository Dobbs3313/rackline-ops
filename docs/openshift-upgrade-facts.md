# OpenShift 4.x upgrade — verified facts (source of truth for lesson 1)

Checked 2026-12-07 against the OpenShift 4.22 docs (built from `openshift/openshift-docs`
branch `enterprise-4.22`, rendered at docs.redhat.com "Updating clusters" and "Machine
configuration"), `openshift/machine-config-operator` main, `openshift/cluster-version-operator`
main, the CVO dev guide in `openshift/enhancements`, `openshift/runbooks`, and Red Hat's
product life-cycle data. Short names: **UPD** = Updating clusters, **MC** = Machine
configuration, **MCO**/**CVO** = the GitHub repos. Items marked UNCONFIRMED must not be
presented as fact in captions.

## Versions for the default lesson

| Version | GA | EUS | Notes |
|---|---|---|---|
| 4.22 | 2026-06-09 | yes | newest 4.x minor; Kubernetes 1.35; 4.22.24 is the newest z in its release notes |
| 4.21 | 2026-02-03 | no | |
| 4.20 | 2025-10-21 | yes | |
| 5.0 | 2026-11-03 | — | new life cycle; official 4.22 → 5.0 path is UNCONFIRMED, don't use it yet |

- Default lesson: a minor update **4.21 → 4.22**, shown as `4.21.0 → 4.22.24` until the user
  supplies their real versions (both releases exist; whether that exact z-to-z edge is in the
  graph is UNCONFIRMED, so captions must not claim a specific edge). Keep versions in config.
- No API-removal admin-ack applies to 4.21 → 4.22 on bare metal (the only one is for
  Azure/vSphere boot images).

## Before the update (pre-checks to show)

- Channel decides what's offered: `candidate-4.y` (early, unsupported), `fast-4.y` (GA, fully
  supported), `stable-4.y` (same releases after a delay; default), `eus-4.y` (even minors only).
  A 4.y channel offers updates within 4.y and from 4.y-1 to 4.y.
- The OpenShift Update Service (OSUS) graph: vertices are releases, edges are safe paths. The
  CVO lists `availableUpdates` and `conditionalUpdates` (known risks evaluated for this cluster).
- Minor versions can't be skipped: 4.y → 4.y+1 → 4.y+2. The CVO precondition
  `ClusterVersionGiantHop` rejects multi-minor jumps. Skipping z-streams is fine.
- `Upgradeable=False` on any ClusterOperator blocks minor updates (not z-streams) unless
  forced; `ClusterNotUpgradeable` alert after > 1 h. Missing admin-acks (configmap
  `openshift-config/admin-acks`) show as `Upgradeable=False`, reason `AdminAckRequired`.
- Red Hat's checklist (show a subset): recent etcd backup (it's not a rollback mechanism;
  rollback is unsupported), OLM operators compatible, all MachineConfigPools Updated and not
  paused (unless doing a canary), all `Upgradeable=False` resolved, PDBs reviewed,
  MachineHealthChecks paused, all nodes Ready, critical alerts resolved, enough spare
  capacity, `oc` at the target version. `oc adm upgrade recommend` checks alerts
  (critical, node, PDB, image pull, update precheck).

## What the Cluster Version Operator (CVO) does

1. Admin sets the target (`spec.desiredUpdate`); the CVO resolves it via the OSUS graph.
2. Verifies the release image's integrity and Red Hat signatures.
3. Runs a job (`version-<version>-<hash>` in `openshift-cluster-version`) that pulls the
   release image and extracts its manifests.
4. Validates manifests and runs preconditions; records `status.desired` and a history entry.
5. Applies manifests by **runlevel**: lower runlevels first; different components in the same
   runlevel in **parallel**. It moves to the next runlevel only when every ClusterOperator in
   the current one is `Available=True`, `Degraded=False` and reports the new version.
   The CVO updates itself first; its pod restarts on the new version and carries on.

Representative ClusterOperator order (runlevel; `∥` = parallel). Exact ordering inside
runlevel 50 is UNCONFIRMED; show it as one parallel group:

1. 10 — config-operator
2. 20 — etcd ∥ kube-apiserver (kube-apiserver often takes 10+ minutes)
3. 25 — kube-controller-manager ∥ kube-scheduler
4. 26 — cloud-controller-manager
5. 30 — machine-api ∥ control-plane-machine-set
6. 31 — baremetal (bare-metal clusters)
7. 50 — parallel group: openshift-apiserver, authentication, openshift-controller-manager,
   cloud-credential, service-ca, machine-approver, kube-storage-version-migrator, ingress,
   image-registry, console, monitoring, storage, csi-snapshot-controller, node-tuning, insights,
   openshift-samples, cluster-autoscaler, operator-lifecycle-manager (+ -catalog, -packageserver)
8. 51 — olm
9. 70 — network ∥ dns
10. 80 — **machine-config** (last; this is what starts node updates)

Slow-update messages: the CVO flags an operator as slow after 30 min; machine-config gets
90 min. Typical CVO phase (before node reboots): **60–120 minutes**.

## When the cluster says "Completed"

- **The cluster reports as updated once the control plane is done, usually before all nodes
  are.** `oc get clusterversion` effectively reports the control plane's version.
- The `master` pool is required for the upgrade: the machine-config ClusterOperator doesn't
  report the new version until the master pool is Updated, and the CVO waits for that.
- **Worker nodes keep updating after ClusterVersion says Completed.** Show this explicitly.

## Node updates (Machine Config Operator)

- **Master and worker pools roll out at the same time**, each by its own `maxUnavailable`.
  Do not show control plane first and workers afterwards.
- `maxUnavailable` defaults to **1 for every pool**. Red Hat: update control-plane nodes one at
  a time; never set the master pool to 3. (The code would honor a higher master value; the
  lesson keeps master at 1.)
- Node order: alphabetical by zone, oldest first within a zone; with no zones (typical bare
  metal) oldest first. The control-plane node hosting the MCO pod goes last among masters.
- Per node:
  1. **Cordon** (unschedulable; also gets an `UpdateInProgress:PreferNoSchedule` taint).
  2. **Drain**, respecting PodDisruptionBudgets (skips static pods such as etcd and the
     machine-config daemon itself).
  3. **Write** new files/units and the new RHCOS OS image (container image applied in place,
     atomically, with rpm-ostree).
  4. **Reboot**. Bare metal: reboot "varies significantly" and "might take more than 15
     minutes" (cloud: 1–2 min). Gen11-specific POST times are UNCONFIRMED — keep them a
     lesson setting (default ~12 min including POST).
  5. **Uncordon**; node Ready on the new version.
- Per-node progress (MachineConfigNode): UpdatePrepared → UpdateExecuted (Cordoned, Drained,
  AppliedFilesAndOS) → RebootedNode → UpdateComplete/Uncordoned → Updated → Resumed.
- Per-node time: "5 or more minutes" (more on bare metal). Red Hat's estimate:
  CVO time + (node iterations × per-node time); e.g. 3 masters + 6 workers at 5 min, workers
  `maxUnavailable` 1 → 60 + 6×5 = 90 min; with `maxUnavailable` 2 → 60 + 3×5 = 75 min.

## When a PodDisruptionBudget blocks a drain (scenario 2)

- The drain retries **forever**: each attempt times out after 90 s; retry every 1 min, then
  every 5 min after 10 min of failures.
- At **1 hour**: "drain exceeded timeout: 1h0m0s. Will continue to retry", a `DrainFailed`
  event, the node and its pool go **Degraded**, and alert **`MCCDrainError`** (warning) fires.
  (`MCDDrainError` is the pre-4.13 name; don't use it.)
- Related alerts (exact rules from `openshift/cluster-kube-controller-manager-operator`
  `release-4.22` `manifests/0000_90_kube-controller-manager-operator_05_alerts.yaml`):
  - `PodDisruptionBudgetAtLimit` (warning): current healthy **==** desired healthy (and
    expected pods > 0) **for 60 min**. A 1-replica app with `minAvailable: 1` is *always* at
    its limit, so this alert is **already firing before the upgrade starts** — and
    `oc adm upgrade recommend` checks PDB alerts, so the pre-check should surface it.
  - `PodDisruptionBudgetLimit` (critical): current healthy **<** desired healthy **for 15 min**
    (the PDB is not satisfied, e.g. pods lost to a failed node or stuck Pending). It does
    **not** fire just because a drain is blocked.
- Effect: on a worker with `maxUnavailable` 1 that pool stalls while other pools continue; a
  Degraded pool makes the MCO set `Upgradeable=False` (reason `DegradedPool`). On a master it
  blocks ClusterVersion from completing. (Master/worker split is a reading of code + docs.)
- Runbook fix: temporarily patch the PDB to `minAvailable: 0` (accepts a brief outage of that
  app). Better when possible: scale the app so the PDB can be satisfied, then drain proceeds
  with no outage. Challenge scoring: scale-up = no SLO cost; relaxing the PDB = short outage.

## Canary / paused pools (scenario 6)

- Create custom worker-based pools, label nodes into them, **pause** the pools to hold back,
  run the update (unpaused pools, including master, update), test, then unpause the rest one
  at a time. Red Hat example: canary 10 / A 30 / B 30 / C 30 nodes, 4-hour windows.
- Caveats: custom pools for control-plane nodes aren't supported; don't leave pools on
  different versions long-term; a paused pool also blocks certificate pushes
  (kube-apiserver-to-kubelet-signer CA rotation), so keep pauses short; nodes in paused pools
  are skipped; while pools are paused the cluster can't move to the next minor.

## Control Plane Only update (formerly EUS-to-EUS; scenario 6b)

- Only between even minors, e.g. **4.20 → 4.21 → 4.22**. Steps: update OLM operators; confirm
  all pools Updated; `oc adm upgrade channel eus-4.22`; pause all non-master pools (master
  can't be paused); `oc adm upgrade --to-latest` to 4.21 and wait for completion; admin-acks /
  operator updates if needed; update to 4.22; unpause — workers reboot **once**, straight to
  4.22.

## `oc adm upgrade status` (model the UI panels on it)

Three sections: **Control Plane** (assessment, target version, updating operator, completion
% and operators updated/updating/waiting, duration with estimate, then a node table with
NAME / ASSESSMENT / PHASE / VERSION / EST / MESSAGE), **Worker Upgrade** (per-pool assessment,
completion like "50% (1/2)", then per-pool node tables: Outdated / Progressing / Completed),
and **Update Health** (SINCE / LEVEL / IMPACT / MESSAGE).
