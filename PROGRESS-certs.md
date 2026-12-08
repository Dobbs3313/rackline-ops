# Lesson 5: Tanzu Foundation Certificate Rotation Progress (`agy/certs`)

Implements Lesson 5 — rotating Ops Manager, BOSH, and CredHub certificates on an Ops Manager 11.0 / Elastic Application Runtime (EAR) 11.0 foundation (Jammy 1.9073 stemcell, CredHub Maestro 11.0.14) — across the simulation (`src/platforms/cloudfoundry/certs/`, `src/lessons/cert-rotation/`, `src/lessons/`, `src/core/cluster.ts`), platform-neutral overlay UI (`src/ui/`), and platform-neutral 3D scene (`src/scene/`). Zero edits were made to `src/core/contracts.ts`, no runtime dependencies or network calls were added, and Lessons 1–4 remain intact with zero regressions.

## Done

### 1. Simulation & Lesson Definition (`src/platforms/cloudfoundry/certs/`, `src/lessons/cert-rotation/`, `src/lessons/`, `src/core/cluster.ts`)
- **Lesson 5 cluster & metadata (`src/lessons/cert-rotation/cluster.ts`, `index.ts`)**:
  - Reuses Lesson 2's 9 vSphere hosts across Racks A/B/C (AZs `z1`/`z2`/`z3`) and 43 BOSH VMs (Ops Manager `11.0.4`, BOSH Director `283.1.22`, EAR `11.0.5` on `Jammy 1.9073`), plus 2 generic `service_instance` VMs (`service_instance/0` on `esxi-b2`, `service_instance/1` on `esxi-c3`) representing a service tile using `/services/tls_ca` (45 VMs total, max 5 per host).
  - Registered as Lesson 5 (`id: "cloudfoundry-cert-rotation"`, `platformId: "cloudfoundry-certs"`, `available: true`) in `src/lessons/index.ts` with all 8 scenarios on hotkeys `1`–`8`.
  - Updated `cloneNodes` in `src/core/cluster.ts` to deep-copy `node.trust` when present (leaving Lessons 1–4 identical when `node.trust` is undefined).
- **Certificate inventory, per-VM trust & trust links (`src/platforms/cloudfoundry/certs/certificates.ts`, `commands.ts`)**:
  - Strictly grounded in `docs/cert-rotation-facts.md`: documented lifetimes (Ops Manager root CA 4 years, non-configurable leaves 2 years, Ops Manager VM UI SSL 365 days, Ops Manager SAML 730 days, Diego instance identity app certs 24 h renewed automatically by cell rep; agent mbus certs 2 years after VM creation and intentionally omitted from the Certificates page / API inventory).
  - Exact Certificates-page `Rotation Status` values (`Needs propagation`, `Ready to regenerate CA`, `Ready to activate new CA`, `Ready to regenerate leaf`, `Ready to regenerate configurable leaf`, `Ready to delete old CA`, `Rotate parent CA`, `Unknown state - contact support`), exact `om`/`curl`/`maestro`/`credhub`/`bosh` commands, exact `HTTP 422 SafetyViolations` messages, and verbatim outputs (`[✓] No certificates are expiring in 3m`, `found expiring certificates in the foundation`, `Certificates regenerated.`, `unresponsive agent`). Unverified CLI stdout formats are never invented — explanations appear in captions or `#` comment lines.
  - Per-VM `NodeState.trust` (`trusts` and `leafSignedBy` referencing valid CA `CertificateState.id`s) and `snapshot.trustLinks` (43 `agent ↔ Director (NATS)` links, 6 generic `"internal TLS — leaf from the Ops Manager root CA"` links, and 2 `"service instance TLS (/services/tls_ca)"` links).
- **In-place Apply Changes runner (`src/platforms/cloudfoundry/certs/inPlaceApply.ts`)**:
  - Reuses `computeMaxInFlightForAz` and BOSH instance-group ordering/canaries/AZ-by-AZ rollout/Diego cell evacuation from Lesson 2, restarting jobs **in place** with zero VM recreation on Jammy `1.9073`, updating `node.trust`, `trustLinks`, and certificate `propagation` live per VM, and modeling the 600-second `unresponsive agent` timeout when the NATS CA is expired.
- **All 8 scenarios (Walkthrough + Challenge modes with terminal command pickers, extra scoring weight for broken trust links and wrong procedure, and debrief) (`simulation.ts`, `captions.ts`, `certs.test.ts`)**:
  1. `whats-expiring`: `Installation Dashboard > Certificates`, `om expiring-certificates` (`3m` default window), `/api/v0/deployed/certificates?expires_within=1y`, `om certificate-authorities`, `maestro list --expires-within 1y`, and procedure matching across CA, leaf-only, configurable Gorouter, `/services/tls_ca`, Ops Manager UI SSL, and SAML certs.
  2. `standard-ca-rotation`: Exact 8-step Standard CA Procedure with `/services/tls_ca` excluded via `om curl -p /api/v0/certificate_authorities/generate -x POST -d '{"exclude_from_rotation":{"certificate_authorities":["/services/tls_ca"]}}'` and three in-place Apply Changes (trust both CAs -> activate & regenerate Gorouter + non-configurable leaves -> deploy new leaves -> delete old CA -> drop old CA, plus `maestro garbage-collect`).
  3. `leaf-only-rotation`: `om regenerate-certificates` (`Certificates regenerated.`) + one in-place Apply Changes (`Upgrade All Service Instances`), verifying `[✓] No certificates are expiring in 3m`.
  4. `gorouter-cert-replacement`: `EAR tile > Networking > Certificates and private keys for the Gorouter > Certificate and private key > Change`, pasting the `"wildcard, Intermediate, CA"` chain, one Apply Changes on `router/0..2`, and updating the infrastructure load balancer (with warning & penalty if skipped).
  5. `out-of-order-traps`: All four `HTTP 422 SafetyViolations` traps — activating before Apply Changes #1, generating again mid-rotation (`certificate authorities cannot have a transitional version`), leaving a tile out (`there is more than one signing version of a certificate authority` / `active child certificate version is not the latest non-transitional version or more than one active version exists`, diagnosed with `maestro topology`), and deleting the old CA too early (`active child certificate version is signed by a certificate authority that is not the latest version` / `active certificate version is not the latest non transitional version`).
  6. `forgot-services-tls-ca`: Demonstrates `/services/tls_ca` disruption (`cannot be rotated using this procedure`) turning service-instance trust links red when not excluded, contrasted with the safe `om curl` exclusion and CredHub Maestro three-Apply-Changes flow (plus rebinding/restaging `VCAP_SERVICES` apps and Director Trusted Certificates for MySQL).
  7. `expired-nats-ca`: Already-expired root CA & BOSH NATS CA (`-5 d`, `Unknown state - contact support`), 43 broken red NATS links, deploy failing with `unresponsive agent` after 600 seconds, standard rotation procedures refusing, and escalating to Broadcom Support + maintenance window (`bosh recreate --fix`, risk to stateful data).
  8. `unfinished-rotation-upgrade`: Staged upgrade refused with `HTTP 422 SafetyViolations` while a transitional CA rotation (`1 of 3`, `Needs propagation`) is unfinished; pauses the upgrade, finishes the CA rotation cleanly across all products, and clears the foundation for upgrade.

### 2. Platform-Neutral Overlay UI (`src/ui/`)
- **Certificates panel & Expiry Timeline (`src/ui/viewModel.ts`, `index.ts`, `icons.ts`, `styles.css`)**: activated purely when `snapshot.certificates` is present (Lessons 1–4 left panel unchanged when absent). Displays summary strip, collapsible Expiry Timeline with vertical `Today` marker and proportional expired/transitional/future bars, and Certificates-page cards showing name, `CA`/`Leaf`, `Active`/`Transitional`/`Inactive`, verbatim `rotationStatus`, `Propagation`, days left (`(expiresAtSimSeconds - simSeconds) / 86400`), `Location`, `Configurable: Yes/No`, `Deployments`, and `Signed by`.
- **Trust Links & per-VM trust details**: right-panel segmented Trust Links meter (`OK` / `Transition` / `Broken`), grouped link breakdown with deduplicated reason callouts and expandable endpoint rows (`from → to`), plus per-group and per-node `Trusts:`/`Leaf:` CA pills when `node.trust` is present.
- **Layout & completion badge polish**: title screen fits all 5 lessons, 8 scenarios, and `Start` CTA cleanly above the fold at both `1920×1080` and `1600×900`; `.decision-dialog` and `.decision-dialog-command` stay strictly bounded inside `.hud-center` with zero overlap against left/right/bottom panels; completion badge displays green `Scenario Complete` on clean Lesson 5 runs and red `Completed with Issues` when broken trust links, expired certs, or critical alerts remain (preserving `<operation> Complete` on Lessons 1–4).

### 3. Platform-Neutral 3D Scene (`src/scene/`)
- **CA generation classifier & trust badges (`src/scene/trust.ts`, `textures.ts`, `animation.ts`, `sceneController.ts`, `trust.test.ts`)**: strictly platform-neutral classifier (`old` / `new` / `both` / `none` + expired detection + session memory so newly rotated CA stays `"new"` after old CA deletion), color-blind-friendly palette aligned with `STATUS_COLORS`, dual-chip VM trust badges (`CA1` / `1+2` / `CA2` / `! EXP` + leaf signer `L1` / `L2` / `! L1`), and hover tooltip trust readouts.
- **3D trust link routing & reason labels**: bundles ~43 hub links into clean rack/host conduits while pulling transitioning (amber) and broken (red) links forward with staggered peer arcs, animated pulse beads, and consolidated non-overlapping reason labels; zero overhead and hidden when `node.trust` / `snapshot.trustLinks` are absent; full cleanup on topology switch and `dispose()`.

## How to See It

- **Dev server**:
  ```bash
  npm run dev
  ```
- **Single-file offline build & full verification**:
  ```bash
  npm run typecheck && npm test && npm run build && npm run check:offline
  ```
  Then open `dist/index.html` directly via `file://` (fully self-contained, zero external requests).
- **Playing Lesson 5**:
  - On the title screen, select **Tanzu Foundation Certificate Rotation**, choose any of the **8 scenarios** (`1`–`8`), and start **Walkthrough** (`Space` play/pause, `→` next step, `1×`/`10×`/`60×`/`300×` speed, `R` restart, `A` auto-follow, `C` captions, `L` terminal log, `[`/`]` side panels, `F` fullscreen) or **Challenge** (`ArrowUp`/`ArrowDown` + `Enter`, `1`–`5`, or mouse click on terminal command pickers and operational choices).

## Verification

- **Typecheck & Unit Tests (`npm run typecheck && npm test`)**:
  - `tsc --noEmit`: PASS (0 errors).
  - `vitest run`: **14/14 test files, 162/162 tests passed** (11 Lesson 5 simulation tests covering all 8 scenarios, walkthrough/challenge/traps, verbatim-output invariants, scoring, determinism, and immutability; 36 UI tests; 50 scene tests including 14 trust-visual tests; 3 lesson registry tests; 12 core tests; 2 contract tests; 17 OpenShift upgrade tests; 12 Cloud Foundry tests; 10 Kubernetes kubeadm tests; 9 OpenShift DR tests).
- **Single-File Offline Build (`npm run build && npm run check:offline`)**:
  - Emits self-contained `dist/index.html` (~1,283 KiB), verified zero `http://`/`https://` external resource references.
- **Facts Audit (`facts-verifier`)**:
  - Audited `src/scene/`, `src/ui/`, and `src/platforms/cloudfoundry/certs/` + `src/lessons/cert-rotation/` against `docs/cert-rotation-facts.md` and `docs/lessons/cert-rotation.md`.
  - Pass 1 found 5 accuracy items in `simulation.ts` (attribution of `SafetyViolations` on `maestro topology`, Scenario 8 sub-messages & old-CA delete option, Scenario 6 Maestro interleaved Apply Changes comments, generic alert titles vs invented PascalCase names, Gorouter UI path / external `signedBy` / inactive old-CA `rotationStatus`); all 5 were fixed and re-verified with **0 open findings**.
  - Final re-audit on `@ui`'s Pass 2 diff (`src/ui/index.ts`, `styles.css`, `ui.test.ts`): **0 open findings**, `src/core/contracts.ts` confirmed untouched.
- **End-to-End Browser Play-Testing (`play-tester`)**:
  - Verified `file://.../dist/index.html` in headless Chrome 158 + WebGL at both **1920×1080** and **1600×900** with **0 console errors, 0 warnings, 0 page errors, and 0 external network requests**.
  - Pass 1 found 3 UI layout/status issues (title screen CTA below fold with 5 lessons/8 scenarios, `.decision-dialog` overlap with left Certificates panel and bottom terminal, misleading `"Apply Changes Complete"` badge on read-only/failed Lesson 5 scenarios). All 3 were fixed by `@ui` and re-verified clean on Pass 2 across all 8 walkthrough scenarios, all challenge traps & debriefs, both viewports (`1920×1080` and `1600×900`), and Lessons 1–4 regressions (**0 open findings**).

### Screenshots (`docs/screenshots/certs/`)
1. `docs/screenshots/certs/01-title-screen-lesson5-1920.png` — Title screen with Lesson 5 selected and Start CTA above fold (1920×1080)
2. `docs/screenshots/certs/01-title-screen-lesson5-1600.png` — Title screen at 1600×900
3. `docs/screenshots/certs/lesson5-overview-1920.png` — Lesson 5 overview: Certificates panel, Expiry Timeline, and Trust Links (1920×1080)
4. `docs/screenshots/certs/lesson5-overview-1600.png` — Lesson 5 overview cleanly laid out at 1600×900
5. `docs/screenshots/certs/lesson5-rotation-mid-1920.png` — Standard CA rotation mid-flight with dual-CA badges (`1+2`) and transitioning links
6. `docs/screenshots/certs/lesson5-broken-trust-1920.png` — Broken `/services/tls_ca` trust links highlighted red in scene and HUD
7. `docs/screenshots/certs/lesson5-expired-nats-1920.png` — Expired NATS CA (`-5 d`), `unresponsive agent`, 49 broken links, red `Completed with Issues` badge
8. `docs/screenshots/certs/lesson5-command-picker-1920.png` — Challenge terminal command picker cleanly framed between panels (1920×1080)
9. `docs/screenshots/certs/lesson5-command-picker-1600.png` — Challenge terminal command picker at 1600×900
10. `docs/screenshots/certs/lesson5-challenge-picker-1920.png` — Challenge choice picker (1920×1080)
11. `docs/screenshots/certs/lesson5-challenge-picker-1600.png` — Challenge choice picker (1600×900)
12. `docs/screenshots/certs/lesson5-challenge-debrief-1920.png` — Challenge debrief with score, SLOs, and SafetyViolations mistakes (1920×1080)
13. `docs/screenshots/certs/lesson5-challenge-debrief-1600.png` — Challenge debrief at 1600×900
14. `docs/screenshots/certs/lesson5-panels-expanded-1920.png` — Expanded Certificates & Trust Links panels (1920×1080)
15. `docs/screenshots/certs/lesson5-expanded-1600.png` — Expanded panels at 1600×900
16. `docs/screenshots/certs/regression-lesson1-openshift-1920.png` — Lesson 1 OpenShift regression check (zero cert UI leaks)
17. `docs/screenshots/certs/regression-lesson2-cf-1920.png` — Lesson 2 Cloud Foundry regression check (`Apply Changes Complete`)
18. `docs/screenshots/certs/regression-lesson3-k8s-1920.png` — Lesson 3 Kubernetes kubeadm regression check
19. `docs/screenshots/certs/regression-lesson4-dr-1920.png` — Lesson 4 OpenShift DR regression check

## Open Questions

- **Unverified CLI stdout formats**: `docs/cert-rotation-facts.md` does not include verbatim stdout text for `om curl -p /api/v0/certificate_authorities/generate`, `om activate-certificate-authority`, `om delete-certificate-authority`, `om certificate-authorities`, `maestro list`, `maestro topology`, or the specific `SafetyViolations` sub-message when activating a CA before Apply Changes #1. Rather than inventing output lines, the simulation emits only verbatim strings from the facts file as `kind: "output"` (e.g. `HTTP 422 SafetyViolations`, `[✓] No certificates are expiring in 3m`, `found expiring certificates in the foundation`, `Certificates regenerated.`, `unresponsive agent`, and exact documented `SafetyViolations` strings) and uses `#` comment lines and captions for context.
- **Undocumented Apply Changes durations**: No Apply Changes durations are documented in `docs/cert-rotation-facts.md` (`UNCONFIRMED`). In-place job restart timings and errand durations in `src/lessons/cert-rotation/cluster.ts` are editable lesson settings chosen so in-place certificate rotations are visibly shorter than Lesson 2's stemcell VM-recreate upgrade.

## Contract Change Requests

None required — `src/core/contracts.ts` was NOT modified on `agy/certs`. The existing contract fields (`ClusterSnapshot.certificates`, `ClusterSnapshot.trustLinks`, and `NodeState.trust`) covered all simulation, UI, and 3D scene requirements cleanly.
