import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { frameToTime, buildSceneTimeline } from '../timeline/timeline.js';
import { loadScene } from '../core/scene-manager.js';
import { OutputManager, sha256Buffer } from '../output/output-manager.js';
import { QualityControlEngine, decodePngRgba } from '../quality-control/qc-engine.js';
import { COMPOSITING_STAGES } from '../render2d/compositor-2d.js';
import { EdlTimeline } from '../editing/edl-engine.js';
import { SynchronizedTimeline } from '../editing/av-sync.js';
import { TransitionEngine } from '../transitions/transition-engine.js';
import { AssetError, StudioError, ValidationError } from '../core/errors.js';
import { resolveVaultAssetRef } from '../assets/character-vault.js';

const require = createRequire(import.meta.url);
const STUDIO_ROOT = path.resolve(import.meta.dirname, '..', '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml'
};

function defaultPlaywrightLoader() {
  const { chromium } = require('../../../html-anime/node_modules/playwright');
  return chromium;
}

export function probeNvidiaSmi() {
  try {
    const out = execFileSync('nvidia-smi', [
      '--query-gpu=name,driver_version,memory.total,memory.used,memory.free',
      '--format=csv,noheader,nounits'
    ], { encoding: 'utf8', timeout: 2000 }).trim();
    if (!out) return null;
    const parts = out.split('\n')[0].split(',').map(s => s.trim());
    return {
      name: parts[0] || null,
      driverVersion: parts[1] || null,
      memoryTotalMb: Number(parts[2]) || 0,
      memoryUsedMb: Number(parts[3]) || 0,
      memoryFreeMb: Number(parts[4]) || 0
    };
  } catch {
    return null;
  }
}

export function buildChromiumGpuLaunchConfig(gpuBackend = 'swiftshader', { preferDiscreteGpu = true } = {}) {
  if (gpuBackend === 'hardware') {
    const env = { ...process.env };
    if (preferDiscreteGpu) {
      env.__NV_PRIME_RENDER_OFFLOAD = '1';
      env.__GLX_VENDOR_LIBRARY_NAME = 'nvidia';
    }
    return {
      requestedBackend: 'hardware',
      args: [
        '--use-gl=angle',
        '--use-angle=gl',
        '--enable-webgl',
        '--ignore-gpu-blocklist'
      ],
      env
    };
  }
  return {
    requestedBackend: 'swiftshader',
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist'
    ],
    env: { ...process.env }
  };
}

export function isSoftwareWebGLRenderer(unmaskedRenderer = '', renderer = '') {
  const txt = `${unmaskedRenderer || ''} ${renderer || ''}`;
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(txt);
}

/**
 * Launch and inspect the actual WebGL driver reported by Chromium rather than trusting CLI flags.
 */
export async function probeGpuBackend({
  gpuBackend = 'hardware',
  preferDiscreteGpu = true,
  executablePath = fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined,
  chromiumLoader = defaultPlaywrightLoader
} = {}) {
  const nvidiaSmi = probeNvidiaSmi();
  const launchCfg = buildChromiumGpuLaunchConfig(gpuBackend, { preferDiscreteGpu });
  const chromium = chromiumLoader();
  let browser = null;
  try {
    const opts = { headless: true, args: launchCfg.args, env: launchCfg.env };
    if (executablePath) opts.executablePath = executablePath;
    browser = await chromium.launch(opts);
    const page = await browser.newPage();
    const webgl = await page.evaluate(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (!gl) return { ok: false, webgl2: false };
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        ok: true,
        webgl2: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
        vendor: gl.getParameter(gl.VENDOR),
        renderer: gl.getParameter(gl.RENDERER),
        unmaskedVendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null,
        unmaskedRenderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
        maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE)
      };
    });
    const isHardwareGpu = Boolean(webgl.ok) && !isSoftwareWebGLRenderer(webgl.unmaskedRenderer, webgl.renderer);
    return {
      requestedBackend: gpuBackend,
      actualBackend: isHardwareGpu ? 'hardware' : (webgl.ok ? 'swiftshader' : 'unavailable'),
      isHardwareGpu,
      webgl,
      nvidiaSmi
    };
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* ignore */ }
    }
  }
}

/**
 * Pixel-exact RGB/RGBA parity metric across two rendered PNG buffers (e.g., SwiftShader vs RTX 3050 Hardware).
 */
export function comparePngBuffersParity(pngA, pngB) {
  const a = decodePngRgba(pngA);
  const b = decodePngRgba(pngB);
  if (a.width !== b.width || a.height !== b.height) {
    throw new ValidationError(`Backend parity dimension mismatch (${a.width}x${a.height} vs ${b.width}x${b.height})`);
  }
  const pixelCount = a.width * a.height;
  let sumAbs = 0;
  let sumSq = 0;
  let maxAbsDiff = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    for (let c = 0; c < 3; c++) {
      const diff = Math.abs(a.rgba[i + c] - b.rgba[i + c]);
      sumAbs += diff;
      sumSq += diff * diff;
      if (diff > maxAbsDiff) maxAbsDiff = diff;
    }
  }
  const samples = pixelCount * 3;
  const meanAbsErrorPerChannel = Number((sumAbs / samples).toFixed(4));
  const rmsePerChannel = Number(Math.sqrt(sumSq / samples).toFixed(4));
  return {
    width: a.width,
    height: a.height,
    pixelCount,
    meanAbsErrorPerChannel,
    rmsePerChannel,
    maxAbsDiff,
    withinToleranceMae2: meanAbsErrorPerChannel <= 2.0
  };
}

function assertCleanRelativePath(rel) {
  if (typeof rel !== 'string' || rel.includes('\0') || rel.includes('\\')) {
    throw new StudioError('PATH_TRAVERSAL', `Invalid asset path characters in "${rel}"`);
  }
  const parts = rel.split('/');
  if (parts.some(p => p === '..' || p === '.')) {
    throw new StudioError('PATH_TRAVERSAL', `Path traversal segment forbidden in "${rel}"`);
  }
}

function resolveConfinedFile(rawCandidate, rootDir, errorCodePrefix = 'ROOT') {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(rawCandidate);
  if (absTarget !== absRoot && !absTarget.startsWith(absRoot + path.sep)) {
    throw new StudioError('PATH_TRAVERSAL', `Asset path escapes ${errorCodePrefix}: "${rawCandidate}"`, { rawCandidate, rootDir });
  }
  if (!fs.existsSync(absTarget) || !fs.statSync(absTarget).isFile()) {
    throw new AssetError('MISSING_RUNTIME_ASSET', `Required scene asset file does not exist on disk: "${rawCandidate}"`, {
      src: rawCandidate,
      resolved: absTarget
    });
  }
  const realRoot = fs.realpathSync(absRoot);
  const realTarget = fs.realpathSync(absTarget);
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    throw new AssetError(`SYMLINK_OUTSIDE_${errorCodePrefix}`, `Symlink asset escapes ${errorCodePrefix}: "${rawCandidate}"`, {
      rawCandidate,
      realTarget
    });
  }
  return {
    abs: realTarget,
    rel: path.relative(realRoot, realTarget).split(path.sep).join('/')
  };
}

function resolveProjectVaultRoot(projectRoot, studioRoot, options = {}) {
  if (options.vaultRoot === null) return null;
  if (typeof options.vaultRoot === 'string' && options.vaultRoot.trim()) {
    return path.resolve(options.vaultRoot);
  }
  if (projectRoot) {
    const pJson = path.join(projectRoot, 'production', 'project.json');
    if (fs.existsSync(pJson)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pJson, 'utf8'));
        if (typeof parsed.vaultRoot === 'string' && parsed.vaultRoot.trim()) {
          return path.isAbsolute(parsed.vaultRoot)
            ? path.resolve(parsed.vaultRoot)
            : path.resolve(projectRoot, parsed.vaultRoot);
        }
      } catch { /* ignore invalid project.json here; loadProject handles schema errors */ }
    }
  }
  if (options.allowDefaultVault !== false) {
    const defaultVault = path.join(studioRoot, 'vault');
    if (fs.existsSync(defaultVault)) return defaultVault;
  }
  return null;
}

/**
 * Deterministic Multi-Pass Chromium Frame Renderer.
 * Guarantees bit-repeatable frame output at t = frameIndex / fps, asset readiness enforcement,
 * 1-context WebGL memory discipline, safe cancellation/resume, and integrated QC reporting.
 */
export class DeterministicRenderer {
  constructor(options = {}) {
    this.projectId = options.projectId || 'default_project';
    this.projectRoot = options.projectRoot ? path.resolve(options.projectRoot) : null;
    this.studioRoot = path.resolve(options.studioRoot || STUDIO_ROOT);
    this.vaultRoot = resolveProjectVaultRoot(this.projectRoot, this.studioRoot, options);
    this.width = options.width ?? 1280;
    this.height = options.height ?? 720;
    this.fps = options.fps ?? 24;
    this.executablePath = options.executablePath || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
    this.gpuBackend = options.gpuBackend || 'swiftshader';
    if (!['swiftshader', 'hardware'].includes(this.gpuBackend)) {
      throw new ValidationError(`Unsupported gpuBackend "${this.gpuBackend}" (expected "swiftshader" or "hardware")`);
    }
    this.preferDiscreteGpu = options.preferDiscreteGpu ?? true;
    this.requireHardwareGpu = Boolean(options.requireHardwareGpu ?? false);
    this.gpuInfo = null;
    this.maxConcurrency = 1; // Enforce 1 active high-resolution WebGL context for 4GB VRAM stability
    this.postProcessing = Boolean(options.postProcessing ?? false);
    this.strictAssetReadiness = options.strictAssetReadiness ?? true;
    this.disposeBetweenShots = options.disposeBetweenShots ?? false;
    this.maxCacheEntries = options.maxCacheEntries;
    this.celCacheCapacity = options.celCacheCapacity;
    this.lookaheadFrames = options.lookaheadFrames ?? 4;

    this.outputManager = new OutputManager(
      options.outputDir || path.join(this.projectRoot || this.studioRoot, 'output')
    );
    this.qcEngine = new QualityControlEngine(options.qcOptions || {});
    this._chromiumFactory = options.chromiumLoader || defaultPlaywrightLoader;

    this.initialized = false;
    this.disposed = false;
    this.cancelled = false;
    this.activeScene = null;
    this.prepared = false;

    this._server = null;
    this._baseUrl = null;
    this._browser = null;
    this._context = null;
    this._page = null;
    this._routeHandlers = options.extraStaticMap || null;

    this._perf = this._createEmptyPerfState();
  }

  _createEmptyPerfState() {
    const mem = process.memoryUsage();
    return {
      assetPrepMs: 0,
      framesRendered: 0,
      framesSkippedResume: 0,
      renderFailures: 0,
      totalFrameRenderMs: 0,
      peakHeapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
      peakRssMb: Number((mem.rss / (1024 * 1024)).toFixed(2)),
      peakWebGLTextures: 0,
      peakWebGLRenderTargets: 0,
      peakEstimatedGpuMemoryMb: 0,
      peakHostVramUsedMb: 0,
      peakCacheSize: 0,
      lastCacheStats: null
    };
  }

  _sampleMemoryAndGpu(webglStats = null) {
    const mem = process.memoryUsage();
    const heapMb = mem.heapUsed / (1024 * 1024);
    const rssMb = mem.rss / (1024 * 1024);
    if (heapMb > this._perf.peakHeapUsedMb) this._perf.peakHeapUsedMb = Number(heapMb.toFixed(2));
    if (rssMb > this._perf.peakRssMb) this._perf.peakRssMb = Number(rssMb.toFixed(2));
    if (webglStats) {
      this._perf.peakWebGLTextures = Math.max(this._perf.peakWebGLTextures, webglStats.textures || 0);
      this._perf.peakWebGLRenderTargets = Math.max(this._perf.peakWebGLRenderTargets, webglStats.renderTargets || 0);
      this._perf.peakEstimatedGpuMemoryMb = Math.max(this._perf.peakEstimatedGpuMemoryMb, webglStats.estimatedGpuMemoryMb || 0);
    }
    if (this.gpuBackend === 'hardware') {
      const smi = probeNvidiaSmi();
      if (smi?.memoryUsedMb) {
        this._perf.peakHostVramUsedMb = Math.max(this._perf.peakHostVramUsedMb, smi.memoryUsedMb);
      }
    }
  }

  _createHarnessHtml() {
    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; overflow: hidden; background: #000; }
    #stage { position: relative; }
  </style>
  <script type="importmap">
    { "imports": { "three": "/node_modules/three/build/three.module.js" } }
  </script>
</head>
<body>
  <div id="stage"></div>
  <script type="module">
    import { mountHybridStage, getActiveWebGLContextCount } from '/engine/browser.js';
    window.__ACS = {
      mountHybridStage,
      getActiveWebGLContextCount,
      stage: null
    };
  </script>
</body>
</html>`;
  }

  async _startServer() {
    if (this._server) return;
    const html = this._createHarnessHtml();
    const server = http.createServer((req, res) => {
      const reqUrl = (req.url || '/').split('?')[0];
      if (reqUrl === '/__renderer_harness__.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (this._routeHandlers && this._routeHandlers.has(reqUrl)) {
        const entry = this._routeHandlers.get(reqUrl);
        res.writeHead(200, { 'Content-Type': entry.mimeType || 'application/octet-stream' });
        res.end(entry.buffer);
        return;
      }

      if (reqUrl.startsWith('/__vault__/')) {
        if (!this.vaultRoot || !fs.existsSync(this.vaultRoot)) {
          res.writeHead(404); res.end('No vaultRoot'); return;
        }
        let rel;
        try {
          rel = decodeURIComponent(reqUrl.slice('/__vault__/'.length));
          assertCleanRelativePath(rel);
        } catch {
          res.writeHead(403); res.end('Forbidden vault path'); return;
        }
        const ext = path.extname(rel).toLowerCase();
        if (!MIME_TYPES[ext] || ext === '.html' || ext === '.js' || ext === '.mjs') {
          res.writeHead(403); res.end('Unsupported vault asset extension'); return;
        }
        try {
          const { abs } = resolveConfinedFile(path.resolve(this.vaultRoot, rel), this.vaultRoot, 'VAULT');
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] });
          fs.createReadStream(abs).pipe(res);
          return;
        } catch (err) {
          res.writeHead(err?.code === 'MISSING_RUNTIME_ASSET' ? 404 : 403);
          res.end(err?.code === 'MISSING_RUNTIME_ASSET' ? 'Not found' : 'Forbidden vault path');
          return;
        }
      }

      if (reqUrl.startsWith('/__project__/')) {
        if (!this.projectRoot) {
          res.writeHead(404); res.end('No projectRoot'); return;
        }
        let rel;
        try {
          rel = decodeURIComponent(reqUrl.slice('/__project__/'.length));
          assertCleanRelativePath(rel);
        } catch {
          res.writeHead(403); res.end('Forbidden'); return;
        }
        try {
          const { abs } = resolveConfinedFile(path.resolve(this.projectRoot, rel), this.projectRoot, 'PROJECT');
          const ext = path.extname(abs).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          fs.createReadStream(abs).pipe(res);
          return;
        } catch {
          res.writeHead(403); res.end('Forbidden'); return;
        }
      }

      let relStudio;
      try {
        relStudio = decodeURIComponent(reqUrl.replace(/^\/+/, ''));
        assertCleanRelativePath(relStudio);
      } catch {
        res.writeHead(403); res.end('Forbidden'); return;
      }
      try {
        const { abs } = resolveConfinedFile(path.resolve(this.studioRoot, relStudio), this.studioRoot, 'STUDIO');
        const ext = path.extname(abs).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(abs).pipe(res);
      } catch {
        res.writeHead(404); res.end('Not found');
      }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    this._server = server;
    this._baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  async initialize() {
    if (this.disposed) throw new StudioError('RENDERER_DISPOSED', 'Cannot re-initialize a disposed DeterministicRenderer');
    if (this.initialized) return { ok: true, baseUrl: this._baseUrl, width: this.width, height: this.height };

    await this._startServer();
    try {
      const chromium = this._chromiumFactory();
      const gpuLaunch = buildChromiumGpuLaunchConfig(this.gpuBackend, { preferDiscreteGpu: this.preferDiscreteGpu });
      const launchOpts = {
        headless: true,
        args: gpuLaunch.args,
        env: gpuLaunch.env
      };
      if (this.executablePath) launchOpts.executablePath = this.executablePath;
      this._browser = await chromium.launch(launchOpts);
      this._context = await this._browser.newContext({ viewport: { width: this.width, height: this.height } });
      this._page = await this._context.newPage();
      await this._page.goto(`${this._baseUrl}/__renderer_harness__.html`, { waitUntil: 'load' });
      await this._page.waitForFunction(() => Boolean(window.__ACS));

      const probed = await this._page.evaluate(() => {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2') || c.getContext('webgl');
        if (!gl) return { ok: false };
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        return {
          ok: true,
          vendor: gl.getParameter(gl.VENDOR),
          renderer: gl.getParameter(gl.RENDERER),
          unmaskedVendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null,
          unmaskedRenderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null
        };
      });
      const isHw = Boolean(probed.ok) && !isSoftwareWebGLRenderer(probed.unmaskedRenderer, probed.renderer);
      this.gpuInfo = {
        requestedBackend: this.gpuBackend,
        actualBackend: isHw ? 'hardware' : (probed.ok ? 'swiftshader' : 'unavailable'),
        isHardwareGpu: isHw,
        unmaskedVendor: probed.unmaskedVendor || null,
        unmaskedRenderer: probed.unmaskedRenderer || probed.renderer || null,
        nvidiaSmi: probeNvidiaSmi()
      };
      if (this.requireHardwareGpu && !isHw) {
        throw new StudioError('HARDWARE_GPU_UNAVAILABLE', `Requested requireHardwareGpu=true but Chromium resolved "${this.gpuInfo.unmaskedRenderer}"`, this.gpuInfo);
      }
    } catch (err) {
      await this.dispose();
      throw err;
    }

    this.initialized = true;
    this._sampleMemoryAndGpu();
    return { ok: true, baseUrl: this._baseUrl, width: this.width, height: this.height, fps: this.fps, gpuInfo: this.gpuInfo };
  }

  _resolveDiskOrUrlSource(spec, bound) {
    const raw = spec.src || bound?.src || bound?.file_path || spec.filePath || spec.file_path || null;
    if (!raw) return null;

    // Already an HTTP/data/harness route URL
    if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('data:') || raw.startsWith('/__')) {
      return raw;
    }

    // Explicit Vault URI scheme: vault://CHAR_ID[@v001]/path/to/asset.png OR vault://characters/CHAR_ID/...
    if (raw.startsWith('vault://')) {
      if (!this.vaultRoot) {
        throw new AssetError('VAULT_UNAVAILABLE', `Cannot resolve vault URI "${raw}" without a configured vaultRoot`, { raw });
      }
      const { vaultRel } = resolveVaultAssetRef(this.vaultRoot, raw);
      return `/__vault__/${vaultRel.split('/').map(encodeURIComponent).join('/')}`;
    }

    if (typeof raw === 'string' && (raw.includes('\0') || raw.includes('\\'))) {
      throw new StudioError('PATH_TRAVERSAL', `Invalid characters in asset path: "${raw}"`);
    }

    const resolveAgainst = (candidate) => {
      const absCandidate = path.resolve(candidate);
      if (this.projectRoot) {
        const absProj = path.resolve(this.projectRoot);
        if (absCandidate === absProj || absCandidate.startsWith(absProj + path.sep)) {
          const { rel } = resolveConfinedFile(absCandidate, this.projectRoot, 'PROJECT');
          return `/__project__/${rel.split('/').map(encodeURIComponent).join('/')}`;
        }
      }
      if (this.vaultRoot) {
        const absVault = path.resolve(this.vaultRoot);
        if (absCandidate === absVault || absCandidate.startsWith(absVault + path.sep)) {
          const { rel } = resolveConfinedFile(absCandidate, this.vaultRoot, 'VAULT');
          return `/__vault__/${rel.split('/').map(encodeURIComponent).join('/')}`;
        }
      }
      const absStudio = path.resolve(this.studioRoot);
      if (absCandidate === absStudio || absCandidate.startsWith(absStudio + path.sep)) {
        const { rel } = resolveConfinedFile(absCandidate, this.studioRoot, 'STUDIO');
        return `/${rel.split('/').map(encodeURIComponent).join('/')}`;
      }
      throw new StudioError('PATH_TRAVERSAL', `Asset path escapes project, vault, and studio roots: "${raw}"`, { raw, candidate: absCandidate });
    };

    if (path.isAbsolute(raw)) {
      return resolveAgainst(raw);
    }

    if (this.projectRoot) {
      const projCandidate = path.resolve(this.projectRoot, raw);
      const absProj = path.resolve(this.projectRoot);
      if (projCandidate !== absProj && !projCandidate.startsWith(absProj + path.sep)) {
        // Explicit relative `../...` escape from projectRoot
        if (this.vaultRoot) {
          const absVault = path.resolve(this.vaultRoot);
          if (projCandidate.startsWith(absVault + path.sep)) {
            return resolveAgainst(projCandidate);
          }
        }
        throw new StudioError('PATH_TRAVERSAL', `Relative asset path escapes project root: "${raw}"`, { raw });
      }
      if (fs.existsSync(projCandidate)) {
        return resolveAgainst(projCandidate);
      }
      // Check vaultRoot for characters/... references in external projects
      if (this.vaultRoot) {
        const vaultDirect = path.resolve(this.vaultRoot, raw);
        if (vaultDirect.startsWith(path.resolve(this.vaultRoot) + path.sep) && fs.existsSync(vaultDirect)) {
          return resolveAgainst(vaultDirect);
        }
      }
      // Fallback check studioRoot only for studio-relative paths like examples/... or fixtures
      const studioFallback = path.resolve(this.studioRoot, raw);
      if (studioFallback.startsWith(path.resolve(this.studioRoot) + path.sep) && fs.existsSync(studioFallback)) {
        return resolveAgainst(studioFallback);
      }
      throw new AssetError('MISSING_RUNTIME_ASSET', `Required scene asset file does not exist on disk: "${raw}"`, {
        src: raw,
        resolved: projCandidate
      });
    }

    const studioCandidate = path.resolve(this.studioRoot, raw);
    if (!studioCandidate.startsWith(path.resolve(this.studioRoot) + path.sep)) {
      throw new StudioError('PATH_TRAVERSAL', `Relative asset path escapes studio root: "${raw}"`, { raw });
    }
    if (fs.existsSync(studioCandidate)) {
      return resolveAgainst(studioCandidate);
    }
    if (this.vaultRoot) {
      const vaultCandidate = path.resolve(this.vaultRoot, raw);
      if (vaultCandidate.startsWith(path.resolve(this.vaultRoot) + path.sep) && fs.existsSync(vaultCandidate)) {
        return resolveAgainst(vaultCandidate);
      }
    }
    throw new AssetError('MISSING_RUNTIME_ASSET', `Required asset does not exist: "${raw}"`, { src: raw, resolved: studioCandidate });
  }

  _prepareScenePayload(sceneHandleOrConfig) {
    const rawConfig = sceneHandleOrConfig?.config ? sceneHandleOrConfig.config : sceneHandleOrConfig;
    const sceneCopy = structuredClone(rawConfig);
    const bindings = sceneHandleOrConfig?.assets?.bindings || [];
    const bindMap = new Map(bindings.map(b => [b.asset_id, b]));

    const resolveExposureList = (exposures = []) => exposures.map(exp => {
      const bound = exp.assetId ? bindMap.get(exp.assetId) : null;
      const needsSource = Boolean(exp.assetId || exp.src || exp.filePath || exp.file_path);
      if (!needsSource) return exp;
      const resolvedSrc = this._resolveDiskOrUrlSource(exp, bound);
      if (!resolvedSrc) {
        throw new AssetError('MISSING_RUNTIME_ASSET', `Cel exposure "${exp.drawingId || exp.celId}" has no resolvable asset source`, { exp });
      }
      return { ...exp, src: resolvedSrc };
    });

    const resolveCelClip = (clip) => {
      if (!clip || typeof clip !== 'object') return clip;
      const next = { ...clip };
      if (Array.isArray(next.exposures)) next.exposures = resolveExposureList(next.exposures);
      if (Array.isArray(next.cels)) next.cels = resolveExposureList(next.cels);
      if (next.svgSrc && !next.svgContent) {
        const resolvedSvgUrl = this._resolveDiskOrUrlSource({ src: next.svgSrc }, null);
        next.svgSrc = resolvedSvgUrl;
      }
      return next;
    };

    const resolveXSheet = (xsheet) => {
      if (!xsheet || typeof xsheet !== 'object') return xsheet;
      const next = { ...xsheet };
      if (Array.isArray(next.clips)) next.clips = next.clips.map(resolveCelClip);
      if (Array.isArray(next.tracks)) {
        next.tracks = next.tracks.map(tr => ({
          ...tr,
          clips: Array.isArray(tr.clips) ? tr.clips.map(resolveCelClip) : tr.clips
        }));
      }
      return next;
    };

    const resolveRigSpec = (rigSpec) => {
      if (!rigSpec || typeof rigSpec !== 'object') return rigSpec;
      const next = { ...rigSpec };
      if (Array.isArray(next.meshes)) {
        next.meshes = next.meshes.map(m => {
          const bound = m.assetId ? bindMap.get(m.assetId) : null;
          if (!(m.assetId || m.src || m.filePath)) return m;
          const resolvedSrc = this._resolveDiskOrUrlSource(m, bound);
          return resolvedSrc ? { ...m, src: resolvedSrc } : m;
        });
      }
      if (Array.isArray(next.slots)) {
        next.slots = next.slots.map(s => {
          const out = { ...s };
          const bound = s.assetId ? bindMap.get(s.assetId) : null;
          if (s.assetId || s.src || s.filePath) {
            const resolvedSrc = this._resolveDiskOrUrlSource(s, bound);
            if (resolvedSrc) out.src = resolvedSrc;
          }
          if (s.variants && typeof s.variants === 'object') {
            const nextVars = {};
            for (const [k, v] of Object.entries(s.variants)) {
              if (typeof v === 'string') {
                nextVars[k] = this._resolveDiskOrUrlSource({ src: v }, null) || v;
              } else if (v && typeof v === 'object') {
                const vb = v.assetId ? bindMap.get(v.assetId) : null;
                const rs = this._resolveDiskOrUrlSource(v, vb);
                nextVars[k] = rs ? { ...v, src: rs } : v;
              } else {
                nextVars[k] = v;
              }
            }
            out.variants = nextVars;
          }
          if (s.celClip) out.celClip = resolveCelClip(s.celClip);
          return out;
        });
      }
      if (next.hybridCelClip) {
        next.hybridCelClip = resolveCelClip(next.hybridCelClip);
      }
      return next;
    };

    const resolveLayerList = (list = []) => list.map(layer => {
      const bound = layer.assetId ? bindMap.get(layer.assetId) : (layer.asset_id ? bindMap.get(layer.asset_id) : null);
      let nextLayer = layer;
      if (layer.celClip) {
        nextLayer = { ...nextLayer, celClip: resolveCelClip(layer.celClip) };
      }
      if (layer.rigSpec) {
        nextLayer = { ...nextLayer, rigSpec: resolveRigSpec(layer.rigSpec) };
      }
      const needsSource = Boolean(nextLayer.assetId || nextLayer.asset_id || nextLayer.src || nextLayer.filePath || nextLayer.file_path);
      if (!needsSource) return nextLayer;
      const resolvedSrc = this._resolveDiskOrUrlSource(nextLayer, bound);
      if (!resolvedSrc) {
        throw new AssetError('MISSING_RUNTIME_ASSET', `Layer "${nextLayer.id || nextLayer.character_id}" has no resolvable asset source`, {
          layer: nextLayer
        });
      }
      return { ...nextLayer, src: resolvedSrc };
    });

    if (Array.isArray(sceneCopy.layers)) {
      sceneCopy.layers = resolveLayerList(sceneCopy.layers);
    }
    if (sceneCopy.xsheet) {
      sceneCopy.xsheet = resolveXSheet(sceneCopy.xsheet);
    }

    for (const sh of sceneCopy.shots || []) {
      if (Array.isArray(sh.layers)) sh.layers = resolveLayerList(sh.layers);
      if (Array.isArray(sh.character_positioning)) sh.character_positioning = resolveLayerList(sh.character_positioning);
      if (sh.xsheet) sh.xsheet = resolveXSheet(sh.xsheet);
    }

    const timeline = buildSceneTimeline(sceneCopy);
    return { config: sceneCopy, timeline };
  }

  async _unmountStage() {
    if (!this._page) return;
    await this._page.evaluate(() => {
      if (window.__ACS?.stage) {
        window.__ACS.stage.dispose();
        window.__ACS.stage = null;
      }
    });
    this.prepared = false;
  }

  /**
   * Prepare a scene or load one by sceneId from projectRoot, resolving & decoding all assets before capture.
   */
  async prepare(sceneOrId, options = {}) {
    if (!this.initialized) {
      await this.initialize();
    }
    this.cancelled = false;
    const t0 = performance.now();

    let sceneHandle = sceneOrId;
    if (typeof sceneOrId === 'string') {
      if (!this.projectRoot) {
        throw new ValidationError(`Cannot load sceneId "${sceneOrId}" by string without projectRoot`);
      }
      sceneHandle = loadScene(this.projectRoot, sceneOrId);
    }

    const width = options.width ?? this.width;
    const height = options.height ?? this.height;
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      await this._page.setViewportSize({ width, height });
    }

    // Dispose prior active GPU/DOM stage before preparing new scene (strict single-scene VRAM cap)
    await this._unmountStage();

    const preparedScene = this._prepareScenePayload(sceneHandle);
    this.activeScene = preparedScene;

    const readinessReport = await this._page.evaluate(async ({
      cfg, width, height, postProcessing, strictAssetReadiness, maxCacheEntries, celCacheCapacity, lookaheadFrames
    }) => {
      const root = document.getElementById('stage');
      const stage = window.__ACS.mountHybridStage(root, cfg, {
        width,
        height,
        postProcessing,
        strictAssetReadiness,
        maxCacheEntries,
        celCacheCapacity,
        lookaheadFrames
      });
      window.__ACS.stage = stage;
      return await stage.waitUntilReady();
    }, {
      cfg: preparedScene.config,
      width: this.width,
      height: this.height,
      postProcessing: options.postProcessing ?? this.postProcessing,
      strictAssetReadiness: this.strictAssetReadiness,
      maxCacheEntries: options.maxCacheEntries ?? this.maxCacheEntries,
      celCacheCapacity: options.celCacheCapacity ?? this.celCacheCapacity,
      lookaheadFrames: options.lookaheadFrames ?? this.lookaheadFrames
    });

    const hasStageFailure = !readinessReport || readinessReport.failed > 0;
    const isSlidingMode = Boolean(preparedScene.config.xsheet || preparedScene.config.shots?.some(s => s.xsheet)
      || [...(preparedScene.config.layers || []), ...((preparedScene.config.shots || []).flatMap(s => s.layers || []))]
        .some(l => Boolean(l.celClip)));
    if (hasStageFailure || (!isSlidingMode && readinessReport.pending > 0)) {
      throw new AssetError('ASSET_READINESS_VIOLATION', `Scene "${preparedScene.config.scene_id}" failed asset readiness gate`, {
        readinessReport
      });
    }

    this.prepared = true;
    this._perf.assetPrepMs = Number((performance.now() - t0).toFixed(2));
    this._sampleMemoryAndGpu();
    return {
      sceneId: preparedScene.config.scene_id,
      fps: preparedScene.config.fps ?? this.fps,
      width: this.width,
      height: this.height,
      compositingOrder: COMPOSITING_STAGES,
      assetReadiness: readinessReport,
      assetPrepMs: this._perf.assetPrepMs
    };
  }

  async _captureAtTimestamp(t, frameIndex = null, options = {}) {
    if (!this.initialized || !this.prepared || !this.activeScene) {
      throw new StudioError('RENDERER_NOT_PREPARED', 'Call prepare(scene) before rendering frames');
    }
    if (this.cancelled || options.signal?.aborted) {
      throw new StudioError('RENDER_CANCELLED', 'Rendering cancelled');
    }

    const tStart = performance.now();
    const browserEval = await this._page.evaluate(async ({ timestamp, strict }) => {
      const stage = window.__ACS.stage;
      const { state, webgl } = await stage.seekAsync(timestamp, {
        strictAssetReadiness: strict,
        awaitLookahead: true
      });

      // Ensure compositor + WebGL flush settle cleanly before screenshot capture
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const audit = stage.getStageAudit();
      return {
        shot_id: state?.shot_id || null,
        frameIndex: state?.frameIndex ?? null,
        time: timestamp,
        webgl,
        webglStats: audit.webglStats,
        pipelineInfo: audit.pipelineInfo,
        assetReadiness: audit.assetReadiness,
        assetCacheStats: audit.assetCacheStats,
        visibleLayers: audit.visibleLayers,
        svgCelLayers: audit.svgCelLayers,
        zeroBoundsLayers: audit.zeroBoundsLayers
      };
    }, { timestamp: t, strict: this.strictAssetReadiness });

    const pngBuffer = await this._page.screenshot({ type: 'png' });
    const renderMs = performance.now() - tStart;

    this._perf.framesRendered++;
    this._perf.totalFrameRenderMs += renderMs;
    if (browserEval.assetCacheStats) {
      this._perf.lastCacheStats = browserEval.assetCacheStats;
      this._perf.peakCacheSize = Math.max(this._perf.peakCacheSize || 0, browserEval.assetCacheStats.size || 0);
    }
    this._sampleMemoryAndGpu(browserEval.webglStats);

    const actualFrameIdx = frameIndex ?? browserEval.frameIndex ?? Math.round(t * this.fps);
    const qcResult = this.qcEngine.evaluateFrame({
      frameIndex: actualFrameIdx,
      bufferOrPath: pngBuffer,
      assetReadiness: browserEval.assetReadiness,
      stageAudit: {
        visibleLayers: browserEval.visibleLayers,
        svgCelLayers: browserEval.svgCelLayers,
        rigLayers: browserEval.rigLayers || [],
        zeroBoundsLayers: browserEval.zeroBoundsLayers
      }
    }, {
      width: this.width,
      height: this.height,
      allowDarkScene: options.allowDarkScene ?? false,
      expectedVisibleLayers: options.expectedVisibleLayers ?? 0
    });

    const { _rgba, ...cleanQc } = qcResult;

    return {
      sceneId: this.activeScene.config.scene_id,
      shotId: browserEval.shot_id,
      frameIndex: actualFrameIdx,
      timestampSec: t,
      width: this.width,
      height: this.height,
      pngBuffer,
      sha256: sha256Buffer(pngBuffer),
      renderMs: Number(renderMs.toFixed(3)),
      webgl: browserEval.webgl,
      pipelineInfo: browserEval.pipelineInfo,
      stageAudit: {
        visibleLayers: browserEval.visibleLayers,
        svgCelLayers: browserEval.svgCelLayers,
        rigLayers: browserEval.rigLayers || [],
        zeroBoundsLayers: browserEval.zeroBoundsLayers
      },
      assetReadiness: browserEval.assetReadiness,
      assetCacheStats: browserEval.assetCacheStats || null,
      qc: cleanQc
    };
  }

  async renderFrame(frameIndex, options = {}) {
    if (!Number.isInteger(frameIndex) || frameIndex < 0) {
      throw new ValidationError(`Invalid frameIndex ${frameIndex}`);
    }
    const fps = this.activeScene?.config?.fps ?? this.fps;
    const t = frameToTime(frameIndex, fps);
    return await this._captureAtTimestamp(t, frameIndex, options);
  }

  async renderAtTime(time, options = {}) {
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
      throw new ValidationError(`Invalid timestamp ${time}`);
    }
    return await this._captureAtTimestamp(time, null, options);
  }

  async renderShot(shotId, options = {}) {
    if (!this.prepared || !this.activeScene) {
      throw new StudioError('RENDERER_NOT_PREPARED', 'Call prepare(scene) before renderShot()');
    }
    const sceneCfg = this.activeScene.config;
    const sceneId = sceneCfg.scene_id;
    const fps = sceneCfg.fps ?? this.fps;
    const slot = this.activeScene.timeline.slots.find(s => s.shot_id === shotId);
    if (!slot) {
      throw new ValidationError(`Shot "${shotId}" not found in scene "${sceneId}"`);
    }

    const startFrame = slot.startFrame;
    const frameCount = Math.max(1, slot.endFrame - startFrame);
    const frameIndices = Array.from({ length: frameCount }, (_, i) => startFrame + i);

    const resume = options.resume ?? true;
    const overwrite = options.overwrite ?? false;
    const maxFrames = options.maxFrames ?? Infinity;

    this.outputManager.initShotOutput({
      projectId: this.projectId,
      sceneId,
      shotId,
      fps,
      width: this.width,
      height: this.height,
      totalFrames: frameCount,
      startFrame
    });

    const plan = this.outputManager.planShotFrames({
      projectId: this.projectId,
      sceneId,
      shotId,
      frameIndices,
      resume,
      overwrite
    });

    this._perf.framesSkippedResume += plan.skippedCompleted.length;

    const frameInputsForQc = new Map();
    for (const skipped of plan.skippedCompleted) {
      frameInputsForQc.set(skipped.frameIndex, {
        frameIndex: skipped.frameIndex,
        bufferOrPath: skipped.filePath,
        assetReadiness: null,
        stageAudit: null
      });
    }

    let renderedNow = 0;
    let interrupted = false;

    for (const item of plan.toRender) {
      if (this.cancelled || options.signal?.aborted || renderedNow >= maxFrames) {
        interrupted = true;
        break;
      }
      if (typeof options.beforeFrame === 'function') {
        await options.beforeFrame(item.frameIndex, renderedNow);
      }

      try {
        const cap = await this.renderFrame(item.frameIndex, options);
        this.outputManager.writeFrame({
          projectId: this.projectId,
          sceneId,
          shotId,
          frameIndex: item.frameIndex,
          timestampSec: cap.timestampSec,
          pngBuffer: cap.pngBuffer,
          width: this.width,
          height: this.height,
          renderMs: cap.renderMs,
          overwrite: overwrite || resume
        });
        frameInputsForQc.set(item.frameIndex, {
          frameIndex: item.frameIndex,
          bufferOrPath: cap.pngBuffer,
          assetReadiness: cap.assetReadiness,
          stageAudit: cap.stageAudit
        });
        renderedNow++;
      } catch (err) {
        this._perf.renderFailures++;
        this.outputManager.recordFailedFrame({
          projectId: this.projectId,
          sceneId,
          shotId,
          frameIndex: item.frameIndex,
          timestampSec: frameToTime(item.frameIndex, fps),
          error: err
        });
        this.outputManager.finalizeShotOutput({ projectId: this.projectId, sceneId, shotId, status: 'failed' });
        throw err;
      }
    }

    if (interrupted) {
      const manifest = this.outputManager.finalizeShotOutput({
        projectId: this.projectId,
        sceneId,
        shotId,
        status: this.cancelled ? 'cancelled' : 'in_progress',
        metrics: this.getResourceSnapshot()
      });
      return {
        sceneId,
        shotId,
        status: manifest.status,
        completedCount: plan.skippedCompleted.length + renderedNow,
        skippedResumeCount: plan.skippedCompleted.length,
        renderedCount: renderedNow,
        totalFrames: frameCount,
        shotDir: plan.shotDir,
        manifest,
        qcReport: null
      };
    }

    const orderedQcInputs = frameIndices.map(idx => frameInputsForQc.get(idx));
    const hasCameraMotion = Boolean(slot.shot.camera?.keyframes?.length > 1 || slot.shot.atmosphere?.camera_shake?.enabled);
    const qcReport = this.qcEngine.evaluateShotSequence(orderedQcInputs, {
      sceneId,
      shotId,
      width: this.width,
      height: this.height,
      allowDarkScene: options.allowDarkScene ?? false,
      expectMotion: options.expectMotion ?? hasCameraMotion
    });

    const qcPath = this.outputManager.writeShotQCReport({ projectId: this.projectId, sceneId, shotId, qcReport });
    const manifest = this.outputManager.finalizeShotOutput({
      projectId: this.projectId,
      sceneId,
      shotId,
      status: 'completed',
      metrics: this.getResourceSnapshot()
    });

    if (this.disposeBetweenShots) {
      await this._unmountStage();
      // Re-prepare cleanly if another shot will follow in the same scene
      this.prepared = false;
    }

    return {
      sceneId,
      shotId,
      status: 'completed',
      completedCount: frameCount,
      skippedResumeCount: plan.skippedCompleted.length,
      renderedCount: renderedNow,
      totalFrames: frameCount,
      shotDir: plan.shotDir,
      qcPath,
      manifest,
      qcReport
    };
  }

  async renderScene(sceneOrId, options = {}) {
    const prep = await this.prepare(sceneOrId, options);
    const sceneId = prep.sceneId;
    const shotIds = this.activeScene.timeline.slots.map(s => s.shot_id);
    const shotResults = [];
    const shotQcReports = [];

    for (const sid of shotIds) {
      if (!this.prepared) {
        await this.prepare(sceneOrId, options);
      }
      const res = await this.renderShot(sid, options);
      shotResults.push(res);
      if (res.qcReport) shotQcReports.push(res.qcReport);
      if (res.status !== 'completed') break;
    }

    const sceneQcReport = this.qcEngine.evaluateSceneQC(sceneId, shotQcReports);
    const sceneManifest = {
      schema: 'scene_render_manifest/v1',
      projectId: this.projectId,
      sceneId,
      width: this.width,
      height: this.height,
      fps: this.fps,
      status: shotResults.every(r => r.status === 'completed') ? 'completed' : 'incomplete',
      shots: shotResults.map(r => ({
        shotId: r.shotId,
        status: r.status,
        completedCount: r.completedCount,
        totalFrames: r.totalFrames,
        shotDir: r.shotDir
      })),
      performance: this.getResourceSnapshot(),
      updatedAt: new Date().toISOString()
    };

    const written = this.outputManager.writeSceneOutputs({
      projectId: this.projectId,
      sceneId,
      sceneManifest,
      sceneQcReport
    });

    // Strict inter-scene memory discipline: dispose active Chromium scene stage immediately after finishing scene!
    await this._unmountStage();

    return {
      sceneId,
      status: sceneManifest.status,
      shots: shotResults,
      sceneQcReport,
      ...written,
      performance: this.getResourceSnapshot()
    };
  }

  async renderSequence(sceneList, options = {}) {
    const sceneResults = [];
    for (const sceneOrId of sceneList) {
      if (this.cancelled || options.signal?.aborted) break;
      const res = await this.renderScene(sceneOrId, options);
      sceneResults.push(res);
    }
    return {
      projectId: this.projectId,
      sceneCount: sceneResults.length,
      scenes: sceneResults,
      performance: this.getResourceSnapshot()
    };
  }

  /**
   * Render a complete frame-accurate EDL + Transitions + 48kHz Audio timeline using a single Chromium WebGL context.
   */
  async renderEdlSequence(syncOrEdl, sceneResolver = null, options = {}) {
    const sync = syncOrEdl instanceof SynchronizedTimeline
      ? syncOrEdl
      : (syncOrEdl instanceof EdlTimeline
        ? new SynchronizedTimeline({ edl: syncOrEdl })
        : new SynchronizedTimeline(syncOrEdl));

    const { edl, audio } = sync;
    if (options.validateDurationMatch) {
      sync.validateSync({ requireDurationMatch: true, toleranceFrames: options.durationToleranceFrames ?? 0 });
    }

    const resolveScene = (sceneId) => {
      if (typeof sceneResolver === 'function') return sceneResolver(sceneId);
      if (sceneResolver instanceof Map) return sceneResolver.get(sceneId);
      if (sceneResolver && typeof sceneResolver === 'object' && sceneResolver[sceneId]) return sceneResolver[sceneId];
      return sceneId;
    };

    const edlShotDirId = 'SHOT_EDIT';
    const edlSceneId = edl.edlId || 'EDL_MAIN';
    const resume = options.resume ?? true;
    const overwrite = options.overwrite ?? false;

    this.outputManager.initShotOutput({
      projectId: this.projectId,
      sceneId: edlSceneId,
      shotId: edlShotDirId,
      fps: edl.fps,
      width: this.width,
      height: this.height,
      totalFrames: edl.totalFrames,
      startFrame: 0
    });

    const allGlobalFrames = Array.from({ length: edl.totalFrames }, (_, i) => i);
    const plan = this.outputManager.planShotFrames({
      projectId: this.projectId,
      sceneId: edlSceneId,
      shotId: edlShotDirId,
      frameIndices: allGlobalFrames,
      resume,
      overwrite
    });

    this._perf.framesSkippedResume += plan.skippedCompleted.length;

    const frameResults = new Map();
    for (const skipped of plan.skippedCompleted) {
      frameResults.set(skipped.frameIndex, {
        frameIndex: skipped.frameIndex,
        bufferOrPath: skipped.filePath,
        assetReadiness: null,
        stageAudit: null
      });
    }

    const pendingIndices = plan.toRender.map(item => item.frameIndex).slice(0, options.maxFrames ?? plan.toRender.length);
    const transitionEngine = new TransitionEngine();

    // Group needed source frames by sceneId so Chromium loads each scene ONCE under 1-context VRAM limits
    const sceneNeeds = new Map();
    for (const gFrame of pendingIndices) {
      const av = sync.evaluateFrame(gFrame);
      for (const ac of av.video.activeClips) {
        if (!sceneNeeds.has(ac.sceneId)) sceneNeeds.set(ac.sceneId, new Map());
        const m = sceneNeeds.get(ac.sceneId);
        const key = `${ac.clipId}:${ac.localFrame}`;
        if (!m.has(key)) {
          m.set(key, { key, localFrame: ac.localFrame, localTimeSec: ac.localTimeSec });
        }
      }
    }

    // Store captured source PNGs in a disk staging directory under edl output rather than holding uncompressed frames in RAM
    const stageTmpDir = path.join(plan.shotDir, '.edl_src_cache');
    fs.mkdirSync(stageTmpDir, { recursive: true });
    try {
      for (const [sceneId, neededMap] of sceneNeeds.entries()) {
        if (this.cancelled || options.signal?.aborted) break;
        await this.prepare(resolveScene(sceneId), options);
        for (const req of neededMap.values()) {
          if (this.cancelled || options.signal?.aborted) break;
          const cap = await this._captureAtTimestamp(req.localTimeSec, req.localFrame, {
            allowDarkScene: options.allowDarkScene ?? false
          });
          req.pngPath = path.join(stageTmpDir, `${req.key.replace(/[^A-Za-z0-9_-]/g, '_')}.png`);
          fs.writeFileSync(req.pngPath, cap.pngBuffer);
        }
        await this._unmountStage();
      }

      const qcInputsOrdered = [];
      let renderedCount = 0;

      for (const gFrame of pendingIndices) {
        if (this.cancelled || options.signal?.aborted) break;
        const av = sync.evaluateFrame(gFrame);
        const clips = av.video.activeClips;
        const tr = av.video.transition;

        let finalPng = null;
        if (clips.length === 2 && tr) {
          const pA = sceneNeeds.get(clips[0].sceneId).get(`${clips[0].clipId}:${clips[0].localFrame}`).pngPath;
          const pB = sceneNeeds.get(clips[1].sceneId).get(`${clips[1].clipId}:${clips[1].localFrame}`).pngPath;
          finalPng = transitionEngine.composePngBuffers(fs.readFileSync(pA), fs.readFileSync(pB), tr, tr.progress);
        } else if (clips.length >= 1) {
          const p0 = sceneNeeds.get(clips[0].sceneId).get(`${clips[0].clipId}:${clips[0].localFrame}`).pngPath;
          const rawBuf = fs.readFileSync(p0);
          if (tr && (tr.kind === 'fade_in' || tr.kind === 'fade_out')) {
            finalPng = tr.kind === 'fade_in'
              ? transitionEngine.composePngBuffers(null, rawBuf, tr, tr.progress)
              : transitionEngine.composePngBuffers(rawBuf, null, tr, tr.progress);
          } else {
            finalPng = rawBuf;
          }
        }

        const written = this.outputManager.writeFrame({
          projectId: this.projectId,
          sceneId: edlSceneId,
          shotId: edlShotDirId,
          frameIndex: gFrame,
          timestampSec: av.timestampSec,
          pngBuffer: finalPng,
          width: this.width,
          height: this.height,
          renderMs: 0,
          overwrite: overwrite || resume
        });

        const allowFadeBlack = Boolean(
          tr && ((tr.type === 'fade_to_black' && tr.isLastTransitionFrame) || (tr.type === 'fade_from_black' && tr.isFirstTransitionFrame))
        );
        frameResults.set(gFrame, {
          frameIndex: gFrame,
          bufferOrPath: finalPng,
          allowBlackTransitionFrame: allowFadeBlack
        });
        renderedCount++;
      }

      const interrupted = frameResults.size < edl.totalFrames || this.cancelled;
      let qcReport = null;
      if (!interrupted) {
        for (const idx of allGlobalFrames) {
          qcInputsOrdered.push(frameResults.get(idx));
        }
        qcReport = this.qcEngine.evaluateShotSequence(qcInputsOrdered, {
          sceneId: edlSceneId,
          shotId: edlShotDirId,
          width: this.width,
          height: this.height,
          allowDarkScene: options.allowDarkScene ?? false,
          expectMotion: options.expectMotion ?? false
        });
        this.outputManager.writeShotQCReport({ projectId: this.projectId, sceneId: edlSceneId, shotId: edlShotDirId, qcReport });
      }

      let masterAudioInfo = null;
      if (!interrupted && audio.getTotalSamples() > 0) {
        const audioOutPath = path.join(plan.shotDir, 'master_audio.wav');
        const targetSamples = edl.totalFrames * sync.samplesPerFrame;
        masterAudioInfo = audio.renderMixedWavStream(audioOutPath, targetSamples);
      }

      const manifest = this.outputManager.finalizeShotOutput({
        projectId: this.projectId,
        sceneId: edlSceneId,
        shotId: edlShotDirId,
        status: interrupted ? (this.cancelled ? 'cancelled' : 'in_progress') : 'completed',
        metrics: this.getResourceSnapshot()
      });

      return {
        edlId: edlSceneId,
        status: manifest.status,
        renderedCount,
        skippedResumeCount: plan.skippedCompleted.length,
        totalFrames: edl.totalFrames,
        shotDir: plan.shotDir,
        masterAudio: masterAudioInfo,
        qcReport,
        manifest
      };
    } finally {
      fs.rmSync(stageTmpDir, { recursive: true, force: true });
    }
  }

  cancel() {
    this.cancelled = true;
  }

  getResourceSnapshot() {
    const avgFrameMs = this._perf.framesRendered > 0
      ? Number((this._perf.totalFrameRenderMs / this._perf.framesRendered).toFixed(2))
      : 0;
    const effectiveFps = avgFrameMs > 0 ? Number((1000 / avgFrameMs).toFixed(2)) : 0;
    const mem = process.memoryUsage();
    return {
      ...this._perf,
      avgFrameRenderMs: avgFrameMs,
      effectiveFps,
      currentHeapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
      currentRssMb: Number((mem.rss / (1024 * 1024)).toFixed(2))
    };
  }

  async dispose() {
    if (this.disposed) return;
    try {
      await this._unmountStage();
    } catch { /* ignore unmount error during teardown */ }
    if (this._page) {
      try { await this._page.close(); } catch { /* ignore */ }
      this._page = null;
    }
    if (this._context) {
      try { await this._context.close(); } catch { /* ignore */ }
      this._context = null;
    }
    if (this._browser) {
      try { await this._browser.close(); } catch { /* ignore */ }
      this._browser = null;
    }
    if (this._server) {
      this._server.closeAllConnections?.();
      this._server.unref?.();
      await new Promise(resolve => this._server.close(resolve));
      this._server = null;
      this._baseUrl = null;
    }
    this.initialized = false;
    this.prepared = false;
    this.disposed = true;
  }
}
