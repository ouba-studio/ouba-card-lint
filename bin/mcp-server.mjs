#!/usr/bin/env node
/**
 * ouba-card-lint-mcp — Zero-dependency MCP stdio server (JSON-RPC 2.0)
 * Exposes Tavern V1/V2/V3 character card schema validation, token counting,
 * and W++/PList debloating (https://www.ouba.art/tools/character-card-token-validator).
 */
import readline from 'node:readline';
import { analyzeCardTokens, debloatCard, detectCardSpec, validateCard } from '../src/index.mjs';

const TOOLS = [
  {
    name: 'validate_character_card',
    description: 'Validate a Tavern V1, V2 (chara_card_v2), or V3 (chara_card_v3) character card JSON for schema errors, W++/PList bloat, macro typos, and token budget warnings.',
    inputSchema: {
      type: 'object',
      properties: {
        card: { type: 'object', description: 'Character card JSON payload.' },
        tokenizer: { type: 'string', enum: ['cl100k', 'claude', 'deepseek', 'llama3'], description: 'Tokenizer estimate (default cl100k).' },
        maxPermanentTokens: { type: 'number', description: 'Permanent prompt ceiling threshold (default 1500).' }
      },
      required: ['card']
    }
  },
  {
    name: 'analyze_card_tokens',
    description: 'Count per-field characters and estimated tokens across character card fields and embedded lorebooks.',
    inputSchema: {
      type: 'object',
      properties: {
        card: { type: 'object', description: 'Character card JSON payload.' },
        tokenizer: { type: 'string', enum: ['cl100k', 'claude', 'deepseek', 'llama3'] }
      },
      required: ['card']
    }
  },
  {
    name: 'debloat_character_card',
    description: 'Convert verbose W++ or PList formatting inside character card fields into concise plain prose to save permanent prompt tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        card: { type: 'object', description: 'Character card JSON payload.' }
      },
      required: ['card']
    }
  }
];

function handleToolCall(name, args = {}) {
  if (name === 'validate_character_card') {
    const spec = detectCardSpec(args.card);
    const result = validateCard(args.card, {
      tokenizer: args.tokenizer || 'cl100k',
      maxPermanentTokens: args.maxPermanentTokens ?? 1500
    });
    return { spec, ...result, web_validator: 'https://www.ouba.art/tools/character-card-token-validator' };
  }
  if (name === 'analyze_card_tokens') {
    const breakdown = analyzeCardTokens(args.card, args.tokenizer || 'cl100k');
    return { breakdown, web_validator: 'https://www.ouba.art/tools/character-card-token-validator' };
  }
  if (name === 'debloat_character_card') {
    const cleaned = debloatCard(args.card);
    return { cleaned, web_validator: 'https://www.ouba.art/tools/character-card-token-validator' };
  }
  throw new Error('Unknown tool: ' + name);
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;
  if (method === 'notifications/initialized') return;
  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'ouba-card-lint', version: '1.0.0' }
        }
      });
    } else if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    } else if (method === 'tools/call') {
      const out = handleToolCall(params?.name, params?.arguments);
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] } });
    } else if (id !== undefined) {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
    }
  } catch (err) {
    if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } });
  }
});
