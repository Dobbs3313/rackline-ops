import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../core/contracts";
import { OPENSHIFT_DR_VOCABULARY, OpenShiftDrSimulation } from "./simulation";

export const openshiftDrPlatform: PlatformModule = {
  id: "openshift-dr",
  name: "OpenShift",
  vocabulary: OPENSHIFT_DR_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new OpenShiftDrSimulation(lesson, scenarioId, mode, seed);
  },
};

export {
  DEFAULT_OPENSHIFT_DR_TIMINGS,
  OPENSHIFT_DR_VOCABULARY,
  OpenShiftDrSimulation,
} from "./simulation";
export type { OpenShiftDrSimOptions, OpenShiftDrTimingConfig } from "./simulation";
export { DR_CAPTIONS } from "./captions";
export * from "./outputFormatters";
