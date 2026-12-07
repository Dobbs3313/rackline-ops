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
  type = "";
  title = "";
  id = "";
  htmlFor = "";
  disabled = false;
  value = "";
  selected = false;
  isContentEditable = false;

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

  get textContent(): string {
    if (this.tagName === "#TEXT") return this._text;
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this._text = String(v);
    this.children = [];
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === "class") this.className = v;
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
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
    this.dispatchEvent({ type: "click", detail: 1 });
  }
  blur(): void {}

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
  };
}

const SAMPLE_LESSONS: LessonDefinition[] = [
  {
    id: "openshift-upgrade",
    title: "OpenShift 4.x Bare-Metal Upgrade",
    platformId: "openshift",
    summary: "Upgrade control plane and worker nodes.",
    available: true,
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

  beforeEach(() => {
    const installed = installFakeDocument();
    fakeDoc = installed.fakeDocument;
    docListeners = installed.docListeners;
  });

  afterEach(() => {
    delete (globalThis as unknown as { document?: unknown }).document;
  });

  it("renders title screen with coming soon cards and starts selected lesson/mode/scenario", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    ui.showTitle(SAMPLE_LESSONS);

    const titleScreen = root.findAll((n) => n.classList.contains("title-screen"))[0]!;
    expect(titleScreen.classList.contains("ui-hidden")).toBe(false);
    expect(titleScreen.textContent).toContain("Coming soon");

    const challengeBtn = titleScreen.findAll(
      (n) => n.classList.contains("mode-card") && n.textContent.includes("Challenge"),
    )[0]!;
    challengeBtn.click();

    const scenario2Btn = titleScreen.findAll(
      (n) => n.classList.contains("scenario-card") && n.textContent.includes("PDB blocks drain"),
    )[0]!;
    scenario2Btn.click();

    const startBtn = titleScreen.findAll((n) => n.classList.contains("title-start-btn"))[0]!;
    startBtn.click();

    expect(cb.onStartLesson).toHaveBeenCalledWith("openshift-upgrade", "challenge", "pdb-block");
    ui.dispose();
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
    expect(hud.textContent).toContain("Glossary · PDB");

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

    fakeDoc.dispatchKey({ key: "c" });
    expect(cb.onToggleCaptions).toHaveBeenCalledTimes(1);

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

  it("starts walkthrough mode with compact side panels and toggles them via [ / ] and buttons", () => {
    const root = new FakeNode("div");
    const cb = makeCallbacks();
    const ui = createUI(root as unknown as HTMLElement, cb);

    ui.showTitle(SAMPLE_LESSONS);
    ui.startRun(SAMPLE_LESSONS[0]!, "walkthrough", "happy");
    const playback: PlaybackState = { playing: true, speed: 60, captionsOn: true, autoFollow: true };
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

    // Toggle right panel via ] key -> expanded, then collapse via button
    fakeDoc.dispatchKey({ key: "]", code: "BracketRight" });
    expect(rightPanel.classList.contains("hud-panel-compact")).toBe(false);

    const rightSummaryBtn = rightPanel.findAll(
      (n) => n.tagName === "BUTTON" && n.textContent.includes("Summary"),
    )[0]!;
    rightSummaryBtn.click();
    expect(rightPanel.classList.contains("hud-panel-compact")).toBe(true);

    ui.dispose();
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
    const unavailableCard = root.findAll((n) => n.classList.contains("lesson-card-disabled"))[0]!;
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
    expect(opLogPanel.classList.contains("op-log-compact")).toBe(true);
    expect(opLogPanel.findAll((n) => n.classList.contains("op-log-line-error"))).toHaveLength(1);

    // L hotkey toggles compact <-> expanded
    fakeDoc.dispatchKey({ key: "l" });
    expect(opLogPanel.classList.contains("op-log-expanded")).toBe(true);
    fakeDoc.dispatchKey({ key: "L" });
    expect(opLogPanel.classList.contains("op-log-compact")).toBe(true);

    ui.dispose();
  });

  it("renders Follow toggle with A shortcut, title help entry, manual preset clicks, and follow-off notice", () => {
    vi.useFakeTimers();
    try {
      const root = new FakeNode("div");
      const cb = makeCallbacks();
      const ui = createUI(root as unknown as HTMLElement, cb);

      ui.showTitle(SAMPLE_LESSONS);
      const shortcutsText = root.findAll((n) => n.classList.contains("title-shortcuts"))[0]!.textContent;
      expect(shortcutsText).toContain("A Follow");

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
});
