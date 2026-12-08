import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../core/contracts";
import { cloudfoundryPlatform } from "../platforms/cloudfoundry";
import { cloudfoundryCertsPlatform } from "../platforms/cloudfoundry/certs";
import { cloudfoundrySelfHealPlatform } from "../platforms/cloudfoundry/selfheal";
import { kubernetesPlatform } from "../platforms/kubernetes";
import { kubernetesCapacityPlatform } from "../platforms/kubernetes/capacity";
import { openshiftPlatform } from "../platforms/openshift";
import { openshiftNetworkPlatform } from "../platforms/openshift/network";
import { openshiftStoragePlatform } from "../platforms/openshift/storage";
import { openshiftVirtPlatform } from "../platforms/openshift/virt";
import { openshiftDrPlatform } from "../platforms/openshift-dr";
import { OpenShiftSimulation } from "../platforms/openshift/simulation";
import { CERT_ROTATION_LESSON } from "./cert-rotation";
import { CLOUDFOUNDRY_CELL_FAILURE_LESSON } from "./cloudfoundry-cell-failure";
import { CLOUDFOUNDRY_UPGRADE_LESSON } from "./cloudfoundry-upgrade";
import { KUBERNETES_CAPACITY_LESSON } from "./kubernetes-capacity";
import { KUBERNETES_UPGRADE_LESSON } from "./kubernetes-upgrade";
import { NETWORK_MAINTENANCE_LESSON } from "./network-maintenance";
import { OPENSHIFT_DR_LESSON } from "./openshift-dr";
import { OPENSHIFT_UPGRADE_LESSON, OPENSHIFT_LESSON_TIMING_SETTINGS } from "./openshift-upgrade";
import { OPENSHIFT_VIRT_LESSON } from "./openshift-virt";
import { STORAGE_DISK_FAILURE_LESSON } from "./storage-disk-failure";

export const LESSONS: LessonDefinition[] = [
  OPENSHIFT_UPGRADE_LESSON,
  CLOUDFOUNDRY_UPGRADE_LESSON,
  KUBERNETES_UPGRADE_LESSON,
  OPENSHIFT_DR_LESSON,
  CERT_ROTATION_LESSON,
  OPENSHIFT_VIRT_LESSON,
  NETWORK_MAINTENANCE_LESSON,
  STORAGE_DISK_FAILURE_LESSON,
  CLOUDFOUNDRY_CELL_FAILURE_LESSON,
  KUBERNETES_CAPACITY_LESSON,
];

const PLATFORM_REGISTRY: Record<Id, PlatformModule> = {
  [openshiftPlatform.id]: openshiftPlatform,
  [openshiftNetworkPlatform.id]: openshiftNetworkPlatform,
  [openshiftStoragePlatform.id]: openshiftStoragePlatform,
  [openshiftVirtPlatform.id]: openshiftVirtPlatform,
  [cloudfoundryPlatform.id]: cloudfoundryPlatform,
  [cloudfoundryCertsPlatform.id]: cloudfoundryCertsPlatform,
  [cloudfoundrySelfHealPlatform.id]: cloudfoundrySelfHealPlatform,
  [kubernetesPlatform.id]: kubernetesPlatform,
  [kubernetesCapacityPlatform.id]: kubernetesCapacityPlatform,
  [openshiftDrPlatform.id]: openshiftDrPlatform,
};

export function createSimulation(
  lessonId: Id,
  scenarioId: Id,
  mode: Mode,
  seed: number,
): Simulation {
  const lesson = LESSONS.find((l) => l.id === lessonId);
  if (!lesson) {
    throw new Error(`Unknown lesson "${lessonId}".`);
  }
  if (!lesson.available) {
    throw new Error(`Lesson "${lesson.title}" is not yet available (coming soon).`);
  }

  const scenarioExists = lesson.scenarios.some((s) => s.id === scenarioId);
  if (!scenarioExists) {
    throw new Error(`Unknown scenario "${scenarioId}" for lesson "${lessonId}".`);
  }

  if (lesson.platformId === "openshift") {
    return new OpenShiftSimulation(lesson, scenarioId, mode, seed, {
      timings: {
        postSeconds: OPENSHIFT_LESSON_TIMING_SETTINGS.bareMetalPostSeconds,
      },
    });
  }

  const platform = PLATFORM_REGISTRY[lesson.platformId];
  if (!platform) {
    throw new Error(`No platform module registered for "${lesson.platformId}".`);
  }

  return platform.createSimulation(lesson, scenarioId, mode, seed);
}
