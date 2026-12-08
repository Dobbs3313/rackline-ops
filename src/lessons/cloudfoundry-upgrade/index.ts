import type { LessonDefinition } from "../../core/contracts";
import { CLOUDFOUNDRY_UPGRADE_CLUSTER } from "./cluster";

export const CLOUDFOUNDRY_UPGRADE_LESSON: LessonDefinition = {
  id: "cloudfoundry-bosh-upgrade",
  title: "Cloud Foundry (Ops Manager / BOSH) Upgrade",
  platformId: "cloudfoundry",
  summary:
    "Upgrade Ops Manager (3.3.11 → 11.0.4) and Elastic Application Runtime (10.4.11 → 11.0.5) on vSphere: " +
    "BOSH canaries, AZ-by-AZ max_in_flight, stemcell VM recreation (Jammy 1.9073), and Diego cell evacuation.",
  available: true,
  catalog: {
    platform: "Cloud Foundry",
    activity: "upgrade",
    level: "Intermediate",
    minutes: 12,
    objectives: [
      "Follow the foundation upgrade order: pre-checks and backups, Ops Manager VM swap, tile and stemcell import, Review Pending Changes, and Apply Changes",
      "Trace Apply Changes underneath: one bosh deploy per tile, ordered instance groups, canaries first, AZ-by-AZ max in flight, and stemcell VM recreation",
      "See how Diego cell evacuation (EVACUATING, UNCLAIMED, 600 s timeout) keeps apps serving and why spare capacity and instance counts matter",
      "Diagnose and recover from failed canaries, insufficient Diego capacity, slow singletons, failed vSphere hosts (bosh cck), and multi-hour errands",
      "Apply version upgrade rules: no skipping EAR minors, avoid EAR 11.0.0, and use Ops Manager jump upgrades",
    ],
    skills: [
      "Ops Manager",
      "BOSH",
      "Canaries",
      "Diego evacuation",
      "Stemcells",
      "max_in_flight",
    ],
  },
  scenarios: [
    {
      id: "happy-path",
      hotkey: "1",
      title: "Happy path",
      summary:
        "Full foundation upgrade: pre-checks, Ops Manager swap, tile/stemcell import, Review Pending Changes, BOSH Director, EAR deploy, and errands.",
    },
    {
      id: "canary-fails",
      hotkey: "2",
      title: "Canary fails",
      summary:
        "First diego_cell canary fails canary_watch_time (rep job). Deploy halts in a mixed state while apps and remaining cells stay safe.",
    },
    {
      id: "insufficient-capacity",
      hotkey: "3",
      title: "Not enough Diego capacity",
      summary:
        "Low cell memory headroom leaves replacements UNCLAIMED (insufficient resources: memory); after 600 s old copies stop and go DOWN.",
    },
    {
      id: "singleton-app",
      hotkey: "4",
      title: "The singleton app",
      summary:
        "legacy-billing (1 instance) evacuates: healthy replacement keeps it up, while slow startup past the 600 s timeout causes a short outage.",
    },
    {
      id: "host-failure",
      hotkey: "5",
      title: "Host fails during recreate",
      summary:
        "vSphere host fails under a recreating VM (unresponsive agent after 600 s). Recover with bosh cck → Recreate VM, then Apply Changes.",
    },
    {
      id: "diego-max-in-flight",
      hotkey: "6",
      title: "Diego max in flight",
      summary:
        "Add spare Diego cells and raise max_in_flight above the 4% default to trade spare headroom for a much faster rollout.",
    },
    {
      id: "version-traps",
      hotkey: "7",
      title: "Version traps",
      summary:
        "Refuses EAR 11.0.0 and minor-version skips (10.2 → 11.0), while permitting 10.4.11 → 11.0.5 and Ops Manager jump upgrades.",
    },
    {
      id: "errand-runs-hours",
      hotkey: "8",
      title: "The errand that runs for hours",
      summary:
        "Leaving Push Usage Service enabled triggers the multi-hour known issue in EAR 11.0.5; deselect it in Review Pending Changes.",
    },
  ],
  cluster: CLOUDFOUNDRY_UPGRADE_CLUSTER,
};

export {
  CLOUDFOUNDRY_GROUP_CONFIGS,
  CLOUDFOUNDRY_LESSON_CONFIG,
  CLOUDFOUNDRY_TIMING_DEFAULTS,
  CLOUDFOUNDRY_UPGRADE_CLUSTER,
  createVmOnHost,
} from "./cluster";
export type { BoshGroupDeployConfig } from "./cluster";
