import type { AlertState, BondState, Id, SimEvent } from "../../../core/contracts";
import type { NodeLifecycleRecord } from "../../kubernetes/nodeLifecycle";
import {
  formatEtcdInsufficientMembersAlert,
  formatEtcdMembersDownAlert,
  formatEtcdNoLeaderAlert,
  formatKubeNodeNotReadyAlert,
  formatKubeNodeReadinessFlappingAlert,
  formatKubeNodeUnreachableAlert,
  formatNodeBondingDegradedAlert,
  formatNodeNetworkInterfaceFlappingAlert,
} from "./outputFormatters";

/**
 * OpenShift 4.22 network & node Prometheus alert evaluator.
 * Strictly follows docs/openshift-network-facts.md §5 including exact `for:` durations
 * and all non-firing / suppression rules:
 *
 * - NodeBondingDegraded (`for: 5m`, warning): ONLY when node is reachable (scrapeable) and
 *   bond has a member down. NEVER fires for a fully cut-off node (can't be scraped).
 * - NodeNetworkInterfaceFlapping (`for: 2m`, warning): member NIC (`ens1f0`/`ens1f1`, never
 *   `bond0`/`br-ex`) has > 2 up/down transitions in 2 min, while node is reachable.
 * - KubeNodeNotReady (`for: 15m`, warning): Ready != True AND node NOT cordoned.
 * - KubeNodeUnreachable (`for: 15m`, warning): unreachable:NoSchedule taint present (cordoned or not).
 * - KubeNodeReadinessFlapping (`for: 15m`, warning): Ready changed > 2 times in 15 min (not cordoned).
 * - etcdInsufficientMembers (`for: 3m`, critical): fewer than majority of etcd members reachable/with leader.
 * - etcdNoLeader (`for: 1m`, critical): a scrapeable etcd member reports no leader.
 * - etcdMembersDown (`for: 20m`, critical): etcd members down or failing to reach peers.
 */

export const ALERT_FOR_SECONDS = {
  NodeBondingDegraded: 300, // 5m
  NodeNetworkInterfaceFlapping: 120, // 2m
  KubeNodeNotReady: 900, // 15m
  KubeNodeUnreachable: 900, // 15m
  KubeNodeReadinessFlapping: 900, // 15m
  etcdInsufficientMembers: 180, // 3m
  etcdNoLeader: 60, // 1m
  etcdMembersDown: 1200, // 20m
} as const;

export interface AlertHistoryEntry {
  id: Id;
  name: string;
  nodeId?: Id;
  firedAt: number;
  resolvedAt?: number;
  message: string;
}

export interface FlappingNicSample {
  nodeId: Id;
  device: string; // "ens1f0" | "ens1f1"
  changesInLast2Min: number;
}

export interface NetworkAlertInputs {
  dt: number;
  simSeconds: number;
  nodeRecords: readonly Readonly<NodeLifecycleRecord>[];
  bondsByNode: ReadonlyMap<Id, BondState>;
  /** Whether Prometheus (running on workers) can scrape a given node's node-exporter. */
  prometheusCanScrapeNode: ReadonlyMap<Id, boolean>;
  /** Number of etcd members Prometheus can reach that have a leader (0..3). */
  etcdMembersWithLeaderSeenByPrometheus: number;
  /** Etcd members Prometheus CAN scrape that currently report no leader. */
  etcdNoLeaderInstancesSeenByPrometheus: readonly string[];
  /** Number of etcd members down or unreachable from Prometheus (0..3). */
  etcdDownCountSeenByPrometheus: number;
  /** NIC flapping counts (> 2 transitions in 2 min) for member NICs only (ens1f0/ens1f1). */
  flappingNics: readonly FlappingNicSample[];
}

interface PendingTimer {
  elapsed: number;
  active: boolean;
}

export class NetworkAlertEvaluator {
  private readonly timers = new Map<Id, PendingTimer>();
  private readonly activeAlerts = new Map<Id, AlertState>();
  private readonly history: AlertHistoryEntry[] = [];

  /**
   * Pre-seeds an alert that has already been firing before the change window begins
   * (e.g. `NodeBondingDegraded` for a cable that died days ago on worker-4).
   */
  seedPreExistingAlert(alert: AlertState, preExistingElapsedSeconds: number): void {
    this.timers.set(alert.id, {
      elapsed: preExistingElapsedSeconds,
      active: true,
    });
    this.activeAlerts.set(alert.id, { ...alert });
    this.history.push({
      id: alert.id,
      name: alert.name,
      nodeId: alert.nodeId,
      firedAt: alert.firedAtSimSeconds,
      message: alert.message,
    });
  }

  getActiveAlerts(): AlertState[] {
    return Array.from(this.activeAlerts.values()).map((a) => ({ ...a }));
  }

  getHistory(): readonly AlertHistoryEntry[] {
    return this.history;
  }

  hasAlertEverFired(name: string, nodeId?: Id): boolean {
    return this.history.some(
      (h) => h.name === name && (nodeId === undefined || h.nodeId === nodeId),
    );
  }

  isAlertActive(alertId: Id): boolean {
    return this.activeAlerts.has(alertId);
  }

  /** Returns remaining seconds before `KubeNodeNotReady` or `KubeNodeUnreachable` fires for `nodeId`. */
  getSecondsUntilNodeAlert(nodeId: Id, cordoned: boolean): number | undefined {
    const id = cordoned
      ? `alert-kube-node-unreachable-${nodeId}`
      : `alert-kube-node-not-ready-${nodeId}`;
    const timer = this.timers.get(id);
    if (!timer) return undefined;
    if (timer.active) return 0;
    return Math.max(0, ALERT_FOR_SECONDS.KubeNodeNotReady - timer.elapsed);
  }

  step(inputs: NetworkAlertInputs, events: SimEvent[]): void {
    const {
      dt,
      simSeconds,
      nodeRecords,
      bondsByNode,
      prometheusCanScrapeNode,
      etcdMembersWithLeaderSeenByPrometheus,
      etcdNoLeaderInstancesSeenByPrometheus,
      etcdDownCountSeenByPrometheus,
      flappingNics,
    } = inputs;

    // 1. Per-node alerts
    for (const rec of nodeRecords) {
      const canScrape = prometheusCanScrapeNode.get(rec.nodeId) ?? rec.reachable;
      const bond = bondsByNode.get(rec.nodeId);

      // 1a. NodeBondingDegraded: ONLY while scrapeable AND bond is degraded (at least one member down,
      // and node still has network so node-exporter can be scraped).
      // A fully cut-off node cannot be scraped, so NodeBondingDegraded CANNOT fire for it.
      const bondDegradedHolds = Boolean(canScrape && bond && bond.status === "degraded");
      this.evaluateCondition({
        id: `alert-bond-degraded-${rec.nodeId}`,
        name: "NodeBondingDegraded",
        severity: "warning",
        nodeId: rec.nodeId,
        holds: bondDegradedHolds,
        forSeconds: ALERT_FOR_SECONDS.NodeBondingDegraded,
        dt,
        simSeconds,
        message: formatNodeBondingDegradedAlert(bond?.name ?? "bond0", rec.nodeName),
        events,
      });

      // 1b. KubeNodeNotReady: Ready != True AND NOT cordoned (for: 15m).
      const notReadyHolds = rec.readyCondition !== "True" && !rec.cordoned;
      this.evaluateCondition({
        id: `alert-kube-node-not-ready-${rec.nodeId}`,
        name: "KubeNodeNotReady",
        severity: "warning",
        nodeId: rec.nodeId,
        holds: notReadyHolds,
        forSeconds: ALERT_FOR_SECONDS.KubeNodeNotReady,
        dt,
        simSeconds,
        message: formatKubeNodeNotReadyAlert(rec.nodeName),
        events,
      });

      // 1c. KubeNodeUnreachable: unreachable:NoSchedule taint present (cordoned or not, for: 15m).
      const unreachableTaintHolds = rec.noScheduleAppliedAt !== undefined;
      this.evaluateCondition({
        id: `alert-kube-node-unreachable-${rec.nodeId}`,
        name: "KubeNodeUnreachable",
        severity: "warning",
        nodeId: rec.nodeId,
        holds: unreachableTaintHolds,
        forSeconds: ALERT_FOR_SECONDS.KubeNodeUnreachable,
        dt,
        simSeconds,
        message: formatKubeNodeUnreachableAlert(rec.nodeName),
        events,
      });

      // 1d. KubeNodeReadinessFlapping: Ready changed > 2 times in last 15m, not cordoned (for: 15m).
      const recentTransitions = rec.readyTransitionTimestamps.filter(
        (t) => simSeconds - t <= 900,
      ).length;
      const readinessFlappingHolds = !rec.cordoned && recentTransitions > 2;
      this.evaluateCondition({
        id: `alert-kube-node-readiness-flapping-${rec.nodeId}`,
        name: "KubeNodeReadinessFlapping",
        severity: "warning",
        nodeId: rec.nodeId,
        holds: readinessFlappingHolds,
        forSeconds: ALERT_FOR_SECONDS.KubeNodeReadinessFlapping,
        dt,
        simSeconds,
        message: formatKubeNodeReadinessFlappingAlert(rec.nodeName, recentTransitions),
        events,
      });
    }

    // 2. NodeNetworkInterfaceFlapping (member NICs ens1f0 / ens1f1 only; never bond0 / br-ex; for: 2m).
    const activeFlapIds = new Set<Id>();
    for (const sample of flappingNics) {
      if (sample.device.startsWith("bond") || sample.device === "br-ex") continue;
      const canScrape = prometheusCanScrapeNode.get(sample.nodeId) ?? true;
      const alertId = `alert-nic-flapping-${sample.nodeId}-${sample.device}`;
      activeFlapIds.add(alertId);
      const exporterPod = `node-exporter-${sample.nodeId.replace("worker-", "w").replace("cp-", "c")}k9m`;
      this.evaluateCondition({
        id: alertId,
        name: "NodeNetworkInterfaceFlapping",
        severity: "warning",
        nodeId: sample.nodeId,
        holds: canScrape && sample.changesInLast2Min > 2,
        forSeconds: ALERT_FOR_SECONDS.NodeNetworkInterfaceFlapping,
        dt,
        simSeconds,
        message: formatNodeNetworkInterfaceFlappingAlert(sample.device, exporterPod),
        events,
      });
    }
    // Clear any previously tracked NIC flapping alerts no longer in flappingNics.
    for (const alertId of Array.from(this.timers.keys())) {
      if (alertId.startsWith("alert-nic-flapping-") && !activeFlapIds.has(alertId)) {
        this.evaluateCondition({
          id: alertId,
          name: "NodeNetworkInterfaceFlapping",
          severity: "warning",
          holds: false,
          forSeconds: ALERT_FOR_SECONDS.NodeNetworkInterfaceFlapping,
          dt,
          simSeconds,
          message: "",
          events,
        });
      }
    }

    // 3. etcd alerts (evaluated from Prometheus on workers).
    // 3a. etcdInsufficientMembers (for: 3m, critical): fewer than majority (2 of 3) up with a leader.
    this.evaluateCondition({
      id: "alert-etcd-insufficient-members",
      name: "etcdInsufficientMembers",
      severity: "critical",
      holds: etcdMembersWithLeaderSeenByPrometheus < 2,
      forSeconds: ALERT_FOR_SECONDS.etcdInsufficientMembers,
      dt,
      simSeconds,
      message: formatEtcdInsufficientMembersAlert(etcdMembersWithLeaderSeenByPrometheus),
      events,
    });

    // 3b. etcdNoLeader (for: 1m, critical): only when a scrapeable member reports no leader.
    const noLeaderIds = new Set<Id>();
    for (const instance of etcdNoLeaderInstancesSeenByPrometheus) {
      const id = `alert-etcd-no-leader-${instance}`;
      noLeaderIds.add(id);
      this.evaluateCondition({
        id,
        name: "etcdNoLeader",
        severity: "critical",
        nodeId: instance,
        holds: true,
        forSeconds: ALERT_FOR_SECONDS.etcdNoLeader,
        dt,
        simSeconds,
        message: formatEtcdNoLeaderAlert(instance),
        events,
      });
    }
    for (const id of Array.from(this.timers.keys())) {
      if (id.startsWith("alert-etcd-no-leader-") && !noLeaderIds.has(id)) {
        this.evaluateCondition({
          id,
          name: "etcdNoLeader",
          severity: "critical",
          holds: false,
          forSeconds: ALERT_FOR_SECONDS.etcdNoLeader,
          dt,
          simSeconds,
          message: "",
          events,
        });
      }
    }

    // 3c. etcdMembersDown (for: 20m, critical)
    this.evaluateCondition({
      id: "alert-etcd-members-down",
      name: "etcdMembersDown",
      severity: "critical",
      holds: etcdDownCountSeenByPrometheus > 0,
      forSeconds: ALERT_FOR_SECONDS.etcdMembersDown,
      dt,
      simSeconds,
      message: formatEtcdMembersDownAlert(etcdDownCountSeenByPrometheus),
      events,
    });
  }

  private evaluateCondition(params: {
    id: Id;
    name: string;
    severity: AlertState["severity"];
    nodeId?: Id;
    holds: boolean;
    forSeconds: number;
    dt: number;
    simSeconds: number;
    message: string;
    events: SimEvent[];
  }): void {
    const existing = this.timers.get(params.id) ?? { elapsed: 0, active: false };
    if (params.holds) {
      existing.elapsed += Math.max(0, params.dt);
      if (!existing.active && existing.elapsed >= params.forSeconds - 1e-6) {
        existing.active = true;
        const alert: AlertState = {
          id: params.id,
          name: params.name,
          severity: params.severity,
          message: params.message,
          firedAtSimSeconds: params.simSeconds,
          ...(params.nodeId !== undefined ? { nodeId: params.nodeId } : {}),
        };
        this.activeAlerts.set(params.id, alert);
        this.history.push({
          id: alert.id,
          name: alert.name,
          nodeId: alert.nodeId,
          firedAt: params.simSeconds,
          message: alert.message,
        });
        params.events.push({ type: "alert-fired", at: params.simSeconds, alert });
      }
      this.timers.set(params.id, existing);
    } else {
      if (existing.active) {
        this.activeAlerts.delete(params.id);
        for (let i = this.history.length - 1; i >= 0; i--) {
          const entry = this.history[i];
          if (entry && entry.id === params.id && entry.resolvedAt === undefined) {
            entry.resolvedAt = params.simSeconds;
            break;
          }
        }
        params.events.push({ type: "alert-resolved", at: params.simSeconds, alertId: params.id });
      }
      this.timers.delete(params.id);
    }
  }
}
