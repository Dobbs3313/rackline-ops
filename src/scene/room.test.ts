import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  AUTO_FALLBACK_MESSAGE,
  DECORATIVE_LED_PALETTE,
  DataHallRoom,
  HALL_BOUNDS,
  LowFpsFallbackMonitor,
  clampCameraToHall,
  type ResourceKind,
  type RoomEnvMapHandle,
  type RoomRendererAdapter,
} from "./room";

function createMockRenderer(): RoomRendererAdapter {
  return {
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1.0,
    shadowMap: {
      enabled: false,
      type: THREE.PCFShadowMap,
      needsUpdate: false,
    },
  };
}

interface TrackedResource {
  kind: ResourceKind;
  disposedCount: number;
}

function createTrackingHarness() {
  const created: TrackedResource[] = [];
  const envMapDisposals: number[] = [];

  const onResourceCreated = (
    kind: ResourceKind,
    resource: { dispose: () => void },
  ) => {
    const entry: TrackedResource = { kind, disposedCount: 0 };
    created.push(entry);
    const origDispose = resource.dispose.bind(resource);
    resource.dispose = () => {
      entry.disposedCount++;
      origDispose();
    };
  };

  const envMapFactory = (): RoomEnvMapHandle => {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const idx = envMapDisposals.length;
    envMapDisposals.push(0);
    return {
      texture: tex,
      dispose: () => {
        envMapDisposals[idx] = (envMapDisposals[idx] ?? 0) + 1;
        tex.dispose();
      },
    };
  };

  return { created, envMapDisposals, onResourceCreated, envMapFactory };
}

describe("scene/room", () => {
  it("switches across daylight, simple, and night styles while disposing 100% of replaced GPU resources with zero leaks", () => {
    const scene = new THREE.Scene();
    const renderer = createMockRenderer();
    const harness = createTrackingHarness();

    const room = new DataHallRoom(scene, renderer, {
      initialStyle: "daylight",
      envMapFactory: harness.envMapFactory,
      onResourceCreated: harness.onResourceCreated,
    });

    // Daylight defaults
    expect(room.getStyle()).toBe("daylight");
    expect(scene.environment).not.toBeNull();
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);
    expect((scene.background as THREE.Color).getHexString()).toBe("dce6f2");
    expect(scene.fog).toBeInstanceOf(THREE.Fog);

    const daylightEndIdx = harness.created.length;
    expect(daylightEndIdx).toBeGreaterThan(10);

    // Switch daylight -> simple
    room.setStyle("simple");
    expect(room.getStyle()).toBe("simple");
    expect(scene.environment).toBeNull();
    expect(renderer.shadowMap.enabled).toBe(false);
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);

    // Every single daylight resource (geometries, materials, textures, instancedMeshes, env RT) disposed
    for (let i = 0; i < daylightEndIdx; i++) {
      expect(harness.created[i]!.disposedCount).toBe(1);
    }
    expect(harness.envMapDisposals[0]).toBe(1);

    const simpleEndIdx = harness.created.length;
    expect(simpleEndIdx).toBeGreaterThan(daylightEndIdx);

    // Switch simple -> night
    room.setStyle("night");
    expect(room.getStyle()).toBe("night");
    expect(scene.environment).toBeNull();
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
    expect((scene.background as THREE.Color).getHexString()).toBe("090d14");
    expect(scene.fog).toBeInstanceOf(THREE.FogExp2);

    for (let i = daylightEndIdx; i < simpleEndIdx; i++) {
      expect(harness.created[i]!.disposedCount).toBe(1);
    }

    const nightEndIdx = harness.created.length;

    // Switch night -> daylight -> night -> simple -> daylight
    room.setStyle("daylight");
    for (let i = simpleEndIdx; i < nightEndIdx; i++) {
      expect(harness.created[i]!.disposedCount).toBe(1);
    }
    expect(scene.environment).not.toBeNull();

    room.setStyle("night");
    room.setStyle("simple");
    room.setStyle("daylight");

    // Final dispose leaves 0 undisposed GPU resources across the entire lifetime
    room.dispose();
    expect(scene.environment).toBeNull();
    for (const entry of harness.created) {
      expect(entry.disposedCount).toBe(1);
    }
    expect(harness.envMapDisposals.every((count) => count === 1)).toBe(true);
  });

  it("keeps daylight decorative hall well within <= 150 extra draw calls over night using InstancedMesh", () => {
    const scene = new THREE.Scene();
    const renderer = createMockRenderer();
    const harness = createTrackingHarness();

    const room = new DataHallRoom(scene, renderer, {
      initialStyle: "night",
      envMapFactory: harness.envMapFactory,
    });
    const nightCounts = room.getActiveResourceCounts();

    room.setStyle("daylight");
    const daylightCounts = room.getActiveResourceCounts();
    const extraDrawCalls = daylightCounts.meshDrawCalls - nightCounts.meshDrawCalls;

    expect(daylightCounts.instancedMeshes).toBeGreaterThanOrEqual(8);
    expect(extraDrawCalls).toBeGreaterThan(0);
    expect(extraDrawCalls).toBeLessThanOrEqual(150);
    // Should actually be very lean (~25-35 draw calls)
    expect(extraDrawCalls).toBeLessThanOrEqual(45);

    room.setStyle("simple");
    const simpleCounts = room.getActiveResourceCounts();
    expect(simpleCounts.renderTargets).toBe(0);
    expect(simpleCounts.meshDrawCalls).toBeLessThan(daylightCounts.meshDrawCalls);
    expect(simpleCounts.meshDrawCalls).toBeLessThanOrEqual(10);

    room.dispose();
  });

  it("uses strictly cool-white / pale-blue LEDs on decorative racks (never red, amber, or green)", () => {
    const color = new THREE.Color();
    const hsl = { h: 0, s: 0, l: 0 };

    for (const hex of DECORATIVE_LED_PALETTE) {
      color.set(hex);
      color.getHSL(hsl);
      // Blue channel must dominate or equal red/green (cool white or soft blue only)
      expect(color.b).toBeGreaterThanOrEqual(color.r);
      expect(color.b).toBeGreaterThanOrEqual(color.g);
      // Hue must lie strictly in the cool-blue range [0.52..0.68] (never red/amber ~0..0.18 or green ~0.22..0.46)
      expect(hsl.h).toBeGreaterThanOrEqual(0.52);
      expect(hsl.h).toBeLessThanOrEqual(0.68);
    }

    // Also inspect actual instanced colors placed in the daylight hall
    const scene = new THREE.Scene();
    const renderer = createMockRenderer();
    const room = new DataHallRoom(scene, renderer, {
      initialStyle: "daylight",
      envMapFactory: () => null,
    });

    let checkedColoredInstances = 0;
    room.getActiveGroup().traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.instanceColor) {
        for (let i = 0; i < obj.count; i++) {
          obj.getColorAt(i, color);
          color.getHSL(hsl);
          expect(color.b).toBeGreaterThanOrEqual(color.r - 1e-4);
          expect(color.b).toBeGreaterThanOrEqual(color.g - 1e-4);
          checkedColoredInstances++;
        }
      }
    });
    expect(checkedColoredInstances).toBeGreaterThan(20);
    room.dispose();
  });

  it("never places decorative racks between camera presets (+Z) and lesson racks or inside lesson clearance", () => {
    const scene = new THREE.Scene();
    const renderer = createMockRenderer();
    const room = new DataHallRoom(scene, renderer, {
      initialStyle: "daylight",
      envMapFactory: () => null,
    });

    room.updateLayoutClearance(-7.0, 9.5, 8.0);
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const quat = new THREE.Quaternion();

    room.getActiveGroup().traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh)) return;
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, mat);
        mat.decompose(pos, quat, scale);
        // Any tall vertical rack-like object (height >= 5, near floor) must NEVER sit in front of lesson racks
        if (scale.y >= 5.0 && pos.y < 5.0 && Math.abs(pos.x) < 20) {
          expect(pos.z).toBeLessThanOrEqual(0.2);
          if (pos.z > -3.0) {
            // Main-row flank racks stay strictly clear of lesson rack span [-7.0, 9.5]
            expect(pos.x < -9.5 || pos.x > 12.0).toBe(true);
          }
        }
      }
    });

    room.dispose();
  });

  it("triggers one-time low-FPS auto-fallback after 5 continuous seconds below 30 fps in daylight", () => {
    const monitor = new LowFpsFallbackMonitor();

    // Warmup phase (1.5s) at 20 fps should NOT trigger early
    for (let i = 0; i < 30; i++) {
      const res = monitor.recordFrame(0.05, "daylight", true);
      expect(res.shouldFallback).toBe(false);
    }

    // 4.5s at 20 fps (90 frames * 0.05s) -> still below 5s threshold
    for (let i = 0; i < 90; i++) {
      const res = monitor.recordFrame(0.05, "daylight", true);
      expect(res.shouldFallback).toBe(false);
    }

    // Next 0.6s pushes continuous low-FPS streak past 5.0s -> triggers ONCE
    let triggeredCount = 0;
    let triggerMsg = "";
    let triggerStyle = "";
    for (let i = 0; i < 15; i++) {
      const res = monitor.recordFrame(0.05, "daylight", true);
      if (res.shouldFallback) {
        triggeredCount++;
        triggerMsg = res.message ?? "";
        triggerStyle = res.nextStyle ?? "";
      }
    }
    expect(triggeredCount).toBe(1);
    expect(triggerStyle).toBe("simple");
    expect(triggerMsg).toBe(AUTO_FALLBACK_MESSAGE);
    expect(monitor.hasAutoFallenBack()).toBe(true);

    // Even if user switches back to daylight and stays at 20 fps for another 10s, NEVER triggers twice
    for (let i = 0; i < 200; i++) {
      const res = monitor.recordFrame(0.05, "daylight", true);
      expect(res.shouldFallback).toBe(false);
    }
  });

  it("does not trigger low-FPS fallback when FPS recovers, tab is hidden, hitch occurs, or room is simple/night", () => {
    const monitor = new LowFpsFallbackMonitor();

    // Pass warmup at 60 fps
    for (let i = 0; i < 100; i++) {
      expect(monitor.recordFrame(1 / 60, "daylight", true).shouldFallback).toBe(false);
    }

    // Hidden tab at 10 fps for 10s must not trigger
    for (let i = 0; i < 100; i++) {
      expect(monitor.recordFrame(0.1, "daylight", false).shouldFallback).toBe(false);
    }

    // Single large tab-resume hitch (2.5s) must not trigger
    expect(monitor.recordFrame(2.5, "daylight", true).shouldFallback).toBe(false);

    // Dip to 20 fps for 4s, then recover to 60 fps for 1s, then dip again for 4s -> never reaches 5 continuous seconds
    for (let i = 0; i < 80; i++) {
      expect(monitor.recordFrame(0.05, "daylight", true).shouldFallback).toBe(false);
    }
    for (let i = 0; i < 60; i++) {
      expect(monitor.recordFrame(1 / 60, "daylight", true).shouldFallback).toBe(false);
    }
    for (let i = 0; i < 80; i++) {
      expect(monitor.recordFrame(0.05, "daylight", true).shouldFallback).toBe(false);
    }

    // Simple and Night styles never trigger fallback even at 15 fps for 10s
    const simpleMonitor = new LowFpsFallbackMonitor();
    for (let i = 0; i < 200; i++) {
      expect(simpleMonitor.recordFrame(1 / 15, "simple", true).shouldFallback).toBe(false);
      expect(simpleMonitor.recordFrame(1 / 15, "night", true).shouldFallback).toBe(false);
    }
  });

  it("clamps camera and orbit target strictly inside the data hall and above the floor", () => {
    const cam = new THREE.Vector3(-80, -3, 99);
    const target = new THREE.Vector3(50, -2, -40);
    clampCameraToHall(cam, target);

    expect(cam.x).toBeGreaterThanOrEqual(HALL_BOUNDS.cameraMinX);
    expect(cam.x).toBeLessThanOrEqual(HALL_BOUNDS.cameraMaxX);
    expect(cam.y).toBeGreaterThanOrEqual(HALL_BOUNDS.cameraMinY);
    expect(cam.y).toBeLessThanOrEqual(HALL_BOUNDS.cameraMaxY);
    expect(cam.z).toBeGreaterThanOrEqual(HALL_BOUNDS.cameraMinZ);
    expect(cam.z).toBeLessThanOrEqual(HALL_BOUNDS.cameraMaxZ);

    expect(target.x).toBeGreaterThanOrEqual(HALL_BOUNDS.targetMinX);
    expect(target.x).toBeLessThanOrEqual(HALL_BOUNDS.targetMaxX);
    expect(target.y).toBeGreaterThanOrEqual(HALL_BOUNDS.targetMinY);
    expect(target.y).toBeLessThanOrEqual(HALL_BOUNDS.targetMaxY);
    expect(target.z).toBeGreaterThanOrEqual(HALL_BOUNDS.targetMinZ);
    expect(target.z).toBeLessThanOrEqual(HALL_BOUNDS.targetMaxZ);
  });
});
