'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSymbolApi } = require('../../services/symbols/api/SymbolApi');
const { registerSymbolApi } = require('../../services/symbols/api/SymbolApiRegistration');

function harness () {
  const document = { languageId: 'matlab', version: 7, lineCount: 1,
    uri: { toString: () => 'file:///D:/main.m' }, lineAt: () => ({ text: 'self.acquire(x)' }) };
  const requests = [];
  const vscode = { workspace: { isTrusted: true, openTextDocument: async () => document },
    Uri: { parse: text => ({ scheme: text.split(':')[0] }) } };
  const resolver = {
    capture: (doc, position, name, options) => {
      const request = { document: doc, position, name, version: doc.version, ...options };
      requests.push(request); return request;
    },
    resolve: async () => ({ kind: 'method', topic: 'dev.Scope.acquire', file: 'D:/acquire.m',
      source: 'lexical-receiver', value: 'must not be exposed' }),
    stale: request => document.version !== request.version
  };
  const input = { uri: 'file:///D:/main.m', position: { line: 0, character: 8 } };
  return { vscode, resolver, document, requests, input, api: createSymbolApi(vscode, resolver) };
}

test('API reuses the live buffer and scoped resolver without returning workspace values', async () => {
  const h = harness();
  const result = await h.api.resolveSymbol(h.input);
  assert.equal(result.resolved, true);
  assert.equal(result.qualifiedName, 'dev.Scope.acquire');
  assert.equal(result.helpTopic, 'dev.Scope.acquire');
  assert.equal(result.value, undefined);
  assert.equal(result.context.documentVersion, 7);
  assert.equal(h.requests[0].document, h.document);
  assert.equal(h.requests[0].name, 'self.acquire');
  assert.equal(h.requests[0].preview, true);
  assert.doesNotThrow(() => JSON.stringify(result));
});

test('API rejects invalid inputs, unsupported documents and version mismatches before resolution', async () => {
  const h = harness();
  for (const input of [undefined, {}, { ...h.input, position: { line: -1, character: 0 } },
    { ...h.input, position: { line: 0, character: 1.5 } }]) {
    assert.equal((await h.api.resolveSymbol(input)).reason, 'invalid-request');
  }
  assert.equal((await h.api.resolveSymbol({ ...h.input, uri: 'http://example.com/x.m' })).reason, 'unsupported-uri');
  assert.equal((await h.api.resolveSymbol({ ...h.input, position: { line: 5, character: 0 } })).reason, 'invalid-position');
  assert.equal((await h.api.resolveSymbol({ ...h.input, documentVersion: 6 })).reason, 'stale-document');
  h.document.languageId = 'javascript';
  assert.equal((await h.api.resolveSymbol(h.input)).reason, 'not-matlab');
  h.vscode.workspace.isTrusted = false;
  assert.equal((await h.api.resolveSymbol(h.input)).reason, 'workspace-untrusted');
  assert.equal(h.requests.length, 0);
});

test('API preserves unresolved reasons and rejects edits or cancellation during lookup', async () => {
  const h = harness();
  h.resolver.resolve = async () => ({ kind: 'unresolved', reason: 'unknown-local-receiver' });
  assert.equal((await h.api.resolveSymbol(h.input)).reason, 'unknown-local-receiver');
  assert.equal((await h.api.resolveSymbol(h.input, { isCancellationRequested: true })).reason, 'cancelled');
  h.resolver.resolve = async () => { h.document.version++; return { kind: 'function', topic: 'wrong' }; };
  const result = await h.api.resolveSymbol(h.input);
  assert.equal(result.reason, 'stale-request');
  assert.equal(result.qualifiedName, undefined);
});

test('commands expose the API and explicit bridge lifecycle with usable clipboard configuration', async t => {
  const h = harness();
  const commands = new Map();
  let copied;
  h.vscode.commands = { registerCommand: (name, callback) => {
    commands.set(name, callback); return { dispose: () => commands.delete(name) };
  } };
  h.vscode.env = { clipboard: { writeText: async value => { copied = JSON.parse(value); } } };
  h.vscode.window = { showInformationMessage () {}, showErrorMessage: assert.fail };
  const context = { extensionPath: __dirname, subscriptions: [] };
  t.after(() => context.subscriptions.forEach(item => item.dispose()));
  const api = registerSymbolApi(h.vscode, context, h.resolver);
  assert.equal(api.apiVersion, 1);
  assert.equal((await commands.get('matlabConciseOpen.resolveSymbol')(h.input)).resolved, true);
  await commands.get('matlabConciseOpen.copySymbolMcpConfiguration')();
  const config = copied.mcpServers['matlab-symbols'];
  assert.equal(config.command, 'node');
  assert.match(config.args[0], /SymbolMcp\.js$/u);
  assert.match(config.env.MATLAB_SYMBOL_ENDPOINT, /^http:\/\/127\.0\.0\.1:\d+\/resolve$/u);
  assert.equal(config.env.MATLAB_SYMBOL_TOKEN.length, 64);
  commands.get('matlabConciseOpen.stopSymbolBridge')();
});
