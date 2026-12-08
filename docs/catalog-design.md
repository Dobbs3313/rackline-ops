# Lesson catalog and lesson artwork — design

Asked for 2026-12-08: the title screen ("choose a lesson", modes, scenarios, shortcuts all on one
page) is too noisy. Take inspiration from learning sites such as the Google Cloud Skills Boost lab
catalog and Coursera — a calm catalog of cards with artwork, then a page per lesson — and give every
lesson its own artwork based on its platform and what the admin does to it.

"Inspiration" means their layout patterns only: card grid, filters, a detail page with "what you'll
learn". Our look stays original — no copying their branding, logos, fonts, colors, wording or assets,
and no vendor logos for the platforms we teach (OpenShift, Kubernetes, Cloud Foundry, Tanzu, …).

## Flow

1. **Catalog (home)** → pick a lesson card.
2. **Lesson page** → read what it covers, pick a scenario, then choose how to play:
   **Watch the walkthrough** (presenter) or **Take the challenge** (scored).
3. The run starts exactly as today (`cb.onStartLesson(lessonId, mode, scenarioId)`). `Esc` in a run
   still returns to the title screen — now to the lesson page it came from.

## Catalog page

- **Slim header:** game name ("Rackline Ops"), one-line tagline, and on the right the existing
  "Source on GitHub · MIT" link, a "?" keyboard-help button and Fullscreen. Drop the "Working Title"
  eyebrow and the always-visible shortcut row (move shortcuts into the "?" popover).
- **Intro strip:** one sentence on what this is ("Practice real platform operations on a simulated
  bare-metal data center") and a "New here? Start with Lesson 1" pointer card.
- **Filters:** a search box (matches title, summary, skills) and chip filters for Platform
  (OpenShift, Cloud Foundry, Kubernetes), Activity (Upgrade, Disaster recovery, Certificates,
  Virtualization, Networking) and Level. Filters only narrow the grid; "Clear filters" resets.
- **Card grid** (3 per row at 1920×1080, 3 at 1600×900, fewer when narrow). Each card:
  - artwork banner (16:9) on top;
  - a platform chip and a level chip;
  - title (max 2 lines) and summary (max 2 lines, ellipsis, full text on the lesson page);
  - a meta row: `~25 min · 8 scenarios · Walkthrough + Challenge`;
  - "Coming soon" lessons are dimmed with a badge and can't be opened.
- Calm by default: generous spacing, one accent color, few borders, no dense text blocks. Cards
  lift slightly on hover/focus.

## Lesson page

- Back link "← All lessons" (and `Esc`).
- Large artwork header with the title, platform/level chips and meta row over or beside it.
- Summary paragraph; **What you'll learn** (the lesson's `catalog.objectives` as a checklist);
  **Skills** chips.
- **Scenarios** as a numbered list like course modules: number (= its hotkey), title, one-line summary.
  One is selected (default the first); click or press its number to select.
- Two large buttons: **Watch the walkthrough** ("Step through it with captions — good for presenting")
  and **Take the challenge** ("You make the calls and get scored"). `Enter` starts the walkthrough of
  the selected scenario.

## Data

`LessonDefinition.catalog` (`src/core/contracts.ts`, already on main): platform, activity, level,
minutes, objectives, skills. Fill it for every lesson; the UI must still render sensibly for a lesson
without it (lesson 7, "network-maintenance", is being built on another branch and will arrive
without it — fall back to platformId, activity "operations", no level/minutes, objectives hidden).

Suggested levels: OpenShift upgrade — Introductory; Cloud Foundry upgrade — Intermediate; kubeadm
upgrade — Intermediate; OpenShift DR — Advanced; certificate rotation — Advanced; VMs and live
migration — Intermediate. `minutes`: measure each lesson's happy-path walkthrough at the default speed
and round. `objectives` and `skills` come from each lesson's design doc ("What the learner walks
away knowing" in `docs/lessons/*.md`; lesson 1 from `SPEC.md`) — no new claims.

## Artwork

One original illustration per lesson, **generated in code** (inline SVG built by functions; no image
files, no network, nothing traced from anywhere). Each picture combines:

- a **platform motif** — our own color family and scene per platform (not a logo, not the vendor's
  brand color, no helm wheels or other marks that resemble product logos):
  OpenShift bare-metal racks; Cloud Foundry = hosts carrying VMs; kubeadm = plain servers with a
  terminal window; and
- an **activity motif** — what is being done:
  - upgrade: servers stepping from an old to a new version, a rising path across racks;
  - disaster recovery: a backup cylinder/snapshot, a rewind arc, a control-plane server being replaced;
  - certificates: keys, padlocks and a chain of trust links between components;
  - virtualization: VM tiles gliding between servers along a beam;
  - networking: top-of-rack switches, cables and blinking ports, one link failing over (needed for
    lesson 7 even though its lesson data isn't on this branch yet);
  - operations (fallback for lessons without catalog data): a generic rack scene.
- Shared building blocks (isometric rack, server, switch, cable, VM tile) in one module so the set
  looks like a family; one consistent light direction and line weight.
- Readable at card size (~420×236) and lesson-header size; `aria-hidden` with a text alternative on the
  card; total artwork code small (aim < 60 KB unminified).
- A gallery page (like `scene-demo.html` / `ui-demo.html`) that shows every artwork at card and header
  size, for review.

## Must keep

- `UIController` / `UICallbacks` unchanged; the in-run HUD unchanged.
- Keyboard: Tab through cards and buttons with visible focus rings; `Enter` opens a card; `1–9` select
  a scenario on the lesson page; `F` fullscreen; `Esc` back; `?` help.
- Readable from the back of a room (body ≥ 16 px at 1080p, titles larger), dark theme, high contrast,
  never color alone.
- Single offline `dist/index.html`; `check:offline` passes.
