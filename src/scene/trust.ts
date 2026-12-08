import * as THREE from "three";
import {
  STATUS_COLORS,
  type CertificateState,
  type Id,
  type NodeState,
  type TrustLink,
} from "../core/contracts";
import {
  RACK_WIDTH,
  SERVER_FRONT_Z,
  clamp,
  type DatacenterLayout,
  type VmLayoutData,
} from "./layout";

// ---------------------------------------------------------------------------
// Color-blind-friendly trust palette (consistent across badges & links)
// ---------------------------------------------------------------------------

export const TRUST_COLORS = {
  oldCa: STATUS_COLORS.oldVersion, // #5B8DEF (blue)
  newCa: STATUS_COLORS.newVersion, // #3BC98A (green/mint)
  bothCa: STATUS_COLORS.working, // #F2B233 (amber)
  expired: STATUS_COLORS.failed, // #E5484D (red)
  none: "#64748b", // slate
  linkOk: STATUS_COLORS.newVersion, // #3BC98A
  linkTransition: STATUS_COLORS.working, // #F2B233
  linkBroken: STATUS_COLORS.failed, // #E5484D
} as const;

export type CaGeneration = "old" | "new";
export type NodeTrustMode = "old" | "both" | "new" | "none";

/**
 * Persistent session memory so a newly rotated CA stays classified as "new"
 * even after the old CA is deleted from `snapshot.certificates`.
 */
export interface CaGenerationMemory {
  initialCaIds: Set<Id>;
  generationByCaId: Map<Id, CaGeneration>;
  familyByCaId: Map<Id, string>;
  rotatingFamilies: Set<string>;
}

export function createCaGenerationMemory(): CaGenerationMemory {
  return {
    initialCaIds: new Set<Id>(),
    generationByCaId: new Map<Id, CaGeneration>(),
    familyByCaId: new Map<Id, string>(),
    rotatingFamilies: new Set<string>(),
  };
}

export function resetCaGenerationMemory(memory: CaGenerationMemory): void {
  memory.initialCaIds.clear();
  memory.generationByCaId.clear();
  memory.familyByCaId.clear();
  memory.rotatingFamilies.clear();
}

export interface CaClassificationResult {
  generationByCaId: Map<Id, CaGeneration>;
  expiredByCaId: Map<Id, boolean>;
  nameByCaId: Map<Id, string>;
  familyByCaId: Map<Id, string>;
  activeByCaId: Map<Id, boolean | undefined>;
  rotatingFamilies: Set<string>;
}

export interface NodeTrustBadgeInfo {
  trustMode: NodeTrustMode;
  leafGeneration: CaGeneration | "none";
  hasExpiredCa: boolean;
  leafExpired: boolean;
  trustedNames: string[];
  leafSignerName?: string;
  trustLabel: string;
  leafLabel: string;
  accentHex: string;
}

/**
 * Normalize a CA certificate's display name into a generic lineage key so two
 * versions of the same CA (e.g. "Root CA (old)" and "Root CA (new)", or
 * "Root CA v1" and "Root CA v2") group together without hard-coding any
 * platform names or certificate IDs.
 */
export function normalizeCaFamilyName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/\((?:old|new|active|inactive|transitional|previous|next|current|v\d+|#\d+)\)/g, " ")
    .replace(/\[(?:old|new|active|inactive|transitional|previous|next|current|v\d+|#\d+)\]/g, " ")
    .replace(/\b(?:old|new|transitional|inactive|previous|next)\b/g, " ")
    .replace(/(?:[-_/\s]+)(?:v?\d+|#\d+)\s*$/g, "")
    .replace(/[^a-z0-9/]+/g, " ")
    .trim();
  return cleaned || name.trim().toLowerCase();
}

function shareDeployment(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  const setA = new Set(a);
  for (const dep of b) {
    if (setA.has(dep)) return true;
  }
  return false;
}

/**
 * Classify CA certificates in `snapshot.certificates` into "old" vs "new"
 * generations purely from platform-neutral `CertificateState` fields
 * (`kind === "ca"`, `active`, `transitional`, `expiresAtSimSeconds`, `name`,
 * `location`, `deployments`) plus optional session memory.
 */
export function classifyCaGenerations(
  certificates: readonly CertificateState[] | undefined,
  simSeconds: number,
  memory?: CaGenerationMemory,
): CaClassificationResult {
  const generationByCaId = new Map<Id, CaGeneration>();
  const expiredByCaId = new Map<Id, boolean>();
  const nameByCaId = new Map<Id, string>();
  const familyByCaId = new Map<Id, string>();
  const activeByCaId = new Map<Id, boolean | undefined>();
  const rotatingFamilies = new Set<string>(memory?.rotatingFamilies ?? []);

  if (!certificates || certificates.length === 0) {
    return {
      generationByCaId,
      expiredByCaId,
      nameByCaId,
      familyByCaId,
      activeByCaId,
      rotatingFamilies,
    };
  }

  const caCerts = certificates.filter((c) => c.kind === "ca");
  if (caCerts.length === 0) {
    return {
      generationByCaId,
      expiredByCaId,
      nameByCaId,
      familyByCaId,
      activeByCaId,
      rotatingFamilies,
    };
  }

  // Record initial CA ids on first observation in a run so newly added CAs
  // are still recognized as "new" after the old CA is removed.
  const isFirstObservation = Boolean(memory && memory.initialCaIds.size === 0);
  if (isFirstObservation && memory) {
    for (const ca of caCerts) {
      // Only seed baseline non-transitional active CAs as initial old CAs;
      // if a scenario starts mid-rotation with a transitional CA, let the
      // rules below classify it as "new".
      if (!(ca.transitional === true && ca.active !== true)) {
        memory.initialCaIds.add(ca.id);
      }
    }
  }

  const familyGroups = new Map<string, { cert: CertificateState; index: number }[]>();
  for (let i = 0; i < caCerts.length; i++) {
    const ca = caCerts[i]!;
    const family = normalizeCaFamilyName(ca.name);
    nameByCaId.set(ca.id, ca.name);
    familyByCaId.set(ca.id, family);
    activeByCaId.set(ca.id, ca.active);
    expiredByCaId.set(ca.id, ca.expiresAtSimSeconds <= simSeconds);

    let list = familyGroups.get(family);
    if (!list) {
      list = [];
      familyGroups.set(family, list);
    }
    list.push({ cert: ca, index: i });
  }

  const singletons: { cert: CertificateState; family: string; index: number }[] = [];

  for (const [family, entries] of familyGroups) {
    if (entries.length >= 2) {
      // Multi-version family: highest expiresAtSimSeconds is the new CA;
      // earlier versions are the old CA.
      const sorted = [...entries].sort((a, b) => {
        if (a.cert.expiresAtSimSeconds !== b.cert.expiresAtSimSeconds) {
          return a.cert.expiresAtSimSeconds - b.cert.expiresAtSimSeconds;
        }
        const aTransNew = a.cert.transitional === true && a.cert.active !== true ? 1 : 0;
        const bTransNew = b.cert.transitional === true && b.cert.active !== true ? 1 : 0;
        if (aTransNew !== bTransNew) {
          return aTransNew - bTransNew;
        }
        return a.index - b.index;
      });

      const newest = sorted[sorted.length - 1]!;
      for (const entry of sorted) {
        const gen: CaGeneration = entry.cert.id === newest.cert.id ? "new" : "old";
        generationByCaId.set(entry.cert.id, gen);
      }
      rotatingFamilies.add(family);
    } else {
      const only = entries[0]!;
      singletons.push({ cert: only.cert, family, index: only.index });
    }
  }

  // Classify singleton families using memory, transitional/active flags, and
  // cross-family inactive->active pairing as a fallback.
  const unpairedInactive: { cert: CertificateState; family: string }[] = [];
  const candidateActive: { cert: CertificateState; family: string }[] = [];

  for (const s of singletons) {
    const ca = s.cert;
    const remembered = memory?.generationByCaId.get(ca.id);
    if (remembered === "new") {
      generationByCaId.set(ca.id, "new");
      rotatingFamilies.add(s.family);
    } else if (ca.transitional === true && ca.active !== true) {
      generationByCaId.set(ca.id, "new");
      rotatingFamilies.add(s.family);
    } else if (ca.active === false) {
      generationByCaId.set(ca.id, "old");
      unpairedInactive.push({ cert: ca, family: s.family });
    } else if (
      memory &&
      memory.initialCaIds.size > 0 &&
      !memory.initialCaIds.has(ca.id)
    ) {
      generationByCaId.set(ca.id, "new");
      rotatingFamilies.add(s.family);
    } else {
      generationByCaId.set(ca.id, "old");
      candidateActive.push({ cert: ca, family: s.family });
    }
  }

  // Cross-family pairing fallback when two versions of a CA have completely
  // different names in a stateless snapshot (one inactive old, one active new).
  if (unpairedInactive.length > 0 && candidateActive.length > 0) {
    const claimedActiveIds = new Set<Id>();
    for (const oldEntry of unpairedInactive) {
      let bestMatch: { cert: CertificateState; family: string } | null = null;
      for (const cand of candidateActive) {
        if (claimedActiveIds.has(cand.cert.id)) continue;
        if (cand.cert.expiresAtSimSeconds <= oldEntry.cert.expiresAtSimSeconds) continue;
        if (
          cand.cert.location !== oldEntry.cert.location &&
          !shareDeployment(cand.cert.deployments, oldEntry.cert.deployments)
        ) {
          continue;
        }
        if (
          !bestMatch ||
          cand.cert.expiresAtSimSeconds > bestMatch.cert.expiresAtSimSeconds
        ) {
          bestMatch = cand;
        }
      }
      if (bestMatch) {
        claimedActiveIds.add(bestMatch.cert.id);
        generationByCaId.set(bestMatch.cert.id, "new");
        rotatingFamilies.add(oldEntry.family);
        rotatingFamilies.add(bestMatch.family);
      }
    }
  }

  if (memory) {
    for (const [id, gen] of generationByCaId) {
      memory.generationByCaId.set(id, gen);
    }
    for (const [id, family] of familyByCaId) {
      memory.familyByCaId.set(id, family);
    }
    for (const family of rotatingFamilies) {
      memory.rotatingFamilies.add(family);
    }
  }

  return {
    generationByCaId,
    expiredByCaId,
    nameByCaId,
    familyByCaId,
    activeByCaId,
    rotatingFamilies,
  };
}

/**
 * Classify a node's `NodeState.trust` into badge display info.
 * Returns `null` when `node.trust` is absent so lessons without certificate
 * state incur zero visual or behavioral changes.
 */
export function classifyNodeTrust(
  node: NodeState,
  classification: CaClassificationResult,
  memory?: CaGenerationMemory,
): NodeTrustBadgeInfo | null {
  const trust = node.trust;
  if (!trust) {
    return null;
  }

  const seenIds = new Set<Id>();
  const uniqueTrustIds: Id[] = [];
  for (const id of trust.trusts) {
    if (!seenIds.has(id)) {
      seenIds.add(id);
      uniqueTrustIds.push(id);
    }
  }

  const resolveGen = (caId: Id): CaGeneration => {
    const current = classification.generationByCaId.get(caId);
    if (current) return current;
    const remembered = memory?.generationByCaId.get(caId);
    if (remembered) return remembered;
    // A CA id referenced by a node after deletion from `certificates` is stale/old.
    return "old";
  };

  const resolveFamily = (caId: Id): string => {
    return (
      classification.familyByCaId.get(caId) ??
      memory?.familyByCaId.get(caId) ??
      caId
    );
  };

  let hasNew = false;
  let hasOld = false;
  let hasRotatingOld = false;
  const trustedNames: string[] = [];

  // Track per-family expiration so an expired old CA alongside a valid new CA
  // in the same family doesn't falsely flag the node as expired.
  const familyHasExpired = new Map<string, boolean>();
  const familyHasValid = new Map<string, boolean>();

  for (const caId of uniqueTrustIds) {
    const gen = resolveGen(caId);
    const family = resolveFamily(caId);
    const expired = classification.expiredByCaId.get(caId) ?? false;
    const name = classification.nameByCaId.get(caId) ?? caId;
    const inRotatingFamily = classification.rotatingFamilies.has(family);
    const isInactive = classification.activeByCaId.get(caId) === false;
    const isMissingFromCerts = !classification.generationByCaId.has(caId);

    trustedNames.push(`${name} (${gen})`);

    if (gen === "new") {
      hasNew = true;
    } else {
      hasOld = true;
      if (inRotatingFamily || isInactive || isMissingFromCerts) {
        hasRotatingOld = true;
      }
    }

    if (expired) {
      familyHasExpired.set(family, true);
    } else {
      familyHasValid.set(family, true);
    }
  }

  let hasExpiredCa = false;
  for (const [family, expired] of familyHasExpired) {
    if (expired && !familyHasValid.get(family)) {
      hasExpiredCa = true;
      break;
    }
  }

  let trustMode: NodeTrustMode;
  if (uniqueTrustIds.length === 0) {
    trustMode = "none";
  } else if (hasNew && hasOld) {
    // If the node trusts a new rotating CA plus only an unrelated unrotated
    // bystander CA (not in any rotating family, still active), report "new".
    const hasAnyKnownRotatingOld = classification.rotatingFamilies.size > 0;
    trustMode = hasRotatingOld || !hasAnyKnownRotatingOld ? "both" : "new";
  } else if (hasNew) {
    trustMode = "new";
  } else {
    trustMode = "old";
  }

  let leafGeneration: CaGeneration | "none" = "none";
  let leafExpired = false;
  let leafSignerName: string | undefined;
  if (trust.leafSignedBy) {
    leafGeneration = resolveGen(trust.leafSignedBy);
    leafExpired = classification.expiredByCaId.get(trust.leafSignedBy) ?? false;
    const rawName =
      classification.nameByCaId.get(trust.leafSignedBy) ?? trust.leafSignedBy;
    leafSignerName = `${rawName} (${leafGeneration})`;
  }

  const trustLabel = hasExpiredCa
    ? "! EXP"
    : trustMode === "old"
      ? "CA1"
      : trustMode === "both"
        ? "1+2"
        : trustMode === "new"
          ? "CA2"
          : "NO CA";

  const leafLabel =
    leafGeneration === "none"
      ? ""
      : leafExpired
        ? leafGeneration === "new"
          ? "!L2"
          : "!L1"
        : leafGeneration === "new"
          ? "L2"
          : "L1";

  const accentHex =
    hasExpiredCa || leafExpired
      ? TRUST_COLORS.expired
      : trustMode === "new"
        ? TRUST_COLORS.newCa
        : trustMode === "both"
          ? TRUST_COLORS.bothCa
          : trustMode === "old"
            ? TRUST_COLORS.oldCa
            : TRUST_COLORS.none;

  return {
    trustMode,
    leafGeneration,
    hasExpiredCa,
    leafExpired,
    trustedNames,
    leafSignerName,
    trustLabel,
    leafLabel,
    accentHex,
  };
}

// ---------------------------------------------------------------------------
// Trust link routing, hub detection, and reason-label layout
// ---------------------------------------------------------------------------

export const HUB_DEGREE_THRESHOLD = 8;
export const MAX_TRUST_REASON_LABELS = 4;

export interface ResolvedNodeAnchor {
  nodeId: Id;
  rackId: Id;
  hostServerId?: Id;
  centerX: number;
  centerY: number;
  centerZ: number;
  topY: number;
  frontZ: number;
  width: number;
  height: number;
  depth: number;
  isVm: boolean;
}

export interface ResolvedTrustLink {
  link: TrustLink;
  kind: "hub" | "peer";
  hubNodeId?: Id;
  /** Cubic Bezier control points [p0, p1, p2, p3]. */
  p0: THREE.Vector3;
  p1: THREE.Vector3;
  p2: THREE.Vector3;
  p3: THREE.Vector3;
  midpoint: THREE.Vector3;
  baseColorHex: string;
  baseRadius: number;
  layer: "quiet-hub" | "active" | "broken";
}

export interface TrustReasonLabelPlacement {
  key: string;
  status: "broken" | "transition";
  reason: string;
  count: number;
  linkLabel?: string;
  text: string;
  position: THREE.Vector3;
}

export function getTrustLinkStatusColor(status: TrustLink["status"]): string {
  switch (status) {
    case "broken":
      return TRUST_COLORS.linkBroken;
    case "transition":
      return TRUST_COLORS.linkTransition;
    case "ok":
    default:
      return TRUST_COLORS.linkOk;
  }
}

/**
 * Evaluate a cubic Bezier curve at parameter `t` in [0, 1].
 */
export function evaluateCubicBezier(
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  p2: THREE.Vector3,
  p3: THREE.Vector3,
  t: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const u = clamp(t, 0, 1);
  const inv = 1 - u;
  const b0 = inv * inv * inv;
  const b1 = 3 * inv * inv * u;
  const b2 = 3 * inv * u * u;
  const b3 = u * u * u;
  return out.set(
    b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
    b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
    b0 * p0.z + b1 * p1.z + b2 * p2.z + b3 * p3.z,
  );
}

function resolveNodeAnchor(
  nodeId: Id,
  layout: DatacenterLayout,
  vmLayout?: VmLayoutData | null,
): ResolvedNodeAnchor | null {
  const vm = vmLayout?.vmById.get(nodeId);
  if (vm) {
    return {
      nodeId,
      rackId: vm.rackId,
      hostServerId: vm.hostServerId,
      centerX: vm.centerX,
      centerY: vm.centerY,
      centerZ: vm.centerZ,
      topY: vm.topY,
      frontZ: vm.centerZ + vm.depth * 0.5,
      width: vm.width,
      height: vm.height,
      depth: vm.depth,
      isVm: true,
    };
  }
  const server = layout.serverById.get(nodeId);
  if (server) {
    return {
      nodeId,
      rackId: server.rackId,
      centerX: server.centerX,
      centerY: server.centerY,
      centerZ: server.frontZ,
      topY: server.topY,
      frontZ: server.frontZ,
      width: RACK_WIDTH * 0.9,
      height: server.chassisHeight,
      depth: 0.2,
      isVm: false,
    };
  }
  return null;
}

/**
 * Compute clean 3D curves for all `snapshot.trustLinks`.
 *
 * Automatically detects high-degree hub nodes (e.g. a central control node
 * connected to ~40 agents) and bundles their fan-out links through shared
 * rack/host trunk corridors behind the VM text planes so ~43 links read as
 * structured architectural trunks instead of spaghetti. Peer-to-peer links
 * arch smoothly forward with deterministic stagger; broken and transitioning
 * links step forward in Z and radius so anomalies pop out immediately.
 */
export function computeTrustLinkGeometries(
  trustLinks: readonly TrustLink[] | undefined,
  layout: DatacenterLayout | null,
  vmLayout?: VmLayoutData | null,
): ResolvedTrustLink[] {
  if (!trustLinks || trustLinks.length === 0 || !layout) {
    return [];
  }

  // Count node degrees across valid endpoints to identify fan-out hubs purely
  // from graph topology.
  const degreeByNode = new Map<Id, number>();
  const validLinks: {
    link: TrustLink;
    from: ResolvedNodeAnchor;
    to: ResolvedNodeAnchor;
  }[] = [];

  for (const link of trustLinks) {
    if (link.fromNodeId === link.toNodeId) continue;
    const from = resolveNodeAnchor(link.fromNodeId, layout, vmLayout);
    const to = resolveNodeAnchor(link.toNodeId, layout, vmLayout);
    if (!from || !to) continue;
    validLinks.push({ link, from, to });
    degreeByNode.set(link.fromNodeId, (degreeByNode.get(link.fromNodeId) ?? 0) + 1);
    degreeByNode.set(link.toNodeId, (degreeByNode.get(link.toNodeId) ?? 0) + 1);
  }

  if (validLinks.length === 0) {
    return [];
  }

  const hubNodes = new Set<Id>();
  for (const [nodeId, deg] of degreeByNode) {
    if (deg >= HUB_DEGREE_THRESHOLD) {
      hubNodes.add(nodeId);
    }
  }

  const resolved: ResolvedTrustLink[] = [];
  let peerIdx = 0;

  for (let i = 0; i < validLinks.length; i++) {
    const { link, from, to } = validLinks[i]!;
    const fromIsHub = hubNodes.has(link.fromNodeId);
    const toIsHub = hubNodes.has(link.toNodeId);
    const isHubLink = (fromIsHub || toIsHub) && !(fromIsHub && toIsHub);

    const status = link.status;
    const baseColorHex = getTrustLinkStatusColor(status);

    if (isHubLink) {
      const hub = fromIsHub ? from : to;
      const spoke = fromIsHub ? to : from;

      const hubRack = layout.rackById.get(hub.rackId);
      const spokeRack = layout.rackById.get(spoke.rackId);
      const spokeHost = spoke.hostServerId
        ? layout.serverById.get(spoke.hostServerId)
        : undefined;

      // Tuck steady green hub links slightly recessed behind VM front faces
      // so they form crisp bundled conduits without occluding VM nameplates.
      // Pull transitioning and broken hub links slightly prouder for visibility.
      const anchorZOffset =
        status === "broken" ? 0.03 : status === "transition" ? -0.02 : -0.07;
      const p0 = new THREE.Vector3(
        hub.centerX,
        hub.topY + 0.015,
        hub.centerZ + anchorZOffset,
      );
      const p3 = new THREE.Vector3(
        spoke.centerX,
        spoke.topY + 0.015,
        spoke.centerZ + anchorZOffset,
      );

      // Shared rack-to-rack corridor Z and host-shelf corridor Y create clean
      // visual bundling across all ~43 hub links.
      const corridorZ =
        status === "broken"
          ? SERVER_FRONT_Z + 0.34
          : status === "transition"
            ? SERVER_FRONT_Z + 0.24
            : SERVER_FRONT_Z + 0.12;

      const sameRack = hub.rackId === spoke.rackId;
      const hubBusX = hubRack ? hubRack.centerX : hub.centerX;
      const spokeBusX = spokeRack ? spokeRack.centerX : spoke.centerX;
      const spokeBusY = spokeHost ? spokeHost.bottomY - 0.015 : spoke.topY + 0.14;
      const hubBusY = Math.max(hub.topY + 0.16, (hub.topY + spokeBusY) * 0.5 + 0.12);

      // Control points converge along the hub rack trunk -> target rack/host trunk.
      const p1 = new THREE.Vector3(
        sameRack ? hubBusX + (spoke.centerX - hubBusX) * 0.25 : hubBusX + (spokeBusX - hubBusX) * 0.32,
        sameRack ? (hub.topY + spokeBusY) * 0.5 + 0.18 : hubBusY,
        corridorZ,
      );
      const p2 = new THREE.Vector3(
        sameRack ? spoke.centerX : spokeBusX + (spoke.centerX - spokeBusX) * 0.38,
        spokeBusY + (sameRack ? 0.06 : 0.10),
        corridorZ,
      );

      const midpoint = evaluateCubicBezier(p0, p1, p2, p3, 0.5);
      const baseRadius =
        status === "broken" ? 0.018 : status === "transition" ? 0.012 : 0.0075;
      const layer: ResolvedTrustLink["layer"] =
        status === "broken"
          ? "broken"
          : status === "transition"
            ? "active"
            : "quiet-hub";

      resolved.push({
        link,
        kind: "hub",
        hubNodeId: hub.nodeId,
        p0,
        p1,
        p2,
        p3,
        midpoint,
        baseColorHex,
        baseRadius,
        layer,
      });
    } else {
      // Peer-to-peer link (representative internal TLS links):
      // Arch cleanly forward into the front aisle with deterministic stagger.
      const staggerBand = peerIdx % 5;
      peerIdx++;

      const frontBaseZ = Math.max(from.frontZ, to.frontZ);
      const p0 = new THREE.Vector3(from.centerX, from.centerY + from.height * 0.18, from.frontZ + 0.03);
      const p3 = new THREE.Vector3(to.centerX, to.centerY + to.height * 0.18, to.frontZ + 0.03);

      const dx = p3.x - p0.x;
      const dy = p3.y - p0.y;
      const span = Math.hypot(dx, dy);

      const aislePush =
        clamp(0.28 + span * 0.085, 0.28, 0.85) +
        staggerBand * 0.065 +
        (status === "broken" ? 0.16 : status === "transition" ? 0.08 : 0);
      const verticalArc =
        clamp(0.18 + span * 0.075, 0.18, 0.72) + (staggerBand % 3) * 0.08;

      const p1 = new THREE.Vector3(
        p0.x + dx * 0.28,
        p0.y + dy * 0.28 + verticalArc,
        frontBaseZ + aislePush,
      );
      const p2 = new THREE.Vector3(
        p0.x + dx * 0.72,
        p0.y + dy * 0.72 + verticalArc,
        frontBaseZ + aislePush,
      );

      const midpoint = evaluateCubicBezier(p0, p1, p2, p3, 0.5);
      const baseRadius =
        status === "broken" ? 0.025 : status === "transition" ? 0.017 : 0.013;
      const layer: ResolvedTrustLink["layer"] =
        status === "broken" ? "broken" : "active";

      resolved.push({
        link,
        kind: "peer",
        p0,
        p1,
        p2,
        p3,
        midpoint,
        baseColorHex,
        baseRadius,
        layer,
      });
    }
  }

  return resolved;
}

/**
 * Truncate a link reason string cleanly to stay legible in 3D room view.
 */
export function formatTrustReasonShort(reason: string, maxChars = 42): string {
  const trimmed = reason.trim().replace(/\s+/g, " ");
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(12, maxChars - 1)).trimEnd()}…`;
}

/**
 * Consolidate and position short readable reason labels for broken (and
 * optionally transitioning) links with `link.reason`, deduplicating shared
 * reasons across bulk links (e.g. 42 broken agent links -> 1 clear badge)
 * and separating label positions so they never overlap into clutter.
 */
export function computeTrustLinkReasonLabels(
  resolvedLinks: readonly ResolvedTrustLink[],
  maxLabels = MAX_TRUST_REASON_LABELS,
): TrustReasonLabelPlacement[] {
  interface ReasonGroup {
    key: string;
    status: "broken" | "transition";
    reason: string;
    links: ResolvedTrustLink[];
  }

  const groupsByKey = new Map<string, ReasonGroup>();
  for (const rl of resolvedLinks) {
    if (rl.link.status !== "broken" && rl.link.status !== "transition") {
      continue;
    }
    const reason = rl.link.reason?.trim();
    if (!reason) continue;
    const key = `${rl.link.status}|${reason}`;
    let grp = groupsByKey.get(key);
    if (!grp) {
      grp = {
        key,
        status: rl.link.status,
        reason,
        links: [],
      };
      groupsByKey.set(key, grp);
    }
    grp.links.push(rl);
  }

  if (groupsByKey.size === 0) {
    return [];
  }

  // Prioritize broken over transition, then larger impacted groups first.
  const sortedGroups = [...groupsByKey.values()].sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === "broken" ? -1 : 1;
    }
    if (a.links.length !== b.links.length) {
      return b.links.length - a.links.length;
    }
    return a.key.localeCompare(b.key);
  });

  const selected = sortedGroups.slice(0, Math.max(0, maxLabels));
  const placements: TrustReasonLabelPlacement[] = [];

  for (const grp of selected) {
    const count = grp.links.length;
    const shortReason = formatTrustReasonShort(grp.reason, count > 1 ? 36 : 42);
    const linkLabel = count === 1 ? grp.links[0]!.link.label.trim() : undefined;
    const text =
      count > 1
        ? `${count} links · ${shortReason}`
        : shortReason;

    // Anchor at the link midpoint for a single link, or the mean midpoint pulled
    // slightly forward & upward for multi-link cascades so it sits cleanly over
    // the trunk.
    const pos = new THREE.Vector3();
    for (const rl of grp.links) {
      pos.add(rl.midpoint);
    }
    pos.divideScalar(count);
    pos.y += count > 1 ? 0.32 : 0.14;
    pos.z = Math.max(pos.z + 0.24, SERVER_FRONT_Z + 1.05);

    placements.push({
      key: grp.key,
      status: grp.status,
      reason: grp.reason,
      count,
      linkLabel,
      text,
      position: pos,
    });
  }

  // Deterministic collision avoidance so two reason badges never stack on top
  // of each other in room view.
  const minSepX = 2.15;
  const minSepY = 0.56;
  for (let i = 1; i < placements.length; i++) {
    const cur = placements[i]!;
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (let j = 0; j < i; j++) {
        const prev = placements[j]!;
        const dx = Math.abs(cur.position.x - prev.position.x);
        const dy = Math.abs(cur.position.y - prev.position.y);
        if (dx < minSepX && dy < minSepY) {
          cur.position.y = prev.position.y + minSepY;
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  return placements;
}
