#!/usr/bin/env node
'use strict';

const http = require('node:http');
const readline = require('node:readline');

const tool = {
  name: 'resolve_matlab_symbol',
  description: 'Resolve the MATLAB name at a document position using the connected VS Code window and its MATLAB session. Uses unsaved editor text. Positions are zero-based UTF-16 offsets. Does not open the definition or execute the target function. An unresolved result includes a reason; do not guess a substitute.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['uri', 'position'],
    properties: {
      uri: { type: 'string', description: 'Absolute file URI, e.g. file:///D:/project/main.m; must be accessible in the connected editor.' },
      position: { type: 'object', additionalProperties: false, required: ['line', 'character'], properties: {
        line: { type: 'integer', minimum: 0 }, character: { type: 'integer', minimum: 0 }
      } },
      documentVersion: { type: 'integer', description: 'Optional editor document version; mismatches return stale-document.' }
    }
  }
};

function queryBridge (input, env = process.env, signal) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(env.MATLAB_SYMBOL_ENDPOINT);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/resolve' ||
          url.username || url.password || url.search || url.hash || !env.MATLAB_SYMBOL_TOKEN) throw new Error();
    } catch { reject(new Error('Copy a fresh MATLAB Symbol MCP configuration from the editor first.')); return; }
    const body = JSON.stringify(input);
    const req = http.request(url, { method: 'POST', signal, headers: {
      Authorization: 'Bearer ' + env.MATLAB_SYMBOL_TOKEN,
      'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)
    } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; if (text.length > 1048576) req.destroy(new Error('Bridge response too large')); });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error(`Symbol bridge returned HTTP ${res.statusCode}. Reconnect or retry.`)); return; }
        try { resolve(JSON.parse(text)); } catch { reject(new Error('Invalid bridge response')); }
      });
    });
    req.setTimeout(30000, () => req.destroy(new Error('Symbol lookup timed out')));
    req.on('error', error => reject(new Error(error.name === 'AbortError' ? 'Request cancelled' : 'Symbol bridge unavailable or timed out; check the editor connection.')));
    req.end(body);
  });
}

function createMcpHandler (query = queryBridge) {
  let initialized = false;
  let ready = false;
  const pending = new Map();
  return async message => {
    const id = message?.id;
    const error = (code, text) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message: text } });
    const result = value => ({ jsonrpc: '2.0', id, result: value });
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
        (id !== undefined && typeof id !== 'string' && typeof id !== 'number')) return error(-32600, 'Invalid request');
    if (id === undefined) {
      if (message.method === 'notifications/initialized' && initialized) ready = true;
      if (message.method === 'notifications/cancelled') pending.get(message.params?.requestId)?.abort();
      return;
    }
    if (message.method === 'ping') return result({});
    if (message.method === 'initialize') {
      if (initialized) return error(-32600, 'Already initialized');
      if (typeof message.params?.protocolVersion !== 'string') return error(-32602, 'Missing protocolVersion');
      initialized = true;
      return result({ protocolVersion: '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'matlab-concise-symbols', version: '1.0.0' } });
    }
    if (!ready) return error(-32000, 'Initialize the MCP session first');
    if (message.method === 'tools/list') return result({ tools: [tool] });
    if (message.method !== 'tools/call') return error(-32601, 'Method not found');
    if (message.params?.name !== tool.name) return error(-32602, 'Unknown tool');
    const controller = new AbortController();
    if (pending.has(id)) return error(-32600, 'Duplicate request ID');
    pending.set(id, controller);
    try {
      const value = await query(message.params.arguments ?? {}, undefined, controller.signal);
      return result({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: !value.resolved });
    } catch (failure) {
      return result({ content: [{ type: 'text', text: failure.message }], isError: true });
    } finally { pending.delete(id); }
  };
}

if (require.main === module) {
  const handle = createMcpHandler();
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const write = value => { if (value) process.stdout.write(JSON.stringify(value) + '\n'); };
  input.on('line', line => {
    let message;
    try { message = JSON.parse(line); }
    catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    void handle(message).then(write).catch(() => write({ jsonrpc: '2.0', id: message?.id ?? null,
      error: { code: -32603, message: 'Internal error' } }));
  });
}

module.exports = { createMcpHandler, queryBridge, tool };
