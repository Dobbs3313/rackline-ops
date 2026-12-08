import { STATUS_COLORS } from "../../core/contracts";

export type PlatformFamily = "openshift" | "cloudfoundry" | "kubernetes" | "generic";

export interface PlatformPalette {
  family: PlatformFamily;
  label: string;
  motifDescription: string;
  bgTop: string;
  bgBottom: string;
  glow: string;
  glowSecondary: string;
  grid: string;
  accent: string;
  accentSoft: string;
  rackTop: string;
  rackLeft: string;
  rackRight: string;
  rackStroke: string;
  bayFill: string;
}

/** Shared semantic colors aligned with STATUS_COLORS (always paired with geometric cues). */
export const ART_STATUS = {
  old: STATUS_COLORS.oldVersion,
  next: STATUS_COLORS.newVersion,
  work: STATUS_COLORS.working,
  fail: STATUS_COLORS.failed,
  off: STATUS_COLORS.off,
  cyan: "#67d4f1",
  idle: "#475569",
  inkLight: "#e2e8f0",
  inkMuted: "#94a3b8",
} as const;

/** Original platform color families — distinct from vendor brand colors, tuned for dark-mode contrast. */
export const PLATFORM_PALETTES: Record<PlatformFamily, PlatformPalette> = {
  openshift: {
    family: "openshift", label: "OpenShift", motifDescription: "bare-metal server racks",
    bgTop: "#0a0f18", bgBottom: "#171b27", glow: "#c87d46", glowSecondary: "#3d5a80", grid: "#42506a",
    accent: "#e59a5c", accentSoft: "#f5caa1", rackTop: "#343b4e", rackLeft: "#232939", rackRight: "#171c28", rackStroke: "#535f78", bayFill: "#111621",
  },
  cloudfoundry: {
    family: "cloudfoundry", label: "Cloud Foundry", motifDescription: "hypervisor hosts carrying virtual machines",
    bgTop: "#081017", bgBottom: "#10212b", glow: "#2ca198", glowSecondary: "#2c5f85", grid: "#325866",
    accent: "#48c9bc", accentSoft: "#9beee4", rackTop: "#28404d", rackLeft: "#1b2f3a", rackRight: "#12212a", rackStroke: "#41687a", bayFill: "#0d1a22",
  },
  kubernetes: {
    family: "kubernetes", label: "Kubernetes", motifDescription: "plain servers with a command terminal",
    bgTop: "#0b0e1b", bgBottom: "#161930", glow: "#7b6be0", glowSecondary: "#35688f", grid: "#434670",
    accent: "#a192ff", accentSoft: "#d0c8ff", rackTop: "#313352", rackLeft: "#22243d", rackRight: "#17182c", rackStroke: "#525582", bayFill: "#101224",
  },
  generic: {
    family: "generic", label: "Platform", motifDescription: "data-center server racks",
    bgTop: "#09101a", bgBottom: "#141d2d", glow: "#5882b8", glowSecondary: "#2e6b6b", grid: "#3b4c66",
    accent: "#84addf", accentSoft: "#bdd6f5", rackTop: "#2d394c", rackLeft: "#1f2838", rackRight: "#151c28", rackStroke: "#4a5d7a", bayFill: "#0f1520",
  },
};

export function normalizePlatformFamily(platformId: string, catalogPlatform?: string): PlatformFamily {
  for (const raw of [platformId, catalogPlatform ?? ""]) {
    const val = raw.trim().toLowerCase();
    if (!val) continue;
    if (val.includes("openshift")) return "openshift";
    if (val.includes("cloudfoundry") || val.includes("cloud foundry") || val.includes("tanzu") || val === "cf") return "cloudfoundry";
    if (val.includes("kubernetes") || val.includes("kubeadm") || val === "k8s") return "kubernetes";
  }
  return "generic";
}

export function formatPlatformLabel(platformId: string, catalogPlatform?: string): string {
  if (catalogPlatform?.trim()) return catalogPlatform.trim();
  const family = normalizePlatformFamily(platformId);
  if (family !== "generic") return PLATFORM_PALETTES[family].label;
  return platformId.trim().split(/[-_\s]+/).filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ") || PLATFORM_PALETTES.generic.label;
}
