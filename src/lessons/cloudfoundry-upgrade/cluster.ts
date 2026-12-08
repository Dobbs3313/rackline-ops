import type { ClusterSpec, FormFactor, HostSpec, Id, MachineRole, MachineSpec } from "../../core/contracts";
import { withRackNetwork } from "../../core/network";

/**
 * Editable configuration and defaults for Lesson 2:
 * Upgrading a Cloud Foundry (Elastic Application Runtime / Ops Manager) foundation on vSphere.
 *
 * All platform behaviors and version rules come strictly from docs/cloudfoundry-upgrade-facts.md.
 * In Cloud Foundry, `capacityCpu` / `cpuPerReplica` represent Diego cell memory in GB.
 */
export const CLOUDFOUNDRY_LESSON_CONFIG = {
  opsManagerFromVersion: "3.3.11",
  opsManagerToVersion: "11.0.4",
  boshDirectorVersion: "283.1.22",
  vsphereCpiVersion: "1.1.5",
  earFromVersion: "10.4.11",
  earToVersion: "11.0.5",
  /** Config-only previous stemcell build (never stated as verified fact in captions). */
  fromStemcell: "Jammy 1.9060",
  toStemcell: "Jammy 1.9073",
  /** Default Diego cell memory in GB (~24.4% foundation headroom across 9 cells for 68 GB of apps). */
  defaultCellMemoryGb: 10,
  /** Shrunk cell memory in GB for Scenario 3 (~5.6% headroom so evacuation fails with insufficient memory). */
  tightCellMemoryGb: 8,
} as const;

export const CLOUDFOUNDRY_TIMING_DEFAULTS = {
  precheckSeconds: 90,
  opsManagerSwapSeconds: 900,
  importTilesSeconds: 120,
  boshDirectorSeconds: 600,
  preStopSeconds: 10,
  jobDrainDefaultSeconds: 10,
  gorouterDrainWaitSeconds: 20,
  gorouterDrainActiveSeconds: 10,
  gorouterPreloadWaitSeconds: 20,
  jobStopSeconds: 20,
  vmRecreateSeconds: 240,
  watchLowSeconds: 30,
  watchHighSeconds: 300,
  jobStartReadyOffsetSeconds: 5,
  diegoEvacTimeoutSeconds: 600,
  agentPingTimeoutSeconds: 600,
  instanceStartSeconds: 15,
  errandDurationSeconds: 90,
  usageServiceLongErrandSeconds: 7200,
} as const;

export interface BoshGroupDeployConfig {
  id: Id;
  name: string;
  order: number;
  canaries: number;
  maxInFlight: number | `${number}%`;
  serial: boolean;
  /** Group runs during EAR `bosh deploy` (false for Ops Manager / BOSH Director appliances). */
  inEarDeploy: boolean;
}

const HOSTS: HostSpec[] = [
  // Rack A = AZ z1
  { id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z1" },
  { id: "esxi-a2", name: "esxi-a2", rackId: "rack-a", slotU: 22, formFactor: "2U", model: "2U Gen11-class", zone: "z1" },
  { id: "esxi-a3", name: "esxi-a3", rackId: "rack-a", slotU: 16, formFactor: "2U", model: "2U Gen11-class", zone: "z1" },
  // Rack B = AZ z2
  { id: "esxi-b1", name: "esxi-b1", rackId: "rack-b", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z2" },
  { id: "esxi-b2", name: "esxi-b2", rackId: "rack-b", slotU: 22, formFactor: "2U", model: "2U Gen11-class", zone: "z2" },
  { id: "esxi-b3", name: "esxi-b3", rackId: "rack-b", slotU: 16, formFactor: "2U", model: "2U Gen11-class", zone: "z2" },
  // Rack C = AZ z3
  { id: "esxi-c1", name: "esxi-c1", rackId: "rack-c", slotU: 28, formFactor: "2U", model: "2U Gen11-class", zone: "z3" },
  { id: "esxi-c2", name: "esxi-c2", rackId: "rack-c", slotU: 22, formFactor: "2U", model: "2U Gen11-class", zone: "z3" },
  { id: "esxi-c3", name: "esxi-c3", rackId: "rack-c", slotU: 16, formFactor: "2U", model: "2U Gen11-class", zone: "z3" },
];

const HOST_BY_ID = new Map(HOSTS.map((h) => [h.id, h]));

export function createVmOnHost(params: {
  id: Id;
  name: string;
  role: MachineRole;
  groupId: Id;
  hostId: Id;
  capacityCpu?: number;
}): MachineSpec {
  const host = HOST_BY_ID.get(params.hostId);
  if (!host) {
    throw new Error(`Unknown host "${params.hostId}" for VM "${params.id}".`);
  }
  return {
    id: params.id,
    name: params.name,
    role: params.role,
    groupId: params.groupId,
    rackId: host.rackId,
    slotU: host.slotU,
    formFactor: host.formFactor as FormFactor,
    model: host.model,
    capacityCpu: params.capacityCpu ?? 0,
    hostServerId: host.id,
    zone: host.zone,
  };
}

/**
 * Fixed EAR component order from docs/cloudfoundry-upgrade-facts.md,
 * preceded by Ops Manager and BOSH Director management VMs.
 */
export const CLOUDFOUNDRY_GROUP_CONFIGS: readonly BoshGroupDeployConfig[] = [
  { id: "ops_manager", name: "ops_manager", order: 1, canaries: 0, maxInFlight: 1, serial: true, inEarDeploy: false },
  { id: "bosh_director", name: "bosh_director", order: 2, canaries: 0, maxInFlight: 1, serial: true, inEarDeploy: false },
  { id: "nats", name: "nats", order: 3, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "blobstore", name: "blobstore", order: 4, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "mysql_proxy", name: "mysql_proxy", order: 5, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "mysql", name: "mysql", order: 6, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "diego_database", name: "diego_database", order: 7, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "uaa", name: "uaa", order: 8, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "cloud_controller", name: "cloud_controller", order: 9, canaries: 1, maxInFlight: "15%", serial: true, inEarDeploy: true },
  { id: "cloud_controller_worker", name: "cloud_controller_worker", order: 10, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "diego_brain", name: "diego_brain", order: 11, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "router", name: "router", order: 12, canaries: 1, maxInFlight: "15%", serial: true, inEarDeploy: true },
  { id: "tcp_router", name: "tcp_router", order: 13, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "mysql_monitor", name: "mysql_monitor", order: 14, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "diego_cell", name: "diego_cell", order: 15, canaries: 1, maxInFlight: "4%", serial: true, inEarDeploy: true },
  { id: "loggregator_trafficcontroller", name: "loggregator_trafficcontroller", order: 16, canaries: 1, maxInFlight: "15%", serial: true, inEarDeploy: true },
  { id: "log_cache", name: "log_cache", order: 17, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "clock_global", name: "clock_global", order: 18, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
  { id: "doppler", name: "doppler", order: 19, canaries: 1, maxInFlight: "15%", serial: true, inEarDeploy: true },
  { id: "credhub", name: "credhub", order: 20, canaries: 1, maxInFlight: 1, serial: true, inEarDeploy: true },
];

export const CLOUDFOUNDRY_UPGRADE_CLUSTER: ClusterSpec = withRackNetwork({
  fromVersion: CLOUDFOUNDRY_LESSON_CONFIG.earFromVersion,
  toVersion: CLOUDFOUNDRY_LESSON_CONFIG.earToVersion,
  racks: [
    { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42, zone: "z1" },
    { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42, zone: "z2" },
    { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42, zone: "z3" },
  ],
  hosts: HOSTS.map((h) => ({ ...h })),
  machines: [
    // Ops Manager & BOSH Director on esxi-a1
    createVmOnHost({ id: "ops_manager-0", name: "ops_manager/0", role: "control-plane", groupId: "ops_manager", hostId: "esxi-a1" }),
    createVmOnHost({ id: "bosh_director-0", name: "bosh_director/0", role: "control-plane", groupId: "bosh_director", hostId: "esxi-a1" }),

    // EAR instance groups in fixed order
    createVmOnHost({ id: "nats-0", name: "nats/0", role: "control-plane", groupId: "nats", hostId: "esxi-a2" }),
    createVmOnHost({ id: "nats-1", name: "nats/1", role: "control-plane", groupId: "nats", hostId: "esxi-b2" }),

    createVmOnHost({ id: "blobstore-0", name: "blobstore/0", role: "control-plane", groupId: "blobstore", hostId: "esxi-a1" }),

    createVmOnHost({ id: "mysql_proxy-0", name: "mysql_proxy/0", role: "control-plane", groupId: "mysql_proxy", hostId: "esxi-a3" }),
    createVmOnHost({ id: "mysql_proxy-1", name: "mysql_proxy/1", role: "control-plane", groupId: "mysql_proxy", hostId: "esxi-b3" }),

    createVmOnHost({ id: "mysql-0", name: "mysql/0", role: "control-plane", groupId: "mysql", hostId: "esxi-a2" }),
    createVmOnHost({ id: "mysql-1", name: "mysql/1", role: "control-plane", groupId: "mysql", hostId: "esxi-b2" }),
    createVmOnHost({ id: "mysql-2", name: "mysql/2", role: "control-plane", groupId: "mysql", hostId: "esxi-c2" }),

    createVmOnHost({ id: "diego_database-0", name: "diego_database/0", role: "control-plane", groupId: "diego_database", hostId: "esxi-a2" }),
    createVmOnHost({ id: "diego_database-1", name: "diego_database/1", role: "control-plane", groupId: "diego_database", hostId: "esxi-c2" }),

    createVmOnHost({ id: "uaa-0", name: "uaa/0", role: "control-plane", groupId: "uaa", hostId: "esxi-b1" }),
    createVmOnHost({ id: "uaa-1", name: "uaa/1", role: "control-plane", groupId: "uaa", hostId: "esxi-c1" }),

    createVmOnHost({ id: "cloud_controller-0", name: "cloud_controller/0", role: "control-plane", groupId: "cloud_controller", hostId: "esxi-a3" }),
    createVmOnHost({ id: "cloud_controller-1", name: "cloud_controller/1", role: "control-plane", groupId: "cloud_controller", hostId: "esxi-c3" }),

    createVmOnHost({ id: "cloud_controller_worker-0", name: "cloud_controller_worker/0", role: "control-plane", groupId: "cloud_controller_worker", hostId: "esxi-a2" }),
    createVmOnHost({ id: "cloud_controller_worker-1", name: "cloud_controller_worker/1", role: "control-plane", groupId: "cloud_controller_worker", hostId: "esxi-b3" }),

    createVmOnHost({ id: "diego_brain-0", name: "diego_brain/0", role: "control-plane", groupId: "diego_brain", hostId: "esxi-b2" }),
    createVmOnHost({ id: "diego_brain-1", name: "diego_brain/1", role: "control-plane", groupId: "diego_brain", hostId: "esxi-c3" }),

    createVmOnHost({ id: "router-0", name: "router/0", role: "infra", groupId: "router", hostId: "esxi-a1" }),
    createVmOnHost({ id: "router-1", name: "router/1", role: "infra", groupId: "router", hostId: "esxi-b1" }),
    createVmOnHost({ id: "router-2", name: "router/2", role: "infra", groupId: "router", hostId: "esxi-c1" }),

    createVmOnHost({ id: "tcp_router-0", name: "tcp_router/0", role: "infra", groupId: "tcp_router", hostId: "esxi-b1" }),

    createVmOnHost({ id: "mysql_monitor-0", name: "mysql_monitor/0", role: "control-plane", groupId: "mysql_monitor", hostId: "esxi-c2" }),

    // 9 Diego cells: 3 per AZ, one per host (capacityCpu = memory in GB)
    createVmOnHost({ id: "diego_cell-0", name: "diego_cell/0", role: "worker", groupId: "diego_cell", hostId: "esxi-a1", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),
    createVmOnHost({ id: "diego_cell-1", name: "diego_cell/1", role: "worker", groupId: "diego_cell", hostId: "esxi-a2", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),
    createVmOnHost({ id: "diego_cell-2", name: "diego_cell/2", role: "worker", groupId: "diego_cell", hostId: "esxi-a3", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),
    createVmOnHost({ id: "diego_cell-3", name: "diego_cell/3", role: "worker", groupId: "diego_cell", hostId: "esxi-b1", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),
    createVmOnHost({ id: "diego_cell-4", name: "diego_cell/4", role: "worker", groupId: "diego_cell", hostId: "esxi-b2", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),
    createVmOnHost({ id: "diego_cell-5", name: "diego_cell/5", role: "worker", groupId: "diego_cell", hostId: "esxi-b3", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),
    createVmOnHost({ id: "diego_cell-6", name: "diego_cell/6", role: "worker", groupId: "diego_cell", hostId: "esxi-c1", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),
    createVmOnHost({ id: "diego_cell-7", name: "diego_cell/7", role: "worker", groupId: "diego_cell", hostId: "esxi-c2", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),
    createVmOnHost({ id: "diego_cell-8", name: "diego_cell/8", role: "worker", groupId: "diego_cell", hostId: "esxi-c3", capacityCpu: CLOUDFOUNDRY_LESSON_CONFIG.defaultCellMemoryGb }),

    createVmOnHost({ id: "loggregator_trafficcontroller-0", name: "loggregator_trafficcontroller/0", role: "control-plane", groupId: "loggregator_trafficcontroller", hostId: "esxi-a3" }),
    createVmOnHost({ id: "loggregator_trafficcontroller-1", name: "loggregator_trafficcontroller/1", role: "control-plane", groupId: "loggregator_trafficcontroller", hostId: "esxi-c2" }),

    createVmOnHost({ id: "log_cache-0", name: "log_cache/0", role: "control-plane", groupId: "log_cache", hostId: "esxi-b1" }),
    createVmOnHost({ id: "log_cache-1", name: "log_cache/1", role: "control-plane", groupId: "log_cache", hostId: "esxi-c1" }),

    createVmOnHost({ id: "clock_global-0", name: "clock_global/0", role: "control-plane", groupId: "clock_global", hostId: "esxi-c1" }),

    createVmOnHost({ id: "doppler-0", name: "doppler/0", role: "control-plane", groupId: "doppler", hostId: "esxi-a3" }),
    createVmOnHost({ id: "doppler-1", name: "doppler/1", role: "control-plane", groupId: "doppler", hostId: "esxi-b3" }),

    createVmOnHost({ id: "credhub-0", name: "credhub/0", role: "control-plane", groupId: "credhub", hostId: "esxi-b3" }),
    createVmOnHost({ id: "credhub-1", name: "credhub/1", role: "control-plane", groupId: "credhub", hostId: "esxi-c3" }),
  ],
  groups: CLOUDFOUNDRY_GROUP_CONFIGS.map((g) => ({
    id: g.id,
    name: g.name,
    maxUnavailable: typeof g.maxInFlight === "number" ? g.maxInFlight : 1,
  })),
  // Workloads represent Cloud Foundry app instances on Diego cells; cpuPerReplica = memory in GB.
  workloads: [
    { id: "storefront", name: "storefront", kind: "app", replicas: 4, cpuPerReplica: 4, colorIndex: 0, sloTarget: 0.995 },
    { id: "payments", name: "payments", kind: "app", replicas: 3, cpuPerReplica: 4, colorIndex: 1, sloTarget: 0.995 },
    { id: "orders", name: "orders", kind: "app", replicas: 3, cpuPerReplica: 4, colorIndex: 2, sloTarget: 0.99 },
    { id: "catalog", name: "catalog", kind: "app", replicas: 2, cpuPerReplica: 4, colorIndex: 3, sloTarget: 0.99 },
    { id: "notifications", name: "notifications", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 4, sloTarget: 0.99 },
    { id: "reports", name: "reports", kind: "app", replicas: 2, cpuPerReplica: 4, colorIndex: 5, sloTarget: 0.98 },
    { id: "search", name: "search", kind: "app", replicas: 2, cpuPerReplica: 2, colorIndex: 6, sloTarget: 0.99 },
    { id: "legacy-billing", name: "legacy-billing", kind: "app", replicas: 1, cpuPerReplica: 4, colorIndex: 7, sloTarget: 0.995 },
  ],
});
