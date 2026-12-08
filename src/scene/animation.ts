import * as THREE from "three";
import {
  WORKLOAD_PALETTE,
  type ClusterSnapshot,
  type Id,
  type NodeLifecycle,
  type NodeState,
  type PodPhase,
  type PowerState,
  type SimEvent,
  type TrustLink,
} from "../core/contracts";
import {
  classifyCaGenerations,
  classifyNodeTrust,
  createCaGenerationMemory,
  getTrustLinkStatusColor,
  resetCaGenerationMemory,
  type CaClassificationResult,
  type CaGenerationMemory,
} from "./trust";
import {
  VM_POD_SCALE,
  clamp,
  computePodShelfPosition,
  computeVisualDurations,
  computeVmPodPosition,
  easeInOutCubic,
  evaluateFlightArc,
  isNodeActiveFocus,
  isNodeFailedState,
  isNodeUpdatingOrFaulted,
  isVmNode,
  type ActiveMoveEndpoint,
  type DatacenterLayout,
  type VmLayoutData,
} from "./layout";

export interface PodFlight {
  podId: Id;
  workloadId: Id;
  colorHex: string;
  fromNodeId: Id | null;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3 | null;
  fromScale: number;
  toScale: number;
  toNodeId: Id | null;
  toPending: boolean;
  fadeOut: boolean;
  elapsed: number;
  duration: number;
  awaitingTargetElapsed: number;
}

export interface NodeMoveHighlight {
  nodeId: Id;
  role: "source" | "destination";
  colorHex: string;
  untilRealTime: number;
  duration: number;
}

interface TrackedNodeMove {
  fromNodeId: Id;
  toNodeId: Id | null;
  toPending: boolean;
  expiresAt: number;
}

export interface RenderedPodInstance {
  podId: Id;
  workloadId: Id;
  colorHex: string;
  position: THREE.Vector3;
  scale: number;
  inFlight: boolean;
  highlighted: boolean;
  evacuating: boolean;
  unreachable: boolean;
  terminating: boolean;
  storageBlocked: boolean;
  suspect: boolean;
  crashed: boolean;
  crashCount: number;
  restartInSeconds: number | null;
}

export interface ActiveFlightArc {
  podId: Id;
  colorHex: string;
  from: THREE.Vector3;
  to: THREE.Vector3;
  progress: number;
  fadeOut: boolean;
}

export interface DrainBlockHighlight {
  nodeId: Id;
  workloadId: Id;
  untilRealTime: number;
}

export interface VmAnimVisualState {
  scale: number;
  opacity: number;
  ghostOpacity: number;
  pulse: number;
}

export interface RenderedDissolvingPod {
  podId: Id;
  workloadId: Id;
  workloadName: string;
  colorHex: string;
  position: THREE.Vector3;
  scale: number;
  opacity: number;
  progress: number;
}

export interface RenderedDissolvingLabel {
  id: string;
  workloadId: Id;
  workloadName: string;
  colorHex: string;
  position: THREE.Vector3;
  opacity: number;
  progress: number;
  labelText: string;
}

export interface RestoreRewindState {
  backupId: Id;
  backupLabel?: string;
  progress: number;
  strength: number;
  removedWorkloadCount: number;
}

interface DissolvingPodEntry {
  podId: Id;
  workloadId: Id;
  workloadName: string;
  colorHex: string;
  originPos: THREE.Vector3;
  baseScale: number;
  elapsed: number;
  duration: number;
}

interface DissolvingLabelEntry {
  id: string;
  workloadId: Id;
  workloadName: string;
  colorHex: string;
  anchorPos: THREE.Vector3;
  elapsed: number;
  duration: number;
  labelText: string;
}

interface RestoreRewindEntry {
  backupId: Id;
  backupLabel?: string;
  startRealTime: number;
  duration: number;
  removedWorkloadCount: number;
}

interface EvacuationOrigin {
  workloadId: Id;
  sourcePodId: Id;
  fromNodeId: Id;
  fromPos: THREE.Vector3;
  fromScale: number;
  expiresAt: number;
}

export class SceneAnimationState {
  private realTime = 0;
  private playbackSpeed = 1;
  private lastSimSeconds = -1;

  private flights = new Map<Id, PodFlight>();
  private renderedPodPos = new Map<Id, THREE.Vector3>();
  private renderedPodScale = new Map<Id, number>();
  private lastPodLocationKey = new Map<Id, string>();
  private lastPodWorkload = new Map<Id, Id>();
  private lastPodPhase = new Map<Id, PodPhase>();
  private lastNodeVersion = new Map<Id, string>();
  private lastNodeLifecycle = new Map<Id, NodeLifecycle>();
  private lastNodePower = new Map<Id, PowerState>();
  private lastNodeActivity = new Map<Id, string>();
  private lastWorkloadMeta = new Map<Id, { name: string; colorHex: string }>();
  private guestVmWorkloadIds = new Set<Id>();
  private evacuationOrigins: EvacuationOrigin[] = [];
  private launchedSuspectIds = new Set<Id>();
  private crashFlashUntil = new Map<Id, number>();

  private arrivalBounceUntil = new Map<Id, number>();
  private versionFlashUntil = new Map<Id, number>();
  private readyFlashUntil = new Map<Id, number>();
  private cordonFlashUntil = new Map<Id, number>();
  private focusFlashUntil = new Map<Id, number>();
  private drainBlockByNode = new Map<Id, DrainBlockHighlight>();
  private moveHighlightByNode = new Map<Id, NodeMoveHighlight>();
  private trackedNodeMoves: TrackedNodeMove[] = [];
  private smoothedNodeProgress = new Map<Id, number>();
  private fallbackUpdatingElapsed = new Map<Id, number>();
  private recreateElapsed = new Map<Id, number>();
  private materializeFlashUntil = new Map<Id, { until: number; duration: number }>();

  private reprovisionEligible = new Set<Id>();
  private reprovisioningNodes = new Set<Id>();

  private restoreRewind: RestoreRewindEntry | null = null;
  private dissolvingPods = new Map<Id, DissolvingPodEntry>();
  private dissolvingLabels: DissolvingLabelEntry[] = [];
  private dissolvingWorkloadIds = new Set<Id>();

  private recentActiveNodes: Id[] = [];
  private finishedWaveStart: number | null = null;

  private caMemory: CaGenerationMemory = createCaGenerationMemory();
  private lastCaClassification: CaClassificationResult | null = null;
  private lastNodeTrustSig = new Map<Id, string>();
  private trustFlashUntil = new Map<
    Id,
    { until: number; duration: number; colorHex: string }
  >();
  private trustLinkVisuals = new Map<
    Id,
    {
      color: THREE.Color;
      targetColor: THREE.Color;
      radiusScale: number;
      targetRadiusScale: number;
      lastStatus: TrustLink["status"];
    }
  >();

  setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = Number.isFinite(speed) ? Math.max(1, speed) : 1;
  }

  getRealTime(): number {
    return this.realTime;
  }

  getRecentActiveNodes(): readonly Id[] {
    return this.recentActiveNodes;
  }

  reset(): void {
    this.flights.clear();
    this.renderedPodPos.clear();
    this.renderedPodScale.clear();
    this.lastPodLocationKey.clear();
    this.lastPodWorkload.clear();
    this.lastPodPhase.clear();
    this.lastNodeVersion.clear();
    this.lastNodeLifecycle.clear();
    this.lastNodePower.clear();
    this.lastNodeActivity.clear();
    this.lastWorkloadMeta.clear();
    this.guestVmWorkloadIds.clear();
    this.evacuationOrigins = [];
    this.launchedSuspectIds.clear();
    this.crashFlashUntil.clear();
    this.arrivalBounceUntil.clear();
    this.versionFlashUntil.clear();
    this.readyFlashUntil.clear();
    this.cordonFlashUntil.clear();
    this.focusFlashUntil.clear();
    this.drainBlockByNode.clear();
    this.moveHighlightByNode.clear();
    this.trackedNodeMoves = [];
    this.smoothedNodeProgress.clear();
    this.fallbackUpdatingElapsed.clear();
    this.recreateElapsed.clear();
    this.materializeFlashUntil.clear();
    this.reprovisionEligible.clear();
    this.reprovisioningNodes.clear();
    this.restoreRewind = null;
    this.dissolvingPods.clear();
    this.dissolvingLabels = [];
    this.dissolvingWorkloadIds.clear();
    this.recentActiveNodes = [];
    this.finishedWaveStart = null;
    this.lastSimSeconds = -1;
    resetCaGenerationMemory(this.caMemory);
    this.lastCaClassification = null;
    this.lastNodeTrustSig.clear();
    this.trustFlashUntil.clear();
    this.trustLinkVisuals.clear();
  }

  handleEvents(
    events: readonly SimEvent[],
    snapshot: ClusterSnapshot | null,
    layout: DatacenterLayout | null,
    vmLayout: VmLayoutData | null = null,
    pendingOriginOverride: THREE.Vector3 | null = null,
  ): void {
    if (events.length === 0) return;

    const pendingTargetOrigin = pendingOriginOverride ?? layout?.pendingOrigin ?? null;
    const durations = computeVisualDurations(this.playbackSpeed);
    const workloadColorById = buildWorkloadColorMap(snapshot);
    const isGuestVmPod = (podId: Id): boolean => {
      const podInSnap = snapshot?.pods.find((p) => p.id === podId);
      const wlId = podInSnap?.workloadId ?? this.lastPodWorkload.get(podId);
      if (!wlId) return false;
      if (this.guestVmWorkloadIds.has(wlId)) return true;
      return Boolean(snapshot?.workloads.some((w) => w.id === wlId && Boolean(w.vm)));
    };
    const unmatchedEvictions: PodFlight[] = [];

    for (const ev of events) {
      switch (ev.type) {
        case "node-lifecycle": {
          if (
            ev.to === "cordoned" ||
            ev.to === "draining" ||
            ev.to === "stopping" ||
            ev.to === "recreating" ||
            ev.to === "starting" ||
            ev.to === "updating" ||
            ev.to === "rebooting" ||
            ev.to === "post" ||
            ev.to === "not-ready" ||
            ev.to === "failed"
          ) {
            this.pushRecentActiveNode(ev.nodeId);
          }
          if (ev.to === "cordoned") {
            this.cordonFlashUntil.set(
              ev.nodeId,
              this.realTime + durations.versionFlashSeconds,
            );
          }
          if (ev.to === "failed") {
            this.reprovisionEligible.add(ev.nodeId);
            this.reprovisioningNodes.delete(ev.nodeId);
          }
          if (
            (ev.from === "failed" || this.reprovisionEligible.has(ev.nodeId)) &&
            (ev.to === "post" ||
              ev.to === "updating" ||
              ev.to === "starting" ||
              ev.to === "not-ready")
          ) {
            this.reprovisioningNodes.add(ev.nodeId);
          }
          if (ev.to === "ready" && ev.from !== "ready") {
            this.readyFlashUntil.set(
              ev.nodeId,
              this.realTime + durations.readyFlashSeconds,
            );
            this.drainBlockByNode.delete(ev.nodeId);
            this.reprovisionEligible.delete(ev.nodeId);
            this.reprovisioningNodes.delete(ev.nodeId);
          }
          if (
            (ev.to === "updating" || ev.to === "post" || ev.to === "starting") &&
            ev.from !== ev.to
          ) {
            this.smoothedNodeProgress.set(ev.nodeId, 0);
            this.fallbackUpdatingElapsed.set(ev.nodeId, 0);
          }
          if (ev.to === "recreating" && ev.from !== "recreating") {
            this.recreateElapsed.set(ev.nodeId, 0);
          }
          if (ev.from === "recreating" && ev.to !== "recreating" && ev.to !== "failed") {
            this.recreateElapsed.delete(ev.nodeId);
            this.materializeFlashUntil.set(ev.nodeId, {
              until: this.realTime + durations.vmMaterializeSeconds,
              duration: durations.vmMaterializeSeconds,
            });
          }
          if (ev.to !== "draining" && ev.to !== "cordoned") {
            this.drainBlockByNode.delete(ev.nodeId);
          }
          break;
        }

        case "node-version": {
          this.versionFlashUntil.set(
            ev.nodeId,
            this.realTime + durations.versionFlashSeconds,
          );
          break;
        }

        case "drain-blocked": {
          this.pushRecentActiveNode(ev.nodeId);
          this.drainBlockByNode.set(ev.nodeId, {
            nodeId: ev.nodeId,
            workloadId: ev.workloadId,
            untilRealTime: this.realTime + durations.drainPulseSeconds * 2.5,
          });
          break;
        }

        case "alert-fired": {
          if (ev.alert.nodeId) {
            this.pushRecentActiveNode(ev.alert.nodeId);
          }
          break;
        }

        case "pod-evacuating": {
          if (isGuestVmPod(ev.podId)) break;
          const podInSnap = snapshot?.pods.find((p) => p.id === ev.podId);
          const workloadId =
            podInSnap?.workloadId ?? this.lastPodWorkload.get(ev.podId) ?? "";
          const colorHex =
            workloadColorById.get(workloadId) ?? WORKLOAD_PALETTE[0];
          const fromPos = this.resolveEvictionOrigin(
            ev.podId,
            ev.nodeId,
            layout,
            vmLayout,
          );
          const fromScale = this.resolveNodePodScale(ev.nodeId, vmLayout);
          this.evacuationOrigins.push({
            workloadId,
            sourcePodId: ev.podId,
            fromNodeId: ev.nodeId,
            fromPos,
            fromScale,
            expiresAt: this.realTime + Math.max(2.0, durations.podFlightSeconds * 3),
          });
          this.recordMoveHighlight(ev.nodeId, "source", colorHex, durations.podFlightSeconds);
          break;
        }

        case "pod-evicted": {
          if (isGuestVmPod(ev.podId)) break;
          // Capacity visuals animate node-pressure husks and preemption fade-outs directly.
          if (ev.reason === "node-pressure" || ev.reason === "preemption") {
            break;
          }
          const fromPos = this.resolveEvictionOrigin(
            ev.podId,
            ev.fromNodeId,
            layout,
            vmLayout,
          );
          const fromScale = this.resolveNodePodScale(ev.fromNodeId, vmLayout);
          const workloadId = this.lastPodWorkload.get(ev.podId) ?? "";
          const colorHex =
            workloadColorById.get(workloadId) ?? WORKLOAD_PALETTE[0];
          const flight: PodFlight = {
            podId: ev.podId,
            workloadId,
            colorHex,
            fromNodeId: ev.fromNodeId,
            fromPos,
            toPos: null,
            fromScale,
            toScale: fromScale,
            toNodeId: null,
            toPending: false,
            fadeOut: false,
            elapsed: 0,
            duration: durations.podFlightSeconds,
            awaitingTargetElapsed: 0,
          };
          this.flights.set(ev.podId, flight);
          unmatchedEvictions.push(flight);
          this.recordMoveHighlight(ev.fromNodeId, "source", colorHex, durations.podFlightSeconds);
          break;
        }

        case "pod-scheduled": {
          if (isGuestVmPod(ev.podId)) break;
          const toScale = this.resolveNodePodScale(ev.toNodeId, vmLayout);
          const existing = this.flights.get(ev.podId);
          if (existing && !existing.fadeOut) {
            existing.toNodeId = ev.toNodeId;
            existing.toPending = false;
            existing.toScale = toScale;
            existing.toPos = this.estimateNodeSlot(ev.toNodeId, layout, vmLayout);
            const idx = unmatchedEvictions.indexOf(existing);
            if (idx >= 0) unmatchedEvictions.splice(idx, 1);
            this.recordTrackedMove(existing.fromNodeId, ev.toNodeId, false, existing.colorHex, durations.podFlightSeconds);
            break;
          }

          // Check if an unmatched eviction in the same batch created a replacement pod
          const podInSnap = snapshot?.pods.find((p) => p.id === ev.podId);
          const replacementWl =
            podInSnap?.workloadId ?? this.lastPodWorkload.get(ev.podId) ?? "";
          const pairedIdx = findMatchingUnmatchedEviction(
            unmatchedEvictions,
            replacementWl,
          );
          if (pairedIdx >= 0) {
            const evicted = unmatchedEvictions.splice(pairedIdx, 1)[0]!;
            this.flights.delete(evicted.podId);
            const colorHex =
              workloadColorById.get(replacementWl) ?? evicted.colorHex;
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: replacementWl,
              colorHex,
              fromNodeId: evicted.fromNodeId,
              fromPos: evicted.fromPos.clone(),
              toPos: this.estimateNodeSlot(ev.toNodeId, layout, vmLayout),
              fromScale: evicted.fromScale,
              toScale,
              toNodeId: ev.toNodeId,
              toPending: false,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            this.recordTrackedMove(evicted.fromNodeId, ev.toNodeId, false, colorHex, durations.podFlightSeconds);
            break;
          }

          // Check if an evacuating pod spawned a replacement pod
          const evacOrigin = this.consumeEvacuationOrigin(replacementWl);
          if (evacOrigin) {
            const colorHex =
              workloadColorById.get(evacOrigin.workloadId) ??
              workloadColorById.get(replacementWl) ??
              WORKLOAD_PALETTE[0];
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: replacementWl || evacOrigin.workloadId,
              colorHex,
              fromNodeId: evacOrigin.fromNodeId,
              fromPos: evacOrigin.fromPos.clone(),
              toPos: this.estimateNodeSlot(ev.toNodeId, layout, vmLayout),
              fromScale: evacOrigin.fromScale,
              toScale,
              toNodeId: ev.toNodeId,
              toPending: false,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            this.recordTrackedMove(evacOrigin.fromNodeId, ev.toNodeId, false, colorHex, durations.podFlightSeconds);
            break;
          }

          // Check if a suspect pod on a dead cell spawned a replacement pod
          const suspectOrigin = this.consumeSuspectOrigin(
            snapshot,
            replacementWl,
            ev.toNodeId,
            layout,
            vmLayout,
          );
          if (suspectOrigin) {
            const colorHex =
              workloadColorById.get(replacementWl) ?? WORKLOAD_PALETTE[0];
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: replacementWl,
              colorHex,
              fromNodeId: suspectOrigin.fromNodeId,
              fromPos: suspectOrigin.fromPos,
              toPos: this.estimateNodeSlot(ev.toNodeId, layout, vmLayout),
              fromScale: suspectOrigin.fromScale,
              toScale,
              toNodeId: ev.toNodeId,
              toPending: false,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            this.recordTrackedMove(suspectOrigin.fromNodeId, ev.toNodeId, false, colorHex, durations.podFlightSeconds);
            break;
          }

          // Otherwise fly from its current rendered position (e.g. Pending -> Node)
          const knownPos = this.renderedPodPos.get(ev.podId);
          if (knownPos) {
            const colorHex =
              workloadColorById.get(replacementWl) ?? WORKLOAD_PALETTE[0];
            const prevLoc = this.lastPodLocationKey.get(ev.podId);
            const fromNodeId = prevLoc && prevLoc !== "__pending__" ? prevLoc : null;
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: replacementWl,
              colorHex,
              fromNodeId,
              fromPos: knownPos.clone(),
              toPos: this.estimateNodeSlot(ev.toNodeId, layout, vmLayout),
              fromScale: this.renderedPodScale.get(ev.podId) ?? 1,
              toScale,
              toNodeId: ev.toNodeId,
              toPending: false,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            this.recordTrackedMove(fromNodeId, ev.toNodeId, false, colorHex, durations.podFlightSeconds);
          }
          break;
        }

        case "pod-pending": {
          if (isGuestVmPod(ev.podId)) break;
          const existing = this.flights.get(ev.podId);
          if (existing && !existing.fadeOut) {
            existing.toNodeId = null;
            existing.toPending = true;
            existing.toScale = 1;
            existing.toPos = pendingTargetOrigin
              ? pendingTargetOrigin.clone().add(new THREE.Vector3(0, 0.16, 0))
              : existing.fromPos.clone();
            const idx = unmatchedEvictions.indexOf(existing);
            if (idx >= 0) unmatchedEvictions.splice(idx, 1);
            this.recordTrackedMove(existing.fromNodeId, null, true, existing.colorHex, durations.podFlightSeconds);
            break;
          }

          const podInSnap = snapshot?.pods.find((p) => p.id === ev.podId);
          const wl =
            podInSnap?.workloadId ?? this.lastPodWorkload.get(ev.podId) ?? "";
          const pairedIdx = findMatchingUnmatchedEviction(
            unmatchedEvictions,
            wl,
          );
          if (pairedIdx >= 0) {
            const evicted = unmatchedEvictions.splice(pairedIdx, 1)[0]!;
            this.flights.delete(evicted.podId);
            const colorHex = workloadColorById.get(wl) ?? evicted.colorHex;
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: wl,
              colorHex,
              fromNodeId: evicted.fromNodeId,
              fromPos: evicted.fromPos.clone(),
              toPos: pendingTargetOrigin
                ? pendingTargetOrigin.clone().add(new THREE.Vector3(0, 0.16, 0))
                : evicted.fromPos.clone(),
              fromScale: evicted.fromScale,
              toScale: 1,
              toNodeId: null,
              toPending: true,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            this.recordTrackedMove(evicted.fromNodeId, null, true, colorHex, durations.podFlightSeconds);
            break;
          }

          const evacOrigin = this.consumeEvacuationOrigin(wl);
          if (evacOrigin) {
            const colorHex =
              workloadColorById.get(evacOrigin.workloadId) ??
              workloadColorById.get(wl) ??
              WORKLOAD_PALETTE[0];
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: wl || evacOrigin.workloadId,
              colorHex,
              fromNodeId: evacOrigin.fromNodeId,
              fromPos: evacOrigin.fromPos.clone(),
              toPos: pendingTargetOrigin
                ? pendingTargetOrigin.clone().add(new THREE.Vector3(0, 0.16, 0))
                : evacOrigin.fromPos.clone(),
              fromScale: evacOrigin.fromScale,
              toScale: 1,
              toNodeId: null,
              toPending: true,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            this.recordTrackedMove(evacOrigin.fromNodeId, null, true, colorHex, durations.podFlightSeconds);
            break;
          }

          const suspectPendingOrigin = this.consumeSuspectOrigin(
            snapshot,
            wl,
            null,
            layout,
            vmLayout,
          );
          if (suspectPendingOrigin) {
            const colorHex = workloadColorById.get(wl) ?? WORKLOAD_PALETTE[0];
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: wl,
              colorHex,
              fromNodeId: suspectPendingOrigin.fromNodeId,
              fromPos: suspectPendingOrigin.fromPos,
              toPos: pendingTargetOrigin
                ? pendingTargetOrigin.clone().add(new THREE.Vector3(0, 0.16, 0))
                : suspectPendingOrigin.fromPos.clone(),
              fromScale: suspectPendingOrigin.fromScale,
              toScale: 1,
              toNodeId: null,
              toPending: true,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            this.recordTrackedMove(suspectPendingOrigin.fromNodeId, null, true, colorHex, durations.podFlightSeconds);
            break;
          }

          const knownPos = this.renderedPodPos.get(ev.podId);
          if (knownPos) {
            const colorHex = workloadColorById.get(wl) ?? WORKLOAD_PALETTE[0];
            const prevLoc = this.lastPodLocationKey.get(ev.podId);
            const fromNodeId = prevLoc && prevLoc !== "__pending__" ? prevLoc : null;
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: wl,
              colorHex,
              fromNodeId,
              fromPos: knownPos.clone(),
              toPos: pendingTargetOrigin
                ? pendingTargetOrigin.clone().add(new THREE.Vector3(0, 0.16, 0))
                : knownPos.clone(),
              fromScale: this.renderedPodScale.get(ev.podId) ?? 1,
              toScale: 1,
              toNodeId: null,
              toPending: true,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            this.recordTrackedMove(fromNodeId, null, true, colorHex, durations.podFlightSeconds);
          }
          break;
        }

        case "cluster-restored": {
          this.triggerClusterRestored(
            ev.backupId,
            ev.removedWorkloadIds,
            snapshot,
            layout,
            vmLayout,
            durations.restoreRewindSeconds,
            durations.restoreDissolveSeconds,
          );
          break;
        }

        case "disk-status": {
          const disk = snapshot?.datacenter.disks?.find((d) => d.id === ev.diskId);
          if (disk) {
            this.pushRecentActiveNode(disk.serverId);
          }
          break;
        }

        case "osd-status": {
          const osd = snapshot?.storage?.osds.find((o) => o.id === ev.osdId);
          if (osd) {
            this.pushRecentActiveNode(osd.nodeId);
          }
          break;
        }

        case "pod-crashed": {
          if (ev.nodeId) {
            this.pushRecentActiveNode(ev.nodeId);
          }
          this.crashFlashUntil.set(
            ev.podId,
            this.realTime + Math.max(0.55, durations.drainPulseSeconds),
          );
          break;
        }

        case "finished": {
          if (ev.success) {
            this.finishedWaveStart = this.realTime;
          }
          break;
        }

        default:
          break;
      }
    }
  }

  /**
   * Reconcile snapshot changes (version changes, un-evented pod moves, restarts).
   */
  syncSnapshot(
    snapshot: ClusterSnapshot,
    layout: DatacenterLayout,
    targetPositions: ReadonlyMap<Id, THREE.Vector3>,
    vmLayout: VmLayoutData | null = null,
    targetScales?: ReadonlyMap<Id, number>,
  ): void {
    // Detect rewind / restart / scenario swap and clear stale transient state.
    const isFirstSnapshot = this.lastSimSeconds < 0;
    const isRewind =
      !isFirstSnapshot && snapshot.simSeconds + 0.001 < this.lastSimSeconds;
    this.lastSimSeconds = snapshot.simSeconds;

    if (isRewind) {
      this.reset();
      this.lastSimSeconds = snapshot.simSeconds;
    }

    const durations = computeVisualDurations(this.playbackSpeed);
    const workloadColorById = buildWorkloadColorMap(snapshot);

    this.guestVmWorkloadIds.clear();
    for (const wl of snapshot.workloads) {
      if (wl.vm) {
        this.guestVmWorkloadIds.add(wl.id);
      }
      this.lastWorkloadMeta.set(wl.id, {
        name: wl.name,
        colorHex: workloadColorById.get(wl.id) ?? WORKLOAD_PALETTE[0],
      });
    }

    // Prune expired evacuation origins
    this.evacuationOrigins = this.evacuationOrigins.filter(
      (o) => o.expiresAt > this.realTime,
    );

    // Track node changes even if snapshot updated without explicit events
    const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
    for (const node of snapshot.nodes) {
      const prevVersion = this.lastNodeVersion.get(node.id);
      if (prevVersion !== undefined && prevVersion !== node.version) {
        this.versionFlashUntil.set(
          node.id,
          this.realTime + durations.versionFlashSeconds,
        );
      }
      this.lastNodeVersion.set(node.id, node.version);

      const prevLifecycle = this.lastNodeLifecycle.get(node.id);
      const prevPower = this.lastNodePower.get(node.id);
      if (!isVmNode(node)) {
        if (
          node.lifecycle === "failed" ||
          node.power === "faulted" ||
          (node.power === "off" && node.lifecycle !== "rebooting")
        ) {
          this.reprovisionEligible.add(node.id);
          if (node.lifecycle === "failed" || node.power === "faulted") {
            this.reprovisioningNodes.delete(node.id);
          }
        } else if (
          (this.reprovisionEligible.has(node.id) ||
            prevPower === "faulted" ||
            (prevPower === "off" && prevLifecycle !== "rebooting")) &&
          (node.lifecycle === "post" ||
            node.lifecycle === "updating" ||
            node.lifecycle === "starting" ||
            node.lifecycle === "not-ready")
        ) {
          this.reprovisioningNodes.add(node.id);
        } else if (node.lifecycle === "ready") {
          this.reprovisionEligible.delete(node.id);
          this.reprovisioningNodes.delete(node.id);
        }
      }
      this.lastNodePower.set(node.id, node.power);

      if (prevLifecycle !== undefined && prevLifecycle !== node.lifecycle) {
        if (isNodeUpdatingOrFaulted(node)) {
          this.pushRecentActiveNode(node.id);
        }
        if (node.lifecycle === "ready" && prevLifecycle !== "ready") {
          this.readyFlashUntil.set(
            node.id,
            this.realTime + durations.readyFlashSeconds,
          );
          this.drainBlockByNode.delete(node.id);
        }
        if (node.lifecycle === "cordoned") {
          this.cordonFlashUntil.set(
            node.id,
            this.realTime + durations.versionFlashSeconds,
          );
        }
        if (
          node.lifecycle === "updating" ||
          node.lifecycle === "post" ||
          node.lifecycle === "starting"
        ) {
          this.smoothedNodeProgress.set(node.id, node.progress ?? 0);
          this.fallbackUpdatingElapsed.set(node.id, 0);
        }
        if (node.lifecycle === "recreating") {
          this.recreateElapsed.set(node.id, 0);
        }
        if (
          prevLifecycle === "recreating" &&
          node.lifecycle !== "recreating" &&
          !isNodeFailedState(node)
        ) {
          this.recreateElapsed.delete(node.id);
          this.materializeFlashUntil.set(node.id, {
            until: this.realTime + durations.vmMaterializeSeconds,
            duration: durations.vmMaterializeSeconds,
          });
        }
      } else if (prevLifecycle === undefined && node.lifecycle === "recreating") {
        this.recreateElapsed.set(node.id, 0);
      }
      this.lastNodeLifecycle.set(node.id, node.lifecycle);

      const currentActivity = node.activity?.trim() ?? "";
      const prevActivity = this.lastNodeActivity.get(node.id);
      if (isNodeActiveFocus(node) && prevActivity !== currentActivity) {
        this.pushRecentActiveNode(node.id);
        if (!isFirstSnapshot && !isRewind && !prevActivity) {
          this.focusFlashUntil.set(
            node.id,
            this.realTime + durations.versionFlashSeconds,
          );
        }
      }
      if (currentActivity) {
        this.lastNodeActivity.set(node.id, currentActivity);
      } else {
        this.lastNodeActivity.delete(node.id);
      }
    }

    // Track certificate CA generations, per-node trust changes, and trust-link state transitions
    const hasTrustData =
      Boolean(snapshot.certificates && snapshot.certificates.length > 0) ||
      snapshot.nodes.some((n) => Boolean(n.trust));
    if (hasTrustData) {
      this.lastCaClassification = classifyCaGenerations(
        snapshot.certificates,
        snapshot.simSeconds,
        this.caMemory,
      );
      const currentTrustNodeIds = new Set<Id>();
      for (const node of snapshot.nodes) {
        if (!node.trust) continue;
        currentTrustNodeIds.add(node.id);
        const info = classifyNodeTrust(node, this.lastCaClassification, this.caMemory);
        if (!info) continue;
        const sig = `${info.trustMode}|${info.leafGeneration}|${info.hasExpiredCa ? "1" : "0"}|${info.leafExpired ? "1" : "0"}`;
        const prevSig = this.lastNodeTrustSig.get(node.id);
        if (!isFirstSnapshot && !isRewind && prevSig !== undefined && prevSig !== sig) {
          this.trustFlashUntil.set(node.id, {
            until: this.realTime + durations.versionFlashSeconds,
            duration: durations.versionFlashSeconds,
            colorHex: info.accentHex,
          });
        }
        this.lastNodeTrustSig.set(node.id, sig);
      }
      for (const nodeId of [...this.lastNodeTrustSig.keys()]) {
        if (!currentTrustNodeIds.has(nodeId)) {
          this.lastNodeTrustSig.delete(nodeId);
          this.trustFlashUntil.delete(nodeId);
        }
      }
    } else {
      this.lastCaClassification = null;
      this.lastNodeTrustSig.clear();
      this.trustFlashUntil.clear();
    }

    if (snapshot.trustLinks && snapshot.trustLinks.length > 0) {
      const seenLinkIds = new Set<Id>();
      for (const link of snapshot.trustLinks) {
        seenLinkIds.add(link.id);
        const targetHex = getTrustLinkStatusColor(link.status);
        const targetScale =
          link.status === "broken" ? 1.2 : link.status === "transition" ? 1.08 : 1.0;
        const existing = this.trustLinkVisuals.get(link.id);
        if (!existing) {
          this.trustLinkVisuals.set(link.id, {
            color: new THREE.Color(targetHex),
            targetColor: new THREE.Color(targetHex),
            radiusScale: targetScale,
            targetRadiusScale: targetScale,
            lastStatus: link.status,
          });
        } else if (existing.lastStatus !== link.status) {
          existing.lastStatus = link.status;
          existing.targetColor.set(targetHex);
          existing.targetRadiusScale = targetScale;
        }
      }
      for (const linkId of [...this.trustLinkVisuals.keys()]) {
        if (!seenLinkIds.has(linkId)) {
          this.trustLinkVisuals.delete(linkId);
        }
      }
    } else {
      this.trustLinkVisuals.clear();
    }

    // Reconcile pods & active flights
    const currentPodsById = new Map(snapshot.pods.map((p) => [p.id, p]));
    const evacuatingPods = snapshot.pods.filter((p) => p.phase === "evacuating");
    const suspectPods = snapshot.pods.filter((p) => Boolean(p.suspect) && p.nodeId !== null);
    const activeSuspectIds = new Set(suspectPods.map((p) => p.id));
    for (const id of [...this.launchedSuspectIds]) {
      if (!activeSuspectIds.has(id)) {
        this.launchedSuspectIds.delete(id);
      }
    }
    const terminatingSourcePods = snapshot.pods.filter(
      (p) => p.phase === "terminating" && p.nodeId !== null,
    );

    // Update destinations for active flights whose pod exists in snapshot
    for (const [podId, flight] of this.flights) {
      const pod = currentPodsById.get(podId);
      const targetPos = targetPositions.get(podId);
      const toScale = targetScales?.get(podId) ?? (pod?.nodeId && vmLayout?.vmById.has(pod.nodeId) ? VM_POD_SCALE : 1);
      if (pod && targetPos && !flight.fadeOut) {
        flight.toPos = targetPos.clone();
        flight.toNodeId = pod.nodeId;
        flight.toPending = !pod.nodeId || pod.phase === "pending";
        flight.toScale = toScale;
        flight.workloadId = pod.workloadId;
        flight.colorHex =
          workloadColorById.get(pod.workloadId) ?? flight.colorHex;
      } else if (!pod && !flight.fadeOut && flight.toPos === null) {
        // Pod disappeared from snapshot (evicted without same-id reschedule) -> dissolve cleanly
        flight.fadeOut = true;
        flight.toPos = flight.fromPos
          .clone()
          .add(new THREE.Vector3(0, 0.45, 0.72));
      }
    }

    // Detect pod location changes (or newly created replacements for evacuating pods) directly in snapshot
    for (const pod of snapshot.pods) {
      if (this.guestVmWorkloadIds.has(pod.workloadId)) {
        this.lastPodWorkload.set(pod.id, pod.workloadId);
        continue;
      }
      const locKey =
        !pod.nodeId || pod.phase === "pending" ? "__pending__" : pod.nodeId;
      const prevLocKey = this.lastPodLocationKey.get(pod.id);
      const targetPos = targetPositions.get(pod.id);
      const targetScale =
        targetScales?.get(pod.id) ??
        (pod.nodeId && vmLayout?.vmById.has(pod.nodeId) ? VM_POD_SCALE : 1);
      const colorHex =
        workloadColorById.get(pod.workloadId) ?? WORKLOAD_PALETTE[0];

      if (
        !isFirstSnapshot &&
        !isRewind &&
        prevLocKey !== undefined &&
        prevLocKey !== locKey &&
        targetPos &&
        !this.flights.has(pod.id)
      ) {
        const fromPos = this.renderedPodPos.get(pod.id);
        if (fromPos && fromPos.distanceToSquared(targetPos) > 0.002) {
          const fromNodeId = prevLocKey !== "__pending__" ? prevLocKey : null;
          this.flights.set(pod.id, {
            podId: pod.id,
            workloadId: pod.workloadId,
            colorHex,
            fromNodeId,
            fromPos: fromPos.clone(),
            toPos: targetPos.clone(),
            fromScale: this.renderedPodScale.get(pod.id) ?? targetScale,
            toScale: targetScale,
            toNodeId: pod.nodeId,
            toPending: locKey === "__pending__",
            fadeOut: false,
            elapsed: 0,
            duration: durations.podFlightSeconds,
            awaitingTargetElapsed: 0,
          });
          this.recordTrackedMove(
            fromNodeId,
            pod.nodeId,
            locKey === "__pending__",
            colorHex,
            durations.podFlightSeconds,
          );
        }
      } else if (
        !isFirstSnapshot &&
        !isRewind &&
        prevLocKey === undefined &&
        !pod.suspect &&
        pod.phase !== "evacuating" &&
        targetPos &&
        !this.flights.has(pod.id)
      ) {
        // Brand-new pod: if there's a matching evacuating, suspect, or terminating pod of the same workload, fly from it!
        const evacSource =
          evacuatingPods.find(
            (ep) => ep.id !== pod.id && ep.workloadId === pod.workloadId,
          ) ??
          suspectPods.find(
            (sp) =>
              sp.id !== pod.id &&
              sp.workloadId === pod.workloadId &&
              sp.nodeId !== pod.nodeId &&
              !this.launchedSuspectIds.has(sp.id),
          ) ??
          suspectPods.find(
            (sp) =>
              sp.id !== pod.id &&
              sp.workloadId === pod.workloadId &&
              sp.nodeId !== pod.nodeId,
          ) ??
          terminatingSourcePods.find(
            (tp) =>
              tp.id !== pod.id &&
              tp.workloadId === pod.workloadId &&
              tp.nodeId !== pod.nodeId,
          );
        if (evacSource?.suspect) {
          this.launchedSuspectIds.add(evacSource.id);
        }
        const sourcePos = evacSource
          ? this.renderedPodPos.get(evacSource.id) ?? targetPositions.get(evacSource.id)
          : undefined;
        if (evacSource && sourcePos) {
          const fromScale =
            (evacSource.nodeId && vmLayout?.vmById.has(evacSource.nodeId))
              ? VM_POD_SCALE
              : this.renderedPodScale.get(evacSource.id) ?? 1;
          this.flights.set(pod.id, {
            podId: pod.id,
            workloadId: pod.workloadId,
            colorHex,
            fromNodeId: evacSource.nodeId,
            fromPos: sourcePos.clone(),
            toPos: targetPos.clone(),
            fromScale,
            toScale: targetScale,
            toNodeId: pod.nodeId,
            toPending: locKey === "__pending__",
            fadeOut: false,
            elapsed: 0,
            duration: durations.podFlightSeconds,
            awaitingTargetElapsed: 0,
          });
          this.recordTrackedMove(
            evacSource.nodeId,
            pod.nodeId,
            locKey === "__pending__",
            colorHex,
            durations.podFlightSeconds,
          );
        } else if (pod.nodeId) {
          // Newly-joined capacity node (e.g. CNI Pod dropping onto worker-6 while NotReady)
          const targetNode = nodeById.get(pod.nodeId);
          if (
            targetNode &&
            targetNode.joined === true &&
            (targetNode.lifecycle === "not-ready" || pod.phase === "starting")
          ) {
            const dropFrom = targetPos.clone().add(new THREE.Vector3(0, 0.78, 0.32));
            this.flights.set(pod.id, {
              podId: pod.id,
              workloadId: pod.workloadId,
              colorHex,
              fromNodeId: null,
              fromPos: dropFrom,
              toPos: targetPos.clone(),
              fromScale: targetScale,
              toScale: targetScale,
              toNodeId: pod.nodeId,
              toPending: false,
              fadeOut: false,
              elapsed: 0,
              duration: Math.max(0.28, durations.podFlightSeconds * 0.75),
              awaitingTargetElapsed: 0,
            });
          }
        }
      }

      this.lastPodLocationKey.set(pod.id, locKey);
      this.lastPodWorkload.set(pod.id, pod.workloadId);
      this.lastPodPhase.set(pod.id, pod.phase);

      // Snap initial pods immediately if no flight exists
      if ((isFirstSnapshot || isRewind) && targetPos) {
        this.renderedPodPos.set(pod.id, targetPos.clone());
        this.renderedPodScale.set(pod.id, targetScale);
      }
    }

    // Clean up location tracking for removed pods not currently fading out
    for (const podId of [...this.lastPodLocationKey.keys()]) {
      if (!currentPodsById.has(podId)) {
        this.lastPodLocationKey.delete(podId);
        this.lastPodWorkload.delete(podId);
        this.lastPodPhase.delete(podId);
        if (!this.flights.has(podId)) {
          this.renderedPodPos.delete(podId);
          this.renderedPodScale.delete(podId);
        }
      }
    }
  }

  /**
   * Advance real-time animations by `dtReal` seconds and compute rendered pods.
   */
  step(
    dtReal: number,
    snapshot: ClusterSnapshot | null,
    targetPositions: ReadonlyMap<Id, THREE.Vector3>,
    targetScales?: ReadonlyMap<Id, number>,
  ): {
    pods: RenderedPodInstance[];
    flightArcs: ActiveFlightArc[];
    dissolvingPods: RenderedDissolvingPod[];
    dissolvingLabels: RenderedDissolvingLabel[];
  } {
    const dt = clamp(Number.isFinite(dtReal) ? dtReal : 0, 0, 0.1);
    this.realTime += dt;

    const durations = computeVisualDurations(this.playbackSpeed);

    // Smooth OS-write / re-provisioning progress bars and VM recreate timers
    if (snapshot) {
      for (const node of snapshot.nodes) {
        const trackProgress =
          node.lifecycle === "updating" ||
          ((node.lifecycle === "post" ||
            node.lifecycle === "starting" ||
            node.lifecycle === "not-ready") &&
            (node.progress !== undefined || this.reprovisioningNodes.has(node.id)));
        if (trackProgress) {
          const fallbackPrev = this.fallbackUpdatingElapsed.get(node.id) ?? 0;
          this.fallbackUpdatingElapsed.set(node.id, fallbackPrev + dt);

          const targetProg =
            node.progress !== undefined
              ? clamp(node.progress, 0, 1)
              : clamp(
                  (fallbackPrev + dt) /
                    Math.max(1.2, 4.5 / Math.max(1, Math.log10(this.playbackSpeed) + 1)),
                  0.06,
                  0.94,
                );
          const current = this.smoothedNodeProgress.get(node.id) ?? 0;
          const alpha = clamp(dt * durations.progressLerpRate, 0, 1);
          const next = current + (targetProg - current) * alpha;
          this.smoothedNodeProgress.set(node.id, next);
        } else {
          this.smoothedNodeProgress.delete(node.id);
          this.fallbackUpdatingElapsed.delete(node.id);
        }

        if (node.lifecycle === "recreating") {
          const prev = this.recreateElapsed.get(node.id) ?? 0;
          this.recreateElapsed.set(node.id, prev + dt);
        } else {
          this.recreateElapsed.delete(node.id);
        }
      }
    }

    // Advance flights
    const flightArcs: ActiveFlightArc[] = [];
    for (const [podId, flight] of [...this.flights]) {
      if (flight.toPos === null) {
        flight.awaitingTargetElapsed += dt;
        // If no target ever arrived within 0.18s, gracefully dissolve upward
        if (flight.awaitingTargetElapsed >= 0.18) {
          flight.fadeOut = true;
          flight.toPos = flight.fromPos
            .clone()
            .add(new THREE.Vector3(0, 0.45, 0.72));
        } else {
          continue;
        }
      }

      const targetPos = targetPositions.get(podId);
      if (targetPos && !flight.fadeOut) {
        flight.toPos.copy(targetPos);
      }
      const targetScale = targetScales?.get(podId);
      if (targetScale !== undefined && !flight.fadeOut) {
        flight.toScale = targetScale;
      }

      flight.elapsed += dt;
      const progress = clamp(
        flight.elapsed / Math.max(0.08, flight.duration),
        0,
        1,
      );
      const pos = evaluateFlightArc(flight.fromPos, flight.toPos, progress);
      this.renderedPodPos.set(podId, pos);
      const flightBaseScale =
        flight.fromScale + (flight.toScale - flight.fromScale) * progress;
      this.renderedPodScale.set(podId, flightBaseScale);

      flightArcs.push({
        podId,
        colorHex: flight.colorHex,
        from: flight.fromPos,
        to: flight.toPos,
        progress,
        fadeOut: flight.fadeOut,
      });

      if (progress >= 1) {
        this.flights.delete(podId);
        if (flight.fadeOut) {
          this.renderedPodPos.delete(podId);
          this.renderedPodScale.delete(podId);
        } else {
          this.arrivalBounceUntil.set(podId, this.realTime + 0.24);
        }
      }
    }

    // Build rendered pod list
    const pods: RenderedPodInstance[] = [];
    if (snapshot) {
      const workloadColorById = buildWorkloadColorMap(snapshot);
      const storageBlockedWorkloads = new Set<Id>();
      for (const wl of snapshot.workloads) {
        if (wl.storageBlocked) {
          storageBlockedWorkloads.add(wl.id);
        }
      }
      const lerpAlpha = clamp(dt * 14, 0, 1);

      for (const pod of snapshot.pods) {
        if (this.dissolvingPods.has(pod.id)) continue;
        if (this.guestVmWorkloadIds.has(pod.workloadId)) continue;
        const colorHex =
          workloadColorById.get(pod.workloadId) ?? WORKLOAD_PALETTE[0];
        const activeFlight = this.flights.get(pod.id);
        const target = targetPositions.get(pod.id);
        const baseScale = targetScales?.get(pod.id) ?? 1;

        let pos: THREE.Vector3;
        let inFlight = false;
        let scale = baseScale;

        if (activeFlight && activeFlight.toPos !== null) {
          inFlight = true;
          pos =
            this.renderedPodPos.get(pod.id)?.clone() ??
            activeFlight.fromPos.clone();
          const currentScale = this.renderedPodScale.get(pod.id) ?? baseScale;
          scale = Math.max(currentScale * 1.28, baseScale < 0.8 ? 0.85 : currentScale * 1.15);
        } else if (activeFlight) {
          // Hover slightly off shelf while waiting for destination resolution
          inFlight = true;
          pos = activeFlight.fromPos
            .clone()
            .add(new THREE.Vector3(0, 0.14, 0.18));
          this.renderedPodPos.set(pod.id, pos.clone());
          scale = Math.max(activeFlight.fromScale * 1.2, 0.8);
        } else if (target) {
          const prev = this.renderedPodPos.get(pod.id);
          if (prev) {
            prev.lerp(target, lerpAlpha);
            pos = prev.clone();
          } else {
            pos = target.clone();
            this.renderedPodPos.set(pod.id, pos.clone());
          }
          this.renderedPodScale.set(pod.id, baseScale);
        } else {
          continue;
        }

        const evacuating = pod.phase === "evacuating";
        const suspect = Boolean(pod.suspect);
        const crashed = pod.phase === "crashed";
        const crashCount = pod.crashCount ?? 0;
        const restartInSeconds =
          crashed && pod.restartAtSimSeconds !== undefined
            ? Math.max(0, pod.restartAtSimSeconds - snapshot.simSeconds)
            : null;
        const storageBlocked =
          !inFlight &&
          pod.phase !== "pending" &&
          Boolean(pod.nodeId) &&
          storageBlockedWorkloads.has(pod.workloadId);

        // Subtle lifecycle / bounce / evacuating / crashed / suspect / blocked-drain scale modulation
        if (!inFlight && !storageBlocked) {
          if (suspect) {
            scale = baseScale * 0.92;
          } else if (crashed) {
            const crashUntil = this.crashFlashUntil.get(pod.id);
            const flashRem = crashUntil !== undefined ? crashUntil - this.realTime : 0;
            if (flashRem > 0) {
              pos.x += Math.sin(this.realTime * 48) * 0.014 * clamp(flashRem / 0.5, 0, 1);
              scale = baseScale * (1.06 + 0.14 * clamp(flashRem / 0.5, 0, 1));
            } else {
              if (crashUntil !== undefined) this.crashFlashUntil.delete(pod.id);
              const cPulse = 0.5 + 0.5 * Math.sin(this.realTime * 6.5);
              scale = baseScale * (0.94 + 0.1 * cPulse);
            }
          } else if (evacuating) {
            const pulse = 0.5 + 0.5 * Math.sin(this.realTime * 8.5);
            scale = baseScale * (1.0 + pulse * 0.24);
          } else if (pod.phase === "pending" || !pod.nodeId) {
            pos.y += Math.sin(this.realTime * 2.8 + pods.length * 0.7) * 0.015;
            scale = baseScale * 0.94;
          } else if (pod.phase === "starting") {
            scale = baseScale * (0.76 + 0.2 * (0.5 + 0.5 * Math.sin(this.realTime * 8)));
          } else if (pod.phase === "terminating") {
            scale = baseScale * (0.74 + 0.14 * (0.5 + 0.5 * Math.sin(this.realTime * 11)));
          }

          if (!suspect && !crashed) {
            const bounceUntil = this.arrivalBounceUntil.get(pod.id);
            if (bounceUntil !== undefined) {
              const rem = bounceUntil - this.realTime;
              if (rem > 0) {
                const b = Math.sin((rem / 0.24) * Math.PI);
                scale *= 1 + b * 0.22;
              } else {
                this.arrivalBounceUntil.delete(pod.id);
              }
            }
          }
        }

        const blockInfo = pod.nodeId
          ? this.drainBlockByNode.get(pod.nodeId)
          : undefined;
        const highlighted =
          evacuating ||
          (!!blockInfo &&
            blockInfo.workloadId === pod.workloadId &&
            blockInfo.untilRealTime > this.realTime);

        if (highlighted && !evacuating) {
          const pulse = 0.5 + 0.5 * Math.sin(this.realTime * 9);
          scale = Math.max(scale, baseScale * (1.08 + pulse * 0.22));
        }

        pods.push({
          podId: pod.id,
          workloadId: pod.workloadId,
          colorHex,
          position: pos,
          scale,
          inFlight,
          highlighted,
          evacuating,
          unreachable: Boolean(pod.unreachable),
          terminating: pod.phase === "terminating",
          storageBlocked,
          suspect,
          crashed,
          crashCount,
          restartInSeconds,
        });
      }

      // Render fading-out pods that are no longer in snapshot.pods
      for (const [podId, flight] of this.flights) {
        if (!flight.fadeOut) continue;
        const pos = this.renderedPodPos.get(podId);
        if (!pos) continue;
        const progress = clamp(
          flight.elapsed / Math.max(0.08, flight.duration),
          0,
          1,
        );
        pods.push({
          podId,
          workloadId: flight.workloadId,
          colorHex: flight.colorHex,
          position: pos.clone(),
          scale: Math.max(0.05, flight.fromScale * (1 - progress)),
          inFlight: true,
          highlighted: false,
          evacuating: false,
          unreachable: false,
          terminating: false,
          storageBlocked: false,
          suspect: false,
          crashed: false,
          crashCount: 0,
          restartInSeconds: null,
        });
      }
    }

    // Advance cluster-restored dissolving pods & floating labels
    const dissolvingPods: RenderedDissolvingPod[] = [];
    for (const [podId, entry] of [...this.dissolvingPods]) {
      entry.elapsed += dt;
      const progress = clamp(entry.elapsed / Math.max(0.1, entry.duration), 0, 1);
      if (progress >= 1) {
        this.dissolvingPods.delete(podId);
        continue;
      }
      const eased = easeInOutCubic(progress);
      const wobble = Math.sin(this.realTime * 16 + entry.originPos.x * 3) * 0.024 * (1 - progress);
      const pos = entry.originPos
        .clone()
        .add(new THREE.Vector3(wobble, 0.36 * eased, 0.24 * eased));
      const scale = Math.max(0.12, entry.baseScale * (1 - 0.58 * eased));
      const opacity = clamp(1 - Math.max(0, (progress - 0.14) / 0.86), 0, 1);
      dissolvingPods.push({
        podId: entry.podId,
        workloadId: entry.workloadId,
        workloadName: entry.workloadName,
        colorHex: entry.colorHex,
        position: pos,
        scale,
        opacity,
        progress,
      });
    }

    const dissolvingLabels: RenderedDissolvingLabel[] = [];
    const remainingLabels: DissolvingLabelEntry[] = [];
    for (const lbl of this.dissolvingLabels) {
      lbl.elapsed += dt;
      const progress = clamp(lbl.elapsed / Math.max(0.1, lbl.duration), 0, 1);
      if (progress >= 1) {
        continue;
      }
      remainingLabels.push(lbl);
      const pos = lbl.anchorPos
        .clone()
        .add(new THREE.Vector3(0, 0.24 * easeInOutCubic(progress), 0));
      const fadeIn = clamp(progress / 0.06, 0, 1);
      const fadeOut = clamp((1 - progress) / 0.28, 0, 1);
      dissolvingLabels.push({
        id: lbl.id,
        workloadId: lbl.workloadId,
        workloadName: lbl.workloadName,
        colorHex: lbl.colorHex,
        position: pos,
        opacity: Math.min(fadeIn, fadeOut),
        progress,
        labelText: lbl.labelText,
      });
    }
    this.dissolvingLabels = remainingLabels;
    if (this.dissolvingPods.size === 0 && this.dissolvingLabels.length === 0) {
      this.dissolvingWorkloadIds.clear();
    }

    // Expire finished restore rewind pulse
    if (
      this.restoreRewind &&
      this.realTime - this.restoreRewind.startRealTime > this.restoreRewind.duration
    ) {
      this.restoreRewind = null;
    }

    // Smooth trust-link color & radius transitions in real-time bounds
    if (this.trustLinkVisuals.size > 0) {
      const linkAlpha = clamp(1 - Math.exp(-dt * durations.progressLerpRate), 0, 1);
      for (const entry of this.trustLinkVisuals.values()) {
        entry.color.lerp(entry.targetColor, linkAlpha);
        entry.radiusScale += (entry.targetRadiusScale - entry.radiusScale) * linkAlpha;
      }
    }

    return { pods, flightArcs, dissolvingPods, dissolvingLabels };
  }

  getVmVisualState(node: NodeState): VmAnimVisualState {
    const durations = computeVisualDurations(this.playbackSpeed);
    const pulse = 0.5 + 0.5 * Math.sin(this.realTime * 7.5);

    const matInfo = this.materializeFlashUntil.get(node.id);
    if (matInfo) {
      const rem = matInfo.until - this.realTime;
      if (rem <= 0) {
        this.materializeFlashUntil.delete(node.id);
      } else if (node.lifecycle !== "recreating") {
        const t = 1 - clamp(rem / Math.max(0.05, matInfo.duration), 0, 1);
        return {
          scale: 0.68 + 0.32 * t + Math.sin(t * Math.PI) * 0.06,
          opacity: 0.18 + 0.82 * t,
          ghostOpacity: 0.72 * (1 - t),
          pulse,
        };
      }
    }

    if (node.lifecycle === "recreating") {
      if (node.progress !== undefined) {
        const p = clamp(node.progress, 0, 1);
        if (p < 0.45) {
          const t = p / 0.45;
          return {
            scale: 1 - 0.34 * t,
            opacity: 1 - 0.92 * t,
            ghostOpacity: 0.25 + 0.65 * t,
            pulse,
          };
        }
        if (p < 0.65) {
          return {
            scale: 0.66,
            opacity: 0.06,
            ghostOpacity: 0.68 + 0.28 * pulse,
            pulse,
          };
        }
        const t = (p - 0.65) / 0.35;
        return {
          scale: 0.68 + 0.32 * t,
          opacity: 0.14 + 0.86 * t,
          ghostOpacity: 0.85 * (1 - t),
          pulse,
        };
      }

      const elapsed = this.recreateElapsed.get(node.id) ?? 0;
      const dissolveDur = Math.max(0.2, durations.vmRecreateSeconds * 0.55);
      const t = clamp(elapsed / dissolveDur, 0, 1);
      return {
        scale: 1 - 0.34 * t,
        opacity: 1 - 0.92 * t,
        ghostOpacity: 0.28 + 0.62 * t * (0.78 + 0.22 * pulse),
        pulse,
      };
    }

    if (node.lifecycle === "stopping") {
      return {
        scale: 0.96,
        opacity: 0.76 + 0.12 * pulse,
        ghostOpacity: 0,
        pulse,
      };
    }

    if (node.lifecycle === "starting") {
      return {
        scale: 0.98 + 0.02 * pulse,
        opacity: 1,
        ghostOpacity: 0,
        pulse,
      };
    }

    return {
      scale: 1,
      opacity: 1,
      ghostOpacity: 0,
      pulse,
    };
  }

  getNodeProgress(nodeId: Id, fallbackProgress?: number): number {
    return this.smoothedNodeProgress.get(nodeId) ?? fallbackProgress ?? 0;
  }

  getVersionFlashStrength(nodeId: Id): number {
    const until = this.versionFlashUntil.get(nodeId);
    if (until === undefined) return 0;
    const rem = until - this.realTime;
    if (rem <= 0) {
      this.versionFlashUntil.delete(nodeId);
      return 0;
    }
    return clamp(rem / 0.6, 0, 1);
  }

  getReadyFlashStrength(nodeId: Id): number {
    const until = this.readyFlashUntil.get(nodeId);
    if (until === undefined) return 0;
    const rem = until - this.realTime;
    if (rem <= 0) {
      this.readyFlashUntil.delete(nodeId);
      return 0;
    }
    return clamp(rem / 0.6, 0, 1);
  }

  getFocusFlashStrength(nodeId: Id): number {
    const until = this.focusFlashUntil.get(nodeId);
    if (until === undefined) return 0;
    const rem = until - this.realTime;
    if (rem <= 0) {
      this.focusFlashUntil.delete(nodeId);
      return 0;
    }
    return clamp(rem / 0.6, 0, 1);
  }

  getCaClassification(snapshot: ClusterSnapshot): CaClassificationResult {
    if (this.lastCaClassification) {
      return this.lastCaClassification;
    }
    this.lastCaClassification = classifyCaGenerations(
      snapshot.certificates,
      snapshot.simSeconds,
      this.caMemory,
    );
    return this.lastCaClassification;
  }

  getCaMemory(): CaGenerationMemory {
    return this.caMemory;
  }

  getTrustFlash(nodeId: Id): { strength: number; colorHex: string } | null {
    const entry = this.trustFlashUntil.get(nodeId);
    if (!entry) return null;
    const rem = entry.until - this.realTime;
    if (rem <= 0) {
      this.trustFlashUntil.delete(nodeId);
      return null;
    }
    return {
      strength: clamp(rem / Math.max(0.15, entry.duration), 0, 1),
      colorHex: entry.colorHex,
    };
  }

  getTrustLinkVisualState(
    linkId: Id,
    fallbackColorHex: string,
    outColor = new THREE.Color(),
  ): { color: THREE.Color; radiusScale: number } {
    const entry = this.trustLinkVisuals.get(linkId);
    if (!entry) {
      return { color: outColor.set(fallbackColorHex), radiusScale: 1 };
    }
    outColor.copy(entry.color);
    return { color: outColor, radiusScale: entry.radiusScale };
  }

  getDrainBlockStrength(nodeId: Id): number {
    const info = this.drainBlockByNode.get(nodeId);
    if (!info) return 0;
    if (info.untilRealTime <= this.realTime) {
      this.drainBlockByNode.delete(nodeId);
      return 0;
    }
    return 0.5 + 0.5 * Math.sin(this.realTime * 8);
  }

  getNodeMoveHighlight(nodeId: Id): { role: "source" | "destination"; colorHex: string; strength: number } | null {
    const info = this.moveHighlightByNode.get(nodeId);
    if (!info) return null;
    const rem = info.untilRealTime - this.realTime;
    if (rem <= 0) {
      this.moveHighlightByNode.delete(nodeId);
      return null;
    }
    const strength = clamp(rem / Math.max(0.2, info.duration), 0, 1);
    return { role: info.role, colorHex: info.colorHex, strength };
  }

  getActiveMovesForNode(nodeId: Id): ActiveMoveEndpoint[] {
    this.trackedNodeMoves = this.trackedNodeMoves.filter((m) => m.expiresAt > this.realTime);
    const out: ActiveMoveEndpoint[] = [];
    for (const flight of this.flights.values()) {
      if (flight.fromNodeId === nodeId) {
        out.push({
          fromNodeId: nodeId,
          toNodeId: flight.toNodeId,
          toPending: flight.toPending,
        });
      }
    }
    for (const tracked of this.trackedNodeMoves) {
      if (tracked.fromNodeId === nodeId) {
        out.push({
          fromNodeId: tracked.fromNodeId,
          toNodeId: tracked.toNodeId,
          toPending: tracked.toPending,
        });
      }
    }
    return out;
  }

  private recordMoveHighlight(
    nodeId: Id | null | undefined,
    role: "source" | "destination",
    colorHex: string,
    flightSeconds: number,
  ): void {
    if (!nodeId) return;
    const duration = Math.max(1.4, flightSeconds * 2.4);
    this.moveHighlightByNode.set(nodeId, {
      nodeId,
      role,
      colorHex,
      untilRealTime: this.realTime + duration,
      duration,
    });
  }

  private recordTrackedMove(
    fromNodeId: Id | null,
    toNodeId: Id | null,
    toPending: boolean,
    colorHex: string,
    flightSeconds: number,
  ): void {
    if (fromNodeId) {
      this.recordMoveHighlight(fromNodeId, "source", colorHex, flightSeconds);
    }
    if (toNodeId) {
      this.recordMoveHighlight(toNodeId, "destination", colorHex, flightSeconds);
    }
    if (!fromNodeId) return;
    const holdSeconds = Math.max(1.6, flightSeconds * 2.2);
    this.trackedNodeMoves.push({
      fromNodeId,
      toNodeId,
      toPending,
      expiresAt: this.realTime + holdSeconds,
    });
    if (this.trackedNodeMoves.length > 48) {
      this.trackedNodeMoves.shift();
    }
  }

  getPostBlinkOn(): boolean {
    const { postBlinkHz } = computeVisualDurations(this.playbackSpeed);
    const phase = (this.realTime * postBlinkHz) % 1;
    return phase < 0.55;
  }

  getFinishedWaveIntensity(rackX: number): number {
    if (this.finishedWaveStart === null) return 0;
    const elapsed = this.realTime - this.finishedWaveStart;
    if (elapsed < 0 || elapsed > 2.2) {
      if (elapsed > 2.2) this.finishedWaveStart = null;
      return 0;
    }
    const waveCenter = -4.5 + elapsed * 4.8;
    const dist = Math.abs(rackX - waveCenter);
    return clamp(1 - dist / 2.4, 0, 1);
  }

  isNodeReprovisioning(nodeId: Id): boolean {
    return this.reprovisioningNodes.has(nodeId);
  }

  isWorkloadDissolving(workloadId: Id): boolean {
    return this.dissolvingWorkloadIds.has(workloadId);
  }

  getRestoreRewindState(): RestoreRewindState | null {
    if (!this.restoreRewind) return null;
    const elapsed = this.realTime - this.restoreRewind.startRealTime;
    if (elapsed < 0 || elapsed > this.restoreRewind.duration) {
      if (elapsed > this.restoreRewind.duration) {
        this.restoreRewind = null;
      }
      return null;
    }
    const progress = clamp(elapsed / Math.max(0.1, this.restoreRewind.duration), 0, 1);
    const fadeIn = clamp(progress / 0.14, 0, 1);
    const fadeOut = clamp((1 - progress) / 0.30, 0, 1);
    return {
      backupId: this.restoreRewind.backupId,
      backupLabel: this.restoreRewind.backupLabel,
      progress,
      strength: Math.min(fadeIn, fadeOut),
      removedWorkloadCount: this.restoreRewind.removedWorkloadCount,
    };
  }

  /**
   * Right-to-left rewind wave intensity across world X (reverse direction of
   * the left-to-right finished wave to visually convey rolling back in time).
   */
  getRestoreWaveIntensity(worldX: number): number {
    const state = this.getRestoreRewindState();
    if (!state) return 0;
    const waveCenter = 5.5 - state.progress * 11.0;
    const dist = Math.abs(worldX - waveCenter);
    const wave = clamp(1 - dist / 2.9, 0, 1);
    return Math.max(wave, state.strength * 0.25);
  }

  private triggerClusterRestored(
    backupId: Id,
    removedWorkloadIds: readonly Id[],
    snapshot: ClusterSnapshot | null,
    layout: DatacenterLayout | null,
    vmLayout: VmLayoutData | null,
    rewindSeconds: number,
    dissolveSeconds: number,
  ): void {
    const backupLabel = snapshot?.backups?.find((b) => b.id === backupId)?.label;
    this.restoreRewind = {
      backupId,
      backupLabel,
      startRealTime: this.realTime,
      duration: rewindSeconds,
      removedWorkloadCount: removedWorkloadIds.length,
    };

    if (removedWorkloadIds.length === 0) {
      return;
    }

    const removedSet = new Set<Id>(removedWorkloadIds);
    const workloadColorById = buildWorkloadColorMap(snapshot);
    const workloadNameById = new Map<Id, string>();
    if (snapshot) {
      for (const wl of snapshot.workloads) {
        workloadNameById.set(wl.id, wl.name);
      }
    }

    const resolveMeta = (wlId: Id): { name: string; colorHex: string } => {
      const saved = this.lastWorkloadMeta.get(wlId);
      const name = workloadNameById.get(wlId) ?? saved?.name ?? wlId;
      const colorHex =
        workloadColorById.get(wlId) ?? saved?.colorHex ?? WORKLOAD_PALETTE[0];
      return { name, colorHex };
    };

    const capturedPodIds = new Set<Id>();
    const groupAccum = new Map<
      string,
      {
        workloadId: Id;
        workloadName: string;
        colorHex: string;
        sumX: number;
        maxY: number;
        maxZ: number;
        count: number;
      }
    >();

    const addDissolvingPod = (
      podId: Id,
      workloadId: Id,
      nodeId: Id | null,
      pos: THREE.Vector3,
      scale: number,
    ) => {
      if (capturedPodIds.has(podId)) return;
      capturedPodIds.add(podId);
      this.flights.delete(podId);
      this.dissolvingWorkloadIds.add(workloadId);

      const meta = resolveMeta(workloadId);
      this.dissolvingPods.set(podId, {
        podId,
        workloadId,
        workloadName: meta.name,
        colorHex: meta.colorHex,
        originPos: pos.clone(),
        baseScale: scale,
        elapsed: 0,
        duration: dissolveSeconds,
      });

      const rackId =
        (nodeId && layout?.serverById.get(nodeId)?.rackId) ??
        (nodeId && vmLayout?.vmById.get(nodeId)?.rackId) ??
        "pending";
      const groupKey = `${workloadId}|${rackId}`;
      const existing = groupAccum.get(groupKey);
      if (existing) {
        existing.sumX += pos.x;
        existing.maxY = Math.max(existing.maxY, pos.y);
        existing.maxZ = Math.max(existing.maxZ, pos.z);
        existing.count += 1;
      } else {
        groupAccum.set(groupKey, {
          workloadId,
          workloadName: meta.name,
          colorHex: meta.colorHex,
          sumX: pos.x,
          maxY: pos.y,
          maxZ: pos.z,
          count: 1,
        });
      }
    };

    // Capture pods from the current (pre-restore) snapshot first
    if (snapshot) {
      for (const pod of snapshot.pods) {
        if (!removedSet.has(pod.workloadId)) continue;
        const pos =
          this.renderedPodPos.get(pod.id)?.clone() ??
          (pod.nodeId ? this.estimateNodeSlot(pod.nodeId, layout, vmLayout) : null) ??
          layout?.pendingOrigin.clone().add(new THREE.Vector3(0, 0.25, 0)) ??
          new THREE.Vector3(0, 2.5, 1.0);
        const scale =
          this.renderedPodScale.get(pod.id) ??
          (pod.nodeId ? this.resolveNodePodScale(pod.nodeId, vmLayout) : 1);
        addDissolvingPod(pod.id, pod.workloadId, pod.nodeId, pos, scale);
      }
    }

    // Fallback: capture any pods still tracked in lastPodWorkload (if syncSnapshot ran first)
    for (const [podId, wlId] of this.lastPodWorkload) {
      if (!removedSet.has(wlId) || capturedPodIds.has(podId)) continue;
      const locKey = this.lastPodLocationKey.get(podId);
      const nodeId = locKey && locKey !== "__pending__" ? locKey : null;
      const pos =
        this.renderedPodPos.get(podId)?.clone() ??
        (nodeId ? this.estimateNodeSlot(nodeId, layout, vmLayout) : null) ??
        layout?.pendingOrigin.clone().add(new THREE.Vector3(0, 0.25, 0)) ??
        new THREE.Vector3(0, 2.5, 1.0);
      const scale =
        this.renderedPodScale.get(podId) ??
        (nodeId ? this.resolveNodePodScale(nodeId, vmLayout) : 1);
      addDissolvingPod(podId, wlId, nodeId, pos, scale);
    }

    const representedWorkloads = new Set<Id>();
    for (const [groupKey, grp] of groupAccum) {
      representedWorkloads.add(grp.workloadId);
      this.dissolvingLabels.push({
        id: `${groupKey}@${this.realTime.toFixed(3)}`,
        workloadId: grp.workloadId,
        workloadName: grp.workloadName,
        colorHex: grp.colorHex,
        anchorPos: new THREE.Vector3(
          grp.sumX / Math.max(1, grp.count),
          grp.maxY + 0.36,
          grp.maxZ + 0.18,
        ),
        elapsed: 0,
        duration: dissolveSeconds,
        labelText: "created after the backup — gone",
      });
    }

    // If a removed workload had zero live pods captured, still show a clear floating label
    let fallbackIdx = 0;
    for (const wlId of removedWorkloadIds) {
      if (representedWorkloads.has(wlId)) continue;
      this.dissolvingWorkloadIds.add(wlId);
      const meta = resolveMeta(wlId);
      const fallbackRack =
        layout?.racks[Math.min(1, Math.max(0, (layout?.racks.length ?? 1) - 1))];
      const anchorX = fallbackRack ? fallbackRack.centerX : 0;
      const anchorY = (fallbackRack ? fallbackRack.occupiedMaxY : 4.2) + 0.3 + fallbackIdx * 0.46;
      this.dissolvingLabels.push({
        id: `${wlId}|fallback@${this.realTime.toFixed(3)}`,
        workloadId: wlId,
        workloadName: meta.name,
        colorHex: meta.colorHex,
        anchorPos: new THREE.Vector3(anchorX, anchorY, 1.15),
        elapsed: 0,
        duration: dissolveSeconds,
        labelText: "created after the backup — gone",
      });
      fallbackIdx++;
    }
  }

  private pushRecentActiveNode(nodeId: Id): void {
    const existingIdx = this.recentActiveNodes.indexOf(nodeId);
    if (existingIdx >= 0) {
      this.recentActiveNodes.splice(existingIdx, 1);
    }
    this.recentActiveNodes.push(nodeId);
    if (this.recentActiveNodes.length > 32) {
      this.recentActiveNodes.shift();
    }
  }

  private resolveNodePodScale(
    nodeId: Id,
    vmLayout: VmLayoutData | null,
  ): number {
    return vmLayout?.vmById.has(nodeId) ? VM_POD_SCALE : 1;
  }

  private consumeSuspectOrigin(
    snapshot: ClusterSnapshot | null,
    workloadId: Id,
    excludeNodeId: Id | null,
    layout: DatacenterLayout | null,
    vmLayout: VmLayoutData | null,
  ): { fromNodeId: Id; fromPos: THREE.Vector3; fromScale: number } | null {
    if (!snapshot) return null;
    const candidates = snapshot.pods.filter(
      (p) =>
        Boolean(p.suspect) &&
        p.nodeId !== null &&
        p.nodeId !== excludeNodeId &&
        (!workloadId || p.workloadId === workloadId),
    );
    if (candidates.length === 0) return null;
    const chosen =
      candidates.find((p) => !this.launchedSuspectIds.has(p.id)) ?? candidates[0]!;
    this.launchedSuspectIds.add(chosen.id);
    const fromNodeId = chosen.nodeId!;
    const fromPos = this.resolveEvictionOrigin(chosen.id, fromNodeId, layout, vmLayout);
    const fromScale = this.resolveNodePodScale(fromNodeId, vmLayout);
    return { fromNodeId, fromPos, fromScale };
  }

  private consumeEvacuationOrigin(workloadId: Id): EvacuationOrigin | null {
    this.evacuationOrigins = this.evacuationOrigins.filter(
      (o) => o.expiresAt > this.realTime,
    );
    if (this.evacuationOrigins.length === 0) return null;
    if (workloadId) {
      const exactIdx = this.evacuationOrigins.findIndex(
        (o) => o.workloadId === workloadId,
      );
      if (exactIdx >= 0) {
        return this.evacuationOrigins.splice(exactIdx, 1)[0]!;
      }
    }
    return this.evacuationOrigins.shift() ?? null;
  }

  private resolveEvictionOrigin(
    podId: Id,
    fromNodeId: Id,
    layout: DatacenterLayout | null,
    vmLayout: VmLayoutData | null = null,
  ): THREE.Vector3 {
    const rendered = this.renderedPodPos.get(podId);
    if (rendered) {
      return rendered.clone();
    }
    if (vmLayout) {
      const vm = vmLayout.vmById.get(fromNodeId);
      if (vm) {
        return computeVmPodPosition(vm, 0, 1);
      }
    }
    if (layout) {
      const server = layout.serverById.get(fromNodeId);
      if (server) {
        return computePodShelfPosition(server, 0);
      }
    }
    return new THREE.Vector3(0, 1.5, 1.0);
  }

  private estimateNodeSlot(
    nodeId: Id,
    layout: DatacenterLayout | null,
    vmLayout: VmLayoutData | null = null,
  ): THREE.Vector3 | null {
    if (vmLayout) {
      const vm = vmLayout.vmById.get(nodeId);
      if (vm) {
        return computeVmPodPosition(vm, 0, 1);
      }
    }
    if (!layout) return null;
    const server = layout.serverById.get(nodeId);
    if (!server) return null;
    return computePodShelfPosition(server, 0);
  }
}

function buildWorkloadColorMap(
  snapshot: ClusterSnapshot | null,
): Map<Id, string> {
  const map = new Map<Id, string>();
  if (!snapshot) return map;
  const len = WORKLOAD_PALETTE.length;
  for (const wl of snapshot.workloads) {
    const idx = ((wl.colorIndex % len) + len) % len;
    map.set(wl.id, WORKLOAD_PALETTE[idx]!);
  }
  return map;
}

function findMatchingUnmatchedEviction(
  evictions: PodFlight[],
  workloadId: Id,
): number {
  if (evictions.length === 0) return -1;
  if (workloadId) {
    const exact = evictions.findIndex((e) => e.workloadId === workloadId);
    if (exact >= 0) return exact;
  }
  return 0;
}
