# Platform Modules (`src/platforms/`)

Each supported platform lives in its own subdirectory (`src/platforms/<platform>/`) and exports a `PlatformModule` implementing the shared contract in [`src/core/contracts.ts`](../core/contracts.ts).

## Core vs. Platform Boundary

### `src/core/` (platform-neutral engine)
Owns generic primitives that have no knowledge of OpenShift, Cloud Foundry, or Kubernetes:
- **Cluster state (`cluster.ts`)**: builds `NodeState`, `PodState`, `WorkloadState`, `UpdateGroupState`, `RackLayout`, and `ServerLayout` from `ClusterSpec`.
- **Clock & RNG (`clock.ts`, `rng.ts`)**: tracks `simSeconds` and provides deterministic seedable randomness (`SeededRng`).
- **Scheduler & disruption rules (`scheduler.ts`, `disruption.ts`)**: places workloads respecting node capacity, schedulability, role exclusion, rack/node spread, and soft update taints (`preferNoSchedule`); enforces `minAvailable` and `maxUnavailable` disruption budgets during drains; evaluates continuous at-limit (`healthy === desiredHealthy` for 60m) and below-limit (`healthy < desiredHealthy` for 15m) conditions generically across workloads; drives `terminating → starting/pending → running` transitions.
- **Availability & scoring (`scoring.ts`)**: integrates per-workload uptime over simulated time, compares against `sloTarget`, and produces `ScoreReport`.

### `src/platforms/<platform>/` (platform-specific behavior)
Owns how a real platform performs an upgrade, verified against `docs/<platform>-upgrade-facts.md`:
- **Vocabulary (`PlatformVocabulary`)**: maps generic UI terms (`Node`, `UpdateGroup`, `Component`, `Drain`, `DisruptionRule`) to platform terms (`MachineConfigPool`, `ClusterOperator`, `PodDisruptionBudget`, etc.).
- **Phases & orchestration (`Simulation`)**: pre-checks, upgrade stages, component update ordering, node rollout rules (`maxUnavailable`, ordering, pauses, canaries), failure modes, and alert names.
- **Captions & challenge decisions**: newcomer-friendly narration and realistic admin choices (`Decision` / `PlayerAction`), plus debrief commentary explaining what a seasoned admin would do.

The 3D scene (`src/scene/`) and UI (`src/ui/`) read only `ClusterSnapshot`, `SimEvent`, and `ScoreReport` from `src/core/contracts.ts`. Adding a new platform never requires changes to `src/core/`, `src/scene/`, or `src/ui/`.

## Implemented Platform Modules

- **`src/platforms/openshift/`**: bare-metal OpenShift 4.x upgrade (`ClusterOperator` runlevels, `MachineConfigPool`, PDB drains, CVO).
- **`src/platforms/cloudfoundry/`**: vSphere Ops Manager & Elastic Application Runtime (EAR) upgrade (`BoshDeployEngine`, canaries, AZ-by-AZ `max_in_flight`, stemcell VM recreation, Diego evacuation, Gorouter `drain_wait`).
  - **Vocabulary**: `node` → `"VM"`, `group` → `"Instance group"`, `component` → `"Tile"`, `drain` → `"Drain"`, `disruptionRule` → `"none (Diego evacuation)"`, `host` → `"vSphere host"`, `workloadInstance` → `"App instance"`, `operation` → `"Apply Changes"`.

## Adding Future Platforms (Notes Only — Do Not Implement Without a Facts File)

Per `AGENTS.md`, each new platform must first have a verified `docs/<platform>-upgrade-facts.md` file before implementation.

### `src/platforms/kubernetes/` (Upstream `kubeadm` Upgrade)
- **Vocabulary**: `node` → `"Node"`, `group` → `"Node Group"`, `component` → `"Control Plane Component"`, `drain` → `"Drain"`, `disruptionRule` → `"PodDisruptionBudget"`.
- **Components (`ComponentState`)**: `kube-apiserver`, `kube-controller-manager`, `kube-scheduler`, `etcd`, `coredns`, `kube-proxy`, and `kubelet`, updated strictly in kubeadm order (primary control-plane `kubeadm upgrade apply`, secondary control-plane `kubeadm upgrade node`, then kubelet/kubectl package upgrades and node drains).
- **Update groups (`UpdateGroupState`)**: control-plane nodes (sequential `maxUnavailable: 1`) vs. worker node groups (configurable concurrency). Unlike OpenShift, there is no CVO or MachineConfigOperator automating OS images in-place; the module models explicit control-plane `kubeadm` phases followed by worker node `cordon → drain → kubelet upgrade → uncordon`.
