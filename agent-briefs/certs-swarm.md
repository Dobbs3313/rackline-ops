# Swarm task: build lesson 5 (certificate rotation on a Tanzu foundation with Ops Manager)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/certs`, on branch `agy/certs`.
  Everything this swarm produces must end up committed on `agy/certs` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`), do not
  push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/certs` and merge or cherry-pick
  their commits back into `agy/certs` in the folder above before finishing. If separate working copies
  aren't available, authors share the folder but must only edit the files they own.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay fully
  offline.

## Read first (all in that folder)

`SPEC.md`, `AGENTS.md`, `docs/cert-rotation-facts.md` (the ONLY source of truth for certificate
behavior and for every quoted command, UI path, status value and error message),
`docs/lessons/cert-rotation.md` (the lesson design), `src/core/contracts.ts` (it already has
`certificates`, `trustLinks` and `NodeState.trust` for this lesson), `src/platforms/README.md`,
lesson 2's Cloud Foundry module (`src/platforms/cloudfoundry/`: reuse its foundation, BOSH deploy
engine, Apply Changes log and in-place job restarts), lesson 3's terminal and command picker
(`src/platforms/kubernetes/`, `src/ui/`), and the `PROGRESS-*.md` files.
**Do not edit `src/core/contracts.ts`**; write any needed change under "Contract change requests"
in PROGRESS-certs.md.

Lessons 1–4 must keep working exactly as they do now.

**Output rule (learned in the lesson 3 and 4 reviews):** every line shown as real Ops Manager,
`om`, `credhub`, `bosh` or API output, and every quoted error, alert or banner, must be copied from
`docs/cert-rotation-facts.md`. If the facts file doesn't have a line you need, don't paraphrase
one. Show no output, or a clearly marked `#` comment, and list it under open questions.
Explanations ("Correct: …", summaries, warnings) belong in captions or `#` comment lines, never
dressed up as command output.

## Suggested split (coordinator decides the final shape)

1. **sim** — owns the new certificate-rotation module (e.g. `src/platforms/cloudfoundry/certs/`),
   `src/lessons/cert-rotation/`, the lesson entry in `src/lessons/index.ts`, and any `src/core/`
   changes (lessons 1–4 identical). Builds: the certificate inventory with lifetimes from the facts
   file and Certificates-page Rotation Status values; per-VM trust state and trust links; the
   Standard CA Procedure with three Apply Changes (in-place job restarts, no VM recreate on Jammy
   1.9073), leaf-only and Gorouter rotations, the exact `SafetyViolations` messages for every
   out-of-order step, the Services TLS CA exclusion, the expired-NATS-CA disaster
   (`unresponsive agent`, 600 s timeouts), the "rotation unfinished before upgrade" refusal,
   terminal flows with the exact `om` / API / `maestro` commands and output, walkthrough
   auto-typing, challenge command pickers with tempting wrong options, the eight scenarios,
   scoring and debrief, and vitest tests.
2. **ui** — owns `src/ui/`. A Certificates panel modelled on the Ops Manager Certificates page
   (driven by `snapshot.certificates`: name, type, propagation, Rotation Status, days left,
   configurable, location), an expiry timeline, and trust-link status in the side panels. Keep it
   platform-neutral. Tests.
3. **scene** — owns `src/scene/`. Trust badges on VMs (old CA / new CA / both; leaf signer) and
   trust links between nodes from `snapshot.trustLinks` (green ok, amber transition, red broken
   with a short reason label), readable in the room view with ~43 VMs; lessons 1–4 visuals
   unchanged.
4. **facts-verifier** (reports only) — checks every command, UI path, status value, message,
   lifetime and step order against `docs/cert-rotation-facts.md`; flags invented component-to-CA
   mappings, invented durations or recommendations, and anything marked UNCONFIRMED there.
5. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900,
   plays lesson 5 walkthrough scenarios to completion and every challenge trap, replays lessons
   1–4 happy paths, and reports console errors, unreadable text, broken controls or regressions
   to whoever owns the file.

## Done means

- `npm run typecheck`, `npm test`, `npm run build`, `npm run check:offline` all pass in the certs
  folder; `dist/index.html` is still a single offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/certs`, and `PROGRESS-certs.md` there lists what was built, how to see
  it, verifier results, screenshots (save under `docs/screenshots/certs/`), open questions and any
  contract change requests.
- Then post `[done]` and stop.
