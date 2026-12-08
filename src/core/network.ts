import type {
  BondState,
  ClusterSpec,
  Id,
  LinkEnd,
  NetworkDeviceLayout,
  NetworkDeviceState,
  NetworkDeviceStatus,
  NetworkLinkLayout,
  NetworkLinkState,
  NetworkState,
  RackLayout,
  VirtualIpState,
} from "./contracts";

// ---------------------------------------------------------------------------
// Constants (generic names and models per docs/rack-network.md)
// ---------------------------------------------------------------------------

export const NETWORK_RACK_ID: Id = "rack-net";
export const NETWORK_RACK_LABEL = "Rack N";
export const UPSTREAM_NETWORK_LABEL = "Upstream network";
export const DEFAULT_BOND_NAME = "bond0";
export const ACTIVE_BACKUP_BOND_MODE = "fault-tolerance (active-backup)";
export const DEFAULT_SWITCH_FIRMWARE = "10.4.2";

export const LEAF_SWITCH_MODEL = "1U 48-port 25G leaf switch";
export const MGMT_SWITCH_MODEL = "1U 48-port 1G management switch";
export const SPINE_SWITCH_MODEL = "1U 32-port 100G spine switch";
export const EDGE_ROUTER_MODEL = "2U edge router";

export const LEAF_SERVER_PORT_COUNT = 48;
export const LEAF_UPLINK_PORT_COUNT = 8;
export const LEAF_TOTAL_PORT_COUNT = LEAF_SERVER_PORT_COUNT + LEAF_UPLINK_PORT_COUNT; // 56
export const MGMT_PORT_COUNT = 48;
export const SPINE_PORT_COUNT = 32;
export const ROUTER_PORT_COUNT = 16;

// ---------------------------------------------------------------------------
// Topology generator (docs/rack-network.md)
// ---------------------------------------------------------------------------

export interface RackNetworkServerRef {
  id: Id;
  rackId: Id;
  slotU: number;
}

export interface RackNetworkTopology {
  racks: RackLayout[];
  networkDevices: NetworkDeviceLayout[];
  networkLinks: NetworkLinkLayout[];
}

/**
 * Derives the short rack token `<rack>` from a compute rack's id (e.g. "rack-b" -> "b").
 */
export function rackShortName(rack: Pick<RackLayout, "id">): string {
  const trimmed = rack.id.trim().toLowerCase();
  const withoutPrefix = trimmed.startsWith("rack-") ? trimmed.slice("rack-".length) : trimmed;
  return withoutPrefix.length > 0 ? withoutPrefix : trimmed;
}

/**
 * Builds the network rack (`rack-net`, "Rack N", `kind: "network"`, no zone) placed
 * immediately after the rightmost compute rack.
 */
export function createNetworkRack(racks: readonly RackLayout[]): RackLayout {
  const computeRacks = racks.filter((r) => r.kind !== "network" && r.id !== NETWORK_RACK_ID);
  const maxFloorIndex = computeRacks.reduce((max, r) => Math.max(max, r.floorIndex), -1);
  return {
    id: NETWORK_RACK_ID,
    label: NETWORK_RACK_LABEL,
    floorIndex: maxFloorIndex + 1,
    heightU: 42,
    kind: "network",
  };
}

/**
 * Pure topology generator from `docs/rack-network.md`.
 *
 * - Each compute rack gets `leaf-<rack>1` (U42), `leaf-<rack>2` (U41), `mgmt-<rack>` (U40).
 * - Network rack `rack-net` ("Rack N", `kind: "network"`, no zone, no servers) gets
 *   `spine-1` (U42), `spine-2` (U41), `router-1` (U38–39, 2U), `router-2` (U35–36, 2U).
 * - Every server (bare-metal node or physical hypervisor host, never VMs) cables:
 *   - `ens1f0` -> leaf 1 (`role: "data"`, `bond: "bond0"`)
 *   - `ens1f1` -> leaf 2 (`role: "data"`, `bond: "bond0"`)
 *   - `bmc` -> mgmt (`role: "mgmt"`)
 *   with switch ports numbered from 1 in ascending `slotU` order.
 * - Every leaf uplinks to `spine-1` (leaf port 49) and `spine-2` (leaf port 50).
 * - Every mgmt switch uplinks to `router-2`.
 * - Each spine uplinks to both `router-1` and `router-2`.
 * - Each router has a `role: "wan"` link to `{ kind: "external", label: "Upstream network" }`.
 */
export function generateRackNetworkTopology(
  inputRacks: readonly RackLayout[],
  servers: readonly RackNetworkServerRef[],
): RackNetworkTopology {
  const existingNetworkRack = inputRacks.find(
    (r) => r.kind === "network" || r.id === NETWORK_RACK_ID,
  );
  const computeRacks = inputRacks
    .filter((r) => r !== existingNetworkRack)
    .map((r) => ({ ...r }))
    .sort((a, b) => a.floorIndex - b.floorIndex || a.id.localeCompare(b.id));

  const networkRack: RackLayout = existingNetworkRack
    ? { ...existingNetworkRack, kind: "network" }
    : createNetworkRack(computeRacks);
  // Network rack never carries an availability zone.
  if (networkRack.zone !== undefined) {
    delete networkRack.zone;
  }

  const racks: RackLayout[] = [...computeRacks, networkRack];
  const networkDevices: NetworkDeviceLayout[] = [];
  const networkLinks: NetworkLinkLayout[] = [];

  const leafIdsInOrder: Id[] = [];
  const mgmtIdsInOrder: Id[] = [];

  for (const rack of computeRacks) {
    const suffix = rackShortName(rack);
    const leaf1Id: Id = `leaf-${suffix}1`;
    const leaf2Id: Id = `leaf-${suffix}2`;
    const mgmtId: Id = `mgmt-${suffix}`;

    networkDevices.push(
      {
        id: leaf1Id,
        name: leaf1Id,
        kind: "leaf-switch",
        rackId: rack.id,
        slotU: 42,
        heightU: 1,
        model: LEAF_SWITCH_MODEL,
        portCount: LEAF_TOTAL_PORT_COUNT,
      },
      {
        id: leaf2Id,
        name: leaf2Id,
        kind: "leaf-switch",
        rackId: rack.id,
        slotU: 41,
        heightU: 1,
        model: LEAF_SWITCH_MODEL,
        portCount: LEAF_TOTAL_PORT_COUNT,
      },
      {
        id: mgmtId,
        name: mgmtId,
        kind: "mgmt-switch",
        rackId: rack.id,
        slotU: 40,
        heightU: 1,
        model: MGMT_SWITCH_MODEL,
        portCount: MGMT_PORT_COUNT,
      },
    );

    leafIdsInOrder.push(leaf1Id, leaf2Id);
    mgmtIdsInOrder.push(mgmtId);

    // Cable every server in this rack in ascending slotU order (ports 1..N).
    const rackServers = servers
      .filter((s) => s.rackId === rack.id)
      .slice()
      .sort((a, b) => a.slotU - b.slotU || a.id.localeCompare(b.id));

    for (let i = 0; i < rackServers.length; i++) {
      const server = rackServers[i]!;
      const port = String(i + 1);
      networkLinks.push(
        {
          id: `${server.id}-ens1f0--${leaf1Id}`,
          a: { kind: "server", id: server.id, port: "ens1f0" },
          b: { kind: "device", id: leaf1Id, port },
          role: "data",
          bond: DEFAULT_BOND_NAME,
        },
        {
          id: `${server.id}-ens1f1--${leaf2Id}`,
          a: { kind: "server", id: server.id, port: "ens1f1" },
          b: { kind: "device", id: leaf2Id, port },
          role: "data",
          bond: DEFAULT_BOND_NAME,
        },
        {
          id: `${server.id}-bmc--${mgmtId}`,
          a: { kind: "server", id: server.id, port: "bmc" },
          b: { kind: "device", id: mgmtId, port },
          role: "mgmt",
        },
      );
    }
  }

  // Network rack devices: spines + edge routers
  networkDevices.push(
    {
      id: "spine-1",
      name: "spine-1",
      kind: "spine-switch",
      rackId: networkRack.id,
      slotU: 42,
      heightU: 1,
      model: SPINE_SWITCH_MODEL,
      portCount: SPINE_PORT_COUNT,
    },
    {
      id: "spine-2",
      name: "spine-2",
      kind: "spine-switch",
      rackId: networkRack.id,
      slotU: 41,
      heightU: 1,
      model: SPINE_SWITCH_MODEL,
      portCount: SPINE_PORT_COUNT,
    },
    {
      id: "router-1",
      name: "router-1",
      kind: "router",
      rackId: networkRack.id,
      slotU: 38,
      heightU: 2,
      model: EDGE_ROUTER_MODEL,
      portCount: ROUTER_PORT_COUNT,
    },
    {
      id: "router-2",
      name: "router-2",
      kind: "router",
      rackId: networkRack.id,
      slotU: 35,
      heightU: 2,
      model: EDGE_ROUTER_MODEL,
      portCount: ROUTER_PORT_COUNT,
    },
  );

  // Leaf -> Spine uplinks (leaf ports 49 and 50)
  for (let i = 0; i < leafIdsInOrder.length; i++) {
    const leafId = leafIdsInOrder[i]!;
    const spinePort = String(i + 1);
    networkLinks.push(
      {
        id: `${leafId}--spine-1`,
        a: { kind: "device", id: leafId, port: "49" },
        b: { kind: "device", id: "spine-1", port: spinePort },
        role: "uplink",
      },
      {
        id: `${leafId}--spine-2`,
        a: { kind: "device", id: leafId, port: "50" },
        b: { kind: "device", id: "spine-2", port: spinePort },
        role: "uplink",
      },
    );
  }

  // Mgmt switch -> router-2 uplinks (mgmt port 48 -> router-2 ports 3..)
  for (let i = 0; i < mgmtIdsInOrder.length; i++) {
    const mgmtId = mgmtIdsInOrder[i]!;
    const routerPort = String(i + 3);
    networkLinks.push({
      id: `${mgmtId}--router-2`,
      a: { kind: "device", id: mgmtId, port: String(MGMT_PORT_COUNT) },
      b: { kind: "device", id: "router-2", port: routerPort },
      role: "uplink",
    });
  }

  // Spine -> Router uplinks (spine ports 31/32 -> router ports 1/2)
  networkLinks.push(
    {
      id: "spine-1--router-1",
      a: { kind: "device", id: "spine-1", port: "31" },
      b: { kind: "device", id: "router-1", port: "1" },
      role: "uplink",
    },
    {
      id: "spine-1--router-2",
      a: { kind: "device", id: "spine-1", port: "32" },
      b: { kind: "device", id: "router-2", port: "1" },
      role: "uplink",
    },
    {
      id: "spine-2--router-1",
      a: { kind: "device", id: "spine-2", port: "31" },
      b: { kind: "device", id: "router-1", port: "2" },
      role: "uplink",
    },
    {
      id: "spine-2--router-2",
      a: { kind: "device", id: "spine-2", port: "32" },
      b: { kind: "device", id: "router-2", port: "2" },
      role: "uplink",
    },
  );

  // Router -> External WAN links (router port 16)
  networkLinks.push(
    {
      id: "router-1--external",
      a: { kind: "device", id: "router-1", port: String(ROUTER_PORT_COUNT) },
      b: { kind: "external", label: UPSTREAM_NETWORK_LABEL },
      role: "wan",
    },
    {
      id: "router-2--external",
      a: { kind: "device", id: "router-2", port: String(ROUTER_PORT_COUNT) },
      b: { kind: "external", label: UPSTREAM_NETWORK_LABEL },
      role: "wan",
    },
  );

  return { racks, networkDevices, networkLinks };
}

/**
 * Returns a copy of `spec` with the network rack (`rack-net`) and generated
 * `networkDevices` / `networkLinks` populated. Idempotent if `rack-net` is already present.
 * Hypervisor clusters (`spec.hosts` set) cable the physical hosts, never the VMs.
 */
export function withRackNetwork(spec: ClusterSpec): ClusterSpec {
  const physicalServers: readonly RackNetworkServerRef[] = spec.hosts ?? spec.machines;
  const topology = generateRackNetworkTopology(spec.racks, physicalServers);
  return {
    ...spec,
    racks: topology.racks,
    networkDevices: topology.networkDevices,
    networkLinks: topology.networkLinks,
  };
}

// ---------------------------------------------------------------------------
// Deep clone helpers for network layouts and states
// ---------------------------------------------------------------------------

export function cloneLinkEnd(end: LinkEnd): LinkEnd {
  return { ...end };
}

export function cloneNetworkDevices(
  devices: readonly NetworkDeviceLayout[],
): NetworkDeviceLayout[] {
  return devices.map((d) => ({ ...d }));
}

export function cloneNetworkLinks(links: readonly NetworkLinkLayout[]): NetworkLinkLayout[] {
  return links.map((l) => ({
    ...l,
    a: cloneLinkEnd(l.a),
    b: cloneLinkEnd(l.b),
  }));
}

export function cloneNetworkState(state: NetworkState): NetworkState {
  const cloned: NetworkState = {
    devices: state.devices.map((d) => ({ ...d })),
    links: state.links.map((l) => ({ ...l })),
  };
  if (state.bonds !== undefined) {
    cloned.bonds = state.bonds.map((b) => ({
      ...b,
      memberLinkIds: [...b.memberLinkIds],
    }));
  }
  if (state.vips !== undefined) {
    cloned.vips = state.vips.map((v) => ({ ...v }));
  }
  return cloned;
}

// ---------------------------------------------------------------------------
// Pure network state helpers (reusable by Lesson 7 and future network lessons)
// ---------------------------------------------------------------------------

/**
 * True when a switch or router is forwarding traffic and keeping its ports up.
 * During `"upgrading"` (installing a new image before reload) traffic still flows;
 * `"rebooting"` and `"down"` bring all ports down.
 */
export function isNetworkDeviceUp(status: NetworkDeviceStatus): boolean {
  return status === "up" || status === "upgrading";
}

function getServerEnd(link: NetworkLinkLayout): { id: Id; port: string } | undefined {
  if (link.a.kind === "server") return { id: link.a.id, port: link.a.port };
  if (link.b.kind === "server") return { id: link.b.id, port: link.b.port };
  return undefined;
}

/**
 * Builds an initial healthy `NetworkState` for a generated topology:
 * all devices `"up"`, all links `"up"` with `failureCount: 0`, and every server's
 * active-backup bond `"up"` with its first member (`ens1f0`) active.
 */
export function createInitialNetworkState(
  devices: readonly NetworkDeviceLayout[],
  links: readonly NetworkLinkLayout[],
  options?: {
    firmware?: string;
    vips?: readonly VirtualIpState[];
  },
): NetworkState {
  const firmware = options?.firmware;
  const deviceStates: NetworkDeviceState[] = devices.map((d) =>
    firmware !== undefined ? { id: d.id, status: "up", firmware } : { id: d.id, status: "up" },
  );

  const rawLinks: NetworkLinkState[] = links.map((l) => ({
    id: l.id,
    status: "up",
    failureCount: 0,
  }));

  const { bonds, links: linkStates } = evaluateBonds({
    linkLayouts: links,
    linkStates: rawLinks,
  });

  const state: NetworkState = {
    devices: deviceStates,
    links: linkStates,
    bonds,
  };
  if (options?.vips !== undefined) {
    state.vips = options.vips.map((v) => ({ ...v }));
  }
  return state;
}

export interface LinkEvaluationInput {
  linkLayouts: readonly NetworkLinkLayout[];
  deviceStates: readonly NetworkDeviceState[];
  prevLinkStates?: readonly NetworkLinkState[];
  /** Links forced down by physical fault (dead cable, flapping down phase, port not yet up). */
  downLinkIds?: ReadonlySet<Id>;
  /** Links currently experiencing link flapping (sets `NetworkLinkState.flapping = true`). */
  flappingLinkIds?: ReadonlySet<Id>;
  /** Optional servers whose NICs are down (e.g. powered off). */
  downServerIds?: ReadonlySet<Id>;
}

export interface LinkTransition {
  linkId: Id;
  from: "up" | "down";
  to: "up" | "down";
  serverId?: Id;
  serverPort?: string;
  bond?: string;
}

function isLinkEndUp(
  end: LinkEnd,
  deviceStatusById: ReadonlyMap<Id, NetworkDeviceStatus>,
  downServerIds?: ReadonlySet<Id>,
): boolean {
  if (end.kind === "external") return true;
  if (end.kind === "server") {
    return !(downServerIds?.has(end.id) ?? false);
  }
  const status = deviceStatusById.get(end.id);
  return status !== undefined ? isNetworkDeviceUp(status) : true;
}

/**
 * Purely derives each link's `"up" | "down"` status from device states and optional
 * physical link/server faults. Increments `failureCount` on every `"up" -> "down"`
 * transition and returns the transitions in link order.
 */
export function computeLinkStates(input: LinkEvaluationInput): {
  links: NetworkLinkState[];
  transitions: LinkTransition[];
} {
  const deviceStatusById = new Map<Id, NetworkDeviceStatus>(
    input.deviceStates.map((d) => [d.id, d.status]),
  );
  const prevById = new Map<Id, NetworkLinkState>(
    (input.prevLinkStates ?? []).map((l) => [l.id, l]),
  );

  const links: NetworkLinkState[] = [];
  const transitions: LinkTransition[] = [];

  for (const layout of input.linkLayouts) {
    const prev = prevById.get(layout.id);
    const forcedDown = input.downLinkIds?.has(layout.id) ?? false;
    const endsUp =
      isLinkEndUp(layout.a, deviceStatusById, input.downServerIds) &&
      isLinkEndUp(layout.b, deviceStatusById, input.downServerIds);
    const nextStatus: "up" | "down" = !forcedDown && endsUp ? "up" : "down";

    let failureCount = prev?.failureCount ?? 0;
    if (prev && prev.status !== nextStatus) {
      if (nextStatus === "down") {
        failureCount += 1;
      }
      const serverEnd = getServerEnd(layout);
      const transition: LinkTransition = {
        linkId: layout.id,
        from: prev.status,
        to: nextStatus,
      };
      if (serverEnd) {
        transition.serverId = serverEnd.id;
        transition.serverPort = serverEnd.port;
      }
      if (layout.bond !== undefined) {
        transition.bond = layout.bond;
      }
      transitions.push(transition);
    }

    const nextLink: NetworkLinkState = {
      id: layout.id,
      status: nextStatus,
      failureCount,
    };
    if (input.flappingLinkIds?.has(layout.id)) {
      nextLink.flapping = true;
    }
    if (prev?.active !== undefined) {
      nextLink.active = prev.active;
    }
    links.push(nextLink);
  }

  return { links, transitions };
}

export interface BondEvaluationInput {
  linkLayouts: readonly NetworkLinkLayout[];
  linkStates: readonly NetworkLinkState[];
  prevBonds?: readonly BondState[];
}

export interface BondTransition {
  serverId: Id;
  bondName: string;
  /**
   * - `"active-changed"`: active member switched to another up member (previous active went down).
   * - `"lost-all-active"`: bond transitioned from having an active member to no up member.
   * - `"active-restored"`: bond transitioned from no active member to an up member.
   */
  kind: "active-changed" | "lost-all-active" | "active-restored";
  prevActiveLinkId?: Id;
  prevActivePort?: string;
  nextActiveLinkId?: Id;
  nextActivePort?: string;
}

/**
 * Pure Linux active-backup bond evaluator (no primary; no failback).
 *
 * - Keeps the previous `activeLinkId` as long as that member link is still `"up"`.
 * - Otherwise switches to the first `"up"` member in layout order.
 * - If no member is `"up"`, `activeLinkId` becomes `undefined` and `status` is `"down"`.
 * - Stamps `active: true | false` onto bond member `NetworkLinkState` entries.
 */
export function evaluateBonds(input: BondEvaluationInput): {
  bonds: BondState[];
  links: NetworkLinkState[];
  transitions: BondTransition[];
} {
  const linkStatusById = new Map<Id, "up" | "down">(
    input.linkStates.map((l) => [l.id, l.status]),
  );
  const linkPortById = new Map<Id, string>();
  const bondGroupKeyOrder: string[] = [];
  const bondMembers = new Map<string, { serverId: Id; bondName: string; memberLinkIds: Id[] }>();

  for (const layout of input.linkLayouts) {
    if (layout.role !== "data" || !layout.bond) continue;
    const serverEnd = getServerEnd(layout);
    if (!serverEnd) continue;
    linkPortById.set(layout.id, serverEnd.port);
    const key = `${serverEnd.id}::${layout.bond}`;
    let group = bondMembers.get(key);
    if (!group) {
      group = { serverId: serverEnd.id, bondName: layout.bond, memberLinkIds: [] };
      bondMembers.set(key, group);
      bondGroupKeyOrder.push(key);
    }
    group.memberLinkIds.push(layout.id);
  }

  const prevBondByKey = new Map<string, BondState>(
    (input.prevBonds ?? []).map((b) => [`${b.serverId}::${b.name}`, b]),
  );

  const bonds: BondState[] = [];
  const transitions: BondTransition[] = [];
  const activeByLinkId = new Map<Id, boolean>();

  for (const key of bondGroupKeyOrder) {
    const group = bondMembers.get(key)!;
    const prev = prevBondByKey.get(key);
    const upMembers = group.memberLinkIds.filter((id) => linkStatusById.get(id) === "up");

    // Keep current active member while up (no failback without primary).
    let nextActiveLinkId: Id | undefined;
    if (
      prev?.activeLinkId !== undefined &&
      group.memberLinkIds.includes(prev.activeLinkId) &&
      linkStatusById.get(prev.activeLinkId) === "up"
    ) {
      nextActiveLinkId = prev.activeLinkId;
    } else {
      nextActiveLinkId = upMembers[0];
    }

    let status: BondState["status"];
    if (upMembers.length === 0) {
      status = "down";
    } else if (upMembers.length === group.memberLinkIds.length) {
      status = "up";
    } else {
      status = "degraded";
    }

    const bond: BondState = {
      serverId: group.serverId,
      name: group.bondName,
      mode: prev?.mode ?? ACTIVE_BACKUP_BOND_MODE,
      memberLinkIds: [...group.memberLinkIds],
      status,
    };
    if (nextActiveLinkId !== undefined) {
      bond.activeLinkId = nextActiveLinkId;
    }
    bonds.push(bond);

    for (const memberId of group.memberLinkIds) {
      activeByLinkId.set(memberId, memberId === nextActiveLinkId);
    }

    if (prev && prev.activeLinkId !== nextActiveLinkId) {
      const prevPort = prev.activeLinkId ? linkPortById.get(prev.activeLinkId) : undefined;
      const nextPort = nextActiveLinkId ? linkPortById.get(nextActiveLinkId) : undefined;
      if (prev.activeLinkId !== undefined && nextActiveLinkId === undefined) {
        const transition: BondTransition = {
          serverId: group.serverId,
          bondName: group.bondName,
          kind: "lost-all-active",
          prevActiveLinkId: prev.activeLinkId,
        };
        if (prevPort !== undefined) transition.prevActivePort = prevPort;
        transitions.push(transition);
      } else if (prev.activeLinkId === undefined && nextActiveLinkId !== undefined) {
        const transition: BondTransition = {
          serverId: group.serverId,
          bondName: group.bondName,
          kind: "active-restored",
          nextActiveLinkId,
        };
        if (nextPort !== undefined) transition.nextActivePort = nextPort;
        transitions.push(transition);
      } else if (prev.activeLinkId !== undefined && nextActiveLinkId !== undefined) {
        const transition: BondTransition = {
          serverId: group.serverId,
          bondName: group.bondName,
          kind: "active-changed",
          prevActiveLinkId: prev.activeLinkId,
          nextActiveLinkId,
        };
        if (prevPort !== undefined) transition.prevActivePort = prevPort;
        if (nextPort !== undefined) transition.nextActivePort = nextPort;
        transitions.push(transition);
      }
    }
  }

  const links: NetworkLinkState[] = input.linkStates.map((l) => {
    const active = activeByLinkId.get(l.id);
    if (active === undefined) return { ...l };
    return { ...l, active };
  });

  return { bonds, links, transitions };
}

// ---------------------------------------------------------------------------
// Data-plane reachability (control-plane & external router reachability)
// ---------------------------------------------------------------------------

export interface ReachabilityInput {
  serverIds: readonly Id[];
  controlPlaneServerIds: readonly Id[];
  devices: readonly NetworkDeviceLayout[];
  deviceStates: readonly NetworkDeviceState[];
  linkLayouts: readonly NetworkLinkLayout[];
  linkStates: readonly NetworkLinkState[];
  bonds?: readonly BondState[];
}

export interface ServerReachability {
  serverId: Id;
  /** True when the server has an active/up data link to an up leaf switch. */
  hasLocalLink: boolean;
  /**
   * True when the server can reach a quorum (strict majority) of control-plane nodes
   * over the data plane.
   */
  reachesControlPlane: boolean;
  /**
   * True when the server has a data-plane path to an up edge router (with an up WAN link
   * when WAN links exist in the topology).
   */
  reachesExternal: boolean;
  /** All servers in the same data-plane connected component (always includes `serverId`). */
  reachableServerIds: Id[];
  /** Control-plane servers in the same data-plane connected component. */
  reachableControlPlaneIds: Id[];
}

export interface NetworkReachability {
  /** True when a single data-plane component holds a strict majority of control-plane servers. */
  controlPlaneQuorum: boolean;
  /** Control-plane server IDs in the quorum component (empty if quorum is lost). */
  quorumControlPlaneIds: ReadonlySet<Id>;
  /** Reachability breakdown keyed by server ID. */
  byServerId: Record<Id, ServerReachability>;
  /** Partition of `serverIds` into data-plane connected components. */
  connectedComponents: Id[][];
}

const EXTERNAL_VERTEX = "external";

function serverVertex(id: Id): string {
  return `server:${id}`;
}

function deviceVertex(id: Id): string {
  return `device:${id}`;
}

function linkEndVertex(end: LinkEnd): string {
  if (end.kind === "server") return serverVertex(end.id);
  if (end.kind === "device") return deviceVertex(end.id);
  return EXTERNAL_VERTEX;
}

/**
 * Computes data-plane reachability across the physical topology.
 *
 * Only data-plane paths are traversed:
 * - `"data"` links: for bonded servers, only the bond's `activeLinkId`; for unbonded servers, any up data link.
 * - `"uplink"` links: only between non-management devices (`leaf-switch`, `spine-switch`, `router`).
 * - `"wan"` links: from an up `"router"` to `"external"`.
 * - `"mgmt"` links and `"mgmt-switch"` devices are strictly excluded (out-of-band BMC network).
 */
export function computeReachability(input: ReachabilityInput): NetworkReachability {
  const deviceKindById = new Map(input.devices.map((d) => [d.id, d.kind]));
  const deviceStatusById = new Map<Id, NetworkDeviceStatus>(
    input.deviceStates.map((d) => [d.id, d.status]),
  );
  const linkStatusById = new Map<Id, "up" | "down">(
    input.linkStates.map((l) => [l.id, l.status]),
  );

  // Map bonded link IDs to whether they are their bond's active link.
  const bondedLinkActive = new Map<Id, boolean>();
  for (const bond of input.bonds ?? []) {
    for (const memberId of bond.memberLinkIds) {
      bondedLinkActive.set(memberId, memberId === bond.activeLinkId);
    }
  }

  const adj = new Map<string, Set<string>>();
  const addEdge = (u: string, v: string): void => {
    let nu = adj.get(u);
    if (!nu) {
      nu = new Set();
      adj.set(u, nu);
    }
    nu.add(v);
    let nv = adj.get(v);
    if (!nv) {
      nv = new Set();
      adj.set(v, nv);
    }
    nv.add(u);
  };

  const deviceIsUsableDataPlane = (id: Id): boolean => {
    const kind = deviceKindById.get(id);
    if (kind === "mgmt-switch") return false;
    const status = deviceStatusById.get(id);
    return status !== undefined ? isNetworkDeviceUp(status) : true;
  };

  let hasAnyWanLink = false;
  for (const layout of input.linkLayouts) {
    if (layout.role === "wan") hasAnyWanLink = true;
    if (layout.role === "mgmt") continue;
    if (linkStatusById.get(layout.id) !== "up") continue;

    if (layout.role === "data") {
      const isBonded = bondedLinkActive.has(layout.id);
      if (isBonded && !bondedLinkActive.get(layout.id)) continue;
    }

    if (layout.a.kind === "device" && !deviceIsUsableDataPlane(layout.a.id)) continue;
    if (layout.b.kind === "device" && !deviceIsUsableDataPlane(layout.b.id)) continue;

    addEdge(linkEndVertex(layout.a), linkEndVertex(layout.b));
  }

  // Up routers (fallback external target if topology has routers without explicit WAN links).
  const upRouterVertices = new Set<string>();
  for (const d of input.devices) {
    if (d.kind === "router" && deviceIsUsableDataPlane(d.id)) {
      upRouterVertices.add(deviceVertex(d.id));
    }
  }

  const serverSet = new Set<Id>(input.serverIds);
  const cpSet = new Set<Id>(input.controlPlaneServerIds);
  const visitedServers = new Set<Id>();
  const connectedComponents: Id[][] = [];
  const componentIndexByServer = new Map<Id, number>();
  const componentExternal = new Map<number, boolean>();

  for (const startId of input.serverIds) {
    if (visitedServers.has(startId)) continue;
    const compIdx = connectedComponents.length;
    const compServers: Id[] = [];
    let reachesExt = false;

    const visitedVertices = new Set<string>([serverVertex(startId)]);
    const queue: string[] = [serverVertex(startId)];
    let head = 0;

    while (head < queue.length) {
      const v = queue[head++]!;
      if (v === EXTERNAL_VERTEX) {
        reachesExt = true;
      } else if (!hasAnyWanLink && upRouterVertices.has(v)) {
        reachesExt = true;
      } else if (v.startsWith("server:")) {
        const sid = v.slice("server:".length);
        if (serverSet.has(sid) && !visitedServers.has(sid)) {
          visitedServers.add(sid);
          compServers.push(sid);
          componentIndexByServer.set(sid, compIdx);
        }
      }

      const neighbors = adj.get(v);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (!visitedVertices.has(next)) {
          visitedVertices.add(next);
          queue.push(next);
        }
      }
    }

    // Preserve deterministic input server ordering within each component.
    const compServerSet = new Set(compServers);
    const orderedComp = input.serverIds.filter((id) => compServerSet.has(id));
    connectedComponents.push(orderedComp);
    componentExternal.set(compIdx, reachesExt);
  }

  // Determine control-plane quorum (strict majority of controlPlaneServerIds in one component).
  const cpCount = input.controlPlaneServerIds.length;
  const majorityNeeded = cpCount > 0 ? Math.floor(cpCount / 2) + 1 : Number.POSITIVE_INFINITY;
  let quorumComponentIdx = -1;
  const quorumControlPlaneIds = new Set<Id>();

  for (let i = 0; i < connectedComponents.length; i++) {
    const compCps = connectedComponents[i]!.filter((id) => cpSet.has(id));
    if (compCps.length >= majorityNeeded) {
      quorumComponentIdx = i;
      for (const id of compCps) quorumControlPlaneIds.add(id);
      break;
    }
  }

  const controlPlaneQuorum = quorumComponentIdx !== -1;
  const byServerId: Record<Id, ServerReachability> = {};

  for (const serverId of input.serverIds) {
    const compIdx = componentIndexByServer.get(serverId)!;
    const compServers = connectedComponents[compIdx]!;
    const compCps = compServers.filter((id) => cpSet.has(id));
    const neighbors = adj.get(serverVertex(serverId));
    const hasLocalLink = neighbors !== undefined && neighbors.size > 0;

    byServerId[serverId] = {
      serverId,
      hasLocalLink,
      reachesControlPlane: controlPlaneQuorum && compIdx === quorumComponentIdx,
      reachesExternal: componentExternal.get(compIdx) ?? false,
      reachableServerIds: [...compServers],
      reachableControlPlaneIds: compCps,
    };
  }

  return {
    controlPlaneQuorum,
    quorumControlPlaneIds,
    byServerId,
    connectedComponents,
  };
}

export function canServerReachControlPlane(
  reachability: NetworkReachability,
  serverId: Id,
): boolean {
  return reachability.byServerId[serverId]?.reachesControlPlane ?? false;
}

export function canServerReachExternal(
  reachability: NetworkReachability,
  serverId: Id,
): boolean {
  return reachability.byServerId[serverId]?.reachesExternal ?? false;
}

export function canServersCommunicate(
  reachability: NetworkReachability,
  serverA: Id,
  serverB: Id,
): boolean {
  return reachability.byServerId[serverA]?.reachableServerIds.includes(serverB) ?? false;
}

// ---------------------------------------------------------------------------
// Combined pure evaluation helper
// ---------------------------------------------------------------------------

export interface EvaluateNetworkInput {
  serverIds: readonly Id[];
  controlPlaneServerIds: readonly Id[];
  devices: readonly NetworkDeviceLayout[];
  linkLayouts: readonly NetworkLinkLayout[];
  deviceStates: readonly NetworkDeviceState[];
  prevState?: NetworkState;
  downLinkIds?: ReadonlySet<Id>;
  flappingLinkIds?: ReadonlySet<Id>;
  downServerIds?: ReadonlySet<Id>;
  vips?: readonly VirtualIpState[];
}

export interface EvaluateNetworkResult {
  state: NetworkState;
  linkTransitions: LinkTransition[];
  bondTransitions: BondTransition[];
  reachability: NetworkReachability;
}

/**
 * Pure one-shot evaluator combining `computeLinkStates`, `evaluateBonds`, and
 * `computeReachability` into an updated `NetworkState` plus structured transitions.
 */
export function evaluateNetwork(input: EvaluateNetworkInput): EvaluateNetworkResult {
  const { links: rawLinks, transitions: linkTransitions } = computeLinkStates({
    linkLayouts: input.linkLayouts,
    deviceStates: input.deviceStates,
    prevLinkStates: input.prevState?.links,
    downLinkIds: input.downLinkIds,
    flappingLinkIds: input.flappingLinkIds,
    downServerIds: input.downServerIds,
  });

  const { bonds, links, transitions: bondTransitions } = evaluateBonds({
    linkLayouts: input.linkLayouts,
    linkStates: rawLinks,
    prevBonds: input.prevState?.bonds,
  });

  const reachability = computeReachability({
    serverIds: input.serverIds,
    controlPlaneServerIds: input.controlPlaneServerIds,
    devices: input.devices,
    deviceStates: input.deviceStates,
    linkLayouts: input.linkLayouts,
    linkStates: links,
    bonds,
  });

  const state: NetworkState = {
    devices: input.deviceStates.map((d) => ({ ...d })),
    links,
    bonds,
  };
  const nextVips = input.vips ?? input.prevState?.vips;
  if (nextVips !== undefined) {
    state.vips = nextVips.map((v) => ({ ...v }));
  }

  return {
    state,
    linkTransitions,
    bondTransitions,
    reachability,
  };
}
