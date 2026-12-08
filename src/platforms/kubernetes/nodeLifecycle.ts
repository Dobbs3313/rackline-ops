import type { Id, NodeState, PodState, WorkloadState } from "../../core/contracts";

/**
 * Reusable Kubernetes 1.35 node lifecycle & taint-eviction controller.
 * Grounded strictly in docs/openshift-network-facts.md §3 & §4
 * (kubernetes/kubernetes release-1.35: node_lifecycle_controller.go, taint_eviction.go,
 * stateful_set_control.go, defaulttolerationseconds admission).
 *
 * Platform-neutral across upstream Kubernetes (kubeadm) and OpenShift.
 */

export const TAINT_UNREACHABLE_NO_SCHEDULE = "node.kubernetes.io/unreachable:NoSchedule";
export const TAINT_UNREACHABLE_NO_EXECUTE = "node.kubernetes.io/unreachable:NoExecute";

export const NODE_STATUS_UNKNOWN_REASON = "NodeStatusUnknown";
export const NODE_STATUS_UNKNOWN_MESSAGE = "Kubelet stopped posting node status.";

export const TAINT_DELETION_REASON = "DeletionByTaintManager";
export const TAINT_DELETION_MESSAGE = "Taint manager: deleting due to NoExecute taint";

export const MASTER_DISRUPTION_ENTER_LOG =
  "Controller detected that all Nodes are not-Ready. Entering master disruption mode";
export const MASTER_DISRUPTION_EXIT_LOG =
  "Controller detected that some Nodes are Ready. Exiting master disruption mode";

export type ZoneDisruptionMode = "Normal" | "PartialDisruption" | "FullDisruption";

export interface NodeLifecycleConfig {
  /** Kubelet lease / status renewal interval (Default: 10s, Medium: 20s, Low: 60s). */
  nodeStatusUpdateFrequencySeconds: number;
  /** kube-controller-manager --node-monitor-period (default: 5s). */
  nodeMonitorPeriodSeconds: number;
  /** kube-controller-manager --node-monitor-grace-period (Default: 40s, Medium: 120s, Low: 300s). */
  nodeMonitorGracePeriodSeconds: number;
  /** Default unreachable NoExecute toleration for newly created pods (Default: 300s, Medium/Low: 60s). */
  defaultUnreachableTolerationSeconds: number;
  /** --node-eviction-rate (default: 0.1 nodes/s, burst 1 -> 1 node immediately, then ~1 per 10s). */
  nodeEvictionRate: number;
  /** --secondary-node-eviction-rate (default: 0.01 nodes/s in large clusters > 50 nodes). */
  secondaryNodeEvictionRate: number;
  /** --large-cluster-size-threshold (default: 50). */
  largeClusterSizeThreshold: number;
  /** --unhealthy-zone-threshold (default: 0.55). */
  unhealthyZoneThreshold: number;
}

export const DEFAULT_NODE_LIFECYCLE_CONFIG: NodeLifecycleConfig = {
  nodeStatusUpdateFrequencySeconds: 10,
  nodeMonitorPeriodSeconds: 5,
  nodeMonitorGracePeriodSeconds: 40,
  defaultUnreachableTolerationSeconds: 300,
  nodeEvictionRate: 0.1,
  secondaryNodeEvictionRate: 0.01,
  largeClusterSizeThreshold: 50,
  unhealthyZoneThreshold: 0.55,
};

export interface NodeLifecycleRecord {
  nodeId: Id;
  nodeName: string;
  zone: string;
  /** True when the node has a working network path to the control plane. */
  reachable: boolean;
  /** True when explicitly cordoned (node.Spec.Unschedulable = true). Separate from unreachable taint. */
  cordoned: boolean;
  readyCondition: "True" | "False" | "Unknown";
  readyReason?: string;
  readyMessage?: string;
  lastHeartbeatAt: number;
  lastTransitionAt: number;
  /** Timestamp when node became unreachable from the network perspective (undefined if reachable). */
  unreachableSince?: number;
  /** Timestamp when Ready became Unknown/NotReady (undefined if Ready=True). */
  notReadySince?: number;
  /** Timestamp when unreachable:NoSchedule taint was applied (undefined if absent). */
  noScheduleAppliedAt?: number;
  /** Timestamp when unreachable:NoExecute taint was applied (undefined if absent). */
  noExecuteAppliedAt?: number;
  /** True while queued in the zone's NoExecute taint rate limiter. */
  queuedForNoExecute: boolean;
  /** History of Ready condition transition timestamps for KubeNodeReadinessFlapping. */
  readyTransitionTimestamps: number[];
}

export interface ZoneStateSummary {
  zone: string;
  totalNodes: number;
  readyNodes: number;
  notReadyNodes: number;
  mode: ZoneDisruptionMode;
  evictionRate: number;
  evictionsPaused: boolean;
}

export type LifecycleControllerEvent =
  | {
      type: "node-not-ready";
      at: number;
      nodeId: Id;
      nodeName: string;
      reason: string;
      message: string;
      eventText: string;
    }
  | {
      type: "node-ready";
      at: number;
      nodeId: Id;
      nodeName: string;
      eventText: string;
    }
  | {
      type: "taint-added";
      at: number;
      nodeId: Id;
      nodeName: string;
      taint: string;
    }
  | {
      type: "taint-removed";
      at: number;
      nodeId: Id;
      nodeName: string;
      taint: string;
    }
  | {
      type: "zone-mode-changed";
      at: number;
      zone: string;
      from: ZoneDisruptionMode;
      to: ZoneDisruptionMode;
      evictionRate: number;
    }
  | {
      type: "master-disruption-mode";
      at: number;
      entered: boolean;
      logText: string;
    }
  | {
      type: "pod-taint-deleted";
      at: number;
      podId: Id;
      workloadId: Id;
      nodeId: Id;
      namespace: string;
      eventText: string;
    };

interface ZoneRateLimiter {
  zone: string;
  mode: ZoneDisruptionMode;
  rate: number;
  /** Token bucket: burst 1, refills at `rate` tokens/sec while rate > 0. */
  tokens: number;
  queue: Id[];
}

export interface StepLifecycleParams {
  dt: number;
  simSeconds: number;
  /** Map of nodeId -> reachable from control plane. */
  reachabilityByNode: ReadonlyMap<Id, boolean>;
  /** When false (e.g. etcd quorum lost / API server down), controller cannot persist updates or evict. */
  controlPlaneAvailable: boolean;
  /** Current pods (will be inspected for taint-based deletion; caller mutates phase/replacements). */
  pods: readonly PodState[];
  /** Workload lookup for controller type (Deployment / StatefulSet / DaemonSet). */
  workloadsById: ReadonlyMap<Id, WorkloadState>;
  /** Namespace lookup for Marking for deletion Pod <ns>/<pod> events. */
  namespaceForWorkload: (workloadId: Id) => string;
}

/**
 * Pure Kubernetes 1.35 Node Lifecycle & Taint Eviction Controller.
 *
 * Tracks per-node heartbeats, grace periods, `Ready=Unknown`, immediate `unreachable:NoSchedule`,
 * per-zone rate-limited `unreachable:NoExecute` (0.1/s burst 1, 0 in PartialDisruption for <= 50
 * nodes, all-zones FullDisruption master disruption mode), per-pod toleration countdowns
 * (preserving each pod's creation-time toleration across profile changes, exempting DaemonSets,
 * and ignoring PDBs), and clean recovery when a node reconnects.
 */
export class KubernetesNodeLifecycleController {
  private config: NodeLifecycleConfig;
  private readonly records = new Map<Id, NodeLifecycleRecord>();
  private readonly zones = new Map<string, ZoneRateLimiter>();
  private readonly podTolerations = new Map<Id, number>();
  private readonly podNoExecuteElapsed = new Map<Id, number>();
  private readonly deletedPodIds = new Set<Id>();
  private masterDisruptionMode = false;
  private monitorAccumulator = 0;

  constructor(nodes: readonly NodeState[], config: Partial<NodeLifecycleConfig> = {}) {
    this.config = { ...DEFAULT_NODE_LIFECYCLE_CONFIG, ...config };
    for (const node of nodes) {
      const zone = node.zone ?? "";
      this.records.set(node.id, {
        nodeId: node.id,
        nodeName: node.name,
        zone,
        reachable: !node.unreachable,
        cordoned: node.lifecycle === "cordoned" || node.lifecycle === "draining",
        readyCondition: node.readyCondition ?? "True",
        lastHeartbeatAt: 0,
        lastTransitionAt: 0,
        queuedForNoExecute: false,
        readyTransitionTimestamps: [],
      });
      if (!this.zones.has(zone)) {
        this.zones.set(zone, {
          zone,
          mode: "Normal",
          rate: this.config.nodeEvictionRate,
          tokens: 1, // burst 1
          queue: [],
        });
      }
    }
  }

  getConfig(): Readonly<NodeLifecycleConfig> {
    return this.config;
  }

  updateConfig(partial: Partial<NodeLifecycleConfig>): void {
    const prevRate = this.config.nodeEvictionRate;
    this.config = { ...this.config, ...partial };
    if (this.config.nodeEvictionRate !== prevRate) {
      for (const z of this.zones.values()) {
        if (z.mode === "Normal") {
          z.rate = this.config.nodeEvictionRate;
        }
      }
    }
  }

  /**
   * Registers a pod's creation-time unreachable toleration seconds (DefaultTolerationSeconds).
   * Existing pods keep the toleration they were created with even if the worker latency profile changes.
   */
  registerPod(podId: Id, tolerationSeconds?: number): void {
    if (!this.podTolerations.has(podId)) {
      this.podTolerations.set(
        podId,
        tolerationSeconds ?? this.config.defaultUnreachableTolerationSeconds,
      );
    }
  }

  /** Removes tracking state once a pod has fully finished terminating and disappeared. */
  unregisterPod(podId: Id): void {
    this.podTolerations.delete(podId);
    this.podNoExecuteElapsed.delete(podId);
    this.deletedPodIds.delete(podId);
  }

  getPodTolerationSeconds(podId: Id): number {
    return this.podTolerations.get(podId) ?? this.config.defaultUnreachableTolerationSeconds;
  }

  setNodeCordoned(nodeId: Id, cordoned: boolean): void {
    const rec = this.records.get(nodeId);
    if (rec) {
      rec.cordoned = cordoned;
    }
  }

  /** Forces a node's last heartbeat timestamp (useful for deterministic scenario start states). */
  setLastHeartbeat(nodeId: Id, simSeconds: number): void {
    const rec = this.records.get(nodeId);
    if (rec) {
      rec.lastHeartbeatAt = simSeconds;
    }
  }

  getRecord(nodeId: Id): Readonly<NodeLifecycleRecord> | undefined {
    return this.records.get(nodeId);
  }

  getAllRecords(): Readonly<NodeLifecycleRecord>[] {
    return Array.from(this.records.values());
  }

  isMasterDisruptionMode(): boolean {
    return this.masterDisruptionMode;
  }

  getZoneSummaries(): ZoneStateSummary[] {
    const out: ZoneStateSummary[] = [];
    for (const z of this.zones.values()) {
      const zoneNodes = Array.from(this.records.values()).filter((r) => r.zone === z.zone);
      const readyNodes = zoneNodes.filter((r) => r.readyCondition === "True").length;
      const notReadyNodes = zoneNodes.length - readyNodes;
      out.push({
        zone: z.zone,
        totalNodes: zoneNodes.length,
        readyNodes,
        notReadyNodes,
        mode: z.mode,
        evictionRate: z.rate,
        evictionsPaused: this.masterDisruptionMode || z.rate === 0,
      });
    }
    return out;
  }

  /** Returns the current cluster-wide disruption summary (single-zone clusters have 1 entry). */
  getPrimaryZoneSummary(): ZoneStateSummary {
    const summaries = this.getZoneSummaries();
    return (
      summaries[0] ?? {
        zone: "",
        totalNodes: 0,
        readyNodes: 0,
        notReadyNodes: 0,
        mode: "Normal",
        evictionRate: this.config.nodeEvictionRate,
        evictionsPaused: false,
      }
    );
  }

  /** Active taints currently applied by the lifecycle controller on `nodeId`. */
  getNodeTaints(nodeId: Id): string[] {
    const rec = this.records.get(nodeId);
    if (!rec) return [];
    const taints: string[] = [];
    if (rec.noScheduleAppliedAt !== undefined) {
      taints.push(TAINT_UNREACHABLE_NO_SCHEDULE);
    }
    if (rec.noExecuteAppliedAt !== undefined) {
      taints.push(TAINT_UNREACHABLE_NO_EXECUTE);
    }
    return taints;
  }

  /**
   * Computes remaining seconds until a pod on `nodeId` would be taint-deleted
   * (minimum remaining across non-DaemonSet pods), or undefined if not counting down.
   */
  getSecondsUntilPodDeletion(
    nodeId: Id,
    pods: readonly PodState[],
    workloadsById: ReadonlyMap<Id, WorkloadState>,
  ): number | undefined {
    const rec = this.records.get(nodeId);
    if (!rec || rec.noExecuteAppliedAt === undefined) return undefined;
    let minRem: number | undefined;
    for (const pod of pods) {
      if (pod.nodeId !== nodeId || pod.phase === "terminating" || this.deletedPodIds.has(pod.id)) {
        continue;
      }
      const w = workloadsById.get(pod.workloadId);
      if (w?.controller === "DaemonSet") continue;
      const tol = this.getPodTolerationSeconds(pod.id);
      const elapsed = this.podNoExecuteElapsed.get(pod.id) ?? 0;
      const rem = Math.max(0, tol - elapsed);
      if (minRem === undefined || rem < minRem) {
        minRem = rem;
      }
    }
    return minRem;
  }

  /**
   * Computes the remaining seconds until a node's Ready condition becomes Unknown,
   * or undefined if it is reachable or already Unknown.
   */
  getSecondsUntilNotReady(nodeId: Id, simSeconds: number): number | undefined {
    const rec = this.records.get(nodeId);
    if (!rec || rec.reachable || rec.readyCondition !== "True") return undefined;
    const elapsed = Math.max(0, simSeconds - rec.lastHeartbeatAt);
    return Math.max(0, this.config.nodeMonitorGracePeriodSeconds - elapsed);
  }

  /**
   * Computes approximate seconds until a queued node receives the NoExecute taint,
   * or undefined if not queued or evictions are paused.
   */
  getSecondsUntilNoExecuteTaint(nodeId: Id): number | undefined {
    const rec = this.records.get(nodeId);
    if (!rec || !rec.queuedForNoExecute) return undefined;
    const z = this.zones.get(rec.zone);
    if (!z || z.rate <= 0 || this.masterDisruptionMode) return undefined;
    const idx = z.queue.indexOf(nodeId);
    if (idx === -1) return undefined;
    const tokensNeeded = idx + 1 - z.tokens;
    return Math.max(0, tokensNeeded / z.rate);
  }

  step(params: StepLifecycleParams): LifecycleControllerEvent[] {
    const {
      dt,
      simSeconds,
      reachabilityByNode,
      controlPlaneAvailable,
      pods,
      workloadsById,
      namespaceForWorkload,
    } = params;

    const events: LifecycleControllerEvent[] = [];

    // Ensure every current pod has a recorded creation-time toleration.
    for (const pod of pods) {
      this.registerPod(pod.id);
    }

    // 1. Update network reachability and kubelet heartbeats.
    for (const rec of this.records.values()) {
      const reachable = reachabilityByNode.get(rec.nodeId) ?? true;
      if (reachable) {
        if (!rec.reachable) {
          rec.reachable = true;
          rec.unreachableSince = undefined;
          // Kubelet renews lease immediately upon regaining connectivity (if API server is reachable).
          if (controlPlaneAvailable) {
            rec.lastHeartbeatAt = simSeconds;
          }
        } else if (controlPlaneAvailable) {
          if (simSeconds - rec.lastHeartbeatAt >= this.config.nodeStatusUpdateFrequencySeconds - 1e-6) {
            rec.lastHeartbeatAt = simSeconds;
          }
        }
      } else {
        if (rec.reachable) {
          rec.reachable = false;
          rec.unreachableSince = simSeconds;
        }
      }
    }

    // If the control plane has no etcd quorum / API is unreachable, kube-controller-manager
    // cannot persist Ready=Unknown, taints, or taint-based deletions.
    if (!controlPlaneAvailable) {
      return events;
    }

    // 2. Node health monitor pass (runs every --node-monitor-period = 5s, or immediately on recovery).
    this.monitorAccumulator += dt;
    const runMonitorPass =
      this.monitorAccumulator >= this.config.nodeMonitorPeriodSeconds - 1e-6 ||
      Array.from(this.records.values()).some(
        (r) => r.reachable && r.readyCondition !== "True",
      );

    if (runMonitorPass) {
      if (this.monitorAccumulator >= this.config.nodeMonitorPeriodSeconds - 1e-6) {
        this.monitorAccumulator = this.monitorAccumulator % this.config.nodeMonitorPeriodSeconds;
      }

      // Pass A: update Ready conditions and immediate NoSchedule taints across ALL nodes first.
      for (const rec of this.records.values()) {
        if (rec.reachable) {
          if (rec.readyCondition !== "True") {
            rec.readyCondition = "True";
            rec.readyReason = undefined;
            rec.readyMessage = undefined;
            rec.lastTransitionAt = simSeconds;
            rec.notReadySince = undefined;
            rec.readyTransitionTimestamps.push(simSeconds);

            // Remove unreachable taints and dequeue from zone rate limiter.
            if (rec.noScheduleAppliedAt !== undefined) {
              rec.noScheduleAppliedAt = undefined;
              events.push({
                type: "taint-removed",
                at: simSeconds,
                nodeId: rec.nodeId,
                nodeName: rec.nodeName,
                taint: TAINT_UNREACHABLE_NO_SCHEDULE,
              });
            }
            if (rec.noExecuteAppliedAt !== undefined) {
              rec.noExecuteAppliedAt = undefined;
              events.push({
                type: "taint-removed",
                at: simSeconds,
                nodeId: rec.nodeId,
                nodeName: rec.nodeName,
                taint: TAINT_UNREACHABLE_NO_EXECUTE,
              });
            }
            if (rec.queuedForNoExecute) {
              rec.queuedForNoExecute = false;
              const z = this.zones.get(rec.zone);
              if (z) {
                z.queue = z.queue.filter((id) => id !== rec.nodeId);
              }
            }

            // Reset pod NoExecute countdowns on recovered node.
            for (const pod of pods) {
              if (pod.nodeId === rec.nodeId) {
                this.podNoExecuteElapsed.delete(pod.id);
              }
            }

            events.push({
              type: "node-ready",
              at: simSeconds,
              nodeId: rec.nodeId,
              nodeName: rec.nodeName,
              eventText: `Node ${rec.nodeName} status is now: NodeReady`,
            });
          }
        } else {
          const sinceHeartbeat = simSeconds - rec.lastHeartbeatAt;
          if (
            rec.readyCondition === "True" &&
            sinceHeartbeat >= this.config.nodeMonitorGracePeriodSeconds - 1e-6
          ) {
            rec.readyCondition = "Unknown";
            rec.readyReason = NODE_STATUS_UNKNOWN_REASON;
            rec.readyMessage = NODE_STATUS_UNKNOWN_MESSAGE;
            rec.lastTransitionAt = simSeconds;
            rec.notReadySince = simSeconds;
            rec.readyTransitionTimestamps.push(simSeconds);

            events.push({
              type: "node-not-ready",
              at: simSeconds,
              nodeId: rec.nodeId,
              nodeName: rec.nodeName,
              reason: NODE_STATUS_UNKNOWN_REASON,
              message: NODE_STATUS_UNKNOWN_MESSAGE,
              eventText: `Node ${rec.nodeName} status is now: NodeNotReady`,
            });

            // Immediate NoSchedule taint.
            if (rec.noScheduleAppliedAt === undefined) {
              rec.noScheduleAppliedAt = simSeconds;
              events.push({
                type: "taint-added",
                at: simSeconds,
                nodeId: rec.nodeId,
                nodeName: rec.nodeName,
                taint: TAINT_UNREACHABLE_NO_SCHEDULE,
              });
            }

            // Enqueue for rate-limited NoExecute taint.
            const z = this.zones.get(rec.zone);
            if (z && rec.noExecuteAppliedAt === undefined && !rec.queuedForNoExecute) {
              rec.queuedForNoExecute = true;
              z.queue.push(rec.nodeId);
            }
          }
        }
      }

      // Pass B: recompute zone disruption modes BEFORE draining NoExecute queues.
      this.recomputeZoneModes(simSeconds, pods, events);
    }

    // 3. Step per-zone NoExecute taint rate limiters.
    if (!this.masterDisruptionMode) {
      for (const z of this.zones.values()) {
        if (z.rate > 0) {
          z.tokens = Math.min(1, z.tokens + dt * z.rate);
        }
        while (z.rate > 0 && z.tokens >= 1 - 1e-9 && z.queue.length > 0) {
          const nodeId = z.queue.shift()!;
          const rec = this.records.get(nodeId);
          if (!rec) continue;
          rec.queuedForNoExecute = false;
          if (rec.readyCondition !== "Unknown" || rec.noExecuteAppliedAt !== undefined) {
            continue;
          }
          z.tokens = Math.max(0, z.tokens - 1);
          rec.noExecuteAppliedAt = simSeconds;
          events.push({
            type: "taint-added",
            at: simSeconds,
            nodeId: rec.nodeId,
            nodeName: rec.nodeName,
            taint: TAINT_UNREACHABLE_NO_EXECUTE,
          });
        }
      }
    }

    // 4. Step taint-based deletion (TaintManager) for pods on nodes with unreachable:NoExecute.
    for (const pod of pods) {
      if (pod.nodeId === null || pod.phase === "terminating" || this.deletedPodIds.has(pod.id)) {
        continue;
      }
      const rec = this.records.get(pod.nodeId);
      if (!rec || rec.noExecuteAppliedAt === undefined) {
        this.podNoExecuteElapsed.delete(pod.id);
        continue;
      }
      const workload = workloadsById.get(pod.workloadId);
      // DaemonSet pods tolerate unreachable:NoExecute with no time limit.
      if (workload?.controller === "DaemonSet") {
        continue;
      }
      // Do not count the dt that elapsed before the NoExecute taint was applied on this tick.
      if (rec.noExecuteAppliedAt === simSeconds) {
        if (!this.podNoExecuteElapsed.has(pod.id)) {
          this.podNoExecuteElapsed.set(pod.id, 0);
        }
        continue;
      }
      const prev = this.podNoExecuteElapsed.get(pod.id) ?? 0;
      const next = prev + dt;
      this.podNoExecuteElapsed.set(pod.id, next);

      const toleration = this.getPodTolerationSeconds(pod.id);
      if (next >= toleration - 1e-6) {
        this.deletedPodIds.add(pod.id);
        const ns = namespaceForWorkload(pod.workloadId);
        events.push({
          type: "pod-taint-deleted",
          at: simSeconds,
          podId: pod.id,
          workloadId: pod.workloadId,
          nodeId: pod.nodeId,
          namespace: ns,
          eventText: `Marking for deletion Pod ${ns}/${pod.id}`,
        });
      }
    }

    return events;
  }

  private recomputeZoneModes(
    simSeconds: number,
    pods: readonly PodState[],
    events: LifecycleControllerEvent[],
  ): void {
    let allZonesFullDisruption = this.zones.size > 0;

    for (const z of this.zones.values()) {
      const zoneNodes = Array.from(this.records.values()).filter((r) => r.zone === z.zone);
      const total = zoneNodes.length;
      const ready = zoneNodes.filter((r) => r.readyCondition === "True").length;
      const notReady = total - ready;

      let nextMode: ZoneDisruptionMode;
      if (total > 0 && ready === 0) {
        nextMode = "FullDisruption";
      } else if (notReady > 2 && total > 0 && notReady / total >= this.config.unhealthyZoneThreshold) {
        nextMode = "PartialDisruption";
      } else {
        nextMode = "Normal";
      }

      if (nextMode !== "FullDisruption") {
        allZonesFullDisruption = false;
      }

      let nextRate: number;
      if (nextMode === "Normal") {
        nextRate = this.config.nodeEvictionRate;
      } else if (nextMode === "PartialDisruption") {
        nextRate =
          total > this.config.largeClusterSizeThreshold
            ? this.config.secondaryNodeEvictionRate
            : 0;
      } else {
        // FullDisruption in a single zone uses normal rate unless ALL zones are in FullDisruption.
        nextRate = this.config.nodeEvictionRate;
      }

      const prevMode = z.mode;
      z.mode = nextMode;
      z.rate = nextRate;

      if (prevMode !== nextMode) {
        events.push({
          type: "zone-mode-changed",
          at: simSeconds,
          zone: z.zone,
          from: prevMode,
          to: nextMode,
          evictionRate: nextRate,
        });
      }
    }

    if (allZonesFullDisruption && !this.masterDisruptionMode) {
      this.masterDisruptionMode = true;
      // Stop all evictions and remove NoExecute taints from all nodes.
      for (const z of this.zones.values()) {
        z.rate = 0;
        z.queue = [];
      }
      for (const rec of this.records.values()) {
        rec.queuedForNoExecute = false;
        if (rec.noExecuteAppliedAt !== undefined) {
          rec.noExecuteAppliedAt = undefined;
          events.push({
            type: "taint-removed",
            at: simSeconds,
            nodeId: rec.nodeId,
            nodeName: rec.nodeName,
            taint: TAINT_UNREACHABLE_NO_EXECUTE,
          });
          for (const pod of pods) {
            if (pod.nodeId === rec.nodeId) {
              this.podNoExecuteElapsed.delete(pod.id);
            }
          }
        }
      }
      events.push({
        type: "master-disruption-mode",
        at: simSeconds,
        entered: true,
        logText: MASTER_DISRUPTION_ENTER_LOG,
      });
    } else if (!allZonesFullDisruption && this.masterDisruptionMode) {
      this.masterDisruptionMode = false;
      events.push({
        type: "master-disruption-mode",
        at: simSeconds,
        entered: false,
        logText: MASTER_DISRUPTION_EXIT_LOG,
      });
    }
  }
}
