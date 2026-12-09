import type { LessonActivity, LessonDefinition } from "../../core/contracts";
import { formatPlatformLabel, normalizePlatformFamily, PLATFORM_PALETTES } from "./palette";
import { escapeAttr } from "./primitives";
import { ACTIVITY_ALT_DESCRIPTIONS, composeSceneSvg } from "./scenes";

export interface LessonArtOptions { variant?: "card" | "header"; className?: string }

const VALID_ACTIVITIES: ReadonlySet<LessonActivity> = new Set([
  "upgrade", "disaster-recovery", "certificates", "virtualization", "networking", "storage", "self-healing", "operations", "security",
]);

let nextArtUid = 0;
const slug = (raw: string): string => raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "scene";
const resolveAct = (a?: LessonActivity): LessonActivity => (a && VALID_ACTIVITIES.has(a) ? a : "operations");
const uid = (scope: string, v: "card" | "header"): string => `art-${slug(scope)}-${v}-${++nextArtUid}`;

export function renderActivityArtwork(platformId: string, activity: LessonActivity, options?: LessonArtOptions): string {
  const variant = options?.variant ?? "card", family = normalizePlatformFamily(platformId), act = resolveAct(activity);
  return composeSceneSvg({ palette: PLATFORM_PALETTES[family], activity: act, variant, idPrefix: uid(`${family}-${act}`, variant) }, options?.className ? escapeAttr(options.className.trim()) : undefined);
}

export function renderLessonArtwork(lesson: Pick<LessonDefinition, "id" | "platformId" | "catalog">, options?: LessonArtOptions): string {
  const variant = options?.variant ?? "card", family = normalizePlatformFamily(lesson.platformId, lesson.catalog?.platform), act = resolveAct(lesson.catalog?.activity);
  return composeSceneSvg({ palette: PLATFORM_PALETTES[family], activity: act, variant, idPrefix: uid(`${lesson.id}-${family}-${act}`, variant) }, options?.className ? escapeAttr(options.className.trim()) : undefined);
}

export function getLessonArtworkAlt(lesson: Pick<LessonDefinition, "id" | "title" | "platformId" | "catalog">): string {
  const family = normalizePlatformFamily(lesson.platformId, lesson.catalog?.platform), act = resolveAct(lesson.catalog?.activity);
  const titlePart = lesson.title.trim() ? ` for ${lesson.title.trim()}` : "";
  return `Isometric illustration of ${formatPlatformLabel(lesson.platformId, lesson.catalog?.platform)} ${PLATFORM_PALETTES[family].motifDescription} ${ACTIVITY_ALT_DESCRIPTIONS[act]}${titlePart}.`;
}
