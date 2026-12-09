# Lesson 11: Keys to the cluster — Kubernetes access, credentials and certificates — design

Source of truth: `docs/kubernetes-access-facts.md` (RBAC and `kubectl auth`, Forbidden/Unauthorized/TLS errors,
`kubeadm certs` and `kubeadm kubeconfig user`, ServiceAccount tokens, audit logging and every quoted string), plus
`docs/kubernetes-upgrade-facts.md` and `docs/kubernetes-capacity-facts.md` for the cluster, the terminal style and the
shared `kubectl get` formats. Builds on lessons 3 and 10 (Kubernetes module, cluster, terminal/command picker) and
lesson 7's rack network gear.

## What the learner walks away knowing

1. **Least privilege with RBAC.** Give a team a namespaced RoleBinding to a built-in role (`edit`, `view`), not a
   ClusterRoleBinding to `cluster-admin`, and never the shared `admin.conf`. Check access with `kubectl auth whoami`
   and `kubectl auth can-i … --as`. Read a `Forbidden` error to find the exact verb, resource, API group and namespace
   that are missing, and grant only that.
2. **kubeadm certificates expire after one year.** `kubeadm certs check-expiration` shows them. kubeadm renews them on
   every upgrade, so a cluster that isn't upgraded within a year breaks. Renew with `kubeadm certs renew all` on
   **every** control-plane node, then restart the control-plane static Pods there, one node at a time, and refresh your
   own kubeconfig copy.
3. **What expiry looks like.** kubectl fails TLS verification, and the controllers and scheduler stop. Running containers
   keep serving, but nothing reconciles. `--insecure-skip-tls-verify` doesn't help because your client certificate
   has expired too. The fix happens on the control-plane nodes over SSH.
4. **Client certificates can't be revoked.** Kubernetes has no user objects to delete, and a leaked certificate works
   until it expires. Contain a leak by removing the bindings that give its user and groups power. Re-issue access under
   **new** names with short lifetimes, and never re-bind the leaked user or group names before the leaked certificate
   expires. For people, the long-term answer is an OIDC identity provider.
5. **ServiceAccount tokens.** A legacy Secret-based token never expires, and deleting its Secret kills it at once.
   Prefer short-lived tokens (`kubectl create token --duration`). Rotating the cluster's ServiceAccount signing key
   would break every Pod's token, which is far too much for one leak.
6. **Turn on the audit log before you need it.** kubeadm doesn't enable API auditing, so after a leak you can't say
   what was done. Add an audit policy and log through the `ClusterConfiguration` (so the next upgrade keeps it), then
   roll it out one API server at a time. Log Secrets at `Metadata` level only.
7. **`super-admin.conf`** (group `system:masters`) bypasses RBAC entirely. Keep it offline for emergencies only.
   Leaked, it can only be neutralized by rotating the CA.

## Catalog

- `platform: "Kubernetes"`, `activity: "security"`. The activity is new; the contract adds it with a temporary art
  fallback. The artist gives it its own motif: a key card and a padlocked API gateway in front of the racks, with a
  certificate ribbon and no text.
- Level `Intermediate`, ~12 minutes.
- Skills: RBAC, kubectl auth, Certificates, kubeadm certs, ServiceAccount tokens, Audit logging, Incident response.
- Objectives come from "What the learner walks away knowing".

## Foundation

Lesson 10's cluster after the sale weekend:
- Kubernetes **v1.37.3** on Ubuntu with containerd 2.x and stacked etcd. The API sits behind a load balancer at
  `api.cluster.example:6443`.
- `cp-0..cp-2` in Rack A; `worker-0..2` in Rack B; `worker-3..6` in Rack C, with **worker-6 joined**. Lesson 7's
  leaf/mgmt/spine/router gear.
- Workloads and namespaces as in lesson 10 (`shop`, `reports`, `media`, `data`, `ingress-nginx`), with capacity
  healthy (no Pending Pods).

New in this lesson (facts §9 has the settings):
- **Namespace `ci`** with ServiceAccount `deployer`. The CI system outside the cluster deploys into `shop` with it,
  using an old manually created **legacy token Secret** `deployer-token`.
- **People.** The platform team (you) still uses a copy of **`admin.conf`** as `~/.kube/config` on cp-0. Teams have
  nothing yet.
- **Certificates.** All control-plane leaf certificates were last renewed by the `kubeadm upgrade` to v1.37.3, node by
  node about 25 minutes apart, so cp-0, cp-1 and cp-2 expire at slightly different times. The CAs were created at
  install and have years left.
- **`super-admin.conf`** exists only on cp-0 (the `kubeadm init` node).
- **No API audit logging** (kubeadm default).
- Clock: each scenario sets its own date relative to the certificates' expiry (facts §9). Show dates where the real
  output shows dates, and ages elsewhere.

## Simulation

- **Identities and credentials:**
  - Every credential the lesson knows has an id, a kind (client certificate in a kubeconfig, legacy SA token, bound SA
    token, `super-admin.conf`), a user name, groups, an expiry, and a state: active, leaked, expired, dead or
    powerless.
  - Client certificates: user = CN, groups = O. They can't be revoked; they die only at expiry.
  - Legacy tokens die about 10 s after their Secret is deleted. Bound tokens die at expiry or when their
    ServiceAccount or bound object is deleted (facts §5).
- **Authentication, then authorization**, for every API request the lesson makes:
  - TLS first: the server certificate is expired → the client fails with the facts' TLS error, and nothing reaches the
    server.
  - Then the client certificate or token: expired, unknown or dead → `401` → kubectl prints the facts' Unauthorized
    line.
  - Then RBAC: the union of the user's and groups' bindings, plus the defaults every authenticated user gets
    (facts §2) → allowed, or `403` with the exact Forbidden message (facts §3).
  - `system:masters` bypasses RBAC.
- **RBAC model:** Roles/ClusterRoles (built-ins `cluster-admin`, `admin`, `edit`, `view` with the facts' summaries,
  plus lesson roles) and RoleBindings/ClusterRoleBindings with subjects (User, Group, ServiceAccount).
  `kubectl auth can-i` answers from the same model.
- **Background traffic:** a gentle stream of allowed requests (controllers, CI deploys, kubelets) for the scene's
  request animation. Attacker requests come in from the internet edge (the network rack's routers) when a leaked
  credential is in play: an allowed `list secrets` is bad, a `403` is a contained leak, and a `401` is a dead credential.
- **Control-plane certificates:**
  - Per control-plane node, the kubeadm set (facts §4, dates in §9). Each has a file expiry and the expiry of the copy the running
    component loaded.
  - `kubeadm certs renew all` updates the files; the running components keep the old ones until their static Pod
    restarts.
  - At the **loaded** expiry:
    - that node's API server serving certificate fails TLS for clients;
    - controller-manager and scheduler get `401` and stop reconciling or scheduling;
    - workloads keep running, but nothing self-heals (a Pod that crashes is restarted by its kubelet; a deleted Pod is
      not replaced).
  - The load balancer keeps sending traffic to every node.
- **Static Pod restarts:** the docs' method. Move the manifest out of `/etc/kubernetes/manifests`, wait ~20 s
  (`fileCheckFrequency`), and move it back. That component on that node is down meanwhile.
  - Doing all three nodes at once takes all API servers down, and losing two of three etcd members loses quorum.
    That's an outage and a mistake.
- **Audit:** off by default. Once enabled on a node's API server (facts §7), that node writes JSON lines per request at
  the policy's level.
  - The UI shows the latest lines. Before enabling, "what did the leaked credential do?" has no answer, and the
    debrief says so.
  - An API server started with a missing policy file fails to start (facts §7.3 error) and is down until fixed.
- **Hands-on terminal:**
  - Commands are typed on `admin@cp-0:~$` (also `cp-1`, `cp-2` over SSH) in lesson 3 style.
  - Every non-comment output line is verbatim from the facts files, or built from their exact formats with lesson
    values.
  - Long waits (static Pod restart, TLS timeouts) fast-forward with a `#` comment.

## Scenarios (keys 1–8)

1. **A new team, the least access.**
   - The reports team's new lead, `dana`, asks for "admin like you".
   - First, `kubectl auth whoami`: you are `kubernetes-admin` in group `kubeadm:cluster-admins`. Caption: this is the
     shared `admin.conf` — keep it for break-glass.
   - Grant edit in `reports` only:
     `kubectl create rolebinding reports-team-edit --clusterrole=edit --group=reports-team -n reports`.
   - Issue dana a personal kubeconfig on cp-0. First save the cluster's ClusterConfiguration so the kubeconfig points
     at `controlPlaneEndpoint`
     (`kubectl get cm kubeadm-config -n kube-system -o=jsonpath="{.data.ClusterConfiguration}" > cluster-config.yaml`),
     then run
     `sudo kubeadm kubeconfig user --config cluster-config.yaml --client-name=dana --org=reports-team --validity-period=720h > dana.conf`
     (no output).
   - Verify with `kubectl auth can-i create deployments -n reports --as=dana --as-group=reports-team` → `yes`, and
     `… get secrets -n shop …` → `no`.
   - Traps:
     - `kubectl create clusterrolebinding reports-admin --clusterrole=cluster-admin --group=reports-team` works, but
       it's a mistake: the whole cluster.
     - Copying `admin.conf` to dana is a mistake: shared and unrevocable.
     - A ClusterRoleBinding to `admin` is a mistake: every namespace.
     - A 10-year `--validity-period` is a mistake. kubeadm prints its own warning line (facts §4.5).
2. **Forbidden.**
   - The CI pipeline's deploy step (`kubectl set image deployment/orders-api … -n shop`) fails.
     - The ServiceAccount only has `view` in `shop`, through the RoleBinding `ci-view`.
     - The build log shows the facts' `failed to patch image update to pod template: … cannot patch resource
       "deployments" in API group "apps" in the namespace "shop"` line (facts §3).
   - Optional check: `kubectl get rolebindings -n shop -o wide`.
   - Read it, then
     `kubectl create role deployer --verb=get,list,watch,patch --resource=deployments.apps -n shop` and
     `kubectl create rolebinding ci-deployer --role=deployer --serviceaccount=ci:deployer -n shop`.
   - Verify with `kubectl auth can-i patch deployments.apps -n shop --as=system:serviceaccount:ci:deployer` → `yes`.
     The next deploy succeeds (`deployment.apps/orders-api image updated`).
   - Traps (all mistakes): bind `cluster-admin` to the ServiceAccount, use `--verb='*' --resource='*'`, or bind `edit`
     cluster-wide. The `edit` role also reads Secrets and can run Pods as any ServiceAccount in the namespace
     (facts §2).
3. **The certificates expire in 30 days.**
   - A planned renewal. An alert reads "Control-plane certificates expire in 30 days".
   - On cp-0, `sudo kubeadm certs check-expiration` shows the facts §4.2 table with `29d` left (the CAs have years).
     cp-1 and cp-2 show `!MISSING! super-admin.conf`, because only the init node has it. A caption explains why that
     row is fine.
   - Fix, per node, one node at a time (cp-0, then cp-1, then cp-2):
     1. `sudo kubeadm certs renew all` prints the facts' lines.
     2. Restart the static Pods: move the four manifests out, wait ~20 s, move them back (one picker step shows the
        `mv` commands and a `#` comment for the wait).
     3. `sudo kubeadm certs check-expiration` → `364d`.
   - On cp-0, also refresh your copy: `sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config` (+ `chown`).
   - Traps:
     - Renew only cp-0. cp-1/cp-2 then expire on schedule: a time-skip shows the outage on those two API servers.
     - Skip the restarts. The files are new, but the running components still use the old certificates, and the
       time-skip shows them expiring.
     - Restart the static Pods on all three nodes at once: API down and etcd quorum lost for ~20–40 s. Mistake.
   - Debrief: upgrading at least once a year renews them automatically.
4. **They already expired.**
   - In this scenario's timeline, nobody acted. It's 09:00 on the morning after expiry.
   - `kubectl get nodes` → the facts' TLS error ("certificate has expired or is not yet valid").
   - In the scene, all three API servers show red certificate rings. Workloads still serve, but a crashed node's Pods
     are not rescheduled.
   - Fix over SSH on each control-plane node, one at a time:
     - `sudo kubeadm certs check-expiration` shows the cause-less "Falling back to default configuration" line and
       `<invalid>` (facts §4.2);
     - `sudo kubeadm certs renew all`;
     - restart the static Pods;
     - then refresh `~/.kube/config`.
   - `kubectl get nodes` works again; the controllers catch up.
   - Traps:
     - `kubectl --insecure-skip-tls-verify get nodes`: still fails, because your `admin.conf` client certificate has
       expired too (facts §3: `error: You must be logged in to the server (the server has asked for the client to
       provide credentials)`).
     - Reboot cp-0: changes nothing.
     - `sudo kubeadm reset` on a control-plane node: destroys that member. A major mistake that costs a lot of score.
5. **A personal kubeconfig leaked.**
   - `dana.conf` (scenario 1's: user `dana`, group `reports-team`, valid 30 days) was attached to a public support
     ticket.
   - Find its reach with targeted checks:
     - `kubectl auth can-i get secrets -n reports --as=dana --as-group=reports-team` → `yes`. `edit` reads Secrets, so
       the attacker can read the reports team's database password.
     - `kubectl auth can-i list pods -n shop --as=dana --as-group=reports-team` → `no`.
   - Contain: `kubectl delete rolebinding reports-team-edit -n reports`. The leaked certificate is now powerless (the
     attacker's requests turn into `403`s in the scene). The team is locked out for a few minutes; that's fine and
     expected.
   - Re-issue under new names with short lifetimes:
     - `sudo kubeadm kubeconfig user --config cluster-config.yaml --client-name=dana-2 --org=reports-devs --validity-period=24h > dana-2.conf`;
     - `kubectl create rolebinding reports-devs-edit --clusterrole=edit --group=reports-devs -n reports`.
   - Then try to find what the leaked credential did: there is no audit log (leads to scenario 7).
   - Traps:
     - `kubectl delete user dana`: the facts' error, because there are no user objects.
     - Re-issue dana with the same name and group. That re-arms the leaked certificate as soon as the binding returns:
       a mistake.
     - `sudo kubeadm certs renew all` renews the control-plane certificates, not dana's. It has no effect and wastes
       time.
     - Rotate the CA now: allowed as a planned follow-up and noted in the debrief, but not an incident response.
6. **A CI token in the build log.**
   - A public build log printed the `ci/deployer` legacy token.
   - In the scene, attacker requests with it start arriving from the internet edge, and the token can `patch`
     Deployments in `shop` (scenario 2's Role).
   - Find it: `kubectl get secrets -n ci` (type `kubernetes.io/service-account-token`), then
     `kubectl describe secret deployer-token -n ci` (facts §5.3 lines, including the last-used label). A caption
     notes that describe prints the token in clear, so never paste that output into tickets.
   - Kill it: `kubectl delete secret deployer-token -n ci`. The attacker's requests turn into `401`s.
   - Move CI to short-lived tokens: `kubectl create token deployer -n ci --duration=1h` per pipeline run (the picker
     shows the output shape).
   - Traps:
     - Delete the CI runner Pod: does nothing.
     - Delete and recreate the ServiceAccount: works, but heavier than needed. Neutral, with a note.
     - Rotate the cluster's ServiceAccount signing key (`sa.key`): breaks every Pod's token cluster-wide. A major
       mistake.
     - Remove the RoleBinding only: CI breaks too, and the token stays alive for any future grant.
7. **Turn on the audit log.**
   - After two leaks, the security team asks "what did they do?" Nobody can tell: no audit log.
   - Enable it the kubeadm way (facts §7):
     1. Write the audit policy to `/etc/kubernetes/audit-policy.yaml` on each control-plane node. Picker step: the
        facts' minimal policy with Secrets at `Metadata`.
     2. Add `audit-policy-file`, `audit-log-path` and the `audit-log-max*` flags plus `extraVolumes` for the policy
        and log directory to `apiServer` in the `kubeadm-config` ConfigMap (`kubectl edit cm -n kube-system
        kubeadm-config`).
     3. Save the updated config (`kubectl get cm kubeadm-config … > cluster-config.yaml`). Then, on each node in turn,
        regenerate the API server manifest:
        `sudo kubeadm init phase control-plane apiserver --config cluster-config.yaml`, which prints the facts §7.2
        lines. The kubelet restarts that API server.
     4. Wait until it's back, and check the log:
        run `kubectl get pods -n shop`, then
        `sudo grep '"username":"kubernetes-admin"' /var/log/kubernetes/audit/audit.log | tail -n 1` shows the facts
        §7.4 line.
   - Traps:
     - Edit only the manifest files: works today, but the next `kubeadm upgrade` regenerates the manifests from the
       `ClusterConfiguration` and auditing silently disappears. Shown by a time-skip "after the next upgrade".
     - `RequestResponse` for everything: logs Secret contents. Mistake.
     - Apply to all three at once: if the policy file is missing on a node, that API server fails to start (facts §7.3
       error). With all three at once, the API is down.
     - Skip the hostPath volume: the API server can't read the policy and fails to start (same error).
8. **Challenge — incident night.** One long run:
   - the CI token leaks (scenario 6) while the pipeline is mid-deploy;
   - the security team's report names ClusterRoleBinding `contractor-admin`.
     `kubectl get clusterrolebinding contractor-admin -o wide` shows it binds the departed contractor's user
     `contractor-ops` to `cluster-admin`. Remove it: that certificate is valid for months and can't be revoked;
   - cp-2's certificates expire in 3 days (it was renewed late; renew it);
   - and auditing is off.
   - Diagnose with the terminal; keep `shop` deploying and the API up.

## Visuals

- **Keyring tray.** Each credential is a key card hovering over the control-plane rack, with:
  - the identity's color, and its user and groups (short);
  - an expiry ring;
  - a type icon: certificate, token, or crown for `system:masters`;
  - state: a red `LEAKED` tag, a grey strike for dead or expired, a hollow outline for powerless (it authenticates, but
    has no bindings).
- **Reach overlay.** Hover or select a key card to tint the Pods and namespaces it can change: one namespace for
  `edit`, the whole room for `cluster-admin`. Unbound means nothing lights.
- **API requests as packets.** They travel from their source (the network rack's routers for outside callers, worker
  nodes for kubelets and Pods) to the API load balancer and on to a control-plane node:
  - green: allowed;
  - amber bounce with `403`: Forbidden;
  - grey fizzle with `401`: Unauthorized;
  - red spark at the client: TLS failed.
  - Keep it sparse and readable at 60x (sample, don't draw every request).
- **Certificate rings on control-plane servers.** A ring per node shows days left:
  - green > 30 days, amber ≤ 30, red when expired;
  - a small "restart needed" badge while the files are newer than what's loaded;
  - static Pod restarts blink that node's component LEDs.
  - Expired API server: the node's links to the load balancer turn red. Expired controllers: a "paused" icon over the
    workers.
- **Audit strip.** When auditing is on, a thin scrolling strip of recent audit lines (user, verb, resource, code) under
  the control-plane rack. Off shows an empty, dashed strip labelled "audit log off". Must work in every RoomStyle.

## UI

- **Access panel** (platform-neutral, from the snapshot):
  - credentials (kind, user, groups, expires, state);
  - bindings (scope = namespace or cluster, role, subjects), with risky ones flagged (cluster-admin, wildcards,
    `system:masters`);
  - control-plane certificates per node (from `snapshot.certificates`: name, expires, loaded expiry, restart needed);
  - audit status per API server, with the latest lines.
- Terminal reuse for every scenario (lesson 3's command picker, `Decision.style: "command"`).
- Glossary pop-outs: authentication, authorization, RBAC, Role/ClusterRole, RoleBinding, ServiceAccount, bound token,
  client certificate, CA, `system:masters`, static Pod, audit policy.

## Scoring

- Availability (SLO) for `shop` and `payments-api` as before. A new **control-plane availability** objective: time
  the API answered.
- **Exposure:** time a leaked credential still had power. Contain fast.
- Mistakes:
  - cluster-admin or cluster-wide grants for a team or CI, and wildcards;
  - handing out `admin.conf`;
  - long certificate validity;
  - re-arming leaked names;
  - restarting all static Pods at once, and `kubeadm reset`;
  - rotating `sa.key` for one leak;
  - manifest-only audit edits, and `RequestResponse` for Secrets.
- A correct run must be able to score 100: unavoidable seconds (one API server restarting while the others serve, the
  team locked out for a few minutes during containment) don't cost points.
- Debrief:
  - who could do what before and after;
  - the exposure window per leak;
  - certificate expiry per node at the end;
  - whether auditing is on and persisted in the `ClusterConfiguration`;
  - the follow-ups: OIDC for people, upgrades at least yearly, CA rotation if a `system:masters` credential ever leaks.
