/**
 * BPE-calibrated multi-tokenizer token estimator for character cards (zero dependencies).
 * Distinguishes permanent prompt tokens (sent on every turn) from dynamic/conditional tokens.
 */

const TOKENIZER_MULTIPLIERS = {
  cl100k: 1.0,    // OpenAI GPT-4 / o200k baseline
  claude: 1.06,   // Anthropic Claude BPE average vs cl100k on English fiction
  deepseek: 0.98, // DeepSeek V3/V4 tokenizer average on English prose
  llama3: 1.01,   // Llama 3 128k BPE average
};

/**
 * Estimate BPE token count for a single string.
 * Accounts for punctuation density, CJK characters, numbers, and W++/JSON bracket overhead.
 * @param {string} text
 * @param {'cl100k'|'claude'|'deepseek'|'llama3'} [tokenizer='cl100k']
 * @returns {number}
 */
export function estimateTokens(text, tokenizer = 'cl100k') {
  if (!text || typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;

  const mult = TOKENIZER_MULTIPLIERS[tokenizer] ?? 1.0;

  // Match words, CJK ideographs, numbers, punctuation clusters, and symbols
  const cjkMatches = trimmed.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g) || [];
  const withoutCjk = trimmed.replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g, ' ');

  // Split into BPE-like segments: words, digits, bracket/syntax punctuation, whitespace-delimited chunks
  const words = withoutCjk.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) || [];
  const numbers = withoutCjk.match(/\d+/g) || [];
  const syntaxSymbols = withoutCjk.match(/[{}[\]()"+:=;,/\\<>|@#%^&*~`!?.-]/g) || [];

  let baseTokens = 0;

  // English words average ~1.22 BPE tokens when accounting for longer/rare words
  for (const w of words) {
    if (w.length <= 4) baseTokens += 1;
    else if (w.length <= 9) baseTokens += 1.15;
    else baseTokens += Math.ceil(w.length / 4.2);
  }

  // Numbers typically split every 2-3 digits in BPE
  for (const num of numbers) {
    baseTokens += Math.ceil(num.length / 2.5);
  }

  // Heavy syntax symbols (W++, JSON, PList) each consume ~0.7-1.0 tokens
  baseTokens += syntaxSymbols.length * 0.78;

  // CJK characters typically map to ~1.2-1.5 tokens per character in English-centric BPE
  baseTokens += cjkMatches.length * 1.35;

  // Newlines add minor framing overhead
  const newlines = (trimmed.match(/\n/g) || []).length;
  baseTokens += newlines * 0.4;

  return Math.max(1, Math.round(baseTokens * mult));
}

/**
 * Extract the inner data object for V1, V2, or V3 cards.
 * @param {object} card
 * @returns {object}
 */
export function unwrapCardData(card) {
  if (!card || typeof card !== 'object') return {};
  if ((card.spec === 'chara_card_v2' || card.spec === 'chara_card_v3') && card.data && typeof card.data === 'object') {
    return card.data;
  }
  return card;
}

/**
 * Compute full token breakdown across permanent, dynamic, and lorebook card fields.
 * @param {object} card
 * @param {'cl100k'|'claude'|'deepseek'|'llama3'} [tokenizer='cl100k']
 */
export function analyzeCardTokens(card, tokenizer = 'cl100k') {
  const data = unwrapCardData(card);

  const permanentFields = {
    name: estimateTokens(data.name || '', tokenizer),
    description: estimateTokens(data.description || '', tokenizer),
    personality: estimateTokens(data.personality || '', tokenizer),
    scenario: estimateTokens(data.scenario || '', tokenizer),
    system_prompt: estimateTokens(data.system_prompt || '', tokenizer),
    post_history_instructions: estimateTokens(data.post_history_instructions || '', tokenizer),
  };

  const permanentTotal = Object.values(permanentFields).reduce((a, b) => a + b, 0);

  const firstMesTokens = estimateTokens(data.first_mes || '', tokenizer);
  const mesExampleTokens = estimateTokens(data.mes_example || '', tokenizer);
  const altGreetings = Array.isArray(data.alternate_greetings) ? data.alternate_greetings : [];
  const altGreetingsTokens = altGreetings.reduce((sum, g) => sum + estimateTokens(g, tokenizer), 0);

  const bookEntries = Array.isArray(data.character_book?.entries)
    ? data.character_book.entries
    : (data.character_book?.entries && typeof data.character_book.entries === 'object'
      ? Object.values(data.character_book.entries)
      : []);

  let lorebookTotalTokens = 0;
  let lorebookConstantTokens = 0;
  for (const entry of bookEntries) {
    if (!entry || entry.enabled === false || entry.disable === true) continue;
    const t = estimateTokens(entry.content || '', tokenizer);
    lorebookTotalTokens += t;
    if (entry.constant) lorebookConstantTokens += t;
  }

  const effectivePermanent = permanentTotal + lorebookConstantTokens;
  const totalCardTokens = permanentTotal + firstMesTokens + mesExampleTokens + lorebookTotalTokens;

  let budgetGrade = 'A';
  if (effectivePermanent > 2800) budgetGrade = 'F';
  else if (effectivePermanent > 2000) budgetGrade = 'D';
  else if (effectivePermanent > 1500) budgetGrade = 'C';
  else if (effectivePermanent > 1100) budgetGrade = 'B';

  return {
    tokenizer,
    permanentFields,
    permanentTotal,
    lorebookConstantTokens,
    effectivePermanentTokens: effectivePermanent,
    dynamicFields: {
      first_mes: firstMesTokens,
      mes_example: mesExampleTokens,
      alternate_greetings_count: altGreetings.length,
      alternate_greetings_total: altGreetingsTokens,
      lorebook_entries_count: bookEntries.length,
      lorebook_total: lorebookTotalTokens,
    },
    totalCardTokens,
    budgetGrade,
    multiModelEstimates: {
      cl100k: estimateTotalPermanentFor(permanentFields, lorebookConstantTokens, tokenizer, 'cl100k'),
      claude: estimateTotalPermanentFor(permanentFields, lorebookConstantTokens, tokenizer, 'claude'),
      deepseek: estimateTotalPermanentFor(permanentFields, lorebookConstantTokens, tokenizer, 'deepseek'),
      llama3: estimateTotalPermanentFor(permanentFields, lorebookConstantTokens, tokenizer, 'llama3'),
    },
  };
}

function estimateTotalPermanentFor(permanentFields, loreConst, sourceTok, targetTok) {
  const base = Object.values(permanentFields).reduce((a, b) => a + b, 0) + loreConst;
  const srcMult = TOKENIZER_MULTIPLIERS[sourceTok] ?? 1.0;
  const dstMult = TOKENIZER_MULTIPLIERS[targetTok] ?? 1.0;
  return Math.round((base / srcMult) * dstMult);
}
