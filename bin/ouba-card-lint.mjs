#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import {
  isPng,
  extractCardFromPng,
  inspectPngMetadata,
  scrubPngExif,
  embedCardIntoPng,
  validateCard,
  debloatCard,
  normalizeToV2,
  upgradeToV3,
  exportOubaBlueprint,
} from '../src/index.mjs';

const VERSION = '1.0.0';

function printHelp() {
  console.log(`ouba-card-lint v${VERSION}
Zero-dependency CLI to inspect, validate, count tokens, scrub EXIF, and de-bloat Tavern V1/V2/V3 cards.
Online 100%-local browser version: https://www.ouba.art/tools/character-card-token-validator

Usage:
  ouba-card-lint inspect <card.png|card.json> [--tokenizer cl100k|claude|deepseek|llama3] [--json]
  ouba-card-lint validate <card.png|card.json> [--strict] [--max-tokens 1500] [--json]
  ouba-card-lint debloat <card.png|card.json> [-o cleaned.json] [--json]
  ouba-card-lint scrub <card.png> -o clean.png [--strip-card] [--json]
  ouba-card-lint embed <image.png> <card.json> -o out.png [--v3] [--dual] [--scrub]
  ouba-card-lint blueprint <card.png|card.json> [-o blueprint.json]
  ouba-card-lint --help | --version
`);
}

function loadCardInput(filePath) {
  const buf = readFileSync(filePath);
  if (isPng(buf)) {
    const extracted = extractCardFromPng(buf);
    const pngMeta = inspectPngMetadata(buf);
    return { isPngFile: true, buffer: buf, card: extracted.card, chunkKeyword: extracted.keyword, pngMeta };
  }
  const card = JSON.parse(buf.toString('utf8'));
  return { isPngFile: false, buffer: buf, card, chunkKeyword: null, pngMeta: null };
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-o' || arg === '--out') {
      flags.out = args[++i];
    } else if (arg === '--tokenizer') {
      flags.tokenizer = args[++i];
    } else if (arg === '--max-tokens') {
      flags.maxTokens = Number(args[++i]);
    } else if (arg.startsWith('--')) {
      flags[arg.slice(2)] = true;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.includes('--help') || rawArgs.includes('-h')) {
    printHelp();
    process.exit(0);
  }
  if (rawArgs.includes('--version') || rawArgs.includes('-v')) {
    console.log(VERSION);
    process.exit(0);
  }

  const [command, ...rest] = rawArgs;
  const { positional, flags } = parseFlags(rest);

  try {
    if (command === 'inspect' || command === 'validate') {
      const target = positional[0];
      if (!target) throw new Error(`Missing input file for "${command}"`);
      const loaded = loadCardInput(target);
      const report = validateCard(loaded.card, {
        tokenizer: flags.tokenizer || 'cl100k',
        maxPermanentTokens: flags.maxTokens || 1500,
      });

      const payload = {
        file: target,
        format: loaded.isPngFile ? `PNG (${loaded.chunkKeyword})` : 'JSON',
        ...report,
        ...(loaded.pngMeta ? { pngMetadata: loaded.pngMeta } : {}),
      };

      if (flags.json) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log(`Card: ${report.name} [${report.spec.toUpperCase()}] (${payload.format})`);
        console.log(`Status: ${report.valid ? 'VALID' : 'INVALID'} | Budget Grade: ${report.tokens.budgetGrade}`);
        console.log(`Permanent Tokens (${report.tokens.tokenizer}): ~${report.tokens.effectivePermanentTokens} (core ${report.tokens.permanentTotal} + constant lore ${report.tokens.lorebookConstantTokens})`);
        console.log(`Total Card Tokens: ~${report.tokens.totalCardTokens} | Lorebook Entries: ${report.tokens.dynamicFields.lorebook_entries_count} | Alt Greetings: ${report.tokens.dynamicFields.alternate_greetings_count}`);
        if (loaded.pngMeta) {
          console.log(`PNG Non-Card Metadata Chunks: ${loaded.pngMeta.nonCardMetadata.length} (${loaded.pngMeta.nonCardMetadata.map((m) => m.keyword).join(', ') || 'none'})`);
        }
        if (report.errors.length > 0) {
          console.log('\nErrors:');
          for (const e of report.errors) console.log(`  [ERROR] ${e.code}: ${e.message}`);
        }
        if (report.warnings.length > 0) {
          console.log('\nWarnings:');
          for (const w of report.warnings) console.log(`  [WARN] ${w.code}: ${w.message}`);
        }
      }

      const fail = !report.valid || (Boolean(flags.strict) && report.warnings.length > 0);
      process.exit(fail ? 1 : 0);
    }

    if (command === 'debloat') {
      const target = positional[0];
      if (!target) throw new Error('Missing input file for "debloat"');
      const loaded = loadCardInput(target);
      const result = debloatCard(loaded.card);

      if (flags.out) {
        writeFileSync(flags.out, JSON.stringify(result.card, null, 2) + '\n', 'utf8');
      }
      if (flags.json || !flags.out) {
        console.log(JSON.stringify(flags.out ? { out: flags.out, summary: result.summary } : result, null, 2));
      } else {
        console.log(`De-bloated card written to ${flags.out}: ${result.summary.beforeTokens} -> ${result.summary.afterTokens} tokens (saved ${result.summary.savedTokens} tokens / ${result.summary.savedPct}%)`);
      }
      process.exit(0);
    }

    if (command === 'scrub') {
      const target = positional[0];
      if (!target) throw new Error('Missing PNG file for "scrub"');
      if (!flags.out) throw new Error('Missing -o <clean.png> output path for "scrub"');
      const buf = readFileSync(target);
      const result = scrubPngExif(buf, { keepCard: !flags['strip-card'] });
      writeFileSync(flags.out, result.buffer);
      if (flags.json) {
        console.log(JSON.stringify({ out: flags.out, removedChunks: result.removedChunks, outputBytes: result.buffer.length }, null, 2));
      } else {
        console.log(`Scrubbed PNG written to ${flags.out} (removed ${result.removedChunks.length} metadata chunk(s): ${result.removedChunks.map((c) => c.keyword).join(', ') || 'none'})`);
      }
      process.exit(0);
    }

    if (command === 'embed') {
      const [pngPath, jsonPath] = positional;
      if (!pngPath || !jsonPath) throw new Error('Usage: ouba-card-lint embed <image.png> <card.json> -o out.png');
      if (!flags.out) throw new Error('Missing -o <out.png> output path for "embed"');
      const pngBuf = readFileSync(pngPath);
      const rawCard = JSON.parse(readFileSync(jsonPath, 'utf8'));
      const normalized = flags.v3 ? upgradeToV3(rawCard) : normalizeToV2(rawCard);
      const packed = embedCardIntoPng(pngBuf, normalized, {
        keyword: flags.v3 ? 'ccv3' : 'chara',
        dualWrite: Boolean(flags.dual),
        scrubMetadata: Boolean(flags.scrub),
      });
      writeFileSync(flags.out, packed);
      console.log(`Embedded ${normalized.spec} card into ${flags.out} (${packed.length} bytes)`);
      process.exit(0);
    }

    if (command === 'blueprint') {
      const target = positional[0];
      if (!target) throw new Error('Missing input file for "blueprint"');
      const loaded = loadCardInput(target);
      const bp = exportOubaBlueprint(loaded.card);
      const serialized = JSON.stringify(bp, null, 2) + '\n';
      if (flags.out) {
        writeFileSync(flags.out, serialized, 'utf8');
        console.log(`Ouba /create story blueprint written to ${flags.out}`);
      } else {
        console.log(serialized);
      }
      process.exit(0);
    }

    throw new Error(`Unknown command "${command}". Run with --help to see usage.`);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();
