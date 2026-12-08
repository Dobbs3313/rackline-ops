import type { ClusterSpec } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";
import {
  CLOUDFOUNDRY_GROUP_CONFIGS,
  CLOUDFOUNDRY_UPGRADE_CLUSTER,
  createVmOnHost,
  type BoshGroupDeployConfig,
} from "../cloudfoundry-upgrade/cluster";

/**
 * Editable configuration and defaults for Lesson 5:
 * Certificate rotation on a Tanzu foundation (Ops Manager 11.0 / EAR 11.0).
 *
 * All certificate lifetimes, procedures, commands, and status strings come strictly
 * from docs/cert-rotation-facts.md.
 *
 * Note on timing: no Apply Changes durations are documented in docs/cert-rotation-facts.md.
 * The durations below are lesson settings chosen so in-place job restarts are visibly
 * shorter than a stemcell VM recreate and each Apply Changes pass plays smoothly.
 */
export const CERT_ROTATION_LESSON_CONFIG = {
  opsManagerVersion: "11.0.4",
  boshDirectorVersion: "283.1.22",
  earVersion: "11.0.5",
  stemcellVersion: "Jammy 1.9073",
  maestroVersion: "11.0.14",
} as const;

export const SECONDS_PER_DAY = 86_400;

/** Verified documented certificate lifetimes from docs/cert-rotation-facts.md. */
export const DOCUMENTED_CERT_LIFETIME_DAYS = {
  opsManagerRootCa: 365 * 4, // "expires four years after creation"
  nonConfigurableLeaf: 365 * 2, // "expire after two years"
  agentMbusCert: 365 * 2, // "two years after the VM was created" (not in UI/API)
  opsManagerUiSsl: 365, // "valid for 365 days"
  opsManagerSaml: 730, // "730 days"
  diegoInstanceIdentityHours: 24, // "24 h, renewed automatically by the cell rep"
} as const;

export const CERT_ROTATION_TIMING_DEFAULTS = {
  /** Brief command / UI inspection pause in walkthrough mode (sim seconds). */
  commandStepSeconds: 20,
  /** Short narration pause between verification / debrief stages (sim seconds). */
  briefStepSeconds: 15,
  /** In-place BOSH VM pre-stop duration (sim seconds). */
  preStopSeconds: 4,
  /** Default job drain duration during in-place restart (sim seconds). */
  jobDrainSeconds: 6,
  /** Gorouter drain_wait + active drain during in-place restart (sim seconds). */
  gorouterDrainSeconds: 15,
  /** In-place job stop duration (sim seconds). */
  jobStopSeconds: 6,
  /** In-place job start + health watch duration (sim seconds). */
  jobStartSeconds: 14,
  /** Diego app instance replacement startup time during cell evacuation (sim seconds). */
  instanceStartSeconds: 10,
  /** Diego evacuation timeout (600 s). */
  diegoEvacTimeoutSeconds: 600,
  /** "Upgrade all service instances" errand duration (sim seconds; lesson setting). */
  upgradeServiceInstancesErrandSeconds: 30,
  /** BOSH agent request timeout when NATS CA is expired ("requests will time out after 600 seconds"). */
  natsAgentTimeoutSeconds: 600,
} as const;

export type CertRotationTimingConfig = {
  -readonly [K in keyof typeof CERT_ROTATION_TIMING_DEFAULTS]: number;
};

/**
 * Instance groups for Lesson 5: Lesson 2's Ops Manager + BOSH Director + EAR groups
 * plus a generic `service_instance` group representing a service tile using `/services/tls_ca`.
 */
export const CERT_ROTATION_GROUP_CONFIGS: readonly BoshGroupDeployConfig[] = [
  ...CLOUDFOUNDRY_GROUP_CONFIGS,
  {
    id: "service_instance",
    name: "service_instance",
    order: 21,
    canaries: 1,
    maxInFlight: 1,
    serial: true,
    inEarDeploy: false,
  },
];

/**
 * Reuses Lesson 2's 9 vSphere hosts across Racks A/B/C (AZs z1/z2/z3) and 43 BOSH VMs,
 * plus 2 generic service-instance VMs on the two 4-VM hosts (`esxi-b2` and `esxi-c3`)
 * so `/services/tls_ca` disruption is visible in the 3D scene and trust links.
 */
export const CERT_ROTATION_CLUSTER: ClusterSpec = withRackNetwork({
  fromVersion: CERT_ROTATION_LESSON_CONFIG.earVersion,
  toVersion: CERT_ROTATION_LESSON_CONFIG.earVersion,
  racks: CLOUDFOUNDRY_UPGRADE_CLUSTER.racks.map((r) => ({ ...r })),
  hosts: CLOUDFOUNDRY_UPGRADE_CLUSTER.hosts?.map((h) => ({ ...h })),
  machines: [
    ...CLOUDFOUNDRY_UPGRADE_CLUSTER.machines.map((m) => ({ ...m })),
    createVmOnHost({
      id: "service_instance-0",
      name: "service_instance/0",
      role: "infra",
      groupId: "service_instance",
      hostId: "esxi-b2",
    }),
    createVmOnHost({
      id: "service_instance-1",
      name: "service_instance/1",
      role: "infra",
      groupId: "service_instance",
      hostId: "esxi-c3",
    }),
  ],
  groups: CERT_ROTATION_GROUP_CONFIGS.map((g) => ({
    id: g.id,
    name: g.name,
    maxUnavailable: typeof g.maxInFlight === "number" ? g.maxInFlight : 1,
  })),
  workloads: CLOUDFOUNDRY_UPGRADE_CLUSTER.workloads.map((w) => ({
    ...w,
    disruption: w.disruption ? { ...w.disruption } : undefined,
  })),
});
