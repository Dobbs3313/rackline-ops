# Working rules for coding agents in this repo

- Read `SPEC.md` and `docs/openshift-upgrade-facts.md` before writing code. The facts doc is
  the only source of truth for OpenShift behavior; never invent upgrade behavior.
- Work only inside this folder. Do not touch anything outside it.
- Do not push, publish, deploy, or add git remotes. Commit locally in small steps with
  clear messages.
- Keep the simulation (`src/sim/`) free of three.js and DOM code so it stays unit-testable.
- Runtime must be fully offline: no CDNs, remote fonts, analytics or network calls.
- No HPE, Red Hat or OpenShift logos; no real hostnames or IPs.
- After each milestone in `SPEC.md`, update `PROGRESS.md` (done / how to see it / open
  questions) and make sure `npm test` and `npm run build` pass.
- If something in the spec is unclear or impossible, write the question in PROGRESS.md and
  continue with the most reasonable choice instead of stopping.
