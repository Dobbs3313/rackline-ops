# Platform admin learning game — build spec (working title, rename freely)

## What this is

A browser-based 3D learning game for DevOps engineers and cloud/platform admins. It teaches
how to operate real platforms (OpenShift first, then Cloud Foundry, upstream Kubernetes and
other popular open-source platforms) by letting people watch and run realistic operations
on a simulated bare-metal data center of HPE ProLiant Gen11-style servers.

Two ways to play, on the same simulation:

- **Walkthrough mode:** a presenter runs a lesson full-screen on a work laptop (often on a
  projector) and talks people through it, with captions and step controls.
- **Challenge mode:** a learner runs the operation themselves and makes the admin decisions
  (pick the upgrade path, set rollout speed, fix what blocks a drain, respond to alerts).
  They're scored on keeping apps available (SLO), time taken, and mistakes, with a debrief
  that explains what a real admin would have done.

Lesson 1, built first, is an OpenShift 4.x upgrade. Everything else in this spec that is
OpenShift-specific belongs to that lesson's platform module, not to the core.

It is an original work. Do not copy the name, art, layout or look of any existing game
(for example the Steam game "Data Center"). Do not use HPE, Red Hat or OpenShift logos.
Servers are generic and styled after 1U/2U rack servers. The word "OpenShift" may appear
as descriptive text.

## Delivery requirements (hard)

- Ships as ONE self-contained `dist/index.html` that works when double-clicked
  (opened via `file://`), fully offline: no CDN, no fonts or images fetched at runtime,
  no network requests at all. Textures and icons are generated in code (canvas) or inline SVG.
- Stack: Vite + TypeScript (strict) + three.js + `vite-plugin-singlefile`. Tests: vitest.
  No other runtime dependencies without a written reason in PROGRESS.md.
- Runs smoothly (target 60 fps, minimum 30) at 1920×1080 on a laptop with integrated
  graphics in current Chrome, Edge, Safari and Firefox. Use instanced meshes for pods,
  low-poly geometry, no shadows heavier than one cheap directional light.
- Readable from the back of a room: dark theme, high contrast, large type
  (captions ≥ 24 px at 1080p), color-blind-safe workload palette, never color alone
  to show state (pair with icon/text).

## Architecture: shared core + platform modules + lessons

Build this split from day one so new platforms plug in without touching the core:

- `src/core/` — platform-neutral: data center (racks, servers, power/boot states, faults),
  machines and their roles, workloads/app instances with resource requests, placement and
  rescheduling, disruption rules, the simulated clock, seedable RNG, event bus, scoring.
- `src/platforms/<platform>/` — one module per platform implementing a common interface:
  its control-plane components, its node/VM lifecycle, how it updates (the operation
  phases), its health conditions and alerts, and its vocabulary for captions.
  `openshift/` is the only module in the first build; leave a short `README.md` in
  `src/platforms/` describing the interface so `cloudfoundry/` (BOSH: canaries,
  max_in_flight, Diego cell evacuation) and `kubernetes/` (kubeadm) can be added later.
- `src/lessons/` — data-driven lesson definitions: which platform, starting cluster,
  goal, scenario variants, captions, challenge decisions, and scoring rules.
- `src/scene/` and `src/ui/` render whatever the core and active module emit; they never
  hard-code OpenShift.

Roadmap after lesson 1 (not in the first build, but don't design them out): Cloud Foundry
(BOSH) upgrade, upstream Kubernetes (kubeadm) upgrade, node failure and capacity planning,
certificate rotation, etcd backup/restore, then other platforms such as RKE2/Rancher,
k3s and Nomad. Each new platform gets its own facts file in `docs/` before it's built.

# Lesson 1: OpenShift 4.x upgrade on bare metal

## Cluster model (editable config: `src/lessons/openshift-upgrade/cluster.ts`)

Defaults (all values editable in one file):

- Versions: `fromVersion` and `toVersion` strings (defaults set from
  `docs/openshift-upgrade-facts.md`), update channel name.
- 3 control-plane nodes `cp-0..cp-2` (1U servers) in rack A.
- 6 worker nodes `worker-0..worker-5` (2U servers) split across racks B and C.
- MachineConfigPools: `master` (control plane) and `worker` (maxUnavailable 1).
  Optional custom pool `worker-canary` containing `worker-0`, used by scenarios.
- Node capacity in abstract CPU units (e.g. 16 per worker); control-plane nodes are
  unschedulable for user workloads.
- Workloads (each a distinct color, with replicas, CPU request and optional PDB), e.g.
  `web-frontend` (3 replicas, PDB minAvailable 2), `payments-api` (2, PDB maxUnavailable 1),
  `orders-api` (3), `catalog` (2), `reports-batch` (2, no PDB), `postgres` (1, PDB
  minAvailable 1 — the blocker in one scenario), plus platform pods that live on workers:
  `router` (2), `image-registry` (1), `prometheus` (2).
- Node names, rack names and app names are generic on purpose (this is shown to people;
  never real hostnames or IPs).

## Simulation (pure TypeScript in `src/core/` + `src/platforms/openshift/`, no three.js imports)

- Deterministic, tick-based, driven by a simulated clock (minutes/seconds shown on screen),
  with a seedable RNG for any randomness. Emits a typed event log the UI and 3D scene
  subscribe to (e.g. `PhaseChanged`, `OperatorUpdated`, `NodeCordoned`, `PodEvicted`,
  `PodScheduled`, `NodeRebooting`, `NodeReady`, `AlertFired`, `PoolUpdated`).
- Phases follow `docs/openshift-upgrade-facts.md` exactly. Roughly:
  1. Pre-checks (channel/graph allows the path, all ClusterOperators Available and not
     Degraded, pools not degraded, Upgradeable condition, recommend etcd backup).
  2. CVO fetches and verifies the release image.
  3. ClusterOperators update in the documented order (show parallel groups as parallel).
  4. Machine Config Operator rolls the `master` pool one node at a time.
  5. Worker pool(s) roll out with `maxUnavailable`; record exactly when ClusterVersion
     reports "Completed" relative to the pools, per the facts doc.
- Per node: Cordoned → Draining (evict pods respecting PDBs; evicted pods reschedule onto
  schedulable nodes with capacity, else Pending) → Writing new OS image → Rebooting
  (bare-metal POST takes minutes on Gen11-class servers) → Ready on new version →
  Uncordoned. Node version visibly changes old → new.
- Never invent OpenShift behavior. If the facts doc does not cover something, keep it
  generic and add a `TODO(facts)` comment plus a note in PROGRESS.md.

## Scenarios (picker in the UI, keys 1–6)

1. Happy path.
2. PDB blocks a drain: `postgres` has 1 replica with minAvailable 1. The drain retries,
   the upgrade stalls on that node, the documented alert fires after the documented time.
   Presenter clicks "Fix: scale postgres to 2" (or relax the PDB) and the rollout resumes.
3. Not enough spare capacity: evicted pods go Pending; explain why headroom matters.
4. A node does not come back after its reboot (hardware fault): pool shows degraded,
   rollout halts per the facts doc, caption explains remediation.
5. Faster rollout: worker `maxUnavailable: 2` — faster, but less headroom; show both.
6. Canary / paused pool: `worker-canary` updates first while the rest of the workers are
   paused; then unpause. (If the facts doc covers EUS-to-EUS, add it as variant 6b.)

## Challenge mode for lesson 1

Same cluster and scenarios, but the learner makes the calls the presenter narrates in
walkthrough mode, for example: choose a valid target version from the channel (an invalid
skip is rejected with an explanation), set worker `maxUnavailable`, decide whether to use
a canary pool, resolve the blocked drain (scale the app vs. delete the PDB — deleting it
works but costs SLO points and the debrief explains why), and react to the failed node.
Score: app availability against each app's SLO, total time, and mistakes. End with a
debrief screen listing each decision, its effect, and what a seasoned admin would do.

# Shared presentation layer

## 3D scene (`src/scene/`)

- A clean data-hall floor with three 42U racks (A: control plane, B and C: workers),
  servers spaced so each one is clearly visible from the default camera.
- Server fronts: drive bays, bezel, health LED (green / amber / off), blue identify LED,
  small name plate with node name, and a version badge (old version vs new version colors).
- Pods: small colored cubes in a row floating just in front of their server (a "pod shelf").
  On eviction they lift and fly in an arc to their new node; Pending pods queue in a
  visible holding area labeled "Pending".
- State visuals: cordoned = amber hazard outline + "SchedulingDisabled" tag; draining =
  pods leaving; OS write = progress bar on the bezel; reboot = LEDs off, then amber POST
  blinking, then green; failed node = red, with a fault icon.
- Camera: smooth orbit/zoom with presets (Whole room, Control plane, Workers) and an
  "auto-follow the node being updated" toggle.

## Overlay UI (`src/ui/`, plain DOM + CSS, no framework needed)

- Top bar: title, `fromVersion → toVersion`, current phase, simulated clock, overall progress.
- Left panel: ClusterOperators board (name, version, Available / Progressing / Degraded).
- Right panel: MachineConfigPools (updated / updating / degraded counts, paused) and a node
  list with status.
- Bottom: narration caption explaining the current step in plain language for an audience
  that may not know Kubernetes, plus a timeline with phase markers.
- Controls: play/pause (Space), next step (→), speed 1× / 10× / 60× / 300×, restart (R),
  scenario picker (1–6), captions on/off (C), fullscreen (F). The presenter must be able to
  run the whole demo from the keyboard.

## Tests and checks

- `npm test` (vitest) covers the simulation: happy path ends with every node on the new
  version and every pod Running; control-plane nodes update strictly one at a time; no
  eviction ever violates a PDB; scenario 2 stalls until fixed; scenario 3 produces Pending
  pods; scenario 4 halts the pool.
- `npm run build` produces only `dist/index.html`, and it contains no `http://` or
  `https://` resource references (add a script `npm run check:offline` that fails if it does).

## Milestones (report each in PROGRESS.md: what's done, how to see it, open questions)

1. Scaffold, core/module/lesson split, OpenShift simulation, tests passing.
2. 3D scene driven by the simulation (happy path animates end to end).
3. Overlay UI, captions, keyboard controls (walkthrough mode complete for scenario 1).
4. Scenarios 2–6.
5. Challenge mode with scoring and debrief.
6. Title screen with lesson picker (lesson 1 playable, future lessons shown as "coming
   soon"), polish, performance pass, single-file offline build verified.
