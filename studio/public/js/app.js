import { StudioAPI } from './api.js';
import { TimelineView } from './timeline-view.js';
import { PreviewPlayer } from './preview-player.js';

const state = {
  projectState: null,
  selectedClipId: null,
  selectedAssetId: null,
  capabilities: null
};

const qs = id => document.getElementById(id);

function showToast(msg, isError = false) {
  const el = qs('toast-banner');
  el.textContent = msg;
  el.className = isError ? 'toast error' : 'toast';
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.className = 'toast hidden'; }, 4000);
}

const preview = new PreviewPlayer({
  imgEl: qs('preview-img'),
  overlayEl: qs('preview-overlay-badge'),
  readoutTcEl: qs('readout-timecode'),
  readoutAudioEl: qs('readout-audio-sample'),
  headerLabelEl: qs('preview-header-label'),
  onFrameChanged: (f) => timeline.setPlayhead(f),
  onToast: showToast
});

const timeline = new TimelineView({
  rulerEl: qs('timeline-ruler'),
  tracksEl: qs('timeline-tracks'),
  playheadEl: qs('timeline-playhead'),
  canvasEl: qs('timeline-canvas'),
  onSeekFrame: (f) => preview.seekFrame(f),
  onSelectClip: (clip) => {
    state.selectedClipId = clip.clipId;
    renderInspector();
    timeline.render(state.projectState.edl, preview.currentFrame, state.selectedClipId);
  },
  onTrackAction: async (trackId, act) => {
    const tr = (state.projectState?.edl?.audio?.tracks || []).find(t => t.trackId === trackId);
    if (!tr) return;
    try {
      await StudioAPI.mutateEdl({
        action: 'set_audio_track',
        trackId,
        [act]: !tr[act]
      });
      await refreshProjectState({ seekCurrent: false });
      showToast(`${trackId} ${act}=${!tr[act]}`);
    } catch (err) {
      showToast(err.message, true);
    }
  }
});

function wireTabs(attrName, panelPrefix) {
  document.querySelectorAll(`[${attrName}]`).forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute(attrName);
      document.querySelectorAll(`[${attrName}]`).forEach(b => b.classList.toggle('active', b === btn));
      document.querySelectorAll(`[id^="${panelPrefix}"]`).forEach(p => {
        p.classList.toggle('active', p.id === `${panelPrefix}${target}`);
      });
    });
  });
}

function renderScenesBrowser() {
  const host = qs('scene-browser-list');
  const scenes = state.projectState?.scenes || [];
  host.innerHTML = '';
  for (const sc of scenes) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `<div class="card-title"><span>${sc.sceneId} — ${sc.title}</span><span class="mono muted">${sc.durationSec}s</span></div>`;
    for (const sh of sc.shots || []) {
      const row = document.createElement('div');
      row.className = 'shot-row';
      row.innerHTML = `
        <span><strong>${sh.shot_id}</strong> (${sh.shot_type}) • ${sh.duration_sec}s</span>
        <button class="btn btn-xs btn-accent" data-add-shot="${sc.sceneId}:${sh.shot_id}">+ EDL</button>
      `;
      row.querySelector('button').addEventListener('click', async () => {
        try {
          await StudioAPI.mutateEdl({ action: 'add_clip', sceneId: sc.sceneId, shotId: sh.shot_id });
          await refreshProjectState({ seekCurrent: true });
          showToast(`Added ${sc.sceneId}:${sh.shot_id} to EDL`);
        } catch (err) {
          showToast(err.message, true);
        }
      });
      card.appendChild(row);
    }
    host.appendChild(card);
  }
}

function renderAssetsBrowser() {
  const host = qs('asset-library-list');
  const auditEl = qs('asset-audit-summary');
  const assets = Array.isArray(state.projectState?.assets) ? state.projectState.assets : (state.projectState?.assets?.assets || []);
  const audit = state.projectState?.assetAudit;
  if (audit) {
    auditEl.textContent = `Audit: ${audit.assetCount ?? assets.length} assets • missing=${audit.missingFiles?.length ?? 0} • brokenRefs=${audit.brokenShotReferences?.length ?? 0}`;
  }
  host.innerHTML = '';
  for (const a of assets) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="card-title"><span>${a.asset_name}</span><span class="pill ${a.approval_status === 'approved' ? 'pill-safe' : 'pill-warn'}">${a.approval_status}</span></div>
      <div class="mono muted">${a.asset_id} • ${a.format} • ${a.resolution.width}x${a.resolution.height}</div>
    `;
    card.addEventListener('click', () => {
      state.selectedAssetId = a.asset_id;
      renderAssetInspector(a);
    });
    host.appendChild(card);
  }
}

function renderAssetInspector(asset) {
  const card = qs('asset-inspector-card');
  if (!asset) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  qs('insp-asset-name').textContent = `${asset.asset_id} (${asset.category})`;
  qs('insp-asset-kv').innerHTML = `
    <div class="kv-k">Format</div><div class="kv-v">${asset.format}</div>
    <div class="kv-k">Resolution</div><div class="kv-v">${asset.resolution.width}×${asset.resolution.height}</div>
    <div class="kv-k">Alpha</div><div class="kv-v">${asset.transparency.mode}</div>
    <div class="kv-k">Status</div><div class="kv-v">${asset.approval_status}</div>
    <div class="kv-k">SHA-256</div><div class="kv-v">${asset.sha256.slice(0, 14)}…</div>
  `;
  qs('btn-approve-asset').onclick = async () => {
    try {
      await StudioAPI.approveAsset(asset.asset_id);
      await refreshProjectState({ seekCurrent: false });
      showToast(`Approved ${asset.asset_id}`);
    } catch (err) {
      showToast(err.message, true);
    }
  };
}

function renderProjectBrowser(projectsInfo) {
  const host = qs('project-browser-list');
  host.innerHTML = '';
  for (const p of projectsInfo.projects || []) {
    const row = document.createElement('div');
    row.className = 'shot-row';
    row.innerHTML = `<span><strong>${p.projectId}</strong> (${p.width}x${p.height})</span><button class="btn btn-xs">Open</button>`;
    row.querySelector('button').addEventListener('click', async () => {
      await StudioAPI.openProject(p.projectRoot);
      await refreshAll();
      showToast(`Opened ${p.projectId}`);
    });
    host.appendChild(row);
  }
}

function renderInspector() {
  const edl = state.projectState?.edl;
  const clip = (edl?.clips || []).find(c => c.clipId === state.selectedClipId) || null;
  if (!clip) {
    qs('clip-inspector-empty').classList.remove('hidden');
    qs('clip-inspector-body').classList.add('hidden');
    return;
  }
  qs('clip-inspector-empty').classList.add('hidden');
  qs('clip-inspector-body').classList.remove('hidden');
  qs('insp-clip-title').textContent = clip.clipId;
  qs('insp-clip-meta').innerHTML = `
    <div class="kv-k">Scene:Shot</div><div class="kv-v">${clip.sceneId}:${clip.shotId}</div>
    <div class="kv-k">Timeline Span</div><div class="kv-v">${clip.timelineStartFrame}..${clip.timelineEndFrame}f</div>
    <div class="kv-k">Clip Frames</div><div class="kv-v">${clip.clipFrames}f (${(clip.clipFrames / (edl.fps || 24)).toFixed(2)}s)</div>
  `;
  qs('insp-in-frame').value = clip.inFrame;
  qs('insp-out-frame').value = clip.outFrame;
  qs('insp-trans-type').value = clip.transitionIn?.type || 'hard_cut';
  qs('insp-trans-frames').value = clip.transitionIn?.durationFrames ?? 0;
}

function renderJobs() {
  const host = qs('export-jobs-list');
  const jobs = state.projectState?.jobs || [];
  const anyRunning = jobs.some(j => j.status === 'running' || j.status === 'queued');
  qs('btn-export-cancel').disabled = !anyRunning;
  qs('btn-export-start').disabled = anyRunning;

  host.innerHTML = '';
  if (jobs.length === 0) {
    host.innerHTML = '<div class="empty-hint">No export jobs started yet.</div>';
    return;
  }
  for (const job of jobs) {
    const badgeClass = job.status === 'completed' ? 'pill-safe' : (job.status === 'failed' ? 'pill-bad' : 'pill-warn');
    const lastPhase = job.progress?.[job.progress.length - 1]?.phase || job.status;
    const qc = job.qcReport;
    const qcHtml = qc ? `
      <div class="kv-grid">
        <div class="kv-k">QC Status</div><div class="kv-v">${qc.status.toUpperCase()}</div>
        <div class="kv-k">Video</div><div class="kv-v">${qc.videoStream?.codec || '-'} ${qc.videoStream?.width || ''}x${qc.videoStream?.height || ''} @ ${qc.videoStream?.fps || ''}fps</div>
        <div class="kv-k">Audio</div><div class="kv-v">${qc.audioStream ? `${qc.audioStream.codec} ${qc.audioStream.sampleRate}Hz` : 'none'}</div>
        <div class="kv-k">A/V Delta</div><div class="kv-v">${qc.avSyncDeltaSec ?? 0}s</div>
        <div class="kv-k">Decode Errors</div><div class="kv-v">${qc.decodeErrorCount ?? 0}</div>
      </div>
    ` : '';
    const errHtml = job.error ? `<div class="pill pill-bad">${job.error.code}: ${job.error.message}</div>` : '';
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="card-title"><span>${job.jobId}</span><span class="pill ${badgeClass}">${job.status}</span></div>
      <div class="mono muted">${job.width}×${job.height} • ${job.codec.toUpperCase()} • ${lastPhase}</div>
      ${errHtml}
      ${qcHtml}
    `;
    host.appendChild(card);
  }
}

async function refreshProjectState({ seekCurrent = true } = {}) {
  const st = await StudioAPI.getProjectState();
  state.projectState = st;

  qs('active-project-badge').textContent = `${st.project.projectId} (${st.project.width}x${st.project.height})`;
  qs('meta-title').value = st.project.title;
  qs('meta-fps').value = String(st.project.fps);
  qs('meta-codec').value = st.project.codec;

  if (st.storage?.freeGiB !== undefined) {
    qs('disk-badge').textContent = `Disk Free: ${Number(st.storage.freeGiB).toFixed(1)} GB`;
  } else if (st.storage?.freeBytes !== undefined) {
    qs('disk-badge').textContent = `Disk Free: ${(st.storage.freeBytes / (1024 ** 3)).toFixed(1)} GB`;
  }

  const edl = st.edl;
  qs('tl-summary-badge').textContent = `${edl.totalFrames || 0} frames (${(edl.totalDurationSec || 0).toFixed(2)}s)`;
  qs('tl-sync-badge').textContent = `${st.syncSummary?.samplesPerFrame || 2000} samples/frame @ 48kHz`;

  preview.configureTimeline({ fps: edl.fps || 24, totalFrames: edl.totalFrames || 0 });
  if (!state.selectedClipId && edl.clips?.length > 0) {
    state.selectedClipId = edl.clips[0].clipId;
  }

  renderScenesBrowser();
  renderAssetsBrowser();
  renderInspector();
  renderJobs();
  timeline.render(edl, preview.currentFrame, state.selectedClipId);

  if (seekCurrent && (edl.totalFrames || 0) > 0) {
    await preview.seekFrame(preview.currentFrame);
  }
}

async function refreshAll() {
  const [caps, projects] = await Promise.all([
    StudioAPI.getCapabilities(),
    StudioAPI.listProjects()
  ]);
  state.capabilities = caps;
  if (caps.ffmpeg?.available) {
    qs('ffmpeg-badge').textContent = `FFmpeg: H264=${caps.ffmpeg.encoders.libx264 ? 'OK' : 'NO'} H265=${caps.ffmpeg.encoders.libx265 ? 'OK' : 'NO'}`;
    qs('ffmpeg-badge').className = 'pill pill-safe';
  } else {
    qs('ffmpeg-badge').textContent = 'FFmpeg Unavailable';
    qs('ffmpeg-badge').className = 'pill pill-bad';
  }
  renderProjectBrowser(projects);
  await refreshProjectState({ seekCurrent: true });
}

function wireControls() {
  wireTabs('data-left-tab', 'left-panel-');
  wireTabs('data-right-tab', 'right-panel-');

  qs('btn-refresh-state').onclick = () => refreshProjectState({ seekCurrent: true });
  qs('btn-audit-assets').onclick = async () => {
    const audit = await StudioAPI.auditAssets();
    state.projectState.assetAudit = audit;
    renderAssetsBrowser();
    showToast(`Audit complete: missing=${audit.missingFiles?.length ?? 0}`);
  };

  qs('project-meta-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await StudioAPI.updateProjectMetadata({
        title: qs('meta-title').value,
        fps: Number(qs('meta-fps').value),
        codec: qs('meta-codec').value
      });
      await refreshProjectState({ seekCurrent: false });
      showToast('Project metadata saved cleanly');
    } catch (err) {
      showToast(err.message, true);
    }
  };

  qs('preview-quality').onchange = (e) => preview.setQuality(e.target.value);
  qs('preview-audio-toggle').onchange = (e) => preview.setSyncAudio(e.target.checked);
  qs('btn-step-start').onclick = () => preview.seekFrame(0);
  qs('btn-step-prev').onclick = () => preview.seekFrame(preview.currentFrame - 1);
  qs('btn-step-next').onclick = () => preview.seekFrame(preview.currentFrame + 1);
  qs('btn-step-end').onclick = () => preview.seekFrame(Math.max(0, preview.totalFrames - 1));
  qs('btn-play-toggle').onclick = () => preview.togglePlay(qs('btn-play-toggle'));

  qs('tl-zoom').oninput = (e) => timeline.setZoom(Number(e.target.value));

  qs('clip-trim-form').onsubmit = async (e) => {
    e.preventDefault();
    if (!state.selectedClipId) return;
    try {
      await StudioAPI.mutateEdl({
        action: 'trim_clip',
        clipId: state.selectedClipId,
        inFrame: Number(qs('insp-in-frame').value),
        outFrame: Number(qs('insp-out-frame').value)
      });
      await refreshProjectState({ seekCurrent: true });
      showToast(`Trimmed ${state.selectedClipId}`);
    } catch (err) {
      showToast(err.message, true);
    }
  };

  qs('clip-transition-form').onsubmit = async (e) => {
    e.preventDefault();
    if (!state.selectedClipId) return;
    try {
      await StudioAPI.mutateEdl({
        action: 'set_transition',
        clipId: state.selectedClipId,
        edge: 'in',
        type: qs('insp-trans-type').value,
        durationFrames: Number(qs('insp-trans-frames').value)
      });
      await refreshProjectState({ seekCurrent: true });
      showToast(`Transition updated on ${state.selectedClipId}`);
    } catch (err) {
      showToast(err.message, true);
    }
  };

  const reorderClip = async (delta) => {
    const clips = state.projectState?.edl?.clips || [];
    const idx = clips.findIndex(c => c.clipId === state.selectedClipId);
    if (idx < 0) return;
    const targetIndex = Math.max(0, Math.min(clips.length - 1, idx + delta));
    if (targetIndex === idx) return;
    try {
      await StudioAPI.mutateEdl({ action: 'move_clip', clipId: state.selectedClipId, targetIndex });
      await refreshProjectState({ seekCurrent: true });
      showToast(`Moved ${state.selectedClipId} to position ${targetIndex}`);
    } catch (err) {
      showToast(err.message, true);
    }
  };
  qs('btn-clip-left').onclick = () => reorderClip(-1);
  qs('btn-clip-right').onclick = () => reorderClip(1);
  qs('btn-clip-remove').onclick = async () => {
    if (!state.selectedClipId) return;
    try {
      await StudioAPI.mutateEdl({ action: 'remove_clip', clipId: state.selectedClipId });
      state.selectedClipId = null;
      await refreshProjectState({ seekCurrent: true });
      showToast('Removed clip');
    } catch (err) {
      showToast(err.message, true);
    }
  };

  qs('btn-export-start').onclick = async () => {
    const [w, h] = qs('export-resolution').value.split('x').map(Number);
    const codec = qs('export-codec').value;
    try {
      await StudioAPI.startExport({ codec, width: w, height: h, overwrite: true });
      document.querySelector('[data-right-tab="queue"]').click();
      showToast(`Queued ${w}x${h} ${codec.toUpperCase()} export`);
    } catch (err) {
      showToast(err.message, true);
    }
  };

  qs('btn-export-cancel').onclick = async () => {
    await StudioAPI.cancelExport();
    showToast('Cancellation requested');
  };

  StudioAPI.connectEvents({
    job_created: async () => { const { jobs } = await StudioAPI.getJobs(); state.projectState.jobs = jobs; renderJobs(); },
    job_progress: async () => { const { jobs } = await StudioAPI.getJobs(); state.projectState.jobs = jobs; renderJobs(); },
    job_updated: async () => {
      const { jobs } = await StudioAPI.getJobs();
      state.projectState.jobs = jobs;
      renderJobs();
    }
  });
}

wireControls();
refreshAll().catch(err => showToast(err.message, true));
window.__STUDIO_UI = { state, preview, timeline, refreshProjectState };
