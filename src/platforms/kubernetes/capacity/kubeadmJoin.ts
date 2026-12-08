import type { JoinTokenInfo } from "../../../core/contracts";
import type { SeededRng } from "../../../core/rng";
import { KUBERNETES_CAPACITY_API_ENDPOINT } from "../../../lessons/kubernetes-capacity/cluster";
import type { InternalJoinToken } from "./types";

/**
 * kubeadm bootstrap tokens and worker join output builders.
 *
 * Strictly grounded in docs/kubernetes-capacity-facts.md §3:
 * - Default token TTL = 24 h; `--ttl 0` never expires (`<forever>`, security trap).
 * - Token shape `[a-z0-9]{6}.[a-z0-9]{16}`, hash `sha256:<64 hex chars>`.
 * - API endpoint `api.cluster.example:6443` (reserved example domain).
 * - Expired token prints `[preflight] Running pre-flight checks`, waits 5m (`DiscoveryTimeout`),
 *   then prints exact error + stack-trace hint.
 * - Success prints exact v1.37.3 block from `cmd/kubeadm/app/cmd/join.go` & phases.
 */

const TOKEN_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const HEX_CHARS = "0123456789abcdef";

/** Deterministic CA cert hash for the lesson cluster (64 hex chars, no real cert data). */
export const CLUSTER_CA_CERT_HASH =
  "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

/** Install-day bootstrap token that expired months before the lesson starts. */
export function createExpiredInstallToken(): InternalJoinToken {
  return {
    id: "a7x9k2",
    secret: "m4p8q1r6t3v9w2y5",
    fullToken: "a7x9k2.m4p8q1r6t3v9w2y5",
    caCertHash: CLUSTER_CA_CERT_HASH,
    expiresAtSimSeconds: -86400 * 120,
    createdAtSimSeconds: -86400 * 121,
    expired: true,
  };
}

/** Generates a deterministic bootstrap token matching `[a-z0-9]{6}.[a-z0-9]{16}`. */
export function createBootstrapToken(params: {
  rng: SeededRng;
  simSeconds: number;
  ttlSeconds: number | null; // null for --ttl 0 (never expires)
}): InternalJoinToken {
  const { rng, simSeconds, ttlSeconds } = params;
  let id = "";
  for (let i = 0; i < 6; i++) {
    id += TOKEN_CHARS[rng.int(0, TOKEN_CHARS.length - 1)]!;
  }
  let secret = "";
  for (let i = 0; i < 16; i++) {
    secret += TOKEN_CHARS[rng.int(0, TOKEN_CHARS.length - 1)]!;
  }
  return {
    id,
    secret,
    fullToken: `${id}.${secret}`,
    caCertHash: CLUSTER_CA_CERT_HASH,
    expiresAtSimSeconds: ttlSeconds === null ? null : simSeconds + ttlSeconds,
    createdAtSimSeconds: simSeconds,
    expired: false,
  };
}

/** Formats the deterministic 64-hex hash helper if ever needed dynamically. */
export function generateSyntheticSha256(rng: SeededRng): string {
  let hex = "";
  for (let i = 0; i < 64; i++) {
    hex += HEX_CHARS[rng.int(0, HEX_CHARS.length - 1)]!;
  }
  return `sha256:${hex}`;
}

/** Marks any tokens past their `expiresAtSimSeconds` as expired. */
export function updateTokenExpirations(
  tokens: readonly InternalJoinToken[],
  simSeconds: number,
): void {
  for (const t of tokens) {
    if (t.expiresAtSimSeconds !== null && simSeconds >= t.expiresAtSimSeconds) {
      t.expired = true;
    }
  }
}

/** Converts internal join tokens to `JoinTokenInfo[]` for `snapshot.capacity.joinTokens`. */
export function toJoinTokenInfos(tokens: readonly InternalJoinToken[]): JoinTokenInfo[] {
  return tokens.map((t) => ({
    id: t.id,
    expiresAtSimSeconds: t.expiresAtSimSeconds,
    expired: t.expired,
  }));
}

/** Exact output of `kubeadm token create --print-join-command` (facts §3, one-line game form). */
export function formatPrintJoinCommand(token: InternalJoinToken): string {
  return `kubeadm join ${KUBERNETES_CAPACITY_API_ENDPOINT} --token ${token.fullToken} --discovery-token-ca-cert-hash ${token.caCertHash}`;
}

/** Exact command run on worker-6 with CA verification skipped (security trap). */
export function formatUnsafeJoinCommand(token: InternalJoinToken): string {
  return `sudo kubeadm join ${KUBERNETES_CAPACITY_API_ENDPOINT} --token ${token.fullToken} --discovery-token-unsafe-skip-ca-verification`;
}

/** Exact error lines printed when `kubeadm join` fails after 5-minute discovery timeout (facts §3). */
export function formatExpiredTokenJoinError(tokenId: string): string[] {
  return [
    `error execution phase preflight: couldn't validate the identity of the API Server: could not find a JWS signature in the cluster-info ConfigMap for token ID "${tokenId}"`,
    "To see the stack trace of this error execute with --v=5 or higher",
  ];
}

/**
 * Exact successful worker join output block from kubeadm v1.37.3 source (facts §3).
 * Uses the code's closing sentence (not the outdated docs line).
 */
export function formatSuccessfulWorkerJoinOutput(healthyAfterDuration = "1.002345678s"): string[] {
  return [
    "[preflight] Running pre-flight checks",
    '[preflight] Reading configuration from the "kubeadm-config" ConfigMap in namespace "kube-system"...',
    "[preflight] Use 'kubeadm init phase upload-config kubeadm --config your-config-file' to re-upload it.",
    '[kubelet-start] Writing kubelet configuration to file "/var/lib/kubelet/instance-config.yaml"',
    '[kubelet-start] Writing kubelet configuration to file "/var/lib/kubelet/config.yaml"',
    '[kubelet-start] Writing kubelet environment file with flags to file "/var/lib/kubelet/kubeadm-flags.env"',
    "[kubelet-start] Starting the kubelet",
    "[kubelet-check] Waiting for a healthy kubelet at http://127.0.0.1:10248/healthz. This can take up to 4m0s",
    `[kubelet-check] The kubelet is healthy after ${healthyAfterDuration}`,
    "[kubelet-start] Waiting for the kubelet to perform the TLS Bootstrap",
    "",
    "This node has joined the cluster:",
    "* Certificate signing request was sent to apiserver and a response was received.",
    "* The Kubelet was informed of the new secure connection details.",
    "",
    "Run 'kubectl get nodes' on the control-plane to see this node join the cluster.",
  ];
}
