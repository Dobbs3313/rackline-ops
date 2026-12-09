import {
  STATUS_COLORS,
  type CameraPreset,
  type ClusterSnapshot,
  type Id,
  type LessonDefinition,
  type Mode,
  type PlatformVocabulary,
  type PlaybackState,
  type RoomStyle,
  type ScoreReport,
  type SimEvent,
  type UICallbacks,
  type UIController,
} from "../core/contracts";
import { createCatalogController } from "./catalog";
import { SHORTCUT_GROUPS } from "./catalog/model";
import { createIcon, type UiIconName } from "./icons";
import "./styles.css";
import {
  buildCapacityPanelContent,
  buildCapacityPanelMemoKey,
  type CapacityPanelUiState,
} from "./capacityPanel";
import {
  buildSelfHealPanelContent,
  buildSelfHealPanelMemoKey,
  type SelfHealPanelUiState,
} from "./selfHealPanel";
import {
  buildStoragePanelContent,
  buildStoragePanelMemoKey,
  type StoragePanelUiState,
} from "./storagePanel";
import {
  applyTextSize,
  CAPTION_MODE_LABELS,
  CAPTION_MODE_ORDER,
  clampTerminalHeightRem,
  cycleCaptionMode,
  cycleRoomStyle,
  cycleTextSize,
  getDefaultSidePanelMode,
  loadViewPreferences,
  ROOM_STYLE_LABELS,
  ROOM_STYLE_ORDER,
  TEXT_SIZE_LABELS,
  TEXT_SIZE_ORDER,
  TEXT_SIZE_PX,
  updateViewPreferences,
  type CaptionMode,
  type SidePanelMode,
  type TextSize,
} from "./viewPreferences";
import {
  buildDebriefViewModel,
  clamp01,
  formatClock,
  formatCpuQuantity,
  formatMemoryQuantityGiB,
  groupComponents,
  hasCapacityData,
  hasCommandLogLines,
  isJoinedNode,
  normalizeVersion,
  parseShellPrompt,
  pluralize,
  resolveKeyAction,
  resolveNetworkOverlayDefault,
  summarizeAlerts,
  summarizeBackups,
  summarizeCapacity,
  summarizeCertificates,
  summarizeControlPlane,
  summarizeDatastore,
  summarizeGroups,
  summarizeMigrations,
  summarizeNetwork,
  summarizeOperationLog,
  summarizePendingReason,
  summarizeSelfHealing,
  summarizeStorage,
  summarizeTerminalSessions,
  summarizeTrustLinks,
  summarizeVirtualMachines,
  summarizeWorkloads,
  type CaBadgeViewModel,
  type NodeComponentViewModel,
  type ScreenMode,
} from "./viewModel";

const SPEED_OPTIONS = [1, 10, 60, 300] as const;

export interface SafeViewportInsetsPx {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ExtendedUICallbacks extends UICallbacks {
  onToggleNetworkOverlay?: () => void;
  onSetCaptionMode?: (mode: CaptionMode) => void;
  onLayoutChange?: () => void;
}

export interface ExtendedUIController extends UIController {
  showFollowNotice(message: string): void;
  clearFollowNotice(): void;
  showRoomNotice(message: string): void;
  clearRoomNotice(): void;
  setNetworkOverlay(on: boolean): void;
  setRoomStyleDisplay(style: RoomStyle): void;
  getSafeViewportInsets(): SafeViewportInsetsPx;
}

const CAMERA_PRESETS: readonly { id: CameraPreset; label: string; icon: UiIconName }[] = [
  { id: "room", label: "Whole room", icon: "grid" },
  { id: "control-plane", label: "Control plane", icon: "crown" },
  { id: "workers", label: "Workers", icon: "server" },
  { id: "network", label: "Network", icon: "network" },
  { id: "storage", label: "Storage", icon: "disk" },
];

interface EventLogEntry {
  atText: string;
  summary: string;
}

/** The game's public source repository (a plain link; the game itself never loads anything remote). */
const SOURCE_URL = "https://github.com/Dobbs3313/rackline-ops";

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

function formatSimEventSummary(event: SimEvent, vocab?: PlatformVocabulary): string {
  const nodeLabel = vocab?.node ?? "Node";
  const unitLabel = vocab?.workloadInstance ?? "Workload unit";
  const groupLabel = vocab?.group ?? "Group";
  const opLabel = vocab?.operation ?? "Operation";
  switch (event.type) {
    case "phase-changed":
      return `Phase changed → ${event.phaseId}`;
    case "component-updated":
      return `${vocab?.component ?? "Component"} ${event.componentId} → ${event.version}`;
    case "node-lifecycle":
      return `${nodeLabel} ${event.nodeId}: ${event.from} → ${event.to}`;
    case "node-version":
      return `${nodeLabel} ${event.nodeId} updated → ${event.version}`;
    case "pod-evicted":
      return event.reason
        ? `Evicted ${event.podId} from ${event.fromNodeId} (${event.reason})`
        : `Evicted ${event.podId} from ${event.fromNodeId}`;
    case "pod-scheduled":
      return `Scheduled ${event.podId} on ${event.toNodeId}`;
    case "pod-pending":
      return `${unitLabel} ${event.podId} pending`;
    case "pod-evacuating":
      return `Evacuating ${event.podId} from ${event.nodeId}`;
    case "drain-blocked":
      return `Blocked on ${event.nodeId} (${event.workloadId}): ${event.reason}`;
    case "alert-fired":
      return `Alert fired [${event.alert.severity}]: ${event.alert.name}`;
    case "alert-resolved":
      return `Alert resolved: ${event.alertId}`;
    case "group-updated":
      return `${groupLabel} updated: ${event.groupId}`;
    case "decision-required":
      return `Decision required: ${event.decision.prompt}`;
    case "caption":
      return `Narration: ${event.caption.title}`;
    case "cluster-restored":
      return event.removedWorkloadIds.length > 0
        ? `Restored from backup ${event.backupId}; gone (created after it): ${event.removedWorkloadIds.join(", ")}`
        : `Restored from backup ${event.backupId}`;
    case "link-status":
      return `Link ${event.linkId} ${event.status}`;
    case "network-device":
      return `${event.deviceId}: ${event.status}`;
    case "pod-crashed":
      return event.reason
        ? `Instance ${event.podId} crashed (${event.reason}, #${event.crashCount})`
        : `Instance ${event.podId} crashed (${event.crashCount})`;
    case "disk-status":
      return `Disk ${event.diskId}: ${event.health}`;
    case "osd-status":
      return `osd.${event.osdId} ${event.up ? "up" : "down"}, ${event.in ? "in" : "out"}`;
    case "api-request":
      return `${event.user} ${event.verb} ${event.resource}${event.namespace ? ` -n ${event.namespace}` : ""}: ${event.outcome}`;
    case "credential-changed":
      return `Credential ${event.credentialId}: ${event.status}${event.leaked ? " (leaked)" : ""}`;
    case "vip-moved":
      return event.toNodeId
        ? `${event.vipId} moved to ${event.toNodeId}`
        : `${event.vipId} has no holder`;
    case "finished":
      return event.success ? `${opLabel} finished successfully` : `${opLabel} finished with faults`;
  }
}

export function createUI(root: HTMLElement, cb: ExtendedUICallbacks): ExtendedUIController {
  const shell = el("div", "ui-shell");
  root.replaceChildren(shell);

  // State (seeded from persisted rackline.view.v1 preferences)
  const initialPrefs = loadViewPreferences();
  applyTextSize(initialPrefs.textSize);

  let screen: ScreenMode = "title";
  let lessons: LessonDefinition[] = [];
  let hasRunToReturnTo = false;

  let currentLesson: LessonDefinition | null = null;
  let currentMode: Mode = "walkthrough";
  let currentScenarioId: Id = "";
  let activeCameraPreset: CameraPreset = "room";
  let networkOverlayOn = false;
  let networkOverlayExplicit = false;
  let lastSnapshot: ClusterSnapshot | null = null;
  let captionMode: CaptionMode = initialPrefs.captionMode;
  let textSize: TextSize = initialPrefs.textSize;
  let roomStyle: RoomStyle = initialPrefs.roomStyle;
  let lastPlayback: PlaybackState = {
    playing: false,
    speed: 1,
    captionsOn: captionMode !== "off",
    autoFollow: initialPrefs.autoFollow ?? true,
    roomStyle,
  };

  let leftPanelMode: SidePanelMode = initialPrefs.leftPanel ?? getDefaultSidePanelMode();
  let rightPanelMode: SidePanelMode = initialPrefs.rightPanel ?? getDefaultSidePanelMode();
  let leftPanelUserSet = initialPrefs.leftPanel !== undefined;
  let rightPanelUserSet = initialPrefs.rightPanel !== undefined;
  let opLogOpen: boolean = initialPrefs.terminalOpen;
  let opLogAutoOpened = false;
  let opLogHeightRem: number = initialPrefs.terminalHeightRem;
  let opLogSearchQuery = "";
  let opLogCopyTimer: ReturnType<typeof setTimeout> | null = null;
  let opLogIsTerminal = false;
  let opLogVisible = false;
  let selectedOpLogHost = "all";
  let captionMoreExpanded = false;
  let captionGlossaryOpen = false;
  let lastCaptionSig = "";
  let lastCaptionTermWord = "";
  let phasesPopoverOpen = false;
  let viewSettingsOpen = false;
  let helpPopoverOpen = false;
  let layoutRafId: number | null = null;
  let workloadsCollapsed = false;
  let vmsCollapsed = false;
  let vmFilter: "all" | "migrating" | "not-migratable" | "outdated" = "all";
  let migrationsCollapsed = false;
  let cwCollapsed = false;
  let netDevicesCollapsed = false;
  let netBondsCollapsed = false;
  const storagePanelState: StoragePanelUiState = {
    osdsCollapsed: false,
    toggledChecks: new Set<string>(),
  };
  const selfHealPanelState: SelfHealPanelUiState = {
    workersCollapsed: false,
    hostsCollapsed: false,
    alertsCollapsed: false,
  };
  const capacityPanelState: CapacityPanelUiState = {
    nodesCollapsed: false,
    pendingCollapsed: false,
    hpasCollapsed: false,
    failedPodsCollapsed: false,
    quotasCollapsed: false,
    priorityCollapsed: false,
    tokensCollapsed: false,
    glossaryCollapsed: true,
  };
  let eventLogCollapsed = true;
  let decisionMinimized = false;
  let commandDecisionId: Id = "";
  let commandSelectedIndex = 0;
  let commandOptionButtons: HTMLButtonElement[] = [];
  let lastRestoredBackupId: Id | null = null;
  let certTimelineCollapsed = false;
  const expandedTrustLinkGroups = new Set<string>();
  const collapsedComponentGroups = new Set<string>();
  const toggledLargeGroups = new Set<Id>();
  const decisionPrompts = new Map<Id, string>();
  const eventLog: EventLogEntry[] = [];

  // Render memo keys to keep 60fps updates light and preserve DOM interactions
  let lastComponentsKey = "";
  let lastCertsKey = "";
  let lastNetworkKey = "";
  let lastStorageKey = "";
  let lastSelfHealKey = "";
  let lastSelfHealSecond = -1;
  let lastCapacityKey = "";
  let lastCapacitySecond = -1;
  let lastVmsKey = "";
  let lastMigrationsKey = "";
  let lastTrustLinksKey = "";
  let lastDatastoreKey = "";
  let lastGroupsKey = "";
  let lastAlertsKey = "";
  let lastAlertsSecond = -1;
  let lastWorkloadsKey = "";
  let lastPhasesKey = "";
  let lastBackupsKey = "";
  let lastDecisionKey = "";
  let lastScenarioSelectKey = "";
  let lastEventLogVersion = 0;
  let lastOpLogKey = "";
  let lastOpLogCount = 0;

  // ---------------------------------------------------------------------------
  // Root screen containers
  // ---------------------------------------------------------------------------
  const titleScreen = el("section", "title-screen ui-hidden");
  titleScreen.setAttribute("aria-label", "Lesson Selection");
  const catalog = createCatalogController(titleScreen, {
    sourceUrl: SOURCE_URL,
    onStartLesson: (lessonId, mode, scenarioId) => cb.onStartLesson(lessonId, mode, scenarioId),
    onToggleFullscreen: () => {
      void toggleFullscreen();
    },
  });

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
  const topOperationBadge = el("span", "ui-badge ui-hidden");
  topIdentity.append(backBtn, topTitle, topPlatformBadge, topModeBadge, topOperationBadge);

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

  const topSelfHealBadge = el("span", "ui-badge top-selfheal-badge ui-hidden");
  topSelfHealBadge.setAttribute("aria-label", "Self-healing status");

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

  topMetrics.append(versionMetric, phaseMetric, topSelfHealBadge, clockMetric, progressWrap);
  topBar.append(topIdentity, topMetrics);

  // Left panel (Control Plane & Components, or Certificates when snapshot.certificates is present)
  const leftPanel = el("aside", "hud-panel hud-panel-left hud-panel-compact");
  const leftHeader = el("div", "hud-panel-header");
  const leftTitleGroup = el("div", "hud-panel-title-group");
  const leftStatusDot = el("span", "hud-panel-status-dot");
  leftStatusDot.setAttribute("data-status", "ok");
  leftStatusDot.setAttribute("aria-hidden", "true");
  const leftTitle = el("h2", "hud-panel-title", "Control Plane");
  const leftCertsBadge = el("span", "ui-badge ui-mono ui-hidden");
  const leftNetBadge = el("span", "ui-badge ui-mono ui-hidden");
  const leftStorageBadge = el("span", "ui-badge ui-mono ui-hidden");
  const leftSelfHealBadge = el("span", "ui-badge ui-mono ui-hidden");
  const leftCapacityBadge = el("span", "ui-badge ui-mono ui-hidden");
  const leftVocabBadge = el("span", "ui-badge");
  leftTitleGroup.append(
    leftStatusDot,
    leftTitle,
    leftCertsBadge,
    leftNetBadge,
    leftStorageBadge,
    leftSelfHealBadge,
    leftCapacityBadge,
  );

  const leftHeaderActions = el("div", "hud-panel-actions");
  const leftExpandBtn = el("button", "ui-btn ui-btn-compact hud-panel-expand-btn");
  leftExpandBtn.type = "button";
  leftExpandBtn.title = "Expand or compact control plane details ([)";

  const leftCollapseBtn = el("button", "ui-btn ui-btn-compact");
  leftCollapseBtn.type = "button";
  leftCollapseBtn.title = "Collapse or restore control plane panel ([)";
  leftHeaderActions.append(leftExpandBtn, leftCollapseBtn);
  leftHeader.append(leftTitleGroup, leftHeaderActions);

  const leftBody = el("div", "hud-panel-body");
  const leftSubHeader = el("div", "section-heading hud-left-details");
  const leftToggleAllBtn = el("button", "ui-btn ui-btn-compact", "Collapse groups");
  leftToggleAllBtn.type = "button";
  leftSubHeader.append(leftVocabBadge, leftToggleAllBtn);
  const cpSummaryBox = el("div", "cp-summary-card");
  const datastoreCard = el("section", "datastore-card ui-hidden");
  datastoreCard.setAttribute("aria-label", "Consensus Datastore Quorum");
  const networkPanelWrap = el("div", "network-panel ui-hidden");
  networkPanelWrap.setAttribute("aria-label", "Network");
  const storagePanelWrap = el("div", "storage-panel ui-hidden");
  storagePanelWrap.setAttribute("aria-label", "Storage");
  const selfHealPanelWrap = el("div", "selfheal-panel ui-hidden");
  selfHealPanelWrap.setAttribute("aria-label", "Self-Healing");
  const capacityPanelWrap = el("div", "capacity-panel ui-hidden");
  capacityPanelWrap.setAttribute("aria-label", "Capacity");
  const vmsSection = el("section", "section-block vms-section ui-hidden");
  vmsSection.setAttribute("aria-label", "Virtual Machines");
  const compGroupsContainer = el("div", "section-block hud-left-details");
  const certsPanelWrap = el("div", "certs-panel ui-hidden");
  certsPanelWrap.setAttribute("aria-label", "Certificates");
  leftBody.append(
    leftSubHeader,
    cpSummaryBox,
    datastoreCard,
    networkPanelWrap,
    storagePanelWrap,
    selfHealPanelWrap,
    capacityPanelWrap,
    vmsSection,
    compGroupsContainer,
    certsPanelWrap,
  );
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

  function setLeftPanelMode(next: SidePanelMode, persist = true): void {
    leftPanelMode = next;
    if (persist) {
      leftPanelUserSet = true;
      updateViewPreferences({ leftPanel: next });
    }
    syncLeftPanelMode();
    notifyLayoutChange();
  }

  function toggleLeftPanelExpand(): void {
    if (leftPanelMode === "collapsed") {
      setLeftPanelMode("compact", true);
    } else {
      setLeftPanelMode(leftPanelMode === "expanded" ? "compact" : "expanded", true);
    }
  }

  leftHeader.addEventListener("click", (ev) => {
    if (leftPanelMode !== "collapsed") return;
    const target = ev.target as HTMLElement | null;
    if (target && typeof target.closest === "function" && target.closest("button")) return;
    setLeftPanelMode("compact", true);
  });

  leftExpandBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(leftExpandBtn, ev);
    toggleLeftPanelExpand();
  });

  leftCollapseBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(leftCollapseBtn, ev);
    setLeftPanelMode(leftPanelMode === "collapsed" ? "compact" : "collapsed", true);
  });

  leftToggleAllBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(leftToggleAllBtn, ev);
    if (!lastSnapshot) return;
    const groups = groupComponents(
      lastSnapshot.components,
      lastSnapshot.toVersion,
      lastSnapshot.nodes.filter(isJoinedNode),
    );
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
  const rightStatusDot = el("span", "hud-panel-status-dot");
  rightStatusDot.setAttribute("data-status", "ok");
  rightStatusDot.setAttribute("aria-hidden", "true");
  const rightTitle = el("h2", "hud-panel-title", "Update Groups");
  const rightAlertPill = el("span", "ui-badge hud-panel-header-extra");
  rightTitleGroup.append(rightStatusDot, rightTitle, rightAlertPill);

  const rightHeaderActions = el("div", "hud-panel-actions");
  const rightExpandBtn = el("button", "ui-btn ui-btn-compact hud-panel-expand-btn");
  rightExpandBtn.type = "button";
  rightExpandBtn.title = "Expand or compact update groups details (])";

  const rightCollapseBtn = el("button", "ui-btn ui-btn-compact");
  rightCollapseBtn.type = "button";
  rightCollapseBtn.title = "Collapse or restore update groups panel (])";
  rightHeaderActions.append(rightExpandBtn, rightCollapseBtn);
  rightHeader.append(rightTitleGroup, rightHeaderActions);

  const rightBody = el("div", "hud-panel-body");

  const trustLinksSection = el("section", "section-block trust-links-section ui-hidden");
  trustLinksSection.setAttribute("aria-label", "Trust Links");

  const groupsSection = el("section", "section-block hud-groups-section");
  const groupsHeading = el("div", "section-heading hud-right-details");
  const groupsHeadingText = el("span", undefined, "Update Groups");
  groupsHeading.appendChild(groupsHeadingText);
  const groupsList = el("div", "section-block");
  groupsSection.append(groupsHeading, groupsList);

  const healthSection = el("section", "section-block hud-health-section");
  const healthHeading = el("div", "section-heading");
  const healthHeadingText = el("span", undefined, "Update Health");
  const healthStatusPill = el("span", "ui-badge");
  healthHeading.append(healthHeadingText, healthStatusPill);
  const alertsList = el("div", "alerts-list");
  healthSection.append(healthHeading, alertsList);

  const migrationsSection = el("section", "section-block migrations-section ui-hidden");
  migrationsSection.setAttribute("aria-label", "Migrations");

  const workloadsSection = el("section", "section-block hud-workloads-section");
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

  rightBody.append(trustLinksSection, groupsSection, healthSection, migrationsSection, workloadsSection, eventLogSection);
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

  function setRightPanelMode(next: SidePanelMode, persist = true): void {
    rightPanelMode = next;
    if (persist) {
      rightPanelUserSet = true;
      updateViewPreferences({ rightPanel: next });
    }
    syncRightPanelMode();
    notifyLayoutChange();
  }

  function toggleRightPanelExpand(): void {
    if (rightPanelMode === "collapsed") {
      setRightPanelMode("compact", true);
    } else {
      setRightPanelMode(rightPanelMode === "expanded" ? "compact" : "expanded", true);
    }
  }

  rightHeader.addEventListener("click", (ev) => {
    if (rightPanelMode !== "collapsed") return;
    const target = ev.target as HTMLElement | null;
    if (target && typeof target.closest === "function" && target.closest("button")) return;
    setRightPanelMode("compact", true);
  });

  rightExpandBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(rightExpandBtn, ev);
    toggleRightPanelExpand();
  });

  rightCollapseBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(rightCollapseBtn, ev);
    setRightPanelMode(rightPanelMode === "collapsed" ? "compact" : "collapsed", true);
  });

  // Center Area (Clear over 3D scene; hosts Decision Dialog, restore notice, room notice & follow notice)
  const centerArea = el("div", "hud-center");
  const restoreNotice = el("div", "restore-notice ui-hidden");
  restoreNotice.setAttribute("role", "status");
  restoreNotice.setAttribute("aria-live", "polite");
  const roomNotice = el("div", "room-notice ui-hidden");
  roomNotice.setAttribute("role", "status");
  roomNotice.setAttribute("aria-live", "polite");
  const followNotice = el("div", "follow-notice ui-hidden");
  followNotice.setAttribute("role", "status");
  followNotice.setAttribute("aria-live", "polite");
  const decisionDialog = el("div", "decision-dialog ui-hidden");
  decisionDialog.setAttribute("role", "dialog");
  decisionDialog.setAttribute("aria-modal", "false");
  centerArea.append(restoreNotice, roomNotice, followNotice, decisionDialog);
  let followNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  let restoreNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  let roomNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  function showRestoreNotice(backupLabel: string, removedNames: string[]): void {
    if (restoreNoticeTimer !== null) {
      clearTimeout(restoreNoticeTimer);
    }
    const text =
      removedNames.length > 0
        ? `Cluster rewound to ${backupLabel} — removed post-backup workloads: ${removedNames.join(", ")}`
        : `Cluster rewound to ${backupLabel}`;
    const dismissBtn = el("button", "restore-notice-dismiss", "×");
    dismissBtn.type = "button";
    dismissBtn.title = "Dismiss notice";
    dismissBtn.setAttribute("aria-label", "Dismiss restore notice");
    dismissBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(dismissBtn, ev);
      clearRestoreNotice();
    });
    restoreNotice.replaceChildren(createIcon("rewind"), el("span", "restore-notice-text", text), dismissBtn);
    restoreNotice.classList.remove("ui-hidden");
    restoreNoticeTimer = setTimeout(() => {
      restoreNotice.classList.add("ui-hidden");
      restoreNoticeTimer = null;
    }, 8000);
  }

  function clearRestoreNotice(): void {
    if (restoreNoticeTimer !== null) {
      clearTimeout(restoreNoticeTimer);
      restoreNoticeTimer = null;
    }
    restoreNotice.classList.add("ui-hidden");
  }

  function showRoomNotice(message: string): void {
    if (roomNoticeTimer !== null) {
      clearTimeout(roomNoticeTimer);
    }
    const dismissBtn = el("button", "room-notice-dismiss", "×");
    dismissBtn.type = "button";
    dismissBtn.title = "Dismiss notice";
    dismissBtn.setAttribute("aria-label", "Dismiss room notice");
    dismissBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(dismissBtn, ev);
      clearRoomNotice();
    });
    roomNotice.replaceChildren(createIcon("info"), el("span", undefined, message), dismissBtn);
    roomNotice.classList.remove("ui-hidden");
    roomNoticeTimer = setTimeout(() => {
      roomNotice.classList.add("ui-hidden");
      roomNoticeTimer = null;
    }, 9000);
  }

  function clearRoomNotice(): void {
    if (roomNoticeTimer !== null) {
      clearTimeout(roomNoticeTimer);
      roomNoticeTimer = null;
    }
    roomNotice.classList.add("ui-hidden");
  }

  function showFollowNotice(message: string): void {
    if (followNoticeTimer !== null) {
      clearTimeout(followNoticeTimer);
    }
    followNotice.textContent = message;
    followNotice.classList.remove("ui-hidden");
    followNoticeTimer = setTimeout(() => {
      followNotice.classList.add("ui-hidden");
      followNoticeTimer = null;
    }, 5000);
  }

  function clearFollowNotice(): void {
    if (followNoticeTimer !== null) {
      clearTimeout(followNoticeTimer);
      followNoticeTimer = null;
    }
    followNotice.classList.add("ui-hidden");
  }

  // Floating Caption Card (bottom-left of 3D view; not part of docked bottom chrome)
  const captionCard = el("div", "caption-card caption-card-compact ui-hidden");
  captionCard.setAttribute("aria-live", "polite");
  const captionMain = el("div", "caption-main");
  const captionTitleRow = el("div", "caption-title-row");
  const captionTitleLeft = el("div", "caption-title-left");
  const captionTitle = el("h2", "caption-title");
  const captionStallNote = makeBadge("warning", "Paused for action", STATUS_COLORS.cordoned, "ui-hidden");
  captionTitleLeft.append(captionTitle, captionStallNote);

  const captionTitleActions = el("div", "caption-title-actions");
  const captionGlossaryChip = el("button", "caption-glossary-chip ui-hidden");
  captionGlossaryChip.type = "button";
  captionGlossaryChip.setAttribute("aria-haspopup", "dialog");
  captionGlossaryChip.setAttribute("aria-expanded", "false");
  const captionGlossaryLabel = el("span");
  captionGlossaryChip.append(createIcon("book"), captionGlossaryLabel);

  const captionMoreBtn = el("button", "caption-more-btn ui-hidden", "More");
  captionMoreBtn.type = "button";
  captionMoreBtn.setAttribute("aria-expanded", "false");

  const captionGlossaryPopover = el("div", "caption-glossary-popover ui-hidden");
  captionGlossaryPopover.setAttribute("role", "dialog");
  captionGlossaryPopover.setAttribute("aria-label", "Glossary definition");
  const captionTermHead = el("div", "caption-term-head");
  const captionTermWord = el("span");
  captionTermHead.append(createIcon("book"), captionTermWord);
  const captionTermMeaning = el("div", "caption-term-meaning");
  captionGlossaryPopover.append(captionTermHead, captionTermMeaning);

  captionTitleActions.append(captionGlossaryChip, captionMoreBtn, captionGlossaryPopover);
  captionTitleRow.append(captionTitleLeft, captionTitleActions);
  const captionBody = el("p", "caption-body");
  captionMain.append(captionTitleRow, captionBody);
  captionCard.append(captionMain);

  function syncCaptionGlossaryPopover(): void {
    captionGlossaryPopover.classList.toggle("ui-hidden", !captionGlossaryOpen);
    captionGlossaryChip.setAttribute("aria-expanded", String(captionGlossaryOpen));
  }

  captionGlossaryChip.addEventListener("click", (ev) => {
    blurOnMouseClick(captionGlossaryChip, ev);
    captionGlossaryOpen = !captionGlossaryOpen;
    syncCaptionGlossaryPopover();
  });

  captionMoreBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(captionMoreBtn, ev);
    captionMoreExpanded = !captionMoreExpanded;
    captionCard.classList.toggle("caption-card-expanded", captionMoreExpanded);
    captionMoreBtn.textContent = captionMoreExpanded ? "Less" : "More";
    captionMoreBtn.setAttribute("aria-expanded", String(captionMoreExpanded));
    notifyLayoutChange();
  });

  // Bottom Area (Backups + Collapsed Terminal Strip + Single-Row Controls Bar)
  const bottomArea = el("footer", "hud-bottom");

  const timelineBackups = el("div", "timeline-backups ui-hidden");
  timelineBackups.setAttribute("aria-label", "Cluster Backups");

  // Terminal / Operation Log (Collapsed 1-line strip in flow, or Open floating resizable panel)
  const opLogPanel = el("section", "op-log-panel op-log-collapsed ui-hidden");
  opLogPanel.setAttribute("aria-label", "Operation Log");
  opLogPanel.style.setProperty?.("--op-log-open-h", `${opLogHeightRem}rem`);

  const opLogResizeHandle = el("div", "op-log-resize-handle");
  opLogResizeHandle.title = "Drag to resize terminal height";
  opLogResizeHandle.setAttribute("role", "separator");
  opLogResizeHandle.setAttribute("aria-orientation", "horizontal");

  let opLogResizing = false;
  let opLogResizeStartY = 0;
  let opLogResizeStartRem = opLogHeightRem;

  const onOpLogResizeMove = (ev: PointerEvent | MouseEvent): void => {
    if (!opLogResizing) return;
    const rootPx = TEXT_SIZE_PX[textSize] ?? 15;
    const deltaRem = (opLogResizeStartY - ev.clientY) / rootPx;
    opLogHeightRem = clampTerminalHeightRem(opLogResizeStartRem + deltaRem);
    opLogPanel.style.setProperty?.("--op-log-open-h", `${opLogHeightRem}rem`);
    updateHudCssVars();
  };

  const onOpLogResizeEnd = (): void => {
    if (!opLogResizing) return;
    opLogResizing = false;
    updateViewPreferences({ terminalHeightRem: opLogHeightRem });
    updateHudCssVars();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("pointermove", onOpLogResizeMove);
      window.removeEventListener("pointerup", onOpLogResizeEnd);
      window.removeEventListener("mousemove", onOpLogResizeMove);
      window.removeEventListener("mouseup", onOpLogResizeEnd);
    }
  };

  opLogResizeHandle.addEventListener("pointerdown", (ev) => {
    const pe = ev as PointerEvent;
    opLogResizing = true;
    opLogResizeStartY = pe.clientY;
    opLogResizeStartRem = opLogHeightRem;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pointermove", onOpLogResizeMove);
      window.addEventListener("pointerup", onOpLogResizeEnd);
    }
  });

  // Collapsed 1-line strip
  const opLogStrip = el("div", "op-log-strip");
  const opLogStripLead = el("div", "op-log-strip-lead");
  const opLogStripTitle = el("span", "op-log-strip-title", "Operation Log");
  const opLogStripHostBadge = el("span", "ui-badge ui-mono op-log-active-host ui-hidden");
  opLogStripLead.append(createIcon("terminal"), opLogStripTitle, opLogStripHostBadge);

  const opLogStripPreview = el("div", "op-log-strip-preview ui-mono");
  const opLogStripMeta = el("div", "op-log-strip-meta");
  const opLogStripCount = el("span", "ui-badge ui-mono", "0 lines");
  const opLogStripWarn = makeBadge("warning", "0", STATUS_COLORS.cordoned, "ui-hidden");
  const opLogStripErr = makeBadge("error", "0", STATUS_COLORS.failed, "ui-hidden");
  const opLogStripExpandBtn = el("button", "ui-btn ui-btn-compact ui-btn-icon");
  opLogStripExpandBtn.type = "button";
  opLogStripExpandBtn.title = "Open terminal / operation log (L)";
  opLogStripExpandBtn.setAttribute("aria-label", "Open terminal / operation log");
  opLogStripExpandBtn.append(createIcon("chevron-up"));
  opLogStripMeta.append(opLogStripCount, opLogStripWarn, opLogStripErr, opLogStripExpandBtn);
  opLogStrip.append(opLogStripLead, opLogStripPreview, opLogStripMeta);

  // Open header
  const opLogHeader = el("div", "op-log-header");
  const opLogTitleGroup = el("div", "hud-panel-title-group");
  const opLogTitleIcon = createIcon("terminal");
  const opLogTitleText = el("span", "op-log-title", "Operation Log");
  const opLogActiveHostBadge = el("span", "ui-badge ui-mono op-log-active-host ui-hidden");
  const opLogCountBadge = el("span", "ui-badge ui-mono", "0 lines");
  const opLogWarningBadge = makeBadge("warning", "0 warnings", STATUS_COLORS.cordoned, "ui-hidden");
  const opLogErrorBadge = makeBadge("error", "0 errors", STATUS_COLORS.failed, "ui-hidden");
  opLogTitleGroup.append(
    opLogTitleIcon,
    opLogTitleText,
    opLogActiveHostBadge,
    opLogCountBadge,
    opLogWarningBadge,
    opLogErrorBadge,
  );

  const opLogActions = el("div", "hud-panel-actions");
  const opLogSearchWrap = el("div", "op-log-search-wrap");
  const opLogSearchInput = el("input", "op-log-search-input");
  opLogSearchInput.type = "search";
  opLogSearchInput.placeholder = "Filter log…";
  opLogSearchInput.setAttribute("aria-label", "Filter terminal or operation log");
  opLogSearchInput.addEventListener("input", () => {
    opLogSearchQuery = opLogSearchInput.value.trim().toLowerCase();
    lastOpLogKey = "";
    if (lastSnapshot) renderOperationLog(lastSnapshot);
  });
  opLogSearchWrap.appendChild(opLogSearchInput);

  const opLogCopyBtn = el("button", "ui-btn ui-btn-compact");
  opLogCopyBtn.type = "button";
  opLogCopyBtn.title = "Copy visible log lines";
  opLogCopyBtn.append(createIcon("copy"), el("span", undefined, "Copy"));
  opLogCopyBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(opLogCopyBtn, ev);
    const lines = lastSnapshot?.operationLog ?? [];
    const text = lines
      .map((l) => (l.kind === "command" ? `${l.shellPrompt ?? "$"} ${l.text}` : l.text))
      .join("\n");
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    opLogCopyBtn.replaceChildren(createIcon("check"), el("span", undefined, "Copied"));
    if (opLogCopyTimer !== null) clearTimeout(opLogCopyTimer);
    opLogCopyTimer = setTimeout(() => {
      opLogCopyBtn.replaceChildren(createIcon("copy"), el("span", undefined, "Copy"));
      opLogCopyTimer = null;
    }, 1500);
  });

  const opLogExpandBtn = el("button", "ui-btn ui-btn-compact");
  opLogExpandBtn.type = "button";
  opLogExpandBtn.title = "Collapse terminal / operation log (L)";
  opLogActions.append(opLogSearchWrap, opLogCopyBtn, opLogExpandBtn);
  opLogHeader.append(opLogTitleGroup, opLogActions);

  const opLogHostTabs = el("div", "op-log-host-tabs ui-hidden");
  opLogHostTabs.setAttribute("role", "tablist");
  opLogHostTabs.setAttribute("aria-label", "Terminal host sessions");

  const opLogList = el("div", "op-log-list ui-mono");
  opLogPanel.append(opLogResizeHandle, opLogStrip, opLogHeader, opLogHostTabs, opLogList);

  function syncOpLogMode(): void {
    opLogPanel.classList.toggle("op-log-expanded", opLogOpen);
    opLogPanel.classList.toggle("op-log-collapsed", !opLogOpen);
    opLogPanel.classList.remove("op-log-compact");
    opLogExpandBtn.setAttribute("aria-expanded", String(opLogOpen));
    opLogExpandBtn.replaceChildren(
      createIcon("chevron-down"),
      el("span", undefined, "Collapse"),
      el("kbd", "ui-kbd", "L"),
    );
    opLogStripExpandBtn.setAttribute("aria-expanded", String(opLogOpen));
    syncViewSettingsControls();
  }

  function setOpLogOpen(nextOpen: boolean, userInitiated: boolean): void {
    opLogOpen = nextOpen;
    if (userInitiated) {
      opLogAutoOpened = false;
      updateViewPreferences({ terminalOpen: nextOpen });
    }
    syncOpLogMode();
    syncDecisionTerminalStack();
    if (opLogOpen) {
      const box = opLogList as unknown as { scrollTop?: number; scrollHeight?: number };
      if (typeof box.scrollHeight === "number") {
        box.scrollTop = box.scrollHeight;
      }
    }
    notifyLayoutChange();
  }

  function toggleOpLogExpand(): void {
    setOpLogOpen(!opLogOpen, true);
  }

  opLogStrip.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target) blurOnMouseClick(target, ev);
    setOpLogOpen(true, true);
  });

  opLogExpandBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(opLogExpandBtn, ev);
    setOpLogOpen(false, true);
  });

  // Single-row Bottom Controls + Inline Timeline Bar
  const timelineControlsBar = el("div", "timeline-controls-bar");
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
  stepBtn.append(createIcon("step"), el("span", "controls-btn-collapse-label", "Step"));
  stepBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(stepBtn, ev);
    cb.onNextStep();
  });

  const speedButtons = new Map<number, HTMLButtonElement>();
  const speedGroup = el("div", "speed-segmented");
  speedGroup.setAttribute("role", "group");
  speedGroup.setAttribute("aria-label", "Simulation speed");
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

  const restartBtn = el("button", "ui-btn ui-btn-icon");
  restartBtn.type = "button";
  restartBtn.title = "Restart current scenario (R)";
  restartBtn.setAttribute("aria-label", "Restart current scenario");
  restartBtn.append(createIcon("restart"), el("span", "sr-only", "Restart"));
  restartBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(restartBtn, ev);
    cb.onRestart();
  });

  playbackGroup.append(playBtn, stepBtn, speedGroup, restartBtn);

  // Thin inline timeline with phase ticks & hover/click popover
  const timelineWrap = el("div", "timeline-inline-wrap");
  const timelineTrigger = el("button", "timeline-inline-trigger");
  timelineTrigger.type = "button";
  timelineTrigger.title = "Show all phases";
  timelineTrigger.setAttribute("aria-haspopup", "dialog");
  timelineTrigger.setAttribute("aria-expanded", "false");
  const timelineMeta = el("div", "timeline-inline-meta");
  const timelinePhaseName = el("span", "timeline-inline-phase-name", "Starting");
  const timelinePhaseStep = el("span", "timeline-inline-step ui-mono", "0%");
  timelineMeta.append(timelinePhaseName, timelinePhaseStep);
  const timelineBar = el("div", "timeline-bar");
  const timelineFill = el("div", "timeline-bar-fill");
  const timelineTicks = el("div", "timeline-ticks");
  timelineBar.append(timelineFill, timelineTicks);
  timelineTrigger.append(timelineMeta, timelineBar);

  const timelinePhasesPopover = el("div", "timeline-phases-popover ui-hidden");
  timelinePhasesPopover.setAttribute("role", "dialog");
  timelinePhasesPopover.setAttribute("aria-label", "Operation phases");
  const timelinePhasesTitle = el("div", "timeline-phases-popover-title", "Phases");
  const timelinePhases = el("div", "timeline-phases");
  timelinePhasesPopover.append(timelinePhasesTitle, timelinePhases);
  timelineWrap.append(timelineTrigger, timelinePhasesPopover);

  let phasesPopoverPinned = false;
  function syncPhasesPopover(): void {
    timelinePhasesPopover.classList.toggle("ui-hidden", !phasesPopoverOpen);
    timelineTrigger.setAttribute("aria-expanded", String(phasesPopoverOpen));
  }
  timelineTrigger.addEventListener("click", (ev) => {
    blurOnMouseClick(timelineTrigger, ev);
    phasesPopoverPinned = !phasesPopoverPinned;
    phasesPopoverOpen = phasesPopoverPinned;
    syncPhasesPopover();
  });
  timelineWrap.addEventListener("mouseenter", () => {
    if (!phasesPopoverPinned) {
      phasesPopoverOpen = true;
      syncPhasesPopover();
    }
  });
  timelineWrap.addEventListener("mouseleave", () => {
    if (!phasesPopoverPinned) {
      phasesPopoverOpen = false;
      syncPhasesPopover();
    }
  });

  // Scenario + Camera + View cluster
  const viewGroup = el("div", "controls-group controls-group-view");

  const scenarioSelect = el("select", "ui-select controls-bar-select");
  scenarioSelect.id = "ui-scenario-select";
  scenarioSelect.setAttribute("aria-label", "Scenario");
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
  const cameraGroup = el("div", "camera-segmented");
  cameraGroup.setAttribute("role", "group");
  cameraGroup.setAttribute("aria-label", "Camera presets");
  for (const preset of CAMERA_PRESETS) {
    const btn = el("button", preset.id === "storage" ? "ui-btn ui-btn-compact ui-hidden" : "ui-btn ui-btn-compact");
    btn.type = "button";
    btn.title = `Camera preset: ${preset.label}`;
    btn.setAttribute("aria-label", `Camera preset: ${preset.label}`);
    btn.setAttribute("data-camera-preset", preset.id);
    btn.append(createIcon(preset.icon), el("span", "sr-only", preset.label));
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
  autoFollowBtn.title = "Toggle automatic camera follow on active node (A)";
  autoFollowBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(autoFollowBtn, ev);
    cb.onToggleAutoFollow();
  });

  const networkOverlayBtn = el("button", "ui-btn ui-btn-compact");
  networkOverlayBtn.type = "button";
  networkOverlayBtn.title = "Toggle network cable overlay (N)";
  networkOverlayBtn.setAttribute("data-control", "network-overlay");
  networkOverlayBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(networkOverlayBtn, ev);
    handleToggleNetworkOverlay();
  });

  const captionsBtn = el("button", "ui-btn ui-btn-compact captions-btn-labelled");
  captionsBtn.type = "button";
  captionsBtn.title = "Cycle captions: Off / Compact / Full (C)";
  captionsBtn.setAttribute("data-control", "captions");
  captionsBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(captionsBtn, ev);
    handleCycleCaptionMode();
  });

  // View settings gear + popover + in-run ? help popover
  const viewSettingsWrap = el("div", "view-settings-wrap");
  const viewSettingsBtn = el("button", "ui-btn ui-btn-compact ui-btn-icon");
  viewSettingsBtn.type = "button";
  viewSettingsBtn.title = "View settings (V)";
  viewSettingsBtn.setAttribute("aria-label", "View settings");
  viewSettingsBtn.setAttribute("data-control", "view-settings");
  viewSettingsBtn.setAttribute("aria-haspopup", "dialog");
  viewSettingsBtn.setAttribute("aria-expanded", "false");
  viewSettingsBtn.append(createIcon("settings"));

  const viewSettingsPopover = el("div", "view-settings-popover ui-hidden");
  viewSettingsPopover.setAttribute("role", "dialog");
  viewSettingsPopover.setAttribute("aria-label", "View settings");

  const vsHead = el("div", "view-settings-head");
  vsHead.appendChild(el("h2", "view-settings-title", "View settings"));
  const vsCloseBtn = el("button", "ui-btn ui-btn-compact ui-btn-icon", "×");
  vsCloseBtn.type = "button";
  vsCloseBtn.setAttribute("aria-label", "Close view settings");
  vsCloseBtn.addEventListener("click", () => {
    viewSettingsOpen = false;
    syncViewSettingsPopover();
  });
  vsHead.appendChild(vsCloseBtn);
  viewSettingsPopover.appendChild(vsHead);

  const captionSettingBtns = new Map<CaptionMode, HTMLButtonElement>();
  const terminalSettingBtns = new Map<boolean, HTMLButtonElement>();
  const textSizeSettingBtns = new Map<TextSize, HTMLButtonElement>();
  const roomSettingBtns = new Map<RoomStyle, HTMLButtonElement>();

  function buildSettingGroup<T extends string | boolean>(
    label: string,
    hotkey: string,
    optionsList: readonly { value: T; label: string }[],
    map: Map<T, HTMLButtonElement>,
    onPick: (value: T) => void,
  ): HTMLElement {
    const group = el("div", "view-settings-group");
    const labelRow = el("div", "view-settings-label-row");
    labelRow.append(el("span", "view-settings-label", label), el("kbd", "ui-kbd", hotkey));
    const seg = el("div", "view-settings-segmented");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", label);
    for (const opt of optionsList) {
      const btn = el("button", "view-settings-opt", opt.label);
      btn.type = "button";
      btn.setAttribute("data-setting-value", String(opt.value));
      btn.addEventListener("click", (ev) => {
        blurOnMouseClick(btn, ev);
        onPick(opt.value);
      });
      map.set(opt.value, btn);
      seg.appendChild(btn);
    }
    group.append(labelRow, seg);
    return group;
  }

  viewSettingsPopover.append(
    buildSettingGroup(
      "Captions",
      "C",
      CAPTION_MODE_ORDER.map((m) => ({ value: m, label: CAPTION_MODE_LABELS[m] })),
      captionSettingBtns,
      (m) => setCaptionMode(m),
    ),
    buildSettingGroup(
      "Terminal / log",
      "L",
      [
        { value: false, label: "Collapsed" },
        { value: true, label: "Open" },
      ],
      terminalSettingBtns,
      (open) => setOpLogOpen(open, true),
    ),
    buildSettingGroup(
      "Text size",
      "T",
      TEXT_SIZE_ORDER.map((s) => ({ value: s, label: TEXT_SIZE_LABELS[s] })),
      textSizeSettingBtns,
      (s) => setTextSize(s),
    ),
    buildSettingGroup(
      "Room",
      "D",
      ROOM_STYLE_ORDER.map((r) => ({ value: r, label: ROOM_STYLE_LABELS[r] })),
      roomSettingBtns,
      (r) => setRoomStyle(r, true),
    ),
  );

  const vsFooter = el("div", "view-settings-footer");
  const vsShortcutsBtn = el("button", "ui-btn ui-btn-compact");
  vsShortcutsBtn.type = "button";
  vsShortcutsBtn.append(el("span", undefined, "Keyboard shortcuts"), el("kbd", "ui-kbd", "?"));
  vsShortcutsBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(vsShortcutsBtn, ev);
    viewSettingsOpen = false;
    syncViewSettingsPopover();
    helpPopoverOpen = true;
    syncHelpPopover();
  });
  vsFooter.appendChild(vsShortcutsBtn);
  viewSettingsPopover.appendChild(vsFooter);

  // In-run ? Help Popover
  const hudHelpPopover = el("div", "hud-help-popover ui-hidden");
  hudHelpPopover.setAttribute("role", "dialog");
  hudHelpPopover.setAttribute("aria-label", "Keyboard shortcuts");
  const hudHelpHead = el("div", "view-settings-head");
  hudHelpHead.appendChild(el("h2", "view-settings-title", "Keyboard shortcuts"));
  const hudHelpCloseBtn = el("button", "ui-btn ui-btn-compact ui-btn-icon", "×");
  hudHelpCloseBtn.type = "button";
  hudHelpCloseBtn.setAttribute("aria-label", "Close keyboard shortcuts");
  hudHelpCloseBtn.addEventListener("click", () => {
    helpPopoverOpen = false;
    syncHelpPopover();
  });
  hudHelpHead.appendChild(hudHelpCloseBtn);
  hudHelpPopover.appendChild(hudHelpHead);
  for (const group of SHORTCUT_GROUPS) {
    const groupBox = el("div", "hud-help-group");
    groupBox.appendChild(el("h3", "hud-help-group-title", group.heading));
    const list = el("ul", "hud-help-list");
    for (const item of group.items) {
      const li = el("li", "hud-help-item");
      li.append(el("kbd", "ui-kbd", item.key), el("span", undefined, item.description));
      list.appendChild(li);
    }
    groupBox.appendChild(list);
    hudHelpPopover.appendChild(groupBox);
  }

  viewSettingsBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(viewSettingsBtn, ev);
    helpPopoverOpen = false;
    syncHelpPopover();
    viewSettingsOpen = !viewSettingsOpen;
    syncViewSettingsPopover();
  });

  viewSettingsWrap.append(viewSettingsBtn, viewSettingsPopover, hudHelpPopover);

  const fullscreenBtn = el("button", "ui-btn ui-btn-compact ui-btn-icon");
  fullscreenBtn.type = "button";
  fullscreenBtn.title = "Toggle fullscreen (F)";
  fullscreenBtn.setAttribute("aria-label", "Toggle fullscreen");
  fullscreenBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(fullscreenBtn, ev);
    void toggleFullscreen();
  });

  viewGroup.append(
    scenarioSelect,
    el("span", "controls-divider"),
    cameraGroup,
    autoFollowBtn,
    networkOverlayBtn,
    captionsBtn,
    viewSettingsWrap,
    fullscreenBtn,
  );

  controlsRow.append(playbackGroup, timelineWrap, viewGroup);
  timelineControlsBar.append(controlsRow);
  bottomArea.append(timelineBackups, opLogPanel, timelineControlsBar);

  hudLayer.append(topBar, leftPanel, centerArea, rightPanel, captionCard, bottomArea);

  // ---------------------------------------------------------------------------
  // Helper functions (view settings, popovers, safe viewport insets)
  // ---------------------------------------------------------------------------

  function syncViewSettingsControls(): void {
    for (const [m, btn] of captionSettingBtns.entries()) {
      btn.setAttribute("aria-pressed", String(m === captionMode));
    }
    for (const [open, btn] of terminalSettingBtns.entries()) {
      btn.setAttribute("aria-pressed", String(open === opLogOpen));
    }
    for (const [s, btn] of textSizeSettingBtns.entries()) {
      btn.setAttribute("aria-pressed", String(s === textSize));
    }
    for (const [r, btn] of roomSettingBtns.entries()) {
      btn.setAttribute("aria-pressed", String(r === roomStyle));
    }
  }

  function syncViewSettingsPopover(): void {
    viewSettingsPopover.classList.toggle("ui-hidden", !viewSettingsOpen);
    viewSettingsBtn.setAttribute("aria-expanded", String(viewSettingsOpen));
    viewSettingsBtn.classList.toggle("ui-btn-active", viewSettingsOpen);
    if (viewSettingsOpen) {
      syncViewSettingsControls();
    }
  }

  function syncHelpPopover(): void {
    hudHelpPopover.classList.toggle("ui-hidden", !helpPopoverOpen);
  }

  function setCaptionMode(next: CaptionMode): void {
    captionMode = next;
    captionMoreExpanded = false;
    captionGlossaryOpen = false;
    syncCaptionGlossaryPopover();
    updateViewPreferences({ captionMode: next });
    lastPlayback = { ...lastPlayback, captionsOn: next !== "off" };
    if (cb.onSetCaptionMode) {
      cb.onSetCaptionMode(next);
    } else {
      cb.onToggleCaptions();
    }
    syncViewSettingsControls();
    if (lastSnapshot) {
      renderCaptionAndTimeline(lastSnapshot, lastPlayback);
    }
    renderPlaybackControls(lastPlayback);
    notifyLayoutChange();
  }

  function handleCycleCaptionMode(): void {
    setCaptionMode(cycleCaptionMode(captionMode));
  }

  function setTextSize(next: TextSize): void {
    textSize = next;
    applyTextSize(next);
    updateViewPreferences({ textSize: next });
    syncViewSettingsControls();
    notifyLayoutChange();
  }

  function setRoomStyle(next: RoomStyle, persist: boolean): void {
    roomStyle = next;
    if (persist) {
      updateViewPreferences({ roomStyle: next });
    }
    lastPlayback = { ...lastPlayback, roomStyle: next };
    syncViewSettingsControls();
    cb.onSetRoomStyle?.(next);
  }

  function setRoomStyleDisplay(next: RoomStyle): void {
    roomStyle = next;
    lastPlayback = { ...lastPlayback, roomStyle: next };
    syncViewSettingsControls();
  }

  function syncDecisionTerminalStack(): void {
    const hasOpenDecision = Boolean(lastSnapshot?.pendingDecision && !decisionMinimized);
    const hasOpenTerminal = opLogOpen && opLogVisible;
    const stacked = hasOpenDecision && hasOpenTerminal;
    hudLayer.classList.toggle("hud-decision-with-terminal", stacked);
    hudLayer.classList.toggle("hud-terminal-open", hasOpenTerminal);
  }

  function updateHudCssVars(): void {
    if (typeof topBar.getBoundingClientRect !== "function") return;
    const topRect = topBar.getBoundingClientRect();
    const bottomRect = bottomArea.getBoundingClientRect();
    const barRect = timelineControlsBar.getBoundingClientRect();
    if (topRect.height > 0) {
      hudLayer.style.setProperty?.("--hud-top-bar-h", `${Math.ceil(topRect.height)}px`);
    }
    if (bottomRect.height > 0) {
      hudLayer.style.setProperty?.("--hud-bottom-dock-h", `${Math.ceil(bottomRect.height)}px`);
    }
    if (barRect.height > 0) {
      hudLayer.style.setProperty?.("--hud-bottom-bar-h", `${Math.ceil(barRect.height)}px`);
    }
    if (opLogOpen && opLogVisible && typeof opLogPanel.getBoundingClientRect === "function") {
      const opRect = opLogPanel.getBoundingClientRect();
      if (opRect.height > 0) {
        hudLayer.style.setProperty?.("--hud-open-terminal-h", `${Math.ceil(opRect.height)}px`);
        if (typeof hudLayer.getBoundingClientRect === "function") {
          const hudRect = hudLayer.getBoundingClientRect();
          const fromBottom = Math.ceil(hudRect.bottom - opRect.top + 8);
          if (fromBottom > 0) {
            hudLayer.style.setProperty?.("--hud-caption-above-terminal", `${fromBottom}px`);
          }
        }
      }
    }
    if (leftPanelMode !== "collapsed" && typeof leftPanel.getBoundingClientRect === "function") {
      const lr = leftPanel.getBoundingClientRect();
      if (lr.width > 0) {
        hudLayer.style.setProperty?.("--hud-caption-left", `${Math.ceil(lr.right + 8)}px`);
      }
    } else {
      hudLayer.style.setProperty?.("--hud-caption-left", "0.45rem");
    }
  }

  function getSafeViewportInsets(): SafeViewportInsetsPx {
    if (screen !== "run" || typeof window === "undefined" || typeof topBar.getBoundingClientRect !== "function") {
      return { top: 44, right: 0, bottom: 80, left: 0 };
    }
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;
    const topRect = topBar.getBoundingClientRect();
    const bottomRect = bottomArea.getBoundingClientRect();
    const top = Math.max(0, Math.ceil(topRect.bottom + 6));

    let bottom = bottomRect.height > 0 ? Math.max(0, Math.ceil(vh - bottomRect.top + 6)) : 0;
    if (!captionCard.classList.contains("ui-hidden") && typeof captionCard.getBoundingClientRect === "function") {
      const cr = captionCard.getBoundingClientRect();
      if (cr.height > 0) {
        bottom = Math.max(bottom, Math.ceil(vh - cr.top + 6));
      }
    }

    let left = 0;
    if (leftPanelMode !== "collapsed" && typeof leftPanel.getBoundingClientRect === "function") {
      const lr = leftPanel.getBoundingClientRect();
      if (lr.width > 0) left = Math.max(0, Math.ceil(lr.right + 8));
    }

    let right = 0;
    if (rightPanelMode !== "collapsed" && typeof rightPanel.getBoundingClientRect === "function") {
      const rr = rightPanel.getBoundingClientRect();
      if (rr.width > 0) right = Math.max(0, Math.ceil(vw - rr.left + 8));
    }

    return { top, right, bottom, left };
  }

  function notifyLayoutChange(): void {
    updateHudCssVars();
    cb.onLayoutChange?.();
    if (typeof requestAnimationFrame === "function") {
      if (layoutRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(layoutRafId);
      }
      layoutRafId = requestAnimationFrame(() => {
        layoutRafId = null;
        updateHudCssVars();
        cb.onLayoutChange?.();
      });
    }
  }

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

  function syncStorageCameraButton(snapshot: ClusterSnapshot): void {
    const storageBtn = cameraButtons.get("storage");
    if (!storageBtn) return;
    const hasStorageView = Boolean(
      snapshot.storage || (snapshot.datacenter.disks && snapshot.datacenter.disks.length > 0),
    );
    storageBtn.classList.toggle("ui-hidden", !hasStorageView);
  }

  function syncNetworkOverlayButton(): void {
    networkOverlayBtn.replaceChildren(
      createIcon("network"),
      el("span", "controls-btn-collapse-label", `Network: ${networkOverlayOn ? "On" : "Off"}`),
      el("span", "sr-only", "N"),
    );
    networkOverlayBtn.classList.toggle("ui-btn-success-active", networkOverlayOn);
    networkOverlayBtn.setAttribute("aria-pressed", String(networkOverlayOn));
  }

  function setNetworkOverlay(on: boolean): void {
    networkOverlayExplicit = true;
    networkOverlayOn = Boolean(on);
    syncNetworkOverlayButton();
  }

  function handleToggleNetworkOverlay(): void {
    if (cb.onToggleNetworkOverlay) {
      cb.onToggleNetworkOverlay();
    } else {
      networkOverlayExplicit = true;
      networkOverlayOn = !networkOverlayOn;
      syncNetworkOverlayButton();
    }
  }

  function syncFullscreenButton(): void {
    const isFs = typeof document !== "undefined" && Boolean(document.fullscreenElement);
    fullscreenBtn.replaceChildren(
      createIcon(isFs ? "exit-fullscreen" : "fullscreen"),
      el("span", "sr-only", isFs ? "Exit fullscreen" : "Fullscreen"),
    );
    fullscreenBtn.classList.toggle("ui-btn-active", isFs);
    fullscreenBtn.setAttribute("aria-pressed", String(isFs));
    catalog.syncFullscreen(isFs);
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
    const opLabel = snapshot.vocabulary.operation;
    topOperationBadge.textContent = opLabel ?? "";
    topOperationBadge.classList.toggle("ui-hidden", !opLabel || Boolean(snapshot.selfHealing));

    const isSameVersion =
      normalizeVersion(snapshot.fromVersion) === normalizeVersion(snapshot.toVersion);
    const capacityActive = hasCapacityData(snapshot);
    versionValue.textContent =
      capacityActive && isSameVersion
        ? snapshot.clusterVersion
        : `${snapshot.fromVersion} → ${snapshot.toVersion}`;
    const reportedComplete =
      normalizeVersion(snapshot.clusterVersion) === normalizeVersion(snapshot.toVersion);
    const hideRedundantVersion =
      Boolean(snapshot.selfHealing) && isSameVersion && reportedComplete;
    versionMetric.classList.toggle("ui-hidden", hideRedundantVersion);
    reportedBadge.replaceChildren(
      createIcon(reportedComplete ? "check" : "info"),
      el("span", undefined, `Reported ${snapshot.clusterVersion}`),
    );
    reportedBadge.style.borderColor = reportedComplete ? STATUS_COLORS.newVersion : STATUS_COLORS.oldVersion;
    reportedBadge.style.color = reportedComplete ? STATUS_COLORS.newVersion : "#e2e8f0";

    const currentPhase = snapshot.phases.find((p) => p.id === snapshot.currentPhaseId);
    phaseValue.textContent = currentPhase?.label ?? snapshot.currentPhaseId;
    stallBadge.classList.toggle("ui-hidden", !snapshot.stalled || snapshot.finished);

    const hasCerts = Boolean(snapshot.certificates && snapshot.certificates.length > 0);
    const certFinishedWithIssues =
      hasCerts &&
      snapshot.finished &&
      (Boolean(snapshot.trustLinks?.some((l) => l.status === "broken")) ||
        Boolean(snapshot.certificates?.some((c) => c.expiresAtSimSeconds - snapshot.simSeconds <= 0)) ||
        snapshot.alerts.some((a) => a.severity === "critical"));

    if (certFinishedWithIssues) {
      finishedBadge.replaceChildren(
        createIcon("error"),
        el("span", undefined, "Completed with Issues"),
      );
      finishedBadge.style.borderColor = STATUS_COLORS.failed;
      finishedBadge.style.color = STATUS_COLORS.failed;
    } else {
      finishedBadge.replaceChildren(
        createIcon("check"),
        el("span", undefined, hasCerts ? "Scenario Complete" : opLabel ? `${opLabel} Complete` : "Completed"),
      );
      finishedBadge.style.borderColor = STATUS_COLORS.newVersion;
      finishedBadge.style.color = STATUS_COLORS.newVersion;
    }
    finishedBadge.classList.toggle("ui-hidden", !snapshot.finished);

    if (snapshot.selfHealing) {
      const sh = snapshot.selfHealing;
      const shStateColor =
        sh.state === "meltdown"
          ? STATUS_COLORS.failed
          : sh.state === "blocked"
            ? STATUS_COLORS.cordoned
            : sh.state === "repairing"
              ? STATUS_COLORS.working
              : sh.state === "scanning"
                ? "#38bdf8"
                : sh.state === "disabled"
                  ? "#94a3b8"
                  : STATUS_COLORS.newVersion;
      const shStateIcon: UiIconName =
        sh.state === "meltdown"
          ? "error"
          : sh.state === "blocked"
            ? "lock"
            : sh.state === "scanning" || sh.state === "repairing"
              ? "working"
              : sh.state === "disabled"
                ? "pause"
                : "check";
      const shStateLabel =
        sh.state === "meltdown"
          ? "MELTDOWN"
          : sh.state.charAt(0).toUpperCase() + sh.state.slice(1);
      topSelfHealBadge.classList.remove("ui-hidden");
      topSelfHealBadge.setAttribute("data-selfheal-state", sh.state);
      topSelfHealBadge.style.borderColor = shStateColor;
      topSelfHealBadge.style.color = shStateColor;
      const light = el("span", `selfheal-status-light selfheal-light-${sh.state}`);
      light.style.backgroundColor = shStateColor;
      topSelfHealBadge.replaceChildren(
        light,
        createIcon(shStateIcon),
        el("span", undefined, `${sh.name}: ${shStateLabel}`),
      );
      topSelfHealBadge.title = sh.detail
        ? `${sh.name} (${sh.enabled ? "Enabled" : "Disabled"} · ${shStateLabel}): ${sh.detail}`
        : `${sh.name} (${sh.enabled ? "Enabled" : "Disabled"} · ${shStateLabel})`;
    } else {
      topSelfHealBadge.classList.add("ui-hidden");
      if (typeof topSelfHealBadge.removeAttribute === "function") {
        topSelfHealBadge.removeAttribute("data-selfheal-state");
      }
    }

    clockValue.textContent = formatClock(snapshot.simSeconds);

    const pct = Math.round(clamp01(snapshot.overallProgress) * 100);
    progressFill.style.width = `${pct}%`;
    progressFill.style.backgroundColor = snapshot.finished
      ? certFinishedWithIssues
        ? STATUS_COLORS.failed
        : STATUS_COLORS.newVersion
      : snapshot.stalled
        ? STATUS_COLORS.cordoned
        : STATUS_COLORS.oldVersion;
    progressText.textContent = `${pct}%`;
  }

  function renderComponents(snapshot: ClusterSnapshot): void {
    const compVocabPlural = pluralize(snapshot.vocabulary.component);
    leftVocabBadge.textContent = compVocabPlural;

    const summary = summarizeControlPlane(snapshot);
    const compTargetVersion =
      snapshot.network !== undefined &&
      normalizeVersion(snapshot.clusterVersion) !== normalizeVersion(snapshot.fromVersion) &&
      normalizeVersion(snapshot.clusterVersion) !== normalizeVersion(snapshot.toVersion)
        ? snapshot.clusterVersion
        : snapshot.toVersion;
    const groups = groupComponents(
      snapshot.components,
      compTargetVersion,
      snapshot.nodes.filter(isJoinedNode),
    );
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
        nameEl.title = comp.name;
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
          const isMultiline = comp.message.includes("\n") || comp.message.includes("\t");
          const msgEl = el(
            "div",
            isMultiline ? "comp-message comp-message-multiline ui-mono" : "comp-message",
            comp.message,
          );
          row.appendChild(msgEl);
        }
        list.appendChild(row);
      }

      card.append(headerBtn, list);
      fragments.appendChild(card);
    }

    compGroupsContainer.replaceChildren(fragments);
  }

  function renderDatastore(snapshot: ClusterSnapshot): void {
    const vm = summarizeDatastore(snapshot.datastore);
    if (!vm) {
      datastoreCard.classList.add("ui-hidden");
      lastDatastoreKey = "";
      return;
    }

    datastoreCard.classList.remove("ui-hidden");
    const key = JSON.stringify([
      vm.kind,
      vm.quorum,
      vm.quorumLabel,
      vm.message ?? "",
      ...vm.members.map((m) => [m.nodeId, m.name, m.healthy, m.isLeader, m.removed]),
    ]);
    if (key === lastDatastoreKey) return;
    lastDatastoreKey = key;

    datastoreCard.classList.toggle("datastore-quorum-healthy", vm.quorum === "healthy");
    datastoreCard.classList.toggle("datastore-quorum-no-tolerance", vm.quorum === "no-tolerance");
    datastoreCard.classList.toggle("datastore-quorum-lost", vm.quorum === "lost");

    const header = el("div", "datastore-header");
    const titleWrap = el("div", "datastore-title-wrap");
    titleWrap.append(
      createIcon("database"),
      el("span", "datastore-kind", vm.kind),
      el("span", "datastore-subtitle", "Quorum"),
    );
    const quorumBadge = makeBadge(vm.quorumIcon, vm.quorumLabel, vm.quorumColor, "datastore-quorum-badge");
    quorumBadge.title = `${vm.kind}: ${vm.quorumLabel}`;
    header.append(titleWrap, quorumBadge);

    // Visual segmented quorum meter (one bar segment per member)
    const meter = el("div", "datastore-meter");
    meter.setAttribute("role", "meter");
    meter.setAttribute("aria-label", `${vm.kind} quorum: ${vm.quorumLabel}`);
    meter.setAttribute("aria-valuemin", "0");
    meter.setAttribute("aria-valuemax", String(Math.max(1, vm.activeCount || vm.totalCount)));
    meter.setAttribute("aria-valuenow", String(vm.healthyCount));
    for (const member of vm.members) {
      const seg = el("span", `datastore-meter-seg datastore-meter-seg-${member.statusKey}`);
      seg.title = `${member.name} (${member.nodeId}): ${member.statusLabel}${member.isLeader ? " · Leader" : ""}`;
      meter.appendChild(seg);
    }

    const fragments = document.createDocumentFragment();
    fragments.append(header, meter);

    if (vm.message) {
      const msg = el("div", "datastore-message", vm.message);
      msg.setAttribute("role", "status");
      fragments.appendChild(msg);
    }

    const membersList = el("div", "datastore-members-list");
    for (const member of vm.members) {
      const row = el("div", `datastore-member-row datastore-member-${member.statusKey}`);
      row.setAttribute("data-node-id", member.nodeId);

      const identity = el("div", "datastore-member-identity");
      const statusIconWrap = el("span", "datastore-member-icon");
      statusIconWrap.style.color = member.statusColor;
      statusIconWrap.appendChild(createIcon(member.statusIcon));

      const nameEl = el("span", "datastore-member-name ui-mono", member.name);
      nameEl.title = `${member.name} (${member.nodeId})`;
      identity.append(statusIconWrap, nameEl);

      if (member.nodeId !== member.name) {
        const nodeTag = el("span", "datastore-member-node ui-mono", member.nodeId);
        nodeTag.title = `Node ${member.nodeId}`;
        identity.appendChild(nodeTag);
      }

      const badges = el("div", "datastore-member-badges");
      if (member.isLeader) {
        badges.appendChild(makeBadge("crown", "Leader", "#facc15", "datastore-leader-badge"));
      }
      badges.appendChild(
        makeBadge(member.statusIcon, member.statusLabel, member.statusColor, "datastore-status-badge"),
      );

      row.append(identity, badges);
      membersList.appendChild(row);
    }

    fragments.appendChild(membersList);
    datastoreCard.replaceChildren(fragments);
  }

  function renderNetworkPanel(snapshot: ClusterSnapshot): void {
    const hasCerts = Boolean(snapshot.certificates && snapshot.certificates.length > 0);
    const vm = hasCerts ? null : summarizeNetwork(snapshot);
    if (!vm) {
      hudLayer.classList.remove("hud-has-network");
      leftPanel.classList.remove("hud-panel-network");
      networkPanelWrap.classList.add("ui-hidden");
      leftNetBadge.classList.add("ui-hidden");
      lastNetworkKey = "";
      return;
    }

    hudLayer.classList.add("hud-has-network");
    leftPanel.classList.add("hud-panel-network");
    networkPanelWrap.classList.remove("ui-hidden");
    leftNetBadge.classList.remove("ui-hidden");
    leftSubHeader.classList.add("ui-hidden");
    cpSummaryBox.classList.add("ui-hidden");
    leftTitle.textContent = "Network";
    leftExpandBtn.title = "Expand or compact network panel ([)";
    leftCollapseBtn.title = "Collapse or restore network panel";

    const key = JSON.stringify([
      cwCollapsed,
      netDevicesCollapsed,
      netBondsCollapsed,
      vm.overallLabel,
      vm.zoneModeNotice?.text ?? "",
      vm.zoneModeNotice?.isFullDisruption ?? false,
      ...vm.statusNotices.map((n) => [n.componentName, n.text, n.tone]),
      ...vm.vips.map((v) => [v.id, v.name, v.holderNodeName ?? "", v.statusTone, v.statusLabel]),
      vm.changeWindow
        ? [
            vm.changeWindow.completedCount,
            vm.changeWindow.totalSteps,
            ...vm.changeWindow.steps.map((s) => [
              s.id,
              s.label,
              s.statusText,
              s.statusTone,
              s.isCurrent,
              s.version,
            ]),
          ]
        : null,
      ...vm.devices.map((d) => [
        d.id,
        d.name,
        d.kindLabel,
        d.statusLabel,
        d.firmware,
        d.isTargetFirmware,
        d.activity ?? "",
      ]),
      ...vm.bonds.map((b) => [
        b.serverId,
        b.nodeName,
        b.bondName,
        b.status,
        b.activeInterface,
        b.hasFlapping,
        ...b.members.map((m) => [m.linkId, m.interfaceName, m.statusText, m.active, m.flapping, m.failureCount ?? 0]),
      ]),
    ]);
    if (key === lastNetworkKey) return;
    lastNetworkKey = key;

    leftNetBadge.replaceChildren(
      createIcon(vm.overallIcon),
      el("span", undefined, vm.overallLabel),
    );
    leftNetBadge.style.borderColor = vm.overallColor;
    leftNetBadge.style.color = vm.overallColor;

    const fragments = document.createDocumentFragment();

    // 1. Zone-mode evictions-paused banner (PartialDisruption / FullDisruption)
    if (vm.zoneModeNotice) {
      const banner = el(
        "div",
        `network-zone-banner${vm.zoneModeNotice.isFullDisruption ? " network-zone-banner-full" : ""}`,
      );
      banner.setAttribute("role", "status");
      banner.append(
        createIcon(vm.zoneModeNotice.isFullDisruption ? "error" : "warning"),
        el("span", "network-zone-banner-text", vm.zoneModeNotice.text),
      );
      fragments.appendChild(banner);
    }

    // 2. Active component status notices (latency profiles, API/etcd status, etc.)
    if (vm.statusNotices.length > 0) {
      const noticesWrap = el("div", "network-notices");
      for (const notice of vm.statusNotices) {
        const card = el("div", `network-notice-card network-notice-${notice.tone}`);
        card.style.borderLeftColor = notice.color;
        const head = el("div", "network-notice-head");
        const iconSpan = el("span", "network-notice-icon");
        iconSpan.style.color = notice.color;
        iconSpan.appendChild(createIcon(notice.icon));
        head.append(iconSpan, el("span", "network-notice-comp ui-mono", notice.componentName));
        card.append(head, el("div", "network-notice-text", notice.text));
        noticesWrap.appendChild(card);
      }
      fragments.appendChild(noticesWrap);
    }

    // 3. Virtual IPs (API VIP -> node, Ingress VIP -> node / offline)
    if (vm.vips.length > 0) {
      const vipsCard = el("section", "network-vips-card");
      vipsCard.setAttribute("aria-label", "Virtual IPs");
      const vipsHead = el("div", "network-sub-header");
      vipsHead.append(el("span", "network-sub-title", "Virtual IPs"));
      const vipsList = el("div", "network-vips-list");

      for (const vip of vm.vips) {
        const row = el("div", `network-vip-row network-vip-${vip.statusTone}`);
        row.setAttribute("data-vip-id", vip.id);
        const nameEl = el("span", "network-vip-name", vip.name);
        const targetWrap = el("span", "network-vip-target ui-mono");
        if (vip.holderNodeName) {
          targetWrap.append(
            el("span", "network-vip-arrow", "→"),
            el("span", "network-vip-holder", vip.holderNodeName),
          );
        } else {
          targetWrap.append(el("span", "network-vip-offline", "Unassigned"));
        }
        const statusPill = makeBadge(vip.statusIcon, vip.statusLabel, vip.statusColor, "network-vip-badge");
        row.append(nameEl, targetWrap, statusPill);
        vipsList.appendChild(row);
      }

      vipsCard.append(vipsHead, vipsList);
      fragments.appendChild(vipsCard);
    }

    // 4. Change Window list (steps, status, current step)
    if (vm.changeWindow) {
      const cw = vm.changeWindow;
      const cwSection = el("section", "net-section cw-section");
      cwSection.setAttribute("aria-label", "Change Window");

      const cwHeaderBtn = el("button", "comp-group-header net-section-header");
      cwHeaderBtn.type = "button";
      cwHeaderBtn.setAttribute("aria-expanded", String(!cwCollapsed));
      const cwLeft = el("span", "hud-panel-title-group");
      cwLeft.append(
        createIcon(cwCollapsed ? "chevron-right" : "chevron-down"),
        createIcon("clock"),
        el("span", undefined, "Change Window"),
      );
      const cwRight = el("span", "net-header-pills");
      cwRight.appendChild(
        el("span", "ui-badge ui-mono", `${cw.completedCount}/${cw.totalSteps}`),
      );
      if (cw.hasFailed) {
        cwRight.appendChild(makeBadge("error", "Fault", STATUS_COLORS.failed, "net-stat-pill"));
      } else if (cw.hasWarning) {
        cwRight.appendChild(makeBadge("warning", "Risk", STATUS_COLORS.cordoned, "net-stat-pill"));
      }
      cwHeaderBtn.append(cwLeft, cwRight);
      cwHeaderBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(cwHeaderBtn, ev);
        cwCollapsed = !cwCollapsed;
        lastNetworkKey = "";
        if (lastSnapshot) renderNetworkPanel(lastSnapshot);
      });
      cwSection.appendChild(cwHeaderBtn);

      if (!cwCollapsed) {
        const stepsList = el("div", "cw-steps-list");
        for (const step of cw.steps) {
          const item = el(
            "div",
            `cw-step-row cw-step-${step.statusTone}${step.isCurrent ? " cw-step-current" : ""}`,
          );
          item.setAttribute("data-cw-step-id", step.id);
          item.setAttribute("data-cw-current", String(step.isCurrent));

          const leftCol = el("div", "cw-step-left");
          leftCol.append(
            el("span", "cw-step-num ui-mono", String(step.index)),
            el("span", "cw-step-label ui-mono", step.label),
          );
          if (step.isCurrent) {
            leftCol.appendChild(el("span", "cw-current-pill ui-mono", "CURRENT"));
          }

          const rightCol = el("div", "cw-step-right");
          const statusBadge = makeBadge(step.statusIcon, step.statusText, step.statusColor, "cw-status-badge");
          rightCol.append(statusBadge);

          item.append(leftCol, rightCol);
          stepsList.appendChild(item);
        }
        cwSection.appendChild(stepsList);
      }

      fragments.appendChild(cwSection);
    }

    // 5. Devices table (NAME, KIND, STATUS, VERSION)
    if (vm.devices.length > 0) {
      const devSection = el("section", "net-section net-devices-section");
      devSection.setAttribute("aria-label", "Network Devices");

      const devHeaderBtn = el("button", "comp-group-header net-section-header");
      devHeaderBtn.type = "button";
      devHeaderBtn.setAttribute("aria-expanded", String(!netDevicesCollapsed));
      const devLeft = el("span", "hud-panel-title-group");
      devLeft.append(
        createIcon(netDevicesCollapsed ? "chevron-right" : "chevron-down"),
        createIcon("network"),
        el("span", undefined, `Devices (${vm.totalDevices})`),
      );
      const devRight = el("span", "net-header-pills");
      if (vm.downDevices > 0) {
        devRight.appendChild(makeBadge("error", `${vm.downDevices} down`, STATUS_COLORS.failed, "net-stat-pill"));
      }
      if (vm.rebootingDevices > 0) {
        devRight.appendChild(makeBadge("power", `${vm.rebootingDevices} reload`, STATUS_COLORS.cordoned, "net-stat-pill"));
      }
      if (vm.upgradingDevices > 0) {
        devRight.appendChild(makeBadge("working", `${vm.upgradingDevices} upg`, STATUS_COLORS.working, "net-stat-pill"));
      }
      if (vm.downDevices === 0 && vm.rebootingDevices === 0 && vm.upgradingDevices === 0) {
        devRight.appendChild(makeBadge("check", "All up", STATUS_COLORS.newVersion, "net-stat-pill"));
      }
      devHeaderBtn.append(devLeft, devRight);
      devHeaderBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(devHeaderBtn, ev);
        netDevicesCollapsed = !netDevicesCollapsed;
        lastNetworkKey = "";
        if (lastSnapshot) renderNetworkPanel(lastSnapshot);
      });
      devSection.appendChild(devHeaderBtn);

      if (!netDevicesCollapsed) {
        const tableWrap = el("div", "net-table-wrap");
        const table = el("table", "net-table net-devices-table");
        const thead = el("thead");
        const hr = el("tr");
        for (const col of ["NAME", "KIND", "STATUS", "VERSION"]) {
          hr.appendChild(el("th", undefined, col));
        }
        thead.appendChild(hr);

        const tbody = el("tbody");
        for (const dev of vm.devices) {
          const tr = el("tr", `net-dev-row net-dev-${dev.status}`);
          tr.setAttribute("data-device-id", dev.id);
          tr.setAttribute("data-device-status", dev.status);
          if (dev.model) {
            tr.title = `${dev.name} — ${dev.model}`;
          }

          const nameTd = el("td", "net-cell-name ui-mono", dev.name);
          const kindTd = el("td", "net-cell-kind", dev.kindLabel);

          const statusTd = el("td", "net-cell-status");
          const statusWrap = el("div", "net-status-wrap");
          const pill = el("span", "net-status-pill");
          pill.style.color = dev.statusColor;
          pill.style.borderColor = dev.statusColor;
          pill.append(createIcon(dev.statusIcon), el("span", undefined, dev.statusLabel));
          statusWrap.appendChild(pill);
          if (dev.activity && dev.status !== "up") {
            statusWrap.appendChild(el("div", "net-status-sub", dev.activity));
          }
          statusTd.appendChild(statusWrap);

          const verTd = el("td", "net-cell-version ui-mono", dev.firmware);
          if (dev.isTargetFirmware) {
            verTd.style.color = STATUS_COLORS.newVersion;
          }

          tr.append(nameTd, kindTd, statusTd, verTd);
          tbody.appendChild(tr);
        }

        table.append(thead, tbody);
        tableWrap.appendChild(table);
        devSection.appendChild(tableWrap);
      }

      fragments.appendChild(devSection);
    }

    // 6. Bonds per node table (NODE, BOND, ACTIVE, MEMBERS)
    if (vm.bonds.length > 0) {
      const bondSection = el("section", "net-section net-bonds-section");
      bondSection.setAttribute("aria-label", "Node Bonds");

      const bondHeaderBtn = el("button", "comp-group-header net-section-header");
      bondHeaderBtn.type = "button";
      bondHeaderBtn.setAttribute("aria-expanded", String(!netBondsCollapsed));
      const bondLeft = el("span", "hud-panel-title-group");
      bondLeft.append(
        createIcon(netBondsCollapsed ? "chevron-right" : "chevron-down"),
        createIcon(vm.downBonds > 0 ? "unlink" : "link"),
        el("span", undefined, `Bonds (${vm.totalBonds})`),
      );
      const bondRight = el("span", "net-header-pills");
      if (vm.downBonds > 0) {
        bondRight.appendChild(makeBadge("error", `${vm.downBonds} down`, STATUS_COLORS.failed, "net-stat-pill"));
      }
      if (vm.degradedBonds > 0) {
        bondRight.appendChild(makeBadge("warning", `${vm.degradedBonds} degraded`, STATUS_COLORS.cordoned, "net-stat-pill"));
      }
      if (vm.flappingBonds > 0) {
        bondRight.appendChild(makeBadge("warning", `${vm.flappingBonds} flapping`, STATUS_COLORS.cordoned, "net-stat-pill"));
      }
      if (vm.downBonds === 0 && vm.degradedBonds === 0 && vm.flappingBonds === 0) {
        bondRight.appendChild(makeBadge("check", "All up", STATUS_COLORS.newVersion, "net-stat-pill"));
      }
      bondHeaderBtn.append(bondLeft, bondRight);
      bondHeaderBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(bondHeaderBtn, ev);
        netBondsCollapsed = !netBondsCollapsed;
        lastNetworkKey = "";
        if (lastSnapshot) renderNetworkPanel(lastSnapshot);
      });
      bondSection.appendChild(bondHeaderBtn);

      if (!netBondsCollapsed) {
        const tableWrap = el("div", "net-table-wrap");
        const table = el("table", "net-table net-bonds-table");
        const thead = el("thead");
        const hr = el("tr");
        for (const col of ["NODE", "BOND", "ACTIVE", "MEMBERS"]) {
          hr.appendChild(el("th", undefined, col));
        }
        thead.appendChild(hr);

        const tbody = el("tbody");
        for (const bond of vm.bonds) {
          const tr = el(
            "tr",
            `net-bond-row net-bond-${bond.status}${bond.hasFlapping ? " net-bond-flapping" : ""}`,
          );
          tr.setAttribute("data-bond-node", bond.nodeName);
          tr.setAttribute("data-bond-status", bond.status);
          tr.title = `${bond.nodeName} ${bond.bondName} (${bond.mode}): ${bond.statusLabel}`;

          const nodeTd = el("td", "net-cell-name ui-mono", bond.nodeName);

          const bondTd = el("td", "net-cell-bond ui-mono");
          bondTd.appendChild(el("span", undefined, bond.bondName));
          if (bond.status !== "up" || bond.hasFlapping) {
            const stateTag = el("div", "net-bond-state-tag");
            stateTag.style.color = bond.statusColor;
            stateTag.append(createIcon(bond.statusIcon), el("span", undefined, bond.statusLabel));
            bondTd.appendChild(stateTag);
          }

          const activeTd = el(
            "td",
            `net-cell-active ui-mono${bond.activeInterface === "None" ? " net-active-none" : ""}`,
            bond.activeInterface,
          );

          const membersTd = el("td", "net-cell-members");
          const membersWrap = el("div", "bond-members-list ui-mono");
          for (const m of bond.members) {
            const mPill = el(
              "span",
              `bond-member-pill bond-member-${m.status}${m.active ? " bond-member-active" : ""}${m.flapping ? " bond-member-flapping" : ""}`,
            );
            const mIcon: UiIconName =
              m.status === "down" ? "error" : m.flapping ? "warning" : "check";
            mPill.title = [
              `${m.interfaceName}${m.peerName ? ` → ${m.peerName}` : ""}: ${m.statusText}`,
              m.active ? "active" : "standby",
              m.failureCount !== undefined ? `failures: ${m.failureCount}` : "",
            ]
              .filter(Boolean)
              .join(" · ");
            mPill.append(
              createIcon(mIcon),
              el("span", undefined, `${m.interfaceName} ${m.statusText}`),
            );
            membersWrap.appendChild(mPill);
          }
          membersTd.appendChild(membersWrap);

          tr.append(nodeTd, bondTd, activeTd, membersTd);
          tbody.appendChild(tr);
        }

        table.append(thead, tbody);
        tableWrap.appendChild(table);
        bondSection.appendChild(tableWrap);
      }

      fragments.appendChild(bondSection);
    }

    networkPanelWrap.replaceChildren(fragments);
  }

  function renderStoragePanel(snapshot: ClusterSnapshot): void {
    const hasCerts = Boolean(snapshot.certificates && snapshot.certificates.length > 0);
    const vm = hasCerts ? null : summarizeStorage(snapshot);
    if (!vm) {
      hudLayer.classList.remove("hud-has-storage");
      leftPanel.classList.remove("hud-panel-storage");
      storagePanelWrap.classList.add("ui-hidden");
      leftStorageBadge.classList.add("ui-hidden");
      lastStorageKey = "";
      return;
    }

    hudLayer.classList.add("hud-has-storage");
    leftPanel.classList.add("hud-panel-storage");
    storagePanelWrap.classList.remove("ui-hidden");
    leftStorageBadge.classList.remove("ui-hidden");

    if (!snapshot.network) {
      leftSubHeader.classList.add("ui-hidden");
      cpSummaryBox.classList.add("ui-hidden");
      const hasClusterComponents =
        groupComponents(snapshot.components, snapshot.toVersion, snapshot.nodes.filter(isJoinedNode)).length > 0;
      compGroupsContainer.classList.toggle("ui-hidden", !hasClusterComponents);
      leftTitle.textContent = "Storage";
      leftExpandBtn.title = "Expand or compact storage panel ([)";
      leftCollapseBtn.title = "Collapse or restore storage panel";
    }

    const key = buildStoragePanelMemoKey(vm, storagePanelState);
    if (key === lastStorageKey) return;
    lastStorageKey = key;

    leftStorageBadge.replaceChildren(
      createIcon(vm.healthIcon),
      el("span", undefined, vm.health),
    );
    leftStorageBadge.style.borderColor = vm.healthColor;
    leftStorageBadge.style.color = vm.healthColor;

    const fragments = buildStoragePanelContent(vm, storagePanelState, {
      onToggleOsds: () => {
        storagePanelState.osdsCollapsed = !storagePanelState.osdsCollapsed;
        lastStorageKey = "";
        if (lastSnapshot) renderStoragePanel(lastSnapshot);
      },
      onToggleCheckDetail: (code) => {
        if (storagePanelState.toggledChecks.has(code)) {
          storagePanelState.toggledChecks.delete(code);
        } else {
          storagePanelState.toggledChecks.add(code);
        }
        lastStorageKey = "";
        if (lastSnapshot) renderStoragePanel(lastSnapshot);
      },
    });
    storagePanelWrap.replaceChildren(fragments);
  }

  function renderSelfHealPanel(snapshot: ClusterSnapshot): void {
    const hasCerts = Boolean(snapshot.certificates && snapshot.certificates.length > 0);
    const hasHigherPriorityLeftPanel = hasCerts || snapshot.network !== undefined || snapshot.storage !== undefined;
    const vm = hasHigherPriorityLeftPanel ? null : summarizeSelfHealing(snapshot);
    if (!vm) {
      hudLayer.classList.remove("hud-has-selfheal");
      leftPanel.classList.remove("hud-panel-selfheal");
      selfHealPanelWrap.classList.add("ui-hidden");
      leftSelfHealBadge.classList.add("ui-hidden");
      healthHeadingText.textContent = "Update Health";
      lastSelfHealKey = "";
      lastSelfHealSecond = -1;
      return;
    }

    hudLayer.classList.add("hud-has-selfheal");
    leftPanel.classList.add("hud-panel-selfheal");
    selfHealPanelWrap.classList.remove("ui-hidden");
    leftSelfHealBadge.classList.remove("ui-hidden");

    leftSubHeader.classList.add("ui-hidden");
    cpSummaryBox.classList.add("ui-hidden");
    const hasClusterComponents =
      groupComponents(snapshot.components, snapshot.toVersion, snapshot.nodes.filter(isJoinedNode)).length > 0;
    compGroupsContainer.classList.toggle("ui-hidden", !hasClusterComponents);
    leftTitle.textContent = vm.panelTitle;
    leftExpandBtn.title = "Expand or compact self-healing panel ([)";
    leftCollapseBtn.title = "Collapse or restore self-healing panel";
    healthHeadingText.textContent = "Health & Alerts";

    const secondBucket = Math.floor(snapshot.simSeconds);
    const key = buildSelfHealPanelMemoKey(vm, selfHealPanelState);
    if (key === lastSelfHealKey && (vm.alerts.length === 0 || secondBucket === lastSelfHealSecond)) {
      return;
    }
    lastSelfHealKey = key;
    lastSelfHealSecond = secondBucket;

    leftSelfHealBadge.replaceChildren(
      createIcon(vm.overallIcon),
      el("span", undefined, vm.overallLabel),
    );
    leftSelfHealBadge.style.borderColor = vm.overallColor;
    leftSelfHealBadge.style.color = vm.overallColor;

    const fragments = buildSelfHealPanelContent(vm, selfHealPanelState, {
      onToggleWorkers: () => {
        selfHealPanelState.workersCollapsed = !selfHealPanelState.workersCollapsed;
        lastSelfHealKey = "";
        if (lastSnapshot) renderSelfHealPanel(lastSnapshot);
      },
      onToggleHosts: () => {
        selfHealPanelState.hostsCollapsed = !selfHealPanelState.hostsCollapsed;
        lastSelfHealKey = "";
        if (lastSnapshot) renderSelfHealPanel(lastSnapshot);
      },
      onToggleAlerts: () => {
        selfHealPanelState.alertsCollapsed = !selfHealPanelState.alertsCollapsed;
        lastSelfHealKey = "";
        if (lastSnapshot) renderSelfHealPanel(lastSnapshot);
      },
    });
    selfHealPanelWrap.replaceChildren(fragments);
  }

  function renderCapacityPanel(snapshot: ClusterSnapshot): void {
    const hasCerts = Boolean(snapshot.certificates && snapshot.certificates.length > 0);
    const hasHigherPriorityLeftPanel =
      hasCerts ||
      snapshot.network !== undefined ||
      snapshot.storage !== undefined ||
      snapshot.selfHealing !== undefined ||
      Boolean(snapshot.hostStates && snapshot.hostStates.length > 0);
    const vm = hasHigherPriorityLeftPanel ? null : summarizeCapacity(snapshot);
    if (!vm) {
      hudLayer.classList.remove("hud-has-capacity");
      leftPanel.classList.remove("hud-panel-capacity");
      capacityPanelWrap.classList.add("ui-hidden");
      leftCapacityBadge.classList.add("ui-hidden");
      lastCapacityKey = "";
      lastCapacitySecond = -1;
      return;
    }

    hudLayer.classList.add("hud-has-capacity");
    leftPanel.classList.add("hud-panel-capacity");
    capacityPanelWrap.classList.remove("ui-hidden");
    leftCapacityBadge.classList.remove("ui-hidden");

    leftSubHeader.classList.add("ui-hidden");
    cpSummaryBox.classList.add("ui-hidden");
    const hasClusterComponents =
      groupComponents(snapshot.components, snapshot.toVersion, snapshot.nodes.filter(isJoinedNode)).length > 0;
    compGroupsContainer.classList.toggle("ui-hidden", !hasClusterComponents);
    leftTitle.textContent = "Capacity";
    leftExpandBtn.title = "Expand or compact capacity panel ([)";
    leftCollapseBtn.title = "Collapse or restore capacity panel";
    healthHeadingText.textContent = "Health & Alerts";

    const secondBucket = Math.floor(snapshot.simSeconds);
    const key = buildCapacityPanelMemoKey(vm, capacityPanelState);
    const hasLiveTimers = vm.joinTokens.some((t) => !t.expired && !t.forever) || vm.failedPods.length > 0;
    if (key === lastCapacityKey && (!hasLiveTimers || secondBucket === lastCapacitySecond)) {
      return;
    }
    lastCapacityKey = key;
    lastCapacitySecond = secondBucket;

    leftCapacityBadge.replaceChildren(
      createIcon(vm.overallIcon),
      el("span", undefined, vm.overallLabel),
    );
    leftCapacityBadge.style.borderColor = vm.overallColor;
    leftCapacityBadge.style.color = vm.overallColor;

    const fragments = buildCapacityPanelContent(vm, capacityPanelState, {
      onToggleSection: (section) => {
        capacityPanelState[section] = !capacityPanelState[section];
        lastCapacityKey = "";
        if (lastSnapshot) renderCapacityPanel(lastSnapshot);
      },
    });
    capacityPanelWrap.replaceChildren(fragments);
  }

  function renderVirtualMachines(snapshot: ClusterSnapshot): void {
    const vm = summarizeVirtualMachines(snapshot);
    const hasCerts = Boolean(snapshot.certificates && snapshot.certificates.length > 0);
    if (!vm || hasCerts) {
      hudLayer.classList.remove("hud-has-virt");
      leftPanel.classList.remove("hud-panel-virt");
      vmsSection.classList.add("ui-hidden");
      lastVmsKey = "";
      return;
    }

    hudLayer.classList.add("hud-has-virt");
    leftPanel.classList.add("hud-panel-virt");
    vmsSection.classList.remove("ui-hidden");

    // Reset filter to "all" if the currently chosen filtered bucket becomes empty
    if (
      (vmFilter === "migrating" && vm.migratingCount === 0) ||
      (vmFilter === "not-migratable" && vm.notMigratableCount === 0) ||
      (vmFilter === "outdated" && vm.outdatedCount === 0)
    ) {
      vmFilter = "all";
    }

    const key = JSON.stringify([
      vmsCollapsed,
      vmFilter,
      vm.totalCount,
      vm.runningCount,
      vm.migratingCount,
      vm.stoppedCount,
      vm.startingCount,
      vm.notMigratableCount,
      vm.blockingCount,
      vm.outdatedCount,
      vm.totalMemoryGiB,
      ...vm.rows.map((r) => [
        r.workloadId,
        r.name,
        r.nodeName,
        r.targetNodeName ?? "",
        r.status,
        r.liveMigratable,
        r.notMigratableReason ?? "",
        r.notMigratableMessage ?? "",
        r.evictionStrategy,
        r.isBlockingDrain,
        r.runStrategy ?? "",
        r.launcherOutdated,
        r.guestOs ?? "",
        r.memoryGiB ?? -1,
        r.storageAccessMode ?? "",
        r.migrationsLast24h ?? -1,
        r.activeMigrationPhase ?? "",
        r.activeMigrationProgressPct ?? -1,
      ]),
    ]);
    if (key === lastVmsKey) return;
    lastVmsKey = key;

    const fragments = document.createDocumentFragment();

    // Collapsible header button
    const headerBtn = el("button", "comp-group-header vm-section-header");
    headerBtn.type = "button";
    headerBtn.setAttribute("aria-expanded", String(!vmsCollapsed));
    const headerLeft = el("span", "hud-panel-title-group");
    headerLeft.append(
      createIcon(vmsCollapsed ? "chevron-right" : "chevron-down"),
      createIcon("vm"),
      el("span", undefined, `Virtual Machines (${vm.totalCount})`),
    );
    const headerRight = el("span", "vm-header-pills");
    if (vm.totalMemoryGiB > 0) {
      headerRight.appendChild(el("span", "ui-badge ui-mono vm-header-mem", `${vm.totalMemoryGiB} GiB`));
    }
    if (vm.migratingCount > 0) {
      headerRight.appendChild(makeBadge("migrate", `${vm.migratingCount}`, "#38bdf8", "vm-header-stat"));
    }
    if (vm.notMigratableCount > 0) {
      headerRight.appendChild(
        makeBadge("lock", `${vm.notMigratableCount}`, STATUS_COLORS.failed, "vm-header-stat"),
      );
    }
    if (vm.outdatedCount > 0) {
      headerRight.appendChild(
        makeBadge("warning", `${vm.outdatedCount}`, STATUS_COLORS.working, "vm-header-stat"),
      );
    }
    headerBtn.append(headerLeft, headerRight);
    headerBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(headerBtn, ev);
      vmsCollapsed = !vmsCollapsed;
      lastVmsKey = "";
      if (lastSnapshot) renderVirtualMachines(lastSnapshot);
    });
    fragments.appendChild(headerBtn);

    if (!vmsCollapsed) {
      const bodyWrap = el("div", "vm-section-body");

      // Summary / filter strip
      const filtersBar = el("div", "vm-filter-bar");
      const filterDefs: { id: typeof vmFilter; label: string; count: number; color?: string }[] = [
        { id: "all", label: "All", count: vm.totalCount },
      ];
      if (vm.migratingCount > 0) {
        filterDefs.push({ id: "migrating", label: "Migrating", count: vm.migratingCount, color: "#38bdf8" });
      }
      if (vm.notMigratableCount > 0) {
        filterDefs.push({
          id: "not-migratable",
          label: "Not Migratable",
          count: vm.notMigratableCount,
          color: STATUS_COLORS.failed,
        });
      }
      if (vm.outdatedCount > 0) {
        filterDefs.push({
          id: "outdated",
          label: "Outdated",
          count: vm.outdatedCount,
          color: STATUS_COLORS.working,
        });
      }
      if (filterDefs.length > 1) {
        for (const f of filterDefs) {
          const isActive = vmFilter === f.id;
          const btn = el(
            "button",
            `vm-filter-chip ui-mono${isActive ? " vm-filter-chip-active" : ""}`,
            `${f.label} (${f.count})`,
          );
          btn.type = "button";
          btn.setAttribute("aria-pressed", String(isActive));
          btn.setAttribute("data-vm-filter", f.id);
          if (f.color && !isActive) {
            btn.style.borderColor = f.color;
            btn.style.color = f.color;
          }
          btn.addEventListener("click", (ev) => {
            blurOnMouseClick(btn, ev);
            vmFilter = f.id;
            lastVmsKey = "";
            if (lastSnapshot) renderVirtualMachines(lastSnapshot);
          });
          filtersBar.appendChild(btn);
        }
        bodyWrap.appendChild(filtersBar);
      }

      const visibleRows = vm.rows.filter((r) => {
        if (vmFilter === "migrating") return r.statusTone === "migrating";
        if (vmFilter === "not-migratable") return !r.liveMigratable;
        if (vmFilter === "outdated") return r.launcherOutdated;
        return true;
      });

      const tableWrap = el("div", "vm-table-wrap");
      const table = el("table", "vm-table");
      const thead = el("thead");
      const headRow = el("tr");
      for (const col of ["NAME", "NODE", "STATUS", "LIVE-MIGRATABLE", "EVICTION", "OUTDATED"]) {
        headRow.appendChild(el("th", undefined, col));
      }
      thead.appendChild(headRow);

      const tbody = el("tbody");
      for (const row of visibleRows) {
        const rowClasses = ["vm-row"];
        if (row.isBlockingDrain) rowClasses.push("vm-row-blocking");
        else if (row.statusTone === "migrating") rowClasses.push("vm-row-migrating");
        else if (!row.liveMigratable) rowClasses.push("vm-row-nonmigratable");
        if (row.launcherOutdated) rowClasses.push("vm-row-outdated");

        const tr = el("tr", rowClasses.join(" "));
        tr.setAttribute("data-vm-id", row.workloadId);
        if (row.notMigratableTooltip) {
          tr.title = row.notMigratableTooltip;
        }

        // NAME + OS / memory / storage access mode / 24h migrations sub-line
        const nameTd = el("td", "vm-cell-name");
        const nameHead = el("div", "vm-name-head");
        const swatch = el("span", "workload-swatch");
        swatch.style.backgroundColor = row.color;
        const nameText = el("span", "vm-name-text ui-mono", row.name);
        nameText.title = row.name;
        nameHead.append(swatch, nameText);
        nameTd.appendChild(nameHead);

        const metaParts: HTMLElement[] = [];
        if (row.guestOs) {
          metaParts.push(el("span", "vm-meta-item", row.guestOs));
        }
        if (row.memoryText) {
          metaParts.push(el("span", "vm-meta-item ui-mono", row.memoryText));
        }
        if (row.storageAccessMode) {
          const isRwo = row.storageAccessMode === "ReadWriteOnce";
          const storageEl = el(
            "span",
            `vm-storage-tag ui-mono${isRwo ? " vm-storage-rwo" : " vm-storage-rwx"}`,
            row.storageAccessMode,
          );
          storageEl.title = isRwo
            ? "ReadWriteOnce (RWO) disk — cannot live-migrate"
            : "ReadWriteMany (RWX) shared disk — live-migratable";
          metaParts.push(storageEl);
        }
        if (row.migrationsLast24h !== undefined && row.migrationsLast24h > 0) {
          const migEl = el(
            "span",
            `vm-meta-item ui-mono${row.excessiveMigrations ? " vm-mig-excessive" : ""}`,
            `${row.migrationsLast24h}×/24h`,
          );
          migEl.title = `${row.migrationsLast24h} completed live migration${row.migrationsLast24h === 1 ? "" : "s"} in the last 24h`;
          metaParts.push(migEl);
        }
        if (metaParts.length > 0) {
          const metaRow = el("div", "vm-meta-line");
          for (const part of metaParts) {
            metaRow.appendChild(part);
          }
          nameTd.appendChild(metaRow);
        }

        // NODE (+ active target node when migrating)
        const nodeTd = el("td", "vm-cell-node ui-mono");
        const nodeMain = el("div", "vm-node-current", row.nodeName);
        nodeTd.appendChild(nodeMain);
        if (row.targetNodeName) {
          const targetEl = el("div", "vm-node-target", `→ ${row.targetNodeName}`);
          targetEl.title = `Migrating from ${row.nodeName} to ${row.targetNodeName}`;
          nodeTd.appendChild(targetEl);
        }

        // STATUS
        const statusTd = el("td", "vm-cell-status");
        const statusLabel =
          row.activeMigrationProgressPct !== undefined && row.statusTone === "migrating"
            ? `${row.status} ${row.activeMigrationProgressPct}%`
            : row.status;
        const statusBadge = el("span", "vm-status-pill");
        statusBadge.style.color = row.statusColor;
        statusBadge.style.borderColor = row.statusColor;
        statusBadge.append(createIcon(row.statusIcon), el("span", undefined, statusLabel));
        statusTd.appendChild(statusBadge);

        // LIVE-MIGRATABLE
        const migTd = el("td", "vm-cell-migratable");
        const migBadge = el(
          "span",
          `vm-migratable-pill ui-mono${row.liveMigratable ? " vm-migratable-true" : " vm-migratable-false"}`,
        );
        migBadge.style.color = row.liveMigratableColor;
        migBadge.style.borderColor = row.liveMigratableColor;
        migBadge.title = row.notMigratableTooltip ?? "LiveMigratable=True";
        migBadge.append(createIcon(row.liveMigratableIcon), el("span", undefined, row.liveMigratableText));
        migTd.appendChild(migBadge);

        // EVICTION
        const evictTd = el("td", "vm-cell-eviction ui-mono");
        const evictSpan = el(
          "span",
          `vm-eviction-tag${row.evictionBlocksDrain ? " vm-eviction-blocks" : ""}`,
        );
        if (row.evictionStrategy === "LiveMigrateIfPossible") {
          evictSpan.append("LiveMigrate", el("wbr"), "IfPossible");
        } else {
          evictSpan.textContent = row.evictionStrategy;
        }
        const evictTitleParts = [`evictionStrategy: ${row.evictionStrategy}`];
        if (row.runStrategy) evictTitleParts.push(`runStrategy: ${row.runStrategy}`);
        if (row.evictionBlocksDrain) {
          evictTitleParts.push("Blocks node drain because VM is not live-migratable");
        }
        evictSpan.title = evictTitleParts.join(" · ");
        evictTd.appendChild(evictSpan);
        if (row.evictionStrategy === "None" && row.runStrategy) {
          evictTd.appendChild(el("div", "vm-run-strategy", row.runStrategy));
        }

        // OUTDATED
        const outTd = el("td", "vm-cell-outdated ui-mono");
        if (row.launcherOutdated) {
          const outBadge = el("span", "vm-outdated-yes");
          outBadge.title = "Running outdated virt-launcher image (kubevirt.io/outdatedLauncherImage)";
          outBadge.append(createIcon("warning"), el("span", undefined, row.outdatedText));
          outTd.appendChild(outBadge);
        } else {
          const outSpan = el("span", "vm-outdated-no", row.outdatedText);
          outSpan.title = "virt-launcher image up to date";
          outTd.appendChild(outSpan);
        }

        tr.append(nameTd, nodeTd, statusTd, migTd, evictTd, outTd);
        tbody.appendChild(tr);

        // Surface verbatim non-migratable reason/message inline for projector readability
        if (!row.liveMigratable && (row.notMigratableReason || row.notMigratableMessage)) {
          const detailTr = el(
            "tr",
            `vm-detail-row${row.isBlockingDrain ? " vm-detail-row-blocking" : ""}`,
          );
          const detailTd = el("td", "vm-detail-cell");
          detailTd.setAttribute("colspan", "6");
          const detailWrap = el("div", "vm-detail-wrap");
          detailWrap.appendChild(createIcon("lock"));
          if (row.notMigratableReason) {
            detailWrap.appendChild(el("span", "vm-detail-reason ui-mono", row.notMigratableReason));
          }
          if (row.notMigratableMessage) {
            detailWrap.appendChild(el("span", "vm-detail-msg", row.notMigratableMessage));
          }
          detailTd.appendChild(detailWrap);
          detailTr.appendChild(detailTd);
          tbody.appendChild(detailTr);
        }
      }

      table.append(thead, tbody);
      tableWrap.appendChild(table);
      bodyWrap.appendChild(tableWrap);
      fragments.appendChild(bodyWrap);
    }

    vmsSection.replaceChildren(fragments);
  }

  function renderMigrations(snapshot: ClusterSnapshot): void {
    const vm = summarizeMigrations(snapshot);
    if (!vm) {
      migrationsSection.classList.add("ui-hidden");
      lastMigrationsKey = "";
      return;
    }

    migrationsSection.classList.remove("ui-hidden");

    const key = JSON.stringify([
      migrationsCollapsed,
      vm.totalCount,
      vm.activeCount,
      vm.runningCount,
      vm.queuedCount,
      vm.succeededCount,
      vm.failedCount,
      ...vm.rows.map((r) => [
        r.id,
        r.name,
        r.vmiName,
        r.sourceNodeName,
        r.targetNodeName ?? "",
        r.phase,
        r.progressPct,
        r.trigger,
        r.durationText,
        r.failureReason ?? "",
      ]),
    ]);
    if (key === lastMigrationsKey) return;
    lastMigrationsKey = key;

    const fragments = document.createDocumentFragment();

    const headerBtn = el("button", "comp-group-header migrations-header");
    headerBtn.type = "button";
    headerBtn.setAttribute("aria-expanded", String(!migrationsCollapsed));
    const headerLeft = el("span", "hud-panel-title-group");
    headerLeft.append(
      createIcon(migrationsCollapsed ? "chevron-right" : "chevron-down"),
      createIcon("migrate"),
      el("span", undefined, "Migrations"),
      el("span", "migrations-cmd-tag ui-mono", "oc get vmim -A"),
    );

    const headerRight = el("span", "migrations-header-pills");
    if (vm.activeCount > 0) {
      headerRight.appendChild(
        makeBadge("working", `${vm.activeCount} active`, "#38bdf8", "migrations-stat-pill"),
      );
    }
    if (vm.failedCount > 0) {
      headerRight.appendChild(
        makeBadge("error", `${vm.failedCount} failed`, STATUS_COLORS.failed, "migrations-stat-pill"),
      );
    }
    if (vm.succeededCount > 0) {
      headerRight.appendChild(
        makeBadge("check", `${vm.succeededCount} done`, STATUS_COLORS.newVersion, "migrations-stat-pill"),
      );
    }
    if (vm.totalCount === 0) {
      headerRight.appendChild(el("span", "ui-badge ui-mono migrations-stat-pill", "0"));
    }

    headerBtn.append(headerLeft, headerRight);
    headerBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(headerBtn, ev);
      migrationsCollapsed = !migrationsCollapsed;
      lastMigrationsKey = "";
      if (lastSnapshot) renderMigrations(lastSnapshot);
    });
    fragments.appendChild(headerBtn);

    if (!migrationsCollapsed) {
      if (vm.rows.length === 0) {
        const emptyBox = el("div", "migrations-empty ui-mono");
        emptyBox.append(createIcon("info"), el("span", undefined, "No active or recent migrations (oc get vmim -A)."));
        fragments.appendChild(emptyBox);
      } else {
        const tableWrap = el("div", "migrations-table-wrap");
        const table = el("table", "migrations-table");
        const thead = el("thead");
        const headRow = el("tr");
        for (const col of ["NAME", "PHASE", "VMI"]) {
          headRow.appendChild(el("th", undefined, col));
        }
        thead.appendChild(headRow);

        const tbody = el("tbody");
        for (const row of vm.rows) {
          const rowClasses = ["migration-row", `migration-phase-${row.phaseTone}`];
          if (row.isTerminal) rowClasses.push("migration-row-finished");
          const tr = el("tr", rowClasses.join(" "));
          tr.setAttribute("data-migration-id", row.id);
          tr.setAttribute("data-migration-phase", row.phase);

          // NAME + trigger badge + duration
          const nameTd = el("td", "migration-cell-name");
          const nameEl = el("div", "migration-name ui-mono", row.name);
          nameEl.title = row.name;
          const nameSub = el("div", "migration-name-sub");
          const trigBadge = el(
            "span",
            `migration-trigger-badge migration-trigger-${row.trigger}`,
            row.triggerLabel,
          );
          const durEl = el("span", "migration-duration ui-mono", row.durationText);
          nameSub.append(trigBadge, durEl);
          nameTd.append(nameEl, nameSub);

          // PHASE + memory-copy progress bar while Running
          const phaseTd = el("td", "migration-cell-phase");
          const phaseWrap = el("div", "migration-phase-wrap");
          const phaseBadge = el("span", "migration-phase-pill ui-mono");
          phaseBadge.style.color = row.phaseColor;
          phaseBadge.style.borderColor = row.phaseColor;
          phaseBadge.append(
            createIcon(row.phaseIcon),
            el("span", undefined, row.isRunning ? `${row.phase} ${row.progressPct}%` : row.phase),
          );
          phaseWrap.appendChild(phaseBadge);

          if (row.isRunning) {
            const barTrack = el("div", "migration-progress-track");
            barTrack.setAttribute("role", "progressbar");
            barTrack.setAttribute("aria-label", `${row.vmiName} memory copy`);
            barTrack.setAttribute("aria-valuemin", "0");
            barTrack.setAttribute("aria-valuemax", "100");
            barTrack.setAttribute("aria-valuenow", String(row.progressPct));
            const barFill = el("div", "migration-progress-fill");
            barFill.style.width = `${row.progressPct}%`;
            barTrack.appendChild(barFill);
            phaseWrap.appendChild(barTrack);
          }
          phaseTd.appendChild(phaseWrap);

          // VMI + source -> target node names
          const vmiTd = el("td", "migration-cell-vmi");
          const vmiHead = el("div", "migration-vmi-head");
          const swatch = el("span", "workload-swatch");
          swatch.style.backgroundColor = row.vmiColor;
          const vmiNameEl = el("span", "migration-vmi-name ui-mono", row.vmiName);
          vmiNameEl.title = row.vmiName;
          vmiHead.append(swatch, vmiNameEl);
          const routeEl = el("div", "migration-route ui-mono", row.routeText);
          routeEl.title = row.routeText;
          vmiTd.append(vmiHead, routeEl);

          tr.append(nameTd, phaseTd, vmiTd);
          tbody.appendChild(tr);

          if (row.phase === "Failed" && row.failureReason) {
            const failTr = el("tr", "migration-failure-row");
            const failTd = el("td", "migration-failure-cell");
            failTd.setAttribute("colspan", "3");
            const failWrap = el("div", "migration-failure-wrap");
            failWrap.append(createIcon("error"), el("span", "migration-failure-text", row.failureReason));
            failTd.appendChild(failWrap);
            failTr.appendChild(failTd);
            tbody.appendChild(failTr);
          }
        }

        table.append(thead, tbody);
        tableWrap.appendChild(table);
        fragments.appendChild(tableWrap);
      }
    }

    migrationsSection.replaceChildren(fragments);
  }

  function renderCertificates(snapshot: ClusterSnapshot): void {
    const vm = summarizeCertificates(snapshot.certificates, snapshot.simSeconds);
    if (!vm) {
      hudLayer.classList.remove("hud-has-certs");
      leftPanel.classList.remove("hud-panel-certs");
      certsPanelWrap.classList.add("ui-hidden");
      leftCertsBadge.classList.add("ui-hidden");
      leftSubHeader.classList.remove("ui-hidden");
      cpSummaryBox.classList.remove("ui-hidden");
      compGroupsContainer.classList.remove("ui-hidden");
      leftTitle.textContent = "Control Plane";
      leftExpandBtn.title = "Expand or compact control plane details ([)";
      leftCollapseBtn.title = "Collapse or restore control plane panel";
      lastCertsKey = "";
      return;
    }

    hudLayer.classList.add("hud-has-certs");
    leftPanel.classList.add("hud-panel-certs");
    certsPanelWrap.classList.remove("ui-hidden");
    leftCertsBadge.classList.remove("ui-hidden");
    leftSubHeader.classList.add("ui-hidden");
    cpSummaryBox.classList.add("ui-hidden");
    compGroupsContainer.classList.add("ui-hidden");
    leftTitle.textContent = "Certificates";
    leftExpandBtn.title = "Expand or compact certificates panel ([)";
    leftCollapseBtn.title = "Collapse or restore certificates panel";

    const key = JSON.stringify([
      certTimelineCollapsed,
      vm.overallLabel,
      vm.expiredCount,
      vm.expiringSoonCount,
      vm.transitionalCount,
      vm.needsPropagationCount,
      vm.timeline.todayPct,
      vm.timeline.futureSpanDays,
      vm.timeline.expiredSpanDays,
      ...vm.rows.map((r) => [
        r.id,
        r.name,
        r.kind,
        r.caStateLabel ?? "",
        r.location,
        r.configurable,
        r.deploymentsText,
        r.propagation ?? "",
        r.rotationStatus ?? "",
        r.signedByName ?? "",
        r.daysLeftText,
        r.daysLeftShortText,
        r.urgency,
      ]),
      ...vm.timeline.bars.map((b) => [b.certId, b.barLeftPct, b.barWidthPct, b.isTransitional]),
    ]);
    if (key === lastCertsKey) return;
    lastCertsKey = key;

    leftCertsBadge.replaceChildren(
      createIcon(vm.overallIcon),
      el("span", undefined, vm.overallLabel),
    );
    leftCertsBadge.style.borderColor = vm.overallColor;
    leftCertsBadge.style.color = vm.overallColor;

    const fragments = document.createDocumentFragment();

    // 1. Summary card
    const summaryCard = el(
      "section",
      `certs-summary-card${vm.expiredCount > 0 ? " certs-summary-expired" : vm.transitionalCount > 0 || vm.needsPropagationCount > 0 ? " certs-summary-rotating" : ""}`,
    );
    summaryCard.setAttribute("aria-label", "Certificates Summary");

    const sumHeader = el("div", "certs-summary-header");
    const sumTitle = el("span", "certs-summary-counts ui-mono", `${vm.totalCount} total · ${vm.caCount} CA · ${vm.leafCount} Leaf`);
    sumHeader.append(
      sumTitle,
      makeBadge(vm.overallIcon, vm.overallLabel, vm.overallColor, "certs-overall-badge"),
    );

    const sumPills = el("div", "certs-summary-pills");
    if (vm.expiredCount > 0) {
      sumPills.appendChild(
        makeBadge("error", `${vm.expiredCount} Expired`, STATUS_COLORS.failed, "certs-stat-pill"),
      );
    }
    if (vm.expiringSoonCount > 0) {
      sumPills.appendChild(
        makeBadge("warning", `${vm.expiringSoonCount} Expiring soon`, STATUS_COLORS.cordoned, "certs-stat-pill"),
      );
    }
    if (vm.transitionalCount > 0) {
      sumPills.appendChild(
        makeBadge("working", `${vm.transitionalCount} Transitional`, STATUS_COLORS.working, "certs-stat-pill"),
      );
    }
    if (vm.needsPropagationCount > 0) {
      sumPills.appendChild(
        makeBadge("working", `${vm.needsPropagationCount} Needs propagation`, STATUS_COLORS.working, "certs-stat-pill"),
      );
    }
    if (sumPills.children.length === 0) {
      sumPills.appendChild(
        makeBadge("check", "All certificates valid", STATUS_COLORS.newVersion, "certs-stat-pill"),
      );
    }
    summaryCard.append(sumHeader, sumPills);
    fragments.appendChild(summaryCard);

    // 2. Expiry Timeline
    const timelineCard = el(
      "section",
      `cert-timeline-card${certTimelineCollapsed ? " cert-timeline-collapsed" : ""}`,
    );
    timelineCard.setAttribute("aria-label", "Certificate Expiry Timeline");

    const tlHeaderBtn = el("button", "cert-timeline-header");
    tlHeaderBtn.type = "button";
    tlHeaderBtn.setAttribute("aria-expanded", String(!certTimelineCollapsed));
    const tlHeaderLeft = el("span", "hud-panel-title-group");
    tlHeaderLeft.append(
      createIcon(certTimelineCollapsed ? "chevron-right" : "chevron-down"),
      createIcon("clock"),
      el("span", undefined, "Expiry Timeline"),
    );
    const tlTodayLegend = el("span", "cert-timeline-today-legend ui-mono", "│ Today");
    tlHeaderBtn.append(tlHeaderLeft, tlTodayLegend);
    tlHeaderBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(tlHeaderBtn, ev);
      certTimelineCollapsed = !certTimelineCollapsed;
      lastCertsKey = "";
      if (lastSnapshot) renderCertificates(lastSnapshot);
    });
    timelineCard.appendChild(tlHeaderBtn);

    if (!certTimelineCollapsed) {
      const tlBody = el("div", "cert-timeline-body");

      // Axis header aligned with bar tracks
      const axisRow = el("div", "cert-timeline-axis-row");
      axisRow.appendChild(el("span", "cert-timeline-axis-spacer", "Certificate"));
      const axisTrack = el("div", "cert-timeline-axis-track ui-mono");
      for (const tick of vm.timeline.axisTicks) {
        const tickEl = el(
          "span",
          `cert-timeline-tick${tick.isToday ? " cert-timeline-tick-today" : ""}`,
          tick.label,
        );
        tickEl.style.left = `${tick.pct}%`;
        if (tick.pct <= 4) {
          tickEl.classList.add("cert-timeline-tick-start");
        } else if (tick.pct >= 96) {
          tickEl.classList.add("cert-timeline-tick-end");
        }
        axisTrack.appendChild(tickEl);
      }
      axisRow.append(axisTrack, el("span", "cert-timeline-axis-days", "Left"));
      tlBody.appendChild(axisRow);

      const tlRows = el("div", "cert-timeline-rows");
      for (const bar of vm.timeline.bars) {
        const rowEl = el(
          "div",
          `cert-timeline-row${bar.expired ? " cert-timeline-row-expired" : bar.expiringSoon ? " cert-timeline-row-soon" : ""}`,
        );
        rowEl.setAttribute("data-cert-id", bar.certId);
        rowEl.title = bar.tooltipText;

        const labelEl = el("div", "cert-timeline-label");
        const kindTag = el("span", `cert-kind-mini cert-kind-mini-${bar.kind}`, bar.kindLabel);
        const nameSpan = el("span", "cert-timeline-name", bar.name);
        labelEl.append(kindTag, nameSpan);

        const trackEl = el("div", "cert-timeline-track");
        const todayLine = el("span", "cert-timeline-today-line");
        todayLine.style.left = `${vm.timeline.todayPct}%`;
        todayLine.setAttribute("data-today-pct", String(vm.timeline.todayPct));

        const barEl = el(
          "span",
          `cert-timeline-bar cert-timeline-bar-${bar.urgency}${bar.isTransitional ? " cert-timeline-bar-transitional" : ""}`,
        );
        barEl.style.left = `${bar.barLeftPct}%`;
        barEl.style.width = `${bar.barWidthPct}%`;
        barEl.style.backgroundColor = bar.urgencyColor;
        trackEl.append(todayLine, barEl);

        const daysEl = el("span", "cert-timeline-days ui-mono", bar.daysLeftShortText);
        daysEl.style.color = bar.urgencyColor;

        rowEl.append(labelEl, trackEl, daysEl);
        tlRows.appendChild(rowEl);
      }

      tlBody.appendChild(tlRows);
      timelineCard.appendChild(tlBody);
    }

    fragments.appendChild(timelineCard);

    // 3. Certificates list (modeled on the Certificates page columns)
    const listSection = el("section", "section-block certs-list-section");
    const listHeading = el("div", "section-heading");
    listHeading.append(
      el("span", undefined, `Certificates (${vm.totalCount})`),
      el("span", "ui-mono certs-list-sub", "Type · Propagation · Status · Days"),
    );
    const listWrap = el("div", "certs-list");

    for (const row of vm.rows) {
      const card = el(
        "article",
        `cert-card cert-card-${row.urgency}${row.cert.transitional ? " cert-card-transitional" : ""}`,
      );
      card.setAttribute("data-cert-id", row.id);
      card.setAttribute("data-cert-kind", row.kind);
      card.title = row.tooltipText;

      // Top row: Name + Days left badge
      const topRow = el("div", "cert-card-top");
      const nameEl = el("span", "cert-name ui-mono", row.name);
      nameEl.title = row.name;
      const daysBadge = makeBadge(row.urgencyIcon, row.daysLeftText, row.urgencyColor, "cert-days-badge ui-mono");
      topRow.append(nameEl, daysBadge);

      // Badges row: Type (CA / Leaf), Active / Transitional / Inactive, Rotation Status
      const badgesRow = el("div", "cert-badges-row");
      const kindBadge = makeBadge(
        row.kind === "ca" ? "shield" : "key",
        row.kindLabel,
        row.kind === "ca" ? "#7dd3fc" : "#cbd5e1",
        `cert-kind-badge cert-kind-${row.kind}`,
      );
      badgesRow.appendChild(kindBadge);

      if (row.caStateLabel && row.caStateIcon && row.caStateColor) {
        badgesRow.appendChild(
          makeBadge(row.caStateIcon, row.caStateLabel, row.caStateColor, "cert-state-badge"),
        );
      }

      if (row.rotationStatus && row.rotationStatusIcon && row.rotationStatusColor) {
        badgesRow.appendChild(
          makeBadge(
            row.rotationStatusIcon,
            row.rotationStatus,
            row.rotationStatusColor,
            `cert-rotation-badge cert-rotation-${row.rotationStatusTone ?? "action"}`,
          ),
        );
      }

      // Attributes row: Propagation, Location, Configurable
      const metaRow = el("div", "cert-meta-row");
      if (row.propagation) {
        const propItem = el("span", "cert-meta-item cert-meta-prop ui-mono");
        const propColor =
          row.propagationComplete === false
            ? STATUS_COLORS.working
            : row.propagationComplete === true
              ? STATUS_COLORS.newVersion
              : "#cbd5e1";
        propItem.style.color = propColor;
        propItem.append(
          createIcon(row.propagationComplete === false ? "working" : "check"),
          el("span", undefined, `Propagation: ${row.propagation}`),
        );
        metaRow.appendChild(propItem);
      }

      const locItem = el("span", "cert-meta-item ui-mono");
      locItem.append(el("span", "cert-meta-key", "Location:"), el("span", "cert-meta-val", row.location));
      metaRow.appendChild(locItem);

      const cfgItem = el("span", "cert-meta-item ui-mono");
      cfgItem.append(
        el("span", "cert-meta-key", "Configurable:"),
        el(
          "span",
          `cert-meta-val${row.configurable ? " cert-configurable-yes" : ""}`,
          row.configurableLabel,
        ),
      );
      metaRow.appendChild(cfgItem);

      card.append(topRow, badgesRow, metaRow);

      // Extended details (visible in expanded left panel mode)
      if (row.deploymentsText || row.signedByName) {
        const extraRow = el("div", "cert-extra-meta hud-left-details ui-mono");
        if (row.deploymentsText) {
          const depSpan = el("span", "cert-meta-item");
          depSpan.append(
            el("span", "cert-meta-key", "Deployments:"),
            el("span", "cert-meta-val", row.deploymentsText),
          );
          extraRow.appendChild(depSpan);
        }
        if (row.signedByName) {
          const sigSpan = el("span", "cert-meta-item");
          sigSpan.append(
            el("span", "cert-meta-key", "Signed by:"),
            el("span", "cert-meta-val", row.signedByName),
          );
          extraRow.appendChild(sigSpan);
        }
        card.appendChild(extraRow);
      }

      listWrap.appendChild(card);
    }

    listSection.append(listHeading, listWrap);
    fragments.appendChild(listSection);

    certsPanelWrap.replaceChildren(fragments);
  }

  function renderTrustLinks(snapshot: ClusterSnapshot): void {
    const vm = summarizeTrustLinks(snapshot.trustLinks, snapshot.nodes);
    if (!vm) {
      trustLinksSection.classList.add("ui-hidden");
      lastTrustLinksKey = "";
      return;
    }

    trustLinksSection.classList.remove("ui-hidden");
    const expandedList = Array.from(expandedTrustLinkGroups).sort();
    const key = JSON.stringify([
      vm.totalCount,
      vm.okCount,
      vm.transitionCount,
      vm.brokenCount,
      vm.overallStatus,
      expandedList,
      ...vm.groups.map((g) => [
        g.label,
        g.okCount,
        g.transitionCount,
        g.brokenCount,
        ...g.reasons.map((r) => [r.status, r.text, r.count]),
        ...g.links.map((l) => [l.id, l.fromNodeName, l.toNodeName, l.status, l.reason ?? ""]),
      ]),
    ]);
    if (key === lastTrustLinksKey) return;
    lastTrustLinksKey = key;

    const fragments = document.createDocumentFragment();

    const heading = el("div", "section-heading");
    const headingLeft = el("span", "trust-heading-left");
    headingLeft.append(
      createIcon(vm.brokenCount > 0 ? "unlink" : "link"),
      el("span", undefined, `Trust Links (${vm.totalCount})`),
    );
    heading.append(
      headingLeft,
      makeBadge(vm.overallIcon, vm.overallLabel, vm.overallColor, "trust-overall-badge"),
    );
    fragments.appendChild(heading);

    // Summary bar + meter
    const summaryCard = el("div", `trust-summary-card trust-status-${vm.overallStatus}`);
    const meter = el("div", "trust-meter");
    meter.setAttribute("role", "img");
    meter.setAttribute(
      "aria-label",
      `Trust links: ${vm.okCount} OK, ${vm.transitionCount} transitioning, ${vm.brokenCount} broken`,
    );
    if (vm.okCount > 0) {
      const seg = el("span", "trust-meter-seg trust-meter-ok");
      seg.style.width = `${vm.okPct}%`;
      meter.appendChild(seg);
    }
    if (vm.transitionCount > 0) {
      const seg = el("span", "trust-meter-seg trust-meter-transition");
      seg.style.width = `${vm.transitionPct}%`;
      meter.appendChild(seg);
    }
    if (vm.brokenCount > 0) {
      const seg = el("span", "trust-meter-seg trust-meter-broken");
      seg.style.width = `${vm.brokenPct}%`;
      meter.appendChild(seg);
    }

    const countsRow = el("div", "trust-counts-row ui-mono");
    const addCount = (icon: UiIconName, text: string, color: string, muted: boolean): void => {
      const chip = el("span", `trust-count-chip${muted ? " trust-count-muted" : ""}`);
      if (!muted) {
        chip.style.color = color;
        chip.style.borderColor = color;
      }
      chip.append(createIcon(icon), el("span", undefined, text));
      countsRow.appendChild(chip);
    };
    addCount("check", `OK: ${vm.okCount}`, STATUS_COLORS.newVersion, vm.okCount === 0);
    addCount("working", `Transition: ${vm.transitionCount}`, STATUS_COLORS.working, vm.transitionCount === 0);
    addCount("error", `Broken: ${vm.brokenCount}`, STATUS_COLORS.failed, vm.brokenCount === 0);

    summaryCard.append(meter, countsRow);
    fragments.appendChild(summaryCard);

    // Grouped breakdown
    const groupsWrap = el("div", "trust-groups-list");
    for (const group of vm.groups) {
      const defaultOpen = group.overallStatus !== "ok" && group.links.length <= 4;
      const isOpen = expandedTrustLinkGroups.has(group.label) ? !defaultOpen : defaultOpen;

      const card = el("div", `trust-group-card trust-status-${group.overallStatus}`);
      card.setAttribute("data-trust-group", group.label);

      const headBtn = el("button", "trust-group-header");
      headBtn.type = "button";
      headBtn.setAttribute("aria-expanded", String(isOpen));
      const headLeft = el("span", "trust-group-label-wrap");
      headLeft.append(
        createIcon(isOpen ? "chevron-down" : "chevron-right"),
        el("span", "trust-group-label", group.label),
      );
      headBtn.append(
        headLeft,
        makeBadge(group.statusIcon, group.statusLabel, group.statusColor, "trust-group-badge"),
      );
      headBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(headBtn, ev);
        if (expandedTrustLinkGroups.has(group.label)) {
          expandedTrustLinkGroups.delete(group.label);
        } else {
          expandedTrustLinkGroups.add(group.label);
        }
        lastTrustLinksKey = "";
        if (lastSnapshot) renderTrustLinks(lastSnapshot);
      });
      card.appendChild(headBtn);

      if (group.reasons.length > 0) {
        const reasonsBox = el("div", "trust-reasons-list");
        for (const r of group.reasons) {
          const reasonRow = el("div", `trust-reason-item trust-reason-${r.status}`);
          reasonRow.append(
            createIcon(r.status === "broken" ? "error" : "warning"),
            el("span", undefined, r.count > 1 ? `${r.count}× ${r.text}` : r.text),
          );
          reasonsBox.appendChild(reasonRow);
        }
        card.appendChild(reasonsBox);
      }

      if (isOpen) {
        const linksList = el("div", "trust-links-items");
        for (const link of group.links) {
          const itemEl = el("div", `trust-link-item trust-link-${link.status}`);
          itemEl.setAttribute("data-trust-link-id", link.id);
          const itemTop = el("div", "trust-link-item-top");
          itemTop.append(
            el("span", "trust-link-endpoints ui-mono", `${link.fromNodeName} → ${link.toNodeName}`),
            makeBadge(link.statusIcon, link.statusLabel, link.statusColor, "trust-link-status-badge"),
          );
          itemEl.appendChild(itemTop);
          if (link.reason) {
            itemEl.appendChild(el("div", "trust-link-item-reason", link.reason));
          }
          linksList.appendChild(itemEl);
        }
        card.appendChild(linksList);
      }

      groupsWrap.appendChild(card);
    }

    fragments.appendChild(groupsWrap);
    trustLinksSection.replaceChildren(fragments);
  }

  function renderBackups(snapshot: ClusterSnapshot): void {
    const backups = summarizeBackups(snapshot.backups);
    if (backups.length === 0) {
      timelineBackups.classList.add("ui-hidden");
      lastBackupsKey = "";
      return;
    }

    timelineBackups.classList.remove("ui-hidden");
    const key = JSON.stringify([
      lastRestoredBackupId ?? "",
      ...backups.map((b) => [
        b.id,
        b.label,
        b.takenAtSimSeconds,
        b.version,
        b.location,
        b.usable,
        b.reason ?? "",
      ]),
    ]);
    if (key === lastBackupsKey) return;
    lastBackupsKey = key;

    const labelEl = el("div", "timeline-backups-label");
    labelEl.append(createIcon("archive"), el("span", undefined, `Backups (${backups.length})`));

    const listEl = el("div", "timeline-backups-list");
    for (const backup of backups) {
      const isRestored = lastRestoredBackupId === backup.id;
      const wrap = el("div", "backup-marker-wrap");

      const markerBtn = el(
        "button",
        `backup-marker${backup.usable ? " backup-marker-usable" : " backup-marker-unusable"}${isRestored ? " backup-marker-restored" : ""}`,
      );
      markerBtn.type = "button";
      markerBtn.title = backup.tooltipText;
      markerBtn.setAttribute("aria-label", backup.tooltipText);
      markerBtn.setAttribute("data-backup-id", backup.id);
      markerBtn.setAttribute("data-usable", String(backup.usable));
      markerBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(markerBtn, ev);
      });

      const iconName: UiIconName = isRestored ? "rewind" : backup.usable ? "archive" : "warning";
      markerBtn.append(
        createIcon(iconName),
        el("span", "backup-marker-name ui-mono", backup.label),
        el("span", "backup-marker-ver ui-mono", backup.version),
        el(
          "span",
          `backup-marker-loc ui-mono ${backup.isOffCluster ? "backup-loc-off" : "backup-loc-on"}`,
          backup.location,
        ),
        el("span", "backup-marker-time ui-mono", backup.takenAtText),
      );
      if (!backup.usable) {
        markerBtn.appendChild(el("span", "backup-marker-flag", "Unusable"));
      } else if (isRestored) {
        markerBtn.appendChild(el("span", "backup-marker-flag backup-marker-flag-restored", "Restored"));
      }

      const tooltip = el("div", "backup-marker-tooltip");
      tooltip.setAttribute("role", "tooltip");
      tooltip.append(
        el("div", "backup-tooltip-title ui-mono", backup.label),
        el("div", "backup-tooltip-meta ui-mono", `Version ${backup.version} · ${backup.location} · ${backup.takenAtText}`),
      );
      const statusLine = el(
        "div",
        `backup-tooltip-status ${backup.usable ? "backup-tooltip-usable" : "backup-tooltip-unusable"}`,
      );
      statusLine.append(
        createIcon(backup.usable ? "check" : "warning"),
        el("span", undefined, backup.usable ? "Usable for restore" : "Not usable for restore"),
      );
      tooltip.appendChild(statusLine);
      if (backup.reason) {
        tooltip.appendChild(el("div", "backup-tooltip-reason", backup.reason));
      }

      wrap.append(markerBtn, tooltip);
      listEl.appendChild(wrap);
    }

    timelineBackups.replaceChildren(labelEl, listEl);
  }

  function renderGroups(snapshot: ClusterSnapshot): void {
    const groupPlural = pluralize(snapshot.vocabulary.group);
    const nodeSingular = snapshot.vocabulary.node;
    rightTitle.textContent =
      snapshot.selfHealing !== undefined
        ? snapshot.vocabulary.workloadInstance
          ? pluralize(snapshot.vocabulary.workloadInstance)
          : "Workloads"
        : groupPlural;
    groupsHeadingText.textContent = `${groupPlural} (${pluralize(nodeSingular)})`;

    const groups = summarizeGroups(snapshot);
    const useCompactGrid = groups.length > 4 && rightPanelMode === "compact";
    const toggledList = Array.from(toggledLargeGroups).sort();
    const key = JSON.stringify([
      snapshot.vocabulary.group,
      snapshot.vocabulary.node,
      snapshot.vocabulary.drain,
      snapshot.vocabulary.host ?? "",
      snapshot.toVersion,
      useCompactGrid,
      groups.length > 4 ? rightPanelMode : "all",
      toggledList,
      ...groups.map((g) => [
        g.id,
        g.name,
        g.paused,
        g.maxUnavailable,
        g.order ?? -1,
        g.canaries ?? -1,
        g.serial ?? false,
        g.phase ?? "",
        g.currentZone ?? "",
        g.rolloutDetailText ?? "",
        g.completionText,
        g.assessmentLabel,
        g.trustSummary?.summaryText ?? "",
        g.memoryHeadroom?.summaryText ?? "",
        g.memoryHeadroom?.formulaText ?? "",
        ...g.nodes.map((n) => [
          n.node.id,
          n.node.name,
          n.cordoned,
          n.node.lifecycle,
          n.node.power,
          n.node.healthLed,
          n.node.version,
          n.node.targetVersion ?? "",
          n.node.activity ?? "",
          n.hostName ?? "",
          n.zone ?? "",
          n.phaseIcon,
          n.phaseLabel,
          n.progressPct ?? -1,
          n.nodeStatusText ?? "",
          n.readyCondition ?? "",
          n.unreachable ?? false,
          ...(n.taints ?? []),
          ...(n.pressure ?? []),
          n.podCount,
          n.cpuText,
          n.cpuPct,
          n.memory?.text ?? "",
          n.memory?.pct ?? -1,
          n.trust?.summaryText ?? "",
          ...n.components.map((c) => [
            c.id,
            c.name,
            c.version,
            c.isTargetVersion,
            c.available,
            c.progressing,
            c.degraded,
            c.message ?? "",
          ]),
        ]),
      ]),
    ]);

    if (key === lastGroupsKey) return;
    lastGroupsKey = key;

    const hostLabel = snapshot.vocabulary.host ?? "host";
    const fragments = document.createDocumentFragment();

    const buildNodeTrustPill = (ca: CaBadgeViewModel): HTMLElement => {
      const pill = el("span", "node-trust-pill ui-mono");
      pill.style.borderColor = ca.color;
      pill.style.color = ca.color;
      pill.title = ca.label;
      const dot = el("span", "node-trust-dot");
      dot.style.backgroundColor = ca.color;
      pill.append(dot, el("span", undefined, ca.shortLabel));
      return pill;
    };

    const buildNodeComponentPill = (comp: NodeComponentViewModel): HTMLElement => {
      const pill = el("span", "node-comp-pill ui-mono");
      pill.style.borderColor = comp.statusColor;
      const iconSpan = el("span", "node-comp-icon");
      iconSpan.style.color = comp.statusColor;
      iconSpan.appendChild(createIcon(comp.statusIcon));
      const nameSpan = el("span", "node-comp-name", comp.name);
      const verSpan = el("span", "node-comp-ver", comp.version);
      verSpan.style.color = comp.statusColor;
      pill.append(iconSpan, nameSpan, verSpan);
      pill.title = comp.message
        ? `${comp.name} ${comp.version} — ${comp.message}`
        : `${comp.name} ${comp.version}`;
      return pill;
    };

    const buildGroupCard = (group: (typeof groups)[number], collapsibleTable: boolean): HTMLElement => {
      const card = el("div", "pool-card");
      const header = el("div", "pool-header");

      const topRow = el("div", "pool-header-top");
      const titleWrap = el("span", "hud-panel-title-group");
      if (group.order !== undefined) {
        titleWrap.appendChild(el("span", "ui-badge ui-mono", `#${group.order}`));
      }
      titleWrap.append(el("span", "pool-name", group.name), el("span", "ui-badge", snapshot.vocabulary.group));

      const rightWrap = el("span", "hud-panel-title-group");
      if (group.rolloutDetailText && group.rolloutDetailIcon && group.rolloutDetailColor) {
        rightWrap.appendChild(
          makeBadge(group.rolloutDetailIcon, group.rolloutDetailText, group.rolloutDetailColor, "pool-rollout-badge"),
        );
      }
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
      const policyParts: string[] = [];
      if (group.canaries !== undefined) {
        policyParts.push(`canaries: ${group.canaries}`);
      }
      if (group.serial !== undefined) {
        policyParts.push(group.serial ? "serial" : "parallel");
      }
      policyParts.push(`maxUnavailable: ${group.maxUnavailable}`);
      if (group.phase && !group.rolloutDetailText) {
        policyParts.push(`phase: ${group.phase}`);
      }
      if (group.currentZone && (!group.rolloutDetailText || !group.rolloutDetailText.includes(group.currentZone))) {
        policyParts.push(`zone: ${group.currentZone}`);
      }
      metaRow.appendChild(el("span", "ui-mono", policyParts.join(" · ")));

      const metaCounts = el("span", "ui-mono");
      const parts = [`${group.updatedCount}/${group.totalNodes} updated`];
      if (group.updatingCount > 0) parts.push(`${group.updatingCount} updating`);
      if (group.degradedCount > 0) parts.push(`${group.degradedCount} degraded`);
      if (group.paused) parts.push("PAUSED");
      metaCounts.textContent = parts.join(" · ");
      metaRow.appendChild(metaCounts);

      header.append(topRow, barTrack, metaRow);

      if (group.trustSummary) {
        const trustSub = el("div", "pool-trust-summary ui-mono");
        trustSub.style.color = group.trustSummary.toneColor;
        trustSub.append(createIcon("shield"), el("span", undefined, group.trustSummary.summaryText));
        header.appendChild(trustSub);
      }

      if (group.memoryHeadroom) {
        const memSub = el(
          "div",
          `pool-memory-headroom ui-mono${group.memoryHeadroom.hasEnoughSpare ? "" : " pool-memory-headroom-low"}`,
        );
        memSub.style.color = group.memoryHeadroom.statusColor;
        memSub.title = group.memoryHeadroom.formulaText;
        memSub.append(
          createIcon(group.memoryHeadroom.statusIcon),
          el(
            "span",
            undefined,
            group.memoryHeadroom.hasEnoughSpare
              ? group.memoryHeadroom.summaryText
              : `${group.memoryHeadroom.summaryText} · ${group.memoryHeadroom.formulaText}`,
          ),
        );
        header.appendChild(memSub);
      }

      const isActiveGroup =
        group.updatingCount > 0 ||
        group.degradedCount > 0 ||
        group.paused ||
        group.phase === "canaries" ||
        group.phase === "rolling";
      const defaultCollapsed = collapsibleTable && !isActiveGroup;
      const isTableExpanded = toggledLargeGroups.has(group.id) ? defaultCollapsed : !defaultCollapsed;

      if (collapsibleTable) {
        const toggleBtn = el("button", "ui-btn ui-btn-compact pool-table-toggle");
        toggleBtn.type = "button";
        toggleBtn.append(
          createIcon(isTableExpanded ? "chevron-down" : "chevron-right"),
          el("span", undefined, isTableExpanded ? `Hide ${pluralize(nodeSingular)}` : `Show ${group.totalNodes} ${pluralize(nodeSingular)}`),
        );
        toggleBtn.addEventListener("click", (ev) => {
          blurOnMouseClick(toggleBtn, ev);
          if (toggledLargeGroups.has(group.id)) {
            toggledLargeGroups.delete(group.id);
          } else {
            toggledLargeGroups.add(group.id);
          }
          if (lastSnapshot) renderGroups(lastSnapshot);
        });
        header.appendChild(toggleBtn);
      }

      card.appendChild(header);

      const nodesWithComponents = group.nodes.filter((n) => n.components.length > 0);
      if (nodesWithComponents.length > 0) {
        const compactSummary = el("div", "node-comp-compact-summary");
        for (const rowVm of nodesWithComponents) {
          const item = el("div", "node-comp-compact-item");
          const itemHead = el("div", "node-comp-compact-head");
          const leftInfo = el("span", "node-name-cell");
          const dot = el("span", "node-led-dot");
          dot.style.backgroundColor = rowVm.ledColor;
          leftInfo.append(dot, el("span", "ui-mono", rowVm.node.name));
          const verEl = el("span", "node-comp-node-ver ui-mono", rowVm.versionText);
          verEl.style.color = rowVm.isTargetVersion ? STATUS_COLORS.newVersion : STATUS_COLORS.oldVersion;
          itemHead.append(leftInfo, verEl);

          const pillsWrap = el("div", "node-comp-pills");
          for (const comp of rowVm.components) {
            pillsWrap.appendChild(buildNodeComponentPill(comp));
          }
          item.append(itemHead, pillsWrap);
          compactSummary.appendChild(item);
        }
        card.appendChild(compactSummary);
      }

      const nodesWithMemory = group.nodes.filter((n) => n.memory !== undefined);
      if (nodesWithMemory.length > 0) {
        const memCompactSummary = el("div", "node-mem-compact-summary");
        for (const rowVm of nodesWithMemory) {
          const mem = rowVm.memory!;
          const item = el("div", "node-mem-compact-row");
          item.setAttribute("data-node-memory-id", rowVm.node.id);
          item.title = `${rowVm.node.name}: CPU ${rowVm.cpuText} (${rowVm.cpuPct}%) · RAM ${mem.text} (${mem.freeText})`;

          const nameCol = el("span", "node-mem-compact-name ui-mono");
          const dot = el("span", "node-led-dot");
          dot.style.backgroundColor = rowVm.ledColor;
          nameCol.append(dot, el("span", undefined, rowVm.node.name));

          const barsCol = el("div", "node-res-grid node-res-grid-compact");

          const cpuCell = el("div", "node-res-item");
          const cpuTop = el("div", "node-res-label-row ui-mono");
          cpuTop.append(el("span", "node-res-key", "CPU"), el("span", "node-res-val", rowVm.cpuText));
          const cpuTrack = el("div", "node-res-track");
          const cpuFill = el("div", "node-res-fill node-res-fill-cpu");
          cpuFill.style.width = `${rowVm.cpuPct}%`;
          cpuTrack.appendChild(cpuFill);
          cpuCell.append(cpuTop, cpuTrack);

          const memCell = el("div", "node-res-item");
          const memTop = el("div", "node-res-label-row ui-mono");
          memTop.append(el("span", "node-res-key", "RAM"), el("span", "node-res-val", mem.text));
          const memTrack = el("div", "node-res-track");
          memTrack.setAttribute("role", "meter");
          memTrack.setAttribute("aria-label", `${rowVm.node.name} memory`);
          memTrack.setAttribute("aria-valuemin", "0");
          memTrack.setAttribute("aria-valuemax", String(mem.capacityGiB));
          memTrack.setAttribute("aria-valuenow", String(mem.allocatedGiB));
          const memFill = el("div", "node-res-fill");
          memFill.style.width = `${mem.pct}%`;
          memFill.style.backgroundColor = mem.barColor;
          memTrack.appendChild(memFill);
          memCell.append(memTop, memTrack);

          barsCol.append(cpuCell, memCell);
          item.append(nameCol, barsCol);
          memCompactSummary.appendChild(item);
        }
        card.appendChild(memCompactSummary);
      }

      const nodesWithNetworkStatus = group.nodes.filter((n) => n.nodeStatusText !== undefined);
      if (nodesWithNetworkStatus.length > 0) {
        const netCompactSummary = el("div", "node-net-compact-summary");
        for (const rowVm of nodesWithNetworkStatus) {
          const item = el(
            "div",
            `node-net-compact-item${rowVm.unreachable ? " node-net-compact-unreachable" : rowVm.readyCondition === "Unknown" || rowVm.readyCondition === "False" ? " node-net-compact-notready" : ""}`,
          );
          item.setAttribute("data-node-status-id", rowVm.node.id);

          const head = el("div", "node-net-compact-head");
          const nameCol = el("span", "node-name-cell");
          const dot = el("span", "node-led-dot");
          dot.style.backgroundColor = rowVm.ledColor;
          nameCol.append(dot, el("span", "ui-mono", rowVm.node.name));

          const statusCol = el("span", "node-net-compact-badges");
          if (rowVm.nodeStatusText && rowVm.nodeStatusIcon && rowVm.nodeStatusColor) {
            statusCol.appendChild(
              makeBadge(rowVm.nodeStatusIcon, rowVm.nodeStatusText, rowVm.nodeStatusColor, "node-status-pill ui-mono"),
            );
          }
          if (rowVm.readyCondition) {
            const condEl = el("span", "node-ready-cond-pill ui-mono", `Ready=${rowVm.readyCondition}`);
            if (rowVm.readyConditionColor) {
              condEl.style.color = rowVm.readyConditionColor;
              condEl.style.borderColor = rowVm.readyConditionColor;
            }
            statusCol.appendChild(condEl);
          }
          head.append(nameCol, statusCol);
          item.appendChild(head);

          if (rowVm.unreachable || rowVm.activity || (rowVm.taints && rowVm.taints.length > 0)) {
            const meta = el("div", "node-net-compact-meta ui-mono");
            if (rowVm.unreachable) {
              const unr = el("span", "node-unreachable-tag");
              unr.append(createIcon("unlink"), el("span", undefined, "Unreachable"));
              meta.appendChild(unr);
            }
            if (rowVm.activity) {
              meta.appendChild(el("span", "node-net-activity", rowVm.activity));
            }
            item.appendChild(meta);

            if (rowVm.taints && rowVm.taints.length > 0) {
              const taintsWrap = el("div", "node-taints-pills ui-mono");
              taintsWrap.appendChild(el("span", "node-taints-label", "Taints:"));
              for (const taint of rowVm.taints) {
                taintsWrap.appendChild(el("span", "node-taint-pill", taint));
              }
              item.appendChild(taintsWrap);
            }
          }

          netCompactSummary.appendChild(item);
        }
        card.appendChild(netCompactSummary);
      }

      if (!isTableExpanded) {
        card.classList.add("pool-card-minimized");
        return card;
      }

      const hasNodeNetworkStatus = nodesWithNetworkStatus.length > 0;
      const table = el("table", "node-table");
      const thead = el("thead");
      const headRow = el("tr");
      const columns = hasNodeNetworkStatus
        ? ["Name", "Status", "Ready / Phase", "Version"]
        : ["Name", "Assessment", "Phase", "Version"];
      for (const col of columns) {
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
        const nameText = el("span", "ui-mono", rowVm.node.name);
        nameText.title = rowVm.node.name;
        nameWrap.append(dot, nameText);
        if (rowVm.cordoned) {
          const cordonWrap = el("span");
          cordonWrap.title = "Unschedulable";
          cordonWrap.style.color = STATUS_COLORS.cordoned;
          cordonWrap.style.display = "inline-flex";
          cordonWrap.appendChild(createIcon("cordon"));
          nameWrap.appendChild(cordonWrap);
        }
        nameTd.appendChild(nameWrap);
        if (rowVm.hostName) {
          const hostSub = el(
            "div",
            "node-submeta ui-mono",
            `${hostLabel}: ${rowVm.hostName}${rowVm.zone ? ` · ${rowVm.zone}` : ""}`,
          );
          nameTd.appendChild(hostSub);
        }

        const assessTd = el("td");
        if (hasNodeNetworkStatus && rowVm.nodeStatusText && rowVm.nodeStatusIcon && rowVm.nodeStatusColor) {
          assessTd.appendChild(
            makeBadge(rowVm.nodeStatusIcon, rowVm.nodeStatusText, rowVm.nodeStatusColor, "node-status-badge ui-mono"),
          );
        } else {
          assessTd.appendChild(makeBadge(rowVm.assessmentIcon, rowVm.assessmentLabel, rowVm.assessmentColor));
        }

        const phaseTd = el("td");
        const phaseWrap = el("div", "node-phase-wrap");
        if (hasNodeNetworkStatus && rowVm.readyCondition) {
          const condRow = el("div", "node-ready-cond-row ui-mono");
          const condPill = el("span", "node-ready-cond-pill", `Ready=${rowVm.readyCondition}`);
          if (rowVm.readyConditionColor) {
            condPill.style.color = rowVm.readyConditionColor;
            condPill.style.borderColor = rowVm.readyConditionColor;
          }
          condRow.appendChild(condPill);
          if (rowVm.unreachable) {
            const unrPill = el("span", "node-unreachable-tag");
            unrPill.append(createIcon("unlink"), el("span", undefined, "Unreachable"));
            condRow.appendChild(unrPill);
          }
          phaseWrap.appendChild(condRow);
        } else {
          const phaseBadge = el("span", "node-phase-badge");
          phaseBadge.style.color = rowVm.phaseColor;
          phaseBadge.append(
            createIcon(rowVm.phaseIcon),
            el(
              "span",
              undefined,
              rowVm.progressPct !== undefined ? `${rowVm.phaseLabel} (${rowVm.progressPct}%)` : rowVm.phaseLabel,
            ),
          );
          phaseWrap.appendChild(phaseBadge);
        }
        if (rowVm.activity) {
          phaseWrap.appendChild(el("div", "node-submeta ui-mono", rowVm.activity));
        }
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

        if (rowVm.taints && rowVm.taints.length > 0) {
          const taintTr = el("tr", "node-taints-row");
          taintTr.setAttribute("data-node-taints-id", rowVm.node.id);
          const taintTd = el("td", "node-taints-cell");
          taintTd.setAttribute("colspan", "4");
          const taintsWrap = el("div", "node-taints-pills ui-mono");
          taintsWrap.appendChild(el("span", "node-taints-label", "Taints:"));
          for (const taint of rowVm.taints) {
            taintsWrap.appendChild(el("span", "node-taint-pill", taint));
          }
          taintTd.appendChild(taintsWrap);
          taintTr.appendChild(taintTd);
          tbody.appendChild(taintTr);
        }

        if (rowVm.pressure && rowVm.pressure.length > 0) {
          const presTr = el("tr", "node-pressure-row");
          presTr.setAttribute("data-node-pressure-id", rowVm.node.id);
          const presTd = el("td", "node-taints-cell");
          presTd.setAttribute("colspan", "4");
          const presWrap = el("div", "node-taints-pills ui-mono");
          presWrap.appendChild(el("span", "node-taints-label", "Pressure:"));
          for (const cond of rowVm.pressure) {
            presWrap.appendChild(
              makeBadge("warning", cond, STATUS_COLORS.failed, "capacity-pressure-pill"),
            );
          }
          presTd.appendChild(presWrap);
          presTr.appendChild(presTd);
          tbody.appendChild(presTr);
        }

        if (rowVm.memory) {
          const mem = rowVm.memory;
          const resTr = el("tr", "node-resources-row");
          resTr.setAttribute("data-node-resources-id", rowVm.node.id);
          const resTd = el("td", "node-resources-cell");
          resTd.setAttribute("colspan", "4");

          const resGrid = el("div", "node-res-grid");

          const cpuItem = el("div", "node-res-item");
          const cpuHead = el("div", "node-res-label-row ui-mono");
          cpuHead.append(el("span", "node-res-key", "CPU"), el("span", "node-res-val", rowVm.cpuText));
          const cpuTrack = el("div", "node-res-track");
          const cpuFill = el("div", "node-res-fill node-res-fill-cpu");
          cpuFill.style.width = `${rowVm.cpuPct}%`;
          cpuTrack.appendChild(cpuFill);
          cpuItem.append(cpuHead, cpuTrack);

          const memItem = el("div", "node-res-item");
          const memHead = el("div", "node-res-label-row ui-mono");
          memHead.append(
            el("span", "node-res-key", "RAM"),
            el("span", "node-res-val", `${mem.text} (${mem.freeText})`),
          );
          const memTrack = el("div", "node-res-track");
          memTrack.setAttribute("role", "meter");
          memTrack.setAttribute("aria-label", `${rowVm.node.name} memory`);
          memTrack.setAttribute("aria-valuemin", "0");
          memTrack.setAttribute("aria-valuemax", String(mem.capacityGiB));
          memTrack.setAttribute("aria-valuenow", String(mem.allocatedGiB));
          const memFill = el("div", "node-res-fill");
          memFill.style.width = `${mem.pct}%`;
          memFill.style.backgroundColor = mem.barColor;
          memTrack.appendChild(memFill);
          memItem.append(memHead, memTrack);

          resGrid.append(cpuItem, memItem);
          resTd.appendChild(resGrid);
          resTr.appendChild(resTd);
          tbody.appendChild(resTr);
        }

        if (rowVm.components.length > 0) {
          const compTr = el("tr", "node-comp-row");
          const compTd = el("td", "node-comp-cell");
          compTd.setAttribute("colspan", "4");
          const pillsWrap = el("div", "node-comp-pills");
          for (const comp of rowVm.components) {
            pillsWrap.appendChild(buildNodeComponentPill(comp));
          }
          compTd.appendChild(pillsWrap);
          compTr.appendChild(compTd);
          tbody.appendChild(compTr);
        }

        if (rowVm.trust) {
          const trustTr = el("tr", "node-trust-row");
          const trustTd = el("td", "node-trust-cell");
          trustTd.setAttribute("colspan", "4");
          const trustWrap = el("div", "node-trust-pills");
          trustWrap.title = rowVm.trust.summaryText;
          trustWrap.appendChild(el("span", "node-trust-label", "Trusts:"));
          if (rowVm.trust.trustedCAs.length === 0) {
            trustWrap.appendChild(el("span", "node-trust-none ui-mono", "none"));
          } else {
            for (const ca of rowVm.trust.trustedCAs) {
              trustWrap.appendChild(buildNodeTrustPill(ca));
            }
          }
          if (rowVm.trust.leafSignedBy) {
            trustWrap.appendChild(el("span", "node-trust-label", "Leaf:"));
            trustWrap.appendChild(buildNodeTrustPill(rowVm.trust.leafSignedBy));
          }
          trustTd.appendChild(trustWrap);
          trustTr.appendChild(trustTd);
          tbody.appendChild(trustTr);
        }
      }

      table.append(thead, tbody);
      card.appendChild(table);
      return card;
    };

    if (useCompactGrid) {
      const totalNodesAll = groups.reduce((s, g) => s + g.totalNodes, 0);
      const updatedAll = groups.reduce((s, g) => s + g.updatedCount, 0);
      const updatingGroupsCount = groups.filter((g) => g.updatingCount > 0 || g.phase === "canaries" || g.phase === "rolling").length;
      const degradedGroupsCount = groups.filter((g) => g.degradedCount > 0).length;

      const summaryCard = el("div", "pool-card pool-summary-card");
      const sumTop = el("div", "pool-header-top");
      sumTop.append(
        el("span", "pool-name", `${groups.length} ${groupPlural}`),
        el("span", "ui-mono pool-completion", `${updatedAll}/${totalNodesAll} ${pluralize(nodeSingular)}`),
      );
      const sumBarTrack = el("div", "pool-bar-track");
      const sumBarFill = el("div", "pool-bar-fill");
      sumBarFill.style.width = `${totalNodesAll > 0 ? Math.round((updatedAll / totalNodesAll) * 100) : 0}%`;
      sumBarFill.style.backgroundColor = degradedGroupsCount > 0 ? STATUS_COLORS.failed : STATUS_COLORS.newVersion;
      sumBarTrack.appendChild(sumBarFill);
      const sumMeta = el(
        "div",
        "pool-meta-row ui-mono",
        `${updatingGroupsCount} in flight${degradedGroupsCount > 0 ? ` · ${degradedGroupsCount} degraded` : ""} · press ] for all`,
      );
      summaryCard.append(sumTop, sumBarTrack, sumMeta);

      const trustGroups = groups.filter((g) => g.trustSummary !== undefined);
      if (trustGroups.length > 0) {
        const totalTrustNodes = trustGroups.reduce((s, g) => s + (g.trustSummary?.nodesWithTrust ?? 0), 0);
        const dualCaNodes = trustGroups.reduce((s, g) => s + (g.trustSummary?.trustsMultipleCount ?? 0), 0);
        const fleetTrust = el("div", "pool-trust-summary ui-mono");
        fleetTrust.style.color = dualCaNodes > 0 ? STATUS_COLORS.working : STATUS_COLORS.newVersion;
        const fleetTrustText =
          dualCaNodes === totalTrustNodes
            ? `Trust: ${totalTrustNodes}/${totalTrustNodes} dual-CA`
            : dualCaNodes > 0
              ? `Trust: ${dualCaNodes}/${totalTrustNodes} dual-CA`
              : `Trust: ${totalTrustNodes}/${totalTrustNodes} single-CA`;
        fleetTrust.append(createIcon("shield"), el("span", undefined, fleetTrustText));
        summaryCard.appendChild(fleetTrust);
      }

      fragments.appendChild(summaryCard);

      const activeGroups = groups.filter(
        (g) => g.updatingCount > 0 || g.degradedCount > 0 || g.paused || g.phase === "canaries" || g.phase === "rolling",
      );
      const featured = activeGroups.length > 0 ? activeGroups : groups.slice(0, 1);
      const featuredIds = new Set(featured.map((g) => g.id));

      for (const group of featured) {
        fragments.appendChild(buildGroupCard(group, false));
      }

      const compactGrid = el("div", "pool-compact-grid");
      let hasCompactPills = false;
      for (const group of groups) {
        if (featuredIds.has(group.id)) continue;
        hasCompactPills = true;
        const pill = el("div", "pool-compact-pill");
        const left = el("span", "pool-compact-name ui-mono");
        left.textContent = group.order !== undefined ? `#${group.order} ${group.name}` : group.name;
        const right = el("span", "pool-compact-stat ui-mono");
        right.style.color = group.assessmentColor;
        right.textContent = group.completionText;
        pill.append(left, right);
        const pillTitleParts: string[] = [];
        if (group.rolloutDetailText) pillTitleParts.push(group.rolloutDetailText);
        if (group.trustSummary) pillTitleParts.push(group.trustSummary.summaryText);
        if (pillTitleParts.length > 0) {
          pill.title = `${group.name}: ${pillTitleParts.join(" · ")}`;
        }
        compactGrid.appendChild(pill);
      }
      if (hasCompactPills) {
        fragments.appendChild(compactGrid);
      }
    } else {
      const collapsible = groups.length > 4;
      for (const group of groups) {
        fragments.appendChild(buildGroupCard(group, collapsible));
      }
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
    const allWorkloads = summarizeWorkloads(snapshot);
    const hasGuestVms = allWorkloads.some((w) => w.isVm);
    const workloads = hasGuestVms ? allWorkloads.filter((w) => !w.isVm) : allWorkloads;
    if (hasGuestVms && workloads.length === 0) {
      workloadsSection.classList.add("ui-hidden");
      lastWorkloadsKey = "";
      return;
    }
    workloadsSection.classList.remove("ui-hidden");

    const hasNetwork = snapshot.network !== undefined;
    const hasSelfHealAppView =
      snapshot.selfHealing !== undefined ||
      workloads.some((w) => w.crashedCount > 0 || w.suspectCount > 0);
    const key = JSON.stringify([
      hasGuestVms,
      hasNetwork,
      hasSelfHealAppView,
      snapshot.vocabulary.workloadInstance ?? "",
      ...workloads.map((w) => [
        w.id,
        w.controller ?? "",
        w.availableReplicas,
        w.replicas,
        w.runningCount,
        w.startingCount,
        w.evacuatingCount,
        w.terminatingCount,
        w.unreachableCount,
        w.pendingCount,
        w.crashedCount,
        w.suspectCount,
        w.pendingReasons,
        w.storageBlocked,
        w.affectedPods.map((p) => [
          p.id,
          p.phase,
          p.unreachable,
          p.suspect ?? false,
          p.nodeName ?? "",
          p.crashCount ?? -1,
          p.restartInText ?? "",
          p.statusText ?? "",
          p.lastTerminationReason ?? "",
          p.nominatedNodeName ?? "",
        ]),
        hasSelfHealAppView
          ? w.instances.map((inst) => [
              inst.id,
              inst.indexLabel,
              inst.stateKey,
              inst.nodeName ?? "",
              inst.crashCount ?? -1,
              inst.restartInText ?? "",
              inst.reason ?? "",
              inst.statusText ?? "",
              inst.lastTerminationReason ?? "",
              inst.nominatedNodeName ?? "",
            ])
          : null,
        w.resources
          ? [
              w.resources.namespace,
              w.resources.qosClass,
              w.resources.priority,
              w.resources.priorityClassName ?? "",
              w.resources.cpuUsagePerReplica,
              w.resources.memoryUsagePerReplicaGiB,
              w.resources.cpuLimitPerReplica ?? -1,
              w.resources.memoryLimitPerReplicaGiB ?? -1,
            ]
          : null,
        w.hpa
          ? [
              w.hpa.minReplicas,
              w.hpa.maxReplicas,
              w.hpa.currentCpuUtilizationPercent ?? -1,
              w.hpa.targetCpuUtilizationPercent,
              w.hpa.desiredReplicas ?? -1,
              w.hpa.limitedReason ?? "",
            ]
          : null,
        w.disruptionText ?? "",
      ]),
    ]);
    if (key === lastWorkloadsKey) return;
    lastWorkloadsKey = key;

    const totalPending = workloads.reduce((sum, w) => sum + w.pendingCount, 0);
    const totalUnreachable = workloads.reduce((sum, w) => sum + w.unreachableCount, 0);
    const totalTerminating = workloads.reduce((sum, w) => sum + w.terminatingCount, 0);
    const totalCrashed = workloads.reduce((sum, w) => sum + w.crashedCount, 0);
    const totalSuspect = workloads.reduce((sum, w) => sum + w.suspectCount, 0);
    const totalStorageBlocked = workloads.filter((w) => w.storageBlocked).length;
    const baseTitle = hasGuestVms
      ? "Container Workloads"
      : snapshot.vocabulary.workloadInstance
        ? `${pluralize(snapshot.vocabulary.workloadInstance)} & Capacity`
        : "Workloads & Capacity";
    const summaryParts: string[] = [];
    if (totalStorageBlocked > 0) summaryParts.push(`${totalStorageBlocked} I/O blocked`);
    if (totalCrashed > 0) summaryParts.push(`${totalCrashed} crashed`);
    if (totalSuspect > 0) summaryParts.push(`${totalSuspect} suspect`);
    if (totalUnreachable > 0) summaryParts.push(`${totalUnreachable} unreachable`);
    if (totalTerminating > 0 && (hasNetwork || totalUnreachable > 0)) {
      summaryParts.push(`${totalTerminating} Terminating`);
    }
    if (totalPending > 0) summaryParts.push(`${totalPending} Pending`);
    workloadsHeaderText.textContent =
      summaryParts.length > 0 ? `${baseTitle} (${summaryParts.join(" · ")})` : baseTitle;

    workloadsGrid.classList.toggle("workloads-grid-apps", hasSelfHealAppView);

    const fragments = document.createDocumentFragment();
    if (hasSelfHealAppView) {
      for (const w of workloads) {
        const cardClasses = ["workload-chip", "workload-app-card"];
        if (w.storageBlocked) cardClasses.push("workload-chip-storage-blocked");
        else if (w.availableReplicas === 0 && w.replicas > 0) cardClasses.push("workload-app-down");
        else if (w.crashedCount > 0) cardClasses.push("workload-app-crashed");
        else if (w.pendingCount > 0 || w.suspectCount > 0 || w.availableReplicas < w.replicas) {
          cardClasses.push("workload-app-degraded");
        }

        const card = el("div", cardClasses.join(" "));
        card.setAttribute("data-workload-id", w.id);
        if (w.storageBlocked) {
          card.setAttribute("data-storage-blocked", "true");
        }

        const head = el("div", "workload-app-head");
        const nameWrap = el("div", "workload-chip-head");
        const swatch = el("span", "workload-swatch");
        swatch.style.backgroundColor = w.color;
        nameWrap.append(swatch, el("span", "workload-app-name", w.name));
        if (w.memoryPerReplicaGiB !== undefined && w.memoryPerReplicaGiB > 0) {
          const memLabel =
            w.memoryPerReplicaGiB < 1
              ? `${Math.round(w.memoryPerReplicaGiB * 1024)} MiB`
              : `${Number.isInteger(w.memoryPerReplicaGiB) ? w.memoryPerReplicaGiB : w.memoryPerReplicaGiB.toFixed(1)} GiB`;
          nameWrap.appendChild(el("span", "workload-app-mem ui-mono", memLabel));
        }

        const countBadge = el("span", "workload-app-count ui-mono");
        countBadge.style.color = w.readyColor;
        countBadge.style.borderColor = w.readyColor;
        countBadge.setAttribute("data-app-instances", `${w.availableReplicas}/${w.replicas}`);
        countBadge.append(
          createIcon(w.readyIcon),
          el("span", undefined, `${w.availableReplicas}/${w.replicas}`),
        );
        head.append(nameWrap, countBadge);
        card.appendChild(head);

        // Capacity metadata strip (namespace, QoS, priority, HPA) when present
        if (w.resources || w.hpa) {
          const capMeta = el("div", "workload-cap-meta ui-mono");
          if (w.resources) {
            capMeta.appendChild(el("span", "capacity-ns-tag", w.resources.namespace));
            const qosPill = el(
              "span",
              `capacity-qos-pill capacity-qos-${w.resources.qosClass.toLowerCase()}`,
              w.resources.qosClass,
            );
            qosPill.setAttribute("data-qos-class", w.resources.qosClass);
            capMeta.appendChild(qosPill);
            if (w.resources.priorityClassName) {
              const priPill = el(
                "span",
                "capacity-pri-pill",
                `${w.resources.priorityClassName} (${w.resources.priority})`,
              );
              priPill.setAttribute("data-priority-class", w.resources.priorityClassName);
              capMeta.appendChild(priPill);
            } else if (w.resources.priority !== 0) {
              capMeta.appendChild(el("span", "capacity-pri-pill", `pri ${w.resources.priority}`));
            }
          }
          if (w.hpa) {
            const hpaPill = el(
              "span",
              `workload-hpa-tag${w.hpa.limitedReason ? " workload-hpa-tag-limited" : ""}`,
              `HPA ${w.replicas}/${w.hpa.minReplicas}-${w.hpa.maxReplicas}`,
            );
            capMeta.appendChild(hpaPill);
          }
          card.appendChild(capMeta);
        }

        // State summary badges for non-running states
        const alertsWrap = el("div", "workload-phase-alerts");
        let hasPhaseAlert = false;
        if (w.crashedCount > 0) {
          hasPhaseAlert = true;
          const cr = el("span", "workload-phase-item workload-phase-crashed ui-mono");
          cr.style.color = STATUS_COLORS.failed;
          cr.append(createIcon("error"), el("span", undefined, `${w.crashedCount} crashed`));
          alertsWrap.appendChild(cr);
        }
        if (w.suspectCount > 0) {
          hasPhaseAlert = true;
          const susp = el("span", "workload-phase-item workload-phase-suspect ui-mono");
          susp.style.color = STATUS_COLORS.cordoned;
          susp.append(createIcon("warning"), el("span", undefined, `${w.suspectCount} suspect`));
          alertsWrap.appendChild(susp);
        }
        if (w.evacuatingCount > 0) {
          hasPhaseAlert = true;
          const evac = el("span", "workload-phase-item ui-mono");
          evac.style.color = "#38bdf8";
          evac.append(createIcon("evacuate"), el("span", undefined, `${w.evacuatingCount} evacuating`));
          alertsWrap.appendChild(evac);
        }
        if (w.startingCount > 0) {
          hasPhaseAlert = true;
          const starting = el("span", "workload-phase-item ui-mono");
          starting.style.color = STATUS_COLORS.working;
          starting.append(createIcon("working"), el("span", undefined, `${w.startingCount} starting`));
          alertsWrap.appendChild(starting);
        }
        if (w.pendingCount > 0) {
          hasPhaseAlert = true;
          const pend = el("span", "workload-phase-item workload-phase-pending ui-mono");
          pend.style.color = STATUS_COLORS.failed;
          const rawReason = w.pendingReasons[0];
          const shortReason = rawReason ? summarizePendingReason(rawReason) : undefined;
          const reasonSuffix = shortReason ? ` (${shortReason})` : "";
          if (rawReason) {
            pend.title = rawReason;
          }
          pend.append(createIcon("warning"), el("span", undefined, `${w.pendingCount} pending${reasonSuffix}`));
          alertsWrap.appendChild(pend);
        }
        if (hasPhaseAlert) {
          card.appendChild(alertsWrap);
        }

        // Per-instance strip (cf app-style instance pills)
        if (w.instances.length > 0) {
          const strip = el("div", "workload-instances-strip ui-mono");
          for (const inst of w.instances) {
            const pill = el("span", `workload-inst-pill workload-inst-${inst.stateKey}`);
            pill.setAttribute("data-instance-id", inst.id);
            pill.setAttribute("data-instance-state", inst.stateKey);
            pill.style.borderColor = inst.stateColor;
            pill.style.color = inst.stateColor;

            let pillText = `${inst.indexLabel} ${inst.statusText ?? inst.stateKey}`;
            if (inst.stateKey === "crashed") {
              const crashLabel = inst.statusText ?? "crashed";
              const crashTag = inst.crashCount !== undefined ? ` ×${inst.crashCount}` : "";
              const restartTag = inst.restartInText ? ` · ${inst.restartInText}` : "";
              pillText = `${inst.indexLabel} ${crashLabel}${crashTag}${restartTag}`;
            }

            const titleParts = [`${w.name} ${inst.indexLabel} (${inst.id}): ${inst.stateLabel}`];
            if (inst.nodeName) titleParts.push(`on ${inst.nodeName}${inst.zone ? ` (${inst.zone})` : ""}`);
            if (inst.lastTerminationReason) titleParts.push(`last: ${inst.lastTerminationReason}`);
            if (inst.crashCount !== undefined) titleParts.push(`restarts: ${inst.crashCount}`);
            if (inst.restartInText) titleParts.push(`restart: ${inst.restartInText}`);
            if (inst.nominatedNodeName) titleParts.push(`nominated: ${inst.nominatedNodeName}`);
            if (inst.reason) titleParts.push(inst.reason);
            pill.title = titleParts.join(" · ");

            pill.append(createIcon(inst.stateIcon), el("span", undefined, pillText));
            strip.appendChild(pill);
          }
          card.appendChild(strip);
        }

        // Detailed rows for crashed / suspect / pending / starting / evacuating instances
        const detailInstances = w.instances.filter(
          (inst) => inst.stateKey !== "running" || inst.unreachable,
        );
        if (detailInstances.length > 0) {
          const detailsList = el("div", "workload-instance-details ui-mono");
          const shown = detailInstances.slice(0, 6);
          for (const inst of shown) {
            const row = el("div", `workload-inst-detail-row workload-inst-detail-${inst.stateKey}`);
            const parts: string[] = [`${inst.indexLabel} ${inst.statusText ?? inst.stateKey}`];
            if (inst.stateKey === "crashed") {
              if (inst.lastTerminationReason && inst.lastTerminationReason !== inst.statusText) {
                parts.push(`last: ${inst.lastTerminationReason}`);
              }
              if (inst.crashCount !== undefined) {
                parts.push(inst.statusText ? `restarts: ${inst.crashCount}` : `crashes: ${inst.crashCount}`);
              }
              if (inst.restartInText) {
                parts.push(
                  inst.restartInText === "restarting…"
                    ? "restarting…"
                    : `restart in ${inst.restartInText}`,
                );
              } else {
                parts.push("no further restarts");
              }
            }
            if (inst.nominatedNodeName) {
              parts.push(`nominated → ${inst.nominatedNodeName}`);
            }
            if (inst.reason) {
              parts.push(inst.reason);
            }
            if (inst.nodeName) {
              parts.push(`(${inst.nodeName}${inst.zone ? ` · ${inst.zone}` : ""})`);
            }
            row.textContent = parts.join(" · ");
            detailsList.appendChild(row);
          }
          if (detailInstances.length > shown.length) {
            detailsList.appendChild(
              el("div", "workload-inst-detail-row", `+${detailInstances.length - shown.length} more`),
            );
          }
          card.appendChild(detailsList);
        }

        if (w.disruptionText) {
          card.title = w.disruptionText;
        }
        fragments.appendChild(card);
      }

      workloadsGrid.replaceChildren(fragments);
      return;
    }

    for (const w of workloads) {
      const chip = el(
        "div",
        w.storageBlocked ? "workload-chip workload-chip-storage-blocked" : "workload-chip",
      );
      if (w.storageBlocked) {
        chip.setAttribute("data-storage-blocked", "true");
      }
      const head = el("div", "workload-chip-head");
      const swatch = el("span", "workload-swatch");
      swatch.style.backgroundColor = w.color;
      head.append(swatch, el("span", undefined, w.name));
      if (w.controller) {
        head.appendChild(el("span", "workload-controller-tag ui-mono", w.controller));
      }

      const sub = el("div", "workload-chip-sub");
      const repSpan = el("span", "workload-phase-item ui-mono");
      repSpan.style.color = w.readyColor;
      repSpan.append(createIcon(w.readyIcon), el("span", undefined, `${w.availableReplicas}/${w.replicas} ready`));
      sub.appendChild(repSpan);

      const alertsWrap = el("div", "workload-phase-alerts");
      let hasPhaseAlert = false;
      if (w.storageBlocked) {
        hasPhaseAlert = true;
        alertsWrap.appendChild(
          makeBadge("lock", "I/O blocked", STATUS_COLORS.failed, "workload-blocked-badge"),
        );
        if (w.runningCount > 0) {
          const frozenRun = el("span", "workload-phase-item workload-phase-frozen ui-mono");
          frozenRun.append(
            createIcon("pause"),
            el("span", undefined, `${w.runningCount} running · I/O frozen`),
          );
          alertsWrap.appendChild(frozenRun);
        }
      }
      if (w.unreachableCount > 0) {
        hasPhaseAlert = true;
        const unr = el("span", "workload-phase-item workload-phase-unreachable ui-mono");
        unr.style.color = STATUS_COLORS.failed;
        unr.append(createIcon("unlink"), el("span", undefined, `${w.unreachableCount} unreachable`));
        alertsWrap.appendChild(unr);
      }
      if (w.evacuatingCount > 0) {
        hasPhaseAlert = true;
        const evac = el("span", "workload-phase-item ui-mono");
        evac.style.color = "#38bdf8";
        evac.append(createIcon("evacuate"), el("span", undefined, `${w.evacuatingCount} evacuating`));
        alertsWrap.appendChild(evac);
      }
      if (w.startingCount > 0) {
        hasPhaseAlert = true;
        const starting = el("span", "workload-phase-item ui-mono");
        starting.style.color = STATUS_COLORS.working;
        starting.append(createIcon("working"), el("span", undefined, `${w.startingCount} starting`));
        alertsWrap.appendChild(starting);
      }
      if (w.terminatingCount > 0) {
        hasPhaseAlert = true;
        const term = el("span", "workload-phase-item workload-phase-terminating ui-mono");
        term.style.color = STATUS_COLORS.cordoned;
        term.append(createIcon("power"), el("span", undefined, `${w.terminatingCount} Terminating`));
        alertsWrap.appendChild(term);
      }
      if (w.pendingCount > 0) {
        hasPhaseAlert = true;
        const rawReason = w.pendingReasons[0];
        const shortReason = rawReason ? summarizePendingReason(rawReason) : undefined;
        const reasonSuffix = shortReason ? ` (${shortReason})` : "";
        const pend = el("span", "workload-phase-item workload-phase-pending ui-mono");
        pend.style.color = STATUS_COLORS.failed;
        if (rawReason) {
          pend.title = rawReason;
        }
        pend.append(createIcon("warning"), el("span", undefined, `${w.pendingCount} pending${reasonSuffix}`));
        alertsWrap.appendChild(pend);
        if (rawReason && shortReason && shortReason !== rawReason) {
          alertsWrap.appendChild(el("div", "workload-pending-full-reason ui-mono", rawReason));
        }
      }

      chip.append(head, sub);
      if (w.resources || w.hpa) {
        const capMeta = el("div", "workload-cap-meta ui-mono");
        if (w.resources) {
          capMeta.appendChild(el("span", "capacity-ns-tag", w.resources.namespace));
          const qosPill = el(
            "span",
            `capacity-qos-pill capacity-qos-${w.resources.qosClass.toLowerCase()}`,
            w.resources.qosClass,
          );
          qosPill.setAttribute("data-qos-class", w.resources.qosClass);
          capMeta.appendChild(qosPill);
          if (w.resources.priorityClassName) {
            const priPill = el(
              "span",
              "capacity-pri-pill",
              `${w.resources.priorityClassName} (${w.resources.priority})`,
            );
            priPill.setAttribute("data-priority-class", w.resources.priorityClassName);
            capMeta.appendChild(priPill);
          } else if (w.resources.priority !== 0) {
            capMeta.appendChild(el("span", "capacity-pri-pill", `pri ${w.resources.priority}`));
          }
        }
        if (w.hpa) {
          const hpaPill = el(
            "span",
            `workload-hpa-tag${w.hpa.limitedReason ? " workload-hpa-tag-limited" : ""}`,
            `HPA ${w.replicas}/${w.hpa.minReplicas}-${w.hpa.maxReplicas}`,
          );
          capMeta.appendChild(hpaPill);
        }
        chip.appendChild(capMeta);
        if (w.resources) {
          const reqStr = `${formatCpuQuantity(w.resources.cpuUsagePerReplica)} use`;
          const memUseStr =
            w.resources.memoryUsagePerReplicaGiB > 0
              ? ` · ${formatMemoryQuantityGiB(w.resources.memoryUsagePerReplicaGiB)}`
              : "";
          const limParts: string[] = [];
          if (w.resources.cpuLimitPerReplica !== undefined) {
            limParts.push(`cpu ${formatCpuQuantity(w.resources.cpuLimitPerReplica)}`);
          }
          if (w.resources.memoryLimitPerReplicaGiB !== undefined) {
            limParts.push(`mem ${formatMemoryQuantityGiB(w.resources.memoryLimitPerReplicaGiB)}`);
          }
          const limStr = limParts.length > 0 ? ` · lim ${limParts.join("/")}` : "";
          chip.appendChild(
            el("div", "workload-cap-usage ui-mono", `${reqStr}${memUseStr}${limStr}`),
          );
        }
      }
      if (hasPhaseAlert) {
        chip.appendChild(alertsWrap);
      }
      const nominatedPending = w.affectedPods.filter(
        (p) => p.phase === "pending" && p.nominatedNodeName,
      );
      if (nominatedPending.length > 0) {
        const nomList = el("div", "workload-affected-pods ui-mono");
        for (const p of nominatedPending.slice(0, 3)) {
          nomList.appendChild(
            el(
              "div",
              "workload-affected-pod workload-nominated-pod",
              `${p.id}: nominated → ${p.nominatedNodeName}`,
            ),
          );
        }
        chip.appendChild(nomList);
      }
      const notablePods = w.affectedPods.filter((p) => p.phase === "terminating" || p.unreachable);
      if (notablePods.length > 0 && (hasNetwork || w.unreachableCount > 0)) {
        const podsList = el("div", "workload-affected-pods ui-mono");
        const shown = notablePods.slice(0, 3);
        for (const p of shown) {
          const stateParts = [p.phaseLabel];
          if (p.unreachable) stateParts.push("unreachable");
          const podRow = el("div", "workload-affected-pod");
          podRow.textContent = `${p.id}: ${stateParts.join(" · ")}${p.nodeName ? ` (${p.nodeName})` : ""}`;
          podsList.appendChild(podRow);
        }
        if (notablePods.length > shown.length) {
          podsList.appendChild(
            el("div", "workload-affected-pod", `+${notablePods.length - shown.length} more`),
          );
        }
        chip.appendChild(podsList);
      }
      if (w.disruptionText) {
        chip.title = w.disruptionText;
      }
      fragments.appendChild(chip);
    }

    workloadsGrid.replaceChildren(fragments);
  }

  function syncCommandOptionSelection(scrollIntoView = false): void {
    commandOptionButtons.forEach((btn, idx) => {
      const selected = idx === commandSelectedIndex;
      btn.classList.toggle("decision-option-selected", selected);
      btn.setAttribute("aria-selected", String(selected));
      if (selected && scrollIntoView && typeof btn.scrollIntoView === "function") {
        btn.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function renderDecision(snapshot: ClusterSnapshot): void {
    const decision = snapshot.pendingDecision;
    if (!decision) {
      lastDecisionKey = "";
      decisionMinimized = false;
      commandDecisionId = "";
      commandSelectedIndex = 0;
      commandOptionButtons = [];
      decisionDialog.classList.add("ui-hidden");
      decisionDialog.classList.remove("decision-dialog-minimized", "decision-dialog-command");
      return;
    }

    const isCommandStyle = decision.style === "command";
    decisionPrompts.set(decision.id, decision.prompt);

    if (isCommandStyle) {
      if (decision.id !== commandDecisionId) {
        commandDecisionId = decision.id;
        commandSelectedIndex = 0;
      } else if (commandSelectedIndex >= decision.options.length) {
        commandSelectedIndex = Math.max(0, decision.options.length - 1);
      }
    } else {
      commandDecisionId = "";
      commandSelectedIndex = 0;
      commandOptionButtons = [];
    }

    const key = JSON.stringify([
      decision.id,
      decision.prompt,
      decision.style ?? "choice",
      decision.shellPrompt ?? "",
      decision.options,
      decisionMinimized,
    ]);
    decisionDialog.classList.remove("ui-hidden");
    decisionDialog.classList.toggle("decision-dialog-minimized", decisionMinimized);
    decisionDialog.classList.toggle("decision-dialog-command", isCommandStyle);

    if (key === lastDecisionKey) {
      if (isCommandStyle) {
        syncCommandOptionSelection();
      }
      return;
    }
    lastDecisionKey = key;

    const header = el("div", "decision-header");
    const badge = el("span", "decision-badge");
    badge.append(
      createIcon(isCommandStyle ? "terminal" : "warning"),
      el("span", undefined, isCommandStyle ? "Admin Command Required" : "Admin Decision Required"),
    );

    const toggleBtn = el("button", "ui-btn ui-btn-compact decision-peek-btn", decisionMinimized ? "Show Decision" : "Peek Cluster");
    toggleBtn.type = "button";
    toggleBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(toggleBtn, ev);
      decisionMinimized = !decisionMinimized;
      if (lastSnapshot) renderDecision(lastSnapshot);
      syncDecisionTerminalStack();
      notifyLayoutChange();
    });
    header.append(badge, toggleBtn);

    const body = el("div", "decision-body");
    const promptEl = el("h2", "decision-prompt", decision.prompt);

    if (isCommandStyle) {
      const terminalFrame = el("div", "decision-terminal-frame");
      const shellBar = el("div", "decision-shell-bar");
      const promptText = decision.shellPrompt?.trim() || "$";
      const knownNodeIds = snapshot.nodes.filter(isJoinedNode).map((n) => n.name);
      const logRowsForContext = snapshot.operationLog
        ? summarizeOperationLog(snapshot.operationLog, knownNodeIds)
        : [];
      const lastHostId = [...logRowsForContext].reverse().find((r) => r.hostId)?.hostId;
      const parsedPrompt = parseShellPrompt(promptText, lastHostId);

      const shellLeft = el("div", "decision-shell-left");
      if (parsedPrompt) {
        const hostPill = el("span", "decision-host-badge ui-mono");
        hostPill.style.borderColor = parsedPrompt.accentColor;
        hostPill.style.color = parsedPrompt.accentColor;
        hostPill.append(createIcon("server"), el("span", undefined, parsedPrompt.hostLabel));
        shellLeft.appendChild(hostPill);
      }
      shellLeft.appendChild(el("span", "decision-shell-prompt ui-mono", promptText));

      shellBar.append(
        shellLeft,
        el("span", "decision-shell-hint", `↑/↓ select · Enter run · 1–${Math.min(9, decision.options.length)} pick`),
      );

      const optionsWrap = el("div", "decision-options decision-command-options");
      optionsWrap.setAttribute("role", "listbox");
      optionsWrap.setAttribute("aria-label", "Command options");
      const nextButtons: HTMLButtonElement[] = [];
      const caretSymbol = promptText.endsWith("#") ? "#" : "$";

      decision.options.forEach((opt, index) => {
        const btn = el("button", "decision-option-btn decision-command-btn");
        btn.type = "button";
        btn.setAttribute("role", "option");
        btn.setAttribute("data-option-index", String(index));

        const num = el("span", "decision-option-num ui-mono", String(index + 1));
        const textWrap = el("div", "decision-option-text");
        const cmdLine = el("div", "decision-command-line ui-mono");
        cmdLine.append(
          el("span", "decision-command-caret", caretSymbol),
          el("span", "decision-command-label", opt.label),
        );
        textWrap.appendChild(cmdLine);
        if (opt.detail) {
          textWrap.appendChild(el("span", "decision-option-detail", opt.detail));
        }
        btn.append(num, textWrap);
        btn.addEventListener("mouseenter", () => {
          commandSelectedIndex = index;
          syncCommandOptionSelection();
        });
        btn.addEventListener("focus", () => {
          commandSelectedIndex = index;
          syncCommandOptionSelection();
        });
        btn.addEventListener("click", (ev) => {
          blurOnMouseClick(btn, ev);
          commandSelectedIndex = index;
          syncCommandOptionSelection();
          cb.onAction({ type: "choose", decisionId: decision.id, optionId: opt.id });
        });
        nextButtons.push(btn);
        optionsWrap.appendChild(btn);
      });

      commandOptionButtons = nextButtons;
      syncCommandOptionSelection();
      terminalFrame.append(shellBar, optionsWrap);
      body.append(promptEl, terminalFrame);
    } else {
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
    }

    decisionDialog.replaceChildren(header, body);
  }

  function computeLeftPanelStatus(snapshot: ClusterSnapshot): "ok" | "warning" | "error" {
    const joinedNodes = snapshot.nodes.filter(isJoinedNode);
    const capacityActive = hasCapacityData(snapshot);
    if (
      snapshot.components.some((c) => c.degraded || !c.available) ||
      snapshot.datastore?.quorum === "lost" ||
      snapshot.storage?.health === "HEALTH_ERR" ||
      snapshot.selfHealing?.state === "meltdown" ||
      snapshot.hostStates?.some((h) => h.power === "faulted" || h.power === "off" || h.healthLed === "red") ||
      snapshot.certificates?.some((c) => c.expiresAtSimSeconds - snapshot.simSeconds <= 0) ||
      snapshot.network?.devices.some((d) => d.status === "down") ||
      snapshot.network?.bonds?.some((b) => b.status === "down") ||
      snapshot.network?.vips?.some((v) => !v.holderNodeId) ||
      (capacityActive &&
        (joinedNodes.some((n) => (n.pressure?.length ?? 0) > 0) ||
          snapshot.pods.some((p) => p.phase === "pending" || p.phase === "crashed") ||
          (snapshot.capacity?.failedPods.length ?? 0) > 0 ||
          Boolean(
            snapshot.capacity?.quotas.some((q) =>
              Object.values(q.usedFraction).some((f) => f >= 1),
            ),
          )))
    ) {
      return "error";
    }
    if (
      snapshot.components.some((c) => c.progressing) ||
      snapshot.datastore?.quorum === "no-tolerance" ||
      snapshot.storage?.health === "HEALTH_WARN" ||
      snapshot.selfHealing?.state === "blocked" ||
      snapshot.selfHealing?.state === "scanning" ||
      snapshot.selfHealing?.state === "repairing" ||
      snapshot.hostStates?.some((h) => h.healthLed === "amber" || Boolean(h.activity)) ||
      snapshot.certificates?.some((c) => c.transitional || c.expiresAtSimSeconds - snapshot.simSeconds < 30 * 86400) ||
      snapshot.network?.devices.some((d) => d.status === "upgrading" || d.status === "rebooting") ||
      snapshot.network?.bonds?.some((b) => b.status === "degraded") ||
      snapshot.workloads.some((w) => w.vm && (!w.vm.liveMigratable || w.vm.status === "Migrating")) ||
      (capacityActive &&
        (snapshot.workloads.some((w) => Boolean(w.hpa?.limitedReason)) ||
          joinedNodes.some(
            (n) =>
              n.role === "worker" &&
              n.capacityCpu > 0 &&
              n.allocatedCpu / n.capacityCpu >= 0.85,
          ) ||
          Boolean(
            snapshot.capacity?.quotas.some((q) =>
              Object.values(q.usedFraction).some((f) => f >= 0.85),
            ),
          ) ||
          Boolean(
            snapshot.capacity?.joinTokens.some(
              (t) => t.expired || t.expiresAtSimSeconds === null,
            ),
          )))
    ) {
      return "warning";
    }
    return "ok";
  }

  function computeRightPanelStatus(snapshot: ClusterSnapshot): "ok" | "warning" | "error" {
    const joinedNodes = snapshot.nodes.filter(isJoinedNode);
    if (
      snapshot.stalled ||
      snapshot.alerts.some((a) => a.severity === "critical") ||
      snapshot.groups.some((g) => g.degradedCount > 0 || g.phase === "failed") ||
      joinedNodes.some(
        (n) =>
          n.lifecycle === "failed" ||
          Boolean(n.unreachable) ||
          n.healthLed === "red" ||
          (n.pressure?.length ?? 0) > 0,
      ) ||
      snapshot.pods.some((p) => p.phase === "pending" || p.phase === "crashed" || Boolean(p.unreachable)) ||
      snapshot.workloads.some((w) => Boolean(w.storageBlocked)) ||
      snapshot.trustLinks?.some((l) => l.status === "broken") ||
      snapshot.migrations?.some((m) => m.phase === "Failed")
    ) {
      return "error";
    }
    if (
      snapshot.alerts.some((a) => a.severity === "warning") ||
      snapshot.groups.some((g) => g.paused || g.updatingCount > 0) ||
      joinedNodes.some((n) => n.lifecycle !== "ready" || !n.schedulable || n.healthLed === "amber") ||
      snapshot.pods.some((p) => p.phase === "terminating" || p.phase === "evacuating" || p.phase === "starting" || Boolean(p.suspect)) ||
      snapshot.trustLinks?.some((l) => l.status === "transition") ||
      snapshot.migrations?.some((m) => m.phase !== "Succeeded" && m.phase !== "Failed")
    ) {
      return "warning";
    }
    return "ok";
  }

  function updateSidePanelStatusDots(snapshot: ClusterSnapshot): void {
    const leftStatus = computeLeftPanelStatus(snapshot);
    leftStatusDot.setAttribute("data-status", leftStatus);
    leftStatusDot.title =
      leftStatus === "error" ? "Critical issue" : leftStatus === "warning" ? "In progress or warning" : "Healthy";
    const rightStatus = computeRightPanelStatus(snapshot);
    rightStatusDot.setAttribute("data-status", rightStatus);
    rightStatusDot.title =
      rightStatus === "error" ? "Critical issue" : rightStatus === "warning" ? "In progress or warning" : "Healthy";
  }

  function renderCaptionAndTimeline(snapshot: ClusterSnapshot, _playback: PlaybackState): void {
    const isVisible = captionMode !== "off";
    const wasHidden = captionCard.classList.contains("ui-hidden");
    captionCard.classList.toggle("ui-hidden", !isVisible);
    captionCard.classList.toggle("caption-card-compact", captionMode === "compact");
    captionCard.classList.toggle("caption-card-full", captionMode === "full");
    captionCard.setAttribute("data-caption-mode", captionMode);

    if (isVisible) {
      const sig = `${snapshot.caption.title}|${snapshot.caption.body}`;
      const termWord = snapshot.caption.term?.word ?? "";
      if (sig !== lastCaptionSig) {
        lastCaptionSig = sig;
        captionMoreExpanded = false;
        captionCard.classList.remove("caption-card-expanded");
        captionMoreBtn.textContent = "More";
        captionMoreBtn.setAttribute("aria-expanded", "false");
        if (termWord !== lastCaptionTermWord) {
          captionGlossaryOpen = false;
          syncCaptionGlossaryPopover();
        }
        // Subtle cross-fade on new captions (force reflow so animation restarts cleanly)
        captionCard.classList.remove("caption-card-fade");
        void (captionCard as unknown as { offsetWidth?: number }).offsetWidth;
        captionCard.classList.add("caption-card-fade");
      }
      lastCaptionTermWord = termWord;

      captionTitle.textContent = snapshot.caption.title;
      captionBody.textContent = snapshot.caption.body;
      captionStallNote.classList.toggle("ui-hidden", !snapshot.stalled || Boolean(snapshot.pendingDecision));

      // Show "More" toggle in Compact mode when body is long enough to clamp to 2 lines
      const needsMore = captionMode === "compact" && snapshot.caption.body.length > 95;
      captionMoreBtn.classList.toggle("ui-hidden", !needsMore);
      if (!needsMore && captionMoreExpanded) {
        captionMoreExpanded = false;
        captionCard.classList.remove("caption-card-expanded");
      }

      if (snapshot.caption.term) {
        captionGlossaryLabel.textContent = `Glossary · ${snapshot.caption.term.word}`;
        captionGlossaryChip.setAttribute("data-glossary-term", snapshot.caption.term.word);
        captionGlossaryChip.title = `${snapshot.caption.term.word}: ${snapshot.caption.term.meaning}`;
        captionTermWord.textContent = `Glossary · ${snapshot.caption.term.word}`;
        captionTermMeaning.textContent = snapshot.caption.term.meaning;
        captionGlossaryChip.classList.remove("ui-hidden");
      } else {
        captionGlossaryChip.classList.add("ui-hidden");
        captionGlossaryChip.removeAttribute("data-glossary-term");
        captionGlossaryChip.title = "";
        captionGlossaryOpen = false;
        syncCaptionGlossaryPopover();
      }
    } else {
      captionGlossaryOpen = false;
      syncCaptionGlossaryPopover();
    }

    if (wasHidden !== !isVisible) {
      notifyLayoutChange();
    }

    const pct = Math.round(clamp01(snapshot.overallProgress) * 100);
    timelineFill.style.width = `${pct}%`;

    const activeIndex = snapshot.phases.findIndex((p) => p.id === snapshot.currentPhaseId);
    const activePhase = activeIndex >= 0 ? snapshot.phases[activeIndex] : snapshot.phases[0];
    const phaseCount = Math.max(1, snapshot.phases.length);
    const stepNum = snapshot.finished ? phaseCount : Math.max(1, activeIndex + 1);
    timelinePhaseName.textContent = activePhase?.label ?? snapshot.currentPhaseId;
    timelinePhaseStep.textContent = `${stepNum}/${phaseCount} · ${pct}%`;

    const phasesKey = JSON.stringify([snapshot.phases, snapshot.currentPhaseId, snapshot.finished]);
    if (phasesKey !== lastPhasesKey) {
      lastPhasesKey = phasesKey;

      const tickFragments = document.createDocumentFragment();
      const popFragments = document.createDocumentFragment();
      snapshot.phases.forEach((phase, idx) => {
        const isDone = snapshot.finished || (activeIndex >= 0 && idx < activeIndex);
        const isActive = !snapshot.finished && idx === activeIndex;

        const tick = el(
          "span",
          `timeline-tick${isDone ? " timeline-tick-done" : ""}${isActive ? " timeline-tick-active" : ""}`,
        );
        const posPct = phaseCount > 1 ? (idx / (phaseCount - 1)) * 100 : 0;
        tick.style.left = `${posPct}%`;
        tick.title = phase.label;
        tickFragments.appendChild(tick);

        const item = el(
          "div",
          `timeline-phase${isDone ? " timeline-phase-done" : ""}${isActive ? " timeline-phase-active" : ""}`,
        );
        item.title = phase.label;
        item.append(el("span", "timeline-phase-dot"), el("span", "timeline-phase-label", phase.label));
        popFragments.appendChild(item);
      });
      timelineTicks.replaceChildren(tickFragments);
      timelinePhases.replaceChildren(popFragments);
    }
  }

  function renderPlaybackControls(playback: PlaybackState): void {
    playBtn.replaceChildren(
      createIcon(playback.playing ? "pause" : "play"),
      el("span", undefined, playback.playing ? "Pause" : "Play"),
      el("span", "sr-only", "Space"),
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
      el("span", "controls-btn-collapse-label", `Follow: ${playback.autoFollow ? "On" : "Off"}`),
      el("span", "sr-only", "A"),
    );
    autoFollowBtn.classList.toggle("ui-btn-success-active", playback.autoFollow);
    autoFollowBtn.setAttribute("aria-pressed", String(playback.autoFollow));
    if (playback.autoFollow) {
      clearFollowNotice();
    }

    const captionsLabel = `Captions: ${CAPTION_MODE_LABELS[captionMode]}`;
    const captionsActive = captionMode !== "off";
    captionsBtn.replaceChildren(
      createIcon("captions"),
      el("span", undefined, captionsLabel),
    );
    captionsBtn.setAttribute("data-caption-mode", captionMode);
    captionsBtn.classList.toggle("ui-btn-active", captionsActive);
    captionsBtn.setAttribute("aria-pressed", String(captionsActive));

    if (playback.roomStyle && playback.roomStyle !== roomStyle) {
      roomStyle = playback.roomStyle;
      syncViewSettingsControls();
    }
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

  function renderOperationLog(snapshot: ClusterSnapshot): void {
    const rawLog = snapshot.operationLog;
    if (!rawLog) {
      const wasVisible = opLogVisible;
      opLogVisible = false;
      opLogPanel.classList.add("ui-hidden");
      opLogPanel.classList.remove("op-log-terminal");
      opLogHostTabs.classList.add("ui-hidden");
      opLogActiveHostBadge.classList.add("ui-hidden");
      opLogStripHostBadge.classList.add("ui-hidden");
      opLogIsTerminal = false;
      selectedOpLogHost = "all";
      lastOpLogCount = -1;
      lastOpLogKey = "";
      if (opLogAutoOpened) {
        opLogOpen = false;
        opLogAutoOpened = false;
        syncOpLogMode();
      }
      if (wasVisible) notifyLayoutChange();
      return;
    }

    const becameVisible = !opLogVisible;
    opLogVisible = true;
    opLogPanel.classList.remove("ui-hidden");
    const isTerminal = hasCommandLogLines(rawLog) || rawLog.some((l) => l.kind === "output");
    opLogPanel.classList.toggle("op-log-terminal", isTerminal);
    opLogIsTerminal = isTerminal;

    // Auto-open ONLY for a pending command decision in challenge mode; collapse again after answered if auto-opened.
    // Walkthrough NEVER auto-opens the terminal / operation log.
    const hasPendingCommandDecision =
      currentMode === "challenge" && snapshot.pendingDecision?.style === "command";
    if (hasPendingCommandDecision) {
      if (!opLogOpen) {
        opLogOpen = true;
        opLogAutoOpened = true;
        syncOpLogMode();
        syncDecisionTerminalStack();
        notifyLayoutChange();
      }
    } else if (opLogAutoOpened) {
      opLogOpen = false;
      opLogAutoOpened = false;
      syncOpLogMode();
      syncDecisionTerminalStack();
      notifyLayoutChange();
    }

    const opName = snapshot.vocabulary.operation;
    const titleLabel = isTerminal
      ? opName
        ? `${opName} Terminal`
        : "Admin Terminal"
      : opName
        ? `${opName} Log`
        : "Operation Log";
    opLogTitleText.textContent = titleLabel;
    opLogStripTitle.textContent = titleLabel;

    const knownNodeIds = snapshot.nodes.filter(isJoinedNode).map((n) => n.name);
    const rows = summarizeOperationLog(rawLog, knownNodeIds);
    const activeDecisionPrompt =
      snapshot.pendingDecision?.style === "command" ? snapshot.pendingDecision.shellPrompt : undefined;
    const sessions = isTerminal ? summarizeTerminalSessions(rows, activeDecisionPrompt) : [];
    const isMultiHost = isTerminal && sessions.length > 1;

    if (selectedOpLogHost !== "all" && !sessions.some((s) => s.hostId === selectedOpLogHost)) {
      selectedOpLogHost = "all";
    }

    const activeSession = sessions.find((s) => s.isActive) ?? sessions[sessions.length - 1];
    if (isTerminal && activeSession) {
      opLogActiveHostBadge.classList.remove("ui-hidden");
      opLogActiveHostBadge.style.borderColor = activeSession.accentColor;
      opLogActiveHostBadge.style.color = activeSession.accentColor;
      opLogActiveHostBadge.replaceChildren(createIcon("server"), el("span", undefined, activeSession.label));
      opLogActiveHostBadge.title = `Active terminal host: ${activeSession.label}`;

      opLogStripHostBadge.classList.remove("ui-hidden");
      opLogStripHostBadge.style.borderColor = activeSession.accentColor;
      opLogStripHostBadge.style.color = activeSession.accentColor;
      opLogStripHostBadge.textContent = activeSession.label;
    } else {
      opLogActiveHostBadge.classList.add("ui-hidden");
      opLogStripHostBadge.classList.add("ui-hidden");
    }

    opLogHostTabs.classList.toggle("ui-hidden", !isMultiHost);

    const warningCount = rows.filter((r) => r.level === "warning").length;
    const errorCount = rows.filter((r) => r.level === "error").length;
    const lineCountLabel = `${rows.length} line${rows.length === 1 ? "" : "s"}`;
    opLogCountBadge.textContent = lineCountLabel;
    opLogStripCount.textContent = lineCountLabel;

    opLogWarningBadge.classList.toggle("ui-hidden", warningCount === 0);
    opLogStripWarn.classList.toggle("ui-hidden", warningCount === 0);
    if (warningCount > 0) {
      opLogWarningBadge.replaceChildren(
        createIcon("warning"),
        el("span", undefined, `${warningCount} warning${warningCount === 1 ? "" : "s"}`),
      );
      opLogStripWarn.replaceChildren(createIcon("warning"), el("span", undefined, String(warningCount)));
    }
    opLogErrorBadge.classList.toggle("ui-hidden", errorCount === 0);
    opLogStripErr.classList.toggle("ui-hidden", errorCount === 0);
    if (errorCount > 0) {
      opLogErrorBadge.replaceChildren(
        createIcon("error"),
        el("span", undefined, `${errorCount} error${errorCount === 1 ? "" : "s"}`),
      );
      opLogStripErr.replaceChildren(createIcon("error"), el("span", undefined, String(errorCount)));
    }

    const head = rows[0];
    const tail = rows[rows.length - 1];
    const sessionsSig = sessions
      .map((s) => `${s.hostId}:${s.lineCount}:${s.commandCount}:${s.warningCount}:${s.errorCount}:${s.isActive ? 1 : 0}`)
      .join(",");
    const nextKey = [
      titleLabel,
      isTerminal,
      selectedOpLogHost,
      opLogSearchQuery,
      sessionsSig,
      rows.length,
      warningCount,
      errorCount,
      head?.atText ?? "",
      head?.text ?? "",
      tail?.atText ?? "",
      tail?.kind ?? "",
      tail?.shellPrompt ?? "",
      tail?.level ?? "",
      tail?.text ?? "",
    ].join("|");
    if (nextKey === lastOpLogKey && lastOpLogCount === rows.length) {
      if (becameVisible) notifyLayoutChange();
      return;
    }
    lastOpLogKey = nextKey;
    lastOpLogCount = rows.length;

    // Update collapsed 1-line strip newest line preview (preserving command prompt)
    opLogStripPreview.classList.toggle("op-log-strip-preview-warning", tail?.level === "warning");
    opLogStripPreview.classList.toggle("op-log-strip-preview-error", tail?.level === "error");
    if (!tail) {
      opLogStripPreview.replaceChildren(el("span", "op-log-empty", "Waiting for task output…"));
    } else if (tail.kind === "command") {
      opLogStripPreview.replaceChildren(
        el("span", "op-log-prompt", tail.shellPrompt ?? "$"),
        el("span", "op-log-command-text", tail.text),
      );
    } else {
      const firstLine = tail.text.split("\n")[0] ?? tail.text;
      opLogStripPreview.replaceChildren(el("span", "op-log-text", firstLine));
    }

    if (becameVisible) {
      notifyLayoutChange();
    }

    if (isMultiHost) {
      const tabFrags = document.createDocumentFragment();
      const allBtn = el(
        "button",
        `op-log-host-tab${selectedOpLogHost === "all" ? " op-log-host-tab-active" : ""}`,
      );
      allBtn.type = "button";
      allBtn.setAttribute("role", "tab");
      allBtn.setAttribute("aria-selected", String(selectedOpLogHost === "all"));
      allBtn.setAttribute("data-host-tab", "all");
      allBtn.append(
        el("span", undefined, "All hosts"),
        el("span", "op-log-host-tab-count ui-mono", String(rows.length)),
      );
      allBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(allBtn, ev);
        selectedOpLogHost = "all";
        lastOpLogKey = "";
        if (lastSnapshot) renderOperationLog(lastSnapshot);
      });
      tabFrags.appendChild(allBtn);

      for (const session of sessions) {
        const isSelected = selectedOpLogHost === session.hostId;
        const tabBtn = el(
          "button",
          `op-log-host-tab${isSelected ? " op-log-host-tab-active" : ""}${session.isActive ? " op-log-host-tab-live" : ""}`,
        );
        tabBtn.type = "button";
        tabBtn.setAttribute("role", "tab");
        tabBtn.setAttribute("aria-selected", String(isSelected));
        tabBtn.setAttribute("data-host-tab", session.hostId);
        tabBtn.title = `${session.label}: ${session.commandCount} command${session.commandCount === 1 ? "" : "s"}${session.isActive ? " (active)" : ""}`;
        if (isSelected) {
          tabBtn.style.borderColor = session.accentColor;
        }

        const dot = el("span", "op-log-host-dot");
        dot.style.backgroundColor = session.accentColor;
        tabBtn.append(dot, el("span", "ui-mono", session.label));
        if (session.commandCount > 0) {
          tabBtn.appendChild(el("span", "op-log-host-tab-count ui-mono", String(session.commandCount)));
        }
        if (session.errorCount > 0) {
          const errDot = el("span", "op-log-host-tab-alert");
          errDot.style.color = STATUS_COLORS.failed;
          errDot.appendChild(createIcon("error"));
          tabBtn.appendChild(errDot);
        } else if (session.warningCount > 0) {
          const warnDot = el("span", "op-log-host-tab-alert");
          warnDot.style.color = STATUS_COLORS.cordoned;
          warnDot.appendChild(createIcon("warning"));
          tabBtn.appendChild(warnDot);
        }

        tabBtn.addEventListener("click", (ev) => {
          blurOnMouseClick(tabBtn, ev);
          selectedOpLogHost = session.hostId;
          lastOpLogKey = "";
          if (lastSnapshot) renderOperationLog(lastSnapshot);
        });
        tabFrags.appendChild(tabBtn);
      }
      opLogHostTabs.replaceChildren(tabFrags);
    } else {
      opLogHostTabs.replaceChildren();
    }

    const hostFilteredRows =
      isMultiHost && selectedOpLogHost !== "all"
        ? rows.filter((r) => r.hostId === selectedOpLogHost)
        : rows;
    const visibleRows = opLogSearchQuery
      ? hostFilteredRows.filter(
          (r) =>
            r.text.toLowerCase().includes(opLogSearchQuery) ||
            (r.shellPrompt && r.shellPrompt.toLowerCase().includes(opLogSearchQuery)),
        )
      : hostFilteredRows;

    const fragments = document.createDocumentFragment();
    if (visibleRows.length === 0) {
      fragments.appendChild(
        el(
          "div",
          "op-log-empty",
          isMultiHost && selectedOpLogHost !== "all"
            ? `No commands yet on ${selectedOpLogHost}...`
            : "Waiting for task output...",
        ),
      );
    } else {
      let prevHostId: string | undefined;
      // Oldest at top, newest at bottom so fresh streaming lines stay visible at the bottom.
      for (const rowVm of visibleRows) {
        if (
          isMultiHost &&
          selectedOpLogHost === "all" &&
          rowVm.kind === "command" &&
          rowVm.hostId &&
          rowVm.hostId !== prevHostId
        ) {
          const divider = el("div", "op-log-host-divider");
          if (rowVm.hostAccentColor) {
            divider.style.borderLeftColor = rowVm.hostAccentColor;
            divider.style.color = rowVm.hostAccentColor;
          }
          divider.append(
            createIcon("server"),
            el("span", "ui-mono", rowVm.hostLabel ?? rowVm.hostId),
          );
          fragments.appendChild(divider);
        }
        if (rowVm.hostId) {
          prevHostId = rowVm.hostId;
        }

        const levelClass =
          rowVm.level === "error"
            ? " op-log-line-error"
            : rowVm.level === "warning"
              ? " op-log-line-warning"
              : "";
        const kindClass =
          rowVm.kind === "command"
            ? " op-log-line-command"
            : rowVm.kind === "output"
              ? " op-log-line-output"
              : "";
        const rowEl = el("div", `op-log-line${kindClass}${levelClass}`);
        if (rowVm.hostId) {
          rowEl.setAttribute("data-host-id", rowVm.hostId);
        }

        if (rowVm.kind === "command") {
          if (isMultiHost && rowVm.hostAccentColor && rowVm.level === "info") {
            rowEl.style.borderLeftColor = rowVm.hostAccentColor;
          }
          rowEl.appendChild(el("span", "op-log-clock", rowVm.atText));
          if (isMultiHost && rowVm.hostId) {
            const hostBadge = el("span", "op-log-host-badge ui-mono", rowVm.hostLabel ?? rowVm.hostId);
            if (rowVm.hostAccentColor) {
              hostBadge.style.borderColor = rowVm.hostAccentColor;
              hostBadge.style.color = rowVm.hostAccentColor;
            }
            rowEl.appendChild(hostBadge);
          }
          rowEl.appendChild(el("span", "op-log-prompt", rowVm.shellPrompt ?? "$"));
          rowEl.appendChild(el("span", "op-log-command-text", rowVm.text));
        } else {
          if (isMultiHost && rowVm.hostAccentColor && rowVm.level === "info") {
            rowEl.style.borderLeft = `2px solid ${rowVm.hostAccentColor}`;
          }
          if (rowVm.level === "error" || rowVm.level === "warning") {
            const iconWrap = el("span", "op-log-level-icon");
            iconWrap.appendChild(createIcon(rowVm.icon));
            rowEl.appendChild(iconWrap);
          }
          rowEl.appendChild(el("span", "op-log-clock", rowVm.atText));
          rowEl.appendChild(el("span", "op-log-text", rowVm.text));
        }
        fragments.appendChild(rowEl);
      }
    }

    opLogList.replaceChildren(fragments);
    const box = opLogList as unknown as { scrollTop?: number; scrollHeight?: number };
    if (typeof box.scrollHeight === "number") {
      box.scrollTop = box.scrollHeight;
    }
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
      if (row.isVm) {
        nameWrap.appendChild(el("span", "debrief-vm-tag ui-mono", "VM"));
        if (row.migrationsLast24h !== undefined && row.migrationsLast24h > 0) {
          const migPill = el("span", "debrief-vm-mig ui-mono", `${row.migrationsLast24h}×`);
          migPill.title = `${row.migrationsLast24h} live migration${row.migrationsLast24h === 1 ? "" : "s"} in last 24h`;
          nameWrap.appendChild(migPill);
        }
        if (row.launcherOutdated) {
          const outPill = el("span", "debrief-vm-outdated ui-mono", "Outdated");
          outPill.title = "Still running outdated virt-launcher image";
          nameWrap.appendChild(outPill);
        }
      }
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
    const sloTableWrap = el("div", "slo-table-wrap");
    sloTableWrap.appendChild(table);
    sloCard.appendChild(sloTableWrap);

    const mistakesCard = el("section", "debrief-card");
    mistakesCard.appendChild(el("h2", "debrief-card-title", `Mistakes & Admin Notes (${vm.mistakes.length})`));
    if (vm.mistakes.length === 0) {
      const cleanBox = el("div", "health-empty");
      cleanBox.append(createIcon("check"), el("span", undefined, "Zero mistakes recorded — optimal operational choices."));
      mistakesCard.appendChild(cleanBox);
    } else {
      const mistakesList = el("div", "debrief-mistakes-list");
      for (const m of vm.mistakes) {
        const item = el("div", "mistake-item");
        const head = el("div", "hud-panel-title-group");
        head.append(
          createIcon("warning"),
          el("strong", undefined, m.prompt ?? m.decisionId),
        );
        item.append(head, el("div", undefined, m.note));
        mistakesList.appendChild(item);
      }
      mistakesCard.appendChild(mistakesList);
    }

    grid.append(sloCard, mistakesCard);
    container.appendChild(grid);

    // Debrief sections
    if (vm.sections.length > 0) {
      const sectionsWrap = el("div", "debrief-sections-grid");
      const isWideFlags = vm.sections.map(
        (sec) => sec.body.includes("\n") || sec.body.includes(" → "),
      );
      vm.sections.forEach((sec, idx) => {
        const isPre = isWideFlags[idx] ?? false;
        const prevWide = idx === 0 || Boolean(isWideFlags[idx - 1]);
        const nextWide = idx === vm.sections.length - 1 || Boolean(isWideFlags[idx + 1]);
        const isFullWidth = isPre || (prevWide && nextWide);
        const noteCard = el(
          "article",
          `debrief-note-card${isFullWidth ? " debrief-note-card-multiline" : ""}`,
        );
        const bodyEl = el("p", isPre ? "debrief-note-body-pre ui-mono" : undefined, sec.body);
        noteCard.append(el("h3", undefined, sec.title), bodyEl);
        sectionsWrap.appendChild(noteCard);
      });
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
    if (screen === "title") {
      catalog.handleKeyDown(e);
      return;
    }

    const target = e.target as HTMLElement | null;
    const tagName = target?.tagName?.toUpperCase() ?? "";
    const isTypingTarget =
      tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT" || Boolean(target?.isContentEditable);

    const activeCommandDecision =
      screen === "run" &&
      !decisionMinimized &&
      lastSnapshot?.pendingDecision?.style === "command"
        ? lastSnapshot.pendingDecision
        : null;

    const isDecisionButton = Boolean(target && decisionDialog.contains(target) && tagName === "BUTTON");
    const isPeekButton = Boolean(isDecisionButton && target?.classList.contains("decision-peek-btn"));
    const hasDecisionFocus = activeCommandDecision ? isPeekButton : isDecisionButton;

    const scenarios = currentLesson?.scenarios ?? [];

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
      commandDecisionOptionCount: activeCommandDecision ? activeCommandDecision.options.length : 0,
    });

    if (!action) return;
    e.preventDefault();

    switch (action.type) {
      case "toggle-fullscreen":
        void toggleFullscreen();
        break;
      case "exit-to-title":
        if (viewSettingsOpen || helpPopoverOpen || captionGlossaryOpen || phasesPopoverOpen) {
          viewSettingsOpen = false;
          helpPopoverOpen = false;
          captionGlossaryOpen = false;
          phasesPopoverOpen = false;
          phasesPopoverPinned = false;
          syncViewSettingsPopover();
          syncHelpPopover();
          syncCaptionGlossaryPopover();
          syncPhasesPopover();
        } else {
          cb.onExitToTitle();
        }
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
      case "toggle-auto-follow":
        cb.onToggleAutoFollow();
        break;
      case "toggle-network-overlay":
        handleToggleNetworkOverlay();
        break;
      case "toggle-captions":
        handleCycleCaptionMode();
        break;
      case "toggle-left-panel":
        toggleLeftPanelExpand();
        break;
      case "toggle-right-panel":
        toggleRightPanelExpand();
        break;
      case "toggle-operation-log":
        toggleOpLogExpand();
        break;
      case "cycle-text-size":
        setTextSize(cycleTextSize(textSize));
        break;
      case "cycle-room-style":
        setRoomStyle(cycleRoomStyle(roomStyle), true);
        break;
      case "toggle-view-settings":
        helpPopoverOpen = false;
        syncHelpPopover();
        viewSettingsOpen = !viewSettingsOpen;
        syncViewSettingsPopover();
        break;
      case "toggle-help":
        viewSettingsOpen = false;
        syncViewSettingsPopover();
        helpPopoverOpen = !helpPopoverOpen;
        syncHelpPopover();
        break;
      case "select-scenario":
        currentScenarioId = action.scenarioId;
        renderScenarioSelect();
        cb.onSelectScenario(action.scenarioId);
        break;
      case "decision-move":
        if (activeCommandDecision && activeCommandDecision.options.length > 0) {
          const len = activeCommandDecision.options.length;
          commandSelectedIndex = ((commandSelectedIndex + action.delta) % len + len) % len;
          syncCommandOptionSelection(true);
        }
        break;
      case "decision-confirm":
        if (activeCommandDecision) {
          const chosen = activeCommandDecision.options[commandSelectedIndex];
          if (chosen) {
            cb.onAction({ type: "choose", decisionId: activeCommandDecision.id, optionId: chosen.id });
          }
        }
        break;
      case "decision-pick":
        if (activeCommandDecision) {
          const chosen = activeCommandDecision.options[action.index];
          if (chosen) {
            commandSelectedIndex = action.index;
            syncCommandOptionSelection();
            cb.onAction({ type: "choose", decisionId: activeCommandDecision.id, optionId: chosen.id });
          }
        }
        break;
    }
  };

  const onFullscreenChange = (): void => {
    syncFullscreenButton();
  };

  const onDocumentClick = (ev: MouseEvent): void => {
    if (screen !== "run") return;
    const target = ev.target as Node | null;
    if (viewSettingsOpen && target && !viewSettingsWrap.contains(target)) {
      viewSettingsOpen = false;
      syncViewSettingsPopover();
    }
    if (helpPopoverOpen && target && !viewSettingsWrap.contains(target)) {
      helpPopoverOpen = false;
      syncHelpPopover();
    }
    if (captionGlossaryOpen && target && !captionTitleActions.contains(target)) {
      captionGlossaryOpen = false;
      syncCaptionGlossaryPopover();
    }
    if (phasesPopoverPinned && target && !timelineWrap.contains(target)) {
      phasesPopoverPinned = false;
      phasesPopoverOpen = false;
      syncPhasesPopover();
    }
  };

  const onWindowResize = (): void => {
    if (screen === "run") {
      notifyLayoutChange();
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("click", onDocumentClick);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", onWindowResize);
  }

  syncLeftPanelMode();
  syncRightPanelMode();
  syncOpLogMode();
  syncCameraPresetButtons();
  syncNetworkOverlayButton();
  syncFullscreenButton();
  syncViewSettingsControls();
  renderPlaybackControls(lastPlayback);

  // ---------------------------------------------------------------------------
  // Public UIController API
  // ---------------------------------------------------------------------------

  return {
    showTitle(nextLessons: LessonDefinition[]): void {
      clearFollowNotice();
      clearRestoreNotice();
      clearRoomNotice();
      viewSettingsOpen = false;
      helpPopoverOpen = false;
      captionGlossaryOpen = false;
      phasesPopoverOpen = false;
      phasesPopoverPinned = false;
      syncViewSettingsPopover();
      syncHelpPopover();
      syncCaptionGlossaryPopover();
      syncPhasesPopover();
      lessons = nextLessons;
      const returnTarget =
        hasRunToReturnTo && currentLesson
          ? { lessonId: currentLesson.id, scenarioId: currentScenarioId }
          : null;
      hasRunToReturnTo = false;
      setScreen("title");
      catalog.show(lessons, returnTarget);
    },

    startRun(lesson: LessonDefinition, mode: Mode, scenarioId: Id): void {
      const isFreshRun = screen === "title" || currentMode !== mode || currentLesson?.id !== lesson.id;
      currentLesson = lesson;
      currentMode = mode;
      currentScenarioId = scenarioId;
      hasRunToReturnTo = true;
      catalog.rememberRun(lesson.id, scenarioId);
      if (!lessons.some((l) => l.id === lesson.id)) {
        lessons = [lesson, ...lessons];
      }
      if (isFreshRun) {
        activeCameraPreset = "room";
        syncCameraPresetButtons();
        if (!leftPanelUserSet) {
          leftPanelMode = getDefaultSidePanelMode();
        }
        if (!rightPanelUserSet) {
          rightPanelMode = getDefaultSidePanelMode();
        }
        networkOverlayExplicit = false;
        networkOverlayOn = false;
        syncLeftPanelMode();
        syncRightPanelMode();
        syncNetworkOverlayButton();
      }
      opLogAutoOpened = false;
      opLogOpen = loadViewPreferences().terminalOpen;
      opLogVisible = false;
      opLogSearchQuery = "";
      opLogSearchInput.value = "";
      syncOpLogMode();
      viewSettingsOpen = false;
      helpPopoverOpen = false;
      captionGlossaryOpen = false;
      captionMoreExpanded = false;
      phasesPopoverOpen = false;
      phasesPopoverPinned = false;
      lastCaptionSig = "";
      lastCaptionTermWord = "";
      syncViewSettingsPopover();
      syncHelpPopover();
      syncCaptionGlossaryPopover();
      syncPhasesPopover();
      cameraButtons.get("storage")?.classList.add("ui-hidden");
      opLogIsTerminal = false;
      selectedOpLogHost = "all";
      lastRestoredBackupId = null;
      clearRestoreNotice();
      commandDecisionId = "";
      commandSelectedIndex = 0;
      commandOptionButtons = [];
      eventLog.length = 0;
      lastEventLogVersion = -1;
      decisionPrompts.clear();
      toggledLargeGroups.clear();
      expandedTrustLinkGroups.clear();
      certTimelineCollapsed = false;
      vmsCollapsed = false;
      vmFilter = "all";
      migrationsCollapsed = false;
      cwCollapsed = false;
      netDevicesCollapsed = false;
      netBondsCollapsed = false;
      storagePanelState.osdsCollapsed = false;
      storagePanelState.toggledChecks.clear();
      selfHealPanelState.workersCollapsed = false;
      selfHealPanelState.hostsCollapsed = false;
      selfHealPanelState.alertsCollapsed = false;
      capacityPanelState.nodesCollapsed = false;
      capacityPanelState.pendingCollapsed = false;
      capacityPanelState.hpasCollapsed = false;
      capacityPanelState.failedPodsCollapsed = false;
      capacityPanelState.quotasCollapsed = false;
      capacityPanelState.priorityCollapsed = false;
      capacityPanelState.tokensCollapsed = false;
      capacityPanelState.glossaryCollapsed = true;
      lastComponentsKey = "";
      lastCertsKey = "";
      lastNetworkKey = "";
      lastStorageKey = "";
      lastSelfHealKey = "";
      lastSelfHealSecond = -1;
      lastCapacityKey = "";
      lastCapacitySecond = -1;
      lastVmsKey = "";
      lastMigrationsKey = "";
      lastTrustLinksKey = "";
      lastDatastoreKey = "";
      lastGroupsKey = "";
      lastAlertsKey = "";
      lastWorkloadsKey = "";
      lastOpLogKey = "";
      lastOpLogCount = -1;
      lastPhasesKey = "";
      lastBackupsKey = "";
      lastDecisionKey = "";
      lastScenarioSelectKey = "";
      hudLayer.classList.remove("hud-has-certs", "hud-has-virt", "hud-has-network", "hud-has-storage", "hud-has-selfheal", "hud-has-capacity", "hud-terminal-open");
      leftPanel.classList.remove("hud-panel-certs", "hud-panel-virt", "hud-panel-network", "hud-panel-storage", "hud-panel-selfheal", "hud-panel-capacity");
      certsPanelWrap.classList.add("ui-hidden");
      leftCertsBadge.classList.add("ui-hidden");
      networkPanelWrap.classList.add("ui-hidden");
      leftNetBadge.classList.add("ui-hidden");
      storagePanelWrap.classList.add("ui-hidden");
      leftStorageBadge.classList.add("ui-hidden");
      selfHealPanelWrap.classList.add("ui-hidden");
      leftSelfHealBadge.classList.add("ui-hidden");
      capacityPanelWrap.classList.add("ui-hidden");
      leftCapacityBadge.classList.add("ui-hidden");
      topSelfHealBadge.classList.add("ui-hidden");
      versionMetric.classList.remove("ui-hidden");
      healthHeadingText.textContent = "Update Health";
      vmsSection.classList.add("ui-hidden");
      migrationsSection.classList.add("ui-hidden");
      trustLinksSection.classList.add("ui-hidden");
      workloadsSection.classList.remove("ui-hidden");
      leftSubHeader.classList.remove("ui-hidden");
      cpSummaryBox.classList.remove("ui-hidden");
      compGroupsContainer.classList.remove("ui-hidden");
      leftTitle.textContent = "Control Plane";
      datastoreCard.classList.add("ui-hidden");
      timelineBackups.classList.add("ui-hidden");
      opLogPanel.classList.add("ui-hidden");
      opLogPanel.classList.remove("op-log-terminal");
      opLogHostTabs.classList.add("ui-hidden");
      opLogActiveHostBadge.classList.add("ui-hidden");
      renderEventLog();
      renderScenarioSelect();
      setScreen("run");
      notifyLayoutChange();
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

      if (!networkOverlayExplicit) {
        const defaultOn = resolveNetworkOverlayDefault(snapshot);
        if (defaultOn !== networkOverlayOn) {
          networkOverlayOn = defaultOn;
          syncNetworkOverlayButton();
        }
      }
      syncStorageCameraButton(snapshot);
      renderScenarioSelect();
      renderTopBar(snapshot);
      if (snapshot.certificates && snapshot.certificates.length > 0) {
        renderCertificates(snapshot);
      } else {
        renderCertificates(snapshot);
        renderComponents(snapshot);
      }
      renderDatastore(snapshot);
      renderNetworkPanel(snapshot);
      renderStoragePanel(snapshot);
      renderSelfHealPanel(snapshot);
      renderCapacityPanel(snapshot);
      renderVirtualMachines(snapshot);
      renderTrustLinks(snapshot);
      renderGroups(snapshot);
      renderAlerts(snapshot);
      renderMigrations(snapshot);
      renderWorkloads(snapshot);
      updateSidePanelStatusDots(snapshot);
      renderDecision(snapshot);
      renderOperationLog(snapshot);
      syncDecisionTerminalStack();
      renderBackups(snapshot);
      renderCaptionAndTimeline(snapshot, playback);
      renderPlaybackControls(playback);
      renderEventLog();
    },

    handleEvents(events: SimEvent[]): void {
      if (events.length === 0) return;
      const vocab = lastSnapshot?.vocabulary;
      let restoredBackupChanged = false;
      for (const ev of events) {
        if (ev.type === "decision-required") {
          decisionPrompts.set(ev.decision.id, ev.decision.prompt);
        }
        if (ev.type === "cluster-restored") {
          lastRestoredBackupId = ev.backupId;
          restoredBackupChanged = true;
          const backupLabel =
            lastSnapshot?.backups?.find((b) => b.id === ev.backupId)?.label ?? ev.backupId;
          const workloadNameById = new Map(
            (lastSnapshot?.workloads ?? currentLesson?.cluster.workloads ?? []).map((w) => [w.id, w.name]),
          );
          const removedNames = ev.removedWorkloadIds.map((id) => workloadNameById.get(id) ?? id);
          if (screen === "run") {
            showRestoreNotice(backupLabel, removedNames);
          }
        }
        eventLog.push({
          atText: formatClock(ev.at),
          summary: formatSimEventSummary(ev, vocab),
        });
      }
      if (eventLog.length > 50) {
        eventLog.splice(0, eventLog.length - 50);
      }
      lastEventLogVersion = -1;
      if (screen === "run") {
        renderEventLog();
        if (restoredBackupChanged && lastSnapshot) {
          lastBackupsKey = "";
          renderBackups(lastSnapshot);
        }
      }
    },

    showFollowNotice,
    clearFollowNotice,
    showRoomNotice,
    clearRoomNotice,
    setNetworkOverlay,
    setRoomStyleDisplay,
    getSafeViewportInsets,

    showDebrief(report: ScoreReport): void {
      setScreen("debrief");
      renderDebriefScreen(report);
    },

    dispose(): void {
      clearFollowNotice();
      clearRestoreNotice();
      clearRoomNotice();
      if (opLogCopyTimer !== null) {
        clearTimeout(opLogCopyTimer);
        opLogCopyTimer = null;
      }
      if (layoutRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(layoutRafId);
        layoutRafId = null;
      }
      onOpLogResizeEnd();
      if (typeof document !== "undefined") {
        document.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("fullscreenchange", onFullscreenChange);
        document.removeEventListener("click", onDocumentClick);
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("resize", onWindowResize);
      }
      catalog.dispose();
      shell.remove();
    },
  };
}
