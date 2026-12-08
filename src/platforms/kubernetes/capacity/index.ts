import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../../core/contracts";
import {
  KUBERNETES_CAPACITY_VOCABULARY,
  KubernetesCapacitySimulation,
} from "./simulation";

export const kubernetesCapacityPlatform: PlatformModule = {
  id: "kubernetes-capacity",
  name: "Kubernetes (kubeadm)",
  vocabulary: KUBERNETES_CAPACITY_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new KubernetesCapacitySimulation(lesson, scenarioId, mode, seed);
  },
};

export {
  KUBERNETES_CAPACITY_VOCABULARY,
  KubernetesCapacitySimulation,
} from "./simulation";
export * from "./scheduler";
export * from "./memory";
export * from "./quota";
export * from "./hpa";
export * from "./kubeadmJoin";
export * from "./formatters";
export * from "./podNames";
export * from "./captions";
export * from "./types";
