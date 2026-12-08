import { STATUS_COLORS } from "../core/contracts";
import { createIcon, type UiIconName } from "./icons";
import type { StorageSummaryViewModel } from "./viewModel";

export interface StoragePanelUiState {
  osdsCollapsed: boolean;
  toggledChecks: Set<string>;
}

export interface StoragePanelHandlers {
  onToggleOsds(): void;
  onToggleCheckDetail(code: string): void;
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

export function buildStoragePanelMemoKey(
  vm: StorageSummaryViewModel,
  state: StoragePanelUiState,
): string {
  return JSON.stringify([
    state.osdsCollapsed,
    Array.from(state.toggledChecks).sort(),
    vm.name,
    vm.health,
    vm.failureDomain,
    vm.replicasLabel,
    vm.flags,
    vm.bucketFlags,
    vm.monitorsSummaryText,
    ...vm.monitors.map((m) => [m.name, m.nodeName, m.inQuorum]),
    ...vm.checks.map((c) => [c.code, c.severity, c.summary, c.detail]),
    vm.usage.usedText,
    vm.usage.pctText,
    vm.usage.nearfullPct,
    vm.usage.backfillfullPct,
    vm.usage.fullPct,
    vm.usage.thresholdStatus,
    vm.pgTotal,
    ...vm.pgStates.map((p) => [p.state, p.count]),
    vm.degradedObjects?.text ?? "",
    vm.recovery
      ? [
          vm.recovery.rateText,
          vm.recovery.objectsText,
          vm.recovery.flowCount,
          vm.recovery.flowPgsTotal,
          ...vm.recovery.flows.map((f) => [f.fromNodeName, f.toNodeName, f.pgs]),
        ]
      : null,
    vm.osdSummaryText,
    ...vm.osds.map((o) => [
      o.id,
      o.host,
      o.rack ?? "",
      o.up,
      o.in,
      o.status,
      o.usedPct,
      o.usedTone,
      o.pgCount ?? -1,
      o.diskHealth ?? "",
    ]),
    ...vm.unassignedDisks.map((d) => [d.id, d.serverName ?? "", d.bay ?? -1, d.health]),
  ]);
}

export function buildStoragePanelContent(
  vm: StorageSummaryViewModel,
  state: StoragePanelUiState,
  handlers: StoragePanelHandlers,
): DocumentFragment {
  const fragments = document.createDocumentFragment();

  // 1. Health & Checks Card
  const healthTone =
    vm.health === "HEALTH_ERR"
      ? "storage-health-err"
      : vm.health === "HEALTH_WARN"
        ? "storage-health-warn"
        : "storage-health-ok";
  const healthCard = el("section", `storage-card storage-health-card ${healthTone}`);
  healthCard.setAttribute("aria-label", "Storage Health");

  const healthTop = el("div", "storage-health-top");
  const clusterNameEl = el("span", "storage-cluster-name ui-mono", vm.name);
  clusterNameEl.title = vm.name;
  const healthBadge = makeBadge(vm.healthIcon, vm.health, vm.healthColor, "storage-health-badge ui-mono");
  healthBadge.setAttribute("data-storage-health", vm.health);
  healthTop.append(clusterNameEl, healthBadge);
  healthCard.appendChild(healthTop);

  const policyRow = el("div", "storage-policy-row ui-mono");
  policyRow.append(
    el("span", "storage-meta-pill", `domain: ${vm.failureDomain}`),
    el("span", "storage-meta-pill", vm.replicasLabel),
  );
  healthCard.appendChild(policyRow);

  // Cluster-wide flags & per-bucket flags (e.g. noout, rack-b: noout)
  if (vm.flags.length > 0 || vm.bucketFlags.length > 0) {
    const flagsRow = el("div", "storage-flags-row ui-mono");
    flagsRow.setAttribute("aria-label", "Storage Flags");
    for (const flag of vm.flags) {
      const fBadge = makeBadge("flag", `flag: ${flag}`, STATUS_COLORS.cordoned, "storage-flag-badge");
      fBadge.setAttribute("data-storage-flag", flag);
      fBadge.title = `Cluster-wide OSD map flag: ${flag}`;
      flagsRow.appendChild(fBadge);
    }
    for (const bf of vm.bucketFlags) {
      const text = `${bf.bucket}: ${bf.flags.join(",")}`;
      const bBadge = makeBadge("flag", text, STATUS_COLORS.cordoned, "storage-bucket-flag-badge");
      bBadge.setAttribute("data-bucket-flag", bf.bucket);
      bBadge.title = `CRUSH bucket flag on ${bf.bucket}: ${bf.flags.join(", ")}`;
      flagsRow.appendChild(bBadge);
    }
    healthCard.appendChild(flagsRow);
  }

  // Health checks (sorted by code)
  if (vm.checks.length > 0) {
    const checksList = el("div", "storage-checks-list");
    for (const check of vm.checks) {
      const hasDetail = check.detail.length > 0;
      const defaultOpen = hasDetail && check.detail.length <= 3;
      const isOpen = state.toggledChecks.has(check.code) ? !defaultOpen : defaultOpen;

      const checkEl = el(
        "div",
        `storage-check-item storage-check-${check.severity === "HEALTH_ERR" ? "err" : "warn"}`,
      );
      checkEl.setAttribute("data-check-code", check.code);
      checkEl.setAttribute("data-check-severity", check.severity);

      const checkHead = el("div", "storage-check-head");
      const codePill = el("span", "storage-check-code ui-mono");
      codePill.style.color = check.color;
      codePill.style.borderColor = check.color;
      codePill.append(createIcon(check.icon), el("span", undefined, `[${check.severityTag}] ${check.code}`));
      checkHead.appendChild(codePill);

      if (hasDetail) {
        const detailToggleBtn = el("button", "storage-check-toggle ui-mono");
        detailToggleBtn.type = "button";
        detailToggleBtn.setAttribute("aria-expanded", String(isOpen));
        detailToggleBtn.setAttribute("data-check-toggle", check.code);
        detailToggleBtn.append(
          createIcon(isOpen ? "chevron-down" : "chevron-right"),
          el("span", undefined, isOpen ? "Hide" : `${check.detail.length} detail${check.detail.length === 1 ? "" : "s"}`),
        );
        detailToggleBtn.addEventListener("click", (ev) => {
          blurOnMouseClick(detailToggleBtn, ev);
          handlers.onToggleCheckDetail(check.code);
        });
        checkHead.appendChild(detailToggleBtn);
      }

      const summaryEl = el("div", "storage-check-summary", check.summary);
      checkEl.append(checkHead, summaryEl);

      if (hasDetail && isOpen) {
        const detailsWrap = el("div", "storage-check-details ui-mono");
        for (const line of check.detail) {
          detailsWrap.appendChild(el("div", "storage-check-detail-line", line));
        }
        checkEl.appendChild(detailsWrap);
      }

      checksList.appendChild(checkEl);
    }
    healthCard.appendChild(checksList);
  }

  fragments.appendChild(healthCard);

  // 2. Cluster Usage Bar with dynamic ratio markers (nearfull / backfillfull / full)
  const usageCard = el("section", `storage-card storage-usage-card storage-usage-${vm.usage.thresholdStatus}`);
  usageCard.setAttribute("aria-label", "Cluster Usage");

  const usageHead = el("div", "storage-sub-header");
  usageHead.append(
    el("span", "storage-sub-title", "Usage"),
    el("span", "storage-usage-numbers ui-mono", `${vm.usage.usedText} (${vm.usage.pctText})`),
  );
  if (vm.usage.thresholdStatus !== "ok") {
    usageHead.appendChild(
      makeBadge(
        vm.usage.thresholdIcon,
        vm.usage.thresholdLabel,
        vm.usage.thresholdColor,
        "storage-threshold-badge",
      ),
    );
  }
  usageCard.appendChild(usageHead);

  const meterWrap = el("div", "storage-usage-meter-wrap");
  const meterTrack = el("div", "storage-usage-track");
  meterTrack.setAttribute("role", "meter");
  meterTrack.setAttribute("aria-label", `Storage cluster usage ${vm.usage.pctText}`);
  meterTrack.setAttribute("aria-valuemin", "0");
  meterTrack.setAttribute("aria-valuemax", "100");
  meterTrack.setAttribute("aria-valuenow", String(Math.round(vm.usage.usedPct)));

  const meterFill = el("div", "storage-usage-fill");
  meterFill.style.width = `${Math.min(100, Math.max(0, vm.usage.usedPct))}%`;
  meterFill.style.backgroundColor = vm.usage.barColor;
  meterTrack.appendChild(meterFill);

  const ratioMarkers: { kind: "nearfull" | "backfillfull" | "full"; pct: number; label: string }[] = [
    { kind: "nearfull", pct: vm.usage.nearfullPct, label: `nearfull ${vm.usage.nearfullPct}%` },
    { kind: "backfillfull", pct: vm.usage.backfillfullPct, label: `backfillfull ${vm.usage.backfillfullPct}%` },
    { kind: "full", pct: vm.usage.fullPct, label: `full ${vm.usage.fullPct}%` },
  ];
  for (const marker of ratioMarkers) {
    const tick = el("span", `storage-ratio-marker storage-ratio-${marker.kind}`);
    tick.style.left = `${marker.pct}%`;
    tick.title = marker.label;
    tick.setAttribute("data-ratio-kind", marker.kind);
    tick.setAttribute("data-ratio-pct", String(marker.pct));
    meterTrack.appendChild(tick);
  }
  meterWrap.appendChild(meterTrack);

  const ratioLegend = el("div", "storage-ratio-legend ui-mono");
  for (const marker of ratioMarkers) {
    const item = el("span", `storage-ratio-legend-item storage-ratio-legend-${marker.kind}`, marker.label);
    ratioLegend.appendChild(item);
  }
  meterWrap.appendChild(ratioLegend);
  usageCard.appendChild(meterWrap);
  fragments.appendChild(usageCard);

  // 3. PG State Breakdown Bar & Degraded Objects
  if (vm.pgTotal > 0 || vm.pgStates.length > 0 || vm.degradedObjects) {
    const pgCard = el("section", "storage-card storage-pgs-card");
    pgCard.setAttribute("aria-label", "Placement Groups");

    const pgHead = el("div", "storage-sub-header");
    pgHead.append(
      el("span", "storage-sub-title", "Placement Groups"),
      el("span", "ui-badge ui-mono storage-pg-total-badge", `${vm.pgTotal} PGs`),
    );
    pgCard.appendChild(pgHead);

    if (vm.pgStates.length > 0 && vm.pgTotal > 0) {
      const pgBar = el("div", "storage-pg-bar");
      pgBar.setAttribute("role", "img");
      pgBar.setAttribute(
        "aria-label",
        vm.pgStates.map((p) => `${p.count} ${p.state}`).join(", "),
      );
      for (const pg of vm.pgStates) {
        const seg = el("span", `storage-pg-seg storage-pg-seg-${pg.tone}`);
        seg.style.width = `${Math.max(0, Math.min(100, pg.pct))}%`;
        seg.style.backgroundColor = pg.color;
        seg.title = `${pg.count} ${pg.state} (${pg.pct}%)`;
        pgBar.appendChild(seg);
      }
      pgCard.appendChild(pgBar);
    }

    if (vm.degradedObjects) {
      const degRow = el("div", "storage-degraded-row ui-mono");
      degRow.setAttribute("data-degraded-objects", String(vm.degradedObjects.degraded));
      degRow.append(createIcon("warning"), el("span", undefined, vm.degradedObjects.text));
      pgCard.appendChild(degRow);
    }

    if (vm.pgStates.length > 0) {
      const pgList = el("div", "storage-pg-list ui-mono");
      for (const pg of vm.pgStates) {
        const row = el("div", `storage-pg-row storage-pg-row-${pg.tone}`);
        const iconSpan = el("span", "storage-pg-icon");
        iconSpan.style.color = pg.color;
        iconSpan.appendChild(createIcon(pg.icon));
        const countEl = el("span", "storage-pg-count", String(pg.count));
        const stateEl = el("span", "storage-pg-state", pg.state);
        row.append(iconSpan, countEl, stateEl);
        pgList.appendChild(row);
      }
      pgCard.appendChild(pgList);
    }

    fragments.appendChild(pgCard);
  }

  // 4. Recovery Rate Readout (shown when recovery is active)
  if (vm.recovery) {
    const recCard = el("section", "storage-card storage-recovery-card");
    recCard.setAttribute("aria-label", "Storage Recovery");

    const recHead = el("div", "storage-sub-header");
    const recTitleWrap = el("span", "hud-panel-title-group");
    recTitleWrap.append(createIcon("working"), el("span", "storage-sub-title", "Recovery"));
    const flowLabel = `${vm.recovery.flowCount} active flow${vm.recovery.flowCount === 1 ? "" : "s"}${
      vm.recovery.flowPgsTotal > 0 ? ` · ${vm.recovery.flowPgsTotal} PGs` : ""
    }`;
    recHead.append(
      recTitleWrap,
      makeBadge("working", flowLabel, "#38bdf8", "storage-recovery-flows-badge ui-mono"),
    );
    recCard.appendChild(recHead);

    const recStats = el("div", "storage-recovery-stats ui-mono");
    recStats.append(
      el("span", "storage-recovery-rate", vm.recovery.rateText),
      el("span", "storage-recovery-sep", "·"),
      el("span", "storage-recovery-objs", vm.recovery.objectsText),
    );
    recCard.appendChild(recStats);

    if (vm.recovery.flows.length > 0) {
      const flowsList = el("div", "storage-recovery-flows ui-mono");
      const shownFlows = vm.recovery.flows.slice(0, 4);
      for (const f of shownFlows) {
        flowsList.appendChild(
          el("span", "storage-flow-pill", `${f.fromNodeName} → ${f.toNodeName} (${f.pgs} PG${f.pgs === 1 ? "" : "s"})`),
        );
      }
      if (vm.recovery.flows.length > shownFlows.length) {
        flowsList.appendChild(
          el("span", "storage-flow-pill", `+${vm.recovery.flows.length - shownFlows.length} more`),
        );
      }
      recCard.appendChild(flowsList);
    }

    fragments.appendChild(recCard);
  }

  // 5. Monitors Quorum
  if (vm.monitors.length > 0) {
    const monsCard = el("section", `storage-card storage-mons-card storage-mons-${vm.monitorsQuorumTone}`);
    monsCard.setAttribute("aria-label", "Storage Monitors");

    const monsHead = el("div", "storage-sub-header");
    monsHead.append(
      el("span", "storage-sub-title", "Monitors"),
      makeBadge(
        vm.monitorsQuorumIcon,
        vm.monitorsSummaryText,
        vm.monitorsQuorumColor,
        "storage-mons-summary-badge ui-mono",
      ),
    );
    monsCard.appendChild(monsHead);

    const monsList = el("div", "storage-mons-list ui-mono");
    for (const mon of vm.monitors) {
      const chip = el(
        "span",
        `storage-mon-chip ${mon.inQuorum ? "storage-mon-up" : "storage-mon-down"}`,
      );
      chip.setAttribute("data-mon-name", mon.name);
      chip.setAttribute("data-mon-quorum", String(mon.inQuorum));
      chip.style.borderColor = mon.statusColor;
      const iconWrap = el("span", "storage-mon-icon");
      iconWrap.style.color = mon.statusColor;
      iconWrap.appendChild(createIcon(mon.statusIcon));
      chip.append(
        iconWrap,
        el("span", "storage-mon-id", mon.name),
        el("span", "storage-mon-node", mon.nodeName),
        el("span", "storage-mon-state", mon.inQuorum ? "quorum" : "down"),
      );
      monsList.appendChild(chip);
    }
    monsCard.appendChild(monsList);
    fragments.appendChild(monsCard);
  }

  // 6. OSDs & Disks Table
  const osdSection = el("section", "storage-section storage-osds-section");
  osdSection.setAttribute("aria-label", "Storage OSDs");

  const osdHeaderBtn = el("button", "comp-group-header storage-section-header");
  osdHeaderBtn.type = "button";
  osdHeaderBtn.setAttribute("aria-expanded", String(!state.osdsCollapsed));

  const osdLeft = el("span", "hud-panel-title-group");
  osdLeft.append(
    createIcon(state.osdsCollapsed ? "chevron-right" : "chevron-down"),
    createIcon("disk"),
    el("span", undefined, `OSDs (${vm.osdTotal})`),
  );

  const osdRight = el("span", "storage-header-pills ui-mono");
  osdRight.appendChild(
    el("span", "ui-badge storage-stat-pill", `${vm.osdUpCount} up · ${vm.osdInCount} in`),
  );
  if (vm.osdDownCount > 0) {
    osdRight.appendChild(
      makeBadge("error", `${vm.osdDownCount} down`, STATUS_COLORS.failed, "storage-stat-pill"),
    );
  }
  if (vm.osdOutCount > 0) {
    osdRight.appendChild(
      makeBadge("warning", `${vm.osdOutCount} out`, STATUS_COLORS.working, "storage-stat-pill"),
    );
  }
  osdHeaderBtn.append(osdLeft, osdRight);
  osdHeaderBtn.addEventListener("click", (ev) => {
    blurOnMouseClick(osdHeaderBtn, ev);
    handlers.onToggleOsds();
  });
  osdSection.appendChild(osdHeaderBtn);

  if (!state.osdsCollapsed) {
    const tableWrap = el("div", "storage-osd-table-wrap");
    const table = el("table", "storage-osd-table");
    const thead = el("thead");
    const hr = el("tr");
    for (const col of ["OSD", "LOCATION", "STATE", "%USE", "PGS"]) {
      hr.appendChild(el("th", undefined, col));
    }
    thead.appendChild(hr);

    const tbody = el("tbody");
    for (const osd of vm.osds) {
      const rowClasses = ["storage-osd-row"];
      if (!osd.up || osd.status !== "up") rowClasses.push("storage-osd-down");
      if (!osd.in) rowClasses.push("storage-osd-out");
      if (osd.diskHealth === "failed") rowClasses.push("storage-osd-disk-failed");
      if (osd.usedTone === "full" || osd.usedTone === "backfillfull") rowClasses.push("storage-osd-full");

      const tr = el("tr", rowClasses.join(" "));
      tr.setAttribute("data-osd-id", String(osd.id));
      tr.setAttribute("data-osd-status", osd.status);
      if (osd.diskHealth) {
        tr.setAttribute("data-disk-health", osd.diskHealth);
      }
      const titleParts = [osd.label, osd.crushLocation];
      if (osd.diskModel) titleParts.push(osd.diskModel);
      if (osd.diskBay !== undefined) titleParts.push(`bay ${osd.diskBay}`);
      tr.title = titleParts.join(" · ");

      // OSD ID
      const osdTd = el("td", "storage-cell-osd ui-mono", osd.label);

      // LOCATION (host + rack)
      const locTd = el("td", "storage-cell-loc ui-mono");
      locTd.appendChild(el("div", "storage-loc-host", osd.host));
      if (osd.rack) {
        locTd.appendChild(el("div", "storage-loc-rack", osd.rack));
      }

      // STATE (status + in/out + disk health)
      const stateTd = el("td", "storage-cell-state ui-mono");
      const stateTop = el("div", "storage-state-top");
      const statusPill = el("span", "storage-osd-status-pill");
      statusPill.style.color = osd.statusColor;
      statusPill.style.borderColor = osd.statusColor;
      statusPill.append(createIcon(osd.statusIcon), el("span", undefined, osd.status));
      const inOutPill = el(
        "span",
        `storage-osd-inout-pill ${osd.in ? "storage-osd-in" : "storage-osd-out-pill"}`,
        osd.inOutLabel,
      );
      stateTop.append(statusPill, inOutPill);
      stateTd.appendChild(stateTop);

      if (osd.diskHealth && osd.diskHealthLabel && osd.diskHealthIcon && osd.diskHealthColor) {
        const diskTag = el(
          "div",
          `storage-disk-tag storage-disk-${osd.diskHealth}`,
        );
        diskTag.style.color = osd.diskHealthColor;
        diskTag.append(
          createIcon(osd.diskHealthIcon),
          el("span", undefined, `disk: ${osd.diskHealthLabel}`),
        );
        stateTd.appendChild(diskTag);
      }

      // %USE bar + text
      const useTd = el("td", "storage-cell-use ui-mono");
      const useWrap = el("div", "storage-use-wrap");
      const useText = el("span", `storage-use-pct storage-use-${osd.usedTone}`, osd.usedPctText);
      const useTrack = el("div", "storage-osd-bar-track");
      const useFill = el("div", "storage-osd-bar-fill");
      useFill.style.width = `${osd.usedPct}%`;
      useFill.style.backgroundColor = osd.usedColor;
      useTrack.appendChild(useFill);
      useWrap.append(useText, useTrack);
      useTd.appendChild(useWrap);

      // PGS
      const pgTd = el(
        "td",
        "storage-cell-pgs ui-mono",
        osd.pgCount !== undefined ? String(osd.pgCount) : "—",
      );

      tr.append(osdTd, locTd, stateTd, useTd, pgTd);
      tbody.appendChild(tr);
    }

    table.append(thead, tbody);
    tableWrap.appendChild(table);
    osdSection.appendChild(tableWrap);

    if (vm.unassignedDisks.length > 0) {
      const unWrap = el("div", "storage-unassigned-disks ui-mono");
      for (const disk of vm.unassignedDisks) {
        const row = el("div", `storage-unassigned-row storage-disk-${disk.health}`);
        row.setAttribute("data-unassigned-disk-id", disk.id);
        row.setAttribute("data-disk-health", disk.health);
        const loc = [
          disk.serverName,
          disk.bay !== undefined ? `bay ${disk.bay}` : undefined,
        ]
          .filter(Boolean)
          .join(" ");
        const iconWrap = el("span", "storage-unassigned-icon");
        iconWrap.style.color = disk.healthColor;
        iconWrap.appendChild(createIcon(disk.healthIcon));
        row.append(
          iconWrap,
          el("span", "storage-unassigned-id", loc ? `${disk.id} (${loc})` : disk.id),
          el("span", "storage-unassigned-state", `disk: ${disk.healthLabel} · no OSD`),
        );
        unWrap.appendChild(row);
      }
      osdSection.appendChild(unWrap);
    }
  }

  fragments.appendChild(osdSection);

  return fragments;
}
