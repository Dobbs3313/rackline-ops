import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../../core/contracts";
import { OPENSHIFT_VOCABULARY } from "../simulation";
import { OpenShiftVirtSimulation } from "./simulation";

export const openshiftVirtPlatform: PlatformModule = {
  id: "openshift-virt",
  name: "OpenShift Virtualization",
  vocabulary: {
    ...OPENSHIFT_VOCABULARY,
    operation: "Upgrade",
  },
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new OpenShiftVirtSimulation(lesson, scenarioId, mode, seed);
  },
};

export { OpenShiftVirtSimulation } from "./simulation";
export type { OpenShiftVirtSimOptions } from "./simulation";
export {
  buildVmimName,
  computeCompletionTimeoutSeconds,
  computeScaledDecimalGB,
  MigrationController,
} from "./migrations";
export type { MigrationConfig, VmimPhase } from "./migrations";
export * from "./outputFormatters";
export { VIRT_CAPTIONS } from "./captions";
