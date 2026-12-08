'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { SymbolResolver } = require('../../services/symbols/SymbolResolver');
const fixtures = require('./ResolutionCases');

// Semantic fixtures were produced by the actual MathWorks parser in R2026b.
// Tests exercise policy using that data rather than reimplementing a MATLAB parser.
function harness (key, overrides = {}) {
  const fixture = fixtures.find(f => f.key === key);
  const docs = new Map(fixtures.map(f => [f.file, { fileName: f.file, version: 1,
    uri: { toString: () => f.file }, getText: () => f.code }]));
  const calls = [];
  const adapter = {
    parseDocument: async request => fixtures.find(f => f.file === request.file)?.data,
    definitions: async () => [],
    inspectWorkspace: async (name, context) => { calls.push(['workspace', name, context]); },
    lookupMethod: async (owner, member, file) => {
      calls.push(['method', owner, member, file]);
      return { kind: 'method', method: true, topic: owner + '.' + member,
        file: 'D:/verified/' + member + '.m', helpFile: 'D:/verified/' + member + '.m' };
    },
    lookupCallable: async name => { calls.push(['callable', name]); return { kind: 'function', topic: name }; },
    ...overrides
  };
  const vscode = { Uri: { file: file => file }, FileType: { File: 1 }, workspace: {
    openTextDocument: async file => docs.get(file)
  } };
  const resolver = new SymbolResolver(vscode, adapter);
  const document = docs.get(fixture.file);
  return { resolver, adapter, document, calls, request (line, name, extra = {}) {
    const text = fixture.code.split('\n')[line];
    const character = text.indexOf(name.split('.').at(-1)) + 1;
    return resolver.capture(document, { line, character }, name, extra);
  } };
}

test('external method prototype binds MSOS804A even if runtime and definitions disagree', async () => {
  const h = harness('class', { definitions: assert.fail, inspectWorkspace: assert.fail });
  const target = await h.resolver.resolve(h.request(2, 'connect'));
  assert.equal(target.topic, 'dev.scope.MSOS804A.connect');
  assert.equal(target.source, 'declaration');
  assert.match(h.calls[0][3], /MSOS804A\.m$/u);
});

test('missing declared method never falls back to global or runtime names', async () => {
  const h = harness('class', { lookupMethod: async () => undefined,
    lookupCallable: assert.fail, inspectWorkspace: assert.fail });
  assert.equal((await h.resolver.resolve(h.request(2, 'connect'))).reason, 'method-not-found-in-owner');
});

test('external method prototype opens the sibling implementation without runtime lookup', async () => {
  const h = harness('class', { lookupMethod: assert.fail, definitions: assert.fail });
  const implementation = path.join(path.dirname(h.document.fileName), 'connect.m');
  h.resolver.vscode.workspace.fs = { stat: async file => {
    assert.equal(file, implementation);
    return { type: 1 };
  } };
  const target = await h.resolver.resolve(h.request(2, 'connect'));
  assert.equal(target.file, implementation);
  assert.equal(target.topic, 'dev.scope.MSOS804A.connect');
});

for (const [key, line, name] of [['class', 4, 'self.connect'], ['external', 1, 'self.close']]) {
  test('lexical receiver in ' + key + ' uses its own class, not base obj', async () => {
    const h = harness(key, { inspectWorkspace: async (_name, context) => {
      assert.equal(context.allowBase, false);
      return undefined;
    } });
    const target = await h.resolver.resolve(h.request(line, name));
    assert.equal(target.topic, 'dev.scope.MSOS804A.' + name.split('.').at(-1));
  });
}

test('external receiver opens its sibling without MATLAB class lookup', async () => {
  const h = harness('external', { lookupMethod: assert.fail });
  const sibling = path.join(path.dirname(h.document.fileName), 'close.m');
  h.resolver.vscode.workspace.fs = { stat: async file => {
    assert.equal(file, sibling);
    return { type: 1 };
  } };
  const editorPosition = Object.create({
    get line () { return 1; },
    get character () { return 6; }
  });
  const request = h.resolver.capture(h.document, editorPosition, 'self.close');
  const target = await h.resolver.resolve(request);
  assert.equal(target.file, sibling);
  assert.equal(target.helpFile, sibling);
  assert.equal(target.topic, 'dev.scope.MSOS804A.close');
  assert.equal(target.source, 'lexical-receiver');
});

test('external implementation declaration is also a class method', async () => {
  const h = harness('external');
  assert.equal((await h.resolver.resolve(h.request(0, 'connect'))).topic, 'dev.scope.MSOS804A.connect');
});

test('local helper resolves an instance forwarded by every direct caller', async () => {
  const data = structuredClone(fixtures.find(f => f.key === 'external').data);
  const caller = data.globalScope.functionScopes[0];
  const helper = { declarationNameId: { name: 'query' }, range: [4, 0, 6, 3],
    inputArgs: ['device'], variableDefinitions: [{ name: 'device', range: [4, 15, 4, 21] }] };
  data.globalScope.functionScopes.push(helper);
  const call = { name: 'query', firstArgIdName: 'self' };
  caller.functionOrUnboundReferences.push(call);
  const h = harness('external', { parseDocument: async () => data });
  const request = h.resolver.capture(h.document, { line: 5, character: 8 }, 'device.close');
  assert.equal((await h.resolver.resolve(request)).source, 'local-helper-receiver');
  caller.functionOrUnboundReferences.push({ ...call, firstArgIdName: 'other' });
  assert.equal((await h.resolver.resolve(request)).reason, 'unknown-local-receiver');
});

for (const [key, line] of [['static', 3], ['nested', 4], ['local', 1]]) {
  test(key + ' parameter must not be assumed to be the enclosing class receiver', async () => {
    const h = harness(key, { lookupMethod: assert.fail, lookupCallable: assert.fail });
    const name = key === 'local' ? 'obj.connect' : 'self.connect';
    assert.equal((await h.resolver.resolve(h.request(line, name))).reason, 'unknown-local-receiver');
  });
}

test('local parameter named rand cannot resolve to builtin rand', async () => {
  const h = harness('shadow', { lookupCallable: assert.fail });
  const target = await h.resolver.resolve(h.request(1, 'rand'));
  assert.equal(target.kind, 'local');
  assert.equal(target.range.start.line, 0);
});

test('private function precedes a same-named function on the MATLAB path', async () => {
  const h = harness('global', { definitions: assert.fail, lookupCallable: assert.fail });
  const targetFile = path.join('D:/fixtures', 'private', 'disp.m');
  h.resolver.vscode.workspace.fs = { stat: async file => {
    assert.equal(file, targetFile);
    return { type: 1 };
  } };
  const target = await h.resolver.resolve(h.request(1, 'disp'));
  assert.equal(target.kind, 'function');
  assert.equal(target.file, targetFile);
  assert.equal(target.helpFile, targetFile);
  assert.equal(target.source, 'private-function');
});

test('a function inside private resolves a sibling in that same folder', async () => {
  const h = harness('global', {
    parseDocument: async () => fixtures.find(f => f.key === 'global').data,
    definitions: assert.fail,
    lookupCallable: assert.fail
  });
  const caller = { fileName: 'D:/fixtures/private/helper.m', version: 1,
    uri: { toString: () => 'D:/fixtures/private/helper.m' }, getText: () => '' };
  const targetFile = path.join('D:/fixtures/private', 'disp.m');
  h.resolver.vscode.workspace.fs = { stat: async file => {
    assert.equal(file, targetFile);
    return { type: 1 };
  } };
  const target = await h.resolver.resolve(h.resolver.capture(caller, { line: 1, character: 1 }, 'disp'));
  assert.equal(target.file, targetFile);
  assert.equal(target.source, 'private-function');
});

test('a missing private function continues to the MATLAB path', async () => {
  const h = harness('global');
  h.resolver.vscode.workspace.fs = { stat: async () => { throw Object.assign(new Error('missing'), { code: 'FileNotFound' }); } };
  const target = await h.resolver.resolve(h.request(1, 'disp'));
  assert.equal(target.source, 'matlab-context');
  assert.equal(h.calls.some(call => call[0] === 'callable' && call[1] === 'disp'), true);
});

test('local functions and variables still precede private functions', async () => {
  const local = harness('local', { inspectWorkspace: assert.fail, lookupCallable: assert.fail, definitions: assert.fail });
  local.resolver.vscode.workspace.fs = { stat: assert.fail };
  assert.equal((await local.resolver.resolve(local.request(2, 'disp'))).source, 'lexical-function');
  const shadow = harness('shadow', { lookupCallable: assert.fail, definitions: assert.fail });
  shadow.resolver.vscode.workspace.fs = { stat: assert.fail };
  assert.equal((await shadow.resolver.resolve(shadow.request(1, 'rand'))).source, 'local-binding');
});

test('a qualified name does not search the private folder', async () => {
  const h = harness('global');
  h.resolver.vscode.workspace.fs = { stat: assert.fail };
  assert.equal((await h.resolver.resolve(h.request(2, 'pkg.Other.run'))).topic, 'pkg.Other.run');
});

test('local function binding precedes base workspace and global functions', async () => {
  const h = harness('local', { inspectWorkspace: assert.fail, lookupCallable: assert.fail });
  const target = await h.resolver.resolve(h.request(2, 'disp'));
  assert.equal(target.kind, 'function');
  assert.equal(target.file, h.document.fileName);
  assert.match(target.helpFile, />disp$/u);
});

test('script instance dispatch uses runtime class, including chained structs', async () => {
  for (const [line, name] of [[0, 'scope.connect'], [1, 'instruments.scope.acquire']]) {
    const h = harness('script', { inspectWorkspace: async (_name, context) => {
      assert.equal(context.allowBase, true);
      return { className: 'dev.scope.DSOS804A', workspace: 'base', rootExists: true };
    } });
    assert.equal((await h.resolver.resolve(h.request(line, name))).topic,
      'dev.scope.DSOS804A.' + name.split('.').at(-1));
  }
});

test('known receiver with unknown member does not become global close', async () => {
  const h = harness('script', { inspectWorkspace: async () => ({ rootExists: true }),
    lookupCallable: assert.fail, lookupMethod: assert.fail });
  assert.equal((await h.resolver.resolve(h.request(0, 'scope.connect'))).reason, 'unknown-member');
});

test('runtime method absence is terminal even with same-name functions available', async () => {
  const h = harness('script', { inspectWorkspace: async () => ({ className: 'pkg.Other' }),
    lookupMethod: async () => undefined, lookupCallable: assert.fail });
  assert.equal((await h.resolver.resolve(h.request(0, 'scope.connect'))).kind, 'unresolved');
});

test('debug runtime subclass can refine a lexical receiver', async () => {
  const h = harness('external', { inspectWorkspace: async () => ({ className: 'pkg.Child', workspace: 'debug' }) });
  h.resolver.vscode.workspace.fs = { stat: async () => ({ type: 1 }) };
  assert.equal((await h.resolver.resolve(h.request(1, 'self.close'))).topic, 'pkg.Child.close');
});

test('global callable and complete qualified name work inside functions without local bindings', async () => {
  const h = harness('global');
  assert.equal((await h.resolver.resolve(h.request(1, 'disp'))).topic, 'disp');
  assert.equal((await h.resolver.resolve(h.request(2, 'pkg.Other.run'))).topic, 'pkg.Other.run');
});

test('class-qualified static call in a sibling method resolves from the class declaration', async () => {
  const directory = path.resolve('fixtures', '+qy', '+drivers', '@TDL');
  const caller = path.join(directory, 'getStatus.m');
  const ownerFile = path.join(directory, 'TDL.m');
  const implementation = path.join(directory, 'statusRequest.m');
  const documents = new Map([caller, ownerFile].map(fileName => [fileName, { fileName, version: 1 }]));
  const declaration = { isStaticMethod: true, isPrototype: true,
    declarationNameId: { name: 'statusRequest', range: [49, 18, 49, 31] } };
  const h = harness('global', {
    parseDocument: async request => ({ hasClassInfo: true, globalScope: request.file === ownerFile ? {
      classScope: { declarationNameId: { name: 'TDL' }, nestedScopes: [declaration] }
    } : {} }),
    lookupMethod: assert.fail,
    lookupCallable: assert.fail
  });
  h.resolver.vscode.workspace.openTextDocument = async file => documents.get(file);
  h.resolver.vscode.workspace.fs = { stat: async file => {
    assert.equal(file, implementation);
    return { type: 1 };
  } };
  const request = h.resolver.capture(documents.get(caller), { line: 3, character: 45 }, 'qy.drivers.TDL.statusRequest');
  const target = await h.resolver.resolve(request);
  assert.equal(target.kind, 'method');
  assert.equal(target.topic, 'qy.drivers.TDL.statusRequest');
  assert.equal(target.file, implementation);
});

test('multiple official definitions remain ambiguous', async () => {
  const h = harness('global', { definitions: async () => [
    { file: 'D:/one/disp.m' }, { file: 'D:/two/disp.m' }
  ], lookupCallable: assert.fail });
  assert.equal((await h.resolver.resolve(h.request(1, 'disp'))).reason, 'ambiguous-definition');
});

test('a class declaration and its constructor resolve to the constructor', async () => {
  const file = 'D:/drivers/+qy/+drivers/@TDL/TDL.m';
  const name = 'qy.drivers.TDL';
  const constructorRange = { start: { line: 25, character: 23 }, end: { line: 25, character: 26 } };
  const classDefinition = { file, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 21 } } };
  const constructorDefinition = { file, range: constructorRange };
  const classData = { hasClassInfo: true, globalScope: { classScope: {
    declarationNameId: { name: 'TDL', range: [0, 9, 0, 12] },
    nestedScopes: [{ isConstructor: true, declarationNameId: { name: 'TDL', range: [25, 23, 25, 26] } }]
  } } };
  const h = harness('global', {
    parseDocument: async request => request.file === file ? classData : fixtures.find(f => f.key === 'global').data,
    lookupCallable: assert.fail,
    lookupMethod: assert.fail
  });
  h.resolver.vscode.workspace.openTextDocument = async fileName => ({ fileName });
  for (const definitions of [[classDefinition, constructorDefinition], [constructorDefinition, classDefinition]]) {
    h.adapter.definitions = async () => definitions;
    const target = await h.resolver.resolve(h.request(2, name));
    assert.equal(target.kind, 'class');
    assert.equal(target.topic, name);
    assert.equal(target.file, file);
    assert.deepEqual(target.range, constructorRange);
  }
  h.adapter.definitions = async () => [classDefinition, { ...constructorDefinition, file: 'D:/other/@TDL/TDL.m' }];
  assert.equal((await h.resolver.resolve(h.request(2, name))).reason, 'ambiguous-definition');
});

test('method defining class returned by MATLAB is retained', async () => {
  const h = harness('external', { lookupMethod: async () => ({
    kind: 'method', topic: 'pkg.Parent.close', definingClass: 'pkg.Parent', receiverClass: 'dev.scope.MSOS804A'
  }) });
  assert.equal((await h.resolver.resolve(h.request(1, 'self.close'))).definingClass, 'pkg.Parent');
});

test('cancelled, edited and debug-frame-stale requests never publish a result', async () => {
  const h = harness('script');
  assert.equal((await h.resolver.resolve(h.request(2, 'rand'), { isCancellationRequested: true })).reason, 'stale-request');
  const edited = h.request(2, 'rand');
  h.document.version++;
  assert.equal((await h.resolver.resolve(edited)).reason, 'stale-request');
  const frame = h.request(2, 'rand');
  h.resolver.epoch++;
  assert.equal((await h.resolver.resolve(frame)).reason, 'stale-request');
});

test('editing during a MATLAB query discards its response', async () => {
  const h = harness('script');
  h.adapter.lookupCallable = async () => { h.document.version++; return { kind: 'function', topic: 'rand' }; };
  assert.equal((await h.resolver.resolve(h.request(2, 'rand'))).reason, 'stale-request');
});

test('missing semantic capability fails closed rather than guessing the workspace', async () => {
  const h = harness('script', { parseDocument: async () => undefined, inspectWorkspace: assert.fail });
  assert.equal((await h.resolver.resolve(h.request(2, 'rand'))).reason, 'syntax-or-capability-unavailable');
});
