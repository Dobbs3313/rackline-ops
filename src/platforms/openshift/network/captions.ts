import type { Caption } from "../../../core/contracts";

/**
 * Narration captions & glossary terms for Lesson 7 (Switch Maintenance Night on OpenShift 4.22).
 *
 * Rules from docs/openshift-network-facts.md:
 * - Derived figures always say "about" (never presented as documented guarantees).
 * - Switch reload and profile rollout durations are labeled as examples ("lesson example").
 * - Never invent vendor switch CLI or unconfirmed behavior.
 */

export const NETWORK_CAPTIONS = {
  precheckHealthy: (): Caption => ({
    title: "Pre-checks: bonds, nodes, and latency profile",
    body:
      "All 9 servers on OpenShift 4.22.24 are Ready, every node's bond0 (active-backup, miimon 100 ms) has both cables up (ens1f0 → leaf 1, ens1f1 → leaf 2), " +
      "no NodeBondingDegraded alert is firing, and spec.workerLatencyProfile is explicitly set to Default.",
    term: {
      word: "active-backup bond (mode=1)",
      meaning:
        "One NIC carries all traffic while the second stands by. If the active link drops, Linux moves traffic to the standby NIC with no switch-side LACP configuration needed.",
    },
  }),

  switchInstalling: (switchLabel: string, fromFw: string, toFw: string): Caption => ({
    title: `Change plan: ${switchLabel} installing ${toFw}`,
    body:
      `The network team is staging firmware ${toFw} (from ${fromFw}) on ${switchLabel}. ` +
      `Ports keep forwarding during the image install (example ~5 min); no links drop until the switch reloads.`,
  }),

  switchReloadingHealthy: (switchLabel: string, rackLabel: string): Caption => ({
    title: `${switchLabel} reloading — bonds fail over cleanly`,
    body:
      `${switchLabel} is reloading (example ~3 min) and all of its ports are dark. Every server in ${rackLabel} sees its cable drop ` +
      `and Linux immediately fails bond0 over to the other top-of-rack switch. No node goes NotReady, no pod moves, and both VIPs stay put.`,
    term: {
      word: "NodeBondingDegraded (for: 5m)",
      meaning:
        "Fires only after a bond member stays down for 5 continuous minutes on a scrapeable node. A 3-minute switch reload finishes before it can fire.",
    },
  }),

  noFailbackBeat: (returnedSwitch: string, nextSwitch: string, rackLabel: string): Caption => ({
    title: `${returnedSwitch} is back — bonds stay on ${nextSwitch} (no failback)`,
    body:
      `With Primary Slave: None, active-backup bonds do not fail back when ${returnedSwitch} returns. ` +
      `Both cables in ${rackLabel} are up again, but traffic stays on ${nextSwitch} — so reloading ${nextSwitch} next triggers a second failover back to ${returnedSwitch}.`,
    term: {
      word: "No failback",
      meaning:
        "Without a primary slave, Linux active-backup bonding keeps the currently active NIC until it fails. Always verify the returned cable is MII Status: up before starting the paired switch.",
    },
  }),

  spineReloadOneAtATime: (spineName: string, otherSpine: string): Caption => ({
    title: `${spineName} reloading — every leaf still has ${otherSpine}`,
    body:
      `The network team is reloading ${spineName} (example ~4 min). Every top-of-rack leaf switch has one uplink to spine-1 and one to spine-2, ` +
      `so inter-rack traffic and external access via the edge routers continue over ${otherSpine}.`,
  }),

  happyPathDone: (): Caption => ({
    title: "Maintenance window complete — zero downtime",
    body:
      "All six leaf switches and both spine switches are now on firmware 10.6.1. Because every bond had two working cables and each switch waited for the previous one's links to recover, no node went NotReady and no workload moved.",
  }),

  // Scenario 2: degraded bond
  degradedBondIntro: (): Caption => ({
    title: "Pre-check warning: worker-4 has a dead bond member",
    body:
      "worker-4's ens1f1 cable (to leaf-c2) has been down for days, so NodeBondingDegraded is already firing for bond0 on worker-4. " +
      "All of worker-4's traffic — including the single-replica StatefulSet pod postgres-0 — is riding on ens1f0 to leaf-c1 alone.",
    term: {
      word: "Single point of failure",
      meaning:
        "A degraded bond still passes traffic and keeps the node Ready, but losing the remaining switch takes the entire server off the network.",
    },
  }),

  worker4CutOff: (): Caption => ({
    title: "worker-4 lost all network (14-minute leaf-c1 reload)",
    body:
      "This time leaf-c1 takes 14 minutes to come back (lesson example). With ens1f1 already dead, worker-4 logs " +
      "'bond0: now running without any active interface!'. Prometheus can no longer scrape worker-4, so NodeBondingDegraded cannot fire for a cut-off node — watch the timer strip.",
  }),

  worker4NotReady: (): Caption => ({
    title: "About 40 s in: worker-4 becomes NotReady (Ready=Unknown)",
    body:
      "After about 40 s without a kubelet heartbeat (renewals every 10 s), kube-controller-manager sets Ready=Unknown " +
      "('Kubelet stopped posting node status.'), adds node.kubernetes.io/unreachable:NoSchedule and NoExecute taints, and pods drop out of Service endpoints.",
    term: {
      word: "Ready=Unknown",
      meaning:
        "The control plane cannot tell whether a cut-off server crashed or simply lost its network. Its pods stay Running on the isolated node, marked unreachable.",
    },
  }),

  worker4TaintDeletions: (): Caption => ({
    title: "About 5 min 40 s in: taint-based deletions (PDBs not consulted!)",
    body:
      "300 s after the unreachable:NoExecute taint, TaintManager deletes non-DaemonSet pods on worker-4 without checking PodDisruptionBudgets. " +
      "They show Terminating and stay on worker-4. Deployment pods get replacements right away; postgres-0 (StatefulSet) waits; node-exporter (DaemonSet) is exempt.",
    term: {
      word: "StatefulSet at-most-one",
      meaning:
        "A StatefulSet will not create a replacement while postgres-0 is Terminating on an unreachable node, because the old pod may still be running and writing to storage.",
    },
  }),

  worker4ForceDeleteTrap: (): Caption => ({
    title: "Warning: force-deleting postgres-0 risks split-brain data corruption",
    body:
      "Force deletion removes the API object immediately without confirmation from the unreachable kubelet. " +
      "The original postgres-0 may keep running on worker-4 while a second postgres-0 starts elsewhere, violating StatefulSet at-most-one semantics.",
  }),

  worker4RecoveredBefore15m: (): Caption => ({
    title: "leaf-c1 returns at 14 min — just before the 15-minute alerts!",
    body:
      "worker-4 reconnects at 14 minutes, renews its lease, returns to Ready=True, removes the unreachable taints, finishes terminating old pods, and StatefulSet recreates postgres-0. " +
      "Notice the gap: KubeNodeNotReady and KubeNodeUnreachable wait 15 minutes, so neither fired during a 14-minute outage!",
    term: {
      word: "15-minute alert gap",
      meaning:
        "KubeNodeNotReady and KubeNodeUnreachable both have for: 15m in OpenShift 4.22 — a 10- to 14-minute node outage evicts workloads without firing either alert.",
    },
  }),

  // Scenario 3: same-slot rack B leaves
  sameSlotIntro: (): Caption => ({
    title: "Change plan check: leaf-b1 and leaf-b2 are in the same slot!",
    body:
      "The network team scheduled leaf-b1 and leaf-b2 to upgrade at the same time. Both switches serve Rack B (worker-0, worker-1, worker-2), " +
      "which also hosts router-default-0 holding the Ingress VIP.",
  }),

  rackBCutOffVipMoved: (): Caption => ({
    title: "Rack B isolated — Ingress VIP moves in about 3–4 seconds",
    body:
      "With both leaf-b1 and leaf-b2 reloading together, worker-0, worker-1, and worker-2 have no network. " +
      "keepalived on worker-3 (Rack C, running router-default-1) takes over the Ingress VIP in about 3–4 seconds (VRRP advert_int 1).",
    term: {
      word: "Ingress VIP",
      meaning:
        "Managed by keepalived on nodes with a healthy router-default pod. When its holder vanishes and another router node is reachable, the VIP moves in a few seconds.",
    },
  }),

  rackBRateLimitedAndPending: (): Caption => ({
    title: "3 of 9 nodes NotReady (zone Normal) → rate-limited taints & Pending pods",
    body:
      "3 of 9 nodes (33%) is below the 55% PartialDisruption threshold, so the zone stays Normal. NoExecute taints apply at 0.1 nodes/s (burst 1 — about one node every 10 s). " +
      "300 s later, Deployment replacements cannot all fit on Rack C's 3 workers, leaving pods Pending until Rack B returns.",
  }),

  // Scenario 4: both spines at once
  bothSpinesReloading: (): Caption => ({
    title: "Both spines reloading — racks cut off from each other and outside",
    body:
      "spine-1 and spine-2 are reloading together (example ~4 min). Rack A (control plane) can still talk to itself, " +
      "but all 6 workers in Racks B and C are cut off from the control plane and from the edge routers — external traffic is down for the reload.",
  }),

  partialDisruptionBrake: (): Caption => ({
    title: "6 of 9 nodes NotReady → PartialDisruption (evictions paused!)",
    body:
      "More than 2 nodes and at least 55% of the single-zone cluster (6/9 = 67%) are NotReady. " +
      "In a zone of 50 or fewer nodes, kube-controller-manager sets the eviction rate to 0: only NoSchedule taints are added, and zero pods are evicted.",
    term: {
      word: "PartialDisruption brake",
      meaning:
        "When >= 55% of nodes (and > 2) go NotReady at once, Kubernetes assumes a network failure rather than simultaneous server failures and stops mass evictions.",
    },
  }),

  spinesEtcdBlindSpot: (): Caption => ({
    title: "etcdInsufficientMembers fires — but etcd is fine",
    body:
      "Prometheus runs on the cut-off workers, so it can't reach any etcd member in Rack A and, after its 3-minute wait, " +
      "etcdInsufficientMembers fires. etcd itself still has quorum: Rack A can talk to itself. Monitoring can only report " +
      "what it can reach — check where your alerts are evaluated before you trust them during a network outage.",
  }),

  spinesDrainTrap: (): Caption => ({
    title: "Trap: draining unreachable workers hangs and creates Pending pods",
    body:
      "Manual drain ignores the PartialDisruption brake: evicted pods stick in Terminating because unreachable kubelets cannot confirm termination, " +
      "and every worker is tainted unreachable:NoSchedule so replacement pods pile up in Pending.",
  }),

  spinesRecovered: (): Caption => ({
    title: "Spines back online — zero pods moved",
    body:
      "With both spines forwarding again, all 6 workers renew their leases, return to Ready, and clear their NoSchedule taints. " +
      "Because Kubernetes paused evictions, workloads stayed put and recovered immediately. Always upgrade spines one at a time.",
  }),

  // Scenario 5: CP rack dark
  cpRackDark: (): Caption => ({
    title: "Hardware fault on leaf-a1 while leaf-a2 is reloading — Rack A is dark!",
    body:
      "Both switches in Rack A are down. All three control-plane servers (cp-0, cp-1, cp-2) are cut off from each other and from the workers. " +
      "etcd has lost quorum, the API VIP is stranded inside Rack A, and oc commands fail with 'Unable to connect to the server:'.",
    term: {
      word: "Control-plane rack affinity",
      meaning:
        "Placing all three control-plane nodes in one rack makes that rack's top-of-rack switch pair a single failure domain for etcd quorum and the API VIP.",
    },
  }),

  etcdAlertFired: (): Caption => ({
    title: "3 minutes in: etcdInsufficientMembers fires from Prometheus on workers",
    body:
      "Prometheus runs on the worker racks and cannot reach any etcd member, so etcdInsufficientMembers (critical, for: 3m) fires. " +
      "Workers keep their existing pods as-is, but nothing can be scheduled, healed, or changed until Rack A's network returns.",
  }),

  cpRackRecovered: (): Caption => ({
    title: "leaf-a2 restored — etcd quorum and API server recover cleanly",
    body:
      "The network team aborted leaf-a2's upgrade and brought it back online. cp-0, cp-1, and cp-2 reconnect, etcd regains quorum without touching any backup, " +
      "the API VIP responds again, and etcdInsufficientMembers resolves.",
  }),

  // Scenario 6: hands-on weak node
  handsOnIntro: (): Caption => ({
    title: "Hands-on pre-check: inspect Rack C before leaf-c1 reloads",
    body:
      "The network team is ready for leaf-c1. Start by checking node status, then inspect /proc/net/bonding/bond0 on Rack C's workers " +
      "to find any hidden degraded bond before approving the reload.",
  }),

  handsOnFoundWeakNode: (): Caption => ({
    title: "Found it: worker-4 ens1f1 is down (Link Failure Count: 1)",
    body:
      "oc get nodes showed every worker Ready, but /proc/net/bonding/bond0 on worker-4 reveals Slave Interface: ens1f1 MII Status: down " +
      "and Currently Active Slave: ens1f0. Cordon and drain worker-4 before leaf-c1 reloads.",
  }),

  handsOnLeafReloadHarmless: (): Caption => ({
    title: "leaf-c1 reloads harmlessly while worker-4 is drained",
    body:
      "worker-4 loses its last cable and shows NotReady,SchedulingDisabled — with zero user pods on it. " +
      "Notice also: a cordoned node never fires KubeNodeNotReady (though KubeNodeUnreachable would still fire after 15 min).",
  }),

  // Scenario 7: worker latency profiles
  latencyIntro: (): Caption => ({
    title: "Worker latency profiles: one step at a time",
    body:
      "After Scenario 2's outage, a teammate suggests switching nodes.config/cluster directly from Default to LowUpdateSlowReaction " +
      "so nodes 'ride out' switch reloads. Let's see what OpenShift actually does.",
    term: {
      word: "Worker latency profiles",
      meaning:
        "Default (10s / 40s / 300s), MediumUpdateAverageReaction (20s / 2m / 60s), and LowUpdateSlowReaction (1m / 5m / 60s). Designed for high-latency networks, not dead cables.",
    },
  }),

  latencyRejected: (): Caption => ({
    title: "Rejected: ProfileUpdateProhibited (cannot skip Medium)",
    body:
      "OpenShift requires moving one worker latency profile step at a time. Jumping straight from Default to LowUpdateSlowReaction " +
      "is rejected with ProfileUpdateProhibited until you set Default or MediumUpdateAverageReaction.",
  }),

  latencyRolling: (): Caption => ({
    title: "Applying MediumUpdateAverageReaction across workers",
    body:
      "OpenShift rolls the new latency profile across the worker pool one node at a time (example ~2 min per worker) with scheduling disabled on each worker as it updates. " +
      "KubeControllerManager reports WorkerLatencyProfileProgressing=True (ProfileUpdateTriggered).",
  }),

  latencyComplete: (): Caption => ({
    title: "MediumUpdateAverageReaction applied — check the trade-offs",
    body:
      "WorkerLatencyProfileComplete is True (ProfileUpdated). Under Medium, a lost node takes 2m to become NotReady, and newly created pods get a 60s unreachable toleration — " +
      "while pods created before the change keep their original 300s tolerations.",
  }),

  // Scenario 8: full night challenge
  fullNightIntro: (): Caption => ({
    title: "Full maintenance night: watch every rack, bond, and plan slot",
    body:
      "Tonight's change window covers Rack A, Rack B, Rack C, and the spines. Inspect the plan and alerts carefully: " +
      "there is a degraded bond on worker-4, a same-slot mistake on Rack B, and hardware surprises ahead.",
  }),

  flappingOpticAlert: (): Caption => ({
    title: "Alert after 2 min: NodeNetworkInterfaceFlapping on worker-2 ens1f0",
    body:
      "After leaf-b1 returned, worker-2's ens1f0 began flapping (> 2 link changes in 2 min), firing NodeNetworkInterfaceFlapping (for: 2m). " +
      "worker-2's bond0 is safely carrying traffic on ens1f1, so approving leaf-b2 now would expose worker-2 to the unstable optic.",
    term: {
      word: "NodeNetworkInterfaceFlapping (for: 2m)",
      meaning:
        "Fires on member NICs (ens1f0/ens1f1 — bond0 and br-ex are excluded in OpenShift 4.22) when link status changes more than twice in 2 minutes.",
    },
  }),

  windowComplete: (): Caption => ({
    title: "Switch maintenance window complete",
    body:
      "Review the debrief for per-switch bond failovers, per-node unreachable timelines, and which Prometheus alerts fired (or stayed silent) and why.",
  }),
} as const;
