import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../core/contracts";
import { cloudfoundryPlatform } from "../platforms/cloudfoundry";
import { openshiftPlatform } from "../platforms/openshift";
import { OpenShiftSimulation } from "../platforms/openshift/simulation";
import { CLOUDFOUNDRY_UPGRADE_LESSON } from "./cloudfoundry-upgrade";
import { OPENSHIFT_LESSON_TIMING_SETTINGS, OPENSHIFT_UPGRADE_LESSON } from "./openshift-upgrade";

const KUBERNETES_COMING_SOON_LESSON: LessonDefinition = {
  id: "kubernetes-kubeadm-upgrade",
  title: "Kubernetes (kubeadm) Upgrade",
  platformId: "kubernetes",
  summary:
    "Coming soon: upstream kubeadm control-plane and worker node upgrade (kubeadm upgrade apply/node, etcd, kubelet, cordon & drain).",
  available: false,
  scenarios: [
    {
      id: "k8s-happy-path",
      hotkey: "1",
      title: "kubeadm rolling upgrade",
      summary: "Upgrade primary control plane, secondary control planes, then worker nodes.",
    },
  ],
  cluster: {
    fromVersion: "TBD",
    toVersion: "TBD",
    racks: [{ id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 }],
    machines: [],
    groups: [],
    workloads: [],
  },
};

export const LESSONS: LessonDefinition[] = [
  OPENSHIFT_UPGRADE_LESSON,
  CLOUDFOUNDRY_UPGRADE_LESSON,
  KUBERNETES_COMING_SOON_LESSON,
];

const PLATFORM_REGISTRY: Record<Id, PlatformModule> = {
  [openshiftPlatform.id]: openshiftPlatform,
  [cloudfoundryPlatform.id]: cloudfoundryPlatform,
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
