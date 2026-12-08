import type { LessonDefinition } from "../../core/contracts";
import { KUBERNETES_UPGRADE_CLUSTER } from "./cluster";

export const KUBERNETES_UPGRADE_LESSON: LessonDefinition = {
  id: "kubernetes-kubeadm-upgrade",
  title: "Kubernetes (kubeadm) Upgrade",
  platformId: "kubernetes",
  summary:
    "Upgrade an upstream Kubernetes kubeadm cluster on Ubuntu by hand (1.36.7 → 1.37.3): etcd backup, " +
    "pkgs.k8s.io apt repo switch, kubeadm upgrade apply/node, static Pods, cordon & drain, kubelet restart (no reboot).",
  available: true,
  catalog: {
    platform: "Kubernetes",
    activity: "upgrade",
    level: "Intermediate",
    minutes: 15,
    objectives: [
      "Run a manual kubeadm minor upgrade in order: etcd backup, apt repo switch, first control plane (upgrade apply), remaining control planes (upgrade node), then workers",
      "Apply version-skew rules: kubelet never newer than apiserver, apiservers within one minor, no skipping minors, and addons on the last control plane",
      "Understand what kubeadm upgrade apply does: static Pod upgrades (etcd first), /etc/kubernetes/tmp backups, automatic rollback, certificate renewal, and no OS reboot",
      "Fix real upgrade errors: wrong apt repo, minor skips, PDB/DaemonSet/emptyDir drain blocks, failed control-plane components, and broken kubelet starts",
    ],
    skills: [
      "kubeadm",
      "Static Pods",
      "Version skew",
      "Drains",
      "PodDisruptionBudgets",
      "etcd",
    ],
  },
  scenarios: [
    {
      id: "happy-path",
      hotkey: "1",
      title: "Happy path",
      summary:
        "Full manual kubeadm upgrade 1.36.7 → 1.37.3: etcd backup, apt repo switch, cp-0 apply, cp-1..2 node (addons on last CP), then workers one by one.",
    },
    {
      id: "forgot-repo-switch",
      hotkey: "2",
      title: "Forgot the repo switch",
      summary:
        "kubernetes.list still points at v1.36: apt-cache madison shows only 1.36.x and 1.37.3 cannot be installed until the repo is switched.",
    },
    {
      id: "skip-minor-version",
      hotkey: "3",
      title: "Trying to skip a minor",
      summary:
        "Cluster on 1.35.11 targeting 1.37.3: kubeadm refuses even with --force; must upgrade one minor at a time (1.35 → 1.36 first).",
    },
    {
      id: "pdb-blocks-drain",
      hotkey: "4",
      title: "PDB blocks a drain",
      summary:
        "postgres (1 replica, minAvailable: 1) blocks worker-0 drain with 429 retries every 5s; compare scaling, relaxing PDB, and --disable-eviction.",
    },
    {
      id: "drain-flags",
      hotkey: "5",
      title: "Drain flags (DaemonSet & emptyDir)",
      summary:
        "Draining worker-0 without --ignore-daemonsets and with reports-batch emptyDir triggers both real kubectl drain errors.",
    },
    {
      id: "cp-component-fails",
      hotkey: "6",
      title: "Control-plane component fails",
      summary:
        "New kube-apiserver static Pod fails to start during upgrade apply: 5m0s timeout, automatic rollback from /etc/kubernetes/tmp, fix and re-run.",
    },
    {
      id: "kubelet-wont-start",
      hotkey: "7",
      title: "Kubelet won't start",
      summary:
        "After upgrading worker-0 kubelet to 1.37.3, a removed cAdvisor flag prevents startup; inspect with systemctl/journalctl, remove flag, restart.",
    },
    {
      id: "wrong-order",
      hotkey: "8",
      title: "Wrong order & version traps",
      summary:
        "Challenge-focused: worker kubelet before control plane (version skew), pre-release 1.38.0-rc.0 (no repo yet), and skipping the etcd snapshot.",
    },
  ],
  cluster: KUBERNETES_UPGRADE_CLUSTER,
};

export {
  KUBERNETES_DAEMONSET_WORKLOAD_IDS,
  KUBERNETES_EMPTYDIR_WORKLOAD_IDS,
  KUBERNETES_LESSON_VERSIONS,
  KUBERNETES_TIMING_DEFAULTS,
  KUBERNETES_UPGRADE_CLUSTER,
  KUBERNETES_WORKLOAD_NAMESPACES,
} from "./cluster";
