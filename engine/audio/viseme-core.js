import { ValidationError } from '../core/errors.js';
import { deepFreeze } from '../core/freeze.js';

export const CANONICAL_VISEMES = Object.freeze(['X', 'M', 'A', 'I', 'U', 'E', 'O', 'FV', 'TH_L']);
const VALID_VISEME_SET = new Set(CANONICAL_VISEMES);

export const SUPPORTED_LIPSYNC_LANGUAGES = Object.freeze(['ar', 'en', 'ja', 'auto']);

export const RHUBARB_TO_CANONICAL = Object.freeze({
  A: 'M',     // Rhubarb closed lips (P, B, M)
  B: 'TH_L',  // Rhubarb slightly open / clenched consonants
  C: 'E',     // Rhubarb EH / AE open vowel
  D: 'A',     // Rhubarb wide open AA
  E: 'O',     // Rhubarb rounded AO / ER
  F: 'U',     // Rhubarb puckered UW / OW / W
  G: 'FV',    // Rhubarb upper teeth on lower lip F / V
  H: 'TH_L',  // Rhubarb raised tongue L
  X: 'X'      // Rhubarb idle / silence
});

const ARPABET_TO_CANONICAL = Object.freeze({
  AA: 'A', AE: 'A', AH: 'A', AY: 'A', AW: 'O',
  AO: 'O', OW: 'O', OY: 'O',
  EH: 'E', EY: 'E', ER: 'E',
  IH: 'I', IY: 'I', Y: 'I',
  UH: 'U', UW: 'U', W: 'U',
  M: 'M', B: 'M', P: 'M',
  F: 'FV', V: 'FV',
  L: 'TH_L', TH: 'TH_L', DH: 'TH_L', T: 'TH_L', D: 'TH_L', N: 'TH_L',
  S: 'TH_L', Z: 'TH_L', SH: 'TH_L', ZH: 'TH_L', CH: 'TH_L', JH: 'TH_L', R: 'TH_L',
  K: 'E', G: 'E', NG: 'E', HH: 'A', SIL: 'X', SP: 'X', PAU: 'X'
});

const JA_KANA_VOWEL_TO_VISEME = Object.freeze({
  'あ': 'A', 'ア': 'A', 'ぁ': 'A', 'ァ': 'A', 'か': 'A', 'カ': 'A', 'が': 'A', 'ガ': 'A',
  'さ': 'A', 'サ': 'A', 'ざ': 'A', 'ザ': 'A', 'た': 'A', 'タ': 'A', 'だ': 'A', 'ダ': 'A',
  'な': 'A', 'ナ': 'A', 'は': 'A', 'ハ': 'A', 'ば': 'A', 'バ': 'A', 'ぱ': 'A', 'パ': 'A',
  'ま': 'A', 'マ': 'A', 'や': 'A', 'ヤ': 'A', 'ゃ': 'A', 'ャ': 'A', 'ら': 'A', 'ラ': 'A', 'わ': 'A', 'ワ': 'A',
  'い': 'I', 'イ': 'I', 'ぃ': 'I', 'ィ': 'I', 'き': 'I', 'キ': 'I', 'ぎ': 'I', 'ギ': 'I',
  'し': 'I', 'シ': 'I', 'じ': 'I', 'ジ': 'I', 'ち': 'I', 'チ': 'I', 'ぢ': 'I', 'ヂ': 'I',
  'に': 'I', 'ニ': 'I', 'ひ': 'I', 'ヒ': 'I', 'び': 'I', 'ビ': 'I', 'ぴ': 'I', 'ピ': 'I',
  'み': 'I', 'ミ': 'I', 'り': 'I', 'リ': 'I', 'ゐ': 'I', 'ヰ': 'I',
  'う': 'U', 'ウ': 'U', 'ぅ': 'U', 'ゥ': 'U', 'く': 'U', 'ク': 'U', 'ぐ': 'U', 'グ': 'U',
  'す': 'U', 'ス': 'U', 'ず': 'U', 'ズ': 'U', 'つ': 'U', 'ツ': 'U', 'づ': 'U', 'ヅ': 'U',
  'ぬ': 'U', 'ヌ': 'U', 'ふ': 'U', 'フ': 'U', 'ぶ': 'U', 'ブ': 'U', 'ぷ': 'U', 'プ': 'U',
  'む': 'U', 'ム': 'U', 'ゆ': 'U', 'ユ': 'U', 'ゅ': 'U', 'ュ': 'U', 'る': 'U', 'ル': 'U', 'を': 'O', 'ヲ': 'O',
  'え': 'E', 'エ': 'E', 'ぇ': 'E', 'ェ': 'E', 'け': 'E', 'ケ': 'E', 'げ': 'E', 'ゲ': 'E',
  'せ': 'E', 'セ': 'E', 'ぜ': 'E', 'ゼ': 'E', 'て': 'E', 'テ': 'E', 'で': 'E', 'デ': 'E',
  'ね': 'E', 'ネ': 'E', 'へ': 'E', 'ヘ': 'E', 'べ': 'E', 'ベ': 'E', 'ぺ': 'E', 'ペ': 'E',
  'め': 'E', 'メ': 'E', 'れ': 'E', 'レ': 'E',
  'お': 'O', 'オ': 'O', 'ぉ': 'O', 'ォ': 'O', 'こ': 'O', 'コ': 'O', 'ご': 'O', 'ゴ': 'O',
  'そ': 'O', 'ソ': 'O', 'ぞ': 'O', 'ゾ': 'O', 'と': 'O', 'ト': 'O', 'ど': 'O', 'ド': 'O',
  'の': 'O', 'ノ': 'O', 'ほ': 'O', 'ホ': 'O', 'ぼ': 'O', 'ボ': 'O', 'ぽ': 'O', 'ポ': 'O',
  'も': 'O', 'モ': 'O', 'よ': 'O', 'ヨ': 'O', 'ょ': 'O', 'ョ': 'O', 'ろ': 'O', 'ロ': 'O',
  'ん': 'M', 'ン': 'M', 'っ': 'X', 'ッ': 'X', 'ー': 'HOLD'
});

const JA_ONSET_M_CHARS = new Set(['ま', 'み', 'む', 'め', 'も', 'ば', 'び', 'ぶ', 'べ', 'ぼ', 'ぱ', 'ぴ', 'ぷ', 'ぺ', 'ぽ',
  'マ', 'ミ', 'ム', 'メ', 'モ', 'バ', 'ビ', 'ブ', 'ベ', 'ボ', 'パ', 'ピ', 'プ', 'ペ', 'ポ']);
const JA_ONSET_THL_CHARS = new Set(['た', 'ち', 'つ', 'て', 'と', 'だ', 'ぢ', 'づ', 'で', 'ど', 'な', 'に', 'ぬ', 'ね', 'の',
  'ら', 'り', 'る', 'れ', 'ろ', 'さ', 'し', 'す', 'せ', 'そ', 'ざ', 'じ', 'ず', 'ぜ', 'ぞ',
  'タ', 'チ', 'ツ', 'テ', 'ト', 'ダ', 'ヂ', 'ヅ', 'デ', 'ド', 'ナ', 'ニ', 'ヌ', 'ネ', 'ノ',
  'ラ', 'リ', 'ル', 'レ', 'ロ', 'サ', 'シ', 'ス', 'セ', 'ソ', 'ザ', 'ジ', 'ズ', 'ゼ', 'ゾ']);
const JA_ONSET_FV_CHARS = new Set(['ふ', 'フ']);

export function normalizeViseme(symbol) {
  if (!symbol || typeof symbol !== 'string') return 'X';
  const upper = symbol.trim().toUpperCase().replace(/[0-2]$/, '');
  if (VALID_VISEME_SET.has(upper)) return upper;
  if (RHUBARB_TO_CANONICAL[upper]) return RHUBARB_TO_CANONICAL[upper];
  if (ARPABET_TO_CANONICAL[upper]) return ARPABET_TO_CANONICAL[upper];
  return 'A';
}

function detectLanguage(text) {
  if (!text || typeof text !== 'string') return 'en';
  if (/[\u0600-\u06FF]/.test(text)) return 'ar';
  if (/[\u3040-\u30FF\u4E00-\u9FAF]/.test(text)) return 'ja';
  return 'en';
}

function tokenizeJapaneseText(text) {
  const phonemes = [];
  const clean = text.trim();
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (/\s|[、。！？,.!?]/.test(ch)) {
      phonemes.push({ phoneme: 'SIL', viseme: 'X', weight: 0.6, token: ch });
      continue;
    }
    const vowelVis = JA_KANA_VOWEL_TO_VISEME[ch];
    if (vowelVis) {
      if (vowelVis === 'HOLD') {
        const prevVis = phonemes.length > 0 ? phonemes[phonemes.length - 1].viseme : 'X';
        phonemes.push({ phoneme: 'LONG', viseme: prevVis, weight: 0.9, token: ch });
        continue;
      }
      if (JA_ONSET_M_CHARS.has(ch)) {
        phonemes.push({ phoneme: 'M', viseme: 'M', weight: 0.45, token: ch });
        phonemes.push({ phoneme: vowelVis, viseme: vowelVis, weight: 0.85, token: ch });
      } else if (JA_ONSET_FV_CHARS.has(ch)) {
        phonemes.push({ phoneme: 'F', viseme: 'FV', weight: 0.45, token: ch });
        phonemes.push({ phoneme: vowelVis, viseme: vowelVis, weight: 0.85, token: ch });
      } else if (JA_ONSET_THL_CHARS.has(ch)) {
        phonemes.push({ phoneme: 'T', viseme: 'TH_L', weight: 0.4, token: ch });
        phonemes.push({ phoneme: vowelVis, viseme: vowelVis, weight: 0.85, token: ch });
      } else {
        phonemes.push({ phoneme: vowelVis, viseme: vowelVis, weight: 1.0, token: ch });
      }
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      const lc = ch.toLowerCase();
      if (lc === 'a') phonemes.push({ phoneme: 'AA', viseme: 'A', weight: 1.0, token: ch });
      else if (lc === 'i') phonemes.push({ phoneme: 'IY', viseme: 'I', weight: 1.0, token: ch });
      else if (lc === 'u') phonemes.push({ phoneme: 'UW', viseme: 'U', weight: 1.0, token: ch });
      else if (lc === 'e') phonemes.push({ phoneme: 'EH', viseme: 'E', weight: 1.0, token: ch });
      else if (lc === 'o') phonemes.push({ phoneme: 'OW', viseme: 'O', weight: 1.0, token: ch });
      else if (lc === 'm' || lc === 'b' || lc === 'p') phonemes.push({ phoneme: lc.toUpperCase(), viseme: 'M', weight: 0.5, token: ch });
      else if (lc === 'f' || lc === 'v') phonemes.push({ phoneme: lc.toUpperCase(), viseme: 'FV', weight: 0.5, token: ch });
      else phonemes.push({ phoneme: lc.toUpperCase(), viseme: 'TH_L', weight: 0.45, token: ch });
    } else {
      phonemes.push({ phoneme: 'MORA', viseme: i % 2 === 0 ? 'A' : 'O', weight: 1.1, token: ch });
    }
  }
  return phonemes;
}

function tokenizeArabicText(text) {
  const phonemes = [];
  const clean = text.trim();
  const M_CHARS = new Set(['ب', 'م']);
  const FV_CHARS = new Set(['ف']);
  const A_VOWELS = new Set(['ا', 'أ', 'إ', 'آ', 'ى', 'ع', 'ح', 'ه', 'ء', '\u064E', '\u064B']);
  const I_VOWELS = new Set(['ي', 'ئ', '\u0650', '\u064D']);
  const U_VOWELS = new Set(['و', 'ؤ', '\u064F', '\u064C']);
  const THL_CHARS = new Set(['ت', 'ث', 'د', 'ذ', 'ر', 'ز', 'س', 'ش', 'ص', 'ض', 'ط', 'ظ', 'ل', 'ن', 'ة']);
  const THROAT_E = new Set(['ج', 'خ', 'غ', 'ق', 'ك']);

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (/\s|[،.؟!؛]/.test(ch)) {
      phonemes.push({ phoneme: 'SIL', viseme: 'X', weight: 0.65, token: ch });
    } else if (ch === '\u0652') {
      if (phonemes.length > 0) phonemes[phonemes.length - 1].weight *= 0.85;
    } else if (ch === '\u0651') {
      if (phonemes.length > 0) phonemes[phonemes.length - 1].weight += 0.55;
    } else if (M_CHARS.has(ch)) {
      phonemes.push({ phoneme: ch, viseme: 'M', weight: 0.6, token: ch });
    } else if (FV_CHARS.has(ch)) {
      phonemes.push({ phoneme: ch, viseme: 'FV', weight: 0.6, token: ch });
    } else if (A_VOWELS.has(ch)) {
      phonemes.push({ phoneme: ch, viseme: 'A', weight: 1.0, token: ch });
    } else if (I_VOWELS.has(ch)) {
      phonemes.push({ phoneme: ch, viseme: 'I', weight: 0.95, token: ch });
    } else if (U_VOWELS.has(ch)) {
      phonemes.push({ phoneme: ch, viseme: 'U', weight: 0.95, token: ch });
    } else if (THL_CHARS.has(ch)) {
      phonemes.push({ phoneme: ch, viseme: 'TH_L', weight: 0.55, token: ch });
    } else if (THROAT_E.has(ch)) {
      phonemes.push({ phoneme: ch, viseme: 'E', weight: 0.65, token: ch });
    }
  }
  return phonemes;
}

function tokenizeEnglishText(text) {
  const phonemes = [];
  const words = text.trim().split(/(\s+|[,.!?]+)/);
  for (const w of words) {
    if (!w) continue;
    if (/^\s+$|^[,.!?]+$/.test(w)) {
      phonemes.push({ phoneme: 'SIL', viseme: 'X', weight: /[,.!?]/.test(w) ? 1.1 : 0.45, token: w });
      continue;
    }
    const lower = w.toLowerCase().replace(/[^a-z]/g, '');
    let i = 0;
    while (i < lower.length) {
      const two = lower.slice(i, i + 2);
      if (two === 'th' || two === 'sh' || two === 'ch') {
        phonemes.push({ phoneme: two.toUpperCase(), viseme: 'TH_L', weight: 0.65, token: w });
        i += 2;
      } else if (two === 'oo' || two === 'ou' || two === 'ow') {
        phonemes.push({ phoneme: 'UW', viseme: two === 'ow' ? 'O' : 'U', weight: 1.0, token: w });
        i += 2;
      } else if (two === 'ee' || two === 'ea' || two === 'ie') {
        phonemes.push({ phoneme: 'IY', viseme: 'I', weight: 1.0, token: w });
        i += 2;
      } else if (two === 'ph') {
        phonemes.push({ phoneme: 'F', viseme: 'FV', weight: 0.65, token: w });
        i += 2;
      } else {
        const c = lower[i];
        if (c === 'm' || c === 'b' || c === 'p') phonemes.push({ phoneme: c.toUpperCase(), viseme: 'M', weight: 0.6, token: w });
        else if (c === 'f' || c === 'v') phonemes.push({ phoneme: c.toUpperCase(), viseme: 'FV', weight: 0.6, token: w });
        else if (c === 'a') phonemes.push({ phoneme: 'AA', viseme: 'A', weight: 1.0, token: w });
        else if (c === 'e') {
          if (i === lower.length - 1 && lower.length > 2) { i++; continue; }
          phonemes.push({ phoneme: 'EH', viseme: 'E', weight: 0.9, token: w });
        }
        else if (c === 'i' || c === 'y') phonemes.push({ phoneme: 'IH', viseme: 'I', weight: 0.9, token: w });
        else if (c === 'o') phonemes.push({ phoneme: 'OW', viseme: 'O', weight: 1.0, token: w });
        else if (c === 'u' || c === 'w') phonemes.push({ phoneme: 'UW', viseme: c === 'w' ? 'U' : 'A', weight: 0.85, token: w });
        else if ('tdnlrsz'.includes(c)) phonemes.push({ phoneme: c.toUpperCase(), viseme: 'TH_L', weight: 0.55, token: w });
        else if ('kgcjqx'.includes(c)) phonemes.push({ phoneme: c.toUpperCase(), viseme: 'E', weight: 0.55, token: w });
        i += 1;
      }
    }
  }
  return phonemes;
}

export function textToPhonemeVisemes(text, language = 'auto') {
  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new ValidationError('textToPhonemeVisemes requires a non-empty dialogue string');
  }
  const lang = language === 'auto' ? detectLanguage(text) : language;
  if (!['ar', 'en', 'ja'].includes(lang)) {
    throw new ValidationError(`Unsupported lipsync language "${language}"`);
  }
  let seq;
  if (lang === 'ar') seq = tokenizeArabicText(text);
  else if (lang === 'ja') seq = tokenizeJapaneseText(text);
  else seq = tokenizeEnglishText(text);
  if (seq.length === 0) {
    seq = [{ phoneme: 'SIL', viseme: 'X', weight: 1, token: '' }];
  }
  return { language: lang, sequence: seq };
}

function coalesceAdjacentVisemeEvents(list) {
  if (list.length === 0) return [];
  const merged = [{ ...list[0] }];
  for (let i = 1; i < list.length; i++) {
    const last = merged[merged.length - 1];
    const cur = list[i];
    if (cur.startFrame === last.endFrame && cur.viseme === last.viseme && Boolean(cur.locked) === Boolean(last.locked)) {
      last.endFrame = cur.endFrame;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

export function smoothVisemeEvents(rawEvents, { minHoldFrames = 2, preserveLocked = true } = {}) {
  if (!Array.isArray(rawEvents)) {
    throw new ValidationError('smoothVisemeEvents expects an array of viseme events');
  }
  if (!Number.isInteger(minHoldFrames) || minHoldFrames < 1) {
    throw new ValidationError(`minHoldFrames must be integer >= 1, got ${minHoldFrames}`);
  }
  const sorted = rawEvents
    .filter(e => e && Number.isInteger(e.startFrame) && Number.isInteger(e.endFrame) && e.endFrame > e.startFrame)
    .map(e => ({
      startFrame: e.startFrame,
      endFrame: e.endFrame,
      viseme: normalizeViseme(e.viseme),
      word: e.word ?? null,
      phoneme: e.phoneme ?? null,
      locked: Boolean(e.locked)
    }))
    .sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame);

  if (sorted.length === 0) return [];

  let current = coalesceAdjacentVisemeEvents(sorted);
  if (minHoldFrames <= 1) return current;

  let safety = current.length + 2;
  while (safety-- > 0 && current.length > 1) {
    let targetIdx = -1;
    let shortestDur = minHoldFrames;
    for (let i = 0; i < current.length; i++) {
      const ev = current[i];
      if (preserveLocked && ev.locked) continue;
      const dur = ev.endFrame - ev.startFrame;
      if (dur < shortestDur) {
        shortestDur = dur;
        targetIdx = i;
      }
    }
    if (targetIdx < 0) break;

    const cur = current[targetIdx];
    const prev = targetIdx > 0 ? current[targetIdx - 1] : null;
    const next = targetIdx + 1 < current.length ? current[targetIdx + 1] : null;
    const canPrev = Boolean(prev && prev.endFrame === cur.startFrame && !(preserveLocked && prev.locked));
    const canNext = Boolean(next && next.startFrame === cur.endFrame && !(preserveLocked && next.locked));
    if (!canPrev && !canNext) break;

    const usePrev = canPrev && (!canNext || (prev.endFrame - prev.startFrame) >= (next.endFrame - next.startFrame));
    if (usePrev) prev.endFrame = cur.endFrame;
    else next.startFrame = cur.startFrame;
    current.splice(targetIdx, 1);
    current = coalesceAdjacentVisemeEvents(current);
  }

  return current;
}

export function generateVisemeTrackFromText({
  text,
  language = 'auto',
  trackId = 'lipsync_main',
  characterId = null,
  startFrame = null,
  durationFrames = null,
  startSec = 0,
  durationSec = null,
  fps = 24,
  minHoldFrames = 2
} = {}) {
  const { language: resolvedLang, sequence } = textToPhonemeVisemes(text, language);
  const f0 = startFrame !== null ? startFrame : Math.max(0, Math.round(startSec * fps));
  const totalFrames = durationFrames !== null
    ? durationFrames
    : Math.max(sequence.length * minHoldFrames, Math.round((durationSec ?? (sequence.length * 0.1)) * fps));

  if (!Number.isInteger(f0) || f0 < 0 || !Number.isInteger(totalFrames) || totalFrames <= 0) {
    throw new ValidationError(`Invalid startFrame (${f0}) or durationFrames (${totalFrames}) for viseme track`);
  }

  const totalWeight = sequence.reduce((s, p) => s + (p.weight || 1), 0) || 1;
  const rawEvents = [];
  let cursor = f0;
  let accumWeight = 0;

  for (let i = 0; i < sequence.length; i++) {
    accumWeight += sequence[i].weight || 1;
    const targetEnd = i === sequence.length - 1
      ? (f0 + totalFrames)
      : Math.min(f0 + totalFrames, f0 + Math.round((accumWeight / totalWeight) * totalFrames));
    const endFrame = Math.max(cursor + 1, targetEnd);
    if (cursor < f0 + totalFrames) {
      rawEvents.push({
        startFrame: cursor,
        endFrame: Math.min(endFrame, f0 + totalFrames),
        viseme: sequence[i].viseme,
        phoneme: sequence[i].phoneme,
        word: sequence[i].token || null,
        locked: false
      });
      cursor = Math.min(endFrame, f0 + totalFrames);
    }
  }

  const events = smoothVisemeEvents(rawEvents, { minHoldFrames, preserveLocked: true });
  return deepFreeze({
    schema: 'viseme_track/v1',
    schemaVersion: 1,
    trackId,
    characterId,
    language: resolvedLang,
    sourceType: 'text_rule',
    fps,
    minHoldFrames,
    startFrame: f0,
    endFrame: f0 + totalFrames,
    events
  });
}

export function importForcedAlignment(payload, {
  trackId = 'lipsync_aligned',
  characterId = null,
  language = 'en',
  fps = 24,
  startFrame = 0,
  minHoldFrames = 2
} = {}) {
  if (!payload || typeof payload !== 'object') {
    throw new ValidationError('importForcedAlignment requires a JSON object payload');
  }
  const rawEvents = [];

  if (Array.isArray(payload.mouthCues)) {
    for (const cue of payload.mouthCues) {
      const s = startFrame + Math.round((cue.start ?? 0) * fps);
      const e = Math.max(s + 1, startFrame + Math.round((cue.end ?? 0) * fps));
      const rawKey = String(cue.value || 'X').trim().toUpperCase();
      const mappedViseme = RHUBARB_TO_CANONICAL[rawKey] || normalizeViseme(rawKey);
      rawEvents.push({
        startFrame: Math.max(0, s),
        endFrame: Math.max(1, e),
        viseme: mappedViseme,
        phoneme: String(cue.value || 'X'),
        word: null,
        locked: false
      });
    }
  } else if (Array.isArray(payload.phones) || payload.tiers?.phones?.entries) {
    const entries = payload.phones || payload.tiers.phones.entries;
    for (const p of entries) {
      const [startSec, endSec, label] = Array.isArray(p) ? p : [p.start, p.end, p.label ?? p.phone ?? p.value];
      const s = startFrame + Math.round((startSec ?? 0) * fps);
      const e = Math.max(s + 1, startFrame + Math.round((endSec ?? 0) * fps));
      rawEvents.push({
        startFrame: Math.max(0, s),
        endFrame: e,
        viseme: normalizeViseme(label),
        phoneme: String(label || 'SIL'),
        word: p.word ?? null,
        locked: false
      });
    }
  } else if (Array.isArray(payload.segments)) {
    for (const seg of payload.segments) {
      const words = Array.isArray(seg.words) && seg.words.length > 0
        ? seg.words
        : [{ word: seg.text || '', start: seg.start, end: seg.end }];
      for (const w of words) {
        const wStartF = startFrame + Math.round((w.start ?? 0) * fps);
        const wEndF = Math.max(wStartF + 1, startFrame + Math.round((w.end ?? 0) * fps));
        const sub = generateVisemeTrackFromText({
          text: String(w.word || ''),
          language,
          startFrame: wStartF,
          durationFrames: Math.max(1, wEndF - wStartF),
          fps,
          minHoldFrames: 1
        });
        rawEvents.push(...sub.events);
      }
    }
  } else {
    throw new ValidationError('Unrecognized forced-alignment payload format (expected Rhubarb mouthCues, MFA phones, or WhisperX segments)');
  }

  const events = smoothVisemeEvents(rawEvents, { minHoldFrames, preserveLocked: true });
  return deepFreeze({
    schema: 'viseme_track/v1',
    schemaVersion: 1,
    trackId,
    characterId,
    language,
    sourceType: 'forced_aligner',
    fps,
    minHoldFrames,
    startFrame: events.length > 0 ? events[0].startFrame : startFrame,
    endFrame: events.length > 0 ? events[events.length - 1].endFrame : startFrame,
    events
  });
}

export function applyManualVisemeEdits(track, edits = []) {
  if (!track || !Array.isArray(track.events)) {
    throw new ValidationError('applyManualVisemeEdits requires a valid viseme track with events[]');
  }
  if (!Array.isArray(edits) || edits.length === 0) return track;

  let current = track.events.map(e => ({ ...e }));

  for (const ed of edits) {
    if (!Number.isInteger(ed.startFrame) || !Number.isInteger(ed.endFrame) || ed.endFrame <= ed.startFrame || ed.startFrame < 0) {
      throw new ValidationError(`Invalid viseme manual edit range [${ed.startFrame}, ${ed.endFrame})`);
    }
    const viseme = normalizeViseme(ed.viseme);
    const locked = ed.locked !== undefined ? Boolean(ed.locked) : true;
    const next = [];

    for (const ev of current) {
      if (ev.endFrame <= ed.startFrame || ev.startFrame >= ed.endFrame) {
        next.push(ev);
      } else {
        if (ev.startFrame < ed.startFrame) next.push({ ...ev, endFrame: ed.startFrame });
        if (ev.endFrame > ed.endFrame) next.push({ ...ev, startFrame: ed.endFrame });
      }
    }
    next.push({
      startFrame: ed.startFrame,
      endFrame: ed.endFrame,
      viseme,
      phoneme: ed.phoneme ?? (viseme === 'X' ? 'SIL' : viseme),
      word: ed.word ?? null,
      locked
    });
    current = smoothVisemeEvents(next, { minHoldFrames: 1, preserveLocked: true });
  }

  return deepFreeze({
    ...track,
    sourceType: track.sourceType === 'forced_aligner' ? 'forced_aligner' : 'manual',
    events: current
  });
}

export function evaluateVisemeAtFrame(track, frameIndex) {
  const safeFrame = Number.isInteger(frameIndex) && frameIndex >= 0 ? frameIndex : 0;
  const events = track?.events || [];
  let lo = 0;
  let hi = events.length - 1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const ev = events[mid];
    if (safeFrame < ev.startFrame) hi = mid - 1;
    else if (safeFrame >= ev.endFrame) lo = mid + 1;
    else {
      return {
        frameIndex: safeFrame,
        viseme: ev.viseme,
        locked: Boolean(ev.locked),
        phoneme: ev.phoneme ?? null,
        word: ev.word ?? null,
        eventIndex: mid,
        sourceType: track.sourceType || 'manual'
      };
    }
  }
  return {
    frameIndex: safeFrame,
    viseme: 'X',
    locked: false,
    phoneme: null,
    word: null,
    eventIndex: -1,
    sourceType: track?.sourceType || 'manual'
  };
}

function formatSrtTimestamp(sec) {
  const msTotal = Math.max(0, Math.round(sec * 1000));
  const hrs = Math.floor(msTotal / 3600000);
  const mins = Math.floor((msTotal % 3600000) / 60000);
  const secs = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function generateSrtSubtitles(cues, fps = 24) {
  if (!Array.isArray(cues)) {
    throw new ValidationError('generateSrtSubtitles requires an array of cues');
  }
  return cues.map((c, idx) => {
    const startSec = c.startSec ?? ((c.startFrame ?? 0) / fps);
    const endSec = c.endSec ?? ((c.endFrame ?? (c.startFrame ?? 0) + fps) / fps);
    const speakerPrefix = c.speaker ? `${c.speaker}: ` : '';
    return `${idx + 1}\n${formatSrtTimestamp(startSec)} --> ${formatSrtTimestamp(endSec)}\n${speakerPrefix}${String(c.text || '').trim()}\n`;
  }).join('\n');
}

export function parseSrtSubtitles(srtText) {
  const blocks = String(srtText || '').trim().split(/\r?\n\r?\n+/);
  const toSec = (ts) => {
    const m = ts.match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/);
    if (!m) return 0;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };
  const out = [];
  for (const b of blocks) {
    const lines = b.split(/\r?\n/);
    if (lines.length < 3) continue;
    const times = lines[1].split('-->').map(s => s.trim());
    if (times.length !== 2) continue;
    out.push({
      index: Number(lines[0]),
      startSec: toSec(times[0]),
      endSec: toSec(times[1]),
      text: lines.slice(2).join('\n')
    });
  }
  return out;
}
