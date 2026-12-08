import type {
  Id,
  NamespaceQuotaInfo,
  WorkloadState,
} from "../../../core/contracts";
import { compareGoStrings, formatCpuQuantity, formatMemoryQuantity } from "./formatters";
import type { CapacityPod, NumericLimitRange, NumericResourceQuota } from "./types";

/**
 * Kubernetes ResourceQuota & LimitRange admission checks (on Pod creation by ReplicaSets)
 * and live NamespaceQuotaInfo computation.
 *
 * Strictly grounded in docs/kubernetes-capacity-facts.md §7:
 * - Checked on Pod creation, NEVER on `kubectl apply` of a Deployment.
 * - LimitRange `default` / `defaultRequest` fills missing values BEFORE ResourceQuota checks.
 * - `failed quota`: `pods "<pod>" is forbidden: failed quota: <quota>: must specify <res> for: <c>; ...`
 *   (resources sorted alphabetically, joined with `; `).
 * - `exceeded quota`: `pods "<pod>" is forbidden: exceeded quota: <quota>, requested: ..., used: ..., limited: ...`
 *   (only exceeded resources listed, sorted alphabetically, comma-joined `name=value`).
 */

const EPSILON = 1e-9;

export interface PodAdmissionSpec {
  podName: string;
  namespace: string;
  containerName: string;
  cpuRequest?: number;
  memoryRequestGiB?: number;
  cpuLimit?: number;
  memoryLimitGiB?: number;
}

export interface PodAdmissionResult {
  admitted: boolean;
  /** Resolved values after LimitRange defaulting (if admitted). */
  cpuRequest: number;
  memoryRequestGiB: number;
  cpuLimit?: number;
  memoryLimitGiB?: number;
  /** Exact Kubernetes forbidden error message when admitted === false. */
  errorMessage?: string;
  /** Reason category for tests & logic. */
  failureKind?: "failed-quota" | "exceeded-quota";
}

function formatQuotaValue(resourceName: string, value: number): string {
  if (resourceName.endsWith(".cpu")) {
    return formatCpuQuantity(value);
  }
  if (resourceName.endsWith(".memory")) {
    return formatMemoryQuantity(value);
  }
  return String(Math.round(value));
}

/** Computes current numeric resource usage for all non-failed Pods in `namespace`. */
export function computeNamespaceQuotaUsage(params: {
  namespace: string;
  pods: readonly CapacityPod[];
  workloadsById: ReadonlyMap<Id, WorkloadState>;
}): Record<string, number> {
  let reqCpu = 0;
  let reqMem = 0;
  let limCpu = 0;
  let limMem = 0;
  let podCount = 0;

  for (const pod of params.pods) {
    const w = params.workloadsById.get(pod.workloadId);
    const ns = w?.resources?.namespace ?? "default";
    if (ns !== params.namespace) continue;
    podCount++;
    reqCpu += pod.cpuRequest;
    reqMem += pod.memoryRequestGiB;
    limCpu += pod.cpuLimit ?? 0;
    limMem += pod.memoryLimitGiB ?? 0;
  }

  return {
    "requests.cpu": Number(reqCpu.toFixed(4)),
    "requests.memory": Number(reqMem.toFixed(4)),
    "limits.cpu": Number(limCpu.toFixed(4)),
    "limits.memory": Number(limMem.toFixed(4)),
    pods: podCount,
  };
}

/** Builds `NamespaceQuotaInfo[]` for `snapshot.capacity.quotas`. */
export function buildNamespaceQuotaInfos(params: {
  quotas: readonly NumericResourceQuota[];
  pods: readonly CapacityPod[];
  workloadsById: ReadonlyMap<Id, WorkloadState>;
}): NamespaceQuotaInfo[] {
  return params.quotas.map((q) => {
    const usage = computeNamespaceQuotaUsage({
      namespace: q.namespace,
      pods: params.pods,
      workloadsById: params.workloadsById,
    });
    const hard: Record<string, string> = {};
    const used: Record<string, string> = {};
    const usedFraction: Record<string, number> = {};

    const keys = Object.keys(q.hard).sort(compareGoStrings);
    for (const key of keys) {
      const limitVal = q.hard[key] ?? 0;
      const usedVal = usage[key] ?? 0;
      hard[key] = q.hardDisplay[key] ?? formatQuotaValue(key, limitVal);
      used[key] = formatQuotaValue(key, usedVal);
      usedFraction[key] = limitVal > 0 ? Math.min(1, usedVal / limitVal) : 0;
    }

    return {
      namespace: q.namespace,
      name: q.name,
      hard,
      used,
      usedFraction,
    };
  });
}

/**
 * Runs LimitRange defaulting + ResourceQuota admission on a single Pod creation attempt.
 * Also enforces facts §1 rule: if a container sets a limit but no request (and LimitRange didn't set a defaultRequest),
 * Kubernetes copies the limit into the request.
 */
export function evaluatePodAdmission(params: {
  spec: PodAdmissionSpec;
  quotas: readonly NumericResourceQuota[];
  limitRanges: readonly NumericLimitRange[];
  pods: readonly CapacityPod[];
  workloadsById: ReadonlyMap<Id, WorkloadState>;
}): PodAdmissionResult {
  const { spec, quotas, limitRanges, pods, workloadsById } = params;
  const lr = limitRanges.find((r) => r.namespace === spec.namespace);

  // Step 1: LimitRange fills missing limits/requests.
  let cpuLimit = spec.cpuLimit ?? lr?.defaultLimitCpu;
  let memoryLimitGiB = spec.memoryLimitGiB ?? lr?.defaultLimitMemoryGiB;
  let cpuRequest = spec.cpuRequest ?? lr?.defaultRequestCpu;
  let memoryRequestGiB = spec.memoryRequestGiB ?? lr?.defaultRequestMemoryGiB;

  // Step 2: Facts §1 — if limit is set and request is still unset, Kubernetes copies limit into request.
  if (cpuRequest === undefined && cpuLimit !== undefined) {
    cpuRequest = cpuLimit;
  }
  if (memoryRequestGiB === undefined && memoryLimitGiB !== undefined) {
    memoryRequestGiB = memoryLimitGiB;
  }

  const nsQuotas = quotas.filter((q) => q.namespace === spec.namespace);
  if (nsQuotas.length === 0) {
    return {
      admitted: true,
      cpuRequest: cpuRequest ?? 0,
      memoryRequestGiB: memoryRequestGiB ?? 0,
      cpuLimit,
      memoryLimitGiB,
    };
  }

  const currentUsage = computeNamespaceQuotaUsage({
    namespace: spec.namespace,
    pods,
    workloadsById,
  });

  const podResources: Record<string, number | undefined> = {
    "requests.cpu": cpuRequest,
    "requests.memory": memoryRequestGiB,
    "limits.cpu": cpuLimit,
    "limits.memory": memoryLimitGiB,
    pods: 1,
  };

  for (const quota of nsQuotas) {
    // Check 1: Missing required resource specs (facts §7 `failed quota`).
    const missingKeys: string[] = [];
    for (const key of Object.keys(quota.hard)) {
      if (key === "pods") continue;
      if (podResources[key] === undefined) {
        missingKeys.push(key);
      }
    }
    if (missingKeys.length > 0) {
      missingKeys.sort(compareGoStrings);
      const clauses = missingKeys.map((k) => `${k} for: ${spec.containerName}`).join("; ");
      return {
        admitted: false,
        cpuRequest: cpuRequest ?? 0,
        memoryRequestGiB: memoryRequestGiB ?? 0,
        cpuLimit,
        memoryLimitGiB,
        failureKind: "failed-quota",
        errorMessage: `pods "${spec.podName}" is forbidden: failed quota: ${quota.name}: must specify ${clauses}`,
      };
    }

    // Check 2: Exceeded quota (facts §7 `exceeded quota`).
    const exceededKeys: string[] = [];
    for (const key of Object.keys(quota.hard)) {
      const hardVal = quota.hard[key] ?? 0;
      const usedVal = currentUsage[key] ?? 0;
      const reqVal = podResources[key] ?? 0;
      if (usedVal + reqVal > hardVal + EPSILON) {
        exceededKeys.push(key);
      }
    }
    if (exceededKeys.length > 0) {
      exceededKeys.sort(compareGoStrings);
      const reqList = exceededKeys
        .map((k) => `${k}=${formatQuotaValue(k, podResources[k] ?? 0)}`)
        .join(",");
      const usedList = exceededKeys
        .map((k) => `${k}=${formatQuotaValue(k, currentUsage[k] ?? 0)}`)
        .join(",");
      const limList = exceededKeys
        .map((k) => `${k}=${quota.hardDisplay[k] ?? formatQuotaValue(k, quota.hard[k] ?? 0)}`)
        .join(",");
      return {
        admitted: false,
        cpuRequest: cpuRequest ?? 0,
        memoryRequestGiB: memoryRequestGiB ?? 0,
        cpuLimit,
        memoryLimitGiB,
        failureKind: "exceeded-quota",
        errorMessage: `pods "${spec.podName}" is forbidden: exceeded quota: ${quota.name}, requested: ${reqList}, used: ${usedList}, limited: ${limList}`,
      };
    }
  }

  return {
    admitted: true,
    cpuRequest: cpuRequest ?? 0,
    memoryRequestGiB: memoryRequestGiB ?? 0,
    cpuLimit,
    memoryLimitGiB,
  };
}
