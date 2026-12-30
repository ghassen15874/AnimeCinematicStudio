import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CameraController,
  Compositor2D,
  MultiPlane25D,
  computeDepthOfFieldBlur,
  ValidationError
} from '../../engine/index.js';

describe('Milestone 4 & 4.5 — render25d Multi-Plane & Unified CameraController Tests', () => {
  it('computes real depth-based perspective scaling, parallax divergence, unified DOF blur, and depth sort', () => {
    const cam = new CameraController({
      fps: 24,
      initial: { panX: 0, panY: 0, dollyZ: 0, zoom: 1, focalLength: 50, focusDistance: 50, aperture: 2.8 },
      keyframes: [
        { t: 0, value: { panX: 0, dollyZ: 0, zoom: 1.0, yawDeg: 0 } },
        { t: 2, value: { panX: 200, dollyZ: 10, zoom: 1.1, yawDeg: 2 }, easing: 'linear' }
      ]
    });

    const comp2D = new Compositor2D({
      width: 3840,
      height: 2160,
      layers: [
        { id: 'fg_leaves', type: 'foreground_element', zIndex: 10, depthZ: 20, parallaxFactor: 1.3 },
        { id: 'sky_horizon', type: 'background_plate', zIndex: 50, depthZ: -50, parallaxFactor: 0.25 },
        { id: 'hero_plane', type: 'character_art', zIndex: 30, depthZ: 0, parallaxFactor: 1.0 }
      ]
    });

    const mp = new MultiPlane25D({ width: 3840, height: 2160, nearClip: 0.5 });
    const camState0 = cam.evaluate(0);
    const camState1 = cam.evaluate(1.0); // panX=100, dollyZ=5, zoom=1.05, yawDeg=1

    const planes0 = mp.project(comp2D.evaluateLayers(0), camState0);
    const planes1 = mp.project(comp2D.evaluateLayers(1.0), camState1);

    assert.deepEqual(planes1.map(p => p.id), ['sky_horizon', 'hero_plane', 'fg_leaves']);
    // At t=0 hero (depthZ=0) is at focusDistance=50 => ZERO blur!
    assert.equal(planes0[1].projected.blurPx, 0);

    const sky = planes1[0].projected;
    const hero = planes1[1].projected;
    const fg = planes1[2].projected;

    // Dolly forward enlarges hero vs t=0
    assert.ok(hero.scaleX > planes0[1].projected.scaleX);
    assert.ok(sky.scaleX < hero.scaleX && hero.scaleX < fg.scaleX);
    assert.ok(Math.abs(fg.screenX) > Math.abs(hero.screenX) && Math.abs(hero.screenX) > Math.abs(sky.screenX));
    assert.ok(sky.blurPx > hero.blurPx);
  });

  it('keeps yaw/pitch angular shifts resolution-independent across 1080p and 4K, handles handheld, and unifies DOF', () => {
    const cam = new CameraController({
      fps: 24,
      initial: { yawDeg: 6, pitchDeg: -4, focalLength: 50, dollyZ: 12 },
      handheld: { amplitudePx: 8, rotDeg: 0.4, freqHz: 1.5, seed: 33 }
    });
    const layers = new Compositor2D({ layers: [{ id: 'p', type: 'character_art', depthZ: 0 }] }).evaluateLayers(0.75);
    const st = cam.evaluate(0.75);

    const mp960 = new MultiPlane25D({ width: 960, height: 540 });
    const mp3840 = new MultiPlane25D({ width: 3840, height: 2160 });

    const proj960 = mp960.project(layers, st)[0].projected;
    const proj3840 = mp3840.project(layers, st)[0].projected;

    // Yaw shift normalized to viewport width matches at identical ratio
    assert.ok(Math.abs(proj3840.screenX / 3840 - proj960.screenX / 960) < 0.02);
    // Unified optical DOF: dollyZ=12, depthZ=0, focalLength=50 => planeDistance = 38 => zero blur when focusDistance=38!
    assert.equal(computeDepthOfFieldBlur(0, 12, 38, 2.8, 14, 50), 0);
    assert.throws(() => cam.evaluate(-0.1), ValidationError);
  });

  it('culls planes passing behind camera nearClip and evaluates deterministic camera shake impulses', () => {
    const cam = new CameraController({
      fps: 24,
      initial: { dollyZ: 49.6, focalLength: 50 },
      shakes: [{ tStart: 1.0, duration: 0.5, amplitude: 24, rotDeg: 1.5, seed: 88 }]
    });
    const comp2D = new Compositor2D({ layers: [{ id: 'behind_cam', type: 'prop', depthZ: 0 }] });
    const mp = new MultiPlane25D({ nearClip: 0.5 });

    const projected = mp.project(comp2D.evaluateLayers(1.1), cam.evaluate(1.1));
    assert.equal(projected[0].projected.culled, true);

    const sA = cam.evaluate(1.125);
    const sB = cam.evaluate(1.125);
    assert.deepEqual(sA.shakeOffset, sB.shakeOffset);
    assert.notEqual(sA.shakeOffset.dx, 0);
    assert.equal(cam.evaluate(2.0).shakeOffset.dx, 0);
  });
});
