# Integration & Presentation Progress (`agy/integrate`)

Covers integration of simulation + 3D scene + overlay UI (`src/main.ts`, `index.html`) plus projector legibility and UI footprint polish (`src/scene/`, `src/ui/`). No changes were made to `src/core/`, `src/platforms/`, or `src/lessons/` (nor to `src/core/contracts.ts`).

## Done

### 1. App Entrypoint & Game Loop (`src/main.ts`, `index.html`)
- Updated `index.html` title to `"Rackline Ops"` and full-viewport dark root styling (`100% × 100%`, `overflow: hidden`).
- Wired `LESSONS`, `createSimulation`, `createScene`, and `createUI` against `src/core/contracts.ts`:
  - Full-screen Three.js canvas layer (`z-index: 0`) mounted behind the pointer-transparent overlay UI root (`z-index: 10`, `pointer-events: none` outside HUD panels).
  - Starts on the title screen (`ui.showTitle(LESSONS)`).
  - On start (`onStartLesson`): creates the simulation with deterministic seed `20261207`, default playback speed `60×`, `autoFollow` enabled by default in `"walkthrough"` mode (disabled in `"challenge"` mode), reveals the 3D scene container, and calls `ui.startRun`.
  - `requestAnimationFrame` loop: when `playing` and `!snapshot.pendingDecision && !snapshot.finished`, advances `sim.advance(realDelta * speed)` with `realDelta` capped at `0.25` s, sends events to `scene.handleEvents` and `ui.handleEvents`, and updates `scene.update(snapshot)` and `ui.update(snapshot, playback)`.
  - Wired every `UICallbacks` entry: `onPlayPause`, `onNextStep` (`sim.nextStep`), `onSetSpeed`, `onRestart` and `onSelectScenario` (new `createSimulation` + `ui.startRun`), `onAction` (`sim.act`), `onCameraPreset`, `onToggleAutoFollow`, `onToggleCaptions`, and `onExitToTitle`.
  - Triggers `ui.showDebrief(sim.score())` once when a Challenge run finishes.

### 2. 3D Scene Projector Legibility (`src/scene/`)
- **Proportions & Blanking Panels (`src/scene/layout.ts`, `src/scene/textures.ts`, `src/scene/sceneController.ts`)**:
  - Updated rack/U geometry (`U_HEIGHT = 0.165`, `RACK_WIDTH = 2.10`, `RACK_INNER_WIDTH = 1.88`, `RACK_SPACING = 2.38`) so 1U/2U chassis read with realistic bare-metal proportions instead of thin strips.
  - Added `computeRackBlankingPanels` and procedural louvered blanking panels (`createBlankingPanelTexture`) filling all unused U slots across each rack.
  - Enlarged pod cubes (`POD_SIZE = 0.185`, `MAX_PODS_PER_ROW = 7`) and lowered the pod shelf cleanly below each server's bottom edge (`bottomY - (POD_SIZE + 0.048)`) so pods never occlude nameplates or version badges; hid empty pod shelves on idle `control-plane` servers with 0 pods.
  - Elevated the `PENDING` holding pad on a floor-grounded steel pedestal alongside the lower worker servers so flight arcs and camera framing stay tight.
- **Nameplates, Version Badges & Occupied-U Camera Framing**:
  - Enlarged front dynamic nameplates (`1.02` wide, aspect-matched `1024×144` for 1U and `768×216` for 2U) with larger bold typography and vector checkmarks, and moved status/progress overlays (`WRITING OS`, `POST`, `REBOOTING`, `STARTING`, `FAULT`) onto the left drive-bay zone so nameplates remain unobstructed.
  - Added rack-zone label banners directly above each rack's highest occupied server so `RACK A`, `RACK B`, and `RACK C` stay visible in occupied-U camera presets.
  - Updated `computePresetCameraFraming` for `"room"`, `"control-plane"`, and `"workers"` to frame the occupied U range (with a slight downward vertical target bias above the bottom caption bar). Verified in `layout.test.ts` and Chrome at `1920×1080` that node names and version text exceed `16 px` glyph height in the `"workers"` preset.
  - Updated `sceneController.ts` auto-follow reset so restarting/rewinding to `simSeconds <= 1` returns smoothly to the active camera preset.

### 3. Overlay UI Footprint & Controls (`src/ui/`)
- **Compact Side Panels in Walkthrough Mode (`src/ui/index.ts`, `src/ui/styles.css`, `src/ui/viewModel.ts`)**:
  - Added `"compact" | "expanded" | "collapsed"` panel states. Walkthrough runs start with both side panels in `"compact"` (`19.5%` left width, `20.5%` right width at `1920×1080`, `align-self: start`), showing the Control Plane summary card on the left and pool summary bars, Update Health alerts, and compact workload color legend on the right.
  - Even when expanded (`21.5%` left, `22.0%` right at `1920×1080`), each side panel stays at `<= 22%` of the viewport width and fits the 4-column node table without horizontal overflow.
  - Added `Details` / `Summary` toggle buttons and keyboard shortcuts `[` (left panel) and `]` (right panel) alongside the header minimize/restore chevrons, plus updated title-screen shortcut hints (`[ / ] Panels`).
  - Fixed control-plane `Completed` assessment calculation in `src/ui/viewModel.ts` (`summarizeControlPlane` and `summarizeNodeRow`) so `control-plane` nodes with `schedulable: false` report `Completed` rather than remaining stuck on `Progressing` once `ready` on `toVersion`.
  - Kept large projector captions (`27.84 px` title, `24.96 px` body measured at `1920×1080`).

### 4. Verification & Browser Screenshots
- **Checks passing after final code edits**:
  - `npm run typecheck` — passed
  - `npm test` — passed (9 test files, 58 tests)
  - `npm run build` — passed (`dist/index.html` single-file bundle, 722 KiB)
  - `npm run check:offline` — passed (zero remote HTTP/HTTPS references)
- **Real Chrome verification (`file:///.../dist/index.html` at `1920×1080`)**:
  - Zero console errors across title screen, walkthrough Scenario 1 to completion at `300×`, panel expand/collapse (`[` / `]`), Scenario 2 to `MCCDrainError` decision and resolution, and Challenge Scenario 5 to `100/100` Debrief screen.
- **Screenshots saved in `docs/screenshots/`** (not part of `dist/index.html`):
  - [01-title-screen.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate/docs/screenshots/01-title-screen.png) — Title screen with lesson, mode, and scenario pickers
  - [02-walkthrough-room-compact.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate/docs/screenshots/02-walkthrough-room-compact.png) — Walkthrough Room preset with compact side panels (`19.5%` / `20.5%`) and occupied-U framing
  - [03-walkthrough-workers-midrun.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate/docs/screenshots/03-walkthrough-workers-midrun.png) — Walkthrough Workers preset mid-upgrade (`worker-0` updated, `worker-1` cordoned)
  - [04-scenario1-completed.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate/docs/screenshots/04-scenario1-completed.png) — Scenario 1 completed at `300×` (`100%`, Control Plane and pools `Completed`)
  - [05-panels-expanded.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate/docs/screenshots/05-panels-expanded.png) — Both side panels expanded via `[` and `]` (`21.5%` / `22.0%`), showing ClusterOperators and node tables
  - [06-scenario2-pdb-decision.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate/docs/screenshots/06-scenario2-pdb-decision.png) — Scenario 2 (`PDB blocks a drain`) stalled at 1h with `MCCDrainError` alerts and decision modal
  - [07-challenge-debrief.png](file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate/docs/screenshots/07-challenge-debrief.png) — Challenge mode Scenario 5 completion Debrief screen (`100/100`)

## How to see it

1. Run verification and build the single-file app inside `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate`:
   ```bash
   npm run typecheck && npm test && npm run build && npm run check:offline
   ```
2. Open the offline single-file bundle directly in any browser:
   ```
   file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/integrate/dist/index.html
   ```
   Or start the Vite dev server with `npm run dev` and open `http://localhost:5173/`.

## Open questions

1. **Game title & working branding**: `index.html` uses `<title>Rackline Ops</title>` and the title screen heading reads `"Rackline Ops: Platform Operations Simulator"` with `"Working Title"` eyebrow text; confirm if a different final title is preferred.
2. **Auto-follow vs. camera preset interaction**: Currently, in Walkthrough mode `autoFollow` starts `On`, so selecting `"Whole room"` or `"Workers"` holds that preset until the next node transitions lifecycle state, at which point auto-follow frames the newly active node unless `Follow: Off` is toggled. Confirm whether clicking a camera preset should automatically pause `autoFollow` or keep the current behavior.

## Contract change requests

None required (`src/core/contracts.ts` remained unmodified). Post-integration enhancements noted in earlier `PROGRESS-*.md` reports (`ComponentState.upgradeable?: boolean`, `ClusterSnapshot.estimatedRemainingSimSeconds?: number`, and Scenario `6b` hotkey convention) remain optional future additions.
