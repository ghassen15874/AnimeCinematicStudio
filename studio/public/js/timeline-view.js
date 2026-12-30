const TRACK_HEADER_WIDTH = 150;

export class TimelineView {
  constructor({ rulerEl, tracksEl, playheadEl, canvasEl, onSeekFrame, onSelectClip, onTrackAction }) {
    this.rulerEl = rulerEl;
    this.tracksEl = tracksEl;
    this.playheadEl = playheadEl;
    this.canvasEl = canvasEl;
    this.onSeekFrame = onSeekFrame;
    this.onSelectClip = onSelectClip;
    this.onTrackAction = onTrackAction;

    this.pxPerFrame = 22;
    this.currentFrame = 0;
    this.selectedClipId = null;
    this.edl = null;

    this.rulerEl.addEventListener('click', (e) => {
      const rect = this.rulerEl.getBoundingClientRect();
      const x = e.clientX - rect.left - TRACK_HEADER_WIDTH;
      if (x < 0 || !this.edl) return;
      const f = Math.max(0, Math.min(Math.max(0, this.edl.totalFrames - 1), Math.round(x / this.pxPerFrame)));
      this.onSeekFrame(f);
    });
  }

  setZoom(pxPerFrame) {
    this.pxPerFrame = pxPerFrame;
    if (this.edl) this.render(this.edl, this.currentFrame, this.selectedClipId);
  }

  setPlayhead(frameIndex) {
    this.currentFrame = frameIndex;
    this.playheadEl.style.left = `${TRACK_HEADER_WIDTH + frameIndex * this.pxPerFrame}px`;
  }

  render(edl, currentFrame = this.currentFrame, selectedClipId = this.selectedClipId) {
    this.edl = edl;
    this.currentFrame = currentFrame;
    this.selectedClipId = selectedClipId;

    const totalFrames = Math.max(24, edl.totalFrames || 0);
    const laneWidth = totalFrames * this.pxPerFrame + 160;
    this.canvasEl.style.width = `${TRACK_HEADER_WIDTH + laneWidth}px`;

    // Ruler ticks (every 6 frames or dynamic stride)
    this.rulerEl.innerHTML = '';
    const step = this.pxPerFrame >= 18 ? 4 : 8;
    for (let f = 0; f <= totalFrames; f += step) {
      const tick = document.createElement('div');
      tick.className = 'ruler-tick';
      tick.style.left = `${TRACK_HEADER_WIDTH + f * this.pxPerFrame}px`;
      tick.textContent = `${f}f (${(f / (edl.fps || 24)).toFixed(2)}s)`;
      this.rulerEl.appendChild(tick);
    }

    this.tracksEl.innerHTML = '';

    // V1 Video Track (EDL clips + visual transition overlap indicators)
    const vRow = document.createElement('div');
    vRow.className = 'track-row';
    const vHdr = document.createElement('div');
    vHdr.className = 'track-header';
    vHdr.innerHTML = `<div class="track-header-top"><span>V1 — SCENE EDL</span><span class="mono muted">${edl.clips?.length || 0}</span></div>`;
    const vLane = document.createElement('div');
    vLane.className = 'track-lane';

    for (const clip of edl.clips || []) {
      const el = document.createElement('div');
      el.className = `tl-clip${clip.clipId === selectedClipId ? ' selected' : ''}`;
      el.dataset.clipId = clip.clipId;
      el.style.left = `${clip.timelineStartFrame * this.pxPerFrame}px`;
      el.style.width = `${Math.max(12, clip.clipFrames * this.pxPerFrame)}px`;
      el.innerHTML = `
        <span class="tl-clip-name">${clip.clipId} (${clip.sceneId}:${clip.shotId})</span>
        <span class="tl-clip-sub">${clip.timelineStartFrame}..${clip.timelineEndFrame}f [in:${clip.inFrame} out:${clip.outFrame}]</span>
      `;
      el.addEventListener('click', () => this.onSelectClip(clip));
      vLane.appendChild(el);
    }

    for (const tr of edl.transitions || []) {
      const span = document.createElement('div');
      span.className = 'tl-transition-span';
      span.style.left = `${tr.startFrame * this.pxPerFrame}px`;
      span.style.width = `${Math.max(4, tr.durationFrames * this.pxPerFrame)}px`;
      span.textContent = `${tr.type} (${tr.durationFrames}f)`;
      vLane.appendChild(span);
    }

    vRow.appendChild(vHdr);
    vRow.appendChild(vLane);
    this.tracksEl.appendChild(vRow);

    // Multi-Track Audio Lanes (48 kHz locked)
    const audioTracks = edl.audio?.tracks || [];
    for (const track of audioTracks) {
      const aRow = document.createElement('div');
      aRow.className = 'track-row';
      const aHdr = document.createElement('div');
      aHdr.className = 'track-header';
      aHdr.innerHTML = `
        <div class="track-header-top">
          <span>${track.trackId} (${track.type})</span>
          <div>
            <button class="track-btn ${track.mute ? 'active-mute' : ''}" data-act="mute" data-track="${track.trackId}">M</button>
            <button class="track-btn ${track.solo ? 'active-solo' : ''}" data-act="solo" data-track="${track.trackId}">S</button>
          </div>
        </div>
      `;
      aHdr.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.onTrackAction(btn.dataset.track, btn.dataset.act);
        });
      });

      const aLane = document.createElement('div');
      aLane.className = 'track-lane';
      for (const ac of track.clips || []) {
        const startFrame = Math.round((ac.startSample ?? (ac.startFrame || 0) * 2000) / 2000);
        const durFrames = ac.durationFrames ?? Math.max(1, Math.round(((ac.clipSamples || 2000)) / 2000));
        const cel = document.createElement('div');
        cel.className = 'tl-clip audio';
        cel.style.left = `${startFrame * this.pxPerFrame}px`;
        cel.style.width = `${Math.max(10, durFrames * this.pxPerFrame)}px`;
        cel.innerHTML = `
          <span class="tl-clip-name">${ac.clipId}</span>
          <span class="tl-clip-sub">${startFrame}..${startFrame + durFrames}f</span>
        `;
        aLane.appendChild(cel);
      }

      aRow.appendChild(aHdr);
      aRow.appendChild(aLane);
      this.tracksEl.appendChild(aRow);
    }

    this.setPlayhead(currentFrame);
  }
}
