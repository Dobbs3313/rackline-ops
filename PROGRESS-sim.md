# Simulation Progress (`agy/sim`)

Covers Milestones **1**, **4**, and the scoring/decision half of **5** in `SPEC.md` (`src/core/`, `src/platforms/`, `src/lessons/`). Pure TypeScript with zero `three` or DOM dependencies.

## What's done

### 1. Platform-neutral core (`src/core/`)
- `src/core/contracts.ts`: **untouched**.
- `src/core/rng.ts`: deterministic Mulberry32 `SeededRng`.
- `src/core/clock.ts`: `SimClock` and `formatSimDuration`.
- `src/core/cluster.ts`: builds racks, servers, control-plane/worker `NodeState`s, `WorkloadState`s, and `UpdateGroupState`s from `ClusterSpec`; tracks soft update taint (`preferNoScheduleNodeIds`), degraded nodes, node/pod cloning, and `UpdateGroupState` counts.
- `src/core/scheduler.ts`:
  - `selectBestNode`: enforces `schedulable`, `lifecycle === "ready"`, `role !== "control-plane"`, and `capacityCpu - allocatedCpu >= cpuPerReplica`; strictly prefers nodes without the soft update taint; spreads replicas across distinct nodes and racks and balances CPU utilization.
  - `canEvictPod` & `evictDrainablePods`: enforces `minAvailable` and `maxUnavailable` disruption rules on every eviction.
  - `stepPods`: handles `terminating` → `starting`/`pending` → `running` transitions and automatically schedules `pending` pods when nodes return `ready` or capacity is freed.
  - `scaleWorkload`: supports runtime scale-up and scale-down.
- `src/core/scoring.ts`: `AvailabilityTracker` integrates per-workload availability over `simSeconds`, evaluates `sloTarget` compliance, and computes `ScoreReport` (`total`, `availabilityByWorkload`, `sloMet`, `mistakes`, `debrief`).
- `src/core/core.test.ts`: 8 unit tests verifying RNG determinism, clock, control-plane exclusion, soft update taint preference, disruption rules, pod lifecycle/pending transitions, availability tracking, and workload scaling.

### 2. OpenShift platform module (`src/platforms/openshift/`) & `src/platforms/README.md`
- `src/platforms/README.md`: documents `PlatformModule` / `Simulation` boundaries (`src/core/` vs `src/platforms/`), plus mapping notes for future `cloudfoundry/` (BOSH canaries, `max_in_flight`, Diego cell evacuation) and `kubernetes/` (`kubeadm`).
- `src/platforms/openshift/operators.ts`: models all 31 OpenShift `ClusterOperator`s grouped by runlevel (`Runlevel 10`, `20`, `25`, `26`, `30`, `31`, `50`, `51`, `70`, `80`), executing in parallel within each runlevel and gating advancement until every operator is `Available=True`, `Degraded=False`, and on target version (`machine-config` at Runlevel 80 last).
- `src/platforms/openshift/captions.ts`: newcomer-friendly plain-language captions with glossary `term` pop-outs for pre-checks, CVO steps, runlevels, node steps, `ClusterVersion` completion vs worker tail, `MCCDrainError`, capacity shortage, hardware faults, canary pools, and Control Plane Only updates.
- `src/platforms/openshift/simulation.ts`: `OpenShiftSimulation` implementing `Simulation`:
  - Pre-checks: channel/graph checks, minor-version skip rejection (`ClusterVersionGiantHop`), `Upgradeable=False` (`ClusterNotUpgradeable`), and paused-pool guard (`MachineConfigPoolPaused`).
  - CVO release resolution, signature verification, manifest extraction, and CVO self-update.
  - Concurrent `master` (`maxUnavailable: 1`, `cp-2` hosting MCO controller updated last) and `worker` pool rollouts, oldest node first.
  - Per-node lifecycle: `cordoned` → `draining` → `updating` (`progress` 0..1) → `rebooting` → `post` (`progress` 0..1) → `not-ready` → `ready` (version transition old → new).
  - `ClusterVersion` transitions to `toVersion` (`cluster-completed` phase) as soon as `master` pool finishes while workers keep rolling.
  - Scenarios **1–6 and 6b**:
    1. `happy-path` (hotkey `1`)
    2. `pdb-blocks-drain` (hotkey `2`): `postgres` (`1` replica, `minAvailable: 1`) blocks `worker-0` drain with 90s attempts, 1m → 5m backoff, `PodDisruptionBudgetLimit` at 15m, `MCCDrainError` + `PodDisruptionBudgetAtLimit` + `DegradedPool` at 1h while `master` completes; walkthrough/challenge decision to scale `postgres` to 2 (zero outage) vs relax PDB to `minAvailable: 0` (brief outage costing SLO).
    3. `insufficient-capacity` (hotkey `3`): tight worker CPU forces evicted pods into `pending` until rebooting servers rejoin (challenge option to scale down `reports-batch`).
    4. `node-reboot-failure` (hotkey `4`): `worker-1` faults during POST (`failed`, `power: "faulted"`, `healthLed: "red"`), fires `NodeHardwareFault`, halts `worker` pool in Degraded until remediated (`recover-failed-node`).
    5. `faster-rollout` (hotkey `5`): `worker` `maxUnavailable: 2`, halving worker rollout iterations (`6` → `3`) with tighter headroom and Red Hat timing explanation.
    6. `canary-pool` (hotkey `6`): `worker-0` updates in `worker-canary` while `worker` stays paused, then unpauses (`keep-paused-forever` warns about blocked `kube-apiserver-to-kubelet-signer` cert rotation in challenge mode).
    7. `control-plane-only` (hotkey `7`, titled `6b: Control Plane Only (4.20 → 4.22)`): `4.20.0 → 4.21.0 → 4.22.24` on control plane with `worker` paused, then single worker reboot straight `4.20.0 → 4.22.24`.
  - Challenge mode decisions (`select-target-version`, `configure-rollout`, scenario interventions) + `score()` with SLO comparison, mistakes, and admin debrief.
- `src/platforms/openshift/openshift.test.ts`: 13 comprehensive simulation tests covering all scenarios, concurrency, `ClusterVersion` early completion, PDB enforcement, 1h `MCCDrainError`, minor-skip rejection, pre-check failures, `nextStep()`, and challenge scoring.

### 3. Lesson definitions & factory (`src/lessons/`)
- `src/lessons/openshift-upgrade/cluster.ts`: SPEC defaults (`cp-0..cp-2` 1U in Rack A, `worker-0..worker-5` 2U across Racks B/C, pools `master`/`worker`/`worker-canary`, all 9 workloads with PDBs and `WORKLOAD_PALETTE` indexes `0..8`, versions `4.21.0 → 4.22.24`, `channel: "stable-4.22"`, configurable `bareMetalPostSeconds: 600`).
- `src/lessons/openshift-upgrade/index.ts`: `OPENSHIFT_UPGRADE_LESSON`.
- `src/lessons/index.ts`: exports `LESSONS` (OpenShift available + Cloud Foundry BOSH and Kubernetes kubeadm coming soon) and `createSimulation(lessonId, scenarioId, mode, seed)`.
- `src/lessons/lessons.test.ts`: 3 tests verifying `LESSONS`, error handling in `createSimulation`, and zero `three`/DOM imports in simulation sources.

## How to see it

Run the full simulation verification suite (all 4 test files, 26 tests) in `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/sim`:
```bash
npm run typecheck && npm test && npm run build && npm run check:offline
```

Start the Vite dev server (currently displays the `"Scaffold OK"` placeholder in `src/main.ts` until `scene` and `ui` are integrated in `src/main.ts`):
```bash
npm run dev
```
- Local URL printed by Vite: `http://localhost:5173/`
- Single-file offline bundle produced by `npm run build`: `dist/index.html` (can be opened directly via `file://`).

## Open questions / `TODO(facts)` notes

1. **`TODO(facts)` items kept generic/configurable (not specified in `docs/openshift-upgrade-facts.md`)**:
   - Exact per-operator timings inside Runlevel 50 and exact per-step CVO durations (`src/platforms/openshift/operators.ts`, `src/platforms/openshift/simulation.ts`).
   - Exact Gen11 bare-metal POST duration (`OPENSHIFT_LESSON_TIMING_SETTINGS.bareMetalPostSeconds = 600`, giving ~12 min reboot + POST by default).
   - Which specific control-plane node hosts the MCO controller pod (`cp-2` updates last among masters in `orderedGroupNodeIds`).
   - Exact hardware-replacement workflow in Scenario 4 (`recover-failed-node`).
2. **`postgres` default vs. Scenario 1**: `src/lessons/openshift-upgrade/cluster.ts` keeps the SPEC literal `postgres` (`replicas: 1, minAvailable: 1`) as the lesson default, while Scenario 1 (`happy-path`) overrides `postgres.replicas = 2` so happy-path drains complete without violating any PDB.
3. **Unused `worker-canary` pool in Scenarios 1–5**: `OPENSHIFT_UPGRADE_CLUSTER.groups` includes `master`, `worker`, and `worker-canary`, while `buildGroupStates` omits groups with 0 nodes from `ClusterSnapshot.groups` in Scenarios 1–5 to avoid `0/0` percentage displays in the UI.
4. **Scenario 6b hotkey**: Because `contracts.ts` specifies `hotkey: string; // "1".."9"`, Scenario 6b uses `hotkey: "7"` (`id: "control-plane-only"`).

## Contract change requests

None strictly required (`src/core/contracts.ts` was left untouched and worked cleanly). Optional quality-of-life proposals for post-merge discussion:
1. **`ComponentState.upgradeable?: boolean`**: Right now `Upgradeable=False` conditions (e.g. `AdminAckRequired`, `DegradedPool`) are communicated via `ComponentState.message` and `AlertState` (`ClusterNotUpgradeable`). Adding an optional `upgradeable?: boolean` field on `ComponentState` would let the UI render a dedicated badge without parsing `message`.
2. **Scenario hotkey range for `6b`**: `ScenarioDefinition.hotkey` currently comments `"1".."9"`, so we mapped Scenario `6b` to `"7"`. If the UI supports `"b"` or a submenu, no schema change is needed, just convention alignment.
