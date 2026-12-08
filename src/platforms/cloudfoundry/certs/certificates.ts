import type { CertificateState, Id, NodeState, TrustLink } from "../../../core/contracts";
import { SECONDS_PER_DAY } from "../../../lessons/cert-rotation/cluster";
import { ROTATION_STATUS, VERBATIM_QUOTES } from "./commands";

/** Stable certificate IDs shared across inventory, node.trust, and trustLinks. */
export const CERT_IDS = {
  omRootCaV1: "om-root-ca-v1",
  omRootCaV2: "om-root-ca-v2",
  boshNatsCaV1: "bosh-nats-ca-v1",
  boshNatsCaV2: "bosh-nats-ca-v2",
  credhubDiegoCaV1: "credhub-diego-ca-v1",
  credhubDiegoCaV2: "credhub-diego-ca-v2",
  boshDnsCa: "bosh-dns-ca",
  servicesTlsCaV1: "services-tls-ca-v1",
  servicesTlsCaV2: "services-tls-ca-v2",
  omNonConfigLeaves: "om-non-configurable-leaves",
  credhubNonConfigLeaves: "credhub-non-configurable-leaves",
  gorouterLeaf: "gorouter-configurable-leaf",
  omUiSslCert: "ops-manager-ui-ssl",
  omSamlCert: "ops-manager-saml",
  serviceInstanceLeaves: "service-instance-tls-leaves",
} as const;

export const CA_GUIDS = {
  oldRootCa: "ca-old-0001",
  newRootCa: "ca-new-0002",
} as const;

export interface CertExpiryPreset {
  rootCaDays: number;
  credhubCaDays: number;
  nonConfigLeafDays: number;
  gorouterLeafDays: number;
  omUiSslDays: number;
  omSamlDays: number;
  servicesTlsCaDays: number;
  boshDnsCaDays: number;
}

export const SCENARIO_EXPIRY_PRESETS: Record<string, CertExpiryPreset> = {
  "whats-expiring": {
    rootCaDays: 300, // ~10 months left
    credhubCaDays: 300,
    nonConfigLeafDays: 240, // ~8 months left
    gorouterLeafDays: 210,
    omUiSslDays: 180,
    omSamlDays: 400,
    servicesTlsCaDays: 420,
    boshDnsCaDays: 500,
  },
  "standard-ca-rotation": {
    rootCaDays: 80, // inside 3m om expiring-certificates window
    credhubCaDays: 80,
    nonConfigLeafDays: 75,
    gorouterLeafDays: 70,
    omUiSslDays: 210,
    omSamlDays: 450,
    servicesTlsCaDays: 420,
    boshDnsCaDays: 500,
  },
  "leaf-only-rotation": {
    rootCaDays: 900, // plenty of root CA lifetime left
    credhubCaDays: 900,
    nonConfigLeafDays: 45, // expiring within 3m
    gorouterLeafDays: 320,
    omUiSslDays: 220,
    omSamlDays: 500,
    servicesTlsCaDays: 500,
    boshDnsCaDays: 600,
  },
  "gorouter-cert-replacement": {
    rootCaDays: 900,
    credhubCaDays: 900,
    nonConfigLeafDays: 500,
    gorouterLeafDays: 30, // expiring soon
    omUiSslDays: 240,
    omSamlDays: 500,
    servicesTlsCaDays: 500,
    boshDnsCaDays: 600,
  },
  "out-of-order-traps": {
    rootCaDays: 75,
    credhubCaDays: 75,
    nonConfigLeafDays: 70,
    gorouterLeafDays: 65,
    omUiSslDays: 210,
    omSamlDays: 450,
    servicesTlsCaDays: 420,
    boshDnsCaDays: 500,
  },
  "forgot-services-tls-ca": {
    rootCaDays: 80,
    credhubCaDays: 80,
    nonConfigLeafDays: 75,
    gorouterLeafDays: 70,
    omUiSslDays: 210,
    omSamlDays: 450,
    servicesTlsCaDays: 420,
    boshDnsCaDays: 500,
  },
  "expired-nats-ca": {
    rootCaDays: -5, // EXPIRED 5 days ago
    credhubCaDays: 30,
    nonConfigLeafDays: 10,
    gorouterLeafDays: 60,
    omUiSslDays: 180,
    omSamlDays: 360,
    servicesTlsCaDays: 420,
    boshDnsCaDays: 500,
  },
  "unfinished-rotation-upgrade": {
    rootCaDays: 90,
    credhubCaDays: 90,
    nonConfigLeafDays: 85,
    gorouterLeafDays: 80,
    omUiSslDays: 210,
    omSamlDays: 450,
    servicesTlsCaDays: 420,
    boshDnsCaDays: 500,
  },
};

export function daysFromNow(nowSimSeconds: number, days: number): number {
  return nowSimSeconds + days * SECONDS_PER_DAY;
}

/**
 * Builds the baseline Certificates-page inventory for a scenario at t = 0.
 * Note: BOSH agent mbus certs are intentionally omitted from this list because
 * docs/cert-rotation-facts.md notes "Agent mbus certs are not included" in the UI/API.
 */
export function createInitialCertificates(scenarioId: string): CertificateState[] {
  const preset =
    SCENARIO_EXPIRY_PRESETS[scenarioId] ?? SCENARIO_EXPIRY_PRESETS["standard-ca-rotation"]!;
  const isExpiredNats = scenarioId === "expired-nats-ca";

  return [
    {
      id: CERT_IDS.omRootCaV1,
      name: "Ops Manager root CA",
      kind: "ca",
      location: "ops_manager",
      configurable: false,
      deployments: ["p-bosh", "cf", "service-instance"],
      propagation: "3 of 3",
      rotationStatus: isExpiredNats
        ? ROTATION_STATUS.unknownState
        : ROTATION_STATUS.readyToRegenerateCa,
      expiresAtSimSeconds: daysFromNow(0, preset.rootCaDays),
      active: true,
      transitional: false,
    },
    {
      id: CERT_IDS.boshNatsCaV1,
      name: "BOSH NATS CA",
      kind: "ca",
      location: "ops_manager",
      configurable: false,
      deployments: ["p-bosh", "cf", "service-instance"],
      propagation: "3 of 3",
      rotationStatus: isExpiredNats
        ? ROTATION_STATUS.unknownState
        : ROTATION_STATUS.rotateParentCa,
      expiresAtSimSeconds: daysFromNow(0, preset.rootCaDays),
      active: true,
      transitional: false,
    },
    {
      id: CERT_IDS.credhubDiegoCaV1,
      name: "Diego root CA (CredHub)",
      kind: "ca",
      location: "credhub",
      configurable: false,
      deployments: ["cf"],
      propagation: "1 of 1",
      rotationStatus: ROTATION_STATUS.readyToRegenerateCa,
      expiresAtSimSeconds: daysFromNow(0, preset.credhubCaDays),
      active: true,
      transitional: false,
    },
    {
      id: CERT_IDS.boshDnsCa,
      name: "BOSH DNS CA",
      kind: "ca",
      location: "credhub",
      configurable: false,
      deployments: ["p-bosh", "cf", "service-instance"],
      propagation: "3 of 3",
      rotationStatus: ROTATION_STATUS.readyToRegenerateCa,
      expiresAtSimSeconds: daysFromNow(0, preset.boshDnsCaDays),
      active: true,
      transitional: false,
    },
    {
      id: CERT_IDS.servicesTlsCaV1,
      name: "/services/tls_ca",
      kind: "ca",
      location: "credhub",
      configurable: false,
      deployments: ["service-instance"],
      propagation: "1 of 1",
      rotationStatus: ROTATION_STATUS.readyToRegenerateCa,
      expiresAtSimSeconds: daysFromNow(0, preset.servicesTlsCaDays),
      active: true,
      transitional: false,
    },
    {
      id: CERT_IDS.omNonConfigLeaves,
      name: "Ops Manager non-configurable leaf certificates",
      kind: "leaf",
      location: "ops_manager",
      configurable: false,
      deployments: ["p-bosh", "cf"],
      propagation: "2 of 2",
      rotationStatus: ROTATION_STATUS.readyToRegenerateLeaf,
      expiresAtSimSeconds: daysFromNow(0, preset.nonConfigLeafDays),
      signedBy: CERT_IDS.omRootCaV1,
    },
    {
      id: CERT_IDS.credhubNonConfigLeaves,
      name: "CredHub non-configurable leaf certificates",
      kind: "leaf",
      location: "credhub",
      configurable: false,
      deployments: ["cf"],
      propagation: "1 of 1",
      rotationStatus: ROTATION_STATUS.readyToRegenerateLeaf,
      expiresAtSimSeconds: daysFromNow(0, preset.nonConfigLeafDays),
      signedBy: CERT_IDS.credhubDiegoCaV1,
    },
    {
      id: CERT_IDS.gorouterLeaf,
      name: "Gorouter certificate",
      kind: "leaf",
      location: "ops_manager",
      configurable: true,
      deployments: ["cf"],
      propagation: "1 of 1",
      rotationStatus: ROTATION_STATUS.readyToRegenerateConfigurableLeaf,
      expiresAtSimSeconds: daysFromNow(0, preset.gorouterLeafDays),
      signedBy: CERT_IDS.omRootCaV1,
    },
    {
      id: CERT_IDS.serviceInstanceLeaves,
      name: "Service instance TLS leaves",
      kind: "leaf",
      location: "credhub",
      configurable: false,
      deployments: ["service-instance"],
      propagation: "1 of 1",
      rotationStatus: ROTATION_STATUS.readyToRegenerateLeaf,
      expiresAtSimSeconds: daysFromNow(0, preset.nonConfigLeafDays + 120),
      signedBy: CERT_IDS.servicesTlsCaV1,
    },
    {
      id: CERT_IDS.omUiSslCert,
      name: "Tanzu Operations Manager SSL Certificate",
      kind: "leaf",
      location: "ops_manager",
      configurable: true,
      deployments: ["ops_manager"],
      propagation: "1 of 1",
      rotationStatus: ROTATION_STATUS.readyToRegenerateConfigurableLeaf,
      expiresAtSimSeconds: daysFromNow(0, preset.omUiSslDays),
    },
    {
      id: CERT_IDS.omSamlCert,
      name: "Ops Manager SAML certificate",
      kind: "leaf",
      location: "ops_manager",
      configurable: true,
      deployments: ["p-bosh"],
      propagation: "1 of 1",
      rotationStatus: ROTATION_STATUS.readyToRegenerateConfigurableLeaf,
      expiresAtSimSeconds: daysFromNow(0, preset.omSamlDays),
    },
  ];
}

export function cloneCertificates(certs: readonly CertificateState[]): CertificateState[] {
  return certs.map((c) => ({
    ...c,
    deployments: [...c.deployments],
  }));
}

/** Initializes every VM's trust store to the initial Ops Manager root CA (v1). */
export function initNodeTrust(nodes: NodeState[], caId: Id = CERT_IDS.omRootCaV1): void {
  for (const node of nodes) {
    node.trust = {
      trusts: [caId],
      leafSignedBy: caId,
    };
  }
}

/**
 * Representative EAR internal mTLS links. Labeled generically per docs/lessons/cert-rotation.md
 * ("internal TLS — leaf from the Ops Manager root CA") so no undocumented component-to-CA
 * mapping is implied.
 */
export const REPRESENTATIVE_INTERNAL_TLS_PAIRS: readonly [Id, Id][] = [
  ["router-0", "diego_cell-0"],
  ["router-1", "diego_cell-4"],
  ["router-2", "diego_cell-8"],
  ["cloud_controller-0", "diego_brain-0"],
  ["diego_brain-0", "diego_database-0"],
  ["uaa-0", "cloud_controller-0"],
];

/** Service-instance TLS links backed by `/services/tls_ca`. */
export const SERVICE_INSTANCE_TLS_PAIRS: readonly [Id, Id][] = [
  ["diego_cell-0", "service_instance-0"],
  ["diego_cell-3", "service_instance-1"],
];

export interface TrustLinkContext {
  nodes: readonly NodeState[];
  certificates: readonly CertificateState[];
  natsCaExpired: boolean;
  servicesTlsDisrupted: boolean;
  hasPendingCaPropagation: boolean;
  deletingOldCa: boolean;
}

function evaluatePeerTrustStatus(
  from: NodeState,
  to: NodeState,
  ctx: TrustLinkContext,
): { status: TrustLink["status"]; reason?: string } {
  const fromTrust = from.trust;
  const toTrust = to.trust;
  if (!fromTrust || !toTrust) {
    return { status: "ok" };
  }

  const fromSigner = fromTrust.leafSignedBy;
  const toSigner = toTrust.leafSignedBy;

  // Mutual TLS fails if either peer does not trust the other's leaf-signing CA.
  if (fromSigner && !toTrust.trusts.includes(fromSigner)) {
    return { status: "broken", reason: `${to.name} does not trust ${from.name} leaf CA` };
  }
  if (toSigner && !fromTrust.trusts.includes(toSigner)) {
    return { status: "broken", reason: `${from.name} does not trust ${to.name} leaf CA` };
  }

  // Transition state while both CAs are trusted, signers differ across peers, or propagation is pending.
  if (fromSigner !== toSigner) {
    return { status: "transition", reason: "peers on mixed leaf signers (both CAs trusted)" };
  }
  if (ctx.deletingOldCa && (fromTrust.trusts.length > 1 || toTrust.trusts.length > 1)) {
    return { status: "transition", reason: "removing old CA from trust store" };
  }
  if (ctx.hasPendingCaPropagation && (fromTrust.trusts.length === 1 || toTrust.trusts.length === 1)) {
    return { status: "transition", reason: "new transitional CA awaiting Apply Changes" };
  }
  if (fromTrust.trusts.length > 1 || toTrust.trusts.length > 1) {
    return { status: "transition", reason: "dual-CA trust active during rotation" };
  }

  return { status: "ok" };
}

/**
 * Computes all trust links for the current snapshot:
 * - BOSH Director <-> every BOSH-managed VM (agent <-> Director over NATS)
 * - Representative EAR internal mTLS links
 * - Service-instance TLS links (/services/tls_ca)
 */
export function buildTrustLinks(ctx: TrustLinkContext): TrustLink[] {
  const nodeById = new Map(ctx.nodes.map((n) => [n.id, n]));
  const director = nodeById.get("bosh_director-0");
  const links: TrustLink[] = [];

  if (director) {
    for (const node of ctx.nodes) {
      if (node.id === "bosh_director-0" || node.id === "ops_manager-0") continue;
      if (ctx.natsCaExpired) {
        links.push({
          id: `nats-${node.id}`,
          fromNodeId: director.id,
          toNodeId: node.id,
          label: "agent ↔ Director (NATS)",
          status: "broken",
          reason: `${VERBATIM_QUOTES.natsExpiredUnresponsive} (NATS CA expired)`,
        });
        continue;
      }

      const evalResult = evaluatePeerTrustStatus(director, node, ctx);
      links.push({
        id: `nats-${node.id}`,
        fromNodeId: director.id,
        toNodeId: node.id,
        label: "agent ↔ Director (NATS)",
        status: evalResult.status,
        ...(evalResult.reason ? { reason: evalResult.reason } : {}),
      });
    }
  }

  for (const [fromId, toId] of REPRESENTATIVE_INTERNAL_TLS_PAIRS) {
    const from = nodeById.get(fromId);
    const to = nodeById.get(toId);
    if (!from || !to) continue;

    if (ctx.natsCaExpired) {
      links.push({
        id: `mtls-${fromId}-${toId}`,
        fromNodeId: fromId,
        toNodeId: toId,
        label: "internal TLS — leaf from the Ops Manager root CA",
        status: "broken",
        reason: "Ops Manager root CA expired",
      });
      continue;
    }

    const evalResult = evaluatePeerTrustStatus(from, to, ctx);
    links.push({
      id: `mtls-${fromId}-${toId}`,
      fromNodeId: fromId,
      toNodeId: toId,
      label: "internal TLS — leaf from the Ops Manager root CA",
      status: evalResult.status,
      ...(evalResult.reason ? { reason: evalResult.reason } : {}),
    });
  }

  for (const [fromId, toId] of SERVICE_INSTANCE_TLS_PAIRS) {
    const from = nodeById.get(fromId);
    const to = nodeById.get(toId);
    if (!from || !to) continue;

    if (ctx.servicesTlsDisrupted) {
      links.push({
        id: `svc-tls-${fromId}-${toId}`,
        fromNodeId: fromId,
        toNodeId: toId,
        label: "service instance TLS (/services/tls_ca)",
        status: "broken",
        reason: `/services/tls_ca ${VERBATIM_QUOTES.servicesTlsCaExcluded}`,
      });
    } else {
      links.push({
        id: `svc-tls-${fromId}-${toId}`,
        fromNodeId: fromId,
        toNodeId: toId,
        label: "service instance TLS (/services/tls_ca)",
        status: "ok",
      });
    }
  }

  return links;
}
