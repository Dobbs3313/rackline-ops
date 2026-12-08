# Swarm task: build lesson 9 (When a Diego cell dies — Cloud Foundry self-healing on vSphere)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/cfheal`, on branch `agy/cfheal`.
  Everything this swarm produces must end up committed on `agy/cfheal` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`) or any other worktree.
  Do not push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/cfheal` and merge their commits back into
  `agy/cfheal` in the folder above before finishing.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay one fully offline
  HTML file.

## Read first (all in that folder)

`SPEC.md`, `AGENTS.md`, `docs/lessons/cloudfoundry-cell-failure.md` (the lesson design),
`docs/cloudfoundry-selfheal-facts.md` (the ONLY source of truth for Diego cell loss, routing, crash restarts, BOSH
Health Monitor/Resurrector, `bosh cck`, vSphere host failures, capacity and every quoted string),
`docs/cloudfoundry-upgrade-facts.md` and `docs/lessons/cloudfoundry-upgrade.md` (lesson 2: reuse its foundation,
Apply Changes and evacuation — don't fork it), `docs/catalog-design.md` (lesson 9 needs `catalog` data; its activity
is `"self-healing"`), `src/core/contracts.ts` (it already has `PodPhase` `"crashed"`, `PodState.crashCount` /
`restartAtSimSeconds` / `suspect`, `snapshot.hostStates` / `HostState`, `snapshot.selfHealing` /
`SelfHealingState`, the `pod-crashed` event and the `"self-healing"` lesson activity), `src/platforms/README.md`,
`src/platforms/cloudfoundry/` (lesson 2), lesson 3's terminal and command picker, lesson 7's network gear,
`src/ui/catalog/` and `src/ui/art/`, and the `PROGRESS-*.md` files. **Do not edit `src/core/contracts.ts`**; write any
needed change under "Contract change requests" in PROGRESS-cfheal.md.

Lessons 1–8 must keep behaving exactly as they do now (same snapshots step by step, same events and scores).

**Terminal output rule:** every line shown as real `bosh`, `cf`, task-log, HM alert or vSphere output must be copied
from the facts files (filled-in formats are fine). If the facts file doesn't have a line you need, don't paraphrase
one — show no output, or a clearly-marked `#` comment, and list it under open questions. **[derived]** facts are fine
to simulate but captions say "about"; **UNCONFIRMED** items are never shown. Broadcom docs are paraphrased, never
quoted at length. No vendor names, logos, real hostnames, IPs or GUIDs (use placeholders like `<uuid>`).

## Suggested split (coordinator decides the final shape)

1. **sim** — owns lesson 9: `src/lessons/cloudfoundry-cell-failure/` (foundation from lesson 2's layout with lesson 7's
   network gear, apps, `catalog` data), the lesson entry in `src/lessons/index.ts`, and the self-healing layer (e.g.
   `src/platforms/cloudfoundry/selfheal/` composing lesson 2's module): Diego presence/convergence/Suspect/auction/
   stale-unclaimed re-auction, routing retries, crash restart backoff, BOSH HM timers and alerts, Resurrector incl.
   meltdown and deployment lock, `scan and fix` / `bosh cck` / `bosh instances` / `bosh tasks` output, vSphere VM and host
   failures with the HA option, capacity, all eight scenarios in walkthrough and challenge modes, scoring and debrief,
   and vitest tests for the timeline numbers.
2. **ui** — owns `src/ui/` (outside catalog/art internals): the Diego/BOSH panel (cells, Resurrector state, HM alerts),
   `cf app`-style apps panel with crashed/down/starting instances, host states, terminal reuse. Platform-neutral,
   driven by the snapshot fields above. Tests.
3. **scene** — owns `src/scene/`: dead cell VM, suspect ghosts and replacement flights, two-layer timeline strip,
   Resurrector status light, empty recreated cell, dead host and HA restart, crashed instance tiles with backoff
   countdown, per-cell/AZ capacity bars. Lessons 1–8 visuals unchanged.
4. **artist** — the `"self-healing"` activity artwork in `src/ui/art/` (replace the temporary fallback in
   `composeSceneSvg`: `case "self-healing": // TODO(lesson 9 artist)`) and a "Self-healing" chip in `ACTIVITY_CHIPS`.
5. **facts-verifier** (reports only) — checks every command, output line, task-log line, alert, timer, threshold and
   order against the facts files; flags paraphrased output, "Unresponsive agent" as an HM alert, `--auto` fixing
   unresponsive agents, Diego rebalancing a recreated cell, crash events for a cell loss, three immediate restarts,
   resurrecting during a deploy or on a dead host without HA, and anything UNCONFIRMED.
6. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900, opens lesson 9 from
   the catalog, plays all walkthrough scenarios to completion and every challenge trap, replays lessons 1–8 happy
   paths, and reports console errors, unreadable text, broken controls, cluttered views or regressions.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the cfheal folder;
  `dist/index.html` is still one offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/cfheal`, and `PROGRESS-cfheal.md` lists what was built, how to see it, verifier
  results, screenshots (save under `docs/screenshots/cfheal/`), open questions and any contract change requests.
- Then post `[done]` and stop.
