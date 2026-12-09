# Kubernetes access, credentials and certificates — keys to the cluster — verified facts
(source of truth for lesson 11; builds on `docs/kubernetes-upgrade-facts.md` and `docs/kubernetes-capacity-facts.md`)

Checked 2026-12-09 against (pinned):
- **[K8S]** `kubernetes/kubernetes` tag **v1.37.3** @ `f81a9c5f9591`:
  - `cmd/kubeadm` (certs, kubeconfig, upgrade, phases);
  - kubectl auth/create/delete/describe/get/set/edit and `cmd/util/helpers.go`;
  - apiserver authentication, authorization and audit;
  - the RBAC authorizer and bootstrap policy;
  - `pkg/serviceaccount`, `pkg/printers`, `apimachinery` duration/errors.
- Kubernetes v1.37.3 builds with **Go 1.26.11**; Go's TLS/x509 strings were checked in that release.
- **[DOCS]** `kubernetes/website` main @ `91e8a7cbcdcc` (2026-12-08):
  - authentication, rbac, service-accounts-admin, configure-service-account;
  - rbac-good-practices, hardening-guide/authentication-mechanisms;
  - kubeadm-certs, kubeadm-reconfigure, control-plane-flags, implementation-details, setup/best-practices/certificates;
  - tls/certificate-rotation, tls/manual-rotation-of-ca-certificates;
  - debug-cluster/audit.

Where docs samples and code disagree (the check-expiration sample, `delete` lines, describe annotations), the lesson
follows the **code**. Every filled-in table below was produced by running the cited format strings with Go's
`text/tabwriter` and `encoding/json` using the same settings; the swarm must build its output the same way.

Labels:
- **UNCONFIRMED** = never shown as fact.
- **[derived]** = follows from the code or docs but isn't stated anywhere. Fine to simulate; captions say "about".

Terminal lines that aren't real output are `#` comments.

---

## 1. Who the API server thinks you are (authentication)

- "_Kubernetes does not have objects which represent normal user accounts._ Normal users cannot be added to a cluster
  through an API call." [DOCS authentication]
- "any user that presents a valid certificate signed by the cluster's certificate authority (CA) is considered
  authenticated. In this configuration, Kubernetes determines the username from the common name field in the 'subject'
  of the cert" [DOCS authentication]. Groups come from the certificate's organization (O) fields.
- "If you attempt to authenticate and it succeeds, the API server automatically marks that you are a member of the
  special group `system:authenticated`." [DOCS]
- **No revocation:** "Kubernetes v1.37 does not support certificate _revocation_. Any certificate that is issued remains
  valid until it expires." [DOCS authentication, the docs render `{{< skew currentVersion >}}`]
- Client certificates for people [DOCS hardening-guide/authentication-mechanisms]. Quote at most one of these bullets
  per caption:
  - "Client certificates cannot be individually revoked. Once compromised, a certificate can be used by an attacker
    until it expires. To mitigate this risk, it is recommended to configure short lifetimes for user authentication
    credentials created using client certificates."
  - "If a certificate needs to be invalidated, the certificate authority must be re-keyed, which can introduce
    availability risks to the cluster."
  - "Group data is embedded in the `O` value of the client certificate, which means the user's group memberships cannot
    be changed for the lifetime of the certificate."
  - "For production clusters with multiple users directly accessing the Kubernetes API, it is recommended to use
    external authentication sources such as OIDC."
- ServiceAccounts: username `system:serviceaccount:<namespace>:<name>`; groups, in this order:
  `system:serviceaccounts`, `system:serviceaccounts:<namespace>`, `system:authenticated` [K8S serviceaccount/util.go,
  group adder]. "`system:serviceaccount:` (singular) is the prefix for service account usernames." [DOCS rbac]
- An **expired client certificate** is not treated as anonymous: the request fails with **401** [K8S union
  `NewFailOnError`]. The API server logs `"Unable to authenticate the request"` [K8S filters/authentication.go:76].

### `kubectl auth whoami` [K8S kubectl cmd/auth/whoami.go]
- Header `ATTRIBUTE` / `VALUE`. Rows appear only when their value is non-empty, in this order: `Username`, `UID`,
  `Groups` (Go `%v` → `[a b c]`), then one `Extra: <key>` row per key, sorted.
- Client-certificate users always get the `Extra: authentication.kubernetes.io/credential-id` row
  (`X509SHA256=<64 hex>`). Tokens from `kubectl create token` get `JTI=<uuid>`.
- Tabwriter: minwidth 6, tabwidth 4, padding 3.

For `admin.conf` (hash = obviously fake hex):
```
ATTRIBUTE                                           VALUE
Username                                            kubernetes-admin
Groups                                              [kubeadm:cluster-admins system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [X509SHA256=0f3a5c7e9b1d2f4a6c8e0b2d4f6a8c0e1f3b5d7a9c1e3f5b7d9a1c3e5f7b9d1a]
```

### kubeadm's kubeconfig identities [K8S phases/kubeconfig/kubeconfig.go; DOCS kubeadm-certs, implementation-details]
| File in `/etc/kubernetes` | CN (user) | O (groups) | Context | On which control-plane nodes |
|---|---|---|---|---|
| `admin.conf` | `kubernetes-admin` | `kubeadm:cluster-admins` | `kubernetes-admin@kubernetes` | all |
| `super-admin.conf` | `kubernetes-super-admin` | `system:masters` | `kubernetes-super-admin@kubernetes` | **only the `kubeadm init` node** |
| `controller-manager.conf` | `system:kube-controller-manager` | none | … | all |
| `scheduler.conf` | `system:kube-scheduler` | none | … | all |
| `kubelet.conf` | `system:node:<node>` | `system:nodes` | … | all (rotated by the kubelet) |

- The `kubeadm:cluster-admins` group "is bound to the `cluster-admin` ClusterRole" by the ClusterRoleBinding
  `kubeadm:cluster-admins`, which `kubeadm init` creates. `kubeadm upgrade` doesn't recreate it [K8S: only `init.go`
  calls `EnsureAdminClusterRoleBinding`].
- "`system:masters` is a break-glass, super user group that bypasses the authorization layer (for example, RBAC)."
  [DOCS kubeadm-certs]
- "The `super-admin.conf` file must be stored in a safe location and should not be shared with additional users."
  [DOCS implementation-details]
- "Avoid sharing the `super-admin.conf` or `admin.conf` files. Instead, create least privileged access even for people
  who work as administrators and use that least privilege alternative for anything other than break-glass (emergency)
  access." [DOCS kubeadm-certs, warning]
- Members of `system:masters` bypass "all RBAC rights checks and will always have unrestricted superuser access, which
  cannot be revoked by removing RoleBindings or ClusterRoleBindings." [DOCS rbac-good-practices]
- **[derived]** So a leaked `super-admin.conf` can only be neutralized by rotating the CA (§4.9). A leaked `admin.conf`
  loses its power if the `kubeadm:cluster-admins` binding is removed — but every kubeadm command on the control-plane
  nodes uses `admin.conf` too, so the lesson treats `admin.conf` as break-glass and never hands it out.

---

## 2. RBAC (authorization)

- Bindings grant a Role or ClusterRole to subjects (`User`, `Group`, `ServiceAccount`):
  - a **RoleBinding** grants inside one namespace;
  - a **ClusterRoleBinding** grants cluster-wide.
- "Permissions are purely additive (there are no "deny" rules)." [DOCS rbac]

**Built-in user-facing ClusterRoles** [DOCS rbac "User-facing roles"]:
- `cluster-admin`: "Allows super-user access to perform any action on any resource. When used in a
  **ClusterRoleBinding**, it gives full control over every resource in the cluster and in all namespaces."
- `admin`: "Allows admin access, intended to be granted within a namespace using a **RoleBinding**."
- `edit`:
  - "Allows read/write access to most objects in a namespace. This role does not allow viewing or modifying roles or
    role bindings."
  - "However, this role allows accessing Secrets and running Pods as any ServiceAccount in the namespace, so it can be
    used to gain the API access levels of any ServiceAccount in the namespace."
- `view`: "Allows read-only access to see most objects in a namespace. It does not allow viewing roles or role bindings.
  This role does not allow viewing Secrets".

**Every authenticated user also gets** these bindings to the `system:authenticated` group [DOCS rbac; K8S bootstrap
policy]:
- `system:basic-user`: create `selfsubjectaccessreviews` / `selfsubjectrulesreviews` / `selfsubjectreviews`, so
  `whoami` and `can-i` work for everyone;
- `system:discovery`: get `/api`, `/apis`, `/healthz`, `/version`, `/openapi`, …;
- `system:public-info-viewer`.
- **[derived]** "Powerless" in the lesson means only these.

Default ClusterRoles/Bindings carry the label `kubernetes.io/bootstrapping=rbac-defaults` [DOCS].

**Good practices** [DOCS rbac-good-practices]. Quote at most one per caption:
- "Assign permissions at the namespace level where possible. Use RoleBindings as opposed to ClusterRoleBindings to give
  users rights only within a specific namespace."
- "Avoid providing wildcard permissions when possible, especially to all resources." Wildcards also cover "all object
  types which are created in the future".
- "Administrators should not use `cluster-admin` accounts except where specifically needed."
- "Avoid adding users to the `system:masters` group."

**Escalation guard** [DOCS rbac]: "You can only create/update a role binding if you already have all the permissions
contained in the referenced role (at the same scope as the role binding) *or* if you have been authorized to perform
the `bind` verb on the referenced role."

### `kubectl auth can-i` [K8S kubectl cmd/auth/cani.go]
- Allowed → prints `yes` (exit 0). Denied → `no` (exit 1).
- A plain RBAC deny has no reason, so it's just `no`. `no - <reason>` appears only when an authorizer returns a reason,
  e.g. a binding pointing at a missing role: `no - rbac: RBAC: clusterrole.rbac.authorization.k8s.io "x" not found`.
- `--as=<user>`, `--as-group=<group>` (repeatable) impersonate. `kubernetes-admin` (cluster-admin) may impersonate.
- Example from the help text: `kubectl auth can-i list pods --as=system:serviceaccount:dev:foo -n prod`.
- Cluster-scoped resource with a namespace filled in → stderr first:
  ```
  Warning: resource 'nodes' is not namespace scoped

  ```
  The warning is followed by an empty line (the message ends in `\n` and the printer adds one). Then `yes`/`no` on
  stdout.
- `--list` prints a long table (80+ rows even for `view`). **The lesson doesn't use `--list`**; use targeted checks.

---

## 3. Error lines (exact formats)

### Forbidden (403) [K8S apiserver responsewriters/errors.go; apimachinery errors.go; kubectl helpers.go]
Inner message:
- namespaced: `User "<user>" cannot <verb> resource "<resource>[/<sub>]" in API group "<group>" in the namespace "<ns>"`
- cluster-scoped: `… at the cluster scope`

Formats:
- The word is always `User`, also for ServiceAccounts (`User "system:serviceaccount:ci:deployer"`).
- The core group prints `in API group ""`.
- Wrapper: `<resource>[.<group>] is forbidden: <inner>`, or `<resource>[.<group>] "<name>" is forbidden: <inner>` for
  a named object.
- Suffix only when the authorizer gives a reason: `: rbac: RBAC: …`.

kubectl prints the error differently depending on the command:
- Plain StatusError → `Error from server (Forbidden): <message>`.
- `kubectl create rolebinding|clusterrolebinding|serviceaccount|deployment` wrap it → `error: failed to create <kind>:
  <message>`. `kubectl create role` and `create -f` keep the `Error from server (Forbidden):` form.
- **`kubectl set image`** (the lesson's CI deploy step; it GETs, then PATCHes) prints its patch failure through an
  aggregate with **no prefix** [K8S cmd/set/set_image.go:294; helpers.go `MultipleErrors`]:
  ```
  failed to patch image update to pod template: deployments.apps "orders-api" is forbidden: User "system:serviceaccount:ci:deployer" cannot patch resource "deployments" in API group "apps" in the namespace "shop"
  ```

Filled examples:
```
Error from server (Forbidden): secrets is forbidden: User "dana" cannot list resource "secrets" in API group "" in the namespace "shop"
Error from server (Forbidden): nodes is forbidden: User "dana" cannot list resource "nodes" in API group "" at the cluster scope
```

### Unauthorized (401) [K8S kubectl helpers.go:254; apimachinery errors.go:454-456]
- Format: `error: You must be logged in to the server (<message>)`.
- When kubectl's **discovery** request gets the 401 (its discovery cache is older than 6 h or empty), the message is
  `the server has asked for the client to provide credentials`:
  ```
  error: You must be logged in to the server (the server has asked for the client to provide credentials)
  ```
- When discovery came from a fresh cache, the API's own message: `error: You must be logged in to the server
  (Unauthorized)`.
- **[derived]** In scenario 4 the API has been failing for hours, so the cache is stale → the first form. kubectl also
  logs `memcache.go:381] "Couldn't get current server API group list"` lines first. Their count isn't derived, so show
  them as one `#` comment.
- **The lesson shows the final line only.**

### Expired server certificate (TLS) [Go 1.26.11 crypto/x509 + crypto/tls; K8S kubectl helpers.go:274]
Format: `Unable to connect to the server: tls: failed to verify certificate: x509: certificate has expired or is not yet
valid: current time <now RFC3339> is after <NotAfter RFC3339>`
- `<now>` is the client's local time (the lesson's servers run UTC → `Z`).
- The final line has no `Get "…":` part.
- Same `#` comment rule for the preceding `memcache.go` lines.

Filled for scenario 4 (kubectl on cp-0, the load balancer picked cp-0's API server):
```
Unable to connect to the server: tls: failed to verify certificate: x509: certificate has expired or is not yet valid: current time 2027-12-15T09:00:04Z is after 2027-12-15T02:14:37Z
```
- `--insecure-skip-tls-verify` overrides the kubeconfig's CA (allowed since kubectl clears CA data when the flag is
  given [K8S clientcmd client_config.go:580-587]). The TLS step then passes, and the **expired client certificate**
  gives the 401 line above.

### Other kubectl/kubeadm lines
- Unknown resource type (`kubectl delete user dana`) [K8S cli-runtime resource/builder.go:818 → helpers.go default
  case]: `error: the server doesn't have a resource type "user"`
- Missing required flag (`kubeadm kubeconfig user` without `--client-name`), stderr:
  ```
  error: required flag(s) "client-name" not set
  To see the stack trace of this error execute with --v=5 or higher
  ```

---

## 4. kubeadm certificates

### 4.1 Validity and renewal on upgrade [K8S constants.go; DOCS kubeadm-certs]
- Leaf certificates: `certificateValidityPeriod` default **8760h** ("365 days × 24 hours = 1 year"). CAs: **87600h**
  (10 years).
- "kubeadm renews all the certificates during control plane upgrade." Opt out with `--certificate-renewal=false`.
  "if you … perform Kubernetes version upgrades regularly (less than 1 year in between each upgrade), kubeadm will take
  care of keeping your cluster up to date and reasonably secure." [DOCS]
- Detail [K8S upgrade/staticpods.go]: a component's certificates are renewed only when its manifest changes, which a
  version upgrade does. `admin.conf` is always renewed, and `super-admin.conf` too if it exists on that node. Lesson 3's
  upgrade (v1.36.7 → v1.37.3, etcd changed too) renewed everything.
- "If you are running cluster with a replicated control plane, this command needs to be executed on all the
  control-plane nodes." [DOCS, about `kubeadm certs renew`] Each control-plane node has its own certificate files.
- "Kubeadm does not support rotation or replacement of CA certificates out of the box." [DOCS]

### 4.2 `kubeadm certs check-expiration` [K8S cmd/certs.go:510-545, certs/renewal/manager.go, util/config/cluster.go]
- **Before the table** (stdout), when it can read the cluster:
  ```
  [check-expiration] Reading configuration from the "kubeadm-config" ConfigMap in namespace "kube-system"...
  [check-expiration] Use 'kubeadm init phase upload-config kubeadm --config your-config-file' to re-upload it.

  ```
- When it **can't** (API unreachable or certificates expired), it never prints the cause:
  ```
  [check-expiration] Reading configuration from the "kubeadm-config" ConfigMap in namespace "kube-system"...
  [check-expiration] Use 'kubeadm init phase upload-config kubeadm --config your-config-file' to re-upload it.
  [check-expiration] Error reading configuration from the Cluster. Falling back to default configuration

  ```
- **Rows:** sorted by name. With local etcd: `admin.conf, apiserver, apiserver-etcd-client, apiserver-kubelet-client,
  controller-manager.conf, etcd-healthcheck-client, etcd-peer, etcd-server, front-proxy-client, scheduler.conf,
  super-admin.conf`.
  - **`super-admin.conf` is always listed**: a normal row on the init node (cp-0), and `!MISSING! super-admin.conf`
    elsewhere. The missing row widens column 1 from 27 to 29 characters.
  - CERTIFICATE AUTHORITY: `ca`, `etcd-ca` or `front-proxy-ca` (kubeconfig rows say `ca`; the docs sample's blanks are
    wrong).
- **Columns and spacing:** EXPIRES layout `Jan 02, 2006 15:04 MST` (UTC). Tabwriter (10, 4, 3, ' ', 0). The last column
  is `%-8v`, so data rows end in `no` + 6 spaces. The blank line separates the two tables, and each is aligned on its
  own.
- **RESIDUAL TIME** = `HumanDuration(NotAfter − now)`:
  - `<invalid>` once expired (more than 1 s);
  - `29d`, `364d`;
  - `2d18h` (2–8 days shows hours);
  - `23h`, `5h30m`;
  - CAs `7y108d`.
  - Exact rules in `apimachinery/pkg/util/duration/duration.go:48-93`, also used for `kubectl get` AGE.

Lesson tables (exact; trailing spaces after `no` exist in real output and may be trimmed in the UI). Scenario 3,
**cp-0**, 2027-11-15 09:00 UTC:
```
CERTIFICATE                EXPIRES                  RESIDUAL TIME   CERTIFICATE AUTHORITY   EXTERNALLY MANAGED
admin.conf                 Dec 15, 2027 02:14 UTC   29d             ca                      no
apiserver                  Dec 15, 2027 02:14 UTC   29d             ca                      no
apiserver-etcd-client      Dec 15, 2027 02:14 UTC   29d             etcd-ca                 no
apiserver-kubelet-client   Dec 15, 2027 02:14 UTC   29d             ca                      no
controller-manager.conf    Dec 15, 2027 02:14 UTC   29d             ca                      no
etcd-healthcheck-client    Dec 15, 2027 02:14 UTC   29d             etcd-ca                 no
etcd-peer                  Dec 15, 2027 02:14 UTC   29d             etcd-ca                 no
etcd-server                Dec 15, 2027 02:14 UTC   29d             etcd-ca                 no
front-proxy-client         Dec 15, 2027 02:14 UTC   29d             front-proxy-ca          no
scheduler.conf             Dec 15, 2027 02:14 UTC   29d             ca                      no
super-admin.conf           Dec 15, 2027 02:14 UTC   29d             ca                      no

CERTIFICATE AUTHORITY   EXPIRES                  RESIDUAL TIME   EXTERNALLY MANAGED
ca                      Mar 01, 2035 14:20 UTC   7y108d          no
etcd-ca                 Mar 01, 2035 14:20 UTC   7y108d          no
front-proxy-ca          Mar 01, 2035 14:20 UTC   7y108d          no
```
Scenario 3, **cp-1** (joined node: no super-admin.conf):
```
CERTIFICATE                  EXPIRES                  RESIDUAL TIME   CERTIFICATE AUTHORITY   EXTERNALLY MANAGED
admin.conf                   Dec 15, 2027 02:41 UTC   29d             ca                      no
apiserver                    Dec 15, 2027 02:41 UTC   29d             ca                      no
apiserver-etcd-client        Dec 15, 2027 02:41 UTC   29d             etcd-ca                 no
apiserver-kubelet-client     Dec 15, 2027 02:41 UTC   29d             ca                      no
controller-manager.conf      Dec 15, 2027 02:41 UTC   29d             ca                      no
etcd-healthcheck-client      Dec 15, 2027 02:41 UTC   29d             etcd-ca                 no
etcd-peer                    Dec 15, 2027 02:41 UTC   29d             etcd-ca                 no
etcd-server                  Dec 15, 2027 02:41 UTC   29d             etcd-ca                 no
front-proxy-client           Dec 15, 2027 02:41 UTC   29d             front-proxy-ca          no
scheduler.conf               Dec 15, 2027 02:41 UTC   29d             ca                      no
!MISSING! super-admin.conf

CERTIFICATE AUTHORITY   EXPIRES                  RESIDUAL TIME   EXTERNALLY MANAGED
ca                      Mar 01, 2035 14:20 UTC   7y108d          no
etcd-ca                 Mar 01, 2035 14:20 UTC   7y108d          no
front-proxy-ca          Mar 01, 2035 14:20 UTC   7y108d          no
```
After `renew all` on cp-0 at 09:06 (run at 09:07:30), every leaf row reads `Nov 14, 2028 09:06 UTC   364d` (2028 is a
leap year, so +8760h lands on Nov 14).

Scenario 4 (2027-12-15 09:00): leaf rows read e.g. `admin.conf                 Dec 15, 2027 02:14 UTC   <invalid>
ca                      no` and the CAs `7y78d`. Challenge cp-2 (2027-12-12 09:00): leaf rows `Dec 15, 2027 03:06
UTC   2d18h`, CAs `7y81d`. The swarm generates these with the rules above. Its tests must reproduce the two tables here
byte-for-byte, ignoring trailing spaces.

### 4.3 `kubeadm certs renew all` [K8S cmd/certs.go:263-342]
- It prints the same two `[renew] Reading configuration …` lines and an empty line. If the API can't be read, the
  `[renew] Error reading configuration from the Cluster. Falling back to default configuration` line and an empty line
  follow. Renewal then **continues with defaults**: the API is not needed.
- Then one `<long name> renewed` line per certificate, in sorted-name order, then a blank line and the final line. On
  cp-0 (init node):
```
certificate embedded in the kubeconfig file for the admin to use and for kubeadm itself renewed
certificate for serving the Kubernetes API renewed
certificate the apiserver uses to access etcd renewed
certificate for the API server to connect to kubelet renewed
certificate embedded in the kubeconfig file for the controller manager to use renewed
certificate for liveness probes to healthcheck etcd renewed
certificate for etcd nodes to communicate with each other renewed
certificate for serving etcd renewed
certificate for the front proxy client renewed
certificate embedded in the kubeconfig file for the scheduler manager to use renewed
certificate embedded in the kubeconfig file for the super-admin renewed

Done renewing certificates. You must restart the kube-apiserver, kube-controller-manager, kube-scheduler and etcd, so that they can use the new certificates.
```
- On cp-1/cp-2 the second-to-last line is `MISSING! certificate embedded in the kubeconfig file for the super-admin`
  (no leading `!`, unlike check-expiration).
- Renewal is unconditional, whatever the expiry date. The new NotAfter = now + 8760h.

### 4.4 Restarting the control-plane static Pods [DOCS kubeadm-certs "Manual certificate renewal"]
- "After running the command you should restart the control plane Pods. This is required since dynamic certificate
  reload is currently not supported for all components and certificates."
- "To restart a static Pod you can temporarily remove its manifest file from `/etc/kubernetes/manifests/` and wait for
  20 seconds (see the `fileCheckFrequency` value …). The kubelet will terminate the Pod if it's no longer in the manifest
  directory. You can then move the file back and after another `fileCheckFrequency` period, the kubelet will recreate
  the Pod".
- `fileCheckFrequency` default `20s` [K8S kubelet defaults]. On Linux the kubelet also watches the directory, so it's
  often faster.
- The four manifests: `etcd.yaml`, `kube-apiserver.yaml`, `kube-controller-manager.yaml`, `kube-scheduler.yaml`.
- `mv` prints nothing. Show the wait as a `#` comment.
- **[derived]** While a node's API server is out, the load balancer sends clients to the other two. While its etcd is
  out, etcd has 2 of 3 members (quorum kept). Doing this on all three nodes at once → no API server and no etcd quorum
  until they're back.
- Refresh your copy (DOCS): `sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config` then
  `sudo chown $(id -u):$(id -g) $HOME/.kube/config` (no output; `cp -i` asks `overwrite '…'?` — answer `y`; show the
  prompt only as `#` comment).
- **[derived]** `kubeadm certs check-expiration` reads the files, so it shows the new dates immediately, even before the
  restarts. Running components keep the old certificate in memory until restarted (the docs' "dynamic certificate reload
  is currently not supported"). This is the "loaded expiry" in the contract.

### 4.5 `kubeadm kubeconfig user` [K8S cmd/kubeconfig.go; DOCS kubeadm-certs "Generating kubeconfig files for additional users"]
- Flags:
  - `--client-name` (required; becomes CN and the user name);
  - `--org` (repeatable; becomes O = groups);
  - `--validity-period` (default 8760h);
  - `--config` (kubeadm config file).
- Without `--config`, the server is `https://<this node's address>:6443`. Use the cluster's ClusterConfiguration so the
  server is `controlPlaneEndpoint` (DOCS):
  `kubectl get cm kubeadm-config -n kube-system -o=jsonpath="{.data.ClusterConfiguration}" > cluster-config.yaml`
  (no output).
- Writes the kubeconfig YAML to **stdout** ("can be piped to a file using `kubeadm kubeconfig user ... > somefile.conf`").
  Context `<client-name>@kubernetes`. Redirected → no terminal output.
- Docs example: `kubeadm kubeconfig user --config example.yaml --org appdevs --client-name johndoe --validity-period 24h`.
- Longer than the default → klog warning on stderr [K8S kubeconfig.go:95]:
  `W1108 10:21:44.120931   48213 kubeconfig.go:95] WARNING: the specified certificate validity period 87600h0m0s is
  longer than the default duration 8760h0m0s, this may increase security risks.` This is a single line. The klog
  header (date, time, pid) is shape-only, and the durations are Go `%v`.
- **[derived]** It needs `/etc/kubernetes/pki/ca.key`, so it runs with `sudo` on a control-plane node. There is no record
  of issued certificates in the cluster (DOCS hardening guide: "There is no permanent record of client certificates
  created in the cluster").

### 4.6 Kubelet certificates [DOCS kubeadm-certs, tls/certificate-rotation]
- "The `kubelet.conf` configuration file is not included in the list above because kubeadm configures kubelet for
  automatic certificate renewal with rotatable certificates under `/var/lib/kubelet/pki`."
- Rotation happens "at any point between 30% and 10% of the time remaining on the certificate".
- kubeadm sets `rotateCertificates: true`. Kubelets are not part of this lesson's expiry.

### 4.7 What expiry breaks — [derived] from §3, §4.4 and the component identities
- **API server serving certificate** (`apiserver`) expired → clients fail TLS (§3), including kubectl.
- **`controller-manager.conf` / `scheduler.conf`** expired → those components get 401, so no reconciling and no
  scheduling.
- **etcd** server/peer expired → the API server's etcd client and the members' peer links fail TLS.
- **Running containers keep running**, and the kubelet restarts crashed containers locally. Nothing new is scheduled,
  replaced or scaled.
- Kubelets keep their own rotated certificates, but can't report to a failing API server; nodes are shown as before
  (don't invent NotReady transitions in this lesson).
- Fix = renew + restart static Pods on each control-plane node + refresh `~/.kube/config`.
- **Always UNCONFIRMED:** exact component log lines on expiry. Don't show them.

### 4.8 `kubeadm reset` on a control-plane node
"For control-plane nodes `reset` also removes the local stacked etcd member of this node from the etcd cluster."
[DOCS kubeadm-reset] Treated as destroying that control-plane member. Show no output: the trap is a `#` comment and a
caption.

### 4.9 CA rotation [DOCS tls/manual-rotation-of-ca-certificates]
- A long manual procedure: about 11 top-level steps, restarting every control-plane component, kubelet and Pod that uses
  in-cluster config.
- "Configurations with a single API server will experience unavailability while the API server is being restarted."
- The lesson only names it as the follow-up for a leaked `system:masters` credential (or a full clean-up after a leaked
  long-lived certificate). It is never simulated.

---

## 5. ServiceAccount tokens

### 5.1 Legacy Secret-based tokens [DOCS service-accounts-admin, configure-service-account, service-accounts; K8S pkg/serviceaccount/legacy.go]
- "To create a non-expiring, persisted API token for a ServiceAccount, create a Secret of type
  `kubernetes.io/service-account-token` with an annotation referencing the ServiceAccount." (annotation
  `kubernetes.io/service-account.name`).
- "These tokens don't expire and don't rotate."
- **Invalidate:** delete the Secret. DOCS heading "Delete/invalidate a long-lived/legacy ServiceAccount token":
  `kubectl delete secret name-of-secret`. The API server looks the Secret up on every use (`--service-account-lookup`,
  default true): "If enabled, tokens which are deleted from the API will be revoked."
  - Gone → authenticator error `Token has been invalidated` → **401**.
  - Successful authentications are cached for **10 s** (`TokenSuccessCacheTTL`), so a token in active use may work up
    to ~10 s after deletion.
- Every use sets the label `kubernetes.io/legacy-token-last-used=<YYYY-MM-DD UTC>`, at most once a day.
- The automatic clean-up (`kubernetes.io/legacy-token-invalid-since`, default 1 year unused) applies **only to
  auto-generated** tokens. A manually created Secret like the lesson's is never cleaned up automatically.
- "When you delete a ServiceAccount that has an associated Secret, the Kubernetes control plane automatically cleans up
  the long-lived token from that Secret." Deleting the ServiceAccount also kills its tokens, since the UID must match.

### 5.2 Short-lived tokens [K8S kubectl cmd/create/create_token.go; DOCS]
- `kubectl create token <sa> -n <ns> [--duration=<d>] [--audience=…] [--bound-object-kind=Pod|Secret|Node
  --bound-object-name=…]`.
- Default lifetime 1h (server default). Minimum 10 minutes. Below that:
  `error: failed to create token: TokenRequest.authentication.k8s.io "" is invalid: spec.expirationSeconds: Invalid
  value: 300: may not specify a duration less than 10 minutes` (for `--duration=5m`).
- Prints only the token (a ~1 KB JWT). **The lesson shows** `eyJhbGciOiJSUzI1NiIsImtp...` (the docs' shortened form)
  plus `# (full token printed here; shortened in the game)`. Never a real-looking full JWT.
- "There is no central record of tokens issued, so there is no way to revoke individual tokens. If you have to revoke a
  short-lived token before its expiration, you can delete and re-create the ServiceAccount it is associated to. This
  will change its UID and hence invalidate **all** ServiceAccount tokens that were created for it." [DOCS]
- A token bound to a Pod/Secret/Node dies when that object is deleted. Pods' own tokens are projected, and the kubelet
  refreshes them at 80 % of their TTL or after 24 h.
- **[derived]** Replacing the cluster's ServiceAccount signing key (`/etc/kubernetes/pki/sa.key` / `sa.pub`) makes
  every existing ServiceAccount token fail verification, including every Pod's, until each is reissued. That's far too
  broad for one leak.

### 5.3 kubectl output for Secrets [K8S printers.go, describe.go, delete.go]
`kubectl get secrets -n ci` (lesson values):
```
NAME             TYPE                                  DATA   AGE
deployer-token   kubernetes.io/service-account-token   3      640d
```
`kubectl describe secret deployer-token -n ci`. Describe prints the **whole token in clear**; the lesson shortens it
and adds a `#` comment saying so:
```
Name:         deployer-token
Namespace:    ci
Labels:       kubernetes.io/legacy-token-last-used=2027-12-03
Annotations:  kubernetes.io/service-account.name: deployer
              kubernetes.io/service-account.uid: 3c9e2f71-5a0b-4d8e-a6f2-91b7c4e05d38

Type:  kubernetes.io/service-account-token

Data
====
ca.crt:     1107 bytes
namespace:  2 bytes
token:      eyJhbGciOiJSUzI1NiIsImtp...
```
- `ca.crt` size is a lesson value.
- `kubectl delete secret deployer-token -n ci` → `secret "deployer-token" deleted from ci namespace` (v1.37 adds
  `from <ns> namespace`; older docs show only `deleted`).

---

## 6. kubectl create / delete / get lines for RBAC objects [K8S cli-runtime printers/name.go, kubectl delete.go, printers.go]
- Create: `<lowercase kind>.<group>/<name> created`, e.g.:
  - `role.rbac.authorization.k8s.io/deployer created`
  - `rolebinding.rbac.authorization.k8s.io/reports-team-edit created`
  - `clusterrolebinding.rbac.authorization.k8s.io/reports-admin created`
  - `serviceaccount/deployer created`
- Delete:
  - cluster-scoped: `clusterrolebinding.rbac.authorization.k8s.io "contractor-admin" deleted`;
  - namespaced: `rolebinding.rbac.authorization.k8s.io "reports-team-edit" deleted from reports namespace`.
- `kubectl edit cm -n kube-system kubeadm-config` → `configmap/kubeadm-config edited`. Cancel without changes → stderr
  `Edit cancelled, no changes made.`
- `create rolebinding` flags: `--clusterrole` or `--role` (exactly one), `--user`, `--group`, `--serviceaccount
  <namespace>:<name>` (each repeatable).
- `create role` flags: `--verb=…`, `--resource=resource.group/subresource`, `--resource-name=…`.
- Already exists:
  - `create role` → `Error from server (AlreadyExists): roles.rbac.authorization.k8s.io "x" already exists`;
  - `create rolebinding` → `error: failed to create rolebinding: rolebindings.rbac.authorization.k8s.io "x" already
    exists`.
- `kubectl get rolebindings -o wide` columns: `NAME ROLE AGE USERS GROUPS SERVICEACCOUNTS`.
  - ROLE is `<Kind>/<name>`.
  - ServiceAccounts print `ns/name`.
  - Empty subject cells are **blank** (padded), not `<none>`.
  - Without `-o wide`: `NAME ROLE AGE`.
  - Empty list → stderr `No resources found in <ns> namespace.`
- Lesson tables:
```
NAME                ROLE               AGE   USERS   GROUPS         SERVICEACCOUNTS
reports-team-edit   ClusterRole/edit   2m            reports-team   
```
```
NAME          ROLE               AGE    USERS   GROUPS   SERVICEACCOUNTS
ci-deployer   Role/deployer      45s                     ci/deployer
ci-view       ClusterRole/view   214d                    ci/deployer
```
```
NAME               ROLE                        AGE    USERS            GROUPS   SERVICEACCOUNTS
contractor-admin   ClusterRole/cluster-admin   241d   contractor-ops            
```
The lesson uses `kubectl get clusterrolebinding <name> -o wide`, never the full list: a real cluster has about 60
default rows, which change the column widths.

---

## 7. Audit logging

### 7.1 kubeadm doesn't enable it [K8S cmd/kubeadm controlplane/manifests.go — no audit flag in the defaults; "audit" appears nowhere in kubeadm]
- "You can pass a file with the policy to `kube-apiserver` using the `--audit-policy-file` flag. If the flag is omitted,
  no events are logged." [DOCS audit]
- Log backend flags [DOCS audit; K8S options/audit.go defaults]:
  - `--audit-log-path` ("Not specifying this flag disables log backend");
  - `--audit-log-maxage` (code default 366);
  - `--audit-log-maxbackup` (100);
  - `--audit-log-maxsize` (100 MB).
- Levels [DOCS]:
  - `None`;
  - `Metadata` — "log events with metadata (requesting user, timestamp, resource, verb, etc.) but not request or
    response body";
  - `Request`;
  - `RequestResponse` — "log events with request metadata, request body and response body".
  - **[derived]** At `Request`/`RequestResponse`, a Secret's contents land in the log (the docs have no explicit warning;
    the level definitions imply it).
- Stages: `RequestReceived`, `ResponseStarted` (long-running only), `ResponseComplete`, `Panic`. With no `omitStages`
  each request writes a `RequestReceived` and a `ResponseComplete` line.
- The lesson's correct policy, the docs' minimal one, saved as `/etc/kubernetes/audit-policy.yaml` on every
  control-plane node:
```yaml
# Log all requests at the Metadata level.
apiVersion: audit.k8s.io/v1
kind: Policy
rules:
- level: Metadata
```
- Static Pod mounts [DOCS audit]: "remember to mount the `hostPath` to the location of the policy file and log file".
  Flags `--audit-policy-file=/etc/kubernetes/audit-policy.yaml`,
  `--audit-log-path=/var/log/kubernetes/audit/audit.log`. Volumes `audit` (hostPath file, readOnly) and `audit-log`
  (hostPath directory `/var/log/kubernetes/audit/`, `DirectoryOrCreate`).

### 7.2 Doing it the kubeadm way [DOCS kubeadm-reconfigure, control-plane-flags]
- "The main source of control plane configuration is the `ClusterConfiguration` object stored in the cluster."
- Edit it with `kubectl edit cm -n kube-system kubeadm-config` (under `data.ClusterConfiguration`). "Changes to the
  configuration must be reflected on node components manually."
- Then, per control-plane node, write the manifest from the updated config:
  `kubeadm init phase control-plane <component-name> --config <config-file>`. The config file comes from §4.5's
  `kubectl get cm … > cluster-config.yaml`.
- Output [K8S cmd/phases/init/controlplane.go:134,146]:
  ```
  [control-plane] Using manifest folder "/etc/kubernetes/manifests"
  [control-plane] Creating static Pod manifest for "kube-apiserver"
  ```
- "Updating a file in `/etc/kubernetes/manifests` will tell the kubelet to restart the static Pod for the corresponding
  component. Try doing these changes one node at a time to leave the cluster without downtime."
- "During the execution of `kubeadm upgrade` on a managed node, kubeadm might overwrite configuration that was applied
  after the cluster was created". **[derived]** A manifest-only edit disappears at the next upgrade, which writes
  manifests from the ClusterConfiguration.
- ClusterConfiguration v1beta4 shape:
  - `apiServer.extraArgs` is a list of `name`/`value`;
  - `apiServer.extraVolumes` entries have `name`, `hostPath`, `mountPath`, `readOnly`, `pathType`.
  - The lesson's values (lesson settings; the field names are from the API types):
```yaml
apiServer:
  extraArgs:
  - name: audit-policy-file
    value: /etc/kubernetes/audit-policy.yaml
  - name: audit-log-path
    value: /var/log/kubernetes/audit/audit.log
  - name: audit-log-maxage
    value: "30"
  - name: audit-log-maxbackup
    value: "10"
  - name: audit-log-maxsize
    value: "100"
  extraVolumes:
  - name: audit
    hostPath: /etc/kubernetes/audit-policy.yaml
    mountPath: /etc/kubernetes/audit-policy.yaml
    readOnly: true
    pathType: File
  - name: audit-log
    hostPath: /var/log/kubernetes/audit/
    mountPath: /var/log/kubernetes/audit/
    readOnly: false
    pathType: DirectoryOrCreate
```

### 7.3 Missing policy file [K8S audit/policy/reader.go:52, server/options/audit.go:356]
kube-apiserver exits at start-up; logged as `"command failed" err="…"`:
```
loading audit policy file: failed to read file path "/etc/kubernetes/audit-policy.yaml": open /etc/kubernetes/audit-policy.yaml: no such file or directory
```
- With the `extraVolumes` entry `pathType: File` and the host file missing, the kubelet fails the mount first. The full
  message is not derived, so it is **UNCONFIRMED**: show only a `#` comment that the API server Pod can't start.
- **[derived]** Either way, that node's API server stays down until the file exists.
- How the learner sees it: `kubectl get pods -n kube-system` (lesson 3/10 format) shows that node's
  `kube-apiserver-<node>` not Running. Don't invent a status string beyond the lesson 3/10 formats; use a `#` comment.

### 7.4 An audit line [K8S apis/audit/v1/types.go field order; json encoder; RBAC reason formats rbac.go:69, rule.go:141-176]
- One JSON object per line.
- Key order: `kind, apiVersion, level, auditID, stage, requestURI, verb, user{username,uid,groups,extra},
  sourceIPs, userAgent, objectRef{resource,namespace,name,apiGroup,apiVersion}, responseStatus{metadata,code},
  requestReceivedTimestamp, stageTimestamp, annotations{…sorted}`.
- Timestamps: UTC, microseconds.
- Allow reasons:
  - `RBAC: allowed by ClusterRoleBinding "<name>" of ClusterRole "<role>" to <Kind> "<subject>"`
  - `RBAC: allowed by RoleBinding "<name>/<ns>" of Role "<role>" to ServiceAccount "<sa>/<ns>"`
- Legacy tokens add `authentication.k8s.io/legacy-token-manual-secret: <secret>`.

The lesson's check line (`sudo grep '"username":"kubernetes-admin"' /var/log/kubernetes/audit/audit.log | tail -n 1`
after `kubectl get pods -n shop`; IDs, hash and IP are placeholders from documentation ranges):
```
{"kind":"Event","apiVersion":"audit.k8s.io/v1","level":"Metadata","auditID":"6f1d2c8e-3b4a-4f0e-9c7d-58a1e2b3c4d5","stage":"ResponseComplete","requestURI":"/api/v1/namespaces/shop/pods?limit=500","verb":"list","user":{"username":"kubernetes-admin","groups":["kubeadm:cluster-admins","system:authenticated"],"extra":{"authentication.kubernetes.io/credential-id":["X509SHA256=0f3a5c7e9b1d2f4a6c8e0b2d4f6a8c0e1f3b5d7a9c1e3f5b7d9a1c3e5f7b9d1a"]}},"sourceIPs":["192.0.2.10"],"userAgent":"kubectl/v1.37.3 (linux/amd64) kubernetes/f81a9c5","objectRef":{"resource":"pods","namespace":"shop","apiVersion":"v1"},"responseStatus":{"metadata":{},"code":200},"requestReceivedTimestamp":"2027-11-22T10:41:07.512284Z","stageTimestamp":"2027-11-22T10:41:07.519730Z","annotations":{"authorization.k8s.io/decision":"allow","authorization.k8s.io/reason":"RBAC: allowed by ClusterRoleBinding \"kubeadm:cluster-admins\" of ClusterRole \"cluster-admin\" to Group \"kubeadm:cluster-admins\""}}
```
- The Access panel may show a compact view (user, verb, resource, namespace, code) of lines built by these rules.
- Forbidden requests have `"authorization.k8s.io/decision":"forbid"` and code 403; the reason is empty for a plain RBAC
  deny.
- Failed authentications are written with `"user":{}`, stage `ResponseStarted`, and `"responseStatus":{"metadata":{},
  "message":"Authentication failed, attempted: bearer","code":401}` (bearer token; client certificates say `x509`
  **[derived]** from the authenticator names — show only the bearer form).

---

## 8. Ordering and timing rules for the simulation (all [derived] unless cited)

- **Authentication before authorization.** TLS server check (client side) → client cert / token (401) → RBAC (403).
  `system:masters` skips RBAC.
- **Binding changes apply at once.** RBAC reads from the API server's informer cache, so a deleted binding stops
  granting within about a second.
- **Legacy token:** dead about 10 s after its Secret is deleted (§5.1 cache).
- **Static Pod restart:** about 20 s out + 20 s back + the component's start time:
  - API server ~30 s until ready;
  - etcd member ~10 s;
  - controller-manager / scheduler ~10 s, and they resume through leader election.
- **kubeadm commands** finish in a second or two. `kubeadm kubeconfig user` is instant.
- **API server restart for audit:** the same as a static Pod restart. Only that node is out.

---

## 9. Lesson settings (examples, not Kubernetes figures)

- **Cluster:**
  - lesson 10's end state: v1.37.3, `cp-0..cp-2`, `worker-0..6` (worker-6 joined), stacked etcd, API at
    `https://api.cluster.example:6443` (`controlPlaneEndpoint`);
  - cp-0 is the `kubeadm init` node;
  - servers run UTC;
  - documentation-range IPs only (192.0.2.0/24 for nodes, 203.0.113.0/24 for outside callers).
- **CAs** (`ca`, `etcd-ca`, `front-proxy-ca`): created 2025-03-03T14:20:11Z, NotAfter **2035-03-01T14:20:11Z**.
- **Leaf certificates**, last renewed by lesson 3's upgrade on 2026-12-15:
  - cp-0 NotAfter **2027-12-15T02:14:37Z**;
  - cp-1 **2027-12-15T02:41:09Z**;
  - cp-2 **2027-12-15T03:06:52Z**;
  - all of one node's leaf certificates share that time (simplification).
- **Scenario clocks** (UTC):
  - S1/S2 2027-11-08 10:00;
  - S3 2027-11-15 09:00 (alert "Control-plane certificates expire in 30 days");
  - S4 2027-12-15 09:00;
  - S5 2027-11-22 10:30;
  - S6 2027-12-03 14:00;
  - S7 2027-11-22 10:40;
  - S8 2027-12-12 09:00 (cp-0/cp-1 renewed on 2027-11-16, so they're fine; cp-2 not renewed → `2d18h`).
- **Credentials:**
  - `admin.conf` on every control-plane node, plus the platform team's copy `cp-0:~/.kube/config`;
  - `super-admin.conf` on cp-0 only;
  - `dana.conf`: CN `dana`, O `reports-team`, issued 2027-11-08 10:20 with 720h → expires 2027-12-08 10:20. Leaked
    via a public support ticket in S5;
  - `ci/deployer`: legacy token Secret `deployer-token`, created 640 days before S6, never expires, used by the CI
    system daily. Leaked via a public build log in S6 and S8;
  - `contractor-ops` (S8): a client certificate issued 241 days earlier with 8760h, so still valid, bound by
    ClusterRoleBinding `contractor-admin` to `cluster-admin`. The contractor left months ago.
- **Bindings** besides the defaults:
  - `kubeadm:cluster-admins` (ClusterRoleBinding → cluster-admin, group `kubeadm:cluster-admins`);
  - `ci-view` (RoleBinding in `shop` → ClusterRole `view`, ServiceAccount `ci/deployer`, 214d);
  - S2 adds Role `deployer` (`--verb=get,list,watch,patch --resource=deployments.apps`) and RoleBinding `ci-deployer`;
  - S1 adds `reports-team-edit`;
  - S5 replaces it with `reports-devs-edit` (group `reports-devs`).
- **CI deploy step:**
  `kubectl set image deployment/orders-api orders-api=registry.example/shop/orders-api:2.4.1 -n shop`.
  Success prints `deployment.apps/orders-api image updated` [K8S set_image.go:104 `NewPrintFlags("image updated")`];
  failure: §3.
- **Static Pods:** `etcd`, `kube-apiserver`, `kube-controller-manager`, `kube-scheduler` on each control-plane node.

---

## 10. Never show (UNCONFIRMED or out of scope)

- Component log lines on certificate expiry (beyond §3 and §4.2), and the kubelet's hostPath mount error text.
- The exact number of `memcache.go` discovery error lines.
- A full `kubectl auth can-i --list` table.
- A full `kubectl get clusterrolebindings` list.
- Real-looking JWTs, private keys or base64 certificate data.
- `kubectl delete user …` succeeding; any "revoke certificate" command; `kubeadm certs renew` affecting a user's
  kubeconfig.
- CA rotation steps (name the procedure only).
- OIDC configuration (named as the long-term answer for people only).
