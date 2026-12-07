# Progress: `cfview` (Platform-Neutral VM-on-Host Scene & UI)

Branch: `agy/cfview` (inside `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/cfview`)

## Done

### 1. Platform-Neutral 3D Scene (`src/scene/`)
- **Rack zones & hypervisor name plates**: `src/scene/textures.ts` and `src/scene/sceneController.ts` render `RackLayout.zone` (e.g., `z1`, `z2`, `z3`) as a pill on rack headers, and draw physical hypervisor plates (`ServerLayout.name`, e.g., `esxi-a1`, `HOST · z1`) on physical hosts when VMs (`hostServerId`) are present.
- **VM shelves & VM blocks**: `src/scene/layout.ts` (`computeVmPlacements`) arranges nodes with `hostServerId` onto 1- or 2-tier "VM shelves" directly in front of their physical host, supporting ~40 VMs across 3 zoned racks while keeping VM name/version text >= 16 px in the `"workers"` camera preset at 1920×1080 (`layout.test.ts` verifies this math at 40 VMs). Each VM renders its instance name, old/new version badge (respecting per-node `NodeState.targetVersion`), and a small `NodeState.activity` status tag (calm slate when steady `running`, cool blue on `starting`, amber on transitional BOSH phases, red on `failed`).
- **BOSH lifecycle animations**: `src/scene/animation.ts` and `src/scene/sceneController.ts` animate `draining`, `stopping` (amber fade), `recreating` (old VM dissolves down into a pulsing cyan wireframe while recreating, then materializes cleanly with a flash upon completion), `starting` (pulsing cool blue), `ready`, and `failed` / `faulted` (red chassis, red outline, `failed` tag).
- **Diego app instances & evacuation**: `src/scene/layout.ts` (`computeAllPodPlacements`, `computeVmPodPosition`) places pods hosted on VM nodes (`pod.nodeId`) as scaled cubes (`VM_POD_SCALE`) neatly on the top of their VM block. During `evacuating`, `animation.ts` keeps evacuating app instances anchored in place on the draining VM with a pulsing cyan wireframe outline until removed, while recording the evacuation origin so replacement instances arc-fly to their destination VMs. Pending instances go to the Pending pad showing `pod.reason` (e.g. `insufficient resources: memory`) and `vocabulary.workloadInstance` pluralized (falling back to pods).
- **Camera framing & auto-follow**: `computePresetCameraFraming` and `computeNodeFollowFraming` in `src/scene/layout.ts` resolve `hostServerId ?? id` so presets frame VM shelves tightly and auto-follow centers directly on the VM block being updated (covering `draining`, `stopping`, `recreating`, `starting`, `failed`).
- **Bare-metal preservation**: Lesson 1 (`OpenShift 4.x Cluster Upgrade`) continues using the exact bare-metal server shelves, blanking panels, and pod rendering unchanged.

### 2. Platform-Neutral Overlay UI (`src/ui/`)
- **Icons + text for all lifecycles & pod phases**: Added `power`, `evacuate`, `terminal`, and `server` SVGs in `src/ui/icons.ts` and full mappings in `src/ui/viewModel.ts` for `draining`, `stopping`, `recreating`, `starting`, `failed`, and pod phases `running`, `starting`, `evacuating`, `terminating`, `pending` (with `pendingReasons`). Fixed non-worker idle `schedulable: false` nodes/VMs so they are not flagged as cordoned, and respected per-VM `targetVersion`.
- **Optional vocabulary support**: `src/ui/viewModel.ts` and `src/ui/index.ts` honor `vocabulary.host`, `vocabulary.workloadInstance`, and `vocabulary.operation` whenever present (`vSphere host: esxi-b2 · z2`, `App instances & Capacity`, `Apply Changes` top badge / `Apply Changes Log` / `Apply Changes Complete`).
- **Instance group panel rollout details**: Group headers and cards display `order` (`#6`), `canaries`, `serial`/`parallel`, `phase`, and `currentZone` with BOSH-style summaries (`"canary in z1"`, `"z2: 1 of 3 in flight"`, `"failed in z2"`). When > 4 groups exist, walkthrough compact mode summarizes inactive groups in a grid while featuring active/degraded groups, and expanded mode keeps active groups expanded and minimizes inactive ones.
- **Operation log panel (`snapshot.operationLog`)**: Added a collapsible monospace panel at the bottom HUD (`renderOperationLog` in `src/ui/index.ts`), newest lines auto-scrolled to the bottom, warnings in amber and errors highlighted in red with error counts, compact by default in walkthrough mode and expanded in challenge mode, toggled with key `L` or header buttons. Hidden when `snapshot.operationLog` is absent.
- **Title screen metadata rule**: Unavailable lessons (`!lesson.available`) omit version ranges and machine counts on their cards; available VM-on-host lessons summarize host and VM counts cleanly.

### 3. Demo Harnesses & Verification
- **Scene demo (`/scene-demo.html`)**: Added `src/scene/vmDemoScript.ts` (`VmDemoTimeline`) alongside the bare-metal `DemoTimeline`, with a `Bare-Metal` / `VM-on-Host` switcher (`?mock=vm`, `?t=`, `?preset=`, `?follow=1`) exercising 3 zoned racks (`z1`–`z3`), 6 hosts (`esxi-a1..c2`), 14 VMs including Diego cells with app instances, an evacuation + pending memory pressure step, VM recreate dissolve/materialize, `diego_cell/3` job `rep` failure in red, and live log line preview.
- **UI demo (`/ui-demo.html`)**: Added `src/ui/vmDemoMock.ts` alongside the bare-metal stages, with `Mock` (`Bare-Metal` | `VM-on-Host`), `Stages` (`0`–`6`), and `Mode` (`Walkthrough` | `Challenge`) switchers demonstrating unavailable lesson metadata hiding, VM vocabularies, BOSH group policy/zone badges, evacuating/starting/pending app instances, and compact/expanded `Operation Log` with `L` toggle.
- **Automated checks** (all passing after final edits):
  - `npm run typecheck` -> passed
  - `npm test` -> 9 files, 70 tests passed (added unit tests in `src/scene/layout.test.ts`, `src/scene/animation.test.ts`, `src/scene/demoScript.test.ts`, `src/ui/viewModel.test.ts`, `src/ui/ui.test.ts`)
  - `npm run build` -> built self-contained `dist/index.html` (`787.64 kB` Vite output)
  - `npm run check:offline` -> `OK: dist/index.html is self-contained (769 KiB)`
- **Browser check (1920×1080)**: Verified OpenShift Lesson 1 (`http://127.0.0.1:4179/`) plays through scenario 1 at `300×` to `Completed` / `100%` (`6/6 updated`) with zero runtime JS/WebGL console errors, and verified `L` hotkey toggles the Operation Log in real Chromium.

## How to see it

1. Run `npm run dev` inside `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/cfview`:
   - Full Lesson 1 app: `http://127.0.0.1:5173/`
   - Scene VM-on-Host demo: `http://127.0.0.1:5173/scene-demo.html?mock=vm` (switch between `Bare-Metal` and `VM-on-Host` in the top-left bar; scrub to `t=860` for evacuation/pending, `t=1320` for VM recreate dissolve, `t=2300` for failed `diego_cell/3`)
   - UI VM-on-Host demo: `http://127.0.0.1:5173/ui-demo.html?mock=vm` (switch `Bare-Metal` vs `VM-on-Host`, `Stages` `0`–`6`, `Mode` `Walkthrough` vs `Challenge`, and press `L` to toggle the Operation Log)
2. Saved 1920×1080 screenshots in `docs/screenshots/`:
   - `docs/screenshots/scene-vm-hosts-and-zones.png` — 3 zoned racks (`z1`–`z3`), 6 hosts (`esxi-a1..c2`), 14 VMs on shelves, Diego cells with app instance cubes
   - `docs/screenshots/scene-vm-evacuation-pending.png` — canary `diego_cell/0` draining with outlined `evacuating` instances in place, pending app instance with `insufficient resources: memory`
   - `docs/screenshots/scene-vm-recreating-autofollow.png` — auto-follow framed on `diego_cell/0` dissolving into wireframe (`creating VM`) on `esxi-a2`
   - `docs/screenshots/scene-vm-failed-vm.png` — `diego_cell/3` faulted red (`failed: rep`) on `esxi-b2` (`z2`) with host fault plate and red log readout
   - `docs/screenshots/ui-title-unavailable-hidden.png` — title screen with available VM lesson (`6 hosts · 14 VMs`) and unavailable `Coming soon` card hiding version & machine counts
   - `docs/screenshots/ui-vm-canary-compact-oplog.png` — walkthrough compact mode with `Apply Changes` badge, `canary in z1` badges, evacuating/starting/pending app instances, and compact `Apply Changes Log`
   - `docs/screenshots/ui-vm-failed-expanded-oplog.png` — challenge expanded mode showing `diego_cell` VM table (`vSphere host: esxi-b2 · z2`, `Failed`, `failed: rep`), critical alert, decision modal, and expanded red error line in `Apply Changes Log`

## Open questions

- **Steady-state VM activity tags**: Currently VMs with `activity: "running"` render a subtle muted-slate tag so active VMs (`executing drain`, `creating VM`, `starting jobs`, `failed: rep`) draw immediate contrast; if preferred, steady `"running"` tags can be hidden on `ready` VMs (one condition in `src/scene/sceneController.ts`).
- **Completed instance groups in expanded view**: When `groups.length > 4`, completed/waiting groups render minimized (`#1`–`#5` with `Show N VMs`) above expanded active/degraded groups (`#6 diego_cell`) so active VMs remain visible without scrolling at 1080p. Let us know if you'd prefer all tables expanded by default instead.

## Contract change requests

- None required — all scene and UI VM features work strictly from the existing fields in `src/core/contracts.ts`.
- (Optional / non-blocking) `LessonDefinition` currently has no `platformVocabulary` field, so on the Title screen the VM unit label (`hosts` / `VMs` vs `servers`) is inferred from `lesson.cluster.hosts` / `hostServerId` rather than a lesson-level vocabulary object.
