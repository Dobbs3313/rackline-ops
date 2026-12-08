import type { SeededRng } from "../../../core/rng";
import type { WorkloadState } from "../../../core/contracts";

/**
 * Deterministic Kubernetes Pod & ReplicaSet name generators strictly grounded in
 * docs/kubernetes-capacity-facts.md §11 (controller_utils.go ComputeHash, util/rand,
 * apiserver storage/names).
 *
 * - Deployment Pods: `<deployment>-<pod-template-hash>-<5 chars>`
 *   where `<pod-template-hash>` is a 32-bit FNV-1a hash of the Pod template printed in
 *   decimal and safe-encoded with `bcdfghjklmnpqrstvwxz2456789` (8–10 chars), and the
 *   5-char suffix uses the same alphabet deterministically from the simulation seed.
 * - DaemonSet Pods: `<daemonset>-<5 chars>`
 * - StatefulSet Pods: `<name>-<ordinal>` (e.g. `postgres-0`)
 */

/** Exact Kubernetes `k8s.io/apimachinery/pkg/util/rand.alphanums` safe alphabet (27 chars). */
export const K8S_SAFE_ALPHANUMS = "bcdfghjklmnpqrstvwxz2456789";

/** Standard 32-bit FNV-1a hash (unsigned uint32), matching Go's `hash/fnv.New32a()`. */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Exact Kubernetes `rand.SafeEncodeString`: maps each character byte modulo 27
 * into `K8S_SAFE_ALPHANUMS`. For decimal digits `'0'..'9'`, this produces characters
 * in `456789bcdf` — matching real Kubernetes ReplicaSet hashes.
 */
export function safeEncodeK8sString(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += K8S_SAFE_ALPHANUMS[s.charCodeAt(i) % K8S_SAFE_ALPHANUMS.length]!;
  }
  return out;
}

/**
 * Computes a deterministic 8–10 character Kubernetes `<pod-template-hash>` from a
 * canonical template string using 32-bit FNV-1a + `SafeEncodeString`.
 */
export function computePodTemplateHash(templateKey: string): string {
  let key = templateKey;
  let dec = String(fnv1a32(key));
  while (dec.length < 8) {
    key += ":v";
    dec = String(fnv1a32(key));
  }
  return safeEncodeK8sString(dec);
}

/** Generates a deterministic 5-character suffix from `K8S_SAFE_ALPHANUMS`. */
export function generatePodSuffix(rng: SeededRng, length = 5): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += K8S_SAFE_ALPHANUMS[rng.int(0, K8S_SAFE_ALPHANUMS.length - 1)]!;
  }
  return out;
}

/**
 * Builds a canonical template signature for a Deployment so any Pod template change
 * (`kubectl set resources`, rollbacks, `priorityClassName` patches) produces a new hash.
 */
export function buildDeploymentTemplateKey(workload: WorkloadState, revision: number): string {
  const res = workload.resources;
  return [
    workload.id,
    `rev=${revision}`,
    `cpuReq=${workload.cpuPerReplica}`,
    `memReq=${workload.memoryPerReplicaGiB ?? 0}`,
    `cpuLim=${res?.cpuLimitPerReplica ?? ""}`,
    `memLim=${res?.memoryLimitPerReplicaGiB ?? ""}`,
    `pc=${res?.priorityClassName ?? ""}`,
  ].join("|");
}
