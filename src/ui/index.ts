import {
  STATUS_COLORS,
  type CameraPreset,
  type ClusterSnapshot,
  type Id,
  type LessonDefinition,
  type Mode,
  type PlaybackState,
  type ScoreReport,
  type SimEvent,
  type UICallbacks,
  type UIController,
} from "../core/contracts";
import { createIcon, type UiIconName } from "./icons";
import "./styles.css";
import {
  buildDebriefViewModel,
  clamp01,
  formatClock,
  groupComponents,
  pluralize,
  resolveKeyAction,
  summarizeAlerts,
  summarizeControlPlane,
  summarizeGroups,
  summarizeWorkloads,
  type ScreenMode,
} from "./viewModel";

const SPEED_OPTIONS = [1, 10, 60, 300] as const;

const CAMERA_PRESETS: readonly { id: CameraPreset; label: string }[] = [
  { id: "room", label: "Whole room" },
  { id: "control-plane", label: "Control plane" },
  { id: "workers", label: "Workers" },
];

interface EventLogEntry {
  atText: string;
  summary: string;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeBadge(icon: UiIconName, text: string, color?: string, extraClass = ""): HTMLElement {
  const badge = el("span", extraClass ? `ui-badge ${extraClass}` : "ui-badge");
  if (color) {
    badge.style.borderColor = color;
    badge.style.color = color;
  }
  badge.appendChild(createIcon(icon));
  badge.appendChild(el("span", undefined, text));
  return badge;
}

function blurOnMouseClick(btn: HTMLElement, ev: MouseEvent): void {
  if (ev.detail > 0) {
    btn.blur();
  }
}

function formatSimEventSummary(event: SimEvent): string {
  switch (event.type) {
    case "phase-changed":
      return `Phase changed → ${event.phaseId}`;
    case "component-updated":
      return `Component ${event.componentId} → ${event.version}`;
    case "node-lifecycle":
      return `Node ${event.nodeId}: ${event.from} → ${event.to}`;
    case "node-version":
      return `Node ${event.nodeId} updated → ${event.version}`;
    case "pod-evicted":
      return `Evicted ${event.podId} from ${event.fromNodeId}`;
    case "pod-scheduled":
      return `Scheduled ${event.podId} on ${event.toNodeId}`;
    case "pod-pending":
      return `Workload unit ${event.podId} pending`;
    case "pod-evacuating":
      return `Evacuating ${event.podId} from ${event.nodeId}`;
    case "drain-blocked":
      return `Blocked on ${event.nodeId} (${event.workloadId}): ${event.reason}`;
    case "alert-fired":
      return `Alert fired [${event.alert.severity}]: ${event.alert.name}`;
    case "alert-resolved":
      return `Alert resolved: ${event.alertId}`;
    case "group-updated":
      return `Group updated: ${event.groupId}`;
    case "decision-required":
      return `Decision required: ${event.decision.prompt}`;
    case "caption":
      return `Narration: ${event.caption.title}`;
    case "finished":
      return event.success ? "Operation finished successfully" : "Operation finished with faults";
  }
}

export function createUI(root: HTMLElement, cb: UICallbacks): UIController {
  const shell = el("div", "ui-shell");
  root.replaceChildren(shell);

  // State
  let screen: ScreenMode = "title";
  let lessons: LessonDefinition[] = [];
  let titleSelectedLessonId: Id = "";
  let titleSelectedMode: Mode = "walkthrough";
  let titleSelectedScenarioId: Id = "";

  let currentLesson: LessonDefinition | null = null;
  let currentMode: Mode = "walkthrough";
  let currentScenarioId: Id = "";
  let activeCameraPreset: CameraPreset = "room";
  let lastSnapshot: ClusterSnapshot | null = null;
  let lastPlayback: PlaybackState = { playing: false, speed: 1, captionsOn: true, autoFollow: true };

  type PanelMode = "compact" | "expanded" | "collapsed";
  let leftPanelMode: PanelMode = "compact";
  let rightPanelMode: PanelMode = "compact";
  let workloadsCollapsed = false;
  let eventLogCollapsed = true;
  let decisionMinimized = false;
  const collapsedComponentGroups = new Set<string>();
  const decisionPrompts = new Map<Id, string>();
  const eventLog: EventLogEntry[] = [];

  // Render memo keys to keep 60fps updates light and preserve DOM interactions
  let lastComponentsKey = "";
  let lastGroupsKey = "";
  let lastAlertsKey = "";
  let lastAlertsSecond = -1;
  let lastWorkloadsKey = "";
  let lastPhasesKey = "";
  let lastDecisionKey = "";
  let lastScenarioSelectKey = "";
  let lastEventLogVersion = 0;

  // ---------------------------------------------------------------------------
  // Root screen containers
  // ---------------------------------------------------------------------------
  const titleScreen = el("section", "title-screen ui-hidden");
  titleScreen.setAttribute("aria-label", "Lesson Selection");

  const hudLayer = el("div", "hud-layer ui-hidden");
  hudLayer.setAttribute("aria-label", "Simulation Controls and Status");

  const debriefScreen = el("section", "debrief-screen ui-hidden");
  debriefScreen.setAttribute("aria-label", "Challenge Debrief");

  shell.append(titleScreen, hudLayer, debriefScreen);

  // ---------------------------------------------------------------------------
  // Persistent HUD DOM nodes
  // ---------------------------------------------------------------------------

  // Top bar
  const topBar = el("header", "hud-top-bar");
  const topIdentity = el("div", "hud-top-identity");
  const backBtn = el("button", "ui-btn ui-btn-compact");
  backBtn.type = "button";
  backBtn.title = "Back to title (Esc)";
  backBtn.append(createIcon("arrow-left"), el("span", undefined, "Title"), el("kbd", "ui-kbd", "Esc"));
  backBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(backBtn, ev);
    cb.onExitToTitle();
  });

  const topTitle = el("span", "hud-top-title");
  const topPlatformBadge = el("span", "ui-badge");
  const topModeBadge = el("span", "ui-badge");
  topIdentity.append(backBtn, topTitle, topPlatformBadge, topModeBadge);

  const topMetrics = el("div", "hud-top-metrics");
  const versionMetric = el("div", "hud-metric");
  const versionLabel = el("span", "hud-metric-label", "Version");
  const versionValue = el("span", "hud-metric-value ui-mono");
  const reportedBadge = el("span", "ui-badge ui-mono");
  versionMetric.append(versionLabel, versionValue, reportedBadge);

  const phaseMetric = el("div", "hud-metric");
  const phaseLabel = el("span", "hud-metric-label", "Phase");
  const phaseValue = el("span", "hud-metric-value");
  const stallBadge = makeBadge("warning", "Stalled", STATUS_COLORS.cordoned, "ui-hidden");
  const finishedBadge = makeBadge("check", "Completed", STATUS_COLORS.newVersion, "ui-hidden");
  phaseMetric.append(phaseLabel, phaseValue, stallBadge, finishedBadge);

  const clockMetric = el("div", "hud-metric");
  const clockLabel = el("span", "hud-metric-label", "Clock");
  const clockValue = el("span", "hud-metric-value ui-mono", "00:00:00");
  clockMetric.append(clockLabel, clockValue);

  const progressWrap = el("div", "hud-progress-wrap");
  const progressTrack = el("div", "hud-progress-track");
  const progressFill = el("div", "hud-progress-fill");
  progressTrack.appendChild(progressFill);
  const progressText = el("span", "hud-metric-value ui-mono", "0%");
  progressWrap.append(progressTrack, progressText);

  topMetrics.append(versionMetric, phaseMetric, clockMetric, progressWrap);
  topBar.append(topIdentity, topMetrics);

  // Left panel (Control Plane & Components)
  const leftPanel = el("aside", "hud-panel hud-panel-left hud-panel-compact");
  const leftHeader = el("div", "hud-panel-header");
  const leftTitleGroup = el("div", "hud-panel-title-group");
  const leftTitle = el("h2", "hud-panel-title", "Control Plane");
  const leftVocabBadge = el("span", "ui-badge");
  leftTitleGroup.append(leftTitle);

  const leftHeaderActions = el("div", "hud-panel-actions");
  const leftExpandBtn = el("button", "ui-btn ui-btn-compact");
  leftExpandBtn.type = "button";
  leftExpandBtn.title = "Expand or compact control plane details ([)";

  const leftCollapseBtn = el("button", "ui-btn ui-btn-compact");
  leftCollapseBtn.type = "button";
  leftCollapseBtn.title = "Collapse or restore control plane panel";
  leftHeaderActions.append(leftExpandBtn, leftCollapseBtn);
  leftHeader.append(leftTitleGroup, leftHeaderActions);

  const leftBody = el("div", "hud-panel-body");
  const leftSubHeader = el("div", "section-heading hud-left-details");
  const leftToggleAllBtn = el("button", "ui-btn ui-btn-compact", "Collapse groups");
  leftToggleAllBtn.type = "button";
  leftSubHeader.append(leftVocabBadge, leftToggleAllBtn);
  const cpSummaryBox = el("div", "cp-summary-card");
  const compGroupsContainer = el("div", "section-block hud-left-details");
  leftBody.append(leftSubHeader, cpSummaryBox, compGroupsContainer);
  leftPanel.append(leftHeader, leftBody);

  function syncLeftPanelMode(): void {
    leftPanel.classList.toggle("hud-panel-compact", leftPanelMode === "compact");
    leftPanel.classList.toggle("hud-panel-collapsed", leftPanelMode === "collapsed");
    leftExpandBtn.setAttribute("aria-expanded", String(leftPanelMode === "expanded"));
    leftExpandBtn.replaceChildren(
      createIcon(leftPanelMode === "expanded" ? "chevron-left" : "chevron-right"),
      el("span", undefined, leftPanelMode === "expanded" ? "Summary" : "Details"),
      el("kbd", "ui-kbd", "["),
    );
    leftCollapseBtn.setAttribute("aria-expanded", String(leftPanelMode !== "collapsed"));
    leftCollapseBtn.replaceChildren(
      createIcon(leftPanelMode === "collapsed" ? "chevron-right" : "chevron-left"),
    );
  }

  function toggleLeftPanelExpand(): void {
    leftPanelMode = leftPanelMode === "expanded" ? "compact" : "expanded";
    syncLeftPanelMode();
  }

  leftExpandBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(leftExpandBtn, ev);
    toggleLeftPanelExpand();
  });

  leftCollapseBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(leftCollapseBtn, ev);
    leftPanelMode = leftPanelMode === "collapsed" ? "compact" : "collapsed";
    syncLeftPanelMode();
  });

  leftToggleAllBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(leftToggleAllBtn, ev);
    if (!lastSnapshot) return;
    const groups = groupComponents(lastSnapshot.components, lastSnapshot.toVersion);
    const anyExpanded = groups.some((g) => !collapsedComponentGroups.has(g.name));
    if (anyExpanded) {
      for (const g of groups) collapsedComponentGroups.add(g.name);
    } else {
      collapsedComponentGroups.clear();
    }
    lastComponentsKey = "";
    if (lastSnapshot) renderComponents(lastSnapshot);
  });

  // Right panel (Update Groups, Update Health Alerts, Workloads, Activity Log)
  const rightPanel = el("aside", "hud-panel hud-panel-right hud-panel-compact");
  const rightHeader = el("div", "hud-panel-header");
  const rightTitleGroup = el("div", "hud-panel-title-group");
  const rightTitle = el("h2", "hud-panel-title", "Update Groups");
  const rightAlertPill = el("span", "ui-badge hud-panel-header-extra");
  rightTitleGroup.append(rightTitle, rightAlertPill);

  const rightHeaderActions = el("div", "hud-panel-actions");
  const rightExpandBtn = el("button", "ui-btn ui-btn-compact");
  rightExpandBtn.type = "button";
  rightExpandBtn.title = "Expand or compact update groups details (])";

  const rightCollapseBtn = el("button", "ui-btn ui-btn-compact");
  rightCollapseBtn.type = "button";
  rightCollapseBtn.title = "Collapse or restore update groups panel";
  rightHeaderActions.append(rightExpandBtn, rightCollapseBtn);
  rightHeader.append(rightTitleGroup, rightHeaderActions);

  const rightBody = el("div", "hud-panel-body");

  const groupsSection = el("section", "section-block");
  const groupsHeading = el("div", "section-heading hud-right-details");
  const groupsHeadingText = el("span", undefined, "Update Groups");
  groupsHeading.appendChild(groupsHeadingText);
  const groupsList = el("div", "section-block");
  groupsSection.append(groupsHeading, groupsList);

  const healthSection = el("section", "section-block");
  const healthHeading = el("div", "section-heading");
  const healthHeadingText = el("span", undefined, "Update Health");
  const healthStatusPill = el("span", "ui-badge");
  healthHeading.append(healthHeadingText, healthStatusPill);
  const alertsList = el("div", "alerts-list");
  healthSection.append(healthHeading, alertsList);

  const workloadsSection = el("section", "section-block");
  const workloadsHeaderBtn = el("button", "comp-group-header hud-right-details");
  workloadsHeaderBtn.type = "button";
  const workloadsHeaderText = el("span", undefined, "Workloads & Capacity");
  const workloadsChevronSlot = el("span");
  workloadsChevronSlot.appendChild(createIcon("chevron-down"));
  workloadsHeaderBtn.append(workloadsHeaderText, workloadsChevronSlot);
  const workloadsGrid = el("div", "workloads-grid");
  workloadsSection.append(workloadsHeaderBtn, workloadsGrid);

  workloadsHeaderBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(workloadsHeaderBtn, ev);
    workloadsCollapsed = !workloadsCollapsed;
    workloadsGrid.classList.toggle("ui-hidden", workloadsCollapsed);
    workloadsChevronSlot.replaceChildren(createIcon(workloadsCollapsed ? "chevron-right" : "chevron-down"));
  });

  const eventLogSection = el("section", "section-block hud-event-log-section");
  const eventLogHeaderBtn = el("button", "comp-group-header");
  eventLogHeaderBtn.type = "button";
  const eventLogTitle = el("span", undefined, "Activity Log (0)");
  eventLogHeaderBtn.append(eventLogTitle, createIcon("activity"));
  const eventLogList = el("div", "event-log-list ui-hidden");
  eventLogSection.append(eventLogHeaderBtn, eventLogList);

  eventLogHeaderBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(eventLogHeaderBtn, ev);
    eventLogCollapsed = !eventLogCollapsed;
    eventLogList.classList.toggle("ui-hidden", eventLogCollapsed);
  });

  rightBody.append(groupsSection, healthSection, workloadsSection, eventLogSection);
  rightPanel.append(rightHeader, rightBody);

  function syncRightPanelMode(): void {
    rightPanel.classList.toggle("hud-panel-compact", rightPanelMode === "compact");
    rightPanel.classList.toggle("hud-panel-collapsed", rightPanelMode === "collapsed");
    rightExpandBtn.setAttribute("aria-expanded", String(rightPanelMode === "expanded"));
    rightExpandBtn.replaceChildren(
      createIcon(rightPanelMode === "expanded" ? "chevron-right" : "chevron-left"),
      el("span", undefined, rightPanelMode === "expanded" ? "Summary" : "Details"),
      el("kbd", "ui-kbd", "]"),
    );
    rightCollapseBtn.setAttribute("aria-expanded", String(rightPanelMode !== "collapsed"));
    rightCollapseBtn.replaceChildren(
      createIcon(rightPanelMode === "collapsed" ? "chevron-left" : "chevron-right"),
    );
  }

  function toggleRightPanelExpand(): void {
    rightPanelMode = rightPanelMode === "expanded" ? "compact" : "expanded";
    syncRightPanelMode();
  }

  rightExpandBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(rightExpandBtn, ev);
    toggleRightPanelExpand();
  });

  rightCollapseBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(rightCollapseBtn, ev);
    rightPanelMode = rightPanelMode === "collapsed" ? "compact" : "collapsed";
    syncRightPanelMode();
  });

  // Center Area (Clear over 3D scene; hosts Decision Dialog when pendingDecision exists)
  const centerArea = el("div", "hud-center");
  const decisionDialog = el("div", "decision-dialog ui-hidden");
  decisionDialog.setAttribute("role", "dialog");
  decisionDialog.setAttribute("aria-modal", "false");
  centerArea.appendChild(decisionDialog);

  // Bottom Area (Caption + Timeline + Controls)
  const bottomArea = el("footer", "hud-bottom");

  const captionCard = el("div", "caption-card");
  const captionMain = el("div", "caption-main");
  const captionTitleRow = el("div", "caption-title-row");
  const captionTitle = el("h2", "caption-title");
  const captionStallNote = makeBadge("warning", "Paused for action", STATUS_COLORS.cordoned, "ui-hidden");
  captionTitleRow.append(captionTitle, captionStallNote);
  const captionBody = el("p", "caption-body");
  captionMain.append(captionTitleRow, captionBody);

  const captionTermBox = el("div", "caption-term ui-hidden");
  const captionTermHead = el("div", "caption-term-head");
  const captionTermWord = el("span");
  captionTermHead.append(createIcon("book"), captionTermWord);
  const captionTermMeaning = el("div", "caption-term-meaning");
  captionTermBox.append(captionTermHead, captionTermMeaning);
  captionCard.append(captionMain, captionTermBox);

  const timelineControlsBar = el("div", "timeline-controls-bar");
  const timelineWrap = el("div", "timeline-track-wrap");
  const timelineBar = el("div", "timeline-bar");
  const timelineFill = el("div", "timeline-bar-fill");
  timelineBar.appendChild(timelineFill);
  const timelinePhases = el("div", "timeline-phases");
  timelineWrap.append(timelineBar, timelinePhases);

  const controlsRow = el("div", "controls-row");

  // Playback buttons
  const playbackGroup = el("div", "controls-group");
  const playBtn = el("button", "ui-btn");
  playBtn.type = "button";
  playBtn.title = "Play or pause simulation (Space)";
  playBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(playBtn, ev);
    cb.onPlayPause();
  });

  const stepBtn = el("button", "ui-btn");
  stepBtn.type = "button";
  stepBtn.title = "Jump to next simulation step (Right Arrow)";
  stepBtn.append(createIcon("step"), el("span", undefined, "Step"), el("kbd", "ui-kbd", "→"));
  stepBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(stepBtn, ev);
    cb.onNextStep();
  });

  const speedButtons = new Map<number, HTMLButtonElement>();
  const speedGroup = el("div", "controls-group");
  for (const spd of SPEED_OPTIONS) {
    const btn = el("button", "ui-btn ui-btn-compact ui-mono", `${spd}×`);
    btn.type = "button";
    btn.title = `Set simulation speed to ${spd}x`;
    btn.addEventListener("click", (ev) => {
      blurOnMouseClick(btn, ev);
      cb.onSetSpeed(spd);
    });
    speedButtons.set(spd, btn);
    speedGroup.appendChild(btn);
  }

  const restartBtn = el("button", "ui-btn");
  restartBtn.type = "button";
  restartBtn.title = "Restart current scenario (R)";
  restartBtn.append(createIcon("restart"), el("span", undefined, "Restart"), el("kbd", "ui-kbd", "R"));
  restartBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(restartBtn, ev);
    cb.onRestart();
  });

  playbackGroup.append(playBtn, stepBtn, el("span", "controls-divider"), speedGroup, el("span", "controls-divider"), restartBtn);

  // Scenario + Camera + View controls
  const viewGroup = el("div", "controls-group");

  const scenarioLabel = el("label", "hud-metric-label", "Scenario");
  const scenarioSelect = el("select", "ui-select");
  scenarioSelect.id = "ui-scenario-select";
  scenarioLabel.htmlFor = scenarioSelect.id;
  scenarioSelect.title = "Switch scenario (keys 1-9)";
  scenarioSelect.addEventListener("change", () => {
    const nextId = scenarioSelect.value;
    scenarioSelect.blur();
    if (nextId && nextId !== currentScenarioId) {
      currentScenarioId = nextId;
      cb.onSelectScenario(nextId);
    }
  });

  const cameraButtons = new Map<CameraPreset, HTMLButtonElement>();
  const cameraGroup = el("div", "controls-group");
  for (const preset of CAMERA_PRESETS) {
    const btn = el("button", "ui-btn ui-btn-compact");
    btn.type = "button";
    btn.title = `Camera preset: ${preset.label}`;
    btn.append(createIcon("camera"), el("span", undefined, preset.label));
    btn.addEventListener("click", (ev) => {
      blurOnMouseClick(btn, ev);
      activeCameraPreset = preset.id;
      syncCameraPresetButtons();
      cb.onCameraPreset(preset.id);
    });
    cameraButtons.set(preset.id, btn);
    cameraGroup.appendChild(btn);
  }

  const autoFollowBtn = el("button", "ui-btn ui-btn-compact");
  autoFollowBtn.type = "button";
  autoFollowBtn.title = "Toggle automatic camera follow on active node";
  autoFollowBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(autoFollowBtn, ev);
    cb.onToggleAutoFollow();
  });

  const captionsBtn = el("button", "ui-btn ui-btn-compact");
  captionsBtn.type = "button";
  captionsBtn.title = "Toggle captions (C)";
  captionsBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(captionsBtn, ev);
    cb.onToggleCaptions();
  });

  const fullscreenBtn = el("button", "ui-btn ui-btn-compact");
  fullscreenBtn.type = "button";
  fullscreenBtn.title = "Toggle fullscreen (F)";
  fullscreenBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(fullscreenBtn, ev);
    void toggleFullscreen();
  });

  viewGroup.append(
    scenarioLabel,
    scenarioSelect,
    el("span", "controls-divider"),
    cameraGroup,
    autoFollowBtn,
    el("span", "controls-divider"),
    captionsBtn,
    fullscreenBtn,
  );

  controlsRow.append(playbackGroup, viewGroup);
  timelineControlsBar.append(timelineWrap, controlsRow);
  bottomArea.append(captionCard, timelineControlsBar);

  hudLayer.append(topBar, leftPanel, centerArea, rightPanel, bottomArea);

  // ---------------------------------------------------------------------------
  // Helper functions
  // ---------------------------------------------------------------------------

  function setScreen(next: ScreenMode): void {
    screen = next;
    titleScreen.classList.toggle("ui-hidden", next !== "title");
    hudLayer.classList.toggle("ui-hidden", next !== "run");
    debriefScreen.classList.toggle("ui-hidden", next !== "debrief");
  }

  function syncCameraPresetButtons(): void {
    for (const [id, btn] of cameraButtons.entries()) {
      btn.classList.toggle("ui-btn-active", id === activeCameraPreset);
      btn.setAttribute("aria-pressed", String(id === activeCameraPreset));
    }
  }

  function syncFullscreenButton(): void {
    const isFs = typeof document !== "undefined" && Boolean(document.fullscreenElement);
    fullscreenBtn.replaceChildren(
      createIcon(isFs ? "exit-fullscreen" : "fullscreen"),
      el("span", undefined, isFs ? "Exit FS" : "Fullscreen"),
      el("kbd", "ui-kbd", "F"),
    );
    fullscreenBtn.classList.toggle("ui-btn-active", isFs);
    fullscreenBtn.setAttribute("aria-pressed", String(isFs));
  }

  async function toggleFullscreen(): Promise<void> {
    if (typeof document === "undefined") return;
    try {
      if (document.fullscreenElement) {
        if (typeof document.exitFullscreen === "function") {
          await document.exitFullscreen();
        }
      } else {
        const target = document.documentElement ?? root;
        if (typeof target.requestFullscreen === "function") {
          await target.requestFullscreen();
        }
      }
    } catch {
      // Ignore fullscreen rejection when blocked by browser/headless permissions.
    } finally {
      syncFullscreenButton();
    }
  }

  function renderTitleScreen(): void {
    const container = el("div", "title-container");

    const header = el("header", "title-header");
    const headerLeft = el("div");
    headerLeft.append(
      el("div", "title-eyebrow", "Interactive Data Center Learning Game · Working Title"),
      el("h1", "title-heading", "Rackline Ops: Platform Operations Simulator"),
      el(
        "p",
        "title-subtitle",
        "Watch or operate realistic platform upgrades and failure drills across bare-metal rack servers.",
      ),
    );
    const fsBtnTitle = el("button", "ui-btn");
    fsBtnTitle.type = "button";
    fsBtnTitle.append(createIcon("fullscreen"), el("span", undefined, "Fullscreen"), el("kbd", "ui-kbd", "F"));
    fsBtnTitle.addEventListener("click", (ev) => {
      blurOnMouseClick(fsBtnTitle, ev);
      void toggleFullscreen();
    });
    header.append(headerLeft, fsBtnTitle);
    container.appendChild(header);

    // Lessons section
    const lessonsSection = el("section");
    lessonsSection.appendChild(el("h2", "title-section-label", "1. Choose a Lesson"));
    const lessonsGrid = el("div", "title-lessons-grid");

    for (const lesson of lessons) {
      const selected = lesson.id === titleSelectedLessonId && lesson.available;
      const card = el(
        "button",
        `lesson-card${selected ? " lesson-card-selected" : ""}${lesson.available ? "" : " lesson-card-disabled"}`,
      );
      card.type = "button";
      card.disabled = !lesson.available;
      if (!lesson.available) {
        card.setAttribute("aria-disabled", "true");
      }

      const topRow = el("div", "lesson-card-top");
      topRow.appendChild(el("span", "ui-badge", lesson.platformId.toUpperCase()));
      if (lesson.available) {
        topRow.appendChild(
          makeBadge(selected ? "check" : "layers", selected ? "Selected" : "Available", selected ? STATUS_COLORS.newVersion : undefined),
        );
      } else {
        topRow.appendChild(makeBadge("lock", "Coming soon", STATUS_COLORS.cordoned));
      }

      const title = el("h3", "lesson-card-title", lesson.title);
      const summary = el("p", "lesson-card-summary", lesson.summary);
      const meta = el("div", "lesson-card-meta");
      meta.append(
        el("span", "ui-mono", `${lesson.cluster.fromVersion} → ${lesson.cluster.toVersion}`),
        el("span", undefined, `· ${lesson.cluster.machines.length} servers`),
        el("span", undefined, `· ${lesson.scenarios.length} scenarios`),
      );

      card.append(topRow, title, summary, meta);
      if (lesson.available) {
        card.addEventListener("click", () => {
          titleSelectedLessonId = lesson.id;
          if (!lesson.scenarios.some((s) => s.id === titleSelectedScenarioId)) {
            titleSelectedScenarioId = lesson.scenarios[0]?.id ?? "";
          }
          renderTitleScreen();
        });
      }
      lessonsGrid.appendChild(card);
    }
    lessonsSection.appendChild(lessonsGrid);
    container.appendChild(lessonsSection);

    const activeLesson = lessons.find((l) => l.id === titleSelectedLessonId && l.available) ?? null;

    // Mode & Scenario Configuration
    const configGrid = el("div", "title-config-grid");

    const modePanel = el("section", "title-panel");
    modePanel.appendChild(el("h2", "title-section-label", "2. Choose Mode"));
    const modeList = el("div", "mode-list");

    const modes: { id: Mode; title: string; tag: string; desc: string }[] = [
      {
        id: "walkthrough",
        title: "Walkthrough",
        tag: "Presenter",
        desc: "Guided mode with step controls, large projector captions, and live glossary callouts.",
      },
      {
        id: "challenge",
        title: "Challenge",
        tag: "Scored",
        desc: "Operate the upgrade yourself. Protect workload SLOs, resolve stalls, and review your debrief.",
      },
    ];

    for (const m of modes) {
      const selected = titleSelectedMode === m.id;
      const btn = el("button", `mode-card${selected ? " mode-card-selected" : ""}`);
      btn.type = "button";
      const head = el("div", "mode-card-title");
      head.append(
        el("span", undefined, m.title),
        makeBadge(selected ? "check" : "info", m.tag, selected ? STATUS_COLORS.newVersion : undefined),
      );
      btn.append(head, el("div", "mode-card-desc", m.desc));
      btn.addEventListener("click", () => {
        titleSelectedMode = m.id;
        renderTitleScreen();
      });
      modeList.appendChild(btn);
    }
    modePanel.appendChild(modeList);

    const scenarioPanel = el("section", "title-panel");
    scenarioPanel.appendChild(el("h2", "title-section-label", "3. Choose Scenario"));
    const scenarioList = el("div", "scenario-list");

    if (activeLesson) {
      for (const sc of activeLesson.scenarios) {
        const selected = sc.id === titleSelectedScenarioId;
        const btn = el("button", `scenario-card${selected ? " scenario-card-selected" : ""}`);
        btn.type = "button";
        const head = el("div", "scenario-card-head");
        head.append(el("kbd", "ui-kbd", sc.hotkey), el("span", undefined, sc.title));
        btn.append(head, el("div", "scenario-card-summary", sc.summary));
        btn.addEventListener("click", () => {
          titleSelectedScenarioId = sc.id;
          renderTitleScreen();
        });
        scenarioList.appendChild(btn);
      }
    } else {
      scenarioList.appendChild(el("p", "lesson-card-summary", "No playable lesson is currently available."));
    }
    scenarioPanel.appendChild(scenarioList);

    configGrid.append(modePanel, scenarioPanel);
    container.appendChild(configGrid);

    // Footer + Start CTA
    const footer = el("div", "title-footer");
    const shortcuts = el("div", "title-shortcuts");
    const shortcutItems: [string, string][] = [
      ["Space", "Play / Pause"],
      ["→", "Next step"],
      ["[ / ]", "Panels"],
      ["1-9", "Scenario"],
      ["R", "Restart"],
      ["C", "Captions"],
      ["F", "Fullscreen"],
      ["Esc", "Title"],
    ];
    for (const [keyText, desc] of shortcutItems) {
      const span = el("span");
      span.append(el("kbd", "ui-kbd", keyText), document.createTextNode(` ${desc}`));
      shortcuts.appendChild(span);
    }

    const startBtn = el("button", "ui-btn ui-btn-primary title-start-btn");
    startBtn.type = "button";
    const canStart = Boolean(activeLesson && titleSelectedScenarioId);
    startBtn.disabled = !canStart;
    startBtn.append(
      createIcon("play"),
      el("span", undefined, titleSelectedMode === "walkthrough" ? "Start Walkthrough" : "Start Challenge"),
    );
    startBtn.addEventListener("click", () => {
      if (!activeLesson || !titleSelectedScenarioId) return;
      cb.onStartLesson(activeLesson.id, titleSelectedMode, titleSelectedScenarioId);
    });

    footer.append(shortcuts, startBtn);
    container.appendChild(footer);

    titleScreen.replaceChildren(container);
  }

  function renderScenarioSelect(): void {
    const scenarios = currentLesson?.scenarios ?? [];
    const key = `${currentScenarioId}|${scenarios.map((s) => `${s.id}:${s.hotkey}:${s.title}`).join(",")}`;
    if (key === lastScenarioSelectKey) return;
    lastScenarioSelectKey = key;

    scenarioSelect.replaceChildren();
    for (const sc of scenarios) {
      const opt = el("option", undefined, `[${sc.hotkey}] ${sc.title}`);
      opt.value = sc.id;
      opt.selected = sc.id === currentScenarioId;
      scenarioSelect.appendChild(opt);
    }
    scenarioSelect.disabled = scenarios.length === 0;
  }

  function renderTopBar(snapshot: ClusterSnapshot): void {
    topTitle.textContent = currentLesson?.title ?? snapshot.platformName;
    topPlatformBadge.textContent = snapshot.platformName;
    topModeBadge.textContent = currentMode === "walkthrough" ? "Walkthrough" : "Challenge";
    topModeBadge.style.borderColor = currentMode === "challenge" ? STATUS_COLORS.cordoned : STATUS_COLORS.oldVersion;

    versionValue.textContent = `${snapshot.fromVersion} → ${snapshot.toVersion}`;
    const reportedComplete = snapshot.clusterVersion === snapshot.toVersion;
    reportedBadge.replaceChildren(
      createIcon(reportedComplete ? "check" : "info"),
      el("span", undefined, `Reported ${snapshot.clusterVersion}`),
    );
    reportedBadge.style.borderColor = reportedComplete ? STATUS_COLORS.newVersion : STATUS_COLORS.oldVersion;
    reportedBadge.style.color = reportedComplete ? STATUS_COLORS.newVersion : "#e2e8f0";

    const currentPhase = snapshot.phases.find((p) => p.id === snapshot.currentPhaseId);
    phaseValue.textContent = currentPhase?.label ?? snapshot.currentPhaseId;
    stallBadge.classList.toggle("ui-hidden", !snapshot.stalled || snapshot.finished);
    finishedBadge.classList.toggle("ui-hidden", !snapshot.finished);

    clockValue.textContent = formatClock(snapshot.simSeconds);

    const pct = Math.round(clamp01(snapshot.overallProgress) * 100);
    progressFill.style.width = `${pct}%`;
    progressFill.style.backgroundColor = snapshot.finished
      ? STATUS_COLORS.newVersion
      : snapshot.stalled
        ? STATUS_COLORS.cordoned
        : STATUS_COLORS.oldVersion;
    progressText.textContent = `${pct}%`;
  }

  function renderComponents(snapshot: ClusterSnapshot): void {
    const compVocabPlural = pluralize(snapshot.vocabulary.component);
    leftVocabBadge.textContent = compVocabPlural;

    const summary = summarizeControlPlane(snapshot);
    const groups = groupComponents(snapshot.components, snapshot.toVersion);
    const key = JSON.stringify([
      summary.assessmentLabel,
      summary.reportedVersion,
      summary.targetVersion,
      summary.updatingNames,
      summary.updatedCount,
      summary.updatingCount,
      summary.waitingCount,
      summary.degradedCount,
      ...groups.map((g) => [
        g.name,
        collapsedComponentGroups.has(g.name),
        ...g.items.map((item) => [
          item.component.id,
          item.component.name,
          item.component.version,
          item.component.available,
          item.component.progressing,
          item.component.degraded,
          item.component.message ?? "",
        ]),
      ]),
    ]);

    // Always update summary elapsed duration quickly in place
    const durationValEl = cpSummaryBox.querySelector<HTMLElement>("[data-cp-duration]");
    if (key === lastComponentsKey && durationValEl) {
      durationValEl.textContent = summary.durationText;
      return;
    }
    lastComponentsKey = key;

    // Rebuild summary card
    const summaryGrid = el("div", "cp-summary-grid");

    const addSummaryRow = (label: string, valueEl: HTMLElement | string): void => {
      summaryGrid.appendChild(el("span", "cp-summary-key", label));
      if (typeof valueEl === "string") {
        summaryGrid.appendChild(el("span", "cp-summary-val", valueEl));
      } else {
        summaryGrid.appendChild(valueEl);
      }
    };

    addSummaryRow("Assessment", makeBadge(summary.assessmentIcon, summary.assessmentLabel, summary.assessmentColor));
    addSummaryRow("Target", `${summary.targetVersion} (Cluster: ${summary.reportedVersion})`);
    addSummaryRow("Updating", summary.updatingNames.length > 0 ? summary.updatingNames.join(", ") : "None");
    addSummaryRow(
      "Completion",
      `${summary.completionPct}% (${summary.updatedCount}/${summary.total} updated · ${summary.updatingCount} updating · ${summary.waitingCount} waiting)`,
    );
    const durSpan = el("span", "cp-summary-val ui-mono", summary.durationText);
    durSpan.setAttribute("data-cp-duration", "1");
    addSummaryRow("Elapsed", durSpan);

    cpSummaryBox.replaceChildren(summaryGrid);

    // Update toggle-all button label
    const anyExpanded = groups.some((g) => !collapsedComponentGroups.has(g.name));
    leftToggleAllBtn.textContent = anyExpanded ? "Collapse groups" : "Expand groups";

    // Rebuild grouped component cards
    const fragments = document.createDocumentFragment();
    if (groups.length === 0) {
      fragments.appendChild(el("div", "comp-message", `No ${compVocabPlural} reported.`));
    }

    for (const group of groups) {
      const isCollapsed = collapsedComponentGroups.has(group.name);
      const card = el("div", `comp-group${isCollapsed ? " comp-group-collapsed" : ""}`);

      const headerBtn = el("button", "comp-group-header");
      headerBtn.type = "button";
      headerBtn.setAttribute("aria-expanded", String(!isCollapsed));
      const leftPart = el("span", "hud-panel-title-group");
      leftPart.appendChild(createIcon(isCollapsed ? "chevron-right" : "chevron-down"));
      leftPart.appendChild(el("span", undefined, group.name));
      if (group.isParallel) {
        leftPart.appendChild(el("span", "ui-badge", "∥ parallel"));
      }

      const rightPart = el("span", "ui-mono");
      rightPart.textContent = `${group.updatedCount}/${group.total}`;
      if (group.degradedCount > 0) {
        rightPart.style.color = STATUS_COLORS.failed;
      } else if (group.progressingCount > 0) {
        rightPart.style.color = STATUS_COLORS.working;
      } else if (group.updatedCount === group.total && group.total > 0) {
        rightPart.style.color = STATUS_COLORS.newVersion;
      }

      headerBtn.append(leftPart, rightPart);
      headerBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(headerBtn, ev);
        if (collapsedComponentGroups.has(group.name)) {
          collapsedComponentGroups.delete(group.name);
        } else {
          collapsedComponentGroups.add(group.name);
        }
        lastComponentsKey = "";
        if (lastSnapshot) renderComponents(lastSnapshot);
      });

      const list = el("div", "comp-group-list");
      for (const item of group.items) {
        const comp = item.component;
        const row = el("div", "comp-row");

        const topRow = el("div", "comp-row-top");
        const nameEl = el("span", "comp-name", comp.name);
        const verEl = el("span", "comp-version ui-mono", comp.version);
        verEl.style.color = item.isVersionTarget ? STATUS_COLORS.newVersion : STATUS_COLORS.oldVersion;
        topRow.append(nameEl, verEl);

        const conds = el("div", "comp-conditions");

        const availPill = el("span", "cond-pill");
        availPill.style.borderColor = item.availableColor;
        availPill.style.color = item.availableColor;
        availPill.append(createIcon(item.availableIcon), el("span", undefined, item.availableText));

        const progPill = el("span", comp.progressing ? "cond-pill" : "cond-pill cond-pill-muted");
        if (comp.progressing) {
          progPill.style.borderColor = item.progressingColor;
          progPill.style.color = item.progressingColor;
        }
        progPill.append(createIcon(item.progressingIcon), el("span", undefined, item.progressingText));

        const degPill = el("span", comp.degraded ? "cond-pill" : "cond-pill cond-pill-muted");
        if (comp.degraded) {
          degPill.style.borderColor = item.degradedColor;
          degPill.style.color = item.degradedColor;
        }
        degPill.append(createIcon(item.degradedIcon), el("span", undefined, item.degradedText));

        conds.append(availPill, progPill, degPill);
        row.append(topRow, conds);

        if (comp.message) {
          row.appendChild(el("div", "comp-message", comp.message));
        }
        list.appendChild(row);
      }

      card.append(headerBtn, list);
      fragments.appendChild(card);
    }

    compGroupsContainer.replaceChildren(fragments);
  }

  function renderGroups(snapshot: ClusterSnapshot): void {
    const groupPlural = pluralize(snapshot.vocabulary.group);
    const nodeSingular = snapshot.vocabulary.node;
    rightTitle.textContent = groupPlural;
    groupsHeadingText.textContent = `${groupPlural} (${pluralize(nodeSingular)})`;

    const groups = summarizeGroups(snapshot);
    const key = JSON.stringify([
      snapshot.vocabulary.group,
      snapshot.vocabulary.node,
      snapshot.vocabulary.drain,
      snapshot.toVersion,
      ...groups.map((g) => [
        g.id,
        g.name,
        g.paused,
        g.maxUnavailable,
        g.completionText,
        g.assessmentLabel,
        ...g.nodes.map((n) => [
          n.node.id,
          n.node.name,
          n.node.schedulable,
          n.node.lifecycle,
          n.node.power,
          n.node.healthLed,
          n.node.version,
          n.node.targetVersion ?? "",
          n.progressPct ?? -1,
          n.podCount,
          n.cpuText,
        ]),
      ]),
    ]);

    if (key === lastGroupsKey) return;
    lastGroupsKey = key;

    const fragments = document.createDocumentFragment();
    for (const group of groups) {
      const card = el("div", "pool-card");
      const header = el("div", "pool-header");

      const topRow = el("div", "pool-header-top");
      const titleWrap = el("span", "hud-panel-title-group");
      titleWrap.append(el("span", "pool-name", group.name), el("span", "ui-badge", snapshot.vocabulary.group));

      const rightWrap = el("span", "hud-panel-title-group");
      rightWrap.append(
        el("span", "ui-mono pool-completion", group.completionText),
        makeBadge(group.assessmentIcon, group.assessmentLabel, group.assessmentColor),
      );
      topRow.append(titleWrap, rightWrap);

      const barTrack = el("div", "pool-bar-track");
      const barFill = el("div", "pool-bar-fill");
      barFill.style.width = `${group.completionPct}%`;
      barFill.style.backgroundColor = group.assessmentColor;
      barTrack.appendChild(barFill);

      const metaRow = el("div", "pool-meta-row");
      metaRow.appendChild(el("span", "ui-mono", `maxUnavailable: ${group.maxUnavailable}`));
      const metaCounts = el("span", "ui-mono");
      const parts = [`${group.updatedCount}/${group.totalNodes} updated`];
      if (group.updatingCount > 0) parts.push(`${group.updatingCount} updating`);
      if (group.degradedCount > 0) parts.push(`${group.degradedCount} degraded`);
      if (group.paused) parts.push("PAUSED");
      metaCounts.textContent = parts.join(" · ");
      metaRow.appendChild(metaCounts);

      header.append(topRow, barTrack, metaRow);

      const table = el("table", "node-table");
      const thead = el("thead");
      const headRow = el("tr");
      for (const col of ["Name", "Assessment", "Phase", "Version"]) {
        headRow.appendChild(el("th", undefined, col));
      }
      thead.appendChild(headRow);

      const tbody = el("tbody");
      for (const rowVm of group.nodes) {
        const tr = el("tr");

        const nameTd = el("td");
        const nameWrap = el("div", "node-name-cell");
        const dot = el("span", "node-led-dot");
        dot.style.backgroundColor = rowVm.ledColor;
        dot.title = `Power: ${rowVm.node.power}, Health LED: ${rowVm.node.healthLed}`;
        nameWrap.append(dot, el("span", "ui-mono", rowVm.node.name));
        if (!rowVm.node.schedulable) {
          const cordonWrap = el("span");
          cordonWrap.title = "Unschedulable";
          cordonWrap.style.color = STATUS_COLORS.cordoned;
          cordonWrap.style.display = "inline-flex";
          cordonWrap.appendChild(createIcon("cordon"));
          nameWrap.appendChild(cordonWrap);
        }
        nameTd.appendChild(nameWrap);

        const assessTd = el("td");
        assessTd.appendChild(makeBadge(rowVm.assessmentIcon, rowVm.assessmentLabel, rowVm.assessmentColor));

        const phaseTd = el("td");
        const phaseWrap = el("div", "node-phase-wrap");
        const phaseText = el(
          "span",
          undefined,
          rowVm.progressPct !== undefined ? `${rowVm.phaseLabel} (${rowVm.progressPct}%)` : rowVm.phaseLabel,
        );
        phaseText.style.color = rowVm.phaseColor;
        phaseWrap.appendChild(phaseText);
        if (rowVm.progressPct !== undefined) {
          const miniTrack = el("div", "node-mini-bar");
          const miniFill = el("div", "node-mini-bar-fill");
          miniFill.style.width = `${rowVm.progressPct}%`;
          miniFill.style.backgroundColor = rowVm.phaseColor;
          miniTrack.appendChild(miniFill);
          phaseWrap.appendChild(miniTrack);
        }
        phaseTd.appendChild(phaseWrap);

        const verTd = el("td", "ui-mono", rowVm.versionText);
        verTd.style.color = rowVm.isTargetVersion ? STATUS_COLORS.newVersion : STATUS_COLORS.oldVersion;

        tr.append(nameTd, assessTd, phaseTd, verTd);
        tbody.appendChild(tr);
      }

      table.append(thead, tbody);
      card.append(header, table);
      fragments.appendChild(card);
    }

    groupsList.replaceChildren(fragments);
  }

  function renderAlerts(snapshot: ClusterSnapshot): void {
    const secondBucket = Math.floor(snapshot.simSeconds);
    const rawKey = JSON.stringify(snapshot.alerts.map((a) => [a.id, a.severity, a.name, a.message, a.firedAtSimSeconds, a.nodeId ?? ""]));
    if (rawKey === lastAlertsKey && secondBucket === lastAlertsSecond) return;
    lastAlertsKey = rawKey;
    lastAlertsSecond = secondBucket;

    const alerts = summarizeAlerts(snapshot);
    const hasCritical = alerts.some((a) => a.severity === "critical");
    const hasWarning = alerts.some((a) => a.severity === "warning");

    if (alerts.length === 0) {
      rightAlertPill.replaceChildren(createIcon("check"), el("span", undefined, "Healthy"));
      rightAlertPill.style.borderColor = STATUS_COLORS.newVersion;
      rightAlertPill.style.color = STATUS_COLORS.newVersion;

      healthStatusPill.replaceChildren(createIcon("check"), el("span", undefined, "0 alerts"));
      healthStatusPill.style.borderColor = STATUS_COLORS.newVersion;
      healthStatusPill.style.color = STATUS_COLORS.newVersion;

      const emptyBox = el("div", "health-empty hud-health-empty");
      emptyBox.append(createIcon("check"), el("span", undefined, "No active alerts — update health checks nominal."));
      alertsList.replaceChildren(emptyBox);
      return;
    }

    const pillColor = hasCritical
      ? STATUS_COLORS.failed
      : hasWarning
        ? STATUS_COLORS.cordoned
        : STATUS_COLORS.oldVersion;
    const pillIcon: UiIconName = hasCritical ? "error" : hasWarning ? "warning" : "info";
    const alertLabel = `${alerts.length} alert${alerts.length === 1 ? "" : "s"}`;

    rightAlertPill.replaceChildren(createIcon(pillIcon), el("span", undefined, alertLabel));
    rightAlertPill.style.borderColor = pillColor;
    rightAlertPill.style.color = pillColor;

    healthStatusPill.replaceChildren(createIcon(pillIcon), el("span", undefined, alertLabel));
    healthStatusPill.style.borderColor = pillColor;
    healthStatusPill.style.color = pillColor;

    const fragments = document.createDocumentFragment();
    for (const alert of alerts) {
      const card = el("div", "alert-card");
      card.style.borderLeftColor = alert.severityColor;

      const head = el("div", "alert-card-head");
      const left = el("span", "hud-panel-title-group");
      left.append(
        makeBadge(alert.severityIcon, alert.severityLabel, alert.severityColor),
        el("span", "alert-impact", alert.impact),
      );
      const since = el("span", "alert-since ui-mono", `Since ${alert.sinceText}`);
      since.title = `Fired at ${alert.firedAtText}`;
      head.append(left, since);

      card.append(head, el("div", "alert-message", alert.message));
      fragments.appendChild(card);
    }

    alertsList.replaceChildren(fragments);
  }

  function renderWorkloads(snapshot: ClusterSnapshot): void {
    const workloads = summarizeWorkloads(snapshot);
    const key = JSON.stringify(
      workloads.map((w) => [w.id, w.availableReplicas, w.replicas, w.pendingCount, w.disruptionText ?? ""]),
    );
    if (key === lastWorkloadsKey) return;
    lastWorkloadsKey = key;

    const totalPending = workloads.reduce((sum, w) => sum + w.pendingCount, 0);
    workloadsHeaderText.textContent =
      totalPending > 0 ? `Workloads & Capacity (${totalPending} Pending)` : "Workloads & Capacity";

    const fragments = document.createDocumentFragment();
    for (const w of workloads) {
      const chip = el("div", "workload-chip");
      const head = el("div", "workload-chip-head");
      const swatch = el("span", "workload-swatch");
      swatch.style.backgroundColor = w.color;
      head.append(swatch, el("span", undefined, w.name));

      const sub = el("div", "workload-chip-sub");
      const availColor = w.availableReplicas < w.replicas ? STATUS_COLORS.cordoned : STATUS_COLORS.newVersion;
      const repSpan = el("span", "ui-mono", `${w.availableReplicas}/${w.replicas} ready`);
      repSpan.style.color = availColor;
      sub.appendChild(repSpan);
      if (w.pendingCount > 0) {
        const pend = el("span", "ui-mono", `${w.pendingCount} pending`);
        pend.style.color = STATUS_COLORS.failed;
        sub.appendChild(pend);
      }

      chip.append(head, sub);
      if (w.disruptionText) {
        chip.title = w.disruptionText;
      }
      fragments.appendChild(chip);
    }

    workloadsGrid.replaceChildren(fragments);
  }

  function renderDecision(snapshot: ClusterSnapshot): void {
    const decision = snapshot.pendingDecision;
    if (!decision) {
      lastDecisionKey = "";
      decisionMinimized = false;
      decisionDialog.classList.add("ui-hidden");
      decisionDialog.classList.remove("decision-dialog-minimized");
      return;
    }

    decisionPrompts.set(decision.id, decision.prompt);
    const key = JSON.stringify([decision.id, decision.prompt, decision.options, decisionMinimized]);
    decisionDialog.classList.remove("ui-hidden");
    decisionDialog.classList.toggle("decision-dialog-minimized", decisionMinimized);

    if (key === lastDecisionKey) return;
    lastDecisionKey = key;

    const header = el("div", "decision-header");
    const badge = el("span", "decision-badge");
    badge.append(createIcon("warning"), el("span", undefined, "Admin Decision Required"));

    const toggleBtn = el("button", "ui-btn ui-btn-compact", decisionMinimized ? "Show Decision" : "Peek Cluster");
    toggleBtn.type = "button";
    toggleBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(toggleBtn, ev);
      decisionMinimized = !decisionMinimized;
      if (lastSnapshot) renderDecision(lastSnapshot);
    });
    header.append(badge, toggleBtn);

    const body = el("div", "decision-body");
    const promptEl = el("h2", "decision-prompt", decision.prompt);
    const optionsWrap = el("div", "decision-options");

    decision.options.forEach((opt, index) => {
      const btn = el("button", "decision-option-btn");
      btn.type = "button";
      const num = el("span", "decision-option-num ui-mono", String(index + 1));
      const textWrap = el("div", "decision-option-text");
      textWrap.appendChild(el("span", "decision-option-label", opt.label));
      if (opt.detail) {
        textWrap.appendChild(el("span", "decision-option-detail", opt.detail));
      }
      btn.append(num, textWrap);
      btn.addEventListener("click", (ev) => {
        blurOnMouseClick(btn, ev);
        cb.onAction({ type: "choose", decisionId: decision.id, optionId: opt.id });
      });
      optionsWrap.appendChild(btn);
    });

    body.append(promptEl, optionsWrap);
    decisionDialog.replaceChildren(header, body);
  }

  function renderCaptionAndTimeline(snapshot: ClusterSnapshot, playback: PlaybackState): void {
    captionCard.classList.toggle("ui-hidden", !playback.captionsOn);

    if (playback.captionsOn) {
      captionTitle.textContent = snapshot.caption.title;
      captionBody.textContent = snapshot.caption.body;
      captionStallNote.classList.toggle("ui-hidden", !snapshot.stalled || Boolean(snapshot.pendingDecision));

      if (snapshot.caption.term) {
        captionTermWord.textContent = `Glossary · ${snapshot.caption.term.word}`;
        captionTermMeaning.textContent = snapshot.caption.term.meaning;
        captionTermBox.classList.remove("ui-hidden");
      } else {
        captionTermBox.classList.add("ui-hidden");
      }
    }

    const pct = Math.round(clamp01(snapshot.overallProgress) * 100);
    timelineFill.style.width = `${pct}%`;

    const activeIndex = snapshot.phases.findIndex((p) => p.id === snapshot.currentPhaseId);
    const phasesKey = JSON.stringify([snapshot.phases, snapshot.currentPhaseId, snapshot.finished]);
    if (phasesKey !== lastPhasesKey) {
      lastPhasesKey = phasesKey;
      const count = Math.max(1, snapshot.phases.length);
      timelinePhases.style.gridTemplateColumns = `repeat(${count}, minmax(0, 1fr))`;

      const fragments = document.createDocumentFragment();
      snapshot.phases.forEach((phase, idx) => {
        const isDone = snapshot.finished || (activeIndex >= 0 && idx < activeIndex);
        const isActive = !snapshot.finished && idx === activeIndex;
        const item = el(
          "div",
          `timeline-phase${isDone ? " timeline-phase-done" : ""}${isActive ? " timeline-phase-active" : ""}`,
        );
        item.title = phase.label;
        item.append(el("span", "timeline-phase-dot"), el("span", "timeline-phase-label", phase.label));
        fragments.appendChild(item);
      });
      timelinePhases.replaceChildren(fragments);
    }
  }

  function renderPlaybackControls(playback: PlaybackState): void {
    playBtn.replaceChildren(
      createIcon(playback.playing ? "pause" : "play"),
      el("span", undefined, playback.playing ? "Pause" : "Play"),
      el("kbd", "ui-kbd", "Space"),
    );
    playBtn.classList.toggle("ui-btn-primary", !playback.playing);
    playBtn.classList.toggle("ui-btn-active", playback.playing);

    for (const [spd, btn] of speedButtons.entries()) {
      const isSelected = playback.speed === spd;
      btn.classList.toggle("ui-btn-active", isSelected);
      btn.setAttribute("aria-pressed", String(isSelected));
    }

    autoFollowBtn.replaceChildren(
      createIcon("follow"),
      el("span", undefined, `Follow: ${playback.autoFollow ? "On" : "Off"}`),
    );
    autoFollowBtn.classList.toggle("ui-btn-success-active", playback.autoFollow);
    autoFollowBtn.setAttribute("aria-pressed", String(playback.autoFollow));

    captionsBtn.replaceChildren(
      createIcon("captions"),
      el("span", undefined, playback.captionsOn ? "Captions" : "Captions Off"),
      el("kbd", "ui-kbd", "C"),
    );
    captionsBtn.classList.toggle("ui-btn-active", playback.captionsOn);
    captionsBtn.setAttribute("aria-pressed", String(playback.captionsOn));
  }

  function renderEventLog(): void {
    eventLogTitle.textContent = `Activity Log (${eventLog.length})`;
    if (lastEventLogVersion === eventLog.length) return;
    lastEventLogVersion = eventLog.length;

    const fragments = document.createDocumentFragment();
    for (let i = eventLog.length - 1; i >= 0; i--) {
      const item = eventLog[i];
      if (!item) continue;
      const row = el("div", "event-log-item");
      row.append(el("span", "ui-mono", item.atText), el("span", undefined, item.summary));
      fragments.appendChild(row);
    }
    eventLogList.replaceChildren(fragments);
  }

  function renderDebriefScreen(report: ScoreReport): void {
    const workloads = lastSnapshot?.workloads ?? currentLesson?.cluster.workloads ?? [];
    const vm = buildDebriefViewModel(report, workloads, decisionPrompts);
    const activeScenario = currentLesson?.scenarios.find((s) => s.id === currentScenarioId);

    const container = el("div", "debrief-container");

    // Hero
    const hero = el("div", "debrief-hero");
    const heroLeft = el("div");
    heroLeft.append(
      el("div", "title-eyebrow", "Challenge Debrief"),
      el("h1", "title-heading", currentLesson?.title ?? "Mission Summary"),
      el(
        "p",
        "title-subtitle",
        activeScenario ? `Scenario [${activeScenario.hotkey}]: ${activeScenario.title}` : "Completed run review",
      ),
    );

    const scoreBox = el("div", "debrief-score-box");
    const scoreMeta = el("div");
    scoreMeta.style.display = "flex";
    scoreMeta.style.flexDirection = "column";
    scoreMeta.style.alignItems = "flex-end";
    scoreMeta.style.gap = "6px";
    scoreMeta.append(
      makeBadge(vm.gradeIcon, vm.gradeLabel, vm.gradeColor),
      el("span", "ui-mono", `Simulated time: ${vm.durationText}`),
    );

    const scoreNum = el("div", "debrief-score-num ui-mono", `${vm.totalScore}/100`);
    scoreNum.style.color = vm.gradeColor;
    scoreBox.append(scoreMeta, scoreNum);
    hero.append(heroLeft, scoreBox);
    container.appendChild(hero);

    // Availability vs SLO + Mistakes grid
    const grid = el("div", "debrief-grid");

    const sloCard = el("section", "debrief-card");
    sloCard.appendChild(el("h2", "debrief-card-title", "Workload Availability vs SLO"));
    const table = el("table", "slo-table");
    const thead = el("thead");
    const hr = el("tr");
    for (const h of ["Workload", "Availability", "SLO Target", "Result"]) {
      hr.appendChild(el("th", undefined, h));
    }
    thead.appendChild(hr);
    const tbody = el("tbody");

    for (const row of vm.availabilityRows) {
      const tr = el("tr");
      const nameTd = el("td");
      const nameWrap = el("div", "workload-chip-head");
      const swatch = el("span", "workload-swatch");
      swatch.style.backgroundColor = row.color;
      nameWrap.append(swatch, el("span", undefined, row.name));
      nameTd.appendChild(nameWrap);

      const availTd = el("td", "ui-mono", row.availabilityText);
      const targetTd = el("td", "ui-mono", row.sloTargetText);
      const resultTd = el("td");
      resultTd.appendChild(
        makeBadge(
          row.sloMet ? "check" : "error",
          row.sloMet ? "SLO Met" : "SLO Missed",
          row.sloMet ? STATUS_COLORS.newVersion : STATUS_COLORS.failed,
        ),
      );

      tr.append(nameTd, availTd, targetTd, resultTd);
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    sloCard.appendChild(table);

    const mistakesCard = el("section", "debrief-card");
    mistakesCard.appendChild(el("h2", "debrief-card-title", `Mistakes & Admin Notes (${vm.mistakes.length})`));
    if (vm.mistakes.length === 0) {
      const cleanBox = el("div", "health-empty");
      cleanBox.append(createIcon("check"), el("span", undefined, "Zero mistakes recorded — optimal operational choices."));
      mistakesCard.appendChild(cleanBox);
    } else {
      for (const m of vm.mistakes) {
        const item = el("div", "mistake-item");
        const head = el("div", "hud-panel-title-group");
        head.append(
          createIcon("warning"),
          el("strong", undefined, m.prompt ?? m.decisionId),
        );
        item.append(head, el("div", undefined, m.note));
        mistakesCard.appendChild(item);
      }
    }

    grid.append(sloCard, mistakesCard);
    container.appendChild(grid);

    // Debrief sections
    if (vm.sections.length > 0) {
      const sectionsWrap = el("div", "debrief-sections-grid");
      for (const sec of vm.sections) {
        const noteCard = el("article", "debrief-note-card");
        noteCard.append(el("h3", undefined, sec.title), el("p", undefined, sec.body));
        sectionsWrap.appendChild(noteCard);
      }
      container.appendChild(sectionsWrap);
    }

    // Actions
    const actions = el("div", "debrief-actions");
    const titleBtn = el("button", "ui-btn");
    titleBtn.type = "button";
    titleBtn.append(createIcon("arrow-left"), el("span", undefined, "Back to Title"), el("kbd", "ui-kbd", "Esc"));
    titleBtn.addEventListener("click", () => cb.onExitToTitle());

    const retryBtn = el("button", "ui-btn ui-btn-primary");
    retryBtn.type = "button";
    retryBtn.append(createIcon("restart"), el("span", undefined, "Retry Scenario"), el("kbd", "ui-kbd", "R"));
    retryBtn.addEventListener("click", () => {
      setScreen("run");
      cb.onRestart();
    });

    actions.append(titleBtn, retryBtn);
    container.appendChild(actions);

    debriefScreen.replaceChildren(container);
  }

  // ---------------------------------------------------------------------------
  // Global keyboard & fullscreen listeners
  // ---------------------------------------------------------------------------

  const onKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    const tagName = target?.tagName?.toUpperCase() ?? "";
    const isTypingTarget =
      tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT" || Boolean(target?.isContentEditable);
    const hasDecisionFocus = Boolean(target && decisionDialog.contains(target) && tagName === "BUTTON");

    const activeLesson = lessons.find((l) => l.id === titleSelectedLessonId && l.available);
    const scenarios = screen === "title" ? activeLesson?.scenarios ?? [] : currentLesson?.scenarios ?? [];

    const action = resolveKeyAction({
      key: e.key,
      code: e.code,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      repeat: e.repeat,
      screen,
      hasDecisionFocus,
      isTypingTarget,
      scenarios,
    });

    if (!action) return;
    e.preventDefault();

    switch (action.type) {
      case "toggle-fullscreen":
        void toggleFullscreen();
        break;
      case "select-title-scenario":
        titleSelectedScenarioId = action.scenarioId;
        renderTitleScreen();
        break;
      case "exit-to-title":
        cb.onExitToTitle();
        break;
      case "play-pause":
        cb.onPlayPause();
        break;
      case "next-step":
        cb.onNextStep();
        break;
      case "restart":
        if (screen === "debrief") {
          setScreen("run");
        }
        cb.onRestart();
        break;
      case "toggle-captions":
        cb.onToggleCaptions();
        break;
      case "toggle-left-panel":
        toggleLeftPanelExpand();
        break;
      case "toggle-right-panel":
        toggleRightPanelExpand();
        break;
      case "select-scenario":
        currentScenarioId = action.scenarioId;
        renderScenarioSelect();
        cb.onSelectScenario(action.scenarioId);
        break;
    }
  };

  const onFullscreenChange = (): void => {
    syncFullscreenButton();
  };

  if (typeof document !== "undefined") {
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("fullscreenchange", onFullscreenChange);
  }

  syncLeftPanelMode();
  syncRightPanelMode();
  syncCameraPresetButtons();
  syncFullscreenButton();
  renderPlaybackControls(lastPlayback);

  // ---------------------------------------------------------------------------
  // Public UIController API
  // ---------------------------------------------------------------------------

  return {
    showTitle(nextLessons: LessonDefinition[]): void {
      lessons = nextLessons;
      if (!lessons.some((l) => l.id === titleSelectedLessonId && l.available)) {
        const firstAvailable = lessons.find((l) => l.available);
        titleSelectedLessonId = firstAvailable?.id ?? "";
      }
      const selected = lessons.find((l) => l.id === titleSelectedLessonId && l.available);
      if (selected) {
        if (!selected.scenarios.some((s) => s.id === titleSelectedScenarioId)) {
          titleSelectedScenarioId = selected.scenarios[0]?.id ?? "";
        }
      } else {
        titleSelectedScenarioId = "";
      }
      setScreen("title");
      renderTitleScreen();
    },

    startRun(lesson: LessonDefinition, mode: Mode, scenarioId: Id): void {
      const isFreshRun = screen === "title" || currentMode !== mode;
      currentLesson = lesson;
      currentMode = mode;
      currentScenarioId = scenarioId;
      if (!lessons.some((l) => l.id === lesson.id)) {
        lessons = [lesson, ...lessons];
      }
      if (isFreshRun) {
        leftPanelMode = mode === "walkthrough" ? "compact" : "expanded";
        rightPanelMode = mode === "walkthrough" ? "compact" : "expanded";
        syncLeftPanelMode();
        syncRightPanelMode();
      }
      eventLog.length = 0;
      lastEventLogVersion = -1;
      decisionPrompts.clear();
      lastComponentsKey = "";
      lastGroupsKey = "";
      lastAlertsKey = "";
      lastWorkloadsKey = "";
      lastPhasesKey = "";
      lastDecisionKey = "";
      lastScenarioSelectKey = "";
      renderEventLog();
      renderScenarioSelect();
      setScreen("run");
    },

    update(snapshot: ClusterSnapshot, playback: PlaybackState): void {
      lastSnapshot = snapshot;
      lastPlayback = playback;

      if (screen === "title") {
        return;
      }
      if (screen === "debrief") {
        if (!snapshot.finished) {
          setScreen("run");
        } else {
          return;
        }
      }

      renderScenarioSelect();
      renderTopBar(snapshot);
      renderComponents(snapshot);
      renderGroups(snapshot);
      renderAlerts(snapshot);
      renderWorkloads(snapshot);
      renderDecision(snapshot);
      renderCaptionAndTimeline(snapshot, playback);
      renderPlaybackControls(playback);
      renderEventLog();
    },

    handleEvents(events: SimEvent[]): void {
      if (events.length === 0) return;
      for (const ev of events) {
        if (ev.type === "decision-required") {
          decisionPrompts.set(ev.decision.id, ev.decision.prompt);
        }
        eventLog.push({
          atText: formatClock(ev.at),
          summary: formatSimEventSummary(ev),
        });
      }
      if (eventLog.length > 50) {
        eventLog.splice(0, eventLog.length - 50);
      }
      lastEventLogVersion = -1;
      if (screen === "run") {
        renderEventLog();
      }
    },

    showDebrief(report: ScoreReport): void {
      setScreen("debrief");
      renderDebriefScreen(report);
    },

    dispose(): void {
      if (typeof document !== "undefined") {
        document.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("fullscreenchange", onFullscreenChange);
      }
      shell.remove();
    },
  };
}
