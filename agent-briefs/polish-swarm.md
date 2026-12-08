# Swarm task: a clearer first view and a bright, modern data hall

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/polish`, on branch `agy/polish`.
  Everything this swarm produces must end up committed on `agy/polish` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`) or any other
  worktree. Do not push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/polish` and merge their commits
  back into `agy/polish` in the folder above before finishing.
- `node_modules` is installed in that folder. No new runtime dependencies (three's own
  `examples/jsm` modules such as `RoomEnvironment` are fine: three is already a dependency); the game
  must stay one fully offline HTML file.

## The task

Make the game's first view calm and the racks easy to see: shrink the bottom bars, make captions and
the terminal compact by default, make browser zoom work, add a text-size setting, and replace the
dark room with a bright, modern data hall on a sunny day. Everything is specified, with measured
budgets, in `docs/view-polish-design.md` — read it first and follow it.

## Read first (all in that folder)

`docs/view-polish-design.md`, `SPEC.md`, `AGENTS.md`, `src/core/contracts.ts` (it already has
`RoomStyle`, `SceneController.setRoomStyle?`, `UICallbacks.onSetRoomStyle?` and
`PlaybackState.roomStyle?` — **do not edit contracts.ts**; put any change you need under "Contract
change requests" in `PROGRESS-polish.md`), `src/main.ts`, `src/ui/index.ts` (in-run HUD: caption card,
operation log / terminal panel, timeline + controls bar, side panels, `resolveKeyAction`),
`src/ui/styles.css`, `src/ui/ui.test.ts`, `src/scene/sceneController.ts` (renderer, background, fog,
lights, floor, camera presets and framing), `src/scene/textures.ts`, `src/scene/layout.ts`, and the
scene tests.

## Rules

- You own `src/ui/`, `src/scene/` and `src/main.ts`. Don't touch `src/core/`, `src/platforms/` or
  `src/lessons/`: every lesson must behave exactly as before (same events, same scores).
- Everything stays platform-neutral: drive the scene from snapshot fields, never from platform or
  lesson ids.
- Original art only: no vendor names, logos or look-alikes, nothing traced from photos or copied from
  any game (in particular not the Steam game "Data Center").
- Keep the existing keyboard shortcuts; add new ones only on free keys and list them in the `?` help.
- Commit in small steps on `agy/polish`.

## Suggested split (coordinator decides the final shape)

1. **hud** — owns the in-run HUD in `src/ui/index.ts`, `src/ui/styles.css` and UI tests: the `rem`
   conversion (no viewport units in sizes, with the CSS guard test), View settings popover and
   persistence, caption modes, collapsed/open terminal with auto-open for command decisions, the
   one-row bottom bar, side panels collapsing below 1600 px, the catalog's move to `rem`.
2. **room** — owns `src/scene/` and scene tests: the daylight data hall (floor, walls, ceiling,
   windows with sky, sun patches, decorative instanced rows, containment, cable trays, cooling units,
   haze), lighting + environment map + tone mapping, the three room styles through `setRoomStyle`
   with proper disposal, the low-fps fallback, contrast fixes for labels and overlays, camera framing
   into the HUD-free rectangle and the new room-view framing.
3. **wiring** (small; can be part of hud) — `src/main.ts`: keep the player's caption choice instead of
   forcing it on, pass `roomStyle` between UI and scene, give the scene the HUD-free rectangle it
   frames into, persist Follow.
4. **reviewer** (reports only) — checks every point of `docs/view-polish-design.md`, measures the
   budgets itself (bottom chrome, top bar, 2160x1350 vs 1440x900 sizes, fps, draw calls,
   `dist/index.html` size), checks contrast of every overlay on the new room, originality of the art,
   and that no file outside `src/ui/`, `src/scene/`, `src/main.ts`, docs and screenshots changed.
5. **play-tester** (reports only) — builds and opens `dist/index.html` at 1440x900, 1366x768 and
   1920x1080; plays every lesson's walkthrough to the end at 300x and one challenge run with a command
   decision (lesson 3); tries every setting, browser zoom (`Cmd/Ctrl −` and `+`), reloads to check
   persistence; reports console errors and anything hard to read or hidden.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the polish
  folder; `dist/index.html` is still one offline file.
- The reviewer and play-tester have no open findings.
- Everything is committed on `agy/polish`, and `PROGRESS-polish.md` lists what changed, how to see it,
  the measured budgets (a table per screen size), before/after screenshots under
  `docs/screenshots/polish/` (the list is in the design doc's "How to verify"), open questions and
  any contract change requests.
- Then post `[done]` and stop.
