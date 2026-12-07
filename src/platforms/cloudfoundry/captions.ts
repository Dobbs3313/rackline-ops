import type { Caption } from "../../core/contracts";

export const CLOUDFOUNDRY_CAPTIONS = {
  prechecksStart(omFrom: string, omTo: string, earFrom: string, earTo: string): Caption {
    return {
      title: `Pre-checks: verifying Ops Manager ${omFrom} → ${omTo} & EAR ${earFrom} → ${earTo}`,
      body:
        `Before upgrading Elastic Application Runtime (formerly Tanzu Platform for Cloud Foundry / TAS), ` +
        `the admin runs the Ops Manager pre-upgrade checklist: BOSH Backup and Restore (BBR) backups of Director and EAR, ` +
        `Export Installation Settings, Upgrade Planner compatibility, certificate expiry, Director disk space (<50% used, >=20 GB free), ` +
        `bosh cck --report, bosh instances --ps, Diego capacity KPIs, and clean previous install logs.`,
      term: {
        word: "BOSH Backup and Restore (BBR)",
        meaning:
          "Backs up the BOSH Director, blobstore, and EAR state before upgrading. Remember: Cloud Controller API (cf push, etc.) is unavailable during the EAR backup lock.",
      },
    };
  },

  precheckCapacityWarning(remainingGb: number, totalGb: number): Caption {
    return {
      title: `Pre-check warning: low Diego capacity (${remainingGb} GB / ${totalGb} GB free)`,
      body:
        `Diego KPI rep.CapacityRemainingMemory shows very little spare memory (${remainingGb} GB across 9 cells). ` +
        `When a Diego cell drains, its apps need room on the remaining cells — proceeding without adding cells risks DOWN app instances.`,
      term: {
        word: "rep.CapacityRemainingMemory",
        meaning:
          "Diego cell metric tracking remaining allocatable app memory. Keep enough headroom to survive losing cells during rolling updates and at least one AZ.",
      },
    };
  },

  opsManagerSwap(omFrom: string, omTo: string): Caption {
    return {
      title: `Phase 2: Swapping Ops Manager VM (${omFrom} → ${omTo})`,
      body:
        `After exporting Installation Settings (and keeping the decryption passphrase), the old Ops Manager ${omFrom} VM is powered off, ` +
        `the new ops-manager-vsphere-${omTo}.ova is deployed on esxi-a1, and the existing installation is imported. ` +
        `Never roll back by restarting the old Ops Manager VM.`,
      term: {
        word: "Ops Manager VM swap",
        meaning:
          "Ops Manager upgrades by deploying a fresh OVA VM and importing the exported settings + passphrase — never by booting the old VM again after import.",
      },
    };
  },

  importTilesAndStemcells(earTo: string, toStemcell: string): Caption {
    return {
      title: `Phase 3: Importing EAR ${earTo} tile & stemcell ${toStemcell}`,
      body:
        `The admin uploads the EAR ${earTo} tile and Ubuntu ${toStemcell} ESM stemcell to the Stemcell Library. ` +
        `Each tile is tied to one stemcell line, and floating stemcells move within a line only (missing stemcells block deploy).`,
      term: {
        word: "Stemcell",
        meaning:
          `The base Linux VM image (Ubuntu ${toStemcell} here) used by BOSH to create VMs. A stemcell change recreates every VM in the deployment.`,
      },
    };
  },

  versionRejected1100(): Caption {
    return {
      title: "Refused: EAR 11.0.0 must not be installed",
      body:
        `Release note: "Do not upgrade to 11.0.0. Upgrade directly to 11.0.1 or later." ` +
        `Select EAR 11.0.5 instead.`,
    };
  },

  versionRejectedMinorSkip(): Caption {
    return {
      title: "Refused: cannot skip EAR minor versions (10.2 → 11.0)",
      body:
        `EAR docs forbid skipping minor versions. Broadcom's Upgrade Planner requires stepping ` +
        `10.2.21 → 10.4.11 → 11.0.5, with each EAR hop in its own Apply Changes. From 10.4.11, 11.0.5 is a valid single step.`,
      term: {
        word: "Upgrade Planner",
        meaning:
          "Broadcom's compatibility tool defining supported multi-hop upgrade paths for Ops Manager and tiles like EAR.",
      },
    };
  },

  reviewPendingChanges(earTo: string, toStemcell: string): Caption {
    return {
      title: "Phase 4: Review Pending Changes",
      body:
        `Inspect staged tiles (BOSH Director is always included; EAR ${earTo} is selected), "See Changes" diffs ` +
        `(stemcell ${toStemcell} changed → every VM will be recreated), leaf-certificate rotation, and errands ` +
        `(Push Usage Service has a multi-hour known issue in EAR 11.0.5 — deselect it unless needed).`,
    };
  },

  applyDirector(omTo: string, directorVer: string, cpiVer: string): Caption {
    return {
      title: `Phase 5: Apply Changes — updating BOSH Director first`,
      body:
        `Apply Changes applies all selected tiles in a single transaction and transmits changes to BOSH. ` +
        `BOSH Director (Ops Manager ${omTo}, Director ${directorVer}, vSphere CPI ${cpiVer}) always updates first before any tile deployment runs.`,
      term: {
        word: "BOSH Director",
        meaning:
          "The orchestrator inside Ops Manager that provisions VMs on vSphere, monitors agent health, and executes rolling updates instance group by instance group.",
      },
    };
  },

  applyEarStart(earTo: string, toStemcell: string): Caption {
    return {
      title: `Phase 6: Apply Changes — EAR ${earTo} BOSH deploy`,
      body:
        `BOSH runs one "bosh deploy" across EAR's 18 instance groups in fixed order (NATS → Blobstore → MySQL → BBS → UAA → CC → Diego Brain → Gorouter → Diego Cell → Logging → CredHub). ` +
        `Because stemcell ${toStemcell} changed, every VM will be recreated.`,
    };
  },

  groupCanaryStart(groupName: string, az: string, vmName: string): Caption {
    return {
      title: `Canary in ${groupName} (${az}): ${vmName}`,
      body:
        `BOSH updates canary VM ${vmName} first — and ONLY in the first availability zone (${az}). ` +
        `BOSH waits for all canaries to pass their watch time before touching any other VM in ${groupName}.`,
      term: {
        word: "Canary",
        meaning:
          "The first VM(s) updated in an instance group (always in the first AZ). If a canary fails watch checks, BOSH halts immediately to limit blast radius.",
      },
    };
  },

  groupRollingAz(groupName: string, az: string, maxInFlight: number, maxInFlightRule: string): Caption {
    return {
      title: `Rolling ${groupName} in ${az} (max_in_flight: ${maxInFlight} per AZ)`,
      body:
        `Canary passed! BOSH rolls through ${groupName} strictly AZ by AZ, never starting the next AZ until all VMs in ${az} finish. ` +
        `Setting ${maxInFlightRule} computes to ${maxInFlight} non-canary VM(s) in flight per AZ (minimum 1).`,
    };
  },

  gorouterDrain(vmName: string): Caption {
    return {
      title: `Gorouter ${vmName} draining (20 s drain_wait)`,
      body:
        `${vmName} marks /health unhealthy (503) so the load balancer removes it, keeps serving for 20 s (drain_wait), ` +
        `then waits up to 900 s (drain_timeout) for active requests. On restart it waits 20 s preloading routes from Diego cells.`,
    };
  },

  diegoCellEvacuating(vmName: string, count: number): Caption {
    return {
      title: `Diego cell ${vmName} evacuating ${count} app instance(s)`,
      body:
        `Rep drain POSTs /evacuate. Diego marks the cell Evacuating, keeps old copies serving (EVACUATING), and auctions UNCLAIMED replacements ` +
        `onto cells with enough memory — preferring other AZs and cells without that app, then least loaded. Once a replacement is RUNNING, the old copy is removed.`,
      term: {
        word: "Diego evacuation",
        meaning:
          "Graceful app handoff before a cell shuts down: old instances keep serving while replacements start elsewhere, up to the 600 s evacuation timeout.",
      },
    };
  },

  diegoEvacInsufficientMemory(vmName: string, pendingCount: number): Caption {
    return {
      title: `UNCLAIMED app instances on ${vmName}: insufficient resources: memory`,
      body:
        `${pendingCount} replacement app instance(s) could not be placed ("insufficient resources: memory"). ` +
        `Old EVACUATING copies keep serving until the 600 s evacuation_timeout_in_seconds expires, then stop and go DOWN.`,
    };
  },

  diegoEvacTimeoutDown(vmName: string): Caption {
    return {
      title: `600 s evacuation timeout on ${vmName} — instances DOWN`,
      body:
        `${vmName} hit evacuation_timeout_in_seconds (600 s) and logged "failed-to-evacuate-before-timeout". ` +
        `Remaining EVACUATING copies stopped and the cell is shutting down; unplaced or slow replacements now count as DOWN.`,
    };
  },

  diegoMaxInFlightFaster(maxInFlight: number, cellCount: number): Caption {
    return {
      title: `Higher Diego max_in_flight (${maxInFlight} per AZ across ${cellCount} cells)`,
      body:
        `With spare cells added, updating ${maxInFlight} cells per AZ cuts Diego rollout batches in half with zero app downtime. ` +
        `Broadcom's scale example: 200 cells at 4% = 25 batches of 8; adding 20 cells and max_in_flight 20 = 10 batches, saving over 2.5 hours.`,
    };
  },

  canaryFailedStop(vmName: string): Caption {
    return {
      title: `Canary failed on ${vmName}: rep not running — deploy halted`,
      body:
        `${vmName} failed canary_watch_time ("is not running after update. Review logs for failed jobs: rep"). ` +
        `BOSH stops new work and Change Log records FAILED. Groups before diego_cell remain on 11.0.5 (mixed state), remaining cells stay untouched, apps stay up, and post-deploy errands do not run.`,
      term: {
        word: "Mixed state after failure",
        meaning:
          "Already-updated instances stay on the new version while untouched ones stay on the old version. Fix the problem and click Apply Changes again — Revert is NOT a software rollback.",
      },
    };
  },

  hostFailureTimeout(vmName: string, hostName: string): Caption {
    return {
      title: `Host failure on ${hostName}: ${vmName} unresponsive agent (600 s)`,
      body:
        `${hostName} failed while recreating ${vmName}: "Timed out pinging VM ... after 600 seconds" ("unresponsive agent"). ` +
        `BOSH Resurrector cannot run during a deploy ("Unable to get deployment lock") and can't recover VMs on a failed host without vSphere HA. ` +
        `Run "bosh cck" → Recreate VM onto a healthy host, then Apply Changes again.`,
      term: {
        word: "bosh cck (Cloud Check)",
        meaning:
          "Interactive BOSH repair command that scans for missing/unresponsive VMs and lets you recreate the VM on a healthy host before resuming Apply Changes.",
      },
    };
  },

  errandsStart(skipUsageService: boolean): Caption {
    return {
      title: "Phase 7: Running post-deploy errands",
      body: skipUsageService
        ? `EAR deployment succeeded! Running post-deploy errands (Smoke Test, Notifications, etc.) with Push Usage Service deselected to avoid the multi-hour hang.`
        : `EAR deployment succeeded! Running all post-deploy errands including Push Usage Service (note: known issue in EAR 11.0.5 can make Push Usage Service run for hours).`,
    };
  },

  usageServiceSlowWarning(): Caption {
    return {
      title: "Known issue: Push Usage Service errand running for hours",
      body:
        `In EAR 11.0.0–11.0.5 (and 10.4.6–10.4.11), the Push Usage Service errand can run for hours after deploy. ` +
        `Workaround: deselect Push Usage Service in Review Pending Changes before clicking Apply Changes.`,
    };
  },

  finishedSuccess(omTo: string, earTo: string, toStemcell: string): Caption {
    return {
      title: `Apply Changes complete — Ops Manager ${omTo}, EAR ${earTo}, ${toStemcell}`,
      body:
        `Every tile, instance group, and VM is running cleanly on the new release and stemcell, post-deploy errands exited with 0, and all apps remain healthy.`,
    };
  },
} as const;
