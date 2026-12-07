# Lesson 3: Upgrading a kubeadm cluster by hand (Ubuntu) — design

Source of truth for platform behavior: `docs/kubernetes-upgrade-facts.md`. This file decides what
the lesson shows; it never overrides the facts file.

## Who it's for and what they should walk away knowing

Admins who run upstream Kubernetes built with kubeadm on Ubuntu. After the lesson they can:

1. Run a minor upgrade in the documented order: back up etcd → switch the apt repo → first
   control-plane node (`kubeadm` package, `upgrade plan`, `upgrade apply`, drain, kubelet +
   kubectl, restart, uncordon) → the other control-plane nodes (`upgrade node`) → workers one at
   a time.
2. Explain why that order is forced: kubelet never newer than the apiserver; apiservers within one
   minor; no skipping minors; addons wait for the last control-plane node.
3. Explain what `kubeadm upgrade apply` does underneath (etcd first, then apiserver,
   controller-manager, scheduler as static Pods; backups in `/etc/kubernetes/tmp`; automatic
   rollback; certificate renewal) and that the upgrade itself needs no reboot.
4. Recognise and fix the real errors: wrong repo, minor skip, drain blocked by a PDB, DaemonSet /
   emptyDir drain errors, a control-plane component that doesn't come back, a kubelet that won't
   start.

## The cluster (lesson config, `src/lessons/kubernetes-upgrade/`)

Bare metal on the same data hall as lesson 1: Rack A `cp-0..cp-2` (1U, stacked etcd, behind an
API load balancer — mention it in captions; no new hardware needed), Racks B and C
`worker-0..worker-5` (2U). Ubuntu, containerd 2.x (so no RuntimeConfig warning in the happy
path), cgroup v2.

Workloads (reuse lesson 1's style): `web-frontend` 3 (PDB minAvailable 2), `payments-api` 2
(PDB maxUnavailable 1), `orders-api` 3, `catalog` 2, `reports-batch` 2 (emptyDir scratch volume),
`postgres` 1 (PDB minAvailable 1, the blocker in scenario 4), `ingress-nginx` 2, plus DaemonSets
(CNI agent, node exporter) on every node, CoreDNS 2 replicas and kube-proxy as a DaemonSet.

Versions 1.36.7 → 1.37.3 (CoreDNS/etcd current versions from config, targets v1.14.6 / 3.7.0-0).

## The terminal is the star

Every step is a **command typed on a specific node**, shown in a terminal panel (the existing
operation log) with a prompt like `admin@cp-0:~$`, followed by realistic output from the facts
file (`kubeadm upgrade plan` table, `[upgrade/staticpods]` lines, the success message, drain
errors). The node the admin is "on" is highlighted in the 3D scene (NodeState.activity, e.g.
"admin shell: kubeadm upgrade apply").

- **Walkthrough mode:** commands type themselves; the presenter steps through them.
- **Challenge mode:** at each step the learner picks the next command from a terminal-style list
  (3–5 options, contract `Decision.style: "command"`), including tempting wrong ones. Harmless
  variations (e.g. draining before `kubeadm upgrade node`) are allowed without penalty; real
  mistakes get the real error and cost points.

## Phases (timeline)

1. **Pre-checks** — release-notes checklist for 1.37 (v1beta3 kubeadm config removed → `kubeadm
   config migrate`; cAdvisor kubelet flags removed; cgroup v1; containerd 2.x), `kubeadm certs
   check-expiration`, etcd snapshot + `etcdutl snapshot status`.
2. **Repo switch** (show it per node as it's reached, or all at once — both valid).
3. **First control plane (cp-0)** — kubeadm package → `kubeadm version` → `upgrade plan` (table)
   → `upgrade apply v1.37.3` (preflight, health checks, image pull, etcd backup + upgrade,
   apiserver, controller-manager, scheduler — each with the wait lines; addons skipped with the
   real message; SUCCESS lines) → drain → kubelet/kubectl → restart → uncordon.
4. **cp-1, cp-2** — `upgrade node`; on cp-2 the addons (CoreDNS, kube-proxy) upgrade.
   Captions: etcd quorum 2 of 3 holds; apiservers within one minor while mixed.
5. **Workers** — one at a time: packages → `upgrade node` (worker messages) → drain (pods move,
   DaemonSet pods stay) → kubelet → restart → uncordon.
6. **Verify** — `kubectl get nodes` all Ready on v1.37.3; reminder to clean up
   `/etc/kubernetes/tmp`.

## Scenarios

1. **Happy path.**
2. **Forgot the repo switch** — `apt-cache madison kubeadm` shows only 1.36.x and the install
   can't find 1.37.3; fix: point `kubernetes.list` at `v1.37`, `apt update`, retry.
3. **Trying to skip a minor** — a cluster on 1.35.11 targeting 1.37.3: kubeadm refuses with the
   exact "too high; kubeadm can upgrade only 1 minor version at a time" error (`--force` doesn't
   help); the right path is 1.36 first.
4. **PDB blocks a drain** — postgres (1 replica, minAvailable 1) on a worker: the exact
   `error when evicting … (will retry after 5s): Cannot evict pod as it would violate the pod's
   disruption budget.` repeating; fixes: scale postgres to 2 (best), temporarily relax the PDB
   (brief outage), or `--disable-eviction` (bypasses the PDB: outage, mistake).
5. **Drain flags** — draining without `--ignore-daemonsets` and with the emptyDir pod present:
   the two exact errors, then the right flags.
6. **A control-plane component doesn't come back** — during `upgrade apply`, the new
   kube-apiserver static Pod never becomes ready (cause: a custom apiserver flag no longer
   valid — keep the cause generic): wait up to 5m0s, automatic rollback with the exact
   "couldn't upgrade control plane. kubeadm has tried to recover everything into the earlier
   state" error; fix the config and re-run (idempotent).
7. **Kubelet won't start** — after upgrading a worker's kubelet it fails (a removed cAdvisor flag
   still set in its config): node NotReady; `systemctl status kubelet` / `journalctl -xeu
   kubelet`; remove the flag, restart.
8. **Wrong order** (challenge-focused) — trying to upgrade a worker's kubelet before the control
   plane (kubelet newer than apiserver: refused/explained), trying 1.38.0-rc (pre-release, no
   pkgs.k8s.io v1.38 repo yet), starting without an etcd snapshot (allowed, mistake).

## Challenge scoring

Same system as lessons 1–2: app availability vs SLO, total time, mistakes; debrief cites the
facts file. Extra mistakes for this lesson: wrong command order that would violate version skew,
`--disable-eviction`, skipping the etcd snapshot, forgetting `apt-mark hold` (note: unattended
upgrades could later bump the packages — mild).

## Scene and UI

- Reuse lesson 1's bare-metal scene. Highlight the node the admin is working on.
- Version badges per node show the **kubelet** version; control-plane nodes also show their
  static-Pod component versions in the right panel (apiserver / controller-manager / scheduler /
  etcd per node), so the mixed state during the upgrade is visible.
- Left panel: components = kube-apiserver, kube-controller-manager, kube-scheduler, etcd,
  CoreDNS, kube-proxy with versions (like the `upgrade plan` table).
- Terminal panel = the operation log, styled as a terminal with per-node prompts; larger by
  default in this lesson.
