import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  crc32,
  isPng,
  parsePngChunks,
  buildTextChunkData,
  serializePngChunks,
  createMinimalPng,
  embedCardIntoPng,
  extractCardFromPng,
  inspectPngMetadata,
  scrubPngExif,
  estimateTokens,
  analyzeCardTokens,
  detectBloatSyntax,
  convertWppToProse,
  convertPListToProse,
  debloatCard,
  detectCardSpec,
  normalizeToV2,
  upgradeToV3,
  validateCard,
  exportOubaBlueprint,
} from '../src/index.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SAMPLE_V2 = JSON.parse(readFileSync(join(ROOT, 'fixtures/sample-v2-wpp.json'), 'utf8'));
const SAMPLE_V3 = JSON.parse(readFileSync(join(ROOT, 'fixtures/sample-v3.json'), 'utf8'));

test('crc32 matches known IEEE 802.3 vector', () => {
  const val = crc32(Buffer.from('123456789', 'ascii'));
  assert.equal(val, 0xcbf43926);
});

test('PNG embed, extract, inspect, and EXIF scrub round-trip cleanly', () => {
  const basePng = createMinimalPng(4, 4);
  assert.equal(isPng(basePng), true);

  // Inject fake EXIF and A1111 prompt metadata chunks before IEND
  const chunks = parsePngChunks(basePng);
  const iendIdx = chunks.findIndex((c) => c.type === 'IEND');
  chunks.splice(
    iendIdx,
    0,
    { type: 'eXIf', data: Buffer.from('Exif\0\0FAKE_CAMERA_DATA', 'latin1') },
    { type: 'tEXt', data: buildTextChunkData('parameters', 'masterpiece, secret prompt, Steps: 30, Seed: 42') },
  );
  const dirtyPng = serializePngChunks(chunks);

  // Embed V2 card into dirty PNG
  const cardPng = embedCardIntoPng(dirtyPng, SAMPLE_V2);
  const metaBefore = inspectPngMetadata(cardPng);
  assert.equal(metaBefore.invalidCrcCount, 0);
  assert.equal(metaBefore.hasExifOrGeneratorMetadata, true);
  assert.equal(metaBefore.nonCardMetadata.length, 2);
  assert.equal(metaBefore.cardChunks.length, 1);

  // Extract card back
  const extracted = extractCardFromPng(cardPng);
  assert.equal(extracted.keyword, 'chara');
  assert.equal(extracted.card.data.name, 'Captain Mirella Vale');

  // Scrub EXIF & generator metadata while keeping chara card intact
  const scrubbed = scrubPngExif(cardPng, { keepCard: true });
  assert.equal(scrubbed.removedChunks.length, 2);
  const metaAfter = inspectPngMetadata(scrubbed.buffer);
  assert.equal(metaAfter.hasExifOrGeneratorMetadata, false);
  assert.equal(metaAfter.cardChunks.length, 1);
  assert.equal(extractCardFromPng(scrubbed.buffer).card.data.name, 'Captain Mirella Vale');

  // Scrub with keepCard: false strips chara too
  const fullyClean = scrubPngExif(cardPng, { keepCard: false });
  assert.equal(inspectPngMetadata(fullyClean.buffer).cardChunks.length, 0);
});

test('PNG dual-write prefers ccv3 on extraction while keeping chara fallback', () => {
  const basePng = createMinimalPng(2, 2);
  const dualPng = embedCardIntoPng(basePng, SAMPLE_V3, { keyword: 'ccv3', dualWrite: true });
  const extracted = extractCardFromPng(dualPng);
  assert.equal(extracted.keyword, 'ccv3');
  assert.equal(extracted.hasBothV2AndV3, true);
  assert.equal(extracted.card.spec, 'chara_card_v3');
});

test('W++ and PList detector + de-bloater reduces permanent token footprint', () => {
  const descBloat = detectBloatSyntax(SAMPLE_V2.data.description);
  assert.equal(descBloat.hasWpp, true);

  const persBloat = detectBloatSyntax(SAMPLE_V2.data.personality);
  assert.equal(persBloat.hasPList, true);

  const plainDesc = convertWppToProse(SAMPLE_V2.data.description);
  assert.ok(!plainDesc.includes('character("'));
  assert.ok(plainDesc.includes('Captain Mirella Vale'));
  assert.ok(plainDesc.includes('Role: Airship navigator, disgraced cartographer, rival captain.'));

  const plainPers = convertPListToProse(SAMPLE_V2.data.personality);
  assert.ok(!plainPers.includes('['));
  assert.ok(plainPers.includes('Speech: clipped maritime phrasing, direct eye contact.'));

  const res = debloatCard(SAMPLE_V2);
  assert.ok(res.summary.savedTokens > 25, `Expected >25 saved tokens, got ${res.summary.savedTokens}`);
  assert.ok(res.summary.afterTokens < res.summary.beforeTokens);
});

test('Tavern V1/V2/V3 schema validation, normalization, and macro linting', () => {
  const v1Card = {
    name: 'Legacy Hero',
    description: 'Uses malformed {char} macro.',
    first_mes: 'Hello {{ user }}.',
  };
  assert.equal(detectCardSpec(v1Card), 'v1');
  const v1Report = validateCard(v1Card);
  assert.equal(v1Report.valid, true);
  assert.ok(v1Report.warnings.some((w) => w.code === 'LEGACY_V1'));
  assert.ok(v1Report.warnings.some((w) => w.code === 'MALFORMED_MACRO'));

  const normalized = normalizeToV2(v1Card);
  assert.equal(normalized.spec, 'chara_card_v2');
  assert.equal(normalized.data.name, 'Legacy Hero');

  const upgraded = upgradeToV3(SAMPLE_V2);
  assert.equal(upgraded.spec, 'chara_card_v3');
  assert.equal(upgraded.spec_version, '3.0');

  const v2Report = validateCard(SAMPLE_V2);
  assert.equal(v2Report.valid, true);
  assert.ok(v2Report.warnings.some((w) => w.code === 'SYNTAX_BLOAT'));
  assert.equal(v2Report.warnings.some((w) => w.code === 'MALFORMED_MACRO'), false);

  const v3Report = validateCard(SAMPLE_V3);
  assert.equal(v3Report.valid, true);
  assert.equal(v3Report.warnings.length, 0);
});

test('Multi-tokenizer analysis distinguishes permanent vs dynamic tokens', () => {
  const analysis = analyzeCardTokens(SAMPLE_V2, 'cl100k');
  assert.ok(analysis.permanentTotal > 50);
  assert.ok(analysis.lorebookConstantTokens > 10);
  assert.equal(analysis.effectivePermanentTokens, analysis.permanentTotal + analysis.lorebookConstantTokens);
  assert.equal(analysis.dynamicFields.lorebook_entries_count, 2);
  assert.ok(analysis.multiModelEstimates.claude >= analysis.multiModelEstimates.deepseek);
  assert.equal(estimateTokens(''), 0);
});

test('exportOubaBlueprint produces clean /create story blueprint', () => {
  const bp = exportOubaBlueprint(SAMPLE_V2);
  assert.equal(bp.schema, 'ouba_story_blueprint_v1');
  assert.equal(bp.character.name, 'Captain Mirella Vale');
  assert.ok(!bp.character.profile.includes('character("'));
  assert.equal(bp.lore_entries.length, 2);
  assert.equal(bp.create_url, 'https://www.ouba.art/create');
});

test('CLI inspect, debloat, embed, scrub, and blueprint commands succeed', () => {
  const cli = join(ROOT, 'bin/ouba-card-lint.mjs');
  const tmp = mkdtempSync(join(tmpdir(), 'ouba-card-lint-'));

  try {
    const inspectJson = JSON.parse(
      execFileSync(process.execPath, [cli, 'inspect', join(ROOT, 'fixtures/sample-v2-wpp.json'), '--json'], { encoding: 'utf8' }),
    );
    assert.equal(inspectJson.valid, true);
    assert.equal(inspectJson.spec, 'v2');

    const bpJson = JSON.parse(
      execFileSync(process.execPath, [cli, 'blueprint', join(ROOT, 'fixtures/sample-v3.json')], { encoding: 'utf8' }),
    );
    assert.equal(bpJson.character.name, 'Julianna Cho');

    const basePngPath = join(tmp, 'base.png');
    const embeddedPngPath = join(tmp, 'embedded.png');
    const scrubbedPngPath = join(tmp, 'scrubbed.png');
    writeFileSync(basePngPath, createMinimalPng(4, 4));

    execFileSync(process.execPath, [cli, 'embed', basePngPath, join(ROOT, 'fixtures/sample-v2-wpp.json'), '-o', embeddedPngPath]);
    execFileSync(process.execPath, [cli, 'scrub', embeddedPngPath, '-o', scrubbedPngPath]);

    const pngInspect = JSON.parse(
      execFileSync(process.execPath, [cli, 'inspect', scrubbedPngPath, '--json'], { encoding: 'utf8' }),
    );
    assert.equal(pngInspect.format, 'PNG (chara)');
    assert.equal(pngInspect.name, 'Captain Mirella Vale');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
