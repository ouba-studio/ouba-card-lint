import { estimateTokens, unwrapCardData } from './tokens.mjs';

/**
 * Detect whether a text block uses W++ or PList/Ali:Chat bracket syntax.
 * @param {string} text
 * @returns {{ hasWpp: boolean, hasPList: boolean, syntax: 'w++'|'plist'|'mixed'|'plain' }}
 */
export function detectBloatSyntax(text) {
  if (!text || typeof text !== 'string') {
    return { hasWpp: false, hasPList: false, syntax: 'plain' };
  }

  // W++ hallmark: [character("Name"){ Key("val" + "val2") }] or Key("a" + "b")
  const hasWpp = /\[\s*character\s*\(/i.test(text) || /\b[A-Za-z_ ]+\(\s*"[^"]*"\s*(?:\+\s*"[^"]*"\s*)+\)/.test(text);

  // PList hallmark: [Name's Persona: trait1, trait2; Key: val1, val2]
  const hasPList = /\[\s*[^[\]]+?:\s*[^[\]]+?;[^[\]]+?\]/.test(text);

  let syntax = 'plain';
  if (hasWpp && hasPList) syntax = 'mixed';
  else if (hasWpp) syntax = 'w++';
  else if (hasPList) syntax = 'plist';

  return { hasWpp, hasPList, syntax };
}

/**
 * Convert W++ syntax blocks into compact, natural plain prose lines.
 * Preserves surrounding non-W++ prose intact.
 * @param {string} text
 * @returns {string}
 */
export function convertWppToProse(text) {
  if (!text || typeof text !== 'string') return '';

  let output = text;

  // Replace full [character("Name"){ ... }] blocks
  output = output.replace(
    /\[\s*character\s*\(\s*"([^"]+)"\s*\)\s*\{([\s\S]*?)\}\s*\]/gi,
    (_match, charName, body) => formatWppBody(charName.trim(), body),
  );

  // Also replace standalone W++ attribute lines like Traits("stoic" + "loyal" + "sarcastic")
  output = output.replace(
    /^[ \t]*([A-Za-z][A-Za-z0-9 _/-]{1,32})\s*\(\s*((?:"[^"]*"\s*\+?\s*)+)\)[ \t]*$/gm,
    (_match, key, rawVals) => {
      const vals = extractQuotedStrings(rawVals);
      if (vals.length === 0) return _match;
      return `${key.trim()}: ${vals.join(', ')}.`;
    },
  );

  return normalizeWhitespace(output);
}

/**
 * Convert PList blocks like [Name's Persona: a, b; Appearance: c, d] into concise plain prose.
 * @param {string} text
 * @returns {string}
 */
export function convertPListToProse(text) {
  if (!text || typeof text !== 'string') return '';

  const output = text.replace(/\[([^\[\]\n]{8,2000})\]/g, (full, inner) => {
    // Only convert brackets that clearly follow Key: Value; Key2: Value2 structure
    if (!inner.includes(':') || !inner.includes(';')) return full;
    const segments = inner
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length < 2) return full;

    const lines = [];
    for (const seg of segments) {
      const colonIdx = seg.indexOf(':');
      if (colonIdx === -1) {
        lines.push(seg);
        continue;
      }
      const key = seg.slice(0, colonIdx).trim();
      const val = seg
        .slice(colonIdx + 1)
        .replace(/"/g, '')
        .replace(/\s*\+\s*/g, ', ')
        .replace(/\s+/g, ' ')
        .trim();
      if (key && val) {
        lines.push(`${key}: ${val}.`);
      }
    }
    return lines.length > 0 ? lines.join('\n') : full;
  });

  return normalizeWhitespace(output);
}

/**
 * De-bloat a single text field by converting both W++ and PList blocks to compact plain prose.
 * @param {string} text
 * @returns {{ text: string, beforeTokens: number, afterTokens: number, savedTokens: number, savedPct: number, detectedSyntax: string }}
 */
export function debloatText(text) {
  const input = typeof text === 'string' ? text : '';
  const detected = detectBloatSyntax(input);
  const beforeTokens = estimateTokens(input);

  let cleaned = input;
  if (detected.hasWpp) cleaned = convertWppToProse(cleaned);
  if (detected.hasPList || detectBloatSyntax(cleaned).hasPList) {
    cleaned = convertPListToProse(cleaned);
  }
  cleaned = normalizeWhitespace(cleaned);

  const afterTokens = estimateTokens(cleaned);
  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  const savedPct = beforeTokens > 0 ? Number(((savedTokens / beforeTokens) * 100).toFixed(1)) : 0;

  return {
    text: cleaned,
    beforeTokens,
    afterTokens,
    savedTokens,
    savedPct,
    detectedSyntax: detected.syntax,
  };
}

/**
 * Return a deep-cloned character card with W++ and PList de-bloated across core prompt fields,
 * plus a full before/after token diff report.
 * @param {object} card
 */
export function debloatCard(card) {
  const clone = structuredClone(card);
  const data = unwrapCardData(clone);
  const targetFields = ['description', 'personality', 'scenario', 'system_prompt'];
  const fieldDiffs = {};
  let totalBefore = 0;
  let totalAfter = 0;

  for (const field of targetFields) {
    if (typeof data[field] !== 'string' || !data[field].trim()) continue;
    const res = debloatText(data[field]);
    data[field] = res.text;
    fieldDiffs[field] = {
      detectedSyntax: res.detectedSyntax,
      beforeTokens: res.beforeTokens,
      afterTokens: res.afterTokens,
      savedTokens: res.savedTokens,
      savedPct: res.savedPct,
    };
    totalBefore += res.beforeTokens;
    totalAfter += res.afterTokens;
  }

  const totalSaved = Math.max(0, totalBefore - totalAfter);
  const totalSavedPct = totalBefore > 0 ? Number(((totalSaved / totalBefore) * 100).toFixed(1)) : 0;

  return {
    card: clone,
    summary: {
      beforeTokens: totalBefore,
      afterTokens: totalAfter,
      savedTokens: totalSaved,
      savedPct: totalSavedPct,
      fields: fieldDiffs,
    },
  };
}

function formatWppBody(charName, body) {
  const lines = [];
  const attrRegex = /([A-Za-z][A-Za-z0-9 _/-]{0,40})\s*\(([^()]*)\)/g;
  let match;
  while ((match = attrRegex.exec(body)) !== null) {
    const key = match[1].trim();
    const rawValues = match[2];
    const values = extractQuotedStrings(rawValues);
    const cleanedVal = values.length > 0
      ? values.join(', ')
      : rawValues.replace(/\s*\+\s*/g, ', ').replace(/\s+/g, ' ').trim();
    if (key && cleanedVal) {
      lines.push(`${key}: ${cleanedVal}.`);
    }
  }

  if (lines.length === 0) {
    return `${charName}: ${body.replace(/\s+/g, ' ').trim()}`;
  }
  return `${charName}\n${lines.join('\n')}`;
}

function extractQuotedStrings(str) {
  const results = [];
  const re = /"([^"]*)"/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    const val = m[1].trim();
    if (val) results.push(val);
  }
  return results;
}

function normalizeWhitespace(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
