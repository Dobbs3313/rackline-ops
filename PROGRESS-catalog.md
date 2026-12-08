# Lesson Catalog, Lesson Pages & Artwork Progress (`agy/catalog`)

## What was built

Replaced the crowded all-in-one title screen with a calm **Lesson Catalog → Lesson Page** flow and code-generated isometric SVG artwork per lesson, strictly following `docs/catalog-design.md` and `src/core/contracts.ts` (zero new runtime dependencies, zero network calls, zero vendor logos, and `UIController` / `UICallbacks` / in-run HUD unchanged).

### 1. Calm Lesson Catalog & Lesson Pages (`src/ui/catalog/`)
- **`src/ui/catalog/model.ts`**: Pure platform-neutral catalog model — `resolveLessonCatalog` (graceful fallback when `lesson.catalog` is omitted, e.g., Lesson 7 `network-maintenance`: formatted `platformId`, `"operations"` artwork, no level chip, no minutes in meta row, objectives/skills hidden), `formatLessonMeta`, `filterLessons` (case-insensitive search across title, summary, skills, and platform + Platform/Activity/Level chip filters), `getPlatformChipOptions`, `findStarterLesson`, and `SHORTCUT_GROUPS`.
- **`src/ui/catalog/index.ts`**: `createCatalogController` rendering:
  - **Catalog home**: slim header (`Rackline Ops`, tagline, preserved `Source on GitHub · MIT` link, `?` keyboard-shortcuts popover dismissing on `Esc`/toggle/outside click, Fullscreen button; dropped the "Working Title" eyebrow and always-visible shortcut row), intro strip with `"New here? Start with Lesson 1"` pointer card, search box + Platform/Activity/Level filter chips + `"Clear filters"` & calm empty state, and a 3-column 16:9 card grid (`1920×1080` and `1600×900`, stacking cleanly at narrower widths) with dimmed `disabled`/`aria-disabled` `"Coming soon"` cards.
  - **Lesson page**: `"← All lessons"` (`Esc`), side-by-side 16:9 artwork header, full summary, `"What you'll learn"` checklist, `"Skills"` chips, launch actions (`"Watch the walkthrough"` + `"Take the challenge"`) positioned above the fold alongside a live selected-scenario indicator, and a numbered course-module `"Scenarios"` list (`1–9` or click).
  - **Navigation & keyboard**: `Tab` focus rings, `Enter` opens focused card / starts walkthrough without hijacking focused buttons or links, `1–9` scenario selection, `F` fullscreen, `Esc` back (`Esc` from an active run returns to the originating lesson page with the selected scenario preserved; `Esc` from a lesson page returns to the catalog and restores focus), `?` help popover, and typing-target guards when focused in the search input.
- **`src/ui/catalog/catalog.css`**: Dark theme, single calm blue accent (`#5b8def`), restrained borders, body copy `≥ 16px` at 1080p, hover/focus lift, clear `:focus-visible` outlines, level-bar indicators (never color alone), and reduced-motion support.
- **Minimal title-screen wiring (`src/ui/index.ts`, `src/ui/styles.css`)**: Replaced only the title-screen rendering/state/CSS with calls into `createCatalogController` so in-run HUD, Challenge Debrief, `UIController`, and `UICallbacks` remain untouched for a clean merge.
- **Tests (`src/ui/catalog/model.test.ts`, `src/ui/ui.test.ts`)**: 5 pure model tests + 18 UI controller tests (all 15 in-run HUD/debrief tests preserved alongside full catalog → lesson page → launch → `Esc`-return coverage).

### 2. Code-Generated Isometric SVG Lesson Artwork & Review Gallery (`src/ui/art/`, `art-gallery.html`)
- **`src/ui/art/palette.ts`**: Original dark-mode platform color families (OpenShift warm copper-slate, Cloud Foundry sea-teal, Kubernetes slate-violet, Generic neutral steel — zero vendor logos or brand colors) and semantic colors aligned with `STATUS_COLORS` from `src/core/contracts.ts`.
- **`src/ui/art/primitives.ts`**: Shared `0 0 480 270` (16:9) true-isometric building blocks (`isoRack`, `isoServer`, `isoVmTile`, `isoHostWithVms`, `isoSwitch`, `isoCable`, `isoCylinder`, `isoPadlock`, `isoKey`, `isoTerminal`, etc.) with consistent top-left lighting and uniform line weight.
- **`src/ui/art/scenes.ts`**: All 6 `LessonActivity` motifs (`upgrade`, `disaster-recovery`, `certificates`, `virtualization`, `networking`, `operations` fallback) composed across all 4 platform motifs (24 distinct combinations).
- **`src/ui/art/index.ts`**: Exports `renderLessonArtwork`, `getLessonArtworkAlt`, and `renderActivityArtwork` with `aria-hidden="true" focusable="false"` and collision-free scoped `<defs>` IDs; paired with `role="img"` and `aria-label` on card and header wrappers.
- **Source budget**: **47,197 B (46.1 KB)** unminified runtime (`index.ts`, `palette.ts`, `primitives.ts`, `scenes.ts`), **53,053 B (51.8 KB)** including `gallery.ts` (under the 60 KB budget).
- **Review gallery (`art-gallery.html`, `src/ui/art/gallery.ts`)**: Displays all 6 current lessons, Lesson 7 (`networking`), and missing-`catalog` / unknown-platform fallbacks at both card (~420×236) and true 16:9 lesson-header sizes, plus the full 4×6 platform × activity matrix and live `<defs>` ID uniqueness audit (supports `?view=cards|headers|matrix`).
- **Tests (`src/ui/art/art.test.ts`)**: 7 tests covering every activity, platform family, current lesson ID, missing-`catalog` fallback, accessibility attributes, `<defs>` ID collision resistance, offline safety, module isolation, and `< 60 KB` unminified source budget.

### 3. Doc-Sourced Lesson Catalog Metadata (`src/lessons/*/index.ts`, `src/lessons/lessons.test.ts`)
Added `LessonDefinition.catalog` to all 6 available lessons while keeping `catalog` optional in `src/core/contracts.ts`. Every objective and skill is taken strictly from `SPEC.md` (Lesson 1) or `docs/lessons/*.md` (Lessons 2–6) with zero new technical claims.

Walkthrough durations (`minutes`) were measured by executing each lesson's happy-path walkthrough via `createSimulation(lessonId, scenarioId, "walkthrough", 20261207)` at `DEFAULT_SPEED = 60` (`simSeconds` per real second from `src/main.ts`), computing per-caption paced duration `max(deltaSimSec / 60, max(3, captionWords / (200 / 60)))` (200 wpm reading pace, 3 s floor) plus 15 s per walkthrough decision, and rounding to an integer:

| Lesson ID | Platform | Activity | Level | Minutes | Raw 60× / Paced | Objectives | Skills | Doc source |
|---|---|---|---|---:|---|---:|---|---|
| `openshift-upgrade` | OpenShift | `upgrade` | Introductory | 8 | 2.50 min / 8.17 min | 5 | ClusterOperators, MachineConfigPools, Drains, PodDisruptionBudgets, Canary pools, Bare-metal POST | `SPEC.md` L64–140 |
| `cloudfoundry-bosh-upgrade` | Cloud Foundry | `upgrade` | Intermediate | 12 | 4.36 min / 12.25 min | 5 | Ops Manager, BOSH, Canaries, Diego evacuation, Stemcells, max_in_flight | `docs/lessons/cloudfoundry-upgrade.md` |
| `kubernetes-kubeadm-upgrade` | Kubernetes | `upgrade` | Intermediate | 15 | 0.85 min / 15.04 min | 4 | kubeadm, Static Pods, Version skew, Drains, PodDisruptionBudgets, etcd | `docs/lessons/kubernetes-upgrade.md` |
| `openshift-dr` | OpenShift | `disaster-recovery` | Advanced | 2 | 0.09–0.67 min / 1.92–2.07 min | 5 | etcd, Quorum, cluster-backup.sh, quorum-restore.sh, cluster-restore.sh, BareMetalHost | `docs/lessons/openshift-dr.md` |
| `cloudfoundry-cert-rotation` | Cloud Foundry | `certificates` | Advanced | 3 | 1.19 min / 3.18 min (std CA) | 6 | Root CA rotation, Leaf certificates, om CLI, Maestro, SafetyViolations, Gorouter TLS | `docs/lessons/cert-rotation.md` |
| `openshift-virt` | OpenShift | `virtualization` | Intermediate | 4 | 1.53 min / 3.87 min | 6 | Live migration, virt-launcher, Eviction strategies, RWX vs RWO storage, MigrationPolicy, virtctl | `docs/lessons/openshift-virt.md` |

Unit tests in `src/lessons/lessons.test.ts` validate all 6 lessons' `catalog` fields and verify that omitting `catalog` on `LessonDefinition` remains valid.

## How to see it

1. **Offline single-file build**:
   ```bash
   npm run build && npm run check:offline
   ```
   Open `dist/index.html` directly in a browser via `file://` (double-click or `open dist/index.html`).
2. **Dev server (catalog + artwork gallery)**:
   ```bash
   npm run dev
   ```
   - Main app (Catalog → Lesson Page → 3D run): `http://localhost:5173/`
   - Artwork review gallery: `http://localhost:5173/art-gallery.html` (optional `?view=cards`, `?view=headers`, or `?view=matrix`)

## Screenshots

- **Catalog home (1920×1080):** [`docs/screenshots/catalog/catalog-1920.png`](docs/screenshots/catalog/catalog-1920.png)
- **Catalog home (1600×900):** [`docs/screenshots/catalog/catalog-1600.png`](docs/screenshots/catalog/catalog-1600.png)
- **Lesson detail page (1920×1080):** [`docs/screenshots/catalog/lesson-page-1920.png`](docs/screenshots/catalog/lesson-page-1920.png)
- **Artwork review gallery (1920×1080):** [`docs/screenshots/catalog/art-gallery-1920.png`](docs/screenshots/catalog/art-gallery-1920.png)

![Catalog home at 1920x1080](docs/screenshots/catalog/catalog-1920.png)

![Catalog home at 1600x900](docs/screenshots/catalog/catalog-1600.png)

![Lesson page at 1920x1080](docs/screenshots/catalog/lesson-page-1920.png)

![Artwork review gallery at 1920x1080](docs/screenshots/catalog/art-gallery-1920.png)

## Verification

- `npm run typecheck`: passed (0 errors)
- `npm test`: passed (18 test files, 205 tests)
- `npm run build`: passed (`dist/index.html` single-file bundle, ~1,558 kB)
- `npm run check:offline`: passed (`dist/index.html` self-contained, 1521 KiB, zero remote references)
- **Design & code review**: audited against `docs/catalog-design.md`, `AGENTS.md`, `SPEC.md`, `docs/lessons/*.md`, and `src/core/contracts.ts` — 0 open findings.
- **Browser play-test (`dist/index.html` via `file://` at 1920×1080 & 1600×900, plus `art-gallery.html`)**: 77/77 checks passed across catalog grid, search/filter chips, keyboard focus/navigation, all 6 lesson pages, all 6 lesson 3D launches (walkthrough & challenge), and `Esc` return-to-lesson behavior — 0 console errors, 0 uncaught page errors.

## Open questions

1. **Lesson 7 (`network-maintenance`) catalog metadata**: When the `net` branch merges into `main`, Lesson 7 will initially render cleanly via the missing-`catalog` fallback (`operations` artwork, no level/minutes, objectives/skills hidden). Once merged, add its `catalog` block (`activity: "networking"`, measured `minutes`, objectives/skills from `docs/lessons/network-maintenance.md`) so it picks up the already-built `networking` artwork motif and Activity filter chip.
2. **Walkthrough `minutes` calibration**: Current `minutes` reflect one happy-path walkthrough at default `60×` speed plus 200 wpm caption-reading pace (2–15 min per scenario). If future cards should show total time across all scenarios in a lesson instead of one walkthrough scenario, adjust `minutes` and the `LessonCatalogInfo.minutes` doc comment together on `main`.

## Contract change requests

None. `src/core/contracts.ts` was left untouched (`LessonDefinition.catalog`, `LessonCatalogInfo`, and `LessonActivity` already matched every requirement).
