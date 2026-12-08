# Cloud Foundry self-healing — when a Diego cell, a host or an AZ dies — verified facts
(source of truth for lesson 9; builds on `docs/cloudfoundry-upgrade-facts.md`)

Checked 2026-12-08 against (pinned):
- **[BOSH]** `cloudfoundry/bosh` v284.0.0 @ `9a3f321` (`src/bosh-monitor`, `src/bosh-director`); **[AGENT]** bosh-agent
  v2.934.0 @ `3176505`; **[BCLI]** bosh-cli v7.11.3 @ `8d669f5`; **[VCPI]** bosh-vsphere-cpi-release v98.0.14 @ `fe3370d`;
  **[BDOCS]** cloudfoundry/docs-bosh @ `42499ff` (= bosh.io/docs)
- **[DR]** diego-release v2.154.0 @ `5e68784` (vendors bbs v1.35.0, locket v1.22.0); garden-runc v1.105.0;
  **[RR]** routing-release v0.402.0 @ `0e06a75` (cf-deployment v62.5.0 pins 0.400.0 — same defaults here);
  **[CC]** cloud_controller_ng @ `0276f5d` (capi 1.252.0), tps @ `83f8e4e`; **[CFCLI]** cf CLI v8.19.1 @ `2e5ae23`
- **[TD]** Broadcom TechDocs: EAR 11.0 (`…/elastic-application-runtime/11-0/eart/…`, "Last Updated October 20, 2026") and
  Ops Manager 11.0 (`vsphere-config.html`, `install-resurrector.html`, "Last Updated December 2, 2026")

**Important:** EAR 11.0 ships Broadcom's own `diego 11.2.0` build (upstream plus closed-source parts such as AZ
rebalancing), not OSS diego-release 2.154.0 [TD runtime-rn]. Every Diego/BBS code fact below is upstream behavior —
**[derived]** for EAR; fine to simulate, captions say "about". **UNCONFIRMED** = never shown as fact. Broadcom docs
aren't openly licensed: paraphrase them; quote only short phrases.

Lesson foundation: lesson 2's layout — Ops Manager 11.0, EAR 11.0 on vSphere, 9 ESXi-style hosts (`esxi-a1..c3`), 3
AZs (`z1` = Rack A, `z2` = Rack B, `z3` = Rack C), 9 Diego cells (`diego_cell/0..8`, one per host), routers, Diego
brain/database etc. as in lesson 2. **VM Resurrector on** (Ops Manager checkbox) unless a scenario says otherwise.
vSphere HA off unless a scenario says otherwise.

## 1. A Diego cell VM dies — what Diego does [DR, derived]

- Each cell's rep holds a Locket **presence** with TTL **15 s** (`diego.rep.locket.lock_ttl`), refreshed every 5 s. When
  the VM dies the presence expires about **10–15 s** later (locket logs `lock-expired`).
- The BBS converges every **30 s** (`diego.bbs.convergence.repeat_interval_in_seconds`; in bbs v1.35.0 it is purely
  timer-driven). A pass that sees instances on a missing cell logs `detected-missing-cells` and, per instance: marks the
  old instance **Suspect** (state unchanged), creates a new **UNCLAIMED** replacement and requests an auction with
  `"reason": "missing-cell"`. → replacements are auctioned about **10–45 s** after the VM dies.
- **Placement** (auction): only cells with the right stack/resources; prefers the AZ with the fewest instances of that
  app (falls through to other AZs), avoids cells already running the app, then the least-loaded cell. TD wording:
  "Availability Zones that are not already hosting other instances of the same LRP", "Diego Cells that are not already
  hosting other instances of the same LRP", "the Diego Cell that has lightest load".
- Each instance uses its app memory **plus 32 MB** (container proxy) on the cell [derived]. Placement needs one cell
  with that much free — summed free memory doesn't count.
- No room: the replacement stays **UNCLAIMED** with `insufficient resources: memory` (verified in lesson 2) and is
  **re-auctioned automatically** every convergence once it's 30 s old (`stale-unclaimed-lrp`) — when capacity returns
  it's placed within about 30–60 s, no operator action [derived].
- The Suspect record is deleted when the replacement is **RUNNING**. If the old cell comes back first with the same ID
  (a BOSH-recreated cell keeps its instance ID), the suspect is promoted back and the replacement deleted [derived;
  end-to-end UNCONFIRMED — the lesson doesn't show this race].
- **Diego doesn't move running instances back:** "Diego does not redistribute jobs that are already running on VMs."
  [docs.cloudfoundry.org diego-auction]. A recreated cell comes back **empty** and fills only with new placements.
  **EAR 11.0 exception:** optional AZ rebalancing — App Containers pane `Enable automatic rebalancing app instances
  across AZs` (off by default), `AZ imbalance threshold percentage` 10, `AZ rebalance cooldown period (seconds)` 300,
  `Maximum concurrent AZ rebalance evacuations` 20, and the `Rebalance App Instances Across AZs` errand (`rebalance_lrps`)
  [TD az-rebalancing]. It rebalances across **AZs**, not between cells in one AZ.

### What `cf app` and `cf events` show [CC, CFCLI v8.19.1, derived]

- `cf app` banner `Showing health and status for app <app> in org <org> / space <space> as <user>...`; keys `name:`,
  `requested state:`, `routes:`, `last uploaded:`, `stack:`, `buildpacks:`, then per process `type:`, `instances:`
  (`<running>/<total>`), `memory usage:` (`%dM`, e.g. `2048M`); instance table columns
  `state  since  cpu  memory  disk  logging  cpu entitlement  details  ready`; rows `#0  running  <RFC3339 UTC>  …`;
  states `running`, `starting`, `crashed`, `down`.
- During a cell loss: `running` (old, until detected) → `starting` (replacement claimed, `since` resets, `instances:`
  drops by 1) → `running`. `down` only if it can't be placed (details: the placement error). Never `crashed`.
- `cf events <app>` columns `time  event  actor  description`. **An unexpected cell loss records no app event**
  (only crashes and evacuations do) [derived].

### Routes [RR, derived]

- Route-emitters run per cell (`local_mode: true`), so nothing unregisters a dead cell's routes. Gorouter's
  `droplet_stale_threshold` (`120s`) prunes only non-TLS routes ("only non-TLS routes are ever pruned"); with TLS backends
  (the cf-deployment default; EAR's default **UNCONFIRMED**) a route to the dead instance is removed at the **first
  failed connection** (`prune-failed-endpoint`).
- Gorouter retries a failed backend: `router.backends.max_attempts` **3 = 1 try + 2 retries**; dial timeout **5 s**, so a
  request that hits the dead instance can stall up to about 5 s, then goes to another instance.

### Metrics [DR, TD monitoring-kpi]

- Cell loss: `PresentCells` and `locket.ActivePresences` drop; `SuspectCells` 1 until the suspects go;
  `LRPsRunning` dips. `LRPsMissing` and `CrashedActualLRPs` do **not** rise for a cell loss [derived].
- KPI thresholds (TD): `auctioneer.AuctioneerLRPAuctionsFailed` (per-minute delta, 5-min avg) Yellow ≥ 0.5, Red ≥ 1;
  `rep.CapacityRemainingMemory` (overall, min over 5 min) Yellow ≤ 64 GB, Red ≤ 32 GB; `rep.CapacityRemainingDisk`
  Yellow ≤ 12 GB, Red ≤ 6 GB; `bbs.LRPsMissing` Yellow ≥ 5, Red ≥ 10; `bbs.CrashedActualLRPs` dynamic.
- Capacity guidance (TD): keep enough memory/disk "so that if one host VM is down, all instances of apps can be placed on
  the remaining host VMs" and "Free space to handle one AZ going down"; scaling indicator `< average (35%)` free ("This
  threshold assumes you have three AZs") → "Deploy additional diego cells until the average free memory is 35%".

## 2. App crashes (not the platform) [bbs `restart_calculator.go`, derived]

- Restarts: crash 1 and 2 → restart immediately; crash 3 → wait **30 s**, then 60 s, 2 min, 4 min, 8 min, then **16 min**
  between every restart; after **200** crashes it stays `crashed`. Delayed restarts are issued by convergence, so up to
  ~30 s late. (The CF docs say "three" immediate restarts — the code does two; show the code's behavior, say "a couple".)
- The count resets if the instance had been running > **5 min** before it crashed.
- `cf app` shows `crashed`; each crash records `audit.app.process.crash` (actor = process type, e.g. `web`) and `app.crash`
  (actor = app name). Description: `index: 0, reason: CRASHED, cell_id: <cell-guid>, instance: <instance-guid>, exit_description: APP/PROC/WEB: Exited with status 1`
  (` (out of memory)` appended for OOM).
- `bbs.CrashedActualLRPs` rises; that's the KPI to tell app problems from platform ones (TD: check BBS and cell logs).
- `cf restart-app-instance APP_NAME INDEX` prints `Restarting instance <i> of process <type> of app <app> in org <org> / space <space> as <user>...` then `OK`.

## 3. BOSH Health Monitor and the Resurrector [BOSH, AGENT, BDOCS]

- Agents send a heartbeat every **30 s** (code; bosh.io says every minute). The HM flags an agent when it has heard nothing
  for more than `agent_timeout` **60 s**, checked every 60 s → a dead VM is flagged about **60–120 s** after its last
  heartbeat [derived]. (bosh.io/docs/vsphere-ha recommends `agent_timeout` 180 s with vSphere HA.)
- HM alerts (titles verbatim): `<agent-id> has timed out` (critical), grouped per deployment as
  `<deployment> has instances with timed out agents`; `<instance-id> has no VM` / `<deployment> has instances which do not have VMs`
  only when the Director's record has no VM. There is **no** "Unresponsive agent" alert. Severity 1 alert, 2 critical,
  3 error, 4 warning. Log form: `[ALERT] Alert @ <utc>, severity 2: <summary>`; alerts also appear in `bosh events`.
- The HM skips deployments that are locked (a deploy / Apply Changes running): `Skipping analyzing agents for locked deployment <name>`.
- **Resurrector** (Ops Manager BOSH Director tile → Director Config → `Enable VM Resurrector Plugin`; OSS default off;
  Ops Manager default **UNCONFIRMED**): on a deployment alert it raises `Scan unresponsive VMs` (warning) with summary
  `Notifying Director to scan instances: <ig>/<uuid>; deployment: '<dep>'; N of M agents are unhealthy (X%)` and asks the
  Director for a **`scan and fix`** task (result `scan and fix complete`), which recreates each unresponsive or missing VM
  and waits for its processes to start. Persistent disks are reattached.
- **Meltdown:** if at least **5** instances **and** at least **20 %** of a deployment's agents had critical alerts in the
  last **600 s**, it skips: alert `We are in meltdown` (severity 1), summary
  `Skipping resurrection for instances: <ig>/<uuid>, ...; deployment: '<dep>'; N of M agents are unhealthy (X%)`.
  While the VMs stay down their alerts keep refreshing, so meltdown lasts until they come back or the admin acts [derived].
- **Locked deployment:** scan and fix can't run during a deploy: `Unable to get deployment lock, maybe a deployment is in progress. Try again later.`
- Turning it off: `bosh update-resurrection off` (global; `Resurrector is paused` if asked to fix), resurrection config
  rules (`bosh update-config --type resurrection …`), or `bosh ignore <ig>/<id>` for one instance.
- **`bosh tasks`** shows running tasks only; `--recent` the last 30 — and scan-and-fix tasks are hidden unless you add
  `--all` (bosh.io suggests `bosh tasks --recent --all -d ''`). Columns
  `ID  State  Started At  Finished At  User  Deployment  Description  Result`.
- Time formats [BCLI `ui/fmt/time.go`, `ui/table/values.go`; BOSH `events/alert.rb`; CFCLI `util/ui/ui.go`,
  `app_summary_displayer.go`, `events_command.go`]: `bosh tasks` table times use Go `time.UnixDate`
  (`Tue Dec  8 12:02:00 UTC 2026`); the HM's `[ALERT] Alert @ …` uses Ruby `Time#utc` (`2026-12-08 12:02:00 UTC`);
  `cf app` `last uploaded:` uses `Mon 02 Jan 15:04:05 MST 2006` (`Tue 08 Dec 12:00:00 UTC 2026`), an instance's
  `since` is RFC 3339 UTC; `cf events` uses `2006-01-02T15:04:05.00-0700`. The HM's Director user in Ops Manager is
  **UNCONFIRMED** (`hm` only in BOSH's test sandbox) — show `<hm-user>`.
- Task log lines: `Task N | HH:MM:SS | Scanning N VMs: Checking VM states (00:00:10)`, `<a> OK, <b> unresponsive, <c> missing, <d> unbound`,
  `Applying problem resolutions: VM for 'diego_cell/<uuid> (4)' with cloud ID 'vm-<uuid>' is not responding. (unresponsive_agent 57): Recreate VM and wait for processes to start`.
  Failure: `Error resolving problem '<id>': <msg>`.

## 4. `bosh cck` and `bosh instances` [BOSH problem_handlers, BCLI]

- The Director classifies a VM that doesn't answer `get_state` (10 s): CPI `has_vm` false → **missing VM**, else
  **unresponsive agent**. vSphere: a VM deleted in vCenter → missing; powered off or hung → unresponsive [derived].
- `bosh cck` (`cloud-check`): a `scan cloud` task, then a table `#  Type  Description`, `N problems`, then per problem the
  options and `Continue? [yN]: `; fixes run as an `apply resolutions` task (result `N resolved`), then `Succeeded`.
  - unresponsive: `VM for 'diego_cell/<uuid> (4)' with cloud ID '<cid>' is not responding.` Options:
    `1: Skip for now`, `2: Reboot VM`, `3: Recreate VM without waiting for processes to start`,
    `4: Recreate VM and wait for processes to start`, `5: Delete VM`,
    `6: Delete VM reference (forceful; may need to manually delete VM from the Cloud to avoid IP conflicts)`.
  - missing: `VM for 'diego_cell/<uuid> (4)' with cloud ID '<cid>' missing.` Options: `1: Skip for now`,
    `2: Recreate VM without waiting for processes to start`, `3: Recreate VM and wait for processes to start`,
    `4: Delete VM reference`.
  - **`bosh cck --auto` recreates missing VMs but skips unresponsive ones** (their default is "ignore") [derived].
  - Errors: `Agent is responding now, skipping resolution`, `Agent still unresponsive after reboot`.
- `bosh instances`: columns `Instance  Process State  AZ  IPs  Deployment`; a dead cell shows `unresponsive agent`
  (process state, in red); missing values print `-`. `bosh vms` adds `VM CID  VM Type  Active  Stemcell`.
- Lesson 2's deploy-time timeout `Timed out pinging VM '<cid>' with agent '<agent>' after N seconds` still exists in v284.

## 5. vSphere host failures [BDOCS vsphere-esxi-host-failure, vsphere-ha; TD Ops Manager]

- **ESXi host dead, no vSphere HA:** "It cannot recreate a VM until the VM has been successfully deleted, and it cannot
  delete the VM because the ESXi host is unavailable." → the Resurrector's / cck's recreate fails (exact vCenter error
  **UNCONFIRMED** — show `Error resolving problem '<id>': <msg>` with a `#` comment). Documented fix: in vCenter
  **Remove from Inventory** the failed host, re-upload stemcells with `--fix`, then the Resurrector or `bosh cck`
  recreates the VMs on healthy hosts.
- **With vSphere HA** (HA on, Host Monitoring, Host Isolation "Shut down and restart VMs"; CPI v30+): HA **restarts** the
  VMs on other hosts; without it "the BOSH Resurrector will be unable to recreate the VMs without manual intervention".
  Ops Manager's Resurrector page recommends vSphere HA "because BOSH Resurrector cannot recover from a host failure".

## 6. Adding capacity [TD scaling-ert-components]

Installation Dashboard → **Elastic Application Runtime** tile → **Resource Config** → raise the **Diego Cell**
Instances → **Save** → back to the dashboard → **Review Pending Changes** → **Apply Changes** (lesson 2's Apply Changes
flow). AZ balance comes from **Assign AZ and Networks** ("Balance other jobs").

## 7. Lesson settings (examples, not Broadcom figures)

- Cell VM memory and app sizes chosen so one lost cell fits (≈ 35 % free) and scenario 3 doesn't (≈ 8 % free).
- VM recreate on vSphere ≈ 4–6 min (clone, boot, agent, jobs start); app start after placement ≈ 20–40 s.
- ESXi host repair ≈ 30 min; AZ power restore ≈ 25 min.
