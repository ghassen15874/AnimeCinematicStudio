import * as THREE from 'three';
import { StudioError, ValidationError } from '../core/errors.js';
import { EffectsEngine } from '../effects/effects-engine.js';
import { deterministicRandom } from '../timeline/timeline.js';

const MAX_ACTIVE_WEBGL_CONTEXTS = 1;
let activeWebGLContextCount = 0;

export function getActiveWebGLContextCount() {
  return activeWebGLContextCount;
}

const ATMOSPHERE_VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ATMOSPHERE_FRAGMENT_SHADER = `
  uniform float uTime;
  uniform float uFogDensity;
  uniform float uLightRayIntensity;
  uniform float uBloomStrength;
  uniform float uHeatAmplitude;
  uniform float uHeatFrequency;
  uniform float uGradeContrast;
  uniform float uGradeBrightness;
  varying vec2 vUv;

  void main() {
    // True transparent pass when neither fog nor volumetric rays are active (eliminates grey veil!)
    if (uFogDensity <= 0.001 && uLightRayIntensity <= 0.001) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
      return;
    }

    vec2 uv = vUv;
    uv.x += sin(uv.y * uHeatFrequency + uTime * 3.5) * uHeatAmplitude;

    float ray = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i) + 1.0;
      float beam = sin((uv.x * 5.0 - uv.y * 1.4 + fi * 1.3 + sin(uTime * 0.25) * 0.1) * 3.14159);
      ray += max(0.0, beam) * 0.33;
    }

    vec3 fogTint = vec3(0.06, 0.12, 0.22);
    vec3 rayCol = vec3(0.72, 0.89, 1.0) * ray * uLightRayIntensity;
    float fogBand = smoothstep(0.32, 1.0, 1.0 - uv.y) * uFogDensity;
    vec3 col = fogTint * fogBand + rayCol;

    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col += col * max(0.0, luma - 0.35) * uBloomStrength;
    col = (col - 0.5) * uGradeContrast + 0.5;
    col *= uGradeBrightness;

    float alpha = clamp(fogBand * 0.58 + ray * uLightRayIntensity * 0.52, 0.0, 0.72);
    gl_FragColor = vec4(col, alpha);
  }
`;

const PARTICLE_VERTEX_SHADER = `
  uniform float uPointSize;
  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = max(2.0, uPointSize * (12.0 / max(1.0, -mvPos.z)));
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PARTICLE_FRAGMENT_SHADER = `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uMode; // 0=dust soft radial bokeh, 1=rain angled streak, 2=wind horizontal streak
  void main() {
    vec2 p = gl_PointCoord - vec2(0.5);
    float alpha = 0.0;
    if (uMode > 0.5 && uMode < 1.5) {
      // Raindrop angled capsule streak (slanted -12 deg)
      float ca = 0.978; float sa = 0.208;
      vec2 rp = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
      float d = length(vec2(rp.x * 5.2, rp.y * 1.1));
      alpha = smoothstep(0.5, 0.05, d);
    } else if (uMode >= 1.5) {
      // Horizontal wind filament
      float d = length(vec2(p.x * 1.1, p.y * 4.5));
      alpha = smoothstep(0.5, 0.05, d);
    } else {
      // Soft radial dust mote
      float d = length(p);
      alpha = smoothstep(0.5, 0.08, d);
    }
    if (alpha <= 0.01) discard;
    float finalA = alpha * uOpacity;
    gl_FragColor = vec4(uColor, finalA);
  }
`;

const POST_VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const BLOOM_EXTRACT_FRAGMENT_SHADER = `
  uniform sampler2D tDiffuse;
  uniform vec2 uTexelSize;
  uniform float uThreshold;
  uniform float uRadius;
  varying vec2 vUv;

  void main() {
    vec4 sum = vec4(0.0);
    float total = 0.0;
    for (int dx = -1; dx <= 1; dx++) {
      for (int dy = -1; dy <= 1; dy++) {
        vec2 off = vec2(float(dx), float(dy)) * uTexelSize * uRadius;
        vec4 s = texture2D(tDiffuse, clamp(vUv + off, vec2(0.001), vec2(0.999)));
        float luma = dot(s.rgb, vec3(0.2126, 0.7152, 0.0722));
        float weight = smoothstep(uThreshold * 0.5, uThreshold, luma);
        sum += s * weight;
        total += 1.0;
      }
    }
    gl_FragColor = sum / max(1.0, total);
  }
`;

const POST_COMPOSITE_FRAGMENT_SHADER = `
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform float uTime;
  uniform float uBloomStrength;
  uniform float uHeatAmplitude;
  uniform float uHeatFrequency;
  uniform float uGradeContrast;
  uniform float uGradeBrightness;
  uniform float uGradeSaturate;
  uniform float uFilmicStrength;
  varying vec2 vUv;

  vec3 filmicShoulder(vec3 x) {
    return (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  }

  void main() {
    vec2 uv = vUv;
    uv.x += sin(uv.y * uHeatFrequency + uTime * 3.5) * uHeatAmplitude;
    vec4 base = texture2D(tScene, clamp(uv, vec2(0.001), vec2(0.999)));
    vec4 bloom = texture2D(tBloom, clamp(uv, vec2(0.001), vec2(0.999)));

    vec3 col = base.rgb + bloom.rgb * uBloomStrength;
    vec3 film = filmicShoulder(max(vec3(0.0), col));
    col = mix(col, film, clamp(uFilmicStrength, 0.0, 1.0));
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(luma), col, uGradeSaturate);
    col = (col - 0.5) * uGradeContrast + 0.5;
    col *= uGradeBrightness;
    float alpha = clamp(max(base.a, bloom.a * uBloomStrength * 0.65), 0.0, 0.92);
    gl_FragColor = vec4(col, alpha);
  }
`;

export class GpuResourcePool {
  constructor() {
    this.textures = new Map();
    this.geometries = new Set();
    this.materials = new Set();
    this.renderTargets = new Set();
  }

  registerTexture(cacheKey, factoryOrTexture) {
    if (this.textures.has(cacheKey)) {
      return { texture: this.textures.get(cacheKey), deduplicated: true };
    }
    const tex = typeof factoryOrTexture === 'function' ? factoryOrTexture() : factoryOrTexture;
    this.textures.set(cacheKey, tex);
    return { texture: tex, deduplicated: false };
  }

  trackGeometry(g) { this.geometries.add(g); return g; }
  trackMaterial(m) { this.materials.add(m); return m; }
  trackRenderTarget(rt) { this.renderTargets.add(rt); return rt; }

  untrackAndDisposeRenderTarget(rt) {
    if (!rt) return;
    this.renderTargets.delete(rt);
    rt.dispose?.();
  }

  getStats() {
    return {
      textures: this.textures.size,
      geometries: this.geometries.size,
      materials: this.materials.size,
      renderTargets: this.renderTargets.size
    };
  }

  disposeAll() {
    for (const tex of this.textures.values()) tex?.dispose?.();
    this.textures.clear();
    for (const g of this.geometries) g?.dispose?.();
    this.geometries.clear();
    for (const m of this.materials) m?.dispose?.();
    this.materials.clear();
    for (const rt of this.renderTargets) rt?.dispose?.();
    this.renderTargets.clear();
  }
}

/**
 * Hardened Three.js WebGL Lifecycle Manager:
 * - Lazy reusable multi-pass post-processing FBOs (rtScene + half-res rtBloom) only when bloom/heat passes are active
 * - Syncs camera fovDeg, dollyZ, rollDeg with CameraController
 * - Full webglcontextlost / webglcontextrestored + partial-init GL cleanup
 */
export class WebGLManager {
  constructor(options = {}) {
    this.width = options.width ?? 1920;
    this.height = options.height ?? 1080;
    this.canvas = options.canvas || null;
    this.forceFallback = Boolean(options.forceFallback);
    this.allowFallbackOnLimit = options.allowFallbackOnLimit ?? false;
    this.allowFallbackOnContextLoss = options.allowFallbackOnContextLoss ?? true;
    this.postProcessingRequested = Boolean(options.postProcessing);
    this.maxParticles = options.maxParticles ?? 180;
    this.seed = options.seed ?? 42;

    this.initialized = false;
    this.disposed = false;
    this.fallbackActive = false;
    this.fallbackReason = null;
    this.contextLost = false;
    this.ownsWebGLContext = false;
    this.currentTime = 0;

    this.pool = new GpuResourcePool();
    this.effectsEngine = new EffectsEngine(options.effects || {});
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.atmosphereMaterial = null;
    this.particleGeometry = null;
    this.particleMaterial = null;
    this.particlePoints = null;
    this.particleBasePositions = null;
    this.fallbackCtx = null;

    // Reusable Multi-Pass Post-Processing FBO resources (allocated only when enabled)
    this._rtScene = null;
    this._rtBloom = null;
    this._postCamera = null;
    this._postQuadGeo = null;
    this._bloomExtractScene = null;
    this._bloomExtractMat = null;
    this._postCompositeScene = null;
    this._postCompositeMat = null;

    this._onContextLost = this._handleContextLost.bind(this);
    this._onContextRestored = this._handleContextRestored.bind(this);
    this._listenersAttached = false;
  }

  _isMultiPassActive() {
    if (this.fallbackActive || this.contextLost) return false;
    const fx = this.effectsEngine.effects;
    return this.postProcessingRequested || Boolean(fx.bloom_prep?.enabled) || Boolean(fx.heat_distortion_prep?.enabled);
  }

  _buildSceneGraph() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, this.width / this.height, 0.1, 200);
    this.camera.position.set(0, 0, 12);

    const quadGeo = this.pool.trackGeometry(new THREE.PlaneGeometry(24, 13.5));
    this.atmosphereMaterial = this.pool.trackMaterial(new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uFogDensity: { value: 0.35 },
        uLightRayIntensity: { value: 0.25 },
        uBloomStrength: { value: 0.45 },
        uHeatAmplitude: { value: 0.0 },
        uHeatFrequency: { value: 14.0 },
        uGradeContrast: { value: 1.04 },
        uGradeBrightness: { value: 1.0 }
      },
      vertexShader: ATMOSPHERE_VERTEX_SHADER,
      fragmentShader: ATMOSPHERE_FRAGMENT_SHADER
    }));
    this.scene.add(new THREE.Mesh(quadGeo, this.atmosphereMaterial));

    const count = this.maxParticles;
    const positions = new Float32Array(count * 3);
    this.particleBasePositions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      this.particleBasePositions[i * 3] = (deterministicRandom(this.seed, i * 3) - 0.5) * 20;
      this.particleBasePositions[i * 3 + 1] = (deterministicRandom(this.seed, i * 3 + 1) - 0.5) * 12;
      this.particleBasePositions[i * 3 + 2] = (deterministicRandom(this.seed, i * 3 + 2) - 0.5) * 6;
    }
    positions.set(this.particleBasePositions);
    this.particleGeometry = this.pool.trackGeometry(new THREE.BufferGeometry());
    this.particleGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.particleMaterial = this.pool.trackMaterial(new THREE.ShaderMaterial({
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(0xcce8ff) },
        uOpacity: { value: 0.42 },
        uPointSize: { value: 12.0 },
        uMode: { value: 0.0 }
      },
      vertexShader: PARTICLE_VERTEX_SHADER,
      fragmentShader: PARTICLE_FRAGMENT_SHADER
    }));
    this.particlePoints = new THREE.Points(this.particleGeometry, this.particleMaterial);
    this.scene.add(this.particlePoints);
  }

  _ensurePostPipeline() {
    if (!this._isMultiPassActive()) return false;
    const bloomW = Math.max(64, Math.floor(this.width / 2));
    const bloomH = Math.max(36, Math.floor(this.height / 2));

    if (!this._rtScene) {
      this._rtScene = this.pool.trackRenderTarget(new THREE.WebGLRenderTarget(this.width, this.height, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat
      }));
    } else if (this._rtScene.width !== this.width || this._rtScene.height !== this.height) {
      this._rtScene.setSize(this.width, this.height);
    }

    if (!this._rtBloom) {
      this._rtBloom = this.pool.trackRenderTarget(new THREE.WebGLRenderTarget(bloomW, bloomH, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat
      }));
    } else if (this._rtBloom.width !== bloomW || this._rtBloom.height !== bloomH) {
      this._rtBloom.setSize(bloomW, bloomH);
    }

    if (!this._postCamera) {
      this._postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this._postQuadGeo = this.pool.trackGeometry(new THREE.PlaneGeometry(2, 2));

      this._bloomExtractMat = this.pool.trackMaterial(new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: this._rtScene.texture },
          uTexelSize: { value: new THREE.Vector2(1 / bloomW, 1 / bloomH) },
          uThreshold: { value: 0.65 },
          uRadius: { value: 1.5 }
        },
        vertexShader: POST_VERTEX_SHADER,
        fragmentShader: BLOOM_EXTRACT_FRAGMENT_SHADER,
        depthWrite: false,
        depthTest: false
      }));
      this._bloomExtractScene = new THREE.Scene();
      this._bloomExtractScene.add(new THREE.Mesh(this._postQuadGeo, this._bloomExtractMat));

      this._postCompositeMat = this.pool.trackMaterial(new THREE.ShaderMaterial({
        transparent: true,
        uniforms: {
          tScene: { value: this._rtScene.texture },
          tBloom: { value: this._rtBloom.texture },
          uTime: { value: 0 },
          uBloomStrength: { value: 0.65 },
          uHeatAmplitude: { value: 0 },
          uHeatFrequency: { value: 16 },
          uGradeContrast: { value: 1.04 },
          uGradeBrightness: { value: 1.0 },
          uGradeSaturate: { value: 1.06 },
          uFilmicStrength: { value: 0.3 }
        },
        vertexShader: POST_VERTEX_SHADER,
        fragmentShader: POST_COMPOSITE_FRAGMENT_SHADER,
        depthWrite: false,
        depthTest: false
      }));
      this._postCompositeScene = new THREE.Scene();
      this._postCompositeScene.add(new THREE.Mesh(this._postQuadGeo, this._postCompositeMat));
    } else {
      this._bloomExtractMat.uniforms.uTexelSize.value.set(1 / bloomW, 1 / bloomH);
    }
    return true;
  }

  _releaseContextOwnership() {
    if (this.ownsWebGLContext && activeWebGLContextCount > 0) {
      activeWebGLContextCount--;
    }
    this.ownsWebGLContext = false;
  }

  _resetPostHandles() {
    this._rtScene = null;
    this._rtBloom = null;
    this._postCamera = null;
    this._postQuadGeo = null;
    this._bloomExtractScene = null;
    this._bloomExtractMat = null;
    this._postCompositeScene = null;
    this._postCompositeMat = null;
  }

  _handleContextLost(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    this.contextLost = true;
    this._releaseContextOwnership();
    if (this.allowFallbackOnContextLoss) {
      this._activateFallback('WebGL context lost during runtime');
    }
  }

  _handleContextRestored() {
    if (this.disposed) return;
    this.contextLost = false;
    this.fallbackActive = false;
    this.fallbackReason = null;
    this.pool.disposeAll();
    this._resetPostHandles();
    this._buildSceneGraph();
    if (!this.ownsWebGLContext && activeWebGLContextCount < MAX_ACTIVE_WEBGL_CONTEXTS) {
      activeWebGLContextCount++;
      this.ownsWebGLContext = true;
    }
    this.seek(this.currentTime);
  }

  initialize() {
    if (this.initialized) return { ok: true, mode: this.fallbackActive ? 'fallback_2d' : 'webgl' };
    if (this.disposed) throw new StudioError('WEBGL_DISPOSED', 'Cannot re-initialize a disposed WebGLManager');

    this._buildSceneGraph();

    if (this.forceFallback || !this.canvas) {
      this._activateFallback(this.forceFallback ? 'Forced Canvas2D fallback' : 'No DOM canvas provided');
      this.initialized = true;
      return { ok: true, mode: 'fallback_2d', reason: this.fallbackReason };
    }

    if (activeWebGLContextCount >= MAX_ACTIVE_WEBGL_CONTEXTS) {
      if (this.allowFallbackOnLimit) {
        this._activateFallback(`Active WebGL context limit (${MAX_ACTIVE_WEBGL_CONTEXTS}) reached`);
        this.initialized = true;
        return { ok: true, mode: 'fallback_2d', reason: this.fallbackReason };
      }
      throw new StudioError('WEBGL_CONTEXT_LIMIT', `Active high-resolution WebGL context limit (${MAX_ACTIVE_WEBGL_CONTEXTS}) reached; dispose active context before creating another`);
    }

    let gl = null;
    try {
      gl = this.canvas.getContext('webgl2', { preserveDrawingBuffer: true, alpha: true })
        || this.canvas.getContext('webgl', { preserveDrawingBuffer: true, alpha: true });
      if (!gl || (typeof gl.isContextLost === 'function' && gl.isContextLost())) {
        throw new Error('Browser canvas returned null or lost WebGL context');
      }

      if (typeof this.canvas.addEventListener === 'function' && !this._listenersAttached) {
        this.canvas.addEventListener('webglcontextlost', this._onContextLost);
        this.canvas.addEventListener('webglcontextrestored', this._onContextRestored);
        this._listenersAttached = true;
      }

      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        context: gl,
        alpha: true,
        premultipliedAlpha: false,
        antialias: true,
        preserveDrawingBuffer: true
      });
      this.renderer.setSize(this.width, this.height, false);
      this.renderer.setPixelRatio(1);
      activeWebGLContextCount++;
      this.ownsWebGLContext = true;
      this.initialized = true;
      this._ensurePostPipeline();
      return { ok: true, mode: 'webgl' };
    } catch (err) {
      try { gl?.getExtension?.('WEBGL_lose_context')?.loseContext?.(); } catch { /* ignore */ }
      this._releaseContextOwnership();
      this._activateFallback(`WebGL unavailable: ${err.message}`);
      this.initialized = true;
      return { ok: true, mode: 'fallback_2d', reason: this.fallbackReason };
    }
  }

  _activateFallback(reason) {
    this.fallbackActive = true;
    this.fallbackReason = reason;
    if (this.canvas && typeof this.canvas.getContext === 'function') {
      try { this.fallbackCtx = this.canvas.getContext('2d'); } catch { this.fallbackCtx = null; }
    }
  }

  configure(config = {}) {
    if (!this.initialized) throw new StudioError('WEBGL_NOT_INITIALIZED', 'Call initialize() before configure()');
    if (config.effects) {
      this.effectsEngine = new EffectsEngine(config.effects);
    }
    if (typeof config.postProcessing === 'boolean') {
      this.postProcessingRequested = config.postProcessing;
    }
    if (config.textures && Array.isArray(config.textures)) {
      for (const texSpec of config.textures) {
        this.pool.registerTexture(texSpec.key, () => {
          const tex = new THREE.DataTexture(
            texSpec.data || new Uint8Array([255, 255, 255, 255]),
            texSpec.width || 1,
            texSpec.height || 1,
            THREE.RGBAFormat
          );
          tex.needsUpdate = true;
          return tex;
        });
      }
    }
    this._ensurePostPipeline();
    this.seek(this.currentTime);
  }

  seek(time, cameraState = null) {
    if (!this.initialized) throw new StudioError('WEBGL_NOT_INITIALIZED', 'Call initialize() before seek()');
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
      throw new ValidationError(`Invalid WebGL seek timestamp ${time}`);
    }
    this.currentTime = time;
    const fxState = this.effectsEngine.evaluate(time, this.width, this.height);

    if (this.camera && cameraState) {
      const targetFov = cameraState.fovDeg || 45;
      if (Math.abs(this.camera.fov - targetFov) > 1e-4) {
        this.camera.fov = targetFov;
        this.camera.updateProjectionMatrix();
      }
      this.camera.position.set(
        (cameraState.effectivePanX || 0) * 0.002,
        -(cameraState.effectivePanY || 0) * 0.002,
        Math.max(1.5, 12 - (cameraState.dollyZ || 0) * 0.1)
      );
      this.camera.rotation.z = -((cameraState.effectiveRollDeg || 0) * Math.PI) / 180;
    }

    const u = this.atmosphereMaterial.uniforms;
    u.uTime.value = fxState.uniforms.uTime;
    u.uFogDensity.value = fxState.uniforms.uFogDensity;
    u.uLightRayIntensity.value = fxState.uniforms.uLightRayIntensity;
    u.uBloomStrength.value = fxState.uniforms.uBloomStrength;
    u.uHeatAmplitude.value = fxState.uniforms.uHeatAmplitude;
    u.uHeatFrequency.value = fxState.uniforms.uHeatFrequency;
    u.uGradeContrast.value = fxState.uniforms.uGradeContrast;
    u.uGradeBrightness.value = fxState.uniforms.uGradeBrightness;

    if (this._bloomExtractMat && this._postCompositeMat) {
      this._bloomExtractMat.uniforms.uThreshold.value = fxState.uniforms.uBloomThreshold;
      this._bloomExtractMat.uniforms.uRadius.value = fxState.uniforms.uBloomRadius;
      const pu = this._postCompositeMat.uniforms;
      pu.uTime.value = fxState.uniforms.uTime;
      pu.uBloomStrength.value = fxState.uniforms.uBloomStrength;
      pu.uHeatAmplitude.value = fxState.uniforms.uHeatAmplitude;
      pu.uHeatFrequency.value = fxState.uniforms.uHeatFrequency;
      pu.uGradeContrast.value = fxState.uniforms.uGradeContrast;
      pu.uGradeBrightness.value = fxState.uniforms.uGradeBrightness;
      pu.uGradeSaturate.value = fxState.uniforms.uGradeSaturate;
      pu.uFilmicStrength.value = fxState.uniforms.uFilmicStrength ?? 0.3;
    }

    const posAttr = this.particleGeometry.getAttribute('position');
    const arr = posAttr.array;
    const base = this.particleBasePositions;
    const rainOn = this.effectsEngine.effects.rain.enabled;
    const dustOn = this.effectsEngine.effects.floating_dust.enabled;
    const windOn = this.effectsEngine.effects.wind_particles.enabled;
    const anyParticles = rainOn || dustOn || windOn;
    if (this.particleMaterial?.uniforms) {
      this.particleMaterial.uniforms.uMode.value = rainOn ? 1.0 : (windOn ? 2.0 : 0.0);
      this.particleMaterial.uniforms.uPointSize.value = rainOn ? 16.0 : (windOn ? 14.0 : 8.0);
      this.particleMaterial.uniforms.uOpacity.value = anyParticles ? 0.38 : 0.0;
    }
    for (let i = 0; i < this.maxParticles; i++) {
      const bx = base[i * 3];
      const by = base[i * 3 + 1];
      const bz = base[i * 3 + 2];
      const spd = 2.5 + deterministicRandom(this.seed + 50, i) * 3.5;
      if (rainOn) {
        arr[i * 3] = ((bx - time * 1.4 + 10) % 20 + 20) % 20 - 10;
        arr[i * 3 + 1] = ((by - time * spd + 6) % 12 + 12) % 12 - 6;
      } else {
        arr[i * 3] = bx + Math.sin(time * 0.9 + i) * 0.45;
        arr[i * 3 + 1] = ((by + time * 0.35 + 6) % 12 + 12) % 12 - 6;
      }
      arr[i * 3 + 2] = bz;
    }
    posAttr.needsUpdate = true;
    return fxState;
  }

  render() {
    if (!this.initialized) throw new StudioError('WEBGL_NOT_INITIALIZED', 'Call initialize() before render()');
    if (this.renderer && this.renderer.getContext?.()?.isContextLost?.()) {
      this._handleContextLost(null);
      if (!this.allowFallbackOnContextLoss) {
        throw new StudioError('WEBGL_CONTEXT_LOST', 'WebGL context lost before render()');
      }
    }
    if (this.fallbackActive) {
      if (this.fallbackCtx) {
        const fxState = this.effectsEngine.evaluate(this.currentTime, this.width, this.height);
        this.fallbackCtx.clearRect(0, 0, this.width, this.height);
        this.effectsEngine.renderCanvas2D(this.fallbackCtx, this.width, this.height, fxState);
      }
      return { rendered: true, mode: 'fallback_2d', multiPass: false, time: this.currentTime };
    }

    if (this._ensurePostPipeline()) {
      const r = this.renderer;
      r.setRenderTarget(this._rtScene);
      r.clear();
      r.render(this.scene, this.camera);

      r.setRenderTarget(this._rtBloom);
      r.clear();
      r.render(this._bloomExtractScene, this._postCamera);

      r.setRenderTarget(null);
      r.render(this._postCompositeScene, this._postCamera);
      return { rendered: true, mode: 'webgl', multiPass: true, passes: 3, time: this.currentTime };
    }

    this.renderer.render(this.scene, this.camera);
    return { rendered: true, mode: 'webgl', multiPass: false, passes: 1, time: this.currentTime };
  }

  resize(width, height) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new ValidationError(`Invalid resize dimensions ${width}x${height}`);
    }
    this.width = width;
    this.height = height;
    if (this.camera) {
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
    if (this.renderer && !this.contextLost) {
      this.renderer.setSize(width, height, false);
    }
    this._ensurePostPipeline();
  }

  getPipelineInfo() {
    const multiPassActive = this._isMultiPassActive();
    return {
      multiPassActive,
      passes: multiPassActive
        ? ['base_atmosphere_particles', 'bloom_extract_blur_fbo', 'heat_distortion_grade_composite']
        : ['single_pass_atmosphere_particles'],
      deferredPasses: ['multi_layer_zbuffer_depth_bokeh']
    };
  }

  estimateGpuMemoryBytes() {
    let bytes = 0;
    for (const tex of this.pool.textures.values()) {
      const w = tex?.image?.width || 1;
      const h = tex?.image?.height || 1;
      bytes += w * h * 4;
    }
    for (const rt of this.pool.renderTargets) {
      bytes += (rt.width || 0) * (rt.height || 0) * 4;
    }
    if (this.renderer) {
      bytes += this.width * this.height * 4; // Canvas front/back buffer estimate
    }
    return bytes;
  }

  getResourceStats() {
    return {
      ...this.pool.getStats(),
      estimatedGpuMemoryMb: Number((this.estimateGpuMemoryBytes() / (1024 * 1024)).toFixed(2)),
      activeWebGLContexts: activeWebGLContextCount,
      fallbackActive: this.fallbackActive,
      contextLost: this.contextLost,
      multiPassActive: this._isMultiPassActive(),
      disposed: this.disposed
    };
  }

  dispose() {
    if (this.disposed) return;
    if (this._listenersAttached && this.canvas && typeof this.canvas.removeEventListener === 'function') {
      this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
      this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);
      this._listenersAttached = false;
    }
    this.pool.disposeAll();
    this._resetPostHandles();
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss?.();
      this.renderer = null;
    }
    this._releaseContextOwnership();
    this.scene = null;
    this.camera = null;
    this.fallbackCtx = null;
    this.initialized = false;
    this.disposed = true;
  }
}
