import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../core/contracts";
import { openshiftPlatform } from "../platforms/openshift";
import { OpenShiftSimulation } from "../platforms/openshift/simulation";
import { OPENSHIFT_LESSON_TIMING_SETTINGS, OPENSHIFT_UPGRADE_LESSON } from "./openshift-upgrade";

const CLOUDFOUNDRY_COMING_SOON_LESSON: LessonDefinition = {
  id: "cloudfoundry-bosh-upgrade",
  title: "Cloud Foundry (BOSH) Upgrade",
  platformId: "cloudfoundry",
  summary:
    "Coming soon: BOSH director deployment upgrade with canary instances, max_in_flight rollouts, stemcell updates, and Diego cell evacuation.",
  available: false,
  scenarios: [
    {
      id: "cf-happy-path",
      hotkey: "1",
      title: "BOSH rolling upgrade",
      summary: "Canary validation followed by Diego cell evacuation and stemcell recreation.",
    },
  ],
  cluster: {
    fromVersion: "cf-40.0",
    toVersion: "cf-41.2",
    racks: [{ id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 }],
    machines: [],
    groups: [],
    workloads: [],
  },
};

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
    fromVersion: "1.34.0",
    toVersion: "1.35.1",
    racks: [{ id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42 }],
    machines: [],
    groups: [],
    workloads: [],
  },
};

export const LESSONS: LessonDefinition[] = [
  OPENSHIFT_UPGRADE_LESSON,
  CLOUDFOUNDRY_COMING_SOON_LESSON,
  KUBERNETES_COMING_SOON_LESSON,
];

const PLATFORM_REGISTRY: Record<Id, PlatformModule> = {
  [openshiftPlatform.id]: openshiftPlatform,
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
