import type { Id, LessonActivity, LessonDefinition, Mode } from "../../core/contracts";
import { getLessonArtworkAlt, renderLessonArtwork } from "../art";
import { createIcon } from "../icons";
import "./catalog.css";
import {
  ACTIVITY_CHIPS,
  LEVEL_CHIPS,
  SHORTCUT_GROUPS,
  createEmptyFilters,
  filterLessons,
  findStarterLesson,
  formatLessonMeta,
  getPlatformChipOptions,
  hasActiveFilters,
  resolveLessonCatalog,
  type CatalogFilters,
  type LessonLevel,
} from "./model";

export interface CatalogReturnTarget {
  lessonId: Id;
  scenarioId: Id;
}

export interface CatalogControllerOptions {
  sourceUrl: string;
  onStartLesson(lessonId: Id, mode: Mode, scenarioId: Id): void;
  onToggleFullscreen(): void;
}

export interface CatalogController {
  show(lessons: LessonDefinition[], returnTarget?: CatalogReturnTarget | null): void;
  rememberRun(lessonId: Id, scenarioId: Id): void;
  syncFullscreen(isFullscreen: boolean): void;
  handleKeyDown(e: KeyboardEvent): boolean;
  dispose(): void;
}

type CatalogView = "catalog" | "lesson";

const SVG_NS = "http://www.w3.org/2000/svg";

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

function createSearchIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "catalog-search-icon");

  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "11");
  circle.setAttribute("cy", "11");
  circle.setAttribute("r", "7");
  const line = document.createElementNS(SVG_NS, "line");
  line.setAttribute("x1", "20");
  line.setAttribute("y1", "20");
  line.setAttribute("x2", "16.65");
  line.setAttribute("y2", "16.65");

  svg.appendChild(circle);
  svg.appendChild(line);
  return svg;
}

function createLevelTag(level: LessonLevel): HTMLElement {
  const tag = el("span", "catalog-tag catalog-tag-level");
  const filled = level === "Introductory" ? 1 : level === "Intermediate" ? 2 : 3;
  const bars = el("span", "catalog-level-bars");
  bars.setAttribute("aria-hidden", "true");
  for (let i = 1; i <= 3; i += 1) {
    bars.appendChild(
      el(
        "span",
        `catalog-level-bar catalog-level-bar-${i}${i <= filled ? " catalog-level-bar-on" : ""}`,
      ),
    );
  }
  tag.append(bars, el("span", undefined, level));
  return tag;
}

function blurOnMouseClick(btn: HTMLElement, ev: MouseEvent): void {
  if (ev.detail > 0 && typeof btn.blur === "function") {
    btn.blur();
  }
}

function focusSafely(node: HTMLElement | null | undefined): void {
  if (node && typeof node.focus === "function") {
    node.focus();
  }
}

function isInteractiveEnterTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  const tag = target.tagName?.toUpperCase() ?? "";
  if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (typeof target.closest === "function") {
    return Boolean(target.closest("button, a[href], input, textarea, select"));
  }
  return false;
}

function setScrollTopZero(node: HTMLElement): void {
  const scrollable = node as unknown as { scrollTop?: number };
  if (typeof scrollable.scrollTop === "number") {
    scrollable.scrollTop = 0;
  }
}

export function createCatalogController(
  container: HTMLElement,
  options: CatalogControllerOptions,
): CatalogController {
  let lessons: LessonDefinition[] = [];
  let view: CatalogView = "catalog";
  let filters: CatalogFilters = createEmptyFilters();
  let activeLessonId: Id | null = null;
  let selectedScenarioId: Id = "";
  let helpOpen = false;
  let isFullscreen = typeof document !== "undefined" && Boolean(document.fullscreenElement);

  // Live DOM references for in-place updates (preserving input & button focus)
  let helpBtnEl: HTMLButtonElement | null = null;
  let helpCloseBtnEl: HTMLButtonElement | null = null;
  let helpPopoverEl: HTMLElement | null = null;
  let fullscreenBtnEl: HTMLButtonElement | null = null;
  let searchInputEl: HTMLInputElement | null = null;
  let filterStatusEl: HTMLElement | null = null;
  let chipButtons: Array<{
    kind: "platform" | "activity" | "level";
    value: string;
    btn: HTMLButtonElement;
  }> = [];
  let gridHostEl: HTMLElement | null = null;
  let cardButtons = new Map<Id, HTMLButtonElement>();
  let scenarioButtons = new Map<Id, { btn: HTMLButtonElement; stateEl: HTMLElement }>();
  let selectedScenarioLabelEl: HTMLElement | null = null;
  let walkthroughBtnEl: HTMLButtonElement | null = null;
  let challengeBtnEl: HTMLButtonElement | null = null;

  function getActiveLesson(): LessonDefinition | null {
    if (!activeLessonId) return null;
    return lessons.find((l) => l.id === activeLessonId && l.available) ?? null;
  }

  function syncFullscreenControl(): void {
    if (!fullscreenBtnEl) return;
    fullscreenBtnEl.replaceChildren(
      createIcon(isFullscreen ? "exit-fullscreen" : "fullscreen"),
      el("span", undefined, isFullscreen ? "Exit fullscreen" : "Fullscreen"),
      el("kbd", "ui-kbd", "F"),
    );
    fullscreenBtnEl.setAttribute("aria-pressed", String(isFullscreen));
  }

  function syncHelpPopover(moveFocus = false): void {
    if (helpBtnEl) {
      helpBtnEl.setAttribute("aria-expanded", String(helpOpen));
    }
    if (helpPopoverEl) {
      helpPopoverEl.classList.toggle("ui-hidden", !helpOpen);
      if (helpOpen && moveFocus) {
        focusSafely(helpCloseBtnEl ?? helpPopoverEl);
      }
    }
  }

  function closeHelpPopover(restoreFocus = false): void {
    if (!helpOpen) return;
    helpOpen = false;
    syncHelpPopover(false);
    if (restoreFocus) {
      focusSafely(helpBtnEl);
    }
  }

  function toggleHelpPopover(fromKeyboard = false): void {
    helpOpen = !helpOpen;
    syncHelpPopover(helpOpen && fromKeyboard);
    if (!helpOpen && fromKeyboard) {
      focusSafely(helpBtnEl);
    }
  }

  const onDocumentClick = (ev: MouseEvent): void => {
    if (!helpOpen) return;
    const target = ev.target as Node | null;
    if (!target) {
      closeHelpPopover(false);
      return;
    }
    if (helpBtnEl && typeof helpBtnEl.contains === "function" && helpBtnEl.contains(target)) {
      return;
    }
    if (
      helpPopoverEl &&
      typeof helpPopoverEl.contains === "function" &&
      helpPopoverEl.contains(target)
    ) {
      return;
    }
    closeHelpPopover(false);
  };

  if (typeof document !== "undefined") {
    document.addEventListener("click", onDocumentClick);
  }

  function buildHeader(isLessonPage: boolean): HTMLElement {
    const header = el("header", "catalog-header");

    const brand = el("div", "catalog-brand");
    if (isLessonPage) {
      const brandBtn = el("button", "catalog-brand-btn", "Rackline Ops");
      brandBtn.type = "button";
      brandBtn.title = "Return to all lessons";
      brandBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(brandBtn, ev);
        openCatalogView(activeLessonId);
      });
      brand.appendChild(brandBtn);
    } else {
      brand.appendChild(el("h1", "catalog-brand-name", "Rackline Ops"));
    }
    brand.appendChild(
      el("p", "catalog-tagline", "Bare-metal platform operations simulator"),
    );

    const actions = el("div", "catalog-header-actions");

    const sourceLink = el("a", "catalog-header-btn catalog-source-link");
    sourceLink.href = options.sourceUrl;
    sourceLink.target = "_blank";
    sourceLink.rel = "noopener noreferrer";
    sourceLink.title = "Open source under the MIT License (opens GitHub in a new tab)";
    sourceLink.append(
      createIcon("link"),
      el("span", undefined, "Source on GitHub"),
      el("span", "catalog-source-license", "MIT"),
    );

    const helpBtn = el("button", "catalog-header-btn catalog-help-btn", "?");
    helpBtn.type = "button";
    helpBtn.title = "Keyboard shortcuts (?)";
    helpBtn.setAttribute("aria-label", "Keyboard shortcuts");
    helpBtn.setAttribute("aria-haspopup", "dialog");
    helpBtn.setAttribute("aria-expanded", String(helpOpen));
    helpBtn.setAttribute("aria-controls", "catalog-shortcuts-popover");
    helpBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(helpBtn, ev);
      toggleHelpPopover(false);
    });
    helpBtnEl = helpBtn;

    const fsBtn = el("button", "catalog-header-btn catalog-fullscreen-btn");
    fsBtn.type = "button";
    fsBtn.title = "Toggle fullscreen (F)";
    fsBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(fsBtn, ev);
      options.onToggleFullscreen();
    });
    fullscreenBtnEl = fsBtn;
    syncFullscreenControl();

    const popover = el("div", `catalog-help-popover${helpOpen ? "" : " ui-hidden"}`);
    popover.id = "catalog-shortcuts-popover";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "Keyboard shortcuts");
    popover.setAttribute("tabindex", "-1");

    const popHead = el("div", "catalog-help-head");
    popHead.appendChild(el("h2", "catalog-help-title", "Keyboard shortcuts"));
    const closeBtn = el("button", "catalog-help-close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close keyboard shortcuts");
    closeBtn.addEventListener("click", () => {
      closeHelpPopover(true);
    });
    helpCloseBtnEl = closeBtn;
    popHead.appendChild(closeBtn);
    popover.appendChild(popHead);

    for (const group of SHORTCUT_GROUPS) {
      const groupBox = el("div", "catalog-help-group");
      groupBox.appendChild(el("h3", "catalog-help-group-title", group.heading));
      const list = el("ul", "catalog-help-list");
      for (const item of group.items) {
        const li = el("li", "catalog-help-item");
        li.append(
          el("kbd", "ui-kbd catalog-help-key", item.key),
          el("span", undefined, item.description),
        );
        list.appendChild(li);
      }
      groupBox.appendChild(list);
      popover.appendChild(groupBox);
    }
    helpPopoverEl = popover;

    actions.append(sourceLink, helpBtn, fsBtn, popover);
    header.append(brand, actions);
    return header;
  }

  function openLessonView(lesson: LessonDefinition, preferredScenarioId?: Id): void {
    if (!lesson.available) return;
    helpOpen = false;
    view = "lesson";
    activeLessonId = lesson.id;
    if (preferredScenarioId && lesson.scenarios.some((s) => s.id === preferredScenarioId)) {
      selectedScenarioId = preferredScenarioId;
    } else {
      selectedScenarioId = lesson.scenarios[0]?.id ?? "";
    }
    render();
    setScrollTopZero(container);
  }

  function openCatalogView(focusLessonId?: Id | null): void {
    helpOpen = false;
    view = "catalog";
    render();
    setScrollTopZero(container);
    if (focusLessonId) {
      const card = cardButtons.get(focusLessonId);
      if (card && !card.disabled) {
        focusSafely(card);
      }
    }
  }

  function clearAllFilters(focusSearch = false): void {
    filters = createEmptyFilters();
    if (searchInputEl) {
      searchInputEl.value = "";
    }
    syncCatalogFilterChips();
    renderCatalogGridAndStatus();
    if (focusSearch) {
      focusSafely(searchInputEl);
    }
  }

  function syncCatalogFilterChips(): void {
    for (const entry of chipButtons) {
      let active = false;
      if (entry.kind === "platform") {
        active = filters.platform !== null && filters.platform.toLowerCase() === entry.value.toLowerCase();
      } else if (entry.kind === "activity") {
        active = filters.activity === entry.value;
      } else if (entry.kind === "level") {
        active = filters.level === entry.value;
      }
      entry.btn.classList.toggle("catalog-chip-active", active);
      entry.btn.setAttribute("aria-pressed", String(active));
    }
  }

  function renderCatalogCard(lesson: LessonDefinition): HTMLButtonElement {
    const resolved = resolveLessonCatalog(lesson);
    const card = el(
      "button",
      `catalog-card${lesson.available ? "" : " catalog-card-unavailable"}`,
    );
    card.type = "button";
    card.setAttribute("data-lesson-id", lesson.id);
    if (!lesson.available) {
      card.disabled = true;
      card.setAttribute("aria-disabled", "true");
    }

    const artWrap = el("div", "catalog-card-art");
    artWrap.setAttribute("role", "img");
    artWrap.setAttribute("aria-label", getLessonArtworkAlt(lesson));
    artWrap.innerHTML = renderLessonArtwork(lesson, {
      variant: "card",
      className: "catalog-art-svg",
    });

    const body = el("div", "catalog-card-body");

    const chips = el("div", "catalog-card-chips");
    chips.appendChild(el("span", "catalog-tag catalog-tag-platform", resolved.platform));
    if (resolved.level !== null) {
      chips.appendChild(createLevelTag(resolved.level));
    }
    if (!lesson.available) {
      const soonBadge = el("span", "catalog-tag catalog-tag-soon");
      soonBadge.append(createIcon("lock"), el("span", undefined, "Coming soon"));
      chips.appendChild(soonBadge);
    }

    const title = el("h3", "catalog-card-title", lesson.title);
    const summary = el("p", "catalog-card-summary", lesson.summary);
    summary.title = lesson.summary;

    const meta = el("div", "catalog-card-meta", formatLessonMeta(lesson, resolved));

    body.append(chips, title, summary, meta);
    card.append(artWrap, body);

    if (lesson.available) {
      card.addEventListener("click", (ev) => {
        blurOnMouseClick(card, ev);
        openLessonView(lesson);
      });
    }

    return card;
  }

  function renderCatalogGridAndStatus(): void {
    const filtered = filterLessons(lessons, filters);
    const active = hasActiveFilters(filters);

    if (filterStatusEl) {
      filterStatusEl.replaceChildren();
      const countText = active
        ? `Showing ${filtered.length} of ${lessons.length} lessons`
        : `${lessons.length} ${lessons.length === 1 ? "lesson" : "lessons"}`;
      filterStatusEl.appendChild(el("span", "catalog-results-count", countText));
      if (active) {
        const clearBtn = el("button", "catalog-clear-btn", "Clear filters");
        clearBtn.type = "button";
        clearBtn.addEventListener("click", () => {
          clearAllFilters(false);
        });
        filterStatusEl.appendChild(clearBtn);
      }
    }

    if (!gridHostEl) return;
    cardButtons.clear();

    if (filtered.length === 0) {
      const empty = el("div", "catalog-empty");
      empty.append(
        el("h2", "catalog-empty-title", "No lessons match those filters"),
        el(
          "p",
          "catalog-empty-body",
          "Try clearing a filter or searching for another platform or skill.",
        ),
      );
      const resetBtn = el("button", "catalog-clear-btn", "Clear filters");
      resetBtn.type = "button";
      resetBtn.addEventListener("click", () => {
        clearAllFilters(true);
      });
      empty.appendChild(resetBtn);
      gridHostEl.replaceChildren(empty);
      return;
    }

    const grid = el("div", "catalog-grid");
    for (const lesson of filtered) {
      const card = renderCatalogCard(lesson);
      cardButtons.set(lesson.id, card);
      grid.appendChild(card);
    }
    gridHostEl.replaceChildren(grid);
  }

  function renderCatalogView(): void {
    container.setAttribute("aria-label", "Lesson Catalog");
    scenarioButtons.clear();
    selectedScenarioLabelEl = null;
    walkthroughBtnEl = null;
    challengeBtnEl = null;
    chipButtons = [];

    const shell = el("div", "catalog-shell");
    shell.appendChild(buildHeader(false));

    // Intro strip
    const intro = el("section", "catalog-intro");
    intro.setAttribute("aria-label", "Introduction");
    intro.appendChild(
      el(
        "p",
        "catalog-intro-lead",
        "Practice real platform operations on a simulated bare-metal data center.",
      ),
    );

    const starterLesson = findStarterLesson(lessons);
    if (starterLesson) {
      const starterBtn = el("button", "catalog-starter-card");
      starterBtn.type = "button";
      const copy = el("span", "catalog-starter-copy");
      copy.append(
        el("span", "catalog-starter-label", "New here? Start with Lesson 1"),
        el("span", "catalog-starter-sub", starterLesson.title),
      );
      starterBtn.append(copy, el("span", "catalog-starter-arrow", "→"));
      starterBtn.addEventListener("click", (ev) => {
        blurOnMouseClick(starterBtn, ev);
        openLessonView(starterLesson);
      });
      intro.appendChild(starterBtn);
    }
    shell.appendChild(intro);

    // Filter toolbar
    const filterSection = el("section", "catalog-filters");
    filterSection.setAttribute("aria-label", "Filter lessons");

    const searchRow = el("div", "catalog-search-row");
    const searchWrap = el("div", "catalog-search-wrap");
    searchWrap.appendChild(createSearchIcon());

    const searchInput = el("input", "catalog-search-input");
    searchInput.type = "search";
    searchInput.value = filters.query;
    searchInput.placeholder = "Search lessons, platforms, or skills…";
    searchInput.setAttribute("aria-label", "Search lessons");
    searchInput.addEventListener("input", () => {
      filters = { ...filters, query: searchInput.value };
      renderCatalogGridAndStatus();
    });
    searchInputEl = searchInput;
    searchWrap.appendChild(searchInput);

    const statusBox = el("div", "catalog-filter-status");
    filterStatusEl = statusBox;
    searchRow.append(searchWrap, statusBox);
    filterSection.appendChild(searchRow);

    const chipRows = el("div", "catalog-chip-rows");

    // Platform filter chips
    const platformGroup = el("div", "catalog-chip-group");
    platformGroup.setAttribute("role", "group");
    platformGroup.setAttribute("aria-label", "Filter by platform");
    platformGroup.appendChild(el("span", "catalog-chip-group-label", "Platform"));
    for (const platformLabel of getPlatformChipOptions(lessons)) {
      const btn = el("button", "catalog-chip", platformLabel);
      btn.type = "button";
      btn.setAttribute("data-filter-platform", platformLabel);
      btn.addEventListener("click", (ev) => {
        blurOnMouseClick(btn, ev);
        const isSame =
          filters.platform !== null &&
          filters.platform.toLowerCase() === platformLabel.toLowerCase();
        filters = { ...filters, platform: isSame ? null : platformLabel };
        syncCatalogFilterChips();
        renderCatalogGridAndStatus();
      });
      chipButtons.push({ kind: "platform", value: platformLabel, btn });
      platformGroup.appendChild(btn);
    }

    // Activity filter chips
    const activityGroup = el("div", "catalog-chip-group");
    activityGroup.setAttribute("role", "group");
    activityGroup.setAttribute("aria-label", "Filter by activity");
    activityGroup.appendChild(el("span", "catalog-chip-group-label", "Activity"));
    for (const act of ACTIVITY_CHIPS) {
      const btn = el("button", "catalog-chip", act.label);
      btn.type = "button";
      btn.setAttribute("data-filter-activity", act.id);
      btn.addEventListener("click", (ev) => {
        blurOnMouseClick(btn, ev);
        filters = {
          ...filters,
          activity: filters.activity === act.id ? null : (act.id as LessonActivity),
        };
        syncCatalogFilterChips();
        renderCatalogGridAndStatus();
      });
      chipButtons.push({ kind: "activity", value: act.id, btn });
      activityGroup.appendChild(btn);
    }

    // Level filter chips
    const levelGroup = el("div", "catalog-chip-group");
    levelGroup.setAttribute("role", "group");
    levelGroup.setAttribute("aria-label", "Filter by level");
    levelGroup.appendChild(el("span", "catalog-chip-group-label", "Level"));
    for (const level of LEVEL_CHIPS) {
      const btn = el("button", "catalog-chip", level);
      btn.type = "button";
      btn.setAttribute("data-filter-level", level);
      btn.addEventListener("click", (ev) => {
        blurOnMouseClick(btn, ev);
        filters = { ...filters, level: filters.level === level ? null : level };
        syncCatalogFilterChips();
        renderCatalogGridAndStatus();
      });
      chipButtons.push({ kind: "level", value: level, btn });
      levelGroup.appendChild(btn);
    }

    chipRows.append(platformGroup, activityGroup, levelGroup);
    filterSection.appendChild(chipRows);
    shell.appendChild(filterSection);

    // Card grid host
    const gridHost = el("section", "catalog-grid-host");
    gridHost.setAttribute("aria-label", "Lessons");
    gridHostEl = gridHost;
    shell.appendChild(gridHost);

    syncCatalogFilterChips();
    renderCatalogGridAndStatus();

    container.replaceChildren(shell);
  }

  function syncScenarioSelection(): void {
    const activeLesson = getActiveLesson();
    const activeScenario = activeLesson?.scenarios.find((s) => s.id === selectedScenarioId) ?? null;
    for (const [id, entry] of scenarioButtons.entries()) {
      const selected = id === selectedScenarioId;
      entry.btn.classList.toggle("lesson-scenario-selected", selected);
      entry.btn.setAttribute("aria-pressed", String(selected));
      entry.stateEl.textContent = selected ? "Selected" : "";
    }
    if (selectedScenarioLabelEl) {
      selectedScenarioLabelEl.textContent = activeScenario
        ? `Scenario ${activeScenario.hotkey}: ${activeScenario.title}`
        : "";
    }
    const canStart = Boolean(activeLesson && selectedScenarioId);
    if (walkthroughBtnEl) walkthroughBtnEl.disabled = !canStart;
    if (challengeBtnEl) challengeBtnEl.disabled = !canStart;
  }

  function renderLessonView(lesson: LessonDefinition): void {
    container.setAttribute("aria-label", lesson.title);
    searchInputEl = null;
    filterStatusEl = null;
    gridHostEl = null;
    cardButtons.clear();
    chipButtons = [];
    scenarioButtons.clear();

    const resolved = resolveLessonCatalog(lesson);
    if (!lesson.scenarios.some((s) => s.id === selectedScenarioId)) {
      selectedScenarioId = lesson.scenarios[0]?.id ?? "";
    }

    const shell = el("div", "catalog-shell");
    shell.appendChild(buildHeader(true));

    // Back link
    const backRow = el("div", "lesson-back-row");
    const backBtn = el("button", "lesson-back-btn");
    backBtn.type = "button";
    backBtn.append(
      el("span", undefined, "← All lessons"),
      el("kbd", "ui-kbd", "Esc"),
    );
    backBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(backBtn, ev);
      openCatalogView(lesson.id);
    });
    backRow.appendChild(backBtn);
    shell.appendChild(backRow);

    // Hero with artwork header beside text
    const hero = el("section", "lesson-hero");
    const heroText = el("div", "lesson-hero-text");

    const heroChips = el("div", "catalog-card-chips");
    heroChips.appendChild(el("span", "catalog-tag catalog-tag-platform", resolved.platform));
    if (resolved.level !== null) {
      heroChips.appendChild(createLevelTag(resolved.level));
    }

    const heroTitle = el("h1", "lesson-hero-title", lesson.title);
    const heroMeta = el("div", "lesson-hero-meta", formatLessonMeta(lesson, resolved));
    const heroSummary = el("p", "lesson-hero-summary", lesson.summary);
    heroText.append(heroChips, heroTitle, heroMeta, heroSummary);

    const heroArt = el("div", "lesson-hero-art");
    heroArt.setAttribute("role", "img");
    heroArt.setAttribute("aria-label", getLessonArtworkAlt(lesson));
    heroArt.innerHTML = renderLessonArtwork(lesson, {
      variant: "header",
      className: "lesson-art-svg",
    });

    hero.append(heroText, heroArt);
    shell.appendChild(hero);

    // Main body
    const hasOverview = resolved.objectives.length > 0 || resolved.skills.length > 0;
    const body = el("div", `lesson-body${hasOverview ? "" : " lesson-body-single"}`);

    if (hasOverview) {
      const overviewCol = el("div", "lesson-overview-col");

      if (resolved.objectives.length > 0) {
        const objSec = el("section", "lesson-section");
        objSec.appendChild(el("h2", "lesson-section-title", "What you'll learn"));
        const list = el("ul", "lesson-objectives");
        for (const obj of resolved.objectives) {
          const item = el("li", "lesson-objective-item");
          item.append(createIcon("check", "ui-icon lesson-objective-icon"), el("span", undefined, obj));
          list.appendChild(item);
        }
        objSec.appendChild(list);
        overviewCol.appendChild(objSec);
      }

      if (resolved.skills.length > 0) {
        const skillsSec = el("section", "lesson-section");
        skillsSec.appendChild(el("h2", "lesson-section-title", "Skills"));
        const skillsList = el("div", "lesson-skills-list");
        for (const skill of resolved.skills) {
          skillsList.appendChild(el("span", "lesson-skill-chip", skill));
        }
        skillsSec.appendChild(skillsList);
        overviewCol.appendChild(skillsSec);
      }

      body.appendChild(overviewCol);
    }

    const playCol = el("div", "lesson-play-col");

    // Two large play buttons placed above the scenarios list so they stay above the fold
    const actionsSection = el("section", "lesson-section lesson-actions-section");
    const activeScenario = lesson.scenarios.find((s) => s.id === selectedScenarioId) ?? null;
    const actionsHead = el("div", "lesson-section-header");
    actionsHead.appendChild(el("h2", "lesson-section-title", "Start lesson"));
    const selectedLabel = el(
      "span",
      "lesson-selected-scenario-label",
      activeScenario ? `Scenario ${activeScenario.hotkey}: ${activeScenario.title}` : "",
    );
    selectedScenarioLabelEl = selectedLabel;
    actionsHead.appendChild(selectedLabel);
    actionsSection.appendChild(actionsHead);

    const actionsRow = el("div", "lesson-actions");
    const canStart = Boolean(selectedScenarioId);

    const walkthroughBtn = el("button", "lesson-play-btn lesson-play-btn-walkthrough");
    walkthroughBtn.type = "button";
    walkthroughBtn.disabled = !canStart;
    walkthroughBtn.setAttribute("data-start-mode", "walkthrough");
    const wtHead = el("span", "lesson-play-head");
    const wtTitle = el("span", "lesson-play-title");
    wtTitle.append(createIcon("play"), el("span", undefined, "Watch the walkthrough"));
    wtHead.append(wtTitle, el("kbd", "ui-kbd lesson-play-kbd", "Enter"));
    walkthroughBtn.append(
      wtHead,
      el(
        "span",
        "lesson-play-desc",
        "Step through it with captions — good for presenting",
      ),
    );
    walkthroughBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(walkthroughBtn, ev);
      if (!selectedScenarioId) return;
      options.onStartLesson(lesson.id, "walkthrough", selectedScenarioId);
    });
    walkthroughBtnEl = walkthroughBtn;

    const challengeBtn = el("button", "lesson-play-btn lesson-play-btn-challenge");
    challengeBtn.type = "button";
    challengeBtn.disabled = !canStart;
    challengeBtn.setAttribute("data-start-mode", "challenge");
    const chHead = el("span", "lesson-play-head");
    const chTitle = el("span", "lesson-play-title");
    chTitle.append(createIcon("shield"), el("span", undefined, "Take the challenge"));
    chHead.appendChild(chTitle);
    challengeBtn.append(
      chHead,
      el("span", "lesson-play-desc", "You make the calls and get scored"),
    );
    challengeBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(challengeBtn, ev);
      if (!selectedScenarioId) return;
      options.onStartLesson(lesson.id, "challenge", selectedScenarioId);
    });
    challengeBtnEl = challengeBtn;

    actionsRow.append(walkthroughBtn, challengeBtn);
    actionsSection.appendChild(actionsRow);
    playCol.appendChild(actionsSection);

    // Scenarios list
    const scenariosSec = el("section", "lesson-section");
    const scenariosHead = el("div", "lesson-section-header");
    scenariosHead.appendChild(el("h2", "lesson-section-title", "Scenarios"));
    if (lesson.scenarios.length > 1) {
      scenariosHead.appendChild(
        el("span", "lesson-section-hint", `Click or press 1–${Math.min(9, lesson.scenarios.length)}`),
      );
    }
    scenariosSec.appendChild(scenariosHead);

    const scenariosList = el("div", "lesson-scenarios-list");
    scenariosList.setAttribute("role", "group");
    scenariosList.setAttribute("aria-label", "Scenarios");

    for (const sc of lesson.scenarios) {
      const isSelected = sc.id === selectedScenarioId;
      const item = el(
        "button",
        `lesson-scenario-item${isSelected ? " lesson-scenario-selected" : ""}`,
      );
      item.type = "button";
      item.setAttribute("data-scenario-id", sc.id);
      item.setAttribute("data-scenario-hotkey", sc.hotkey);
      item.setAttribute("aria-pressed", String(isSelected));

      const num = el("span", "lesson-scenario-num", sc.hotkey);
      const copy = el("span", "lesson-scenario-copy");
      copy.append(
        el("span", "lesson-scenario-title", sc.title),
        el("span", "lesson-scenario-summary", sc.summary),
      );
      const stateTag = el("span", "lesson-scenario-state", isSelected ? "Selected" : "");

      item.append(num, copy, stateTag);
      item.addEventListener("click", (ev) => {
        blurOnMouseClick(item, ev);
        selectedScenarioId = sc.id;
        syncScenarioSelection();
      });
      scenarioButtons.set(sc.id, { btn: item, stateEl: stateTag });
      scenariosList.appendChild(item);
    }
    scenariosSec.appendChild(scenariosList);
    playCol.appendChild(scenariosSec);

    body.appendChild(playCol);
    shell.appendChild(body);
    container.replaceChildren(shell);
  }

  function render(): void {
    if (view === "lesson") {
      const active = getActiveLesson();
      if (active) {
        renderLessonView(active);
        return;
      }
      view = "catalog";
    }
    renderCatalogView();
  }

  return {
    show(nextLessons: LessonDefinition[], returnTarget?: CatalogReturnTarget | null): void {
      lessons = nextLessons;
      helpOpen = false;
      if (returnTarget) {
        const match = lessons.find((l) => l.id === returnTarget.lessonId && l.available);
        if (match) {
          view = "lesson";
          activeLessonId = match.id;
          selectedScenarioId = match.scenarios.some((s) => s.id === returnTarget.scenarioId)
            ? returnTarget.scenarioId
            : (match.scenarios[0]?.id ?? "");
          render();
          setScrollTopZero(container);
          return;
        }
      }
      view = "catalog";
      activeLessonId = null;
      render();
      setScrollTopZero(container);
    },

    rememberRun(lessonId: Id, scenarioId: Id): void {
      activeLessonId = lessonId;
      selectedScenarioId = scenarioId;
    },

    syncFullscreen(nextIsFullscreen: boolean): void {
      isFullscreen = nextIsFullscreen;
      syncFullscreenControl();
    },

    handleKeyDown(e: KeyboardEvent): boolean {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) {
        return false;
      }

      const target = e.target as HTMLElement | null;
      const tagName = target?.tagName?.toUpperCase() ?? "";
      const isTypingTarget =
        tagName === "INPUT" ||
        tagName === "TEXTAREA" ||
        tagName === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        if (helpOpen) {
          e.preventDefault();
          closeHelpPopover(true);
          return true;
        }
        if (isTypingTarget && searchInputEl && target === searchInputEl) {
          if (filters.query.length > 0) {
            e.preventDefault();
            filters = { ...filters, query: "" };
            searchInputEl.value = "";
            renderCatalogGridAndStatus();
            return true;
          }
          if (typeof searchInputEl.blur === "function") {
            searchInputEl.blur();
          }
          return true;
        }
        if (view === "lesson") {
          e.preventDefault();
          openCatalogView(activeLessonId);
          return true;
        }
        return false;
      }

      if (isTypingTarget) {
        return false;
      }

      if (e.key === "?") {
        e.preventDefault();
        toggleHelpPopover(true);
        return true;
      }

      if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        options.onToggleFullscreen();
        return true;
      }

      if (helpOpen) {
        return false;
      }

      if (view === "lesson") {
        const activeLesson = getActiveLesson();
        if (!activeLesson) return false;

        if (e.key >= "1" && e.key <= "9") {
          const match = activeLesson.scenarios.find((s) => s.hotkey === e.key);
          if (match) {
            e.preventDefault();
            selectedScenarioId = match.id;
            syncScenarioSelection();
            return true;
          }
        }

        if (e.key === "Enter") {
          if (isInteractiveEnterTarget(target)) {
            return false;
          }
          if (selectedScenarioId) {
            e.preventDefault();
            options.onStartLesson(activeLesson.id, "walkthrough", selectedScenarioId);
            return true;
          }
        }
      }

      return false;
    },

    dispose(): void {
      if (typeof document !== "undefined") {
        document.removeEventListener("click", onDocumentClick);
      }
      helpBtnEl = null;
      helpCloseBtnEl = null;
      helpPopoverEl = null;
      fullscreenBtnEl = null;
      searchInputEl = null;
      filterStatusEl = null;
      gridHostEl = null;
      cardButtons.clear();
      chipButtons = [];
      scenarioButtons.clear();
      selectedScenarioLabelEl = null;
      walkthroughBtnEl = null;
      challengeBtnEl = null;
    },
  };
}
