import type {
  CameraPreset,
  ClusterSnapshot,
  Id,
  LessonDefinition,
  Mode,
  PlaybackState,
  PlayerAction,
  SceneController,
  SimEvent,
  Simulation,
  UICallbacks,
} from "./core/contracts";
import { LESSONS, createSimulation } from "./lessons";
import { createScene } from "./scene";
import { createUI } from "./ui";

const DEFAULT_SEED = 20261207;
const DEFAULT_SPEED = 60;
const MAX_REAL_DELTA_SECONDS = 0.25;

const app = document.querySelector<HTMLElement>("#app");
if (!app) {
  throw new Error("Missing #app container");
}
app.style.position = "relative";

const sceneContainer = document.createElement("div");
sceneContainer.style.position = "absolute";
sceneContainer.style.inset = "0";
sceneContainer.style.zIndex = "0";
sceneContainer.style.visibility = "hidden";

const uiRoot = document.createElement("div");
uiRoot.style.position = "absolute";
uiRoot.style.inset = "0";
uiRoot.style.zIndex = "10";
uiRoot.style.pointerEvents = "none";

app.replaceChildren(sceneContainer, uiRoot);

let activeLesson: LessonDefinition | null = null;
let activeMode: Mode = "walkthrough";
let activeScenarioId: Id = "";
let activeCameraPreset: CameraPreset = "room";
let sim: Simulation | null = null;
let latestSnapshot: ClusterSnapshot | null = null;
let scene: SceneController | null = null;
let debriefShown = false;
let lastFrameMs = performance.now();

const playback: PlaybackState = {
  playing: false,
  speed: DEFAULT_SPEED,
  captionsOn: true,
  autoFollow: true,
};

function dispatchEvents(events: SimEvent[]): void {
  if (events.length === 0) return;
  scene?.handleEvents(events);
  ui.handleEvents(events);
}

function syncSnapshotAndDebrief(snapshot: ClusterSnapshot): void {
  latestSnapshot = snapshot;
  if (snapshot.finished) {
    playback.playing = false;
  }
  scene?.update(snapshot);
  ui.update(snapshot, { ...playback });
  if (snapshot.finished && activeMode === "challenge" && !debriefShown && sim) {
    debriefShown = true;
    ui.showDebrief(sim.score());
  }
}

function startOrResetRun(
  lesson: LessonDefinition,
  mode: Mode,
  scenarioId: Id,
  fromTitle: boolean,
): void {
  activeLesson = lesson;
  activeMode = mode;
  activeScenarioId = scenarioId;
  debriefShown = false;
  playback.playing = true;

  if (fromTitle) {
    activeCameraPreset = "room";
    playback.speed = DEFAULT_SPEED;
    playback.captionsOn = true;
    playback.autoFollow = mode === "walkthrough";

    sceneContainer.style.visibility = "visible";
    scene?.dispose();
    scene = createScene(sceneContainer);
  }

  sim = createSimulation(lesson.id, scenarioId, mode, DEFAULT_SEED);
  const snapshot = sim.snapshot();
  lastFrameMs = performance.now();

  ui.startRun(lesson, mode, scenarioId);
  if (scene) {
    scene.setPlaybackSpeed(playback.speed);
  }
  syncSnapshotAndDebrief(snapshot);
  if (scene) {
    if (!fromTitle) {
      scene.setCameraPreset(activeCameraPreset);
    }
    scene.setAutoFollow(playback.autoFollow);
  }
}

const callbacks: UICallbacks = {
  onStartLesson(lessonId: Id, mode: Mode, scenarioId: Id): void {
    const lesson = LESSONS.find((l) => l.id === lessonId);
    if (!lesson || !lesson.available) return;
    startOrResetRun(lesson, mode, scenarioId, true);
  },

  onExitToTitle(): void {
    sim = null;
    latestSnapshot = null;
    activeLesson = null;
    playback.playing = false;
    debriefShown = false;
    scene?.dispose();
    scene = null;
    sceneContainer.style.visibility = "hidden";
    ui.showTitle(LESSONS);
  },

  onPlayPause(): void {
    if (!sim || !latestSnapshot) return;
    if (latestSnapshot.finished) {
      playback.playing = false;
    } else {
      playback.playing = !playback.playing;
    }
    lastFrameMs = performance.now();
    ui.update(latestSnapshot, { ...playback });
  },

  onNextStep(): void {
    if (!sim) return;
    const events = sim.nextStep();
    dispatchEvents(events);
    syncSnapshotAndDebrief(sim.snapshot());
  },

  onSetSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed <= 0) return;
    playback.speed = speed;
    scene?.setPlaybackSpeed(speed);
    if (latestSnapshot) {
      ui.update(latestSnapshot, { ...playback });
    }
  },

  onRestart(): void {
    if (!activeLesson || !activeScenarioId) return;
    startOrResetRun(activeLesson, activeMode, activeScenarioId, false);
  },

  onSelectScenario(scenarioId: Id): void {
    if (!activeLesson) return;
    const exists = activeLesson.scenarios.some((s) => s.id === scenarioId);
    if (!exists) return;
    startOrResetRun(activeLesson, activeMode, scenarioId, false);
  },

  onAction(action: PlayerAction): void {
    if (!sim) return;
    const events = sim.act(action);
    dispatchEvents(events);
    syncSnapshotAndDebrief(sim.snapshot());
  },

  onCameraPreset(preset: CameraPreset): void {
    activeCameraPreset = preset;
    scene?.setCameraPreset(preset);
  },

  onToggleAutoFollow(): void {
    playback.autoFollow = !playback.autoFollow;
    scene?.setAutoFollow(playback.autoFollow);
    if (latestSnapshot) {
      ui.update(latestSnapshot, { ...playback });
    }
  },

  onToggleCaptions(): void {
    playback.captionsOn = !playback.captionsOn;
    if (latestSnapshot) {
      ui.update(latestSnapshot, { ...playback });
    }
  },
};

const ui = createUI(uiRoot, callbacks);
ui.showTitle(LESSONS);

function gameLoop(nowMs: number): void {
  requestAnimationFrame(gameLoop);

  const realDelta = Math.min(MAX_REAL_DELTA_SECONDS, Math.max(0, (nowMs - lastFrameMs) / 1000));
  lastFrameMs = nowMs;

  if (!sim || !latestSnapshot) return;
  if (!playback.playing || latestSnapshot.pendingDecision || latestSnapshot.finished) return;

  const events = sim.advance(realDelta * playback.speed);
  dispatchEvents(events);
  syncSnapshotAndDebrief(sim.snapshot());
}

requestAnimationFrame(gameLoop);
