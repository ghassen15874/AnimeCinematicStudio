import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { StudioError } from './errors.js';
export { deepFreeze } from './freeze.js';

/**
 * Atomically write UTF-8 text via sibling temporary file + POSIX rename.
 */
export function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore cleanup failure */ }
    throw err;
  }
}

export function atomicWriteJson(filePath, doc) {
  atomicWriteFile(filePath, JSON.stringify(doc, null, 2) + '\n');
}

/**
 * Execute multiple JSON file updates with in-memory snapshot rollback if any step fails.
 * Guarantees process-level consistency across linked manifests (`scene.json`, `asset_manifest.json`, `assets.json`).
 */
export function commitJsonBatch(operations) {
  const backups = operations.map(op => ({
    filePath: op.filePath,
    existed: fs.existsSync(op.filePath),
    prevContent: fs.existsSync(op.filePath) ? fs.readFileSync(op.filePath, 'utf8') : null
  }));
  try {
    for (const op of operations) {
      atomicWriteJson(op.filePath, op.doc);
    }
  } catch (err) {
    for (const b of backups) {
      try {
        if (b.existed) atomicWriteFile(b.filePath, b.prevContent);
        else if (fs.existsSync(b.filePath)) fs.unlinkSync(b.filePath);
      } catch { /* best-effort rollback */ }
    }
    throw new StudioError('BATCH_COMMIT_FAILED', `Atomic multi-file update rolled back: ${err.message}`, { cause: err.message });
  }
}
