# Rackline Ops

A 3D browser game that teaches DevOps engineers and platform admins how real platform operations
play out on a rack of bare-metal servers: upgrades, failures, disaster recovery, certificate
rotation and live migration. You can watch a lesson step by step or run it yourself and be scored.

**Play it:** https://rackline-ops-game.web.app. It's also a single offline HTML file; see
[Running it](#running-it).

![Lesson 6: VMs live-migrating off a draining OpenShift worker](docs/screenshots/virt/02-happy-path-live-migration-1920.png)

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

Every lesson has several scenarios: a happy path, the failures admins actually hit, and traps.

- **Walkthrough mode** is for presenting to a room. It has captions, step controls, camera presets
  and an operation log.
- **Challenge mode** is for learners. You make the admin decisions and are scored on keeping apps
  available, time taken and mistakes, with a debrief on what a real admin would have done.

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
