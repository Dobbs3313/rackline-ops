import { STATUS_COLORS } from "../core/contracts";
import { createIcon, type UiIconName } from "./icons";
import { pluralize, type SelfHealingSummaryViewModel } from "./viewModel";

export interface SelfHealPanelUiState {
  workersCollapsed: boolean;
  hostsCollapsed: boolean;
  alertsCollapsed: boolean;
}

export interface SelfHealPanelHandlers {
  onToggleWorkers(): void;
  onToggleHosts(): void;
  onToggleAlerts(): void;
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

export function buildSelfHealPanelMemoKey(
  vm: SelfHealingSummaryViewModel,
  state: SelfHealPanelUiState,
): string {
  return JSON.stringify([
    state.workersCollapsed,
    state.hostsCollapsed,
    state.alertsCollapsed,
    vm.panelTitle,
    vm.nodeVocab,
    vm.hostVocab,
    vm.instanceVocab,
    vm.overallLabel,
    vm.system
      ? [
          vm.system.name,
          vm.system.enabled,
          vm.system.state,
          vm.system.unhealthy ?? -1,
          vm.system.total ?? -1,
          vm.system.unhealthyPct ?? -1,
          vm.system.detail ?? "",
        ]
      : null,
    vm.workerHealthyCount,
    vm.workerUnhealthyCount,
    vm.workerEmptyHealthyCount,
    vm.fleetFreeText,
    vm.fleetCapacityTone,
    ...vm.zones.map((z) => [z.zone, z.healthyNodes, z.totalNodes, z.freePct, z.tone]),
    ...vm.workers.map((w) => [
      w.id,
      w.name,
      w.zone ?? "",
      w.lifecycle,
      w.stateLabel,
      w.activity ?? "",
      w.progressPct ?? -1,
      w.instanceCount,
      w.suspectInstanceCount,
      w.crashedInstanceCount,
      w.isEmptyHealthy,
      w.capacityText,
      w.freeText,
      w.usedPct,
      w.ledColor,
    ]),
    ...vm.unhealthyOtherNodes.map((n) => [n.id, n.name, n.zone ?? "", n.stateLabel, n.activity ?? ""]),
    ...vm.hosts.map((h) => [
      h.serverId,
      h.name,
      h.zone ?? "",
      h.power,
      h.healthLed,
      h.activity ?? "",
      h.vmCount,
      h.unhealthyVmCount,
    ]),
    ...vm.alerts.map((a) => [a.id, a.severity, a.impact, a.sinceText, a.message]),
  ]);
}

export function buildSelfHealPanelContent(
  vm: SelfHealingSummaryViewModel,
  state: SelfHealPanelUiState,
  handlers: SelfHealPanelHandlers,
): DocumentFragment {
  const fragments = document.createDocumentFragment();

  // 1. Automatic Repair System Card (snapshot.selfHealing)
  if (vm.system) {
    const sys = vm.system;
    const card = el(
      "section",
      `selfheal-card selfheal-system-card selfheal-state-${sys.state}`,
    );
    card.setAttribute("aria-label", sys.name);
    card.setAttribute("data-selfheal-state", sys.state);
    card.setAttribute("data-selfheal-enabled", String(sys.enabled));

    const head = el("div", "selfheal-system-top");
    const nameWrap = el("div", "selfheal-system-identity");
    const light = el("span", `selfheal-status-light selfheal-light-${sys.state}`);
    light.style.backgroundColor = sys.stateColor;
    const nameEl = el("span", "selfheal-system-name", sys.name);
    nameEl.title = sys.name;
    nameWrap.append(light, nameEl);

    const badgesWrap = el("div", "selfheal-system-badges");
    if (sys.enabled || sys.state !== "disabled") {
      const enabledBadge = makeBadge(
        sys.enabled ? "check" : "pause",
        sys.enabledLabel,
        sys.enabled ? STATUS_COLORS.newVersion : "#94a3b8",
        `selfheal-enabled-badge${sys.enabled ? " selfheal-enabled-on" : " selfheal-enabled-off"}`,
      );
      badgesWrap.appendChild(enabledBadge);
    }
    const stateBadge = makeBadge(
      sys.stateIcon,
      sys.stateLabel,
      sys.stateColor,
      `selfheal-state-badge selfheal-state-badge-${sys.state}`,
    );
    badgesWrap.appendChild(stateBadge);
    head.append(nameWrap, badgesWrap);
    card.appendChild(head);

    if (sys.ratioText !== undefined && sys.unhealthyPct !== undefined && sys.total !== undefined) {
      const ratioWrap = el("div", "selfheal-ratio-wrap");
      const ratioHead = el("div", "selfheal-ratio-head ui-mono");
      ratioHead.append(
        el("span", "selfheal-ratio-label", "Unhealthy"),
        el("span", "selfheal-ratio-val", sys.ratioText),
      );

      const meterTrack = el("div", "selfheal-ratio-track");
      meterTrack.setAttribute("role", "meter");
      meterTrack.setAttribute("aria-label", `${sys.name} unhealthy ratio: ${sys.ratioText}`);
      meterTrack.setAttribute("aria-valuemin", "0");
      meterTrack.setAttribute("aria-valuemax", String(sys.total));
      meterTrack.setAttribute("aria-valuenow", String(sys.unhealthy ?? 0));

      const meterFill = el("div", "selfheal-ratio-fill");
      meterFill.style.width = `${Math.min(100, Math.max(0, sys.unhealthyPct))}%`;
      meterFill.style.backgroundColor =
        sys.state === "meltdown"
          ? STATUS_COLORS.failed
          : (sys.unhealthy ?? 0) > 0
            ? STATUS_COLORS.working
            : STATUS_COLORS.newVersion;
      meterTrack.appendChild(meterFill);
      ratioWrap.append(ratioHead, meterTrack);
      card.appendChild(ratioWrap);
    }

    if (sys.detail) {
      const detailBox = el("div", `selfheal-detail-box selfheal-detail-${sys.state}`);
      detailBox.setAttribute("role", "status");
      detailBox.append(createIcon(sys.stateIcon), el("span", "selfheal-detail-text", sys.detail));
      card.appendChild(detailBox);
    }

    fragments.appendChild(card);
  }

  // 2. Active Alerts Strip (only rendered while alerts are firing)
  if (vm.alerts.length > 0) {
    const critCount = vm.alerts.filter((a) => a.severity === "critical").length;
    const warnCount = vm.alerts.filter((a) => a.severity === "warning").length;

    const alertsSection = el(
      "section",
      `selfheal-section selfheal-alerts-section${critCount > 0 ? " selfheal-alerts-critical" : ""}`,
    );
    alertsSection.setAttribute("aria-label", "Active Alerts");

    const alertsHeaderBtn = el("button", "comp-group-header selfheal-section-header");
    alertsHeaderBtn.type = "button";
    alertsHeaderBtn.setAttribute("aria-expanded", String(!state.alertsCollapsed));

    const alertsLeft = el("span", "hud-panel-title-group");
    alertsLeft.append(
      createIcon(state.alertsCollapsed ? "chevron-right" : "chevron-down"),
      createIcon(critCount > 0 ? "error" : "warning"),
      el("span", undefined, `Alerts (${vm.alerts.length})`),
    );

    const alertsRight = el("span", "selfheal-header-pills ui-mono");
    if (critCount > 0) {
      alertsRight.appendChild(makeBadge("error", `${critCount} crit`, STATUS_COLORS.failed, "selfheal-stat-pill"));
    }
    if (warnCount > 0) {
      alertsRight.appendChild(makeBadge("warning", `${warnCount} warn`, STATUS_COLORS.cordoned, "selfheal-stat-pill"));
    }
    alertsHeaderBtn.append(alertsLeft, alertsRight);
    alertsHeaderBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(alertsHeaderBtn, ev);
      handlers.onToggleAlerts();
    });
    alertsSection.appendChild(alertsHeaderBtn);

    if (!state.alertsCollapsed) {
      const list = el("div", "selfheal-alerts-list");
      const maxShown = 4;
      const shown = vm.alerts.slice(0, maxShown);
      for (const alert of shown) {
        const item = el("div", `selfheal-alert-row selfheal-alert-${alert.severity}`);
        item.setAttribute("data-selfheal-alert-id", alert.id);
        item.style.borderLeftColor = alert.severityColor;

        const rowTop = el("div", "selfheal-alert-top");
        const impactWrap = el("span", "selfheal-alert-impact-wrap");
        const iconSpan = el("span", "selfheal-alert-icon");
        iconSpan.style.color = alert.severityColor;
        iconSpan.appendChild(createIcon(alert.severityIcon));
        impactWrap.append(iconSpan, el("span", "selfheal-alert-impact", alert.impact));

        const sinceEl = el("span", "selfheal-alert-since ui-mono", alert.sinceText);
        sinceEl.title = `Fired at ${alert.firedAtText}`;
        rowTop.append(impactWrap, sinceEl);

        item.append(rowTop, el("div", "selfheal-alert-msg", alert.message));
        list.appendChild(item);
      }
      if (vm.alerts.length > maxShown) {
        list.appendChild(
          el("div", "selfheal-more-note ui-mono", `+${vm.alerts.length - maxShown} more in Alerts panel`),
        );
      }
      alertsSection.appendChild(list);
    }

    fragments.appendChild(alertsSection);
  }

  // 3. Worker Nodes / Cells Health & Capacity
  if (vm.workers.length > 0) {
    const workerSection = el("section", "selfheal-section selfheal-workers-section");
    workerSection.setAttribute("aria-label", `${pluralize(vm.nodeVocab)} Health and Capacity`);

    const workerHeaderBtn = el("button", "comp-group-header selfheal-section-header");
    workerHeaderBtn.type = "button";
    workerHeaderBtn.setAttribute("aria-expanded", String(!state.workersCollapsed));

    const workerLeft = el("span", "hud-panel-title-group");
    workerLeft.append(
      createIcon(state.workersCollapsed ? "chevron-right" : "chevron-down"),
      createIcon("layers"),
      el("span", undefined, `${pluralize(vm.nodeVocab)} (${vm.workerHealthyCount}/${vm.workerTotal})`),
    );

    const workerRight = el("span", "selfheal-header-pills ui-mono");
    const capColor =
      vm.fleetCapacityTone === "error"
        ? STATUS_COLORS.failed
        : vm.fleetCapacityTone === "warning"
          ? STATUS_COLORS.working
          : STATUS_COLORS.newVersion;
    workerRight.appendChild(
      makeBadge(
        vm.fleetCapacityTone === "ok" ? "check" : "warning",
        `${vm.fleetFreePct}% free`,
        capColor,
        "selfheal-stat-pill",
      ),
    );
    if (vm.workerUnhealthyCount > 0) {
      workerRight.appendChild(
        makeBadge("error", `${vm.workerUnhealthyCount} down`, STATUS_COLORS.failed, "selfheal-stat-pill"),
      );
    }
    workerHeaderBtn.append(workerLeft, workerRight);
    workerHeaderBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(workerHeaderBtn, ev);
      handlers.onToggleWorkers();
    });
    workerSection.appendChild(workerHeaderBtn);

    // Compact per-zone capacity summary strip (always visible even when table collapsed)
    if (vm.zones.length > 0) {
      const zonesStrip = el("div", "selfheal-zones-strip ui-mono");
      zonesStrip.setAttribute("aria-label", "Availability Zone Capacity");
      for (const z of vm.zones) {
        const chip = el("div", `selfheal-zone-chip selfheal-zone-${z.tone}`);
        chip.setAttribute("data-zone", z.zone);
        const top = el("div", "selfheal-zone-top");
        top.append(
          el("span", "selfheal-zone-name", z.zone),
          el("span", "selfheal-zone-count", `${z.healthyNodes}/${z.totalNodes}`),
        );
        const barTrack = el("div", "selfheal-mini-track");
        const barFill = el("div", "selfheal-mini-fill");
        barFill.style.width = `${z.healthyNodes === 0 ? 100 : z.usedPct}%`;
        barFill.style.backgroundColor = z.barColor;
        barTrack.appendChild(barFill);
        const freeEl = el("div", "selfheal-zone-free", z.freeText);
        chip.append(top, barTrack, freeEl);
        zonesStrip.appendChild(chip);
      }
      workerSection.appendChild(zonesStrip);
    }

    if (!state.workersCollapsed) {
      const tableWrap = el("div", "selfheal-table-wrap");
      const table = el("table", "selfheal-table selfheal-workers-table");
      const thead = el("thead");
      const hr = el("tr");
      for (const col of [vm.nodeVocab.toUpperCase(), "ZONE", "STATE", "CAPACITY", "INST"]) {
        hr.appendChild(el("th", undefined, col));
      }
      thead.appendChild(hr);

      const tbody = el("tbody");
      for (const w of vm.workers) {
        const rowClasses = ["selfheal-worker-row", `selfheal-worker-${w.stateTone}`];
        if (w.isEmptyHealthy) rowClasses.push("selfheal-worker-empty");
        const tr = el("tr", rowClasses.join(" "));
        tr.setAttribute("data-worker-id", w.id);
        tr.setAttribute("data-worker-lifecycle", w.lifecycle);
        const titleParts = [w.name];
        if (w.zone) titleParts.push(`zone ${w.zone}`);
        if (w.hostName) titleParts.push(`${vm.hostVocab}: ${w.hostName}`);
        titleParts.push(`${w.stateLabel} · ${w.capacityText} (${w.freeText})`);
        tr.title = titleParts.join(" · ");

        // NAME
        const nameTd = el("td", "selfheal-cell-name ui-mono");
        const nameWrap = el("div", "selfheal-name-wrap");
        const dot = el("span", "node-led-dot");
        dot.style.backgroundColor = w.ledColor;
        nameWrap.append(dot, el("span", "selfheal-name-text", w.name));
        nameTd.appendChild(nameWrap);

        // ZONE
        const zoneTd = el("td", "selfheal-cell-zone ui-mono", w.zone ?? "—");

        // STATE + activity
        const stateTd = el("td", "selfheal-cell-state");
        const statePill = el("span", "selfheal-inline-pill");
        statePill.style.color = w.stateColor;
        statePill.append(
          createIcon(w.stateIcon),
          el("span", undefined, w.progressPct !== undefined ? `${w.stateLabel} ${w.progressPct}%` : w.stateLabel),
        );
        stateTd.appendChild(statePill);
        if (w.activity) {
          stateTd.appendChild(el("div", "selfheal-sub-activity ui-mono", w.activity));
        }

        // CAPACITY
        const capTd = el("td", "selfheal-cell-cap ui-mono");
        const capWrap = el("div", "selfheal-cap-wrap");
        capWrap.appendChild(el("span", "selfheal-cap-text", w.capacityText));
        if (w.isAvailableForCapacity && w.capacity > 0) {
          const track = el("div", "selfheal-mini-track");
          const fill = el("div", "selfheal-mini-fill");
          fill.style.width = `${w.usedPct}%`;
          fill.style.backgroundColor = w.barColor;
          track.appendChild(fill);
          capWrap.appendChild(track);
        }
        capTd.appendChild(capWrap);

        // INSTANCES
        const instTd = el("td", "selfheal-cell-inst ui-mono");
        const instWrap = el("div", "selfheal-inst-wrap");
        if (w.isEmptyHealthy) {
          const emptyTag = el("span", "selfheal-empty-tag", "0 · empty");
          emptyTag.title = "Healthy with 0 instances running";
          instWrap.appendChild(emptyTag);
        } else {
          instWrap.appendChild(el("span", "selfheal-inst-count", String(w.instanceCount)));
          if (w.suspectInstanceCount > 0) {
            const suspSub = el("span", "selfheal-inst-sub selfheal-inst-sub-warn", `${w.suspectInstanceCount} susp`);
            instWrap.appendChild(suspSub);
          }
          if (w.crashedInstanceCount > 0) {
            const crashSub = el("span", "selfheal-inst-sub selfheal-inst-sub-err", `${w.crashedInstanceCount} crash`);
            instWrap.appendChild(crashSub);
          }
        }
        instTd.appendChild(instWrap);

        tr.append(nameTd, zoneTd, stateTd, capTd, instTd);
        tbody.appendChild(tr);
      }

      table.append(thead, tbody);
      tableWrap.appendChild(table);
      workerSection.appendChild(tableWrap);

      if (vm.unhealthyOtherNodes.length > 0) {
        const otherBox = el("div", "selfheal-other-nodes ui-mono");
        otherBox.setAttribute("data-unhealthy-other-nodes", String(vm.unhealthyOtherNodes.length));
        const names = vm.unhealthyOtherNodes
          .slice(0, 5)
          .map((n) => (n.zone ? `${n.name} (${n.zone})` : n.name))
          .join(", ");
        const extra = vm.unhealthyOtherNodes.length > 5 ? ` +${vm.unhealthyOtherNodes.length - 5}` : "";
        otherBox.append(
          createIcon("warning"),
          el(
            "span",
            undefined,
            `Other affected ${pluralize(vm.nodeVocab)} (${vm.unhealthyOtherNodes.length}): ${names}${extra}`,
          ),
        );
        workerSection.appendChild(otherBox);
      }
    }

    fragments.appendChild(workerSection);
  }

  // 4. Physical Hypervisor Hosts (snapshot.hostStates)
  if (vm.hosts.length > 0) {
    const hostsSection = el("section", "selfheal-section selfheal-hosts-section");
    hostsSection.setAttribute("aria-label", `Physical ${pluralize(vm.hostVocab)}`);

    const hostsHeaderBtn = el("button", "comp-group-header selfheal-section-header");
    hostsHeaderBtn.type = "button";
    hostsHeaderBtn.setAttribute("aria-expanded", String(!state.hostsCollapsed));

    const hostsLeft = el("span", "hud-panel-title-group");
    hostsLeft.append(
      createIcon(state.hostsCollapsed ? "chevron-right" : "chevron-down"),
      createIcon("server"),
      el("span", undefined, `${pluralize(vm.hostVocab)} (${vm.hostsTotal})`),
    );

    const hostsRight = el("span", "selfheal-header-pills ui-mono");
    if (vm.hostsFaultedCount > 0) {
      hostsRight.appendChild(
        makeBadge("error", `${vm.hostsFaultedCount} faulted`, STATUS_COLORS.failed, "selfheal-stat-pill"),
      );
    }
    if (vm.hostsOffCount > 0) {
      hostsRight.appendChild(
        makeBadge("power", `${vm.hostsOffCount} off`, STATUS_COLORS.failed, "selfheal-stat-pill"),
      );
    }
    if (vm.hostsFaultedCount === 0 && vm.hostsOffCount === 0) {
      hostsRight.appendChild(
        makeBadge("check", `${vm.hostsOnCount} on`, STATUS_COLORS.newVersion, "selfheal-stat-pill"),
      );
    }
    hostsHeaderBtn.append(hostsLeft, hostsRight);
    hostsHeaderBtn.addEventListener("click", (ev) => {
      blurOnMouseClick(hostsHeaderBtn, ev);
      handlers.onToggleHosts();
    });
    hostsSection.appendChild(hostsHeaderBtn);

    if (!state.hostsCollapsed) {
      const tableWrap = el("div", "selfheal-table-wrap selfheal-hosts-table-wrap");
      const table = el("table", "selfheal-table selfheal-hosts-table");
      const thead = el("thead");
      const hr = el("tr");
      for (const col of ["HOST", "ZONE", "POWER", pluralize(vm.nodeVocab).toUpperCase()]) {
        hr.appendChild(el("th", undefined, col));
      }
      thead.appendChild(hr);

      const tbody = el("tbody");
      for (const host of vm.hosts) {
        const tr = el("tr", `selfheal-host-row selfheal-host-${host.statusTone}`);
        tr.setAttribute("data-host-id", host.serverId);
        tr.setAttribute("data-host-power", host.power);
        tr.setAttribute("data-host-led", host.healthLed);
        const titleParts = [host.name];
        if (host.zone) titleParts.push(`zone ${host.zone}`);
        if (host.model) titleParts.push(host.model);
        titleParts.push(`power: ${host.power}, LED: ${host.healthLed}`);
        if (host.activity) titleParts.push(host.activity);
        tr.title = titleParts.join(" · ");

        // HOST + activity
        const hostTd = el("td", "selfheal-cell-name ui-mono");
        const nameWrap = el("div", "selfheal-name-wrap");
        const dot = el("span", "node-led-dot");
        dot.style.backgroundColor = host.ledColor;
        nameWrap.append(dot, el("span", "selfheal-name-text", host.name));
        hostTd.appendChild(nameWrap);
        if (host.activity) {
          hostTd.appendChild(el("div", "selfheal-sub-activity", host.activity));
        }

        // ZONE
        const zoneTd = el("td", "selfheal-cell-zone ui-mono", host.zone ?? "—");

        // POWER
        const powerTd = el("td", "selfheal-cell-state");
        const powerPill = el("span", "selfheal-inline-pill");
        powerPill.style.color = host.statusColor;
        powerPill.append(createIcon(host.statusIcon), el("span", undefined, host.powerLabel));
        powerTd.appendChild(powerPill);

        // VMS
        const vmsTd = el("td", "selfheal-cell-inst ui-mono");
        if (host.unhealthyVmCount > 0) {
          const text = el("span", "selfheal-host-vms-bad", `${host.vmCount} (${host.unhealthyVmCount} down)`);
          vmsTd.appendChild(text);
        } else {
          vmsTd.textContent = String(host.vmCount);
        }

        tr.append(hostTd, zoneTd, powerTd, vmsTd);
        tbody.appendChild(tr);
      }

      table.append(thead, tbody);
      tableWrap.appendChild(table);
      hostsSection.appendChild(tableWrap);
    }

    fragments.appendChild(hostsSection);
  }

  return fragments;
}
