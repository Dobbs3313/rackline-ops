# Visual & UX Polish Progress (`agy/polish`)

Branch: `agy/polish` (worktree: `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish`).
Owned paths updated in this pass: `src/ui/`, `src/scene/`, `src/main.ts`, `docs/screenshots/polish/`, and `PROGRESS-polish.md`.
`src/core/` (including `src/core/contracts.ts`), `src/platforms/`, `src/lessons/`, and runtime dependencies in `package.json` were left completely untouched. Everything remains 100% platform-neutral, original procedural code, and ships as one self-contained offline `dist/index.html`.

---

## Pass 2 — Clearer First View & Bright Modern Data Hall (`docs/view-polish-design.md`)

### What Changed

#### 1. Browser Zoom & `rem` Conversion (`src/ui/styles.css`, `src/ui/catalog/catalog.css`, `src/ui/cssUnits.test.ts`)
- Replaced all viewport-dependent (`vw`, `vh`, `vmin`, `vmax`) rules in `font-size`, `padding`, `gap`, `height`, `width`, `min-width`, `min-height`, and CSS custom properties across both the in-run HUD and the lesson catalog with explicit `rem` sizing (keeping only `max-width`/`max-height` viewport overflow caps for popovers and dialogs).
- Removed viewport-height (`@media (max-height: 940px)`) and `>= 1860px` projector media queries from `src/ui/styles.css` so `1440×900` and `2160×1350` (67% zoom) render at identical CSS pixel dimensions and `Cmd/Ctrl −` / `+` cleanly scales the HUD and catalog.
- Added a unit test guard (`src/ui/cssUnits.test.ts`) that parses `src/ui/styles.css` and `src/ui/catalog/catalog.css` and fails if any `font-size`, `padding`, `gap`, `height`, `width`, or CSS custom property uses `vw`/`vh`/`vmin`/`vmax`.

#### 2. View Settings Popover, Free Hotkeys & Persistence (`src/ui/viewPreferences.ts`, `src/ui/index.ts`, `src/ui/viewModel.ts`, `src/ui/catalog/model.ts`, `src/main.ts`)
- Added a **View settings** popover triggered by the gear button in the bottom bar (or `V`) with four segmented controls:
  - **Captions (`C`)**: `Off` (default in both walkthrough and challenge per owner update) · `Compact` · `Full` — `C` cycles `Off → Compact → Full → Off`.
  - **Terminal / log (`L`)**: `Collapsed` (default on every start) · `Open` — `L` toggles.
  - **Text size (`T`)**: `Small` (13 px) · `Medium` (15 px, default) · `Large` (18 px) · `Extra large` (22 px) — sets root `html` `font-size` so the HUD and catalog scale cleanly for presenters and projectors.
  - **Room (`D`)**: `Daylight hall` (default) · `Simple` · `Night`.
- Added an in-run `?` keyboard shortcuts popover (matching and updating the catalog `?` help) listing all existing and new shortcuts (`C`, `L`, `T`, `D`, `V`, `?`). `Escape` closes open popovers before exiting to the title screen.
- Persisted all four settings plus Follow (`autoFollow`), open/closed side panel choices (`leftPanel`, `rightPanel`), and custom open terminal height (`terminalHeightRem`) under `rackline.view.v1` in `localStorage`, with safe fallbacks for missing/corrupt JSON or blocked storage.
- Updated `src/main.ts` so it no longer forces `captionsOn = true` on run start, persists Follow and room style cleanly, wires `onRoomStyleAutoFallback` to a dismissible notice, feeds live HUD-free `SafeViewportInsetsPx` to the scene, and exposes `window.__racklineStats()` for live FPS / draw-call inspection.
- Updated the lesson page walkthrough button copy in `src/ui/catalog/index.ts` to `"Step through it — press C for captions"`.

#### 3. Calm First View: Compact Bars, Floating Captions, Collapsible Terminal & Side Panels (`src/ui/index.ts`, `src/ui/styles.css`)
- **Top bar (`<= 44 px`)**: single non-wrapping row (`35–39 px` across all 9 lessons at `1366×768`, `1440×900`, `1920×1080`, and `2160×1350`).
- **Bottom bar (`<= 48 px`)**: single non-wrapping row (`44 px`) containing Play/Pause, Step, segmented speed control (`1× 10× 60× 300×`), Restart, thin inline timeline (progress bar with phase tick markers, inline current phase name, hover/click popover with full phase list), scenario picker, icon camera presets with tooltips, Follow, Network, always-visible labelled `Captions: Off/Compact/Full` button, View settings gear, and Fullscreen. Automatically condenses secondary button labels to icons at narrow viewports (`<= 1410px`) and at `Large` / `Extra large` text sizes so nothing wraps or clips off-screen.
- **Floating captions**:
  - `Off` (default): nothing rendered.
  - `Compact`: floating translucent dark-glass card over the bottom-left of the 3D view (`44 rem` max width, `70 px <= 80 px` at Medium), bold title + 2-line clamped body with a `"More"` toggle that expands until the next caption, and a compact glossary chip opening a popover (no side box).
  - `Full`: floating card (`60 rem` max width, scrolling after ~5 lines), never pushing the 3D scene.
  - Smooth cross-fade (`@keyframes caption-crossfade` with forced reflow on caption changes) and smooth layout transitions.
- **Terminal / operation log**:
  - `Collapsed` (default): docked one-line strip (`29 px <= 32 px` at Medium) showing newest line (preserving `admin@cp-0:~$` command prompts), line count, warning/error indicators, and expand chevron.
  - `Open`: floating panel over the lower scene with top-edge drag-to-resize (persisted as `terminalHeightRem`), live search filter, and Copy button.
  - Auto-opens **only** for a pending challenge-mode command decision (stacked cleanly below the command picker with zero overlap at both `1366×768` and `1440×900`), and auto-collapses when answered if it was auto-opened. Walkthrough mode never auto-opens it.
- **Floating side panels**: start collapsed to slim corner tabs (title + worst-status dot turning amber/red with panel health) below `1600 CSS px`, and open compact at `>= 1600 CSS px`, remembering the player's explicit choice.

#### 4. Bright Modern Data Hall & Safe-Viewport Camera (`src/scene/room.ts`, `src/scene/sceneController.ts`, `src/scene/layout.ts`, `src/scene/textures.ts`, `src/scene/index.ts`)
- Built 100% procedural, original data-hall geometry and canvas textures (`src/scene/room.ts`):
  - **`daylight` (default)**: 600 mm light-grey raised-floor tiles with soft sheen and perforated cold-aisle tiles; light paneled walls; high ceiling with linear LED strips; tall glass gallery windows showing procedural blue sky, soft clouds, and distant horizon with translucent floor sun patches; low-saturation instanced decorative rack rows (`18` `InstancedMesh`es, cool white/pale-blue LEDs only — never red/amber/green) with hot-aisle glass containment doors/roof panels, overhead yellow fiber raceways + grey ladder racks, right-wall cooling units, and matching light atmospheric haze. Lit with `HemisphereLight`, warm directional sun (2048 px PCF shadow map scoped to lesson racks), `PMREMGenerator` + Three's `RoomEnvironment`, and `ACESFilmicToneMapping`.
  - **`simple`**: the same bright hall and lighting without decorative rows, sun patches, environment map, or shadows.
  - **`night`**: the original dark `#090d14` room.
- Instant `setRoomStyle()` switching disposes 100% of replaced geometries, materials, textures, instanced meshes, and PMREM targets (verified leak-free in `src/scene/room.test.ts`).
- Automatic one-time low-FPS fallback (`LowFpsFallbackMonitor`): if Daylight stays below ~30 fps for 5 continuous seconds while visible, switches once to Simple and displays `"Switched to the simple room for speed — change it in View settings"`.
- Preserved contrast of all unlit in-scene signs, badges, LEDs, flight arcs, cables, `PENDING` area, and network/storage/VM/certificate/self-healing overlays (`toneMapped: false` + boosted bright-room overlay opacities and crisp pod borders).
- Updated camera presets to frame lesson racks strictly inside the dynamic HUD-free rectangle (`SafeViewportInsetsPx`), elevated the room view slightly to showcase the hall's scale while keeping lesson racks large, and clamped orbit bounds inside the hall and above the floor.

---

### How to See It

1. Verify typechecking, unit tests, single-file build, and offline check in `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish`:
   ```bash
   npm run typecheck && npm test && npm run build && npm run check:offline
   ```
2. Open the self-contained offline build directly in Chrome, Edge, Safari, or Firefox:
   ```
   file:///Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish/dist/index.html
   ```
3. Things to try:
   - Start any lesson: notice the bright Daylight data hall, 35 px top bar, 44 px single-row bottom bar, collapsed side tabs below 1600 px (open compact at 1920×1080), and captions Off by default.
   - Press `C` to cycle captions (`Off → Compact → Full → Off`); try `"More"` and the glossary chip popover in Compact mode.
   - Open Lesson 3 (Kubernetes kubeadm): notice the 29 px collapsed terminal strip in walkthrough mode, press `L` to open and drag its top edge to resize, and try Challenge mode to watch it auto-open cleanly beneath the command picker and auto-collapse after answering.
   - Open the gear icon (`V`) or press `T` (text size) and `D` (room style: Daylight hall / Simple / Night), zoom the browser with `Cmd/Ctrl −` and `+`, and reload to verify `rackline.view.v1` persistence.

---

### Measured Budgets & Verification Results

- **Automated checks**:
  - `npm run typecheck`: **0 errors**
  - `npm test`: **29/29 test files, 329/329 tests passed** (including `src/ui/viewPreferences.test.ts`, `src/ui/cssUnits.test.ts`, updated `src/ui/ui.test.ts` & `src/ui/viewModel.test.ts`, `src/scene/room.test.ts`, and `src/scene/layout.test.ts`)
  - `npm run build`: `dist/index.html` = **2,218,597 bytes** (**+67.2 KB** vs baseline `2,149,758 bytes`; budget `<= 150 KB`)
  - `npm run check:offline`: **PASS** (zero external network/CDN references)
  - Real browser console / page errors across all 9 lessons & interactions: **0 console errors, 0 page errors**

#### Budgets per Screen Size (Lesson 1 at start, default settings, headless Chrome + Metal WebGL)

| Viewport | Top bar (`<= 44 px`) | Bottom chrome (`<= 120 px`; `<= 130 px` @1080p) | Bottom bar (`<= 48 px`, 0 wrap) | Side panels default | Captions default |
| --- | ---: | ---: | ---: | --- | --- |
| `1440×900` | **35 px** *(was 44 px)* | **44 px** *(was 253 px)* | **44 px** *(0 wrap)* | Collapsed tabs | Off (hidden) |
| `1366×768` | **35 px** *(was 43 px)* | **44 px** *(was 251 px)* | **44 px** *(0 wrap)* | Collapsed tabs | Off (hidden) |
| `1920×1080` | **35 px** *(was 54 px)* | **44 px** *(was 311 px)* | **44 px** *(0 wrap)* | Open compact (`285 / 300 px`) | Off (hidden) |
| `2160×1350` *(67% zoom)* | **35 px** *(was 60 px)* | **44 px** *(was 300 px)* | **44 px** *(0 wrap)* | Open compact | Off (hidden) |

- **Browser zoom parity (`2160×1350` vs `1440×900` at fixed Medium 15 px)**: 100% identical CSS px dimensions (`topBar` 35 px, `bottomBar` 44 px, `compact caption` 660×70 px with 12.6 px body font, `leftPanel` 285 px). Catalog headings scale smoothly with `rem` (`21.75 px` Medium → `31.9 px` Extra large).
- **Large (18 px) & Extra large (22 px) bottom-bar fit**: 0 right-edge clipping at both `1440×900` (`1405 / 1405 px`) and `1366×768` (`1331 / 1331 px`); `Captions`, `View settings` gear, and `Fullscreen` remain fully reachable.
- **Floating overlays & sub-budgets (Medium 15 px)**: Compact caption = **70 px** (`<= 80 px`), Full caption = **99 px**, Collapsed terminal strip = **29 px** (`<= 32 px`), Lesson 4 DR (`BACKUPS` + collapsed terminal + bar) = **108 px** (`<= 120 px`), Lesson 3 Challenge command picker + auto-opened terminal gap = **+251.1 px** at `1440×900` and **+119.1 px** at `1366×768` (zero overlap).

#### All 9 Lessons (Start Budgets at `1440×900` & `1366×768` + Full Walkthrough to 100% at `300×`)

| Lesson | Top bar (`1440` / `1366`) | Bottom chrome (`1440` / `1366`) | Bar wrap | `300×` to 100% | Terminal auto-opened? | Console errors |
| --- | ---: | ---: | --- | --- | --- | ---: |
| 1. `openshift-upgrade` | 35 / 35 px *(was 44 / 43)* | 44 / 44 px *(was 253 / 251)* | No | PASS | No | 0 |
| 2. `cloudfoundry-bosh-upgrade` | 35 / 35 px *(was 73 / —)* | 77 / 77 px *(was 377 / —)* | No | PASS | No | 0 |
| 3. `kubernetes-kubeadm-upgrade` | 35 / 35 px *(was 44 / —)* | 77 / 77 px *(was 442 / —)* | No | PASS | No | 0 |
| 4. `openshift-dr` | 35 / 35 px | 77 / 77 px | No | PASS | No | 0 |
| 5. `cloudfoundry-cert-rotation` | 35 / 35 px | 77 / 77 px | No | PASS | No | 0 |
| 6. `openshift-virt` | 35 / 35 px | 77 / 77 px | No | PASS | No | 0 |
| 7. `network-maintenance` | 35 / 35 px *(was 44 / —)* | 77 / 77 px *(was 342 / —)* | No | PASS | No | 0 |
| 8. `storage-disk-failure` | 35 / 35 px *(was 73 / —)* | 77 / 77 px *(was 394 / —)* | No | PASS | No | 0 |
| 9. `cloudfoundry-cell-failure` | 39 / 39 px *(was 38 / —)* | 77 / 77 px *(was 342 / —)* | No | PASS | No | 0 |

#### Lesson 2 Room View Performance (`1440×900`, 9 hosts / 43 VMs, headless Chrome + Metal WebGL)

| Room Style | Measured FPS (target `>= 50`) | Total Draw Calls (extra vs Night `<= 150`) | Startup `textureInitMs` (`<= 300 ms`) |
| --- | ---: | ---: | ---: |
| Daylight hall | **60.1–60.3 fps** | 414 (**+30** vs Night; 32 room draw calls, 18 instanced meshes) | **36.5 ms** |
| Simple | **60.4 fps** | 309 (−75 vs Night; 8 room draw calls) | **36.5 ms** |
| Night | **60.1–60.3 fps** | 384 (baseline; 1 room draw call) | **36.5 ms** |

*(Note: headless Chrome on macOS with Metal ANGLE caps `requestAnimationFrame` at 60 Hz; Daylight sustained a solid 60 fps with zero dropped frames.)*

---

### Before & After Screenshots (`docs/screenshots/polish/`)

| Subject | Before | After |
| --- | --- | --- |
| Lesson 1 at start (`1440×900`) | [before-v2-lesson1-start-1440x900.png](docs/screenshots/polish/before-v2-lesson1-start-1440x900.png) | [after-v2-lesson1-start-1440x900.png](docs/screenshots/polish/after-v2-lesson1-start-1440x900.png) |
| Lesson 1 at start (`1366×768`) | [before-v2-lesson1-start-1366x768.png](docs/screenshots/polish/before-v2-lesson1-start-1366x768.png) | [after-v2-lesson1-start-1366x768.png](docs/screenshots/polish/after-v2-lesson1-start-1366x768.png) |
| Lesson 1 at start (`1920×1080`) | [before-v2-lesson1-start-1920x1080.png](docs/screenshots/polish/before-v2-lesson1-start-1920x1080.png) | [after-v2-lesson1-start-1920x1080.png](docs/screenshots/polish/after-v2-lesson1-start-1920x1080.png) |
| Lesson 1 at `2160×1350` (67% zoom parity) | [before-v2-lesson1-start-2160x1350.png](docs/screenshots/polish/before-v2-lesson1-start-2160x1350.png) | [after-v2-lesson1-start-2160x1350.png](docs/screenshots/polish/after-v2-lesson1-start-2160x1350.png) |
| Lesson 3 after 3 steps (collapsed strip / open terminal) | [before-v2-lesson3-steps-1440x900.png](docs/screenshots/polish/before-v2-lesson3-steps-1440x900.png) | [after-v2-lesson3-steps-1440x900.png](docs/screenshots/polish/after-v2-lesson3-steps-1440x900.png) · [after-v2-lesson3-terminal-open-1440x900.png](docs/screenshots/polish/after-v2-lesson3-terminal-open-1440x900.png) |
| Lesson 3 challenge mode command decision | [before-v2-lesson3-challenge-cmd-1440x900.png](docs/screenshots/polish/before-v2-lesson3-challenge-cmd-1440x900.png) | [after-v2-lesson3-challenge-cmd-1440x900.png](docs/screenshots/polish/after-v2-lesson3-challenge-cmd-1440x900.png) |
| Lesson 2 room view (`Daylight` / `Simple` / `Night`) | [before-v2-lesson2-room-1440x900.png](docs/screenshots/polish/before-v2-lesson2-room-1440x900.png) | [after-v2-lesson2-room-daylight-1440x900.png](docs/screenshots/polish/after-v2-lesson2-room-daylight-1440x900.png) · [after-v2-lesson2-room-simple-1440x900.png](docs/screenshots/polish/after-v2-lesson2-room-simple-1440x900.png) · [after-v2-lesson2-room-night-1440x900.png](docs/screenshots/polish/after-v2-lesson2-room-night-1440x900.png) |
| Lesson 7 network view (`1440×900`) | [before-v2-lesson7-network-1440x900.png](docs/screenshots/polish/before-v2-lesson7-network-1440x900.png) | [after-v2-lesson7-network-1440x900.png](docs/screenshots/polish/after-v2-lesson7-network-1440x900.png) |
| Lesson 8 storage view (`1440×900`) | [before-v2-lesson8-storage-1440x900.png](docs/screenshots/polish/before-v2-lesson8-storage-1440x900.png) | [after-v2-lesson8-storage-1440x900.png](docs/screenshots/polish/after-v2-lesson8-storage-1440x900.png) |
| Lesson 9 cell failure room view (`1440×900`) | [before-v2-lesson9-cell-failure-1440x900.png](docs/screenshots/polish/before-v2-lesson9-cell-failure-1440x900.png) | [after-v2-lesson9-cell-failure-1440x900.png](docs/screenshots/polish/after-v2-lesson9-cell-failure-1440x900.png) |
| Captions (`Off` / `Compact` / `Full`) | — | [after-v2-captions-off-1440x900.png](docs/screenshots/polish/after-v2-captions-off-1440x900.png) · [after-v2-captions-compact-1440x900.png](docs/screenshots/polish/after-v2-captions-compact-1440x900.png) · [after-v2-captions-full-1440x900.png](docs/screenshots/polish/after-v2-captions-full-1440x900.png) |
| Text sizes (`Small` / `Extra large`) & View settings | — | [after-v2-text-small-1440x900.png](docs/screenshots/polish/after-v2-text-small-1440x900.png) · [after-v2-text-xlarge-1440x900.png](docs/screenshots/polish/after-v2-text-xlarge-1440x900.png) · [after-v2-view-settings-1440x900.png](docs/screenshots/polish/after-v2-view-settings-1440x900.png) |

---

### Contract Change Requests (for a future `src/core/contracts.ts` merge)

`src/core/contracts.ts` was **not edited** on this branch. Everything below is currently wired through `ExtendedSceneController` / `SceneOptions` in `src/scene/index.ts` and `ExtendedUIController` / `ExtendedUICallbacks` in `src/ui/index.ts`, and can optionally be promoted onto `src/core/contracts.ts` later:

1. **Scene HUD-free viewport & performance hooks (`SceneController` & `SceneOptions`)**:
   - Export `SafeViewportInsetsPx { top: number; right: number; bottom: number; left: number }` and `ScenePerformanceStats { fps: number; drawCalls: number; roomStyle: RoomStyle; textureInitMs: number }`.
   - Add optional `setSafeViewportInsets?(insets: SafeViewportInsetsPx): void` and `getPerformanceStats?(): ScenePerformanceStats` on `SceneController`.
   - Document `initialRoomStyle?: RoomStyle` and `onRoomStyleAutoFallback?: (nextStyle: RoomStyle, message: string) => void` on `SceneOptions`.
2. **UI layout & room-fallback hooks (`UICallbacks` & `UIController`)**:
   - Add optional `onSetCaptionMode?(mode: "off" | "compact" | "full"): void` and `onLayoutChange?(): void` on `UICallbacks`.
   - Add optional `getSafeViewportInsets?(): SafeViewportInsetsPx`, `showRoomNotice?(message: string): void`, and `setRoomStyleDisplay?(style: RoomStyle): void` on `UIController`.

---

### Open Questions

1. **Room fallback persistence on slow hardware**: When `LowFpsFallbackMonitor` automatically switches `Daylight hall` → `Simple` after 5 s below 30 fps, it updates the live session and displays the notice without overwriting the player's stored `roomStyle` preference so plugging into a faster GPU/display still tries Daylight on the next reload; if the owner prefers auto-fallback to persist `simple` in `localStorage` until manually changed back, `handleRoomStyleAutoFallback` in `src/main.ts` can call `updateViewPreferences({ roomStyle: nextStyle })`.
2. **Text-size button in the catalog header**: Text size currently persists across the catalog and all lessons via root `html` `font-size` and can be changed in-run via View settings (`V`) or `T`. If presenters also want a quick text-size switcher directly in the catalog header before starting a lesson, we can expose the same 4-step segmented control next to the catalog `?` button.

---

## Earlier Polish Pass Archive (Pass 1 — VM Auto-Follow, 43-VM Density & `PENDING` Framing)

### Done (Pass 1)

1. **Platform-Neutral VM Auto-Follow Framing (`src/scene/layout.ts`, `src/scene/sceneController.ts`)**: `computeNodeFollowFraming` frames full physical hypervisor hosts plus neighboring hosts in the same rack for VM nodes (`hostServerId`), eases transitions via `cameraTween`, and cancels follow cleanly on manual orbit/preset clicks.
2. **Whole-Room 43-VM Density & Projector Legibility (`src/scene/layout.ts`, `src/scene/textures.ts`, `src/scene/sceneController.ts`)**: Expanded VM rack geometry (`VM_SHELF_WIDTH = 2.68`, `VM_RACK_SPACING = 2.86`, `VM_U_HEIGHT = 0.25`) and `768×256` VM plates for untruncated names and `>= 14 px` cap-height at 1080p.
3. **Diego Evacuation Visibility & Cross-Rack Auto-Follow (`src/scene/animation.ts`, `src/scene/sceneController.ts`, `src/scene/layout.ts`)**: Instanced 3D cylindrical flight arcs and 12-edge evacuating wireframe cages with cross-rack source/destination framing.
4. **Unobstructed `PENDING` Area & Bare-Metal `Workers` Framing (`src/scene/layout.ts`, `src/scene/sceneController.ts`)**: Safe-viewport projection keeping `PENDING` unobstructed across `1920×1080` and `1600×900`.
5. **Follow Mode UX, Hotkey `A`, Manual Auto-Off & Zoomed-Out Marker (`src/ui/`, `src/main.ts`, `src/scene/`)**: `A` hotkey, manual auto-off notice (`"Follow off — press A to follow again"`), and zoomed-out glowing halo + floating step marker when Follow is off.

### Earlier Pass 1 Screenshots (`docs/screenshots/polish/`)

| Subject | Before | After |
| --- | --- | --- |
| Room view during `diego_cell` rollout (`1920×1080`) | [before-room-diego-rollout-1920x1080.png](docs/screenshots/polish/before-room-diego-rollout-1920x1080.png) | [after-room-diego-rollout-1920x1080.png](docs/screenshots/polish/after-room-diego-rollout-1920x1080.png) |
| Auto-follow during Diego evacuation (`1920×1080`) | [before-autofollow-diego-evac-1920x1080.png](docs/screenshots/polish/before-autofollow-diego-evac-1920x1080.png) | [after-autofollow-diego-evac-1920x1080.png](docs/screenshots/polish/after-autofollow-diego-evac-1920x1080.png) |
| `PENDING` area (`1920×1080`) | [before-pending-area-1920x1080.png](docs/screenshots/polish/before-pending-area-1920x1080.png) | [after-pending-area-1920x1080.png](docs/screenshots/polish/after-pending-area-1920x1080.png) |
| `PENDING` area (`1600×900`) | [before-pending-area-1600x900.png](docs/screenshots/polish/before-pending-area-1600x900.png) | [after-pending-area-1600x900.png](docs/screenshots/polish/after-pending-area-1600x900.png) |
| Lesson 1 `Workers` preset (`1920×1080`) | [before-lesson1-workers-1920x1080.png](docs/screenshots/polish/before-lesson1-workers-1920x1080.png) | [after-lesson1-workers-1920x1080.png](docs/screenshots/polish/after-lesson1-workers-1920x1080.png) |
| Follow-off notice & zoomed-out marker (`1920×1080`) | — | [after-follow-off-notice-1920x1080.png](docs/screenshots/polish/after-follow-off-notice-1920x1080.png) |
| Lesson 1 Room `PENDING` check (`1920×1080`) | — | [after-lesson1-pending-room-1920x1080.png](docs/screenshots/polish/after-lesson1-pending-room-1920x1080.png) |
