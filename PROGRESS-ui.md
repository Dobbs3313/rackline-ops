# UI Progress (`agy/ui`)

## What's done

Implemented the platform-neutral overlay UI (`src/ui/`) and dev-only demo harness (`ui-demo.html` + `src/ui/demo.ts`) strictly against `src/core/contracts.ts` (zero imports from `src/platforms`, `src/lessons`, or `src/scene`, zero runtime dependencies, zero network calls):

- **`src/ui/index.ts`**: Exports `createUI(root: HTMLElement, cb: UICallbacks): UIController`:
  - **Title screen (`showTitle`)**: Placeholder working title (`Rackline Ops: Platform Operations Simulator`), lesson picker cards showing `"Coming soon"` for unavailable lessons, Walkthrough vs Challenge mode choice, scenario picker with `[hotkey]` badges, and Start CTA calling `cb.onStartLesson`.
  - **In-run HUD (`startRun`, `update`, `handleEvents`)**: Overlays a full-screen viewport with `pointer-events: none` outside interactive panels so the center stays unobstructed over the 3D scene:
    - **Top bar**: Back-to-title button, lesson title, platform and mode badges, `fromVersion -> toVersion` plus `Reported <clusterVersion>` badge, current phase (plus `Stalled` / `Completed` indicators), tabular simulated clock (`HH:MM:SS`), and overall progress bar.
    - **Left panel (collapsible)**: Modeled on the Control Plane section of `oc adm upgrade status` — assessment badge, target/reported version, currently updating components, completion summary, elapsed duration, and components grouped by `ComponentState.group` (with collapsible groups, parallel group tags, optional messages, and `Available` / `Progressing` / `Degraded` rendered with inline SVG icons + text).
    - **Right panel (collapsible)**:
      - Modeled on the Worker Upgrade section of `oc adm upgrade status` — per-group (`snapshot.vocabulary.group`) assessment, `maxUnavailable`, paused indicator, `"50% (1/2)"`-style completion readout, and per-node tables (`Name` with health LED + cordon icon, `Assessment`, `Phase` using `snapshot.vocabulary.drain` and inline progress bar, `Version`).
      - Modeled on Update Health — active alerts sorted by severity (`Critical` / `Warning` / `Info`) with icon + text, `SINCE` duration, affected node/impact, and message.
      - Collapsible Workloads & Capacity legend using `WORKLOAD_PALETTE` paired with workload names, ready counts, pending counts, and `snapshot.vocabulary.disruptionRule` tooltips, plus a collapsible Activity Log populated by `handleEvents`.
    - **Bottom bar**: Large projector-friendly narration caption (`>= 24px` at `1920x1080`) with optional glossary term callout (`caption.term`), phase timeline with completion/active markers, and playback/view controls (`Space` play/pause, `→` next step, `1×`/`10×`/`60×`/`300×` speed, `R` restart, `1`–`9` scenario switching by `ScenarioDefinition.hotkey`, `C` captions toggle, `F` fullscreen toggle, `Esc` back to title, camera preset buttons for `room` / `control-plane` / `workers`, and auto-follow toggle).
  - **Decision dialog (`snapshot.pendingDecision`)**: High-contrast center prompt with `"Peek Cluster"` minimize toggle and large option buttons calling `cb.onAction({ type: "choose", ... })`.
  - **Debrief screen (`showDebrief`)**: Total score and grade indicator, simulated duration, per-workload availability vs SLO table (with `WORKLOAD_PALETTE` swatches and `SLO Met` / `SLO Missed` icon+text badges), recorded mistakes with decision prompts and explanations, debrief notes, and Retry (`R`) / Back to Title (`Esc`) buttons.
  - **Platform neutrality**: Uses `snapshot.vocabulary`, `STATUS_COLORS`, and `WORKLOAD_PALETTE` throughout; never relies on color alone.
- **`src/ui/viewModel.ts`**: Pure, DOM-free view-model formatting, grouping, `oc adm upgrade status` summaries, alert sorting, debrief modeling, and keyboard shortcut resolution.
- **`src/ui/icons.ts`**: Self-contained inline SVG icon factory (zero external assets).
- **`src/ui/styles.css`**: Projector-friendly dark high-contrast styles responsive from `1366x768` up to `4K` (`3840x2160`).
- **Tests (`src/ui/viewModel.test.ts`, `src/ui/ui.test.ts`)**: Vitest unit tests covering view-model summaries, non-OpenShift platform vocabularies, keyboard handling, title/HUD/decision/debrief rendering, and cleanup.
- **Dev harness (`ui-demo.html`, `src/ui/demo.ts`)**: Renders the UI over a plain dark background with interactive mock snapshots cycling through Title, Pre-checks, Operators updating, Node draining, Blocked drain with `MCCDrainError` + `PodDisruptionBudgetAtLimit` alerts and Decision dialog, Completion, and Debrief.

## How to see it

1. Run the Vite dev server inside this folder:
   ```bash
   npm run dev
   ```
2. Open the dev harness in a browser at:
   - `http://localhost:5173/ui-demo.html`
   - Optional direct stage jump via query param: `?stage=0` through `?stage=6`.

## Verification run

- `npm run typecheck` — passed
- `npm test` — passed (3 test files, 13 tests)
- `npm run build` — passed, producing only `dist/index.html`
- `npm run check:offline` — passed (`dist/index.html` self-contained, 1 KiB, zero remote references)
- Visual & CDP verification in headless Chrome on `/ui-demo.html` across `1366x768`, `1920x1080` (`caption-body` computed `24.96px`, `caption-title` `26.88px`), and `3840x2160`, with zero console/page errors and zero 404s.

## Open questions

1. **Scenario switch / restart integration in `src/main.ts`**: `ClusterSnapshot` does not include `scenarioId` or `mode`. Currently `createUI` tracks `currentScenarioId` locally when `cb.onSelectScenario` fires and clears debrief state on `Retry`. Please confirm whether `src/main.ts` will re-call `ui.startRun(lesson, mode, scenarioId)` on scenario switches and restarts or only call `ui.update(...)` (both paths are handled).
2. **Working title**: Used `"Rackline Ops: Platform Operations Simulator"` as a placeholder title on the title screen; confirm final game name during integration.
3. **Camera preset hotkeys**: Camera presets (`room`, `control-plane`, `workers`) and auto-follow currently have clickable buttons (as specified); confirm if keyboard hotkeys are desired for them later.

## Contract change requests

None required.

Optional non-blocking enhancement for future consideration:
- Add optional `estimatedRemainingSimSeconds?: number` on `ClusterSnapshot` (or `ControlPlaneSummary`-level ETA metadata) if `oc adm upgrade status`-style `EST` countdowns are added to the simulation later without duplicating platform timing heuristics in `src/ui/`.
