import type {
  ClusterSpec,
  FormFactor,
  HealthLed,
  Id,
  MachineRole,
  NodeLifecycle,
  NodeState,
  PodPhase,
  PodState,
  PowerState,
  RackLayout,
  ServerLayout,
  UpdateGroupState,
  WorkloadState,
} from "./contracts";

export interface InternalPod extends PodState {
  remainingSeconds: number;
  originNodeId?: Id;
}

export interface InternalGroup {
  id: Id;
  name: string;
  nodeIds: Id[];
  paused: boolean;
  maxUnavailable: number;
}

export interface CoreCluster {
  racks: RackLayout[];
  servers: ServerLayout[];
  nodes: NodeState[];
  workloads: WorkloadState[];
  pods: InternalPod[];
  groups: InternalGroup[];
  nodeRackById: Map<Id, Id>;
  preferNoScheduleNodeIds: Set<Id>;
  degradedNodeIds: Set<Id>;
  groupTargetVersions: Map<Id, string>;
}

function defaultPowerForRole(_role: MachineRole): PowerState {
  return "on";
}

function defaultHealthForLifecycle(lifecycle: NodeLifecycle, degraded: boolean): HealthLed {
  if (lifecycle === "failed") return "red";
  if (lifecycle === "rebooting") return "off";
  if (lifecycle === "post" || lifecycle === "not-ready") return "amber";
  if (degraded || lifecycle === "cordoned" || lifecycle === "draining" || lifecycle === "updating") {
    return "amber";
  }
  return "green";
}

export function buildCoreCluster(spec: ClusterSpec): CoreCluster {
  const racks: RackLayout[] = spec.racks.map((r) => ({ ...r }));
  const servers: ServerLayout[] = spec.machines.map((m) => ({
    id: m.id,
    rackId: m.rackId,
    slotU: m.slotU,
    formFactor: m.formFactor as FormFactor,
    model: m.model,
  }));

  const nodeRackById = new Map<Id, Id>();
  const nodes: NodeState[] = spec.machines.map((m) => {
    nodeRackById.set(m.id, m.rackId);
    return {
      id: m.id,
      name: m.name,
      role: m.role,
      groupId: m.groupId,
      lifecycle: "ready",
      // Control-plane nodes do not accept general workload scheduling.
      schedulable: m.role !== "control-plane",
      version: spec.fromVersion,
      power: defaultPowerForRole(m.role),
      healthLed: "green",
      capacityCpu: m.capacityCpu,
      allocatedCpu: 0,
    };
  });

  const workloads: WorkloadState[] = spec.workloads.map((w) => ({
    id: w.id,
    name: w.name,
    kind: w.kind,
    replicas: w.replicas,
    cpuPerReplica: w.cpuPerReplica,
    disruption: w.disruption ? { ...w.disruption } : undefined,
    colorIndex: w.colorIndex,
    availableReplicas: 0,
    sloTarget: w.sloTarget,
  }));

  const groups: InternalGroup[] = spec.groups.map((g) => ({
    id: g.id,
    name: g.name,
    nodeIds: spec.machines.filter((m) => m.groupId === g.id).map((m) => m.id),
    paused: Boolean(g.paused),
    maxUnavailable: g.maxUnavailable,
  }));

  const groupTargetVersions = new Map<Id, string>();
  for (const g of groups) {
    groupTargetVersions.set(g.id, spec.toVersion);
  }

  return {
    racks,
    servers,
    nodes,
    workloads,
    pods: [],
    groups,
    nodeRackById,
    preferNoScheduleNodeIds: new Set(),
    degradedNodeIds: new Set(),
    groupTargetVersions,
  };
}

export function recomputeNodeAllocations(cluster: CoreCluster): void {
  const cpuByWorkload = new Map<Id, number>();
  for (const w of cluster.workloads) {
    cpuByWorkload.set(w.id, w.cpuPerReplica);
  }

  const allocated = new Map<Id, number>();
  for (const pod of cluster.pods) {
    if (pod.nodeId === null) continue;
    if (pod.phase === "pending") continue;
    const cpu = cpuByWorkload.get(pod.workloadId) ?? 0;
    allocated.set(pod.nodeId, (allocated.get(pod.nodeId) ?? 0) + cpu);
  }

  for (const node of cluster.nodes) {
    node.allocatedCpu = allocated.get(node.id) ?? 0;
  }
}

export function recomputeWorkloadAvailability(cluster: CoreCluster): void {
  const unavailableNodeIds = new Set<Id>();
  for (const node of cluster.nodes) {
    if (
      node.lifecycle === "failed" ||
      node.lifecycle === "rebooting" ||
      node.lifecycle === "post" ||
      node.lifecycle === "not-ready"
    ) {
      unavailableNodeIds.add(node.id);
    }
  }

  const runningByWorkload = new Map<Id, number>();
  for (const pod of cluster.pods) {
    if (pod.phase === "running" && pod.nodeId !== null && !unavailableNodeIds.has(pod.nodeId)) {
      runningByWorkload.set(pod.workloadId, (runningByWorkload.get(pod.workloadId) ?? 0) + 1);
    }
  }
  for (const w of cluster.workloads) {
    w.availableReplicas = runningByWorkload.get(w.id) ?? 0;
  }
}

export function setNodeLifecycleState(
  cluster: CoreCluster,
  node: NodeState,
  nextLifecycle: NodeLifecycle,
): NodeLifecycle {
  const prev = node.lifecycle;
  node.lifecycle = nextLifecycle;

  if (nextLifecycle === "ready") {
    node.schedulable = node.role !== "control-plane";
    node.power = "on";
    node.progress = undefined;
  } else if (nextLifecycle === "cordoned" || nextLifecycle === "draining") {
    node.schedulable = false;
    node.power = "on";
    node.progress = undefined;
  } else if (nextLifecycle === "updating") {
    node.schedulable = false;
    node.power = "on";
    node.progress = node.progress ?? 0;
  } else if (nextLifecycle === "rebooting") {
    node.schedulable = false;
    node.power = "off";
    node.progress = undefined;
  } else if (nextLifecycle === "post") {
    node.schedulable = false;
    node.power = "post";
    node.progress = node.progress ?? 0;
  } else if (nextLifecycle === "not-ready") {
    node.schedulable = false;
    node.power = "on";
    node.progress = undefined;
  } else if (nextLifecycle === "failed") {
    node.schedulable = false;
    node.power = "faulted";
    node.progress = undefined;
  }

  node.healthLed = defaultHealthForLifecycle(nextLifecycle, cluster.degradedNodeIds.has(node.id));
  recomputeWorkloadAvailability(cluster);
  return prev;
}

export function markNodeDegraded(cluster: CoreCluster, nodeId: Id, degraded: boolean): void {
  if (degraded) {
    cluster.degradedNodeIds.add(nodeId);
  } else {
    cluster.degradedNodeIds.delete(nodeId);
  }
  const node = cluster.nodes.find((n) => n.id === nodeId);
  if (node) {
    node.healthLed = defaultHealthForLifecycle(node.lifecycle, degraded);
  }
}

export function buildGroupStates(cluster: CoreCluster): UpdateGroupState[] {
  const nodeById = new Map(cluster.nodes.map((n) => [n.id, n]));
  const result: UpdateGroupState[] = [];

  for (const g of cluster.groups) {
    // Omit unused optional groups (e.g. empty canary group) to avoid 0/0 display issues.
    if (g.nodeIds.length === 0) continue;
    const targetVersion = cluster.groupTargetVersions.get(g.id);
    let updatedCount = 0;
    let updatingCount = 0;
    let degradedCount = 0;

    for (const nodeId of g.nodeIds) {
      const node = nodeById.get(nodeId);
      if (!node) continue;
      if (targetVersion && node.version === targetVersion && node.lifecycle === "ready") {
        updatedCount++;
      }
      if (
        node.lifecycle === "cordoned" ||
        node.lifecycle === "draining" ||
        node.lifecycle === "updating" ||
        node.lifecycle === "rebooting" ||
        node.lifecycle === "post" ||
        node.lifecycle === "not-ready"
      ) {
        updatingCount++;
      }
      if (node.lifecycle === "failed" || cluster.degradedNodeIds.has(node.id)) {
        degradedCount++;
      }
    }

    result.push({
      id: g.id,
      name: g.name,
      nodeIds: [...g.nodeIds],
      paused: g.paused,
      maxUnavailable: g.maxUnavailable,
      updatedCount,
      updatingCount,
      degradedCount,
    });
  }

  return result;
}

export function clonePods(pods: readonly InternalPod[]): PodState[] {
  return pods.map((p) => ({
    id: p.id,
    workloadId: p.workloadId,
    nodeId: p.nodeId,
    phase: p.phase as PodPhase,
  }));
}

export function cloneNodes(nodes: readonly NodeState[]): NodeState[] {
  return nodes.map((n) => ({ ...n }));
}

export function cloneWorkloads(workloads: readonly WorkloadState[]): WorkloadState[] {
  return workloads.map((w) => ({
    ...w,
    disruption: w.disruption ? { ...w.disruption } : undefined,
  }));
}

export function cloneDatacenter(cluster: CoreCluster): {
  racks: RackLayout[];
  servers: ServerLayout[];
} {
  return {
    racks: cluster.racks.map((r) => ({ ...r })),
    servers: cluster.servers.map((s) => ({ ...s })),
  };
}
