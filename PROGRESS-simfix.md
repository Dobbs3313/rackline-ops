# Simulation Fixes Progress (`agy/simfix`)

Addresses the PodDisruptionBudget alert rule corrections and `oc adm upgrade recommend` pre-check flow across `src/core/`, `src/platforms/`, and `src/lessons/`. `src/core/contracts.ts`, `src/main.ts`, `src/scene/`, and `src/ui/` were left untouched.

## Done

### 1. Generic PodDisruptionBudget alert evaluation (`src/core/`)
- **`src/core/disruption.ts` (exported via `src/core/index.ts`)**:
  - Added `computeDesiredHealthy` (`minAvailable` -> `max(0, value)`; `maxUnavailable` -> `max(0, replicas - value)`).
  - Added `DisruptionMonitor` evaluating continuous conditions per workload from `availableReplicas` vs. `desiredHealthy`:
    - `at-limit`: `expectedPods > 0 && currentHealthy === desiredHealthy` continuously for `atLimitSeconds` (`3600s` / 60 min), with optional `preExistingAtLimitSeconds` steady-state seeding prior to sim time `0`.
    - `below-limit`: `currentHealthy < desiredHealthy` continuously for `belowLimitSeconds` (`900s` / 15 min).
  - Condition timers reset whenever the predicate stops holding, and active conditions emit resolving transitions immediately when cleared.
- **`src/core/cluster.ts`**:
  - Updated `recomputeWorkloadAvailability` (and refreshed it inside `setNodeLifecycleState`) so pods assigned to `"failed"`, `"rebooting"`, `"post"`, or `"not-ready"` nodes are not counted in `availableReplicas`.
- **`src/core/core.test.ts`**:
  - Added tests verifying `DisruptionMonitor` 60m/15m thresholds, pre-existing steady-state `at-limit` activation at `t=0`, resolution on recovery, and `below-limit` triggering when pods are lost on a failed node.

### 2. OpenShift PDB alerts & pre-check decision (`src/platforms/openshift/`, `src/lessons/`)
- **`src/platforms/openshift/simulation.ts`**:
  - Replaced the hardcoded 15m `PodDisruptionBudgetLimit` and 1h `PodDisruptionBudgetAtLimit` triggers in `stepDrainingNode` with `DisruptionMonitor` evaluation across all workloads (`PodDisruptionBudgetAtLimit` as `"warning"` and `PodDisruptionBudgetLimit` as `"critical"`).
  - Kept `MCCDrainError` (warning), `DrainFailed` node/pool degradation, and `Upgradeable=False (DegradedPool)` at 1 hour of blocked drain unchanged.
  - In Scenario 2 (`pdb-blocks-drain`), `postgres` (`1` replica, `minAvailable: 1`) starts at limit, so `PodDisruptionBudgetAtLimit` is already active at `simSeconds = 0` (`firedAtSimSeconds: -7200`, message noting it has been firing for hours); `PodDisruptionBudgetLimit` never fires in Scenario 2.
  - Added `precheck-pdb-risk` in `stepPreChecks` (modeled on `oc adm upgrade recommend` checking PDB alerts):
    - Surfaces a caption naming `postgres` and explaining the `PodDisruptionBudgetAtLimit` drain-stall risk (`src/platforms/openshift/captions.ts`).
    - **Walkthrough mode**: presenter chooses `"Proceed anyway (show what happens)"` (demonstrates the 1h `MCCDrainError` stall) or `"Fix first: scale postgres to 2"` (clears `PodDisruptionBudgetAtLimit` before CVO starts, completing with zero drain stall or outage).
    - **Challenge mode**: fixing `postgres` at pre-check is the best-scoring path (`100/100`, 0 mistakes, 100% SLO) and ignoring it records a mistake; debrief entries in both paths explain that fixing at pre-check is the best-scoring path.
- **`src/lessons/openshift-upgrade/index.ts`**: updated Scenario 2 summary to note `PodDisruptionBudgetAtLimit` at pre-check.
- **`src/platforms/README.md`**: documented `src/core/disruption.ts` under the core boundary.
- **`src/platforms/openshift/openshift.test.ts`**: updated Scenario 2 walkthrough/nextStep assertions and added dedicated tests for `PodDisruptionBudgetAtLimit` at `t=0` in Scenario 2, absence of `PodDisruptionBudgetLimit` in Scenario 2, Scenario 2 pre-check decisions in both Walkthrough and Challenge modes, and generic `PodDisruptionBudgetLimit` firing at 15m when `healthy < desiredHealthy`.

## How to see it

Run all checks inside `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/simfix`:
```bash
npm run typecheck && npm test && npm run build && npm run check:offline
```

Observed results after final edit:
- `npm run typecheck` — passed (`tsc --noEmit`)
- `npm test` — passed (9 test files, 61 tests total: 10 in `core.test.ts`, 17 in `openshift.test.ts`, 3 in `lessons.test.ts`, plus contract/scene/ui tests)
- `npm run build` — passed, emitting only `dist/index.html`
- `npm run check:offline` — passed (`dist/index.html` self-contained, 1 KiB)

## Open questions

- **Pre-existing alert timestamp tooltip in UI**: For pre-existing `PodDisruptionBudgetAtLimit` alerts (`firedAtSimSeconds: -7200`), `summarizeAlerts` in `src/ui/viewModel.ts` shows `"Since 2h 00m"` accurately, while `formatClock` clamps negative timestamps to `"00:00:00"` for the hover `title`. No contract change is needed unless the UI team wants negative `firedAtSimSeconds` tooltips to render as `"before upgrade"`.

## Contract change requests

None required (`src/core/contracts.ts` was left untouched).
