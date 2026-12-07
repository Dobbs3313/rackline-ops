import * as THREE from "three";
import {
  WORKLOAD_PALETTE,
  type ClusterSnapshot,
  type Id,
  type NodeLifecycle,
  type SimEvent,
} from "../core/contracts";
import {
  clamp,
  computePodShelfPosition,
  computeVisualDurations,
  evaluateFlightArc,
  isNodeUpdatingOrFaulted,
  type DatacenterLayout,
} from "./layout";

export interface PodFlight {
  podId: Id;
  workloadId: Id;
  colorHex: string;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3 | null;
  toNodeId: Id | null;
  toPending: boolean;
  fadeOut: boolean;
  elapsed: number;
  duration: number;
  awaitingTargetElapsed: number;
}

export interface RenderedPodInstance {
  podId: Id;
  workloadId: Id;
  colorHex: string;
  position: THREE.Vector3;
  scale: number;
  inFlight: boolean;
  highlighted: boolean;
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

export class SceneAnimationState {
  private realTime = 0;
  private playbackSpeed = 1;
  private lastSimSeconds = -1;

  private flights = new Map<Id, PodFlight>();
  private renderedPodPos = new Map<Id, THREE.Vector3>();
  private lastPodLocationKey = new Map<Id, string>();
  private lastPodWorkload = new Map<Id, Id>();
  private lastNodeVersion = new Map<Id, string>();
  private lastNodeLifecycle = new Map<Id, NodeLifecycle>();

  private arrivalBounceUntil = new Map<Id, number>();
  private versionFlashUntil = new Map<Id, number>();
  private readyFlashUntil = new Map<Id, number>();
  private cordonFlashUntil = new Map<Id, number>();
  private drainBlockByNode = new Map<Id, DrainBlockHighlight>();
  private smoothedNodeProgress = new Map<Id, number>();
  private fallbackUpdatingElapsed = new Map<Id, number>();

  private recentActiveNodes: Id[] = [];
  private finishedWaveStart: number | null = null;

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
    this.lastPodLocationKey.clear();
    this.lastPodWorkload.clear();
    this.lastNodeVersion.clear();
    this.lastNodeLifecycle.clear();
    this.arrivalBounceUntil.clear();
    this.versionFlashUntil.clear();
    this.readyFlashUntil.clear();
    this.cordonFlashUntil.clear();
    this.drainBlockByNode.clear();
    this.smoothedNodeProgress.clear();
    this.fallbackUpdatingElapsed.clear();
    this.recentActiveNodes = [];
    this.finishedWaveStart = null;
    this.lastSimSeconds = -1;
  }

  handleEvents(
    events: readonly SimEvent[],
    snapshot: ClusterSnapshot | null,
    layout: DatacenterLayout | null,
  ): void {
    if (events.length === 0) return;

    const durations = computeVisualDurations(this.playbackSpeed);
    const workloadColorById = buildWorkloadColorMap(snapshot);
    const unmatchedEvictions: PodFlight[] = [];

    for (const ev of events) {
      switch (ev.type) {
        case "node-lifecycle": {
          if (
            ev.to === "cordoned" ||
            ev.to === "draining" ||
            ev.to === "updating" ||
            ev.to === "rebooting" ||
            ev.to === "post" ||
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
          if (ev.to === "ready" && ev.from !== "ready") {
            this.readyFlashUntil.set(
              ev.nodeId,
              this.realTime + durations.readyFlashSeconds,
            );
            this.drainBlockByNode.delete(ev.nodeId);
          }
          if (ev.to === "updating" && ev.from !== "updating") {
            this.smoothedNodeProgress.set(ev.nodeId, 0);
            this.fallbackUpdatingElapsed.set(ev.nodeId, 0);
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

        case "pod-evicted": {
          const fromPos = this.resolveEvictionOrigin(
            ev.podId,
            ev.fromNodeId,
            layout,
          );
          const workloadId = this.lastPodWorkload.get(ev.podId) ?? "";
          const colorHex =
            workloadColorById.get(workloadId) ?? WORKLOAD_PALETTE[0];
          const flight: PodFlight = {
            podId: ev.podId,
            workloadId,
            colorHex,
            fromPos,
            toPos: null,
            toNodeId: null,
            toPending: false,
            fadeOut: false,
            elapsed: 0,
            duration: durations.podFlightSeconds,
            awaitingTargetElapsed: 0,
          };
          this.flights.set(ev.podId, flight);
          unmatchedEvictions.push(flight);
          break;
        }

        case "pod-scheduled": {
          const existing = this.flights.get(ev.podId);
          if (existing && !existing.fadeOut) {
            existing.toNodeId = ev.toNodeId;
            existing.toPending = false;
            existing.toPos = this.estimateNodeSlot(ev.toNodeId, layout);
            const idx = unmatchedEvictions.indexOf(existing);
            if (idx >= 0) unmatchedEvictions.splice(idx, 1);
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
              fromPos: evicted.fromPos.clone(),
              toPos: this.estimateNodeSlot(ev.toNodeId, layout),
              toNodeId: ev.toNodeId,
              toPending: false,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            break;
          }

          // Otherwise fly from its current rendered position (e.g. Pending -> Node)
          const knownPos = this.renderedPodPos.get(ev.podId);
          if (knownPos) {
            const colorHex =
              workloadColorById.get(replacementWl) ?? WORKLOAD_PALETTE[0];
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: replacementWl,
              colorHex,
              fromPos: knownPos.clone(),
              toPos: this.estimateNodeSlot(ev.toNodeId, layout),
              toNodeId: ev.toNodeId,
              toPending: false,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
          }
          break;
        }

        case "pod-pending": {
          const existing = this.flights.get(ev.podId);
          if (existing && !existing.fadeOut) {
            existing.toNodeId = null;
            existing.toPending = true;
            existing.toPos = layout
              ? layout.pendingOrigin.clone().add(new THREE.Vector3(0, 0.16, 0))
              : existing.fromPos.clone();
            const idx = unmatchedEvictions.indexOf(existing);
            if (idx >= 0) unmatchedEvictions.splice(idx, 1);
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
              fromPos: evicted.fromPos.clone(),
              toPos: layout
                ? layout.pendingOrigin.clone().add(new THREE.Vector3(0, 0.16, 0))
                : evicted.fromPos.clone(),
              toNodeId: null,
              toPending: true,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
            break;
          }

          const knownPos = this.renderedPodPos.get(ev.podId);
          if (knownPos) {
            const colorHex = workloadColorById.get(wl) ?? WORKLOAD_PALETTE[0];
            this.flights.set(ev.podId, {
              podId: ev.podId,
              workloadId: wl,
              colorHex,
              fromPos: knownPos.clone(),
              toPos: layout
                ? layout.pendingOrigin.clone().add(new THREE.Vector3(0, 0.16, 0))
                : knownPos.clone(),
              toNodeId: null,
              toPending: true,
              fadeOut: false,
              elapsed: 0,
              duration: durations.podFlightSeconds,
              awaitingTargetElapsed: 0,
            });
          }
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

    // Track node changes even if snapshot updated without explicit events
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
        if (node.lifecycle === "updating") {
          this.smoothedNodeProgress.set(node.id, node.progress ?? 0);
          this.fallbackUpdatingElapsed.set(node.id, 0);
        }
      }
      this.lastNodeLifecycle.set(node.id, node.lifecycle);
    }

    // Reconcile pods & active flights
    const currentPodsById = new Map(snapshot.pods.map((p) => [p.id, p]));

    // Update destinations for active flights whose pod exists in snapshot
    for (const [podId, flight] of this.flights) {
      const pod = currentPodsById.get(podId);
      const targetPos = targetPositions.get(podId);
      if (pod && targetPos && !flight.fadeOut) {
        flight.toPos = targetPos.clone();
        flight.toNodeId = pod.nodeId;
        flight.toPending = !pod.nodeId || pod.phase === "pending";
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

    // Detect pod location changes that happened directly in snapshot without handleEvents
    for (const pod of snapshot.pods) {
      const locKey =
        !pod.nodeId || pod.phase === "pending" ? "__pending__" : pod.nodeId;
      const prevLocKey = this.lastPodLocationKey.get(pod.id);
      const targetPos = targetPositions.get(pod.id);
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
          this.flights.set(pod.id, {
            podId: pod.id,
            workloadId: pod.workloadId,
            colorHex,
            fromPos: fromPos.clone(),
            toPos: targetPos.clone(),
            toNodeId: pod.nodeId,
            toPending: locKey === "__pending__",
            fadeOut: false,
            elapsed: 0,
            duration: durations.podFlightSeconds,
            awaitingTargetElapsed: 0,
          });
        }
      }

      this.lastPodLocationKey.set(pod.id, locKey);
      this.lastPodWorkload.set(pod.id, pod.workloadId);

      // Snap initial pods immediately if no flight exists
      if ((isFirstSnapshot || isRewind) && targetPos) {
        this.renderedPodPos.set(pod.id, targetPos.clone());
      }
    }

    // Clean up location tracking for removed pods not currently fading out
    for (const podId of [...this.lastPodLocationKey.keys()]) {
      if (!currentPodsById.has(podId)) {
        this.lastPodLocationKey.delete(podId);
        this.lastPodWorkload.delete(podId);
        if (!this.flights.has(podId)) {
          this.renderedPodPos.delete(podId);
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
  ): {
    pods: RenderedPodInstance[];
    flightArcs: ActiveFlightArc[];
  } {
    const dt = clamp(Number.isFinite(dtReal) ? dtReal : 0, 0, 0.1);
    this.realTime += dt;

    const durations = computeVisualDurations(this.playbackSpeed);

    // Smooth OS-write progress bars
    if (snapshot) {
      for (const node of snapshot.nodes) {
        if (node.lifecycle === "updating") {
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

      flight.elapsed += dt;
      const progress = clamp(
        flight.elapsed / Math.max(0.08, flight.duration),
        0,
        1,
      );
      const pos = evaluateFlightArc(flight.fromPos, flight.toPos, progress);
      this.renderedPodPos.set(podId, pos);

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
        } else {
          this.arrivalBounceUntil.set(podId, this.realTime + 0.24);
        }
      }
    }

    // Build rendered pod list
    const pods: RenderedPodInstance[] = [];
    if (snapshot) {
      const workloadColorById = buildWorkloadColorMap(snapshot);
      const lerpAlpha = clamp(dt * 14, 0, 1);

      for (const pod of snapshot.pods) {
        const colorHex =
          workloadColorById.get(pod.workloadId) ?? WORKLOAD_PALETTE[0];
        const activeFlight = this.flights.get(pod.id);
        const target = targetPositions.get(pod.id);

        let pos: THREE.Vector3;
        let inFlight = false;
        let scale = 1;

        if (activeFlight && activeFlight.toPos !== null) {
          inFlight = true;
          pos =
            this.renderedPodPos.get(pod.id)?.clone() ??
            activeFlight.fromPos.clone();
          scale = 1.12;
        } else if (activeFlight) {
          // Hover slightly off shelf while waiting for destination resolution
          inFlight = true;
          pos = activeFlight.fromPos
            .clone()
            .add(new THREE.Vector3(0, 0.14, 0.18));
          this.renderedPodPos.set(pod.id, pos.clone());
          scale = 1.08;
        } else if (target) {
          const prev = this.renderedPodPos.get(pod.id);
          if (prev) {
            prev.lerp(target, lerpAlpha);
            pos = prev.clone();
          } else {
            pos = target.clone();
            this.renderedPodPos.set(pod.id, pos.clone());
          }
        } else {
          continue;
        }

        // Subtle lifecycle / bounce / blocked-drain scale modulation
        if (!inFlight) {
          if (pod.phase === "pending" || !pod.nodeId) {
            pos.y += Math.sin(this.realTime * 2.8 + pods.length * 0.7) * 0.015;
            scale = 0.94;
          } else if (pod.phase === "starting") {
            scale = 0.76 + 0.2 * (0.5 + 0.5 * Math.sin(this.realTime * 8));
          } else if (pod.phase === "terminating") {
            scale = 0.74 + 0.14 * (0.5 + 0.5 * Math.sin(this.realTime * 11));
          }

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

        const blockInfo = pod.nodeId
          ? this.drainBlockByNode.get(pod.nodeId)
          : undefined;
        const highlighted =
          !!blockInfo &&
          blockInfo.workloadId === pod.workloadId &&
          blockInfo.untilRealTime > this.realTime;

        if (highlighted) {
          const pulse = 0.5 + 0.5 * Math.sin(this.realTime * 9);
          scale = Math.max(scale, 1.08 + pulse * 0.22);
        }

        pods.push({
          podId: pod.id,
          workloadId: pod.workloadId,
          colorHex,
          position: pos,
          scale,
          inFlight,
          highlighted,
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
          scale: Math.max(0.05, 1 - progress),
          inFlight: true,
          highlighted: false,
        });
      }
    }

    return { pods, flightArcs };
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

  getDrainBlockStrength(nodeId: Id): number {
    const info = this.drainBlockByNode.get(nodeId);
    if (!info) return 0;
    if (info.untilRealTime <= this.realTime) {
      this.drainBlockByNode.delete(nodeId);
      return 0;
    }
    return 0.5 + 0.5 * Math.sin(this.realTime * 8);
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

  private resolveEvictionOrigin(
    podId: Id,
    fromNodeId: Id,
    layout: DatacenterLayout | null,
  ): THREE.Vector3 {
    const rendered = this.renderedPodPos.get(podId);
    if (rendered) {
      return rendered.clone();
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
  ): THREE.Vector3 | null {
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
