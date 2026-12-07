import { WORKLOAD_PALETTE, type CameraPreset, type ClusterSnapshot, type SimEvent } from "../core/contracts";
import {
  DEMO_TOTAL_SIM_SECONDS,
  DemoTimeline,
  VM_DEMO_TOTAL_SIM_SECONDS,
  VmDemoTimeline,
} from "./demoScript";
import { createScene } from "./index";

type MockKind = "baremetal" | "vm";
interface TimelineController {
  reset(): ClusterSnapshot;
  advanceTo(targetSimSeconds: number): { snapshot: ClusterSnapshot; events: SimEvent[] };
  snapshot(): ClusterSnapshot;
}

const stage = document.getElementById("stage")!;
const captionTitleEl = document.getElementById("caption-title")!;
const captionBodyEl = document.getElementById("caption-body")!;
const opLogReadoutEl = document.getElementById("op-log-readout")!;
const clockEl = document.getElementById("clock-readout")!;
const scrubEl = document.getElementById("timeline-scrub") as HTMLInputElement;
const playBtn = document.getElementById("btn-play") as HTMLButtonElement;
const restartBtn = document.getElementById("btn-restart") as HTMLButtonElement;
const followBtn = document.getElementById("btn-follow") as HTMLButtonElement;
const legendEl = document.getElementById("workload-legend")!;
const mockBtns = [...document.querySelectorAll<HTMLButtonElement>("[data-mock]")];
const presetBtns = [...document.querySelectorAll<HTMLButtonElement>("[data-preset]")];
const speedBtns = [...document.querySelectorAll<HTMLButtonElement>("[data-speed]")];

const scene = createScene(stage);
const bareMetalTimeline = new DemoTimeline();
const vmTimeline = new VmDemoTimeline();

const params = new URLSearchParams(window.location.search);
const rawMock = params.get("mock");
let activeMock: MockKind = rawMock === "vm" ? "vm" : "baremetal";
let timeline: TimelineController = activeMock === "vm" ? vmTimeline : bareMetalTimeline;
let totalSimSeconds = activeMock === "vm" ? VM_DEMO_TOTAL_SIM_SECONDS : DEMO_TOTAL_SIM_SECONDS;

let playing = true;
let speed = 60; // 60x simSeconds/realSecond -> 3600 sim seconds in 60 real seconds
let simTime = 0;
let autoFollow = params.get("follow") === "1";
const rawPreset = params.get("preset");
let activePreset: CameraPreset =
  rawPreset === "control-plane" || rawPreset === "workers" || rawPreset === "room" ? rawPreset : "room";
let lastTickMs = performance.now();

scene.setPlaybackSpeed(speed);
scene.setCameraPreset(activePreset);
scene.setAutoFollow(autoFollow);

function renderSnapshot(snapshot: ClusterSnapshot): void {
  scene.update(snapshot);
  captionTitleEl.textContent = snapshot.caption.title;
  captionBodyEl.textContent = snapshot.caption.body;

  const logs = snapshot.operationLog;
  if (logs && logs.length > 0) {
    const tail = logs[logs.length - 1]!;
    opLogReadoutEl.textContent = `[Log ${logs.length}] ${tail.text}`;
    opLogReadoutEl.classList.add("visible");
    opLogReadoutEl.classList.toggle("error", tail.level === "error" || logs.some((l) => l.level === "error"));
  } else {
    opLogReadoutEl.textContent = "";
    opLogReadoutEl.classList.remove("visible", "error");
  }

  const realElapsed = snapshot.simSeconds / 60;
  const totalReal = Math.round(totalSimSeconds / 60);
  const simMins = Math.floor(snapshot.simSeconds / 60);
  const simSecs = Math.floor(snapshot.simSeconds % 60);
  clockEl.textContent = `Demo ${realElapsed.toFixed(1)}s / ${totalReal}.0s  ·  Sim ${String(simMins).padStart(2, "0")}:${String(simSecs).padStart(2, "0")}  (${speed}×)`;
  scrubEl.value = String(Math.round(snapshot.simSeconds));
}

function buildLegend(): void {
  const snap = timeline.snapshot();
  legendEl.innerHTML = "";
  for (const wl of snap.workloads) {
    const color = WORKLOAD_PALETTE[wl.colorIndex % WORKLOAD_PALETTE.length]!;
    const item = document.createElement("span");
    item.className = "legend-item";
    const swatch = document.createElement("span");
    swatch.className = "legend-swatch";
    swatch.style.background = color;
    const text = document.createElement("span");
    text.textContent = wl.name;
    item.append(swatch, text);
    legendEl.appendChild(item);
  }
}

function syncButtons(): void {
  playBtn.textContent = playing ? "Pause" : "Play";
  followBtn.classList.toggle("active", autoFollow);
  followBtn.textContent = autoFollow ? "Auto-follow: ON" : "Auto-follow: OFF";

  for (const btn of mockBtns) {
    btn.classList.toggle("active", btn.dataset["mock"] === activeMock);
  }
  for (const btn of presetBtns) {
    btn.classList.toggle("active", btn.dataset["preset"] === activePreset);
  }
  for (const btn of speedBtns) {
    btn.classList.toggle("active", Number(btn.dataset["speed"]) === speed);
  }
}

for (const btn of mockBtns) {
  btn.addEventListener("click", () => {
    const nextMock = btn.dataset["mock"] as MockKind | undefined;
    if (!nextMock || nextMock === activeMock) return;
    activeMock = nextMock;
    timeline = activeMock === "vm" ? vmTimeline : bareMetalTimeline;
    totalSimSeconds = activeMock === "vm" ? VM_DEMO_TOTAL_SIM_SECONDS : DEMO_TOTAL_SIM_SECONDS;
    scrubEl.max = String(totalSimSeconds);
    simTime = 0;
    const snap = timeline.reset();
    lastTickMs = performance.now();
    buildLegend();
    syncButtons();
    renderSnapshot(snap);
  });
}

for (const btn of presetBtns) {
  btn.addEventListener("click", () => {
    const preset = btn.dataset["preset"] as CameraPreset | undefined;
    if (!preset) return;
    activePreset = preset;
    scene.setCameraPreset(preset);
    syncButtons();
  });
}

for (const btn of speedBtns) {
  btn.addEventListener("click", () => {
    const next = Number(btn.dataset["speed"]);
    if (!Number.isFinite(next) || next <= 0) return;
    speed = next;
    scene.setPlaybackSpeed(speed);
    syncButtons();
    renderSnapshot(timeline.snapshot());
  });
}

playBtn.addEventListener("click", () => {
  playing = !playing;
  lastTickMs = performance.now();
  syncButtons();
});

restartBtn.addEventListener("click", () => {
  simTime = 0;
  playing = true;
  lastTickMs = performance.now();
  const snap = timeline.reset();
  renderSnapshot(snap);
  syncButtons();
});

followBtn.addEventListener("click", () => {
  autoFollow = !autoFollow;
  scene.setAutoFollow(autoFollow);
  syncButtons();
});

scrubEl.max = String(totalSimSeconds);
const rawScrub = params.get("t");
if (rawScrub !== null && Number.isFinite(Number(rawScrub))) {
  simTime = Math.max(0, Math.min(totalSimSeconds, Number(rawScrub)));
  const { events } = timeline.advanceTo(simTime);
  if (events.length > 0) scene.handleEvents(events);
  playing = false;
}
scrubEl.addEventListener("input", () => {
  simTime = Number(scrubEl.value);
  const { snapshot, events } = timeline.advanceTo(simTime);
  scene.handleEvents(events);
  renderSnapshot(snapshot);
});

buildLegend();
syncButtons();
renderSnapshot(timeline.snapshot());

function frame(nowMs: number): void {
  requestAnimationFrame(frame);
  const dtReal = Math.min(0.1, Math.max(0, (nowMs - lastTickMs) / 1000));
  lastTickMs = nowMs;

  if (playing && simTime < totalSimSeconds) {
    simTime = Math.min(totalSimSeconds, simTime + dtReal * speed);
    const { snapshot, events } = timeline.advanceTo(simTime);
    if (events.length > 0) {
      scene.handleEvents(events);
    }
    renderSnapshot(snapshot);
    if (simTime >= totalSimSeconds) {
      playing = false;
      syncButtons();
    }
  }
}

requestAnimationFrame(frame);
