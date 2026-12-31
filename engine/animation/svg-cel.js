import { AssetError, ValidationError } from '../core/errors.js';

export const SVG_CEL_ID_RE = /^[a-zA-Z0-9_.:-]{1,128}$/;

export function validateCelId(celId, label = 'celId') {
  if (typeof celId !== 'string' || !SVG_CEL_ID_RE.test(celId)) {
    throw new ValidationError(`${label} "${celId}" is invalid; expected [a-zA-Z0-9_.:-]{1,128}`);
  }
  return celId;
}

/**
 * Strictly sanitize inline or file-loaded SVG markup for cel group switching.
 * Rejects <script>, <foreignObject>, <!DOCTYPE>/<!ENTITY>, inline on*= handlers,
 * javascript:/data:text/html URIs, and external network href/src/url() references.
 */
export function sanitizeSvgCelMarkup(rawSvg) {
  if (typeof rawSvg !== 'string' || rawSvg.trim().length === 0) {
    throw new AssetError('INVALID_SVG_CEL', 'SVG cel markup must be a non-empty string');
  }
  const trimmed = rawSvg.trim();
  const hasOpen = /<svg\b/i.test(trimmed);
  const hasClose = /<\/svg\s*>/i.test(trimmed);
  if (!hasOpen || !hasClose) {
    throw new AssetError('INVALID_SVG_CEL', 'SVG cel markup must contain balanced <svg>...</svg> root tags');
  }

  // Strip safe SVG XML namespace declarations before external URL scanning
  const strippedXmlns = trimmed.replace(/\bxmlns(?::[a-zA-Z0-9_-]+)?\s*=\s*["']http:\/\/www\.w3\.org\/[^"']*["']/gi, '');

  const forbiddenPatterns = [
    { re: /<!(?:DOCTYPE|ENTITY)\b/i, reason: 'DOCTYPE/ENTITY declarations are forbidden in SVG cel markup' },
    { re: /<script\b/i, reason: '<script> elements are forbidden in SVG cel markup' },
    { re: /<foreignObject\b/i, reason: '<foreignObject> elements are forbidden in SVG cel markup' },
    { re: /<(?:iframe|object|embed)\b/i, reason: 'Embedded active elements are forbidden in SVG cel markup' },
    { re: /\son[a-z]+\s*=/i, reason: 'Inline event handler attributes (on*) are forbidden in SVG cel markup' },
    { re: /\b(?:javascript|vbscript)\s*:/i, reason: 'Script URIs are forbidden in SVG cel markup' },
    { re: /data\s*:\s*text\/html/i, reason: 'data:text/html URIs are forbidden in SVG cel markup' },
    { re: /(?:href|xlink:href|src)\s*=\s*["']\s*(?:https?:|\/\/)/i, reason: 'External network URLs in SVG attributes are forbidden' },
    { re: /url\(\s*["']?\s*(?:https?:|\/\/)/i, reason: 'External network URLs inside SVG url() are forbidden' }
  ];

  for (const rule of forbiddenPatterns) {
    if (rule.re.test(strippedXmlns)) {
      throw new AssetError('UNSAFE_SVG_CEL', rule.reason);
    }
  }

  const celIds = [];
  const seen = new Set();
  const celAttrRe = /\bdata-cel-id\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = celAttrRe.exec(trimmed)) !== null) {
    const id = match[1] ?? match[2] ?? '';
    validateCelId(id, 'data-cel-id');
    if (!seen.has(id)) {
      seen.add(id);
      celIds.push(id);
    }
  }

  return {
    sanitizedSvg: trimmed,
    celIds
  };
}

/**
 * Deterministic string-level cel group switcher (safe for Canvas2D Image/data-URL rasterization & tests).
 * Sets display:inline on matching data-cel-id group(s) and display:none on all other cel groups.
 */
export function renderSvgMarkupForCel(rawSvg, activeCelId, { allowMissing = false } = {}) {
  validateCelId(activeCelId, 'activeCelId');
  const { sanitizedSvg, celIds } = sanitizeSvgCelMarkup(rawSvg);
  if (!allowMissing && !celIds.includes(activeCelId)) {
    throw new AssetError('MISSING_SVG_CEL', `Requested SVG cel group "${activeCelId}" not found; available: [${celIds.join(', ')}]`, {
      activeCelId,
      available: celIds
    });
  }

  const updated = sanitizedSvg.replace(/<g\b([^>]*\bdata-cel-id\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*)>/gi, (full, attrs, d1, d2) => {
    const gid = d1 ?? d2 ?? '';
    const isMatch = gid === activeCelId;
    let cleaned = attrs
      .replace(/\s*\bdata-cel-active\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .replace(/\s*\bdisplay\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .replace(/\s*\bvisibility\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
    return `<g${cleaned} data-cel-active="${isMatch ? 'true' : 'false'}" display="${isMatch ? 'inline' : 'none'}" visibility="${isMatch ? 'visible' : 'hidden'}">`;
  });

  return updated;
}

/**
 * Toggle exclusive cel group visibility directly inside a live DOM SVG element.
 * Ensures only the target [data-cel-id] group is visible, preventing stale overlap or blank frames.
 */
export function switchDomSvgCelGroup(svgOrContainer, activeCelId, { allowMissing = false } = {}) {
  validateCelId(activeCelId, 'activeCelId');
  if (!svgOrContainer || typeof svgOrContainer.querySelectorAll !== 'function') {
    throw new ValidationError('switchDomSvgCelGroup requires a DOM Element container');
  }
  const groups = [...svgOrContainer.querySelectorAll('[data-cel-id]')];
  let matched = 0;
  let hidden = 0;

  for (const grp of groups) {
    const gid = grp.getAttribute('data-cel-id');
    validateCelId(gid, 'data-cel-id');
    const isMatch = gid === activeCelId;
    if (isMatch) {
      matched++;
      grp.style.display = 'inline';
      grp.style.visibility = 'visible';
      grp.setAttribute('display', 'inline');
      grp.setAttribute('visibility', 'visible');
      grp.setAttribute('aria-hidden', 'false');
      grp.setAttribute('data-cel-active', 'true');
    } else {
      hidden++;
      grp.style.display = 'none';
      grp.style.visibility = 'hidden';
      grp.setAttribute('display', 'none');
      grp.setAttribute('visibility', 'hidden');
      grp.setAttribute('aria-hidden', 'true');
      grp.setAttribute('data-cel-active', 'false');
    }
  }

  if (!allowMissing && matched === 0) {
    throw new AssetError('MISSING_SVG_CEL', `SVG DOM contains no group matching data-cel-id="${activeCelId}"`, {
      activeCelId,
      available: groups.map(g => g.getAttribute('data-cel-id'))
    });
  }

  return { activeCelId, visibleCount: matched, hiddenCount: hidden };
}
