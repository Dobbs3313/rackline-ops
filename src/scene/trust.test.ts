import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";

const rendererMockState = vi.hoisted(() => ({
  disposeSpy: vi.fn(),
  domElement: null as unknown,
}));

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class MockWebGLRenderer {
    domElement: unknown;
    capabilities = { getMaxAnisotropy: () => 4 };
    shadowMap = { enabled: false, type: actual.PCFShadowMap };
    outputColorSpace = actual.SRGBColorSpace;
    constructor() {
      this.domElement = rendererMockState.domElement;
    }
    setPixelRatio = vi.fn();
    setSize = vi.fn();
    render = vi.fn();
    dispose = () => rendererMockState.disposeSpy();
  }
  return {
    ...actual,
    WebGLRenderer: MockWebGLRenderer,
  };
});
import {
  STATUS_COLORS,
  type CertificateState,
  type ClusterSnapshot,
  type NodeState,
  type RackLayout,
  type ServerLayout,
  type TrustLink,
} from "../core/contracts";
import { SceneAnimationState } from "./animation";
import {
  computeAllPodPlacements,
  computeDatacenterLayout,
  computeVmPlacements,
} from "./layout";
import {
  MAX_TRUST_REASON_LABELS,
  TRUST_COLORS,
  classifyCaGenerations,
  classifyNodeTrust,
  computeTrustLinkGeometries,
  computeTrustLinkReasonLabels,
  createCaGenerationMemory,
  evaluateCubicBezier,
  getTrustLinkStatusColor,
  normalizeCaFamilyName,
  resetCaGenerationMemory,
} from "./trust";

function makeCaCert(
  overrides: Partial<CertificateState> & { id: string; name: string },
): CertificateState {
  return {
    kind: "ca",
    location: "authority_store",
    configurable: false,
    deployments: ["core", "apps"],
    expiresAtSimSeconds: 300 * 86400,
    active: true,
    transitional: false,
    ...overrides,
  };
}

function makeNode(overrides: Partial<NodeState> & { id: string }): NodeState {
  return {
    name: overrides.id,
    role: "worker",
    groupId: "group-a",
    lifecycle: "ready",
    schedulable: true,
    version: "1.0.0",
    power: "on",
    healthLed: "green",
    capacityCpu: 8,
    allocatedCpu: 2,
    ...overrides,
  };
}

function buildNineHostFortyThreeVmSnapshot(options?: {
  withTrust?: boolean;
  withLinks?: boolean;
  linkStatus?: TrustLink["status"];
  linkReason?: string;
}): ClusterSnapshot {
  const racks: RackLayout[] = [
    { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42, zone: "z1" },
    { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42, zone: "z2" },
    { id: "rack-c", label: "Rack C", floorIndex: 2, heightU: 42, zone: "z3" },
  ];
  const servers: ServerLayout[] = [];
  const slots = [28, 22, 16];
  for (let r = 0; r < racks.length; r++) {
    const rack = racks[r]!;
    for (let h = 0; h < 3; h++) {
      servers.push({
        id: `host-${r}-${h}`,
        rackId: rack.id,
        slotU: slots[h]!,
        formFactor: "2U",
        model: "2U Gen11-class",
        name: `host-${r}-${h}`,
        zone: rack.zone,
      });
    }
  }

  const caOld = makeCaCert({
    id: "ca-v1",
    name: "Root CA",
    expiresAtSimSeconds: 280 * 86400,
    active: true,
    transitional: false,
  });

  const nodes: NodeState[] = [];
  for (let i = 0; i < 43; i++) {
    const host = servers[i % servers.length]!;
    const role = i === 0 ? "control-plane" : i % 5 === 0 ? "worker" : "infra";
    nodes.push(
      makeNode({
        id: `vm-${i}`,
        name: i === 0 ? "hub/0" : `vm-${i}/0`,
        role,
        hostServerId: host.id,
        zone: host.zone,
        trust: options?.withTrust
          ? { trusts: [caOld.id], leafSignedBy: caOld.id }
          : undefined,
      }),
    );
  }

  const trustLinks: TrustLink[] | undefined = options?.withLinks
    ? [
        // 42 hub <-> spoke links
        ...nodes.slice(1).map((n, idx) => ({
          id: `hub-link-${idx}`,
          fromNodeId: n.id,
          toNodeId: "vm-0",
          label: "agent <-> hub",
          status: options.linkStatus ?? "ok",
          reason: options.linkReason,
        })),
        // 4 representative peer-to-peer internal TLS links
        {
          id: "peer-0",
          fromNodeId: "vm-1",
          toNodeId: "vm-5",
          label: "internal TLS",
          status: "ok",
        },
        {
          id: "peer-1",
          fromNodeId: "vm-2",
          toNodeId: "vm-10",
          label: "internal TLS",
          status: "transition",
          reason: "reissuing leaf certificate",
        },
        {
          id: "peer-2",
          fromNodeId: "vm-3",
          toNodeId: "vm-15",
          label: "internal TLS",
          status: "broken",
          reason: "x509: certificate signed by unknown authority",
        },
        {
          id: "peer-3",
          fromNodeId: "vm-4",
          toNodeId: "vm-20",
          label: "internal TLS",
          status: "ok",
        },
      ]
    : undefined;

  return {
    simSeconds: 0,
    platformId: "generic-vm",
    platformName: "Generic Platform",
    vocabulary: {
      node: "VM",
      group: "Group",
      component: "Job",
      drain: "Drain",
      disruptionRule: "Rule",
      host: "Host",
    },
    fromVersion: "1.0.0",
    toVersion: "1.0.0",
    clusterVersion: "1.0.0",
    phases: [{ id: "rotate", label: "Rotate" }],
    currentPhaseId: "rotate",
    overallProgress: 0,
    finished: false,
    stalled: false,
    datacenter: { racks, servers },
    nodes,
    workloads: [],
    pods: [],
    components: [],
    groups: [],
    alerts: [],
    caption: { title: "Test", body: "Test" },
    certificates: options?.withTrust ? [caOld] : undefined,
    trustLinks,
  };
}

describe("scene/trust classification", () => {
  it("returns null for nodes without trust (zero impact on lessons 1-4)", () => {
    const node = makeNode({ id: "worker-0" });
    const cls = classifyCaGenerations(undefined, 0);
    expect(classifyNodeTrust(node, cls)).toBeNull();
  });

  it("normalizes CA family names generically without hard-coding platform names", () => {
    expect(normalizeCaFamilyName("Root CA (old)")).toBe("root ca");
    expect(normalizeCaFamilyName("Root CA (new)")).toBe("root ca");
    expect(normalizeCaFamilyName("Root CA [transitional]")).toBe("root ca");
    expect(normalizeCaFamilyName("Root CA v1")).toBe("root ca");
    expect(normalizeCaFamilyName("Root CA v2")).toBe("root ca");
  });

  it("classifies full 4-stage CA rotation: old -> both(L1) -> both(L2) -> new(L2)", () => {
    const memory = createCaGenerationMemory();

    // Stage 1: Initial single CA (old)
    const caOld = makeCaCert({
      id: "ca-1",
      name: "Root CA",
      active: true,
      transitional: false,
      expiresAtSimSeconds: 300 * 86400,
    });
    const cls1 = classifyCaGenerations([caOld], 0, memory);
    expect(cls1.generationByCaId.get("ca-1")).toBe("old");

    const info1 = classifyNodeTrust(
      makeNode({ id: "vm-1", trust: { trusts: ["ca-1"], leafSignedBy: "ca-1" } }),
      cls1,
      memory,
    );
    expect(info1).not.toBeNull();
    expect(info1!.trustMode).toBe("old");
    expect(info1!.leafGeneration).toBe("old");
    expect(info1!.trustLabel).toBe("CA1");
    expect(info1!.leafLabel).toBe("L1");
    expect(info1!.accentHex).toBe(TRUST_COLORS.oldCa);

    // Stage 2: Generate new CA (transitional) + Apply #1 (trust both, leaf still old)
    const caNewTransitional = makeCaCert({
      id: "ca-2",
      name: "Root CA",
      active: false,
      transitional: true,
      expiresAtSimSeconds: 1460 * 86400,
    });
    const cls2 = classifyCaGenerations([caOld, caNewTransitional], 600, memory);
    expect(cls2.generationByCaId.get("ca-1")).toBe("old");
    expect(cls2.generationByCaId.get("ca-2")).toBe("new");

    const info2 = classifyNodeTrust(
      makeNode({
        id: "vm-1",
        trust: { trusts: ["ca-1", "ca-2"], leafSignedBy: "ca-1" },
      }),
      cls2,
      memory,
    );
    expect(info2!.trustMode).toBe("both");
    expect(info2!.leafGeneration).toBe("old");
    expect(info2!.trustLabel).toBe("1+2");
    expect(info2!.leafLabel).toBe("L1");
    expect(info2!.accentHex).toBe(TRUST_COLORS.bothCa);

    // Stage 3: Activate new CA + regenerate leaves + Apply #2 (trust both, leaf now new)
    const caOldInactive = { ...caOld, active: false, transitional: true };
    const caNewActive = { ...caNewTransitional, active: true, transitional: false };
    const cls3 = classifyCaGenerations([caOldInactive, caNewActive], 1200, memory);
    expect(cls3.generationByCaId.get("ca-1")).toBe("old");
    expect(cls3.generationByCaId.get("ca-2")).toBe("new");

    const info3 = classifyNodeTrust(
      makeNode({
        id: "vm-1",
        trust: { trusts: ["ca-1", "ca-2"], leafSignedBy: "ca-2" },
      }),
      cls3,
      memory,
    );
    expect(info3!.trustMode).toBe("both");
    expect(info3!.leafGeneration).toBe("new");
    expect(info3!.trustLabel).toBe("1+2");
    expect(info3!.leafLabel).toBe("L2");

    // Stage 4: Delete old CA + Apply #3 (only new CA remains in snapshot.certificates)
    const cls4 = classifyCaGenerations([caNewActive], 1800, memory);
    expect(cls4.generationByCaId.get("ca-2")).toBe("new");

    const info4 = classifyNodeTrust(
      makeNode({ id: "vm-1", trust: { trusts: ["ca-2"], leafSignedBy: "ca-2" } }),
      cls4,
      memory,
    );
    expect(info4!.trustMode).toBe("new");
    expect(info4!.leafGeneration).toBe("new");
    expect(info4!.trustLabel).toBe("CA2");
    expect(info4!.leafLabel).toBe("L2");
    expect(info4!.accentHex).toBe(TRUST_COLORS.newCa);

    // Resetting memory clears remembered generations
    resetCaGenerationMemory(memory);
    expect(memory.generationByCaId.size).toBe(0);
  });

  it("reports 'new' after rotation even when an unrotated excluded CA remains in trusts", () => {
    const memory = createCaGenerationMemory();
    const rootOld = makeCaCert({
      id: "root-v1",
      name: "Primary Root CA",
      expiresAtSimSeconds: 200 * 86400,
    });
    const excludedCa = makeCaCert({
      id: "excluded-ca",
      name: "External Service CA",
      expiresAtSimSeconds: 500 * 86400,
    });
    classifyCaGenerations([rootOld, excludedCa], 0, memory);

    const rootNew = makeCaCert({
      id: "root-v2",
      name: "Primary Root CA",
      active: false,
      transitional: true,
      expiresAtSimSeconds: 1460 * 86400,
    });
    const clsMid = classifyCaGenerations([rootOld, rootNew, excludedCa], 500, memory);
    const infoMid = classifyNodeTrust(
      makeNode({
        id: "vm-1",
        trust: { trusts: ["root-v1", "root-v2", "excluded-ca"], leafSignedBy: "root-v1" },
      }),
      clsMid,
      memory,
    );
    expect(infoMid!.trustMode).toBe("both");

    // After old root CA is deleted and Apply #3 finishes, node trusts new root CA + untouched excluded CA
    const rootNewActive = { ...rootNew, active: true, transitional: false };
    const clsDone = classifyCaGenerations([rootNewActive, excludedCa], 1500, memory);
    const infoDone = classifyNodeTrust(
      makeNode({
        id: "vm-1",
        trust: { trusts: ["root-v2", "excluded-ca"], leafSignedBy: "root-v2" },
      }),
      clsDone,
      memory,
    );
    expect(infoDone!.trustMode).toBe("new");
    expect(infoDone!.leafGeneration).toBe("new");
    expect(infoDone!.trustLabel).toBe("CA2");
  });

  it("flags expired CAs and expired leaf signers clearly without false positives when valid new CA exists", () => {
    const expiredCa = makeCaCert({
      id: "ca-exp",
      name: "Messaging CA",
      expiresAtSimSeconds: -10 * 86400,
    });
    const clsExp = classifyCaGenerations([expiredCa], 0);
    const infoExp = classifyNodeTrust(
      makeNode({
        id: "vm-1",
        trust: { trusts: ["ca-exp"], leafSignedBy: "ca-exp" },
      }),
      clsExp,
    );
    expect(infoExp!.hasExpiredCa).toBe(true);
    expect(infoExp!.leafExpired).toBe(true);
    expect(infoExp!.trustLabel).toBe("! EXP");
    expect(infoExp!.leafLabel).toBe("!L1");
    expect(infoExp!.accentHex).toBe(TRUST_COLORS.expired);

    // If the node also trusts a valid new CA in the same family, hasExpiredCa is false
    const validNew = makeCaCert({
      id: "ca-fresh",
      name: "Messaging CA",
      active: false,
      transitional: true,
      expiresAtSimSeconds: 1400 * 86400,
    });
    const clsBoth = classifyCaGenerations([expiredCa, validNew], 0);
    const infoBoth = classifyNodeTrust(
      makeNode({
        id: "vm-1",
        trust: { trusts: ["ca-exp", "ca-fresh"], leafSignedBy: "ca-fresh" },
      }),
      clsBoth,
    );
    expect(infoBoth!.hasExpiredCa).toBe(false);
    expect(infoBoth!.leafExpired).toBe(false);
    expect(infoBoth!.trustMode).toBe("both");
    expect(infoBoth!.leafGeneration).toBe("new");
  });

  it("handles empty trusts and missing leafSignedBy cleanly", () => {
    const cls = classifyCaGenerations([], 0);
    const info = classifyNodeTrust(
      makeNode({ id: "vm-0", trust: { trusts: [] } }),
      cls,
    );
    expect(info!.trustMode).toBe("none");
    expect(info!.leafGeneration).toBe("none");
    expect(info!.trustLabel).toBe("NO CA");
    expect(info!.leafLabel).toBe("");
  });

  it("supports stateless cross-family inactive-to-active pairing when names differ", () => {
    const legacy = makeCaCert({
      id: "ca-legacy",
      name: "Legacy Authority",
      location: "store_a",
      active: false,
      transitional: false,
      expiresAtSimSeconds: 100 * 86400,
    });
    const replacement = makeCaCert({
      id: "ca-replacement",
      name: "Replacement Authority",
      location: "store_a",
      active: true,
      transitional: false,
      expiresAtSimSeconds: 1400 * 86400,
    });
    const cls = classifyCaGenerations([legacy, replacement], 0);
    expect(cls.generationByCaId.get("ca-legacy")).toBe("old");
    expect(cls.generationByCaId.get("ca-replacement")).toBe("new");
  });
});

describe("scene/trust link layout & reason labels", () => {
  it("maps link statuses to consistent green/amber/red colors", () => {
    expect(getTrustLinkStatusColor("ok")).toBe(STATUS_COLORS.newVersion);
    expect(getTrustLinkStatusColor("transition")).toBe(STATUS_COLORS.working);
    expect(getTrustLinkStatusColor("broken")).toBe(STATUS_COLORS.failed);
  });

  it("returns empty geometry when trustLinks is absent or empty", () => {
    const snap = buildNineHostFortyThreeVmSnapshot({ withTrust: false, withLinks: false });
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      hasVms: true,
    });
    const vmLayout = computeVmPlacements(layout, snap.nodes);
    expect(computeTrustLinkGeometries(undefined, layout, vmLayout)).toEqual([]);
    expect(computeTrustLinkGeometries([], layout, vmLayout)).toEqual([]);
  });

  it("automatically detects hub vs peer links on 43 VMs / 9 hosts and layers cleanly", () => {
    const snap = buildNineHostFortyThreeVmSnapshot({
      withTrust: true,
      withLinks: true,
      linkStatus: "ok",
    });
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      hasVms: true,
    });
    const vmLayout = computeVmPlacements(layout, snap.nodes);

    const resolved = computeTrustLinkGeometries(snap.trustLinks, layout, vmLayout);
    expect(resolved.length).toBe(46);

    const hubLinks = resolved.filter((r) => r.kind === "hub");
    const peerLinks = resolved.filter((r) => r.kind === "peer");
    expect(hubLinks.length).toBe(42);
    expect(peerLinks.length).toBe(4);

    // Healthy hub links stay in the quiet-hub layer with thin radius
    for (const h of hubLinks) {
      expect(h.hubNodeId).toBe("vm-0");
      expect(h.layer).toBe("quiet-hub");
      expect(h.baseRadius).toBeLessThan(0.01);
    }

    // Peer broken link has larger radius and frontmost Z compared to ok hub links
    const brokenPeer = peerLinks.find((p) => p.link.status === "broken")!;
    const okPeer = peerLinks.find((p) => p.link.status === "ok")!;
    expect(brokenPeer.layer).toBe("broken");
    expect(brokenPeer.baseRadius).toBeGreaterThan(okPeer.baseRadius);
    expect(brokenPeer.midpoint.z).toBeGreaterThan(hubLinks[0]!.midpoint.z);

    // Cubic Bezier endpoints match p0 and p3
    const startPt = evaluateCubicBezier(
      brokenPeer.p0,
      brokenPeer.p1,
      brokenPeer.p2,
      brokenPeer.p3,
      0,
    );
    const endPt = evaluateCubicBezier(
      brokenPeer.p0,
      brokenPeer.p1,
      brokenPeer.p2,
      brokenPeer.p3,
      1,
    );
    expect(startPt.distanceTo(brokenPeer.p0)).toBeLessThan(1e-6);
    expect(endPt.distanceTo(brokenPeer.p3)).toBeLessThan(1e-6);
  });

  it("consolidates bulk broken hub reasons and prevents overlapping reason labels", () => {
    const snap = buildNineHostFortyThreeVmSnapshot({
      withTrust: true,
      withLinks: true,
      linkStatus: "broken",
      linkReason: "unresponsive agent (600s timeout)",
    });
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      hasVms: true,
    });
    const vmLayout = computeVmPlacements(layout, snap.nodes);
    const resolved = computeTrustLinkGeometries(snap.trustLinks, layout, vmLayout);

    const labels = computeTrustLinkReasonLabels(resolved);
    // 42 hub links with same reason -> 1 consolidated badge + 1 peer broken + 1 peer transition = 3 labels
    expect(labels.length).toBe(3);
    expect(labels.length).toBeLessThanOrEqual(MAX_TRUST_REASON_LABELS);

    // Broken groups come before transition groups, largest broken group first
    expect(labels[0]!.status).toBe("broken");
    expect(labels[0]!.count).toBe(42);
    expect(labels[0]!.text).toContain("42 links");
    expect(labels[1]!.status).toBe("broken");
    expect(labels[1]!.count).toBe(1);
    expect(labels[2]!.status).toBe("transition");

    // Verify no two reason labels overlap
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        const a = labels[i]!.position;
        const b = labels[j]!.position;
        const separated = Math.abs(a.x - b.x) >= 2.1 || Math.abs(a.y - b.y) >= 0.55;
        expect(separated).toBe(true);
      }
    }
  });

  it("safely ignores self-links and unknown node IDs", () => {
    const snap = buildNineHostFortyThreeVmSnapshot({ withTrust: false, withLinks: false });
    const layout = computeDatacenterLayout(snap.datacenter.racks, snap.datacenter.servers, {
      hasVms: true,
    });
    const vmLayout = computeVmPlacements(layout, snap.nodes);

    const links: TrustLink[] = [
      { id: "self", fromNodeId: "vm-0", toNodeId: "vm-0", label: "self", status: "ok" },
      { id: "missing", fromNodeId: "vm-0", toNodeId: "does-not-exist", label: "bad", status: "broken" },
      { id: "valid", fromNodeId: "vm-0", toNodeId: "vm-1", label: "ok", status: "ok" },
    ];
    const resolved = computeTrustLinkGeometries(links, layout, vmLayout);
    expect(resolved.length).toBe(1);
    expect(resolved[0]!.link.id).toBe("valid");
  });
});

describe("scene/trust animation & disposal", () => {
  it("tracks trust transitions smoothly in SceneAnimationState and cleans up on reset/rewind", () => {
    const anim = new SceneAnimationState();
    const snap0 = buildNineHostFortyThreeVmSnapshot({
      withTrust: true,
      withLinks: true,
      linkStatus: "ok",
    });
    const layout = computeDatacenterLayout(snap0.datacenter.racks, snap0.datacenter.servers, {
      hasVms: true,
    });
    const vmLayout = computeVmPlacements(layout, snap0.nodes);
    const placements = computeAllPodPlacements(snap0, layout, vmLayout);

    // Initial snapshot should not flash
    anim.syncSnapshot(snap0, layout, placements.targets, vmLayout, placements.scales);
    expect(anim.getTrustFlash("vm-1")).toBeNull();

    // Generate new CA and update vm-1 to trust both -> should trigger trust flash
    const snap1: ClusterSnapshot = {
      ...snap0,
      simSeconds: 30,
      certificates: [
        ...snap0.certificates!,
        makeCaCert({
          id: "ca-v2",
          name: "Root CA",
          active: false,
          transitional: true,
          expiresAtSimSeconds: 1460 * 86400,
        }),
      ],
      nodes: snap0.nodes.map((n) =>
        n.id === "vm-1"
          ? { ...n, trust: { trusts: ["ca-v1", "ca-v2"], leafSignedBy: "ca-v1" } }
          : n,
      ),
      trustLinks: snap0.trustLinks!.map((l) =>
        l.id === "hub-link-0" ? { ...l, status: "broken", reason: "handshake failed" } : l,
      ),
    };

    anim.syncSnapshot(snap1, layout, placements.targets, vmLayout, placements.scales);
    const flash = anim.getTrustFlash("vm-1");
    expect(flash).not.toBeNull();
    expect(flash!.strength).toBeGreaterThan(0.5);
    expect(flash!.colorHex).toBe(TRUST_COLORS.bothCa);

    // Link color should smoothly interpolate toward red over step() frames
    const before = anim.getTrustLinkVisualState("hub-link-0", TRUST_COLORS.linkBroken);
    anim.step(0.05, snap1, placements.targets, placements.scales);
    const mid = anim.getTrustLinkVisualState("hub-link-0", TRUST_COLORS.linkBroken);
    const targetRed = new THREE.Color(TRUST_COLORS.linkBroken);
    const distBefore = Math.hypot(
      before.color.r - targetRed.r,
      before.color.g - targetRed.g,
      before.color.b - targetRed.b,
    );
    const distMid = Math.hypot(
      mid.color.r - targetRed.r,
      mid.color.g - targetRed.g,
      mid.color.b - targetRed.b,
    );
    expect(distMid).toBeLessThan(distBefore);

    // Advance past flash duration -> flash expires cleanly
    for (let i = 0; i < 20; i++) {
      anim.step(0.08, snap1, placements.targets, placements.scales);
    }
    expect(anim.getTrustFlash("vm-1")).toBeNull();

    // Switching to a lesson 1-4 snapshot (no trust, no trustLinks) clears trust state cleanly
    const plainSnap = buildNineHostFortyThreeVmSnapshot({
      withTrust: false,
      withLinks: false,
    });
    plainSnap.simSeconds = 0; // rewind triggers reset
    anim.syncSnapshot(plainSnap, layout, placements.targets, vmLayout, placements.scales);
    expect(anim.getCaMemory().generationByCaId.size).toBe(0);
    expect(anim.getTrustFlash("vm-1")).toBeNull();
  });

  it("disposes all trust badge textures, trust link meshes, and reason labels cleanly on dispose()", async () => {
    // Provide minimal DOM & WebGL stubs in node vitest environment to exercise createScene()
    const disposedTextures: number[] = [];
    const origTexDispose = THREE.Texture.prototype.dispose;
    const origGeoDispose = THREE.BufferGeometry.prototype.dispose;
    const origMatDispose = THREE.Material.prototype.dispose;

    const texSpy = vi
      .spyOn(THREE.Texture.prototype, "dispose")
      .mockImplementation(function (this: THREE.Texture) {
        disposedTextures.push(this.id);
        return origTexDispose.call(this);
      });
    const geoSpy = vi
      .spyOn(THREE.BufferGeometry.prototype, "dispose")
      .mockImplementation(function (this: THREE.BufferGeometry) {
        return origGeoDispose.call(this);
      });
    const matSpy = vi
      .spyOn(THREE.Material.prototype, "dispose")
      .mockImplementation(function (this: THREE.Material) {
        return origMatDispose.call(this);
      });

    const mockCtx2d = {
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      measureText: vi.fn(() => ({ width: 50 })),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
    };

    const mockDoc = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const makeMockEl = (tag: string): Record<string, unknown> => {
      const children: unknown[] = [];
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        style: {} as Record<string, string>,
        clientWidth: 1280,
        clientHeight: 720,
        width: 0,
        height: 0,
        children,
        ownerDocument: mockDoc,
        getRootNode: () => mockDoc,
        appendChild: (c: unknown) => {
          children.push(c);
          return c;
        },
        remove: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 1280,
          height: 720,
        }),
        getContext: () => mockCtx2d,
        setPointerCapture: vi.fn(),
        releasePointerCapture: vi.fn(),
      };
      return el;
    };

    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;

    const fakeRendererDom = makeMockEl("canvas");
    rendererMockState.domElement = fakeRendererDom;
    rendererMockState.disposeSpy.mockClear();

    try {
      (globalThis as unknown as { document: unknown }).document = {
        createElement: (tag: string) => makeMockEl(tag),
      };
      (globalThis as unknown as { window: unknown }).window = {
        devicePixelRatio: 1,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame =
        vi.fn(() => 1);
      (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame =
        vi.fn();

      const { createScene } = await import("./sceneController");
      const container = makeMockEl("div") as unknown as HTMLElement;
      const controller = createScene(container);

      // First update with 43 VMs + trust badges + 46 trust links + reason labels
      const trustSnap = buildNineHostFortyThreeVmSnapshot({
        withTrust: true,
        withLinks: true,
        linkStatus: "broken",
        linkReason: "unresponsive agent",
      });
      controller.update(trustSnap);

      // Update again with same topology + updated trust state (must not leak textures)
      const beforeSecondUpdateDisposals = disposedTextures.length;
      controller.update({ ...trustSnap, simSeconds: 10 });
      expect(disposedTextures.length).toBe(beforeSecondUpdateDisposals);

      // Switch to a plain snapshot without trust or trustLinks (zero impact check)
      const plainSnap = buildNineHostFortyThreeVmSnapshot({
        withTrust: false,
        withLinks: false,
      });
      plainSnap.simSeconds = 20;
      controller.update(plainSnap);

      // Dispose controller -> all 43 VM trust badge textures + reason label textures + meshes disposed
      controller.dispose();
      expect(rendererMockState.disposeSpy).toHaveBeenCalledTimes(1);
      // 43 VMs each had a plate, activity, followMarker, AND trustBadge texture (>= 43 * 4 = 172 textures)
      expect(disposedTextures.length).toBeGreaterThanOrEqual(43 * 4);
      expect(geoSpy.mock.calls.length).toBeGreaterThan(0);
      expect(matSpy.mock.calls.length).toBeGreaterThan(0);
    } finally {
      texSpy.mockRestore();
      geoSpy.mockRestore();
      matSpy.mockRestore();
      (globalThis as unknown as { document: unknown }).document = prevDocument;
      (globalThis as unknown as { window: unknown }).window = prevWindow;
      (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame =
        prevRaf;
      (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame =
        prevCancelRaf;
    }
  });
});
