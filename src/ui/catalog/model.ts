import type { Id, LessonActivity, LessonCatalogInfo, LessonDefinition } from "../../core/contracts";

export type LessonLevel = LessonCatalogInfo["level"];

export interface CatalogFilters {
  query: string;
  platform: string | null;
  activity: LessonActivity | null;
  level: LessonLevel | null;
}

export interface ResolvedLessonCatalog {
  platform: string;
  activity: LessonActivity;
  activityLabel: string;
  level: LessonLevel | null;
  minutes: number | null;
  objectives: readonly string[];
  skills: readonly string[];
}

export interface ActivityChipOption {
  id: LessonActivity;
  label: string;
}

export interface ShortcutGroup {
  heading: string;
  items: readonly { key: string; description: string }[];
}

export const DEFAULT_PLATFORM_CHIPS: readonly string[] = [
  "OpenShift",
  "Cloud Foundry",
  "Kubernetes",
];

export const ACTIVITY_CHIPS: readonly ActivityChipOption[] = [
  { id: "upgrade", label: "Upgrade" },
  { id: "disaster-recovery", label: "Disaster recovery" },
  { id: "certificates", label: "Certificates" },
  { id: "virtualization", label: "Virtualization" },
  { id: "networking", label: "Networking" },
  { id: "storage", label: "Storage" },
  { id: "self-healing", label: "Self-healing" },
  { id: "operations", label: "Operations" },
];

export const LEVEL_CHIPS: readonly LessonLevel[] = [
  "Introductory",
  "Intermediate",
  "Advanced",
];

export const ACTIVITY_LABELS: Record<LessonActivity, string> = {
  upgrade: "Upgrade",
  "disaster-recovery": "Disaster recovery",
  certificates: "Certificates",
  virtualization: "Virtualization",
  networking: "Networking",
  storage: "Storage",
  "self-healing": "Self-healing",
  operations: "Operations",
  security: "Security",
};

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    heading: "Catalog & lesson page",
    items: [
      { key: "Tab", description: "Move between filters, cards, scenarios, and buttons" },
      { key: "Enter", description: "Open focused card or start walkthrough on lesson page" },
      { key: "1–9", description: "Select scenario on the lesson page" },
      { key: "Esc", description: "Close this menu or return to all lessons" },
      { key: "?", description: "Show or hide keyboard shortcuts" },
      { key: "F", description: "Toggle fullscreen" },
    ],
  },
  {
    heading: "Inside a simulation",
    items: [
      { key: "Space", description: "Play / Pause" },
      { key: "→", description: "Next step" },
      { key: "1–9", description: "Switch scenario (or pick command)" },
      { key: "[ / ]", description: "Open, expand, or compact side panels" },
      { key: "L", description: "Open or collapse terminal / operation log" },
      { key: "R", description: "Restart scenario" },
      { key: "A", description: "Follow active node on / off" },
      { key: "N", description: "Network cables on / off" },
      { key: "C", description: "Cycle captions (Off / Compact / Full)" },
      { key: "T", description: "Cycle text size (Small / Medium / Large / XL)" },
      { key: "D", description: "Cycle room style (Daylight / Simple / Night)" },
      { key: "V", description: "Open or close View settings" },
      { key: "?", description: "Show or hide keyboard shortcuts" },
      { key: "F", description: "Toggle fullscreen" },
      { key: "Esc", description: "Close popover or return to lesson page" },
    ],
  },
];

export function createEmptyFilters(): CatalogFilters {
  return {
    query: "",
    platform: null,
    activity: null,
    level: null,
  };
}

export function hasActiveFilters(filters: CatalogFilters): boolean {
  return (
    filters.query.trim().length > 0 ||
    filters.platform !== null ||
    filters.activity !== null ||
    filters.level !== null
  );
}

/**
 * Formats a platformId into a human-friendly fallback label when `lesson.catalog` is omitted.
 */
export function formatPlatformFallback(platformId: Id): string {
  const normalized = platformId.trim().toLowerCase();
  if (!normalized) return "Platform";
  if (normalized === "openshift" || normalized.startsWith("openshift-")) {
    return "OpenShift";
  }
  if (normalized === "cloudfoundry" || normalized.startsWith("cloudfoundry-")) {
    return "Cloud Foundry";
  }
  if (normalized === "kubernetes" || normalized.startsWith("kubernetes-") || normalized === "k8s") {
    return "Kubernetes";
  }
  return normalized
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Resolves catalog display fields with graceful fallbacks when `lesson.catalog` is missing
 * (e.g. a lesson merged from another branch without catalog metadata).
 */
export function resolveLessonCatalog(lesson: LessonDefinition): ResolvedLessonCatalog {
  const cat = lesson.catalog;
  const platform = cat?.platform?.trim() || formatPlatformFallback(lesson.platformId);
  const activity: LessonActivity = cat?.activity ?? "operations";
  const activityLabel = ACTIVITY_LABELS[activity] ?? "Operations";
  const level: LessonLevel | null = cat?.level ?? null;
  const minutes =
    typeof cat?.minutes === "number" && Number.isFinite(cat.minutes) && cat.minutes > 0
      ? Math.round(cat.minutes)
      : null;
  const objectives = (cat?.objectives ?? []).map((s) => s.trim()).filter(Boolean);
  const skills = (cat?.skills ?? []).map((s) => s.trim()).filter(Boolean);

  return {
    platform,
    activity,
    activityLabel,
    level,
    minutes,
    objectives,
    skills,
  };
}

/**
 * Formats the card/header meta line, e.g.:
 * "~25 min · 8 scenarios · Walkthrough + Challenge"
 * Gracefully omits minutes when catalog data is absent, and never leaks cluster metadata for unavailable lessons.
 */
export function formatLessonMeta(
  lesson: LessonDefinition,
  resolved: ResolvedLessonCatalog = resolveLessonCatalog(lesson),
): string {
  if (!lesson.available) {
    return "Coming soon";
  }
  const parts: string[] = [];
  if (resolved.minutes !== null) {
    parts.push(`~${resolved.minutes} min`);
  }
  const scenarioCount = lesson.scenarios.length;
  parts.push(`${scenarioCount} ${scenarioCount === 1 ? "scenario" : "scenarios"}`);
  parts.push("Walkthrough + Challenge");
  return parts.join(" · ");
}

/**
 * Returns the list of platform filter chips in canonical order, plus any additional
 * platforms introduced by lessons outside the default set.
 */
export function getPlatformChipOptions(lessons: readonly LessonDefinition[]): string[] {
  const options: string[] = [...DEFAULT_PLATFORM_CHIPS];
  const seen = new Set(options.map((p) => p.toLowerCase()));
  for (const lesson of lessons) {
    const label = resolveLessonCatalog(lesson).platform;
    const key = label.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      options.push(label);
    }
  }
  return options;
}

/**
 * Matches a lesson against search query and chip filters.
 */
export function matchesLessonFilters(lesson: LessonDefinition, filters: CatalogFilters): boolean {
  const resolved = resolveLessonCatalog(lesson);

  if (
    filters.platform !== null &&
    resolved.platform.toLowerCase() !== filters.platform.toLowerCase()
  ) {
    return false;
  }

  if (filters.activity !== null && resolved.activity !== filters.activity) {
    return false;
  }

  if (filters.level !== null && resolved.level !== filters.level) {
    return false;
  }

  const query = filters.query.trim().toLowerCase();
  if (query.length > 0) {
    const haystackParts = [
      lesson.title,
      lesson.summary,
      lesson.platformId,
      resolved.platform,
      resolved.activityLabel,
      resolved.level ?? "",
      ...resolved.skills,
    ];
    const haystack = haystackParts.join(" ").toLowerCase();
    if (!haystack.includes(query)) {
      return false;
    }
  }

  return true;
}

export function filterLessons(
  lessons: readonly LessonDefinition[],
  filters: CatalogFilters,
): LessonDefinition[] {
  return lessons.filter((lesson) => matchesLessonFilters(lesson, filters));
}

/**
 * Returns Lesson 1 if available for the "New here? Start with Lesson 1" intro pointer,
 * or null if Lesson 1 is unavailable or missing.
 */
export function findStarterLesson(lessons: readonly LessonDefinition[]): LessonDefinition | null {
  const first = lessons[0];
  if (!first || !first.available) {
    return null;
  }
  return first;
}
