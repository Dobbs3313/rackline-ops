# Kubernetes (kubeadm) upgrade — verified facts (source of truth for lesson 3)

Checked 2026-12-07 against kubernetes.io (source: `kubernetes/website` main@1a529eb, whose upgrade
page covers 1.36 → 1.37), kubeadm/kubectl code at `kubernetes/kubernetes` tag v1.37.3, the
changelogs, the release schedule data, and the live pkgs.k8s.io repos. **This lesson uses Ubuntu
(apt) only.** Where docs and code disagree, the lesson follows the **code** (noted below).
Items marked UNCONFIRMED must not be stated as fact in captions.

## Versions

| Minor | Released | Latest patch | End of life |
|---|---|---|---|
| 1.37 | 2026-08-26 | **1.37.3** (2026-11-25) | 2027-10-28 |
| 1.36 | 2026-04-22 | **1.36.7** (2026-11-25) | 2027-06-28 |
| 1.35 | 2025-12-17 | 1.35.11 | 2027-02-28 |

- `dl.k8s.io/release/stable.txt` = v1.37.3. 1.34 and 1.33 are end of life.
- **1.38 is not released**: v1.38.0-rc.0 published 2026-12-04, GA planned 2026-12-16; the
  pkgs.k8s.io v1.38 repo doesn't exist yet. Treat any 1.38 choice as "pre-release, not for
  production".
- Three minors are supported at a time, ~14 months each; about three minors a year.
- **Default lesson: 1.36.7 → 1.37.3** (both exist in pkgs.k8s.io; v1.37 repo has kubeadm
  1.37.0-1.1 … 1.37.3-1.1).

## Version rules

- **No skipping minors.** kubeadm refuses, even with `--force`:
  `Specified version to upgrade to "<v>" is too high; kubeadm can upgrade only 1 minor version at a time`.
  1.35 → 1.37 means 1.35 → 1.36 → 1.37, with a repo switch each time.
- Upgrading to a minor higher than the installed kubeadm is a fatal error (upgrade kubeadm
  first). Exact wording not verified — describe it, don't quote it.
- kubeadm manages control planes at its own version or one minor older.
- **kubelet must never be newer than kube-apiserver**; it may be up to 3 minors older. So the
  control plane is upgraded before any kubelet, and a worker can't go first.
- kube-proxy: not newer than kube-apiserver. kubectl: within ±1 minor of kube-apiserver.
- **HA:** while control-plane nodes are mixed, apiservers must be within one minor of each other.

## Before starting (pre-checks to show)

- Read the release notes; static-Pod control plane with stacked etcd; swap disabled.
- **Back up etcd first** ("Before you start an upgrade, back up your etcd cluster first"):
  ```
  ETCDCTL_API=3 etcdctl --endpoints=https://127.0.0.1:2379 \
    --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt \
    --key=/etc/kubernetes/pki/etcd/server.key snapshot save <backup-file>
  ```
  (cert paths are kubeadm's etcd manifest paths; the docs say take them from the etcd Pod.)
  Verify with `etcdutl --write-out=table snapshot status snapshot.db`.
- `kubeadm certs check-expiration` (tables: CERTIFICATE / EXPIRES / RESIDUAL TIME / CERTIFICATE
  AUTHORITY / EXTERNALLY MANAGED, then the CA table). Client certs expire after **1 year**, CAs
  after 10; upgrading renews them (see Certificates).
- **Things to handle before going to 1.37** (from the 1.37 changelog):
  - kubeadm **removed the v1beta3 config API** → migrate with `kubeadm config migrate` (v1beta4
    is current).
  - Deprecated cAdvisor kubelet flags removed — **the kubelet fails to start if any are set**.
  - Static Pods can no longer reference Secrets or ConfigMaps.
  - kubeadm sets kube-proxy `mode: iptables` when empty; ipvs mode is deprecated.
  - cgroup v1: the kubelet won't start on cgroup v1 unless `failCgroupV1: false` (short-term).
  - containerd 1.7 lacks the CRI `RuntimeConfig` RPC: kubeadm 1.37 preflight **warns**
    ("Falling back to using cgroupDriver from kubelet config will be removed in 1.38"); nodes must
    move to containerd 2.x before 1.38.

## The procedure (Ubuntu/apt, as documented; `x` = patch, here 1.37.3)

**On every node, before upgrading its packages — switch the repo to the new minor**
(`/etc/apt/sources.list.d/kubernetes.list`):
```
deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.37/deb/ /
```
Then `sudo apt update` and `sudo apt-cache madison kubeadm` to see the available versions. (The
legacy apt.kubernetes.io repo is frozen.) Without the switch, the 1.37 packages simply aren't
there (apt can't find that version — describe it, don't quote apt).

**First control-plane node (cp-0, has `/etc/kubernetes/admin.conf`)** — control-plane nodes one at
a time:
1. `sudo apt-mark unhold kubeadm && sudo apt-get update && sudo apt-get install -y kubeadm='1.37.3-*' && sudo apt-mark hold kubeadm`
2. `kubeadm version`
3. `sudo kubeadm upgrade plan`
4. `sudo kubeadm upgrade apply v1.37.3` (asks `[upgrade] Are you sure you want to proceed? [y/N]:` unless `-y`)
5. Upgrade the CNI plugin per its provider (only here, if the CNI isn't a DaemonSet).
6. `kubectl drain cp-0 --ignore-daemonsets` (documented order: **after** `upgrade apply`)
7. `sudo apt-mark unhold kubelet kubectl && sudo apt-get update && sudo apt-get install -y kubelet='1.37.3-*' kubectl='1.37.3-*' && sudo apt-mark hold kubelet kubectl`
8. `sudo systemctl daemon-reload` then `sudo systemctl restart kubelet`
9. `kubectl uncordon cp-0`

**Other control-plane nodes (cp-1, cp-2):** same, but `sudo kubeadm upgrade node` instead of
`apply`; no `upgrade plan`, no CNI step.

**Workers — one or a few at a time, keeping enough capacity:**
1. switch the repo
2. `sudo apt-mark unhold kubeadm kubectl && sudo apt-get update && sudo apt-get install -y kubeadm='1.37.3-*' kubectl='1.37.3-*' && sudo apt-mark hold kubeadm kubectl`
3. `sudo kubeadm upgrade node`
4. `kubectl drain <node> --ignore-daemonsets` (from a control-plane node)
5. `sudo apt-mark unhold kubelet && sudo apt-get update && sudo apt-get install -y kubelet='1.37.3-*' && sudo apt-mark hold kubelet`
6. `sudo systemctl daemon-reload` and `sudo systemctl restart kubelet`
7. `kubectl uncordon <node>`

**Verify:** `kubectl get nodes` — all Ready on v1.37.3. If a kubelet doesn't come back:
`systemctl status kubelet`, `journalctl -xeu kubelet`.

- The procedure upgrades only kubeadm/kubelet/kubectl: **no containerd, kernel or OS step, no
  reboot** — only the kubelet restart. "All containers are restarted after upgrade, because the
  container spec hash value is changed." Workloads aren't otherwise touched.

## `kubeadm upgrade plan` output (format from the code/unit test; no doc sample)

Prints `[preflight] Running pre-flight checks.`, `[upgrade] Running cluster health checks`,
`[upgrade] Fetching available versions to upgrade to`, then `[upgrade/versions] Cluster version:`,
`kubeadm version:`, `Target version:`, `Latest version in the v1.N series:`; then:
```
Components that must be upgraded manually after you have upgraded the control plane with 'kubeadm upgrade apply':
COMPONENT   NODE      CURRENT   TARGET
kubelet     <node>    v1.36.7   v1.37.3        (one row per node: 9 rows here)

Upgrade to the latest stable version:

COMPONENT                 NODE      CURRENT   TARGET
kube-apiserver            cp-0      v1.36.7   v1.37.3   (one row per control-plane node)
kube-controller-manager   ...
kube-scheduler            ...
kube-proxy                          v1.36.7   v1.37.3
CoreDNS                             <current>  v1.14.6
etcd                      cp-0      <current>  3.7.0-0

You can now apply the upgrade by executing the following command:

	kubeadm upgrade apply v1.37.3
```
then the component-config table (API GROUP / CURRENT VERSION / PREFERRED VERSION / MANUAL UPGRADE
REQUIRED). The current CoreDNS/etcd versions of a 1.36 cluster are UNCONFIRMED (keep in config).

## What `kubeadm upgrade apply` does (v1.37.3 code)

1. **preflight**: root, system verification, container runtime version (containerd 1.7 warning
   above), CoreDNS migration checks; **cluster health**: a test Job (≤60 s), **control-plane**
   nodes Ready (docs say "all nodes" — the code checks control-plane only), static Pod manifests
   present; version policy; image pre-pull ("This might take a minute or two…").
2. **control-plane**: new manifests in `/etc/kubernetes/tmp/kubeadm-upgraded-manifests*`.
   **etcd first** (stacked, `--etcd-upgrade` default true): health check → copy the data dir to
   `/etc/kubernetes/tmp/kubeadm-backup-etcd-<date>-<time>` → upgrade etcd → wait for the cluster
   (10 × 15 s). Then **kube-apiserver, kube-controller-manager, kube-scheduler**. For each: renew
   its certificates, move the old manifest to `/etc/kubernetes/tmp/kubeadm-backup-manifests-<date>-<time>/`,
   put the new one in `/etc/kubernetes/manifests`, print
   `[upgrade/staticpods] Waiting for the kubelet to restart the component` and
   `This can take up to 5m0s`, wait (default timeout 5m).
   **On failure** it puts back everything it swapped in this run (etcd data only if etcd failed):
   `couldn't upgrade control plane. kubeadm has tried to recover everything into the earlier state. Errors faced: …`
   (etcd path: `[upgrade/etcd] Rolling back etcd data`, `[upgrade/etcd] Etcd was rolled back and is now available`).
3. Renews `admin.conf` (and `super-admin.conf`); points this node's kubelet at its local apiserver.
4. Uploads the new ClusterConfiguration and kubelet config (old kubelet config backed up to
   `/etc/kubernetes/tmp/kubeadm-kubelet-config-<ts>/`), bootstrap-token RBAC.
5. **Addons (CoreDNS, kube-proxy) only after all control-plane instances are upgraded** — so on
   cp-0 it prints
   `[upgrade/addon] Skipping upgrade of addons because control plane instances [...] have not been upgraded`,
   and they're upgraded during `kubeadm upgrade node` on the **last** control-plane node.
6. Success (v1.32+ code; the docs still show older text — use this):
   ```
   [upgrade] SUCCESS! A control plane node of your cluster was upgraded to "v1.37.3".
   [upgrade] Now please proceed with upgrading the rest of the nodes by following the right order.
   ```
- `kubeadm upgrade node` on a control-plane node: same static-Pod routine (etcd, components, cert
  renewal) without the cluster health check; prints
  `[upgrade/control-plane] The control plane instance for this node was successfully upgraded!`.
- `kubeadm upgrade node` on a worker: updates the kubelet config only; prints
  `[upgrade/preflight] Skipping prepull. Not a control plane node.`,
  `[upgrade/control-plane] Skipping phase. Not a control plane node.`,
  `[upgrade/kubelet-config] The kubelet configuration for this node was successfully upgraded!`.

## etcd and quorum

- 3 stacked members: majority 2, tolerates 1 failure. Control-plane nodes go one at a time, so
  quorum holds; a second control-plane outage during that window would lose quorum (inference —
  phrase as "would risk").
- Static Pods (etcd, apiserver…) are never evicted by a drain; they keep running on a drained
  control-plane node.
- In-flight requests can stall while etcd restarts; the docs' workaround before upgrading a
  control-plane node: `killall -s SIGTERM kube-apiserver`, `sleep 20`, then `kubeadm upgrade …`.

## Draining (exact messages)

- `kubectl drain <node> --ignore-daemonsets`; the docs say you **must** drain for a minor kubelet
  upgrade, control-plane nodes included (they may run CoreDNS).
- Without `--ignore-daemonsets`:
  `cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): <ns/pod,…>`
- Pods with emptyDir:
  `cannot delete Pods with local storage (use --delete-emptydir-data to override): …`
- Unmanaged Pods: `cannot delete Pods that declare no controller (use --force to override): …`
- **PDB blocks an eviction** (API returns 429; kubectl retries every 5 s; `--timeout` default is
  infinite):
  `error when evicting pods/"<pod>" -n "<ns>" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`
- With `--timeout`: `error when evicting pods/"<pod>" -n "<ns>": global timeout reached: <dur>`
- `--disable-eviction` deletes instead of evicting and **bypasses PDBs** ("use with caution").
- Docs recommend `unhealthyPodEvictionPolicy: AlwaysAllow` so not-Ready Pods don't block drains.

## Certificates

- `kubeadm upgrade apply`/`node` **renew** kubeadm-managed certificates on that control-plane node
  by default (`--certificate-renewal=false` opts out); skipped for a component whose manifest
  didn't change; workers renew nothing (kubelet.conf rotates itself).
- Clusters not upgraded within a year need `kubeadm certs renew all` on every control-plane node
  plus a restart of the control-plane static Pods (move each manifest out of
  `/etc/kubernetes/manifests`, wait ~20 s, move it back).

## Failure recovery

- Automatic rollback of the static Pod manifests (above).
- "If `kubeadm upgrade` fails and does not roll back, for example because of an unexpected
  shutdown during execution, you can run `kubeadm upgrade` again. This command is idempotent…"
- "To recover from a bad state, you can also run `sudo kubeadm upgrade apply --force` without
  changing the version that your cluster is running."
- Manual restore from `/etc/kubernetes/tmp/kubeadm-backup-manifests-*` and
  `kubeadm-backup-etcd-*`; `/etc/kubernetes/tmp` must be cleaned up by hand afterwards.
- **Kubelet won't start after the upgrade:** check `systemctl status kubelet` /
  `journalctl -xeu kubelet`; known 1.37 causes: removed cAdvisor flags set, cgroup v1 host. The
  previous kubelet config is in `/etc/kubernetes/tmp/kubeadm-kubelet-config-<ts>/`.
- Node lost mid-upgrade: no upgrade-specific procedure (UNCONFIRMED); general path is
  `kubectl drain <node> --delete-emptydir-data --force --ignore-daemonsets`, `kubeadm reset`,
  `kubectl delete node <node>`, rejoin.

## Timings (lesson settings; the docs give none)

- Documented bounds: per static-Pod component wait up to 5 min; etcd availability check up to
  ~2.5 min; health-check Job ≤60 s; image pull "a minute or two"; kubelet re-reads manifests
  every ~20 s; drain retries every 5 s.
- Lesson defaults (UNCONFIRMED, keep in config): apt step ~1 min, `upgrade apply` ~8 min,
  `upgrade node` on a control-plane node ~5 min, on a worker ~30 s, kubelet restart ~30 s,
  drain depends on pods (~1–2 min).

## Verified output lines (kubeadm/kubelet v1.37.3 source, checked 2026-12-07 during lesson 3 review)

From `cmd/kubeadm/app/phases/upgrade/staticpods.go`, `cmd/kubeadm/app/cmd/phases/upgrade/{apply,node}/controlplane.go`,
`phases/upgrade/postupgrade.go`, `phases/addons/{dns,proxy}`, `util/apiclient/wait.go`, `cmd/kubelet/app/server.go`:
- `[upgrade/control-plane] Upgrading your static Pod-hosted control plane to version "v1.37.3" (timeout: 5m0s)...` (apply)
- `[upgrade/control-plane] Upgrading your Static Pod-hosted control plane instance to version "v1.37.3"...` (node)
- `[upgrade/staticpods] Writing new Static Pod manifests to "/etc/kubernetes/tmp/kubeadm-upgraded-manifests<digits>"`
- Per component (etcd first): `[upgrade/staticpods] Preparing for "<component>" upgrade`,
  `[upgrade/staticpods] Moving new manifest to "/etc/kubernetes/manifests/<component>.yaml" and backing up old manifest to "/etc/kubernetes/tmp/kubeadm-backup-manifests-<ts>/<component>.yaml"`,
  the two waiting lines, then `[upgrade/staticpods] Component "<component>" upgraded successfully!`;
  after etcd: `[upgrade/etcd] Waiting for etcd to become available`. The etcd data-dir backup path is
  only logged at verbosity 2 (not shown by default).
- The control-plane success line prints before the addon phase; addons print
  `[addons] Applied essential addon: CoreDNS` / `[addons] Applied essential addon: kube-proxy` (no version).
- `[upgrade] Backing up kubelet config file to /etc/kubernetes/tmp/kubeadm-kubelet-config-<ts>/config.yaml`
- A static Pod wait timing out returns `context deadline exceeded`, so the rollback error reads
  `couldn't upgrade control plane. kubeadm has tried to recover everything into the earlier state. Errors faced: context deadline exceeded`.
- `systemctl restart` prints nothing; `kubectl edit` prints `configmap/<name> edited`.
- `kubectl drain` reports every blocking filter at once (DaemonSet and local-storage errors together).
- CHANGELOG-1.37 (PR #139870): the kubelet no longer accepts these cAdvisor flags and fails to start
  if any are set (only `--housekeeping-interval` is kept): `--application-metrics-count-limit`,
  `--boot-id-file`, `--container-hints`, `--containerd`, `--containerd-namespace`,
  `--enable-load-reader`, `--event-storage-age-limit`, `--event-storage-event-limit`,
  `--global-housekeeping-interval`, `--log-cadvisor-usage`, `--machine-id-file`,
  `--storage-driver-{user,password,host,db,table,secure,buffer-duration}`. The kubelet then logs
  `"command failed" err="failed to parse kubelet flag: unknown flag: --<flag>"`.
