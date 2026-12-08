import * as THREE from "three";
import {
  STATUS_COLORS,
  type BondState,
  type ClusterSnapshot,
  type Id,
  type LinkEnd,
  type NetworkDeviceLayout,
  type NetworkDeviceState,
  type NetworkDeviceStatus,
  type NetworkLinkLayout,
  type NetworkLinkState,
  type NodeState,
  type SimEvent,
  type VirtualIpState,
} from "../core/contracts";
import {
  HEADER_HEIGHT,
  RACK_WIDTH,
  SERVER_FRONT_Z,
  clamp,
  easeInOutCubic,
  type DatacenterLayout,
  type NetworkDevicePlacement,
  type RackPlacement,
  type ServerPlacement,
} from "./layout";

// ---------------------------------------------------------------------------
// Color-blind-safe palette & visual constants for network gear and cables
// ---------------------------------------------------------------------------

export const NETWORK_COLORS = {
  switchChassis: "#111722",
  routerChassis: "#0f1520",
  rackNetAccent: "#2dd4bf",
  leaf1Cable: "#38bdf8", // bright sky cyan (solid)
  leaf2Cable: "#f59e0b", // warm amber (ticked/segmented pattern)
  mgmtCable: "#94a3b8", // muted slate-lavender
  uplinkPrimary: "#2dd4bf", // teal (spine-1 / router-1, solid)
  uplinkSecondary: "#c084fc", // violet (spine-2 / router-2, ticked)
  wanCable: "#34d399", // emerald (router -> upstream network)
  downCable: STATUS_COLORS.failed, // #E5484D
  flappingCable: "#f59e0b", // amber
  portUp: "#22c55e",
  portUpSoft: "#16a34a",
  portFlapping: "#f59e0b",
  portOff: "#1a2332",
  statusUp: "#22c55e",
  statusUpgrading: "#38bdf8",
  statusRebooting: "#f59e0b",
  statusDown: STATUS_COLORS.failed,
  apiVip: "#38bdf8",
  ingressVip: "#a78bfa",
  vipOffline: "#64748b",
  timerGrace: "#f59e0b",
  timerDelete: "#f97316",
  timerAlert: STATUS_COLORS.failed,
  timerPaused: "#a78bfa",
} as const;

export type PortLedState = "up" | "flapping" | "off";

export interface ResolvedNetworkDevice {
  placement: NetworkDevicePlacement;
  status: NetworkDeviceStatus;
  firmware: string;
  progress: number;
  activity: string;
  portStates: PortLedState[];
  connectedPorts: number;
  upPorts: number;
  /** 0..1 port-by-port recovery sweep after returning from rebooting/down -> up. */
  recoveryFraction: number;
}

export type CablePattern = "solid" | "ticked" | "dashed";

export interface CableSegment {
  start: THREE.Vector3;
  end: THREE.Vector3;
}

export interface ResolvedNetworkLink {
  layout: NetworkLinkLayout;
  status: "up" | "down";
  flapping: boolean;
  /** True if carrying traffic (active bond member, or non-bond up link). */
  active: boolean;
  /** Secondary path cue (leaf-2 / spine-2 / router-2) for pattern + color distinction. */
  isSecondaryPath: boolean;
  pattern: CablePattern;
  colorHex: string;
  radius: number;
  opacity: number;
  showBeads: boolean;
  beadSpeed: number;
  points: THREE.Vector3[];
  cumulativeLengths: number[];
  totalLength: number;
  /** World coordinate for the red X marker when status === "down". */
  downMarkerPos: THREE.Vector3;
}

export interface UpstreamWallPlacement {
  position: THREE.Vector3;
  label: string;
}

export interface ZoneModeBannerInfo {
  title: string;
  detail: string;
  severity: "partial" | "full";
}

export interface ResolvedVipFlag {
  vip: VirtualIpState;
  position: THREE.Vector3;
  accentHex: string;
  offline: boolean;
  offlineLabel: string;
  jumping: boolean;
  jumpFlash: number;
  anchorNodeId?: Id;
}

// ---------------------------------------------------------------------------
// Helpers: device/link classification
// ---------------------------------------------------------------------------

export function hasNetworkGear(
  snapshot: Pick<ClusterSnapshot, "datacenter"> | null | undefined,
): boolean {
  return Boolean(
    snapshot?.datacenter.networkDevices &&
      snapshot.datacenter.networkDevices.length > 0,
  );
}

export function isSecondaryDeviceName(nameOrId: string): boolean {
  const lower = nameOrId.toLowerCase();
  return (
    /(?:^|[-_])(?:leaf-[a-z]*2|spine-?2|router-?2)\b/.test(lower) ||
    /2$/.test(lower)
  );
}

/**
 * Resolve every link's effective state (status, flapping, active-vs-standby)
 * from `snapshot.network`, falling back to all-up defaults when `snapshot.network`
 * is omitted (lessons 1–6).
 */
export function resolveLinkStateMap(
  snapshot: ClusterSnapshot,
): Map<Id, NetworkLinkState> {
  const links = snapshot.datacenter.networkLinks ?? [];
  const stateById = new Map<Id, NetworkLinkState>();

  if (snapshot.network) {
    for (const ls of snapshot.network.links) {
      stateById.set(ls.id, { ...ls });
    }
    // Reconcile bond activeLinkId if links omitted `active`
    if (snapshot.network.bonds) {
      for (const bond of snapshot.network.bonds) {
        for (const memberId of bond.memberLinkIds) {
          const existing = stateById.get(memberId);
          if (existing && existing.active === undefined) {
            existing.active = bond.activeLinkId === memberId && existing.status === "up";
          }
        }
      }
    }
    for (const link of links) {
      if (!stateById.has(link.id)) {
        stateById.set(link.id, {
          id: link.id,
          status: "up",
          active: !link.bond,
        });
      }
    }
    return stateById;
  }

  // Default (lessons 1–6): everything up; first bond member per server+bond is active, second is standby
  const activeAssigned = new Set<string>();
  for (const link of links) {
    let active = true;
    if (link.bond) {
      const serverEnd =
        link.a.kind === "server"
          ? link.a
          : link.b.kind === "server"
            ? link.b
            : null;
      if (serverEnd) {
        const key = `${serverEnd.id}|${link.bond}`;
        if (activeAssigned.has(key)) {
          active = false;
        } else {
          activeAssigned.add(key);
          active = true;
        }
      }
    }
    stateById.set(link.id, {
      id: link.id,
      status: "up",
      flapping: false,
      active,
    });
  }
  return stateById;
}

/**
 * True when a server's data links should appear unlit/idle (e.g. a spare unjoined
 * server before `kubeadm join`, or a newly-joined capacity server still `NotReady`).
 * Always false for Lessons 1–9 where `node.joined` is undefined.
 */
export function isServerDataLinkIdle(
  node: NodeState | undefined,
  hasExplicitNetworkState: boolean,
): boolean {
  if (!node) return false;
  if (node.joined === false) return true;
  if (
    !hasExplicitNetworkState &&
    node.joined === true &&
    (node.lifecycle === "not-ready" || node.readyCondition === "False")
  ) {
    return true;
  }
  return false;
}

/**
 * Resolve every network device's live state and per-port LED states.
 */
export function resolveNetworkDevices(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
  recoveryByDevice?: ReadonlyMap<Id, number>,
): ResolvedNetworkDevice[] {
  const deviceStateById = new Map<Id, NetworkDeviceState>();
  if (snapshot.network) {
    for (const ds of snapshot.network.devices) {
      deviceStateById.set(ds.id, ds);
    }
  }

  const nodeById = new Map<Id, NodeState>();
  for (const n of snapshot.nodes) {
    if (!n.hostServerId) nodeById.set(n.id, n);
  }
  const hasExplicitNet = Boolean(snapshot.network);

  const linkStates = resolveLinkStateMap(snapshot);
  const links = snapshot.datacenter.networkLinks ?? [];

  // Map links connected to each device by port string
  const linksByDevice = new Map<Id, { port: string; state: NetworkLinkState }[]>();
  for (const link of links) {
    const rawLs = linkStates.get(link.id) ?? { id: link.id, status: "up" };
    const serverEnd =
      link.a.kind === "server" ? link.a : link.b.kind === "server" ? link.b : null;
    const idleData =
      link.role === "data" &&
      serverEnd !== null &&
      isServerDataLinkIdle(nodeById.get(serverEnd.id), hasExplicitNet);
    const ls: NetworkLinkState = idleData
      ? { ...rawLs, status: "down", active: false, flapping: false }
      : rawLs;
    for (const end of [link.a, link.b]) {
      if (end.kind === "device") {
        let list = linksByDevice.get(end.id);
        if (!list) {
          list = [];
          linksByDevice.set(end.id, list);
        }
        list.push({ port: end.port, state: ls });
      }
    }
  }

  const results: ResolvedNetworkDevice[] = [];
  for (const placement of layout.networkDevices) {
    const d = placement.device;
    const ds = deviceStateById.get(d.id);
    const status: NetworkDeviceStatus = ds?.status ?? "up";
    const firmware = ds?.firmware ?? "";
    const progress = clamp(ds?.progress ?? 0, 0, 1);
    const activity = ds?.activity?.trim() ?? "";
    const recoveryFraction =
      status === "up" ? clamp(recoveryByDevice?.get(d.id) ?? 1, 0, 1) : 1;

    const totalPorts = Math.max(4, Math.min(64, Math.round(d.portCount || 24)));
    const portStates: PortLedState[] = new Array<PortLedState>(totalPorts).fill("off");

    const attached = linksByDevice.get(d.id) ?? [];
    let connectedPorts = 0;
    let upPorts = 0;

    if (status === "up" || status === "upgrading") {
      // Assign numeric ports directly (1-based), fallback sequentially for named ports
      const assignedIndices: { idx: number; state: NetworkLinkState }[] = [];
      let nextFallbackIdx = 0;
      const usedIndices = new Set<number>();

      for (const entry of attached) {
        const parsed = Number.parseInt(entry.port.replace(/[^0-9]/g, ""), 10);
        let idx = Number.isFinite(parsed) && parsed >= 1 ? parsed - 1 : -1;
        if (idx < 0 || idx >= totalPorts || usedIndices.has(idx)) {
          while (usedIndices.has(nextFallbackIdx) && nextFallbackIdx < totalPorts) {
            nextFallbackIdx++;
          }
          idx = Math.min(totalPorts - 1, nextFallbackIdx);
        }
        usedIndices.add(idx);
        assignedIndices.push({ idx, state: entry.state });
      }

      assignedIndices.sort((a, b) => a.idx - b.idx);
      const visibleCount =
        recoveryFraction >= 0.999
          ? assignedIndices.length
          : Math.floor(recoveryFraction * (assignedIndices.length + 0.99));

      for (let i = 0; i < assignedIndices.length; i++) {
        const { idx, state } = assignedIndices[i]!;
        connectedPorts++;
        if (i >= visibleCount) {
          portStates[idx] = "off";
          continue;
        }
        if (state.flapping) {
          portStates[idx] = "flapping";
          upPorts++;
        } else if (state.status === "up") {
          portStates[idx] = "up";
          upPorts++;
        } else {
          portStates[idx] = "off";
        }
      }
    } else {
      connectedPorts = attached.length;
    }

    results.push({
      placement,
      status,
      firmware,
      progress,
      activity,
      portStates,
      connectedPorts,
      upPorts,
      recoveryFraction,
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// 3D Cable routing (pure geometry, deterministic, zero per-port meshes)
// ---------------------------------------------------------------------------

export function computeUpstreamWallPlacement(
  layout: DatacenterLayout,
  links: readonly NetworkLinkLayout[] | undefined,
): UpstreamWallPlacement | null {
  if (!links || links.length === 0) return null;
  let label = "";
  for (const l of links) {
    if (l.a.kind === "external") {
      label = l.a.label;
      break;
    }
    if (l.b.kind === "external") {
      label = l.b.label;
      break;
    }
  }
  if (!label) return null;

  const netRack =
    layout.racks.find((r) => r.rack.kind === "network") ??
    layout.racks[layout.racks.length - 1];
  if (!netRack) return null;

  const routers = layout.networkDevices.filter(
    (nd) => nd.device.kind === "router" && nd.rackId === netRack.rack.id,
  );
  let y = netRack.totalHeight - 1.1;
  if (routers.length > 0) {
    let sumY = 0;
    for (const r of routers) sumY += r.centerY;
    y = sumY / routers.length;
  }

  return {
    position: new THREE.Vector3(
      netRack.centerX + RACK_WIDTH * 0.5 + 0.96,
      y,
      SERVER_FRONT_Z - 0.08,
    ),
    label,
  };
}

function buildArcPoints(
  from: THREE.Vector3,
  to: THREE.Vector3,
  peakY: number,
  arcZ: number,
  segments: number,
): THREE.Vector3[] {
  const p0 = from.clone();
  const p3 = to.clone();
  const p1 = new THREE.Vector3(
    THREE.MathUtils.lerp(p0.x, p3.x, 0.16),
    peakY,
    arcZ,
  );
  const p2 = new THREE.Vector3(
    THREE.MathUtils.lerp(p0.x, p3.x, 0.84),
    peakY,
    arcZ,
  );

  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    const pt = new THREE.Vector3(
      mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
      mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
      mt2 * mt * p0.z + 3 * mt2 * t * p1.z + 3 * mt * t2 * p2.z + t2 * t * p3.z,
    );
    pts.push(pt);
  }
  return pts;
}

function computeCumulativeLengths(points: readonly THREE.Vector3[]): {
  cumulative: number[];
  total: number;
} {
  const cumulative: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += points[i]!.distanceTo(points[i - 1]!);
    cumulative.push(total);
  }
  return { cumulative, total };
}

export function evaluatePolyline(
  points: readonly THREE.Vector3[],
  cumulativeLengths: readonly number[],
  totalLength: number,
  t: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  if (points.length === 0) return out.set(0, 0, 0);
  if (points.length === 1 || totalLength <= 1e-5) {
    return out.copy(points[0]!);
  }
  const targetDist = clamp(t, 0, 1) * totalLength;
  for (let i = 1; i < points.length; i++) {
    const d0 = cumulativeLengths[i - 1] ?? 0;
    const d1 = cumulativeLengths[i] ?? totalLength;
    if (targetDist <= d1 || i === points.length - 1) {
      const segLen = Math.max(1e-5, d1 - d0);
      const localT = clamp((targetDist - d0) / segLen, 0, 1);
      return out.lerpVectors(points[i - 1]!, points[i]!, localT);
    }
  }
  return out.copy(points[points.length - 1]!);
}

/**
 * Expand a resolved link's polyline into discrete cylinder segments respecting
 * its visual pattern ("solid", "ticked" for leaf-2/spine-2 distinction, or
 * "dashed" for standby/down/flapping links).
 */
export function buildCableSegments(link: ResolvedNetworkLink): CableSegment[] {
  const pts = link.points;
  if (pts.length < 2 || link.totalLength <= 1e-4) {
    return [];
  }

  if (link.pattern === "solid") {
    const segs: CableSegment[] = [];
    for (let i = 1; i < pts.length; i++) {
      segs.push({ start: pts[i - 1]!, end: pts[i]! });
    }
    return segs;
  }

  // Patterned cables: march along arc length with deterministic dash/gap rhythm
  const dashLen = link.pattern === "ticked" ? 0.22 : 0.13;
  const gapLen = link.pattern === "ticked" ? 0.085 : 0.11;
  const cycle = dashLen + gapLen;
  const segs: CableSegment[] = [];

  for (let d = 0; d < link.totalLength - 1e-4; d += cycle) {
    const d0 = d;
    const d1 = Math.min(link.totalLength, d + dashLen);
    if (d1 - d0 < 0.015) continue;
    const t0 = d0 / link.totalLength;
    const t1 = d1 / link.totalLength;
    const start = evaluatePolyline(pts, link.cumulativeLengths, link.totalLength, t0);
    const end = evaluatePolyline(pts, link.cumulativeLengths, link.totalLength, t1);
    segs.push({ start, end });
  }

  return segs;
}

function getRackIndexMap(racks: readonly RackPlacement[]): Map<Id, number> {
  const map = new Map<Id, number>();
  for (let i = 0; i < racks.length; i++) {
    map.set(racks[i]!.rack.id, i);
  }
  return map;
}

function findEndpointRole(
  end: LinkEnd,
  layout: DatacenterLayout,
): {
  server?: ServerPlacement;
  device?: NetworkDevicePlacement;
  externalLabel?: string;
} {
  if (end.kind === "server") {
    return { server: layout.serverById.get(end.id) };
  }
  if (end.kind === "device") {
    return { device: layout.networkDeviceById.get(end.id) };
  }
  return { externalLabel: end.label };
}

/**
 * Compute all 3D routed cables and live visual states for `snapshot.datacenter.networkLinks`.
 */
export function computeResolvedNetworkLinks(
  snapshot: ClusterSnapshot,
  layout: DatacenterLayout,
): {
  links: ResolvedNetworkLink[];
  upstream: UpstreamWallPlacement | null;
} {
  const rawLinks = snapshot.datacenter.networkLinks ?? [];
  if (rawLinks.length === 0) {
    return { links: [], upstream: null };
  }

  const linkStateById = resolveLinkStateMap(snapshot);
  const upstream = computeUpstreamWallPlacement(layout, rawLinks);
  const rackIdxById = getRackIndexMap(layout.racks);
  const nodeById = new Map<Id, NodeState>();
  for (const n of snapshot.nodes) {
    if (!n.hostServerId) nodeById.set(n.id, n);
  }
  const hasExplicitNet = Boolean(snapshot.network);

  // Assign deterministic slot indices per rack+side so vertical server cables fan cleanly
  const serverIndexInRack = new Map<Id, number>();
  const serversByRack = new Map<Id, ServerPlacement[]>();
  for (const sp of layout.servers) {
    let list = serversByRack.get(sp.rackId);
    if (!list) {
      list = [];
      serversByRack.set(sp.rackId, list);
    }
    list.push(sp);
  }
  for (const list of serversByRack.values()) {
    list.sort((a, b) => b.centerY - a.centerY);
    for (let i = 0; i < list.length; i++) {
      serverIndexInRack.set(list[i]!.server.id, i);
    }
  }

  const resolved: ResolvedNetworkLink[] = [];

  for (const link of rawLinks) {
    const ls = linkStateById.get(link.id) ?? {
      id: link.id,
      status: "up" as const,
      flapping: false,
      active: !link.bond,
    };
    const endA = findEndpointRole(link.a, layout);
    const endB = findEndpointRole(link.b, layout);

    const status = ls.status;
    const flapping = Boolean(ls.flapping);
    const isBondMember = Boolean(link.bond);
    const attachedServer = endA.server ?? endB.server;
    const isUnlitSpareDataLink =
      link.role === "data" &&
      attachedServer !== undefined &&
      isServerDataLinkIdle(nodeById.get(attachedServer.server.id), hasExplicitNet);
    const active =
      !isUnlitSpareDataLink &&
      status === "up" &&
      (isBondMember ? ls.active !== false : true);

    let points: THREE.Vector3[] = [];
    let downMarkerPos = new THREE.Vector3();
    let isSecondaryPath = false;
    let baseColor: string = NETWORK_COLORS.leaf1Cable;
    let baseRadius = 0.017;

    if (link.role === "data" || link.role === "mgmt") {
      const server = endA.server ?? endB.server;
      const device = endA.device ?? endB.device;
      if (!server || !device) continue;

      const rack = layout.rackById.get(server.rackId);
      const rackCenterX = rack?.centerX ?? server.centerX;
      const sIdx = serverIndexInRack.get(server.server.id) ?? 0;

      if (link.role === "data") {
        isSecondaryPath = isSecondaryDeviceName(device.device.name);
        baseColor = isSecondaryPath
          ? NETWORK_COLORS.leaf2Cable
          : NETWORK_COLORS.leaf1Cable;
        baseRadius = active ? 0.019 : 0.0135;

        const side = isSecondaryPath ? 1 : -1;
        const laneX =
          rackCenterX + side * (RACK_WIDTH * 0.5 + 0.032 + sIdx * 0.016);
        const laneZ = SERVER_FRONT_Z + 0.038 + (isSecondaryPath ? 0.014 : 0);
        const portX =
          device.centerX + side * (RACK_WIDTH * 0.42 - sIdx * 0.05);
        const srvEdgeX = server.centerX + side * (RACK_WIDTH * 0.45);
        const srvY = server.centerY + (isSecondaryPath ? -0.025 : 0.025);

        points = [
          new THREE.Vector3(portX, device.centerY, device.frontZ + 0.032),
          new THREE.Vector3(laneX, device.centerY, laneZ),
          new THREE.Vector3(laneX, srvY, laneZ),
          new THREE.Vector3(srvEdgeX, srvY, server.frontZ + 0.042),
        ];
        downMarkerPos = new THREE.Vector3(
          srvEdgeX + side * 0.04,
          srvY,
          server.frontZ + 0.085,
        );
      } else {
        // Out-of-band BMC -> mgmt switch: subtle thinner line tucked along far right/back rail
        isSecondaryPath = false;
        baseColor = NETWORK_COLORS.mgmtCable;
        baseRadius = 0.010;
        const laneX = rackCenterX + RACK_WIDTH * 0.5 + 0.012 + sIdx * 0.008;
        const laneZ = SERVER_FRONT_Z - 0.06;
        const srvEdgeX = server.centerX + RACK_WIDTH * 0.44;
        const srvY = server.centerY - 0.05;

        points = [
          new THREE.Vector3(device.centerX + RACK_WIDTH * 0.36, device.centerY, device.frontZ + 0.018),
          new THREE.Vector3(laneX, device.centerY, laneZ),
          new THREE.Vector3(laneX, srvY, laneZ),
          new THREE.Vector3(srvEdgeX, srvY, laneZ),
        ];
        downMarkerPos = new THREE.Vector3(srvEdgeX + 0.05, srvY, SERVER_FRONT_Z + 0.06);
      }
    } else if (link.role === "uplink") {
      const devA = endA.device;
      const devB = endB.device;
      if (!devA || !devB) continue;

      const sameRack = devA.rackId === devB.rackId;
      if (sameRack) {
        // Spine <-> Router within rack-net: crisp side drops along rack-net's left/right edges
        const upper = devA.centerY >= devB.centerY ? devA : devB;
        const lower = devA.centerY >= devB.centerY ? devB : devA;
        isSecondaryPath = isSecondaryDeviceName(upper.device.name);
        const lowerIsSecondary = isSecondaryDeviceName(lower.device.name);
        baseColor = isSecondaryPath
          ? NETWORK_COLORS.uplinkSecondary
          : NETWORK_COLORS.uplinkPrimary;
        baseRadius = 0.0165;

        const side = isSecondaryPath ? 1 : -1;
        const offset = lowerIsSecondary ? 0.036 : 0.018;
        const laneX = upper.centerX + side * (RACK_WIDTH * 0.5 + offset);
        const laneZ = SERVER_FRONT_Z + 0.042 + (lowerIsSecondary ? 0.018 : 0);

        points = [
          new THREE.Vector3(
            upper.centerX + side * (RACK_WIDTH * 0.38),
            upper.centerY,
            upper.frontZ + 0.03,
          ),
          new THREE.Vector3(laneX, upper.centerY, laneZ),
          new THREE.Vector3(laneX, lower.centerY, laneZ),
          new THREE.Vector3(
            lower.centerX + side * (RACK_WIDTH * 0.38),
            lower.centerY,
            lower.frontZ + 0.03,
          ),
        ];
        downMarkerPos = new THREE.Vector3(
          laneX,
          (upper.centerY + lower.centerY) * 0.5,
          laneZ + 0.05,
        );
      } else {
        // Cross-rack uplink: leaf <-> spine or mgmt <-> router-2 over the tops of the racks
        const left = devA.centerX <= devB.centerX ? devA : devB;
        const right = devA.centerX <= devB.centerX ? devB : devA;
        const isMgmtUplink =
          left.device.kind === "mgmt-switch" || right.device.kind === "mgmt-switch";
        isSecondaryPath = isSecondaryDeviceName(right.device.name);
        baseColor = isMgmtUplink
          ? NETWORK_COLORS.mgmtCable
          : isSecondaryPath
            ? NETWORK_COLORS.uplinkSecondary
            : NETWORK_COLORS.uplinkPrimary;
        baseRadius = isMgmtUplink ? 0.0105 : 0.0165;

        const leftRack = layout.rackById.get(left.rackId);
        const rightRack = layout.rackById.get(right.rackId);
        const maxTop = Math.max(
          leftRack?.totalHeight ?? left.topY + HEADER_HEIGHT,
          rightRack?.totalHeight ?? right.topY + HEADER_HEIGHT,
        );
        const rackIdx = rackIdxById.get(left.rackId) ?? 0;
        const leftIsLeaf2 = isSecondaryDeviceName(left.device.name);

        const tierLift = isMgmtUplink
          ? 0.14 + rackIdx * 0.05
          : 0.24 +
            rackIdx * 0.11 +
            (isSecondaryPath ? 0.075 : 0) +
            (leftIsLeaf2 ? 0.038 : 0);
        const arcZ = isMgmtUplink
          ? SERVER_FRONT_Z - 0.18
          : SERVER_FRONT_Z + 0.06 + (isSecondaryPath ? 0.07 : 0);

        const fromPt = new THREE.Vector3(
          left.centerX + (isSecondaryPath ? 0.28 : -0.28),
          left.centerY,
          left.frontZ + 0.03,
        );
        const toPt = new THREE.Vector3(
          right.centerX + (leftIsLeaf2 ? 0.22 : -0.22) + (rackIdx - 1) * 0.12,
          right.centerY,
          right.frontZ + 0.03,
        );

        points = buildArcPoints(fromPt, toPt, maxTop + tierLift, arcZ, 12);
        const midPt = points[Math.floor(points.length / 2)]!;
        downMarkerPos = midPt.clone().add(new THREE.Vector3(0, 0.04, 0.05));
      }
    } else if (link.role === "wan") {
      const router = endA.device ?? endB.device;
      if (!router || !upstream) continue;
      isSecondaryPath = isSecondaryDeviceName(router.device.name);
      baseColor = NETWORK_COLORS.wanCable;
      baseRadius = 0.020;

      const startPt = new THREE.Vector3(
        router.centerX + RACK_WIDTH * 0.44,
        router.centerY,
        router.frontZ + 0.035,
      );
      const midPt = new THREE.Vector3(
        THREE.MathUtils.lerp(startPt.x, upstream.position.x, 0.55),
        THREE.MathUtils.lerp(startPt.y, upstream.position.y, 0.45),
        upstream.position.z + 0.06,
      );
      const endPt = new THREE.Vector3(
        upstream.position.x - 0.36,
        upstream.position.y + (isSecondaryPath ? -0.09 : 0.09),
        upstream.position.z + 0.02,
      );
      points = [startPt, midPt, endPt];
      downMarkerPos = midPt.clone().add(new THREE.Vector3(0, 0, 0.05));
    }

    if (points.length < 2) continue;

    // Final color, pattern, opacity, and bead eligibility
    let colorHex = baseColor;
    let pattern: CablePattern = isSecondaryPath ? "ticked" : "solid";
    let opacity = link.role === "mgmt" ? 0.42 : 0.92;
    let radius = baseRadius;
    let showBeads = false;
    let beadSpeed = 0.65;

    if (isUnlitSpareDataLink) {
      // Unjoined spare server (or newly-joined NotReady server before CNI): dim/unlit data cables
      colorHex = "#334155";
      pattern = "dashed";
      opacity = 0.24;
      radius = 0.011;
      showBeads = false;
    } else if (status === "down") {
      colorHex = NETWORK_COLORS.downCable;
      pattern = "dashed";
      opacity = 0.96;
      radius = Math.max(baseRadius, 0.018);
      showBeads = false;
    } else if (flapping) {
      colorHex = NETWORK_COLORS.flappingCable;
      pattern = "dashed";
      opacity = 0.95;
      radius = Math.max(baseRadius, 0.018);
      showBeads = false;
    } else if (isBondMember && !active) {
      // Standby bond member: dimmer and dashed
      pattern = "dashed";
      opacity = 0.38;
      radius = 0.0125;
      showBeads = false;
    } else {
      showBeads = link.role !== "mgmt";
      beadSpeed =
        link.role === "wan"
          ? 0.78
          : link.role === "uplink"
            ? 0.52
            : 0.72;
    }

    const { cumulative, total } = computeCumulativeLengths(points);
    resolved.push({
      layout: link,
      status,
      flapping,
      active,
      isSecondaryPath,
      pattern,
      colorHex,
      radius,
      opacity,
      showBeads,
      beadSpeed,
      points,
      cumulativeLengths: cumulative,
      totalLength: total,
      downMarkerPos,
    });
  }

  return { links: resolved, upstream };
}

// ---------------------------------------------------------------------------
// Goal 2: Platform-neutral node taints, timer strips, zone-mode banner, VIPs
// ---------------------------------------------------------------------------

/**
 * Extract a concise, readable taint summary from `NodeState.taints` for 3D badges.
 * Strips the common `node.kubernetes.io/` prefix while keeping the exact taint name
 * and effect (e.g. `unreachable:NoSchedule`, `unreachable:NoExecute`).
 */
export function formatNodeTaintsSummary(taints: readonly string[] | undefined): string {
  if (!taints || taints.length === 0) return "";
  const grouped = new Map<string, string[]>();
  for (const raw of taints) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const stripped = trimmed.replace(/^node\.kubernetes\.io\//, "");
    const colonIdx = stripped.indexOf(":");
    if (colonIdx > 0) {
      const key = stripped.slice(0, colonIdx);
      const effect = stripped.slice(colonIdx + 1);
      let effects = grouped.get(key);
      if (!effects) {
        effects = [];
        grouped.set(key, effects);
      }
      if (effect && !effects.includes(effect)) {
        effects.push(effect);
      }
    } else if (!grouped.has(stripped)) {
      grouped.set(stripped, []);
    }
  }
  const parts: string[] = [];
  for (const [key, effects] of grouped) {
    if (effects.length === 0) {
      parts.push(key);
    } else if (effects.length === 1) {
      parts.push(`${key}:${effects[0]}`);
    } else {
      parts.push(`${key} (${effects.join(", ")})`);
    }
  }
  return parts.join(" · ");
}

export type TimerStripTone = "grace" | "delete" | "alert" | "paused";

export function classifyNodeTimerTone(activity: string): TimerStripTone {
  const lower = activity.toLowerCase();
  if (lower.includes("evictions paused")) return "paused";
  if (lower.includes("firing") || lower.includes("kubenode")) return "alert";
  if (lower.includes("deleted") || lower.includes("noexecute")) return "delete";
  return "grace";
}

/**
 * Platform-neutral detection of eviction-paused zone disruption mode from
 * `snapshot.components` (e.g. `kube-controller-manager` message containing
 * `"evictions paused"`).
 */
export function extractZoneModeBanner(
  snapshot: Pick<ClusterSnapshot, "components"> | null | undefined,
): ZoneModeBannerInfo | null {
  if (!snapshot?.components) return null;
  for (const comp of snapshot.components) {
    const msg = comp.message?.trim();
    if (!msg) continue;
    if (/evictions\s+paused/i.test(msg)) {
      const isFull = /full\s*disruption|master\s+disruption/i.test(msg);
      return {
        title: "EVICTIONS PAUSED",
        detail: msg,
        severity: isFull ? "full" : "partial",
      };
    }
  }
  return null;
}

export function getVipAnchorPosition(
  nodeId: Id,
  vipIndexOnNode: number,
  layout: DatacenterLayout,
  out = new THREE.Vector3(),
): THREE.Vector3 | null {
  const sp = layout.serverById.get(nodeId);
  if (!sp) return null;
  const xOffset = 0.80 - vipIndexOnNode * 0.56;
  return out.set(
    sp.centerX + xOffset,
    sp.topY + 0.165,
    sp.frontZ + 0.095,
  );
}

export function evaluateVipJumpArc(
  from: THREE.Vector3,
  to: THREE.Vector3,
  t: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const eased = easeInOutCubic(t);
  out.lerpVectors(from, to, eased);
  const sinArc = Math.sin(clamp(t, 0, 1) * Math.PI);
  const dist = from.distanceTo(to);
  out.y += sinArc * clamp(0.45 + dist * 0.12, 0.45, 1.25);
  out.z += sinArc * clamp(0.45 + dist * 0.08, 0.45, 1.10);
  return out;
}

// ---------------------------------------------------------------------------
// Stateful animation tracker for port recovery, bond failovers, and VIP jumps
// ---------------------------------------------------------------------------

interface VipJumpAnim {
  vipId: Id;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  toNodeId: Id;
  elapsed: number;
  duration: number;
}

export class NetworkAnimationTracker {
  private realTime = 0;
  private playbackSpeed = 1;
  private lastDeviceStatus = new Map<Id, NetworkDeviceStatus>();
  private deviceRecoveryStart = new Map<Id, number>();
  private lastBondActive = new Map<string, Id | undefined>();
  private linkFailoverFlashUntil = new Map<Id, number>();
  private lastVipHolder = new Map<Id, Id | undefined>();
  private lastKnownVipNode = new Map<Id, Id>();
  private vipJumps = new Map<Id, VipJumpAnim>();
  private vipFlashUntil = new Map<Id, number>();

  reset(): void {
    this.realTime = 0;
    this.lastDeviceStatus.clear();
    this.deviceRecoveryStart.clear();
    this.lastBondActive.clear();
    this.linkFailoverFlashUntil.clear();
    this.lastVipHolder.clear();
    this.lastKnownVipNode.clear();
    this.vipJumps.clear();
    this.vipFlashUntil.clear();
  }

  setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = Number.isFinite(speed) ? Math.max(1, speed) : 1;
  }

  getRealTime(): number {
    return this.realTime;
  }

  private getRecoveryDuration(): number {
    const logSpeed = Math.log10(Math.max(1, this.playbackSpeed));
    return clamp(2.1 - 0.42 * logSpeed, 0.85, 2.1);
  }

  private getVipJumpDuration(): number {
    const logSpeed = Math.log10(Math.max(1, this.playbackSpeed));
    return clamp(0.95 - 0.22 * logSpeed, 0.42, 0.95);
  }

  handleEvents(
    events: readonly SimEvent[],
    layout: DatacenterLayout | null,
  ): void {
    for (const ev of events) {
      if (ev.type === "network-device") {
        const prev = this.lastDeviceStatus.get(ev.deviceId);
        if (
          ev.status === "up" &&
          (prev === "rebooting" || prev === "down")
        ) {
          this.deviceRecoveryStart.set(ev.deviceId, this.realTime);
        }
        this.lastDeviceStatus.set(ev.deviceId, ev.status);
      } else if (ev.type === "vip-moved") {
        if (ev.fromNodeId) {
          this.lastKnownVipNode.set(ev.vipId, ev.fromNodeId);
        }
        if (ev.toNodeId) {
          this.lastKnownVipNode.set(ev.vipId, ev.toNodeId);
          if (layout && ev.fromNodeId && ev.fromNodeId !== ev.toNodeId) {
            const fromPos = getVipAnchorPosition(ev.fromNodeId, 0, layout);
            const toPos = getVipAnchorPosition(ev.toNodeId, 0, layout);
            if (fromPos && toPos) {
              this.vipJumps.set(ev.vipId, {
                vipId: ev.vipId,
                fromPos,
                toPos,
                toNodeId: ev.toNodeId,
                elapsed: 0,
                duration: this.getVipJumpDuration(),
              });
            }
          }
          this.vipFlashUntil.set(ev.vipId, this.realTime + 1.1);
        }
        this.lastVipHolder.set(ev.vipId, ev.toNodeId);
      }
    }
  }

  syncSnapshot(snapshot: ClusterSnapshot, layout: DatacenterLayout | null): void {
    const net = snapshot.network;
    if (!net) return;

    // Detect device recovery transitions (rebooting/down -> up)
    for (const ds of net.devices) {
      const prev = this.lastDeviceStatus.get(ds.id);
      if (ds.status === "up" && (prev === "rebooting" || prev === "down")) {
        if (!this.deviceRecoveryStart.has(ds.id)) {
          this.deviceRecoveryStart.set(ds.id, this.realTime);
        }
      } else if (ds.status === "rebooting" || ds.status === "down") {
        this.deviceRecoveryStart.delete(ds.id);
      }
      this.lastDeviceStatus.set(ds.id, ds.status);
    }

    // Detect bond failover transitions
    if (net.bonds) {
      for (const bond of net.bonds) {
        const key = `${bond.serverId}|${bond.name}`;
        const prevActive = this.lastBondActive.get(key);
        if (
          prevActive !== undefined &&
          bond.activeLinkId &&
          bond.activeLinkId !== prevActive
        ) {
          this.linkFailoverFlashUntil.set(bond.activeLinkId, this.realTime + 1.2);
        }
        this.lastBondActive.set(key, bond.activeLinkId);
      }
    }

    // Detect VIP holder changes (in case vip-moved wasn't dispatched or snapshot jumped)
    if (net.vips) {
      for (const vip of net.vips) {
        const prevHolder = this.lastVipHolder.get(vip.id);
        if (vip.holderNodeId) {
          this.lastKnownVipNode.set(vip.id, vip.holderNodeId);
        }
        if (
          layout &&
          prevHolder &&
          vip.holderNodeId &&
          prevHolder !== vip.holderNodeId &&
          !this.vipJumps.has(vip.id)
        ) {
          const fromPos = getVipAnchorPosition(prevHolder, 0, layout);
          const toPos = getVipAnchorPosition(vip.holderNodeId, 0, layout);
          if (fromPos && toPos) {
            this.vipJumps.set(vip.id, {
              vipId: vip.id,
              fromPos,
              toPos,
              toNodeId: vip.holderNodeId,
              elapsed: 0,
              duration: this.getVipJumpDuration(),
            });
          }
          this.vipFlashUntil.set(vip.id, this.realTime + 1.1);
        }
        this.lastVipHolder.set(vip.id, vip.holderNodeId);
      }
    }
  }

  step(dt: number): void {
    const safeDt = clamp(dt, 0, 0.1);
    this.realTime += safeDt;

    const recoveryDur = this.getRecoveryDuration();
    for (const [id, start] of [...this.deviceRecoveryStart]) {
      if (this.realTime - start >= recoveryDur) {
        this.deviceRecoveryStart.delete(id);
      }
    }

    for (const [id, until] of [...this.linkFailoverFlashUntil]) {
      if (this.realTime >= until) {
        this.linkFailoverFlashUntil.delete(id);
      }
    }

    for (const [id, jump] of [...this.vipJumps]) {
      jump.elapsed += safeDt;
      if (jump.elapsed >= jump.duration) {
        this.vipJumps.delete(id);
      }
    }

    for (const [id, until] of [...this.vipFlashUntil]) {
      if (this.realTime >= until) {
        this.vipFlashUntil.delete(id);
      }
    }
  }

  getDeviceRecoveryMap(): Map<Id, number> {
    const out = new Map<Id, number>();
    const dur = this.getRecoveryDuration();
    for (const [id, start] of this.deviceRecoveryStart) {
      out.set(id, clamp((this.realTime - start) / dur, 0, 1));
    }
    return out;
  }

  getLinkFailoverFlash(linkId: Id): number {
    const until = this.linkFailoverFlashUntil.get(linkId);
    if (until === undefined) return 0;
    return clamp((until - this.realTime) / 1.2, 0, 1);
  }

  resolveVipFlags(
    snapshot: ClusterSnapshot,
    layout: DatacenterLayout,
  ): ResolvedVipFlag[] {
    const vips = snapshot.network?.vips;
    if (!vips || vips.length === 0) return [];

    const nodeById = new Map<Id, NodeState>(snapshot.nodes.map((n) => [n.id, n]));
    const countByNode = new Map<Id, number>();
    const results: ResolvedVipFlag[] = [];

    for (const vip of vips) {
      const holder = vip.holderNodeId ? nodeById.get(vip.holderNodeId) : undefined;
      const anchorNodeId =
        vip.holderNodeId ??
        this.lastKnownVipNode.get(vip.id) ??
        fallbackVipAnchorNode(vip, snapshot.nodes);

      const idxOnNode = anchorNodeId ? (countByNode.get(anchorNodeId) ?? 0) : 0;
      if (anchorNodeId) {
        countByNode.set(anchorNodeId, idxOnNode + 1);
      }

      const targetPos = anchorNodeId
        ? getVipAnchorPosition(anchorNodeId, idxOnNode, layout)
        : null;
      if (!targetPos) continue;

      const offline = !vip.holderNodeId || Boolean(holder?.unreachable);
      const isApi = /api/i.test(vip.name);
      const accentHex = offline
        ? NETWORK_COLORS.vipOffline
        : isApi
          ? NETWORK_COLORS.apiVip
          : NETWORK_COLORS.ingressVip;

      const jump = this.vipJumps.get(vip.id);
      let pos = targetPos.clone();
      let jumping = false;
      if (jump) {
        const t = clamp(jump.elapsed / Math.max(0.05, jump.duration), 0, 1);
        evaluateVipJumpArc(jump.fromPos, targetPos, t, pos);
        jumping = true;
      }

      const flashUntil = this.vipFlashUntil.get(vip.id);
      const jumpFlash =
        flashUntil !== undefined ? clamp((flashUntil - this.realTime) / 1.1, 0, 1) : 0;

      results.push({
        vip,
        position: pos,
        accentHex,
        offline,
        offlineLabel: !vip.holderNodeId ? "OFFLINE" : "UNREACHABLE",
        jumping,
        jumpFlash,
        anchorNodeId,
      });
    }

    return results;
  }
}

function fallbackVipAnchorNode(
  vip: VirtualIpState,
  nodes: readonly NodeState[],
): Id | undefined {
  const wantCp = /api/i.test(vip.name);
  const preferred = nodes.find((n) =>
    wantCp ? n.role === "control-plane" : n.role === "worker",
  );
  return preferred?.id ?? nodes[0]?.id;
}

export function getBondSummaryForServer(
  bonds: readonly BondState[] | undefined,
  serverId: Id,
): string {
  if (!bonds) return "";
  const matching = bonds.filter((b) => b.serverId === serverId);
  if (matching.length === 0) return "";
  return matching.map((b) => `${b.name}: ${b.status}`).join(", ");
}
