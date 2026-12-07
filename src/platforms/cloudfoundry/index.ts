import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../core/contracts";
import { CloudFoundrySimulation, CLOUDFOUNDRY_VOCABULARY } from "./simulation";

export const cloudfoundryPlatform: PlatformModule = {
  id: "cloudfoundry",
  name: "Cloud Foundry",
  vocabulary: CLOUDFOUNDRY_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new CloudFoundrySimulation(lesson, scenarioId, mode, seed);
  },
};

export {
  CloudFoundrySimulation,
  CLOUDFOUNDRY_VOCABULARY,
  DEFAULT_CLOUDFOUNDRY_TIMINGS,
} from "./simulation";
export type { CloudFoundrySimOptions, CloudFoundryTimingConfig } from "./simulation";
export { BoshDeployEngine, computeMaxInFlightForAz } from "./boshDeploy";
export type {
  BoshDeployCallbacks,
  BoshDeployGroupSpec,
  BoshDeployTimings,
  BoshGroupRuntimeState,
} from "./boshDeploy";
export { CLOUDFOUNDRY_CAPTIONS } from "./captions";
