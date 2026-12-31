import { ValidationError } from '../core/errors.js';

/**
 * Character-Agnostic Art Contract Inspector.
 * Evaluates RGBA parts, substitution banks, and turnaround silhouette alignment for ANY 2D character archetype
 * (humanoid, chibi, creature, mecha) without any character-specific constants.
 */

export const LAYER_NAME_CONTRACT_RE = /^[a-z0-9_]+\/[a-z0-9_]+\/[a-z0-9_]+(?:\/(fill|line|composite))?$/;

export function inspectBorderPadding(rgbaObj, { minPaddingPx = 2, alphaThreshold = 20 } = {}) {
  const { width, height, rgba } = rgbaObj;
  let minX = width, maxX = -1, minY = height, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) {
    return { empty: true, passed: false, margins: { left: 0, right: 0, top: 0, bottom: 0 } };
  }
  const margins = {
    left: minX,
    right: width - 1 - maxX,
    top: minY,
    bottom: height - 1 - maxY
  };
  const minMargin = Math.min(margins.left, margins.right, margins.top, margins.bottom);
  return {
    empty: false,
    margins,
    minMargin,
    passed: minMargin >= minPaddingPx
  };
}

/**
 * Scan the central joint band (middle 30%–70% height) of a continuous limb texture for horizontal dark ink rings
 * indicative of baked doll ball-joint outlines that break clean mesh deformation.
 */
export function detectInternalJointInkRings(rgbaObj, {
  bandStartFrac = 0.25,
  bandEndFrac = 0.75,
  innerMarginPx = 6,
  lumMax = 52
} = {}) {
  const { width, height, rgba } = rgbaObj;
  const yStart = Math.max(0, Math.floor(height * bandStartFrac));
  const yEnd = Math.min(height - 1, Math.ceil(height * bandEndFrac));
  let spanningInkRows = 0;
  let scannedRows = 0;

  for (let y = yStart; y <= yEnd; y++) {
    let left = width, right = -1;
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] > 35) {
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
    const span = right - left + 1;
    if (span <= innerMarginPx * 2 + 6) continue;
    scannedRows++;

    let innerWidth = 0;
    let darkCount = 0;
    for (let x = left + innerMarginPx; x <= right - innerMarginPx; x++) {
      const o = (y * width + x) * 4;
      if (rgba[o + 3] < 35) continue;
      innerWidth++;
      const lum = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
      if (lum <= lumMax) darkCount++;
    }
    if (innerWidth >= 8 && darkCount / innerWidth >= 0.45) {
      spanningInkRows++;
    }
  }

  return {
    scannedRows,
    spanningInkRows,
    hasSuspectedJointRing: spanningInkRows >= 2
  };
}

/**
 * Measure normalized foreground horizontal silhouette widths at fixed fractional height anchors [0..1].
 */
export function measureSilhouetteProfile(rgbaObj, fractions = [0.05, 0.2, 0.45, 0.65, 0.74, 0.9], bgColor = null) {
  const { width, height, rgba } = rgbaObj;
  const isFg = (x, y) => {
    const o = (y * width + x) * 4;
    if (!bgColor) return rgba[o + 3] > 30;
    return (
      Math.abs(rgba[o] - bgColor[0]) > 5 ||
      Math.abs(rgba[o + 1] - bgColor[1]) > 5 ||
      Math.abs(rgba[o + 2] - bgColor[2]) > 5
    );
  };

  let minY = height, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isFg(x, y)) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxY <= minY) return { valid: false, heightPx: 0, slices: {} };
  const bodyH = maxY - minY + 1;
  const slices = {};
  for (const f of fractions) {
    const y = Math.min(maxY, Math.max(minY, Math.round(minY + f * (bodyH - 1))));
    let l = width, r = -1;
    for (let x = 0; x < width; x++) {
      if (isFg(x, y)) {
        if (x < l) l = x;
        if (x > r) r = x;
      }
    }
    slices[String(f)] = {
      widthRatio: r >= l ? Number(((r - l + 1) / bodyH).toFixed(4)) : 0
    };
  }
  return { valid: true, heightPx: bodyH, slices };
}

/**
 * Compare candidate assembled character silhouette against approved turnaround plate cleanly.
 */
export function compareSilhouetteToReference(referenceRgba, candidateRgba, {
  maxDeviationRatio = 0.06,
  candidateBgColor = null,
  fractions = [0.05, 0.2, 0.45, 0.65, 0.74, 0.9]
} = {}) {
  const ref = measureSilhouetteProfile(referenceRgba, fractions, null);
  const cand = measureSilhouetteProfile(candidateRgba, fractions, candidateBgColor);
  if (!ref.valid || !cand.valid) {
    return { comparable: false, passed: false, maxDelta: 1, deltas: {} };
  }
  const deltas = {};
  let maxDelta = 0;
  for (const f of fractions) {
    const key = String(f);
    const d = Math.abs((cand.slices[key]?.widthRatio ?? 0) - (ref.slices[key]?.widthRatio ?? 0));
    deltas[key] = Number(d.toFixed(4));
    if (d > maxDelta) maxDelta = d;
  }
  return {
    comparable: true,
    passed: maxDelta <= maxDeviationRatio,
    maxDeviationRatio,
    maxDelta: Number(maxDelta.toFixed(4)),
    deltas
  };
}

/**
 * Evaluate full Art Contract readiness on a character metadata manifest + loaded RGBA parts.
 */
export function auditCharacterArtContract(characterDoc, rgbaPartsMap, {
  referenceRgba = null,
  reconstructedRgba = null,
  reconstructedBgColor = [22, 28, 42],
  minPaddingPx = 2
} = {}) {
  if (!characterDoc || typeof characterDoc !== 'object') {
    throw new ValidationError('auditCharacterArtContract requires a character document');
  }

  const issues = [];
  const paddingChecks = {};
  const jointRingChecks = {};

  for (const [partId, meta] of Object.entries(characterDoc.parts || {})) {
    const img = rgbaPartsMap.get(partId);
    if (!img) {
      issues.push({ partId, severity: 'error', code: 'MISSING_RGBA', message: `Part "${partId}" RGBA missing for art contract inspection` });
      continue;
    }
    const padRes = inspectBorderPadding(img, { minPaddingPx });
    paddingChecks[partId] = padRes;
    if (!padRes.passed) {
      issues.push({
        partId,
        severity: 'warning',
        code: 'INSUFFICIENT_BORDER_PADDING',
        message: `Part "${partId}" minimum transparent margin ${padRes.minMargin}px < ${minPaddingPx}px (may clip triangle seam bleed)`
      });
    }

    if (meta.deformType === 'mesh_lbs' || meta.deformType === 'mesh_dqs') {
      const ring = detectInternalJointInkRings(img);
      jointRingChecks[partId] = ring;
      if (ring.hasSuspectedJointRing) {
        issues.push({
          partId,
          severity: 'error',
          code: 'BAKED_JOINT_INK_RING',
          message: `Mesh-deformable part "${partId}" contains ${ring.spanningInkRows} interior horizontal ink ring row(s)`
        });
      }
    }
  }

  let silhouetteCheck = null;
  if (referenceRgba && reconstructedRgba) {
    silhouetteCheck = compareSilhouetteToReference(referenceRgba, reconstructedRgba, {
      candidateBgColor: reconstructedBgColor
    });
    if (silhouetteCheck.comparable && !silhouetteCheck.passed) {
      issues.push({
        severity: 'warning',
        code: 'SILHOUETTE_DEVIATION',
        message: `Assembled silhouette max width deviation ${silhouetteCheck.maxDelta} exceeds ${silhouetteCheck.maxDeviationRatio}`
      });
    }
  }

  const errors = issues.filter(i => i.severity === 'error');
  const warnings = issues.filter(i => i.severity === 'warning');

  return {
    schema: 'art_contract_report/v1',
    character_id: characterDoc.character_id,
    contractPassed: errors.length === 0,
    errorCount: errors.length,
    warningCount: warnings.length,
    paddingChecks,
    jointRingChecks,
    silhouetteCheck,
    issues
  };
}
