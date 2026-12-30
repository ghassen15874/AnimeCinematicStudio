import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WebGLManager,
  GpuResourcePool,
  getActiveWebGLContextCount,
  StudioError
} from '../../engine/index.js';

describe('Milestone 4 & 4.5 — WebGL Lifecycle, Context Loss & Ownership Unit Tests', () => {
  it('deduplicates GPU textures cleanly and frees all tracked resources without unused render targets', () => {
    const pool = new GpuResourcePool();
    let creations = 0;
    const fakeFactory = () => {
      creations++;
      return { disposed: false, dispose() { this.disposed = true; } };
    };
    const first = pool.registerTexture('sha256:abc', fakeFactory);
    const second = pool.registerTexture('sha256:abc', fakeFactory);
    assert.equal(creations, 1);
    assert.equal(second.deduplicated, true);
    pool.disposeAll();
    assert.equal(pool.getStats().textures, 0);

    const gl = new WebGLManager({
      width: 1920, height: 1080, forceFallback: true,
      effects: { rain: { enabled: true, count: 40 }, atmospheric_fog: { enabled: true, density: 0.4 } }
    });
    gl.initialize();
    // Unused WebGLRenderTarget is NOT silently allocated in Milestone 4.5!
    assert.equal(gl.getResourceStats().renderTargets, 0);
    gl.seek(2.5, { fovDeg: 35, dollyZ: 8, effectiveRollDeg: 3, effectivePanX: 50, effectivePanY: 10 });
    assert.equal(gl.camera.fov, 35);
    assert.equal(gl.render().mode, 'fallback_2d');

    // Double dispose is idempotent and leaves zero leaked counts
    gl.dispose();
    gl.dispose();
    assert.equal(gl.getResourceStats().disposed, true);
    assert.equal(gl.getResourceStats().geometries, 0);
    assert.throws(() => gl.seek(1.0), StudioError);
  });

  it('cleans up partial initialization failure (WEBGL_lose_context) and handles context loss/restoration events', () => {
    let lostCalled = false;
    const listeners = new Map();
    const brokenGl = {
      isContextLost: () => false,
      getExtension(name) {
        if (name === 'WEBGL_lose_context') return { loseContext() { lostCalled = true; } };
        return null;
      }
    };
    const failingCanvas = {
      width: 640, height: 360,
      addEventListener(ev, fn) { listeners.set(ev, fn); },
      removeEventListener(ev) { listeners.delete(ev); },
      getContext(kind) {
        if (kind === 'webgl2') return brokenGl; // Incomplete GL stub causes THREE.WebGLRenderer constructor to throw!
        if (kind === '2d') {
          return {
            save() {}, restore() {}, clearRect() {}, fillRect() {}, beginPath() {},
            moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {},
            createLinearGradient: () => ({ addColorStop() {} })
          };
        }
        return null;
      }
    };

    const gl = new WebGLManager({ width: 640, height: 360, canvas: failingCanvas });
    const init = gl.initialize();
    assert.equal(init.mode, 'fallback_2d');
    assert.equal(lostCalled, true, 'Must explicitly release native GL handle when THREE.WebGLRenderer throws mid-init');
    assert.equal(getActiveWebGLContextCount(), 0);

    // Trigger simulated context lost + restored handlers safely
    let prevented = false;
    listeners.get('webglcontextlost')?.({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(gl.contextLost, true);

    listeners.get('webglcontextrestored')?.();
    assert.equal(gl.contextLost, false);
    gl.dispose();
    assert.equal(listeners.size, 0, 'Must detach canvas event listeners on dispose()');
    assert.equal(getActiveWebGLContextCount(), 0);
  });
});
