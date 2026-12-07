# Lesson 5: Certificate rotation on a Tanzu foundation — design

Source of truth: `docs/cert-rotation-facts.md`. Builds on lesson 2's foundation (9 vSphere hosts,
~43 BOSH VMs, Ops Manager + BOSH Director + EAR 11.0.5 on Jammy 1.9073) and lesson 3's terminal and
command picker (here the terminal is the admin's shell with `om` / `curl` / `maestro`).

## What the learner walks away knowing

1. Which certificates exist, how long each lives, and which procedure rotates which.
2. How to find what's expiring (Certificates page with Rotation Status, the API,
   `om expiring-certificates`).
3. The Standard CA Procedure in exact order — three Apply Changes — and why each Apply Changes is
   needed (trust both → switch signer and reissue leaves → drop the old CA).
4. Leaf-only and configurable (Gorouter) rotations, including updating the load balancer.
5. What the safety checks refuse and why; why letting certificates actually expire is the real
   disaster (procedures stop working; NATS CA expiry = unresponsive agents).
6. That rotations update VMs in place on current stemcells, and must be finished before upgrading.

## Visuals (new)

- **Certificates panel** modelled on the Ops Manager Certificates page (name, type, propagation
  "n of m", Rotation Status, days left, configurable, location) — the UI's left panel for this
  lesson, driven by `snapshot.certificates`.
- **Trust on each VM**: a small badge showing which CA version(s) the VM trusts (old, new, both)
  and which CA signed its leaf; colours consistent across the scene.
- **Trust links**: drawn between the BOSH Director and every VM (agent ↔ Director over NATS) and a
  few representative EAR internal mTLS links (label them generically "internal TLS — leaf from the
  Ops Manager root CA"; don't claim specific CAs per component beyond the facts file). A link is
  green when each side trusts the other's signer, amber while in transition, red when broken.
- **Expiry timeline**: certificates as bars toward their expiry dates, with "today" marked.
- Apply Changes reuses lesson 2's log and the per-VM in-place update (jobs restart; no recreate).

## Scenarios

1. **What's expiring?** — the Certificates page and `om expiring-certificates`: the root CA has
   ~10 months left, many leaves ~8 months; learner identifies the right procedure for each.
2. **Rotate the root CA (Standard CA Procedure)** — generate with `/services/tls_ca` excluded →
   Apply Changes #1 (all VMs trust both; links amber→green) → activate → regenerate the Gorouter
   configurable cert (and remind about the load balancer) and the non-configurable leaves →
   Apply Changes #2 (leaves now signed by the new CA) → delete the old CA → Apply Changes #3.
   Certificates panel statuses move through the real Rotation Status values.
3. **Leaf-only rotation** — regenerate non-configurable leaves → one Apply Changes.
4. **Replace the Gorouter certificate** with a CA-signed chain — paste in the Networking pane,
   Save, Apply Changes; if the load balancer isn't updated, clients see the old certificate
   (show as a warning, keep generic).
5. **Out-of-order traps** (challenge) — activate before Apply Changes #1, delete the old CA
   before Apply Changes #3, generate again mid-rotation, a tile left out of an Apply Changes → the
   exact `SafetyViolations` messages; the right fix for each.
6. **Forgot to exclude the Services TLS CA** (challenge) — the docs say services are disrupted:
   service-instance links go red; debrief explains the Maestro procedure for that CA instead.
7. **Waited too long** — the NATS CA has expired: every deploy fails, VMs show
   `unresponsive agent`, requests time out after 600 seconds; the rotation procedures no longer
   work; the debrief explains the recovery is a support case and a maintenance window
   (`bosh recreate --fix`, risk to stateful data). Lesson: rotate well before expiry.
8. **Rotation still in progress when an upgrade starts** — Apply Changes refuses with safety
   violations until the rotation is finished.

## Challenge scoring

Same system (availability vs SLO, time, mistakes). Extra weight for anything that breaks trust
links (service disruption, outages) and for running the wrong procedure.

## Contract additions (added on main; see `src/core/contracts.ts`)

`ClusterSnapshot.certificates` (Certificates-page rows), `ClusterSnapshot.trustLinks`, and
`NodeState.trust` (which CA versions a VM trusts / which signed its leaf).
