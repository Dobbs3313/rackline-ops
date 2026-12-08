import { describe, expect, it } from "vitest";
import type { LessonActivity, LessonCatalogInfo, LessonDefinition } from "../core/contracts";
import { createSimulation, LESSONS } from "./index";

const SIM_SOURCES = import.meta.glob(
  [
    "../core/*.ts",
    "../platforms/**/*.ts",
    "../lessons/**/*.ts",
    "!../core/contracts.ts",
    "!../**/*.test.ts",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

describe("lessons registry and module isolation", () => {
  it("lists Lessons 1–10 as available with verified topologies and versions", () => {
    expect(LESSONS.length).toBeGreaterThanOrEqual(10);

    const openshift = LESSONS.find((l) => l.id === "openshift-upgrade");
    expect(openshift?.available).toBe(true);
    expect(openshift?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(openshift?.cluster.fromVersion).toBe("4.21.0");
    expect(openshift?.cluster.toVersion).toBe("4.22.24");
    expect(openshift?.cluster.groups.map((g) => g.id)).toEqual([
      "master",
      "worker",
      "worker-canary",
    ]);

    const cf = LESSONS.find((l) => l.id === "cloudfoundry-bosh-upgrade");
    expect(cf?.available).toBe(true);
    expect(cf?.platformId).toBe("cloudfoundry");
    expect(cf?.cluster.hosts).toHaveLength(9);

    const k8s = LESSONS.find((l) => l.id === "kubernetes-kubeadm-upgrade");
    expect(k8s).toBeDefined();
    expect(k8s?.available).toBe(true);
    expect(k8s?.platformId).toBe("kubernetes");
    expect(k8s?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(k8s?.cluster.fromVersion).toBe("1.36.7");
    expect(k8s?.cluster.toVersion).toBe("1.37.3");
    expect(k8s?.cluster.machines).toHaveLength(9);

    const dr = LESSONS.find((l) => l.id === "openshift-dr");
    expect(dr).toBeDefined();
    expect(dr?.available).toBe(true);
    expect(dr?.platformId).toBe("openshift-dr");
    expect(dr?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(dr?.cluster.fromVersion).toBe("4.22.24");
    expect(dr?.cluster.toVersion).toBe("4.22.24");
    expect(dr?.cluster.machines).toHaveLength(9);
    expect(dr?.cluster.workloads.some((w) => w.id === "orders-db")).toBe(true);

    const certs = LESSONS.find((l) => l.id === "cloudfoundry-cert-rotation");
    expect(certs).toBeDefined();
    expect(certs?.available).toBe(true);
    expect(certs?.platformId).toBe("cloudfoundry-certs");
    expect(certs?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(certs?.cluster.fromVersion).toBe("11.0.5");
    expect(certs?.cluster.toVersion).toBe("11.0.5");
    expect(certs?.cluster.hosts).toHaveLength(9);
    expect(certs?.cluster.machines).toHaveLength(45);

    const virt = LESSONS.find((l) => l.id === "openshift-virt");
    expect(virt).toBeDefined();
    expect(virt?.available).toBe(true);
    expect(virt?.platformId).toBe("openshift-virt");
    expect(virt?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(virt?.cluster.fromVersion).toBe("4.21.0");
    expect(virt?.cluster.toVersion).toBe("4.22.24");
    expect(virt?.cluster.machines).toHaveLength(9);
    const virtVms = virt?.cluster.workloads.filter((w) => w.vm !== undefined) ?? [];
    expect(virtVms).toHaveLength(14);
    for (const vm of virtVms) {
      expect(vm.replicas).toBe(1);
      expect(vm.name.length).toBeLessThanOrEqual(47);
    }

    const net = LESSONS.find((l) => l.id === "network-maintenance");
    expect(net).toBeDefined();
    expect(net?.available).toBe(true);
    expect(net?.platformId).toBe("openshift-network");
    expect(net?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(net?.cluster.fromVersion).toBe("4.22.24");
    expect(net?.cluster.toVersion).toBe("4.22.24");
    expect(net?.cluster.machines).toHaveLength(9);
    expect(net?.cluster.networkDevices).toHaveLength(13);
    expect(net?.cluster.workloads.every((w) => w.controller !== undefined)).toBe(true);

    const storage = LESSONS.find((l) => l.id === "storage-disk-failure");
    expect(storage).toBeDefined();
    expect(storage?.available).toBe(true);
    expect(storage?.platformId).toBe("openshift-storage");
    expect(storage?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(storage?.cluster.fromVersion).toBe("4.22.24");
    expect(storage?.cluster.toVersion).toBe("4.22.24");
    expect(storage?.cluster.machines).toHaveLength(9);
    expect(storage?.cluster.disks).toHaveLength(12);
    expect(storage?.cluster.networkDevices).toHaveLength(13);
    expect(storage?.catalog?.activity).toBe("storage");

    const cfHeal = LESSONS.find((l) => l.id === "cloudfoundry-cell-failure");
    expect(cfHeal).toBeDefined();
    expect(cfHeal?.available).toBe(true);
    expect(cfHeal?.platformId).toBe("cloudfoundry-selfheal");
    expect(cfHeal?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(cfHeal?.cluster.fromVersion).toBe("11.0.5");
    expect(cfHeal?.cluster.toVersion).toBe("11.0.5");
    expect(cfHeal?.cluster.hosts).toHaveLength(9);
    expect(cfHeal?.cluster.machines).toHaveLength(43);
    expect(cfHeal?.cluster.networkDevices).toHaveLength(13);
    expect(cfHeal?.catalog?.activity).toBe("self-healing");

    const k8sCap = LESSONS.find((l) => l.id === "kubernetes-capacity");
    expect(k8sCap).toBeDefined();
    expect(k8sCap?.available).toBe(true);
    expect(k8sCap?.platformId).toBe("kubernetes-capacity");
    expect(k8sCap?.scenarios.map((s) => s.hotkey)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(k8sCap?.cluster.fromVersion).toBe("1.37.3");
    expect(k8sCap?.cluster.toVersion).toBe("1.37.3");
    expect(k8sCap?.cluster.machines).toHaveLength(10);
    expect(k8sCap?.cluster.machines.find((m) => m.id === "worker-6")?.joined).toBe(false);
    expect(k8sCap?.cluster.networkDevices).toHaveLength(13);
    expect(k8sCap?.catalog?.activity).toBe("operations");
  });

  it("throws clean errors for unknown lessons and scenarios", () => {
    expect(() => createSimulation("missing-lesson", "happy-path", "walkthrough", 1)).toThrow();
    expect(() =>
      createSimulation("openshift-upgrade", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(() =>
      createSimulation("kubernetes-kubeadm-upgrade", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(() =>
      createSimulation("openshift-dr", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(() =>
      createSimulation("cloudfoundry-cert-rotation", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(() =>
      createSimulation("openshift-virt", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(() =>
      createSimulation("network-maintenance", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(() =>
      createSimulation("storage-disk-failure", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(() =>
      createSimulation("cloudfoundry-cell-failure", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(() =>
      createSimulation("kubernetes-capacity", "missing-scenario", "walkthrough", 1),
    ).toThrow();
    expect(
      createSimulation("network-maintenance", "happy-path", "walkthrough", 1).snapshot().network,
    ).toBeDefined();
    expect(
      createSimulation("storage-disk-failure", "one-disk-dies", "walkthrough", 1).snapshot().storage,
    ).toBeDefined();
    const cfHealSnap = createSimulation(
      "cloudfoundry-cell-failure",
      "cell-dies-heals",
      "walkthrough",
      1,
    ).snapshot();
    expect(cfHealSnap.selfHealing).toBeDefined();
    expect(cfHealSnap.hostStates).toHaveLength(9);
    const k8sCapSnap = createSimulation(
      "kubernetes-capacity",
      "pending-idle-cpus",
      "walkthrough",
      1,
    ).snapshot();
    expect(k8sCapSnap.capacity).toBeDefined();
    expect(k8sCapSnap.nodes).toHaveLength(10);
    expect(k8sCapSnap.nodes.find((n) => n.id === "worker-6")?.joined).toBe(false);
  });

  it("keeps simulation directories free of three.js and DOM globals", () => {
    const entries = Object.entries(SIM_SOURCES);
    expect(entries.length).toBeGreaterThan(5);
    for (const [path, src] of entries) {
      expect(src, `${path} should not import three`).not.toMatch(/from\s+["']three["']/);
      expect(src, `${path} should not reference DOM globals`).not.toMatch(
        /\b(document\.|window\.|HTMLElement|DOMParser)\b/,
      );
    }
  });

  it("provides valid catalog metadata for all 10 lessons while keeping catalog optional in the contract", () => {
    const validActivities = new Set<LessonActivity>([
      "upgrade",
      "disaster-recovery",
      "certificates",
      "virtualization",
      "networking",
      "storage",
      "self-healing",
      "operations",
    ]);
    const validLevels = new Set<LessonCatalogInfo["level"]>([
      "Introductory",
      "Intermediate",
      "Advanced",
    ]);
    const validPlatforms = new Set(["OpenShift", "Cloud Foundry", "Kubernetes"]);

    const expectedCatalog: Record<
      string,
      Pick<LessonCatalogInfo, "platform" | "activity" | "level">
    > = {
      "openshift-upgrade": {
        platform: "OpenShift",
        activity: "upgrade",
        level: "Introductory",
      },
      "cloudfoundry-bosh-upgrade": {
        platform: "Cloud Foundry",
        activity: "upgrade",
        level: "Intermediate",
      },
      "kubernetes-kubeadm-upgrade": {
        platform: "Kubernetes",
        activity: "upgrade",
        level: "Intermediate",
      },
      "openshift-dr": {
        platform: "OpenShift",
        activity: "disaster-recovery",
        level: "Advanced",
      },
      "cloudfoundry-cert-rotation": {
        platform: "Cloud Foundry",
        activity: "certificates",
        level: "Advanced",
      },
      "openshift-virt": {
        platform: "OpenShift",
        activity: "virtualization",
        level: "Intermediate",
      },
      "network-maintenance": {
        platform: "OpenShift",
        activity: "networking",
        level: "Intermediate",
      },
      "storage-disk-failure": {
        platform: "OpenShift",
        activity: "storage",
        level: "Intermediate",
      },
      "cloudfoundry-cell-failure": {
        platform: "Cloud Foundry",
        activity: "self-healing",
        level: "Intermediate",
      },
      "kubernetes-capacity": {
        platform: "Kubernetes",
        activity: "operations",
        level: "Intermediate",
      },
    };

    for (const [lessonId, expected] of Object.entries(expectedCatalog)) {
      const lesson = LESSONS.find((l) => l.id === lessonId);
      expect(lesson, `missing lesson ${lessonId}`).toBeDefined();
      const catalog = lesson?.catalog;
      expect(catalog, `missing catalog metadata on ${lessonId}`).toBeDefined();
      if (!catalog) continue;

      expect(validPlatforms.has(catalog.platform)).toBe(true);
      expect(catalog.platform).toBe(expected.platform);
      expect(validActivities.has(catalog.activity)).toBe(true);
      expect(catalog.activity).toBe(expected.activity);
      expect(validLevels.has(catalog.level)).toBe(true);
      expect(catalog.level).toBe(expected.level);

      expect(Number.isInteger(catalog.minutes)).toBe(true);
      expect(catalog.minutes).toBeGreaterThan(0);

      expect(catalog.objectives.length).toBeGreaterThanOrEqual(3);
      expect(catalog.objectives.length).toBeLessThanOrEqual(6);
      for (const objective of catalog.objectives) {
        expect(objective.trim().length).toBeGreaterThan(0);
      }
      expect(new Set(catalog.objectives).size).toBe(catalog.objectives.length);

      expect(catalog.skills.length).toBeGreaterThan(0);
      for (const skill of catalog.skills) {
        expect(skill.trim().length).toBeGreaterThan(0);
      }
      expect(new Set(catalog.skills).size).toBe(catalog.skills.length);
    }

    // Ensure LessonDefinition still allows omitting catalog (for future lessons arriving without it).
    const base = LESSONS[0];
    expect(base).toBeDefined();
    if (!base) return;
    const withoutCatalog: LessonDefinition = {
      id: "future-lesson",
      title: "Future Lesson",
      platformId: base.platformId,
      summary: "Lesson without catalog metadata",
      available: false,
      scenarios: [],
      cluster: base.cluster,
    };
    expect(withoutCatalog.catalog).toBeUndefined();
  });
});
