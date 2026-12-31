import { AssetError, ValidationError } from '../core/errors.js';

export const DEFAULT_CEL_LRU_CAPACITY = 24;

/**
 * Deterministic Asset Readiness Barrier & Bounded LRU Cache for Browser & Node Compositing.
 * Tracks per-asset states (`pending` -> `loading` -> `ready` | `failed` | `evicted`),
 * awaits image.decode(), validates non-zero dimensions, deduplicates concurrent loads,
 * and evicts least-recently-used decoded handles cleanly when bounded by maxCacheEntries.
 */
export class AssetReadinessManager {
  /**
   * @param {object} [options]
   * @param {(url: string, meta?: object) => Promise<any>} [options.imageLoader]
   * @param {number} [options.maxCacheEntries=Infinity]
   * @param {(rec: object) => void} [options.onEvict]
   */
  constructor(options = {}) {
    this.customLoader = options.imageLoader || null;
    const cap = options.maxCacheEntries ?? Infinity;
    if (cap !== Infinity && (!Number.isInteger(cap) || cap < 1)) {
      throw new ValidationError(`AssetReadinessManager maxCacheEntries must be a positive integer or Infinity, got ${cap}`);
    }
    this.maxCacheEntries = cap;
    this.defaultLookahead = Number.isInteger(options.lookaheadFrames) && options.lookaheadFrames >= 0
      ? options.lookaheadFrames
      : 4;
    this.onEvict = typeof options.onEvict === 'function' ? options.onEvict : null;
    this.records = new Map(); // assetId -> { assetId, src, status, element, width, height, estimatedBytes, error, pinned, cacheGroup, _promise }
    this._lru = new Set();    // insertion order of cached 'ready' entries (oldest first)
    this._stats = { hits: 0, misses: 0, evictions: 0, loads: 0, failures: 0, prefetches: 0, canceledPrefetches: 0 };
    this._seekEpoch = 0;
  }

  _touchLru(assetId) {
    if (this._lru.has(assetId)) {
      this._lru.delete(assetId);
    }
    this._lru.add(assetId);
  }

  _releaseElement(rec) {
    if (!rec) return;
    const el = rec.element;
    if (el) {
      try { this.onEvict?.(rec); } catch { /* ignore */ }
      try {
        if (typeof el.close === 'function') el.close();
      } catch { /* ignore */ }
    }
    rec.element = null;
    rec.estimatedBytes = 0;
    rec._promise = null;
  }

  _evictIfNeeded(preserveIds = null) {
    if (!Number.isFinite(this.maxCacheEntries)) return;
    const preserveSet = preserveIds instanceof Set
      ? preserveIds
      : (preserveIds ? new Set(Array.isArray(preserveIds) ? preserveIds : [preserveIds]) : null);
    while (this._lru.size > this.maxCacheEntries) {
      let victimId = null;
      for (const candidateId of this._lru) {
        if (preserveSet?.has(candidateId)) continue;
        const cand = this.records.get(candidateId);
        if (cand && cand.pinned) continue;
        victimId = candidateId;
        break;
      }
      if (!victimId) break;
      this._lru.delete(victimId);
      const victim = this.records.get(victimId);
      if (victim) {
        this._releaseElement(victim);
        victim.status = 'evicted';
        this._stats.evictions++;
      }
    }
  }

  getStatus(assetId) {
    return this.records.get(assetId) || null;
  }

  hasCached(assetId) {
    const rec = this.records.get(assetId);
    return Boolean(rec && rec.status === 'ready' && rec.element && this._lru.has(assetId));
  }

  pinAsset(assetId, pinned = true) {
    const rec = this.records.get(assetId);
    if (rec) rec.pinned = Boolean(pinned);
  }

  getCacheStats() {
    const total = this._stats.hits + this._stats.misses;
    let estimatedBytes = 0;
    let pinnedCount = 0;
    let unpinnedCached = 0;
    for (const id of this._lru) {
      const rec = this.records.get(id);
      if (!rec) continue;
      estimatedBytes += rec.estimatedBytes || 0;
      if (rec.pinned) pinnedCount++;
      else unpinnedCached++;
    }
    return {
      hits: this._stats.hits,
      misses: this._stats.misses,
      evictions: this._stats.evictions,
      loads: this._stats.loads,
      failures: this._stats.failures,
      prefetches: this._stats.prefetches,
      canceledPrefetches: this._stats.canceledPrefetches,
      size: this._lru.size,
      pinnedCached: pinnedCount,
      unpinnedCached,
      estimatedBytes,
      estimatedMB: Number((estimatedBytes / (1024 * 1024)).toFixed(3)),
      capacity: this.maxCacheEntries,
      celCapacityDefault: DEFAULT_CEL_LRU_CAPACITY,
      hitRate: total > 0 ? Number((this._stats.hits / total).toFixed(4)) : 0
    };
  }

  getReport() {
    const summary = { total: 0, pending: 0, loading: 0, ready: 0, failed: 0, evicted: 0, items: [] };
    for (const rec of this.records.values()) {
      summary.total++;
      summary[rec.status] = (summary[rec.status] ?? 0) + 1;
      summary.items.push({
        assetId: rec.assetId,
        src: rec.src,
        status: rec.status,
        width: rec.width,
        height: rec.height,
        pinned: rec.pinned,
        error: rec.error ? rec.error.message : null
      });
    }
    return summary;
  }

  isAllReady(requiredIds = null) {
    const ids = requiredIds || [...this.records.keys()];
    return ids.every(id => {
      const r = this.records.get(id);
      return Boolean(r && r.status === 'ready' && r.width > 0 && r.height > 0);
    });
  }

  getReadyImageMap() {
    const map = new Map();
    for (const [id, rec] of this.records.entries()) {
      if (rec.status === 'ready' && rec.element) {
        this._touchLru(id);
        map.set(id, rec.element);
      }
    }
    return map;
  }

  registerAssetSource(assetId, src, options = {}) {
    if (!assetId || typeof assetId !== 'string') {
      throw new ValidationError('AssetReadinessManager requires valid assetId');
    }
    if (!src || typeof src !== 'string') {
      const err = new AssetError('MISSING_RUNTIME_ASSET', `Asset "${assetId}" has no valid source URL/path`, { assetId });
      this._lru.delete(assetId);
      this.records.set(assetId, {
        assetId, src: null, status: 'failed', element: null, width: 0, height: 0,
        pinned: Boolean(options.pinned), cacheGroup: options.cacheGroup || 'static',
        error: err, _promise: Promise.reject(err)
      });
      this.records.get(assetId)._promise.catch(() => {});
      return this.records.get(assetId);
    }
    const existing = this.records.get(assetId);
    if (existing && existing.src === src && existing.status !== 'failed') {
      if (options.pinned !== undefined) existing.pinned = Boolean(options.pinned);
      return existing;
    }

    if (existing) {
      this._lru.delete(assetId);
      this._releaseElement(existing);
    }

    const entry = {
      assetId,
      src,
      status: 'pending',
      element: null,
      width: 0,
      height: 0,
      estimatedBytes: 0,
      pinned: Boolean(options.pinned),
      cacheGroup: options.cacheGroup || 'static',
      error: null,
      _promise: null
    };
    this.records.set(assetId, entry);
    return entry;
  }

  async loadAsset(assetId, src = null, options = {}) {
    const entry = src ? this.registerAssetSource(assetId, src, options) : this.records.get(assetId);
    if (!entry) {
      throw new AssetError('MISSING_RUNTIME_ASSET', `Asset "${assetId}" is not registered in readiness barrier`, { assetId });
    }
    if (entry.status === 'ready') {
      this._stats.hits++;
      this._touchLru(entry.assetId);
      return entry;
    }
    if (entry.status === 'failed') {
      if (!options.retry) throw entry.error;
      entry.status = 'pending';
      entry.error = null;
      entry._promise = null;
    }
    if (entry._promise) {
      this._stats.hits++;
      return entry._promise;
    }

    this._stats.misses++;
    entry.status = 'loading';
    entry._promise = (async () => {
      try {
        const img = await this._decodeImage(entry.assetId, entry.src);
        const w = img.naturalWidth ?? img.width ?? 0;
        const h = img.naturalHeight ?? img.height ?? 0;
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
          throw new AssetError('ZERO_DIMENSION_ASSET', `Decoded image "${entry.assetId}" has invalid dimensions ${w}x${h}`, {
            assetId: entry.assetId,
            src: entry.src
          });
        }
        entry.element = img;
        entry.width = w;
        entry.height = h;
        entry.estimatedBytes = w * h * 4;
        entry.status = 'ready';
        this._stats.loads++;
        this._touchLru(entry.assetId);
        this._evictIfNeeded(options.preserveIds || entry.assetId);
        return entry;
      } catch (err) {
        const wrapped = err instanceof AssetError
          ? err
          : new AssetError('IMAGE_DECODE_FAILED', `Failed decoding asset "${entry.assetId}": ${err?.message || err}`, {
              assetId: entry.assetId,
              src: entry.src
            });
        this._lru.delete(entry.assetId);
        this._releaseElement(entry);
        entry.status = 'failed';
        entry.error = wrapped;
        entry._promise = null;
        this._stats.failures++;
        throw wrapped;
      }
    })();

    return entry._promise;
  }

  async _decodeImage(assetId, src) {
    if (this.customLoader) {
      return await this.customLoader(src, { assetId });
    }
    if (typeof Image === 'undefined') {
      throw new AssetError('IMAGE_LOADER_UNAVAILABLE', `No DOM Image or custom imageLoader available for "${assetId}"`, { assetId });
    }
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = async () => {
        try {
          if (typeof img.decode === 'function') await img.decode();
          resolve(img);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error(`Failed to load image resource: ${src}`));
      img.src = src;
    });
  }

  async ensureAllReady(assetSources = []) {
    for (const item of assetSources) {
      if (item && item.assetId) {
        this.registerAssetSource(item.assetId, item.src, item);
      }
    }
    const entries = [...this.records.keys()];
    await Promise.all(entries.map(id => this.loadAsset(id)));
    return this.getReport();
  }

  /**
   * Load all pinned/static essentials plus any explicitly requested initial asset IDs,
   * without forcing every unpinned cel-sequence frame into memory at prepare() time.
   */
  async ensurePinnedAndWindowReady(initialRequiredIds = [], lookaheadIds = [], options = {}) {
    const pinnedIds = [];
    for (const [id, rec] of this.records.entries()) {
      if (rec.pinned || rec.cacheGroup !== 'cel') {
        pinnedIds.push(id);
      }
    }
    return await this.ensureWindowReady([...new Set([...pinnedIds, ...initialRequiredIds])], lookaheadIds, options);
  }

  /**
   * Sliding-window preloader with seek-epoch cancellation against rapid timeline scrubbing races.
   * Ensures active-frame requiredAssetIds finish decoding and stay protected from eviction,
   * while lookaheadAssetIds prefetch safely up to bounded capacity.
   */
  async ensureWindowReady(requiredAssetIds = [], lookaheadAssetIds = [], options = {}) {
    const epoch = ++this._seekEpoch;
    const requiredUnique = [...new Set(requiredAssetIds.filter(Boolean))];
    const preserveSet = new Set(requiredUnique);
    for (const [id, rec] of this.records.entries()) {
      if (rec.pinned) preserveSet.add(id);
    }

    if (requiredUnique.length > 0) {
      await Promise.all(requiredUnique.map(id => this.loadAsset(id, null, { preserveIds: preserveSet })));
    }
    if (this._seekEpoch !== epoch) {
      this._stats.canceledPrefetches++;
      return this.getReport();
    }

    const reqSet = new Set(requiredUnique);
    const maxLookaheadBudget = Number.isFinite(this.maxCacheEntries)
      ? Math.max(0, this.maxCacheEntries - preserveSet.size)
      : lookaheadAssetIds.length;
    const boundedLookahead = [...new Set(lookaheadAssetIds.filter(id => id && !reqSet.has(id)))]
      .slice(0, maxLookaheadBudget);

    const runLookahead = async () => {
      for (const id of boundedLookahead) {
        if (this._seekEpoch !== epoch) {
          this._stats.canceledPrefetches++;
          return;
        }
        const rec = this.records.get(id);
        if (!rec || rec.status === 'failed') continue;
        try {
          if (rec.status !== 'ready') this._stats.prefetches++;
          await this.loadAsset(id, null, { preserveIds: preserveSet });
        } catch {
          // Prefetch failure is surfaced cleanly when that frame becomes active
        }
      }
    };

    if (boundedLookahead.length > 0) {
      const prefetchPromise = runLookahead();
      if (options.awaitLookahead) {
        await prefetchPromise;
      } else {
        this._pendingPrefetch = prefetchPromise.catch(() => {});
      }
    }

    return this.getReport();
  }

  clear() {
    for (const rec of this.records.values()) {
      this._releaseElement(rec);
    }
    this._lru.clear();
    this.records.clear();
  }
}
