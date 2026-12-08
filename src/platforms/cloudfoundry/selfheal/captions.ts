import type { Caption } from "../../../core/contracts";

/**
 * Plain-language captions for Lesson 9:
 * "When a Diego cell dies — Cloud Foundry self-healing on vSphere".
 *
 * Strictly adheres to docs/cloudfoundry-selfheal-facts.md:
 * - `[derived]` timings use "about" (about 10–15 s, about 10–45 s, about 60–120 s, about 30–60 s)
 * - Crash restarts say "two" / "a couple" immediate restarts (never "three")
 * - Never calls "Unresponsive agent" an HM alert
 * - Never claims Diego automatically rebalances onto a recreated cell
 * - Paraphrases documentation without long verbatim quotes
 */
export const CF_SELFHEAL_CAPTIONS = {
  introHealthy(resurrectorEnabled: boolean, freePct: number): Caption {
    return {
      title: "Two-layer Cloud Foundry foundation on vSphere",
      body:
        `Ops Manager 11.0 and Elastic Application Runtime (EAR) 11.0 run 41 deployment VMs across 9 ESXi hosts and 3 AZs (z1–z3). ` +
        `Diego cells currently have ${Math.round(freePct)}% free memory; the BOSH Resurrector is ${resurrectorEnabled ? "enabled" : "disabled"}.`,
      term: {
        word: "Two-layer self-healing",
        meaning:
          "Layer 1 (Diego) replaces lost app instances on other cells within about a minute. Layer 2 (BOSH Health Monitor / Resurrector or bosh cck) replaces the dead VM minutes later.",
      },
    };
  },

  cellDied(cellName: string, hostName: string, zone: string, instanceCount: number): Caption {
    return {
      title: `${cellName} (${zone}) died on ${hostName}`,
      body:
        `${cellName} lost its guest OS and stopped refreshing its Locket presence and BOSH heartbeats. ` +
        `Its ${instanceCount} app instance(s) stopped serving. Gorouter retries failed connections (up to 3 attempts, 5 s dial timeout) onto surviving instances and prunes the dead backend on the first failed dial (with TLS backends).`,
      term: {
        word: "Locket presence",
        meaning:
          "Each Diego cell rep refreshes a 15 s presence lease every 5 s. After a VM dies, the lease expires in about 10–15 s.",
      },
    };
  },

  presenceExpired(cellName: string): Caption {
    return {
      title: `Diego presence expired for ${cellName}`,
      body:
        `About 10–15 s after ${cellName} died, its Locket presence lock expired (PresentCells dropped). ` +
        `The BBS runs its timer-driven convergence every 30 s, so replacements will be auctioned at the next pass (about 10–45 s after the VM died).`,
    };
  },

  bbsReplacementsAuctioned(cellName: string, placed: number, unclaimed: number): Caption {
    if (unclaimed === 0) {
      return {
        title: `Layer 1 (Diego): ${placed} replacement(s) auctioned`,
        body:
          `BBS convergence detected ${cellName} missing, marked its old instances Suspect, and auctioned ${placed} UNCLAIMED replacement(s). ` +
          `Diego placed them across AZs and away from cells already running each app. No app crash events are recorded in cf events.`,
        term: {
          word: "Suspect LRP",
          meaning:
            "Diego keeps a placeholder Suspect record for each instance on a missing cell until its replacement is running, then removes the Suspect record.",
        },
      };
    }
    return {
      title: `Not enough room: ${unclaimed} instance(s) UNCLAIMED`,
      body:
        `BBS detected ${cellName} missing, but ${unclaimed} replacement(s) could not fit on any single surviving cell (app memory + 32 MB proxy). ` +
        `Summed free memory across cells doesn't count — those instances sit down with "insufficient resources: memory" and re-auction every 30 s once stale.`,
      term: {
        word: "stale-unclaimed-lrp",
        meaning:
          "Every 30 s convergence pass re-auctions UNCLAIMED instances older than 30 s automatically. When room returns, they place within about 30–60 s with no operator action.",
      },
    };
  },

  diegoLayerComplete(cellName: string): Caption {
    return {
      title: "Layer 1 complete — all apps running again",
      body:
        `All replacements from ${cellName} are now running and Suspect records are cleared — within about a minute of the VM dying. ` +
        `Meanwhile, ${cellName} is still dead; Layer 2 (BOSH Health Monitor) waits for its 60 s agent timeout on a 60 s check cycle (about 60–120 s).`,
    };
  },

  hmTimedOut(cellName: string, resurrectorEnabled: boolean): Caption {
    return {
      title: `Layer 2 (BOSH HM): ${cellName} agent timed out`,
      body: resurrectorEnabled
        ? `About 60–120 s after the last heartbeat, BOSH Health Monitor raised a critical "<agent-id> has timed out" alert and notified the Resurrector ("Scan unresponsive VMs") to run a "scan and fix" task.`
        : `About 60–120 s after the last heartbeat, BOSH Health Monitor raised "<agent-id> has timed out". Because the Resurrector is off, no scan-and-fix task starts — an operator must run bosh cck.`,
      term: {
        word: "HM alert titles",
        meaning:
          "Health Monitor fires '<agent-id> has timed out' (not 'Unresponsive agent'). 'unresponsive agent' is the Process State shown by bosh instances.",
      },
    };
  },

  resurrectorRecreating(cellName: string): Caption {
    return {
      title: `BOSH Resurrector recreating ${cellName}`,
      body:
        `The Director's "scan and fix" task checked VM states, found ${cellName} unresponsive, and is now deleting and recreating the VM from the stemcell (~4.5 min). ` +
        `Note: scan-and-fix tasks are hidden from "bosh tasks --recent" unless you add "--all".`,
    };
  },

  recreatedCellEmpty(cellName: string): Caption {
    return {
      title: `${cellName} is back — and empty`,
      body:
        `BOSH finished recreating ${cellName}, and its rep is healthy again with full free memory. ` +
        `Diego does not move already-running app instances onto a recreated cell — it fills naturally with new pushes and restarts. (EAR 11.0's optional AZ rebalancing is off by default and only rebalances across AZs.)`,
      term: {
        word: "No automatic rebalancing",
        meaning:
          "Diego leaves running instances where they are to avoid unnecessary churn. An empty recreated cell is normal and healthy.",
      },
    };
  },

  // Scenario 2
  s2ResurrectorOffDiagnose(): Caption {
    return {
      title: "Resurrector is off — diagnose and fix by hand",
      body:
        `Diego already replaced the app instances, but the dead cell VM will stay "unresponsive agent" forever until you fix it. ` +
        `Check "bosh instances", then run "bosh cck" interactively and pick "4: Recreate VM and wait for processes to start". Watch out: "bosh cck --auto" skips unresponsive agents.`,
      term: {
        word: "bosh cck --auto trap",
        meaning:
          "--auto recreates missing VMs, but skips unresponsive agents because their default resolution is ignore.",
      },
    };
  },

  s2CckRecreating(cellName: string): Caption {
    return {
      title: `bosh cck recreating ${cellName}`,
      body:
        `You picked "4: Recreate VM and wait for processes to start". BOSH is running an "apply resolutions" task to recreate ${cellName} and verify its jobs start cleanly.`,
    };
  },

  // Scenario 3
  s3TightCapacityStart(freePct: number): Caption {
    return {
      title: `Tight foundation (~${Math.round(freePct)}% free memory)`,
      body:
        `EAR guidance recommends keeping about 35% free memory across three AZs so a cell or AZ loss can land cleanly. ` +
        `Here cells are packed near full (~${Math.round(freePct)}% free) — every cell has under 0.3 GB spare.`,
    };
  },

  s3AdminPortalDown(): Caption {
    return {
      title: "admin-portal is DOWN — insufficient resources: memory",
      body:
        `Single-instance admin-portal has no surviving copy, and no cell has 1 GB + 32 MB free. ` +
        `AuctioneerLRPAuctionsFailed climbs on each 30 s pass. You can scale down a non-critical app now, wait ~5 min for the Resurrector, or add Diego cells via Resource Config → Apply Changes.`,
    };
  },

  s3StaleUnclaimedRecovered(): Caption {
    return {
      title: "Capacity returned — down instances placed automatically",
      body:
        `As soon as room opened up, BBS's 30 s stale-unclaimed-lrp re-auction placed the down instances automatically (within about 30–60 s) with no manual app restart.`,
    };
  },

  // Scenario 4
  s4HostDiedNoHa(hostName: string): Caption {
    return {
      title: `ESXi host ${hostName} failed (vSphere HA off)`,
      body:
        `${hostName} went dark taking 4 VMs with it: diego_cell/4, nats/1, mysql/1, and diego_brain/0. ` +
        `Diego replaces diego_cell/4's apps on surviving cells, and the other BOSH VMs have healthy peers — but wait to see what happens when the Resurrector tries to recreate.`,
    };
  },

  s4HostDiedWithHa(hostName: string): Caption {
    return {
      title: `ESXi host ${hostName} failed (vSphere HA on)`,
      body:
        `${hostName} went dark taking 4 VMs with it: diego_cell/4, nats/1, mysql/1, and diego_brain/0. ` +
        `With vSphere HA enabled (Host Monitoring + Shut down and restart VMs), vSphere detects the failed host and prepares to restart the VMs onto healthy sibling hosts esxi-b1 and esxi-b3.`,
    };
  },

  s4ResurrectorBlockedDeadHost(hostName: string): Caption {
    return {
      title: `Resurrector blocked — dead host ${hostName}`,
      body:
        `BOSH cannot recreate a VM until the old VM is deleted, and vCenter cannot delete VMs on an unreachable ESXi host (Error resolving problem). ` +
        `Fix: in vCenter, Remove ${hostName} from Inventory, re-upload stemcells with --fix, then run bosh cck to recreate the 4 VMs on healthy z2 hosts.`,
    };
  },

  s4HostRemovedCck(hostName: string): Caption {
    return {
      title: `${hostName} removed from inventory — bosh cck recreating on healthy hosts`,
      body:
        `With ${hostName} removed from vCenter inventory and stemcells verified (--fix), bosh cck recreates all 4 VMs onto healthy sibling hosts esxi-b1 and esxi-b3 in z2.`,
    };
  },

  s4VsphereHaRecovery(hostName: string): Caption {
    return {
      title: `vSphere HA restarted ${hostName}'s VMs automatically`,
      body:
        `With vSphere HA enabled (Host Monitoring + Shut down and restart VMs), vSphere restarted all 4 VMs onto esxi-b1 and esxi-b3 before BOSH Health Monitor's about 60–120 s timeout even fired. ` +
        `BOSH docs also recommend raising agent_timeout to 180 s when running vSphere HA.`,
    };
  },

  // Scenario 5
  s5AzDark(zone: string): Caption {
    return {
      title: `Rack B / ${zone} lost power (14 of 41 VMs down)`,
      body:
        `All 3 hosts in ${zone} went dark, taking 3 Diego cells and 11 control-plane/infra VMs offline. ` +
        `Because the foundation kept > 35% free memory across 3 AZs, Diego auctions and places every displaced app instance onto z1 and z3.`,
    };
  },

  s5MeltdownEntered(unhealthy: number, total: number, pct: number): Caption {
    return {
      title: `BOSH Resurrector entered MELTDOWN (${unhealthy}/${total} = ${pct}%)`,
      body:
        `${unhealthy} of ${total} deployment agents (${pct}%) hit critical alerts within 600 s — crossing both meltdown thresholds (>= 5 instances AND >= 20%). ` +
        `HM fired severity-1 "We are in meltdown" and paused resurrection so BOSH doesn't thrash during a rack outage.`,
      term: {
        word: "Meltdown protection",
        meaning:
          "When >= 5 AND >= 20% of a deployment's agents raise critical alerts within 600 s, the Resurrector pauses automatically until VMs recover or an operator intervenes.",
      },
    };
  },

  s5PowerRestored(): Caption {
    return {
      title: "Rack B power returned (~25 min) — meltdown cleared",
      body:
        `All 3 hosts and 14 VMs in z2 booted cleanly, agents resumed 30 s heartbeats, HM alerts resolved, and meltdown cleared automatically. ` +
        `Nothing needed recreating — waiting for power instead of fighting meltdown was the right call.`,
    };
  },

  // Scenario 6
  s6AppCrashing(appName: string): Caption {
    return {
      title: `${appName} is crash-looping (Exited with status 1)`,
      body:
        `A broken ${appName} release crashes on start. Notice all 9 Diego cells and all 41 BOSH VMs are healthy: this is an app problem, not a platform failure. ` +
        `cf app shows "crashed", cf events logs audit.app.process.crash, and CrashedActualLRPs rises.`,
      term: {
        word: "Crash restart backoff",
        meaning:
          "Diego restarts a crashing instance immediately a couple of times (crashes 1 and 2), then waits 30 s, 60 s, 2 min, 4 min, 8 min, and 16 min (capped at 200 crashes; resets after 5 min healthy).",
      },
    };
  },

  s6AppBackoffClimbing(appName: string, crashCount: number, backoffSec: number): Caption {
    return {
      title: `${appName} crash #${crashCount} — backoff now ${backoffSec} s`,
      body:
        `After two immediate restarts, BBS delays each restart (30 s → 60 s → 2 min → 4 min … up to 16 min) and issues delayed restarts on 30 s convergence passes. ` +
        `Recreating Diego cells or running cf restart-app-instance won't fix broken app code — roll back the release.`,
    };
  },

  s6AppRolledBack(appName: string): Caption {
    return {
      title: `${appName} rolled back — instances healthy`,
      body:
        `Rolling back the broken ${appName} release stopped the crash loop. All 3 instances are running again and CrashedActualLRPs returned to 0 — without touching a single Diego cell.`,
    };
  },

  // Scenario 7
  s7DeployLockedCellDies(cellName: string): Caption {
    return {
      title: `${cellName} died mid-Apply Changes (deployment locked)`,
      body:
        `A stemcell Apply Changes (Jammy 1.9060 → 1.9073) is rolling through z3 (holding the BOSH deployment lock) when ${cellName} crashes. ` +
        `Layer 1 (Diego) still replaces ${cellName}'s app instances immediately — Diego does not need the BOSH lock.`,
    };
  },

  s7ResurrectorBlockedByLock(): Caption {
    return {
      title: "BOSH HM skipped locked deployment — Resurrector blocked",
      body:
        `Health Monitor logged "Skipping analyzing agents for locked deployment cf-<uuid>" and the Resurrector cannot run ("Unable to get deployment lock"). ` +
        `The deploy keeps rolling until it reaches the dead cell and hits its 600 s agent ping timeout.`,
    };
  },

  s7DeployTimedOut(cellName: string): Caption {
    return {
      title: `Apply Changes failed on ${cellName} (600 s ping timeout)`,
      body:
        `When Apply Changes reached ${cellName}, BOSH logged "Timed out pinging VM … after 600 seconds" and released the deployment lock. ` +
        `Now run bosh cck → "4: Recreate VM and wait for processes to start", then re-run Apply Changes to finish the rollout.`,
    };
  },

  // Scenario 8
  s8BadNightIncident1(): Caption {
    return {
      title: "Bad night — Incident 1: cell down, Resurrector off, tight capacity",
      body:
        `diego_cell/4 crashed with the Resurrector disabled and only ~8% free memory. ` +
        `admin-portal is DOWN with "insufficient resources: memory". Use bosh and cf commands to diagnose both layers, avoid --auto, and recreate the dead cell.`,
    };
  },

  s8BadNightIncident2(): Caption {
    return {
      title: "Bad night — Incident 2: payments starts crash-looping",
      body:
        `Right after the cell recovered, payments started crashing (Exited with status 1). ` +
        `Check cf app, cf events, and bosh instances to confirm which layer is broken — don't run bosh cck for an app bug!`,
    };
  },

  scenarioComplete(title: string, summary: string): Caption {
    return {
      title,
      body: summary,
    };
  },
} as const;
