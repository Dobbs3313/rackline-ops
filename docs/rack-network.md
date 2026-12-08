# Network gear in every rack — design (all lessons)

Asked for 2026-12-08: "lets have the racks include routers and switches". Every lesson's data
hall gets realistic, generic network gear. Lessons 1–6 only draw it (always "up"); lesson 7
(`docs/lessons/network-maintenance.md`) simulates it.

Contract (already on main in `src/core/contracts.ts`): `RackLayout.kind`, `NetworkDeviceLayout`,
`NetworkLinkLayout` / `LinkEnd`, `ClusterSpec.networkDevices` / `networkLinks` (copied to
`snapshot.datacenter`), and for lessons that simulate it `snapshot.network` (`NetworkState`:
devices, links, bonds, VIPs), `NodeState.readyCondition` / `taints` / `unreachable`,
`PodState.unreachable`, `WorkloadState.controller`, the `link-status` / `network-device` /
`vip-moved` events and the `"network"` camera preset.

## Topology (one shared generator, `src/core/network.ts`)

A pure function builds the devices and cables from a lesson's racks and servers, so every lesson
gets the same layout without hand-writing cables:

- **Each compute rack** (A, B, C) gets, at the top:
  - `leaf-<rack>1` at U42 and `leaf-<rack>2` at U41 — 1U, 48 × 25G server ports + 8 uplink
    ports, model text "1U 48-port 25G leaf switch".
  - `mgmt-<rack>` at U40 — 1U, 48 × 1G, model text "1U 48-port 1G management switch".
  - e.g. Rack B: `leaf-b1`, `leaf-b2`, `mgmt-b`.
- **A new network rack** `rack-net`, label "Rack N", `kind: "network"`, placed at the right end
  of the row (floorIndex after the last compute rack; the pending zone stays to its right). No
  servers. It holds:
  - `spine-1` (U42) and `spine-2` (U41) — 1U, 32 × 100G, "1U 32-port 100G spine switch".
  - `router-1` (U38–39) and `router-2` (U35–36) — 2U, 16 ports, "2U edge router".
  - Its zone (lessons with zones) is none; it never holds nodes.
- **Cables** (`NetworkLinkLayout`):
  - every server: `ens1f0` → its rack's leaf 1 and `ens1f1` → leaf 2, both `role: "data"`,
    `bond: "bond0"`; its `bmc` port → the rack's mgmt switch (`role: "mgmt"`). Server port
    numbers on a leaf go up from 1 in slot order.
  - every leaf: one uplink to `spine-1` and one to `spine-2` (`role: "uplink"`, leaf ports 49/50).
  - every mgmt switch: one uplink to `router-2` (`role: "uplink"`).
  - each spine: one uplink to each router.
  - each router: one `role: "wan"` link to `{ kind: "external", label: "Upstream network" }`.
- Hypervisor lessons (Cloud Foundry on vSphere) cable the ESXi-style hosts the same way; VMs have
  no cables of their own.
- Names stay generic; no vendor names, logos or real hostnames/IPs anywhere.

Every lesson's `cluster.ts` adds the network rack and sets `networkDevices` / `networkLinks` from
the generator. Lessons 1–6 must otherwise behave exactly as before: every step of every scenario
in both modes yields the same snapshot apart from the new `datacenter` fields.

## Look

- **Switches** are 1U boxes in a darker charcoal than servers, with dense rows of small port
  LEDs on the front (green = link up, blinking softly with traffic; off = no link; amber =
  flapping/errors), a status LED and a name plate (`leaf-b1`). Routers are 2U with fewer, larger
  ports. Never a vendor logo.
- **Cables** are drawn as a **network overlay**, off by default in lessons 1–6 and on by default
  in lesson 7, toggled with a "Network" button / `N` key:
  - server ↔ leaf: short lines down the side of the rack into the server (leaf-1 cables and
    leaf-2 cables in two distinct colors, plus a pattern difference so color isn't the only cue);
  - leaf ↔ spine and spine ↔ router: arcs along the top of the racks to the network rack;
  - router ↔ outside: a line to the wall labeled "Upstream network";
  - small beads moving along links that carry traffic; a bond's standby member is dimmer/dashed;
  - a link that is down turns red, dashed, with an ✕ where it meets the server.
- Switch states for lesson 7: upgrading (progress bar on the front, "installing new image"),
  rebooting (port LEDs dark, status LED amber, "reloading"), down (all dark, red ✕), back up
  (LEDs come back port by port).
- A **"network" camera preset** frames the tops of the racks and the network rack.
- Performance: draw port LEDs with one instanced mesh or a canvas texture per device, cables
  with a small number of line geometries; no per-port meshes. Readable at 1600×900 and 1920×1080.

## Panels (UI, platform-neutral, only when `snapshot.network` is set)

- **Network** panel: devices (NAME, KIND, STATUS, VERSION), bonds per node (NODE, BOND,
  ACTIVE, MEMBERS with up/down text), VIPs (API VIP → node, Ingress VIP → node).
- Nodes panel: show `readyCondition` and `taints` when set (text, not only color).
