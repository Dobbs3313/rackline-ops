# Lesson 2: Upgrading a Tanzu foundation with Ops Manager — design

Source of truth for platform behavior: `docs/cloudfoundry-upgrade-facts.md`. This file decides
what the lesson shows and how; it never overrides the facts file.

## Who it's for and what they should walk away knowing

Admins who run (or will run) Elastic Application Runtime — formerly Tanzu Platform for Cloud
Foundry / TAS — with Ops Manager on vSphere. After the lesson they can explain:

1. The order of a foundation upgrade: pre-checks and backups → new Ops Manager VM + import →
   import tiles and stemcells → Review Pending Changes → Apply Changes (Director, then each tile).
2. What Apply Changes does underneath: one `bosh deploy` per tile; instance groups in a fixed
   order; canaries first; AZ by AZ; max in flight; watch times; every VM recreated on a new
   stemcell.
3. How Diego keeps apps running while cells are replaced (evacuation, EVACUATING + UNCLAIMED,
   600 s timeout) and why spare Diego capacity and app instance counts matter.
4. What failures look like (failed canary, stuck drain, insufficient capacity, VM that doesn't
   come back) and the right response for each.
5. The version rules: don't skip EAR minors, don't take 11.0.0, Ops Manager jump upgrades.

## The foundation (lesson config, `src/lessons/cloudfoundry-upgrade/`)

Physical (reuses the data hall): 9 Gen11-class 2U servers, 3 per rack, running vSphere.
**Rack A = AZ z1, Rack B = z2, Rack C = z3.** Each server is a "vSphere host" (name plates like
`esxi-a1`). No vendor logos.

Virtual (BOSH VMs placed on hosts, spread across AZs). Counts are lesson config (defaults below,
real defaults UNCONFIRMED):

| Group (EAR order) | VMs | Notes |
|---|---|---|
| Ops Manager | 1 | on `esxi-a1`; replaced in phase 2 |
| BOSH Director | 1 | on `esxi-a1`; always first in Apply Changes |
| nats | 2 | |
| blobstore (CC blobstore) | 1 | singleton |
| mysql_proxy / mysql | 2 / 3 | one row each |
| diego_database (BBS) | 2 | |
| uaa | 2 | |
| cloud_controller | 2 | |
| cloud_controller_worker | 2 | |
| diego_brain | 2 | |
| router (Gorouter) | 3 | one per AZ; show drain_wait + LB removal |
| tcp_router | 1 | |
| mysql_monitor | 1 | |
| **diego_cell** | **9** | 3 per AZ, one per host — the star of the lesson |
| loggregator_trafficcontroller, log_cache, clock_global, doppler, credhub | 2,2,1,2,2 | |

Apps (workloads on Diego cells, memory in GB, each a palette color): `storefront` 4 instances,
`payments` 3, `orders` 3, `catalog` 2, `notifications` 2, `reports` 2, `search` 2, and
**`legacy-billing` 1 instance** (the singleton). Diego cell memory capacity is config (default
leaves ~25% headroom foundation-wide; scenario 3 shrinks it).

Versions: Ops Manager 3.3.11 → 11.0.4, EAR 10.4.11 → 11.0.5 (a valid one-step Upgrade Planner
path), stemcell previous Jammy ESM build → Jammy 1.9073 (old build number from config).
Watch times use the EAR tile default (30 s – 5 min). Sim timings: Ops Manager VM swap ~15 min, Director ~10
min, per VM recreate ~4 min + job start/watch, Diego evacuation up to 600 s, Gorouter drain 20 s
(+ up to 900 s), all lesson settings.

## Phases (timeline markers)

1. **Pre-checks** — checklist card that ticks through the facts-file checklist: BBR backup,
   export installation (passphrase), Upgrade Planner compatibility, certificate expiry, Director
   disk, `bosh cck --report`, `instances --ps`, Diego capacity KPIs, no pending changes.
2. **Upgrade Ops Manager** — export → new Ops Manager VM appears on `esxi-a1` → import →
   old VM removed. Caption: never roll back by restarting the old VM.
3. **Import tiles and stemcells** — the tile list shows EAR 11.0.5 staged; stemcell library.
4. **Review Pending Changes** — a screen listing products (BOSH Director always included, EAR
   selected), the errands for this run (Push Usage Service flagged with its known issue), the
   leaf-certificate rotation checkbox, and a short diff summary ("stemcell changed → every VM
   will be recreated").
5. **Apply Changes: BOSH Director** — Director VM updated.
6. **Apply Changes: EAR** — instance groups in the EAR order. For each group: canary VM(s) in
   the first AZ, then AZ by AZ with max in flight; each VM goes pre-stop → drain → stop →
   recreate → start → watch → running. Diego cells evacuate app instances (EVACUATING copy keeps
   serving while the replacement starts elsewhere; replacement RUNNING → old copy removed).
7. **Errands and done** — post-deploy errands (smoke tests) run; foundation on new versions.

An **Apply Changes log** panel streams task-log-style lines using the real wording from the
facts file (`Updating instance diego_cell: diego_cell/<id> (0) (canary)`, `executing drain`,
`starting jobs`, errors verbatim). This is the screen admins actually stare at.

## Scenarios

1. **Happy path** — full upgrade as above.
2. **Canary fails** — the first Diego cell canary fails its watch:
   `'diego_cell/… (0)' is not running after update. Review logs for failed jobs: rep`. Apply
   Changes stops; groups before it are already on the new version (mixed foundation); remaining
   cells untouched; apps unaffected. Fix: correct the configuration and Apply Changes again; the
   failed instance is updated again. Lesson: canaries limit the blast radius.
3. **Not enough Diego capacity** — headroom too small; while a batch of cells evacuates,
   replacements stay UNCLAIMED (`insufficient resources: memory`); after 600 s the old copies
   stop and those app instances go DOWN. Fix options: add Diego cells first, or lower max in
   flight. Pre-check KPIs (`rep.CapacityRemainingMemory`) already showed the risk.
4. **The singleton app** — `legacy-billing` (1 instance) on a cell that evacuates. Normal case:
   briefly two copies, no outage. Variant: its replacement is slow to become healthy and passes
   the 600 s timeout → short outage. Lesson: run at least 2 instances.
5. **A host fails during recreate** — the ESXi host under a VM being recreated fails:
   `Timed out pinging VM '…' with agent '…' after 600 seconds`, instance shows `unresponsive
   agent`, Apply Changes fails. The Resurrector can't run during a deploy, and can't recover VMs
   on a failed host without vSphere HA. Fix: `bosh cck` → Recreate VM (placed on a healthy host),
   then Apply Changes again.
6. **Diego max in flight** — compare the 4% default (1 cell per AZ batch here) with a higher
   value after adding spare cells; show the time saved vs. headroom used (Broadcom's 200-cell
   example in the caption).
7. **Version traps** (challenge-focused) — choosing EAR 11.0.0 is refused with the release-note
   warning; jumping 10.2 → 11.0 is refused (the Upgrade Planner path goes through 10.4.11);
   10.4.11 → 11.0.5 and the Ops Manager jump upgrade are allowed.
8. **The errand that runs for hours** — Push Usage Service left selected in EAR 11.0.5 runs for
   hours after the deploy (known issue); deselecting it in Review Pending Changes avoids it.

When Apply Changes fails (scenarios 2 and 5) the UI shows a Change Log entry (status FAILED,
action per product) whose log ends with the BOSH error; captions explain that pending changes are
kept for the retry, that a failed recreate resumes where it stopped, and that Revert is not a
software rollback.

## Challenge mode decisions (scored)

- Pre-checks: start without a BBR backup / export → allowed but a mistake in the debrief (and
  scenario 5 becomes much harder to recover from). Running the BBR backup during business hours
  costs a little SLO for the Cloud Controller API (unavailable during the backup lock).
- Review Pending Changes: deselect the Push Usage Service errand (saves hours, best) vs leave it.
- Target versions: pick EAR 11.0.5 (correct) vs 11.0.0 (refused, mistake) vs skipping a minor.
- Diego max in flight: default 4% / 1 / 20%; too high with low headroom causes DOWN instances.
- Capacity warning at pre-check: add cells first (best) vs proceed.
- Failed canary: fix and Apply Changes again (best) vs "deploy with --skip-drain" (doesn't help,
  mistake) vs "roll back by starting the old Ops Manager VM" (explicitly unsupported, big
  mistake).
- Host failure: `bosh cck` → Recreate VM then Apply Changes (best) vs wait for the Resurrector
  (it can't run during the deploy; time lost).
- Score: app availability vs each app's SLO, total time, mistakes; debrief cites the facts.

## What the scene and UI need (platform-neutral, see contract changes)

- Physical servers labeled as hosts, racks labeled with their AZ.
- VMs as labeled blocks on a "VM shelf" in front of their host (instance name such as
  `diego_cell/4`, stemcell badge old/new colors). VM recreate animation: block dissolves, new
  block materializes. Step label on the block (`draining`, `recreating`, `starting`).
- App instances as small cubes on Diego cell VM blocks; EVACUATING copies outlined/pulsing
  while the replacement flies to another cell; UNCLAIMED instances in the Pending area with
  their placement error; DOWN shown with an icon + text.
- Left panel = installation dashboard (tiles: Ops Manager, BOSH Director, EAR with versions and
  status). Right panel = instance groups (the `bosh instances` view): order, canary/AZ/batch
  progress, VM states (running / failing / starting / stopped / unresponsive agent).
- Bottom: captions as in lesson 1, plus the Apply Changes log panel.
