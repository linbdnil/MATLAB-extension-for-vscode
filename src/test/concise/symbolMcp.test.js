'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const { CancellationToken } = require('vscode-jsonrpc');
const { SymbolBridge } = require('../../services/symbols/api/SymbolBridge');
const { createMcpHandler, queryBridge } = require('../../services/symbols/api/SymbolMcp');

const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
async function initialize (handle) {
  const result = await handle(rpc(1, 'initialize', { protocolVersion: '2025-06-18' }));
  assert.equal(result.result.protocolVersion, '2025-06-18');
  await handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
}

test('MCP negotiates, lists the tool, and reports unresolved lookups as tool errors', async () => {
  const handle = createMcpHandler(async () => ({ resolved: false, reason: 'not-found' }));
  assert.equal((await handle(rpc(0, 'tools/list'))).error.code, -32000);
  await initialize(handle);
  assert.equal((await handle(rpc(2, 'tools/list'))).result.tools[0].name, 'resolve_matlab_symbol');
  const call = await handle(rpc(3, 'tools/call', { name: 'resolve_matlab_symbol', arguments: {} }));
  assert.equal(call.result.isError, true);
  assert.equal(JSON.parse(call.result.content[0].text).reason, 'not-found');
  assert.equal((await handle(rpc(4, 'tools/call', { name: 'eval' }))).error.code, -32602);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/unknown' }), undefined);
});

test('MCP cancellation aborts an in-flight bridge call', async () => {
  const handle = createMcpHandler((_input, _env, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('Request cancelled')));
  }));
  await initialize(handle);
  const pending = handle(rpc(3, 'tools/call', { name: 'resolve_matlab_symbol' }));
  await handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } });
  assert.equal((await pending).result.isError, true);
});

test('bridge requires authentication, rejects browser requests, and supports stop/restart', async t => {
  let count = 0;
  const bridge = new SymbolBridge(async (input, token) => {
    assert.ok(CancellationToken.is(token));
    count++;
    return { resolved: true, ...input };
  });
  t.after(() => bridge.dispose());
  const first = await bridge.start();
  assert.deepEqual(await bridge.start(), first);
  let response = await fetch(first.endpoint, { method: 'POST', body: '{}' });
  assert.equal(response.status, 403);
  response = await fetch(first.endpoint, { method: 'POST', headers: {
    Authorization: 'Bearer ' + first.token, Origin: 'http://example.com'
  }, body: '{}' });
  assert.equal(response.status, 403);
  assert.equal(count, 0);
  const env = { MATLAB_SYMBOL_ENDPOINT: first.endpoint, MATLAB_SYMBOL_TOKEN: first.token };
  assert.equal((await queryBridge({ name: 'fftshift' }, env)).name, 'fftshift');
  assert.equal(count, 1);
  await assert.rejects(queryBridge({}, { ...env, MATLAB_SYMBOL_TOKEN: 'wrong' }), /403/u);
  bridge.stop();
  await assert.rejects(queryBridge({}, env), /unavailable/u);
  const second = await bridge.start();
  assert.notEqual(second.token, first.token);
});

test('MCP subprocess exchanges newline JSON-RPC and calls the actual loopback bridge', async t => {
  const bridge = new SymbolBridge(async input => ({ apiVersion: 1, resolved: true, kind: 'function',
    name: 'fftshift', context: input }));
  const connection = await bridge.start();
  const child = spawn(process.execPath, [path.join(__dirname, '../../services/symbols/api/SymbolMcp.js')], {
    env: { ...process.env, MATLAB_SYMBOL_ENDPOINT: connection.endpoint, MATLAB_SYMBOL_TOKEN: connection.token },
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(() => { child.kill(); bridge.dispose(); });
  const lines = readline.createInterface({ input: child.stdout });
  const waiting = new Map();
  lines.on('line', line => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  function send (message) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('MCP subprocess timeout')), 5000);
      waiting.set(message.id, result => { clearTimeout(timer); waiting.delete(message.id); resolve(result); });
      child.stdin.write(JSON.stringify(message) + '\n');
    });
  }
  assert.equal((await send(rpc(1, 'initialize', { protocolVersion: '2025-06-18' }))).result.serverInfo.name, 'matlab-concise-symbols');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const args = { uri: 'file:///D:/项目/main.m', position: { line: 2, character: 4 } };
  const result = await send(rpc(2, 'tools/call', { name: 'resolve_matlab_symbol', arguments: args }));
  assert.equal(result.result.isError, false);
  assert.deepEqual(JSON.parse(result.result.content[0].text).context, args);
});
