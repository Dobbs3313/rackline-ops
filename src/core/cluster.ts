import type {
  ClusterSpec,
  FormFactor,
  HealthLed,
  Id,
  MachineRole,
  NetworkDeviceLayout,
  NetworkLinkLayout,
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
import { cloneNetworkDevices, cloneNetworkLinks } from "./network";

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
  networkDevices?: NetworkDeviceLayout[];
  networkLinks?: NetworkLinkLayout[];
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
  if (
    lifecycle === "post" ||
    lifecycle === "not-ready" ||
    lifecycle === "stopping" ||
    lifecycle === "recreating" ||
    lifecycle === "starting"
  ) {
    return "amber";
  }
  if (degraded || lifecycle === "cordoned" || lifecycle === "draining" || lifecycle === "updating") {
    return "amber";
  }
  return "green";
}

export function buildCoreCluster(spec: ClusterSpec): CoreCluster {
  const racks: RackLayout[] = spec.racks.map((r) => ({ ...r }));
  const rackById = new Map(spec.racks.map((r) => [r.id, r]));
  const hostById = new Map((spec.hosts ?? []).map((h) => [h.id, h]));

  // When ClusterSpec.hosts is set, datacenter.servers are physical hypervisor hosts
  // and machines with hostServerId are VMs running on them. Bare-metal clusters omit hosts.
  const servers: ServerLayout[] = spec.hosts
    ? spec.hosts.map((h) => {
        const server: ServerLayout = {
          id: h.id,
          rackId: h.rackId,
          slotU: h.slotU,
          formFactor: h.formFactor as FormFactor,
          model: h.model,
          name: h.name,
        };
        if (h.zone !== undefined) {
          server.zone = h.zone;
        }
        return server;
      })
    : spec.machines.map((m) => ({
        id: m.id,
        rackId: m.rackId,
        slotU: m.slotU,
        formFactor: m.formFactor as FormFactor,
        model: m.model,
      }));

  const nodeRackById = new Map<Id, Id>();
  const nodes: NodeState[] = spec.machines.map((m) => {
    const host = m.hostServerId ? hostById.get(m.hostServerId) : undefined;
    const rack = rackById.get(host?.rackId ?? m.rackId);
    const zone = m.zone ?? host?.zone ?? rack?.zone;
    nodeRackById.set(m.id, host?.rackId ?? m.rackId);

    const node: NodeState = {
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
      // Capacity stays in abstract units (CPU units for OpenShift/Kubernetes,
      // or Diego cell memory in GB for Cloud Foundry).
      capacityCpu: m.capacityCpu,
      allocatedCpu: 0,
    };
    if (m.capacityMemoryGiB !== undefined) {
      node.capacityMemoryGiB = m.capacityMemoryGiB;
      node.allocatedMemoryGiB = 0;
    }
    if (m.hostServerId !== undefined) {
      node.hostServerId = m.hostServerId;
    }
    if (zone !== undefined) {
      node.zone = zone;
    }
    return node;
  });

  const workloads: WorkloadState[] = spec.workloads.map((w) => {
    const workload: WorkloadState = {
      id: w.id,
      name: w.name,
      kind: w.kind,
      replicas: w.replicas,
      cpuPerReplica: w.cpuPerReplica,
      disruption: w.disruption ? { ...w.disruption } : undefined,
      colorIndex: w.colorIndex,
      availableReplicas: 0,
      sloTarget: w.sloTarget,
    };
    if (w.memoryPerReplicaGiB !== undefined) {
      workload.memoryPerReplicaGiB = w.memoryPerReplicaGiB;
    }
    if (w.vm !== undefined) {
      workload.vm = { ...w.vm };
    }
    if (w.controller !== undefined) {
      workload.controller = w.controller;
    }
    return workload;
  });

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

  const coreCluster: CoreCluster = {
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
  if (spec.networkDevices !== undefined) {
    coreCluster.networkDevices = cloneNetworkDevices(spec.networkDevices);
  }
  if (spec.networkLinks !== undefined) {
    coreCluster.networkLinks = cloneNetworkLinks(spec.networkLinks);
  }
  return coreCluster;
}

export interface ExtraResourceReservations {
  cpuByNode?: ReadonlyMap<Id, number>;
  memoryGiBByNode?: ReadonlyMap<Id, number>;
}

export function recomputeNodeAllocations(
  cluster: CoreCluster,
  extraReserved?: ExtraResourceReservations,
): void {
  const cpuByWorkload = new Map<Id, number>();
  const memByWorkload = new Map<Id, number>();
  for (const w of cluster.workloads) {
    cpuByWorkload.set(w.id, w.cpuPerReplica);
    if (w.memoryPerReplicaGiB !== undefined) {
      memByWorkload.set(w.id, w.memoryPerReplicaGiB);
    }
  }

  const allocatedCpu = new Map<Id, number>();
  const allocatedMem = new Map<Id, number>();
  for (const pod of cluster.pods) {
    if (pod.nodeId === null) continue;
    // Pending pods are unplaced; evacuating/terminating/starting/running pods still occupy capacity.
    if (pod.phase === "pending") continue;
    const cpu = cpuByWorkload.get(pod.workloadId) ?? 0;
    allocatedCpu.set(pod.nodeId, (allocatedCpu.get(pod.nodeId) ?? 0) + cpu);
    const mem = memByWorkload.get(pod.workloadId) ?? 0;
    if (mem > 0) {
      allocatedMem.set(pod.nodeId, (allocatedMem.get(pod.nodeId) ?? 0) + mem);
    }
  }

  for (const node of cluster.nodes) {
    node.allocatedCpu =
      (allocatedCpu.get(node.id) ?? 0) + (extraReserved?.cpuByNode?.get(node.id) ?? 0);
    if (node.capacityMemoryGiB !== undefined) {
      node.allocatedMemoryGiB =
        (allocatedMem.get(node.id) ?? 0) + (extraReserved?.memoryGiBByNode?.get(node.id) ?? 0);
    }
  }
}

export function recomputeWorkloadAvailability(cluster: CoreCluster): void {
  const unavailableNodeIds = new Set<Id>();
  for (const node of cluster.nodes) {
    if (
      node.lifecycle === "failed" ||
      node.lifecycle === "rebooting" ||
      node.lifecycle === "post" ||
      node.lifecycle === "not-ready" ||
      node.lifecycle === "stopping" ||
      node.lifecycle === "recreating" ||
      node.lifecycle === "starting"
    ) {
      unavailableNodeIds.add(node.id);
    }
  }

  const runningByWorkload = new Map<Id, number>();
  for (const pod of cluster.pods) {
    // Diego "evacuating" copies keep serving traffic until their replacement is running or timeout hits.
    if (
      (pod.phase === "running" || pod.phase === "evacuating") &&
      pod.nodeId !== null &&
      !unavailableNodeIds.has(pod.nodeId)
    ) {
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
    if (node.activity !== undefined) {
      delete node.activity;
    }
  } else if (nextLifecycle === "cordoned" || nextLifecycle === "draining") {
    node.schedulable = false;
    node.power = "on";
    node.progress = undefined;
  } else if (nextLifecycle === "updating") {
    node.schedulable = false;
    node.power = "on";
    node.progress = node.progress ?? 0;
  } else if (nextLifecycle === "stopping" || nextLifecycle === "starting") {
    node.schedulable = false;
    node.power = "on";
    node.progress = undefined;
  } else if (nextLifecycle === "recreating") {
    node.schedulable = false;
    node.power = "off";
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
        node.lifecycle === "not-ready" ||
        node.lifecycle === "stopping" ||
        node.lifecycle === "recreating" ||
        node.lifecycle === "starting"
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
  return pods.map((p) => {
    const cloned: PodState = {
      id: p.id,
      workloadId: p.workloadId,
      nodeId: p.nodeId,
      phase: p.phase as PodPhase,
    };
    if (p.reason !== undefined) {
      cloned.reason = p.reason;
    }
    if (p.migrationId !== undefined) {
      cloned.migrationId = p.migrationId;
    }
    if (p.unreachable !== undefined) {
      cloned.unreachable = p.unreachable;
    }
    return cloned;
  });
}

export function cloneNodes(nodes: readonly NodeState[]): NodeState[] {
  return nodes.map((n) => ({
    ...n,
    ...(n.taints !== undefined ? { taints: [...n.taints] } : {}),
    ...(n.trust
      ? {
          trust: {
            trusts: [...n.trust.trusts],
            ...(n.trust.leafSignedBy !== undefined ? { leafSignedBy: n.trust.leafSignedBy } : {}),
          },
        }
      : {}),
  }));
}

export function cloneWorkloads(workloads: readonly WorkloadState[]): WorkloadState[] {
  return workloads.map((w) => {
    const cloned: WorkloadState = {
      ...w,
      disruption: w.disruption ? { ...w.disruption } : undefined,
    };
    if (w.vm !== undefined) {
      cloned.vm = { ...w.vm };
    }
    return cloned;
  });
}

export function cloneDatacenter(cluster: CoreCluster): {
  racks: RackLayout[];
  servers: ServerLayout[];
  networkDevices?: NetworkDeviceLayout[];
  networkLinks?: NetworkLinkLayout[];
} {
  const dc: {
    racks: RackLayout[];
    servers: ServerLayout[];
    networkDevices?: NetworkDeviceLayout[];
    networkLinks?: NetworkLinkLayout[];
  } = {
    racks: cluster.racks.map((r) => ({ ...r })),
    servers: cluster.servers.map((s) => ({ ...s })),
  };
  if (cluster.networkDevices !== undefined) {
    dc.networkDevices = cloneNetworkDevices(cluster.networkDevices);
  }
  if (cluster.networkLinks !== undefined) {
    dc.networkLinks = cloneNetworkLinks(cluster.networkLinks);
  }
  return dc;
}
