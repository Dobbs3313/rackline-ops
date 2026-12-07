import { describe, expect, it } from "vitest";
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
  it("lists Lesson 1 as available and future platforms as coming soon", () => {
    expect(LESSONS.length).toBeGreaterThanOrEqual(3);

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

    const comingSoon = LESSONS.filter((l) => !l.available);
    const k8s = comingSoon.find((l) => l.platformId === "kubernetes");
    expect(k8s).toBeDefined();
    expect(k8s?.cluster.fromVersion).toBe("TBD");
    expect(k8s?.cluster.toVersion).toBe("TBD");
    expect(k8s?.cluster.machines).toEqual([]);
  });

  it("throws clean errors for unknown or unavailable lessons and scenarios", () => {
    expect(() => createSimulation("missing-lesson", "happy-path", "walkthrough", 1)).toThrow();
    expect(() =>
      createSimulation("kubernetes-kubeadm-upgrade", "k8s-happy-path", "walkthrough", 1),
    ).toThrow(/coming soon/i);
    expect(() =>
      createSimulation("openshift-upgrade", "missing-scenario", "walkthrough", 1),
    ).toThrow();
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
});
