import type { LessonDefinition } from "../../core/contracts";
import { CLOUDFOUNDRY_CELL_FAILURE_CLUSTER } from "./cluster";

export const CLOUDFOUNDRY_CELL_FAILURE_LESSON: LessonDefinition = {
  id: "cloudfoundry-cell-failure",
  title: "When a Diego Cell Dies — Cloud Foundry Self-Healing",
  platformId: "cloudfoundry-selfheal",
  summary:
    "Watch and operate Cloud Foundry's two self-healing layers on vSphere (Ops Manager 11.0 / EAR 11.0): " +
    "Diego replaces lost app instances within about a minute, while BOSH Health Monitor, the Resurrector, " +
    "and bosh cck replace dead VMs — with meltdown protection, capacity headroom, host failures, and app crashes.",
  available: true,
  catalog: {
    platform: "Cloud Foundry",
    activity: "self-healing",
    level: "Intermediate",
    minutes: 5,
    objectives: [
      "Separate Cloud Foundry's two self-healing layers: Diego replaces lost app instances in about a minute, while BOSH replaces the dead VM minutes later",
      "Trace a cell loss step by step: Locket presence expiry, BBS convergence, Suspect records, auction placement, Gorouter retries, and an empty recreated cell",
      "Apply the 35 % free memory rule across three AZs and see how stale UNCLAIMED instances place themselves once room returns",
      "Use bosh instances, bosh tasks --recent --all, and bosh cck interactively — and know why --auto skips unresponsive agents",
      "Recognize the Resurrector's limits: deployment locks during Apply Changes, meltdown during an AZ outage, and dead ESXi hosts without vSphere HA",
      "Distinguish crashing apps (crash restart backoff, cf events audit.app.process.crash, CrashedActualLRPs) from platform or cell failures",
    ],
    skills: [
      "Diego BBS & Auction",
      "BOSH Resurrector",
      "bosh cck",
      "Meltdown protection",
      "vSphere HA",
      "Crash backoff",
    ],
  },
  scenarios: [
    {
      id: "cell-dies-heals",
      hotkey: "1",
      title: "A cell dies, everything heals",
      summary:
        "diego_cell/4 (z2) crashes. Watch Diego replace its apps within about 45 s, then BOSH Health Monitor and the Resurrector recreate the VM — which comes back empty.",
    },
    {
      id: "resurrector-off-cck",
      hotkey: "2",
      title: "Resurrector off — fix it by hand",
      summary:
        "Same cell failure with the Resurrector disabled. Apps still heal, but the VM stays unresponsive agent until you diagnose and fix it with bosh cck (avoiding --auto).",
    },
    {
      id: "not-enough-room",
      hotkey: "3",
      title: "Not enough room",
      summary:
        "Tight foundation (~8 % free). Replacements stay down with insufficient resources: memory and single-instance admin-portal goes down until capacity returns.",
    },
    {
      id: "esxi-host-fails",
      hotkey: "4",
      title: "A whole ESXi host fails (no vSphere HA)",
      summary:
        "esxi-b2 dies with 4 VMs. The Resurrector cannot delete VMs on a dead host; remove the host from vCenter inventory before bosh cck (or compare with vSphere HA on).",
    },
    {
      id: "az-dark-meltdown",
      hotkey: "5",
      title: "An AZ goes dark → meltdown",
      summary:
        "Rack B / z2 loses power (14 of 41 VMs down). Diego moves apps to z1/z3; BOSH enters meltdown (>= 5 and >= 20 %) and holds off until power returns ~25 min later.",
    },
    {
      id: "crashing-app",
      hotkey: "6",
      title: "The crashing app",
      summary:
        "A broken payments release crashes on start (Exited with status 1). Follow crash restart backoff and cf events — and roll back the app instead of recreating cells.",
    },
    {
      id: "cell-dies-during-apply",
      hotkey: "7",
      title: "A cell dies during Apply Changes",
      summary:
        "diego_cell/7 crashes mid-stemcell rollout. Diego heals apps, but the deployment lock blocks the Resurrector until the deploy times out and you recover via bosh cck.",
    },
    {
      id: "bad-night-challenge",
      hotkey: "8",
      title: "Challenge — the bad night",
      summary:
        "A cell dies with Resurrector off and tight capacity, followed by a crashing app. Diagnose both layers with bosh and cf commands and apply the right fix each time.",
    },
  ],
  cluster: CLOUDFOUNDRY_CELL_FAILURE_CLUSTER,
};

export {
  CF_SELFHEAL_GROUP_CONFIGS,
  CF_SELFHEAL_LESSON_CONFIG,
  CF_SELFHEAL_TIMINGS,
  CF_SELFHEAL_WORKLOADS,
  CLOUDFOUNDRY_CELL_FAILURE_CLUSTER,
  NORMAL_INITIAL_PLACEMENTS,
  TIGHT_INITIAL_PLACEMENTS,
  createSpareDiegoCell,
} from "./cluster";
export type { CfSelfHealTimingConfig, InitialInstancePlacement } from "./cluster";
