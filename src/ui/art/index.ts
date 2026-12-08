import type { LessonActivity, LessonDefinition } from "../../core/contracts";
import { formatPlatformLabel, normalizePlatformFamily, PLATFORM_PALETTES } from "./palette";
import { escapeAttr } from "./primitives";
import { ACTIVITY_ALT_DESCRIPTIONS, composeSceneSvg } from "./scenes";

export interface LessonArtOptions {
  variant?: "card" | "header";
  className?: string;
}

const VALID_ACTIVITIES: ReadonlySet<LessonActivity> = new Set([
  "upgrade",
  "disaster-recovery",
  "certificates",
  "virtualization",
  "networking",
  "storage",
  "self-healing",
  "operations",
]);

let nextArtUid = 0;

const sanitizeSlug = (raw: string): string =>
  raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "scene";

const resolveActivity = (activity?: LessonActivity): LessonActivity =>
  activity && VALID_ACTIVITIES.has(activity) ? activity : "operations";

const makeUniquePrefix = (scope: string, variant: "card" | "header"): string =>
  `art-${sanitizeSlug(scope)}-${variant}-${++nextArtUid}`;

export function renderActivityArtwork(
  platformId: string,
  activity: LessonActivity,
  options?: LessonArtOptions,
): string {
  const variant = options?.variant ?? "card";
  const family = normalizePlatformFamily(platformId);
  const resolvedActivity = resolveActivity(activity);
  const safeClass = options?.className ? escapeAttr(options.className.trim()) : undefined;
  return composeSceneSvg(
    { palette: PLATFORM_PALETTES[family], activity: resolvedActivity, variant, idPrefix: makeUniquePrefix(`${family}-${resolvedActivity}`, variant) },
    safeClass,
  );
}

export function renderLessonArtwork(
  lesson: Pick<LessonDefinition, "id" | "platformId" | "catalog">,
  options?: LessonArtOptions,
): string {
  const variant = options?.variant ?? "card";
  const family = normalizePlatformFamily(lesson.platformId, lesson.catalog?.platform);
  const activity = resolveActivity(lesson.catalog?.activity);
  const safeClass = options?.className ? escapeAttr(options.className.trim()) : undefined;
  return composeSceneSvg(
    { palette: PLATFORM_PALETTES[family], activity, variant, idPrefix: makeUniquePrefix(`${lesson.id}-${family}-${activity}`, variant) },
    safeClass,
  );
}

export function getLessonArtworkAlt(
  lesson: Pick<LessonDefinition, "id" | "title" | "platformId" | "catalog">,
): string {
  const family = normalizePlatformFamily(lesson.platformId, lesson.catalog?.platform);
  const palette = PLATFORM_PALETTES[family];
  const activity = resolveActivity(lesson.catalog?.activity);
  const platformLabel = formatPlatformLabel(lesson.platformId, lesson.catalog?.platform);
  const titlePart = lesson.title.trim() ? ` for ${lesson.title.trim()}` : "";
  return `Isometric illustration of ${platformLabel} ${palette.motifDescription} ${ACTIVITY_ALT_DESCRIPTIONS[activity]}${titlePart}.`;
}
