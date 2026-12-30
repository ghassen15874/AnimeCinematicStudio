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
  auditAssets: () => requestJson('/api/assets/audit'),
  approveAsset: (assetId) => requestJson('/api/assets/approve', { method: 'POST', body: JSON.stringify({ assetId }) }),
  getJobs: () => requestJson('/api/jobs'),
  startExport: (config) => requestJson('/api/export/start', { method: 'POST', body: JSON.stringify(config) }),
  cancelExport: () => requestJson('/api/export/cancel', { method: 'POST', body: '{}' }),
  previewFrameUrl: (frameIndex, quality) => `/api/preview/frame?frameIndex=${frameIndex}&quality=${encodeURIComponent(quality)}&_t=${Date.now()}`,
  previewAudioUrl: (startFrame, frameCount) => `/api/preview/audio?startFrame=${startFrame}&frameCount=${frameCount}&_t=${Date.now()}`,
  connectEvents: (handlers = {}) => {
    const es = new EventSource('/api/events');
    for (const [ev, fn] of Object.entries(handlers)) {
      es.addEventListener(ev, (msg) => fn(JSON.parse(msg.data)));
    }
    return es;
  }
};
