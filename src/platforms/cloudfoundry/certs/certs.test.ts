import { describe, expect, it } from "vitest";
import type { ClusterSnapshot, Id, SimEvent, Simulation } from "../../../core/contracts";
import { CERT_ROTATION_LESSON, SECONDS_PER_DAY } from "../../../lessons/cert-rotation";
import { createSimulation } from "../../../lessons";
import {
  CERT_IDS,
  CertRotationSimulation,
  ROTATION_STATUS,
  SAFETY_VIOLATIONS,
  VERBATIM_OUTPUTS,
  VERBATIM_QUOTES,
} from "./index";

const ALLOWED_VERBATIM_OUTPUTS = new Set<string>([
  ...Object.values(VERBATIM_OUTPUTS),
  ...Object.values(SAFETY_VIOLATIONS),
  VERBATIM_QUOTES.natsExpiredUnresponsive,
]);

const ALLOWED_ROTATION_STATUSES = new Set<string>(Object.values(ROTATION_STATUS));

function assertSnapshotInvariants(snap: ClusterSnapshot): void {
  expect(snap.certificates).toBeDefined();
  expect(snap.trustLinks).toBeDefined();
  const caIds = new Set(
    (snap.certificates ?? []).filter((c) => c.kind === "ca").map((c) => c.id),
  );
  const nodeIds = new Set(snap.nodes.map((n) => n.id));

  for (const cert of snap.certificates ?? []) {
    if (cert.rotationStatus) {
      expect(
        ALLOWED_ROTATION_STATUSES.has(cert.rotationStatus),
        `Unexpected rotationStatus: ${cert.rotationStatus}`,
      ).toBe(true);
    }
  }

  for (const node of snap.nodes) {
    expect(node.trust).toBeDefined();
    for (const caId of node.trust?.trusts ?? []) {
      expect(caIds.has(caId), `Node ${node.id} trusts unknown CA ${caId}`).toBe(true);
    }
    if (node.trust?.leafSignedBy) {
      expect(
        caIds.has(node.trust.leafSignedBy),
        `Node ${node.id} leafSignedBy unknown CA ${node.trust.leafSignedBy}`,
      ).toBe(true);
    }
  }

  for (const link of snap.trustLinks ?? []) {
    expect(nodeIds.has(link.fromNodeId)).toBe(true);
    expect(nodeIds.has(link.toNodeId)).toBe(true);
  }

  for (const line of snap.operationLog ?? []) {
    if (line.kind === "output") {
      expect(
        ALLOWED_VERBATIM_OUTPUTS.has(line.text),
        `Non-verbatim output line found: ${line.text}`,
      ).toBe(true);
    }
  }
}

function runWalkthroughToCompletion(
  scenarioId: Id,
  seed = 7,
): { sim: Simulation; events: SimEvent[]; snapshots: ClusterSnapshot[] } {
  const sim = createSimulation("cloudfoundry-cert-rotation", scenarioId, "walkthrough", seed);
  const events: SimEvent[] = [];
  const snapshots: ClusterSnapshot[] = [sim.snapshot()];
  assertSnapshotInvariants(snapshots[0]!);

  let guard = 0;
  while (!sim.snapshot().finished && guard < 5000) {
    guard++;
    const batch = sim.advance(10);
    events.push(...batch);
    const snap = sim.snapshot();
    snapshots.push(snap);
    assertSnapshotInvariants(snap);
  }

  expect(sim.snapshot().finished, `Scenario ${scenarioId} did not finish`).toBe(true);
  return { sim, events, snapshots };
}

function runChallengeWithChoices(
  scenarioId: Id,
  choicesByDecisionId: Record<Id, Id[]>,
  seed = 7,
): { sim: Simulation; events: SimEvent[] } {
  const sim = createSimulation("cloudfoundry-cert-rotation", scenarioId, "challenge", seed);
  const queues = new Map<Id, Id[]>(
    Object.entries(choicesByDecisionId).map(([k, v]) => [k, [...v]]),
  );
  const events: SimEvent[] = [];

  let guard = 0;
  while (!sim.snapshot().finished && guard < 2500) {
    guard++;
    const snap = sim.snapshot();
    assertSnapshotInvariants(snap);
    if (snap.pendingDecision) {
      const q = queues.get(snap.pendingDecision.id);
      const optionId = q?.shift() ?? snap.pendingDecision.options[0]!.id;
      events.push(...sim.act({ type: "choose", decisionId: snap.pendingDecision.id, optionId }));
      continue;
    }
    events.push(...sim.advance(30));
  }

  const finalSnap = sim.snapshot();
  assertSnapshotInvariants(finalSnap);
  expect(finalSnap.finished, `Challenge ${scenarioId} did not finish`).toBe(true);
  return { sim, events };
}

describe("CertRotationSimulation (Lesson 5)", () => {
  it("runs all 8 scenarios to completion in walkthrough mode with valid verbatim outputs and invariants", () => {
    for (const scenario of CERT_ROTATION_LESSON.scenarios) {
      const { sim, events } = runWalkthroughToCompletion(scenario.id);
      const snap = sim.snapshot();
      expect(snap.finished).toBe(true);
      expect(snap.overallProgress).toBe(1);
      // Jammy 1.9073 updates in place: NEVER recreate VMs in any scenario.
      const recreated = events.some((e) => e.type === "node-lifecycle" && e.to === "recreating");
      expect(recreated, `Scenario ${scenario.id} should not recreate VMs`).toBe(false);
    }
  });

  it("supports nextStep() progression in walkthrough mode", () => {
    const sim = createSimulation("cloudfoundry-cert-rotation", "whats-expiring", "walkthrough", 1);
    let steps = 0;
    while (!sim.snapshot().finished && steps < 50) {
      steps++;
      sim.nextStep();
    }
    expect(sim.snapshot().finished).toBe(true);
    expect(steps).toBeGreaterThanOrEqual(3);
  });

  it("Scenario 1 (whats-expiring): exposes accurate inventory, 3m default output, and challenge procedure matching", () => {
    const { sim } = runWalkthroughToCompletion("whats-expiring");
    const snap = sim.snapshot();

    // Agent mbus certs must NOT appear in Certificates page inventory.
    expect(snap.certificates?.some((c) => c.name.toLowerCase().includes("mbus"))).toBe(false);

    const rootCa = snap.certificates?.find((c) => c.id === CERT_IDS.omRootCaV1);
    expect(rootCa).toBeDefined();
    expect(Math.round((rootCa!.expiresAtSimSeconds - 0) / SECONDS_PER_DAY)).toBe(300);

    const outputTexts = (snap.operationLog ?? [])
      .filter((l) => l.kind === "output")
      .map((l) => l.text);
    expect(outputTexts).toContain(VERBATIM_OUTPUTS.omExpiringNone3m);

    // Challenge: clean run vs wrong-procedure run
    const clean = runChallengeWithChoices("whats-expiring", {
      "s1-choose-api-command": ["curl-1y"],
      "s1-match-root-ca-procedure": ["standard-ca"],
      "s1-match-special-certs": ["correct-specials"],
    });
    expect(clean.sim.score().mistakes).toHaveLength(0);
    expect(clean.sim.score().total).toBe(100);

    const wrong = runChallengeWithChoices("whats-expiring", {
      "s1-choose-api-command": ["bosh-recreate", "curl-1y"],
      "s1-match-root-ca-procedure": ["leaf-only", "standard-ca"],
      "s1-match-special-certs": ["wrong-all-standard", "correct-specials"],
    });
    expect(wrong.sim.score().mistakes.length).toBeGreaterThanOrEqual(3);
    expect(wrong.sim.score().total).toBeLessThan(clean.sim.score().total - 40);
  });

  it("Scenario 2 (standard-ca-rotation): completes 3 in-place Apply Changes with real Rotation Statuses and zero broken links", () => {
    const { sim, snapshots, events } = runWalkthroughToCompletion("standard-ca-rotation");

    const seenStatuses = new Set<string>();
    let sawDualTrustOldLeaf = false;
    let sawDualTrustNewLeaf = false;
    let sawBrokenLink = false;

    for (const s of snapshots) {
      for (const c of s.certificates ?? []) {
        if (c.rotationStatus) seenStatuses.add(c.rotationStatus);
      }
      const router0 = s.nodes.find((n) => n.id === "router-0");
      if (
        router0?.trust?.trusts.length === 2 &&
        router0.trust.leafSignedBy === CERT_IDS.omRootCaV1
      ) {
        sawDualTrustOldLeaf = true;
      }
      if (
        router0?.trust?.trusts.length === 2 &&
        router0.trust.leafSignedBy === CERT_IDS.omRootCaV2
      ) {
        sawDualTrustNewLeaf = true;
      }
      if ((s.trustLinks ?? []).some((l) => l.status === "broken")) {
        sawBrokenLink = true;
      }
    }

    expect(seenStatuses.has(ROTATION_STATUS.needsPropagation)).toBe(true);
    expect(seenStatuses.has(ROTATION_STATUS.readyToActivateNewCa)).toBe(true);
    expect(seenStatuses.has(ROTATION_STATUS.readyToRegenerateLeaf)).toBe(true);
    expect(seenStatuses.has(ROTATION_STATUS.readyToRegenerateConfigurableLeaf)).toBe(true);
    expect(seenStatuses.has(ROTATION_STATUS.readyToDeleteOldCa)).toBe(true);
    expect(sawDualTrustOldLeaf).toBe(true);
    expect(sawDualTrustNewLeaf).toBe(true);
    expect(sawBrokenLink).toBe(false);

    // Never recreates VMs on Jammy 1.9073.
    expect(events.some((e) => e.type === "node-lifecycle" && e.to === "recreating")).toBe(false);

    // Final state: every VM trusts ONLY new CA v2 and has leaf signed by v2; old CA deleted.
    const finalSnap = sim.snapshot();
    expect(finalSnap.certificates?.some((c) => c.id === CERT_IDS.omRootCaV1)).toBe(false);
    const newRoot = finalSnap.certificates?.find((c) => c.id === CERT_IDS.omRootCaV2);
    expect(newRoot?.active).toBe(true);
    expect(newRoot?.transitional).toBe(false);
    expect(newRoot?.rotationStatus).toBe(ROTATION_STATUS.readyToRegenerateCa);
    for (const node of finalSnap.nodes) {
      expect(node.trust).toEqual({
        trusts: [CERT_IDS.omRootCaV2],
        leafSignedBy: CERT_IDS.omRootCaV2,
      });
    }
    expect((finalSnap.trustLinks ?? []).every((l) => l.status === "ok")).toBe(true);

    // Challenge mode happy path
    const challenge = runChallengeWithChoices("standard-ca-rotation", {
      "s2-step1-generate-cmd": ["om-curl-exclude"],
      "s2-step3-activate-cmd": ["activate-new"],
      "s2-step5-regen-leaves-cmd": ["om-regen"],
      "s2-step7-delete-cmd": ["delete-old"],
    });
    expect(challenge.sim.score().mistakes).toHaveLength(0);
    expect(challenge.sim.score().total).toBe(100);
  });

  it("Scenario 3 (leaf-only-rotation): regenerates leaves in 1 Apply Changes and penalizes full CA rotation", () => {
    const { sim } = runWalkthroughToCompletion("leaf-only-rotation");
    const finalSnap = sim.snapshot();
    const omLeaves = finalSnap.certificates?.find((c) => c.id === CERT_IDS.omNonConfigLeaves);
    expect(omLeaves).toBeDefined();
    expect((omLeaves!.expiresAtSimSeconds - finalSnap.simSeconds) / SECONDS_PER_DAY).toBeGreaterThan(
      700,
    );

    const outputs = (finalSnap.operationLog ?? [])
      .filter((l) => l.kind === "output")
      .map((l) => l.text);
    expect(outputs).toContain(VERBATIM_OUTPUTS.omExpiringFound);
    expect(outputs).toContain(VERBATIM_OUTPUTS.omRegenerateSuccess);
    expect(outputs).toContain(VERBATIM_OUTPUTS.omExpiringNone3m);

    const wrong = runChallengeWithChoices("leaf-only-rotation", {
      "s3-choose-leaf-cmd": ["full-ca-gen", "om-regen-leaves"],
    });
    expect(wrong.sim.score().mistakes).toHaveLength(1);
    expect(wrong.sim.score().total).toBeLessThanOrEqual(75);
  });

  it("Scenario 4 (gorouter-cert-replacement): warns when load balancer is skipped and rejects om regenerate-certificates", () => {
    const clean = runChallengeWithChoices("gorouter-cert-replacement", {
      "s4-replace-gorouter": ["ear-networking-paste"],
      "s4-update-lb": ["update-lb"],
    });
    expect(clean.sim.score().mistakes).toHaveLength(0);
    expect(clean.sim.snapshot().alerts).toHaveLength(0);
    expect(
      clean.sim.snapshot().certificates?.find((c) => c.id === CERT_IDS.gorouterLeaf)?.signedBy,
    ).toBeUndefined();

    const trapRun = runChallengeWithChoices("gorouter-cert-replacement", {
      "s4-replace-gorouter": ["run-om-regenerate", "ear-networking-paste"],
      "s4-update-lb": ["skip-lb"],
    });
    expect(trapRun.sim.score().mistakes).toHaveLength(2);
    expect(
      trapRun.sim.snapshot().alerts.some((a) => a.id === "gorouter-lb-old-cert"),
    ).toBe(true);
    expect(trapRun.sim.score().total).toBeLessThan(clean.sim.score().total);
  });

  it("Scenario 5 (out-of-order-traps): emits exact verbatim HTTP 422 SafetyViolations and recovers cleanly", () => {
    const { sim } = runWalkthroughToCompletion("out-of-order-traps");
    const outputs = (sim.snapshot().operationLog ?? [])
      .filter((l) => l.kind === "output")
      .map((l) => l.text);

    expect(outputs).toContain(SAFETY_VIOLATIONS.header);
    expect(outputs).toContain(SAFETY_VIOLATIONS.generateAgainMidRotation);
    expect(outputs).toContain(SAFETY_VIOLATIONS.tileLeftOutMultipleSigning);
    expect(outputs).toContain(SAFETY_VIOLATIONS.tileLeftOutChildNotLatest);
    expect(outputs).toContain(SAFETY_VIOLATIONS.deleteTooEarlyChildSignedByOld);
    expect(outputs).toContain(SAFETY_VIOLATIONS.deleteTooEarlyActiveNotLatestNonTransitional);

    // Challenge mode hitting every trap then choosing the right fix
    const trapChallenge = runChallengeWithChoices("out-of-order-traps", {
      "s5-trap1-decision": ["activate-now", "apply-1-first"],
      "s5-trap2-decision": ["generate-again", "continue-rotation"],
      "s5-trap3-decision": ["skip-safety-check", "apply-all-products"],
      "s5-trap4-decision": ["delete-old-now", "regen-then-apply2"],
    });
    expect(trapChallenge.sim.score().mistakes).toHaveLength(4);
    expect(trapChallenge.sim.snapshot().trustLinks?.every((l) => l.status === "ok")).toBe(true);
  });

  it("Scenario 6 (forgot-services-tls-ca): breaks service-instance links if not excluded and applies extra penalty", () => {
    const { sim: wt } = runWalkthroughToCompletion("forgot-services-tls-ca");
    const brokenSvcLinks = (wt.snapshot().trustLinks ?? []).filter(
      (l) => l.id.startsWith("svc-tls-") && l.status === "broken",
    );
    expect(brokenSvcLinks.length).toBe(2);

    const safeChallenge = runChallengeWithChoices("forgot-services-tls-ca", {
      "s6-generate-cmd": ["curl-exclude"],
    });
    expect(safeChallenge.sim.score().mistakes).toHaveLength(0);
    expect(safeChallenge.sim.score().total).toBe(100);
    expect(
      (safeChallenge.sim.snapshot().trustLinks ?? []).some((l) => l.status === "broken"),
    ).toBe(false);

    const brokenChallenge = runChallengeWithChoices("forgot-services-tls-ca", {
      "s6-generate-cmd": ["om-gen-plain"],
    });
    expect(brokenChallenge.sim.score().mistakes).toHaveLength(1);
    expect(
      (brokenChallenge.sim.snapshot().trustLinks ?? []).filter((l) => l.status === "broken").length,
    ).toBe(2);
    // Mistake (-15) + broken trust links (-15) + wrong procedure (-10) + app SLO impact
    expect(brokenChallenge.sim.score().total).toBeLessThanOrEqual(60);
  });

  it("Scenario 7 (expired-nats-ca): starts expired with broken NATS links, times out at 600s with unresponsive agent", () => {
    const { sim } = runWalkthroughToCompletion("expired-nats-ca");
    const snap = sim.snapshot();

    const rootCa = snap.certificates?.find((c) => c.id === CERT_IDS.omRootCaV1);
    const natsCa = snap.certificates?.find((c) => c.id === CERT_IDS.boshNatsCaV1);
    expect(rootCa!.expiresAtSimSeconds).toBeLessThan(0);
    expect(natsCa!.expiresAtSimSeconds).toBeLessThan(0);
    expect(natsCa!.rotationStatus).toBe(ROTATION_STATUS.unknownState);

    const natsLinks = (snap.trustLinks ?? []).filter((l) => l.id.startsWith("nats-"));
    expect(natsLinks.length).toBe(43);
    expect(natsLinks.every((l) => l.status === "broken")).toBe(true);

    // 600 s timeout elapsed
    expect(snap.simSeconds).toBeGreaterThanOrEqual(600);
    expect(snap.alerts.some((a) => a.name === VERBATIM_QUOTES.natsExpiredUnresponsive)).toBe(true);

    const challenge = runChallengeWithChoices("expired-nats-ca", {
      "s7-recovery-choice": ["run-leaf-regen", "contact-support-window"],
    });
    expect(challenge.sim.score().mistakes).toHaveLength(1);
    expect(challenge.sim.score().total).toBeLessThanOrEqual(75);
  });

  it("Scenario 8 (unfinished-rotation-upgrade): refuses upgrade mid-rotation and clears after finishing rotation", () => {
    const { sim, snapshots } = runWalkthroughToCompletion("unfinished-rotation-upgrade");
    const initial = snapshots[0]!;
    const initialNewCa = initial.certificates?.find((c) => c.id === CERT_IDS.omRootCaV2);
    expect(initialNewCa?.rotationStatus).toBe(ROTATION_STATUS.needsPropagation);
    expect(initialNewCa?.propagation).toBe("1 of 3");

    const finalSnap = sim.snapshot();
    expect(finalSnap.certificates?.some((c) => c.id === CERT_IDS.omRootCaV1)).toBe(false);
    expect((finalSnap.trustLinks ?? []).every((l) => l.status === "ok")).toBe(true);

    const challenge = runChallengeWithChoices("unfinished-rotation-upgrade", {
      "s8-unfinished-decision": ["bypass-safety", "delete-old-ca", "finish-rotation-first"],
    });
    expect(challenge.sim.score().mistakes).toHaveLength(2);
    expect(challenge.sim.score().total).toBeLessThanOrEqual(55);
  });

  it("is deterministic for a given seed and returns immutable snapshots", () => {
    const a = new CertRotationSimulation(CERT_ROTATION_LESSON, "standard-ca-rotation", "walkthrough", 42);
    const b = new CertRotationSimulation(CERT_ROTATION_LESSON, "standard-ca-rotation", "walkthrough", 42);

    a.advance(120);
    b.advance(120);
    const snapA = a.snapshot();
    const snapB = b.snapshot();
    expect(snapA).toEqual(snapB);

    // Mutating returned snapshot must not mutate internal simulation state.
    snapA.nodes[0]!.trust!.trusts.push("tampered");
    snapA.certificates![0]!.name = "tampered";
    const freshA = a.snapshot();
    expect(freshA.nodes[0]!.trust!.trusts).not.toContain("tampered");
    expect(freshA.certificates![0]!.name).not.toBe("tampered");
  });
});
