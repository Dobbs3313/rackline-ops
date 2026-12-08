# Rackline Ops

A 3D browser game that teaches DevOps engineers and platform admins how real platform operations
play out on a rack of bare-metal servers: upgrades, failures, disaster recovery, certificate
rotation, live migration and running out of capacity. You can watch a lesson step by step or run
it yourself and be scored.

**Play it:** https://rackline-ops-game.web.app, or **download** `rackline-ops.html` from the
[latest release](https://github.com/Dobbs3313/rackline-ops/releases/latest) and open it in a
browser. It's one offline file: no install, no internet needed.

![Lesson 1: the bare-metal OpenShift racks in the daylight data hall](docs/screenshots/polish/after-v2-lesson1-start-1440x900.png)

*"Rackline Ops" is a working title.*

## Lessons

| # | Lesson | What you learn |
|---|---|---|
| 1 | OpenShift 4.x upgrade on bare metal | CVO and ClusterOperators, MachineConfigPools, drains and PodDisruptionBudgets, reboots and firmware POST |
| 2 | Cloud Foundry upgrade with Ops Manager and BOSH | Apply Changes, canaries, `max_in_flight`, Diego cell evacuation on vSphere hosts |
| 3 | Kubernetes upgrade with kubeadm on Ubuntu | Hands-on in a simulated terminal: `kubeadm upgrade plan/apply/node`, drains, kubelet upgrades |
| 4 | OpenShift etcd disaster recovery | Backups, replacing a failed control-plane server, quorum restore, restoring to an earlier state |
| 5 | Certificate rotation on a Tanzu foundation | CA rotation order, trust between components, what breaks when steps are skipped |
| 6 | VMs and pods on one OpenShift cluster | OpenShift Virtualization: live migration during an upgrade, eviction strategies, migration limits |
| 7 | Switch maintenance night on bare-metal OpenShift | Bonded NICs, what Kubernetes does with unreachable nodes minute by minute, taint-based eviction, moving virtual IPs, worker latency profiles |
| 8 | When a disk dies: OpenShift Data Foundation (Ceph) | Three copies across racks, what happens when a disk, server or rack is lost, replacing a disk, full thresholds, and upgrade drains held by Rook |
| 9 | When a Diego cell dies: Cloud Foundry self-healing | Diego replacing lost app instances, the BOSH Resurrector and its meltdown and lock limits, `bosh cck`, ESXi host failures with and without vSphere HA, capacity headroom, crash restarts |
| 10 | When the cluster is full: Kubernetes capacity | Requests vs. real usage, `FailedScheduling`, joining a new worker with `kubeadm join` (and expired tokens), QoS classes, OOM kills and node-pressure eviction, priority and preemption, ResourceQuota and LimitRange, the autoscaler hitting its ceiling, N+1 headroom for maintenance |

Every lesson has several scenarios: a happy path, the failures admins actually hit, and traps.

- **Walkthrough mode** is for presenting to a room. It has step controls, camera presets, an
  operation log and captions (off at first; press `C` to show them).
- **Challenge mode** is for learners. You make the admin decisions and are scored on keeping apps
  available, time taken and mistakes, with a debrief on what a real admin would have done.

The gear button in the bottom bar (or `V`) sets the captions, a larger text size for projectors
(`T`) and the room around the racks (`D`): a bright daylight data hall, a simple room for slower
laptops, or the original dark room. Browser zoom (`Cmd/Ctrl` `+` and `−`) scales the whole screen.
The game remembers these settings.

## How accurate is it?

Every lesson is built from a facts file in [`docs/`](docs). Each one is checked against the
upstream documentation and source code at pinned commits, for example the OpenShift docs source,
the Kubernetes and KubeVirt code, OpenShift's operators and alert rules, and Cloud Foundry / BOSH.
Terminal output in the game is copied from those sources, not paraphrased. Things worked out from
code rather than documented are marked as such, and unconfirmed details are left out.

It is still a simulation for learning. On a real cluster, follow the official product documentation.

## Running it

You need Node.js 20.19 or newer.

```bash
npm ci
npm run dev            # play locally with hot reload
npm run build          # writes one self-contained dist/index.html
```

`dist/index.html` works offline, opened straight from disk with no server. That makes it handy
for presenting from a locked-down work laptop. See [CONTRIBUTING.md](CONTRIBUTING.md) for the
tests and project layout.

## Host it inside your own network

If your company network blocks the public site, run your own copy. The whole game is one HTML
file that never loads anything from the internet, so any of these work:

- **Just the file.** Download `rackline-ops.html` from the
  [latest release](https://github.com/Dobbs3313/rackline-ops/releases/latest) (or build it with
  `npm ci && npm run build`, which writes `dist/index.html`), then copy it anywhere: a laptop, a
  file share or any internal web server. It opens straight from disk, too. Each release lists the
  file's SHA-256 so you can check it.
- **A container**, built from the included [`Dockerfile`](Dockerfile) on Red Hat Universal Base
  Images (Node.js 22 to build, nginx to serve, non-root, port 8080):

  ```bash
  podman build -t rackline-ops .        # or: docker build -t rackline-ops .
  podman run --rm -p 8080:8080 rackline-ops
  ```

  Then open http://localhost:8080. The build needs `registry.access.redhat.com` and the npm
  registry, or your internal mirrors of them.
- **On OpenShift**, mirror this repository to your internal Git server, then build it from there
  with the same `Dockerfile` and give it a route:

  ```bash
  oc new-app --strategy=docker --name=rackline-ops https://git.example.internal/you/rackline-ops.git
  oc create route edge rackline-ops --service=rackline-ops --port=8080-tcp
  ```

## How it was built

The design ([`SPEC.md`](SPEC.md)), the facts files, the shared contract
([`src/core/contracts.ts`](src/core/contracts.ts)) and the reviews were done with Claude (Anthropic).
Most of the code was written by Google Antigravity agent swarms working from the briefs in
[`agent-briefs/`](agent-briefs). Their reports are the `PROGRESS-*.md` files. Each lesson was
reviewed against its facts file before it was merged.

## Contributing

Corrections are especially welcome. If the game shows something a real platform doesn't do, open an
issue with a link to the source. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Third-party code and quoted documentation keep their own licenses; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This is an independent educational project. It is not affiliated with or endorsed by Red Hat, IBM,
Broadcom, VMware, the Cloud Foundry Foundation, the Linux Foundation or Hewlett Packard Enterprise.
Product names are trademarks of their respective owners.
