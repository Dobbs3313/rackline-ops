# Lesson 9: When a Diego Cell Dies — Cloud Foundry Self-Healing on vSphere Progress (`agy/cfheal`)

Implements Lesson 9 (`cloudfoundry-cell-failure`, "When a Diego Cell Dies — Cloud Foundry Self-Healing") from `docs/lessons/cloudfoundry-cell-failure.md`, `docs/cloudfoundry-selfheal-facts.md`, and `docs/cloudfoundry-upgrade-facts.md` on branch `agy/cfheal`:
- Cloud Foundry self-healing simulation (`src/platforms/cloudfoundry/selfheal/`) composing Lesson 2's foundation and `BoshDeployEngine`: Diego Locket presence (15 s TTL, 5 s refresh), 30 s BBS convergence, Suspect records, UNCLAIMED auction placement (+32 MiB container proxy, single-cell fit, AZ spread → avoid same cell → least loaded), 30 s `stale-unclaimed-lrp` re-auction, no automatic rebalancing on recreated cells (optional EAR 11.0 `rebalance_lrps` errand), Gorouter retries, crash restart backoff (`bbs/restart_calculator.go`: two immediate restarts, then 30 s doubling to 16 min, capped at 200, 5 min healthy reset), BOSH Health Monitor & Resurrector (30 s heartbeats, >60 s `agent_timeout` on 60 s analyze cycle, exact HM alert titles, meltdown ≥5 and ≥20% over 600 s, deployment lock skip, dead ESXi host deletion block, vSphere HA restart), verbatim `bosh`/`cf` CLI formatters, and all 8 scenarios in Walkthrough and Challenge modes with unavoidable-gap-aware SLO scoring and two-layer timeline debrief.
- Platform-neutral Self-Healing & Host States overlay UI (`src/ui/selfHealPanel.ts`, `viewModel.ts`, `index.ts`, `styles.css`, `icons.ts`) with `cf app`-style `crashed`/`suspect`/`starting`/`pending` instance rows, live crash backoff countdowns, verbatim placement errors, single-row top bar, and non-overlapping terminal command picker (`Decision.style: "command"`).
- Platform-neutral 3D scene visuals (`src/scene/selfHeal.ts`, `animation.ts`, `layout.ts`, `textures.ts`, `sceneController.ts`) with dead cell VMs, hollow Suspect ghosts & 3D replacement arcs, two-layer timeline strips, overhead auto-repair status banner & per-AZ capacity pills, empty recreated cells, dead ESXi hosts & HA VM hop arcs, crashed instance tiles with backoff countdown badges, and per-cell capacity bars with the 35% free / 65% used tick.
- Bespoke inline SVG `"self-healing"` catalog artwork (`src/ui/art/`) and `"Self-healing"` activity filter chip (`src/ui/catalog/model.ts`).
- Zero edits to `src/core/contracts.ts`, no new runtime dependencies or external network calls, Lessons 1–8 step-by-step invariance preserved, and `dist/index.html` verified as a single self-contained offline HTML bundle.

## Done

### 1. Lesson 9 Cluster Spec & Cloud Foundry Self-Healing Simulation (`src/lessons/cloudfoundry-cell-failure/`, `src/platforms/cloudfoundry/selfheal/`, `src/lessons/index.ts`)
- **Cluster spec & catalog metadata (`src/lessons/cloudfoundry-cell-failure/{cluster,index}.ts`, `src/lessons/index.ts`, `src/lessons/lessons.test.ts`)**:
  - Reuses Lesson 2's Ops Manager `11.0.4` / EAR `11.0.5` layout (3 compute racks A/B/C = AZs `z1`/`z2`/`z3`, 9 ESXi hosts `esxi-a1..c3`, 43 BOSH VMs including 41 deployment VMs in `cf-<uuid>` and 9 Diego cells `diego_cell/0..8` one per host) wired with Lesson 7's rack network gear (`withRackNetwork`).
  - 7 apps in org `demo` / space `prod` (22 instances: `web-store` 6×1 GB, `payments` 3×2 GB, `catalog` 4×1 GB, `orders` 3×1.5 GB, `reports` 2×2 GB, `notifications` 3×512 MB, and single-instance `admin-portal` 1×1 GB pinned to `diego_cell/4`). Normal capacity sized for ~38.5% free (5.0 GiB/cell, proving the 35% three-AZ rule); tight capacity sized for ~8.2% free (3.35 GiB/cell, Scenarios 3 & 8).
  - Registered in `src/lessons/index.ts` with `catalog.activity: "self-healing"`, objectives, skills, and all 8 scenarios (hotkeys `1`–`8`).
- **Diego & BOSH HM/Resurrector engines (`src/platforms/cloudfoundry/selfheal/{diego,boshHm,commands,captions,simulation,index}.ts`)**:
  - `diego.ts`: Locket presence (15 s TTL, 5 s refresh), 30 s BBS convergence, Suspect placeholder records deleted once replacements reach `running`, single-cell auction placement (+32 MiB proxy), 30 s `stale-unclaimed-lrp` re-auction, empty recreated cells (no automatic rebalancing; optional EAR 11.0 `rebalance_lrps` errand), crash restart backoff (crashes 1–2 immediate, crash 3 → 30 s doubling to 16 min, stops at crash 200 → `undefined`, 5 min healthy reset), and `cloneSelfHealPods` preserving `suspect`/`crashCount`/`restartAtSimSeconds`.
  - `boshHm.ts`: 30 s agent heartbeats, >60 s `agent_timeout` on 60 s analyze cycle, locked deployment skip (`Skipping analyzing agents for locked deployment cf-<uuid>`), verbatim HM alert titles (`<agent-id> has timed out`, `cf-<uuid> has instances with timed out agents`, `Scan unresponsive VMs`, `We are in meltdown` — never `"Unresponsive agent"`), meltdown protection (≥5 and ≥20% over 600 s), `scan and fix` / `bosh cck` problem handling, and dead-host delete failure until removed from vCenter inventory (while healthy-host recreates remain on their original host).
  - `commands.ts` & `captions.ts`: Verbatim `bosh instances`, `bosh tasks --recent --all -d ''`, `bosh cck` options/errors, `scan and fix` task logs, HM `[ALERT]` logs, `cf app`, `cf events`, `cf restart-app-instance`; clearly `#`-commented notes where output isn't quoted in facts; `[derived]` timings phrased with `"about"`; no real hostnames, IPs, GUIDs, or UNCONFIRMED outputs.
  - **All 8 scenarios (Walkthrough + Challenge modes, traps, scoring & two-layer debrief)**:
    1. `cell-dies-heals`: `diego_cell/4` dies → Diego replaces instances in ~45 s (no `cf events`) → HM alerts at ~2 min → Resurrector recreates `diego_cell/4` **empty**; Challenge: leave empty vs optional EAR 11.0 `rebalance_lrps` vs trap restarting all apps.
    2. `resurrector-off-cck`: Resurrector off (`bosh update-resurrection off`); Diego still heals apps while VM stays `unresponsive agent`; Challenge terminal picker (`Decision.style: "command"`) with traps `--auto` (skips unresponsive agent), `2: Reboot VM` (`Agent still unresponsive after reboot`), `6: Delete VM reference` (IP conflict warning) → `4: Recreate VM and wait for processes to start` (`Succeeded`).
    3. `not-enough-room`: Tight foundation (~8.2% free); replacements sit `down` (`insufficient resources: memory`), `admin-portal` is down, `AuctioneerLRPAuctionsFailed` climbs; Challenge: scale down `reports` now vs wait ~5 min for Resurrector (`stale-unclaimed-lrp` auto-places within ~30–60 s) vs add Diego cells (Resource Config → Apply Changes) vs `--auto` trap.
    4. `esxi-host-fails`: `esxi-b2` fails (4 VMs); Resurrector fails (`Error resolving problem '<id>': <vsphere-cpi-error>` + `#` comment); fix via vCenter Remove from Inventory + stemcell `--fix` + `bosh cck` onto `esxi-b1`/`esxi-b3`. Includes Challenge & programmatic **vSphere HA On** variant restarting all 4 VMs on sibling hosts before HM's ~60–120 s timeout fires.
    5. `az-dark-meltdown`: Rack B / `z2` loses power (14 of 41 VMs = 34%); Diego moves all 8 displaced instances onto `z1`/`z3`; BOSH enters `We are in meltdown` (zero recreates); power returns at ~25 min and meltdown clears automatically; Challenge traps: `bosh cck` z2 VMs now, disabling Resurrector.
    6. `crashing-app`: Broken `payments` release crashes on start (`Exited with status 1`); crash backoff (2 immediate, then 30 s, 60 s, 2 min …) dynamically synced across captions, terminal, UI, and 3D badges; `audit.app.process.crash` in `cf events`; healthy cells/BOSH; Challenge traps: `bosh cck`, `cf restart-app-instance` → roll back `payments`.
    7. `cell-dies-during-apply`: Composes Lesson 2's `BoshDeployEngine` mid-stemcell Apply Changes; `diego_cell/7` dies while locked; Diego heals apps, HM skips locked deployment, Resurrector is `blocked` (`Unable to get deployment lock...`), deploy hits Lesson 2's 600 s ping timeout → `bosh cck` → resume Apply Changes; Challenge trap: force/`--auto`.
    8. `bad-night-challenge`: Tight capacity + Resurrector off (`diego_cell/4` dies, `admin-portal` down), followed by `payments` crash-looping; diagnose both layers with `bosh` and `cf` commands, avoid `--auto` / `bosh cck` on app crash / `cf restart-app-instance`, and fix the right layer each time.

### 2. Platform-Neutral Self-Healing Overlay UI (`src/ui/`)
- `src/ui/selfHealPanel.ts`, `viewModel.ts`, `index.ts`, `styles.css`, `icons.ts`, `ui.test.ts`, `viewModel.test.ts`:
  - Self-healing & host-states panel (gated on `snapshot.selfHealing` / `snapshot.hostStates`; hidden on Lessons 1–8): repair system card (`name`, state light & badge, single `Disabled` badge when off, `unhealthy / total` meltdown ratio bar, verbatim `detail`), collapsible active alerts, compute node health & per-zone/fleet free capacity (highlighting healthy empty recreated cells as `0 · empty` and stacking crash/suspect counts vertically so `INST` never clips at 1600×900), and physical hypervisor host states (`power`, `healthLed`, `activity`).
  - `cf app`-style Workloads panel (right panel header driven from `snapshot.vocabulary.workloadInstance`) showing `running/total`, `crashed`/`suspect`/`starting`/`evacuating`/`pending` states, crash counts, live backoff countdowns (`restartAtSimSeconds - simSeconds`), and verbatim placement error `reason`.
  - Compact single-row `.hud-top-bar` (`41px`) under `.hud-has-selfheal` and in-flow `.decision-dialog` / `.decision-dialog-command` inside `.hud-center` so terminal output remains completely visible above/below command pickers at 1920×1080 and 1600×900.

### 3. Platform-Neutral 3D Scene Visuals (`src/scene/`)
- `src/scene/selfHeal.ts`, `animation.ts`, `layout.ts`, `textures.ts`, `sceneController.ts`, `selfHeal.test.ts`:
  - Dead cell VM plates with fault/no-heartbeat state, per-cell capacity bars with 35% free / 65% used tick, and dashed emerald `RECREATED · EMPTY` indicator (with non-rebalancing hover note).
  - Hollow dimmed Suspect ghost tiles on dead cells with 3D replacement flight arcs to surviving cells (or Pending), plus crimson crashed-instance tiles (`CRASH ×N` / `↻ M:SS` backoff countdown badges) and `pod-crashed` shake/focus handling.
  - Two-layer timeline strip above dead/recovering cells (pre-expiry `L1 · Detecting <node> loss` → replacing → healed; `L2 · <repairer>` with `(locked)` only when detail indicates a lock), overhead auto-repair status light banner & per-AZ capacity pills framed cleanly below `.hud-top-bar` in both `Whole room` and `Follow: On` at 1920×1080 and 1600×900.
  - Dead hypervisor host visuals (dark faulted/off chassis, `hostStates` LED & activity strip) and cyan HA VM hop arcs when vSphere HA restarts VMs on sibling hosts.
  - Zero visual changes for Lessons 1–8 when self-healing fields are absent.

### 4. Catalog Artwork & Filter Chip (`src/ui/art/`, `src/ui/catalog/`)
- `src/ui/art/{scenes,index,gallery,art.test}.ts` and `src/ui/catalog/{model,model.test}.ts`:
  - Bespoke inline SVG `"self-healing"` activity artwork across all 4 platform motifs (failed center cell with hollow ghost tiles, recovery arcs to healthy neighbors, descending clean replacement VM, and resurrection/heartbeat emblem), replacing the temporary `case "self-healing"` TODO fallback while keeping total `src/ui/art/` under 60 KB and 56/56 exact SHA-256 invariance for Lessons 1–8 artwork.
  - Added `{ id: "self-healing", label: "Self-healing" }` to `ACTIVITY_CHIPS` in `src/ui/catalog/model.ts`.

## How to See It

- **Dev server**:
  ```bash
  npm run dev
  ```
- **Typecheck, full test suite, offline single-file build & check**:
  ```bash
  npm run typecheck && npm test && npm run build && npm run check:offline
  ```
  Then open `dist/index.html` directly via `file://` (single self-contained offline HTML file, zero external network requests).
- **In the app**:
  - Filter the catalog with the **"Self-healing"** chip or click **"When a Diego Cell Dies — Cloud Foundry Self-Healing"**.
  - Pick any scenario **`1`–`8`** and run **Watch the walkthrough** (`Space`, `→`, `1×`/`10×`/`60×`/`300×`, `R`, `C`, `F`) or **Take the challenge** (interactive `bosh`/`cf` command pickers, traps, SLO scoring, and two-layer debrief).

## Verification

- **Typecheck, Tests & Offline Build**:
  - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors).
  - `npm test` (`vitest run`): **PASS** — **26/26 test files, 311/311 tests** (11 Lesson 9 self-healing tests, 4 registry/isolation tests, 59 UI tests, 87 scene tests, 14 art/catalog tests, and full Lessons 1–8 invariance suites).
  - `npm run build` & `npm run check:offline`: **PASS** — single self-contained `dist/index.html` (`~2,097 KiB`, 0 external requests).
- **Facts Audit (`facts-verifier`, #12 → #15, delta audit #22 → #24)**:
  - Initial audit caught 8 precision items (7 `@sim` in `0d687fc`: verbatim grouped HM timeout alert, verbatim meltdown severity-1 summary, `<vsphere-cpi-error>` placeholder in dead-host task/detail, `#`-prefixed `Selected:` lines and `"-"` in-progress task results, `crashCount >= 200` cap, keeping healthy-host recreates on their host, `"about"` before `60–120 s` and `(with TLS backends)` qualification; 1 `@scene` in `5d90bb6`: conditional `(locked)` label on two-layer strip). Re-verified **0 open findings** in #15; delta audit of playtest fixes (`9d493eb`, `b80adeb`, `c1ed1b9`) **PASSED with 0 findings** in #24.
- **Live Browser Play-Testing (`play-tester`, #17 → #21)**:
  - **0 open findings** against `file://.../dist/index.html` in headless Chrome + WebGL at **1920×1080** and **1600×900** (0 console errors, 0 uncaught page errors, 0 external network requests) after fixing all 9 pass-1 findings (`b80adeb` `@ui`, `c1ed1b9` `@scene`, `9d493eb` `@sim`).
  - Verified `"Self-healing"` catalog filter & artwork, all 8 Walkthrough scenarios to completion, all Challenge traps & debriefs, and Lessons 1–8 regression checks.

### Screenshots (`docs/screenshots/cfheal/`)

| File | Description |
|---|---|
| `docs/screenshots/cfheal/01-catalog-self-healing.png` | Catalog filtered by the "Self-healing" chip showing Lesson 9's bespoke Cloud Foundry SVG artwork |
| `docs/screenshots/cfheal/02-cell-loss-suspect-ghosts.png` | Scenario 1: dead `diego_cell/4` with Suspect ghosts, 3D replacement arcs, and two-layer timeline strip |
| `docs/screenshots/cfheal/03-recreated-cell-empty.png` | Scenario 1: recreated `diego_cell/4` back online and empty (`0 · empty`), showing Diego does not rebalance |
| `docs/screenshots/cfheal/04-tight-capacity-unclaimed.png` | Scenario 3: tight foundation (~8% free) with `UNCLAIMED` / `down` instances (`insufficient resources: memory`) |
| `docs/screenshots/cfheal/05-dead-esxi-host-blocked.png` | Scenario 4: dead `esxi-b2` host blocking the BOSH Resurrector (`Error resolving problem`) |
| `docs/screenshots/cfheal/06-az-dark-meltdown.png` | Scenario 5: Rack B / `z2` power loss (14/41 VMs down) triggering BOSH Resurrector meltdown protection |
| `docs/screenshots/cfheal/07-crashing-app-backoff.png` | Scenario 6: crashing `payments` app with crash counters and backoff countdowns on healthy Diego cells |
| `docs/screenshots/cfheal/08-challenge-command-picker.png` | Challenge mode `bosh` command picker (`Decision.style: "command"`) positioned cleanly above the terminal |
| `docs/screenshots/cfheal/09-challenge-debrief.png` | Challenge mode debrief showing SLOs, two-layer self-healing timeline, worst-point capacity, and alerts |

## Open Questions

- **Exact vCenter/CPI deletion error on an unreachable ESXi host (`UNCONFIRMED` in facts §5)**: Rendered using the verbatim BOSH format `Error resolving problem '<id>': <vsphere-cpi-error>` accompanied by a `#` comment explaining that vCenter cannot delete a VM while its ESXi host is unavailable.
- **Unquoted CLI stdout for `cf scale`, `bosh upload-stemcell --fix`, and `bosh update-resurrection off`**: These outputs are not quoted in `docs/cloudfoundry-selfheal-facts.md`, so clearly marked `#` comment lines are emitted instead of paraphrased stdout.
- **`src/core/cluster.ts` `clonePods` helper**: `clonePods` in `src/core/cluster.ts` does not copy `crashCount`, `restartAtSimSeconds`, or `suspect`; Lesson 9 handles this cleanly via `cloneSelfHealPods` inside `src/platforms/cloudfoundry/selfheal/diego.ts` without modifying `src/core/`.

## Contract Change Requests

None — `src/core/contracts.ts` was **NOT modified** on `agy/cfheal`. All existing contract fields (`PodPhase` `"crashed"`, `PodState.crashCount` / `restartAtSimSeconds` / `suspect`, `HostState`, `SelfHealingState`, `pod-crashed`, `Decision.style: "command"`, `operationLog`, and `LessonActivity` `"self-healing"`) satisfied Lesson 9 cleanly without changes.
