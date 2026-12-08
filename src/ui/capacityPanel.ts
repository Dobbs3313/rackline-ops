import { STATUS_COLORS } from "../core/contracts";
import { createIcon, type UiIconName } from "./icons";
import { pluralize, type CapacitySummaryViewModel, type CapacityTone } from "./viewModel";

export interface CapacityGlossaryEntry {
  word: string;
  meaning: string;
}

export const CAPACITY_GLOSSARY_TERMS: readonly CapacityGlossaryEntry[] = [
  {
    word: "Requests",
    meaning:
      "Minimum CPU/memory reserved per container. The scheduler places Pods using summed requests against node allocatable capacity, never actual usage.",
  },
  {
    word: "Limits",
    meaning:
      "Maximum CPU/memory a container may use. CPU limits throttle; exceeding a memory limit triggers a kernel OOM kill inside that container.",
  },
  {
    word: "Allocatable",
    meaning:
      "Node CPU and memory available for Pods after system and daemon reservations.",
  },
  {
    word: "QoS class",
    meaning:
      "Assigned from requests and limits: Guaranteed (every container sets CPU & memory requests equal to limits), Burstable (some request/limit), or BestEffort (none).",
  },
  {
    word: "Eviction",
    meaning:
      "Node-pressure reclamation of running Pods when free memory falls below threshold; ranks Pods by usage over request, then priority, then excess above request.",
  },
  {
    word: "Preemption",
    meaning:
      "Gracefully removing lower-priority Pods on a nominated node so a higher-priority Pending Pod can be scheduled (PDBs respected best effort).",
  },
  {
    word: "Bootstrap token",
    meaning:
      "Short-lived join credential (24 h default TTL; --ttl 0 never expires) authenticating a new node joining the cluster.",
  },
  {
    word: "HPA",
    meaning:
      "HorizontalPodAutoscaler adjusts replica count from CPU usage vs. request within min..max replicas; it adds Pods, never nodes.",
  },
  {
    word: "Quota",
    meaning:
      "Namespace ResourceQuota caps aggregate requests, limits, or object counts; pair with a LimitRange to inject defaults for containers without values.",
  },
] as const;

export interface CapacityPanelUiState {
  nodesCollapsed: boolean;
  pendingCollapsed: boolean;
  hpasCollapsed: boolean;
  failedPodsCollapsed: boolean;
  quotasCollapsed: boolean;
  priorityCollapsed: boolean;
  tokensCollapsed: boolean;
  glossaryCollapsed: boolean;
}

export interface CapacityPanelHandlers {
  onToggleSection(section: keyof CapacityPanelUiState): void;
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

function toneBarColor(tone: CapacityTone, kind: "req" | "used"): string {
  if (tone === "error") return STATUS_COLORS.failed;
  if (tone === "warning") return STATUS_COLORS.working;
  return kind === "req" ? "#5b8def" : "#3bc98a";
}

function buildDualMeter(
  label: string,
  reqPct: number,
  reqText: string,
  reqTone: CapacityTone,
  usedPct?: number,
  usedText?: string,
  usedTone?: CapacityTone,
): HTMLElement {
  const wrap = el("div", "capacity-meter");

  const head = el("div", "capacity-meter-head ui-mono");
  head.appendChild(el("span", "capacity-meter-key", label));

  const vals = el("span", "capacity-meter-vals");
  const reqVal = el(
    "span",
    `capacity-meter-req-val capacity-tone-${reqTone}`,
    `Req ${reqPct}% (${reqText})`,
  );
  vals.appendChild(reqVal);
  if (usedPct !== undefined) {
    const usedPart = usedText ? `${usedPct}% (${usedText})` : `${usedPct}%`;
    const uTone = usedTone ?? "ok";
    const overReq = usedPct > reqPct && reqPct > 0;
    const usedVal = el(
      "span",
      `capacity-meter-used-val capacity-tone-${uTone}${overReq ? " capacity-meter-over" : ""}`,
      `Use ${usedPart}`,
    );
    vals.append(el("span", "capacity-meter-sep", "·"), usedVal);
  }
  head.appendChild(vals);
  wrap.appendChild(head);

  const tracks = el("div", "capacity-dual-tracks");

  const reqTrack = el("div", "capacity-bar-track capacity-bar-track-req");
  reqTrack.setAttribute("role", "meter");
  reqTrack.setAttribute("aria-label", `${label} requested ${reqPct}%`);
  reqTrack.setAttribute("aria-valuemin", "0");
  reqTrack.setAttribute("aria-valuemax", "100");
  reqTrack.setAttribute("aria-valuenow", String(Math.min(100, Math.max(0, reqPct))));
  const reqFill = el("div", "capacity-bar-fill capacity-bar-fill-req");
  reqFill.style.width = `${Math.min(100, Math.max(0, reqPct))}%`;
  reqFill.style.backgroundColor = toneBarColor(reqTone, "req");
  reqTrack.appendChild(reqFill);
  tracks.appendChild(reqTrack);

  if (usedPct !== undefined) {
    const usedTrack = el("div", "capacity-bar-track capacity-bar-track-used");
    usedTrack.setAttribute("role", "meter");
    usedTrack.setAttribute("aria-label", `${label} used ${usedPct}%`);
    usedTrack.setAttribute("aria-valuemin", "0");
    usedTrack.setAttribute("aria-valuemax", "100");
    usedTrack.setAttribute("aria-valuenow", String(Math.min(100, Math.max(0, usedPct))));
    const usedFill = el("div", "capacity-bar-fill capacity-bar-fill-used");
    usedFill.style.width = `${Math.min(100, Math.max(0, usedPct))}%`;
    usedFill.style.backgroundColor = toneBarColor(usedTone ?? "ok", "used");
    usedTrack.appendChild(usedFill);
    tracks.appendChild(usedTrack);
  }

  wrap.appendChild(tracks);
  return wrap;
}

export function buildCapacityPanelMemoKey(
  vm: CapacitySummaryViewModel,
  state: CapacityPanelUiState,
): string {
  return JSON.stringify([
    state.nodesCollapsed,
    state.pendingCollapsed,
    state.hpasCollapsed,
    state.failedPodsCollapsed,
    state.quotasCollapsed,
    state.priorityCollapsed,
    state.tokensCollapsed,
    state.glossaryCollapsed,
    vm.nodeCount,
    vm.workerCount,
    vm.overallLabel,
    vm.fleetCpuReqPct,
    vm.fleetCpuUsedPct ?? -1,
    vm.fleetCpuReqText,
    vm.fleetCpuUsedText ?? "",
    vm.fleetMemReqPct,
    vm.fleetMemUsedPct ?? -1,
    vm.fleetMemReqText ?? "",
    vm.fleetMemUsedText ?? "",
    vm.hasIdleButFullGap,
    vm.pressureNodeCount,
    vm.pendingCount,
    vm.failedPodCount,
    vm.limitedHpaCount,
    vm.exceededQuotaCount,
    ...vm.nodes.map((n) => [
      n.id,
      n.name,
      n.role,
      n.statusLabel,
      n.podCount,
      n.cpuReqPct,
      n.cpuUsedPct ?? -1,
      n.cpuReqText,
      n.cpuUsedText ?? "",
      n.memReqPct,
      n.memUsedPct ?? -1,
      n.memReqText ?? "",
      n.memUsedText ?? "",
      n.pressure,
      n.taints,
      n.ledColor,
    ]),
    ...vm.pendingPods.map((p) => [
      p.id,
      p.workloadName,
      p.namespace ?? "",
      p.reason ?? "",
      p.nominatedNodeName ?? "",
      p.qosClass ?? "",
      p.priorityClassName ?? "",
      p.priority ?? 0,
    ]),
    ...vm.hpas.map((h) => [
      h.workloadId,
      h.reference,
      h.currentReplicas,
      h.desiredReplicas,
      h.minReplicas,
      h.maxReplicas,
      h.targetsText,
      h.limitedReason ?? "",
    ]),
    ...vm.failedPods.map((fp) => [
      fp.id,
      fp.name,
      fp.namespace,
      fp.nodeName,
      fp.reason,
      fp.message,
      fp.ageText,
    ]),
    ...vm.quotas.map((q) => [
      q.namespace,
      q.name,
      ...q.resources.map((r) => [r.resource, r.used, r.hard, r.usedPct]),
    ]),
    ...vm.limitRanges.map((lr) => [
      lr.namespace,
      lr.name,
      lr.defaultRequestText ?? "",
      lr.defaultLimitText ?? "",
    ]),
    ...vm.priorityClasses.map((pc) => [
      pc.name,
      pc.value,
      pc.globalDefault,
      pc.preemptionPolicy,
      pc.builtIn,
    ]),
    ...vm.joinTokens.map((t) => [t.id, t.expired, t.forever, t.ttlText]),
  ]);
}

function makeCollapsibleHeader(
  title: string,
  icon: UiIconName,
  collapsed: boolean,
  sectionKey: keyof CapacityPanelUiState,
  handlers: CapacityPanelHandlers,
  rightPills?: HTMLElement[],
): HTMLButtonElement {
  const btn = el("button", "comp-group-header capacity-section-header");
  btn.type = "button";
  btn.setAttribute("aria-expanded", String(!collapsed));
  btn.setAttribute("data-capacity-toggle", sectionKey);

  const left = el("span", "hud-panel-title-group");
  left.append(
    createIcon(collapsed ? "chevron-right" : "chevron-down"),
    createIcon(icon),
    el("span", undefined, title),
  );
  btn.appendChild(left);

  if (rightPills && rightPills.length > 0) {
    const right = el("span", "capacity-header-pills ui-mono");
    for (const pill of rightPills) {
      right.appendChild(pill);
    }
    btn.appendChild(right);
  }

  btn.addEventListener("click", (ev) => {
    blurOnMouseClick(btn, ev);
    handlers.onToggleSection(sectionKey);
  });
  return btn;
}

export function buildCapacityPanelContent(
  vm: CapacitySummaryViewModel,
  state: CapacityPanelUiState,
  handlers: CapacityPanelHandlers,
): DocumentFragment {
  const fragments = document.createDocumentFragment();
  const nodePlural = pluralize(vm.nodeVocab);
  const instPlural = pluralize(vm.instanceVocab);

  // 1. Fleet Requested vs Used Summary Card
  const summaryCard = el("section", `capacity-card capacity-summary-card capacity-summary-${vm.overallTone}`);
  summaryCard.setAttribute("aria-label", "Cluster Capacity Summary");

  const summaryTop = el("div", "capacity-summary-top");
  const titleWrap = el("div", "capacity-summary-title-wrap");
  titleWrap.append(
    el(
      "span",
      "capacity-summary-title",
      vm.workerCount > 0
        ? `Workers (${vm.workerCount} of ${vm.nodeCount} ${nodePlural.toLowerCase()})`
        : `${nodePlural} (${vm.nodeCount})`,
    ),
  );
  if (vm.hasIdleButFullGap && vm.fleetCpuGapPct !== undefined) {
    const gapPill = makeBadge(
      "warning",
      `Req/Use gap +${vm.fleetCpuGapPct}%`,
      STATUS_COLORS.working,
      "capacity-gap-pill ui-mono",
    );
    gapPill.title =
      "High CPU requests with low real usage — the scheduler places Pods by requests, not actual usage.";
    titleWrap.appendChild(gapPill);
  }
  summaryTop.appendChild(titleWrap);
  summaryCard.appendChild(summaryTop);

  // Dual meter legend
  const legendRow = el("div", "capacity-bar-legend ui-mono");
  const reqSwatch = el("span", "capacity-legend-item");
  reqSwatch.append(el("span", "capacity-legend-dot capacity-legend-dot-req"), el("span", undefined, "Requested (scheduler)"));
  const usedSwatch = el("span", "capacity-legend-item");
  usedSwatch.append(el("span", "capacity-legend-dot capacity-legend-dot-used"), el("span", undefined, "Used (actual)"));
  legendRow.append(reqSwatch, usedSwatch);
  summaryCard.appendChild(legendRow);

  summaryCard.appendChild(
    buildDualMeter(
      "CPU",
      vm.fleetCpuReqPct,
      vm.fleetCpuReqText,
      vm.fleetCpuReqPct >= 90 ? "error" : vm.fleetCpuReqPct >= 75 ? "warning" : "ok",
      vm.fleetCpuUsedPct,
      vm.fleetCpuUsedText,
      vm.fleetCpuUsedPct !== undefined
        ? vm.fleetCpuUsedPct >= 90
          ? "error"
          : vm.fleetCpuUsedPct >= 75
            ? "warning"
            : "ok"
        : undefined,
    ),
  );

  if (vm.fleetHasMemory && vm.fleetMemReqText) {
    summaryCard.appendChild(
      buildDualMeter(
        "MEM",
        vm.fleetMemReqPct,
        vm.fleetMemReqText,
        vm.fleetMemReqPct >= 90 ? "error" : vm.fleetMemReqPct >= 75 ? "warning" : "ok",
        vm.fleetMemUsedPct,
        vm.fleetMemUsedText,
        vm.fleetMemUsedPct !== undefined
          ? vm.fleetMemUsedPct >= 90
            ? "error"
            : vm.fleetMemUsedPct >= 75
              ? "warning"
              : "ok"
          : undefined,
      ),
    );
  }

  // Quick status pills when issues exist
  const alertPills: HTMLElement[] = [];
  if (vm.pendingCount > 0) {
    alertPills.push(
      makeBadge("warning", `${vm.pendingCount} Pending`, STATUS_COLORS.failed, "capacity-stat-pill ui-mono"),
    );
  }
  if (vm.pressureNodeCount > 0) {
    alertPills.push(
      makeBadge("error", `${vm.pressureNodeCount} Pressure`, STATUS_COLORS.failed, "capacity-stat-pill ui-mono"),
    );
  }
  if (vm.failedPodCount > 0) {
    alertPills.push(
      makeBadge("error", `${vm.failedPodCount} Evicted`, STATUS_COLORS.failed, "capacity-stat-pill ui-mono"),
    );
  }
  if (vm.limitedHpaCount > 0) {
    alertPills.push(
      makeBadge("activity", `${vm.limitedHpaCount} HPA limited`, STATUS_COLORS.working, "capacity-stat-pill ui-mono"),
    );
  }
  if (vm.exceededQuotaCount > 0) {
    alertPills.push(
      makeBadge("shield", `${vm.exceededQuotaCount} Quota full`, STATUS_COLORS.failed, "capacity-stat-pill ui-mono"),
    );
  }
  if (alertPills.length > 0) {
    const strip = el("div", "capacity-summary-alerts");
    for (const pill of alertPills) strip.appendChild(pill);
    summaryCard.appendChild(strip);
  }

  fragments.appendChild(summaryCard);

  // 2. Per-Node Capacity Section (only joined nodes)
  const nodesSection = el("section", "capacity-section capacity-nodes-section");
  nodesSection.setAttribute("aria-label", `Per-${vm.nodeVocab} Capacity`);

  const nodeHeaderPills: HTMLElement[] = [];
  if (vm.pressureNodeCount > 0) {
    nodeHeaderPills.push(
      makeBadge("error", `${vm.pressureNodeCount} pressure`, STATUS_COLORS.failed, "capacity-stat-pill"),
    );
  }
  if (vm.notReadyNodeCount > 0) {
    nodeHeaderPills.push(
      makeBadge("error", `${vm.notReadyNodeCount} NotReady`, STATUS_COLORS.failed, "capacity-stat-pill"),
    );
  }
  if (vm.cordonedNodeCount > 0) {
    nodeHeaderPills.push(
      makeBadge("cordon", `${vm.cordonedNodeCount} cordoned`, STATUS_COLORS.cordoned, "capacity-stat-pill"),
    );
  }
  nodesSection.appendChild(
    makeCollapsibleHeader(
      `${nodePlural} (${vm.nodeCount})`,
      "server",
      state.nodesCollapsed,
      "nodesCollapsed",
      handlers,
      nodeHeaderPills,
    ),
  );

  if (!state.nodesCollapsed) {
    const list = el("div", "capacity-nodes-list");
    for (const node of vm.nodes) {
      const rowClasses = ["capacity-node-row", `capacity-node-${node.statusTone}`];
      if (node.pressure.length > 0) rowClasses.push("capacity-node-pressure");
      if (node.role === "control-plane") rowClasses.push("capacity-node-cp");
      const row = el("div", rowClasses.join(" "));
      row.setAttribute("data-capacity-node", node.id);
      row.setAttribute("data-capacity-role", node.role);

      const head = el("div", "capacity-node-head");
      const leftId = el("span", "capacity-node-identity ui-mono");
      const dot = el("span", "node-led-dot");
      dot.style.backgroundColor = node.ledColor;
      leftId.append(dot, el("span", "capacity-node-name", node.name));
      if (node.role === "control-plane") {
        leftId.appendChild(el("span", "capacity-role-tag", "CP"));
      }

      const rightMeta = el("span", "capacity-node-meta ui-mono");
      rightMeta.appendChild(
        el("span", "capacity-pod-count", `${node.podCount} ${node.podCount === 1 ? vm.instanceVocab.toLowerCase() : instPlural.toLowerCase()}`),
      );
      if (node.statusLabel !== "Ready") {
        rightMeta.appendChild(
          makeBadge(node.statusIcon, node.statusLabel, node.statusColor, "capacity-node-status-pill"),
        );
      }
      head.append(leftId, rightMeta);
      row.appendChild(head);

      const metersWrap = el("div", "capacity-node-meters");
      metersWrap.appendChild(
        buildDualMeter(
          "CPU",
          node.cpuReqPct,
          node.cpuReqText,
          node.cpuReqTone,
          node.cpuUsedPct,
          node.cpuUsedText,
          node.cpuUsedTone,
        ),
      );
      if (node.hasMemory && node.memReqText) {
        metersWrap.appendChild(
          buildDualMeter(
            "MEM",
            node.memReqPct,
            node.memReqText,
            node.memReqTone,
            node.memUsedPct,
            node.memUsedText,
            node.memUsedTone,
          ),
        );
      }
      row.appendChild(metersWrap);

      if (node.pressure.length > 0 || node.taints.length > 0) {
        const tagsRow = el("div", "capacity-node-tags ui-mono");
        for (const cond of node.pressure) {
          const pBadge = makeBadge("warning", cond, STATUS_COLORS.failed, "capacity-pressure-pill");
          pBadge.setAttribute("data-pressure-condition", cond);
          tagsRow.appendChild(pBadge);
        }
        for (const taint of node.taints) {
          const tPill = el("span", "capacity-taint-pill", taint);
          tPill.setAttribute("data-node-taint", taint);
          tPill.title = `Taint: ${taint}`;
          tagsRow.appendChild(tPill);
        }
        row.appendChild(tagsRow);
      }

      list.appendChild(row);
    }
    nodesSection.appendChild(list);
  }

  fragments.appendChild(nodesSection);

  // 3. Pending Pods Section (only when Pending Pods exist)
  if (vm.pendingPods.length > 0) {
    const pendingSection = el("section", "capacity-section capacity-pending-section");
    pendingSection.setAttribute("aria-label", `Pending ${instPlural}`);
    pendingSection.appendChild(
      makeCollapsibleHeader(
        `Pending ${instPlural} (${vm.pendingPods.length})`,
        "warning",
        state.pendingCollapsed,
        "pendingCollapsed",
        handlers,
        [makeBadge("warning", `${vm.pendingPods.length} waiting`, STATUS_COLORS.failed, "capacity-stat-pill")],
      ),
    );

    if (!state.pendingCollapsed) {
      const list = el("div", "capacity-list capacity-pending-list");
      for (const pod of vm.pendingPods) {
        const item = el("div", "capacity-item capacity-pending-item");
        item.setAttribute("data-capacity-pending-pod", pod.id);

        const top = el("div", "capacity-item-top ui-mono");
        const nameWrap = el("span", "capacity-item-name-wrap");
        const swatch = el("span", "workload-swatch");
        swatch.style.backgroundColor = pod.color;
        nameWrap.append(swatch, el("span", "capacity-item-name", pod.id));
        if (pod.namespace) {
          nameWrap.appendChild(el("span", "capacity-ns-tag", pod.namespace));
        }

        const badges = el("span", "capacity-item-badges");
        if (pod.qosClass) {
          badges.appendChild(
            el("span", `capacity-qos-pill capacity-qos-${pod.qosClass.toLowerCase()}`, pod.qosClass),
          );
        }
        if (pod.priorityClassName) {
          badges.appendChild(
            el("span", "capacity-pri-pill", `${pod.priorityClassName} (${pod.priority ?? 0})`),
          );
        } else if (pod.priority !== undefined && pod.priority !== 0) {
          badges.appendChild(el("span", "capacity-pri-pill", `pri ${pod.priority}`));
        }
        top.append(nameWrap, badges);
        item.appendChild(top);

        if (pod.nominatedNodeName) {
          const nomRow = el("div", "capacity-nominated-row ui-mono");
          nomRow.setAttribute("data-nominated-node", pod.nominatedNodeName);
          nomRow.append(
            createIcon("working"),
            el("span", undefined, `Nominated node: ${pod.nominatedNodeName} (preempting)`),
          );
          item.appendChild(nomRow);
        }

        if (pod.reason) {
          item.appendChild(el("div", "capacity-reason-text ui-mono", pod.reason));
        }
        list.appendChild(item);
      }
      pendingSection.appendChild(list);
    }

    fragments.appendChild(pendingSection);
  }

  // 4. HPAs Section
  if (vm.hpas.length > 0) {
    const hpaSection = el("section", "capacity-section capacity-hpa-section");
    hpaSection.setAttribute("aria-label", "HorizontalPodAutoscalers");
    const hpaPills: HTMLElement[] = [];
    if (vm.limitedHpaCount > 0) {
      hpaPills.push(
        makeBadge("warning", `${vm.limitedHpaCount} limited`, STATUS_COLORS.working, "capacity-stat-pill"),
      );
    }
    hpaSection.appendChild(
      makeCollapsibleHeader(
        `HPAs (${vm.hpas.length})`,
        "activity",
        state.hpasCollapsed,
        "hpasCollapsed",
        handlers,
        hpaPills,
      ),
    );

    if (!state.hpasCollapsed) {
      const list = el("div", "capacity-list capacity-hpa-list");
      for (const hpa of vm.hpas) {
        const item = el(
          "div",
          `capacity-item capacity-hpa-item${hpa.isLimited ? " capacity-hpa-limited" : ""}`,
        );
        item.setAttribute("data-capacity-hpa", hpa.workloadId);

        const top = el("div", "capacity-item-top ui-mono");
        const nameWrap = el("span", "capacity-item-name-wrap");
        const swatch = el("span", "workload-swatch");
        swatch.style.backgroundColor = hpa.color;
        nameWrap.append(swatch, el("span", "capacity-item-name", hpa.reference));
        if (hpa.namespace) {
          nameWrap.appendChild(el("span", "capacity-ns-tag", hpa.namespace));
        }
        const targetsEl = el("span", `capacity-hpa-targets capacity-tone-${hpa.tone}`, hpa.targetsText);
        top.append(nameWrap, targetsEl);
        item.appendChild(top);

        const repRow = el("div", "capacity-hpa-rep-row ui-mono");
        const repLabel =
          hpa.desiredReplicas !== hpa.currentReplicas
            ? `Replicas: ${hpa.currentReplicas} → ${hpa.desiredReplicas} (min ${hpa.minReplicas} / max ${hpa.maxReplicas})`
            : `Replicas: ${hpa.currentReplicas} (min ${hpa.minReplicas} / max ${hpa.maxReplicas})`;
        repRow.appendChild(el("span", undefined, repLabel));
        item.appendChild(repRow);

        const track = el("div", "capacity-bar-track");
        track.setAttribute("role", "meter");
        track.setAttribute("aria-label", `${hpa.workloadName} replicas ${hpa.currentReplicas} of ${hpa.maxReplicas}`);
        track.setAttribute("aria-valuemin", String(hpa.minReplicas));
        track.setAttribute("aria-valuemax", String(hpa.maxReplicas));
        track.setAttribute("aria-valuenow", String(hpa.currentReplicas));
        const fill = el("div", "capacity-bar-fill");
        fill.style.width = `${hpa.fillPct}%`;
        fill.style.backgroundColor = hpa.barColor;
        track.appendChild(fill);
        item.appendChild(track);

        if (hpa.limitedReason) {
          const limBadge = makeBadge(
            "warning",
            `ScalingLimited: ${hpa.limitedReason}`,
            STATUS_COLORS.working,
            "capacity-hpa-limited-badge ui-mono",
          );
          limBadge.setAttribute("data-hpa-limited-reason", hpa.limitedReason);
          item.appendChild(limBadge);
        }

        list.appendChild(item);
      }
      hpaSection.appendChild(list);
    }

    fragments.appendChild(hpaSection);
  }

  // 5. Failed (Evicted) Pods Section
  if (vm.failedPods.length > 0) {
    const failedSection = el("section", "capacity-section capacity-failed-section");
    failedSection.setAttribute("aria-label", `Failed Evicted ${instPlural}`);
    failedSection.appendChild(
      makeCollapsibleHeader(
        `Failed / Evicted ${instPlural} (${vm.failedPods.length})`,
        "error",
        state.failedPodsCollapsed,
        "failedPodsCollapsed",
        handlers,
        [makeBadge("error", `${vm.failedPods.length} Evicted`, STATUS_COLORS.failed, "capacity-stat-pill")],
      ),
    );

    if (!state.failedPodsCollapsed) {
      const list = el("div", "capacity-list capacity-failed-list");
      for (const fp of vm.failedPods) {
        const item = el("div", "capacity-item capacity-failed-item");
        item.setAttribute("data-capacity-failed-pod", fp.id);

        const top = el("div", "capacity-item-top ui-mono");
        const left = el("span", "capacity-item-name-wrap");
        left.append(
          el("span", "capacity-item-name", fp.name),
          el("span", "capacity-ns-tag", fp.namespace),
        );
        const right = el("span", "capacity-item-badges");
        right.append(
          el("span", "capacity-node-tag", fp.nodeName),
          makeBadge("error", fp.reason, STATUS_COLORS.failed, "capacity-evicted-pill"),
        );
        top.append(left, right);
        item.appendChild(top);

        item.appendChild(el("div", "capacity-reason-text ui-mono", fp.message));
        list.appendChild(item);
      }
      failedSection.appendChild(list);
    }

    fragments.appendChild(failedSection);
  }

  // 6. Namespace Quotas & LimitRanges Section
  if (vm.quotas.length > 0 || vm.limitRanges.length > 0) {
    const quotaSection = el("section", "capacity-section capacity-quotas-section");
    quotaSection.setAttribute("aria-label", "Namespace Quotas and LimitRanges");
    const quotaPills: HTMLElement[] = [];
    if (vm.exceededQuotaCount > 0) {
      quotaPills.push(
        makeBadge("error", `${vm.exceededQuotaCount} full`, STATUS_COLORS.failed, "capacity-stat-pill"),
      );
    }
    quotaSection.appendChild(
      makeCollapsibleHeader(
        `Quotas & LimitRanges (${vm.quotas.length + vm.limitRanges.length})`,
        "shield",
        state.quotasCollapsed,
        "quotasCollapsed",
        handlers,
        quotaPills,
      ),
    );

    if (!state.quotasCollapsed) {
      const list = el("div", "capacity-list capacity-quotas-list");

      for (const q of vm.quotas) {
        const card = el(
          "div",
          `capacity-item capacity-quota-item${q.anyExceeded ? " capacity-quota-exceeded" : ""}`,
        );
        card.setAttribute("data-capacity-quota", `${q.namespace}/${q.name}`);

        const head = el("div", "capacity-item-top ui-mono");
        head.append(
          el("span", "capacity-item-name", `${q.namespace} / ${q.name}`),
          el("span", "capacity-kind-tag", "ResourceQuota"),
        );
        card.appendChild(head);

        const resList = el("div", "capacity-quota-resources");
        for (const r of q.resources) {
          const row = el("div", "capacity-quota-res-row");
          const top = el("div", "capacity-meter-head ui-mono");
          top.append(
            el("span", "capacity-quota-res-name", r.resource),
            el(
              "span",
              `capacity-quota-res-val capacity-tone-${r.tone}`,
              `${r.used} / ${r.hard} (${r.usedPct}%)`,
            ),
          );
          const track = el("div", "capacity-bar-track");
          track.setAttribute("role", "meter");
          track.setAttribute("aria-label", `${q.namespace} ${r.resource} ${r.used} of ${r.hard}`);
          track.setAttribute("aria-valuemin", "0");
          track.setAttribute("aria-valuemax", "100");
          track.setAttribute("aria-valuenow", String(Math.min(100, Math.max(0, r.usedPct))));
          const fill = el("div", "capacity-bar-fill");
          fill.style.width = `${Math.min(100, Math.max(0, r.usedPct))}%`;
          fill.style.backgroundColor = r.barColor;
          track.appendChild(fill);
          row.append(top, track);
          resList.appendChild(row);
        }
        card.appendChild(resList);
        list.appendChild(card);
      }

      for (const lr of vm.limitRanges) {
        const card = el("div", "capacity-item capacity-limitrange-item");
        card.setAttribute("data-capacity-limitrange", `${lr.namespace}/${lr.name}`);
        const head = el("div", "capacity-item-top ui-mono");
        head.append(
          el("span", "capacity-item-name", `${lr.namespace} / ${lr.name}`),
          el("span", "capacity-kind-tag", "LimitRange"),
        );
        card.appendChild(head);

        const meta = el("div", "capacity-lr-meta ui-mono");
        if (lr.defaultRequestText) {
          meta.appendChild(el("div", "capacity-lr-line", `defaultRequest: ${lr.defaultRequestText}`));
        }
        if (lr.defaultLimitText) {
          meta.appendChild(el("div", "capacity-lr-line", `default: ${lr.defaultLimitText}`));
        }
        card.appendChild(meta);
        list.appendChild(card);
      }

      quotaSection.appendChild(list);
    }

    fragments.appendChild(quotaSection);
  }

  // 7. PriorityClasses Section
  if (vm.priorityClasses.length > 0) {
    const priSection = el("section", "capacity-section capacity-priority-section");
    priSection.setAttribute("aria-label", "PriorityClasses");
    priSection.appendChild(
      makeCollapsibleHeader(
        `PriorityClasses (${vm.priorityClasses.length})`,
        "layers",
        state.priorityCollapsed,
        "priorityCollapsed",
        handlers,
      ),
    );

    if (!state.priorityCollapsed) {
      const tableWrap = el("div", "capacity-table-wrap");
      const table = el("table", "capacity-table capacity-priority-table");
      const thead = el("thead");
      const hr = el("tr");
      for (const col of ["NAME", "VALUE", "FLAGS"]) {
        hr.appendChild(el("th", undefined, col));
      }
      thead.appendChild(hr);

      const tbody = el("tbody");
      for (const pc of vm.priorityClasses) {
        const tr = el("tr", pc.builtIn ? "capacity-pc-builtin" : "capacity-pc-user");
        tr.setAttribute("data-capacity-priority-class", pc.name);

        const nameTd = el("td", "capacity-pc-name ui-mono", pc.name);
        const valTd = el("td", "capacity-pc-val ui-mono", pc.valueText);

        const flagsTd = el("td", "capacity-pc-flags ui-mono");
        const flagsWrap = el("div", "capacity-flags-wrap");
        if (pc.builtIn) {
          flagsWrap.appendChild(el("span", "capacity-flag-pill capacity-flag-builtin", "built-in"));
        }
        if (pc.globalDefault) {
          flagsWrap.appendChild(
            el("span", "capacity-flag-pill capacity-flag-default", "globalDefault"),
          );
        }
        if (pc.preemptionPolicy === "Never") {
          flagsWrap.appendChild(el("span", "capacity-flag-pill capacity-flag-never", "Never"));
        } else {
          flagsWrap.appendChild(el("span", "capacity-flag-pill", "PreemptLowerPriority"));
        }
        flagsTd.appendChild(flagsWrap);

        tr.append(nameTd, valTd, flagsTd);
        tbody.appendChild(tr);
      }

      table.append(thead, tbody);
      tableWrap.appendChild(table);
      priSection.appendChild(tableWrap);
    }

    fragments.appendChild(priSection);
  }

  // 8. Bootstrap Join Tokens Section
  if (vm.joinTokens.length > 0) {
    const tokSection = el("section", "capacity-section capacity-tokens-section");
    tokSection.setAttribute("aria-label", "Bootstrap Join Tokens");
    const tokPills: HTMLElement[] = [];
    if (vm.activeJoinTokenCount > 0) {
      tokPills.push(
        makeBadge("key", `${vm.activeJoinTokenCount} valid`, STATUS_COLORS.newVersion, "capacity-stat-pill"),
      );
    }
    if (vm.foreverJoinTokenCount > 0) {
      tokPills.push(
        makeBadge("warning", `${vm.foreverJoinTokenCount} <forever>`, STATUS_COLORS.cordoned, "capacity-stat-pill"),
      );
    }
    if (vm.expiredJoinTokenCount > 0) {
      tokPills.push(
        makeBadge("error", `${vm.expiredJoinTokenCount} expired`, STATUS_COLORS.failed, "capacity-stat-pill"),
      );
    }
    tokSection.appendChild(
      makeCollapsibleHeader(
        `Join Tokens (${vm.joinTokens.length})`,
        "key",
        state.tokensCollapsed,
        "tokensCollapsed",
        handlers,
        tokPills,
      ),
    );

    if (!state.tokensCollapsed) {
      const list = el("div", "capacity-list capacity-tokens-list ui-mono");
      for (const tok of vm.joinTokens) {
        const row = el("div", `capacity-token-row capacity-token-${tok.tone}`);
        row.setAttribute("data-capacity-token", tok.id);
        row.setAttribute("data-token-expired", String(tok.expired));

        row.appendChild(el("span", "capacity-token-id", tok.id));
        const ttlBadge = makeBadge(tok.icon, tok.ttlText, tok.color, "capacity-token-ttl");
        if (tok.forever) {
          ttlBadge.title = "Created with --ttl 0: never expires";
        } else if (tok.expired) {
          ttlBadge.title = "Expired bootstrap token";
        }
        row.appendChild(ttlBadge);
        list.appendChild(row);
      }
      tokSection.appendChild(list);
    }

    fragments.appendChild(tokSection);
  }

  // 9. Capacity Glossary Reference (collapsed by default)
  const glossarySection = el("section", "capacity-section capacity-glossary-section");
  glossarySection.setAttribute("aria-label", "Capacity Glossary");
  glossarySection.setAttribute("data-capacity-glossary", "true");
  glossarySection.appendChild(
    makeCollapsibleHeader(
      `Glossary (${CAPACITY_GLOSSARY_TERMS.length})`,
      "book",
      state.glossaryCollapsed,
      "glossaryCollapsed",
      handlers,
    ),
  );

  if (!state.glossaryCollapsed) {
    const list = el("dl", "capacity-glossary-list");
    for (const entry of CAPACITY_GLOSSARY_TERMS) {
      const item = el("div", "capacity-glossary-item");
      item.setAttribute("data-glossary-entry", entry.word.toLowerCase());
      item.append(
        el("dt", "capacity-glossary-term", entry.word),
        el("dd", "capacity-glossary-def", entry.meaning),
      );
      list.appendChild(item);
    }
    glossarySection.appendChild(list);
  }

  fragments.appendChild(glossarySection);

  return fragments;
}
