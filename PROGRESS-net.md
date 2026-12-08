# Rack Network Gear + Lesson 7: Switch Maintenance Night on Bare-Metal OpenShift Progress (`agy/net`)

Implements both goals from `docs/rack-network.md` and `docs/lessons/network-maintenance.md` on branch `agy/net`:
1. **Goal 1 (commit `19695b9`)**: Every lesson's data hall now includes top-of-rack leaf switches, out-of-band management switches, a dedicated network rack (`rack-net`, "Rack N") with spines and edge routers, cables (`ens1f0`/`ens1f1` bonded on `bond0`, BMC management, leaf↔spine uplinks, spine↔router uplinks, router↔`"Upstream network"` WAN), a `"Network"` cable overlay toggle (`N` key, off by default in Lessons 1–6), and a `"network"` camera preset. Lessons 1–6 produce step-by-step identical snapshots, events, and scores apart from the new `snapshot.datacenter` fields.
2. **Goal 2 (Lesson 7)**: Switch maintenance night on Lesson 1's bare-metal OpenShift 4.22.24 cluster (`10.4.2` → `10.6.1`), backed by a reusable Kubernetes 1.35 node lifecycle controller, Linux active-backup bond failover, keepalived API/Ingress VIP movement, worker latency profiles, Prometheus alert rules (including exact suppression/non-firing rules), all 8 scenarios in Walkthrough and Challenge modes, a platform-neutral Network & Change Window UI panel, and full Goal 2 3D visuals.

Zero edits were made to `src/core/contracts.ts`, no runtime dependencies or external network calls were added, and `dist/index.html` remains a single self-contained offline HTML bundle.

## Done

### 1. Goal 1 — Rack Switches, Routers, Network Rack & Cable Overlay (Commit `19695b9`)
- **Pure topology & network state helpers (`src/core/network.ts`, `src/core/network.test.ts`, `src/core/index.ts`, `src/core/cluster.ts`)**:
  - `generateRackNetworkTopology` / `withRackNetwork`: adds `leaf-<rack>1` (U42, 56 ports), `leaf-<rack>2` (U41, 56 ports), and `mgmt-<rack>` (U40, 48 ports) to every compute rack, plus `rack-net` (`"Rack N"`, `kind: "network"`, no zone, no servers) holding `spine-1` (U42), `spine-2` (U41), `router-1` (U38–39, 2U), and `router-2` (U35–36, 2U).
  - Cables every physical server (`spec.hosts ?? spec.machines`, so hypervisor lessons cable ESXi-style hosts and never VMs): `ens1f0` → leaf 1 and `ens1f1` → leaf 2 (`role: "data"`, `bond: "bond0"`), `bmc` → mgmt (`role: "mgmt"`), leaf server ports numbered `1..N` in ascending `slotU` order, leaf uplinks on ports `49`/`50` to `spine-1`/`spine-2`, mgmt uplinks to `router-2`, spine uplinks to both routers, and router WAN links to `{ kind: "external", label: "Upstream network" }`.
  - Pure state evaluators reused by Lesson 7: `createInitialNetworkState`, `computeLinkStates`, `evaluateBonds` (Linux active-backup with `Primary Slave: None` and no failback), `computeReachability` (data-plane only, excluding out-of-band `mgmt`), and one-shot `evaluateNetwork`.
  - Updated Lessons 1–6 cluster specs via `withRackNetwork(...)` and verified step-by-step snapshot, event, and score invariance across every scenario in both modes (`src/core/network.test.ts`, 13/13 tests).
- **3D Scene Gear & Overlay (`src/scene/network.ts`, `layout.ts`, `textures.ts`, `animation.ts`, `sceneController.ts`, `index.ts`, `network.test.ts`)**:
  - Draws `rack-net` at the right end of the compute rack row (Pending zone to its right), 1U charcoal switches with dense 2-row port LEDs + QSFP uplinks, and 2U edge routers with fewer larger ports, with zero vendor logos and zero blanking-panel overlap.
  - Batched instanced cable overlay (`ExtendedSceneController.setNetworkOverlay(on)`): distinct color + solid/ticked pattern for leaf-1 vs leaf-2 server cables, overhead leaf↔spine arcs, spine↔router drops, `"Upstream network"` wall plate, animated traffic beads, dim dashed standby members, red dashed down links with server-side `✕` markers, and `"network"` camera preset.
- **Overlay Toggle & Camera Preset (`src/ui/`, `src/main.ts`)**:
  - Added `"Network"` overlay toggle button (`N` key) defaulting OFF when `snapshot.network` is absent (Lessons 1–6) and ON when present (Lesson 7), plus the `"network"` camera preset button.

### 2. Goal 2 — Lesson 7: Switch Maintenance Night (`src/platforms/kubernetes/nodeLifecycle.ts`, `src/platforms/openshift/network/`, `src/lessons/network-maintenance/`, `src/lessons/index.ts`)
- **Reusable Kubernetes 1.35 node lifecycle controller (`src/platforms/kubernetes/nodeLifecycle.ts`)**:
  - Models kubelet lease/status renewals (`10s`/`20s`/`60s`), `node-monitor-period` (`5s`), `node-monitor-grace-period` (`40s`/`2m`/`5m`) → `Ready=Unknown` (`NodeStatusUnknown`, `Kubelet stopped posting node status.`), immediate `node.kubernetes.io/unreachable:NoSchedule`, per-zone rate-limited `node.kubernetes.io/unreachable:NoExecute` (`0.1/s`, burst 1; rate `0` in `PartialDisruption` when `notReady > 2` and `notReady/total >= 0.55` for zones of `<= 50` nodes; all-zones `FullDisruption` removes `NoExecute` taints and logs verbatim master disruption mode enter/exit).
  - Per-pod creation-time unreachable tolerations (`300s` under `Default`, `60s` for new pods under `Medium`/`Low` while existing pods keep `300s`), taint-based deletion ignoring PDBs (`Marking for deletion Pod <ns>/<pod>`), DaemonSet exemption, lingering `Terminating` pods on unreachable nodes (never `Unknown`/`Failed`), immediate Deployment replacements vs StatefulSet waiting, and clean recovery on reconnect.
- **Worker latency profiles, verbatim formatters & Prometheus alerts (`src/platforms/openshift/network/{latencyProfiles,outputFormatters,alerts,captions}.ts`)**:
  - Exact profile table (`Default`, `MediumUpdateAverageReaction`, `LowUpdateSlowReaction`), one-step transition validation with verbatim `ProfileUpdateProhibited` error, and verified `KubeControllerManager` `WorkerLatencyProfile*` conditions.
  - Verbatim `/proc/net/bonding/bond0` (`Ethernet Channel Bonding Driver: v5.14.0-…`, `Permanent HW addr: xx:xx:xx:xx:xx:xx`, `MII Polling Interval (ms): 100`, `Primary Slave: None`), Linux kernel bond log lines (`bond_main.c`), `oc get nodes`, `oc describe node`, `oc get pods` (no `-o wide`, `#` node comments), `oc adm cordon`/`drain`/`uncordon`, `oc delete pod --grace-period=0 --force`, `Unable to connect to the server:` + `#` comment.
  - Exact facts §5 alerts including non-firing rules: `NodeBondingDegraded` (`for: 5m`, scrapeable nodes only — never fires for fully cut-off nodes), `NodeNetworkInterfaceFlapping` (`for: 2m`, member NICs `ens1f0`/`ens1f1` only, no trailing period in summary), `KubeNodeNotReady` (`for: 15m`, uncordoned nodes only), `KubeNodeUnreachable` (`for: 15m`, cordoned or not), `KubeNodeReadinessFlapping` (`for: 15m`), `etcdInsufficientMembers` (`for: 3m`), `etcdNoLeader` (`for: 1m`), and `etcdMembersDown` (`for: 20m`).
- **Lesson 7 cluster & all 8 scenarios (`src/lessons/network-maintenance/{cluster,index}.ts`, `src/platforms/openshift/network/simulation.ts`, `src/lessons/index.ts`)**:
  - Composes Lesson 1's 9 bare-metal nodes (`cp-0..cp-2`, `worker-0..worker-5`, OpenShift `4.22.24`, no zone labels) with `withRackNetwork`, generic switch firmware `10.4.2` → `10.6.1`, `API VIP` on `cp-0`, `Ingress VIP` on `worker-1`, explicit `spec.workerLatencyProfile: Default`, and 10 workloads with `controller` set (`web-frontend`, `payments-api`, `orders-api`, `catalog`, `reports-batch`, `postgres` StatefulSet 1 replica PDB `minAvailable: 1`, `router-default` on Rack B & C, `image-registry`, `prometheus-k8s` StatefulSet 2, `node-exporter` DaemonSet 6) at `63/96 CPU` (`~65.6%`) so losing Rack B leaves `Pending` pods while draining a single worker fits cleanly.
  - **All 8 scenarios (Walkthrough + Challenge modes, unavoidable-downtime scoring for Scenarios 4 & 5, full debrief with per-switch failovers, per-node timelines, and fired vs. silent alerts)**:
    1. `happy-path`: One switch at a time (`leaf-a1..c2`, `spine-1..2`), active-backup failover with no failback beat after `leaf-b1`, Challenge early-`leaf-b2` trap.
    2. `degraded-bond`: `worker-4` `ens1f1` down for days (`NodeBondingDegraded`), 14-min `leaf-c1` reload plays out ~40 s `NotReady`, ~5m40s PDB-ignoring taint deletion, `postgres-0` `Terminating` wait vs Deployment replacements vs DaemonSet exemption, force-delete trap, and 15-min alert gap.
    3. `same-rack-leaves`: `leaf-b1 + leaf-b2` same-slot mistake cuts off Rack B, moves `Ingress VIP` `worker-1` → `worker-3` in ~4 s, rate-limits `NoExecute` taints (~10 s apart in `Normal` zone), and produces `Pending` pods on Rack C.
    4. `both-spines`: Both spines reload together → 6/9 nodes `NotReady` → `PartialDisruption` pauses evictions (zero `NoExecute` taints, zero evictions); Challenge manual-drain trap hangs waiting with `#` comment and `Pending` pods; unavoidable downtime does not penalize a perfect run (`100/100`).
    5. `cp-rack-dark`: `leaf-a1` hardware fault during `leaf-a2` upgrade isolates Rack A → etcd loses quorum, `API VIP` stranded, `oc get nodes` prints `Unable to connect to the server:` + `#` comment, `etcdInsufficientMembers` fires at 3 min; traps penalize etcd restore or BMC reboot; unavoidable API downtime does not penalize a perfect run (`100/100`).
    6. `hands-on-weak-node`: Terminal + command picker (`oc get nodes` → `oc debug node/<n> -- chroot /host cat /proc/net/bonding/bond0` → `oc adm cordon worker-4` → `oc adm drain worker-4 --ignore-daemonsets --delete-emptydir-data` → harmless `leaf-c1` reload with `NotReady,SchedulingDisabled` → `oc adm uncordon worker-4`).
    7. `worker-latency-profiles`: `oc edit nodes.config/cluster` → `Default` → `LowUpdateSlowReaction` rejected with verbatim `ProfileUpdateProhibited` → roll `MediumUpdateAverageReaction` across workers → verify `oc get KubeControllerManager` conditions → profile table quiz.
    8. `full-night-challenge`: Full maintenance night combining `LowUpdateSlowReaction` trap, Rack B same-slot split, `worker-2` `ens1f0` flapping (`NodeNetworkInterfaceFlapping` after 2 min), `worker-4` degraded bond, `postgres-0` force-delete trap, and simultaneous spine reload trap.

### 3. Goal 2 Platform-Neutral Overlay UI & 3D Visuals (`src/ui/`, `src/scene/`)
- **Network & Change Window UI (`src/ui/{viewModel,index}.ts`, `styles.css`, `viewModel.test.ts`, `ui.test.ts`)**:
  - Shown only when `snapshot.network` is present: VIPs (`Active` / `Unreachable` / `Offline / Unassigned`), Change Window step list (partitioned cleanly from `snapshot.components` with `group: "change-window"`), Devices (`NAME`, `KIND`, `STATUS`, `VERSION`), Bonds (`NODE`, `BOND`, `ACTIVE`, `MEMBERS` with explicit `up` / `down` / `up (flapping)` text), and `evictions paused` zone-mode banner.
  - Nodes panel displays `oc get nodes` STATUS (`Ready`, `Ready,SchedulingDisabled`, `NotReady`, `NotReady,SchedulingDisabled`), `Ready=True/Unknown`, `Unreachable`, countdown activity, and verbatim `Taints:`.
  - Workloads/Pods display `controller` badges and explicit `Terminating` / `unreachable` pod rows.
  - Balanced 4+3 title grid, cleanly centered Challenge command picker alongside expanded panels, and unclipped Challenge debrief at both `1920×1080` and `1600×900`.
- **Goal 2 3D Visuals (`src/scene/{network,sceneController,textures}.ts`)**:
  - Switch upgrading/reloading/down/port-recovery visuals, server `"NO NETWORK"` badge, shelf-lip `TAINT` badge, per-node countdown timer strip (`NodeState.activity`), hatched `"?"` unreachable pods, fading `Terminating` pods, jumping/greying `API VIP` & `Ingress VIP` flags, and lowered `"EVICTIONS PAUSED"` 3D banner clear of the top HUD bar.

## How to See It

- **Dev server**:
  ```bash
  npm run dev
  ```
- **Typecheck, full test suite, offline single-file build & check**:
  ```bash
  npm run typecheck && npm test && npm run build && npm run check:offline
  ```
  Then open `dist/index.html` directly via `file://` (single self-contained file, zero network requests).
- **Controls**:
  - Toggle the rack cable overlay at any time with **`N`** or the **"Network"** button (off by default in Lessons 1–6, on by default in Lesson 7).
  - Switch to the **"Network"** camera preset to frame the rack-top leaf/mgmt switches, `Rack N` (`spine-1/2`, `router-1/2`), overhead uplinks, and `"Upstream network"`.
  - Select **Switch Maintenance Night (OpenShift)** on the title screen, pick any scenario **`1`–`8`**, and play **Walkthrough** (`Space`, `→`, `1×`/`10×`/`60×`/`300×`, `R`, `A`, `C`, `L`, `[`/`]`, `F`) or **Challenge** (`ArrowUp`/`ArrowDown` + `Enter`, `1`–`9`, or mouse click).

## Verification

- **Typecheck, Unit Tests & Offline Build**:
  - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors).
  - `npm test` (`vitest run`): **19/19 test files, 234/234 tests passed** (including 13 in `src/core/network.test.ts`, 17 in `src/platforms/openshift/network/network.test.ts`, 48 in `src/ui/`, 66 in `src/scene/`, and 3 in `src/lessons/lessons.test.ts`).
  - `npm run build` & `npm run check:offline`: **PASS** — single self-contained offline `dist/index.html` (~1,657 KiB, 0 external requests).
- **Facts Audit (`facts-verifier`)**:
  - Goal 1 audit (#14, #17): **0 open findings** — topology names, rack/U placements, port numbering (`1..N`, uplinks `49`/`50`), host-only hypervisor cabling, zone-less `rack-net`, vendor/IP/MAC hygiene, and Lessons 1–6 snapshot/event/score invariance verified against `docs/rack-network.md`.
  - Goal 2 audit (#19, #23, #29, #31): 4 findings caught and resolved (replaced `kube-controller-manager:` narrative prefix with `[Zone mode]`, cleared unverified `WorkerLatencyProfileProgressing` message on `complete`, softened Scenario 5 BMC POST duration note, and tied `node.schedulable` strictly to cordon state so uncordoned NotReady workers render `NotReady` instead of `NotReady,SchedulingDisabled`). Re-verified clean (**0 open findings**; `src/core/contracts.ts` untouched).
- **End-to-End Browser Play-Testing (`play-tester`)**:
  - Goal 1 playtest (#20) and Goal 2 full playtest (#36, #39): verified `file://.../dist/index.html` in Chrome + WebGL at **1920×1080** and **1600×900** with **0 console errors, 0 uncaught page errors, and 0 external network requests**.
  - Played all 8 Lesson 7 Walkthrough scenarios to completion, verified all 8 Challenge scenarios (both 100/100 right plays and every trap), and re-verified Lessons 1–6 happy paths and Network overlay defaults with zero regressions.
  - All 4 pass-1 layout/polish findings (#36: 7-card title grid, Challenge Debrief height/timelines, expanded-panel Bonds badge & command picker width, and 3D `"EVICTIONS PAUSED"` banner height) were fixed (#37, #38) and re-verified clean (**0 open findings**).

### Screenshots (`docs/screenshots/net/`)
1. `docs/screenshots/net/01-goal1-lesson1-gear-room-1920.png` — Rack-top switches and `Rack N` in Lesson 1 (1920×1080)
2. `docs/screenshots/net/02-goal1-lesson1-network-overlay-1920.png` — Network overlay and `"network"` camera preset at 1920×1080
3. `docs/screenshots/net/03-goal1-lesson1-network-overlay-1600.png` — Network overlay and `"network"` camera preset at 1600×900
4. `docs/screenshots/net/04-goal1-lesson2-cf-hosts-network-1920.png` — Hypervisor host-only cabling in Lesson 2 Cloud Foundry (1920×1080)
5. `docs/screenshots/net/05-goal1-lesson6-virt-network-1920.png` — Rack switches and cable overlay in Lesson 6 OpenShift Virtualization (1920×1080)
6. `docs/screenshots/net/06-title-lesson7-1920.png` — Title screen 4+3 grid with Lesson 7 selected (1920×1080)
7. `docs/screenshots/net/06b-title-lesson7-1600.png` — Title screen 4+3 grid at 1600×900
8. `docs/screenshots/net/07-lesson7-s1-happy-path-failover-1920.png` — Scenario 1 happy path: `leaf-a1` reloading and active-backup bond failover (1920×1080)
9. `docs/screenshots/net/08-lesson7-s1-happy-path-1600.png` — Scenario 1 clean layout at 1600×900
10. `docs/screenshots/net/09-lesson7-s2-degraded-bond-unreachable-1920.png` — Scenario 2 degraded bond: `worker-4` `NotReady`, taint deletions, `postgres-0` `Terminating` (1920×1080)
11. `docs/screenshots/net/10-lesson7-s3-same-rack-vip-pending-1920.png` — Scenario 3 same-slot Rack B: `Ingress VIP` moved to `worker-3`, timers, `Pending` pods (1920×1080)
12. `docs/screenshots/net/11-lesson7-s4-both-spines-evictions-paused-1920.png` — Scenario 4 both spines reloading: `PartialDisruption` `"EVICTIONS PAUSED"` 3D banner and HUD banner (1920×1080)
13. `docs/screenshots/net/12-lesson7-s5-cp-rack-dark-etcd-1920.png` — Scenario 5 control-plane rack dark: etcd quorum lost and `etcdInsufficientMembers` alert (1920×1080)
14. `docs/screenshots/net/13-lesson7-s6-command-picker-1920.png` — Scenario 6 hands-on command picker and `/proc/net/bonding/bond0` output (1920×1080)
15. `docs/screenshots/net/14-lesson7-s6-command-picker-1600.png` — Scenario 6 hands-on command picker cleanly fitted at 1600×900
16. `docs/screenshots/net/15-lesson7-s7-latency-profiles-1920.png` — Scenario 7 worker latency profiles (`ProfileUpdateProhibited` and `MediumUpdateAverageReaction`) (1920×1080)
17. `docs/screenshots/net/16-lesson7-s8-flapping-challenge-decision-1920.png` — Scenario 8 flapping `ens1f0` optic decision, `NodeNetworkInterfaceFlapping`, and kernel logs (1920×1080)
18. `docs/screenshots/net/17-lesson7-challenge-debrief-1920.png` — Challenge debrief with per-switch failovers, per-node timelines, and fired vs. silent alerts (1920×1080)

## Open Questions

- **Unverified CLI stderr/stdout lines replaced with `#` comments**:
  - `oc get nodes` when the API server is unreachable (`docs/openshift-network-facts.md` §3): prints verbatim `Unable to connect to the server:` followed by a `#` comment rather than inventing a Go dial/timeout error or IP address.
  - `oc adm drain` against unreachable workers during `PartialDisruption` (Scenario 4 trap) and `oc adm drain` without `--ignore-daemonsets` (Scenario 6 wrong pick): uses `#` comments explaining why drain hangs or refuses rather than paraphrasing unverified kubectl error lines.
  - `oc debug node/<node>` session banner lines (`docs/openshift-network-facts.md` §6): omitted because unverified; only the command and verbatim `/proc/net/bonding/bond0` contents are shown.
  - Exact RHCOS 4.22 kernel release and kubelet patch version: rendered as literal `v5.14.0-…` (per facts §1) and `v1.35` (Kubernetes 1.35) without inventing build strings.
- **Unconfirmed platform nuances kept out of claims**:
  - Whether OpenShift 4.22 labels control-plane nodes `node.kubernetes.io/exclude-disruption` is `UNCONFIRMED`; per facts §3, Lesson 7 counts all 9 nodes in the single disruption zone.
  - Exact switch image-install/reload durations (~5 min / ~3 min / ~4 min / 14 min) and worker latency profile rollout time (~2 min per worker) are labeled as lesson examples (`NETWORK_MAINTENANCE_TIMING_SETTINGS` in `src/lessons/network-maintenance/cluster.ts`).

## Contract Change Requests

`src/core/contracts.ts` was **NOT modified** on `agy/net`. Everything worked cleanly via existing contract fields plus lightweight conventions. If desired in a future contract cleanup pass on `main`, these optional additions would replace those conventions with explicit types:

1. **`SceneController.setNetworkOverlay?(on: boolean): void`** — currently exposed via `ExtendedSceneController` in `src/scene/index.ts` and called from `src/main.ts` so the `"Network"` button and `N` key can toggle cables without modifying `contracts.ts`.
2. **`NetworkState.changeWindow?: ChangeWindowStepState[]`** — Lesson 7 currently emits ordered change-window steps in `snapshot.components` with `group: "change-window"` (partitioned out in `src/ui/viewModel.ts`, analogous to `group: "node:<id>"`). A first-class `changeWindow` array on `NetworkState` would keep `components` strictly for platform operators.
3. **`NetworkState.zoneDisruptionMode?: "Normal" | "PartialDisruption" | "FullDisruption"`** (or `evictionsPaused?: boolean`) — currently surfaced via `kube-controller-manager`'s `ComponentState.message` (`"evictions paused"`) so `@scene` and `@ui` stay platform-neutral.
4. **`NodeState.cordoned?: boolean`** — currently `src/ui/viewModel.ts` and `src/scene/layout.ts` infer cordoned status from `!node.schedulable`, requiring Lesson 7 to keep `node.schedulable = true` on uncordoned `NotReady` workers so they render `NotReady` instead of `NotReady,SchedulingDisabled`. An explicit optional `cordoned?: boolean` would cleanly separate `Spec.Unschedulable` from node readiness/taints.
