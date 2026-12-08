# Swarm task: a calm lesson catalog, lesson pages and artwork for every lesson

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/catalog`, on branch `agy/catalog`.
  Everything this swarm produces must end up committed on `agy/catalog` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`) or any
  other worktree (another swarm is building lesson 7 in `.worktrees/net` right now). Do not push, do
  not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/catalog` and merge their
  commits back into `agy/catalog` in the folder above before finishing.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay one
  fully offline HTML file.

## The task

Replace the noisy title screen with a calm **lesson catalog → lesson page** flow inspired by the
layout patterns of learning sites like Google Cloud Skills Boost and Coursera, and give every lesson
its own **artwork** generated in code from its platform and activity. Everything is specified in
`docs/catalog-design.md` — read it first and follow it.

## Read first (all in that folder)

`docs/catalog-design.md`, `SPEC.md`, `AGENTS.md`, `README.md`, `src/core/contracts.ts` (it already has
`LessonDefinition.catalog` / `LessonCatalogInfo` / `LessonActivity` — **do not edit contracts.ts**; put
any change you need under "Contract change requests" in `PROGRESS-catalog.md`), `src/ui/index.ts`
(the current title screen is `renderTitleScreen` and its state), `src/ui/styles.css`,
`src/ui/icons.ts`, `src/ui/ui.test.ts`, `src/lessons/*/index.ts` and `docs/lessons/*.md`.

## Keep the merge small

Another branch is changing the in-run UI in `src/ui/index.ts` at the same time. So:
- Put the new catalog and lesson page in new files (e.g. `src/ui/catalog/`) and the artwork in new
  files (e.g. `src/ui/art/`). In `src/ui/index.ts`, only replace the title-screen code with calls into
  the new module; don't reformat or reorganize anything else in that file.
- Add new CSS in a new clearly marked section (or a new imported file); remove only the title-screen
  rules you replace.
- Don't touch `src/scene/`, `src/core/`, `src/platforms/` or `src/main.ts` beyond what the design
  needs (it shouldn't need any).

## Suggested split (coordinator decides the final shape)

1. **catalog-ui** — owns `src/ui/catalog/`, the title-screen part of `src/ui/index.ts`, the new CSS and
   UI tests: catalog page (header, intro strip, search, filters, card grid), lesson page (artwork
   header, what you'll learn, skills, scenario list, the two play buttons), keyboard and focus
   behavior, the "?" shortcuts popover, graceful fallback for lessons without `catalog` data. Update
   `src/ui/ui.test.ts` so the title tests cover the new flow (catalog → lesson page → start with the
   chosen mode and scenario).
2. **artist** — owns `src/ui/art/` and a review gallery page: the shared isometric building blocks and
   one illustration per lesson (platform motif × activity motif, including `networking` and the
   `operations` fallback), original and logo-free, readable at card and header sizes, tests that every
   activity and every lesson id renders.
3. **content** — owns the `catalog` field in each `src/lessons/*/index.ts`: platform, activity, level,
   measured minutes, objectives and skills taken from each lesson's design doc (no new claims).
4. **reviewer** (reports only) — checks the result against `docs/catalog-design.md`: calm and readable
   at 1920x1080 and 1600x900, no vendor logos or look-alikes, no copied branding from the inspiration
   sites, objectives traceable to the design docs, keyboard and focus work, lessons' in-run screens
   unchanged.
5. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900,
   goes catalog → each lesson page → starts walkthrough and challenge runs → `Esc` back, uses search
   and filters, checks console errors and that every lesson still starts the right scenario and mode.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the catalog
  folder; `dist/index.html` is still one offline file.
- The reviewer and play-tester have no open findings.
- Everything is committed on `agy/catalog`, and `PROGRESS-catalog.md` lists what was built, how to see
  it, screenshots of the catalog, a lesson page and the artwork gallery (save under
  `docs/screenshots/catalog/`), open questions and any contract change requests.
- Then post `[done]` and stop.
