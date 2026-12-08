# OpenShift 4.22 disaster recovery (etcd) — verified facts (source of truth for lesson 4)

Checked 2026-12-07 against `openshift/openshift-docs` branch `enterprise-4.22` (the newest; the
published 4.22 "Control plane backup and restore" page matches it), `openshift/cluster-etcd-operator`
`release-4.22` (the backup/restore scripts, alert rules, operator conditions), `openshift/runbooks`,
and `openshift/oc` `release-4.22`. **The recovery procedures were rewritten in 4.18**; anything
describing the ≤4.17 flow (stopping all static pods, CSR approval loops, OVN cleanup, forced
rollouts of every component) is out of date and must not appear. Items marked UNCONFIRMED must
not be stated as fact.

Lesson cluster: 3 control-plane nodes (cp-0..cp-2, stacked etcd) + 6 workers on bare metal,
**installer-provisioned with BMC access (HPE iLO 6, Redfish)**, OpenShift 4.22.24, etcd 3.6.x.

## Backing up etcd

- Needs `cluster-admin`; check for a proxy first: `oc get proxy cluster -o yaml`.
- ```
  oc debug --as-root node/<control_plane_node>
  sh-4.4# chroot /host
  sh-4.4# /usr/local/bin/cluster-backup.sh /home/core/assets/backup
  ```
  (with a cluster-wide proxy, export HTTP_PROXY / HTTPS_PROXY / NO_PROXY first)
- **Only back up from a single control-plane host** — "Do not take a backup from each control
  plane host in the cluster."
- Produces `snapshot_<YYYY-MM-DD_HHMMSS>.db` (validity checked by the script) and
  `static_kuberesources_<YYYY-MM-DD_HHMMSS>.tar.gz` (static pod resources; holds the encryption keys
  if etcd encryption is on — store it separately from the snapshot, but it's required to restore).
- Output (docs example): `found latest kube-apiserver: /etc/kubernetes/static-pod-resources/kube-apiserver-pod-<N>`
  (same for kube-controller-manager, kube-scheduler, etcd), etcdctl/snapshot log lines,
  `Snapshot saved at /home/core/assets/backup/snapshot_<ts>.db`, a JSON line with
  hash/revision/totalKey/totalSize, and
  `snapshot db and kube resources are successfully saved to /home/core/assets/backup`.
- The script **aborts if kube-apiserver, kube-controller-manager, kube-scheduler or etcd is
  Progressing**: `Currently the <op> operator is progressing. A reliable backup requires that a rollout is not in progress.  Aborting!`
  (`--force` bypasses it and marks files `__POSSIBLY_DIRTY__`). On a bad snapshot:
  `Backup integrity verification failed. Backup appears corrupted. Aborting!`
- Guidance: back up regularly (no interval given — don't invent one), **before every update**, in
  non-peak hours ("The etcd snapshot has a high I/O cost"), store "in a secure location, ideally
  outside the OpenShift environment".
- **Don't back up in the first 24 h after install** (backup would contain expired certificates).
- **A restore needs a backup from the same z-stream** (e.g. 4.22.24 needs a 4.22.24 backup).
- **Automated backups (`EtcdBackup`, recurring `Backup` CR) are Technology Preview in 4.22**:
  enabling them needs the `TechPreviewNoUpgrade` feature set, which "prevents minor version
  updates", "cannot be disabled", and "Do not enable this feature set on production clusters."

## Replacing one unhealthy member (quorum intact: 2 of 3)

1. Identify: `oc get etcd -o=jsonpath='{range .items[0].status.conditions[?(@.type=="EtcdMembersAvailable")]}{.message}{"\n"}{end}'`
   → e.g. `2 of 3 members are available, cp-1 is unhealthy`. Decide the case: machine/node
   stopped or unreachable (`oc get nodes -l node-role.kubernetes.io/master | grep "NotReady"`),
   or etcd pod crashlooping (`oc -n openshift-etcd get pods -l k8s-app=etcd`). If the node will be
   back soon, no replacement is needed (the operator resyncs).
2. Take a backup first. "Do not power on other control plane nodes until the unhealthy etcd
   member replacement is complete." With 2 members etcd can't tolerate another failure.
3. Remove the member: `oc -n openshift-etcd get pods -l k8s-app=etcd -o wide`,
   `oc rsh -n openshift-etcd <etcd pod on a healthy node>`, `etcdctl member list -w table`,
   `etcdctl member remove <member_id>`, list again. (`etcdctl endpoint health` keeps showing the
   removed member until the replacement joins.)
4. Turn off the quorum guard:
   `oc patch etcd/cluster --type=merge -p '{"spec": {"unsupportedConfigOverrides": {"useUnsupportedUnsafeNonHANonProductionUnstableEtcd": true}}}'`
   (the cluster "might be unreachable for a short period").
5. Delete the old secrets: `etcd-peer-<node>`, `etcd-serving-<node>`, `etcd-serving-metrics-<node>`
   in `openshift-etcd`.
6. **Bare metal, installer-provisioned:** `oc get clusteroperator baremetal`;
   `oc delete bmh <host> -n openshift-machine-api`; `oc delete machine -n openshift-machine-api <machine>`
   (if it hangs, remove the machine finalizer with `oc edit` in a second terminal — don't Ctrl+C);
   recreate the BMC Secret and `BareMetalHost` (`bmc.address: redfish://<ilo-ip>/redfish/v1/Systems/1`
   or `redfish-virtualmedia://…`, `bootMACAddress`, `bootMode: UEFI`, `externallyProvisioned: false`,
   `online: true`, `userData: master-user-data-managed`); watch `oc get bmh`, `oc get machines`,
   `oc get nodes`. **No control plane machine set on bare metal.** Whether a Machine is created
   automatically after deleting it is contradictory in the docs (UNCONFIRMED) — show "the node is
   re-provisioned and rejoins" without claiming who creates the Machine. Gen11 Redfish virtual
   media needs **iLO 6 firmware 1.57 or later**.
7. Turn the quorum guard back on: `oc patch etcd/cluster --type=merge -p '{"spec": {"unsupportedConfigOverrides": null}}'`.
8. Verify: etcd pods `5/5` (etcd, etcdctl, etcd-metrics, etcd-readyz, etcd-rev); if only two pods,
   `oc patch etcd cluster -p='{"spec": {"forceRedeploymentReason": "recovery-'"$( date --rfc-3339=ns )"'"}}' --type=merge`
   (reason must be unique); `etcdctl member list -w table` shows exactly 3;
   `etcdctl endpoint health --cluster`; `NodeInstallerProgressing` = `AllNodesAtLatestRevision`.
- Crashlooping variant: on that node move `/etc/kubernetes/manifests/etcd-pod.yaml` to
  `/var/lib/etcd-backup/` and `/var/lib/etcd/` to `/tmp`, then remove the member, quorum guard,
  secrets as above.

## Quorum loss (2 of 3 control-plane nodes lost) — two documented paths (both new in 4.18)

"Disaster recovery requires you to have at least one healthy control plane host."

**A. Quorum restoration** — when "quorum loss leaves the API read-only" (runbook wording for
etcdInsufficientMembers: the APIs "reject read and write requests" — say "the API stops
accepting changes"). "Creates a new single-member etcd cluster from the local data directory on
the recovery host. **No prior backup is required.**" Risk: data loss if the recovery host didn't
have everything replicated. Must not be used to shrink the control plane.
1. SSH to the recovery host: `sudo -E /usr/local/bin/quorum-restore.sh` (it stops etcd and starts
   it with `--force-new-cluster`, keeping the data dir). "After a few minutes" …
2. Check: `sudo crictl ps --name '^etcd$'`
3. Re-create the lost control-plane nodes (never the recovery host) — bare metal IPI: the
   bare-metal control-plane replacement above.
4. `oc adm wait-for-stable-cluster` ("up to 15 minutes"); if stuck, the `forceRedeploymentReason` patch.

**B. Restoring to an earlier cluster state** — when the majority of control-plane hosts and quorum
are lost, or "An administrator has deleted something critical". **Last resort**: "a destructive
and destabilizing action"; it "takes a cluster back in time" and clients see "a conflicting,
parallel history"; in extreme cases the cluster may "lose track of persistent volumes, delete
critical workloads that no longer exist, reimage machines, and rewrite CA bundles with expired
certificates". **PV contents are never in the snapshot** — app data must be restored separately.
Requirements: snapshot and static resources **from the same backup**, same z-stream, a
certificate-based kubeconfig, control-plane hosts reachable.
1. Pick a recovery host; open SSH sessions to every control-plane host.
2. Stop etcd on enough hosts that the rest can't form quorum (2 of 3):
   `sudo -E /usr/local/bin/disable-etcd.sh` (moves `etcd-pod.yaml` aside; doesn't touch `/var/lib/etcd`).
3. Copy the backup directory to `/home/core/` on the recovery host.
4. `sudo -E /usr/local/bin/cluster-restore.sh /home/core/<etcd-backup-directory>` — moves
   `/var/lib/etcd/member` to `/var/lib/etcd-backup/`, extracts the static pod resources, restores
   the snapshot as a single-member cluster (`etcdutl snapshot restore … --mark-compacted --bump-revision …`),
   starts etcd, and prints a `SNAPSHOT RESTORE COMPLETED` banner with next steps.
5. When the API answers: turn off the quorum guard (patch above).
6. `oc adm wait-for-stable-cluster` ("up to 15 minutes"; waits until every ClusterOperator is
   Available=True, Progressing=False, Degraded=False for a 5-minute stable period; prints
   `All clusteroperators are stable`).
7. Turn the quorum guard back on; if stuck, the `forceRedeploymentReason` patch.
- Anything created after the backup is gone (implied by "back in time"; no explicit sentence —
  phrase it as "the cluster's API objects return to the backup's moment").
- Doc defect: the live 4.22 page says "If you cannot retrieve data using the Kubernetes API
  server, then etcd is available…" — inverted; the 4.18–4.21 wording is "If you are able to
  retrieve data… etcd is available and you should not restore". Teach the correct meaning.
- Rehearsal procedure exists (`disable-etcd.sh`, `rm -rf /var/lib/etcd`,
  `systemctl disable kubelet.service --now` on non-recovery nodes; restore; re-enable kubelet).

## Alerts and conditions

| Signal | Severity / for | Meaning |
|---|---|---|
| `etcdMembersDown` | critical, 20m | members down; 1 of 3 down still makes progress |
| `etcdNoLeader` | critical, 1m | no leader; API can't process reads or writes |
| `etcdInsufficientMembers` | critical, 3m | majority unavailable; API rejects reads and writes |
| `KubeAPIDown` | critical, >15m | |
| `KubeNodeNotReady` / `KubeNodeUnreachable` | warning, 15m | |
| `ClusterOperatorDown` / `ClusterOperatorDegraded` | critical 10m / warning 30m | |

etcd operator conditions: `EtcdMembersDegraded` (reason `UnhealthyMembers`, message like
"2 of 3 members are available, cp-1 is unhealthy"), `EtcdMembersAvailable` (`EtcdQuorate` or
`NoQuorum`), `NodeInstallerProgressing` = `AllNodesAtLatestRevision`. Whether alerts are delivered
while quorum is lost is UNCONFIRMED — show them as "would fire" in captions.

## Durations

Backup: seconds to a minute (docs example: 114 MB snapshot in ~1.6 s). Quorum restore: "a few
minutes". Control-plane recovery after either restore: "up to 15 minutes". New bare-metal machine:
"a few minutes" plus server POST (lesson setting, ~12 min as in lesson 1).
`wait-for-stable-cluster`: 5 min stable period, 1 h timeout.

## Verified script and command output (checked 2026-12-07 during lesson 4 review)

From `openshift/cluster-etcd-operator` `release-4.22` `bindata/etcd/{disable-etcd.sh,quorum-restore.sh,cluster-restore.sh,etcd-common-tools}`
and `openshift/oc` `release-4.22` `pkg/cli/admin/waitforstable/command.go`:
- Stopping the etcd static pod (all three scripts): `...stopping etcd-pod.yaml`, then for each of
  `etcd`, `etcdctl`, `etcd-metrics`, `etcd-readyz`, `etcd-rev`: `Waiting for container <name> to stop`,
  dots while waiting, `complete`. The manifest goes to the manifests-stopped folder.
- `disable-etcd.sh` prints only that. `quorum-restore.sh` adds `starting restore-etcd static pod`.
- `cluster-restore.sh`: `etcdutl snapshot status <snapshot> -w json` output (or
  `Backup integrity verification failed. Backup appears corrupted. Aborting!`), the stop lines,
  `Moving etcd data-dir /var/lib/etcd/member to /var/lib/etcd-backup`, `starting restore-etcd static pod`,
  then the `SNAPSHOT RESTORE COMPLETED` banner (verbatim in `etcd-common-tools`
  `print_restore_completion_message`: NEXT STEPS 1–3 with `oc adm wait-for-stable-cluster  # OR oc get co/etcd -w`,
  the `forceRedeploymentReason` patch with `tnf-restore-$(date +%s)`, and the manual static-pod restart).
- `oc adm wait-for-stable-cluster` polls every 10 s, needs 5 min stable: `clusteroperators/<name> is <reason> at <RFC3339>`,
  `… became <reason> at …`, `… is still <reason> after <dur>`, `… stabilized at <RFC3339> after <dur>`,
  `All clusteroperators became stable at <RFC3339>`, `All clusteroperators are still stable after <dur>`,
  `All clusteroperators are stable`. `<reason>` is `unavailable`, `progressing`, `degraded` joined with ` and `.
- Not verified, so shown only as `#` comments in the game: what `oc` prints when quorum is lost, and
  the STATUS of a NotReady node's etcd pod row.
