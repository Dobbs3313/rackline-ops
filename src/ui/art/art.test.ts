import { describe, expect, it } from "vitest";
import type { LessonActivity, LessonDefinition } from "../../core/contracts";
import gallerySrc from "./gallery.ts?raw";
import {
  getLessonArtworkAlt,
  renderActivityArtwork,
  renderLessonArtwork,
} from "./index";
import indexSrc from "./index.ts?raw";
import paletteSrc from "./palette.ts?raw";
import primitivesSrc from "./primitives.ts?raw";
import scenesSrc from "./scenes.ts?raw";

const ALL_ACTIVITIES: readonly LessonActivity[] = [
  "upgrade",
  "disaster-recovery",
  "certificates",
  "virtualization",
  "networking",
  "storage",
  "self-healing",
  "operations",
];

const PLATFORMS: readonly string[] = [
  "openshift",
  "openshift-dr",
  "openshift-virt",
  "cloudfoundry",
  "cloudfoundry-certs",
  "kubernetes",
  "unknown-platform",
  "",
];

const CURRENT_LESSONS: Pick<LessonDefinition, "id" | "title" | "platformId" | "catalog">[] = [
  {
    id: "openshift-upgrade",
    title: "OpenShift 4.x Cluster Upgrade",
    platformId: "openshift",
    catalog: {
      platform: "OpenShift",
      activity: "upgrade",
      level: "Introductory",
      minutes: 15,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "cloudfoundry-bosh-upgrade",
    title: "Cloud Foundry (Ops Manager / BOSH) Upgrade",
    platformId: "cloudfoundry",
    catalog: {
      platform: "Cloud Foundry",
      activity: "upgrade",
      level: "Intermediate",
      minutes: 20,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "kubernetes-kubeadm-upgrade",
    title: "Kubernetes (kubeadm) Upgrade",
    platformId: "kubernetes",
    catalog: {
      platform: "Kubernetes",
      activity: "upgrade",
      level: "Intermediate",
      minutes: 18,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "openshift-dr",
    title: "OpenShift 4.22 Disaster Recovery (etcd)",
    platformId: "openshift-dr",
    catalog: {
      platform: "OpenShift",
      activity: "disaster-recovery",
      level: "Advanced",
      minutes: 20,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "cloudfoundry-cert-rotation",
    title: "Tanzu Foundation Certificate Rotation",
    platformId: "cloudfoundry-certs",
    catalog: {
      platform: "Cloud Foundry",
      activity: "certificates",
      level: "Advanced",
      minutes: 20,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "openshift-virt",
    title: "OpenShift Virtualization: VMs & Pods Upgrade",
    platformId: "openshift-virt",
    catalog: {
      platform: "OpenShift",
      activity: "virtualization",
      level: "Intermediate",
      minutes: 22,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "network-maintenance",
    title: "Data-Center Network Maintenance",
    platformId: "openshift",
    catalog: {
      platform: "OpenShift",
      activity: "networking",
      level: "Intermediate",
      minutes: 18,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "storage-disk-failure",
    title: "When a Disk Dies (ODF / Ceph)",
    platformId: "openshift",
    catalog: {
      platform: "OpenShift",
      activity: "storage",
      level: "Intermediate",
      minutes: 20,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "cloudfoundry-cell-failure",
    title: "When a Diego Cell Dies",
    platformId: "cloudfoundry",
    catalog: {
      platform: "Cloud Foundry",
      activity: "self-healing",
      level: "Intermediate",
      minutes: 22,
      objectives: [],
      skills: [],
    },
  },
  {
    id: "kubernetes-capacity",
    title: "When the Cluster Is Full",
    platformId: "kubernetes",
    catalog: {
      platform: "Kubernetes",
      activity: "operations",
      level: "Intermediate",
      minutes: 12,
      objectives: [],
      skills: [],
    },
  },
];

function extractDefIds(svg: string): string[] {
  const defsMatch = svg.match(/<defs>([\s\S]*?)<\/defs>/);
  if (!defsMatch?.[1]) return [];
  return [...defsMatch[1].matchAll(/\bid="([^"]+)"/g)].map((m) => m[1] ?? "");
}

function extractUrlRefs(svg: string): string[] {
  return [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1] ?? "");
}

function assertValidArtworkSvg(svg: string): void {
  expect(svg.startsWith("<svg ")).toBe(true);
  expect(svg.endsWith("</svg>")).toBe(true);
  expect(svg).toContain('viewBox="0 0 480 270"');
  expect(svg).toContain('aria-hidden="true"');
  expect(svg).toContain('focusable="false"');
  expect(svg).toContain("<defs>");
  expect(svg).toContain("</defs>");

  // Offline guarantee: no external URLs in src/href/url()
  expect(svg).not.toMatch(/(?:src|href)\s*=\s*["'](?:https?:)?\/\//i);
  expect(svg).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);

  // Every url(#id) used inside the SVG must exist in its own <defs>
  const defIds = new Set(extractDefIds(svg));
  expect(defIds.size).toBeGreaterThan(0);
  const refs = extractUrlRefs(svg);
  expect(refs.length).toBeGreaterThan(0);
  for (const ref of refs) {
    expect(defIds.has(ref)).toBe(true);
  }
}

describe("Lesson artwork generator", () => {
  it("renders valid 16:9 SVG for every LessonActivity across every platform and fallback", () => {
    for (const platformId of PLATFORMS) {
      for (const activity of ALL_ACTIVITIES) {
        const cardSvg = renderActivityArtwork(platformId, activity, { variant: "card" });
        const headerSvg = renderActivityArtwork(platformId, activity, { variant: "header" });
        assertValidArtworkSvg(cardSvg);
        assertValidArtworkSvg(headerSvg);
      }
    }
  });

  it("produces distinct visuals per platform motif and per activity motif", () => {
    const stripIds = (svg: string) => svg.replace(/art-[a-z0-9-]+/g, "ID");

    // Distinct across platforms for the same activity (upgrade)
    const osUpgrade = stripIds(renderActivityArtwork("openshift", "upgrade"));
    const cfUpgrade = stripIds(renderActivityArtwork("cloudfoundry", "upgrade"));
    const k8sUpgrade = stripIds(renderActivityArtwork("kubernetes", "upgrade"));
    const genericUpgrade = stripIds(renderActivityArtwork("unknown", "upgrade"));
    expect(new Set([osUpgrade, cfUpgrade, k8sUpgrade, genericUpgrade]).size).toBe(4);

    // Distinct across all 8 activities for the same platform (including storage & self-healing vs operations)
    const byActivity = ALL_ACTIVITIES.map((act) =>
      stripIds(renderActivityArtwork("openshift", act)),
    );
    expect(new Set(byActivity).size).toBe(ALL_ACTIVITIES.length);

    const cfByActivity = ALL_ACTIVITIES.map((act) =>
      stripIds(renderActivityArtwork("cloudfoundry", act)),
    );
    expect(new Set(cfByActivity).size).toBe(ALL_ACTIVITIES.length);

    const k8sByActivity = ALL_ACTIVITIES.map((act) =>
      stripIds(renderActivityArtwork("kubernetes", act)),
    );
    expect(new Set(k8sByActivity).size).toBe(ALL_ACTIVITIES.length);

    // Storage, self-healing, and operations each render their own motif across every platform
    for (const platformId of ["openshift", "cloudfoundry", "kubernetes", "unknown"]) {
      const storageSvg = stripIds(renderActivityArtwork(platformId, "storage"));
      const selfHealSvg = stripIds(renderActivityArtwork(platformId, "self-healing"));
      const opsSvg = stripIds(renderActivityArtwork(platformId, "operations"));
      expect(storageSvg).not.toBe(opsSvg);
      expect(selfHealSvg).not.toBe(opsSvg);
      expect(selfHealSvg).not.toBe(storageSvg);
      // No text/vendor labels or external references inside the artwork SVG
      const forbidden = /<text\b|vmware|broadcom|tanzu|redhat|openshift|cloudfoundry|bosh|diego|kubernetes|kubeadm/i;
      expect(selfHealSvg).not.toMatch(forbidden);
      expect(opsSvg).not.toMatch(forbidden);
    }
    const storageByPlatform = ["openshift", "cloudfoundry", "kubernetes", "unknown"].map((pid) =>
      stripIds(renderActivityArtwork(pid, "storage")),
    );
    expect(new Set(storageByPlatform).size).toBe(4);
    const selfHealByPlatform = ["openshift", "cloudfoundry", "kubernetes", "unknown"].map((pid) =>
      stripIds(renderActivityArtwork(pid, "self-healing")),
    );
    expect(new Set(selfHealByPlatform).size).toBe(4);
    const opsByPlatform = ["openshift", "cloudfoundry", "kubernetes", "unknown"].map((pid) =>
      stripIds(renderActivityArtwork(pid, "operations")),
    );
    expect(new Set(opsByPlatform).size).toBe(4);
  });

  it("renders every current lesson id cleanly at both card and header variants", () => {
    for (const lesson of CURRENT_LESSONS) {
      const card = renderLessonArtwork(lesson, { variant: "card", className: "lesson-art-card" });
      const header = renderLessonArtwork(lesson, { variant: "header", className: "lesson-art-header" });
      assertValidArtworkSvg(card);
      assertValidArtworkSvg(header);
      expect(card).toContain('class="lesson-art-card"');
      expect(header).toContain('class="lesson-art-header"');

      const alt = getLessonArtworkAlt(lesson);
      expect(alt.trim().length).toBeGreaterThan(20);
      expect(alt).toContain(lesson.title);
    }
  });

  it("falls back gracefully when lesson.catalog is missing", () => {
    const noCatalogLesson: Pick<LessonDefinition, "id" | "title" | "platformId" | "catalog"> = {
      id: "network-maintenance",
      title: "Network Maintenance",
      platformId: "openshift",
    };
    const unknownNoCatalog: Pick<LessonDefinition, "id" | "title" | "platformId" | "catalog"> = {
      id: "mystery-lesson",
      title: "Mystery Operations",
      platformId: "baremetal-lab",
    };

    const svg1 = renderLessonArtwork(noCatalogLesson);
    const svg2 = renderLessonArtwork(unknownNoCatalog);
    assertValidArtworkSvg(svg1);
    assertValidArtworkSvg(svg2);

    const alt1 = getLessonArtworkAlt(noCatalogLesson);
    const alt2 = getLessonArtworkAlt(unknownNoCatalog);
    expect(alt1).toContain("OpenShift");
    expect(alt1).toContain("Network Maintenance");
    expect(alt1).toContain("capacity gauges");
    expect(alt2).toContain("Baremetal Lab");
    expect(alt2).toContain("Mystery Operations");
  });

  it("generates collision-free <defs> IDs even when rendering the same lesson repeatedly", () => {
    const allSeenIds = new Set<string>();
    const samples: string[] = [];

    // Render same lesson multiple times in both variants
    const first = CURRENT_LESSONS[0]!;
    for (let i = 0; i < 5; i++) {
      samples.push(renderLessonArtwork(first, { variant: "card" }));
      samples.push(renderLessonArtwork(first, { variant: "header" }));
    }

    // Plus all 24 platform x activity combinations
    for (const platformId of ["openshift", "cloudfoundry", "kubernetes", "generic"]) {
      for (const activity of ALL_ACTIVITIES) {
        samples.push(renderActivityArtwork(platformId, activity, { variant: "card" }));
      }
    }

    for (const svg of samples) {
      for (const id of extractDefIds(svg)) {
        expect(allSeenIds.has(id)).toBe(false);
        allSeenIds.add(id);
      }
    }
    expect(allSeenIds.size).toBeGreaterThan(100);
  });

  it("escapes className safely", () => {
    const svg = renderActivityArtwork("openshift", "upgrade", {
      className: 'a"b<c>',
    });
    expect(svg).toContain('class="a&quot;b&lt;c&gt;"');
  });

  it("keeps unminified artwork source code compact (< 64 KB) and isolated from lessons/platforms", () => {
    const sources: Record<string, string> = {
      "index.ts": indexSrc,
      "palette.ts": paletteSrc,
      "primitives.ts": primitivesSrc,
      "scenes.ts": scenesSrc,
      "gallery.ts": gallerySrc,
    };
    const encoder = new TextEncoder();
    let totalBytes = 0;

    for (const src of Object.values(sources)) {
      totalBytes += encoder.encode(src).byteLength;
      expect(src).not.toMatch(/from\s+["'][^"']*\/(?:lessons|platforms)(?:\/|["'])/);
    }

    expect(totalBytes).toBeLessThan(64 * 1024);
  });
});
