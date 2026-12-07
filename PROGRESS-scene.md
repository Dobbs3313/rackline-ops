# 3D Scene Progress (`agy/scene`)

## What's done

Implemented the platform-neutral Three.js 3D scene (`src/scene/`) against `src/core/contracts.ts` (without modifying `src/core/contracts.ts` or importing `src/platforms` / `src/lessons`):

- **`src/scene/index.ts` & `src/scene/sceneController.ts`**:
  - Exports `createScene(container: HTMLElement): SceneController` owning its `WebGLRenderer`, `requestAnimationFrame` loop, `ResizeObserver` / window resize handling, `OrbitControls` (smooth damped orbit and zoom), hover readout tooltip, and full `dispose()` cleanup.
  - Dynamically builds any `ClusterSnapshot`: dark raised-tile data-hall floor, cold-aisle guide strip, racks sorted by `datacenter.racks` (`floorIndex`, `heightU`, labeled header plates, notched U-rails), and 1U/2U servers placed at `datacenter.servers` `slotU` positions.
  - Server fronts feature procedural SFF drive bays + drive activity strip, perforated bezel (zero vendor logos), right-ear Health LED + blue Identify (UID) LED, high-contrast nameplate + version badge (`STATUS_COLORS.oldVersion` / `STATUS_COLORS.newVersion`), and front pod shelf.
  - Instanced pod rendering (`THREE.InstancedMesh` colored via `WORKLOAD_PALETTE`, expanding capacity automatically if needed) plus pooled parabolic flight-arc trail lines and a labeled `PENDING` holding pad with live unscheduled pod count.
  - Animates all `SimEvent` and `NodeLifecycle` states:
    - Cordon amber hazard-stripe outline + `SchedulingDisabled` tag (idle control-plane nodes with `schedulable: false` and `lifecycle: "ready"` are kept clean).
    - Pod eviction arcs across shelves and to/from the `PENDING` holding area, plus `drain-blocked` pulse highlighting on the blocking workload's pod.
    - Smooth bezel OS write progress bar + `WRITING OS` tag during `updating`.
    - `rebooting` (LEDs and drive lights off + `REBOOTING` tag), `post` (real-time amber blinking Health LED + `POST` tag), `not-ready` (`STARTING` tag), `ready` (green Health LED + brief ready highlight), `node-version` badge transition flash, and `failed` (red outline + pulsing red Health LED + `! FAULT` badge).
  - Speed compression via `setPlaybackSpeed(speed)` so pod flights, progress smoothing, and blink indicators remain readable at `1×`, `10×`, `60×`, and `300×`.
  - Smooth camera transitions for presets (`"room"`, `"control-plane"`, `"workers"`) and `setAutoFollow(on)` tracking the currently updating/faulted node without fighting manual user orbit/zoom.
  - Uses one `DirectionalLight` (1024×1024 shadow map on racks/chassis/floor) plus one `AmbientLight` and procedural Canvas2D textures (zero network requests, zero post-processing).
- **`src/scene/layout.ts` & `src/scene/animation.ts` & `src/scene/textures.ts`**:
  - Modular pure TypeScript layout/framing/speed-scaling math and pod-flight/node-animation state machine separated from Canvas/WebGL for Node-based Vitest unit testing.
- **Unit tests (`src/scene/layout.test.ts`, `src/scene/animation.test.ts`, `src/scene/demoScript.test.ts`)**:
  - 18 scene unit tests (+ 2 existing contract tests = 20 total) covering rack ordering, 1U/2U sizing, pod shelf wrapping, Pending placement, cordon classification, speed compression, flight arc geometry and replacement pairing, `drain-blocked` highlighting, rewind resets, camera presets, and the 60s demo script coverage.
- **Dev-only harness (`scene-demo.html`, `src/scene/demo.ts`, `src/scene/demoScript.ts`)**:
  - Builds a 3 control-plane (`1U`, Rack A) + 6 worker (`2U`, Racks B & C) cluster with 20 pods across 9 workloads and plays a scripted 60-second showcase (at default `60×` sim speed) exercising every lifecycle, flight, Pending queue, version change, and fault state, with `Room` / `Control Plane` / `Workers` presets, `Auto-follow`, `1×`/`10×`/`60×`/`300×` speeds, Pause/Play, Restart, and timeline scrubber.
  - `npm run build` continues to emit only `dist/index.html`.

## How to see it

1. Start the dev server in `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/scene`:
   ```bash
   npm run dev
   ```
2. Open the dev harness URL printed by Vite (default port `5173`):
   `http://localhost:5173/scene-demo.html`
   *(Tested in headless browser at `http://localhost:5179/scene-demo.html` during verification with zero console/WebGL errors.)*

## Open questions

- **Pod identity across evictions**: Does the simulation reuse the same `podId` across `pod-evicted` -> `pod-scheduled` / `pod-pending`, or delete the old `podId` and spawn a replacement `podId`? `SceneAnimationState` currently supports both (pairing same-`workloadId` unmatched evictions in the same event batch with newly scheduled pods), so either simulation style will animate arc flights smoothly.
- **Control-plane workload pods**: Currently `cp-0..cp-2` render empty pod shelves cleanly in case another platform or scenario schedules platform pods onto control-plane nodes. If control-plane racks never host pods, we could optionally hide empty shelves on nodes where `role === "control-plane" && podCount === 0` during integration polish.

## Contract change requests

None. `src/core/contracts.ts` already exposes everything needed by `src/scene/`.
