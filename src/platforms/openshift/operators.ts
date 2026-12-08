import type { ComponentState, Id } from "../../core/contracts";
import type { SeededRng } from "../../core/rng";

export interface OperatorSpec {
  id: Id;
  name: string;
  runlevel: number;
  baseDurationSeconds: number;
}

/**
 * Representative OpenShift ClusterOperator runlevel order from
 * docs/openshift-upgrade-facts.md. Operators in the same runlevel update
 * in parallel; CVO advances to the next runlevel only when all operators in
 * the current runlevel are Available=True, Degraded=False, and at the new version.
 *
 * TODO(facts): Exact internal operator ordering inside Runlevel 50 and per-operator
 * wall-clock durations are unconfirmed/cluster-dependent; these values use representative
 * relative timings calibrated to the documented 60-120 min total CVO phase.
 */
export const OPENSHIFT_OPERATOR_SPECS: readonly OperatorSpec[] = [
  // Runlevel 10
  { id: "config-operator", name: "config-operator", runlevel: 10, baseDurationSeconds: 180 },

  // Runlevel 20 (kube-apiserver often takes 10+ minutes)
  { id: "etcd", name: "etcd", runlevel: 20, baseDurationSeconds: 360 },
  { id: "kube-apiserver", name: "kube-apiserver", runlevel: 20, baseDurationSeconds: 720 },

  // Runlevel 25
  {
    id: "kube-controller-manager",
    name: "kube-controller-manager",
    runlevel: 25,
    baseDurationSeconds: 240,
  },
  { id: "kube-scheduler", name: "kube-scheduler", runlevel: 25, baseDurationSeconds: 240 },

  // Runlevel 26
  {
    id: "cloud-controller-manager",
    name: "cloud-controller-manager",
    runlevel: 26,
    baseDurationSeconds: 120,
  },

  // Runlevel 30
  { id: "machine-api", name: "machine-api", runlevel: 30, baseDurationSeconds: 180 },
  {
    id: "control-plane-machine-set",
    name: "control-plane-machine-set",
    runlevel: 30,
    baseDurationSeconds: 180,
  },

  // Runlevel 31
  { id: "baremetal", name: "baremetal", runlevel: 31, baseDurationSeconds: 180 },

  // Runlevel 50 (parallel group — exact internal ordering is not specified)
  { id: "openshift-apiserver", name: "openshift-apiserver", runlevel: 50, baseDurationSeconds: 480 },
  { id: "authentication", name: "authentication", runlevel: 50, baseDurationSeconds: 600 },
  {
    id: "openshift-controller-manager",
    name: "openshift-controller-manager",
    runlevel: 50,
    baseDurationSeconds: 420,
  },
  { id: "cloud-credential", name: "cloud-credential", runlevel: 50, baseDurationSeconds: 300 },
  { id: "service-ca", name: "service-ca", runlevel: 50, baseDurationSeconds: 300 },
  { id: "machine-approver", name: "machine-approver", runlevel: 50, baseDurationSeconds: 300 },
  {
    id: "kube-storage-version-migrator",
    name: "kube-storage-version-migrator",
    runlevel: 50,
    baseDurationSeconds: 420,
  },
  { id: "ingress", name: "ingress", runlevel: 50, baseDurationSeconds: 480 },
  { id: "image-registry", name: "image-registry", runlevel: 50, baseDurationSeconds: 420 },
  { id: "console", name: "console", runlevel: 50, baseDurationSeconds: 540 },
  { id: "monitoring", name: "monitoring", runlevel: 50, baseDurationSeconds: 900 },
  { id: "storage", name: "storage", runlevel: 50, baseDurationSeconds: 360 },
  {
    id: "csi-snapshot-controller",
    name: "csi-snapshot-controller",
    runlevel: 50,
    baseDurationSeconds: 300,
  },
  { id: "node-tuning", name: "node-tuning", runlevel: 50, baseDurationSeconds: 360 },
  { id: "insights", name: "insights", runlevel: 50, baseDurationSeconds: 300 },
  { id: "openshift-samples", name: "openshift-samples", runlevel: 50, baseDurationSeconds: 360 },
  { id: "cluster-autoscaler", name: "cluster-autoscaler", runlevel: 50, baseDurationSeconds: 300 },
  {
    id: "operator-lifecycle-manager",
    name: "operator-lifecycle-manager",
    runlevel: 50,
    baseDurationSeconds: 420,
  },
  {
    id: "operator-lifecycle-manager-catalog",
    name: "operator-lifecycle-manager-catalog",
    runlevel: 50,
    baseDurationSeconds: 480,
  },
  {
    id: "operator-lifecycle-manager-packageserver",
    name: "operator-lifecycle-manager-packageserver",
    runlevel: 50,
    baseDurationSeconds: 420,
  },

  // Runlevel 51
  { id: "olm", name: "olm", runlevel: 51, baseDurationSeconds: 240 },

  // Runlevel 70
  { id: "network", name: "network", runlevel: 70, baseDurationSeconds: 480 },
  { id: "dns", name: "dns", runlevel: 70, baseDurationSeconds: 360 },

  // Runlevel 80 (last; triggers node updates and completes when master pool is Updated)
  { id: "machine-config", name: "machine-config", runlevel: 80, baseDurationSeconds: 0 },
];

export const OPERATOR_RUNLEVELS: readonly number[] = [10, 20, 25, 26, 30, 31, 50, 51, 70, 80];

export interface InternalOperator {
  state: ComponentState;
  runlevel: number;
  remainingSeconds: number;
  elapsedSeconds: number;
  doneForTarget: boolean;
}

export function createOperators(
  initialVersion: string,
  rng: SeededRng,
  timeScale = 1,
): InternalOperator[] {
  const scale = Math.max(0.01, timeScale);
  return OPENSHIFT_OPERATOR_SPECS.map((spec) => {
    const jitter = spec.baseDurationSeconds > 0 ? rng.range(0.92, 1.08) : 1;
    return {
      state: {
        id: spec.id,
        name: spec.name,
        group: `Runlevel ${spec.runlevel}`,
        version: initialVersion,
        available: true,
        progressing: false,
        degraded: false,
      },
      runlevel: spec.runlevel,
      remainingSeconds:
        spec.baseDurationSeconds > 0
          ? Math.max(1, Math.round(spec.baseDurationSeconds * jitter * scale))
          : 0,
      elapsedSeconds: 0,
      doneForTarget: false,
    };
  });
}

export function resetOperatorsForTarget(operators: InternalOperator[], rng: SeededRng): void {
  for (const op of operators) {
    const spec = OPENSHIFT_OPERATOR_SPECS.find((s) => s.id === op.state.id);
    const base = spec?.baseDurationSeconds ?? 180;
    const jitter = base > 0 ? rng.range(0.92, 1.08) : 1;
    op.remainingSeconds = Math.round(base * jitter);
    op.elapsedSeconds = 0;
    op.doneForTarget = false;
    op.state.progressing = false;
    op.state.message = undefined;
  }
}
