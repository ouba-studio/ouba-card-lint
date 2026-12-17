# `ouba-card-lint`

Zero-dependency Node.js CLI and ESM library to **inspect, validate, count tokens, scrub EXIF/generator metadata, de-bloat W++/PList syntax, and convert** Tavern V1, V2 (`chara`), and V3 (`ccv3`) PNG & JSON character cards.

- **100%-Local Browser Version (no upload, instant tryout):** [ouba.art/tools/character-card-token-validator](https://www.ouba.art/tools/character-card-token-validator)
- **Sister Ouba Tool - Lorebook Trigger & Recursion Debugger:** [ouba.art/tools/lorebook-trigger-debugger](https://www.ouba.art/tools/lorebook-trigger-debugger)

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](./LICENSE)
[![dependencies: 0](https://img.shields.io/badge/dependencies-0-22c55e?style=flat-square)](./package.json)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-3b82f6?style=flat-square)](./package.json)
[![Ouba Tools](https://img.shields.io/badge/Ouba-Free%20Browser%20Tools-c084fc?style=flat-square)](https://www.ouba.art/tools/character-card-token-validator)

---

## Features

- **Zero external dependencies**: Pure Node.js (20+) binary PNG chunk parser & writer with built-in IEEE 802.3 CRC32 verification.
- **Reads V1, V2 (`chara`), and V3 (`ccv3`)**: Extracts Base64 UTF-8 JSON payloads from PNG `tEXt`, `iTXt`, and `zTXt` chunks (preferring `ccv3` when both are present).
- **BPE-calibrated multi-model token counter**: Breaks down permanent prompt tokens (`description`, `personality`, `scenario`, `system_prompt`, constant lorebook entries) vs dynamic tokens (`first_mes`, `mes_example`, `alternate_greetings`) across `cl100k`, `claude`, `deepseek`, and `llama3` estimates.
- **Deterministic W++ & PList de-bloater**: Compresses bracket-heavy `[character("Name"){ ... }]` and `[Name's Persona: ...]` syntax into compact plain prose with exact token savings reports.
- **PNG EXIF & AI-generator metadata scrubber**: Strips `eXIf`, `tIME`, Automatic1111 `parameters`, and ComfyUI `prompt`/`workflow` chunks while preserving the portrait pixels and embedded Tavern card chunk.
- **Ouba `/create` story blueprint exporter**: Converts cleaned cards and embedded lorebooks into a structured interactive story blueprint ready for [ouba.art/create](https://www.ouba.art/create).

---

## Quick Start (CLI)

```bash
git clone https://github.com/ouba-studio/ouba-card-lint.git
cd ouba-card-lint

# Run built-in test suite
npm test

# Inspect a character card PNG or JSON (tokens, spec version, PNG metadata chunks)
node bin/ouba-card-lint.mjs inspect ./fixtures/sample-v2-card.png

# Strict CI validation with JSON output
node bin/ouba-card-lint.mjs validate ./fixtures/sample-v3.json --strict --json

# De-bloat W++ and PList syntax into compact plain prose
node bin/ouba-card-lint.mjs debloat ./fixtures/sample-v2-wpp.json -o ./cleaned-v2.json

# Scrub EXIF and image-generator prompt metadata from a PNG while keeping the Tavern card
node bin/ouba-card-lint.mjs scrub ./fixtures/sample-v2-card.png -o ./clean-card.png

# Embed a JSON card into a PNG (use --v3 --dual to write both ccv3 and chara)
node bin/ouba-card-lint.mjs embed ./clean-card.png ./fixtures/sample-v3.json -o ./packed-v3.png --v3 --dual --scrub

# Export a cleaned Ouba /create story blueprint
node bin/ouba-card-lint.mjs blueprint ./fixtures/sample-v2-wpp.json -o ./blueprint.json
```

---

## Programmatic ESM API

```js
import { readFileSync, writeFileSync } from 'node:fs';
import {
  extractCardFromPng,
  validateCard,
  debloatCard,
  scrubPngExif,
  embedCardIntoPng,
  exportOubaBlueprint,
} from './src/index.mjs';

const pngBytes = readFileSync('./fixtures/sample-v2-card.png');
const { card, keyword } = extractCardFromPng(pngBytes);

const report = validateCard(card, { tokenizer: 'deepseek' });
console.log(keyword, report.spec, report.tokens.effectivePermanentTokens, report.warnings);

const { card: cleaned, summary } = debloatCard(card);
console.log(`Saved ${summary.savedTokens} tokens (${summary.savedPct}%)`);

const { buffer: cleanPng } = scrubPngExif(pngBytes, { keepCard: true });
const repackedPng = embedCardIntoPng(cleanPng, cleaned);
writeFileSync('./repacked.png', repackedPng);

const blueprint = exportOubaBlueprint(cleaned);
console.log(blueprint.title, blueprint.lore_entries.length);
```

---

## Character Card Format Reference

| Format | PNG Chunk | Keyword | Encoding | Root Schema |
| :--- | :--- | :--- | :--- | :--- |
| Tavern V1 (Legacy) | `tEXt` | `chara` | Base64 UTF-8 JSON | Flat object (`name`, `description`, `first_mes`, ...) |
| Character Card V2 | `tEXt` / `iTXt` | `chara` | Base64 UTF-8 JSON | `{ spec: "chara_card_v2", spec_version: "2.0", data: { ... } }` |
| Character Card V3 | `tEXt` / `iTXt` | `ccv3` | Base64 UTF-8 JSON | `{ spec: "chara_card_v3", spec_version: "3.0", data: { ... } }` |

---

## License

[MIT](./LICENSE) Copyright (c) 2026 Ouba Studio.

## Ouba Open Tools

- **Character Card Token & Lorebook Validator (Browser):** https://www.ouba.art/tools/character-card-token-validator
- **Lorebook Trigger Debugger (Browser):** https://www.ouba.art/tools/lorebook-trigger-debugger
- **AI Roleplay API & Context Memory Calculator:** https://www.ouba.art/tools/ai-roleplay-api-cost-calculator
- **Play interactive stories & `/create` studio:** https://www.ouba.art/
- **Contact:** team@ouba.art
