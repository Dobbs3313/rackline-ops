import type { LessonActivity, LessonDefinition } from "../../core/contracts";
import { getLessonArtworkAlt, renderActivityArtwork, renderLessonArtwork } from "./index";

type SampleLesson = Pick<LessonDefinition, "id" | "title" | "platformId" | "catalog"> & { note: string };

const lesson = (
  id: string,
  title: string,
  platformId: string,
  note: string,
  cat?: { platform: string; activity: LessonActivity; level: "Introductory" | "Intermediate" | "Advanced" },
): SampleLesson => ({ id, title, platformId, note, ...(cat ? { catalog: { ...cat, minutes: 20, objectives: [], skills: [] } } : {}) });

const GALLERY_LESSONS: SampleLesson[] = [
  lesson("openshift-upgrade", "OpenShift 4.x Cluster Upgrade", "openshift", "Lesson 1 · openshift × upgrade", { platform: "OpenShift", activity: "upgrade", level: "Introductory" }),
  lesson("cloudfoundry-bosh-upgrade", "Cloud Foundry (Ops Manager / BOSH) Upgrade", "cloudfoundry", "Lesson 2 · cloudfoundry × upgrade", { platform: "Cloud Foundry", activity: "upgrade", level: "Intermediate" }),
  lesson("kubernetes-kubeadm-upgrade", "Kubernetes (kubeadm) Upgrade", "kubernetes", "Lesson 3 · kubernetes × upgrade", { platform: "Kubernetes", activity: "upgrade", level: "Intermediate" }),
  lesson("openshift-dr", "OpenShift 4.22 Disaster Recovery (etcd)", "openshift-dr", "Lesson 4 · openshift-dr × disaster-recovery", { platform: "OpenShift", activity: "disaster-recovery", level: "Advanced" }),
  lesson("cloudfoundry-cert-rotation", "Tanzu Foundation Certificate Rotation", "cloudfoundry-certs", "Lesson 5 · cloudfoundry-certs × certificates", { platform: "Cloud Foundry", activity: "certificates", level: "Advanced" }),
  lesson("openshift-virt", "OpenShift Virtualization: VMs & Pods Upgrade", "openshift-virt", "Lesson 6 · openshift-virt × virtualization", { platform: "OpenShift", activity: "virtualization", level: "Intermediate" }),
  lesson("network-maintenance", "Data-Center Network Maintenance (Lesson 7)", "openshift", "Lesson 7 · openshift × networking", { platform: "OpenShift", activity: "networking", level: "Intermediate" }),
  lesson("storage-disk-failure", "When a Disk Dies (ODF / Ceph, Lesson 8)", "openshift", "Lesson 8 · openshift × storage", { platform: "OpenShift", activity: "storage", level: "Intermediate" }),
  lesson("cloudfoundry-cell-failure", "When a Diego Cell Dies (Lesson 9)", "cloudfoundry", "Lesson 9 · cloudfoundry × self-healing", { platform: "Cloud Foundry", activity: "self-healing", level: "Intermediate" }),
  lesson("network-maintenance-fallback", "Network Maintenance (No Catalog Fallback)", "openshift", "Missing catalog → operations"),
  lesson("custom-platform-fallback", "Unknown Platform Operations Fallback", "custom-baremetal", "Unknown platform fallback"),
];

const MATRIX_PLATFORMS: readonly [string, string][] = [
  ["openshift", "OpenShift"],
  ["cloudfoundry", "Cloud Foundry"],
  ["kubernetes", "Kubernetes"],
  ["unknown-platform", "Fallback (Generic)"],
];

const MATRIX_ACTIVITIES: readonly LessonActivity[] = [
  "upgrade",
  "disaster-recovery",
  "certificates",
  "virtualization",
  "networking",
  "storage",
  "self-healing",
  "operations",
];

function makeCard(title: string, chip: string, svg: string, altText: string): HTMLElement {
  const el = document.createElement("article");
  el.className = "art-card";
  el.innerHTML = `<div class="art-card-media">${svg}</div><div class="art-card-body"><div class="art-card-head"><h3 class="art-card-title"></h3><span class="art-chip"></span></div><p class="art-alt"></p></div>`;
  el.querySelector(".art-card-title")!.textContent = title;
  el.querySelector(".art-chip")!.textContent = chip;
  el.querySelector(".art-alt")!.textContent = altText;
  return el;
}

function renderGallery(): void {
  const cards = document.getElementById("lesson-cards-grid");
  const headers = document.getElementById("lesson-headers-stack");
  const matrix = document.getElementById("matrix-grid");
  const audit = document.getElementById("defs-audit");
  if (!cards || !headers || !matrix) return;

  for (const item of GALLERY_LESSONS) {
    const alt = getLessonArtworkAlt(item);
    cards.appendChild(makeCard(item.title, item.note, renderLessonArtwork(item, { variant: "card" }), alt));

    const hdr = document.createElement("article");
    hdr.className = "header-preview";
    hdr.innerHTML = `<div class="header-preview-media">${renderLessonArtwork(item, { variant: "header" })}</div><div class="header-preview-info"><span class="art-chip" style="align-self:flex-start"></span><h3 class="header-preview-title"></h3><div class="header-preview-meta"></div></div>`;
    hdr.querySelector(".art-chip")!.textContent = item.note;
    hdr.querySelector(".header-preview-title")!.textContent = item.title;
    hdr.querySelector(".header-preview-meta")!.textContent = alt;
    headers.appendChild(hdr);
  }

  for (const act of MATRIX_ACTIVITIES) {
    for (const [pid, label] of MATRIX_PLATFORMS) {
      matrix.appendChild(makeCard(label, act, renderActivityArtwork(pid, act, { variant: "card" }), `${pid} × ${act}`));
    }
  }

  if (audit) {
    const ids = [...document.querySelectorAll("svg defs [id]")].map((n) => n.id);
    const uniq = new Set(ids).size;
    audit.textContent = ids.length > 0 && uniq === ids.length ? `IDs unique: ${ids.length}/${ids.length}` : `ID collision: ${uniq}/${ids.length}`;
  }

  const btns = [...document.querySelectorAll<HTMLButtonElement>("[data-view]")];
  const secs: Record<string, HTMLElement | null> = {
    cards: document.getElementById("section-cards"),
    headers: document.getElementById("section-headers"),
    matrix: document.getElementById("section-matrix"),
  };
  const applyView = (mode: string) => {
    btns.forEach((b) => b.classList.toggle("active", (b.dataset.view ?? "all") === mode));
    Object.entries(secs).forEach(([k, s]) => s?.classList.toggle("hidden", mode !== "all" && mode !== k));
  };
  for (const btn of btns) {
    btn.addEventListener("click", () => applyView(btn.dataset.view ?? "all"));
  }
  const initialView = new URLSearchParams(window.location.search).get("view");
  if (initialView && (initialView === "cards" || initialView === "headers" || initialView === "matrix")) {
    applyView(initialView);
  }
}

renderGallery();
