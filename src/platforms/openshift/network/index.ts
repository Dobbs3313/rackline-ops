import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../../core/contracts";
import { OPENSHIFT_NETWORK_VOCABULARY, OpenShiftNetworkSimulation } from "./simulation";

export const openshiftNetworkPlatform: PlatformModule = {
  id: "openshift-network",
  name: "OpenShift",
  vocabulary: OPENSHIFT_NETWORK_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new OpenShiftNetworkSimulation(lesson, scenarioId, mode, seed);
  },
};

export {
  DEFAULT_NETWORK_TIMINGS,
  OPENSHIFT_NETWORK_VOCABULARY,
  OpenShiftNetworkSimulation,
} from "./simulation";
export type { NetworkMaintenanceTimingConfig, OpenShiftNetworkSimOptions } from "./simulation";
export * from "./alerts";
export * from "./captions";
export * from "./latencyProfiles";
export * from "./outputFormatters";
