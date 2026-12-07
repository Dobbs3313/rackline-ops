# Cloud Foundry (Tanzu / Ops Manager) upgrade — verified facts (source of truth for lesson 2)

Checked 2026-12-07 against bosh.io docs, docs.cloudfoundry.org, Broadcom TechDocs (Ops Manager
11.0, Elastic Application Runtime 11.0/10.4) and source: bosh@main (v284.0.0), bosh-cli v7.11.3,
bosh-agent, cf-deployment v62.5.0, diego-release v2.154.0 (bbs, rep, auction), routing-release
v0.402.0, cloud_controller_ng, pivotal-cf/om. Items marked UNCONFIRMED must not be stated as
fact in captions.

## Product names and versions

- Broadcom renamed Tanzu Platform for Cloud Foundry (TPCF, formerly TAS) to **Elastic
  Application Runtime (EAR)**; TechDocs TPCF URLs redirect there. Ops Manager is still
  **Tanzu Operations Manager**. In captions say "Elastic Application Runtime (formerly Tanzu
  Platform for Cloud Foundry / TAS)" once, then "EAR" or "the Cloud Foundry tile".
- EAR: 11.0 (11.0.0 on 2026-10-20, latest 11.0.5 on 2026-11-23), 10.4 (latest 10.4.11).
  Release note: **"Do not upgrade to 11.0.0. Upgrade directly to 11.0.1 or later."**
  10.4 being LTS is UNCONFIRMED.
- Ops Manager: 11.0 (latest 11.0.4, bundles BOSH Director 283.1.22 and vSphere CPI 1.1.5),
  3.3 (latest 3.3.11).
- **Default lesson:** Ops Manager 3.3.11 → 11.0.4 and EAR 10.4.11 → 11.0.5. That 11.0 is the
  next EAR minor after 10.4 is implied by the version list but UNCONFIRMED; keep it in config.
- Stemcells: EAR 10.4 and 11.0 ship on **Ubuntu Jammy**, now Broadcom's **ESM** builds numbered
  above 1.9000 (latest **1.9073**); since Ops Manager 11.0 the open-source Jammy stemcell isn't
  shipped. (Open-source cf-deployment v62 uses Noble — not relevant to this lesson.) Show the new
  stemcell as "Jammy 1.9073"; the old build number is config (don't invent one in captions).
- EAR 11.0 and 10.4 both work with Ops Manager 11.0 or 3.3 (Upgrade Planner).

## Version rules

- Docs: "Do not skip minor versions when upgrading Elastic Application Runtime." But the
  **Upgrade Planner** (Broadcom's tool, authoritative for real paths) gives:
  TAS 6.0.30 → 10.2.21 → 10.4.11 → 11.0.5 (skips 10.0 and 10.3); 10.3.7 → 10.4.11 → 11.0.5;
  **10.4.11 → 11.0.5 in one step**. Each EAR hop is its own Apply Changes. The lesson treats the
  Planner path as the rule: going 10.2 → 11.0 directly is refused; 10.4.11 → 11.0.5 is valid.
- Planner phases for a foundation on OM 3.3.11 + EAR 10.2.21: phase 1 = OM 11.0.4, then EAR
  10.4.11, Apply Changes; phase 2 = EAR 11.0.5, Apply Changes.
- Ops Manager can be **jump-upgraded** to 11.0 from v2.5+, but must pass through v2.10.51 if
  starting below it.
- Open-source cf-deployment: "No major version must be skipped."

## Pre-upgrade checklist (Ops Manager 11.0 upgrade checklist)

- Back up with **BOSH Backup and Restore (BBR)** (Director + EAR); have the installation's
  decryption passphrase; read release notes / known issues / breaking changes; check tile
  compatibility with **Upgrade Planner**; check certificate expiry
  (`GET /api/v0/deployed/certificates?expires_within=…`).
- **Export Installation Settings** (Settings → Export Installation Settings). The export does
  not include releases already uploaded to BOSH, so the BOSH blobstore needs a BBR backup too.
- Director disk: at least 20 GB free and under 50% used; run `bosh clean-up --all`.
- Diego capacity KPIs: `rep.CapacityRemainingMemory`, `rep.CapacityRemainingDisk`; tune the
  Diego Cell max in flight; check blobstore IOPS.
- Health: `bosh -d <dep> instances --ps`, `bosh vms --vitals`, `bosh -d <dep> cck --report`,
  `mysql-diag` for internal MySQL; **no pending changes** (all tiles green) and the last install
  log ends cleanly ("Cleanup complete … Exited with 0").
- HA guidance: scale components above 1 instance; never set max in flight ≥ instance count;
  run several instances of apps that can't tolerate downtime; keep room to lose one AZ.

## Foundation upgrade sequence (Ops Manager)

1. Upgrade service tiles to versions compatible with the new Ops Manager ("Do not upgrade
   runtime tiles, such as Elastic Application Runtime… at this time").
2. Export the installation.
3. **Power off** the old Ops Manager VM, deploy the new one (vSphere: `ops-manager-vsphere-VERSION.ova`,
   not the `vcf` one), choose **Import Existing Installation** and enter the decryption
   passphrase. **Do not roll back by restarting the old Ops Manager VM.**
4. Import the new tiles (EAR 11.0.5) and stemcells (Stemcell Library; each product is tied to
   one stemcell line; floating stemcells move within a line only).
5. **Review Pending Changes**: the admin selects which tiles deploy (BOSH Director always;
   required dependencies must be included), which errands run this time, "See Changes" diffs
   (manifest, runtime configs, CPI and cloud configs) and the "Rotate All Non-Configurable Leaf
   Certificates" checkbox. Tile colors: green ready, orange incomplete, red pending delete. A tile
   without its stemcell shows "Missing stemcell(s)" / "Stemcell(s) out of date" and can't deploy.
6. **Apply Changes** — "applies upgrades to all tiles in a single transaction"; "transmits
   pending changes to BOSH"; the **BOSH Director is always included** and goes first (how the
   Director VM updates itself is UNCONFIRMED — keep it generic). Then each tile is a BOSH
   deployment (`bosh deploy`), one after another in dependency order (parallel tile deploys are
   opt-in since OM 3.3, default 1). Post-deploy errands run after each deploy. Optional
   "Enable bosh deploy retries" retries failed BOSH operations up to 5 times.
- "A full Tanzu Operations Manager upgrade can take multiple hours for large environments."
- A new BOSH DNS in an Ops Manager patch makes the next Apply Changes redeploy all VMs.

## EAR component order during Apply Changes (EAR 11.0 docs: fixed order)

NATS → CC blobstore → MySQL proxy / MySQL server → BBS → UAA → Cloud Controller → CC worker →
Diego Brain → Gorouter → TCP router → MySQL monitor → **Diego Cell** → Loggregator → Log Cache →
Clock → Doppler → CredHub; errands afterwards. Default instance counts per job are UNCONFIRMED —
keep them in lesson config.

## How BOSH rolls an instance group (applies inside every `bosh deploy`)

- Groups go in manifest order; consecutive groups with `serial: false` run in parallel,
  `serial: true` groups one at a time (deployment default `serial: true`).
- **Canaries first**: `canaries` (number or %) instances update first; the Director waits for
  all canaries before the rest. Canaries run **only in the first AZ** updated.
- **AZ by AZ**: "Updates will not begin in another availability zone until all VMs are updated
  in the current availability zone." Order: bootstrap instance, rest of its AZ, then other AZs
  alphabetically. `max_in_flight` = non-canary instances in parallel **per AZ**; a percentage is
  computed per AZ and is never less than 1.
- Ops Manager max in flight is set per job through the API
  (`PUT /api/v0/staged/products/{guid}/max_in_flight`: integer, percent or "default") or
  `om configure-product` (`resource-config: <job>: max_in_flight`). A Resource Config UI field
  is UNCONFIRMED — present it as the API/om setting. EAR 11.0 defaults: **Diego Cell 4%**;
  cloud_controller, doppler, loggregator_trafficcontroller and router **15%** (was 1; still 1
  at 2 instances); other jobs use tile defaults (UNCONFIRMED values).
- Canaries have no UI field; only via the manifest overrides API
  (`PUT /api/v0/staged/products/{guid}/overrides` with `{"section":"update","data":{"canaries":N}}`).
  The default canary count is UNCONFIRMED — the lesson uses 1 (config) and captions don't claim
  a number. Tile metadata defaults `serial: true`.
- **Watch time** (`canary_watch_time`, `update_watch_time`, ranges like `30000-1200000` ms):
  after `monit start`, wait the low value, then poll until the jobs report `running` or the high
  value passes. **Tile default (EAR): 30000-300000 ms (30 s – 5 min) for both.**
  (Open-source cf-deployment uses 30 s / 5 s – 20 min.)
- **A failure stops the deploy**: the first failed instance (canary or not) stops new work;
  in-flight instances finish, then the task errors. Later instances and groups aren't touched,
  post-deploy doesn't run. Already-updated instances **stay on the new version** (mixed state);
  `bosh manifest` still shows the last successful manifest; the failed instance is updated again
  on the next deploy.

## Per-VM steps (task log wording in quotes)

1. "executing pre-stop" (env `BOSH_VM_NEXT_STATE=delete` when the VM will be recreated)
2. "executing drain" — drain scripts run in parallel; **BOSH has no drain timeout** (jobs bound
   themselves, see Diego and Gorouter below)
3. "stopping jobs" — `monit stop`, 5-minute timeout
4. "executing post-stop"; persistent disks unmounted
5. **VM recreated** when the stemcell, VM type/extensions, VM env or networks change, or on
   `--recreate` / unresponsive agent (default `delete-create`: detach disk → delete VM → create
   VM → attach the same disk). Package/job/config-only changes apply in place. On vSphere, VMs
   are linked clones of the stemcell template. New VM must answer within 600 s; creation retried
   up to 5 times.
6. "installing packages", "configuring jobs", "executing pre-start"
7. "starting jobs" — `monit start`, then the watch time
8. "executing post-start"; after all groups, post-deploy on all VMs
- A stemcell change therefore **recreates every VM** in the deployment.
- Typical vSphere recreate time is UNCONFIRMED — lesson setting (default ~4 min per VM).

## Diego cell evacuation (when a cell is updated)

- The rep's drain POSTs `/evacuate` to the rep. The cell reports **Evacuating**; the auctioneer
  ignores it for new placements.
- For each running app instance the BBS makes an **EVACUATING** copy (keeps serving) and a new
  **UNCLAIMED** instance that goes to auction. Placement: only cells with the right stack and
  enough resources; prefers AZs and cells that don't already run that app, then least-loaded.
- When the replacement is **RUNNING**, the evacuating copy is removed. Instances may briefly
  appear duplicated.
- `evacuation_timeout_in_seconds` default **600 s**. On timeout the cell stops its remaining
  instances and shuts down; Diego keeps trying to start replacements. Log
  `failed-to-evacuate-before-timeout`; metric `StrandedEvacuatingActualLRPs`.
- **Single-instance apps normally stay up**, but "might become temporarily unavailable if the
  replacement instance does not become healthy within the evacuation timeout".
- **Not enough capacity**: the replacement stays UNCLAIMED with placement error
  `insufficient resources: memory` (or `disk`, `containers`); the old copy keeps running until
  the 600 s timeout, then stops; Cloud Controller then shows the instance **DOWN** with that
  error. Metrics `LRPsUnclaimed`, `AuctioneerLRPAuctionsFailed` rise.
- Tasks are not migrated; the evacuating cell waits for them up to the timeout (code-level;
  UNCONFIRMED in prose docs — mention lightly).
- App processes get SIGTERM and 10 s before SIGKILL.
- Broadcom example: 200 cells at 4% = 25 batches of 8; adding 20 cells and max in flight 20 =
  10 batches; "If each batch takes 10 minutes… save over 2.5 hours."

## Gorouter during updates

- Drain: router marks itself unhealthy (`/health` fails) but keeps serving for `drain_wait`
  (20 s) so the load balancer removes it, then stops accepting and waits up to `drain_timeout`
  (900 s) for active requests. On start it waits 20 s to load routes before listening.
- Routes come from each cell's route-emitter over NATS (~20 s, full sync 60 s); route TTL 120 s.
  The router retries another backend (up to 3 attempts) if one is gone.

## Failures and what admins see

- **Failed canary** (task log):
  `Error: 'diego-cell/<uuid> (0)' is not running after update. Review logs for failed jobs: rep`
  then `Expected task 'N' to succeed but state is 'error'`; `bosh instances` shows **failing**.
- **Stuck drain**: the task sits on `executing drain`; rep gives up at 600 s, Gorouter at 900 s.
- **VM doesn't come back**: `Timed out pinging VM '<vm-cid>' with agent '<agent-id>' after 600
  seconds`; `bosh instances` shows **unresponsive agent**; `bosh cck` offers Skip / Reboot VM /
  Recreate VM / Delete VM reference / Reattach disk.
- **Resurrector** (Ops Manager "Enable VM Resurrector Plugin", off by default in OSS) recreates
  missing VMs after 60 s without heartbeats, but **cannot run during a deploy** ("Unable to get
  deployment lock, maybe a deployment is in progress"). It pauses in "meltdown" (≥20% and ≥5
  instances down within 600 s). On vSphere it **can't recover VMs on a failed ESXi host unless
  vSphere HA is on**.
- `bosh instances` states: running, failing, starting, stopped, unknown, unresponsive agent.

## Errands (EAR 11.0)

- Post-deploy errands run "after the product installs but before Tanzu Operations Manager makes
  the product available for use". Order: Smoke Test, Usage Service, Offline Docs, Apps Manager,
  Notifications, Notifications UI, App Autoscaler, App Autoscaler Smoke Test, Metric Registrar
  Smoke Test, NFS Broker, SMB Broker, Rotate CC Database Key.
- Each errand can be On/Off in the tile's Errands pane (saved) or for one run in Review Pending
  Changes. Ops Manager runs all by default. Broadcom recommends Apps Manager Off after its first
  deploy and turning off unused post-deploy errands to save upgrade time.
- **Known issue:** the Push Usage Service errand "can run for hours" in EAR 11.0.0–11.0.5 and
  10.4.6–10.4.11; workaround: deselect it in Review Pending Changes.

## When Apply Changes fails (Ops Manager)

- **Change Log** page: each Apply Changes with STATUS, per-product ACTION (ADDED, UPDATED,
  DELETED, NO CHANGES, FAILED) and a LOGS button for the full **Installation Log**, which carries
  the BOSH task output (e.g. "Error: 'mysql_monitor/<uuid> (0)' is not running after update.
  Review logs for failed jobs: replication-canary."); some failures only show "Exited with 1".
  Exact UI banner wording is UNCONFIRMED.
- Pending changes are **retained** for the next deployment. Retry: "Click Install or Review
  Pending Changes, then click Apply Changes again, and the system might resolve a problem on its
  own." Since OM 3.3 a failed recreate resumes where it stopped ("VM Recreate Threshold", 24 h).
  Optional "Enable bosh deploy retries" (up to 5).
- The dashboard's **Revert** discards staged changes back to the last successful installation —
  it is **not** a software rollback.

## Backups and other timing notes (Ops Manager / EAR)

- BBR: `bbr director … pre-backup-check` / `backup`; `bbr deployment --deployment cf-… pre-backup-check`
  / `backup` (EAR Backup Restore Node set to 1 instance). EAR backups take "a few minutes to
  several hours", and **Cloud Controller is unavailable during the backup lock** (cf push etc.).
- A fresh EAR install "generally takes a minimum of 90 minutes".
- EAR Networking pane: "Gorouter drain timeout" (default 900 s), load balancer healthy /
  unhealthy thresholds (defaults UNCONFIRMED); after a restart the router answers health checks
  with 503 for 20 s while preloading routes.
- App Containers pane: "Maximum in-flight container starts" (default 200; 0 = no limit).
  No tile field for the evacuation timeout was found (UNCONFIRMED).
