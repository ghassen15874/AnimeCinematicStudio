/**
 * Browser-safe recursive freeze helper (zero Node builtin imports).
 */
export function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object' || ArrayBuffer.isView(obj)) return obj;
  if (Object.isFrozen(obj)) {
    for (const v of Object.values(obj)) deepFreeze(v);
    return obj;
  }
  Object.freeze(obj);
  for (const v of Object.values(obj)) {
    deepFreeze(v);
  }
  return obj;
}
