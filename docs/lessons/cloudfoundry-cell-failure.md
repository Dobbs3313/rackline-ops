# Lesson 9: When a Diego cell dies — Cloud Foundry self-healing on vSphere — design

Source of truth: `docs/cloudfoundry-selfheal-facts.md` (Diego, Gorouter, crash restarts, BOSH Health Monitor,
Resurrector, `bosh cck`, vSphere host failures, capacity and every quoted string), plus
`docs/cloudfoundry-upgrade-facts.md` for the foundation, Apply Changes and evacuation. Builds on lesson 2's Cloud
Foundry module, foundation layout and scene (VMs on ESXi-style hosts), lesson 3's terminal and command picker, and
lesson 7's network gear.

## What the learner walks away knowing

1. Cloud Foundry heals at **two layers**: Diego replaces lost **app instances** within about a minute on other cells;
   BOSH replaces the lost **VM** (the Resurrector, or you with `bosh cck`) a few minutes later.
2. The cell-loss timeline: presence expires (~15 s) → convergence (≤ 30 s) → replacements auctioned, spread across AZs
   and away from cells already running the app → `starting` → `running`; requests that hit the dead instance are
   retried elsewhere; `cf events` shows nothing.
3. Capacity is the real safety net: one cell's (or one AZ's) instances must fit on what's left — the "35 % free with
   three AZs" guidance; unplaceable instances sit `down` with `insufficient resources: memory` and place themselves
   once room returns.
4. Diego doesn't move instances back onto a recreated cell (EAR 11.0's AZ rebalancing is optional and off by default).
5. The Resurrector's limits: it needs a heartbeat timeout first (~1–2 min), it can't act during a deploy, it stops in
   **meltdown** (≥ 5 and ≥ 20 % down), and it can't recover VMs on a dead ESXi host without vSphere HA.
6. `bosh cck` by hand: read the problems, pick "Recreate VM and wait for processes to start"; `--auto` skips
   unresponsive agents.
7. App crashes are different from platform failures: restart backoff (two immediate, then 30 s doubling to 16 min),
   `crashed` in `cf app`, `audit.app.process.crash` in `cf events` — don't recreate cells for a broken app.

## Foundation

Lesson 2's layout and versions (Ops Manager 11.0, EAR 11.0, 3 AZs on Racks A/B/C, 9 hosts, 9 Diego cells one per
host, routers, Diego brain/database, Cloud Controller, …), with lesson 7's network gear. Apps (org `demo`, space
`prod`, generic names): e.g. `web-store` (6 × 1 GB), `payments` (3 × 2 GB), `catalog` (4 × 1 GB), `orders` (3 × 1.5 GB),
`reports` (2 × 2 GB), `notifications` (3 × 512 MB), plus single-instance `admin-portal` (1 × 1 GB). Cell memory
sized for ≈ 35 % free (scenario 3: ≈ 8 % free). Resurrector **on**; vSphere HA **off** unless a scenario says
otherwise.

## Simulation

- **Diego:** per-cell presence (15 s TTL), BBS convergence every 30 s (phase-locked to the sim clock), Suspect +
  UNCLAIMED replacements, auction with the facts' placement order (+32 MB per instance), stale-unclaimed re-auction
  every pass, no rebalancing (EAR AZ rebalancing available as an option in the challenge, off by default).
- **Routing:** requests to a dead instance retried (≤ 3 attempts, 5 s dial timeout); route pruned on the first failed
  dial (TLS backends). Availability: an app is up while at least one routable instance is `running`.
- **Crash restarts** per facts §2 with `cf app`/`cf events` output.
- **BOSH HM + Resurrector** per facts §3: heartbeats every 30 s, `agent_timeout` 60 s on a 60 s analyze timer, alerts,
  meltdown per deployment (count and percentage over 600 s), deployment lock during Apply Changes, `scan and fix` task
  log, VM recreate time (lesson setting), recreated cell comes back empty.
- **vSphere:** VM crash (guest dead → unresponsive agent), VM deleted (missing VM), host dead (VMs on it unresponsive,
  recreate fails until the host is removed from inventory), vSphere HA option (restart VMs on another host in the AZ).
- **Hands-on terminal:** `bosh instances`, `bosh tasks --recent --all`, `bosh cck` (interactive picks), `cf app`,
  `cf events`, `cf restart-app-instance`; output verbatim from the facts files.

## Scenarios (keys 1–8)

1. **A cell dies, everything heals.** `diego_cell/4` (z2) crashes. Watch the two layers: app instances move within
   ~45 s (`running` → `starting` → `running`, Gorouter retries in between), then ~1–2 min later the HM's
   `has timed out` alert, the Resurrector's `Scan unresponsive VMs`, the `scan and fix` task and the recreated cell —
   which comes back **empty**. Challenge decision: "Move instances back onto the recreated cell?" (no need; Diego
   doesn't, and it's fine) / "Run the AZ rebalancing errand?" (only if AZ spread is badly skewed — explain).
2. **Resurrector off — fix it by hand (hands-on).** Same failure, Resurrector disabled. Apps still heal; the VM
   doesn't. Terminal: `bosh instances` (`unresponsive agent`) → `bosh cck` → table → pick
   `4: Recreate VM and wait for processes to start` → `Succeeded`. Traps: `bosh cck --auto` (skips the unresponsive
   agent — nothing fixed), `6: Delete VM reference` (forceful; IP conflict warning), `2: Reboot VM` (fails:
   `Agent still unresponsive after reboot`).
3. **Not enough room.** Same failure on a tight foundation (≈ 8 % free). Some replacements go `down` with
   `insufficient resources: memory`; `AuctioneerLRPAuctionsFailed` climbs; `admin-portal` (single instance) is down.
   Decisions: wait for the Resurrector (≈ 5 min — the down instances place themselves within ~a minute of the cell
   returning) / add Diego cells (Resource Config → Apply Changes; slower) / scale down a non-critical app now (frees
   room immediately). Debrief: 35 % free and N+1.
4. **A whole ESXi host fails (no vSphere HA).** `esxi-b2` dies with `diego_cell/4` and other VMs on it. Diego heals
   the apps; the Resurrector's recreate fails (`Error resolving problem …` + `#` comment) because the VM can't be deleted
   on a dead host. Fix: in vCenter "Remove from Inventory" the host (story step), then `bosh cck` → recreate on healthy
   hosts in z2. Variant: vSphere HA on → HA restarts the VMs on `esxi-b1`/`esxi-b3` before BOSH even notices.
5. **An AZ goes dark → meltdown.** Rack B / `z2` loses power: 3 cells and several other VMs. Diego moves app instances
   to z1/z3 (if there's room — 35 % rule); the HM sees ≥ 5 and ≥ 20 % unhealthy → `We are in meltdown`, no
   recreates. Power returns (~25 min) → VMs boot, agents heartbeat, meltdown clears, nothing needed recreating.
   Challenge trap: "`bosh cck` and recreate z2's VMs now" (they're pinned to z2 and its hosts are down — it fails and
   wastes time) / "turn the Resurrector off" (no effect on the outage).
6. **The crashing app.** A new `payments` release crashes on start (`Exited with status 1`). `cf app` shows `crashed`,
   restarts follow the backoff (two immediate, then 30 s, 60 s, 2 m, 4 m …), `cf events` shows
   `audit.app.process.crash`, `CrashedActualLRPs` rises, cells and BOSH are healthy. Traps: recreating cells /
   `bosh cck` (nothing wrong there), `cf restart-app-instance` (crashes again). Right: roll back / fix the app (story
   choice — no CLI output needed).
7. **A cell dies during Apply Changes.** A stemcell Apply Changes (lesson 2) is running when `diego_cell/7` crashes.
   The HM skips the locked deployment; the Resurrector can't act (`Unable to get deployment lock …`); Diego still heals
   the apps. When the deploy reaches that cell it hits lesson 2's `Timed out pinging VM …` failure. Decision: let the
   deploy fail, `bosh cck` → recreate, then Apply Changes again (lesson 2's path) — vs cancelling and forcing.
8. **Challenge — the bad night.** A cell dies with the Resurrector off and capacity tight, then an app starts crashing:
   diagnose with the terminal (`bosh instances`, `bosh tasks --recent --all`, `cf app`, `cf events`), fix the right
   layer each time, and avoid `--auto`.

## Visuals

- Reuse lesson 2's hosts-with-VMs scene; a dead cell VM greys out with a "no heartbeat" badge, its app instances turn
  into hollow "suspect" ghosts while replacements arc to other cells (lesson 1's flight animation), with an AZ label.
- **Two-layer timeline strip** over the dead cell: `Diego: replacing instances (0:27)` and
  `BOSH: agent timed out in 0:45 → Resurrector`.
- Resurrector status light in the HUD (idle / scanning / repairing / **meltdown** / blocked / off) with the last alert.
- A recreated cell fades in **empty** (clearly), with a small "Diego doesn't rebalance" note on hover.
- Dead ESXi host: whole server dark with a red ✕; HA restart animates VMs hopping to sibling hosts.
- Crashed instances: red tile with a crash counter and a backoff countdown.
- Capacity bar per cell and per AZ with the 35 % line.

## UI

- **Diego / BOSH panel** (platform-neutral, from the snapshot): cells with AZ, state and free memory; the
  Resurrector state (`snapshot.selfHealing`), unhealthy/total and meltdown rule; recent HM alerts.
- Apps panel like `cf app`: instances `running/total`, per-instance state (`running`, `starting`, `crashed`, `down`),
  crash count and next restart, placement error text.
- Host states from `snapshot.hostStates`.
- Terminal reuse for scenarios 2, 7 and 8.

## Scoring

- App availability (SLO) per app; single-instance apps hurt most. Unavoidable gaps (the seconds before Diego detects a
  dead cell, an AZ outage beyond capacity) mustn't make a perfect run score badly.
- Mistakes: `--auto`, deleting VM references, rebooting dead VMs, recreating cells for an app crash, fighting meltdown
  during an AZ outage, forcing through a locked deploy.
- Debrief: per failure, the two-layer timeline (VM died → presence expired → replacements running → HM alert →
  Resurrector/cck → cell back), capacity at the worst point, alerts fired.
