import type { LessonActivity, LessonDefinition } from "../../core/contracts";
import { getLessonArtworkAlt, renderActivityArtwork, renderLessonArtwork } from "./index";

type Sample = Pick<LessonDefinition, "id" | "title" | "platformId" | "catalog"> & { note: string };
type Lvl = "Introductory" | "Intermediate" | "Advanced";

const O = "OpenShift", CF = "Cloud Foundry", K = "Kubernetes", M: Lvl = "Intermediate", A: Lvl = "Advanced";
const LESSONS: Sample[] = [
  ...(
    [
      ["openshift-upgrade", "OpenShift 4.x Cluster Upgrade", "openshift", O, "upgrade", "Introductory"],
      ["cloudfoundry-bosh-upgrade", "Cloud Foundry (Ops Manager / BOSH) Upgrade", "cloudfoundry", CF, "upgrade", M],
      ["kubernetes-kubeadm-upgrade", "Kubernetes (kubeadm) Upgrade", "kubernetes", K, "upgrade", M],
      ["openshift-dr", "OpenShift 4.22 Disaster Recovery (etcd)", "openshift-dr", O, "disaster-recovery", A],
      ["cloudfoundry-cert-rotation", "Tanzu Foundation Certificate Rotation", "cloudfoundry-certs", CF, "certificates", A],
      ["openshift-virt", "OpenShift Virtualization: VMs & Pods Upgrade", "openshift-virt", O, "virtualization", M],
      ["network-maintenance", "Data-Center Network Maintenance (Lesson 7)", "openshift", O, "networking", M],
      ["storage-disk-failure", "When a Disk Dies (ODF / Ceph, Lesson 8)", "openshift", O, "storage", M],
      ["cloudfoundry-cell-failure", "When a Diego Cell Dies (Lesson 9)", "cloudfoundry", CF, "self-healing", M],
      ["kubernetes-capacity", "When the Cluster Is Full (Lesson 10)", "kubernetes", K, "operations", M],
    ] as [string, string, string, string, LessonActivity, Lvl][]
  ).map(([id, title, platformId, platform, activity, level], i): Sample => ({
    id, title, platformId, note: `Lesson ${i + 1} · ${platformId} × ${activity}`,
    catalog: { platform, activity, level, minutes: 20, objectives: [], skills: [] },
  })),
  { id: "network-maintenance-fallback", title: "Network Maintenance (No Catalog Fallback)", platformId: "openshift", note: "Missing catalog → operations" },
  { id: "custom-platform-fallback", title: "Unknown Platform Operations Fallback", platformId: "custom-baremetal", note: "Unknown platform fallback" },
];

const PLATFORMS: readonly [string, string][] = [["openshift", O], ["cloudfoundry", CF], ["kubernetes", K], ["unknown-platform", "Fallback (Generic)"]];
const ACTIVITIES: readonly LessonActivity[] = ["upgrade", "disaster-recovery", "certificates", "virtualization", "networking", "storage", "self-healing", "operations"];
const byId = (id: string) => document.getElementById(id);

function mkEl(cls: string, html: string, texts: [string, string][]): HTMLElement {
  const el = document.createElement("article");
  el.className = cls;
  el.innerHTML = html;
  for (const [sel, txt] of texts) el.querySelector(sel)!.textContent = txt;
  return el;
}

const card = (t: string, c: string, svg: string, alt: string) =>
  mkEl("art-card", `<div class="art-card-media">${svg}</div><div class="art-card-body"><div class="art-card-head"><h3 class="art-card-title"></h3><span class="art-chip"></span></div><p class="art-alt"></p></div>`, [[".art-card-title", t], [".art-chip", c], [".art-alt", alt]]);

function renderGallery(): void {
  const cards = byId("lesson-cards-grid"), headers = byId("lesson-headers-stack"), matrix = byId("matrix-grid"), audit = byId("defs-audit");
  if (!cards || !headers || !matrix) return;
  for (const l of LESSONS) {
    const alt = getLessonArtworkAlt(l);
    cards.appendChild(card(l.title, l.note, renderLessonArtwork(l, { variant: "card" }), alt));
    headers.appendChild(mkEl("header-preview", `<div class="header-preview-media">${renderLessonArtwork(l, { variant: "header" })}</div><div class="header-preview-info"><span class="art-chip" style="align-self:flex-start"></span><h3 class="header-preview-title"></h3><div class="header-preview-meta"></div></div>`, [[".art-chip", l.note], [".header-preview-title", l.title], [".header-preview-meta", alt]]));
  }
  for (const act of ACTIVITIES) for (const [pid, label] of PLATFORMS) matrix.appendChild(card(label, act, renderActivityArtwork(pid, act, { variant: "card" }), `${pid} × ${act}`));
  if (audit) {
    const ids = [...document.querySelectorAll("svg defs [id]")].map((n) => n.id), u = new Set(ids).size;
    audit.textContent = ids.length > 0 && u === ids.length ? `IDs unique: ${ids.length}/${ids.length}` : `ID collision: ${u}/${ids.length}`;
  }
  const btns = [...document.querySelectorAll<HTMLButtonElement>("[data-view]")];
  const secs: Record<string, HTMLElement | null> = { cards: byId("section-cards"), headers: byId("section-headers"), matrix: byId("section-matrix") };
  const apply = (m: string) => {
    btns.forEach((b) => b.classList.toggle("active", (b.dataset.view ?? "all") === m));
    Object.entries(secs).forEach(([k, s]) => s?.classList.toggle("hidden", m !== "all" && m !== k));
  };
  btns.forEach((b) => b.addEventListener("click", () => apply(b.dataset.view ?? "all")));
  const v = new URLSearchParams(window.location.search).get("view");
  if (v && v in secs) apply(v);
}

renderGallery();
