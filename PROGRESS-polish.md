# Visual & UX Polish Progress (`agy/polish`)

Branch: `agy/polish` (worktree: `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish`).
Owned directories updated: `src/scene/`, `src/ui/`, `src/main.ts`, `docs/screenshots/polish/`, and `PROGRESS-polish.md`.
`src/core/`, `src/platforms/`, `src/lessons/`, and `src/core/contracts.ts` were left untouched, and all rendering remains driven purely by platform-neutral `ClusterSnapshot` fields (`hostServerId`, `pods`, `groups`, `datacenter`, `vocabulary`, `operationLog`).

---

## Done

### 1. Platform-Neutral VM Auto-Follow Framing (`src/scene/layout.ts`, `src/scene/sceneController.ts`)
- Updated `computeNodeFollowFraming` so when the active node has `hostServerId` (a VM in `vmLayout`), the camera frames its entire physical hypervisor host (chassis, nameplate with zone, full VM shelf) plus neighboring hosts in the same rack, clamping width to at least `max(RACK_WIDTH, VM_SHELF_WIDTH)` (never zooming tightly onto a single VM block).
- Bare-metal `computeNodeFollowFraming` framing for nodes without `hostServerId` remains unchanged.
- All follow transitions smoothly ease via `cameraTween` (`easeInOutCubic`), and any manual camera drag/wheel (`OrbitControls` `"start"` event) or camera preset click cancels any active follow tween without fighting the presenter.

### 2. Whole-Room 43-VM Density & Projector Legibility (`src/scene/layout.ts`, `src/scene/textures.ts`, `src/scene/sceneController.ts`)
- Expanded VM rack geometry (`VM_SHELF_WIDTH = 2.68`, `VM_RACK_SPACING = 2.86`, `VM_U_HEIGHT = 0.25`) and trimmed VM-bearing rack heights tightly around the occupied U range (`globalMinOccupiedU - 4 .. globalMaxOccupiedU + 1`) in `computeDatacenterLayout(..., { hasVms })` and `createRackVisual`.
- Sized 1-row (`0.38..0.44`) and 2-row (`0.39..0.41`) VM blocks and `768×256` textures (`drawVmBlockPlate` top name font `142–158 px` with lower pill `pillY: 154`) so full instance names (such as `diego_cell/4` and `loggregator_trafficcontroller/0`) remain untruncated and achieve `>= 14 px` strict glyph cap-height at `1920×1080` in `"room"` view without screen-space rectangle overlap (`layout.test.ts`).
- Separated app-instance cubes (`VM_POD_SIZE = 0.115`) `+0.024` world units above each VM top surface (`computeVmPodPosition`), keeping cubes `>= 10 px` on screen in `"room"` view and cleanly clear of VM labels and adjacent rows.

### 3. Diego Evacuation Visibility & Cross-Rack Auto-Follow (`src/scene/animation.ts`, `src/scene/sceneController.ts`, `src/scene/layout.ts`)
- Replaced WebGL 1px `THREE.Line` flight arcs and `LineSegments` evacuating cages with instanced 3D cylindrical tubular arcs (`FLIGHT_ARC_RADIUS = 0.032` + glowing head sphere) and instanced 12-edge 3D wireframe cages (`createWireframeBoxGeometry`), making flight paths and evacuating copies clearly readable from the back of a room until removed.
- Compressed/tuned `podFlightSeconds` (`clamp(1.35 - 0.385 * logSpeed, 0.34, 1.35)`) so flights linger noticeably at presentation speeds (`1.35 s` at `1×`, `~0.66 s` at `60×`).
- Tracked evacuation source/destination pairs (`NodeMoveHighlight` and `TrackedNodeMove` in `SceneAnimationState`) so both sending and receiving VM blocks receive pulsing perimeter outlines and subtle emissive highlights during evacuation flights.
- Added `computeAutoFollowFraming`: while an active VM belongs to a rolling/canary group whose VMs carry workload instances (`doesNodeGroupCarryInstances`), auto-follow frames both source and destination hosts across adjacent racks (`involvedRackIds.size === 2`) and falls back smoothly to the `"room"` preset if 3 racks, non-adjacent racks, or `Pending` destinations are involved.

### 4. Unobstructed `PENDING` Area & Bare-Metal `Workers` Framing (`src/scene/layout.ts`, `src/scene/sceneController.ts`, `src/ui/styles.css`)
- Added safe-viewport camera projection (`frameBoxInSafeViewport`, `getDefaultSafeInsets`) accounting for compact left/right drawers, top bar, and bottom caption/operation log panels, and placed/sized the `Pending` platform (`VM_PENDING_OFFSET_X = 2.16`, `VM_PENDING_PAD_WIDTH = 1.34`; `PENDING_OFFSET_X = 2.04`) so the `PENDING` sign is 100% clear of the right panel and above the bottom log bar at both `1920×1080` and `1600×900` in Lesson 1 and Lesson 2.
- Slightly tightened compact `.op-log-list` max-height and `.caption-card` vertical padding (`src/ui/styles.css`).
- Kept bare-metal `"workers"` framing (`!hasVms`) zoomed with large `>= 16 px` version badges while shifting the safe viewport right (`{ left: 0.205, right: 0.045, top: 0.065, bottom: 0.28 }`) so `Rack B`'s `worker-0` clears `.hud-panel-left`.

### 5. Follow Mode UX, Hotkey `A`, Manual Auto-Off & Zoomed-Out Marker (`src/ui/`, `src/main.ts`, `src/scene/`)
- Updated the bottom control bar button to display a clear icon, `"Follow: On"` / `"Follow: Off"` text, `<kbd>A</kbd>` badge, and tooltip `(A)`, and added `A Follow` to the title screen keyboard shortcut bar (`src/ui/index.ts`).
- Wired `a` / `A` in `resolveKeyAction` (`src/ui/viewModel.ts`) and key handler (`src/ui/index.ts`).
- Clicking any camera preset (`Whole room`, `Control plane`, `Workers`) or orbiting/zooming with the mouse (`OrbitControls` `"start"` -> `onUserCameraInteract`) automatically turns Follow off, keeps the camera under presenter control, and shows an unobtrusive auto-dismissing pill: `"Follow off — press A to follow again"`.
- Added zoomed-out active markers in `sceneController.ts` (`followGlowGroup` + floating `followMarkerMesh` step banner from `createFollowMarkerTexture` / `drawFollowMarkerTag`, e.g., `"diego_cell/5 · executing drain"`) on whichever bare-metal server or VM is actively updating/faulted while Follow is off; the camera remains stationary on its own while Follow is off.
- Added session-scoped Follow persistence (`FollowState`, `resolveFollowForRun`, `toggleFollowState`, `turnFollowOffOnManualCamera` in `src/ui/viewModel.ts` wired in `src/main.ts`) so the Follow setting is remembered across restarts, scenario switches, and runs in the same browser session.

---

## How to See It

1. Verify typechecking, tests, single-file build, and offline check inside `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish`:
   ```bash
   npm run typecheck && npm test && npm run build && npm run check:offline
   ```
2. Open the self-contained build directly in a browser (no network required):
   ```
   file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/dist/index.html
   ```
   Or run `npm run dev` for hot reload.
3. Things to try in Lesson 2 (Cloud Foundry):
   - Watch `#15 diego_cell` with **Follow: On** to see host+neighbor / cross-rack framing and 3D evacuation arcs (`Evacuating` cages + source/dest highlights).
   - Click **Whole room** (or orbit/scroll with the mouse) to trigger automatic **Follow: Off**, see `"Follow off — press A to follow again"`, and watch the zoomed-out glowing outline + step marker track active VMs from the room view. Press `A` to resume Follow.
   - Switch to Scenario `[3] Not enough Diego capacity` (verifying Follow preference persists) and run until `600 s evacuation timeout` shows the `PENDING` sign (`insufficient resources: memory`) and pending cubes at both `1920×1080` and `1600×900`.

---

## Verification Results

- `npm run typecheck`: passed
- `npm test`: passed — 10 test files, 87 tests total (including new PerspectiveCamera pixel-projection & `PENDING`/cross-rack tests in [layout.test.ts](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/src/scene/layout.test.ts), move-highlight tests in [animation.test.ts](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/src/scene/animation.test.ts), and `A`/Follow/auto-off/persistence tests in [viewModel.test.ts](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/src/ui/viewModel.test.ts) and [ui.test.ts](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/src/ui/ui.test.ts))
- `npm run build`: passed (`dist/index.html`, single-file bundle)
- `npm run check:offline`: passed (`OK: dist/index.html is self-contained (870 KiB)`)
- **Real Chromium verification (`file:///.../dist/index.html` at `1920×1080` and `1600×900`)**:
  - Lesson 2 Scenario 1 (`Happy path`) completed to `100%` (`Errands & Done`, `43/43 VMs`, `Reported 11.0.5`) at `300×`; `diego_cell` rollout verified in both Auto-Follow and Whole Room modes.
  - Lesson 2 Scenario 3 (`Not enough Diego capacity`) verified until `UNCLAIMED` / `2 APP INSTANCES PENDING` (`insufficient resources: memory`) appeared cleanly in room view at both `1920×1080` and `1600×900`.
  - Lesson 1 Scenario 1 (`Happy path`) verified in `Whole room` (`PENDING` clear at `1920×1080` & `1600×900`) and `Workers` presets and completed to `100%` (`CV Completed (Workers)`, `Reported 4.22.24`) at `300×`.
  - Mouse wheel zoom on `<canvas>`, preset clicks, `A` hotkey toggle, and session persistence across Scenario switch, Restart, and Title transition verified interactively.
  - Console check (`list_console_messages`): `<no console messages found>` (zero errors/warnings).

---

## Before & After Screenshots (`docs/screenshots/polish/`)

| Subject | Before | After |
| --- | --- | --- |
| Room view during `diego_cell` rollout (`1920×1080`) | [before-room-diego-rollout-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/before-room-diego-rollout-1920x1080.png) | [after-room-diego-rollout-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/after-room-diego-rollout-1920x1080.png) |
| Auto-follow during Diego evacuation (`1920×1080`) | [before-autofollow-diego-evac-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/before-autofollow-diego-evac-1920x1080.png) | [after-autofollow-diego-evac-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/after-autofollow-diego-evac-1920x1080.png) |
| `PENDING` area (`1920×1080`) | [before-pending-area-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/before-pending-area-1920x1080.png) | [after-pending-area-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/after-pending-area-1920x1080.png) |
| `PENDING` area (`1600×900`) | [before-pending-area-1600x900.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/before-pending-area-1600x900.png) | [after-pending-area-1600x900.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/after-pending-area-1600x900.png) |
| Lesson 1 `Workers` preset (`1920×1080`) | [before-lesson1-workers-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/before-lesson1-workers-1920x1080.png) | [after-lesson1-workers-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/after-lesson1-workers-1920x1080.png) |
| Follow-off notice & zoomed-out marker (`1920×1080`) | — | [after-follow-off-notice-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/after-follow-off-notice-1920x1080.png) |
| Lesson 1 Room `PENDING` check (`1920×1080`) | — | [after-lesson1-pending-room-1920x1080.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/docs/screenshots/polish/after-lesson1-pending-room-1920x1080.png) |

---

## Open Questions

1. **Follow-off floating label during concurrent updates**: While Follow is off, every actively updating node/VM gets a bright glowing halo outline, and the primary active node (`pickAutoFollowNodeId`) renders the floating step banner so nearby VM labels on the same host never collide. If concurrent rollouts (such as Lesson 2 Scenario 6 `max_in_flight: 2`) should display separate floating banners above every active VM rather than one primary banner plus outlines, `applyVmStates` can opt into rendering `followMarkerMesh` on all active nodes instead of just `followOffMarkerNodeId`.
2. **Cross-rack evacuation hold duration at `300×`**: Tracked moves hold cross-rack framing for `Math.max(1.6, flightSeconds * 2.2)` seconds. At very high scrub speed (`300×`), successive cells move quickly enough that `Follow: On` transitions smoothly across hosts while still prioritizing legibility of active arcs over snappy camera cuts.
