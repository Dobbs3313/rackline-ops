import type { Caption } from "../../../core/contracts";

/**
 * Plain-language captions and glossary pop-out terms for Lesson 10
 * (When the cluster is full — Kubernetes capacity and scheduling).
 *
 * Rules:
 * - [derived] durations & behaviors always say "about".
 * - No UNCONFIRMED wording quoted as Kubernetes output.
 * - Glossary terms cover: requests, limits, allocatable, QoS class, eviction,
 *   preemption, bootstrap token, HPA, quota.
 */

export const CAPACITY_GLOSSARY = {
  requests: {
    word: "Requests",
    meaning:
      "The minimum CPU and memory a container reserves. The scheduler checks ONLY summed requests against each node's allocatable capacity — never actual live usage.",
  },
  limits: {
    word: "Limits",
    meaning:
      "The ceiling a container is allowed to use. CPU limits throttle; memory limits are enforced by kernel OOM kills, containing a leaky container so neighbors stay safe.",
  },
  allocatable: {
    word: "Allocatable",
    meaning:
      "The CPU and memory on a node available for Pods after subtracting OS and kubelet reservations (here 16 CPU / 128 GiB per worker).",
  },
  qosClass: {
    word: "QoS class",
    meaning:
      "Guaranteed (CPU & memory requests equal limits), Burstable (some request or limit set), or BestEffort (none set). Controls kernel oom_score_adj and predicts eviction order.",
  },
  eviction: {
    word: "Node-pressure eviction",
    meaning:
      "When node memory.available drops below 100Mi, the kubelet marks MemoryPressure True, adds a NoSchedule taint, and evicts Pods using more than they requested first.",
  },
  preemption: {
    word: "Preemption",
    meaning:
      "When a high-priority Pod cannot fit, the scheduler gracefully terminates lower-priority Pods to make room (respecting PDBs best effort only).",
  },
  bootstrapToken: {
    word: "Bootstrap token",
    meaning:
      "A short-lived kubeadm credential (24 h default TTL) used by kubeadm join to verify the API server and bootstrap the kubelet's TLS certificate.",
  },
  hpa: {
    word: "HorizontalPodAutoscaler (HPA)",
    meaning:
      "Reconciles every 15 s, comparing actual CPU usage to CPU requests. It scales Pods up to maxReplicas — it never adds cluster nodes.",
  },
  quota: {
    word: "ResourceQuota & LimitRange",
    meaning:
      "A ResourceQuota caps total requests/limits in a namespace (rejecting Pods on the ReplicaSet); a LimitRange supplies default requests/limits so Pods without them are still admitted.",
  },
} as const;

export const CAPACITY_CAPTIONS = {
  // Scenario 1
  s1Start: (): Caption => ({
    title: "Scaling orders-api before the weekend sale",
    body:
      "The shop team scales orders-api from 3 to 6 replicas, but three new Pods stay Pending. " +
      "Every worker is ~93–96% CPU requested, leaving less than 2 CPU unreserved on any node.",
    term: CAPACITY_GLOSSARY.requests,
  }),
  s1DescribePending: (): Caption => ({
    title: "FailedScheduling: 6 Insufficient cpu",
    body:
      "kubectl describe pod shows 0/9 nodes are available: 3 control-plane nodes have an untolerated taint, " +
      "and all 6 workers report Insufficient cpu. Yet is the hardware actually busy?",
    term: CAPACITY_GLOSSARY.allocatable,
  }),
  s1TopAndDescribe: (): Caption => ({
    title: "Idle CPUs, full reservation books",
    body:
      "kubectl top node shows workers using only ~23–27% CPU, while kubectl describe node worker-3 shows 15500m (96%) requested. " +
      "reports-batch reserves 4 CPU per Pod while actually using ~300m.",
    term: CAPACITY_GLOSSARY.requests,
  }),
  s1PromptFix: (): Caption => ({
    title: "Fix the over-requested workload",
    body:
      "Right-size reports-batch requests to 500m CPU and 2Gi memory so its rollout frees reserved CPU without buying hardware or risking control-plane stability.",
    term: CAPACITY_GLOSSARY.requests,
  }),
  s1TrapUntaintCp: (): Caption => ({
    title: "Control-plane taint removed (risky shortcut)",
    body:
      "Removing the control-plane NoSchedule taint lets orders-api schedule onto cp-0..2, " +
      "but application traffic now shares nodes with etcd and kube-apiserver — recorded as a mistake.",
  }),
  s1TrapDeletePending: (): Caption => ({
    title: "Deleting Pending Pods solves nothing",
    body:
      "The Deployment controller immediately recreates the deleted orders-api Pods, and the scheduler marks them Pending again for the exact same reason.",
  }),
  s1TrapCpuLimits: (): Caption => ({
    title: "CPU limits do not change scheduling",
    body:
      "The scheduler places Pods strictly by requests, never by limits. Adding CPU limits to orders-api leaves all 3 Pods Pending.",
    term: CAPACITY_GLOSSARY.limits,
  }),
  s1Done: (): Caption => ({
    title: "Right-sizing unlocked the cluster",
    body:
      "reports-batch rolled out at 500m / 2Gi, dropping worker CPU requests from ~95% to ~57%. " +
      "All 6 orders-api Pods are Running — no new hardware needed.",
    term: CAPACITY_GLOSSARY.requests,
  }),

  // Scenario 2
  s2Start: (): Caption => ({
    title: "Spare server worker-6 is racked, not joined",
    body:
      "worker-6 sits powered on in Rack C slot 10 with Ubuntu, containerd, and kubeadm 1.37.3 pre-installed, " +
      "but it is not in kubectl get nodes yet. Pending Pods are waiting for its 16 CPU.",
    term: CAPACITY_GLOSSARY.bootstrapToken,
  }),
  s2ExpiredJoin: (): Caption => ({
    title: "Install-day join token expired after 24 hours",
    body:
      "Running the saved install-day kubeadm join command retries discovery for 5 minutes and fails because the 24h bootstrap token expired and was cleaned up.",
    term: CAPACITY_GLOSSARY.bootstrapToken,
  }),
  s2TokenList: (): Caption => ({
    title: "No valid bootstrap tokens on cp-0",
    body:
      "kubeadm token list returns no active tokens — tokencleaner automatically removed the expired install-day token. Create a fresh 24h token and join command.",
    term: CAPACITY_GLOSSARY.bootstrapToken,
  }),
  s2TrapTtlZero: (): Caption => ({
    title: "Never-expiring token created (--ttl 0)",
    body:
      "A --ttl 0 token shows TTL <forever> and lets worker-6 join, but leaves a permanent cluster-join credential behind — recorded as a security mistake.",
    term: CAPACITY_GLOSSARY.bootstrapToken,
  }),
  s2TrapUnsafeSkipCa: (): Caption => ({
    title: "CA verification skipped (security risk)",
    body:
      "Joining with --discovery-token-unsafe-skip-ca-verification succeeds, but worker-6 could not verify the API server's identity against a pinned SHA-256 hash — recorded as a mistake.",
    term: CAPACITY_GLOSSARY.bootstrapToken,
  }),
  s2Joining: (): Caption => ({
    title: "worker-6 joined as NotReady — starting CNI",
    body:
      "kubeadm join succeeded and TLS-bootstrapped the kubelet. worker-6 appears in kubectl get nodes as NotReady until its network plugin (CNI) Pod starts — about 30 seconds.",
    term: CAPACITY_GLOSSARY.bootstrapToken,
  }),
  s2Done: (): Caption => ({
    title: "worker-6 is Ready and running Pods",
    body:
      "Once the CNI agent Pod started, worker-6 became Ready (10 cluster nodes total) and the scheduler immediately placed the waiting Pods onto it.",
  }),

  // Scenario 3
  s3Start: (): Caption => ({
    title: "BestEffort image-resizer is leaking memory",
    body:
      "A buggy image-resizer release has no memory requests or limits (BestEffort QoS). " +
      "Memory usage on worker-2 climbs steadily toward the 100Mi hard eviction threshold.",
    term: CAPACITY_GLOSSARY.qosClass,
  }),
  s3Pressure: (): Caption => ({
    title: "MemoryPressure True — kubelet evicting Pods",
    body:
      "worker-2 dropped below 100Mi available memory, set MemoryPressure True + taint, and evicted image-resizer first (BestEffort, far over its 0 request), then a Burstable neighbor over its request. Guaranteed postgres was never touched!",
    term: CAPACITY_GLOSSARY.eviction,
  }),
  s3Spread: (): Caption => ({
    title: "Without limits, the leaker just moves and strikes again",
    body:
      "The Deployment recreated image-resizer on another worker where the leak resumes. " +
      "Set memory requests and limits (512Mi / 1Gi) so the kernel OOM-kills only the leaky container.",
    term: CAPACITY_GLOSSARY.limits,
  }),
  s3OomContained: (): Caption => ({
    title: "Contained: OOMKilled -> CrashLoopBackOff",
    body:
      "With a 1Gi memory limit, the kernel kills image-resizer inside its own container (Exit Code 137) and kubelet applies exponential back-off (10s, 20s, 40s… up to 300s). Nodes stay calm — now roll back the buggy release and delete Evicted Pod husks.",
    term: CAPACITY_GLOSSARY.limits,
  }),
  s3Done: (): Caption => ({
    title: "Leak contained, rolled back, and cleaned up",
    body:
      "Memory limits isolated the bad release, rollback stopped the OOM kills, Evicted Pods were deleted, " +
      "and worker-2's MemoryPressure condition clears after the 5-minute transition period.",
    term: CAPACITY_GLOSSARY.eviction,
  }),

  // Scenario 4
  s4Start: (): Caption => ({
    title: "Saturday 10:00: payments-api needs 6 replicas on a full cluster",
    body:
      "Checkout load surges and payments-api must scale from 2 to 6, but every worker (including worker-6) is packed with priority 0 Pods. " +
      "Without PriorityClasses, preemption reports No preemption victims found for incoming pod.",
    term: CAPACITY_GLOSSARY.preemption,
  }),
  s4Preempting: (): Caption => ({
    title: "Preemption in action: business-critical displaces batch-low",
    body:
      "payments-api (business-critical, 100000) nominates nodes and preempts reports-batch (batch-low, -10). " +
      "Victims receive about 30 seconds of graceful termination, then recreate as Pending while payments-api runs.",
    term: CAPACITY_GLOSSARY.preemption,
  }),
  s4Done: (): Caption => ({
    title: "Checkout protected by PriorityClasses",
    body:
      "All 6 payments-api Pods are Running while low-priority batch waits safely in Pending — without abusing system-cluster-critical or making everything high priority.",
    term: CAPACITY_GLOSSARY.preemption,
  }),

  // Scenario 5
  s5Start: (): Caption => ({
    title: "ResourceQuota active in reports — new Deployment stuck at 0/2",
    body:
      "After adding reports-quota (8 CPU / 32Gi req, 64Gi mem limit), the reports team applied reports-export without resource specs. " +
      "kubectl apply succeeded, yet kubectl get deploy shows 0/2 ready!",
    term: CAPACITY_GLOSSARY.quota,
  }),
  s5DescribeRs: (): Caption => ({
    title: "Quota errors appear on the ReplicaSet, not kubectl apply",
    body:
      "kubectl describe rs reveals FailedCreate: failed quota: reports-quota: must specify limits.memory, requests.cpu, requests.memory. " +
      "Pair ResourceQuota with a LimitRange so missing values get safe defaults.",
    term: CAPACITY_GLOSSARY.quota,
  }),
  s5Exceeded: (): Caption => ({
    title: "Quota ceiling working as designed",
    body:
      "With the LimitRange active, reports-export is Running. Next, scaling reports-batch to 20 hits exceeded quota (used 8 of 8 CPU). " +
      "That is the quota protecting the rest of the cluster — keep it intact or adjust deliberately with a reason.",
    term: CAPACITY_GLOSSARY.quota,
  }),
  s5Done: (): Caption => ({
    title: "Noisy namespace safely bounded",
    body:
      "ResourceQuota + LimitRange prevent runaway reservations while keeping simple manifests deployable.",
    term: CAPACITY_GLOSSARY.quota,
  }),

  // Scenario 6
  s6Start: (): Caption => ({
    title: "Sale traffic ramps — HPA scales 3 -> 7 -> 10",
    body:
      "web-frontend CPU usage climbs well above its 70% request target. Every 15 s the HPA scales up by at most +100% or +4 Pods: 3 -> 7 -> 10 (TooManyReplicas), while replicas that don't fit stay Pending.",
    term: CAPACITY_GLOSSARY.hpa,
  }),
  s6Ceiling: (): Caption => ({
    title: "HPA adds Pods, never nodes",
    body:
      "web-frontend hit maxReplicas (10) with ScalingLimited True TooManyReplicas and Pending replicas waiting for CPU. " +
      "Make cluster capacity available FIRST, then raise maxReplicas.",
    term: CAPACITY_GLOSSARY.hpa,
  }),
  s6Done: (): Caption => ({
    title: "Capacity and autoscaling aligned",
    body:
      "With capacity freed first and maxReplicas raised to 16, the HPA scheduled additional web-frontend Pods and brought CPU utilization back toward 70%.",
    term: CAPACITY_GLOSSARY.hpa,
  }),

  // Scenario 7
  s7Start: (): Caption => ({
    title: "BMC memory alert on worker-4 — drain needed at 94% requested",
    body:
      "worker-4 needs a DIMM replacement tonight, but the cluster has no N+1 spare headroom. " +
      "Draining worker-4 evicts its first web-frontend Pod into Pending, exhausting the PDB (minAvailable: 2).",
    term: CAPACITY_GLOSSARY.allocatable,
  }),
  s7Stalled: (): Caption => ({
    title: "Drain stalled on web-frontend PDB",
    body:
      "kubectl drain retries every 5 seconds with Cannot evict pod as it would violate the pod's disruption budget. " +
      "Make room in the cluster first (scale down reports-batch or join worker-6) so the Pending replacement starts.",
    term: CAPACITY_GLOSSARY.eviction,
  }),
  s7Done: (): Caption => ({
    title: "DIMM replaced and worker-4 uncordoned with zero outage",
    body:
      "Making N+1 headroom allowed the Pending web-frontend replacement to start, unblocked the PDB drain, completed the DIMM swap, and returned worker-4 to Ready.",
  }),

  // Scenario 8
  s8Start: (): Caption => ({
    title: "Challenge — the sale weekend begins",
    body:
      "Keep checkout (payments-api and web-frontend) healthy through an entire sale weekend: " +
      "right-size over-requested batch, join worker-6 with a fresh token, handle the HPA ceiling, contain a memory leak, and protect payments with priority.",
    term: CAPACITY_GLOSSARY.requests,
  }),
  s8Done: (): Caption => ({
    title: "Sale weekend survived!",
    body:
      "Checkout stayed online through traffic spikes, node expansion, a memory leak, and peak payments load. Review your score and capacity debrief.",
  }),
} as const;
