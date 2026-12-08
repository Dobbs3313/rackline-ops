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
  it("lists Lessons 1–7 as available with verified topologies and versions", () => {
    expect(LESSONS.length).toBeGreaterThanOrEqual(7);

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
    expect(
      createSimulation("network-maintenance", "happy-path", "walkthrough", 1).snapshot().network,
    ).toBeDefined();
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
