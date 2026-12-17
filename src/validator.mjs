import { analyzeCardTokens, unwrapCardData } from './tokens.mjs';
import { detectBloatSyntax, debloatText } from './debloat.mjs';

/**
 * Detect Tavern Character Card specification version ('v1' | 'v2' | 'v3' | 'unknown').
 * @param {object} card
 * @returns {'v1'|'v2'|'v3'|'unknown'}
 */
export function detectCardSpec(card) {
  if (!card || typeof card !== 'object') return 'unknown';
  if (card.spec === 'chara_card_v3' && card.data && typeof card.data === 'object') return 'v3';
  if (card.spec === 'chara_card_v2' && card.data && typeof card.data === 'object') return 'v2';
  if (typeof card.name === 'string' && ('description' in card || 'first_mes' in card)) return 'v1';
  return 'unknown';
}

/**
 * Normalize a V1, V2, or V3 card into a strict chara_card_v2 envelope.
 * @param {object} card
 */
export function normalizeToV2(card) {
  const data = unwrapCardData(card);
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: String(data.name || ''),
      description: String(data.description || ''),
      personality: String(data.personality || ''),
      scenario: String(data.scenario || ''),
      first_mes: String(data.first_mes || ''),
      mes_example: String(data.mes_example || ''),
      creator_notes: String(data.creator_notes || ''),
      system_prompt: String(data.system_prompt || ''),
      post_history_instructions: String(data.post_history_instructions || ''),
      alternate_greetings: Array.isArray(data.alternate_greetings) ? data.alternate_greetings.map(String) : [],
      tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
      creator: String(data.creator || ''),
      character_version: String(data.character_version || '1.0'),
      extensions: (data.extensions && typeof data.extensions === 'object') ? data.extensions : {},
      ...(data.character_book ? { character_book: data.character_book } : {}),
    },
  };
}

/**
 * Upgrade a V1 or V2 card into a chara_card_v3 envelope.
 * @param {object} card
 */
export function upgradeToV3(card) {
  const v2 = normalizeToV2(card);
  const srcData = unwrapCardData(card);
  return {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      ...v2.data,
      nickname: typeof srcData.nickname === 'string' ? srcData.nickname : undefined,
      group_only_greetings: Array.isArray(srcData.group_only_greetings) ? srcData.group_only_greetings : [],
      assets: Array.isArray(srcData.assets) ? srcData.assets : [],
      creation_date: typeof srcData.creation_date === 'number' ? srcData.creation_date : Math.floor(Date.now() / 1000),
      modification_date: Math.floor(Date.now() / 1000),
    },
  };
}

/**
 * Validate a Tavern V1/V2/V3 character card for schema compliance, token health, syntax bloat,
 * macro typos, and embedded character_book integrity.
 * @param {object} card
 * @param {{ tokenizer?: 'cl100k'|'claude'|'deepseek'|'llama3', maxPermanentTokens?: number }} [options]
 */
export function validateCard(card, options = {}) {
  const maxPermanentTokens = options.maxPermanentTokens ?? 1500;
  const spec = detectCardSpec(card);
  const data = unwrapCardData(card);
  const errors = [];
  const warnings = [];

  if (spec === 'unknown') {
    errors.push({ code: 'INVALID_SPEC', message: 'Card does not match Tavern V1, V2 (chara_card_v2), or V3 (chara_card_v3) structure.' });
  } else if (spec === 'v1') {
    warnings.push({ code: 'LEGACY_V1', message: 'Legacy Tavern V1 flat schema detected. Normalize to chara_card_v2 for full lorebook and alternate greeting support.' });
  }

  if (spec === 'v2' && card.spec_version !== '2.0') {
    warnings.push({ code: 'SPEC_VERSION_MISMATCH', message: `Expected spec_version "2.0" for chara_card_v2, found "${card.spec_version}".` });
  }
  if (spec === 'v3' && !String(card.spec_version || '').startsWith('3.')) {
    warnings.push({ code: 'SPEC_VERSION_MISMATCH', message: `Expected spec_version "3.0" for chara_card_v3, found "${card.spec_version}".` });
  }

  if (!data.name || typeof data.name !== 'string' || !data.name.trim()) {
    errors.push({ code: 'MISSING_NAME', message: 'Required field "name" is empty or missing.' });
  }
  if (!data.description || typeof data.description !== 'string' || !data.description.trim()) {
    warnings.push({ code: 'EMPTY_DESCRIPTION', message: 'Field "description" is empty; model will lack core character grounding.' });
  }
  if (!data.first_mes || typeof data.first_mes !== 'string' || !data.first_mes.trim()) {
    warnings.push({ code: 'EMPTY_FIRST_MES', message: 'Field "first_mes" (opening greeting) is empty.' });
  }

  // Check W++/PList syntax bloat
  for (const field of ['description', 'personality', 'scenario']) {
    const val = data[field];
    if (typeof val === 'string' && val.trim()) {
      const bloat = detectBloatSyntax(val);
      if (bloat.syntax !== 'plain') {
        warnings.push({
          code: 'SYNTAX_BLOAT',
          field,
          syntax: bloat.syntax,
          message: `Detected ${bloat.syntax.toUpperCase()} syntax in "${field}". Converting to plain prose reduces permanent prompt token overhead.`,
        });
      }
    }
  }

  // Check malformed {{char}} / {{user}} macros (single brace, mismatched braces, or extra spaces)
  const macroFields = ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt'];
  const brokenMacroPattern = /(?<!\{)\{(?!\{)(?:char|user)\}(?!\})|(?<!\{)\{\{(?:char|user)\}(?!\})|(?<!\{)\{(?!\{)(?:char|user)\}\}|\{\{\s+(?:char|user)\s*\}\}|\{\{(?:char|user)\s+\}\}/i;
  for (const field of macroFields) {
    const val = data[field];
    if (typeof val === 'string' && brokenMacroPattern.test(val)) {
      warnings.push({
        code: 'MALFORMED_MACRO',
        field,
        message: `Possible malformed {{char}} or {{user}} macro detected in "${field}".`,
      });
    }
  }

  // Validate embedded character_book if present
  if (data.character_book !== undefined && data.character_book !== null) {
    if (typeof data.character_book !== 'object') {
      errors.push({ code: 'INVALID_CHARACTER_BOOK', message: 'Field "character_book" must be an object.' });
    } else if (!Array.isArray(data.character_book.entries)) {
      warnings.push({ code: 'NON_ARRAY_BOOK_ENTRIES', message: 'character_book.entries should be an array in Tavern V2/V3 cards.' });
    } else {
      data.character_book.entries.forEach((entry, idx) => {
        if (!entry || typeof entry !== 'object') {
          errors.push({ code: 'INVALID_BOOK_ENTRY', message: `character_book.entries[${idx}] is not an object.` });
          return;
        }
        const keys = entry.keys || entry.key;
        if (!entry.constant && (!Array.isArray(keys) || keys.length === 0)) {
          warnings.push({ code: 'DEAD_BOOK_ENTRY', message: `character_book.entries[${idx}] is non-constant and has zero activation keys.` });
        }
      });
    }
  }

  const tokens = analyzeCardTokens(card, options.tokenizer || 'cl100k');
  if (tokens.effectivePermanentTokens > maxPermanentTokens) {
    warnings.push({
      code: 'HIGH_PERMANENT_TOKENS',
      message: `Effective permanent prompt footprint is ~${tokens.effectivePermanentTokens} tokens (recommended <= ${maxPermanentTokens} tokens).`,
    });
  }

  return {
    valid: errors.length === 0,
    spec,
    name: data.name || '(unnamed)',
    errors,
    warnings,
    tokens,
  };
}

/**
 * Convert a Tavern V1/V2/V3 character card into a clean, de-bloated Ouba /create story blueprint.
 * @param {object} card
 */
export function exportOubaBlueprint(card) {
  const spec = detectCardSpec(card);
  const data = unwrapCardData(card);

  const cleanedDescription = debloatText(data.description || '').text;
  const cleanedPersonality = debloatText(data.personality || '').text;
  const cleanedScenario = debloatText(data.scenario || '').text;

  const bookEntries = Array.isArray(data.character_book?.entries)
    ? data.character_book.entries
    : [];

  const loreEntries = bookEntries
    .filter((e) => e && e.enabled !== false && e.disable !== true)
    .map((e) => ({
      title: e.comment || e.name || (Array.isArray(e.keys) ? e.keys[0] : 'Lore Entry'),
      triggers: Array.isArray(e.keys) ? e.keys : (Array.isArray(e.key) ? e.key : []),
      alwaysActive: Boolean(e.constant),
      content: String(e.content || '').trim(),
    }))
    .filter((e) => e.content.length > 0);

  return {
    schema: 'ouba_story_blueprint_v1',
    source_spec: spec,
    title: data.name ? `Story with ${data.name}` : 'Untitled Interactive Story',
    character: {
      name: String(data.name || 'Character').trim(),
      profile: cleanedDescription,
      traits: cleanedPersonality,
      tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    },
    setting_premise: cleanedScenario || 'An interactive story opening with the featured character.',
    opening_scene: String(data.first_mes || '').trim(),
    alternate_openings: Array.isArray(data.alternate_greetings)
      ? data.alternate_greetings.map((s) => String(s).trim()).filter(Boolean)
      : [],
    style_guidance: String(data.system_prompt || data.post_history_instructions || '').trim(),
    lore_entries: loreEntries,
    create_url: 'https://www.ouba.art/create',
  };
}
