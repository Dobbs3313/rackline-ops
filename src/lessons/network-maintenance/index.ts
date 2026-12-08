import type { LessonDefinition } from "../../core/contracts";
import { NETWORK_MAINTENANCE_CLUSTER } from "./cluster";

export const NETWORK_MAINTENANCE_LESSON: LessonDefinition = {
  id: "network-maintenance",
  title: "Switch Maintenance Night (OpenShift)",
  platformId: "openshift-network",
  summary:
    "Guide a bare-metal OpenShift 4.22 cluster through a data-hall switch upgrade (10.4.2 → 10.6.1): " +
    "active-backup bonds, VIP failover, Kubernetes unreachable-node timelines, zone disruption brakes, " +
    "worker latency profiles, and Prometheus alerts.",
  available: true,
  // Objectives and skills from docs/lessons/network-maintenance.md ("What the learner walks away
  // knowing"); minutes measured like the other lessons (happy-path walkthrough, paced: ~3.5 min).
  catalog: {
    platform: "OpenShift",
    activity: "networking",
    level: "Intermediate",
    minutes: 4,
    objectives: [
      "See why a switch reload is a non-event when both bonded cables work, and how an active-backup bond fails over",
      "Check bonds before each switch: a short reload never fires NodeBondingDegraded, and a dead backup cable turns one reload into a lost node",
      "Follow what Kubernetes does with a node it can't reach: NotReady after ~40 s, unreachable taints, pods deleted 300 s later, Deployments replaced, StatefulSets waiting, alerts only after 15 minutes",
      "Know why you don't force-delete a StatefulSet pod on a node that is only cut off",
      "See how the Ingress VIP follows the router pods, and why one rack holding all control-plane nodes puts the API at risk",
      "Recognize Kubernetes' brake on mass eviction, and change worker latency profiles one step at a time",
    ],
    skills: [
      "Bonded NICs",
      "Node lifecycle",
      "Taint-based eviction",
      "StatefulSets",
      "Virtual IPs",
      "Worker latency profiles",
    ],
  },
  scenarios: [
    {
      id: "happy-path",
      hotkey: "1",
      title: "Happy path — one switch at a time",
      summary:
        "All bonds healthy. Leaves and spines upgrade one at a time; bonds fail over with no failback, zero NotReady nodes, and VIPs stay put.",
    },
    {
      id: "degraded-bond",
      hotkey: "2",
      title: "The cable nobody fixed",
      summary:
        "worker-4's ens1f1 has been down for days (NodeBondingDegraded). A 14-minute leaf-c1 reload plays out the full unreachable-node and StatefulSet timeline.",
    },
    {
      id: "same-rack-leaves",
      hotkey: "3",
      title: "Both switches in one rack at once",
      summary:
        "leaf-b1 and leaf-b2 share a change-window slot. Rack B goes dark, Ingress VIP moves in ~3–4 s, NoExecute taints rate-limit, and replacements go Pending.",
    },
    {
      id: "both-spines",
      hotkey: "4",
      title: "Both spines at once",
      summary:
        "Both spines reload together: 6 of 9 nodes go NotReady, triggering PartialDisruption so Kubernetes pauses evictions instead of churning the cluster.",
    },
    {
      id: "cp-rack-dark",
      hotkey: "5",
      title: "Control-plane rack goes dark",
      summary:
        "leaf-a1 fails during leaf-a2's upgrade: Rack A is isolated, etcd loses quorum, API goes down, and etcdInsufficientMembers fires after 3 min.",
    },
    {
      id: "hands-on-weak-node",
      hotkey: "6",
      title: "Hands-on: find the weak node",
      summary:
        "Use oc get nodes, oc debug cat /proc/net/bonding/bond0, cordon, drain, and uncordon to catch worker-4's dead cable before leaf-c1 reloads.",
    },
    {
      id: "worker-latency-profiles",
      hotkey: "7",
      title: "Worker latency profiles",
      summary:
        "Try jumping Default → LowUpdateSlowReaction (ProfileUpdateProhibited), roll out MediumUpdateAverageReaction, check conditions, and quiz the table.",
    },
    {
      id: "full-night-challenge",
      hotkey: "8",
      title: "Challenge — the whole night with traps",
      summary:
        "Full switch maintenance window combining a degraded bond, a same-slot plan, a flapping NIC optic, and every classic admin trap.",
    },
  ],
  cluster: NETWORK_MAINTENANCE_CLUSTER,
};

export {
  INITIAL_VIPS,
  NETWORK_MAINTENANCE_CLUSTER,
  NETWORK_MAINTENANCE_TIMING_SETTINGS,
  NETWORK_MAINTENANCE_VERSIONS,
  NETWORK_WORKLOAD_NAMESPACES,
} from "./cluster";
