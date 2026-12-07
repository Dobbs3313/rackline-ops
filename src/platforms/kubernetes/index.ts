import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../core/contracts";
import { KUBERNETES_VOCABULARY, KubernetesSimulation } from "./simulation";

export const kubernetesPlatform: PlatformModule = {
  id: "kubernetes",
  name: "Kubernetes (kubeadm)",
  vocabulary: KUBERNETES_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new KubernetesSimulation(lesson, scenarioId, mode, seed);
  },
};

export {
  DEFAULT_KUBERNETES_TIMINGS,
  KUBERNETES_VOCABULARY,
  KubernetesSimulation,
} from "./simulation";
export type { KubernetesSimOptions, KubernetesTimingConfig } from "./simulation";
export { KUBERNETES_CAPTIONS } from "./captions";
export * from "./outputFormatters";
