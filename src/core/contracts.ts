/**
 * Shared contract between the simulation (core + platform modules + lessons),
 * the 3D scene and the overlay UI.
 *
 * Several agents build against this file in parallel. Do NOT edit it in a
 * feature branch: propose changes in your PROGRESS file and they get merged here.
 *
 * Everything here is platform-neutral. Platform modules map their own concepts
 * onto it (OpenShift ClusterOperator -> Component, MachineConfigPool -> UpdateGroup,
 * Cloud Foundry BOSH job -> Component, instance group -> UpdateGroup, ...).
 */

export type Id = string;

// ---------------------------------------------------------------------------
// Physical data center
// ---------------------------------------------------------------------------

export type FormFactor = "1U" | "2U";

export interface RackLayout {
  id: Id;
  label: string; // e.g. "Rack A"
  floorIndex: number; // left-to-right order on the data-hall floor, 0-based
  heightU: number; // 42 for a standard rack
  zone?: string; // availability zone this rack represents, e.g. "z1"
  /** "network": holds only switches and routers (spines, edge routers). Default "compute". */
  kind?: "compute" | "network";
}

export interface ServerLayout {
  id: Id; // bare metal: same id as the node on this server; hypervisor host: the host's id
  rackId: Id;
  slotU: number; // lowest U the server occupies, 1-based from the bottom
  formFactor: FormFactor;
  model: string; // display text, e.g. "1U Gen11-class"; never a vendor logo
  name?: string; // name plate for hypervisor hosts, e.g. "esxi-a1" (bare metal shows the node name)
  zone?: string; // availability zone, e.g. "z1"
}

/**
 * Network gear mounted in racks. Switches and routers are drawn like servers but are never
 * nodes: nothing is scheduled on them. Names and models are generic (no vendor names or logos).
 *
 * - "leaf-switch": top-of-rack data switch; each server has one bonded data cable to each of its
 *   rack's two leaves.
 * - "mgmt-switch": out-of-band management switch for the servers' BMC ports.
 * - "spine-switch": connects every leaf; lives in the network rack.
 * - "router": edge router between the data hall and the outside network.
 */
export type NetworkDeviceKind = "leaf-switch" | "mgmt-switch" | "spine-switch" | "router";

export interface NetworkDeviceLayout {
  id: Id;
  name: string; // name plate, e.g. "leaf-b1"
  kind: NetworkDeviceKind;
  rackId: Id;
  slotU: number; // lowest U it occupies, 1-based from the bottom
  heightU: 1 | 2;
  model: string; // generic display text, e.g. "1U 48-port 25G leaf switch"
  portCount: number; // front-panel ports to draw
}

/** One end of a cable. `port` is the NIC name on a server ("ens1f0", "bmc") or a port label on a device ("25"). */
export type LinkEnd =
  | { kind: "server"; id: Id; port: string }
  | { kind: "device"; id: Id; port: string }
  | { kind: "external"; label: string }; // leaves the room, e.g. "Upstream network"

export interface NetworkLinkLayout {
  id: Id;
  a: LinkEnd;
  b: LinkEnd;
  /** data: server ↔ leaf; mgmt: BMC ↔ mgmt switch; uplink: switch ↔ switch/router; wan: router ↔ outside. */
  role: "data" | "mgmt" | "uplink" | "wan";
  /** Server data links that are members of a bond, e.g. "bond0". */
  bond?: string;
}

/**
 * A data disk in a server's front drive bay, used by software-defined storage (Ceph via OpenShift
 * Data Foundation). The scene draws it in the server's bay; nothing else in the server is modelled.
 */
export interface DiskLayout {
  id: Id;
  serverId: Id; // ServerLayout.id
  bay: number; // 0-based front bay, left to right
  sizeTiB: number;
  model: string; // generic display text, e.g. "3.84 TB NVMe"; never a vendor name
}

/** Power/firmware state of the physical server. */
export type PowerState = "on" | "off" | "post" | "faulted";
export type HealthLed = "green" | "amber" | "red" | "off";

// ---------------------------------------------------------------------------
// Platform-neutral cluster state
// ---------------------------------------------------------------------------

export type MachineRole = "control-plane" | "worker" | "infra";

export type NodeLifecycle =
  | "ready" // schedulable or not, running workloads normally
  | "cordoned" // marked unschedulable, workloads still running
  | "draining" // evicting workloads
  | "updating" // writing the new OS image / software
  | "rebooting" // OS restarting
  | "post" // bare-metal firmware POST after the reboot
  | "not-ready" // back up but not yet Ready (e.g. kubelet starting)
  | "failed" // did not come back; needs an admin
  // VM-based platforms (BOSH): after "draining" a VM goes stopping -> recreating -> starting
  | "stopping" // jobs stopping (monit stop, post-stop)
  | "recreating" // VM being deleted and created again (e.g. new stemcell)
  | "starting"; // jobs starting and being watched until healthy

export interface NodeState {
  id: Id;
  name: string; // display name, e.g. "worker-3"
  role: MachineRole;
  groupId: Id; // the update group this node belongs to
  lifecycle: NodeLifecycle;
  schedulable: boolean;
  version: string; // platform version this node currently runs
  targetVersion?: string; // set while an update for this node is pending/in progress
  progress?: number; // 0..1 for long steps ("updating", "post")
  power: PowerState;
  healthLed: HealthLed;
  capacityCpu: number;
  allocatedCpu: number;
  /** Memory, for lessons where it limits placement (guest VMs need room on a migration target). */
  capacityMemoryGiB?: number;
  allocatedMemoryGiB?: number;
  /** Set when this node is a VM: the physical server (hypervisor host) it runs on. */
  hostServerId?: Id;
  zone?: string; // availability zone
  /** The current step in the platform's own words, e.g. "executing drain", "starting jobs". */
  activity?: string;
  /**
   * The node's Ready condition status as `oc describe node` shows it. "Unknown" means the kubelet
   * stopped reporting (e.g. the node lost its network); lifecycle is then "not-ready".
   */
  readyCondition?: "True" | "False" | "Unknown";
  /** Taints exactly as `oc describe node` lists them, e.g. "node.kubernetes.io/unreachable:NoExecute". */
  taints?: string[];
  /** True while the cluster cannot reach this node at all (no working network path). */
  unreachable?: boolean;
  /** Certificate trust on this node (certificate rotation lessons). */
  trust?: {
    trusts: Id[]; // CertificateState ids of the CA versions this node trusts
    leafSignedBy?: Id; // CA version that signed this node's own leaf certificate
  };
  /**
   * Capacity lessons: what the node really uses, as `kubectl top node` shows it. (capacityCpu /
   * capacityMemoryGiB are allocatable; allocatedCpu / allocatedMemoryGiB are the summed requests.)
   */
  usedCpu?: number;
  usedMemoryGiB?: number;
  /** Pressure conditions that are currently True (besides Ready), e.g. ["MemoryPressure"]. */
  pressure?: NodePressureCondition[];
  /**
   * false: a racked, powered server that is not part of the cluster yet (not in `kubectl get nodes`,
   * e.g. before `kubeadm join`). The scene draws it as a spare server; node lists, capacity totals and
   * scheduling skip it. Unset or true: a normal node.
   */
  joined?: boolean;
}

/** Kubernetes node conditions the kubelet sets under resource pressure. */
export type NodePressureCondition = "MemoryPressure" | "DiskPressure" | "PIDPressure";

/** Kubernetes Pod QoS class (`kubectl describe pod` "QoS Class"). */
export type QosClass = "Guaranteed" | "Burstable" | "BestEffort";

/**
 * "evacuating": an old copy that keeps serving while its replacement starts elsewhere
 * (Diego evacuation). Platforms without that concept never use it.
 */
export type PodPhase = "running" | "terminating" | "pending" | "starting" | "evacuating" | "crashed";

export interface PodState {
  id: Id;
  workloadId: Id;
  nodeId: Id | null; // null while pending
  phase: PodPhase;
  /** Why a pending instance can't run, e.g. "insufficient resources: memory". */
  reason?: string;
  /**
   * Set while this pod's guest VM is live-migrating (OpenShift Virtualization / KubeVirt). The pod
   * stays "running" on nodeId — the VM keeps serving — until the migration succeeds, then nodeId
   * becomes the target. Id of the matching MigrationState in ClusterSnapshot.migrations.
   */
  migrationId?: Id;
  /**
   * True while this pod's node is unreachable: the pod may still be running there, but the cluster
   * can't see it and nothing can reach it (it no longer counts as available). Network lessons.
   */
  unreachable?: boolean;
  /** Times this instance has crashed (Diego's crash count); shown with phase "crashed". */
  crashCount?: number;
  /** While "crashed": when the platform will restart it (crash backoff); unset if it won't. */
  restartAtSimSeconds?: number;
  /**
   * Cloud Foundry: an instance on a cell that has disappeared, kept by Diego as "Suspect" until its
   * replacement is running. It isn't serving (its cell is gone).
   */
  suspect?: boolean;
  /**
   * Kubernetes: the STATUS column of `kubectl get pods` when it says more than the phase, e.g.
   * "OOMKilled" or "CrashLoopBackOff" (phase "crashed"; crashCount is then the restart count).
   */
  statusText?: string;
  /** Kubernetes: why the container last stopped, as `kubectl describe pod` shows it, e.g. "OOMKilled". */
  lastTerminationReason?: string;
  /** Kubernetes: a pending Pod waiting for preemption victims to leave this node (status.nominatedNodeName). */
  nominatedNodeId?: Id;
}

/** Kubernetes PodDisruptionBudget-style rule; other platforms map onto it. */
export type DisruptionRule =
  | { kind: "minAvailable"; value: number }
  | { kind: "maxUnavailable"; value: number };

export interface WorkloadState {
  id: Id;
  name: string;
  kind: "app" | "platform"; // platform = part of the platform itself (router, registry, ...)
  replicas: number;
  cpuPerReplica: number;
  disruption?: DisruptionRule;
  colorIndex: number; // index into WORKLOAD_PALETTE
  availableReplicas: number;
  sloTarget?: number; // 0..1 availability target, used by challenge scoring
  /** When the workload was created; workloads newer than a restored backup disappear. */
  createdAtSimSeconds?: number;
  memoryPerReplicaGiB?: number;
  /** Set when this workload is one guest virtual machine (replicas = 1, its pod is the virt-launcher pod). */
  vm?: VirtualMachineInfo;
  /** The Kubernetes controller that owns its pods, when the lesson cares (they react differently to lost nodes). */
  controller?: WorkloadController;
  /**
   * Storage lessons: true while I/O to this workload's persistent volume is blocked (one of its
   * placement groups has fewer copies than the pool's min_size). Its pods keep running but can't
   * read or write, so it counts as unavailable.
   */
  storageBlocked?: boolean;
  /** Kubernetes resource settings and use (capacity lessons); see WorkloadResources. */
  resources?: WorkloadResources;
  /** Kubernetes HorizontalPodAutoscaler on this workload, if any. */
  hpa?: HpaState;
}

export type WorkloadController = "Deployment" | "StatefulSet" | "DaemonSet";

/**
 * Kubernetes capacity lessons. cpuPerReplica / memoryPerReplicaGiB on the workload are the per-replica
 * *requests* (what the scheduler counts); these add namespace, limits, real use, QoS and priority.
 */
export interface WorkloadResources {
  namespace: string;
  /** Per-replica limits; unset = no limit. */
  cpuLimitPerReplica?: number;
  memoryLimitPerReplicaGiB?: number;
  /** Actual per-replica use, as `kubectl top pod` shows it. */
  cpuUsagePerReplica: number;
  memoryUsagePerReplicaGiB: number;
  qosClass: QosClass;
  /** PriorityClass name (unset = none) and the resulting priority (0 when none, unless a global default). */
  priorityClassName?: string;
  priority: number;
}

export interface HpaSpec {
  minReplicas: number;
  maxReplicas: number;
  /** Target average CPU utilization, percent of the CPU request. */
  targetCpuUtilizationPercent: number;
}

/** Live HPA state. The live fields are optional so a WorkloadSpec can be spread into a WorkloadState. */
export interface HpaState extends HpaSpec {
  /** null/unset before metrics arrive (`kubectl get hpa` shows `<unknown>`). */
  currentCpuUtilizationPercent?: number | null;
  desiredReplicas?: number;
  /** Reason while the ScalingLimited condition is True, e.g. "TooManyReplicas" or "ScaleUpLimit". */
  limitedReason?: string;
}

/**
 * A guest VM that runs inside a pod on a Kubernetes node (OpenShift Virtualization / KubeVirt).
 * Not the same thing as NodeState.hostServerId, which marks a *node* that is itself a VM (BOSH).
 */
export interface VirtualMachineInfo {
  /** What happens when its node is drained. */
  evictionStrategy: "LiveMigrate" | "LiveMigrateIfPossible" | "External" | "None";
  /** The VMI's LiveMigratable condition. */
  liveMigratable: boolean;
  /** When not migratable: the condition reason and message, verbatim (e.g. "DisksNotLiveMigratable"). */
  notMigratableReason?: string;
  notMigratableMessage?: string;
  /** VM printableStatus as `oc get vm` shows it, e.g. "Running", "Migrating", "Stopped", "Starting". */
  status: string;
  runStrategy?: "Always" | "RerunOnFailure" | "Manual" | "Halted";
  /** True while it still runs in a virt-launcher pod from before the OpenShift Virtualization update. */
  launcherOutdated?: boolean;
  /** Guest OS label for display, e.g. "RHEL 9", "Windows Server 2022". */
  guestOs?: string;
  /** Disk access mode, shown in the VM panel: RWX disks can live-migrate, RWO disks can't. */
  storageAccessMode?: "ReadWriteMany" | "ReadWriteOnce";
  /** Completed live migrations in the last 24 h (KubeVirtVMIExcessiveMigrations fires at 12). */
  migrationsLast24h?: number;
}

/** OpenShift Virtualization VirtualMachineInstanceMigration (oc get vmim). */
export interface MigrationState {
  id: Id;
  name: string; // e.g. "kubevirt-evacuation-7x2kq", "kubevirt-workload-update-…", "kubevirt-migrate-vm-…"
  workloadId: Id; // the VM workload
  podId: Id; // its virt-launcher pod on the source node
  sourceNodeId: Id;
  targetNodeId?: Id; // set once the target pod is scheduled
  /** Exact VMIM phase: Pending, Scheduling, Scheduled, PreparingTarget, TargetReady, Running, Succeeded, Failed. */
  phase: string;
  /** 0..1 share of guest memory copied, while phase is "Running". */
  progress: number;
  trigger: "evacuation" | "workload-update" | "manual";
  startedAtSimSeconds: number;
  finishedAtSimSeconds?: number;
  failureReason?: string; // verbatim, e.g. "Live migration stuck for 150 seconds and has been aborted"
}

/** A control-plane component: OpenShift ClusterOperator, Cloud Foundry BOSH job, ... */
export interface ComponentState {
  id: Id;
  name: string;
  group?: string; // display grouping, e.g. "Runlevel 20"; components in one group update in parallel
  version: string;
  available: boolean;
  progressing: boolean;
  degraded: boolean;
  message?: string;
}

/** Nodes that update together: OpenShift MachineConfigPool, BOSH instance group, ... */
export interface UpdateGroupState {
  id: Id;
  name: string;
  nodeIds: Id[];
  paused: boolean;
  maxUnavailable: number;
  updatedCount: number;
  updatingCount: number;
  degradedCount: number;
  order?: number; // position in the update sequence (BOSH instance groups)
  canaries?: number;
  serial?: boolean;
  phase?: "waiting" | "canaries" | "rolling" | "done" | "failed";
  currentZone?: string; // the AZ being updated now
}

export type Severity = "info" | "warning" | "critical";

export interface AlertState {
  id: Id;
  name: string; // e.g. the real alert name the platform would fire
  severity: Severity;
  message: string;
  firedAtSimSeconds: number;
  nodeId?: Id;
}

export interface PhaseInfo {
  id: Id;
  label: string; // e.g. "Pre-checks"
}

/** Narration shown at the bottom of the screen. Written for people new to the platform. */
export interface Caption {
  title: string;
  body: string;
  term?: { word: string; meaning: string }; // optional glossary pop-out
}

export interface DecisionOption {
  id: Id;
  label: string;
  detail?: string;
}

/** Challenge mode: the simulation waits for the learner to pick an option. */
export interface Decision {
  id: Id;
  prompt: string;
  options: DecisionOption[];
  /**
   * "command": the options are shell commands (labels are the exact command text); show them
   * as a terminal-style picker. Default "choice".
   */
  style?: "choice" | "command";
  /** Shell prompt shown before command options, e.g. "admin@cp-0:~$". */
  shellPrompt?: string;
}

/** Everything the scene and UI need to draw one frame. Treat as read-only. */
export interface ClusterSnapshot {
  simSeconds: number;
  platformId: Id;
  platformName: string;
  vocabulary: PlatformVocabulary;
  fromVersion: string;
  toVersion: string;
  clusterVersion: string; // what the platform currently reports
  phases: PhaseInfo[]; // ordered, for the timeline
  currentPhaseId: Id;
  overallProgress: number; // 0..1
  finished: boolean;
  stalled: boolean; // true while the operation cannot make progress on its own
  datacenter: {
    racks: RackLayout[];
    servers: ServerLayout[];
    /** Switches and routers in the racks. Every lesson has them; the scene draws them. */
    networkDevices?: NetworkDeviceLayout[];
    /** Cables between servers, switches and routers. */
    networkLinks?: NetworkLinkLayout[];
    /** Data disks in server drive bays (storage lessons). */
    disks?: DiskLayout[];
  };
  nodes: NodeState[];
  workloads: WorkloadState[];
  pods: PodState[];
  components: ComponentState[];
  groups: UpdateGroupState[];
  alerts: AlertState[]; // currently firing
  caption: Caption;
  pendingDecision?: Decision; // set when the simulation waits for the player
  /** Task-log style lines (e.g. the Apply Changes log), oldest first, capped at ~200. */
  operationLog?: LogLine[];
  /** The cluster's consensus datastore (etcd for OpenShift/kubeadm), when the lesson shows it. */
  datastore?: DatastoreState;
  /** Backups the lesson knows about, for timeline markers. */
  backups?: BackupMarker[];
  /** Certificates-page style rows (certificate rotation lessons). */
  certificates?: CertificateState[];
  /** TLS trust relationships to draw between nodes (certificate rotation lessons). */
  trustLinks?: TrustLink[];
  /** Live migrations: in-flight ones plus recently finished ones (OpenShift Virtualization lessons). */
  migrations?: MigrationState[];
  /**
   * Live state of the network gear and cables. Lessons that don't simulate the network leave it
   * out, and everything in datacenter.networkDevices / networkLinks is drawn as up.
   */
  network?: NetworkState;
  /** Software-defined storage on the servers' disks (Ceph via OpenShift Data Foundation). */
  storage?: StorageClusterState;
  /** Runtime state of physical hypervisor hosts (lessons where VMs run on hosts and a host can fail). */
  hostStates?: HostState[];
  /** The platform's automatic VM repair (e.g. the BOSH Resurrector), when the lesson shows it. */
  selfHealing?: SelfHealingState;
  /** Kubernetes capacity lessons: evicted Pods, priority classes, quotas, limit ranges and join tokens. */
  capacity?: CapacityState;
  /** Kubernetes access lessons: credentials, RBAC bindings, API servers and audit logging. */
  access?: AccessState;
}

export interface CapacityState {
  /** Pods the kubelet evicted (phase Failed, STATUS "Evicted"). Kept until deleted; they use no resources. */
  failedPods: FailedPodInfo[];
  priorityClasses: PriorityClassInfo[];
  quotas: NamespaceQuotaInfo[];
  limitRanges: LimitRangeInfo[];
  /** kubeadm bootstrap tokens (`kubeadm token list` lists only the unexpired ones). */
  joinTokens: JoinTokenInfo[];
}

export interface FailedPodInfo {
  id: Id;
  name: string; // Pod name, e.g. "image-resizer-6d8f7c9b5-k2x8p"
  namespace: string;
  workloadId: Id;
  nodeId: Id; // the node it was evicted from
  reason: string; // "Evicted"
  message: string; // the kubelet's message, verbatim format from the facts file
  atSimSeconds: number;
}

export interface PriorityClassInfo {
  name: string;
  value: number;
  globalDefault?: boolean;
  preemptionPolicy?: "PreemptLowerPriority" | "Never";
  /** system-cluster-critical / system-node-critical. */
  builtIn?: boolean;
}

/** Kubernetes quantities are strings exactly as kubectl prints them, keyed by resource name. */
export interface NamespaceQuotaInfo {
  namespace: string;
  name: string; // ResourceQuota name
  hard: Record<string, string>; // e.g. { "requests.cpu": "8", "requests.memory": "32Gi" }
  used: Record<string, string>; // e.g. { "requests.cpu": "6500m", "requests.memory": "26Gi" }
  /** 0..1 per resource name, for gauges. */
  usedFraction: Record<string, number>;
}

export interface LimitRangeInfo {
  namespace: string;
  name: string;
  /** Container defaults, e.g. { cpu: "250m", memory: "512Mi" }. */
  defaultRequest?: Record<string, string>;
  default?: Record<string, string>;
}

export interface JoinTokenInfo {
  id: string; // the 6-character token ID
  /** null: never expires (created with --ttl 0). */
  expiresAtSimSeconds: number | null;
  expired: boolean;
}

export interface HostState {
  serverId: Id; // ServerLayout.id of the hypervisor host
  power: PowerState;
  healthLed: HealthLed;
  /** Plain words, e.g. "not responding", "removed from inventory", "HA restarting VMs". */
  activity?: string;
}

export interface SelfHealingState {
  name: string; // e.g. "BOSH Resurrector"
  enabled: boolean;
  /**
   * idle: watching; scanning / repairing: a scan-and-fix is running; meltdown: too many failures at
   * once, so it holds off; blocked: can't act now (e.g. a deploy holds the lock); disabled: turned off.
   */
  state: "idle" | "scanning" | "repairing" | "meltdown" | "blocked" | "disabled";
  /** Unhealthy vs total agents in the affected deployment, for the meltdown rule. */
  unhealthy?: number;
  total?: number;
  /** Short status text, e.g. the last HM alert summary. */
  detail?: string;
}

/** A Ceph health check as `ceph health detail` shows it. */
export interface StorageHealthCheck {
  code: string; // e.g. "OSD_DOWN", "PG_DEGRADED"
  severity: "HEALTH_WARN" | "HEALTH_ERR";
  summary: string; // verbatim summary, e.g. "1 osds down"
  detail?: string[]; // verbatim detail lines, e.g. "osd.7 (root=default,rack=rack-b,host=worker-3) is down"
}

/** One Ceph OSD: the daemon that stores data on one disk. */
export interface OsdState {
  id: number; // 7 → "osd.7"
  diskId?: Id; // DiskLayout.id; unset once the OSD has been removed
  nodeId: Id; // the node (server) it runs on
  up: boolean;
  in: boolean;
  status: "up" | "down" | "destroyed";
  usedFraction: number; // 0..1 of its disk
  /** CRUSH location as Ceph prints it, root first, e.g. "root=default,rack=rack-b,host=worker-3". */
  crushLocation: string;
  pgCount?: number;
}

export interface DiskState {
  id: Id; // DiskLayout.id
  /** ok; failed (dead, LED amber); removed (bay empty); new (replacement inserted, no OSD yet). */
  health: "ok" | "failed" | "removed" | "new";
  osdId?: number;
}

/** Data copying between servers while Ceph recovers or backfills, for the scene to draw. */
export interface StorageRecoveryFlow {
  fromNodeId: Id;
  toNodeId: Id;
  /** Placement groups being copied along this path. */
  pgs: number;
}

export interface StorageClusterState {
  name: string; // e.g. "ocs-storagecluster-cephcluster"
  health: "HEALTH_OK" | "HEALTH_WARN" | "HEALTH_ERR";
  /** Sorted by code, as Ceph prints them. */
  checks: StorageHealthCheck[];
  /** CRUSH failure domain of the pools: copies of each placement group go to different ones. */
  failureDomain: "rack" | "host" | "zone";
  /** Pool replication: size 3 / min_size 2 in ODF. */
  replicas: { size: number; minSize: number };
  osds: OsdState[];
  disks: DiskState[];
  monitors: { name: string; nodeId: Id; inQuorum: boolean }[];
  /** Placement-group state counts, e.g. { state: "active+undersized+degraded", count: 60 }. */
  pgStates: { state: string; count: number }[];
  pgTotal: number;
  degradedObjects?: { degraded: number; total: number };
  usage: { usedTiB: number; totalTiB: number };
  /** Full thresholds (ODF: nearfull 0.75, backfillfull 0.80, full 0.85). */
  ratios: { nearfull: number; backfillfull: number; full: number };
  /** Cluster-wide OSD map flags, e.g. ["noout"]. */
  flags: string[];
  /** Flags on CRUSH buckets, e.g. Rook's drain-time noout: [{ bucket: "rack-b", flags: ["noout"] }]. */
  bucketFlags?: { bucket: string; flags: string[] }[];
  recovery?: { bytesPerSec: number; objectsPerSec: number; flows: StorageRecoveryFlow[] };
}

export type NetworkDeviceStatus = "up" | "upgrading" | "rebooting" | "down";

export interface NetworkDeviceState {
  id: Id; // NetworkDeviceLayout.id
  status: NetworkDeviceStatus;
  /** Software version for display, generic, e.g. "10.4.2". */
  firmware?: string;
  /** 0..1 while upgrading or rebooting. */
  progress?: number;
  /** The current step in plain words, e.g. "installing new image", "reloading". */
  activity?: string;
}

export interface NetworkLinkState {
  id: Id; // NetworkLinkLayout.id
  status: "up" | "down";
  /** True while the link goes up and down repeatedly (a bad cable or optic). */
  flapping?: boolean;
  /** Bond members only: true on the link currently carrying the bond's traffic (active-backup). */
  active?: boolean;
  /** Times this link went down, as the bond's "Link Failure Count" shows it. */
  failureCount?: number;
}

/** A Linux bond on a server (e.g. bond0 over ens1f0 + ens1f1, one cable to each leaf). */
export interface BondState {
  serverId: Id;
  name: string; // "bond0"
  /** Bonding mode exactly as /proc/net/bonding shows it, e.g. "fault-tolerance (active-backup)". */
  mode: string;
  memberLinkIds: Id[];
  activeLinkId?: Id;
  /** up: every member up; degraded: some member down but traffic flows; down: no member up. */
  status: "up" | "degraded" | "down";
}

/** A floating virtual IP the cluster keeps on one node at a time (on-prem API / Ingress VIP). */
export interface VirtualIpState {
  id: Id;
  name: string; // "API VIP", "Ingress VIP"
  /** The node that answers for it now; undefined while no node does. */
  holderNodeId?: Id;
}

export interface NetworkState {
  devices: NetworkDeviceState[];
  links: NetworkLinkState[];
  bonds?: BondState[];
  vips?: VirtualIpState[];
}

export interface CertificateState {
  id: Id;
  name: string; // e.g. "Ops Manager root CA", "Gorouter certificate", or a variable path
  kind: "ca" | "leaf";
  location: string; // e.g. "ops_manager" | "credhub"
  configurable: boolean;
  deployments: string[]; // where it's used, e.g. ["p-bosh", "cf"]
  propagation?: string; // e.g. "1 of 5"
  rotationStatus?: string; // the platform's own status text, e.g. "Ready to activate new CA"
  expiresAtSimSeconds: number; // relative to the lesson clock (can be far in the future)
  active?: boolean; // for CAs: the active signer
  transitional?: boolean; // for CAs: a new version not yet signing
  signedBy?: Id; // for leaves: the CA certificate id that signed it
  /** kubeadm lessons: the control-plane node whose /etc/kubernetes holds this copy. */
  nodeId?: Id;
  /**
   * kubeadm lessons: expiry of the copy the running component has loaded. Differs from
   * expiresAtSimSeconds after `kubeadm certs renew` until that component's static Pod restarts.
   */
  loadedExpiresAtSimSeconds?: number;
  /** As `kubeadm certs check-expiration` prints it in the EXTERNALLY MANAGED column. */
  externallyManaged?: boolean;
}

/** Kubernetes access lessons (see docs/kubernetes-access-facts.md). */
export interface AccessState {
  credentials: CredentialInfo[];
  bindings: AccessBindingInfo[];
  /** One per control-plane node. */
  apiServers: ApiServerInfo[];
  /** False while kube-controller-manager / kube-scheduler can't use the API (e.g. their certificates expired). */
  controllersWorking: boolean;
  /** Latest API audit log lines (verbatim JSON as the log backend writes them), oldest first, capped at ~50. */
  auditLines?: LogLine[];
}

export interface CredentialInfo {
  id: Id;
  /** Short label, e.g. "admin.conf", "super-admin.conf", "dana.conf", "ci/deployer-token". */
  label: string;
  kind: "client-certificate" | "legacy-token" | "bound-token";
  /** The user name the API server sees, e.g. "kubernetes-admin", "system:serviceaccount:ci:deployer". */
  user: string;
  /** Groups the API server sees (certificate O fields, or the ServiceAccount groups). */
  groups: string[];
  /** null: never expires (legacy ServiceAccount token). */
  expiresAtSimSeconds: number | null;
  /** Where copies are, in plain words, e.g. "cp-0:~/.kube/config", "CI system", "public ticket". */
  location?: string;
  leaked: boolean;
  /**
   * active: authenticates and something grants it more than the defaults; powerless: authenticates
   * but only has what every authenticated user has; dead: rejected with 401 (expired, Secret deleted, ...).
   */
  status: "active" | "powerless" | "dead";
  /** Why it's dead, in plain words, e.g. "expired", "Secret deleted". */
  deadReason?: string;
  /** Member of system:masters: RBAC is never consulted. */
  bypassesRbac?: boolean;
}

export interface AccessBindingInfo {
  id: Id;
  kind: "RoleBinding" | "ClusterRoleBinding";
  name: string;
  /** RoleBinding only. */
  namespace?: string;
  roleKind: "Role" | "ClusterRole";
  roleName: string;
  subjects: { kind: "User" | "Group" | "ServiceAccount"; name: string; namespace?: string }[];
  /** Flagged by the lesson: cluster-admin for people or CI, wildcard rules, cluster-wide grants for one team, ... */
  risky?: boolean;
  riskReason?: string;
}

export interface ApiServerInfo {
  nodeId: Id;
  /**
   * up: answering; restarting: its static Pod is being recreated; down: not running (e.g. it failed to
   * start); tls-expired: running, but its serving certificate has expired so clients reject it.
   */
  status: "up" | "restarting" | "down" | "tls-expired";
  /** Plain words or the verbatim start-up error, e.g. the missing audit policy file error. */
  detail?: string;
  audit: {
    enabled: boolean;
    /** True when the audit settings are also in the ClusterConfiguration, so `kubeadm upgrade` keeps them. */
    persisted: boolean;
    /** The policy's level for most requests, e.g. "Metadata". */
    level?: string;
  };
}

export interface TrustLink {
  id: Id;
  fromNodeId: Id;
  toNodeId: Id;
  label: string; // generic, e.g. "agent ↔ Director (NATS)"
  status: "ok" | "transition" | "broken";
  reason?: string; // e.g. "x509: certificate signed by unknown authority"
}

export interface DatastoreState {
  kind: string; // "etcd"
  members: {
    nodeId: Id; // the node hosting this member
    name: string;
    healthy: boolean;
    isLeader: boolean;
    removed?: boolean; // removed from the member list (e.g. during replacement)
  }[];
  quorum: "healthy" | "no-tolerance" | "lost"; // all up / majority but can't lose another / no majority
  message?: string; // e.g. "2 of 3 members are available, cp-1 is unhealthy"
}

export interface BackupMarker {
  id: Id;
  label: string; // e.g. "snapshot_2026-12-07_190035.db"
  takenAtSimSeconds: number; // may be negative (taken before the lesson starts)
  version: string; // platform version when it was taken, e.g. "4.22.24"
  location: string; // e.g. "cp-0:/home/core/assets/backup" or "off-cluster"
  usable: boolean;
  reason?: string; // why it's not usable, e.g. "taken on 4.22.20; restore needs the same z-stream"
}

export interface LogLine {
  at: number; // simSeconds
  text: string; // real wording where the facts file gives it
  level?: "info" | "warning" | "error";
  /** "command": a typed command (render after its shellPrompt); "output": what it printed. */
  kind?: "command" | "output";
  shellPrompt?: string; // e.g. "admin@cp-0:~$" for kind "command"
}

// ---------------------------------------------------------------------------
// Events: the stream the scene animates and the UI logs
// ---------------------------------------------------------------------------

export type SimEvent =
  | { type: "phase-changed"; at: number; phaseId: Id }
  | { type: "component-updated"; at: number; componentId: Id; version: string }
  | { type: "node-lifecycle"; at: number; nodeId: Id; from: NodeLifecycle; to: NodeLifecycle }
  | { type: "node-version"; at: number; nodeId: Id; version: string }
  /**
   * A pod was removed from its node: by a drain (default), by the kubelet under node pressure
   * (it then appears in capacity.failedPods), or by the scheduler to make room for a higher-priority pod.
   */
  | { type: "pod-evicted"; at: number; podId: Id; fromNodeId: Id; reason?: "drain" | "node-pressure" | "preemption" }
  | { type: "pod-scheduled"; at: number; podId: Id; toNodeId: Id }
  | { type: "pod-pending"; at: number; podId: Id }
  | { type: "pod-evacuating"; at: number; podId: Id; nodeId: Id }
  | { type: "drain-blocked"; at: number; nodeId: Id; workloadId: Id; reason: string }
  | { type: "alert-fired"; at: number; alert: AlertState }
  | { type: "alert-resolved"; at: number; alertId: Id }
  | { type: "group-updated"; at: number; groupId: Id }
  | { type: "decision-required"; at: number; decision: Decision }
  | { type: "caption"; at: number; caption: Caption }
  /** A restore rewound the cluster to a backup: workloads created after it are gone. */
  | { type: "cluster-restored"; at: number; backupId: Id; removedWorkloadIds: Id[] }
  /** Network lessons: a cable went down or came back. */
  | { type: "link-status"; at: number; linkId: Id; status: "up" | "down" }
  /** Network lessons: a switch or router changed state (upgrading, rebooting, back up, failed). */
  | { type: "network-device"; at: number; deviceId: Id; status: NetworkDeviceStatus }
  /** Network lessons: a virtual IP moved to another node (or to none). */
  | { type: "vip-moved"; at: number; vipId: Id; fromNodeId?: Id; toNodeId?: Id }
  /** Storage lessons: a disk failed, was removed, or a new one was inserted. */
  | { type: "disk-status"; at: number; diskId: Id; health: DiskState["health"] }
  /** An app instance crashed (it may be restarted after a backoff). */
  | { type: "pod-crashed"; at: number; podId: Id; nodeId: Id | null; crashCount: number; reason?: string } // reason e.g. "OOMKilled"
  /** Storage lessons: a Ceph OSD went up/down or in/out. */
  | { type: "osd-status"; at: number; osdId: number; up: boolean; in: boolean }
  /**
   * Access lessons: one API request worth drawing (the simulation samples them; it doesn't emit every
   * request). fromId: the server or network device it comes from (outside callers come in through a
   * router); toNodeId: the control-plane node whose API server answered (unset when TLS failed).
   */
  | {
      type: "api-request";
      at: number;
      credentialId?: Id;
      user: string;
      verb: string; // e.g. "list", "patch"
      resource: string; // e.g. "secrets", "deployments.apps"
      namespace?: string;
      outcome: "allowed" | "forbidden" | "unauthorized" | "tls-failed";
      fromId?: Id;
      toNodeId?: Id;
      external?: boolean; // from outside the data center (e.g. a leaked credential in use)
    }
  | { type: "credential-changed"; at: number; credentialId: Id; status: CredentialInfo["status"]; leaked: boolean }
  | { type: "finished"; at: number; success: boolean };

// ---------------------------------------------------------------------------
// Player input, simulation, platform modules, lessons
// ---------------------------------------------------------------------------

export type Mode = "walkthrough" | "challenge";

/** In walkthrough mode the presenter answers decisions too (e.g. "Fix: scale postgres to 2"). */
export type PlayerAction = { type: "choose"; decisionId: Id; optionId: Id };

export interface ScoreReport {
  availabilityByWorkload: Record<Id, number>; // 0..1 over the run
  sloMet: Record<Id, boolean>;
  durationSimSeconds: number;
  mistakes: { decisionId: Id; note: string }[];
  total: number; // 0..100
  debrief: { title: string; body: string }[];
}

export interface Simulation {
  readonly mode: Mode;
  snapshot(): ClusterSnapshot;
  /** Advance the simulated clock; returns the events that happened, in order. */
  advance(simSeconds: number): SimEvent[];
  /** Jump to and through the next meaningful event (presenter "next step"). */
  nextStep(): SimEvent[];
  act(action: PlayerAction): SimEvent[];
  score(): ScoreReport;
}

export interface PlatformVocabulary {
  node: string; // "Node"
  group: string; // "MachineConfigPool"
  component: string; // "ClusterOperator"
  drain: string; // "Drain"
  disruptionRule: string; // "PodDisruptionBudget"
  host?: string; // "vSphere host" (platforms whose nodes are VMs)
  workloadInstance?: string; // "Pod" / "App instance"
  operation?: string; // "Upgrade" / "Apply Changes"
}

export interface PlatformModule {
  id: Id; // "openshift"
  name: string; // "OpenShift"
  vocabulary: PlatformVocabulary;
  createSimulation(lesson: LessonDefinition, scenarioId: Id, mode: Mode, seed: number): Simulation;
}

export interface ScenarioDefinition {
  id: Id;
  hotkey: string; // "1".."9"
  title: string;
  summary: string;
}

/**
 * A machine the platform manages: a bare-metal server, or (with hostServerId) a VM.
 * For a VM, rackId/slotU/formFactor/model must mirror its host and are not drawn as a server.
 */
export interface MachineSpec {
  id: Id;
  name: string;
  role: MachineRole;
  groupId: Id;
  rackId: Id;
  slotU: number;
  formFactor: FormFactor;
  model: string;
  capacityCpu: number;
  capacityMemoryGiB?: number;
  hostServerId?: Id; // the HostSpec this VM runs on
  zone?: string;
  /** false: racked but not part of the cluster when the lesson starts (see NodeState.joined). */
  joined?: boolean;
}

/** A physical hypervisor host (e.g. a vSphere host on a Gen11-class server). */
export interface HostSpec {
  id: Id;
  name: string; // e.g. "esxi-a1"
  rackId: Id;
  slotU: number;
  formFactor: FormFactor;
  model: string;
  zone?: string;
}

export interface WorkloadSpec {
  id: Id;
  name: string;
  kind: "app" | "platform";
  replicas: number;
  cpuPerReplica: number;
  disruption?: DisruptionRule;
  colorIndex: number;
  sloTarget?: number;
  memoryPerReplicaGiB?: number;
  /** A guest VM (OpenShift Virtualization): replicas must be 1. */
  vm?: VirtualMachineInfo;
  controller?: WorkloadController;
  /** Kubernetes capacity lessons: namespace, limits, real use, QoS, priority. */
  resources?: WorkloadResources;
  hpa?: HpaSpec;
}

export interface ClusterSpec {
  fromVersion: string;
  toVersion: string;
  channel?: string;
  racks: RackLayout[];
  /** When set, datacenter.servers are these hosts and machines with hostServerId are VMs. */
  hosts?: HostSpec[];
  /** Switches and routers; copied to snapshot.datacenter. */
  networkDevices?: NetworkDeviceLayout[];
  networkLinks?: NetworkLinkLayout[];
  /** Data disks in server drive bays; copied to snapshot.datacenter. */
  disks?: DiskLayout[];
  machines: MachineSpec[];
  groups: { id: Id; name: string; maxUnavailable: number; paused?: boolean }[];
  workloads: WorkloadSpec[];
}

export interface LessonDefinition {
  id: Id;
  title: string;
  platformId: Id;
  summary: string;
  available: boolean; // false = shown as "coming soon" on the title screen
  scenarios: ScenarioDefinition[];
  cluster: ClusterSpec;
  /** Lesson-catalog details for the title screen. Optional: the UI falls back to defaults. */
  catalog?: LessonCatalogInfo;
}

/** What the admin does to the platform in a lesson; also picks the lesson's artwork. */
export type LessonActivity =
  | "upgrade"
  | "disaster-recovery"
  | "certificates"
  | "virtualization"
  | "networking"
  | "storage"
  | "self-healing"
  | "operations"
  | "security";

export interface LessonCatalogInfo {
  /** Short platform label for the card, e.g. "OpenShift", "Cloud Foundry", "Kubernetes". */
  platform: string;
  activity: LessonActivity;
  level: "Introductory" | "Intermediate" | "Advanced";
  /** Rough length of one walkthrough scenario at the default speed, in minutes. */
  minutes: number;
  /** 3–6 short "what you'll learn" lines, taken from the lesson's design doc. */
  objectives: string[];
  /** Skill tags shown as chips, e.g. "Drains", "PodDisruptionBudgets", "etcd". */
  skills: string[];
}

// ---------------------------------------------------------------------------
// Entry points of the three parts. main.ts wires them together.
//
//   src/lessons/index.ts : export const LESSONS: LessonDefinition[];
//                          export function createSimulation(lessonId: Id, scenarioId: Id,
//                                                           mode: Mode, seed: number): Simulation;
//   src/scene/index.ts   : export function createScene(container: HTMLElement): SceneController;
//   src/ui/index.ts      : export function createUI(root: HTMLElement, cb: UICallbacks): UIController;
//
// The scene and UI import only this file (never src/platforms or src/lessons).
// ---------------------------------------------------------------------------

export type CameraPreset = "room" | "control-plane" | "workers" | "network" | "storage";

/**
 * How the data hall around the racks is drawn. "daylight": a bright modern data hall with windows
 * (default); "simple": the same light room without decoration, environment map or shadows (slow
 * laptops); "night": the original dark room (dark venues, some projectors).
 */
export type RoomStyle = "daylight" | "simple" | "night";

export interface PlaybackState {
  playing: boolean;
  speed: number; // simulated seconds per real second, e.g. 1, 10, 60, 300
  captionsOn: boolean;
  autoFollow: boolean;
  /** The room style in use; main.ts keeps it and passes it to the scene. */
  roomStyle?: RoomStyle;
}

export interface SceneController {
  /** Draw the latest state. Called every frame the game loop advances. */
  update(snapshot: ClusterSnapshot): void;
  /** Start animations for events (pod flights, LED changes, ...). */
  handleEvents(events: SimEvent[]): void;
  setCameraPreset(preset: CameraPreset): void;
  setAutoFollow(on: boolean): void;
  /** Animations should stay readable at high sim speeds (cap or compress them). */
  setPlaybackSpeed(speed: number): void;
  /** Switch how the room around the racks is drawn (see RoomStyle). */
  setRoomStyle?(style: RoomStyle): void;
  dispose(): void;
}

export interface UICallbacks {
  onStartLesson(lessonId: Id, mode: Mode, scenarioId: Id): void;
  onExitToTitle(): void;
  onPlayPause(): void;
  onNextStep(): void;
  onSetSpeed(speed: number): void;
  onRestart(): void;
  onSelectScenario(scenarioId: Id): void;
  onAction(action: PlayerAction): void;
  onCameraPreset(preset: CameraPreset): void;
  onToggleAutoFollow(): void;
  onToggleCaptions(): void;
  /** The player picked a room style in the view settings. */
  onSetRoomStyle?(style: RoomStyle): void;
}

export interface UIController {
  /** Title screen with the lesson picker (unavailable lessons shown as "coming soon"). */
  showTitle(lessons: LessonDefinition[]): void;
  /** Switch from the title screen to the in-run HUD for this lesson/mode/scenario. */
  startRun(lesson: LessonDefinition, mode: Mode, scenarioId: Id): void;
  update(snapshot: ClusterSnapshot, playback: PlaybackState): void;
  handleEvents(events: SimEvent[]): void;
  /** Challenge mode end screen. */
  showDebrief(report: ScoreReport): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Shared look: scene and UI must use these so colors mean the same thing everywhere
// ---------------------------------------------------------------------------

/** Color-blind-safe workload colors (Okabe-Ito, then Tol muted). Always pair with a label. */
export const WORKLOAD_PALETTE = [
  "#E69F00",
  "#56B4E9",
  "#009E73",
  "#F0E442",
  "#0072B2",
  "#D55E00",
  "#CC79A7",
  "#88CCEE",
  "#DDCC77",
  "#AA4499",
] as const;

/** Node status colors; every status also gets an icon/text in the UI. */
export const STATUS_COLORS = {
  oldVersion: "#5B8DEF",
  newVersion: "#3BC98A",
  cordoned: "#F2B233",
  working: "#F2B233",
  failed: "#E5484D",
  off: "#3A3F4B",
} as const;
