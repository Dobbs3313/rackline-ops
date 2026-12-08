# Lesson 3: Kubernetes (kubeadm) Upgrade Progress (`agy/k8s`)

Implements Lesson 3 — upgrading an upstream Kubernetes cluster built with `kubeadm` by hand on Ubuntu (`1.36.7 → 1.37.3`) — across the simulation (`src/core/`, `src/platforms/kubernetes/`, `src/lessons/`), platform-neutral terminal overlay UI (`src/ui/`), and platform-neutral 3D scene (`src/scene/`). Zero edits were made to `src/core/contracts.ts`, no runtime dependencies or network calls were added, and Lessons 1 (OpenShift) and 2 (Cloud Foundry) remain intact.

## Done

### 1. Simulation, Lesson Definition & Core Primitives (`src/platforms/kubernetes/`, `src/lessons/`, `src/core/`)
- **Core drain options (`src/core/scheduler.ts`, `src/core/core.test.ts`)**:
  - Added optional `EvictDrainOptions` (`skipWorkloadIds`, `disableEviction`) to `evictDrainablePods`, allowing DaemonSet pods to remain running during drains and `--disable-eviction` to bypass PodDisruptionBudgets, while keeping the existing 5-argument signature 100% backward-compatible for Lessons 1–2.
- **Lesson 3 cluster & metadata (`src/lessons/kubernetes-upgrade/cluster.ts`, `index.ts`)**:
  - Bare-metal 9-node topology on the shared data hall: Rack A `cp-0..cp-2` (1U, stacked etcd behind an API load balancer), Racks B & C `worker-0..worker-5` (2U), Ubuntu with `containerd://2.0.2` and cgroup v2.
  - Workloads: `web-frontend` (3, PDB `minAvailable: 2`), `payments-api` (2, PDB `maxUnavailable: 1`), `orders-api` (3), `catalog` (2), `reports-batch` (2, `emptyDir` scratch volume), `postgres` (1 with PDB `minAvailable: 1` in Scenario 4; 2 in other scenarios), `ingress-nginx` (2), `coredns` (2, with `coredns-0` on `cp-0`), plus DaemonSets (`cni-agent`, `node-exporter`, `kube-proxy`) on all 9 nodes.
  - Editable versions (`1.36.7 → 1.37.3`, verified targets CoreDNS `v1.14.6` / etcd `3.7.0-0`, configurable UNCONFIRMED 1.35/1.36 starting versions) and timings.
  - All 8 scenarios from `docs/lessons/kubernetes-upgrade.md` on hotkeys `1`–`8`.
- **Kubernetes kubeadm engine (`src/platforms/kubernetes/simulation.ts`, `captions.ts`, `outputFormatters.ts`, `index.ts`)**:
  - Full 6-phase manual Ubuntu/apt procedure grounded in `docs/kubernetes-upgrade-facts.md`:
    1. **Pre-checks**: 1.37 release-notes checklist (v1beta3 removed → `kubeadm config migrate`, removed cAdvisor kubelet flags, static Pods cannot reference Secrets/ConfigMaps, kube-proxy `mode: iptables` / ipvs deprecated, cgroup v1 `failCgroupV1: false`, containerd 2.x), `kubeadm certs check-expiration`, `etcdctl snapshot save`, `etcdutl --write-out=table snapshot status snapshot.db`.
    2. **Repo switch**: `pkgs.k8s.io/core:/stable:/v1.37/deb/` in `/etc/apt/sources.list.d/kubernetes.list`, `apt update`, `apt-cache madison kubeadm`.
    3. **First control-plane node (`cp-0`)**: `kubeadm` package unhold/install/hold → `kubeadm version` → `kubeadm upgrade plan` (full component & config tables) → `kubeadm upgrade apply v1.37.3` (preflight, ≤60s health check, image pre-pull, stacked etcd upgraded first with `/etc/kubernetes/tmp/kubeadm-backup-etcd-*` backup, static Pods `kube-apiserver` → `kube-controller-manager` → `kube-scheduler` with `5m0s` wait lines and `/etc/kubernetes/tmp/kubeadm-backup-manifests-*` backups, cert renewal, `[upgrade/addon] Skipping upgrade of addons...`, v1.32+ `[upgrade] SUCCESS!` lines) → drain → `kubelet` + `kubectl` → `systemctl daemon-reload && systemctl restart kubelet` → uncordon.
    4. **Other control-plane nodes (`cp-1`, `cp-2`)**: strictly one at a time (`kubeadm upgrade node`) so 2-of-3 etcd quorum holds; addons (`CoreDNS`, `kube-proxy`) upgrade strictly on the last control-plane node (`cp-2`).
    5. **Workers (`worker-0..worker-5`)**: one at a time (`kubeadm`/`kubectl` → `kubeadm upgrade node` worker output → `kubectl drain` from `cp-0` preserving DaemonSets → `kubelet` → restart kubelet with zero OS reboots/POST → uncordon).
    6. **Verify**: `kubectl get nodes` all `Ready` on `v1.37.3`, plus `/etc/kubernetes/tmp` manual cleanup reminder.
  - All 8 scenarios (Walkthrough + Challenge modes):
    1. Happy path
    2. Forgot the repo switch (`AptPackageUnavailable`)
    3. Trying to skip a minor (`1.35.11 → 1.37.3` refused even with `--force`; exact kubeadm error; step to `1.36.7` first with `--allow-downgrades` and 1.36 defaults)
    4. PDB blocks a drain (`postgres-0` HTTP 429 retries every 5s with exact error wording; compares scaling to 2, relaxing PDB, and `--disable-eviction` which deletes pods directly and costs points)
    5. Drain flags (exact DaemonSet and `emptyDir` refusal messages before passing `--ignore-daemonsets --delete-emptydir-data`)
    6. Control-plane component fails (`cp-0/kube-apiserver` 5m0s timeout + automatic rollback exact error wording; edit `kubeadm-config` ConfigMap and re-run idempotently or recover with `--force`)
    7. Kubelet won't start (removed 1.37 cAdvisor flag on `worker-0`; `systemctl status kubelet` / `journalctl -xeu kubelet`; remove flag and restart)
    8. Wrong order & version traps (worker kubelet before control plane version-skew refusal, pre-release `v1.38.0-rc.0`, skipping etcd backup, forgetting `apt-mark hold`).
  - Emits per-node control-plane components via `ComponentState.group: "node:<cpId>"` (`etcd`, `kube-apiserver`, `kube-controller-manager`, `kube-scheduler`), cluster-wide components in `"Control Plane"` and `"Addons"`, active admin shell focus via `NodeState.activity = "admin shell: <cmd>"`, terminal `LogLine` entries (`kind: "command"` + `shellPrompt`, `kind: "output"`), and `Decision.style: "command"` with harmless variations (e.g. draining `cp-1` or `worker-0` before `kubeadm upgrade node` while staying cordoned).
- **Registry (`src/lessons/index.ts`, `src/lessons/lessons.test.ts`, `src/platforms/cloudfoundry/cloudfoundry.test.ts`)**:
  - Replaced the `"TBD"` coming-soon stub with the live `KUBERNETES_UPGRADE_LESSON` via `kubernetesPlatform`.

### 2. Terminal Overlay UI (`src/ui/`)
- **Terminal-styled operation log** (`src/ui/viewModel.ts`, `src/ui/index.ts`, `src/ui/styles.css`):
  - Generic `hasCommandLogLines` detection renders `kind: "command"` (`shellPrompt` + command text) and `kind: "output"` lines with monospace terminal styling and warning/error highlights.
  - Auto-expands to a scrollable terminal panel whenever command lines are present (respecting manual `L`/button toggles), while preserving the compact log layout for Lesson 2 (Cloud Foundry).
- **Command-picker dialog (`Decision.style === "command"`)**:
  - Monospace terminal-framed picker displaying `decision.shellPrompt`, supporting mouse click, `ArrowUp`/`ArrowDown` + `Enter`, and `1`–`5` quick-pick keys without colliding with global scenario hotkeys while visible.
  - Vertically contained inside `.hud-center` with internal scroll (`overflow-y: auto`) so 3–5 multi-line options never overlap `.hud-top-bar` or `.op-log-panel` at `1920x1080` or `1600x900`.
- **Per-node control-plane component view**:
  - `partitionComponents` generically attaches `group: "node:<nodeId>"` entries to each node row in the right panel (expanded sub-rows + compact summary) and excludes them from the left panel (`Control Plane` / `Addons` only).
  - `normalizeVersion` + `extractTargetVersion` (`Target: <ver>`) evaluate independent component versions (e.g., etcd `3.7.0-0`, CoreDNS `v1.14.6`) accurately without hard-coding platform IDs.
  - Fixed right-panel `.node-table` (`table-layout: fixed`, wrapping `.node-submeta`) so the `VERSION` column fits cleanly without horizontal clipping at `1600x900`.

### 3. Platform-Neutral 3D Scene (`src/scene/`)
- **Active admin-shell node highlight** (`src/scene/layout.ts`, `animation.ts`, `textures.ts`, `sceneController.ts`):
  - Bare-metal servers (`!node.hostServerId`) with non-steady `NodeState.activity` (even while `lifecycle === "ready"`) display an unmistakable pulsing cyan beacon frame, subtle cyan chassis glow, pulsing UID LED, cyan shelf edge accent, hover activity readout, and floating `>_ <node> · <activity>` badge.
  - `pickAutoFollowNodeId` prioritizes active-focus nodes, and `getDefaultSafeInsets(_, hasCommandLog)` reserves bottom clearance for the expanded terminal HUD at both `1920x1080` and `1600x900` without altering Lessons 1–2.
- **Version badges, DaemonSets & non-rebooting updates**:
  - Normalized optional leading `v` in `isNodeNewVersion`; kept pre-drain `updating` workers with `schedulable: true` uncordoned; switched the `updating` bezel tag to `"UPDATING"` when `activity`/command logs are present (preserving `"WRITING OS"` in Lesson 1).
  - DaemonSet pods stay anchored on draining shelves while evicted pods arc-fly, and `updating → not-ready → ready` animates cleanly with zero reboot/POST steps.

## How to See It

- **Dev server**:
  ```bash
  npm run dev
  ```
- **Single-file offline build**:
  ```bash
  npm run typecheck && npm test && npm run build && npm run check:offline
  ```
  Then open `dist/index.html` directly via `file://` (fully self-contained, zero network calls).
- **Playing Lesson 3**:
  - On the title screen, select **Kubernetes (kubeadm) Upgrade**, pick any of the **8 scenarios** (`1`–`8`), and launch **Walkthrough** (auto-typed commands, `Space` play/pause, `→` next step, `1×`/`10×`/`60×`/`300×` speed, `R` restart, `A` auto-follow, `C` captions, `L` terminal log, `[`/`]` left/right panels, `F` fullscreen) or **Challenge** (`ArrowUp`/`ArrowDown` + `Enter`, `1`–`5`, or click to pick terminal commands).

## Verification

- **Unit & Integration Tests (`npm run typecheck && npm test`)**:
  - `tsc --noEmit`: passed.
  - `vitest run`: **11/11 test files, 110/110 tests passed** (10 Kubernetes tests covering all 8 scenarios + walkthrough/challenge + facts invariants, 12 core tests, 3 lesson registry tests, 17 OpenShift tests, 12 Cloud Foundry tests, 31 scene tests, 23 UI tests, 2 contract tests).
- **Offline Build (`npm run build && npm run check:offline`)**:
  - Emits single-file `dist/index.html` (~983 KiB), verified zero external URLs.
- **Facts Audit (`facts-verifier`)**:
  - Full line-by-line audit of `src/platforms/kubernetes/*`, `src/lessons/kubernetes-upgrade/*`, `src/lessons/index.ts`, and `src/core/scheduler.ts` against `docs/kubernetes-upgrade-facts.md` and `docs/lessons/kubernetes-upgrade.md`.
  - 5 initial findings (Scenario 7 generic cAdvisor flag / non-destructive config edit, Scenario 6 in-cluster `kubeadm-config` ConfigMap edit, Scenario 3 configurable 1.35/1.36 etcd & CoreDNS defaults + `--allow-downgrades`, worker `ssh cp-0` prompt qualification + keeping early-drained nodes cordoned, `--disable-eviction` `pod/<id> deleted` wording + emptyDir check) were fixed and re-verified with **zero open findings**.
- **Real Chrome Play-Testing (`play-tester`)**:
  - Verified `file:///.../dist/index.html` in Chrome at **1920x1080** and **1600x900** with **zero console errors** and **zero uncaught page errors**.
  - 2 CSS layout issues caught on the first pass (`.decision-dialog-command` vertical overflow at 1080p/900p and expanded right-panel `VERSION` column clipping at 900p) were fixed and re-verified clean on both viewports.
  - Verified Title screen, Lesson 3 Walkthrough to 100%, Lesson 3 Challenge across all 8 scenarios (mouse, arrows+Enter, `1`–`5` non-collision, error logging, Debrief), and Lessons 1 & 2 full happy-path regressions.

### Screenshots (`docs/screenshots/k8s/`)
1. `docs/screenshots/k8s/01-title-screen-1920x1080.png`
2. `docs/screenshots/k8s/02-k8s-walkthrough-cp0-apply-1920x1080.png`
3. `docs/screenshots/k8s/03-k8s-walkthrough-cp1-mixed-versions-1920x1080.png`
4. `docs/screenshots/k8s/04-k8s-walkthrough-cp-1600x900.png`
5. `docs/screenshots/k8s/05-k8s-walkthrough-worker-drain-1920x1080.png`
6. `docs/screenshots/k8s/06-k8s-walkthrough-complete-1920x1080.png`
7. `docs/screenshots/k8s/07-k8s-challenge-command-picker-1920x1080.png`
8. `docs/screenshots/k8s/08-k8s-challenge-command-picker-1600x900.png`
9. `docs/screenshots/k8s/09-k8s-challenge-pdb-scenario-1920x1080.png`
10. `docs/screenshots/k8s/10-k8s-challenge-wrong-cmd-error-1920x1080.png`
11. `docs/screenshots/k8s/11-k8s-challenge-debrief-1920x1080.png`
12. `docs/screenshots/k8s/12-regression-openshift-1920x1080.png`
13. `docs/screenshots/k8s/13-regression-cloudfoundry-1920x1080.png`

## Open Questions

1. **UNCONFIRMED starting CoreDNS & etcd versions (`TODO(facts)` in `src/lessons/kubernetes-upgrade/cluster.ts`)**:
   - `docs/kubernetes-upgrade-facts.md` verifies the `1.37.3` target versions (`CoreDNS v1.14.6`, `etcd 3.7.0-0`), while the starting `1.36.7` (and Scenario 3 `1.35.11`) CoreDNS/etcd versions are marked UNCONFIRMED. They are kept configurable in `KUBERNETES_LESSON_VERSIONS` (`3.6.0-0` / `v1.13.1` for 1.36; `3.5.21-0` / `v1.12.1` for 1.35) and never asserted as verified facts in captions.
2. **Lesson timing defaults (`TODO(facts)` in `src/lessons/kubernetes-upgrade/cluster.ts`)**:
   - Step durations follow the documented bounds (`5m0s` static-Pod timeout, `≤60s` health-check Job, `5s` PDB drain retry interval) with configurable lesson defaults for apt/upgrade/restart steps.

## Contract Change Requests

None required — `src/core/contracts.ts` was NOT modified. Per-node control-plane components (`ComponentState.group: "node:<nodeId>"`), independent component targets (`ComponentState.message: "Target: <ver>"`), and active admin-shell focus (`NodeState.activity: "admin shell: <cmd>"`) all worked cleanly through the existing platform-neutral contract. Optional future ergonomics (e.g., an explicit `ComponentState.nodeId?: Id` or `ComponentState.targetVersion?: string`) can be considered if additional platforms need per-node component metadata.
