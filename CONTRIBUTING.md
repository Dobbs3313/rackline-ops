# Contributing

Thanks for helping. Issues and pull requests are welcome: bugs, readability fixes, accuracy
corrections and new lessons.

## The accuracy rules

The game exists to teach how real platforms behave, so accuracy beats polish:

1. **Facts first.** Every platform behavior, default, timing, command and message in a lesson comes
   from that lesson's facts file in `docs/` (for example `docs/openshift-upgrade-facts.md`). Each fact
   cites the upstream source (repository, branch and commit, or documentation page) it was checked
   against. To change how the game behaves, change or extend the facts file first, with a source.
2. **Copy real output, don't paraphrase it.** Anything shown as real terminal output, log lines,
   alert text or events must be copied verbatim from the facts file. If the facts file doesn't have
   the line, show nothing or a clearly marked `#` comment instead.
3. **Say how sure you are.** Facts marked **[derived]** (worked out from source code) are fine to
   simulate but captions say "about". **UNCONFIRMED** items are never shown as fact.
4. **Generic hardware and names.** No vendor logos, real hostnames, IP addresses or MAC addresses.

Found something the game gets wrong? Open an issue with what the real platform does and a link to
the source.

## Running it

Node.js 20.19 or newer.

```bash
npm ci
npm run dev            # dev server
npm test               # unit tests (vitest)
npm run typecheck
npm run build          # one self-contained dist/index.html
npm run check:offline  # fails if the build would load anything from the network
```

A pull request should pass `typecheck`, `test`, `build` and `check:offline`, and keep the existing
lessons behaving exactly as before unless the change is meant to alter them.

## Layout

- `src/core/` — the platform-neutral simulation and `contracts.ts`, the shared types the
  simulation, 3D scene and UI agree on
- `src/platforms/<platform>/` — how each platform behaves (OpenShift, Cloud Foundry, kubeadm, …)
- `src/lessons/<lesson>/` — lesson data: cluster, scenarios, captions, scoring
- `src/scene/` — the three.js data hall; `src/ui/` — panels, terminal, captions
- `docs/` — facts files, lesson designs and screenshots; `SPEC.md` — the overall design
- `agent-briefs/` and `PROGRESS-*.md` — the briefs the coding agents worked from and their reports
