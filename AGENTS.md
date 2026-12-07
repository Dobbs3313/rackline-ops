# Working rules for coding agents in this repo

- Read `SPEC.md` and the facts file for the platform you're working on (e.g.
  `docs/openshift-upgrade-facts.md`) before writing code. Facts files are the only source
  of truth for platform behavior; never invent how a platform operates. A platform without
  a facts file doesn't get built yet.
- Work only inside this folder. Do not touch anything outside it.
- Do not push, publish, deploy, or add git remotes. Commit locally in small steps with
  clear messages.
- Keep the simulation (`src/core/`, `src/platforms/`, `src/lessons/`) free of three.js and
  DOM code so it stays unit-testable. The scene and UI must not hard-code any one platform.
- Runtime must be fully offline: no CDNs, remote fonts, analytics or network calls.
- No HPE, Red Hat or OpenShift logos; no real hostnames or IPs.
- After each milestone in `SPEC.md`, update `PROGRESS.md` (done / how to see it / open
  questions) and make sure `npm test` and `npm run build` pass.
- If something in the spec is unclear or impossible, write the question in PROGRESS.md and
  continue with the most reasonable choice instead of stopping.
