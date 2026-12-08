import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../../core/contracts";
import { CF_SELFHEAL_VOCABULARY, CloudFoundrySelfHealSimulation } from "./simulation";

export const cloudfoundrySelfHealPlatform: PlatformModule = {
  id: "cloudfoundry-selfheal",
  name: "Cloud Foundry",
  vocabulary: CF_SELFHEAL_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new CloudFoundrySelfHealSimulation(lesson, scenarioId, mode, seed);
  },
};

export { CF_SELFHEAL_VOCABULARY, CloudFoundrySelfHealSimulation } from "./simulation";
export type { CfSelfHealSimOptions } from "./simulation";
export {
  cloneSelfHealPods,
  computeCrashBackoffSeconds,
  DiegoSelfHealEngine,
  instanceMemoryGiB,
  recomputeDiegoClusterState,
} from "./diego";
export type {
  AppCrashEventRecord,
  DiegoCallbacks,
  DiegoCellPresence,
  DiegoMetrics,
  DiegoPod,
} from "./diego";
export {
  BoshHealthMonitorEngine,
  formatClockHms,
  formatUtcTimestamp,
} from "./boshHm";
export type {
  BoshAgentTracker,
  BoshHmCallbacks,
  BoshProblemType,
  BoshTaskRecord,
} from "./boshHm";
export {
  BOSH_CCK_ERRORS,
  BOSH_CCK_MISSING_OPTIONS,
  BOSH_CCK_UNRESPONSIVE_OPTIONS,
  formatBoshCckScanOutput,
  formatBoshInstancesOutput,
  formatBoshTasksOutput,
  formatCfAppOutput,
  formatCfEventsOutput,
  formatCfRestartAppInstanceOutput,
  formatHmAlertLog,
  formatHmLockedDeploymentSkip,
  formatTaskApplyingResolutionLine,
  formatTaskErrorResolvingProblem,
  formatTaskScanningLine,
  formatTaskScanSummaryLine,
  SELFHEAL_COMMANDS,
  SELFHEAL_SHELL_PROMPT,
} from "./commands";
export { CF_SELFHEAL_CAPTIONS } from "./captions";
