import { StudioAPI } from './api.js';
import { TimelineView } from './timeline-view.js';
import { PreviewPlayer } from './preview-player.js';

const state = {
  projectState: null,
  selectedClipId: null,
  selectedAssetId: null,
  selectedVaultCharId: null,
  selectedXSheetSceneId: null,
  selectedXSheetClipId: null,
  xsheetData: null,
  selectedLipsyncSceneId: null,
  selectedLipsyncShotId: null,
  lipsyncData: null,
  vaultCharacters: [],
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
  onFrameChanged: (f) => {
    timeline.setPlayhead(f);
    highlightXSheetPlayhead(f);
  },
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

function renderVaultList() {
  const host = qs('vault-character-list');
  if (!host) return;
  const chars = state.vaultCharacters || [];
  host.innerHTML = '';
  if (chars.length === 0) {
    host.innerHTML = '<div class="empty-hint">No Character Vault packs found.</div>';
    return;
  }
  for (const c of chars) {
    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.vaultCharId = c.character_id;
    card.innerHTML = `
      <div class="card-title"><span>${c.name}</span><span class="pill pill-accent">${c.baseHeightCm}cm</span></div>
      <div class="mono muted">${c.character_id} • ${c.counts.turnarounds} views • ${c.counts.expressions} expr • ${c.counts.parts} parts • ${c.counts.poses} poses</div>
    `;
    card.addEventListener('click', () => selectVaultCharacter(c.character_id));
    host.appendChild(card);
  }
}

async function selectVaultCharacter(characterId) {
  try {
    const { character, validation } = await StudioAPI.getVaultCharacter(characterId);
    state.selectedVaultCharId = characterId;
    const card = qs('vault-inspector-card');
    card.classList.remove('hidden');
    qs('clip-inspector-empty').classList.add('hidden');
    qs('clip-inspector-body').classList.add('hidden');
    qs('asset-inspector-card').classList.add('hidden');
    qs('insp-vault-title').textContent = `${character.character_id} (${character.name})`;

    const swatchHost = qs('insp-vault-palette');
    swatchHost.innerHTML = '';
    for (const hex of (character.paletteHexList || [])) {
      const s = document.createElement('span');
      s.className = 'vault-swatch';
      s.style.background = hex;
      s.title = hex;
      swatchHost.appendChild(s);
    }

    const auditLabel = !validation.valid
      ? `INCOMPLETE (${validation.missingViews?.length || 0}V / ${validation.missingExpressions?.length || 0}E)`
      : (validation.completeForFullRigging ? 'PASS (RIG READY)' : `PARTIAL (${validation.missingParts?.length || 0} parts missing)`);

    qs('insp-vault-meta').innerHTML = `
      <div class="kv-k">Role</div><div class="kv-v">${character.role}</div>
      <div class="kv-k">Height</div><div class="kv-v">${character.baseHeightCm} cm (${character.proportions})</div>
      <div class="kv-k">Pack Audit</div><div class="kv-v">${auditLabel}</div>
      <div class="kv-k">Counts</div><div class="kv-v">${validation.counts.turnarounds}T / ${validation.counts.expressions}E / ${validation.counts.parts}P / ${validation.counts.atlases}A</div>
    `;

    const gallery = qs('insp-vault-gallery');
    gallery.innerHTML = '';
    const thumbItems = [];
    if (character.reconstructedPreview) {
      thumbItems.push({ label: 'Reconstructed Preview', path: character.reconstructedPreview });
    }
    for (const [k, csPath] of Object.entries(character.contactSheets || {})) {
      thumbItems.push({ label: `Sheet: ${k}`, path: csPath });
    }
    for (const group of ['turnarounds', 'expressions', 'parts', 'poses', 'atlases']) {
      for (const [k, item] of Object.entries(character[group] || {})) {
        thumbItems.push({ label: `${group.slice(0, -1)}: ${k}`, path: item.filePath });
      }
    }

    for (const ti of thumbItems) {
      const url = StudioAPI.vaultFileUrl(characterId, ti.path);
      const tCard = document.createElement('div');
      tCard.className = 'vault-thumb-card';
      tCard.innerHTML = `<img src="${url}" alt="${ti.label}" /><div class="vault-thumb-label">${ti.label}</div>`;
      tCard.addEventListener('click', () => {
        qs('preview-img').src = url;
        qs('preview-header-label').textContent = `Vault: ${character.name} — ${ti.label}`;
        qs('preview-overlay-badge').textContent = `${characterId}`;
      });
      gallery.appendChild(tCard);
    }

    qs('btn-vault-audit').onclick = async () => {
      const liveAudit = await StudioAPI.auditVaultCharacter(characterId);
      showToast(`Vault audit ${characterId}: valid=${liveAudit.valid}, assets=${liveAudit.assetRecords?.length || 0}`);
    };
    qs('btn-vault-link').onclick = async () => {
      await StudioAPI.linkVaultCharacter(characterId);
      await refreshProjectState({ seekCurrent: false });
      showToast(`Linked ${characterId} to active project`);
    };
  } catch (err) {
    showToast(err.message, true);
  }
}

async function refreshVault() {
  try {
    const res = await StudioAPI.listVaultCharacters();
    state.vaultCharacters = res.characters || [];
    renderVaultList();
  } catch { /* ignore if no vault yet */ }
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
  updateHistoryButtons(st.history);
  await refreshXSheetPanel();
  await refreshLipsyncPanel();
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
  if (caps.gpu?.name) {
    qs('gpu-badge').textContent = `GPU: ${caps.gpu.name} (${caps.gpu.memoryUsedMb}/${caps.gpu.memoryTotalMb} MiB)`;
    qs('gpu-badge').className = 'pill pill-safe';
  } else {
    qs('gpu-badge').textContent = 'GPU: Software Fallback';
    qs('gpu-badge').className = 'pill';
  }
  renderProjectBrowser(projects);
  await Promise.all([refreshProjectState({ seekCurrent: true }), refreshVault()]);
}

async function refreshXSheetPanel() {
  const scenes = state.projectState?.scenes || [];
  const scSel = qs('xs-scene-select');
  if (!scSel) return;
  scSel.innerHTML = '';
  for (const sc of scenes) {
    const opt = document.createElement('option');
    opt.value = sc.sceneId;
    opt.textContent = `${sc.sceneId} — ${sc.title}`;
    scSel.appendChild(opt);
  }
  if (scenes.length === 0) {
    qs('xs-table-body').innerHTML = '<tr><td colspan="5">No scenes in project</td></tr>';
    return;
  }
  if (!state.selectedXSheetSceneId || !scenes.some(s => s.sceneId === state.selectedXSheetSceneId)) {
    state.selectedXSheetSceneId = scenes[0].sceneId;
  }
  scSel.value = state.selectedXSheetSceneId;

  try {
    const xs = await StudioAPI.getXSheet(state.selectedXSheetSceneId);
    state.xsheetData = xs;
    const clipSel = qs('xs-clip-select');
    clipSel.innerHTML = '';
    for (const c of xs.clips || []) {
      const opt = document.createElement('option');
      opt.value = c.clipId;
      opt.textContent = `${c.clipId} (${c.cadence}s, ${c.durationFrames}f)`;
      clipSel.appendChild(opt);
    }
    if (xs.clips?.length > 0) {
      if (!state.selectedXSheetClipId || !xs.clips.some(c => c.clipId === state.selectedXSheetClipId)) {
        state.selectedXSheetClipId = xs.clips[0].clipId;
      }
      clipSel.value = state.selectedXSheetClipId;
      const activeClip = xs.clips.find(c => c.clipId === state.selectedXSheetClipId);
      if (activeClip?.exposures?.length > 0) {
        const idx = Math.max(0, Math.min(activeClip.exposures.length - 1, Number(qs('xs-exp-index').value) || 0));
        const exp = activeClip.exposures[idx];
        qs('xs-exp-index').value = String(idx);
        qs('xs-exp-duration').value = String(exp.exposureFrames);
        qs('xs-exp-drawing').value = exp.drawingId || '';
        qs('xs-exp-src').value = exp.src || exp.filePath || exp.svgGroupId || '';
      }
    } else {
      state.selectedXSheetClipId = null;
    }
    renderXSheetTable();
  } catch (err) {
    qs('xs-table-body').innerHTML = `<tr><td colspan="5">${err.message}</td></tr>`;
  }
}

function highlightXSheetPlayhead(frameIndex) {
  const tbody = qs('xs-table-body');
  if (!tbody) return;
  for (const row of tbody.querySelectorAll('tr.xs-row')) {
    row.classList.toggle('active-frame', Number(row.dataset.frame) === frameIndex);
  }
}

function renderXSheetTable() {
  const tbody = qs('xs-table-body');
  if (!tbody) return;
  const rows = state.xsheetData?.rows || [];
  tbody.innerHTML = '';
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5">No cel exposures in scene</td></tr>';
    return;
  }
  for (const r of rows) {
    const active = r.layers?.[0] || null;
    const tr = document.createElement('tr');
    tr.className = `xs-row${r.frame === preview.currentFrame ? ' active-frame' : ''}`;
    tr.dataset.frame = String(r.frame);
    tr.innerHTML = `
      <td>${String(r.frame).padStart(3, '0')}</td>
      <td>${active ? active.drawingId : '—'}</td>
      <td>${active ? `${active.durationFrames}f` : '—'}</td>
      <td>${active ? (active.isHold ? 'HOLD' : 'KEY') : '—'}</td>
      <td>${active ? `${active.clipId} [${active.trackId}]` : '—'}</td>
    `;
    tr.addEventListener('click', () => preview.seekFrame(r.frame));
    tbody.appendChild(tr);
  }
}

function updateHistoryButtons(hist) {
  const undoBtn = qs('btn-history-undo');
  const redoBtn = qs('btn-history-redo');
  if (!undoBtn || !redoBtn) return;
  const h = hist || { canUndo: false, canRedo: false };
  undoBtn.disabled = !h.canUndo;
  redoBtn.disabled = !h.canRedo;
  undoBtn.title = h.undoLabel ? `Undo: ${h.undoLabel}` : 'Nothing to undo';
  redoBtn.title = h.redoLabel ? `Redo: ${h.redoLabel}` : 'Nothing to redo';
}

async function refreshLipsyncPanel() {
  const scenes = state.projectState?.scenes || [];
  const scSel = qs('ls-scene-select');
  const shSel = qs('ls-shot-select');
  if (!scSel || !shSel) return;
  scSel.innerHTML = '';
  for (const sc of scenes) {
    const opt = document.createElement('option');
    opt.value = sc.sceneId;
    opt.textContent = `${sc.sceneId} — ${sc.title}`;
    scSel.appendChild(opt);
  }
  if (scenes.length === 0) {
    qs('ls-table-body').innerHTML = '<tr><td colspan="4">No scenes</td></tr>';
    return;
  }
  if (!state.selectedLipsyncSceneId || !scenes.some(s => s.sceneId === state.selectedLipsyncSceneId)) {
    state.selectedLipsyncSceneId = scenes[0].sceneId;
  }
  scSel.value = state.selectedLipsyncSceneId;
  const activeScene = scenes.find(s => s.sceneId === state.selectedLipsyncSceneId);
  shSel.innerHTML = '';
  for (const sh of activeScene?.shots || []) {
    const opt = document.createElement('option');
    opt.value = sh.shot_id;
    opt.textContent = `${sh.shot_id} (${sh.shot_type})`;
    shSel.appendChild(opt);
  }
  if (!state.selectedLipsyncShotId || !(activeScene?.shots || []).some(s => s.shot_id === state.selectedLipsyncShotId)) {
    state.selectedLipsyncShotId = activeScene?.shots?.[0]?.shot_id || '';
  }
  shSel.value = state.selectedLipsyncShotId;

  if (!state.selectedLipsyncShotId) {
    qs('ls-table-body').innerHTML = '<tr><td colspan="4">No shots</td></tr>';
    return;
  }
  try {
    const data = await StudioAPI.getLipsync(state.selectedLipsyncSceneId, state.selectedLipsyncShotId);
    state.lipsyncData = data;
    renderLipsyncTable();
  } catch (err) {
    qs('ls-table-body').innerHTML = `<tr><td colspan="4">${err.message}</td></tr>`;
  }
}

function renderLipsyncTable() {
  const tbody = qs('ls-table-body');
  if (!tbody) return;
  const events = state.lipsyncData?.visemeTrack?.events || [];
  tbody.innerHTML = '';
  if (events.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4">No viseme track on this shot — generate above</td></tr>';
    return;
  }
  for (const ev of events) {
    const tr = document.createElement('tr');
    tr.className = 'xs-row';
    tr.innerHTML = `
      <td>${ev.startFrame}..${ev.endFrame}</td>
      <td><strong>${ev.viseme}</strong></td>
      <td>${ev.word || ev.phoneme || '—'}</td>
      <td>${ev.locked ? 'LOCK' : '—'}</td>
    `;
    tr.addEventListener('click', () => {
      qs('ls-start-frame').value = String(ev.startFrame);
      qs('ls-end-frame').value = String(ev.endFrame);
      qs('ls-viseme-select').value = ev.viseme;
      qs('ls-locked-checkbox').checked = true;
      preview.seekFrame(ev.startFrame);
    });
    tbody.appendChild(tr);
  }
}

function wireLipsyncAndHistoryControls() {
  const undoBtn = qs('btn-history-undo');
  const redoBtn = qs('btn-history-redo');
  if (undoBtn) undoBtn.onclick = async () => {
    try {
      const res = await StudioAPI.undo();
      await refreshProjectState({ seekCurrent: true });
      updateHistoryButtons(res.summary);
      showToast(`Undid ${res.label || 'action'}`);
    } catch (err) { showToast(err.message, true); }
  };
  if (redoBtn) redoBtn.onclick = async () => {
    try {
      const res = await StudioAPI.redo();
      await refreshProjectState({ seekCurrent: true });
      updateHistoryButtons(res.summary);
      showToast(`Redid ${res.label || 'action'}`);
    } catch (err) { showToast(err.message, true); }
  };

  const btnLsRefresh = qs('btn-ls-refresh');
  if (btnLsRefresh) btnLsRefresh.onclick = () => refreshLipsyncPanel();

  const lsScene = qs('ls-scene-select');
  if (lsScene) lsScene.onchange = () => {
    state.selectedLipsyncSceneId = lsScene.value;
    state.selectedLipsyncShotId = null;
    refreshLipsyncPanel();
  };
  const lsShot = qs('ls-shot-select');
  if (lsShot) lsShot.onchange = () => {
    state.selectedLipsyncShotId = lsShot.value;
    refreshLipsyncPanel();
  };

  const lsGenForm = qs('ls-generate-form');
  if (lsGenForm) lsGenForm.onsubmit = async (e) => {
    e.preventDefault();
    if (!state.selectedLipsyncSceneId || !state.selectedLipsyncShotId) return;
    try {
      const res = await StudioAPI.mutateLipsync({
        sceneId: state.selectedLipsyncSceneId,
        shotId: state.selectedLipsyncShotId,
        action: 'generate_from_text',
        text: qs('ls-dialogue-text').value,
        language: qs('ls-language').value,
        durationFrames: Number(qs('ls-duration-frames').value || 24)
      });
      state.lipsyncData = res;
      await refreshProjectState({ seekCurrent: true });
      showToast(`Generated ${res.visemeTrack?.language} viseme track (${res.visemeTrack?.events?.length || 0} events)`);
    } catch (err) { showToast(err.message, true); }
  };

  const lsEditForm = qs('ls-edit-form');
  if (lsEditForm) lsEditForm.onsubmit = async (e) => {
    e.preventDefault();
    if (!state.selectedLipsyncSceneId || !state.selectedLipsyncShotId) return;
    try {
      const res = await StudioAPI.mutateLipsync({
        sceneId: state.selectedLipsyncSceneId,
        shotId: state.selectedLipsyncShotId,
        action: 'edit_range',
        startFrame: Number(qs('ls-start-frame').value),
        endFrame: Number(qs('ls-end-frame').value),
        viseme: qs('ls-viseme-select').value,
        locked: Boolean(qs('ls-locked-checkbox').checked)
      });
      state.lipsyncData = res;
      await refreshProjectState({ seekCurrent: true });
      showToast('Applied locked manual viseme edit');
    } catch (err) { showToast(err.message, true); }
  };
}

function wireXSheetControls() {
  const btnRefresh = qs('btn-xs-refresh');
  if (btnRefresh) btnRefresh.onclick = () => refreshXSheetPanel();

  const scSel = qs('xs-scene-select');
  if (scSel) scSel.onchange = () => {
    state.selectedXSheetSceneId = scSel.value;
    state.selectedXSheetClipId = null;
    refreshXSheetPanel();
  };

  const clipSel = qs('xs-clip-select');
  if (clipSel) clipSel.onchange = () => {
    state.selectedXSheetClipId = clipSel.value;
    refreshXSheetPanel();
  };

  const expIdxInput = qs('xs-exp-index');
  if (expIdxInput) expIdxInput.onchange = () => {
    const activeClip = (state.xsheetData?.clips || []).find(c => c.clipId === state.selectedXSheetClipId);
    const idx = Number(expIdxInput.value) || 0;
    const exp = activeClip?.exposures?.[idx];
    if (exp) {
      qs('xs-exp-duration').value = String(exp.exposureFrames);
      qs('xs-exp-drawing').value = exp.drawingId || '';
      qs('xs-exp-src').value = exp.src || exp.filePath || exp.svgGroupId || '';
    }
  };

  const btnDup = qs('btn-xs-duplicate');
  if (btnDup) btnDup.onclick = async () => {
    if (!state.selectedXSheetSceneId || !state.selectedXSheetClipId) return;
    try {
      const res = await StudioAPI.mutateXSheet({
        action: 'duplicate_clip',
        sceneId: state.selectedXSheetSceneId,
        sourceClipId: state.selectedXSheetClipId,
        startFrame: preview.currentFrame
      });
      state.xsheetData = res;
      await refreshProjectState({ seekCurrent: true });
      showToast(`Duplicated ${state.selectedXSheetClipId} (shared assets)`);
    } catch (err) {
      showToast(err.message, true);
    }
  };

  const editForm = qs('xs-edit-exp-form');
  if (editForm) editForm.onsubmit = async (e) => {
    e.preventDefault();
    if (!state.selectedXSheetSceneId || !state.selectedXSheetClipId) return;
    try {
      const idx = Number(qs('xs-exp-index').value);
      await StudioAPI.mutateXSheet({
        action: 'set_exposure_duration',
        sceneId: state.selectedXSheetSceneId,
        clipId: state.selectedXSheetClipId,
        exposureIndex: idx,
        exposureFrames: Number(qs('xs-exp-duration').value)
      });
      const drawingId = qs('xs-exp-drawing').value.trim();
      const assetSrc = qs('xs-exp-src').value.trim();
      if (drawingId || assetSrc) {
        await StudioAPI.mutateXSheet({
          action: 'assign_drawing',
          sceneId: state.selectedXSheetSceneId,
          clipId: state.selectedXSheetClipId,
          exposureIndex: idx,
          ...(drawingId ? { drawingId } : {}),
          ...(assetSrc ? { src: assetSrc } : {})
        });
      }
      await refreshProjectState({ seekCurrent: true });
      showToast(`Saved X-Sheet exposure #${idx} to scene.json`);
    } catch (err) {
      showToast(err.message, true);
    }
  };

  const importForm = qs('xs-import-form');
  if (importForm) importForm.onsubmit = async (e) => {
    e.preventDefault();
    if (!state.selectedXSheetSceneId) return;
    try {
      const rawLines = qs('xs-new-frames').value.split('\n').map(l => l.trim()).filter(Boolean);
      const frames = rawLines.map((line, i) => {
        const eqIdx = line.indexOf('=');
        if (eqIdx > 0) {
          return { drawingId: line.slice(0, eqIdx).trim(), src: line.slice(eqIdx + 1).trim() };
        }
        return { drawingId: `DRW_${String(i + 1).padStart(2, '0')}`, src: line };
      });
      const clipId = qs('xs-new-clip-id').value.trim() || `CEL_${Date.now()}`;
      await StudioAPI.mutateXSheet({
        action: 'import_sequence',
        sceneId: state.selectedXSheetSceneId,
        clipId,
        cadence: Number(qs('xs-new-cadence').value),
        startFrame: Number(qs('xs-new-start').value || 0),
        playbackMode: qs('xs-new-mode').value,
        frames
      });
      state.selectedXSheetClipId = clipId;
      await refreshProjectState({ seekCurrent: true });
      showToast(`Imported cel clip ${clipId}`);
    } catch (err) {
      showToast(err.message, true);
    }
  };
}

function wireControls() {
  wireTabs('data-left-tab', 'left-panel-');
  wireTabs('data-right-tab', 'right-panel-');

  const btnRefreshVault = qs('btn-refresh-vault');
  if (btnRefreshVault) btnRefreshVault.onclick = () => refreshVault();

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
  const loopToggle = qs('preview-loop-toggle');
  if (loopToggle) loopToggle.onchange = (e) => preview.setLoop(e.target.checked);
  qs('btn-step-start').onclick = () => preview.seekFrame(0);
  qs('btn-step-prev').onclick = () => preview.seekFrame(preview.currentFrame - 1);
  qs('btn-step-next').onclick = () => preview.seekFrame(preview.currentFrame + 1);
  qs('btn-step-end').onclick = () => preview.seekFrame(Math.max(0, preview.totalFrames - 1));
  qs('btn-play-toggle').onclick = () => preview.togglePlay(qs('btn-play-toggle'));

  wireXSheetControls();
  wireLipsyncAndHistoryControls();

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
