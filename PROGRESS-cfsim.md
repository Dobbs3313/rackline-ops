# Cloud Foundry Simulation Progress (`agy/cfsim`)

Implements Lesson 2 (Ops Manager + Elastic Application Runtime / BOSH upgrade on vSphere) across `src/core/`, `src/platforms/cloudfoundry/`, and `src/lessons/`. Zero edits were made to `src/core/contracts.ts`, `src/scene/`, `src/ui/`, `src/main.ts`, or `index.html`.

## Done

### 1. Core host/VM & evacuation primitives (`src/core/`)
- **`src/core/cluster.ts`**:
  - `buildCoreCluster` maps `ClusterSpec.hosts` to `snapshot.datacenter.servers` (preserving `name` and `zone`) and populates `NodeState.hostServerId` and `NodeState.zone` on VM nodes while keeping bare-metal Lesson 1 output identical when `hosts` is omitted.
  - Added `stopping`, `recreating`, and `starting` lifecycle handling in `setNodeLifecycleState`, `defaultHealthForLifecycle`, and `buildGroupStates` (`updatingCount`), and clears `NodeState.activity` upon returning to `ready`.
  - Updated `recomputeWorkloadAvailability` so `evacuating` Diego app instances keep counting as serving until replaced or timed out, while nodes in `stopping` / `recreating` / `starting` are marked unavailable.
  - Updated `clonePods` to preserve `PodState.reason` (e.g., `"insufficient resources: memory"`).
  - Documented that `capacityCpu` / `cpuPerReplica` remain abstract units (Diego cell memory in GB for Cloud Foundry).
- **`src/core/scheduler.ts`**:
  - Updated `selectBestNode` to prefer distinct `zone` (falling back to rack for bare metal), require positive capacity (`capacityCpu > 0`), and support optional `allowedRoles` filtering so Diego placement targets only `worker` (`diego_cell`) VMs.
- **`src/core/scoring.ts`**:
  - Added optional `mode: "quorum" | "instance-ratio"` to `AvailabilityTracker` (default `"quorum"` keeps Lesson 1 unchanged; `"instance-ratio"` tracks fractional instance availability for Cloud Foundry app instances).
- **`src/core/core.test.ts`**: Added unit tests covering `ClusterSpec.hosts` -> `servers` / `nodes` mapping, `evacuating` availability/allocation, `PodState.reason` cloning, and `instance-ratio` availability tracking.

### 2. Cloud Foundry platform module (`src/platforms/cloudfoundry/`)
- **`src/platforms/cloudfoundry/index.ts`**: Exports `cloudfoundryPlatform` (`PlatformModule` with vocabulary `node: "VM"`, `group: "Instance group"`, `component: "Tile"`, `drain: "Drain"`, `disruptionRule: "none (Diego evacuation)"`, `host: "vSphere host"`, `workloadInstance: "App instance"`, `operation: "Apply Changes"`).
- **`src/platforms/cloudfoundry/boshDeploy.ts`**: Reusable `BoshDeployEngine`:
  - Rolls instance groups in manifest order (`serial: true` sequentially, consecutive `serial: false` in parallel).
  - Runs `canaries` first and strictly in the group's first AZ; waits for all canaries to pass before rolling remaining VMs.
  - Proceeds strictly AZ by AZ (bootstrap AZ then remaining AZs alphabetically) with `computeMaxInFlightForAz` (`max(1, floor(azCount * pct / 100))` for percentage rules, Diego Cell default `4%`, `cloud_controller`/`doppler`/`loggregator_trafficcontroller`/`router` `15%`).
  - Steps every VM through `cordoned` (`executing pre-stop`) -> `draining` (`executing drain`) -> `stopping` (`stopping jobs` / `executing post-stop`) -> `recreating` (`recreating VM` with `progress` 0..1) -> `starting` (`installing packages` -> `configuring jobs` -> `executing pre-start` -> `starting jobs` with `30s–5m` watch time -> `executing post-start`) -> `ready`.
  - Diego cell evacuation marks old instances `evacuating` (serving), auctions `UNCLAIMED` replacements (preferring other AZs/cells without that app, then least loaded), removes `evacuating` copies once replacements become `running`, and enforces the `600 s` `evacuation_timeout_in_seconds` (`failed-to-evacuate-before-timeout`; `insufficient resources: memory` pending replacements stop old copies at 600 s and count as DOWN).
  - Gorouter drain models `20 s` `drain_wait` for load balancer removal and `20 s` startup route preload 503 window.
  - First failure (`canary_watch_time` `rep` failure or `600 s` `unresponsive agent` recreate timeout) halts new work, finishes in-flight VMs, leaves a mixed foundation state, skips post-deploy errands, logs exact facts-file errors, and supports resuming via `Apply Changes` after remediation.
- **`src/platforms/cloudfoundry/simulation.ts` & `captions.ts`**:
  - Implements all 7 phases (`pre-checks`, `ops-manager`, `import-tiles`, `review-changes`, `apply-director`, `apply-ear`, `errands`), `operationLog` (capped at 200 lines using real BOSH/Ops Manager task-log wording), Scenarios 1–8 from `docs/lessons/cloudfoundry-upgrade.md`, Challenge mode decisions & scoring, and plain-language captions with glossary pop-outs.
- **`src/platforms/cloudfoundry/cloudfoundry.test.ts`**: 12 Vitest tests covering foundation metadata, `computeMaxInFlightForAz`, canary-first-AZ-only invariant, strict AZ-by-AZ order, per-AZ `max_in_flight`, Scenario 1 end-to-end EAR order & zero-downtime singleton evacuation, Scenario 2 canary failure & mixed state, Scenario 3 insufficient capacity (`insufficient resources: memory` + 600 s DOWN instances), Scenario 4 singleton slow startup, Scenario 5 host failure + `bosh cck` recovery, Scenario 6 higher Diego `max_in_flight`, Scenario 7 `11.0.0` & minor-skip refusals, Scenario 8 multi-hour Push Usage Service errand + `nextStep()`, and Challenge scoring.

### 3. Lesson 2 foundation & registry (`src/lessons/`)
- **`src/lessons/cloudfoundry-upgrade/cluster.ts` & `index.ts`**: Defines the 9 `esxi-a1..c3` hosts across 3 racks/AZs (`z1/z2/z3`), 43 VMs (`ops_manager/0`, `bosh_director/0`, and 18 EAR instance groups in fixed order), 8 apps (`storefront`..`legacy-billing`, 68 GB total across nine 10 GB Diego cells = 24.4% default headroom, shrunk to 8 GB in Scenario 3), Ops Manager `3.3.11 → 11.0.4`, EAR `10.4.11 → 11.0.5`, and stemcell `Jammy 1.9073`.
- **`src/lessons/index.ts` & `lessons.test.ts`**: Makes Lesson 2 (`cloudfoundry-bosh-upgrade`) available via `cloudfoundryPlatform` and sets the Kubernetes "coming soon" entry to `"TBD"` for both versions with `machines: []`.

## How to see it

Run the full simulation verification suite inside `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/cfsim`:
```bash
npm run typecheck && npm test && npm run build && npm run check:offline
```

Observed results after final edits:
- `npm run typecheck` (`tsc --noEmit`) — passed
- `npm test` (`vitest run`) — passed: 10 test files, 77 tests total (including all 17 OpenShift Lesson 1 tests unchanged, 11 core tests, 3 lesson registry tests, and 12 Cloud Foundry tests)
- `npm run build` — passed, emitting single-file `dist/index.html` (`833.96 kB`)
- `npm run check:offline` — passed (`OK: dist/index.html is self-contained (814 KiB)`)

## Open questions

1. **`TODO(facts)` items kept configurable in `src/lessons/cloudfoundry-upgrade/cluster.ts`**:
   - Per-group VM counts (`nats` 2, `blobstore` 1, ..., `diego_cell` 9), `canaries: 1`, previous Jammy ESM build (`fromStemcell`, never surfaced in captions), vSphere VM recreate time (`240 s`), Ops Manager VM swap duration (`900 s`), and BOSH Director self-update step (`600 s`, kept generic).
2. **Scenario 8 included alongside Scenarios 1–7**:
   - `docs/lessons/cloudfoundry-upgrade.md` includes Scenario 8 (`errand-runs-hours`, hotkey `"8"`), which was implemented alongside Scenarios 1–7 (`hotkeys "1".."7"`).
3. **Review Pending Changes in Walkthrough mode**:
   - `review-pending-changes` opens a `Decision` in both Walkthrough and Challenge modes so presenters confirm the staged tiles, stemcell recreate summary, and Push Usage Service errand selection before `Apply Changes: BOSH Director` starts.

## Contract change requests

None strictly blocking compilation or unit tests (`src/core/contracts.ts` remained unmodified), with two recommended post-merge contract improvements for multi-tile/hypervisor presentation in `src/ui/` and `src/scene/`:
1. **Per-component / per-group target versions (`ComponentState.targetVersion?: string`, `UpdateGroupState.targetVersion?: string`)**:
   - In Cloud Foundry, Ops Manager & BOSH Director update `3.3.11 → 11.0.4` while EAR VMs and the EAR tile update `10.4.11 → 11.0.5`. Currently `src/ui/viewModel.ts` compares `comp.version === snapshot.toVersion` and `node.version === snapshot.toVersion`, and `src/scene/layout.ts` (`isNodeNewVersion`) treats `node.version !== snapshot.fromVersion` as already updated. Adding optional `targetVersion` (and `fromVersion` or `stemcell`) on `ComponentState` / `UpdateGroupState` / `NodeState` would let the UI and scene check each tile/VM against its own product version cleanly.
2. **Physical host fault state (`ServerLayout.power?: PowerState`)**:
   - In Scenario 5 (`host-failure`), `esxi-b2` fails underneath `diego_cell/4`. `ServerLayout` currently has no `power` / `healthLed` field, so the host server cannot directly carry `power: "faulted"` unless derived from hosted VMs or added to `ServerLayout`.
