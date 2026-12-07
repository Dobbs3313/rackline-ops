import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../core/contracts";
import { OpenShiftSimulation, OPENSHIFT_VOCABULARY } from "./simulation";

export const openshiftPlatform: PlatformModule = {
  id: "openshift",
  name: "OpenShift",
  vocabulary: OPENSHIFT_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new OpenShiftSimulation(lesson, scenarioId, mode, seed);
  },
};

export { OpenShiftSimulation, DEFAULT_OPENSHIFT_TIMINGS, OPENSHIFT_VOCABULARY } from "./simulation";
export type { OpenShiftSimOptions, OpenShiftTimingConfig } from "./simulation";
export { OPENSHIFT_OPERATOR_SPECS, OPERATOR_RUNLEVELS } from "./operators";
export { OPENSHIFT_CAPTIONS } from "./captions";
