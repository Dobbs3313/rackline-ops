# Lesson 10: When the Cluster Is Full — Kubernetes Capacity & Scheduling Progress (`agy/capacity`)

Implements Lesson 10 (`kubernetes-capacity`, "When the Cluster Is Full: Kubernetes Capacity & Scheduling") from `docs/lessons/kubernetes-capacity.md`, `docs/kubernetes-capacity-facts.md`, and `docs/kubernetes-upgrade-facts.md` on branch `agy/capacity`:
- Kubernetes v1.37.3 capacity & scheduling simulation (`src/platforms/kubernetes/capacity/`) composing Lesson 3's Kubernetes cluster, vocabulary, node-list/drain formatters, and Lesson 7's rack network topology (`withRackNetwork`): request-only scheduler (CPU & memory requests vs allocatable, never live usage), exact v1.37.3 `FailedScheduling` FitError & preemption suffix sorted with Go `sort.Strings` (omitting taint keys, updating `0/9` → `0/10` on join), priority queue & graceful preemption (`nominatedNodeId`, PDB best effort, ~30 s termination), live usage model (`kubectl top node`/`pod`, v1.37.3 `kubectl describe node` `Allocated resources` layout), kubelet memory-pressure eviction (`memory.available<100Mi`, 10 s housekeeping, `MemoryPressure` + taint + `EvictionThresholdMet`, eviction ranking strictly by usage > request → priority → excess — never QoS directly, 5-min clear period), OOM kills (`OOMKilled` → `CrashLoopBackOff`, 10 s doubling to 300 s back-off, `oom_score_adj`), `kubeadm join` & bootstrap tokens (24 h default TTL, expired-token 5-min discovery timeout + exact JWS error, `--ttl 0` and `--discovery-token-unsafe-skip-ca-verification` traps, exact v1.37.3 join success output block, `NotReady` → CNI → `Ready`), `ResourceQuota` & `LimitRange` Pod-creation admission on ReplicaSet `FailedCreate`, 15 s HPA loop (+100% or +4 per 15 s, `TooManyReplicas`/`ScaleUpLimit`, never adds nodes), N+1 drain PDB stalls, and all 8 scenarios in Walkthrough and Challenge modes with checkout-weighted SLO scoring (100/100 clean runs) and capacity debrief.
- Platform-neutral Capacity overlay UI (`src/ui/capacityPanel.ts`, `viewModel.ts`, `index.ts`, `styles.css`) displaying fleet & per-node requested-vs-used gauges, idle-but-full gap indicator, pressure/taints, Pending Pods with reasons & nominated nodes, HPAs, Failed/Evicted Pods, Quotas & LimitRanges, PriorityClasses, Join Tokens, 9-term Capacity Glossary, unjoined server filtering (`joined: false`), workload/pod OOM/QoS/priority status polish, and non-overlapping terminal + caption layout.
- Platform-neutral 3D scene visuals (`src/scene/capacity.ts`, `textures.ts`, `layout.ts`, `animation.ts`, `network.ts`, `sceneController.ts`) with dual requested/used server capacity bars, overhead Pending tray with reason chips & scheduled flight arcs, unjoined dark spare `worker-6` lighting up on join (`NotReady` amber + CNI drop-in → `Ready` green + lit cables), `MemoryPressure` glow/badge/taint, grey `Evicted` husks pile, `OOMKilled`/`CrashLoopBackOff` red flash & backoff badges, priority chevrons & QoS borders + legend, preemption fade-outs, and overhead HPA replica gauge.
- Bespoke inline SVG `"operations"` catalog artwork across all 4 platform motifs (`src/ui/art/`) and `"Operations"` activity filter chip (`src/ui/catalog/model.ts`), with 0-diff byte invariance across all other activities.
- Zero edits to `src/core/contracts.ts`, no new runtime dependencies or external network calls, Lessons 1–9 invariance preserved, and `dist/index.html` verified as a single self-contained offline HTML bundle.

## Done

### 1. Lesson 10 Cluster, Workload Tuning & Capacity Simulation (`src/lessons/kubernetes-capacity/`, `src/platforms/kubernetes/capacity/`, `src/lessons/index.ts`)
- **Cluster spec & catalog metadata (`src/lessons/kubernetes-capacity/{cluster,index}.ts`, `src/lessons/index.ts`, `src/lessons/lessons.test.ts`)**:
  - Reuses Lesson 3's bare-metal cluster on Kubernetes `v1.37.3` (`cp-0..cp-2` Rack A 1U 8 CPU / 32 GiB; `worker-0..2` Rack B & `worker-3..5` Rack C 2U 16 CPU / 128 GiB allocatable; Lesson 7's leaf/mgmt/spine/router gear via `withRackNetwork`) plus spare `worker-6` (2U Rack C slot 10, cabled to `leaf-c1/c2` & `mgmt-c`, `joined: false` initially).
  - Registered in `src/lessons/index.ts` with `platform: "Kubernetes"`, `activity: "operations"`, `level: "Intermediate"`, `minutes: 12`, objectives, skills, and all 8 scenarios (hotkeys `1`–`8`).
  - **Workload tuning summary (6 joined workers × 16 CPU = 96 CPU allocatable)**:
    - DaemonSets (`cni-agent`, `kube-proxy`, `node-exporter` at 1 CPU / 1Gi each, matching Lesson 3): `3 CPU/worker` (`18 CPU` across 6 workers).
    - `reports-batch` (`reports`): `12 × 4 CPU / 8Gi` requested (`~0.3 CPU / 1.5Gi` used, matching `docs/kubernetes-capacity-facts.md` §2 & §10; 2 per worker = `8 CPU/worker`, `48 CPU` total).
    - App & platform Pods on workers: `web-frontend` (`shop`, 3 × 2 CPU / 4Gi, HPA 3–10 @ 70%, PDB `minAvailable: 2`), `payments-api` (`shop`, 2 × 2 CPU / 4Gi, PDB `maxUnavailable: 1`), `orders-api` (`shop`, 3 × 2 CPU / 4Gi), `catalog` (`shop`, 2 × 1 CPU / 2Gi), `postgres` (`data`, 1 × 4 CPU / 16Gi **Guaranteed**, PDB `minAvailable: 1`), `image-resizer` (`media`, 2 × 0 CPU / 0Gi **BestEffort**, healthy baseline `0.4 GiB` below its `512Mi` request / `1Gi` limit), `ingress-nginx` (2 × 1 CPU / 1Gi), `coredns` (`kube-system`, 2 × 500m / 512Mi) = `25 CPU` total.
    - **Baseline**: `91 / 96 CPU = 94.8%` requested (every joined worker `15.0–15.5 CPU` = `93%–96%`, `< 2 CPU` free; `worker-3` at `15500m (96%)`), `23%–28%` CPU used.
    - **After right-sizing `reports-batch` to `500m / 2Gi`** (`-42 CPU`) and scheduling 3 new `orders-api` Pods (`+6 CPU`): `55 / 96 CPU = 57.3%` requested (within 55–60%).
- **Capacity simulation engine (`src/platforms/kubernetes/capacity/{types,scheduler,memory,quota,hpa,kubeadmJoin,formatters,captions,simulation,index}.ts`)**:
  - `scheduler.ts`: Request-only placement (ignores live usage), control-plane/not-ready/memory-pressure taints, cordons, powered-off/rebooting/failed node rejection (`isNodeCordoned`), unjoined server exclusion, exact v1.37.3 `FailedScheduling` FitError & preemption suffix sorted with ASCII `sort.Strings` (no taint keys), priority queue, and graceful preemption (~30 s, PDB best effort, `nominatedNodeId`, `Normal Preempted`).
  - `memory.ts`: QoS derivation, `computeOomScoreAdj` (`-997` / `1000` / Burstable formula), OOM kill back-off (`10s` doubling to `300s`, `OOMKilled` → `CrashLoopBackOff`, `Exit Code: 137`, `pod-crashed`), and kubelet 10 s housekeeping (`memory.available<100Mi`, `MemoryPressure` + taint + `EvictionThresholdMet`, eviction ranking strictly by usage > request → priority → excess, exact kubelet eviction message omitting the offending-container clause when under request, 5-min clear period).
  - `quota.ts`, `hpa.ts`, `kubeadmJoin.ts`, `podNames.ts`, `formatters.ts`, `captions.ts`: Verbatim v1.37.3 CLI/event formatters reusing Lesson 3's `formatKubectlGetNodesOutput` & `formatDrainPdbRetryLine`, deterministic `<deployment>-<hash>-<5>` / `<daemonset>-<5>` / `<statefulset>-<ordinal>` Pod names, ReplicaSet `FailedCreate` with verified `replicaset-controller` (§11), 15 s HPA loop (`TooManyReplicas` / `ScaleUpLimit`), bootstrap tokens (`24h` default TTL, `--ttl 0` `<forever>` trap, 5-min expired-token discovery timeout + JWS error, exact v1.37.3 join output), and 9 glossary pop-outs with `"about"` for `[derived]` timings.
  - **All 8 scenarios (Walkthrough auto-progressing cleanly with 0 modal stalls + Challenge interactive command pickers, all 22 traps, checkout-weighted SLO scoring, and capacity debrief)**:
    1. `pending-idle-cpus`: Scaling `orders-api` 3 → 6 leaves 3 `Pending` (`Insufficient cpu`) on ~25%-used workers; right-sizing `reports-batch` (`500m / 2Gi`) frees 42 CPU (traps: untaint control plane, delete Pending Pods, add CPU limits).
    2. `add-a-worker`: `worker-6` hits the 5-min expired install-day token timeout → `kubeadm token list` → `kubeadm token create --print-join-command` → `sudo kubeadm join` → `NotReady` (CNI) → `Ready` (10 nodes) (traps: re-run old command, `--ttl 0`, `--discovery-token-unsafe-skip-ca-verification`).
    3. `memory-hog`: BestEffort `image-resizer` leaks on `worker-2` → `MemoryPressure` + eviction of leaker first, then Burstable neighbor over request while Guaranteed `postgres` stays untouched → `512Mi / 1Gi` limit contains leak (`OOMKilled` → `CrashLoopBackOff`) → rollback & cleanup empties all Evicted husks (traps: reboot/cordon `worker-2`, delete evicted only).
    4. `who-gets-to-run`: Full 10-node cluster; `payments-api` 2 → 6 via `business-critical` (100000) & `batch-low` (-10) PriorityClasses preempting `reports-batch` (allowed: temporary batch scale-down; traps: `system-cluster-critical`, `globalDefault: true`, delete `reports-batch`).
    5. `noisy-namespace`: `reports-quota` blocks `reports-export` on ReplicaSet `FailedCreate` (`failed quota`) until `LimitRange` (`reports-defaults`) is applied; scaling `reports-batch` to 20 hits `exceeded quota` working as designed (traps: delete quota, huge quota).
    6. `hpa-ceiling`: Sale traffic scales `web-frontend` HPA 3 → 7 → 10 (`TooManyReplicas`) with 2 `Pending` replicas; free capacity first, then patch `maxReplicas: 16` (traps: raise max first, `minReplicas = maxReplicas`).
    7. `maintenance-no-headroom`: BMC DIMM error on `worker-4` at ~94% requested; `kubectl drain` stalls on `web-frontend` PDB (`minAvailable: 2`) until N+1 headroom is freed, then DIMM swap & `kubectl uncordon worker-4` (traps: `--disable-eviction`, delete PDB, power off without draining).
    8. `sale-weekend-challenge`: All 5 weekend beats in sequence with scheduler-capped Beat 5 packing (`<= 100%` allocatable per node), checkout-weighted SLO scoring, and full debrief.

### 2. Platform-Neutral Capacity Overlay UI (`src/ui/`)
- `src/ui/capacityPanel.ts`, `viewModel.ts`, `index.ts`, `styles.css`, `viewModel.test.ts`, `ui.test.ts`:
  - Capacity panel gated on capacity snapshot fields: fleet & per-node dual CPU/MEM requested-vs-used meters with idle-but-full gap badge, pressure/taints, Pod counts, Pending Pods with verbatim reasons & nominated nodes, HPAs (`cpu: X%/Y%`, `cpu: <unknown>/Y%`, `limitedReason`), Failed/Evicted Pods, Quotas & LimitRanges, PriorityClasses, Join Tokens (TTL / `<forever>` / expired), and 9-term Capacity Glossary.
  - Filters `node.joined === false` spare servers out of all node lists, counts, totals, and inspector pickers.
  - Surfaces `OOMKilled`/`CrashLoopBackOff`, `lastTerminationReason`, restart countdown, QoS borders, priority classes, HPA badges, and concise compact pending badges (`summarizePendingReason`) while keeping full verbatim `FailedScheduling` text in the Capacity panel, Details view, and tooltips.
  - `.hud-terminal-open` lifts `.caption-card` cleanly above the expanded terminal (`L`) at both 1920×1080 and 1600×900.

### 3. Platform-Neutral 3D Scene Visuals (`src/scene/`)
- `src/scene/capacity.ts`, `textures.ts`, `layout.ts`, `animation.ts`, `network.ts`, `sceneController.ts`, `capacity.test.ts`:
  - Dual requested/used CPU & memory bars (+ allocatable line) on server faces, overhead Pending tray with reason chips & scheduled flight arcs, dark unjoined spare `worker-6` with dim cables lighting up amber (`NotReady`, CNI drop-in) → green (`Ready`, lit cables), `MemoryPressure` amber glow/badge/taint icon, grey `Evicted` husks pile positioned cleanly below taint banners, red `OOMKilled`/`CrashLoopBackOff` flash & backoff badges, priority chevrons (`▲`/`▲▲`) & QoS borders + legend, preemption fade-outs, and overhead HPA replica gauge anchored cleanly above Rack B/C.
  - Readable in all `RoomStyle` themes (Daylight, Simple, Night); Lessons 1–9 visuals completely unchanged.

### 4. Catalog `"operations"` Artwork & Filter Chip (`src/ui/art/`, `src/ui/catalog/`)
- `src/ui/art/{scenes,primitives,index,palette,gallery,art.test}.ts` and `src/ui/catalog/{model,model.test}.ts`:
  - Bespoke isometric `"operations"` SVG artwork (dual requested-vs-used gauges + overhead Pending Pod queue, zero `<text>`/logos, distinct per platform, total art source 61,346 / 61,440 bytes, 0 diffs across all 56 other activity SVGs).
  - Added `{ id: "operations", label: "Operations" }` to `ACTIVITY_CHIPS`.

## How to See It

- **Dev server**:
  ```bash
  npm run dev
  ```
- **Typecheck, full test suite, offline single-file build & offline check**:
  ```bash
  npm run typecheck && npm test && npm run build && npm run check:offline
  ```
  Then open `dist/index.html` directly via `file://` (one self-contained offline HTML file, zero network requests).
- **In the app**:
  - Click the **"Operations"** filter chip (or **"Kubernetes"** platform filter) in the catalog and open **"When the Cluster Is Full: Kubernetes Capacity & Scheduling"**.
  - Pick any scenario **`1`–`8`** and run **Watch the walkthrough** (`Space`, `→`, `1×`/`10×`/`60×`/`300×`, `R`, `C`, `L`, `F`) or **Take the challenge** (interactive `kubectl`/`kubeadm` command pickers on `admin@cp-0:~$` and `admin@worker-6:~$`, traps, SLO scoring, and capacity debrief).

## Verification

- **Build, Typecheck, Tests & Offline Gates**:
  - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors).
  - `npm test` (`vitest run`): **PASS** — **31/31 test files, 368/368 tests** (including 16 Lesson 10 capacity tests, 4 lesson registry/isolation tests, 92 UI/art/catalog tests, 109 scene tests, and full Lessons 1–9 invariance suites).
  - `npm run build` & `npm run check:offline`: **PASS** — single self-contained `dist/index.html` (~2,440 kB / 2,381 KiB, 0 external references).
- **Facts Audit (`facts-verifier`, #12 → #14, delta audit #20 → #21)**:
  - Initial audit caught 5 precision items in `sim` (all fixed in #13 and verified in #14: gated `s3SecondEvictionPending` to Scenario 3 and offending-container eviction clause to `used > request`; hardened `isNodeCordoned` to reject `rebooting`/`post`/`failed`/powered-off nodes; lowered healthy `image-resizer` memory to `0.4 GiB` below its `1Gi` limit; gated HPA `above target` event to scale-up; aligned `Allocated resources` whole-core CPU formatting and `cpu: <unknown>/<target>%`).
  - Delta audit of play-test fixes (#16 `sim`, #17 `scene`, #18 `ui`) passed with **0 open findings** (#21).
- **Live Browser Play-Testing (`play-tester`, #15 → #19)**:
  - Pass-1 identified 7 polish/behavior items across `sim`, `scene`, and `ui` (walkthrough auto-progression, S8 Beat 5 scheduler-capped packing ≤ 100%, S3 multi-namespace Evicted husk cleanup, HPA gauge overhead lane, Evicted husk clearance below taint banner, expanded Terminal lifting Compact Caption, and concise compact pending badges) — all fixed (#16, #17, #18) and re-verified in Chrome against `dist/index.html` at **1920×1080** and **1600×900** with **0 open findings**, **0 console/page errors**, all 8 Walkthrough scenarios 0% → 100% with 0 modal stalls, all 22 Challenge trap flows verified, all 3 RoomStyles checked, and Lessons 1–9 regression verified.

## Review Fixes (`docs/kubernetes-capacity-facts.md` §11)

Applied all items 1–8 from `agent-briefs/capacity-review-fixes.md` on `agy/capacity`:
1. **Event tables & standalone events**: Unified `formatDescribeEvents` (`Type  Reason  Age  From  Message` + dashes row, `duration.HumanDuration` ages including repeated `<age> (x<n> over <first-age>)`, `Events:  <none>` when empty) across `describe pod|node|rs|hpa`; verified `From` values (`default-scheduler`, `kubelet`, `replicaset-controller`, `horizontal-pod-autoscaler`); kubelet `BackOff` includes `spec.containers{<container>}: `; all standalone event lines include Age (`0s`) and verified `From`.
2. **Pod names (`podNames.ts`)**: Deterministic `<deployment>-<fnv1a32-safe-hash 8–10 chars>-<5 chars>`, `<daemonset>-<5 chars>`, and `<statefulset>-<ordinal>` from `bcdfghjklmnpqrstvwxz2456789`, minting a new `<pod-template-hash>` on template changes (`kubectl set resources`, rollbacks, PriorityClass patches) across `PodState.id`, `FailedPodInfo.name`, ReplicaSet names, and all terminal/UI/3D surfaces.
3. **`kubectl get pods` RESTARTS**: Prints `0`, or `<n> (<age> ago)` after container restarts (e.g. `1 (5s ago)`).
4. **`kubectl get nodes` AGE column & Lesson 3**: Updated shared `formatKubectlGetNodesOutput` to `NAME  STATUS  ROLES  AGE  VERSION` (`12d`/`30s` in Lesson 10; `145d` in Lesson 3). Replaced Lesson 3's `kubectl get nodes -o wide` with `kubectl get nodes` plus a `#` comment for OS image and container runtime; Lesson 3 differs only in its `kubectl get nodes` lines, and Lessons 1, 2, 4–9 are untouched.
5. **`kubectl describe node` Conditions**: Added dashes row (`----  ------  -----------------  ------------------  ------  -------`), Go `RFC1123Z` timestamps from a fixed UTC lesson base + sim time, and `Events:` section.
6. **Eviction message & memory consistency**: Zero quantities print `0` (never `0Ki`); unbounded memory leaks cap RSS at `capMem - 87432Ki` so eviction prints `available: 87432Ki` (< 100Mi) consistent with `worker-2`'s 128 GiB total, and Scenario 3 `kubectl top node` at 190 s shows `worker-2` at 97% (`126720Mi`).
7. **`kubectl describe hpa`**: Matches §11 verbatim (`Name`, `Namespace`, `CreationTimestamp` RFC1123Z, `Reference`, `Metrics: ( current / target )`, `resource cpu on pods (as a percentage of request): <cur>% (<m>) / 70%`, `Min/Max replicas`, `Deployment pods`, `Conditions` with dashes row, and `Events` from `horizontal-pod-autoscaler`).
8. **Alerts**: Renamed `DrainBlockedByPDB` → `Drain blocked by a PodDisruptionBudget` and `BMCCorrectableMemoryError` → `BMC: correctable memory errors on worker-4` (`MemoryPressure` retained).

- **Exhaustive facts audit (`facts-audit`, #29)**: Executed **1,544 distinct runs** across all 8 Lesson 10 scenarios (walkthrough + challenge, happy paths + every trap branch), capturing **70,113 non-`#` output lines** (**432 unique**). **432/432 matched** verified templates in `docs/kubernetes-capacity-facts.md` (§1–§11) and `docs/kubernetes-upgrade-facts.md` (**0 open findings**). Confirmed `src/core/contracts.ts` and Lessons 1, 2, 4–9 untouched and Lesson 3 changed only in `kubectl get nodes`.
- **Browser play-test (`playtest-review`, #31)**: Re-verified `dist/index.html` in Chrome at **1920×1080** and **1600×900** (**0 console errors, 0 page errors**): realistic Pod names render cleanly in the Capacity panel, 3D scene tooltips/trays/husks, and Workloads panel; renamed alerts wrap cleanly with no truncation or overflow; all updated terminal outputs and Lesson 3 verified; **11 screenshots** refreshed under `docs/screenshots/capacity/`.
- **Final gates**: `npm run typecheck` **PASS**, `npm test` **PASS** (31/31 test files, 369/369 tests), `npm run build` **PASS**, `npm run check:offline` **PASS** (self-contained `dist/index.html`, 2,389 KiB).

### Screenshots (`docs/screenshots/capacity/`)

| File | Description |
|---|---|
| `docs/screenshots/capacity/catalog-operations-1920x1080.png` | Catalog filtered by "Operations" showing Lesson 10's bespoke Kubernetes artwork (1920×1080) |
| `docs/screenshots/capacity/catalog-operations-1600x900.png` | Catalog filtered by "Operations" at 1600×900 |
| `docs/screenshots/capacity/lesson10-detail-1920x1080.png` | Lesson 10 detail page with objectives, skills, and all 8 scenarios |
| `docs/screenshots/capacity/scenario1-idle-full-1920x1080.png` | Scenario 1: ~95% requested vs ~25% used gap, Capacity panel, and overhead Pending tray (1920×1080) |
| `docs/screenshots/capacity/scenario1-idle-full-1600x900.png` | Scenario 1 layout and concise compact pending cards at 1600×900 |
| `docs/screenshots/capacity/scenario2-worker6-notready-1920x1080.png` | Scenario 2: `worker-6` joining `NotReady` (amber) with CNI DaemonSet drop-in |
| `docs/screenshots/capacity/scenario2-worker6-join-1920x1080.png` | Scenario 2: `worker-6` `Ready` (green, lit cables, 10 joined nodes) with scheduled Pods |
| `docs/screenshots/capacity/scenario3-memory-pressure-oom-1920x1080.png` | Scenario 3: `MemoryPressure` taint/glow on `worker-2`, grey `Evicted` husks, and `OOMKilled` flash/backoff |
| `docs/screenshots/capacity/scenario4-priority-preemption-1920x1080.png` | Scenario 4: PriorityClasses, QoS borders + legend, and unobstructed `Preempted` labels |
| `docs/screenshots/capacity/scenario5-quota-limitrange-1920x1080.png` | Scenario 5: `reports-quota` and `LimitRange` in Capacity panel with ReplicaSet `FailedCreate` |
| `docs/screenshots/capacity/scenario6-hpa-ceiling-1920x1080.png` | Scenario 6: HPA overhead gauge turning amber (`TooManyReplicas`) with Pending Pods |
| `docs/screenshots/capacity/scenario7-drain-pdb-1920x1080.png` | Scenario 7: `worker-4` drain stalled on `web-frontend` PDB with exact 5 s retry output |
| `docs/screenshots/capacity/scenario8-challenge-debrief-1920x1080.png` | Scenario 8 Challenge debrief screen (100/100 score, requested vs used ≤ 100%, N+1 headroom) |
| `docs/screenshots/capacity/command-picker-1600x900.png` | Challenge mode terminal command picker (`Decision.style: "command"`) clear of terminal at 1600×900 |
| `docs/screenshots/capacity/terminal-expanded-1920x1080.png` | Expanded terminal (`L`) with Compact Caption (`C`) lifted cleanly above it (zero overlap) |
| `docs/screenshots/capacity/room-daylight-1920x1080.png` | Lesson 10 in Daylight room style |
| `docs/screenshots/capacity/room-simple-1920x1080.png` | Lesson 10 in Simple room style |
| `docs/screenshots/capacity/room-night-1920x1080.png` | Lesson 10 in Night room style |
| `docs/screenshots/capacity/regression-lesson3-k8s-upgrade-1920x1080.png` | Lesson 3 regression verification (unchanged HUD/scene, zero Capacity panel leakage) |

## Open Questions

- **Non-quoted `kubectl` confirmation outputs & `metrics-server` version**: Confirmation stdout for `kubectl scale`, `kubectl apply`, `kubectl patch`, `kubectl delete`, `kubectl cordon`, `kubectl uncordon`, `kubectl rollout undo`, `kubectl get deploy` columns, and the `metrics-server` version string are not quoted verbatim in `docs/kubernetes-capacity-facts.md`. Following the terminal output rule, they are emitted as clearly marked `#` comments (and `metrics-server` version as `"installed"`), verified compliant by `facts-verifier` (#14, #21) and `facts-audit` (#29). (`replicaset-controller` was previously UNCONFIRMED and is now verified in §11 and emitted in ReplicaSet `FailedCreate` events.)
- **`src/core/cluster.ts` cloning helpers**: `buildCoreCluster` / `clonePods` / `cloneNodes` in `src/core/cluster.ts` do not copy the capacity-specific fields (`joined`, `pressure`, `resources`, `hpa`, `statusText`, `lastTerminationReason`, `nominatedNodeId`). Lesson 10 handles cloning directly inside `src/platforms/kubernetes/capacity/simulation.ts` without modifying `src/core/`.

## Contract Change Requests

None — `src/core/contracts.ts` was **NOT modified** on `agy/capacity`. All pre-existing contract fields (`NodeState.usedCpu`/`usedMemoryGiB`/`pressure`/`joined`, `MachineSpec.joined`, `PodState.statusText`/`lastTerminationReason`/`nominatedNodeId`/`crashCount`/`restartAtSimSeconds`, `WorkloadResources`, `HpaSpec`/`HpaState`, `CapacityState`, `pod-evicted`/`pod-crashed` `reason`, and `LessonActivity` `"operations"`) satisfied Lesson 10 cleanly with zero edits.
