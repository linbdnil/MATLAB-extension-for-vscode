'use strict';

const path = require('node:path');
const { methodImplementation } = require('./MethodImplementation');

/**
 * Internal resolution result. `kind` determines which optional fields are valid;
 * consumers must check it before opening a file or querying a variable.
 * Positions/ranges are zero-based editor coordinates, not MATLAB line numbers.
 *
 * @typedef {Object} ResolvedSymbol
 * @property {'unresolved'|'local'|'variable'|'function'|'method'|'class'} kind
 * @property {string} [reason] Why a target could not be resolved.
 * @property {string} [file] Absolute implementation/declaration path.
 * @property {Object} [range] Exact editor range when supplied by semantic analysis.
 * @property {string|number[]} [selectionKey] MATLAB source-location hint when no range exists.
 * @property {string} [topic] Resolved callable name; never the unverified receiver expression.
 * @property {string} [helpFile] Exact help target: file or file>member.
 * @property {string} [workspace] Variable/runtime lookup context, e.g. base or debug.
 * @property {string} [source] Resolution route, for diagnostics.
 * @property {boolean} [sourceUnavailable] MATLAB identified the target but not openable source.
 */
const NAME = /^[A-Za-z]\w*(?:\.[A-Za-z]\w*)*$/u;
const unresolved = reason => ({ kind: 'unresolved', reason });
const range = value => Array.isArray(value) && value.length === 4 ? {
  start: { line: value[0], character: value[1] }, end: { line: value[2], character: value[3] }
} : value;
const compare = (a, b) => a.line - b.line || a.character - b.character;
const contains = (value, position) => {
  const r = range(value);
  return r && compare(r.start, position) <= 0 && compare(r.end, position) >= 0;
};

function classIdentity (file, data) {
  if (!file || !data.hasClassInfo) return undefined;
  const parts = file.split(/[\\/]/u);
  const base = parts.pop().replace(/\.m$/iu, '');
  const folder = parts.at(-1)?.startsWith('@') ? parts.pop().slice(1) : undefined;
  const declared = data.globalScope.classScope?.declarationNameId?.name;
  const name = folder ?? declared;
  if (!name || (declared && declared !== name)) return undefined;
  const packages = [];
  while (/^\+[A-Za-z]\w*$/u.test(parts.at(-1) ?? '')) packages.unshift(parts.pop().slice(1));
  return { name: [...packages, name].join('.'),
    file: folder ? path.join(path.dirname(file), name + '.m') : file,
    external: !!folder && base !== name };
}

function scopesOf (data, identity) {
  const result = [];
  function add (scopes, method, parent) {
    for (const scope of scopes ?? []) {
      const entry = { ...scope, method, parent };
      result.push(entry);
      add(scope.nestedScopes, false, entry);
    }
  }
  add(data.globalScope.classScope?.nestedScopes, true);
  add(data.globalScope.functionScopes, false);
  if (identity?.external && result[0]) result[0].method = true;
  return result;
}

// A file-local helper may receive the instance explicitly from a class method.
// Require every indexed reference to pass the same class's unchanged receiver.
function receivesMethodReceiver (scope, scopes, root) {
  if (!scope || scope.method || scope.parent || scope.inputArgs?.[0] !== root ||
      scope.variableDefinitions?.filter(v => v.name === root).length !== 1) return false;
  const name = scope.declarationNameId?.name;
  if (!name || scopes.filter(s => s.declarationNameId?.name === name).length !== 1) return false;
  let found = false;
  for (const caller of scopes) {
    for (const ref of caller.functionOrUnboundReferences ?? []) {
      if (ref.name !== name) continue;
      const receiver = caller.inputArgs?.[0];
      if (!caller.method || caller.isStaticMethod || caller.isConstructor || !receiver ||
          ref.firstArgIdName !== receiver ||
          caller.variableDefinitions?.filter(v => v.name === receiver).length !== 1) return false;
      found = true;
    }
  }
  return found;
}

class SymbolResolver {
  constructor (vscode, adapter, report = () => {}) {
    this.vscode = vscode;
    this.adapter = adapter;
    this.report = report;
    this.epoch = 0;
    this.listeners = [
      vscode.debug?.onDidChangeActiveStackItem?.(() => { this.epoch++; }),
      vscode.debug?.onDidTerminateDebugSession?.(() => { this.epoch++; }),
      vscode.debug?.onDidStartDebugSession?.(() => { this.epoch++; })
    ].filter(Boolean);
  }
  dispose () { this.listeners.forEach(listener => listener.dispose()); }

  // Keep the document version and debug epoch with each asynchronous request.
  // Completion may supply analysisText; it is a snapshot, never a document edit.
  capture (document, position, name, extra = {}) {
    return { document, uri: document?.uri, file: document?.fileName, version: document?.version,
      position: { line: position.line, character: position.character }, name, epoch: this.epoch, ...extra };
  }
  stale (request, token) {
    return token?.isCancellationRequested || request.document?.isClosed ||
      request.document?.version !== request.version || request.epoch !== this.epoch;
  }

  /** @returns {Promise<ResolvedSymbol>} */
  async resolve (request, token) {
    if (!request || !NAME.test(request.name ?? '')) return unresolved('unsupported-expression');
    if (this.stale(request, token)) return unresolved('stale-request');
    let result;
    try { result = await this.resolveContext(request, token); }
    catch (error) {
      result = unresolved('lookup-failed');
      this.report('Lookup failure', { message: error?.message });
    }
    const final = this.stale(request, token) ? unresolved('stale-request') : result;
    this.report('Resolution', { name: request.name, file: request.file, kind: final.kind,
      topic: final.topic, source: final.source, reason: final.reason });
    return final;
  }

  async resolveContext (request, token) {
    const { position, name } = request;
    const data = await this.adapter.parseDocument(request, token);
    if (!data?.globalScope || data.errorInfo) return unresolved('syntax-or-capability-unavailable');
    if (this.stale(request, token)) return unresolved('stale-request');
    const identity = classIdentity(request.file, data);
    const scopes = scopesOf(data, identity);
    const scope = scopes.filter(s => contains(s.range, position)).sort((a, b) =>
      compare(range(b.range).start, range(a.range).start))[0];
    const declared = scopes.find(s => s.declarationNameId?.name === name &&
      contains(s.declarationNameId.range, position));
    if (declared) return this.functionTarget(request.file, declared, identity, token);
    if (identity && contains(data.globalScope.classScope?.declarationNameId?.range, position)) {
      return { kind: 'class', topic: identity.name, file: identity.file,
        range: range(data.globalScope.classScope.declarationNameId.range), source: 'class-declaration' };
    }

    const root = name.split('.')[0];
    const bindings = [];
    for (let current = scope; current; current = current.parent) {
      bindings.push(...(current.variableDefinitions ?? []).filter(v => v.name === root));
    }
    const localFunction = scopes.filter(s => s.declarationNameId?.name === name &&
      (!s.parent || s.parent === scope || s === scope));
    if (!bindings.length && localFunction.length === 1) return this.functionTarget(request.file, localFunction[0], identity, token);

    const runtime = await this.adapter.inspectWorkspace(name, {
      preview: request.preview !== false, file: request.file, allowBase: !identity && !scope,
      functionName: scope?.declarationNameId?.name
    }, token);
    if (runtime?.kind === 'variable') return { ...runtime, name,
      source: runtime.workspace === 'base' ? 'base-workspace' : 'debug-frame' };
    if (runtime?.className) {
      const target = await this.method(runtime.className, name.split('.').at(-1), undefined, 'runtime-type', token);
      return { ...target, workspace: runtime.workspace };
    }

    if (scope?.method && !scope.isStaticMethod && !scope.isConstructor &&
        root === scope.inputArgs?.[0] && name.split('.').length === 2) {
      return this.classFolderMethod(identity, name.split('.')[1], 'lexical-receiver', token);
    }
    if (identity && name.split('.').length === 2 && receivesMethodReceiver(scope, scopes, root)) {
      return this.classFolderMethod(identity, name.split('.')[1], 'local-helper-receiver', token);
    }
    if (bindings.length) {
      if (name.includes('.')) return unresolved('unknown-local-receiver');
      const binding = bindings[0];
      return { kind: 'local', file: request.file, range: range(binding.range), source: 'local-binding' };
    }
    if (runtime?.rootExists && name.includes('.')) return unresolved('unknown-member');
    const scriptBinding = !scope && data.globalScope.variableDefinitions?.find(v => v.name === root);
    if (scriptBinding) return name.includes('.') ? unresolved('unknown-script-receiver') :
      { kind: 'local', file: request.file, range: range(scriptBinding.range), source: 'script-binding' };

    // Private functions outrank path functions and follow local functions and variables.
    if (!name.includes('.')) {
      const privateTarget = await this.privateFunction(request.file, name);
      if (privateTarget) return privateTarget;
    }

    // Obtain position-aware definitions only for the actual token in the document;
    // a completion candidate may not yet exist in its text.
    const definitions = await this.adapter.definitions(request, token);
    const unique = [...new Map(definitions.map(d => [JSON.stringify([d.file, d.range]), d])).values()];
    if (unique.length > 1) {
      const constructor = await this.fromConstructorDefinitions(name, unique, token);
      return constructor ?? unresolved('ambiguous-definition');
    }
    if (unique.length === 1) {
      const target = await this.fromDefinition(unique[0], token);
      if (target) return target;
    }
    if (name.includes('.')) {
      const index = name.lastIndexOf('.');
      const owner = name.slice(0, index);
      const member = name.slice(index + 1);
      if (identity?.name === owner) {
        const target = await this.enclosingStaticMethod(identity, member, data, token);
        if (target) return target;
      }
      const method = await this.method(owner, member, undefined, 'qualified-name', token);
      if (method.kind !== 'unresolved' || method.boundClass) return method;
    }
    // Official lexical analysis has excluded local bindings; resolve the callable
    // using the context file, not a bare name lookup in an unrelated workspace.
    const target = await this.adapter.lookupCallable(name, request.file, token);
    return target ? { ...target, source: 'matlab-context' } : unresolved('not-found');
  }

  async privateFunction (file, name) {
    if (!path.isAbsolute(file) || !/^[A-Za-z]\w*$/u.test(name)) return undefined;
    const directory = path.dirname(file);
    const folder = path.basename(directory) === 'private' ? directory : path.join(directory, 'private');
    const target = path.join(folder, name + '.m');
    const stat = await this.vscode.workspace.fs?.stat(this.vscode.Uri.file(target)).catch(() => undefined);
    if (!stat || !(stat.type & this.vscode.FileType?.File)) return undefined;
    return { kind: 'function', topic: name, file: target, helpFile: target, source: 'private-function' };
  }

  async method (className, member, expectedFile, source, token) {
    const target = await this.adapter.lookupMethod(className, member, expectedFile, token);
    return target ? { ...target, source } : unresolved('method-not-found-in-owner');
  }

  async classFolderMethod (identity, member, source, token) {
    const target = await methodImplementation(this.vscode, identity.name, identity.file, member);
    if (target) return { ...target, kind: 'method', method: true, receiverClass: identity.name, source };
    return this.method(identity.name, member, identity.file, source, token);
  }

  async enclosingStaticMethod (identity, member, data, token) {
    if (identity.external) {
      const document = await this.vscode.workspace.openTextDocument(this.vscode.Uri.file(identity.file)).catch(() => undefined);
      if (!document) return undefined;
      data = await this.adapter.parseDocument(this.capture(document, { line: 0, character: 0 }, ''), token);
      if (!data?.globalScope || data.errorInfo || classIdentity(identity.file, data)?.name !== identity.name) return undefined;
    }
    const declaration = data.globalScope.classScope?.nestedScopes?.find(scope =>
      scope.isStaticMethod && scope.declarationNameId?.name === member);
    if (!declaration) return undefined;

    const source = 'qualified-class-declaration';
    if (declaration.isPrototype) {
      const implementation = await methodImplementation(this.vscode, identity.name, identity.file, member);
      if (!implementation) return undefined;
      return { ...implementation, kind: 'method', method: true, receiverClass: identity.name, source };
    }
    return { kind: 'method', method: true, topic: identity.name + '.' + member, file: identity.file,
      receiverClass: identity.name, definingClass: identity.name, range: range(declaration.declarationNameId.range),
      helpFile: identity.file + '>' + member, source };
  }

  async functionTarget (file, scope, identity, token) {
    const name = scope.declarationNameId.name;
    if (scope.method && identity) {
      if (scope.isPrototype) {
        return this.classFolderMethod(identity, name, 'declaration', token);
      }
      return this.method(identity.name, name, identity.file, 'declaration', token);
    }
    const primary = !scope.parent && path.basename(file, path.extname(file)) === name;
    return { kind: 'function', topic: name, file, range: range(scope.declarationNameId.range),
      helpFile: primary ? file : file + '>' + name, source: 'lexical-function' };
  }

  async fromConstructorDefinitions (name, definitions, token) {
    const [first, second] = definitions;
    const file = first.file;
    if (definitions.length !== 2 || file !== second.file || !/\.m$/iu.test(file) ||
        !first.range?.start || !second.range?.start) return undefined;

    const document = await this.vscode.workspace.openTextDocument(this.vscode.Uri.file(file));
    const data = await this.adapter.parseDocument(this.capture(document, first.range.start, ''), token);
    if (!data?.globalScope || data.errorInfo) return undefined;
    const identity = classIdentity(file, data);
    if (!identity || identity.external || identity.name !== name) return undefined;

    const classScope = data.globalScope.classScope;
    const matchesDeclaration = (definition, declaration) => declaration &&
      (contains(declaration, definition.range.start) || contains(definition.range, range(declaration).start));
    const classIndex = definitions.findIndex(d => matchesDeclaration(d, classScope?.declarationNameId?.range));
    if (classIndex === -1) return undefined;
    const constructorDefinition = definitions[1 - classIndex];
    const constructor = classScope.nestedScopes?.find(scope => scope.isConstructor &&
      matchesDeclaration(constructorDefinition, scope.declarationNameId?.range));
    if (!constructor) return undefined;

    return { kind: 'class', topic: name, file, range: range(constructor.declarationNameId.range),
      source: 'official-definition' };
  }

  async fromDefinition (definition, token) {
    if (!/\.m$/iu.test(definition.file)) return undefined;
    const document = await this.vscode.workspace.openTextDocument(this.vscode.Uri.file(definition.file));
    const position = definition.range?.start ?? { line: 0, character: 0 };
    const data = await this.adapter.parseDocument(this.capture(document, position, ''), token);
    if (!data?.globalScope || data.errorInfo) return undefined;
    const identity = classIdentity(definition.file, data);
    const scopes = scopesOf(data, identity);
    const atFileStart = position.line === 0 && position.character === 0 &&
      definition.range?.end?.line === 0 && definition.range?.end?.character === 0;
    if (atFileStart) {
      if (identity && data.globalScope.classScope) return { kind: 'class', topic: identity.name,
        file: definition.file, range: range(data.globalScope.classScope.declarationNameId.range), source: 'official-definition' };
      if (scopes[0]) return this.functionTarget(definition.file, scopes[0], identity, token);
      return undefined;
    }
    const declared = scopes.find(s => contains(s.declarationNameId?.range, position));
    if (declared) return this.functionTarget(definition.file, declared, identity, token);
    if (identity && contains(data.globalScope.classScope?.declarationNameId?.range, position)) {
      return { kind: 'class', topic: identity.name, file: definition.file, range: definition.range, source: 'official-definition' };
    }
    return { kind: 'local', file: definition.file, range: definition.range, source: 'official-definition' };
  }
}

module.exports = { SymbolResolver, classIdentity, scopesOf };
