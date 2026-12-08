# Lesson 10 review fixes (from Claude's review of agy/capacity at 1f1e49e)

Work in the same worktree and branch (`.worktrees/capacity`, `agy/capacity`); same rules as
`agent-briefs/capacity-swarm.md`. The facts file now has a new **§11 "Output details verified during the review"** —
read it first; it is the source of truth for every item below.

The review dumped every terminal line all 16 runs can print (walkthrough + challenge, correct and trap paths).
Simulation behavior, scenarios, scoring, the scene and the UI are good. These output lines are not real kubectl /
kubelet output yet:

1. **Event tables.** Every events table uses the real header `Type  Reason  Age  From  Message` with its dashes row,
   and every row has an Age (from the sim clock, `HumanDuration` format in §11) and a From. Remove the invented
   `Type Reason From Message` and `Type Reason Message` headers. From values: `default-scheduler`, `kubelet`,
   `replicaset-controller` (FailedCreate — now verified), `horizontal-pod-autoscaler` (SuccessfulRescale). The
   kubelet `BackOff` message gets the field-path prefix: `spec.containers{resizer}: Back-off restarting failed container resizer in pod …`.
2. **Pod names.** In all terminal output (get pods, top pod, describe node's Pod table, describe pod, events, drain
   errors, quota errors, Scheduled / Preempted / Evicted events), Deployment Pods are named
   `<deployment>-<pod-template-hash>-<5 chars>`, with a new hash after the template changes (`kubectl set resources`,
   rollbacks). DaemonSet Pods `<daemonset>-<5 chars>`; StatefulSet Pods keep `<name>-<ordinal>`. Characters from
   `bcdfghjklmnpqrstvwxz2456789`; derive them deterministically from the seed so runs are repeatable. Use the same
   display name wherever the scene or the Capacity panel shows a Pod name.
3. **RESTARTS** in `kubectl get pods`: `<n> (<age> ago)` once a container has restarted (e.g. `1 (20s ago)`).
4. **`kubectl get nodes`** has an `AGE` column (`NAME STATUS ROLES AGE VERSION`). Fix the shared
   `formatKubectlGetNodesOutput` in `src/platforms/kubernetes/outputFormatters.ts`; this also fixes lesson 3.
   Lesson 3 prints `kubectl get nodes -o wide` with made-up columns (`src/platforms/kubernetes/simulation.ts`
   ~line 1396): change it to `kubectl get nodes` plus a `#` comment naming the OS image and container runtime. Apart
   from these get-nodes lines, lesson 3's output must not change.
5. **`kubectl describe node` Conditions:** add the dashes row and print real `RFC1123Z` timestamps (fixed lesson
   date + sim time, e.g. `Sat, 05 Dec 2026 09:14:05 +0000`) instead of `-`.
6. **Eviction message:** never `available: 0Ki` (a zero quantity prints `0`, and the kubelet acts just under the
   threshold): use an observed value just under 100Mi, e.g. `available: 87432Ki`. Keep the leaking container's
   usage consistent with worker-2's memory at that moment (and `kubectl top node` around then should show it near
   full).
7. **`kubectl describe hpa`:** follow §11 (`Namespace:`, `CreationTimestamp:`, the `Metrics:` lines, then the rest as
   now).
8. **Alerts:** rename `DrainBlockedByPDB` → `Drain blocked by a PodDisruptionBudget` and `BMCCorrectableMemoryError`
   → `BMC: correctable memory errors on worker-4` (plain words; §11). `MemoryPressure` stays.
9. **Verifier:** have the facts verifier check **every** non-`#` terminal line the lesson can print (dump them from all
   scenarios, both modes, correct and trap choices), not only strings the facts file lists. Each must match a facts
   template; anything else becomes a `#` comment.

Done means: typecheck, tests, build and `check:offline` pass; lessons 1, 2 and 4–9 behave and print exactly as
before; lesson 3 differs only in its `kubectl get nodes` lines; update `PROGRESS-capacity.md` with a short
"Review fixes" section; commit on `agy/capacity`; then post `[done]` and stop.
