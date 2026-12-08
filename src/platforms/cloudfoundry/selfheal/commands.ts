import type { NodeState, WorkloadState } from "../../../core/contracts";
import { CF_SELFHEAL_LESSON_CONFIG } from "../../../lessons/cloudfoundry-cell-failure/cluster";
import { formatClockHms, formatUtcTimestamp, type BoshAgentTracker, type BoshProblemType, type BoshTaskRecord, formatRubyUtc, formatUnixDate, formatCfFriendlyDate, formatCfEventTime } from "./boshHm";
import type { AppCrashEventRecord, DiegoPod } from "./diego";

/**
 * Verbatim CLI commands, prompts, task-log lines, HM alerts, and output formatters
 * copied strictly from docs/cloudfoundry-selfheal-facts.md and
 * docs/cloudfoundry-upgrade-facts.md.
 *
 * Rules enforced here:
 * - No real hostnames, IPs, or GUIDs (use `<uuid>`, `<ip>`, `<agent-id>`, `vm-<uuid>`, `cf-<uuid>`).
 * - Never paraphrase missing CLI output: any explanatory line starts with `# `.
 * - Never emit UNCONFIRMED strings as real output.
 */

export const SELFHEAL_SHELL_PROMPT = "admin@ops-manager:~$";

export const SELFHEAL_COMMANDS = {
  boshInstances: `bosh -d ${CF_SELFHEAL_LESSON_CONFIG.deploymentName} instances`,
  boshTasksAll: "bosh tasks --recent --all -d ''",
  boshCck: `bosh -d ${CF_SELFHEAL_LESSON_CONFIG.deploymentName} cck`,
  boshCckAuto: `bosh -d ${CF_SELFHEAL_LESSON_CONFIG.deploymentName} cck --auto`,
  boshUpdateResurrectionOff: "bosh update-resurrection off",
  boshUploadStemcellFix: "bosh upload-stemcell --fix <stemcell>",
  cfApp: (app: string) => `cf app ${app}`,
  cfEvents: (app: string) => `cf events ${app}`,
  cfRestartAppInstance: (app: string, idx: number) => `cf restart-app-instance ${app} ${idx}`,
  cfScale: (app: string, count: number) => `cf scale ${app} -i ${count}`,
} as const;

/** Verbatim `bosh cck` options for `unresponsive_agent` (facts §4). */
export const BOSH_CCK_UNRESPONSIVE_OPTIONS = [
  "1: Skip for now",
  "2: Reboot VM",
  "3: Recreate VM without waiting for processes to start",
  "4: Recreate VM and wait for processes to start",
  "5: Delete VM",
  "6: Delete VM reference (forceful; may need to manually delete VM from the Cloud to avoid IP conflicts)",
] as const;

/** Verbatim `bosh cck` options for `missing_vm` (facts §4). */
export const BOSH_CCK_MISSING_OPTIONS = [
  "1: Skip for now",
  "2: Recreate VM without waiting for processes to start",
  "3: Recreate VM and wait for processes to start",
  "4: Delete VM reference",
] as const;

export const BOSH_CCK_ERRORS = {
  agentRespondingNow: "Agent is responding now, skipping resolution",
  agentStillUnresponsiveAfterReboot: "Agent still unresponsive after reboot",
  deploymentLock:
    "Unable to get deployment lock, maybe a deployment is in progress. Try again later.",
  resurrectorPaused: "Resurrector is paused",
} as const;

/** Verbatim HM alert log line (facts §3). */
export function formatHmAlertLog(
  at: number,
  severity: 1 | 2 | 3 | 4,
  summary: string,
): string {
  return `[ALERT] Alert @ ${formatRubyUtc(at)}, severity ${severity}: ${summary}`;
}

/** Verbatim HM locked deployment log line (facts §3). */
export function formatHmLockedDeploymentSkip(deploymentName: string): string {
  return `Skipping analyzing agents for locked deployment ${deploymentName}`;
}

/** Verbatim `scan and fix` task-log lines (facts §3). */
export function formatTaskScanningLine(taskId: number, at: number, totalVms: number): string {
  return `Task ${taskId} | ${formatClockHms(at)} | Scanning ${totalVms} VMs: Checking VM states (00:00:10)`;
}

export function formatTaskScanSummaryLine(
  ok: number,
  unresponsive: number,
  missing: number,
  unbound = 0,
): string {
  return `${ok} OK, ${unresponsive} unresponsive, ${missing} missing, ${unbound} unbound`;
}

export function formatTaskApplyingResolutionLine(
  agent: BoshAgentTracker,
  problemId: number,
  resolution = "Recreate VM and wait for processes to start",
): string {
  return `Applying problem resolutions: VM for '${agent.agentLabel}' with cloud ID '${agent.vmCidLabel}' is not responding. (unresponsive_agent ${problemId}): ${resolution}`;
}

/** Verbatim failure line (facts §3 & §5) + clearly marked `#` comment (exact vCenter error is UNCONFIRMED). */
export function formatTaskErrorResolvingProblem(problemId: number): string[] {
  return [
    `Error resolving problem '${problemId}': <vsphere-cpi-error>`,
    "# vCenter cannot delete a VM while its ESXi host is unavailable (exact vCenter error varies)",
  ];
}

/** Verbatim `bosh instances` output (facts §4). */
export function formatBoshInstancesOutput(
  nodes: readonly NodeState[],
  agentsByVmId: ReadonlyMap<string, BoshAgentTracker>,
  onlyCellsAndUnhealthy = true,
): string[] {
  const header = "Instance                       Process State       AZ   IPs   Deployment";
  const rows: string[] = [header];
  const deployment = CF_SELFHEAL_LESSON_CONFIG.deploymentName;

  for (const node of nodes) {
    if (node.groupId === "ops_manager" || node.groupId === "bosh_director") continue;
    const agent = agentsByVmId.get(node.id);
    if (!agent) continue;

    const isUnhealthy = !agent.alive || node.lifecycle !== "ready";
    if (onlyCellsAndUnhealthy && node.groupId !== "diego_cell" && !isUnhealthy) {
      continue;
    }

    let processState = "running";
    let ip = "<ip>";
    if (!agent.alive) {
      processState = "unresponsive agent";
      ip = "-";
    } else if (node.lifecycle === "recreating" || node.lifecycle === "starting") {
      processState = "starting";
      ip = "<ip>";
    } else if (node.lifecycle === "stopping") {
      processState = "stopped";
    } else if (node.lifecycle === "failed") {
      processState = "failing";
    }

    const inst = `${agent.groupId}/<uuid> (${agent.index})`.padEnd(30);
    const stateCol = processState.padEnd(19);
    const az = (node.zone ?? "-").padEnd(4);
    const ipCol = ip.padEnd(5);
    rows.push(`${inst} ${stateCol} ${az} ${ipCol} ${deployment}`);
  }

  return rows;
}

/** Verbatim `bosh tasks --recent --all -d ''` table (facts §3). */
export function formatBoshTasksOutput(tasks: readonly BoshTaskRecord[], includeAll = true): string[] {
  const header =
    "ID   State       Started At                     Finished At                    User         Deployment  Description        Result";
  const visible = tasks
    .filter((t) => includeAll || !t.hiddenWithoutAll)
    .slice(-10)
    .reverse();

  if (visible.length === 0) {
    return [header, "# no recent tasks recorded"];
  }

  const rows = visible.map((t) => {
    const id = String(t.id).padEnd(4);
    const state = t.state.padEnd(11);
    const started = formatUnixDate(t.startedAt).padEnd(29);
    const finished = (t.finishedAt !== undefined ? formatUnixDate(t.finishedAt) : "-").padEnd(29);
    const user = t.user.padEnd(12);
    const dep = t.deployment.padEnd(11);
    const desc = t.description.padEnd(18);
    return `${id} ${state} ${started} ${finished} ${user} ${dep} ${desc} ${t.result}`;
  });
  return [header, ...rows];
}

/** Verbatim `bosh cck` problem table (facts §4). */
export function formatBoshCckScanOutput(
  problems: readonly { problemId: number; type: BoshProblemType; agent: BoshAgentTracker }[],
): string[] {
  if (problems.length === 0) {
    return ["#  Type                Description", "0 problems"];
  }
  const lines: string[] = ["#  Type                Description"];
  problems.forEach((p, i) => {
    const desc =
      p.type === "missing_vm"
        ? `VM for '${p.agent.agentLabel}' with cloud ID '${p.agent.vmCidLabel}' missing.`
        : `VM for '${p.agent.agentLabel}' with cloud ID '${p.agent.vmCidLabel}' is not responding.`;
    lines.push(`${i + 1}  ${p.type.padEnd(19)} ${desc}`);
  });
  lines.push(`${problems.length} problems`);
  return lines;
}

/** cf CLI prints a process's memory as `%dM` (megabytes), e.g. 2 GB → "2048M". */
function formatAppMemoryLabel(gb: number): string {
  return `${Math.round(gb * 1024)}M`;
}

/** Verbatim `cf app <app>` output (facts §1 & §2). */
export function formatCfAppOutput(
  workload: WorkloadState,
  pods: readonly DiegoPod[],
  at: number,
): string[] {
  const { orgName, spaceName, cfUser } = CF_SELFHEAL_LESSON_CONFIG;
  const appPods = pods
    .filter((p) => p.workloadId === workload.id && !p.suspect)
    .sort((a, b) => a.instanceIndex - b.instanceIndex);

  // If a pod was marked suspect AND has no replacement yet, show its old row as running until detected.
  const visiblePods =
    appPods.length > 0
      ? appPods
      : pods
          .filter((p) => p.workloadId === workload.id)
          .sort((a, b) => a.instanceIndex - b.instanceIndex);

  const runningCount = visiblePods.filter((p) => p.phase === "running" && !p.suspect).length;
  const memLabel = formatAppMemoryLabel(workload.memoryPerReplicaGiB ?? workload.cpuPerReplica);

  const lines: string[] = [
    `Showing health and status for app ${workload.name} in org ${orgName} / space ${spaceName} as ${cfUser}...`,
    `name:              ${workload.name}`,
    `requested state:   started`,
    `routes:            ${workload.name}.<apps-domain>`,
    `last uploaded:     ${formatCfFriendlyDate(0)}`,
    `stack:             cflinuxfs4`,
    `buildpacks:`,
    `# (buildpack table omitted)`,
    `type:           web`,
    `instances:      ${runningCount}/${workload.replicas}`,
    `memory usage:   ${memLabel}`,
    "     state      since                  cpu    memory     disk   logging   cpu entitlement   details                         ready",
  ];

  for (const p of visiblePods) {
    const cfState =
      p.phase === "pending"
        ? "down"
        : p.phase === "crashed"
          ? "crashed"
          : p.phase === "starting"
            ? "starting"
            : "running";
    const since = formatUtcTimestamp(p.sinceSimSeconds);
    const details =
      cfState === "down"
        ? (p.reason ?? "insufficient resources: memory")
        : cfState === "crashed"
          ? "APP/PROC/WEB: Exited with status 1"
          : "";
    const ready = cfState === "running" ? "true" : "false";
    const idxStr = `#${p.instanceIndex}`.padEnd(4);
    lines.push(
      `${idxStr} ${cfState.padEnd(10)} ${since}   0.0%   ${memLabel.padEnd(10)} -      -         -                 ${details.padEnd(31)} ${ready}`,
    );
  }

  void at;
  return lines;
}

/** Verbatim `cf events <app>` output (facts §1 & §2). */
export function formatCfEventsOutput(
  appName: string,
  crashEvents: readonly AppCrashEventRecord[],
): string[] {
  const header = "time                   event                    actor      description";
  const matching = crashEvents.filter((e) => e.appName === appName).slice(-4);
  if (matching.length === 0) {
    return [header, "# no app events recorded (an unexpected cell loss records no cf events)"];
  }

  const lines = [header];
  for (const ev of matching) {
    const ts = formatCfEventTime(ev.at);
    const desc = `index: ${ev.instanceIndex}, reason: CRASHED, cell_id: <cell-guid>, instance: <instance-guid>, exit_description: ${ev.exitDescription}`;
    lines.push(`${ts}   audit.app.process.crash  web        ${desc}`);
    lines.push(`${ts}   app.crash                ${ev.appName.padEnd(10)} ${desc}`);
  }
  return lines;
}

/** Verbatim `cf restart-app-instance` output (facts §2). */
export function formatCfRestartAppInstanceOutput(appName: string, index: number): string[] {
  const { orgName, spaceName, cfUser } = CF_SELFHEAL_LESSON_CONFIG;
  return [
    `Restarting instance ${index} of process web of app ${appName} in org ${orgName} / space ${spaceName} as ${cfUser}...`,
    "OK",
  ];
}
