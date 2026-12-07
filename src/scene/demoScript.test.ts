import { describe, expect, it } from "vitest";
import type { NodeLifecycle, SimEvent } from "../core/contracts";
import {
  DEMO_TOTAL_SIM_SECONDS,
  DemoTimeline,
  VM_DEMO_TOTAL_SIM_SECONDS,
  VmDemoTimeline,
} from "./demoScript";

describe("scene/demoScript", () => {
  it("builds 3 control-plane + 6 worker nodes and 20 pods", () => {
    const timeline = new DemoTimeline();
    const snap = timeline.snapshot();

    expect(snap.datacenter.racks.length).toBe(3);
    expect(snap.datacenter.servers.length).toBe(9);
    expect(snap.nodes.filter((n) => n.role === "control-plane").length).toBe(3);
    expect(snap.nodes.filter((n) => n.role === "worker").length).toBe(6);
    expect(snap.pods.length).toBe(20);
  });

  it("exercises every lifecycle state, eviction flight, pending queue, and version change", () => {
    const timeline = new DemoTimeline();
    const seenLifecycles = new Set<NodeLifecycle>();
    const seenEventTypes = new Set<SimEvent["type"]>();
    let sawPendingPod = false;
    let sawUpdatingProgress = false;

    for (let t = 0; t <= DEMO_TOTAL_SIM_SECONDS; t += 60) {
      const { snapshot, events } = timeline.advanceTo(t);
      for (const n of snapshot.nodes) {
        seenLifecycles.add(n.lifecycle);
        if (n.lifecycle === "updating" && (n.progress ?? 0) > 0) {
          sawUpdatingProgress = true;
        }
      }
      if (snapshot.pods.some((p) => p.nodeId === null || p.phase === "pending")) {
        sawPendingPod = true;
      }
      for (const e of events) {
        seenEventTypes.add(e.type);
      }
    }

    expect(seenLifecycles).toEqual(
      new Set<NodeLifecycle>([
        "ready",
        "cordoned",
        "draining",
        "updating",
        "rebooting",
        "post",
        "not-ready",
        "failed",
      ]),
    );
    expect(seenEventTypes.has("pod-evicted")).toBe(true);
    expect(seenEventTypes.has("pod-scheduled")).toBe(true);
    expect(seenEventTypes.has("pod-pending")).toBe(true);
    expect(seenEventTypes.has("drain-blocked")).toBe(true);
    expect(seenEventTypes.has("node-version")).toBe(true);
    expect(sawPendingPod).toBe(true);
    expect(sawUpdatingProgress).toBe(true);
  });

  it("exercises VM-on-host timeline with zoned racks, BOSH lifecycles, evacuations, failed VM, and logs", () => {
    const timeline = new VmDemoTimeline();
    const initial = timeline.snapshot();
    expect(initial.datacenter.racks.every((r) => Boolean(r.zone))).toBe(true);
    expect(initial.datacenter.servers).toHaveLength(6);
    expect(initial.nodes.every((n) => Boolean(n.hostServerId))).toBe(true);

    const seenLifecycles = new Set<NodeLifecycle>();
    let sawEvacuation = false;
    let sawPendingReason = false;
    let sawLogError = false;

    for (let t = 0; t <= VM_DEMO_TOTAL_SIM_SECONDS; t += 120) {
      const { snapshot } = timeline.advanceTo(t);
      for (const n of snapshot.nodes) seenLifecycles.add(n.lifecycle);
      if (snapshot.pods.some((p) => p.phase === "evacuating")) sawEvacuation = true;
      if (snapshot.pods.some((p) => p.phase === "pending" && Boolean(p.reason))) sawPendingReason = true;
      if (snapshot.operationLog?.some((l) => l.level === "error")) sawLogError = true;
    }

    expect(seenLifecycles.has("draining")).toBe(true);
    expect(seenLifecycles.has("stopping")).toBe(true);
    expect(seenLifecycles.has("recreating")).toBe(true);
    expect(seenLifecycles.has("starting")).toBe(true);
    expect(seenLifecycles.has("failed")).toBe(true);
    expect(sawEvacuation).toBe(true);
    expect(sawPendingReason).toBe(true);
    expect(sawLogError).toBe(true);
  });
});
