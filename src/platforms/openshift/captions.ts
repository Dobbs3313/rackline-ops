import type { Caption } from "../../core/contracts";

export const OPENSHIFT_CAPTIONS = {
  prechecksStart(fromVersion: string, toVersion: string, channel: string): Caption {
    return {
      title: `Pre-checks: verifying ${fromVersion} → ${toVersion}`,
      body:
        `Before touching any server, the admin and Cluster Version Operator (CVO) verify the ` +
        `${channel} update channel, confirm no minor version is skipped, check that all ClusterOperators ` +
        `are healthy and Upgradeable, confirm MachineConfigPools are healthy, and verify a recent etcd backup exists.`,
      term: {
        word: "etcd backup",
        meaning:
          "A disaster-recovery snapshot of the cluster's state store. It is NOT a rollback mechanism — OpenShift updates cannot be rolled back.",
      },
    };
  },

  prechecksPassed(fromVersion: string, toVersion: string): Caption {
    return {
      title: "Pre-checks passed — starting update",
      body:
        `All ClusterOperators are Available and Upgradeable, node pools are healthy, and an etcd backup is on hand. ` +
        `The admin sets the desired target to ${toVersion} from ${fromVersion}.`,
    };
  },

  precheckMinorSkipRejected(fromVersion: string, attemptedVersion: string): Caption {
    return {
      title: "Pre-check failed: ClusterVersionGiantHop",
      body:
        `Rejected update from ${fromVersion} to ${attemptedVersion}: OpenShift cannot skip minor versions. ` +
        `Updates must step one minor version at a time (for example 4.21 → 4.22, never 4.21 → 4.23).`,
      term: {
        word: "ClusterVersionGiantHop",
        meaning:
          "A Cluster Version Operator precondition that blocks skipping minor versions so API changes and migrations happen in order.",
      },
    };
  },

  precheckUpgradeableFalse(operatorName: string, reason: string): Caption {
    return {
      title: `Pre-check blocked: ${operatorName} has Upgradeable=False`,
      body:
        `Minor updates are blocked while ${operatorName} reports Upgradeable=False (${reason}). ` +
        `Check admin acknowledgements (openshift-config/admin-acks) or operator health before proceeding.`,
      term: {
        word: "Upgradeable=False",
        meaning:
          "Condition on a ClusterOperator indicating a known compatibility check or missing admin acknowledgement blocks a minor version update.",
      },
    };
  },

  precheckPoolPaused(poolName: string): Caption {
    return {
      title: `Pre-check blocked: pool "${poolName}" is paused`,
      body:
        `MachineConfigPool "${poolName}" is paused. Red Hat's update checklist requires all pools to be unpaused ` +
        `unless intentionally performing a canary rollout or Control Plane Only update.`,
    };
  },

  precheckPdbAtLimit(workloadNames: readonly string[]): Caption {
    const names = workloadNames.join(", ");
    return {
      title: `Pre-check warning: PodDisruptionBudgetAtLimit on ${names}`,
      body:
        `"oc adm upgrade recommend" flagged an active PodDisruptionBudgetAtLimit alert on ${names} ` +
        `that has been firing for hours before this upgrade. Zero disruptions are allowed — draining the worker ` +
        `hosting ${names} will stall for 1 hour and fire MCCDrainError unless fixed first.`,
      term: {
        word: "oc adm upgrade recommend",
        meaning:
          "OpenShift's pre-update command that checks critical, node, PDB, image pull, and upgrade precondition alerts before starting.",
      },
    };
  },

  cvoResolve(toVersion: string): Caption {
    return {
      title: `CVO resolving target ${toVersion}`,
      body:
        `The Cluster Version Operator (CVO) resolves ${toVersion} via the OpenShift Update Service (OSUS) graph, ` +
        `verifies the release image integrity and cryptographic signatures, and launches a job in openshift-cluster-version to extract manifests.`,
      term: {
        word: "Cluster Version Operator (CVO)",
        meaning:
          "OpenShift's central upgrade controller. It reads the target release image and applies manifests in dependency order (runlevels).",
      },
    };
  },

  cvoSelfUpdate(toVersion: string): Caption {
    return {
      title: `CVO validates manifests & updates itself to ${toVersion}`,
      body:
        `The CVO checks upgrade preconditions, records the update in ClusterVersion history, and updates its own deployment first. ` +
        `Its pod restarts on ${toVersion} and immediately drives the remaining ClusterOperators.`,
    };
  },

  runlevelStart(runlevel: number, operatorNames: readonly string[]): Caption {
    const summary =
      operatorNames.length > 4
        ? `${operatorNames.slice(0, 3).join(", ")} + ${operatorNames.length - 3} more`
        : operatorNames.join(" ∥ ");

    if (runlevel === 20) {
      return {
        title: "Runlevel 20: core Kubernetes control plane",
        body:
          `Updating ${summary} in parallel. kube-apiserver rolls across control-plane nodes carefully and often takes 10+ minutes. ` +
          `CVO waits until every operator here is Available and not Degraded before moving on.`,
        term: {
          word: "Runlevel",
          meaning:
            "A numbered dependency tier. Lower runlevels update first; operators in the same runlevel update in parallel.",
        },
      };
    }
    if (runlevel === 50) {
      return {
        title: `Runlevel 50: ${operatorNames.length} platform operators in parallel`,
        body:
          `Core APIs and bare-metal drivers are ready, so the CVO updates the main parallel group ` +
          `(OpenShift APIs, authentication, ingress, image registry, console, monitoring, storage, and OLM components).`,
      };
    }
    if (runlevel === 70) {
      return {
        title: "Runlevel 70: cluster networking & DNS",
        body:
          `Updating ${summary} before the host operating system layer. Once networking and DNS reach the new version, ` +
          `only machine-config remains.`,
      };
    }
    if (runlevel === 80) {
      return {
        title: "Runlevel 80: machine-config triggers node updates",
        body:
          `Now machine-config starts rolling out the new operating system and config to nodes. ` +
          `Important: the master pool and worker pool(s) update AT THE SAME TIME, each throttled by its own maxUnavailable setting.`,
        term: {
          word: "MachineConfigPool",
          meaning:
            "A group of servers (such as master or worker) managed together by the Machine Config Operator with its own maxUnavailable and pause controls.",
        },
      };
    }
    return {
      title: `Runlevel ${runlevel}: updating ${summary}`,
      body:
        `The CVO applies manifests for Runlevel ${runlevel} in parallel and waits until every operator reports Available=True, Degraded=False, and the new version.`,
    };
  },

  nodeCordon(nodeName: string, role: string, targetVersion: string): Caption {
    return {
      title: `Cordoning ${nodeName} (${role}) for ${targetVersion}`,
      body:
        `${nodeName} is marked unschedulable (SchedulingDisabled) with an UpdateInProgress:PreferNoSchedule taint ` +
        `so no new applications land on it while it prepares to update.`,
      term: {
        word: "Cordon",
        meaning:
          "Marks a node unschedulable so Kubernetes stops placing new pods on it, without disturbing pods already running there.",
      },
    };
  },

  nodeDrain(nodeName: string, isControlPlane: boolean): Caption {
    if (isControlPlane) {
      return {
        title: `Draining ${nodeName} (control plane)`,
        body:
          `Control-plane node ${nodeName} drains any evictable pods. Static control-plane pods like etcd and kube-apiserver stay pinned on the server ` +
          `and are skipped by drain — that is why masters always update strictly one at a time.`,
      };
    }
    return {
      title: `Draining pods off ${nodeName}`,
      body:
        `Evicting workloads from ${nodeName} onto other healthy workers with free CPU, while strictly honoring each app's PodDisruptionBudget (PDB).`,
      term: {
        word: "PodDisruptionBudget (PDB)",
        meaning:
          "A safety rule specifying the minimum healthy replicas (or maximum unavailable) an application must keep during voluntary drains.",
      },
    };
  },

  nodeWriteOs(nodeName: string, targetVersion: string): Caption {
    return {
      title: `Writing RHCOS image to ${nodeName}`,
      body:
        `With workloads safely moved off, the Machine Config Daemon writes updated system files and streams the new ${targetVersion} ` +
        `operating system container image atomically using rpm-ostree.`,
      term: {
        word: "rpm-ostree",
        meaning:
          "Image-based atomic OS updater used by Red Hat Enterprise Linux CoreOS (RHCOS) so each node boots into an immutable OS layer.",
      },
    };
  },

  nodeRebootAndPost(nodeName: string, postMinutes: number): Caption {
    return {
      title: `Rebooting ${nodeName} (bare-metal POST ~${postMinutes} min)`,
      body:
        `${nodeName} shuts down and restarts into the new OS image. On bare-metal servers, firmware Power-On Self-Test (POST) and hardware ` +
        `initialization take much longer than cloud VMs (typically 10–15+ minutes total).`,
    };
  },

  clusterVersionCompletedWorkersContinue(toVersion: string, remainingWorkers: number): Caption {
    return {
      title: `ClusterVersion reports Completed (${toVersion}) — workers still updating`,
      body:
        `All control-plane nodes and machine-config are now on ${toVersion}, so "oc get clusterversion" reports Completed! ` +
        `However, ${remainingWorkers} worker node(s) are still rolling through OS updates and reboots in the background.`,
      term: {
        word: "ClusterVersion Completed",
        meaning:
          "Reports the control plane's completion, NOT that every worker server has rebooted yet. Always check worker MachineConfigPools before declaring maintenance over.",
      },
    };
  },

  drainBlockedRetry(nodeName: string, workloadName: string, elapsedMinutes: number): Caption {
    return {
      title: `Drain blocked on ${nodeName} by ${workloadName} PDB (${elapsedMinutes}m)`,
      body:
        `PodDisruptionBudget prevents evicting the sole running ${workloadName} replica. ` +
        `OpenShift retries the 90-second drain every 1 min (then every 5 min after 10 min). Meanwhile, the master pool keeps updating normally!`,
    };
  },

  drainTimedOut1h(nodeName: string, workloadName: string): Caption {
    return {
      title: `1 hour elapsed: MCCDrainError on ${nodeName}`,
      body:
        `After 1h0m0s ("drain exceeded timeout: 1h0m0s. Will continue to retry"), ${nodeName} and the worker pool go Degraded, ` +
        `alert MCCDrainError fires, and Upgradeable=False (DegradedPool) is set. Choose how to unblock ${workloadName}.`,
      term: {
        word: "MCCDrainError",
        meaning:
          "Machine Config Controller alert firing when a node drain remains blocked for 1 hour. Scaling the app avoids downtime; temporarily setting minAvailable: 0 is the runbook fix.",
      },
    };
  },

  capacityPendingPods(pendingCount: number, nodeName: string): Caption {
    return {
      title: `${pendingCount} pod(s) Pending — not enough spare capacity`,
      body:
        `When ${nodeName} drained, the remaining workers did not have enough free CPU to host every evicted pod. ` +
        `Those pods wait in Pending until a server finishes rebooting — showing why N+maxUnavailable spare headroom matters.`,
    };
  },

  nodeHardwareFault(nodeName: string): Caption {
    return {
      title: `Hardware fault: ${nodeName} did not return from POST`,
      body:
        `${nodeName} failed to come back after rebooting! Its server LED turns red, the worker pool goes Degraded, and the remaining workers stop progressing. ` +
        `Real remediation: check the server's out-of-band management controller (BMC/iLO), repair or replace hardware, then rejoin the node.`,
    };
  },

  fasterMaxUnavailable2(): Caption {
    return {
      title: "Faster rollout: worker maxUnavailable = 2",
      body:
        `Two workers update concurrently, halving worker iterations from 6 to 3. Red Hat's timing formula ` +
        `(CVO + iterations × per-node) drops fast-node estimates from 90 → 75 min (and saves even more with bare-metal POSTs), at the cost of less spare headroom.`,
    };
  },

  canaryVerifyWindow(canaryNode: string): Caption {
    return {
      title: `Canary ${canaryNode} updated — worker pool still paused`,
      body:
        `${canaryNode} in worker-canary is now healthy on the new version while the main worker pool stays paused for testing. ` +
        `Keep pauses short: a paused pool also blocks certificate rotation (kube-apiserver-to-kubelet-signer).`,
    };
  },

  eusHop1Complete(): Caption {
    return {
      title: "Hop 1 complete: Control Plane at 4.21.0 (workers paused on 4.20.0)",
      body:
        `Control-plane nodes and ClusterOperators updated from 4.20.0 → 4.21.0 while the paused worker pool stayed on 4.20.0 with zero worker reboots. ` +
        `Next, the control plane advances to 4.22.24 before unpausing workers.`,
      term: {
        word: "Control Plane Only (EUS-to-EUS)",
        meaning:
          "Multi-minor jump between even EUS versions (4.20 → 4.21 → 4.22) where workers are paused so they only reboot once straight from 4.20 to 4.22.",
      },
    };
  },

  eusWorkersSingleReboot(): Caption {
    return {
      title: "Workers unpaused: single reboot straight 4.20.0 → 4.22.24",
      body:
        `With the control plane now on 4.22.24, the worker pool unpauses. Each worker writes the 4.22.24 image and reboots ONCE ` +
        `directly from 4.20.0 to 4.22.24, avoiding a double maintenance window.`,
    };
  },

  finishedSuccess(toVersion: string): Caption {
    return {
      title: `Upgrade complete — cluster fully on ${toVersion}`,
      body:
        `Every ClusterOperator, control-plane node, and worker node is now Ready on ${toVersion}, and all workload pods are Running.`,
    };
  },
} as const;
