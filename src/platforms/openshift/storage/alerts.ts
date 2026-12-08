import type {
  AlertState,
  Id,
  SimEvent,
  StorageClusterState,
  StorageHealthCheck,
} from "../../../core/contracts";
import type { StorageEngine } from "../../../core/storage";
import type { NodeLifecycleRecord } from "../../kubernetes/nodeLifecycle";
import {
  formatCephClusterErrorAlert,
  formatCephClusterReadOnlyAlert,
  formatCephClusterWarningAlert,
  formatCephDataRecoveryTakingTooLongAlert,
  formatCephMonQuorumAtRiskAlert,
  formatCephNodeDownAlert,
  formatCephOsdCriticallyFullAlert,
  formatCephOsdDiskNotRespondingAlert,
  formatCephOsdDiskUnavailableAlert,
  formatCephOsdDownAlert,
  formatCephOsdNearFullAlert,
  type MonitorStatusInfo,
} from "./outputFormatters";

/**
 * OpenShift Data Foundation 4.22 PrometheusRule `prometheus-ceph-rules` evaluator.
 * Strictly implements docs/openshift-storage-facts.md §8 including exact `for:` durations
 * and all non-firing conditions:
 *
 * - CephOSDDown (`for: 5m`, warning): health check `OSD_DOWN` present (clears once out).
 * - CephOSDDiskNotResponding (`for: 15m`, critical): OSD `in` AND `down` for 15m.
 *   MUST NOT fire for a plain disk failure (auto-out at 10m clears `in` before 15m!).
 * - CephOSDDiskUnavailable (`for: 1m`, critical): OSD `out` AND `down` for 1m.
 * - CephClusterWarningState (`for: 15m`, warning): health === `HEALTH_WARN` for 15m.
 * - CephClusterErrorState (`for: 10m`, critical): health === `HEALTH_ERR` for 10m.
 * - CephOSDNearFull (`for: 40s`, warning): OSD >= 75% used.
 * - CephOSDCriticallyFull (`for: 40s`, critical): OSD >= 80% used.
 * - CephClusterReadOnly (`for: 0s`, critical): OSD_FULL (85% full ratio reached, writes stopped).
 * - CephDataRecoveryTakingTooLong (`for: 2h`, warning): undersized PGs for 2h.
 * - CephMonQuorumAtRisk (`for: 15m`, critical): mons in quorum <= floor(n/2)+1 for 15m.
 * - CephNodeDown (`for: 30s`, critical): storage node not Ready for 30s.
 */

export const STORAGE_ALERT_FOR_SECONDS = {
  CephOSDDown: 300, // 5m
  CephOSDDiskNotResponding: 900, // 15m
  CephOSDDiskUnavailable: 60, // 1m
  CephClusterWarningState: 900, // 15m
  CephClusterErrorState: 600, // 10m
  CephOSDNearFull: 40, // 40s
  CephOSDCriticallyFull: 40, // 40s
  CephClusterReadOnly: 0, // immediate once OSD_FULL
  CephDataRecoveryTakingTooLong: 7200, // 2h
  CephMonQuorumAtRisk: 900, // 15m
  CephNodeDown: 30, // 30s
} as const;

export interface StorageAlertHistoryEntry {
  id: Id;
  name: string;
  nodeId?: Id;
  firedAt: number;
  resolvedAt?: number;
  message: string;
}

interface PendingTimer {
  elapsed: number;
  active: boolean;
}

export interface StorageAlertStepInput {
  dt: number;
  simSeconds: number;
  engine: StorageEngine;
  health: StorageClusterState["health"];
  checks: readonly StorageHealthCheck[];
  monitors: readonly MonitorStatusInfo[];
  storageNodeRecords: readonly Readonly<NodeLifecycleRecord>[];
}

export class StorageAlertEvaluator {
  private readonly timers = new Map<Id, PendingTimer>();
  private readonly activeAlerts = new Map<Id, AlertState>();
  private readonly history: StorageAlertHistoryEntry[] = [];

  getActiveAlerts(): AlertState[] {
    return Array.from(this.activeAlerts.values()).map((a) => ({ ...a }));
  }

  getHistory(): readonly StorageAlertHistoryEntry[] {
    return this.history;
  }

  hasAlertEverFired(name: string): boolean {
    return this.history.some((h) => h.name === name);
  }

  isAlertActive(alertId: Id): boolean {
    return this.activeAlerts.has(alertId);
  }

  step(input: StorageAlertStepInput, events: SimEvent[]): void {
    const { dt, simSeconds, engine, health, checks, monitors, storageNodeRecords } = input;
    const ratios = engine.getConfig().ratios;
    const osds = engine.getOsds();
    const pgs = engine.getPlacementGroups();

    // 1. CephOSDDown (for: 5m, warning): health check OSD_DOWN present.
    const hasOsdDownCheck = checks.some((c) => c.code === "OSD_DOWN");
    this.eval({
      id: "alert-ceph-osd-down",
      name: "CephOSDDown",
      severity: "warning",
      holds: hasOsdDownCheck,
      forSeconds: STORAGE_ALERT_FOR_SECONDS.CephOSDDown,
      dt,
      simSeconds,
      message: formatCephOsdDownAlert(),
      events,
    });

    // 2. Per-OSD alerts: CephOSDDiskNotResponding, CephOSDDiskUnavailable, NearFull, CriticallyFull.
    const seenOsdIds = new Set<number>();
    for (const osd of osds) {
      seenOsdIds.add(osd.id);

      // CephOSDDiskNotResponding: OSD `in` AND `down` for 15m (never fires on plain disk failure!).
      const notRespondingHolds = osd.status === "down" && osd.in && !osd.up;
      this.eval({
        id: `alert-ceph-disk-not-responding-${osd.id}`,
        name: "CephOSDDiskNotResponding",
        severity: "critical",
        nodeId: osd.nodeId,
        holds: notRespondingHolds,
        forSeconds: STORAGE_ALERT_FOR_SECONDS.CephOSDDiskNotResponding,
        dt,
        simSeconds,
        message: formatCephOsdDiskNotRespondingAlert(osd.devicePath, osd.nodeId),
        events,
      });

      // CephOSDDiskUnavailable: OSD `out` AND `down` for 1m (clears once removed/destroyed).
      const unavailableHolds = osd.status === "down" && !osd.in && !osd.up;
      this.eval({
        id: `alert-ceph-disk-unavailable-${osd.id}`,
        name: "CephOSDDiskUnavailable",
        severity: "critical",
        nodeId: osd.nodeId,
        holds: unavailableHolds,
        forSeconds: STORAGE_ALERT_FOR_SECONDS.CephOSDDiskUnavailable,
        dt,
        simSeconds,
        message: formatCephOsdDiskUnavailableAlert(osd.devicePath, osd.nodeId),
        events,
      });

      // CephOSDNearFull (for: 40s, warning): OSD >= 75% used (and up & in).
      const nearFullHolds = osd.up && osd.in && osd.usedFraction >= ratios.nearfull - 1e-6;
      this.eval({
        id: `alert-ceph-osd-nearfull-${osd.id}`,
        name: "CephOSDNearFull",
        severity: "warning",
        nodeId: osd.nodeId,
        holds: nearFullHolds,
        forSeconds: STORAGE_ALERT_FOR_SECONDS.CephOSDNearFull,
        dt,
        simSeconds,
        message: formatCephOsdNearFullAlert(osd.id, osd.deviceClass, osd.nodeId),
        events,
      });

      // CephOSDCriticallyFull (for: 40s, critical): OSD >= 80% used (and up & in).
      const critFullHolds = osd.up && osd.in && osd.usedFraction >= ratios.backfillfull - 1e-6;
      this.eval({
        id: `alert-ceph-osd-critfull-${osd.id}`,
        name: "CephOSDCriticallyFull",
        severity: "critical",
        nodeId: osd.nodeId,
        holds: critFullHolds,
        forSeconds: STORAGE_ALERT_FOR_SECONDS.CephOSDCriticallyFull,
        dt,
        simSeconds,
        message: formatCephOsdCriticallyFullAlert(osd.id, osd.deviceClass, osd.nodeId),
        events,
      });
    }

    // 3. CephClusterWarningState (for: 15m, warning) & CephClusterErrorState (for: 10m, critical).
    this.eval({
      id: "alert-ceph-cluster-warning",
      name: "CephClusterWarningState",
      severity: "warning",
      holds: health === "HEALTH_WARN",
      forSeconds: STORAGE_ALERT_FOR_SECONDS.CephClusterWarningState,
      dt,
      simSeconds,
      message: formatCephClusterWarningAlert(),
      events,
    });

    this.eval({
      id: "alert-ceph-cluster-error",
      name: "CephClusterErrorState",
      severity: "critical",
      holds: health === "HEALTH_ERR",
      forSeconds: STORAGE_ALERT_FOR_SECONDS.CephClusterErrorState,
      dt,
      simSeconds,
      message: formatCephClusterErrorAlert(),
      events,
    });

    // 4. CephClusterReadOnly: OSD_FULL reached (85%).
    const isReadOnly = checks.some((c) => c.code === "OSD_FULL");
    this.eval({
      id: "alert-ceph-cluster-readonly",
      name: "CephClusterReadOnly",
      severity: "critical",
      holds: isReadOnly,
      forSeconds: STORAGE_ALERT_FOR_SECONDS.CephClusterReadOnly,
      dt,
      simSeconds,
      message: formatCephClusterReadOnlyAlert(),
      events,
    });

    // 5. CephDataRecoveryTakingTooLong (for: 2h, warning): undersized PGs.
    const hasUndersizedPgs = pgs.some((pg) => pg.stateFlags.includes("undersized"));
    this.eval({
      id: "alert-ceph-recovery-too-long",
      name: "CephDataRecoveryTakingTooLong",
      severity: "warning",
      holds: hasUndersizedPgs,
      forSeconds: STORAGE_ALERT_FOR_SECONDS.CephDataRecoveryTakingTooLong,
      dt,
      simSeconds,
      message: formatCephDataRecoveryTakingTooLongAlert(),
      events,
    });

    // 6. CephMonQuorumAtRisk (for: 15m, critical): mons in quorum <= floor(n/2) + 1 (and < n).
    // For 3 mons: floor(3/2)+1 = 2, so losing 1 mon puts quorum at 2 <= 2.
    const inQuorumCount = monitors.filter((m) => m.inQuorum).length;
    const quorumRiskThreshold = Math.floor(monitors.length / 2) + 1;
    const quorumAtRiskHolds =
      monitors.length > 1 && inQuorumCount < monitors.length && inQuorumCount <= quorumRiskThreshold;
    this.eval({
      id: "alert-ceph-mon-quorum-at-risk",
      name: "CephMonQuorumAtRisk",
      severity: "critical",
      holds: quorumAtRiskHolds,
      forSeconds: STORAGE_ALERT_FOR_SECONDS.CephMonQuorumAtRisk,
      dt,
      simSeconds,
      message: formatCephMonQuorumAtRiskAlert(),
      events,
    });

    // 7. CephNodeDown (for: 30s, critical): a storage node is not Ready.
    for (const rec of storageNodeRecords) {
      const nodeDownHolds = rec.readyCondition !== "True";
      this.eval({
        id: `alert-ceph-node-down-${rec.nodeId}`,
        name: "CephNodeDown",
        severity: "critical",
        nodeId: rec.nodeId,
        holds: nodeDownHolds,
        forSeconds: STORAGE_ALERT_FOR_SECONDS.CephNodeDown,
        dt,
        simSeconds,
        message: formatCephNodeDownAlert(rec.nodeName),
        events,
      });
    }
  }

  private eval(params: {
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
    const existing = this.timers.get(params.id);
    if (params.holds) {
      const timer: PendingTimer = existing
        ? { elapsed: existing.elapsed + Math.max(0, params.dt), active: existing.active }
        : { elapsed: 0, active: false };
      if (!timer.active && timer.elapsed >= params.forSeconds - 1e-6) {
        timer.active = true;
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
      this.timers.set(params.id, timer);
    } else {
      if (existing?.active) {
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
