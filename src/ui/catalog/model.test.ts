import { describe, expect, it } from "vitest";
import type { LessonDefinition } from "../../core/contracts";
import {
  createEmptyFilters,
  filterLessons,
  findStarterLesson,
  formatLessonMeta,
  formatPlatformFallback,
  getPlatformChipOptions,
  hasActiveFilters,
  resolveLessonCatalog,
} from "./model";

function makeLesson(overrides: Partial<LessonDefinition> = {}): LessonDefinition {
  return {
    id: "sample-lesson",
    title: "Sample Lesson",
    platformId: "openshift",
    summary: "Operate a cluster cleanly.",
    available: true,
    scenarios: [
      { id: "s1", hotkey: "1", title: "Happy path", summary: "Runs smoothly" },
      { id: "s2", hotkey: "2", title: "Failure drill", summary: "Recovers cleanly" },
    ],
    cluster: {
      fromVersion: "1.0",
      toVersion: "1.1",
      racks: [],
      machines: [],
      groups: [],
      workloads: [],
    },
    ...overrides,
  };
}

describe("catalog model", () => {
  it("formats platform fallbacks cleanly when catalog data is missing", () => {
    expect(formatPlatformFallback("openshift")).toBe("OpenShift");
    expect(formatPlatformFallback("openshift-dr")).toBe("OpenShift");
    expect(formatPlatformFallback("openshift-virt")).toBe("OpenShift");
    expect(formatPlatformFallback("cloudfoundry")).toBe("Cloud Foundry");
    expect(formatPlatformFallback("cloudfoundry-certs")).toBe("Cloud Foundry");
    expect(formatPlatformFallback("kubernetes")).toBe("Kubernetes");
    expect(formatPlatformFallback("nomad-cluster")).toBe("Nomad Cluster");
  });

  it("resolves catalog fields with graceful fallbacks when lesson.catalog is omitted", () => {
    const bareLesson = makeLesson({
      id: "network-maintenance",
      platformId: "openshift",
      catalog: undefined,
    });
    const resolved = resolveLessonCatalog(bareLesson);
    expect(resolved.platform).toBe("OpenShift");
    expect(resolved.activity).toBe("operations");
    expect(resolved.activityLabel).toBe("Operations");
    expect(resolved.level).toBeNull();
    expect(resolved.minutes).toBeNull();
    expect(resolved.objectives).toEqual([]);
    expect(resolved.skills).toEqual([]);
    expect(formatLessonMeta(bareLesson, resolved)).toBe("2 scenarios · Walkthrough + Challenge");
  });

  it("formats meta row with minutes, singular/plural scenarios, and Coming soon for unavailable lessons", () => {
    const withCatalog = makeLesson({
      scenarios: [{ id: "only", hotkey: "1", title: "Only", summary: "Single" }],
      catalog: {
        platform: "Kubernetes",
        activity: "upgrade",
        level: "Intermediate",
        minutes: 15,
        objectives: ["Upgrade control plane"],
        skills: ["kubeadm"],
      },
    });
    expect(formatLessonMeta(withCatalog)).toBe("~15 min · 1 scenario · Walkthrough + Challenge");

    const unavailable = makeLesson({ available: false });
    expect(formatLessonMeta(unavailable)).toBe("Coming soon");
  });

  it("filters lessons by search query, platform, activity, and level", () => {
    const lessons = [
      makeLesson({
        id: "ocp-up",
        title: "OpenShift Upgrade",
        platformId: "openshift",
        summary: "Bare-metal cluster upgrade.",
        catalog: {
          platform: "OpenShift",
          activity: "upgrade",
          level: "Introductory",
          minutes: 8,
          objectives: [],
          skills: ["ClusterOperators", "Drains"],
        },
      }),
      makeLesson({
        id: "cf-certs",
        title: "Certificate Rotation",
        platformId: "cloudfoundry-certs",
        summary: "Rotate root CAs and leaf certificates.",
        catalog: {
          platform: "Cloud Foundry",
          activity: "certificates",
          level: "Advanced",
          minutes: 3,
          objectives: [],
          skills: ["Maestro", "Root CA rotation"],
        },
      }),
      makeLesson({
        id: "net-maint",
        title: "Switch Maintenance",
        platformId: "openshift",
        summary: "Upgrade leaf switches.",
        catalog: undefined,
      }),
    ];

    expect(hasActiveFilters(createEmptyFilters())).toBe(false);
    expect(filterLessons(lessons, createEmptyFilters())).toHaveLength(3);

    // Search matches skills case-insensitively
    const bySkill = filterLessons(lessons, { ...createEmptyFilters(), query: "maestro" });
    expect(bySkill.map((l) => l.id)).toEqual(["cf-certs"]);

    // Platform filter includes fallback lessons whose platformId resolves to OpenShift
    const byPlatform = filterLessons(lessons, { ...createEmptyFilters(), platform: "OpenShift" });
    expect(byPlatform.map((l) => l.id)).toEqual(["ocp-up", "net-maint"]);

    // Activity + Level narrow further
    const byActAndLevel = filterLessons(lessons, {
      ...createEmptyFilters(),
      activity: "certificates",
      level: "Advanced",
    });
    expect(byActAndLevel.map((l) => l.id)).toEqual(["cf-certs"]);

    // Extra platform names are appended to default chip options
    const extraPlatforms = getPlatformChipOptions([
      ...lessons,
      makeLesson({
        id: "rke2",
        platformId: "rke2",
        catalog: {
          platform: "RKE2",
          activity: "upgrade",
          level: "Intermediate",
          minutes: 10,
          objectives: [],
          skills: [],
        },
      }),
    ]);
    expect(extraPlatforms).toEqual(["OpenShift", "Cloud Foundry", "Kubernetes", "RKE2"]);
  });

  it("returns Lesson 1 only when available for the intro starter pointer", () => {
    const firstAvail = makeLesson({ id: "l1", available: true });
    const firstUnavail = makeLesson({ id: "l1", available: false });
    const secondAvail = makeLesson({ id: "l2", available: true });

    expect(findStarterLesson([firstAvail, secondAvail])?.id).toBe("l1");
    expect(findStarterLesson([firstUnavail, secondAvail])).toBeNull();
    expect(findStarterLesson([])).toBeNull();
  });
});
