import type { Caption } from "../../core/contracts";

/**
 * Plain-language narration captions for Lesson 3 (Kubernetes kubeadm upgrade on Ubuntu).
 * Every factual claim follows docs/kubernetes-upgrade-facts.md; UNCONFIRMED details are never
 * stated as fact.
 */
export const KUBERNETES_CAPTIONS = {
  prechecksStart(fromVersion: string, toVersion: string): Caption {
    return {
      title: `Pre-checks before upgrading v${fromVersion} → v${toVersion}`,
      body:
        "Before touching packages on this stacked-etcd cluster (cp-0..cp-2 behind an API load balancer, " +
        "Ubuntu with containerd 2.x and cgroup v2), review the 1.37 release notes: kubeadm removed the " +
        "v1beta3 config API (use kubeadm config migrate for v1beta4), removed cAdvisor kubelet flags " +
        "prevent kubelet startup, static Pods cannot reference Secrets/ConfigMaps, kube-proxy defaults " +
        "to mode: iptables (ipvs deprecated), and cgroup v1 hosts fail unless failCgroupV1: false.",
      term: {
        word: "Stacked etcd",
        meaning:
          "Each control-plane node runs its own local etcd static Pod alongside kube-apiserver, " +
          "kube-controller-manager, and kube-scheduler. Three members give quorum 2, tolerating one outage.",
      },
    };
  },

  certCheck(): Caption {
    return {
      title: "Checking certificate expiration on cp-0",
      body:
        "Client certificates managed by kubeadm expire after 1 year (CAs after 10 years). Running " +
        "kubeadm upgrade apply or kubeadm upgrade node automatically renews managed certificates on " +
        "each control-plane node unless --certificate-renewal=false is passed.",
      term: {
        word: "Certificate renewal",
        meaning:
          "Upgrading within a year keeps control-plane certificates fresh automatically. Clusters not " +
          "upgraded within a year need kubeadm certs renew all plus a static-Pod restart.",
      },
    };
  },

  etcdBackup(): Caption {
    return {
      title: "Backing up etcd before making any changes",
      body:
        "Always take an etcd snapshot with etcdctl snapshot save and verify it with etcdutl snapshot " +
        "status before starting an upgrade. etcd holds all cluster state; without a verified backup, " +
        "disaster recovery is at risk.",
      term: {
        word: "etcd snapshot",
        meaning:
          "A point-in-time copy of the etcd key-value store taken over TLS using the certificates from " +
          "/etc/kubernetes/pki/etcd/.",
      },
    };
  },

  etcdBackupSkipped(): Caption {
    return {
      title: "Proceeding without an etcd backup (risky!)",
      body:
        "You skipped etcdctl snapshot save. The upgrade can still proceed, but you have no verified " +
        "external backup if control-plane recovery is needed. A mistake has been recorded for debrief.",
    };
  },

  repoSwitch(nodeName: string, targetMinor: string): Caption {
    return {
      title: `Switching the apt repository to ${targetMinor} on ${nodeName}`,
      body:
        `Each Ubuntu minor series lives in its own pkgs.k8s.io repository (/core:/stable:/${targetMinor}/deb/). ` +
        "Update /etc/apt/sources.list.d/kubernetes.list and run apt update before installing packages. " +
        "(The legacy apt.kubernetes.io repository is frozen.)",
      term: {
        word: "pkgs.k8s.io",
        meaning:
          "Kubernetes hosts one apt repository per minor version (e.g. v1.36, v1.37). Switching the " +
          "repo exposes the new minor's kubeadm, kubelet, and kubectl packages.",
      },
    };
  },

  forgotRepoError(targetVersion: string): Caption {
    return {
      title: `apt cannot find kubeadm ${targetVersion} — wrong repository`,
      body:
        "kubernetes.list still points at the v1.36 repository, so apt-cache madison only lists 1.36.x " +
        `packages and apt cannot locate ${targetVersion}. Point /etc/apt/sources.list.d/kubernetes.list ` +
        "at pkgs.k8s.io/core:/stable:/v1.37/deb/, run apt update, and retry.",
    };
  },

  aptInstallKubeadm(nodeName: string, targetVersion: string, withHold: boolean): Caption {
    return {
      title: `Upgrading kubeadm to ${targetVersion} on ${nodeName}`,
      body: withHold
        ? `Unholding kubeadm, installing ${targetVersion}, and re-applying apt-mark hold so unattended ` +
          "OS updates cannot silently bump Kubernetes packages later. kubeadm must be upgraded before " +
          "running kubeadm upgrade apply or node."
        : `Installed kubeadm ${targetVersion} without re-applying apt-mark hold. Unattended upgrades ` +
          "could later bump Kubernetes packages unexpectedly (mild mistake noted).",
      term: {
        word: "apt-mark hold",
        meaning:
          "Prevents apt upgrade and unattended-upgrades from automatically upgrading pinned Kubernetes " +
          "packages out of order.",
      },
    };
  },

  kubeadmVersion(nodeName: string, targetVersion: string): Caption {
    return {
      title: `Verifying kubeadm version on ${nodeName}`,
      body:
        `Confirm kubeadm reports v${targetVersion} before running upgrade plan or apply. kubeadm ` +
        "manages control planes at its own version or one minor older; upgrading past kubeadm's own " +
        "minor is a fatal error.",
    };
  },

  upgradePlan(fromVersion: string, toVersion: string): Caption {
    return {
      title: `Running kubeadm upgrade plan on cp-0`,
      body:
        `kubeadm runs preflight and cluster health checks, then prints what will change: control-plane ` +
        `static Pods (etcd, kube-apiserver, kube-controller-manager, kube-scheduler) and addons ` +
        `(CoreDNS, kube-proxy) from v${fromVersion} to v${toVersion}, plus the kubelets you must ` +
        "upgrade manually afterwards.",
    };
  },

  minorSkipBlocked(fromVersion: string, attempted: string): Caption {
    return {
      title: `Minor version skip refused (v${fromVersion} → ${attempted})`,
      body:
        "kubeadm refuses to skip a minor version, even with --force. Moving from 1.35 to 1.37 " +
        "requires two sequential minor upgrades (1.35 → 1.36, then 1.36 → 1.37), switching the " +
        "pkgs.k8s.io apt repository for each hop.",
      term: {
        word: "One minor at a time",
        meaning:
          "Kubernetes version-skew policy forbids skipping minor releases during an in-place kubeadm " +
          "upgrade. Always step N → N+1 → N+2.",
      },
    };
  },

  preReleaseRejected(attempted: string): Caption {
    return {
      title: `Pre-release ${attempted} is not available for production`,
      body:
        "Kubernetes 1.38 is not GA yet (1.38.0-rc.0 is a release candidate and the pkgs.k8s.io v1.38 " +
        "repository does not exist). Upgrade to the latest supported stable release (v1.37.3) instead.",
    };
  },

  versionSkewWorkerFirst(): Caption {
    return {
      title: "Blocked: kubelet must never be newer than kube-apiserver",
      body:
        "You cannot upgrade a worker's kubelet before the control plane. Kubernetes version-skew rules " +
        "forbid kubelet being newer than kube-apiserver (it may be up to 3 minors older). Always " +
        "upgrade cp-0 first, then cp-1 and cp-2, then workers.",
      term: {
        word: "Version skew policy",
        meaning:
          "kubelet and kube-proxy must never be newer than kube-apiserver; in HA clusters, apiservers " +
          "must stay within one minor of each other while mixed.",
      },
    };
  },

  upgradeApplyPreflight(targetVersion: string): Caption {
    return {
      title: `cp-0: kubeadm upgrade apply v${targetVersion} — preflight & image pull`,
      body:
        "kubeadm runs root and system verification, checks containerd (containerd 2.x passes cleanly; " +
        "1.7 would warn about falling back to cgroupDriver), runs a ≤60s cluster health-check Job, " +
        "verifies control-plane nodes are Ready, and pre-pulls the new control-plane images.",
    };
  },

  upgradeApplyEtcd(nodeName: string, etcdTarget: string): Caption {
    return {
      title: `${nodeName}: upgrading stacked etcd first (→ ${etcdTarget})`,
      body:
        `kubeadm upgrades etcd before the other control-plane static Pods: it checks health, backs up ` +
        "the data directory to /etc/kubernetes/tmp/kubeadm-backup-etcd-*, writes the new manifest, " +
        "and waits for cluster health (up to 10 × 15s). Quorum (2 of 3) holds while one member restarts.",
      term: {
        word: "Quorum (2 of 3)",
        meaning:
          "A 3-member etcd cluster needs 2 healthy members for quorum. Upgrading control-plane nodes " +
          "one at a time keeps quorum intact; a second outage during that window would risk losing quorum.",
      },
    };
  },

  upgradeApplyStaticPod(nodeName: string, component: string, targetVersion: string): Caption {
    return {
      title: `${nodeName}: upgrading static Pod ${component} → v${targetVersion}`,
      body:
        `kubeadm renews ${component}'s certificates, backs up the old manifest to ` +
        "/etc/kubernetes/tmp/kubeadm-backup-manifests-*, writes the new manifest to " +
        "/etc/kubernetes/manifests, and waits up to 5m0s for the local kubelet to restart it. " +
        "In HA clusters, apiservers stay within one minor while nodes are mixed.",
    };
  },

  upgradeApplyAddonsSkipped(remainingCps: readonly string[]): Caption {
    return {
      title: "Addons skipped until the last control-plane node",
      body:
        `kubeadm skips upgrading CoreDNS and kube-proxy here because ${remainingCps.join(" and ")} ` +
        "have not been upgraded yet. Addons only upgrade during kubeadm upgrade node on the final " +
        "control-plane node. (Our CNI runs as a DaemonSet, so no separate CNI step is needed.)",
    };
  },

  upgradeApplySuccess(targetVersion: string): Caption {
    return {
      title: `cp-0 control plane upgraded to v${targetVersion}`,
      body:
        "kubeadm renewed admin.conf and super-admin.conf, uploaded the new ClusterConfiguration and " +
        "kubelet config (old config backed up in /etc/kubernetes/tmp/kubeadm-kubelet-config-*), and " +
        "reported SUCCESS. Notice cp-0's static Pods are now on the new version while its kubelet is " +
        "still on the old version — next, drain cp-0 and upgrade kubelet/kubectl.",
    };
  },

  cpComponentTimeoutRollback(component: string): Caption {
    return {
      title: `cp-0: ${component} timed out after 5m0s — automatic rollback!`,
      body:
        `The new ${component} static Pod never became ready within the 5m0s timeout (invalid custom ` +
        "flag in its manifest). kubeadm automatically restored the previous manifests from " +
        "/etc/kubernetes/tmp/kubeadm-backup-manifests-* and reported recovery. Fix the config and " +
        "re-run kubeadm upgrade apply (the command is idempotent).",
      term: {
        word: "Idempotent recovery",
        meaning:
          "kubeadm upgrade can be re-run safely after fixing a config problem. To recover a bad state " +
          "without changing versions, you can also run kubeadm upgrade apply --force.",
      },
    };
  },

  upgradeNodeCp(nodeName: string, isLastCp: boolean, targetVersion: string): Caption {
    return {
      title: `${nodeName}: running kubeadm upgrade node (control plane)`,
      body: isLastCp
        ? `On ${nodeName} (the last control-plane node), kubeadm upgrade node upgrades etcd and the ` +
          `static Pods to v${targetVersion}, renews local certificates, and now upgrades the cluster ` +
          "addons (CoreDNS and kube-proxy) because every control-plane instance is upgraded!"
        : `On ${nodeName}, kubeadm upgrade node runs the same static-Pod and certificate-renewal ` +
          "routine without the cluster health check or upgrade plan. Control-plane nodes always go " +
          "strictly one at a time so 2-of-3 etcd quorum holds.",
    };
  },

  addonsUpgraded(corednsTarget: string, kubeProxyTarget: string): Caption {
    return {
      title: `Addons upgraded on cp-2: CoreDNS (${corednsTarget}) & kube-proxy (v${kubeProxyTarget})`,
      body:
        "With all three control-plane instances upgraded, kubeadm applies the CoreDNS Deployment " +
        "and kube-proxy DaemonSet updates. Every control-plane component now reports the new version; " +
        "next finish cp-2's kubelet and move on to the worker nodes.",
    };
  },

  upgradeNodeWorker(nodeName: string): Caption {
    return {
      title: `${nodeName}: running kubeadm upgrade node (worker)`,
      body:
        "On a worker node, kubeadm upgrade node skips image pre-pull and control-plane phases and " +
        "only updates the local kubelet configuration. Next, drain the worker from cp-0 before " +
        "upgrading the kubelet package.",
    };
  },

  drainNode(nodeName: string, isControlPlane: boolean, withEmptyDir: boolean): Caption {
    return {
      title: `Draining ${nodeName} before upgrading kubelet`,
      body: isControlPlane
        ? `Even control-plane nodes must be drained for a minor kubelet upgrade (they may run CoreDNS). ` +
          "Static Pods (etcd, apiserver, controller-manager, scheduler) and DaemonSet pods are never " +
          "evicted by kubectl drain --ignore-daemonsets."
        : `kubectl drain ${nodeName} --ignore-daemonsets${withEmptyDir ? " --delete-emptydir-data" : ""} ` +
          "marks the node SchedulingDisabled and gracefully evicts workload pods onto healthy workers. " +
          "DaemonSet pods (CNI agent, kube-proxy, node-exporter) stay running on the node.",
      term: {
        word: "--ignore-daemonsets",
        meaning:
          "DaemonSet pods are bound to every node and would immediately be recreated if deleted, so " +
          "kubectl drain requires --ignore-daemonsets to leave them in place.",
      },
    };
  },

  drainFlagError(kind: "daemonset" | "emptydir" | "both", nodeName: string): Caption {
    if (kind === "both") {
      return {
        title: `Drain refused on ${nodeName}: DaemonSet Pods and an emptyDir Pod`,
        body:
          "kubectl lists every blocker at once. DaemonSet pods (cni-agent, kube-proxy, node-exporter) " +
          "need --ignore-daemonsets; reports-batch's emptyDir scratch data is lost on eviction, so it " +
          "needs --delete-emptydir-data.",
      };
    }
    return kind === "daemonset"
      ? {
          title: `Drain refused on ${nodeName}: DaemonSet-managed Pods present`,
          body:
            "Without --ignore-daemonsets, kubectl refuses to drain any node running DaemonSet pods " +
            "(cni-agent, kube-proxy, node-exporter). Pass --ignore-daemonsets so kubectl leaves them.",
        }
      : {
          title: `Drain refused on ${nodeName}: Pod uses emptyDir local storage`,
          body:
            "reports-batch mounts an emptyDir scratch volume whose local data is lost when evicted. " +
            "kubectl refuses unless you explicitly confirm with --delete-emptydir-data.",
        };
  },

  drainBlockedByPdb(nodeName: string): Caption {
    return {
      title: `Drain stalled on ${nodeName}: PodDisruptionBudget blocking postgres-0`,
      body:
        "postgres has 1 replica with PDB minAvailable: 1, so the API server returns HTTP 429 and " +
        "kubectl retries every 5s (default --timeout is infinite). Scale postgres to 2 for zero " +
        "outage, temporarily relax the PDB (brief outage), or avoid --disable-eviction (bypasses PDBs).",
      term: {
        word: "HTTP 429 / PDB retry",
        meaning:
          "kubectl drain uses the Eviction API. When a PodDisruptionBudget allows 0 disruptions, the " +
          "API returns 429 Too Many Requests and kubectl retries every 5 seconds.",
      },
    };
  },

  drainBypassedWithDisableEviction(nodeName: string): Caption {
    return {
      title: `--disable-eviction bypassed postgres's PDB on ${nodeName}`,
      body:
        "Using --disable-eviction deletes pods directly instead of using the Eviction API, bypassing " +
        "PodDisruptionBudgets and causing a brief postgres outage. Always scale up or intentionally " +
        "relax the PDB instead (mistake recorded).",
    };
  },

  aptInstallKubelet(nodeName: string, targetVersion: string, includeKubectl: boolean): Caption {
    return {
      title: `Upgrading kubelet${includeKubectl ? " & kubectl" : ""} to ${targetVersion} on ${nodeName}`,
      body:
        `Unholding, installing ${includeKubectl ? "kubelet and kubectl" : "kubelet"} ${targetVersion}, ` +
        "and re-applying apt-mark hold. Notice there is no containerd, kernel, or OS upgrade step — " +
        "only the Kubernetes packages change.",
    };
  },

  restartKubelet(nodeName: string, targetVersion: string): Caption {
    return {
      title: `Restarting kubelet on ${nodeName} (no OS reboot needed)`,
      body:
        `Running systemctl daemon-reload and systemctl restart kubelet brings ${nodeName} onto ` +
        `v${targetVersion} in place — no server reboot or firmware POST is required. Container spec ` +
        "hashes change on upgrade, so restarted pods pick up the new configuration cleanly.",
    };
  },

  kubeletFailedToStart(nodeName: string): Caption {
    return {
      title: `${nodeName} is NotReady: kubelet failed to start!`,
      body:
        "After upgrading kubelet to 1.37.3, a removed cAdvisor flag still set in the kubelet " +
        "configuration stopped kubelet from starting. Inspect with systemctl status kubelet and " +
        "journalctl -xeu kubelet (the previous kubelet config backup is in " +
        "/etc/kubernetes/tmp/kubeadm-kubelet-config-*).",
      term: {
        word: "1.37 removed cAdvisor flags",
        meaning:
          "Kubernetes 1.37 removed deprecated cAdvisor kubelet flags; the kubelet refuses to start if " +
          "any remain in its configuration.",
      },
    };
  },

  uncordonNode(nodeName: string, targetVersion: string): Caption {
    return {
      title: `Uncordoning ${nodeName} (Ready on v${targetVersion})`,
      body:
        `kubectl uncordon ${nodeName} clears SchedulingDisabled so ${nodeName} can accept workloads ` +
        "again. All pods remain healthy as we move to the next node.",
    };
  },

  verifyComplete(fromVersion: string, toVersion: string, isHop1Only: boolean): Caption {
    return {
      title: isHop1Only
        ? `Hop 1 complete: all 9 nodes Ready on v${toVersion}`
        : `Upgrade complete: all 9 nodes Ready on v${toVersion}!`,
      body: isHop1Only
        ? `kubectl get nodes confirms all control-plane and worker nodes are Ready on v${toVersion} ` +
          "(upgraded from v" +
          fromVersion +
          "). To reach v1.37.3, next switch the apt repository to v1.37 and run a second minor upgrade. " +
          "Remember to clean up /etc/kubernetes/tmp backups by hand once verified."
        : `kubectl get nodes confirms all 3 control-plane nodes and 6 worker nodes are Ready on ` +
          `v${toVersion} (upgraded from v${fromVersion} with zero OS reboots). Remember to remove ` +
          "the /etc/kubernetes/tmp backup directories by hand once the cluster is verified healthy.",
    };
  },
} as const;
