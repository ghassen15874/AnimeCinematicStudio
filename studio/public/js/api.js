async function requestJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.code = data.code || 'API_ERROR';
    err.details = data.details || null;
    throw err;
  }
  return data;
}

export const StudioAPI = {
  getCapabilities: () => requestJson('/api/capabilities'),
  listProjects: () => requestJson('/api/projects'),
  openProject: (projectRoot) => requestJson('/api/project/open', { method: 'POST', body: JSON.stringify({ projectRoot }) }),
  getProjectState: () => requestJson('/api/project/state'),
  updateProjectMetadata: (updates) => requestJson('/api/project/metadata', { method: 'POST', body: JSON.stringify(updates) }),
  mutateEdl: (payload) => requestJson('/api/edl/mutate', { method: 'POST', body: JSON.stringify(payload) }),
  getXSheet: (sceneId = '') => requestJson(`/api/xsheet?sceneId=${encodeURIComponent(sceneId)}`),
  mutateXSheet: (payload) => requestJson('/api/xsheet/mutate', { method: 'POST', body: JSON.stringify(payload) }),
  getLipsync: (sceneId = '', shotId = '') => requestJson(`/api/lipsync?sceneId=${encodeURIComponent(sceneId)}&shotId=${encodeURIComponent(shotId)}`),
  mutateLipsync: (payload) => requestJson('/api/lipsync/mutate', { method: 'POST', body: JSON.stringify(payload) }),
  getHistoryStatus: () => requestJson('/api/history/status'),
  undo: () => requestJson('/api/history/undo', { method: 'POST', body: '{}' }),
  redo: () => requestJson('/api/history/redo', { method: 'POST', body: '{}' }),
  auditAssets: () => requestJson('/api/assets/audit'),
  approveAsset: (assetId) => requestJson('/api/assets/approve', { method: 'POST', body: JSON.stringify({ assetId }) }),
  getJobs: () => requestJson('/api/jobs'),
  startExport: (config) => requestJson('/api/export/start', { method: 'POST', body: JSON.stringify(config) }),
  cancelExport: () => requestJson('/api/export/cancel', { method: 'POST', body: '{}' }),
  previewFrameUrl: (frameIndex, quality) => `/api/preview/frame?frameIndex=${frameIndex}&quality=${encodeURIComponent(quality)}&_t=${Date.now()}`,
  previewAudioUrl: (startFrame, frameCount) => `/api/preview/audio?startFrame=${startFrame}&frameCount=${frameCount}&_t=${Date.now()}`,
  listVaultCharacters: () => requestJson('/api/vault/characters'),
  getVaultCharacter: (id) => requestJson(`/api/vault/character/${encodeURIComponent(id)}`),
  auditVaultCharacter: (id) => requestJson(`/api/vault/character/${encodeURIComponent(id)}/audit`),
  linkVaultCharacter: (characterId) => requestJson('/api/vault/link', { method: 'POST', body: JSON.stringify({ characterId }) }),
  vaultFileUrl: (characterId, relPath) => `/api/vault/character/${encodeURIComponent(characterId)}/file?path=${encodeURIComponent(relPath)}`,
  connectEvents: (handlers = {}) => {
    const es = new EventSource('/api/events');
    for (const [ev, fn] of Object.entries(handlers)) {
      es.addEventListener(ev, (msg) => fn(JSON.parse(msg.data)));
    }
    return es;
  }
};
