import { StudioAPI } from './api.js';

export function formatTimecode(frameIndex, fps = 24) {
  const totalSec = Math.floor(frameIndex / fps);
  const ff = frameIndex % fps;
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;
  const pad = n => String(n).padStart(2, '0');
  return `F${String(frameIndex).padStart(5, '0')} | ${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export class PreviewPlayer {
  constructor({ imgEl, overlayEl, readoutTcEl, readoutAudioEl, headerLabelEl, onFrameChanged, onToast }) {
    this.imgEl = imgEl;
    this.overlayEl = overlayEl;
    this.readoutTcEl = readoutTcEl;
    this.readoutAudioEl = readoutAudioEl;
    this.headerLabelEl = headerLabelEl;
    this.onFrameChanged = onFrameChanged;
    this.onToast = onToast;

    this.fps = 24;
    this.totalFrames = 0;
    this.currentFrame = 0;
    this.quality = 'medium';
    this.syncAudio = true;
    this.loop = false;
    this.playing = false;

    this._playTimer = null;
    this._audioEl = new Audio();
    this._requestToken = 0;
  }

  configureTimeline({ fps = 24, totalFrames = 0 }) {
    this.fps = fps;
    this.totalFrames = totalFrames;
    if (this.currentFrame >= totalFrames) {
      this.currentFrame = Math.max(0, totalFrames - 1);
    }
    this._updateReadouts();
  }

  setQuality(q) {
    this.quality = q;
    return this.seekFrame(this.currentFrame);
  }

  setSyncAudio(enabled) {
    this.syncAudio = Boolean(enabled);
    if (!this.syncAudio) this._stopAudio();
  }

  setLoop(enabled) {
    this.loop = Boolean(enabled);
  }

  _updateReadouts(meta = null) {
    this.readoutTcEl.textContent = formatTimecode(this.currentFrame, this.fps);
    const s0 = this.currentFrame * 2000;
    const s1 = s0 + 2000;
    this.readoutAudioEl.textContent = `Sample ${s0}..${s1} @ 48kHz`;
    if (meta) {
      const trInfo = meta.transitionType && meta.transitionType !== 'none' ? ` • TR:${meta.transitionType}` : '';
      this.overlayEl.textContent = `Frame ${this.currentFrame} • ${meta.sceneId || ''}:${meta.shotId || ''}${trInfo}`;
      this.headerLabelEl.textContent = `Preview (${this.quality}) — ${meta.sha256 ? meta.sha256.slice(0, 10) : ''}`;
    } else {
      this.overlayEl.textContent = `Frame ${this.currentFrame}`;
    }
  }

  async seekFrame(frameIndex) {
    if (this.totalFrames <= 0) {
      this.currentFrame = 0;
      this.imgEl.removeAttribute('src');
      this._updateReadouts();
      return null;
    }
    const clamped = Math.max(0, Math.min(this.totalFrames - 1, Math.round(frameIndex)));
    this.currentFrame = clamped;
    this._updateReadouts();
    this.onFrameChanged?.(clamped);

    const myToken = ++this._requestToken;
    const url = StudioAPI.previewFrameUrl(clamped, this.quality);
    const res = await fetch(url);
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      this.onToast?.(errJson.error || `Preview HTTP ${res.status}`, true);
      return null;
    }
    const blob = await res.blob();
    if (myToken !== this._requestToken) return null;

    const objUrl = URL.createObjectURL(blob);
    const prevUrl = this.imgEl.dataset.objUrl;
    this.imgEl.src = objUrl;
    this.imgEl.dataset.objUrl = objUrl;
    if (prevUrl) URL.revokeObjectURL(prevUrl);

    const meta = {
      sceneId: res.headers.get('X-Scene-Id') || '',
      shotId: res.headers.get('X-Shot-Id') || '',
      transitionType: res.headers.get('X-Transition-Type') || 'none',
      sha256: res.headers.get('X-Sha256') || ''
    };
    this._updateReadouts(meta);

    if (this.syncAudio && !this.playing) {
      // Single-frame 48kHz audio scrub snippet
      this._playAudioSnippet(clamped, 2);
    }
    return meta;
  }

  _playAudioSnippet(startFrame, frameCount) {
    try {
      this._audioEl.pause();
      this._audioEl.src = StudioAPI.previewAudioUrl(startFrame, frameCount);
      this._audioEl.play().catch(() => {});
    } catch { /* ignore headless audio sink absence */ }
  }

  _stopAudio() {
    try { this._audioEl.pause(); } catch { /* ignore */ }
  }

  togglePlay(playBtnEl) {
    if (this.playing) {
      this.stop(playBtnEl);
    } else {
      this.play(playBtnEl);
    }
  }

  play(playBtnEl) {
    if (this.totalFrames <= 0 || this.playing) return;
    this.playing = true;
    if (playBtnEl) playBtnEl.textContent = 'Pause';
    if (this.syncAudio) {
      this._playAudioSnippet(this.currentFrame, Math.max(1, this.totalFrames - this.currentFrame));
    }

    const stepTick = async () => {
      if (!this.playing) return;
      let nextFrame = this.currentFrame + 1;
      if (nextFrame >= this.totalFrames) {
        if (this.loop) {
          nextFrame = 0;
        } else {
          this.stop(playBtnEl);
          return;
        }
      }
      await this.seekFrame(nextFrame);
      if (this.playing) {
        this._playTimer = setTimeout(stepTick, Math.round(1000 / Math.min(24, this.fps)));
      }
    };
    this._playTimer = setTimeout(stepTick, Math.round(1000 / Math.min(24, this.fps)));
  }

  stop(playBtnEl) {
    this.playing = false;
    if (playBtnEl) playBtnEl.textContent = 'Play';
    clearTimeout(this._playTimer);
    this._stopAudio();
  }
}
