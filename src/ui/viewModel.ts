import {
  STATUS_COLORS,
  WORKLOAD_PALETTE,
  type AlertState,
  type BackupMarker,
  type CertificateState,
  type ClusterSnapshot,
  type ComponentState,
  type DatastoreState,
  type DiskLayout,
  type DiskState,
  type HealthLed,
  type HostState,
  type HpaState,
  type Id,
  type LogLine,
  type MigrationState,
  type Mode,
  type NetworkDeviceKind,
  type NetworkDeviceLayout,
  type NetworkDeviceStatus,
  type NetworkLinkLayout,
  type NetworkLinkState,
  type NodeLifecycle,
  type NodePressureCondition,
  type NodeState,
  type OsdState,
  type PlatformVocabulary,
  type PodPhase,
  type PowerState,
  type QosClass,
  type ScenarioDefinition,
  type ScoreReport,
  type SelfHealingState,
  type Severity,
  type StorageClusterState,
  type StorageHealthCheck,
  type TrustLink,
  type UpdateGroupState,
  type VirtualMachineInfo,
  type WorkloadResources,
  type WorkloadState,
} from "../core/contracts";

export type ScreenMode = "title" | "run" | "debrief";

export type StatusIconKind =
  | "check"
  | "working"
  | "warning"
  | "error"
  | "info"
  | "pause"
  | "cordon"
  | "power"
  | "evacuate"
  | "lock"
  | "clock"
  | "migrate";

export interface ComponentViewModel {
  component: ComponentState;
  isUpdated: boolean;
  isVersionTarget: boolean;
  availableIcon: StatusIconKind;
  availableText: string;
  availableColor: string;
  progressingIcon: StatusIconKind;
  progressingText: string;
  progressingColor: string;
  degradedIcon: StatusIconKind;
  degradedText: string;
  degradedColor: string;
}

export interface ComponentGroupSummary {
  name: string;
  items: ComponentViewModel[];
  total: number;
  updatedCount: number;
  progressingCount: number;
  degradedCount: number;
  isParallel: boolean;
}

export interface ControlPlaneSummary {
  assessmentLabel: string;
  assessmentIcon: StatusIconKind;
  assessmentColor: string;
  targetVersion: string;
  reportedVersion: string;
  reportedComplete: boolean;
  updatingNames: string[];
  total: number;
  updatedCount: number;
  updatingCount: number;
  waitingCount: number;
  degradedCount: number;
  completionPct: number;
  durationText: string;
}

export interface NodeComponentViewModel {
  id: Id;
  name: string;
  version: string;
  isTargetVersion: boolean;
  available: boolean;
  progressing: boolean;
  degraded: boolean;
  statusIcon: StatusIconKind;
  statusColor: string;
  message?: string;
}

export interface PartitionedComponents {
  clusterComponents: ComponentState[];
  componentsByNodeId: Map<Id, ComponentState[]>;
  changeWindowComponents: ComponentState[];
}

export interface NodeMemoryViewModel {
  allocatedGiB: number;
  capacityGiB: number;
  freeGiB: number;
  pct: number;
  text: string;
  freeText: string;
  barColor: string;
}

export interface GroupMemoryHeadroomViewModel {
  totalCapacityGiB: number;
  totalAllocatedGiB: number;
  totalFreeGiB: number;
  schedulableFreeGiB: number;
  schedulableNodeCount: number;
  highestNodeAllocatedGiB: number;
  requiredSpareGiB: number;
  landingFreeGiB: number;
  hasEnoughSpare: boolean;
  summaryText: string;
  formulaText: string;
  statusIcon: StatusIconKind;
  statusColor: string;
}

export interface NodeRowViewModel {
  node: NodeState;
  assessmentKey: "completed" | "progressing" | "degraded" | "outdated";
  assessmentLabel: string;
  assessmentIcon: StatusIconKind;
  assessmentColor: string;
  phaseLabel: string;
  phaseIcon: StatusIconKind;
  phaseColor: string;
  activity?: string;
  hostName?: string;
  zone?: string;
  cordoned: boolean;
  progressPct?: number;
  versionText: string;
  isTargetVersion: boolean;
  ledColor: string;
  podCount: number;
  cpuText: string;
  cpuPct: number;
  memory?: NodeMemoryViewModel;
  components: NodeComponentViewModel[];
  trust?: NodeTrustViewModel;
  /** Present when node network/readiness fields or snapshot.network are active. */
  nodeStatusText?: string;
  nodeStatusIcon?: StatusIconKind;
  nodeStatusColor?: string;
  readyCondition?: NodeState["readyCondition"];
  readyConditionColor?: string;
  taints?: string[];
  unreachable?: boolean;
  /** Capacity lessons: active pressure conditions and actual usage. */
  pressure?: NodePressureCondition[];
  usedCpu?: number;
  usedMemoryGiB?: number;
}

export interface GroupViewModel {
  id: Id;
  name: string;
  paused: boolean;
  maxUnavailable: number;
  totalNodes: number;
  updatedCount: number;
  updatingCount: number;
  degradedCount: number;
  completionPct: number;
  completionText: string;
  assessmentLabel: string;
  assessmentIcon: StatusIconKind;
  assessmentColor: string;
  order?: number;
  canaries?: number;
  serial?: boolean;
  phase?: UpdateGroupState["phase"];
  currentZone?: string;
  rolloutDetailText?: string;
  rolloutDetailIcon?: StatusIconKind;
  rolloutDetailColor?: string;
  hasVms: boolean;
  memoryHeadroom?: GroupMemoryHeadroomViewModel;
  trustSummary?: GroupTrustSummaryViewModel;
  nodes: NodeRowViewModel[];
}

export interface AlertViewModel {
  id: Id;
  name: string;
  severity: Severity;
  severityLabel: string;
  severityIcon: StatusIconKind;
  severityColor: string;
  sinceText: string;
  firedAtText: string;
  impact: string;
  message: string;
  nodeId?: Id;
}

export interface WorkloadAffectedPodViewModel {
  id: Id;
  nodeName?: string;
  phase: PodPhase;
  phaseLabel: string;
  unreachable: boolean;
  suspect?: boolean;
  reason?: string;
  crashCount?: number;
  restartInSeconds?: number;
  restartInText?: string;
  statusText?: string;
  lastTerminationReason?: string;
  nominatedNodeId?: Id;
  nominatedNodeName?: string;
}

export type WorkloadInstanceStateKey =
  | "running"
  | "starting"
  | "evacuating"
  | "terminating"
  | "pending"
  | "crashed"
  | "suspect";

export interface WorkloadInstanceViewModel {
  id: Id;
  indexLabel: string;
  nodeId: Id | null;
  nodeName?: string;
  zone?: string;
  phase: PodPhase;
  stateKey: WorkloadInstanceStateKey;
  stateLabel: string;
  stateIcon: StatusIconKind;
  stateColor: string;
  unreachable: boolean;
  suspect: boolean;
  reason?: string;
  crashCount?: number;
  restartInSeconds?: number;
  restartInText?: string;
  statusText?: string;
  lastTerminationReason?: string;
  nominatedNodeId?: Id;
  nominatedNodeName?: string;
}

export interface WorkloadViewModel {
  id: Id;
  name: string;
  kind: "app" | "platform";
  controller?: WorkloadState["controller"];
  color: string;
  availableReplicas: number;
  replicas: number;
  runningCount: number;
  startingCount: number;
  evacuatingCount: number;
  terminatingCount: number;
  unreachableCount: number;
  pendingCount: number;
  crashedCount: number;
  suspectCount: number;
  pendingReasons: string[];
  affectedPods: WorkloadAffectedPodViewModel[];
  instances: WorkloadInstanceViewModel[];
  readyIcon: StatusIconKind;
  readyColor: string;
  disruptionText?: string;
  sloTargetText?: string;
  isVm: boolean;
  memoryPerReplicaGiB?: number;
  storageBlocked: boolean;
  resources?: WorkloadResources;
  hpa?: HpaState;
}

export interface VirtualMachineRowViewModel {
  workloadId: Id;
  name: string;
  color: string;
  podId?: Id;
  nodeId: Id | null;
  nodeName: string;
  targetNodeName?: string;
  status: string;
  statusTone: "running" | "migrating" | "stopped" | "starting" | "error";
  statusIcon: StatusIconKind;
  statusColor: string;
  liveMigratable: boolean;
  liveMigratableText: "True" | "False";
  liveMigratableIcon: StatusIconKind;
  liveMigratableColor: string;
  notMigratableReason?: string;
  notMigratableMessage?: string;
  notMigratableTooltip?: string;
  evictionStrategy: VirtualMachineInfo["evictionStrategy"];
  evictionBlocksDrain: boolean;
  isBlockingDrain: boolean;
  runStrategy?: VirtualMachineInfo["runStrategy"];
  launcherOutdated: boolean;
  outdatedText: "Yes" | "No";
  guestOs?: string;
  memoryGiB?: number;
  memoryText?: string;
  storageAccessMode?: VirtualMachineInfo["storageAccessMode"];
  storageShortLabel?: "RWX" | "RWO";
  migrationsLast24h?: number;
  excessiveMigrations: boolean;
  activeMigrationId?: Id;
  activeMigrationPhase?: string;
  activeMigrationProgressPct?: number;
}

export interface VirtualMachinesSummaryViewModel {
  totalCount: number;
  runningCount: number;
  migratingCount: number;
  stoppedCount: number;
  startingCount: number;
  notMigratableCount: number;
  blockingCount: number;
  outdatedCount: number;
  totalMemoryGiB: number;
  rows: VirtualMachineRowViewModel[];
}

export interface MigrationRowViewModel {
  id: Id;
  name: string;
  workloadId: Id;
  vmiName: string;
  vmiColor: string;
  podId: Id;
  sourceNodeId: Id;
  sourceNodeName: string;
  targetNodeId?: Id;
  targetNodeName?: string;
  routeText: string;
  phase: string;
  phaseTone: "running" | "preparing" | "queued" | "succeeded" | "failed";
  phaseIcon: StatusIconKind;
  phaseColor: string;
  isActive: boolean;
  isRunning: boolean;
  isTerminal: boolean;
  progressPct: number;
  trigger: MigrationState["trigger"];
  triggerLabel: string;
  startedAtSimSeconds: number;
  finishedAtSimSeconds?: number;
  durationSeconds: number;
  durationText: string;
  failureReason?: string;
}

export interface MigrationsSummaryViewModel {
  totalCount: number;
  activeCount: number;
  runningCount: number;
  queuedCount: number;
  succeededCount: number;
  failedCount: number;
  rows: MigrationRowViewModel[];
}

export interface OperationLogRowViewModel {
  atText: string;
  text: string;
  level: "info" | "warning" | "error";
  icon: StatusIconKind;
  kind?: "command" | "output";
  shellPrompt?: string;
  hostId?: string;
  hostLabel?: string;
  hostAccentColor?: string;
  isRootPrompt?: boolean;
}

export interface ShellSessionInfo {
  hostId: string;
  hostLabel: string;
  user?: string;
  isRoot: boolean;
  isDebugShell: boolean;
  accentColor: string;
}

export interface TerminalHostSummary {
  hostId: string;
  label: string;
  accentColor: string;
  commandCount: number;
  lineCount: number;
  warningCount: number;
  errorCount: number;
  isActive: boolean;
}

export interface DatastoreMemberViewModel {
  nodeId: Id;
  name: string;
  healthy: boolean;
  isLeader: boolean;
  removed: boolean;
  statusKey: "healthy" | "unhealthy" | "removed";
  statusLabel: string;
  statusIcon: StatusIconKind;
  statusColor: string;
}

export interface DatastoreViewModel {
  kind: string;
  quorum: DatastoreState["quorum"];
  quorumLabel: string;
  quorumShortLabel: string;
  quorumIcon: StatusIconKind;
  quorumColor: string;
  healthyCount: number;
  activeCount: number;
  totalCount: number;
  removedCount: number;
  hasLeader: boolean;
  leaderName?: string;
  message?: string;
  members: DatastoreMemberViewModel[];
}

export interface BackupMarkerViewModel {
  id: Id;
  label: string;
  takenAtSimSeconds: number;
  takenAtText: string;
  version: string;
  location: string;
  isOffCluster: boolean;
  usable: boolean;
  reason?: string;
  statusLabel: string;
  statusIcon: StatusIconKind;
  statusColor: string;
  tooltipText: string;
}

export type CertificateExpiryUrgency = "expired" | "expiring-soon" | "upcoming" | "healthy";

export type CaRoleTone = "expired" | "transitional" | "new" | "old" | "inactive" | "active";

export interface CaBadgeViewModel {
  id: Id;
  label: string;
  shortLabel: string;
  tone: CaRoleTone;
  color: string;
}

export interface NodeTrustViewModel {
  trustedCAs: CaBadgeViewModel[];
  leafSignedBy?: CaBadgeViewModel;
  trustsCount: number;
  summaryText: string;
}

export interface GroupTrustSummaryViewModel {
  nodesWithTrust: number;
  trustsMultipleCount: number;
  summaryText: string;
  toneColor: string;
}

export interface CertificateRowViewModel {
  cert: CertificateState;
  id: Id;
  name: string;
  kind: "ca" | "leaf";
  kindLabel: "CA" | "Leaf";
  caStateLabel?: "Active" | "Transitional" | "Inactive";
  caStateIcon?: StatusIconKind;
  caStateColor?: string;
  location: string;
  configurable: boolean;
  configurableLabel: "Yes" | "No";
  deployments: string[];
  deploymentsText: string;
  propagation?: string;
  propagationComplete?: boolean;
  propagationPct?: number;
  rotationStatus?: string;
  rotationStatusIcon?: StatusIconKind;
  rotationStatusColor?: string;
  rotationStatusTone?: "error" | "working" | "action" | "ok";
  signedById?: Id;
  signedByName?: string;
  remainingSeconds: number;
  daysLeftExact: number;
  daysLeftRounded: number;
  daysLeftText: string;
  daysLeftShortText: string;
  expired: boolean;
  expiringSoon: boolean;
  urgency: CertificateExpiryUrgency;
  urgencyIcon: StatusIconKind;
  urgencyColor: string;
  tooltipText: string;
}

export interface ExpiryTimelineBarViewModel {
  certId: Id;
  name: string;
  kind: "ca" | "leaf";
  kindLabel: "CA" | "Leaf";
  caStateLabel?: "Active" | "Transitional" | "Inactive";
  daysLeftExact: number;
  daysLeftShortText: string;
  daysLeftText: string;
  expired: boolean;
  expiringSoon: boolean;
  urgency: CertificateExpiryUrgency;
  urgencyIcon: StatusIconKind;
  urgencyColor: string;
  barLeftPct: number;
  barWidthPct: number;
  isTransitional: boolean;
  tooltipText: string;
}

export interface ExpiryTimelineAxisTick {
  pct: number;
  label: string;
  isToday?: boolean;
}

export interface ExpiryTimelineViewModel {
  todayPct: number;
  hasExpired: boolean;
  minDays: number;
  maxDays: number;
  futureSpanDays: number;
  expiredSpanDays: number;
  axisTicks: ExpiryTimelineAxisTick[];
  bars: ExpiryTimelineBarViewModel[];
}

export interface CertificatesSummaryViewModel {
  totalCount: number;
  caCount: number;
  leafCount: number;
  expiredCount: number;
  expiringSoonCount: number;
  transitionalCount: number;
  needsPropagationCount: number;
  overallIcon: StatusIconKind;
  overallColor: string;
  overallLabel: string;
  rows: CertificateRowViewModel[];
  timeline: ExpiryTimelineViewModel;
}

export interface TrustLinkItemViewModel {
  id: Id;
  fromNodeId: Id;
  fromNodeName: string;
  toNodeId: Id;
  toNodeName: string;
  label: string;
  status: TrustLink["status"];
  statusLabel: "OK" | "Transition" | "Broken";
  statusIcon: StatusIconKind;
  statusColor: string;
  reason?: string;
}

export interface TrustLinkReasonSummary {
  status: "broken" | "transition";
  text: string;
  count: number;
}

export interface TrustLinkGroupViewModel {
  label: string;
  totalCount: number;
  okCount: number;
  transitionCount: number;
  brokenCount: number;
  overallStatus: TrustLink["status"];
  statusLabel: string;
  statusIcon: StatusIconKind;
  statusColor: string;
  reasons: TrustLinkReasonSummary[];
  links: TrustLinkItemViewModel[];
}

export interface TrustLinksSummaryViewModel {
  totalCount: number;
  okCount: number;
  transitionCount: number;
  brokenCount: number;
  okPct: number;
  transitionPct: number;
  brokenPct: number;
  overallStatus: TrustLink["status"];
  overallLabel: string;
  overallIcon: StatusIconKind;
  overallColor: string;
  groups: TrustLinkGroupViewModel[];
}

export interface ChangeWindowStepViewModel {
  id: Id;
  index: number;
  label: string;
  version: string;
  statusText: string;
  statusTone: "done" | "active" | "warning" | "error" | "queued";
  statusIcon: StatusIconKind;
  statusColor: string;
  isCurrent: boolean;
  isComplete: boolean;
  isDegraded: boolean;
}

export interface ChangeWindowViewModel {
  totalSteps: number;
  completedCount: number;
  activeStepLabel?: string;
  hasWarning: boolean;
  hasFailed: boolean;
  steps: ChangeWindowStepViewModel[];
}

export interface NetworkDeviceRowViewModel {
  id: Id;
  name: string;
  kind: NetworkDeviceKind | "device";
  kindLabel: string;
  model?: string;
  status: NetworkDeviceStatus;
  statusLabel: string;
  statusIcon: StatusIconKind;
  statusColor: string;
  firmware: string;
  isTargetFirmware: boolean;
  progressPct?: number;
  activity?: string;
}

export interface BondMemberViewModel {
  linkId: Id;
  interfaceName: string;
  peerName?: string;
  status: "up" | "down";
  statusText: string;
  active: boolean;
  flapping: boolean;
  failureCount?: number;
}

export interface BondRowViewModel {
  serverId: Id;
  nodeName: string;
  bondName: string;
  mode: string;
  status: "up" | "degraded" | "down";
  statusLabel: string;
  statusIcon: StatusIconKind;
  statusColor: string;
  activeInterface: string;
  hasFlapping: boolean;
  members: BondMemberViewModel[];
}

export interface VirtualIpRowViewModel {
  id: Id;
  name: string;
  holderNodeId?: Id;
  holderNodeName?: string;
  holderUnreachable: boolean;
  statusTone: "active" | "unreachable" | "offline";
  statusLabel: string;
  statusIcon: StatusIconKind;
  statusColor: string;
}

export interface NetworkStatusNoticeViewModel {
  componentName: string;
  text: string;
  tone: "error" | "warning" | "working" | "info";
  icon: StatusIconKind;
  color: string;
}

export interface NetworkSummaryViewModel {
  totalDevices: number;
  upDevices: number;
  upgradingDevices: number;
  rebootingDevices: number;
  downDevices: number;
  totalBonds: number;
  degradedBonds: number;
  downBonds: number;
  flappingBonds: number;
  offlineVips: number;
  overallIcon: StatusIconKind;
  overallColor: string;
  overallLabel: string;
  zoneModeNotice?: { text: string; isFullDisruption: boolean };
  statusNotices: NetworkStatusNoticeViewModel[];
  devices: NetworkDeviceRowViewModel[];
  bonds: BondRowViewModel[];
  vips: VirtualIpRowViewModel[];
  changeWindow: ChangeWindowViewModel | null;
}

export type StorageThresholdTone = "ok" | "nearfull" | "backfillfull" | "full";
export type StoragePgTone = "clean" | "recovering" | "degraded" | "blocked";

export interface StorageHealthCheckViewModel {
  code: string;
  severity: StorageHealthCheck["severity"];
  severityTag: "WRN" | "ERR";
  icon: StatusIconKind;
  color: string;
  summary: string;
  detail: string[];
}

export interface StorageMonitorViewModel {
  name: string;
  nodeId: Id;
  nodeName: string;
  inQuorum: boolean;
  statusLabel: "In quorum" | "Down";
  statusIcon: StatusIconKind;
  statusColor: string;
}

export interface StoragePgStateViewModel {
  state: string;
  count: number;
  pct: number;
  tone: StoragePgTone;
  icon: StatusIconKind;
  color: string;
}

export interface StorageDegradedObjectsViewModel {
  degraded: number;
  total: number;
  pct: number;
  text: string;
}

export interface StorageUsageViewModel {
  usedTiB: number;
  totalTiB: number;
  usedFraction: number;
  usedPct: number;
  usedText: string;
  pctText: string;
  ratios: StorageClusterState["ratios"];
  nearfullPct: number;
  backfillfullPct: number;
  fullPct: number;
  thresholdStatus: StorageThresholdTone;
  thresholdLabel: "Normal" | "Nearfull" | "Backfillfull" | "Full";
  thresholdIcon: StatusIconKind;
  thresholdColor: string;
  barColor: string;
}

export interface StorageRecoveryFlowViewModel {
  fromNodeId: Id;
  fromNodeName: string;
  toNodeId: Id;
  toNodeName: string;
  pgs: number;
}

export interface StorageRecoveryViewModel {
  bytesPerSec: number;
  objectsPerSec: number;
  rateText: string;
  objectsText: string;
  flowCount: number;
  flowPgsTotal: number;
  flows: StorageRecoveryFlowViewModel[];
}

export interface StorageOsdRowViewModel {
  id: number;
  label: string;
  nodeId: Id;
  nodeName: string;
  rack?: string;
  host: string;
  crushLocation: string;
  up: boolean;
  in: boolean;
  status: OsdState["status"];
  statusIcon: StatusIconKind;
  statusColor: string;
  inOutLabel: "in" | "out";
  usedFraction: number;
  usedPct: number;
  usedPctText: string;
  usedTone: StorageThresholdTone;
  usedColor: string;
  pgCount?: number;
  diskId?: Id;
  diskBay?: number;
  diskModel?: string;
  diskHealth?: DiskState["health"];
  diskHealthLabel?: string;
  diskHealthIcon?: StatusIconKind;
  diskHealthColor?: string;
}

export interface StorageUnassignedDiskViewModel {
  id: Id;
  serverId?: Id;
  serverName?: string;
  bay?: number;
  model?: string;
  health: DiskState["health"];
  healthLabel: string;
  healthIcon: StatusIconKind;
  healthColor: string;
}

export interface StorageBucketFlagViewModel {
  bucket: string;
  flags: string[];
}

export interface StorageSummaryViewModel {
  name: string;
  health: StorageClusterState["health"];
  healthIcon: StatusIconKind;
  healthColor: string;
  failureDomain: StorageClusterState["failureDomain"];
  replicas: StorageClusterState["replicas"];
  replicasLabel: string;
  checks: StorageHealthCheckViewModel[];
  flags: string[];
  bucketFlags: StorageBucketFlagViewModel[];
  monitors: StorageMonitorViewModel[];
  monitorsSummaryText: string;
  monitorsInQuorum: number;
  monitorsTotal: number;
  monitorsQuorumTone: "ok" | "warning" | "error";
  monitorsQuorumIcon: StatusIconKind;
  monitorsQuorumColor: string;
  usage: StorageUsageViewModel;
  pgTotal: number;
  pgStates: StoragePgStateViewModel[];
  degradedObjects?: StorageDegradedObjectsViewModel;
  recovery?: StorageRecoveryViewModel;
  osdTotal: number;
  osdUpCount: number;
  osdInCount: number;
  osdDownCount: number;
  osdOutCount: number;
  osdDestroyedCount: number;
  osdSummaryText: string;
  osds: StorageOsdRowViewModel[];
  unassignedDisks: StorageUnassignedDiskViewModel[];
}

export type SelfHealingStateKind = SelfHealingState["state"];

export interface SelfHealingSystemViewModel {
  name: string;
  enabled: boolean;
  enabledLabel: "Enabled" | "Disabled";
  state: SelfHealingStateKind;
  stateLabel: string;
  stateTone: "ok" | "active" | "meltdown" | "blocked" | "disabled";
  stateIcon: StatusIconKind;
  stateColor: string;
  unhealthy?: number;
  total?: number;
  unhealthyPct?: number;
  ratioText?: string;
  detail?: string;
}

export interface HostRowViewModel {
  serverId: Id;
  name: string;
  zone?: string;
  model?: string;
  power: PowerState;
  powerLabel: "On" | "Off" | "POST" | "Faulted";
  healthLed: HealthLed;
  ledColor: string;
  statusTone: "ok" | "warning" | "error" | "off";
  statusIcon: StatusIconKind;
  statusColor: string;
  activity?: string;
  vmCount: number;
  unhealthyVmCount: number;
}

export interface SelfHealZoneCapacityViewModel {
  zone: string;
  totalNodes: number;
  healthyNodes: number;
  used: number;
  capacity: number;
  free: number;
  freePct: number;
  usedPct: number;
  unit: "GiB" | "units";
  freeText: string;
  tone: "ok" | "warning" | "error";
  barColor: string;
}

export interface SelfHealWorkerNodeViewModel {
  id: Id;
  name: string;
  zone?: string;
  hostName?: string;
  lifecycle: NodeLifecycle;
  stateLabel: string;
  stateTone: "ok" | "active" | "error";
  stateIcon: StatusIconKind;
  stateColor: string;
  ledColor: string;
  activity?: string;
  progressPct?: number;
  instanceCount: number;
  suspectInstanceCount: number;
  crashedInstanceCount: number;
  isEmptyHealthy: boolean;
  isAvailableForCapacity: boolean;
  capacity: number;
  allocated: number;
  free: number;
  usedPct: number;
  freePct: number;
  unit: "GiB" | "units";
  capacityText: string;
  freeText: string;
  barColor: string;
}

export interface SelfHealOtherNodeIssueViewModel {
  id: Id;
  name: string;
  zone?: string;
  stateLabel: string;
  activity?: string;
}

export interface SelfHealingSummaryViewModel {
  panelTitle: string;
  system?: SelfHealingSystemViewModel;
  overallLabel: string;
  overallIcon: StatusIconKind;
  overallColor: string;
  overallTone: "ok" | "active" | "warning" | "error" | "disabled";
  hosts: HostRowViewModel[];
  hostsTotal: number;
  hostsOnCount: number;
  hostsFaultedCount: number;
  hostsOffCount: number;
  hostsWithActivityCount: number;
  workers: SelfHealWorkerNodeViewModel[];
  workerTotal: number;
  workerHealthyCount: number;
  workerUnhealthyCount: number;
  workerEmptyHealthyCount: number;
  workerUnit: "GiB" | "units";
  fleetFreePct: number;
  fleetUsedPct: number;
  fleetFreeText: string;
  fleetCapacityTone: "ok" | "warning" | "error";
  zones: SelfHealZoneCapacityViewModel[];
  unhealthyOtherNodes: SelfHealOtherNodeIssueViewModel[];
  alerts: AlertViewModel[];
  nodeVocab: string;
  hostVocab: string;
  instanceVocab: string;
}

export type CapacityTone = "ok" | "warning" | "error";

export interface CapacityNodeViewModel {
  id: Id;
  name: string;
  role: NodeState["role"];
  lifecycle: NodeLifecycle;
  schedulable: boolean;
  readyCondition?: NodeState["readyCondition"];
  ledColor: string;
  statusLabel: string;
  statusTone: CapacityTone;
  statusIcon: StatusIconKind;
  statusColor: string;
  podCount: number;
  cpuCapacity: number;
  cpuRequested: number;
  cpuUsed?: number;
  cpuReqPct: number;
  cpuUsedPct?: number;
  cpuReqText: string;
  cpuUsedText?: string;
  cpuGapPct?: number;
  cpuReqTone: CapacityTone;
  cpuUsedTone?: CapacityTone;
  hasMemory: boolean;
  memCapacityGiB: number;
  memRequestedGiB: number;
  memUsedGiB?: number;
  memReqPct: number;
  memUsedPct?: number;
  memReqText?: string;
  memUsedText?: string;
  memReqTone: CapacityTone;
  memUsedTone?: CapacityTone;
  pressure: NodePressureCondition[];
  taints: string[];
}

export interface CapacityPendingPodViewModel {
  id: Id;
  workloadId: Id;
  workloadName: string;
  namespace?: string;
  color: string;
  reason?: string;
  nominatedNodeId?: Id;
  nominatedNodeName?: string;
  qosClass?: QosClass;
  priority?: number;
  priorityClassName?: string;
}

export interface CapacityQuotaResourceViewModel {
  resource: string;
  used: string;
  hard: string;
  usedFraction: number;
  usedPct: number;
  tone: CapacityTone;
  barColor: string;
}

export interface CapacityQuotaViewModel {
  namespace: string;
  name: string;
  resources: CapacityQuotaResourceViewModel[];
  anyExceeded: boolean;
  anyHigh: boolean;
}

export interface CapacityLimitRangeViewModel {
  namespace: string;
  name: string;
  defaultRequestText?: string;
  defaultLimitText?: string;
}

export interface CapacityPriorityClassViewModel {
  name: string;
  value: number;
  valueText: string;
  globalDefault: boolean;
  preemptionPolicy: "PreemptLowerPriority" | "Never";
  builtIn: boolean;
}

export interface CapacityHpaViewModel {
  workloadId: Id;
  workloadName: string;
  reference: string;
  namespace?: string;
  color: string;
  currentReplicas: number;
  desiredReplicas: number;
  minReplicas: number;
  maxReplicas: number;
  currentCpuPct: number | null;
  targetCpuPct: number;
  targetsText: string;
  limitedReason?: string;
  isLimited: boolean;
  fillPct: number;
  tone: CapacityTone;
  barColor: string;
}

export interface CapacityFailedPodViewModel {
  id: Id;
  name: string;
  namespace: string;
  workloadId: Id;
  nodeId: Id;
  nodeName: string;
  reason: string;
  message: string;
  atSimSeconds: number;
  ageText: string;
}

export interface CapacityJoinTokenViewModel {
  id: string;
  expired: boolean;
  forever: boolean;
  ttlText: string;
  statusLabel: "Active" | "Forever" | "Expired";
  tone: CapacityTone;
  icon: StatusIconKind;
  color: string;
}

export interface CapacitySummaryViewModel {
  nodeCount: number;
  workerCount: number;
  fleetCpuCap: number;
  fleetCpuReq: number;
  fleetCpuUsed?: number;
  fleetCpuReqPct: number;
  fleetCpuUsedPct?: number;
  fleetCpuGapPct?: number;
  fleetCpuReqText: string;
  fleetCpuUsedText?: string;
  hasIdleButFullGap: boolean;
  fleetHasMemory: boolean;
  fleetMemCapGiB: number;
  fleetMemReqGiB: number;
  fleetMemUsedGiB?: number;
  fleetMemReqPct: number;
  fleetMemUsedPct?: number;
  fleetMemReqText?: string;
  fleetMemUsedText?: string;
  pressureNodeCount: number;
  notReadyNodeCount: number;
  cordonedNodeCount: number;
  pendingCount: number;
  failedPodCount: number;
  limitedHpaCount: number;
  exceededQuotaCount: number;
  activeJoinTokenCount: number;
  expiredJoinTokenCount: number;
  foreverJoinTokenCount: number;
  overallLabel: string;
  overallIcon: StatusIconKind;
  overallColor: string;
  overallTone: CapacityTone;
  nodes: CapacityNodeViewModel[];
  pendingPods: CapacityPendingPodViewModel[];
  hpas: CapacityHpaViewModel[];
  failedPods: CapacityFailedPodViewModel[];
  quotas: CapacityQuotaViewModel[];
  limitRanges: CapacityLimitRangeViewModel[];
  priorityClasses: CapacityPriorityClassViewModel[];
  joinTokens: CapacityJoinTokenViewModel[];
  nodeVocab: string;
  instanceVocab: string;
}

export interface DebriefAvailabilityRow {
  workloadId: Id;
  name: string;
  kind: "app" | "platform" | "unknown";
  color: string;
  availability: number;
  availabilityText: string;
  sloTarget?: number;
  sloTargetText: string;
  sloMet: boolean;
  isVm?: boolean;
  vmStatus?: string;
  launcherOutdated?: boolean;
  migrationsLast24h?: number;
}

export interface DebriefMistakeRow {
  decisionId: Id;
  prompt?: string;
  note: string;
}

export interface DebriefViewModel {
  totalScore: number;
  gradeLabel: string;
  gradeIcon: StatusIconKind;
  gradeColor: string;
  durationText: string;
  availabilityRows: DebriefAvailabilityRow[];
  mistakes: DebriefMistakeRow[];
  sections: { title: string; body: string }[];
}

export type KeyAction =
  | { type: "play-pause" }
  | { type: "next-step" }
  | { type: "restart" }
  | { type: "toggle-auto-follow" }
  | { type: "toggle-network-overlay" }
  | { type: "toggle-captions" }
  | { type: "toggle-fullscreen" }
  | { type: "toggle-left-panel" }
  | { type: "toggle-right-panel" }
  | { type: "toggle-operation-log" }
  | { type: "cycle-text-size" }
  | { type: "cycle-room-style" }
  | { type: "toggle-view-settings" }
  | { type: "toggle-help" }
  | { type: "exit-to-title" }
  | { type: "select-scenario"; scenarioId: Id }
  | { type: "select-title-scenario"; scenarioId: Id }
  | { type: "decision-move"; delta: -1 | 1 }
  | { type: "decision-confirm" }
  | { type: "decision-pick"; index: number };

export interface FollowState {
  autoFollow: boolean;
  hasUserPreference: boolean;
}

export function resolveFollowForRun(state: FollowState, mode: Mode): boolean {
  return state.hasUserPreference ? state.autoFollow : mode === "walkthrough";
}

export function toggleFollowState(state: FollowState): FollowState {
  return {
    autoFollow: !state.autoFollow,
    hasUserPreference: true,
  };
}

export function turnFollowOffOnManualCamera(state: FollowState): {
  next: FollowState;
  becameOff: boolean;
} {
  if (!state.autoFollow) {
    return { next: state, becameOff: false };
  }
  return {
    next: { autoFollow: false, hasUserPreference: true },
    becameOff: true,
  };
}

export function resolveNetworkOverlayDefault(
  snapshot: Pick<ClusterSnapshot, "network" | "storage">,
): boolean {
  return Boolean(snapshot.network || snapshot.storage);
}

export interface KeyContext {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
  screen: ScreenMode;
  hasDecisionFocus: boolean;
  isTypingTarget: boolean;
  scenarios: readonly ScenarioDefinition[];
  /** Number of options when an interactive command-style decision dialog is open and visible. */
  commandDecisionOptionCount?: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function formatClock(simSeconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(simSeconds) ? simSeconds : 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatDurationSince(elapsedSeconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0));
  if (total < 60) {
    return `${total}s`;
  }
  if (total < 3600) {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}m ${String(s).padStart(2, "0")}s`;
  }
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export function pluralize(word: string): string {
  const trimmed = word.trim();
  if (!trimmed) return "";
  if (/s$/i.test(trimmed)) return trimmed;
  if (/[^aeiou]y$/i.test(trimmed)) return `${trimmed.slice(0, -1)}ies`;
  if (/(?:x|z|ch|sh)$/i.test(trimmed)) return `${trimmed}es`;
  return `${trimmed}s`;
}

export function formatDrainLabel(drainWord: string): string {
  const trimmed = drainWord.trim();
  if (!trimmed) return "Draining";
  if (/\s/.test(trimmed) || /(?:tion|ing)$/i.test(trimmed)) return trimmed;
  if (trimmed.toLowerCase() === "drain") {
    return trimmed[0] === "d" ? "draining" : "Draining";
  }
  if (/e$/i.test(trimmed)) return `${trimmed.slice(0, -1)}ing`;
  return `${trimmed}ing`;
}

export function getWorkloadColor(colorIndex: number): string {
  const len = WORKLOAD_PALETTE.length;
  const idx = ((Math.trunc(colorIndex) % len) + len) % len;
  return WORKLOAD_PALETTE[idx] ?? WORKLOAD_PALETTE[0];
}

export function getHealthLedColor(led: NodeState["healthLed"]): string {
  switch (led) {
    case "green":
      return STATUS_COLORS.newVersion;
    case "amber":
      return STATUS_COLORS.working;
    case "red":
      return STATUS_COLORS.failed;
    case "off":
      return STATUS_COLORS.off;
  }
}

export function normalizeVersion(version: string): string {
  return version.trim().replace(/^v(?=\d)/i, "");
}

export function extractTargetVersion(message: string | undefined): string | undefined {
  if (!message) return undefined;
  const match = /\bTarget:\s*([^\s·,;()]+)/i.exec(message);
  return match?.[1]?.trim();
}

export function isComponentAtTargetVersion(
  comp: ComponentState,
  snapshotToVersion: string,
): boolean {
  const explicitTarget = extractTargetVersion(comp.message);
  const target = explicitTarget ?? snapshotToVersion;
  return normalizeVersion(comp.version) === normalizeVersion(target);
}

/** Returns true for cluster nodes (`joined` unset or `true`); false for unjoined spare servers. */
export function isJoinedNode(node: Pick<NodeState, "joined">): boolean {
  return node.joined !== false;
}

export function partitionComponents(
  components: readonly ComponentState[],
  nodes: readonly NodeState[],
): PartitionedComponents {
  const nodeIdById = new Map<string, Id>();
  const nodeIdByName = new Map<string, Id>();
  for (const node of nodes) {
    if (!isJoinedNode(node)) continue;
    nodeIdById.set(node.id, node.id);
    nodeIdByName.set(node.name, node.id);
  }

  const clusterComponents: ComponentState[] = [];
  const componentsByNodeId = new Map<Id, ComponentState[]>();
  const changeWindowComponents: ComponentState[] = [];

  for (const comp of components) {
    const rawGroup = comp.group?.trim();
    if (rawGroup) {
      if (rawGroup.toLowerCase() === "change-window") {
        changeWindowComponents.push(comp);
        continue;
      }
      let matchedNodeId: Id | undefined;
      const isExplicitNodeGroup = /^node:/i.test(rawGroup);
      if (isExplicitNodeGroup) {
        const key = rawGroup.slice(5).trim();
        matchedNodeId = nodeIdById.get(key) ?? nodeIdByName.get(key);
      } else {
        matchedNodeId = nodeIdById.get(rawGroup) ?? nodeIdByName.get(rawGroup);
      }

      if (matchedNodeId !== undefined) {
        const list = componentsByNodeId.get(matchedNodeId);
        if (list) {
          list.push(comp);
        } else {
          componentsByNodeId.set(matchedNodeId, [comp]);
        }
        continue;
      }
      if (isExplicitNodeGroup) {
        continue;
      }
    }
    clusterComponents.push(comp);
  }

  return { clusterComponents, componentsByNodeId, changeWindowComponents };
}

export function groupComponents(
  components: readonly ComponentState[],
  toVersion: string,
  nodes?: readonly NodeState[],
): ComponentGroupSummary[] {
  const { clusterComponents } = partitionComponents(components, nodes ?? []);
  const groupsMap = new Map<string, ComponentViewModel[]>();

  for (const comp of clusterComponents) {
    const groupName = comp.group?.trim() || "Core";
    const isVersionTarget = isComponentAtTargetVersion(comp, toVersion);
    const isUpdated = isVersionTarget && comp.available && !comp.progressing && !comp.degraded;

    const vm: ComponentViewModel = {
      component: comp,
      isUpdated,
      isVersionTarget,
      availableIcon: comp.available ? "check" : "error",
      availableText: comp.available ? "Available" : "Unavailable",
      availableColor: comp.available ? STATUS_COLORS.newVersion : STATUS_COLORS.failed,
      progressingIcon: comp.progressing ? "working" : "info",
      progressingText: comp.progressing ? "Progressing" : "Idle",
      progressingColor: comp.progressing ? STATUS_COLORS.working : STATUS_COLORS.off,
      degradedIcon: comp.degraded ? "warning" : "check",
      degradedText: comp.degraded ? "Degraded" : "Healthy",
      degradedColor: comp.degraded ? STATUS_COLORS.failed : STATUS_COLORS.newVersion,
    };

    const existing = groupsMap.get(groupName);
    if (existing) {
      existing.push(vm);
    } else {
      groupsMap.set(groupName, [vm]);
    }
  }

  const summaries: ComponentGroupSummary[] = [];
  for (const [name, items] of groupsMap.entries()) {
    let updatedCount = 0;
    let progressingCount = 0;
    let degradedCount = 0;
    for (const item of items) {
      if (item.isUpdated) updatedCount++;
      if (item.component.progressing) progressingCount++;
      if (item.component.degraded || !item.component.available) degradedCount++;
    }
    summaries.push({
      name,
      items,
      total: items.length,
      updatedCount,
      progressingCount,
      degradedCount,
      isParallel: items.length > 1,
    });
  }

  return summaries;
}

export function summarizeControlPlane(snapshot: ClusterSnapshot): ControlPlaneSummary {
  const joinedNodes = snapshot.nodes.filter(isJoinedNode);
  const { clusterComponents } = partitionComponents(snapshot.components, joinedNodes);
  const total = clusterComponents.length;
  let updatedCount = 0;
  let updatingCount = 0;
  let degradedCount = 0;
  const updatingNames: string[] = [];

  for (const comp of clusterComponents) {
    const degraded = comp.degraded || !comp.available;
    if (degraded) degradedCount++;
    if (comp.progressing) {
      updatingCount++;
      updatingNames.push(comp.name);
    } else if (
      (isComponentAtTargetVersion(comp, snapshot.toVersion) || snapshot.finished) &&
      comp.available &&
      !comp.degraded
    ) {
      updatedCount++;
    }
  }

  const waitingCount = Math.max(0, total - updatedCount - updatingCount);
  const cpNodeFault = joinedNodes.some(
    (n) => n.role === "control-plane" && (n.lifecycle === "failed" || n.power === "faulted"),
  );
  const cpNodeProgressing = joinedNodes.some(
    (n) => n.role === "control-plane" && n.lifecycle !== "ready",
  );
  const reportedComplete =
    normalizeVersion(snapshot.clusterVersion) === normalizeVersion(snapshot.toVersion);

  let assessmentLabel = "Waiting";
  let assessmentIcon: StatusIconKind = "info";
  let assessmentColor: string = STATUS_COLORS.oldVersion;

  if (degradedCount > 0 || cpNodeFault) {
    assessmentLabel = "Degraded";
    assessmentIcon = "error";
    assessmentColor = STATUS_COLORS.failed;
  } else if (reportedComplete && (total === 0 || updatedCount === total) && !cpNodeProgressing) {
    assessmentLabel = "Completed";
    assessmentIcon = "check";
    assessmentColor = STATUS_COLORS.newVersion;
  } else if (updatingCount > 0 || cpNodeProgressing || (updatedCount > 0 && updatedCount < total)) {
    assessmentLabel = "Progressing";
    assessmentIcon = "working";
    assessmentColor = STATUS_COLORS.working;
  }

  const completionPct =
    total > 0 ? Math.round((updatedCount / total) * 100) : reportedComplete ? 100 : 0;

  return {
    assessmentLabel,
    assessmentIcon,
    assessmentColor,
    targetVersion: snapshot.toVersion,
    reportedVersion: snapshot.clusterVersion,
    reportedComplete,
    updatingNames,
    total,
    updatedCount,
    updatingCount,
    waitingCount,
    degradedCount,
    completionPct,
    durationText: formatClock(snapshot.simSeconds),
  };
}

function describeNodeLifecycle(
  lifecycle: NodeLifecycle,
  isTargetVersion: boolean,
  vocab: PlatformVocabulary,
  hasActivity: boolean,
): string {
  switch (lifecycle) {
    case "ready":
      return isTargetVersion ? "Updated" : "Ready";
    case "cordoned":
      return "Cordoned";
    case "draining":
      return formatDrainLabel(vocab.drain);
    case "updating":
      return hasActivity ? "Updating" : "Writing OS";
    case "rebooting":
      return "Rebooting";
    case "post":
      return "Firmware POST";
    case "not-ready":
      return "Not Ready";
    case "failed":
      return "Failed";
    case "stopping":
      return "Stopping jobs";
    case "recreating":
      return "Recreating VM";
    case "starting":
      return "Starting jobs";
  }
}

function getNodeLifecycleIcon(lifecycle: NodeLifecycle, isTargetVersion: boolean): StatusIconKind {
  switch (lifecycle) {
    case "ready":
      return isTargetVersion ? "check" : "info";
    case "cordoned":
      return "cordon";
    case "draining":
      return "evacuate";
    case "stopping":
      return "pause";
    case "rebooting":
      return "power";
    case "failed":
      return "error";
    case "updating":
    case "post":
    case "not-ready":
    case "recreating":
    case "starting":
      return "working";
  }
}

function summarizeNodeComponent(
  comp: ComponentState,
  toVersion: string,
): NodeComponentViewModel {
  const isTargetVersion = isComponentAtTargetVersion(comp, toVersion);
  const isFaulted = comp.degraded || !comp.available;

  let statusIcon: StatusIconKind = "info";
  let statusColor: string = STATUS_COLORS.oldVersion;
  if (isFaulted) {
    statusIcon = "error";
    statusColor = STATUS_COLORS.failed;
  } else if (comp.progressing) {
    statusIcon = "working";
    statusColor = STATUS_COLORS.working;
  } else if (isTargetVersion) {
    statusIcon = "check";
    statusColor = STATUS_COLORS.newVersion;
  }

  return {
    id: comp.id,
    name: comp.name,
    version: comp.version,
    isTargetVersion,
    available: comp.available,
    progressing: comp.progressing,
    degraded: comp.degraded,
    statusIcon,
    statusColor,
    message: comp.message,
  };
}

function summarizeNodeRow(
  node: NodeState,
  snapshot: ClusterSnapshot,
  podCount: number,
  hostNameById: ReadonlyMap<Id, string>,
  nodeComponents: readonly ComponentState[],
  caBadgeById: ReadonlyMap<Id, CaBadgeViewModel>,
): NodeRowViewModel {
  const hasNetworkNodeFields =
    snapshot.network !== undefined ||
    node.readyCondition !== undefined ||
    (node.taints !== undefined && node.taints.length > 0) ||
    node.unreachable !== undefined;

  const isTargetVersion = node.targetVersion
    ? normalizeVersion(node.version) === normalizeVersion(node.targetVersion)
    : snapshot.network !== undefined
      ? normalizeVersion(node.version) === normalizeVersion(snapshot.clusterVersion) ||
        normalizeVersion(node.version) === normalizeVersion(snapshot.toVersion)
      : normalizeVersion(node.version) === normalizeVersion(snapshot.toVersion);

  const isFailed =
    node.lifecycle === "failed" ||
    node.power === "faulted" ||
    Boolean(node.activity && /\bfail/i.test(node.activity));

  const isNotReadyCondition =
    node.readyCondition === "Unknown" ||
    node.readyCondition === "False" ||
    node.lifecycle === "not-ready";

  const isCordoned = hasNetworkNodeFields
    ? node.role === "worker"
      ? !node.schedulable || node.lifecycle === "cordoned" || node.lifecycle === "draining"
      : node.lifecycle === "cordoned" || node.lifecycle === "draining"
    : node.role === "worker"
      ? !node.schedulable
      : node.lifecycle !== "ready";

  const isCompleted =
    isTargetVersion &&
    node.lifecycle === "ready" &&
    !isCordoned &&
    !isFailed &&
    !isNotReadyCondition &&
    !node.unreachable;
  const isProgressing =
    !isFailed &&
    !isCompleted &&
    (node.lifecycle !== "ready" || isCordoned || Boolean(node.unreachable));

  let assessmentKey: NodeRowViewModel["assessmentKey"] = "outdated";
  let assessmentLabel = "Outdated";
  let assessmentIcon: StatusIconKind = "info";
  let assessmentColor: string = STATUS_COLORS.oldVersion;

  if (isFailed || (hasNetworkNodeFields && isNotReadyCondition)) {
    assessmentKey = "degraded";
    assessmentLabel = isFailed ? "Degraded" : "NotReady";
    assessmentIcon = "error";
    assessmentColor = STATUS_COLORS.failed;
  } else if (hasNetworkNodeFields && node.unreachable) {
    assessmentKey = "progressing";
    assessmentLabel = "Unreachable";
    assessmentIcon = "warning";
    assessmentColor = STATUS_COLORS.cordoned;
  } else if (isCompleted) {
    assessmentKey = "completed";
    assessmentLabel = "Completed";
    assessmentIcon = "check";
    assessmentColor = STATUS_COLORS.newVersion;
  } else if (isProgressing) {
    assessmentKey = "progressing";
    assessmentLabel = "Progressing";
    assessmentIcon = "working";
    assessmentColor = STATUS_COLORS.working;
  }

  let phaseColor: string = isTargetVersion ? STATUS_COLORS.newVersion : STATUS_COLORS.oldVersion;
  if (isFailed || (hasNetworkNodeFields && isNotReadyCondition)) {
    phaseColor = STATUS_COLORS.failed;
  } else if (hasNetworkNodeFields && node.unreachable) {
    phaseColor = STATUS_COLORS.cordoned;
  } else if (node.lifecycle === "cordoned") {
    phaseColor = STATUS_COLORS.cordoned;
  } else if (node.lifecycle === "rebooting") {
    phaseColor = STATUS_COLORS.off;
  } else if (node.lifecycle !== "ready" || (node.role === "worker" && !node.schedulable)) {
    phaseColor = STATUS_COLORS.working;
  }

  let nodeStatusText: string | undefined;
  let nodeStatusIcon: StatusIconKind | undefined;
  let nodeStatusColor: string | undefined;
  let readyCondition: NodeState["readyCondition"];
  let readyConditionColor: string | undefined;
  let taints: string[] | undefined;
  let unreachable: boolean | undefined;

  if (hasNetworkNodeFields) {
    const isReadyForStatus = !isNotReadyCondition && !isFailed;
    const baseStatus = isReadyForStatus ? "Ready" : "NotReady";
    nodeStatusText = isCordoned ? `${baseStatus},SchedulingDisabled` : baseStatus;
    if (!isReadyForStatus) {
      nodeStatusIcon = "error";
      nodeStatusColor = STATUS_COLORS.failed;
    } else if (isCordoned) {
      nodeStatusIcon = "cordon";
      nodeStatusColor = STATUS_COLORS.cordoned;
    } else if (node.unreachable) {
      nodeStatusIcon = "warning";
      nodeStatusColor = STATUS_COLORS.cordoned;
    } else {
      nodeStatusIcon = "check";
      nodeStatusColor = STATUS_COLORS.newVersion;
    }

    readyCondition = node.readyCondition;
    if (readyCondition === "True") {
      readyConditionColor = STATUS_COLORS.newVersion;
    } else if (readyCondition === "Unknown") {
      readyConditionColor = STATUS_COLORS.failed;
    } else if (readyCondition === "False") {
      readyConditionColor = STATUS_COLORS.failed;
    }

    if (node.taints && node.taints.length > 0) {
      taints = [...node.taints];
    }
    unreachable = Boolean(node.unreachable);
  }

  const progressPct =
    node.progress !== undefined &&
    (node.lifecycle === "updating" ||
      node.lifecycle === "post" ||
      node.lifecycle === "draining" ||
      node.lifecycle === "stopping" ||
      node.lifecycle === "recreating" ||
      node.lifecycle === "starting")
      ? Math.round(clamp01(node.progress) * 100)
      : undefined;

  const versionText =
    node.targetVersion && normalizeVersion(node.targetVersion) !== normalizeVersion(node.version)
      ? `${node.version} → ${node.targetVersion}`
      : node.version;

  const hostName = node.hostServerId
    ? hostNameById.get(node.hostServerId) ?? node.hostServerId
    : undefined;

  const components = nodeComponents.map((comp) =>
    summarizeNodeComponent(comp, node.targetVersion ?? snapshot.toVersion),
  );

  const trust = node.trust ? summarizeNodeTrust(node.trust, caBadgeById) : undefined;

  const cpuPct =
    node.capacityCpu > 0 ? Math.round(clamp01(node.allocatedCpu / node.capacityCpu) * 100) : 0;

  let memory: NodeMemoryViewModel | undefined;
  if (node.capacityMemoryGiB !== undefined && node.capacityMemoryGiB > 0) {
    const cap = Math.round(node.capacityMemoryGiB);
    const alloc = Math.max(0, Math.round(node.allocatedMemoryGiB ?? 0));
    const free = Math.max(0, cap - alloc);
    const pct = Math.round(clamp01(alloc / cap) * 100);
    const barColor =
      pct >= 90
        ? STATUS_COLORS.failed
        : pct >= 75
          ? STATUS_COLORS.working
          : "#38bdf8";
    memory = {
      allocatedGiB: alloc,
      capacityGiB: cap,
      freeGiB: free,
      pct,
      text: `${alloc}/${cap} GiB`,
      freeText: `${free} GiB free`,
      barColor,
    };
  }

  return {
    node,
    assessmentKey,
    assessmentLabel,
    assessmentIcon,
    assessmentColor,
    phaseLabel: describeNodeLifecycle(
      node.lifecycle,
      isTargetVersion,
      snapshot.vocabulary,
      Boolean(node.activity?.trim()),
    ),
    phaseIcon: isFailed ? "error" : getNodeLifecycleIcon(node.lifecycle, isTargetVersion),
    phaseColor,
    activity: node.activity,
    hostName,
    zone: node.zone,
    cordoned: isCordoned,
    progressPct,
    versionText,
    isTargetVersion,
    ledColor: getHealthLedColor(node.healthLed),
    podCount,
    cpuText: `${node.allocatedCpu}/${node.capacityCpu}`,
    cpuPct,
    memory,
    components,
    trust,
    nodeStatusText,
    nodeStatusIcon,
    nodeStatusColor,
    readyCondition,
    readyConditionColor,
    taints,
    unreachable,
    pressure: node.pressure && node.pressure.length > 0 ? [...node.pressure] : undefined,
    usedCpu: node.usedCpu,
    usedMemoryGiB: node.usedMemoryGiB,
  };
}

function summarizeGroupMemoryHeadroom(
  group: UpdateGroupState,
  nodeRows: readonly NodeRowViewModel[],
  vmMemoryByNode?: ReadonlyMap<Id, number>,
): GroupMemoryHeadroomViewModel | undefined {
  const withMem = nodeRows.filter((r) => r.memory !== undefined);
  if (withMem.length === 0) return undefined;
  if (withMem.every((r) => r.node.role === "control-plane")) return undefined;

  let totalCapacityGiB = 0;
  let totalAllocatedGiB = 0;
  let totalFreeGiB = 0;
  let schedulableFreeGiB = 0;
  let schedulableNodeCount = 0;
  let highestNodeAllocatedGiB = 0;
  let unavailableCount = 0;
  const schedulableFreeList: number[] = [];

  for (const row of withMem) {
    const mem = row.memory!;
    totalCapacityGiB += mem.capacityGiB;
    totalAllocatedGiB += mem.allocatedGiB;
    totalFreeGiB += mem.freeGiB;
    const nodePeakCandidate = vmMemoryByNode
      ? Math.round(vmMemoryByNode.get(row.node.id) ?? 0)
      : mem.allocatedGiB;
    if (nodePeakCandidate > highestNodeAllocatedGiB) {
      highestNodeAllocatedGiB = nodePeakCandidate;
    }
    const isLandingTarget = row.node.schedulable && row.node.lifecycle === "ready";
    if (isLandingTarget) {
      schedulableNodeCount++;
      schedulableFreeGiB += mem.freeGiB;
      schedulableFreeList.push(mem.freeGiB);
    } else {
      unavailableCount++;
    }
  }

  const maxParallelDrains = Math.max(1, group.maxUnavailable);
  const requiredSpareGiB = maxParallelDrains * highestNodeAllocatedGiB;

  // Conservative landing room when maxParallelDrains nodes drain at once:
  // drop the largest remaining schedulable nodes for any not-yet-draining drain slots.
  const additionalDrainSlots = Math.max(0, maxParallelDrains - unavailableCount);
  const sortedAsc = [...schedulableFreeList].sort((a, b) => a - b);
  const keptCount = Math.max(0, sortedAsc.length - additionalDrainSlots);
  let landingFreeGiB = 0;
  for (let i = 0; i < keptCount; i++) {
    landingFreeGiB += sortedAsc[i] ?? 0;
  }

  const hasEnoughSpare = requiredSpareGiB === 0 || landingFreeGiB >= requiredSpareGiB;
  const tightHeadroom =
    hasEnoughSpare && requiredSpareGiB > 0 && landingFreeGiB < requiredSpareGiB * 1.25;

  let statusIcon: StatusIconKind = "check";
  let statusColor: string = STATUS_COLORS.newVersion;
  if (!hasEnoughSpare) {
    statusIcon = "warning";
    statusColor = STATUS_COLORS.failed;
  } else if (tightHeadroom) {
    statusIcon = "warning";
    statusColor = STATUS_COLORS.working;
  }

  const summaryText = `RAM: ${schedulableFreeGiB} GiB free (${schedulableNodeCount}/${withMem.length} schedulable)`;
  const peakKind = vmMemoryByNode ? "VM peak" : "peak";
  const formulaText = `Drain headroom: ${landingFreeGiB} GiB vs ${requiredSpareGiB} GiB needed (${maxParallelDrains} × ${highestNodeAllocatedGiB} GiB ${peakKind})`;

  return {
    totalCapacityGiB,
    totalAllocatedGiB,
    totalFreeGiB,
    schedulableFreeGiB,
    schedulableNodeCount,
    highestNodeAllocatedGiB,
    requiredSpareGiB,
    landingFreeGiB,
    hasEnoughSpare,
    summaryText,
    formulaText,
    statusIcon,
    statusColor,
  };
}

export function summarizeGroups(snapshot: ClusterSnapshot): GroupViewModel[] {
  const joinedNodes = snapshot.nodes.filter(isJoinedNode);
  const unjoinedNodeIds = new Set<Id>(
    snapshot.nodes.filter((n) => !isJoinedNode(n)).map((n) => n.id),
  );
  const { componentsByNodeId } = partitionComponents(snapshot.components, joinedNodes);
  const caBadgeById = buildCaBadgeMap(snapshot.certificates, snapshot.simSeconds);
  const nodeById = new Map<Id, NodeState>();
  for (const node of joinedNodes) {
    nodeById.set(node.id, node);
  }

  const hostNameById = new Map<Id, string>();
  for (const srv of snapshot.datacenter.servers) {
    hostNameById.set(srv.id, srv.name ?? srv.id);
  }

  const podCountByNode = new Map<Id, number>();
  const workloadById = new Map<Id, WorkloadState>();
  let hasGuestVms = false;
  for (const w of snapshot.workloads) {
    workloadById.set(w.id, w);
    if (w.vm !== undefined) {
      hasGuestVms = true;
    }
  }
  const vmMemoryByNode = hasGuestVms ? new Map<Id, number>() : undefined;
  for (const pod of snapshot.pods) {
    if (pod.nodeId && pod.phase !== "pending") {
      podCountByNode.set(pod.nodeId, (podCountByNode.get(pod.nodeId) ?? 0) + 1);
      if (vmMemoryByNode) {
        const w = workloadById.get(pod.workloadId);
        if (w?.vm !== undefined && w.memoryPerReplicaGiB !== undefined) {
          vmMemoryByNode.set(
            pod.nodeId,
            (vmMemoryByNode.get(pod.nodeId) ?? 0) + w.memoryPerReplicaGiB,
          );
        }
      }
    }
  }

  return snapshot.groups.map((group) => {
    const seenIds = new Set<Id>();
    const groupNodes: NodeState[] = [];

    for (const id of group.nodeIds) {
      if (unjoinedNodeIds.has(id)) continue;
      const node = nodeById.get(id);
      if (node && !seenIds.has(id)) {
        seenIds.add(id);
        groupNodes.push(node);
      }
    }
    for (const node of joinedNodes) {
      if (node.groupId === group.id && !seenIds.has(node.id)) {
        seenIds.add(node.id);
        groupNodes.push(node);
      }
    }

    const joinedGroupNodeIdsCount = group.nodeIds.filter((id) => !unjoinedNodeIds.has(id)).length;
    const totalNodes = Math.max(joinedGroupNodeIdsCount, groupNodes.length);
    const completionPct = totalNodes > 0 ? Math.round((group.updatedCount / totalNodes) * 100) : 0;
    const completionText = `${completionPct}% (${group.updatedCount}/${totalNodes})`;
    const nodeRows = groupNodes.map((n) =>
      summarizeNodeRow(
        n,
        snapshot,
        podCountByNode.get(n.id) ?? 0,
        hostNameById,
        componentsByNodeId.get(n.id) ?? [],
        caBadgeById,
      ),
    );

    const hasFault = group.degradedCount > 0 || nodeRows.some((r) => r.assessmentKey === "degraded");
    const hasProgress = group.updatingCount > 0 || nodeRows.some((r) => r.assessmentKey === "progressing");

    let assessmentLabel = "Outdated";
    let assessmentIcon: StatusIconKind = "info";
    let assessmentColor: string = STATUS_COLORS.oldVersion;

    if (hasFault || group.phase === "failed") {
      assessmentLabel = "Degraded";
      assessmentIcon = "error";
      assessmentColor = STATUS_COLORS.failed;
    } else if (group.paused) {
      assessmentLabel = "Paused";
      assessmentIcon = "pause";
      assessmentColor = STATUS_COLORS.cordoned;
    } else if (
      group.phase === "done" ||
      (totalNodes > 0 && group.updatedCount === totalNodes && group.updatingCount === 0)
    ) {
      assessmentLabel = "Completed";
      assessmentIcon = "check";
      assessmentColor = STATUS_COLORS.newVersion;
    } else if (group.phase === "canaries") {
      assessmentLabel = "Canaries";
      assessmentIcon = "working";
      assessmentColor = STATUS_COLORS.working;
    } else if (group.phase === "rolling" || hasProgress) {
      assessmentLabel = group.phase === "rolling" ? "Rolling" : "Progressing";
      assessmentIcon = "working";
      assessmentColor = STATUS_COLORS.working;
    } else if (group.phase === "waiting") {
      assessmentLabel = "Waiting";
      assessmentIcon = "pause";
      assessmentColor = "#94a3b8";
    }

    let rolloutDetailText: string | undefined;
    let rolloutDetailIcon: StatusIconKind | undefined;
    let rolloutDetailColor: string | undefined;

    if (group.phase !== undefined || group.currentZone !== undefined) {
      if (group.phase === "canaries") {
        rolloutDetailText = group.currentZone ? `canary in ${group.currentZone}` : "canary";
        rolloutDetailIcon = "working";
        rolloutDetailColor = STATUS_COLORS.working;
      } else if (group.phase === "rolling") {
        if (group.currentZone) {
          const zoneNodes = groupNodes.filter((n) => n.zone === group.currentZone);
          const totalInZone = zoneNodes.length > 0 ? zoneNodes.length : totalNodes;
          const inFlightInZone =
            zoneNodes.length > 0
              ? zoneNodes.filter((n) => n.lifecycle !== "ready" && n.lifecycle !== "failed").length
              : group.updatingCount;
          if (inFlightInZone > 0) {
            rolloutDetailText = `${group.currentZone}: ${inFlightInZone} of ${totalInZone} in flight`;
          } else {
            const doneInZone = zoneNodes.filter(
              (n) =>
                n.lifecycle === "ready" &&
                (n.targetVersion ? n.version === n.targetVersion : n.version === snapshot.toVersion),
            ).length;
            rolloutDetailText = `${group.currentZone}: ${doneInZone}/${totalInZone} updated`;
          }
        } else {
          rolloutDetailText = `${group.updatingCount} of ${totalNodes} in flight`;
        }
        rolloutDetailIcon = "working";
        rolloutDetailColor = STATUS_COLORS.working;
      } else if (group.phase === "waiting") {
        rolloutDetailText = "waiting";
        rolloutDetailIcon = "pause";
        rolloutDetailColor = "#94a3b8";
      } else if (group.phase === "done") {
        rolloutDetailText = "done";
        rolloutDetailIcon = "check";
        rolloutDetailColor = STATUS_COLORS.newVersion;
      } else if (group.phase === "failed") {
        rolloutDetailText = group.currentZone ? `failed in ${group.currentZone}` : "failed";
        rolloutDetailIcon = "error";
        rolloutDetailColor = STATUS_COLORS.failed;
      } else if (group.currentZone) {
        rolloutDetailText = `zone ${group.currentZone}`;
        rolloutDetailIcon = "info";
        rolloutDetailColor = STATUS_COLORS.oldVersion;
      }
    }

    const trustSummary = summarizeGroupTrust(nodeRows);
    const memoryHeadroom = summarizeGroupMemoryHeadroom(group, nodeRows, vmMemoryByNode);

    return {
      id: group.id,
      name: group.name,
      paused: group.paused,
      maxUnavailable: group.maxUnavailable,
      totalNodes,
      updatedCount: group.updatedCount,
      updatingCount: group.updatingCount,
      degradedCount: group.degradedCount,
      completionPct,
      completionText,
      assessmentLabel,
      assessmentIcon,
      assessmentColor,
      order: group.order,
      canaries: group.canaries,
      serial: group.serial,
      phase: group.phase,
      currentZone: group.currentZone,
      rolloutDetailText,
      rolloutDetailIcon,
      rolloutDetailColor,
      hasVms: groupNodes.some((n) => Boolean(n.hostServerId)),
      memoryHeadroom,
      trustSummary,
      nodes: nodeRows,
    };
  });
}

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

export function summarizeAlerts(snapshot: ClusterSnapshot): AlertViewModel[] {
  const nodeById = new Map<Id, NodeState>();
  for (const node of snapshot.nodes) {
    nodeById.set(node.id, node);
  }

  return [...snapshot.alerts]
    .sort((a, b) => {
      const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
      if (sevDiff !== 0) return sevDiff;
      return b.firedAtSimSeconds - a.firedAtSimSeconds;
    })
    .map((alert: AlertState) => {
      const nodeName = alert.nodeId ? nodeById.get(alert.nodeId)?.name ?? alert.nodeId : undefined;
      const impact = nodeName ? `${alert.name} · ${nodeName}` : alert.name;
      const elapsed = Math.max(0, snapshot.simSeconds - alert.firedAtSimSeconds);

      let severityLabel = "Info";
      let severityIcon: StatusIconKind = "info";
      let severityColor: string = STATUS_COLORS.oldVersion;
      if (alert.severity === "critical") {
        severityLabel = "Critical";
        severityIcon = "error";
        severityColor = STATUS_COLORS.failed;
      } else if (alert.severity === "warning") {
        severityLabel = "Warning";
        severityIcon = "warning";
        severityColor = STATUS_COLORS.cordoned;
      }

      return {
        id: alert.id,
        name: alert.name,
        severity: alert.severity,
        severityLabel,
        severityIcon,
        severityColor,
        sinceText: formatDurationSince(elapsed),
        firedAtText: formatClock(alert.firedAtSimSeconds),
        impact,
        message: alert.message,
        nodeId: alert.nodeId,
      };
    });
}

function formatPodPhaseLabel(phase: PodPhase): string {
  switch (phase) {
    case "running":
      return "Running";
    case "terminating":
      return "Terminating";
    case "pending":
      return "Pending";
    case "starting":
      return "Starting";
    case "evacuating":
      return "Evacuating";
    case "crashed":
      return "Crashed";
  }
}

function extractInstanceIndexLabel(podId: Id, fallbackIndex: number): string {
  const match = /(?:[-/#]|_)(\d+)$/.exec(podId);
  if (match?.[1] !== undefined) {
    return `#${match[1]}`;
  }
  return `#${fallbackIndex}`;
}

function classifyWorkloadInstanceState(
  phase: PodPhase,
  suspect: boolean,
  unreachable: boolean,
  statusText?: string,
): {
  stateKey: WorkloadInstanceStateKey;
  stateLabel: string;
  stateIcon: StatusIconKind;
  stateColor: string;
} {
  const cleanStatusText = statusText?.trim() || undefined;
  if (suspect) {
    return {
      stateKey: "suspect",
      stateLabel: cleanStatusText ?? "Suspect",
      stateIcon: "warning",
      stateColor: STATUS_COLORS.cordoned,
    };
  }
  if (phase === "crashed") {
    return {
      stateKey: "crashed",
      stateLabel: cleanStatusText ?? "Crashed",
      stateIcon: "error",
      stateColor: STATUS_COLORS.failed,
    };
  }
  if (phase === "pending") {
    return {
      stateKey: "pending",
      stateLabel: cleanStatusText ?? "Pending",
      stateIcon: "warning",
      stateColor: STATUS_COLORS.failed,
    };
  }
  if (phase === "starting") {
    return {
      stateKey: "starting",
      stateLabel: cleanStatusText ?? "Starting",
      stateIcon: "working",
      stateColor: STATUS_COLORS.working,
    };
  }
  if (phase === "evacuating") {
    return {
      stateKey: "evacuating",
      stateLabel: cleanStatusText ?? "Evacuating",
      stateIcon: "evacuate",
      stateColor: "#38bdf8",
    };
  }
  if (phase === "terminating") {
    return {
      stateKey: "terminating",
      stateLabel: cleanStatusText ?? "Terminating",
      stateIcon: "power",
      stateColor: STATUS_COLORS.cordoned,
    };
  }
  if (unreachable) {
    return {
      stateKey: "running",
      stateLabel: cleanStatusText ?? "Unreachable",
      stateIcon: "warning",
      stateColor: STATUS_COLORS.failed,
    };
  }
  return {
    stateKey: "running",
    stateLabel: cleanStatusText ?? "Running",
    stateIcon: "check",
    stateColor: STATUS_COLORS.newVersion,
  };
}

export function summarizeWorkloads(snapshot: ClusterSnapshot): WorkloadViewModel[] {
  const nodeNameById = new Map<Id, string>();
  const nodeZoneById = new Map<Id, string | undefined>();
  for (const node of snapshot.nodes) {
    nodeNameById.set(node.id, node.name);
    nodeZoneById.set(node.id, node.zone);
  }

  const countsByWorkload = new Map<
    Id,
    {
      running: number;
      starting: number;
      evacuating: number;
      terminating: number;
      unreachable: number;
      pending: number;
      crashed: number;
      suspect: number;
      reasons: Set<string>;
      affectedPods: WorkloadAffectedPodViewModel[];
      instances: WorkloadInstanceViewModel[];
    }
  >();
  for (const pod of snapshot.pods) {
    let entry = countsByWorkload.get(pod.workloadId);
    if (!entry) {
      entry = {
        running: 0,
        starting: 0,
        evacuating: 0,
        terminating: 0,
        unreachable: 0,
        pending: 0,
        crashed: 0,
        suspect: 0,
        reasons: new Set(),
        affectedPods: [],
        instances: [],
      };
      countsByWorkload.set(pod.workloadId, entry);
    }
    const isUnreachable = Boolean(pod.unreachable);
    const isSuspect = Boolean(pod.suspect);
    const reason = pod.reason?.trim() || undefined;
    const nodeName = pod.nodeId ? nodeNameById.get(pod.nodeId) ?? pod.nodeId : undefined;
    const zone = pod.nodeId ? nodeZoneById.get(pod.nodeId) : undefined;

    if (isUnreachable) {
      entry.unreachable++;
    }
    if (isSuspect) {
      entry.suspect++;
    } else {
      switch (pod.phase) {
        case "running":
          entry.running++;
          break;
        case "starting":
          entry.starting++;
          break;
        case "evacuating":
          entry.evacuating++;
          break;
        case "terminating":
          entry.terminating++;
          break;
        case "pending":
          entry.pending++;
          if (reason) {
            entry.reasons.add(reason);
          }
          break;
        case "crashed":
          entry.crashed++;
          break;
      }
    }

    let restartInSeconds: number | undefined;
    let restartInText: string | undefined;
    if (pod.phase === "crashed" && pod.restartAtSimSeconds !== undefined) {
      const remaining = Math.max(0, Math.ceil(pod.restartAtSimSeconds - snapshot.simSeconds));
      restartInSeconds = remaining;
      restartInText = remaining > 0 ? formatDurationSince(remaining) : "restarting…";
    }

    const statusText = pod.statusText?.trim() || undefined;
    const lastTerminationReason = pod.lastTerminationReason?.trim() || undefined;
    const nominatedNodeId = pod.nominatedNodeId || undefined;
    const nominatedNodeName = nominatedNodeId
      ? nodeNameById.get(nominatedNodeId) ?? nominatedNodeId
      : undefined;

    const instState = classifyWorkloadInstanceState(pod.phase, isSuspect, isUnreachable, statusText);
    const instanceVm: WorkloadInstanceViewModel = {
      id: pod.id,
      indexLabel: extractInstanceIndexLabel(pod.id, entry.instances.length),
      nodeId: pod.nodeId,
      nodeName,
      zone,
      phase: pod.phase,
      stateKey: instState.stateKey,
      stateLabel: instState.stateLabel,
      stateIcon: instState.stateIcon,
      stateColor: instState.stateColor,
      unreachable: isUnreachable,
      suspect: isSuspect,
      reason,
      crashCount: pod.crashCount,
      restartInSeconds,
      restartInText,
      statusText,
      lastTerminationReason,
      nominatedNodeId,
      nominatedNodeName,
    };
    entry.instances.push(instanceVm);

    if (
      pod.phase === "terminating" ||
      isUnreachable ||
      pod.phase === "pending" ||
      pod.phase === "crashed" ||
      isSuspect
    ) {
      const affected: WorkloadAffectedPodViewModel = {
        id: pod.id,
        nodeName,
        phase: pod.phase,
        phaseLabel: isSuspect ? "Suspect" : statusText ?? formatPodPhaseLabel(pod.phase),
        unreachable: isUnreachable,
        reason,
      };
      if (isSuspect) affected.suspect = true;
      if (pod.crashCount !== undefined) affected.crashCount = pod.crashCount;
      if (restartInSeconds !== undefined) affected.restartInSeconds = restartInSeconds;
      if (restartInText !== undefined) affected.restartInText = restartInText;
      if (statusText !== undefined) affected.statusText = statusText;
      if (lastTerminationReason !== undefined) affected.lastTerminationReason = lastTerminationReason;
      if (nominatedNodeId !== undefined) affected.nominatedNodeId = nominatedNodeId;
      if (nominatedNodeName !== undefined) affected.nominatedNodeName = nominatedNodeName;
      entry.affectedPods.push(affected);
    }
  }

  return snapshot.workloads.map((w: WorkloadState) => {
    const counts = countsByWorkload.get(w.id) ?? {
      running: 0,
      starting: 0,
      evacuating: 0,
      terminating: 0,
      unreachable: 0,
      pending: 0,
      crashed: 0,
      suspect: 0,
      reasons: new Set<string>(),
      affectedPods: [],
      instances: [],
    };

    let disruptionText: string | undefined;
    if (w.disruption) {
      disruptionText =
        w.disruption.kind === "minAvailable"
          ? `${snapshot.vocabulary.disruptionRule}: min ${w.disruption.value}`
          : `${snapshot.vocabulary.disruptionRule}: maxUnavail ${w.disruption.value}`;
    }

    const storageBlocked = Boolean(w.storageBlocked);

    let readyIcon: StatusIconKind = "check";
    let readyColor: string = STATUS_COLORS.newVersion;
    if (storageBlocked || (w.availableReplicas === 0 && w.replicas > 0)) {
      readyIcon = storageBlocked ? "lock" : "error";
      readyColor = STATUS_COLORS.failed;
    } else if (
      w.availableReplicas < w.replicas ||
      counts.pending > 0 ||
      counts.unreachable > 0 ||
      counts.crashed > 0
    ) {
      readyIcon = "warning";
      readyColor = STATUS_COLORS.cordoned;
    } else if (
      counts.evacuating > 0 ||
      counts.starting > 0 ||
      counts.terminating > 0 ||
      counts.suspect > 0
    ) {
      readyIcon = "working";
      readyColor = STATUS_COLORS.newVersion;
    }

    return {
      id: w.id,
      name: w.name,
      kind: w.kind,
      controller: w.controller,
      color: getWorkloadColor(w.colorIndex),
      availableReplicas: w.availableReplicas,
      replicas: w.replicas,
      runningCount: counts.running,
      startingCount: counts.starting,
      evacuatingCount: counts.evacuating,
      terminatingCount: counts.terminating,
      unreachableCount: counts.unreachable,
      pendingCount: counts.pending,
      crashedCount: counts.crashed,
      suspectCount: counts.suspect,
      pendingReasons: [...counts.reasons],
      affectedPods: counts.affectedPods,
      instances: counts.instances,
      readyIcon,
      readyColor,
      disruptionText,
      sloTargetText: w.sloTarget !== undefined ? `${(w.sloTarget * 100).toFixed(1)}%` : undefined,
      isVm: Boolean(w.vm),
      memoryPerReplicaGiB: w.memoryPerReplicaGiB,
      storageBlocked,
      resources: w.resources,
      hpa: w.hpa,
    };
  });
}

// ---------------------------------------------------------------------------
// Virtual Machines & Live Migrations (snapshot workloads with .vm / .migrations)
// ---------------------------------------------------------------------------

function isTerminalMigrationPhase(phase: string): boolean {
  return phase === "Succeeded" || phase === "Failed";
}

function migrationPhaseRank(phase: string): number {
  switch (phase) {
    case "Running":
      return 0;
    case "TargetReady":
      return 1;
    case "PreparingTarget":
      return 2;
    case "Scheduled":
      return 3;
    case "Scheduling":
      return 4;
    case "Pending":
      return 5;
    case "Failed":
      return 6;
    case "Succeeded":
      return 7;
    default:
      return 5;
  }
}

function classifyVmStatus(status: string): {
  tone: VirtualMachineRowViewModel["statusTone"];
  icon: StatusIconKind;
  color: string;
} {
  const s = status.trim().toLowerCase();
  if (s === "migrating") {
    return { tone: "migrating", icon: "migrate", color: "#38bdf8" };
  }
  if (s === "running") {
    return { tone: "running", icon: "check", color: STATUS_COLORS.newVersion };
  }
  if (s === "starting" || s === "provisioning" || s === "waitingforvolumebinding") {
    return { tone: "starting", icon: "working", color: STATUS_COLORS.working };
  }
  if (s === "stopped" || s === "stopping" || s === "terminating" || s === "paused") {
    return { tone: "stopped", icon: "power", color: "#94a3b8" };
  }
  if (s.includes("error") || s.includes("fail") || s.includes("crash") || s.includes("unschedulable")) {
    return { tone: "error", icon: "error", color: STATUS_COLORS.failed };
  }
  return { tone: "running", icon: "info", color: STATUS_COLORS.oldVersion };
}

export function summarizeVirtualMachines(
  snapshot: ClusterSnapshot,
): VirtualMachinesSummaryViewModel | null {
  const vmWorkloads = snapshot.workloads.filter((w) => w.vm !== undefined);
  if (vmWorkloads.length === 0) return null;

  const nodeById = new Map<Id, NodeState>();
  for (const node of snapshot.nodes) {
    nodeById.set(node.id, node);
  }

  const podByWorkloadId = new Map<Id, ClusterSnapshot["pods"][number]>();
  for (const pod of snapshot.pods) {
    const existing = podByWorkloadId.get(pod.workloadId);
    if (!existing || (existing.phase === "terminating" && pod.phase !== "terminating")) {
      podByWorkloadId.set(pod.workloadId, pod);
    }
  }

  const migrationById = new Map<Id, MigrationState>();
  const activeMigrationByWorkload = new Map<Id, MigrationState>();
  for (const m of snapshot.migrations ?? []) {
    migrationById.set(m.id, m);
    if (!isTerminalMigrationPhase(m.phase)) {
      activeMigrationByWorkload.set(m.workloadId, m);
    }
  }

  let runningCount = 0;
  let migratingCount = 0;
  let stoppedCount = 0;
  let startingCount = 0;
  let notMigratableCount = 0;
  let blockingCount = 0;
  let outdatedCount = 0;
  let totalMemoryGiB = 0;

  const rows: VirtualMachineRowViewModel[] = vmWorkloads.map((w) => {
    const vm = w.vm!;
    const pod = podByWorkloadId.get(w.id);
    const nodeId = pod?.nodeId ?? null;
    const node = nodeId ? nodeById.get(nodeId) : undefined;
    const nodeName = node?.name ?? nodeId ?? "—";

    const activeMigration =
      (pod?.migrationId ? migrationById.get(pod.migrationId) : undefined) ??
      activeMigrationByWorkload.get(w.id);
    const activeNonTerminal =
      activeMigration && !isTerminalMigrationPhase(activeMigration.phase)
        ? activeMigration
        : undefined;
    const targetNodeName = activeNonTerminal?.targetNodeId
      ? nodeById.get(activeNonTerminal.targetNodeId)?.name ?? activeNonTerminal.targetNodeId
      : undefined;

    const statusInfo = classifyVmStatus(vm.status);
    if (statusInfo.tone === "running") runningCount++;
    else if (statusInfo.tone === "migrating") migratingCount++;
    else if (statusInfo.tone === "stopped") stoppedCount++;
    else if (statusInfo.tone === "starting") startingCount++;

    const liveMigratable = vm.liveMigratable;
    if (!liveMigratable) notMigratableCount++;

    const notMigratableReason = vm.notMigratableReason?.trim() || undefined;
    const notMigratableMessage = vm.notMigratableMessage?.trim() || undefined;
    const tooltipParts: string[] = [];
    if (notMigratableReason) tooltipParts.push(notMigratableReason);
    if (notMigratableMessage) tooltipParts.push(notMigratableMessage);
    const notMigratableTooltip = tooltipParts.length > 0 ? tooltipParts.join(": ") : undefined;

    const evictionBlocksDrain =
      !liveMigratable && statusInfo.tone !== "stopped" && vm.evictionStrategy === "LiveMigrate";
    if (evictionBlocksDrain) blockingCount++;
    const isBlockingDrain = evictionBlocksDrain && node?.lifecycle === "draining";

    const launcherOutdated = Boolean(vm.launcherOutdated);
    if (launcherOutdated) outdatedCount++;

    const memoryGiB = w.memoryPerReplicaGiB;
    if (memoryGiB !== undefined && Number.isFinite(memoryGiB)) {
      totalMemoryGiB += memoryGiB;
    }

    const storageShortLabel: VirtualMachineRowViewModel["storageShortLabel"] =
      vm.storageAccessMode === "ReadWriteMany"
        ? "RWX"
        : vm.storageAccessMode === "ReadWriteOnce"
          ? "RWO"
          : undefined;

    const migrationsLast24h = vm.migrationsLast24h;

    return {
      workloadId: w.id,
      name: w.name,
      color: getWorkloadColor(w.colorIndex),
      podId: pod?.id,
      nodeId,
      nodeName,
      targetNodeName,
      status: vm.status,
      statusTone: statusInfo.tone,
      statusIcon: statusInfo.icon,
      statusColor: statusInfo.color,
      liveMigratable,
      liveMigratableText: liveMigratable ? "True" : "False",
      liveMigratableIcon: liveMigratable ? "check" : "lock",
      liveMigratableColor: liveMigratable ? STATUS_COLORS.newVersion : STATUS_COLORS.failed,
      notMigratableReason,
      notMigratableMessage,
      notMigratableTooltip,
      evictionStrategy: vm.evictionStrategy,
      evictionBlocksDrain,
      isBlockingDrain,
      runStrategy: vm.runStrategy,
      launcherOutdated,
      outdatedText: launcherOutdated ? "Yes" : "No",
      guestOs: vm.guestOs?.trim() || undefined,
      memoryGiB,
      memoryText: memoryGiB !== undefined ? `${memoryGiB} GiB` : undefined,
      storageAccessMode: vm.storageAccessMode,
      storageShortLabel,
      migrationsLast24h,
      excessiveMigrations: (migrationsLast24h ?? 0) >= 12,
      activeMigrationId: activeNonTerminal?.id,
      activeMigrationPhase: activeNonTerminal?.phase,
      activeMigrationProgressPct:
        activeNonTerminal && activeNonTerminal.phase === "Running"
          ? Math.round(clamp01(activeNonTerminal.progress) * 100)
          : undefined,
    };
  });

  return {
    totalCount: rows.length,
    runningCount,
    migratingCount,
    stoppedCount,
    startingCount,
    notMigratableCount,
    blockingCount,
    outdatedCount,
    totalMemoryGiB: Math.round(totalMemoryGiB),
    rows,
  };
}

function formatMigrationTriggerLabel(trigger: MigrationState["trigger"]): string {
  switch (trigger) {
    case "evacuation":
      return "Evacuation";
    case "workload-update":
      return "Workload update";
    case "manual":
      return "Manual";
  }
}

function classifyMigrationPhase(phase: string): {
  tone: MigrationRowViewModel["phaseTone"];
  icon: StatusIconKind;
  color: string;
} {
  switch (phase) {
    case "Running":
      return { tone: "running", icon: "migrate", color: "#38bdf8" };
    case "TargetReady":
    case "PreparingTarget":
    case "Scheduled":
      return { tone: "preparing", icon: "working", color: STATUS_COLORS.working };
    case "Scheduling":
    case "Pending":
      return { tone: "queued", icon: "clock", color: STATUS_COLORS.cordoned };
    case "Succeeded":
      return { tone: "succeeded", icon: "check", color: STATUS_COLORS.newVersion };
    case "Failed":
      return { tone: "failed", icon: "error", color: STATUS_COLORS.failed };
    default:
      return { tone: "preparing", icon: "working", color: STATUS_COLORS.oldVersion };
  }
}

export function summarizeMigrations(
  snapshot: ClusterSnapshot,
): MigrationsSummaryViewModel | null {
  if (snapshot.migrations === undefined) return null;

  const nodeNameById = new Map<Id, string>();
  for (const node of snapshot.nodes) {
    nodeNameById.set(node.id, node.name);
  }

  const workloadById = new Map<Id, WorkloadState>();
  for (const w of snapshot.workloads) {
    workloadById.set(w.id, w);
  }

  let activeCount = 0;
  let runningCount = 0;
  let queuedCount = 0;
  let succeededCount = 0;
  let failedCount = 0;

  const rows: MigrationRowViewModel[] = snapshot.migrations.map((m, idx) => {
    const workload = workloadById.get(m.workloadId);
    const vmiName = workload?.name ?? m.workloadId;
    const vmiColor = getWorkloadColor(workload?.colorIndex ?? idx);
    const sourceNodeName = nodeNameById.get(m.sourceNodeId) ?? m.sourceNodeId;
    const targetNodeName = m.targetNodeId
      ? nodeNameById.get(m.targetNodeId) ?? m.targetNodeId
      : undefined;

    const isTerminal = isTerminalMigrationPhase(m.phase);
    const isActive = !isTerminal;
    const isRunning = m.phase === "Running";

    if (isActive) {
      activeCount++;
      if (isRunning) runningCount++;
      if (m.phase === "Pending" || m.phase === "Scheduling") queuedCount++;
    } else if (m.phase === "Succeeded") {
      succeededCount++;
    } else if (m.phase === "Failed") {
      failedCount++;
    }

    const phaseInfo = classifyMigrationPhase(m.phase);
    const routeText = targetNodeName
      ? `${sourceNodeName} → ${targetNodeName}`
      : m.phase === "Failed"
        ? `${sourceNodeName} → unscheduled`
        : `${sourceNodeName} → scheduling…`;

    const endSim = m.finishedAtSimSeconds ?? snapshot.simSeconds;
    const durationSeconds = Math.max(0, endSim - m.startedAtSimSeconds);

    return {
      id: m.id,
      name: m.name,
      workloadId: m.workloadId,
      vmiName,
      vmiColor,
      podId: m.podId,
      sourceNodeId: m.sourceNodeId,
      sourceNodeName,
      targetNodeId: m.targetNodeId,
      targetNodeName,
      routeText,
      phase: m.phase,
      phaseTone: phaseInfo.tone,
      phaseIcon: phaseInfo.icon,
      phaseColor: phaseInfo.color,
      isActive,
      isRunning,
      isTerminal,
      progressPct: Math.round(clamp01(m.progress) * 100),
      trigger: m.trigger,
      triggerLabel: formatMigrationTriggerLabel(m.trigger),
      startedAtSimSeconds: m.startedAtSimSeconds,
      finishedAtSimSeconds: m.finishedAtSimSeconds,
      durationSeconds,
      durationText: formatDurationSince(durationSeconds),
      failureReason: m.failureReason?.trim() || undefined,
    };
  });

  rows.sort((a, b) => {
    if (a.isActive !== b.isActive) {
      return a.isActive ? -1 : 1;
    }
    if (a.isActive) {
      const rankDiff = migrationPhaseRank(a.phase) - migrationPhaseRank(b.phase);
      if (rankDiff !== 0) return rankDiff;
      return a.startedAtSimSeconds - b.startedAtSimSeconds;
    }
    const endA = a.finishedAtSimSeconds ?? a.startedAtSimSeconds;
    const endB = b.finishedAtSimSeconds ?? b.startedAtSimSeconds;
    if (endB !== endA) return endB - endA;
    return b.startedAtSimSeconds - a.startedAtSimSeconds;
  });

  return {
    totalCount: rows.length,
    activeCount,
    runningCount,
    queuedCount,
    succeededCount,
    failedCount,
    rows,
  };
}

export function hasCommandLogLines(logLines: readonly LogLine[] | undefined): boolean {
  return Boolean(logLines?.some((line) => line.kind === "command"));
}

const HOST_ACCENT_PALETTE = [
  "#38bdf8",
  "#34d399",
  "#f59e0b",
  "#c084fc",
  "#2dd4bf",
  "#f472b6",
  "#60a5fa",
  "#a3e635",
] as const;

export function getHostAccentColor(hostId: string): string {
  const key = hostId.trim().toLowerCase();
  if (!key) return HOST_ACCENT_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash * 31) + key.charCodeAt(i)) >>> 0;
  }
  return HOST_ACCENT_PALETTE[hash % HOST_ACCENT_PALETTE.length] ?? HOST_ACCENT_PALETTE[0];
}

function inferTargetHostFromCommand(commandText: string, knownNodeIds?: readonly string[]): string | undefined {
  const trimmed = commandText.trim();
  if (!trimmed) return undefined;

  // Pattern: `... node/<nodeName>` (e.g. `oc debug --as-root node/cp-0`)
  const nodeRefMatch = /\bnode\/([a-zA-Z0-9][a-zA-Z0-9._-]*)\b/.exec(trimmed);
  if (nodeRefMatch?.[1]) {
    return nodeRefMatch[1];
  }

  // Pattern: `ssh [opts...] [user@]<host>`
  const sshMatch = /\bssh\b\s+(.*)$/.exec(trimmed);
  if (sshMatch?.[1]) {
    const tokens = sshMatch[1].split(/\s+/);
    let skipNext = false;
    for (const tok of tokens) {
      if (!tok) continue;
      if (skipNext) {
        skipNext = false;
        continue;
      }
      if (/^-[iFlpoJbcDeLmnOQRSwW]$/.test(tok)) {
        skipNext = true;
        continue;
      }
      if (tok.startsWith("-")) continue;
      const atIdx = tok.lastIndexOf("@");
      const candidate = atIdx >= 0 ? tok.slice(atIdx + 1) : tok;
      if (/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(candidate)) {
        return candidate;
      }
      break;
    }
  }

  // Generic pod/container exec/rsh targeting a known node id (e.g. `... rsh ... <prefix>-cp-0`)
  if (knownNodeIds && knownNodeIds.length > 0 && /\b(?:rsh|exec|debug)\b/.test(trimmed)) {
    const tokens = trimmed.split(/\s+/);
    for (const nodeId of knownNodeIds) {
      if (tokens.some((t) => t === nodeId || t.endsWith(`-${nodeId}`) || t.endsWith(`/${nodeId}`))) {
        return nodeId;
      }
    }
  }

  return undefined;
}

export function parseShellPrompt(
  shellPrompt: string | undefined,
  inheritedHostId?: string,
): ShellSessionInfo | undefined {
  if (!shellPrompt) return undefined;
  const raw = shellPrompt.trim();
  if (!raw) return undefined;

  const isRoot = raw.endsWith("#");

  // Bare debug / container / chroot shells (e.g. "sh-4.4#", "bash-5.1#", "#")
  if (/^(?:(?:sh|bash|ash|dash|zsh)(?:-[0-9.]+)?[#$%>]|#)$/i.test(raw)) {
    const hostId = inheritedHostId?.trim() || raw;
    const hostLabel = inheritedHostId?.trim() ? `${inheritedHostId.trim()} (${raw})` : raw;
    return {
      hostId,
      hostLabel,
      isRoot,
      isDebugShell: true,
      accentColor: getHostAccentColor(hostId),
    };
  }

  // Bare local/workstation prompt (e.g. "$", "%", ">")
  if (/^[$%>]$/.test(raw)) {
    const hostId = "workstation";
    return {
      hostId,
      hostLabel: hostId,
      isRoot: false,
      isDebugShell: false,
      accentColor: getHostAccentColor(hostId),
    };
  }

  // Standard user@host prompts: "[core@cp-0 ~]$", "admin@cp-0:~$", "[root@cp-1 /]#"
  const userHostMatch = /^\[?([a-zA-Z0-9._-]+)@([a-zA-Z0-9._-]+)(?:[:\s][^\]]*)?\]?\s*[#$%>]?\s*$/.exec(raw);
  if (userHostMatch?.[1] && userHostMatch[2]) {
    const user = userHostMatch[1];
    const hostId = userHostMatch[2];
    const hostLabel = isRoot && user !== "root" ? `${hostId} (#)` : hostId;
    return {
      hostId,
      hostLabel,
      user,
      isRoot,
      isDebugShell: false,
      accentColor: getHostAccentColor(hostId),
    };
  }

  // Host with sub-shell notation: "cp-0 (sh-4.4)#" or "cp-0:sh-4.4#"
  const parenMatch = /^([a-zA-Z0-9][a-zA-Z0-9._-]*)\s*\(([^)]+)\)\s*[#$%>]?\s*$/.exec(raw);
  if (parenMatch?.[1]) {
    const hostId = parenMatch[1];
    return {
      hostId,
      hostLabel: `${hostId} (${parenMatch[2]})`,
      isRoot,
      isDebugShell: isRoot,
      accentColor: getHostAccentColor(hostId),
    };
  }

  const colonMatch = /^([a-zA-Z0-9][a-zA-Z0-9._-]*):([^\s]*)\s*[#$%>]?\s*$/.exec(raw);
  if (colonMatch?.[1]) {
    const hostId = colonMatch[1];
    const detail = colonMatch[2];
    const isDebug = Boolean(detail && /^(?:sh|bash|ash|dash|zsh)/i.test(detail));
    return {
      hostId,
      hostLabel: isDebug && detail ? `${hostId} (${detail})` : hostId,
      isRoot,
      isDebugShell: isDebug,
      accentColor: getHostAccentColor(hostId),
    };
  }

  // Simple host prompt: "workstation$", "[cp-0 ~]$", "cp-0#"
  const simpleHostMatch = /^\[?([a-zA-Z0-9][a-zA-Z0-9._-]*)(?:\s+[^\]]*)?\]?\s*[#$%>]\s*$/.exec(raw);
  if (simpleHostMatch?.[1]) {
    const hostId = simpleHostMatch[1];
    return {
      hostId,
      hostLabel: hostId,
      isRoot,
      isDebugShell: false,
      accentColor: getHostAccentColor(hostId),
    };
  }

  return {
    hostId: raw,
    hostLabel: raw,
    isRoot,
    isDebugShell: false,
    accentColor: getHostAccentColor(raw),
  };
}

export function summarizeOperationLog(
  logLines: readonly LogLine[] | undefined,
  knownNodeIds?: readonly string[],
): OperationLogRowViewModel[] {
  if (!logLines || logLines.length === 0) return [];

  let activeSession: ShellSessionInfo | undefined;
  let pendingDebugHost: string | undefined;

  return logLines.map((line) => {
    const level = line.level ?? "info";
    const icon: StatusIconKind =
      level === "error" ? "error" : level === "warning" ? "warning" : "info";
    const row: OperationLogRowViewModel = {
      atText: formatClock(line.at),
      text: line.text,
      level,
      icon,
    };
    if (line.kind !== undefined) {
      row.kind = line.kind;
    }
    if (line.shellPrompt !== undefined && line.shellPrompt.length > 0) {
      row.shellPrompt = line.shellPrompt;
      const parsed = parseShellPrompt(line.shellPrompt, pendingDebugHost);
      if (parsed) {
        activeSession = parsed;
      }
    }

    if (activeSession) {
      row.hostId = activeSession.hostId;
      row.hostLabel = activeSession.hostLabel;
      row.hostAccentColor = activeSession.accentColor;
      row.isRootPrompt = activeSession.isRoot;
    }

    if (line.kind === "command") {
      const cmdTrimmed = line.text.trim();
      if (/^(?:exit|logout)\b/i.test(cmdTrimmed)) {
        pendingDebugHost = undefined;
      } else {
        const inferred = inferTargetHostFromCommand(cmdTrimmed, knownNodeIds);
        if (inferred) {
          pendingDebugHost = inferred;
        }
      }
    }

    return row;
  });
}

export function summarizeTerminalSessions(
  rows: readonly OperationLogRowViewModel[],
  activeShellPrompt?: string,
): TerminalHostSummary[] {
  const byHost = new Map<string, TerminalHostSummary>();
  let latestHostId: string | undefined;

  for (const row of rows) {
    if (!row.hostId) continue;
    let entry = byHost.get(row.hostId);
    if (!entry) {
      entry = {
        hostId: row.hostId,
        label: row.hostId,
        accentColor: row.hostAccentColor ?? getHostAccentColor(row.hostId),
        commandCount: 0,
        lineCount: 0,
        warningCount: 0,
        errorCount: 0,
        isActive: false,
      };
      byHost.set(row.hostId, entry);
    }
    entry.lineCount++;
    if (row.kind === "command") {
      entry.commandCount++;
      latestHostId = row.hostId;
    }
    if (row.level === "warning") entry.warningCount++;
    if (row.level === "error") entry.errorCount++;
  }

  let activeHostId = latestHostId;
  if (activeShellPrompt) {
    const parsedActive = parseShellPrompt(activeShellPrompt, latestHostId);
    if (parsedActive) {
      activeHostId = parsedActive.hostId;
      if (!byHost.has(parsedActive.hostId)) {
        byHost.set(parsedActive.hostId, {
          hostId: parsedActive.hostId,
          label: parsedActive.hostId,
          accentColor: parsedActive.accentColor,
          commandCount: 0,
          lineCount: 0,
          warningCount: 0,
          errorCount: 0,
          isActive: true,
        });
      }
    }
  }

  const summaries: TerminalHostSummary[] = [];
  for (const entry of byHost.values()) {
    summaries.push({
      ...entry,
      isActive: entry.hostId === activeHostId,
    });
  }
  return summaries;
}

export function summarizeDatastore(datastore: DatastoreState | undefined): DatastoreViewModel | null {
  if (!datastore) return null;

  const members: DatastoreMemberViewModel[] = datastore.members.map((m) => {
    const removed = Boolean(m.removed);
    const statusKey: DatastoreMemberViewModel["statusKey"] = removed
      ? "removed"
      : m.healthy
        ? "healthy"
        : "unhealthy";
    const statusLabel = removed ? "Removed" : m.healthy ? "Healthy" : "Unhealthy";
    const statusIcon: StatusIconKind = removed ? "cordon" : m.healthy ? "check" : "error";
    const statusColor = removed
      ? "#94a3b8"
      : m.healthy
        ? STATUS_COLORS.newVersion
        : STATUS_COLORS.failed;

    return {
      nodeId: m.nodeId,
      name: m.name,
      healthy: m.healthy,
      isLeader: !removed && m.isLeader,
      removed,
      statusKey,
      statusLabel,
      statusIcon,
      statusColor,
    };
  });

  const totalCount = members.length;
  const removedCount = members.filter((m) => m.removed).length;
  const activeCount = totalCount - removedCount;
  const healthyCount = members.filter((m) => !m.removed && m.healthy).length;
  const denominator = activeCount > 0 ? activeCount : totalCount;
  const leader = members.find((m) => m.isLeader);

  let quorumLabel: string;
  let quorumShortLabel: string;
  let quorumIcon: StatusIconKind;
  let quorumColor: string;

  switch (datastore.quorum) {
    case "healthy":
      quorumLabel = `${healthyCount} of ${denominator}`;
      quorumShortLabel = "Healthy";
      quorumIcon = "check";
      quorumColor = STATUS_COLORS.newVersion;
      break;
    case "no-tolerance":
      quorumLabel = `${healthyCount} of ${denominator} — no failure tolerance`;
      quorumShortLabel = "No failure tolerance";
      quorumIcon = "warning";
      quorumColor = STATUS_COLORS.cordoned;
      break;
    case "lost":
      quorumLabel = `Quorum lost (${healthyCount} of ${denominator})`;
      quorumShortLabel = "Quorum lost";
      quorumIcon = "error";
      quorumColor = STATUS_COLORS.failed;
      break;
  }

  return {
    kind: datastore.kind,
    quorum: datastore.quorum,
    quorumLabel,
    quorumShortLabel,
    quorumIcon,
    quorumColor,
    healthyCount,
    activeCount,
    totalCount,
    removedCount,
    hasLeader: Boolean(leader),
    leaderName: leader?.name,
    message: datastore.message?.trim() || undefined,
    members,
  };
}

export function formatBackupTime(takenAtSimSeconds: number): string {
  if (!Number.isFinite(takenAtSimSeconds)) return "00:00:00";
  if (takenAtSimSeconds < 0) {
    return `-${formatDurationSince(Math.abs(takenAtSimSeconds))}`;
  }
  return formatClock(takenAtSimSeconds);
}

export function summarizeBackups(backups: readonly BackupMarker[] | undefined): BackupMarkerViewModel[] {
  if (!backups || backups.length === 0) return [];

  const sorted = [...backups].sort((a, b) => a.takenAtSimSeconds - b.takenAtSimSeconds);
  return sorted.map((b) => {
    const takenAtText = formatBackupTime(b.takenAtSimSeconds);
    const isOffCluster = /\b(off[- ]?cluster|external|remote|s3|nfs|bastion|vault|storage)\b/i.test(
      b.location,
    );
    const statusLabel = b.usable ? "Usable" : "Unusable";
    const statusIcon: StatusIconKind = b.usable ? "check" : "warning";
    const statusColor = b.usable ? STATUS_COLORS.newVersion : "#94a3b8";
    const reason = b.reason?.trim() || undefined;
    const tooltipParts = [
      b.label,
      `Version ${b.version}`,
      b.location,
      takenAtText,
      statusLabel,
    ];
    if (reason) {
      tooltipParts.push(reason);
    }

    return {
      id: b.id,
      label: b.label,
      takenAtSimSeconds: b.takenAtSimSeconds,
      takenAtText,
      version: b.version,
      location: b.location,
      isOffCluster,
      usable: b.usable,
      reason,
      statusLabel,
      statusIcon,
      statusColor,
      tooltipText: tooltipParts.join(" · "),
    };
  });
}

// ---------------------------------------------------------------------------
// Certificates, Expiry Timeline, Trust Links & Per-Node Trust
// ---------------------------------------------------------------------------

const SECONDS_PER_DAY = 86400;
const EXPIRING_SOON_DAYS = 90;

function formatAxisSpanDays(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return "0d";
  if (days >= 365 && Math.abs(days % 365) < 1) {
    return `${Math.round(days / 365)}y`;
  }
  if (days >= 180) {
    const months = Math.round(days / 30.4375);
    if (months % 12 === 0) {
      return `${months / 12}y`;
    }
    return `${months}m`;
  }
  return `${Math.round(days)}d`;
}

export function formatCertificateDaysLeft(remainingSeconds: number): {
  daysLeftExact: number;
  daysLeftRounded: number;
  daysLeftText: string;
  daysLeftShortText: string;
  expired: boolean;
  expiringSoon: boolean;
  urgency: CertificateExpiryUrgency;
  urgencyIcon: StatusIconKind;
  urgencyColor: string;
} {
  const safeRemaining = Number.isFinite(remainingSeconds) ? remainingSeconds : 0;
  const daysLeftExact = safeRemaining / SECONDS_PER_DAY;
  const expired = safeRemaining <= 0;
  const expiringSoon = !expired && daysLeftExact <= EXPIRING_SOON_DAYS;

  let daysLeftRounded: number;
  let daysLeftText: string;
  let daysLeftShortText: string;

  if (expired) {
    const absSeconds = Math.abs(safeRemaining);
    const absDays = absSeconds / SECONDS_PER_DAY;
    daysLeftRounded = absSeconds === 0 ? 0 : -Math.max(1, Math.round(absDays));
    if (absSeconds < 3600) {
      daysLeftText = "Expired";
      daysLeftShortText = "EXP";
    } else if (absDays < 1) {
      const hours = Math.max(1, Math.round(absSeconds / 3600));
      daysLeftText = `Expired (${hours}h ago)`;
      daysLeftShortText = `-${hours}h`;
    } else {
      const days = Math.max(1, Math.round(absDays));
      daysLeftText = `Expired (${days}d ago)`;
      daysLeftShortText = `-${days}d`;
    }
  } else if (daysLeftExact < 1) {
    const hours = Math.max(1, Math.round(safeRemaining / 3600));
    daysLeftRounded = 1;
    daysLeftText = `${hours}h left`;
    daysLeftShortText = `${hours}h`;
  } else {
    const days = Math.round(daysLeftExact);
    daysLeftRounded = days;
    daysLeftText = `${days}d left`;
    daysLeftShortText = `${days}d`;
  }

  let urgency: CertificateExpiryUrgency = "healthy";
  let urgencyIcon: StatusIconKind = "check";
  let urgencyColor: string = STATUS_COLORS.newVersion;

  if (expired) {
    urgency = "expired";
    urgencyIcon = "error";
    urgencyColor = STATUS_COLORS.failed;
  } else if (expiringSoon) {
    urgency = "expiring-soon";
    urgencyIcon = "warning";
    urgencyColor = STATUS_COLORS.cordoned;
  } else if (daysLeftExact <= 365) {
    urgency = "upcoming";
    urgencyIcon = "info";
    urgencyColor = STATUS_COLORS.oldVersion;
  }

  return {
    daysLeftExact,
    daysLeftRounded,
    daysLeftText,
    daysLeftShortText,
    expired,
    expiringSoon,
    urgency,
    urgencyIcon,
    urgencyColor,
  };
}

function parsePropagation(propagation: string | undefined): {
  complete?: boolean;
  pct?: number;
} {
  if (!propagation) return {};
  const match = /^\s*(\d+)\s+of\s+(\d+)\s*$/i.exec(propagation);
  if (!match?.[1] || !match[2]) return {};
  const current = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(current) || !Number.isFinite(total) || total <= 0) return {};
  return {
    complete: current >= total,
    pct: Math.round(clamp01(current / total) * 100),
  };
}

function classifyRotationStatus(status: string | undefined): {
  icon?: StatusIconKind;
  color?: string;
  tone?: "error" | "working" | "action" | "ok";
} {
  const text = status?.trim();
  if (!text) return {};
  if (/\b(?:unknown|contact support|error|fail|expired)\b/i.test(text)) {
    return { icon: "error", color: STATUS_COLORS.failed, tone: "error" };
  }
  if (/\b(?:needs propagation|propagat)/i.test(text)) {
    return { icon: "working", color: STATUS_COLORS.working, tone: "working" };
  }
  if (/\b(?:ready to|rotate)\b/i.test(text)) {
    return { icon: "info", color: "#7dd3fc", tone: "action" };
  }
  return { icon: "check", color: STATUS_COLORS.newVersion, tone: "ok" };
}

export function buildCaBadgeMap(
  certificates: readonly CertificateState[] | undefined,
  simSeconds: number,
): Map<Id, CaBadgeViewModel> {
  const map = new Map<Id, CaBadgeViewModel>();
  if (!certificates || certificates.length === 0) return map;

  const cas = certificates.filter((c) => c.kind === "ca");
  const byName = new Map<string, CertificateState[]>();
  for (const ca of cas) {
    const list = byName.get(ca.name);
    if (list) list.push(ca);
    else byName.set(ca.name, [ca]);
  }

  for (const [name, group] of byName.entries()) {
    if (group.length > 1) {
      const sorted = [...group].sort((a, b) => a.expiresAtSimSeconds - b.expiresAtSimSeconds);
      const latestExpiry = sorted[sorted.length - 1]?.expiresAtSimSeconds ?? 0;

      for (const ca of group) {
        const isExpired = ca.expiresAtSimSeconds - simSeconds <= 0;
        const isLatest = ca.expiresAtSimSeconds === latestExpiry;

        let tone: CaRoleTone = "active";
        let color: string = STATUS_COLORS.newVersion;
        let suffix = "active";
        let shortSuffix = "Active";

        if (isExpired) {
          tone = "expired";
          color = STATUS_COLORS.failed;
          suffix = "expired";
          shortSuffix = "Expired";
        } else if (ca.transitional) {
          tone = "transitional";
          color = STATUS_COLORS.working;
          suffix = "transitional";
          shortSuffix = "New (trans.)";
        } else if (ca.active && isLatest) {
          tone = "new";
          color = STATUS_COLORS.newVersion;
          suffix = "new active";
          shortSuffix = "New CA";
        } else if (ca.active) {
          tone = "old";
          color = STATUS_COLORS.oldVersion;
          suffix = "old active";
          shortSuffix = "Old CA";
        } else {
          tone = "inactive";
          color = "#94a3b8";
          suffix = "inactive";
          shortSuffix = "Old CA";
        }

        const shortName = byName.size > 1 ? `${name} (${shortSuffix})` : shortSuffix;
        map.set(ca.id, {
          id: ca.id,
          label: `${name} (${suffix})`,
          shortLabel: shortName,
          tone,
          color,
        });
      }
    } else {
      const ca = group[0];
      if (!ca) continue;
      const isExpired = ca.expiresAtSimSeconds - simSeconds <= 0;

      let tone: CaRoleTone = "active";
      let color: string = STATUS_COLORS.newVersion;
      let label = name;
      let shortLabel = name;

      if (isExpired) {
        tone = "expired";
        color = STATUS_COLORS.failed;
        label = `${name} (expired)`;
        shortLabel = `${name} (expired)`;
      } else if (ca.transitional) {
        tone = "transitional";
        color = STATUS_COLORS.working;
        label = `${name} (transitional)`;
        shortLabel = `${name} (trans.)`;
      } else if (ca.active === false) {
        tone = "inactive";
        color = "#94a3b8";
        label = `${name} (inactive)`;
        shortLabel = `${name} (inactive)`;
      }

      map.set(ca.id, {
        id: ca.id,
        label,
        shortLabel,
        tone,
        color,
      });
    }
  }

  return map;
}

function resolveCaBadge(id: Id, caBadgeById: ReadonlyMap<Id, CaBadgeViewModel>): CaBadgeViewModel {
  const existing = caBadgeById.get(id);
  if (existing) return existing;
  return {
    id,
    label: id,
    shortLabel: id,
    tone: "active",
    color: STATUS_COLORS.oldVersion,
  };
}

function summarizeNodeTrust(
  trust: NonNullable<NodeState["trust"]>,
  caBadgeById: ReadonlyMap<Id, CaBadgeViewModel>,
): NodeTrustViewModel {
  const trustedCAs = trust.trusts.map((id) => resolveCaBadge(id, caBadgeById));
  const leafSignedBy = trust.leafSignedBy
    ? resolveCaBadge(trust.leafSignedBy, caBadgeById)
    : undefined;

  const trustsText =
    trustedCAs.length === 0
      ? "none"
      : trustedCAs.map((c) => c.shortLabel).join(" + ");
  const summaryParts = [`Trusts: ${trustsText}`];
  if (leafSignedBy) {
    summaryParts.push(`Leaf: ${leafSignedBy.shortLabel}`);
  }

  return {
    trustedCAs,
    leafSignedBy,
    trustsCount: trustedCAs.length,
    summaryText: summaryParts.join(" · "),
  };
}

function summarizeGroupTrust(nodeRows: readonly NodeRowViewModel[]): GroupTrustSummaryViewModel | undefined {
  const withTrust = nodeRows.filter((r) => r.trust !== undefined);
  if (withTrust.length === 0) return undefined;

  let trustsMultipleCount = 0;
  let hasExpiredTrust = false;
  let hasTransitionalTrust = false;
  const leafCounts = new Map<string, number>();

  for (const row of withTrust) {
    const t = row.trust;
    if (!t) continue;
    if (t.trustsCount > 1) trustsMultipleCount++;
    for (const ca of t.trustedCAs) {
      if (ca.tone === "expired") hasExpiredTrust = true;
      if (ca.tone === "transitional") hasTransitionalTrust = true;
    }
    if (t.leafSignedBy) {
      if (t.leafSignedBy.tone === "expired") hasExpiredTrust = true;
      leafCounts.set(t.leafSignedBy.shortLabel, (leafCounts.get(t.leafSignedBy.shortLabel) ?? 0) + 1);
    }
  }

  const total = withTrust.length;
  const trustLabel =
    trustsMultipleCount === total
      ? `Trust: ${total}/${total} dual-CA`
      : trustsMultipleCount > 0
        ? `Trust: ${trustsMultipleCount}/${total} dual-CA`
        : `Trust: ${total}/${total} single-CA`;

  let leafPart = "";
  if (leafCounts.size === 1) {
    const [onlyLabel] = leafCounts.keys();
    if (onlyLabel) leafPart = ` · Leaf: ${onlyLabel}`;
  } else if (leafCounts.size > 1) {
    const top = [...leafCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([lbl, cnt]) => `${cnt} ${lbl}`)
      .join(", ");
    leafPart = ` · Leaf: ${top}`;
  }

  const toneColor = hasExpiredTrust
    ? STATUS_COLORS.failed
    : hasTransitionalTrust || trustsMultipleCount > 0
      ? STATUS_COLORS.working
      : STATUS_COLORS.newVersion;

  return {
    nodesWithTrust: total,
    trustsMultipleCount,
    summaryText: `${trustLabel}${leafPart}`,
    toneColor,
  };
}

function buildExpiryTimeline(rows: readonly CertificateRowViewModel[]): ExpiryTimelineViewModel {
  const hasExpired = rows.some((r) => r.expired);
  const minDays = Math.min(0, ...rows.map((r) => r.daysLeftExact));
  const maxPositive = Math.max(0, ...rows.map((r) => r.daysLeftExact));

  let futureSpanDays = 365;
  if (maxPositive <= 90) {
    futureSpanDays = 90;
  } else if (maxPositive <= 365) {
    futureSpanDays = 365;
  } else if (maxPositive <= 730) {
    futureSpanDays = 730;
  } else {
    futureSpanDays = Math.ceil(maxPositive / 365) * 365;
  }

  const expiredSpanDays = hasExpired
    ? Math.max(30, Math.ceil(Math.abs(minDays) / 30) * 30)
    : 0;
  const todayPct = hasExpired ? 24 : 3;
  const futureWidthPct = 100 - todayPct;

  const axisTicks: ExpiryTimelineAxisTick[] = [];
  if (hasExpired) {
    axisTicks.push({ pct: 0, label: `-${formatAxisSpanDays(expiredSpanDays)}` });
  }
  axisTicks.push({ pct: todayPct, label: "Today", isToday: true });
  axisTicks.push({
    pct: todayPct + futureWidthPct * 0.5,
    label: `+${formatAxisSpanDays(futureSpanDays * 0.5)}`,
  });
  axisTicks.push({
    pct: 100,
    label: `+${formatAxisSpanDays(futureSpanDays)}`,
  });

  const bars: ExpiryTimelineBarViewModel[] = rows.map((row) => {
    let barLeftPct: number;
    let barWidthPct: number;
    if (row.expired) {
      const ratio = expiredSpanDays > 0 ? Math.abs(row.daysLeftExact) / expiredSpanDays : 1;
      barWidthPct = Math.min(todayPct, Math.max(4, ratio * todayPct));
      barLeftPct = Math.max(0, todayPct - barWidthPct);
    } else {
      const ratio = futureSpanDays > 0 ? row.daysLeftExact / futureSpanDays : 0;
      barLeftPct = todayPct;
      barWidthPct = Math.min(futureWidthPct, Math.max(2, ratio * futureWidthPct));
    }

    return {
      certId: row.id,
      name: row.name,
      kind: row.kind,
      kindLabel: row.kindLabel,
      caStateLabel: row.caStateLabel,
      daysLeftExact: row.daysLeftExact,
      daysLeftShortText: row.daysLeftShortText,
      daysLeftText: row.daysLeftText,
      expired: row.expired,
      expiringSoon: row.expiringSoon,
      urgency: row.urgency,
      urgencyIcon: row.urgencyIcon,
      urgencyColor: row.urgencyColor,
      barLeftPct: Number(barLeftPct.toFixed(2)),
      barWidthPct: Number(barWidthPct.toFixed(2)),
      isTransitional: Boolean(row.cert.transitional),
      tooltipText: row.tooltipText,
    };
  });

  return {
    todayPct,
    hasExpired,
    minDays,
    maxDays: maxPositive,
    futureSpanDays,
    expiredSpanDays,
    axisTicks,
    bars,
  };
}

export function summarizeCertificates(
  certificates: readonly CertificateState[] | undefined,
  simSeconds: number,
): CertificatesSummaryViewModel | null {
  if (!certificates || certificates.length === 0) return null;

  const caBadgeById = buildCaBadgeMap(certificates, simSeconds);

  // Present CAs first, then Leaves, preserving snapshot order within each kind.
  const ordered = [
    ...certificates.filter((c) => c.kind === "ca"),
    ...certificates.filter((c) => c.kind !== "ca"),
  ];

  let caCount = 0;
  let leafCount = 0;
  let expiredCount = 0;
  let expiringSoonCount = 0;
  let transitionalCount = 0;
  let needsPropagationCount = 0;

  const rows: CertificateRowViewModel[] = ordered.map((cert) => {
    if (cert.kind === "ca") caCount++;
    else leafCount++;

    const remainingSeconds = cert.expiresAtSimSeconds - simSeconds;
    const expiry = formatCertificateDaysLeft(remainingSeconds);
    if (expiry.expired) expiredCount++;
    else if (expiry.expiringSoon) expiringSoonCount++;

    let caStateLabel: CertificateRowViewModel["caStateLabel"];
    let caStateIcon: StatusIconKind | undefined;
    let caStateColor: string | undefined;

    if (cert.kind === "ca") {
      if (cert.transitional) {
        transitionalCount++;
        caStateLabel = "Transitional";
        caStateIcon = "working";
        caStateColor = STATUS_COLORS.working;
      } else if (cert.active === true) {
        caStateLabel = "Active";
        caStateIcon = "check";
        caStateColor = STATUS_COLORS.newVersion;
      } else if (cert.active === false) {
        caStateLabel = "Inactive";
        caStateIcon = "pause";
        caStateColor = "#94a3b8";
      }
    }

    const propParsed = parsePropagation(cert.propagation);
    const rotStatus = classifyRotationStatus(cert.rotationStatus);
    if (
      rotStatus.tone === "working" ||
      (propParsed.complete === false)
    ) {
      needsPropagationCount++;
    }

    const signedByName = cert.signedBy
      ? caBadgeById.get(cert.signedBy)?.label ?? cert.signedBy
      : undefined;

    const deploymentsText = cert.deployments.join(", ");
    const tooltipParts = [
      cert.name,
      cert.kind === "ca" ? (caStateLabel ? `CA (${caStateLabel})` : "CA") : "Leaf",
      expiry.daysLeftText,
      `Location: ${cert.location}`,
      `Configurable: ${cert.configurable ? "Yes" : "No"}`,
    ];
    if (cert.propagation) tooltipParts.push(`Propagation: ${cert.propagation}`);
    if (cert.rotationStatus) tooltipParts.push(`Status: ${cert.rotationStatus}`);
    if (deploymentsText) tooltipParts.push(`Deployments: ${deploymentsText}`);
    if (signedByName) tooltipParts.push(`Signed by: ${signedByName}`);

    return {
      cert,
      id: cert.id,
      name: cert.name,
      kind: cert.kind,
      kindLabel: cert.kind === "ca" ? "CA" : "Leaf",
      caStateLabel,
      caStateIcon,
      caStateColor,
      location: cert.location,
      configurable: cert.configurable,
      configurableLabel: cert.configurable ? "Yes" : "No",
      deployments: [...cert.deployments],
      deploymentsText,
      propagation: cert.propagation,
      propagationComplete: propParsed.complete,
      propagationPct: propParsed.pct,
      rotationStatus: cert.rotationStatus,
      rotationStatusIcon: rotStatus.icon,
      rotationStatusColor: rotStatus.color,
      rotationStatusTone: rotStatus.tone,
      signedById: cert.signedBy,
      signedByName,
      remainingSeconds,
      ...expiry,
      tooltipText: tooltipParts.join(" · "),
    };
  });

  let overallIcon: StatusIconKind = "check";
  let overallColor: string = STATUS_COLORS.newVersion;
  let overallLabel = `${rows.length} Valid`;

  if (expiredCount > 0) {
    overallIcon = "error";
    overallColor = STATUS_COLORS.failed;
    overallLabel = `${expiredCount} Expired`;
  } else if (transitionalCount > 0 || needsPropagationCount > 0) {
    overallIcon = "working";
    overallColor = STATUS_COLORS.working;
    overallLabel =
      needsPropagationCount > 0
        ? `${needsPropagationCount} Propagating`
        : `${transitionalCount} Transitional`;
  } else if (expiringSoonCount > 0) {
    overallIcon = "warning";
    overallColor = STATUS_COLORS.cordoned;
    overallLabel = `${expiringSoonCount} Expiring soon`;
  }

  return {
    totalCount: rows.length,
    caCount,
    leafCount,
    expiredCount,
    expiringSoonCount,
    transitionalCount,
    needsPropagationCount,
    overallIcon,
    overallColor,
    overallLabel,
    rows,
    timeline: buildExpiryTimeline(rows),
  };
}

export function summarizeTrustLinks(
  trustLinks: readonly TrustLink[] | undefined,
  nodes: readonly NodeState[],
): TrustLinksSummaryViewModel | null {
  if (!trustLinks || trustLinks.length === 0) return null;

  const nodeNameById = new Map<Id, string>();
  for (const node of nodes) {
    nodeNameById.set(node.id, node.name);
  }

  let okCount = 0;
  let transitionCount = 0;
  let brokenCount = 0;

  const groupMap = new Map<string, TrustLinkItemViewModel[]>();

  for (const link of trustLinks) {
    let statusLabel: TrustLinkItemViewModel["statusLabel"] = "OK";
    let statusIcon: StatusIconKind = "check";
    let statusColor: string = STATUS_COLORS.newVersion;

    if (link.status === "broken") {
      brokenCount++;
      statusLabel = "Broken";
      statusIcon = "error";
      statusColor = STATUS_COLORS.failed;
    } else if (link.status === "transition") {
      transitionCount++;
      statusLabel = "Transition";
      statusIcon = "working";
      statusColor = STATUS_COLORS.working;
    } else {
      okCount++;
    }

    const item: TrustLinkItemViewModel = {
      id: link.id,
      fromNodeId: link.fromNodeId,
      fromNodeName: nodeNameById.get(link.fromNodeId) ?? link.fromNodeId,
      toNodeId: link.toNodeId,
      toNodeName: nodeNameById.get(link.toNodeId) ?? link.toNodeId,
      label: link.label,
      status: link.status,
      statusLabel,
      statusIcon,
      statusColor,
      reason: link.reason?.trim() || undefined,
    };

    const existing = groupMap.get(link.label);
    if (existing) existing.push(item);
    else groupMap.set(link.label, [item]);
  }

  const groups: TrustLinkGroupViewModel[] = [];
  for (const [label, links] of groupMap.entries()) {
    let gOk = 0;
    let gTrans = 0;
    let gBroken = 0;
    const reasonCounts = new Map<string, TrustLinkReasonSummary>();

    for (const item of links) {
      if (item.status === "broken") gBroken++;
      else if (item.status === "transition") gTrans++;
      else gOk++;

      if (item.reason && (item.status === "broken" || item.status === "transition")) {
        const rKey = `${item.status}|${item.reason}`;
        const existing = reasonCounts.get(rKey);
        if (existing) existing.count++;
        else reasonCounts.set(rKey, { status: item.status, text: item.reason, count: 1 });
      }
    }

    let overallStatus: TrustLink["status"] = "ok";
    let statusIcon: StatusIconKind = "check";
    let statusColor: string = STATUS_COLORS.newVersion;
    let statusLabel = `${gOk}/${links.length} OK`;

    if (gBroken > 0) {
      overallStatus = "broken";
      statusIcon = "error";
      statusColor = STATUS_COLORS.failed;
      statusLabel =
        gBroken === links.length
          ? `${gBroken} Broken`
          : `${gBroken} Broken · ${gOk} OK`;
    } else if (gTrans > 0) {
      overallStatus = "transition";
      statusIcon = "working";
      statusColor = STATUS_COLORS.working;
      statusLabel =
        gTrans === links.length
          ? `${gTrans} Transition`
          : `${gTrans} Trans. · ${gOk} OK`;
    }

    const reasons = [...reasonCounts.values()].sort((a, b) => {
      if (a.status !== b.status) return a.status === "broken" ? -1 : 1;
      return b.count - a.count;
    });

    // Put broken/transitioning links first inside the group so they surface immediately when expanded.
    const sortedLinks = [...links].sort((a, b) => {
      const rank = (s: TrustLink["status"]): number => (s === "broken" ? 0 : s === "transition" ? 1 : 2);
      return rank(a.status) - rank(b.status);
    });

    groups.push({
      label,
      totalCount: links.length,
      okCount: gOk,
      transitionCount: gTrans,
      brokenCount: gBroken,
      overallStatus,
      statusLabel,
      statusIcon,
      statusColor,
      reasons,
      links: sortedLinks,
    });
  }

  // Sort groups so broken groups appear at the top, then transitioning, then healthy.
  groups.sort((a, b) => {
    const rank = (s: TrustLink["status"]): number => (s === "broken" ? 0 : s === "transition" ? 1 : 2);
    return rank(a.overallStatus) - rank(b.overallStatus);
  });

  const totalCount = trustLinks.length;
  const okPct = okCount === 0 ? 0 : Math.round((okCount / totalCount) * 100);
  const transitionPct = transitionCount === 0 ? 0 : Math.round((transitionCount / totalCount) * 100);
  const brokenPct = brokenCount === 0 ? 0 : Math.round((brokenCount / totalCount) * 100);

  let overallStatus: TrustLink["status"] = "ok";
  let overallLabel = `All ${totalCount} OK`;
  let overallIcon: StatusIconKind = "check";
  let overallColor: string = STATUS_COLORS.newVersion;

  if (brokenCount > 0) {
    overallStatus = "broken";
    overallLabel = `${brokenCount} Broken`;
    overallIcon = "error";
    overallColor = STATUS_COLORS.failed;
  } else if (transitionCount > 0) {
    overallStatus = "transition";
    overallLabel = `${transitionCount} Transition`;
    overallIcon = "working";
    overallColor = STATUS_COLORS.working;
  }

  return {
    totalCount,
    okCount,
    transitionCount,
    brokenCount,
    okPct,
    transitionPct,
    brokenPct,
    overallStatus,
    overallLabel,
    overallIcon,
    overallColor,
    groups,
  };
}

function formatNetworkDeviceKind(kind: NetworkDeviceKind | undefined): string {
  switch (kind) {
    case "leaf-switch":
      return "Leaf";
    case "mgmt-switch":
      return "Mgmt";
    case "spine-switch":
      return "Spine";
    case "router":
      return "Router";
    default:
      return "Device";
  }
}

export function summarizeChangeWindow(
  components: readonly ComponentState[],
): ChangeWindowViewModel | null {
  const cwSteps = components.filter(
    (c) => c.group?.trim().toLowerCase() === "change-window",
  );
  if (cwSteps.length === 0) return null;

  const explicitActiveIdx = cwSteps.findIndex((s) => s.progressing);
  const firstIncompleteIdx = cwSteps.findIndex((s) => !(s.available && !s.progressing));
  const currentIdx = explicitActiveIdx >= 0 ? explicitActiveIdx : firstIncompleteIdx;

  let completedCount = 0;
  let hasWarning = false;
  let hasFailed = false;
  let activeStepLabel: string | undefined;

  const steps: ChangeWindowStepViewModel[] = cwSteps.map((step, idx) => {
    const isComplete = step.available && !step.progressing;
    if (isComplete) completedCount++;

    const statusText =
      step.message?.trim() ||
      (isComplete ? "complete" : step.progressing ? "in progress" : "queued");
    const lower = statusText.toLowerCase();
    const isFailed = step.degraded && (lower.includes("fail") || lower.includes("error"));
    const isWarning = step.degraded && !isFailed;
    const isActive = step.progressing;
    const isCurrent = idx === currentIdx && !isComplete;

    if (isFailed) hasFailed = true;
    else if (isWarning) hasWarning = true;
    if (isCurrent) activeStepLabel = step.name;

    let statusTone: ChangeWindowStepViewModel["statusTone"] = "queued";
    let statusIcon: StatusIconKind = "clock";
    let statusColor = "#94a3b8";

    if (isFailed) {
      statusTone = "error";
      statusIcon = "error";
      statusColor = STATUS_COLORS.failed;
    } else if (isActive) {
      statusTone = "active";
      statusIcon = "working";
      statusColor = STATUS_COLORS.working;
    } else if (isComplete) {
      statusTone = "done";
      statusIcon = "check";
      statusColor = STATUS_COLORS.newVersion;
    } else if (isWarning) {
      statusTone = "warning";
      statusIcon = "warning";
      statusColor = STATUS_COLORS.cordoned;
    }

    return {
      id: step.id,
      index: idx + 1,
      label: step.name,
      version: step.version,
      statusText,
      statusTone,
      statusIcon,
      statusColor,
      isCurrent,
      isComplete,
      isDegraded: step.degraded,
    };
  });

  return {
    totalSteps: steps.length,
    completedCount,
    activeStepLabel,
    hasWarning,
    hasFailed,
    steps,
  };
}

export function summarizeNetwork(
  snapshot: ClusterSnapshot,
): NetworkSummaryViewModel | null {
  const net = snapshot.network;
  if (!net) return null;

  const deviceLayoutById = new Map<Id, NetworkDeviceLayout>();
  for (const d of snapshot.datacenter.networkDevices ?? []) {
    deviceLayoutById.set(d.id, d);
  }

  const linkLayoutById = new Map<Id, NetworkLinkLayout>();
  for (const l of snapshot.datacenter.networkLinks ?? []) {
    linkLayoutById.set(l.id, l);
  }

  const linkStateById = new Map<Id, NetworkLinkState>();
  for (const l of net.links) {
    linkStateById.set(l.id, l);
  }

  const nodeById = new Map<Id, NodeState>();
  for (const n of snapshot.nodes) {
    nodeById.set(n.id, n);
  }

  let upDevices = 0;
  let upgradingDevices = 0;
  let rebootingDevices = 0;
  let downDevices = 0;

  const devices: NetworkDeviceRowViewModel[] = net.devices.map((dev) => {
    const layout = deviceLayoutById.get(dev.id);
    const progressPct =
      dev.progress !== undefined &&
      (dev.status === "upgrading" || dev.status === "rebooting")
        ? Math.round(clamp01(dev.progress) * 100)
        : undefined;

    let statusLabel = "Up";
    let statusIcon: StatusIconKind = "check";
    let statusColor: string = STATUS_COLORS.newVersion;

    switch (dev.status) {
      case "up":
        upDevices++;
        break;
      case "upgrading":
        upgradingDevices++;
        statusLabel = progressPct !== undefined ? `Upgrading ${progressPct}%` : "Upgrading";
        statusIcon = "working";
        statusColor = STATUS_COLORS.working;
        break;
      case "rebooting":
        rebootingDevices++;
        statusLabel = "Rebooting";
        statusIcon = "power";
        statusColor = STATUS_COLORS.cordoned;
        break;
      case "down":
        downDevices++;
        statusLabel = "Down";
        statusIcon = "error";
        statusColor = STATUS_COLORS.failed;
        break;
    }

    const firmware = dev.firmware?.trim() || "—";
    const isTargetFirmware = Boolean(
      dev.firmware &&
        snapshot.toVersion &&
        normalizeVersion(dev.firmware) === normalizeVersion(snapshot.toVersion) &&
        normalizeVersion(snapshot.fromVersion) !== normalizeVersion(snapshot.toVersion),
    );

    return {
      id: dev.id,
      name: layout?.name ?? dev.id,
      kind: layout?.kind ?? "device",
      kindLabel: formatNetworkDeviceKind(layout?.kind),
      model: layout?.model,
      status: dev.status,
      statusLabel,
      statusIcon,
      statusColor,
      firmware,
      isTargetFirmware,
      progressPct,
      activity: dev.activity?.trim() || undefined,
    };
  });

  let degradedBonds = 0;
  let downBonds = 0;
  let flappingBonds = 0;

  const bonds: BondRowViewModel[] = (net.bonds ?? []).map((bond) => {
    const node = nodeById.get(bond.serverId);
    const nodeName = node?.name ?? bond.serverId;

    let hasFlapping = false;
    const members: BondMemberViewModel[] = bond.memberLinkIds.map((linkId) => {
      const linkLayout = linkLayoutById.get(linkId);
      const linkState = linkStateById.get(linkId);
      let interfaceName = linkId;
      let peerName: string | undefined;

      if (linkLayout) {
        if (linkLayout.a.kind === "server") {
          interfaceName = linkLayout.a.port;
          if (linkLayout.b.kind === "device") {
            peerName = deviceLayoutById.get(linkLayout.b.id)?.name ?? linkLayout.b.id;
          }
        } else if (linkLayout.b.kind === "server") {
          interfaceName = linkLayout.b.port;
          if (linkLayout.a.kind === "device") {
            peerName = deviceLayoutById.get(linkLayout.a.id)?.name ?? linkLayout.a.id;
          }
        }
      }

      const status: "up" | "down" = linkState?.status ?? "up";
      const flapping = Boolean(linkState?.flapping);
      if (flapping) hasFlapping = true;
      const active = bond.activeLinkId === linkId || Boolean(linkState?.active);
      const statusText = flapping ? `${status} (flapping)` : status;

      return {
        linkId,
        interfaceName,
        peerName,
        status,
        statusText,
        active,
        flapping,
        failureCount: linkState?.failureCount,
      };
    });

    if (bond.status === "down") downBonds++;
    else if (bond.status === "degraded") degradedBonds++;
    if (hasFlapping) flappingBonds++;

    const activeMember = members.find((m) => m.linkId === bond.activeLinkId) ?? members.find((m) => m.active);
    const activeInterface = bond.activeLinkId ? activeMember?.interfaceName ?? bond.activeLinkId : "None";

    let statusLabel = "Up";
    let statusIcon: StatusIconKind = "check";
    let statusColor: string = STATUS_COLORS.newVersion;
    if (bond.status === "down") {
      statusLabel = "Down";
      statusIcon = "error";
      statusColor = STATUS_COLORS.failed;
    } else if (bond.status === "degraded") {
      statusLabel = "Degraded";
      statusIcon = "warning";
      statusColor = STATUS_COLORS.cordoned;
    } else if (hasFlapping) {
      statusLabel = "Flapping";
      statusIcon = "warning";
      statusColor = STATUS_COLORS.cordoned;
    }

    return {
      serverId: bond.serverId,
      nodeName,
      bondName: bond.name,
      mode: bond.mode,
      status: bond.status,
      statusLabel,
      statusIcon,
      statusColor,
      activeInterface,
      hasFlapping,
      members,
    };
  });

  let offlineVips = 0;
  const vips: VirtualIpRowViewModel[] = (net.vips ?? []).map((vip) => {
    if (!vip.holderNodeId) {
      offlineVips++;
      return {
        id: vip.id,
        name: vip.name,
        holderUnreachable: false,
        statusTone: "offline",
        statusLabel: "Offline / Unassigned",
        statusIcon: "error",
        statusColor: STATUS_COLORS.failed,
      };
    }

    const holder = nodeById.get(vip.holderNodeId);
    const holderNodeName = holder?.name ?? vip.holderNodeId;
    const holderUnreachable = Boolean(holder?.unreachable);
    if (holderUnreachable) {
      offlineVips++;
      return {
        id: vip.id,
        name: vip.name,
        holderNodeId: vip.holderNodeId,
        holderNodeName,
        holderUnreachable: true,
        statusTone: "unreachable",
        statusLabel: "Unreachable",
        statusIcon: "warning",
        statusColor: STATUS_COLORS.cordoned,
      };
    }

    return {
      id: vip.id,
      name: vip.name,
      holderNodeId: vip.holderNodeId,
      holderNodeName,
      holderUnreachable: false,
      statusTone: "active",
      statusLabel: "Active",
      statusIcon: "check",
      statusColor: STATUS_COLORS.newVersion,
    };
  });

  const { clusterComponents, changeWindowComponents } = partitionComponents(
    snapshot.components,
    snapshot.nodes,
  );
  const changeWindow = summarizeChangeWindow(changeWindowComponents);

  let zoneModeNotice: NetworkSummaryViewModel["zoneModeNotice"];
  const statusNotices: NetworkStatusNoticeViewModel[] = [];

  for (const comp of clusterComponents) {
    const msg = comp.message?.trim();
    if (msg && /evictions paused/i.test(msg)) {
      zoneModeNotice = {
        text: msg,
        isFullDisruption: /full\s*disruption|master disruption/i.test(msg),
      };
      continue;
    }
    if (msg || comp.degraded || !comp.available || comp.progressing) {
      const text =
        msg ||
        (!comp.available
          ? "Unavailable"
          : comp.degraded
            ? "Degraded"
            : "Progressing");
      let tone: NetworkStatusNoticeViewModel["tone"] = "info";
      let icon: StatusIconKind = "info";
      let color: string = STATUS_COLORS.oldVersion;
      if (comp.degraded || !comp.available) {
        tone = "error";
        icon = "error";
        color = STATUS_COLORS.failed;
      } else if (comp.progressing) {
        tone = "working";
        icon = "working";
        color = STATUS_COLORS.working;
      }
      statusNotices.push({
        componentName: comp.name,
        text,
        tone,
        icon,
        color,
      });
    }
  }

  let overallIcon: StatusIconKind = "check";
  let overallColor: string = STATUS_COLORS.newVersion;
  let overallLabel = "All Up";

  if (downDevices > 0 || downBonds > 0 || offlineVips > 0) {
    overallIcon = "error";
    overallColor = STATUS_COLORS.failed;
    if (downDevices > 0) {
      overallLabel = `${downDevices} Down`;
    } else if (downBonds > 0) {
      overallLabel = `${downBonds} Bond Down`;
    } else {
      overallLabel = "VIP Unreachable";
    }
  } else if (rebootingDevices > 0) {
    overallIcon = "power";
    overallColor = STATUS_COLORS.cordoned;
    overallLabel = `${rebootingDevices} Reloading`;
  } else if (degradedBonds > 0 || flappingBonds > 0) {
    overallIcon = "warning";
    overallColor = STATUS_COLORS.cordoned;
    overallLabel =
      degradedBonds > 0
        ? `${degradedBonds} Bond Degraded`
        : `${flappingBonds} Link Flapping`;
  } else if (upgradingDevices > 0) {
    overallIcon = "working";
    overallColor = STATUS_COLORS.working;
    overallLabel = `${upgradingDevices} Upgrading`;
  }

  return {
    totalDevices: devices.length,
    upDevices,
    upgradingDevices,
    rebootingDevices,
    downDevices,
    totalBonds: bonds.length,
    degradedBonds,
    downBonds,
    flappingBonds,
    offlineVips,
    overallIcon,
    overallColor,
    overallLabel,
    zoneModeNotice,
    statusNotices,
    devices,
    bonds,
    vips,
    changeWindow,
  };
}

// ---------------------------------------------------------------------------
// Software-Defined Storage (snapshot.storage)
// ---------------------------------------------------------------------------

export function formatBytesPerSec(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return "0 B/s";
  }
  const units = ["B/s", "KiB/s", "MiB/s", "GiB/s", "TiB/s"] as const;
  let value = bytesPerSec;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  if (unitIdx === 0) {
    return `${Math.round(value)} B/s`;
  }
  const rounded = value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return `${rounded} ${units[unitIdx]}`;
}

export function formatStorageTiB(tib: number): string {
  if (!Number.isFinite(tib) || tib <= 0) {
    return "0 TiB";
  }
  if (tib < 1) {
    const gib = tib * 1024;
    const rounded = gib >= 100 ? String(Math.round(gib)) : gib.toFixed(1).replace(/\.0$/, "");
    return `${rounded} GiB`;
  }
  const rounded = tib >= 100 ? String(Math.round(tib)) : tib.toFixed(1).replace(/\.0$/, "");
  return `${rounded} TiB`;
}

export function parseCrushLocation(crushLocation: string): {
  root?: string;
  rack?: string;
  host?: string;
  zone?: string;
} {
  const out: { root?: string; rack?: string; host?: string; zone?: string } = {};
  for (const part of crushLocation.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (!val) continue;
    if (key === "root") out.root = val;
    else if (key === "rack") out.rack = val;
    else if (key === "host") out.host = val;
    else if (key === "zone") out.zone = val;
  }
  return out;
}

export function classifyPgStateTone(state: string): {
  tone: StoragePgTone;
  icon: StatusIconKind;
  color: string;
} {
  const tokens = new Set(
    state
      .toLowerCase()
      .split("+")
      .map((t) => t.trim())
      .filter(Boolean),
  );
  if (
    tokens.has("down") ||
    tokens.has("stale") ||
    tokens.has("backfill_toofull") ||
    tokens.has("inactive") ||
    !tokens.has("active") ||
    (tokens.has("peered") && !tokens.has("active"))
  ) {
    return { tone: "blocked", icon: "error", color: STATUS_COLORS.failed };
  }
  if (
    tokens.has("backfilling") ||
    tokens.has("recovering") ||
    tokens.has("backfill_wait") ||
    tokens.has("recovery_wait") ||
    tokens.has("remapped")
  ) {
    return { tone: "recovering", icon: "working", color: "#38bdf8" };
  }
  if (tokens.has("undersized") || tokens.has("degraded")) {
    return { tone: "degraded", icon: "warning", color: STATUS_COLORS.working };
  }
  return { tone: "clean", icon: "check", color: STATUS_COLORS.newVersion };
}

function classifyUsageThreshold(
  fraction: number,
  ratios: StorageClusterState["ratios"],
): {
  tone: StorageThresholdTone;
  label: "Normal" | "Nearfull" | "Backfillfull" | "Full";
  icon: StatusIconKind;
  color: string;
  barColor: string;
} {
  if (fraction >= ratios.full) {
    return {
      tone: "full",
      label: "Full",
      icon: "error",
      color: STATUS_COLORS.failed,
      barColor: STATUS_COLORS.failed,
    };
  }
  if (fraction >= ratios.backfillfull) {
    return {
      tone: "backfillfull",
      label: "Backfillfull",
      icon: "error",
      color: "#f97316",
      barColor: "#f97316",
    };
  }
  if (fraction >= ratios.nearfull) {
    return {
      tone: "nearfull",
      label: "Nearfull",
      icon: "warning",
      color: STATUS_COLORS.working,
      barColor: STATUS_COLORS.working,
    };
  }
  return {
    tone: "ok",
    label: "Normal",
    icon: "check",
    color: STATUS_COLORS.newVersion,
    barColor: "#38bdf8",
  };
}

function classifyDiskHealth(health: DiskState["health"]): {
  label: string;
  icon: StatusIconKind;
  color: string;
} {
  switch (health) {
    case "ok":
      return { label: "OK", icon: "check", color: STATUS_COLORS.newVersion };
    case "failed":
      return { label: "Failed", icon: "error", color: STATUS_COLORS.failed };
    case "removed":
      return { label: "Removed", icon: "cordon", color: "#94a3b8" };
    case "new":
      return { label: "New", icon: "info", color: "#38bdf8" };
  }
}

export function summarizeStorage(
  snapshot: ClusterSnapshot,
): StorageSummaryViewModel | null {
  const storage = snapshot.storage;
  if (!storage) return null;

  const nodeNameById = new Map<Id, string>();
  for (const node of snapshot.nodes) {
    nodeNameById.set(node.id, node.name);
  }
  for (const srv of snapshot.datacenter.servers) {
    if (!nodeNameById.has(srv.id)) {
      nodeNameById.set(srv.id, srv.name ?? srv.id);
    }
  }

  const diskLayoutById = new Map<Id, DiskLayout>();
  for (const dl of snapshot.datacenter.disks ?? []) {
    diskLayoutById.set(dl.id, dl);
  }

  const diskStateById = new Map<Id, DiskState>();
  const diskStateByOsdId = new Map<number, DiskState>();
  for (const ds of storage.disks) {
    diskStateById.set(ds.id, ds);
    if (ds.osdId !== undefined) {
      diskStateByOsdId.set(ds.osdId, ds);
    }
  }

  let healthIcon: StatusIconKind = "check";
  let healthColor: string = STATUS_COLORS.newVersion;
  if (storage.health === "HEALTH_ERR") {
    healthIcon = "error";
    healthColor = STATUS_COLORS.failed;
  } else if (storage.health === "HEALTH_WARN") {
    healthIcon = "warning";
    healthColor = STATUS_COLORS.working;
  }

  const checks: StorageHealthCheckViewModel[] = [...storage.checks]
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)) // byte order, as Ceph prints them
    .map((c) => {
      const isErr = c.severity === "HEALTH_ERR";
      return {
        code: c.code,
        severity: c.severity,
        severityTag: isErr ? "ERR" : "WRN",
        icon: isErr ? "error" : "warning",
        color: isErr ? STATUS_COLORS.failed : STATUS_COLORS.working,
        summary: c.summary,
        detail: c.detail ? [...c.detail] : [],
      };
    });

  const flags = storage.flags.filter((f) => f.trim().length > 0);
  const bucketFlags: StorageBucketFlagViewModel[] = (storage.bucketFlags ?? [])
    .filter((bf) => bf.flags.length > 0)
    .map((bf) => ({ bucket: bf.bucket, flags: [...bf.flags] }));

  // Monitors
  const monitors: StorageMonitorViewModel[] = storage.monitors.map((m) => ({
    name: m.name,
    nodeId: m.nodeId,
    nodeName: nodeNameById.get(m.nodeId) ?? m.nodeId,
    inQuorum: m.inQuorum,
    statusLabel: m.inQuorum ? "In quorum" : "Down",
    statusIcon: m.inQuorum ? "check" : "error",
    statusColor: m.inQuorum ? STATUS_COLORS.newVersion : STATUS_COLORS.failed,
  }));
  const monitorsTotal = monitors.length;
  const inQuorumMons = monitors.filter((m) => m.inQuorum);
  const monitorsInQuorum = inQuorumMons.length;
  const majority = Math.floor(monitorsTotal / 2) + 1;
  let monitorsQuorumTone: StorageSummaryViewModel["monitorsQuorumTone"] = "ok";
  let monitorsQuorumIcon: StatusIconKind = "check";
  let monitorsQuorumColor: string = STATUS_COLORS.newVersion;
  if (monitorsTotal > 0 && monitorsInQuorum < majority) {
    monitorsQuorumTone = "error";
    monitorsQuorumIcon = "error";
    monitorsQuorumColor = STATUS_COLORS.failed;
  } else if (monitorsInQuorum < monitorsTotal) {
    monitorsQuorumTone = "warning";
    monitorsQuorumIcon = "warning";
    monitorsQuorumColor = STATUS_COLORS.working;
  }
  const quorumNames = inQuorumMons.map((m) => m.name).join(",");
  const monitorsSummaryText =
    monitorsTotal === 0
      ? "0 daemons"
      : `${monitorsTotal} daemon${monitorsTotal === 1 ? "" : "s"}, quorum ${quorumNames || "none"}`;

  // Cluster usage & dynamic ratios
  const totalTiB = Math.max(0, storage.usage.totalTiB);
  const usedTiB = Math.max(0, storage.usage.usedTiB);
  const usedFraction = totalTiB > 0 ? clamp01(usedTiB / totalTiB) : 0;
  const usedPct = Math.round(usedFraction * 1000) / 10;
  const ratios = {
    nearfull: clamp01(storage.ratios.nearfull),
    backfillfull: clamp01(storage.ratios.backfillfull),
    full: clamp01(storage.ratios.full),
  };
  const usageThreshold = classifyUsageThreshold(usedFraction, ratios);
  const usage: StorageUsageViewModel = {
    usedTiB,
    totalTiB,
    usedFraction,
    usedPct,
    usedText: `${formatStorageTiB(usedTiB)} / ${formatStorageTiB(totalTiB)}`,
    pctText: `${usedPct.toFixed(1).replace(/\.0$/, "")}%`,
    ratios,
    nearfullPct: Math.round(ratios.nearfull * 100),
    backfillfullPct: Math.round(ratios.backfillfull * 100),
    fullPct: Math.round(ratios.full * 100),
    thresholdStatus: usageThreshold.tone,
    thresholdLabel: usageThreshold.label,
    thresholdIcon: usageThreshold.icon,
    thresholdColor: usageThreshold.color,
    barColor: usageThreshold.barColor,
  };

  // PG states (descending by count, preserving exact state strings)
  const pgCountSum = storage.pgStates.reduce((sum, s) => sum + Math.max(0, s.count), 0);
  const pgTotal = storage.pgTotal > 0 ? storage.pgTotal : pgCountSum;
  const pgStates: StoragePgStateViewModel[] = [...storage.pgStates]
    .filter((s) => s.count > 0)
    .sort((a, b) => b.count - a.count || a.state.localeCompare(b.state))
    .map((s) => {
      const toneInfo = classifyPgStateTone(s.state);
      const pct = pgTotal > 0 ? Math.round((s.count / pgTotal) * 1000) / 10 : 0;
      return {
        state: s.state,
        count: s.count,
        pct,
        tone: toneInfo.tone,
        icon: toneInfo.icon,
        color: toneInfo.color,
      };
    });

  let degradedObjects: StorageDegradedObjectsViewModel | undefined;
  if (storage.degradedObjects && storage.degradedObjects.degraded > 0) {
    const degraded = Math.max(0, storage.degradedObjects.degraded);
    const total = Math.max(degraded, storage.degradedObjects.total);
    const pct = total > 0 ? (degraded / total) * 100 : 0;
    degradedObjects = {
      degraded,
      total,
      pct,
      text: `${degraded}/${total} objects degraded (${pct.toFixed(3)}%)`,
    };
  }

  // Recovery throughput & flows
  let recovery: StorageRecoveryViewModel | undefined;
  if (storage.recovery) {
    const bytesPerSec = Math.max(0, storage.recovery.bytesPerSec);
    const objectsPerSec = Math.max(0, storage.recovery.objectsPerSec);
    const flows: StorageRecoveryFlowViewModel[] = storage.recovery.flows.map((f) => ({
      fromNodeId: f.fromNodeId,
      fromNodeName: nodeNameById.get(f.fromNodeId) ?? f.fromNodeId,
      toNodeId: f.toNodeId,
      toNodeName: nodeNameById.get(f.toNodeId) ?? f.toNodeId,
      pgs: Math.max(0, f.pgs),
    }));
    const flowCount = flows.length;
    const flowPgsTotal = flows.reduce((sum, f) => sum + f.pgs, 0);
    if (bytesPerSec > 0 || objectsPerSec > 0 || flowCount > 0) {
      recovery = {
        bytesPerSec,
        objectsPerSec,
        rateText: formatBytesPerSec(bytesPerSec),
        objectsText: `${Math.round(objectsPerSec)} object${Math.round(objectsPerSec) === 1 ? "" : "s"}/s`,
        flowCount,
        flowPgsTotal,
        flows,
      };
    }
  }

  // OSDs + mapped disks
  const matchedDiskIds = new Set<Id>();
  let osdUpCount = 0;
  let osdInCount = 0;
  let osdDownCount = 0;
  let osdOutCount = 0;
  let osdDestroyedCount = 0;

  const osds: StorageOsdRowViewModel[] = [...storage.osds]
    .sort((a, b) => a.id - b.id)
    .map((osd) => {
      if (osd.up) osdUpCount++;
      else osdDownCount++;
      if (osd.in) osdInCount++;
      else osdOutCount++;
      if (osd.status === "destroyed") osdDestroyedCount++;

      const parsed = parseCrushLocation(osd.crushLocation);
      const nodeName = nodeNameById.get(osd.nodeId) ?? osd.nodeId;
      const host = parsed.host ?? nodeName;

      const diskState =
        (osd.diskId ? diskStateById.get(osd.diskId) : undefined) ?? diskStateByOsdId.get(osd.id);
      if (diskState) {
        matchedDiskIds.add(diskState.id);
      }
      const resolvedDiskId = diskState?.id ?? osd.diskId;
      const diskLayout = resolvedDiskId ? diskLayoutById.get(resolvedDiskId) : undefined;
      const diskHealthInfo = diskState ? classifyDiskHealth(diskState.health) : undefined;

      const osdUsedFraction = clamp01(osd.usedFraction);
      const osdUsedPct = Math.round(osdUsedFraction * 100);
      const osdThreshold = classifyUsageThreshold(osdUsedFraction, ratios);

      let statusIcon: StatusIconKind = "check";
      let statusColor: string = STATUS_COLORS.newVersion;
      if (osd.status === "destroyed") {
        statusIcon = "cordon";
        statusColor = "#94a3b8";
      } else if (!osd.up || osd.status === "down") {
        statusIcon = "error";
        statusColor = STATUS_COLORS.failed;
      } else if (!osd.in) {
        statusIcon = "warning";
        statusColor = STATUS_COLORS.working;
      }

      return {
        id: osd.id,
        label: `osd.${osd.id}`,
        nodeId: osd.nodeId,
        nodeName,
        rack: parsed.rack ?? parsed.zone,
        host,
        crushLocation: osd.crushLocation,
        up: osd.up,
        in: osd.in,
        status: osd.status,
        statusIcon,
        statusColor,
        inOutLabel: osd.in ? "in" : "out",
        usedFraction: osdUsedFraction,
        usedPct: osdUsedPct,
        usedPctText: `${osdUsedPct}%`,
        usedTone: osdThreshold.tone,
        usedColor: osdThreshold.barColor,
        pgCount: osd.pgCount,
        diskId: resolvedDiskId,
        diskBay: diskLayout?.bay,
        diskModel: diskLayout?.model,
        diskHealth: diskState?.health,
        diskHealthLabel: diskHealthInfo?.label,
        diskHealthIcon: diskHealthInfo?.icon,
        diskHealthColor: diskHealthInfo?.color,
      };
    });

  const unassignedDisks: StorageUnassignedDiskViewModel[] = [];
  for (const ds of storage.disks) {
    if (matchedDiskIds.has(ds.id)) continue;
    const layout = diskLayoutById.get(ds.id);
    const info = classifyDiskHealth(ds.health);
    unassignedDisks.push({
      id: ds.id,
      serverId: layout?.serverId,
      serverName: layout ? nodeNameById.get(layout.serverId) ?? layout.serverId : undefined,
      bay: layout?.bay,
      model: layout?.model,
      health: ds.health,
      healthLabel: info.label,
      healthIcon: info.icon,
      healthColor: info.color,
    });
  }

  const osdTotal = osds.length;
  const osdSummaryText = `${osdTotal} osds: ${osdUpCount} up, ${osdInCount} in`;

  return {
    name: storage.name,
    health: storage.health,
    healthIcon,
    healthColor,
    failureDomain: storage.failureDomain,
    replicas: { ...storage.replicas },
    replicasLabel: `size ${storage.replicas.size} / min_size ${storage.replicas.minSize}`,
    checks,
    flags,
    bucketFlags,
    monitors,
    monitorsSummaryText,
    monitorsInQuorum,
    monitorsTotal,
    monitorsQuorumTone,
    monitorsQuorumIcon,
    monitorsQuorumColor,
    usage,
    pgTotal,
    pgStates,
    degradedObjects,
    recovery,
    osdTotal,
    osdUpCount,
    osdInCount,
    osdDownCount,
    osdOutCount,
    osdDestroyedCount,
    osdSummaryText,
    osds,
    unassignedDisks,
  };
}

// ---------------------------------------------------------------------------
// Self-Healing & Physical Hypervisor Host States (snapshot.selfHealing / hostStates)
// ---------------------------------------------------------------------------

function formatCapacityNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function classifySelfHealingState(sh: SelfHealingState): {
  label: string;
  tone: SelfHealingSystemViewModel["stateTone"];
  icon: StatusIconKind;
  color: string;
} {
  switch (sh.state) {
    case "idle":
      return { label: "Idle", tone: "ok", icon: "check", color: STATUS_COLORS.newVersion };
    case "scanning":
      return { label: "Scanning", tone: "active", icon: "working", color: "#38bdf8" };
    case "repairing":
      return { label: "Repairing", tone: "active", icon: "working", color: STATUS_COLORS.working };
    case "meltdown":
      return { label: "Meltdown", tone: "meltdown", icon: "error", color: STATUS_COLORS.failed };
    case "blocked":
      return { label: "Blocked", tone: "blocked", icon: "lock", color: STATUS_COLORS.cordoned };
    case "disabled":
      return { label: "Disabled", tone: "disabled", icon: "pause", color: "#94a3b8" };
  }
}

function classifyHostState(host: HostState): {
  powerLabel: HostRowViewModel["powerLabel"];
  tone: HostRowViewModel["statusTone"];
  icon: StatusIconKind;
  color: string;
} {
  const hasActivity = Boolean(host.activity?.trim());
  if (host.power === "faulted" || host.healthLed === "red") {
    return {
      powerLabel: host.power === "off" ? "Off" : host.power === "post" ? "POST" : "Faulted",
      tone: "error",
      icon: "error",
      color: STATUS_COLORS.failed,
    };
  }
  if (host.power === "off") {
    return {
      powerLabel: "Off",
      tone: "off",
      icon: "power",
      color: STATUS_COLORS.failed,
    };
  }
  if (host.power === "post") {
    return {
      powerLabel: "POST",
      tone: "warning",
      icon: "working",
      color: STATUS_COLORS.working,
    };
  }
  if (host.healthLed === "amber" || hasActivity) {
    return {
      powerLabel: "On",
      tone: "warning",
      icon: hasActivity ? "working" : "warning",
      color: STATUS_COLORS.working,
    };
  }
  return {
    powerLabel: "On",
    tone: "ok",
    icon: "check",
    color: STATUS_COLORS.newVersion,
  };
}

function classifyCapacityTone(
  freePct: number,
  hasPending: boolean,
): { tone: "ok" | "warning" | "error"; barColor: string } {
  if (freePct <= 10 || hasPending) {
    return { tone: "error", barColor: STATUS_COLORS.failed };
  }
  if (freePct < 35) {
    return { tone: "warning", barColor: STATUS_COLORS.working };
  }
  return { tone: "ok", barColor: "#38bdf8" };
}

export function summarizeSelfHealing(
  snapshot: ClusterSnapshot,
): SelfHealingSummaryViewModel | null {
  const hasSelfHealing = snapshot.selfHealing !== undefined;
  const hasHostStates = Boolean(snapshot.hostStates && snapshot.hostStates.length > 0);
  if (!hasSelfHealing && !hasHostStates) return null;

  const nodeVocab = snapshot.vocabulary.node || "Node";
  const hostVocab = snapshot.vocabulary.host || "Host";
  const instanceVocab = snapshot.vocabulary.workloadInstance || "Instance";

  // 1. Automatic repair system state
  let system: SelfHealingSystemViewModel | undefined;
  if (snapshot.selfHealing) {
    const sh = snapshot.selfHealing;
    const classified = classifySelfHealingState(sh);
    const hasRatio = sh.unhealthy !== undefined && sh.total !== undefined && sh.total > 0;
    const unhealthy = hasRatio ? Math.max(0, Math.round(sh.unhealthy!)) : undefined;
    const total = hasRatio ? Math.max(1, Math.round(sh.total!)) : undefined;
    const unhealthyPct =
      unhealthy !== undefined && total !== undefined
        ? Math.round(clamp01(unhealthy / total) * 100)
        : undefined;
    const ratioText =
      unhealthy !== undefined && total !== undefined && unhealthyPct !== undefined
        ? `${unhealthy} / ${total} unhealthy (${unhealthyPct}%)`
        : undefined;

    system = {
      name: sh.name,
      enabled: sh.enabled,
      enabledLabel: sh.enabled ? "Enabled" : "Disabled",
      state: sh.state,
      stateLabel: classified.label,
      stateTone: classified.tone,
      stateIcon: classified.icon,
      stateColor: classified.color,
      unhealthy,
      total,
      unhealthyPct,
      ratioText,
      detail: sh.detail?.trim() || undefined,
    };
  }

  // 2. Physical hypervisor hosts
  const joinedNodes = snapshot.nodes.filter(isJoinedNode);
  const serverById = new Map(snapshot.datacenter.servers.map((s) => [s.id, s]));
  const vmCountsByHost = new Map<Id, { total: number; unhealthy: number }>();
  for (const node of joinedNodes) {
    if (!node.hostServerId) continue;
    let entry = vmCountsByHost.get(node.hostServerId);
    if (!entry) {
      entry = { total: 0, unhealthy: 0 };
      vmCountsByHost.set(node.hostServerId, entry);
    }
    entry.total++;
    const isNodeDown =
      node.lifecycle === "failed" ||
      node.lifecycle === "not-ready" ||
      node.power === "off" ||
      node.power === "faulted" ||
      Boolean(node.unreachable);
    if (isNodeDown) {
      entry.unhealthy++;
    }
  }

  let hostsOnCount = 0;
  let hostsFaultedCount = 0;
  let hostsOffCount = 0;
  let hostsWithActivityCount = 0;
  const hosts: HostRowViewModel[] = (snapshot.hostStates ?? []).map((host) => {
    const layout = serverById.get(host.serverId);
    const classified = classifyHostState(host);
    const vmCounts = vmCountsByHost.get(host.serverId) ?? { total: 0, unhealthy: 0 };
    const activity = host.activity?.trim() || undefined;
    if (host.power === "on" && host.healthLed !== "red") hostsOnCount++;
    else if (host.power === "off") hostsOffCount++;
    else hostsFaultedCount++;
    if (activity) hostsWithActivityCount++;

    return {
      serverId: host.serverId,
      name: layout?.name ?? host.serverId,
      zone: layout?.zone,
      model: layout?.model,
      power: host.power,
      powerLabel: classified.powerLabel,
      healthLed: host.healthLed,
      ledColor: getHealthLedColor(host.healthLed),
      statusTone: classified.tone,
      statusIcon: classified.icon,
      statusColor: classified.color,
      activity,
      vmCount: vmCounts.total,
      unhealthyVmCount: vmCounts.unhealthy,
    };
  });

  // 3. Compute / worker nodes health & memory/CPU capacity
  const workerNodes = joinedNodes.filter((n) => n.role === "worker");
  const usesMemoryGiB = workerNodes.some(
    (n) => n.capacityMemoryGiB !== undefined && n.capacityMemoryGiB > 0,
  );
  const workerUnit: "GiB" | "units" = usesMemoryGiB ? "GiB" : "units";
  const hasAnyPendingPods = snapshot.pods.some((p) => p.phase === "pending");

  const podStatsByNode = new Map<Id, { active: number; suspect: number; crashed: number }>();
  for (const pod of snapshot.pods) {
    if (!pod.nodeId || pod.phase === "pending") continue;
    let stat = podStatsByNode.get(pod.nodeId);
    if (!stat) {
      stat = { active: 0, suspect: 0, crashed: 0 };
      podStatsByNode.set(pod.nodeId, stat);
    }
    if (pod.suspect) {
      stat.suspect++;
    } else if (pod.phase === "crashed") {
      stat.crashed++;
    } else {
      stat.active++;
    }
  }

  let workerHealthyCount = 0;
  let workerUnhealthyCount = 0;
  let workerEmptyHealthyCount = 0;
  let fleetCap = 0;
  let fleetAlloc = 0;

  const zoneBuckets = new Map<
    string,
    { totalNodes: number; healthyNodes: number; cap: number; alloc: number }
  >();

  const workers: SelfHealWorkerNodeViewModel[] = workerNodes.map((node) => {
    const isFailed =
      node.lifecycle === "failed" ||
      node.lifecycle === "not-ready" ||
      node.power === "off" ||
      node.power === "faulted" ||
      Boolean(node.unreachable);
    const isHealthy = !isFailed && node.lifecycle === "ready";
    const isAvailableForCapacity = isHealthy && node.schedulable;

    if (isHealthy) workerHealthyCount++;
    else if (isFailed) workerUnhealthyCount++;

    const cap = usesMemoryGiB ? Math.max(0, node.capacityMemoryGiB ?? 0) : Math.max(0, node.capacityCpu);
    const alloc = usesMemoryGiB
      ? Math.max(0, node.allocatedMemoryGiB ?? 0)
      : Math.max(0, node.allocatedCpu);
    const free = isAvailableForCapacity ? Math.max(0, cap - alloc) : 0;
    const usedPct = cap > 0 && isAvailableForCapacity ? Math.round(clamp01(alloc / cap) * 100) : 0;
    const freePct = cap > 0 && isAvailableForCapacity ? Math.max(0, 100 - usedPct) : 0;

    if (isAvailableForCapacity) {
      fleetCap += cap;
      fleetAlloc += alloc;
    }

    if (node.zone) {
      let zb = zoneBuckets.get(node.zone);
      if (!zb) {
        zb = { totalNodes: 0, healthyNodes: 0, cap: 0, alloc: 0 };
        zoneBuckets.set(node.zone, zb);
      }
      zb.totalNodes++;
      if (isHealthy) zb.healthyNodes++;
      if (isAvailableForCapacity) {
        zb.cap += cap;
        zb.alloc += alloc;
      }
    }

    const podStat = podStatsByNode.get(node.id) ?? { active: 0, suspect: 0, crashed: 0 };
    const totalInstancesOnNode = podStat.active + podStat.crashed;
    const isEmptyHealthy = isAvailableForCapacity && totalInstancesOnNode === 0 && podStat.suspect === 0;
    if (isEmptyHealthy) workerEmptyHealthyCount++;

    let stateTone: SelfHealWorkerNodeViewModel["stateTone"] = "ok";
    let stateIcon: StatusIconKind = "check";
    let stateColor: string = STATUS_COLORS.newVersion;
    let stateLabel = "Ready";

    if (isFailed) {
      stateTone = "error";
      stateIcon = "error";
      stateColor = STATUS_COLORS.failed;
      stateLabel = node.lifecycle === "not-ready" ? "Not Ready" : "Failed";
    } else if (node.lifecycle !== "ready") {
      stateTone = "active";
      stateIcon = getNodeLifecycleIcon(node.lifecycle, false);
      stateColor = node.lifecycle === "cordoned" ? STATUS_COLORS.cordoned : STATUS_COLORS.working;
      stateLabel = describeNodeLifecycle(
        node.lifecycle,
        false,
        snapshot.vocabulary,
        Boolean(node.activity?.trim()),
      );
    } else if (!node.schedulable) {
      stateTone = "active";
      stateIcon = "cordon";
      stateColor = STATUS_COLORS.cordoned;
      stateLabel = "Cordoned";
    }

    const progressPct =
      node.progress !== undefined &&
      (node.lifecycle === "updating" ||
        node.lifecycle === "post" ||
        node.lifecycle === "draining" ||
        node.lifecycle === "stopping" ||
        node.lifecycle === "recreating" ||
        node.lifecycle === "starting")
        ? Math.round(clamp01(node.progress) * 100)
        : undefined;

    const unitSuffix = workerUnit === "GiB" ? " GiB" : "";
    const capacityText = isAvailableForCapacity
      ? `${formatCapacityNumber(alloc)}/${formatCapacityNumber(cap)}${unitSuffix}`
      : "offline";
    const freeText = isAvailableForCapacity
      ? `${formatCapacityNumber(free)}${unitSuffix} free`
      : "unavailable";
    const barColor = !isAvailableForCapacity
      ? STATUS_COLORS.off
      : usedPct >= 90
        ? STATUS_COLORS.failed
        : usedPct >= 70
          ? STATUS_COLORS.working
          : "#38bdf8";

    const hostLayout = node.hostServerId ? serverById.get(node.hostServerId) : undefined;

    return {
      id: node.id,
      name: node.name,
      zone: node.zone,
      hostName: hostLayout?.name ?? node.hostServerId,
      lifecycle: node.lifecycle,
      stateLabel,
      stateTone,
      stateIcon,
      stateColor,
      ledColor: getHealthLedColor(node.healthLed),
      activity: node.activity?.trim() || undefined,
      progressPct,
      instanceCount: totalInstancesOnNode,
      suspectInstanceCount: podStat.suspect,
      crashedInstanceCount: podStat.crashed,
      isEmptyHealthy,
      isAvailableForCapacity,
      capacity: cap,
      allocated: alloc,
      free,
      usedPct,
      freePct,
      unit: workerUnit,
      capacityText,
      freeText,
      barColor,
    };
  });

  const fleetFree = Math.max(0, fleetCap - fleetAlloc);
  const fleetUsedPct = fleetCap > 0 ? Math.round(clamp01(fleetAlloc / fleetCap) * 100) : 0;
  const fleetFreePct = fleetCap > 0 ? Math.max(0, 100 - fleetUsedPct) : 0;
  const fleetCapClass = classifyCapacityTone(fleetFreePct, hasAnyPendingPods);
  const unitSuffix = workerUnit === "GiB" ? " GiB" : "";
  const fleetFreeText =
    fleetCap > 0
      ? `${fleetFreePct}% free (${formatCapacityNumber(fleetFree)}/${formatCapacityNumber(fleetCap)}${unitSuffix})`
      : "No capacity";

  const zones: SelfHealZoneCapacityViewModel[] = [...zoneBuckets.entries()].map(([zone, zb]) => {
    const zFree = Math.max(0, zb.cap - zb.alloc);
    const zUsedPct = zb.cap > 0 ? Math.round(clamp01(zb.alloc / zb.cap) * 100) : 0;
    const zFreePct = zb.cap > 0 ? Math.max(0, 100 - zUsedPct) : 0;
    const zTone =
      zb.healthyNodes === 0
        ? { tone: "error" as const, barColor: STATUS_COLORS.failed }
        : classifyCapacityTone(zFreePct, false);
    return {
      zone,
      totalNodes: zb.totalNodes,
      healthyNodes: zb.healthyNodes,
      used: zb.alloc,
      capacity: zb.cap,
      free: zFree,
      freePct: zFreePct,
      usedPct: zUsedPct,
      unit: workerUnit,
      freeText: zb.healthyNodes === 0 ? "offline" : `${zFreePct}% free`,
      tone: zTone.tone,
      barColor: zTone.barColor,
    };
  });

  // 4. Non-worker nodes currently unhealthy (e.g. control-plane / infra VMs on a dead host or AZ)
  const unhealthyOtherNodes: SelfHealOtherNodeIssueViewModel[] = [];
  for (const node of joinedNodes) {
    if (node.role === "worker") continue;
    const isDown =
      node.lifecycle === "failed" ||
      node.lifecycle === "not-ready" ||
      node.power === "off" ||
      node.power === "faulted" ||
      Boolean(node.unreachable);
    if (!isDown) continue;
    unhealthyOtherNodes.push({
      id: node.id,
      name: node.name,
      zone: node.zone,
      stateLabel: node.lifecycle === "not-ready" ? "Not Ready" : "Failed",
      activity: node.activity?.trim() || undefined,
    });
  }

  const alerts = summarizeAlerts(snapshot);

  // Overall panel header badge
  let overallLabel = system ? system.stateLabel : "Healthy";
  let overallIcon: StatusIconKind = system ? system.stateIcon : "check";
  let overallColor: string = system ? system.stateColor : STATUS_COLORS.newVersion;
  let overallTone: SelfHealingSummaryViewModel["overallTone"] = "ok";

  if (system) {
    if (system.stateTone === "meltdown") overallTone = "error";
    else if (system.stateTone === "blocked") overallTone = "warning";
    else if (system.stateTone === "active") overallTone = "active";
    else if (system.stateTone === "disabled") overallTone = "disabled";
    else overallTone = "ok";
  } else if (hostsFaultedCount > 0 || hostsOffCount > 0) {
    overallLabel = `${hostsFaultedCount + hostsOffCount} Faulted`;
    overallIcon = "error";
    overallColor = STATUS_COLORS.failed;
    overallTone = "error";
  } else if (hostsWithActivityCount > 0) {
    overallLabel = "Recovering";
    overallIcon = "working";
    overallColor = STATUS_COLORS.working;
    overallTone = "active";
  }

  return {
    panelTitle: system ? "Self-Healing" : pluralize(hostVocab),
    system,
    overallLabel,
    overallIcon,
    overallColor,
    overallTone,
    hosts,
    hostsTotal: hosts.length,
    hostsOnCount,
    hostsFaultedCount,
    hostsOffCount,
    hostsWithActivityCount,
    workers,
    workerTotal: workers.length,
    workerHealthyCount,
    workerUnhealthyCount,
    workerEmptyHealthyCount,
    workerUnit,
    fleetFreePct,
    fleetUsedPct,
    fleetFreeText,
    fleetCapacityTone: fleetCapClass.tone,
    zones,
    unhealthyOtherNodes,
    alerts,
    nodeVocab,
    hostVocab,
    instanceVocab,
  };
}

// ---------------------------------------------------------------------------
// Capacity & Scheduling (snapshot.capacity, node usedCpu/pressure, workload resources/hpa)
// ---------------------------------------------------------------------------

export function formatCpuQuantity(cores: number): string {
  if (!Number.isFinite(cores) || cores <= 0) return "0";
  if (cores < 1) {
    return `${Math.round(cores * 1000)}m`;
  }
  const rounded = Math.round(cores * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatMemoryQuantityGiB(gib: number): string {
  if (!Number.isFinite(gib) || gib <= 0) return "0";
  if (gib < 1) {
    return `${Math.round(gib * 1024)}Mi`;
  }
  const rounded = Math.round(gib * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}Gi` : `${rounded.toFixed(1)}Gi`;
}

/**
 * Produces a concise summary for long scheduling failure strings (e.g. Kubernetes FitError
 * histograms) in narrow compact cards while preserving short reasons verbatim.
 */
export function summarizePendingReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed.length <= 42) return trimmed;

  const availIdx = trimmed.indexOf("nodes are available:");
  if (availIdx >= 0) {
    const preIdx = trimmed.indexOf("preemption:");
    const body = trimmed.slice(
      availIdx + "nodes are available:".length,
      preIdx >= 0 ? preIdx : trimmed.length,
    );
    const hasCpu = /Insufficient cpu/i.test(body);
    const hasMem = /Insufficient memory/i.test(body);
    const hasPods = /Too many pods/i.test(body);
    const hasUnsched = /were unschedulable/i.test(body);
    const hasTaint = /untolerated taint/i.test(body);

    const parts: string[] = [];
    if (hasCpu && hasMem) {
      parts.push("Insufficient cpu & memory");
    } else if (hasCpu) {
      parts.push("Insufficient cpu");
    } else if (hasMem) {
      parts.push("Insufficient memory");
    }
    if (hasPods) parts.push("Too many pods");
    if (hasUnsched && parts.length === 0) parts.push("nodes unschedulable");
    if (hasTaint && parts.length === 0) parts.push("untolerated taint(s)");
    if (parts.length > 0) {
      return parts.join(", ");
    }
  }

  return `${trimmed.slice(0, 39).trimEnd()}…`;
}

function formatResourceRecord(record: Record<string, string> | undefined): string | undefined {
  if (!record) return undefined;
  const entries = Object.entries(record).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return undefined;
  return entries.map(([k, v]) => `${k}=${v}`).join(", ");
}

function formatPriorityValue(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Math.trunc(value).toLocaleString("en-US");
}

function classifyPercentTone(pct: number): CapacityTone {
  if (pct >= 90) return "error";
  if (pct >= 75) return "warning";
  return "ok";
}

export function hasCapacityData(snapshot: ClusterSnapshot): boolean {
  if (snapshot.capacity !== undefined) return true;
  if (
    snapshot.nodes.some(
      (n) =>
        isJoinedNode(n) &&
        (n.usedCpu !== undefined ||
          n.usedMemoryGiB !== undefined ||
          (n.pressure !== undefined && n.pressure.length > 0)),
    )
  ) {
    return true;
  }
  if (snapshot.workloads.some((w) => w.resources !== undefined || w.hpa !== undefined)) {
    return true;
  }
  return false;
}

export function summarizeCapacity(snapshot: ClusterSnapshot): CapacitySummaryViewModel | null {
  if (!hasCapacityData(snapshot)) return null;

  const joinedNodes = snapshot.nodes.filter(isJoinedNode);
  const nodeNameById = new Map<Id, string>();
  for (const node of joinedNodes) {
    nodeNameById.set(node.id, node.name);
  }
  for (const srv of snapshot.datacenter.servers) {
    if (!nodeNameById.has(srv.id)) {
      nodeNameById.set(srv.id, srv.name ?? srv.id);
    }
  }

  const workloadById = new Map<Id, WorkloadState>();
  for (const w of snapshot.workloads) {
    workloadById.set(w.id, w);
  }

  const podCountByNode = new Map<Id, number>();
  for (const pod of snapshot.pods) {
    if (pod.nodeId && pod.phase !== "pending") {
      podCountByNode.set(pod.nodeId, (podCountByNode.get(pod.nodeId) ?? 0) + 1);
    }
  }

  let pressureNodeCount = 0;
  let notReadyNodeCount = 0;
  let cordonedNodeCount = 0;

  const nodes: CapacityNodeViewModel[] = joinedNodes.map((node) => {
    const pressure = node.pressure ? [...node.pressure] : [];
    const taints = node.taints ? [...node.taints] : [];
    const hasPressure = pressure.length > 0;
    const isNotReady =
      node.lifecycle === "not-ready" ||
      node.lifecycle === "failed" ||
      node.readyCondition === "False" ||
      node.readyCondition === "Unknown";
    const isDraining = node.lifecycle === "draining";
    const isCordoned =
      node.lifecycle === "cordoned" || (node.role === "worker" && !node.schedulable);

    if (hasPressure) pressureNodeCount++;
    if (isNotReady) notReadyNodeCount++;
    if (isCordoned || isDraining) cordonedNodeCount++;

    let statusLabel = "Ready";
    let statusTone: CapacityTone = "ok";
    let statusIcon: StatusIconKind = "check";
    let statusColor: string = STATUS_COLORS.newVersion;

    if (isNotReady) {
      statusLabel = node.lifecycle === "failed" ? "Failed" : "NotReady";
      statusTone = "error";
      statusIcon = "error";
      statusColor = STATUS_COLORS.failed;
    } else if (hasPressure) {
      statusLabel = pressure[0]!;
      statusTone = "error";
      statusIcon = "warning";
      statusColor = STATUS_COLORS.failed;
    } else if (isDraining) {
      statusLabel = formatDrainLabel(snapshot.vocabulary.drain);
      statusTone = "warning";
      statusIcon = "evacuate";
      statusColor = STATUS_COLORS.working;
    } else if (isCordoned) {
      statusLabel = "Cordoned";
      statusTone = "warning";
      statusIcon = "cordon";
      statusColor = STATUS_COLORS.cordoned;
    }

    const cpuCap = Math.max(0, node.capacityCpu);
    const cpuReq = Math.max(0, node.allocatedCpu);
    const cpuReqPct = cpuCap > 0 ? Math.max(0, Math.round((cpuReq / cpuCap) * 100)) : 0;
    const cpuUsed = node.usedCpu !== undefined ? Math.max(0, node.usedCpu) : undefined;
    const cpuUsedPct =
      cpuUsed !== undefined && cpuCap > 0 ? Math.max(0, Math.round((cpuUsed / cpuCap) * 100)) : undefined;
    const cpuGapPct = cpuUsedPct !== undefined ? cpuReqPct - cpuUsedPct : undefined;

    const hasMemory = node.capacityMemoryGiB !== undefined && node.capacityMemoryGiB > 0;
    const memCap = hasMemory ? Math.max(0, node.capacityMemoryGiB!) : 0;
    const memReq = hasMemory ? Math.max(0, node.allocatedMemoryGiB ?? 0) : 0;
    const memReqPct = hasMemory && memCap > 0 ? Math.max(0, Math.round((memReq / memCap) * 100)) : 0;
    const memUsed = hasMemory && node.usedMemoryGiB !== undefined ? Math.max(0, node.usedMemoryGiB) : undefined;
    const memUsedPct =
      memUsed !== undefined && memCap > 0 ? Math.max(0, Math.round((memUsed / memCap) * 100)) : undefined;

    return {
      id: node.id,
      name: node.name,
      role: node.role,
      lifecycle: node.lifecycle,
      schedulable: node.schedulable,
      readyCondition: node.readyCondition,
      ledColor: getHealthLedColor(node.healthLed),
      statusLabel,
      statusTone,
      statusIcon,
      statusColor,
      podCount: podCountByNode.get(node.id) ?? 0,
      cpuCapacity: cpuCap,
      cpuRequested: cpuReq,
      cpuUsed,
      cpuReqPct,
      cpuUsedPct,
      cpuReqText: `${formatCpuQuantity(cpuReq)}/${formatCpuQuantity(cpuCap)}`,
      cpuUsedText: cpuUsed !== undefined ? formatCpuQuantity(cpuUsed) : undefined,
      cpuGapPct,
      cpuReqTone: classifyPercentTone(cpuReqPct),
      cpuUsedTone: cpuUsedPct !== undefined ? classifyPercentTone(cpuUsedPct) : undefined,
      hasMemory,
      memCapacityGiB: memCap,
      memRequestedGiB: memReq,
      memUsedGiB: memUsed,
      memReqPct,
      memUsedPct,
      memReqText: hasMemory
        ? `${formatMemoryQuantityGiB(memReq)}/${formatMemoryQuantityGiB(memCap)}`
        : undefined,
      memUsedText: memUsed !== undefined ? formatMemoryQuantityGiB(memUsed) : undefined,
      memReqTone: classifyPercentTone(memReqPct),
      memUsedTone: memUsedPct !== undefined ? classifyPercentTone(memUsedPct) : undefined,
      pressure,
      taints,
    };
  });

  // Sort nodes: workers first (where capacity lives), then control-plane/infra, preserving relative order
  nodes.sort((a, b) => {
    const aRank = a.role === "worker" ? 0 : 1;
    const bRank = b.role === "worker" ? 0 : 1;
    return aRank - bRank;
  });

  // Fleet aggregates across joined workers (or all joined nodes if there are no worker nodes)
  const fleetSource = nodes.some((n) => n.role === "worker")
    ? nodes.filter((n) => n.role === "worker")
    : nodes;
  const workerCount = nodes.filter((n) => n.role === "worker").length;

  let fleetCpuCap = 0;
  let fleetCpuReq = 0;
  let fleetCpuUsedSum = 0;
  let fleetHasCpuUsed = false;
  let fleetMemCapGiB = 0;
  let fleetMemReqGiB = 0;
  let fleetMemUsedSum = 0;
  let fleetHasMemUsed = false;
  let fleetHasMemory = false;

  for (const n of fleetSource) {
    fleetCpuCap += n.cpuCapacity;
    fleetCpuReq += n.cpuRequested;
    if (n.cpuUsed !== undefined) {
      fleetHasCpuUsed = true;
      fleetCpuUsedSum += n.cpuUsed;
    }
    if (n.hasMemory) {
      fleetHasMemory = true;
      fleetMemCapGiB += n.memCapacityGiB;
      fleetMemReqGiB += n.memRequestedGiB;
      if (n.memUsedGiB !== undefined) {
        fleetHasMemUsed = true;
        fleetMemUsedSum += n.memUsedGiB;
      }
    }
  }

  const fleetCpuReqPct =
    fleetCpuCap > 0 ? Math.max(0, Math.round((fleetCpuReq / fleetCpuCap) * 100)) : 0;
  const fleetCpuUsed = fleetHasCpuUsed ? fleetCpuUsedSum : undefined;
  const fleetCpuUsedPct =
    fleetCpuUsed !== undefined && fleetCpuCap > 0
      ? Math.max(0, Math.round((fleetCpuUsed / fleetCpuCap) * 100))
      : undefined;
  const fleetCpuGapPct = fleetCpuUsedPct !== undefined ? fleetCpuReqPct - fleetCpuUsedPct : undefined;
  const hasIdleButFullGap =
    fleetCpuReqPct >= 80 && fleetCpuUsedPct !== undefined && fleetCpuUsedPct <= 40;

  const fleetMemReqPct =
    fleetHasMemory && fleetMemCapGiB > 0
      ? Math.max(0, Math.round((fleetMemReqGiB / fleetMemCapGiB) * 100))
      : 0;
  const fleetMemUsedGiB = fleetHasMemUsed ? fleetMemUsedSum : undefined;
  const fleetMemUsedPct =
    fleetMemUsedGiB !== undefined && fleetMemCapGiB > 0
      ? Math.max(0, Math.round((fleetMemUsedGiB / fleetMemCapGiB) * 100))
      : undefined;

  // Pending Pods
  const pendingPods: CapacityPendingPodViewModel[] = [];
  for (const pod of snapshot.pods) {
    if (pod.phase !== "pending") continue;
    const w = workloadById.get(pod.workloadId);
    const nominatedNodeId = pod.nominatedNodeId || undefined;
    const nominatedNodeName = nominatedNodeId
      ? nodeNameById.get(nominatedNodeId) ?? nominatedNodeId
      : undefined;
    pendingPods.push({
      id: pod.id,
      workloadId: pod.workloadId,
      workloadName: w?.name ?? pod.workloadId,
      namespace: w?.resources?.namespace,
      color: getWorkloadColor(w?.colorIndex ?? 0),
      reason: pod.reason?.trim() || undefined,
      nominatedNodeId,
      nominatedNodeName,
      qosClass: w?.resources?.qosClass,
      priority: w?.resources?.priority,
      priorityClassName: w?.resources?.priorityClassName,
    });
  }

  // HPAs
  const hpas: CapacityHpaViewModel[] = [];
  let limitedHpaCount = 0;
  for (const w of snapshot.workloads) {
    if (!w.hpa) continue;
    const hpa = w.hpa;
    const currentCpuPct =
      hpa.currentCpuUtilizationPercent !== undefined && hpa.currentCpuUtilizationPercent !== null
        ? Math.round(hpa.currentCpuUtilizationPercent)
        : null;
    const targetCpuPct = hpa.targetCpuUtilizationPercent;
    const targetsText =
      currentCpuPct === null
        ? `cpu: <unknown>/${targetCpuPct}%`
        : `cpu: ${currentCpuPct}%/${targetCpuPct}%`;
    const limitedReason = hpa.limitedReason?.trim() || undefined;
    const isLimited = Boolean(limitedReason);
    if (isLimited) limitedHpaCount++;
    const currentReplicas = w.replicas;
    const desiredReplicas = hpa.desiredReplicas ?? w.replicas;
    const fillPct =
      hpa.maxReplicas > 0 ? Math.round(clamp01(currentReplicas / hpa.maxReplicas) * 100) : 0;
    const tone: CapacityTone = isLimited
      ? "warning"
      : currentCpuPct !== null && currentCpuPct > targetCpuPct
        ? "warning"
        : "ok";
    const barColor =
      tone === "warning" ? STATUS_COLORS.working : STATUS_COLORS.newVersion;

    hpas.push({
      workloadId: w.id,
      workloadName: w.name,
      reference: `${w.controller ?? "Deployment"}/${w.name}`,
      namespace: w.resources?.namespace,
      color: getWorkloadColor(w.colorIndex),
      currentReplicas,
      desiredReplicas,
      minReplicas: hpa.minReplicas,
      maxReplicas: hpa.maxReplicas,
      currentCpuPct,
      targetCpuPct,
      targetsText,
      limitedReason,
      isLimited,
      fillPct,
      tone,
      barColor,
    });
  }

  // Failed (Evicted) Pods
  const failedPods: CapacityFailedPodViewModel[] = (snapshot.capacity?.failedPods ?? []).map(
    (fp) => ({
      id: fp.id,
      name: fp.name,
      namespace: fp.namespace,
      workloadId: fp.workloadId,
      nodeId: fp.nodeId,
      nodeName: nodeNameById.get(fp.nodeId) ?? fp.nodeId,
      reason: fp.reason,
      message: fp.message,
      atSimSeconds: fp.atSimSeconds,
      ageText: formatDurationSince(Math.max(0, snapshot.simSeconds - fp.atSimSeconds)),
    }),
  );

  // Quotas
  let exceededQuotaCount = 0;
  const quotas: CapacityQuotaViewModel[] = (snapshot.capacity?.quotas ?? []).map((q) => {
    const keys = Array.from(new Set([...Object.keys(q.hard), ...Object.keys(q.used)])).sort();
    let anyExceeded = false;
    let anyHigh = false;
    const resources: CapacityQuotaResourceViewModel[] = keys.map((res) => {
      const hard = q.hard[res] ?? "—";
      const used = q.used[res] ?? "0";
      const frac = Number.isFinite(q.usedFraction[res]) ? Math.max(0, q.usedFraction[res]!) : 0;
      const usedPct = Math.round(frac * 100);
      let tone: CapacityTone = "ok";
      let barColor = "#38bdf8";
      if (frac >= 1) {
        tone = "error";
        barColor = STATUS_COLORS.failed;
        anyExceeded = true;
      } else if (frac >= 0.85) {
        tone = "warning";
        barColor = STATUS_COLORS.working;
        anyHigh = true;
      }
      return {
        resource: res,
        used,
        hard,
        usedFraction: frac,
        usedPct,
        tone,
        barColor,
      };
    });
    if (anyExceeded) exceededQuotaCount++;
    return {
      namespace: q.namespace,
      name: q.name,
      resources,
      anyExceeded,
      anyHigh,
    };
  });

  // LimitRanges
  const limitRanges: CapacityLimitRangeViewModel[] = (snapshot.capacity?.limitRanges ?? []).map(
    (lr) => ({
      namespace: lr.namespace,
      name: lr.name,
      defaultRequestText: formatResourceRecord(lr.defaultRequest),
      defaultLimitText: formatResourceRecord(lr.default),
    }),
  );

  // PriorityClasses (highest value first)
  const priorityClasses: CapacityPriorityClassViewModel[] = [
    ...(snapshot.capacity?.priorityClasses ?? []),
  ]
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
    .map((pc) => ({
      name: pc.name,
      value: pc.value,
      valueText: formatPriorityValue(pc.value),
      globalDefault: Boolean(pc.globalDefault),
      preemptionPolicy: pc.preemptionPolicy ?? "PreemptLowerPriority",
      builtIn: Boolean(pc.builtIn),
    }));

  // Join Tokens
  let activeJoinTokenCount = 0;
  let expiredJoinTokenCount = 0;
  let foreverJoinTokenCount = 0;
  const joinTokens: CapacityJoinTokenViewModel[] = (snapshot.capacity?.joinTokens ?? []).map(
    (tok) => {
      const isForever = !tok.expired && tok.expiresAtSimSeconds === null;
      const remaining =
        tok.expiresAtSimSeconds !== null
          ? Math.max(0, tok.expiresAtSimSeconds - snapshot.simSeconds)
          : null;
      const isExpired = tok.expired || (remaining !== null && remaining <= 0);

      if (isExpired) {
        expiredJoinTokenCount++;
        return {
          id: tok.id,
          expired: true,
          forever: false,
          ttlText: "expired",
          statusLabel: "Expired",
          tone: "error",
          icon: "error",
          color: STATUS_COLORS.failed,
        };
      }
      if (isForever) {
        activeJoinTokenCount++;
        foreverJoinTokenCount++;
        return {
          id: tok.id,
          expired: false,
          forever: true,
          ttlText: "<forever>",
          statusLabel: "Forever",
          tone: "warning",
          icon: "warning",
          color: STATUS_COLORS.cordoned,
        };
      }
      activeJoinTokenCount++;
      return {
        id: tok.id,
        expired: false,
        forever: false,
        ttlText: formatDurationSince(remaining ?? 0),
        statusLabel: "Active",
        tone: "ok",
        icon: "check",
        color: STATUS_COLORS.newVersion,
      };
    },
  );

  // Overall panel badge
  let overallLabel = `Req ${fleetCpuReqPct}%`;
  let overallIcon: StatusIconKind = "check";
  let overallColor: string = STATUS_COLORS.newVersion;
  let overallTone: CapacityTone = "ok";

  if (pressureNodeCount > 0) {
    overallLabel = `${pressureNodeCount} Pressure`;
    overallIcon = "error";
    overallColor = STATUS_COLORS.failed;
    overallTone = "error";
  } else if (pendingPods.length > 0) {
    overallLabel = `${pendingPods.length} Pending`;
    overallIcon = "warning";
    overallColor = STATUS_COLORS.failed;
    overallTone = "error";
  } else if (failedPods.length > 0) {
    overallLabel = `${failedPods.length} Evicted`;
    overallIcon = "warning";
    overallColor = STATUS_COLORS.failed;
    overallTone = "error";
  } else if (exceededQuotaCount > 0) {
    overallLabel = "Quota Full";
    overallIcon = "warning";
    overallColor = STATUS_COLORS.failed;
    overallTone = "error";
  } else if (limitedHpaCount > 0) {
    overallLabel = "HPA Limited";
    overallIcon = "warning";
    overallColor = STATUS_COLORS.working;
    overallTone = "warning";
  } else if (fleetCpuReqPct >= 85) {
    overallLabel = `Req ${fleetCpuReqPct}%`;
    overallIcon = "warning";
    overallColor = STATUS_COLORS.working;
    overallTone = "warning";
  }

  return {
    nodeCount: nodes.length,
    workerCount,
    fleetCpuCap,
    fleetCpuReq,
    fleetCpuUsed,
    fleetCpuReqPct,
    fleetCpuUsedPct,
    fleetCpuGapPct,
    fleetCpuReqText: `${formatCpuQuantity(fleetCpuReq)}/${formatCpuQuantity(fleetCpuCap)}`,
    fleetCpuUsedText: fleetCpuUsed !== undefined ? formatCpuQuantity(fleetCpuUsed) : undefined,
    hasIdleButFullGap,
    fleetHasMemory,
    fleetMemCapGiB,
    fleetMemReqGiB,
    fleetMemUsedGiB,
    fleetMemReqPct,
    fleetMemUsedPct,
    fleetMemReqText: fleetHasMemory
      ? `${formatMemoryQuantityGiB(fleetMemReqGiB)}/${formatMemoryQuantityGiB(fleetMemCapGiB)}`
      : undefined,
    fleetMemUsedText:
      fleetMemUsedGiB !== undefined ? formatMemoryQuantityGiB(fleetMemUsedGiB) : undefined,
    pressureNodeCount,
    notReadyNodeCount,
    cordonedNodeCount,
    pendingCount: pendingPods.length,
    failedPodCount: failedPods.length,
    limitedHpaCount,
    exceededQuotaCount,
    activeJoinTokenCount,
    expiredJoinTokenCount,
    foreverJoinTokenCount,
    overallLabel,
    overallIcon,
    overallColor,
    overallTone,
    nodes,
    pendingPods,
    hpas,
    failedPods,
    quotas,
    limitRanges,
    priorityClasses,
    joinTokens,
    nodeVocab: snapshot.vocabulary.node || "Node",
    instanceVocab: snapshot.vocabulary.workloadInstance || "Pod",
  };
}

export function buildDebriefViewModel(
  report: ScoreReport,
  workloads: readonly {
    id: Id;
    name: string;
    kind: "app" | "platform";
    colorIndex: number;
    sloTarget?: number;
    vm?: VirtualMachineInfo;
  }[],
  decisionPrompts?: ReadonlyMap<Id, string>,
): DebriefViewModel {
  const workloadById = new Map(workloads.map((w) => [w.id, w]));
  const orderedIds: Id[] = [];
  const seen = new Set<Id>();

  for (const w of workloads) {
    if (w.id in report.availabilityByWorkload || w.id in report.sloMet) {
      orderedIds.push(w.id);
      seen.add(w.id);
    }
  }
  for (const id of Object.keys(report.availabilityByWorkload)) {
    if (!seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const id of Object.keys(report.sloMet)) {
    if (!seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }

  const availabilityRows: DebriefAvailabilityRow[] = orderedIds.map((id, idx) => {
    const w = workloadById.get(id);
    const availability = report.availabilityByWorkload[id] ?? 1;
    const sloMet = report.sloMet[id] ?? true;
    const sloTarget = w?.sloTarget;
    const vm = w?.vm;
    const row: DebriefAvailabilityRow = {
      workloadId: id,
      name: w?.name ?? id,
      kind: w?.kind ?? "unknown",
      color: getWorkloadColor(w?.colorIndex ?? idx),
      availability,
      availabilityText: `${(clamp01(availability) * 100).toFixed(2)}%`,
      sloTarget,
      sloTargetText: sloTarget !== undefined ? `${(clamp01(sloTarget) * 100).toFixed(2)}%` : "—",
      sloMet,
    };
    if (vm) {
      row.isVm = true;
      row.vmStatus = vm.status;
      row.launcherOutdated = Boolean(vm.launcherOutdated);
      if (vm.migrationsLast24h !== undefined) {
        row.migrationsLast24h = vm.migrationsLast24h;
      }
    }
    return row;
  });

  const totalScore = Math.max(0, Math.min(100, Math.round(report.total)));
  let gradeLabel = "Needs Review";
  let gradeIcon: StatusIconKind = "warning";
  let gradeColor: string = STATUS_COLORS.failed;
  if (totalScore >= 90) {
    gradeLabel = "Excellent";
    gradeIcon = "check";
    gradeColor = STATUS_COLORS.newVersion;
  } else if (totalScore >= 70) {
    gradeLabel = "Passed";
    gradeIcon = "check";
    gradeColor = STATUS_COLORS.oldVersion;
  } else if (totalScore >= 50) {
    gradeLabel = "Partial Pass";
    gradeIcon = "warning";
    gradeColor = STATUS_COLORS.cordoned;
  }

  const mistakes: DebriefMistakeRow[] = report.mistakes.map((m) => ({
    decisionId: m.decisionId,
    prompt: decisionPrompts?.get(m.decisionId),
    note: m.note,
  }));

  return {
    totalScore,
    gradeLabel,
    gradeIcon,
    gradeColor,
    durationText: formatClock(report.durationSimSeconds),
    availabilityRows,
    mistakes,
    sections: report.debrief,
  };
}

export function resolveKeyAction(ctx: KeyContext): KeyAction | null {
  if (ctx.ctrlKey || ctx.metaKey || ctx.altKey || ctx.repeat || ctx.isTypingTarget) {
    return null;
  }

  if (ctx.key === "f" || ctx.key === "F") {
    return { type: "toggle-fullscreen" };
  }

  if (ctx.screen === "title") {
    if (ctx.key >= "1" && ctx.key <= "9") {
      const match = ctx.scenarios.find((s) => s.hotkey === ctx.key);
      if (match) {
        return { type: "select-title-scenario", scenarioId: match.id };
      }
    }
    return null;
  }

  if (ctx.screen === "debrief") {
    if (ctx.key === "Escape") {
      return { type: "exit-to-title" };
    }
    if (ctx.key === "r" || ctx.key === "R") {
      return { type: "restart" };
    }
    return null;
  }

  // Screen === "run"
  if (ctx.key === "Escape") {
    return { type: "exit-to-title" };
  }

  const commandOptions = Math.max(0, Math.trunc(ctx.commandDecisionOptionCount ?? 0));
  if (commandOptions > 0) {
    if (ctx.key === "ArrowUp") {
      return { type: "decision-move", delta: -1 };
    }
    if (ctx.key === "ArrowDown") {
      return { type: "decision-move", delta: 1 };
    }
    if (ctx.key === "Enter" && !ctx.hasDecisionFocus) {
      return { type: "decision-confirm" };
    }
    if (ctx.key >= "1" && ctx.key <= "9") {
      const idx = Number(ctx.key) - 1;
      if (idx >= 0 && idx < Math.min(9, commandOptions)) {
        return { type: "decision-pick", index: idx };
      }
      // Suppress global scenario hotkeys while a command picker is open.
      return null;
    }
  }

  if (ctx.hasDecisionFocus && (ctx.key === " " || ctx.code === "Space" || ctx.key === "Enter")) {
    return null;
  }

  if (ctx.key === " " || ctx.code === "Space") {
    return { type: "play-pause" };
  }
  if (ctx.key === "ArrowRight") {
    return { type: "next-step" };
  }
  if (ctx.key === "r" || ctx.key === "R") {
    return { type: "restart" };
  }
  if (ctx.key === "a" || ctx.key === "A") {
    return { type: "toggle-auto-follow" };
  }
  if (ctx.key === "n" || ctx.key === "N") {
    return { type: "toggle-network-overlay" };
  }
  if (ctx.key === "c" || ctx.key === "C") {
    return { type: "toggle-captions" };
  }
  if (ctx.key === "[" || ctx.code === "BracketLeft") {
    return { type: "toggle-left-panel" };
  }
  if (ctx.key === "]" || ctx.code === "BracketRight") {
    return { type: "toggle-right-panel" };
  }
  if (ctx.key === "l" || ctx.key === "L") {
    return { type: "toggle-operation-log" };
  }
  if (ctx.key === "t" || ctx.key === "T") {
    return { type: "cycle-text-size" };
  }
  if (ctx.key === "d" || ctx.key === "D") {
    return { type: "cycle-room-style" };
  }
  if (ctx.key === "v" || ctx.key === "V") {
    return { type: "toggle-view-settings" };
  }
  if (ctx.key === "?") {
    return { type: "toggle-help" };
  }
  if (ctx.key >= "1" && ctx.key <= "9") {
    const match = ctx.scenarios.find((s) => s.hotkey === ctx.key);
    if (match) {
      return { type: "select-scenario", scenarioId: match.id };
    }
  }

  return null;
}
