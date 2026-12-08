import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ClusterSnapshot,
  LessonDefinition,
  PlaybackState,
  ScoreReport,
  UICallbacks,
} from "../core/contracts";
import { createUI } from "./index";

class FakeClassList {
  private set = new Set<string>();
  constructor(private owner: FakeNode) {}
  syncFromString(value: string): void {
    this.set = new Set(value.split(/\s+/).filter(Boolean));
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.set.add(n);
    this.owner._className = [...this.set].join(" ");
  }
  remove(...names: string[]): void {
    for (const n of names) this.set.delete(n);
    this.owner._className = [...this.set].join(" ");
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(name) : force;
    if (next) this.set.add(name);
    else this.set.delete(name);
    this.owner._className = [...this.set].join(" ");
    return next;
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
}

class FakeNode {
  tagName: string;
  _className = "";
  classList: FakeClassList;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  children: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  _text = "";
  _innerHTML = "";
  type = "";
  title = "";
  id = "";
  htmlFor = "";
  placeholder = "";
  href = "";
  target = "";
  rel = "";
  disabled = false;
  value = "";
  selected = false;
  isContentEditable = false;
  focusCount = 0;

  constructor(tagName: string, text = "") {
    this.tagName = tagName.toUpperCase();
    this._text = text;
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = v;
    this.classList.syncFromString(v);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(v: string) {
    this._innerHTML = String(v);
    this.children = [];
  }

  get textContent(): string {
    if (this.tagName === "#TEXT") return this._text;
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this._text = String(v);
    this._innerHTML = "";
    this.children = [];
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === "class") this.className = v;
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
    if (k === "class") this.className = "";
  }
  appendChild<T extends FakeNode>(child: T): T {
    if (child.tagName === "#FRAGMENT") {
      for (const grand of [...child.children]) {
        this.appendChild(grand);
      }
      child.children = [];
      return child;
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: Array<FakeNode | string>): void {
    for (const n of nodes) {
      this.appendChild(typeof n === "string" ? new FakeNode("#TEXT", n) : n);
    }
  }
  replaceChildren(...nodes: Array<FakeNode | string>): void {
    this.children = [];
    this._text = "";
    this.append(...nodes);
  }
  replaceWith(next: FakeNode): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) {
      next.parentNode = this.parentNode;
      this.parentNode.children[idx] = next;
    }
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  contains(target: FakeNode | null): boolean {
    if (!target) return false;
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  dispatchEvent(ev: Record<string, unknown>): void {
    const type = String(ev["type"]);
    const handlers = this.listeners.get(type) ?? [];
    for (const h of handlers) h(ev);
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", detail: 1, target: this });
  }
  focus(): void {
    this.focusCount += 1;
  }
  blur(): void {}
  closest(selector: string): FakeNode | null {
    const tags = selector
      .split(",")
      .map((s) => s.trim().replace(/\[.*\]$/, "").toUpperCase())
      .filter(Boolean);
    let cur: FakeNode | null = this;
    while (cur) {
      if (tags.includes(cur.tagName)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (node: FakeNode): void => {
      if (pred(node)) out.push(node);
      for (const c of node.children) walk(c);
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeNode | null {
    if (selector.startsWith("[") && selector.endsWith("]")) {
      const attr = selector.slice(1, -1);
      return this.findAll((n) => n.attributes.has(attr))[0] ?? null;
    }
    if (selector.startsWith(".")) {
      const cls = selector.slice(1);
      return this.findAll((n) => n.classList.contains(cls))[0] ?? null;
    }
    return null;
  }
}

function installFakeDocument() {
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docElement = new FakeNode("html");
  const fakeDocument = {
    documentElement: docElement,
    fullscreenElement: null as FakeNode | null,
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode("#TEXT", text),
    createDocumentFragment: () => new FakeNode("#FRAGMENT"),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type) ?? [];
      arr.push(fn);
      docListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type) ?? [];
      docListeners.set(
        type,
        arr.filter((x) => x !== fn),
      );
    },
    dispatchKey: (init: Partial<KeyboardEvent>) => {
      const ev = {
        key: "",
        code: "",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: null,
        preventDefault: vi.fn(),
        ...init,
      };
      for (const fn of docListeners.get("keydown") ?? []) fn(ev);
      return ev;
    },
    dispatchClick: (target: FakeNode | null) => {
      const ev = { type: "click", target };
      for (const fn of docListeners.get("click") ?? []) fn(ev);
      return ev;
    },
  };
  (globalThis as unknown as { document: unknown }).document = fakeDocument;
  return { fakeDocument, docListeners };
}

function makeCallbacks(): UICallbacks {
  return {
    onStartLesson: vi.fn(),
    onExitToTitle: vi.fn(),
    onPlayPause: vi.fn(),
    onNextStep: vi.fn(),
    onSetSpeed: vi.fn(),
    onRestart: vi.fn(),
    onSelectScenario: vi.fn(),
    onAction: vi.fn(),
    onCameraPreset: vi.fn(),
    onToggleAutoFollow: vi.fn(),
    onToggleCaptions: vi.fn(),
    onSetRoomStyle: vi.fn(),
  };
}

function installFakeStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
  (globalThis as unknown as { localStorage: unknown }).localStorage = fakeStorage;
  return store;
}

const SAMPLE_LESSONS: LessonDefinition[] = [
  {
    id: "openshift-upgrade",
    title: "OpenShift 4.x Bare-Metal Upgrade",
    platformId: "openshift",
    summary: "Upgrade control plane and worker nodes.",
    available: true,
    catalog: {
      platform: "OpenShift",
      activity: "upgrade",
      level: "Introductory",
      minutes: 8,
      objectives: [
        "Trace ClusterOperator updates across runlevels",
        "Resolve a blocked worker drain caused by a PodDisruptionBudget",
      ],
      skills: ["ClusterOperators", "Drains", "PodDisruptionBudgets"],
    },
    scenarios: [
      { id: "happy", hotkey: "1", title: "Happy path", summary: "Smooth upgrade" },
      { id: "pdb-block", hotkey: "2", title: "PDB blocks drain", summary: "Blocked by PDB" },
    ],
    cluster: {
      fromVersion: "4.21.0",
      toVersion: "4.22.24",
      racks: [],
      machines: [],
      groups: [],
      workloads: [
        {
          id: "pg",
          name: "postgres",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 2,
          colorIndex: 5,
          sloTarget: 0.995,
        },
      ],
    },
  },
  {
    id: "cf-upgrade",
    title: "Cloud Foundry (BOSH) Upgrade",
    platformId: "cloudfoundry",
    summary: "Stemcell rolling update.",
    available: false,
    catalog: {
      platform: "Cloud Foundry",
      activity: "upgrade",
      level: "Intermediate",
      minutes: 12,
      objectives: ["Roll out stemcells with canaries and Diego evacuation"],
      skills: ["BOSH", "Canaries", "Diego evacuation"],
    },
    scenarios: [],
    cluster: {
      fromVersion: "1.0",
      toVersion: "1.1",
      racks: [],
      machines: [],
      groups: [],
      workloads: [],
    },
  },
];

function makeSnapshot(overrides: Partial<ClusterSnapshot> = {}): ClusterSnapshot {
  return {
    simSeconds: 3600,
    platformId: "openshift",
    platformName: "OpenShift",
    vocabulary: {
      node: "Node",
      group: "MachineConfigPool",
      component: "ClusterOperator",
      drain: "Drain",
      disruptionRule: "PodDisruptionBudget",
    },
    fromVersion: "4.21.0",
    toVersion: "4.22.24",
    clusterVersion: "4.21.0",
    phases: [
      { id: "pre", label: "Pre-checks" },
      { id: "cvo", label: "Components" },
      { id: "nodes", label: "Nodes" },
    ],
    currentPhaseId: "nodes",
    overallProgress: 0.5,
    finished: false,
    stalled: true,
    datacenter: { racks: [], servers: [] },
    nodes: [
      {
        id: "w0",
        name: "worker-0",
        role: "worker",
        groupId: "worker",
        lifecycle: "ready",
        schedulable: true,
        version: "4.22.24",
        power: "on",
        healthLed: "green",
        capacityCpu: 16,
        allocatedCpu: 4,
      },
      {
        id: "w1",
        name: "worker-1",
        role: "worker",
        groupId: "worker",
        lifecycle: "draining",
        schedulable: false,
        version: "4.21.0",
        targetVersion: "4.22.24",
        progress: 0.2,
        power: "on",
        healthLed: "amber",
        capacityCpu: 16,
        allocatedCpu: 2,
      },
    ],
    workloads: [
      {
        id: "pg",
        name: "postgres",
        kind: "app",
        replicas: 1,
        cpuPerReplica: 2,
        disruption: { kind: "minAvailable", value: 1 },
        colorIndex: 5,
        availableReplicas: 1,
        sloTarget: 0.995,
      },
    ],
    pods: [{ id: "p1", workloadId: "pg", nodeId: "w1", phase: "running" }],
    components: [
      {
        id: "etcd",
        name: "etcd",
        group: "Runlevel 20",
        version: "4.22.24",
        available: true,
        progressing: false,
        degraded: false,
      },
    ],
    groups: [
      {
        id: "worker",
        name: "worker",
        nodeIds: ["w0", "w1"],
        paused: false,
        maxUnavailable: 1,
        updatedCount: 1,
        updatingCount: 1,
        degradedCount: 1,
      },
    ],
    alerts: [
      {
        id: "mcc",
        name: "MCCDrainError",
        severity: "warning",
        message: "Drain blocked for 1h0m0s",
        firedAtSimSeconds: 3600,
        nodeId: "w1",
      },
    ],
    caption: {
      title: "Drain blocked",
      body: "Waiting for PodDisruptionBudget.",
      term: { word: "PDB", meaning: "Protects minimum running replicas." },
    },
    ...overrides,
  };
}

describe("createUI", () => {
  let fakeDoc: ReturnType<typeof installFakeDocument>["fakeDocument"];
  let docListeners: ReturnType<typeof installFakeDocument>["docListeners"];
  let fakeStore: Map<string, string>;

  beforeEach(() => {
    const installed = installFakeDocument();
    fakeDoc = installed.fakeDocument;
    docListeners = installed.docListeners;
    fakeStore = installFakeStorage();
    (globalThis as unknown as { window?: unknown }).window = {
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
  });

  afterEach(() => {
    delete (globalThis as unknown as { document?: unknown }).document;
    delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it("renders catalog with coming soon cards, navigates to lesson page, and starts selected mode/scenario", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    ui.showTitle(SAMPLE_LESSONS);

    const titleScreen = root.findAll((n) => n.classList.contains("title-screen"))[0]!;
    expect(titleScreen.classList.contains("ui-hidden")).toBe(false);
    expect(titleScreen.textContent).toContain("Rackline Ops");
    expect(titleScreen.textContent).not.toContain("Working Title");
    expect(titleScreen.textContent).toContain("Coming soon");
    expect(titleScreen.textContent).toContain("New here? Start with Lesson 1");

    // Source on GitHub link preserves exact URL and MIT license pill
    const sourceLink = titleScreen.findAll((n) => n.classList.contains("catalog-source-link"))[0]!;
    expect(sourceLink.href).toBe("https://github.com/Dobbs3313/rackline-ops");
    expect(sourceLink.textContent).toContain("Source on GitHub");
    expect(sourceLink.textContent).toContain("MIT");

    // Card renders SVG artwork + accessible alt text and catalog meta
    const openShiftCard = titleScreen.findAll(
      (n) => n.getAttribute("data-lesson-id") === "openshift-upgrade",
    )[0]!;
    const cardArt = openShiftCard.findAll((n) => n.classList.contains("catalog-card-art"))[0]!;
    expect(cardArt.getAttribute("role")).toBe("img");
    expect(cardArt.getAttribute("aria-label")).toBeTruthy();
    expect(cardArt.innerHTML).toContain("<svg");
    expect(openShiftCard.textContent).toContain("~8 min · 2 scenarios · Walkthrough + Challenge");

    // Unavailable card is disabled and cannot be opened
    const unavailableCard = titleScreen.findAll(
      (n) => n.getAttribute("data-lesson-id") === "cf-upgrade",
    )[0]!;
    expect(unavailableCard.disabled).toBe(true);
    expect(unavailableCard.getAttribute("aria-disabled")).toBe("true");
    unavailableCard.click();
    expect(titleScreen.findAll((n) => n.classList.contains("lesson-hero"))).toHaveLength(0);

    // Clicking an available lesson card opens its lesson page
    openShiftCard.click();
    expect(titleScreen.findAll((n) => n.classList.contains("lesson-hero"))).toHaveLength(1);
    expect(titleScreen.textContent).toContain("What you'll learn");
    expect(titleScreen.textContent).toContain("Trace ClusterOperator updates across runlevels");
    expect(titleScreen.textContent).toContain("PodDisruptionBudgets");

    const scenario2Btn = titleScreen.findAll(
      (n) => n.classList.contains("lesson-scenario-item") && n.textContent.includes("PDB blocks drain"),
    )[0]!;
    scenario2Btn.click();
    expect(scenario2Btn.classList.contains("lesson-scenario-selected")).toBe(true);
    expect(scenario2Btn.getAttribute("aria-pressed")).toBe("true");

    const challengeBtn = titleScreen.findAll(
      (n) => n.getAttribute("data-start-mode") === "challenge",
    )[0]!;
    challengeBtn.click();

    expect(cb.onStartLesson).toHaveBeenCalledWith("openshift-upgrade", "challenge", "pdb-block");
    ui.dispose();
  });

  it("supports catalog search, chip filters, clear filters, and graceful fallback without catalog metadata", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    const noCatalogLesson: LessonDefinition = {
      id: "network-maintenance",
      title: "Top-of-Rack Switch Maintenance",
      platformId: "openshift",
      summary: "Upgrade redundant leaf switches without dropping cluster traffic.",
      available: true,
      scenarios: [{ id: "leaf-upgrade", hotkey: "1", title: "Rolling leaf upgrade", summary: "One leaf at a time" }],
      cluster: {
        fromVersion: "10.4.1",
        toVersion: "10.4.2",
        racks: [],
        machines: [],
        groups: [],
        workloads: [],
      },
    };

    ui.showTitle([...SAMPLE_LESSONS, noCatalogLesson]);
    const titleScreen = root.findAll((n) => n.classList.contains("title-screen"))[0]!;

    // All 3 cards shown initially
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-card"))).toHaveLength(3);

    // Fallback card omits level chip and minutes, formats platform fallback
    const fallbackCard = titleScreen.findAll(
      (n) => n.getAttribute("data-lesson-id") === "network-maintenance",
    )[0]!;
    expect(fallbackCard.textContent).toContain("OpenShift");
    expect(fallbackCard.findAll((n) => n.classList.contains("catalog-tag-level"))).toHaveLength(0);
    expect(fallbackCard.textContent).toContain("1 scenario · Walkthrough + Challenge");
    expect(fallbackCard.textContent).not.toContain("min");

    // Search box filters case-insensitively across skills/title and keeps the same input DOM node
    const searchInput = titleScreen.findAll((n) => n.classList.contains("catalog-search-input"))[0]!;
    searchInput.value = "poddisruption";
    searchInput.dispatchEvent({ type: "input" });
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-card"))).toHaveLength(1);
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-search-input"))[0]).toBe(searchInput);

    // Shortcuts 1-9, F, ? are ignored while typing in the search input
    const evF = fakeDoc.dispatchKey({ key: "f", target: searchInput as unknown as EventTarget });
    expect(evF.preventDefault).not.toHaveBeenCalled();
    const evQ = fakeDoc.dispatchKey({ key: "?", target: searchInput as unknown as EventTarget });
    expect(evQ.preventDefault).not.toHaveBeenCalled();

    // Clear filters resets search & shows all 3 cards again
    const clearBtn = titleScreen.findAll((n) => n.classList.contains("catalog-clear-btn"))[0]!;
    clearBtn.click();
    expect(searchInput.value).toBe("");
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-card"))).toHaveLength(3);

    // Platform + Level chip filtering narrows to 1 match, and impossible combo shows empty state
    const cfChip = titleScreen.findAll((n) => n.getAttribute("data-filter-platform") === "Cloud Foundry")[0]!;
    cfChip.click();
    expect(cfChip.getAttribute("aria-pressed")).toBe("true");
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-card"))).toHaveLength(1);

    const advChip = titleScreen.findAll((n) => n.getAttribute("data-filter-level") === "Advanced")[0]!;
    advChip.click();
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-card"))).toHaveLength(0);
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-empty"))).toHaveLength(1);

    // Empty state Clear filters resets everything
    const emptyClear = titleScreen.findAll((n) => n.classList.contains("catalog-clear-btn"))[0]!;
    emptyClear.click();
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-card"))).toHaveLength(3);

    // Fallback lesson page hides "What you'll learn" and "Skills" and starts cleanly
    const refreshedFallback = titleScreen.findAll(
      (n) => n.getAttribute("data-lesson-id") === "network-maintenance",
    )[0]!;
    refreshedFallback.click();
    expect(titleScreen.textContent).toContain("Top-of-Rack Switch Maintenance");
    expect(titleScreen.textContent).not.toContain("What you'll learn");
    expect(titleScreen.findAll((n) => n.classList.contains("lesson-skills-list"))).toHaveLength(0);
    expect(titleScreen.findAll((n) => n.classList.contains("lesson-body-single"))).toHaveLength(1);

    // Enter on lesson page starts walkthrough of selected scenario
    fakeDoc.dispatchKey({ key: "Enter" });
    expect(cb.onStartLesson).toHaveBeenCalledWith("network-maintenance", "walkthrough", "leaf-upgrade");

    ui.dispose();
  });

  it("returns to the lesson page with preserved scenario after exiting a run, and handles Esc, 1-9, Enter, and ? popover", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    // Initial showTitle opens Catalog home
    ui.showTitle(SAMPLE_LESSONS);
    const titleScreen = root.findAll((n) => n.classList.contains("title-screen"))[0]!;
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-grid"))).toHaveLength(1);

    // Starter pointer card opens Lesson 1
    const starterBtn = titleScreen.findAll((n) => n.classList.contains("catalog-starter-card"))[0]!;
    starterBtn.click();
    expect(titleScreen.findAll((n) => n.classList.contains("lesson-hero"))).toHaveLength(1);

    // Number key 2 selects scenario 2 on lesson page and updates the selected-scenario label above the play buttons
    const playCol = titleScreen.findAll((n) => n.classList.contains("lesson-play-col"))[0]!;
    expect(playCol.children[0]!.classList.contains("lesson-actions-section")).toBe(true);
    fakeDoc.dispatchKey({ key: "2" });
    const sc2 = titleScreen.findAll((n) => n.getAttribute("data-scenario-id") === "pdb-block")[0]!;
    expect(sc2.classList.contains("lesson-scenario-selected")).toBe(true);
    const selectedLabel = titleScreen.findAll((n) => n.classList.contains("lesson-selected-scenario-label"))[0]!;
    expect(selectedLabel.textContent).toContain("Scenario 2: PDB blocks drain");

    // Enter while focus is on "Take the challenge" button must NOT hijack to walkthrough
    const challengeBtn = titleScreen.findAll((n) => n.getAttribute("data-start-mode") === "challenge")[0]!;
    const enterOnChallenge = fakeDoc.dispatchKey({
      key: "Enter",
      target: challengeBtn as unknown as EventTarget,
    });
    expect(enterOnChallenge.preventDefault).not.toHaveBeenCalled();
    expect(cb.onStartLesson).not.toHaveBeenCalled();

    // ? toggles help popover; Esc closes popover WITHOUT leaving the lesson page
    fakeDoc.dispatchKey({ key: "?" });
    const popover = titleScreen.findAll((n) => n.classList.contains("catalog-help-popover"))[0]!;
    expect(popover.classList.contains("ui-hidden")).toBe(false);
    fakeDoc.dispatchKey({ key: "Escape" });
    expect(popover.classList.contains("ui-hidden")).toBe(true);
    expect(titleScreen.findAll((n) => n.classList.contains("lesson-hero"))).toHaveLength(1);

    // Clicking outside closes the help popover
    const helpBtn = titleScreen.findAll((n) => n.classList.contains("catalog-help-btn"))[0]!;
    helpBtn.click();
    expect(popover.classList.contains("ui-hidden")).toBe(false);
    fakeDoc.dispatchClick(titleScreen);
    expect(popover.classList.contains("ui-hidden")).toBe(true);

    // Start a run on scenario 2, then return via showTitle -> lands back on Lesson 1 with scenario 2 selected
    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "pdb-block");
    ui.showTitle(SAMPLE_LESSONS);
    expect(titleScreen.findAll((n) => n.classList.contains("lesson-hero"))).toHaveLength(1);
    const restoredSc2 = titleScreen.findAll((n) => n.getAttribute("data-scenario-id") === "pdb-block")[0]!;
    expect(restoredSc2.classList.contains("lesson-scenario-selected")).toBe(true);

    // Esc on lesson page returns to Catalog and focuses the card we came from
    fakeDoc.dispatchKey({ key: "Escape" });
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-grid"))).toHaveLength(1);
    const restoredCard = titleScreen.findAll((n) => n.getAttribute("data-lesson-id") === "openshift-upgrade")[0]!;
    expect(restoredCard.focusCount).toBeGreaterThanOrEqual(1);

    // Starter card hides gracefully when Lesson 1 is unavailable
    ui.showTitle([SAMPLE_LESSONS[1]!]);
    expect(titleScreen.findAll((n) => n.classList.contains("catalog-starter-card"))).toHaveLength(0);

    ui.dispose();
    expect(docListeners.get("keydown") ?? []).toHaveLength(0);
    expect(docListeners.get("click") ?? []).toHaveLength(0);
  });

  it("renders HUD, decision options, keyboard shortcuts, and debrief cleanly", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "pdb-block");
    const playback: PlaybackState = { playing: false, speed: 60, captionsOn: true, autoFollow: true };
    const snap = makeSnapshot({
      pendingDecision: {
        id: "fix-pdb",
        prompt: "worker-1 drain is blocked by postgres PDB. What do you do?",
        options: [
          { id: "scale", label: "Scale postgres to 2", detail: "Zero downtime" },
          { id: "relax", label: "Patch PDB minAvailable to 0", detail: "Brief outage" },
        ],
      },
    });

    ui.update(snap, playback);
    ui.handleEvents([{ type: "alert-fired", at: 3600, alert: snap.alerts[0]! }]);

    const hud = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    expect(hud.classList.contains("ui-hidden")).toBe(false);
    expect(hud.textContent).toContain("ClusterOperators");
    expect(hud.textContent).toContain("50% (1/2)");
    expect(hud.textContent).toContain("MCCDrainError");

    // Captions start Off by default; pressing C cycles to Compact and shows Glossary chip
    const captionCard = root.findAll((n) => n.classList.contains("caption-card"))[0]!;
    expect(captionCard.classList.contains("ui-hidden")).toBe(true);
    fakeDoc.dispatchKey({ key: "c" });
    expect(cb.onToggleCaptions).toHaveBeenCalledTimes(1);
    expect(captionCard.classList.contains("ui-hidden")).toBe(false);
    expect(captionCard.textContent).toContain("Glossary · PDB");

    // Click decision option
    const optBtn = hud.findAll(
      (n) => n.classList.contains("decision-option-btn") && n.textContent.includes("Scale postgres to 2"),
    )[0]!;
    optBtn.click();
    expect(cb.onAction).toHaveBeenCalledWith({
      type: "choose",
      decisionId: "fix-pdb",
      optionId: "scale",
    });

    // Keyboard shortcuts
    fakeDoc.dispatchKey({ key: " ", code: "Space" });
    expect(cb.onPlayPause).toHaveBeenCalledTimes(1);

    fakeDoc.dispatchKey({ key: "ArrowRight" });
    expect(cb.onNextStep).toHaveBeenCalledTimes(1);

    fakeDoc.dispatchKey({ key: "1" });
    expect(cb.onSelectScenario).toHaveBeenCalledWith("happy");

    fakeDoc.dispatchKey({ key: "r" });
    expect(cb.onRestart).toHaveBeenCalledTimes(1);

    // Debrief screen
    const report: ScoreReport = {
      availabilityByWorkload: { pg: 1.0 },
      sloMet: { pg: true },
      durationSimSeconds: 4200,
      mistakes: [{ decisionId: "fix-pdb", note: "Example mistake note" }],
      total: 95,
      debrief: [{ title: "Takeaway", body: "Always review PDBs before upgrade." }],
    };
    ui.showDebrief(report);

    // Subsequent finished update should not clobber debrief screen
    ui.update(makeSnapshot({ finished: true }), playback);
    const debrief = root.findAll((n) => n.classList.contains("debrief-screen"))[0]!;
    expect(debrief.classList.contains("ui-hidden")).toBe(false);
    expect(debrief.textContent).toContain("95/100");
    expect(debrief.textContent).toContain("SLO Met");
    expect(debrief.textContent).toContain("Example mistake note");

    const retryBtn = debrief.findAll((n) => n.tagName === "BUTTON" && n.textContent.includes("Retry"))[0]!;
    retryBtn.click();
    expect(cb.onRestart).toHaveBeenCalledTimes(2);

    fakeDoc.dispatchKey({ key: "Escape" });
    expect(cb.onExitToTitle).toHaveBeenCalledTimes(1);

    ui.dispose();
    expect(docListeners.get("keydown") ?? []).toHaveLength(0);
    expect(root.children).toHaveLength(0);
  });

  it("starts walkthrough mode with compact side panels at >=1600px and collapsed below 1600px, toggling via [ / ] and buttons", () => {
    // At >=1600px, panels start compact
    (globalThis as unknown as { window: { innerWidth: number } }).window.innerWidth = 1680;
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    ui.showTitle(SAMPLE_LESSONS);
    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: false, autoFollow: true };
    ui.update(makeSnapshot(), playback);

    const leftPanel = root.findAll((n) => n.classList.contains("hud-panel-left"))[0]!;
    const rightPanel = root.findAll((n) => n.classList.contains("hud-panel-right"))[0]!;

    expect(leftPanel.classList.contains("hud-panel-compact")).toBe(true);
    expect(rightPanel.classList.contains("hud-panel-compact")).toBe(true);

    // Toggle left panel via [ key -> expanded, then back to compact
    fakeDoc.dispatchKey({ key: "[", code: "BracketLeft" });
    expect(leftPanel.classList.contains("hud-panel-compact")).toBe(false);
    expect(leftPanel.classList.contains("hud-panel-collapsed")).toBe(false);
    expect(rightPanel.classList.contains("hud-panel-compact")).toBe(true);

    fakeDoc.dispatchKey({ key: "[", code: "BracketLeft" });
    expect(leftPanel.classList.contains("hud-panel-compact")).toBe(true);

    // Toggle right panel via ] key -> expanded, then back to compact via button
    fakeDoc.dispatchKey({ key: "]", code: "BracketRight" });
    expect(rightPanel.classList.contains("hud-panel-compact")).toBe(false);

    const rightSummaryBtn = rightPanel.findAll(
      (n) => n.tagName === "BUTTON" && n.textContent.includes("Summary"),
    )[0]!;
    rightSummaryBtn.click();
    expect(rightPanel.classList.contains("hud-panel-compact")).toBe(true);

    ui.dispose();

    // Below 1600px on a fresh session, panels start collapsed to slim tabs and [ / ] opens them
    fakeStore.clear();
    (globalThis as unknown as { window: { innerWidth: number } }).window.innerWidth = 1440;
    const rootNarrow = new FakeNode("div");
    const uiNarrow = createUI(rootNarrow as unknown as HTMLElement, cb);
    uiNarrow.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    uiNarrow.update(makeSnapshot(), playback);
    const leftNarrow = rootNarrow.findAll((n) => n.classList.contains("hud-panel-left"))[0]!;
    const rightNarrow = rootNarrow.findAll((n) => n.classList.contains("hud-panel-right"))[0]!;
    expect(leftNarrow.classList.contains("hud-panel-collapsed")).toBe(true);
    expect(rightNarrow.classList.contains("hud-panel-collapsed")).toBe(true);

    fakeDoc.dispatchKey({ key: "[", code: "BracketLeft" });
    expect(leftNarrow.classList.contains("hud-panel-compact")).toBe(true);
    expect(leftNarrow.classList.contains("hud-panel-collapsed")).toBe(false);
    uiNarrow.dispose();
  });

  it("hides versions and machine counts for unavailable lessons and renders VM vocabularies + operation log panel with L toggle", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    const lessonsWithHiddenMeta = [
      ...SAMPLE_LESSONS,
    ];
    lessonsWithHiddenMeta[1] = {
      ...SAMPLE_LESSONS[1]!,
      cluster: {
        ...SAMPLE_LESSONS[1]!.cluster,
        fromVersion: "9.8.7-hidden",
        toVersion: "9.9.9-hidden",
        machines: [
          {
            id: "hidden-m1",
            name: "hidden-m1",
            role: "worker",
            groupId: "w",
            rackId: "r1",
            slotU: 10,
            formFactor: "2U",
            model: "2U",
            capacityCpu: 8,
          },
        ],
      },
    };
    ui.showTitle(lessonsWithHiddenMeta);
    const unavailableCard = root.findAll((n) => n.classList.contains("catalog-card-unavailable"))[0]!;
    expect(unavailableCard.textContent).toContain("Coming soon");
    expect(unavailableCard.textContent).not.toContain("9.8.7-hidden");
    expect(unavailableCard.textContent).not.toContain("1 servers");

    // Start walkthrough on VM-style snapshot with optional vocabulary & operationLog
    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    ui.update(
      makeSnapshot({
        platformName: "Cloud Foundry",
        vocabulary: {
          node: "VM",
          group: "Instance group",
          component: "Tile",
          drain: "Drain",
          disruptionRule: "none (Diego evacuation)",
          host: "vSphere host",
          workloadInstance: "App instance",
          operation: "Apply Changes",
        },
        groups: [
          {
            id: "worker",
            name: "diego_cell",
            maxUnavailable: 2,
            paused: false,
            nodeIds: ["w0", "w1"],
            updatedCount: 1,
            updatingCount: 1,
            degradedCount: 0,
            order: 1,
            canaries: 1,
            phase: "canaries",
            currentZone: "z1",
          },
        ],
        operationLog: [
          { at: 10, text: "Task 10 | Starting Apply Changes" },
          { at: 40, level: "error", text: "Error: rep failed on diego_cell/0" },
        ],
      }),
      { playing: true, speed: 60, captionsOn: true, autoFollow: true },
    );

    const hud = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    expect(hud.textContent).toContain("Apply Changes Log");
    expect(hud.textContent).toContain("canary in z1");
    expect(hud.textContent).toContain("App instances & Capacity");

    const opLogPanel = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    expect(opLogPanel.classList.contains("ui-hidden")).toBe(false);
    expect(opLogPanel.classList.contains("op-log-collapsed")).toBe(true);
    expect(opLogPanel.findAll((n) => n.classList.contains("op-log-line-error"))).toHaveLength(1);

    // L hotkey toggles collapsed <-> expanded
    fakeDoc.dispatchKey({ key: "l" });
    expect(opLogPanel.classList.contains("op-log-expanded")).toBe(true);
    fakeDoc.dispatchKey({ key: "L" });
    expect(opLogPanel.classList.contains("op-log-collapsed")).toBe(true);

    ui.dispose();
  });

  it("renders Follow toggle with A shortcut, title help entry, manual preset clicks, and follow-off notice", () => {
    vi.useFakeTimers();
    try {
      const root = new FakeNode("div");
      const cb = makeCallbacks();
      const ui = createUI(root as unknown as HTMLElement, cb);

      ui.showTitle(SAMPLE_LESSONS);
      const helpBtn = root.findAll((n) => n.classList.contains("catalog-help-btn"))[0]!;
      helpBtn.click();
      const helpPopover = root.findAll((n) => n.classList.contains("catalog-help-popover"))[0]!;
      expect(helpPopover.classList.contains("ui-hidden")).toBe(false);
      expect(helpPopover.textContent).toContain("Follow");

      ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
      ui.update(makeSnapshot(), { playing: true, speed: 60, captionsOn: true, autoFollow: true });

      const followBtn = root.findAll(
        (n) => n.tagName === "BUTTON" && n.textContent.includes("Follow:"),
      )[0]!;
      expect(followBtn.textContent).toContain("Follow: On");
      expect(followBtn.textContent).toContain("A");
      expect(followBtn.getAttribute("aria-pressed")).toBe("true");
      expect(followBtn.title).toContain("(A)");

      // Button click & A / a keyboard shortcut call onToggleAutoFollow
      followBtn.click();
      fakeDoc.dispatchKey({ key: "a" });
      fakeDoc.dispatchKey({ key: "A" });
      expect(cb.onToggleAutoFollow).toHaveBeenCalledTimes(3);

      // Camera preset buttons trigger onCameraPreset for Whole room / Control plane / Workers
      const roomBtn = root.findAll(
        (n) => n.tagName === "BUTTON" && n.textContent.includes("Whole room"),
      )[0]!;
      const cpBtn = root.findAll(
        (n) => n.tagName === "BUTTON" && n.textContent.includes("Control plane"),
      )[0]!;
      const workersBtn = root.findAll(
        (n) => n.tagName === "BUTTON" && n.textContent.includes("Workers"),
      )[0]!;
      roomBtn.click();
      cpBtn.click();
      workersBtn.click();
      expect(cb.onCameraPreset).toHaveBeenNthCalledWith(1, "room");
      expect(cb.onCameraPreset).toHaveBeenNthCalledWith(2, "control-plane");
      expect(cb.onCameraPreset).toHaveBeenNthCalledWith(3, "workers");

      // Show notice when Follow turns off; clear on auto-timeout or Follow: On update
      ui.update(makeSnapshot(), { playing: true, speed: 60, captionsOn: true, autoFollow: false });
      expect(followBtn.textContent).toContain("Follow: Off");
      expect(followBtn.getAttribute("aria-pressed")).toBe("false");

      ui.showFollowNotice("Follow off — press A to follow again");
      const notice = root.findAll((n) => n.classList.contains("follow-notice"))[0]!;
      expect(notice.classList.contains("ui-hidden")).toBe(false);
      expect(notice.textContent).toBe("Follow off — press A to follow again");

      vi.advanceTimersByTime(5100);
      expect(notice.classList.contains("ui-hidden")).toBe(true);

      // Notice is immediately dismissed if Follow turns back On
      ui.showFollowNotice("Follow off — press A to follow again");
      expect(notice.classList.contains("ui-hidden")).toBe(false);
      ui.update(makeSnapshot(), { playing: true, speed: 60, captionsOn: true, autoFollow: true });
      expect(notice.classList.contains("ui-hidden")).toBe(true);

      ui.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps terminal collapsed by default in walkthrough, preserves command prompt in strip, and auto-opens only for challenge command decisions", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: false, autoFollow: true };

    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    ui.update(
      makeSnapshot({
        vocabulary: {
          node: "Node",
          group: "Node Group",
          component: "Component",
          drain: "Drain",
          disruptionRule: "PodDisruptionBudget",
          operation: "Upgrade",
        },
        operationLog: [
          { at: 10, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo tool upgrade plan" },
          { at: 12, kind: "output", text: "COMPONENT  CURRENT  TARGET" },
          { at: 14, kind: "output", level: "warning", text: "warning: retrying eviction" },
          { at: 16, kind: "output", level: "error", text: "error: cannot evict pod" },
        ],
      }),
      playback,
    );

    const opLogPanel = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    expect(opLogPanel.classList.contains("ui-hidden")).toBe(false);
    expect(opLogPanel.classList.contains("op-log-terminal")).toBe(true);
    // Walkthrough NEVER auto-opens the terminal
    expect(opLogPanel.classList.contains("op-log-collapsed")).toBe(true);
    expect(opLogPanel.classList.contains("op-log-expanded")).toBe(false);

    // Collapsed strip shows newest line + count
    const strip = opLogPanel.findAll((n) => n.classList.contains("op-log-strip"))[0]!;
    expect(strip.textContent).toContain("error: cannot evict pod");
    expect(strip.textContent).toContain("4 lines");

    // When newest line is a command, collapsed strip preserves admin@cp-0:~$ prompt
    ui.update(
      makeSnapshot({
        operationLog: [
          { at: 10, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo tool upgrade plan" },
          { at: 20, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo tool upgrade apply" },
        ],
      }),
      playback,
    );
    expect(strip.textContent).toContain("admin@cp-0:~$");
    expect(strip.textContent).toContain("sudo tool upgrade apply");

    // Manual L toggle opens and collapses cleanly
    fakeDoc.dispatchKey({ key: "l" });
    expect(opLogPanel.classList.contains("op-log-expanded")).toBe(true);
    fakeDoc.dispatchKey({ key: "L" });
    expect(opLogPanel.classList.contains("op-log-collapsed")).toBe(true);

    // Challenge mode: pending command decision auto-opens, and answering auto-collapses
    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");
    ui.update(
      makeSnapshot({
        operationLog: [
          { at: 10, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo tool upgrade plan" },
        ],
      }),
      playback,
    );
    expect(opLogPanel.classList.contains("op-log-collapsed")).toBe(true);

    ui.update(
      makeSnapshot({
        operationLog: [
          { at: 10, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo tool upgrade plan" },
        ],
        pendingDecision: {
          id: "cmd-1",
          style: "command",
          shellPrompt: "admin@cp-0:~$",
          prompt: "Pick the next upgrade command",
          options: [{ id: "apply", label: "sudo tool upgrade apply" }],
        },
      }),
      playback,
    );
    expect(opLogPanel.classList.contains("op-log-expanded")).toBe(true);
    const hudLayer = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    expect(hudLayer.classList.contains("hud-decision-with-terminal")).toBe(true);

    // Decision resolved -> auto-collapses back because it was auto-opened
    ui.update(
      makeSnapshot({
        operationLog: [
          { at: 10, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo tool upgrade plan" },
          { at: 20, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo tool upgrade apply" },
        ],
        pendingDecision: undefined,
      }),
      playback,
    );
    expect(opLogPanel.classList.contains("op-log-collapsed")).toBe(true);
    expect(hudLayer.classList.contains("hud-decision-with-terminal")).toBe(false);

    ui.dispose();
  });

  it("renders command-picker dialog with prompt, mouse click, Arrow/Enter and 1-5 navigation without scenario hotkey collision", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: false, speed: 60, captionsOn: true, autoFollow: false };

    const multiScenarioLesson: LessonDefinition = {
      ...SAMPLE_LESSONS[0]!,
      id: "cli-upgrade",
      scenarios: [
        { id: "s1", hotkey: "1", title: "Happy", summary: "" },
        { id: "s2", hotkey: "2", title: "Repo", summary: "" },
        { id: "s3", hotkey: "3", title: "Skip", summary: "" },
        { id: "s4", hotkey: "4", title: "PDB", summary: "" },
        { id: "s5", hotkey: "5", title: "Flags", summary: "" },
        { id: "s6", hotkey: "6", title: "Rollback", summary: "" },
      ],
    };

    ui.startRun(multiScenarioLesson, "challenge", "s1");

    const commandDecisionSnap = makeSnapshot({
      pendingDecision: {
        id: "cmd-step-1",
        prompt: "Pick the next command to run on cp-0:",
        style: "command",
        shellPrompt: "admin@cp-0:~$",
        options: [
          { id: "opt-plan", label: "sudo tool upgrade plan", detail: "Check upgrade plan" },
          { id: "opt-apply", label: "sudo tool upgrade apply v1.37.3", detail: "Apply control plane upgrade" },
          { id: "opt-node", label: "sudo tool upgrade node", detail: "Secondary node command" },
          { id: "opt-drain", label: "tool drain cp-0 --ignore-daemonsets", detail: "Drain node" },
        ],
      },
    });
    ui.update(commandDecisionSnap, playback);

    const dialog = root.findAll((n) => n.classList.contains("decision-dialog"))[0]!;
    expect(dialog.classList.contains("ui-hidden")).toBe(false);
    expect(dialog.classList.contains("decision-dialog-command")).toBe(true);
    expect(dialog.findAll((n) => n.classList.contains("decision-shell-prompt"))[0]!.textContent).toBe(
      "admin@cp-0:~$",
    );

    const cmdButtons = dialog.findAll((n) => n.classList.contains("decision-command-btn"));
    expect(cmdButtons).toHaveLength(4);
    expect(cmdButtons[0]!.classList.contains("decision-option-selected")).toBe(true);
    expect(cmdButtons[0]!.getAttribute("aria-selected")).toBe("true");

    // ArrowDown -> option 1, ArrowUp -> option 0, ArrowUp (wrap) -> option 3, ArrowDown (wrap) -> option 0, ArrowDown -> option 1
    fakeDoc.dispatchKey({ key: "ArrowDown" });
    expect(cmdButtons[1]!.classList.contains("decision-option-selected")).toBe(true);
    expect(cmdButtons[0]!.classList.contains("decision-option-selected")).toBe(false);

    fakeDoc.dispatchKey({ key: "ArrowUp" });
    expect(cmdButtons[0]!.classList.contains("decision-option-selected")).toBe(true);

    fakeDoc.dispatchKey({ key: "ArrowUp" });
    expect(cmdButtons[3]!.classList.contains("decision-option-selected")).toBe(true);

    // Enter confirms currently highlighted option (index 3)
    fakeDoc.dispatchKey({ key: "Enter" });
    expect(cb.onAction).toHaveBeenLastCalledWith({
      type: "choose",
      decisionId: "cmd-step-1",
      optionId: "opt-drain",
    });

    // Number key "2" picks option index 1 and does NOT trigger global scenario hotkey 2
    const ev2 = fakeDoc.dispatchKey({ key: "2" });
    expect(ev2.preventDefault).toHaveBeenCalled();
    expect(cb.onAction).toHaveBeenLastCalledWith({
      type: "choose",
      decisionId: "cmd-step-1",
      optionId: "opt-apply",
    });
    expect(cb.onSelectScenario).not.toHaveBeenCalled();

    // Number key "6" (beyond option count) ALSO does NOT trigger scenario hotkey 6 while dialog is open
    fakeDoc.dispatchKey({ key: "6" });
    expect(cb.onSelectScenario).not.toHaveBeenCalled();

    // Mouse click picks the clicked command
    cmdButtons[2]!.click();
    expect(cb.onAction).toHaveBeenLastCalledWith({
      type: "choose",
      decisionId: "cmd-step-1",
      optionId: "opt-node",
    });

    // Once decision closes, global scenario hotkeys resume normally
    ui.update(makeSnapshot({ pendingDecision: undefined }), playback);
    expect(dialog.classList.contains("ui-hidden")).toBe(true);
    expect(dialog.classList.contains("decision-dialog-command")).toBe(false);

    fakeDoc.dispatchKey({ key: "6" });
    expect(cb.onSelectScenario).toHaveBeenCalledWith("s6");

    // Standard choice dialog (style omitted or "choice") remains unchanged
    ui.update(
      makeSnapshot({
        pendingDecision: {
          id: "choice-step",
          prompt: "Choose strategy",
          style: "choice",
          options: [{ id: "a", label: "Option A" }],
        },
      }),
      playback,
    );
    expect(dialog.classList.contains("decision-dialog-command")).toBe(false);
    expect(dialog.findAll((n) => n.classList.contains("decision-terminal-frame"))).toHaveLength(0);
    expect(dialog.textContent).toContain("Admin Decision Required");

    ui.dispose();
  });

  it("renders per-node control-plane component versions in right panel without polluting left panel or lessons 1-2", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: true, autoFollow: true };

    // Lesson 1 (OpenShift) snapshot: no per-node component widgets rendered
    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");
    ui.update(makeSnapshot(), playback);
    const rightPanel = root.findAll((n) => n.classList.contains("hud-panel-right"))[0]!;
    const leftPanel = root.findAll((n) => n.classList.contains("hud-panel-left"))[0]!;
    expect(rightPanel.findAll((n) => n.classList.contains("node-comp-row"))).toHaveLength(0);
    expect(rightPanel.findAll((n) => n.classList.contains("node-comp-compact-summary"))).toHaveLength(0);

    // Snapshot with per-node control-plane components ("node:<id>") alongside cluster-wide components
    ui.update(
      makeSnapshot({
        fromVersion: "1.36.7",
        toVersion: "1.37.3",
        clusterVersion: "1.36.7",
        nodes: [
          {
            id: "cp-0",
            name: "cp-0",
            role: "control-plane",
            groupId: "cp",
            lifecycle: "ready",
            schedulable: false,
            version: "v1.37.3",
            power: "on",
            healthLed: "green",
            capacityCpu: 8,
            allocatedCpu: 2,
          },
          {
            id: "cp-1",
            name: "cp-1",
            role: "control-plane",
            groupId: "cp",
            lifecycle: "updating",
            schedulable: false,
            version: "v1.36.7",
            targetVersion: "v1.37.3",
            power: "on",
            healthLed: "amber",
            capacityCpu: 8,
            allocatedCpu: 2,
            activity: "admin shell: upgrade node",
          },
          {
            id: "w-0",
            name: "worker-0",
            role: "worker",
            groupId: "workers",
            lifecycle: "ready",
            schedulable: true,
            version: "v1.36.7",
            power: "on",
            healthLed: "green",
            capacityCpu: 16,
            allocatedCpu: 4,
          },
        ],
        groups: [
          {
            id: "cp",
            name: "control-plane",
            nodeIds: ["cp-0", "cp-1"],
            paused: false,
            maxUnavailable: 1,
            updatedCount: 1,
            updatingCount: 1,
            degradedCount: 0,
          },
          {
            id: "workers",
            name: "workers",
            nodeIds: ["w-0"],
            paused: false,
            maxUnavailable: 1,
            updatedCount: 0,
            updatingCount: 0,
            degradedCount: 0,
          },
        ],
        components: [
          {
            id: "apiserver",
            name: "api-server",
            group: "Control Plane",
            version: "v1.36.7 / v1.37.3 (1/2)",
            available: true,
            progressing: true,
            degraded: false,
            message: "Target: v1.37.3",
          },
          {
            id: "dns",
            name: "dns-addon",
            group: "Addons",
            version: "v1.13.1",
            available: true,
            progressing: false,
            degraded: false,
            message: "Target: v1.14.6",
          },
          {
            id: "cp-0/apiserver",
            name: "api-server",
            group: "node:cp-0",
            version: "v1.37.3",
            available: true,
            progressing: false,
            degraded: false,
            message: "Target: v1.37.3",
          },
          {
            id: "cp-0/etcd",
            name: "state-store",
            group: "node:cp-0",
            version: "3.7.0-0",
            available: true,
            progressing: false,
            degraded: false,
            message: "Target: 3.7.0-0",
          },
          {
            id: "cp-1/apiserver",
            name: "api-server",
            group: "node:cp-1",
            version: "v1.36.7",
            available: true,
            progressing: true,
            degraded: false,
            message: "Target: v1.37.3",
          },
        ],
      }),
      playback,
    );

    // Left panel only has the 2 cluster-level groups ("Control Plane" and "Addons") — no "node:cp-0"
    const leftGroupHeaders = leftPanel.findAll((n) => n.classList.contains("comp-group-header"));
    expect(leftGroupHeaders).toHaveLength(2);
    expect(leftPanel.textContent).not.toContain("node:cp-0");
    expect(leftPanel.textContent).toContain("0/2 updated");

    // Right panel renders per-node component rows for cp-0 and cp-1 (and NOT for worker-0)
    const nodeCompRows = rightPanel.findAll((n) => n.classList.contains("node-comp-row"));
    expect(nodeCompRows).toHaveLength(2);
    expect(nodeCompRows[0]!.textContent).toContain("api-server");
    expect(nodeCompRows[0]!.textContent).toContain("v1.37.3");
    expect(nodeCompRows[0]!.textContent).toContain("state-store");
    expect(nodeCompRows[0]!.textContent).toContain("3.7.0-0");
    expect(nodeCompRows[1]!.textContent).toContain("v1.36.7");

    // Compact summary is also present for walkthrough compact mode
    const compactSummaries = rightPanel.findAll((n) => n.classList.contains("node-comp-compact-summary"));
    expect(compactSummaries).toHaveLength(1);
    expect(compactSummaries[0]!.textContent).toContain("cp-0");
    expect(compactSummaries[0]!.textContent).toContain("cp-1");
    expect(compactSummaries[0]!.textContent).not.toContain("worker-0");

    ui.dispose();
  });

  it("renders datastore quorum meter and member list only when snapshot.datastore is defined", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: true, autoFollow: true };

    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    ui.update(makeSnapshot(), playback);

    const datastoreCard = root.findAll((n) => n.classList.contains("datastore-card"))[0]!;
    expect(datastoreCard.classList.contains("ui-hidden")).toBe(true);

    // Update with datastore state: 2 of 3 (no-tolerance) with leader, unhealthy, and message
    ui.update(
      makeSnapshot({
        datastore: {
          kind: "etcd",
          quorum: "no-tolerance",
          message: "2 of 3 members are available, cp-1 is unhealthy",
          members: [
            { nodeId: "cp-0", name: "etcd-cp-0", healthy: true, isLeader: true },
            { nodeId: "cp-1", name: "etcd-cp-1", healthy: false, isLeader: false },
            { nodeId: "cp-2", name: "etcd-cp-2", healthy: true, isLeader: false },
          ],
        },
      }),
      playback,
    );

    expect(datastoreCard.classList.contains("ui-hidden")).toBe(false);
    expect(datastoreCard.classList.contains("datastore-quorum-no-tolerance")).toBe(true);
    expect(datastoreCard.textContent).toContain("etcd");
    expect(datastoreCard.textContent).toContain("2 of 3 — no failure tolerance");
    expect(datastoreCard.textContent).toContain("2 of 3 members are available, cp-1 is unhealthy");
    expect(datastoreCard.textContent).toContain("etcd-cp-0");
    expect(datastoreCard.textContent).toContain("cp-0");
    expect(datastoreCard.textContent).toContain("Leader");
    expect(datastoreCard.textContent).toContain("Unhealthy");

    const leaderBadges = datastoreCard.findAll((n) => n.classList.contains("datastore-leader-badge"));
    expect(leaderBadges).toHaveLength(1);
    const meterSegs = datastoreCard.findAll((n) => n.classList.contains("datastore-meter-seg"));
    expect(meterSegs).toHaveLength(3);

    // Update with removed member and quorum lost
    ui.update(
      makeSnapshot({
        datastore: {
          kind: "etcd",
          quorum: "lost",
          members: [
            { nodeId: "cp-0", name: "cp-0", healthy: true, isLeader: false },
            { nodeId: "cp-1", name: "cp-1", healthy: false, isLeader: false, removed: true },
            { nodeId: "cp-2", name: "cp-2", healthy: false, isLeader: false },
          ],
        },
      }),
      playback,
    );
    expect(datastoreCard.classList.contains("datastore-quorum-lost")).toBe(true);
    expect(datastoreCard.textContent).toContain("Quorum lost (1 of 2)");
    const removedRows = datastoreCard.findAll((n) => n.classList.contains("datastore-member-removed"));
    expect(removedRows).toHaveLength(1);
    expect(removedRows[0]!.textContent).toContain("Removed");

    ui.dispose();
  });

  it("renders backup markers with usable/unusable tooltips and handles cluster-restored events cleanly", () => {
    vi.useFakeTimers();
    try {
      const root = new FakeNode("div");
      const cb = makeCallbacks();
      const ui = createUI(root as unknown as HTMLElement, cb);
      const playback: PlaybackState = { playing: true, speed: 60, captionsOn: true, autoFollow: true };

      ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
      ui.update(makeSnapshot(), playback);

      const backupsStrip = root.findAll((n) => n.classList.contains("timeline-backups"))[0]!;
      expect(backupsStrip.classList.contains("ui-hidden")).toBe(true);

      const snapWithBackups = makeSnapshot({
        workloads: [
          {
            id: "pg",
            name: "postgres",
            kind: "app",
            replicas: 1,
            cpuPerReplica: 2,
            colorIndex: 5,
            availableReplicas: 1,
          },
          {
            id: "post-app",
            name: "analytics-job",
            kind: "app",
            replicas: 1,
            cpuPerReplica: 1,
            colorIndex: 2,
            availableReplicas: 1,
            createdAtSimSeconds: 500,
          },
        ],
        backups: [
          {
            id: "bk-old",
            label: "snapshot_2026-12-06_080000.db",
            takenAtSimSeconds: -7200,
            version: "4.22.20",
            location: "cp-0:/home/core/assets/backup",
            usable: false,
            reason: "taken on 4.22.20; restore needs the same z-stream",
          },
          {
            id: "bk-good",
            label: "snapshot_2026-12-07_190035.db",
            takenAtSimSeconds: 180,
            version: "4.22.24",
            location: "off-cluster",
            usable: true,
          },
        ],
      });
      ui.update(snapWithBackups, playback);

      expect(backupsStrip.classList.contains("ui-hidden")).toBe(false);
      const markers = backupsStrip.findAll((n) => n.classList.contains("backup-marker"));
      expect(markers).toHaveLength(2);

      // Unusable marker
      expect(markers[0]!.classList.contains("backup-marker-unusable")).toBe(true);
      expect(markers[0]!.textContent).toContain("snapshot_2026-12-06_080000.db");
      expect(markers[0]!.textContent).toContain("4.22.20");
      expect(markers[0]!.textContent).toContain("-2h 00m");
      expect(markers[0]!.textContent).toContain("Unusable");
      expect(markers[0]!.title).toContain("taken on 4.22.20; restore needs the same z-stream");
      expect(markers[0]!.getAttribute("aria-label")).toContain(
        "taken on 4.22.20; restore needs the same z-stream",
      );

      // Tooltip contains reason text
      const tooltips = backupsStrip.findAll((n) => n.classList.contains("backup-marker-tooltip"));
      expect(tooltips).toHaveLength(2);
      expect(tooltips[0]!.textContent).toContain("taken on 4.22.20; restore needs the same z-stream");

      // Usable marker
      expect(markers[1]!.classList.contains("backup-marker-usable")).toBe(true);
      expect(markers[1]!.textContent).toContain("snapshot_2026-12-07_190035.db");
      expect(markers[1]!.textContent).toContain("4.22.24");
      expect(markers[1]!.textContent).toContain("off-cluster");
      expect(markers[1]!.textContent).toContain("00:03:00");

      // Emit cluster-restored event -> marks backup restored and displays restore notice banner
      ui.handleEvents([
        {
          type: "cluster-restored",
          at: 900,
          backupId: "bk-good",
          removedWorkloadIds: ["post-app"],
        },
      ]);

      const restoredMarkers = backupsStrip.findAll((n) => n.classList.contains("backup-marker-restored"));
      expect(restoredMarkers).toHaveLength(1);
      expect(restoredMarkers[0]!.textContent).toContain("Restored");

      const restoreNotice = root.findAll((n) => n.classList.contains("restore-notice"))[0]!;
      expect(restoreNotice.classList.contains("ui-hidden")).toBe(false);
      expect(restoreNotice.textContent).toContain("snapshot_2026-12-07_190035.db");
      expect(restoreNotice.textContent).toContain("analytics-job");

      // Dismiss button clears restore notice
      const dismissBtn = restoreNotice.findAll((n) => n.classList.contains("restore-notice-dismiss"))[0]!;
      dismissBtn.click();
      expect(restoreNotice.classList.contains("ui-hidden")).toBe(true);

      ui.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders per-host SSH session tabs, host filtering, host badges, and root/host command-picker prompt", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: false, speed: 60, captionsOn: true, autoFollow: false };

    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");

    // Single-host terminal (lesson 3 style): no host tabs bar shown
    ui.update(
      makeSnapshot({
        operationLog: [
          { at: 10, kind: "command", shellPrompt: "admin@cp-0:~$", text: "sudo tool upgrade plan" },
          { at: 12, kind: "output", text: "plan ok" },
        ],
      }),
      playback,
    );
    const opLogPanel = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    const hostTabsBar = opLogPanel.findAll((n) => n.classList.contains("op-log-host-tabs"))[0]!;
    expect(hostTabsBar.classList.contains("ui-hidden")).toBe(true);
    const activeHostBadge = opLogPanel.findAll((n) => n.classList.contains("op-log-active-host"))[0]!;
    expect(activeHostBadge.classList.contains("ui-hidden")).toBe(false);
    expect(activeHostBadge.textContent).toContain("cp-0");

    // Multi-host terminal (workstation + cp-0 debug shell + cp-1 SSH) + command picker on sh-4.4#
    ui.update(
      makeSnapshot({
        operationLog: [
          { at: 10, kind: "command", shellPrompt: "[admin@workstation ~]$", text: "oc debug --as-root node/cp-0" },
          { at: 12, kind: "output", text: "Starting pod/cp-0-debug" },
          { at: 15, kind: "command", shellPrompt: "sh-4.4#", text: "chroot /host" },
          { at: 20, kind: "command", shellPrompt: "sh-4.4#", text: "/usr/local/bin/cluster-backup.sh /home/core/assets/backup" },
          { at: 22, kind: "output", text: "Snapshot saved" },
          { at: 30, kind: "command", shellPrompt: "[core@cp-1 ~]$", text: "sudo -E /usr/local/bin/disable-etcd.sh" },
          { at: 32, kind: "output", level: "warning", text: "Disabling etcd static pod" },
        ],
        pendingDecision: {
          id: "dr-cmd",
          prompt: "Run the next recovery command on cp-1:",
          style: "command",
          shellPrompt: "[root@cp-1 /]#",
          options: [
            { id: "opt-1", label: "/usr/local/bin/disable-etcd.sh", detail: "Stop etcd on cp-1" },
          ],
        },
      }),
      playback,
    );

    expect(hostTabsBar.classList.contains("ui-hidden")).toBe(false);
    const tabs = hostTabsBar.findAll((n) => n.classList.contains("op-log-host-tab"));
    // "All hosts" + workstation + cp-0 + cp-1
    expect(tabs).toHaveLength(4);
    expect(tabs[0]!.textContent).toContain("All hosts");
    expect(tabs[1]!.textContent).toContain("workstation");
    expect(tabs[2]!.textContent).toContain("cp-0");
    expect(tabs[3]!.textContent).toContain("cp-1");

    // All-hosts view displays host dividers & host badges on commands
    expect(opLogPanel.findAll((n) => n.classList.contains("op-log-host-divider"))).toHaveLength(3);
    expect(opLogPanel.findAll((n) => n.classList.contains("op-log-host-badge"))).toHaveLength(4);
    expect(opLogPanel.findAll((n) => n.classList.contains("op-log-line"))).toHaveLength(7);

    // Click cp-1 tab -> filters terminal to only cp-1 lines (1 command + 1 output)
    tabs[3]!.click();
    const filteredLines = opLogPanel.findAll((n) => n.classList.contains("op-log-line"));
    expect(filteredLines).toHaveLength(2);
    expect(filteredLines[0]!.textContent).toContain("disable-etcd.sh");
    expect(filteredLines[1]!.textContent).toContain("Disabling etcd static pod");

    // Click All hosts tab -> restores all 7 lines
    const refreshedTabs = hostTabsBar.findAll((n) => n.classList.contains("op-log-host-tab"));
    refreshedTabs[0]!.click();
    expect(opLogPanel.findAll((n) => n.classList.contains("op-log-line"))).toHaveLength(7);

    // Command picker shows parsed host badge and '#' caret for root shell prompt
    const dialog = root.findAll((n) => n.classList.contains("decision-dialog"))[0]!;
    expect(dialog.findAll((n) => n.classList.contains("decision-host-badge"))[0]!.textContent).toContain("cp-1");
    expect(dialog.findAll((n) => n.classList.contains("decision-shell-prompt"))[0]!.textContent).toBe("[root@cp-1 /]#");
    expect(dialog.findAll((n) => n.classList.contains("decision-command-caret"))[0]!.textContent).toBe("#");

    ui.dispose();
  });

  it("renders Certificates panel and Expiry Timeline when snapshot.certificates is present, leaving lessons 1-4 unchanged when absent", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: false, speed: 60, captionsOn: true, autoFollow: false };

    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");

    // 1. Lessons 1-4 snapshot without certificates: Control Plane visible, certs hidden
    ui.update(makeSnapshot(), playback);
    const hudLayer = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    const leftPanel = root.findAll((n) => n.classList.contains("hud-panel-left"))[0]!;
    const leftTitle = leftPanel.findAll((n) => n.classList.contains("hud-panel-title"))[0]!;
    const certsPanel = leftPanel.findAll((n) => n.classList.contains("certs-panel"))[0]!;
    const cpSummary = leftPanel.findAll((n) => n.classList.contains("cp-summary-card"))[0]!;

    expect(hudLayer.classList.contains("hud-has-certs")).toBe(false);
    expect(leftPanel.classList.contains("hud-panel-certs")).toBe(false);
    expect(leftTitle.textContent).toBe("Control Plane");
    expect(certsPanel.classList.contains("ui-hidden")).toBe(true);
    expect(cpSummary.classList.contains("ui-hidden")).toBe(false);

    // 2. Snapshot with certificates (active CA, transitional CA, expired CA, configurable leaf)
    const day = 86400;
    const simSeconds = 200 * day;
    ui.update(
      makeSnapshot({
        simSeconds,
        certificates: [
          {
            id: "ca-old",
            name: "Platform Root CA",
            kind: "ca",
            location: "ops_manager",
            configurable: false,
            deployments: ["p-bosh", "cf"],
            propagation: "2 of 2",
            rotationStatus: "Ready to activate new CA",
            expiresAtSimSeconds: simSeconds + 300 * day,
            active: true,
            transitional: false,
          },
          {
            id: "ca-new",
            name: "Platform Root CA",
            kind: "ca",
            location: "ops_manager",
            configurable: false,
            deployments: ["p-bosh", "cf"],
            propagation: "1 of 2",
            rotationStatus: "Needs propagation",
            expiresAtSimSeconds: simSeconds + 1460 * day,
            active: false,
            transitional: true,
          },
          {
            id: "ca-inactive",
            name: "Legacy CA",
            kind: "ca",
            location: "credhub",
            configurable: false,
            deployments: ["cf"],
            rotationStatus: "Ready to delete old CA",
            expiresAtSimSeconds: simSeconds - 5 * day,
            active: false,
            transitional: false,
          },
          {
            id: "leaf-cfg",
            name: "Ingress Router Leaf",
            kind: "leaf",
            location: "ops_manager",
            configurable: true,
            deployments: ["cf"],
            propagation: "1 of 1",
            rotationStatus: "Ready to regenerate configurable leaf",
            expiresAtSimSeconds: simSeconds + 45 * day,
            signedBy: "ca-old",
          },
        ],
      }),
      playback,
    );

    expect(hudLayer.classList.contains("hud-has-certs")).toBe(true);
    expect(leftPanel.classList.contains("hud-panel-certs")).toBe(true);
    expect(leftTitle.textContent).toBe("Certificates");
    expect(certsPanel.classList.contains("ui-hidden")).toBe(false);
    expect(cpSummary.classList.contains("ui-hidden")).toBe(true);

    // Summary strip flags expired, expiring soon, transitional, and needs propagation
    const summaryCard = certsPanel.findAll((n) => n.classList.contains("certs-summary-card"))[0]!;
    expect(summaryCard.textContent).toContain("4 total");
    expect(summaryCard.textContent).toContain("3 CA");
    expect(summaryCard.textContent).toContain("1 Leaf");
    expect(summaryCard.textContent).toContain("1 Expired");
    expect(summaryCard.textContent).toContain("1 Expiring soon");
    expect(summaryCard.textContent).toContain("1 Transitional");
    expect(summaryCard.textContent).toContain("1 Needs propagation");

    // Expiry timeline renders Today marker and one bar per certificate
    const timelineCard = certsPanel.findAll((n) => n.classList.contains("cert-timeline-card"))[0]!;
    expect(timelineCard.textContent).toContain("Expiry Timeline");
    expect(timelineCard.textContent).toContain("Today");
    const tlRows = timelineCard.findAll((n) => n.classList.contains("cert-timeline-row"));
    expect(tlRows).toHaveLength(4);
    expect(timelineCard.findAll((n) => n.classList.contains("cert-timeline-bar-transitional"))).toHaveLength(1);
    expect(timelineCard.findAll((n) => n.classList.contains("cert-timeline-bar-expired"))).toHaveLength(1);

    // Collapsing & re-expanding the expiry timeline works cleanly
    const tlHeaderBtn = timelineCard.findAll((n) => n.classList.contains("cert-timeline-header"))[0]!;
    tlHeaderBtn.click();
    expect(certsPanel.findAll((n) => n.classList.contains("cert-timeline-body"))).toHaveLength(0);
    const tlHeaderBtn2 = certsPanel.findAll((n) => n.classList.contains("cert-timeline-header"))[0]!;
    tlHeaderBtn2.click();
    expect(certsPanel.findAll((n) => n.classList.contains("cert-timeline-body"))).toHaveLength(1);

    // Certificate cards show all Certificates-page fields verbatim
    const certCards = certsPanel.findAll((n) => n.classList.contains("cert-card"));
    expect(certCards).toHaveLength(4);

    const oldCard = certCards.find((c) => c.getAttribute("data-cert-id") === "ca-old")!;
    expect(oldCard.textContent).toContain("Platform Root CA");
    expect(oldCard.textContent).toContain("CA");
    expect(oldCard.textContent).toContain("Active");
    expect(oldCard.textContent).toContain("Ready to activate new CA");
    expect(oldCard.textContent).toContain("Propagation: 2 of 2");
    expect(oldCard.textContent).toContain("300d left");
    expect(oldCard.textContent).toContain("Location:ops_manager");
    expect(oldCard.textContent).toContain("Configurable:No");

    const transCard = certCards.find((c) => c.getAttribute("data-cert-id") === "ca-new")!;
    expect(transCard.textContent).toContain("Transitional");
    expect(transCard.textContent).toContain("Needs propagation");
    expect(transCard.textContent).toContain("Propagation: 1 of 2");
    expect(transCard.textContent).toContain("1460d left");

    const expiredCard = certCards.find((c) => c.getAttribute("data-cert-id") === "ca-inactive")!;
    expect(expiredCard.textContent).toContain("Inactive");
    expect(expiredCard.textContent).toContain("Expired (5d ago)");
    expect(expiredCard.textContent).toContain("Ready to delete old CA");
    expect(expiredCard.textContent).toContain("credhub");

    const leafCard = certCards.find((c) => c.getAttribute("data-cert-id") === "leaf-cfg")!;
    expect(leafCard.textContent).toContain("Leaf");
    expect(leafCard.textContent).toContain("45d left");
    expect(leafCard.textContent).toContain("Configurable:Yes");
    expect(leafCard.textContent).toContain("Ready to regenerate configurable leaf");
    expect(leafCard.textContent).toContain("Signed by:Platform Root CA (old active)");

    // 3. Switching back to a plain snapshot restores Control Plane mode cleanly
    ui.update(makeSnapshot(), playback);
    expect(hudLayer.classList.contains("hud-has-certs")).toBe(false);
    expect(leftPanel.classList.contains("hud-panel-certs")).toBe(false);
    expect(leftTitle.textContent).toBe("Control Plane");
    expect(certsPanel.classList.contains("ui-hidden")).toBe(true);
    expect(cpSummary.classList.contains("ui-hidden")).toBe(false);

    ui.dispose();
  });

  it("renders Trust Links breakdown, per-VM trust rows, and terminal/command-picker together without crowding or leaks", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: false, speed: 60, captionsOn: true, autoFollow: false };

    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");

    // Plain snapshot has no trust-link section and no per-VM trust rows
    ui.update(makeSnapshot(), playback);
    const rightPanel = root.findAll((n) => n.classList.contains("hud-panel-right"))[0]!;
    const trustSection = rightPanel.findAll((n) => n.classList.contains("trust-links-section"))[0]!;
    expect(trustSection.classList.contains("ui-hidden")).toBe(true);
    expect(rightPanel.findAll((n) => n.classList.contains("node-trust-row"))).toHaveLength(0);
    expect(rightPanel.findAll((n) => n.classList.contains("pool-trust-summary"))).toHaveLength(0);

    // Cert rotation snapshot with trustLinks + node.trust + terminal command picker + Apply Changes log
    const day = 86400;
    const base = makeSnapshot();
    ui.update(
      makeSnapshot({
        simSeconds: 600,
        vocabulary: {
          ...base.vocabulary,
          node: "VM",
          group: "Instance Group",
          operation: "Apply Changes",
        },
        certificates: [
          {
            id: "ca-1",
            name: "Root CA",
            kind: "ca",
            location: "ops_manager",
            configurable: false,
            deployments: ["p-bosh", "cf"],
            propagation: "2 of 2",
            rotationStatus: "Ready to activate new CA",
            expiresAtSimSeconds: 250 * day,
            active: true,
            transitional: false,
          },
          {
            id: "ca-2",
            name: "Root CA",
            kind: "ca",
            location: "ops_manager",
            configurable: false,
            deployments: ["p-bosh", "cf"],
            propagation: "1 of 2",
            rotationStatus: "Needs propagation",
            expiresAtSimSeconds: 1460 * day,
            active: false,
            transitional: true,
          },
        ],
        nodes: base.nodes.map((n) => ({
          ...n,
          trust:
            n.id === "w0"
              ? { trusts: ["ca-1", "ca-2"], leafSignedBy: "ca-1" }
              : { trusts: ["ca-1"], leafSignedBy: "ca-1" },
        })),
        trustLinks: [
          {
            id: "tl-1",
            fromNodeId: "w0",
            toNodeId: "w1",
            label: "agent ↔ Director (NATS)",
            status: "transition",
            reason: "trusting both CAs; leaf still signed by old CA",
          },
          {
            id: "tl-2",
            fromNodeId: "w1",
            toNodeId: "w0",
            label: "agent ↔ Director (NATS)",
            status: "broken",
            reason: "unresponsive agent",
          },
          {
            id: "tl-3",
            fromNodeId: "w0",
            toNodeId: "w1",
            label: "internal TLS",
            status: "ok",
          },
        ],
        operationLog: [
          { at: 120, kind: "command", shellPrompt: "admin@ops:~$", text: "om certificate-authorities" },
          { at: 122, kind: "output", text: "id | active | expires on" },
          { at: 300, text: "Apply Changes: Updating instance group worker" },
        ],
        pendingDecision: {
          id: "cert-step",
          prompt: "Activate the new CA now?",
          style: "command",
          shellPrompt: "admin@ops:~$",
          options: [
            { id: "act", label: "om activate-certificate-authority --id ca-2", detail: "Activate new CA" },
            { id: "del", label: "om delete-certificate-authority --id ca-1", detail: "Delete old CA" },
          ],
        },
      }),
      playback,
    );

    // Trust Links section shows summary counts, broken reason, and expandable group items
    expect(trustSection.classList.contains("ui-hidden")).toBe(false);
    expect(trustSection.textContent).toContain("Trust Links (3)");
    expect(trustSection.textContent).toContain("OK: 1");
    expect(trustSection.textContent).toContain("Transition: 1");
    expect(trustSection.textContent).toContain("Broken: 1");
    expect(trustSection.textContent).toContain("unresponsive agent");
    expect(trustSection.textContent).toContain("trusting both CAs; leaf still signed by old CA");

    // Broken group (<= 4 links) auto-opens individual endpoint items
    const linkItems = trustSection.findAll((n) => n.classList.contains("trust-link-item"));
    expect(linkItems).toHaveLength(2);
    expect(linkItems[0]!.textContent).toContain("worker-1 → worker-0");
    expect(linkItems[0]!.textContent).toContain("Broken");

    // Clicking the healthy trust-link group header expands its link row
    const groupHeaders = trustSection.findAll((n) => n.classList.contains("trust-group-header"));
    expect(groupHeaders).toHaveLength(2);
    groupHeaders[1]!.click();
    expect(trustSection.findAll((n) => n.classList.contains("trust-link-item"))).toHaveLength(3);

    // Per-group and per-VM trust rows render cleanly in expanded challenge mode
    const poolTrustSummaries = rightPanel.findAll((n) => n.classList.contains("pool-trust-summary"));
    expect(poolTrustSummaries.length).toBeGreaterThanOrEqual(1);
    const nodeTrustRows = rightPanel.findAll((n) => n.classList.contains("node-trust-row"));
    expect(nodeTrustRows).toHaveLength(base.nodes.length);
    expect(nodeTrustRows.some((r) => r.textContent.includes("New (trans.)"))).toBe(true);
    expect(nodeTrustRows.every((r) => r.textContent.includes("Leaf:"))).toBe(true);

    // Terminal + command picker coexist cleanly alongside Certificates panel
    const opLogPanel = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    expect(opLogPanel.classList.contains("ui-hidden")).toBe(false);
    expect(opLogPanel.classList.contains("op-log-terminal")).toBe(true);
    expect(opLogPanel.textContent).toContain("om certificate-authorities");
    expect(opLogPanel.textContent).toContain("Apply Changes: Updating instance group worker");

    const dialog = root.findAll((n) => n.classList.contains("decision-dialog"))[0]!;
    expect(dialog.classList.contains("ui-hidden")).toBe(false);
    expect(dialog.classList.contains("decision-dialog-command")).toBe(true);
    expect(dialog.textContent).toContain("om activate-certificate-authority --id ca-2");

    // Pressing '1' picks option 1 on the command picker
    fakeDoc.dispatchKey({ key: "1" });
    expect(cb.onAction).toHaveBeenCalledWith({
      type: "choose",
      decisionId: "cert-step",
      optionId: "act",
    });

    ui.dispose();
  });

  it("shows neutral Scenario Complete or Completed with Issues badge on certificate snapshots while preserving operation completion text on lessons 1-4", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: false, speed: 60, captionsOn: true, autoFollow: false };

    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");

    const base = makeSnapshot();
    const topBar = root.findAll((n) => n.classList.contains("hud-top-bar"))[0]!;

    // 1. Non-certificate lesson with vocabulary.operation -> "<operation> Complete"
    ui.update(
      makeSnapshot({
        finished: true,
        stalled: false,
        overallProgress: 1,
        alerts: [],
        vocabulary: { ...base.vocabulary, operation: "Apply Changes" },
      }),
      playback,
    );
    expect(topBar.textContent).toContain("Apply Changes Complete");

    // 2. Certificate lesson finished cleanly (no expired certs, no broken trust links) -> "Scenario Complete"
    const day = 86400;
    ui.update(
      makeSnapshot({
        simSeconds: 600,
        finished: true,
        stalled: false,
        overallProgress: 1,
        alerts: [],
        vocabulary: { ...base.vocabulary, operation: "Apply Changes" },
        certificates: [
          {
            id: "ca-ok",
            name: "Root CA",
            kind: "ca",
            location: "ops_manager",
            configurable: false,
            deployments: ["p-bosh"],
            expiresAtSimSeconds: 1000 * day,
            active: true,
          },
        ],
        trustLinks: [
          { id: "t1", fromNodeId: "w0", toNodeId: "w1", label: "internal TLS", status: "ok" },
        ],
      }),
      playback,
    );
    expect(topBar.textContent).toContain("Scenario Complete");
    expect(topBar.textContent).not.toContain("Apply Changes Complete");

    // 3. Certificate lesson finished with expired cert / broken links -> "Completed with Issues"
    ui.update(
      makeSnapshot({
        simSeconds: 600,
        finished: true,
        stalled: false,
        overallProgress: 1,
        alerts: [],
        vocabulary: { ...base.vocabulary, operation: "Apply Changes" },
        certificates: [
          {
            id: "ca-exp",
            name: "Expired CA",
            kind: "ca",
            location: "credhub",
            configurable: false,
            deployments: ["p-bosh"],
            expiresAtSimSeconds: -10 * day,
            active: true,
          },
        ],
        trustLinks: [
          {
            id: "t1",
            fromNodeId: "w0",
            toNodeId: "w1",
            label: "agent ↔ Director (NATS)",
            status: "broken",
            reason: "unresponsive agent",
          },
        ],
      }),
      playback,
    );
    expect(topBar.textContent).toContain("Completed with Issues");
    expect(topBar.textContent).not.toContain("Apply Changes Complete");

    ui.dispose();
  });

  it("hides Virtual Machines, Migrations, and memory bars for lessons 1-5 and renders them cleanly for Lesson 6", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: false, speed: 60, captionsOn: true, autoFollow: false };

    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");

    // 1. Lessons 1-5 snapshot (no workload.vm, no snapshot.migrations, no capacityMemoryGiB)
    ui.update(makeSnapshot(), playback);
    const hudLayer = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    const vmsSection = root.findAll((n) => n.classList.contains("vms-section"))[0]!;
    const migrationsSection = root.findAll((n) => n.classList.contains("migrations-section"))[0]!;

    expect(hudLayer.classList.contains("hud-has-virt")).toBe(false);
    expect(vmsSection.classList.contains("ui-hidden")).toBe(true);
    expect(migrationsSection.classList.contains("ui-hidden")).toBe(true);
    expect(root.findAll((n) => n.classList.contains("node-resources-row"))).toHaveLength(0);
    expect(root.findAll((n) => n.classList.contains("node-mem-compact-summary"))).toHaveLength(0);

    // 2. Lesson 6 snapshot with VMs, container workloads, active + failed + finished migrations, and worker RAM headroom
    const base = makeSnapshot();
    const virtSnap = makeSnapshot({
      simSeconds: 1200,
      nodes: [
        { ...base.nodes[0]!, id: "cp-0", name: "cp-0", role: "control-plane", groupId: "master" },
        {
          ...base.nodes[1]!,
          id: "w-0",
          name: "worker-0",
          role: "worker",
          groupId: "worker",
          lifecycle: "ready",
          schedulable: true,
          capacityCpu: 16,
          allocatedCpu: 10,
          capacityMemoryGiB: 512,
          allocatedMemoryGiB: 192,
        },
        {
          ...base.nodes[1]!,
          id: "w-1",
          name: "worker-1",
          role: "worker",
          groupId: "worker",
          lifecycle: "draining",
          schedulable: false,
          capacityCpu: 16,
          allocatedCpu: 8,
          capacityMemoryGiB: 512,
          allocatedMemoryGiB: 160,
        },
      ],
      groups: [
        { ...base.groups[0]!, id: "master", nodeIds: ["cp-0"] },
        { ...base.groups[1]!, id: "worker", nodeIds: ["w-0", "w-1"], maxUnavailable: 1 },
      ],
      workloads: [
        ...base.workloads,
        {
          id: "vm-erp-1",
          name: "erp-app-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 2,
          colorIndex: 1,
          availableReplicas: 1,
          memoryPerReplicaGiB: 16,
          vm: {
            evictionStrategy: "LiveMigrate",
            liveMigratable: true,
            status: "Migrating",
            runStrategy: "Always",
            launcherOutdated: true,
            guestOs: "RHEL 9",
            storageAccessMode: "ReadWriteMany",
            migrationsLast24h: 2,
          },
        },
        {
          id: "vm-legacy",
          name: "legacy-erp-db",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 5,
          availableReplicas: 1,
          memoryPerReplicaGiB: 32,
          vm: {
            evictionStrategy: "LiveMigrate",
            liveMigratable: false,
            notMigratableReason: "DisksNotLiveMigratable",
            notMigratableMessage:
              "cannot migrate VMI: PVC legacy-erp-db-disk is not shared, live migration requires that all PVCs must be shared (using ReadWriteMany access mode)",
            status: "Running",
            runStrategy: "Always",
            launcherOutdated: false,
            guestOs: "RHEL 9",
            storageAccessMode: "ReadWriteOnce",
          },
        },
        {
          id: "vm-sql",
          name: "sql-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 2,
          availableReplicas: 1,
          memoryPerReplicaGiB: 64,
          vm: {
            evictionStrategy: "LiveMigrateIfPossible",
            liveMigratable: true,
            status: "Running",
            runStrategy: "Always",
            launcherOutdated: false,
            guestOs: "Windows Server 2022",
            storageAccessMode: "ReadWriteMany",
            migrationsLast24h: 1,
          },
        },
      ],
      pods: [
        ...base.pods,
        { id: "p-erp-1", workloadId: "vm-erp-1", nodeId: "w-1", phase: "running", migrationId: "mig-run" },
        { id: "p-legacy", workloadId: "vm-legacy", nodeId: "w-1", phase: "running" },
        { id: "p-sql", workloadId: "vm-sql", nodeId: "w-0", phase: "running" },
      ],
      migrations: [
        {
          id: "mig-run",
          name: "kubevirt-evacuation-7x2kq",
          workloadId: "vm-erp-1",
          podId: "p-erp-1",
          sourceNodeId: "w-1",
          targetNodeId: "w-0",
          phase: "Running",
          progress: 0.55,
          trigger: "evacuation",
          startedAtSimSeconds: 1160,
        },
        {
          id: "mig-fail",
          name: "kubevirt-migrate-vm-a9b2c",
          workloadId: "vm-sql",
          podId: "p-sql",
          sourceNodeId: "w-1",
          targetNodeId: "w-0",
          phase: "Failed",
          progress: 0.3,
          trigger: "manual",
          startedAtSimSeconds: 900,
          finishedAtSimSeconds: 1050,
          failureReason: "Live migration stuck for 150 seconds and has been aborted",
        },
        {
          id: "mig-ok",
          name: "kubevirt-workload-update-m1n2o",
          workloadId: "vm-sql",
          podId: "p-sql",
          sourceNodeId: "w-1",
          targetNodeId: "w-0",
          phase: "Succeeded",
          progress: 1,
          trigger: "workload-update",
          startedAtSimSeconds: 800,
          finishedAtSimSeconds: 870,
        },
      ],
    });

    ui.update(virtSnap, playback);

    // Virtual Machines panel visible with exact required headers and metadata
    expect(hudLayer.classList.contains("hud-has-virt")).toBe(true);
    expect(vmsSection.classList.contains("ui-hidden")).toBe(false);
    const vmHeaders = vmsSection.findAll((n) => n.tagName === "TH").map((th) => th.textContent);
    expect(vmHeaders).toEqual(["NAME", "NODE", "STATUS", "LIVE-MIGRATABLE", "EVICTION", "OUTDATED"]);
    expect(vmsSection.textContent).toContain("erp-app-01");
    expect(vmsSection.textContent).toContain("Windows Server 2022");
    expect(vmsSection.textContent).toContain("ReadWriteMany");
    expect(vmsSection.textContent).toContain("ReadWriteOnce");
    expect(vmsSection.textContent).toContain("DisksNotLiveMigratable");
    expect(vmsSection.textContent).toContain("LiveMigrateIfPossible");
    expect(vmsSection.textContent).toContain("Migrating 55%");

    // Blocking non-migratable VM row on draining node gets blocking highlight
    const legacyRow = vmsSection.findAll((n) => n.getAttribute("data-vm-id") === "vm-legacy")[0]!;
    expect(legacyRow.classList.contains("vm-row-blocking")).toBe(true);

    // Filter chips narrow visible VM rows cleanly
    const notMigBtn = vmsSection.findAll((n) => n.getAttribute("data-vm-filter") === "not-migratable")[0]!;
    notMigBtn.click();
    expect(vmsSection.findAll((n) => n.classList.contains("vm-row"))).toHaveLength(1);
    expect(vmsSection.textContent).toContain("legacy-erp-db");

    // Migrations panel visible with oc get vmim -A headers, route, progressbar, trigger badges, failure reason
    expect(migrationsSection.classList.contains("ui-hidden")).toBe(false);
    const migHeaders = migrationsSection.findAll((n) => n.tagName === "TH").map((th) => th.textContent);
    expect(migHeaders).toEqual(["NAME", "PHASE", "VMI"]);
    expect(migrationsSection.textContent).toContain("kubevirt-evacuation-7x2kq");
    expect(migrationsSection.textContent).toContain("worker-1 → worker-0");
    expect(migrationsSection.textContent).toContain("Running 55%");
    expect(migrationsSection.textContent).toContain("Evacuation");
    expect(migrationsSection.textContent).toContain("Workload update");
    expect(migrationsSection.textContent).toContain("Manual");
    expect(migrationsSection.textContent).toContain("Live migration stuck for 150 seconds and has been aborted");
    const progBar = migrationsSection.findAll((n) => n.getAttribute("role") === "progressbar")[0]!;
    expect(progBar.getAttribute("aria-valuenow")).toBe("55");

    // Worker memory headroom rendered alongside CPU without clobbering container workloads
    const resRows = root.findAll((n) => n.classList.contains("node-resources-row"));
    expect(resRows).toHaveLength(2);
    expect(resRows[0]!.textContent).toContain("CPU");
    expect(resRows[0]!.textContent).toContain("10/16");
    expect(resRows[0]!.textContent).toContain("RAM");
    expect(resRows[0]!.textContent).toContain("192/512 GiB");
    expect(resRows[0]!.textContent).toContain("320 GiB free");

    const workloadsGrid = root.findAll((n) => n.classList.contains("workloads-grid"))[0]!;
    expect(workloadsGrid.textContent).toContain("postgres");
    expect(workloadsGrid.textContent).not.toContain("legacy-erp-db");

    // Switching back to a non-VM snapshot cleanly hides VM & Migrations panels
    ui.update(makeSnapshot(), playback);
    expect(hudLayer.classList.contains("hud-has-virt")).toBe(false);
    expect(vmsSection.classList.contains("ui-hidden")).toBe(true);
    expect(migrationsSection.classList.contains("ui-hidden")).toBe(true);

    ui.dispose();
  });

  it("renders HCO condition lines, 429 drain output, command picker, and VM debrief cards cleanly", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: false, speed: 60, captionsOn: true, autoFollow: false };

    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");

    const hcoLines = [
      "ReconcileComplete\tTrue\tReconcile completed successfully",
      "Available\tTrue\tReconcile completed successfully",
      "Progressing\tFalse\tReconcile completed successfully",
      "Degraded\tFalse\tReconcile completed successfully",
      "Upgradeable\tTrue\tReconcile completed successfully",
    ].join("\n");

    const snap = makeSnapshot({
      simSeconds: 300,
      components: [
        {
          id: "hco",
          name: "kubevirt-hyperconverged",
          group: "OpenShift Virtualization",
          version: "4.21.z",
          available: true,
          progressing: false,
          degraded: false,
          message: hcoLines,
        },
      ],
      workloads: [
        {
          id: "vm-sql",
          name: "sql-01",
          kind: "app",
          replicas: 1,
          cpuPerReplica: 4,
          colorIndex: 1,
          availableReplicas: 1,
          sloTarget: 0.999,
          memoryPerReplicaGiB: 64,
          vm: {
            evictionStrategy: "LiveMigrate",
            liveMigratable: true,
            status: "Running",
            launcherOutdated: true,
            migrationsLast24h: 2,
          },
        },
      ],
      migrations: [],
      operationLog: [
        {
          at: 10,
          kind: "command",
          shellPrompt: "admin@bastion:~$",
          text: "oc adm drain worker-2 --ignore-daemonsets --delete-emptydir-data",
        },
        {
          at: 15,
          kind: "output",
          level: "warning",
          text: 'error when evicting pods/"virt-launcher-sql-01-x8k2p" -n "prod" (will retry after 5s): admission webhook "virt-launcher-eviction-interceptor.kubevirt.io" denied the request: Eviction triggered evacuation of VMI "prod/sql-01"',
        },
      ],
      pendingDecision: {
        id: "maint-step-1",
        style: "command",
        shellPrompt: "admin@bastion:~$",
        prompt: "Migrate sql-01 off worker-2 before draining:",
        options: [
          { id: "migrate-sql", label: "virtctl migrate sql-01" },
          { id: "cancel", label: "virtctl migrate-cancel sql-01" },
        ],
      },
    });

    ui.update(snap, playback);

    // Multi-line HCO condition message renders with multiline monospace class
    const multiMsg = root.findAll((n) => n.classList.contains("comp-message-multiline"))[0]!;
    expect(multiMsg.textContent).toContain("ReconcileComplete");
    expect(multiMsg.textContent).toContain("Upgradeable");

    // Terminal renders 429 drain output line verbatim
    const opLog = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    expect(opLog.classList.contains("op-log-terminal")).toBe(true);
    expect(opLog.textContent).toContain("virt-launcher-eviction-interceptor.kubevirt.io");
    expect(opLog.textContent).toContain('Eviction triggered evacuation of VMI "prod/sql-01"');

    // Command picker chooses virtctl command via keyboard digit
    fakeDoc.dispatchKey({ key: "1" });
    expect(cb.onAction).toHaveBeenCalledWith({
      type: "choose",
      decisionId: "maint-step-1",
      optionId: "migrate-sql",
    });

    // Debrief renders VM tags and multi-line per-VM migration summary cleanly
    const report: ScoreReport = {
      availabilityByWorkload: { "vm-sql": 1 },
      sloMet: { "vm-sql": true },
      durationSimSeconds: 3600,
      mistakes: [],
      total: 96,
      debrief: [
        {
          title: "VM Migrations & Outdated Launchers",
          body: "sql-01: 2 migrations (65s, 58s), 0 failures\nlegacy-erp-db: 0 migrations (outdated launcher)",
        },
      ],
    };
    ui.showDebrief(report);
    const debrief = root.findAll((n) => n.classList.contains("debrief-screen"))[0]!;
    expect(debrief.textContent).toContain("sql-01");
    expect(debrief.textContent).toContain("VM");
    expect(debrief.textContent).toContain("2×");
    expect(debrief.textContent).toContain("Outdated");
    expect(debrief.findAll((n) => n.classList.contains("debrief-note-card-multiline"))).toHaveLength(1);
    expect(debrief.textContent).toContain("sql-01: 2 migrations");

    ui.dispose();
  });

  it("renders Network camera preset and Network overlay toggle button + N shortcut with snapshot.network defaults", () => {
    const root = new FakeNode("div");
    const onToggleNetworkOverlay = vi.fn();
    const cb = { ...makeCallbacks(), onToggleNetworkOverlay };
    const ui = createUI(root as unknown as HTMLElement, cb);

    ui.showTitle(SAMPLE_LESSONS);
    // Shortcuts live in the catalog's "?" help popover.
    const shortcutsText = root.findAll((n) => n.classList.contains("catalog-help-popover"))[0]!.textContent;
    expect(shortcutsText).toContain("Network cables on / off");

    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: true, autoFollow: true };
    ui.update(makeSnapshot(), playback);

    // Camera preset button for "network"
    const netCamBtn = root.findAll(
      (n) => n.tagName === "BUTTON" && n.title === "Camera preset: Network",
    )[0]!;
    expect(netCamBtn.textContent).toContain("Network");
    netCamBtn.click();
    expect(cb.onCameraPreset).toHaveBeenCalledWith("network");

    // Network overlay toggle button starts Off when snapshot.network is absent
    const netOverlayBtn = root.findAll(
      (n) => n.getAttribute("data-control") === "network-overlay",
    )[0]!;
    expect(netOverlayBtn.textContent).toContain("Network: Off");
    expect(netOverlayBtn.textContent).toContain("N");
    expect(netOverlayBtn.getAttribute("aria-pressed")).toBe("false");

    // Clicking button & pressing N / n invokes onToggleNetworkOverlay
    netOverlayBtn.click();
    fakeDoc.dispatchKey({ key: "n" });
    fakeDoc.dispatchKey({ key: "N" });
    expect(onToggleNetworkOverlay).toHaveBeenCalledTimes(3);

    // Explicit setNetworkOverlay syncs button appearance & aria-pressed
    ui.setNetworkOverlay(true);
    expect(netOverlayBtn.textContent).toContain("Network: On");
    expect(netOverlayBtn.getAttribute("aria-pressed")).toBe("true");
    ui.setNetworkOverlay(false);
    expect(netOverlayBtn.textContent).toContain("Network: Off");
    expect(netOverlayBtn.getAttribute("aria-pressed")).toBe("false");

    // Starting a run with snapshot.network defaults overlay to On
    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");
    ui.update(makeSnapshot({ network: { devices: [], links: [] } }), playback);
    expect(netOverlayBtn.textContent).toContain("Network: On");
    expect(netOverlayBtn.getAttribute("aria-pressed")).toBe("true");

    ui.dispose();
  });

  it("renders Network panel (devices, bonds, VIPs, change window), node STATUS/readyCondition/taints, Terminating/unreachable pods, and Lesson 7 terminal/command picker", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: true, autoFollow: false };

    // Lessons 1-6 (no snapshot.network): network panel remains hidden
    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    ui.update(makeSnapshot(), playback);
    const networkPanel = root.findAll((n) => n.classList.contains("network-panel"))[0]!;
    expect(networkPanel.classList.contains("ui-hidden")).toBe(true);

    // Lesson 7 snapshot with snapshot.network, change-window, taints, Terminating/unreachable pods, and terminal command picker
    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");
    const netSnap = makeSnapshot({
      fromVersion: "10.4.2",
      toVersion: "10.6.1",
      clusterVersion: "4.22.24",
      vocabulary: {
        node: "Node",
        group: "MachineConfigPool",
        component: "ClusterOperator",
        drain: "Drain",
        disruptionRule: "PodDisruptionBudget",
        workloadInstance: "Pod",
        operation: "Switch Maintenance",
      },
      datacenter: {
        racks: [],
        servers: [],
        networkDevices: [
          { id: "leaf-a1", name: "leaf-a1", kind: "leaf-switch", rackId: "rack-a", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
          { id: "leaf-c1", name: "leaf-c1", kind: "leaf-switch", rackId: "rack-c", slotU: 42, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
          { id: "leaf-c2", name: "leaf-c2", kind: "leaf-switch", rackId: "rack-c", slotU: 41, heightU: 1, model: "1U 48-port 25G leaf switch", portCount: 56 },
        ],
        networkLinks: [
          { id: "w4-f0", a: { kind: "server", id: "w1", port: "ens1f0" }, b: { kind: "device", id: "leaf-c1", port: "2" }, role: "data", bond: "bond0" },
          { id: "w4-f1", a: { kind: "server", id: "w1", port: "ens1f1" }, b: { kind: "device", id: "leaf-c2", port: "2" }, role: "data", bond: "bond0" },
        ],
      },
      nodes: [
        {
          id: "cp0",
          name: "cp-0",
          role: "control-plane",
          groupId: "master",
          lifecycle: "ready",
          schedulable: false,
          version: "4.22.24",
          power: "on",
          healthLed: "green",
          capacityCpu: 8,
          allocatedCpu: 4,
          readyCondition: "True",
          unreachable: false,
        },
        {
          id: "w0",
          name: "worker-0",
          role: "worker",
          groupId: "worker",
          lifecycle: "ready",
          schedulable: true,
          version: "4.22.24",
          power: "on",
          healthLed: "green",
          capacityCpu: 16,
          allocatedCpu: 4,
          readyCondition: "True",
          unreachable: false,
        },
        {
          id: "w1",
          name: "worker-4",
          role: "worker",
          groupId: "worker",
          lifecycle: "not-ready",
          schedulable: false,
          version: "4.22.24",
          power: "on",
          healthLed: "amber",
          capacityCpu: 16,
          allocatedCpu: 2,
          readyCondition: "Unknown",
          unreachable: true,
          taints: [
            "node.kubernetes.io/unreachable:NoSchedule",
            "node.kubernetes.io/unreachable:NoExecute",
          ],
          activity: "pods deleted in 4:52",
        },
      ],
      groups: [
        { id: "master", name: "master", nodeIds: ["cp0"], paused: false, maxUnavailable: 1, updatedCount: 1, updatingCount: 0, degradedCount: 0 },
        { id: "worker", name: "worker", nodeIds: ["w0", "w1"], paused: false, maxUnavailable: 1, updatedCount: 1, updatingCount: 0, degradedCount: 1 },
      ],
      workloads: [
        {
          id: "pg",
          name: "postgres",
          kind: "app",
          controller: "StatefulSet",
          replicas: 1,
          cpuPerReplica: 2,
          disruption: { kind: "minAvailable", value: 1 },
          colorIndex: 5,
          availableReplicas: 0,
        },
      ],
      pods: [
        { id: "postgres-0", workloadId: "pg", nodeId: "w1", phase: "terminating", unreachable: true },
      ],
      components: [
        {
          id: "kube-controller-manager",
          name: "kube-controller-manager",
          group: "ClusterOperators",
          version: "4.22.24",
          available: true,
          progressing: false,
          degraded: false,
          message: "Zone mode: PartialDisruption — evictions paused",
        },
        {
          id: "cw-0",
          name: "leaf-a1",
          group: "change-window",
          version: "10.6.1",
          available: true,
          progressing: false,
          degraded: false,
          message: "complete",
        },
        {
          id: "cw-1",
          name: "leaf-c1",
          group: "change-window",
          version: "10.4.2",
          available: false,
          progressing: true,
          degraded: false,
          message: "reloading",
        },
      ],
      network: {
        devices: [
          { id: "leaf-a1", status: "up", firmware: "10.6.1" },
          { id: "leaf-c1", status: "rebooting", firmware: "10.4.2", activity: "reloading" },
          { id: "leaf-c2", status: "up", firmware: "10.4.2" },
        ],
        links: [
          { id: "w4-f0", status: "down", active: false, failureCount: 1 },
          { id: "w4-f1", status: "down", active: false, failureCount: 1 },
        ],
        bonds: [
          {
            serverId: "w1",
            name: "bond0",
            mode: "fault-tolerance (active-backup)",
            memberLinkIds: ["w4-f0", "w4-f1"],
            status: "down",
          },
        ],
        vips: [
          { id: "api-vip", name: "API VIP", holderNodeId: "cp0" },
          { id: "ingress-vip", name: "Ingress VIP", holderNodeId: "w0" },
        ],
      },
      operationLog: [
        {
          at: 10,
          kind: "command",
          shellPrompt: "[admin@workstation ~]$",
          text: "oc debug node/worker-4 -- chroot /host cat /proc/net/bonding/bond0",
        },
        {
          at: 12,
          kind: "output",
          text: "Bonding Mode: fault-tolerance (active-backup)",
        },
        {
          at: 12,
          kind: "output",
          text: "MII Status: down",
        },
      ],
      pendingDecision: {
        id: "s6-cordon",
        style: "command",
        shellPrompt: "[admin@workstation ~]$",
        prompt: "worker-4 has a degraded bond. Pick the next command:",
        options: [
          { id: "cordon", label: "oc adm cordon worker-4" },
          { id: "skip", label: "oc get nodes" },
        ],
      },
    });

    ui.update(netSnap, playback);

    // Left panel: Network panel visible with zone-mode banner, VIPs, Change Window, Devices, Bonds
    expect(networkPanel.classList.contains("ui-hidden")).toBe(false);
    const leftTitle = root.findAll((n) => n.classList.contains("hud-panel-title"))[0]!;
    expect(leftTitle.textContent).toBe("Network");
    expect(networkPanel.textContent).toContain("Zone mode: PartialDisruption — evictions paused");
    expect(networkPanel.textContent).toContain("API VIP");
    expect(networkPanel.textContent).toContain("cp-0");
    expect(networkPanel.textContent).toContain("Ingress VIP");
    expect(networkPanel.textContent).toContain("worker-0");
    expect(networkPanel.textContent).toContain("Change Window");
    expect(networkPanel.textContent).toContain("CURRENT");
    expect(networkPanel.textContent).toContain("leaf-c1");
    expect(networkPanel.textContent).toContain("reloading");
    expect(networkPanel.textContent).toContain("10.6.1");
    expect(networkPanel.textContent).toContain("bond0");
    expect(networkPanel.textContent).toContain("ens1f0 down");
    expect(networkPanel.textContent).toContain("ens1f1 down");
    expect(networkPanel.textContent).toContain("None");

    // Right panel: Nodes show oc get nodes STATUS, Ready condition, Unreachable, and Taints as text
    const rightPanel = root.findAll((n) => n.classList.contains("hud-panel-right"))[0]!;
    expect(rightPanel.textContent).toContain("NotReady,SchedulingDisabled");
    expect(rightPanel.textContent).toContain("Ready=Unknown");
    expect(rightPanel.textContent).toContain("Ready=True");
    expect(rightPanel.textContent).toContain("Unreachable");
    expect(rightPanel.textContent).toContain("node.kubernetes.io/unreachable:NoSchedule");
    expect(rightPanel.textContent).toContain("node.kubernetes.io/unreachable:NoExecute");

    // Workloads show StatefulSet, unreachable, Terminating, and affected pod text
    expect(rightPanel.textContent).toContain("StatefulSet");
    expect(rightPanel.textContent).toContain("1 unreachable");
    expect(rightPanel.textContent).toContain("1 Terminating");
    expect(rightPanel.textContent).toContain("postgres-0: Terminating · unreachable (worker-4)");

    // Terminal panel & command picker work cleanly for Lesson 7
    const opLog = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    expect(opLog.classList.contains("op-log-terminal")).toBe(true);
    expect(opLog.textContent).toContain("Switch Maintenance Terminal");
    expect(opLog.textContent).toContain("[admin@workstation ~]$");
    expect(opLog.textContent).toContain("Bonding Mode: fault-tolerance (active-backup)");

    fakeDoc.dispatchKey({ key: "1" });
    expect(cb.onAction).toHaveBeenCalledWith({
      type: "choose",
      decisionId: "s6-cordon",
      optionId: "cordon",
    });

    ui.dispose();
  });

  it("renders Storage panel, storageBlocked workloads, storage camera button, storage terminal/command picker, and disk/osd events without changing lessons 1-7", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: true, autoFollow: false };

    // Lessons 1-7 (no snapshot.storage, no datacenter.disks): Storage panel and Storage camera button stay hidden
    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    ui.update(makeSnapshot(), playback);

    const hudLayer = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    const storagePanel = root.findAll((n) => n.classList.contains("storage-panel"))[0]!;
    const storageCamBtn = root.findAll((n) => n.getAttribute("data-camera-preset") === "storage")[0]!;
    expect(hudLayer.classList.contains("hud-has-storage")).toBe(false);
    expect(storagePanel.classList.contains("ui-hidden")).toBe(true);
    expect(storageCamBtn.classList.contains("ui-hidden")).toBe(true);

    // Lesson 8 snapshot with snapshot.storage, storageBlocked workload, recovery flows, flags, and terminal command picker
    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");
    const storageSnap = makeSnapshot({
      fromVersion: "4.22.24",
      toVersion: "4.22.24",
      clusterVersion: "4.22.24",
      vocabulary: {
        node: "Node",
        group: "MachineConfigPool",
        component: "ClusterOperator",
        drain: "Drain",
        disruptionRule: "PodDisruptionBudget",
        workloadInstance: "Pod",
        operation: "Storage Recovery",
      },
      datacenter: {
        racks: [],
        servers: [],
        disks: [
          { id: "d-w0-0", serverId: "w0", bay: 0, sizeTiB: 3.49, model: "3.84 TB NVMe" },
          { id: "d-w1-1", serverId: "w1", bay: 1, sizeTiB: 3.49, model: "3.84 TB NVMe" },
          { id: "d-w1-new", serverId: "w1", bay: 0, sizeTiB: 3.49, model: "3.84 TB NVMe" },
        ],
      },
      workloads: [
        {
          id: "pg",
          name: "postgres",
          kind: "app",
          controller: "StatefulSet",
          replicas: 1,
          cpuPerReplica: 2,
          colorIndex: 5,
          availableReplicas: 0,
          storageBlocked: true,
        },
        {
          id: "web",
          name: "web-frontend",
          kind: "app",
          controller: "Deployment",
          replicas: 1,
          cpuPerReplica: 1,
          colorIndex: 0,
          availableReplicas: 1,
        },
      ],
      pods: [
        { id: "postgres-0", workloadId: "pg", nodeId: "w0", phase: "running" },
        { id: "web-0", workloadId: "web", nodeId: "w0", phase: "running" },
      ],
      components: [],
      storage: {
        name: "ocs-storagecluster-cephcluster",
        health: "HEALTH_WARN",
        checks: [
          {
            code: "PG_DEGRADED",
            severity: "HEALTH_WARN",
            summary: "Degraded data redundancy: 600/3600 objects degraded (16.667%), 60 pgs degraded",
            detail: [
              "pg 1.a is active+undersized+degraded, acting [4,0]",
              "pg 1.b is active+undersized+degraded, acting [4,0]",
            ],
          },
          {
            code: "OSD_DOWN",
            severity: "HEALTH_WARN",
            summary: "1 osds down",
            detail: ["osd.7 (root=default,rack=rack-b,host=worker-1) is down"],
          },
        ],
        failureDomain: "rack",
        replicas: { size: 3, minSize: 2 },
        osds: [
          {
            id: 0,
            diskId: "d-w0-0",
            nodeId: "w0",
            up: true,
            in: true,
            status: "up",
            usedFraction: 0.78,
            crushLocation: "root=default,rack=rack-a,host=worker-0",
            pgCount: 46,
          },
          {
            id: 7,
            diskId: "d-w1-1",
            nodeId: "w1",
            up: false,
            in: false,
            status: "down",
            usedFraction: 0.45,
            crushLocation: "root=default,rack=rack-b,host=worker-1",
            pgCount: 0,
          },
        ],
        disks: [
          { id: "d-w0-0", health: "ok", osdId: 0 },
          { id: "d-w1-1", health: "failed", osdId: 7 },
          { id: "d-w1-new", health: "new" },
        ],
        monitors: [
          { name: "a", nodeId: "w0", inQuorum: true },
          { name: "b", nodeId: "w1", inQuorum: true },
          { name: "c", nodeId: "w1", inQuorum: false },
        ],
        pgStates: [
          { state: "active+clean", count: 125 },
          { state: "active+undersized+degraded+remapped+backfilling", count: 60 },
        ],
        pgTotal: 185,
        degradedObjects: { degraded: 600, total: 3600 },
        usage: { usedTiB: 28, totalTiB: 42 },
        ratios: { nearfull: 0.75, backfillfull: 0.8, full: 0.85 },
        flags: ["noout"],
        bucketFlags: [{ bucket: "rack-b", flags: ["noout"] }],
        recovery: {
          bytesPerSec: 400 * 1024 * 1024,
          objectsPerSec: 100,
          flows: [{ fromNodeId: "w0", toNodeId: "w1", pgs: 20 }],
        },
      },
      operationLog: [
        { at: 60, kind: "command", shellPrompt: "sh-5.1#", text: "ceph -s" },
        { at: 61, kind: "output", text: "    health: HEALTH_WARN" },
        { at: 61, kind: "output", text: "            1 osds down" },
      ],
      pendingDecision: {
        id: "replace-step-1",
        style: "command",
        shellPrompt: "[admin@workstation ~]$",
        prompt: "Run the OSD removal job for osd.7:",
        options: [
          {
            id: "remove-osd-7",
            label: "oc process -n openshift-storage ocs-osd-removal -p FAILED_OSD_IDS=7 FORCE_OSD_REMOVAL=false | oc create -n openshift-storage -f -",
          },
          { id: "status", label: "ceph -s" },
        ],
      },
    });

    ui.update(storageSnap, playback);

    // Left panel switches to Storage with health badge, sorted checks, flags, usage ratios, PGs, recovery, monitors, and OSDs
    expect(hudLayer.classList.contains("hud-has-storage")).toBe(true);
    expect(storagePanel.classList.contains("ui-hidden")).toBe(false);
    const leftTitle = root.findAll((n) => n.classList.contains("hud-panel-title"))[0]!;
    expect(leftTitle.textContent).toBe("Storage");
    expect(storagePanel.textContent).toContain("HEALTH_WARN");
    expect(storagePanel.textContent).toContain("ocs-storagecluster-cephcluster");
    expect(storagePanel.textContent).toContain("domain: rack");
    expect(storagePanel.textContent).toContain("size 3 / min_size 2");
    expect(storagePanel.textContent).toContain("flag: noout");
    expect(storagePanel.textContent).toContain("rack-b: noout");

    // Health checks sorted by code with expandable detail toggle
    const checkItems = storagePanel.findAll((n) => n.classList.contains("storage-check-item"));
    expect(checkItems.map((c) => c.getAttribute("data-check-code"))).toEqual(["OSD_DOWN", "PG_DEGRADED"]);
    expect(checkItems[0]!.textContent).toContain("1 osds down");
    expect(checkItems[0]!.textContent).toContain("osd.7 (root=default,rack=rack-b,host=worker-1) is down");
    const toggleBtn = checkItems[0]!.findAll((n) => n.getAttribute("data-check-toggle") === "OSD_DOWN")[0]!;
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
    toggleBtn.click();
    const collapsedCheck = storagePanel.findAll((n) => n.getAttribute("data-check-code") === "OSD_DOWN")[0]!;
    expect(collapsedCheck.textContent).not.toContain("osd.7 (root=default,rack=rack-b,host=worker-1) is down");

    // Cluster usage ratio markers driven from snapshot.storage.ratios
    const nearfullMarker = storagePanel.findAll((n) => n.getAttribute("data-ratio-kind") === "nearfull")[0]!;
    const backfillMarker = storagePanel.findAll((n) => n.getAttribute("data-ratio-kind") === "backfillfull")[0]!;
    const fullMarker = storagePanel.findAll((n) => n.getAttribute("data-ratio-kind") === "full")[0]!;
    expect(nearfullMarker.style.left).toBe("75%");
    expect(backfillMarker.style.left).toBe("80%");
    expect(fullMarker.style.left).toBe("85%");
    expect(storagePanel.textContent).toContain("nearfull 75%");
    expect(storagePanel.textContent).toContain("backfillfull 80%");
    expect(storagePanel.textContent).toContain("full 85%");

    // PG state breakdown & degraded objects
    expect(storagePanel.textContent).toContain("185 PGs");
    expect(storagePanel.textContent).toContain("600/3600 objects degraded (16.667%)");
    expect(storagePanel.textContent).toContain("active+undersized+degraded+remapped+backfilling");
    expect(storagePanel.textContent).toContain("active+clean");

    // Recovery readout & active flows
    expect(storagePanel.textContent).toContain("400 MiB/s");
    expect(storagePanel.textContent).toContain("100 objects/s");
    expect(storagePanel.textContent).toContain("1 active flow");
    expect(storagePanel.textContent).toContain("worker-0 → worker-1 (20 PGs)");

    // Monitors quorum
    expect(storagePanel.textContent).toContain("3 daemons, quorum a,b");

    // OSD table & unassigned replacement disk
    expect(storagePanel.textContent).toContain("osd.0");
    expect(storagePanel.textContent).toContain("osd.7");
    expect(storagePanel.textContent).toContain("rack-a");
    expect(storagePanel.textContent).toContain("rack-b");
    expect(storagePanel.textContent).toContain("78%");
    expect(storagePanel.textContent).toContain("disk: OK");
    expect(storagePanel.textContent).toContain("disk: Failed");
    expect(storagePanel.textContent).toContain("d-w1-new (worker-1 bay 0)");
    expect(storagePanel.textContent).toContain("disk: New · no OSD");

    // Collapsible OSD section toggles cleanly
    const osdHeaderBtn = storagePanel.findAll((n) => n.classList.contains("storage-section-header"))[0]!;
    expect(osdHeaderBtn.getAttribute("aria-expanded")).toBe("true");
    osdHeaderBtn.click();
    expect(storagePanel.findAll((n) => n.classList.contains("storage-osd-table"))).toHaveLength(0);
    const reopenedHeaderBtn = storagePanel.findAll((n) => n.classList.contains("storage-section-header"))[0]!;
    reopenedHeaderBtn.click();
    expect(storagePanel.findAll((n) => n.classList.contains("storage-osd-table"))).toHaveLength(1);

    // Workloads panel highlights storageBlocked workload while showing running pod as frozen
    const workloadsGrid = root.findAll((n) => n.classList.contains("workloads-grid"))[0]!;
    const blockedChip = workloadsGrid.findAll((n) => n.getAttribute("data-storage-blocked") === "true")[0]!;
    expect(blockedChip.classList.contains("workload-chip-storage-blocked")).toBe(true);
    expect(blockedChip.textContent).toContain("postgres");
    expect(blockedChip.textContent).toContain("I/O blocked");
    expect(blockedChip.textContent).toContain("1 running · I/O frozen");

    // Storage camera preset button is visible and invokes onCameraPreset("storage")
    expect(storageCamBtn.classList.contains("ui-hidden")).toBe(false);
    storageCamBtn.click();
    expect(cb.onCameraPreset).toHaveBeenCalledWith("storage");

    // Network overlay defaults to On when snapshot.storage is present
    const netOverlayBtn = root.findAll((n) => n.getAttribute("data-control") === "network-overlay")[0]!;
    expect(netOverlayBtn.textContent).toContain("Network: On");

    // Terminal & command picker reuse cleanly with storage commands
    const opLog = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    expect(opLog.classList.contains("op-log-terminal")).toBe(true);
    expect(opLog.textContent).toContain("Storage Recovery Terminal");
    expect(opLog.textContent).toContain("ceph -s");
    fakeDoc.dispatchKey({ key: "1" });
    expect(cb.onAction).toHaveBeenCalledWith({
      type: "choose",
      decisionId: "replace-step-1",
      optionId: "remove-osd-7",
    });

    // Event log formats disk-status and osd-status events cleanly
    ui.handleEvents([
      { type: "disk-status", at: 60, diskId: "d-w1-1", health: "failed" },
      { type: "osd-status", at: 60, osdId: 7, up: false, in: true },
      { type: "osd-status", at: 660, osdId: 7, up: false, in: false },
      { type: "disk-status", at: 900, diskId: "d-w1-1", health: "removed" },
      { type: "disk-status", at: 1200, diskId: "d-w1-new", health: "new" },
    ]);
    const eventLogList = root.findAll((n) => n.classList.contains("event-log-list"))[0]!;
    expect(eventLogList.textContent).toContain("Disk d-w1-1: failed");
    expect(eventLogList.textContent).toContain("osd.7 down, in");
    expect(eventLogList.textContent).toContain("osd.7 down, out");
    expect(eventLogList.textContent).toContain("Disk d-w1-1: removed");
    expect(eventLogList.textContent).toContain("Disk d-w1-new: new");

    // Switching back to a non-storage snapshot hides Storage panel & Storage camera button cleanly
    ui.update(makeSnapshot(), playback);
    expect(hudLayer.classList.contains("hud-has-storage")).toBe(false);
    expect(storagePanel.classList.contains("ui-hidden")).toBe(true);
    expect(storageCamBtn.classList.contains("ui-hidden")).toBe(true);
    expect(leftTitle.textContent).toBe("Control Plane");

    ui.dispose();
  });

  it("renders Self-Healing panel, physical host states, cf app-style workload states, and terminal command picker without changing lessons 1-8", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: true, autoFollow: false };

    // Lessons 1-8 (no selfHealing / hostStates / crashed / suspect): Self-Healing panel & top badge stay hidden
    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    ui.update(makeSnapshot(), playback);

    const hudLayer = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    const selfHealPanel = root.findAll((n) => n.classList.contains("selfheal-panel"))[0]!;
    const topSelfHealBadge = root.findAll((n) => n.classList.contains("top-selfheal-badge"))[0]!;
    const workloadsGrid = root.findAll((n) => n.classList.contains("workloads-grid"))[0]!;
    expect(hudLayer.classList.contains("hud-has-selfheal")).toBe(false);
    expect(selfHealPanel.classList.contains("ui-hidden")).toBe(true);
    expect(topSelfHealBadge.classList.contains("ui-hidden")).toBe(true);
    expect(workloadsGrid.classList.contains("workloads-grid-apps")).toBe(false);

    // Self-healing snapshot with meltdown, physical hosts, alerts, crashed/suspect/pending/starting/evacuating instances, and terminal command picker
    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");
    const shSnap = makeSnapshot({
      simSeconds: 200,
      fromVersion: "11.0.5",
      toVersion: "11.0.5",
      clusterVersion: "11.0.5",
      vocabulary: {
        node: "VM",
        group: "Instance group",
        component: "Tile",
        drain: "Evacuate",
        disruptionRule: "none",
        host: "Hypervisor host",
        workloadInstance: "App instance",
        operation: "Self-Healing",
      },
      datacenter: {
        racks: [
          { id: "rack-a", label: "Rack A", floorIndex: 0, heightU: 42, zone: "z1" },
          { id: "rack-b", label: "Rack B", floorIndex: 1, heightU: 42, zone: "z2" },
        ],
        servers: [
          { id: "esxi-a1", name: "esxi-a1", rackId: "rack-a", slotU: 28, formFactor: "2U", model: "2U Server", zone: "z1" },
          { id: "esxi-b2", name: "esxi-b2", rackId: "rack-b", slotU: 22, formFactor: "2U", model: "2U Server", zone: "z2" },
        ],
      },
      nodes: [
        {
          id: "nats-1",
          name: "nats/1",
          role: "control-plane",
          groupId: "nats",
          lifecycle: "failed",
          schedulable: false,
          version: "11.0.5",
          power: "off",
          healthLed: "red",
          capacityCpu: 2,
          allocatedCpu: 0,
          hostServerId: "esxi-b2",
          zone: "z2",
          activity: "unresponsive agent",
        },
        {
          id: "cell-0",
          name: "cell/0",
          role: "worker",
          groupId: "cell",
          lifecycle: "ready",
          schedulable: true,
          version: "11.0.5",
          power: "on",
          healthLed: "green",
          capacityCpu: 10,
          allocatedCpu: 6,
          capacityMemoryGiB: 10,
          allocatedMemoryGiB: 6,
          hostServerId: "esxi-a1",
          zone: "z1",
        },
        {
          id: "cell-1",
          name: "cell/1",
          role: "worker",
          groupId: "cell",
          lifecycle: "ready",
          schedulable: true,
          version: "11.0.5",
          power: "on",
          healthLed: "green",
          capacityCpu: 10,
          allocatedCpu: 0,
          capacityMemoryGiB: 10,
          allocatedMemoryGiB: 0,
          hostServerId: "esxi-a1",
          zone: "z1",
        },
        {
          id: "cell-4",
          name: "cell/4",
          role: "worker",
          groupId: "cell",
          lifecycle: "failed",
          schedulable: false,
          version: "11.0.5",
          power: "faulted",
          healthLed: "red",
          capacityCpu: 10,
          allocatedCpu: 0,
          capacityMemoryGiB: 10,
          allocatedMemoryGiB: 0,
          hostServerId: "esxi-b2",
          zone: "z2",
          activity: "unresponsive agent",
        },
      ],
      workloads: [
        {
          id: "payments",
          name: "payments",
          kind: "app",
          replicas: 2,
          cpuPerReplica: 2,
          memoryPerReplicaGiB: 2,
          colorIndex: 1,
          availableReplicas: 1,
        },
        {
          id: "web-store",
          name: "web-store",
          kind: "app",
          replicas: 3,
          cpuPerReplica: 1,
          memoryPerReplicaGiB: 1,
          colorIndex: 0,
          availableReplicas: 1,
        },
      ],
      pods: [
        { id: "payments-0", workloadId: "payments", nodeId: "cell-0", phase: "running" },
        {
          id: "payments-1",
          workloadId: "payments",
          nodeId: "cell-0",
          phase: "crashed",
          crashCount: 3,
          restartAtSimSeconds: 228,
        },
        { id: "web-0", workloadId: "web-store", nodeId: "cell-0", phase: "evacuating" },
        { id: "web-1-old", workloadId: "web-store", nodeId: "cell-4", phase: "running", suspect: true },
        { id: "web-1-new", workloadId: "web-store", nodeId: "cell-0", phase: "starting" },
        {
          id: "web-2",
          workloadId: "web-store",
          nodeId: null,
          phase: "pending",
          reason: "insufficient resources: memory",
        },
      ],
      components: [],
      groups: [
        {
          id: "cell",
          name: "cell",
          nodeIds: ["cell-0", "cell-1", "cell-4"],
          paused: false,
          maxUnavailable: 1,
          updatedCount: 2,
          updatingCount: 0,
          degradedCount: 1,
        },
      ],
      alerts: [
        {
          id: "hm-timeout",
          name: "agent-4 has timed out",
          severity: "critical",
          message: "No heartbeat received for 60s",
          firedAtSimSeconds: 140,
          nodeId: "cell-4",
        },
      ],
      hostStates: [
        { serverId: "esxi-a1", power: "on", healthLed: "green", activity: "HA restarting VMs" },
        { serverId: "esxi-b2", power: "faulted", healthLed: "red", activity: "not responding" },
      ],
      selfHealing: {
        name: "Auto-Resurrector",
        enabled: true,
        state: "meltdown",
        unhealthy: 6,
        total: 22,
        detail: "We are in meltdown: 6 of 22 agents unhealthy (27%)",
      },
      operationLog: [
        { at: 180, kind: "command", shellPrompt: "admin@ops:~$", text: "bosh instances" },
        { at: 181, kind: "output", text: "cell/4  unresponsive agent  z2" },
      ],
      pendingDecision: {
        id: "cck-pick",
        style: "command",
        shellPrompt: "admin@ops:~$",
        prompt: "Pick the next diagnostic command:",
        options: [
          { id: "cck", label: "bosh -d cf cck" },
          { id: "auto", label: "bosh -d cf cck --auto" },
        ],
      },
    });

    ui.update(shSnap, playback);

    // Top bar & Left panel switch to Self-Healing with meltdown state, ratio, detail, alerts, cells, and hosts
    expect(hudLayer.classList.contains("hud-has-selfheal")).toBe(true);
    expect(selfHealPanel.classList.contains("ui-hidden")).toBe(false);
    expect(topSelfHealBadge.classList.contains("ui-hidden")).toBe(false);
    expect(topSelfHealBadge.textContent).toContain("Auto-Resurrector: MELTDOWN");
    expect(topSelfHealBadge.getAttribute("data-selfheal-state")).toBe("meltdown");

    const leftTitle = root.findAll((n) => n.classList.contains("hud-panel-title"))[0]!;
    const rightTitle = root.findAll((n) => n.classList.contains("hud-panel-title"))[1]!;
    expect(leftTitle.textContent).toBe("Self-Healing");
    expect(rightTitle.textContent).toBe("App instances");
    // Redundant Version metric is hidden when fromVersion === toVersion === clusterVersion under selfHealing
    const versionMetricEl = root.findAll((n) => n.classList.contains("hud-metric"))[0]!;
    expect(versionMetricEl.classList.contains("ui-hidden")).toBe(true);
    expect(selfHealPanel.textContent).toContain("Auto-Resurrector");
    expect(selfHealPanel.textContent).toContain("Enabled");
    expect(selfHealPanel.textContent).toContain("Meltdown");
    expect(selfHealPanel.textContent).toContain("6 / 22 unhealthy (27%)");
    expect(selfHealPanel.textContent).toContain("We are in meltdown: 6 of 22 agents unhealthy (27%)");

    // Disabled state renders a single Disabled badge (never duplicate Disabled + Disabled)
    ui.update(
      {
        ...shSnap,
        selfHealing: { name: "Auto-Resurrector", enabled: false, state: "disabled" },
      },
      playback,
    );
    const disabledBadges = selfHealPanel.findAll((n) => n.classList.contains("selfheal-system-badges"))[0]!;
    expect(disabledBadges.children).toHaveLength(1);
    expect(disabledBadges.textContent).toBe("Disabled");
    // Restore meltdown snapshot for remaining assertions
    ui.update(shSnap, playback);

    // Alerts surfaced inside self-healing panel
    expect(selfHealPanel.textContent).toContain("agent-4 has timed out");
    expect(selfHealPanel.textContent).toContain("No heartbeat received for 60s");

    // Compute cells table: healthy, empty recreated cell, failed cell with activity, and other affected VMs
    expect(selfHealPanel.textContent).toContain("cell/0");
    expect(selfHealPanel.textContent).toContain("cell/1");
    expect(selfHealPanel.textContent).toContain("0 · empty");
    expect(selfHealPanel.textContent).toContain("cell/4");
    expect(selfHealPanel.textContent).toContain("unresponsive agent");
    expect(selfHealPanel.textContent).toContain("Other affected VMs (1): nats/1 (z2)");

    // Physical hosts table: power, LED, activity, and unhealthy VM counts
    expect(selfHealPanel.textContent).toContain("esxi-a1");
    expect(selfHealPanel.textContent).toContain("HA restarting VMs");
    expect(selfHealPanel.textContent).toContain("esxi-b2");
    expect(selfHealPanel.textContent).toContain("not responding");
    expect(selfHealPanel.textContent).toContain("Faulted");
    expect(selfHealPanel.textContent).toContain("2 (2 down)");

    // Collapsible workers & hosts sections toggle cleanly
    const sectionHeaders = selfHealPanel.findAll((n) => n.classList.contains("selfheal-section-header"));
    expect(sectionHeaders.length).toBe(3); // alerts, workers, hosts
    sectionHeaders[2]!.click(); // collapse hosts
    expect(selfHealPanel.findAll((n) => n.classList.contains("selfheal-hosts-table"))).toHaveLength(0);
    selfHealPanel.findAll((n) => n.classList.contains("selfheal-section-header"))[2]!.click(); // reopen hosts
    expect(selfHealPanel.findAll((n) => n.classList.contains("selfheal-hosts-table"))).toHaveLength(1);

    // cf app-style Workloads panel renders crashed (with crashCount + backoff), suspect, pending+reason, starting, evacuating
    expect(workloadsGrid.classList.contains("workloads-grid-apps")).toBe(true);
    expect(workloadsGrid.textContent).toContain("payments");
    expect(workloadsGrid.textContent).toContain("1/2");
    expect(workloadsGrid.textContent).toContain("1 crashed");
    expect(workloadsGrid.textContent).toContain("crashes: 3");
    expect(workloadsGrid.textContent).toContain("restart in 28s");
    expect(workloadsGrid.textContent).toContain("web-store");
    expect(workloadsGrid.textContent).toContain("1 suspect");
    expect(workloadsGrid.textContent).toContain("1 starting");
    expect(workloadsGrid.textContent).toContain("1 evacuating");
    expect(workloadsGrid.textContent).toContain("1 pending (insufficient resources: memory)");
    expect(workloadsGrid.textContent).toContain("insufficient resources: memory");

    // Advancing simSeconds updates the crashed instance backoff countdown cleanly
    ui.update({ ...shSnap, simSeconds: 210 }, playback);
    expect(workloadsGrid.textContent).toContain("restart in 18s");

    // Terminal & command picker work seamlessly alongside Self-Healing panel
    const opLog = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    expect(opLog.classList.contains("op-log-terminal")).toBe(true);
    expect(opLog.textContent).toContain("Self-Healing Terminal");
    expect(opLog.textContent).toContain("bosh instances");
    expect(opLog.textContent).toContain("cell/4  unresponsive agent  z2");

    fakeDoc.dispatchKey({ key: "1" });
    expect(cb.onAction).toHaveBeenCalledWith({
      type: "choose",
      decisionId: "cck-pick",
      optionId: "cck",
    });

    // Event log formats pod-crashed cleanly
    ui.handleEvents([{ type: "pod-crashed", at: 210, podId: "payments-1", nodeId: "cell-0", crashCount: 3 }]);
    const eventLogList = root.findAll((n) => n.classList.contains("event-log-list"))[0]!;
    expect(eventLogList.textContent).toContain("Instance payments-1 crashed (3)");

    // Switching back to a standard Lesson 1-8 snapshot hides Self-Healing UI cleanly
    ui.update(makeSnapshot(), playback);
    expect(hudLayer.classList.contains("hud-has-selfheal")).toBe(false);
    expect(selfHealPanel.classList.contains("ui-hidden")).toBe(true);
    expect(topSelfHealBadge.classList.contains("ui-hidden")).toBe(true);
    expect(workloadsGrid.classList.contains("workloads-grid-apps")).toBe(false);
    expect(leftTitle.textContent).toBe("Control Plane");

    ui.dispose();
  });

  it("enforces first-start defaults (captions Off, collapsed terminal, Medium text, Daylight room), C/T/D/V/? hotkeys, More + glossary popover, and persistence", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    // Lesson page walkthrough copy tells player how to turn captions on
    ui.showTitle(SAMPLE_LESSONS);
    const card = root.findAll((n) => n.classList.contains("catalog-card"))[0]!;
    card.click();
    const wtBtn = root.findAll((n) => n.classList.contains("lesson-play-btn-walkthrough"))[0]!;
    expect(wtBtn.textContent).toContain("press C for captions");

    // Start walkthrough: check all defaults
    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    const longBody =
      "This is a detailed explanation of why the cluster operator drains worker nodes one at a time while respecting PodDisruptionBudgets and keeping application replicas available throughout the rollout.";
    ui.update(
      makeSnapshot({
        caption: {
          title: "Draining worker-1",
          body: longBody,
          term: { word: "PDB", meaning: "PodDisruptionBudget protects minimum replicas." },
        },
      }),
      { playing: true, speed: 60, captionsOn: false, autoFollow: true, roomStyle: "daylight" },
    );

    const captionCard = root.findAll((n) => n.classList.contains("caption-card"))[0]!;
    const captionsBtn = root.findAll((n) => n.getAttribute("data-control") === "captions")[0]!;
    expect(captionCard.classList.contains("ui-hidden")).toBe(true);
    expect(captionsBtn.textContent).toContain("Captions: Off");
    expect(fakeDoc.documentElement.style.fontSize).toBe("15px");
    expect(fakeDoc.documentElement.getAttribute("data-text-size")).toBe("medium");

    // C cycles Off -> Compact -> Full -> Off
    fakeDoc.dispatchKey({ key: "c" });
    expect(captionCard.classList.contains("ui-hidden")).toBe(false);
    expect(captionCard.classList.contains("caption-card-compact")).toBe(true);
    expect(captionsBtn.textContent).toContain("Captions: Compact");

    // Compact "More" expands until next caption; glossary chip opens popover
    const moreBtn = captionCard.findAll((n) => n.classList.contains("caption-more-btn"))[0]!;
    expect(moreBtn.classList.contains("ui-hidden")).toBe(false);
    moreBtn.click();
    expect(captionCard.classList.contains("caption-card-expanded")).toBe(true);

    const glossaryChip = captionCard.findAll((n) => n.classList.contains("caption-glossary-chip"))[0]!;
    const glossaryPopover = captionCard.findAll((n) => n.classList.contains("caption-glossary-popover"))[0]!;
    expect(glossaryPopover.classList.contains("ui-hidden")).toBe(true);
    glossaryChip.click();
    expect(glossaryPopover.classList.contains("ui-hidden")).toBe(false);
    expect(glossaryPopover.textContent).toContain("PodDisruptionBudget protects minimum replicas.");

    // Next caption resets "More" back to clamped
    ui.update(
      makeSnapshot({
        caption: {
          title: "Rebooting worker-1",
          body: longBody + " Firmware POST is now running.",
        },
      }),
      { playing: true, speed: 60, captionsOn: true, autoFollow: true, roomStyle: "daylight" },
    );
    expect(captionCard.classList.contains("caption-card-expanded")).toBe(false);

    // C again -> Full
    fakeDoc.dispatchKey({ key: "C" });
    expect(captionCard.classList.contains("caption-card-full")).toBe(true);
    expect(captionsBtn.textContent).toContain("Captions: Full");

    // C again -> Off
    fakeDoc.dispatchKey({ key: "c" });
    expect(captionCard.classList.contains("ui-hidden")).toBe(true);
    expect(captionsBtn.textContent).toContain("Captions: Off");

    // C once more -> Compact so we can verify persistence across reload
    fakeDoc.dispatchKey({ key: "c" });

    // T cycles text size Medium -> Large (18px) -> XL (22px) -> Small (13px) -> Medium (15px)
    fakeDoc.dispatchKey({ key: "t" });
    expect(fakeDoc.documentElement.style.fontSize).toBe("18px");
    fakeDoc.dispatchKey({ key: "T" });
    expect(fakeDoc.documentElement.style.fontSize).toBe("22px");
    fakeDoc.dispatchKey({ key: "t" });
    expect(fakeDoc.documentElement.style.fontSize).toBe("13px");
    fakeDoc.dispatchKey({ key: "t" });
    expect(fakeDoc.documentElement.style.fontSize).toBe("15px");
    // Leave at Large (18px) to verify persistence
    fakeDoc.dispatchKey({ key: "t" });
    expect(fakeDoc.documentElement.style.fontSize).toBe("18px");

    // D cycles room style Daylight -> Simple -> Night -> Daylight
    fakeDoc.dispatchKey({ key: "d" });
    expect(cb.onSetRoomStyle).toHaveBeenLastCalledWith("simple");
    fakeDoc.dispatchKey({ key: "D" });
    expect(cb.onSetRoomStyle).toHaveBeenLastCalledWith("night");

    // V toggles View settings popover; Esc closes popover instead of exiting to title
    const vsPopover = root.findAll((n) => n.classList.contains("view-settings-popover"))[0]!;
    expect(vsPopover.classList.contains("ui-hidden")).toBe(true);
    fakeDoc.dispatchKey({ key: "v" });
    expect(vsPopover.classList.contains("ui-hidden")).toBe(false);
    fakeDoc.dispatchKey({ key: "Escape" });
    expect(vsPopover.classList.contains("ui-hidden")).toBe(true);
    expect(cb.onExitToTitle).not.toHaveBeenCalled();

    // ? toggles in-run help popover listing C, L, T, D, V
    const helpPopover = root.findAll((n) => n.classList.contains("hud-help-popover"))[0]!;
    fakeDoc.dispatchKey({ key: "?" });
    expect(helpPopover.classList.contains("ui-hidden")).toBe(false);
    expect(helpPopover.textContent).toContain("Cycle text size");
    expect(helpPopover.textContent).toContain("Cycle room style");
    expect(helpPopover.textContent).toContain("View settings");
    fakeDoc.dispatchKey({ key: "Escape" });
    expect(helpPopover.classList.contains("ui-hidden")).toBe(true);

    // Side panel status dots reflect worst status (error on stalled/degraded, warning on warning/progressing, ok when healthy)
    const rightDot = root.findAll((n) => n.classList.contains("hud-panel-right"))[0]!
      .findAll((n) => n.classList.contains("hud-panel-status-dot"))[0]!;
    expect(rightDot.getAttribute("data-status")).toBe("error");
    ui.update(
      makeSnapshot({
        stalled: false,
        alerts: [{ id: "w1", name: "MinorNotice", severity: "warning", message: "Draining", firedAtSimSeconds: 10 }],
        groups: [
          {
            id: "worker",
            name: "worker",
            nodeIds: ["w0"],
            paused: false,
            maxUnavailable: 1,
            updatedCount: 0,
            updatingCount: 1,
            degradedCount: 0,
          },
        ],
      }),
      { playing: true, speed: 60, captionsOn: true, autoFollow: true, roomStyle: "night" },
    );
    expect(rightDot.getAttribute("data-status")).toBe("warning");
    ui.update(
      makeSnapshot({
        stalled: false,
        alerts: [],
        groups: [
          {
            id: "worker",
            name: "worker",
            nodeIds: ["w0"],
            paused: false,
            maxUnavailable: 1,
            updatedCount: 1,
            updatingCount: 0,
            degradedCount: 0,
          },
        ],
        nodes: [
          {
            id: "w0",
            name: "worker-0",
            role: "worker",
            groupId: "worker",
            lifecycle: "ready",
            schedulable: true,
            version: "4.22.24",
            power: "on",
            healthLed: "green",
            capacityCpu: 16,
            allocatedCpu: 2,
          },
        ],
        pods: [],
      }),
      { playing: true, speed: 60, captionsOn: true, autoFollow: true, roomStyle: "night" },
    );
    expect(rightDot.getAttribute("data-status")).toBe("ok");

    // Room fallback notice shows and dismisses cleanly
    ui.showRoomNotice("Switched to the simple room for speed — change it in View settings");
    const roomNotice = root.findAll((n) => n.classList.contains("room-notice"))[0]!;
    expect(roomNotice.classList.contains("ui-hidden")).toBe(false);
    expect(roomNotice.textContent).toContain("Switched to the simple room for speed");

    ui.dispose();

    // Reload: a brand new createUI instance restores persisted preferences from rackline.view.v1
    const root2 = new FakeNode("div");
    const ui2 = createUI(root2 as unknown as HTMLElement, cb);
    ui2.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    ui2.update(makeSnapshot(), { playing: true, speed: 60, captionsOn: true, autoFollow: true, roomStyle: "night" });
    expect(fakeDoc.documentElement.style.fontSize).toBe("18px");
    const captionsBtn2 = root2.findAll((n) => n.getAttribute("data-control") === "captions")[0]!;
    expect(captionsBtn2.textContent).toContain("Captions: Compact");
    ui2.dispose();
  });

  it("keeps Capacity panel hidden for lessons 1-9 snapshots without capacity fields", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    ui.update(makeSnapshot(), { playing: false, speed: 60, captionsOn: false, autoFollow: true });

    const hudLayer = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    const capacityWrap = root.findAll((n) => n.classList.contains("capacity-panel"))[0]!;
    expect(hudLayer.classList.contains("hud-has-capacity")).toBe(false);
    expect(capacityWrap.classList.contains("ui-hidden")).toBe(true);
    ui.dispose();
  });

  it("renders Capacity panel, hides unjoined servers until joined, polishes workload statuses, reuses terminal with admin@worker-6:~$, and supports capacity glossary terms", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);
    ui.startRun(SAMPLE_LESSONS[0]!, "challenge", "happy");

    const baseCapacitySnapshot = makeSnapshot({
      simSeconds: 3600,
      platformId: "kubernetes",
      platformName: "Kubernetes",
      fromVersion: "v1.37.3",
      toVersion: "v1.37.3",
      clusterVersion: "v1.37.3",
      stalled: false,
      alerts: [],
      vocabulary: {
        node: "Node",
        group: "NodeGroup",
        component: "Control Plane",
        drain: "Drain",
        disruptionRule: "PodDisruptionBudget",
        workloadInstance: "Pod",
        operation: "Capacity",
      },
      components: [],
      nodes: [
        {
          id: "cp-0",
          name: "cp-0",
          role: "control-plane",
          groupId: "cp",
          lifecycle: "ready",
          schedulable: false,
          version: "v1.37.3",
          power: "on",
          healthLed: "green",
          capacityCpu: 8,
          allocatedCpu: 2,
          usedCpu: 0.8,
          capacityMemoryGiB: 32,
          allocatedMemoryGiB: 8,
          usedMemoryGiB: 5,
          taints: ["node-role.kubernetes.io/control-plane:NoSchedule"],
        },
        {
          id: "worker-2",
          name: "worker-2",
          role: "worker",
          groupId: "workers",
          lifecycle: "ready",
          schedulable: true,
          version: "v1.37.3",
          power: "on",
          healthLed: "amber",
          capacityCpu: 16,
          allocatedCpu: 15.2,
          usedCpu: 4,
          capacityMemoryGiB: 128,
          allocatedMemoryGiB: 48,
          usedMemoryGiB: 127.8,
          pressure: ["MemoryPressure"],
          taints: ["node.kubernetes.io/memory-pressure:NoSchedule"],
        },
        {
          id: "worker-6",
          name: "worker-6",
          role: "worker",
          groupId: "workers",
          lifecycle: "not-ready",
          schedulable: false,
          version: "v1.37.3",
          power: "on",
          healthLed: "off",
          capacityCpu: 16,
          allocatedCpu: 0,
          usedCpu: 0,
          capacityMemoryGiB: 128,
          allocatedMemoryGiB: 0,
          usedMemoryGiB: 0,
          joined: false,
        },
      ],
      groups: [
        {
          id: "cp",
          name: "control-plane",
          nodeIds: ["cp-0"],
          paused: false,
          maxUnavailable: 1,
          updatedCount: 1,
          updatingCount: 0,
          degradedCount: 0,
        },
        {
          id: "workers",
          name: "workers",
          nodeIds: ["worker-2", "worker-6"],
          paused: false,
          maxUnavailable: 1,
          updatedCount: 1,
          updatingCount: 0,
          degradedCount: 0,
        },
      ],
      workloads: [
        {
          id: "web",
          name: "web-frontend",
          kind: "app",
          controller: "Deployment",
          replicas: 10,
          cpuPerReplica: 2,
          memoryPerReplicaGiB: 4,
          colorIndex: 0,
          availableReplicas: 8,
          resources: {
            namespace: "shop",
            cpuLimitPerReplica: 4,
            memoryLimitPerReplicaGiB: 8,
            cpuUsagePerReplica: 2.8,
            memoryUsagePerReplicaGiB: 2.5,
            qosClass: "Burstable",
            priorityClassName: "business-critical",
            priority: 100000,
          },
          hpa: {
            minReplicas: 3,
            maxReplicas: 10,
            targetCpuUtilizationPercent: 70,
            currentCpuUtilizationPercent: 140,
            desiredReplicas: 14,
            limitedReason: "TooManyReplicas",
          },
        },
        {
          id: "img",
          name: "image-resizer",
          kind: "app",
          controller: "Deployment",
          replicas: 1,
          cpuPerReplica: 0,
          memoryPerReplicaGiB: 0.5,
          colorIndex: 2,
          availableReplicas: 0,
          resources: {
            namespace: "media",
            memoryLimitPerReplicaGiB: 1,
            cpuUsagePerReplica: 0.2,
            memoryUsagePerReplicaGiB: 1,
            qosClass: "Burstable",
            priority: 0,
          },
        },
      ],
      pods: [
        {
          id: "web-9",
          workloadId: "web",
          nodeId: null,
          phase: "pending",
          reason: "0/9 nodes are available: 3 node(s) had untolerated taint(s), 6 Insufficient cpu.",
          nominatedNodeId: "worker-2",
        },
        {
          id: "img-0",
          workloadId: "img",
          nodeId: "worker-2",
          phase: "crashed",
          statusText: "CrashLoopBackOff",
          lastTerminationReason: "OOMKilled",
          crashCount: 3,
          restartAtSimSeconds: 3640,
        },
      ],
      capacity: {
        failedPods: [
          {
            id: "ev-1",
            name: "image-resizer-old-k2x8p",
            namespace: "media",
            workloadId: "img",
            nodeId: "worker-2",
            reason: "Evicted",
            message: "The node was low on resource: memory. Threshold quantity: 100Mi, available: 91236Ki.",
            atSimSeconds: 3550,
          },
        ],
        priorityClasses: [
          { name: "system-node-critical", value: 2000001000, builtIn: true },
          { name: "business-critical", value: 100000, globalDefault: true },
          { name: "batch-low", value: -10, preemptionPolicy: "Never" },
        ],
        quotas: [
          {
            namespace: "reports",
            name: "reports-quota",
            hard: { "requests.cpu": "8", "requests.memory": "32Gi" },
            used: { "requests.cpu": "8", "requests.memory": "24Gi" },
            usedFraction: { "requests.cpu": 1, "requests.memory": 0.75 },
          },
        ],
        limitRanges: [
          {
            namespace: "reports",
            name: "reports-limits",
            defaultRequest: { cpu: "250m", memory: "512Mi" },
            default: { cpu: "1", memory: "1Gi" },
          },
        ],
        joinTokens: [
          { id: "old123", expiresAtSimSeconds: 100, expired: true },
          { id: "new456", expiresAtSimSeconds: 3600 + 86400, expired: false },
          { id: "inf789", expiresAtSimSeconds: null, expired: false },
        ],
      },
      caption: {
        title: "Idle CPUs, full requests",
        body: "The scheduler checks requests, not actual CPU usage.",
        term: { word: "Requests", meaning: "Minimum CPU/memory reserved for scheduling." },
      },
      operationLog: [
        { at: 3580, kind: "command", shellPrompt: "admin@cp-0:~$", text: "kubeadm token create --print-join-command" },
        { at: 3581, kind: "output", text: "kubeadm join api.cluster.example:6443 --token new456.0123456789abcdef --discovery-token-ca-cert-hash sha256:aaaa" },
      ],
      pendingDecision: {
        id: "join-worker-6",
        prompt: "Join worker-6 to the cluster",
        style: "command",
        shellPrompt: "admin@worker-6:~$",
        options: [
          { id: "opt-join", label: "sudo kubeadm join api.cluster.example:6443 --token new456.0123456789abcdef --discovery-token-ca-cert-hash sha256:aaaa" },
        ],
      },
    });

    ui.update(baseCapacitySnapshot, { playing: false, speed: 60, captionsOn: true, autoFollow: true });

    const hudLayer = root.findAll((n) => n.classList.contains("hud-layer"))[0]!;
    const capacityWrap = root.findAll((n) => n.classList.contains("capacity-panel"))[0]!;
    expect(hudLayer.classList.contains("hud-has-capacity")).toBe(true);
    expect(capacityWrap.classList.contains("ui-hidden")).toBe(false);

    // Unjoined worker-6 MUST be hidden from Capacity panel nodes and right-panel groups
    const capNodeRows = capacityWrap.findAll((n) => n.attributes.has("data-capacity-node"));
    expect(capNodeRows.map((n) => n.getAttribute("data-capacity-node"))).toEqual(["worker-2", "cp-0"]);
    const rightGroupsSection = root.findAll((n) => n.classList.contains("hud-groups-section"))[0]!;
    expect(rightGroupsSection.textContent).not.toContain("worker-6");

    // Verify idle-but-full gap, MemoryPressure, taints, Pending + nominatedNode, HPA, Evicted, Quota, LimitRange, PriorityClasses, Join Tokens
    const capText = capacityWrap.textContent;
    expect(capText).toContain("Req/Use gap +70%");
    expect(capText).toContain("Req 95%");
    expect(capText).toContain("Use 25%");
    expect(capText).toContain("MemoryPressure");
    expect(capText).toContain("node.kubernetes.io/memory-pressure:NoSchedule");
    expect(capText).toContain("Nominated node: worker-2");
    expect(capText).toContain("Insufficient cpu");
    expect(capText).toContain("cpu: 140%/70%");
    expect(capText).toContain("ScalingLimited: TooManyReplicas");
    expect(capText).toContain("image-resizer-old-k2x8p");
    expect(capText).toContain("Evicted");
    expect(capText).toContain("reports / reports-quota");
    expect(capText).toContain("8 / 8 (100%)");
    expect(capText).toContain("defaultRequest: cpu=250m, memory=512Mi");
    expect(capText).toContain("system-node-critical");
    expect(capText).toContain("globalDefault");
    expect(capText).toContain("old123");
    expect(capText).toContain("expired");
    expect(capText).toContain("new456");
    expect(capText).toContain("24h 00m");
    expect(capText).toContain("inf789");
    expect(capText).toContain("<forever>");

    // Glossary inside Capacity panel is collapsed by default and expands on click
    expect(capacityWrap.findAll((n) => n.attributes.has("data-glossary-entry"))).toHaveLength(0);
    const glossaryToggle = capacityWrap.findAll(
      (n) => n.getAttribute("data-capacity-toggle") === "glossaryCollapsed",
    )[0]!;
    glossaryToggle.click();
    const glossaryEntries = capacityWrap.findAll((n) => n.attributes.has("data-glossary-entry"));
    expect(glossaryEntries.length).toBe(9);
    expect(capacityWrap.textContent).toContain("Bootstrap token");
    expect(capacityWrap.textContent).toContain("QoS class");

    // Right-panel Workloads shows CrashLoopBackOff, OOMKilled, restart countdown, QoS, priorityClassName, HPA, nominatedNode
    const workloadsWrap = root.findAll((n) => n.classList.contains("hud-workloads-section"))[0]!;
    expect(workloadsWrap.textContent).toContain("CrashLoopBackOff");
    expect(workloadsWrap.textContent).toContain("last: OOMKilled");
    expect(workloadsWrap.textContent).toContain("restarts: 3");
    expect(workloadsWrap.textContent).toContain("restart in 40s");
    expect(workloadsWrap.textContent).toContain("Burstable");
    expect(workloadsWrap.textContent).toContain("business-critical (100000)");
    expect(workloadsWrap.textContent).toContain("nominated → worker-2");

    // Command decision with admin@worker-6:~$ auto-opens terminal in challenge mode & renders prompt
    const opLogPanel = root.findAll((n) => n.classList.contains("op-log-panel"))[0]!;
    expect(opLogPanel.classList.contains("op-log-expanded")).toBe(true);
    expect(hudLayer.classList.contains("hud-terminal-open")).toBe(true);
    const decisionDialog = root.findAll((n) => n.classList.contains("decision-dialog"))[0]!;
    expect(decisionDialog.classList.contains("decision-dialog-command")).toBe(true);
    expect(decisionDialog.textContent).toContain("admin@worker-6:~$");
    expect(decisionDialog.textContent).toContain("worker-6");

    // Compact workload pending badge shows concise reason (not full 200-char FitError) with full reason in tooltip
    const pendingBadge = workloadsWrap.findAll((n) => n.classList.contains("workload-phase-pending"))[0]!;
    expect(pendingBadge.textContent).toBe("1 pending (Insufficient cpu)");
    expect(pendingBadge.title).toContain("0/9 nodes are available");

    // Caption glossary chip displays capacity term cleanly when captions are turned on
    fakeDoc.dispatchKey({ key: "c" });
    const glossaryChip = root.findAll((n) => n.classList.contains("caption-glossary-chip"))[0]!;
    expect(glossaryChip.getAttribute("data-glossary-term")).toBe("Requests");
    expect(glossaryChip.textContent).toContain("Glossary · Requests");

    // Once worker-6 joins, it appears in both Capacity panel and right-panel groups
    const afterJoin = makeSnapshot({
      ...baseCapacitySnapshot,
      pendingDecision: undefined,
      nodes: baseCapacitySnapshot.nodes.map((n) =>
        n.id === "worker-6"
          ? { ...n, joined: true, lifecycle: "ready" as const, schedulable: true, healthLed: "green" as const }
          : n,
      ),
    });
    ui.update(afterJoin, { playing: false, speed: 60, captionsOn: true, autoFollow: true });
    const capNodesAfter = capacityWrap.findAll((n) => n.attributes.has("data-capacity-node"));
    expect(capNodesAfter.map((n) => n.getAttribute("data-capacity-node"))).toContain("worker-6");
    expect(rightGroupsSection.textContent).toContain("worker-6");
    // Terminal auto-collapses again after command decision is answered
    expect(opLogPanel.classList.contains("op-log-collapsed")).toBe(true);
    expect(hudLayer.classList.contains("hud-terminal-open")).toBe(false);

    // Unjoined spare server with healthLed "off" and lifecycle "not-ready" does NOT turn right panel dot amber/red
    const healthyWithUnjoined = makeSnapshot({
      ...baseCapacitySnapshot,
      pendingDecision: undefined,
      pods: [],
      capacity: { failedPods: [], priorityClasses: [], quotas: [], limitRanges: [], joinTokens: [] },
      nodes: [
        {
          id: "worker-2",
          name: "worker-2",
          role: "worker",
          groupId: "workers",
          lifecycle: "ready",
          schedulable: true,
          version: "v1.37.3",
          power: "on",
          healthLed: "green",
          capacityCpu: 16,
          allocatedCpu: 6,
          usedCpu: 4,
          capacityMemoryGiB: 128,
          allocatedMemoryGiB: 32,
          usedMemoryGiB: 24,
        },
        {
          id: "worker-6",
          name: "worker-6",
          role: "worker",
          groupId: "workers",
          lifecycle: "not-ready",
          schedulable: false,
          version: "v1.37.3",
          power: "on",
          healthLed: "off",
          capacityCpu: 16,
          allocatedCpu: 0,
          usedCpu: 0,
          joined: false,
        },
      ],
      groups: [
        {
          id: "workers",
          name: "workers",
          nodeIds: ["worker-2", "worker-6"],
          paused: false,
          maxUnavailable: 1,
          updatedCount: 1,
          updatingCount: 0,
          degradedCount: 0,
        },
      ],
    });
    ui.update(healthyWithUnjoined, { playing: false, speed: 60, captionsOn: true, autoFollow: true });
    const rightDot = root.findAll((n) => n.classList.contains("hud-panel-right"))[0]!
      .findAll((n) => n.classList.contains("hud-panel-status-dot"))[0]!;
    expect(rightDot.getAttribute("data-status")).toBe("ok");

    ui.dispose();
  });
});
