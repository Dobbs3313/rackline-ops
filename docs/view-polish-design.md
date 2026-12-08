# A clearer first view and a bright, modern data hall — design

Written 2026-12-08 from the owner's play-through feedback. Scope: the in-run HUD (`src/ui/`), the 3D
room (`src/scene/`) and their wiring (`src/main.ts`). The simulation, platforms and lessons don't change.

## What the owner said

- Starting a lesson feels noisy and it's hard to see the racks. Captions are on by default and take
  too much room; so does the terminal. The two bottom bars take too much space.
- Zooming the browser out (or in) doesn't help: the bars still take the same room.
- The dark room makes the racks' 3D shape hard to see. Lighten it: a background that feels like an
  impressive, modern data center — "a large server room on a beautiful day".

## What we measured on main (874a0aa, Chrome, 1440x900 CSS px, default settings)

| Screen | Bottom chrome | 3D area left between the panels |
|---|---|---|
| Lesson 1 walkthrough at start | 227 px = 25 % of the height (caption 103 + timeline/controls 117) | 827 x 591 |
| Lesson 3 walkthrough after 3 steps | 448 px = **50 %** (terminal 181 + caption 135 + controls 117) | 827 x **370** |

- **Why browser zoom does nothing:** font sizes, paddings and panel widths in `src/ui/styles.css` use
  `clamp(…, N vw, …)` (e.g. `--caption-body-size: clamp(19px, 1.3vw, 44px)`, `--hud-font-size`,
  panel widths `clamp(250px, 21.5vw, 440px)`, ~40 more rules). Zooming out widens the viewport in CSS
  px, the `vw` terms grow, and the UI ends up the same physical size. This was done on purpose for
  projectors; we replace it with an explicit text-size setting (below).
- **Why the racks are hard to see:** `scene.background` and fog are `#090d14` (`FogExp2` 0.02), one
  ambient + one directional light, a dark floor, and near-black racks — the racks' edges, sides and
  shadows disappear into the room.

## Goals and budgets (checked by measurement, not by eye)

Measure with `getBoundingClientRect()` in a real browser, default settings, every lesson, walkthrough
and challenge, at **1440x900, 1366x768 and 1920x1080**:

1. **Bottom chrome ≤ 120 px** at 1440x900 and 1366x768 (≤ 130 px at 1920x1080) while no decision is
   pending. "Bottom chrome" = everything docked along the bottom edge (bars, collapsed terminal strip).
   Floating overlays over the scene (compact caption, expanded terminal) don't count but must follow
   their own size limits below.
2. **Top bar ≤ 44 px.**
3. **The racks being worked on are fully visible and not covered** by any panel, caption or terminal in
   the default camera at the start of every scenario. Camera presets frame into the part of the screen
   the HUD leaves free (use the visible rectangle, not the whole canvas).
4. **Browser zoom works:** at a fixed text size, no HUD font size, padding, gap, bar height or panel
   width may depend on the viewport (`vw`, `vh`, `vmin`, `vmax`, `%` of the viewport). Use `rem`.
   (`max-width`/`max-height` caps in `vw`/`vh` for popovers are fine.) Test: the HUD's sizes in CSS px
   at 1440x900 and at 2160x1350 (= 1440x900 zoomed out to 67 %) must be the same, and `Cmd/Ctrl −`
   must visibly shrink the HUD. Add a unit test that fails if a `font-size`, `padding`, `gap`,
   `height` or `width` rule in the HUD/catalog CSS uses a viewport unit.
5. Nothing in the simulation changes: `npm test` passes and every lesson plays exactly as before.

## Settings (new, persisted)

A small **View settings** popover (gear icon in the bottom bar; also listed in the `?` help) with:

- **Captions:** Off (default) · Compact · Full — `C` cycles Off → Compact → Full → Off. (Owner
  decision 2026-12-08: captions start **off**; the player turns them on.)
- **Terminal / log:** Collapsed (default) · Open — `L` toggles (today's key).
- **Text size:** Small · Medium (default) · Large · Extra large. Sets the root font size (about
  13 / 15 / 18 / 22 px) that every HUD and catalog size is expressed in (`rem`). This replaces the old
  automatic growth with screen width: on a projector the presenter picks Large or Extra large. Pick a
  free key for "cycle text size" (check `resolveKeyAction`), list it in the help.
- **Room:** Daylight hall (default) · Simple · Night (see "The room"). Pick a free key, list it.

Persist all four, plus Follow and the panel open/closed states, in `localStorage` under one versioned
key (e.g. `rackline.view.v1`), read safely (bad or missing data → defaults; storage blocked → still
works). Settings survive restarts, scenario switches, lesson switches and page reloads. `main.ts` must
stop forcing `captionsOn = true` on each start — keep the player's choice. `PlaybackState.captionsOn`
stays a boolean (Off = false); Compact vs Full is UI state.

## Captions

- **Compact** (what `C` turns on first): a floating card over the **bottom-left of the 3D view** (not full width),
  max width about 44 rem, translucent dark glass so the room shows through. Title (bold) + body clamped
  to **2 lines** with a "More" control that shows the full text until the next caption. The glossary
  term becomes a small chip in the card that opens its definition in a popover (no side box). At
  Medium text size the card is ≤ 80 px tall. It sits above the bottom bar and never covers the racks
  in the default framing (if it would, the camera frames higher).
- **Full:** today's content as a floating card (max width about 60 rem, body up to ~5 lines, then it
  scrolls). Still an overlay; it doesn't push the scene.
- **Off:** no card. Show nothing else.
- New captions cross-fade; the card's height changes smoothly. Walkthrough and challenge both start
  with captions **Off** (until the player turns them on; the choice is remembered). The captions
  button in the bottom bar stays visible and labelled so people can find it, and the lesson page's
  walkthrough line says how to turn captions on (e.g. "Step through it — press C for captions").

## Terminal / operation log

- **Collapsed (default) on every start:** a one-line strip showing the newest line (command lines with
  their `admin@cp-0:~$` prompt), the line count and an expand chevron. Height ≤ 32 px at Medium. It may
  share the bottom bar's row or sit just above it (it counts toward the 120 px budget).
- **Open:** a floating panel over the lower part of the scene (doesn't push the layout), default about
  12 lines tall, resizable by dragging its top edge (remember the height), with today's "copy" and
  search features if any. `L` toggles.
- **Auto-open only for a pending command decision** (challenge mode command picker); when the decision
  is answered, collapse again if it was auto-opened. Walkthrough never auto-opens it.
- Same behavior for the non-terminal task/operation logs (Ops Manager log, etc.).

## Bottom bar: one row

- One row ≤ 48 px at Medium: Play/Pause, Step, speed (1x 10x 60x 300x as a compact segmented
  control), Restart, a thin **timeline** (progress with phase ticks; the current phase name inline;
  the full phase list in a tooltip/popover on hover or click), the scenario picker, then a compact
  **view cluster**: camera presets as icon buttons with tooltips, Follow, Network, Captions mode, the
  gear (View settings) and Fullscreen.
- Every keyboard shortcut keeps working; tooltips and the `?` help show them.
- At 1366x768 nothing wraps to a second row (shorten labels to icons before wrapping).

## Side panels

- Below 1600 CSS px of width, the left and right panels **start collapsed** to slim tabs (title + a
  status dot that turns amber/red with the panel's worst status); the existing keys/buttons open them.
  At 1600 px and wider they start open in their compact form. Remember the player's choice.
- Open panels float over the scene edges; camera framing accounts for them (goal 3).

## The room: a modern data hall on a bright day

The feeling: walking into a clean, bright, modern hyperscale data hall in daylight — big, calm,
impressive — with the lesson's racks as the obvious focus. Everything is **original**: no vendor
names, logos or look-alikes, nothing copied from photos or from any game (in particular not from the
Steam game "Data Center"). All geometry and textures are generated in code (canvas textures,
procedural patterns); no image files, no new dependencies, still one offline HTML file.

1. **Floor:** light grey raised-floor tiles on a ~600 mm grid with thin seams; perforated tiles in the
   cold aisle in front of the lesson racks; a soft sheen (low-roughness clear coat look), not a mirror.
2. **Walls and ceiling:** light walls with panel seams; a high ceiling with long linear LED fixtures
   (emissive strips), ceiling-hung cable trays.
3. **Daylight:** one long wall of tall windows (or a glass-walled gallery) showing a clear blue sky
   with soft clouds and a distant horizon line (procedural canvas texture), with warm sunlight falling
   through as soft light patches on the floor (cheap translucent quads, not volumetrics).
4. **Scale:** decorative rack rows beyond the lesson racks (instanced, low detail, no text, slow dim
   white/blue LEDs only), with hot-aisle containment (glass doors and roof panels at row ends),
   overhead cable trays (a yellow fiber raceway and grey ladder rack) along the rows and cooling units
   along a wall, fading into a light atmospheric haze (fog colored like the room, not black).
5. **Lighting:** a hemisphere light (sky/ground), a warm directional "sun" with soft shadows (shadow
   map ≤ 2048, shadows only where they matter: lesson racks and the floor near them), and a soft
   environment map from three's own `RoomEnvironment` through `PMREMGenerator` (ships with three — not
   a new dependency) so rack frames, doors and server faces catch highlights. Tone mapping (ACES Filmic
   or AgX) with a tuned exposure. The lesson racks stay black like real racks, but their edges, sides,
   tops and floor shadows now read clearly against the bright room.
6. **Readability beats beauty:** every in-scene label, name plate, LED, status color
   (`STATUS_COLORS`, `WORKLOAD_PALETTE`), pod/instance cube, flight arc, cable overlay, the PENDING
   area, and the network / storage / VM / certificate / self-healing overlays keep at least today's
   contrast. Check each against the new background and give floating labels a dark backing plate where
   needed. Decoration is low-saturation, never sits between a camera preset and the lesson racks, and
   never shows red, amber or green lights (so it can't be mistaken for state).
7. **Room styles:** "Daylight hall" (default, everything above); "Simple" (the same light room and
   lighting, but no decorative rows, windows' sun patches, environment map or shadows — for slow
   laptops); "Night" (today's dark room, as it is now). Switching is instant (no reload) through the
   contract's `SceneController.setRoomStyle` / `UICallbacks.onSetRoomStyle` / `PlaybackState.roomStyle`
   (already on main, optional members — implement them). **Automatic fallback:** if Daylight stays
   below ~30 fps for 5 seconds, switch to Simple once and show a small notice ("Switched to the simple
   room for speed — change it in View settings").
8. **Performance budget:** Daylight hall ≥ 50 fps at 1440x900 on an integrated-GPU laptop in the room
   view of the busiest lesson (lesson 2: 9 hosts, ~43 VMs); decoration through `InstancedMesh` or
   merged geometry (≤ 150 extra draw calls); generated textures cost ≤ 300 ms at startup;
   `dist/index.html` grows by ≤ 150 KB; no post-processing passes.
9. **Camera:** presets still frame the lesson racks (goal 3); the room view sits a little higher and
   farther back so the hall's size shows while the lesson racks stay large; orbit limits keep the
   camera inside the hall and above the floor.

## Out of scope

The catalog/lesson pages keep their look but move to `rem` sizes too (goal 4) and use the text size
setting. No changes to captions' wording, lesson content, scoring or the contract beyond the
`RoomStyle` members.

## How to verify

- Before/after screenshots (save under `docs/screenshots/polish/`) at 1440x900, 1366x768 and
  1920x1080, each with the measured bottom-chrome height written in `PROGRESS-polish.md`:
  lesson 1 at start; lesson 3 after three steps (terminal) and in challenge mode with a command
  decision pending; lesson 2 room view; lesson 7 network view; lesson 8 storage view; lesson 9 room
  view during a cell failure; each room style (Daylight, Simple, Night); captions Compact, Full, Off;
  text sizes Small and Extra large; 2160x1350 (the 67 % zoom case) compared with 1440x900.
- Every lesson: start walkthrough and challenge, step through to the end at 300x once, no console
  errors; frame rate logged in the room view for Daylight and Simple.
- Unit tests: defaults on first start (captions Off, collapsed terminal, Medium text, Daylight),
  persistence round-trip and bad-data fallback, `C` cycling, `L` toggling and auto-open/auto-collapse
  for command decisions, text-size and room keys, the no-viewport-units CSS guard, and the scene's
  `setRoomStyle` switching without leaking GPU resources (dispose what it replaces).
