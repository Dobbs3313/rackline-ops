import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../../core/contracts";
import { OPENSHIFT_STORAGE_VOCABULARY, OpenShiftStorageSimulation } from "./simulation";

export const openshiftStoragePlatform: PlatformModule = {
  id: "openshift-storage",
  name: "OpenShift Data Foundation",
  vocabulary: OPENSHIFT_STORAGE_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new OpenShiftStorageSimulation(lesson, scenarioId, mode, seed);
  },
};

export {
  OPENSHIFT_STORAGE_VOCABULARY,
  OpenShiftStorageSimulation,
} from "./simulation";
export * from "./alerts";
export * from "./captions";
export * from "./outputFormatters";
export * from "./rookPdb";
