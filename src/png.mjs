import { inflateSync, deflateSync } from 'node:zlib';
import { crc32 } from './crc32.mjs';

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CARD_KEYWORDS = new Set(['chara', 'ccv3']);
const ESSENTIAL_IMAGE_CHUNKS = new Set([
  'IHDR', 'PLTE', 'IDAT', 'IEND',
  'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'hIST', 'pHYs', 'sPLT',
]);
const PRIVACY_METADATA_CHUNKS = new Set(['eXIf', 'tIME', 'tEXt', 'iTXt', 'zTXt']);

/**
 * Check whether a buffer begins with the 8-byte PNG magic signature.
 * @param {Buffer|Uint8Array} input
 * @returns {boolean}
 */
export function isPng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE);
}

/**
 * Parse all PNG chunks with CRC32 verification.
 * @param {Buffer|Uint8Array} input
 * @returns {Array<{ type: string, data: Buffer, crc: number, expectedCrc: number, validCrc: boolean, offset: number }>}
 */
export function parsePngChunks(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!isPng(buf)) {
    throw new Error('Invalid PNG signature');
  }

  const chunks = [];
  let offset = 8;

  while (offset < buf.length) {
    if (offset + 12 > buf.length) {
      throw new Error(`Truncated PNG chunk header at offset ${offset}`);
    }
    const length = buf.readUInt32BE(offset);
    const typeBuf = buf.subarray(offset + 4, offset + 8);
    const type = typeBuf.toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${offset}`);
    }
    const data = Buffer.from(buf.subarray(dataStart, dataEnd));
    const crc = buf.readUInt32BE(dataEnd);
    const expectedCrc = crc32(typeBuf, data);

    chunks.push({
      type,
      data,
      crc,
      expectedCrc,
      validCrc: crc === expectedCrc,
      offset,
    });

    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }

  return chunks;
}

/**
 * Encode a single PNG chunk (length + type + data + CRC32).
 * @param {string} type
 * @param {Buffer} data
 * @returns {Buffer}
 */
export function encodePngChunk(type, data) {
  if (type.length !== 4) {
    throw new Error(`PNG chunk type must be 4 ASCII chars, got "${type}"`);
  }
  const typeBuf = Buffer.from(type, 'ascii');
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);

  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(typeBuf, payload), 0);

  return Buffer.concat([lenBuf, typeBuf, payload, crcBuf]);
}

/**
 * Serialize chunks back to a complete PNG buffer.
 * @param {Array<{ type: string, data: Buffer }>} chunks
 * @returns {Buffer}
 */
export function serializePngChunks(chunks) {
  return Buffer.concat([
    PNG_SIGNATURE,
    ...chunks.map((c) => encodePngChunk(c.type, c.data)),
  ]);
}

/**
 * Decode a PNG tEXt, zTXt, or iTXt chunk into { keyword, text, compressed }.
 * @param {{ type: string, data: Buffer }} chunk
 * @returns {{ keyword: string, text: string, compressed: boolean } | null}
 */
export function decodeTextChunk(chunk) {
  const { type, data } = chunk;
  const nullIdx = data.indexOf(0x00);
  if (nullIdx === -1) return null;

  const keyword = data.subarray(0, nullIdx).toString('latin1');

  if (type === 'tEXt') {
    const text = data.subarray(nullIdx + 1).toString('utf8');
    return { keyword, text, compressed: false };
  }

  if (type === 'zTXt') {
    const compressionMethod = data[nullIdx + 1];
    if (compressionMethod !== 0) return null;
    const text = inflateSync(data.subarray(nullIdx + 2)).toString('utf8');
    return { keyword, text, compressed: true };
  }

  if (type === 'iTXt') {
    if (nullIdx + 3 > data.length) return null;
    const compressionFlag = data[nullIdx + 1];
    const compressionMethod = data[nullIdx + 2];
    const langEnd = data.indexOf(0x00, nullIdx + 3);
    if (langEnd === -1) return null;
    const translatedEnd = data.indexOf(0x00, langEnd + 1);
    if (translatedEnd === -1) return null;

    const rawText = data.subarray(translatedEnd + 1);
    if (compressionFlag === 1) {
      if (compressionMethod !== 0) return null;
      return { keyword, text: inflateSync(rawText).toString('utf8'), compressed: true };
    }
    return { keyword, text: rawText.toString('utf8'), compressed: false };
  }

  return null;
}

/**
 * Create a PNG tEXt chunk data payload (keyword + 0x00 + value).
 * @param {string} keyword
 * @param {string} value
 * @returns {Buffer}
 */
export function buildTextChunkData(keyword, value) {
  return Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0x00]),
    Buffer.from(value, 'utf8'),
  ]);
}

/**
 * Inspect PNG metadata chunks for EXIF, generator prompts, and embedded cards.
 * @param {Buffer|Uint8Array} input
 */
export function inspectPngMetadata(input) {
  const chunks = parsePngChunks(input);
  const metadata = [];
  const cardChunks = [];
  let invalidCrcCount = 0;

  for (const chunk of chunks) {
    if (!chunk.validCrc) invalidCrcCount += 1;
    if (chunk.type === 'tEXt' || chunk.type === 'iTXt' || chunk.type === 'zTXt') {
      const decoded = decodeTextChunk(chunk);
      const kw = decoded ? decoded.keyword : '(unreadable)';
      const isCard = decoded ? CARD_KEYWORDS.has(decoded.keyword.toLowerCase()) : false;
      const entry = {
        type: chunk.type,
        keyword: kw,
        bytes: chunk.data.length,
        isCard,
        preview: decoded ? decoded.text.slice(0, 80) : '',
      };
      if (isCard) {
        cardChunks.push(entry);
      } else {
        metadata.push(entry);
      }
    } else if (PRIVACY_METADATA_CHUNKS.has(chunk.type)) {
      metadata.push({
        type: chunk.type,
        keyword: chunk.type,
        bytes: chunk.data.length,
        isCard: false,
        preview: `<binary ${chunk.data.length} bytes>`,
      });
    }
  }

  return {
    totalChunks: chunks.length,
    invalidCrcCount,
    hasExifOrGeneratorMetadata: metadata.length > 0,
    cardChunks,
    nonCardMetadata: metadata,
  };
}

/**
 * Extract a Tavern V1/V2/V3 character card JSON object from a PNG buffer.
 * Prefers ccv3 over chara when both are present.
 * @param {Buffer|Uint8Array} input
 */
export function extractCardFromPng(input) {
  const chunks = parsePngChunks(input);
  const found = {};

  for (const chunk of chunks) {
    if (chunk.type !== 'tEXt' && chunk.type !== 'iTXt' && chunk.type !== 'zTXt') continue;
    const decoded = decodeTextChunk(chunk);
    if (!decoded) continue;
    const lowerKey = decoded.keyword.toLowerCase();
    if (CARD_KEYWORDS.has(lowerKey)) {
      found[lowerKey] = {
        chunkType: chunk.type,
        keyword: decoded.keyword,
        base64: decoded.text,
      };
    }
  }

  const chosen = found.ccv3 || found.chara;
  if (!chosen) {
    throw new Error('No "ccv3" or "chara" character card metadata chunk found in PNG');
  }

  const jsonStr = Buffer.from(chosen.base64.trim(), 'base64').toString('utf8');
  let card;
  try {
    card = JSON.parse(jsonStr);
  } catch (err) {
    throw new Error(`Decoded "${chosen.keyword}" chunk is not valid JSON: ${err.message}`);
  }

  return {
    card,
    keyword: chosen.keyword,
    chunkType: chosen.chunkType,
    hasBothV2AndV3: Boolean(found.ccv3 && found.chara),
  };
}

/**
 * Strip EXIF, timestamps, and non-card text/generator metadata (A1111/ComfyUI/NovelAI) from a PNG.
 * Preserves image data chunks and, by default, embedded Tavern character card chunks.
 * @param {Buffer|Uint8Array} input
 * @param {{ keepCard?: boolean }} [options]
 * @returns {{ buffer: Buffer, removedChunks: Array<{ type: string, keyword: string, bytes: number }> }}
 */
export function scrubPngExif(input, options = {}) {
  const keepCard = options.keepCard !== false;
  const chunks = parsePngChunks(input);
  const kept = [];
  const removedChunks = [];

  for (const chunk of chunks) {
    if (chunk.type === 'tEXt' || chunk.type === 'iTXt' || chunk.type === 'zTXt') {
      const decoded = decodeTextChunk(chunk);
      const kw = decoded ? decoded.keyword : '';
      const isCard = CARD_KEYWORDS.has(kw.toLowerCase());
      if (isCard && keepCard) {
        kept.push(chunk);
      } else {
        removedChunks.push({ type: chunk.type, keyword: kw || chunk.type, bytes: chunk.data.length });
      }
      continue;
    }

    if (ESSENTIAL_IMAGE_CHUNKS.has(chunk.type)) {
      kept.push(chunk);
    } else {
      removedChunks.push({ type: chunk.type, keyword: chunk.type, bytes: chunk.data.length });
    }
  }

  return {
    buffer: serializePngChunks(kept),
    removedChunks,
  };
}

/**
 * Embed a Tavern character card JSON object into a PNG as Base64-encoded tEXt chunk(s).
 * Replaces any existing chara/ccv3 chunks and writes before IEND.
 * @param {Buffer|Uint8Array} input
 * @param {object} cardObj
 * @param {{ keyword?: 'chara' | 'ccv3', dualWrite?: boolean, scrubMetadata?: boolean }} [options]
 * @returns {Buffer}
 */
export function embedCardIntoPng(input, cardObj, options = {}) {
  const isV3 = cardObj?.spec === 'chara_card_v3';
  const keyword = options.keyword || (isV3 ? 'ccv3' : 'chara');
  const dualWrite = Boolean(options.dualWrite);
  const scrubMetadata = Boolean(options.scrubMetadata);

  const sourceBuf = scrubMetadata
    ? scrubPngExif(input, { keepCard: false }).buffer
    : (Buffer.isBuffer(input) ? input : Buffer.from(input));

  const chunks = parsePngChunks(sourceBuf).filter((chunk) => {
    if (chunk.type === 'tEXt' || chunk.type === 'iTXt' || chunk.type === 'zTXt') {
      const decoded = decodeTextChunk(chunk);
      if (decoded && CARD_KEYWORDS.has(decoded.keyword.toLowerCase())) {
        return false;
      }
    }
    return true;
  });

  const iendIndex = chunks.findIndex((c) => c.type === 'IEND');
  if (iendIndex === -1) {
    throw new Error('PNG is missing required IEND chunk');
  }

  const encodedJson = Buffer.from(JSON.stringify(cardObj), 'utf8').toString('base64');
  const newChunks = [{ type: 'tEXt', data: buildTextChunkData(keyword, encodedJson) }];

  if (dualWrite && keyword === 'ccv3') {
    const v2Copy = {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: cardObj.data || cardObj,
    };
    const encodedV2 = Buffer.from(JSON.stringify(v2Copy), 'utf8').toString('base64');
    newChunks.push({ type: 'tEXt', data: buildTextChunkData('chara', encodedV2) });
  }

  chunks.splice(iendIndex, 0, ...newChunks);
  return serializePngChunks(chunks);
}

/**
 * Generate a valid minimal solid-color RGBA PNG buffer (useful for fixtures and testing).
 * @param {number} [width=4]
 * @param {number} [height=4]
 * @param {[number, number, number, number]} [rgba=[192, 132, 252, 255]]
 * @returns {Buffer}
 */
export function createMinimalPng(width = 4, height = 4, rgba = [192, 132, 252, 255]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rowLen = 1 + width * 4;
  const raw = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowLen;
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = rgba[0];
      raw[px + 1] = rgba[1];
      raw[px + 2] = rgba[2];
      raw[px + 3] = rgba[3];
    }
  }

  const idat = deflateSync(raw);
  return serializePngChunks([
    { type: 'IHDR', data: ihdr },
    { type: 'IDAT', data: idat },
    { type: 'IEND', data: Buffer.alloc(0) },
  ]);
}
